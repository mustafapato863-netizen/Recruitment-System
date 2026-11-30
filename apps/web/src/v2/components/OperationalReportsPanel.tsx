import { TalentAcquisitionBreakdowns } from './TalentAcquisitionBreakdowns';
import type { TalentAcquisitionMetrics } from '@recruitflow/contracts';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, RotateCw } from 'lucide-react';
import { ApiError, downloadFileApi, getApi } from '../../api/client';
import { ButtonV2, EmptyStateV2, SkeletonV2, StatusChip } from '../../components/v2';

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
  const [attempt, setAttempt] = useState(0);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const tab = activeTab ?? localTab;
  const queryStr = buildOperationalReportQuery(tab === 'monthly' ? filters : { ...filters, country: null });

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
          setMonthlyData(mr && mr.vacancyTracker && mr.candidateActivity ? mr : null);
        } else if (tab === 'vacancy') {
          const vt = res as VacancyTrackerResponse;
          setVacancyData(vt && vt.summary && Array.isArray(vt.rows) ? vt : null);
        } else {
          const ca = res as CandidateActivityResponse;
          setActivityData(ca && ca.totals && Array.isArray(ca.rows) ? ca : null);
        }
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        setError(e instanceof ApiError || e instanceof Error ? e.message : 'Could not load operational report.');
        setLoading(false);
      });
    return () => { alive = false; };
  }, [open, tab, queryStr, attempt]);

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
    <section className="rf2-panel" aria-labelledby="ops-reports-heading" style={{ marginTop: '1.5rem' }}>
      <div className="rf2-row-between" style={{ gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        <div>
          <h2 id="ops-reports-heading" className="rf2-card__title">Operational Reports</h2>
          <p className="rf2-file__muted">
            Vacancy Tracker and Candidate Activity scoped to your role and active report filters.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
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
              <ButtonV2 kind="secondary" size="sm" icon={<Download />} loading={exportBusy} onClick={() => void handleExport()}>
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
      </div>

      {!open ? null : (
        <>
          {exportError ? <p className="rf2-form-error" role="alert">{exportError}</p> : null}

          {loading ? <SkeletonV2 lines={5} label="Loading operational report…" /> : null}

      {!loading && error ? (
        <div role="alert">
          <EmptyStateV2
            headingLevel={3}
            title="Could not load report"
            body={error}
            action={<ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Retry</ButtonV2>}
          />
        </div>
      ) : null}

      {!loading && !error && tab === 'monthly' && monthlyData ? (
        <div data-testid="monthly-manager-report" style={{ display: 'grid', gap: '1.5rem' }}>
          <p className="rf2-jtable__sub">
            Period {monthlyData.range.month || [filters.from, filters.to].filter(Boolean).join(' to ')}
            {filters.country ? ` · ${filters.country === 'ARE' ? 'UAE' : filters.country}` : ''}
          </p>
          <div className="rf2-jobhead__note" role="note" style={{ display: 'grid', gap: '0.25rem' }}>
            <p><strong>Definitions:</strong> {monthlyData.definitions.hiredVsAccepted}</p>
            <p>{monthlyData.definitions.sourcedInvited}</p>
            <p>{monthlyData.definitions.cohortVsActivity}</p>
          </div>

          <section aria-labelledby="mm-vt-heading">
            <h3 id="mm-vt-heading" className="rf2-card__title" style={{ marginBottom: '0.75rem' }}>Vacancy Tracker</h3>
            <ul className="rf2-team__summary-cards" style={{ marginBottom: '1rem' }}>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-vt-planned">{monthlyData.vacancyTracker.summary.plannedSeats}</span><span className="rf2-team__sum-label">Planned seats</span></span></li>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-vt-filled">{monthlyData.vacancyTracker.summary.filledSeats}</span><span className="rf2-team__sum-label">Filled seats</span></span></li>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-vt-remaining">{monthlyData.vacancyTracker.summary.remainingSeats}</span><span className="rf2-team__sum-label">Remaining seats</span></span></li>
              {monthlyData.vacancyTracker.summary.stillNeededSeats !== undefined ? <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value">{monthlyData.vacancyTracker.summary.stillNeededSeats}</span><span className="rf2-team__sum-label">Still needed</span></span></li> : null}
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-vt-onhold">{monthlyData.vacancyTracker.summary.onHoldSeats}</span><span className="rf2-team__sum-label">On-hold seats</span></span></li>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-vt-offers">{monthlyData.vacancyTracker.summary.offersInProgress}</span><span className="rf2-team__sum-label">Offers in progress</span></span></li>
            </ul>
            {monthlyData.vacancyTracker.byBranch.length > 0 ? (
              <div className="rf2-jscroll" style={{ marginBottom: '1rem' }}>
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
              <div className="rf2-jscroll">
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

          <section aria-labelledby="mm-ca-heading">
            <h3 id="mm-ca-heading" className="rf2-card__title" style={{ marginBottom: '0.75rem' }}>Candidate Activity (Period Events)</h3>
            <ul className="rf2-team__summary-cards" style={{ marginBottom: '1rem' }}>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-ca-cvs">{monthlyData.candidateActivity.totals.cvsReviewed}</span><span className="rf2-team__sum-label">CVs reviewed</span></span></li>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-ca-screen">{monthlyData.candidateActivity.totals.screeningTotal}</span><span className="rf2-team__sum-label">Screenings (P:{monthlyData.candidateActivity.totals.screeningPassed} H:{monthlyData.candidateActivity.totals.screeningOnHold} F:{monthlyData.candidateActivity.totals.screeningFailed})</span></span></li>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-ca-iv">{monthlyData.candidateActivity.totals.hrPanelTechnicalInterviews}</span><span className="rf2-team__sum-label">HR/Panel/Tech interviews</span></span></li>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-ca-prehire">{monthlyData.candidateActivity.totals.preHireAssessments}</span><span className="rf2-team__sum-label">Pre-Hire assessments</span></span></li>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-ca-sent">{monthlyData.candidateActivity.totals.offersActuallySent}</span><span className="rf2-team__sum-label">Offers sent ({monthlyData.candidateActivity.totals.offerDrafts} drafts)</span></span></li>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-ca-declined">{monthlyData.candidateActivity.totals.offersDeclined}</span><span className="rf2-team__sum-label">Offers declined</span></span></li>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-ca-accepted">{monthlyData.candidateActivity.totals.offersAccepted}</span><span className="rf2-team__sum-label">Offers accepted</span></span></li>
              <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="mm-ca-joined">{monthlyData.candidateActivity.totals.actualJoins}</span><span className="rf2-team__sum-label">Actual joins</span></span></li>
            </ul>
            {monthlyData.candidateActivity.byRecruiter.length > 0 ? (
              <div className="rf2-jscroll">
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

          <section aria-labelledby="mm-funnel-heading">
            <h3 id="mm-funnel-heading" className="rf2-card__title" style={{ marginBottom: '0.5rem' }}>Cohort Funnel</h3>
            <p className="rf2-jtable__sub" style={{ marginBottom: '0.75rem' }}>
              Sourced / Invited (explicit outreach events): {monthlyData.cohortFunnel.sourcedInvited.available ? monthlyData.cohortFunnel.sourcedInvited.count : 'Not recorded (0 outreach events)'}
            </p>
            <div className="rf2-jscroll">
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

          <section aria-labelledby="mm-jf-heading">
            <h3 id="mm-jf-heading" className="rf2-card__title" style={{ marginBottom: '0.5rem' }}>Joining Forecast vs Actual Joins</h3>
            <p className="rf2-jtable__sub" style={{ marginBottom: '0.75rem' }}>
              This month forecast: {monthlyData.joiningForecast.summary.thisMonthCount} · Next month forecast: {monthlyData.joiningForecast.summary.nextMonthCount} · Actual joins in period (separate): {monthlyData.joiningForecast.summary.actualJoinsInPeriod}
            </p>
            {monthlyData.joiningForecast.byBranch.length > 0 ? (
              <div className="rf2-jscroll" style={{ marginBottom: '1rem' }}>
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
              <div className="rf2-jscroll">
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

          <section aria-labelledby="mm-fu-heading">
            <h3 id="mm-fu-heading" className="rf2-card__title" style={{ marginBottom: '0.5rem' }}>Follow-Up & Vacancy Blockers</h3>
            {monthlyData.followUp.rows.length > 0 ? (
              <div className="rf2-jscroll">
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

      {!loading && !error && tab === 'vacancy' && vacancyData ? (
        <>
          <ul className="rf2-team__summary-cards" aria-label="Vacancy Tracker summary" style={{ marginBottom: '1rem' }}>
            <li>
              <span className="rf2-team__sum-copy">
                <span className="rf2-team__sum-value" data-testid="vt-open-requests">{vacancyData.summary.openRequestsCount}</span>
                <span className="rf2-team__sum-label">Open requests</span>
              </span>
            </li>
            <li>
              <span className="rf2-team__sum-copy">
                <span className="rf2-team__sum-value" data-testid="vt-requested-seats">{vacancyData.summary.totalRequestedSeats}</span>
                <span className="rf2-team__sum-label">Requested seats</span>
              </span>
            </li>
            <li>
              <span className="rf2-team__sum-copy">
                <span className="rf2-team__sum-value" data-testid="vt-filled-seats">{vacancyData.summary.totalFilledSeats}</span>
                <span className="rf2-team__sum-label">Filled seats</span>
              </span>
            </li>
            <li>
              <span className="rf2-team__sum-copy">
                <span className="rf2-team__sum-value" data-testid="vt-remaining-seats">{vacancyData.summary.totalRemainingSeats}</span>
                <span className="rf2-team__sum-label">Remaining seats</span>
              </span>
            </li>
          </ul>

          {vacancyData.rows.length === 0 ? (
            <EmptyStateV2 headingLevel={3} title="No vacancy requests in this period" body="Adjust the date range or branch filter to view matching requisitions." />
          ) : (
            <div className="rf2-jscroll">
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
                      <td>{row.openingType}</td>
                      <td>{row.ownerName}</td>
                      <td><StatusChip tone={row.isOpen ? 'info' : 'neutral'} label={row.status} /></td>
                      <td>{row.filledSeats} / {row.requestedSeats}</td>
                      <td>{row.remainingSeats}</td>
                      <td>{row.vacantDays == null ? 'Not activated' : `${row.vacantDays} d`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}

      {!loading && !error && tab === 'activity' && activityData ? (
        <>
          <ul className="rf2-team__summary-cards" aria-label="Candidate Activity summary" style={{ marginBottom: '1rem' }}>
            <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="ca-applied">{activityData.totals.applied}</span><span className="rf2-team__sum-label">Applied</span></span></li>
            <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="ca-screening">{activityData.totals.screening}</span><span className="rf2-team__sum-label">Screening</span></span></li>
            <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="ca-tech">{activityData.totals.technicalInterview}</span><span className="rf2-team__sum-label">Technical Interview</span></span></li>
            <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="ca-assess">{activityData.totals.assessmentInterview}</span><span className="rf2-team__sum-label">Pre-Hire Assessment</span></span></li>
            <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="ca-offer">{activityData.totals.offerSent}</span><span className="rf2-team__sum-label">Offer Sent</span></span></li>
            <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="ca-declined">{activityData.totals.offerDeclined}</span><span className="rf2-team__sum-label">Offer Declined</span></span></li>
            <li><span className="rf2-team__sum-copy"><span className="rf2-team__sum-value" data-testid="ca-joined">{activityData.totals.joined}</span><span className="rf2-team__sum-label">Joined</span></span></li>
          </ul>

          {activityData.declineReasons.length > 0 ? (
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }} aria-label="Offer decline reasons">
              {activityData.declineReasons.map((item) => (
                <StatusChip key={item.reason} tone="warning" label={`${item.reason}: ${item.count}`} />
              ))}
            </div>
          ) : null}

          {activityData.rows.length === 0 ? (
            <EmptyStateV2 headingLevel={3} title="No candidate activity in this period" body="No applications reached a tracked stage during the selected date range and filters." />
          ) : (
            <div className="rf2-jscroll">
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
        </>
      ) : null}
        </>
      )}
    </section>
  );
}
