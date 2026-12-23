import { BadRequestException, ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PipelineSettingsService } from '../pipeline-settings.service';

describe('PipelineSettingsService.addStage & updateStage', () => {
  const orgId = 'org-1';
  const templateId = 'tpl-1';

  const makePrisma = (activeStages: Array<Record<string, unknown>>) => {
    const prisma = {
      pipelineTemplate: {
        findFirst: vi.fn().mockResolvedValue({ id: templateId, organizationId: orgId, status: 'Active' }),
      },
      pipelineStage: {
        findMany: vi.fn().mockResolvedValue(activeStages),
        findFirst: vi.fn().mockResolvedValue(activeStages[0] ?? null),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockImplementation(async ({ data }) => ({ id: 'stage-new', ...data })),
        update: vi.fn().mockImplementation(async ({ data }) => ({ id: 'stage-1', ...data })),
      },
      $transaction: vi.fn(async (fnOrOps: unknown) => {
        if (typeof fnOrOps === 'function') {
          return fnOrOps(prisma);
        }
        return Promise.all(fnOrOps as Promise<unknown>[]);
      }),
    };
    return prisma;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('inserts non-exit stages before existing exit stages and shifts exit sortOrder', async () => {
    const prisma = makePrisma([
      { id: 's1', name: 'Offer', stageType: 'Offer', sortOrder: 3, status: 'Active' },
      { id: 's2', name: 'Rejected', stageType: 'exit', sortOrder: 4, status: 'Active' },
      { id: 's3', name: 'Withdrawn', stageType: 'exit', sortOrder: 5, status: 'Active' },
    ]);
    const service = new PipelineSettingsService(prisma as never);

    const created = await service.addStage(orgId, templateId, {
      name: 'Pre-hire',
      stageType: 'Pre-Hire',
    });

    expect(prisma.pipelineStage.updateMany).toHaveBeenCalledWith({
      where: { templateId, status: { not: 'Archived' }, sortOrder: { gte: 4 } },
      data: { sortOrder: { increment: 1 } },
    });
    expect(created).toMatchObject({
      name: 'Pre-hire',
      stageType: 'Pre-Hire',
      sortOrder: 4,
      isHiredStage: false,
      status: 'Active',
    });
  });

  it('defaults isHiredStage to true when stageType is Joined or Hired', async () => {
    const prisma = makePrisma([
      { id: 's1', name: 'Pre-hire', stageType: 'Pre-Hire', sortOrder: 4, status: 'Active' },
    ]);
    const service = new PipelineSettingsService(prisma as never);

    const created = await service.addStage(orgId, templateId, {
      name: 'Hired',
      stageType: 'Joined',
    });

    expect(created).toMatchObject({
      name: 'Hired',
      stageType: 'Joined',
      sortOrder: 5,
      isHiredStage: true,
    });
  });

  it('rejects empty stage name and case-insensitive duplicates', async () => {
    const prisma = makePrisma([
      { id: 's1', name: 'Pre-hire', stageType: 'Pre-Hire', sortOrder: 4, status: 'Active' },
    ]);
    const service = new PipelineSettingsService(prisma as never);

    await expect(service.addStage(orgId, templateId, { name: '   ', stageType: 'Pre-Hire' })).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.addStage(orgId, templateId, { name: 'pre-hire', stageType: 'Pre-Hire' })).rejects.toThrow(
      ConflictException,
    );
  });

  it('rejects invalid behaviorCode, invalid slaDays, and duplicate terminal Joined stage', async () => {
    const prisma = makePrisma([
      { id: 's-offer', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 1, status: 'Active' },
      { id: 's-pre', name: 'Pre-Hire', stageType: 'Pre-Hire', behaviorCode: 'Pre-Hire', sortOrder: 2, status: 'Active' },
      { id: 's-joined', name: 'Joined', stageType: 'Joined', behaviorCode: 'Joined', sortOrder: 3, isHiredStage: true, status: 'Active' },
    ]);
    const service = new PipelineSettingsService(prisma as never);

    await expect(
      service.addStage(orgId, templateId, { name: 'Bad', stageType: 'Custom', behaviorCode: 'NotARealCode' }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'INVALID_STAGE_CONFIG', fields: expect.objectContaining({ behaviorCode: expect.any(Array) }) }),
    });

    await expect(
      service.addStage(orgId, templateId, { name: 'Phone Screen', stageType: 'Screening', slaDays: 0 }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'INVALID_STAGE_CONFIG', fields: expect.objectContaining({ slaDays: expect.any(Array) }) }),
    });

    await expect(
      service.addStage(orgId, templateId, { name: 'Hired Copy', stageType: 'Joined', behaviorCode: 'Joined' }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'INVALID_STAGE_CONFIG' }),
    });
  });

  it('blocks bypassing mandatory Offer -> Pre-Hire -> Joined ordering on reorderStages', async () => {
    const prisma = makePrisma([
      { id: 's-offer', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 0, status: 'Active' },
      { id: 's-pre', name: 'Pre-Hire', stageType: 'Pre-Hire', behaviorCode: 'Pre-Hire', sortOrder: 1, status: 'Active' },
      { id: 's-joined', name: 'Joined', stageType: 'Joined', behaviorCode: 'Joined', sortOrder: 2, isHiredStage: true, status: 'Active' },
    ]);
    const service = new PipelineSettingsService(prisma as never);

    await expect(
      service.reorderStages(orgId, templateId, { stageIds: ['s-pre', 's-offer', 's-joined'] }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'INVALID_STAGE_CONFIG' }),
    });
  });

  it('blocks disabling/deleting mandatory Offer/Pre-Hire/Joined or stages with active applications, and migrates app stage names on rename', async () => {
    const prisma = makePrisma([
      { id: 's-screen', name: 'Screening', stageType: 'Screening', behaviorCode: 'Screening', sortOrder: 0, status: 'Active' },
      { id: 's-offer', name: 'Offer', stageType: 'Offer', behaviorCode: 'Offer', sortOrder: 1, status: 'Active' },
      { id: 's-pre', name: 'Pre-Hire', stageType: 'Pre-Hire', behaviorCode: 'Pre-Hire', sortOrder: 2, status: 'Active' },
      { id: 's-joined', name: 'Joined', stageType: 'Joined', behaviorCode: 'Joined', sortOrder: 3, isHiredStage: true, status: 'Active' },
    ]) as unknown as Record<string, unknown>;
    const appCount = vi.fn().mockResolvedValue(2);
    const appUpdateMany = vi.fn().mockResolvedValue({ count: 2 });
    prisma.application = { count: appCount, updateMany: appUpdateMany };
    const service = new PipelineSettingsService(prisma as never);

    // Deleting mandatory Offer stage is blocked
    await expect(service.deleteStage(orgId, templateId, 's-offer')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'MANDATORY_STAGE_REQUIRED' }),
    });

    // Disabling Screening while 2 applications are in it is blocked
    await expect(service.updateStage(orgId, templateId, 's-screen', { status: 'Inactive' })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'STAGE_IN_USE' }),
    });

    // Renaming Screening -> Initial Screen updates applications atomically
    (prisma.pipelineStage as { findFirst: ReturnType<typeof vi.fn> }).findFirst
      .mockResolvedValueOnce({ id: 's-screen', name: 'Screening', stageType: 'Screening', behaviorCode: 'Screening', sortOrder: 0, status: 'Active' })
      .mockResolvedValueOnce(null);
    await service.updateStage(orgId, templateId, 's-screen', { name: 'Initial Screen' });
    expect(appUpdateMany).toHaveBeenCalledWith({
      where: { organizationId: orgId, stage: 'Screening' },
      data: { stage: 'Initial Screen' },
    });
  });
});
