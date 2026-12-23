import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AuthUser } from '@recruitflow/contracts';
import type { PrismaService } from '../../database/prisma.service';
import type { UserPermissionsService } from '../../common/user-permissions.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import { normalizeError } from '../../common/errors/error-normalizer';
import { DECISION_OUTCOME, OfferDecisionService, monthlyBase } from '../offer-decision.service';

describe('B7 base pay for the band check', () => {
  it('counts Salary components only (allowances and benefits excluded), annual / 12', () => {
    expect(monthlyBase([
      { type: 'Salary', amount: 12000, currency: 'aed', frequency: 'Monthly' },
      { type: 'Allowance', amount: 5000, currency: 'AED', frequency: 'Monthly' },
      { type: 'Benefit', amount: 900, currency: 'AED', frequency: 'Monthly' },
    ])).toEqual({ amount: 12000, currency: 'AED' });
    expect(monthlyBase([{ type: 'Salary', amount: 120000, currency: 'EGP', frequency: 'Annual' }])).toEqual({ amount: 10000, currency: 'EGP' });
    expect(monthlyBase([{ type: 'Allowance', amount: 5000, currency: 'AED', frequency: 'Monthly' }])).toBeNull();
    expect(() => monthlyBase([{ type: 'Salary', amount: 1, currency: 'AED', frequency: null }, { type: 'Salary', amount: 1, currency: 'EGP', frequency: null }])).toThrow();
  });
  it('maps decisions to B5 version states', () => {
    expect(DECISION_OUTCOME.Approve.version).toBe('Approved');
    expect(DECISION_OUTCOME.RequestChanges.version).toBe('Changes Requested');
    expect(DECISION_OUTCOME.Reject.version).toBe('Withdrawn');
  });
  it('offer pay uses canSeePay (OFFER_PAY_VIEW); screening salary uses canSeeCurrentSalary (VIEW_CURRENT_SALARY)', () => {
    const offers = readFileSync(join(__dirname, '../../offers/offers.controller.ts'), 'utf8');
    const screening = readFileSync(join(__dirname, '../../screening/screening.controller.ts'), 'utf8');
    const rule = readFileSync(join(__dirname, '../../common/access/pay-visibility.ts'), 'utf8');
    expect(rule).toContain("PAY_VIEW_PERMISSION = 'OFFER_PAY_VIEW'");
    expect(rule).toContain("CURRENT_SALARY_PERMISSION = 'VIEW_CURRENT_SALARY'");
    expect(offers).toContain('canSeePay(');
    expect(offers).not.toContain('canSeeCurrentSalary');
    expect(screening).toContain('canSeeCurrentSalary(');
    expect(screening).not.toContain('canSeePay(');
  });
});

describe('R1 OfferDecisionService compensation accuracy, preservation, confirmation & stale-version guards', () => {
  const ORG = '10000000-0000-4000-8000-000000000001';
  const updatedAt = new Date('2026-10-01T12:00:00.000Z');
  const mgr: AuthUser = { userId: 'u-mgr', organizationId: ORG, tokenVersion: 1, roleCodes: ['HIRING_MANAGER'] };

  function decisionHarness(existingComponents: Array<{ id: string; type: string; name: string; amount: number; currency: string; frequency: string; isTaxable: boolean }>, canSeePay = true) {
    const auditLogs: Array<Record<string, unknown>> = [];
    const tx = {
      offerVersion: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({}),
        findUnique: vi.fn().mockResolvedValue({ status: 'Pending Approval', versionNumber: 1 }),
      },
      offerComponent: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      offer: { update: vi.fn().mockResolvedValue({}) },
      offerApproval: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      offerVersionDecision: {
        create: vi.fn().mockResolvedValue({ id: 'dec-1', fromStatus: 'Pending Approval', toStatus: 'Approved', createdAt: new Date() }),
      },
      auditLog: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { auditLogs.push(data); return data; }),
      },
    };
    const prisma = {
      offerVersion: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'ov-1',
          offerId: 'off-1',
          versionNumber: 1,
          status: 'Pending Approval',
          approvalStatus: 'Pending',
          submittedById: 'u-owner',
          updatedAt,
          components: existingComponents,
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
                primaryRecruiterId: 'u-owner',
                assignments: [],
                vacancyRequest: { gradeId: 'g-1', grade: { name: 'G6' }, budgetMin: null, budgetMax: null, budgetCurrency: null, budgetPeriod: null },
              },
            },
          },
        }),
      },
      vacancyAssignment: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      user: {
        findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (
          where.id === 'u-owner'
            ? { managerId: 'u-mgr', status: 'Active' }
            : where.id === 'u-mgr'
              ? { managerId: null, status: 'Active' }
              : null
        )),
        findMany: vi.fn().mockResolvedValue([{ id: 'u-owner', managerId: 'u-mgr' }, { id: 'u-mgr', managerId: null }]),
        findFirst: vi.fn().mockResolvedValue({ id: 'u-mgr' }),
      },
      gradeBand: {
        findFirst: vi.fn().mockResolvedValue({ id: 'gb-1', minMonthlyBase: 10000, maxMonthlyBase: 20000 }),
      },
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const permissions = {
      hasPermission: vi.fn().mockResolvedValue(canSeePay),
    };
    const notifications = { create: vi.fn().mockResolvedValue(undefined) };
    const service = new OfferDecisionService(
      prisma as unknown as PrismaService,
      permissions as unknown as UserPermissionsService,
      notifications as unknown as NotificationsService,
    );
    return { service, prisma, tx, auditLogs };
  }

  it('preserves unchanged component IDs, Benefit rows, and Annual/Once frequencies when editing base salary', async () => {
    const existing = [
      { id: 'c-sal', type: 'Salary', name: 'Basic', amount: 12000, currency: 'AED', frequency: 'Monthly', isTaxable: true },
      { id: 'c-allow', type: 'Allowance', name: 'Annual Housing', amount: 12000, currency: 'AED', frequency: 'Annual', isTaxable: true },
      { id: 'c-ben', type: 'Benefit', name: 'Sign-on Bonus', amount: 5000, currency: 'AED', frequency: 'Once', isTaxable: false },
    ];
    const { service, tx, auditLogs } = decisionHarness(existing);

    await service.decide(mgr, 'off-1', 'ov-1', {
      decision: 'Approve',
      components: [
        { id: 'c-sal', type: 'Salary', name: 'Basic', amount: 14000, currency: 'AED', frequency: 'Monthly', isTaxable: true },
        { id: 'c-allow', type: 'Allowance', name: 'Annual Housing', amount: 12000, currency: 'AED', frequency: 'Annual', isTaxable: true },
        { id: 'c-ben', type: 'Benefit', name: 'Sign-on Bonus', amount: 5000, currency: 'AED', frequency: 'Once', isTaxable: false },
      ],
      confirmCompensationChange: true,
    }, { requireExplicitConfirmation: true });

    // Only c-sal was superseded; c-allow and c-ben kept their exact IDs and stayed active
    expect(tx.offerComponent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c-sal'] }, offerVersionId: 'ov-1', supersededAt: null },
      data: { supersededAt: expect.any(Date) },
    });
    expect(tx.offerComponent.createMany).toHaveBeenCalledWith({
      data: [{ type: 'Salary', name: 'Basic', amount: 14000, currency: 'AED', frequency: 'Monthly', isTaxable: true, offerVersionId: 'ov-1' }],
    });
    // Recurring monthlyPackage excludes Once (14000 + 12000/12 = 15000), annualFixed = 14000*12 + 12000 = 180000
    expect(tx.offerVersion.update).toHaveBeenCalledWith({
      where: { id: 'ov-1' },
      data: { monthlyPackage: 15000, annualFixed: 180000 },
    });
    expect(auditLogs.some((l) => l.action === 'OFFER_COMPENSATION_CHANGED')).toBe(true);
    const decisionAudit = auditLogs.find((l) => l.action === 'OFFER_MANAGER_DECISION');
    expect(decisionAudit?.beforeData).toMatchObject({ summary: { monthlyRecurringTotal: 12000, annualRecurringTotal: 12000, oneTimeTotal: 5000 } });
    expect(decisionAudit?.afterData).toMatchObject({ summary: { monthlyRecurringTotal: 14000, annualRecurringTotal: 12000, oneTimeTotal: 5000 } });
  });

  it('legacy { basePay, currency, allowances } preserves existing Allowance IDs with isTaxable: false and Benefit rows untouched', async () => {
    const existing = [
      { id: 'c-sal', type: 'Salary', name: 'Basic', amount: 12000, currency: 'AED', frequency: 'Monthly', isTaxable: true },
      { id: 'c-allow', type: 'Allowance', name: 'Housing', amount: 3000, currency: 'AED', frequency: 'Monthly', isTaxable: false },
      { id: 'c-ben', type: 'Benefit', name: 'Relocation', amount: 5000, currency: 'AED', frequency: 'Once', isTaxable: false },
    ];
    const { service, tx } = decisionHarness(existing);

    await service.decide(mgr, 'off-1', 'ov-1', {
      decision: 'Approve',
      basePay: 13000,
      currency: 'AED',
      allowances: [{ name: 'Housing', amount: 3000, frequency: 'Monthly' }],
      confirmCompensationChange: true,
    }, { requireExplicitConfirmation: true });

    expect(tx.offerComponent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c-sal'] }, offerVersionId: 'ov-1', supersededAt: null },
      data: { supersededAt: expect.any(Date) },
    });
    expect(tx.offerVersion.update).toHaveBeenCalledWith({
      where: { id: 'ov-1' },
      data: { monthlyPackage: 16000, annualFixed: 192000 },
    });
  });

  it('legacy { basePay, currency } without allowances preserves existing Allowance and Benefit rows untouched', async () => {
    const existing = [
      { id: 'c-sal', type: 'Salary', name: 'Basic', amount: 12000, currency: 'AED', frequency: 'Monthly', isTaxable: true },
      { id: 'c-allow', type: 'Allowance', name: 'Housing', amount: 3000, currency: 'AED', frequency: 'Monthly', isTaxable: true },
      { id: 'c-ben', type: 'Benefit', name: 'Relocation', amount: 5000, currency: 'AED', frequency: 'Once', isTaxable: false },
    ];
    const { service, tx } = decisionHarness(existing);

    await service.decide(mgr, 'off-1', 'ov-1', {
      decision: 'Approve',
      basePay: 13000,
      currency: 'AED',
      confirmCompensationChange: true,
    }, { requireExplicitConfirmation: true });

    expect(tx.offerComponent.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c-sal'] }, offerVersionId: 'ov-1', supersededAt: null },
      data: { supersededAt: expect.any(Date) },
    });
    expect(tx.offerVersion.update).toHaveBeenCalledWith({
      where: { id: 'ov-1' },
      data: { monthlyPackage: 16000, annualFixed: 192000 },
    });
  });

  it('requires explicit confirmation on HTTP compensation edits and normalizes safe diff details', async () => {
    const existing = [
      { id: 'c-sal', type: 'Salary', name: 'Basic', amount: 12000, currency: 'AED', frequency: 'Monthly', isTaxable: true },
    ];
    const { service } = decisionHarness(existing);

    const err = await service.decide(mgr, 'off-1', 'ov-1', {
      decision: 'Approve',
      basePay: 13500,
      currency: 'AED',
    }, { requireExplicitConfirmation: true }).catch((e) => e);

    const normalized = normalizeError(err);
    expect(normalized).toMatchObject({
      statusCode: 409,
      code: 'COMPENSATION_CHANGE_CONFIRMATION_REQUIRED',
      details: {
        requiresConfirmation: true,
        diff: { hasPayChange: true },
      },
    });

    await expect(service.decide(mgr, 'off-1', 'ov-1', {
      decision: 'Approve',
      confirmCompensationChange: false,
    })).rejects.toMatchObject({ response: { code: 'COMPENSATION_CHANGE_CONFIRMATION_REQUIRED' } });
  });

  it('rejects stale expectedUpdatedAt / expectedVersionNumber and concurrent duplicate decisions with 409', async () => {
    const existing = [
      { id: 'c-sal', type: 'Salary', name: 'Basic', amount: 12000, currency: 'AED', frequency: 'Monthly', isTaxable: true },
    ];
    const { service, tx } = decisionHarness(existing);

    await expect(service.decide(mgr, 'off-1', 'ov-1', {
      decision: 'Approve',
      expectedUpdatedAt: '2026-10-01T11:59:59.000Z',
    })).rejects.toMatchObject({ response: { code: 'OFFER_VERSION_CONFLICT' } });

    await expect(service.decide(mgr, 'off-1', 'ov-1', {
      decision: 'Approve',
      expectedVersionNumber: 2,
    })).rejects.toMatchObject({ response: { code: 'OFFER_VERSION_CONFLICT' } });

    tx.offerVersion.updateMany.mockResolvedValueOnce({ count: 0 });
    tx.offerVersion.findUnique.mockResolvedValueOnce({ status: 'Approved', versionNumber: 1 });
    await expect(service.decide(mgr, 'off-1', 'ov-1', {
      decision: 'Approve',
      expectedUpdatedAt: updatedAt.toISOString(),
    })).rejects.toMatchObject({ response: { code: 'OFFER_NOT_PENDING_APPROVAL' } });
  });
});
