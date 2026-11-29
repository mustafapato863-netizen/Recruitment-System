import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePageReturn, withReturnTo } from '../returnTarget';
import { ApiError, getApi } from '../../api/client';
import {
  ArrowRight,
  Briefcase,
  CircleCheck,
  CircleX,
  FileText,
  Link2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Tags,
  Target,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react';
import type { JdCriteriaDefinition } from '@recruitflow/contracts';
import { detectClinicalDomain } from '@recruitflow/validation';
import { ButtonV2, DiscardChangesDialog, DrawerV2, InputV2, SelectV2, StatusChip, type StatusTone } from '../../components/v2';
import {
  FIELD_LABEL,
  candidateExistsDetails,
  commitIntakeRow,
  cvFileProblem,
  duplicateCheck,
  evaluateRoleFitOnServer,
  existingPerson,
  fetchCandidateSources,
  isReferralSource,
  parseCv,
  readStoredImportProgress,
  splitName,
  type DuplicateCheckResult,
  type ExtractedCv,
  type ExistingPerson,
  type ImportDecision,
  type IntakeWorkflowDecision,
  type LinkResult,
  type PartialImportProgress,
  type RecruiterAddedEvidence,
  type RoleFitSummary,
} from '../api/cvImport';
import { needsReasonNote, OTHER_NOTE_MIN, rejectionReasons } from '../api/applicationFile';
import { SYSTEM_REJECTION_REASONS } from '../api/gates';
import { ACCEPTING_JOB_STATUSES, errorMessage, fetchOpenJobs, jobTitle, type JobDetail, type MyJobRow, type OtherJobRow } from '../api/jobs';
import { stripPay } from '../api/paySafety';
import { formatSkillLabel, parseSkillInput } from './skillFormat';
import './cv-intake-drawer.css';

const normalizeEmailKeyClient = (v?: string | null) => v?.trim().toLowerCase() || '';
const normalizePhoneKeyClient = (v?: string | null) => {
  const digits = (v ?? '').replace(/\D/g, '');
  return digits.length >= 7 ? digits : '';
};

type RowStatus = 'parsing' | 'ready' | 'unreadable' | 'invalid' | 'importing' | 'done' | 'failed';
type DecisionChoice = 'proceed_to_screening' | 'request_information' | 'stop_with_reason' | 'bank_only';

interface Row {
  key: string;
  file: File;
  status: RowStatus;
  manualEntry?: boolean;
  cv?: ExtractedCv;
  dup?: DuplicateCheckResult | null;
  batchDuplicate?: boolean;
  decision?: ImportDecision;
  targetVacancyId?: string;
  source?: string;
  referrerName?: string;
  decisionChoice?: DecisionChoice;
  infoNote?: string;
  followUpDate?: string;
  rejectionReason?: string;
  rejectionNote?: string;
  recruiterEvidence?: RecruiterAddedEvidence[];
  roleFit?: RoleFitSummary | null;
  fitPending?: boolean;
  identityCheck?: 'pending' | 'failed';
  problem?: string;
  link?: LinkResult;
  existing?: ExistingPerson;
  onJob?: { applicationId: string | null; stage?: string | null };
  savedResult?: {
    candidateId: string;
    applicationId: string | null;
    action: DecisionChoice;
    alreadyOnJob?: boolean;
  };
  partial?: PartialImportProgress;
}

const MATCH_LABEL = { email: 'same email', phone: 'same phone' } as const;

function resolveJobCriteria(job: JobDetail | null) {
  if (!job) return { requiredSkills: [], niceToHaveSkills: [], requiredCertifications: [], minExperienceYears: 0 };
  const criteria = (job.jdCriteria as JdCriteriaDefinition | null | undefined) ?? null;
  const requiredSkills = criteria?.mustHaveSkills?.length
    ? criteria.mustHaveSkills.map((s) => s.name).filter(Boolean)
    : (job.requiredSkills ?? []).filter(Boolean);
  const niceToHaveSkills = criteria?.niceToHaveSkills?.map((s) => s.name).filter(Boolean) ?? [];
  const requiredCertifications = criteria?.requiredCertifications?.filter(Boolean) ?? [];
  const minExperienceYears = criteria?.minExperienceYears ?? job.minExperienceYears ?? 0;
  return { requiredSkills, niceToHaveSkills, requiredCertifications, minExperienceYears };
}

function fitBandTone(band: RoleFitSummary['fitBand'] | undefined): StatusTone {
  if (band === 'Strong fit') return 'success';
  if (band === 'Good fit') return 'info';
  if (band === 'Partial fit') return 'warning';
  return 'neutral';
}

function rowBlockingReason(row: Row, effectiveVacancyId: string | null): string | null {
  if (row.status === 'parsing') return 'Still extracting CV.';
  if (row.status === 'unreadable') return 'Unreadable CV — replace file or enter details manually.';
  if (row.status === 'invalid') return row.problem || 'Unsupported file.';
  if (row.status === 'failed') return row.problem || 'Previous save failed — retry this row.';
  if (row.status === 'done') return null;
  if (row.identityCheck === 'pending') return 'Checking identity.';
  if (row.identityCheck === 'failed') return 'Identity check failed. Recheck this CV.';
  if (row.dup?.identityConflict) {
    return 'Conflicting identity (email and phone belong to different candidates) — edit contact info and re-check.';
  }
  if (row.batchDuplicate) {
    return 'Duplicate contact in this upload batch — resolve or remove duplicate row.';
  }
  const activeMatch = effectiveVacancyId
    ? row.dup?.matches.find((m) => m.existingApplication)
    : undefined;
  if (activeMatch?.existingApplication) {
    return `Already applied to this vacancy (${activeMatch.existingApplication.stage}).`;
  }
  const source = row.source?.trim() ?? '';
  if (!source) return 'Select candidate source.';
  if (isReferralSource(source) && (row.referrerName?.trim().length ?? 0) < 2) {
    return 'Enter referrer name for Referral source.';
  }
  const choice: DecisionChoice = effectiveVacancyId ? (row.decisionChoice ?? 'proceed_to_screening') : 'bank_only';
  if (choice === 'request_information' && !(row.infoNote?.trim())) {
    return 'Enter what information is requested.';
  }
  if (choice === 'stop_with_reason') {
    if (!row.rejectionReason) return 'Select a stop / rejection reason.';
    if (needsReasonNote(row.rejectionReason) && (row.rejectionNote?.trim().length ?? 0) < OTHER_NOTE_MIN) {
      return 'Write a short note (at least 3 characters) for Other.';
    }
  }
  return null;
}

/**
 * Full-page & drawer-compatible 4-step CV Intake & First Decision workspace.
 * Supports both vacancy-scoped intake (from Open Jobs) and vacancy-optional intake (from Candidates).
 */
export function CvUploadCore({
  job: initialJob = null,
  mode = 'page',
  onClose,
  onImported,
}: {
  job?: JobDetail | null;
  mode?: 'page' | 'drawer';
  onClose: () => void;
  onDone?: () => void;
  onImported?: () => void;
}) {
  const pageReturn = usePageReturn();
  const [rows, setRows] = useState<Row[]>([]);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [sources, setSources] = useState<string[]>(['LinkedIn', 'Referral', 'Job Board', 'Direct Application', 'Agency', 'Internal']);
  const [rejectReasonsList, setRejectReasonsList] = useState<string[]>(SYSTEM_REJECTION_REASONS);
  const [openJobs, setOpenJobs] = useState<Array<MyJobRow | OtherJobRow>>([]);
  const [selectedVacancyId, setSelectedVacancyId] = useState<string>(initialJob?.id ?? '');
  const [loadedSelectedJob, setLoadedSelectedJob] = useState<JobDetail | null>(null);
  const [batchSource, setBatchSource] = useState<string>('');
  const [batchReferrer, setBatchReferrer] = useState<string>('');
  const input = useRef<HTMLInputElement>(null);
  const dupTimers = useRef<Map<string, number>>(new Map());
  const identityRequests = useRef(new Map<string, symbol>());
  const fitRequests = useRef(new Map<string, symbol>());

  useEffect(() => {
    const timers = dupTimers.current;
    const identities = identityRequests.current;
    const fits = fitRequests.current;
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
      identities.clear();
      fits.clear();
    };
  }, []);

  useEffect(() => {
    fetchCandidateSources().then(setSources).catch(() => undefined);
    rejectionReasons()
      .then((list) => setRejectReasonsList(Array.from(new Set([...list, ...SYSTEM_REJECTION_REASONS]))))
      .catch(() => undefined);
    if (!initialJob) {
      fetchOpenJobs()
        .then((res) => {
          const all: Array<MyJobRow | OtherJobRow> = [
            ...(res.mine ?? []),
            ...(res.others ?? []).filter((o) => o.full),
          ];
          const accepting = all.filter((j) => j.status && ACCEPTING_JOB_STATUSES.includes(j.status));
          setOpenJobs(accepting);
        })
        .catch(() => undefined);
    }
  }, [initialJob]);

  useEffect(() => {
    if (initialJob?.id) setSelectedVacancyId(initialJob.id);
  }, [initialJob?.id]);

  useEffect(() => {
    if (initialJob || !selectedVacancyId) {
      setLoadedSelectedJob(null);
      return;
    }
    let cancelled = false;
    getApi<JobDetail>(`/vacancies/${encodeURIComponent(selectedVacancyId)}`)
      .then((detail) => {
        if (!cancelled) setLoadedSelectedJob(stripPay(detail));
      })
      .catch(() => {
        if (!cancelled) setLoadedSelectedJob(null);
      });
    return () => {
      cancelled = true;
    };
  }, [initialJob, selectedVacancyId]);

  const activeJobDetail: JobDetail | null = useMemo(() => {
    if (initialJob) return initialJob;
    if (!selectedVacancyId) return null;
    if (loadedSelectedJob && loadedSelectedJob.id === selectedVacancyId) return loadedSelectedJob;
    const found = openJobs.find((j) => j.id === selectedVacancyId);
    if (!found) return null;
    return {
      id: found.id,
      vacancyCode: 'code' in found ? found.code : found.id,
      status: found.status ?? 'Open',
      approvedHeadcount: found.seats.target,
      joinedHeadcount: found.seats.filled,
      department: found.department,
      branch: found.site ? { id: '', name: found.site } : null,
      position: { id: '', title: found.title },
      targetStartDate: null,
      requiredSkills: [],
      assignments: [],
    };
  }, [initialJob, selectedVacancyId, loadedSelectedJob, openJobs]);

  const jobCriteria = useMemo(() => resolveJobCriteria(activeJobDetail), [activeJobDetail]);

  const updateBatchDuplicates = (list: Row[]): Row[] => {
    const emailCounts = new Map<string, number>();
    const phoneCounts = new Map<string, number>();
    for (const r of list) {
      if (r.status !== 'ready' || !r.cv) continue;
      const e = normalizeEmailKeyClient(r.cv.email);
      const p = normalizePhoneKeyClient(r.cv.phone);
      if (e) emailCounts.set(e, (emailCounts.get(e) ?? 0) + 1);
      if (p) phoneCounts.set(p, (phoneCounts.get(p) ?? 0) + 1);
    }
    return list.map((r) => {
      if (r.status !== 'ready' || !r.cv) return r.batchDuplicate ? { ...r, batchDuplicate: false } : r;
      const e = normalizeEmailKeyClient(r.cv.email);
      const p = normalizePhoneKeyClient(r.cv.phone);
      const clash = Boolean((e && (emailCounts.get(e) ?? 0) > 1) || (p && (phoneCounts.get(p) ?? 0) > 1));
      return clash === Boolean(r.batchDuplicate) ? r : { ...r, batchDuplicate: clash };
    });
  };

  const patch = (key: string, p: Partial<Row>) =>
    setRows((rs) => updateBatchDuplicates(rs.map((r) => (r.key === key ? { ...r, ...p } : r))));
  const invalidateRowChecks = (key: string) => {
    const timer = dupTimers.current.get(key);
    if (timer !== undefined) window.clearTimeout(timer);
    dupTimers.current.delete(key);
    identityRequests.current.delete(key);
    fitRequests.current.delete(key);
  };

  const removeRow = (key: string) => {
    invalidateRowChecks(key);
    setRows((rs) => updateBatchDuplicates(rs.filter((r) => r.key !== key)));
  };

  const evaluateRowFit = async (key: string, cv: ExtractedCv, vacancyId: string | null, candidateId?: string) => {
    patch(key, { fitPending: Boolean(vacancyId), roleFit: null });
    if (!vacancyId) {
      fitRequests.current.delete(key);
      return;
    }
    const request = Symbol();
    fitRequests.current.set(key, request);
    const result = await evaluateRoleFitOnServer(vacancyId, {
      ...(candidateId ? { candidateId } : {}),
      skills: cv.skills ?? [],
      certifications: cv.certifications ?? [],
      experienceYears: typeof cv.experienceYears === 'number' ? cv.experienceYears : null,
      ...(cv.rawText ? { rawText: cv.rawText.slice(0, 50000) } : {}),
    }).catch(() => null);
    if (fitRequests.current.get(key) !== request) return;
    fitRequests.current.delete(key);
    patch(key, { fitPending: false, roleFit: result && Array.isArray(result.criteria) ? result : null });
  };

  const runDuplicateAndFit = async (key: string, cv: ExtractedCv, vacancyId: string | null, file: File) => {
    invalidateRowChecks(key);
    const request = Symbol();
    identityRequests.current.set(key, request);
    patch(key, { identityCheck: 'pending', roleFit: null, fitPending: false });
    const email = cv.email?.trim();
    const phone = cv.phone?.trim();
    let dup: DuplicateCheckResult | null = null;
    try {
      if (email || phone) {
        dup = await duplicateCheck({
          ...(email ? { email } : {}),
          ...(phone ? { phone } : {}),
          ...(vacancyId ? { vacancyId } : {}),
        });
      }
    } catch {
      if (identityRequests.current.get(key) === request) {
        identityRequests.current.delete(key);
        patch(key, { identityCheck: 'failed' });
      }
      return;
    }
    if (identityRequests.current.get(key) !== request) return;
    identityRequests.current.delete(key);
    const stored = readStoredImportProgress(vacancyId || 'bank', file);
    const candidateId = stored?.candidateId ?? dup?.matches[0]?.candidateId;
    const decision: ImportDecision | undefined = dup?.identityConflict
      ? undefined
      : candidateId ? { kind: 'link', candidateId } : { kind: 'create' };
    patch(key, {
      dup,
      decision,
      identityCheck: undefined,
      ...(stored ? { partial: stored } : {}),
    });
    if (!dup?.identityConflict) await evaluateRowFit(key, cv, vacancyId, candidateId);
  };

  const readRow = async (key: string, file: File) => {
    try {
      const rawCv = await parseCv(file);
      const normalizedSkills = rawCv.skills?.length
        ? Array.from(
            new Map(
              rawCv.skills
                .map((s) => formatSkillLabel(s))
                .filter(Boolean)
                .map((s) => [s.toLowerCase(), s]),
            ).values(),
          )
        : rawCv.skills;
      const cv: ExtractedCv = normalizedSkills ? { ...rawCv, skills: normalizedSkills } : rawCv;
      const named = Boolean(cv.firstName || cv.lastName || cv.email || cv.phone);
      if (!named && !cv.rawText?.trim()) {
        patch(key, { status: 'unreadable', problem: 'No readable text. Replace the file or enter details manually with this CV attached.' });
        return;
      }
      const rowVacancy = selectedVacancyId || null;
      patch(key, {
        status: 'ready',
        manualEntry: false,
        cv,
        identityCheck: 'pending',
        source: batchSource || '',
        referrerName: batchReferrer || '',
        decisionChoice: rowVacancy ? 'proceed_to_screening' : 'bank_only',
        problem: undefined,
      });
      await runDuplicateAndFit(key, cv, rowVacancy, file);
    } catch (e) {
      const unreadable = e instanceof ApiError && e.code === 'FILE_INVALID';
      patch(key, {
        status: unreadable ? 'unreadable' : 'failed',
        problem: errorMessage(e, 'CV processing failed. Please retry.'),
      });
    }
  };

  const recheckDuplicate = async (key: string, cv: ExtractedCv, explicitVacancyId?: string | null) => {
    const row = rows.find((r) => r.key === key);
    if (!row) return;
    const vacancyId = explicitVacancyId !== undefined ? explicitVacancyId : (row.targetVacancyId || selectedVacancyId || null);
    await runDuplicateAndFit(key, cv, vacancyId, row.file);
  };

  const scheduleContactRecheck = (key: string, nextCv: ExtractedCv) => {
    invalidateRowChecks(key);
    patch(key, { identityCheck: 'pending', fitPending: false });
    const id = window.setTimeout(() => {
      dupTimers.current.delete(key);
      void recheckDuplicate(key, nextCv);
    }, 300);
    dupTimers.current.set(key, id);
  };

  const handleVacancySelectionChange = (nextVacancyId: string) => {
    setSelectedVacancyId(nextVacancyId);
    for (const r of rows) {
      if (r.status === 'ready' && r.cv) {
        const nextChoice: DecisionChoice = nextVacancyId
          ? (r.decisionChoice === 'bank_only' || !r.decisionChoice ? 'proceed_to_screening' : r.decisionChoice)
          : 'bank_only';
        patch(r.key, { targetVacancyId: nextVacancyId || undefined, decisionChoice: nextChoice });
        void recheckDuplicate(r.key, r.cv, nextVacancyId || null);
      }
    }
  };

  const add = (files: FileList | null) => {
    if (!files?.length) return;
    setSummary(null);
    const fresh: Row[] = [...files].map((file, i) => ({
      key: `${Date.now()}-${i}-${file.name}`,
      file,
      status: 'parsing' as RowStatus,
      source: batchSource || '',
      referrerName: batchReferrer || '',
      decisionChoice: selectedVacancyId ? 'proceed_to_screening' : 'bank_only',
    }));
    setRows((rs) => [...rs, ...fresh]);
    for (const row of fresh) {
      const problem = cvFileProblem(row.file);
      if (problem) {
        patch(row.key, { status: 'invalid', problem });
        continue;
      }
      void readRow(row.key, row.file);
    }
  };

  const replaceRowFile = (key: string, nextFile: File | null) => {
    if (!nextFile) return;
    invalidateRowChecks(key);
    const reset = { cv: undefined, dup: null, roleFit: null, partial: undefined, identityCheck: undefined, fitPending: false };
    const problem = cvFileProblem(nextFile);
    if (problem) {
      patch(key, { file: nextFile, status: 'invalid', problem, ...reset });
      return;
    }
    patch(key, { file: nextFile, status: 'parsing', problem: undefined, ...reset });
    void readRow(key, nextFile);
  };

  const enterManuallyWithFile = (key: string) => {
    const row = rows.find((item) => item.key === key);
    if (!row) return;
    const seeded = splitName({}, row.file.name);
    const cv: ExtractedCv = {
      firstName: seeded.firstName === 'Unknown' ? '' : seeded.firstName,
      lastName: seeded.lastName === '-' ? '' : seeded.lastName,
      skills: [],
      certifications: [],
      workHistory: [],
      educationHistory: [],
    };
    patch(key, {
      status: 'ready',
      manualEntry: true,
      problem: undefined,
      cv,
      dup: null,
      decision: { kind: 'create' },
      source: row.source || batchSource || '',
      referrerName: row.referrerName || batchReferrer || '',
      decisionChoice: (row.targetVacancyId || selectedVacancyId) ? 'proceed_to_screening' : 'bank_only',
    });
  };

  const retryRow = (key: string) => {
    const row = rows.find((item) => item.key === key);
    if (!row) return;
    if (row.status === 'unreadable' || (row.status === 'failed' && !row.cv)) {
      patch(key, { status: 'parsing', problem: undefined });
      void readRow(key, row.file);
      return;
    }
    if (row.status === 'failed' && row.cv) {
      void commitBatch([row]);
    }
  };

  const applyBatchSource = (nextSource: string, nextReferrer?: string) => {
    setBatchSource(nextSource);
    if (nextReferrer !== undefined) setBatchReferrer(nextReferrer);
    setRows((rs) =>
      rs.map((r) =>
        r.status === 'ready' || r.status === 'parsing'
          ? {
              ...r,
              source: nextSource,
              referrerName: isReferralSource(nextSource) ? (nextReferrer ?? r.referrerName ?? batchReferrer) : '',
            }
          : r,
      ),
    );
  };

  const readyRows = rows.filter((r) => r.status === 'ready');
  const savableRows = readyRows.filter((r) => {
    const effVac = r.targetVacancyId || selectedVacancyId || null;
    return !rowBlockingReason(r, effVac);
  });
  const blockedReadyRows = readyRows.filter((r) => {
    const effVac = r.targetVacancyId || selectedVacancyId || null;
    return Boolean(rowBlockingReason(r, effVac));
  });
  const failedRows = rows.filter((r) => r.status === 'failed' && r.cv);
  const parsing = rows.some((r) => r.status === 'parsing');
  const doneRows = rows.filter((r) => r.status === 'done');
  const inProgressCount = rows.filter((r) => r.status === 'parsing' || r.status === 'importing' || r.identityCheck === 'pending').length;
  const issueCount = blockedReadyRows.filter((r) => r.identityCheck !== 'pending').length
    + rows.filter((r) => r.status === 'unreadable' || r.status === 'invalid' || r.status === 'failed').length;

  const screeningQueueIds = useMemo(
    () =>
      doneRows
        .filter((r) => r.savedResult?.action === 'proceed_to_screening' && r.savedResult.applicationId && !r.savedResult.alreadyOnJob)
        .map((r) => r.savedResult!.applicationId!),
    [doneRows],
  );

  const requestClose = () => {
    if (busy) return;
    if (readyRows.length === 0 && failedRows.length === 0) {
      onClose();
      return;
    }
    setConfirmDiscardOpen(true);
  };

  const commitBatch = async (targetList: Row[]) => {
    if (!targetList.length) return;
    setBusy(true);
    let ok = 0;
    let linked = 0;
    let failed = 0;
    let already = 0;

    for (const r of targetList) {
      const effVac = r.targetVacancyId || selectedVacancyId || null;
      const choice: DecisionChoice = effVac ? (r.decisionChoice ?? 'proceed_to_screening') : 'bank_only';
      const workflowDecision: IntakeWorkflowDecision =
        choice === 'request_information'
          ? { action: 'request_information', infoNote: r.infoNote?.trim() || '', ...(r.followUpDate ? { followUpDate: r.followUpDate } : {}) }
          : choice === 'stop_with_reason'
            ? { action: 'stop_with_reason', rejectionReason: r.rejectionReason || '', ...(r.rejectionNote?.trim() ? { rejectionNote: r.rejectionNote.trim() } : {}) }
            : choice === 'bank_only'
              ? { action: 'bank_only' }
              : { action: 'proceed_to_screening' };

      patch(r.key, { status: 'importing' });
      try {
        const res = await commitIntakeRow({
          vacancyId: effVac,
          file: r.file,
          cv: r.cv ?? {},
          decision: r.decision ?? { kind: 'create' },
          workflowDecision,
          source: r.source?.trim() || batchSource.trim() || 'CV import',
          referrerName: r.referrerName?.trim() || batchReferrer.trim() || undefined,
          recruiterEvidence: r.recruiterEvidence,
          resume: r.partial,
        });

        if (res.alreadyOnJob) {
          already += 1;
          patch(r.key, {
            status: 'done',
            link: res.link,
            onJob: { applicationId: res.applicationId },
            savedResult: { candidateId: res.candidateId, applicationId: res.applicationId, action: choice, alreadyOnJob: true },
            partial: undefined,
            problem: undefined,
          });
          continue;
        }
        ok += 1;
        if (r.decision?.kind === 'link') linked += 1;
        patch(r.key, {
          status: 'done',
          link: res.link,
          onJob: undefined,
          savedResult: { candidateId: res.candidateId, applicationId: res.applicationId, action: choice, alreadyOnJob: false },
          partial: undefined,
          problem: undefined,
        });
      } catch (e) {
        const partial = (e as { partialImport?: PartialImportProgress } | null)?.partialImport;
        if (partial?.candidateId) {
          failed += 1;
          patch(r.key, {
            status: 'failed',
            decision: { kind: 'link', candidateId: partial.candidateId },
            partial,
            ...(partial.applicationId ? { onJob: { applicationId: partial.applicationId } } : {}),
            problem: errorMessage(e, 'Partial save interrupted — retry remaining steps safely.'),
          });
          continue;
        }
        const found = await existingPerson(e, { email: r.cv?.email, phone: r.cv?.phone });
        if (found !== undefined) {
          const dup: DuplicateCheckResult | null = found && candidateExistsDetails(e)
            ? {
                normalized: { email: null, phone: null },
                isDuplicate: true,
                matches: [{ candidateId: found.candidateId, candidateCode: found.candidateCode ?? '', name: found.name ?? found.candidateCode ?? 'the existing person', status: 'Active', matchedBy: [] }],
              }
            : await duplicateCheck({
                ...(r.cv?.email ? { email: r.cv.email } : {}),
                ...(r.cv?.phone ? { phone: r.cv.phone } : {}),
                ...(effVac ? { vacancyId: effVac } : {}),
              }).catch(() => null);
          failed += 1;
          patch(
            r.key,
            found
              ? { status: 'ready', dup: dup ?? r.dup, decision: { kind: 'link', candidateId: found.candidateId }, existing: found, problem: undefined }
              : { status: 'failed', problem: 'This person is already in the bank. Re-check duplicates before saving.' },
          );
          continue;
        }
        failed += 1;
        patch(r.key, { status: 'failed', problem: errorMessage(e, 'Save failed.') });
      }
    }

    setBusy(false);
    setSummary(
      `${ok} saved${linked ? ` (${linked} reused from candidate bank)` : ''}${already ? ` · ${already} already on this vacancy` : ''}${failed ? ` · ${failed} failed` : ''}.`,
    );
    if (ok > 0) onImported?.();
  };

  const content = (
    <div className="rf2-jimp">
      {/* Vacancy picker (when opened from Candidates without preselected vacancy) */}
      {!initialJob ? (
        <div className="rf2-jimp__criteria">
          <div className="rf2-jimp__criteria-head">
            <h3 className="rf2-jimp__criteria-title">
              <Briefcase aria-hidden="true" />
              <span>Target Vacancy (optional — choose now or after reviewing CVs)</span>
            </h3>
          </div>
          <SelectV2
            label="Target job"
            value={selectedVacancyId}
            disabled={parsing || busy}
            onChange={(e) => handleVacancySelectionChange(e.target.value)}
          >
            <option value="">Save to Candidate Bank only (no vacancy)</option>
            {openJobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.title} ({'code' in j ? j.code : j.id}{j.site ? ` · ${j.site}` : ''})
              </option>
            ))}
          </SelectV2>
        </div>
      ) : null}

      {/* Target Vacancy Requirements Panel */}
      {activeJobDetail ? (
        <div className="rf2-jimp__criteria">
          <div className="rf2-jimp__criteria-head">
            <h3 className="rf2-jimp__criteria-title">
              <Briefcase aria-hidden="true" />
              <span>Vacancy Requirements · {jobTitle(activeJobDetail)}</span>
            </h3>
            <span className="rf2-jimp__criteria-meta">
              {[activeJobDetail.vacancyCode, activeJobDetail.branch?.name, jobCriteria.minExperienceYears > 0 ? `${jobCriteria.minExperienceYears}+ yrs exp` : null]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </div>
          <div className="rf2-intake__criteria-grid">
            <div>
              <p className="rf2-intake__fit-col-title">Required skills</p>
              {jobCriteria.requiredSkills.length > 0 ? (
                <div className="rf2-jimp__criteria-chips">
                  {jobCriteria.requiredSkills.map((skill) => (
                    <span key={skill} className="rf2-jimp__req-chip">{skill}</span>
                  ))}
                </div>
              ) : (
                <span className="rf2-jimp__criteria-meta">Not specified on vacancy</span>
              )}
            </div>
            <div>
              <p className="rf2-intake__fit-col-title">Preferred skills</p>
              {jobCriteria.niceToHaveSkills.length > 0 ? (
                <div className="rf2-jimp__criteria-chips">
                  {jobCriteria.niceToHaveSkills.map((skill) => (
                    <span key={skill} className="rf2-jimp__req-chip">{skill}</span>
                  ))}
                </div>
              ) : (
                <span className="rf2-jimp__criteria-meta">None listed</span>
              )}
            </div>
            <div>
              <p className="rf2-intake__fit-col-title">Certifications / Experience</p>
              <span className="rf2-jimp__criteria-meta">
                {jobCriteria.minExperienceYears > 0 ? `${jobCriteria.minExperienceYears}+ years` : 'Experience not specified'}
                {jobCriteria.requiredCertifications.length > 0 ? ` · Certs: ${jobCriteria.requiredCertifications.join(', ')}` : ''}
              </span>
            </div>
          </div>
        </div>
      ) : null}

      {/* Drag & Drop CV Extraction Zone */}
      <div
        className="rf2-jimp__drop"
        data-dragging={dragging ? 'true' : 'false'}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          add(e.dataTransfer.files);
        }}
      >
        <span className="rf2-jimp__drop-icon" aria-hidden="true">
          <Upload />
        </span>
        <label htmlFor="cv-files" className="rf2-jimp__drop-label">
          Drop CVs or <span className="rf2-link">select files</span>
        </label>
        <input
          id="cv-files"
          ref={input}
          className="rf2-sr-only"
          type="file"
          multiple
          accept=".pdf,.doc,.docx"
          onChange={(e) => {
            add(e.target.files);
            e.target.value = '';
          }}
        />
        <p className="rf2-jtable__sub">
          Upload single or batch PDF/Word CVs (up to 10 MB each). Each row runs extraction, duplicate check, role fit, and decision before saving.
        </p>
      </div>

      {rows.length > 0 ? (
        <>
          <p className="rf2-jimp__batch-status" role="status" aria-label="CV batch progress">
            <strong>{rows.length} {rows.length === 1 ? 'CV' : 'CVs'}</strong>
            <span>{savableRows.length} ready to save</span>
            {inProgressCount ? <span>{inProgressCount} processing</span> : null}
            {issueCount ? <span>{issueCount} need attention</span> : null}
            {doneRows.length ? <span>{doneRows.length} saved</span> : null}
          </p>
          <div className="rf2-jimp__queue-bar">
            <SelectV2
              label="Batch source"
              fieldClassName="rf2-sr-label"
              value={batchSource}
              disabled={parsing || busy}
              onChange={(e) => applyBatchSource(e.target.value)}
            >
              <option value="">Set batch source…</option>
              {sources.map((s) => <option key={s} value={s}>{s}</option>)}
            </SelectV2>
            {isReferralSource(batchSource) ? (
              <InputV2
                label="Batch referrer"
                fieldClassName="rf2-sr-label"
                placeholder="Referrer name"
                value={batchReferrer}
                disabled={parsing || busy}
                onChange={(e) => applyBatchSource(batchSource, e.target.value)}
              />
            ) : null}
          </div>
        </>
      ) : null}

      {rows.length ? (
        <ul className="rf2-imports" aria-label="CVs">
          {rows.map((r) => (
            <ImportRow
              key={r.key}
              row={r}
              effectiveVacancyId={r.targetVacancyId || selectedVacancyId || null}
              sources={sources}
              rejectReasonsList={rejectReasonsList}
              busy={busy}
              onDecide={(d) => patch(r.key, { decision: d })}
              onPatchRow={(p) => patch(r.key, p)}
              onUpdateCv={(nextCv, contactChanged) => {
                patch(r.key, { cv: nextCv });
                if (contactChanged) {
                  scheduleContactRecheck(r.key, nextCv);
                } else {
                  void evaluateRowFit(r.key, nextCv, r.targetVacancyId || selectedVacancyId || null, r.decision?.kind === 'link' ? r.decision.candidateId : undefined);
                }
              }}
              onRecheckDup={(nextCv) => void recheckDuplicate(r.key, nextCv)}
              onReplaceFile={(file) => replaceRowFile(r.key, file)}
              onEnterManual={() => enterManuallyWithFile(r.key)}
              onRetry={() => retryRow(r.key)}
              onRemove={() => removeRow(r.key)}
            />
          ))}
        </ul>
      ) : null}

      {/* Pre-save Batch Preview */}
      {readyRows.length > 0 ? (
        <section className="rf2-intake__preview" aria-label="Batch save preview">
          <h3 className="rf2-intake__fit-col-title">
            Batch preview · {savableRows.length} will be saved{blockedReadyRows.length ? ` · ${blockedReadyRows.length} blocked` : ''}
          </h3>
          {savableRows.length > 0 ? (
            <ul className="rf2-intake__preview-list">
              {savableRows.map((r) => {
                const n = r.cv ? splitName(r.cv, r.file.name) : { firstName: r.file.name, lastName: '' };
                const effVac = r.targetVacancyId || selectedVacancyId || null;
                const choice: DecisionChoice = effVac ? (r.decisionChoice ?? 'proceed_to_screening') : 'bank_only';
                const actionLabel = choice === 'proceed_to_screening'
                  ? 'Proceed to Screening'
                  : choice === 'request_information'
                    ? 'Request Information'
                    : choice === 'stop_with_reason'
                      ? `Stop (${r.rejectionReason})`
                      : 'Save to Bank only';
                return (
                  <li key={`prev-${r.key}`}>
                    <strong>{`${n.firstName} ${n.lastName}`.trim()}</strong> · {r.decision?.kind === 'link' ? 'Reuse bank candidate' : 'New candidate'} · Source: {r.source} · {actionLabel}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="rf2-jtable__sub">No rows are ready to save yet. Resolve the required fields or conflicts below.</p>
          )}
          {blockedReadyRows.length > 0 ? (
            <ul className="rf2-intake__preview-list" aria-label="Blocked rows">
              {blockedReadyRows.map((r) => {
                const effVac = r.targetVacancyId || selectedVacancyId || null;
                return (
                  <li key={`blk-${r.key}`}>
                    <strong>{r.file.name}</strong> (blocked): {rowBlockingReason(r, effVac)}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>
      ) : null}

      {/* Post-save Screening Queue CTA */}
      {screeningQueueIds.length > 0 ? (
        <div className="rf2-inline-note" data-tone="success" role="status">
          <Play aria-hidden="true" />{' '}
          <span>
            {screeningQueueIds.length === 1
              ? 'Candidate saved and ready for screening.'
              : `${screeningQueueIds.length} candidates saved for screening.`}
          </span>{' '}
          <Link
            className="rf2-btn rf2-btn--primary rf2-btn--sm"
            to={withReturnTo(
              `/applications/${encodeURIComponent(screeningQueueIds[0]!)}/screening${screeningQueueIds.length > 1 ? `?queue=${encodeURIComponent(screeningQueueIds.join(','))}` : ''}`,
              pageReturn,
            )}
          >
            {screeningQueueIds.length > 1 ? `Start screening queue (1 of ${screeningQueueIds.length})` : 'Open screening form'} <ArrowRight aria-hidden="true" />
          </Link>
        </div>
      ) : null}

      {summary ? <p className="rf2-inline-note" role="status">{summary}</p> : null}

      {mode === 'page' ? (
        <div className="rf2-req__foot">
          <ButtonV2 kind="secondary" disabled={busy} onClick={requestClose}>
            {doneRows.length > 0 && readyRows.length === 0 ? 'Done' : 'Cancel'}
          </ButtonV2>
          {failedRows.length > 0 ? (
            <ButtonV2 kind="secondary" icon={<RefreshCw />} disabled={busy} onClick={() => void commitBatch(failedRows)}>
              Retry {failedRows.length} failed
            </ButtonV2>
          ) : null}
          <ButtonV2 icon={<Upload />} loading={busy} disabled={!savableRows.length || parsing} onClick={() => void commitBatch(savableRows)}>
            {`Confirm & save (${savableRows.length})`}
          </ButtonV2>
        </div>
      ) : null}
    </div>
  );

  const discardDialog = (
    <DiscardChangesDialog
      open={confirmDiscardOpen}
      body="You have parsed CVs ready to save. If you leave now, these unsaved items will be discarded."
      onKeepEditing={() => setConfirmDiscardOpen(false)}
      onDiscard={() => {
        setConfirmDiscardOpen(false);
        onClose();
      }}
    />
  );

  if (mode === 'page') {
    return (
      <>
        {content}
        {discardDialog}
      </>
    );
  }

  return (
    <>
      <DrawerV2
        open
        onClose={requestClose}
        kicker={activeJobDetail ? `Import CVs · ${jobTitle(activeJobDetail)}` : 'CV Intake'}
        title="CV Intake & First Decision"
        subtitle="Extract CV details, verify duplicates, review role fit, and record first decisions before saving."
        primaryAction={
          <ButtonV2 icon={<Upload />} loading={busy} disabled={!savableRows.length || parsing} onClick={() => void commitBatch(savableRows)}>
            {`Confirm & save (${savableRows.length})`}
          </ButtonV2>
        }
        secondaryAction={<ButtonV2 kind="secondary" onClick={requestClose}>Cancel</ButtonV2>}
      >
        {content}
      </DrawerV2>
      {discardDialog}
    </>
  );
}

/** E11 Import CVs drawer wrapper (preserved for deep links at ?drawer=import). */
export function ImportCvsDrawer({
  job,
  onClose,
  onDone,
  onImported,
}: {
  job: JobDetail;
  onClose: () => void;
  onDone: () => void;
  onImported?: () => void;
}) {
  return <CvUploadCore job={job} mode="drawer" onClose={onClose} onDone={onDone} onImported={onImported} />;
}

function ImportRow({
  row,
  effectiveVacancyId,
  sources,
  rejectReasonsList,
  busy,
  onDecide,
  onPatchRow,
  onUpdateCv,
  onRecheckDup,
  onReplaceFile,
  onEnterManual,
  onRetry,
  onRemove,
}: {
  row: Row;
  effectiveVacancyId: string | null;
  sources: string[];
  rejectReasonsList: string[];
  busy: boolean;
  onDecide: (d: ImportDecision) => void;
  onPatchRow: (p: Partial<Row>) => void;
  onUpdateCv: (cv: ExtractedCv, contactChanged: boolean) => void;
  onRecheckDup: (cv: ExtractedCv) => void;
  onReplaceFile: (file: File | null) => void;
  onEnterManual: () => void;
  onRetry: () => void;
  onRemove: () => void;
}) {
  const pageReturn = usePageReturn();
  const [editing, setEditing] = useState(Boolean(row.manualEntry));
  const [newSkill, setNewSkill] = useState('');
  const [newSkillSource, setNewSkillSource] = useState('Recruiter CV review');
  const [newSkillSnippet, setNewSkillSnippet] = useState('');
  const [newCert, setNewCert] = useState('');
  const replaceInputRef = useRef<HTMLInputElement>(null);

  const existingAppMatch = effectiveVacancyId
    ? row.dup?.matches.find((m) => m.existingApplication)
    : undefined;

  const chip = {
    parsing: <StatusChip tone="neutral" label="Reading…" />,
    ready: row.dup?.identityConflict
      ? <StatusChip tone="danger" label="Identity conflict" />
      : existingAppMatch
        ? <StatusChip tone="warning" label="Already on job" />
        : row.dup?.isDuplicate
          ? <StatusChip tone="warning" label="Bank match" />
          : row.manualEntry
            ? <StatusChip tone="info" label="Manual entry (CV attached)" />
            : <StatusChip tone="success" label="Parsed" />,
    unreadable: <StatusChip tone="danger" label="Unreadable" />,
    invalid: <StatusChip tone="danger" label="Not accepted" />,
    importing: <StatusChip tone="neutral" label="Saving…" />,
    done: <StatusChip tone="success" label={row.decision?.kind === 'link' ? 'Linked' : 'Saved'} />,
    failed: <StatusChip tone="danger" label="Failed" />,
  }[row.status];

  const name = row.cv ? splitName(row.cv, row.file.name) : null;
  const group = `dup-${row.key}`;
  const decisionGroup = `act-${row.key}`;
  const blocker = rowBlockingReason(row, effectiveVacancyId);
  let nextAction: string | null = null;
  if (row.status === 'ready') {
    if (row.identityCheck === 'pending') nextAction = 'Checking identity';
    else if (row.identityCheck === 'failed' || row.dup?.identityConflict || row.batchDuplicate) nextAction = 'Resolve identity';
    else if (existingAppMatch) nextAction = 'Review existing application';
    else if (blocker) nextAction = 'Complete intake details';
    else nextAction = 'Ready to save';
  }
  const roleFit = row.roleFit ?? null;
  const activeChoice: DecisionChoice = effectiveVacancyId ? (row.decisionChoice ?? 'proceed_to_screening') : 'bank_only';

  const updateField = (patchCv: Partial<ExtractedCv>, contactChanged = false) => {
    if (!row.cv) return;
    onUpdateCv({ ...row.cv, ...patchCv }, contactChanged);
  };

  const addSkillWithEvidence = () => {
    if (!row.cv) return;
    const incoming = parseSkillInput(newSkill);
    if (incoming.length === 0) return;
    const sourceLabel = newSkillSource.trim() || 'Recruiter CV review';
    const snippet = newSkillSnippet.trim() || `Confirmed during CV intake review (${sourceLabel})`;
    const current = row.cv.skills ?? [];
    const existingKeys = new Set(current.map((s) => s.toLowerCase()));
    const next = [...current];
    const nextEvidence = [...(row.recruiterEvidence ?? [])];
    for (const item of incoming) {
      if (!existingKeys.has(item.toLowerCase())) {
        existingKeys.add(item.toLowerCase());
        next.push(item);
      }
      nextEvidence.push({ skillName: item, sourceLabel, snippet });
    }
    onPatchRow({ recruiterEvidence: nextEvidence });
    onUpdateCv({ ...row.cv, skills: next }, false);
    setNewSkill('');
    setNewSkillSnippet('');
  };

  const removeSkill = (skill: string) => {
    if (!row.cv) return;
    onUpdateCv({ ...row.cv, skills: (row.cv.skills ?? []).filter((s) => s !== skill) }, false);
  };

  const addCertification = () => {
    if (!row.cv) return;
    const clean = newCert.trim();
    if (!clean) return;
    const current = row.cv.certifications ?? [];
    if (!current.some((c) => c.toLowerCase() === clean.toLowerCase())) {
      onUpdateCv({ ...row.cv, certifications: [...current, clean] }, false);
    }
    setNewCert('');
  };

  const removeCertification = (cert: string) => {
    if (!row.cv) return;
    onUpdateCv({ ...row.cv, certifications: (row.cv.certifications ?? []).filter((c) => c !== cert) }, false);
  };

  const addWorkItem = () => {
    if (!row.cv) return;
    const list = row.cv.workHistory ?? [];
    updateField({ workHistory: [...list, { jobTitle: '', organization: '', startDate: '', endDate: '' }] });
  };

  const updateWorkItem = (index: number, patchItem: { jobTitle?: string; organization?: string; startDate?: string; endDate?: string }) => {
    if (!row.cv) return;
    const list = [...(row.cv.workHistory ?? [])];
    list[index] = { ...(list[index] ?? {}), ...patchItem };
    updateField({ workHistory: list });
  };

  const removeWorkItem = (index: number) => {
    if (!row.cv) return;
    const list = (row.cv.workHistory ?? []).filter((_, idx) => idx !== index);
    updateField({ workHistory: list });
  };

  const addEducationItem = () => {
    if (!row.cv) return;
    const list = row.cv.educationHistory ?? [];
    updateField({ educationHistory: [...list, { degree: '', major: '', organization: '' }] });
  };

  const updateEducationItem = (index: number, patchItem: { degree?: string; major?: string; organization?: string }) => {
    if (!row.cv) return;
    const list = [...(row.cv.educationHistory ?? [])];
    list[index] = { ...(list[index] ?? {}), ...patchItem };
    updateField({ educationHistory: list });
  };

  const removeEducationItem = (index: number) => {
    if (!row.cv) return;
    const list = (row.cv.educationHistory ?? []).filter((_, idx) => idx !== index);
    updateField({ educationHistory: list });
  };

  const refreshDomain = () => {
    if (!row.cv) return;
    const detection = detectClinicalDomain(
      row.cv.skills ?? [],
      row.cv.title,
      row.cv.certifications,
      row.cv.rawText,
      row.cv.experienceYears ?? 0,
    );
    onUpdateCv({ ...row.cv, clinicalDomain: detection.domain, subspecialties: detection.subspecialties }, false);
  };

  const criteria = Array.isArray(roleFit?.criteria) ? roleFit.criteria : [];
  const evidenceFound = criteria.filter((c) => c.status === 'evidence_found');
  const confirmationNeeded = criteria.filter((c) => c.status === 'confirmation_needed');
  const missingReqs = criteria.filter((c) => c.status === 'missing');

  return (
    <li className="rf2-imports__row rf2-jimp__card" aria-busy={row.status === 'parsing' || row.status === 'importing' || undefined}>
      <div className="rf2-jimp__card-head">
        <span className="rf2-imports__file">
          <FileText aria-hidden="true" />
          <strong>{row.file.name}</strong>
        </span>
        <div className="rf2-jimp__card-badges">
          {row.status === 'ready' && row.cv?.parsingQuality ? (
            <StatusChip
              tone="info"
              label={`${row.cv.parsingQuality} quality${row.cv.parserSource ? ` · ${row.cv.parserSource === 'affinda' ? 'ATS engine' : 'Local extractor'}` : ''}`}
            />
          ) : null}
          {chip}
        </div>
      </div>
      {nextAction ? <p className="rf2-intake__row-progress" role="status">{nextAction}</p> : null}
      {row.identityCheck === 'failed' && row.cv ? (
        <div className="rf2-jimp__row-tools">
          <ButtonV2 kind="secondary" size="sm" icon={<RefreshCw />} onClick={() => onRecheckDup(row.cv!)}>
            Recheck identity
          </ButtonV2>
        </div>
      ) : null}

      {row.problem ? (
        <p className="rf2-imports__problem" role={row.status === 'failed' ? 'alert' : undefined}>
          <CircleX aria-hidden="true" /> {row.problem}
        </p>
      ) : null}

      {/* Unreadable or Failed Recovery Actions */}
      {row.status === 'unreadable' || row.status === 'invalid' || row.status === 'failed' ? (
        <div className="rf2-imports__actions">
          <input
            ref={replaceInputRef}
            type="file"
            accept=".pdf,.doc,.docx"
            className="rf2-sr-only"
            aria-label={`Replace file for ${row.file.name}`}
            onChange={(e) => {
              onReplaceFile(e.target.files?.[0] ?? null);
              e.target.value = '';
            }}
          />
          <ButtonV2 kind="secondary" size="sm" onClick={() => replaceInputRef.current?.click()}>Replace file</ButtonV2>
          {row.status === 'unreadable' ? (
            <ButtonV2 kind="secondary" size="sm" onClick={onEnterManual}>Enter details manually (keep CV)</ButtonV2>
          ) : null}
          <ButtonV2 kind="secondary" size="sm" onClick={onRetry}>Retry</ButtonV2>
          <ButtonV2 kind="tertiary" size="sm" onClick={onRemove}>Remove</ButtonV2>
          {row.status === 'failed' && row.partial ? (
            <div className="rf2-intake__substeps" role="status">
              <span>{row.partial.candidateId ? '✓ Candidate' : '○ Candidate'}</span>
              <span>{row.partial.applicationId ? '✓ Application' : '○ Application'}</span>
              <span>{row.partial.documentId ? '✓ CV attached' : '○ CV attached'}</span>
              <span>{row.partial.decisionApplied ? '✓ Decision saved' : '✗ Decision pending'}</span>
            </div>
          ) : null}
          {row.status === 'failed' && row.partial?.applicationId ? (
            <Link className="rf2-link" to={withReturnTo(`/applications/${encodeURIComponent(row.partial.applicationId)}`, pageReturn)}>
              Open file
            </Link>
          ) : null}
        </div>
      ) : null}

      {row.status === 'ready' && row.cv ? (
        <>
          {/* Step 1 Summary: Extracted Fields */}
          <dl className="rf2-imports__parsed">
            <div><dt>Name</dt><dd>{name ? `${name.firstName} ${name.lastName}`.trim() : '—'}</dd></div>
            {row.cv.title ? <div><dt>Current title</dt><dd>{row.cv.title}{row.cv.currentCompany ? `, ${row.cv.currentCompany}` : ''}</dd></div> : null}
            <div><dt>Email</dt><dd>{row.cv.email || 'Not found'}</dd></div>
            <div><dt>Phone</dt><dd>{row.cv.phone || 'Not found'}</dd></div>
            <div><dt>Experience</dt><dd>{typeof row.cv.experienceYears === 'number' ? `${row.cv.experienceYears} years` : 'Not recorded'}</dd></div>
            {row.cv.location ? <div><dt>Location</dt><dd>{row.cv.location}</dd></div> : null}
            {row.cv.workHistory?.length ? (
              <div>
                <dt>Work history</dt>
                <dd>{row.cv.workHistory.slice(0, 3).map((w) => [w.jobTitle, w.organization].filter(Boolean).join(' @ ')).filter(Boolean).join(' · ') || '—'}</dd>
              </div>
            ) : null}
            {row.cv.education || row.cv.educationHistory?.length ? (
              <div>
                <dt>Education</dt>
                <dd>
                  {row.cv.education || row.cv.educationHistory?.map((e) => [e.degree, e.major, e.organization].filter(Boolean).join(' · ')).filter(Boolean).join('; ')}
                </dd>
              </div>
            ) : null}
            {row.cv.certifications?.length ? (
              <div>
                <dt>Certifications</dt>
                <dd>
                  <span className="rf2-jimp__skill-pills">
                    {row.cv.certifications.map((cert) => (
                      <span key={cert} className="rf2-jimp__skill-pill">{cert}</span>
                    ))}
                  </span>
                </dd>
              </div>
            ) : null}
          </dl>

          {/* Row Action Controls */}
          <div className="rf2-jimp__row-tools">
            <ButtonV2 kind="secondary" size="sm" icon={<Pencil />} disabled={busy} onClick={() => setEditing((v) => !v)}>
              {editing ? 'Done editing' : 'Edit detected data'}
            </ButtonV2>
            <ButtonV2 kind="tertiary" size="sm" icon={<Trash2 />} disabled={busy} onClick={onRemove}>
              Remove
            </ButtonV2>
          </div>

          {/* Full Inline Editor */}
          {editing ? (
            <div className="rf2-jimp__edit-panel">
              <div className="rf2-intake__grid">
                <InputV2 label="First name" value={row.cv.firstName ?? ''} onChange={(e) => updateField({ firstName: e.target.value })} />
                <InputV2 label="Last name" value={row.cv.lastName ?? ''} onChange={(e) => updateField({ lastName: e.target.value })} />
                <InputV2 label="Email" type="email" value={row.cv.email ?? ''} onChange={(e) => updateField({ email: e.target.value }, true)} />
                <InputV2 label="Phone" type="tel" value={row.cv.phone ?? ''} onChange={(e) => updateField({ phone: e.target.value }, true)} />
                <InputV2 label="Location" value={row.cv.location ?? ''} onChange={(e) => updateField({ location: e.target.value })} />
                <InputV2 label="Current title" value={row.cv.title ?? ''} onChange={(e) => updateField({ title: e.target.value })} />
                <InputV2 label="Current company" value={row.cv.currentCompany ?? ''} onChange={(e) => updateField({ currentCompany: e.target.value })} />
                <InputV2
                  label="Experience (years)"
                  type="number"
                  min={0}
                  max={60}
                  value={row.cv.experienceYears ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    updateField({ experienceYears: raw === '' ? undefined : Math.max(0, Number(raw)) });
                  }}
                />
                <InputV2 label="Education summary" value={row.cv.education ?? ''} onChange={(e) => updateField({ education: e.target.value })} />
              </div>

              {/* Work History Editor */}
              <div className="rf2-skills-box">
                <div className="rf2-skills-box__head">
                  <span className="rf2-skills-box__title">Work history ({row.cv.workHistory?.length ?? 0})</span>
                  <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={addWorkItem}>Add role</ButtonV2>
                </div>
                {(row.cv.workHistory ?? []).map((w, idx) => (
                  <div key={`wh-${idx}`} className="rf2-intake__work-row">
                    <InputV2 label="Role" value={w.jobTitle ?? ''} onChange={(e) => updateWorkItem(idx, { jobTitle: e.target.value })} />
                    <InputV2 label="Organization" value={w.organization ?? ''} onChange={(e) => updateWorkItem(idx, { organization: e.target.value })} />
                    <InputV2 label="From" value={w.startDate ?? ''} placeholder="YYYY-MM" onChange={(e) => updateWorkItem(idx, { startDate: e.target.value })} />
                    <InputV2 label="To" value={w.endDate ?? ''} placeholder="Present" onChange={(e) => updateWorkItem(idx, { endDate: e.target.value })} />
                    <ButtonV2 kind="tertiary" size="sm" onClick={() => removeWorkItem(idx)}>Remove</ButtonV2>
                  </div>
                ))}
              </div>

              {/* Education History Editor */}
              <div className="rf2-skills-box">
                <div className="rf2-skills-box__head">
                  <span className="rf2-skills-box__title">Education entries ({row.cv.educationHistory?.length ?? 0})</span>
                  <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={addEducationItem}>Add education</ButtonV2>
                </div>
                {(row.cv.educationHistory ?? []).map((ed, idx) => (
                  <div key={`ed-${idx}`} className="rf2-intake__work-row">
                    <InputV2 label="Degree" value={ed.degree ?? ''} onChange={(e) => updateEducationItem(idx, { degree: e.target.value })} />
                    <InputV2 label="Major" value={ed.major ?? ''} onChange={(e) => updateEducationItem(idx, { major: e.target.value })} />
                    <InputV2 label="Institution" value={ed.organization ?? ''} onChange={(e) => updateEducationItem(idx, { organization: e.target.value })} />
                    <ButtonV2 kind="tertiary" size="sm" onClick={() => removeEducationItem(idx)}>Remove</ButtonV2>
                  </div>
                ))}
              </div>

              {/* Skills & Recruiter-Added Evidence Source */}
              <div className="rf2-skills-box">
                <div className="rf2-skills-box__head">
                  <span className="rf2-skills-box__title">
                    <Tags aria-hidden="true" />
                    <span>Skills &amp; evidence</span>
                    <span className="rf2-skills-box__count">{row.cv.skills?.length ?? 0}</span>
                  </span>
                </div>
                <div className="rf2-skills-box__well">
                  {row.cv.skills?.length ? row.cv.skills.map((skill) => {
                    const label = formatSkillLabel(skill);
                    return (
                      <span key={skill} className="rf2-intake__tag">
                        <span>{label}</span>
                        <button type="button" className="rf2-intake__tag-remove" aria-label={`Remove skill ${label}`} onClick={() => removeSkill(skill)}>
                          <X size={12} aria-hidden="true" />
                        </button>
                      </span>
                    );
                  }) : <p className="rf2-skills-box__empty">No skills recorded yet.</p>}
                </div>
                <div className="rf2-intake__grid">
                  <InputV2
                    label="Add skill"
                    value={newSkill}
                    onChange={(e) => setNewSkill(e.target.value)}
                    placeholder="e.g. ACLS, ICU"
                  />
                  <SelectV2 label="Evidence source" value={newSkillSource} onChange={(e) => setNewSkillSource(e.target.value)}>
                    <option value="Recruiter CV review">Recruiter CV review</option>
                    <option value="Candidate call">Candidate call</option>
                    <option value="Certificate attachment">Certificate attachment</option>
                    <option value="LinkedIn profile">LinkedIn profile</option>
                  </SelectV2>
                  <InputV2
                    label="Evidence note"
                    value={newSkillSnippet}
                    onChange={(e) => setNewSkillSnippet(e.target.value)}
                    placeholder="Where was this verified?"
                  />
                </div>
                <div className="rf2-jimp__row-tools">
                  <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={addSkillWithEvidence}>Add skill with evidence</ButtonV2>
                </div>
              </div>

              {/* Certifications Editor */}
              <div className="rf2-skills-box">
                <div className="rf2-skills-box__head">
                  <span className="rf2-skills-box__title">
                    <CircleCheck aria-hidden="true" />
                    <span>Certifications &amp; licences</span>
                    <span className="rf2-skills-box__count">{row.cv.certifications?.length ?? 0}</span>
                  </span>
                </div>
                <div className="rf2-skills-box__well">
                  {row.cv.certifications?.length ? row.cv.certifications.map((cert) => (
                    <span key={cert} className="rf2-intake__tag">
                      <span>{cert}</span>
                      <button type="button" className="rf2-intake__tag-remove" aria-label={`Remove certification ${cert}`} onClick={() => removeCertification(cert)}>
                        <X size={12} aria-hidden="true" />
                      </button>
                    </span>
                  )) : <p className="rf2-skills-box__empty">No certifications detected yet.</p>}
                </div>
                <div className="rf2-intake__tag-add">
                  <InputV2
                    label="Add certification"
                    value={newCert}
                    onChange={(e) => setNewCert(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCertification();
                      }
                    }}
                    placeholder="e.g. BLS — AHA (2025), SCFHS"
                  />
                  <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={addCertification}>
                    Add certification
                  </ButtonV2>
                </div>
              </div>

              <div className="rf2-jimp__row-tools">
                <ButtonV2 kind="secondary" size="sm" icon={<RefreshCw />} onClick={() => onRecheckDup(row.cv!)}>
                  Re-check duplicate
                </ButtonV2>
                <ButtonV2 kind="secondary" size="sm" icon={<RefreshCw />} onClick={refreshDomain}>
                  Refresh domain
                </ButtonV2>
              </div>
            </div>
          ) : null}

          {/* Step 2: Duplicate & Conflict Resolution */}
          {row.batchDuplicate ? (
            <p className="rf2-inline-note" data-tone="danger" role="alert">
              <ShieldAlert aria-hidden="true" /> Another queued file in this batch shares the same normalized email or phone. Edit contact info or remove the duplicate row.
            </p>
          ) : null}

          {!row.cv.email && !row.cv.phone ? (
            <p className="rf2-inline-note" data-tone="warning">
              <TriangleAlert aria-hidden="true" /> No email or phone in this CV. Add contact info to check duplicates, or save as a new person.
            </p>
          ) : null}

          {row.dup?.identityConflict && !row.identityCheck ? (
            <div className="rf2-inline-note" data-tone="danger" role="alert">
              <ShieldAlert aria-hidden="true" />{' '}
              <span>
                <strong>Conflicting identity:</strong> Email and phone belong to two different candidates in the bank (
                {row.dup.matches.map((m) => `${m.name} [${m.candidateCode}] via ${m.matchedBy.join(' & ')}`).join(' vs ')}
                ). Saving is blocked until you correct the contact fields and re-check.
              </span>
            </div>
          ) : null}

          {row.dup?.isDuplicate && !row.dup.identityConflict && !row.identityCheck ? (
            <fieldset className="rf2-dup" data-testid={!existingAppMatch ? 'candidate-exists' : undefined}>
              <legend className="rf2-dup__legend">
                <TriangleAlert aria-hidden="true" />{' '}
                {existingAppMatch
                  ? 'Candidate already has an application on this vacancy.'
                  : 'Already in the candidate bank. The existing candidate record will be reused.'}
              </legend>
              {row.dup.matches.map((m) => (
                <div key={m.candidateId} className="rf2-dup__opt">
                  <label className="rf2-dup__opt">
                    <input
                      type="radio"
                      name={group}
                      checked={row.decision?.kind === 'link' && row.decision.candidateId === m.candidateId}
                      onChange={() => onDecide({ kind: 'link', candidateId: m.candidateId })}
                    />
                    <span>
                      <Link2 aria-hidden="true" /> Reuse <strong>{m.name}</strong> ({m.candidateCode}{m.status !== 'Active' ? `, ${m.status}` : ''})
                      <span className="rf2-dup__why">
                        Evidence: {m.matchedBy.map((k) => `${MATCH_LABEL[k]} (${k === 'email' ? row.dup?.normalized.email : row.dup?.normalized.phone})`).join(' and ')}
                      </span>
                    </span>
                  </label>
                  {m.existingApplication ? (
                    <Link
                      className="rf2-link"
                      to={withReturnTo(`/applications/${encodeURIComponent(m.existingApplication.id)}`, pageReturn)}
                    >
                      Open existing application ({m.existingApplication.applicationCode} · {m.existingApplication.stage})
                    </Link>
                  ) : null}
                </div>
              ))}
            </fieldset>
          ) : null}

          {/* Step 3: Unified Role Fit Breakdown */}
          {row.fitPending ? <p className="rf2-jtable__sub" role="status">Checking role fit…</p> : null}
          {effectiveVacancyId && roleFit && !row.identityCheck ? (
            <div className="rf2-jimp__fit-box">
              <div className="rf2-jimp__fit-head">
                <span className="rf2-intake__section-title">
                  <Target aria-hidden="true" />
                  <span>Role Fit Evaluation</span>
                </span>
                <div className="rf2-jimp__card-badges">
                  {row.cv.clinicalDomain ? <StatusChip tone="neutral" label={row.cv.clinicalDomain} /> : null}
                  <StatusChip tone={fitBandTone(roleFit.fitBand)} label={roleFit.fitBand} />
                </div>
              </div>
              {roleFit.requirementsStatus === 'requirements_needed' ? (
                <p className="rf2-jtable__sub">Requirements needed on this vacancy before scoring role fit.</p>
              ) : (
                <div className="rf2-intake__fit-groups">
                  <div className="rf2-intake__fit-col">
                    <p className="rf2-intake__fit-col-title">Evidence found ({evidenceFound.length})</p>
                    {evidenceFound.length > 0 ? evidenceFound.map((c) => (
                      <span key={c.key} className="rf2-intake__kw" data-kind="match">✓ {c.label}</span>
                    )) : <span className="rf2-jtable__sub">None yet</span>}
                  </div>
                  <div className="rf2-intake__fit-col">
                    <p className="rf2-intake__fit-col-title">Confirmation needed ({confirmationNeeded.length})</p>
                    {confirmationNeeded.length > 0 ? confirmationNeeded.map((c) => (
                      <span key={c.key} className="rf2-intake__kw" title={c.detail}>? {c.label}</span>
                    )) : <span className="rf2-jtable__sub">None</span>}
                  </div>
                  <div className="rf2-intake__fit-col">
                    <p className="rf2-intake__fit-col-title">Missing requirements ({missingReqs.length})</p>
                    {missingReqs.length > 0 ? missingReqs.map((c) => (
                      <span key={c.key} className="rf2-intake__kw" data-kind="missing">− {c.label}</span>
                    )) : <span className="rf2-jtable__sub">None</span>}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {/* Step 4: Source, Referrer & Per-Candidate First Decision */}
          {!existingAppMatch && !row.dup?.identityConflict && !row.batchDuplicate ? (
            <div className="rf2-intake__decision-box">
              <div className="rf2-intake__grid">
                <SelectV2
                  label="Candidate source"
                  required
                  value={row.source ?? ''}
                  onChange={(e) => {
                    const nextSrc = e.target.value;
                    onPatchRow({ source: nextSrc, referrerName: isReferralSource(nextSrc) ? (row.referrerName ?? '') : '' });
                  }}
                >
                  <option value="">Select source…</option>
                  {sources.map((s) => <option key={s} value={s}>{s}</option>)}
                </SelectV2>
                {isReferralSource(row.source) ? (
                  <InputV2
                    label="Referrer name"
                    required
                    placeholder="Who referred this candidate?"
                    value={row.referrerName ?? ''}
                    onChange={(e) => onPatchRow({ referrerName: e.target.value })}
                  />
                ) : null}
              </div>

              {effectiveVacancyId ? (
                <>
                  <div className="rf2-intake__decision-radios" role="radiogroup" aria-label={`Decision for ${row.file.name}`}>
                    <label className="rf2-intake__decision-pill" data-selected={activeChoice === 'proceed_to_screening'}>
                      <input
                        type="radio"
                        name={decisionGroup}
                        checked={activeChoice === 'proceed_to_screening'}
                        onChange={() => onPatchRow({ decisionChoice: 'proceed_to_screening' })}
                      />
                      <span>Proceed to Screening</span>
                    </label>
                    <label className="rf2-intake__decision-pill" data-selected={activeChoice === 'request_information'}>
                      <input
                        type="radio"
                        name={decisionGroup}
                        checked={activeChoice === 'request_information'}
                        onChange={() => onPatchRow({ decisionChoice: 'request_information' })}
                      />
                      <span>Request Information</span>
                    </label>
                    <label className="rf2-intake__decision-pill" data-selected={activeChoice === 'stop_with_reason'}>
                      <input
                        type="radio"
                        name={decisionGroup}
                        checked={activeChoice === 'stop_with_reason'}
                        onChange={() => onPatchRow({ decisionChoice: 'stop_with_reason' })}
                      />
                      <span>Stop with Reason</span>
                    </label>
                  </div>

                  {activeChoice === 'request_information' ? (
                    <div className="rf2-intake__grid">
                      <InputV2
                        label="Information needed"
                        required
                        placeholder="e.g. Updated SCFHS license or expected salary"
                        value={row.infoNote ?? ''}
                        onChange={(e) => onPatchRow({ infoNote: e.target.value })}
                      />
                      <InputV2
                        label="Follow-up date (optional)"
                        type="date"
                        value={row.followUpDate ?? ''}
                        onChange={(e) => onPatchRow({ followUpDate: e.target.value })}
                      />
                    </div>
                  ) : null}

                  {activeChoice === 'stop_with_reason' ? (
                    <div className="rf2-intake__grid">
                      <SelectV2
                        label="Stop reason"
                        required
                        value={row.rejectionReason ?? ''}
                        onChange={(e) => onPatchRow({ rejectionReason: e.target.value })}
                      >
                        <option value="">Select reason…</option>
                        {rejectReasonsList.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
                      </SelectV2>
                      {needsReasonNote(row.rejectionReason ?? '') ? (
                        <InputV2
                          label="Reason details"
                          required
                          placeholder="Explain why (min 3 chars)"
                          value={row.rejectionNote ?? ''}
                          onChange={(e) => onPatchRow({ rejectionNote: e.target.value })}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="rf2-jtable__sub">Saving to Candidate Bank only (select a target vacancy above to assign immediately).</p>
              )}

              {blocker ? (
                <p className="rf2-jtable__sub" data-tone="warning">{blocker}</p>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}

      {/* Post-save Per-Row Outcome & Next Action */}
      {row.status === 'done' && row.savedResult ? (
        <div className="rf2-jimp__fit-box">
          {row.savedResult.alreadyOnJob ? (
            <p className="rf2-inline-note" data-tone="warning" role="note" data-testid="application-exists">
              <Link2 aria-hidden="true" /> Already on this vacancy.{' '}
              {row.savedResult.applicationId ? (
                <Link className="rf2-link" to={withReturnTo(`/applications/${encodeURIComponent(row.savedResult.applicationId)}`, pageReturn)}>
                  Open existing application
                </Link>
              ) : null}
            </p>
          ) : (
            <div className="rf2-jimp__row-tools">
              <p className="rf2-jtable__sub">
                <CircleCheck aria-hidden="true" />{' '}
                {row.savedResult.action === 'proceed_to_screening' && 'Saved — ready for Screening.'}
                {row.savedResult.action === 'request_information' && 'Saved — information request recorded.'}
                {row.savedResult.action === 'stop_with_reason' && 'Saved — stopped with reason.'}
                {row.savedResult.action === 'bank_only' && 'Saved to Candidate Bank.'}
                {row.link?.filled.length ? ` Filled: ${row.link.filled.map((f) => FIELD_LABEL[f] ?? f).join(', ')}.` : ''}
              </p>
              {row.savedResult.action === 'proceed_to_screening' && row.savedResult.applicationId ? (
                <Link
                  className="rf2-btn rf2-btn--primary rf2-btn--sm"
                  to={withReturnTo(`/applications/${encodeURIComponent(row.savedResult.applicationId)}/screening`, pageReturn)}
                >
                  Open screening form <ArrowRight aria-hidden="true" />
                </Link>
              ) : row.savedResult.applicationId ? (
                <Link
                  className="rf2-btn rf2-btn--secondary rf2-btn--sm"
                  to={withReturnTo(`/applications/${encodeURIComponent(row.savedResult.applicationId)}`, pageReturn)}
                >
                  Open application <ArrowRight aria-hidden="true" />
                </Link>
              ) : (
                <Link
                  className="rf2-btn rf2-btn--secondary rf2-btn--sm"
                  to={withReturnTo(`/candidates/${encodeURIComponent(row.savedResult.candidateId)}`, pageReturn)}
                >
                  Open candidate <ArrowRight aria-hidden="true" />
                </Link>
              )}
            </div>
          )}

          {row.link?.conflicts.length ? (
            <div className="rf2-conflicts" role="group" aria-label={`Not overwritten for ${row.file.name}`}>
              <p className="rf2-conflicts__title">
                <TriangleAlert aria-hidden="true" /> Not overwritten — bank keeps existing values:
              </p>
              <ul>
                {row.link.conflicts.map((c) => (
                  <li key={c.field}>
                    <strong>{FIELD_LABEL[c.field] ?? c.field}</strong>: bank “{c.existing}” · CV “{c.incoming}”
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
