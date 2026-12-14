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
    targetFillDate: '2026-12-31',
    assignedEmployeeId: 'u-recruiter',
    gradeId: null,
    ...overrides,
  } as unknown as VacancyRequest;
}

function harness(req: VacancyRequest) {
  const transaction = vi.fn();
  const deps = {
    prisma: { $transaction: transaction },
    repository: {
      getVacancyByRequestId: vi.fn().mockResolvedValue(null),
      nextVacancyCode: vi.fn().mockResolvedValue('VAC-2026-009'),
    },
    requireRequest: vi.fn().mockResolvedValue(req),
    isRequesterOrManager: vi.fn().mockResolvedValue(true),
    isInReportingTree: vi.fn().mockResolvedValue(true),
    holdsPermission: vi.fn().mockResolvedValue(true),
    validateRequestPlan: vi.fn(),
    assertAssigneeInTree: vi.fn().mockResolvedValue(undefined),
    notifyVacancyOpening: vi.fn().mockResolvedValue(undefined),
    findActiveRoleUserIds: vi.fn().mockResolvedValue([]),
    notify: vi.fn().mockResolvedValue(undefined),
  };
  return { deps: deps as unknown as RequestLifecycleDeps, transaction, depsRaw: deps };
}

describe('activating a requisition without a grade', () => {
  it('is refused with GRADE_REQUIRED before anything is created', async () => {
    const { deps, transaction } = harness(request({ gradeId: null }));
    await expect(activateVacancyRequest(deps, 'req-1', ORG, 'u-admin', {}))
      .rejects.toMatchObject({ response: { code: 'GRADE_REQUIRED', field: 'gradeId' } });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('lets a requisition that carries a grade through to activation', async () => {
    const { deps, depsRaw } = harness(request({ gradeId: 'grade-1' }));
    await expect(activateVacancyRequest(deps, 'req-1', ORG, 'u-admin', {})).rejects.not.toMatchObject({
      response: { code: 'GRADE_REQUIRED' },
    });
    expect(depsRaw.validateRequestPlan).toHaveBeenCalled();
  });
});
