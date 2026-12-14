import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { PrismaVacancyCoreRepository } from '../prisma-vacancy-core.repository';

describe('PrismaVacancyCoreRepository active Master Data references', () => {
  it('requires active branch and position when creating a new requisition', async () => {
    const branchFindFirst = vi.fn().mockResolvedValue(null);
    const positionFindFirst = vi.fn().mockResolvedValue({ id: 'pos-1' });
    const userFindFirst = vi.fn().mockResolvedValue({ id: 'usr-1' });
    const create = vi.fn();
    const prisma = {
      branch: { findFirst: branchFindFirst },
      position: { findFirst: positionFindFirst },
      user: { findFirst: userFindFirst },
      vacancyRequest: { create },
    };
    const repo = new PrismaVacancyCoreRepository(prisma as never);

    await expect(
      repo.createRequest({
        organizationId: 'org-1',
        branchId: 'branch-archived',
        positionId: 'pos-1',
        requesterId: 'usr-1',
        requestedHeadcount: 1,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(branchFindFirst).toHaveBeenCalledWith({
      where: { id: 'branch-archived', organizationId: 'org-1', status: 'Active' },
      select: { id: true },
    });
    expect(positionFindFirst).toHaveBeenCalledWith({
      where: { id: 'pos-1', organizationId: 'org-1', status: 'Active' },
      select: { id: true },
    });
    expect(create).not.toHaveBeenCalled();
  });
});
