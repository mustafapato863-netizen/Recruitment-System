import { TalentAcquisitionBreakdowns } from './TalentAcquisitionBreakdowns';
import type { TalentAcquisitionMetrics } from '@recruitflow/contracts';
import { openingTypeLabel } from '../api/requisitions';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  Armchair,
  BarChart3,
  BriefcaseBusiness,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  Filter,
  PauseCircle,
  PhoneCall,
  RotateCw,
  Send,
  ShieldAlert,
  Target,
  UserCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { ApiError, downloadFileApi, getApi } from '../../api/client';
import { ButtonV2, EmptyStateV2, SkeletonV2, StatusChip } from '../../components/v2';
import './operational-reports.css';

export interface VacancyTrackerRow {
  requestId: string;
  requestCode: string;
  vacancyId: string | null;
  vacancyCode: string | null;
  positionTitle: string;
  branchId: string;
  branchName: string;
  departmentId: string;
  departmentName: string;
  openingType: string;
  ownerName: string;
  status: string;
  isOpen: boolean;
  approvedAt: string | null;
  activatedAt: string | null;
  requestedSeats: number;
  filledSeats: number;
  remainingSeats: number;
  vacantDays: number | null;
}

export interface VacancyTrackerResponse {
  range: { from: string; to: string };
  summary: {
    totalRequestsCount: number;
    openRequestsCount: number;
    totalRequestedSeats: number;
    totalFilledSeats: number;
    totalRemainingSeats: number;
  };
  rows: VacancyTrackerRow[];
}

export interface CandidateActivityRow {
  applicationId: string;
  applicationCode: string;
  candidateName: string;
  positionTitle: string;
  branchName: string;
  departmentName: string;
  source: string;
  ownerName: string;
  currentStage: string;
  appliedAt: string;
  applied: boolean;
  reachedScreening: boolean;
  reachedHrInterview: boolean;
  reachedTechnicalInterview: boolean;
  reachedAssessmentInterview: boolean;
  offerSent: boolean;
  offerDeclined: boolean;
  declineReason: string | null;
  joined: boolean;
  joinedAt: string | null;
}

export interface CandidateActivityResponse {
  range: { from: string; to: string };
  totals: {
    applications: number;
    applied: number;
    screening: number;
    hrInterview: number;
    technicalInterview: number;
    assessmentInterview: number;
    offerSent: number;
    offerDeclined: number;
    joined: number;
  };
  bySource: Array<{
    source: string;
    applied: number;
    screening: number;
    interviews: number;
    offerSent: number;
    joined: number;
  }>;
  declineReasons: Array<{ reason: string; count: number }>;
  rows: CandidateActivityRow[];
}

export interface MonthlyManagerReportResponse {
  talentAcquisition?: TalentAcquisitionMetrics;
  range: { from: string; to: string; month: string | null; organizationTimezone: string };
  definitions: {
    hiredVsAccepted: string;
    sourcedInvited: string;
    cohortVsActivity: string;
  };
  vacancyTracker: {
    summary: {
      totalRequestsCount: number;
      openRequestsCount: number;
      plannedSeats: number;
      filledSeats: number;
      remainingSeats: number;
      stillNeededSeats?: number;
      onHoldSeats: number;
      offersInProgress: number;
    };
    byBranch: Array<{
      branchId: string;
      branchName: string;
      openRequestsCount: number;
      plannedSeats: number;
      filledSeats: number;
      remainingSeats: number;
      onHoldSeats: number;
      offersInProgress: number;
    }>;
    rows: Array<{
      requestId: string;
      requestCode: string;
      vacancyId: string | null;
      vacancyCode: string | null;
      positionTitle: string;
      branchName: string;
      departmentName: string;
      openingType: string;
      ownerName: string;
      status: string;
      plannedSeats: number;
      filledSeats: number;
      remainingSeats: number;
      onHoldSeats: number;
      offersInProgress: number;
      blockerReason: string | null;
      blockerOwnerName: string | null;
      blockerNextAction: string | null;
      blockerTargetDate: string | null;
    }>;
  };
  candidateActivity: {
    totals: {
      uniqueApplications: number;
      sourcedInvited: number;
      cvsReviewed: number;
      screeningTotal: number;
      screeningPassed: number;
      screeningOnHold: number;
      screeningFailed: number;
      hrPanelTechnicalInterviews: number;
      preHireAssessments: number;
      offerDrafts: number;
      offersActuallySent: number;
      offersAccepted: number;
      offersDeclined: number;
      actualJoins: number;
    };
    byRecruiter: Array<{
      recruiterId: string;
      recruiterName: string;
      sourcedInvited: number;
      cvsReviewed: number;
      screeningTotal: number;
      screeningPassed: number;
      screeningOnHold: number;
      screeningFailed: number;
      interviews: number;
      preHireAssessments: number;
      offerDrafts: number;
      offersSent: number;
      offersAccepted: number;
      offersDeclined: number;
      actualJoins: number;
    }>;
    declineReasons: Array<{ reason: string; count: number }>;
    rows: Array<{
      applicationId: string;
      applicationCode: string;
      candidateName: string;
      positionTitle: string;
      branchName: string;
      departmentName: string;
      source: string;
      ownerName: string;
      currentStage: string;
      screeningOutcome: string | null;
      hrPanelTechnicalInterview: boolean;
      preHireAssessment: boolean;
      offerDraftOnly: boolean;
      offerActuallySent: boolean;
      offerAccepted: boolean;
      offerDeclined: boolean;
      declineReason: string | null;
      actualJoined: boolean;
    }>;
  };
  cohortFunnel: {
    sourcedInvited: { available: boolean; count: number; note: string };
    stages: Array<{
      key: string;
      label: string;
      count: number;
      conversionFromPreviousPct: number | null;
      cohortConversionPct: number | null;
    }>;
  };
  joiningForecast: {
    summary: { thisMonthCount: number; nextMonthCount: number; actualJoinsInPeriod: number };
    byBranch: Array<{
      branchId: string;
      branchName: string;
      timezone: string;
      thisMonthCount: number;
      nextMonthCount: number;
    }>;
    rows: Array<{
      applicationId: string;
      applicationCode: string;
      candidateName: string;
      positionTitle: string;
      branchName: string;
      branchTimezone: string;
      recruiterName: string;
      offerOrHiringStatus: string;
      expectedJoiningDate: string;
      bucket: 'thisMonth' | 'nextMonth';
    }>;
  };
  followUp: {
    totalOpenItems: number;
    rows: Array<{
      kind: string;
      referenceCode: string;
      title: string;
      branchName: string;
      delayReason: string;
      ownerName: string;
      nextAction: string;
      targetDate: string | null;
      vacancyId: string | null;
      applicationId: string | null;
    }>;
  };
}

export interface OperationalReportsFilter {
  country?: string | null;
  month?: string | null;
  from?: string | null;
  to?: string | null;
  branchId?: string | null;
  departmentId?: string | null;
  ownerId?: string | null;
  vacancyId?: string | null;
}

function OpsKpiCard({
  icon,
  tone = 'info',
  value,
  label,
  testId,
}: {
  icon: ReactNode;
  tone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral';
  value: number;
  label: string;
  testId?: string;
}) {
  return (
    <li className="rf2-ops-kpi">
      <span className="rf2-ops-kpi__icon" data-tone={tone} aria-hidden="true">
        {icon}
      </span>
      <span className="rf2-ops-kpi__copy">
        <span className="rf2-ops-kpi__value" data-testid={testId}>{value}</span>
        <span className="rf2-ops-kpi__label">{label}</span>
      </span>
    </li>
  );
}

export function buildOperationalReportQuery(filters: OperationalReportsFilter): string {
  const qs = new URLSearchParams();
  if (filters.country) qs.set('country', filters.country);
  if (filters.month) qs.set('month', filters.month);
  if (filters.from) qs.set('from', filters.from);
  if (filters.to) qs.set('to', filters.to);
  if (filters.branchId && filters.branchId !== 'all') qs.set('branchId', filters.branchId);
  if (filters.departmentId && filters.departmentId !== 'all') qs.set('departmentId', filters.departmentId);
  if (filters.ownerId && filters.ownerId !== 'all') qs.set('ownerId', filters.ownerId);
  if (filters.vacancyId && filters.vacancyId !== 'all') qs.set('vacancyId', filters.vacancyId);
  const str = qs.toString();
  return str ? `?${str}` : '';
}

const MONTHLY_SECTIONS = [
  ['mm-vt-heading', 'Vacancy tracker'],
  ['mm-ca-heading', 'Candidate activity'],
  ['mm-funnel-heading', 'Hiring funnel'],
  ['mm-jf-heading', 'Joining forecast'],
  ['mm-fu-heading', 'Follow-ups'],
] as const;
const PERIOD_DATE = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Africa/Cairo' });

export function OperationalReportsPanel({
  filters,
  defaultOpen = true,
  initialTab = 'vacancy',
  activeTab,
  summaryOnly = false,
  onReportStateChange,
}: {
  filters: OperationalReportsFilter;
  defaultOpen?: boolean;
  initialTab?: 'monthly' | 'vacancy' | 'activity';
  activeTab?: 'monthly' | 'vacancy' | 'activity';
  summaryOnly?: boolean;
  onReportStateChange?: (open: boolean, tab: 'monthly' | 'vacancy' | 'activity') => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [localTab, setTab] = useState<'monthly' | 'vacancy' | 'activity'>(initialTab);
  const [monthlyData, setMonthlyData] = useState<MonthlyManagerReportResponse | null>(null);
  const [vacancyData, setVacancyData] = useState<VacancyTrackerResponse | null>(null);
  const [activityData, setActivityData] = useState<CandidateActivityResponse | null>(null);
  const [loading, setLoading] = useState(defaultOpen);
  const [error, setError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const tab = activeTab ?? localTab;
  const queryStr = buildOperationalReportQuery(tab === 'monthly' ? filters : { ...filters, country: null });
  const loadKey = `${tab}:${queryStr}:${attempt}`;
  const isLoading = loading || loadedKey !== loadKey;

  const selectTab = (nextTab: 'monthly' | 'vacancy' | 'activity', nextOpen = true) => {
    if (activeTab === undefined) setTab(nextTab);
    setOpen(nextOpen);
    onReportStateChange?.(nextOpen, nextTab);
  };

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setLoading(true);
    setError(null);
    const endpoint = tab === 'monthly'
      ? `/reports/monthly-manager${queryStr}`
      : tab === 'vacancy'
        ? `/reports/vacancy-tracker${queryStr}`
        : `/reports/candidate-activity${queryStr}`;

    getApi<MonthlyManagerReportResponse | VacancyTrackerResponse | CandidateActivityResponse>(endpoint)
      .then((res) => {
        if (!alive) return;
        if (tab === 'monthly') {
          const mr = res as MonthlyManagerReportResponse;
          if (!mr?.vacancyTracker || !mr.candidateActivity) throw new Error('The monthly report is unavailable.');
          setMonthlyData(mr);
        } else if (tab === 'vacancy') {
          const vt = res as VacancyTrackerResponse;
          if (!vt?.summary || !Array.isArray(vt.rows)) throw new Error('The vacancy tracker is unavailable.');
          setVacancyData(vt);
        } else {
          const ca = res as CandidateActivityResponse;
          if (!ca?.totals || !Array.isArray(ca.rows)) throw new Error('Candidate activity is unavailable.');
          setActivityData(ca);
        }
        setLoadedKey(loadKey);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof ApiError || e instanceof Error ? e.message : 'Could not load operational report.');
        setLoadedKey(loadKey);
        setLoading(false);
      });
    return () => { alive = false; };
  }, [open, tab, queryStr, loadKey]);

  const handleExport = async () => {
    if (exportBusy) return;
    setExportBusy(true);
    setExportError(null);
    try {
      const path = tab === 'monthly'
        ? `/reports/monthly-manager/export.xlsx${queryStr}`
        : tab === 'vacancy'
          ? `/reports/vacancy-tracker/export.xlsx${queryStr}`
          : `/reports/candidate-activity/export.xlsx${queryStr}`;
      const fallbackName = tab === 'monthly'
        ? 'monthly-manager-report.xlsx'
        : tab === 'vacancy'
          ? 'vacancy-tracker.xlsx'
          : 'candidate-activity.xlsx';
      const { blob, filename } = await downloadFileApi(path, fallbackName);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || fallbackName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : 'Could not export Excel workbook.');
    } finally {
      setExportBusy(false);
    }
  };

  return (
    <section className="rf2-panel rf2-ops-panel" aria-labelledby="ops-reports-heading">
      <header className="rf2-ops-panel__head">
        <div className="rf2-ops-panel__identity">
          <span className="rf2-ops-panel__icon" aria-hidden="true">
            <FileSpreadsheet />
          </span>
          <div className="rf2-ops-panel__copy">
            <h2 id="ops-reports-heading">Operational Reports</h2>
            <p>
              Review vacancy coverage, candidate activity, and expected joining dates.
            </p>
          </div>
        </div>
        <div className="rf2-ops-panel__actions">
          {open ? (
            <>
              {!summaryOnly ? <div className="rf2-tabs" role="tablist" aria-label="Operational report views">
                <button
                  type="button"
                  role="tab"
                  className="rf2-tab"
                  aria-selected={tab === 'monthly'}
                  onClick={() => selectTab('monthly', true)}
                >
                  {activeTab ? 'Summary' : 'Monthly Manager Report'}
                </button>
                <button
                  type="button"
                  role="tab"
                  className="rf2-tab"
                  aria-selected={tab === 'vacancy'}
                  onClick={() => selectTab('vacancy', true)}
                >
                  Vacancy Tracker
                </button>
                <button
                  type="button"
                  role="tab"
                  className="rf2-tab"
                  aria-selected={tab === 'activity'}
                  onClick={() => selectTab('activity', true)}
                >
                  Candidate Activity
                </button>
              </div> : null}
              <ButtonV2 kind="secondary" size="sm" icon={<Download />} loading={exportBusy} disabled={isLoading || Boolean(error)} onClick={() => void handleExport()}>
                Export Excel (.xlsx)
              </ButtonV2>
              {!defaultOpen ? (
                <ButtonV2 kind="tertiary" size="sm" onClick={() => { setOpen(false); onReportStateChange?.(false, tab); }}>Hide</ButtonV2>
              ) : null}
            </>
          ) : (
            <>
              <ButtonV2 kind="primary" size="sm" onClick={() => selectTab('monthly', true)}>
                Open Monthly Manager Report
              </ButtonV2>
              <ButtonV2 kind="secondary" size="sm" onClick={() => selectTab('vacancy', true)}>
                Open Vacancy Tracker
              </ButtonV2>
              <ButtonV2 kind="secondary" size="sm" onClick={() => selectTab('activity', true)}>
                Open Candidate Activity
              </ButtonV2>
            </>
          )}
        </div>
      </header>

      {!open ? null : (
        <div className="rf2-ops-body">
          {exportError ? <p className="rf2-form-error" role="alert">{exportError}</p> : null}

          {isLoading ? <SkeletonV2 lines={5} label="Loading operational report…" /> : null}

      {!isLoading && error ? (
        <div role="alert">
          <EmptyStateV2
            headingLevel={3}
            title="Could not load report"
            body={error}
            action={<ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Retry</ButtonV2>}
          />
        </div>
      ) : null}

      {!isLoading && !error && tab === 'monthly' && monthlyData ? (
        <div data-testid="monthly-manager-report" className="rf2-ops-body">
          <p className="rf2-ops-period">
            {monthlyData.range.month || (filters.from && filters.to
              ? `${filters.from} to ${filters.to}`
              : `${PERIOD_DATE.format(new Date(monthlyData.range.from))} to ${PERIOD_DATE.format(new Date(new Date(monthlyData.range.to).getTime() - 1))}`)}
            {filters.country ? ` · ${filters.country === 'ARE' ? 'UAE' : filters.country}` : ''}
          </p>
          <nav className="rf2-ops-jump" aria-label="Monthly report sections">
            {MONTHLY_SECTIONS.map(([id, label]) => <a key={id} href={`#${id}`}>{label}</a>)}
          </nav>
          <details className="rf2-ops-note">
            <summary>How these numbers are counted</summary>
            <div className="rf2-ops-note__copy">
              <p>{monthlyData.definitions.hiredVsAccepted}</p>
              <p>{monthlyData.definitions.sourcedInvited}</p>
              <p>{monthlyData.definitions.cohortVsActivity}</p>
            </div>
          </details>

          <section className="rf2-ops-section" aria-labelledby="mm-vt-heading">
            <div className="rf2-ops-section__head">
              <h3 id="mm-vt-heading" className="rf2-ops-section__title">
                <BriefcaseBusiness aria-hidden="true" />
                <span>Vacancy Tracker</span>
              </h3>
            </div>
            <ul className="rf2-ops-kpis" data-cols="3">
              <OpsKpiCard icon={<BriefcaseBusiness />} tone="info" value={monthlyData.vacancyTracker.summary.plannedSeats} label="Planned seats" testId="mm-vt-planned" />
              <OpsKpiCard icon={<UserCheck />} tone="success" value={monthlyData.vacancyTracker.summary.filledSeats} label="Filled seats" testId="mm-vt-filled" />
              <OpsKpiCard icon={<Armchair />} tone="warning" value={monthlyData.vacancyTracker.summary.remainingSeats} label="Remaining seats" testId="mm-vt-remaining" />
              {monthlyData.vacancyTracker.summary.stillNeededSeats !== undefined ? (
                <OpsKpiCard icon={<Target />} tone="info" value={monthlyData.vacancyTracker.summary.stillNeededSeats} label="Still needed" />
              ) : null}
              <OpsKpiCard icon={<PauseCircle />} tone="warning" value={monthlyData.vacancyTracker.summary.onHoldSeats} label="On-hold seats" testId="mm-vt-onhold" />
              <OpsKpiCard icon={<FileCheck2 />} tone="info" value={monthlyData.vacancyTracker.summary.offersInProgress} label="Offers in progress" testId="mm-vt-offers" />
            </ul>
            {monthlyData.vacancyTracker.byBranch.length > 0 ? (
              <div className="rf2-ops-table-wrap">
                <table className="rf2-jtable" aria-label="Vacancy Tracker by branch">
                  <thead>
                    <tr>
                      <th scope="col">Branch</th>
                      <th scope="col">Open Requests</th>
                      <th scope="col">Planned Seats</th>
                      <th scope="col">Filled Seats</th>
                      <th scope="col">Remaining Seats</th>
                      <th scope="col">On-Hold Seats</th>
                      <th scope="col">Offers in Progress</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyData.vacancyTracker.byBranch.map((b) => (
                      <tr key={b.branchId}>
                        <td>{b.branchName}</td>
                        <td className="rf2-num">{b.openRequestsCount}</td>
                        <td className="rf2-num">{b.plannedSeats}</td>
                        <td className="rf2-num">{b.filledSeats}</td>
                        <td className="rf2-num">{b.remainingSeats}</td>
                        <td className="rf2-num">{b.onHoldSeats}</td>
                        <td className="rf2-num">{b.offersInProgress}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {monthlyData.vacancyTracker.rows.length > 0 ? (
              <div className="rf2-ops-table-wrap">
                <table className="rf2-jtable" aria-label="Vacancy Tracker by job">
                  <thead>
                    <tr>
                      <th scope="col">Request / Job</th>
                      <th scope="col">Branch & Dept</th>
                      <th scope="col">Owner</th>
                      <th scope="col">Status</th>
                      <th scope="col">Planned / Filled / Rem</th>
                      <th scope="col">On Hold</th>
                      <th scope="col">Offers in Progress</th>
                      <th scope="col">Blocker</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyData.vacancyTracker.rows.map((r) => (
                      <tr key={r.requestId}>
                        <td>
                          {r.vacancyId ? <Link to={`/vacancies/${encodeURIComponent(r.vacancyId)}`}>{r.positionTitle}</Link> : r.positionTitle}
                          <p className="rf2-jtable__sub">{r.requestCode}{r.vacancyCode ? ` · ${r.vacancyCode}` : ''}</p>
                        </td>
                        <td>{r.branchName}{r.departmentName ? ` · ${r.departmentName}` : ''}</td>
                        <td>{r.ownerName}</td>
                        <td><StatusChip tone={r.status === 'On Hold' ? 'warning' : r.status === 'Filled' ? 'success' : 'neutral'} label={r.status} /></td>
                        <td className="rf2-num">{r.plannedSeats} / {r.filledSeats} / {r.remainingSeats}</td>
                        <td className="rf2-num">{r.onHoldSeats}</td>
                        <td className="rf2-num">{r.offersInProgress}</td>
                        <td>{r.blockerReason ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <EmptyStateV2 headingLevel={3} title="No vacancies in this scope" body="Adjust the period, branch, department, or recruiter filter." />}
          </section>

          <section className="rf2-ops-section" aria-labelledby="mm-ca-heading">
            <div className="rf2-ops-section__head">
              <h3 id="mm-ca-heading" className="rf2-ops-section__title">
                <Activity aria-hidden="true" />
                <span>Candidate Activity (Period Events)</span>
              </h3>
            </div>
            <ul className="rf2-ops-kpis" data-cols="4">
              <OpsKpiCard icon={<FileText />} tone="info" value={monthlyData.candidateActivity.totals.cvsReviewed} label="CVs reviewed" testId="mm-ca-cvs" />
              <OpsKpiCard icon={<PhoneCall />} tone="info" value={monthlyData.candidateActivity.totals.screeningTotal} label={`Screenings (P:${monthlyData.candidateActivity.totals.screeningPassed} H:${monthlyData.candidateActivity.totals.screeningOnHold} F:${monthlyData.candidateActivity.totals.screeningFailed})`} testId="mm-ca-screen" />
              <OpsKpiCard icon={<Users />} tone="info" value={monthlyData.candidateActivity.totals.hrPanelTechnicalInterviews} label="HR/Panel/Tech interviews" testId="mm-ca-iv" />
              <OpsKpiCard icon={<ClipboardCheck />} tone="neutral" value={monthlyData.candidateActivity.totals.preHireAssessments} label="Pre-Hire assessments" testId="mm-ca-prehire" />
              <OpsKpiCard icon={<Send />} tone="warning" value={monthlyData.candidateActivity.totals.offersActuallySent} label={`Offers sent (${monthlyData.candidateActivity.totals.offerDrafts} drafts)`} testId="mm-ca-sent" />
              <OpsKpiCard icon={<XCircle />} tone="danger" value={monthlyData.candidateActivity.totals.offersDeclined} label="Offers declined" testId="mm-ca-declined" />
              <OpsKpiCard icon={<CheckCircle2 />} tone="success" value={monthlyData.candidateActivity.totals.offersAccepted} label="Offers accepted" testId="mm-ca-accepted" />
              <OpsKpiCard icon={<UserCheck />} tone="success" value={monthlyData.candidateActivity.totals.actualJoins} label="Actual joins" testId="mm-ca-joined" />
            </ul>
            {monthlyData.candidateActivity.byRecruiter.length > 0 ? (
              <div className="rf2-ops-table-wrap">
                <table className="rf2-jtable" aria-label="Candidate Activity by recruiter">
                  <thead>
                    <tr>
                      <th scope="col">Recruiter</th>
                      <th scope="col">Sourced/Invited</th>
                      <th scope="col">CVs</th>
                      <th scope="col">Screenings</th>
                      <th scope="col">Interviews</th>
                      <th scope="col">Pre-Hire</th>
                      <th scope="col">Drafts / Sent</th>
                      <th scope="col">Accepted / Declined</th>
                      <th scope="col">Actual Joins</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyData.candidateActivity.byRecruiter.map((rec) => (
                      <tr key={rec.recruiterId}>
                        <td>{rec.recruiterName}</td>
                        <td className="rf2-num">{rec.sourcedInvited}</td>
                        <td className="rf2-num">{rec.cvsReviewed}</td>
                        <td className="rf2-num">{rec.screeningTotal}</td>
                        <td className="rf2-num">{rec.interviews}</td>
                        <td className="rf2-num">{rec.preHireAssessments}</td>
                        <td className="rf2-num">{rec.offerDrafts} / {rec.offersSent}</td>
                        <td className="rf2-num">{rec.offersAccepted} / {rec.offersDeclined}</td>
                        <td className="rf2-num">{rec.actualJoins}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <EmptyStateV2 headingLevel={3} title="No candidate activity in this period" body="No qualifying screening, interview, offer, or join events were recorded." />}
          </section>

          <section className="rf2-ops-section" aria-labelledby="mm-funnel-heading">
            <div className="rf2-ops-section__head">
              <h3 id="mm-funnel-heading" className="rf2-ops-section__title">
                <Filter aria-hidden="true" />
                <span>Cohort Funnel</span>
              </h3>
              <p className="rf2-ops-section__sub">
                Sourced / Invited (explicit outreach events): {monthlyData.cohortFunnel.sourcedInvited.available ? monthlyData.cohortFunnel.sourcedInvited.count : 'Not recorded (0 outreach events)'}
              </p>
            </div>
            <div className="rf2-ops-table-wrap">
              <table className="rf2-jtable" aria-label="Cohort Funnel stages">
                <thead>
                  <tr>
                    <th scope="col">Stage</th>
                    <th scope="col">Cohort Count</th>
                    <th scope="col">Vs Previous Stage</th>
                    <th scope="col">Vs Applied Cohort</th>
                  </tr>
                </thead>
                <tbody>
                  {monthlyData.cohortFunnel.stages.map((s) => (
                    <tr key={s.key}>
                      <td>{s.label}</td>
                      <td className="rf2-num">{s.count}</td>
                      <td className="rf2-num">{s.conversionFromPreviousPct === null ? '—' : `${s.conversionFromPreviousPct}%`}</td>
                      <td className="rf2-num">{s.cohortConversionPct === null ? '—' : `${s.cohortConversionPct}%`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {monthlyData.talentAcquisition ? <TalentAcquisitionBreakdowns metrics={monthlyData.talentAcquisition} /> : null}

          <section className="rf2-ops-section" aria-labelledby="mm-jf-heading">
            <div className="rf2-ops-section__head">
              <h3 id="mm-jf-heading" className="rf2-ops-section__title">
                <CalendarClock aria-hidden="true" />
                <span>Joining Forecast vs Actual Joins</span>
              </h3>
              <p className="rf2-ops-section__sub">
                This month forecast: {monthlyData.joiningForecast.summary.thisMonthCount} · Next month forecast: {monthlyData.joiningForecast.summary.nextMonthCount} · Actual joins in period (separate): {monthlyData.joiningForecast.summary.actualJoinsInPeriod}
              </p>
            </div>
            {monthlyData.joiningForecast.byBranch.length > 0 ? (
              <div className="rf2-ops-table-wrap">
                <table className="rf2-jtable" aria-label="Joining forecast by branch">
                  <thead>
                    <tr>
                      <th scope="col">Branch</th>
                      <th scope="col">Timezone</th>
                      <th scope="col">This Month</th>
                      <th scope="col">Next Month</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyData.joiningForecast.byBranch.map((b) => (
                      <tr key={b.branchId}>
                        <td>{b.branchName}</td>
                        <td>{b.timezone}</td>
                        <td className="rf2-num">{b.thisMonthCount}</td>
                        <td className="rf2-num">{b.nextMonthCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {monthlyData.joiningForecast.rows.length > 0 ? (
              <div className="rf2-ops-table-wrap">
                <table className="rf2-jtable" aria-label="Joining forecast candidates">
                  <thead>
                    <tr>
                      <th scope="col">Candidate</th>
                      <th scope="col">Branch</th>
                      <th scope="col">Position</th>
                      <th scope="col">Recruiter</th>
                      <th scope="col">Status</th>
                      <th scope="col">Expected Joining</th>
                      <th scope="col">Horizon</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyData.joiningForecast.rows.map((r) => (
                      <tr key={r.applicationId}>
                        <td><Link to={`/applications/${encodeURIComponent(r.applicationId)}`}>{r.candidateName}</Link></td>
                        <td>{r.branchName}</td>
                        <td>{r.positionTitle}</td>
                        <td>{r.recruiterName}</td>
                        <td><StatusChip tone="info" label={r.offerOrHiringStatus} /></td>
                        <td className="rf2-num">{r.expectedJoiningDate}</td>
                        <td>{r.bucket === 'thisMonth' ? 'This month' : 'Next month'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <EmptyStateV2 headingLevel={3} title="No upcoming joins forecast" body="Accepted offers and active pre-hire cases with expected joining dates appear here." />}
          </section>

          <section className="rf2-ops-section" aria-labelledby="mm-fu-heading">
            <div className="rf2-ops-section__head">
              <h3 id="mm-fu-heading" className="rf2-ops-section__title">
                <ShieldAlert aria-hidden="true" />
                <span>Follow-Up & Vacancy Blockers</span>
              </h3>
            </div>
            {monthlyData.followUp.rows.length > 0 ? (
              <div className="rf2-ops-table-wrap">
                <table className="rf2-jtable" aria-label="Open follow-up items">
                  <thead>
                    <tr>
                      <th scope="col">Type</th>
                      <th scope="col">Item</th>
                      <th scope="col">Branch</th>
                      <th scope="col">Reason for Delay / Blocker</th>
                      <th scope="col">Owner</th>
                      <th scope="col">Next Action</th>
                      <th scope="col">Target Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyData.followUp.rows.map((f, idx) => (
                      <tr key={`${f.referenceCode}-${idx}`}>
                        <td>{f.kind}</td>
                        <td>{f.title} <span className="rf2-jtable__sub">{f.referenceCode}</span></td>
                        <td>{f.branchName || '—'}</td>
                        <td>{f.delayReason}</td>
                        <td>{f.ownerName}</td>
                        <td>{f.nextAction}</td>
                        <td className="rf2-num">{f.targetDate ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <EmptyStateV2 headingLevel={3} title="No open blockers or follow-ups" body="Recorded vacancy blockers and active pre-hire follow-ups appear here." />}
          </section>
        </div>
      ) : null}

      {!isLoading && !error && tab === 'vacancy' && vacancyData ? (
        <section className="rf2-ops-section" aria-label="Vacancy Tracker">
          <ul className="rf2-ops-kpis" data-cols="4" aria-label="Vacancy Tracker summary">
            <OpsKpiCard icon={<BarChart3 />} tone="info" value={vacancyData.summary.openRequestsCount} label="Open requests" testId="vt-open-requests" />
            <OpsKpiCard icon={<BriefcaseBusiness />} tone="info" value={vacancyData.summary.totalRequestedSeats} label="Requested seats" testId="vt-requested-seats" />
            <OpsKpiCard icon={<UserCheck />} tone="success" value={vacancyData.summary.totalFilledSeats} label="Filled seats" testId="vt-filled-seats" />
            <OpsKpiCard icon={<Armchair />} tone="warning" value={vacancyData.summary.totalRemainingSeats} label="Remaining seats" testId="vt-remaining-seats" />
          </ul>

          {vacancyData.rows.length === 0 ? (
            <EmptyStateV2 headingLevel={3} title="No vacancy requests in this period" body="Adjust the date range or branch filter to view matching requisitions." />
          ) : (
            <div className="rf2-ops-table-wrap">
              <table className="rf2-jtable" aria-label="Vacancy Tracker table">
                <thead>
                  <tr>
                    <th scope="col">Request</th>
                    <th scope="col">Position</th>
                    <th scope="col">Branch & Dept</th>
                    <th scope="col">Opening Type</th>
                    <th scope="col">Owner</th>
                    <th scope="col">Status</th>
                    <th scope="col">Seats (Filled / Req)</th>
                    <th scope="col">Remaining</th>
                    <th scope="col">Vacant Days</th>
                  </tr>
                </thead>
                <tbody>
                  {vacancyData.rows.map((row) => (
                    <tr key={row.requestId}>
                      <td>{row.requestCode}{row.vacancyCode ? ` · ${row.vacancyCode}` : ''}</td>
                      <td>{row.positionTitle}</td>
                      <td>{[row.branchName, row.departmentName].filter(Boolean).join(' · ') || '—'}</td>
                      <td>{openingTypeLabel(row.openingType)}</td>
                      <td>{row.ownerName}</td>
                      <td><StatusChip tone={row.isOpen ? 'info' : 'neutral'} label={row.status} /></td>
                      <td className="rf2-num">{row.filledSeats} / {row.requestedSeats}</td>
                      <td className="rf2-num">{row.remainingSeats}</td>
                      <td className="rf2-num">{row.vacantDays == null ? 'Not activated' : `${row.vacantDays} d`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {!isLoading && !error && tab === 'activity' && activityData ? (
        <section className="rf2-ops-section" aria-label="Candidate Activity">
          <ul className="rf2-ops-kpis" data-cols="4" aria-label="Candidate Activity summary">
            <OpsKpiCard icon={<FileText />} tone="info" value={activityData.totals.applied} label="Applied" testId="ca-applied" />
            <OpsKpiCard icon={<PhoneCall />} tone="info" value={activityData.totals.screening} label="Screening" testId="ca-screening" />
            <OpsKpiCard icon={<Users />} tone="info" value={activityData.totals.technicalInterview} label="Technical Interview" testId="ca-tech" />
            <OpsKpiCard icon={<ClipboardCheck />} tone="neutral" value={activityData.totals.assessmentInterview} label="Pre-Hire Assessment" testId="ca-assess" />
            <OpsKpiCard icon={<Send />} tone="warning" value={activityData.totals.offerSent} label="Offer Sent" testId="ca-offer" />
            <OpsKpiCard icon={<XCircle />} tone="danger" value={activityData.totals.offerDeclined} label="Offer Declined" testId="ca-declined" />
            <OpsKpiCard icon={<UserCheck />} tone="success" value={activityData.totals.joined} label="Joined" testId="ca-joined" />
          </ul>

          {activityData.declineReasons.length > 0 ? (
            <div className="rf2-ops-chips" aria-label="Offer decline reasons">
              {activityData.declineReasons.map((item) => (
                <StatusChip key={item.reason} tone="warning" label={`${item.reason}: ${item.count}`} />
              ))}
            </div>
          ) : null}

          {activityData.rows.length === 0 ? (
            <EmptyStateV2 headingLevel={3} title="No candidate activity in this period" body="No applications reached a tracked stage during the selected date range and filters." />
          ) : (
            <div className="rf2-ops-table-wrap">
              <table className="rf2-jtable" aria-label="Candidate Activity drill-down">
                <thead>
                  <tr>
                    <th scope="col">Candidate</th>
                    <th scope="col">Position & Branch</th>
                    <th scope="col">Source</th>
                    <th scope="col">Owner</th>
                    <th scope="col">Current Stage</th>
                    <th scope="col">Milestones in Period</th>
                    <th scope="col">Decline Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {activityData.rows.map((row) => {
                    const reached = [
                      row.applied ? 'Applied' : null,
                      row.reachedScreening ? 'Screening' : null,
                      row.reachedHrInterview ? 'HR Interview' : null,
                      row.reachedTechnicalInterview ? 'Technical' : null,
                      row.reachedAssessmentInterview ? 'Assessment' : null,
                      row.offerSent ? 'Offer Sent' : null,
                      row.offerDeclined ? 'Offer Declined' : null,
                      row.joined ? 'Joined' : null,
                    ].filter(Boolean);
                    return (
                      <tr key={row.applicationId}>
                        <td>
                          <Link className="rf2-kcard__name" to={`/applications/${encodeURIComponent(row.applicationId)}`}>
                            {row.candidateName}
                          </Link>
                        </td>
                        <td>{[row.positionTitle, row.branchName].filter(Boolean).join(' · ')}</td>
                        <td>{row.source}</td>
                        <td>{row.ownerName}</td>
                        <td><StatusChip tone={row.joined ? 'success' : row.offerDeclined ? 'danger' : 'info'} label={row.currentStage} /></td>
                        <td>{reached.join(' · ') || '—'}</td>
                        <td>{row.declineReason ?? '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
        </div>
      )}
    </section>
  );
}
