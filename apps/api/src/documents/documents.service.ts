import {
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import * as path from 'node:path';
import * as XLSX from 'xlsx';
import type { Prisma } from '@recruitflow/database';
import type { CandidateDocument, CvBankBackupStatus } from '@recruitflow/contracts';
import { MatchingService } from '../matching/matching.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { DocumentScannerService } from './document-scanner.service';
import { DocumentStorageService } from './document-storage.service';
import { eligibleCvDocumentWhere, isCvDocumentType } from './cv-eligibility';
import { fileInvalid, fileTooLarge } from '../common/errors/api-error';
import { sanitizeSpreadsheetText } from '../common/http/spreadsheet-safety';
import { AccessControlService } from '../access-control/access-control.service';
import type { AuthUser } from '@recruitflow/contracts';
import type { ArchiveCandidateDocumentDto, UpdateDocumentRetentionDto, UploadCandidateDocumentDto, UploadCandidateFileDto } from './documents.dto';

type UploadedCandidateFile = { buffer: Buffer; originalname: string; mimetype: string; size: number };

/** Document types treated as the candidate's CV. A new upload of one of these replaces the previous version. */
const CV_DOCUMENT_TYPES = ['CV', 'Resume'];

const STORAGE_STAT_CONCURRENCY = 16;

async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runWorker = async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await worker(items[idx]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => runWorker()));
  return results;
}

const CV_BANK_LIST_SELECT = {
  id: true,
  organizationId: true,
  candidateId: true,
  documentType: true,
  fileName: true,
  fileSize: true,
  mimeType: true,
  storageKey: true,
  storageProvider: true,
  sha256: true,
  scanStatus: true,
  scanProvider: true,
  scanMessage: true,
  scannedAt: true,
  parserStatus: true,
  parserVersion: true,
  retentionExpiresAt: true,
  consentStatus: true,
  deletedAt: true,
  uploadedById: true,
  createdAt: true,
  updatedAt: true,
  uploadedBy: { select: { displayName: true } },
  candidate: { select: { firstName: true, lastName: true } },
} satisfies Prisma.CandidateDocumentSelect;

type CvBankListRow = Prisma.CandidateDocumentGetPayload<{ select: typeof CV_BANK_LIST_SELECT }>;

@Injectable()
export class DocumentsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(DocumentScannerService) private readonly scanner: DocumentScannerService,
    @Inject(DocumentStorageService) private readonly storage: DocumentStorageService,
    @Optional() @Inject(AccessControlService) private readonly accessControl?: AccessControlService,
    @Optional() @Inject(MatchingService) private readonly matching?: MatchingService,
  ) {}

  private async candidateWhere(organizationId: string, candidateId: string, user?: AuthUser, read = false): Promise<Prisma.CandidateWhereInput> {
    if (user && this.accessControl) {
      const visibility = read ? await this.accessControl.getCandidateReadVisibilityWhere(user) : await this.accessControl.getCandidateVisibilityWhere(user);
      return { id: candidateId, ...visibility };
    }
    return { id: candidateId, organizationId };
  }

  private async documentWhere(organizationId: string, documentId: string, user?: AuthUser, read = false): Promise<Prisma.CandidateDocumentWhereInput> {
    if (user && this.accessControl) {
      const candidate = read ? await this.accessControl.getCandidateReadVisibilityWhere(user) : await this.accessControl.getCandidateVisibilityWhere(user);
      return { id: documentId, organizationId, candidate };
    }
    return { id: documentId, organizationId };
  }

  async listCandidateDocuments(
    organizationId: string,
    candidateId: string,
    user?: AuthUser,
  ): Promise<CandidateDocument[]> {
    const candidate = await this.prisma.candidate.findFirst({
      where: await this.candidateWhere(organizationId, candidateId, user, true),
    });

    if (!candidate || candidate.organizationId !== organizationId) {
      throw new NotFoundException(`Candidate ${candidateId} was not found.`);
    }

    const items = await this.prisma.candidateDocument.findMany({
      where: { organizationId, candidateId, deletedAt: null },
      include: { uploadedBy: true, candidate: true },
      orderBy: { createdAt: 'desc' },
    });

    return items.map((doc) => this.toCandidateDocument(doc));
  }

  async getDocument(
    organizationId: string,
    id: string,
    user?: AuthUser,
  ): Promise<CandidateDocument> {
    const doc = await this.prisma.candidateDocument.findFirst({
      where: { ...(await this.documentWhere(organizationId, id, user)), deletedAt: null },
      include: { uploadedBy: true, candidate: true },
    });

    if (!doc) {
      throw new NotFoundException(`Document ${id} was not found.`);
    }

    return this.toCandidateDocument(doc);
  }

  async createDocument(
    organizationId: string,
    uploadedById: string,
    dto: UploadCandidateDocumentDto,
    user?: AuthUser,
  ): Promise<CandidateDocument> {
    const candidate = await this.prisma.candidate.findFirst({
      where: await this.candidateWhere(organizationId, dto.candidateId, user),
    });

    if (!candidate) {
      throw new NotFoundException(`Candidate ${dto.candidateId} was not found.`);
    }

    if (/[\\/]/.test(dto.fileName) || dto.storageKey) {
      throw fileInvalid('File name must be safe and storage references are server-managed.');
    }

    const allowedMimeTypes = new Set([
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'image/jpeg',
      'image/png',
    ]);
    if (!allowedMimeTypes.has(dto.mimeType)) {
      throw fileInvalid('Unsupported document type.');
    }

    const created = await this.prisma.candidateDocument.create({
      data: {
        organizationId,
        candidateId: dto.candidateId,
        documentType: dto.documentType,
        fileName: dto.fileName.trim(),
        fileSize: dto.fileSize,
        mimeType: dto.mimeType,
        // V1 records metadata only. Keep an internal non-downloadable reference
        // until reviewed object storage, scanning, and signed downloads exist.
        storageKey: `metadata-only/${organizationId}/${candidate.id}/${randomUUID()}`,
        storageProvider: 'metadata-only',
        sha256: null,
        extractionText: dto.extractionText ?? null,
        scanStatus: 'MetadataOnly',
        scanProvider: null,
        scanMessage: 'No binary file was supplied; this record is metadata only.',
        scannedAt: null,
        parserStatus: 'NotStarted',
        consentStatus: 'Unknown',
        uploadedById,
      },
      include: { uploadedBy: true, candidate: true },
    });

    if (created.extractionText) void this.matching?.deriveEvidenceInBackground(organizationId, { candidateId: dto.candidateId }, uploadedById, 'CV text stored');
    return this.toCandidateDocument(created);
  }

  async listCvBank(organizationId: string, search = '', page = 1, pageSize = 25, user?: AuthUser) {
    const safePage = Math.max(1, page);
    const safePageSize = Math.min(100, Math.max(1, pageSize));
    const term = search.trim();
    const where: Prisma.CandidateDocumentWhereInput = {
      organizationId,
      documentType: { in: ['CV', 'Resume'] },
      deletedAt: null,
      ...(user && this.accessControl ? { candidate: await this.accessControl.getCandidateVisibilityWhere(user) } : {}),
      ...(term ? {
        OR: [
          { fileName: { contains: term, mode: 'insensitive' } },
          { candidate: { firstName: { contains: term, mode: 'insensitive' } } },
          { candidate: { lastName: { contains: term, mode: 'insensitive' } } },
          { candidate: { email: { contains: term, mode: 'insensitive' } } },
        ],
      } : {}),
    };
    const [total, records] = await Promise.all([
      this.prisma.candidateDocument.count({ where }),
      this.prisma.candidateDocument.findMany({
        where,
        select: CV_BANK_LIST_SELECT,
        orderBy: { createdAt: 'desc' },
        skip: (safePage - 1) * safePageSize,
        take: safePageSize,
      }),
    ]);
    return { data: records.map((record) => this.toCvBankDocument(record)), total, page: safePage, pageSize: safePageSize };
  }

  async uploadFile(organizationId: string, uploadedById: string, dto: UploadCandidateFileDto, file: UploadedCandidateFile, user?: AuthUser): Promise<CandidateDocument> {
    const candidate = await this.prisma.candidate.findFirst({ where: await this.candidateWhere(organizationId, dto.candidateId, user) });
    if (!candidate) throw new NotFoundException(`Candidate ${dto.candidateId} was not found.`);
    if (!file?.buffer?.length) throw fileInvalid('Attach a CV file.');
    if (file.size > 10 * 1024 * 1024) throw fileTooLarge('CV files must be 10 MB or smaller.');
    const allowedMimeTypes = new Set([
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]);
    const safeName = path.basename(file.originalname).replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 200) || 'candidate-cv';
    const ext = safeName.toLowerCase().split('.').pop() ?? '';
    const extMimeMap: Record<string, string> = {
      pdf: 'application/pdf',
      doc: 'application/msword',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
    const rawMime = (file.mimetype || '').trim().toLowerCase();
    const resolvedMime = allowedMimeTypes.has(rawMime)
      ? rawMime
      : (!rawMime || rawMime === 'application/octet-stream' || rawMime === 'application/x-pdf' || rawMime === 'application/vnd.ms-word')
        ? (extMimeMap[ext] ?? rawMime)
        : rawMime;
    if (!allowedMimeTypes.has(resolvedMime)) throw fileInvalid('CV files must be PDF, DOC, or DOCX.');

    const scan = this.scanner.scan(file.buffer, safeName, resolvedMime);
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    const documentType = dto.documentType.trim() || 'CV';
    const isCvUpload = isCvDocumentType(documentType);
    // A replacement never overwrites: the previous CV row stays in the file history and
    // this audit row names both versions.
    const previousCv = isCvUpload
      ? await this.prisma.candidateDocument.findFirst({
          where: {
            organizationId,
            candidateId: candidate.id,
            ...eligibleCvDocumentWhere(),
            storageProvider: { not: 'metadata-only' },
            NOT: { storageKey: { startsWith: 'metadata-only/' } },
          },
          orderBy: { createdAt: 'desc' },
          select: { id: true, fileName: true, createdAt: true },
        })
      : null;
    const cvVersion = isCvUpload
      ? await this.prisma.candidateDocument.count({
          where: { organizationId, candidateId: candidate.id, documentType: { in: CV_DOCUMENT_TYPES } },
        })
      : 0;
    let stored: { storageKey: string; provider: string } | undefined;
    if (scan.status === 'Clean') {
      stored = await this.storage.put(organizationId, candidate.id, safeName, file.buffer);
    }
    try {
      const created = await this.prisma.candidateDocument.create({
        data: {
          organizationId,
          candidateId: candidate.id,
          documentType,
          fileName: safeName,
          fileSize: file.size,
          mimeType: resolvedMime,
          storageKey: stored?.storageKey ?? `metadata-only/${organizationId}/${candidate.id}/${randomUUID()}`,
          storageProvider: stored?.provider ?? 'metadata-only',
          sha256,
          extractionText: dto.extractionText?.trim() || null,
          scanStatus: scan.status,
          scanProvider: scan.provider,
          scanMessage: scan.message,
          scannedAt: new Date(),
          parserStatus: 'NotStarted',
          consentStatus: 'Unknown',
          uploadedById,
        },
        include: { uploadedBy: true, candidate: true },
      });
      // B6: CV text stored (where parsing completes on this base) -> derive evidence after commit.
      if (created.extractionText) void this.matching?.deriveEvidenceInBackground(organizationId, { candidateId: candidate.id }, uploadedById, 'CV text stored');
      void this.auditService.log({
        action: 'CV_SCAN_RESULT',
        actorUserId: uploadedById,
        organizationId,
        entityType: 'CandidateDocument',
        entityId: created.id,
        result: scan.status === 'Clean' ? 'SUCCESS' : 'REJECTED',
        reason: scan.message,
      }).catch(() => undefined);
      if (previousCv && scan.status === 'Clean') {
        void this.auditService.log({
          action: 'CV_REPLACE',
          actorUserId: uploadedById,
          organizationId,
          entityType: 'CandidateDocument',
          entityId: created.id,
          result: 'SUCCESS',
          reason: `CV replaced for candidate ${candidate.candidateCode}: version ${cvVersion} to ${cvVersion + 1}`,
          beforeData: {
            documentId: previousCv.id,
            fileName: previousCv.fileName,
            uploadedAt: previousCv.createdAt.toISOString(),
            version: cvVersion,
          },
          afterData: {
            documentId: created.id,
            fileName: created.fileName,
            sha256,
            version: cvVersion + 1,
          },
        }).catch(() => undefined);
      }
      return this.toCandidateDocument(created);
    } catch (error) {
      if (stored) await this.storage.remove(stored.storageKey);
      throw error;
    }
  }

  async getFile(organizationId: string, id: string, user?: AuthUser) {
    const document = await this.prisma.candidateDocument.findFirst({ where: { ...(await this.documentWhere(organizationId, id, user, true)), deletedAt: null } });
    if (!document || document.storageProvider === 'metadata-only' || document.storageKey.startsWith('metadata-only/')) {
      throw new NotFoundException('This document has no stored file.');
    }
    if (document.scanStatus !== 'Clean') {
      throw new NotFoundException('This document is not available until its security scan is clean.');
    }
    if (document.consentStatus === 'Withdrawn' || document.consentStatus === 'Expired') {
      throw new NotFoundException('This document is not available because consent is not active.');
    }
    if (document.retentionExpiresAt && document.retentionExpiresAt <= new Date()) {
      throw new NotFoundException('This document is not available because its retention period has expired.');
    }
    const absolutePath = this.storage.absolutePath(document.storageKey);
    await stat(absolutePath).catch(() => { throw new NotFoundException('Document file was not found.'); });
    if (user) {
      void this.auditService.log({
        action: 'DOCUMENT_DOWNLOAD',
        actorUserId: user.userId,
        organizationId,
        entityType: 'CandidateDocument',
        entityId: document.id,
        result: 'SUCCESS',
      }).catch(() => undefined);
    }
    return { path: absolutePath, fileName: document.fileName, mimeType: document.mimeType };
  }

  async exportCvManifest(organizationId: string, user?: AuthUser): Promise<Buffer> {
    const candidateVisibility = user && this.accessControl ? await this.accessControl.getCandidateVisibilityWhere(user) : undefined;
    const records = await this.prisma.candidateDocument.findMany({
      where: { organizationId, documentType: { in: ['CV', 'Resume'] }, deletedAt: null, ...(candidateVisibility ? { candidate: candidateVisibility } : {}) },
      select: CV_BANK_LIST_SELECT,
      orderBy: { createdAt: 'desc' },
      take: 50_000,
    });
    const missingFlags = await mapWithConcurrency(records, STORAGE_STAT_CONCURRENCY, async (record) => {
      const hasFile = !record.storageKey.startsWith('metadata-only/');
      return hasFile ? !(await this.storage.exists(record.storageKey)) : false;
    });
    const workbook = XLSX.utils.book_new();
    const manifestRows: Array<Record<string, string | number>> = records.map((record, index) => {
      const document = this.toCvBankDocument(record);
      return {
        candidate: sanitizeSpreadsheetText(document.candidateName ?? document.candidateId),
        candidateId: document.candidateId,
        fileName: sanitizeSpreadsheetText(document.fileName),
        documentType: sanitizeSpreadsheetText(document.documentType),
        fileSize: document.fileSize,
        sha256: document.sha256 ?? '',
        storageProvider: sanitizeSpreadsheetText(document.storageProvider ?? ''),
        scanStatus: sanitizeSpreadsheetText(document.scanStatus),
        scanProvider: sanitizeSpreadsheetText(document.scanProvider ?? ''),
        scanMessage: sanitizeSpreadsheetText(document.scanMessage ?? ''),
        parserStatus: sanitizeSpreadsheetText(document.parserStatus ?? ''),
        consentStatus: sanitizeSpreadsheetText(document.consentStatus ?? ''),
        retentionExpiresAt: document.retentionExpiresAt ?? '',
        hasStoredFile: document.hasFile ? 'Yes' : 'No',
        missingFile: missingFlags[index] ? 'Yes' : 'No',
        uploadedAt: document.createdAt,
      };
    });
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(manifestRows), 'CV Bank Manifest');
    const backup = await this.getBackupStatus(organizationId, user);
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([backup]), 'Backup Readiness');
    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  }

  async getBackupStatus(organizationId: string, user?: AuthUser): Promise<CvBankBackupStatus> {
    const candidateVisibility = user && this.accessControl ? await this.accessControl.getCandidateVisibilityWhere(user) : undefined;
    const [activeRecords, archivedRecords] = await Promise.all([
      this.prisma.candidateDocument.findMany({
        where: { organizationId, documentType: { in: ['CV', 'Resume'] }, deletedAt: null, ...(candidateVisibility ? { candidate: candidateVisibility } : {}) },
        select: { storageKey: true, storageProvider: true, scanStatus: true },
      }),
      this.prisma.candidateDocument.count({
        where: { organizationId, documentType: { in: ['CV', 'Resume'] }, deletedAt: { not: null }, ...(candidateVisibility ? { candidate: candidateVisibility } : {}) },
      }),
    ]);
    const stored = activeRecords.filter((record) => record.storageProvider !== 'metadata-only' && !record.storageKey.startsWith('metadata-only/'));
    const missing = await mapWithConcurrency(stored, STORAGE_STAT_CONCURRENCY, async (record) => !(await this.storage.exists(record.storageKey)));
    const backupProvider = process.env.RECRUITFLOW_DOCUMENT_BACKUP_PROVIDER ?? 'not-configured';
    const lastBackupAt = process.env.RECRUITFLOW_DOCUMENT_BACKUP_LAST_SUCCESS_AT && !Number.isNaN(Date.parse(process.env.RECRUITFLOW_DOCUMENT_BACKUP_LAST_SUCCESS_AT))
      ? new Date(process.env.RECRUITFLOW_DOCUMENT_BACKUP_LAST_SUCCESS_AT).toISOString()
      : null;
    return {
      provider: backupProvider,
      storageProvider: this.storage.getProvider(),
      manifestOnly: true,
      backupConfigured: !['not-configured', 'none'].includes(backupProvider),
      totalRecords: activeRecords.length,
      storedFiles: stored.length,
      cleanFiles: activeRecords.filter((record) => record.scanStatus === 'Clean').length,
      pendingFiles: activeRecords.filter((record) => ['Pending', 'Scanning', 'Processing'].includes(record.scanStatus)).length,
      rejectedFiles: activeRecords.filter((record) => ['Rejected', 'Failed'].includes(record.scanStatus)).length,
      metadataOnlyFiles: activeRecords.filter((record) => record.storageProvider === 'metadata-only' || record.storageKey.startsWith('metadata-only/')).length,
      missingFiles: missing.filter(Boolean).length,
      archivedRecords,
      lastBackupAt,
    };
  }

  async updateRetention(organizationId: string, userId: string, id: string, dto: UpdateDocumentRetentionDto, user?: AuthUser): Promise<CandidateDocument> {
    const existing = await this.prisma.candidateDocument.findFirst({ where: { ...(await this.documentWhere(organizationId, id, user)), deletedAt: null } });
    if (!existing) throw new NotFoundException(`Document ${id} was not found.`);
    const retentionExpiresAt = dto.retentionExpiresAt === null || dto.retentionExpiresAt === undefined
      ? dto.retentionExpiresAt
      : new Date(dto.retentionExpiresAt);
    const updated = await this.prisma.candidateDocument.update({
      where: { id },
      data: {
        ...(dto.consentStatus ? { consentStatus: dto.consentStatus } : {}),
        ...(dto.retentionExpiresAt !== undefined ? { retentionExpiresAt } : {}),
      },
      include: { uploadedBy: true, candidate: true },
    });
    await this.auditService.log({
      action: 'DOCUMENT_RETENTION_UPDATE',
      actorUserId: userId,
      organizationId,
      entityType: 'CandidateDocument',
      entityId: id,
      result: 'SUCCESS',
      reason: JSON.stringify({ consentStatus: dto.consentStatus, retentionExpiresAt: dto.retentionExpiresAt }),
    }).catch(() => undefined);
    return this.toCandidateDocument(updated);
  }

  async archiveDocument(organizationId: string, userId: string, id: string, dto: ArchiveCandidateDocumentDto, user?: AuthUser): Promise<CandidateDocument> {
    const existing = await this.prisma.candidateDocument.findFirst({ where: { ...(await this.documentWhere(organizationId, id, user)), deletedAt: null }, include: { uploadedBy: true, candidate: true } });
    if (!existing) throw new NotFoundException(`Document ${id} was not found.`);
    const updated = await this.prisma.candidateDocument.update({
      where: { id },
      data: { deletedAt: new Date(), deletedById: userId, deletionReason: dto.reason?.trim() || 'Archived by an authorized user.' },
      include: { uploadedBy: true, candidate: true },
    });
    await this.auditService.log({
      action: 'DOCUMENT_ARCHIVE',
      actorUserId: userId,
      organizationId,
      entityType: 'CandidateDocument',
      entityId: id,
      result: 'SUCCESS',
      reason: dto.reason?.trim() || 'Archived by an authorized user.',
    }).catch(() => undefined);
    return this.toCandidateDocument(updated);
  }

  async restoreDocument(organizationId: string, userId: string, id: string, user?: AuthUser): Promise<CandidateDocument> {
    const existing = await this.prisma.candidateDocument.findFirst({ where: { ...(await this.documentWhere(organizationId, id, user)), deletedAt: { not: null } }, include: { uploadedBy: true, candidate: true } });
    if (!existing) throw new NotFoundException(`Archived document ${id} was not found.`);
    const updated = await this.prisma.candidateDocument.update({
      where: { id },
      data: { deletedAt: null, deletedById: null, deletionReason: null },
      include: { uploadedBy: true, candidate: true },
    });
    await this.auditService.log({
      action: 'DOCUMENT_RESTORE',
      actorUserId: userId,
      organizationId,
      entityType: 'CandidateDocument',
      entityId: id,
      result: 'SUCCESS',
      reason: 'Restored by an authorized user.',
    }).catch(() => undefined);
    return this.toCandidateDocument(updated);
  }

  private toCvBankDocument(record: CvBankListRow): CandidateDocument {
    return {
      id: record.id,
      organizationId: record.organizationId,
      candidateId: record.candidateId,
      candidateName: `${record.candidate.firstName} ${record.candidate.lastName}`.trim(),
      documentType: record.documentType,
      fileName: record.fileName,
      fileSize: record.fileSize,
      mimeType: record.mimeType,
      extractionText: null,
      scanStatus: record.scanStatus,
      storageProvider: record.storageProvider,
      sha256: record.sha256,
      scanProvider: record.scanProvider,
      scanMessage: record.scanMessage,
      scannedAt: record.scannedAt?.toISOString() ?? null,
      parserStatus: record.parserStatus,
      parserVersion: record.parserVersion,
      retentionExpiresAt: record.retentionExpiresAt?.toISOString() ?? null,
      consentStatus: record.consentStatus,
      deletedAt: record.deletedAt?.toISOString() ?? null,
      hasFile: !record.storageKey.startsWith('metadata-only/'),
      uploadedById: record.uploadedById,
      uploadedByName: record.uploadedBy?.displayName,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  private toCandidateDocument(
    record: Prisma.CandidateDocumentGetPayload<{ include: { uploadedBy: true; candidate: true } }>,
  ): CandidateDocument {
    return {
      id: record.id,
      organizationId: record.organizationId,
      candidateId: record.candidateId,
      candidateName: `${record.candidate.firstName} ${record.candidate.lastName}`.trim(),
      documentType: record.documentType,
      fileName: record.fileName,
      fileSize: record.fileSize,
      mimeType: record.mimeType,
      extractionText: record.extractionText,
      scanStatus: record.scanStatus,
      storageProvider: record.storageProvider,
      sha256: record.sha256,
      scanProvider: record.scanProvider,
      scanMessage: record.scanMessage,
      scannedAt: record.scannedAt?.toISOString() ?? null,
      parserStatus: record.parserStatus,
      parserVersion: record.parserVersion,
      retentionExpiresAt: record.retentionExpiresAt?.toISOString() ?? null,
      consentStatus: record.consentStatus,
      deletedAt: record.deletedAt?.toISOString() ?? null,
      hasFile: !record.storageKey.startsWith('metadata-only/'),
      uploadedById: record.uploadedById,
      uploadedByName: record.uploadedBy?.displayName,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
