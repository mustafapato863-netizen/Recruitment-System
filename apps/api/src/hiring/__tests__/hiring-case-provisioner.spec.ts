import { describe, expect, it, vi } from 'vitest';
import { HiringCaseProvisioner } from '../hiring-case-provisioner';

describe('HiringCaseProvisioner', () => {
  const provisioner = new HiringCaseProvisioner();

  it('creates HiringCase, RequirementSnapshot, compliance items, and FINAL_HIRING_APPROVER idempotently', async () => {
    const createMock = vi.fn().mockResolvedValue({
      id: 'hc-1',
      status: 'Pending Compliance',
      approvals: [{ id: 'ap-1', roleCode: 'FINAL_HIRING_APPROVER', status: 'Pending' }],
      complianceRequirements: [],
    });
    const tx = {
      hiringCase: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: createMock,
        update: vi.fn(),
      },
      offer: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'off-1',
          versions: [{ id: 'ov-1', proposedJoiningDate: new Date('2027-01-15T00:00:00Z') }],
        }),
      },
      application: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'app-1',
          organizationId: 'org-1',
          primaryRecruiterId: 'rec-1',
          vacancy: {
            primaryRecruiterId: 'rec-1',
            position: { metadata: { requirementProfile: 'technical' } },
          },
        }),
      },
      joiningCheck: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      hiringCaseApproval: {
        create: vi.fn(),
      },
    };

    const created = await provisioner.ensureForAcceptedOffer(tx as never, 'app-1', 'rec-1');
    expect(created).toMatchObject({ id: 'hc-1', status: 'Pending Compliance' });
    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: 'org-1',
          applicationId: 'app-1',
          offerId: 'off-1',
          status: 'Pending Compliance',
          requirementSnapshot: { profile: 'technical', checks: ['ID', 'CONTRACT'] },
          approvals: { create: [{ roleCode: 'FINAL_HIRING_APPROVER', status: 'Pending' }] },
        }),
      }),
    );
  });

  it('is idempotent when a HiringCase already exists for the application', async () => {
    const existing = {
      id: 'hc-existing',
      plannedJoiningDate: null,
      approvals: [{ id: 'ap-1', roleCode: 'FINAL_HIRING_APPROVER', status: 'Pending' }],
      complianceRequirements: [],
    };
    const tx = {
      hiringCase: {
        findFirst: vi.fn().mockResolvedValue(existing),
        create: vi.fn(),
        update: vi.fn().mockResolvedValue({ ...existing, plannedJoiningDate: new Date('2027-02-01T00:00:00Z') }),
      },
      offer: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'off-1',
          versions: [{ id: 'ov-1', proposedJoiningDate: new Date('2027-02-01T00:00:00Z') }],
        }),
      },
      application: { findUnique: vi.fn() },
      joiningCheck: { findMany: vi.fn() },
      hiringCaseApproval: { create: vi.fn() },
    };

    const result = await provisioner.ensureForAcceptedOffer(tx as never, 'app-1', 'rec-1');
    expect(tx.hiringCase.create).not.toHaveBeenCalled();
    expect(tx.hiringCase.update).toHaveBeenCalled();
    expect(result?.id).toBe('hc-existing');
  });
});
