import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ConflictException } from '@nestjs/common';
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

describeDb('H10 createInvitation explicit archived-email conflict (real PostgreSQL)', () => {
  let prisma: PrismaClient;
  let usersService: UsersService;
  let authService: AuthService;
  let orgId: string;
  let otherOrgId: string;
  let actorId: string;
  let roleId: string;

  const mockEmailOutbox = {
    enqueue: async () => undefined,
    enqueueWithTx: async () => undefined,
  } as unknown as EmailOutboxService;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: testDbUrl } } });
    await prisma.$connect();
    usersService = new UsersService(
      prisma as unknown as PrismaService,
      { assertAssignable: async () => undefined } as unknown as RolesService,
      {} as UserPermissionsService,
    );
    authService = new AuthService(
      prisma as unknown as PrismaService,
      {} as JwtService,
      { get: () => undefined } as unknown as ConfigService,
      {
        checkLimit: async () => ({ isLocked: false }),
        recordFailure: async () => undefined,
      } as unknown as RateLimiterService,
      mockEmailOutbox,
    );
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  beforeEach(async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const clean = suffix.replace(/[^a-zA-Z0-9]/g, '').slice(-10).toUpperCase();
    const org = await prisma.organization.create({
      data: { code: `H10A_${clean}`, name: `H10 Org A ${suffix}` },
    });
    const otherOrg = await prisma.organization.create({
      data: { code: `H10B_${clean}`, name: `H10 Org B ${suffix}` },
    });
    orgId = org.id;
    otherOrgId = otherOrg.id;

    const actor = await prisma.user.create({
      data: {
        organizationId: orgId,
        email: `h10-actor-${suffix}@example.test`,
        emailNormalized: `h10-actor-${suffix}@example.test`,
        displayName: 'H10 Admin',
        status: 'Active',
      },
    });
    actorId = actor.id;

    const role = await prisma.role.create({
      data: {
        organizationId: orgId,
        code: `H10_R_${suffix.toUpperCase()}`,
        name: `H10 Role ${suffix}`,
        status: 'Active',
      },
    });
    roleId = role.id;
  });

  it('returns explicit USER_EMAIL_ARCHIVED 409 with inline fields.email for exact, upper-case, and whitespace variants without mutating state', async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const email = `archived-${suffix}@example.test`;

    const target = await prisma.user.create({
      data: {
        organizationId: orgId,
        email,
        emailNormalized: email,
        displayName: 'Archived Invitee',
        status: 'Invited',
        tokenVersion: 0,
      },
    });
    await prisma.userRole.create({ data: { userId: target.id, roleId } });
    const origToken = await prisma.authToken.create({
      data: {
        organizationId: orgId,
        userId: target.id,
        type: 'Invitation',
        tokenHash: `h10-tok-${suffix}`.slice(0, 64),
        expiresAt: new Date(Date.now() + 86_400_000),
        consumedAt: null,
      },
    });

    await usersService.deleteUser(orgId, actorId, target.id, { confirmUserId: target.id });

    for (const variant of [email, email.toUpperCase(), `  ${email.toUpperCase()}  `]) {
      const err = await authService
        .createInvitation(orgId, variant, 'Retry Person', [roleId])
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      const response = (err as ConflictException).getResponse() as {
        code?: string;
        message?: string;
        fields?: { email?: string[] };
      };
      expect(response.code).toBe('USER_EMAIL_ARCHIVED');
      expect(response.message).toMatch(/archived invitation/i);
      expect(response.message).toMatch(/re-invitation is not supported/i);
      expect(response.fields?.email?.[0]).toMatch(/archived invitation/i);
    }

    // No hidden reactivation, no new token, same user ID/roles preserved
    const after = await prisma.user.findUnique({ where: { id: target.id } });
    expect(after?.status).toBe('Archived');
    expect(after?.id).toBe(target.id);
    const tokens = await prisma.authToken.findMany({ where: { userId: target.id } });
    expect(tokens).toHaveLength(1);
    expect(tokens[0]?.id).toBe(origToken.id);
    expect(tokens[0]?.consumedAt).not.toBeNull();
    const roles = await prisma.userRole.findMany({ where: { userId: target.id } });
    expect(roles.map((r) => r.roleId)).toEqual([roleId]);

    // Cross-org isolation: same email in another org is allowed cleanly
    const otherOrgInvite = await authService.createInvitation(otherOrgId, email, 'Other Org User', []);
    expect(otherOrgInvite.id).toBeTruthy();
    expect(otherOrgInvite.id).not.toBe(target.id);
  });

  it('preserves ordinary USER_ALREADY_EXISTS 409 for active user duplicates', async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const email = `active-${suffix}@example.test`;
    await prisma.user.create({
      data: {
        organizationId: orgId,
        email,
        emailNormalized: email,
        displayName: 'Active Person',
        status: 'Active',
      },
    });

    const err = await authService
      .createInvitation(orgId, `  ${email.toUpperCase()}  `, 'Duplicate Person', [])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    const response = (err as ConflictException).getResponse() as { code?: string };
    expect(response.code).toBe('USER_ALREADY_EXISTS');
  });
});
