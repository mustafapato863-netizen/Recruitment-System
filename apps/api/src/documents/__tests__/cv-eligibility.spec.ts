import { describe, expect, it } from 'vitest';
import {
  hasEligibleCvDocument,
  isCvDocumentType,
  isEligibleCvDocument,
  selectLatestEligibleCv,
} from '../cv-eligibility';

describe('CV Document Eligibility (R8)', () => {
  it('accepts CV and Resume case-insensitively and excludes unrelated attachments', () => {
    expect(isCvDocumentType('CV')).toBe(true);
    expect(isCvDocumentType('cv')).toBe(true);
    expect(isCvDocumentType('Resume')).toBe(true);
    expect(isCvDocumentType(' resume ')).toBe(true);

    expect(isCvDocumentType('ID')).toBe(false);
    expect(isCvDocumentType('Passport')).toBe(false);
    expect(isCvDocumentType('Certificate')).toBe(false);
    expect(isCvDocumentType('Contract')).toBe(false);
    expect(isCvDocumentType('Other')).toBe(false);
  });

  it('requires non-deleted, non-anonymized, Clean, cleanupStatus=None CV/Resume', () => {
    expect(
      isEligibleCvDocument({
        documentType: 'CV',
        scanStatus: 'Clean',
        cleanupStatus: 'None',
        deletedAt: null,
        anonymizedAt: null,
      }),
    ).toBe(true);

    expect(
      hasEligibleCvDocument([
        { documentType: 'Passport', scanStatus: 'Clean', cleanupStatus: 'None', deletedAt: null },
        { documentType: 'CV', scanStatus: 'Rejected', cleanupStatus: 'None', deletedAt: null },
        { documentType: 'CV', scanStatus: 'Clean', cleanupStatus: 'Pending', deletedAt: null },
        { documentType: 'Resume', scanStatus: 'Clean', cleanupStatus: 'None', deletedAt: new Date() },
      ]),
    ).toBe(false);
  });

  it('selects newest stored Clean CV over metadata-only or older CVs', () => {
    const picked = selectLatestEligibleCv([
      {
        id: 'cv-meta',
        documentType: 'CV',
        scanStatus: 'Clean',
        cleanupStatus: 'None',
        storageProvider: 'metadata-only',
        storageKey: 'metadata-only/x',
        createdAt: new Date('2026-12-20T10:00:00Z'),
      },
      {
        id: 'cv-old',
        documentType: 'CV',
        scanStatus: 'Clean',
        cleanupStatus: 'None',
        storageProvider: 'local-private',
        storageKey: 'org/cand/cv1.pdf',
        createdAt: new Date('2026-12-10T10:00:00Z'),
      },
      {
        id: 'cv-new',
        documentType: 'Resume',
        scanStatus: 'Clean',
        cleanupStatus: 'None',
        storageProvider: 'local-private',
        storageKey: 'org/cand/cv2.pdf',
        createdAt: new Date('2026-12-15T10:00:00Z'),
      },
    ]);
    expect(picked?.id).toBe('cv-new');
  });
});
