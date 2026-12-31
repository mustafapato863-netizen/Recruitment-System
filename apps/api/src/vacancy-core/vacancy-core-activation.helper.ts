import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { VacancyRequest, VacancyRequestActionResult } from '@recruitflow/contracts';
import type { Prisma } from '@recruitflow/database';
import type { PrismaService } from '../database/prisma.service';
import { HAS_VACANCY_OWNER } from '../common/schema-features';
import type { VacancyCoreRepository } from './vacancy-core.repository';
import type { VacancyRequestActionDto } from './vacancy-core.dto';
import { buildCancellationImpact, type CancellationImpact } from './commitment-impact';
import {
  CLOSED_APPLICATION_STAGES,
  REQUISITION_CANCELLED_REASON,
  assertEligibleAssignee,
  assertJobOwnerOrManager,
  resolveJobStatusReason,
  writeJobStatus,
} from './vacancy-lifecycle';

export interface NotifyPayload {
  organizationId: string;
  recipientUserId: string;
  type: string;
  title: string;
  message: string;
  entityType?: string;
  entityId?: string;
}

export interface RequestLifecycleDeps {
  prisma: PrismaService;
  repository: VacancyCoreRepository;
  requireRequest: (id: string, organizationId: string) => Promise<VacancyRequest>;
  isRequesterOrManager: (requesterId: string, actorUserId: string | null) => Promise<boolean>;
  isInReportingTree: (organizationId: string, managerId: string, targetUserId: string | null | undefined) => Promise<boolean>;
  holdsPermission: (userId: string, organizationId: string, code: string) => Promise<boolean>;
  validateRequestPlan: (request: VacancyRequest, requireReviewedCriteria: boolean) => void;
  assertAssigneeInTree: (organizationId: string, managerId: string, assigneeId: string) => Promise<void>;
  notifyVacancyOpening: (tx: Prisma.TransactionClient, organizationId: string, vacancyId: string, reopened: boolean, excludeUserId?: string) => Promise<void>;
  findActiveRoleUserIds: (organizationId: string, roleCode: string) => Promise<string[]>;
  notify: (input: NotifyPayload) => Promise<void>;
}

export async function queryCancellationImpact(
  prisma: Pick<Prisma.TransactionClient, 'interview' | 'offer' | 'hiringCase' | 'application'>,
  organizationId: string,
  vacancyId: string,
): Promise<CancellationImpact> {
  const [interviews, offers, joining, activeApplications, joinedApplications] = await Promise.all([
    prisma.interview.findMany({
      where: { organizationId, application: { vacancyId } },
      select: { id: true, title: true, status: true, applicationId: true },
    }),
    prisma.offer.findMany({
      where: { organizationId, application: { vacancyId, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } } },
      select: { id: true, offerCode: true, status: true, applicationId: true },
    }),
    prisma.hiringCase.findMany({
      where: { organizationId, application: { vacancyId } },
      select: {
        id: true, status: true, applicationId: true,
        application: { select: { candidate: { select: { firstName: true, lastName: true } } } },
      },
    }),
    prisma.application.count({ where: { vacancyId, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } } }),
    prisma.application.count({ where: { vacancyId, stage: 'Joined' } }),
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

async function assertNoCancellationCommitments(
  prisma: Pick<Prisma.TransactionClient, 'interview' | 'offer' | 'hiringCase' | 'application'>,
  organizationId: string,
  vacancyId: string,
): Promise<void> {
  const impact = await queryCancellationImpact(prisma, organizationId, vacancyId);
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

export async function cancelVacancyRequest(
  deps: RequestLifecycleDeps,
  id: string,
  organizationId: string,
  actorUserId: string,
  reason?: string | null,
  note?: string | null,
  actorRoleCodes: string[] = [],
): Promise<VacancyRequestActionResult & { rejectedApplications?: number; closedJob?: boolean }> {
  const { prisma, repository, requireRequest } = deps;
  const request = await requireRequest(id, organizationId);
  if (request.status === 'Cancelled') return { request, idempotent: true };
  if (request.status === 'Rejected') {
    throw new ConflictException(`Request ${request.requestCode} cannot be cancelled from ${request.status}.`);
  }
  const jobPreview = await prisma.vacancy.findUnique({ where: { vacancyRequestId: id }, select: { id: true, status: true } });
  const isAdministrator = actorRoleCodes.includes('ADMINISTRATOR');
  if (jobPreview && !isAdministrator) {
    await assertJobOwnerOrManager(prisma, organizationId, jobPreview.id, actorUserId, actorRoleCodes);
  }
  if (!reason?.trim()) throw new BadRequestException({ code: 'REASON_REQUIRED', field: 'reason', message: 'A close reason is required to cancel a requisition.' });
  const cancelReason = await resolveJobStatusReason(prisma, organizationId, 'close-reasons', reason, note);

  if (jobPreview) {
    await assertNoCancellationCommitments(prisma, organizationId, jobPreview.id);
  }

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.vacancyRequest.findUniqueOrThrow({ where: { id }, select: { status: true, approvalRevision: true } });
    if (current.status === 'Cancelled') return { idempotent: true, rejected: 0, closed: false };
    const job = await tx.vacancy.findUnique({ where: { vacancyRequestId: id }, select: { id: true, status: true } });
    if (current.status === 'Rejected') throw new ConflictException('A rejected requisition cannot be cancelled.');
    if (job && !isAdministrator) {
      await assertJobOwnerOrManager(tx, organizationId, job.id, actorUserId, actorRoleCodes);
    }
    if (job) await assertNoCancellationCommitments(tx, organizationId, job.id);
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
    if (job) {
      if (job.status !== 'Closed') closed = await writeJobStatus(tx, job, 'Closed', cancelReason, actorUserId, { holdUntil: null });
      const live = await tx.application.findMany({
        where: { vacancyId: job.id, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } },
        select: { id: true, stage: true },
      });
      for (const application of live) {
        const updated = await tx.application.updateMany({
          where: { id: application.id, organizationId, vacancyId: job.id, stage: application.stage },
          data: { stage: 'Rejected', rejectionReason: REQUISITION_CANCELLED_REASON, version: { increment: 1 } },
        });
        if (updated.count !== 1) throw new ConflictException('An application changed during cancellation. Refresh and retry.');
        await tx.applicationStatusHistory.create({
          data: { applicationId: application.id, fromStage: application.stage, toStage: 'Rejected', changedById: actorUserId, reason: REQUISITION_CANCELLED_REASON },
        });
      }
      rejected = live.length;
    }
    return { idempotent: false, rejected, closed };
  });

  const saved = await requireRequest(id, organizationId);
  const vacancy = await repository.getVacancyByRequestId(organizationId, id);
  return {
    request: saved,
    ...(vacancy ? { vacancy } : {}),
    idempotent: result.idempotent,
    rejectedApplications: result.rejected,
    closedJob: result.closed,
  };
}

export async function activateVacancyRequest(
  deps: RequestLifecycleDeps,
  id: string,
  organizationId: string,
  actorUserId: string | null,
  input: { assignedEmployeeId?: string | null },
): Promise<VacancyRequestActionResult> {
  const {
    prisma, repository, requireRequest, isRequesterOrManager,
    holdsPermission, validateRequestPlan, assertAssigneeInTree, notifyVacancyOpening, notify,
  } = deps;
  const request = await requireRequest(id, organizationId);
  if (request.status === 'Cancelled') {
    throw new ConflictException({ code: 'REQUISITION_CANCELLED', message: `Request ${request.requestCode} is Cancelled and cannot be activated.` });
  }
  const existingVacancy = await repository.getVacancyByRequestId(organizationId, id);
  if (request.status === 'Converted to Vacancy' && existingVacancy) {
    return { request, vacancy: existingVacancy, idempotent: true };
  }
  const fromDraft = request.status === 'Draft';
  if (fromDraft && !(await isRequesterOrManager(request.requesterId, actorUserId))) {
    throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only the requesting Manager (or their manager) can activate a Draft requisition.' });
  }
  if (request.status === 'Changes Requested' || request.status === 'Pending Approval') {
    throw new ConflictException({ code: 'REQUISITION_NOT_APPROVED', message: `Request ${request.requestCode} is ${request.status}; resubmit it and get it approved before activating.` });
  }
  if (request.status === 'Approved' && actorUserId && !(await isRequesterOrManager(request.requesterId, actorUserId)) && !(await holdsPermission(actorUserId, organizationId, 'VACANCY_MANAGE'))) {
    throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Only the requesting Manager (or their manager) or a VACANCY_MANAGE holder can activate this requisition.' });
  }
  if (request.status !== 'Approved' && !fromDraft) {
    throw new ConflictException(`Request ${request.requestCode} must be a Draft or Approved to activate.`);
  }
  if (!request.targetFillDate) {
    throw new BadRequestException({ code: 'DUE_DATE_REQUIRED', field: 'targetFillDate', message: `Request ${request.requestCode} needs a due date before activation.` });
  }
  validateRequestPlan(request, true);
  const assigneeId = input.assignedEmployeeId ?? request.assignedEmployeeId ?? null;
  if (!assigneeId) {
    throw new BadRequestException({ code: 'ASSIGNEE_REQUIRED', field: 'assignedEmployeeId', message: `Request ${request.requestCode} needs an assigned employee before activation.` });
  }

  await assertEligibleAssignee(prisma, organizationId, assigneeId);
  await assertAssigneeInTree(organizationId, request.requesterId, assigneeId);

  const requirements = request.jdCriteria;
  const jobCriteria = requirements ? {
    jdCriteria: requirements as unknown as Prisma.InputJsonValue,
    requiredSkills: (requirements.mustHaveSkills ?? []).map((item) => item.name),
    minExperienceYears: requirements.minExperienceYears ?? null,
  } : {};
  const deferred = request.recruitmentTiming === 'Deferred';
  const vacancyCode = existingVacancy ? null : await repository.nextVacancyCode();
  const vacancyId = await prisma.$transaction(async (tx) => {
    await assertEligibleAssignee(tx, organizationId, assigneeId);
    const now = new Date();
    let jobId: string;
    if (existingVacancy) {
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
    if (!deferred) await notifyVacancyOpening(tx, organizationId, jobId, false, assigneeId);
    return jobId;
  });

  const savedRequest = await requireRequest(id, organizationId);
  const vacancy = await repository.getVacancy(organizationId, vacancyId);
  if (request.requesterId !== actorUserId) {
    await notify({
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

export async function decideVacancyRequest(
  deps: RequestLifecycleDeps,
  id: string,
  organizationId: string,
  actorUserId: string,
  actorRoleCodes: string[],
  outcome: 'Approved' | 'Changes Requested' | 'Rejected',
  action: VacancyRequestActionDto,
): Promise<VacancyRequest> {
  const { repository, requireRequest, isInReportingTree, findActiveRoleUserIds, notify } = deps;
  const request = await requireRequest(id, organizationId);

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
    isAuthorized = approval.assigneeUserId === actorUserId || isAdmin;
  } else if (approval.roleCode === 'HIRING_MANAGER' && !isAdmin) {
    isAuthorized =
      actorRoleCodes.includes('HIRING_MANAGER') &&
      (await isInReportingTree(organizationId, actorUserId, request.requesterId));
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

  const savedRequest = await repository.saveRequest(request, approval.id);

  if (request.requesterId !== actorUserId) {
    const outcomeCopy =
      outcome === 'Approved'
        ? 'was approved'
        : outcome === 'Rejected'
          ? 'was rejected'
          : 'had changes requested';
    await notify({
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
      const nextRoleUserIds = await findActiveRoleUserIds(organizationId, pendingStep.roleCode);
      for (const recipientUserId of nextRoleUserIds) {
        if (recipientUserId === actorUserId) continue;
        await notify({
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
