import type { Prisma } from '@recruitflow/database';
import type { AuthUser } from '@recruitflow/contracts';
import type { PrismaService } from '../database/prisma.service';
import type { AccessControlService } from '../access-control/access-control.service';
import type { MonthlyManagerReportQueryDto, ReportOverviewQueryDto } from './reports.dto';
import { buildTalentAcquisitionMetrics } from './talent-acquisition-metrics';
import { DAY_MS, normalizeReportSource, type ResolvedReportRange } from './reports-analytics.helper';

function formatYmdInTimezone(date: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value ?? String(date.getUTCFullYear());
    const m = parts.find((p) => p.type === 'month')?.value ?? String(date.getUTCMonth() + 1).padStart(2, '0');
    const d = parts.find((p) => p.type === 'day')?.value ?? String(date.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function shiftYearMonth(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split('-');
  const dt = new Date(Date.UTC(Number(yStr), Number(mStr) - 1 + delta, 15));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export interface MonthlyManagerReportDeps {
  prisma: PrismaService;
  accessControl?: AccessControlService | undefined;
  applicationRelationFilter: (
    query: ReportOverviewQueryDto,
    visibility: Prisma.ApplicationWhereInput,
  ) => Prisma.ApplicationWhereInput;
}

export async function buildMonthlyManagerReport(
  deps: MonthlyManagerReportDeps,
  organizationId: string,
  query: MonthlyManagerReportQueryDto,
  range: ResolvedReportRange,
  user?: AuthUser,
) {
  const { prisma, accessControl, applicationRelationFilter } = deps;
  const now = new Date();
  const country = query.country === 'ARE' ? { in: ['ARE', 'UAE'] } : query.country;
  const visibility = user && accessControl
    ? await accessControl.getApplicationVisibilityWhere(user)
    : { organizationId };

  const orgRecord = typeof prisma.organization?.findUnique === 'function'
    ? await prisma.organization.findUnique({ where: { id: organizationId }, select: { timezone: true } })
    : null;
  const orgTimezone = orgRecord?.timezone || 'Africa/Cairo';

  const ownerFilter = query.ownerId ?? query.recruiterId;
  const isAdmin = !user || (user.roleCodes ?? []).includes('ADMINISTRATOR');

  let allowedOwnerIds: string[] | null = null;
  if (!isAdmin && user) {
    const isManager = (user.roleCodes ?? []).some((code) => ['HIRING_MANAGER', 'TALENT_MANAGER', 'HR_MANAGER'].includes(code));
    if (isManager && typeof prisma.user?.findMany === 'function') {
      const directAndOrg = await prisma.user.findMany({
        where: { organizationId, status: 'Active' },
        select: { id: true, managerId: true },
      });
      const team = new Set<string>([user.userId]);
      let added = true;
      while (added) {
        added = false;
        for (const u of directAndOrg) {
          if (u.managerId && team.has(u.managerId) && !team.has(u.id)) {
            team.add(u.id);
            added = true;
          }
        }
      }
      allowedOwnerIds = [...team];
    } else {
      allowedOwnerIds = [user.userId];
    }
  }

  // 1. Vacancy Tracker (includes in-period requests AND prior-active open/on-hold vacancies overlapping period)
  const CLOSED_REQUEST_STATUSES = new Set(['Rejected', 'Cancelled', 'Closed', 'Filled']);
  const CLOSED_VACANCY_STATUSES = new Set(['Filled', 'Closed', 'Cancelled']);
  const vacancyReqWhere: Prisma.VacancyRequestWhereInput = {
    organizationId,
    OR: [
      { createdAt: { gte: range.from, lt: range.to } },
      { status: { in: ['Pending Approval', 'Approved', 'Needs Changes'] } },
      { vacancy: { status: { in: ['Open', 'On Hold', 'Partially Filled'] } } },
      { vacancy: { updatedAt: { gte: range.from } } },
    ],
    ...(query.branchId ? { branchId: query.branchId } : {}),
    ...(country ? { branch: { country } } : {}),
    ...(query.departmentId ? { departmentId: query.departmentId } : {}),
    ...(query.positionId ? { positionId: query.positionId } : {}),
    ...(query.vacancyId ? { vacancy: { id: query.vacancyId } } : {}),
    AND: [
      ...(ownerFilter ? [{
        OR: [
          { requesterId: ownerFilter },
          { assignedEmployeeId: ownerFilter },
          { vacancy: { primaryRecruiterId: ownerFilter } },
        ],
      }] : []),
      ...(allowedOwnerIds ? [{
        OR: [
          { requesterId: { in: allowedOwnerIds } },
          { assignedEmployeeId: { in: allowedOwnerIds } },
          { vacancy: { primaryRecruiterId: { in: allowedOwnerIds } } },
        ],
      }] : []),
    ],
  };

  const rawRequests = typeof prisma.vacancyRequest?.findMany === 'function'
    ? await prisma.vacancyRequest.findMany({
        where: vacancyReqWhere,
        include: {
          branch: { select: { id: true, name: true, timezone: true } },
          department: { select: { id: true, name: true } },
          position: { select: { id: true, title: true } },
          requester: { select: { id: true, displayName: true } },
          assignedEmployee: { select: { id: true, displayName: true } },
          approvals: {
            where: { status: 'Approved' },
            orderBy: { decidedAt: 'desc' },
            take: 1,
            select: { decidedAt: true },
          },
          vacancy: {
            select: {
              id: true,
              vacancyCode: true,
              status: true,
              approvedHeadcount: true,
              joinedHeadcount: true,
              openedAt: true,
              updatedAt: true,
              blockerReason: true,
              blockerNextAction: true,
              blockerTargetDate: true,
              blockerOwner: { select: { id: true, displayName: true } },
              primaryRecruiter: { select: { id: true, displayName: true } },
              applications: {
                where: { stage: { in: ['Offer', 'Pre-Hire'] } },
                select: {
                  id: true,
                  stage: true,
                  offers: { select: { status: true } },
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      })
    : [];

  const activeOrOverlappingRequests = rawRequests.filter((req) => {
    const createdInRange = req.createdAt ? req.createdAt >= range.from && req.createdAt < range.to : true;
    if (createdInRange) return true;
    const vac = req.vacancy;
    const isCurrentlyOpen = !CLOSED_REQUEST_STATUSES.has(req.status) && (!vac || !CLOSED_VACANCY_STATUSES.has(vac.status));
    if (isCurrentlyOpen) return true;
    return Boolean(vac?.updatedAt && vac.updatedAt >= range.from);
  });

  const vacancyRows = activeOrOverlappingRequests.map((req) => {
    const vac = req.vacancy;
    const plannedSeats = vac?.approvedHeadcount ?? req.requestedHeadcount ?? 1;
    const filledSeats = vac?.joinedHeadcount ?? 0;
    const remainingSeats = Math.max(0, plannedSeats - filledSeats);
    const effectiveStatus = vac?.status ?? req.status;
    const isOpen = !CLOSED_REQUEST_STATUSES.has(req.status) && (!vac || !CLOSED_VACANCY_STATUSES.has(vac.status));
    const onHoldSeats = effectiveStatus === 'On Hold' ? remainingSeats : 0;
    const offersInProgress = (vac?.applications ?? []).filter((app) =>
      ['Offer', 'Pre-Hire'].includes(app.stage)
      || (app.offers ?? []).some((o) => o.status === 'Sent' || o.status === 'Accepted'),
    ).length;
    const activatedAt = vac?.openedAt ?? req.activatedAt ?? null;
    const endRef = vac && CLOSED_VACANCY_STATUSES.has(vac.status) ? vac.updatedAt : now;
    const vacantDays = activatedAt ? Math.max(0, Math.floor((endRef.getTime() - activatedAt.getTime()) / DAY_MS)) : null;
    const approvedAt = req.approvals?.[0]?.decidedAt ?? null;
    const ownerId = vac?.primaryRecruiter?.id ?? req.assignedEmployee?.id ?? req.requester?.id ?? null;
    const ownerName = vac?.primaryRecruiter?.displayName ?? req.assignedEmployee?.displayName ?? req.requester?.displayName ?? 'Unassigned';

    return {
      requestId: req.id,
      requestCode: req.requestCode,
      vacancyId: vac?.id ?? null,
      vacancyCode: vac?.vacancyCode ?? null,
      positionTitle: req.position?.title ?? 'Untitled position',
      branchId: req.branchId,
      branchName: req.branch?.name ?? 'Unassigned branch',
      departmentId: req.departmentId ?? null,
      departmentName: req.department?.name ?? '',
      openingType: req.openingType,
      ownerId,
      ownerName,
      status: effectiveStatus,
      isOpen,
      approvedAt: approvedAt ? approvedAt.toISOString() : null,
      activatedAt: activatedAt ? activatedAt.toISOString() : null,
      plannedSeats,
      filledSeats,
      remainingSeats,
      onHoldSeats,
      offersInProgress,
      vacantDays,
      blockerReason: vac?.blockerReason ?? null,
      blockerOwnerName: vac?.blockerOwner?.displayName ?? (vac?.blockerReason ? ownerName : null),
      blockerNextAction: vac?.blockerNextAction ?? null,
      blockerTargetDate: vac?.blockerTargetDate ? vac.blockerTargetDate.toISOString().slice(0, 10) : null,
    };
  });

  const branchRollupMap = new Map<string, {
    branchId: string;
    branchName: string;
    openRequestsCount: number;
    plannedSeats: number;
    filledSeats: number;
    remainingSeats: number;
    onHoldSeats: number;
    offersInProgress: number;
  }>();
  for (const r of vacancyRows) {
    const b = branchRollupMap.get(r.branchId) ?? {
      branchId: r.branchId,
      branchName: r.branchName,
      openRequestsCount: 0,
      plannedSeats: 0,
      filledSeats: 0,
      remainingSeats: 0,
      onHoldSeats: 0,
      offersInProgress: 0,
    };
    if (r.isOpen) b.openRequestsCount += 1;
    b.plannedSeats += r.plannedSeats;
    b.filledSeats += r.filledSeats;
    b.remainingSeats += r.remainingSeats;
    b.onHoldSeats += r.onHoldSeats;
    b.offersInProgress += r.offersInProgress;
    branchRollupMap.set(r.branchId, b);
  }

  const vacancyTrackerSummary = {
    stillNeededSeats: vacancyRows.filter((r) => r.isOpen).reduce((s, r) => s + r.remainingSeats - r.onHoldSeats, 0),
    totalRequestsCount: vacancyRows.length,
    openRequestsCount: vacancyRows.filter((r) => r.isOpen).length,
    plannedSeats: vacancyRows.reduce((s, r) => s + r.plannedSeats, 0),
    filledSeats: vacancyRows.reduce((s, r) => s + r.filledSeats, 0),
    remainingSeats: vacancyRows.reduce((s, r) => s + r.remainingSeats, 0),
    onHoldSeats: vacancyRows.reduce((s, r) => s + r.onHoldSeats, 0),
    offersInProgress: vacancyRows.reduce((s, r) => s + r.offersInProgress, 0),
  };

  // 2. Scoped Applications + Explicit Outreach for Candidate Activity & Cohort Funnel
  const effectiveQuery: ReportOverviewQueryDto = {
    ...query,
    ...(ownerFilter ? { recruiterId: ownerFilter } : {}),
  };
  const appRelationFilters: Prisma.ApplicationWhereInput[] = [applicationRelationFilter(effectiveQuery, visibility)];
  if (country) appRelationFilters.push({ vacancy: { branch: { country } } });
  if (query.departmentId) {
    appRelationFilters.push({ vacancy: { vacancyRequest: { departmentId: query.departmentId } } });
  }

  const applications = typeof prisma.application?.findMany === 'function'
    ? await prisma.application.findMany({
        where: { AND: [{ organizationId }, ...appRelationFilters] },
        include: {
          candidate: { select: { firstName: true, lastName: true } },
          primaryRecruiter: { select: { id: true, displayName: true } },
          vacancy: {
            include: {
              position: { select: { title: true } },
              branch: { select: { id: true, name: true, timezone: true, country: true, city: true } },
              vacancyRequest: { select: { department: { select: { name: true } } } },
            },
          },
          statusHistory: { select: { fromStage: true, toStage: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
          screeningLogs: {
            orderBy: { screenedAt: 'desc' },
            select: { outcome: true, screenedAt: true, screenerId: true },
          },
          interviews: {
            where: { status: { not: 'Cancelled' } },
            select: { interviewType: true, stageContext: true, status: true, scheduledStart: true, createdAt: true },
          },
          offers: {
            select: {
              status: true,
              createdAt: true,
              updatedAt: true,
              versions: {
                orderBy: { versionNumber: 'desc' },
                select: { status: true, createdAt: true, sentAt: true, sendDates: true, proposedJoiningDate: true },
              },
            },
          },
          hiringCase: { select: { status: true, plannedJoiningDate: true, actualJoiningDate: true } },
        },
        orderBy: { appliedAt: 'desc' },
      })
    : [];

  const outreachRows = typeof prisma.candidateOutreach?.findMany === 'function'
    ? await prisma.candidateOutreach.findMany({
        where: {
          organizationId,
          invitedAt: { gte: range.from, lt: range.to },
          ...(allowedOwnerIds
            ? { invitedById: { in: ownerFilter ? allowedOwnerIds.filter((id) => id === ownerFilter) : allowedOwnerIds } }
            : ownerFilter ? { invitedById: ownerFilter } : {}),
          ...(query.vacancyId ? { vacancyId: query.vacancyId } : {}),
          ...(query.branchId || query.departmentId || query.positionId || country
            ? {
                vacancy: {
                  ...(query.branchId ? { branchId: query.branchId } : {}),
                  ...(country ? { branch: { country } } : {}),
                  ...(query.positionId ? { positionId: query.positionId } : {}),
                  ...(query.departmentId ? { vacancyRequest: { departmentId: query.departmentId } } : {}),
                },
              }
            : {}),
        },
        select: {
          id: true,
          candidateId: true,
          vacancyId: true,
          invitedById: true,
          invitedBy: { select: { id: true, displayName: true } },
          invitedAt: true,
        },
      })
    : [];

  const inRange = (d?: Date | string | null): boolean => {
    if (!d) return false;
    const dt = d instanceof Date ? d : new Date(d);
    if (Number.isNaN(dt.getTime())) return false;
    return dt >= range.from && dt < range.to;
  };

  const activityRows: Array<{
    applicationId: string;
    applicationCode: string;
    candidateName: string;
    positionTitle: string;
    branchName: string;
    departmentName: string;
    source: string;
    ownerId: string | null;
    ownerName: string;
    currentStage: string;
    appliedAt: string;
    cvsReviewed: boolean;
    screeningOutcome: string | null;
    hrPanelTechnicalInterview: boolean;
    preHireAssessment: boolean;
    offerDraftOnly: boolean;
    offerActuallySent: boolean;
    offerAccepted: boolean;
    offerDeclined: boolean;
    declineReason: string | null;
    actualJoined: boolean;
    joinedAt: string | null;
  }> = [];

  const declineReasonsMap = new Map<string, number>();
  const byRecruiterMap = new Map<string, {
    recruiterId: string;
    recruiterName: string;
    cvsReviewed: number;
    screeningTotal: number;
    screeningPassed: number;
    screeningOnHold: number;
    screeningFailed: number;
    interviews: number;
    preHireAssessments: number;
    offerDrafts: number;
    offersSent: number;
    offersAccepted: number;
    offersDeclined: number;
    actualJoins: number;
    sourcedInvited: number;
  }>();

  const getRecruiterBucket = (recruiterId: string | null, recruiterName: string) => {
    const key = recruiterId || 'unassigned';
    const existing = byRecruiterMap.get(key) ?? {
      recruiterId: key,
      recruiterName,
      cvsReviewed: 0,
      screeningTotal: 0,
      screeningPassed: 0,
      screeningOnHold: 0,
      screeningFailed: 0,
      interviews: 0,
      preHireAssessments: 0,
      offerDrafts: 0,
      offersSent: 0,
      offersAccepted: 0,
      offersDeclined: 0,
      actualJoins: 0,
      sourcedInvited: 0,
    };
    if ((existing.recruiterName === 'Assigned Recruiter' || existing.recruiterName === 'Unassigned') && recruiterName !== 'Assigned Recruiter') {
      existing.recruiterName = recruiterName;
    }
    byRecruiterMap.set(key, existing);
    return existing;
  };

  for (const outreach of outreachRows) {
    if (outreach.invitedById) {
      const rb = getRecruiterBucket(outreach.invitedById, outreach.invitedBy?.displayName ?? 'Assigned Recruiter');
      rb.sourcedInvited += 1;
    }
  }

  for (const app of applications) {
    const cvsReviewed = inRange(app.appliedAt ?? app.createdAt);
    const screeningInRange = (app.screeningLogs ?? []).filter((s) => inRange(s.screenedAt));
    const screeningOutcome = screeningInRange[0]?.outcome ?? null;

    const hrPanelTechnicalInterview = (app.interviews ?? []).some(
      (iv) => iv.stageContext !== 'Pre-Hire'
        && iv.interviewType !== 'Assessment'
        && (inRange(iv.scheduledStart) || inRange(iv.createdAt)),
    );
    const preHireAssessment = (app.interviews ?? []).some(
      (iv) => (iv.stageContext === 'Pre-Hire' || iv.interviewType === 'Assessment')
        && (inRange(iv.scheduledStart) || inRange(iv.createdAt)),
    );

    const offerActuallySent = (app.offers ?? []).some((o) =>
      (o.versions ?? []).some((v) => v.status !== 'Draft' && (inRange(v.sentAt) || v.sendDates?.some(inRange))),
    );
    const offerDraftOnly = !offerActuallySent && (app.offers ?? []).some((o) =>
      o.status === 'Draft' && (inRange(o.createdAt) || inRange(o.updatedAt)),
    );
    const offerAccepted = (app.offers ?? []).some((o) => o.status === 'Accepted' && inRange(o.updatedAt));
    const declinedOffer = (app.offers ?? []).find((o) => o.status === 'Declined' && inRange(o.updatedAt));
    const offerDeclined = Boolean(declinedOffer);
    const declineReason = offerDeclined ? (app.rejectionReason?.trim() || 'Declined offer') : null;
    const actualJoined = Boolean(app.hiringCase?.status === 'Joined' && app.hiringCase.actualJoiningDate && app.hiringCase.actualJoiningDate < now && inRange(app.hiringCase.actualJoiningDate));

    if (
      !cvsReviewed
      && !screeningOutcome
      && !hrPanelTechnicalInterview
      && !preHireAssessment
      && !offerDraftOnly
      && !offerActuallySent
      && !offerAccepted
      && !offerDeclined
      && !actualJoined
    ) {
      continue;
    }

    if (offerDeclined && declineReason) {
      declineReasonsMap.set(declineReason, (declineReasonsMap.get(declineReason) ?? 0) + 1);
    }

    const ownerId = app.primaryRecruiter?.id ?? null;
    const ownerName = app.primaryRecruiter?.displayName ?? 'Unassigned';
    const rb = getRecruiterBucket(ownerId, ownerName);
    if (cvsReviewed) rb.cvsReviewed += 1;
    if (screeningOutcome) {
      rb.screeningTotal += 1;
      if (screeningOutcome === 'Passed') rb.screeningPassed += 1;
      else if (screeningOutcome === 'On Hold') rb.screeningOnHold += 1;
      else if (screeningOutcome === 'Failed') rb.screeningFailed += 1;
    }
    if (hrPanelTechnicalInterview) rb.interviews += 1;
    if (preHireAssessment) rb.preHireAssessments += 1;
    if (offerDraftOnly) rb.offerDrafts += 1;
    if (offerActuallySent) rb.offersSent += 1;
    if (offerAccepted) rb.offersAccepted += 1;
    if (offerDeclined) rb.offersDeclined += 1;
    if (actualJoined) rb.actualJoins += 1;

    activityRows.push({
      applicationId: app.id,
      applicationCode: app.applicationCode,
      candidateName: `${app.candidate.firstName} ${app.candidate.lastName}`.trim(),
      positionTitle: app.vacancy.position?.title ?? '',
      branchName: app.vacancy.branch?.name ?? '',
      departmentName: app.vacancy.vacancyRequest?.department?.name ?? app.vacancy.department ?? '',
      source: normalizeReportSource(app.source),
      ownerId,
      ownerName,
      currentStage: app.stage,
      appliedAt: (app.appliedAt ?? app.createdAt).toISOString(),
      cvsReviewed,
      screeningOutcome,
      hrPanelTechnicalInterview,
      preHireAssessment,
      offerDraftOnly,
      offerActuallySent,
      offerAccepted,
      offerDeclined,
      declineReason,
      actualJoined,
      joinedAt: app.hiringCase?.actualJoiningDate ? app.hiringCase.actualJoiningDate.toISOString() : null,
    });
  }

  const candidateActivityTotals = {
    uniqueApplications: activityRows.length,
    sourcedInvited: outreachRows.length,
    cvsReviewed: activityRows.filter((r) => r.cvsReviewed).length,
    screeningTotal: activityRows.filter((r) => Boolean(r.screeningOutcome)).length,
    screeningPassed: activityRows.filter((r) => r.screeningOutcome === 'Passed').length,
    screeningOnHold: activityRows.filter((r) => r.screeningOutcome === 'On Hold').length,
    screeningFailed: activityRows.filter((r) => r.screeningOutcome === 'Failed').length,
    hrPanelTechnicalInterviews: activityRows.filter((r) => r.hrPanelTechnicalInterview).length,
    preHireAssessments: activityRows.filter((r) => r.preHireAssessment).length,
    offerDrafts: activityRows.filter((r) => r.offerDraftOnly).length,
    offersActuallySent: activityRows.filter((r) => r.offerActuallySent).length,
    offersAccepted: activityRows.filter((r) => r.offerAccepted).length,
    offersDeclined: activityRows.filter((r) => r.offerDeclined).length,
    actualJoins: activityRows.filter((r) => r.actualJoined).length,
  };

  // 3. Cohort Funnel (conversions strictly within the applied cohort of this period)
  const cohortApps = applications.filter((app) => inRange(app.appliedAt ?? app.createdAt));
  const cohortTotal = cohortApps.length;
  const cohortScreenedPassed = cohortApps.filter((app) =>
    (app.screeningLogs ?? []).some((s) => s.outcome === 'Passed')
    || ['Interview', 'Offer', 'Pre-Hire', 'Joined'].includes(app.stage),
  ).length;
  const cohortInterviewed = cohortApps.filter((app) =>
    (app.interviews ?? []).some((iv) => iv.stageContext !== 'Pre-Hire' && iv.interviewType !== 'Assessment')
    || ['Offer', 'Pre-Hire', 'Joined'].includes(app.stage),
  ).length;
  const cohortOfferSent = cohortApps.filter((app) =>
    (app.offers ?? []).some((o) =>
      ['Sent', 'Accepted', 'Declined'].includes(o.status)
      || (o.versions ?? []).some((v) => v.sentAt !== null || (v.sendDates?.length ?? 0) > 0),
    ),
  ).length;
  const cohortOfferAccepted = cohortApps.filter((app) =>
    (app.offers ?? []).some((o) => o.status === 'Accepted')
    || ['Pre-Hire', 'Joined'].includes(app.stage),
  ).length;
  const cohortPreHire = cohortApps.filter((app) =>
    (app.interviews ?? []).some((iv) => iv.stageContext === 'Pre-Hire' || iv.interviewType === 'Assessment')
    || ['Pre-Hire', 'Joined'].includes(app.stage),
  ).length;
  const cohortActualJoined = cohortApps.filter((app) =>
    app.hiringCase?.status === 'Joined' && Boolean(app.hiringCase.actualJoiningDate),
  ).length;

  const rawCohortStages = [
    { key: 'cvsApplied', label: 'CV Reviewed / Applied', count: cohortTotal },
    { key: 'screeningPassed', label: 'Screening Passed', count: cohortScreenedPassed },
    { key: 'interviewed', label: 'HR / Panel / Technical Interview', count: cohortInterviewed },
    { key: 'offerSent', label: 'Offer Actually Sent', count: cohortOfferSent },
    { key: 'offerAccepted', label: 'Offer Accepted', count: cohortOfferAccepted },
    { key: 'preHireAssessment', label: 'Pre-Hire Assessment', count: cohortPreHire },
    { key: 'actualJoined', label: 'Actual Joined', count: cohortActualJoined },
  ];
  const cohortFunnelStages = rawCohortStages.map((stage, idx) => {
    const prev = idx === 0 ? null : rawCohortStages[idx - 1]!.count;
    return {
      ...stage,
      conversionFromPreviousPct: prev && prev > 0 ? Math.round((stage.count / prev) * 100) : null,
      cohortConversionPct: cohortTotal > 0 ? Math.round((stage.count / cohortTotal) * 100) : null,
    };
  });

  // 4. Joining Forecast (this month & next month grouped by branch in branch timezone; Actual Joins separate)
  const forecastRows: Array<{
    applicationId: string;
    applicationCode: string;
    candidateName: string;
    positionTitle: string;
    branchId: string;
    branchName: string;
    branchTimezone: string;
    recruiterName: string;
    offerOrHiringStatus: string;
    expectedJoiningDate: string;
    bucket: 'thisMonth' | 'nextMonth';
  }> = [];
  const seenForecastAppIds = new Set<string>();
  const activeForecastApps = applications.filter((app) => !['Joined', 'Rejected', 'Withdrawn'].includes(app.stage));
  for (const app of activeForecastApps) {
    if (seenForecastAppIds.has(app.id)) continue;
    const latestOffer = (app.offers ?? [])[0];
    const latestVersion = latestOffer?.versions?.[0];
    const expectedDate = app.hiringCase?.plannedJoiningDate ?? latestVersion?.proposedJoiningDate ?? null;
    if (!expectedDate) continue;
    if (app.hiringCase && ['Joined', 'Cancelled', 'No-show', 'Withdrawn'].includes(app.hiringCase.status)) continue;
    if (!app.hiringCase && (!latestOffer || !['Sent', 'Accepted'].includes(latestOffer.status))) continue;

    const branchId = app.vacancy.branch?.id ?? 'unassigned';
    const branchName = app.vacancy.branch?.name ?? 'Unassigned branch';
    const branchTz = app.vacancy.branch?.timezone || orgTimezone;
    const expectedYmd = formatYmdInTimezone(expectedDate, branchTz);
    const refBaseYmd = query.month ? `${query.month}-15` : formatYmdInTimezone(now, branchTz);
    const thisMonthKey = refBaseYmd.slice(0, 7);
    const nextMonthKey = shiftYearMonth(thisMonthKey, 1);
    const expectedYm = expectedYmd.slice(0, 7);
    const bucket = expectedYm === thisMonthKey ? 'thisMonth' : expectedYm === nextMonthKey ? 'nextMonth' : null;
    if (!bucket) continue;

    seenForecastAppIds.add(app.id);
    forecastRows.push({
      applicationId: app.id,
      applicationCode: app.applicationCode,
      candidateName: `${app.candidate.firstName} ${app.candidate.lastName}`.trim(),
      positionTitle: app.vacancy.position?.title ?? '',
      branchId,
      branchName,
      branchTimezone: branchTz,
      recruiterName: app.primaryRecruiter?.displayName ?? 'Unassigned',
      offerOrHiringStatus: app.hiringCase?.status ?? (latestOffer ? `Offer ${latestOffer.status}` : app.stage),
      expectedJoiningDate: expectedYmd,
      bucket,
    });
  }

  const forecastByBranchMap = new Map<string, {
    branchId: string;
    branchName: string;
    timezone: string;
    thisMonthCount: number;
    nextMonthCount: number;
    rows: typeof forecastRows;
  }>();
  for (const row of forecastRows) {
    const b = forecastByBranchMap.get(row.branchId) ?? {
      branchId: row.branchId,
      branchName: row.branchName,
      timezone: row.branchTimezone,
      thisMonthCount: 0,
      nextMonthCount: 0,
      rows: [],
    };
    if (row.bucket === 'thisMonth') b.thisMonthCount += 1;
    else b.nextMonthCount += 1;
    b.rows.push(row);
    forecastByBranchMap.set(row.branchId, b);
  }

  // 5. Follow-up Items (job-wide blockers + open hiring/overdue items)
  const followUpRows: Array<{
    kind: 'Vacancy Blocker' | 'Hiring & Pre-Hire' | 'Overdue Task';
    referenceCode: string;
    title: string;
    branchName: string;
    delayReason: string;
    ownerName: string;
    nextAction: string;
    targetDate: string | null;
    vacancyId: string | null;
    applicationId: string | null;
  }> = [];

  for (const v of vacancyRows) {
    if (v.isOpen && v.blockerReason) {
      followUpRows.push({
        kind: 'Vacancy Blocker',
        referenceCode: v.vacancyCode ?? v.requestCode,
        title: v.positionTitle,
        branchName: v.branchName,
        delayReason: v.blockerReason,
        ownerName: v.blockerOwnerName ?? v.ownerName,
        nextAction: v.blockerNextAction ?? 'Resolve vacancy blocker',
        targetDate: v.blockerTargetDate,
        vacancyId: v.vacancyId,
        applicationId: null,
      });
    }
  }

  for (const app of activeForecastApps) {
    if (app.hiringCase && ['Pending Compliance', 'Pending Final Approval', 'Awaiting Joining', 'Postponed'].includes(app.hiringCase.status)) {
      followUpRows.push({
        kind: 'Hiring & Pre-Hire',
        referenceCode: app.applicationCode,
        title: `${app.candidate.firstName} ${app.candidate.lastName}`.trim(),
        branchName: app.vacancy.branch?.name ?? '',
        delayReason: app.hiringCase.status === 'Postponed' ? 'Joining postponed' : `Awaiting ${app.hiringCase.status.replace('Pending ', '')}`,
        ownerName: app.primaryRecruiter?.displayName ?? 'Unassigned',
        nextAction: app.hiringCase.status === 'Pending Final Approval' ? 'Complete final approval' : app.hiringCase.status === 'Pending Compliance' ? 'Complete pre-hire checks & assessment' : 'Confirm actual joining',
        targetDate: app.hiringCase.plannedJoiningDate ? app.hiringCase.plannedJoiningDate.toISOString().slice(0, 10) : null,
        vacancyId: app.vacancyId,
        applicationId: app.id,
      });
    }
  }

  return {
    range: {
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      month: query.month ?? null,
      organizationTimezone: orgTimezone,
    },
    definitions: {
      hiredVsAccepted: 'Actual Joined counts confirmed commencement (actualJoiningDate). Offer Accepted is tracked separately until the presentation Hired definition is confirmed.',
      sourcedInvited: 'Sourced / Invited counts explicit CandidateOutreach events only and is never inferred from CV uploads.',
      cohortVsActivity: 'Candidate Activity sums events occurring during the selected period (deduplicated per application). Cohort Funnel tracks conversion of the cohort applied during the selected period.',
    },
    vacancyTracker: {
      summary: vacancyTrackerSummary,
      byBranch: [...branchRollupMap.values()].sort((a, b) => a.branchName.localeCompare(b.branchName)),
      rows: vacancyRows,
    },
    talentAcquisition: buildTalentAcquisitionMetrics(applications, outreachRows, range, now),
    candidateActivity: {
      totals: candidateActivityTotals,
      byRecruiter: [...byRecruiterMap.values()].sort((a, b) => a.recruiterName.localeCompare(b.recruiterName)),
      declineReasons: [...declineReasonsMap.entries()].map(([reason, count]) => ({ reason, count })),
      rows: activityRows,
    },
    cohortFunnel: {
      sourcedInvited: {
        available: outreachRows.length > 0,
        count: outreachRows.length,
        note: 'Counted strictly from explicit CandidateOutreach records; never inferred from CV uploads.',
      },
      stages: cohortFunnelStages,
    },
    joiningForecast: {
      summary: {
        thisMonthCount: forecastRows.filter((r) => r.bucket === 'thisMonth').length,
        nextMonthCount: forecastRows.filter((r) => r.bucket === 'nextMonth').length,
        actualJoinsInPeriod: candidateActivityTotals.actualJoins,
      },
      byBranch: [...forecastByBranchMap.values()].sort((a, b) => a.branchName.localeCompare(b.branchName)),
      rows: forecastRows.sort((a, b) => a.expectedJoiningDate.localeCompare(b.expectedJoiningDate)),
    },
    followUp: {
      totalOpenItems: followUpRows.length,
      rows: followUpRows,
    },
  };
}

export type MonthlyManagerReportResult = Awaited<ReturnType<typeof buildMonthlyManagerReport>>;
