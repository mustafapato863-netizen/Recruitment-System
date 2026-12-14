import { HttpException } from '@nestjs/common';
import * as XLSX from 'xlsx';
import { hiringPriority } from '@recruitflow/contracts';
import type {
  ApplicationStage,
  AuthUser,
  JdCriteriaDefinition,
  JobWorkQueueItem,
  PaginatedResult,
  RedactedVacancy,
  Vacancy,
} from '@recruitflow/contracts';
import type { Prisma } from '@recruitflow/database';
import type { PrismaService } from '../database/prisma.service';
import type { AccessControlService } from '../access-control/access-control.service';
import { exportFailed } from '../common/errors/api-error';
import { ownedVacancyWhere } from './job-ownership';
import { requisitionDepartmentSelect, vacancyDepartmentNames } from './vacancy-core.repository';
import type { ReviewedJobRequirementsDto, VacancyWorkQueueQueryDto } from './vacancy-core.dto';

export interface VacancyAccessContext {
  scopeWhere: Prisma.VacancyWhereInput;
  isFull: (id: string) => boolean;
}

export const ACTIVE_REQUEST_EDIT_FIELDS = new Set<string>([
  'positionId', 'departmentId', 'sharedDepartmentIds', 'criticality', 'targetStartDate',
  'qualifications', 'justification', 'nationalityPreference',
]);

/** B2: jobs in these states are deactivated (hidden from default lists). */
export const INACTIVE_JOB_STATUSES: string[] = ['Closed', 'Cancelled'];

export function createPipelineCounts(): Record<ApplicationStage, number> {
  return {
    Applied: 0,
    Screening: 0,
    Interview: 0,
    Offer: 0,
    'Pre-Hire': 0,
    Joined: 0,
    Rejected: 0,
    Withdrawn: 0,
  };
}

/** B1 redaction: other owners' jobs expose only title, site and seats. */
export function redactVacancy(vacancy: {
  id: string;
  title?: string | null;
  position?: { title: string } | null;
  branch?: { id: string; name: string } | null;
  approvedHeadcount: number;
  joinedHeadcount: number;
}): RedactedVacancy {
  return {
    id: vacancy.id,
    redacted: true,
    title: vacancy.title ?? vacancy.position?.title ?? null,
    site: vacancy.branch ? { id: vacancy.branch.id, name: vacancy.branch.name } : null,
    seats: { filled: vacancy.joinedHeadcount, target: vacancy.approvedHeadcount },
  };
}

/** B2-16: primary recruiter of a requisition: the job's active PRIMARY assignee once activated, else the assigned employee. */
export function primaryRecruiterOf(r: {
  assignedEmployee: { id: string; displayName: string } | null;
  vacancy: { assignments: Array<{ user: { id: string; displayName: string } }> } | null;
}): { id: string; name: string } | null {
  const owner = r.vacancy?.assignments[0]?.user ?? r.assignedEmployee;
  return owner ? { id: owner.id, name: owner.displayName } : null;
}

export function reviewedJobCriteria(
  input: ReviewedJobRequirementsDto,
  current?: JdCriteriaDefinition,
): JdCriteriaDefinition {
  const unique = (values: string[]) => [...new Map(values.map((name) => name.trim()).filter(Boolean)
    .map((name) => [name.toLowerCase(), name])).values()];
  const skills = unique(input.requiredSkills);
  const requiredNames = new Set(skills.map((name) => name.toLowerCase()));
  const minExperienceYears = input.minExperienceYears ?? null;

  return {
    ...current,
    version: (current?.version ?? 0) + 1,
    isLocked: false,
    lockedAt: null,
    lockedById: null,
    lockedByName: null,
    reviewedOnRequisition: true,
    minExperienceYears,
    languages: unique(input.languages).map((language) => current?.languages?.find((item) => item.language.toLowerCase() === language.toLowerCase()) ?? { language }),
    requiredCertifications: unique(input.requiredCertifications),
    mustHaveSkills: skills.map((name, index) => current?.mustHaveSkills?.find((item) => item.name.toLowerCase() === name.toLowerCase()) ?? { id: `required-${index}-${name}`, name }),
    niceToHaveSkills: (current?.niceToHaveSkills ?? []).filter((item) => !requiredNames.has(item.name.toLowerCase())),
    knockoutRules: [
      ...(current?.knockoutRules ?? []).filter((rule) => rule.field !== 'experienceYears'),
      ...(minExperienceYears ? [{ id: 'ko-exp', field: 'experienceYears' as const, operator: 'GTE' as const, value: minExperienceYears }] : []),
    ],
    weights: current?.weights ?? { skills: 50, experience: 30, education: 10, languages: 10 },
  };
}

export async function exportVacanciesWorkbook(
  prisma: PrismaService,
  accessControl: AccessControlService | undefined,
  access: VacancyAccessContext,
  organizationId: string,
  user?: AuthUser,
): Promise<Buffer> {
  try {
    const visibility = access.scopeWhere;
    const applicationVisibility = user && accessControl
      ? await accessControl.getApplicationVisibilityWhere(user)
      : { organizationId };
    const vacancies = await prisma.vacancy.findMany({
      where: visibility,
      orderBy: { createdAt: 'desc' },
      include: {
        position: { select: { title: true, code: true } },
        branch: { select: { name: true, code: true } },
        assignments: {
          where: { isActive: true },
          include: { user: { select: { displayName: true } } },
        },
        applications: { where: applicationVisibility, select: { id: true } },
        vacancyRequest: { select: { openingType: true, employmentType: true } },
      },
    });

    const headers = [
      'Vacancy Code',
      'Position Title',
      'Position Code',
      'Branch Name',
      'Branch Code',
      'Status',
      'Opening Type',
      'Employment Type',
      'Nationality Preference',
      'Approved Headcount',
      'Joined Headcount',
      'Remaining Headcount',
      'Applications Count',
      'Primary Recruiter',
      'Target Start Date (UTC)',
      'Created At (UTC)',
    ];

    const rows = vacancies.map((v) => {
      if (!access.isFull(v.id)) {
        return [
          '', v.position.title, '', v.branch.name, '', '', '', '', '', v.approvedHeadcount, v.joinedHeadcount,
          '', '', '', '', '',
        ];
      }
      const applicationCount = Array.isArray(v.applications)
        ? v.applications.length
        : (v as unknown as { _count?: { applications?: number } })._count?.applications ?? 0;
      return [
        v.vacancyCode,
        v.position.title,
        v.position.code,
        v.branch.name,
        v.branch.code,
        v.status,
        v.vacancyRequest?.openingType ?? '',
        v.vacancyRequest?.employmentType ?? '',
        (v.nationalityPreference ?? []).join(', '),
        v.approvedHeadcount,
        v.joinedHeadcount,
        Math.max(0, v.approvedHeadcount - v.joinedHeadcount),
        applicationCount,
        v.assignments[0]?.user.displayName ?? 'Unassigned',
        v.targetStartDate ? v.targetStartDate.toISOString().slice(0, 10) : '',
        v.createdAt.toISOString(),
      ];
    });

    const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'Vacancies');
    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  } catch (error) {
    if (error instanceof HttpException) throw error;
    throw exportFailed('Unable to export vacancies workbook.');
  }
}

export async function queryVacancyWorkQueue(
  prisma: PrismaService,
  access: VacancyAccessContext,
  query: VacancyWorkQueueQueryDto,
  user?: AuthUser,
): Promise<PaginatedResult<JobWorkQueueItem | RedactedVacancy>> {
  const page = Number(query.page) > 0 ? Number(query.page) : 1;
  const pageSize = Number(query.pageSize) > 0 ? Number(query.pageSize) : 20;
  // AND-composed so the search OR can never widen the scope predicate.
  const filters: Prisma.VacancyWhereInput[] = [access.scopeWhere];
  // B2: default lists hide deactivated (Closed/legacy Cancelled) jobs.
  filters.push(query.status ? { status: query.status } : { status: { notIn: INACTIVE_JOB_STATUSES } });
  if (query.search?.trim()) {
    const term = query.search.trim();
    filters.push({
      OR: [
        { vacancyCode: { contains: term, mode: 'insensitive' } },
        { position: { title: { contains: term, mode: 'insensitive' } } },
        { branch: { name: { contains: term, mode: 'insensitive' } } },
      ],
    });
  }
  if (query.mine === 'true' || query.mine === true) {
    filters.push(user?.userId ? ownedVacancyWhere(user.userId) : { primaryRecruiterId: '00000000-0000-0000-0000-000000000000' });
  }
  const where: Prisma.VacancyWhereInput = { AND: filters };

  const [total, vacancies] = await Promise.all([
    prisma.vacancy.count({ where }),
    prisma.vacancy.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: {
        position: { select: { title: true } },
        branch: { select: { id: true, name: true, code: true } },
        primaryRecruiter: { select: { id: true, displayName: true } },
        assignments: {
          where: { isActive: true },
          orderBy: { assignedAt: 'asc' },
          include: { user: { select: { id: true, displayName: true } } },
        },
        applications: { select: { stage: true, updatedAt: true } },
        vacancyRequest: { select: { targetFillDate: true, criticality: true, ...requisitionDepartmentSelect } },
        statusHistory: {
          where: { toStatus: 'On Hold', OR: [{ fromStatus: null }, { fromStatus: { not: 'On Hold' } }] },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { createdAt: true },
        },
      },
    }),
  ]);

  const data: Array<JobWorkQueueItem | RedactedVacancy> = vacancies.map((vacancy) => {
    if (!access.isFull(vacancy.id)) {
      return redactVacancy({
        id: vacancy.id,
        title: vacancy.position.title,
        branch: vacancy.branch,
        approvedHeadcount: vacancy.approvedHeadcount,
        joinedHeadcount: vacancy.joinedHeadcount,
      });
    }
    const pipelineCounts = createPipelineCounts();
    for (const application of vacancy.applications) {
      const stage = application.stage as ApplicationStage;
      if (stage in pipelineCounts) pipelineCounts[stage] += 1;
    }
    const primaryAssignment = vacancy.assignments.find((assignment) => assignment.assignmentKind === 'PRIMARY');
    const owner = vacancy.primaryRecruiter ?? primaryAssignment?.user ?? null;
    const remaining = Math.max(0, vacancy.approvedHeadcount - vacancy.joinedHeadcount);
    const newApplicants = pipelineCounts.Applied;
    const isTargetPast = Boolean(
      vacancy.targetStartDate && vacancy.targetStartDate.getTime() < Date.now() && remaining > 0,
    );
    const health = !owner
      ? { state: 'attention' as const, reason: 'No active job owner' }
      : isTargetPast
        ? {
            state: 'attention' as const,
            reason: 'Target start date has passed',
            ...(vacancy.targetStartDate ? { dueAt: vacancy.targetStartDate.toISOString() } : {}),
          }
        : null;
    const nextAction = newApplicants > 0
      ? { code: 'review-applicants', label: 'Review applicants', enabled: true, targetStage: 'Screening' as const, requiresReason: false }
      : { code: 'open-job', label: 'View job', enabled: true, requiresReason: false };
    const latestApplication = vacancy.applications.reduce<Date | null>(
      (latest, app) => !latest || app.updatedAt > latest ? app.updatedAt : latest,
      null,
    );
    const lastActivityAt = latestApplication && latestApplication > vacancy.updatedAt
      ? latestApplication
      : vacancy.updatedAt;

    return {
      id: vacancy.id,
      code: vacancy.vacancyCode,
      title: vacancy.position.title,
      branch: vacancy.branch,
      status: vacancy.status as Vacancy['status'],
      owner,
      headcount: { approved: vacancy.approvedHeadcount, joined: vacancy.joinedHeadcount, remaining },
      pipelineCounts,
      needsActionCount: newApplicants,
      health,
      lastActivity: { at: lastActivityAt.toISOString(), label: latestApplication && latestApplication > vacancy.updatedAt ? 'Applicant activity' : 'Job updated' },
      nextAction,
      dueDate: (vacancy.vacancyRequest?.targetFillDate ?? vacancy.targetStartDate)?.toISOString().slice(0, 10) ?? null,
      department: vacancy.department ?? vacancy.vacancyRequest?.department?.name ?? null,
      departments: vacancyDepartmentNames(vacancy.department, vacancy.vacancyRequest),
      priority: hiringPriority(vacancy.vacancyRequest?.criticality),
      holdUntil: vacancy.holdUntil ? vacancy.holdUntil.toISOString().slice(0, 10) : null,
      heldAt: vacancy.status === 'On Hold'
        ? (vacancy.statusHistory?.[0]?.createdAt.toISOString() ?? vacancy.updatedAt.toISOString())
        : null,
    };
  });

  return { data, total, page, pageSize };
}
