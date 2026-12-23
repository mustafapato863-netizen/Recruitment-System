import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Prisma } from '@recruitflow/database';
import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import type { PrismaService } from '../../database/prisma.service';
import { DocumentStorageService } from '../../documents/document-storage.service';
import { AnonymizeCandidateDto } from '../candidates.dto';
import { CandidatesService } from '../candidates.service';

const ORG_ID = '10000000-0000-4000-8000-000000000001';
const ADMIN_USER: AuthUser = {
  userId: 'admin-1',
  organizationId: ORG_ID,
  tokenVersion: 0,
  roleCodes: ['ADMINISTRATOR'],
};

function createTxMock() {
  return {
    candidate: { update: vi.fn().mockResolvedValue({}) },
    candidateDocument: {
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    application: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    applicationStatusHistory: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    applicationNote: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    screeningLog: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    screeningDraft: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
    interview: {
      findMany: vi.fn().mockResolvedValue([{ id: 'int-1' }]),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    interviewScorecard: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    interviewScorecardRating: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    offer: { findMany: vi.fn().mockResolvedValue([{ id: 'off-1' }]) },
    offerVersion: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    offerVersionDecision: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    hiringCase: { findMany: vi.fn().mockResolvedValue([{ id: 'hc-1' }]) },
    complianceRequirement: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    joiningPostponement: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    candidateSkillEvidence: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    candidateOutreach: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    talentPoolCandidate: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    notification: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    emailOutbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    $executeRaw: vi.fn().mockResolvedValue(1),
    candidateImportRow: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  };
}

function candidateRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cand-1',
    candidateCode: 'CND-2026-101',
    email: 'nora.salem@synthetic.test',
    emailNormalized: 'nora.salem@synthetic.test',
    phone: '+966501112233',
    phoneNormalized: '+966501112233',
    firstName: 'Nora',
    lastName: 'Salem',
    anonymizedAt: null,
    applications: [
      {
        id: 'app-1',
        stage: 'Interview',
        rejectionReason: 'Other: Nora requested withdrawal',
        hiringCase: { id: 'hc-1', status: 'Pending Compliance' },
        interviews: [{ id: 'int-1' }],
        offers: [{ id: 'off-1', versions: [{ id: 'ov-1' }] }],
      },
    ],
    documents: [
      {
        id: 'doc-stored',
        storageKey: `${ORG_ID}/cand-1/cv.pdf`,
        storageProvider: 'local-private',
        deletedAt: null,
        deletedById: null,
        retentionExpiresAt: null,
        consentStatus: 'Active',
      },
      {
        id: 'doc-meta',
        storageKey: `metadata-only/${ORG_ID}/cand-1/id`,
        storageProvider: 'metadata-only',
        deletedAt: null,
        deletedById: null,
        retentionExpiresAt: null,
        consentStatus: 'Unknown',
      },
    ],
    ...overrides,
  };
}

describe('R2 Complete Candidate Anonymization', () => {
  it('validates optional confirmation fields on AnonymizeCandidateDto', async () => {
    const valid = plainToInstance(AnonymizeCandidateDto, {
      reason: 'GDPR erasure ticket #ER-2026-42',
      confirmed: true,
      confirmationPhrase: 'ANONYMIZE',
    });
    expect(await validate(valid)).toHaveLength(0);

    const badConfirm = plainToInstance(AnonymizeCandidateDto, {
      reason: 'GDPR erasure ticket #ER-2026-42',
      confirmed: 'yes',
    });
    expect(await validate(badConfirm)).not.toHaveLength(0);
  });

  it('rejects explicit confirmed=false, invalid confirmationPhrase, and PII embedded in reason', async () => {
    const prisma = {
      candidate: { findFirst: vi.fn().mockResolvedValue(candidateRecord()) },
      $transaction: vi.fn(),
    };
    const service = new CandidatesService(prisma as unknown as PrismaService);

    await expect(
      service.anonymizeCandidate(ORG_ID, 'cand-1', 'Legal erasure ticket #100', ADMIN_USER, { confirmed: false }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.anonymizeCandidate(ORG_ID, 'cand-1', 'Legal erasure ticket #100', ADMIN_USER, { confirmationPhrase: 'DELETE' }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.anonymizeCandidate(ORG_ID, 'cand-1', 'Erasure request for Nora Salem', ADMIN_USER),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.anonymizeCandidate(ORG_ID, 'cand-1', 'Delete email nora.salem@synthetic.test', ADMIN_USER),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.anonymizeCandidate(ORG_ID, 'cand-1', 'Remove phone +966501112233 please', ADMIN_USER),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('enforces statutory retention confirmation for Joined candidates with unexpired document retention', async () => {
    const future = new Date(Date.now() + 86_400_000 * 30);
    const joinedCandidate = candidateRecord({
      applications: [
        {
          id: 'app-1',
          stage: 'Joined',
          rejectionReason: null,
          hiringCase: { id: 'hc-1', status: 'Joined' },
          interviews: [],
          offers: [],
        },
      ],
      documents: [
        {
          id: 'doc-1',
          storageKey: 'metadata-only/x',
          storageProvider: 'metadata-only',
          deletedAt: null,
          deletedById: null,
          retentionExpiresAt: future,
          consentStatus: 'Active',
        },
      ],
    });
    const tx = createTxMock();
    const prisma = {
      candidate: { findFirst: vi.fn().mockResolvedValue(joinedCandidate) },
      $transaction: vi.fn(async (cb: (client: typeof tx) => Promise<void>) => cb(tx)),
    };
    const service = new CandidatesService(prisma as unknown as PrismaService);

    await expect(
      service.anonymizeCandidate(ORG_ID, 'cand-1', 'Legal erasure ticket #555', ADMIN_USER),
    ).rejects.toBeInstanceOf(ConflictException);

    const res = await service.anonymizeCandidate(ORG_ID, 'cand-1', 'Legal erasure ticket #555', ADMIN_USER, {
      confirmed: true,
      confirmationPhrase: 'ANONYMIZE',
    });
    expect(res.status).toBe('anonymized');
  });

  it('scrubs all 10 storage areas transactionally and marks stored documents Completed on successful removal', async () => {
    const tx = createTxMock();
    const prisma = {
      candidate: { findFirst: vi.fn().mockResolvedValue(candidateRecord()) },
      candidateDocument: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'doc-stored', pendingCleanupStorageKey: `${ORG_ID}/cand-1/cv.pdf` },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: vi.fn(async (cb: (client: typeof tx) => Promise<void>) => cb(tx)),
    };
    const storage = { remove: vi.fn().mockResolvedValue(undefined) };
    const service = new CandidatesService(prisma as unknown as PrismaService, storage as unknown as DocumentStorageService);

    const result = await service.anonymizeCandidate(ORG_ID, 'cand-1', 'Legal erasure ticket #9001', ADMIN_USER, {
      confirmed: true,
      confirmationPhrase: 'ANONYMIZE',
    });

    expect(result).toEqual({
      id: 'cand-1',
      status: 'anonymized',
      anonymizedAt: expect.any(String),
    });

    // Candidate PII + normalized keys
    expect(tx.candidate.update).toHaveBeenCalledWith({
      where: { id: 'cand-1' },
      data: expect.objectContaining({
        firstName: 'Anonymized',
        lastName: 'candidate',
        email: null,
        emailNormalized: null,
        phone: null,
        phoneNormalized: null,
        referrerName: null,
        nationality: null,
        status: 'Archived',
        consentStatus: 'Withdrawn',
      }),
    });

    // Stored document gets cleanupStatus: Pending + pendingCleanupStorageKey in tx, then Completed post-tx
    expect(tx.candidateDocument.update).toHaveBeenCalledWith({
      where: { id: 'doc-stored' },
      data: expect.objectContaining({
        fileName: 'anonymized-document',
        storageKey: 'anonymized',
        storageProvider: 'anonymized',
        extractionText: null,
        cleanupStatus: 'Pending',
        pendingCleanupStorageKey: `${ORG_ID}/cand-1/cv.pdf`,
      }),
    });
    expect(tx.candidateDocument.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          cleanupStatus: 'Completed',
          pendingCleanupStorageKey: null,
        }),
      }),
    );

    // Application, notes, screening logs/drafts, interviews, scorecards, ratings, offers, hiring cases, outreach, evidence, talent pool
    expect(tx.application.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['app-1'] }, organizationId: ORG_ID },
      data: { infoRequestNote: null, referrerName: null, atsBreakdown: Prisma.DbNull },
    });
    expect(tx.application.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['app-1'] }, organizationId: ORG_ID },
      data: { rejectionReason: 'Other: [Anonymized]' },
    });
    expect(tx.applicationStatusHistory.updateMany).toHaveBeenCalled();
    expect(tx.applicationNote.updateMany).toHaveBeenCalledWith({
      where: { applicationId: { in: ['app-1'] } },
      data: { content: '[Anonymized]' },
    });
    expect(tx.screeningLog.updateMany).toHaveBeenCalledWith({
      where: { applicationId: { in: ['app-1'] } },
      data: { notes: null, evidenceSource: null, nextStep: null },
    });
    expect(tx.screeningDraft.deleteMany).toHaveBeenCalledWith({
      where: { applicationId: { in: ['app-1'] } },
    });
    expect(tx.interview.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['int-1'] } },
      data: { title: 'Interview (anonymized candidate)', legacyInterviewerName: null },
    });
    expect(tx.interviewScorecard.updateMany).toHaveBeenCalledWith({
      where: { interviewId: { in: ['int-1'] } },
      data: expect.objectContaining({
        strengths: null,
        concerns: null,
        notes: '[Anonymized]',
        hrEvidence: null,
        hrComments: null,
        technicalNotes: null,
        developmentAreas: null,
        furtherValidationOther: null,
        revisionReason: null,
        decisionSummary: null,
      }),
    });
    expect(tx.interviewScorecardRating.updateMany).toHaveBeenCalledWith({
      where: { scorecard: { interviewId: { in: ['int-1'] } } },
      data: { comment: null },
    });
    expect(tx.offerVersion.updateMany).toHaveBeenCalled();
    expect(tx.offerVersionDecision.updateMany).toHaveBeenCalled();
    expect(tx.complianceRequirement.updateMany).toHaveBeenCalled();
    expect(tx.joiningPostponement.updateMany).toHaveBeenCalled();
    expect(tx.candidateSkillEvidence.updateMany).toHaveBeenCalled();
    expect(tx.candidateOutreach.updateMany).toHaveBeenCalled();
    expect(tx.talentPoolCandidate.updateMany).toHaveBeenCalledWith({
      where: { candidateId: 'cand-1', talentPool: { organizationId: ORG_ID }, removedAt: null },
      data: { removedAt: expect.any(Date), consentStatus: 'Withdrawn', consentExpiry: null, source: null },
    });
    expect(tx.talentPoolCandidate.updateMany).toHaveBeenCalledWith({
      where: { candidateId: 'cand-1', talentPool: { organizationId: ORG_ID }, removedAt: { not: null } },
      data: { consentStatus: 'Withdrawn', consentExpiry: null, source: null },
    });

    // Tasks & Notifications include Interview/Offer/HiringCase entity types too
    expect(tx.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { entityType: 'Candidate', entityId: { in: ['cand-1'] } },
            { entityType: 'Application', entityId: { in: ['app-1'] } },
            { entityType: 'Interview', entityId: { in: ['int-1'] } },
            { entityType: 'Offer', entityId: { in: ['off-1'] } },
            { entityType: 'HiringCase', entityId: { in: ['hc-1'] } },
          ]),
        }),
      }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'CANDIDATE_ANONYMIZE',
        reason: 'Legal erasure ticket #9001',
      }),
    });

    // Post-tx storage removal marks document Completed with optimistic guard
    expect(storage.remove).toHaveBeenCalledWith(`${ORG_ID}/cand-1/cv.pdf`);
    expect(prisma.candidateDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-stored', cleanupStatus: { in: ['Pending', 'Failed'] } },
      data: {
        cleanupStatus: 'Completed',
        pendingCleanupStorageKey: null,
        cleanupLastError: null,
        cleanedUpAt: expect.any(Date),
        cleanupAttempts: { increment: 1 },
      },
    });
  });

  it('marks document cleanupStatus=Failed on IO error and retries cleanly on idempotent call', async () => {
    const tx = createTxMock();
    const at = new Date('2026-12-20T10:00:00.000Z');
    const prisma = {
      candidate: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(candidateRecord())
          .mockResolvedValueOnce({ id: 'cand-1', anonymizedAt: at }),
      },
      candidateDocument: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'doc-stored', pendingCleanupStorageKey: `${ORG_ID}/cand-1/cv.pdf` },
        ]),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: vi.fn(async (cb: (client: typeof tx) => Promise<void>) => cb(tx)),
    };
    const storage = {
      remove: vi
        .fn()
        .mockRejectedValueOnce(new Error('EACCES: disk locked'))
        .mockResolvedValueOnce(undefined),
    };
    const service = new CandidatesService(prisma as unknown as PrismaService, storage as unknown as DocumentStorageService);

    const first = await service.anonymizeCandidate(ORG_ID, 'cand-1', 'Legal erasure ticket #9002', ADMIN_USER);
    expect(first.status).toBe('anonymized');
    expect(prisma.candidateDocument.updateMany).toHaveBeenCalledWith({
      where: { id: 'doc-stored', cleanupStatus: { in: ['Pending', 'Failed'] } },
      data: {
        cleanupStatus: 'Failed',
        cleanupLastError: 'EACCES: disk locked',
        cleanupAttempts: { increment: 1 },
      },
    });

    const second = await service.anonymizeCandidate(ORG_ID, 'cand-1', 'Legal erasure ticket #9002', ADMIN_USER);
    expect(second).toEqual({ id: 'cand-1', status: 'already_anonymized', anonymizedAt: at.toISOString() });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.candidateDocument.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'doc-stored', cleanupStatus: { in: ['Pending', 'Failed'] } },
      data: {
        cleanupStatus: 'Completed',
        pendingCleanupStorageKey: null,
        cleanupLastError: null,
        cleanedUpAt: expect.any(Date),
        cleanupAttempts: { increment: 1 },
      },
    });
  });

  it('DocumentStorageService.remove is idempotent for ENOENT and throws on unsupported provider', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'rf-doc-storage-'));
    const prevPath = process.env.RECRUITFLOW_DOCUMENT_STORAGE_PATH;
    const prevProvider = process.env.RECRUITFLOW_DOCUMENT_STORAGE_PROVIDER;
    process.env.RECRUITFLOW_DOCUMENT_STORAGE_PATH = root;
    process.env.RECRUITFLOW_DOCUMENT_STORAGE_PROVIDER = 'local-private';
    try {
      const storage = new DocumentStorageService();
      const filePath = path.join(root, 'sample.pdf');
      writeFileSync(filePath, 'pdf');

      await expect(storage.remove('sample.pdf')).resolves.toBeUndefined();
      // ENOENT succeeds idempotently
      await expect(storage.remove('sample.pdf')).resolves.toBeUndefined();

      process.env.RECRUITFLOW_DOCUMENT_STORAGE_PROVIDER = 's3-unconfigured';
      const unconfigured = new DocumentStorageService();
      await expect(unconfigured.remove('sample.pdf')).rejects.toBeInstanceOf(ServiceUnavailableException);
    } finally {
      if (prevPath === undefined) delete process.env.RECRUITFLOW_DOCUMENT_STORAGE_PATH;
      else process.env.RECRUITFLOW_DOCUMENT_STORAGE_PATH = prevPath;
      if (prevProvider === undefined) delete process.env.RECRUITFLOW_DOCUMENT_STORAGE_PROVIDER;
      else process.env.RECRUITFLOW_DOCUMENT_STORAGE_PROVIDER = prevProvider;
      rmSync(root, { recursive: true, force: true });
    }
  });
});
