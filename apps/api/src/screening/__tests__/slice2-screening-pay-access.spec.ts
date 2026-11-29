import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service';
import type { AccessControlService } from '../../access-control/access-control.service';
import { ScreeningService } from '../screening.service';
import { assertStageGate } from '../../applications/application-gates';

const ORG = '10000000-0000-4000-8000-000000000001';

describe('Slice 2 — Screening pay visibility, incomparable data, and stage gate', () => {
  function makeScreeningHarness(latestLog: Record<string, unknown> | null) {
    const prisma = {
      application: {
        findFirst: vi.fn(async () => ({
          id: 'app-1',
          organizationId: ORG,
          stage: 'Screening',
          version: 1,
          candidate: { firstName: 'Nora', lastName: 'Salem' },
          vacancy: {
            position: { title: 'Clinical Pharmacist' },
            vacancyRequest: {
              budgetMin: 10000,
              budgetMax: 14000,
              budgetCurrency: 'SAR',
              budgetPeriod: 'Monthly',
            },
          },
          screeningLogs: latestLog ? [latestLog] : [],
        })),
      },
      screeningLog: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'log-1',
          applicationId: data.applicationId,
          screenerId: data.screenerId,
          screenerName: 'Recruiter One',
          outcome: data.outcome,
          method: data.method ?? 'Phone',
          evidenceSource: data.evidenceSource ?? 'Phone screen',
          nextStep: data.nextStep ?? 'Keep in screening',
          notes: data.notes,
          noticePeriodDays: data.noticePeriodDays ?? null,
          currentSalary: data.currentSalary ?? null,
          expectedSalary: data.expectedSalary ?? null,
          salaryCurrency: data.salaryCurrency ?? '',
          salaryPeriod: data.salaryPeriod ?? null,
          screenedAt: data.screenedAt ?? new Date('2026-11-28T12:00:00.000Z'),
          createdAt: new Date('2026-11-28T12:00:00.000Z'),
        })),
      },
      auditLog: { create: vi.fn(async () => ({})) },
    };
    const accessControl = {
      assertApplicationAccess: vi.fn(async () => undefined),
      getApplicationVisibilityWhere: vi.fn(async () => ({ organizationId: ORG })),
    };
    return {
      service: new ScreeningService(prisma as unknown as PrismaService, accessControl as unknown as AccessControlService),
      prisma,
    };
  }

  it('hides latestCurrentSalary when viewSalary is false and reveals it with within fit when true', async () => {
    const latest = {
      expectedSalary: 12000,
      currentSalary: 9500,
      salaryCurrency: 'SAR',
      salaryPeriod: 'Monthly',
    };
    const { service } = makeScreeningHarness(latest);

    const restricted = await service.getScreeningContext(ORG, 'app-1', undefined, { viewSalary: false });
    expect('latestCurrentSalary' in restricted).toBe(false);
    expect(restricted.latestExpectedSalary).toEqual({ amount: 12000, currency: 'SAR', period: 'Monthly' });
    expect(restricted.salaryFit).toBe('within');

    const authorized = await service.getScreeningContext(ORG, 'app-1', undefined, { viewSalary: true });
    expect(authorized.latestCurrentSalary).toEqual({ amount: 9500, currency: 'SAR', period: 'Monthly' });
    expect(authorized.salaryFit).toBe('within');
  });

  it('never infers salaryCurrency or salaryPeriod on createScreeningLog or incomparable context', async () => {
    const { service, prisma } = makeScreeningHarness({
      expectedSalary: 13000,
      currentSalary: null,
      salaryCurrency: '',
      salaryPeriod: null,
    });

    const ctx = await service.getScreeningContext(ORG, 'app-1', undefined, { viewSalary: true });
    expect(ctx.salaryFit).toBe('incomparable');

    await service.createScreeningLog(ORG, 'rec-1', {
      applicationId: 'app-1',
      outcome: 'Passed',
      method: 'Phone',
      evidenceSource: 'Phone screen',
      notes: 'Good clinical skills',
      expectedSalary: 13000,
    } as never, { viewSalary: true });

    expect(prisma.screeningLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          salaryCurrency: '',
          salaryPeriod: null,
        }),
      }),
    );
  });

  it('assertStageGate requires expected salary for both Applied -> Interview and Screening -> Interview', async () => {
    const makeTx = (expectedSalary: number | null) => ({
      screeningLog: {
        findFirst: vi.fn(async (args: { where?: { expectedSalary?: { not: null } } }) => {
          if (args.where?.expectedSalary?.not === null) {
            return expectedSalary === null ? null : { expectedSalary };
          }
          return { notes: 'Screened cleanly', expectedSalary };
        }),
      },
      interview: { findMany: vi.fn(async () => []) },
    });

    for (const stage of ['Applied', 'Screening']) {
      await expect(
        assertStageGate(makeTx(null) as never, { id: 'app-1', stage }, 'Interview'),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        assertStageGate(makeTx(null) as never, { id: 'app-1', stage }, 'Interview'),
      ).rejects.toMatchObject({ response: { code: 'EXPECTED_SALARY_REQUIRED' } });
    }

    await expect(
      assertStageGate(makeTx(12000) as never, { id: 'app-1', stage: 'Screening' }, 'Interview'),
    ).resolves.toBeUndefined();
  });
});
