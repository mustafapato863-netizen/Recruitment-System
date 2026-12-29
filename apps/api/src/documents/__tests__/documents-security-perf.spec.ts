import { describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { DocumentsService } from '../documents.service';
import type { PrismaService } from '../../database/prisma.service';
import type { AuditService } from '../../audit/audit.service';
import type { DocumentScannerService } from '../document-scanner.service';
import type { DocumentStorageService } from '../document-storage.service';

describe('DocumentsService CV Bank projection & bounded storage checks', () => {
  it('listCvBank omits extractionText from Prisma select and returned rows', async () => {
    const now = new Date('2026-12-29T00:00:00.000Z');
    const findMany = vi.fn().mockResolvedValue([
      {
        id: 'doc-1',
        organizationId: 'org-1',
        candidateId: 'cand-1',
        documentType: 'CV',
        fileName: 'sample.pdf',
        fileSize: 1234,
        mimeType: 'application/pdf',
        storageKey: 'org-1/cand-1/sample.pdf',
        storageProvider: 'local-private',
        sha256: 'abc',
        scanStatus: 'Clean',
        scanProvider: 'signature',
        scanMessage: 'Clean',
        scannedAt: now,
        parserStatus: 'NotStarted',
        parserVersion: null,
        retentionExpiresAt: null,
        consentStatus: 'Unknown',
        deletedAt: null,
        uploadedById: 'user-1',
        createdAt: now,
        updatedAt: now,
        uploadedBy: { displayName: 'Recruiter' },
        candidate: { firstName: 'Jane', lastName: 'Doe' },
      },
    ]);
    const prisma = {
      candidateDocument: {
        count: vi.fn().mockResolvedValue(1),
        findMany,
      },
    };
    const service = new DocumentsService(
      prisma as unknown as PrismaService,
      { log: vi.fn() } as unknown as AuditService,
      {} as unknown as DocumentScannerService,
      { exists: vi.fn().mockResolvedValue(true), getProvider: () => 'local-private' } as unknown as DocumentStorageService,
    );

    const res = await service.listCvBank('org-1', '', 1, 25);
    expect(res.data).toHaveLength(1);
    expect(res.data[0]?.extractionText).toBeNull();
    const call = findMany.mock.calls[0]?.[0] as { select?: Record<string, unknown> };
    expect(call.select).toBeDefined();
    expect(call.select?.extractionText).toBeUndefined();
  });

  it('exportCvManifest omits extractionText and bounds concurrent storage.exists checks', async () => {
    const now = new Date('2026-12-29T00:00:00.000Z');
    const records = Array.from({ length: 40 }, (_, i) => ({
      id: `doc-${i}`,
      organizationId: 'org-1',
      candidateId: `cand-${i}`,
      documentType: 'CV',
      fileName: `cv-${i}.pdf`,
      fileSize: 1000,
      mimeType: 'application/pdf',
      storageKey: `org-1/cand-${i}/cv-${i}.pdf`,
      storageProvider: 'local-private',
      sha256: 'abc',
      scanStatus: 'Clean',
      scanProvider: 'signature',
      scanMessage: 'Clean',
      scannedAt: now,
      parserStatus: 'NotStarted',
      parserVersion: null,
      retentionExpiresAt: null,
      consentStatus: 'Unknown',
      deletedAt: null,
      uploadedById: 'user-1',
      createdAt: now,
      updatedAt: now,
      uploadedBy: { displayName: 'Recruiter' },
      candidate: { firstName: 'Candidate', lastName: `${i}` },
    }));
    const findMany = vi.fn().mockResolvedValue(records);
    let inFlight = 0;
    let peakInFlight = 0;
    const exists = vi.fn(async () => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return true;
    });
    const prisma = {
      candidateDocument: {
        findMany,
        count: vi.fn().mockResolvedValue(0),
      },
    };
    const service = new DocumentsService(
      prisma as unknown as PrismaService,
      { log: vi.fn() } as unknown as AuditService,
      {} as unknown as DocumentScannerService,
      { exists, getProvider: () => 'local-private' } as unknown as DocumentStorageService,
    );

    const buffer = await service.exportCvManifest('org-1');
    expect(Buffer.isBuffer(buffer)).toBe(true);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(16);
    const call = findMany.mock.calls[0]?.[0] as { select?: Record<string, unknown> };
    expect(call.select?.extractionText).toBeUndefined();
  });

  it('exportCvManifest neutralizes spreadsheet formula prefixes in untrusted text cells', async () => {
    const now = new Date('2026-12-29T00:00:00.000Z');
    const prisma = {
      candidateDocument: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'doc-evil',
            organizationId: 'org-1',
            candidateId: 'cand-evil',
            documentType: 'CV',
            fileName: '+1+1.pdf',
            fileSize: 500,
            mimeType: 'application/pdf',
            storageKey: 'metadata-only/org-1/cand-evil/1',
            storageProvider: 'metadata-only',
            sha256: null,
            scanStatus: 'Clean',
            scanProvider: 'signature',
            scanMessage: '@SUM(1+1)',
            scannedAt: now,
            parserStatus: 'NotStarted',
            parserVersion: null,
            retentionExpiresAt: null,
            consentStatus: 'Unknown',
            deletedAt: null,
            uploadedById: 'user-1',
            createdAt: now,
            updatedAt: now,
            uploadedBy: { displayName: 'Recruiter' },
            candidate: { firstName: '=HYPERLINK("https://example.invalid")', lastName: 'User' },
          },
        ]),
        count: vi.fn().mockResolvedValue(0),
      },
    };
    const service = new DocumentsService(
      prisma as unknown as PrismaService,
      { log: vi.fn() } as unknown as AuditService,
      {} as unknown as DocumentScannerService,
      { exists: vi.fn().mockResolvedValue(false), getProvider: () => 'local-private' } as unknown as DocumentStorageService,
    );

    const buffer = await service.exportCvManifest('org-1');
    const wb = XLSX.read(buffer, { type: 'buffer' });
    const rows = XLSX.utils.sheet_to_json<Record<string, string>>(wb.Sheets['CV Bank Manifest']!);
    expect(rows[0]?.candidate).toBe(`'=HYPERLINK("https://example.invalid") User`);
    expect(rows[0]?.fileName).toBe(`'+1+1.pdf`);
    expect(rows[0]?.scanMessage).toBe(`'@SUM(1+1)`);
  });
});
