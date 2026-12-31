import { describe, expect, it, vi } from 'vitest';
import type { VacancyRequest } from '@recruitflow/contracts';
import { activateVacancyRequest, type RequestLifecycleDeps } from '../vacancy-core-activation.helper';

const ORG = '10000000-0000-4000-8000-000000000001';

function request(overrides: Partial<VacancyRequest> = {}): VacancyRequest {
  return {
    id: 'req-1',
    requestCode: 'REQ-2026-001',
    organizationId: ORG,
    status: 'Approved',
    requesterId: 'u-manager',
    branchId: 'branch-1',
    positionId: 'position-1',
    requestedHeadcount: 1,
    targetFillDate: '2026-12-31',
    assignedEmployeeId: 'u-recruiter',
    gradeId: null,
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  } as unknown as VacancyRequest;
}

function harness(req: VacancyRequest) {
  const user = { findFirst: vi.fn().mockResolvedValue({ status: 'Active', userRoles: [] }) };
  const write = {
    user,
    vacancy: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn(), update: vi.fn() },
    vacancyStatusHistory: { create: vi.fn() },
    vacancyAssignment: { updateMany: vi.fn(), findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
    vacancyRequest: {
      findFirst: vi.fn().mockResolvedValue({
        id: req.id,
        status: req.status,
        requestCode: req.requestCode,
        updatedAt: new Date(req.updatedAt),
      }),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const transaction = vi.fn((run: (tx: typeof write) => unknown) => run(write));
  const deps = {
    prisma: { user, $transaction: transaction },
    repository: {
      getVacancyByRequestId: vi.fn().mockResolvedValue(null),
      getVacancy: vi.fn().mockResolvedValue({ vacancyCode: 'VAC-2026-009', status: 'Open' }),
      nextVacancyCode: vi.fn().mockResolvedValue('VAC-2026-009'),
    },
    requireRequest: vi.fn().mockResolvedValueOnce(req).mockResolvedValueOnce({ ...req, status: 'Converted to Vacancy' }),
    isRequesterOrManager: vi.fn().mockResolvedValue(true),
    isInReportingTree: vi.fn().mockResolvedValue(true),
    holdsPermission: vi.fn().mockResolvedValue(true),
    validateRequestPlan: vi.fn(),
    assertAssigneeInTree: vi.fn().mockResolvedValue(undefined),
    notifyVacancyOpening: vi.fn().mockResolvedValue(undefined),
    findActiveRoleUserIds: vi.fn().mockResolvedValue([]),
    notify: vi.fn().mockResolvedValue(undefined),
  };
  return { deps: deps as unknown as RequestLifecycleDeps, write };
}

describe('activating a requisition', () => {
  it.each([null, 'grade-1'])('activates an approved requisition with gradeId=%s', async (gradeId) => {
    const { deps, write } = harness(request({ gradeId }));
    await expect(activateVacancyRequest(deps, 'req-1', ORG, 'u-admin', {})).resolves.toMatchObject({
      request: { status: 'Converted to Vacancy', gradeId },
      vacancy: { status: 'Open' },
      idempotent: false,
    });
    expect(write.vacancy.create).toHaveBeenCalledWith({ data: expect.objectContaining({ vacancyRequestId: 'req-1', status: 'Open' }) });
    expect(write.vacancyRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: 'req-1', organizationId: ORG, status: 'Approved' }),
      data: expect.objectContaining({ status: 'Converted to Vacancy', assignedEmployeeId: 'u-recruiter' }),
    });
  });
});
