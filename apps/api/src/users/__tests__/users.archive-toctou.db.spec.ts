import { createHash } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { PrismaClient } from '@recruitflow/database';
import { UsersService } from '../users.service';
import { AuthService } from '../../auth/auth.service';
import type { PrismaService } from '../../database/prisma.service';
import type { RolesService } from '../../roles/roles.service';
import type { UserPermissionsService } from '../../common/user-permissions.service';
import type { JwtService } from '@nestjs/jwt';
import type { ConfigService } from '@nestjs/config';
import type { RateLimiterService } from '../../auth/rate-limiter.service';
import type { EmailOutboxService } from '../../email/email-outbox.service';

const testDbUrl = process.env.ADM07_TEST_DATABASE_URL;
const describeDb = testDbUrl ? describe : describe.skip;

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describeDb('H09 ADM-07 archive TOCTOU & lifecycle immutability (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let service: UsersService;
  let service2: UsersService;
  let orgId: string;
  let actorId: string;
  let roleId: string;
  let role2Id: string;

  const mockRolesService = {
    assertAssignable: async () => undefined,
  } as unknown as RolesService;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    prisma2 = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await Promise.all([prisma.$connect(), prisma2.$connect()]);
    service = new UsersService(
      prisma as unknown as PrismaService,
      mockRolesService,
      {} as UserPermissionsService,
    );
    service2 = new UsersService(
      prisma2 as unknown as PrismaService,
      mockRolesService,
      {} as UserPermissionsService,
    );
  });

  afterAll(async () => {
    await Promise.all([prisma?.$disconnect(), prisma2?.$disconnect()]);
  });

  beforeEach(async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const org = await prisma.organization.create({
      data: {
        code: `H09_${suffix.replace(/[^a-zA-Z0-9]/g, '').slice(-12).toUpperCase()}`,
        name: `H09 Test Org ${suffix}`,
      },
    });
    orgId = org.id;

    const actor = await prisma.user.create({
      data: {
        organizationId: orgId,
        email: `h09-actor-${suffix}@example.test`,
        emailNormalized: `h09-actor-${suffix}@example.test`,
        displayName: 'H09 Admin',
        status: 'Active',
      },
    });
    actorId = actor.id;

    const role1 = await prisma.role.create({
      data: {
        organizationId: orgId,
        code: `H09_R1_${suffix.toUpperCase()}`,
        name: `H09 Role 1 ${suffix}`,
        status: 'Active',
      },
    });
    const role2 = await prisma.role.create({
      data: {
        organizationId: orgId,
        code: `H09_R2_${suffix.toUpperCase()}`,
        name: `H09 Role 2 ${suffix}`,
        status: 'Active',
      },
    });
    roleId = role1.id;
    role2Id = role2.id;
  });

  async function createInvitedTarget(label: string) {
    const uniqueSuffix = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const target = await prisma.user.create({
      data: {
        organizationId: orgId,
        email: `h09-inv-${uniqueSuffix}@example.test`,
        emailNormalized: `h09-inv-${uniqueSuffix}@example.test`,
        displayName: `H09 Invited ${label}`,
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
    await prisma.userRole.create({ data: { userId: target.id, roleId } });
    const token = await prisma.authToken.create({
      data: {
        organizationId: orgId,
        userId: target.id,
        type: 'Invitation',
        tokenHash: `h09-hash-${uniqueSuffix}`.slice(0, 64),
        expiresAt: new Date(Date.now() + 86_400_000),
        consumedAt: null,
      },
    });
    await prisma.auditLog.create({
      data: {
        organizationId: orgId,
        actorUserId: actorId,
        action: 'USER_INVITE',
        entityType: 'User',
        entityId: target.id,
        result: 'SUCCESS',
      },
    });
    return { target, token };
  }

  it('TOCTOU 1: archive winning between update() pre-read and tx MUST reject update({ status: Active }) with ConflictException', async () => {
    const { target, token } = await createInvitedTarget('toctou-status');

    const updatePreReadDone = createDeferred();
    const archiveCommitted = createDeferred();

    // Pause session 1 right before entering $transaction (after pre-transaction getById).
    const delayedPrisma = new Proxy(prisma, {
      get(targetObj, prop, receiver) {
        if (prop === '$transaction') {
          return async (...args: Parameters<typeof prisma.$transaction>) => {
            updatePreReadDone.resolve();
            await archiveCommitted.promise;
            return prisma.$transaction(...args);
          };
        }
        return Reflect.get(targetObj, prop, receiver);
      },
    });
    const delayedService = new UsersService(
      delayedPrisma as unknown as PrismaService,
      mockRolesService,
      {} as UserPermissionsService,
    );

    const updatePromise = delayedService.update(orgId, target.id, { status: 'Active' });
    await updatePreReadDone.promise;

    // Session 2 archives the invited user and commits BEFORE session 1 enters its transaction.
    await service2.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id });
    archiveCommitted.resolve();

    await expect(updatePromise).rejects.toBeInstanceOf(ConflictException);

    const after = await prisma.user.findUnique({ where: { id: target.id } });
    expect(after?.status).toBe('Archived');
    const afterToken = await prisma.authToken.findUnique({ where: { id: token.id } });
    expect(afterToken?.consumedAt).not.toBeNull();
  });

  it('TOCTOU 2: role-only update({ roleIds }) MUST reject Archived user and preserve original userRole links', async () => {
    const { target } = await createInvitedTarget('role-only');
    await service.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id });

    await expect(
      service.update(orgId, target.id, { roleIds: [role2Id] }),
    ).rejects.toBeInstanceOf(ConflictException);

    const roles = await prisma.userRole.findMany({ where: { userId: target.id } });
    expect(roles.map((r) => r.roleId)).toEqual([roleId]);
  });

  it('TOCTOU 3: assignRole MUST reject Archived user and not grant a new role', async () => {
    const { target } = await createInvitedTarget('assign-role');
    await service.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id });

    await expect(
      service.assignRole(orgId, target.id, role2Id),
    ).rejects.toBeInstanceOf(ConflictException);

    const roles = await prisma.userRole.findMany({ where: { userId: target.id } });
    expect(roles.map((r) => r.roleId)).toEqual([roleId]);
  });

  it('TOCTOU 4: removeRole MUST reject Archived user and preserve original role link', async () => {
    const { target } = await createInvitedTarget('remove-role');
    await service.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id });

    await expect(
      service.removeRole(orgId, target.id, roleId),
    ).rejects.toBeInstanceOf(ConflictException);

    const roles = await prisma.userRole.findMany({ where: { userId: target.id } });
    expect(roles.map((r) => r.roleId)).toEqual([roleId]);
  });

  it('TOCTOU 5: adminChangePassword MUST reject Archived user and not write passwordHash', async () => {
    const { target } = await createInvitedTarget('change-pw');
    await service.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id });

    await expect(
      service.adminChangePassword(orgId, target.id, {
        password: 'StrongPassword!2026#',
        requireChangeOnNextLogin: true,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    const after = await prisma.user.findUnique({ where: { id: target.id } });
    expect(after?.status).toBe('Archived');
    expect(after?.passwordHash).toBeNull();
  });

  it('CONCURRENCY: update({ status: Active }) holding FOR UPDATE lock first makes archive reject cleanly', async () => {
    const { target, token } = await createInvitedTarget('update-wins');

    const updateLocked = createDeferred();
    const archiveDispatched = createDeferred();

    const holdingPrisma = new Proxy(prisma, {
      get(targetObj, prop, receiver) {
        if (prop === '$transaction') {
          return async (fn: (tx: PrismaClient) => Promise<unknown>) => {
            return prisma.$transaction(async (tx) => {
              const res = await fn(tx);
              updateLocked.resolve();
              await archiveDispatched.promise;
              return res;
            });
          };
        }
        return Reflect.get(targetObj, prop, receiver);
      },
    });
    const holdingService = new UsersService(
      holdingPrisma as unknown as PrismaService,
      mockRolesService,
      {} as UserPermissionsService,
    );

    const updatePromise = holdingService.update(orgId, target.id, { status: 'Active' });
    await updateLocked.promise;

    const archivePromise = service2.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id });
    archiveDispatched.resolve();

    await updatePromise;
    await expect(archivePromise).rejects.toBeInstanceOf(ConflictException);

    const after = await prisma.user.findUnique({ where: { id: target.id } });
    expect(after?.status).toBe('Active');
    const afterToken = await prisma.authToken.findUnique({ where: { id: token.id } });
    expect(afterToken?.consumedAt).toBeNull();
    const archiveAudits = await prisma.auditLog.count({
      where: { organizationId: orgId, action: 'USER_INVITE_ARCHIVE', entityId: target.id },
    });
    expect(archiveAudits).toBe(0);
  });

  it('CONCURRENCY: archive holding FOR UPDATE lock first makes concurrent assignRole wait and reject cleanly', async () => {
    const { target } = await createInvitedTarget('archive-wins-assign');

    const archiveLocked = createDeferred();
    const assignDispatched = createDeferred();

    const holdingPrisma = new Proxy(prisma, {
      get(targetObj, prop, receiver) {
        if (prop === '$transaction') {
          return async (fn: (tx: PrismaClient) => Promise<unknown>) => {
            return prisma.$transaction(async (tx) => {
              const res = await fn(tx);
              archiveLocked.resolve();
              await assignDispatched.promise;
              return res;
            });
          };
        }
        return Reflect.get(targetObj, prop, receiver);
      },
    });
    const holdingService = new UsersService(
      holdingPrisma as unknown as PrismaService,
      mockRolesService,
      {} as UserPermissionsService,
    );

    const archivePromise = holdingService.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id });
    await archiveLocked.promise;

    const assignPromise = service2.assignRole(orgId, target.id, role2Id);
    assignDispatched.resolve();

    await archivePromise;
    await expect(assignPromise).rejects.toBeInstanceOf(ConflictException);

    const roles = await prisma.userRole.findMany({ where: { userId: target.id } });
    expect(roles.map((r) => r.roleId)).toEqual([roleId]);
  });

  function makeAuthService(db: PrismaClient) {
    const rateLimiter = {
      checkLimit: async () => ({ isLocked: false }),
      recordFailure: async () => undefined,
    } as unknown as RateLimiterService;
    return new AuthService(
      db as unknown as PrismaService,
      {} as JwtService,
      { get: () => undefined } as unknown as ConfigService,
      rateLimiter,
      {} as EmailOutboxService,
    );
  }

  async function createInvitedTargetWithRawToken(label: string) {
    const rawToken = `h09-raw-token-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const uniqueSuffix = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const target = await prisma.user.create({
      data: {
        organizationId: orgId,
        email: `h09-inv-${uniqueSuffix}@example.test`,
        emailNormalized: `h09-inv-${uniqueSuffix}@example.test`,
        displayName: `H09 Invited ${label}`,
        status: 'Invited',
        tokenVersion: 0,
      },
    });
    await prisma.userRole.create({ data: { userId: target.id, roleId } });
    const token = await prisma.authToken.create({
      data: {
        organizationId: orgId,
        userId: target.id,
        type: 'Invitation',
        tokenHash,
        expiresAt: new Date(Date.now() + 86_400_000),
        consumedAt: null,
      },
    });
    return { target, token, rawToken };
  }

  it('INVITATION: archive-first makes acceptInvitation fail and createInvitation reject re-invite for archived email', async () => {
    const { target, rawToken } = await createInvitedTargetWithRawToken('inv-archive-first');
    const authService = makeAuthService(prisma);

    await service.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id });

    await expect(
      authService.acceptInvitation({ token: rawToken, password: 'StrongPassword!2026#' }, '127.0.0.1'),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await expect(
      authService.createInvitation(orgId, target.email, 'Reissued Name', [roleId]),
    ).rejects.toBeInstanceOf(ConflictException);

    const after = await prisma.user.findUnique({ where: { id: target.id } });
    expect(after?.status).toBe('Archived');
    expect(after?.passwordHash).toBeNull();
  });

  it('CONCURRENCY: acceptInvitation holding FOR UPDATE lock first makes archive reject cleanly', async () => {
    const { target, token, rawToken } = await createInvitedTargetWithRawToken('inv-accept-wins');

    const acceptLocked = createDeferred();
    const archiveDispatched = createDeferred();

    const holdingPrisma = new Proxy(prisma, {
      get(targetObj, prop, receiver) {
        if (prop === '$transaction') {
          return async (fn: (tx: PrismaClient) => Promise<unknown>) => {
            return prisma.$transaction(async (tx) => {
              const res = await fn(tx);
              acceptLocked.resolve();
              await archiveDispatched.promise;
              return res;
            });
          };
        }
        return Reflect.get(targetObj, prop, receiver);
      },
    });
    const authService = makeAuthService(holdingPrisma);

    const acceptPromise = authService.acceptInvitation(
      { token: rawToken, password: 'StrongPassword!2026#' },
      '127.0.0.1',
    );
    await acceptLocked.promise;

    const archivePromise = service2.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id });
    archiveDispatched.resolve();

    await acceptPromise;
    await expect(archivePromise).rejects.toBeInstanceOf(ConflictException);

    const after = await prisma.user.findUnique({ where: { id: target.id } });
    expect(after?.status).toBe('Active');
    expect(after?.passwordHash).not.toBeNull();
    const afterToken = await prisma.authToken.findUnique({ where: { id: token.id } });
    expect(afterToken?.consumedAt).not.toBeNull();
    const archiveAudits = await prisma.auditLog.count({
      where: { organizationId: orgId, action: 'USER_INVITE_ARCHIVE', entityId: target.id },
    });
    expect(archiveAudits).toBe(0);
  });
});
