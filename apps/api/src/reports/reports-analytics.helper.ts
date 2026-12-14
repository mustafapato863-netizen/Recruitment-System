import type { Prisma } from '@recruitflow/database';
import type {
  AuthUser,
  ReportCompletedHireRecord,
  ReportFollowUpItem,
  ReportFollowUpsSection,
  ReportFunnelRecord,
  ReportReachedFunnel,
  ReportSourceOutcome,
  ReportSourcePerformance,
  ReportSourceRecord,
  ReportStageDuration,
  ReportSummaryActivityItem,
  ReportTimeToHire,
  ReportTopJobItem,
  ReportWaitingFile,
} from '@recruitflow/contracts';

export const DAY_MS = 86_400_000;
export const PROGRESSION_STAGES = ['Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire', 'Joined'] as const;
export const DEFAULT_WAITING_THRESHOLD_DAYS = 7;

export interface ResolvedReportRange {
  from: Date;
  to: Date;
}

export type OfferApprovalShape = { status: string; approver?: { displayName: string } | null };

export function normalizeReportSource(raw?: string | null): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return 'Unknown';
  const lower = trimmed.toLowerCase();
  if (lower === 'unknown' || lower === 'other' || lower === 'n/a' || lower === 'none') return 'Unknown';
  if (lower.includes('linkedin') || lower.includes('linked in')) return 'LinkedIn';
  if (lower.includes('career') || lower.includes('website') || lower.includes('portal') || lower.includes('job board')) {
    return 'Career Site';
  }
  if (lower.includes('refer') || lower.includes('employee ref') || lower.includes('internal ref')) {
    return 'Referral';
  }
  if (lower.includes('agency') || lower.includes('headhunter') || lower.includes('vendor') || lower.includes('partner')) {
    return 'Agency';
  }
  if (
    lower.includes('direct') ||
    lower.includes('bank') ||
    lower.includes('sourcing') ||
    lower.includes('upload') ||
    lower.includes('import') ||
    lower.includes('walk-in')
  ) {
    return 'Direct / Bank';
  }
  return trimmed;
}

export function offerSentWithin(range: ResolvedReportRange): Prisma.OfferWhereInput {
  const sentAt = { gte: range.from, lt: range.to };
  return { OR: [{ sendEvents: { some: { sentAt } } }, { versions: { some: { sentAt } } }] };
}

export const activityApplicationSelect = {
  id: true,
  candidate: { select: { firstName: true, lastName: true } },
  vacancy: { select: { position: { select: { title: true } } } },
} as const;

export function summaryActivityItem(
  id: string,
  application: Prisma.ApplicationGetPayload<{ select: typeof activityApplicationSelect }>,
  occurredAt: Date,
): ReportSummaryActivityItem {
  return {
    id,
    applicationId: application.id,
    candidateName: `${application.candidate.firstName} ${application.candidate.lastName}`.trim(),
    jobTitle: application.vacancy.position.title,
    occurredAt: occurredAt.toISOString(),
  };
}

export function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return Math.round(sorted[mid]!);
  }
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

export function extractOfferApprovals(offer: {
  approvals?: OfferApprovalShape[];
  versions?: Array<{ approvals?: OfferApprovalShape[] }>;
}): OfferApprovalShape[] {
  if (offer.approvals && offer.approvals.length > 0) return offer.approvals;
  return (offer.versions ?? []).flatMap((v) => v.approvals ?? []);
}

export function buildTopJobs(
  applications: Array<{
    vacancyId?: string;
    stage: string;
    vacancy?: { id: string; vacancyCode?: string | null; position?: { title: string } | null } | null;
    hiringCase?: { status: string } | null;
  }>,
): ReportTopJobItem[] {
  const byTitle = new Map<string, ReportTopJobItem>();
  for (const app of applications) {
    const vacancyId = app.vacancyId ?? app.vacancy?.id ?? '';
    const jobTitle = app.vacancy?.position?.title?.trim() || 'Job';
    const vacancyCode = app.vacancy?.vacancyCode ?? null;
    const existing = byTitle.get(jobTitle) ?? {
      vacancyId,
      jobTitle,
      vacancyCode,
      applicationsCount: 0,
      joinedCount: 0,
    };
    existing.applicationsCount += 1;
    if (app.stage === 'Joined' || app.hiringCase?.status === 'Joined') {
      existing.joinedCount += 1;
    }
    byTitle.set(jobTitle, existing);
  }
  return [...byTitle.values()].sort(
    (a, b) => b.applicationsCount - a.applicationsCount || a.jobTitle.localeCompare(b.jobTitle),
  );
}

export function computeReachedStagesForApp(app: {
  stage: string;
  statusHistory?: Array<{ fromStage?: string | null; toStage: string }>;
  interviews?: Array<{ id: string }>;
  offers?: Array<{ id: string }>;
  hiringCase?: { status: string } | null;
}): string[] {
  const reached = new Set<string>(['Applied']);
  const markUpTo = (stageName?: string | null) => {
    if (!stageName) return;
    const idx = PROGRESSION_STAGES.indexOf(stageName as (typeof PROGRESSION_STAGES)[number]);
    if (idx >= 0) {
      for (let i = 0; i <= idx; i += 1) {
        reached.add(PROGRESSION_STAGES[i]!);
      }
    }
  };
  markUpTo(app.stage);
  for (const h of app.statusHistory ?? []) {
    markUpTo(h.fromStage);
    markUpTo(h.toStage);
  }
  if ((app.interviews?.length ?? 0) > 0) {
    markUpTo('Interview');
  }
  if ((app.offers?.length ?? 0) > 0) {
    markUpTo('Offer');
  }
  if (app.hiringCase?.status === 'Joined') {
    markUpTo('Joined');
  }
  return PROGRESSION_STAGES.filter((s) => reached.has(s));
}

export function describeBlockerForApp(
  app: {
    stage: string;
    followUpDate?: Date | null;
    primaryRecruiter?: { displayName: string } | null;
    interviews?: Array<{
      id: string;
      status: string;
      scheduledStart: Date;
      attendees?: Array<{ userId: string; user?: { displayName: string } | null }>;
      scorecards?: Array<{ interviewerId: string; submittedAt?: Date | null }>;
    }>;
    offers?: Array<{
      id: string;
      status: string;
      approvals?: OfferApprovalShape[];
      versions?: Array<{ approvals?: OfferApprovalShape[] }>;
    }>;
    hiringCase?: {
      id: string;
      status: string;
      approvals?: OfferApprovalShape[];
    } | null;
  },
  asOfDate: Date,
  user?: AuthUser,
): {
  blockerLabel: string;
  blockerKind: ReportWaitingFile['blockerKind'];
  interviewId: string | null;
  canRemindInterviewer: boolean;
  canSubmitOwnScorecard: boolean;
} {
  const ownerName = app.primaryRecruiter?.displayName ?? 'Unassigned';
  for (const iv of app.interviews ?? []) {
    const isPastOrCompleted = iv.status === 'Completed' || (iv.status === 'Scheduled' && iv.scheduledStart <= asOfDate);
    if (!isPastOrCompleted) continue;
    const submittedIds = new Set(
      (iv.scorecards ?? []).filter((sc) => sc.submittedAt !== null).map((sc) => sc.interviewerId),
    );
    const pendingAttendees = (iv.attendees ?? []).filter((att) => !submittedIds.has(att.userId));
    if (pendingAttendees.length > 0) {
      const names = pendingAttendees.map((a) => a.user?.displayName || 'Interviewer').join(', ');
      const pendingIds = pendingAttendees.map((a) => a.userId);
      const canSubmitOwnScorecard = Boolean(user && pendingIds.includes(user.userId));
      const canRemindInterviewer = Boolean(
        pendingIds.length > 0 && (!user || pendingIds.some((id) => id !== user.userId)),
      );
      return {
        blockerLabel: `Pending scorecard (${names})`,
        blockerKind: 'INTERVIEW_FEEDBACK',
        interviewId: iv.id,
        canRemindInterviewer,
        canSubmitOwnScorecard,
      };
    }
  }

  for (const offer of app.offers ?? []) {
    const approvals = extractOfferApprovals(offer);
    const pendingApprovals = approvals.filter((a) => a.status === 'Pending');
    if (offer.status === 'Pending Approval' || pendingApprovals.length > 0) {
      const approverNames = pendingApprovals.map((a) => a.approver?.displayName).filter(Boolean).join(', ');
      return {
        blockerLabel: approverNames ? `Offer approval (${approverNames})` : 'Awaiting offer approval',
        blockerKind: 'OFFER_APPROVAL',
        interviewId: null,
        canRemindInterviewer: false,
        canSubmitOwnScorecard: false,
      };
    }
  }

  const pendingHcApprovals = (app.hiringCase?.approvals ?? []).filter((a) => a.status === 'Pending');
  if (pendingHcApprovals.length > 0) {
    const approverNames = pendingHcApprovals.map((a) => a.approver?.displayName).filter(Boolean).join(', ');
    return {
      blockerLabel: approverNames ? `Hiring approval (${approverNames})` : 'Awaiting final approval',
      blockerKind: 'HIRING_APPROVAL',
      interviewId: null,
      canRemindInterviewer: false,
      canSubmitOwnScorecard: false,
    };
  }

  if (app.followUpDate && app.followUpDate <= asOfDate) {
    return {
      blockerLabel: `Follow-up due (${ownerName})`,
      blockerKind: 'FOLLOW_UP_DUE',
      interviewId: null,
      canRemindInterviewer: false,
      canSubmitOwnScorecard: false,
    };
  }

  return {
    blockerLabel: `In ${app.stage} (${ownerName})`,
    blockerKind: 'STAGE_PROGRESSION',
    interviewId: null,
    canRemindInterviewer: false,
    canSubmitOwnScorecard: false,
  };
}

export function buildReachedFunnel(
  applications: Array<{
    id: string;
    candidateId?: string;
    vacancyId?: string;
    stage: string;
    appliedAt: Date;
    createdAt: Date;
    updatedAt?: Date;
    followUpDate?: Date | null;
    candidate?: { firstName: string; lastName: string } | null;
    vacancy?: { id: string; position?: { title: string } | null } | null;
    primaryRecruiter?: { displayName: string } | null;
    statusHistory?: Array<{ fromStage?: string | null; toStage: string; createdAt: Date }>;
    interviews?: Array<{
      id: string;
      status: string;
      scheduledStart: Date;
      attendees?: Array<{ userId: string; user?: { displayName: string } | null }>;
      scorecards?: Array<{ interviewerId: string; submittedAt?: Date | null }>;
    }>;
    offers?: Array<{
      id: string;
      status: string;
      approvals?: OfferApprovalShape[];
      versions?: Array<{ approvals?: OfferApprovalShape[] }>;
    }>;
    hiringCase?: {
      id: string;
      status: string;
      approvals?: OfferApprovalShape[];
    } | null;
  }>,
  asOfDate: Date,
): ReportReachedFunnel {
  const cohortTotal = applications.length;
  const records: ReportFunnelRecord[] = applications.map((app) => {
    const reachedStages = computeReachedStagesForApp(app);
    const outcome: ReportFunnelRecord['outcome'] =
      app.stage === 'Joined' || app.hiringCase?.status === 'Joined'
        ? 'JOINED'
        : app.stage === 'Rejected'
          ? 'REJECTED'
          : app.stage === 'Withdrawn'
            ? 'WITHDRAWN'
            : 'ACTIVE';
    const candidateName = app.candidate
      ? `${app.candidate.firstName} ${app.candidate.lastName}`.trim()
      : 'Candidate';
    const jobTitle = app.vacancy?.position?.title ?? 'Job';
    const ownerName = app.primaryRecruiter?.displayName ?? 'Unassigned';
    const blocker =
      outcome === 'ACTIVE'
        ? describeBlockerForApp(app, asOfDate).blockerLabel
        : outcome === 'JOINED'
          ? 'Joined'
          : outcome === 'REJECTED'
            ? 'Closed (Rejected)'
            : 'Closed (Withdrawn)';
    return {
      applicationId: app.id,
      candidateId: app.candidateId ?? '',
      candidateName,
      vacancyId: app.vacancyId ?? app.vacancy?.id ?? '',
      jobTitle,
      currentStage: app.stage,
      reachedStages,
      outcome,
      ownerName,
      blockerSummary: blocker,
      appliedAt: (app.appliedAt ?? app.createdAt).toISOString(),
      updatedAt: (app.updatedAt ?? app.createdAt).toISOString(),
    };
  });

  const stages = PROGRESSION_STAGES.map((stage) => {
    const reachedCount = records.filter((r) => r.reachedStages.includes(stage)).length;
    return {
      stage,
      label: stage,
      reachedCount,
      pctOfCohort: cohortTotal === 0 ? 0 : Math.round((reachedCount / cohortTotal) * 100),
    };
  });

  const rejectedCount = records.filter((r) => r.outcome === 'REJECTED').length;
  const withdrawnCount = records.filter((r) => r.outcome === 'WITHDRAWN').length;

  return {
    cohortTotal,
    reachedInterview: records.filter((r) => r.reachedStages.includes('Interview')).length,
    joined: records.filter((r) => r.reachedStages.includes('Joined') || r.outcome === 'JOINED').length,
    tooFewToJudge: cohortTotal < 5,
    stages,
    outcomes: [
      {
        outcome: 'REJECTED',
        label: 'Rejected',
        count: rejectedCount,
        pctOfCohort: cohortTotal === 0 ? 0 : Math.round((rejectedCount / cohortTotal) * 100),
      },
      {
        outcome: 'WITHDRAWN',
        label: 'Withdrawn',
        count: withdrawnCount,
        pctOfCohort: cohortTotal === 0 ? 0 : Math.round((withdrawnCount / cohortTotal) * 100),
      },
    ],
    records,
  };
}

export function buildTimeToHire(
  cohortApps: Array<{
    id: string;
    stage: string;
    appliedAt: Date;
    createdAt: Date;
    statusHistory?: Array<{ fromStage?: string | null; toStage: string; createdAt: Date }>;
  }>,
  openApps: Array<{
    id: string;
    candidateId?: string;
    vacancyId?: string;
    stage: string;
    appliedAt: Date;
    createdAt: Date;
    updatedAt?: Date;
    followUpDate?: Date | null;
    candidate?: { firstName: string; lastName: string } | null;
    vacancy?: { id: string; position?: { title: string } | null } | null;
    primaryRecruiter?: { displayName: string } | null;
    statusHistory?: Array<{ fromStage?: string | null; toStage: string; createdAt: Date }>;
    interviews?: Array<{
      id: string;
      status: string;
      scheduledStart: Date;
      attendees?: Array<{ userId: string; user?: { displayName: string } | null }>;
      scorecards?: Array<{ interviewerId: string; submittedAt?: Date | null }>;
    }>;
    offers?: Array<{
      id: string;
      status: string;
      approvals?: OfferApprovalShape[];
      versions?: Array<{ approvals?: OfferApprovalShape[] }>;
    }>;
    hiringCase?: {
      id: string;
      status: string;
      approvals?: OfferApprovalShape[];
    } | null;
  }>,
  joinedCases: Array<{
    applicationId?: string;
    actualJoiningDate: Date | null;
    application: {
      id?: string;
      candidateId?: string;
      vacancyId?: string;
      appliedAt?: Date;
      createdAt?: Date;
      candidate?: { firstName: string; lastName: string } | null;
      primaryRecruiter?: { displayName: string } | null;
      vacancy: {
        id?: string;
        branchId: string;
        openedAt: Date | null;
        positionId: string;
        position?: { title: string } | null;
      };
    };
  }>,
  asOfDate: Date,
  user?: AuthUser,
): ReportTimeToHire {
  const completedHires: ReportCompletedHireRecord[] = joinedCases.flatMap((hc) => {
    if (!hc.actualJoiningDate) return [];
    const start = hc.application.appliedAt ?? hc.application.createdAt ?? hc.application.vacancy.openedAt;
    if (!start) return [];
    const daysToHire = Math.max(0, Math.round((hc.actualJoiningDate.getTime() - start.getTime()) / DAY_MS));
    const candidateName = hc.application.candidate
      ? `${hc.application.candidate.firstName} ${hc.application.candidate.lastName}`.trim()
      : 'Candidate';
    return [
      {
        applicationId: hc.applicationId ?? hc.application.id ?? '',
        candidateId: hc.application.candidateId ?? '',
        candidateName,
        vacancyId: hc.application.vacancyId ?? hc.application.vacancy.id ?? '',
        jobTitle: hc.application.vacancy.position?.title ?? 'Job',
        appliedAt: start.toISOString(),
        joinedAt: hc.actualJoiningDate.toISOString(),
        daysToHire,
        ownerName: hc.application.primaryRecruiter?.displayName ?? 'Unassigned',
      },
    ];
  });

  const medianDays = computeMedian(completedHires.map((h) => h.daysToHire));

  const stageDurationBuckets = new Map<string, number[]>();
  const trackedStages = ['Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire'];
  for (const s of trackedStages) stageDurationBuckets.set(s, []);

  const allStageApps = [...cohortApps, ...openApps];
  const seenIds = new Set<string>();
  for (const app of allStageApps) {
    if (seenIds.has(app.id)) continue;
    seenIds.add(app.id);
    const history = app.statusHistory ?? [];
    let currentStage = 'Applied';
    let enteredAt = app.appliedAt ?? app.createdAt;
    for (const item of history) {
      const stageKey = item.fromStage || currentStage;
      if (stageDurationBuckets.has(stageKey)) {
        const days = Math.max(0, (item.createdAt.getTime() - enteredAt.getTime()) / DAY_MS);
        stageDurationBuckets.get(stageKey)!.push(days);
      }
      currentStage = item.toStage;
      enteredAt = item.createdAt;
    }
  }

  const stageDurations: ReportStageDuration[] = trackedStages.map((stage) => {
    const samples = stageDurationBuckets.get(stage) ?? [];
    return {
      stage,
      label: stage,
      medianDays: computeMedian(samples),
      sampleSize: samples.length,
    };
  });

  const waitingFiles: ReportWaitingFile[] = openApps
    .map((app) => {
      const history = app.statusHistory ?? [];
      const latestEntry = [...history].reverse().find((h) => h.toStage === app.stage);
      const stageEnteredAt = latestEntry?.createdAt ?? app.appliedAt ?? app.createdAt;
      const waitingDays = Math.max(0, Math.floor((asOfDate.getTime() - stageEnteredAt.getTime()) / DAY_MS));
      const blocker = describeBlockerForApp(app, asOfDate, user);
      const candidateName = app.candidate
        ? `${app.candidate.firstName} ${app.candidate.lastName}`.trim()
        : 'Candidate';
      return {
        applicationId: app.id,
        candidateId: app.candidateId ?? '',
        candidateName,
        vacancyId: app.vacancyId ?? app.vacancy?.id ?? '',
        jobTitle: app.vacancy?.position?.title ?? 'Job',
        stage: app.stage,
        waitingDays,
        thresholdDays: DEFAULT_WAITING_THRESHOLD_DAYS,
        exceedsThreshold: waitingDays > DEFAULT_WAITING_THRESHOLD_DAYS,
        ownerName: app.primaryRecruiter?.displayName ?? 'Unassigned',
        blockerLabel: blocker.blockerLabel,
        blockerKind: blocker.blockerKind,
        interviewId: blocker.interviewId,
        canRemindInterviewer: blocker.canRemindInterviewer,
        canSubmitOwnScorecard: blocker.canSubmitOwnScorecard,
      };
    })
    .sort((a, b) => b.waitingDays - a.waitingDays);

  return {
    medianDays,
    completedHiresCount: completedHires.length,
    filesExceedingThresholdCount: waitingFiles.filter((f) => f.exceedsThreshold).length,
    thresholdDays: DEFAULT_WAITING_THRESHOLD_DAYS,
    stageDurations,
    waitingFiles,
    completedHires,
  };
}

export function buildSourcePerformance(
  applications: Array<{
    id: string;
    candidateId?: string;
    vacancyId?: string;
    source?: string | null;
    stage: string;
    appliedAt: Date;
    createdAt: Date;
    candidate?: { firstName: string; lastName: string } | null;
    vacancy?: { id: string; position?: { title: string } | null } | null;
    primaryRecruiter?: { displayName: string } | null;
  }>,
  reachedFunnel: ReportReachedFunnel,
): ReportSourcePerformance {
  const funnelById = new Map(reachedFunnel.records.map((r) => [r.applicationId, r]));
  const records: ReportSourceRecord[] = applications.map((app) => {
    const funnelRec = funnelById.get(app.id);
    const source = normalizeReportSource(app.source);
    const reachedInterview = funnelRec ? funnelRec.reachedStages.includes('Interview') : false;
    const joined = funnelRec ? funnelRec.reachedStages.includes('Joined') || funnelRec.outcome === 'JOINED' : app.stage === 'Joined';
    const candidateName = app.candidate
      ? `${app.candidate.firstName} ${app.candidate.lastName}`.trim()
      : 'Candidate';
    return {
      applicationId: app.id,
      candidateId: app.candidateId ?? '',
      candidateName,
      vacancyId: app.vacancyId ?? app.vacancy?.id ?? '',
      jobTitle: app.vacancy?.position?.title ?? 'Job',
      source,
      rawSource: app.source ?? null,
      currentStage: app.stage,
      reachedInterview,
      joined,
      ownerName: app.primaryRecruiter?.displayName ?? 'Unassigned',
      appliedAt: (app.appliedAt ?? app.createdAt).toISOString(),
    };
  });

  const buckets = new Map<string, { applicants: number; reachedInterview: number; joined: number }>();
  for (const rec of records) {
    const current = buckets.get(rec.source) ?? { applicants: 0, reachedInterview: 0, joined: 0 };
    current.applicants += 1;
    if (rec.reachedInterview) current.reachedInterview += 1;
    if (rec.joined) current.joined += 1;
    buckets.set(rec.source, current);
  }

  const sources: ReportSourceOutcome[] = [...buckets.entries()]
    .map(([source, counts]) => ({
      source,
      applicants: counts.applicants,
      reachedInterview: counts.reachedInterview,
      joined: counts.joined,
      interviewRatePct: counts.applicants > 0 ? Math.round((counts.reachedInterview / counts.applicants) * 100) : null,
      hireRatePct: counts.applicants > 0 ? Math.round((counts.joined / counts.applicants) * 100) : null,
      tooFewToJudge: counts.applicants < 5,
    }))
    .sort((a, b) => b.applicants - a.applicants || a.source.localeCompare(b.source));

  return {
    totalApplicants: records.length,
    totalReachedInterview: records.filter((r) => r.reachedInterview).length,
    totalJoined: records.filter((r) => r.joined).length,
    sources,
    records,
  };
}

export function buildFollowUps(
  openApps: Array<{
    id: string;
    candidateId?: string;
    vacancyId?: string;
    stage: string;
    followUpDate?: Date | null;
    candidate?: { id?: string; firstName: string; lastName: string } | null;
    vacancy?: { id: string; position?: { title: string } | null } | null;
    primaryRecruiter?: { displayName: string } | null;
    statusHistory?: Array<{ createdAt: Date }>;
    notes?: Array<{ createdAt: Date }>;
    screeningLogs?: Array<{ screenedAt: Date }>;
    interviews?: Array<{
      id: string;
      status: string;
      scheduledStart: Date;
      attendees?: Array<{ userId: string; user?: { displayName: string } | null }>;
      scorecards?: Array<{ interviewerId: string; submittedAt?: Date | null }>;
    }>;
    offers?: Array<{
      id: string;
      status: string;
      approvals?: OfferApprovalShape[];
      versions?: Array<{ approvals?: OfferApprovalShape[] }>;
    }>;
    hiringCase?: {
      id: string;
      status: string;
      approvals?: OfferApprovalShape[];
    } | null;
  }>,
  openTasks: Array<{
    id: string;
    title: string;
    dueAt: Date | null;
    entityType?: string | null;
    entityId?: string | null;
    relatedEntityType?: string | null;
    relatedEntityId?: string | null;
    assignee?: { displayName: string } | null;
    assignedTo?: { displayName: string } | null;
  }>,
  canViewRecruiterTeam: boolean,
  asOfDate: Date,
  user?: AuthUser,
): ReportFollowUpsSection {
  const items: ReportFollowUpItem[] = [];
  const appById = new Map(openApps.map((a) => [a.id, a]));
  const appByCandidateId = new Map(
    openApps.filter((a) => Boolean(a.candidateId)).map((a) => [a.candidateId!, a]),
  );

  for (const app of openApps) {
    const candidateName = app.candidate
      ? `${app.candidate.firstName} ${app.candidate.lastName}`.trim()
      : 'Candidate';
    const jobTitle = app.vacancy?.position?.title ?? 'Job';
    const ownerName = app.primaryRecruiter?.displayName ?? 'Unassigned';

    if (app.followUpDate) {
      const lastNote = app.notes?.[0]?.createdAt;
      const lastScreen = app.screeningLogs?.[0]?.screenedAt;
      const lastHistory = app.statusHistory?.length
        ? app.statusHistory[app.statusHistory.length - 1]!.createdAt
        : undefined;
      const actedAfterDue = [lastNote, lastScreen, lastHistory].some(
        (dt) => dt && dt.getTime() >= app.followUpDate!.getTime(),
      );
      if (!actedAfterDue) {
        const isOverdue = app.followUpDate.getTime() < asOfDate.getTime();
        items.push({
          id: `app-followup-${app.id}`,
          kind: 'APPLICATION_FOLLOW_UP',
          kindLabel: 'Application follow-up',
          candidateId: app.candidateId ?? null,
          candidateName,
          applicationId: app.id,
          vacancyId: app.vacancyId ?? app.vacancy?.id ?? null,
          jobTitle,
          stage: app.stage,
          responsibleName: ownerName,
          dueAt: app.followUpDate.toISOString(),
          isOverdue,
          summary: isOverdue
            ? `Application follow-up overdue in ${app.stage}`
            : `Scheduled application follow-up in ${app.stage}`,
        });
      }
    }

    for (const iv of app.interviews ?? []) {
      const isPastOrCompleted =
        iv.status === 'Completed' || (iv.status === 'Scheduled' && iv.scheduledStart <= asOfDate);
      if (!isPastOrCompleted) continue;
      const submittedIds = new Set(
        (iv.scorecards ?? []).filter((sc) => sc.submittedAt !== null).map((sc) => sc.interviewerId),
      );
      const pendingAttendees = (iv.attendees ?? []).filter((att) => !submittedIds.has(att.userId));
      if (pendingAttendees.length > 0) {
        const pendingNames = pendingAttendees.map((a) => a.user?.displayName || 'Interviewer').join(', ');
        const pendingIds = pendingAttendees.map((a) => a.userId);
        const canSubmitOwnScorecard = Boolean(user && pendingIds.includes(user.userId));
        const canRemindInterviewer = Boolean(
          pendingIds.length > 0 && (!user || pendingIds.some((id) => id !== user.userId)),
        );
        items.push({
          id: `scorecard-${iv.id}`,
          kind: 'PENDING_SCORECARD',
          kindLabel: 'Pending scorecard',
          candidateId: app.candidateId ?? null,
          candidateName,
          applicationId: app.id,
          vacancyId: app.vacancyId ?? app.vacancy?.id ?? null,
          jobTitle,
          stage: app.stage,
          responsibleName: pendingNames,
          dueAt: iv.scheduledStart.toISOString(),
          isOverdue: iv.scheduledStart.getTime() < asOfDate.getTime(),
          summary: `Scorecard pending from ${pendingNames}`,
          interviewId: iv.id,
          canRemindInterviewer,
          canSubmitOwnScorecard,
        });
      }
    }

    for (const offer of app.offers ?? []) {
      const approvals = extractOfferApprovals(offer);
      const pendingApprovals = approvals.filter((a) => a.status === 'Pending');
      if (offer.status === 'Pending Approval' || pendingApprovals.length > 0) {
        const approverNames =
          pendingApprovals.map((a) => a.approver?.displayName).filter(Boolean).join(', ') || 'Approver';
        items.push({
          id: `offer-approval-${offer.id}`,
          kind: 'AWAITING_APPROVAL',
          kindLabel: 'Offer approval',
          candidateId: app.candidateId ?? null,
          candidateName,
          applicationId: app.id,
          vacancyId: app.vacancyId ?? app.vacancy?.id ?? null,
          jobTitle,
          stage: app.stage,
          responsibleName: approverNames,
          dueAt: null,
          isOverdue: false,
          summary: `Offer awaiting approval from ${approverNames}`,
        });
      }
    }

    const pendingHcApprovals = (app.hiringCase?.approvals ?? []).filter((a) => a.status === 'Pending');
    if (pendingHcApprovals.length > 0 && app.hiringCase) {
      const approverNames =
        pendingHcApprovals.map((a) => a.approver?.displayName).filter(Boolean).join(', ') || 'Approver';
      items.push({
        id: `hiring-approval-${app.hiringCase.id}`,
        kind: 'AWAITING_APPROVAL',
        kindLabel: 'Offer approval',
        candidateId: app.candidateId ?? null,
        candidateName,
        applicationId: app.id,
        vacancyId: app.vacancyId ?? app.vacancy?.id ?? null,
        jobTitle,
        stage: app.stage,
        responsibleName: approverNames,
        dueAt: null,
        isOverdue: false,
        summary: `Final hiring approval pending from ${approverNames}`,
      });
    }
  }

  for (const task of openTasks) {
    const eType = (task.entityType ?? task.relatedEntityType ?? '').toLowerCase();
    const eId = task.entityId ?? task.relatedEntityId ?? null;
    const linkedApp =
      eType === 'application' && eId
        ? appById.get(eId)
        : eType === 'candidate' && eId
          ? appByCandidateId.get(eId)
          : undefined;
    const candidateName = linkedApp?.candidate
      ? `${linkedApp.candidate.firstName} ${linkedApp.candidate.lastName}`.trim()
      : task.title;
    const isOverdue = Boolean(task.dueAt && task.dueAt.getTime() < asOfDate.getTime());
    items.push({
      id: `person-task-${task.id}`,
      kind: 'PERSON_FOLLOW_UP',
      kindLabel: 'Person follow-up',
      candidateId: eType === 'candidate' ? eId : linkedApp?.candidateId ?? null,
      candidateName,
      applicationId: linkedApp?.id ?? (eType === 'application' ? eId : null),
      vacancyId: linkedApp?.vacancyId ?? linkedApp?.vacancy?.id ?? null,
      jobTitle: linkedApp?.vacancy?.position?.title ?? null,
      stage: linkedApp?.stage ?? null,
      responsibleName: task.assignee?.displayName ?? task.assignedTo?.displayName ?? 'Assigned owner',
      dueAt: task.dueAt ? task.dueAt.toISOString() : null,
      isOverdue,
      summary: task.title,
      taskId: task.id,
    });
  }

  items.sort((a, b) => {
    if (a.dueAt && b.dueAt) return new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime();
    if (a.dueAt) return -1;
    if (b.dueAt) return 1;
    return a.candidateName.localeCompare(b.candidateName);
  });

  const overdueFollowUpsCount = items.filter(
    (i) => (i.kind === 'APPLICATION_FOLLOW_UP' || i.kind === 'PERSON_FOLLOW_UP') && i.isOverdue,
  ).length;
  const pendingFeedbackCount = items.filter((i) => i.kind === 'PENDING_SCORECARD').length;
  const awaitingApprovalCount = items.filter((i) => i.kind === 'AWAITING_APPROVAL').length;

  return {
    scopeLabel: canViewRecruiterTeam ? 'Team follow-ups' : 'My follow-ups',
    overdueFollowUpsCount,
    pendingFeedbackCount,
    awaitingApprovalCount,
    items,
  };
}
