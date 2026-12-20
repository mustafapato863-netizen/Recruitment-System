import { findActiveReason } from '../master-data/reason-lists';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { WorkflowBehaviorCode } from '@recruitflow/contracts';
import type { Prisma } from '@recruitflow/database';
import { inferStageBehaviorCode, isScreeningOutcomeReadyForInterview, resolveScreeningOutcomeBehavior } from '@recruitflow/validation';
import { eligibleCvDocumentWhere } from '../documents/cv-eligibility';
import { BASE_JOINING_CHECK_TYPES, JOINING_CHECK_LABELS, JOINING_CHECK_TYPES, assertCanMarkJoined, resolveSnapshot, type JoiningCheckType } from '../hiring/joining-policy';
import { evaluateInterviewReadiness, parseNoShowDecisionNote, type PipelineStageRoundInput } from '../interviews/interview-rules';

export { JOINING_CHECK_LABELS, JOINING_CHECK_TYPES, type JoiningCheckType };

/**
 * B5 (v2 §3 "Gates: five API checks", §8 table). Server-side, independent of
 * the configurable pipeline. Each blocked move is a 409 naming the gate.
 *
 *  # | From                 | To        | v2 requires                               | code
 *  1 | Applied or Screening | Interview | Screen note saved                         | GATE_SCREEN_NOTE_MISSING
 *  2 | Interview            | Offer     | Scorecard submitted                       | GATE_SCORECARD_NOT_SUBMITTED
 *  3 | Offer                | Pre-Hire  | (blank in v2) -> accepted offer version   | GATE_OFFER_NOT_ACCEPTED
 *  4 | Pre-Hire             | Joined    | the job snapshot's required joining checks                   | GATE_JOINING_CHECKS_INCOMPLETE
 *  5 | any open stage       | Rejected  | Reason (from rejection-reasons list)      | GATE_REJECT_REASON_REQUIRED
 */
export const GATE_CODES = {
  screenNote: 'GATE_SCREEN_NOTE_MISSING',
  scorecard: 'GATE_SCORECARD_NOT_SUBMITTED',
  offer: 'GATE_OFFER_NOT_ACCEPTED',
  joining: 'GATE_JOINING_CHECKS_INCOMPLETE',
  rejectReason: 'GATE_REJECT_REASON_REQUIRED',
  eligibleCv: 'ELIGIBLE_CV_REQUIRED',
} as const;

export async function hasEligibleCv(
  tx: Pick<Tx, 'candidateDocument'>,
  organizationId: string,
  candidateId: string,
): Promise<boolean> {
  if (typeof tx.candidateDocument?.count !== 'function') return false;
  const count = await tx.candidateDocument.count({
    where: {
      organizationId,
      candidateId,
      ...eligibleCvDocumentWhere(),
    },
  });
  return count > 0;
}

export async function assertEligibleCv(
  tx: Pick<Tx, 'candidateDocument'>,
  organizationId: string,
  candidateId: string,
): Promise<void> {
  if (!(await hasEligibleCv(tx, organizationId, candidateId))) {
    throw blocked(
      GATE_CODES.eligibleCv,
      'cv',
      'Upload a clean CV or Resume document before proceeding (non-CV attachments do not qualify).',
      ['eligible CV'],
    );
  }
}

export const DECLINED_OFFER_REASON = 'Declined offer';
export const REQUISITION_CANCELLED_REASON = 'Requisition cancelled';
export const WITHDRAWN_BY_CANDIDATE_REASON = 'Withdrawn by candidate';

/** Always valid even before an org's master data is seeded. */
export const SYSTEM_REJECTION_REASONS = [REQUISITION_CANCELLED_REASON, DECLINED_OFFER_REASON, WITHDRAWN_BY_CANDIDATE_REASON];

/** Typed checks. The Joined gate uses the case snapshot; this list is the historical universal set. */

type Tx = Prisma.TransactionClient;

/** Gate 409 body: always { code, gate, message, missing[] } (kept by the error normalizer). */
export function blocked(code: string, gate: string, message: string, missing: string[]): ConflictException {
  return new ConflictException({ code, gate, message, missing });
}

/** Missing typed checks (types, e.g. ['CONTRACT']). */
export async function missingJoiningChecks(tx: Pick<Tx, 'joiningCheck'>, applicationId: string): Promise<JoiningCheckType[]> {
  const done = await tx.joiningCheck.findMany({ where: { applicationId, verified: true }, select: { type: true } });
  return BASE_JOINING_CHECK_TYPES.filter((t) => !done.some((d) => d.type === t));
}

export async function assertJoiningChecks(tx: Pick<Tx, 'joiningCheck'>, applicationId: string): Promise<void> {
  const missing = await missingJoiningChecks(tx, applicationId);
  if (missing.length) {
    throw blocked(GATE_CODES.joining, 'joining-checks', `Joined needs ID, contract and SCFHS licence verified. Missing: ${missing.map((m) => JOINING_CHECK_LABELS[m]).join(', ')}.`, missing);
  }
}

/** Resolves a rejection reason against the org's active list (plus the system reasons). */
export async function resolveRejectionReason(tx: Tx, organizationId: string, reason: string | null | undefined, note?: string | null): Promise<string> {
  const text = reason?.trim() ?? '';
  if (!text) throw blocked(GATE_CODES.rejectReason, 'reject-reason', 'Rejected needs a reason from the rejection reasons list.', ['reason']);
  const system = SYSTEM_REJECTION_REASONS.find((r) => r.toLowerCase() === text.toLowerCase());
  if (system) return system;
  const value = await findActiveReason(tx, organizationId, 'rejection-reasons', text); // C3: shared reason-list base
  if (!value) throw blocked(GATE_CODES.rejectReason, 'reject-reason', `"${text}" is not in the rejection reasons list.`, ['reason']);
  // "Other" needs a free-text note; it is stored as "Other: <note>".
  if (value.name.toLowerCase() === 'other') {
    const free = note?.trim() ?? '';
    if (free.length < 3) throw new BadRequestException({ code: 'REASON_REQUIRED', field: 'note', message: 'Rejection reason "Other" needs a short note.' });
    return `Other: ${free}`;
  }
  return value.name;
}

export interface AssertStageGateOptions {
  fromBehavior?: WorkflowBehaviorCode;
  toBehavior?: WorkflowBehaviorCode;
  stages?: readonly PipelineStageRoundInput[];
  fromStageId?: string | null;
}

type InterviewReadinessCheckRow = {
  id: string;
  title?: string | null;
  interviewType?: string | null;
  stageContext?: string | null;
  status?: string | null;
  scheduledStart?: Date | null;
  scheduledEnd?: Date | null;
  attendees?: Array<{ userId: string; response?: string | null; user?: { displayName: string } | null }>;
  scorecards?: Array<{ interviewerId: string; status?: string | null }>;
};

async function resolveMasterDataOutcome(
  tx: Tx,
  organizationId: string | undefined,
  outcome: string,
): Promise<string | { code?: string | null; name?: string | null; metadata?: unknown }> {
  const mdDelegate = (tx as { masterDataValue?: { findFirst?: (args: unknown) => Promise<unknown> } }).masterDataValue;
  if (organizationId && typeof mdDelegate?.findFirst === 'function') {
    const catalogRow = (await mdDelegate.findFirst({
      where: {
        organizationId,
        category: 'screening-outcomes',
        status: 'Active',
        name: { equals: outcome, mode: 'insensitive' },
      },
      select: { code: true, name: true, metadata: true },
    })) as { code?: string | null; name?: string | null; metadata?: unknown } | null;
    if (catalogRow) return catalogRow;
  }
  return outcome;
}

async function assertInterviewReadinessForStages(
  tx: Tx,
  applicationId: string,
  stagesToCheck: readonly PipelineStageRoundInput[],
  targetLabel: string,
): Promise<void> {
  if (typeof tx.interview?.findMany === 'function') {
    const allInterviews = (await tx.interview.findMany({
      where: { applicationId },
      select: {
        id: true,
        title: true,
        interviewType: true,
        stageContext: true,
        status: true,
        scheduledStart: true,
        scheduledEnd: true,
        attendees: { select: { userId: true, response: true, user: { select: { displayName: true } } } },
        scorecards: { where: { status: 'Submitted' }, select: { interviewerId: true, status: true } },
      },
    })) as InterviewReadinessCheckRow[];

    const noteDelegate = (tx as { applicationNote?: { findMany?: (args: unknown) => Promise<unknown> } }).applicationNote;
    const decisionNotes =
      typeof noteDelegate?.findMany === 'function'
        ? ((await noteDelegate.findMany({
            where: { applicationId, content: { startsWith: '[No-show Decision:' } },
            orderBy: { createdAt: 'asc' },
            select: { content: true },
          })) as Array<{ content: string }>)
        : [];
    const noShowResolutions = decisionNotes
      .map((n) => parseNoShowDecisionNote(n.content))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));

    const readiness = evaluateInterviewReadiness({
      stages: stagesToCheck,
      interviews: allInterviews.map((iv) => ({
        id: iv.id,
        title: iv.title ?? 'Interview',
        interviewType: iv.interviewType ?? 'Interview',
        stageContext: iv.stageContext ?? null,
        status: iv.status ?? 'Completed',
        scheduledStart: iv.scheduledStart ?? new Date(0),
        scheduledEnd: iv.scheduledEnd ?? new Date(0),
        attendees: (iv.attendees ?? []).map((a) => ({
          userId: a.userId,
          response: a.response ?? null,
          user: a.user ?? null,
        })),
        scorecards: (iv.scorecards ?? []).map((s) => ({
          interviewerId: s.interviewerId,
          status: s.status ?? 'Submitted',
        })),
      })),
      noShowResolutions,
    });

    if (!readiness.readyForOffer) {
      if (readiness.unresolvedNoShows.length > 0) {
        throw blocked(
          'INTERVIEW_NOSHOW_UNRESOLVED',
          'interview-noshow',
          `Interview no-show requires rescheduling or a documented decision before advancing to ${targetLabel}: ${readiness.unresolvedNoShows.map((n) => n.title).join(', ')}.`,
          readiness.unresolvedNoShows.map((n) => n.title),
        );
      }
      if (readiness.missingScorecards.length > 0) {
        const pending = readiness.missingScorecards.map((m) => `${m.interviewerName} (${m.interviewTitle})`);
        throw blocked(
          GATE_CODES.scorecard,
          'scorecard',
          `All assigned interviewers must submit their scorecards before advancing to ${targetLabel}. Pending: ${pending.join(', ')}.`,
          pending,
        );
      }
      if (readiness.missingRounds.length > 0) {
        const missingRoundNames = readiness.missingRounds.map((r) => r.stageName);
        throw blocked(
          GATE_CODES.scorecard,
          'scorecard',
          `Complete all required interview rounds before advancing to ${targetLabel}. Missing: ${missingRoundNames.join(', ')}.`,
          missingRoundNames,
        );
      }
      throw blocked(GATE_CODES.scorecard, 'scorecard', `${targetLabel} needs a submitted interview scorecard.`, ['submitted scorecard']);
    }
  } else {
    const submitted = await tx.interviewScorecard.count({
      where: { status: 'Submitted', interview: { applicationId, status: { notIn: ['Cancelled', 'No-show'] } } },
    });
    if (submitted === 0) throw blocked(GATE_CODES.scorecard, 'scorecard', `${targetLabel} needs a submitted interview scorecard.`, ['submitted scorecard']);
  }
}

/** Gates 1-4 for a forward move. Gate 5 (reject) is resolveRejectionReason. */
export async function assertStageGate(
  tx: Tx,
  application: { id: string; organizationId?: string; stage: string },
  to: string,
  options?: AssertStageGateOptions,
): Promise<void> {
  const from = application.stage;

  let resolvedStages: readonly PipelineStageRoundInput[] = options?.stages ?? [];
  if (!options?.stages && application.organizationId) {
    const templateDelegate = (tx as { pipelineTemplate?: { findFirst?: (args: unknown) => Promise<unknown> } }).pipelineTemplate;
    if (typeof templateDelegate?.findFirst === 'function') {
      const defaultTemplate = (await templateDelegate.findFirst({
        where: { organizationId: application.organizationId, isDefault: true, status: { not: 'Archived' } },
        select: {
          stages: {
            where: { status: { not: 'Archived' } },
            orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
            select: { id: true, name: true, stageType: true, behaviorCode: true, sortOrder: true, status: true, isHiredStage: true },
          },
        },
      })) as { stages?: PipelineStageRoundInput[] } | null;
      resolvedStages = defaultTemplate?.stages ?? [];
    }
  }

  const fromStageCfg = resolvedStages.find(
    (s) => (options?.fromStageId && s.id === options.fromStageId) || s.name === from,
  );
  const toStageCfg = resolvedStages.find((s) => s.name === to);
  const fromBehavior: WorkflowBehaviorCode =
    options?.fromBehavior ??
    inferStageBehaviorCode({
      name: from,
      stageType: fromStageCfg?.stageType,
      behaviorCode: fromStageCfg?.behaviorCode,
      isHiredStage: fromStageCfg?.isHiredStage,
    });
  const toBehavior: WorkflowBehaviorCode =
    options?.toBehavior ??
    inferStageBehaviorCode({
      name: to,
      stageType: toStageCfg?.stageType,
      behaviorCode: toStageCfg?.behaviorCode,
      isHiredStage: toStageCfg?.isHiredStage,
    });

  const enteringInterviewFromScreening =
    (toBehavior === 'Interview' || toBehavior === 'Assessment') &&
    (fromBehavior === 'Applied' || fromBehavior === 'Screening' || fromBehavior === 'Rejected');

  if (enteringInterviewFromScreening) {
    const note = (await tx.screeningLog.findFirst({
      where: { applicationId: application.id, outcome: { not: '__discarded__' } },
      select: { outcome: true, notes: true, expectedSalary: true, salaryCurrency: true, salaryPeriod: true },
      orderBy: [{ screenedAt: 'desc' }, { createdAt: 'desc' }],
    })) as {
      outcome?: string;
      notes: string | null;
      expectedSalary: unknown;
      salaryCurrency?: string | null;
      salaryPeriod?: string | null;
    } | null;
    if (!note?.notes?.trim()) throw blocked(GATE_CODES.screenNote, 'screen-note', 'Interview needs a saved screen note.', ['screen note']);
    if (note.outcome) {
      const resolvedOutcome = await resolveMasterDataOutcome(tx, application.organizationId, note.outcome);
      if (!isScreeningOutcomeReadyForInterview(resolveScreeningOutcomeBehavior(resolvedOutcome))) {
        throw blocked(
          'SCREENING_OUTCOME_INVALID',
          'screening-outcome',
          'Screening outcome must be Passed before moving to Interview.',
          ['passed screening outcome'],
        );
      }
    }
    // Ticket 11: require Expected Salary recorded during Screening before moving to Interview (including direct Applied -> Interview).
    if ('expectedSalary' in note) {
      const hasExpectedSalary =
        (note.expectedSalary !== null && Number(note.expectedSalary) > 0) ||
        Boolean(
          await tx.screeningLog.findFirst({
            where: { applicationId: application.id, outcome: { not: '__discarded__' }, expectedSalary: { not: null } },
            select: { expectedSalary: true },
            orderBy: [{ screenedAt: 'desc' }, { createdAt: 'desc' }],
          }),
        );
      if (!hasExpectedSalary) {
        throw blocked(
          'EXPECTED_SALARY_REQUIRED',
          'expected-salary',
          'Record the candidate’s Expected Salary during screening before moving to Interview.',
          ['expected salary'],
        );
      }
    }
    if ('salaryPeriod' in note && !note.salaryPeriod) {
      throw blocked(
        'SCREENING_SALARY_PERIOD_REQUIRED',
        'salary-period',
        'Specify whether the candidate’s expected salary is Monthly or Annual before moving to Interview.',
        ['salary period'],
      );
    }
    if ('salaryCurrency' in note && !note.salaryCurrency?.trim()) {
      throw blocked(
        'SALARY_CURRENCY_REQUIRED',
        'salary-currency',
        'Specify the expected salary currency before moving to Interview.',
        ['salary currency'],
      );
    }
  }

  // R5 / R8: Advancing between custom interview/assessment rounds requires the current round
  // to have its scorecards submitted and no unresolved no-shows.
  if (
    (fromBehavior === 'Interview' || fromBehavior === 'Assessment') &&
    (toBehavior === 'Interview' || toBehavior === 'Assessment')
  ) {
    const roundStage = fromStageCfg ?? {
      id: options?.fromStageId ?? 'current-round',
      name: from,
      stageType: fromBehavior,
      behaviorCode: fromBehavior,
      sortOrder: 0,
      status: 'Active',
    };
    await assertInterviewReadinessForStages(tx, application.id, [roundStage], to);
  }

  if (toBehavior === 'Offer') {
    await assertInterviewReadinessForStages(tx, application.id, resolvedStages, 'Offer');
  }
  if (toBehavior === 'Pre-Hire') {
    const accepted = await tx.offerVersion.count({ where: { status: 'Accepted', offer: { applicationId: application.id } } });
    if (accepted === 0) throw blocked(GATE_CODES.offer, 'offer-accepted', 'Pre-Hire needs an accepted offer.', ['accepted offer']);
  }
  if (toBehavior === 'Joined') {
    await assertCanMarkJoined(tx, { applicationId: application.id, enforceActor: false, enforceRecord: false });
  }
}

export const REOPEN_TARGETS = ['Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire'];
export const REOPEN_EVIDENCE_TARGETS = new Set(['Interview', 'Offer', 'Pre-Hire']);

export async function assertReopenEvidence(
  tx: Partial<Pick<Tx, 'applicationStatusHistory' | 'candidateDocument' | 'screeningLog' | 'interview' | 'masterDataValue'>>,
  organizationId: string,
  application: { id: string; candidateId: string; stage?: string | undefined; updatedAt?: Date | string | null | undefined; reopenEvidenceVerified?: boolean | null | undefined },
  opts: { reopenEvidenceVerified?: boolean | undefined } = {},
): Promise<boolean> {
  if (opts.reopenEvidenceVerified === true || application.reopenEvidenceVerified === true) {
    return true;
  }

  let rejectedAt: Date | null = null;
  if (typeof tx.applicationStatusHistory?.findFirst === 'function') {
    const toStageFilter =
      application.stage && application.stage !== 'Rejected'
        ? { in: ['Rejected', application.stage] }
        : 'Rejected';
    const lastReject = await tx.applicationStatusHistory.findFirst({
      where: { applicationId: application.id, toStage: toStageFilter },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (lastReject?.createdAt) {
      rejectedAt = lastReject.createdAt;
    }
  }
  if (!rejectedAt && application.updatedAt) {
    const parsed = application.updatedAt instanceof Date ? application.updatedAt : new Date(application.updatedAt);
    if (!Number.isNaN(parsed.getTime())) rejectedAt = parsed;
  }
  const since = rejectedAt ?? new Date(0);

  if (typeof tx.candidateDocument?.findFirst === 'function') {
    const freshCv = await tx.candidateDocument.findFirst({
      where: {
        organizationId,
        candidateId: application.candidateId,
        createdAt: { gt: since },
        ...eligibleCvDocumentWhere(),
      },
      select: { id: true },
    });
    if (freshCv) return true;
  }

  const nonPassingScreeningOutcomes = [
    '__discarded__',
    'Failed',
    'Hold',
    'On Hold',
    'InformationRequested',
    'Information Requested',
  ];
  const isPassedScreen = async (row: { outcome?: string | null } | null | undefined): Promise<boolean> => {
    if (!row?.outcome) return false;
    const resolvedOutcome = await resolveMasterDataOutcome(tx as Tx, organizationId, row.outcome);
    return isScreeningOutcomeReadyForInterview(resolveScreeningOutcomeBehavior(resolvedOutcome));
  };

  if (typeof tx.screeningLog?.findMany === 'function') {
    const freshScreens = await tx.screeningLog.findMany({
      where: {
        organizationId,
        applicationId: application.id,
        outcome: { notIn: nonPassingScreeningOutcomes },
        createdAt: { gt: since },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, outcome: true },
    });
    for (const screen of freshScreens) {
      if (await isPassedScreen(screen)) return true;
    }
  } else if (typeof tx.screeningLog?.findFirst === 'function') {
    const freshScreen = await tx.screeningLog.findFirst({
      where: {
        organizationId,
        applicationId: application.id,
        outcome: { notIn: nonPassingScreeningOutcomes },
        createdAt: { gt: since },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, outcome: true },
    });
    if (await isPassedScreen(freshScreen)) return true;
  }

  if (typeof tx.interview?.findFirst === 'function') {
    const freshInterview = await tx.interview.findFirst({
      where: {
        organizationId,
        applicationId: application.id,
        status: { not: 'Cancelled' },
        createdAt: { gt: since },
      },
      select: { id: true },
    });
    if (freshInterview) return true;
  }

  throw blocked(
    'REOPEN_EVIDENCE_REQUIRED',
    'reopen-evidence',
    'Reopening a rejected application directly past Screening requires fresh or revalidated evidence.',
    ['fresh or revalidated evidence'],
  );
}

/**
 * B5 (Mustafa): reopening a Rejected file to Applied/Screening/Interview is
 * allowed only for the file's owner or the owner's manager (403 otherwise),
 * with a reason (400 otherwise). The caller writes the history row and clears
 * Application.rejectionReason (the rejection stays in history with its reason).
 * Owner signals (B1 not on this base): primaryRecruiterId, taskOwnerId, or the
 * job's active PRIMARY assignee. TODO(B1): use file-access.ts ownership once #4 merges.
 */
export async function assertReopenAllowed(
  tx: Tx,
  application: { id: string; vacancyId: string; primaryRecruiterId?: string | null | undefined; taskOwnerId?: string | null | undefined },
  actorUserId: string,
  reason: string | null | undefined,
): Promise<string> {
  const text = reason?.trim() ?? '';
  if (!text) throw new BadRequestException({ code: 'REOPEN_REASON_REQUIRED', message: 'A reason is required to reopen a rejected application.' });
  const primary = await tx.vacancyAssignment.findMany({
    where: { vacancyId: application.vacancyId, isActive: true, assignmentKind: 'PRIMARY' },
    select: { userId: true },
  });
  const owners = new Set([application.primaryRecruiterId, application.taskOwnerId, ...primary.map((p) => p.userId)].filter((x): x is string => Boolean(x)));
  if (owners.has(actorUserId)) return text;
  const managed = await tx.user.count({ where: { id: { in: [...owners] }, managerId: actorUserId } });
  if (managed > 0) return text;
  throw new ForbiddenException({ code: 'REOPEN_NOT_OWNER', message: 'Only the owner of this file or their manager can reopen it.' });
}

export type GateKey = 'screen-note' | 'scorecard' | 'offer-accepted' | 'joining-checks' | 'reject-reason';
export interface GateState { gate: GateKey; code: string; met: boolean; missing: string[] }

/**
 * B5/E3: state of the five gates for a page of applications (batched, read-only).
 * met = the gate's requirement is satisfied today. Gate 5 (reject reason) is only
 * "met" for a Rejected file that carries a reason; for open files it reports
 * missing ['reason'] because a reason must be given at the time of rejecting.
 */
export async function gateStates(
  tx: Pick<Tx, 'screeningLog' | 'interviewScorecard' | 'offerVersion' | 'joiningCheck'> & {
    interview?: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findMany(args: unknown): Promise<any>;
    };
    application?: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findMany(args: unknown): Promise<any>;
    };
  },
  apps: Array<{ id: string; stage: string; rejectionReason?: string | null }>,
): Promise<Map<string, GateState[]>> {
  const ids = apps.map((a) => a.id);
  const out = new Map<string, GateState[]>();
  if (!ids.length) return out;
  const profiles: Array<{ id: string; hiringCase: { requirementSnapshot: unknown } | null; vacancy: { position: { metadata: unknown } | null } }> = typeof tx.application?.findMany === 'function'
    ? await tx.application.findMany({
      where: { id: { in: ids } },
      select: { id: true, hiringCase: { select: { requirementSnapshot: true } }, vacancy: { select: { position: { select: { metadata: true } } } } },
    })
    : [];
  const required = new Map(profiles.map((row) => [row.id, resolveSnapshot(row.hiringCase?.requirementSnapshot, row.vacancy.position?.metadata).checks]));
  const [notes, cards, activeInterviews, offers, checks] = await Promise.all([
    tx.screeningLog.findMany({ where: { applicationId: { in: ids }, notes: { not: null } }, select: { applicationId: true, notes: true } }),
    tx.interviewScorecard.findMany({ where: { status: 'Submitted', interview: { applicationId: { in: ids }, status: { notIn: ['Cancelled', 'No-show'] }, OR: [{ stageContext: null }, { stageContext: { not: 'Pre-Hire' } }] } }, select: { interview: { select: { applicationId: true } } } }),
    typeof tx.interview?.findMany === 'function'
      ? tx.interview.findMany({
        where: { applicationId: { in: ids }, status: { notIn: ['Cancelled', 'No-show'] }, OR: [{ stageContext: null }, { stageContext: { not: 'Pre-Hire' } }] },
        select: {
          applicationId: true,
          attendees: { select: { userId: true } },
          scorecards: { where: { status: 'Submitted' }, select: { interviewerId: true } },
        },
      })
      : Promise.resolve([]),
    tx.offerVersion.findMany({ where: { status: 'Accepted', offer: { applicationId: { in: ids } } }, select: { offer: { select: { applicationId: true } } } }),
    tx.joiningCheck.findMany({ where: { applicationId: { in: ids }, verified: true }, select: { applicationId: true, type: true } }),
  ]);
  const noted = new Set(notes.filter((n) => n.notes?.trim()).map((n) => n.applicationId));
  const carded = new Set(cards.map((c) => c.interview.applicationId));
  const interviewsByApp = new Map<string, Array<{ attendees: Array<{ userId: string }>; scorecards: Array<{ interviewerId: string }> }>>();
  for (const iv of activeInterviews) {
    const list = interviewsByApp.get(iv.applicationId) ?? [];
    list.push(iv);
    interviewsByApp.set(iv.applicationId, list);
  }
  const accepted = new Set(offers.map((o) => o.offer.applicationId));
  for (const a of apps) {
    const appInterviews = interviewsByApp.get(a.id);
    const scorecardMet = appInterviews
      ? appInterviews.length > 0 && appInterviews.every((iv) => {
        const submitted = new Set(iv.scorecards.map((s) => s.interviewerId));
        return iv.attendees.length > 0
          ? iv.attendees.every((att) => submitted.has(att.userId))
          : submitted.size > 0;
      })
      : carded.has(a.id);
    const done = new Set(checks.filter((c) => c.applicationId === a.id).map((c) => c.type));
    const needed = required.get(a.id) ?? [...BASE_JOINING_CHECK_TYPES];
    const missingChecks = needed.filter((t) => !done.has(t));
    const rejectedWithReason = a.stage === 'Rejected' && Boolean(a.rejectionReason?.trim());
    out.set(a.id, [
      { gate: 'screen-note', code: GATE_CODES.screenNote, met: noted.has(a.id), missing: noted.has(a.id) ? [] : ['screen note'] },
      { gate: 'scorecard', code: GATE_CODES.scorecard, met: scorecardMet, missing: scorecardMet ? [] : ['submitted scorecard'] },
      { gate: 'offer-accepted', code: GATE_CODES.offer, met: accepted.has(a.id), missing: accepted.has(a.id) ? [] : ['accepted offer'] },
      { gate: 'joining-checks', code: GATE_CODES.joining, met: missingChecks.length === 0, missing: [...missingChecks] },
      { gate: 'reject-reason', code: GATE_CODES.rejectReason, met: rejectedWithReason, missing: rejectedWithReason ? [] : ['reason'] },
    ]);
  }
  return out;
}
