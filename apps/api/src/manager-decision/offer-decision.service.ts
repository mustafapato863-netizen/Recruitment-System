import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@recruitflow/database';
import type { AuthUser } from '@recruitflow/contracts';
import {
  calculateOfferCompensationSummary,
  computeCompensationDiff,
  fromMinorUnits,
  normalizeCompensationCurrency,
  normalizeCompensationFrequency,
  normalizeCompensationType,
  toMinorUnits,
  type CompensationDiff,
  type CompensationFrequency,
  type CompensationType,
} from '@recruitflow/validation';
import { PrismaService } from '../database/prisma.service';
import { UserPermissionsService } from '../common/user-permissions.service';
import { NotificationsService } from '../notifications/notifications.service';
import { canSeePay } from '../common/access/pay-visibility';
import { fileOwnerIds, isAdmin, isManagerOfFile } from './file-ownership';

export const approvalVacancySelect = {
  branchId: true,
  branch: { select: { name: true } },
  vacancyRequest: { select: { gradeId: true, grade: { select: { name: true } }, budgetMin: true, budgetMax: true, budgetCurrency: true, budgetPeriod: true } },
} satisfies Prisma.VacancySelect;

type PayValidationVacancy = Prisma.VacancyGetPayload<{ select: typeof approvalVacancySelect }>;
type PayValidation = { source: 'gradeBand'; bandId: string } | { source: 'requisitionBudget' };

export type ManagerDecision = 'Approve' | 'Reject' | 'RequestChanges';

export interface ManagerDecisionComponentInput {
  id?: string | undefined;
  type: CompensationType | string;
  name: string;
  amount: number;
  currency?: string | undefined;
  frequency?: CompensationFrequency | string | undefined;
  isTaxable?: boolean | undefined;
}

export interface ManagerDecisionInput {
  decision: ManagerDecision;
  reason?: string | null | undefined;
  basePay?: number | undefined;
  allowances?: Array<{ id?: string | undefined; name: string; amount: number; frequency?: string | undefined }> | undefined;
  currency?: string | undefined;
  components?: ManagerDecisionComponentInput[] | undefined;
  expectedUpdatedAt?: string | undefined;
  expectedVersionNumber?: number | undefined;
  expectedLockVersion?: number | undefined;
  confirmCompensationChange?: boolean | undefined;
}

export interface DecideOptions {
  requireExplicitConfirmation?: boolean;
  requireReason?: boolean;
}

/** Decision -> B5 version state (and offer status). Only "Pending Approval" versions can be decided. */
export const DECISION_OUTCOME: Record<ManagerDecision, { version: string; approvalStatus: string; offer: string; approvals: string }> = {
  Approve: { version: 'Approved', approvalStatus: 'Approved', offer: 'Approved', approvals: 'Approved' },
  RequestChanges: { version: 'Changes Requested', approvalStatus: 'Changes Requested', offer: 'Draft', approvals: 'Rejected' },
  // Mustafa: Reject withdraws only THIS version. The offer goes back to Draft and the file stays in Offer;
  // the owner drafts a new version or rejects the file.
  Reject: { version: 'Withdrawn', approvalStatus: 'Rejected', offer: 'Draft', approvals: 'Rejected' },
};

const isSalary = (component: { type: string }) => component.type.trim().toLowerCase() === 'salary';

/**
 * Monthly BASE pay from "Salary" components only (Annual / 12). Allowances and benefits
 * are excluded from the band check by design. Uses integer minor-unit math.
 */
export function monthlyBase(components: Array<{ type: string; amount: Prisma.Decimal | number | null; currency: string | null; frequency: string | null }>) {
  const salary = components.filter(isSalary);
  if (salary.length === 0) return null;
  const currencies = [...new Set(salary.map((c) => normalizeCompensationCurrency(c.currency, 'AED')))];
  if (currencies.length > 1) throw new ConflictException({ code: 'OFFER_BASE_CURRENCY_MIXED', message: 'Base pay components use more than one currency.' });
  let totalCents = 0;
  for (const c of salary) {
    const cents = toMinorUnits(c.amount);
    const freq = normalizeCompensationFrequency(c.frequency);
    totalCents += freq === 'Annual' ? Math.round(cents / 12) : cents;
  }
  return { amount: fromMinorUnits(totalCents), currency: currencies[0]! };
}

interface ExistingComponentRow {
  id: string;
  type: string;
  name: string;
  amount: Prisma.Decimal | number | null;
  currency: string | null;
  frequency: string | null;
  isTaxable?: boolean;
}

interface ReconciledComponents {
  toSupersedeIds: string[];
  toInsert: Array<{
    type: CompensationType;
    name: string;
    amount: number;
    currency: string;
    frequency: CompensationFrequency;
    isTaxable: boolean;
  }>;
  resulting: Array<{
    id?: string | undefined;
    type: CompensationType;
    name: string;
    amount: number;
    currency: string;
    frequency: CompensationFrequency;
    isTaxable: boolean;
  }>;
}

function sameComponentValues(
  existing: ExistingComponentRow,
  desired: { type: CompensationType; name: string; amount: number; currency: string; frequency: CompensationFrequency; isTaxable: boolean },
): boolean {
  return (
    normalizeCompensationType(existing.type) === desired.type &&
    existing.name.trim() === desired.name.trim() &&
    toMinorUnits(existing.amount) === toMinorUnits(desired.amount) &&
    normalizeCompensationCurrency(existing.currency, 'AED') === desired.currency &&
    normalizeCompensationFrequency(existing.frequency) === desired.frequency &&
    (existing.isTaxable ?? normalizeCompensationType(existing.type) === 'Salary') === desired.isTaxable
  );
}

function toResultingRow(c: ExistingComponentRow) {
  const type = normalizeCompensationType(c.type);
  return {
    id: c.id,
    type,
    name: c.name.trim(),
    amount: fromMinorUnits(toMinorUnits(c.amount)),
    currency: normalizeCompensationCurrency(c.currency, 'AED'),
    frequency: normalizeCompensationFrequency(c.frequency),
    isTaxable: c.isTaxable ?? type === 'Salary',
  };
}

function reconcileComponentsFromStructured(
  existingActive: ExistingComponentRow[],
  desiredInput: ManagerDecisionComponentInput[],
  fallbackCurrency: string,
): ReconciledComponents {
  const desired = desiredInput.map((c) => {
    const type = normalizeCompensationType(c.type);
    return {
      ...(c.id?.trim() ? { id: c.id.trim() } : {}),
      type,
      name: c.name.trim(),
      amount: fromMinorUnits(toMinorUnits(c.amount)),
      currency: normalizeCompensationCurrency(c.currency, fallbackCurrency),
      frequency: normalizeCompensationFrequency(c.frequency),
      isTaxable: c.isTaxable ?? type === 'Salary',
    };
  });

  const keptExistingIds = new Set<string>();
  const matchedDesiredIndices = new Set<number>();

  // Pass 1: preserve exact IDs when unchanged
  for (let di = 0; di < desired.length; di += 1) {
    const d = desired[di]!;
    if (!d.id) continue;
    const match = existingActive.find((e) => !keptExistingIds.has(e.id) && e.id === d.id && sameComponentValues(e, d));
    if (match) {
      keptExistingIds.add(match.id);
      matchedDesiredIndices.add(di);
    }
  }

  // Pass 2: preserve matching unchanged rows even if caller omitted ID
  for (let di = 0; di < desired.length; di += 1) {
    if (matchedDesiredIndices.has(di)) continue;
    const d = desired[di]!;
    const match = existingActive.find((e) => !keptExistingIds.has(e.id) && sameComponentValues(e, d));
    if (match) {
      keptExistingIds.add(match.id);
      matchedDesiredIndices.add(di);
    }
  }

  const toSupersedeIds = existingActive.filter((e) => !keptExistingIds.has(e.id)).map((e) => e.id);
  const toInsert = desired
    .filter((_, di) => !matchedDesiredIndices.has(di))
    .map(({ id: _omitId, ...rest }) => rest);

  const keptRows = existingActive.filter((e) => keptExistingIds.has(e.id)).map(toResultingRow);
  return {
    toSupersedeIds,
    toInsert,
    resulting: [...keptRows, ...toInsert],
  };
}

function reconcileComponentsFromLegacy(
  existingActive: ExistingComponentRow[],
  basePay: number,
  currency: string,
  allowances: Array<{ id?: string | undefined; name: string; amount: number; frequency?: string | undefined }> | undefined,
): ReconciledComponents {
  const existingSalaries = existingActive.filter((c) => normalizeCompensationType(c.type) === 'Salary');
  const existingAllowances = existingActive.filter((c) => normalizeCompensationType(c.type) === 'Allowance');
  const existingBenefits = existingActive.filter((c) => normalizeCompensationType(c.type) === 'Benefit');

  const toSupersedeIds: string[] = [];
  const toInsert: ReconciledComponents['toInsert'] = [];
  const resulting: ReconciledComponents['resulting'] = [];

  // 1. Always preserve Benefit components untouched
  for (const benefit of existingBenefits) {
    resulting.push(toResultingRow(benefit));
  }

  // 2. Salary: preserve exact existing row if unchanged, otherwise supersede & replace with 'Base pay'
  const basePayCents = toMinorUnits(basePay);
  const singleExistingSalary = existingSalaries.length === 1 ? existingSalaries[0] : undefined;
  if (
    singleExistingSalary &&
    toMinorUnits(singleExistingSalary.amount) === basePayCents &&
    normalizeCompensationCurrency(singleExistingSalary.currency, 'AED') === currency &&
    normalizeCompensationFrequency(singleExistingSalary.frequency) === 'Monthly'
  ) {
    resulting.push(toResultingRow(singleExistingSalary));
  } else {
    for (const s of existingSalaries) toSupersedeIds.push(s.id);
    const nextSalary = {
      type: 'Salary' as const,
      name: 'Base pay',
      amount: fromMinorUnits(basePayCents),
      currency,
      frequency: 'Monthly' as const,
      isTaxable: true,
    };
    toInsert.push(nextSalary);
    resulting.push(nextSalary);
  }

  // 3. Allowances: if omitted (undefined), preserve existing Allowance rows untouched.
  //    If supplied (including []), preserve matching unchanged Allowance IDs and supersede only modified/removed ones.
  if (allowances === undefined) {
    for (const a of existingAllowances) {
      resulting.push(toResultingRow(a));
    }
  } else {
    const allowanceReconcile = reconcileComponentsFromStructured(
      existingAllowances,
      allowances.map((a) => {
        const freq = normalizeCompensationFrequency(a.frequency);
        const amtCents = toMinorUnits(a.amount);
        const matchedExisting =
          (a.id ? existingAllowances.find((e) => e.id === a.id) : undefined) ??
          existingAllowances.find(
            (e) =>
              e.name.trim().toLowerCase() === a.name.trim().toLowerCase() &&
              toMinorUnits(e.amount) === amtCents &&
              normalizeCompensationCurrency(e.currency, 'AED') === currency &&
              normalizeCompensationFrequency(e.frequency) === freq,
          );
        return {
          ...(a.id ? { id: a.id } : {}),
          type: 'Allowance',
          name: a.name.trim(),
          amount: a.amount,
          currency,
          frequency: freq,
          isTaxable: matchedExisting ? (matchedExisting.isTaxable ?? true) : true,
        };
      }),
      currency,
    );
    toSupersedeIds.push(...allowanceReconcile.toSupersedeIds);
    toInsert.push(...allowanceReconcile.toInsert);
    resulting.push(...allowanceReconcile.resulting);
  }

  return { toSupersedeIds, toInsert, resulting };
}

function sanitizeDiffForError(diff: CompensationDiff) {
  const mapLine = (c: { id?: string | undefined; type: string; name: string; amount: number; currency: string; frequency: string; isTaxable: boolean }) => ({
    ...(c.id ? { id: c.id } : {}),
    type: c.type,
    name: c.name,
    amount: c.amount,
    currency: c.currency,
    frequency: c.frequency,
    isTaxable: c.isTaxable,
  });
  return {
    hasPayChange: diff.hasPayChange,
    added: diff.added.map(mapLine),
    updated: diff.updated.map((u) => ({
      before: mapLine(u.before),
      after: mapLine(u.after),
      amountDelta: u.amountDelta,
    })),
    removed: diff.removed.map(mapLine),
    beforeSummary: {
      monthlyRecurringTotal: diff.beforeSummary.monthlyRecurringTotal,
      annualRecurringTotal: diff.beforeSummary.annualRecurringTotal,
      oneTimeTotal: diff.beforeSummary.oneTimeTotal,
      primaryCurrency: diff.beforeSummary.primaryCurrency,
    },
    afterSummary: {
      monthlyRecurringTotal: diff.afterSummary.monthlyRecurringTotal,
      annualRecurringTotal: diff.afterSummary.annualRecurringTotal,
      oneTimeTotal: diff.afterSummary.oneTimeTotal,
      primaryCurrency: diff.afterSummary.primaryCurrency,
    },
  };
}

function auditCompensationSnapshot(
  components: ReadonlyArray<{ id?: string | undefined; type: string; name: string; amount: Prisma.Decimal | number | null; currency: string | null; frequency: string | null; isTaxable?: boolean }>,
) {
  const summary = calculateOfferCompensationSummary(components);
  return {
    summary: {
      monthlyRecurringTotal: summary.monthlyRecurringTotal,
      annualRecurringTotal: summary.annualRecurringTotal,
      oneTimeTotal: summary.oneTimeTotal,
      monthlyRecurringEquiv: summary.monthlyRecurringEquiv,
      annualizedRecurringEquiv: summary.annualizedRecurringEquiv,
      primaryCurrency: summary.primaryCurrency,
      byCurrency: summary.byCurrency,
    },
    components: components.map((c) => ({
      ...(c.id ? { id: c.id } : {}),
      type: normalizeCompensationType(c.type),
      name: c.name.trim(),
      amount: fromMinorUnits(toMinorUnits(c.amount)),
      currency: normalizeCompensationCurrency(c.currency, 'AED'),
      frequency: normalizeCompensationFrequency(c.frequency),
      isTaxable: c.isTaxable ?? normalizeCompensationType(c.type) === 'Salary',
    })),
  };
}

@Injectable()
export class OfferDecisionService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(UserPermissionsService) private readonly permissions: UserPermissionsService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {}

  async decide(
    user: AuthUser,
    offerId: string,
    versionId: string,
    input: ManagerDecisionInput,
    opts?: DecideOptions,
  ) {
    if (input.confirmCompensationChange === false) {
      throw new ConflictException({
        code: 'COMPENSATION_CHANGE_CONFIRMATION_REQUIRED',
        message: 'Compensation changes must be explicitly confirmed before approving.',
        details: { requiresConfirmation: true },
      });
    }

    const hasStructuredComponents = input.components !== undefined;
    const sendsPay = hasStructuredComponents || input.basePay !== undefined || input.allowances !== undefined || input.currency !== undefined;
    if (sendsPay) {
      const payField = hasStructuredComponents && input.basePay === undefined ? 'components' : 'basePay';
      if (input.decision !== 'Approve') {
        throw new BadRequestException({ code: 'VALIDATION_ERROR', field: payField, fields: { [payField]: ['Pay can only be sent with Approve.'] }, message: 'Pay can only be sent with Approve.' });
      }
      if (!(await canSeePay(this.permissions, user))) {
        throw new ForbiddenException({ code: 'OFFER_PAY_VIEW_REQUIRED', message: 'Sending offer pay needs the OFFER_PAY_VIEW permission.' });
      }
      if (hasStructuredComponents) {
        if (!Array.isArray(input.components) || input.components.length === 0) {
          throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'components', fields: { components: ['At least one compensation component is required.'] }, message: 'At least one compensation component is required.' });
        }
        for (let idx = 0; idx < input.components.length; idx += 1) {
          const comp = input.components[idx]!;
          if (!['Salary', 'Allowance', 'Benefit'].includes(comp.type)) {
            throw new BadRequestException({ code: 'OFFER_COMPONENT_INVALID', field: `components.${idx}.type`, fields: { [`components.${idx}.type`]: ['type must be Salary, Allowance, or Benefit.'] }, message: 'Component type must be Salary, Allowance, or Benefit.' });
          }
          if (!comp.name?.trim()) {
            throw new BadRequestException({ code: 'OFFER_COMPONENT_INVALID', field: `components.${idx}.name`, fields: { [`components.${idx}.name`]: ['Component name is required.'] }, message: 'Component name is required.' });
          }
          if (typeof comp.amount !== 'number' || !Number.isFinite(comp.amount) || comp.amount < 0) {
            throw new BadRequestException({ code: 'OFFER_COMPONENT_INVALID', field: `components.${idx}.amount`, fields: { [`components.${idx}.amount`]: ['Component amount must be a non-negative number.'] }, message: 'Component amount must be a non-negative number.' });
          }
          const compCurrency = comp.currency ?? input.currency;
          if (compCurrency !== undefined && !/^[A-Za-z]{3}$/.test(compCurrency)) {
            throw new BadRequestException({ code: 'OFFER_COMPONENT_INVALID', field: `components.${idx}.currency`, fields: { [`components.${idx}.currency`]: ['Currency must be a 3-letter code.'] }, message: 'Currency must be a 3-letter code.' });
          }
          if (comp.frequency !== undefined && !['Monthly', 'Annual', 'Once'].includes(comp.frequency)) {
            throw new BadRequestException({ code: 'OFFER_COMPONENT_INVALID', field: `components.${idx}.frequency`, fields: { [`components.${idx}.frequency`]: ['frequency must be Monthly, Annual, or Once.'] }, message: 'Component frequency must be Monthly, Annual, or Once.' });
          }
        }
      } else {
        if (input.basePay === undefined) throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'basePay', fields: { basePay: ['basePay is required when sending pay.'] }, message: 'basePay is required when sending pay.' });
        if (typeof input.basePay !== 'number' || !Number.isFinite(input.basePay) || input.basePay < 0) {
          throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'basePay', fields: { basePay: ['basePay must be a non-negative number.'] }, message: 'basePay must be a non-negative number.' });
        }
        if (!input.currency || !/^[A-Za-z]{3}$/.test(input.currency)) throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'currency', fields: { currency: ['A 3-letter currency is required when sending pay.'] }, message: 'A 3-letter currency is required when sending pay.' });
        if (input.allowances !== undefined) {
          if (!Array.isArray(input.allowances)) {
            throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'allowances', fields: { allowances: ['allowances must be an array.'] }, message: 'allowances must be an array.' });
          }
          for (let idx = 0; idx < input.allowances.length; idx += 1) {
            const allow = input.allowances[idx];
            if (!allow || typeof allow.name !== 'string' || !allow.name.trim()) {
              throw new BadRequestException({ code: 'VALIDATION_ERROR', field: `allowances.${idx}.name`, fields: { [`allowances.${idx}.name`]: ['Allowance name is required.'] }, message: 'Allowance name is required.' });
            }
            if (typeof allow.amount !== 'number' || !Number.isFinite(allow.amount) || allow.amount < 0) {
              throw new BadRequestException({ code: 'VALIDATION_ERROR', field: `allowances.${idx}.amount`, fields: { [`allowances.${idx}.amount`]: ['Allowance amount must be a non-negative number.'] }, message: 'Allowance amount must be a non-negative number.' });
            }
            if (allow.frequency !== undefined && !['Monthly', 'Annual', 'Once'].includes(allow.frequency)) {
              throw new BadRequestException({ code: 'VALIDATION_ERROR', field: `allowances.${idx}.frequency`, fields: { [`allowances.${idx}.frequency`]: ['Allowance frequency must be Monthly, Annual, or Once.'] }, message: 'Allowance frequency must be Monthly, Annual, or Once.' });
            }
          }
        }
      }
    }
    if (!(input.decision in DECISION_OUTCOME)) throw new BadRequestException({ code: 'DECISION_INVALID', field: 'decision', message: 'decision must be Approve, Reject or RequestChanges.' });
    const reason = input.reason?.trim() || null;
    if (input.decision !== 'Approve' && !reason) {
      throw new BadRequestException({ code: 'DECISION_REASON_REQUIRED', field: 'reason', message: 'A reason is required to reject or request changes.' });
    }
    if ((input.decision === 'RequestChanges' || opts?.requireReason) && input.decision !== 'Approve' && (!reason || reason.length < 3)) {
      throw new BadRequestException({ code: 'DECISION_REASON_REQUIRED', field: 'reason', message: 'Please provide a reason of at least 3 characters.' });
    }

    let expectedUpdatedAtDate: Date | undefined;
    if (input.expectedUpdatedAt !== undefined) {
      expectedUpdatedAtDate = new Date(input.expectedUpdatedAt);
      if (Number.isNaN(expectedUpdatedAtDate.getTime())) {
        throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'expectedUpdatedAt', fields: { expectedUpdatedAt: ['expectedUpdatedAt must be a valid timestamp.'] }, message: 'expectedUpdatedAt must be a valid timestamp.' });
      }
    }

    const version = await this.prisma.offerVersion.findFirst({
      where: { id: versionId, offerId, offer: { organizationId: user.organizationId } },
      include: {
        components: { where: { supersededAt: null } },
        offer: { include: { application: { include: { vacancy: { select: approvalVacancySelect } } } } },
      },
    });
    if (!version) throw new NotFoundException('Offer version not found.');
    const app = version.offer.application;

    const owners = await fileOwnerIds(this.prisma, app);
    // Ticket 16: never allow self-approval by the submitter or file owner.
    if (version.submittedById === user.userId || owners.includes(user.userId)) {
      throw new ForbiddenException({
        code: 'SELF_APPROVAL_FORBIDDEN',
        message: 'You cannot approve or decide on an offer you submitted or own.',
      });
    }
    if (isAdmin(user.roleCodes)) throw new ForbiddenException({ code: 'OFFER_DECISION_NOT_MANAGER', message: 'Only the file owner\'s manager can decide; administrators cannot.' });
    if (!(await isManagerOfFile(this.prisma, owners, user.userId))) {
      throw new ForbiddenException({ code: 'OFFER_DECISION_NOT_MANAGER', message: 'Only the manager of this file\'s owner can decide on its offer.' });
    }
    if (version.status !== 'Pending Approval' || version.offer.currentVersionId !== version.id) {
      throw new ConflictException({ code: 'OFFER_NOT_PENDING_APPROVAL', message: `Only the current version in Pending Approval can be decided (this one is ${version.status}).` });
    }

    const currentLockVersion = (version as { lockVersion?: number }).lockVersion;
    if (input.expectedLockVersion !== undefined && typeof currentLockVersion === 'number' && currentLockVersion !== input.expectedLockVersion) {
      throw new ConflictException({
        code: 'OFFER_LOCK_CONFLICT',
        message: 'This offer version changed while you were reviewing it. Reload and try again.',
        details: { currentLockVersion, expectedVersion: input.expectedLockVersion },
      });
    }
    if (input.expectedVersionNumber !== undefined && version.versionNumber !== input.expectedVersionNumber) {
      throw new ConflictException({
        code: 'OFFER_VERSION_CONFLICT',
        message: 'This offer version changed while you were reviewing it. Reload and try again.',
        details: { currentVersion: version.versionNumber },
      });
    }
    if (expectedUpdatedAtDate !== undefined && version.updatedAt && expectedUpdatedAtDate.getTime() !== new Date(version.updatedAt).getTime()) {
      throw new ConflictException({
        code: 'OFFER_VERSION_CONFLICT',
        message: 'This offer version changed while you were reviewing it. Reload and try again.',
        details: { currentVersion: version.versionNumber },
      });
    }

    const currency = normalizeCompensationCurrency(
      input.currency ?? version.components.find(isSalary)?.currency ?? version.components[0]?.currency,
      'AED',
    );
    const reconciled = sendsPay
      ? hasStructuredComponents
        ? reconcileComponentsFromStructured(version.components, input.components!, currency)
        : reconcileComponentsFromLegacy(version.components, input.basePay!, input.currency!.toUpperCase(), input.allowances)
      : null;

    const resultingComponents = reconciled ? reconciled.resulting : version.components.map(toResultingRow);
    const diff = computeCompensationDiff(version.components, resultingComponents, currency);

    if (
      opts?.requireExplicitConfirmation &&
      input.decision === 'Approve' &&
      version.components.length > 0 &&
      diff.hasPayChange &&
      input.confirmCompensationChange !== true
    ) {
      const showPay = await canSeePay(this.permissions, user);
      throw new ConflictException({
        code: 'COMPENSATION_CHANGE_CONFIRMATION_REQUIRED',
        message: 'Confirm the compensation changes before approving this offer.',
        details: {
          requiresConfirmation: true,
          ...(showPay ? { diff: sanitizeDiffForError(diff) } : {}),
        },
      });
    }

    const toDecimalish = (c: { type: string; amount: number; currency: string; frequency: string }) => ({ ...c, amount: c.amount as unknown as Prisma.Decimal | null, currency: c.currency as string | null, frequency: c.frequency as string | null });
    const payValidation = input.decision === 'Approve'
      ? await validateOfferBasePay(this.prisma, user.organizationId, () => canSeePay(this.permissions, user), resultingComponents.map(toDecimalish), app.vacancy)
      : null;

    const outcome = DECISION_OUTCOME[input.decision];
    const now = new Date();
    const beforeAudit = sendsPay ? auditCompensationSnapshot(version.components) : null;
    const afterAudit = sendsPay ? auditCompensationSnapshot(resultingComponents) : null;

    const decision = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.offerVersion.updateMany({
        where: {
          id: version.id,
          status: 'Pending Approval',
          ...(typeof currentLockVersion === 'number' ? { lockVersion: input.expectedLockVersion ?? currentLockVersion } : {}),
          ...(input.expectedVersionNumber !== undefined ? { versionNumber: input.expectedVersionNumber } : {}),
          ...(expectedUpdatedAtDate !== undefined ? { updatedAt: expectedUpdatedAtDate } : {}),
        },
        data: { status: outcome.version, approvalStatus: outcome.approvalStatus, lockVersion: { increment: 1 } },
      });
      if (locked.count !== 1) {
        const latest = typeof tx.offerVersion.findUnique === 'function'
          ? await tx.offerVersion.findUnique({ where: { id: version.id }, select: { status: true, versionNumber: true, lockVersion: true } })
          : null;
        if (latest && latest.status === 'Pending Approval') {
          if (input.expectedLockVersion !== undefined) {
            throw new ConflictException({
              code: 'OFFER_LOCK_CONFLICT',
              message: 'This offer version changed while you were reviewing it. Reload and try again.',
              details: { currentLockVersion: latest.lockVersion, expectedVersion: input.expectedLockVersion },
            });
          }
          throw new ConflictException({
            code: 'OFFER_VERSION_CONFLICT',
            message: 'This offer version changed while you were reviewing it. Reload and try again.',
            details: { currentVersion: latest.versionNumber },
          });
        }
        throw new ConflictException({ code: 'OFFER_NOT_PENDING_APPROVAL', message: 'This version was decided by someone else.' });
      }
      if (reconciled) {
        // B2-21: no hard delete. Only modified/removed rows are superseded; unchanged active rows keep their IDs.
        if (reconciled.toSupersedeIds.length > 0) {
          await tx.offerComponent.updateMany({
            where: { id: { in: reconciled.toSupersedeIds }, offerVersionId: version.id, supersededAt: null },
            data: { supersededAt: now },
          });
        }
        if (reconciled.toInsert.length > 0) {
          await tx.offerComponent.createMany({
            data: reconciled.toInsert.map((c) => ({ offerVersionId: version.id, ...c })),
          });
        }
        await tx.offerVersion.update({
          where: { id: version.id },
          data: {
            monthlyPackage: diff.afterSummary.monthlyRecurringEquiv,
            annualFixed: diff.afterSummary.annualizedRecurringEquiv,
          },
        });
      }
      await tx.offer.update({ where: { id: offerId }, data: { status: outcome.offer } });
      await tx.offerApproval.updateMany({
        where: { offerVersionId: version.id, status: 'Pending' },
        data: { status: outcome.approvals, approverUserId: user.userId, decidedAt: now, comment: reason ?? 'Approved by the manager on the file.' },
      });
      const row = await tx.offerVersionDecision.create({
        data: { organizationId: user.organizationId, offerVersionId: version.id, decision: input.decision, fromStatus: version.status, toStatus: outcome.version, reason, decidedById: user.userId, gradeBandId: payValidation?.source === 'gradeBand' ? payValidation.bandId : null },
      });
      await tx.auditLog.create({
        data: {
          action: 'OFFER_MANAGER_DECISION',
          actorUserId: user.userId,
          organizationId: user.organizationId,
          entityType: 'OfferVersion',
          entityId: version.id,
          result: input.decision.toUpperCase(),
          reason,
          ...(beforeAudit && afterAudit ? {
            beforeData: { status: version.status, ...beforeAudit } as unknown as Prisma.InputJsonValue,
            afterData: { status: outcome.version, ...afterAudit, diff: sanitizeDiffForError(diff) } as unknown as Prisma.InputJsonValue,
          } : {}),
        },
      });
      if (sendsPay && diff.hasPayChange && beforeAudit && afterAudit) {
        await tx.auditLog.create({
          data: {
            action: 'OFFER_COMPENSATION_CHANGED',
            actorUserId: user.userId,
            organizationId: user.organizationId,
            entityType: 'OfferVersion',
            entityId: version.id,
            result: 'SUCCESS',
            reason: 'Manager updated offer compensation on approval.',
            beforeData: beforeAudit as unknown as Prisma.InputJsonValue,
            afterData: { ...afterAudit, diff: sanitizeDiffForError(diff) } as unknown as Prisma.InputJsonValue,
          },
        });
      }
      if (payValidation?.source === 'requisitionBudget') await auditBudgetApproval(tx, user, version.id);
      return row;
    });

    for (const ownerId of owners) {
      await this.notifications.create({
        organizationId: user.organizationId, recipientUserId: ownerId, type: 'OfferManagerDecision',
        title: `Offer ${input.decision === 'RequestChanges' ? 'changes requested' : input.decision === 'Approve' ? 'approved' : 'rejected'}`,
        message: `${version.offer.offerCode} v${version.versionNumber}: ${input.decision}${reason ? ` (${reason})` : ''}.`,
        entityType: 'Offer', entityId: offerId,
      }).catch(() => undefined);
    }
    return { id: decision.id, offerId, offerVersionId: version.id, decision: input.decision, fromStatus: decision.fromStatus, toStatus: decision.toStatus, reason, decidedById: user.userId, decidedAt: decision.createdAt.toISOString() };
  }
}

/** Shared by both approval routes. A matching active band always takes precedence. */
export async function validateOfferBasePay(
  prisma: Pick<Prisma.TransactionClient, 'gradeBand'>,
  organizationId: string,
  canSeePayFn: () => Promise<boolean>,
  components: Parameters<typeof monthlyBase>[0],
  vacancy: PayValidationVacancy,
): Promise<PayValidation> {
  const base = monthlyBase(components);
  if (!base) throw new ConflictException({ code: 'OFFER_BASE_PAY_MISSING', message: 'The offer has no base pay (Salary) component.' });
  for (const salary of components.filter(isSalary)) {
    const period = (salary.frequency ?? 'Monthly').trim().toLowerCase();
    const cents = toMinorUnits(salary.amount);
    if (!Number.isSafeInteger(cents) || cents <= 0 || (period !== 'monthly' && period !== 'annual')) {
      throw new ConflictException({ code: 'OFFER_BASE_PAY_INVALID', message: 'Enter a positive monthly or annual base salary before approving.' });
    }
  }
  const gradeId = vacancy.vacancyRequest.gradeId;
  const band = gradeId ? await prisma.gradeBand.findFirst({
    where: { organizationId, gradeId, branchId: vacancy.branchId, currency: base.currency, status: 'Active' },
    orderBy: { createdAt: 'asc' },
  }) : null;
  const where = { grade: vacancy.vacancyRequest.grade?.name ?? null, site: vacancy.branch.name, currency: base.currency };
  if (!band) {
    const { budgetMin, budgetMax, budgetCurrency, budgetPeriod } = vacancy.vacancyRequest;
    const currency = budgetCurrency?.trim().toUpperCase();
    if (budgetMin == null || budgetMax == null || budgetMin <= 0 || budgetMax < budgetMin ||
        !currency || !/^[A-Z]{3}$/.test(currency) || (budgetPeriod !== 'Monthly' && budgetPeriod !== 'Annual')) {
      throw new ConflictException({ code: 'REQUISITION_SALARY_BUDGET_MISSING', message: 'No active pay band applies. Approval needs a complete requisition salary budget (minimum, maximum, currency and period).' });
    }
    if (base.currency !== currency) {
      throw new ConflictException({ code: 'OFFER_BUDGET_CURRENCY_MISMATCH', message: 'Base pay must use the same currency as the requisition salary budget.' });
    }
    // Compare annual cents without rounding a monthly equivalent before applying the limits.
    let annualCents = 0;
    for (const salary of components.filter(isSalary)) {
      const period = (salary.frequency ?? 'Monthly').trim().toLowerCase();
      const cents = toMinorUnits(salary.amount);
      if (!Number.isSafeInteger(cents) || cents <= 0 || (period !== 'monthly' && period !== 'annual')) {
        throw new ConflictException({ code: 'OFFER_BASE_PAY_INVALID', message: 'Enter a positive monthly or annual base salary before approving.' });
      }
      annualCents += cents * (period === 'annual' ? 1 : 12);
    }
    const budgetFactor = (budgetPeriod === 'Annual' ? 1 : 12) * 100;
    if (annualCents < budgetMin * budgetFactor || annualCents > budgetMax * budgetFactor) {
      const pay = await canSeePayFn();
      const range = `${currency} ${budgetMin.toLocaleString('en-GB')} to ${budgetMax.toLocaleString('en-GB')} ${budgetPeriod.toLowerCase()}`;
      throw new ConflictException({
        code: 'OFFER_PAY_OUTSIDE_BUDGET',
        message: pay ? `Base pay is outside the requisition salary budget (${range}).` : 'Base pay is outside the requisition salary budget.',
      });
    }
    return { source: 'requisitionBudget' };
  }
  const min = Number(band.minMonthlyBase); const max = Number(band.maxMonthlyBase);
  if (base.amount < min || base.amount > max) {
    const pay = await canSeePayFn();
    throw new ConflictException({
      code: 'OFFER_PAY_OUTSIDE_BAND',
      message: 'Base pay is outside the band for this job\'s grade, site and currency.',
      band: { id: band.id, ...where, ...(pay ? { minMonthlyBase: min, maxMonthlyBase: max } : {}) },
      ...(pay ? { offeredMonthlyBase: base.amount } : {}),
    });
  }
  return { source: 'gradeBand', bandId: band.id };
}

/** Keep an explicit, pay-free audit record in the same transaction as the approval. */
export async function auditBudgetApproval(tx: Pick<Prisma.TransactionClient, 'auditLog'>, user: AuthUser, versionId: string) {
  await tx.auditLog.create({ data: {
    action: 'OFFER_APPROVAL_REQUISITION_BUDGET', organizationId: user.organizationId, actorUserId: user.userId,
    entityType: 'OfferVersion', entityId: versionId, result: 'APPROVE',
    reason: 'Base pay was within the requisition salary budget; no active grade band applied.',
  } });
}
