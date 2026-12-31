import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AuthUser, Vacancy, VacancyDetailView } from '@recruitflow/contracts';
import type { PrismaService } from '../database/prisma.service';
import type { MasterDataService } from '../master-data/master-data.service';
import { catalogKey, normalizeCatalogText, uniqueCatalogNames } from '../master-data/catalog-normalization';
import { assertEligibleOwner } from '../common/access/file-access';
import type { VacancyCoreRepository } from './vacancy-core.repository';
import type { AssignTeamMemberDto, UpdateVacancyDto } from './vacancy-core.dto';
import { capacityReductionImpact } from './commitment-impact';
import {
  CLOSED_APPLICATION_STAGES,
  assertJobOwnerOrManager,
  resolveJobStatusReason,
  writeJobStatus,
} from './vacancy-lifecycle';
import { lockVacancyLifecycleByVacancy } from './vacancy-lifecycle-lock.helper';
import { assertNoCancellationCommitments } from './vacancy-core-activation.helper';

export interface VacancyMutationDeps {
  prisma: PrismaService;
  repository: VacancyCoreRepository;
  masterData?: MasterDataService | undefined;
  assertJobExists: (organizationId: string, id: string) => Promise<void>;
  assertVacancyVisible: (organizationId: string, id: string, user?: AuthUser) => Promise<void>;
  holdsPermission: (userId: string, organizationId: string, code: string) => Promise<boolean>;
  getVacancyDetailFull: (organizationId: string, id: string, user?: AuthUser) => Promise<VacancyDetailView>;
}

async function assertReportsToActor(
  prisma: PrismaService,
  organizationId: string,
  actorId: string,
  assigneeId: string,
): Promise<void> {
  if (assigneeId === actorId) return;
  const assignee = await prisma.user.findFirst({
    where: { id: assigneeId, organizationId, status: 'Active' },
    select: { managerId: true },
  });
  let cursor = assignee?.managerId ?? null;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    if (cursor === actorId) return;
    seen.add(cursor);
    const next = await prisma.user.findFirst({
      where: { id: cursor, organizationId },
      select: { managerId: true },
    });
    cursor = next?.managerId ?? null;
  }
  throw new ForbiddenException('Access denied: you can only assign people who report to you.');
}

async function assertAssignmentPermission(
  prisma: PrismaService,
  vacancyId: string,
  organizationId: string,
  dto: AssignTeamMemberDto,
  assignmentKind: string,
  user?: AuthUser,
): Promise<void> {
  if (!user) return;

  const actor = await prisma.user.findUnique({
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
  await assertReportsToActor(prisma, organizationId, user.userId, dto.userId);

  const isAdmin = actor?.userRoles.some((ur) => ur.role.code === 'ADMINISTRATOR');
  const canManage = permissionCodes.has('VACANCY_MANAGE');
  const canAssign = permissionCodes.has('VACANCY_ASSIGN');
  const canReassign = permissionCodes.has('VACANCY_REASSIGN');

  if (assignmentKind !== 'PRIMARY') {
    if (!canAssign && !canManage) {
      throw new ForbiddenException('Assigning supporting vacancy members requires VACANCY_ASSIGN permission.');
    }
    return;
  }

  const currentPrimary = await prisma.vacancyAssignment.findFirst({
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

export async function assignVacancyTeamMember(
  deps: VacancyMutationDeps,
  id: string,
  organizationId: string,
  dto: AssignTeamMemberDto,
  user?: AuthUser,
): Promise<Vacancy> {
  const { prisma, repository, assertVacancyVisible } = deps;
  await assertVacancyVisible(organizationId, id, user);
  const vacancy = await repository.getVacancy(organizationId, id);
  if (!vacancy) {
    throw new NotFoundException(`Vacancy ${id} was not found.`);
  }

  const assignmentKind = dto.assignmentKind ?? 'PRIMARY';
  if (assignmentKind === 'PRIMARY') {
    await assertEligibleOwner(prisma, organizationId, dto.userId);
  }
  await repository.ensureUserInOrganization(organizationId, dto.userId);
  await assertAssignmentPermission(prisma, id, organizationId, dto, assignmentKind, user);
  await prisma.$transaction(async (transaction) => {
    const activeAssignment = await transaction.vacancyAssignment.findFirst({
      where: { vacancyId: id, roleCode: dto.roleCode, assignmentKind, userId: dto.userId, isActive: true },
      select: { userId: true },
    });
    if (activeAssignment) return;

    if (assignmentKind === 'PRIMARY') {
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

  const updated = await repository.getVacancy(organizationId, id);
  if (!updated) throw new NotFoundException(`Vacancy ${id} was not found.`);
  return updated;
}

export async function updateVacancyRecord(
  deps: VacancyMutationDeps,
  id: string,
  organizationId: string,
  dto: UpdateVacancyDto,
  user?: AuthUser,
): Promise<VacancyDetailView> {
  const { prisma, masterData, assertVacancyVisible, holdsPermission, getVacancyDetailFull } = deps;
  await assertVacancyVisible(organizationId, id, user);
  if (user && !(await holdsPermission(user.userId, organizationId, 'VACANCY_MANAGE'))) {
    const other = Object.entries(dto).filter(([k, v]) => v !== undefined && k !== 'requiredSkills').map(([k]) => k);
    if (other.length) throw new ForbiddenException({ code: 'FORBIDDEN', field: other[0], message: `Only requiredSkills can be changed without VACANCY_MANAGE (got ${other.join(', ')}).` });
    await assertJobOwnerOrManager(prisma, organizationId, id, user.userId);
  }
  const vacancy = await prisma.vacancy.findUnique({
    where: { id },
    include: { position: true },
  });
  if (!vacancy || vacancy.organizationId !== organizationId) {
    throw new NotFoundException(`Vacancy ${id} was not found.`);
  }

  if (dto.approvedHeadcount !== undefined && dto.approvedHeadcount < vacancy.joinedHeadcount) {
    const openApplications = await prisma.application.count({ where: { vacancyId: id, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } } });
    const impact = capacityReductionImpact({ current: vacancy.approvedHeadcount, next: dto.approvedHeadcount, joined: vacancy.joinedHeadcount, openApplications });
    throw new BadRequestException({ code: 'SEATS_BELOW_JOINED', field: 'approvedHeadcount', message: impact.message, joined: vacancy.joinedHeadcount });
  }

  await prisma.$transaction(async (tx) => {
    await lockVacancyLifecycleByVacancy(tx, organizationId, id);
    if (dto.approvedHeadcount !== undefined) {
      const lockedVacancy = await tx.vacancy.findFirst({
        where: { id, organizationId },
        select: { id: true, status: true, approvedHeadcount: true, joinedHeadcount: true },
      });
      if (!lockedVacancy) throw new NotFoundException(`Vacancy ${id} was not found.`);
      if (lockedVacancy.status === 'Closed') {
        throw new ConflictException({
          code: 'JOB_NOT_EDITABLE',
          message: 'This job is closed. Its target can no longer be changed.',
        });
      }
      if (dto.approvedHeadcount < lockedVacancy.joinedHeadcount) {
        const openApplications = await tx.application.count({
          where: { organizationId, vacancyId: id, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } },
        });
        const impact = capacityReductionImpact({ current: lockedVacancy.approvedHeadcount, next: dto.approvedHeadcount, joined: lockedVacancy.joinedHeadcount, openApplications });
        throw new BadRequestException({ code: 'SEATS_BELOW_JOINED', field: 'approvedHeadcount', message: impact.message, joined: lockedVacancy.joinedHeadcount });
      }
    }
    const normalizedRequiredSkills = dto.requiredSkills !== undefined
      ? masterData
        ? await masterData.syncSkillsInTransaction(tx, organizationId, dto.requiredSkills)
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

  return getVacancyDetailFull(organizationId, id, user);
}

export async function deactivateVacancyRecord(
  deps: VacancyMutationDeps,
  id: string,
  organizationId: string,
  user?: AuthUser,
  body: { reason?: string | null; note?: string | null } = {},
): Promise<{ id: string; deactivated: true; status: 'Closed' }> {
  const { prisma, assertJobExists } = deps;
  await assertJobExists(organizationId, id);
  const adminOverride = Boolean(user?.roleCodes?.includes('ADMINISTRATOR'));
  if (!adminOverride && user) await assertJobOwnerOrManager(prisma, organizationId, id, user.userId, user.roleCodes ?? []);
  const raw = body.reason?.trim() ?? '';
  if (!raw) throw new BadRequestException({ code: 'REASON_REQUIRED', field: 'reason', message: 'A close reason is required to deactivate a job.' });
  const closeReason = await resolveJobStatusReason(prisma, organizationId, 'close-reasons', raw, body.note);
  const preview = await prisma.vacancy.findFirst({
    where: { id, organizationId },
    select: { id: true, status: true, vacancyRequestId: true },
  });
  if (!preview) {
    throw new NotFoundException(`Vacancy ${id} was not found.`);
  }
  const previewOpenApps = await prisma.application.count({
    where: { organizationId, vacancyId: id, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } },
  });
  if (previewOpenApps > 0) {
    throw new ConflictException({
      code: 'JOB_HAS_OPEN_APPLICATIONS',
      message: `This job has ${previewOpenApps} open application(s). Close or move them before deactivating the job.`,
      counts: { openApplications: previewOpenApps },
    });
  }
  if (preview.status === 'Closed') {
    return { id, deactivated: true, status: 'Closed' };
  }
  await prisma.$transaction(async (transaction) => {
    await lockVacancyLifecycleByVacancy(transaction, organizationId, id);
    const vacancy = await transaction.vacancy.findFirst({
      where: { id, organizationId },
      select: { id: true, status: true, vacancyRequestId: true },
    });
    if (!vacancy) {
      throw new NotFoundException(`Vacancy ${id} was not found.`);
    }
    if (!adminOverride && user) await assertJobOwnerOrManager(transaction, organizationId, id, user.userId, user.roleCodes ?? []);
    const openApplications = await transaction.application.count({
      where: { organizationId, vacancyId: id, stage: { notIn: [...CLOSED_APPLICATION_STAGES] } },
    });
    if (openApplications > 0) {
      throw new ConflictException({
        code: 'JOB_HAS_OPEN_APPLICATIONS',
        message: `This job has ${openApplications} open application(s). Close or move them before deactivating the job.`,
        counts: { openApplications },
      });
    }
    if (vacancy.status !== 'Closed') {
      await assertNoCancellationCommitments(transaction, organizationId, id);
      await writeJobStatus(transaction, vacancy, 'Closed', closeReason, user?.userId ?? null, { holdUntil: null }, null, organizationId);
      const now = new Date();
      await transaction.auditLog.create({
        data: {
          action: adminOverride ? 'ADMIN_OVERRIDE' : 'VACANCY_CLOSE',
          actorUserId: user?.userId ?? null,
          organizationId,
          entityType: 'Vacancy',
          entityId: id,
          result: 'Success',
          reason: closeReason,
          beforeData: { action: 'job.close', via: 'DELETE', status: vacancy.status },
          afterData: { action: 'job.close', via: 'DELETE', status: 'Closed' },
        },
      });
      const reqCancelled = await transaction.vacancyRequest.updateMany({
        where: { id: vacancy.vacancyRequestId, organizationId, status: { notIn: ['Cancelled', 'Rejected'] } },
        data: { status: 'Cancelled', cancelledAt: now, cancelReason: closeReason },
      });
      if (reqCancelled.count === 1) {
        await transaction.auditLog.create({
          data: {
            organizationId,
            actorUserId: user?.userId ?? null,
            action: 'VACANCY_REQUEST_CANCEL',
            entityType: 'VacancyRequest',
            entityId: vacancy.vacancyRequestId,
            result: 'Success',
            reason: closeReason,
            beforeData: { vacancyId: id, vacancyStatus: vacancy.status, via: 'DELETE' },
            afterData: { status: 'Cancelled', closedJob: true, rejectedApplications: 0, actorIsAdministrator: adminOverride },
          },
        });
      }
    }
  });

  return { id, deactivated: true, status: 'Closed' };
}
