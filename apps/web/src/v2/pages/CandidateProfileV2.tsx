import { ACCEPTING_JOB_STATUSES } from '../api/jobs';
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Archive,
  ArrowLeft,
  Briefcase,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  FileSignature,
  FileText,
  Inbox,
  Mail,
  MapPin,
  Phone,
  Plus,
  RotateCw,
  ShieldAlert,
  Target,
} from 'lucide-react';
import type {
  Application,
  Candidate,
  CandidateDocument,
  Interview,
  Offer,
  PaginatedResult,
  Vacancy,
} from '@recruitflow/contracts';
import { deleteApi, getApi, patchApi, postApi } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { RedactedJobOptions } from '../../components/access/RedactedJobOptions';
import { CandidateActivityPanel } from '../../components/candidate/CandidateActivityPanel';
import {
  ScorecardSummary,
  aggregateInterviewScorecards,
  computeInterviewsStats,
} from '../../components/candidate/ScorecardSummary';
import {
  ButtonV2,
  DrawerV2,
  EmptyStateV2,
  ForbiddenStateV2,
  InputV2,
  PaginationBarV2,
  SelectV2,
  SkeletonV2,
  StatusChip,
  TabPanelV2,
  TabsV2,
  TextareaV2,
  type StatusTone,
  type TabV2Item,
} from '../../components/v2';
import { useV2Shell } from '../../components/v2/shell/AppShellV2';
import { useSetBreadcrumbTitle } from '../../context/BreadcrumbContext';
import type { RedactedVacancy } from '../../types/redactedVacancy';
import { fetchVacancyList } from '../../utils/vacancyAccess';
import { stripPay } from '../api/paySafety';
import { useCachedResource } from '../api/useCachedResource';
import { usePaginatedView } from '../api/usePaginatedView';
import { routeActor } from '../destinations';
import { SuggestJobsDrawer } from '../drawers/SuggestJobsDrawer';
import { allowedReturn, withReturnTo } from '../returnTarget';
import { resolveSeat } from '../seat';
import '../styles/v2-layout.css';
import './candidate-profile.css';

type TabKey = 'overview' | 'applications' | 'interviews' | 'offers';

interface SubResource<T> {
  data: T;
  error: string | null;
}

interface DocumentCleanupSummary {
  total: number;
  pending: number;
  completed: number;
  failed: number;
  lastError: string | null;
}

type CandidateProfileRecord = Candidate & {
  anonymizedAt?: string | null;
  documentCleanup?: DocumentCleanupSummary;
};

interface CandidateProfileBundle {
  candidate: CandidateProfileRecord;
  applications: SubResource<Application[]>;
  interviews: SubResource<Interview[]>;
  offers: SubResource<Offer[]>;
  documents: SubResource<CandidateDocument[]>;
  vacancies: Vacancy[];
  redactedVacancies: RedactedVacancy[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function reasonEmbedsCandidatePii(reason: string, candidate: CandidateProfileRecord | null): boolean {
  if (!candidate || !reason.trim()) return false;
  const lower = reason.toLowerCase();
  if (candidate.email && candidate.email.includes('@') && lower.includes(candidate.email.toLowerCase())) {
    return true;
  }
  if (candidate.phone && candidate.phone.trim().length >= 6) {
    const trimmedPhone = candidate.phone.trim();
    if (lower.includes(trimmedPhone.toLowerCase())) return true;
    const phoneDigits = trimmedPhone.replace(/\D/g, '');
    const reasonDigits = reason.replace(/\D/g, '');
    if (phoneDigits.length >= 7 && reasonDigits.includes(phoneDigits)) return true;
  }
  const first = candidate.firstName?.trim() ?? '';
  const last = candidate.lastName?.trim() ?? '';
  const fullName = `${first} ${last}`.trim();
  if (fullName.length > 3 && fullName.toLowerCase() !== 'anonymized candidate' && lower.includes(fullName.toLowerCase())) {
    return true;
  }
  for (const part of [first, last]) {
    if (part.length >= 3 && !['anonymized', 'candidate'].includes(part.toLowerCase())) {
      if (new RegExp(`\\b${escapeRegExp(part)}\\b`, 'i').test(reason)) return true;
    }
  }
  return false;
}

function statusTone(status: string | null | undefined): StatusTone {
  switch (status) {
    case 'Active':
    case 'Accepted':
    case 'Joined':
    case 'Hired':
      return 'success';
    case 'Interview':
    case 'Screening':
    case 'Approved':
    case 'Sent':
      return 'info';
    case 'Offer':
    case 'Pre-Hire':
    case 'Pending Approval':
    case 'On Hold':
      return 'warning';
    case 'Rejected':
    case 'Declined':
    case 'Expired':
    case 'Archived':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function CandidateDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const shellSeat = useV2Shell()?.seat;
  const seat = shellSeat ?? resolveSeat(user);
  const back = allowedReturn(searchParams.get('returnTo'), routeActor(seat, user));
  const backHref = back ?? '/candidates';

  const isAdministrator = Boolean(user?.roles.some((role) => role.code === 'ADMINISTRATOR'));
  const canEditCandidate = isAdministrator || Boolean(user?.permissions.includes('CANDIDATE_EDIT'));
  const canViewApplications = isAdministrator || Boolean(user?.permissions.includes('APPLICATION_VIEW'));
  const canViewInterviews = isAdministrator || Boolean(user?.permissions.includes('VACANCY_VIEW'));
  const canAssign = isAdministrator || (canViewInterviews && Boolean(user?.permissions.includes('APPLICATION_CREATE')));
  const canDeleteCandidate = canEditCandidate;
  const canAnonymizeCandidate = isAdministrator;

  const [attempt, setAttempt] = useState(0);
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [appsPage, setAppsPage] = useState(1);
  const [interviewsPage, setInterviewsPage] = useState(1);
  const [offersPage, setOffersPage] = useState(1);
  const [docsPage, setDocsPage] = useState(1);

  const [isApplyDrawerOpen, setIsApplyDrawerOpen] = useState(canAssign && searchParams.get('assign') === '1');
  const [pickedVacancyId, setSelectedVacancyId] = useState('');
  const [applySubmitting, setApplySubmitting] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  const [isTagDrawerOpen, setIsTagDrawerOpen] = useState(false);
  const [newTag, setNewTag] = useState('');
  const [tagSubmitting, setTagSubmitting] = useState(false);
  const [tagError, setTagError] = useState<string | null>(null);

  const [isArchiveDrawerOpen, setIsArchiveDrawerOpen] = useState(false);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [isAnonymizeDrawerOpen, setIsAnonymizeDrawerOpen] = useState(false);
  const [anonymizeReason, setAnonymizeReason] = useState('');
  const [anonymizePhrase, setAnonymizePhrase] = useState('');
  const [anonymizeConfirmed, setAnonymizeConfirmed] = useState(false);
  const [anonymizeSubmitting, setAnonymizeSubmitting] = useState(false);
  const [anonymizeError, setAnonymizeError] = useState<string | null>(null);
  const [anonymizeSuccess, setAnonymizeSuccess] = useState<string | null>(null);
  const [cleanupRetrying, setCleanupRetrying] = useState(false);

  const [isSuggestJobsOpen, setIsSuggestJobsOpen] = useState(false);
  const [retryingSection, setRetryingSection] = useState<string | null>(null);

  const SKILLS_VISIBLE = 12;
  const [skillsExpanded, setSkillsExpanded] = useState(false);

  const validCandidateId = id && id !== 'undefined' && id !== 'null' ? id : null;

  const profileRes = useCachedResource<CandidateProfileBundle>({
    key: `candidate-profile:${id}:a=${canViewApplications ? 1 : 0}:i=${canViewInterviews ? 1 : 0}:g=${canAssign ? 1 : 0}`,
    enabled: Boolean(validCandidateId),
    attempt,
    userId: user?.id ?? null,
    fetcher: async () => {
      const candidateObj = stripPay(await getApi<Candidate>(`/candidates/${encodeURIComponent(id)}`));
      const [appsRes, interviewsRes, offersRes, vacsRes, documentsRes] = await Promise.allSettled([
        canViewApplications
          ? getApi<PaginatedResult<Application>>(`/applications?candidateId=${encodeURIComponent(id)}&page=1&pageSize=100`)
          : Promise.reject(new Error('Application history is not available for your role.')),
        canViewInterviews
          ? getApi<Interview[]>(`/interviews?candidateId=${encodeURIComponent(id)}`)
          : Promise.reject(new Error('Interviews are not available for your role.')),
        canViewApplications
          ? getApi<Offer[]>(`/offers?candidateId=${encodeURIComponent(id)}`)
          : Promise.reject(new Error('Offers are not available for your role.')),
        canAssign && canViewInterviews
          ? fetchVacancyList()
          : Promise.reject(new Error('Job choices are not available for your role.')),
        getApi<CandidateDocument[]>(`/documents/candidate/${encodeURIComponent(id)}`),
      ]);

      return {
        candidate: candidateObj,
        applications: appsRes.status === 'fulfilled'
          ? { data: stripPay(appsRes.value.data ?? []), error: null }
          : { data: [], error: (appsRes.reason as Error)?.message || 'Failed to load applications.' },
        interviews: interviewsRes.status === 'fulfilled'
          ? { data: Array.isArray(interviewsRes.value) ? interviewsRes.value : [], error: null }
          : { data: [], error: (interviewsRes.reason as Error)?.message || 'Failed to load interviews.' },
        offers: offersRes.status === 'fulfilled'
          ? { data: stripPay(Array.isArray(offersRes.value) ? offersRes.value : []), error: null }
          : { data: [], error: (offersRes.reason as Error)?.message || 'Failed to load offers.' },
        documents: documentsRes.status === 'fulfilled'
          ? { data: Array.isArray(documentsRes.value) ? documentsRes.value : [], error: null }
          : { data: [], error: (documentsRes.reason as Error)?.message || 'Failed to load documents.' },
        vacancies: vacsRes.status === 'fulfilled' ? vacsRes.value.full : [],
        redactedVacancies: vacsRes.status === 'fulfilled' ? vacsRes.value.redacted : [],
      };
    },
  });

  const bundle = profileRes.kind === 'ready' ? profileRes.data : null;
  const candidate = bundle?.candidate ?? null;
  const applications = useMemo(() => bundle?.applications.data ?? [], [bundle]);
  const applicationsError = bundle?.applications.error ?? null;
  const interviews = useMemo(() => bundle?.interviews.data ?? [], [bundle]);
  const interviewsError = bundle?.interviews.error ?? null;
  const offers = useMemo(() => bundle?.offers.data ?? [], [bundle]);
  const offersError = bundle?.offers.error ?? null;
  const documents = useMemo(() => bundle?.documents.data ?? [], [bundle]);
  const documentsError = bundle?.documents.error ?? null;
  const vacancies = useMemo(() => (bundle?.vacancies ?? []).filter(job => ACCEPTING_JOB_STATUSES.some(status => status === job.status) && !applications.some(a => a.vacancyId === job.id)), [bundle, applications]);
  const redactedVacancies = useMemo(() => bundle?.redactedVacancies ?? [], [bundle]);

  const candidateDisplayName = candidate
    ? [candidate.firstName, candidate.lastName].filter(Boolean).join(' ').trim() || 'Candidate'
    : 'Candidate';

  useSetBreadcrumbTitle(candidateDisplayName);

  useEffect(() => {
    setSkillsExpanded(false);
    setAppsPage(1);
    setInterviewsPage(1);
    setOffersPage(1);
    setDocsPage(1);
  }, [id]);

  const selectedVacancyId = vacancies.some(job => job.id === pickedVacancyId)
    ? pickedVacancyId : vacancies[0]?.id ?? '';

  const interviewStats = useMemo(() => computeInterviewsStats(interviews), [interviews]);
  const appsPager = usePaginatedView({ items: applications, page: appsPage, cacheKeyPrefix: `cp:${id}:apps` });
  const interviewsPager = usePaginatedView({ items: interviews, page: interviewsPage, cacheKeyPrefix: `cp:${id}:ints` });
  const offersPager = usePaginatedView({ items: offers, page: offersPage, cacheKeyPrefix: `cp:${id}:offers` });
  const docsPager = usePaginatedView({ items: documents, page: docsPage, cacheKeyPrefix: `cp:${id}:docs` });

  const patchBundle = (updater: (prev: CandidateProfileBundle) => CandidateProfileBundle) => {
    if (!bundle) return;
    profileRes.setData(updater(bundle));
  };

  const retryApplications = async () => {
    if (!validCandidateId || !canViewApplications || !bundle) return;
    setRetryingSection('applications');
    try {
      const res = await getApi<PaginatedResult<Application>>(`/applications?candidateId=${encodeURIComponent(validCandidateId)}&page=1&pageSize=100`);
      patchBundle((prev) => ({ ...prev, applications: { data: stripPay(res.data ?? []), error: null } }));
    } catch (err: unknown) {
      patchBundle((prev) => ({ ...prev, applications: { data: [], error: (err as Error).message || 'Failed to load applications.' } }));
    } finally {
      setRetryingSection(null);
    }
  };

  const retryInterviews = async () => {
    if (!validCandidateId || !canViewInterviews || !bundle) return;
    setRetryingSection('interviews');
    try {
      const rows = await getApi<Interview[]>(`/interviews?candidateId=${encodeURIComponent(validCandidateId)}`);
      patchBundle((prev) => ({ ...prev, interviews: { data: Array.isArray(rows) ? rows : [], error: null } }));
    } catch (err: unknown) {
      patchBundle((prev) => ({ ...prev, interviews: { data: [], error: (err as Error).message || 'Failed to load interviews.' } }));
    } finally {
      setRetryingSection(null);
    }
  };

  const retryOffers = async () => {
    if (!validCandidateId || !canViewApplications || !bundle) return;
    setRetryingSection('offers');
    try {
      const rows = await getApi<Offer[]>(`/offers?candidateId=${encodeURIComponent(validCandidateId)}`);
      patchBundle((prev) => ({ ...prev, offers: { data: stripPay(Array.isArray(rows) ? rows : []), error: null } }));
    } catch (err: unknown) {
      patchBundle((prev) => ({ ...prev, offers: { data: [], error: (err as Error).message || 'Failed to load offers.' } }));
    } finally {
      setRetryingSection(null);
    }
  };

  const retryDocuments = async () => {
    if (!validCandidateId || !bundle) return;
    setRetryingSection('documents');
    try {
      const rows = await getApi<CandidateDocument[]>(`/documents/candidate/${encodeURIComponent(validCandidateId)}`);
      patchBundle((prev) => ({ ...prev, documents: { data: Array.isArray(rows) ? rows : [], error: null } }));
    } catch (err: unknown) {
      patchBundle((prev) => ({ ...prev, documents: { data: [], error: (err as Error).message || 'Failed to load documents.' } }));
    } finally {
      setRetryingSection(null);
    }
  };

  const handleApply = async (e: FormEvent) => {
    e.preventDefault();
    if (!canAssign || !validCandidateId || !selectedVacancyId) return;
    setApplySubmitting(true);
    setApplyError(null);
    try {
      await postApi('/applications', { candidateId: validCandidateId, vacancyId: selectedVacancyId });
      setIsApplyDrawerOpen(false);
      setAttempt((n) => n + 1);
    } catch (err: unknown) {
      setApplyError((err as Error).message || 'Failed to submit application.');
    } finally {
      setApplySubmitting(false);
    }
  };

  const handleAddTag = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = newTag.replace(/[\u00a0\u2007\u202f]/g, ' ').trim().replace(/\s+/g, ' ');
    if (!canEditCandidate || !validCandidateId || !candidate || !cleaned) return;

    setTagSubmitting(true);
    setTagError(null);
    const currentSkills = candidate.skills ?? [];
    const cleanedKey = cleaned.toLowerCase();
    const alreadyPresent = currentSkills.some(
      (s) => s.replace(/[\u00a0\u2007\u202f]/g, ' ').trim().replace(/\s+/g, ' ').toLowerCase() === cleanedKey,
    );
    const updatedSkills = alreadyPresent ? currentSkills : [...currentSkills, cleaned];

    try {
      const updated = stripPay(await patchApi<Candidate>(`/candidates/${encodeURIComponent(validCandidateId)}`, {
        skills: updatedSkills,
      }));
      patchBundle((prev) => ({ ...prev, candidate: updated }));
      setNewTag('');
      setIsTagDrawerOpen(false);
      setSkillsExpanded(true);
    } catch (err: unknown) {
      setTagError((err as Error).message || 'Failed to add candidate skill.');
    } finally {
      setTagSubmitting(false);
    }
  };

  const handleDeleteCandidate = async () => {
    if (!validCandidateId || !canDeleteCandidate) return;
    setDeleteSubmitting(true);
    setDeleteError(null);
    try {
      await deleteApi(`/candidates/${encodeURIComponent(validCandidateId)}`);
      navigate(backHref, { replace: true });
    } catch (err: unknown) {
      setDeleteError((err as Error).message || 'Failed to archive candidate.');
      setIsArchiveDrawerOpen(false);
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const trimmedAnonymizeReason = anonymizeReason.trim();
  const anonymizeReasonHasPii = reasonEmbedsCandidatePii(trimmedAnonymizeReason, candidate);
  const anonymizeReasonError = trimmedAnonymizeReason.length > 0 && trimmedAnonymizeReason.length < 10
    ? 'Enter at least 10 characters.'
    : trimmedAnonymizeReason.length > 1000
      ? 'Reason must be at most 1000 characters.'
      : anonymizeReasonHasPii
        ? 'Do not include the candidate’s name, email, or phone number in the reason.'
        : undefined;
  const canSubmitAnonymize = Boolean(
    canAnonymizeCandidate
    && validCandidateId
    && trimmedAnonymizeReason.length >= 10
    && trimmedAnonymizeReason.length <= 1000
    && !anonymizeReasonHasPii
    && anonymizePhrase.trim() === 'ANONYMIZE'
    && anonymizeConfirmed
    && !anonymizeSubmitting,
  );

  const handleAnonymizeCandidate = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmitAnonymize || !validCandidateId) return;
    setAnonymizeSubmitting(true);
    setAnonymizeError(null);
    try {
      await postApi(`/candidates/${encodeURIComponent(validCandidateId)}/anonymize`, {
        reason: trimmedAnonymizeReason,
        confirmed: true,
        confirmationPhrase: anonymizePhrase.trim(),
      });
      setIsAnonymizeDrawerOpen(false);
      setAnonymizeSuccess('Candidate personal data has been permanently anonymized.');
      setAttempt((n) => n + 1);
    } catch (err: unknown) {
      setAnonymizeError((err as Error).message || 'Failed to anonymize candidate.');
    } finally {
      setAnonymizeSubmitting(false);
    }
  };

  const handleRetryCleanup = async () => {
    if (!canAnonymizeCandidate || !validCandidateId || cleanupRetrying) return;
    setCleanupRetrying(true);
    setAnonymizeError(null);
    try {
      await postApi(`/candidates/${encodeURIComponent(validCandidateId)}/anonymize`, {
        reason: 'Retry pending document file cleanup',
        confirmed: true,
        confirmationPhrase: 'ANONYMIZE',
      });
      setAttempt((n) => n + 1);
    } catch (err: unknown) {
      setAnonymizeError((err as Error).message || 'Failed to retry document cleanup.');
    } finally {
      setCleanupRetrying(false);
    }
  };

  if (profileRes.kind === 'loading') {
    return (
      <div className="rf2-jobs rf2-cp">
        <SkeletonV2 lines={8} label="Loading candidate…" />
      </div>
    );
  }

  if (profileRes.kind === 'error' || !candidate) {
    const errMessage = profileRes.kind === 'error'
      ? ((profileRes.error as { message?: string })?.message || 'Failed to load candidate details.')
      : 'Candidate not found.';
    const isForbidden =
      (profileRes.kind === 'error' && (profileRes.error as { statusCode?: number })?.statusCode === 403) ||
      errMessage.toLowerCase().includes('denied') ||
      errMessage.toLowerCase().includes('permission') ||
      errMessage.includes('403');

    return (
      <div className="rf2-jobs rf2-cp">
        {isForbidden ? (
          <ForbiddenStateV2
            title="Access Restricted"
            body="You do not have the required permissions to view this candidate profile."
            action={<ButtonV2 kind="secondary" icon={<ArrowLeft />} onClick={() => navigate(backHref)}>Back to Candidates</ButtonV2>}
          />
        ) : (
          <EmptyStateV2
            title="Candidate Not Found"
            body="The requested candidate profile does not exist or has been removed."
            action={<ButtonV2 kind="secondary" icon={<ArrowLeft />} onClick={() => navigate(backHref)}>Back to Candidates</ButtonV2>}
          />
        )}
      </div>
    );
  }

  const fullName = candidateDisplayName;
  const isAnonymized = Boolean(candidate.anonymizedAt);
  const cleanupSummary = candidate.documentCleanup;
  const cleanupState: 'Pending' | 'Completed' | 'Failed' = cleanupSummary
    ? cleanupSummary.failed > 0
      ? 'Failed'
      : cleanupSummary.pending > 0
        ? 'Pending'
        : 'Completed'
    : 'Completed';
  const avatarInitials = [candidate.firstName?.[0], candidate.lastName?.[0]].filter(Boolean).join('').toUpperCase() || 'C';
  const skills = candidate.skills ?? [];
  const visibleSkills = skillsExpanded ? skills : skills.slice(0, SKILLS_VISIBLE);
  const subtitle = [candidate.candidateCode, candidate.currentTitle, candidate.currentCompany, candidate.location]
    .filter(Boolean)
    .join(' · ');

  const tabItems: TabV2Item[] = [
    { key: 'overview', label: 'Overview', controls: 'tabpanel-overview' },
    { key: 'applications', label: 'Applications', count: !canViewApplications || applicationsError ? undefined : applications.length, controls: 'tabpanel-applications' },
    { key: 'interviews', label: 'Interviews', count: !canViewInterviews || interviewsError ? undefined : interviews.length, controls: 'tabpanel-interviews' },
    { key: 'offers', label: 'Offers', count: !canViewApplications || offersError ? undefined : offers.length, controls: 'tabpanel-offers' },
  ];

  const contactItems: Array<{ label: string; value: string; icon: ReactNode }> = [];
  if (candidate.email) contactItems.push({ label: 'Email', value: candidate.email, icon: <Mail aria-hidden="true" /> });
  if (candidate.phone) contactItems.push({ label: 'Phone', value: candidate.phone, icon: <Phone aria-hidden="true" /> });
  if (candidate.location) contactItems.push({ label: 'Location', value: candidate.location, icon: <MapPin aria-hidden="true" /> });
  if (candidate.currentTitle) contactItems.push({ label: 'Current Role', value: candidate.currentTitle, icon: <Briefcase aria-hidden="true" /> });
  if (candidate.currentCompany) contactItems.push({ label: 'Current Company', value: candidate.currentCompany, icon: <Building2 aria-hidden="true" /> });
  if (candidate.experienceYears != null) contactItems.push({ label: 'Experience', value: `${candidate.experienceYears} years`, icon: <Clock aria-hidden="true" /> });
  if (candidate.source) contactItems.push({ label: 'Source / Channel', value: candidate.source, icon: <Inbox aria-hidden="true" /> });
  if (candidate.consentStatus) contactItems.push({ label: 'Consent Status', value: `${candidate.consentStatus} · Recorded`, icon: <CheckCircle2 aria-hidden="true" /> });
  if (candidate.consentCapturedAt) contactItems.push({ label: 'Consent Captured', value: new Date(candidate.consentCapturedAt).toLocaleDateString(), icon: <CheckCircle2 aria-hidden="true" /> });
  if (candidate.consentSource) contactItems.push({ label: 'Consent Source', value: candidate.consentSource, icon: <FileText aria-hidden="true" /> });
  if (candidate.availability) contactItems.push({ label: 'Availability', value: candidate.availability, icon: <Calendar aria-hidden="true" /> });
  if (candidate.createdAt) contactItems.push({ label: 'Profile Created', value: new Date(candidate.createdAt).toLocaleDateString(), icon: <Clock aria-hidden="true" /> });

  const renderApplications = () => {
    if (!canViewApplications) {
      return <ForbiddenStateV2 title="Applications unavailable" body="Application history is not available for your role." />;
    }
    if (retryingSection === 'applications') {
      return <SkeletonV2 lines={4} label="Reloading applications…" />;
    }
    if (applicationsError) {
      return (
        <div role="alert" className="rf2-cp__card">
          <p className="rf2-form-error">{applicationsError}</p>
          <div>
            <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={() => void retryApplications()}>Retry</ButtonV2>
          </div>
        </div>
      );
    }
    if (applications.length === 0) {
      return (
        <EmptyStateV2
          headingLevel={3}
          title="No applications"
          body="This person is not on a job yet."
          action={canAssign ? <ButtonV2 size="sm" icon={<Plus />} onClick={() => setIsApplyDrawerOpen(true)}>Assign to job</ButtonV2> : undefined}
        />
      );
    }
    return (
      <section className="rf2-panel">
        <div className="rf2-cp__card-head" style={{ padding: 'var(--rf2-space-2)' }}>
          <h3 className="rf2-cp__card-title">Applications ({applications.length})</h3>
          {canAssign && !isAnonymized ? (
            <div className="rf2-cp__actions" style={{ gap: '0.5rem' }}>
              <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={() => setIsApplyDrawerOpen(true)}>
                Consider for another job
              </ButtonV2>
              {canEditCandidate ? (
                <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={withReturnTo(`/candidates/upload-cv?candidateId=${encodeURIComponent(candidate.id)}`, back)}>
                  Update CV
                </Link>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="rf2-jscroll" role="region" aria-label="Candidate applications table">
          <table className="rf2-jtable" aria-label="Candidate applications table">
            <thead>
              <tr>
                <th scope="col">Position Title</th>
                <th scope="col">Stage</th>
                <th scope="col">Owner</th>
                <th scope="col">Next action / history</th>
                <th scope="col">Status</th>
                <th scope="col">Action</th>
              </tr>
            </thead>
            <tbody>
              {appsPager.pageRows.map((app) => {
                const readinessNote = app.readiness?.blockingReasons?.[0]
                  ?? app.readiness?.nextAction?.label
                  ?? (app.stage === 'Rejected' && app.rejectionReason ? `Rejected: ${app.rejectionReason}` : null)
                  ?? app.lastActivityLabel
                  ?? 'Application submitted';
                return (
                  <tr key={app.id}>
                    <th scope="row">
                      <span className="rf2-jtable__name">{app.positionTitle || 'Position not specified'}</span>
                      {app.vacancyCode ? <span className="rf2-jtable__sub">{app.vacancyCode}</span> : null}
                    </th>
                    <td>
                      <StatusChip tone={statusTone(app.stage)} label={app.stage} />
                      {app.reopenedAt ? <span className="rf2-jtable__sub">Reopened</span> : null}
                    </td>
                    <td>{app.primaryRecruiterName || 'Unassigned'}</td>
                    <td>{readinessNote}</td>
                    <td>
                      <StatusChip
                        tone={app.stage === 'Rejected' || app.stage === 'Withdrawn' ? 'neutral' : 'success'}
                        label={app.stage === 'Rejected' || app.stage === 'Withdrawn' ? 'Closed' : 'Active'}
                      />
                    </td>
                    <td>
                      <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={withReturnTo(`/applications/${app.id}`, back)}>
                        View application
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <PaginationBarV2
          ariaLabel="Candidate applications pagination"
          itemLabel="applications"
          page={appsPager.safePage}
          pageCount={appsPager.pageCount}
          start={appsPager.start}
          end={appsPager.end}
          total={appsPager.total}
          onPageChange={setAppsPage}
        />
      </section>
    );
  };

  return (
    <div className="rf2-jobs rf2-cp">
      <Link className="rf2-cp__back" to={backHref}>
        <ArrowLeft size={15} aria-hidden="true" />
        <span>Back</span>
      </Link>

      <header className="rf2-cp__hero rf2-cp__hero--ocean">
        <svg className="rf2-cp__hero-wave" viewBox="0 0 600 220" preserveAspectRatio="none" aria-hidden="true">
          <path d="M40 220 C 160 120, 260 210, 390 95 C 470 25, 535 110, 620 20" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.22" />
          <path d="M70 230 C 190 135, 290 220, 420 110 C 500 40, 560 125, 640 40" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.16" />
          <path d="M100 240 C 220 150, 315 230, 445 125 C 520 55, 580 140, 650 55" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.12" />
          <path d="M10 210 C 140 95, 250 185, 375 75 C 455 5, 520 90, 600 5" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.20" />
        </svg>
        <div className="rf2-cp__identity">
          <span className="rf2-cp__avatar" aria-hidden="true">{avatarInitials}</span>
          <div style={{ minWidth: 0 }}>
            <p className="rf2-cp__eyebrow">Saudi German Health · Candidate profile</p>
            <div className="rf2-cp__title-row">
              <h1 className="rf2-cp__name">{fullName}</h1>
              <StatusChip tone={statusTone(candidate.status)} label={candidate.status} />
            </div>
            {subtitle ? <p className="rf2-cp__sub">{subtitle}</p> : null}
          </div>
        </div>
        <div className="rf2-cp__actions">
          {!isAnonymized ? (
            <>
              <ButtonV2 kind="secondary" size="sm" icon={<Target />} onClick={() => setIsSuggestJobsOpen(true)}>
                Find matching roles
              </ButtonV2>
              {canAssign ? (
                <ButtonV2 size="sm" icon={<Plus />} onClick={() => setIsApplyDrawerOpen(true)}>
                  Assign to job
                </ButtonV2>
              ) : null}
              {canDeleteCandidate ? (
                <ButtonV2
                  kind="secondary"
                  size="sm"
                  icon={<Archive />}
                  onClick={() => {
                    setDeleteError(null);
                    setIsArchiveDrawerOpen(true);
                  }}
                >
                  Archive candidate
                </ButtonV2>
              ) : null}
              {canAnonymizeCandidate ? (
                <ButtonV2
                  kind="danger-outline"
                  size="sm"
                  icon={<ShieldAlert />}
                  onClick={() => {
                    setAnonymizeReason('');
                    setAnonymizePhrase('');
                    setAnonymizeConfirmed(false);
                    setAnonymizeError(null);
                    setIsAnonymizeDrawerOpen(true);
                  }}
                >
                  Anonymize candidate
                </ButtonV2>
              ) : null}
            </>
          ) : null}
        </div>
      </header>

      {anonymizeSuccess ? (
        <p className="rf2-cp__notice--success" role="status">{anonymizeSuccess}</p>
      ) : null}

      {isAnonymized ? (
        <section className="rf2-cp__anonymized-banner" aria-label="Candidate anonymization status">
          <div className="rf2-cp__anonymized-meta">
            <StatusChip tone="danger" label="Anonymized" />
            <span className="rf2-cp__card-hint">
              Personal data erased on {new Date(candidate.anonymizedAt!).toLocaleDateString()}.
            </span>
          </div>
          <div className="rf2-cp__cleanup-row">
            <StatusChip
              tone={cleanupState === 'Completed' ? 'success' : cleanupState === 'Pending' ? 'warning' : 'danger'}
              label={`Document cleanup: ${cleanupState}`}
            />
            {cleanupState === 'Failed' && cleanupSummary?.lastError ? (
              <span className="rf2-cp__card-hint">{cleanupSummary.lastError}</span>
            ) : null}
            {canAnonymizeCandidate && cleanupState !== 'Completed' ? (
              <ButtonV2
                kind="secondary"
                size="sm"
                icon={<RotateCw />}
                loading={cleanupRetrying}
                onClick={() => void handleRetryCleanup()}
              >
                Retry cleanup
              </ButtonV2>
            ) : null}
          </div>
        </section>
      ) : null}

      {deleteError ? (
        <p className="rf2-form-error" role="alert">Candidate archive failed: {deleteError}</p>
      ) : null}

      {applicationsError ? (
        <p className="rf2-cp__card-hint">Application history could not be checked.</p>
      ) : null}

      <div className="rf2-cp__layout">
        <div className="rf2-cp__main">
          <TabsV2
            ariaLabel="Candidate sections"
            items={tabItems}
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as TabKey)}
          />

          <TabPanelV2 id="tabpanel-overview" labelledBy="rf2-tab-overview" hidden={activeTab !== 'overview'}>
            <div className="rf2-cp__stack">
              <div className="rf2-cp__bento">
                <section className="rf2-cp__card" aria-labelledby="cp-details-h">
                  <div>
                    <h2 id="cp-details-h" className="rf2-cp__card-title">Personal details</h2>
                    <p className="rf2-cp__card-hint">Source and consent are included when they are on file.</p>
                  </div>
                  {contactItems.length === 0 ? (
                    <EmptyStateV2
                      headingLevel={3}
                      title="No details recorded"
                      body="No contact or profile details have been recorded for this candidate."
                    />
                  ) : (
                    <dl className="rf2-cp__facts">
                      {contactItems.map((item) => (
                        <div key={item.label} className="rf2-cp__fact">
                          <dt>{item.icon}{item.label}</dt>
                          <dd>{item.value}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </section>

                <div className="rf2-cp__stack">
                  <section className="rf2-cp__card" aria-label="Skills">
                    <div className="rf2-cp__card-head">
                      <h2 className="rf2-cp__card-title">Skills</h2>
                      {canEditCandidate && !isAnonymized ? (
                        <ButtonV2
                          kind="secondary"
                          size="sm"
                          icon={<Plus />}
                          aria-label="Add tag"
                          onClick={() => {
                            setTagError(null);
                            setIsTagDrawerOpen(true);
                          }}
                        >
                          Add
                        </ButtonV2>
                      ) : null}
                    </div>
                    {skills.length === 0 ? (
                      <p className="rf2-cp__card-hint">No skills recorded yet.</p>
                    ) : (
                      <>
                        <div className="rf2-cp__skills">
                          {visibleSkills.map((skill) => (
                            <span key={skill} className="rf2-cp__skill">{skill}</span>
                          ))}
                        </div>
                        {skills.length > SKILLS_VISIBLE ? (
                          <div>
                            <ButtonV2
                              kind="tertiary"
                              size="sm"
                              aria-expanded={skillsExpanded}
                              onClick={() => setSkillsExpanded((current) => !current)}
                            >
                              {skillsExpanded ? 'Show fewer skills' : `Show all ${skills.length} skills`}
                            </ButtonV2>
                          </div>
                        ) : null}
                      </>
                    )}
                  </section>

                  <section className="rf2-cp__card" aria-label="Documents">
                    <div className="rf2-cp__card-head">
                      <h2 className="rf2-cp__card-title">CV &amp; Documents</h2>
                      <Link className="rf2-link" to={withReturnTo(`/candidates/${encodeURIComponent(candidate.id)}/documents`, back)}>
                        Documents
                      </Link>
                    </div>
                    {retryingSection === 'documents' ? (
                      <SkeletonV2 lines={3} label="Loading documents…" />
                    ) : documentsError ? (
                      <div role="alert" className="rf2-cp__stack">
                        <p className="rf2-form-error">{documentsError}</p>
                        <div>
                          <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={() => void retryDocuments()}>Retry</ButtonV2>
                        </div>
                      </div>
                    ) : documents.length === 0 ? (
                      <EmptyStateV2 headingLevel={3} title="No documents" body="No documents have been recorded for this person." />
                    ) : (
                      <>
                        <ul className="rf2-cp__docs">
                          {docsPager.pageRows.map((doc) => (
                            <li key={doc.id} className="rf2-cp__doc">
                              <span className="rf2-cp__doc-badge" aria-hidden="true">DOC</span>
                              <div className="rf2-cp__doc-copy">
                                <span className="rf2-cp__doc-name">{doc.fileName}</span>
                                {doc.documentType ? <span className="rf2-cp__card-hint">{doc.documentType}</span> : null}
                              </div>
                            </li>
                          ))}
                        </ul>
                        <PaginationBarV2
                          compact
                          ariaLabel="Candidate documents pagination"
                          page={docsPager.safePage}
                          pageCount={docsPager.pageCount}
                          start={docsPager.start}
                          end={docsPager.end}
                          total={docsPager.total}
                          onPageChange={setDocsPage}
                        />
                      </>
                    )}
                  </section>
                </div>
              </div>

              <section className="rf2-cp__stack" aria-label="Applications">
                {canViewApplications && !applicationsError && applications[0] ? (
                  <div className="rf2-cp__card-head">
                    <span />
                    <Link className="rf2-link" to={withReturnTo(`/applications/${applications[0].id}`, back)}>
                      Review application
                    </Link>
                  </div>
                ) : null}
                {renderApplications()}
              </section>
            </div>
          </TabPanelV2>

          <TabPanelV2 id="tabpanel-applications" labelledBy="rf2-tab-applications" hidden={activeTab !== 'applications'}>
            {renderApplications()}
          </TabPanelV2>

          <TabPanelV2 id="tabpanel-interviews" labelledBy="rf2-tab-interviews" hidden={activeTab !== 'interviews'}>
            {!canViewInterviews ? (
              <ForbiddenStateV2 title="Interviews unavailable" body="Interviews are not available for your role." />
            ) : retryingSection === 'interviews' ? (
              <SkeletonV2 lines={4} label="Loading interviews…" />
            ) : interviewsError ? (
              <div role="alert" className="rf2-cp__card">
                <p className="rf2-form-error">{interviewsError}</p>
                <div>
                  <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={() => void retryInterviews()}>Retry</ButtonV2>
                </div>
              </div>
            ) : interviews.length === 0 ? (
              <EmptyStateV2 headingLevel={3} title="No interviews" body="No interviews have been scheduled for this candidate." />
            ) : (
              <div className="rf2-cp__stack">
                <div className="rf2-cp__stats-bar">
                  <h3 className="rf2-cp__card-title">Interviews ({interviews.length})</h3>
                  <div className="rf2-cp__chips">
                    <StatusChip tone="success" label={`${interviewStats.strongHire} Strong Hire`} />
                    <StatusChip tone="info" label={`${interviewStats.hire} Hire`} />
                    <StatusChip tone="danger" label={`${interviewStats.noHire} No Hire`} />
                    {interviewStats.pending > 0 ? (
                      <StatusChip tone="neutral" label={`${interviewStats.pending} Pending feedback`} />
                    ) : null}
                  </div>
                </div>
                <div className="rf2-cp__interview-grid" role="list" aria-label="Candidate interview scorecards">
                  {interviewsPager.pageRows.map((intv) => {
                    const hasScorecards = Boolean(intv.scorecards && intv.scorecards.length > 0);
                    const agg = aggregateInterviewScorecards(intv.scorecards);
                    const formattedDate = intv.scheduledStart
                      ? new Date(intv.scheduledStart).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : 'Unscheduled';
                    const interviewerName =
                      agg.interviewerNames ||
                      intv.attendees?.map((a) => a.userName).filter(Boolean).join(', ') ||
                      'Interviewer';

                    return (
                      <div key={intv.id} role="listitem">
                        <ScorecardSummary
                          interviewId={intv.id}
                          interviewTitle={intv.title || `${intv.interviewType} Interview`}
                          interviewDate={formattedDate}
                          interviewerName={interviewerName}
                          recommendation={hasScorecards && agg.recommendation ? agg.recommendation : null}
                          averageRating={hasScorecards && agg.recommendation ? agg.averageRating : null}
                          submitted={hasScorecards && agg.recommendation ? agg.submitted : false}
                          pendingLabel={hasScorecards && agg.recommendation ? undefined : 'Pending feedback'}
                        />
                      </div>
                    );
                  })}
                </div>
                <PaginationBarV2
                  ariaLabel="Candidate interviews pagination"
                  itemLabel="interviews"
                  page={interviewsPager.safePage}
                  pageCount={interviewsPager.pageCount}
                  start={interviewsPager.start}
                  end={interviewsPager.end}
                  total={interviewsPager.total}
                  onPageChange={setInterviewsPage}
                />
              </div>
            )}
          </TabPanelV2>

          <TabPanelV2 id="tabpanel-offers" labelledBy="rf2-tab-offers" hidden={activeTab !== 'offers'}>
            {!canViewApplications ? (
              <ForbiddenStateV2 title="Offers unavailable" body="Offers are not available for your role." />
            ) : retryingSection === 'offers' ? (
              <SkeletonV2 lines={4} label="Loading offers…" />
            ) : offersError ? (
              <div role="alert" className="rf2-cp__card">
                <p className="rf2-form-error">{offersError}</p>
                <div>
                  <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={() => void retryOffers()}>Retry</ButtonV2>
                </div>
              </div>
            ) : offers.length === 0 ? (
              <EmptyStateV2 headingLevel={3} title="No offers" body="No offers have been generated for this candidate." />
            ) : (
              <div className="rf2-cp__offers" role="list" aria-label="Candidate offers list">
                {offersPager.pageRows.map((offer) => (
                  <div key={offer.id} role="listitem" className="rf2-cp__offer-row">
                    <div className="rf2-cp__offer-left">
                      <span className="rf2-cp__offer-icon" aria-hidden="true"><FileSignature size={18} /></span>
                      <div>
                        <div className="rf2-cp__title-row">
                          <span className="rf2-jtable__name">{offer.offerCode}</span>
                          <StatusChip tone={statusTone(offer.status)} label={offer.status} />
                        </div>
                        <p className="rf2-cp__card-hint">
                          {offer.positionTitle ? `${offer.positionTitle} · ` : ''}
                          Created {new Date(offer.createdAt).toLocaleDateString()}
                        </p>
                      </div>
                    </div>
                    <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={withReturnTo(`/offers/${offer.id}`, back)}>
                      View offer
                    </Link>
                  </div>
                ))}
                <PaginationBarV2
                  ariaLabel="Candidate offers pagination"
                  itemLabel="offers"
                  page={offersPager.safePage}
                  pageCount={offersPager.pageCount}
                  start={offersPager.start}
                  end={offersPager.end}
                  total={offersPager.total}
                  onPageChange={setOffersPage}
                />
              </div>
            )}
          </TabPanelV2>
        </div>

        <aside className="rf2-cp__aside" aria-label="Candidate follow-up sidebar">
          <CandidateActivityPanel key={candidate.id} candidateId={candidate.id} />
        </aside>
      </div>

      <DrawerV2
        open={isApplyDrawerOpen}
        onClose={() => { if (!applySubmitting) setIsApplyDrawerOpen(false); }}
        kicker="Application"
        title="Assign to job"
        subtitle={fullName}
        primaryAction={
          <ButtonV2
            type="submit"
            form="cp-assign-job-form"
            loading={applySubmitting}
            disabled={vacancies.length === 0}
          >
            Add to job
          </ButtonV2>
        }
        secondaryAction={
          <ButtonV2 kind="secondary" disabled={applySubmitting} onClick={() => setIsApplyDrawerOpen(false)}>
            Cancel
          </ButtonV2>
        }
      >
        <form id="cp-assign-job-form" className="rf2-cp__drawer-form" onSubmit={(e) => void handleApply(e)}>
          {applyError ? <p className="rf2-form-error" role="alert">{applyError}</p> : null}
          <SelectV2
            id="apply-vacancy"
            label="Job"
            required
            hint="Choose an open job."
            value={selectedVacancyId}
            onChange={(e) => setSelectedVacancyId(e.target.value)}
          >
            {vacancies.length === 0 ? (
              <option value="">No open jobs</option>
            ) : (
              vacancies.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.position?.title || v.vacancyCode} ({v.status})
                </option>
              ))
            )}
            <RedactedJobOptions jobs={redactedVacancies} />
          </SelectV2>
        </form>
      </DrawerV2>

      <DrawerV2
        open={isTagDrawerOpen}
        onClose={() => { if (!tagSubmitting) setIsTagDrawerOpen(false); }}
        kicker="Candidate profile"
        title="Add skill"
        subtitle={fullName}
        primaryAction={
          <ButtonV2 type="submit" form="cp-add-skill-form" loading={tagSubmitting}>
            Add skill
          </ButtonV2>
        }
        secondaryAction={
          <ButtonV2 kind="secondary" disabled={tagSubmitting} onClick={() => setIsTagDrawerOpen(false)}>
            Cancel
          </ButtonV2>
        }
      >
        <form id="cp-add-skill-form" className="rf2-cp__drawer-form" onSubmit={(e) => void handleAddTag(e)}>
          {tagError ? <p className="rf2-form-error" role="alert">{tagError}</p> : null}
          <InputV2
            id="candidate-tag"
            label="Skill"
            required
            hint="Used for search and matching."
            value={newTag}
            onChange={(e) => setNewTag(e.target.value)}
            placeholder="e.g. React, Python, Project Management"
            autoFocus
          />
        </form>
      </DrawerV2>

      <DrawerV2
        open={isArchiveDrawerOpen}
        onClose={() => { if (!deleteSubmitting) setIsArchiveDrawerOpen(false); }}
        kicker="Candidate archive"
        title="Archive candidate?"
        subtitle={fullName}
        primaryAction={
          <ButtonV2 kind="danger" loading={deleteSubmitting} onClick={() => void handleDeleteCandidate()}>
            Archive candidate
          </ButtonV2>
        }
        secondaryAction={
          <ButtonV2 kind="secondary" disabled={deleteSubmitting} onClick={() => setIsArchiveDrawerOpen(false)}>
            Cancel
          </ButtonV2>
        }
      >
        <p className="rf2-cp__sub">
          The candidate leaves default lists and pickers. Applications, documents and history are kept, and nothing is deleted.
        </p>
      </DrawerV2>

      <DrawerV2
        open={isAnonymizeDrawerOpen}
        onClose={() => { if (!anonymizeSubmitting) setIsAnonymizeDrawerOpen(false); }}
        kicker="Legal erasure"
        title="Anonymize candidate?"
        subtitle={fullName}
        primaryAction={
          <ButtonV2
            type="submit"
            form="cp-anonymize-form"
            kind="danger"
            loading={anonymizeSubmitting}
            disabled={!canSubmitAnonymize}
          >
            Confirm anonymization
          </ButtonV2>
        }
        secondaryAction={
          <ButtonV2 kind="secondary" disabled={anonymizeSubmitting} onClick={() => setIsAnonymizeDrawerOpen(false)}>
            Cancel
          </ButtonV2>
        }
      >
        <form id="cp-anonymize-form" className="rf2-cp__drawer-form" onSubmit={(e) => void handleAnonymizeCandidate(e)}>
          <div className="rf2-cp__notice--danger" role="note">
            <strong>Irreversible action:</strong> This permanently erases personal information, uploaded files, notes, screening records, interview scorecards, tasks, notifications, and queued messages. Historical counts and non-personal audit logs are preserved.
          </div>
          {anonymizeError ? <p className="rf2-form-error" role="alert">{anonymizeError}</p> : null}
          <TextareaV2
            id="anonymize-reason"
            label="Erasure reason"
            required
            rows={3}
            value={anonymizeReason}
            onChange={(e) => setAnonymizeReason(e.target.value)}
            placeholder="e.g. Legal erasure request ticket #ER-2026-104"
            hint="10–1000 characters. Stored verbatim in the audit log; do not include personal data."
            error={anonymizeReasonError}
          />
          <InputV2
            id="anonymize-phrase"
            label="Type ANONYMIZE to confirm"
            required
            value={anonymizePhrase}
            onChange={(e) => setAnonymizePhrase(e.target.value)}
            placeholder="ANONYMIZE"
            hint="Case-sensitive confirmation phrase."
          />
          <label className="rf2-cp__confirm-check" htmlFor="anonymize-confirm-checkbox">
            <input
              id="anonymize-confirm-checkbox"
              type="checkbox"
              checked={anonymizeConfirmed}
              onChange={(e) => setAnonymizeConfirmed(e.target.checked)}
            />
            <span>I understand this action permanently removes personal data and cannot be undone.</span>
          </label>
        </form>
      </DrawerV2>

      <SuggestJobsDrawer
        isOpen={isSuggestJobsOpen}
        candidateId={candidate.id}
        candidateName={fullName}
        onClose={() => setIsSuggestJobsOpen(false)}
        onApplied={() => void retryApplications()}
      />
    </div>
  );
}

export { CandidateDetailPage as CandidateProfileV2 };
