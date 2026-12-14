import { describe, expect, it, vi } from 'vitest';
import type { Application, AuthUser } from '@recruitflow/contracts';
import type { PrismaService } from '../../database/prisma.service';
import { ApplicationsService } from '../applications.service';

const application = {
  id: 'app-1',
  organizationId: 'org-1',
  applicationCode: 'APP-2026-001',
  vacancyId: 'vacancy-1',
  candidateId: 'candidate-1',
  stage: 'Applied',
  allowedTransitions: ['Screening'],
  version: 4,
  source: 'CV Intake',
  primaryRecruiterId: null,
  taskOwnerId: null,
  candidate: { firstName: 'Mona', lastName: 'AlHarbi', email: 'mona@example.com', phone: null },
} as unknown as Application;

const user = {
  userId: 'user-1',
  organizationId: 'org-1',
  roleCodes: ['RECRUITER'],
} as unknown as AuthUser;

function createService() {
  const prisma = {
    pipelineTemplate: { findFirst: vi.fn() },
    screeningLog: { findFirst: vi.fn() },
    interview: { findMany: vi.fn() },
    offer: { findFirst: vi.fn() },
    hiringCase: { findFirst: vi.fn(), findUnique: vi.fn() },
    candidateDocument: { count: vi.fn() },
    $transaction: vi.fn(),
  } as unknown as PrismaService;
  const service = new ApplicationsService(prisma, {} as never, {} as never, {} as never);
  vi.spyOn(service, 'getApplication').mockResolvedValue(application);
  return { service, prisma };
}

describe('ApplicationsService unified workspace', () => {
  function screeningPipeline(name: string, stageType: string, entryGate: string | null = null) {
    const { service, prisma } = createService();
    const current = {
      ...application, stage: 'Screening', allowedTransitions: ['Interview', 'Rejected'],
      appliedAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
      candidate: { ...application.candidate, createdAt: new Date(), updatedAt: new Date() },
    } as Application;
    vi.mocked(service.getApplication).mockResolvedValue(current);
    vi.mocked(prisma.pipelineTemplate.findFirst).mockResolvedValue({
      id: 'template', name: 'Hiring', stages: [
        { id: 'screen', name: 'Screening', stageType: 'Screening', sortOrder: 1 },
        { id: 'round', name, stageType, required: true, entryGate, sortOrder: 2 },
        { id: 'tech', name: 'Technical Interview', stageType: 'Interview', sortOrder: 3 },
      ],
    } as never);
    vi.mocked(prisma.screeningLog.findFirst).mockResolvedValue({ outcome: 'Passed', notes: 'Screen completed', expectedSalary: 100 } as never);
    vi.mocked(prisma.interview.findMany).mockResolvedValue([]);
    vi.mocked(prisma.offer.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.hiringCase.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.candidateDocument.count).mockResolvedValue(0);
    const tx = {
      application: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue({ ...current, stage: 'Interview', version: 5 }),
      },
      applicationStatusHistory: { create: vi.fn() },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never) as never);
    const move = (stage = 'Interview') => service.updateStage('org-1', 'app-1', 'user-1', {
      stage, expectedStage: 'Screening', expectedVersion: 4,
    }, user);
    return { service, prisma, tx, move };
  }

  it.each([['HR Interview', 'Screening'], ['First round', 'interview'], ['Interview', 'Interview']])(
    'moves Screening to Interview through %s (%s) and keeps the following round', async (name, type) => {
      const { service, move, tx } = screeningPipeline(name, type);
      const updated = await move();
      expect(updated.stage).toBe('Interview');
      expect(tx.application.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'app-1', organizationId: 'org-1', stage: 'Screening', version: 4 },
        data: { stage: 'Interview', version: { increment: 1 } },
      }));
      expect(tx.applicationStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ fromStage: 'Screening', toStage: 'Interview' }),
      });
      vi.mocked(service.getApplication).mockResolvedValue(updated);
      const workspace = await service.getWorkspace('org-1', 'app-1', user);
      expect(workspace.stages[1].isCurrent).toBe(true);
      expect(workspace.nextStage).toBe('Technical Interview');
    },
  );

  it('keeps screening and configured entry checks on a renamed interview', async () => {
    const { move, prisma } = screeningPipeline('HR Interview', 'Interview', 'document');
    await expect(move()).rejects.toMatchObject({ response: { code: 'STAGE_GATE_BLOCKED' } });
    vi.mocked(prisma.screeningLog.findFirst).mockResolvedValue(null);
    for (const stage of ['Interview', 'HR Interview']) {
      await expect(move(stage)).rejects.toMatchObject({ response: { code: 'GATE_SCREEN_NOTE_MISSING' } });
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('reports the actual required next step instead of suggesting a forbidden jump', async () => {
    const { move, prisma } = screeningPipeline('Document review', 'Custom');
    await expect(move()).rejects.toThrow('Allowed transitions: Document review, Rejected.');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not jump over a distinct round when Interview is configured later', async () => {
    const { move, prisma } = screeningPipeline('HR Interview', 'Interview');
    vi.mocked(prisma.pipelineTemplate.findFirst).mockResolvedValue({
      id: 'template', name: 'Hiring', stages: [
        { id: 'screen', name: 'Screening', stageType: 'Screening', sortOrder: 1 },
        { id: 'hr', name: 'HR Interview', stageType: 'Interview', sortOrder: 2 },
        { id: 'iv', name: 'Interview', stageType: 'Interview', sortOrder: 3 },
      ],
    } as never);
    await expect(move()).rejects.toThrow('Allowed transitions: HR Interview, Rejected.');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });


  function screeningPipeline(name: string, stageType: string, entryGate: string | null = null) {
    const { service, prisma } = createService();
    const current = {
      ...application, stage: 'Screening', allowedTransitions: ['Interview', 'Rejected'],
      appliedAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
      candidate: { ...application.candidate, createdAt: new Date(), updatedAt: new Date() },
    } as Application;
    vi.mocked(service.getApplication).mockResolvedValue(current);
    vi.mocked(prisma.pipelineTemplate.findFirst).mockResolvedValue({
      id: 'template', name: 'Hiring', stages: [
        { id: 'screen', name: 'Screening', stageType: 'Screening', sortOrder: 1 },
        { id: 'round', name, stageType, required: true, entryGate, sortOrder: 2 },
        { id: 'tech', name: 'Technical Interview', stageType: 'Interview', sortOrder: 3 },
      ],
    } as never);
    vi.mocked(prisma.screeningLog.findFirst).mockResolvedValue({ outcome: 'Passed', notes: 'Screen completed', expectedSalary: 100 } as never);
    vi.mocked(prisma.interview.findMany).mockResolvedValue([]);
    vi.mocked(prisma.offer.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.hiringCase.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.candidateDocument.count).mockResolvedValue(0);
    const tx = {
      application: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue({ ...current, stage: 'Interview', version: 5 }),
      },
      applicationStatusHistory: { create: vi.fn() },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never) as never);
    const move = (stage = 'Interview') => service.updateStage('org-1', 'app-1', 'user-1', {
      stage, expectedStage: 'Screening', expectedVersion: 4,
    }, user);
    return { service, prisma, tx, move };
  }

  it.each([['HR Interview', 'Screening'], ['First round', 'interview'], ['Interview', 'Interview']])(
    'moves Screening to Interview through %s (%s) and keeps the following round', async (name, type) => {
      const { service, move, tx } = screeningPipeline(name, type);
      const updated = await move();
      expect(updated.stage).toBe('Interview');
      expect(tx.application.updateMany).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'app-1', organizationId: 'org-1', stage: 'Screening', version: 4 },
        data: { stage: 'Interview', version: { increment: 1 } },
      }));
      expect(tx.applicationStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ fromStage: 'Screening', toStage: 'Interview' }),
      });
      vi.mocked(service.getApplication).mockResolvedValue(updated);
      const workspace = await service.getWorkspace('org-1', 'app-1', user);
      expect(workspace.stages[1].isCurrent).toBe(true);
      expect(workspace.nextStage).toBe('Technical Interview');
    },
  );

  it('keeps screening and configured entry checks on a renamed interview', async () => {
    const { move, prisma } = screeningPipeline('HR Interview', 'Interview', 'document');
    await expect(move()).rejects.toMatchObject({ response: { code: 'STAGE_GATE_BLOCKED' } });
    vi.mocked(prisma.screeningLog.findFirst).mockResolvedValue(null);
    for (const stage of ['Interview', 'HR Interview']) {
      await expect(move(stage)).rejects.toMatchObject({ response: { code: 'GATE_SCREEN_NOTE_MISSING' } });
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('reports the actual required next step instead of suggesting a forbidden jump', async () => {
    const { move, prisma } = screeningPipeline('Document review', 'Custom');
    await expect(move()).rejects.toThrow('Allowed transitions: Document review, Rejected.');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not jump over a distinct round when Interview is configured later', async () => {
    const { move, prisma } = screeningPipeline('HR Interview', 'Interview');
    vi.mocked(prisma.pipelineTemplate.findFirst).mockResolvedValue({
      id: 'template', name: 'Hiring', stages: [
        { id: 'screen', name: 'Screening', stageType: 'Screening', sortOrder: 1 },
        { id: 'hr', name: 'HR Interview', stageType: 'Interview', sortOrder: 2 },
        { id: 'iv', name: 'Interview', stageType: 'Interview', sortOrder: 3 },
      ],
    } as never);
    await expect(move()).rejects.toThrow('Allowed transitions: HR Interview, Rejected.');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('builds stage requirements from the persisted default pipeline and current records', async () => {
    const { service, prisma } = createService();
    vi.mocked(prisma.pipelineTemplate.findFirst).mockResolvedValue({
      id: 'pipeline-1',
      name: 'Default hiring track',
      stages: [
        {
          id: 'stage-applied',
          name: 'Applied',
          stageType: 'Screening',
          sortOrder: 0,
          slaDays: null,
          defaultOwner: null,
          entryGate: null,
          exitGate: 'document',
          required: true,
          status: 'Active',
        },
        {
          id: 'stage-screening',
          name: 'Screening',
          stageType: 'Screening',
          sortOrder: 1,
          slaDays: null,
          defaultOwner: null,
          entryGate: 'screening',
          exitGate: null,
          required: true,
          status: 'Active',
        },
      ],
    } as never);
    vi.mocked(prisma.screeningLog.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.interview.findMany).mockResolvedValue([]);
    vi.mocked(prisma.offer.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.hiringCase.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.hiringCase.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.candidateDocument.count).mockResolvedValue(0);

    const workspace = await service.getWorkspace('org-1', 'app-1', user);

    expect(workspace.templateId).toBe('pipeline-1');
    expect(workspace.nextStage).toBe('Screening');
    expect(workspace.canAdvance).toBe(false);
    expect(workspace.nextStageRequirements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'document', blocking: true, complete: false }),
        expect.objectContaining({ code: 'screening', blocking: true, complete: false }),
      ]),
    );
  });

  it('rejects a stage transition when a required gate is incomplete', async () => {
    const { service } = createService();
    vi.spyOn(service, 'getWorkspace').mockResolvedValue({
      application,
      templateId: 'pipeline-1',
      templateName: 'Default hiring track',
      stages: [],
      nextStage: 'Screening',
      nextStageRequirements: [
        {
          id: 'stage-screening:entry:0',
          code: 'screening',
          label: 'screening',
          kind: 'entry',
          required: true,
          complete: false,
          blocking: true,
        },
      ],
      canAdvance: false,
    });

    await expect(
      service.updateStage('org-1', 'app-1', 'user-1', {
        stage: 'Screening',
        expectedStage: 'Applied',
        expectedVersion: 4,
      }, user),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'STAGE_GATE_BLOCKED' }) });
  });

  it('rejects a stage that is not a canonical or persisted immediate transition', async () => {
    const { service } = createService();
    vi.spyOn(service, 'getWorkspace').mockResolvedValue({
      application,
      templateId: 'pipeline-1',
      templateName: 'Default hiring track',
      stages: [],
      nextStage: 'Screening',
      nextStageRequirements: [],
      canAdvance: true,
    });

    await expect(
      service.updateStage('org-1', 'app-1', 'user-1', {
        stage: 'Joined',
        expectedStage: 'Applied',
        expectedVersion: 4,
      }, user),
    ).rejects.toThrow(/Cannot transition application from Applied to Joined/);
  });

  it('B5: Withdrawn is not a manual exit (409 WITHDRAWN_NOT_AN_EXIT)', async () => {
    const { service } = createService();
    await expect(
      service.updateStage('org-1', 'app-1', 'user-1', { stage: 'Withdrawn', expectedStage: 'Applied', expectedVersion: 4 }, user),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'WITHDRAWN_NOT_AN_EXIT' }) });
  });

  it('B5: reopen from Rejected writes who/when/reason/from/to and clears rejectionReason', async () => {
    const { service, prisma } = createService();
    const rejected = { ...application, stage: 'Rejected', version: 4, primaryRecruiterId: 'user-1' };
    vi.spyOn(service, 'getApplication').mockResolvedValue(rejected as never);
    vi.spyOn(service, 'getWorkspace').mockResolvedValue({ application: rejected, templateId: 'p', templateName: 'p', stages: [], nextStage: null, nextStageRequirements: [], canAdvance: true } as never);
    (prisma as Record<string, unknown>).vacancyAssignment = { findMany: vi.fn().mockResolvedValue([]) };
    const calls: Array<{ kind: string; data: unknown }> = [];
    (prisma as { $transaction: unknown }).$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn({
      application: { updateMany: vi.fn(async (a: { data: unknown }) => { calls.push({ kind: 'app', data: a.data }); return { count: 1 }; }), findUnique: vi.fn().mockResolvedValue(null) },
      applicationStatusHistory: { create: vi.fn(async (a: { data: unknown }) => { calls.push({ kind: 'history', data: a.data }); }) },
      vacancy: { findUnique: vi.fn() },
    }));
    await service.updateStage('org-1', 'app-1', 'user-1', { stage: 'Screening', expectedStage: 'Rejected', expectedVersion: 4, reason: 'Re-applied with licence' }, user).catch(() => undefined);
    expect(calls.find((c) => c.kind === 'app')?.data).toMatchObject({ stage: 'Screening', rejectionReason: null });
    expect(calls.find((c) => c.kind === 'history')?.data).toMatchObject({ fromStage: 'Rejected', toStage: 'Screening', changedById: 'user-1', reason: 'Re-applied with licence' });
  });

  it('B5: Rejected without a reason is blocked (409 GATE_REJECT_REASON_REQUIRED)', async () => {
    const { service } = createService();
    vi.spyOn(service, 'getWorkspace').mockResolvedValue({
      application, templateId: 'pipeline-1', templateName: 'Default hiring track', stages: [],
      nextStage: 'Screening', nextStageRequirements: [], canAdvance: true,
    });
    await expect(
      service.updateStage('org-1', 'app-1', 'user-1', { stage: 'Rejected', expectedStage: 'Applied', expectedVersion: 4, reason: '  ' }, user),
    ).rejects.toMatchObject({ status: 409, response: expect.objectContaining({ code: 'GATE_REJECT_REASON_REQUIRED' }) });
  });

  it('returns a conflict when the expected stage or version is stale', async () => {
    const { service } = createService();

    await expect(
      service.updateStage('org-1', 'app-1', 'user-1', {
        stage: 'Screening',
        expectedStage: 'Applied',
        expectedVersion: 3,
      }, user),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'CONFLICT' }) });
  });

  it('keeps the legacy next-stage action available when no default pipeline exists', async () => {
    const { service, prisma } = createService();
    vi.mocked(prisma.pipelineTemplate.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.screeningLog.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.interview.findMany).mockResolvedValue([]);
    vi.mocked(prisma.offer.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.hiringCase.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.candidateDocument.count).mockResolvedValue(0);

    const workspace = await service.getWorkspace('org-1', 'app-1', user);

    expect(workspace.templateId).toBeNull();
    expect(workspace.nextStage).toBe('Screening');
    expect(workspace.canAdvance).toBe(true);
    expect(workspace.nextStageRequirements).toEqual([]);
  });

  it('allows the immediate custom stage from the persisted pipeline ordering', async () => {
    const { service, prisma } = createService();
    const customApplication = {
      ...application,
      stage: 'Phone Screen',
      allowedTransitions: [],
      version: 7,
      appliedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      candidate: {
        ...application.candidate,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    } as Application;
    vi.mocked(service.getApplication).mockResolvedValue(customApplication);
    vi.spyOn(service, 'getWorkspace').mockResolvedValue({
      application: customApplication,
      templateId: 'pipeline-1',
      templateName: 'Custom hiring track',
      stages: [
        { id: 'stage-phone', name: 'Phone Screen', stageType: 'Screening', sortOrder: 0, required: false, isCurrent: true, isCompleted: false, isNext: false, isAvailable: true, requirements: [] },
        { id: 'stage-panel', name: 'Panel Review', stageType: 'Interview', sortOrder: 1, required: false, isCurrent: false, isCompleted: false, isNext: true, isAvailable: true, requirements: [] },
      ],
      nextStage: 'Panel Review',
      nextStageRequirements: [],
      canAdvance: true,
    });
    const tx = {
      application: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue({
          ...customApplication,
          stage: 'Panel Review',
          version: 8,
          candidate: customApplication.candidate,
          vacancy: undefined,
          primaryRecruiter: null,
          taskOwner: null,
        }),
      },
      applicationStatusHistory: { create: vi.fn().mockResolvedValue({}) },
      vacancy: { findUnique: vi.fn(), update: vi.fn() },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never) as never);

    const updated = await service.updateStage('org-1', 'app-1', 'user-1', {
      stage: 'Panel Review',
      expectedStage: 'Phone Screen',
      expectedVersion: 7,
    }, user);

    expect(updated.stage).toBe('Panel Review');
    expect(tx.application.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ stage: 'Phone Screen', version: 7 }),
      data: expect.objectContaining({ stage: 'Panel Review' }),
    }));
    expect(tx.applicationStatusHistory.create).toHaveBeenCalled();
  });

  it('does not bypass a configured pipeline with a canonical stage jump', async () => {
    const { service } = createService();
    vi.spyOn(service, 'getWorkspace').mockResolvedValue({
      application,
      templateId: 'pipeline-1',
      templateName: 'Custom hiring track',
      stages: [
        { id: 'stage-applied', name: 'Applied', stageType: 'Screening', sortOrder: 0, required: false, isCurrent: true, isCompleted: false, isNext: false, isAvailable: true, requirements: [] },
        { id: 'stage-phone', name: 'Phone Screen', stageType: 'Screening', sortOrder: 1, required: false, isCurrent: false, isCompleted: false, isNext: true, isAvailable: true, requirements: [] },
      ],
      nextStage: 'Phone Screen',
      nextStageRequirements: [],
      canAdvance: true,
    });

    await expect(
      service.updateStage('org-1', 'app-1', 'user-1', {
        stage: 'Screening',
        expectedStage: 'Applied',
        expectedVersion: 4,
      }, user),
    ).rejects.toThrow(/Cannot transition application from Applied to Screening/);
  });

  it('records a completed CV screening log when rejecting from Applied or Screening for suitability', async () => {
    const { service, prisma } = createService();
    vi.spyOn(service, 'getWorkspace').mockResolvedValue({
      application,
      templateId: 'pipeline-1',
      templateName: 'Default hiring track',
      stages: [],
      nextStage: 'Screening',
      nextStageRequirements: [],
      canAdvance: true,
    });
    (prisma as Record<string, unknown>).masterDataValue = {
      findFirst: vi.fn().mockResolvedValue({ name: 'Not qualified' }),
    };
    const screeningLogCreate = vi.fn().mockResolvedValue({});
    const tx = {
      application: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue({
          ...application,
          stage: 'Rejected',
          version: 5,
          rejectionReason: 'Not qualified',
          candidate: { ...application.candidate, createdAt: new Date(), updatedAt: new Date() },
          vacancy: undefined,
          primaryRecruiter: null,
          taskOwner: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          appliedAt: new Date(),
        }),
      },
      applicationStatusHistory: { create: vi.fn().mockResolvedValue({}) },
      screeningLog: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: screeningLogCreate,
      },
      vacancy: { findUnique: vi.fn() },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never) as never);

    await service.updateStage('org-1', 'app-1', 'user-1', {
      stage: 'Rejected',
      expectedStage: 'Applied',
      expectedVersion: 4,
      reason: 'Not qualified',
    }, user);

    expect(screeningLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: 'org-1',
        applicationId: 'app-1',
        screenerId: 'user-1',
        outcome: 'Failed',
        notes: 'Not qualified',
        method: 'CV Review',
        evidenceSource: 'CV / Application Review',
        nextStep: 'Do not proceed',
      }),
    });
  });

  it('does not duplicate a ScreeningLog when rejecting an already-screened application or closing for administrative reasons', async () => {
    const { service, prisma } = createService();
    vi.spyOn(service, 'getWorkspace').mockResolvedValue({
      application,
      templateId: 'pipeline-1',
      templateName: 'Default hiring track',
      stages: [],
      nextStage: 'Screening',
      nextStageRequirements: [],
      canAdvance: true,
    });
    (prisma as Record<string, unknown>).masterDataValue = {
      findFirst: vi.fn().mockResolvedValue({ name: 'Not qualified' }),
    };
    const screeningLogCreate = vi.fn().mockResolvedValue({});
    const txExisting = {
      application: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findUnique: vi.fn().mockResolvedValue({
          ...application,
          stage: 'Rejected',
          version: 5,
          candidate: { ...application.candidate, createdAt: new Date(), updatedAt: new Date() },
          vacancy: undefined,
          primaryRecruiter: null,
          taskOwner: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          appliedAt: new Date(),
        }),
      },
      applicationStatusHistory: { create: vi.fn().mockResolvedValue({}) },
      screeningLog: {
        findFirst: vi.fn().mockResolvedValue({ id: 'existing-screen-log' }),
        create: screeningLogCreate,
      },
      vacancy: { findUnique: vi.fn() },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(txExisting as never) as never);

    await service.updateStage('org-1', 'app-1', 'user-1', {
      stage: 'Rejected',
      expectedStage: 'Applied',
      expectedVersion: 4,
      reason: 'Not qualified',
    }, user);
    expect(screeningLogCreate).not.toHaveBeenCalled();

    txExisting.screeningLog.findFirst.mockResolvedValue(null);
    await service.updateStage('org-1', 'app-1', 'user-1', {
      stage: 'Rejected',
      expectedStage: 'Applied',
      expectedVersion: 4,
      reason: 'Withdrawn by candidate',
    }, user);
    expect(screeningLogCreate).not.toHaveBeenCalled();
  });
});
