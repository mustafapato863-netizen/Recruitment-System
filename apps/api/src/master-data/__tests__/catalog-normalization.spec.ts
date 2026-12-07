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
});
