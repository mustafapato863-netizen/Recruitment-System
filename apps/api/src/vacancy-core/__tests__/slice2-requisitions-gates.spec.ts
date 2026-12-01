import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { VacancyRequest } from '@recruitflow/contracts';
import type { PrismaService } from '../../database/prisma.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import type { VacancyCoreRepository } from '../vacancy-core.repository';
import { VacancyCoreService } from '../vacancy-core.service';

const ORG = '10000000-0000-4000-8000-000000000001';
const now = '2026-11-28T09:00:00.000Z';

function makeRequest(overrides: Partial<VacancyRequest> = {}): VacancyRequest {
  return {
    id: 'req-1',
    organizationId: ORG,
    branchId: 'branch-1',
    positionId: 'pos-1',
    requesterId: 'emp-1',
    submittedById: null,
    requestCode: 'VR-2026-301',
    status: 'Draft',
    requestedHeadcount: 1,
    employmentType: 'Full-time',
    openingType: 'Replacement',
    replacedEmployeeId: null,
    nationalityPreference: [],
    reason: 'Backfill',
    budgetStatus: 'Budgeted',
    budgetMin: 10000,
    budgetMax: 14000,
    budgetCurrency: 'SAR',
    budgetPeriod: 'Monthly',
    criticality: 'Normal',
    targetStartDate: '2026-12-15',
    targetFillDate: '2026-12-30',
    recruitmentTiming: 'After Approval',
    plannedOpenDate: null,
    justification: 'Approved replacement seat',
    jobSummary: 'ICU Nurse',
    description: null,
    responsibilities: null,
    qualifications: 'BLS & Saudi Commission registration',
    benefits: null,
    submittedAt: null,
    approvalRevision: 1,
    approvals: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeService(initial: VacancyRequest = makeRequest(), activeNationalities: string[] = ['Saudi', 'Egyptian']) {
  let stored = structuredClone(initial);
  const repository = {
    getRequest: vi.fn(async () => structuredClone(stored)),
    saveRequest: vi.fn(async (next: VacancyRequest) => {
      stored = structuredClone(next);
      return structuredClone(stored);
    }),
  };
  const users: Record<string, { id: string; managerId: string | null; status: string }> = {
    'emp-1': { id: 'emp-1', managerId: 'mgr-1', status: 'Active' },
    'emp-2': { id: 'emp-2', managerId: 'mgr-2', status: 'Active' },
    'mgr-1': { id: 'mgr-1', managerId: null, status: 'Active' },
    'mgr-2': { id: 'mgr-2', managerId: null, status: 'Active' },
  };
  const prisma = {
    masterDataValue: {
      findMany: vi.fn(async () => activeNationalities.map((name) => ({ name }))),
    },
    user: {
      findFirst: vi.fn(async (args: { where: { id?: string; status?: string } }) => {
        const row = args.where.id ? users[args.where.id] : undefined;
        if (!row) return null;
        if (args.where.status && row.status !== args.where.status) return null;
        return row;
      }),
      findMany: vi.fn().mockResolvedValue([]),
    },
  };
  const service = new VacancyCoreService(
    repository as unknown as VacancyCoreRepository,
    prisma as unknown as PrismaService,
    { create: vi.fn().mockResolvedValue(undefined) } as unknown as NotificationsService,
  );
  return { service, getStored: () => stored };
}

describe('Slice 2 — Requisition validation, nationality preference, and decision gates', () => {
  it('rejects nationalityPreference outside active MasterData nationalities with NATIONALITY_NOT_IN_LIST', async () => {
    const { service } = makeService();

    await expect(
      service.updateRequest(
        'req-1',
        ORG,
        { nationalityPreference: ['Atlantean'] },
        { userId: 'emp-1', roleCodes: ['RECRUITER'] },
      ),
    ).rejects.toMatchObject({
      response: { code: 'NATIONALITY_NOT_IN_LIST' },
    });

    const updated = await service.updateRequest(
      'req-1',
      ORG,
      { nationalityPreference: ['Saudi', 'France', 'Kosovo'] },
      { userId: 'emp-1', roleCodes: ['RECRUITER'] },
    );
    expect(updated.nationalityPreference).toEqual(['Saudi', 'France', 'Kosovo']);
  });

  it('allows Replacement opening type without replacedEmployeeId and clears compensation when set to null', async () => {
    const { service } = makeService(makeRequest({ budgetMin: 12000, budgetMax: 16000 }));
    const updated = await service.updateRequest(
      'req-1',
      ORG,
      { openingType: 'Replacement', budgetMin: null, budgetMax: null },
      { userId: 'emp-1', roleCodes: ['RECRUITER'] },
    );
    expect(updated.openingType).toBe('Replacement');
    expect(updated.replacedEmployeeId).toBeNull();
    expect(updated.budgetMin).toBeNull();
    expect(updated.budgetMax).toBeNull();
  });

  it('enforces requester/manager ownership on updateRequest and submitRequest', async () => {
    const { service } = makeService();

    await expect(
      service.updateRequest('req-1', ORG, { reason: 'Hijack' }, { userId: 'emp-2', roleCodes: ['RECRUITER'] }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await expect(
      service.submitRequest('req-1', ORG, 'emp-2', {}, ['RECRUITER']),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const submitted = await service.submitRequest('req-1', ORG, 'emp-1', {}, ['RECRUITER']);
    expect(submitted.status).toBe('Pending Approval');
  });

  it('requires a comment of at least 3 characters for Request Changes and Reject decisions', async () => {
    const { service } = makeService();
    await service.submitRequest('req-1', ORG, 'emp-1', {}, ['RECRUITER']);

    await expect(
      service.requestChanges('req-1', ORG, 'mgr-1', ['HIRING_MANAGER'], { comment: 'no' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.rejectRequest('req-1', ORG, 'mgr-1', ['HIRING_MANAGER'], { comment: '   ' }),
    ).rejects.toMatchObject({ response: { code: 'COMMENT_REQUIRED' } });

    const returned = await service.requestChanges('req-1', ORG, 'mgr-1', ['HIRING_MANAGER'], {
      comment: 'Clarify shift allowance budget.',
    });
    expect(returned.status).toBe('Changes Requested');
    expect(returned.approvals.find((a) => a.status === 'Changes Requested')?.comment).toBe('Clarify shift allowance budget.');
  });
});
