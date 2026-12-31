import { pipelineSteps } from '../pipeline-settings/pipeline-steps';
import { buildTargetChip, hiringPriority, vacancyRequestStatusLabel } from '@recruitflow/contracts';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@recruitflow/database';
import { PrismaService } from '../database/prisma.service';
import type {
  CreateVacancyRequestInput,
  JdCriteriaDefinition,
  Vacancy,
  VacancyAssignment,
  VacancyCoreContext,
  VacancyDetailView,
  VacancyRequest,
  VacancyRequestApproval,
} from '@recruitflow/contracts';
import { requisitionDepartmentSelect, sharedDepartmentsUpdate, vacancyDepartmentNames, type VacancyCoreRepository } from './vacancy-core.repository';
import { lockVacancyLifecycleByRequest } from './vacancy-lifecycle-lock.helper';

const requestInclude = {
  approvals: true,
  replacedEmployee: { select: { id: true, displayName: true } },
  vacancy: { select: { joinedHeadcount: true } },
  ...requisitionDepartmentSelect,
} as const;

type RequestWithApprovals = Prisma.VacancyRequestGetPayload<{ include: typeof requestInclude }>;

const chipRequestSelect = {
  select: { requestedHeadcount: true, targetFillDate: true, criticality: true, ...requisitionDepartmentSelect },
} as const;
type JobRequisition = Prisma.VacancyRequestGetPayload<typeof chipRequestSelect>;

const holdHistoryInclude = {
  where: { toStatus: 'On Hold', OR: [{ fromStatus: null }, { fromStatus: { not: 'On Hold' } }] },
  orderBy: { createdAt: 'desc' },
  take: 1,
  select: { createdAt: true },
} satisfies Prisma.VacancyStatusHistoryFindManyArgs;

type VacancyWithAssignments = Prisma.VacancyGetPayload<{
  include: {
    assignments: {
      include: { user: { select: { id: true, displayName: true } } };
    };
    position: true;
    branch: true;
  };
}> & {
  statusHistory?: Array<{ createdAt: Date }>;
};

type ApprovalRecord = Prisma.VacancyRequestApprovalGetPayload<{}>;
type AssignmentRecord = Prisma.VacancyAssignmentGetPayload<{
  include: { user: { select: { id: true, displayName: true } } };
}>;

const assignmentInclude = {
  user: { select: { id: true, displayName: true } },
} as const;

@Injectable()
export class PrismaVacancyCoreRepository implements VacancyCoreRepository {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
  ) {}

  async getContext(organizationId?: string, requesterUserId?: string): Promise<VacancyCoreContext> {
    const organization = organizationId
      ? await this.prisma.organization.findUnique({ where: { id: organizationId } })
      : await this.prisma.organization.findFirst({ orderBy: { createdAt: 'asc' } });

    if (!organization) {
      throw new Error(
        'Prisma vacancy context is empty. Seed an organization before using the Prisma adapter.',
      );
    }

    const [branch, position, requester, allBranches, allPositions, departments] = await Promise.all([
      this.prisma.branch.findFirst({
        where: { organizationId: organization.id, status: 'Active' },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.position.findFirst({
        where: { organizationId: organization.id, status: 'Active' },
        orderBy: { createdAt: 'asc' },
      }),
      requesterUserId
        ? this.prisma.user.findUnique({ where: { id: requesterUserId } })
        : this.prisma.user.findFirst({
            where: { organizationId: organization.id, status: 'Active' },
            orderBy: { createdAt: 'asc' },
          }),
      this.prisma.branch.findMany({
        where: { organizationId: organization.id, status: 'Active' },
        orderBy: { name: 'asc' },
      }),
      this.prisma.position.findMany({
        where: { organizationId: organization.id, status: 'Active' },
        orderBy: { title: 'asc' },
      }),
      this.prisma.masterDataValue.findMany({
        where: { organizationId: organization.id, category: 'departments', status: 'Active' },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
    ]);

    if (!requester) {
      throw new Error(
        'Prisma vacancy context requires an active requester user.',
      );
    }

    return {
      organization: { id: organization.id, name: organization.name },
      branch: branch ? { id: branch.id, name: branch.name } : null,
      position: position ? { id: position.id, title: position.title } : null,
      requester: { id: requester.id, displayName: requester.displayName },
      branches: allBranches.map((b) => ({ id: b.id, name: b.name })),
      positions: allPositions.map((p) => ({ id: p.id, title: p.title })),
      departments,
    };
  }

  async listRequests(organizationId: string): Promise<VacancyRequest[]> {
    const requests = await this.prisma.vacancyRequest.findMany({
      where: { organizationId },
      include: requestInclude,
      orderBy: { createdAt: 'desc' },
    });

    return requests.map((request) => this.toVacancyRequest(request));
  }

  async getRequest(organizationId: string, id: string): Promise<VacancyRequest | null> {
    const request = await this.prisma.vacancyRequest.findUnique({
      where: { id },
      include: requestInclude,
    });

    return request && request.organizationId === organizationId ? this.toVacancyRequest(request) : null;
  }

  async saveRequest(request: VacancyRequest, pendingApprovalId?: string, reviewedCriteria?: JdCriteriaDefinition, sharedDepartmentIds?: string[]): Promise<VacancyRequest> {
    await this.assertRequestReferences(request);
    return this.prisma.$transaction(async (transaction) => {
      await lockVacancyLifecycleByRequest(transaction, request.organizationId, request.id);
      const current = await transaction.vacancyRequest.findFirst({
        where: { id: request.id, organizationId: request.organizationId },
        select: { status: true, approvalRevision: true },
      });
      if (pendingApprovalId) {
        if (!current || current.status !== 'Pending Approval' || current.approvalRevision !== request.approvalRevision) {
          throw new ConflictException({ code: 'APPROVAL_ALREADY_DECIDED', message: 'This approval is no longer pending.' });
        }
        const decision = request.approvals.find((approval) => approval.id === pendingApprovalId)!;
        const claimed = await transaction.vacancyRequestApproval.updateMany({
          where: { id: pendingApprovalId, vacancyRequestId: request.id, revision: request.approvalRevision, status: 'Pending' },
          data: { status: decision.status },
        });
        if (claimed.count !== 1) {
          throw new ConflictException({ code: 'APPROVAL_ALREADY_DECIDED', message: 'This approval has already been decided.' });
        }
      } else if (current && (current.status === 'Cancelled' || current.status === 'Rejected') && current.status !== request.status) {
        throw new ConflictException({ code: 'REQUISITION_CHANGED', message: `Request ${request.requestCode} is already ${current.status}.` });
      }
      return this.saveRequestInTransaction(transaction, request, reviewedCriteria, sharedDepartmentIds);
    });
  }

  async saveRequestAndVacancy(
    request: VacancyRequest,
    vacancy: Vacancy,
  ): Promise<void> {
    await this.assertRequestReferences(request);
    await this.prisma.$transaction(async (transaction) => {
      await this.saveRequestInTransaction(transaction, request);
      await this.upsertVacancy(transaction, vacancy);
    });
  }

  async createRequest(input: CreateVacancyRequestInput): Promise<VacancyRequest> {
    const [branch, position, requester, replacedEmployee] = await Promise.all([
      this.prisma.branch.findFirst({
        where: { id: input.branchId, organizationId: input.organizationId, status: 'Active' },
        select: { id: true },
      }),
      this.prisma.position.findFirst({
        where: { id: input.positionId, organizationId: input.organizationId, status: 'Active' },
        select: { id: true },
      }),
      this.prisma.user.findFirst({
        where: { id: input.requesterId, organizationId: input.organizationId, status: 'Active' },
        select: { id: true },
      }),
      // Meeting notes 2026-11-25 (item 1): replaced employee must belong to the org.
      input.replacedEmployeeId
        ? this.prisma.user.findFirst({
            where: { id: input.replacedEmployeeId, organizationId: input.organizationId, status: 'Active' },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);

    if (!branch || !position || !requester || (input.replacedEmployeeId && !replacedEmployee)) {
      throw new BadRequestException('Vacancy request references data outside the current organization.');
    }

    const requestCode = await this.nextBusinessCode('VR');
    const request = await this.prisma.vacancyRequest.create({
      data: {
        id: randomUUID(),
        organizationId: input.organizationId,
        branchId: input.branchId,
        positionId: input.positionId,
        requesterId: input.requesterId,
        requestCode,
        status: 'Draft',
        requestedHeadcount: input.requestedHeadcount,
        employmentType: input.employmentType ?? null,
        openingType: input.openingType ?? 'New position',
        replacedEmployeeId: input.replacedEmployeeId ?? null,
        replacedEmployeeName: input.replacedEmployeeName ?? null,
        nationalityPreference: input.nationalityPreference ?? [],
        reason: input.reason ?? null,
        budgetStatus: input.budgetStatus ?? null,
        budgetMin: input.budgetMin ?? null,
        budgetMax: input.budgetMax ?? null,
        budgetCurrency: input.budgetCurrency ?? null,
        budgetPeriod: input.budgetPeriod ?? null,
        criticality: input.criticality ?? null,
        targetStartDate: toDate(input.targetStartDate),
        targetFillDate: toDate(input.targetFillDate),
        recruitmentTiming: input.recruitmentTiming ?? null,
        plannedOpenDate: toDate(input.plannedOpenDate),
        justification: input.justification ?? null,
        jobSummary: input.jobSummary ?? null,
        description: input.description ?? null,
        responsibilities: input.responsibilities ?? null,
        qualifications: input.qualifications ?? null,
        ...(input.jdCriteria ? { jdCriteria: input.jdCriteria as unknown as Prisma.InputJsonValue } : {}),
        benefits: input.benefits ?? null,
        gradeId: input.gradeId ?? null,
        departmentId: input.departmentId ?? null,
        ...(input.sharedDepartmentIds?.length ? {
          sharedDepartments: { createMany: { data: input.sharedDepartmentIds.map((departmentId) => ({ departmentId })) } },
        } : {}),
        assignedEmployeeId: input.assignedEmployeeId ?? null,
        submittedAt: null,
        submittedById: null,
        approvalRevision: 1,
      },
      include: requestInclude,
    });

    return this.toVacancyRequest(request);
  }

  async listVacancies(organizationId: string): Promise<Vacancy[]> {
    const vacancies = await this.prisma.vacancy.findMany({
      where: { organizationId },
      include: { assignments: { include: assignmentInclude }, position: true, branch: true, vacancyRequest: chipRequestSelect, blockerOwner: { select: { displayName: true } }, statusHistory: holdHistoryInclude },
      orderBy: { createdAt: 'desc' },
    });

    return vacancies.map((vacancy) => this.toVacancy(vacancy));
  }

  async getVacancyByRequestId(organizationId: string, requestId: string): Promise<Vacancy | null> {
    const vacancy = await this.prisma.vacancy.findUnique({
      where: { vacancyRequestId: requestId },
      include: { assignments: { include: assignmentInclude }, position: true, branch: true, vacancyRequest: chipRequestSelect, blockerOwner: { select: { displayName: true } }, statusHistory: holdHistoryInclude },
    });

    return vacancy && vacancy.organizationId === organizationId ? this.toVacancy(vacancy) : null;
  }

  async getVacancy(organizationId: string, id: string): Promise<Vacancy | null> {
    const vacancy = await this.prisma.vacancy.findUnique({
      where: { id },
      include: { assignments: { include: assignmentInclude }, position: true, branch: true, vacancyRequest: chipRequestSelect, blockerOwner: { select: { displayName: true } }, statusHistory: holdHistoryInclude },
    });

    return vacancy && vacancy.organizationId === organizationId ? this.toVacancy(vacancy) : null;
  }

  async saveVacancy(vacancy: Vacancy): Promise<Vacancy> {
    const saved = await this.prisma.$transaction((transaction) =>
      this.upsertVacancy(transaction, vacancy),
    );

    return this.toVacancy(saved);
  }

  async ensureUserInOrganization(organizationId: string, userId: string): Promise<void> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, organizationId, status: 'Active' },
      select: { id: true },
    });
    if (!user) {
      throw new BadRequestException('Assigned user does not belong to the current organization.');
    }
  }

  private async assertRequestReferences(request: VacancyRequest): Promise<void> {
    const [branch, position, requester, replacedEmployee] = await Promise.all([
      this.prisma.branch.findFirst({
        where: { id: request.branchId, organizationId: request.organizationId },
        select: { id: true },
      }),
      this.prisma.position.findFirst({
        where: { id: request.positionId, organizationId: request.organizationId },
        select: { id: true },
      }),
      this.prisma.user.findFirst({
        where: { id: request.requesterId, organizationId: request.organizationId },
        select: { id: true },
      }),
      request.replacedEmployeeId
        ? this.prisma.user.findFirst({
            where: { id: request.replacedEmployeeId, organizationId: request.organizationId },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);

    if (!branch || !position || !requester || (request.replacedEmployeeId && !replacedEmployee)) {
      throw new BadRequestException('Vacancy request references data outside the current organization.');
    }
  }

  async nextVacancyCode(): Promise<string> {
    return this.nextBusinessCode('VAC');
  }

  async getApproverInbox(organizationId: string, userRoleCodes: string[], userId?: string): Promise<VacancyRequest[]> {
    const isAdmin = userRoleCodes.includes('ADMINISTRATOR');
    const requests = await this.prisma.vacancyRequest.findMany({
      where: {
        organizationId,
        status: 'Pending Approval',
        ...(isAdmin
          ? {}
          : {
              approvals: {
                some: {
                  status: 'Pending',
                  OR: [
                    ...(userId ? [{ assigneeUserId: userId }] : []),
                    { assigneeUserId: null, roleCode: { in: userRoleCodes } },
                  ],
                },
              },
            }),
      },
      include: requestInclude,
    });
    // Ticket 16: never show a user their own submitted/requested requisition or one
    // where they already decided an earlier step in the current revision.
    return requests
      .filter((r) => {
        if (userId && (r.requesterId === userId || r.submittedById === userId)) return false;
        if (
          userId &&
          r.approvals.some(
            (a) => a.revision === r.approvalRevision && a.status !== 'Pending' && a.assigneeUserId === userId,
          )
        ) {
          return false;
        }
        return r.approvals.some(
          (a) =>
            a.revision === r.approvalRevision &&
            a.status === 'Pending' &&
            (isAdmin ||
              (userId && a.assigneeUserId === userId) ||
              (a.assigneeUserId === null && userRoleCodes.includes(a.roleCode))),
        );
      })
      .map((r) => this.toVacancyRequest(r));
  }

  async getVacancyDetail(organizationId: string, id: string): Promise<VacancyDetailView | null> {
    const vacancy = await this.prisma.vacancy.findUnique({
      where: { id },
      include: {
        assignments: { include: assignmentInclude },
        vacancyRequest: {
          include: requestInclude,
        },
        organization: true,
        branch: true,
        position: true,
        blockerOwner: { select: { displayName: true } },
        statusHistory: holdHistoryInclude,
      },
    });

    if (!vacancy || vacancy.organizationId !== organizationId) return null;

    const template = await this.prisma.pipelineTemplate.findFirst({
      where: { organizationId, isDefault: true, status: { not: 'Archived' } },
      select: { stages: {
        where: { status: { not: 'Archived' } },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, stageType: true, behaviorCode: true, isHiredStage: true },
      } },
    });
    return {
      ...this.toVacancy(vacancy),
      pipelineStages: pipelineSteps(template?.stages ?? []),
      vacancyRequest: vacancy.vacancyRequest ? this.toVacancyRequest(vacancy.vacancyRequest) : undefined,
      organizationName: vacancy.organization.name,
      organizationCode: vacancy.organization.code,
      branchName: vacancy.branch.name,
      positionTitle: vacancy.position.title,
      funnelCounts: {
        applied: 0,
        screening: 0,
        interviews: 0,
        offer: 0,
        preHire: 0,
        joined: vacancy.joinedHeadcount,
      },
    };
  }

  private async saveRequestInTransaction(
    transaction: Prisma.TransactionClient,
    request: VacancyRequest,
    reviewedCriteria?: JdCriteriaDefinition,
    sharedDepartmentIds?: string[],
  ): Promise<VacancyRequest> {
    await transaction.vacancyRequest.update({
      where: { id: request.id },
      data: {
        organizationId: request.organizationId,
        branchId: request.branchId,
        positionId: request.positionId,
        requesterId: request.requesterId,
        requestCode: request.requestCode,
        status: request.status,
        requestedHeadcount: request.requestedHeadcount,
        employmentType: request.employmentType,
        openingType: request.openingType ?? 'New position',
        replacedEmployeeId: request.replacedEmployeeId ?? null,
        replacedEmployeeName: request.replacedEmployeeName ?? null,
        nationalityPreference: request.nationalityPreference ?? [],
        reason: request.reason,
        budgetStatus: request.budgetStatus,
        budgetMin: request.budgetMin,
        budgetMax: request.budgetMax,
        budgetCurrency: request.budgetCurrency,
        budgetPeriod: request.budgetPeriod ?? null,
        criticality: request.criticality,
        targetStartDate: toDate(request.targetStartDate),
        targetFillDate: toDate(request.targetFillDate),
        recruitmentTiming: request.recruitmentTiming,
        plannedOpenDate: toDate(request.plannedOpenDate),
        justification: request.justification,
        jobSummary: request.jobSummary,
        description: request.description,
        responsibilities: request.responsibilities,
        qualifications: request.qualifications,
        ...(reviewedCriteria ? { jdCriteria: reviewedCriteria as unknown as Prisma.InputJsonValue } : {}),
        benefits: request.benefits,
        ...(request.gradeId !== undefined ? { gradeId: request.gradeId } : {}),
        ...(request.departmentId !== undefined ? { departmentId: request.departmentId } : {}),
        ...(sharedDepartmentIds !== undefined ? {
          sharedDepartments: sharedDepartmentsUpdate(sharedDepartmentIds),
        } : {}),
        ...(request.assignedEmployeeId !== undefined ? { assignedEmployeeId: request.assignedEmployeeId } : {}),
        submittedAt: toDateTime(request.submittedAt),
        ...(request.submittedById !== undefined ? { submittedById: request.submittedById } : {}),
        approvalRevision: request.approvalRevision,
        updatedAt: toDateTime(request.updatedAt) ?? new Date(),
      },
    });

    for (const approval of request.approvals) {
      await transaction.vacancyRequestApproval.upsert({
        where: { id: approval.id },
        create: {
          id: approval.id,
          vacancyRequestId: request.id,
          revision: approval.revision,
          step: approval.step,
          roleCode: approval.roleCode,
          assigneeUserId: approval.assigneeUserId,
          status: approval.status,
          comment: approval.comment,
          decidedAt: toDateTime(approval.decidedAt),
          createdAt: toDateTime(approval.createdAt) ?? new Date(),
        },
        update: {
          revision: approval.revision,
          step: approval.step,
          roleCode: approval.roleCode,
          assigneeUserId: approval.assigneeUserId,
          status: approval.status,
          comment: approval.comment,
          decidedAt: toDateTime(approval.decidedAt),
        },
      });
    }

    const saved = await transaction.vacancyRequest.findUnique({
      where: { id: request.id },
      include: requestInclude,
    });

    if (!saved) {
      throw new Error(`Vacancy request ${request.id} disappeared during save.`);
    }

    return this.toVacancyRequest(saved);
  }

  private async upsertVacancy(
    transaction: Prisma.TransactionClient,
    vacancy: Vacancy,
  ): Promise<VacancyWithAssignments> {
    await transaction.vacancy.upsert({
      where: { id: vacancy.id },
      create: {
        id: vacancy.id,
        organizationId: vacancy.organizationId,
        branchId: vacancy.branchId,
        positionId: vacancy.positionId,
        vacancyRequestId: vacancy.vacancyRequestId,
        vacancyCode: vacancy.vacancyCode,
        status: vacancy.status,
        approvedHeadcount: vacancy.approvedHeadcount,
        joinedHeadcount: vacancy.joinedHeadcount,
        openedAt: toDateTime(vacancy.openedAt),
        targetStartDate: toDate(vacancy.targetStartDate),
        requiredSkills: vacancy.requiredSkills ?? [],
        nationalityPreference: vacancy.nationalityPreference ?? [],
        department: vacancy.department ?? null,
        jobSummary: vacancy.jobSummary ?? null,
        description: vacancy.description ?? null,
        responsibilities: vacancy.responsibilities ?? null,
        qualifications: vacancy.qualifications ?? null,
        benefits: vacancy.benefits ?? null,
        createdAt: toDateTime(vacancy.createdAt) ?? new Date(),
        updatedAt: toDateTime(vacancy.updatedAt) ?? new Date(),
      },
      update: {
        organizationId: vacancy.organizationId,
        branchId: vacancy.branchId,
        positionId: vacancy.positionId,
        vacancyRequestId: vacancy.vacancyRequestId,
        vacancyCode: vacancy.vacancyCode,
        status: vacancy.status,
        approvedHeadcount: vacancy.approvedHeadcount,
        joinedHeadcount: vacancy.joinedHeadcount,
        openedAt: toDateTime(vacancy.openedAt),
        targetStartDate: toDate(vacancy.targetStartDate),
        requiredSkills: vacancy.requiredSkills ?? [],
        nationalityPreference: vacancy.nationalityPreference ?? [],
        department: vacancy.department ?? null,
        jobSummary: vacancy.jobSummary ?? null,
        description: vacancy.description ?? null,
        responsibilities: vacancy.responsibilities ?? null,
        qualifications: vacancy.qualifications ?? null,
        benefits: vacancy.benefits ?? null,
        updatedAt: toDateTime(vacancy.updatedAt) ?? new Date(),
      },
    });

    // Team membership is maintained by the dedicated assignment transaction in
    // VacancyCoreService. Never replay a stale vacancy snapshot here: doing so
    // can silently revoke a concurrent assignment or create duplicate history.

    const saved = await transaction.vacancy.findUnique({
      where: { id: vacancy.id },
      include: { assignments: { include: assignmentInclude }, position: true, branch: true, vacancyRequest: chipRequestSelect, blockerOwner: { select: { displayName: true } } },
    });
    if (!saved) {
      throw new Error(`Vacancy ${vacancy.id} disappeared during save.`);
    }
    return saved;
  }

  private async nextBusinessCode(prefix: 'VR' | 'VAC'): Promise<string> {
    const year = new Date().getUTCFullYear();
    const seq = await this.prisma.codeSequence.upsert({
      where: { key: `${prefix}:${year}` },
      create: { key: `${prefix}:${year}`, lastIssued: 1 },
      update: { lastIssued: { increment: 1 } },
    });
    return `${prefix}-${year}-${String(seq.lastIssued).padStart(3, '0')}`;
  }

  private toVacancyRequest(request: NonNullable<RequestWithApprovals> & { vacancy?: { joinedHeadcount: number } | null }): VacancyRequest {
    return {
      id: request.id,
      organizationId: request.organizationId,
      branchId: request.branchId,
      positionId: request.positionId,
      requesterId: request.requesterId,
      requestCode: request.requestCode,
      status: request.status as VacancyRequest['status'],
      statusLabel: vacancyRequestStatusLabel(request.status),
      targetChip: buildTargetChip({
        title: request.requestCode,
        filled: request.vacancy?.joinedHeadcount ?? 0,
        target: request.requestedHeadcount,
        dueDate: toDateOnlyString(request.targetFillDate),
      }),
      requestedHeadcount: request.requestedHeadcount,
      employmentType: request.employmentType,
      openingType: request.openingType ?? 'New position',
      replacedEmployeeId: request.replacedEmployeeId ?? null,
      replacedEmployee: request.replacedEmployee ? { id: request.replacedEmployee.id, name: request.replacedEmployee.displayName } : null,
      replacedEmployeeName: request.replacedEmployeeName ?? null,
      nationalityPreference: request.nationalityPreference ?? [],
      reason: request.reason,
      budgetStatus: request.budgetStatus,
      budgetMin: request.budgetMin,
      budgetMax: request.budgetMax,
      budgetCurrency: request.budgetCurrency as VacancyRequest['budgetCurrency'],
      budgetPeriod: (request.budgetPeriod as VacancyRequest['budgetPeriod']) ?? null,
      criticality: request.criticality,
      targetStartDate: toDateOnlyString(request.targetStartDate),
      targetFillDate: toDateOnlyString(request.targetFillDate),
      recruitmentTiming: request.recruitmentTiming as VacancyRequest['recruitmentTiming'],
      plannedOpenDate: toDateOnlyString(request.plannedOpenDate),
      justification: request.justification,
      jobSummary: request.jobSummary,
      description: request.description,
      responsibilities: request.responsibilities,
      qualifications: request.qualifications,
      ...(request.jdCriteria ? { jdCriteria: request.jdCriteria as unknown as JdCriteriaDefinition } : {}),
      benefits: request.benefits,
      dueDate: toDateOnlyString(request.targetFillDate),
      gradeId: request.gradeId,
      departmentId: request.departmentId,
      department: request.department,
      sharedDepartmentIds: request.sharedDepartments.map(({ department }) => department.id),
      sharedDepartments: request.sharedDepartments.map(({ department }) => department),
      assignedEmployeeId: request.assignedEmployeeId,
      activatedAt: toIsoString(request.activatedAt),
      cancelledAt: toIsoString(request.cancelledAt),
      cancelReason: request.cancelReason,
      submittedAt: toIsoString(request.submittedAt),
      submittedById: request.submittedById ?? null,
      approvalRevision: request.approvalRevision,
      approvals: request.approvals.map((approval) =>
        this.toApproval(approval),
      ),
      createdAt: request.createdAt.toISOString(),
      updatedAt: request.updatedAt.toISOString(),
    };
  }

  private toApproval(approval: ApprovalRecord): VacancyRequestApproval {
    return {
      id: approval.id,
      revision: approval.revision,
      step: approval.step,
      roleCode: approval.roleCode,
      assigneeUserId: approval.assigneeUserId,
      status: approval.status as VacancyRequestApproval['status'],
      comment: approval.comment,
      decidedAt: toIsoString(approval.decidedAt),
      createdAt: approval.createdAt.toISOString(),
    };
  }

  private toVacancy(vacancy: NonNullable<VacancyWithAssignments> & { vacancyRequest?: JobRequisition | null; blockerOwner?: { displayName: string } | null }): Vacancy {
    const position = vacancy.position
      ? { id: vacancy.position.id, title: vacancy.position.title, code: vacancy.position.code }
      : null;
    const branch = vacancy.branch
      ? { id: vacancy.branch.id, name: vacancy.branch.name, code: vacancy.branch.code }
      : null;

    return {
      id: vacancy.id,
      organizationId: vacancy.organizationId,
      branchId: vacancy.branchId,
      positionId: vacancy.positionId,
      position,
      branch,
      title: position?.title ?? null,
      location: vacancy.location ?? branch?.name ?? null,
      department: vacancy.department ?? vacancy.vacancyRequest?.department?.name ?? null,
      departments: vacancyDepartmentNames(vacancy.department, vacancy.vacancyRequest),
      priority: hiringPriority(vacancy.vacancyRequest?.criticality),
      jobSummary: vacancy.jobSummary,
      description: vacancy.description,
      responsibilities: vacancy.responsibilities,
      qualifications: vacancy.qualifications,
      benefits: vacancy.benefits,
      vacancyRequestId: vacancy.vacancyRequestId,
      vacancyCode: vacancy.vacancyCode,
      status: vacancy.status as Vacancy['status'],
      approvedHeadcount: vacancy.approvedHeadcount,
      joinedHeadcount: vacancy.joinedHeadcount,
      targetChip: buildTargetChip({
        title: position?.title ?? vacancy.vacancyCode,
        filled: vacancy.joinedHeadcount,
        target: vacancy.vacancyRequest?.requestedHeadcount ?? vacancy.approvedHeadcount,
        dueDate: toDateOnlyString(vacancy.vacancyRequest?.targetFillDate ?? null),
      }),
      primaryRecruiterId: vacancy.primaryRecruiterId ?? null,
      openedAt: toIsoString(vacancy.openedAt),
      targetStartDate: toDateOnlyString(vacancy.targetStartDate),
      heldAt: vacancy.status === 'On Hold'
        ? (vacancy.statusHistory?.[0]?.createdAt.toISOString() ?? vacancy.updatedAt.toISOString())
        : null,
      requiredSkills: vacancy.requiredSkills ?? [],
      nationalityPreference: vacancy.nationalityPreference ?? [],
      minExperienceYears: vacancy.minExperienceYears ?? null,
      blockerReason: vacancy.blockerReason ?? null,
      blockerOwnerId: vacancy.blockerOwnerId ?? null,
      blockerOwnerName: vacancy.blockerOwner?.displayName ?? null,
      blockerNextAction: vacancy.blockerNextAction ?? null,
      blockerTargetDate: toDateOnlyString(vacancy.blockerTargetDate),
      blockerUpdatedAt: toIsoString(vacancy.blockerUpdatedAt),
      assignments: vacancy.assignments
        .filter((assignment) => assignment.isActive)
        .map((assignment) => this.toAssignment(assignment)),
      createdAt: vacancy.createdAt.toISOString(),
      updatedAt: vacancy.updatedAt.toISOString(),
    };
  }

  private toAssignment(assignment: AssignmentRecord): VacancyAssignment {
    return {
      id: assignment.id,
      userId: assignment.userId,
      roleCode: assignment.roleCode,
      assignmentKind: assignment.assignmentKind as 'PRIMARY' | 'SUPPORT',
      isActive: assignment.isActive,
      assignedAt: assignment.assignedAt.toISOString(),
      ...(assignment.user
        ? { user: { id: assignment.user.id, displayName: assignment.user.displayName } }
        : {}),
    };
  }
}

function toDate(value: string | null | undefined): Date | null {
  if (!value) {
    return null;
  }

  return value.includes('T')
    ? new Date(value)
    : new Date(`${value}T00:00:00.000Z`);
}

function toDateTime(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null;
}

function toIsoString(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function toDateOnlyString(value: Date | null): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}
