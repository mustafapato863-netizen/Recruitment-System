import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  AuthUser,
  CreateVacancyRequestInput,
  JobWorkQueueItem,
  PaginatedResult,
  RedactedVacancy,
  Vacancy,
  VacancyDetailView,
  VacancyRequest,
  VacancyRequestActionResult,
} from '@recruitflow/contracts';
import type { Prisma } from '@recruitflow/database';
import { findWorldNationality } from '../../../../packages/validation/src/nationalities';
import type {
  AssignTeamMemberDto,
  CreateVacancyRequestDto,
  UpdateVacancyDto,
  UpdateVacancyRequestDto,
  VacancyRequestActionDto,
  VacancyWorkQueueQueryDto,
} from './vacancy-core.dto';
import {
  VACANCY_CORE_REPOSITORY,
  sharedDepartmentsUpdate,
  type VacancyCoreRepository,
} from './vacancy-core.repository';
// Runtime service imports must remain value imports for Nest DI metadata reflection.
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { PrismaService } from '../database/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AccessControlService } from '../access-control/access-control.service';
import { MasterDataService } from '../master-data/master-data.service';
import { WorkflowReadinessService } from '../applications/workflow-readiness.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import { ownedVacancyWhere } from './job-ownership';
import { buildCancellationImpact, capacityReductionImpact, type CancellationImpact } from './commitment-impact';
import {
  ACCEPTING_JOB_STATUSES,
  CLOSED_APPLICATION_STAGES,
  assertEligibleAssignee,
  assertGrade,
  assertDepartment,
  assertJobOwnerOrManager,
  requireReason,
  seatStatus,
  writeJobStatus,
  parseHoldUntil,
  resolveJobStatusReason,
  type JobStatus,
} from './vacancy-lifecycle';
import { lockVacancyLifecycleByRequest, lockVacancyLifecycleByVacancy } from './vacancy-lifecycle-lock.helper';
import { findActiveReason, OTHER_REASON } from '../master-data/reason-lists';
import {
  ACTIVE_REQUEST_EDIT_FIELDS,
  INACTIVE_JOB_STATUSES,
  exportVacanciesWorkbook,
  primaryRecruiterOf,
  queryVacancyWorkQueue,
  redactVacancy,
  reviewedJobCriteria,
} from './vacancy-core-query.helper';
import {
  activateVacancyRequest,
  cancelVacancyRequest,
  decideVacancyRequest,
  queryCancellationImpact,
  type RequestLifecycleDeps,
} from './vacancy-core-activation.helper';
import {
  assignVacancyTeamMember,
  deactivateVacancyRecord,
  updateVacancyRecord,
  type VacancyMutationDeps,
} from './vacancy-core-mutations.helper';

export { redactVacancy };

@Injectable()
export class VacancyCoreService {
  constructor(
    @Inject(VACANCY_CORE_REPOSITORY)
    private readonly repository: VacancyCoreRepository,
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    @Optional() @Inject(AccessControlService) private readonly accessControl?: AccessControlService,
    @Optional() @Inject(MasterDataService) private readonly masterData?: MasterDataService,
    @Optional() @Inject(WorkflowReadinessService) private readonly workflowReadiness?: WorkflowReadinessService,
  ) {}

  async exportExcel(organizationId: string, user?: AuthUser): Promise<Buffer> {
    const access = await this.vacancyAccess(organizationId, user);
    return exportVacanciesWorkbook(this.prisma, this.accessControl, access, organizationId, user);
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
  private async isRequesterOrManager(
    requesterId: string,
    actorUserId: string | null,
    db: Pick<Prisma.TransactionClient, 'user'> = this.prisma,
    organizationId?: string,
  ): Promise<boolean> {
    if (!actorUserId) return false;
    if (requesterId === actorUserId) return true;
    const requester = typeof db.user.findFirst === 'function' && organizationId
      ? await db.user.findFirst({ where: { id: requesterId, organizationId }, select: { managerId: true } })
      : await db.user.findUnique({ where: { id: requesterId }, select: { managerId: true } });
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
    if (input.dueDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)) {
      throw new BadRequestException({ code: 'VALIDATION_FAILED', field: 'dueDate', message: 'dueDate must be YYYY-MM-DD.' });
    }
    if (!(await this.isRequesterOrManager(request.requesterId, actorUserId, this.prisma, organizationId))) {
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only the requesting Manager (or their manager) can change the target.' });
    }
    const toDateOnly = (value: Date | string | null | undefined): string | null => {
      if (!value) return null;
      if (value instanceof Date) return value.toISOString().slice(0, 10);
      return String(value).slice(0, 10);
    };
    const outcome = await this.prisma.$transaction(async (tx) => {
      await lockVacancyLifecycleByRequest(tx, organizationId, id);
      const current = await tx.vacancyRequest.findFirst({
        where: { id, organizationId },
        select: { id: true, requestCode: true, status: true, requesterId: true, requestedHeadcount: true, targetFillDate: true },
      });
      if (!current) throw new NotFoundException(`Vacancy request ${id} was not found.`);
      if (!(await this.isRequesterOrManager(current.requesterId, actorUserId, tx, organizationId))) {
        throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only the requesting Manager (or their manager) can change the target.' });
      }
      const vacancy = await tx.vacancy.findFirst({
        where: { vacancyRequestId: id, organizationId },
        select: { id: true, status: true, approvedHeadcount: true, joinedHeadcount: true },
      });
      if (current.status !== 'Converted to Vacancy' || !vacancy) {
        throw new ConflictException({ code: 'REQUISITION_NOT_ACTIVE', message: `Request ${current.requestCode} is not active yet; edit it instead.` });
      }
      if (![...ACCEPTING_JOB_STATUSES, 'On Hold'].includes(vacancy.status)) {
        throw new ConflictException({
          code: 'JOB_NOT_EDITABLE',
          message: vacancy.status === 'Closed'
            ? 'This job is closed. Its target can no longer be changed.'
            : `This job is ${vacancy.status}. Its target can no longer be changed.`,
        });
      }
      if (input.seats !== undefined && input.seats < vacancy.joinedHeadcount) {
        const openApplications = await tx.application.count({
          where: { organizationId, vacancyId: vacancy.id, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } },
        });
        const impact = capacityReductionImpact({ current: vacancy.approvedHeadcount, next: input.seats, joined: vacancy.joinedHeadcount, openApplications });
        throw new ConflictException({ code: 'SEATS_BELOW_JOINED', message: impact.message, joined: vacancy.joinedHeadcount, counts: { joined: impact.joined, openApplications: impact.openApplications, requested: impact.next } });
      }
      const changes: string[] = [];
      const before = { seats: vacancy.approvedHeadcount, dueDate: toDateOnly(current.targetFillDate) };
      if (input.seats !== undefined && input.seats !== before.seats) changes.push(`seats ${before.seats} -> ${input.seats}`);
      if (input.dueDate !== undefined && input.dueDate !== before.dueDate) changes.push(`due date ${before.dueDate ?? 'none'} -> ${input.dueDate}`);
      if (changes.length) {
        if (input.seats !== undefined) {
          const vacMoved = await tx.vacancy.updateMany({
            where: { id: vacancy.id, organizationId, vacancyRequestId: id, status: vacancy.status, joinedHeadcount: vacancy.joinedHeadcount },
            data: { approvedHeadcount: input.seats },
          });
          if (vacMoved.count !== 1) {
            throw new ConflictException({ code: 'JOB_NOT_EDITABLE', message: 'This job changed while updating its target. Refresh and try again.' });
          }
        }
        const reqMoved = await tx.vacancyRequest.updateMany({
          where: { id, organizationId, status: 'Converted to Vacancy' },
          data: {
            ...(input.seats !== undefined ? { requestedHeadcount: input.seats } : {}),
            ...(input.dueDate !== undefined ? { targetFillDate: new Date(`${input.dueDate}T00:00:00Z`) } : {}),
          },
        });
        if (reqMoved.count !== 1) {
          throw new ConflictException({ code: 'REQUISITION_NOT_ACTIVE', message: 'This requisition changed while updating its target. Refresh and try again.' });
        }
        await tx.vacancyStatusHistory.create({
          data: { vacancyId: vacancy.id, fromStatus: vacancy.status, toStatus: vacancy.status, reason: `Target changed: ${changes.join('; ')}. Reason: ${reason}`, changedById: actorUserId },
        });
        await tx.auditLog.create({
          data: { organizationId, actorUserId, action: 'REQUISITION_TARGET_UPDATE', entityType: 'VacancyRequest', entityId: id, result: 'Success', reason, beforeData: before, afterData: { seats: input.seats ?? before.seats, dueDate: input.dueDate ?? before.dueDate, reason } },
        });
      }
      return { vacancyId: vacancy.id, changed: changes.length > 0 };
    });
    const saved = await this.requireRequest(id, organizationId);
    const job = await this.repository.getVacancy(organizationId, outcome.vacancyId);
    return { request: saved, ...(job ? { vacancy: job } : {}), idempotent: !outcome.changed };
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
    const access = await this.vacancyAccess(organizationId, user);
    return queryVacancyWorkQueue(this.prisma, access, query, user);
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
      await lockVacancyLifecycleByRequest(tx, organizationId, id);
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
  private requestLifecycleDeps(): RequestLifecycleDeps {
    return {
      prisma: this.prisma,
      repository: this.repository,
      requireRequest: (id, orgId) => this.requireRequest(id, orgId),
      isRequesterOrManager: (reqId, actorId) => this.isRequesterOrManager(reqId, actorId),
      isInReportingTree: (orgId, mgrId, targetId) => this.isInReportingTree(orgId, mgrId, targetId),
      holdsPermission: (uid, orgId, code) => this.holdsPermission(uid, orgId, code),
      validateRequestPlan: (req, requireCriteria) => this.validateRequestPlan(req, requireCriteria),
      assertAssigneeInTree: (orgId, mgrId, assigneeId) => this.assertAssigneeInTree(orgId, mgrId, assigneeId),
      notifyVacancyOpening: (tx, orgId, vacId, reopened, excludeId) => this.notifyVacancyOpening(tx, orgId, vacId, reopened, excludeId),
      findActiveRoleUserIds: (orgId, roleCode) => this.findActiveRoleUserIds(orgId, roleCode),
      notify: (input) => this.notify(input),
    };
  }

  async cancelRequest(
    id: string,
    organizationId: string,
    actorUserId: string,
    reason?: string | null,
    note?: string | null,
    actorRoleCodes: string[] = [],
  ): Promise<VacancyRequestActionResult & { rejectedApplications?: number; closedJob?: boolean }> {
    return cancelVacancyRequest(this.requestLifecycleDeps(), id, organizationId, actorUserId, reason, note, actorRoleCodes);
  }

  /**
   * What cancellation would do. Commitments block the close. Joined applications
   * and history are counted so the caller can see they are kept.
   */
  async getCancellationImpact(id: string, organizationId: string): Promise<CancellationImpact> {
    await this.requireRequest(id, organizationId);
    const job = await this.prisma.vacancy.findFirst({ where: { vacancyRequestId: id, organizationId }, select: { id: true } });
    if (!job) {
      return buildCancellationImpact({ interviews: [], offers: [], joining: [], activeApplications: 0, joinedApplications: 0 });
    }
    return queryCancellationImpact(this.prisma, organizationId, job.id);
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
    return activateVacancyRequest(this.requestLifecycleDeps(), id, organizationId, actorUserId, input);
  }

  private async decideRequest(
    id: string,
    organizationId: string,
    actorUserId: string,
    actorRoleCodes: string[],
    outcome: 'Approved' | 'Changes Requested' | 'Rejected',
    action: VacancyRequestActionDto,
  ): Promise<VacancyRequest> {
    return decideVacancyRequest(this.requestLifecycleDeps(), id, organizationId, actorUserId, actorRoleCodes, outcome, action);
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
    if (level !== 'full') {
      return redactVacancy(detail);
    }
    if (
      this.workflowReadiness &&
      typeof (this.prisma as { application?: { findMany?: unknown } }).application?.findMany === 'function'
    ) {
      const openApps = await this.prisma.application.findMany({
        where: { organizationId, vacancyId: id, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } },
        orderBy: { updatedAt: 'desc' },
        take: 1,
        select: { id: true },
      });
      if (openApps[0]?.id) {
        const readiness = await this.workflowReadiness.evaluateForApplication(organizationId, openApps[0].id);
        if (readiness) {
          detail.readinessSummary = this.workflowReadiness.toLightweight(readiness);
        }
      }
    }
    return detail;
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
      await lockVacancyLifecycleByVacancy(tx, organizationId, id);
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
      await writeJobStatus(tx, job, to, text, user.userId, action === 'hold' ? { holdUntil: opts.holdUntil ?? null } : { holdUntil: null }, action === 'hold' ? opts.holdUntil ?? null : null, organizationId);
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

  private mutationDeps(): VacancyMutationDeps {
    return {
      prisma: this.prisma,
      repository: this.repository,
      masterData: this.masterData,
      assertJobExists: (orgId, id) => this.assertJobExists(orgId, id),
      assertVacancyVisible: (orgId, id, user) => this.assertVacancyVisible(orgId, id, user),
      holdsPermission: (uid, orgId, code) => this.holdsPermission(uid, orgId, code),
      getVacancyDetailFull: (orgId, id, user) => this.getVacancyDetailFull(orgId, id, user),
    };
  }

  async assignTeamMember(
    id: string,
    organizationId: string,
    dto: AssignTeamMemberDto,
    user?: AuthUser,
  ): Promise<Vacancy> {
    return assignVacancyTeamMember(this.mutationDeps(), id, organizationId, dto, user);
  }

  async updateVacancy(
    id: string,
    organizationId: string,
    dto: UpdateVacancyDto,
    user?: AuthUser,
  ): Promise<VacancyDetailView> {
    return updateVacancyRecord(this.mutationDeps(), id, organizationId, dto, user);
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
    return deactivateVacancyRecord(this.mutationDeps(), id, organizationId, user, body);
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

