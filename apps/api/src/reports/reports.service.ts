import { BadRequestException, HttpException, Inject, Injectable, Optional } from '@nestjs/common';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { PrismaService } from '../database/prisma.service';
import { AccessControlService } from '../access-control/access-control.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import { exportFailed } from '../common/errors/api-error';
import type { Prisma } from '@recruitflow/database';
import type {
  AuthUser,
  ReportKpis,
  FunnelStage,
  DepartmentHiring,
  EntityReport,
  RecruiterWorkload,
  ReportOverview,
  ReportTrendPoint,
  RecruitmentKpiItem,
  ReportSummaryCardMetric,
  ReportSummaryCards,
} from '@recruitflow/contracts';
import type { MonthlyManagerReportQueryDto, ReportOverviewQueryDto } from './reports.dto';
import { monthRange, parseCairoDateBound } from '../results/results.calc';
import {
  DAY_MS,
  PROGRESSION_STAGES,
  activityApplicationSelect,
  buildFollowUps,
  buildReachedFunnel,
  buildSourcePerformance,
  buildTimeToHire,
  buildTopJobs,
  normalizeReportSource,
  offerSentWithin,
  summaryActivityItem,
  type ResolvedReportRange,
} from './reports-analytics.helper';
import {
  buildCandidateActivityExcelBuffer,
  buildMonthlyManagerExcelBuffer,
  buildOverviewExcelBuffer,
  buildVacancyTrackerExcelBuffer,
} from './reports-excel.helper';
import { buildMonthlyManagerReport } from './reports-monthly-manager.helper';

export { normalizeReportSource };

const REPORTING_ROLE_CODES = ['ADMINISTRATOR', 'TALENT_MANAGER', 'HR_MANAGER', 'PERFORMANCE_ADMIN'];

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(AccessControlService) private readonly accessControl?: AccessControlService,
  ) {}

  async getOverview(
    organizationId: string,
    query: ReportOverviewQueryDto,
    user?: AuthUser,
  ): Promise<ReportOverview> {
    const asOfDate = new Date();
    const range = this.resolveRange(query);
    const visibility = user && this.accessControl
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const applicationWhere = this.applicationWhere(organizationId, range.from, range.to, query, visibility);
    const openApplicationsWhere: Prisma.ApplicationWhereInput = {
      AND: [
        { organizationId, stage: { notIn: ['Joined', 'Rejected', 'Withdrawn'] } },
        this.applicationRelationFilter(query, visibility),
      ],
    };
    const canViewRecruiterTeam = !user || user.roleCodes.some((roleCode) => REPORTING_ROLE_CODES.includes(roleCode));
    const recruiterUserScope = user && !canViewRecruiterTeam ? { id: user.userId } : {};

    const [
      applications,
      openApplicationsRaw,
      offers,
      interviews,
      joinedCasesRaw,
      vacancies,
      users,
      filterBranches,
      filterPositions,
      filterRecruiters,
      openTasksRaw,
    ] = await Promise.all([
      this.prisma.application.findMany({
        where: applicationWhere,
        select: {
          id: true,
          candidateId: true,
          vacancyId: true,
          source: true,
          stage: true,
          appliedAt: true,
          createdAt: true,
          updatedAt: true,
          followUpDate: true,
          candidate: { select: { id: true, firstName: true, lastName: true } },
          vacancy: { select: { id: true, vacancyCode: true, position: { select: { title: true } } } },
          primaryRecruiter: { select: { id: true, displayName: true } },
          statusHistory: {
            select: { fromStage: true, toStage: true, createdAt: true },
            orderBy: { createdAt: 'asc' },
          },
          interviews: {
            select: {
              id: true,
              status: true,
              scheduledStart: true,
              attendees: { select: { userId: true, user: { select: { displayName: true } } } },
              scorecards: { select: { interviewerId: true, submittedAt: true } },
            },
          },
          offers: {
            select: {
              id: true,
              status: true,
              versions: {
                select: {
                  approvals: { select: { status: true, approver: { select: { displayName: true } } } },
                },
              },
            },
          },
          hiringCase: {
            select: {
              id: true,
              status: true,
              actualJoiningDate: true,
              approvals: { select: { status: true, approver: { select: { displayName: true } } } },
            },
          },
        },
      }),
      this.prisma.application.findMany({
        where: openApplicationsWhere,
        select: {
          id: true,
          candidateId: true,
          vacancyId: true,
          stage: true,
          appliedAt: true,
          createdAt: true,
          updatedAt: true,
          followUpDate: true,
          candidate: { select: { id: true, firstName: true, lastName: true } },
          vacancy: { select: { id: true, vacancyCode: true, position: { select: { title: true } } } },
          primaryRecruiter: { select: { id: true, displayName: true } },
          statusHistory: {
            select: { fromStage: true, toStage: true, createdAt: true },
            orderBy: { createdAt: 'asc' },
          },
          notes: {
            select: { createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
          screeningLogs: {
            select: { screenedAt: true },
            orderBy: { screenedAt: 'desc' },
            take: 1,
          },
          interviews: {
            select: {
              id: true,
              status: true,
              scheduledStart: true,
              attendees: { select: { userId: true, user: { select: { displayName: true } } } },
              scorecards: { select: { interviewerId: true, submittedAt: true } },
            },
          },
          offers: {
            select: {
              id: true,
              status: true,
              versions: {
                select: {
                  approvals: { select: { status: true, approver: { select: { displayName: true } } } },
                },
              },
            },
          },
          hiringCase: {
            select: {
              id: true,
              status: true,
              approvals: { select: { status: true, approver: { select: { displayName: true } } } },
            },
          },
        },
      }),
      this.prisma.offer.findMany({
        where: {
          organizationId,
          ...offerSentWithin(range),
          application: this.applicationRelationFilter(query, visibility),
        },
        select: {
          id: true,
          status: true,
          sendEvents: { where: { sentAt: { gte: range.from, lt: range.to } }, orderBy: { sentAt: 'asc' }, take: 1, select: { sentAt: true } },
          versions: { where: { sentAt: { gte: range.from, lt: range.to } }, orderBy: { sentAt: 'asc' }, take: 1, select: { sentAt: true } },
          application: { select: { ...activityApplicationSelect, appliedAt: true } },
        },
      }),
      this.prisma.interview.findMany({
        where: {
          organizationId,
          scheduledStart: { gte: range.from, lt: range.to },
          application: this.applicationRelationFilter(query, visibility),
        },
        select: {
          id: true, status: true, scheduledStart: true,
          application: { select: activityApplicationSelect },
        },
      }),
      this.prisma.hiringCase.findMany({
        where: {
          organizationId,
          status: 'Joined',
          actualJoiningDate: { gte: range.from, lt: range.to },
          application: this.applicationRelationFilter(query, visibility),
        },
        select: {
          applicationId: true,
          actualJoiningDate: true,
          application: {
            select: {
              id: true,
              candidateId: true,
              vacancyId: true,
              appliedAt: true,
              createdAt: true,
              candidate: { select: { firstName: true, lastName: true } },
              primaryRecruiter: { select: { displayName: true } },
              vacancy: {
                select: {
                  id: true,
                  branchId: true,
                  openedAt: true,
                  positionId: true,
                  position: { select: { title: true } },
                },
              },
            },
          },
        },
      }),
      this.prisma.vacancy.findMany({
        where: {
          organizationId,
          status: { not: 'Cancelled' },
          ...(query.vacancyId ? { id: query.vacancyId } : {}),
          ...(query.branchId ? { branchId: query.branchId } : {}),
          ...(query.positionId ? { positionId: query.positionId } : {}),
          ...(user && !canViewRecruiterTeam ? { applications: { some: visibility } } : {}),
        },
        select: {
          id: true,
          vacancyCode: true,
          approvedHeadcount: true,
          positionId: true,
          position: { select: { title: true } },
          applications: {
            select: { hiringCase: { select: { status: true } } },
          },
        },
      }),
      this.prisma.user.findMany({
        where: {
          organizationId,
          status: 'Active',
          ...(user && !canViewRecruiterTeam
            ? { id: user.userId }
            : query.recruiterId ? { id: query.recruiterId } : {}),
          OR: [
            { userRoles: { some: { role: { code: 'RECRUITER', status: 'Active' } } } },
            { assignments: { some: { isActive: true, roleCode: 'RECRUITER', vacancy: { organizationId } } } },
            { primaryApplications: { some: applicationWhere } },
          ],
        },
        select: {
          id: true,
          displayName: true,
          _count: {
            select: {
              assignments: {
                where: {
                  isActive: true,
                  roleCode: 'RECRUITER',
                  vacancy: { organizationId },
                },
              },
              primaryApplications: { where: applicationWhere },
              assignedTasks: {
                where: {
                  organizationId,
                  dueAt: { lt: asOfDate },
                  status: { in: ['Open', 'In Progress'] },
                },
              },
            },
          },
        },
      }),
      this.prisma.branch.findMany({
        where: { organizationId, status: 'Active' },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      }),
      this.prisma.position.findMany({
        where: { organizationId, status: 'Active' },
        orderBy: { title: 'asc' },
        select: { id: true, title: true },
      }),
      this.prisma.user.findMany({
        where: {
          organizationId,
          status: 'Active',
          ...recruiterUserScope,
          OR: [
            { userRoles: { some: { role: { code: 'RECRUITER', status: 'Active' } } } },
            { assignments: { some: { isActive: true, roleCode: 'RECRUITER', vacancy: { organizationId } } } },
            { primaryApplications: { some: { organizationId } } },
          ],
        },
        orderBy: { displayName: 'asc' },
        select: { id: true, displayName: true },
      }),
      this.prisma.task?.findMany
        ? this.prisma.task.findMany({
            where: {
              organizationId,
              status: { in: ['Open', 'In Progress'] },
              ...(user && !canViewRecruiterTeam
                ? { assigneeUserId: user.userId }
                : query.recruiterId ? { assigneeUserId: query.recruiterId } : {}),
            },
            orderBy: { dueAt: 'asc' },
            take: 50,
            select: {
              id: true,
              title: true,
              dueAt: true,
              entityType: true,
              entityId: true,
              assignee: { select: { displayName: true } },
            },
          })
        : Promise.resolve([]),
    ]);

    // B8: activity counters (audit-log action counts per recruiter) were removed: v2 §9 does not score activity.
    const seenJoinedApps = new Set<string>();
    const joinedCases = joinedCasesRaw.filter((hc) => {
      if (!hc.actualJoiningDate) return false;
      const appId = (hc as { applicationId?: string }).applicationId;
      if (!appId) return true;
      if (seenJoinedApps.has(appId)) return false;
      seenJoinedApps.add(appId);
      return true;
    });

    const sentOffers = offers.flatMap((offer) => {
      const eventDate = offer.sendEvents?.[0]?.sentAt;
      const versionDate = offer.versions?.[0]?.sentAt;
      const sentAt = eventDate && versionDate
        ? (eventDate < versionDate ? eventDate : versionDate)
        : eventDate ?? versionDate;
      return sentAt ? [{ ...offer, sentAt }] : [];
    });
    const acceptedOffers = sentOffers.filter((offer) => offer.status === 'Accepted').length;
    const completedInterviews = interviews.filter((interview) => ['Completed', 'No-show'].includes(interview.status));
    const noShows = completedInterviews.filter((interview) => interview.status === 'No-show').length;
    const sourceCounts = new Map<string, { total: number; joined: number }>();
    for (const application of applications) {
      const source = normalizeReportSource(application.source);
      const current = sourceCounts.get(source) ?? { total: 0, joined: 0 };
      current.total += 1;
      const hc = (application as { hiringCase?: { status: string } | null }).hiringCase;
      if (application.stage === 'Joined' || hc?.status === 'Joined') current.joined += 1;
      sourceCounts.set(source, current);
    }
    const topSource = [...sourceCounts.entries()].sort((left, right) => right[1].total - left[1].total)[0];

    const timeToFillSamples = joinedCases.flatMap((hiringCase) => {
      const start = hiringCase.application?.vacancy?.openedAt;
      const end = hiringCase.actualJoiningDate;
      return start && end ? [Math.max(0, (end.getTime() - start.getTime()) / DAY_MS)] : [];
    });
    const timeToFill = timeToFillSamples.length > 0
      ? Math.round(timeToFillSamples.reduce((total, days) => total + days, 0) / timeToFillSamples.length)
      : 0;
    const timeToOffer = sentOffers.length === 0
      ? 0
      : Math.round(sentOffers.reduce((total, offer) =>
          total + Math.max(0, (offer.sentAt.getTime() - offer.application.appliedAt.getTime()) / DAY_MS), 0) / sentOffers.length);

    const stageCounts = new Map<string, number>();
    applications.forEach((application) => stageCounts.set(application.stage, (stageCounts.get(application.stage) ?? 0) + 1));
    const appliedCount = stageCounts.get('Applied') ?? applications.length;
    const funnelStages = ['Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire', 'Joined'];

    const hiringByPosition = new Map<string, { positionId: string; position: string; target: number; joined: number }>();
    for (const vacancy of vacancies) {
      const current = hiringByPosition.get(vacancy.positionId) ?? {
        positionId: vacancy.positionId,
        position: vacancy.position.title,
        target: 0,
        joined: 0,
      };
      current.target += vacancy.approvedHeadcount;
      current.joined += vacancy.applications.filter((application) => application.hiringCase?.status === 'Joined').length;
      hiringByPosition.set(vacancy.positionId, current);
    }

    const kpis: ReportKpis = {
      timeToFill: { value: timeToFill, sampleCount: timeToFillSamples.length },
      timeToOffer: { value: timeToOffer, target: 25 },
      offerAcceptanceRate: {
        value: sentOffers.length === 0 ? 0 : Math.round((acceptedOffers / sentOffers.length) * 100),
        accepted: acceptedOffers,
        total: sentOffers.length,
      },
      interviewNoShowRate: {
        value: completedInterviews.length === 0 ? 0 : Math.round((noShows / completedInterviews.length) * 100),
        noShows,
        total: completedInterviews.length,
      },
      topSource: {
        name: topSource?.[0] ?? 'No data',
        conversionRate: topSource && topSource[1].total > 0
          ? Math.round((topSource[1].joined / topSource[1].total) * 100)
          : 0,
      },
      totalJoined: {
        count: joinedCases.length,
        branches: new Set(joinedCases.map((item) => item.application.vacancy.branchId)).size,
      },
    };

    const openApplications =
      openApplicationsRaw ?? applications.filter((a) => !['Joined', 'Rejected', 'Withdrawn'].includes(a.stage));
    const openTasks = openTasksRaw ?? [];
    const reachedFunnel = buildReachedFunnel(applications, asOfDate);
    const timeToHire = buildTimeToHire(applications, openApplications, joinedCases, asOfDate, user);
    const sourcePerformance = buildSourcePerformance(applications, reachedFunnel);
    const followUps = buildFollowUps(openApplications, openTasks, canViewRecruiterTeam, asOfDate, user);
    const distinctCandidateIds = new Set(applications.map((application) => application.candidateId || application.id));
    const newCandidatesCount = distinctCandidateIds.size;
    const summaryCards = await this.buildSummaryCards(
      organizationId,
      range,
      query,
      visibility,
      newCandidatesCount,
      interviews.length,
      sentOffers.length,
      joinedCases.length,
    );
    const topJobs = buildTopJobs(applications);

    return {
      asOf: asOfDate.toISOString(),
      range: { from: range.from.toISOString(), to: range.to.toISOString() },
      kpis,
      summaryCards,
      summaryActivity: {
        interviewsScheduled: interviews.flatMap((record) => record.application
          ? [summaryActivityItem(record.id, record.application, record.scheduledStart)] : []),
        offersSent: sentOffers.map((record) => summaryActivityItem(record.id, record.application, record.sentAt)),
        hires: joinedCases.flatMap((record) => record.application && record.actualJoiningDate
          ? [summaryActivityItem(record.applicationId, record.application, record.actualJoiningDate)] : []),
      },
      topJobs,
      trend: this.buildTrend(range.from, range.to, applications, interviews, sentOffers, joinedCases),
      sourceBreakdown: [...sourceCounts.entries()]
        .map(([name, values]) => ({
          name,
          total: values.total,
          joined: values.joined,
          conversionRate: values.total > 0 ? Math.round((values.joined / values.total) * 100) : 0,
        }))
        .sort((left, right) => right.total - left.total),
      funnel: funnelStages.map((name, index) => {
        const count = stageCounts.get(name) ?? 0;
        const previousName = index > 0 ? funnelStages[index - 1] : undefined;
        const previousCount = previousName ? (stageCounts.get(previousName) ?? 0) : null;
        const conversionRate = previousCount !== null && previousCount > 0 && count <= previousCount
          ? Math.round((count / previousCount) * 100)
          : null;
        return {
          name,
          count,
          percent: appliedCount === 0 ? 0 : Math.min(100, Math.round((count / appliedCount) * 100)),
          conversionRate,
        };
      }),
      hiringByPosition: [...hiringByPosition.values()].sort((left, right) => right.target - left.target),
      recruiterWorkload: users.map((u) => ({
        id: u.id,
        name: u.displayName,
        vacancies: u._count.assignments,
        applications: u._count.primaryApplications,
        overdueTasks: u._count.assignedTasks,
      })),
      filterOptions: {
        branches: filterBranches.map((branch) => ({ id: branch.id, label: branch.name })),
        positions: filterPositions.map((position) => ({ id: position.id, label: position.title })),
        recruiters: filterRecruiters.map((recruiter) => ({ id: recruiter.id, label: recruiter.displayName })),
        vacancies: vacancies
          .filter((v) => Boolean(v.id))
          .map((v) => ({
            id: v.id,
            label: v.vacancyCode ? `${v.position.title} (${v.vacancyCode})` : v.position.title,
          })),
      },
      reachedFunnel,
      timeToHire,
      sourcePerformance,
      followUps,
      recruitmentKpis: (() => {
        const targetHeadcount = vacancies.reduce((acc, vacancy) => acc + Math.max(0, vacancy.approvedHeadcount), 0);
        const attendedInterviews = interviews.filter((interview) => interview.status === 'Completed').length;
        const attendanceDenominator = completedInterviews.length;
        const invitationRate = attendanceDenominator > 0 ? Math.round((attendedInterviews / attendanceDenominator) * 100) : 0;
        const acceptedFinalRate = targetHeadcount > 0 ? Math.round((acceptedOffers / targetHeadcount) * 100) : 0;
        const offersVsTargetRate = targetHeadcount > 0 ? Math.round((sentOffers.length / targetHeadcount) * 100) : 0;
        const hiresVsTargetRate = targetHeadcount > 0 ? Math.round((joinedCases.length / targetHeadcount) * 100) : 0;

        const kpiItems: RecruitmentKpiItem[] = [
          {
            id: 'kpi-invitation',
            position: 'Recruitment',
            name: 'Interview Attendance',
            definition: 'The share of completed interview records marked Completed rather than No-show.',
            currentValue: invitationRate,
            formattedValue: `${invitationRate}%`,
            targetValue: 80,
            formattedTarget: '80%',
            unit: '%',
            achievementRate: Math.min(100, Math.round((invitationRate / 80) * 100)),
            status: invitationRate >= 80 ? 'On Target' : 'Under Target',
            notes: `${attendedInterviews} attended of ${attendanceDenominator} completed or no-show interviews`,
          },
          {
            id: 'kpi-accepted-final',
            position: 'Recruitment',
            name: 'Accepted Final',
            definition: 'Measures the percentage of candidates who accepted the final offer Vs target',
            currentValue: acceptedFinalRate,
            formattedValue: `${acceptedFinalRate}%`,
            targetValue: 100,
            formattedTarget: '100%',
            unit: '%',
            achievementRate: Math.min(100, acceptedFinalRate),
            status: acceptedFinalRate >= 100 ? 'Exceeded' : acceptedFinalRate >= 80 ? 'On Target' : 'Under Target',
            notes: `${acceptedOffers} accepted offers vs ${targetHeadcount} target positions`,
          },
          {
            id: 'kpi-offers',
            position: 'Recruitment',
            name: 'Offers',
            definition: 'Measures the percentage of offers Vs. target.',
            currentValue: offersVsTargetRate,
            formattedValue: `${offersVsTargetRate}%`,
            targetValue: 100,
            formattedTarget: '100%',
            unit: '%',
            achievementRate: Math.min(100, offersVsTargetRate),
            status: offersVsTargetRate >= 100 ? 'Exceeded' : offersVsTargetRate >= 80 ? 'On Target' : 'Under Target',
            notes: `${sentOffers.length} extended offers vs ${targetHeadcount} target positions`,
          },
          {
            id: 'kpi-hires',
            position: 'Recruitment',
            name: 'Hires',
            definition: 'Measures the percentage of hires vs the target',
            currentValue: hiresVsTargetRate,
            formattedValue: `${hiresVsTargetRate}%`,
            targetValue: 100,
            formattedTarget: '100%',
            unit: '%',
            achievementRate: Math.min(100, hiresVsTargetRate),
            status: hiresVsTargetRate >= 100 ? 'Exceeded' : hiresVsTargetRate >= 80 ? 'On Target' : 'Under Target',
            notes: `${joinedCases.length} confirmed hires vs ${targetHeadcount} target positions`,
          },
          {
            id: 'kpi-time-to-fill',
            position: 'Recruitment',
            name: 'Time to Fill',
            definition: 'Average calendar days from vacancy opening to actual joining for hires in the selected period.',
            currentValue: timeToFill,
            formattedValue: `${timeToFill} Days`,
            targetValue: 30,
            formattedTarget: '≤ 30 Days',
            unit: 'Days',
            achievementRate: timeToFill === 0 ? 100 : Math.min(100, Math.round((30 / Math.max(1, timeToFill)) * 100)),
            status: timeToFill > 0 && timeToFill <= 30 ? 'On Target' : timeToFill > 30 ? 'Under Target' : 'On Target',
            notes: 'Calculated from vacancy opening date to actual joining date; hires without either date are excluded.',
          },
        ];

        return kpiItems.filter((item) => {
          if (item.id === 'kpi-invitation') return attendanceDenominator > 0;
          if (['kpi-accepted-final', 'kpi-offers', 'kpi-hires'].includes(item.id)) return targetHeadcount > 0;
          if (item.id === 'kpi-time-to-fill') return timeToFillSamples.length > 0;
          return false;
        });
      })(),
    };
  }

  private async buildSummaryCards(
    organizationId: string,
    range: ResolvedReportRange,
    query: ReportOverviewQueryDto,
    visibility: Prisma.ApplicationWhereInput | undefined,
    newCandidatesCount: number,
    interviewsCount: number,
    offersCount: number,
    hiresCount: number,
  ): Promise<ReportSummaryCards> {
    const durationMs = Math.max(DAY_MS, range.to.getTime() - range.from.getTime());
    const prevFrom = new Date(range.from.getTime() - durationMs);
    const prevTo = range.from;
    const relFilter = this.applicationRelationFilter(query, visibility);

    const hasCountApi =
      typeof this.prisma.application?.groupBy === 'function' &&
      typeof this.prisma.interview?.count === 'function' &&
      typeof this.prisma.offer?.count === 'function' &&
      typeof this.prisma.hiringCase?.count === 'function';

    let prevApps: number | null = null;
    let prevInterviews: number | null = null;
    let prevOffers: number | null = null;
    let prevHires: number | null = null;

    if (hasCountApi) {
      try {
        [prevApps, prevInterviews, prevOffers, prevHires] = await Promise.all([
          this.prisma.application.groupBy({
            by: ['candidateId'],
            where: this.applicationWhere(organizationId, prevFrom, prevTo, query, visibility),
          }).then((candidates) => candidates.length),
          this.prisma.interview.count({
            where: {
              organizationId,
              scheduledStart: { gte: prevFrom, lt: prevTo },
              application: relFilter,
            },
          }),
          this.prisma.offer.count({
            where: {
              organizationId,
              ...offerSentWithin({ from: prevFrom, to: prevTo }),
              application: relFilter,
            },
          }),
          this.prisma.hiringCase.count({
            where: {
              organizationId,
              status: 'Joined',
              actualJoiningDate: { gte: prevFrom, lt: prevTo },
              application: relFilter,
            },
          }),
        ]);
      } catch {
        prevApps = null;
        prevInterviews = null;
        prevOffers = null;
        prevHires = null;
      }
    }

    const toMetric = (count: number, previousCount: number | null): ReportSummaryCardMetric => ({
      count,
      previousCount,
      changePct:
        previousCount !== null && previousCount > 0
          ? Math.round(((count - previousCount) / previousCount) * 100)
          : null,
    });

    return {
      newCandidates: toMetric(newCandidatesCount, prevApps),
      interviewsScheduled: toMetric(interviewsCount, prevInterviews),
      offersSent: toMetric(offersCount, prevOffers),
      hires: toMetric(hiresCount, prevHires),
    };
  }

  async exportExcel(organizationId: string, query: ReportOverviewQueryDto, user?: AuthUser): Promise<Buffer> {
    try {
      const overview = await this.getOverview(organizationId, query, user);
      const byEntity = await this.getByEntity(organizationId, query, user);
      return buildOverviewExcelBuffer(overview, byEntity);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw exportFailed('The report could not be exported. Please try again.');
    }
  }

  private resolveRange(query: ReportOverviewQueryDto): ResolvedReportRange {
    if (query.month) {
      const mr = monthRange(query.month, new Date());
      if (!mr) throw new BadRequestException('month must be YYYY-MM.');
      return { from: mr.from, to: mr.to };
    }
    const to = query.to ? parseCairoDateBound(query.to, 'end') : new Date();
    const from = query.from ? parseCairoDateBound(query.from, 'start') : new Date(to.getTime() - (29 * DAY_MS));
    if (from > to) throw new BadRequestException('Report start date must be before the end date.');

    return { from, to };
  }

  /** Report filters are ANDed with the access scope; a filter never replaces the scope. */
  private applicationRelationFilter(
    query: ReportOverviewQueryDto,
    visibility?: Prisma.ApplicationWhereInput,
  ): Prisma.ApplicationWhereInput {
    const filters: Prisma.ApplicationWhereInput[] = [visibility ?? {}];
    if (query.vacancyId) filters.push({ vacancyId: query.vacancyId });
    if (query.recruiterId) filters.push({ primaryRecruiterId: query.recruiterId });
    if (query.branchId) filters.push({ vacancy: { branchId: query.branchId } });
    if (query.positionId) filters.push({ vacancy: { positionId: query.positionId } });
    return { AND: filters };
  }

  private applicationWhere(
    organizationId: string,
    from: Date,
    to: Date,
    query: ReportOverviewQueryDto,
    visibility?: Prisma.ApplicationWhereInput,
  ): Prisma.ApplicationWhereInput {
    return { AND: [{ organizationId, createdAt: { gte: from, lt: to } }, this.applicationRelationFilter(query, visibility)] };
  }

  private buildTrend(
    from: Date,
    to: Date,
    applications: Array<{ createdAt: Date }>,
    interviews: Array<{ scheduledStart: Date }>,
    offers: Array<{ sentAt: Date }>,
    joinedCases: Array<{ actualJoiningDate: Date | null }>,
  ): ReportTrendPoint[] {
    const durationDays = Math.max(1, Math.ceil((to.getTime() - from.getTime()) / DAY_MS));
    const bucketDays = durationDays <= 31 ? 1 : durationDays <= 120 ? 7 : 30;
    const bucketMs = bucketDays * DAY_MS;
    const points: ReportTrendPoint[] = [];

    for (let start = from.getTime(); start < to.getTime(); start += bucketMs) {
      const end = Math.min(to.getTime(), start + bucketMs);
      const inBucket = (value: Date | null) => value !== null && value.getTime() >= start && value.getTime() < end;
      const startDate = new Date(start);
      points.push({
        periodStart: startDate.toISOString(),
        label: startDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
        applications: applications.filter((item) => inBucket(item.createdAt)).length,
        interviews: interviews.filter((item) => inBucket(item.scheduledStart)).length,
        offers: offers.filter((item) => inBucket(item.sentAt)).length,
        joined: joinedCases.filter((item) => inBucket(item.actualJoiningDate)).length,
      });
    }

    return points;
  }

  async getKpis(organizationId: string, user?: AuthUser, query: ReportOverviewQueryDto = {}): Promise<ReportKpis> {
    const visibility = user && this.accessControl
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    // Meeting notes 2026-11-25 (item 5): branch filter across the KPIs.
    const scoped = this.branchScopedVisibility(query, visibility);
    const [applications, offers, interviews, joinedCases] = await Promise.all([
      this.prisma.application.findMany({
        where: scoped,
        select: { source: true, stage: true, createdAt: true },
      }),
      this.prisma.offer.findMany({
        where: { organizationId, application: scoped },
        select: {
          status: true,
          createdAt: true,
          application: { select: { createdAt: true } },
        },
      }),
      this.prisma.interview.findMany({
        where: { organizationId, application: scoped },
        select: { status: true },
      }),
      this.prisma.hiringCase.findMany({
        where: { organizationId, status: 'Joined', application: scoped },
        select: {
          actualJoiningDate: true,
          createdAt: true,
          application: { select: { vacancy: { select: { branchId: true } } } },
        },
      }),
    ]);

    const totalOffers = offers.length;
    const acceptedOffers = offers.filter((offer) => offer.status === 'Accepted').length;
    const noShows = interviews.filter((interview) => interview.status === 'No-show').length;
    const completedInterviews = interviews.filter((interview) =>
      ['Completed', 'No-show'].includes(interview.status),
    ).length;
    const averageTimeToFill = joinedCases.length === 0
      ? 0
      : Math.max(0, Math.round(
          joinedCases.reduce((sum, item) => {
            const end = item.actualJoiningDate ?? item.createdAt;
            const diff = (end.getTime() - item.createdAt.getTime()) / 86_400_000;
            return sum + Math.max(0, diff);
          }, 0) / joinedCases.length,
        ));
    const averageTimeToOffer = offers.length === 0
      ? 0
      : Math.max(0, Math.round(
          offers.reduce((sum, offer) => {
            const diff = (offer.createdAt.getTime() - offer.application.createdAt.getTime()) / 86_400_000;
            return sum + Math.max(0, diff);
          }, 0) / offers.length,
        ));

    const sourceCounts = new Map<string, { total: number; joined: number }>();
    for (const application of applications) {
      const source = normalizeReportSource(application.source);
      const current = sourceCounts.get(source) ?? { total: 0, joined: 0 };
      current.total += 1;
      if (application.stage === 'Joined') current.joined += 1;
      sourceCounts.set(source, current);
    }
    const topSourceEntry = [...sourceCounts.entries()].sort((a, b) => b[1].total - a[1].total)[0];

    return {
      timeToFill: { value: averageTimeToFill },
      timeToOffer: { value: averageTimeToOffer, target: 25 },
      offerAcceptanceRate: {
        value: totalOffers === 0 ? 0 : Math.round((acceptedOffers / totalOffers) * 100),
        accepted: acceptedOffers,
        total: totalOffers,
      },
      interviewNoShowRate: {
        value: completedInterviews === 0 ? 0 : Math.round((noShows / completedInterviews) * 100),
        noShows,
        total: completedInterviews,
      },
      topSource: {
        name: topSourceEntry?.[0] ?? 'No data',
        conversionRate: topSourceEntry && topSourceEntry[1].total > 0
          ? Math.round((topSourceEntry[1].joined / topSourceEntry[1].total) * 100)
          : 0,
      },
      totalJoined: {
        count: joinedCases.length,
        branches: new Set(joinedCases.map((item) => item.application.vacancy.branchId)).size,
      },
    };
  }

  async getFunnel(organizationId: string, user?: AuthUser, query: ReportOverviewQueryDto = {}): Promise<FunnelStage[]> {
    const visibility = user && this.accessControl
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    // Meeting notes 2026-11-25 (item 5): branch filter across the funnel.
    const grouped = await this.prisma.application.groupBy({
      by: ['stage'],
      where: this.branchScopedVisibility(query, visibility),
      _count: { _all: true },
    });
    const counts = new Map(grouped.map((item) => [item.stage, item._count._all]));
    const applied = counts.get('Applied') ?? 0;
    const stages = ['Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire', 'Joined'];
    return stages.map((name) => ({
      name,
      count: counts.get(name) ?? 0,
      percent: applied === 0 ? 0 : Math.round(((counts.get(name) ?? 0) / applied) * 100),
    }));
  }

  async getHiringByDepartment(organizationId: string, user?: AuthUser, query: ReportOverviewQueryDto = {}): Promise<DepartmentHiring[]> {
    const range = this.resolveRange(query);
    const [applicationVisibility, vacancyVisibility] = user && this.accessControl
      ? await Promise.all([
          this.accessControl.getApplicationVisibilityWhere(user),
          this.accessControl.getVacancyVisibilityWhere(user),
        ])
      : [{ organizationId }, { organizationId }];
    const period = { gte: range.from, lt: range.to };
    const activityWhere: Prisma.ApplicationWhereInput = {
      AND: [applicationVisibility, { organizationId }],
      OR: [
        { createdAt: period },
        { hiringCase: { status: 'Joined', actualJoiningDate: period } },
      ],
    };
    const vacancies = await this.prisma.vacancy.findMany({
      where: {
        ...this.reportVacancyWhere(organizationId, query, vacancyVisibility),
        OR: [{ status: { in: ['Open', 'Partially Filled'] } }, { applications: { some: activityWhere } }],
      },
      select: {
        id: true,
        vacancyCode: true,
        department: true,
        status: true,
        approvedHeadcount: true,
        joinedHeadcount: true,
        branch: { select: { name: true } },
        position: { select: { title: true } },
        vacancyRequest: { select: { departmentId: true, department: { select: { name: true } } } },
        applications: {
          where: activityWhere,
          select: { createdAt: true, hiringCase: { select: { status: true, actualJoiningDate: true } } },
        },
      },
    });
    const grouped = new Map<string, DepartmentHiring>();
    const knownDepartments = new Map(vacancies.flatMap(({ vacancyRequest }) => {
      const name = vacancyRequest.department?.name.trim();
      return name && vacancyRequest.departmentId ? [[name.toLowerCase(), { id: vacancyRequest.departmentId, name }] as const] : [];
    }));
    const inRange = (date: Date) => date >= range.from && date < range.to;
    for (const vacancy of vacancies) {
      const legacyName = vacancy.department?.trim() || '';
      const canonical = knownDepartments.get(legacyName.toLowerCase());
      const department = vacancy.vacancyRequest.department?.name.trim() || canonical?.name || legacyName || 'Unassigned department';
      const departmentId = vacancy.vacancyRequest.departmentId ?? canonical?.id ?? null;
      const key = departmentId ?? (legacyName ? `department:${legacyName.toLowerCase()}` : 'unassigned');
      const isOpen = vacancy.status === 'Open' || vacancy.status === 'Partially Filled';
      const applications = vacancy.applications.filter((item) => inRange(item.createdAt)).length;
      const joined = vacancy.applications.filter(({ hiringCase }) => hiringCase?.status === 'Joined'
        && hiringCase.actualJoiningDate && inRange(hiringCase.actualJoiningDate)).length;
      if (!isOpen && applications === 0 && joined === 0) continue;
      const remainingSeats = isOpen ? Math.max(0, vacancy.approvedHeadcount - vacancy.joinedHeadcount) : 0;
      const row = grouped.get(key) ?? { key, department, departmentId, target: 0, joined: 0, openJobs: 0, remainingSeats: 0, applications: 0, jobs: [] };
      row.target += vacancy.approvedHeadcount;
      row.joined += joined;
      row.applications += applications;
      row.openJobs += Number(isOpen);
      row.remainingSeats += remainingSeats;
      row.jobs.push({ id: vacancy.id, code: vacancy.vacancyCode, title: vacancy.position.title, site: vacancy.branch.name,
        status: vacancy.status, remainingSeats, applications, joined });
      grouped.set(key, row);
    }
    for (const row of grouped.values()) {
      row.jobs.sort((a, b) => b.remainingSeats - a.remainingSeats || a.title.localeCompare(b.title) || a.code.localeCompare(b.code));
    }
    return [...grouped.values()].sort((a, b) => b.remainingSeats - a.remainingSeats || b.applications - a.applications || a.department.localeCompare(b.department));
  }

  async getRecruiterWorkload(organizationId: string, user?: AuthUser, query: ReportOverviewQueryDto = {}): Promise<RecruiterWorkload[]> {
    const visibility = user && this.accessControl
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const scoped = this.branchScopedVisibility(query, visibility);
    const users = await this.prisma.user.findMany({
      where: { organizationId, status: 'Active' },
      select: {
        id: true,
        displayName: true,
        _count: { select: { primaryApplications: { where: scoped }, assignments: { where: { isActive: true } } } },
      },
    });
    return users.map((user) => ({
      id: user.id,
      name: user.displayName,
      vacancies: user._count.assignments,
      applications: user._count.primaryApplications,
      overdueTasks: 0,
    }));
  }

  /**
   * Meeting notes 2026-11-25 (item 5): per-entity (per-branch) report — hires,
   * funnel and time-to-fill for every branch in the org. ENTITY = BRANCH, the
   * system's org subunit. A `branchId` query narrows the report to one branch.
   * Time-to-fill follows the KPIs definition (hiring-case creation → actual
   * joining); null when a branch has no hires in range.
   */
  async getByEntity(organizationId: string, query: ReportOverviewQueryDto, user?: AuthUser): Promise<EntityReport[]> {
    const range = this.resolveRange(query);
    const [roleVisibility, vacancyVisibility] = user && this.accessControl
      ? await Promise.all([
          this.accessControl.getApplicationVisibilityWhere(user),
          this.accessControl.getVacancyVisibilityWhere(user),
        ])
      : [{ organizationId }, { organizationId }];
    const visibility: Prisma.ApplicationWhereInput = {
      AND: [roleVisibility, {
        organizationId,
        vacancy: {
          ...(query.departmentId ? { vacancyRequest: { departmentId: query.departmentId } } : {}),
          ...(query.ownerId ? { primaryRecruiterId: query.ownerId } : {}),
        },
      }],
    };
    const applicationWhere = this.applicationWhere(organizationId, range.from, range.to, query, visibility);
    const [branches, applications, joinedCases, vacancies] = await Promise.all([
      this.prisma.branch.findMany({
        where: { organizationId, ...(query.branchId ? { id: query.branchId } : {}) },
        select: { id: true, name: true, code: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.application.findMany({
        where: applicationWhere,
        select: { stage: true, vacancy: { select: { branchId: true } } },
      }),
      this.prisma.hiringCase.findMany({
        where: {
          organizationId,
          status: 'Joined',
          application: this.applicationRelationFilter(query, visibility),
        },
        select: {
          actualJoiningDate: true,
          createdAt: true,
          application: { select: { vacancy: { select: { branchId: true } } } },
        },
      }),
      this.prisma.vacancy.findMany({
        where: this.reportVacancyWhere(organizationId, query, vacancyVisibility),
        select: { branchId: true, status: true, approvedHeadcount: true, joinedHeadcount: true },
      }),
    ]);

    const stages = [...PROGRESSION_STAGES];
    const rows = new Map<string, EntityReport>();
    for (const branch of branches) {
      rows.set(branch.id, {
        entityId: branch.id,
        entityName: branch.name,
        entityCode: branch.code ?? null,
        applications: 0,
        hires: 0,
        funnel: stages.map((name) => ({ name, count: 0, percent: 0 })),
        timeToFillDays: null,
        openVacancies: 0,
        approvedHeadcount: 0,
        joinedHeadcount: 0,
      });
    }
    const fillDays = new Map<string, number[]>();
    for (const application of applications) {
      const row = rows.get(application.vacancy.branchId);
      if (!row) continue;
      row.applications += 1;
      const stage = row.funnel.find((s) => s.name === application.stage);
      if (stage) stage.count += 1;
    }
    for (const joinedCase of joinedCases) {
      const branchId = joinedCase.application.vacancy.branchId;
      const row = rows.get(branchId);
      if (!row) continue;
      const hireDate = joinedCase.actualJoiningDate ?? joinedCase.createdAt;
      if (hireDate < range.from || hireDate >= range.to) continue;
      row.hires += 1;
      const end = joinedCase.actualJoiningDate ?? joinedCase.createdAt;
      const days = Math.max(0, Math.round((end.getTime() - joinedCase.createdAt.getTime()) / DAY_MS));
      const list = fillDays.get(branchId) ?? [];
      list.push(days);
      fillDays.set(branchId, list);
    }
    for (const vacancy of vacancies) {
      const row = rows.get(vacancy.branchId);
      if (!row) continue;
      if (['Open', 'Partially Filled'].includes(vacancy.status)) row.openVacancies += 1;
      row.approvedHeadcount += vacancy.approvedHeadcount;
      row.joinedHeadcount += vacancy.joinedHeadcount;
    }
    for (const row of rows.values()) {
      const applied = row.funnel.find((s) => s.name === 'Applied')?.count ?? 0;
      for (const stage of row.funnel) {
        stage.percent = applied === 0 ? 0 : Math.round((stage.count / applied) * 100);
      }
      const days = fillDays.get(row.entityId) ?? [];
      row.timeToFillDays = days.length === 0 ? null : Math.max(0, Math.round(days.reduce((a, b) => a + b, 0) / days.length));
    }
    return [...rows.values()];
  }

  private reportVacancyWhere(organizationId: string, query: ReportOverviewQueryDto, visibility: Prisma.VacancyWhereInput): Prisma.VacancyWhereInput {
    const owner = query.ownerId ?? query.recruiterId;
    return {
      organizationId,
      AND: [visibility],
      ...(query.vacancyId ? { id: query.vacancyId } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.positionId ? { positionId: query.positionId } : {}),
      ...(query.departmentId ? { vacancyRequest: { departmentId: query.departmentId } } : {}),
      ...(owner ? { primaryRecruiterId: owner } : {}),
    };
  }

  /** Meeting notes 2026-11-25 (item 5): a branchId filter never replaces the access scope. */
  private branchScopedVisibility(query: ReportOverviewQueryDto, visibility: Prisma.ApplicationWhereInput): Prisma.ApplicationWhereInput {
    return query.branchId ? { AND: [visibility, { vacancy: { branchId: query.branchId } }] } : visibility;
  }

  /**
   * Ticket 07: Vacancy Tracker report.
   * - Enforces role/team visibility scope alongside identical filters (from/to/branch/department/owner).
   * - Separates open requests count from requested/filled/remaining seats.
   * - Omits any replaced-employee column (Ticket 03).
   * - Vacant Days starts from vacancy activation (`activatedAt`), returning null when not yet activated.
   */
  async getVacancyTracker(organizationId: string, query: ReportOverviewQueryDto, user?: AuthUser) {
    const range = this.resolveRange(query);
    const ownerFilter = query.ownerId ?? query.recruiterId;
    const isAdmin = !user || (user.roleCodes ?? []).includes('ADMINISTRATOR');

    let allowedOwnerIds: string[] | null = null;
    if (!isAdmin && user) {
      const isManager = (user.roleCodes ?? []).some((code) => ['HIRING_MANAGER', 'TALENT_MANAGER', 'HR_MANAGER'].includes(code));
      if (isManager && typeof this.prisma.user?.findMany === 'function') {
        const directAndOrg = await this.prisma.user.findMany({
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

    const where: Prisma.VacancyRequestWhereInput = {
      organizationId,
      createdAt: { gte: range.from, lt: range.to },
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.positionId ? { positionId: query.positionId } : {}),
      ...(query.vacancyId ? { vacancy: { id: query.vacancyId } } : {}),
      ...(ownerFilter ? {
        OR: [
          { requesterId: ownerFilter },
          { assignedEmployeeId: ownerFilter },
          { vacancy: { primaryRecruiterId: ownerFilter } },
        ],
      } : {}),
      ...(allowedOwnerIds ? {
        AND: [{
          OR: [
            { requesterId: { in: allowedOwnerIds } },
            { assignedEmployeeId: { in: allowedOwnerIds } },
            { vacancy: { primaryRecruiterId: { in: allowedOwnerIds } } },
          ],
        }],
      } : {}),
    };

    const requests = await this.prisma.vacancyRequest.findMany({
      where,
      include: {
        branch: { select: { id: true, name: true } },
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
            primaryRecruiter: { select: { id: true, displayName: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const now = new Date();
    const CLOSED_REQUEST_STATUSES = new Set(['Rejected', 'Cancelled', 'Closed', 'Filled']);
    const CLOSED_VACANCY_STATUSES = new Set(['Filled', 'Closed', 'Cancelled']);

    const rows = requests.map((req) => {
      const vac = req.vacancy;
      const requestedSeats = vac?.approvedHeadcount ?? req.requestedHeadcount ?? 1;
      const filledSeats = vac?.joinedHeadcount ?? 0;
      const remainingSeats = Math.max(0, requestedSeats - filledSeats);
      const effectiveStatus = vac?.status ?? req.status;
      const isOpen = !CLOSED_REQUEST_STATUSES.has(req.status) && (!vac || !CLOSED_VACANCY_STATUSES.has(vac.status));
      const activatedAt = vac?.openedAt ?? req.activatedAt ?? null;
      const endRef = vac && CLOSED_VACANCY_STATUSES.has(vac.status) ? vac.updatedAt : now;
      const vacantDays = activatedAt
        ? Math.max(0, Math.floor((endRef.getTime() - activatedAt.getTime()) / DAY_MS))
        : null;
      const approvedAt = req.approvals?.[0]?.decidedAt ?? null;

      return {
        requestId: req.id,
        requestCode: req.requestCode,
        vacancyId: vac?.id ?? null,
        vacancyCode: vac?.vacancyCode ?? null,
        positionTitle: req.position?.title ?? 'Untitled position',
        branchId: req.branchId,
        branchName: req.branch?.name ?? '',
        departmentId: req.departmentId,
        departmentName: req.department?.name ?? '',
        openingType: req.openingType,
        ownerName: vac?.primaryRecruiter?.displayName ?? req.assignedEmployee?.displayName ?? req.requester?.displayName ?? 'Unassigned',
        status: effectiveStatus,
        isOpen,
        approvedAt: approvedAt ? approvedAt.toISOString() : null,
        activatedAt: activatedAt ? activatedAt.toISOString() : null,
        requestedSeats,
        filledSeats,
        remainingSeats,
        vacantDays,
      };
    });

    const openRequestsCount = rows.filter((r) => r.isOpen).length;
    const totalRequestedSeats = rows.reduce((sum, r) => sum + r.requestedSeats, 0);
    const totalFilledSeats = rows.reduce((sum, r) => sum + r.filledSeats, 0);
    const totalRemainingSeats = rows.reduce((sum, r) => sum + r.remainingSeats, 0);

    return {
      range: { from: range.from.toISOString(), to: range.to.toISOString() },
      summary: {
        totalRequestsCount: rows.length,
        openRequestsCount,
        totalRequestedSeats,
        totalFilledSeats,
        totalRemainingSeats,
      },
      rows,
    };
  }

  async exportVacancyTrackerExcel(organizationId: string, query: ReportOverviewQueryDto, user?: AuthUser): Promise<Buffer> {
    try {
      const tracker = await this.getVacancyTracker(organizationId, query, user);
      return buildVacancyTrackerExcelBuffer(tracker);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw exportFailed('Could not export Vacancy Tracker report.');
    }
  }

  /**
   * Ticket 07: Candidate Activity report.
   * - Unit = application; each application is counted AT MOST ONCE per stage reached in [from, to).
   * - Rescheduled interviews and resent offers never double-count the same application.
   * - Same filters and role visibility scope apply to totals, source breakdown, drill-down rows, and Excel export.
   */
  async getCandidateActivity(organizationId: string, query: ReportOverviewQueryDto, user?: AuthUser) {
    const range = this.resolveRange(query);
    const visibility = user && this.accessControl
      ? await this.accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };

    const effectiveRecruiterId = query.ownerId ?? query.recruiterId;
    const effectiveQuery: ReportOverviewQueryDto = {
      ...query,
      ...(effectiveRecruiterId ? { recruiterId: effectiveRecruiterId } : {}),
    };

    const relationFilters: Prisma.ApplicationWhereInput[] = [this.applicationRelationFilter(effectiveQuery, visibility)];
    if (query.departmentId) {
      relationFilters.push({ vacancy: { vacancyRequest: { departmentId: query.departmentId } } });
    }

    const applications = await this.prisma.application.findMany({
      where: {
        AND: [{ organizationId }, ...relationFilters],
      },
      include: {
        candidate: { select: { firstName: true, lastName: true } },
        primaryRecruiter: { select: { displayName: true } },
        vacancy: {
          include: {
            position: { select: { title: true } },
            branch: { select: { id: true, name: true } },
            vacancyRequest: { select: { department: { select: { name: true } } } },
          },
        },
        statusHistory: { select: { toStage: true, createdAt: true } },
        screeningLogs: { select: { screenedAt: true } },
        interviews: {
          where: { status: { not: 'Cancelled' } },
          select: { interviewType: true, stageContext: true, scheduledStart: true, createdAt: true },
        },
        offers: {
          select: {
            status: true,
            updatedAt: true,
            versions: { select: { sentAt: true, sendDates: true } },
          },
        },
        hiringCase: { select: { status: true, actualJoiningDate: true } },
      },
      orderBy: { appliedAt: 'desc' },
    });

    const inRange = (d?: Date | string | null): boolean => {
      if (!d) return false;
      const dt = d instanceof Date ? d : new Date(d);
      if (Number.isNaN(dt.getTime())) return false;
      return dt >= range.from && dt < range.to;
    };

    const rows = [];
    const bySourceMap = new Map<string, { source: string; applied: number; screening: number; interviews: number; offerSent: number; joined: number }>();
    const declineReasonsMap = new Map<string, number>();

    for (const app of applications) {
      const applied = inRange(app.appliedAt ?? app.createdAt);
      const screening = (app.screeningLogs ?? []).some((s) => inRange(s.screenedAt))
        || (app.statusHistory ?? []).some((h) => h.toStage === 'Screening' && inRange(h.createdAt));

      const hrInterview = (app.interviews ?? []).some(
        (iv) => (iv.interviewType === 'HR' || iv.interviewType === 'Behavioral' || iv.interviewType === 'Screening')
          && iv.stageContext !== 'Pre-Hire'
          && (inRange(iv.scheduledStart) || inRange(iv.createdAt)),
      );
      const technicalInterview = (app.interviews ?? []).some(
        (iv) => (iv.interviewType === 'Technical' || iv.interviewType === 'Managerial')
          && iv.stageContext !== 'Pre-Hire'
          && (inRange(iv.scheduledStart) || inRange(iv.createdAt)),
      );
      const assessmentInterview = (app.interviews ?? []).some(
        (iv) => (iv.stageContext === 'Pre-Hire' || iv.interviewType === 'Assessment')
          && (inRange(iv.scheduledStart) || inRange(iv.createdAt)),
      );
      const anyInterview = hrInterview || technicalInterview || assessmentInterview
        || (app.statusHistory ?? []).some((h) => h.toStage === 'Interview' && inRange(h.createdAt));

      const offerSent = (app.offers ?? []).some((o) => (o.versions ?? []).some((v) => inRange(v.sentAt) || v.sendDates?.some(inRange)));

      const declinedOffer = (app.offers ?? []).find((o) => o.status === 'Declined' && inRange(o.updatedAt));
      const offerDeclined = Boolean(declinedOffer);
      const declineReason = offerDeclined ? (app.rejectionReason?.trim() || 'Declined offer') : null;

      const joined = Boolean(
        (app.hiringCase?.status === 'Joined' && inRange(app.hiringCase.actualJoiningDate))
        || (app.statusHistory ?? []).some((h) => h.toStage === 'Joined' && inRange(h.createdAt)),
      );

      if (!applied && !screening && !anyInterview && !offerSent && !offerDeclined && !joined) {
        continue;
      }

      const source = normalizeReportSource(app.source);
      const bucket = bySourceMap.get(source) ?? { source, applied: 0, screening: 0, interviews: 0, offerSent: 0, joined: 0 };
      if (applied) bucket.applied += 1;
      if (screening) bucket.screening += 1;
      if (anyInterview) bucket.interviews += 1;
      if (offerSent) bucket.offerSent += 1;
      if (joined) bucket.joined += 1;
      bySourceMap.set(source, bucket);

      if (offerDeclined && declineReason) {
        declineReasonsMap.set(declineReason, (declineReasonsMap.get(declineReason) ?? 0) + 1);
      }

      rows.push({
        applicationId: app.id,
        applicationCode: app.applicationCode,
        candidateName: `${app.candidate.firstName} ${app.candidate.lastName}`.trim(),
        positionTitle: app.vacancy.position?.title ?? '',
        branchName: app.vacancy.branch?.name ?? '',
        departmentName: app.vacancy.vacancyRequest?.department?.name ?? app.vacancy.department ?? '',
        source,
        ownerName: app.primaryRecruiter?.displayName ?? 'Unassigned',
        currentStage: app.stage,
        appliedAt: (app.appliedAt ?? app.createdAt).toISOString(),
        applied,
        reachedScreening: screening,
        reachedHrInterview: hrInterview,
        reachedTechnicalInterview: technicalInterview,
        reachedAssessmentInterview: assessmentInterview,
        offerSent,
        offerDeclined,
        declineReason,
        joined,
        joinedAt: app.hiringCase?.actualJoiningDate ? app.hiringCase.actualJoiningDate.toISOString() : null,
      });
    }

    const totals = {
      applications: rows.length,
      applied: rows.filter((r) => r.applied).length,
      screening: rows.filter((r) => r.reachedScreening).length,
      hrInterview: rows.filter((r) => r.reachedHrInterview).length,
      technicalInterview: rows.filter((r) => r.reachedTechnicalInterview).length,
      assessmentInterview: rows.filter((r) => r.reachedAssessmentInterview).length,
      offerSent: rows.filter((r) => r.offerSent).length,
      offerDeclined: rows.filter((r) => r.offerDeclined).length,
      joined: rows.filter((r) => r.joined).length,
    };

    const bySource = [...bySourceMap.values()].sort((a, b) => b.applied - a.applied || a.source.localeCompare(b.source));
    const declineReasons = [...declineReasonsMap.entries()]
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

    return {
      range: { from: range.from.toISOString(), to: range.to.toISOString() },
      totals,
      bySource,
      declineReasons,
      rows,
    };
  }

  async exportCandidateActivityExcel(organizationId: string, query: ReportOverviewQueryDto, user?: AuthUser): Promise<Buffer> {
    try {
      const activity = await this.getCandidateActivity(organizationId, query, user);
      return buildCandidateActivityExcelBuffer(activity);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw exportFailed('Could not export Candidate Activity report.');
    }
  }

  async getMonthlyManagerReport(organizationId: string, query: MonthlyManagerReportQueryDto, user?: AuthUser) {
    const range = this.resolveRange(query);
    return buildMonthlyManagerReport(
      {
        prisma: this.prisma,
        accessControl: this.accessControl,
        applicationRelationFilter: (q, v) => this.applicationRelationFilter(q, v),
      },
      organizationId,
      query,
      range,
      user,
    );
  }

  async exportMonthlyManagerExcel(organizationId: string, query: MonthlyManagerReportQueryDto, user?: AuthUser): Promise<Buffer> {
    try {
      const report = await this.getMonthlyManagerReport(organizationId, query, user);
      return buildMonthlyManagerExcelBuffer(report, query);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw exportFailed('Could not export Monthly Manager report.');
    }
  }
}
