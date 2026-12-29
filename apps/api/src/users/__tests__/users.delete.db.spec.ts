import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { PrismaClient } from '@recruitflow/database';
import { UsersService } from '../users.service';
import type { PrismaService } from '../../database/prisma.service';
import type { RolesService } from '../../roles/roles.service';
import type { UserPermissionsService } from '../../common/user-permissions.service';

const testDbUrl = process.env.ADM07_TEST_DATABASE_URL;
const describeDb = testDbUrl ? describe : describe.skip;

describeDb('ADM-07 UsersService deleteUser (real PostgreSQL DB)', () => {
  let prisma: PrismaClient;
  let service: UsersService;
  let orgId: string;
  let actorId: string;
  let roleId: string;

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: {
        db: { url: testDbUrl },
      },
    });
    await prisma.$connect();
    service = new UsersService(
      prisma as unknown as PrismaService,
      {} as RolesService,
      {} as UserPermissionsService,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  beforeEach(async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const org = await prisma.organization.create({
      data: {
        code: `ADM07_${suffix.replace(/[^a-zA-Z0-9]/g, '').slice(-12).toUpperCase()}`,
        name: `ADM07 Test Org ${suffix}`,
      },
    });
    orgId = org.id;

    const actor = await prisma.user.create({
      data: {
        organizationId: orgId,
        email: `actor-${suffix}@example.test`,
        emailNormalized: `actor-${suffix}@example.test`,
        displayName: 'Test Admin',
        status: 'Active',
      },
    });
    actorId = actor.id;

    const role = await prisma.role.create({
      data: {
        organizationId: orgId,
        code: `RECRUITER_${suffix.toUpperCase()}`,
        name: `Recruiter ${suffix}`,
        status: 'Active',
      },
    });
    roleId = role.id;
  });

  async function createInvitedTarget(suffix: string) {
    const uniqueSuffix = `${suffix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const target = await prisma.user.create({
      data: {
        organizationId: orgId,
        email: `invited-${uniqueSuffix}@example.test`,
        emailNormalized: `invited-${uniqueSuffix}@example.test`,
        displayName: 'Invited User',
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
    });

    await prisma.userRole.create({
      data: {
        userId: target.id,
        roleId,
      },
    });

    const token = await prisma.authToken.create({
      data: {
        organizationId: orgId,
        userId: target.id,
        type: 'Invitation',
        tokenHash: `hash-${uniqueSuffix}`.slice(0, 64),
        expiresAt: new Date(Date.now() + 86_400_000),
        consumedAt: null,
      },
    });

    const inviteAudit = await prisma.auditLog.create({
      data: {
        organizationId: orgId,
        actorUserId: actorId,
        action: 'USER_INVITE',
        entityType: 'User',
        entityId: target.id,
        result: 'SUCCESS',
      },
    });

    return { target, token, inviteAudit };
  }

  it('revokes invite token in place, archives user without hard delete, preserves role grants and USER_INVITE audit, and writes USER_INVITE_ARCHIVE audit', async () => {
    const { target, token, inviteAudit } = await createInvitedTarget('happy');

    const eligibility = await service.getDeleteEligibility(orgId, actorId, target.id);
    expect(eligibility).toEqual({ eligible: true, reasonCode: null, reason: null });

    const result = await service.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id });
    expect(result).toEqual({ archived: true, deleted: false, id: target.id, status: 'Archived' });

    const archivedUser = await prisma.user.findUnique({ where: { id: target.id } });
    expect(archivedUser).not.toBeNull();
    expect(archivedUser?.status).toBe('Archived');
    expect(archivedUser?.tokenVersion).toBe(1);

    const revokedToken = await prisma.authToken.findUnique({ where: { id: token.id } });
    expect(revokedToken).not.toBeNull();
    expect(revokedToken?.consumedAt).not.toBeNull();

    const remainingRoles = await prisma.userRole.count({ where: { userId: target.id } });
    expect(remainingRoles).toBe(1);

    const preservedInvite = await prisma.auditLog.findUnique({ where: { id: inviteAudit.id } });
    expect(preservedInvite).not.toBeNull();

    const archiveAudits = await prisma.auditLog.findMany({
      where: {
        organizationId: orgId,
        actorUserId: actorId,
        action: 'USER_INVITE_ARCHIVE',
        entityType: 'User',
        entityId: target.id,
        result: 'SUCCESS',
      },
    });
    expect(archiveAudits).toHaveLength(1);

    // Archived accounts are excluded from active lists
    const activeList = await service.list(orgId, false);
    expect(activeList.find((u) => u.id === target.id)).toBeUndefined();

    // Archived accounts cannot be reactivated via PATCH status
    await expect(
      service.update(orgId, target.id, { status: 'Active' }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Repeated archive is rejected idempotently with no extra audit row
    await expect(
      service.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id }),
    ).rejects.toBeInstanceOf(ConflictException);
    const archiveAuditsAfterRetry = await prisma.auditLog.count({
      where: {
        organizationId: orgId,
        actorUserId: actorId,
        action: 'USER_INVITE_ARCHIVE',
        entityType: 'User',
        entityId: target.id,
      },
    });
    expect(archiveAuditsAfterRetry).toBe(1);
  });

  it('refuses deletion when target user is referenced by a real FK (direct report managerId)', async () => {
    const { target } = await createInvitedTarget('fk-ref');

    await prisma.user.create({
      data: {
        organizationId: orgId,
        email: `report-${Date.now()}@example.test`,
        emailNormalized: `report-${Date.now()}@example.test`,
        displayName: 'Direct Report',
        status: 'Active',
        managerId: target.id,
      },
    });

    const eligibility = await service.getDeleteEligibility(orgId, actorId, target.id);
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reasonCode).toBe('USER_HAS_LINKED_RECORDS');

    await expect(
      service.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id }),
    ).rejects.toBeInstanceOf(ConflictException);

    const stillExists = await prisma.user.findUnique({ where: { id: target.id } });
    expect(stillExists).not.toBeNull();
  });

  it('refuses deletion when user has stale activation state', async () => {
    const { target } = await createInvitedTarget('stale-activation');

    await prisma.user.update({
      where: { id: target.id },
      data: {
        status: 'Active',
        passwordHash: 'hashed-password',
      },
    });

    const eligibility = await service.getDeleteEligibility(orgId, actorId, target.id);
    expect(eligibility.eligible).toBe(false);
    expect(eligibility.reasonCode).toBe('USER_NOT_INVITED');

    await expect(
      service.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id }),
    ).rejects.toBeInstanceOf(ConflictException);

    const stillExists = await prisma.user.findUnique({ where: { id: target.id } });
    expect(stillExists).not.toBeNull();
  });

  it('rolls back atomically when auditLog.create fails inside the transaction', async () => {
    const { target, token } = await createInvitedTarget('rollback');

    const failingPrisma = new Proxy(prisma, {
      get(targetObj, prop, receiver) {
        if (prop === '$transaction') {
          return async (fn: (tx: PrismaClient) => Promise<unknown>) => {
            return prisma.$transaction(async (tx) => {
              const failingTx = new Proxy(tx, {
                get(txObj, txProp, txReceiver) {
                  if (txProp === 'auditLog') {
                    return {
                      count: tx.auditLog.count.bind(tx.auditLog),
                      create: async () => {
                        throw new Error('simulated audit write failure');
                      },
                    };
                  }
                  return Reflect.get(txObj, txProp, txReceiver);
                },
              });
              return fn(failingTx as PrismaClient);
            });
          };
        }
        return Reflect.get(targetObj, prop, receiver);
      },
    });

    const failingService = new UsersService(
      failingPrisma as unknown as PrismaService,
      {} as RolesService,
      {} as UserPermissionsService,
    );

    await expect(
      failingService.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id }),
    ).rejects.toThrow('simulated audit write failure');

    const stillExists = await prisma.user.findUnique({ where: { id: target.id } });
    expect(stillExists).not.toBeNull();
    expect(stillExists?.status).toBe('Invited');

    const tokenStillExists = await prisma.authToken.findUnique({ where: { id: token.id } });
    expect(tokenStillExists).not.toBeNull();
    expect(tokenStillExists?.consumedAt).toBeNull();

    const roleCount = await prisma.userRole.count({ where: { userId: target.id } });
    expect(roleCount).toBe(1);
  });

  it('rejects concurrent deleteUser and preserves row and invite token when activation commits first', async () => {
    const { target, token } = await createInvitedTarget('concurrent-activation-wins');

    const createDeferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    const activationUpdated = createDeferred();
    const releaseActivationCommit = createDeferred();
    const deleteLockDispatched = createDeferred();

    const coordinatingPrisma = new Proxy(prisma, {
      get(targetObj, prop, receiver) {
        if (prop === '$transaction') {
          return async (fn: (tx: PrismaClient) => Promise<unknown>) => {
            return prisma.$transaction(async (tx) => {
              const coordinatingTx = new Proxy(tx, {
                get(txObj, txProp, txReceiver) {
                  if (txProp === '$queryRaw') {
                    return (...args: Parameters<typeof tx.$queryRaw>) => {
                      deleteLockDispatched.resolve();
                      return tx.$queryRaw(...args);
                    };
                  }
                  return Reflect.get(txObj, txProp, txReceiver);
                },
              });
              return fn(coordinatingTx as PrismaClient);
            });
          };
        }
        return Reflect.get(targetObj, prop, receiver);
      },
    });

    const concurrentService = new UsersService(
      coordinatingPrisma as unknown as PrismaService,
      {} as RolesService,
      {} as UserPermissionsService,
    );

    const activationPromise = prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: target.id },
        data: {
          status: 'Active',
          passwordHash: 'concurrent-test-password-marker',
        },
      });
      activationUpdated.resolve();
      await releaseActivationCommit.promise;
    });

    await activationUpdated.promise;

    const deletePromise = concurrentService.deleteUser(orgId, actorId, target.id, {
      confirmUserId: target.id,
    });

    await deleteLockDispatched.promise;
    releaseActivationCommit.resolve();

    await activationPromise;

    await expect(deletePromise).rejects.toBeInstanceOf(ConflictException);

    const remainingUser = await prisma.user.findUnique({ where: { id: target.id } });
    expect(remainingUser).not.toBeNull();
    expect(remainingUser?.status).toBe('Active');
    expect(remainingUser?.passwordHash).toBe('concurrent-test-password-marker');

    const remainingToken = await prisma.authToken.findUnique({ where: { id: token.id } });
    expect(remainingToken).not.toBeNull();

    const remainingRoles = await prisma.userRole.count({ where: { userId: target.id } });
    expect(remainingRoles).toBe(1);

    const archiveAudits = await prisma.auditLog.count({
      where: {
        organizationId: orgId,
        actorUserId: actorId,
        action: 'USER_INVITE_ARCHIVE',
        entityType: 'User',
        entityId: target.id,
      },
    });
    expect(archiveAudits).toBe(0);
  });
});
