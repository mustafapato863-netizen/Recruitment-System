import { describe, expect, it, vi, beforeEach } from 'vitest';
import { MatchingService } from '../matching.service';
import { CV_TEXT_DOCUMENT_LIMIT } from '../skill-evidence';

const ORG = '11111111-1111-4111-8111-111111111111';
const CAND = '22222222-2222-4222-8222-222222222222';

describe('newest CV only counts as CV text', () => {
  const prisma = {
    candidate: { findFirst: vi.fn() },
    candidateDocument: { findMany: vi.fn() },
    masterDataValue: { findMany: vi.fn() },
    screeningLog: { findMany: vi.fn() },
    interviewScorecard: { findMany: vi.fn() },
    $transaction: vi.fn(),
  };
  const deleteMany = vi.fn();
  const tx = { candidateSkillEvidence: { deleteMany, createMany: vi.fn(), create: vi.fn() } };
  let service: MatchingService;

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.candidate.findFirst.mockResolvedValue({ id: CAND, organizationId: ORG, skills: [] });
    prisma.masterDataValue.findMany.mockResolvedValue([]);
    prisma.screeningLog.findMany.mockResolvedValue([]);
    prisma.interviewScorecard.findMany.mockResolvedValue([]);
    prisma.$transaction.mockImplementation(async (cb: (client: unknown) => unknown) => cb(tx));
    service = new MatchingService(prisma as never, {} as never);
  });

  it('reads only the newest eligible CV and drops evidence recorded from an older one', async () => {
    prisma.candidateDocument.findMany.mockResolvedValue([{ id: 'cv-newest', extractionText: 'SQL and React' }]);

    await service.deriveEvidence(ORG, CAND, null);

    expect(prisma.candidateDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId: ORG, candidateId: CAND }),
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: CV_TEXT_DOCUMENT_LIMIT,
    }));
    expect(CV_TEXT_DOCUMENT_LIMIT).toBe(1);
    expect(deleteMany).toHaveBeenCalledTimes(1);
    const where = deleteMany.mock.calls[0][0].where;
    expect(where.sourceType).toBe('CV_TEXT');
    expect(where.candidateSkill).toEqual({ candidateId: CAND });
    expect(where.OR).toEqual([{ sourceRef: null }, { sourceRef: { notIn: ['cv-newest'] } }]);
  });

  it('keeps existing evidence when the candidate has no eligible CV to derive from', async () => {
    prisma.candidateDocument.findMany.mockResolvedValue([]);

    await service.deriveEvidence(ORG, CAND, null);

    expect(deleteMany).not.toHaveBeenCalled();
  });
});
