import { describe, expect, it, vi } from 'vitest';
import { MasterDataService } from '../master-data.service';
import { resolveScreeningOutcome } from '../screening-outcomes';

describe('Screening outcomes semantic preservation (R8)', () => {
  it('preserves canonical code and metadata.behaviorCode when an admin renames an outcome', async () => {
    const updateMock = vi.fn().mockResolvedValue({
      id: 'out-1',
      organizationId: 'org-1',
      category: 'screening-outcomes',
      code: 'PASSED',
      name: 'Shortlisted',
      metadata: { behaviorCode: 'PASSED' },
      status: 'Active',
      version: 2,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const tx = {
      $executeRaw: vi.fn(),
      masterDataValue: {
        findMany: vi.fn().mockResolvedValue([{ id: 'out-1', code: 'PASSED', name: 'Passed' }]),
        findFirst: vi.fn().mockResolvedValue({
          id: 'out-1',
          organizationId: 'org-1',
          category: 'screening-outcomes',
          code: 'PASSED',
          name: 'Passed',
          metadata: { behaviorCode: 'PASSED' },
          version: 1,
        }),
        update: updateMock,
      },
    };
    const prisma = {
      $transaction: vi.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
      masterDataValue: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'out-1',
            organizationId: 'org-1',
            category: 'screening-outcomes',
            code: 'PASSED',
            name: 'Shortlisted',
            metadata: { behaviorCode: 'PASSED' },
            status: 'Active',
            version: 2,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]),
      },
    };

    const service = new MasterDataService(prisma as never);
    const saved = await service.saveCatalogBatch('org-1', 'screening-outcomes', [
      { id: 'out-1', name: 'Shortlisted', status: 'Active', expectedVersion: 1 },
    ]);

    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          code: 'PASSED',
          name: 'Shortlisted',
          metadata: { behaviorCode: 'PASSED' },
        }),
      }),
    );
    expect(saved.data[0]).toMatchObject({ code: 'PASSED', name: 'Shortlisted', metadata: { behaviorCode: 'PASSED' } });
  });

  it('resolves renamed outcomes to their canonical behaviorCode', async () => {
    const db = {
      masterDataValue: {
        findMany: vi.fn().mockResolvedValue([
          { code: 'INFO_REQUESTED', name: 'Need Documents', metadata: { behaviorCode: 'INFO_REQUESTED' } },
          { code: 'PASSED', name: 'Shortlisted', metadata: { behaviorCode: 'PASSED' } },
        ]),
      },
    };
    await expect(resolveScreeningOutcome(db as never, 'org-1', 'Need Documents')).resolves.toEqual({
      storedName: 'Need Documents',
      code: 'INFO_REQUESTED',
      behaviorCode: 'INFO_REQUESTED',
    });
    await expect(resolveScreeningOutcome(db as never, 'org-1', 'Shortlisted')).resolves.toEqual({
      storedName: 'Shortlisted',
      code: 'PASSED',
      behaviorCode: 'PASSED',
    });
  });
});
