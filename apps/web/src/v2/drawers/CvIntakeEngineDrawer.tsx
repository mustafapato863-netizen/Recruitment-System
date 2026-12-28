import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, CircleAlert, Upload, UserPlus } from 'lucide-react';
import type { ImportJobSummary, PaginatedResult, Vacancy } from '@recruitflow/contracts';
import {
  detectClinicalDomain,
  formatLanguageRating,
  generateAISummary,
  normalizeResumeSkills,
  parseLanguageRating,
  type LanguageRating,
} from '@recruitflow/validation';
import { ButtonV2, DrawerV2 } from '../../components/v2';
import { DiscardChangesDialog } from '../../components/v2/DiscardChangesDialog';
import { ApiError, getApi } from '../../api/client';
import { fetchVacancyList } from '../../utils/vacancyAccess';
import {
  cvFileProblem,
  duplicateCheck,
  evaluateRoleFitOnServer,
  fetchCandidateSources,
  isReferralSource,
  parseCv,
  saveValidatedCvIntake,
  splitName,
  type DuplicateCheckResult,
  type ExtractedCv,
  type ImportDecision,
  type IntakeWorkflowDecision,
  type RoleFitSummary,
  type ValidatedCvIntakeResult,
} from '../api/cvImport';
import { needsReasonNote, OTHER_NOTE_MIN, rejectionReasons } from '../api/applicationFile';
import { SYSTEM_REJECTION_REASONS } from '../api/gates';
import { fetchNationalities } from '../api/requisitions';
import { errorMessage } from '../api/jobs';
import { usePageReturn } from '../returnTarget';
import {
  DEFAULT_SOURCES,
  STEPS,
  hasValidEmail,
  hasValidPhone,
  scoreOpenVacancies,
  type DecisionChoice,
} from './cvIntakeHelpers';
import { CvIntakeUploadStep } from './CvIntakeUploadStep';
import { CvIntakeValidateStep } from './CvIntakeValidateStep';
import { CvIntakeResolveStep } from './CvIntakeResolveStep';
import { CvIntakeConfirmStep } from './CvIntakeConfirmStep';
import './cv-intake-drawer.css';

export interface CvIntakeEngineCoreProps {
  active?: boolean;
  mode?: 'drawer' | 'page';
  presentation?: 'drawer' | 'page';
  initialVacancyId?: string | null;
  initialCandidateId?: string | null;
  onClose: () => void;
  onCompleted?: (result: ValidatedCvIntakeResult) => void;
}

export interface CvIntakeEngineDrawerProps {
  open: boolean;
  presentation?: 'drawer' | 'page';
  initialVacancyId?: string | null;
  initialCandidateId?: string | null;
  onClose: () => void;
  onCompleted?: (result: ValidatedCvIntakeResult) => void;
}

export function CvIntakeEngineCore({
  active = true,
  mode = 'drawer',
  presentation = 'drawer',
  initialVacancyId,
  initialCandidateId,
  onClose,
  onCompleted,
}: CvIntakeEngineCoreProps) {
  const pageReturn = usePageReturn();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isPage = mode === 'page';

  const [step, setStep] = useState<0 | 1 | 2 | 3>(0);
  const [dragging, setDragging] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Parsed & editable candidate state
  const [profile, setProfile] = useState<ExtractedCv | null>(null);
  const [initialProfile, setInitialProfile] = useState<ExtractedCv | null>(null);
  const [profileDirty, setProfileDirty] = useState(false);
  const [newSkill, setNewSkill] = useState('');
  const [newCert, setNewCert] = useState('');
  const [newLanguage, setNewLanguage] = useState('');
  const [newLanguageLevel, setNewLanguageLevel] = useState<LanguageRating | null>(null);
  const [nationality, setNationality] = useState('');
  const [summaryFeedback, setSummaryFeedback] = useState<string | null>(null);

  // Active open vacancies & optional page reference lists
  const [vacancies, setVacancies] = useState<Vacancy[]>([]);
  const [loadingVacancies, setLoadingVacancies] = useState(false);
  const [recentJobs, setRecentJobs] = useState<ImportJobSummary[]>([]);
  const [loadingRecentJobs, setLoadingRecentJobs] = useState(false);
  const [sourceOptions, setSourceOptions] = useState<string[]>(DEFAULT_SOURCES);
  const [nationalityOptions, setNationalityOptions] = useState<string[]>([]);
  const [rejectReasonsList, setRejectReasonsList] = useState<string[]>(SYSTEM_REJECTION_REASONS);

  // Step 3: Duplicate resolution, target job assignment & first decision
  const [checkingDup, setCheckingDup] = useState(false);
  const [dupResult, setDupResult] = useState<DuplicateCheckResult | null>(null);
  const [dupError, setDupError] = useState<string | null>(null);
  const [serverRoleFit, setServerRoleFit] = useState<RoleFitSummary | null>(null);
  const [loadingAiGap, setLoadingAiGap] = useState(false);
  const roleFitCacheRef = useRef<Map<string, RoleFitSummary>>(new Map());
  const [decision, setDecision] = useState<ImportDecision>(
    initialCandidateId ? { kind: 'link', candidateId: initialCandidateId } : { kind: 'create' },
  );
  const [selectedVacancyId, setSelectedVacancyId] = useState<string>(initialVacancyId || 'pool');
  const [userPickedVacancy, setUserPickedVacancy] = useState(Boolean(initialVacancyId || initialCandidateId));
  const [source, setSource] = useState<string>('CV Intake Upload');
  const [referrerName, setReferrerName] = useState<string>('');
  const [decisionChoice, setDecisionChoice] = useState<DecisionChoice>('proceed_to_screening');
  const [infoNote, setInfoNote] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [rejectionReason, setRejectionReason] = useState('');
  const [rejectionNote, setRejectionNote] = useState('');

  // Step 4: Save & Confirmation
  const [saving, setSaving] = useState(false);
  const [savedResult, setSavedResult] = useState<ValidatedCvIntakeResult | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [pendingDiscardAction, setPendingDiscardAction] = useState<(() => void) | null>(null);

  // Fetch active open vacancies whenever engine becomes active
  useEffect(() => {
    if (!active) return;
    let alive = true;
    setLoadingVacancies(true);
    fetchVacancyList<Vacancy>('/vacancies?page=1&pageSize=100')
      .then(({ full }) => {
        if (!alive) return;
        const activeOpen = full.filter((v) => v.status === 'Open' || v.status === 'Partially Filled');
        setVacancies(activeOpen);
      })
      .catch(() => {
        if (alive) setVacancies([]);
      })
      .finally(() => {
        if (alive) setLoadingVacancies(false);
      });
    return () => {
      alive = false;
    };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    void fetchNationalities().then((list) => {
      if (alive) setNationalityOptions(list ?? []);
    });
    return () => { alive = false; };
  }, [active]);

  // Load Master Data candidate sources and rejection reasons in both page and drawer modes
  useEffect(() => {
    if (!active) return;
    let alive = true;
    fetchCandidateSources()
      .then((list) => {
        if (alive && list.length > 0) {
          const merged = Array.from(new Set(['CV Intake Upload', ...list]));
          setSourceOptions(merged);
        }
      })
      .catch(() => undefined);

    rejectionReasons()
      .then((list) => {
        if (alive && list.length > 0) {
          setRejectReasonsList(Array.from(new Set([...list, ...SYSTEM_REJECTION_REASONS])));
        }
      })
      .catch(() => undefined);

    return () => {
      alive = false;
    };
  }, [active]);

  // Load recent intake batches only in full-page studio mode
  useEffect(() => {
    if (!active || !isPage) return;
    let alive = true;
    setLoadingRecentJobs(true);
    getApi<PaginatedResult<ImportJobSummary>>('/candidates/import/jobs?page=1&pageSize=4')
      .then((res) => {
        if (alive && Array.isArray(res?.data)) setRecentJobs(res.data);
      })
      .catch(() => {
        if (alive) setRecentJobs([]);
      })
      .finally(() => {
        if (alive) setLoadingRecentJobs(false);
      });

    return () => {
      alive = false;
    };
  }, [active, isPage]);

  // Real-time skill/criteria job-fit scoring using @recruitflow/validation engine
  const scoredJobs = useMemo(() => scoreOpenVacancies(profile, vacancies), [profile, vacancies]);

  // Auto-select top recommended job (>= 50% fit) unless user already chose one or came with a context job
  useEffect(() => {
    if (userPickedVacancy) return;
    if (initialVacancyId && vacancies.some((v) => v.id === initialVacancyId)) {
      setSelectedVacancyId(initialVacancyId);
      return;
    }
    const top = scoredJobs[0];
    if (top && top.fit.score >= 50) {
      setSelectedVacancyId(top.vacancy.id);
    } else {
      setSelectedVacancyId('pool');
    }
  }, [scoredJobs, userPickedVacancy, initialVacancyId, vacancies]);

  const liveDomainDetection = useMemo(() => {
    if (!profile) return null;
    if (profile.clinicalDomain && profile.aiSummaryConfidence !== undefined) {
      return {
        domain: profile.clinicalDomain,
        subspecialties: profile.subspecialties ?? [],
        keyHighlights: profile.keyHighlights ?? [],
        confidence: profile.aiSummaryConfidence,
      };
    }
    return detectClinicalDomain(
      profile.skills ?? [],
      profile.title,
      profile.certifications,
      profile.rawText,
      profile.experienceYears ?? 0,
    );
  }, [profile]);

  const resetAll = () => {
    setStep(0);
    setDragging(false);
    setFile(null);
    setParsing(false);
    setError(null);
    setProfile(null);
    setInitialProfile(null);
    setProfileDirty(false);
    setNewSkill('');
    setNewCert('');
    setNewLanguage('');
    setNewLanguageLevel(null);
    setNationality('');
    setSummaryFeedback(null);
    setCheckingDup(false);
    setDupResult(null);
    setDupError(null);
    setServerRoleFit(null);
    setLoadingAiGap(false);
    roleFitCacheRef.current.clear();
    setDecision(initialCandidateId ? { kind: 'link', candidateId: initialCandidateId } : { kind: 'create' });
    setSelectedVacancyId(initialVacancyId || 'pool');
    setUserPickedVacancy(Boolean(initialVacancyId || initialCandidateId));
    setSource('CV Intake Upload');
    setReferrerName('');
    setDecisionChoice('proceed_to_screening');
    setInfoNote('');
    setFollowUpDate('');
    setRejectionReason('');
    setRejectionNote('');
    setSaving(false);
    setSavedResult(null);
    setCopiedCode(false);
  };

  const startManual = () => {
    resetAll();
    setSource('Direct Application');
    const blank = { firstName: '', lastName: '', skills: [], certifications: [], languages: [] };
    setProfile(blank);
    setInitialProfile(blank);
    setStep(1);
  };

  const handleFile = async (picked: File | undefined) => {
    if (!picked || parsing) return;
    setError(null);
    const problem = cvFileProblem(picked);
    if (problem) {
      setError(problem);
      return;
    }
    setNationality('');
    setDupResult(null);
    setDupError(null);
    setServerRoleFit(null);
    setLoadingAiGap(false);
    setSavedResult(null);
    setDecision(initialCandidateId ? { kind: 'link', candidateId: initialCandidateId } : { kind: 'create' });
    setFile(picked);
    setParsing(true);
    try {
      const parsed = await parseCv(picked);
      const named = Boolean(parsed.firstName || parsed.lastName || parsed.email || parsed.phone);
      if (!named && !parsed.rawText?.trim()) {
        setError('No readable text was found in this CV (it may be a scanned image). Upload a searchable PDF or DOCX and try again.');
        return;
      }
      const fallbackNames = splitName(parsed, picked.name);
      const hydrated: ExtractedCv = {
        ...parsed,
        firstName: parsed.firstName?.trim() || fallbackNames.firstName,
        lastName: parsed.lastName?.trim() || (fallbackNames.lastName === '-' ? '' : fallbackNames.lastName),
        skills: normalizeResumeSkills(Array.isArray(parsed.skills) ? parsed.skills : []),
        certifications: Array.isArray(parsed.certifications) ? parsed.certifications : [],
        languages: Array.isArray(parsed.languages) ? parsed.languages : [],
      };
      setProfile(hydrated);
      setInitialProfile(JSON.parse(JSON.stringify(hydrated)) as ExtractedCv);
      setProfileDirty(false);
      setStep(1);
    } catch (err) {
      const unreadable = err instanceof ApiError && err.code === 'FILE_INVALID';
      setError(
        unreadable
          ? errorMessage(err, 'The CV file could not be read. Upload a searchable PDF or Word (.docx) file.')
          : errorMessage(err, 'CV parsing failed. Try uploading the file again.'),
      );
    } finally {
      setParsing(false);
    }
  };

  const updateProfile = (patch: Partial<ExtractedCv>) => {
    setProfileDirty(true);
    setProfile((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const addSkill = () => {
    if (!profile) return;
    const incoming = newSkill.split(/[,;،؛]+/u);
    updateProfile({ skills: normalizeResumeSkills([...(profile.skills ?? []), ...incoming]) });
    setNewSkill('');
  };

  const removeSkill = (skill: string) => {
    if (!profile) return;
    updateProfile({ skills: (profile.skills ?? []).filter((s) => s !== skill) });
  };

  const addCert = () => {
    const clean = newCert.trim();
    if (!clean || !profile) return;
    const current = profile.certifications ?? [];
    if (!current.some((c) => c.toLowerCase() === clean.toLowerCase())) {
      updateProfile({ certifications: [...current, clean] });
    }
    setNewCert('');
  };

  const removeCert = (cert: string) => {
    if (!profile) return;
    updateProfile({ certifications: (profile.certifications ?? []).filter((c) => c !== cert) });
  };

  const addLanguage = () => {
    const clean = newLanguage.trim();
    if (!clean || !profile) return;
    const current = [...(profile.languages ?? [])];
    for (const part of clean.split(/[,;،؛]+/u)) {
      const { name, rating } = parseLanguageRating(part);
      if (!name) continue;
      const formatted = formatLanguageRating(name, rating ?? newLanguageLevel);
      const existingIdx = current.findIndex((item) => parseLanguageRating(item).name.toLowerCase() === name.toLowerCase());
      if (existingIdx >= 0) {
        current[existingIdx] = formatted;
      } else {
        current.push(formatted);
      }
    }
    updateProfile({ languages: current });
    setNewLanguage('');
    setNewLanguageLevel(null);
  };

  const rateLanguage = (entry: string, rating: LanguageRating) => {
    if (!profile) return;
    const parsed = parseLanguageRating(entry);
    if (!parsed.name) return;
    const nextRating = parsed.rating === rating ? null : rating;
    const formatted = formatLanguageRating(parsed.name, nextRating);
    updateProfile({
      languages: (profile.languages ?? []).map((item) => (item === entry ? formatted : item)),
    });
  };

  const removeLanguage = (lang: string) => {
    if (!profile) return;
    updateProfile({ languages: (profile.languages ?? []).filter((l) => l !== lang) });
  };

  const refreshDomainAndSummary = () => {
    if (!profile) return;
    const detection = detectClinicalDomain(
      profile.skills ?? [],
      profile.title,
      profile.certifications,
      profile.rawText,
      profile.experienceYears ?? 0,
    );
    const next: ExtractedCv = {
      ...profile,
      clinicalDomain: detection.domain,
      subspecialties: detection.subspecialties,
      keyHighlights: detection.keyHighlights,
      aiSummaryConfidence: detection.confidence,
    };
    next.summary = generateAISummary(next);
    setProfile(next);
    setProfileDirty(true);
    setSummaryFeedback('AI clinical domain & summary refreshed from your edited fields.');
    window.setTimeout(() => setSummaryFeedback(null), 4000);
  };

  const nameValid = Boolean(profile?.firstName?.trim() && profile?.lastName?.trim());
  const contactValid = hasValidEmail(profile?.email) || hasValidPhone(profile?.phone);

  const proceedToMatchStep = async () => {
    if (!profile) return;
    if (!nameValid) {
      setError('Enter both First Name and Last Name before continuing.');
      return;
    }
    if (!contactValid) {
      setError('Enter a valid Email address or Phone number (at least 7 digits) so duplicate checking can run.');
      return;
    }
    setError(null);
    setStep(2);

    if (initialCandidateId) {
      setDecision({ kind: 'link', candidateId: initialCandidateId });
      setDupResult(null);
      setDupError(null);
      return;
    }

    setCheckingDup(true);
    setDupError(null);
    try {
      const res = await duplicateCheck({
        ...(hasValidEmail(profile.email) ? { email: profile.email?.trim() } : {}),
        ...(hasValidPhone(profile.phone) ? { phone: profile.phone?.trim() } : {}),
        ...(profile.firstName?.trim() ? { firstName: profile.firstName.trim() } : {}),
        ...(profile.lastName?.trim() ? { lastName: profile.lastName.trim() } : {}),
        ...(profile.title?.trim() ? { currentTitle: profile.title.trim() } : {}),
        ...(profile.currentCompany?.trim() ? { currentCompany: profile.currentCompany.trim() } : {}),
        ...(profile.location?.trim() ? { location: profile.location.trim() } : {}),
        ...(typeof profile.experienceYears === 'number' ? { experienceYears: profile.experienceYears } : {}),
        ...(profile.skills?.length ? { skills: profile.skills } : {}),
        ...(profile.summary?.trim() ? { summary: profile.summary.trim().slice(0, 1500) } : {}),
      });
      setDupResult(res);
      const primaryMatch = res.matches[0];
      if ((res.isDuplicate || primaryMatch?.aiAnalysis?.verdict === 'likely_duplicate') && primaryMatch) {
        setDecision({ kind: 'link', candidateId: primaryMatch.candidateId });
      } else {
        setDecision({ kind: 'create' });
      }
    } catch (err) {
      setDupResult(null);
      setDupError(errorMessage(err, 'Duplicate check could not finish now; the server will re-check on save.'));
      setDecision({ kind: 'create' });
    } finally {
      setCheckingDup(false);
    }
  };

  const selectedJob = scoredJobs.find((j) => j.vacancy.id === selectedVacancyId) ?? null;

  useEffect(() => {
    if (step !== 2 || !profile || !selectedJob) {
      setServerRoleFit(null);
      setLoadingAiGap(false);
      return;
    }
    const signature = JSON.stringify({
      vacancyId: selectedJob.vacancy.id,
      skills: profile.skills ?? [],
      certifications: profile.certifications ?? [],
      languages: profile.languages ?? [],
      experienceYears: profile.experienceYears ?? null,
      title: profile.title ?? null,
    });
    const cached = roleFitCacheRef.current.get(signature);
    if (cached) {
      setServerRoleFit(cached);
      setLoadingAiGap(false);
      return;
    }
    let alive = true;
    setLoadingAiGap(true);
    setServerRoleFit(null);
    evaluateRoleFitOnServer(selectedJob.vacancy.id, {
      skills: profile.skills ?? [],
      certifications: profile.certifications ?? [],
      languages: profile.languages ?? [],
      title: profile.title,
      summary: profile.summary,
      experienceYears: typeof profile.experienceYears === 'number' ? profile.experienceYears : null,
      ...(profile.rawText ? { rawText: profile.rawText.slice(0, 50000) } : {}),
      includeAiGap: true,
    })
      .then((res) => {
        if (!alive || !res) return;
        roleFitCacheRef.current.set(signature, res);
        setServerRoleFit(res);
      })
      .catch(() => {
        if (alive) setServerRoleFit(null);
      })
      .finally(() => {
        if (alive) setLoadingAiGap(false);
      });
    return () => {
      alive = false;
    };
  }, [step, profile, selectedJob]);

  const confirmAndSave = async () => {
    if (!profile || saving) return;
    if (dupResult?.identityConflict) {
      setError('Email and phone belong to different bank profiles. Go back and correct contact details before saving.');
      return;
    }
    if (isPage && isReferralSource(source) && referrerName.trim().length < 2) {
      setError('Enter referrer name when source is a referral.');
      return;
    }
    if (isPage && selectedJob) {
      if (decisionChoice === 'request_information' && !infoNote.trim()) {
        setError('Enter what information is requested before saving.');
        return;
      }
      if (decisionChoice === 'stop_with_reason') {
        if (!rejectionReason) {
          setError('Select a stop / rejection reason.');
          return;
        }
        if (needsReasonNote(rejectionReason) && rejectionNote.trim().length < OTHER_NOTE_MIN) {
          setError('Write a short note (at least 3 characters) for Other.');
          return;
        }
      }
    }

    const workflowDecision: IntakeWorkflowDecision | undefined = isPage
      ? !selectedJob
        ? { action: 'bank_only' }
        : decisionChoice === 'request_information'
          ? { action: 'request_information', infoNote: infoNote.trim(), ...(followUpDate ? { followUpDate } : {}) }
          : decisionChoice === 'stop_with_reason'
            ? { action: 'stop_with_reason', rejectionReason, ...(rejectionNote.trim() ? { rejectionNote: rejectionNote.trim() } : {}) }
            : { action: 'proceed_to_screening' }
      : undefined;

    setSaving(true);
    setError(null);
    try {
      const result = await saveValidatedCvIntake({
        file,
        cv: profile,
        decision,
        vacancyId: selectedVacancyId === 'pool' ? null : selectedVacancyId,
        source,
        ...(referrerName.trim() ? { referrerName: referrerName.trim() } : {}),
        ...(nationality.trim() ? { nationality: nationality.trim() } : {}),
        ...(workflowDecision ? { workflowDecision } : {}),
        duplicateCheck: dupResult,
      });
      setSavedResult(result);
      setStep(3);
      onCompleted?.(result);
    } catch (err) {
      setError(errorMessage(err, 'Could not save candidate intake. Please review and try again.'));
    } finally {
      setSaving(false);
    }
  };

  const copyCandidateCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 2500);
  };

  const primaryAction = (() => {
    if (step === 0) {
      return (
        <ButtonV2 kind="primary" icon={<Upload />} loading={parsing} onClick={() => fileInputRef.current?.click()}>
          {parsing ? 'Parsing CV…' : 'Select CV file'}
        </ButtonV2>
      );
    }
    if (step === 1) {
      return (
        <ButtonV2 kind="primary" icon={<ArrowRight />} onClick={() => void proceedToMatchStep()}>
          Validate &amp; View Job Fit
        </ButtonV2>
      );
    }
    if (step === 2) {
      return (
        <ButtonV2
          kind="primary"
          icon={<CheckCircle2 />}
          loading={saving}
          disabled={checkingDup || Boolean(dupResult?.identityConflict)}
          onClick={() => void confirmAndSave()}
        >
          {selectedJob ? `Confirm & Apply to ${selectedJob.title}` : 'Confirm & Save to CV Bank'}
        </ButtonV2>
      );
    }
    return (
      <ButtonV2 kind="primary" onClick={() => { resetAll(); onClose(); }}>
        Done
      </ButtonV2>
    );
  })();

  const hasStep1Edits = Boolean(
    profileDirty
    || nationality.trim()
    || referrerName.trim()
    || newSkill.trim()
    || newCert.trim()
    || newLanguage.trim(),
  );
  const intakeDirty = !savedResult && (
    step === 2
    || (step === 1 && (Boolean(file) || hasStep1Edits))
  );
  const closeEngine = () => {
    resetAll();
    onClose();
  };
  const requestDiscard = (action: () => void) => {
    if (parsing || saving) return;
    if (intakeDirty) {
      setPendingDiscardAction(() => action);
      return;
    }
    action();
  };

  const secondaryAction = (() => {
    if (step === 0) return <ButtonV2 kind="secondary" disabled={parsing} onClick={() => requestDiscard(closeEngine)}>Cancel</ButtonV2>;
    if (step === 1) {
      return (
        <ButtonV2 kind="secondary" icon={<ArrowLeft />} onClick={() => requestDiscard(resetAll)}>
          {file ? 'Upload another file' : 'Back to intake options'}
        </ButtonV2>
      );
    }
    if (step === 2) {
      return (
        <ButtonV2 kind="secondary" icon={<ArrowLeft />} disabled={saving} onClick={() => { setError(null); setStep(1); }}>
          Back to Edit
        </ButtonV2>
      );
    }
    return (
      <ButtonV2 kind="secondary" icon={<Upload />} onClick={resetAll}>
        Upload another CV
      </ButtonV2>
    );
  })();

  const fullCandidateName = profile ? `${profile.firstName ?? ''} ${profile.lastName ?? ''}`.trim() || 'Extracted Profile' : 'Extracted Profile';
  const confidencePct = Math.max(0, Math.min(100, Math.round(liveDomainDetection?.confidence ?? 0)));

  const body = (
    <div className={`rf2-intake${isPage ? ' rf2-intake--page' : ''}`}>
      <ol className="rf2-intake__steps" aria-label="CV intake progress">
        {STEPS.map((label, idx) => {
          const state = idx < step ? 'done' : idx === step ? 'active' : 'pending';
          return (
            <li key={label} className="rf2-intake__step" data-state={state} aria-current={idx === step ? 'step' : undefined}>
              <span className="rf2-intake__step-num">{idx < step ? '✓' : idx + 1}</span>
              <span className="rf2-intake__step-label">{label}</span>
            </li>
          );
        })}
      </ol>

      {error ? (
        <div className="rf2-intake__alert" data-tone="danger" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      {step === 0 && !initialCandidateId && (
        <div className="rf2-intake__page-foot">
          <span>No CV yet? Enter the candidate’s details and attach a CV later.</span>
          <ButtonV2 type="button" kind="secondary" icon={<UserPlus aria-hidden="true" />} disabled={parsing} onClick={startManual}>Add manually</ButtonV2>
        </div>
      )}
      {step === 0 ? (
        <CvIntakeUploadStep
          isPage={isPage}
          dragging={dragging}
          parsing={parsing}
          fileInputRef={fileInputRef}
          recentJobs={recentJobs}
          loadingRecentJobs={loadingRecentJobs}
          onSetDragging={setDragging}
          onPickFile={(picked) => void handleFile(picked)}
        />
      ) : null}

      {step === 1 && profile ? (
        <CvIntakeValidateStep
          isPage={isPage}
          file={file}
          profile={profile}
          initialProfile={initialProfile}
          fullCandidateName={fullCandidateName}
          confidencePct={confidencePct}
          liveDomainDetection={liveDomainDetection}
          nameValid={nameValid}
          contactValid={contactValid}
          scoredJobs={scoredJobs}
          loadingVacancies={loadingVacancies}
          nationality={nationality}
          nationalityOptions={nationalityOptions}
          source={source}
          sourceOptions={file || sourceOptions.includes('Direct Application') ? sourceOptions : ['Direct Application', ...sourceOptions]}
          referrerName={referrerName}
          newSkill={newSkill}
          newCert={newCert}
          newLanguage={newLanguage}
          newLanguageLevel={newLanguageLevel}
          summaryFeedback={summaryFeedback}
          secondaryAction={secondaryAction}
          onResetToParsed={() => {
            if (!initialProfile) return;
            setProfile(JSON.parse(JSON.stringify(initialProfile)) as ExtractedCv);
            setProfileDirty(false);
            setError(null);
          }}
          onProceedToMatch={() => void proceedToMatchStep()}
          onUpdateProfile={updateProfile}
          onSetNationality={setNationality}
          onSetSource={setSource}
          onSetReferrerName={setReferrerName}
          onSetNewSkill={setNewSkill}
          onAddSkill={addSkill}
          onRemoveSkill={removeSkill}
          onSetNewCert={setNewCert}
          onAddCert={addCert}
          onRemoveCert={removeCert}
          onSetNewLanguage={setNewLanguage}
          onSetNewLanguageLevel={setNewLanguageLevel}
          onAddLanguage={addLanguage}
          onRateLanguage={rateLanguage}
          onRemoveLanguage={removeLanguage}
          onRefreshDomainAndSummary={refreshDomainAndSummary}
        />
      ) : null}

      {step === 2 && profile ? (
        <CvIntakeResolveStep
          isPage={isPage}
          initialCandidateId={initialCandidateId}
          profile={profile}
          fullCandidateName={fullCandidateName}
          checkingDup={checkingDup}
          dupResult={dupResult}
          dupError={dupError}
          decision={decision}
          scoredJobs={scoredJobs}
          selectedVacancyId={selectedVacancyId}
          selectedJob={selectedJob}
          serverRoleFit={serverRoleFit}
          loadingAiGap={loadingAiGap}
          source={source}
          sourceOptions={sourceOptions}
          referrerName={referrerName}
          decisionChoice={decisionChoice}
          infoNote={infoNote}
          followUpDate={followUpDate}
          rejectionReason={rejectionReason}
          rejectionNote={rejectionNote}
          rejectReasonsList={rejectReasonsList}
          onSetDecision={setDecision}
          onSelectVacancy={(vacancyId) => {
            setSelectedVacancyId(vacancyId);
            setUserPickedVacancy(true);
          }}
          onSetSource={setSource}
          onSetReferrerName={setReferrerName}
          onSetDecisionChoice={setDecisionChoice}
          onSetInfoNote={setInfoNote}
          onSetFollowUpDate={setFollowUpDate}
          onSetRejectionReason={setRejectionReason}
          onSetRejectionNote={setRejectionNote}
        />
      ) : null}

      {step === 3 && savedResult && profile ? (
        <CvIntakeConfirmStep
          isPage={isPage}
          pageReturn={pageReturn}
          profile={profile}
          savedResult={savedResult}
          selectedJob={selectedJob}
          source={source}
          copiedCode={copiedCode}
          onCopyCode={(code) => void copyCandidateCode(code)}
          onClose={onClose}
        />
      ) : null}

      {isPage && (step === 1 || step === 2 || step === 3) ? (
        <div className="rf2-intake__page-foot">
          {secondaryAction}
          {step === 3 ? (
            <ButtonV2 kind="primary" onClick={onClose}>
              Back to directory
            </ButtonV2>
          ) : primaryAction}
        </div>
      ) : null}
    </div>
  );

  const discardDialog = (
    <DiscardChangesDialog
      open={pendingDiscardAction !== null}
      title="Discard CV intake progress?"
      body="Your uploaded file and unsaved candidate edits will be lost."
      onKeepEditing={() => setPendingDiscardAction(null)}
      onDiscard={() => {
        const action = pendingDiscardAction;
        setPendingDiscardAction(null);
        action?.();
      }}
    />
  );

  if (isPage) {
    return (
      <>
        {body}
        {discardDialog}
      </>
    );
  }

  return (
    <>
      <DrawerV2
        open={active}
        presentation={presentation}
        closeLabel={presentation === 'page' ? 'Back to CV Bank' : undefined}
        onClose={closeEngine}
        kicker="CV Intake & Job Fit Engine"
        title={
          step === 0
            ? 'Upload & Parse Candidate CV'
            : step === 1
              ? 'Validate & Edit Detected Data'
              : step === 2
                ? 'Duplicate Check & Open-Job Recommendations'
                : 'Candidate Saved & Assigned'
        }
        subtitle="Extract candidate details, validate fields, check duplicates, and match against open jobs by skills."
        confirmClose={() => {
          requestDiscard(closeEngine);
          return false;
        }}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
      >
        {body}
      </DrawerV2>
      {discardDialog}
    </>
  );
}

export function CvIntakeEngineDrawer({
  open,
  presentation = 'drawer',
  initialVacancyId,
  initialCandidateId,
  onClose,
  onCompleted,
}: CvIntakeEngineDrawerProps) {
  if (!open) return null;
  return (
    <CvIntakeEngineCore
      active={open}
      mode="drawer"
      presentation={presentation}
      initialVacancyId={initialVacancyId}
      initialCandidateId={initialCandidateId}
      onClose={onClose}
      onCompleted={onCompleted}
    />
  );
}
