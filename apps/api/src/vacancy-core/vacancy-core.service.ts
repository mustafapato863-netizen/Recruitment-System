import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as XLSX from 'xlsx';
import { hiringPriority } from '@recruitflow/contracts';
import type {
  ApplicationStage,
  CreateVacancyRequestInput,
  JdCriteriaDefinition,
  JobWorkQueueItem,
  PaginatedResult,
  RedactedVacancy,
  Vacancy,
  VacancyRequest,
  VacancyRequestActionResult,
  VacancyDetailView,
} from '@recruitflow/contracts';
import type { Prisma } from '@recruitflow/database';
import { findWorldNationality } from '../../../../packages/validation/src/nationalities';
import { catalogKey, normalizeCatalogText, uniqueCatalogNames } from '../master-data/catalog-normalization';
import { HAS_VACANCY_OWNER } from '../common/schema-features';
import type {
  CreateVacancyRequestDto,
  VacancyRequestActionDto,
  UpdateVacancyRequestDto,
  UpdateVacancyDto,
  ReviewedJobRequirementsDto,
  AssignTeamMemberDto,
  VacancyWorkQueueQueryDto,
} from './vacancy-core.dto';
import {
  VACANCY_CORE_REPOSITORY,
  requisitionDepartmentSelect,
  sharedDepartmentsUpdate,
  vacancyDepartmentNames,
  type VacancyCoreRepository,
} from './vacancy-core.repository';
// Runtime service imports must remain value imports for Nest DI metadata reflection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { PrismaService } from '../database/prisma.service';
import { ownedVacancyWhere } from './job-ownership';
import { NotificationsService } from '../notifications/notifications.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import { exportFailed } from '../common/errors/api-error';
import { AccessControlService } from '../access-control/access-control.service';
import { buildCancellationImpact, capacityReductionImpact, type CancellationImpact } from './commitment-impact';
import {
  ACCEPTING_JOB_STATUSES,
  CLOSED_APPLICATION_STAGES,
  REQUISITION_CANCELLED_REASON,
  assertEligibleAssignee,
  assertGrade,
  assertDepartment,
  assertJobOwnerOrManager,
  requireReason,
  seatStatus,
  writeJobStatus, parseHoldUntil, resolveJobStatusReason,
  type JobStatus,
} from './vacancy-lifecycle';
import { MasterDataService } from '../master-data/master-data.service';
import type { AuthUser } from '@recruitflow/contracts';
import { assertEligibleOwner } from '../common/access/file-access';
import { findActiveReason, OTHER_REASON } from '../master-data/reason-lists';

@Injectable()
export class VacancyCoreService {
  constructor(
    @Inject(VACANCY_CORE_REPOSITORY)
    private readonly repository: VacancyCoreRepository,
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    @Optional() @Inject(AccessControlService) private readonly accessControl?: AccessControlService,
    @Optional() @Inject(MasterDataService) private readonly masterData?: MasterDataService,
  ) {}

  async exportExcel(organizationId: string, user?: AuthUser): Promise<Buffer> {
    try {
      const access = await this.vacancyAccess(organizationId, user);
      const visibility = access.scopeWhere;
      const applicationVisibility = user && this.accessControl
        ? await this.accessControl.getApplicationVisibilityWhere(user)
        : { organizationId };
      const vacancies = await this.prisma.vacancy.findMany({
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
        // Meeting notes 2026-11-25 (items 1–2): opening kind, hiring type, nationality preference.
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
          // B1 redaction: title, site and seats only.
          return [
            '', v.position.title, '', v.branch.name, '', '', '', '', '', v.approvedHeadcount, v.joinedHeadcount,
            '', '', '', '', '',
          ];
        }
        // Older repository mocks expose _count; production includes the scoped
        // application ids so export totals follow the caller's visibility.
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

  private notify(input: {
    organizationId: string;
    recipientUserId: string;
    type: string;
    title: string;
    message: string;
    entityType?: string;
    entityId?: string;
  }): Promise<void> {
    return this.notifications.create(input);
  }

  private async notifyVacancyOpening(
    tx: Prisma.TransactionClient,
    organizationId: string,
    vacancyId: string,
    reopened = false,
    assigneeId?: string,
  ): Promise<void> {
    const job = await tx.vacancy.findFirstOrThrow({
      where: { id: vacancyId, organizationId },
      select: {
        vacancyCode: true,
        position: { select: { title: true } },
        primaryRecruiterId: true,
        assignments: { where: { isActive: true, assignmentKind: 'PRIMARY' }, select: { userId: true } },
        vacancyRequest: { select: { assignedEmployeeId: true } },
      },
    });
    const fallbackOwner = job.primaryRecruiterId ?? job.vacancyRequest.assignedEmployeeId;
    const recipients = assigneeId ? [assigneeId]
      : job.assignments.length ? job.assignments.map((assignment) => assignment.userId)
        : fallbackOwner ? [fallbackOwner] : [];

    for (const recipientUserId of new Set(recipients)) {
      await this.notifications.create({
        organizationId,
        recipientUserId,
        type: reopened ? 'VacancyReopened' : 'VacancyOpened',
        title: reopened ? 'Assigned job reopened' : 'New job assigned to you',
        message: `${job.position.title} (${job.vacancyCode}) is open and accepting candidates.`,
        entityType: 'Vacancy',
        entityId: vacancyId,
      }, tx);
    }
  }

  private async findActiveRoleUserIds(organizationId: string, roleCode: string): Promise<string[]> {
    const users = await this.prisma.user.findMany({
      where: {
        organizationId,
        status: 'Active',
        userRoles: { some: { role: { code: roleCode, status: 'Active' } } },
      },
      select: { id: true },
    });
    return users.map((u) => u.id);
  }

  /**
   * M1: requisitions with display names, scoped server-side for every non-admin (Manager, Recruiter, HR alike):
   * the ones they requested or are assigned to, plus the same for their direct reports (users.managerId).
   * Administrators see all. Called without a user (internal), no scope.
   */
  async listRequests(organizationId: string, user?: AuthUser): Promise<VacancyRequest[]> {
    const all = await this.repository.listRequests(organizationId);
    const scope = user && !user.roleCodes.includes('ADMINISTRATOR')
      ? {
          OR: [
            { requesterId: user.userId },
            { assignedEmployeeId: user.userId },
            { requester: { managerId: user.userId } },
            { assignedEmployee: { managerId: user.userId } },
          ],
        }
      : {};
    const rows = await this.prisma.vacancyRequest.findMany({
      where: { organizationId, ...scope },
      select: {
        id: true,
        position: { select: { title: true } },
        branch: { select: { id: true, name: true } },
        grade: { select: { id: true, name: true } },
        department: { select: { id: true, name: true } },
        requester: { select: { id: true, displayName: true } },
        assignedEmployee: { select: { id: true, displayName: true } },
        vacancy: { select: { status: true, assignments: { where: { isActive: true, assignmentKind: 'PRIMARY' }, take: 1, select: { user: { select: { id: true, displayName: true } } } } } },
      },
    });
    const extra = new Map(rows.map((r) => [r.id, {
      primaryRecruiter: primaryRecruiterOf(r),
      vacancyStatus: (r.vacancy?.status ?? null) as Vacancy['status'] | null,
      title: r.position.title,
      site: { id: r.branch.id, name: r.branch.name },
      grade: r.grade,
      department: r.department,
      requester: { id: r.requester.id, name: r.requester.displayName },
      requesterName: r.requester.displayName,
      owner: r.assignedEmployee ? { id: r.assignedEmployee.id, name: r.assignedEmployee.displayName } : null,
      ownerName: r.assignedEmployee?.displayName ?? null,
    }]));
    return all.filter((r) => extra.has(r.id)).map((r) => ({ ...r, ...extra.get(r.id)! }));
  }

  /** M1: the requester or the requester's direct manager (users.managerId). */
  private async isRequesterOrManager(requesterId: string, actorUserId: string | null): Promise<boolean> {
    if (!actorUserId) return false;
    if (requesterId === actorUserId) return true;
    const requester = await this.prisma.user.findUnique({ where: { id: requesterId }, select: { managerId: true } });
    return requester?.managerId === actorUserId;
  }

  /**
   * M1: PATCH /vacancy-requests/:id/target — after activation the Manager (requester or their manager) may change
   * seats and/or the due date with a reason. Seats never drop below the number already joined (409). Each change
   * is written to the job's history (vacancy_status_histories, status unchanged) and the audit log.
   */
  async updateRequisitionTarget(
    id: string,
    organizationId: string,
    actorUserId: string,
    input: { seats?: number; dueDate?: string; reason?: string },
  ): Promise<VacancyRequestActionResult> {
    const request = await this.requireRequest(id, organizationId);
    const reason = input.reason?.trim();
    if (!reason) throw new BadRequestException({ code: 'REASON_REQUIRED', field: 'reason', message: 'A reason is required to change the target.' });
    if (input.seats === undefined && input.dueDate === undefined) throw new BadRequestException({ code: 'VALIDATION_FAILED', field: 'seats', message: 'Give seats and/or dueDate.' });
    if (!(await this.isRequesterOrManager(request.requesterId, actorUserId))) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only the requesting Manager (or their manager) can change the target.' });
    }
    const vacancy = await this.prisma.vacancy.findFirst({ where: { vacancyRequestId: id, organizationId } });
    if (request.status !== 'Converted to Vacancy' || !vacancy) {
      throw new ConflictException({ code: 'REQUISITION_NOT_ACTIVE', message: `Request ${request.requestCode} is not active yet; edit it instead.` });
    }
    if (input.seats !== undefined && input.seats < vacancy.joinedHeadcount) {
      const openApplications = await this.prisma.application.count({ where: { vacancyId: vacancy.id, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } } });
      const impact = capacityReductionImpact({ current: vacancy.approvedHeadcount, next: input.seats, joined: vacancy.joinedHeadcount, openApplications });
      throw new ConflictException({ code: 'SEATS_BELOW_JOINED', message: impact.message, joined: vacancy.joinedHeadcount, counts: { joined: impact.joined, openApplications: impact.openApplications, requested: impact.next } });
    }
    if (input.dueDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', field: 'dueDate', message: 'dueDate must be YYYY-MM-DD.' });
    }
    const changes: string[] = [];
    const before = { seats: vacancy.approvedHeadcount, dueDate: request.targetFillDate ? String(request.targetFillDate).slice(0, 10) : null };
    if (input.seats !== undefined && input.seats !== before.seats) changes.push(`seats ${before.seats} -> ${input.seats}`);
    if (input.dueDate !== undefined && input.dueDate !== before.dueDate) changes.push(`due date ${before.dueDate ?? 'none'} -> ${input.dueDate}`);
    if (changes.length) {
      await this.prisma.$transaction(async (tx) => {
        if (input.seats !== undefined) {
          await tx.vacancy.update({ where: { id: vacancy.id }, data: { approvedHeadcount: input.seats } });
          await tx.vacancyRequest.update({ where: { id }, data: { requestedHeadcount: input.seats } });
        }
        if (input.dueDate !== undefined) await tx.vacancyRequest.update({ where: { id }, data: { targetFillDate: new Date(`${input.dueDate}T00:00:00Z`) } });
        await tx.vacancyStatusHistory.create({
          data: { vacancyId: vacancy.id, fromStatus: vacancy.status, toStatus: vacancy.status, reason: `Target changed: ${changes.join('; ')}. Reason: ${reason}`, changedById: actorUserId },
        });
        await tx.auditLog.create({
          data: { organizationId, actorUserId, action: 'REQUISITION_TARGET_UPDATE', entityType: 'VacancyRequest', entityId: id, result: 'Success', reason, beforeData: before, afterData: { seats: input.seats ?? before.seats, dueDate: input.dueDate ?? before.dueDate, reason } },
        });
      });
    }
    const saved = await this.requireRequest(id, organizationId);
    const job = await this.repository.getVacancy(organizationId, vacancy.id);
    return { request: saved, ...(job ? { vacancy: job } : {}), idempotent: changes.length === 0 };
  }

  /** Ticket 16: resolve the active, non-self reporting manager for a submitter/requester. */
  private async resolveApprovingManager(
    organizationId: string,
    submitterId: string,
    requesterId: string,
  ): Promise<{ id: string } | null> {
    if (typeof this.prisma.user?.findFirst !== 'function' && typeof this.prisma.user?.findUnique !== 'function') {
      return null;
    }
    const loadManagerId = async (userId: string): Promise<string | null> => {
      if (typeof this.prisma.user?.findFirst === 'function') {
        const row = await this.prisma.user.findFirst({
          where: { id: userId, organizationId },
          select: { managerId: true },
        });
        return row?.managerId ?? null;
      }
      const row = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { managerId: true },
      });
      return row?.managerId ?? null;
    };

    const candidateId =
      (await loadManagerId(submitterId))
      ?? (requesterId !== submitterId ? await loadManagerId(requesterId) : null);
    if (!candidateId || candidateId === submitterId || candidateId === requesterId) {
      return null;
    }
    if (typeof this.prisma.user?.findFirst === 'function') {
      const manager = await this.prisma.user.findFirst({
        where: { id: candidateId, organizationId, status: 'Active' },
        select: { id: true },
      });
      return manager ?? null;
    }
    const manager = await this.prisma.user.findUnique({
      where: { id: candidateId },
      select: { id: true, status: true, organizationId: true },
    });
    if (!manager || manager.status !== 'Active' || manager.organizationId !== organizationId) {
      return null;
    }
    return { id: manager.id };
  }

  /** Ticket 16: check whether `targetUserId` reports (directly or transitively) to `managerId`. */
  private async isInReportingTree(organizationId: string, managerId: string, targetUserId: string | null | undefined): Promise<boolean> {
    if (!targetUserId || targetUserId === managerId) return false;
    if (typeof this.prisma.user?.findFirst !== 'function') return false;
    let current: string | null = targetUserId;
    for (let hop = 0; hop < 4 && current; hop += 1) {
      const row: { managerId: string | null } | null = await this.prisma.user.findFirst({
        where: { id: current, organizationId },
        select: { managerId: true },
      });
      current = row?.managerId ?? null;
      if (current === managerId) return true;
    }
    return false;
  }

  async getRequest(organizationId: string, id: string, user?: AuthUser): Promise<VacancyRequest> {
    const request = await this.repository.getRequest(organizationId, id);
    if (!request) {
      throw new NotFoundException(`Vacancy request ${id} was not found.`);
    }
    if (user && !user.roleCodes.includes('ADMINISTRATOR')) {
      const isDirectParticipant =
        request.requesterId === user.userId ||
        request.submittedById === user.userId ||
        request.assignedEmployeeId === user.userId;
      const pendingStep = [...request.approvals]
        .reverse()
        .find((a) => a.revision === request.approvalRevision && a.status === 'Pending');
      const isPendingApprover = Boolean(
        pendingStep &&
          (pendingStep.assigneeUserId === user.userId ||
            (pendingStep.assigneeUserId === null && user.roleCodes.includes(pendingStep.roleCode))),
      );
      if (!isDirectParticipant && !isPendingApprover) {
        const inRequesterTree = await this.isInReportingTree(organizationId, user.userId, request.requesterId);
        const inAssigneeTree = await this.isInReportingTree(organizationId, user.userId, request.assignedEmployeeId);
        if (!inRequesterTree && !inAssigneeTree) {
          throw new ForbiddenException({
            code: 'FORBIDDEN',
            message: 'You are not authorized to view this vacancy request.',
          });
        }
      }
    }
    // B2-16: the drawer shows the primary recruiter (the job's owner once active, else the assigned employee).
    const people = typeof this.prisma.vacancyRequest?.findFirst === 'function'
      ? await this.prisma.vacancyRequest.findFirst({ where: { id, organizationId }, select: {
          assignedEmployee: { select: { id: true, displayName: true } },
          vacancy: { select: { status: true, assignments: { where: { isActive: true, assignmentKind: 'PRIMARY' }, take: 1, select: { user: { select: { id: true, displayName: true } } } } } },
        } })
      : null;
    return {
      ...request,
      primaryRecruiter: people ? primaryRecruiterOf(people) : null,
      vacancyStatus: (people?.vacancy?.status ?? null) as Vacancy['status'] | null,
    };
  }

  /** B2-2: Approved requisitions are activated by VACANCY_MANAGE holders or the requesting Manager (or his manager). */
  private async holdsPermission(userId: string, organizationId: string, code: string): Promise<boolean> {
    return (await this.prisma.userRole.count({ where: { userId, user: { organizationId, status: 'Active' }, role: { status: 'Active', permissions: { some: { permission: { code } } } } } })) > 0;
  }

  async listVacancies(organizationId: string, user?: AuthUser, options: { mine?: boolean } = {}): Promise<Array<Vacancy | RedactedVacancy>> {
    // B2: deactivated (Closed) jobs drop out of default lists and pickers;
    // they stay readable by id and in history. Legacy Cancelled jobs too.
    let vacancies = (await this.repository.listVacancies(organizationId)).filter((vacancy) => !INACTIVE_JOB_STATUSES.includes(vacancy.status));
    if (options.mine) {
      if (!user) return [];
      // ?mine=true: primary recruiter or an active PRIMARY assignment. Same predicate as My Work.
      const owned = await this.prisma.vacancy.findMany({ where: { organizationId, ...ownedVacancyWhere(user.userId) }, select: { id: true } });
      const ownedIds = new Set(owned.map((o) => o.id));
      vacancies = vacancies.filter((v) => ownedIds.has(v.id));
    }
    if (!user || !this.accessControl || vacancies.length === 0) return vacancies;
    const access = await this.vacancyAccess(organizationId, user);
    const inScope = await this.prisma.vacancy.findMany({
      where: { AND: [access.scopeWhere, { id: { in: vacancies.map((vacancy) => vacancy.id) } }] },
      select: { id: true },
    });
    const ids = new Set(inScope.map((vacancy) => vacancy.id));
    return vacancies
      .filter((vacancy) => ids.has(vacancy.id))
      .map((vacancy) => (access.isFull(vacancy.id) ? vacancy : redactVacancy(vacancy)));
  }

  /**
   * B1 job access for the caller: the scope predicate (which jobs appear at
   * all) and which of them are shown in full. Oversight users see every
   * in-scope job in full; others see full detail only for jobs they own,
   * support, requested, or whose owner reports to them.
   */
  private async vacancyAccess(organizationId: string, user?: AuthUser): Promise<{
    scopeWhere: Prisma.VacancyWhereInput;
    isFull: (vacancyId: string) => boolean;
  }> {
    if (!user || !this.accessControl) {
      return { scopeWhere: { organizationId }, isFull: () => true };
    }
    const [scopeWhere, fullWhere] = await Promise.all([
      this.accessControl.getVacancyScopeWhere(user),
      this.accessControl.getVacancyVisibilityWhere(user),
    ]);
    const full = await this.prisma.vacancy.findMany({ where: fullWhere, select: { id: true } });
    const fullIds = new Set(full.map((vacancy) => vacancy.id));
    return { scopeWhere, isFull: (vacancyId) => fullIds.has(vacancyId) };
  }

  async getWorkQueue(
    organizationId: string,
    query: VacancyWorkQueueQueryDto,
    user?: AuthUser,
  ): Promise<PaginatedResult<JobWorkQueueItem | RedactedVacancy>> {
    const page = Number(query.page) > 0 ? Number(query.page) : 1;
    const pageSize = Number(query.pageSize) > 0 ? Number(query.pageSize) : 20;
    const access = await this.vacancyAccess(organizationId, user);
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
      this.prisma.vacancy.count({ where }),
      this.prisma.vacancy.findMany({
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
          statusHistory: { where: { toStatus: 'On Hold', OR: [{ fromStatus: null }, { fromStatus: { not: 'On Hold' } }] }, orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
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
        // The requisition fill date, else the job's target start (plain YYYY-MM-DD), and department.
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

  async getVacancy(organizationId: string, id: string, user?: AuthUser): Promise<Vacancy> {
    await this.assertVacancyVisible(organizationId, id, user);
    const vacancy = await this.repository.getVacancy(organizationId, id);
    if (!vacancy) {
      throw new NotFoundException(`Vacancy ${id} was not found.`);
    }
    return vacancy;
  }

  getContext(organizationId?: string, requesterUserId?: string) {
    return this.repository.getContext(organizationId, requesterUserId);
  }

  async createRequest(
    organizationId: string,
    actorUserId: string,
    input: CreateVacancyRequestDto,
  ): Promise<VacancyRequest> {
    const openingType = input.openingType ?? 'New position';
    // Ticket 03: replacement requests do not require selecting a replaced employee.
    const replacedEmployeeId = openingType === 'Replacement' ? (input.replacedEmployeeId ?? null) : null;
    if (replacedEmployeeId) await this.assertReplacedEmployee(organizationId, replacedEmployeeId);
    const replacedEmployeeName = openingType === 'Replacement' ? (input.replacedEmployeeName?.trim() || null) : null;
    const nationalityPreference = await this.resolveNationalityPreferences(organizationId, input.nationalityPreference);
    const payload: CreateVacancyRequestInput = {
      organizationId,
      branchId: input.branchId,
      positionId: input.positionId,
      requesterId: actorUserId,
      requestedHeadcount: input.requestedHeadcount,
      employmentType: input.employmentType ?? null,
      openingType,
      replacedEmployeeId,
      replacedEmployeeName,
      nationalityPreference,
      reason: input.reason ? await this.resolveOpeningReason(organizationId, input.reason, input.reasonNote) : null,
      budgetStatus: input.budgetStatus ?? null,
      budgetMin: input.budgetMin ?? null,
      budgetMax: input.budgetMax ?? null,
      budgetCurrency: input.budgetCurrency ?? null,
      budgetPeriod: input.budgetPeriod ?? null,
      criticality: input.criticality ?? 'Normal',
      targetStartDate: input.targetStartDate ?? null,
      targetFillDate: input.targetFillDate ?? null,
      recruitmentTiming: input.recruitmentTiming ?? null,
      plannedOpenDate: input.plannedOpenDate ?? null,
      justification: input.justification ?? null,
      jobSummary: input.jobSummary ?? null,
      description: input.description ?? null,
      responsibilities: input.responsibilities ?? null,
      qualifications: input.qualifications ?? null,
      ...(input.reviewedRequirements ? { jdCriteria: reviewedJobCriteria(input.reviewedRequirements) } : {}),
      benefits: input.benefits ?? null,
      gradeId: input.gradeId ?? null,
      departmentId: input.departmentId ?? null,
      sharedDepartmentIds: await this.resolveSharedDepartments(organizationId, input.departmentId, input.sharedDepartmentIds ?? []),
      assignedEmployeeId: input.assignedEmployeeId ?? null,
    };
    // v2 §7: "due date" is the requisition's targetFillDate; accept either name.
    if (input.dueDate !== undefined) payload.targetFillDate = input.dueDate;

    this.validateRequestPlan(payload, false);
    await this.assertRequisitionRefs(organizationId, payload);
    if (payload.assignedEmployeeId) await this.assertAssigneeInTree(organizationId, actorUserId, payload.assignedEmployeeId);
    return this.repository.createRequest(payload);
  }

  /** Resolve preferred nationalities against MasterDataValue ('nationalities') when catalog is present. */
  private async resolveNationalityPreferences(
    organizationId: string,
    values: string[] | null | undefined,
  ): Promise<string[]> {
    const cleaned = (values ?? []).map((v) => v.trim()).filter(Boolean);
    if (cleaned.length === 0) return [];
    const deduped = Array.from(new Map(cleaned.map((v) => [v.toLowerCase(), v])).values());
    if (typeof this.prisma.masterDataValue?.findMany !== 'function') return deduped;
    const rows = await this.prisma.masterDataValue.findMany({
      where: { organizationId, category: 'nationalities', status: 'Active' },
      select: { name: true },
    });
    if (rows.length === 0) return deduped;
    const byKey = new Map(rows.map((r) => [r.name.trim().toLowerCase(), r.name.trim()]));
    const resolved: string[] = [];
    for (const item of deduped) {
      const direct = byKey.get(item.toLowerCase());
      const world = direct ? null : findWorldNationality(item);
      const canonical =
        direct ??
        (world
          ? (byKey.get(world.value.toLowerCase()) ?? byKey.get(world.country.toLowerCase()) ?? world.value)
          : undefined);
      if (!canonical) {
        throw new BadRequestException({
          code: 'NATIONALITY_NOT_IN_LIST',
          field: 'nationalityPreference',
          message: `"${item}" is not an active nationality in master data.`,
        });
      }
      resolved.push(canonical);
    }
    return resolved;
  }

  /**
   * Meeting notes 2026-11-25 (item 1): resolve the opening reason against the
   * 'opening-reasons' master-data list. "Other" needs a note (stored "Other: <note>",
   * ≤107 chars, fits the column); any other list value is stored by its canonical name.
   */
  private async resolveOpeningReason(organizationId: string, reason: string, note?: string | null): Promise<string> {
    const text = reason.trim();
    const value = await findActiveReason(this.prisma, organizationId, 'opening-reasons', text);
    if (!value) {
      throw new BadRequestException({ code: 'REASON_NOT_IN_LIST', field: 'reason', message: `"${text}" is not an active opening reason. Pick one from the list, or "Other" with a note.` });
    }
    if (value.name.toLowerCase() === OTHER_REASON.toLowerCase()) {
      const free = note?.trim() ?? '';
      if (free.length < 3) throw new BadRequestException({ code: 'REASON_REQUIRED', field: 'reasonNote', message: '"Other" needs a short note.' });
      return `${OTHER_REASON}: ${free}`;
    }
    return value.name;
  }

  /** Meeting notes 2026-11-25 (item 1): the replaced employee must be an active user in the org. */
  private async assertReplacedEmployee(organizationId: string, userId: string): Promise<void> {
    const row = await this.prisma.user.findFirst({ where: { id: userId, organizationId, status: 'Active' }, select: { id: true } });
    if (!row) throw new BadRequestException({ code: 'REPLACED_EMPLOYEE_NOT_FOUND', field: 'replacedEmployeeId', message: 'The employee being replaced must be an active user in this organization.' });
  }

  /**
   * B2R-5: a requisition's employee must be the requesting manager or someone in his reporting tree
   * (up to 4 levels). 400 ASSIGNEE_NOT_IN_TEAM, field assignedEmployeeId. Administrator requesters are exempt.
   */
  private async assertAssigneeInTree(organizationId: string, managerId: string, assigneeId: string): Promise<void> {
    if (assigneeId === managerId) return;
    if ((await this.prisma.userRole.count({ where: { userId: managerId, role: { code: 'ADMINISTRATOR' } } })) > 0) return;
    let current: string | null = assigneeId;
    for (let hop = 0; hop < 4 && current; hop += 1) {
      const row: { managerId: string | null } | null = await this.prisma.user.findFirst({ where: { id: current, organizationId }, select: { managerId: true } });
      current = row?.managerId ?? null;
      if (current === managerId) return;
    }
    throw new BadRequestException({ code: 'ASSIGNEE_NOT_IN_TEAM', field: 'assignedEmployeeId', message: 'Pick someone from your own team (your reports and their reports).' });
  }

  private async resolveSharedDepartments(
    organizationId: string,
    departmentId: string | null | undefined,
    sharedDepartmentIds: string[],
  ): Promise<string[]> {
    const ids = [...new Set(sharedDepartmentIds.map((id) => id.toLowerCase()))]
      .filter((id) => id !== departmentId?.toLowerCase());
    if (!ids.length) return ids;
    const found = await this.prisma.masterDataValue.count({
      where: { id: { in: ids }, organizationId, category: 'departments', status: 'Active' },
    });
    if (found !== ids.length) {
      throw new BadRequestException({ code: 'DEPARTMENT_NOT_FOUND', field: 'sharedDepartmentIds', message: 'Choose active departments from Master data.' });
    }
    return ids;
  }

  /** B3: grade from master data; assigned employee active and non-admin. */
  private async assertRequisitionRefs(
    organizationId: string,
    request: { gradeId?: string | null; departmentId?: string | null; assignedEmployeeId?: string | null },
  ): Promise<void> {
    if (request.gradeId) await assertGrade(this.prisma, organizationId, request.gradeId);
    if (request.departmentId) await assertDepartment(this.prisma, organizationId, request.departmentId);
    if (request.assignedEmployeeId) await assertEligibleAssignee(this.prisma, organizationId, request.assignedEmployeeId);
  }

  private validateRequestPlan(
    request: Partial<Pick<VacancyRequest, 'budgetMin' | 'budgetMax' | 'budgetCurrency' | 'budgetPeriod' | 'budgetStatus' | 'recruitmentTiming' | 'plannedOpenDate' | 'targetFillDate'>>,
    required: boolean,
  ): void {
    // Ticket 01: incomplete drafts may omit salary bounds, but any provided value must be valid.
    if (request.budgetMin != null && request.budgetMin <= 0) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'budgetMin', message: 'Minimum salary must be greater than zero (valid budget range required).' });
    }
    if (request.budgetMax != null && request.budgetMax <= 0) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'budgetMax', message: 'Maximum salary must be greater than zero (valid budget range required).' });
    }
    if (request.budgetMin != null && request.budgetMax != null && request.budgetMax < request.budgetMin) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'budgetMax', message: 'Enter a valid salary budget range where maximum is greater than or equal to minimum.' });
    }
    // Ticket 01: submission requires complete minimum salary, maximum salary, and currency.
    if (required) {
      if (request.budgetMin == null) {
        throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'budgetMin', message: 'Enter a valid salary budget range from minimum to maximum and select a currency before submitting.' });
      }
      if (request.budgetMax == null) {
        throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'budgetMax', message: 'Enter a valid salary budget range from minimum to maximum and select a currency before submitting.' });
      }
      if (!request.budgetCurrency) {
        throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'budgetCurrency', message: 'Select a currency for the salary budget range before submitting.' });
      }
    }
    if (required && !request.targetFillDate) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'targetFillDate', message: 'Choose when recruitment starts and a target fill date before submitting.' });
    }
    if (required && !request.recruitmentTiming) request.recruitmentTiming = 'After Approval';
    if (request.recruitmentTiming === 'Deferred' && !request.plannedOpenDate) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'plannedOpenDate', message: 'A deferred request needs a planned opening date.' });
    }
    if (request.recruitmentTiming !== 'Deferred' && request.plannedOpenDate) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'plannedOpenDate', message: 'A planned opening date is only valid for deferred recruitment.' });
    }
    if (request.plannedOpenDate && request.targetFillDate && request.targetFillDate < request.plannedOpenDate) {
      throw new BadRequestException({ code: 'VALIDATION_ERROR', field: 'targetFillDate', message: 'Target fill date must be on or after the planned opening date.' });
    }
  }

  private async assertRequestOwnerOrManager(
    organizationId: string,
    requesterId: string,
    actor?: Pick<AuthUser, 'userId' | 'roleCodes'> | null,
  ): Promise<void> {
    if (!actor) return;
    if (actor.userId === requesterId || actor.roleCodes.includes('ADMINISTRATOR')) return;
    if (await this.isInReportingTree(organizationId, actor.userId, requesterId)) return;
    throw new ForbiddenException({
      code: 'FORBIDDEN',
      message: 'Only the requester, their reporting manager, or an administrator can edit or submit this requisition.',
    });
  }

  async updateRequest(
    id: string,
    organizationId: string,
    input: UpdateVacancyRequestDto,
    actor?: Pick<AuthUser, 'userId' | 'roleCodes'>,
  ): Promise<VacancyRequest> {
    const request = await this.requireRequest(id, organizationId);
    await this.assertRequestOwnerOrManager(organizationId, request.requesterId, actor);
    if (request.status === 'Converted to Vacancy') {
      return this.updateActiveRequest(request, input, actor?.userId);
    }
    if (request.status !== 'Draft' && request.status !== 'Changes Requested') {
      throw new ConflictException(`Request ${request.requestCode} cannot be updated from ${request.status}.`);
    }

    if (input.branchId !== undefined) request.branchId = input.branchId;
    if (input.positionId !== undefined) request.positionId = input.positionId;
    if (input.requestedHeadcount !== undefined) request.requestedHeadcount = input.requestedHeadcount;
    if (input.employmentType !== undefined) request.employmentType = input.employmentType;
    // Ticket 03: replacement requests no longer require replacedEmployeeId; preserve any historical value unless switching to New position.
    if (input.openingType !== undefined) request.openingType = input.openingType;
    if (input.replacedEmployeeId !== undefined) {
      if (request.openingType === 'Replacement' && input.replacedEmployeeId) await this.assertReplacedEmployee(organizationId, input.replacedEmployeeId);
      request.replacedEmployeeId = request.openingType === 'Replacement' ? input.replacedEmployeeId : null;
    } else if (input.openingType === 'New position') {
      request.replacedEmployeeId = null;
    }
    if (input.replacedEmployeeName !== undefined) {
      request.replacedEmployeeName = request.openingType === 'Replacement' ? (input.replacedEmployeeName?.trim() || null) : null;
    } else if (input.openingType === 'New position') {
      request.replacedEmployeeName = null;
    }
    if (input.nationalityPreference !== undefined) {
      request.nationalityPreference = await this.resolveNationalityPreferences(organizationId, input.nationalityPreference);
    }
    if (input.reason !== undefined) {
      request.reason = input.reason ? await this.resolveOpeningReason(organizationId, input.reason, input.reasonNote) : null;
    }
    if (input.budgetStatus !== undefined) request.budgetStatus = input.budgetStatus;
    if (input.budgetMin !== undefined) request.budgetMin = input.budgetMin;
    if (input.budgetMax !== undefined) request.budgetMax = input.budgetMax;
    if (input.budgetCurrency !== undefined) request.budgetCurrency = input.budgetCurrency;
    if (input.budgetPeriod !== undefined) request.budgetPeriod = input.budgetPeriod;
    if (input.criticality !== undefined) request.criticality = input.criticality;
    if (input.targetStartDate !== undefined) request.targetStartDate = input.targetStartDate;
    if (input.targetFillDate !== undefined) request.targetFillDate = input.targetFillDate;
    if (input.recruitmentTiming !== undefined) request.recruitmentTiming = input.recruitmentTiming;
    if (input.plannedOpenDate !== undefined) request.plannedOpenDate = input.plannedOpenDate;
    if (input.justification !== undefined) request.justification = input.justification;
    if (input.jobSummary !== undefined) request.jobSummary = input.jobSummary;
    if (input.description !== undefined) request.description = input.description;
    if (input.responsibilities !== undefined) request.responsibilities = input.responsibilities;
    if (input.qualifications !== undefined) request.qualifications = input.qualifications;
    if (input.benefits !== undefined) request.benefits = input.benefits;
    if (input.dueDate !== undefined) request.targetFillDate = input.dueDate;
    if (input.gradeId !== undefined) request.gradeId = input.gradeId;
    if (input.departmentId !== undefined) request.departmentId = input.departmentId;
    const sharedDepartmentIds = input.sharedDepartmentIds !== undefined || input.departmentId !== undefined
      ? await this.resolveSharedDepartments(organizationId, request.departmentId, input.sharedDepartmentIds !== undefined
        ? input.sharedDepartmentIds ?? []
        : request.sharedDepartmentIds ?? [])
      : undefined;
    if (sharedDepartmentIds !== undefined) request.sharedDepartmentIds = sharedDepartmentIds;
    if (input.assignedEmployeeId !== undefined) request.assignedEmployeeId = input.assignedEmployeeId;
    this.validateRequestPlan(request, false);
    await this.assertRequisitionRefs(organizationId, request);
    if (input.assignedEmployeeId) await this.assertAssigneeInTree(organizationId, request.requesterId, input.assignedEmployeeId);
    request.updatedAt = new Date().toISOString();

    const reviewedCriteria = input.reviewedRequirements ? reviewedJobCriteria(input.reviewedRequirements, request.jdCriteria) : undefined;
    if (reviewedCriteria) request.jdCriteria = reviewedCriteria;
    return this.repository.saveRequest(request, undefined, reviewedCriteria, sharedDepartmentIds);
  }

  private async updateActiveRequest(
    request: VacancyRequest,
    input: UpdateVacancyRequestDto,
    actorUserId?: string,
  ): Promise<VacancyRequest> {
    const { id, organizationId } = request;
    const fields = Object.keys(input).filter((field) => input[field as keyof UpdateVacancyRequestDto] !== undefined && field !== 'expectedUpdatedAt');
    const lockedField = fields.find((field) => !ACTIVE_REQUEST_EDIT_FIELDS.has(field));
    if (lockedField) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', field: lockedField, message: 'This field cannot be changed from the active requisition editor.' });
    }
    if (!fields.length) return request;

    const version = new Date(request.updatedAt);
    const staleEdit = () => new ConflictException('This requisition changed while you were editing it. Reopen it and try again.');
    if (input.expectedUpdatedAt && new Date(input.expectedUpdatedAt).getTime() !== version.getTime()) throw staleEdit();

    const { positionId, departmentId, criticality, targetStartDate, qualifications, justification, nationalityPreference } = input;
    if (positionId !== undefined) {
      const position = positionId && await this.prisma.position.findFirst({
        where: { id: positionId, organizationId, status: 'Active' },
        select: { id: true },
      });
      if (!position) throw new BadRequestException({ code: 'VALIDATION_FAILED', field: 'positionId', message: 'Choose an active title from Master data.' });
    }
    if (departmentId) await assertDepartment(this.prisma, organizationId, departmentId);
    if (criticality !== undefined && criticality !== 'Normal' && criticality !== 'Critical') {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', field: 'criticality', message: 'Choose Normal or Critical.' });
    }

    const sharedIds = input.sharedDepartmentIds !== undefined || departmentId !== undefined
      ? await this.resolveSharedDepartments(organizationId, departmentId === undefined ? request.departmentId : departmentId,
        input.sharedDepartmentIds === undefined ? request.sharedDepartmentIds ?? [] : input.sharedDepartmentIds ?? [])
      : undefined;
    const sharedJobData = {
      ...(positionId !== undefined ? { positionId } : {}),
      ...(targetStartDate !== undefined ? { targetStartDate: targetStartDate ? new Date(targetStartDate) : null } : {}),
      ...(qualifications !== undefined ? { qualifications: qualifications?.trim() || null } : {}),
      ...(nationalityPreference !== undefined ? { nationalityPreference: await this.resolveNationalityPreferences(organizationId, nationalityPreference) } : {}),
    };
    const updatedAt = new Date(Math.max(Date.now(), version.getTime() + 1));
    await this.prisma.$transaction(async (tx) => {
      const changed = await tx.vacancyRequest.updateMany({
        where: { id, organizationId, status: 'Converted to Vacancy', updatedAt: { gte: version, lt: new Date(version.getTime() + 1) } },
        data: {
          ...sharedJobData,
          ...(departmentId !== undefined ? { departmentId } : {}),
          ...(criticality !== undefined ? { criticality } : {}),
          ...(justification !== undefined ? { justification: justification?.trim() || null } : {}),
          updatedAt,
        },
      });
      if (changed.count !== 1) throw staleEdit();
      const job = await tx.vacancy.updateMany({
        where: { vacancyRequestId: id, organizationId, status: { in: [...ACCEPTING_JOB_STATUSES, 'On Hold'] } },
        data: {
          ...sharedJobData,
          // A catalog selection supersedes a legacy free-text department.
          ...(departmentId !== undefined ? { department: null } : {}),
          updatedAt,
        },
      });
      if (job.count !== 1) throw new ConflictException('Only an open or on-hold job can be edited here.');
      if (sharedIds !== undefined) {
        await tx.vacancyRequest.update({
          where: { id },
          data: { sharedDepartments: sharedDepartmentsUpdate(sharedIds), updatedAt },
        });
      }
      if (actorUserId) {
        await tx.auditLog.create({
          data: { organizationId, actorUserId, action: 'REQUISITION_LIVE_UPDATE', entityType: 'VacancyRequest', entityId: id, result: 'Success', afterData: { fields } },
        });
      }
    });

    return this.requireRequest(id, organizationId);
  }

  async submitRequest(
    id: string,
    organizationId: string,
    actorUserId: string,
    action?: VacancyRequestActionDto,
    actorRoleCodes: string[] = [],
  ): Promise<VacancyRequest> {
    const request = await this.requireRequest(id, organizationId);
    await this.assertRequestOwnerOrManager(organizationId, request.requesterId, { userId: actorUserId, roleCodes: actorRoleCodes });

    if (request.status !== 'Draft' && request.status !== 'Changes Requested') {
      throw new ConflictException(
        `Request ${request.requestCode} cannot be submitted from ${request.status}.`,
      );
    }

    // B3 (v2 §7/§8): a requisition cannot leave Draft without a due date.
    if (!request.targetFillDate) {
      throw new BadRequestException({
        code: 'DUE_DATE_REQUIRED',
        message: `Request ${request.requestCode} needs a due date (dueDate / targetFillDate) before it can leave Draft.`,
      });
    }
    this.validateRequestPlan(request, true);

    const now = new Date().toISOString();
    const revision =
      request.status === 'Changes Requested'
        ? request.approvalRevision + 1
        : request.approvalRevision;

    // Ticket 16: route Step 1 directly to the submitter/requester's active reporting manager.
    const hasUserDirectory =
      typeof this.prisma.user?.findFirst === 'function' ||
      typeof this.prisma.user?.findUnique === 'function';
    const approvingManager = hasUserDirectory
      ? await this.resolveApprovingManager(organizationId, actorUserId, request.requesterId)
      : null;
    if (hasUserDirectory && !approvingManager) {
      throw new ConflictException({
        code: 'APPROVAL_MANAGER_MISSING',
        message:
          'No eligible approving manager is assigned to your account. Ask an administrator to assign your reporting manager in Users & Access (/users) before submitting.',
      });
    }

    request.status = 'Pending Approval';
    request.approvalRevision = revision;
    request.submittedAt = now;
    request.submittedById = actorUserId;
    request.updatedAt = now;
    request.approvals.push({
      id: randomUUID(),
      revision,
      step: 1,
      roleCode: 'HIRING_MANAGER',
      assigneeUserId: approvingManager?.id ?? null,
      status: 'Pending',
      comment: action?.comment ?? null,
      decidedAt: null,
      createdAt: now,
    });

    const savedRequest = await this.repository.saveRequest(request);

    if (approvingManager) {
      await this.notify({
        organizationId,
        recipientUserId: approvingManager.id,
        type: 'VacancyRequestSubmitted',
        title: 'Vacancy request awaiting approval',
        message: `Request ${request.requestCode} was submitted and is pending your approval.`,
        entityType: 'VacancyRequest',
        entityId: request.id,
      });
    } else {
      const stepRoleUserIds = await this.findActiveRoleUserIds(organizationId, 'HIRING_MANAGER');
      for (const recipientUserId of stepRoleUserIds) {
        if (recipientUserId === actorUserId || recipientUserId === request.requesterId) continue;
        await this.notify({
          organizationId,
          recipientUserId,
          type: 'VacancyRequestSubmitted',
          title: 'Vacancy request awaiting approval',
          message: `Request ${request.requestCode} was submitted and is pending hiring-manager approval.`,
          entityType: 'VacancyRequest',
          entityId: request.id,
        });
      }
    }

    return savedRequest;
  }

  approveRequest(
    id: string,
    organizationId: string,
    actorUserId: string,
    actorRoleCodes: string[],
    action: VacancyRequestActionDto,
  ): Promise<VacancyRequest> {
    return this.decideRequest(id, organizationId, actorUserId, actorRoleCodes, 'Approved', action);
  }

  requestChanges(
    id: string,
    organizationId: string,
    actorUserId: string,
    actorRoleCodes: string[],
    action: VacancyRequestActionDto,
  ): Promise<VacancyRequest> {
    return this.decideRequest(id, organizationId, actorUserId, actorRoleCodes, 'Changes Requested', action);
  }

  rejectRequest(
    id: string,
    organizationId: string,
    actorUserId: string,
    actorRoleCodes: string[],
    action: VacancyRequestActionDto,
  ): Promise<VacancyRequest> {
    return this.decideRequest(id, organizationId, actorUserId, actorRoleCodes, 'Rejected', action);
  }

  /**
   * B3 (v2 §3/§4): cancel a requisition, with a reason once it is approved.
   * When it has a live job, in ONE transaction: the job becomes Closed and
   * every live file (not Joined/Rejected/Withdrawn) is Rejected with
   * "Requisition cancelled" plus history. Idempotent: a Cancelled requisition
   * is returned unchanged.
   */
  async cancelRequest(
    id: string,
    organizationId: string,
    actorUserId: string,
    reason?: string | null,
    note?: string | null,
    actorRoleCodes: string[] = [],
  ): Promise<VacancyRequestActionResult & { rejectedApplications?: number; closedJob?: boolean }> {
    const request = await this.requireRequest(id, organizationId);
    if (request.status === 'Cancelled') return { request, idempotent: true };
    if (request.status === 'Rejected') {
      throw new ConflictException(`Request ${request.requestCode} cannot be cancelled from ${request.status}.`);
    }
    const jobPreview = await this.prisma.vacancy.findUnique({ where: { vacancyRequestId: id }, select: { id: true, status: true } });
    const isAdministrator = actorRoleCodes.includes('ADMINISTRATOR');
    if (jobPreview && jobPreview.status !== 'Closed' && !isAdministrator) {
      await assertJobOwnerOrManager(this.prisma, organizationId, jobPreview.id, actorUserId, actorRoleCodes);
    }
    // B2F-9: every cancel needs a reason from the close-reason list ("Other" + note). B2F-6: an active
    // requisition's job is closed with that same reason; its live files are rejected 'Requisition cancelled'.
    if (!reason?.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', field: 'reason', message: 'A close reason is required to cancel a requisition.' });
    const cancelReason = await resolveJobStatusReason(this.prisma, organizationId, 'close-reasons', reason, note);

    if (jobPreview && jobPreview.status !== 'Closed') {
      const impact = await this.cancellationImpact(organizationId, jobPreview.id);
      if (!impact.canClose) {
        const interviews = impact.commitments.filter((c) => c.kind === 'interview').length;
        const offers = impact.commitments.filter((c) => c.kind === 'offer').length;
        const joining = impact.commitments.filter((c) => c.kind === 'joining').length;
        throw new ConflictException({
          code: 'COMMITMENTS_UNRESOLVED',
          message: impact.message,
          counts: { interviews, offers, joining, activeApplications: impact.activeApplications, joinedApplications: impact.joinedApplications },
        });
      }
    }

    const result = await this.prisma.$transaction(async (tx) => {
      // Re-read under the transaction so a concurrent cancel is a no-op.
      const current = await tx.vacancyRequest.findUniqueOrThrow({ where: { id }, select: { status: true, approvalRevision: true } });
      if (current.status === 'Cancelled') return { idempotent: true, rejected: 0, closed: false };
      const job = await tx.vacancy.findUnique({ where: { vacancyRequestId: id }, select: { id: true, status: true } });
      if (job && job.status !== 'Closed' && !isAdministrator) {
        await assertJobOwnerOrManager(tx, organizationId, job.id, actorUserId, actorRoleCodes);
      }
      const now = new Date();
      await tx.vacancyRequestApproval.updateMany({
        where: { vacancyRequestId: id, revision: current.approvalRevision, status: 'Pending' },
        data: { status: 'Rejected', comment: 'Cancelled by requester', decidedAt: now, assigneeUserId: actorUserId },
      });
      await tx.vacancyRequest.update({
        where: { id },
        data: { status: 'Cancelled', cancelledAt: now, cancelReason },
      });
      let rejected = 0;
      let closed = false;
      if (job && job.status !== 'Closed') {
        closed = await writeJobStatus(tx, job, 'Closed', cancelReason, actorUserId, { holdUntil: null });
        const live = await tx.application.findMany({
          where: { vacancyId: job.id, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } },
          select: { id: true, stage: true },
        });
        for (const application of live) {
          await tx.application.update({ where: { id: application.id }, data: { stage: 'Rejected', rejectionReason: REQUISITION_CANCELLED_REASON, version: { increment: 1 } } });
          await tx.applicationStatusHistory.create({
            data: { applicationId: application.id, fromStage: application.stage, toStage: 'Rejected', changedById: actorUserId, reason: REQUISITION_CANCELLED_REASON },
          });
        }
        rejected = live.length;
      }
      return { idempotent: false, rejected, closed };
    });

    const saved = await this.requireRequest(id, organizationId);
    const vacancy = await this.repository.getVacancyByRequestId(organizationId, id);
    return {
      request: saved,
      ...(vacancy ? { vacancy } : {}),
      idempotent: result.idempotent,
      rejectedApplications: result.rejected,
      closedJob: result.closed,
    };
  }

  /**
   * What cancellation would do. Commitments block the close. Joined applications
   * and history are counted so the caller can see they are kept.
   */
  async getCancellationImpact(id: string, organizationId: string): Promise<CancellationImpact> {
    await this.requireRequest(id, organizationId);
    const job = await this.prisma.vacancy.findUnique({ where: { vacancyRequestId: id }, select: { id: true, status: true } });
    if (!job || job.status === 'Closed') {
      return buildCancellationImpact({ interviews: [], offers: [], joining: [], activeApplications: 0, joinedApplications: job ? await this.prisma.application.count({ where: { vacancyId: job.id, stage: 'Joined' } }) : 0 });
    }
    return this.cancellationImpact(organizationId, job.id);
  }

  private async cancellationImpact(organizationId: string, vacancyId: string): Promise<CancellationImpact> {
    const [interviews, offers, joining, activeApplications, joinedApplications] = await Promise.all([
      this.prisma.interview.findMany({
        where: { organizationId, application: { vacancyId } },
        select: { id: true, title: true, status: true, applicationId: true },
      }),
      this.prisma.offer.findMany({
        where: { organizationId, application: { vacancyId, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } } },
        select: { id: true, offerCode: true, status: true, applicationId: true },
      }),
      this.prisma.hiringCase.findMany({
        where: { organizationId, application: { vacancyId } },
        select: {
          id: true, status: true, applicationId: true,
          application: { select: { candidate: { select: { firstName: true, lastName: true } } } },
        },
      }),
      this.prisma.application.count({ where: { vacancyId, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } } }),
      this.prisma.application.count({ where: { vacancyId, stage: 'Joined' } }),
    ]);
    return buildCancellationImpact({
      interviews,
      offers: offers.map((offer) => ({ id: offer.id, code: offer.offerCode, status: offer.status, applicationId: offer.applicationId })),
      joining: joining.map((row) => ({
        id: row.id,
        status: row.status,
        applicationId: row.applicationId,
        candidateName: `${row.application.candidate?.firstName ?? ''} ${row.application.candidate?.lastName ?? ''}`.trim(),
      })),
      activeApplications,
      joinedApplications,
    });
  }

  /** Back-compat alias for POST /vacancy-requests/:id/convert. Use activate. */
  async convertToVacancy(
    id: string,
    organizationId: string,
    actorUserId?: string,
  ): Promise<VacancyRequestActionResult> {
    return this.activateRequest(id, organizationId, actorUserId ?? null, {});
  }

  /**
   * B3 (v2 §4/§7): activating an approved requisition creates its job and
   * assigns the employee in one step. No Pending Activation. Cancelled -> 409.
   * Idempotent once activated.
   */
  async activateRequest(
    id: string,
    organizationId: string,
    actorUserId: string | null,
    input: { assignedEmployeeId?: string | null },
  ): Promise<VacancyRequestActionResult> {
    const request = await this.requireRequest(id, organizationId);
    if (request.status === 'Cancelled') {
      throw new ConflictException({ code: 'REQUISITION_CANCELLED', message: `Request ${request.requestCode} is Cancelled and cannot be activated.` });
    }
    const existingVacancy = await this.repository.getVacancyByRequestId(organizationId, id);
    if (request.status === 'Converted to Vacancy' && existingVacancy) {
      return { request, vacancy: existingVacancy, idempotent: true };
    }
    // M1: activation needs no sign-off. The requesting Manager (or their manager) activates straight from Draft;
    // the approval path still works for Approved requisitions.
    const fromDraft = request.status === 'Draft';
    if (fromDraft && !(await this.isRequesterOrManager(request.requesterId, actorUserId))) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only the requesting Manager (or their manager) can activate a Draft requisition.' });
    }
    if (request.status === 'Changes Requested' || request.status === 'Pending Approval') {
      // M1: once an approver is involved, Activate waits until the requisition is (re)submitted and Approved.
      throw new ConflictException({ code: 'REQUISITION_NOT_APPROVED', message: `Request ${request.requestCode} is ${request.status}; resubmit it and get it approved before activating.` });
    }
    if (request.status === 'Approved' && actorUserId && !(await this.isRequesterOrManager(request.requesterId, actorUserId)) && !(await this.holdsPermission(actorUserId, organizationId, 'VACANCY_MANAGE'))) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only the requesting Manager (or their manager) or a VACANCY_MANAGE holder can activate this requisition.' });
    }
    if (request.status !== 'Approved' && !fromDraft) {
      throw new ConflictException(`Request ${request.requestCode} must be a Draft or Approved to activate.`);
    }
    if (!request.targetFillDate) {
      throw new BadRequestException({ code: 'DUE_DATE_REQUIRED', field: 'targetFillDate', message: `Request ${request.requestCode} needs a due date before activation.` });
    }
    this.validateRequestPlan(request, true);
    const assigneeId = input.assignedEmployeeId ?? request.assignedEmployeeId ?? null;
    if (!assigneeId) {
      throw new BadRequestException({ code: 'ASSIGNEE_REQUIRED', field: 'assignedEmployeeId', message: `Request ${request.requestCode} needs an assigned employee before activation.` });
    }

    await assertEligibleAssignee(this.prisma, organizationId, assigneeId); // eligibility errors first
    await this.assertAssigneeInTree(organizationId, request.requesterId, assigneeId);

    const requirements = request.jdCriteria;
    const jobCriteria = requirements ? {
      jdCriteria: requirements as unknown as Prisma.InputJsonValue,
      requiredSkills: (requirements.mustHaveSkills ?? []).map((item) => item.name),
      minExperienceYears: requirements.minExperienceYears ?? null,
    } : {};
    const deferred = request.recruitmentTiming === 'Deferred';
    const vacancyCode = existingVacancy ? null : await this.repository.nextVacancyCode();
    const vacancyId = await this.prisma.$transaction(async (tx) => {
      await assertEligibleAssignee(tx, organizationId, assigneeId);
      const now = new Date();
      let jobId: string;
      if (existingVacancy) {
        // Placeholder kept by the B3 migration (was Pending Activation): reuse it.
        jobId = existingVacancy.id;
        await tx.vacancy.update({ where: { id: jobId }, data: { status: deferred ? 'On Hold' : 'Open', openedAt: now, nationalityPreference: request.nationalityPreference ?? [], ...jobCriteria } });
        await tx.vacancyStatusHistory.create({
          data: { vacancyId: jobId, fromStatus: existingVacancy.status, toStatus: deferred ? 'On Hold' : 'Open', reason: 'Requisition activated', changedById: actorUserId },
        });
      } else {
        jobId = randomUUID();
        await tx.vacancy.create({
          data: {
            id: jobId,
            organizationId,
            branchId: request.branchId,
            positionId: request.positionId,
            vacancyRequestId: request.id,
            vacancyCode: vacancyCode!,
            status: deferred ? 'On Hold' : 'Open',
            approvedHeadcount: request.requestedHeadcount,
            joinedHeadcount: 0,
            openedAt: now,
            targetStartDate: request.targetStartDate ? new Date(request.targetStartDate) : null,
            // Meeting notes 2026-11-25 (item 2): the job inherits the requisition's preference.
            nationalityPreference: request.nationalityPreference ?? [],
            jobSummary: request.jobSummary,
            description: request.description,
            responsibilities: request.responsibilities,
            qualifications: request.qualifications,
            ...jobCriteria,
            benefits: request.benefits,
          },
        });
        await tx.vacancyStatusHistory.create({
          data: { vacancyId: jobId, fromStatus: null, toStatus: 'Open', reason: 'Requisition activated', changedById: actorUserId },
        });
        if (deferred) {
          await tx.vacancyStatusHistory.create({
            data: { vacancyId: jobId, fromStatus: 'Open', toStatus: 'On Hold', reason: `Deferred recruitment until ${request.plannedOpenDate ?? 'the planned open date'}`, changedById: actorUserId },
          });
        }
      }
      // B1 x B3: the activated job's single owner is the assigned employee. Guarded: the column exists once B1 (#4) is merged.
      if (HAS_VACANCY_OWNER) await tx.vacancy.update({ where: { id: jobId }, data: { primaryRecruiterId: assigneeId } as never });
      await tx.vacancyAssignment.updateMany({ where: { vacancyId: jobId, assignmentKind: 'PRIMARY', isActive: true, NOT: { userId: assigneeId } }, data: { isActive: false } });
      const already = await tx.vacancyAssignment.findFirst({ where: { vacancyId: jobId, assignmentKind: 'PRIMARY', isActive: true, userId: assigneeId } });
      if (!already) {
        await tx.vacancyAssignment.create({
          data: { id: randomUUID(), vacancyId: jobId, userId: assigneeId, roleCode: 'RECRUITER', assignmentKind: 'PRIMARY', isActive: true, assignedAt: now },
        });
      }
      await tx.vacancyRequest.update({
        where: { id: request.id },
        data: { status: 'Converted to Vacancy', activatedAt: now, assignedEmployeeId: assigneeId },
      });
      if (!deferred) await this.notifyVacancyOpening(tx, organizationId, jobId, false, assigneeId);
      return jobId;
    });

    const savedRequest = await this.requireRequest(id, organizationId);
    const vacancy = await this.repository.getVacancy(organizationId, vacancyId);
    if (request.requesterId !== actorUserId) {
      await this.notify({
        organizationId,
        recipientUserId: request.requesterId,
        type: 'VacancyRequestConverted',
        title: 'Requisition activated',
        message: `Request ${request.requestCode} was activated as job ${vacancy?.vacancyCode ?? ''}.`,
        entityType: 'VacancyRequest',
        entityId: request.id,
      });
    }
    return { request: savedRequest, ...(vacancy ? { vacancy } : {}), idempotent: false };
  }

  private async decideRequest(
    id: string,
    organizationId: string,
    actorUserId: string,
    actorRoleCodes: string[],
    outcome: 'Approved' | 'Changes Requested' | 'Rejected',
    action: VacancyRequestActionDto,
  ): Promise<VacancyRequest> {
    const request = await this.requireRequest(id, organizationId);

    if (request.status !== 'Pending Approval') {
      throw new ConflictException(
        `Request ${request.requestCode} cannot be decided from ${request.status}.`,
      );
    }

    const approval = [...request.approvals]
      .reverse()
      .find(
        (candidate) =>
          candidate.revision === request.approvalRevision &&
          candidate.status === 'Pending',
      );

    if (!approval) {
      throw new ConflictException(
        `Request ${request.requestCode} has no pending approval step.`,
      );
    }

    // Ticket 16: never allow self-approval — even for users with multiple roles or ADMINISTRATOR.
    if (
      actorUserId === request.requesterId ||
      (request.submittedById && actorUserId === request.submittedById)
    ) {
      throw new ForbiddenException({
        code: 'SELF_APPROVAL_FORBIDDEN',
        message: 'You cannot approve, reject, or request changes on a requisition you created or submitted.',
      });
    }
    const alreadyDecidedEarlierStep = request.approvals.some(
      (candidate) =>
        candidate.revision === request.approvalRevision &&
        candidate.status !== 'Pending' &&
        candidate.assigneeUserId === actorUserId,
    );
    if (alreadyDecidedEarlierStep) {
      throw new ForbiddenException({
        code: 'SELF_APPROVAL_FORBIDDEN',
        message: 'You already decided an earlier approval step for this revision.',
      });
    }

    const isAdmin = actorRoleCodes.includes('ADMINISTRATOR');
    let isAuthorized: boolean;
    if (approval.assigneeUserId) {
      // Explicit manager assignment: only the assigned approver or an admin (never self) may decide.
      isAuthorized = approval.assigneeUserId === actorUserId || isAdmin;
    } else if (approval.roleCode === 'HIRING_MANAGER' && !isAdmin) {
      // Legacy unassigned Step 1: must hold HIRING_MANAGER and be in the requester's reporting tree.
      isAuthorized =
        actorRoleCodes.includes('HIRING_MANAGER') &&
        (await this.isInReportingTree(organizationId, actorUserId, request.requesterId));
    } else {
      isAuthorized = actorRoleCodes.includes(approval.roleCode) || isAdmin;
    }

    if (!isAuthorized) {
      throw new ForbiddenException('You are not authorized for the current approval step.');
    }

    const trimmedComment = action?.comment?.trim() ?? '';
    if ((outcome === 'Changes Requested' || outcome === 'Rejected') && trimmedComment.length < 3) {
      throw new BadRequestException({
        code: 'COMMENT_REQUIRED',
        field: 'comment',
        message: 'Provide a clear reason (at least 3 characters) when requesting changes or rejecting.',
      });
    }

    const now = new Date().toISOString();

    approval.status = outcome;
    approval.comment = trimmedComment || null;
    approval.decidedAt = now;
    approval.assigneeUserId = actorUserId;

    if (outcome === 'Approved') {
      const needsOfferApprover = request.budgetStatus !== 'Budgeted';
      const maxStep = needsOfferApprover ? 3 : 2;

      if (approval.step < maxStep) {
        request.approvals.push({
          id: randomUUID(),
          revision: request.approvalRevision,
          step: approval.step + 1,
          roleCode: approval.step === 1 ? 'HR_MANAGER' : 'OFFER_APPROVER',
          assigneeUserId: null,
          status: 'Pending',
          comment: null,
          decidedAt: null,
          createdAt: now,
        });
      } else {
        request.status = 'Approved';
      }
    } else {
      request.status = outcome;
    }

    request.updatedAt = now;

    const savedRequest = await this.repository.saveRequest(request, approval.id);

    if (request.requesterId !== actorUserId) {
      const outcomeCopy =
        outcome === 'Approved'
          ? 'was approved'
          : outcome === 'Rejected'
            ? 'was rejected'
            : 'had changes requested';
      await this.notify({
        organizationId,
        recipientUserId: request.requesterId,
        type: 'VacancyRequestDecision',
        title: `Vacancy request ${outcome.toLowerCase()}`,
        message: `Request ${request.requestCode} ${outcomeCopy}${action.comment ? `: ${action.comment}` : '.'}`,
        entityType: 'VacancyRequest',
        entityId: request.id,
      });
    }

    if (outcome === 'Approved') {
      const pendingStep = savedRequest.approvals.find(
        (c) => c.revision === request.approvalRevision && c.status === 'Pending',
      );
      if (pendingStep) {
        const nextRoleUserIds = await this.findActiveRoleUserIds(organizationId, pendingStep.roleCode);
        for (const recipientUserId of nextRoleUserIds) {
          if (recipientUserId === actorUserId) continue;
          await this.notify({
            organizationId,
            recipientUserId,
            type: 'VacancyRequestApprovalStep',
            title: 'Vacancy request needs your approval',
            message: `Approval step (${pendingStep.roleCode}) for request ${request.requestCode} is now pending.`,
            entityType: 'VacancyRequest',
            entityId: request.id,
          });
        }
      }
    }

    return savedRequest;
  }

  private async requireRequest(id: string, organizationId: string): Promise<VacancyRequest> {
    if (!id.trim()) {
      throw new BadRequestException('A vacancy request id is required.');
    }

    const request = await this.repository.getRequest(organizationId, id);
    if (!request) {
      throw new NotFoundException(`Vacancy request ${id} was not found.`);
    }

    return request;
  }

  async getApproverInbox(organizationId: string, userRoleCodes: string[], userId?: string): Promise<VacancyRequest[]> {
    return this.repository.getApproverInbox(organizationId, userRoleCodes, userId);
  }

  async getVacancyDetail(organizationId: string, id: string, user?: AuthUser): Promise<VacancyDetailView | RedactedVacancy | null> {
    const level = await this.vacancyAccessLevel(organizationId, id, user);
    if (level === 'none') throw new NotFoundException(`Vacancy ${id} was not found.`);
    const detail = await this.repository.getVacancyDetail(organizationId, id);
    if (!detail) {
      throw new NotFoundException(`Vacancy ${id} was not found.`);
    }
    return level === 'full' ? detail : redactVacancy(detail);
  }

  /** Full detail for an internal caller (no redaction); used by delete. */
  private async getVacancyDetailFull(organizationId: string, id: string, user?: AuthUser): Promise<VacancyDetailView> {
    await this.assertVacancyVisible(organizationId, id, user);
    const detail = await this.repository.getVacancyDetail(organizationId, id);
    if (!detail) throw new NotFoundException(`Vacancy ${id} was not found.`);
    return detail;
  }

  /**
   * B3: job status changes go through the transition table. Hold, reopen and
   * close are manager actions with a required reason and a history row.
   */
  async updateVacancyStatus(
    id: string,
    organizationId: string,
    status: string,
    user?: AuthUser,
    reason?: string | null,
  ): Promise<Vacancy> {
    if (status === 'On Hold') return this.holdVacancy(id, organizationId, reason, user);
    if (status === 'Open') return this.reopenVacancy(id, organizationId, reason, user);
    if (status === 'Closed') return this.closeVacancy(id, organizationId, reason, user);
    throw new BadRequestException(`Status ${status} is set by the system (seats) and cannot be chosen.`);
  }

  async holdVacancy(id: string, organizationId: string, reason: string | null | undefined, user?: AuthUser, opts: { note?: string | null | undefined; holdUntil?: string | null | undefined } = {}): Promise<Vacancy> {
    const holdUntil = parseHoldUntil(opts.holdUntil);
    return this.changeJobStatus(id, organizationId, user, 'hold', reason, () => 'On Hold', { note: opts.note, holdUntil });
  }

  async pauseVacancy(id: string, organizationId: string, user: AuthUser): Promise<Vacancy> {
    return this.changeJobStatus(id, organizationId, user, 'hold', 'Paused from the job pipeline', () => 'On Hold', { quickPause: true });
  }

  async reopenVacancy(id: string, organizationId: string, reason: string | null | undefined, user?: AuthUser): Promise<Vacancy> {
    return this.changeJobStatus(id, organizationId, user, 'reopen', reason, (job) => {
      if (job.status !== 'On Hold') {
        throw new ConflictException({ code: 'ILLEGAL_JOB_TRANSITION', message: `Only a held job can be reopened (job is ${job.status}).` });
      }
      return seatStatus(job.joinedHeadcount, job.approvedHeadcount);
    });
  }

  async closeVacancy(id: string, organizationId: string, reason: string | null | undefined, user?: AuthUser, opts: { note?: string | null | undefined } = {}): Promise<Vacancy> {
    return this.changeJobStatus(id, organizationId, user, 'close', reason, () => 'Closed', { note: opts.note });
  }

  /**
   * B2F-4: admin override of hold / reopen / close (POST /admin/overrides). Administrators only. Runs the same
   * transition table, reason lists (hold/close: list value or "Other" + note) and status history as the owner's
   * path, skips the owner check, and writes the ADMIN_OVERRIDE audit row in the same transaction.
   */
  async overrideJobStatus(id: string, organizationId: string, admin: AuthUser, action: 'hold' | 'reopen' | 'close', reason: string, opts: { note?: string | null; holdUntil?: string | null } = {}): Promise<Vacancy> {
    if (!admin.roleCodes?.includes('ADMINISTRATOR')) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only an administrator can use an override.' });
    if (action === 'hold') return this.changeJobStatus(id, organizationId, admin, 'hold', reason, () => 'On Hold', { note: opts.note, holdUntil: parseHoldUntil(opts.holdUntil), adminOverride: true });
    if (action === 'close') return this.changeJobStatus(id, organizationId, admin, 'close', reason, () => 'Closed', { note: opts.note, adminOverride: true });
    return this.changeJobStatus(id, organizationId, admin, 'reopen', reason, (job) => {
      if (job.status !== 'On Hold') throw new ConflictException({ code: 'ILLEGAL_JOB_TRANSITION', message: `Only a held job can be reopened (job is ${job.status}).` });
      return seatStatus(job.joinedHeadcount, job.approvedHeadcount);
    }, { adminOverride: true });
  }

  private async changeJobStatus(
    id: string,
    organizationId: string,
    user: AuthUser | undefined,
    action: 'hold' | 'reopen' | 'close',
    reason: string | null | undefined,
    target: (job: { status: string; joinedHeadcount: number; approvedHeadcount: number }) => JobStatus,
    opts: { note?: string | null | undefined; holdUntil?: Date | null | undefined; adminOverride?: boolean; quickPause?: boolean } = {},
  ): Promise<Vacancy> {
    // B2R-3 precedence: 404 (no such job in the org) -> 403 ADMIN_CANNOT_CHANGE_JOB_STATUS / JOB_NOT_OWNED -> 400 reason.
    // B2F-4: the audited admin override (POST /admin/overrides) skips the owner check; nothing else does.
    const override = Boolean(opts.adminOverride && user?.roleCodes?.includes('ADMINISTRATOR'));
    await this.assertJobExists(organizationId, id);
    if (!user) throw new ForbiddenException('Only the manager responsible for this job can change its status.');
    if (!override) await assertJobOwnerOrManager(this.prisma, organizationId, id, user.userId, user.roleCodes ?? []);
    let text = requireReason(reason, `${action} this job`);
    await this.prisma.$transaction(async (tx) => {
      const job = await tx.vacancy.findFirst({
        where: { id, organizationId },
        select: { id: true, status: true, joinedHeadcount: true, approvedHeadcount: true },
      });
      if (!job) throw new NotFoundException(`Vacancy ${id} was not found.`);
      if (!override) await assertJobOwnerOrManager(tx, organizationId, id, user.userId, user.roleCodes ?? []);
      // The pipeline shortcut supplies a server-owned audit reason. Formal hold and close use the configured lists.
      if ((action === 'hold' && !opts.quickPause) || action === 'close') {
        text = await resolveJobStatusReason(tx, organizationId, action === 'hold' ? 'hold-reasons' : 'close-reasons', text, opts.note);
      }
      const to = target(job);
      if (job.status === to) {
        throw new ConflictException({ code: 'ILLEGAL_JOB_TRANSITION', message: `Job is already ${to}.` });
      }
      await writeJobStatus(tx, job, to, text, user.userId, action === 'hold' ? { holdUntil: opts.holdUntil ?? null } : { holdUntil: null }, action === 'hold' ? opts.holdUntil ?? null : null);
      if (action === 'reopen' && ACCEPTING_JOB_STATUSES.includes(to)) {
        await this.notifyVacancyOpening(tx, organizationId, id, true);
      }
      if (override) {
        await tx.auditLog.create({ data: {
          organizationId, actorUserId: user.userId, action: 'ADMIN_OVERRIDE', entityType: 'Vacancy', entityId: id, result: 'Success', reason: text,
          beforeData: { action: `job.${action}`, status: job.status }, afterData: { action: `job.${action}`, status: to },
        } });
      }
    });
    const updated = await this.repository.getVacancy(organizationId, id);
    if (!updated) throw new NotFoundException(`Vacancy ${id} was not found.`);
    return updated;
  }

  async getVacancyStatusHistory(organizationId: string, id: string, user?: AuthUser) {
    await this.assertVacancyVisible(organizationId, id, user);
    return this.prisma.vacancyStatusHistory.findMany({
      where: { vacancyId: id, vacancy: { organizationId } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, fromStatus: true, toStatus: true, reason: true, holdUntil: true, changedById: true, createdAt: true },
    });
  }

  async assignTeamMember(
    id: string,
    organizationId: string,
    dto: AssignTeamMemberDto,
    user?: AuthUser,
  ): Promise<Vacancy> {
    await this.assertVacancyVisible(organizationId, id, user);
    const vacancy = await this.repository.getVacancy(organizationId, id);
    if (!vacancy) {
      throw new NotFoundException(`Vacancy ${id} was not found.`);
    }

    const assignmentKind = dto.assignmentKind ?? 'PRIMARY';
    // B1: the job owner is never an administrator or an inactive user. Checked
    // before ensureUserInOrganization (which filters on Active) so an inactive
    // owner gets OWNER_NOT_ELIGIBLE instead of a misleading "not in this
    // organization" error (QA BUG-2).
    if (assignmentKind === 'PRIMARY') {
      await assertEligibleOwner(this.prisma, organizationId, dto.userId);
    }
    await this.repository.ensureUserInOrganization(organizationId, dto.userId);
    await this.assertAssignmentPermission(id, organizationId, dto, assignmentKind, user);
    await this.prisma.$transaction(async (transaction) => {
      const activeAssignment = await transaction.vacancyAssignment.findFirst({
        where: { vacancyId: id, roleCode: dto.roleCode, assignmentKind, userId: dto.userId, isActive: true },
        select: { userId: true },
      });
      if (activeAssignment) return;

      // Assignment changes are dedicated writes. They never save a stale
      // vacancy snapshot and they retain inactive rows as assignment history.
      if (assignmentKind === 'PRIMARY') {
        // B1: a job has a single owner, so any active PRIMARY row (whatever
        // its roleCode) is retired. Rows are kept as assignment history.
        await transaction.vacancyAssignment.updateMany({
          where: { vacancyId: id, assignmentKind, isActive: true },
          data: { isActive: false },
        });
      }
      const historicalAssignment = await transaction.vacancyAssignment.findFirst({
        where: { vacancyId: id, userId: dto.userId, roleCode: dto.roleCode, assignmentKind, isActive: false },
        orderBy: { assignedAt: 'desc' },
        select: { id: true },
      });
      if (historicalAssignment) {
        await transaction.vacancyAssignment.update({
          where: { id: historicalAssignment.id },
          data: { isActive: true, assignedAt: new Date() },
        });
      } else {
        await transaction.vacancyAssignment.create({
          data: {
            id: randomUUID(),
            vacancyId: id,
            userId: dto.userId,
            roleCode: dto.roleCode,
            assignmentKind,
            isActive: true,
            assignedAt: new Date(),
          },
        });
      }
      if (assignmentKind === 'PRIMARY') {
        await transaction.vacancy.update({ where: { id }, data: { primaryRecruiterId: dto.userId } });
      }
    });

    const updated = await this.repository.getVacancy(organizationId, id);
    if (!updated) throw new NotFoundException(`Vacancy ${id} was not found.`);
    return updated;
  }

  /**
   * VACANCY_MANAGE remains a backwards-compatible super-capability. Focused
   * roles must explicitly receive VACANCY_ASSIGN for a first assignment and
   * VACANCY_REASSIGN for replacing an existing primary owner.
   */
  private async assertAssignmentPermission(
    vacancyId: string,
    organizationId: string,
    dto: AssignTeamMemberDto,
    assignmentKind: string,
    user?: AuthUser,
  ): Promise<void> {
    // Internal callers and the in-memory unit tests do not carry an auth
    // context. HTTP calls are protected by the global JWT/permission guards.
    if (!user) return;

    const actor = await this.prisma.user.findUnique({
      where: { id: user.userId, organizationId, status: 'Active' },
      select: {
        userRoles: {
          where: { role: { status: 'Active' } },
          select: { role: { select: { code: true, permissions: { select: { permission: { select: { code: true } } } } } } },
        },
      },
    });
    const permissionCodes = new Set(
      actor?.userRoles.flatMap((userRole) =>
        userRole.role.permissions.map((rolePermission) => rolePermission.permission.code),
      ) ?? [],
    );
    await this.assertReportsToActor(organizationId, user.userId, dto.userId);

    const isAdmin = actor?.userRoles.some((ur) => ur.role.code === 'ADMINISTRATOR');
    const canManage = permissionCodes.has('VACANCY_MANAGE');
    const canAssign = permissionCodes.has('VACANCY_ASSIGN');
    const canReassign = permissionCodes.has('VACANCY_REASSIGN');

    // B1: no admin bypass. Administrators follow the same permission checks
    // and may never reassign an existing job owner (v2: Admin never owns or
    // reassigns; reassignment proper is B7).

    if (assignmentKind !== 'PRIMARY') {
      if (!canAssign && !canManage) {
        throw new ForbiddenException('Assigning supporting vacancy members requires VACANCY_ASSIGN permission.');
      }
      return;
    }

    const currentPrimary = await this.prisma.vacancyAssignment.findFirst({
      where: {
        vacancyId,
        assignmentKind: 'PRIMARY',
        isActive: true,
      },
      select: { userId: true },
    });
    const isReassignment = Boolean(currentPrimary && currentPrimary.userId !== dto.userId);
    if (isReassignment && isAdmin) {
      throw new ForbiddenException({ code: 'ADMIN_CANNOT_REASSIGN', message: 'Administrators cannot reassign a job owner.' });
    }
    if (isReassignment && !canReassign) {
      throw new ForbiddenException('Reassigning a primary vacancy owner requires VACANCY_REASSIGN permission.');
    }
    if (!isReassignment && !canAssign && !canManage) {
      throw new ForbiddenException('Assigning a vacancy owner requires VACANCY_ASSIGN permission.');
    }
  }

  /** The assignee may be the actor, or anyone who reports up to the actor. */
  private async assertReportsToActor(organizationId: string, actorId: string, assigneeId: string): Promise<void> {
    if (assigneeId === actorId) return;
    const assignee = await this.prisma.user.findFirst({
      where: { id: assigneeId, organizationId, status: 'Active' },
      select: { managerId: true },
    });
    let cursor = assignee?.managerId ?? null;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      if (cursor === actorId) return;
      seen.add(cursor);
      const next = await this.prisma.user.findFirst({
        where: { id: cursor, organizationId },
        select: { managerId: true },
      });
      cursor = next?.managerId ?? null;
    }
    throw new ForbiddenException('Access denied: you can only assign people who report to you.');
  }

  async updateVacancy(
    id: string,
    organizationId: string,
    dto: UpdateVacancyDto,
    user?: AuthUser,
  ): Promise<VacancyDetailView> {
    await this.assertVacancyVisible(organizationId, id, user);
    // B2F-10: the job owner (or the owner's manager) may set requiredSkills without VACANCY_MANAGE; every other
    // field still needs VACANCY_MANAGE. Skills go through the same library sync, so a deactivated skill is never reactivated (B6).
    if (user && !(await this.holdsPermission(user.userId, organizationId, 'VACANCY_MANAGE'))) {
      const other = Object.entries(dto).filter(([k, v]) => v !== undefined && k !== 'requiredSkills').map(([k]) => k);
      if (other.length) throw new ForbiddenException({ code: 'FORBIDDEN', field: other[0], message: `Only requiredSkills can be changed without VACANCY_MANAGE (got ${other.join(', ')}).` });
      await assertJobOwnerOrManager(this.prisma, organizationId, id, user.userId);
    }
    const vacancy = await this.prisma.vacancy.findUnique({
      where: { id },
      include: { position: true },
    });
    if (!vacancy || vacancy.organizationId !== organizationId) {
      throw new NotFoundException(`Vacancy ${id} was not found.`);
    }

    if (dto.approvedHeadcount !== undefined && dto.approvedHeadcount < vacancy.joinedHeadcount) {
      const openApplications = await this.prisma.application.count({ where: { vacancyId: id, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } } });
      const impact = capacityReductionImpact({ current: vacancy.approvedHeadcount, next: dto.approvedHeadcount, joined: vacancy.joinedHeadcount, openApplications });
      throw new BadRequestException({ code: 'SEATS_BELOW_JOINED', field: 'approvedHeadcount', message: impact.message, joined: vacancy.joinedHeadcount });
    }

    await this.prisma.$transaction(async (tx) => {
      const normalizedRequiredSkills = dto.requiredSkills !== undefined
        ? this.masterData
          ? await this.masterData.syncSkillsInTransaction(tx, organizationId, dto.requiredSkills)
          : uniqueCatalogNames(dto.requiredSkills)
        : undefined;
      if (
        dto.approvedHeadcount !== undefined ||
        dto.location !== undefined ||
        dto.department !== undefined ||
        dto.jobSummary !== undefined ||
        dto.description !== undefined ||
        dto.responsibilities !== undefined ||
        dto.qualifications !== undefined ||
        dto.benefits !== undefined ||
        dto.targetStartDate !== undefined ||
        dto.requiredSkills !== undefined ||
        dto.minExperienceYears !== undefined
      ) {
        await tx.vacancy.update({
          where: { id },
          data: {
            ...(dto.approvedHeadcount !== undefined ? { approvedHeadcount: dto.approvedHeadcount } : {}),
            ...(dto.location !== undefined ? { location: dto.location } : {}),
            ...(dto.department !== undefined ? { department: dto.department } : {}),
            ...(dto.jobSummary !== undefined ? { jobSummary: dto.jobSummary } : {}),
            ...(dto.description !== undefined ? { description: dto.description } : {}),
            ...(dto.responsibilities !== undefined ? { responsibilities: dto.responsibilities } : {}),
            ...(dto.qualifications !== undefined ? { qualifications: dto.qualifications } : {}),
            ...(dto.benefits !== undefined ? { benefits: dto.benefits } : {}),
            ...(normalizedRequiredSkills !== undefined ? { requiredSkills: normalizedRequiredSkills } : {}),
            ...(dto.minExperienceYears !== undefined ? { minExperienceYears: dto.minExperienceYears } : {}),
            ...(dto.targetStartDate !== undefined
              ? { targetStartDate: dto.targetStartDate ? new Date(dto.targetStartDate) : null }
              : {}),
          },
        });
      }

      if (dto.title !== undefined) {
        const cleanTitle = normalizeCatalogText(dto.title);
        if (!cleanTitle) {
          throw new BadRequestException('Position title is required.');
        }
        if (typeof tx.position.findMany === 'function') {
          const others = await tx.position.findMany({
            where: { organizationId, id: { not: vacancy.positionId } },
            select: { id: true, title: true },
          });
          if (others.some((p) => catalogKey(p.title) === catalogKey(cleanTitle))) {
            throw new ConflictException('Position title already exists in this organization.');
          }
        }
        await tx.position.update({
          where: { id: vacancy.positionId },
          data: { title: cleanTitle },
        });
      }
    });

    const detail = await this.getVacancyDetailFull(organizationId, id, user);
    return detail!;
  }

  /**
   * B2 (v2 §3): no delete for anyone, including Admin. DELETE /vacancies/:id
   * deactivates the job (status Closed; Cancelled is a requisition-only
   * state per v2 §3) and cancels its requisition when that is still open. Assignments, approvals and history are kept.
   */
  async deleteVacancy(
    id: string,
    organizationId: string,
    user?: AuthUser,
    body: { reason?: string | null; note?: string | null } = {},
  ): Promise<{ id: string; deactivated: true; status: 'Closed' }> {
    // Deactivation follows the same manager scope as a close from the job board.
    await this.assertJobExists(organizationId, id);
    // B2R-2: an Administrator's DELETE is the audited override: a close reason from master data
    // ("Other" + note) is required and an ADMIN_OVERRIDE audit row is written with the close.
    const adminOverride = Boolean(user?.roleCodes?.includes('ADMINISTRATOR'));
    if (!adminOverride && user) await assertJobOwnerOrManager(this.prisma, organizationId, id, user.userId, user.roleCodes ?? []);
    // Every DELETE needs a close reason from master data ("Other" + note),
    // checked after authorization like close. It goes to status history and the audit entry.
    const raw = body.reason?.trim() ?? '';
    if (!raw) throw new BadRequestException({ code: 'REASON_REQUIRED', field: 'reason', message: 'A close reason is required to deactivate a job.' });
    const closeReason = await resolveJobStatusReason(this.prisma, organizationId, 'close-reasons', raw, body.note);
    const vacancy = await this.prisma.vacancy.findFirst({
      where: { id, organizationId },
      select: { id: true, status: true, vacancyRequestId: true },
    });
    if (!vacancy) {
      throw new NotFoundException(`Vacancy ${id} was not found.`);
    }

    const openApplications = await this.prisma.application.count({
      where: { vacancyId: id, stage: { notIn: ['Joined', 'Rejected', 'Withdrawn'] } },
    });
    if (openApplications > 0) {
      throw new ConflictException({
        code: 'JOB_HAS_OPEN_APPLICATIONS',
        message: `This job has ${openApplications} open application(s). Close or move them before deactivating the job.`,
        counts: { openApplications },
      });
    }

    if (vacancy.status !== 'Closed') {
      await this.prisma.$transaction(async (transaction) => {
        if (!adminOverride && user) await assertJobOwnerOrManager(transaction, organizationId, id, user.userId, user.roleCodes ?? []);
        await writeJobStatus(transaction, vacancy, 'Closed', closeReason, user?.userId ?? null, { holdUntil: null });
        await transaction.auditLog.create({ data: {
          action: adminOverride ? 'ADMIN_OVERRIDE' : 'VACANCY_CLOSE', actorUserId: user?.userId ?? null, organizationId, entityType: 'Vacancy', entityId: id, result: 'Success', reason: closeReason,
          beforeData: { action: 'job.close', via: 'DELETE', status: vacancy.status }, afterData: { action: 'job.close', via: 'DELETE', status: 'Closed' },
        } });
        await transaction.vacancyRequest.updateMany({
          where: { id: vacancy.vacancyRequestId, status: { notIn: ['Cancelled', 'Rejected'] } },
          data: { status: 'Cancelled' },
        });
      });
    }

    return { id, deactivated: true, status: 'Closed' };
  }

  async updateVacancyBlocker(
    id: string,
    organizationId: string,
    dto: { reason?: string | null; ownerId?: string | null; nextAction?: string | null; targetDate?: string | null },
    user?: AuthUser,
  ): Promise<Vacancy> {
    await this.assertVacancyVisible(organizationId, id, user);
    if (!user) throw new ForbiddenException('Only the job owner or their manager can update a job blocker.');
    await assertJobOwnerOrManager(this.prisma, organizationId, id, user.userId);
    const reason = dto.reason?.trim() || null;
    if (dto.ownerId) {
      await this.repository.ensureUserInOrganization(organizationId, dto.ownerId);
    }
    await this.prisma.vacancy.update({
      where: { id },
      data: {
        blockerReason: reason,
        blockerOwnerId: reason ? (dto.ownerId ?? user.userId) : null,
        blockerNextAction: reason ? (dto.nextAction?.trim() || null) : null,
        blockerTargetDate: reason && dto.targetDate ? new Date(`${dto.targetDate.slice(0, 10)}T00:00:00Z`) : null,
        blockerUpdatedAt: new Date(),
      },
    });
    const updated = await this.repository.getVacancy(organizationId, id);
    if (!updated) throw new NotFoundException(`Vacancy ${id} was not found.`);
    return updated;
  }

  /** 404 unless the job exists in this organization. */
  private async assertJobExists(organizationId: string, id: string): Promise<void> {
    if (!(await this.prisma.vacancy.findFirst({ where: { id, organizationId }, select: { id: true } }))) throw new NotFoundException(`Vacancy ${id} was not found.`);
  }

  private async assertVacancyVisible(organizationId: string, id: string, user?: AuthUser): Promise<void> {
    const level = await this.vacancyAccessLevel(organizationId, id, user);
    if (level === 'none') throw new NotFoundException(`Vacancy ${id} was not found.`);
    if (level === 'redacted') {
      throw new ForbiddenException({ code: 'JOB_NOT_OWNED', message: 'Access denied: this job belongs to another owner.' });
    }
  }

  /** 'full' | 'redacted' (another owner's job in scope) | 'none' (out of scope). */
  private async vacancyAccessLevel(organizationId: string, id: string, user?: AuthUser): Promise<'full' | 'redacted' | 'none'> {
    if (!user || !this.accessControl) return 'full';
    const [scopeWhere, fullWhere] = await Promise.all([
      this.accessControl.getVacancyScopeWhere(user),
      this.accessControl.getVacancyVisibilityWhere(user),
    ]);
    const inScope = await this.prisma.vacancy.findFirst({ where: { AND: [{ id, organizationId }, scopeWhere] }, select: { id: true } });
    if (!inScope) return 'none';
    const full = await this.prisma.vacancy.findFirst({ where: { AND: [{ id }, fullWhere] }, select: { id: true } });
    return full ? 'full' : 'redacted';
  }
}

function reviewedJobCriteria(input: ReviewedJobRequirementsDto, current?: JdCriteriaDefinition): JdCriteriaDefinition {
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

const ACTIVE_REQUEST_EDIT_FIELDS = new Set<string>([
  'positionId', 'departmentId', 'sharedDepartmentIds', 'criticality', 'targetStartDate',
  'qualifications', 'justification', 'nationalityPreference',
]);

/** B2: jobs in these states are deactivated (hidden from default lists). */
const INACTIVE_JOB_STATUSES: string[] = ['Closed', 'Cancelled'];

function createPipelineCounts(): Record<ApplicationStage, number> {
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
function primaryRecruiterOf(r: { assignedEmployee: { id: string; displayName: string } | null; vacancy: { assignments: Array<{ user: { id: string; displayName: string } }> } | null }): { id: string; name: string } | null {
  const owner = r.vacancy?.assignments[0]?.user ?? r.assignedEmployee;
  return owner ? { id: owner.id, name: owner.displayName } : null;
}
