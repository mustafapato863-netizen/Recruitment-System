import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service';
import { RecruiterTargetsService } from '../recruiter-targets.service';

describe('RecruiterTargetsService — screening count accuracy', () => {
  it('counts completed ScreeningLog entries rather than applications in Screening stage', async () => {
    const prisma = {
      application: {
        count: vi.fn().mockResolvedValue(4),
      },
      screeningLog: {
        count: vi.fn().mockResolvedValue(2),
        findMany: vi.fn().mockResolvedValue([{ applicationId: 'a1' }, { applicationId: 'a2' }]),
      },
      interview: { count: vi.fn().mockResolvedValue(1) },
      offer: { count: vi.fn().mockResolvedValue(1) },
      offerVersion: { count: vi.fn().mockResolvedValue(1) },
      applicationStatusHistory: { count: vi.fn().mockResolvedValue(1) },
      candidate: { count: vi.fn().mockResolvedValue(3) },
      recruiterTarget: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 't1',
            organizationId: 'org-1',
            recruiterId: 'rec-1',
            setById: 'mgr-1',
            period: 'monthly',
            month: new Date().toISOString().slice(0, 7),
            calls: 10,
            screenings: 5,
            interviews: 3,
            offers: 2,
            hires: 1,
            cvSourced: 10,
            notes: null,
            isActive: true,
            recruiter: { id: 'rec-1', displayName: 'Sarah Ahmed' },
            setBy: { id: 'mgr-1', displayName: 'Mona Manager' },
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]),
      },
    };

    const service = new RecruiterTargetsService(prisma as unknown as PrismaService);
    const progress = await service.getMyProgress('org-1', 'rec-1');

    expect(progress).toHaveLength(1);
    expect(progress[0].actual.screenings).toBe(2);
    expect(prisma.screeningLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        distinct: ['applicationId'],
      }),
    );
  });
});
