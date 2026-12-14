import { describe, expect, it, vi, beforeEach } from 'vitest';
import { DocumentsService } from '../documents.service';
import { DocumentScannerService } from '../document-scanner.service';

const ORG = '11111111-1111-4111-8111-111111111111';
const CAND = '22222222-2222-4222-8222-222222222222';
const PREVIOUS_CV = '33333333-3333-4333-8333-333333333333';
const NEW_CV = '44444444-4444-4444-8444-444444444444';

function pdf(): Buffer {
  return Buffer.from('%PDF-1.1\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
}

function createdRow(documentType: string, fileName: string, scanStatus: string, storageKey: string) {
  return {
    id: NEW_CV,
    organizationId: ORG,
    candidateId: CAND,
    documentType,
    fileName,
    fileSize: pdf().length,
    mimeType: 'application/pdf',
    storageKey,
    storageProvider: storageKey.startsWith('metadata-only/') ? 'metadata-only' : 'local-private',
    sha256: 'a'.repeat(64),
    extractionText: null,
    scanStatus,
    scanProvider: 'signature',
    scanMessage: 'Binary signature and malware test-signature checks passed.',
    scannedAt: new Date('2026-12-14T10:00:00Z'),
    parserStatus: 'NotStarted',
    parserVersion: null,
    retentionExpiresAt: null,
    consentStatus: 'Unknown',
    deletedAt: null,
    uploadedById: '55555555-5555-4555-8555-555555555555',
    uploadedBy: null,
    candidate: { firstName: 'Sara', lastName: 'Demo' },
    createdAt: new Date('2026-12-14T10:00:00Z'),
    updatedAt: new Date('2026-12-14T10:00:00Z'),
  };
}

describe('staff CV replacement audit', () => {
  const prisma = {
    candidate: { findFirst: vi.fn() },
    candidateDocument: { findFirst: vi.fn(), count: vi.fn(), create: vi.fn(), delete: vi.fn(), deleteMany: vi.fn() },
  };
  const audit = { log: vi.fn() };
  const storage = { put: vi.fn(), remove: vi.fn() };
  const matching = { deriveEvidenceInBackground: vi.fn() };
  let service: DocumentsService;

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.candidate.findFirst.mockResolvedValue({ id: CAND, firstName: 'Sara', lastName: 'Demo' });
    prisma.candidateDocument.findFirst.mockResolvedValue({
      id: PREVIOUS_CV,
      fileName: 'sara-cv-v1.pdf',
      createdAt: new Date('2026-12-01T09:00:00Z'),
    });
    prisma.candidateDocument.count.mockResolvedValue(1);
    storage.put.mockResolvedValue({ storageKey: `${ORG}/${CAND}/new-cv.pdf`, provider: 'local-private' });
    audit.log.mockResolvedValue(undefined);
    service = new DocumentsService(
      prisma as never,
      audit as never,
      new DocumentScannerService(),
      storage as never,
      undefined,
      matching as never,
    );
  });

  function upload(documentType: string, fileName = 'sara-cv-v2.pdf', buffer = pdf()) {
    return service.uploadFile(
      ORG,
      '55555555-5555-4555-8555-555555555555',
      { candidateId: CAND, documentType } as never,
      { buffer, originalname: fileName, mimetype: 'application/pdf', size: buffer.length },
    );
  }

  it('records CV_REPLACE with both versions and keeps the previous CV row', async () => {
    prisma.candidateDocument.create.mockResolvedValue(createdRow('CV', 'sara-cv-v2.pdf', 'Clean', `${ORG}/${CAND}/new-cv.pdf`));

    await upload('CV');

    const replace = audit.log.mock.calls.map(([row]) => row).find((row) => row.action === 'CV_REPLACE');
    expect(replace).toBeDefined();
    expect(replace.beforeData).toMatchObject({ documentId: PREVIOUS_CV, fileName: 'sara-cv-v1.pdf', version: 1 });
    expect(replace.afterData).toMatchObject({ documentId: NEW_CV, fileName: 'sara-cv-v2.pdf', version: 2 });
    expect(replace.entityId).toBe(NEW_CV);
    // A replacement is a new row; nothing about the old document is deleted or updated.
    expect(prisma.candidateDocument.delete).not.toHaveBeenCalled();
    expect(prisma.candidateDocument.deleteMany).not.toHaveBeenCalled();
  });

  it('does not claim a replacement for a non-CV document', async () => {
    prisma.candidateDocument.create.mockResolvedValue(createdRow('Passport copy', 'passport.pdf', 'Clean', `${ORG}/${CAND}/passport.pdf`));

    await upload('Passport copy', 'passport.pdf');

    expect(audit.log.mock.calls.map(([row]) => row.action)).not.toContain('CV_REPLACE');
    expect(prisma.candidateDocument.findFirst).not.toHaveBeenCalled();
  });

  it('does not claim a replacement when the new file fails its scan', async () => {
    prisma.candidateDocument.create.mockResolvedValue(createdRow('CV', 'broken.pdf', 'Rejected', `metadata-only/${ORG}/${CAND}/x`));

    await upload('CV', 'broken.pdf', Buffer.from('not a pdf at all'));

    expect(audit.log.mock.calls.map(([row]) => row.action)).not.toContain('CV_REPLACE');
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('treats Resume as a CV type so the previous CV is still replaced', async () => {
    prisma.candidateDocument.create.mockResolvedValue(createdRow('Resume', 'resume.pdf', 'Clean', `${ORG}/${CAND}/resume.pdf`));

    await upload('Resume', 'resume.pdf');

    expect(audit.log.mock.calls.map(([row]) => row.action)).toContain('CV_REPLACE');
  });
});
