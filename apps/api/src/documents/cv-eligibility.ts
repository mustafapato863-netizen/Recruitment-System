import type { Prisma } from '@recruitflow/database';

/** Document types treated as an eligible candidate CV/Resume. Excludes IDs, passports, certificates, contracts, etc. */
export const CV_ELIGIBLE_DOCUMENT_TYPES = ['CV', 'Resume'] as const;

export interface EligibleCvDocLike {
  id?: string;
  documentType?: string | null;
  deletedAt?: Date | string | null;
  anonymizedAt?: Date | string | null;
  scanStatus?: string | null;
  cleanupStatus?: string | null;
  storageProvider?: string | null;
  storageKey?: string | null;
  createdAt?: Date | string | null;
}

export function isCvDocumentType(documentType: string | null | undefined): boolean {
  if (typeof documentType !== 'string') return false;
  const normalized = documentType.trim().toLowerCase();
  return normalized === 'cv' || normalized === 'resume';
}

export function isEligibleCvDocument(doc: EligibleCvDocLike | null | undefined): boolean {
  if (!doc) return false;
  if (doc.deletedAt !== null && doc.deletedAt !== undefined) return false;
  if (doc.anonymizedAt !== null && doc.anonymizedAt !== undefined) return false;
  if ((doc.cleanupStatus ?? 'None') !== 'None') return false;
  if (doc.scanStatus !== 'Clean') return false;
  return isCvDocumentType(doc.documentType);
}

export function hasEligibleCvDocument(docs: readonly EligibleCvDocLike[] | null | undefined): boolean {
  if (!docs || docs.length === 0) return false;
  return docs.some((doc) => isEligibleCvDocument(doc));
}

export function isStoredCleanCvDocument(doc: EligibleCvDocLike | null | undefined): boolean {
  if (!isEligibleCvDocument(doc)) return false;
  const key = doc!.storageKey ?? '';
  return doc!.storageProvider !== 'metadata-only' && !key.startsWith('metadata-only/');
}

export function selectLatestEligibleCv<T extends EligibleCvDocLike>(docs: readonly T[]): T | null {
  const eligible = docs.filter((doc) => isEligibleCvDocument(doc));
  if (eligible.length === 0) return null;
  const sorted = [...eligible].sort((a, b) => {
    const aStored = isStoredCleanCvDocument(a) ? 1 : 0;
    const bStored = isStoredCleanCvDocument(b) ? 1 : 0;
    if (aStored !== bStored) return bStored - aStored;
    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return bTime - aTime;
  });
  return sorted[0] ?? null;
}

export function eligibleCvDocumentWhere(): Prisma.CandidateDocumentWhereInput {
  return {
    deletedAt: null,
    anonymizedAt: null,
    cleanupStatus: 'None',
    scanStatus: 'Clean',
    OR: CV_ELIGIBLE_DOCUMENT_TYPES.map((type) => ({
      documentType: { equals: type, mode: 'insensitive' as const },
    })),
  };
}

export function eligibleCvTextWhere(now = new Date()): Prisma.CandidateDocumentWhereInput {
  return {
    deletedAt: null,
    anonymizedAt: null,
    cleanupStatus: 'None',
    scanStatus: 'Clean',
    extractionText: { not: null },
    consentStatus: { notIn: ['Withdrawn', 'Expired'] },
    AND: [
      {
        OR: CV_ELIGIBLE_DOCUMENT_TYPES.map((type) => ({
          documentType: { equals: type, mode: 'insensitive' as const },
        })),
      },
      {
        OR: [{ retentionExpiresAt: null }, { retentionExpiresAt: { gt: now } }],
      },
    ],
  };
}
