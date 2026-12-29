import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
/* eslint-disable @typescript-eslint/consistent-type-imports */
import { PrismaService } from '../database/prisma.service';
import { RolesService } from '../roles/roles.service';
import { UserPermissionsService } from '../common/user-permissions.service';
/* eslint-enable @typescript-eslint/consistent-type-imports */
import type { CreateUserDto, UpdateUserDto, AdminChangeUserPasswordDto, DeleteUserDto } from './users.dto';
import * as bcrypt from 'bcryptjs';
import type { UserRecord } from '@recruitflow/contracts';
import { evaluateStrongPassword } from '@recruitflow/validation';
import type { Prisma } from '@recruitflow/database';
import { reportIds } from './reporting-scope';
import { normalizeUserIdentity } from '../common/user-name-normalization';

type UserWithRoles = Prisma.UserGetPayload<{
  include: { userRoles: { include: { role: true } }; branch: true; directReports: { select: { id: true } } };
}>;

@Injectable()
export class UsersService {
  constructor(
    private prisma: PrismaService,
    private readonly rolesService: RolesService,
    private readonly userPermissions: UserPermissionsService,
  ) {}

  async list(organizationId: string, directory = false): Promise<UserRecord[]> {
    const users = await this.prisma.user.findMany({
      where: directory ? { organizationId } : { organizationId, status: 'Active' },
      include: {
        branch: true,
        directReports: { select: { id: true } },
        userRoles: {
          include: { role: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return users
      .filter((user) => !this.isAutomatedFixtureRecord(user))
      .map((user) => this.toUserRecord(user));
  }

  async getById(organizationId: string, id: string): Promise<UserRecord> {
    const user = await this.prisma.user.findFirst({
      where: { id, organizationId },
      include: {
        branch: true,
        directReports: { select: { id: true } },
        userRoles: {
          include: { role: true },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return this.toUserRecord(user);
  }

  async create(organizationId: string, data: CreateUserDto): Promise<UserRecord> {
    const passwordCheck = evaluateStrongPassword(data.password, data.email);
    if (!passwordCheck.valid) {
      throw new BadRequestException({
        code: 'WEAK_PASSWORD',
        message: 'Password does not meet the strength requirements.',
        fields: { password: passwordCheck.errors },
      });
    }
    const normalizedEmail = data.email.toLowerCase();
    const existing = await this.prisma.user.findFirst({
      where: { organizationId, emailNormalized: normalizedEmail },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException({
        code: 'EMAIL_ALREADY_EXISTS',
        message: 'A user with this email already exists in this organization.',
      });
    }
    const branchId = data.branchId === undefined || data.branchId === null
      ? null
      : await this.resolveBranchId(organizationId, data.branchId);
    const managerId = data.managerId === undefined || data.managerId === null
      ? null
      : await this.resolveManagerId(organizationId, null, data.managerId);
    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(data.password, salt);
    const requestedRoles = Array.from(new Set((data.roles || []).map((role) => role.trim().toUpperCase()).filter(Boolean)));
    const roles = requestedRoles.length > 0
      ? await this.prisma.role.findMany({
          where: {
            code: { in: requestedRoles },
            status: 'Active',
            OR: [{ organizationId: null }, { organizationId }],
          },
          select: { id: true, code: true },
        })
      : [];
    if (roles.length !== requestedRoles.length) {
      throw new BadRequestException('One or more selected roles are unavailable for this organization.');
    }
    // Role UUIDs are accepted alongside role codes; both resolve to role ids.
    const roleIdsFromCodes = roles.map((role) => role.id);
    const roleIdsFromIds = data.roleIds && data.roleIds.length > 0
      ? await this.resolveRoleIds(organizationId, data.roleIds)
      : [];
    const roleIds = Array.from(new Set([...roleIdsFromCodes, ...roleIdsFromIds]));

    const user = await this.prisma.user.create({
      data: {
        email: data.email,
        emailNormalized: normalizedEmail,
        displayName: data.displayName,
        jobTitle: data.jobTitle?.trim() || null,
        branchId,
        managerId,
        passwordHash,
        mustChangePassword: data.mustChangePassword ?? true,
        passwordChangedAt: null,
        organizationId,
        status: 'Active',
      },
      include: {
        branch: true,
        directReports: { select: { id: true } },
        userRoles: {
          include: { role: true },
        },
      },
    });

    if (roleIds.length > 0) {
      await this.prisma.userRole.createMany({
        data: roleIds.map((roleId) => ({ userId: user.id, roleId })),
        skipDuplicates: true,
      });
    }

    return this.getById(organizationId, user.id);
  }

  /**
   * Locks a user row within the caller's organization for the duration of a
   * transaction and rejects mutations on Archived invitations so concurrent
   * archive-vs-update/role/password requests serialize deterministically.
   */
  private async lockMutableUser(
    tx: Prisma.TransactionClient,
    organizationId: string,
    userId: string,
  ): Promise<{ id: string; status: string }> {
    const rows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT "id", "status"
      FROM "users"
      WHERE "id" = CAST(${userId} AS uuid)
        AND "organizationId" = CAST(${organizationId} AS uuid)
      FOR UPDATE
    `;
    const row = rows[0];
    if (!row) {
      throw new NotFoundException('User not found');
    }
    if (row.status === 'Archived') {
      throw new ConflictException({
        code: 'USER_ARCHIVED',
        message: 'Archived invitations are immutable and cannot be modified.',
      });
    }
    return row;
  }

  /**
   * Admin-set password: strong-policy enforced, all other sessions are
   * invalidated (tokenVersion++), and the user is forced to change it on
   * next login unless the admin explicitly opts out.
   */
  async adminChangePassword(
    organizationId: string,
    userId: string,
    data: AdminChangeUserPasswordDto,
  ): Promise<UserRecord> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, organizationId },
      select: { id: true, email: true, status: true },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (user.status === 'Archived') {
      throw new ConflictException({
        code: 'USER_ARCHIVED',
        message: 'Archived invitations are immutable and cannot be modified.',
      });
    }
    const passwordCheck = evaluateStrongPassword(data.password, user.email);
    if (!passwordCheck.valid) {
      throw new BadRequestException({
        code: 'WEAK_PASSWORD',
        message: 'Password does not meet the strength requirements.',
        fields: { password: passwordCheck.errors },
      });
    }
    const passwordHash = await bcrypt.hash(data.password, 10);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.lockMutableUser(tx, organizationId, user.id);
      const updated = await tx.user.updateMany({
        where: { id: user.id, organizationId, status: { not: 'Archived' } },
        data: {
          passwordHash,
          passwordChangedAt: now,
          tokenVersion: { increment: 1 },
          mustChangePassword: data.requireChangeOnNextLogin ?? true,
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException({
          code: 'USER_ARCHIVED',
          message: 'Archived invitations are immutable and cannot be modified.',
        });
      }
      if (tx.userSession?.updateMany) {
        await tx.userSession.updateMany({
          where: { userId: user.id, organizationId, revokedAt: null },
          data: { revokedAt: now },
        });
      }
    });

    return this.getById(organizationId, user.id);
  }

  async update(organizationId: string, id: string, data: UpdateUserDto): Promise<UserRecord> {
    const existing = await this.getById(organizationId, id);
    if (existing?.status === 'Archived') {
      throw new ConflictException({
        code: 'USER_ARCHIVED',
        message: 'Archived invitations are immutable and cannot be modified.',
      });
    }
    const updateData: { displayName?: string; jobTitle?: string | null; status?: string; managerId?: string | null; branchId?: string | null } = {};
    if (data.displayName !== undefined) updateData.displayName = data.displayName;
    if (data.jobTitle !== undefined) updateData.jobTitle = data.jobTitle?.trim() || null;
    if (data.status !== undefined) {
      if (data.status !== 'Active') await this.assertNoOpenOwnership(organizationId, id);
      updateData.status = data.status;
    }
    if (data.managerId !== undefined) {
      updateData.managerId = await this.resolveManagerId(organizationId, id, data.managerId);
    }
    if (data.branchId !== undefined) {
      updateData.branchId = data.branchId === null ? null : await this.resolveBranchId(organizationId, data.branchId);
    }

    let roleIds: string[] | null = null;
    if (data.roleIds !== undefined) {
      roleIds = await this.resolveRoleIds(organizationId, data.roleIds);
    }

    const applyUpdate = async (tx: Prisma.TransactionClient) => {
      if (typeof tx.$queryRaw === 'function') {
        await this.lockMutableUser(tx, organizationId, id);
      }
      if (Object.keys(updateData).length > 0) {
        const result = await tx.user.updateMany({
          where: { id, organizationId, status: { not: 'Archived' } },
          data: updateData,
        });
        if (result.count !== 1) {
          throw new ConflictException({
            code: 'USER_ARCHIVED',
            message: 'Archived invitations are immutable and cannot be modified.',
          });
        }
      }
      if (updateData.status !== undefined && updateData.status !== 'Active' && tx.userSession?.updateMany) {
        await tx.userSession.updateMany({
          where: { userId: id, organizationId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      if (roleIds !== null) {
        await tx.userRole.deleteMany({ where: { userId: id } });
        if (roleIds.length > 0) {
          await tx.userRole.createMany({
            data: roleIds.map((roleId) => ({ userId: id, roleId })),
            skipDuplicates: true,
          });
        }
      }
    };

    await this.prisma.$transaction(applyUpdate);

    return this.getById(organizationId, id);
  }

  /**
   * B2: a user who still owns open work cannot be deactivated; reassign first
   * (reassignment itself is B7). 409 with counts.
   * Open jobs count when the user is the job owner (Vacancy.primaryRecruiterId,
   * B1) or still holds an active PRIMARY assignment.
   */
  async assertNoOpenOwnership(organizationId: string, userId: string): Promise<void> {
    const counts = await countOpenOwnership(this.prisma, organizationId, userId);
    const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
    if (total > 0) {
      throw new ConflictException({
        code: 'USER_OWNS_OPEN_WORK',
        message: 'This user still owns open work. Reassign it before deactivating the user.',
        counts,
      });
    }
  }

  async assignRole(organizationId: string, userId: string, roleId: string): Promise<UserRecord> {
    await this.rolesService.assertAssignable(organizationId, roleId);

    await this.prisma.$transaction(async (tx) => {
      await this.lockMutableUser(tx, organizationId, userId);
      await tx.userRole.upsert({
        where: { userId_roleId: { userId, roleId } },
        create: { userId, roleId },
        update: {},
      });
    });

    return this.getById(organizationId, userId);
  }

  async removeRole(organizationId: string, userId: string, roleId: string): Promise<UserRecord> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockMutableUser(tx, organizationId, userId);
      await tx.userRole.deleteMany({
        where: { userId, roleId },
      });
    });

    return this.getById(organizationId, userId);
  }

  /**
   * ADM-07: Read-only eligibility check for permanently deleting an unused Invited user.
   * Uses the exact same rules as deleteUser.
   */
  async getDeleteEligibility(
    organizationId: string,
    actorUserId: string,
    targetUserId: string,
  ): Promise<UserDeleteEligibility> {
    const user = await this.prisma.user.findFirst({
      where: { id: targetUserId, organizationId },
      select: {
        id: true,
        organizationId: true,
        status: true,
        managerId: true,
        branchId: true,
        passwordHash: true,
        emailVerifiedAt: true,
        invitationAcceptedAt: true,
        lastLoginAt: true,
        passwordChangedAt: true,
        tokenVersion: true,
      },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return evaluateDeleteEligibility(this.prisma, organizationId, actorUserId, targetUserId, user);
  }

  /**
   * ADM-07 (Option A): Archive an explicitly confirmed unused Invited account.
   * Locks the target user row, re-verifies all eligibility and relation checks,
   * revokes unconsumed Invitation tokens in place (consumedAt = now), transitions
   * the user to status = 'Archived' with tokenVersion incremented, preserves
   * role links and history, and writes a sanitized USER_INVITE_ARCHIVE AuditLog
   * in the same transaction. No hard deletes are performed.
   */
  async deleteUser(
    organizationId: string,
    actorUserId: string,
    targetUserId: string,
    body: DeleteUserDto,
  ): Promise<{ archived: true; deleted: false; id: string; status: 'Archived' }> {
    if (!body || body.confirmUserId !== targetUserId) {
      throw new BadRequestException({
        code: 'USER_DELETE_CONFIRMATION_MISMATCH',
        message: 'Confirmation user ID does not match the target user.',
      });
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<DeleteUserLockRow[]>`
          SELECT "id", "organizationId", "status", "managerId", "branchId", "passwordHash", "emailVerifiedAt",
                 "invitationAcceptedAt", "lastLoginAt", "passwordChangedAt", "tokenVersion"
          FROM "users"
          WHERE "id" = CAST(${targetUserId} AS uuid)
            AND "organizationId" = CAST(${organizationId} AS uuid)
          FOR UPDATE
        `;

        const lockedUser = lockedRows[0];
        if (!lockedUser) {
          throw new NotFoundException('User not found');
        }

        const eligibility = await evaluateDeleteEligibility(
          tx,
          organizationId,
          actorUserId,
          targetUserId,
          lockedUser,
        );
        if (!eligibility.eligible) {
          throw new ConflictException({
            code: eligibility.reasonCode ?? 'USER_DELETE_NOT_ALLOWED',
            message: eligibility.reason ?? 'This invitation cannot be archived.',
          });
        }

        // Revoke pending, unconsumed Invitation tokens in place (no hard delete).
        const now = new Date();
        await tx.authToken.updateMany({
          where: {
            organizationId,
            userId: targetUserId,
            type: 'Invitation',
            consumedAt: null,
          },
          data: {
            consumedAt: now,
          },
        });

        const archived = await tx.user.updateMany({
          where: {
            id: targetUserId,
            organizationId,
            status: 'Invited',
            managerId: null,
            branchId: null,
            passwordHash: null,
            emailVerifiedAt: null,
            invitationAcceptedAt: null,
            lastLoginAt: null,
            passwordChangedAt: null,
            tokenVersion: 0,
          },
          data: {
            status: 'Archived',
            tokenVersion: { increment: 1 },
          },
        });
        if (archived.count !== 1) {
          throw new ConflictException({
            code: 'USER_DELETE_CONFLICT',
            message: 'User state changed concurrently and could not be archived.',
          });
        }

        await tx.auditLog.create({
          data: {
            organizationId,
            actorUserId,
            action: 'USER_INVITE_ARCHIVE',
            entityType: 'User',
            entityId: targetUserId,
            result: 'SUCCESS',
          },
        });

        return { archived: true as const, deleted: false as const, id: targetUserId, status: 'Archived' as const };
      });
    } catch (error) {
      if (isPrismaConflictError(error)) {
        throw new ConflictException({
          code: 'USER_DELETE_CONFLICT',
          message: 'This invitation cannot be archived because it is linked to existing records or changed concurrently.',
        });
      }
      throw error;
    }
  }

  /**
   * People the caller may assign work to: active users who report to them,
   * including reports of their reports. The caller is not in the list.
   */
  async listAssignable(organizationId: string, userId: string): Promise<UserRecord[]> {
    const users = await this.prisma.user.findMany({
      where: { organizationId, status: 'Active' },
      include: {
        branch: true,
        directReports: { select: { id: true } },
        userRoles: {
          include: { role: true },
        },
      },
      orderBy: { displayName: 'asc' },
    });
    const allowed = reportIds(users, userId);

    return users
      .filter((user) => allowed.has(user.id) && !this.isAutomatedFixtureRecord(user))
      .map((user) => this.toUserRecord(user));
  }

  private async resolveBranchId(organizationId: string, branchId: string): Promise<string> {
    const branch = await this.prisma.branch.findFirst({
      where: { id: branchId, organizationId },
      select: { id: true },
    });
    if (!branch) {
      throw new BadRequestException('The selected branch is not in this organization.');
    }
    return branch.id;
  }

  private async resolveRoleIds(organizationId: string, roleIds: string[]): Promise<string[]> {
    const uniqueIds = Array.from(new Set(roleIds));
    if (uniqueIds.length === 0) return [];
    const roles = await this.prisma.role.findMany({
      where: {
        id: { in: uniqueIds },
        status: 'Active',
        OR: [{ organizationId: null }, { organizationId }],
      },
      select: { id: true },
    });
    if (roles.length !== uniqueIds.length) {
      throw new BadRequestException('One or more roles are inactive or unavailable for this organization.');
    }
    return roles.map((role) => role.id);
  }

  private isAutomatedFixtureRecord(user: { displayName: string; email: string; emailNormalized?: string | null }): boolean {
    const email = (user.emailNormalized ?? user.email).trim().toLowerCase();
    return user.displayName.trim().toLowerCase() === 'r8 admin'
      || email.endsWith('@t.test');
  }

  /**
   * Validate a reports-to link: the manager must be an active user in the
   * same organization, must not be the user themselves, and must not create
   * a reporting cycle. Returns the normalized managerId (null clears it).
   * `userId` is null when the user does not exist yet (create): self-reference
   * and cycles are impossible then, only the manager lookup applies.
   */
  private async resolveManagerId(organizationId: string, userId: string | null, managerId: string | null): Promise<string | null> {
    if (managerId === null) return null;
    if (userId !== null && managerId === userId) {
      throw new BadRequestException('A user cannot report to themselves.');
    }
    const manager = await this.prisma.user.findFirst({
      where: { id: managerId, organizationId, status: 'Active' },
      select: { id: true, managerId: true },
    });
    if (!manager) {
      throw new BadRequestException('The selected manager is not an active user in this organization.');
    }
    // Walk up the chain to reject cycles (bounded for safety).
    let cursor: string | null = manager.managerId;
    for (let depth = 0; depth < 50 && cursor; depth += 1) {
      if (userId !== null && cursor === userId) {
        throw new BadRequestException('This reporting link would create a circular reporting chain.');
      }
      const next = await this.prisma.user.findFirst({
        where: { id: cursor, organizationId },
        select: { managerId: true },
      });
      cursor = next?.managerId ?? null;
    }
    return managerId;
  }

  private toUserRecord(user: UserWithRoles): UserRecord {
    const identity = normalizeUserIdentity(user.displayName, user.jobTitle);
    const roleCodes = (user.userRoles || []).map((ur) => ur.role.code);
    const seat: 'employee' | 'manager' | 'admin' = roleCodes.includes('ADMINISTRATOR')
      ? 'admin'
      : roleCodes.includes('HIRING_MANAGER') || (user.directReports?.length ?? 0) > 0
        ? 'manager'
        : 'employee';
    return {
      id: user.id,
      email: user.email,
      displayName: identity.displayName,
      jobTitle: identity.jobTitle,
      branchId: user.branchId ?? null,
      branch: user.branch ? { id: user.branch.id, name: user.branch.name } : null,
      seat,
      status: user.status,
      organizationId: user.organizationId,
      managerId: user.managerId ?? null,
      roles: (user.userRoles || []).map((ur) => ({
        id: ur.role.id,
        code: ur.role.code,
        name: ur.role.name,
      })),
      mustChangePassword: user.mustChangePassword ?? false,
      lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };
  }
}

/** Open-work statuses used by the B2 owner block (strings, as stored). */
export const OPEN_JOB_STATUSES = ['Pending Activation', 'Open', 'On Hold', 'Partially Filled'];
export const OPEN_REQUISITION_STATUSES = ['Draft', 'Pending Approval', 'Changes Requested', 'Approved'];
export const CLOSED_APPLICATION_STAGES = ['Joined', 'Rejected', 'Withdrawn'];

export async function countOpenOwnership(
  prisma: Pick<PrismaService, 'application' | 'vacancy' | 'vacancyRequest'>,
  organizationId: string,
  userId: string,
): Promise<{ openApplicationsPrimary: number; openApplicationsTaskOwner: number; openJobsPrimary: number; openRequisitions: number }> {
  const openApplication = { organizationId, stage: { notIn: CLOSED_APPLICATION_STAGES } };
  const [openApplicationsPrimary, openApplicationsTaskOwner, openJobsPrimary, openRequisitions] = await Promise.all([
    prisma.application.count({ where: { ...openApplication, primaryRecruiterId: userId } }),
    prisma.application.count({ where: { ...openApplication, taskOwnerId: userId } }),
    // Distinct open jobs the user owns (B1 column) or is still PRIMARY on.
    prisma.vacancy.count({
      where: {
        organizationId,
        status: { in: OPEN_JOB_STATUSES },
        OR: [
          { primaryRecruiterId: userId },
          { assignments: { some: { userId, isActive: true, assignmentKind: 'PRIMARY' } } },
        ],
      },
    }),
    prisma.vacancyRequest.count({ where: { organizationId, requesterId: userId, status: { in: OPEN_REQUISITION_STATUSES } } }),
  ]);
  return { openApplicationsPrimary, openApplicationsTaskOwner, openJobsPrimary, openRequisitions };
}

export type UserDeleteReasonCode =
  | 'CANNOT_DELETE_SELF'
  | 'CANNOT_DELETE_ADMIN'
  | 'USER_NOT_INVITED'
  | 'USER_ALREADY_ACTIVATED'
  | 'USER_HAS_AUTH_HISTORY'
  | 'USER_HAS_LINKED_RECORDS'
  | 'USER_HAS_HISTORY';

export interface UserDeleteEligibility {
  eligible: boolean;
  reasonCode: UserDeleteReasonCode | null;
  reason: string | null;
}

interface DeleteUserLockRow {
  id: string;
  organizationId: string;
  status: string;
  managerId: string | null;
  branchId: string | null;
  passwordHash: string | null;
  emailVerifiedAt: Date | null;
  invitationAcceptedAt: Date | null;
  lastLoginAt: Date | null;
  passwordChangedAt: Date | null;
  tokenVersion: number;
}

type DeleteEligibilityClient = Prisma.TransactionClient | PrismaService;

function ineligible(reasonCode: UserDeleteReasonCode, reason: string): UserDeleteEligibility {
  return { eligible: false, reasonCode, reason };
}

function isPrismaConflictError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return code === 'P2003' || code === 'P2034' || code === 'P2025';
}

/**
 * Shared fail-closed eligibility evaluator for ADM-07 Delete User.
 * Checks self/admin protection, Invited-only unused state, AuthToken history,
 * all incoming FK business relations (including SetNull, Cascade, and manager
 * reporting links), and non-FK historical references. Allows the original
 * USER_INVITE audit event targeting this user so real invites can be deleted.
 */
export async function evaluateDeleteEligibility(
  db: DeleteEligibilityClient,
  organizationId: string,
  actorUserId: string,
  targetUserId: string,
  user: DeleteUserLockRow,
): Promise<UserDeleteEligibility> {
  if (actorUserId === targetUserId) {
    return ineligible('CANNOT_DELETE_SELF', 'You cannot archive your own account.');
  }

  const adminRoleCount = await db.userRole.count({
    where: {
      userId: targetUserId,
      role: { code: 'ADMINISTRATOR' },
    },
  });
  if (adminRoleCount > 0) {
    return ineligible('CANNOT_DELETE_ADMIN', 'Administrator accounts cannot be archived.');
  }

  if (user.status !== 'Invited') {
    return ineligible('USER_NOT_INVITED', 'Only unused invited accounts can be archived.');
  }

  if (
    user.passwordHash !== null
    || user.emailVerifiedAt !== null
    || user.invitationAcceptedAt !== null
    || user.lastLoginAt !== null
    || user.passwordChangedAt !== null
    || user.tokenVersion !== 0
  ) {
    return ineligible(
      'USER_ALREADY_ACTIVATED',
      'This account has activation or login history and cannot be archived.',
    );
  }

  const [disallowedTokenCount, sessionCount] = await Promise.all([
    db.authToken.count({
      where: {
        userId: targetUserId,
        OR: [
          { type: { not: 'Invitation' } },
          { consumedAt: { not: null } },
        ],
      },
    }),
    db.userSession.count({
      where: { userId: targetUserId },
    }),
  ]);
  if (disallowedTokenCount > 0 || sessionCount > 0) {
    return ineligible(
      'USER_HAS_AUTH_HISTORY',
      'This account has authentication token or session history and cannot be archived.',
    );
  }

  if (user.managerId !== null || user.branchId !== null) {
    return ineligible(
      'USER_HAS_LINKED_RECORDS',
      'This account is linked to business or workflow records and cannot be archived.',
    );
  }

  const fkChecks = await Promise.all([
    db.user.count({ where: { managerId: targetUserId } }),
    db.vacancyRequest.count({
      where: {
        OR: [
          { requesterId: targetUserId },
          { assignedEmployeeId: targetUserId },
          { replacedEmployeeId: targetUserId },
        ],
      },
    }),
    db.vacancyStatusHistory.count({ where: { changedById: targetUserId } }),
    db.vacancyRequestApproval.count({ where: { assigneeUserId: targetUserId } }),
    db.vacancyAssignment.count({ where: { userId: targetUserId } }),
    db.vacancy.count({
      where: {
        OR: [
          { primaryRecruiterId: targetUserId },
          { blockerOwnerId: targetUserId },
        ],
      },
    }),
    db.application.count({
      where: {
        OR: [
          { primaryRecruiterId: targetUserId },
          { taskOwnerId: targetUserId },
        ],
      },
    }),
    db.applicationStatusHistory.count({ where: { changedById: targetUserId } }),
    db.candidateDocument.count({
      where: {
        OR: [
          { uploadedById: targetUserId },
          { deletedById: targetUserId },
        ],
      },
    }),
    db.vacancyDocument.count({ where: { uploadedById: targetUserId } }),
    db.screeningLog.count({ where: { screenerId: targetUserId } }),
    db.screeningDraft.count({ where: { userId: targetUserId } }),
    db.applicationNote.count({ where: { authorId: targetUserId } }),
    db.interviewAttendee.count({ where: { userId: targetUserId } }),
    db.interviewScorecard.count({
      where: {
        OR: [
          { interviewerId: targetUserId },
          { revisedById: targetUserId },
        ],
      },
    }),
    db.offerApproval.count({ where: { approverUserId: targetUserId } }),
    db.hiringCase.count({ where: { ownerUserId: targetUserId } }),
    db.complianceRequirement.count({
      where: {
        OR: [
          { verifiedById: targetUserId },
          { ownerUserId: targetUserId },
        ],
      },
    }),
    db.hiringCaseApproval.count({ where: { approverUserId: targetUserId } }),
    db.candidateImportJob.count({ where: { uploadedById: targetUserId } }),
    db.notification.count({ where: { recipientUserId: targetUserId } }),
    db.task.count({
      where: {
        OR: [
          { assigneeUserId: targetUserId },
          { createdById: targetUserId },
          { completedById: targetUserId },
        ],
      },
    }),
    db.candidate.count({ where: { createdById: targetUserId } }),
    db.recruiterTarget.count({
      where: {
        OR: [
          { recruiterId: targetUserId },
          { setById: targetUserId },
        ],
      },
    }),
    db.employeeActivityTarget.count({
      where: {
        OR: [
          { employeeId: targetUserId },
          { setById: targetUserId },
        ],
      },
    }),
    db.employeeActivityTargetRevision.count({ where: { actorId: targetUserId } }),
    db.offerVersionDecision.count({ where: { decidedById: targetUserId } }),
    db.fileReassignment.count({
      where: {
        OR: [
          { fromUserId: targetUserId },
          { toUserId: targetUserId },
          { reassignedById: targetUserId },
        ],
      },
    }),
    db.joiningCheck.count({ where: { verifiedById: targetUserId } }),
    db.candidateSkillEvidence.count({ where: { addedById: targetUserId } }),
    db.offerSendEvent.count({ where: { sentById: targetUserId } }),
    db.joiningPostponement.count({ where: { postponedById: targetUserId } }),
    db.candidateOutreach.count({ where: { invitedById: targetUserId } }),
  ]);

  if (fkChecks.some((count) => count > 0)) {
    return ineligible(
      'USER_HAS_LINKED_RECORDS',
      'This account is linked to business or workflow records and cannot be deleted.',
    );
  }

  const nonFkChecks = await Promise.all([
    db.auditLog.count({
      where: {
        OR: [
          { actorUserId: targetUserId },
          {
            entityType: 'User',
            entityId: targetUserId,
            action: { not: 'USER_INVITE' },
          },
        ],
      },
    }),
    db.dueDateReminder.count({ where: { organizationId, recipientUserId: targetUserId } }),
    db.vacancyRequest.count({ where: { submittedById: targetUserId } }),
    db.application.count({ where: { reopenedById: targetUserId } }),
    db.interviewScorecard.count({ where: { nextStepOwnerId: targetUserId } }),
    db.offerVersion.count({
      where: {
        OR: [
          { sentById: targetUserId },
          { submittedById: targetUserId },
        ],
      },
    }),
    db.hiringCase.count({ where: { submittedById: targetUserId } }),
    db.gradeBand.count({ where: { createdById: targetUserId } }),
  ]);

  if (nonFkChecks.some((count) => count > 0)) {
    return ineligible(
      'USER_HAS_HISTORY',
      'This account has historical or audit activity and cannot be deleted.',
    );
  }

  return { eligible: true, reasonCode: null, reason: null };
}
