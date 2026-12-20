import { mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  sweepStaleApplicants,
  sweepConsentExpiry,
  retryPendingDocumentCleanups,
  removeStoredDocumentFile,
  MAX_DOCUMENT_CLEANUP_ATTEMPTS,
} from '../sweepers';
import type { PrismaClient } from '@recruitflow/database';

type MockFn = ReturnType<typeof vi.fn>;

interface MockSweeperPrisma {
  application: { findMany: MockFn };
  applicationNote: { findFirst: MockFn; create: MockFn };
  candidateDocument: { findMany: MockFn; update: MockFn; updateMany: MockFn };
}

describe('Worker Sweepers', () => {
  let mockPrisma: MockSweeperPrisma;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma = {
      application: {
        findMany: vi.fn(),
      },
      applicationNote: {
        findFirst: vi.fn(),
        create: vi.fn(),
      },
      candidateDocument: {
        findMany: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
    };
  });

  describe('sweepStaleApplicants', () => {
    it('creates [Automation] note for applications that have been stale >7 days', async () => {
      const staleApp = {
        id: 'app-1',
        organizationId: 'org-1',
        stage: 'Screening',
        updatedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000), // 10 days ago
        candidate: { firstName: 'Khalid', lastName: 'Al-Harbi' },
        vacancy: { position: { title: 'Registered Nurse' } },
      };

      mockPrisma.application.findMany.mockResolvedValue([staleApp]);
      mockPrisma.applicationNote.findFirst.mockResolvedValue(null); // No recent nudge
      mockPrisma.applicationNote.create.mockResolvedValue({ id: 'note-1' });

      const nudges = await sweepStaleApplicants(mockPrisma as PrismaClient);

      expect(nudges).toBe(1);
      expect(mockPrisma.applicationNote.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          organizationId: 'org-1',
          applicationId: 'app-1',
          authorId: null,
          content: expect.stringContaining('[Automation] Stale applicant alert: "Khalid Al-Harbi"'),
        }),
      });
    });

    it('skips applications that already had a nudge within 24 hours (idempotent)', async () => {
      const staleApp = {
        id: 'app-2',
        organizationId: 'org-1',
        stage: 'Interview',
        updatedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
        candidate: { firstName: 'Fatima', lastName: 'Zahra' },
        vacancy: { position: { title: 'Radiologist' } },
      };

      mockPrisma.application.findMany.mockResolvedValue([staleApp]);
      // Recent nudge found
      mockPrisma.applicationNote.findFirst.mockResolvedValue({ id: 'existing-note' });

      const nudges = await sweepStaleApplicants(mockPrisma as PrismaClient);

      expect(nudges).toBe(0);
      expect(mockPrisma.applicationNote.create).not.toHaveBeenCalled();
    });

    it('returns 0 when no stale applications exist', async () => {
      mockPrisma.application.findMany.mockResolvedValue([]);
      const nudges = await sweepStaleApplicants(mockPrisma as PrismaClient);
      expect(nudges).toBe(0);
      expect(mockPrisma.applicationNote.create).not.toHaveBeenCalled();
    });
  });

  describe('sweepConsentExpiry', () => {
    it('marks expired candidate documents as Expired', async () => {
      mockPrisma.candidateDocument.updateMany.mockResolvedValue({ count: 3 });

      const expiries = await sweepConsentExpiry(mockPrisma as PrismaClient);

      expect(expiries).toBe(3);
      expect(mockPrisma.candidateDocument.updateMany).toHaveBeenCalledWith({
        where: {
          retentionExpiresAt: expect.objectContaining({ lte: expect.any(Date) }),
          consentStatus: { not: 'Expired' },
          deletedAt: null,
        },
        data: { consentStatus: 'Expired' },
      });
    });
  });

  describe('retryPendingDocumentCleanups', () => {
    it('transitions Pending document cleanup to Completed and clears pendingCleanupStorageKey', async () => {
      mockPrisma.candidateDocument.findMany.mockResolvedValue([
        { id: 'doc-1', pendingCleanupStorageKey: 'org-1/cand-1/cv.pdf' },
      ]);
      mockPrisma.candidateDocument.updateMany.mockResolvedValue({ count: 1 });
      const removeFile = vi.fn().mockResolvedValue(undefined);

      const count = await retryPendingDocumentCleanups(mockPrisma as unknown as PrismaClient, removeFile);

      expect(count).toBe(1);
      expect(mockPrisma.candidateDocument.findMany).toHaveBeenCalledWith({
        where: {
          cleanupStatus: { in: ['Pending', 'Failed'] },
          cleanupAttempts: { lt: MAX_DOCUMENT_CLEANUP_ATTEMPTS },
          pendingCleanupStorageKey: { not: null },
        },
        select: { id: true, pendingCleanupStorageKey: true },
        orderBy: { updatedAt: 'asc' },
        take: 50,
      });
      expect(removeFile).toHaveBeenCalledWith('org-1/cand-1/cv.pdf');
      expect(mockPrisma.candidateDocument.updateMany).toHaveBeenCalledWith({
        where: { id: 'doc-1', cleanupStatus: { in: ['Pending', 'Failed'] } },
        data: {
          cleanupStatus: 'Completed',
          pendingCleanupStorageKey: null,
          cleanupLastError: null,
          cleanedUpAt: expect.any(Date),
          cleanupAttempts: { increment: 1 },
        },
      });
    });

    it('records Failed status and error on IO failure, then succeeds on subsequent retry', async () => {
      mockPrisma.candidateDocument.findMany.mockResolvedValue([
        { id: 'doc-2', pendingCleanupStorageKey: 'org-1/cand-2/cv.pdf' },
      ]);
      mockPrisma.candidateDocument.updateMany.mockResolvedValue({ count: 1 });
      const removeFile = vi
        .fn()
        .mockRejectedValueOnce(new Error('EACCES: permission denied'))
        .mockResolvedValueOnce(undefined);

      const first = await retryPendingDocumentCleanups(mockPrisma as unknown as PrismaClient, removeFile);
      expect(first).toBe(0);
      expect(mockPrisma.candidateDocument.updateMany).toHaveBeenCalledWith({
        where: { id: 'doc-2', cleanupStatus: { in: ['Pending', 'Failed'] } },
        data: {
          cleanupStatus: 'Failed',
          cleanupLastError: 'EACCES: permission denied',
          cleanupAttempts: { increment: 1 },
        },
      });

      const second = await retryPendingDocumentCleanups(mockPrisma as unknown as PrismaClient, removeFile);
      expect(second).toBe(1);
      expect(mockPrisma.candidateDocument.updateMany).toHaveBeenLastCalledWith({
        where: { id: 'doc-2', cleanupStatus: { in: ['Pending', 'Failed'] } },
        data: {
          cleanupStatus: 'Completed',
          pendingCleanupStorageKey: null,
          cleanupLastError: null,
          cleanedUpAt: expect.any(Date),
          cleanupAttempts: { increment: 1 },
        },
      });
    });

    it('does not count or double-increment when a concurrent run already marked the document Completed', async () => {
      mockPrisma.candidateDocument.findMany.mockResolvedValue([
        { id: 'doc-3', pendingCleanupStorageKey: 'org-1/cand-3/cv.pdf' },
      ]);
      mockPrisma.candidateDocument.updateMany.mockResolvedValue({ count: 0 });
      const removeFile = vi.fn().mockResolvedValue(undefined);

      const count = await retryPendingDocumentCleanups(mockPrisma as unknown as PrismaClient, removeFile);
      expect(count).toBe(0);
      expect(mockPrisma.candidateDocument.updateMany).toHaveBeenCalledWith({
        where: { id: 'doc-3', cleanupStatus: { in: ['Pending', 'Failed'] } },
        data: expect.objectContaining({ cleanupStatus: 'Completed' }),
      });
    });

    it('removeStoredDocumentFile deletes existing files, treats ENOENT as idempotent, and rejects bad paths', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'rf-worker-doc-'));
      const prevPath = process.env.RECRUITFLOW_DOCUMENT_STORAGE_PATH;
      const prevProvider = process.env.RECRUITFLOW_DOCUMENT_STORAGE_PROVIDER;
      process.env.RECRUITFLOW_DOCUMENT_STORAGE_PATH = root;
      process.env.RECRUITFLOW_DOCUMENT_STORAGE_PROVIDER = 'local-private';
      try {
        const filePath = path.join(root, 'sample.pdf');
        writeFileSync(filePath, 'pdf');
        expect(existsSync(filePath)).toBe(true);

        await removeStoredDocumentFile('sample.pdf');
        expect(existsSync(filePath)).toBe(false);

        // ENOENT is idempotent
        await expect(removeStoredDocumentFile('sample.pdf')).resolves.toBeUndefined();
        // Path traversal throws
        await expect(removeStoredDocumentFile('../outside.pdf')).rejects.toThrow();
      } finally {
        if (prevPath === undefined) delete process.env.RECRUITFLOW_DOCUMENT_STORAGE_PATH;
        else process.env.RECRUITFLOW_DOCUMENT_STORAGE_PATH = prevPath;
        if (prevProvider === undefined) delete process.env.RECRUITFLOW_DOCUMENT_STORAGE_PROVIDER;
        else process.env.RECRUITFLOW_DOCUMENT_STORAGE_PROVIDER = prevProvider;
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
});
