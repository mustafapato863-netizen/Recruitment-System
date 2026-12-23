import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { inferStageBehaviorCode } from '@recruitflow/validation';
import type { Prisma } from '@recruitflow/database';
import { recordJoin } from '../vacancy-core/vacancy-lifecycle';

/**
 * Job-profile joining rules shared by the application-stage path and the hiring-case path.
 * A stored snapshot wins over the current job profile, so later configuration does not rewrite an accepted case.
 */
export const BASE_JOINING_CHECK_TYPES = ['ID', 'CONTRACT', 'SCFHS_LICENCE'] as const;
export const JOINING_CHECK_TYPES = ['ID', 'CONTRACT', 'SCFHS_LICENCE', 'REFERENCE'] as const;
export type JoiningCheckType = (typeof JOINING_CHECK_TYPES)[number];
export const JOINING_CHECK_LABELS: Record<JoiningCheckType, string> = {
  ID: 'ID',
  CONTRACT: 'contract',
  SCFHS_LICENCE: 'SCFHS licence',
  REFERENCE: 'reference check',
};

export type RequirementProfile = 'technical' | 'clinical' | 'legacy';

export interface RequirementSnapshot {
  profile: RequirementProfile;
  checks: JoiningCheckType[];
}

export const RECORD_ACTUAL_JOINING = 'RECORD_ACTUAL_JOINING';

export function joiningTypeForRequirement(req: { type: string; name: string }): JoiningCheckType | null {
  if (req.type === 'License' || req.name === 'SCFHS licence') return 'SCFHS_LICENCE';
  if (req.type === 'Reference' || req.name === 'Reference check') return 'REFERENCE';
  if (req.name === 'Identity Document') return 'ID';
  if (req.name === 'Employment contract' || req.name === 'Background Check') return 'CONTRACT';
  return null;
}

export function complianceNameForCheck(type: JoiningCheckType): string {
  if (type === 'ID') return 'Identity Document';
  if (type === 'CONTRACT') return 'Employment contract';
  if (type === 'REFERENCE') return 'Reference check';
  return 'SCFHS licence';
}

const CHECKS: Record<RequirementProfile, JoiningCheckType[]> = {
  technical: ['ID', 'CONTRACT'],
  clinical: ['ID', 'CONTRACT', 'SCFHS_LICENCE'],
  legacy: ['ID', 'CONTRACT', 'SCFHS_LICENCE'],
};

export interface JoiningActor {
  userId: string;
  organizationId: string;
  permissions: readonly string[];
}

export interface JoiningCheckFact {
  type: string;
  verified: boolean;
  expiryDate?: Date | string | null;
  documentId?: string | null;
}

export interface JoiningFacts {
  organizationId: string;
  actor?: JoiningActor | null;
  enforceActor: boolean;
  enforceRecord: boolean;
  actualJoiningDate: Date | null;
  caseOwnerId: string | null;
  primaryRecruiterId: string | null;
  vacancyPrimaryRecruiterId: string | null;
  snapshot: RequirementSnapshot;
  acceptedOfferVersionId: string | null;
  hiringCaseStatus: string | null;
  approvalFingerprint: string | null;
  approvals: Array<{ status: string; invalidatedAt?: Date | string | null; decisionFingerprint?: string | null; roleCode?: string | null }>;
  checks: JoiningCheckFact[];
  joinedHeadcount: number;
  approvedHeadcount: number;
  /**
   * R7: Whether a Pre-Hire Assessment is required by the vacancy's configured workflow
   * (or an existing Pre-Hire Assessment interview/requirement). Defaults to `true`
   * so legacy unit tests remain strict unless explicitly configured without Assessment.
   */
  assessmentRequired?: boolean;
  /**
   * Ticket 04 / Meeting notes 2026-11-25 (item 3): Pre-Hire Assessment interviews
   * scheduled for this application. Completing a first-stage interview does NOT satisfy
   * a scheduled Pre-Hire assessment; every assigned interviewer on an active assessment
   * must submit their scorecard before completing hire/joining.
   */
  assessmentInterviews?: Array<{
    title: string;
    status: string;
    attendeeCount?: number;
    submittedScorecardCount?: number;
  }>;
}

export interface JoiningBlock {
  ok: false;
  httpStatus: 400 | 403 | 404 | 409;
  code: string;
  message: string;
  missing: string[];
  gate?: string;
}

export interface JoiningAllow {
  ok: true;
  snapshot: RequirementSnapshot;
  fingerprint: string;
}

export type JoiningDecision = JoiningAllow | JoiningBlock;

export function isJoiningCheckType(value: string): value is JoiningCheckType {
  return (JOINING_CHECK_TYPES as readonly string[]).includes(value);
}

export function requirementProfileFromMetadata(metadata: unknown): RequirementProfile | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const value = (metadata as { requirementProfile?: unknown; joiningProfile?: unknown }).requirementProfile
    ?? (metadata as { joiningProfile?: unknown }).joiningProfile;
  if (value === 'clinical' || value === 'technical') return value;
  return null;
}

export function parseSnapshot(value: unknown): RequirementSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const profile = (value as { profile?: unknown }).profile;
  const checks = (value as { checks?: unknown }).checks;
  if (profile !== 'technical' && profile !== 'clinical' && profile !== 'legacy') return null;
  if (!Array.isArray(checks)) return null;
  const typed = checks.filter(isJoiningCheckType);
  if (!typed.length) return null;
  return { profile, checks: typed };
}

/** Stored snapshot first. An explicit job profile is next. Anything else keeps the historical three checks. */
export function resolveSnapshot(stored: unknown, positionMetadata: unknown): RequirementSnapshot {
  const parsed = parseSnapshot(stored);
  if (parsed) return parsed;
  return snapshotForNewCase(positionMetadata);
}

export function snapshotForNewCase(positionMetadata: unknown): RequirementSnapshot {
  const configured = requirementProfileFromMetadata(positionMetadata);
  const profile = configured ?? 'legacy';
  const meta = (positionMetadata && typeof positionMetadata === 'object' ? positionMetadata : {}) as {
    referenceCheckRequired?: boolean;
    requiredChecks?: unknown[];
  };
  const wantsReference = meta.referenceCheckRequired === true
    || (Array.isArray(meta.requiredChecks) && meta.requiredChecks.includes('REFERENCE'));
  const checks = [...CHECKS[profile]];
  if (wantsReference && !checks.includes('REFERENCE')) checks.push('REFERENCE');
  return { profile, checks };
}

export function compliancePlan(snapshot: RequirementSnapshot): Array<{ type: string; name: string; isRequired: boolean }> {
  if (snapshot.profile === 'legacy') {
    const items = [
      { type: 'Document', name: 'Identity Document', isRequired: true },
      { type: 'Check', name: 'Background Check', isRequired: true },
      { type: 'License', name: 'SCFHS licence', isRequired: true },
    ];
    if (snapshot.checks.includes('REFERENCE')) {
      items.push({ type: 'Check', name: 'Reference check', isRequired: true });
    }
    return items;
  }
  const items = [
    { type: 'Document', name: 'Identity Document', isRequired: true },
    { type: 'Document', name: 'Employment contract', isRequired: true },
  ];
  if (snapshot.checks.includes('SCFHS_LICENCE')) {
    items.push({ type: 'License', name: 'SCFHS licence', isRequired: true });
  }
  if (snapshot.checks.includes('REFERENCE')) {
    items.push({ type: 'Check', name: 'Reference check', isRequired: true });
  }
  return items;
}

export function isResponsibleRecruiter(actorUserId: string, parties: {
  caseOwnerId?: string | null;
  primaryRecruiterId?: string | null;
  vacancyPrimaryRecruiterId?: string | null;
}): boolean {
  return [parties.caseOwnerId, parties.primaryRecruiterId, parties.vacancyPrimaryRecruiterId].includes(actorUserId);
}

function day(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

export function caseFingerprint(input: {
  snapshot: RequirementSnapshot;
  acceptedOfferVersionId: string | null;
  checks: JoiningCheckFact[];
}): string {
  const checks = input.snapshot.checks.map((type) => {
    const row = input.checks.find((item) => item.type === type);
    return [
      type,
      row?.verified ? '1' : '0',
      day(row?.expiryDate) ?? '',
      row?.documentId ?? '',
    ].join(':');
  }).join(',');
  return `profile:${input.snapshot.profile}|offer:${input.acceptedOfferVersionId ?? ''}|${checks}`;
}

export const preHireAssessmentQuery = {
  where: { interviewType: 'Assessment', stageContext: 'Pre-Hire' },
  select: {
    title: true,
    status: true,
    attendees: { select: { userId: true } },
    scorecards: { where: { status: 'Submitted' }, select: { interviewerId: true } },
  },
} as const;

export function panelAssessmentFacts(interviews: LoadedApplication['interviews']) {
  return (interviews ?? []).map((interview) => {
    const submitted = new Set(interview.scorecards?.map((card) => card.interviewerId));
    const panel = interview.attendees ?? [];
    return {
      title: interview.title,
      status: interview.status,
      attendeeCount: panel.length,
      submittedScorecardCount: panel.filter((member) => submitted.has(member.userId)).length,
    };
  });
}

export function decideJoining(facts: JoiningFacts): JoiningDecision {
  const missing = (code: string, message: string, items: string[] = [], httpStatus: JoiningBlock['httpStatus'] = 409, gate?: string): JoiningBlock =>
    ({ ok: false, httpStatus, code, message, missing: items, ...(gate ? { gate } : {}) });

  if (facts.enforceActor) {
    const actor = facts.actor;
    if (!actor) return missing('JOINING_PERMISSION_REQUIRED', 'Recording actual joining needs the RECORD_ACTUAL_JOINING permission.', [], 403);
    if (actor.organizationId !== facts.organizationId) {
      return missing('WRONG_ORGANIZATION', 'Hiring case not found.', [], 404);
    }
    if (!actor.permissions.includes(RECORD_ACTUAL_JOINING)) {
      return missing('JOINING_PERMISSION_REQUIRED', 'Recording actual joining needs the RECORD_ACTUAL_JOINING permission. Final hiring approval does not include it.', [], 403);
    }
    if (!isResponsibleRecruiter(actor.userId, facts)) {
      return missing('JOINING_NOT_OWNER', 'Only the responsible recruiter can record actual joining.', [], 403);
    }
  }

  const absent = facts.snapshot.checks.filter((type) => !facts.checks.some((check) => check.type === type && check.verified));
  if (absent.length) {
    return missing(
      'GATE_JOINING_CHECKS_INCOMPLETE',
      `Joined needs the job's required checks verified. Missing: ${absent.map((type) => JOINING_CHECK_LABELS[type]).join(', ')}.`,
      [...absent],
      409,
      'joining-checks',
    );
  }

  if (facts.snapshot.checks.includes('SCFHS_LICENCE')) {
    const licence = facts.checks.find((check) => check.type === 'SCFHS_LICENCE');
    const expiry = day(licence?.expiryDate);
    const joiningDay = day(facts.actualJoiningDate) ?? day(new Date());
    if (facts.snapshot.profile === 'clinical' && !expiry) {
      return missing('LICENCE_EXPIRY_REQUIRED', 'A clinical hire needs a valid SCFHS licence expiry before joining.', ['SCFHS licence expiry'], 409, 'licence-expiry');
    }
    if (expiry && joiningDay && expiry < joiningDay) {
      return missing('LICENCE_EXPIRED', 'The required SCFHS licence expires before the actual joining date.', ['SCFHS licence expiry'], 409, 'licence-expiry');
    }
  }

  if (!facts.acceptedOfferVersionId) {
    return missing('GATE_OFFER_NOT_ACCEPTED', 'Joined needs an accepted offer.', ['accepted offer'], 409, 'offer-accepted');
  }
  if (!['Awaiting Joining', 'Postponed'].includes(facts.hiringCaseStatus ?? '')) {
    return missing('FINAL_APPROVAL_REQUIRED', 'Joined needs a current final hiring approval. Offer approval does not replace it.', ['final hiring approval'], 409, 'final-approval');
  }

  const fingerprint = caseFingerprint(facts);
  const authorizing = facts.approvals.find((approval) =>
    approval.status === 'Approved' && !approval.invalidatedAt && (approval.roleCode ?? 'FINAL_HIRING_APPROVER') === 'FINAL_HIRING_APPROVER');
  if (!authorizing) {
    return missing('FINAL_APPROVAL_REQUIRED', 'Joined needs a current final hiring approval. Offer approval does not replace it.', ['final hiring approval'], 409, 'final-approval');
  }
  const authorized = authorizing.decisionFingerprint ?? facts.approvalFingerprint;
  if (!authorized || authorized !== fingerprint) {
    return missing('APPROVAL_STALE', 'The final hiring approval does not match the current offer and checks. Review the case again.', ['current final hiring approval'], 409, 'approval-stale');
  }

  if (facts.joinedHeadcount >= facts.approvedHeadcount) {
    return missing('CAPACITY_FULL', 'Approved capacity is already filled.', ['available seat'], 409, 'capacity');
  }
  const assessmentRequired = facts.assessmentRequired ?? true;
  const activeAssessments = (facts.assessmentInterviews ?? []).filter(
    (interview) => interview.status !== 'Cancelled' && interview.status !== 'No-show',
  );
  if ((assessmentRequired || activeAssessments.length > 0) && !activeAssessments.length) {
    return missing('GATE_ASSESSMENT_INCOMPLETE', 'Schedule and complete a pre-hire assessment before recording joining.', ['pre-hire assessment'], 409, 'assessment');
  }
  const pendingAssessments = activeAssessments.filter((i) =>
    i.status !== 'Completed' || !i.attendeeCount || i.submittedScorecardCount !== i.attendeeCount,
  );
  if (pendingAssessments.length) {
    return missing(
      'GATE_ASSESSMENT_INCOMPLETE',
      `Joined needs the pre-hire assessment interview completed with all assigned scorecards submitted. Pending: ${pendingAssessments.map((i) => i.title).join(', ')}.`,
      pendingAssessments.map((i) => i.title),
      409,
      'assessment',
    );
  }
  if (facts.enforceRecord && !facts.actualJoiningDate) {
    return missing('JOINING_DATE_REQUIRED', 'Actual joining needs the date the candidate joined.', ['actualJoiningDate'], 400);
  }
  return { ok: true, snapshot: facts.snapshot, fingerprint };
}

export function checkPreHireAssessmentBlock(
  assessmentInterviews?: Array<{
    title: string;
    status: string;
    attendeeCount?: number;
    submittedScorecardCount?: number;
  }>,
  assessmentRequired = true,
): JoiningBlock | null {
  const active = (assessmentInterviews ?? []).filter(
    (interview) => interview.status !== 'Cancelled' && interview.status !== 'No-show',
  );
  if (!assessmentRequired && active.length === 0) {
    return null;
  }
  if (!active.length) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'GATE_ASSESSMENT_INCOMPLETE',
      message: 'Schedule and complete a pre-hire assessment before finalizing hiring approval.',
      missing: ['pre-hire assessment'],
      gate: 'assessment',
    };
  }
  const pending = active.filter(
    (i) => i.status !== 'Completed' || !i.attendeeCount || i.submittedScorecardCount !== i.attendeeCount,
  );
  if (pending.length) {
    return {
      ok: false,
      httpStatus: 409,
      code: 'GATE_ASSESSMENT_INCOMPLETE',
      message: `Final approval needs the pre-hire assessment interview completed with all assigned scorecards submitted. Pending: ${pending.map((i) => i.title).join(', ')}.`,
      missing: pending.map((i) => i.title),
      gate: 'assessment',
    };
  }
  return null;
}

export function throwJoiningDecision(decision: JoiningDecision): asserts decision is JoiningAllow {
  if (decision.ok) return;
  const body = { code: decision.code, message: decision.message, missing: decision.missing, gate: decision.gate };
  if (decision.httpStatus === 404) throw new NotFoundException(body);
  if (decision.httpStatus === 403) throw new ForbiddenException(body);
  if (decision.httpStatus === 400) throw new BadRequestException(body);
  throw new ConflictException(body);
}

interface LoadedApplication {
  id: string;
  organizationId: string;
  stage?: string;
  candidateId?: string;
  vacancyId?: string;
  primaryRecruiterId: string | null;
  vacancy: {
    id?: string;
    status?: string;
    vacancyRequestId?: string;
    approvedHeadcount: number;
    joinedHeadcount: number;
    primaryRecruiterId: string | null;
    position: { metadata: unknown } | null;
  };
  offers: Array<{ versions: Array<{ id: string; status: string; versionNumber: number }> }>;
  hiringCase: null | {
    id: string;
    status: string;
    ownerUserId: string | null;
    requirementSnapshot: unknown;
    approvalFingerprint: string | null;
    approvals: Array<{ id: string; status: string; roleCode: string; invalidatedAt: Date | null; decisionFingerprint: string | null }>;
    complianceRequirements?: Array<{ type?: string; name: string; isRequired: boolean }>;
  };
  joiningChecks: JoiningCheckFact[];
  // Ticket 04: Pre-Hire Assessment interviews for the joining gate (including panel scorecards).
  interviews?: Array<{
    title: string;
    status: string;
    attendees?: Array<{ userId: string }>;
    scorecards?: Array<{ interviewerId: string }>;
  }>;
}

/** Prisma's promise type is invariant, so the loader accepts the client structurally and narrows the row itself. */
export interface JoiningReadTx {
  application: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    findFirst(args: unknown): Promise<any>;
  };
  pipelineTemplate?: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    findFirst(args: unknown): Promise<any>;
  };
}

export async function isPreHireAssessmentRequired(
  tx: {
    pipelineTemplate?: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      findFirst(args: unknown): Promise<any>;
    };
  },
  organizationId: string,
  opts: {
    positionMetadata?: unknown;
    complianceRequirements?: Array<{ type?: string; name: string; isRequired?: boolean }> | undefined;
    assessmentInterviews?: Array<{ status: string }> | undefined;
  } = {},
): Promise<boolean> {
  if ((opts.assessmentInterviews ?? []).some((iv) => iv.status !== 'Cancelled')) {
    return true;
  }
  const meta = (
    opts.positionMetadata && typeof opts.positionMetadata === 'object' && !Array.isArray(opts.positionMetadata)
      ? opts.positionMetadata
      : {}
  ) as { assessmentRequired?: boolean; requiredChecks?: unknown[] };
  if (
    meta.assessmentRequired === true ||
    (Array.isArray(meta.requiredChecks) && meta.requiredChecks.includes('ASSESSMENT'))
  ) {
    return true;
  }
  if (
    (opts.complianceRequirements ?? []).some(
      (req) => req.isRequired !== false && (req.type === 'Assessment' || /assessment/i.test(req.name)),
    )
  ) {
    return true;
  }
  if (typeof tx.pipelineTemplate?.findFirst !== 'function') {
    // Unit-test doubles that omit pipelineTemplate retain legacy strict assessment enforcement.
    return true;
  }
  const template = await tx.pipelineTemplate.findFirst({
    where: { organizationId, isDefault: true, status: { not: 'Archived' } },
    select: {
      stages: {
        where: { status: { not: 'Archived' } },
        select: { name: true, stageType: true, behaviorCode: true, isHiredStage: true },
      },
    },
  }) as { stages?: Array<{ name: string; stageType?: string | null; behaviorCode?: string | null; isHiredStage?: boolean }> } | null;

  if (!template?.stages?.length) {
    return false;
  }
  return template.stages.some((stage) => inferStageBehaviorCode(stage) === 'Assessment');
}

export async function assertCanMarkJoined(tx: JoiningReadTx, args: {
  applicationId: string;
  actor?: JoiningActor | null;
  actualJoiningDate?: Date | null;
  enforceActor?: boolean;
  enforceRecord?: boolean;
}): Promise<JoiningAllow> {
  const application = await tx.application.findFirst({
    where: {
      id: args.applicationId,
      ...(args.actor ? { organizationId: args.actor.organizationId } : {}),
    },
    include: {
      vacancy: { select: { id: true, status: true, vacancyRequestId: true, approvedHeadcount: true, joinedHeadcount: true, primaryRecruiterId: true, position: { select: { metadata: true } } } },
      offers: { include: { versions: { where: { status: 'Accepted' }, select: { id: true, status: true, versionNumber: true }, orderBy: { versionNumber: 'desc' } } } },
      hiringCase: { include: { approvals: true, complianceRequirements: { select: { type: true, name: true, isRequired: true } } } },
      joiningChecks: { select: { type: true, verified: true, expiryDate: true, documentId: true } },
      // Ticket 04: Pre-Hire Assessment interviews gate joining (independent of first-stage interviews).
      interviews: preHireAssessmentQuery,
    },
  }) as LoadedApplication | null;
  if (!application) throw new NotFoundException({ code: 'WRONG_ORGANIZATION', message: 'Hiring case not found.' });
  const accepted = application.offers.flatMap((offer) => offer.versions).sort((a, b) => b.versionNumber - a.versionNumber)[0] ?? null;
  const assessmentRequired = await isPreHireAssessmentRequired(tx, application.organizationId, {
    positionMetadata: application.vacancy.position?.metadata,
    complianceRequirements: application.hiringCase?.complianceRequirements,
    assessmentInterviews: application.interviews,
  });
  const decision = decideJoining({
    organizationId: application.organizationId,
    actor: args.actor ?? null,
    enforceActor: args.enforceActor ?? Boolean(args.actor),
    enforceRecord: args.enforceRecord ?? false,
    actualJoiningDate: args.actualJoiningDate ?? null,
    caseOwnerId: application.hiringCase?.ownerUserId ?? null,
    primaryRecruiterId: application.primaryRecruiterId,
    vacancyPrimaryRecruiterId: application.vacancy.primaryRecruiterId,
    snapshot: resolveSnapshot(application.hiringCase?.requirementSnapshot, application.vacancy.position?.metadata),
    acceptedOfferVersionId: accepted?.id ?? null,
    hiringCaseStatus: application.hiringCase?.status ?? null,
    approvalFingerprint: application.hiringCase?.approvalFingerprint ?? null,
    approvals: application.hiringCase?.approvals ?? [],
    checks: application.joiningChecks,
    joinedHeadcount: application.vacancy.joinedHeadcount,
    approvedHeadcount: application.vacancy.approvedHeadcount,
    assessmentRequired,
    assessmentInterviews: panelAssessmentFacts(application.interviews),
  });
  throwJoiningDecision(decision);
  return decision;
}

/** Facts a final approval authorizes. Does not require the case to be joinable yet. */
export async function currentCaseFingerprint(tx: JoiningReadTx, applicationId: string, organizationId?: string): Promise<string | null> {
  const application = await tx.application.findFirst({
    where: { id: applicationId, ...(organizationId ? { organizationId } : {}) },
    include: {
      vacancy: { select: { approvedHeadcount: true, joinedHeadcount: true, primaryRecruiterId: true, position: { select: { metadata: true } } } },
      offers: { include: { versions: { where: { status: 'Accepted' }, select: { id: true, status: true, versionNumber: true }, orderBy: { versionNumber: 'desc' } } } },
      hiringCase: { include: { approvals: true } },
      joiningChecks: { select: { type: true, verified: true, expiryDate: true, documentId: true } },
    },
  }) as LoadedApplication | null;
  if (!application) return null;
  const accepted = application.offers.flatMap((offer) => offer.versions).sort((a, b) => b.versionNumber - a.versionNumber)[0] ?? null;
  return caseFingerprint({
    snapshot: resolveSnapshot(application.hiringCase?.requirementSnapshot, application.vacancy.position?.metadata),
    acceptedOfferVersionId: accepted?.id ?? null,
    checks: application.joiningChecks,
  });
}

export interface ApprovalWriteTx {
  hiringCase: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    findFirst(args: unknown): Promise<any>;
    update(args: unknown): Promise<unknown>;
  };
  hiringCaseApproval: {
    updateMany(args: unknown): Promise<unknown>;
    create(args: unknown): Promise<unknown>;
  };
  application: JoiningReadTx['application'];
}

/** A material change after approval can no longer authorize joining. The old approval row stays, marked invalidated. */
export async function invalidateStaleApproval(tx: ApprovalWriteTx & JoiningReadTx, applicationId: string, actor?: JoiningActor | null): Promise<boolean> {
  const hiringCase = await tx.hiringCase.findFirst({ where: { applicationId }, select: { id: true, status: true, approvalFingerprint: true } });
  if (!hiringCase || hiringCase.status !== 'Awaiting Joining') return false;
  let current: string;
  try {
    const allowed = await assertCanMarkJoined(tx, { applicationId, actor: actor ?? null, enforceActor: false, enforceRecord: false });
    current = allowed.fingerprint;
  } catch {
    current = '';
  }
  if (current && current === hiringCase.approvalFingerprint) return false;
  await tx.hiringCaseApproval.updateMany({
    where: { hiringCaseId: hiringCase.id, status: 'Approved', invalidatedAt: null },
    data: { invalidatedAt: new Date() },
  });
  await tx.hiringCase.update({ where: { id: hiringCase.id }, data: { status: 'Pending Final Approval', approvalFingerprint: null } });
  await tx.hiringCaseApproval.create({ data: { hiringCaseId: hiringCase.id, roleCode: 'FINAL_HIRING_APPROVER', status: 'Pending' } });
  return true;
}

type JoiningTaskTx = {
  task?: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    findFirst?(args: unknown): Promise<any>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    create?(args: unknown): Promise<any>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    updateMany?(args: unknown): Promise<any>;
  };
};

/**
 * Dismisses open ApplicationFollowUp tasks and open pre-hire tasks when an application
 * reaches a closed state (Joined, Rejected, or No-show). Never closes NewJoinerTargets.
 */
export async function dismissClosedApplicationTasks(
  tx: JoiningTaskTx,
  organizationId: string,
  applicationId: string,
  hiringCaseId?: string | null,
  now: Date = new Date(),
): Promise<void> {
  if (typeof tx.task?.updateMany !== 'function') return;
  await tx.task.updateMany({
    where: {
      organizationId,
      entityType: 'Application',
      entityId: applicationId,
      type: 'ApplicationFollowUp',
      status: { in: ['Open', 'In Progress'] },
    },
    data: { status: 'Dismissed', updatedAt: now },
  });
  if (hiringCaseId) {
    await tx.task.updateMany({
      where: {
        organizationId,
        entityType: 'HiringCase',
        entityId: hiringCaseId,
        type: { not: 'NewJoinerTargets' },
        status: { in: ['Open', 'In Progress'] },
      },
      data: { status: 'Dismissed', updatedAt: now },
    });
  }
}

export type JoiningExecutionTx = Prisma.TransactionClient & JoiningReadTx & JoiningTaskTx;

export type ExecuteJoiningResult =
  | { status: 'joined'; hiringCaseId: string | null }
  | { status: 'already_joined'; hiringCaseId: string | null }
  | { status: 'conflict'; hiringCaseId: string | null };

/**
 * Authoritative R7 Pre-Hire & Joining execution shared across HiringService.confirmJoining
 * and ApplicationsService.updateStage(..., 'Joined') so every entry point enforces identical
 * gates, atomic seat claim, single NewJoinerTargets task, follow-up dismissal, and history.
 */
export async function executeJoiningTransition(
  tx: JoiningExecutionTx,
  args: {
    organizationId: string;
    applicationId: string;
    hiringCaseId?: string | null | undefined;
    hiringCaseOwnerId?: string | null | undefined;
    vacancyId?: string | undefined;
    vacancyRequestId?: string | undefined;
    candidateId?: string | undefined;
    fromStage?: string | undefined;
    actor?: JoiningActor | null | undefined;
    actorUserId: string | null;
    actualJoiningDate: Date | null;
    plannedJoiningDate?: Date | null | undefined;
    expectedStage?: string | undefined;
    expectedVersion?: number | undefined;
    reason?: string | undefined;
  },
): Promise<ExecuteJoiningResult> {
  await assertCanMarkJoined(tx, {
    applicationId: args.applicationId,
    actor: args.actor ?? null,
    actualJoiningDate: args.actualJoiningDate,
    enforceActor: Boolean(args.actor),
    enforceRecord: true,
  });

  // Resolve missing context if called from updateStage without preloaded hiringCase fields
  let hiringCaseId = args.hiringCaseId ?? null;
  let hiringCaseOwnerId = args.hiringCaseOwnerId ?? null;
  let vacancyId = args.vacancyId;
  let vacancyRequestId = args.vacancyRequestId;
  let candidateId = args.candidateId;
  let fromStage = args.fromStage ?? args.expectedStage ?? 'Pre-Hire';

  if (!vacancyId || !candidateId || hiringCaseId === null) {
    const appRow = await tx.application.findFirst({
      where: { id: args.applicationId, organizationId: args.organizationId },
      select: {
        stage: true,
        vacancyId: true,
        candidateId: true,
        vacancy: { select: { vacancyRequestId: true } },
        hiringCase: { select: { id: true, ownerUserId: true } },
      },
    }) as {
      stage: string;
      vacancyId: string;
      candidateId: string;
      vacancy?: { vacancyRequestId?: string } | null;
      hiringCase?: { id: string; ownerUserId: string | null } | null;
    } | null;
    if (appRow) {
      fromStage = args.fromStage ?? appRow.stage;
      vacancyId = vacancyId ?? appRow.vacancyId;
      candidateId = candidateId ?? appRow.candidateId;
      vacancyRequestId = vacancyRequestId ?? appRow.vacancy?.vacancyRequestId;
      hiringCaseId = hiringCaseId ?? appRow.hiringCase?.id ?? null;
      hiringCaseOwnerId = hiringCaseOwnerId ?? appRow.hiringCase?.ownerUserId ?? null;
    }
  }

  // Atomic application transition claim
  if (args.expectedStage !== undefined && args.expectedVersion !== undefined) {
    const changed = await tx.application.updateMany({
      where: {
        id: args.applicationId,
        organizationId: args.organizationId,
        stage: args.expectedStage,
        version: args.expectedVersion,
      },
      data: {
        stage: 'Joined',
        version: { increment: 1 },
      },
    });
    if (changed.count !== 1) {
      return { status: 'conflict', hiringCaseId };
    }
  } else {
    const claimed = await tx.application.updateMany({
      where: { id: args.applicationId, stage: { not: 'Joined' } },
      data: { stage: 'Joined', version: { increment: 1 } },
    });
    if (claimed.count !== 1) {
      return { status: 'already_joined', hiringCaseId };
    }
  }

  // Atomic hiringCase claim (ensuring parallel requests cannot double-join the case)
  if (typeof tx.hiringCase?.updateMany === 'function') {
    const hcClaimed = await tx.hiringCase.updateMany({
      where: {
        ...(hiringCaseId ? { id: hiringCaseId } : { applicationId: args.applicationId }),
        status: { not: 'Joined' },
      },
      data: {
        status: 'Joined',
        reportingCycle: 'monthly',
        ...(args.actualJoiningDate ? { actualJoiningDate: args.actualJoiningDate } : {}),
        ...(args.plannedJoiningDate !== undefined ? { plannedJoiningDate: args.plannedJoiningDate } : {}),
      },
    });
    if (hcClaimed.count !== 1) {
      throw new ConflictException({
        code: 'JOINING_ALREADY_RECORDED',
        message: 'Joining has already been recorded for this hiring case.',
      });
    }
  }

  // Atomic vacancy seat claim (joinedHeadcount < approvedHeadcount) + auto Vacancy.status
  if (vacancyId) {
    const vacancy = await tx.vacancy.findUnique({ where: { id: vacancyId } });
    if (!vacancy) throw new NotFoundException('Hiring case not found');
    await recordJoin(tx, vacancy, args.actorUserId);
  }

  // Close open ApplicationFollowUp and pre-hire follow-up tasks
  await dismissClosedApplicationTasks(tx, args.organizationId, args.applicationId, hiringCaseId);

  // Create at most ONE NewJoinerTargets task for the hiring manager
  const requisition = vacancyRequestId && typeof tx.vacancyRequest?.findUnique === 'function'
    ? await tx.vacancyRequest.findUnique({
        where: { id: vacancyRequestId },
        select: { requesterId: true },
      })
    : null;
  const managerId = requisition?.requesterId ?? hiringCaseOwnerId;
  if (managerId && hiringCaseId && typeof tx.task?.create === 'function') {
    const existingTargets = typeof tx.task?.findFirst === 'function'
      ? await tx.task.findFirst({
          where: {
            organizationId: args.organizationId,
            type: 'NewJoinerTargets',
            entityType: 'HiringCase',
            entityId: hiringCaseId,
          },
          select: { id: true },
        })
      : null;
    if (!existingTargets) {
      const candidate = candidateId && typeof tx.candidate?.findUnique === 'function'
        ? await tx.candidate.findUnique({
            where: { id: candidateId },
            select: { firstName: true, lastName: true },
          })
        : null;
      const candidateName = candidate ? `${candidate.firstName} ${candidate.lastName}`.trim() : 'The new joiner';
      await tx.task.create({
        data: {
          organizationId: args.organizationId,
          assigneeUserId: managerId,
          createdById: args.actorUserId,
          type: 'NewJoinerTargets',
          title: `Set initial activity targets for ${candidateName}`,
          description: `${candidateName} joined (monthly reporting cycle). Set their initial activity targets so their reporting cycle can start.`,
          priority: 'Normal',
          status: 'Open',
          dueAt: new Date(Date.now() + 7 * 86_400_000),
          entityType: 'HiringCase',
          entityId: hiringCaseId,
        },
      });
    }
  }

  await tx.applicationStatusHistory.create({
    data: {
      applicationId: args.applicationId,
      fromStage,
      toStage: 'Joined',
      changedById: args.actorUserId,
      reason: args.reason?.trim() || 'Candidate joined',
    },
  });

  return { status: 'joined', hiringCaseId };
}
