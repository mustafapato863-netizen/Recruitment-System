import * as XLSX from 'xlsx';
import type { EntityReport, ReportOverview } from '@recruitflow/contracts';
import type { MonthlyManagerReportQueryDto } from './reports.dto';
import type { MonthlyManagerReportResult } from './reports-monthly-manager.helper';

export function buildOverviewExcelBuffer(overview: ReportOverview, byEntity: EntityReport[]): Buffer {
  const workbook = XLSX.utils.book_new();
  const currentTotals = overview.trend.reduce(
    (totals, point) => ({
      applications: totals.applications + point.applications,
      interviews: totals.interviews + point.interviews,
      offers: totals.offers + point.offers,
      joined: totals.joined + point.joined,
    }),
    { applications: 0, interviews: 0, offers: 0, joined: 0 },
  );
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['RecruitFlow Recruitment Performance Report'],
    ['From', overview.range.from],
    ['To', overview.range.to],
    [],
    ['Metric', 'Current', ''],
    ['Applications', currentTotals.applications, ''],
    ['Interviews', currentTotals.interviews, ''],
    ['Offers', currentTotals.offers, ''],
    ['Joined', currentTotals.joined, ''],
    ['Time to fill (days)', overview.kpis.timeToFill.value, ''],
    ['Time to offer (days)', overview.kpis.timeToOffer.value, ''],
    ['Offer acceptance rate (%)', overview.kpis.offerAcceptanceRate.value, ''],
    ['Interview no-show rate (%)', overview.kpis.interviewNoShowRate.value, ''],
    ['Top source', overview.kpis.topSource.name, ''],
  ]), 'Summary');

  if (overview.recruitmentKpis && overview.recruitmentKpis.length > 0) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ['Saudi German Health - Recruitment KPIs Scorecard'],
      ['Reporting Range', `${overview.range.from} to ${overview.range.to}`],
      ['Generated At', new Date().toISOString()],
      [],
      ['Position', 'KPI Name', 'Definition', 'Current Value', 'Target', 'Status', 'Notes'],
      ...overview.recruitmentKpis.map((k) => [
        k.position,
        k.name,
        k.definition,
        k.formattedValue,
        k.formattedTarget,
        k.status,
        k.notes || '',
      ]),
    ]), 'Recruitment KPIs');
  }

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(overview.trend), 'Trend');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Entity (Branch)', 'Applications', 'Hires', 'Time to fill (days)', 'Open vacancies', 'Approved headcount', 'Joined headcount', 'Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire', 'Joined'],
    ...byEntity.map((row) => [
      row.entityName,
      row.applications,
      row.hires,
      row.timeToFillDays ?? '',
      row.openVacancies,
      row.approvedHeadcount,
      row.joinedHeadcount,
      ...row.funnel.map((stage) => stage.count),
    ]),
  ]), 'By entity');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(overview.funnel.map((stage) => ({
    stage: stage.name,
    count: stage.count,
    percentOfApplications: stage.percent,
    conversionFromPrevious: stage.conversionRate ?? 'Not comparable',
  }))), 'Funnel');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(overview.hiringByPosition), 'Hiring by Position');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(overview.recruiterWorkload.map((recruiter) => ({
    recruiter: recruiter.name,
    openPositions: recruiter.vacancies,
    applicationsOwned: recruiter.applications,
    overdueTasks: recruiter.overdueTasks,
  }))), 'Recruiter Workload');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export interface VacancyTrackerPayload {
  range: { from: string; to: string };
  summary: {
    totalRequestsCount: number;
    openRequestsCount: number;
    totalRequestedSeats: number;
    totalFilledSeats: number;
    totalRemainingSeats: number;
  };
  rows: Array<{
    requestCode: string;
    vacancyCode: string | null;
    positionTitle: string;
    branchName: string;
    departmentName: string;
    openingType: string;
    ownerName: string;
    status: string;
    approvedAt: string | null;
    activatedAt: string | null;
    requestedSeats: number;
    filledSeats: number;
    remainingSeats: number;
    vacantDays: number | null;
  }>;
}

export function buildVacancyTrackerExcelBuffer(tracker: VacancyTrackerPayload): Buffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Vacancy Tracker Summary'],
    ['From', tracker.range.from],
    ['To', tracker.range.to],
    [],
    ['Total requests', tracker.summary.totalRequestsCount],
    ['Open requests', tracker.summary.openRequestsCount],
    ['Requested seats', tracker.summary.totalRequestedSeats],
    ['Filled seats', tracker.summary.totalFilledSeats],
    ['Remaining seats', tracker.summary.totalRemainingSeats],
  ]), 'Summary');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    [
      'Request Code',
      'Vacancy Code',
      'Position',
      'Branch',
      'Department',
      'Opening Type',
      'Owner',
      'Status',
      'Approved Date',
      'Activated Date',
      'Requested Seats',
      'Filled Seats',
      'Remaining Seats',
      'Vacant Days',
    ],
    ...tracker.rows.map((r) => [
      r.requestCode,
      r.vacancyCode ?? '',
      r.positionTitle,
      r.branchName,
      r.departmentName,
      r.openingType,
      r.ownerName,
      r.status,
      r.approvedAt ? r.approvedAt.slice(0, 10) : '',
      r.activatedAt ? r.activatedAt.slice(0, 10) : '',
      r.requestedSeats,
      r.filledSeats,
      r.remainingSeats,
      r.vacantDays ?? '',
    ]),
  ]), 'Vacancy Tracker');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export interface CandidateActivityPayload {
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
  rows: Array<{
    applicationCode: string;
    candidateName: string;
    positionTitle: string;
    branchName: string;
    departmentName: string;
    source: string;
    ownerName: string;
    currentStage: string;
    applied: boolean;
    reachedScreening: boolean;
    reachedHrInterview: boolean;
    reachedTechnicalInterview: boolean;
    reachedAssessmentInterview: boolean;
    offerSent: boolean;
    offerDeclined: boolean;
    declineReason: string | null;
    joined: boolean;
  }>;
}

export function buildCandidateActivityExcelBuffer(activity: CandidateActivityPayload): Buffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Candidate Activity Summary'],
    ['From', activity.range.from],
    ['To', activity.range.to],
    [],
    ['Metric', 'Unique Applications'],
    ['Active Applications in Period', activity.totals.applications],
    ['Applied', activity.totals.applied],
    ['Screening', activity.totals.screening],
    ['HR / Behavioral Interview', activity.totals.hrInterview],
    ['Technical / Managerial Interview', activity.totals.technicalInterview],
    ['Pre-Hire Assessment Interview', activity.totals.assessmentInterview],
    ['Offer Sent', activity.totals.offerSent],
    ['Offer Declined', activity.totals.offerDeclined],
    ['Joined', activity.totals.joined],
  ]), 'Summary');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Source', 'Applied', 'Screening', 'Interviews', 'Offer Sent', 'Joined'],
    ...activity.bySource.map((s) => [s.source, s.applied, s.screening, s.interviews, s.offerSent, s.joined]),
  ]), 'By Source');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    [
      'Application Code',
      'Candidate',
      'Position',
      'Branch',
      'Department',
      'Source',
      'Owner',
      'Current Stage',
      'Applied',
      'Screening',
      'HR Interview',
      'Technical Interview',
      'Assessment Interview',
      'Offer Sent',
      'Offer Declined',
      'Decline Reason',
      'Joined',
    ],
    ...activity.rows.map((r) => [
      r.applicationCode,
      r.candidateName,
      r.positionTitle,
      r.branchName,
      r.departmentName,
      r.source,
      r.ownerName,
      r.currentStage,
      r.applied ? 'Yes' : 'No',
      r.reachedScreening ? 'Yes' : 'No',
      r.reachedHrInterview ? 'Yes' : 'No',
      r.reachedTechnicalInterview ? 'Yes' : 'No',
      r.reachedAssessmentInterview ? 'Yes' : 'No',
      r.offerSent ? 'Yes' : 'No',
      r.offerDeclined ? 'Yes' : 'No',
      r.declineReason ?? '',
      r.joined ? 'Yes' : 'No',
    ]),
  ]), 'Candidate Activity');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export function buildMonthlyManagerExcelBuffer(
  report: MonthlyManagerReportResult,
  query: MonthlyManagerReportQueryDto,
): Buffer {
  const workbook = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Monthly Manager Report — Summary & Definitions'],
    ['From', report.range.from],
    ['To', report.range.to],
    ['Default Timezone', report.range.organizationTimezone],
    ['Country', query.country === 'ARE' ? 'UAE' : (query.country ?? 'All visible countries')],
    ['Hired Definition Note', report.definitions.hiredVsAccepted],
    ['Outreach Definition Note', report.definitions.sourcedInvited],
    ['Cohort vs Activity Note', report.definitions.cohortVsActivity],
    [],
    ['Vacancy Tracker Totals', 'Count'],
    ['Open Requests', report.vacancyTracker.summary.openRequestsCount],
    ['Planned Seats', report.vacancyTracker.summary.plannedSeats],
    ['Filled Seats', report.vacancyTracker.summary.filledSeats],
    ['Remaining Seats', report.vacancyTracker.summary.remainingSeats],
    ['On-Hold Seats', report.vacancyTracker.summary.onHoldSeats],
    ['Still Needed Seats', report.vacancyTracker.summary.stillNeededSeats],
    ['Offers in Progress', report.vacancyTracker.summary.offersInProgress],
    [],
    ['Candidate Activity (Period Events)', 'Count'],
    ['Sourced / Invited (Outreach Only)', report.candidateActivity.totals.sourcedInvited],
    ['CVs Reviewed', report.candidateActivity.totals.cvsReviewed],
    ['Screening Outcomes Recorded', report.candidateActivity.totals.screeningTotal],
    ['Screening Passed', report.candidateActivity.totals.screeningPassed],
    ['Screening On Hold', report.candidateActivity.totals.screeningOnHold],
    ['Screening Failed', report.candidateActivity.totals.screeningFailed],
    ['HR / Panel / Technical Interviews', report.candidateActivity.totals.hrPanelTechnicalInterviews],
    ['Pre-Hire Assessments', report.candidateActivity.totals.preHireAssessments],
    ['Offer Drafts (Separate)', report.candidateActivity.totals.offerDrafts],
    ['Offers Actually Sent', report.candidateActivity.totals.offersActuallySent],
    ['Offers Accepted (Separate from Joins)', report.candidateActivity.totals.offersAccepted],
    ['Offers Declined', report.candidateActivity.totals.offersDeclined],
    ['Actual Joins', report.candidateActivity.totals.actualJoins],
    [],
    ['Joining Forecast vs Actual Joins', 'Count'],
    ['Forecast — This Month', report.joiningForecast.summary.thisMonthCount],
    ['Forecast — Next Month', report.joiningForecast.summary.nextMonthCount],
    ['Actual Joins in Period', report.joiningForecast.summary.actualJoinsInPeriod],
    ['Follow-Up Items', report.followUp.totalOpenItems],
  ]), 'Summary');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Request Code', 'Vacancy Code', 'Position', 'Branch', 'Department', 'Opening Type', 'Owner', 'Status', 'Planned Seats', 'Filled Seats', 'Remaining Seats', 'On-Hold Seats', 'Offers In Progress', 'Vacant Days', 'Vacancy Blocker', 'Blocker Owner', 'Next Action', 'Target Date'],
    ...report.vacancyTracker.rows.map((r) => [
      r.requestCode,
      r.vacancyCode ?? '',
      r.positionTitle,
      r.branchName,
      r.departmentName,
      r.openingType,
      r.ownerName,
      r.status,
      r.plannedSeats,
      r.filledSeats,
      r.remainingSeats,
      r.onHoldSeats,
      r.offersInProgress,
      r.vacantDays ?? '',
      r.blockerReason ?? '',
      r.blockerOwnerName ?? '',
      r.blockerNextAction ?? '',
      r.blockerTargetDate ?? '',
    ]),
    [
      'TOTAL',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      report.vacancyTracker.summary.plannedSeats,
      report.vacancyTracker.summary.filledSeats,
      report.vacancyTracker.summary.remainingSeats,
      report.vacancyTracker.summary.onHoldSeats,
      report.vacancyTracker.summary.offersInProgress,
      '',
      '',
      '',
      '',
      '',
    ],
  ]), 'Vacancy Tracker');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Branch', 'Open Requests', 'Planned Seats', 'Filled Seats', 'Remaining Seats', 'On-Hold Seats', 'Offers In Progress'],
    ...report.vacancyTracker.byBranch.map((b) => [
      b.branchName,
      b.openRequestsCount,
      b.plannedSeats,
      b.filledSeats,
      b.remainingSeats,
      b.onHoldSeats,
      b.offersInProgress,
    ]),
  ]), 'Vacancy By Branch');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Recruiter', 'Sourced/Invited', 'CVs Reviewed', 'Screenings', 'Passed', 'On Hold', 'Failed', 'Interviews', 'Pre-Hire Assessments', 'Draft Offers', 'Offers Sent', 'Offers Accepted', 'Offers Declined', 'Actual Joins'],
    ...report.candidateActivity.byRecruiter.map((rec) => [
      rec.recruiterName,
      rec.sourcedInvited,
      rec.cvsReviewed,
      rec.screeningTotal,
      rec.screeningPassed,
      rec.screeningOnHold,
      rec.screeningFailed,
      rec.interviews,
      rec.preHireAssessments,
      rec.offerDrafts,
      rec.offersSent,
      rec.offersAccepted,
      rec.offersDeclined,
      rec.actualJoins,
    ]),
  ]), 'By Recruiter');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Application Code', 'Candidate', 'Position', 'Branch', 'Department', 'Source', 'Owner', 'Current Stage', 'CVs Reviewed', 'Screening Outcome', 'HR/Panel/Technical Interview', 'Pre-Hire Assessment', 'Offer Draft Only', 'Offer Sent', 'Offer Accepted', 'Offer Declined', 'Decline Reason', 'Actual Joined'],
    ...report.candidateActivity.rows.map((r) => [
      r.applicationCode,
      r.candidateName,
      r.positionTitle,
      r.branchName,
      r.departmentName,
      r.source,
      r.ownerName,
      r.currentStage,
      r.cvsReviewed ? 'Yes' : 'No',
      r.screeningOutcome ?? '',
      r.hrPanelTechnicalInterview ? 'Yes' : 'No',
      r.preHireAssessment ? 'Yes' : 'No',
      r.offerDraftOnly ? 'Yes' : 'No',
      r.offerActuallySent ? 'Yes' : 'No',
      r.offerAccepted ? 'Yes' : 'No',
      r.offerDeclined ? 'Yes' : 'No',
      r.declineReason ?? '',
      r.actualJoined ? 'Yes' : 'No',
    ]),
  ]), 'Candidate Activity');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Cohort Funnel Stage', 'Count', 'Conversion vs Previous Stage (%)', 'Cohort Conversion (%)'],
    ...(report.cohortFunnel.sourcedInvited.available
      ? [['Sourced / Invited (Explicit Outreach Only)', report.cohortFunnel.sourcedInvited.count, '', '']]
      : []),
    ...report.cohortFunnel.stages.map((s) => [
      s.label,
      s.count,
      s.conversionFromPreviousPct === null ? '' : `${s.conversionFromPreviousPct}%`,
      s.cohortConversionPct === null ? '' : `${s.cohortConversionPct}%`,
    ]),
  ]), 'Cohort Funnel');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Recruiter', 'Cohort basis', 'Stage', 'Count', 'Conversion from previous stage (%)'],
    ...report.talentAcquisition.recruiterFunnels.flatMap((row) =>
      row.stages.map((stage) => [row.recruiter, row.basis, stage.label, stage.count, stage.fromPreviousPct])),
  ]), 'Recruiter Funnel');

  const snapshot = report.talentAcquisition.pipeline;
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Cutoff (exclusive)', snapshot.asOf],
    ['Unresolved stage', snapshot.unknownStage],
    ['Entity', 'Recruiter (current owner)', 'Active applications'],
    ...snapshot.byEntity.map((row) => [row.entity, row.recruiter, row.active]),
  ]), 'Applications in Process');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Entity', 'Country', 'Department', 'Role', 'Actual starts'],
    ...report.talentAcquisition.joinsByPosition.map((row) => [row.entity, row.country, row.department, row.position, row.joins]),
  ]), 'Actual Starts by Role');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Recruiter (current owner)', 'Entity', 'Actual starts'],
    ...report.talentAcquisition.joinsByRecruiterAndEntity.map((row) => [row.recruiter, row.entity, row.joins]),
  ]), 'Starts by Recruiter and Entity');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Horizon', 'Branch', 'Branch Timezone', 'Application Code', 'Candidate', 'Position', 'Recruiter', 'Status', 'Expected Joining Date'],
    ...report.joiningForecast.rows.map((r) => [
      r.bucket === 'thisMonth' ? 'This Month' : 'Next Month',
      r.branchName,
      r.branchTimezone,
      r.applicationCode,
      r.candidateName,
      r.positionTitle,
      r.recruiterName,
      r.offerOrHiringStatus,
      r.expectedJoiningDate,
    ]),
  ]), 'Joining Forecast');

  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Kind', 'Reference', 'Title', 'Branch', 'Delay Reason / Blocker', 'Owner', 'Next Action', 'Target Date'],
    ...report.followUp.rows.map((f) => [
      f.kind,
      f.referenceCode,
      f.title,
      f.branchName,
      f.delayReason,
      f.ownerName,
      f.nextAction,
      f.targetDate ?? '',
    ]),
  ]), 'Follow-Up');

  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
