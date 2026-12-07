import { useState, useEffect, useMemo, type FormEvent } from 'react';
import { fetchVacancyList } from '../../utils/vacancyAccess';
import type { RedactedVacancy } from '../../types/redactedVacancy';
import { RedactedJobOptions } from '../../components/access/RedactedJobOptions';
import { useParams, Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  PageFrame,
  PageState,
  Alert,
  Button,
  Badge,
  ResponsiveDataView,
  DetailSummary,
  TableSkeleton,
  ListSkeleton,
  Tabs,
  TabPanel,
  Modal,
  FormField,
  Select,
  Input,
  StatusBadge,
  type TabItem,
  type ResponsiveDataColumn,
  type DetailSummaryItem,
} from '../../components/ui';
import { Icon } from '../../components/Icon';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { SuggestJobsDrawer } from '../drawers/SuggestJobsDrawer';
import { CandidateActivityPanel } from '../../components/candidate/CandidateActivityPanel';
import {
  ScorecardSummary,
  aggregateInterviewScorecards,
  computeInterviewsStats,
} from '../../components/candidate/ScorecardSummary';
import { getApi, postApi, patchApi, deleteApi } from '../../api/client';
import type {
  Candidate,
  Application,
  Interview,
  Offer,
  Vacancy,
  PaginatedResult,
  CandidateDocument,
} from '@recruitflow/contracts';
import { useSetBreadcrumbTitle } from '../../context/BreadcrumbContext';
import { useAuth } from '../../auth/AuthContext';
import { useV2Shell } from '../../components/v2/shell/AppShellV2';
import { routeActor } from '../destinations';
import { allowedReturn, withReturnTo } from '../returnTarget';
import { resolveSeat } from '../seat';
import { stripPay } from '../api/paySafety';
import '../../pages/PageEnhancementsV2.css';

type TabKey = 'overview' | 'applications' | 'interviews' | 'offers';

export function CandidateDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const shellSeat = useV2Shell()?.seat;
  const seat = shellSeat ?? resolveSeat(user);
  const back = allowedReturn(searchParams.get('returnTo'), routeActor(seat, user));
  const backHref = back ?? '/candidates';
  // B2 (v2 §3): no delete for anyone. The action archives the candidate.
  const isAdministrator = Boolean(user?.roles.some((role) => role.code === 'ADMINISTRATOR'));
  const canEditCandidate = isAdministrator || Boolean(user?.permissions.includes('CANDIDATE_EDIT'));
  const canViewApplications = isAdministrator || Boolean(user?.permissions.includes('APPLICATION_VIEW'));
  const canViewInterviews = isAdministrator || Boolean(user?.permissions.includes('VACANCY_VIEW'));
  const canAssign = isAdministrator || (canViewInterviews && Boolean(user?.permissions.includes('APPLICATION_CREATE')));
  const canDeleteCandidate = canEditCandidate;

  // Core candidate identity state
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [candidateLoading, setCandidateLoading] = useState(true);
  const [candidateError, setCandidateError] = useState<string | null>(null);

  const candidateDisplayName = candidate
    ? [candidate.firstName, candidate.lastName].filter(Boolean).join(' ').trim() || 'Candidate'
    : 'Candidate';

  useSetBreadcrumbTitle(candidateDisplayName);

  // Sub-resource states per tab
  const [applications, setApplications] = useState<Application[]>([]);
  const [applicationsLoading, setApplicationsLoading] = useState(true);
  const [applicationsError, setApplicationsError] = useState<string | null>(null);

  const [interviews, setInterviews] = useState<Interview[]>([]);
  const [interviewsLoading, setInterviewsLoading] = useState(true);
  const [interviewsError, setInterviewsError] = useState<string | null>(null);

  const [offers, setOffers] = useState<Offer[]>([]);
  const [offersLoading, setOffersLoading] = useState(true);
  const [offersError, setOffersError] = useState<string | null>(null);

  const [documents, setDocuments] = useState<CandidateDocument[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(true);
  const [documentsError, setDocumentsError] = useState<string | null>(null);

  const interviewStats = useMemo(() => computeInterviewsStats(interviews), [interviews]);

  // Tab navigation
  const [activeTab, setActiveTab] = useState<TabKey>('overview');

  // Vacancy options for assignment modal
  const [vacancies, setVacancies] = useState<Vacancy[]>([]);
  const [redactedVacancies, setRedactedVacancies] = useState<RedactedVacancy[]>([]);
  const [isApplyModalOpen, setIsApplyModalOpen] = useState(false);
  const [selectedVacancyId, setSelectedVacancyId] = useState('');
  const [applySubmitting, setApplySubmitting] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  // Add Tag modal
  const [isTagModalOpen, setIsTagModalOpen] = useState(false);
  const [newTag, setNewTag] = useState('');
  const [tagSubmitting, setTagSubmitting] = useState(false);
  const [tagError, setTagError] = useState<string | null>(null);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isSuggestJobsOpen, setIsSuggestJobsOpen] = useState(false);

  // Skills list: capped by default so a 60+ skill profile cannot turn the
  // overview into a tag cloud; the toggle below reveals the rest.
  const SKILLS_VISIBLE = 12;
  const [skillsExpanded, setSkillsExpanded] = useState(false);

  // ─── Data Loading ────────────────────────────────────────────

  const loadAllData = async () => {
    if (!id) return;
    setCandidateLoading(true);
    setApplicationsLoading(true);
    setInterviewsLoading(true);
    setOffersLoading(true);
    setDocumentsLoading(true);
    setCandidateError(null);
    setApplicationsError(null);
    setInterviewsError(null);
    setOffersError(null);
    setDocumentsError(null);
    setApplications([]);
    setInterviews([]);
    setOffers([]);
    setDocuments([]);

    try {
      const candidateObj = stripPay(await getApi<Candidate>(`/candidates/${id}`));
      setCandidate(candidateObj);
    } catch (err: unknown) {
      setCandidateError((err as Error).message || 'Failed to load candidate details.');
      setCandidateLoading(false);
      setApplicationsLoading(false);
      setInterviewsLoading(false);
      setOffersLoading(false);
      setDocumentsLoading(false);
      return;
    } finally {
      setCandidateLoading(false);
    }

    // Fetch candidate-specific linked records server-side so private or later-page
    // records are not exposed through whole-collection client filtering.
    const validCandidateId = id && id !== 'undefined' && id !== 'null' ? id : null;
    const [appsRes, interviewsRes, offersRes, vacsRes, documentsRes] = await Promise.allSettled([
      validCandidateId && canViewApplications
        ? getApi<PaginatedResult<Application>>(`/applications?candidateId=${encodeURIComponent(validCandidateId)}&page=1&pageSize=100`)
        : Promise.reject(new Error('Application history is not available for your role.')),
      validCandidateId && canViewInterviews
        ? getApi<Interview[]>(`/interviews?candidateId=${encodeURIComponent(validCandidateId)}`)
        : Promise.reject(new Error('Interviews are not available for your role.')),
      validCandidateId && canViewApplications
        ? getApi<Offer[]>(`/offers?candidateId=${encodeURIComponent(validCandidateId)}`)
        : Promise.reject(new Error('Offers are not available for your role.')),
      canAssign && canViewInterviews ? fetchVacancyList() : Promise.reject(new Error('Job choices are not available for your role.')),
      validCandidateId
        ? getApi<CandidateDocument[]>(`/documents/candidate/${encodeURIComponent(validCandidateId)}`)
        : Promise.reject(new Error('Documents are not available.')),
    ]);

    if (appsRes.status === 'fulfilled') {
      setApplications(stripPay(appsRes.value.data ?? []));
      setApplicationsLoading(false);
    } else {
      setApplications([]);
      setApplicationsError((appsRes.reason as Error)?.message || 'Failed to load applications.');
      setApplicationsLoading(false);
    }

    if (interviewsRes.status === 'fulfilled') {
      setInterviews(Array.isArray(interviewsRes.value) ? interviewsRes.value : []);
      setInterviewsLoading(false);
    } else {
      setInterviews([]);
      setInterviewsError((interviewsRes.reason as Error)?.message || 'Failed to load interviews.');
      setInterviewsLoading(false);
    }

    if (offersRes.status === 'fulfilled') {
      setOffers(stripPay(Array.isArray(offersRes.value) ? offersRes.value : []));
      setOffersLoading(false);
    } else {
      setOffers([]);
      setOffersError((offersRes.reason as Error)?.message || 'Failed to load offers.');
      setOffersLoading(false);
    }

    if (documentsRes.status === 'fulfilled') {
      setDocuments(Array.isArray(documentsRes.value) ? documentsRes.value : []);
      setDocumentsLoading(false);
    } else {
      setDocuments([]);
      setDocumentsError((documentsRes.reason as Error)?.message || 'Failed to load documents.');
      setDocumentsLoading(false);
    }

    if (vacsRes.status === 'fulfilled') {
      const vacList = vacsRes.value.full;
      setVacancies(vacList);
      setRedactedVacancies(vacsRes.value.redacted);
      if (vacList.length > 0) {
        setSelectedVacancyId((current) => current || vacList[0].id);
      }
    }
  };

  useEffect(() => {
    void loadAllData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, canViewApplications, canViewInterviews, canAssign]);

  // A new candidate starts with the skills list collapsed.
  useEffect(() => {
    setSkillsExpanded(false);
  }, [id]);

  // ─── Individual Tab Retry Handlers ────────────────────────────

  const retryApplications = async () => {
    if (!id || !canViewApplications) return;
    setApplicationsLoading(true);
    setApplicationsError(null);
    try {
      const res = await getApi<PaginatedResult<Application>>(`/applications?candidateId=${encodeURIComponent(id)}&page=1&pageSize=100`);
      const apps = stripPay(res.data ?? []);
      setApplications(apps);
      void retryInterviews();
      void retryOffers();
    } catch (err: unknown) {
      setApplicationsError((err as Error).message || 'Failed to load applications.');
    } finally {
      setApplicationsLoading(false);
    }
  };

  const retryInterviewsWithAppIds = async () => {
    if (!canViewInterviews) return;
    setInterviewsLoading(true);
    setInterviewsError(null);
    try {
      const allInts = await getApi<Interview[]>(`/interviews?candidateId=${id}`);
      setInterviews(Array.isArray(allInts) ? allInts : []);
    } catch (err: unknown) {
      setInterviewsError((err as Error).message || 'Failed to load interviews.');
    } finally {
      setInterviewsLoading(false);
    }
  };

  const retryInterviews = async () => {
    await retryInterviewsWithAppIds();
  };

  const retryOffersWithAppIds = async () => {
    if (!canViewApplications) return;
    if (!id || id === 'undefined' || id === 'null') {
      setOffers([]);
      setOffersLoading(false);
      return;
    }
    setOffersLoading(true);
    setOffersError(null);
    try {
      const allOffers = await getApi<Offer[]>(`/offers?candidateId=${encodeURIComponent(id)}`);
      setOffers(stripPay(Array.isArray(allOffers) ? allOffers : []));
    } catch (err: unknown) {
      setOffersError((err as Error).message || 'Failed to load offers.');
    } finally {
      setOffersLoading(false);
    }
  };

  const retryOffers = async () => {
    await retryOffersWithAppIds();
  };

  const retryDocuments = async () => {
    if (!id || id === 'undefined' || id === 'null') {
      setDocuments([]);
      setDocumentsLoading(false);
      return;
    }
    setDocumentsLoading(true);
    setDocumentsError(null);
    try {
      const rows = await getApi<CandidateDocument[]>(`/documents/candidate/${encodeURIComponent(id)}`);
      setDocuments(Array.isArray(rows) ? rows : []);
    } catch (err: unknown) {
      setDocuments([]);
      setDocumentsError((err as Error).message || 'Failed to load documents.');
    } finally {
      setDocumentsLoading(false);
    }
  };

  // ─── Actions: Apply & Tags ────────────────────────────────────

  const handleApply = async (e: FormEvent) => {
    e.preventDefault();
    if (!canAssign || !id || !selectedVacancyId) return;

    setApplySubmitting(true);
    setApplyError(null);
    try {
      await postApi('/applications', {
        candidateId: id,
        vacancyId: selectedVacancyId,
      });
      setIsApplyModalOpen(false);
      void loadAllData();
    } catch (err: unknown) {
      setApplyError((err as Error).message || 'Failed to submit application.');
    } finally {
      setApplySubmitting(false);
    }
  };

  const handleAddTag = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = newTag.replace(/[\u00a0\u2007\u202f]/g, ' ').trim().replace(/\s+/g, ' ');
    if (!canEditCandidate || !id || !candidate || !cleaned) return;

    setTagSubmitting(true);
    setTagError(null);
    const currentSkills = candidate.skills ?? [];
    const cleanedKey = cleaned.toLowerCase();
    const alreadyPresent = currentSkills.some(
      (s) => s.replace(/[\u00a0\u2007\u202f]/g, ' ').trim().replace(/\s+/g, ' ').toLowerCase() === cleanedKey,
    );
    const updatedSkills = alreadyPresent ? currentSkills : [...currentSkills, cleaned];

    try {
      const updated = stripPay(await patchApi<Candidate>(`/candidates/${id}`, {
        skills: updatedSkills,
      }));
      setCandidate(updated);
      setNewTag('');
      setIsTagModalOpen(false);
      // The new skill is appended at the end of the list — expand so it is visible.
      setSkillsExpanded(true);
    } catch (err: unknown) {
      setTagError((err as Error).message || 'Failed to add candidate tag.');
    } finally {
      setTagSubmitting(false);
    }
  };

  const handleDeleteCandidate = async (): Promise<boolean> => {
    if (!id || !canDeleteCandidate) return false;

    setDeleteSubmitting(true);
    setDeleteError(null);
    try {
      await deleteApi(`/candidates/${id}`);
      navigate(backHref, { replace: true });
      return true;
    } catch (err: unknown) {
      setDeleteError((err as Error).message || 'Failed to archive candidate.');
      setIsDeleteDialogOpen(false);
      return false;
    } finally {
      setDeleteSubmitting(false);
    }
  };

  // ─── Root Loading / Error Views ──────────────────────────────

  if (candidateLoading) {
    return (
      <PageFrame title="Candidate">
        <PageState kind="loading" title="Loading candidate" />
      </PageFrame>
    );
  }

  const isForbidden =
    candidateError?.toLowerCase().includes('denied') ||
    candidateError?.toLowerCase().includes('permission') ||
    candidateError?.includes('403');

  if (candidateError || !candidate) {
    return (
      <PageFrame title="Candidate">
        {isForbidden ? (
          <PageState
            kind="forbidden"
            title="Access Restricted"
            description="You do not have the required permissions to view this candidate profile."
            actionLabel="Back to Candidates"
            onAction={() => navigate(backHref)}
          />
        ) : (
          <PageState
            kind="not-found"
            title="Candidate Not Found"
            description="The requested candidate profile does not exist or has been removed."
            actionLabel="Back to Candidates"
            onAction={() => navigate(backHref)}
          />
        )}
      </PageFrame>
    );
  }

  // ─── Candidate Workspace Props ────────────────────────────────

  const fullName =
    [candidate.firstName, candidate.lastName].filter(Boolean).join(' ').trim() || 'Candidate';

  // ─── Tab Item Definitions ─────────────────────────────────────

  const tabItems: TabItem[] = [
    { key: 'overview', label: 'Overview', controls: 'tabpanel-overview' },
    { key: 'applications', label: 'Applications', count: !canViewApplications || applicationsLoading || applicationsError ? undefined : applications.length, controls: 'tabpanel-applications' },
    { key: 'interviews', label: 'Interviews', count: !canViewInterviews || interviewsLoading || interviewsError ? undefined : interviews.length, controls: 'tabpanel-interviews' },
    { key: 'offers', label: 'Offers', count: !canViewApplications || offersLoading || offersError ? undefined : offers.length, controls: 'tabpanel-offers' },
  ];

  // ─── Overview Details (P0.2: Null fields hidden, not fallback strings) ───

  const contactItems: DetailSummaryItem[] = [];
  if (candidate.email) {
    contactItems.push({ label: 'Email', value: candidate.email, icon: <Icon name="mail" size={14} /> });
  }
  if (candidate.phone) {
    contactItems.push({ label: 'Phone', value: candidate.phone, icon: <Icon name="phone" size={14} /> });
  }
  if (candidate.location) {
    contactItems.push({ label: 'Location', value: candidate.location, icon: <Icon name="map-pin" size={14} /> });
  }
  if (candidate.currentTitle) {
    contactItems.push({ label: 'Current Role', value: candidate.currentTitle, icon: <Icon name="briefcase" size={14} /> });
  }
  if (candidate.currentCompany) {
    contactItems.push({ label: 'Current Company', value: candidate.currentCompany, icon: <Icon name="building" size={14} /> });
  }
  if (candidate.experienceYears != null) {
    contactItems.push({ label: 'Experience', value: `${candidate.experienceYears} years`, icon: <Icon name="clock" size={14} /> });
  }
  if (candidate.source) {
    contactItems.push({ label: 'Source / Channel', value: candidate.source, icon: <Icon name="inbox" size={14} /> });
  }
  if (candidate.consentStatus) {
    contactItems.push({ label: 'Consent Status', value: `${candidate.consentStatus} · Recorded`, icon: <Icon name="check-circle" size={14} /> });
  }
  if (candidate.consentCapturedAt) {
    contactItems.push({ label: 'Consent Captured', value: new Date(candidate.consentCapturedAt).toLocaleDateString(), icon: <Icon name="check-circle" size={14} /> });
  }
  if (candidate.consentSource) {
    contactItems.push({ label: 'Consent Source', value: candidate.consentSource, icon: <Icon name="document" size={14} /> });
  }
  if (candidate.availability) {
    contactItems.push({ label: 'Availability', value: candidate.availability, icon: <Icon name="calendar" size={14} /> });
  }
  if (candidate.createdAt) {
    contactItems.push({ label: 'Profile Created', value: new Date(candidate.createdAt).toLocaleDateString(), icon: <Icon name="clock" size={14} /> });
  }

  // ─── Table Columns Definitions ────────────────────────────────

  const applicationColumns: ResponsiveDataColumn<Application>[] = [
    {
      key: 'position',
      header: 'Position Title',
      priority: 'primary',
      render: (app) => (
        <div>
          <div className="font-bold text-rf-ink">{app.positionTitle || 'Position not specified'}</div>
          {app.vacancyCode && <div className="text-xs text-rf-ink-muted">{app.vacancyCode}</div>}
        </div>
      ),
    },
    {
      key: 'stage',
      header: 'Stage',
      priority: 'secondary',
      render: (app) => <StatusBadge status={app.stage} />,
    },
    {
      key: 'owner',
      header: 'Owner',
      priority: 'secondary',
      render: (app) => app.primaryRecruiterName || 'Unassigned',
    },
    {
      key: 'history',
      header: 'Latest activity',
      mobileLabel: 'History',
      priority: 'secondary',
      render: (app) => app.lastActivityLabel || 'Application submitted',
    },
    {
      key: 'status',
      header: 'Status',
      priority: 'secondary',
      render: (app) => (
        app.stage === 'Rejected' || app.stage === 'Withdrawn' ? (
          <Badge variant="neutral">Closed</Badge>
        ) : (
          <Badge variant="success">Active</Badge>
        )
      ),
    },
    {
      key: 'action',
      header: 'Action',
      priority: 'secondary',
      render: (app) => (
        <Button variant="secondary" size="sm" asChild>
          <Link to={withReturnTo(`/applications/${app.id}`, back)}>View application</Link>
        </Button>
      ),
    },
  ];

  const renderApplications = () => {
    if (!canViewApplications) {
      return <PageState kind="forbidden" title="Applications unavailable" description="Application history is not available for your role." />;
    }
    if (applicationsLoading) {
      return <TableSkeleton rows={4} columns={6} />;
    }
    if (applicationsError) {
      return (
        <Alert
          tone="danger"
          title="Failed to load applications"
          action={
            <Button variant="secondary" size="sm" onClick={() => void retryApplications()}>
              Retry
            </Button>
          }
        >
          {applicationsError}
        </Alert>
      );
    }
    if (applications.length === 0) {
      return (
        <PageState
          kind="empty"
          title="No applications"
          description="This person is not on a job yet."
          actionLabel={canAssign ? 'Assign to job' : undefined}
          onAction={canAssign ? () => setIsApplyModalOpen(true) : undefined}
        />
      );
    }
    return (
      <div className="rf-table-shell overflow-hidden rounded-2xl border border-rf-border-subtle bg-white shadow-xs">
        <div className="px-4 py-3 border-b border-rf-border-subtle bg-rf-surface-subtle flex items-center justify-between">
          <h3 className="text-xs font-bold text-rf-ink m-0">Applications ({applications.length})</h3>
        </div>
        <ResponsiveDataView
          rows={applications}
          columns={applicationColumns}
          rowKey={(app) => app.id}
          label="Candidate applications table"
        />
      </div>
    );
  };

  // ─── Render ───────────────────────────────────────────────────

  const avatarInitials = [candidate.firstName?.[0], candidate.lastName?.[0]].filter(Boolean).join('').toUpperCase() || 'C';

  const skills = candidate.skills ?? [];
  const visibleSkills = skillsExpanded ? skills : skills.slice(0, SKILLS_VISIBLE);

  return (
    <PageFrame
      showBack
      backTo={backHref}
      leadingVisual={<span className="rf-cand-profile-avatar" aria-hidden="true">{avatarInitials}</span>}
      title={fullName}
      titleBadge={<StatusBadge status={candidate.status} />}
      description={
        [candidate.candidateCode, candidate.currentTitle, candidate.currentCompany, candidate.location]
          .filter(Boolean)
          .join(' · ') || undefined
      }
      actions={
        <>
          <Button variant="secondary" size="sm" onClick={() => setIsSuggestJobsOpen(true)}>
            <Icon name="target" size={13} />
            Find matching roles
          </Button>
          {canAssign ? <Button variant="primary" size="sm" onClick={() => setIsApplyModalOpen(true)}>
            <Icon name="plus" size={13} />
            Assign to job
          </Button> : null}
          {canDeleteCandidate && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setDeleteError(null);
                setIsDeleteDialogOpen(true);
              }}
            >
              <Icon name="trash" size={13} />
              Archive candidate
            </Button>
          )}
        </>
      }
    >
      {deleteError && (
        <Alert tone="danger" title="Candidate archive failed" className="mb-4">
          {deleteError}
        </Alert>
      )}

      {applicationsError ? (
        <p className="text-xs text-slate-600 dark:text-slate-300">Application history could not be checked.</p>
      ) : null}

      {/* 2-Column Executive Workspace: Main Sections on Left, Activity & Follow-up Sticky Sidebar on Right */}
      <div className="rf-cand-detail-grid">
        <div className="rf-cand-detail-main">
          <Tabs
            ariaLabel="Candidate sections"
            items={tabItems}
            activeKey={activeTab}
            onChange={(key) => setActiveTab(key as TabKey)}
          />

          {/* Tab Panels */}
          <div className="mt-3">
        {/* Overview Tab */}
        <TabPanel id="overview" activeKey={activeTab}>
          <div className="flex flex-col gap-4">
            <div className="rf-cand-overview-bento">
              <div className="min-w-0">
                {contactItems.length === 0 ? (
                  <PageState
                    kind="empty"
                    title="No details recorded"
                    description="No contact or profile details have been recorded for this candidate."
                  />
                ) : (
                  <DetailSummary
                    title="Personal details"
                    description="Source and consent are included when they are on file."
                    items={contactItems}
                  />
                )}
              </div>
              <div className="flex flex-col gap-4 min-w-0">
                <section className="rounded-2xl border border-rf-border-subtle bg-white p-4 shadow-xs flex flex-col gap-2.5" aria-label="Skills">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-rf-ink m-0">Skills</h3>
                    {canEditCandidate && (
                      <Button type="button" variant="secondary" size="sm" onClick={() => setIsTagModalOpen(true)} className="h-6 min-h-6 px-2.5 text-[11px] font-semibold" aria-label="Add tag">
                        + Add
                      </Button>
                    )}
                  </div>
                  {skills.length === 0 ? (
                    <p className="text-xs text-rf-ink-muted m-0">No skills recorded yet.</p>
                  ) : (
                    <>
                      <div className="flex flex-wrap gap-1.5">
                        {visibleSkills.map((skill) => (
                          <Badge key={skill} variant="neutral" className="text-xs font-medium px-2.5 py-0.5">{skill}</Badge>
                        ))}
                      </div>
                      {skills.length > SKILLS_VISIBLE && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-expanded={skillsExpanded}
                          onClick={() => setSkillsExpanded((current) => !current)}
                          className="self-start px-1 text-xs font-semibold"
                        >
                          {skillsExpanded ? 'Show fewer skills' : `Show all ${skills.length} skills`}
                        </Button>
                      )}
                    </>
                  )}
                </section>
                <section className="rf-cand-cv-card flex flex-col gap-3 rounded-2xl border border-rf-border-subtle bg-white p-4 shadow-xs flex-1" aria-label="Documents">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-rf-ink m-0">CV &amp; Documents</h3>
                    <Link className="text-xs font-semibold text-rf-action hover:underline" to={withReturnTo(`/candidates/${encodeURIComponent(candidate.id)}/documents`, back)}>
                      Documents
                    </Link>
                  </div>
                {documentsLoading ? (
                  <PageState kind="loading" title="Loading documents" description="Fetching document records for this person." />
                ) : documentsError ? (
                  <Alert
                    tone="danger"
                    title="Documents could not be loaded"
                    action={
                      <Button variant="secondary" size="sm" onClick={() => void retryDocuments()}>
                        Retry
                      </Button>
                    }
                  >
                    {documentsError}
                  </Alert>
                ) : documents.length === 0 ? (
                  <PageState kind="empty" title="No documents" description="No documents have been recorded for this person." />
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {documents.map((doc) => (
                      <li key={doc.id} className="rf-cand-doc-item flex items-center gap-3 rounded-xl border border-rf-border-subtle bg-rf-surface-subtle/60 px-3 py-2.5 text-xs text-rf-ink">
                        <span className="rf-cand-doc-badge" aria-hidden="true">PDF</span>
                        <div className="min-w-0 flex-1">
                          <span className="font-semibold block truncate">{doc.fileName}</span>
                          {doc.documentType ? <span className="text-rf-ink-muted text-[11px]">{doc.documentType}</span> : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                </section>
              </div>
            </div>
            <section className="flex flex-col gap-2.5" aria-label="Applications">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-rf-ink m-0 sr-only">Applications</h3>
                {canViewApplications && !applicationsLoading && !applicationsError && applications[0] ? (
                  <Link className="text-xs font-semibold text-rf-action hover:underline" to={withReturnTo(`/applications/${applications[0].id}`, back)}>
                    Review application
                  </Link>
                ) : null}
              </div>
              {renderApplications()}
            </section>
          </div>
        </TabPanel>

        {/* Applications Tab */}
        <TabPanel id="applications" activeKey={activeTab}>
          {renderApplications()}
        </TabPanel>

        {/* Interviews Tab */}
        <TabPanel id="interviews" activeKey={activeTab}>
          {!canViewInterviews ? (
            <PageState kind="forbidden" title="Interviews unavailable" description="Interviews are not available for your role." />
          ) : interviewsLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <TableSkeleton rows={2} columns={3} />
              <TableSkeleton rows={2} columns={3} />
            </div>
          ) : interviewsError ? (
            <Alert
              tone="danger"
              title="Failed to load interviews"
              action={canViewInterviews ?
                <Button variant="secondary" size="sm" onClick={() => void retryInterviews()}>
                  Retry
                </Button>
              : undefined}
            >
              {interviewsError}
            </Alert>
          ) : interviews.length === 0 ? (
            <PageState
              kind="empty"
              title="No interviews"
              description="No interviews have been scheduled for this candidate."
            />
          ) : (
            <div className="flex flex-col gap-4">
              <div className="p-4 rounded-2xl border border-rf-border-subtle bg-rf-surface-subtle flex flex-wrap items-center justify-between gap-3 shadow-xs">
                <div>
                  <h3 className="text-xs font-semibold text-rf-ink m-0">Interviews ({interviews.length})</h3>
                </div>
                {/* Tab header shows Strong Hire/Hire/No Hire counts */}
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="success">{interviewStats.strongHire} Strong Hire</Badge>
                  <Badge variant="info">{interviewStats.hire} Hire</Badge>
                  <Badge variant="danger">{interviewStats.noHire} No Hire</Badge>
                  {interviewStats.pending > 0 && (
                    <Badge variant="neutral">{interviewStats.pending} Pending feedback</Badge>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4" role="list" aria-label="Candidate interview scorecards">
                {interviews.map((intv) => {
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

                  if (hasScorecards && agg.recommendation) {
                    return (
                      <div key={intv.id} role="listitem">
                        <ScorecardSummary
                          interviewId={intv.id}
                          interviewTitle={intv.title || `${intv.interviewType} Interview`}
                          interviewDate={formattedDate}
                          interviewerName={interviewerName}
                          recommendation={agg.recommendation}
                          averageRating={agg.averageRating}
                          submitted={agg.submitted}
                        />
                      </div>
                    );
                  }

                  return (
                    <div key={intv.id} role="listitem">
                      <ScorecardSummary
                        interviewId={intv.id}
                        interviewTitle={intv.title || `${intv.interviewType} Interview`}
                        interviewDate={formattedDate}
                        interviewerName={interviewerName}
                        recommendation={null}
                        averageRating={null}
                        submitted={false}
                        pendingLabel="Pending feedback"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </TabPanel>

        {/* Offers Tab */}
        <TabPanel id="offers" activeKey={activeTab}>
          {!canViewApplications ? (
            <PageState kind="forbidden" title="Offers unavailable" description="Offers are not available for your role." />
          ) : offersLoading ? (
            <ListSkeleton count={3} />
          ) : offersError ? (
            <Alert
              tone="danger"
              title="Failed to load offers"
              action={canViewApplications ?
                <Button variant="secondary" size="sm" onClick={() => void retryOffers()}>
                  Retry
                </Button>
              : undefined}
            >
              {offersError}
            </Alert>
          ) : offers.length === 0 ? (
            <PageState
              kind="empty"
              title="No offers"
              description="No offers have been generated for this candidate."
            />
          ) : (
            <div className="flex flex-col gap-3" role="list" aria-label="Candidate offers list">
              {offers.map((offer) => (
                <div
                  key={offer.id}
                  role="listitem"
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl border border-rf-border-subtle bg-white shadow-xs"
                >
                  <div className="flex items-center gap-3">
                    <div className="grid h-10 w-10 place-items-center rounded-xl bg-rf-surface-subtle text-rf-ink-muted border border-rf-border-subtle shrink-0">
                      <Icon name="offer" size={18} />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-rf-ink">{offer.offerCode}</span>
                        <StatusBadge status={offer.status} />
                      </div>
                      <p className="text-xs text-rf-ink-muted font-medium m-0 mt-0.5">
                        {offer.positionTitle ? `${offer.positionTitle} · ` : ''}
                        Created {new Date(offer.createdAt).toLocaleDateString()}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 self-end sm:self-center">
                    <Button variant="secondary" size="sm" asChild>
                      <Link to={withReturnTo(`/offers/${offer.id}`, back)}>View offer</Link>
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </TabPanel>

        {/* Timeline Tab */}
          </div>
        </div>
        <aside className="rf-cand-detail-aside" aria-label="Candidate follow-up sidebar">
          <CandidateActivityPanel key={candidate.id} candidateId={candidate.id} />
        </aside>
      </div>

      <Modal isOpen={isApplyModalOpen} onClose={() => setIsApplyModalOpen(false)} title="Assign to job">
        <form onSubmit={(e) => void handleApply(e)}>
          {applyError && (
            <div className="mb-4">
              <Alert tone="danger" title="Application failed">
                {applyError}
              </Alert>
            </div>
          )}
          <FormField id="apply-vacancy" label="Job" required hint="Choose an open job.">
            <Select
              id="apply-vacancy"
              required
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
            </Select>
          </FormField>
          <div className="flex items-center justify-end gap-2 mt-5">
            <Button variant="ghost" type="button" onClick={() => setIsApplyModalOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={applySubmitting}
              loadingLabel="Linking candidate"
              type="submit"
              disabled={vacancies.length === 0}
            >
              Add to job
            </Button>
          </div>
        </form>
      </Modal>

      {/* Add Tag Modal */}
      <Modal isOpen={isTagModalOpen} onClose={() => setIsTagModalOpen(false)} title="Add skill">
        <form onSubmit={(e) => void handleAddTag(e)}>
          {tagError && (
            <div className="mb-4">
              <Alert tone="danger" title="Tag update failed">
                {tagError}
              </Alert>
            </div>
          )}
          <FormField id="candidate-tag" label="Skill" required hint="Used for search and matching.">
            <Input
              id="candidate-tag"
              type="text"
              required
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              placeholder="e.g. React, Python, Project Management"
              autoFocus
            />
          </FormField>
          <div className="flex items-center justify-end gap-2 mt-5">
            <Button variant="ghost" type="button" onClick={() => setIsTagModalOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={tagSubmitting} loadingLabel="Adding tag" type="submit">
              Add skill
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={isDeleteDialogOpen}
        onClose={() => {
          if (!deleteSubmitting) setIsDeleteDialogOpen(false);
        }}
        onConfirm={async () => {
          const deleted = await handleDeleteCandidate();
          if (deleted) setIsDeleteDialogOpen(false);
        }}
        title="Archive candidate?"
        description="The candidate leaves default lists and pickers. Applications, documents and history are kept, and nothing is deleted."
        confirmLabel="Archive candidate"
        tone="danger"
        icon="trash"
        isLoading={deleteSubmitting}
      />

      <SuggestJobsDrawer
        isOpen={isSuggestJobsOpen}
        candidateId={candidate.id}
        candidateName={fullName}
        onClose={() => setIsSuggestJobsOpen(false)}
        onApplied={() => void retryApplications()}
      />
    </PageFrame>
  );
}

export { CandidateDetailPage as CandidateProfileV2 };
