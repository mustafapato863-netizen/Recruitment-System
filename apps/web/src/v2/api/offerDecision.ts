/**
 * M3 adapters: the Manager's offer decision on the same file, with the grade band (Figma M05). Backend B7 (#15, feat/b7-manager-decision @3423ec5):
 * - GET  /offers/:id                                 -> Offer {grade, location, currentVersionId, versions[]}; pay fields (monthlyPackage, annualFixed,
 *                                                       components[].amount, monthlyRecurringTotal, annualRecurringTotal, oneTimeTotal) are OMITTED without OFFER_PAY_VIEW
 * - GET  /master-data/grade-bands                    -> [{id, grade{id,name}, site{id,name}, currency, status, minMonthlyBase?, maxMonthlyBase?}] (amounts only with OFFER_PAY_VIEW)
 * - POST /offers/:id/versions/:versionId/decision {decision: Approve|Reject|RequestChanges, reason?, basePay?, allowances?, currency?, components?, expectedUpdatedAt?, confirmCompensationChange?}
 */
import {
  calculateOfferCompensationSummary,
  computeCompensationDiff,
  normalizeCompensationCurrency,
  normalizeCompensationFrequency,
  normalizeCompensationType,
  type CompensationDiff,
  type CompensationFrequency,
  type CompensationType,
  type OfferCompensationSummary,
} from '@recruitflow/validation';
import { bannerError, serverFormErrors, type ServerFormErrors } from '../forms/serverErrors';
import { ApiError, getApi, postApi } from '../../api/client';
import { stripPay } from './paySafety';
import { domainError } from './gates';

export {
  calculateOfferCompensationSummary,
  computeCompensationDiff,
  normalizeCompensationCurrency,
  normalizeCompensationFrequency,
  normalizeCompensationType,
  type CompensationDiff,
  type CompensationFrequency,
  type CompensationType,
  type OfferCompensationSummary,
};

const enc = encodeURIComponent;
export type Decision = 'Approve' | 'Reject' | 'RequestChanges';
export interface OfferComponent {
  id?: string;
  type: string;
  name: string;
  amount?: number | null;
  currency?: string | null;
  frequency?: string | null;
  isTaxable?: boolean;
}
export interface DecisionVersion {
  id: string;
  versionNumber: number;
  status?: string;
  approvalStatus?: string;
  lockVersion?: number;
  createdAt: string;
  updatedAt?: string;
  versionStamp?: string;
  contractType?: string | null;
  probationPeriod?: string | null;
  proposedJoiningDate?: string | null;
  offerExpiry?: string | null;
  workLocation?: string | null;
  monthlyPackage?: number | null;
  annualFixed?: number | null;
  monthlyRecurringTotal?: number;
  annualRecurringTotal?: number;
  oneTimeTotal?: number;
  components?: OfferComponent[];
}
export interface DecisionOffer {
  id: string;
  applicationId: string;
  offerCode: string;
  candidateName?: string;
  positionTitle?: string;
  status: string;
  lockVersion?: number;
  responsibleApprover?: { id: string; name: string; roleCode?: string } | null;
  pendingSince?: string | null;
  pendingDurationHours?: number | null;
  nextActor?: string | null;
  nextActorRole?: string | null;
  grade?: { id: string; name: string } | null;
  location?: string | null;
  branchId?: string | null;
  currentVersionId?: string | null;
  versions?: DecisionVersion[];
  currentVersion?: DecisionVersion | null;
}
export interface GradeBand {
  id: string;
  grade: { id: string; name: string } | null;
  site: { id: string; name: string } | null;
  currency: string;
  status?: string;
  minMonthlyBase?: number;
  maxMonthlyBase?: number;
}
export interface Pay {
  base: { amount: number; currency: string } | null;
  allowances: { amount: number; currency: string } | null;
  mixed: boolean;
}

export function currentVersion(o: DecisionOffer): DecisionVersion | null {
  return (
    o.currentVersion ??
    o.versions?.find((v) => v.id === o.currentVersionId) ??
    [...(o.versions ?? [])].sort((a, b) => b.versionNumber - a.versionNumber)[0] ??
    null
  );
}

/**
 * B7 monthlyBase(): Salary components only, Annual / 12 (Once excluded);
 * allowances & benefits shown separately, never in the band.
 */
export function payOf(v: DecisionVersion | null): Pay {
  const comps = (v?.components ?? []).filter((c) => typeof c.amount === 'number');
  const salary = comps.filter((c) => c.type.trim().toLowerCase() === 'salary');
  const allow = comps.filter((c) => ['allowance', 'benefit'].includes(c.type.trim().toLowerCase()));
  const cur = (xs: OfferComponent[]) => [...new Set(xs.map((c) => (c.currency ?? 'AED').toUpperCase()))];
  const sc = cur(salary);
  const salarySummary = calculateOfferCompensationSummary(salary);
  const allowSummary = calculateOfferCompensationSummary(allow);
  return {
    base: salary.length && sc.length === 1 ? { amount: salarySummary.monthlyRecurringEquiv, currency: sc[0]! } : null,
    allowances: allow.length ? { amount: allowSummary.monthlyRecurringEquiv, currency: cur(allow)[0]! } : null,
    mixed: sc.length > 1,
  };
}

export const canSeePay = (seat: string | undefined, permissions: readonly string[] | undefined) =>
  seat === 'manager' && (permissions ?? []).includes('OFFER_PAY_VIEW');

export async function loadDecision(offerId: string, showPay: boolean): Promise<{ offer: DecisionOffer; bands: GradeBand[] | null }> {
  const raw = await getApi<DecisionOffer>(`/offers/${enc(offerId)}`);
  const offer = showPay ? raw : stripPay(raw);
  let bands: GradeBand[] | null;
  try {
    const r = await getApi<GradeBand[] | { data: GradeBand[] }>('/master-data/grade-bands');
    const rows = Array.isArray(r) ? r : r?.data ?? [];
    bands = (showPay ? rows : stripPay(rows)).filter((b) => (b.status ?? 'Active') === 'Active');
  } catch {
    bands = null;
  }
  return { offer, bands };
}

/** The band B7 would use: same grade, site (job location) and base-pay currency. */
export function bandFor(bands: GradeBand[] | null, offer: DecisionOffer, currency: string | null): GradeBand | null {
  if (!bands || !offer.grade) return null;
  const site = (b: GradeBand) => (offer.branchId ? b.site?.id === offer.branchId : !offer.location || b.site?.name === offer.location);
  return bands.find((b) => b.grade?.id === offer.grade!.id && site(b) && (!currency || b.currency.toUpperCase() === currency.toUpperCase())) ?? null;
}

export type BandPosition = 'inside' | 'below' | 'above';
export function bandPosition(band: Pick<GradeBand, 'minMonthlyBase' | 'maxMonthlyBase'> | null, amount: number | null): BandPosition | null {
  if (!band || amount === null || typeof band.minMonthlyBase !== 'number' || typeof band.maxMonthlyBase !== 'number') return null;
  return amount < band.minMonthlyBase ? 'below' : amount > band.maxMonthlyBase ? 'above' : 'inside';
}

export interface DecisionComponentInput {
  id?: string;
  type: 'Salary' | 'Allowance' | 'Benefit';
  name: string;
  amount: number;
  currency: string;
  frequency: 'Monthly' | 'Annual' | 'Once';
  isTaxable?: boolean;
}

/** Pay the Manager sets on Approve (CoS). Monthly amounts; allowances never count toward the band. */
export interface DecisionPay {
  basePay: number;
  allowances: Array<{ id?: string; name: string; amount: number; frequency?: 'Monthly' | 'Annual' | 'Once' }>;
  currency: string;
  components?: DecisionComponentInput[];
}

export interface DecisionBodyOptions {
  expectedUpdatedAt?: string;
  expectedVersionNumber?: number;
  expectedLockVersion?: number;
  confirmCompensationChange?: boolean;
}

/** = B7 ManagerDecisionDto: pay fields are top-level siblings of `decision` (B2-15). */
export interface DecisionBody {
  decision: Decision;
  reason?: string;
  basePay?: number;
  allowances?: DecisionPay['allowances'];
  currency?: string;
  components?: DecisionComponentInput[];
  expectedUpdatedAt?: string;
  expectedVersionNumber?: number;
  expectedLockVersion?: number;
  confirmCompensationChange?: boolean;
}

export function decisionBody(
  decision: Decision,
  reason?: string,
  pay?: DecisionPay,
  options?: DecisionBodyOptions,
): DecisionBody {
  return {
    decision,
    ...(reason ? { reason } : {}),
    ...(decision === 'Approve' && pay
      ? {
          basePay: pay.basePay,
          currency: pay.currency,
          allowances: pay.allowances.map((a) => ({
            ...(a.id ? { id: a.id } : {}),
            name: a.name,
            amount: a.amount,
            frequency: a.frequency ?? 'Monthly',
          })),
          ...(pay.components ? { components: pay.components } : {}),
        }
      : {}),
    ...(options?.expectedUpdatedAt ? { expectedUpdatedAt: options.expectedUpdatedAt } : {}),
    ...(options?.expectedVersionNumber !== undefined ? { expectedVersionNumber: options.expectedVersionNumber } : {}),
    ...(options?.expectedLockVersion !== undefined ? { expectedLockVersion: options.expectedLockVersion } : {}),
    ...(decision === 'Approve' && options?.confirmCompensationChange !== undefined
      ? { confirmCompensationChange: options.confirmCompensationChange }
      : {}),
  };
}

export const decide = (
  offerId: string,
  versionId: string,
  decision: Decision,
  reason?: string,
  pay?: DecisionPay,
  options?: DecisionBodyOptions,
) => postApi<{ id: string; decision: Decision; toStatus: string }>(`/offers/${enc(offerId)}/versions/${enc(versionId)}/decision`, decisionBody(decision, reason, pay, options));

/** B2-15: default the pay currency to the band that exists for this grade + site (not a hard-coded EGP). */
export function defaultCurrency(bands: GradeBand[] | null, offer: DecisionOffer): string | null {
  if (!bands || !offer.grade) return null;
  const site = (b: GradeBand) => (offer.branchId ? b.site?.id === offer.branchId : !offer.location || b.site?.name === offer.location);
  return bands.find((b) => b.grade?.id === offer.grade!.id && site(b))?.currency?.toUpperCase() ?? null;
}

export const CURRENCIES = ['EGP', 'AED', 'SAR'] as const;

export interface DecisionError {
  code?: string;
  field?: 'reason' | 'pay' | 'confirm';
  text: string;
  band?: Record<string, string | number | null>;
  offered?: number;
  inline?: ServerFormErrors;
}

const TEXT: Record<string, { field?: 'reason' | 'pay' | 'confirm'; text: string }> = {
  OFFER_DECISION_NOT_MANAGER: { text: 'Only the manager of this file’s owner can decide. If you co-own the file, your own manager decides it.' },
  OFFER_NOT_PENDING_APPROVAL: { text: 'This version is no longer waiting for a decision (someone already decided, or it was revised). Reload to see it.' },
  OFFER_VERSION_CONFLICT: { text: 'This offer version changed while you were reviewing it. Reload to see the latest compensation before deciding.' },
  OFFER_LOCK_CONFLICT: { text: 'This offer was updated by someone else. Reload to see the latest version before deciding.' },
  OFFER_VERSION_WITHDRAWN: { text: 'This offer version was withdrawn and cannot be decided. Create a new offer version to continue.' },
  SELF_APPROVAL_FORBIDDEN: { text: 'Self-approval is not allowed. Another designated approver must decide on this offer.' },
  COMPENSATION_CHANGE_CONFIRMATION_REQUIRED: { field: 'confirm', text: 'Confirm the compensation changes before approving this offer.' },
  GRADE_BAND_MISSING: { text: 'No active pay band for this grade, site and currency, so it cannot be approved. Ask an admin to add the band, or request changes.' },
  OFFER_PAY_OUTSIDE_BAND: { text: 'Base pay is outside the band. Request changes, or ask for the band to be reviewed.' },
  OFFER_BASE_PAY_MISSING: { text: 'This offer has no base pay (Salary) to check. Request changes.' },
  OFFER_BASE_CURRENCY_MIXED: { text: 'Base pay uses more than one currency. Request changes.' },
  DECISION_REASON_REQUIRED: { field: 'reason', text: 'Write a comment to request changes or reject.' },
  DECISION_INVALID: { text: 'That decision is not allowed.' },
  OFFER_PAY_INVALID: { field: 'pay', text: 'Check the pay: base pay above 0, allowances 0 or more, one currency.' },
  CURRENCY_INVALID: { field: 'pay', text: 'Pick a supported currency.' },
};

/** Body paths the drawer has an input for. */
export const DECISION_INPUTS = ['basePay', 'currency', 'allowances', 'components', 'reason'] as const;
const PAY_CODE_FIELD: Record<string, 'basePay' | 'currency'> = {
  OFFER_PAY_OUTSIDE_BAND: 'basePay',
  OFFER_BASE_PAY_MISSING: 'basePay',
  OFFER_BASE_CURRENCY_MIXED: 'currency',
};

export function decisionError(e: unknown): DecisionError {
  const d = domainError(e);
  const env = (e instanceof ApiError ? e.details : null) as { band?: Record<string, string | number | null>; offeredMonthlyBase?: number } | null;
  if (d?.code === 'OFFER_PAY_OUTSIDE_BUDGET' || d?.code === 'OFFER_BUDGET_CURRENCY_MISMATCH' || d?.code === 'OFFER_BASE_PAY_INVALID') {
    const field = d.code === 'OFFER_BUDGET_CURRENCY_MISMATCH' ? 'currency' : 'basePay';
    return { code: d.code, field: 'pay', text: d.message, inline: { byField: { [field]: d.message }, message: null, code: d.code } };
  }
  if (d?.code === 'OFFER_COMPONENT_INVALID') {
    return { code: d.code, field: 'pay', text: d.message };
  }
  if (d && TEXT[d.code]) {
    const base = {
      code: d.code,
      ...TEXT[d.code],
      ...(env?.band ? { band: env.band } : {}),
      ...(typeof env?.offeredMonthlyBase === 'number' ? { offered: env.offeredMonthlyBase } : {}),
    };
    const on = PAY_CODE_FIELD[d.code];
    return on ? { ...base, field: 'pay' as const, inline: { byField: { [on]: base.text }, message: null, code: d.code } } : base;
  }
  const x = e as { statusCode?: number; message?: string; details?: unknown } | null;
  if (x?.statusCode === 403) {
    return { code: d?.code, text: x?.message && d?.code ? x.message : 'You do not have permission to decide on this offer.' };
  }
  const inline = serverFormErrors(e);
  if (Object.keys(inline.byField).length) {
    const banner = bannerError(inline, DECISION_INPUTS);
    const payField = Object.keys(inline.byField).some((f) => /^(basePay|currency|allowances|components|pay)/.test(f));
    return { code: d?.code, ...(payField ? { field: 'pay' as const } : {}), text: banner ?? '', inline };
  }
  const fields = fieldsOf(x?.details);
  const payField = fields.some((f) => /^(basePay|currency|allowances|components)/.test(f));
  const text = [x?.message || 'Something went wrong. Try again.', fields.length ? `(${fields.join(', ')})` : ''].filter(Boolean).join(' ');
  return { code: d?.code, ...(payField ? { field: 'pay' as const } : {}), text };
}

function fieldsOf(details: unknown): string[] {
  const f = (details as { fields?: unknown } | null)?.fields;
  if (Array.isArray(f)) {
    return f
      .map((x) => (typeof x === 'string' ? x : String((x as { field?: string; property?: string })?.field ?? (x as { property?: string })?.property ?? '')))
      .filter(Boolean);
  }
  if (f && typeof f === 'object') return Object.keys(f);
  return [];
}

export const money = (n: number, currency?: string) =>
  `${new Intl.NumberFormat('en-GB', { maximumFractionDigits: 2 }).format(n)}${currency ? ` ${currency}` : ''}`;
