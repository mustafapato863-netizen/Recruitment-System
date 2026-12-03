import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Briefcase,
  Check,
  CheckCircle2,
  CircleAlert,
  CircleCheck,
  ClipboardCheck,
  Copy,
  FileText,
  Languages,
  Link2,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Star,
  Target,
  Tags,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react';
import type { ImportJobSummary, JdCriteriaDefinition, PaginatedResult, Vacancy } from '@recruitflow/contracts';
import {
  LANGUAGE_LEVEL_LABELS,
  calculateCandidateFitScore,
  detectClinicalDomain,
  formatLanguageRating,
  generateAISummary,
  normalizeResumeSkills,
  parseLanguageRating,
  type CriteriaBreakdown,
  type LanguageRating,
} from '@recruitflow/validation';
import { ButtonV2, DrawerV2, InputV2, SelectV2, StatusChip, TextareaV2 } from '../../components/v2';
import { NationalitySelect } from '../../components/v2/NationalitySelect';
import { ApiError, getApi } from '../../api/client';
import { fetchVacancyList } from '../../utils/vacancyAccess';
import {
  FIELD_LABEL,
  cvFileProblem,
  duplicateCheck,
  evaluateRoleFitOnServer,
  fetchCandidateSources,
  isReferralSource,
  parseCv,
  parserSourceLabel,
  saveValidatedCvIntake,
  splitName,
  type DuplicateCheckResult,
  type ExtractedCv,
  type ImportDecision,
  type IntakeWorkflowDecision,
  type RoleFitSummary,
  type SkillGapAnalysis,
  type ValidatedCvIntakeResult,
} from '../api/cvImport';
import { needsReasonNote, OTHER_NOTE_MIN, rejectionReasons } from '../api/applicationFile';
import { SYSTEM_REJECTION_REASONS } from '../api/gates';
import { fetchNationalities } from '../api/requisitions';
import { errorMessage } from '../api/jobs';
import { usePageReturn, withReturnTo } from '../returnTarget';
import { getInitials } from '../userIdentity';
import './cv-intake-drawer.css';

const STEPS = ['Upload', 'Validate & Edit', 'Resolve & Match', 'Confirm'] as const;
const DEFAULT_SOURCES = ['CV Intake Upload', 'Direct Application', 'LinkedIn', 'Employee Referral', 'Agency', 'Career Portal'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RATING_VALUES = [1, 2, 3, 4, 5] as const;

function LanguageRatingStars({
  value,
  groupLabel,
  buttonLabelPrefix,
  starSize,
  onSelect,
}: {
  value: LanguageRating | null;
  groupLabel: string;
  buttonLabelPrefix: string;
  starSize: number;
  onSelect: (star: LanguageRating) => void;
}) {
  return (
    <span className="rf2-intake__lang-stars" role="group" aria-label={groupLabel}>
      {RATING_VALUES.map((star) => {
        const filled = value !== null && star <= value;
        return (
          <button
            key={star}
            type="button"
            className="rf2-intake__lang-star"
            data-filled={filled ? 'true' : undefined}
            aria-pressed={value === star}
            aria-label={`${buttonLabelPrefix} ${star} of 5 (${LANGUAGE_LEVEL_LABELS[star]})`}
            title={`${star}/5 — ${LANGUAGE_LEVEL_LABELS[star]}`}
            onClick={() => onSelect(star)}
          >
            <Star size={starSize} aria-hidden="true" />
          </button>
        );
      })}
    </span>
  );
}

type DecisionChoice = 'proceed_to_screening' | 'request_information' | 'stop_with_reason';

interface ScoredOpenJob {
  vacancy: Vacancy;
  title: string;
  fit: CriteriaBreakdown;
}

export interface CvIntakeEngineCoreProps {
  active?: boolean;
  mode?: 'drawer' | 'page';
  initialVacancyId?: string | null;
  initialCandidateId?: string | null;
  onClose: () => void;
  onCompleted?: (result: ValidatedCvIntakeResult) => void;
}

export interface CvIntakeEngineDrawerProps {
  open: boolean;
  initialVacancyId?: string | null;
  initialCandidateId?: string | null;
  onClose: () => void;
  onCompleted?: (result: ValidatedCvIntakeResult) => void;
}

function vacancyTitle(v: Vacancy): string {
  return v.position?.title?.trim() || v.title?.trim() || 'Open Position';
}

function scoreOpenVacancies(profile: ExtractedCv | null, vacancies: Vacancy[]): ScoredOpenJob[] {
  if (!profile || vacancies.length === 0) return [];
  const candTitleLower = `${profile.title ?? ''} ${profile.clinicalDomain ?? ''}`.toLowerCase();
  const scored: ScoredOpenJob[] = vacancies.map((v) => {
    const title = vacancyTitle(v);
    const criteria = ((v as Vacancy & { jdCriteria?: unknown }).jdCriteria as JdCriteriaDefinition | null) ?? null;
    const requiredSkills = criteria?.mustHaveSkills?.length
      ? criteria.mustHaveSkills.map((s) => s.name)
      : (v.requiredSkills ?? []);
    const niceToHaveSkills = criteria?.niceToHaveSkills?.map((s) => s.name) ?? [];
    const rawFit = calculateCandidateFitScore(
      {
        skills: profile.skills ?? [],
        experienceYears: profile.experienceYears ?? null,
        location: profile.location ?? null,
        certifications: profile.certifications ?? [],
        currentTitle: profile.title ?? null,
        summary: profile.summary ?? null,
        rawText: profile.rawText ?? null,
        responsibilities: profile.responsibilities ?? null,
        projects: profile.projects ?? null,
        workHistory: profile.workHistory ?? null,
        education: profile.education ?? null,
        educationHistory: profile.educationHistory ?? null,
        projectHistory: profile.projectHistory ?? null,
        evidenceChunks: profile.evidenceChunks ?? null,
      },
      {
        requiredSkills,
        niceToHaveSkills,
        minExperienceYears: criteria?.minExperienceYears ?? v.minExperienceYears ?? 0,
        location: v.location || v.branch?.name || '',
        qualifications: [title, v.qualifications].filter(Boolean).join(' '),
        department: v.department || '',
      },
    );
    const titleWords = title.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
    const titleOverlap = titleWords.some((w) => candTitleLower.includes(w));
    const hasConfiguredSkills = requiredSkills.length > 0;
    const matchedCount = rawFit.breakdown.skills.matched.length;
    let adjustedScore = rawFit.score;
    if (!hasConfiguredSkills && !titleOverlap) {
      adjustedScore = Math.min(adjustedScore, 48);
    } else if (titleOverlap && (matchedCount > 0 || !hasConfiguredSkills)) {
      adjustedScore = Math.min(100, adjustedScore + 12);
    }
    const rounded = Math.round(adjustedScore);
    const summaryText = !hasConfiguredSkills && !titleOverlap
      ? 'No required skills configured on this role yet; evaluated on experience and location.'
      : rawFit.summaryText.replace(/\(\d+%\)/, `(${rounded}%)`);
    const fit: CriteriaBreakdown = {
      ...rawFit,
      score: rounded,
      matchLevel: rounded >= 70 ? 'high' : rounded >= 45 ? 'moderate' : 'low',
      summaryText,
    };
    return { vacancy: v, title, fit };
  });
  scored.sort((a, b) => {
    if (b.fit.score !== a.fit.score) return b.fit.score - a.fit.score;
    return b.fit.breakdown.skills.matched.length - a.fit.breakdown.skills.matched.length;
  });
  return scored;
}

function hasValidEmail(email?: string): boolean {
  return Boolean(email && EMAIL_RE.test(email.trim()));
}

function hasValidPhone(phone?: string): boolean {
  return (phone?.replace(/\D/g, '').length ?? 0) >= 7;
}

function resolveWorkflowLabel(action?: IntakeWorkflowDecision['action']): string {
  if (action === 'request_information') return 'Information requested';
  if (action === 'stop_with_reason') return 'Stopped with reason';
  if (action === 'bank_only') return 'Saved to CV Bank';
  return 'Ready for Screening';
}

function gapVerdictLabel(verdict: SkillGapAnalysis['overallVerdict']): { label: string; tone: 'success' | 'info' | 'warning' | 'danger' } {
  if (verdict === 'strong_match') return { label: 'Strong match', tone: 'success' };
  if (verdict === 'trainable_gap') return { label: 'Trainable gap', tone: 'info' };
  if (verdict === 'partial_fit') return { label: 'Partial fit', tone: 'warning' };
  return { label: 'Significant gap', tone: 'danger' };
}

function buildClientSkillGapFallback(job: ScoredOpenJob, profile: ExtractedCv): SkillGapAnalysis {
  const matched = job.fit.breakdown.skills.matched;
  const missing = job.fit.breakdown.skills.missing;
  const total = matched.length + missing.length;
  const overallVerdict: SkillGapAnalysis['overallVerdict'] = total === 0 || missing.length === 0
    ? 'strong_match'
    : matched.length >= missing.length
      ? 'trainable_gap'
      : matched.length > 0
        ? 'partial_fit'
        : 'significant_gap';

  return {
    engine: 'local',
    overallVerdict,
    summary: total === 0
      ? 'No required skills configured on this JD yet; evaluate experience and domain background.'
      : missing.length === 0
        ? `All ${matched.length} JD skills match the candidate profile (${profile.skills?.length ?? 0} total skills listed).`
        : `${matched.length} of ${total} JD skills matched; ${missing.length} skill gap${missing.length > 1 ? 's' : ''} identified (${missing.slice(0, 3).join(', ')}).`,
    directMatches: matched,
    transferableMatches: [],
    criticalGaps: missing.map((skill) => ({
      skill,
      severity: 'critical' as const,
      reason: `"${skill}" is requested on the JD but missing from the candidate profile.`,
      interviewProbe: `Ask about prior hands-on exposure or training related to ${skill}.`,
    })),
    languageGaps: [],
    recommendedNextStep: missing.length > 0
      ? `Validate missing JD skills (${missing.slice(0, 2).join(', ')}) during initial screening.`
      : 'Skills align cleanly with JD requirements; confirm practical depth in screening.',
  };
}

export function CvIntakeEngineCore({
  active = true,
  mode = 'drawer',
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
  const [userPickedVacancy, setUserPickedVacancy] = useState(Boolean(initialVacancyId));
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

  // Load recent intake batches and master-data options only in full-page studio mode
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
    setUserPickedVacancy(Boolean(initialVacancyId));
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
        <ButtonV2
          kind="primary"
          icon={<Upload />}
          loading={parsing}
          onClick={() => fileInputRef.current?.click()}
        >
          {parsing ? 'Parsing CV…' : 'Select CV file'}
        </ButtonV2>
      );
    }
    if (step === 1) {
      return (
        <ButtonV2
          kind="primary"
          icon={<ArrowRight />}
          onClick={() => void proceedToMatchStep()}
        >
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

  const secondaryAction = (() => {
    if (step === 0) {
      return <ButtonV2 kind="secondary" onClick={onClose}>Cancel</ButtonV2>;
    }
    if (step === 1) {
      return (
        <ButtonV2 kind="secondary" icon={<ArrowLeft />} onClick={() => { setError(null); setStep(0); }}>
          Upload another file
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
      {/* 4-Stage Stepper */}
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

      {/* ── STEP 0: UPLOAD CV ── */}
      {step === 0 ? (
        <div className={isPage ? 'rf2-intake__upload-layout' : 'rf2-intake__stack'}>
          <div className="rf2-intake__stack">
            <div
              className="rf2-intake__drop"
              data-dragging={dragging ? 'true' : 'false'}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                void handleFile(e.dataTransfer.files?.[0]);
              }}
            >
              <span className="rf2-intake__drop-icon" aria-hidden="true">
                <Upload />
              </span>
              <h3 className="rf2-intake__drop-title">
                {parsing ? 'Extracting skills, experience & contact details…' : 'Upload a candidate CV'}
              </h3>
              <p className="rf2-intake__drop-sub">
                Drop a searchable PDF or Word document here, or browse for a file. Maximum size: 10 MB.
              </p>
              <input
                ref={fileInputRef}
                type="file"
                className="rf2-sr-only"
                aria-label="Choose CV file for intake engine"
                accept=".pdf,.doc,.docx"
                disabled={parsing}
                onChange={(e) => {
                  const picked = e.target.files?.[0];
                  e.target.value = '';
                  void handleFile(picked);
                }}
              />
              <div className="rf2-intake__drop-actions">
                <ButtonV2 kind="primary" icon={<Upload />} loading={parsing} onClick={() => fileInputRef.current?.click()}>
                  {parsing ? 'Parsing CV…' : 'Browse CV file'}
                </ButtonV2>
              </div>
            </div>

            <div className="rf2-intake__engine-notes">
              <div className="rf2-intake__engine-note">
                <span className="rf2-intake__icon" data-tone="info"><ClipboardCheck aria-hidden="true" /></span>
                <strong>Review extracted details</strong>
                <span>Confirm the candidate’s contact details, experience, and skills.</span>
              </div>
              <div className="rf2-intake__engine-note">
                <span className="rf2-intake__icon" data-tone="success"><ShieldCheck aria-hidden="true" /></span>
                <strong>Check for duplicates</strong>
                <span>Find existing candidates by email or phone.</span>
              </div>
              <div className="rf2-intake__engine-note">
                <span className="rf2-intake__icon" data-tone="warning"><Target aria-hidden="true" /></span>
                <strong>Find relevant jobs</strong>
                <span>Review open jobs against the candidate’s skills and experience.</span>
              </div>
            </div>
          </div>

          {isPage ? (
            <aside className="rf2-intake__upload-aside" aria-label="Intake batches and guidelines">
              <section className="rf2-intake__section">
                <div className="rf2-intake__section-head">
                  <h3 className="rf2-intake__section-title"><span className="rf2-intake__icon" data-tone="info"><FileText aria-hidden="true" /></span>Recent Intake Batches</h3>
                </div>
                {loadingRecentJobs ? (
                  <p className="rf2-intake__rec-meta">Loading recent batches…</p>
                ) : recentJobs.length === 0 ? (
                  <p className="rf2-intake__rec-meta">No bulk intake batches recorded yet.</p>
                ) : (
                  <ul className="rf2-intake__batch-list">
                    {recentJobs.slice(0, 4).map((job) => (
                      <li key={job.id} className="rf2-intake__batch-item">
                        <div className="rf2-intake__batch-top">
                          <span className="rf2-intake__batch-name">{job.fileName}</span>
                          <StatusChip tone={job.status === 'Completed' ? 'success' : 'info'} label={job.status} />
                        </div>
                        <span className="rf2-intake__rec-meta">
                          {job.validRows || 0} processed · {new Date(job.createdAt).toLocaleDateString()}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="rf2-intake__section">
                <div className="rf2-intake__section-head">
                  <h3 className="rf2-intake__section-title">File requirements</h3>
                </div>
                <ul className="rf2-intake__guide-list">
                  <li>
                    <span className="rf2-intake__icon" data-tone="info"><FileText aria-hidden="true" /></span>
                    <span>Searchable PDF (.pdf)</span>
                  </li>
                  <li>
                    <span className="rf2-intake__icon" data-tone="info"><FileText aria-hidden="true" /></span>
                    <span>Word document (.docx or .doc)</span>
                  </li>
                  <li>
                    <span className="rf2-intake__icon" data-tone="warning"><CircleAlert aria-hidden="true" /></span>
                    <span>Scanned PDFs must have selectable text.</span>
                  </li>
                </ul>
              </section>
            </aside>
          ) : null}
        </div>
      ) : null}

      {/* ── STEP 1: VALIDATE & EDIT DETECTED DATA ── */}
      {step === 1 && profile ? (
        <>
          {isPage ? (
            <div className="rf2-intake__profile-bar">
              <div className="rf2-intake__profile-id">
                <span className="rf2-intake__avatar" aria-hidden="true">{getInitials(fullCandidateName)}</span>
                <div className="rf2-intake__profile-copy">
                  <div className="rf2-intake__profile-badges">
                    <h2 className="rf2-intake__profile-name">{fullCandidateName}</h2>
                    {profile.title ? <StatusChip tone="info" label={profile.title} /> : null}
                    <StatusChip tone="success" label={`Parsed from ${file?.name || 'Manual intake'}`} />
                    {profile.parserSource ? (
                      <StatusChip
                        tone={profile.parserSource === 'legacy' ? 'warning' : 'info'}
                        label={`${parserSourceLabel(profile.parserSource)}${profile.parsingQuality ? ` · ${profile.parsingQuality.toUpperCase()}` : ''}`}
                      />
                    ) : null}
                  </div>
                  <p className="rf2-intake__rec-meta">
                    Stage 2 of 4: Validate and adjust extracted fields before duplicate resolution and vacancy matching.
                  </p>
                </div>
              </div>
              <div className="rf2-intake__profile-actions">
                {initialProfile ? (
                  <ButtonV2
                    kind="secondary"
                    size="sm"
                    icon={<RotateCcw />}
                    onClick={() => {
                      setProfile(JSON.parse(JSON.stringify(initialProfile)) as ExtractedCv);
                      setError(null);
                    }}
                  >
                    Reset to parsed
                  </ButtonV2>
                ) : null}
                {secondaryAction}
                <ButtonV2
                  kind="primary"
                  size="sm"
                  icon={<ArrowRight />}
                  onClick={() => void proceedToMatchStep()}
                >
                  Next: Resolve &amp; Match
                </ButtonV2>
              </div>
            </div>
          ) : (
            <div className="rf2-intake__meta-bar">
              <div className="rf2-intake__file-info">
                <FileText aria-hidden="true" />
                <span>{file?.name || 'Manual candidate intake'}</span>
                {profile.parsingQuality ? (
                  <StatusChip
                    tone={profile.parsingQuality === 'high' ? 'success' : profile.parsingQuality === 'medium' ? 'info' : 'warning'}
                    label={`${profile.parsingQuality} quality${profile.parserSource ? ` · ${parserSourceLabel(profile.parserSource, true)}` : ''}`}
                  />
                ) : null}
              </div>
              {initialProfile ? (
                <ButtonV2
                  kind="secondary"
                  size="sm"
                  icon={<RotateCcw />}
                  onClick={() => {
                    setProfile(JSON.parse(JSON.stringify(initialProfile)) as ExtractedCv);
                    setError(null);
                  }}
                >
                  Reset to parsed
                </ButtonV2>
              ) : null}
            </div>
          )}

          {/* Live validation checklist */}
          <ul className="rf2-intake__checklist" aria-label="Validation checks">
            <li className="rf2-intake__check-item" data-ok={nameValid ? 'true' : 'false'}>
              {nameValid ? <CircleCheck aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
              <span>{nameValid ? 'Name validated' : 'First & Last Name required'}</span>
            </li>
            <li className="rf2-intake__check-item" data-ok={contactValid ? 'true' : 'false'}>
              {contactValid ? <CircleCheck aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
              <span>{contactValid ? 'Contact ready for duplicate check' : 'Email or Phone required'}</span>
            </li>
            <li className="rf2-intake__check-item" data-ok={(profile.skills?.length ?? 0) > 0 ? 'true' : 'false'}>
              <Tags aria-hidden="true" />
              <span>{`${profile.skills?.length ?? 0} skill${(profile.skills?.length ?? 0) === 1 ? '' : 's'} detected`}</span>
            </li>
          </ul>

          <div className={isPage ? 'rf2-intake__editor-layout' : 'rf2-intake__stack'}>
            {/* Left Intelligence Column (Full in page mode) */}
            {isPage ? (
              <aside className="rf2-intake__intel-col" aria-label="AI Clinical Extraction Intelligence">
                <section className="rf2-intake__section rf2-intake__intel-card">
                  <div className="rf2-intake__domain-box">
                    <div className="rf2-intake__section-head">
                      <span className="rf2-intake__eyebrow">AI Clinical Domain</span>
                      <StatusChip tone="info" label="SGH Model" />
                    </div>
                    <strong className="rf2-intake__domain-name">
                      <Sparkles size={14} aria-hidden="true" />
                      <span>{liveDomainDetection?.domain || profile.clinicalDomain || 'Unclassified'}</span>
                    </strong>
                  </div>

                  {/* Parsing Fidelity Gauge */}
                  <div className="rf2-intake__fidelity">
                    <div className="rf2-intake__section-head">
                      <span className="rf2-intake__eyebrow">Parsing Fidelity</span>
                      <strong className="rf2-intake__fidelity-val">
                        {profile.aiSummaryConfidence === undefined
                          ? `${confidencePct}% Detected`
                          : `${confidencePct}% ${confidencePct >= 80 ? 'High Match' : 'Review evidence'}`}
                      </strong>
                    </div>
                    <div className="rf2-intake__bar" role="progressbar" aria-valuenow={confidencePct} aria-valuemin={0} aria-valuemax={100}>
                      <div className="rf2-intake__bar-fill" style={{ width: `${confidencePct}%` }} />
                    </div>
                  </div>

                  {liveDomainDetection?.subspecialties && liveDomainDetection.subspecialties.length > 0 ? (
                    <div className="rf2-intake__intel-block">
                      <span className="rf2-intake__eyebrow">Extracted Subspecialties</span>
                      <div className="rf2-intake__tags">
                        {liveDomainDetection.subspecialties.map((sub) => (
                          <span key={sub} className="rf2-jimp__req-chip">{sub}</span>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {liveDomainDetection?.keyHighlights && liveDomainDetection.keyHighlights.length > 0 ? (
                    <div className="rf2-intake__intel-block">
                      <span className="rf2-intake__eyebrow">Key Credentials &amp; Highlights</span>
                      <div className="rf2-intake__tags">
                        {liveDomainDetection.keyHighlights.map((hl) => (
                          <span key={hl} className="rf2-intake__kw" data-kind="match">✓ {hl}</span>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {scoredJobs.length > 0 && scoredJobs[0].fit.score >= 35 ? (
                    <div className="rf2-intake__intel-block">
                      <div className="rf2-intake__section-head">
                        <span className="rf2-intake__eyebrow">Top AI Position Match</span>
                        <span className="rf2-intake__score" data-level={scoredJobs[0].fit.matchLevel}>
                          {Math.round(scoredJobs[0].fit.score)}% Fit
                        </span>
                      </div>
                      <button
                        type="button"
                        className="rf2-intake__top-match"
                        onClick={() => void proceedToMatchStep()}
                      >
                        <span className="rf2-intake__rec-meta">[{scoredJobs[0].vacancy.vacancyCode}]</span>
                        <strong className="rf2-intake__rec-title">{scoredJobs[0].title}</strong>
                        <span className="rf2-intake__rec-meta">
                          {scoredJobs[0].vacancy.branch?.name || scoredJobs[0].vacancy.location || 'Location not set'}
                          {scoredJobs[0].fit.breakdown.skills.matched.length > 0
                            ? ` · ${scoredJobs[0].fit.breakdown.skills.matched.length} skills aligned`
                            : ''}
                        </span>
                      </button>
                    </div>
                  ) : null}
                </section>
              </aside>
            ) : null}

            {/* Right Main Editable Column */}
            <div className="rf2-intake__stack">
              <section className="rf2-intake__section" aria-label="Detected identity and contact">
                <div className="rf2-intake__section-head">
                  <h3 className="rf2-intake__section-title"><span className="rf2-intake__icon" data-tone="info"><ClipboardCheck aria-hidden="true" /></span>Candidate profile</h3>
                </div>
                <div className="rf2-intake__grid">
                  <InputV2
                    label="First name"
                    required
                    value={profile.firstName ?? ''}
                    onChange={(e) => updateProfile({ firstName: e.target.value })}
                    placeholder="First name"
                  />
                  <InputV2
                    label="Last name"
                    required
                    value={profile.lastName ?? ''}
                    onChange={(e) => updateProfile({ lastName: e.target.value })}
                    placeholder="Last name"
                  />
                  <InputV2
                    label="Email"
                    type="email"
                    value={profile.email ?? ''}
                    onChange={(e) => updateProfile({ email: e.target.value })}
                    placeholder="candidate@example.com"
                  />
                  <InputV2
                    label="Phone"
                    type="tel"
                    value={profile.phone ?? ''}
                    onChange={(e) => updateProfile({ phone: e.target.value })}
                    placeholder="+966 50 123 4567"
                  />
                  <InputV2
                    label="Current title"
                    value={profile.title ?? ''}
                    onChange={(e) => updateProfile({ title: e.target.value })}
                    placeholder="e.g. Senior ICU Nurse"
                  />
                  <InputV2
                    label="Current company"
                    value={profile.currentCompany ?? ''}
                    onChange={(e) => updateProfile({ currentCompany: e.target.value })}
                    placeholder="Hospital or organization"
                  />
                  <InputV2
                    label="Experience (years)"
                    type="number"
                    min={0}
                    max={60}
                    value={profile.experienceYears ?? ''}
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      updateProfile({ experienceYears: raw === '' ? undefined : Math.max(0, Number(raw)) });
                    }}
                    placeholder="e.g. 5"
                  />
                  <InputV2
                    label="Location"
                    value={profile.location ?? ''}
                    onChange={(e) => updateProfile({ location: e.target.value })}
                    placeholder="e.g. Riyadh, Jeddah, Dubai"
                  />
                  <NationalitySelect label="Nationality (optional)" value={nationality} onChange={setNationality} configured={nationalityOptions} />
                  {isPage ? (
                    <>
                      <SelectV2
                        label="Candidate source"
                        value={source}
                        onChange={(e) => {
                          setSource(e.target.value);
                          if (!isReferralSource(e.target.value)) setReferrerName('');
                        }}
                      >
                        {sourceOptions.map((opt) => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </SelectV2>
                      {isReferralSource(source) ? (
                        <InputV2
                          label="Referrer name"
                          required
                          value={referrerName}
                          onChange={(e) => setReferrerName(e.target.value)}
                          placeholder="Who referred this candidate?"
                        />
                      ) : null}
                    </>
                  ) : null}
                </div>
              </section>

              {/* Interactive Skills, Certifications, Languages & Summary */}
              <section className="rf2-intake__section" aria-label="Detected skills and credentials">
                <div className="rf2-intake__section-head">
                  <h3 className="rf2-intake__section-title">
                    <span className="rf2-intake__icon" data-tone="success"><Tags aria-hidden="true" /></span>
                    <span>Detected skills</span>
                  </h3>
                  {profile.clinicalDomain ? (
                    <StatusChip tone="info" label={profile.clinicalDomain} />
                  ) : null}
                </div>

                <div className="rf2-skills-box__well" aria-label="Candidate skills list">
                  {profile.skills && profile.skills.length > 0 ? (
                    profile.skills.map((skill) => {
                      const label = skill;
                      return (
                        <span key={skill} className="rf2-intake__tag">
                          <span>{label}</span>
                          <button
                            type="button"
                            className="rf2-intake__tag-remove"
                            aria-label={`Remove skill ${label}`}
                            onClick={() => removeSkill(skill)}
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </span>
                      );
                    })
                  ) : (
                    <p className="rf2-skills-box__empty">
                      No skills detected yet. Add key skills below to improve open-job matching.
                    </p>
                  )}
                </div>

                <div className="rf2-intake__tag-add">
                  <InputV2
                    label="Add skill"
                    value={newSkill}
                    onChange={(e) => setNewSkill(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addSkill();
                      }
                    }}
                    placeholder="Add skill (e.g. ICU, ACLS, PACS, React)"
                  />
                  <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={addSkill}>
                    Add
                  </ButtonV2>
                </div>

                {/* Certifications */}
                <div className="rf2-intake__tag-add">
                  <InputV2
                    label="Add certification or license"
                    value={newCert}
                    onChange={(e) => setNewCert(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCert();
                      }
                    }}
                    placeholder="e.g. DHA License, BLS, ACLS, SCFHS"
                  />
                  <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={addCert}>
                    Add
                  </ButtonV2>
                </div>
                {profile.certifications && profile.certifications.length > 0 ? (
                  <div className="rf2-intake__tags" aria-label="Candidate certifications list">
                    {profile.certifications.map((cert) => (
                      <span key={cert} className="rf2-intake__tag">
                        <span>{cert}</span>
                        <button
                          type="button"
                          className="rf2-intake__tag-remove"
                          aria-label={`Remove certification ${cert}`}
                          onClick={() => removeCert(cert)}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}

                {/* Spoken Languages & Proficiency Rating */}
                <div className="rf2-intake__lang-add">
                  <div className="rf2-intake__tag-add">
                    <InputV2
                      label="Add spoken language"
                      value={newLanguage}
                      onChange={(e) => setNewLanguage(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addLanguage();
                        }
                      }}
                      placeholder="e.g. Arabic, English"
                    />
                    <ButtonV2 kind="secondary" size="sm" icon={<Languages />} onClick={addLanguage}>
                      Add language
                    </ButtonV2>
                  </div>
                  <div className="rf2-intake__lang-picker">
                    <span className="rf2-intake__lang-picker-label">Level</span>
                    <LanguageRatingStars
                      value={newLanguageLevel}
                      groupLabel="New language level rating"
                      buttonLabelPrefix="New language"
                      starSize={14}
                      onSelect={(star) => setNewLanguageLevel((prev) => (prev === star ? null : star))}
                    />
                    <span className="rf2-intake__lang-level" data-rated={newLanguageLevel ? 'true' : undefined}>
                      {newLanguageLevel ? `${newLanguageLevel}/5 · ${LANGUAGE_LEVEL_LABELS[newLanguageLevel]}` : 'Optional rating'}
                    </span>
                  </div>
                </div>
                {profile.languages && profile.languages.length > 0 ? (
                  <div className="rf2-intake__tags" aria-label="Spoken languages list">
                    {profile.languages.map((lang) => {
                      const parsed = parseLanguageRating(lang);
                      return (
                        <span key={lang} className="rf2-intake__tag rf2-intake__lang-chip">
                          <span className="rf2-intake__lang-name">{parsed.name}</span>
                          <LanguageRatingStars
                            value={parsed.rating}
                            groupLabel={`Proficiency rating for ${parsed.name}`}
                            buttonLabelPrefix={`Rate ${parsed.name}`}
                            starSize={13}
                            onSelect={(star) => rateLanguage(lang, star)}
                          />
                          {parsed.rating ? (
                            <span className="rf2-intake__lang-level" data-rated="true">
                              {parsed.rating}/5 · {LANGUAGE_LEVEL_LABELS[parsed.rating]}
                            </span>
                          ) : null}
                          <button
                            type="button"
                            className="rf2-intake__tag-remove"
                            aria-label={`Remove language ${lang}`}
                            onClick={() => removeLanguage(lang)}
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                ) : null}

                <div className="rf2-intake__section-head">
                  <span className="rf2-intake__rec-reason">Summary &amp; clinical domain</span>
                  <ButtonV2 kind="secondary" size="sm" icon={<RotateCcw />} onClick={refreshDomainAndSummary}>
                    Refresh domain &amp; summary
                  </ButtonV2>
                </div>
                {summaryFeedback ? (
                  <div className="rf2-intake__alert" data-tone="success" role="status">
                    <CircleCheck aria-hidden="true" />
                    <span>{summaryFeedback}</span>
                  </div>
                ) : null}
                <TextareaV2
                  label="Candidate summary"
                  rows={3}
                  value={profile.summary ?? ''}
                  onChange={(e) => updateProfile({ summary: e.target.value })}
                  placeholder="Clinical or professional summary extracted from the CV"
                />
              </section>

              {/* Live Open-Job Fit Preview right inside Step 2 */}
              <section className="rf2-intake__section" aria-label="Live open-job fit preview">
                <div className="rf2-intake__section-head">
                  <h3 className="rf2-intake__section-title">
                    <Briefcase aria-hidden="true" />
                    <span>Live Open-Job Fit Preview ({scoredJobs.length} open jobs evaluated)</span>
                  </h3>
                </div>
                {loadingVacancies ? (
                  <p className="rf2-intake__rec-reason">Loading active open jobs…</p>
                ) : scoredJobs.length === 0 ? (
                  <p className="rf2-intake__rec-reason">No active open jobs in your scope right now. You can still save the candidate to the CV Bank.</p>
                ) : (
                  <ul className="rf2-intake__recs">
                    {scoredJobs.slice(0, 3).map((item, idx) => (
                      <li key={item.vacancy.id} className="rf2-intake__rec">
                        <div className="rf2-intake__rec-top">
                          <div>
                            <p className="rf2-intake__rec-title">{item.title}</p>
                            <p className="rf2-intake__rec-meta">
                              {[item.vacancy.vacancyCode, item.vacancy.department, item.vacancy.branch?.name].filter(Boolean).join(' · ')}
                            </p>
                          </div>
                          <div className="rf2-intake__rec-badges">
                            {idx === 0 && item.fit.score >= 50 ? <StatusChip tone="success" label="Best fit" /> : null}
                            <span className="rf2-intake__score" data-level={item.fit.matchLevel}>
                              {Math.round(item.fit.score)}% Fit
                            </span>
                          </div>
                        </div>
                        {item.fit.breakdown.skills.matched.length > 0 ? (
                          <div className="rf2-intake__kw-row">
                            {item.fit.breakdown.skills.matched.slice(0, 5).map((kw) => (
                              <span key={kw} className="rf2-intake__kw" data-kind="match">✓ {kw}</span>
                            ))}
                          </div>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        </>
      ) : null}

      {/* ── STEP 2: DUPLICATE RESOLUTION & OPEN-JOB RECOMMENDATIONS ── */}
      {step === 2 && profile ? (
        <div className={isPage ? 'rf2-intake__resolve-layout' : 'rf2-intake__stack'}>
          {/* Left Card: Duplicate Verification Panel */}
          <section className="rf2-intake__section" aria-label="Duplicate check results">
            <div className="rf2-intake__section-head">
              <h3 className="rf2-intake__section-title">
                <Link2 aria-hidden="true" />
                <span>Identity &amp; Duplicate Verification</span>
              </h3>
              <div className="rf2-intake__rec-badges">
                {dupResult?.aiInsight ? (
                  <StatusChip
                    tone={dupResult.aiInsight.engine === 'nvidia' ? 'info' : 'neutral'}
                    label={dupResult.aiInsight.engine === 'nvidia' ? 'NVIDIA AI Check' : 'Smart Check'}
                  />
                ) : null}
                {checkingDup ? (
                  <StatusChip tone="neutral" label="Checking…" />
                ) : dupResult?.identityConflict ? (
                  <StatusChip tone="danger" label="Identity conflict" />
                ) : dupResult?.isDuplicate ? (
                  <StatusChip tone="warning" label="Existing match found" />
                ) : dupResult?.matches.length ? (
                  <StatusChip tone="warning" label="Potential match to review" />
                ) : (
                  <StatusChip tone="success" label="Verified unique" />
                )}
              </div>
            </div>

            {checkingDup ? (
              <p className="rf2-intake__rec-reason">Checking contact keys and profile identity against existing bank records…</p>
            ) : dupError ? (
              <div className="rf2-intake__alert" data-tone="warning">
                <TriangleAlert aria-hidden="true" />
                <span>{dupError}</span>
              </div>
            ) : dupResult?.identityConflict ? (
              <>
                <div className="rf2-intake__alert" data-tone="danger" role="alert">
                  <TriangleAlert aria-hidden="true" />
                  <span>
                    Email and phone belong to different existing candidates. Return to Validate &amp; Edit to correct contact information before saving.
                  </span>
                </div>
                {dupResult.aiInsight ? (
                  <div className="rf2-intake__ai-banner" data-engine={dupResult.aiInsight.engine}>
                    <Sparkles size={15} aria-hidden="true" />
                    <span>{dupResult.aiInsight.summary}</span>
                  </div>
                ) : null}
                {dupResult.matches.length > 0 ? (
                  <div className="rf2-intake__dup-opts">
                    {dupResult.matches.map((m) => (
                      <div key={m.candidateId} className="rf2-intake__dup-opt">
                        <div>
                          <p className="rf2-intake__rec-title">
                            <strong>{m.name}</strong> {m.candidateCode ? `(${m.candidateCode})` : ''}
                          </p>
                          <p className="rf2-intake__rec-meta">
                            Matched by: {m.matchedBy.join(' & ') || 'AI identity check'}
                          </p>
                          {m.aiAnalysis?.reason ? (
                            <p className="rf2-intake__rec-reason">{m.aiAnalysis.reason}</p>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            ) : dupResult && dupResult.matches.length > 0 ? (
              <>
                <div className="rf2-intake__alert" data-tone="warning">
                  <TriangleAlert aria-hidden="true" />
                  <span>
                    {dupResult.isDuplicate
                      ? 'An existing candidate profile closely matches this CV. Link this CV to enrich their empty fields and merge skills without creating a duplicate identity.'
                      : 'No exact contact key matched, but identity signals suggest checking these existing records before creating a new profile.'}
                  </span>
                </div>
                {dupResult.aiInsight ? (
                  <div className="rf2-intake__ai-banner" data-engine={dupResult.aiInsight.engine}>
                    <Sparkles size={15} aria-hidden="true" />
                    <span>{dupResult.aiInsight.summary}</span>
                  </div>
                ) : null}
                <div className="rf2-intake__dup-opts" role="radiogroup" aria-label="Duplicate resolution">
                  {dupResult.matches.map((m) => {
                    const selected = decision.kind === 'link' && decision.candidateId === m.candidateId;
                    const confidenceLabel = m.aiAnalysis ? `${m.aiAnalysis.confidence} confidence` : null;
                    return (
                      <label key={m.candidateId} className="rf2-intake__dup-opt" data-selected={selected ? 'true' : 'false'}>
                        <input
                          type="radio"
                          name="intake-dup"
                          checked={selected}
                          onChange={() => setDecision({ kind: 'link', candidateId: m.candidateId })}
                        />
                        <div className="rf2-intake__dup-body">
                          <div className="rf2-intake__dup-head">
                            <p className="rf2-intake__rec-title">
                              Link &amp; enrich <strong>{m.name}</strong> {m.candidateCode ? `(${m.candidateCode})` : ''}
                            </p>
                            {confidenceLabel ? (
                              <StatusChip
                                tone={m.aiAnalysis?.confidence === 'high' ? 'warning' : 'neutral'}
                                label={confidenceLabel}
                              />
                            ) : null}
                          </div>
                          <p className="rf2-intake__rec-meta">
                            {m.matchedBy.length > 0
                              ? `Matched by: ${m.matchedBy.map((k) => `${k === 'email' ? 'same email' : 'same phone'} (${k === 'email' ? dupResult.normalized.email : dupResult.normalized.phone})`).join(' & ')}`
                              : 'Matched via AI name, handle & career overlap'}
                          </p>
                          {m.aiAnalysis?.reason ? (
                            <p className="rf2-intake__rec-reason">{m.aiAnalysis.reason}</p>
                          ) : null}
                          {m.aiAnalysis?.signals.length ? (
                            <div className="rf2-intake__signals">
                              {m.aiAnalysis.signals.map((sig) => (
                                <span key={sig} className="rf2-intake__signal">{sig}</span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      </label>
                    );
                  })}
                  {(isPage && !initialCandidateId) || dupResult.matches.every((m) => m.matchKind === 'ai_suspect') ? (
                    <label className="rf2-intake__dup-opt" data-selected={decision.kind === 'create' ? 'true' : 'false'}>
                      <input
                        type="radio"
                        name="intake-dup"
                        checked={decision.kind === 'create'}
                        onChange={() => setDecision({ kind: 'create' })}
                      />
                      <div>
                        <p className="rf2-intake__rec-title">Create separate candidate profile</p>
                        <p className="rf2-intake__rec-meta">
                          {dupResult.matches.every((m) => m.matchKind === 'ai_suspect')
                            ? 'Choose this if these career overlaps belong to a different person.'
                            : 'Use only if this CV belongs to a distinct person (server rejects duplicate email/phone keys).'}
                        </p>
                      </div>
                    </label>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <div className="rf2-intake__alert" data-tone="success">
                  <CircleCheck aria-hidden="true" />
                  <span>
                    No existing candidate matched {profile.email || profile.phone}. A new candidate record will be created for{' '}
                    <strong>{profile.firstName} {profile.lastName}</strong>.
                  </span>
                </div>
                {dupResult?.aiInsight ? (
                  <div className="rf2-intake__ai-banner" data-engine={dupResult.aiInsight.engine}>
                    <Sparkles size={15} aria-hidden="true" />
                    <span>{dupResult.aiInsight.summary}</span>
                  </div>
                ) : null}
              </>
            )}

            {/* Parsed CV Snapshot Comparison Card */}
            <div className="rf2-intake__parsed-snap">
              <span className="rf2-intake__eyebrow">Parsed CV Record</span>
              <strong className="rf2-intake__rec-title">{fullCandidateName}</strong>
              <span className="rf2-intake__rec-meta">
                {profile.title || 'Title not specified'}
                {profile.experienceYears !== undefined ? ` · ${profile.experienceYears} yrs experience` : ''}
                {profile.location ? ` · ${profile.location}` : ''}
              </span>
            </div>
          </section>

          {/* Right Card: Open-Job Recommendations, 4-Criteria Fit & First Decision */}
          <section className="rf2-intake__section" aria-label="Recommended open jobs">
            <div className="rf2-intake__section-head">
              <h3 className="rf2-intake__section-title">
                <Briefcase aria-hidden="true" />
                <span>Recommended Open Jobs (ranked by skills fit)</span>
              </h3>
              <span className="rf2-intake__rec-meta">{scoredJobs.length} open job{scoredJobs.length === 1 ? '' : 's'}</span>
            </div>

            <ul className="rf2-intake__recs" role="radiogroup" aria-label="Choose open job or CV bank">
              {scoredJobs.map((item, idx) => {
                const selected = selectedVacancyId === item.vacancy.id;
                const matched = item.fit.breakdown.skills.matched;
                const missing = item.fit.breakdown.skills.missing;
                const exp = item.fit.breakdown.experience;
                return (
                  <li
                    key={item.vacancy.id}
                    className="rf2-intake__rec"
                    data-selected={selected ? 'true' : 'false'}
                    onClick={() => {
                      setSelectedVacancyId(item.vacancy.id);
                      setUserPickedVacancy(true);
                    }}
                  >
                    <div className="rf2-intake__rec-top">
                      <label className="rf2-intake__rec-pick">
                        <input
                          type="radio"
                          name="intake-target-job"
                          checked={selected}
                          onChange={() => {
                            setSelectedVacancyId(item.vacancy.id);
                            setUserPickedVacancy(true);
                          }}
                        />
                        <div>
                          <p className="rf2-intake__rec-title">{item.title}</p>
                          <p className="rf2-intake__rec-meta">
                            {[item.vacancy.vacancyCode, item.vacancy.department, item.vacancy.branch?.name].filter(Boolean).join(' · ')}
                          </p>
                        </div>
                      </label>
                      <div className="rf2-intake__rec-badges">
                        {idx === 0 && item.fit.score >= 50 ? <StatusChip tone="success" label="Recommended" /> : null}
                        <span className="rf2-intake__score" data-level={item.fit.matchLevel}>
                          {Math.round(item.fit.score)}% Fit
                        </span>
                      </div>
                    </div>

                    {matched.length > 0 || missing.length > 0 ? (
                      <div className="rf2-intake__kw-row">
                        {matched.slice(0, 6).map((kw) => (
                          <span key={`m-${kw}`} className="rf2-intake__kw" data-kind="match">✓ {kw}</span>
                        ))}
                        {missing.slice(0, 4).map((kw) => (
                          <span key={`x-${kw}`} className="rf2-intake__kw" data-kind="missing">− {kw}</span>
                        ))}
                      </div>
                    ) : null}

                    <p className="rf2-intake__rec-reason">
                      {exp.required > 0
                        ? `${exp.met ? 'Experience fits' : 'Experience gap'}: ${exp.actual} yrs vs ${exp.required}+ yrs required · ${item.fit.summaryText}`
                        : item.fit.summaryText}
                    </p>
                  </li>
                );
              })}

              {/* Save to CV Bank only option */}
              <li
                className="rf2-intake__rec"
                data-selected={selectedVacancyId === 'pool' ? 'true' : 'false'}
                onClick={() => {
                  setSelectedVacancyId('pool');
                  setUserPickedVacancy(true);
                }}
              >
                <div className="rf2-intake__rec-top">
                  <label className="rf2-intake__rec-pick">
                    <input
                      type="radio"
                      name="intake-target-job"
                      checked={selectedVacancyId === 'pool'}
                      onChange={() => {
                        setSelectedVacancyId('pool');
                        setUserPickedVacancy(true);
                      }}
                    />
                    <div>
                      <p className="rf2-intake__rec-title">Save to CV Bank only (no open job yet)</p>
                      <p className="rf2-intake__rec-meta">Store the validated profile and CV file in the talent bank for future matching.</p>
                    </div>
                  </label>
                </div>
              </li>
            </ul>

            {/* 4-Criteria Live Scorecard & JD Skills Gap Analysis for Selected Job */}
            {selectedJob ? (() => {
              const gapAnalysis = serverRoleFit?.aiGapAnalysis ?? buildClientSkillGapFallback(selectedJob, profile);
              const verdictMeta = gapVerdictLabel(gapAnalysis.overallVerdict);
              return (
                <div className="rf2-intake__scorecard">
                  <div className="rf2-intake__section-head">
                    <span className="rf2-intake__section-title">
                      <Sparkles aria-hidden="true" />
                      <span>{selectedJob.title} — 4-Criteria Fit Breakdown</span>
                    </span>
                    <span className="rf2-intake__score" data-level={selectedJob.fit.matchLevel}>
                      {Math.round(selectedJob.fit.score)}% Fit
                    </span>
                  </div>
                  <div className="rf2-intake__bar">
                    <div className="rf2-intake__bar-fill" style={{ width: `${Math.round(selectedJob.fit.score)}%` }} />
                  </div>
                  <div className="rf2-intake__criteria-4">
                    <div className="rf2-intake__crit-tile">
                      <span className="rf2-intake__eyebrow">Skills</span>
                      <strong>{selectedJob.fit.breakdown.skills.percentage}%</strong>
                      <span className="rf2-intake__rec-meta">{selectedJob.fit.breakdown.skills.matched.length} matched</span>
                    </div>
                    <div className="rf2-intake__crit-tile">
                      <span className="rf2-intake__eyebrow">Experience</span>
                      <strong>{profile.experienceYears === undefined ? '—' : `${profile.experienceYears} yrs`}</strong>
                      <span className="rf2-intake__rec-meta">
                        {selectedJob.fit.breakdown.experience.met ? 'Req met' : `Req ${selectedJob.fit.breakdown.experience.required}y`}
                      </span>
                    </div>
                    <div className="rf2-intake__crit-tile">
                      <span className="rf2-intake__eyebrow">Licensure</span>
                      <strong>{profile.certifications?.length || 0} listed</strong>
                      <span className="rf2-intake__rec-meta">
                        {selectedJob.fit.breakdown.certifications.met ? 'Aligned' : 'Review'}
                      </span>
                    </div>
                    <div className="rf2-intake__crit-tile">
                      <span className="rf2-intake__eyebrow">Location</span>
                      <strong>{selectedJob.vacancy.branch?.name || selectedJob.vacancy.location || '—'}</strong>
                      <span className="rf2-intake__rec-meta">
                        {selectedJob.fit.breakdown.location.met ? 'Matched' : 'Relocation'}
                      </span>
                    </div>
                  </div>

                  {/* JD Skills Fit & Gap Analysis */}
                  <div className="rf2-intake__gap-panel" aria-label="Skills fit and gap vs JD">
                    <div className="rf2-intake__section-head">
                      <span className="rf2-intake__section-title">
                        <Target aria-hidden="true" />
                        <span>Skills Fit &amp; Gap vs JD</span>
                      </span>
                      <div className="rf2-intake__rec-badges">
                        <StatusChip
                          tone={gapAnalysis.engine === 'nvidia' ? 'info' : 'neutral'}
                          label={loadingAiGap ? 'Analyzing with NVIDIA AI…' : gapAnalysis.engine === 'nvidia' ? 'NVIDIA AI' : 'Local Analysis'}
                        />
                        <StatusChip tone={verdictMeta.tone} label={verdictMeta.label} />
                      </div>
                    </div>

                    <p className="rf2-intake__rec-reason">{gapAnalysis.summary}</p>

                    {gapAnalysis.directMatches.length > 0 ? (
                      <div className="rf2-intake__gap-group">
                        <span className="rf2-intake__eyebrow">Direct JD matches ({gapAnalysis.directMatches.length})</span>
                        <div className="rf2-intake__kw-row">
                          {gapAnalysis.directMatches.map((skill) => (
                            <span key={`dm-${skill}`} className="rf2-intake__kw" data-kind="match">✓ {skill}</span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {gapAnalysis.transferableMatches.length > 0 ? (
                      <div className="rf2-intake__gap-group">
                        <span className="rf2-intake__eyebrow">Transferable / related capabilities ({gapAnalysis.transferableMatches.length})</span>
                        <ul className="rf2-intake__gap-list">
                          {gapAnalysis.transferableMatches.map((t) => (
                            <li key={`tr-${t.jdSkill}-${t.candidateSkill}`} className="rf2-intake__gap-item" data-kind="transfer">
                              <div className="rf2-intake__gap-item-head">
                                <strong>{t.jdSkill}</strong>
                                <span className="rf2-intake__kw" data-kind="transfer">↔ {t.candidateSkill}</span>
                              </div>
                              {t.rationale ? <p className="rf2-intake__rec-reason">{t.rationale}</p> : null}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}

                    {gapAnalysis.criticalGaps.length > 0 ? (
                      <div className="rf2-intake__gap-group">
                        <span className="rf2-intake__eyebrow">Missing skills &amp; JD gaps ({gapAnalysis.criticalGaps.length})</span>
                        <ul className="rf2-intake__gap-list">
                          {gapAnalysis.criticalGaps.map((g) => (
                            <li key={`gap-${g.skill}`} className="rf2-intake__gap-item" data-severity={g.severity}>
                              <div className="rf2-intake__gap-item-head">
                                <strong>− {g.skill}</strong>
                                <StatusChip
                                  tone={g.severity === 'critical' ? 'danger' : g.severity === 'moderate' ? 'warning' : 'neutral'}
                                  label={g.severity === 'critical' ? 'Core gap' : g.severity === 'moderate' ? 'Moderate gap' : 'Nice-to-have gap'}
                                />
                              </div>
                              {g.reason ? <p className="rf2-intake__rec-reason">{g.reason}</p> : null}
                              {g.interviewProbe ? (
                                <p className="rf2-intake__gap-probe">Screening probe: {g.interviewProbe}</p>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}

                    {gapAnalysis.languageGaps.length > 0 ? (
                      <div className="rf2-intake__gap-group">
                        <span className="rf2-intake__eyebrow">Language alignment vs JD</span>
                        <div className="rf2-intake__kw-row">
                          {gapAnalysis.languageGaps.map((lg) => (
                            <span
                              key={`lg-${lg.language}`}
                              className="rf2-intake__kw"
                              data-kind={lg.status === 'met' ? 'match' : lg.status === 'unrated' ? 'transfer' : 'missing'}
                              title={lg.note}
                            >
                              {lg.language}: {lg.note}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    <p className="rf2-intake__gap-next">
                      <strong>Recommended next step:</strong> {gapAnalysis.recommendedNextStep}
                    </p>
                  </div>
                </div>
              );
            })() : null}

            <SelectV2
              label="Candidate source"
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                if (!isReferralSource(e.target.value)) setReferrerName('');
              }}
            >
              {sourceOptions.map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
            </SelectV2>

            {isPage && isReferralSource(source) ? (
              <InputV2
                label="Referrer name"
                required
                value={referrerName}
                onChange={(e) => setReferrerName(e.target.value)}
                placeholder="Who referred this candidate?"
              />
            ) : null}

            {isPage && selectedJob ? (
              <div className="rf2-intake__decision-box">
                <span className="rf2-intake__eyebrow">First workflow decision</span>
                <div className="rf2-intake__decision-radios" role="radiogroup" aria-label="First workflow decision">
                  <label className="rf2-intake__decision-pill" data-selected={decisionChoice === 'proceed_to_screening'}>
                    <input
                      type="radio"
                      name="intake-first-decision"
                      checked={decisionChoice === 'proceed_to_screening'}
                      onChange={() => setDecisionChoice('proceed_to_screening')}
                    />
                    <span>Proceed to Screening</span>
                  </label>
                  <label className="rf2-intake__decision-pill" data-selected={decisionChoice === 'request_information'}>
                    <input
                      type="radio"
                      name="intake-first-decision"
                      checked={decisionChoice === 'request_information'}
                      onChange={() => setDecisionChoice('request_information')}
                    />
                    <span>Request Information</span>
                  </label>
                  <label className="rf2-intake__decision-pill" data-selected={decisionChoice === 'stop_with_reason'}>
                    <input
                      type="radio"
                      name="intake-first-decision"
                      checked={decisionChoice === 'stop_with_reason'}
                      onChange={() => setDecisionChoice('stop_with_reason')}
                    />
                    <span>Stop with Reason</span>
                  </label>
                </div>

                {decisionChoice === 'request_information' ? (
                  <div className="rf2-intake__grid">
                    <InputV2
                      label="Information needed"
                      required
                      placeholder="e.g. Updated SCFHS licence or expected salary"
                      value={infoNote}
                      onChange={(e) => setInfoNote(e.target.value)}
                    />
                    <InputV2
                      label="Follow-up date (optional)"
                      type="date"
                      value={followUpDate}
                      onChange={(e) => setFollowUpDate(e.target.value)}
                    />
                  </div>
                ) : null}

                {decisionChoice === 'stop_with_reason' ? (
                  <div className="rf2-intake__grid">
                    <SelectV2
                      label="Stop reason"
                      required
                      value={rejectionReason}
                      onChange={(e) => setRejectionReason(e.target.value)}
                    >
                      <option value="">Select reason…</option>
                      {rejectReasonsList.map((reason) => (
                        <option key={reason} value={reason}>{reason}</option>
                      ))}
                    </SelectV2>
                    {needsReasonNote(rejectionReason) ? (
                      <InputV2
                        label="Reason details"
                        required
                        placeholder="Explain why (min 3 chars)"
                        value={rejectionNote}
                        onChange={(e) => setRejectionNote(e.target.value)}
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        </div>
      ) : null}

      {/* ── STEP 3: CONFIRMED ── */}
      {step === 3 && savedResult && profile ? (
        <div className="rf2-intake__done" role="status">
          <span className="rf2-intake__done-icon" aria-hidden="true">
            <CheckCircle2 />
          </span>
          <h3 className="rf2-intake__done-title">
            {savedResult.linked ? 'Candidate linked & CV stored' : 'Candidate created & CV stored'}
          </h3>
          <p className="rf2-intake__done-sub">
            <strong>{profile.firstName} {profile.lastName}</strong>
            {savedResult.candidateCode ? ` (${savedResult.candidateCode})` : ''} has been saved with validated skills
            {selectedJob ? ` and ${savedResult.alreadyOnJob ? 'was already on' : 'applied to'} ${selectedJob.title}.` : ' in the CV Bank.'}
          </p>

          {savedResult.candidateCode ? (
            <div className="rf2-intake__code-copy">
              <span className="rf2-intake__code-pill">{savedResult.candidateCode}</span>
              <ButtonV2
                kind="secondary"
                size="sm"
                icon={copiedCode ? <Check /> : <Copy />}
                onClick={() => void copyCandidateCode(savedResult.candidateCode!)}
              >
                {copiedCode ? 'Copied' : 'Copy code'}
              </ButtonV2>
            </div>
          ) : null}

          <dl className="rf2-intake__done-summary">
            <div>
              <dt>Identity status</dt>
              <dd>{savedResult.linked ? 'Linked to existing profile' : 'New candidate created'}</dd>
            </div>
            <div>
              <dt>CV file</dt>
              <dd>{savedResult.documentId ? savedResult.fileName : 'Manual entry (no file)'}</dd>
            </div>
            <div>
              <dt>Assigned open job</dt>
              <dd>{selectedJob ? `${selectedJob.title} (${Math.round(selectedJob.fit.score)}% Fit)` : 'CV Bank only'}</dd>
            </div>
            <div>
              <dt>Workflow status</dt>
              <dd>{resolveWorkflowLabel(savedResult.workflowAction)}</dd>
            </div>
            <div>
              <dt>Source</dt>
              <dd>{source}</dd>
            </div>
            <div>
              <dt>Skills saved</dt>
              <dd>{profile.skills?.length ? `${profile.skills.length} skills` : 'None added'}</dd>
            </div>
          </dl>

          {profile.skills && profile.skills.length > 0 ? (
            <div className="rf2-intake__tags" aria-label="Saved competencies">
              {profile.skills.slice(0, 8).map((skill) => (
                <span key={skill} className="rf2-jimp__skill-pill">{skill}</span>
              ))}
            </div>
          ) : null}

          {savedResult.linkResult?.filled.length ? (
            <div className="rf2-intake__alert" data-tone="info">
              <CircleCheck aria-hidden="true" />
              <span>
                Enriched empty fields on existing profile: {savedResult.linkResult.filled.map((f) => FIELD_LABEL[f] ?? f).join(', ')}.
              </span>
            </div>
          ) : null}

          {savedResult.linkResult?.conflicts.length ? (
            <div className="rf2-intake__alert" data-tone="warning">
              <TriangleAlert aria-hidden="true" />
              <span>
                Existing bank values preserved for: {savedResult.linkResult.conflicts.map((c) => FIELD_LABEL[c.field] ?? c.field).join(', ')}.
              </span>
            </div>
          ) : null}

          <div className="rf2-intake__done-links">
            <Link
              className="rf2-btn rf2-btn--secondary rf2-btn--sm"
              to={`/candidates/${encodeURIComponent(savedResult.candidateId)}`}
              onClick={isPage ? undefined : onClose}
            >
              <span>Open Candidate Profile</span>
              <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
            {savedResult.applicationId && savedResult.workflowAction === 'proceed_to_screening' ? (
              <Link
                className="rf2-btn rf2-btn--primary rf2-btn--sm"
                to={withReturnTo(`/applications/${encodeURIComponent(savedResult.applicationId)}/screening`, pageReturn)}
                onClick={isPage ? undefined : onClose}
              >
                <Play size={14} aria-hidden="true" />
                <span>Open screening form</span>
              </Link>
            ) : null}
            {savedResult.applicationId ? (
              <Link
                className={savedResult.workflowAction === 'proceed_to_screening' ? 'rf2-btn rf2-btn--secondary rf2-btn--sm' : 'rf2-btn rf2-btn--primary rf2-btn--sm'}
                to={`/applications/${encodeURIComponent(savedResult.applicationId)}`}
                onClick={isPage ? undefined : onClose}
              >
                <span>Open Application File</span>
                <ArrowUpRight size={14} aria-hidden="true" />
              </Link>
            ) : null}
          </div>
        </div>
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

  if (isPage) {
    return body;
  }

  return (
    <DrawerV2
      open={active}
      onClose={() => {
        resetAll();
        onClose();
      }}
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
      confirmClose={() => (parsing || saving ? false : true)}
      primaryAction={primaryAction}
      secondaryAction={secondaryAction}
    >
      {body}
    </DrawerV2>
  );
}

export function CvIntakeEngineDrawer({
  open,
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
      initialVacancyId={initialVacancyId}
      initialCandidateId={initialCandidateId}
      onClose={onClose}
      onCompleted={onCompleted}
    />
  );
}
