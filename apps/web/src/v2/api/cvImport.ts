/**
 * E11 Import CVs: upload → parse → duplicate check → link or create → add to this job → attach CV → server fill-from-cv.
 *
 * - Parse: POST /resume/parse (multipart `file`, PDF/DOC/DOCX ≤ 10 MB) → ExtractedCandidate (contracts).
 * - Duplicate check: POST /candidates/duplicate-check {email?, phone?} (B6 PR #13) →
 *   { normalized{email,phone}, isDuplicate, matches[{candidateId,candidateCode,name,status,matchedBy[email|phone]}] }.
 *   The evidence shown is what matched (email/phone, normalized value), never a percentage.
 * - Create: POST /candidates (CreateCandidateDto subset). Link: reuse matches[i].candidateId (Roadmap §7: never duplicate).
 * - Add to job: POST /applications {vacancyId, candidateId, source}.
 * - CV file: POST /documents/upload (multipart candidateId, documentType=CV, file, extractionText) — same as v1 intake.
 * - Link fill (R03 / E3): POST /candidates/:id/fill-from-cv {documentId?, parsed?} fills only empty fields on the
 *   server inside a transaction, syncs CandidateSkill rows, and returns {filled[], conflicts[], compared: true}.
 *   Errors are surfaced explicitly so partial progress can be retried without duplicating person, file, or CV.
 * No pay fields exist on these DTOs.
 */
import type { ExtractedCandidate } from '@recruitflow/contracts';
import { getApi, patchApi, postApi, postFormDataApi } from '../../api/client';
import { findExistingFile, isApplicationExists } from './applicationExists';
import { invalidateViewCache } from './viewCache';

export type ExtractedCv = ExtractedCandidate;

export function parserSourceLabel(source?: ExtractedCandidate['parserSource'], lowercaseSuffix = false): string {
  if (source === 'nvidia') return 'NVIDIA AI';
  if (source === 'affinda') return lowercaseSuffix ? 'ATS engine' : 'ATS Engine';
  return lowercaseSuffix ? 'Local extractor' : 'Local Extractor';
}
export type MatchedBy = 'email' | 'phone';
export interface DuplicateMatchAiAnalysis {
  engine: 'nvidia' | 'local';
  verdict: 'exact_contact' | 'likely_duplicate' | 'possible_duplicate' | 'unlikely_same_person';
  confidence: 'high' | 'medium' | 'low';
  signals: string[];
  reason: string;
}
export interface DuplicateAiInsight {
  engine: 'nvidia' | 'local';
  summary: string;
  recommendedAction: 'link_existing' | 'review_manually' | 'create_new';
}
export interface DuplicateMatch {
  candidateId: string;
  candidateCode: string;
  name: string;
  status: string;
  matchedBy: MatchedBy[];
  existingApplication?: { id: string; applicationCode: string; stage: string } | null;
  matchKind?: 'exact_contact' | 'ai_suspect';
  aiAnalysis?: DuplicateMatchAiAnalysis;
}
export interface DuplicateCheckResult {
  normalized: { email: string | null; phone: string | null };
  isDuplicate: boolean;
  identityConflict?: boolean;
  matches: DuplicateMatch[];
  aiInsight?: DuplicateAiInsight;
}

export interface SkillGapTransferableMatch {
  jdSkill: string;
  candidateSkill: string;
  rationale: string;
}
export interface SkillGapMissingItem {
  skill: string;
  severity: 'critical' | 'moderate' | 'minor';
  reason: string;
  interviewProbe: string;
}
export interface LanguageGapItem {
  language: string;
  status: 'met' | 'below_level' | 'missing' | 'unrated';
  note: string;
}
export interface SkillGapAnalysis {
  engine: 'nvidia' | 'local';
  overallVerdict: 'strong_match' | 'trainable_gap' | 'partial_fit' | 'significant_gap';
  summary: string;
  directMatches: string[];
  transferableMatches: SkillGapTransferableMatch[];
  criticalGaps: SkillGapMissingItem[];
  languageGaps: LanguageGapItem[];
  recommendedNextStep: string;
}

export type FitRequirementStatus = 'evidence_found' | 'confirmation_needed' | 'missing';
export interface RoleFitCriterion {
  key: string;
  label: string;
  kind: 'required_skill' | 'preferred_skill' | 'experience' | 'certification';
  status: FitRequirementStatus;
  detail: string;
  evidence: Array<{ id: string; sourceType: string; sourceRef: string | null; snippet: string | null; addedBy: { id: string; name: string } | null; addedAt: string }>;
}
export interface RoleFitSummary {
  requirementsStatus: 'ready' | 'requirements_needed';
  fitBand: 'Strong fit' | 'Good fit' | 'Partial fit' | 'Low fit' | 'Requirements needed';
  evidencedRequiredSkills: number;
  totalRequiredSkills: number;
  evidencedPreferredSkills: number;
  totalPreferredSkills: number;
  experienceYears: number | null;
  minExperienceYears: number | null;
  experienceStatus: FitRequirementStatus | 'not_required';
  evidencedCertifications: number;
  totalRequiredCertifications: number;
  evidenceFoundCount: number;
  confirmationNeededCount: number;
  missingCount: number;
  criteria: RoleFitCriterion[];
  aiGapAnalysis?: SkillGapAnalysis;
}

export const parseCv = (file: File) => {
  const fd = new FormData();
  fd.append('file', file);
  return postFormDataApi<ExtractedCv>('/resume/parse', fd);
};
export const duplicateCheck = (body: {
  email?: string;
  phone?: string;
  vacancyId?: string;
  firstName?: string;
  lastName?: string;
  currentTitle?: string;
  currentCompany?: string;
  location?: string;
  experienceYears?: number;
  skills?: string[];
  summary?: string;
}) =>
  postApi<DuplicateCheckResult>('/candidates/duplicate-check', body);

export const evaluateRoleFitOnServer = (
  vacancyId: string,
  body: {
    candidateId?: string;
    skills?: string[];
    certifications?: string[];
    languages?: string[];
    title?: string;
    summary?: string;
    experienceYears?: number | null;
    rawText?: string;
    includeAiGap?: boolean;
  },
) => postApi<RoleFitSummary>(`/vacancies/${encodeURIComponent(vacancyId)}/evaluate-fit`, body);

export async function fetchCandidateSources(): Promise<string[]> {
  try {
    const res = await getApi<Array<{ name?: string; status?: string }> | { data?: Array<{ name?: string; status?: string }> }>('/master-data/catalog/candidate-sources');
    const items = Array.isArray(res) ? res : (res?.data ?? []);
    const active = items.filter((i) => i.name?.trim() && (i.status ?? 'Active') === 'Active').map((i) => i.name!.trim());
    return active.length > 0 ? active : ['LinkedIn', 'Referral', 'Job Board', 'Direct Application', 'Agency', 'Internal'];
  } catch {
    return ['LinkedIn', 'Referral', 'Job Board', 'Direct Application', 'Agency', 'Internal'];
  }
}

export interface LibrarySkill { id: string; name: string }
export async function fetchSkillsCatalog(): Promise<LibrarySkill[]> {
  try {
    const res = await getApi<Array<{ id?: string; name?: string; status?: string }> | { data?: Array<{ id?: string; name?: string; status?: string }> }>('/master-data/catalog/skills');
    const items = Array.isArray(res) ? res : (res?.data ?? []);
    return items.filter((i): i is LibrarySkill => Boolean(i.id && i.name?.trim() && (i.status ?? 'Active') === 'Active'));
  } catch {
    return [];
  }
}

export const isReferralSource = (source?: string | null): boolean => Boolean(source && /\breferral\b/i.test(source.trim()));

/**
 * #23 (B2-12): POST /candidates answers 409 CANDIDATE_EXISTS when the email or phone is already in the bank
 * ({code, message, details: {candidateId, candidateCode}}). The API's error normalizer only lets allow-listed
 * `details` through, so the id may be missing: then the person is found again with the duplicate check.
 */
export interface ExistingPerson { candidateId: string; candidateCode?: string; name?: string }
export function candidateExistsDetails(e: unknown): ExistingPerson | null | undefined {
  const err = e as { code?: unknown; details?: { code?: unknown; details?: { candidateId?: unknown; candidateCode?: unknown } } } | null;
  const code = typeof err?.code === 'string' ? err.code : err?.details?.code;
  if (code !== 'CANDIDATE_EXISTS') return undefined; // not this error
  const d = err?.details?.details;
  return typeof d?.candidateId === 'string' ? { candidateId: d.candidateId, ...(typeof d.candidateCode === 'string' ? { candidateCode: d.candidateCode } : {}) } : null;
}
export async function existingPerson(e: unknown, contact: { email?: string; phone?: string }): Promise<ExistingPerson | null | undefined> {
  const hit = candidateExistsDetails(e);
  if (hit === undefined || hit) return hit;
  if (!contact.email && !contact.phone) return null;
  const dup = await duplicateCheck({ ...(contact.email ? { email: contact.email } : {}), ...(contact.phone ? { phone: contact.phone } : {}) }).catch(() => null);
  const m = dup?.matches[0];
  return m ? { candidateId: m.candidateId, candidateCode: m.candidateCode, name: m.name } : null;
}

export const ACCEPTED_CV = ['.pdf', '.doc', '.docx'];
export const MAX_CV_BYTES = 10 * 1024 * 1024;
export function cvFileProblem(file: File): string | null {
  const n = file.name.toLowerCase();
  if (!ACCEPTED_CV.some((x) => n.endsWith(x))) return 'Not a PDF or Word file. ZIP is not supported; select the CVs themselves (several at once is fine).';
  if (file.size > MAX_CV_BYTES) return 'Larger than 10 MB.';
  return null;
}

export function splitName(cv: ExtractedCv, fileName: string): { firstName: string; lastName: string } {
  const first = cv.firstName?.trim();
  const last = cv.lastName?.trim();
  if (first || last) return { firstName: first || '-', lastName: last || '-' };
  const base = fileName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').replace(/\b(cv|resume|\d{4})\b/gi, '').trim();
  const [f, ...rest] = base.split(/\s+/);
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return { firstName: cap(f || 'Unknown'), lastName: cap(rest.join(' ') || '-') };
}

export type ImportDecision = { kind: 'link'; candidateId: string } | { kind: 'create' };
export type IntakeWorkflowDecision =
  | { action: 'proceed_to_screening' }
  | { action: 'request_information'; infoNote: string; followUpDate?: string }
  | { action: 'stop_with_reason'; rejectionReason: string; rejectionNote?: string }
  | { action: 'bank_only' };

export interface RecruiterAddedEvidence {
  skillName: string;
  sourceLabel: string;
  snippet: string;
}

export interface PartialImportProgress {
  candidateId: string;
  applicationId?: string | null;
  documentId?: string | null;
  alreadyOnJob?: boolean;
  link?: LinkResult;
  evidenceSaved?: boolean;
  decisionApplied?: boolean;
}

/** Field labels for the conflicts list (same field names as the B6 import report). */
export const FIELD_LABEL: Record<string, string> = { currentTitle: 'Current title', currentCompany: 'Current company', location: 'Location', nationality: 'Nationality', experienceYears: 'Experience (years)', skills: 'Skills' };
export interface LinkConflict { field: string; existing: string; incoming: string }
export interface LinkResult { filled: string[]; conflicts: LinkConflict[]; compared: boolean }

const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && !v.trim());
/** Same rule as B6 import.service: fill empty, list conflicts, never overwrite; skills are merged. */
export function diffForLink(existing: Record<string, unknown>, cv: ExtractedCv): { fill: Record<string, unknown>; filled: string[]; conflicts: LinkConflict[] } {
  const incoming: Record<string, unknown> = {
    currentTitle: cv.title?.trim().slice(0, 120) || null, currentCompany: cv.currentCompany?.trim().slice(0, 120) || null,
    location: cv.location?.trim().slice(0, 120) || null, experienceYears: typeof cv.experienceYears === 'number' ? Math.round(cv.experienceYears) : null,
  };
  const fill: Record<string, unknown> = {}; const filled: string[] = []; const conflicts: LinkConflict[] = [];
  for (const [field, value] of Object.entries(incoming)) {
    if (value === null) continue;
    const current = existing[field];
    if (isEmpty(current)) { fill[field] = value; filled.push(field); continue; }
    if (String(current).trim().toLowerCase() !== String(value).trim().toLowerCase()) conflicts.push({ field, existing: String(current), incoming: String(value) });
  }
  const have = Array.isArray(existing.skills) ? (existing.skills as string[]) : [];
  const merged = [...have];
  for (const sk of cv.skills ?? []) if (sk?.trim() && !merged.some((x) => x.toLowerCase() === sk.trim().toLowerCase())) merged.push(sk.trim());
  if (merged.length !== have.length) { fill.skills = merged; filled.push('skills'); }
  return { fill, filled, conflicts };
}

function importProgressStorageKey(vacancyId: string, file: File): string {
  return `rf2:cv-import:${vacancyId || 'bank'}:${file.name}:${file.size}:${file.lastModified ?? 0}`;
}

export function readStoredImportProgress(vacancyId: string, file: File): PartialImportProgress | undefined {
  try {
    const raw = window.sessionStorage?.getItem(importProgressStorageKey(vacancyId, file));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as PartialImportProgress | null;
    return parsed?.candidateId ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function writeStoredImportProgress(vacancyId: string, file: File, progress: PartialImportProgress | null): void {
  try {
    const key = importProgressStorageKey(vacancyId, file);
    if (!progress) window.sessionStorage?.removeItem(key);
    else window.sessionStorage?.setItem(key, JSON.stringify(progress));
  } catch {
    // sessionStorage unavailable in restricted contexts
  }
}

async function serverLinkFill(candidateId: string, documentId: string | null, cv: ExtractedCv, nationality?: string | null): Promise<LinkResult> {
  const res = await postApi<{ filled?: string[]; conflicts?: LinkConflict[]; compared?: boolean }>(
    `/candidates/${encodeURIComponent(candidateId)}/fill-from-cv`,
    {
      ...(documentId ? { documentId } : {}),
      ...(nationality?.trim() ? { nationality: nationality.trim() } : {}),
      parsed: cv,
    },
  );
  return {
    filled: Array.isArray(res?.filled) ? res.filled : [],
    conflicts: Array.isArray(res?.conflicts) ? res.conflicts : [],
    compared: res?.compared ?? true,
  };
}

/**
 * Runs one row after the recruiter confirmed. Returns the candidate id, application id and, for a link, what was filled / not overwritten.
 * B2F-2: the application is created FIRST (POST /applications works for any bank person), because candidate reads,
 * edits and POST /documents/upload are scoped to people on the caller's jobs (404 for a bank person on none).
 * R03: CV document is uploaded before calling POST /candidates/:id/fill-from-cv so the backend enrichment service
 * can validate the stored CV and transactionally fill only empty fields without overwriting concurrent manual edits.
 */
function buildCandidateCreatePayload(
  cv: ExtractedCv,
  firstName: string,
  lastName: string,
  opts?: { source?: string; referrerName?: string; nationality?: string | null; evidenceNotes?: RecruiterAddedEvidence[] },
) {
  const atsMeta: Record<string, unknown> = {
    ...(cv.clinicalDomain ? { clinicalDomain: cv.clinicalDomain } : {}),
    ...(cv.subspecialties?.length ? { subspecialties: cv.subspecialties } : {}),
    ...(cv.keyHighlights?.length ? { keyHighlights: cv.keyHighlights } : {}),
    ...(cv.education ? { education: cv.education } : {}),
    ...(cv.workHistory?.length ? { workHistory: cv.workHistory } : {}),
    ...(cv.educationHistory?.length ? { educationHistory: cv.educationHistory } : {}),
    ...(cv.projectHistory?.length ? { projectHistory: cv.projectHistory } : {}),
    ...(cv.evidenceChunks?.length ? { evidenceChunks: cv.evidenceChunks } : {}),
    ...(cv.rawText?.trim() ? { rawText: cv.rawText.trim().slice(0, 50000) } : {}),
    ...(cv.parsingQuality ? { parsingQuality: cv.parsingQuality } : {}),
    ...(cv.parserSource ? { parserSource: cv.parserSource } : {}),
    ...(opts?.evidenceNotes?.length ? { recruiterAddedEvidence: opts.evidenceNotes } : {}),
  };
  const cleanSource = opts?.source?.trim() || 'CV import';
  const cleanReferrer = isReferralSource(cleanSource) ? opts?.referrerName?.trim() : undefined;
  const cleanNationality = opts?.nationality?.trim() || undefined;
  return {
    firstName,
    lastName,
    ...(cv.email ? { email: cv.email } : {}),
    ...(cv.phone ? { phone: cv.phone } : {}),
    ...(cleanNationality ? { nationality: cleanNationality } : {}),
    ...(cv.title ? { currentTitle: cv.title.slice(0, 120) } : {}),
    ...(cv.currentCompany ? { currentCompany: cv.currentCompany.slice(0, 120) } : {}),
    ...(cv.location ? { location: cv.location.slice(0, 120) } : {}),
    ...(typeof cv.experienceYears === 'number' ? { experienceYears: Math.round(cv.experienceYears) } : {}),
    ...(cv.skills?.length ? { skills: cv.skills } : {}),
    ...(cv.summary?.trim() ? { summary: cv.summary.trim().slice(0, 5000) } : {}),
    ...(cv.certifications?.length ? { certifications: cv.certifications } : {}),
    ...(cv.languages?.length ? { languages: cv.languages } : {}),
    ...(Object.keys(atsMeta).length > 0 ? { metadata: { ...atsMeta, cvExtractionStatus: 'Completed' } } : {}),
    source: cleanSource,
    ...(cleanReferrer ? { referrerName: cleanReferrer } : {}),
  };
}

export async function commitIntakeRow(params: {
  vacancyId: string | null;
  file: File;
  cv: ExtractedCv;
  decision: ImportDecision;
  workflowDecision: IntakeWorkflowDecision;
  source?: string;
  referrerName?: string;
  recruiterEvidence?: RecruiterAddedEvidence[];
  resume?: PartialImportProgress;
}): Promise<{
  candidateId: string;
  applicationId: string | null;
  documentId?: string | null;
  link?: LinkResult;
  alreadyOnJob?: boolean;
  progress: PartialImportProgress;
}> {
  const { vacancyId, file, cv, decision, workflowDecision, resume } = params;
  const scopeKey = vacancyId || 'bank';
  const stored = resume ?? readStoredImportProgress(scopeKey, file);
  const cleanSource = params.source?.trim() || 'CV import';
  const cleanReferrer = isReferralSource(cleanSource) ? params.referrerName?.trim() : undefined;

  let candidateId: string;
  if (stored?.candidateId) {
    candidateId = stored.candidateId;
  } else if (decision.kind === 'link') {
    candidateId = decision.candidateId;
  } else {
    const { firstName, lastName } = splitName(cv, file.name);
    const created = await postApi<{ id: string }>(
      '/candidates',
      buildCandidateCreatePayload(cv, firstName, lastName, {
        source: cleanSource,
        referrerName: cleanReferrer,
        evidenceNotes: params.recruiterEvidence,
      }),
    );
    candidateId = created.id;
    writeStoredImportProgress(scopeKey, file, { candidateId });
  }

  let applicationId: string | null = stored?.applicationId ?? null;
  let documentId: string | null = stored?.documentId ?? null;
  let alreadyOnJob = Boolean(stored?.alreadyOnJob);
  let link: LinkResult | undefined = stored?.link;
  let evidenceSaved = Boolean(stored?.evidenceSaved);
  let decisionApplied = Boolean(stored?.decisionApplied);

  const persistProgress = () => {
    const state: PartialImportProgress = {
      candidateId,
      applicationId,
      documentId,
      alreadyOnJob,
      link,
      evidenceSaved,
      decisionApplied,
    };
    writeStoredImportProgress(scopeKey, file, state);
    return state;
  };

  try {
    if (vacancyId && workflowDecision.action !== 'bank_only' && !applicationId) {
      try {
        const app = await postApi<{ id?: string }>('/applications', {
          vacancyId,
          candidateId,
          source: cleanSource,
          ...(cleanReferrer ? { referrerName: cleanReferrer } : {}),
        });
        applicationId = app?.id ?? null;
      } catch (e) {
        if (!isApplicationExists(e)) throw e;
        alreadyOnJob = true;
        applicationId = await findExistingFile(vacancyId, candidateId);
      }
      persistProgress();
    }

    if (!documentId) {
      const doc = new FormData();
      doc.append('candidateId', candidateId);
      doc.append('documentType', 'CV');
      doc.append('file', file);
      if (cv.rawText?.trim()) doc.append('extractionText', cv.rawText.trim().slice(0, 50000));
      const uploaded = await postFormDataApi<{ id?: string } | null>('/documents/upload', doc);
      documentId = uploaded?.id ?? 'uploaded';
      persistProgress();
    }

    if (decision.kind === 'link' && !link) {
      link = await serverLinkFill(candidateId, documentId === 'uploaded' ? null : documentId, cv);
      persistProgress();
    }

    if (!evidenceSaved && params.recruiterEvidence?.length) {
      const catalog = await fetchSkillsCatalog();
      const byName = new Map(catalog.map((s) => [s.name.toLowerCase(), s.id]));
      for (const item of params.recruiterEvidence) {
        const skillId = byName.get(item.skillName.trim().toLowerCase());
        if (!skillId) continue;
        await postApi(`/candidates/${encodeURIComponent(candidateId)}/skills/evidence`, {
          skillId,
          sourceType: 'MANUAL',
          sourceRef: item.sourceLabel.slice(0, 80),
          snippet: `${item.sourceLabel}: ${item.snippet}`.slice(0, 1000),
        });
      }
      evidenceSaved = true;
      persistProgress();
    } else {
      evidenceSaved = true;
    }

    if (!decisionApplied && applicationId && !alreadyOnJob) {
      if (workflowDecision.action === 'request_information') {
        await postApi(`/applications/${encodeURIComponent(applicationId)}/request-information`, {
          note: workflowDecision.infoNote,
          ...(workflowDecision.followUpDate ? { followUpDate: workflowDecision.followUpDate } : {}),
        });
      } else if (workflowDecision.action === 'stop_with_reason') {
        await patchApi(`/applications/${encodeURIComponent(applicationId)}/stage`, {
          stage: 'Rejected',
          expectedStage: 'Applied',
          expectedVersion: 1,
          reason: workflowDecision.rejectionReason,
          ...(workflowDecision.rejectionNote?.trim() ? { note: workflowDecision.rejectionNote.trim() } : {}),
        });
      }
      decisionApplied = true;
      persistProgress();
    } else {
      decisionApplied = true;
    }

    writeStoredImportProgress(scopeKey, file, null);
    invalidateViewCache('team-work');
    invalidateViewCache('my-work');
    invalidateViewCache('candidates:');
    invalidateViewCache('open-jobs');
    return {
      candidateId,
      applicationId,
      ...(documentId && documentId !== 'uploaded' ? { documentId } : {}),
      ...(link ? { link } : {}),
      ...(alreadyOnJob ? { alreadyOnJob } : {}),
      progress: { candidateId, applicationId, documentId, alreadyOnJob, link, evidenceSaved, decisionApplied },
    };
  } catch (err) {
    const partialState = persistProgress();
    (err as { partialImport?: PartialImportProgress }).partialImport = partialState;
    throw err;
  }
}

export async function importRow(
  vacancyId: string,
  file: File,
  cv: ExtractedCv,
  decision: ImportDecision,
  resume?: PartialImportProgress,
): Promise<{ candidateId: string; applicationId: string | null; documentId?: string | null; link?: LinkResult; alreadyOnJob?: boolean }> {
  const stored = resume ?? readStoredImportProgress(vacancyId, file);
  let candidateId: string;
  if (stored?.candidateId) candidateId = stored.candidateId;
  else if (decision.kind === 'link') candidateId = decision.candidateId;
  else {
    const { firstName, lastName } = splitName(cv, file.name);
    const created = await postApi<{ id: string }>('/candidates', buildCandidateCreatePayload(cv, firstName, lastName));
    candidateId = created.id;
    writeStoredImportProgress(vacancyId, file, { candidateId });
  }
  let applicationId: string | null = stored?.applicationId ?? null;
  let documentId: string | null = stored?.documentId ?? null;
  let alreadyOnJob = Boolean(stored?.alreadyOnJob);
  let link: LinkResult | undefined = stored?.link;
  try {
    // 1) the file on this job (or the existing one: 409 APPLICATION_EXISTS links to it). A resumed application is reused.
    if (!applicationId) {
      try {
        const app = await postApi<{ id?: string }>('/applications', { vacancyId, candidateId, source: 'CV import' });
        applicationId = app?.id ?? null;
      } catch (e) {
        if (!isApplicationExists(e)) throw e;
        alreadyOnJob = true;
        applicationId = await findExistingFile(vacancyId, candidateId);
      }
      writeStoredImportProgress(vacancyId, file, { candidateId, applicationId, alreadyOnJob });
    }
    // 2) attach the CV document if not already uploaded in a previous partial attempt.
    if (!documentId) {
      const doc = new FormData();
      doc.append('candidateId', candidateId);
      doc.append('documentType', 'CV');
      doc.append('file', file);
      if (cv.rawText?.trim()) doc.append('extractionText', cv.rawText.trim().slice(0, 50000));
      const uploaded = await postFormDataApi<{ id?: string } | null>('/documents/upload', doc);
      documentId = uploaded?.id ?? 'uploaded';
      writeStoredImportProgress(vacancyId, file, { candidateId, applicationId, documentId, alreadyOnJob });
    }
    // 3) for link decisions, run the server fill-from-cv endpoint (never swallows errors).
    if (decision.kind === 'link' && !link) {
      link = await serverLinkFill(candidateId, documentId === 'uploaded' ? null : documentId, cv);
    }
    writeStoredImportProgress(vacancyId, file, null);
    invalidateViewCache('team-work');
    invalidateViewCache('my-work');
    invalidateViewCache('candidates:');
    invalidateViewCache('open-jobs');
  } catch (err) {
    const partialState: PartialImportProgress = { candidateId, applicationId, documentId, alreadyOnJob, link };
    writeStoredImportProgress(vacancyId, file, partialState);
    (err as { partialImport?: PartialImportProgress }).partialImport = partialState;
    throw err;
  }
  return {
    candidateId,
    applicationId,
    ...(documentId && documentId !== 'uploaded' ? { documentId } : {}),
    ...(link ? { link } : {}),
    ...(alreadyOnJob ? { alreadyOnJob } : {}),
  };
}

export interface BankCvImportResult {
  candidateId: string;
  applicationId: string | null;
  documentId: string | null;
  linked: boolean;
  fileName: string;
  cv: ExtractedCv;
  duplicateCheck: DuplicateCheckResult | null;
  linkResult: LinkResult | null;
}

/**
 * Direct CV Bank uploader: validates the file, parses via POST /resume/parse, checks duplicates,
 * creates or links the person in the bank, optionally attaches to a job (opts.vacancyId),
 * uploads the binary CV via POST /documents/upload, and runs serverLinkFill when linked.
 */
export async function importBankCv(
  file: File,
  opts?: { vacancyId?: string; candidateId?: string },
): Promise<BankCvImportResult> {
  const problem = cvFileProblem(file);
  if (problem) throw new Error(problem);

  const cv = await parseCv(file);
  let candidateId = opts?.candidateId?.trim() || '';
  let linked = Boolean(candidateId);
  let dupResult: DuplicateCheckResult | null = null;
  let linkResult: LinkResult | null = null;

  if (!candidateId && (cv.email || cv.phone)) {
    dupResult = await duplicateCheck({
      ...(cv.email ? { email: cv.email } : {}),
      ...(cv.phone ? { phone: cv.phone } : {}),
    });
    const matchId = dupResult?.matches?.[0]?.candidateId;
    if (matchId) {
      candidateId = matchId;
      linked = true;
    }
  }

  if (!candidateId) {
    const { firstName, lastName } = splitName(cv, file.name);
    try {
      const created = await postApi<{ id: string }>('/candidates', buildCandidateCreatePayload(cv, firstName, lastName));
      candidateId = created.id;
    } catch (e) {
      const hit = await existingPerson(e, { email: cv.email, phone: cv.phone });
      if (!hit?.candidateId) throw e;
      candidateId = hit.candidateId;
      linked = true;
      if (!dupResult?.isDuplicate) {
        dupResult = {
          normalized: { email: cv.email ?? null, phone: cv.phone ?? null },
          isDuplicate: true,
          matches: [{
            candidateId: hit.candidateId,
            candidateCode: hit.candidateCode ?? '',
            name: hit.name ?? hit.candidateCode ?? 'Existing candidate',
            status: 'Active',
            matchedBy: [
              ...(cv.email ? (['email'] as const) : []),
              ...(cv.phone ? (['phone'] as const) : []),
            ],
          }],
        };
      }
    }
  }

  let applicationId: string | null = null;
  const vacancyId = opts?.vacancyId?.trim() || '';
  if (vacancyId) {
    try {
      const app = await postApi<{ id?: string }>('/applications', {
        vacancyId,
        candidateId,
        source: 'CV import',
      });
      applicationId = app?.id ?? null;
    } catch (e) {
      if (!isApplicationExists(e)) throw e;
      applicationId = await findExistingFile(vacancyId, candidateId);
    }
  }

  const doc = new FormData();
  doc.append('candidateId', candidateId);
  doc.append('documentType', 'CV');
  doc.append('file', file);
  if (cv.rawText?.trim()) doc.append('extractionText', cv.rawText.trim().slice(0, 50000));
  const uploaded = await postFormDataApi<{ id?: string } | null>('/documents/upload', doc);
  const documentId = uploaded?.id ?? null;

  if (linked) {
    linkResult = await serverLinkFill(candidateId, documentId, cv);
  }

  return {
    candidateId,
    applicationId,
    documentId,
    linked,
    fileName: file.name,
    cv,
    duplicateCheck: dupResult,
    linkResult,
  };
}

export interface ValidatedCvIntakeInput {
  file: File | null;
  cv: ExtractedCv;
  decision: ImportDecision;
  vacancyId?: string | null;
  source?: string;
  referrerName?: string;
  nationality?: string | null;
  workflowDecision?: IntakeWorkflowDecision;
  duplicateCheck?: DuplicateCheckResult | null;
}

export interface ValidatedCvIntakeResult extends BankCvImportResult {
  candidateCode: string | null;
  alreadyOnJob: boolean;
  workflowAction?: IntakeWorkflowDecision['action'];
}

/**
 * Commits a recruiter-validated CV intake after the 4-stage engine:
 * Upload -> Detect & Validate/Edit -> Duplicate Resolution & Open-Job Fit -> Confirm.
 */
export async function saveValidatedCvIntake(input: ValidatedCvIntakeInput): Promise<ValidatedCvIntakeResult> {
  const { file, cv, decision } = input;
  const source = (input.source?.trim() || 'CV Intake Upload').slice(0, 80);
  const cleanReferrer = isReferralSource(source) ? input.referrerName?.trim() : undefined;
  const fileName = file?.name || 'manual-intake.pdf';

  let candidateId = decision.kind === 'link' ? decision.candidateId : '';
  let candidateCode: string | null = null;
  let linked = decision.kind === 'link';
  let dupResult: DuplicateCheckResult | null = input.duplicateCheck ?? null;
  let linkResult: LinkResult | null = null;

  if (linked && dupResult?.matches?.length) {
    const match = dupResult.matches.find((m) => m.candidateId === candidateId) ?? dupResult.matches[0];
    candidateCode = match?.candidateCode ?? null;
  }

  if (!candidateId) {
    const { firstName, lastName } = splitName(cv, fileName);
    const payload = {
      ...buildCandidateCreatePayload(cv, firstName, lastName, {
        source,
        referrerName: cleanReferrer,
        nationality: input.nationality,
      }),
      source,
    };
    try {
      const created = await postApi<{ id: string; candidateCode?: string }>('/candidates', payload);
      candidateId = created.id;
      candidateCode = created.candidateCode ?? null;
    } catch (e) {
      const hit = await existingPerson(e, { email: cv.email, phone: cv.phone });
      if (!hit?.candidateId) throw e;
      candidateId = hit.candidateId;
      candidateCode = hit.candidateCode ?? null;
      linked = true;
      if (!dupResult?.isDuplicate) {
        dupResult = {
          normalized: { email: cv.email ?? null, phone: cv.phone ?? null },
          isDuplicate: true,
          matches: [{
            candidateId: hit.candidateId,
            candidateCode: hit.candidateCode ?? '',
            name: hit.name ?? hit.candidateCode ?? 'Existing candidate',
            status: 'Active',
            matchedBy: [
              ...(cv.email ? (['email'] as const) : []),
              ...(cv.phone ? (['phone'] as const) : []),
            ],
          }],
        };
      }
    }
  }

  let applicationId: string | null = null;
  let alreadyOnJob = false;
  const vacancyId = input.vacancyId && input.vacancyId !== 'pool' ? input.vacancyId.trim() : '';
  const workflowAction = input.workflowDecision?.action;
  if (vacancyId && workflowAction !== 'bank_only') {
    try {
      const app = await postApi<{ id?: string }>('/applications', {
        vacancyId,
        candidateId,
        source,
        ...(cleanReferrer ? { referrerName: cleanReferrer } : {}),
      });
      applicationId = app?.id ?? null;
    } catch (e) {
      if (!isApplicationExists(e)) throw e;
      alreadyOnJob = true;
      applicationId = await findExistingFile(vacancyId, candidateId);
    }
  }

  let documentId: string | null = null;
  if (file) {
    const doc = new FormData();
    doc.append('candidateId', candidateId);
    doc.append('documentType', 'CV');
    doc.append('file', file);
    if (cv.rawText?.trim()) doc.append('extractionText', cv.rawText.trim().slice(0, 50000));
    const uploaded = await postFormDataApi<{ id?: string } | null>('/documents/upload', doc);
    documentId = uploaded?.id ?? null;
  }

  if (linked) {
    linkResult = await serverLinkFill(candidateId, documentId, cv, input.nationality);
  }

  if (applicationId && !alreadyOnJob && input.workflowDecision) {
    if (input.workflowDecision.action === 'request_information') {
      await postApi(`/applications/${encodeURIComponent(applicationId)}/request-information`, {
        note: input.workflowDecision.infoNote,
        ...(input.workflowDecision.followUpDate ? { followUpDate: input.workflowDecision.followUpDate } : {}),
      });
    } else if (input.workflowDecision.action === 'stop_with_reason') {
      await patchApi(`/applications/${encodeURIComponent(applicationId)}/stage`, {
        stage: 'Rejected',
        expectedStage: 'Applied',
        expectedVersion: 1,
        reason: input.workflowDecision.rejectionReason,
        ...(input.workflowDecision.rejectionNote?.trim() ? { note: input.workflowDecision.rejectionNote.trim() } : {}),
      });
    }
  }

  invalidateViewCache('team-work');
  invalidateViewCache('my-work');
  invalidateViewCache('candidates:');
  invalidateViewCache('open-jobs');

  return {
    candidateId,
    candidateCode,
    applicationId,
    alreadyOnJob,
    documentId,
    linked,
    fileName,
    cv,
    duplicateCheck: dupResult,
    linkResult,
    ...(workflowAction ? { workflowAction } : {}),
  };
}
