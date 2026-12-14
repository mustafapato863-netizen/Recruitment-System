import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { catalogKey, normalizeBranchCity, normalizeCatalogText, uniqueCatalogNames } from '../catalog-normalization';
import { MasterDataService } from '../master-data.service';

describe('catalog normalization', () => {
  it('removes invisible spreadsheet whitespace without changing words', () => {
    expect(normalizeCatalogText('  Digital\u00a0  Marketing\u202fManager  ')).toBe('Digital Marketing Manager');
  });

  it('uses a case-insensitive key and keeps the first display spelling', () => {
    expect(catalogKey('  ICU ')).toBe('icu');
    expect(uniqueCatalogNames(['ICU', 'icu', ' ICU\u00a0', 'BLS'])).toEqual(['ICU', 'BLS']);
  });

  it('maps the retired Offshore city label to Cairo', () => {
    expect(normalizeBranchCity('  offshore ')).toBe('Cairo');
    expect(normalizeBranchCity('Dubai')).toBe('Dubai');
    expect(normalizeBranchCity('')).toBeNull();
  });

  it('syncs vacancy skills into the organization catalog idempotently', async () => {
    const create = vi.fn().mockImplementation(async ({ data }) => ({
      ...data,
      id: 'skill-2',
      version: 1,
      metadata: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    const tx = {
      $executeRaw: vi.fn(),
      masterDataValue: {
        findMany: vi.fn().mockResolvedValue([{
          id: 'skill-1',
          name: 'ICU',
          status: 'Inactive',
          code: null,
          organizationId: 'org-1',
          category: 'skills',
          metadata: null,
          version: 1,
          createdAt: new Date(),
          updatedAt: new Date(),
        }]),
        update: vi.fn(),
        create,
      },
    };

    const service = new MasterDataService({} as never);
    const result = await service.syncSkillsInTransaction(tx as never, 'org-1', [' ICU ', 'BLS', 'bls']);

    expect(result).toEqual(['ICU', 'BLS']);
    // B6: an admin-deactivated skill is never reactivated by saving a job.
    expect(tx.masterDataValue.update).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ name: 'BLS', category: 'skills' }) }));
  });

  it('rejects duplicate position titles with extra spaces or different casing on single create and same batch', async () => {
    const tx = {
      $executeRaw: vi.fn(),
      position: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'p-1', code: 'POS-0001', title: 'Web Developer' },
        ]),
        create: vi.fn().mockResolvedValue({ id: 'p-2', code: 'POS-0002', title: 'QA Engineer' }),
        updateMany: vi.fn(),
        findUniqueOrThrow: vi.fn(),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const service = new MasterDataService(prisma as never);

    await expect(
      service.createPositionInTransaction(tx as never, 'org-1', { title: '  Web\u00a0  Developer  ' }),
    ).rejects.toThrow(ConflictException);

    // Same-batch duplicates ("QA Engineer" and "QA   Engineer") also get rejected before second insert
    await expect(
      service.saveCatalogBatch('org-1', 'job-titles', [
        { name: '  QA   Engineer ' },
        { name: 'qa   engineer' },
      ]),
    ).rejects.toThrow(ConflictException);
    expect(tx.position.create).toHaveBeenCalledTimes(1);
    expect(tx.position.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ title: 'QA Engineer' }) }),
    );
  });

  it('preserves existing branch country and city when partial batch updates omit them', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const savedBranch = {
      id: 'branch-riyadh',
      organizationId: 'org-1',
      code: 'BR-RUH',
      name: 'SGH Riyadh Central',
      country: 'SAU',
      city: 'Riyadh',
      timezone: 'Asia/Riyadh',
      status: 'Active',
      version: 4,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const tx = {
      $executeRaw: vi.fn(),
      branch: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'branch-riyadh', code: 'BR-RUH', name: 'SGH Riyadh' },
        ]),
        updateMany,
        findUniqueOrThrow: vi.fn().mockResolvedValue(savedBranch),
      },
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
      branch: { findMany: vi.fn().mockResolvedValue([savedBranch]) },
    };
    const service = new MasterDataService(prisma as never);

    await service.saveCatalogBatch('org-1', 'branches', [
      { id: 'branch-riyadh', name: 'SGH Riyadh Central', status: 'Active', expectedVersion: 3 },
    ]);

    const updateArg = updateMany.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(updateArg.data.name).toBe('SGH Riyadh Central');
    expect(updateArg.data.status).toBe('Active');
    expect('country' in updateArg.data).toBe(false);
    expect('city' in updateArg.data).toBe(false);
  });

  it('preserves existing code and metadata when partial batch updates on MasterDataValue omit them', async () => {
    const update = vi.fn().mockResolvedValue({
      id: 'it-1',
      organizationId: 'org-1',
      category: 'interview-types',
      code: 'TECHNICAL',
      name: 'Technical Panel',
      metadata: { defaultDuration: 60 },
      status: 'Active',
      version: 2,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const tx = {
      $executeRaw: vi.fn(),
      masterDataValue: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'it-1', code: 'TECHNICAL', name: 'Technical' },
        ]),
        findFirst: vi.fn().mockResolvedValue({
          id: 'it-1',
          organizationId: 'org-1',
          category: 'interview-types',
          code: 'TECHNICAL',
          name: 'Technical',
          metadata: { defaultDuration: 60 },
          status: 'Active',
          version: 1,
        }),
        update,
      },
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
      masterDataValue: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const service = new MasterDataService(prisma as never);

    await service.saveCatalogBatch('org-1', 'interview-types', [
      { id: 'it-1', name: 'Technical Panel', status: 'Active', expectedVersion: 1 },
    ]);

    const updateArg = update.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(updateArg.data.name).toBe('Technical Panel');
    expect('code' in updateArg.data).toBe(false);
    expect('metadata' in updateArg.data).toBe(false);
  });
});
