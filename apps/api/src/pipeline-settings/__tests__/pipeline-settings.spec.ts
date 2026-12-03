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
});
