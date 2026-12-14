import { describe, expect, it, vi } from 'vitest';
import { InterviewsService } from '../interviews.service';

const ORG = '11111111-1111-4111-8111-111111111111';
const CAND = '22222222-2222-4222-8222-222222222222';

describe('interviewer candidate CV', () => {
  function build() {
    const prisma = {
      interview: { findFirst: vi.fn() },
      candidateDocument: { findFirst: vi.fn() },
    };
    const documents = { getFile: vi.fn() };
    const service = new InterviewsService(prisma as never, {} as never, {} as never, documents as never, undefined);
    return { prisma, documents, service };
  }

  it('asks for the newest CV that is clean and has stored bytes', async () => {
    const { prisma, documents, service } = build();
    prisma.interview.findFirst.mockResolvedValue({ application: { candidateId: CAND } });
    prisma.candidateDocument.findFirst.mockResolvedValue({ id: 'cv-clean' });
    documents.getFile.mockResolvedValue({ path: '/tmp/cv.pdf', fileName: 'cv.pdf', mimeType: 'application/pdf' });

    await service.getCandidateCvFile(ORG, 'interview-1');

    expect(prisma.candidateDocument.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        organizationId: ORG,
        candidateId: CAND,
        scanStatus: 'Clean',
        storageProvider: { not: 'metadata-only' },
        NOT: { storageKey: { startsWith: 'metadata-only/' } },
      }),
      orderBy: { createdAt: 'desc' },
    }));
    expect(documents.getFile).toHaveBeenCalledWith(ORG, 'cv-clean');
  });

  it('reports no CV instead of serving a replacement that failed its scan', async () => {
    const { prisma, documents, service } = build();
    prisma.interview.findFirst.mockResolvedValue({ application: { candidateId: CAND } });
    prisma.candidateDocument.findFirst.mockResolvedValue(null);

    await expect(service.getCandidateCvFile(ORG, 'interview-1')).rejects.toThrow(/no CV on file/i);
    expect(documents.getFile).not.toHaveBeenCalled();
  });
});
