import { describe, expect, it, vi, beforeEach } from 'vitest';
import { MatchingService } from '../matching.service';
import { CV_TEXT_DOCUMENT_LIMIT, currentCvEvidence } from '../skill-evidence';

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
  const tx = { candidateSkillEvidence: { deleteMany: vi.fn(), createMany: vi.fn(), create: vi.fn() } };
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

  it('reads only the newest eligible CV when deriving evidence', async () => {
    prisma.candidateDocument.findMany.mockResolvedValue([{ id: 'cv-newest', extractionText: 'SQL and React' }]);

    await service.deriveEvidence(ORG, CAND, null);

    expect(prisma.candidateDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId: ORG, candidateId: CAND }),
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: CV_TEXT_DOCUMENT_LIMIT,
    }));
    expect(CV_TEXT_DOCUMENT_LIMIT).toBe(1);
  });

  it('never deletes evidence rows to enforce the rule', async () => {
    prisma.candidateDocument.findMany.mockResolvedValue([{ id: 'cv-newest', extractionText: 'SQL' }]);

    await service.deriveEvidence(ORG, CAND, null);

    expect(tx.candidateSkillEvidence.deleteMany).not.toHaveBeenCalled();
  });
});

describe('currentCvEvidence', () => {
  const rows = [
    { id: 'e1', sourceType: 'CV_TEXT', sourceRef: 'cv-old', snippet: 'React' },
    { id: 'e2', sourceType: 'CV_TEXT', sourceRef: 'cv-newest', snippet: 'SQL' },
    { id: 'e3', sourceType: 'SCREENING_NOTE', sourceRef: 'screen-1', snippet: 'React in interview' },
    { id: 'e4', sourceType: 'MANUAL', sourceRef: null, snippet: 'Added by recruiter' },
    { id: 'e5', sourceType: 'CV_TEXT', sourceRef: null, snippet: 'no document reference' },
  ];

  it('drops CV text taken from a superseded CV and keeps every other source', () => {
    const kept = currentCvEvidence(rows, new Set(['cv-newest']));
    expect(kept.map((row) => row.id)).toEqual(['e2', 'e3', 'e4', 'e5']);
  });

  it('keeps CV text with no document reference rather than guessing it is stale', () => {
    const kept = currentCvEvidence(rows, new Set());
    expect(kept.map((row) => row.id)).toEqual(['e1', 'e2', 'e3', 'e4', 'e5']);
  });
});
