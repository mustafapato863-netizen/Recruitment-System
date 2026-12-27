import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  BarChart3,
  Calendar,
  CheckCircle2,
  Clock,
  FileSignature,
  FileText,
  Info,
  RotateCw,
  UserCheck,
  Users,
} from 'lucide-react';
import type { Application, Interview, PaginatedResult, VacancyDetailView } from '@recruitflow/contracts';
import { fetchApi, getApi } from '../../api/client';
import { RedactedJobDetail } from '../../components/access/RedactedJobDetail';
import {
  ButtonV2,
  EmptyStateV2,
  ForbiddenStateV2,
  PaginationBarV2,
  SelectV2,
  SkeletonV2,
  StatusChip,
  type StatusTone,
  WorkspaceHeaderV2,
} from '../../components/v2';
import { useSetBreadcrumbTitle } from '../../context/BreadcrumbContext';
import type { MaybeRedacted, RedactedVacancy } from '../../types/redactedVacancy';
import { isForbiddenError, isRedactedVacancy } from '../../utils/vacancyAccess';
import { openingTypeLabel } from '../api/requisitions';
import { useCachedResource } from '../api/useCachedResource';
import { usePaginatedView } from '../api/usePaginatedView';
import '../styles/v2-layout.css';
import './job-analytics.css';

interface InterviewerUser {
  id: string;
  displayName: string;
  name?: string;
  email?: string;
}

type DateRangeOption = 'All Time' | 'This Month' | 'Last 90 Days';

interface JobAnalyticsPayload {
  vacancy: VacancyDetailView | null;
  redactedJob: RedactedVacancy | null;
  forbidden: boolean;
  applications: Application[];
  interviews: Interview[];
  interviewers: InterviewerUser[];
}

function vacancyStatusTone(status: string): StatusTone {
  if (status === 'Open' || status === 'Partially Filled') return 'success';
  if (status === 'On Hold') return 'warning';
  if (status === 'Cancelled') return 'danger';
  return 'neutral';
}

function slaTone(ageDays: number): { label: string; tone: StatusTone } {
  if (ageDays > 7) return { label: 'Overdue', tone: 'danger' };
  if (ageDays > 3) return { label: 'At risk', tone: 'warning' };
  return { label: 'On track', tone: 'success' };
}

export function JobAnalyticsPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [dateRange, setDateRange] = useState<DateRangeOption>('All Time');
  const [refreshTick, setRefreshTick] = useState(0);
  const [actionPage, setActionPage] = useState(1);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const analyticsRes = useCachedResource<JobAnalyticsPayload>({
    key: `job-analytics:${id}`,
    enabled: Boolean(id),
    attempt: refreshTick,
    fetcher: async () => {
      const [vRes, appsRes, intsRes, usersRes] = await Promise.allSettled([
        fetchApi<MaybeRedacted<VacancyDetailView>>(`/vacancies/${encodeURIComponent(id)}`),
        getApi<PaginatedResult<Application>>(`/applications?vacancyId=${encodeURIComponent(id)}&pageSize=100`),
        getApi<Interview[] | { data?: Interview[] }>(`/interviews?vacancyId=${encodeURIComponent(id)}`),
        getApi<InterviewerUser[] | { data?: InterviewerUser[] }>('/users/interviewers'),
      ]);

      let vacancy: VacancyDetailView | null = null;
      let redactedJob: RedactedVacancy | null = null;
      let forbidden = false;

      if (vRes.status === 'fulfilled' && vRes.value) {
        if (isRedactedVacancy(vRes.value)) redactedJob = vRes.value;
        else vacancy = vRes.value;
      } else if (vRes.status === 'rejected' && isForbiddenError(vRes.reason)) {
        forbidden = true;
      }

      const applications = appsRes.status === 'fulfilled' && Array.isArray(appsRes.value?.data)
        ? appsRes.value.data
        : [];
      const interviews = intsRes.status === 'fulfilled' && intsRes.value
        ? (Array.isArray(intsRes.value) ? intsRes.value : (intsRes.value.data ?? []))
        : [];
      const interviewers = usersRes.status === 'fulfilled' && usersRes.value
        ? (Array.isArray(usersRes.value) ? usersRes.value : (usersRes.value.data ?? []))
        : [];

      return { vacancy, redactedJob, forbidden, applications, interviews, interviewers };
    },
  });

  const payload = analyticsRes.kind === 'ready' ? analyticsRes.data : null;
  const vacancy = payload?.vacancy ?? null;
  const redactedJob = payload?.redactedJob ?? null;
  const isForbidden = payload?.forbidden ?? false;
  const rawApplications = useMemo(() => payload?.applications ?? [], [payload]);
  const interviews = useMemo(() => payload?.interviews ?? [], [payload]);
  const interviewers = useMemo(() => payload?.interviewers ?? [], [payload]);

  const jobTitle = vacancy?.position?.title || vacancy?.title || 'Job Analytics';
  useSetBreadcrumbTitle(vacancy ? `${jobTitle} Analytics` : 'Job Analytics');

  const statusLabel = vacancy?.status || '—';
  const departmentName = (vacancy as unknown as { department?: string } | null | undefined)?.department || vacancy?.branch?.name || '—';
  const locationText = vacancy?.location || vacancy?.branch?.name || '—';
  const employmentType = vacancy?.vacancyRequest?.employmentType || 'Full-time';
  const openingType = openingTypeLabel(vacancy?.vacancyRequest?.openingType);
  const nationalityPreference = (vacancy?.vacancyRequest?.nationalityPreference ?? []).filter(Boolean);
  const openedDateStr = vacancy?.openedAt || vacancy?.createdAt
    ? new Date(vacancy.openedAt || vacancy.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    : '—';

  const recruiterAssignment =
    vacancy?.assignments?.find((a) => a.assignmentKind === 'PRIMARY') ||
    vacancy?.assignments?.find((a) => a.roleCode === 'RECRUITER' || a.roleCode === 'LEAD_RECRUITER') ||
    vacancy?.assignments?.[0];
  const recruiterUser = recruiterAssignment
    ? interviewers.find((u) => u.id === recruiterAssignment.userId)
      || (recruiterAssignment as unknown as { user?: { displayName?: string; name?: string } } | null | undefined)?.user
    : null;
  const recruiterName = recruiterUser?.displayName || recruiterUser?.name || 'Unassigned';

  const applications = useMemo(() => {
    return rawApplications.filter((a) => {
      if (dateRange === 'All Time') return true;
      const windowDays = dateRange === 'This Month' ? 30 : 90;
      const timestamp = new Date(a.appliedAt || a.createdAt).getTime();
      if (Number.isNaN(timestamp)) return true;
      return Date.now() - timestamp <= windowDays * 24 * 60 * 60 * 1000;
    });
  }, [rawApplications, dateRange]);

  const vacancyInterviews = useMemo(() => {
    const appIds = new Set(applications.map((a) => a.id));
    return interviews.filter((i) => appIds.has(i.applicationId));
  }, [applications, interviews]);

  const appliedStageCount = applications.filter((a) => a.stage === 'Applied').length;
  const screeningStageCount = applications.filter((a) => a.stage === 'Screening').length;
  const totalApps = Math.max(
    applications.length,
    dateRange === 'All Time' ? (vacancy?.funnelCounts?.applied ?? 0) : 0,
  );
  const qualifiedApps = applications.filter((a) => !['Applied', 'New', 'Rejected', 'Withdrawn'].includes(a.stage)).length;
  const interviewCount = dateRange === 'All Time' ? (vacancy?.funnelCounts?.interviews ?? vacancyInterviews.length) : vacancyInterviews.length;
  const offerCount = dateRange === 'All Time' ? (vacancy?.funnelCounts?.offer ?? applications.filter((a) => a.stage === 'Offer').length) : applications.filter((a) => a.stage === 'Offer').length;
  const hireCount = dateRange === 'All Time'
    ? (vacancy?.joinedHeadcount ?? vacancy?.funnelCounts?.joined ?? applications.filter((a) => a.stage === 'Joined' || (a as unknown as { stage?: string; status?: string }).stage === 'Hired' || (a as unknown as { status?: string }).status === 'HIRED').length)
    : applications.filter((a) => a.stage === 'Joined' || (a as unknown as { stage?: string; status?: string }).stage === 'Hired' || (a as unknown as { status?: string }).status === 'HIRED').length;
  const daysOpen = vacancy?.openedAt || vacancy?.createdAt
    ? Math.max(0, Math.floor((Date.now() - new Date(vacancy.openedAt || vacancy.createdAt).getTime()) / (1000 * 60 * 60 * 24)))
    : 0;
  const newThisWeek = applications.filter((a) => Date.now() - new Date(a.appliedAt || a.createdAt).getTime() <= 7 * 24 * 60 * 60 * 1000).length;

  const activeApps = useMemo(
    () => applications.filter((a) => !['Joined', 'Rejected', 'Withdrawn'].includes(a.stage)),
    [applications],
  );

  const needingAction = useMemo(
    () =>
      [...activeApps].sort(
        (a, b) => new Date(a.appliedAt || a.createdAt).getTime() - new Date(b.appliedAt || b.createdAt).getTime(),
      ),
    [activeApps],
  );

  const actionPager = usePaginatedView({
    items: needingAction,
    page: actionPage,
    cacheKeyPrefix: `job-analytics:${id}:action:${dateRange}`,
  });

  const sourceBreakdown = useMemo(() => {
    const counts = applications.reduce<Record<string, number>>((acc, a) => {
      const src = a.source || 'Direct / Careers';
      acc[src] = (acc[src] || 0) + 1;
      return acc;
    }, {});
    return Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);
  }, [applications]);

  const bottlenecks = useMemo(() => {
    return (['Screening', 'Interview', 'Offer'] as const)
      .map((stage) => {
        const inStage = activeApps.filter((a) => a.stage === stage);
        const stuck = inStage.filter((a) => {
          const age = Math.floor((Date.now() - new Date(a.appliedAt || a.createdAt).getTime()) / (1000 * 60 * 60 * 24));
          return age >= 7;
        }).length;
        return { stage, total: inStage.length, stuck };
      })
      .filter((b) => b.stuck > 0);
  }, [activeApps]);

  if (analyticsRes.kind === 'loading') {
    return (
      <div className="rf2-jobs rf2-ja">
        <WorkspaceHeaderV2
          variant="hero"
          eyebrow="Saudi German Health · Job analytics"
          title="Job Analytics"
          icon={<BarChart3 />}
          description="Fetching vacancy performance and funnel telemetry."
        />
        <SkeletonV2 lines={8} label="Loading job analytics…" />
      </div>
    );
  }

  if (analyticsRes.kind === 'error') {
    return (
      <div className="rf2-jobs rf2-ja">
        <div role="alert">
          <EmptyStateV2
            title="Could not load job analytics"
            body={analyticsRes.error instanceof Error ? analyticsRes.error.message : 'Something went wrong.'}
            action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setRefreshTick((n) => n + 1)}>Try again</ButtonV2>}
          />
        </div>
      </div>
    );
  }

  if (redactedJob) {
    return <RedactedJobDetail job={redactedJob} onBack={() => navigate('/vacancies')} />;
  }

  if (isForbidden) {
    return (
      <div className="rf2-jobs rf2-ja">
        <ForbiddenStateV2
          title="You do not have access to this job"
          body="Your role does not permit viewing analytics for this position."
          action={<ButtonV2 kind="secondary" icon={<ArrowLeft />} onClick={() => navigate('/vacancies')}>Back to open jobs</ButtonV2>}
        />
      </div>
    );
  }

  if (!vacancy) {
    return (
      <div className="rf2-jobs rf2-ja">
        <EmptyStateV2
          title="Job analytics not found"
          body="The requested position could not be found or has been removed."
          action={<ButtonV2 kind="secondary" icon={<ArrowLeft />} onClick={() => navigate('/reports')}>Back to reports</ButtonV2>}
        />
      </div>
    );
  }

  const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

  const funnelStages = [
    { label: 'Applied', count: appliedStageCount, cls: '' },
    { label: 'Screening', count: screeningStageCount, cls: 'rf2-ja__fill--success' },
    { label: 'Interview', count: interviewCount, cls: 'rf2-ja__fill--info' },
    { label: 'Offer', count: offerCount, cls: 'rf2-ja__fill--warning' },
    { label: 'Hired', count: hireCount, cls: 'rf2-ja__fill--success' },
  ];

  const conversions = [
    { label: 'Applied → Screening', num: screeningStageCount, den: totalApps },
    { label: 'Screening → Interview', num: interviewCount, den: screeningStageCount },
    { label: 'Interview → Offer', num: offerCount, den: interviewCount },
    { label: 'Offer → Hired', num: hireCount, den: offerCount },
  ];

  const dotClasses = ['rf2-ja__seg--mid', 'rf2-ja__seg--fresh', 'rf2-ja__seg--warn', 'rf2-ja__seg--late'];

  return (
    <div className="rf2-jobs rf2-ja">
      <WorkspaceHeaderV2
        variant="hero"
        eyebrow="Saudi German Health · Job analytics"
        title={jobTitle}
        icon={<BarChart3 />}
        description={`Pipeline telemetry and conversion metrics · ${statusLabel}`}
        actions={
          <div className="rf2-ja__header-actions">
            <StatusChip tone={vacancyStatusTone(statusLabel)} label={statusLabel} />
            <ButtonV2 kind="secondary" size="sm" icon={<ArrowLeft />} onClick={() => navigate('/reports')}>
              Back to reports
            </ButtonV2>
            <ButtonV2
              kind="secondary"
              size="sm"
              icon={<RotateCw />}
              aria-label="Refresh metrics"
              onClick={() => {
                setRefreshTick((n) => n + 1);
                setStatusNotice('Job analytics refreshed.');
              }}
            >
              Refresh
            </ButtonV2>
            <div className="rf2-ja__range">
              <SelectV2
                label="Date range"
                fieldClassName="rf2-sr-label"
                value={dateRange}
                onChange={(e) => {
                  setDateRange(e.target.value as DateRangeOption);
                  setActionPage(1);
                }}
              >
                <option value="All Time">All Time</option>
                <option value="This Month">This Month (30d)</option>
                <option value="Last 90 Days">Last 90 Days</option>
              </SelectV2>
            </div>
          </div>
        }
      />

      <p className="rf2-ja__meta" aria-label="Position metadata">
        <span className="rf2-ja__meta-item">{departmentName}</span>
        <span className="rf2-ja__meta-sep" aria-hidden="true">·</span>
        <span className="rf2-ja__meta-item">{locationText}</span>
        <span className="rf2-ja__meta-sep" aria-hidden="true">·</span>
        <span className="rf2-ja__meta-item">{employmentType}</span>
        <span className="rf2-ja__meta-sep" aria-hidden="true">·</span>
        <span className="rf2-ja__meta-item">{openingType}</span>
        {nationalityPreference.length > 0 ? (
          <>
            <span className="rf2-ja__meta-sep" aria-hidden="true">·</span>
            <span className="rf2-ja__meta-item">Prefers: {nationalityPreference.join(', ')}</span>
          </>
        ) : null}
        <span className="rf2-ja__meta-sep" aria-hidden="true">·</span>
        <span className="rf2-ja__meta-item">Opened {openedDateStr}</span>
        <span className="rf2-ja__meta-sep" aria-hidden="true">·</span>
        <span className="rf2-ja__meta-item">Recruiter: {recruiterName}</span>
      </p>

      {statusNotice ? (
        <p className="rf2-inline-note" data-tone="info" role="status">
          <Info aria-hidden="true" /> {statusNotice}
        </p>
      ) : null}

      <ul className="rf2-ja__kpis" aria-label="Key job metrics">
        <li className="rf2-ja__kpi">
          <div className="rf2-ja__kpi-top">
            <span className="rf2-ja__kpi-icon" data-tone="info" aria-hidden="true"><FileText /></span>
            <span className="rf2-ja__kpi-label">Applications</span>
          </div>
          <div>
            <p className="rf2-ja__kpi-value">{totalApps}</p>
            <p className="rf2-ja__kpi-sub">{newThisWeek} new this week</p>
          </div>
        </li>
        <li className="rf2-ja__kpi">
          <div className="rf2-ja__kpi-top">
            <span className="rf2-ja__kpi-icon" data-tone="success" aria-hidden="true"><Users /></span>
            <span className="rf2-ja__kpi-label">Qualified</span>
          </div>
          <div>
            <p className="rf2-ja__kpi-value">{qualifiedApps}</p>
            <p className="rf2-ja__kpi-sub">{pct(qualifiedApps, totalApps)}% of total</p>
          </div>
        </li>
        <li className="rf2-ja__kpi">
          <div className="rf2-ja__kpi-top">
            <span className="rf2-ja__kpi-icon" data-tone="info" aria-hidden="true"><Calendar /></span>
            <span className="rf2-ja__kpi-label">Interviews</span>
          </div>
          <div>
            <p className="rf2-ja__kpi-value">{interviewCount}</p>
            <p className="rf2-ja__kpi-sub">{vacancyInterviews.length} sessions</p>
          </div>
        </li>
        <li className="rf2-ja__kpi">
          <div className="rf2-ja__kpi-top">
            <span className="rf2-ja__kpi-icon" data-tone="warning" aria-hidden="true"><FileSignature /></span>
            <span className="rf2-ja__kpi-label">Offers</span>
          </div>
          <div>
            <p className="rf2-ja__kpi-value">{offerCount}</p>
            <p className="rf2-ja__kpi-sub">{hireCount} accepted</p>
          </div>
        </li>
        <li className="rf2-ja__kpi">
          <div className="rf2-ja__kpi-top">
            <span className="rf2-ja__kpi-icon" data-tone="success" aria-hidden="true"><UserCheck /></span>
            <span className="rf2-ja__kpi-label">Hires</span>
          </div>
          <div>
            <p className="rf2-ja__kpi-value">{hireCount}</p>
            <p className="rf2-ja__kpi-sub">Target: {vacancy.approvedHeadcount || 1}</p>
          </div>
        </li>
        <li className="rf2-ja__kpi">
          <div className="rf2-ja__kpi-top">
            <span className="rf2-ja__kpi-icon" data-tone="info" aria-hidden="true"><Clock /></span>
            <span className="rf2-ja__kpi-label">Time to Fill</span>
          </div>
          <div>
            <p className="rf2-ja__kpi-value">{daysOpen}<span className="rf2-ja__kpi-unit">days</span></p>
            <p className="rf2-ja__kpi-sub">Target: 45 days</p>
          </div>
        </li>
      </ul>

      <div className="rf2-ja__grid">
        <section className="rf2-ja__card rf2-ja__col-4" aria-labelledby="ja-funnel-h">
          <div className="rf2-ja__card-head">
            <h2 id="ja-funnel-h" className="rf2-ja__card-title">Applications by Stage</h2>
          </div>
          <ul className="rf2-ja__bars">
            {funnelStages.map((stage) => {
              const rate = pct(stage.count, totalApps);
              return (
                <li key={stage.label} className="rf2-ja__bar-row">
                  <div className="rf2-ja__bar-head">
                    <span className="rf2-ja__bar-name">{stage.label}</span>
                    <span className="rf2-ja__bar-val">{stage.count} ({rate}%)</span>
                  </div>
                  <div className="rf2-ja__track" aria-hidden="true">
                    <div
                      className={`rf2-ja__fill ${stage.cls}`.trim()}
                      style={{ width: `${stage.count > 0 ? Math.max(8, rate) : 0}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="rf2-ja__card-foot">
            <span>Overall conversion rate</span>
            <StatusChip tone="info" label={`${totalApps > 0 ? ((hireCount / totalApps) * 100).toFixed(1) : '0.0'}%`} />
          </div>
        </section>

        <section className="rf2-ja__card rf2-ja__col-5" aria-labelledby="ja-aging-h">
          <div className="rf2-ja__card-head">
            <h2 id="ja-aging-h" className="rf2-ja__card-title">Stage Aging</h2>
            <div className="rf2-ja__legend" aria-label="Aging bands">
              <span><span className="rf2-ja__dot rf2-ja__seg--fresh" aria-hidden="true" />0–3d</span>
              <span><span className="rf2-ja__dot rf2-ja__seg--mid" aria-hidden="true" />4–7d</span>
              <span><span className="rf2-ja__dot rf2-ja__seg--warn" aria-hidden="true" />8–14d</span>
              <span><span className="rf2-ja__dot rf2-ja__seg--late" aria-hidden="true" />15+d</span>
            </div>
          </div>
          {activeApps.length === 0 ? (
            <div className="rf2-ja__center-empty">No active applicants currently in pipeline.</div>
          ) : (
            <ul className="rf2-ja__bars">
              {(['Applied', 'Screening', 'Interview', 'Offer'] as const).map((stage) => {
                const inStage = activeApps.filter((a) => a.stage === stage);
                if (inStage.length === 0) return null;
                let d0_3 = 0;
                let d4_7 = 0;
                let d8_14 = 0;
                let d15_plus = 0;
                for (const a of inStage) {
                  const age = Math.floor((Date.now() - new Date(a.appliedAt || a.createdAt).getTime()) / (1000 * 60 * 60 * 24));
                  if (age <= 3) d0_3 += 1;
                  else if (age <= 7) d4_7 += 1;
                  else if (age <= 14) d8_14 += 1;
                  else d15_plus += 1;
                }
                const total = inStage.length;
                return (
                  <li key={stage} className="rf2-ja__bar-row">
                    <div className="rf2-ja__bar-head">
                      <span className="rf2-ja__bar-name">{stage}</span>
                      <span className="rf2-ja__bar-val">{d0_3} · {d4_7} · {d8_14} · {d15_plus}</span>
                    </div>
                    <div className="rf2-ja__track" aria-hidden="true">
                      {d0_3 > 0 ? <div className="rf2-ja__seg rf2-ja__seg--fresh" style={{ width: `${(d0_3 / total) * 100}%` }} /> : null}
                      {d4_7 > 0 ? <div className="rf2-ja__seg rf2-ja__seg--mid" style={{ width: `${(d4_7 / total) * 100}%` }} /> : null}
                      {d8_14 > 0 ? <div className="rf2-ja__seg rf2-ja__seg--warn" style={{ width: `${(d8_14 / total) * 100}%` }} /> : null}
                      {d15_plus > 0 ? <div className="rf2-ja__seg rf2-ja__seg--late" style={{ width: `${(d15_plus / total) * 100}%` }} /> : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="rf2-ja__card-foot">
            <span>0%</span><span>25%</span><span>50%</span><span>75%</span><span>100%</span>
          </div>
        </section>

        <section className="rf2-ja__card rf2-ja__col-3" aria-labelledby="ja-source-h">
          <div className="rf2-ja__card-head">
            <h2 id="ja-source-h" className="rf2-ja__card-title">Applications by Source</h2>
          </div>
          {applications.length === 0 ? (
            <div className="rf2-ja__center-empty">No source telemetry available.</div>
          ) : (
            <div className="rf2-ja__source-wrap">
              <div className="rf2-ja__ring" aria-label={`${totalApps} total applications`}>
                <span className="rf2-ja__ring-num">{totalApps}</span>
                <span className="rf2-ja__ring-label">Total</span>
              </div>
              <ul className="rf2-ja__source-list">
                {sourceBreakdown.map(([src, count], idx) => (
                  <li key={src} className="rf2-ja__source-item">
                    <span>
                      <span className={`rf2-ja__dot ${dotClasses[idx % dotClasses.length]}`} aria-hidden="true" />
                      {src}
                    </span>
                    <strong className="rf2-ja__bar-val">{count} ({pct(count, totalApps || 1)}%)</strong>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="rf2-ja__card-foot">
            <span>Recorded channels</span>
            <strong>{totalApps > 0 ? `${totalApps} total` : '0 applications'}</strong>
          </div>
        </section>
      </div>

      <div className="rf2-ja__grid">
        <section className="rf2-ja__card rf2-ja__col-4" aria-labelledby="ja-conv-h">
          <div className="rf2-ja__card-head">
            <h2 id="ja-conv-h" className="rf2-ja__card-title">Conversion Rates</h2>
          </div>
          <ul className="rf2-ja__bars">
            {conversions.map((item) => {
              const rate = pct(item.num, item.den);
              return (
                <li key={item.label} className="rf2-ja__bar-row">
                  <div className="rf2-ja__bar-head">
                    <span className="rf2-ja__bar-name">{item.label}</span>
                    <span className="rf2-ja__bar-val">{rate}% · {item.num} / {item.den}</span>
                  </div>
                  <div className="rf2-ja__track" aria-hidden="true">
                    <div className="rf2-ja__fill" style={{ width: `${Math.min(100, rate)}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="rf2-ja__card rf2-ja__col-5" aria-labelledby="ja-turnaround-h">
          <div className="rf2-ja__card-head">
            <h2 id="ja-turnaround-h" className="rf2-ja__card-title">Interviewer Turnaround</h2>
            <StatusChip tone="neutral" label="Vacancy-scoped" />
          </div>
          <div className="rf2-ja__center-empty">
            <span className="rf2-ja__kpi-icon" data-tone="info" aria-hidden="true"><Clock /></span>
            <strong className="rf2-ja__bar-val">
              {vacancyInterviews.length > 0
                ? `${vacancyInterviews.length} ${vacancyInterviews.length === 1 ? 'Interview' : 'Interviews'} Recorded`
                : 'No Interview Turnaround Data'}
            </strong>
            <span>
              {vacancyInterviews.length > 0
                ? `Tracking evaluation turnaround across ${vacancyInterviews.length} scheduled sessions for this position.`
                : 'Turnaround telemetry populates as interview scorecards and evaluations are submitted.'}
            </span>
          </div>
        </section>

        <section className="rf2-ja__card rf2-ja__col-3" aria-labelledby="ja-bottlenecks-h">
          <div className="rf2-ja__card-head">
            <h2 id="ja-bottlenecks-h" className="rf2-ja__card-title">Top Bottlenecks</h2>
          </div>
          {bottlenecks.length === 0 ? (
            <div className="rf2-ja__center-empty">
              <span className="rf2-ja__kpi-icon" data-tone="success" aria-hidden="true"><CheckCircle2 /></span>
              <span>No SLA bottlenecks detected. All active applicants are within the 7-day stage threshold.</span>
            </div>
          ) : (
            <ul className="rf2-ja__bottlenecks">
              {bottlenecks.map((b) => (
                <li key={b.stage} className="rf2-ja__bottleneck">
                  <div>
                    <strong className="rf2-ja__bar-val">{b.stage}</strong>
                    <div className="rf2-ja__mobile-meta">{b.stuck} stuck &gt; 7d</div>
                  </div>
                  <StatusChip tone="danger" label={`${pct(b.stuck, b.total || 1)}%`} />
                </li>
              ))}
            </ul>
          )}
          <div className="rf2-ja__card-foot">
            <span>Stage SLA threshold</span>
            <ButtonV2
              kind="tertiary"
              size="sm"
              onClick={() => setStatusNotice('Bottlenecks are evaluated against a 7-day stage SLA threshold.')}
            >
              View SLA policy
            </ButtonV2>
          </div>
        </section>
      </div>

      <section className="rf2-ja__action-panel" aria-labelledby="ja-action-h">
        <div className="rf2-ja__action-head">
          <h2 id="ja-action-h" className="rf2-ja__card-title">
            Applicants Needing Action ({needingAction.length})
          </h2>
          {needingAction.length > 0 ? (
            <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={`/vacancies/${encodeURIComponent(id)}`}>
              Open pipeline ({needingAction.length})
            </Link>
          ) : null}
        </div>

        {needingAction.length === 0 ? (
          <EmptyStateV2
            headingLevel={3}
            title="No applicants waiting on action"
            body="All active files for this position are up to date."
          />
        ) : (
          <>
            <div className="rf2-jscroll rf2-ja__desktop-table" role="region" aria-label="Applicants needing action">
              <table className="rf2-jtable" aria-label="Applicants needing action">
                <thead>
                  <tr>
                    <th scope="col">Applicant</th>
                    <th scope="col">Stage</th>
                    <th scope="col">Waiting on</th>
                    <th scope="col" className="rf2-num">Age</th>
                    <th scope="col">Waiting since</th>
                    <th scope="col">SLA</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {actionPager.pageRows.map((app) => {
                    const candidateName = app.candidate
                      ? `${app.candidate.firstName} ${app.candidate.lastName}`.trim()
                      : (app as unknown as { candidateName?: string }).candidateName || 'Unknown candidate';
                    const age = Math.max(0, Math.floor((Date.now() - new Date(app.appliedAt || app.createdAt).getTime()) / (1000 * 60 * 60 * 24)));
                    const sla = slaTone(age);
                    const waitingOn =
                      app.stage === 'Interview'
                        ? 'Interview feedback'
                        : app.stage === 'Screening'
                          ? 'Screening review'
                          : 'Stage progression';
                    const owner = app.taskOwnerName || app.primaryRecruiterName || recruiterName;

                    return (
                      <tr key={app.id}>
                        <th scope="row">
                          <span className="rf2-jtable__name">{candidateName}</span>
                          <span className="rf2-jtable__sub">APP-{app.id.slice(0, 8)}</span>
                        </th>
                        <td><StatusChip tone="info" label={app.stage} /></td>
                        <td>
                          <span className="rf2-jtable__name">{waitingOn}</span>
                          <span className="rf2-jtable__sub">{owner}</span>
                        </td>
                        <td className="rf2-num">{age}d</td>
                        <td>
                          {new Date(app.appliedAt || app.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}
                        </td>
                        <td><StatusChip tone={sla.tone} label={sla.label} /></td>
                        <td>
                          <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={`/applications/${encodeURIComponent(app.id)}`}>
                            Review
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <ul className="rf2-ja__mobile-list" aria-label="Applicants needing action cards">
              {actionPager.pageRows.map((app) => {
                const candidateName = app.candidate
                  ? `${app.candidate.firstName} ${app.candidate.lastName}`.trim()
                  : (app as unknown as { candidateName?: string }).candidateName || 'Unknown candidate';
                const age = Math.max(0, Math.floor((Date.now() - new Date(app.appliedAt || app.createdAt).getTime()) / (1000 * 60 * 60 * 24)));
                const sla = slaTone(age);
                const owner = app.taskOwnerName || app.primaryRecruiterName || recruiterName;
                return (
                  <li key={app.id} className="rf2-ja__mobile-card">
                    <div className="rf2-ja__mobile-top">
                      <div>
                        <strong className="rf2-jtable__name">{candidateName}</strong>
                        <p className="rf2-ja__mobile-meta">{app.stage} · {owner} · {age}d</p>
                      </div>
                      <StatusChip tone={sla.tone} label={sla.label} />
                    </div>
                    <div>
                      <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={`/applications/${encodeURIComponent(app.id)}`}>
                        Review file
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>

            <PaginationBarV2
              ariaLabel="Applicants needing action pagination"
              itemLabel="applicants"
              page={actionPager.safePage}
              pageCount={actionPager.pageCount}
              start={actionPager.start}
              end={actionPager.end}
              total={actionPager.total}
              onPageChange={setActionPage}
            />
          </>
        )}
      </section>
    </div>
  );
}

export default JobAnalyticsPage;

export { JobAnalyticsPage as JobAnalyticsV2 };
