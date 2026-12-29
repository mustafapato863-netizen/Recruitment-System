import { describe, expect, it, vi } from 'vitest';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../database/prisma.service';
import type { EmailService } from '../email/email.service';
import type { AuditService } from '../audit/audit.service';
import { AuthService, sanitizeDeviceLabel } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { JwtRefreshStrategy } from './strategies/jwt-refresh.strategy';

describe('ADM-08 session management', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';
  const actorId = '33333333-3333-4333-8333-333333333333';
  const sessionId = '44444444-4444-4444-8444-444444444444';

  const makeConfig = () => ({
    get: vi.fn((key: string) => {
      if (key === 'JWT_ACCESS_SECRET') return 'test-access-secret-value-1234567890';
      if (key === 'JWT_REFRESH_SECRET') return 'test-refresh-secret-value-1234567890';
      if (key === 'JWT_REFRESH_EXPIRES_IN') return '7d';
      if (key === 'JWT_ACCESS_EXPIRES_IN') return '15m';
      return undefined;
    }),
  });

  function makePrisma() {
    const prisma = {
      user: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
      userSession: {
        create: vi.fn(),
        findFirst: vi.fn(),
        findMany: vi.fn(),
        updateMany: vi.fn(),
      },
      auditLog: {
        create: vi.fn(),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
    };
    return prisma;
  }

  function makeService(prisma: ReturnType<typeof makePrisma>, jwtService?: Record<string, unknown>) {
    return new AuthService(
      prisma as unknown as PrismaService,
      (jwtService ?? { signAsync: vi.fn(), verifyAsync: vi.fn() }) as unknown as JwtService,
      makeConfig() as unknown as ConfigService,
      {} as unknown as EmailService,
      {} as unknown as AuditService,
    );
  }

  it('rotates a tracked session atomically with refreshVersion CAS without incrementing tokenVersion', async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({
      id: userId,
      organizationId: orgId,
      status: 'Active',
      tokenVersion: 3,
    });
    prisma.userSession.updateMany.mockResolvedValue({ count: 1 });

    const service = makeService(prisma);
    const result = await service.rotateRefreshToken(userId, 3, sessionId, 2);

    expect(result).toEqual({ tokenVersion: 3, refreshVersion: 3 });
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
    expect(prisma.userSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: sessionId,
          userId,
          organizationId: orgId,
          revokedAt: null,
          refreshVersion: 2,
        }),
        data: expect.objectContaining({
          refreshVersion: { increment: 1 },
        }),
      }),
    );
  });

  it('rejects stale or concurrent refresh when CAS count is 0', async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({
      id: userId,
      organizationId: orgId,
      status: 'Active',
      tokenVersion: 3,
    });
    prisma.userSession.updateMany.mockResolvedValue({ count: 0 });

    const service = makeService(prisma);
    await expect(service.rotateRefreshToken(userId, 3, sessionId, 2)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('preserves legacy tokenVersion CAS when sessionId is absent', async () => {
    const prisma = makePrisma();
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    prisma.user.findUnique.mockResolvedValue({ organizationId: orgId });
    prisma.userSession.updateMany.mockResolvedValue({ count: 1 });
    prisma.userSession.create.mockResolvedValue({
      id: sessionId,
      refreshVersion: 0,
      expiresAt: new Date('2026-12-30T10:00:00.000Z'),
    });

    const service = makeService(prisma);
    const result = await service.rotateRefreshToken(userId, 5);

    expect(result).toEqual({
      tokenVersion: 6,
      sessionId,
      refreshVersion: 0,
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: userId, tokenVersion: 5, status: 'Active' },
      data: { tokenVersion: { increment: 1 } },
    });
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: userId },
      select: { organizationId: true },
    });
    expect(prisma.userSession.updateMany).toHaveBeenCalledWith({
      where: { userId, organizationId: orgId, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(prisma.userSession.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: orgId,
          userId,
          refreshVersion: 0,
        }),
      }),
    );
  });

  it('revokes only the current session on logout when sessionId is present', async () => {
    const prisma = makePrisma();
    prisma.userSession.updateMany.mockResolvedValue({ count: 1 });

    const service = makeService(prisma);
    await service.logout(userId, orgId, sessionId);

    expect(prisma.userSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: sessionId, userId, organizationId: orgId, revokedAt: null },
      }),
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('increments tokenVersion and revokes all tracked sessions in one transaction on legacy logout without sessionId', async () => {
    const prisma = makePrisma();
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    prisma.userSession.updateMany.mockResolvedValue({ count: 2 });

    const service = makeService(prisma);
    await service.logout(userId, orgId);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: userId, organizationId: orgId },
      data: { tokenVersion: { increment: 1 } },
    });
    expect(prisma.userSession.updateMany).toHaveBeenCalledWith({
      where: { userId, organizationId: orgId, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('lists only active non-expired tracked sessions in the required shape', async () => {
    const prisma = makePrisma();
    const createdAt = new Date('2026-12-23T10:00:00.000Z');
    const lastActiveAt = new Date('2026-12-23T12:00:00.000Z');
    const expiresAt = new Date('2026-12-30T10:00:00.000Z');

    prisma.user.findFirst.mockResolvedValue({ id: userId, status: 'Active' });
    prisma.userSession.findMany.mockResolvedValue([
      { id: sessionId, createdAt, lastActiveAt, expiresAt, deviceLabel: 'Chrome on Windows' },
    ]);

    const service = makeService(prisma);
    const result = await service.listUserSessions(orgId, userId);

    expect(result).toEqual([
      {
        id: sessionId,
        createdAt: createdAt.toISOString(),
        lastActiveAt: lastActiveAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
        deviceLabel: 'Chrome on Windows',
      },
    ]);
  });

  it('returns an empty list for inactive users in listUserSessions', async () => {
    const prisma = makePrisma();
    prisma.user.findFirst.mockResolvedValue({ id: userId, status: 'Inactive' });

    const service = makeService(prisma);
    await expect(service.listUserSessions(orgId, userId)).resolves.toEqual([]);
    expect(prisma.userSession.findMany).not.toHaveBeenCalled();
  });

  it('handles revokeUserSession idempotently inside a transaction and rejects unknown sessions with 404', async () => {
    const prisma = makePrisma();
    prisma.user.findFirst.mockResolvedValue({ id: userId });

    // First call revokes
    prisma.userSession.updateMany.mockResolvedValueOnce({ count: 1 });
    const service = makeService(prisma);
    await expect(service.revokeUserSession(orgId, actorId, userId, sessionId)).resolves.toEqual({
      revoked: true,
      sessionId,
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: orgId,
          actorUserId: actorId,
          action: 'USER_SESSION_REVOKE',
          entityId: sessionId,
          result: 'SUCCESS',
        }),
      }),
    );

    // Retry on already-revoked session is NOOP
    prisma.userSession.updateMany.mockResolvedValueOnce({ count: 0 });
    prisma.userSession.findFirst.mockResolvedValueOnce({ id: sessionId });
    await expect(service.revokeUserSession(orgId, actorId, userId, sessionId)).resolves.toEqual({
      revoked: false,
      sessionId,
    });

    // Missing session returns 404
    prisma.userSession.updateMany.mockResolvedValueOnce({ count: 0 });
    prisma.userSession.findFirst.mockResolvedValueOnce(null);
    await expect(service.revokeUserSession(orgId, actorId, userId, sessionId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rolls back revokeUserSession transaction when auditLog.create fails', async () => {
    const prisma = makePrisma();
    prisma.user.findFirst.mockResolvedValue({ id: userId });
    prisma.userSession.updateMany.mockResolvedValueOnce({ count: 1 });
    prisma.auditLog.create.mockRejectedValueOnce(new Error('audit write failed'));

    const service = makeService(prisma);
    await expect(service.revokeUserSession(orgId, actorId, userId, sessionId)).rejects.toThrow(
      'audit write failed',
    );
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it('revokeAllUserSessions increments tokenVersion (legacy invalidation) and revokes tracked sessions', async () => {
    const prisma = makePrisma();
    prisma.user.findFirst.mockResolvedValue({ id: userId });
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    prisma.userSession.updateMany.mockResolvedValue({ count: 2 });

    const service = makeService(prisma);
    const result = await service.revokeAllUserSessions(orgId, actorId, userId);

    expect(result).toEqual({ revokedCount: 2 });
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: userId, organizationId: orgId },
      data: { tokenVersion: { increment: 1 } },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: orgId,
          actorUserId: actorId,
          action: 'USER_SESSION_REVOKE_ALL',
          entityId: userId,
          result: 'SUCCESS',
          afterData: { targetUserId: userId, revokedCount: 2 },
        }),
      }),
    );
  });

  it('JwtStrategy and JwtRefreshStrategy fail closed on revoked sessions', async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({
      id: userId,
      organizationId: orgId,
      status: 'Active',
      tokenVersion: 1,
      mustChangePassword: false,
      userRoles: [{ role: { code: 'ADMINISTRATOR' } }],
    });
    prisma.userSession.findFirst.mockResolvedValue(null);

    const jwtStrategy = new JwtStrategy(makeConfig() as unknown as ConfigService, prisma as unknown as PrismaService);
    await expect(jwtStrategy.validate({ sub: userId, tokenVersion: 1, sid: sessionId })).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const jwtRefreshStrategy = new JwtRefreshStrategy(makeConfig() as unknown as ConfigService, prisma as unknown as PrismaService);
    await expect(
      jwtRefreshStrategy.validate({ sub: userId, tokenVersion: 1, sid: sessionId, rv: 0 }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('sanitizeDeviceLabel returns only generic browser/platform labels and never raw UA', () => {
    expect(
      sanitizeDeviceLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
      ),
    ).toBe('Chrome on Windows');
    expect(
      sanitizeDeviceLabel(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0',
      ),
    ).toBe('Edge on Windows');
    expect(
      sanitizeDeviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15'),
    ).toBe('Safari on macOS');
    expect(sanitizeDeviceLabel('custom-client/9.9.9 internal-token=secret')).toBeNull();
    expect(sanitizeDeviceLabel('')).toBeNull();
    expect(sanitizeDeviceLabel(null)).toBeNull();
  });
});
