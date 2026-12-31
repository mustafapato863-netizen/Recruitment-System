import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import type { PrismaService } from '../../database/prisma.service';
import type { AccessControlService } from '../../access-control/access-control.service';
import type { NotificationsService } from '../../notifications/notifications.service';
import type { UserPermissionsService } from '../../common/user-permissions.service';
import type { HiringCaseProvisioner } from '../../hiring/hiring-case-provisioner';
import type { WorkflowReadinessService } from '../../applications/workflow-readiness.service';
import { OffersController } from '../offers.controller';
import { OffersService } from '../offers.service';

const ORG = '10000000-0000-4000-8000-000000000001';
const actor = (roleCodes: string[], userId = 'u-approver'): AuthUser => ({
  userId,
  organizationId: ORG,
  tokenVersion: 1,
  roleCodes,
});

function createOfferHarness(overrides?: {
  hasPayView?: boolean;
  provisioner?: Pick<HiringCaseProvisioner, 'ensureForAcceptedOffer'>;
  readiness?: Pick<WorkflowReadinessService, 'computeBatchForApplications' | 'toLightweight'>;
}) {
  const notifications = { create: vi.fn().mockResolvedValue(undefined) };
  const userPermissions = {
    hasPermission: vi.fn().mockResolvedValue(overrides?.hasPayView ?? true),
  };
  const tx = {
    offerVersion: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      update: vi.fn().mockResolvedValue({}),
      create: vi.fn().mockResolvedValue({ id: 'v2' }),
      findUnique: vi.fn().mockResolvedValue({ status: 'Pending Approval', lockVersion: 1 }),
      count: vi.fn().mockResolvedValue(1),
    },
    offerApproval: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      create: vi.fn().mockResolvedValue({ id: 'ap-new' }),
      count: vi.fn().mockResolvedValue(0),
    },
    offer: { update: vi.fn().mockResolvedValue({}) },
    offerVersionDecision: { create: vi.fn().mockResolvedValue({ id: 'dec-1' }) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    application: {
      findFirst: vi.fn().mockResolvedValue({ id: 'app-1', stage: 'Offer', vacancy: { status: 'Open', vacancyRequest: { status: 'Converted to Vacancy' } } }),
      findUnique: vi.fn().mockResolvedValue({ id: 'app-1', stage: 'Offer' }),
      update: vi.fn().mockResolvedValue({}),
    },
    applicationStatusHistory: { create: vi.fn().mockResolvedValue({}) },
    hiringCase: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    pipelineTemplate: {
      findFirst: vi.fn().mockResolvedValue({
        stages: [
          { id: 's1', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer' },
          { id: 's2', name: 'Pre-Hire', stageType: 'Pre-Hire', behaviorCode: 'Pre-Hire' },
          { id: 's3', name: 'Joined', stageType: 'Joined', behaviorCode: 'Joined' },
        ],
      }),
    },
  };
  const prisma = {
    offer: { findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    offerVersion: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      count: vi.fn().mockResolvedValue(1),
    },
    offerApproval: {
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
    application: {
      findUnique: vi.fn().mockResolvedValue({ primaryRecruiterId: 'u-recruiter', taskOwnerId: null, vacancyId: 'vac-1' }),
      findFirst: vi.fn().mockResolvedValue({ primaryRecruiterId: 'u-recruiter', vacancy: { primaryRecruiter: { managerId: 'u-approver' } } }),
    },
    vacancyAssignment: { findMany: vi.fn().mockResolvedValue([]) },
    gradeBand: {
      findFirst: vi.fn().mockResolvedValue({ id: 'gb-1', minMonthlyBase: 10000, maxMonthlyBase: 20000 }),
    },
    user: {
      findMany: vi.fn().mockResolvedValue([{ id: 'u-recruiter' }]),
      findFirst: vi.fn().mockResolvedValue({ id: 'u-approver' }),
    },
    emailTemplate: { findFirst: vi.fn().mockResolvedValue({ id: 'tpl-1', status: 'Active', subject: 'Offer', bodyTemplate: 'Hello {{candidateName}}' }) },
    whatsAppTemplate: { findFirst: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const accessControl = {
    getApplicationVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: ORG }),
    getApplicationReadVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: ORG }),
    assertApplicationAccess: vi.fn().mockResolvedValue(undefined),
  };
  const service = new OffersService(
    prisma as unknown as PrismaService,
    notifications as unknown as NotificationsService,
    accessControl as unknown as AccessControlService,
    undefined,
    userPermissions as unknown as UserPermissionsService,
    overrides?.provisioner as HiringCaseProvisioner | undefined,
    overrides?.readiness as WorkflowReadinessService | undefined,
  );
  return { service, prisma, tx, notifications, userPermissions };
}

function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => collectKeys(v, keys));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      keys.add(k);
      collectKeys(v, keys);
    }
  }
  return keys;
}

describe('R6 standardized offer approval workflow (OffersService & OffersController)', () => {
  it('Approve validates pay, approves version, increments lockVersion, and records decision history & audit', async () => {
    const { service, prisma, tx } = createOfferHarness();
    const updatedAt = new Date('2026-12-20T08:00:00Z');
    prisma.offerApproval.findFirst.mockResolvedValue({
      id: 'ap-1',
      status: 'Pending',
      roleCode: 'OFFER_APPROVER',
      approverUserId: 'u-approver',
      offerVersionId: 'v1',
      offerVersion: {
        id: 'v1',
        offerId: 'o1',
        versionNumber: 1,
        lockVersion: 2,
        status: 'Pending Approval',
        submittedById: 'u-recruiter',
        updatedAt,
        offer: { id: 'o1', organizationId: ORG, currentVersionId: 'v1', applicationId: 'app-1', offerCode: 'OFF-1' },
      },
    });
    prisma.offerVersion.findUniqueOrThrow.mockResolvedValue({
      id: 'v1',
      components: [{ type: 'Salary', amount: 15000, currency: 'AED', frequency: 'Monthly' }],
      offer: {
        application: {
          vacancy: { branchId: 'br-1', branch: { name: 'HQ' }, vacancyRequest: { gradeId: 'g-1', grade: { name: 'G6' } } },
        },
      },
    });

    const result = await service.submitDecision(actor(['HIRING_MANAGER']), 'ap-1', {
      decision: 'Approve',
      reason: 'Within band',
      expectedLockVersion: 2,
    }, { requireReason: true });

    expect(result).toMatchObject({ decision: 'Approve', toStatus: 'Approved' });
    expect(tx.offerVersion.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'v1', status: 'Pending Approval', lockVersion: 2 }),
      data: expect.objectContaining({ status: 'Approved', approvalStatus: 'Approved', lockVersion: { increment: 1 } }),
    }));
    expect(tx.offer.update).toHaveBeenCalledWith({ where: { id: 'o1' }, data: { status: 'Approved' } });
    expect(tx.offerVersionDecision.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ decision: 'Approve', fromStatus: 'Pending Approval', toStatus: 'Approved', gradeBandId: 'gb-1' }),
    }));
    expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'OFFER_APPROVAL_DECISION', result: 'APPROVE' }),
    }));
  });

  it('RequestChanges requires >= 3 char reason and returns offer to recruiter as Changes Requested / Draft', async () => {
    const { service, prisma, tx } = createOfferHarness();
    prisma.offerApproval.findFirst.mockResolvedValue({
      id: 'ap-1',
      status: 'Pending',
      roleCode: 'OFFER_APPROVER',
      approverUserId: 'u-approver',
      offerVersionId: 'v1',
      offerVersion: {
        id: 'v1',
        offerId: 'o1',
        versionNumber: 1,
        lockVersion: 1,
        status: 'Pending Approval',
        submittedById: 'u-recruiter',
        offer: { id: 'o1', organizationId: ORG, currentVersionId: 'v1', applicationId: 'app-1', offerCode: 'OFF-1' },
      },
    });

    await expect(
      service.submitDecision(actor(['HIRING_MANAGER']), 'ap-1', { decision: 'RequestChanges', reason: 'no' }),
    ).rejects.toMatchObject({ response: { code: 'DECISION_REASON_REQUIRED', field: 'reason' } });

    const res = await service.submitDecision(actor(['HIRING_MANAGER']), 'ap-1', {
      decision: 'RequestChanges',
      reason: 'Adjust base pay to grade midpoint',
    }, { requireReason: true });

    expect(res).toMatchObject({ decision: 'RequestChanges', toStatus: 'Changes Requested' });
    expect(tx.offerVersion.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'Changes Requested', approvalStatus: 'Changes Requested', lockVersion: { increment: 1 } }),
    }));
    expect(tx.offer.update).toHaveBeenCalledWith({ where: { id: 'o1' }, data: { status: 'Draft' } });
    expect(tx.offerVersionDecision.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ decision: 'RequestChanges', toStatus: 'Changes Requested', reason: 'Adjust base pay to grade midpoint' }),
    }));
  });

  it('Reject withdraws version, requires reason on HTTP boundary, and blocks resubmission of Withdrawn version', async () => {
    const { service, prisma, tx } = createOfferHarness();
    const controller = new OffersController(service, { hasPermission: vi.fn().mockResolvedValue(false) } as unknown as UserPermissionsService);

    await expect(
      controller.submitDecision(actor(['HIRING_MANAGER']), 'ap-1', { decision: 'Reject', reason: 'no' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.offerApproval.findFirst.mockResolvedValue({
      id: 'ap-1',
      status: 'Pending',
      roleCode: 'OFFER_APPROVER',
      approverUserId: 'u-approver',
      offerVersionId: 'v1',
      offerVersion: {
        id: 'v1',
        offerId: 'o1',
        versionNumber: 1,
        lockVersion: 1,
        status: 'Pending Approval',
        submittedById: 'u-recruiter',
        offer: { id: 'o1', organizationId: ORG, currentVersionId: 'v1', applicationId: 'app-1', offerCode: 'OFF-1' },
      },
    });

    const res = await controller.submitDecision(actor(['HIRING_MANAGER']), 'ap-1', {
      decision: 'Reject',
      reason: 'Role cancelled by department',
    });

    expect(res).toMatchObject({ decision: 'Reject', toStatus: 'Withdrawn' });
    expect(tx.offerVersion.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'Withdrawn', approvalStatus: 'Rejected', lockVersion: { increment: 1 } }),
    }));
    expect(tx.offer.update).toHaveBeenCalledWith({ where: { id: 'o1' }, data: { status: 'Draft' } });
    expect(tx.offerVersionDecision.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ decision: 'Reject', toStatus: 'Withdrawn', reason: 'Role cancelled by department' }),
    }));

    // Attempt to resubmit the Withdrawn version must fail with 409 OFFER_VERSION_WITHDRAWN
    prisma.offer.findFirst.mockResolvedValue({
      id: 'o1',
      organizationId: ORG,
      applicationId: 'app-1',
      offerCode: 'OFF-1',
      currentVersionId: 'v1',
      status: 'Draft',
    });
    prisma.offerVersion.findUnique.mockResolvedValue({ id: 'v1', versionNumber: 1, status: 'Withdrawn', lockVersion: 2 });

    await expect(service.submitOffer(actor(['RECRUITER'], 'u-recruiter'), 'o1')).rejects.toMatchObject({
      response: { code: 'OFFER_VERSION_WITHDRAWN' },
    });

    // Recruiter can still create a new revision v2
    prisma.offer.findFirst.mockResolvedValue({
      id: 'o1',
      organizationId: ORG,
      applicationId: 'app-1',
      offerCode: 'OFF-1',
      currentVersionId: 'v1',
      status: 'Draft',
      versions: [{ id: 'v1', versionNumber: 1, status: 'Withdrawn', lockVersion: 2 }],
      application: { vacancy: { location: 'Dubai', branch: { name: 'HQ' } } },
    });
    const newVersionId = await service.createOfferRevision(actor(['RECRUITER'], 'u-recruiter'), 'o1', {
      components: [{ type: 'Salary', name: 'Basic', amount: 12000, currency: 'AED', frequency: 'Monthly', isTaxable: true }],
    });
    expect(newVersionId).toBe('v2');
  });

  it('prevents self-approval, duplicate/already-decided approvals, and lockVersion conflicts', async () => {
    const { service, prisma, tx } = createOfferHarness();

    // Self-approval blocked (submittedById === actor.userId)
    prisma.offerApproval.findFirst.mockResolvedValueOnce({
      id: 'ap-self',
      status: 'Pending',
      roleCode: 'OFFER_APPROVER',
      approverUserId: null,
      offerVersionId: 'v1',
      offerVersion: {
        id: 'v1',
        offerId: 'o1',
        versionNumber: 1,
        lockVersion: 1,
        status: 'Pending Approval',
        submittedById: 'u-approver',
        offer: { id: 'o1', organizationId: ORG, currentVersionId: 'v1', applicationId: 'app-1', offerCode: 'OFF-1' },
      },
    });
    await expect(
      service.submitDecision(actor(['HIRING_MANAGER'], 'u-approver'), 'ap-self', { decision: 'Approve' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Already decided approval -> 409 OFFER_ALREADY_DECIDED
    prisma.offerApproval.findFirst.mockResolvedValueOnce({
      id: 'ap-done',
      status: 'Approved',
      roleCode: 'OFFER_APPROVER',
      approverUserId: 'u-approver',
      offerVersionId: 'v1',
      offerVersion: {
        id: 'v1',
        offerId: 'o1',
        versionNumber: 1,
        lockVersion: 2,
        status: 'Pending Approval',
        submittedById: 'u-recruiter',
        offer: { id: 'o1', organizationId: ORG, currentVersionId: 'v1', applicationId: 'app-1', offerCode: 'OFF-1' },
      },
    });
    await expect(
      service.submitDecision(actor(['HIRING_MANAGER']), 'ap-done', { decision: 'Approve' }),
    ).rejects.toMatchObject({ response: { code: 'OFFER_ALREADY_DECIDED' } });

    // Stale expectedLockVersion -> 409 OFFER_LOCK_CONFLICT
    prisma.offerApproval.findFirst.mockResolvedValueOnce({
      id: 'ap-lock',
      status: 'Pending',
      roleCode: 'OFFER_APPROVER',
      approverUserId: 'u-approver',
      offerVersionId: 'v1',
      offerVersion: {
        id: 'v1',
        offerId: 'o1',
        versionNumber: 1,
        lockVersion: 3,
        status: 'Pending Approval',
        submittedById: 'u-recruiter',
        offer: { id: 'o1', organizationId: ORG, currentVersionId: 'v1', applicationId: 'app-1', offerCode: 'OFF-1' },
      },
    });
    await expect(
      service.submitDecision(actor(['HIRING_MANAGER']), 'ap-lock', { decision: 'Reject', reason: 'Stale test', expectedLockVersion: 2 }),
    ).rejects.toMatchObject({ response: { code: 'OFFER_LOCK_CONFLICT' } });

    // Concurrent claim failure inside tx -> 409 OFFER_ALREADY_DECIDED
    prisma.offerApproval.findFirst.mockResolvedValueOnce({
      id: 'ap-race',
      status: 'Pending',
      roleCode: 'OFFER_APPROVER',
      approverUserId: 'u-approver',
      offerVersionId: 'v1',
      offerVersion: {
        id: 'v1',
        offerId: 'o1',
        versionNumber: 1,
        lockVersion: 1,
        status: 'Pending Approval',
        submittedById: 'u-recruiter',
        offer: { id: 'o1', organizationId: ORG, currentVersionId: 'v1', applicationId: 'app-1', offerCode: 'OFF-1' },
      },
    });
    tx.offerApproval.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.submitDecision(actor(['HIRING_MANAGER']), 'ap-race', { decision: 'Reject', reason: 'Concurrent test' }),
    ).rejects.toMatchObject({ response: { code: 'OFFER_ALREADY_DECIDED' } });
  });

  it('sendOffer blocks unapproved offers, incomplete approvals, and lockVersion conflicts', async () => {
    const { service, prisma } = createOfferHarness();
    prisma.offer.findFirst.mockResolvedValue({
      id: 'o1',
      organizationId: ORG,
      applicationId: 'app-1',
      offerCode: 'OFF-1',
      currentVersionId: 'v1',
      status: 'Pending Approval',
      application: { candidate: { firstName: 'A', lastName: 'B', email: 'a@b.test' }, vacancy: { position: { title: 'RN' } } },
      organization: { name: 'SGH' },
    });
    prisma.offerVersion.findUnique.mockResolvedValue({
      id: 'v1',
      status: 'Pending Approval',
      approvalStatus: 'Pending',
      lockVersion: 1,
      proposedJoiningDate: new Date('2027-01-10T00:00:00Z'),
    });

    await expect(
      service.sendOffer(actor(['RECRUITER'], 'u-recruiter'), 'o1', { channel: 'email', templateId: 'tpl-1' }),
    ).rejects.toMatchObject({ response: { code: 'OFFER_NOT_APPROVED' } });

    // Approved version but with pending approval step -> OFFER_REAPPROVAL_REQUIRED
    prisma.offer.findFirst.mockResolvedValue({
      id: 'o1',
      organizationId: ORG,
      applicationId: 'app-1',
      offerCode: 'OFF-1',
      currentVersionId: 'v1',
      status: 'Approved',
      application: { candidate: { firstName: 'A', lastName: 'B', email: 'a@b.test' }, vacancy: { position: { title: 'RN' } } },
      organization: { name: 'SGH' },
    });
    prisma.offerVersion.findUnique.mockResolvedValue({
      id: 'v1',
      status: 'Approved',
      approvalStatus: 'Approved',
      lockVersion: 2,
      proposedJoiningDate: new Date('2027-01-10T00:00:00Z'),
    });
    prisma.offerApproval.count.mockResolvedValueOnce(1);

    await expect(
      service.sendOffer(actor(['RECRUITER'], 'u-recruiter'), 'o1', { channel: 'email', templateId: 'tpl-1' }),
    ).rejects.toMatchObject({ response: { code: 'OFFER_REAPPROVAL_REQUIRED' } });

    // Stale lockVersion on Approved offer -> OFFER_LOCK_CONFLICT
    prisma.offerApproval.count.mockResolvedValueOnce(0);
    await expect(
      service.sendOffer(actor(['RECRUITER'], 'u-recruiter'), 'o1', { channel: 'email', templateId: 'tpl-1', expectedLockVersion: 1 }),
    ).rejects.toMatchObject({ response: { code: 'OFFER_LOCK_CONFLICT' } });

    // Matching lockVersion succeeds and increments lockVersion
    prisma.offerApproval.count.mockResolvedValueOnce(0);
    const sent = await service.sendOffer(actor(['RECRUITER'], 'u-recruiter'), 'o1', {
      channel: 'email',
      templateId: 'tpl-1',
      expectedLockVersion: 2,
    });
    expect(sent.status).toBe('Sent');
  });

  it('updateOfferStatus(Accepted) calls HiringCaseProvisioner atomically inside $transaction', async () => {
    const provisioner = {
      ensureForAcceptedOffer: vi.fn().mockResolvedValue({ id: 'hc-1', status: 'Pending Compliance' }),
    };
    const { service, prisma, tx } = createOfferHarness({ provisioner });
    const joiningDate = new Date('2027-02-01T00:00:00Z');
    prisma.offer.findFirst.mockResolvedValue({
      id: 'o1',
      organizationId: ORG,
      applicationId: 'app-1',
      offerCode: 'OFF-1',
      currentVersionId: 'v1',
      status: 'Sent',
      versions: [{ id: 'v1', versionNumber: 1, status: 'Sent', lockVersion: 3, proposedJoiningDate: joiningDate }],
    });

    const res = await service.updateOfferStatus(actor(['RECRUITER'], 'u-recruiter'), 'o1', {
      status: 'Accepted',
      expectedLockVersion: 3,
    });

    expect(res).toEqual({ success: true, status: 'Accepted' });
    expect(tx.application.update).toHaveBeenCalledWith({ where: { id: 'app-1' }, data: { stage: 'Pre-Hire' } });
    expect(provisioner.ensureForAcceptedOffer).toHaveBeenCalledWith(tx, 'app-1', 'u-recruiter');
  });

  it('surfaces approver visibility, next actor, and decision history while strictly omitting pay keys when !viewOfferPay', async () => {
    const { service, prisma } = createOfferHarness();
    const submittedAt = new Date(Date.now() - 5 * 3_600_000);
    const decidedAt = new Date(Date.now() - 2 * 3_600_000);
    const mockOffer = {
      id: 'o1',
      organizationId: ORG,
      applicationId: 'app-1',
      offerCode: 'OFF-7',
      status: 'Pending Approval',
      currentVersionId: 'v2',
      createdAt: submittedAt,
      updatedAt: submittedAt,
      application: {
        primaryRecruiterId: 'u-recruiter',
        primaryRecruiter: { id: 'u-recruiter', displayName: 'Sara Recruiter', manager: { id: 'u-mgr', displayName: 'Mona Manager' } },
        candidate: { firstName: 'Tariq', lastName: 'Nasser' },
        vacancy: { id: 'vac-1', branchId: 'br-1', location: 'Riyadh', position: { title: 'ICU Nurse' }, branch: { name: 'Riyadh' }, vacancyRequest: { grade: null } },
      },
      versions: [
        {
          id: 'v2',
          offerId: 'o1',
          versionNumber: 2,
          lockVersion: 1,
          monthlyPackage: 18000,
          annualFixed: 216000,
          contractType: 'Full-time',
          probationPeriod: '3 months',
          offerExpiry: null,
          proposedJoiningDate: null,
          workLocation: 'Riyadh',
          workingSchedule: null,
          approvalStatus: 'Pending',
          status: 'Pending Approval',
          createdAt: submittedAt,
          updatedAt: submittedAt,
          components: [{ id: 'c1', type: 'Salary', name: 'Basic', amount: 18000, currency: 'AED', frequency: 'Monthly', isTaxable: true }],
          approvals: [{ id: 'ap-2', offerVersionId: 'v2', approverUserId: 'u-mgr', approver: { id: 'u-mgr', displayName: 'Mona Manager' }, roleCode: 'OFFER_APPROVER', status: 'Pending', comment: null, decidedAt: null, createdAt: submittedAt }],
          decisions: [],
        },
        {
          id: 'v1',
          offerId: 'o1',
          versionNumber: 1,
          lockVersion: 2,
          monthlyPackage: 15000,
          annualFixed: 180000,
          contractType: 'Full-time',
          probationPeriod: '3 months',
          offerExpiry: null,
          proposedJoiningDate: null,
          workLocation: 'Riyadh',
          workingSchedule: null,
          approvalStatus: 'Changes Requested',
          status: 'Changes Requested',
          createdAt: submittedAt,
          updatedAt: decidedAt,
          components: [{ id: 'c0', type: 'Salary', name: 'Basic', amount: 15000, currency: 'AED', frequency: 'Monthly', isTaxable: true }],
          approvals: [],
          decisions: [{ id: 'dec-1', decision: 'RequestChanges', fromStatus: 'Pending Approval', toStatus: 'Changes Requested', reason: 'Increase housing', decidedById: 'u-mgr', decidedBy: { id: 'u-mgr', displayName: 'Mona Manager' }, createdAt: decidedAt }],
        },
      ],
    };
    prisma.offer.findFirst.mockResolvedValue(mockOffer);
    prisma.offerApproval.findMany.mockResolvedValue([{
      id: 'ap-2',
      offerVersionId: 'v2',
      approverUserId: 'u-mgr',
      approver: { id: 'u-mgr', displayName: 'Mona Manager' },
      roleCode: 'OFFER_APPROVER',
      status: 'Pending',
      createdAt: submittedAt,
      offerVersion: { ...mockOffer.versions[0], offer: mockOffer },
    }]);

    const detailHidden = await service.getOfferById(actor(['RECRUITER'], 'u-recruiter'), 'o1', { viewOfferPay: false });
    expect(detailHidden).toMatchObject({
      responsibleApprover: { id: 'u-mgr', name: 'Mona Manager', roleCode: 'OFFER_APPROVER' },
      pendingSince: submittedAt.toISOString(),
      nextActorRole: 'OFFER_APPROVER',
      nextActor: 'Mona Manager',
    });
    expect(detailHidden.pendingDurationHours).toBeGreaterThanOrEqual(4.9);
    expect(detailHidden.decisionHistory).toHaveLength(1);
    expect(detailHidden.decisionHistory[0]).toMatchObject({
      versionNumber: 1,
      decision: 'RequestChanges',
      reason: 'Increase housing',
      decidedByName: 'Mona Manager',
    });

    const inboxHidden = await service.getApprovalInbox(actor(['HIRING_MANAGER'], 'u-mgr'), { viewOfferPay: false });
    expect(inboxHidden[0]).toMatchObject({
      responsibleApprover: { id: 'u-mgr', name: 'Mona Manager', roleCode: 'OFFER_APPROVER' },
      pendingSince: submittedAt.toISOString(),
      nextActor: 'Mona Manager',
    });

    const PAY_KEYS = ['monthlyPackage', 'annualFixed', 'amount', 'packageCurrency', 'monthlyRecurringTotal', 'annualRecurringTotal', 'oneTimeTotal', 'compensationByCurrency', 'versionStamp'];
    const detailKeys = collectKeys(detailHidden);
    const inboxKeys = collectKeys(inboxHidden);
    for (const k of PAY_KEYS) {
      expect(detailKeys.has(k)).toBe(false);
      expect(inboxKeys.has(k)).toBe(false);
    }
    expect(JSON.stringify(detailHidden)).not.toMatch(/18000|216000|15000|180000/);
    expect(JSON.stringify(inboxHidden)).not.toMatch(/18000|216000|15000|180000/);
  });

  it('attaches readinessSummary (and readiness on detail) from WorkflowReadinessService without leaking pay keys', async () => {
    const now = new Date('2026-12-20T10:00:00Z');
    const summary = {
      applicationId: 'app-1',
      currentStage: { stageId: 'st-offer', name: 'Offer', behaviorCode: 'Offer' as const, enteredAt: now.toISOString(), dueAt: null, overdue: false },
      completedStages: [],
      availableNextStages: [],
      completedRequirements: [],
      missingRequirements: [],
      missingScorecards: [],
      blockingReasons: ['Waiting on manager offer approval (0d).'],
      responsibleRole: 'OFFER_APPROVER',
      responsibleUser: { id: 'u-mgr', name: 'Mona Manager' },
      pendingApproval: { kind: 'Offer' as const, approver: { id: 'u-mgr', name: 'Mona Manager' }, waitingSince: now.toISOString(), waitingDays: 0 },
      nextAction: { code: 'awaiting-offer-approval', label: 'Awaiting offer approval', disabled: true, disabledReason: 'Waiting on manager offer approval (0d).', route: '/v2/applications/app-1?tab=offer', drawer: 'offer-decision', resolutionAction: null },
      canAdvance: false,
    };
    const lightweight = {
      currentStage: 'Offer',
      behaviorCode: 'Offer' as const,
      nextAction: summary.nextAction,
      blockingReasons: summary.blockingReasons,
      responsibleRole: 'OFFER_APPROVER',
      responsibleUser: summary.responsibleUser,
      dueAt: null,
      overdue: false,
      missingScorecardCount: 0,
      pendingApproval: summary.pendingApproval,
    };
    const readiness = {
      computeBatchForApplications: vi.fn().mockResolvedValue(new Map([['app-1', summary]])),
      toLightweight: vi.fn().mockReturnValue(lightweight),
    };
    const { service, prisma } = createOfferHarness({ readiness });
    const mockOffer = {
      id: 'o1',
      organizationId: ORG,
      applicationId: 'app-1',
      offerCode: 'OFF-9',
      status: 'Pending Approval',
      currentVersionId: 'v1',
      createdAt: now,
      updatedAt: now,
      application: {
        primaryRecruiterId: 'u-recruiter',
        primaryRecruiter: { id: 'u-recruiter', displayName: 'Sara Recruiter', manager: { id: 'u-mgr', displayName: 'Mona Manager' } },
        candidate: { firstName: 'Tariq', lastName: 'Nasser' },
        vacancy: { id: 'vac-1', branchId: 'br-1', location: 'Riyadh', position: { title: 'ICU Nurse' }, branch: { name: 'Riyadh' }, vacancyRequest: { grade: null } },
      },
      versions: [{
        id: 'v1',
        offerId: 'o1',
        versionNumber: 1,
        lockVersion: 1,
        monthlyPackage: 25000,
        annualFixed: 300000,
        contractType: 'Full-time',
        probationPeriod: '3 months',
        offerExpiry: null,
        proposedJoiningDate: null,
        workLocation: 'Riyadh',
        workingSchedule: null,
        approvalStatus: 'Pending',
        status: 'Pending Approval',
        createdAt: now,
        updatedAt: now,
        components: [{ id: 'c1', type: 'Salary', name: 'Basic', amount: 25000, currency: 'AED', frequency: 'Monthly', isTaxable: true }],
        approvals: [{ id: 'ap-1', offerVersionId: 'v1', approverUserId: 'u-mgr', approver: { id: 'u-mgr', displayName: 'Mona Manager' }, roleCode: 'OFFER_APPROVER', status: 'Pending', comment: null, decidedAt: null, createdAt: now }],
        decisions: [],
      }],
    };
    prisma.offer.findMany.mockResolvedValue([mockOffer]);
    prisma.offer.findFirst.mockResolvedValue(mockOffer);
    prisma.offerApproval.findMany.mockResolvedValue([{
      id: 'ap-1',
      offerVersionId: 'v1',
      approverUserId: 'u-mgr',
      approver: { id: 'u-mgr', displayName: 'Mona Manager' },
      roleCode: 'OFFER_APPROVER',
      status: 'Pending',
      createdAt: now,
      offerVersion: { ...mockOffer.versions[0], offer: mockOffer },
    }]);

    const list = await service.getOffers(actor(['RECRUITER'], 'u-recruiter'), {}, { viewOfferPay: false });
    const detail = await service.getOfferById(actor(['RECRUITER'], 'u-recruiter'), 'o1', { viewOfferPay: false });
    const inbox = await service.getApprovalInbox(actor(['HIRING_MANAGER'], 'u-mgr'), { viewOfferPay: false });

    expect(list[0]).toMatchObject({ readinessSummary: lightweight });
    expect(detail).toMatchObject({ readinessSummary: lightweight, readiness: summary });
    expect(inbox[0]).toMatchObject({ readinessSummary: lightweight });
    expect(readiness.computeBatchForApplications).toHaveBeenCalledTimes(3);

    const PAY_KEYS = ['monthlyPackage', 'annualFixed', 'amount', 'packageCurrency', 'monthlyRecurringTotal', 'annualRecurringTotal', 'oneTimeTotal', 'compensationByCurrency', 'versionStamp'];
    for (const payload of [list, detail, inbox]) {
      const keys = collectKeys(payload);
      for (const k of PAY_KEYS) expect(keys.has(k)).toBe(false);
      expect(JSON.stringify(payload)).not.toMatch(/25000|300000/);
    }
  });
});
