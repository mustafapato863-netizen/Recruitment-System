import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import type { PrismaService } from '../../database/prisma.service';
import type { UserPermissionsService } from '../../common/user-permissions.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import type { GradeBandsService } from '../grade-bands.service';
import type { ReassignService } from '../reassign.service';
import { ManagerDecisionController } from '../manager-decision.controller';
import { OfferDecisionService } from '../offer-decision.service';

const ORG = '10000000-0000-4000-8000-000000000001';
const mgr: AuthUser = { userId: 'u-mgr', organizationId: ORG, tokenVersion: 1, roleCodes: ['HIRING_MANAGER'] };
const admin: AuthUser = { userId: 'u-admin', organizationId: ORG, tokenVersion: 1, roleCodes: ['ADMINISTRATOR'] };

function makeDecisionHarness(versionOverrides: Record<string, unknown> = {}) {
  const tx = {
    offerVersion: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      update: vi.fn().mockResolvedValue({}),
      findUnique: vi.fn().mockResolvedValue({ status: 'Pending Approval', versionNumber: 1, lockVersion: 4 }),
    },
    offerComponent: { updateMany: vi.fn(), createMany: vi.fn() },
    offer: { update: vi.fn().mockResolvedValue({}) },
    offerApproval: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    offerVersionDecision: {
      create: vi.fn().mockResolvedValue({
        id: 'dec-1',
        fromStatus: 'Pending Approval',
        toStatus: 'Withdrawn',
        createdAt: new Date('2026-12-20T10:00:00Z'),
      }),
    },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  };
  const prisma = {
    offerVersion: {
      findFirst: vi.fn().mockResolvedValue({
        id: 'ov-1',
        offerId: 'off-1',
        versionNumber: 1,
        lockVersion: 2,
        status: 'Pending Approval',
        approvalStatus: 'Pending',
        submittedById: 'u-owner',
        updatedAt: new Date('2026-12-20T09:00:00Z'),
        components: [{ id: 'c-sal', type: 'Salary', name: 'Basic', amount: 12000, currency: 'AED', frequency: 'Monthly', isTaxable: true }],
        offer: {
          id: 'off-1',
          offerCode: 'OFF-1',
          organizationId: ORG,
          currentVersionId: 'ov-1',
          application: {
            vacancyId: 'vac-1',
            primaryRecruiterId: 'u-owner',
            taskOwnerId: null,
            vacancy: {
              branchId: 'br-1',
              branch: { name: 'HQ' },
              vacancyRequest: { gradeId: 'g-1', grade: { name: 'G6' }, budgetMin: null, budgetMax: null, budgetCurrency: null, budgetPeriod: null },
            },
          },
        },
        ...versionOverrides,
      }),
    },
    vacancyAssignment: { findMany: vi.fn().mockResolvedValue([]) },
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        where.id === 'u-owner' ? { managerId: 'u-mgr' } : { status: 'Active' },
      ),
    },
    gradeBand: { findFirst: vi.fn().mockResolvedValue({ id: 'gb-1', minMonthlyBase: 10000, maxMonthlyBase: 20000 }) },
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const permissions = { hasPermission: vi.fn().mockResolvedValue(true) };
  const notifications = { create: vi.fn().mockResolvedValue(undefined) };
  const service = new OfferDecisionService(
    prisma as unknown as PrismaService,
    permissions as unknown as UserPermissionsService,
    notifications as unknown as NotificationsService,
  );
  const controller = new ManagerDecisionController(
    {} as GradeBandsService,
    service,
    {} as ReassignService,
  );
  return { service, controller, prisma, tx };
}

describe('R6 OfferDecisionService & ManagerDecisionController workflow rules', () => {
  it('enforces lockVersion optimistic concurrency and increments lockVersion atomically', async () => {
    const { service, tx } = makeDecisionHarness();

    await expect(
      service.decide(mgr, 'off-1', 'ov-1', {
        decision: 'Approve',
        expectedLockVersion: 1,
      }),
    ).rejects.toMatchObject({ response: { code: 'OFFER_LOCK_CONFLICT', details: { currentLockVersion: 2, expectedVersion: 1 } } });

    tx.offerVersion.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.decide(mgr, 'off-1', 'ov-1', {
        decision: 'Approve',
        expectedLockVersion: 2,
      }),
    ).rejects.toMatchObject({ response: { code: 'OFFER_LOCK_CONFLICT', details: { currentLockVersion: 4, expectedVersion: 2 } } });

    await service.decide(mgr, 'off-1', 'ov-1', {
      decision: 'Reject',
      reason: 'Candidate withdrew interest',
      expectedLockVersion: 2,
    });
    expect(tx.offerVersion.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'ov-1', status: 'Pending Approval', lockVersion: 2 }),
      data: expect.objectContaining({ status: 'Withdrawn', approvalStatus: 'Rejected', lockVersion: { increment: 1 } }),
    }));
  });

  it('HTTP controller requires >= 3 char reason on Reject and RequestChanges, and blocks ADMINISTRATOR', async () => {
    const { controller } = makeDecisionHarness();

    await expect(
      controller.decide(mgr, 'off-1', 'ov-1', { decision: 'Reject', reason: 'no' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      controller.decide(mgr, 'off-1', 'ov-1', { decision: 'RequestChanges', reason: 'ab' }),
    ).rejects.toMatchObject({ response: { code: 'DECISION_REASON_REQUIRED', field: 'reason' } });

    await expect(
      controller.decide(admin, 'off-1', 'ov-1', { decision: 'Approve' }),
    ).rejects.toMatchObject({ response: { code: 'OFFER_DECISION_NOT_MANAGER' } });
  });
});
