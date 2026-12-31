import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import type { PrismaService } from '../../database/prisma.service';
import type { AccessControlService } from '../../access-control/access-control.service';
import type { AuditService } from '../../audit/audit.service';
import { ApplicationsService } from '../applications.service';
import { assertStageGate } from '../application-gates';
import { WorkflowReadinessService } from '../workflow-readiness.service';
import { PublicJobsService } from '../../public-jobs/public-jobs.service';

const ORG = '10000000-0000-4000-8000-000000000001';
const USER_ID = 'rec-1';
const RECRUITER: AuthUser = { userId: USER_ID, organizationId: ORG, tokenVersion: 1, roleCodes: ['RECRUITER'] };

describe('R9 — Rejected Candidate Lifecycle & R5/R8 Gate Alignment', () => {
  it('allows a rejected candidate to apply to a DIFFERENT vacancy while keeping prior rejection intact', async () => {
    const createdApp = {
      id: 'app-new-vac',
      organizationId: ORG,
      applicationCode: 'APP-2026-200',
      vacancyId: 'vac-2',
      candidateId: 'cand-1',
      stage: 'Applied',
      version: 1,
      source: 'LinkedIn',
      referrerName: null,
      primaryRecruiterId: USER_ID,
      taskOwnerId: null,
      appliedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      candidate: { id: 'cand-1', organizationId: ORG, candidateCode: 'CND-1', firstName: 'Nour', lastName: 'Adel', status: 'Active', anonymizedAt: null, createdAt: new Date(), updatedAt: new Date() },
      vacancy: { vacancyCode: 'VAC-2', position: { title: 'Nurse' }, branch: { name: 'Riyadh' } },
      primaryRecruiter: { displayName: 'Recruiter' },
      taskOwner: null,
    };
    const historyCreate = vi.fn().mockResolvedValue({});
    const prisma = {
      vacancy: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'vac-2',
          organizationId: ORG,
          vacancyCode: 'VAC-2',
          status: 'Open',
          primaryRecruiterId: USER_ID,
          assignments: [{ id: 'a1' }],
        }),
      },
      candidate: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'cand-1',
          organizationId: ORG,
          firstName: 'Nour',
          lastName: 'Adel',
          status: 'Active',
          anonymizedAt: null,
          source: 'LinkedIn',
        }),
      },
      application: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      user: {
        findMany: vi.fn().mockResolvedValue([{ id: USER_ID }]),
        findFirst: vi.fn().mockResolvedValue({ status: 'Active', userRoles: [{ role: { code: 'RECRUITER' } }] }),
      },
      codeSequence: { upsert: vi.fn().mockResolvedValue({ lastIssued: 200 }) },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          vacancy: { findFirst: vi.fn().mockResolvedValue({ id: 'vac-2', status: 'Open', vacancyCode: 'VAC-2', vacancyRequest: { status: 'Converted to Vacancy' } }) },
          application: { create: vi.fn().mockResolvedValue(createdApp) },
          applicationStatusHistory: { create: historyCreate },
        }),
      ),
    };
    const svc = new ApplicationsService(
      prisma as unknown as PrismaService,
      {} as never,
      {} as never,
      { getVacancyVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: ORG }) } as unknown as AccessControlService,
    );
    const result = await svc.createApplication(ORG, { vacancyId: 'vac-2', candidateId: 'cand-1' }, RECRUITER);
    expect(result.vacancyId).toBe('vac-2');
    expect(result.stage).toBe('Applied');
    expect(historyCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ applicationId: 'app-new-vac', toStage: 'Applied' }),
    });
  });

  it.each([
    { label: 'Archived', status: 'Archived', anonymizedAt: null },
    { label: 'Blacklisted', status: 'Blacklisted', anonymizedAt: null },
    { label: 'Anonymized', status: 'Active', anonymizedAt: new Date('2026-12-01T00:00:00Z') },
  ])('blocks createApplication and PublicJobsService.apply for $label candidates with 409 CANDIDATE_NOT_ELIGIBLE', async ({ status, anonymizedAt }) => {
    const prisma = {
      vacancy: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'vac-1',
          organizationId: ORG,
          vacancyCode: 'VAC-1',
          status: 'Open',
          primaryRecruiterId: USER_ID,
          assignments: [{ id: 'a1' }],
        }),
      },
      candidate: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'cand-blocked',
          organizationId: ORG,
          firstName: 'Test',
          lastName: 'User',
          status,
          anonymizedAt,
        }),
      },
    };
    const appSvc = new ApplicationsService(
      prisma as unknown as PrismaService,
      {} as never,
      {} as never,
      { getVacancyVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: ORG }) } as unknown as AccessControlService,
    );
    await expect(
      appSvc.createApplication(ORG, { vacancyId: 'vac-1', candidateId: 'cand-blocked' }, RECRUITER),
    ).rejects.toMatchObject({ status: 409, response: { code: 'CANDIDATE_NOT_ELIGIBLE' } });

    const pubTx = {
      organization: { findFirst: vi.fn().mockResolvedValue({ id: ORG, code: 'SGH', status: 'Active' }) },
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'vac-1' }]),
      vacancy: { findUnique: vi.fn().mockResolvedValue({ id: 'vac-1', status: 'Open', position: { title: 'RN' } }) },
      candidate: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'cand-blocked', status, anonymizedAt, candidateCode: 'CND-1', email: 'test@example.com', phone: null },
        ]),
      },
    };
    const pubSvc = new PublicJobsService(
      { $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(pubTx)) } as unknown as PrismaService,
      { enforcePublicRequestLimit: vi.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      pubSvc.apply('SGH', 'VAC-1', { firstName: 'Test', lastName: 'User', email: 'test@example.com', consentAccepted: true } as never),
    ).rejects.toMatchObject({ status: 409, response: { code: 'CANDIDATE_NOT_ELIGIBLE' } });
  });

  it('blocks duplicate same-vacancy application in PublicJobsService.apply with 409 APPLICATION_EXISTS', async () => {
    const pubTx = {
      organization: { findFirst: vi.fn().mockResolvedValue({ id: ORG, code: 'SGH', status: 'Active' }) },
      $queryRaw: vi.fn().mockResolvedValue([{ id: 'vac-1' }]),
      vacancy: { findUnique: vi.fn().mockResolvedValue({ id: 'vac-1', status: 'Open', position: { title: 'RN' } }) },
      candidate: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'cand-1', status: 'Active', anonymizedAt: null, candidateCode: 'CND-1', email: 'test@example.com', phone: null },
        ]),
      },
      application: { findUnique: vi.fn().mockResolvedValue({ id: 'existing-app' }) },
    };
    const pubSvc = new PublicJobsService(
      { $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(pubTx)) } as unknown as PrismaService,
      { enforcePublicRequestLimit: vi.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      pubSvc.apply('SGH', 'VAC-1', { firstName: 'Test', lastName: 'User', email: 'test@example.com', consentAccepted: true } as never),
    ).rejects.toMatchObject({ status: 409, response: { code: 'APPLICATION_EXISTS' } });
  });

  it('enforces reopen evidence when reopening past Screening and records reopen audit/metadata', async () => {
    const rejectedAt = new Date('2026-12-10T00:00:00Z');
    const appRow = {
      id: 'app-1',
      organizationId: ORG,
      applicationCode: 'APP-001',
      vacancyId: 'vac-1',
      candidateId: 'cand-1',
      stage: 'Rejected',
      rejectionReason: 'Not qualified',
      version: 3,
      primaryRecruiterId: USER_ID,
      taskOwnerId: null,
      appliedAt: new Date('2026-12-01T00:00:00Z'),
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: rejectedAt,
      candidate: { id: 'cand-1', organizationId: ORG, candidateCode: 'CND-1', firstName: 'Nour', lastName: 'Adel', status: 'Active', anonymizedAt: null, createdAt: new Date(), updatedAt: new Date() },
      vacancy: { vacancyCode: 'VAC-1', position: { title: 'Nurse' }, branch: { name: 'Riyadh' } },
      primaryRecruiter: { displayName: 'Recruiter' },
      taskOwner: null,
    };
    let freshCvPresent = false;
    const txUpdate = vi.fn().mockResolvedValue({ count: 1 });
    const historyCreate = vi.fn().mockResolvedValue({});
    const auditLog = vi.fn().mockResolvedValue(undefined);
    const prisma = {
      application: { findFirst: vi.fn().mockResolvedValue(appRow) },
      candidate: { findUnique: vi.fn().mockResolvedValue({ status: 'Active', anonymizedAt: null }) },
      vacancyAssignment: { findMany: vi.fn().mockResolvedValue([]) },
      applicationStatusHistory: {
        findFirst: vi.fn().mockResolvedValue({ createdAt: rejectedAt }),
      },
      candidateDocument: {
        findFirst: vi.fn(async () => (freshCvPresent ? { id: 'cv-new' } : null)),
        count: vi.fn().mockResolvedValue(1),
      },
      screeningLog: {
        findFirst: vi.fn(async ({ where }: { where?: { createdAt?: unknown } }) =>
          where?.createdAt
            ? null
            : { outcome: 'Passed', notes: 'Good', expectedSalary: 10000, salaryCurrency: 'AED', salaryPeriod: 'Monthly' },
        ),
      },
      interview: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue([]) },
      pipelineTemplate: { findFirst: vi.fn().mockResolvedValue(null) },
      offer: { findFirst: vi.fn().mockResolvedValue(null) },
      hiringCase: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          application: {
            findFirst: vi.fn().mockResolvedValue({ id: 'app-1', stage: 'Rejected', vacancy: { status: 'Open', vacancyCode: 'VAC-1', vacancyRequest: { status: 'Converted to Vacancy' } } }),
            updateMany: txUpdate,
            findUnique: vi.fn().mockResolvedValue({ ...appRow, stage: 'Interview', version: 4, rejectionReason: null, reopenedById: USER_ID, reopenEvidenceVerified: true }),
          },
          applicationStatusHistory: { create: historyCreate },
        }),
      ),
    };

    const svc = new ApplicationsService(
      prisma as unknown as PrismaService,
      {} as never,
      {} as never,
      {
        getApplicationReadVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: ORG }),
        getUserEffectiveScope: vi.fn().mockResolvedValue({ canViewPii: true }),
      } as unknown as AccessControlService,
      undefined,
      { log: auditLog } as unknown as AuditService,
    );

    // Without fresh evidence or reopenEvidenceVerified -> 409 REOPEN_EVIDENCE_REQUIRED
    await expect(
      svc.updateStage(
        ORG,
        'app-1',
        USER_ID,
        { stage: 'Interview', expectedStage: 'Rejected', expectedVersion: 3, reason: 'Reconsider' },
        RECRUITER,
      ),
    ).rejects.toMatchObject({ status: 409, response: { code: 'REOPEN_EVIDENCE_REQUIRED' } });

    // With fresh CV uploaded after rejection -> succeeds and records reopenedById + reopenEvidenceVerified + AuditLog
    freshCvPresent = true;
    const reopened = await svc.updateStage(
      ORG,
      'app-1',
      USER_ID,
      { stage: 'Interview', expectedStage: 'Rejected', expectedVersion: 3, reason: 'Updated CV uploaded' },
      RECRUITER,
    );
    expect(reopened.stage).toBe('Interview');
    expect(txUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        stage: 'Interview',
        rejectionReason: null,
        reopenedById: USER_ID,
        reopenEvidenceVerified: true,
      }),
    }));
    expect(auditLog).toHaveBeenCalledWith(expect.objectContaining({
      action: 'APPLICATION_REOPEN',
      entityId: 'app-1',
      reason: 'Updated CV uploaded',
    }));
  });

  it('enforces Screening salaryPeriod/outcome and Interview No-show/multi-round gates in assertStageGate & WorkflowReadinessService', async () => {
    const gateTx = {
      screeningLog: {
        findFirst: vi.fn().mockResolvedValue({
          outcome: 'Passed',
          notes: 'Strong background',
          expectedSalary: 15000,
          salaryCurrency: 'AED',
          salaryPeriod: null,
        }),
      },
    };
    await expect(
      assertStageGate(gateTx as never, { id: 'app-1', organizationId: ORG, stage: 'Screening' }, 'Interview'),
    ).rejects.toMatchObject({ response: { code: 'SCREENING_SALARY_PERIOD_REQUIRED' } });

    // Unresolved No-show blocks Interview -> Offer
    const noShowTx = {
      interview: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'iv-1',
            title: 'HR Round',
            interviewType: 'HR',
            status: 'No-show',
            scheduledStart: new Date('2026-12-10T09:00:00Z'),
            scheduledEnd: new Date('2026-12-10T10:00:00Z'),
            attendees: [{ userId: 'u-1', user: { displayName: 'HR' } }],
            scorecards: [],
          },
        ]),
      },
      applicationNote: { findMany: vi.fn().mockResolvedValue([]) },
    };
    await expect(
      assertStageGate(noShowTx as never, { id: 'app-1', organizationId: ORG, stage: 'Interview' }, 'Offer'),
    ).rejects.toMatchObject({ response: { code: 'INTERVIEW_NOSHOW_UNRESOLVED' } });

    // Explicit [No-show Decision:iv-1:Proceed] note unlocks Offer
    noShowTx.applicationNote.findMany.mockResolvedValueOnce([
      { content: '[No-show Decision:iv-1:Proceed] Candidate provided valid medical excuse; proceed based on prior panel.' },
    ]);
    await expect(
      assertStageGate(noShowTx as never, { id: 'app-1', organizationId: ORG, stage: 'Interview' }, 'Offer'),
    ).resolves.toBeUndefined();

    // WorkflowReadinessService flags Withdrawn OfferVersion on Draft Offer as OFFER_REVISION_REQUIRED
    const readiness = new WorkflowReadinessService().evaluateInMemory({
      application: {
        id: 'app-1',
        organizationId: ORG,
        candidateId: 'cand-1',
        vacancyId: 'vac-1',
        stage: 'Offer',
        rejectionReason: null,
        followUpDate: null,
        infoRequestedAt: null,
        infoRequestNote: null,
        appliedAt: new Date(),
        updatedAt: new Date(),
        primaryRecruiterId: USER_ID,
        taskOwnerId: null,
      },
      stages: [
        { id: 'st-offer', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 0, required: true },
      ],
      latestScreening: null,
      interviews: [],
      latestOffer: {
        id: 'off-1',
        applicationId: 'app-1',
        status: 'Draft',
        createdAt: new Date(),
        updatedAt: new Date(),
        versions: [{ id: 'ov-1', versionNumber: 1, status: 'Withdrawn', updatedAt: new Date(), approvals: [] }],
      },
      hiringCase: null,
      candidateDocs: [],
    });
    expect(readiness.missingRequirements[0]?.code).toBe('OFFER_REVISION_REQUIRED');
    expect(ConflictException).toBeDefined();
  });

  it('enforces gates by behaviorCode on renamed stages, rejects newer ScreeningLog with null notes, and aligns workspace.canAdvance with readiness', async () => {
    const customStages = [
      { id: 's1', name: 'Inbox', stageType: 'Applied', behaviorCode: 'Applied', sortOrder: 0, status: 'Active' },
      { id: 's2', name: 'Initial Screen', stageType: 'Screening', behaviorCode: 'Screening', sortOrder: 1, status: 'Active' },
      { id: 's3', name: 'Technical Panel', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 2, status: 'Active' },
      { id: 's4', name: 'HR Panel', stageType: 'Interview', behaviorCode: 'Interview', sortOrder: 3, status: 'Active' },
      { id: 's5', name: 'Offer Stage', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 4, status: 'Active' },
    ];

    // Screening -> Technical Panel where latest ScreeningLog has null notes must fail GATE_SCREEN_NOTE_MISSING
    const screenTx = {
      pipelineTemplate: { findFirst: vi.fn().mockResolvedValue({ stages: customStages }) },
      screeningLog: {
        findFirst: vi.fn().mockResolvedValue({
          outcome: 'Passed',
          notes: null,
          expectedSalary: 12000,
          salaryCurrency: 'SAR',
          salaryPeriod: 'Monthly',
        }),
      },
    };
    await expect(
      assertStageGate(screenTx as never, { id: 'app-1', organizationId: ORG, stage: 'Initial Screen' }, 'Technical Panel'),
    ).rejects.toMatchObject({ response: { code: 'GATE_SCREEN_NOTE_MISSING' } });
    // Confirm screeningLog query did NOT filter out notes: null
    expect(screenTx.screeningLog.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.not.objectContaining({ notes: { not: null } }),
      }),
    );

    // Custom Interview round -> next custom Interview round checks current round scorecard submission
    const interviewRoundTx = {
      pipelineTemplate: { findFirst: vi.fn().mockResolvedValue({ stages: customStages }) },
      interview: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'iv-tech',
            title: 'Technical Panel',
            interviewType: 'Technical',
            status: 'Completed',
            scheduledStart: new Date('2026-12-10T09:00:00Z'),
            scheduledEnd: new Date('2026-12-10T10:00:00Z'),
            attendees: [{ userId: 'u-1', user: { displayName: 'Tech Lead' } }],
            scorecards: [],
          },
        ]),
      },
      applicationNote: { findMany: vi.fn().mockResolvedValue([]) },
    };
    await expect(
      assertStageGate(interviewRoundTx as never, { id: 'app-1', organizationId: ORG, stage: 'Technical Panel' }, 'HR Panel'),
    ).rejects.toMatchObject({ response: { code: 'GATE_SCORECARD_NOT_SUBMITTED' } });

    // ApplicationsService.getWorkspace aligns canAdvance with WorkflowReadinessService.canAdvance
    const mockApp = {
      id: 'app-1',
      organizationId: ORG,
      applicationCode: 'APP-001',
      vacancyId: 'vac-1',
      candidateId: 'cand-1',
      stage: 'Screening',
      version: 1,
      appliedAt: new Date('2026-12-01T00:00:00Z'),
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
      primaryRecruiterId: USER_ID,
      taskOwnerId: null,
      candidate: {
        id: 'cand-1',
        organizationId: ORG,
        candidateCode: 'CND-1',
        firstName: 'Nour',
        lastName: 'Adel',
        status: 'Active',
        anonymizedAt: null,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        updatedAt: new Date('2026-12-01T00:00:00Z'),
      },
      vacancy: { vacancyCode: 'VAC-1', position: { title: 'Nurse' }, branch: { name: 'Riyadh' } },
      primaryRecruiter: { displayName: 'Recruiter' },
      taskOwner: null,
    };
    const wsPrisma = {
      application: { findFirst: vi.fn().mockResolvedValue(mockApp) },
      pipelineTemplate: { findFirst: vi.fn().mockResolvedValue({ id: 'tpl-1', name: 'Default', stages: customStages }) },
      screeningLog: { findFirst: vi.fn().mockResolvedValue(null) },
      interview: { findMany: vi.fn().mockResolvedValue([]) },
      interviewScorecard: { count: vi.fn().mockResolvedValue(0) },
      offer: { findFirst: vi.fn().mockResolvedValue(null) },
      offerVersion: { count: vi.fn().mockResolvedValue(0) },
      hiringCase: { findUnique: vi.fn().mockResolvedValue(null) },
      candidateDocument: { count: vi.fn().mockResolvedValue(1) },
    };
    const fakeReadiness = {
      evaluateForApplication: vi.fn().mockResolvedValue({ canAdvance: false, blockingReasons: ['Missing screen'] }),
    };
    const svcWithReadiness = new ApplicationsService(
      wsPrisma as unknown as PrismaService,
      {} as never,
      {} as never,
      {
        getApplicationReadVisibilityWhere: vi.fn().mockResolvedValue({ organizationId: ORG }),
        getUserEffectiveScope: vi.fn().mockResolvedValue({ canViewPii: true }),
      } as unknown as AccessControlService,
      fakeReadiness as unknown as WorkflowReadinessService,
    );
    const ws = await svcWithReadiness.getWorkspace(ORG, 'app-1', RECRUITER);
    expect(ws.canAdvance).toBe(false);
    expect(ws.readiness?.canAdvance).toBe(false);
  });
});
