/**
 * B5 (#11 @e2f1296) gates and domain errors. The shared registry in @recruitflow/contracts
 * is now the error normalizer's allowlist, so every custom code (GATE_*, room, scorecard,
 * offer, B3, B6, B7) reaches the client as `code`, and gate 409s also carry
 * `{ gate, missing[] }`. No message matching: we read the code.
 */
export const GATE_CODES = [
  'GATE_SCREEN_NOTE_MISSING',
  'GATE_SCORECARD_NOT_SUBMITTED',
  'GATE_OFFER_NOT_ACCEPTED',
  'GATE_JOINING_CHECKS_INCOMPLETE',
  'GATE_REJECT_REASON_REQUIRED',
  'EXPECTED_SALARY_REQUIRED',
  'GATE_ASSESSMENT_INCOMPLETE',
  'ELIGIBLE_CV_REQUIRED',
] as const;
export type GateCode = (typeof GATE_CODES)[number];

/** Clear inline copy per gate (v2 §8 + Phase 2 workflow hardening). */
export const GATE_COPY: Record<GateCode, { gate: string; message: string; fix: string }> = {
  GATE_SCREEN_NOTE_MISSING: { gate: 'Screen note', message: 'Interview needs a saved screen note.', fix: 'Log the screen with a note first.' },
  EXPECTED_SALARY_REQUIRED: { gate: 'Expected salary', message: 'Interview needs an expected salary recorded during screening.', fix: 'Record the candidate\'s expected salary on the screening page first.' },
  GATE_SCORECARD_NOT_SUBMITTED: { gate: 'Scorecard', message: 'Offer needs submitted interview scorecards from all assigned interviewers.', fix: 'Submit or chase pending scorecards first.' },
  GATE_OFFER_NOT_ACCEPTED: { gate: 'Offer accepted', message: 'Pre-hire needs an accepted offer.', fix: 'Record the candidate\'s acceptance first.' },
  GATE_JOINING_CHECKS_INCOMPLETE: { gate: 'Joining checks', message: 'Joined needs this job\'s required checks verified.', fix: 'Verify each required check in the pre-hire checklist.' },
  GATE_REJECT_REASON_REQUIRED: { gate: 'Reject reason', message: 'Rejected needs a reason from the rejection reasons list.', fix: 'Pick a reason.' },
  GATE_ASSESSMENT_INCOMPLETE: { gate: 'Pre-hire assessment', message: 'Required pre-hire assessment scorecards are not submitted yet.', fix: 'Complete the pre-hire assessment scorecard first.' },
  ELIGIBLE_CV_REQUIRED: { gate: 'Eligible CV', message: 'A valid CV or Resume document is required.', fix: 'Upload an eligible CV or Resume first.' },
};

/** Phase 2 domain/validation messages mapped by stable error code. */
export const DOMAIN_ERROR_COPY: Record<string, string> = {
  SCREENING_SALARY_PERIOD_REQUIRED: 'Choose whether the salary is Monthly or Annual.',
  SCREENING_SALARY_OUT_OF_RANGE: 'Expected salary is outside the allowed vacancy salary range.',
  SCREENING_OUTCOME_INVALID: 'This screening outcome does not allow advancing to Interview.',
  INTERVIEW_NOSHOW_UNRESOLVED: 'Resolve the no-show interview with a documented note before advancing.',
  OFFER_VERSION_WITHDRAWN: 'This offer version was withdrawn and cannot be modified. Create a new offer version or close the application.',
  OFFER_REAPPROVAL_REQUIRED: 'Offer terms changed after approval and require manager re-approval.',
  OFFER_LOCK_CONFLICT: 'This offer was updated by someone else. Reload to see the latest version.',
  REOPEN_EVIDENCE_REQUIRED: 'Fresh or revalidated evidence confirmation is required to skip past Screening.',
  POSTPONE_REASON_REQUIRED: 'Write a reason for postponing the joining date.',
  CANDIDATE_BLACKLISTED: 'This candidate is blacklisted and cannot be reopened or moved forward.',
  CANDIDATE_ARCHIVED: 'This candidate is archived and cannot be reopened.',
  CANDIDATE_ANONYMIZED: 'This candidate has been anonymized and cannot be reopened.',
  JOINING_ALREADY_RECORDED: 'Joining is already confirmed and locked.',
};

/** Registry codes that only say "generic failure": not a domain answer. */
const GENERIC = new Set(['VALIDATION_ERROR', 'UNAUTHENTICATED', 'SESSION_EXPIRED', 'FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'RATE_LIMITED', 'INTERNAL_ERROR', 'INTEGRATION_UNAVAILABLE', 'TOKEN_INVALID', 'TOKEN_EXPIRED']);

export interface DomainError { code: string; message: string; statusCode?: number; gate?: GateCode; gateKey?: string; missing?: string[] }

/** The domain code of an ApiError (or null for generic/unknown failures). */
export function domainError(error: unknown): DomainError | null {
  if (!error || typeof error !== 'object') return null;
  const e = error as { code?: unknown; message?: unknown; statusCode?: unknown; gate?: unknown; missing?: unknown; details?: unknown };
  const body = (e.details && typeof e.details === 'object' ? e.details : {}) as { code?: unknown; message?: unknown; gate?: unknown; missing?: unknown };
  const code = typeof e.code === 'string' ? e.code : typeof body.code === 'string' ? body.code : undefined;
  if (!code || GENERIC.has(code)) return null;
  const message = typeof body.message === 'string' ? body.message : typeof e.message === 'string' ? e.message : '';
  const missingRaw = Array.isArray(e.missing) ? e.missing : Array.isArray(body.missing) ? body.missing : undefined;
  const gateKey = typeof e.gate === 'string' ? e.gate : typeof body.gate === 'string' ? body.gate : undefined;
  const isGate = (GATE_CODES as readonly string[]).includes(code);
  return {
    code, message, ...(typeof e.statusCode === 'number' ? { statusCode: e.statusCode } : {}),
    ...(isGate ? { gate: code as GateCode } : {}), ...(gateKey ? { gateKey } : {}),
    ...(missingRaw ? { missing: missingRaw.filter((m): m is string => typeof m === 'string') } : {}),
  };
}
/** @deprecated name kept for call sites; same as domainError. */
export const gateFromError = domainError;

/** B5 typed joining checks (gate 4). */
export const JOINING_CHECK_TYPES = [
  { type: 'ID', label: 'ID' },
  { type: 'CONTRACT', label: 'Contract' },
  { type: 'SCFHS_LICENCE', label: 'SCFHS licence' },
] as const;
export type JoiningCheckType = (typeof JOINING_CHECK_TYPES)[number]['type'];

export const SYSTEM_REJECTION_REASONS = ['Requisition cancelled', 'Declined offer', 'Withdrawn by candidate'];
export const WITHDRAWN_BY_CANDIDATE_REASON = 'Withdrawn by candidate';
