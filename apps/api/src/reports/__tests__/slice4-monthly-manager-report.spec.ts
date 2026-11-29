import * as XLSX from 'xlsx';
import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@recruitflow/contracts';
import { ReportsService } from '../reports.service';

const adminUser: AuthUser = {
  userId: 'adm-1',
  organizationId: 'org-1',
  email: 'admin@sgh.org',
  displayName: 'Admin',
  roleCodes: ['ADMINISTRATOR'],
  permissions: ['APPLICATION_VIEW'],
};

const recruiterUser: AuthUser = {
  userId: 'rec-1',
  organizationId: 'org-1',
  email: 'rec1@sgh.org',
  displayName: 'Mariam',
  roleCodes: ['TALENT_EXECUTIVE'],
  permissions: ['APPLICATION_VIEW'],
};

describe('Slice 4B — Consolidated Monthly Manager Report & Excel Reconciliation', () => {
  it('reconciles vacancy tracker, prior active jobs, candidate activity, explicit outreach, cohort funnel, branch-tz joining forecast, blockers, and xlsx export', async () => {
    const prisma = {
      organization: {
        findUnique: vi.fn().mockResolvedValue({ timezone: 'Africa/Cairo' }),
      },
      vacancyRequest: {
        findMany: vi.fn().mockResolvedValue([
          // Prior-opened active On Hold vacancy with job-wide blocker and 1 offer in progress
          {
            id: 'vr-prior',
            requestCode: 'VR-010',
            openingType: 'New position',
            status: 'Approved',
            requestedHeadcount: 4,
            branchId: 'br-cairo',
            departmentId: 'dep-1',
            createdAt: new Date('2026-09-05T08:00:00.000Z'),
            activatedAt: new Date('2026-09-10T08:00:00.000Z'),
            approvals: [{ decidedAt: new Date('2026-09-08T08:00:00.000Z') }],
            branch: { id: 'br-cairo', name: 'Cairo Branch', timezone: 'Africa/Cairo' },
            department: { id: 'dep-1', name: 'Critical Care' },
            position: { id: 'pos-1', title: 'ICU Specialist' },
            requester: { id: 'mgr-1', displayName: 'Dr. Hoda' },
            assignedEmployee: { id: 'rec-1', displayName: 'Mariam' },
            vacancy: {
              id: 'vac-prior',
              vacancyCode: 'VAC-010',
              status: 'On Hold',
              approvedHeadcount: 4,
              joinedHeadcount: 1,
              openedAt: new Date('2026-09-10T08:00:00.000Z'),
              updatedAt: new Date('2026-10-12T08:00:00.000Z'),
              blockerReason: 'Awaiting MOH licensing slot',
              blockerNextAction: 'Escalate to Medical Director',
              blockerTargetDate: new Date('2026-10-25T00:00:00.000Z'),
              blockerOwner: { id: 'mgr-1', displayName: 'Dr. Hoda' },
              primaryRecruiter: { id: 'rec-1', displayName: 'Mariam' },
              applications: [
                { id: 'app-in-offer', stage: 'Offer', offers: [{ status: 'Sent' }] },
              ],
            },
          },
          // In-period Open vacancy in Riyadh (UTC+3 / Asia/Riyadh)
          {
            id: 'vr-oct',
            requestCode: 'VR-011',
            openingType: 'Replacement',
            status: 'Approved',
            requestedHeadcount: 2,
            branchId: 'br-riyadh',
            departmentId: 'dep-1',
            createdAt: new Date('2026-10-02T08:00:00.000Z'),
            activatedAt: new Date('2026-10-03T08:00:00.000Z'),
            approvals: [{ decidedAt: new Date('2026-10-03T08:00:00.000Z') }],
            branch: { id: 'br-riyadh', name: 'Riyadh Branch', timezone: 'Asia/Riyadh' },
            department: { id: 'dep-1', name: 'Critical Care' },
            position: { id: 'pos-2', title: 'ER Nurse' },
            requester: { id: 'mgr-1', displayName: 'Dr. Hoda' },
            assignedEmployee: { id: 'rec-2', displayName: 'Omar' },
            vacancy: {
              id: 'vac-oct',
              vacancyCode: 'VAC-011',
              status: 'Open',
              approvedHeadcount: 2,
              joinedHeadcount: 0,
              openedAt: new Date('2026-10-03T08:00:00.000Z'),
              updatedAt: new Date('2026-10-20T08:00:00.000Z'),
              blockerReason: null,
              blockerNextAction: null,
              blockerTargetDate: null,
              blockerOwner: null,
              primaryRecruiter: { id: 'rec-2', displayName: 'Omar' },
              applications: [],
            },
          },
        ]),
      },
      application: {
        findMany: vi.fn().mockResolvedValue([
          // App 1: Applied in Oct, Screened Passed, 2 non-PreHire interviews (deduplicated -> 1), Offer Accepted + Planned Joining 2026-10-31T22:30:00Z (= 2026-11-01 in Africa/Cairo -> Next Month!)
          {
            id: 'app-1',
            applicationCode: 'APP-101',
            source: 'LinkedIn',
            stage: 'Pre-Hire',
            appliedAt: new Date('2026-10-04T09:00:00.000Z'),
            createdAt: new Date('2026-10-04T09:00:00.000Z'),
            rejectionReason: null,
            candidate: { firstName: 'Salma', lastName: 'Hassan' },
            primaryRecruiter: { id: 'rec-1', displayName: 'Mariam' },
            vacancyId: 'vac-prior',
            vacancy: {
              position: { title: 'ICU Specialist' },
              branch: { id: 'br-cairo', name: 'Cairo Branch', timezone: 'Africa/Cairo' },
              department: 'Critical Care',
              vacancyRequest: { department: { name: 'Critical Care' } },
            },
            statusHistory: [],
            screeningLogs: [{ outcome: 'Passed', screenedAt: new Date('2026-10-05T10:00:00.000Z'), screenerId: 'rec-1' }],
            interviews: [
              { interviewType: 'HR', stageContext: 'Interview', status: 'Completed', scheduledStart: new Date('2026-10-07T10:00:00.000Z'), createdAt: new Date('2026-10-06T10:00:00.000Z') },
              { interviewType: 'Technical', stageContext: 'Interview', status: 'Completed', scheduledStart: new Date('2026-10-09T10:00:00.000Z'), createdAt: new Date('2026-10-08T10:00:00.000Z') },
              { interviewType: 'Assessment', stageContext: 'Pre-Hire', status: 'Completed', scheduledStart: new Date('2026-10-14T10:00:00.000Z'), createdAt: new Date('2026-10-13T10:00:00.000Z') },
            ],
            offers: [
              {
                status: 'Accepted',
                createdAt: new Date('2026-10-10T10:00:00.000Z'),
                updatedAt: new Date('2026-10-12T10:00:00.000Z'),
                versions: [
                  { status: 'Accepted', createdAt: new Date('2026-10-10T10:00:00.000Z'), sentAt: new Date('2026-10-10T12:00:00.000Z'), sendDates: [], proposedJoiningDate: new Date('2026-10-31T22:30:00.000Z') },
                ],
              },
            ],
            hiringCase: {
              status: 'Pending Final Approval',
              plannedJoiningDate: new Date('2026-10-31T22:30:00.000Z'),
              actualJoiningDate: null,
            },
          },
          // App 2: Applied in Oct, Draft-only offer (NOT counted as Sent), Declined/Failed Screening On Hold
          {
            id: 'app-2',
            applicationCode: 'APP-102',
            source: 'Referral',
            stage: 'Offer',
            appliedAt: new Date('2026-10-06T09:00:00.000Z'),
            createdAt: new Date('2026-10-06T09:00:00.000Z'),
            rejectionReason: null,
            candidate: { firstName: 'Tarek', lastName: 'Nabil' },
            primaryRecruiter: { id: 'rec-2', displayName: 'Omar' },
            vacancyId: 'vac-oct',
            vacancy: {
              position: { title: 'ER Nurse' },
              branch: { id: 'br-riyadh', name: 'Riyadh Branch', timezone: 'Asia/Riyadh' },
              department: 'Critical Care',
              vacancyRequest: { department: { name: 'Critical Care' } },
            },
            statusHistory: [],
            screeningLogs: [{ outcome: 'On Hold', screenedAt: new Date('2026-10-07T10:00:00.000Z'), screenerId: 'rec-2' }],
            interviews: [],
            offers: [
              {
                status: 'Draft',
                createdAt: new Date('2026-10-15T10:00:00.000Z'),
                updatedAt: new Date('2026-10-15T10:00:00.000Z'),
                versions: [
                  { status: 'Draft', createdAt: new Date('2026-10-15T10:00:00.000Z'), sentAt: null, sendDates: [], proposedJoiningDate: new Date('2026-10-28T10:00:00.000Z') },
                ],
              },
            ],
            hiringCase: null,
          },
          // App 3: Applied in Sep (NOT in Oct cohort!), Joined in Oct -> counts in Monthly Activity Actual Joins, NOT Cohort Funnel!
          {
            id: 'app-3',
            applicationCode: 'APP-099',
            source: 'Direct',
            stage: 'Joined',
            appliedAt: new Date('2026-09-12T09:00:00.000Z'),
            createdAt: new Date('2026-09-12T09:00:00.000Z'),
            rejectionReason: null,
            candidate: { firstName: 'Amina', lastName: 'Zaki' },
            primaryRecruiter: { id: 'rec-1', displayName: 'Mariam' },
            vacancyId: 'vac-prior',
            vacancy: {
              position: { title: 'ICU Specialist' },
              branch: { id: 'br-cairo', name: 'Cairo Branch', timezone: 'Africa/Cairo' },
              department: 'Critical Care',
              vacancyRequest: { department: { name: 'Critical Care' } },
            },
            statusHistory: [],
            screeningLogs: [],
            interviews: [],
            offers: [],
            hiringCase: {
              status: 'Joined',
              plannedJoiningDate: new Date('2026-10-05T08:00:00.000Z'),
              actualJoiningDate: new Date('2026-10-10T08:00:00.000Z'),
            },
          },
        ]),
      },
      // No outreach rows => sourcedInvited MUST be 0 & available = false (never inferred from CV upload!)
      candidateOutreach: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };

    const svc = new ReportsService(prisma as never);
    const report = await svc.getMonthlyManagerReport('org-1', { month: '2026-10' }, adminUser);

    // 1. Vacancy Tracker: both prior-active and in-period vacancies included; on-hold & offers-in-progress tracked
    expect(report.vacancyTracker.summary.totalRequestsCount).toBe(2);
    expect(report.vacancyTracker.summary.plannedSeats).toBe(6);
    expect(report.vacancyTracker.summary.filledSeats).toBe(1);
    expect(report.vacancyTracker.summary.remainingSeats).toBe(5);
    expect(report.vacancyTracker.summary.onHoldSeats).toBe(3); // vr-prior has 4 - 1 = 3 remaining seats On Hold
    expect(report.vacancyTracker.summary.offersInProgress).toBe(1);
    expect(
      report.vacancyTracker.byBranch.reduce((s, b) => s + b.plannedSeats, 0),
    ).toBe(report.vacancyTracker.summary.plannedSeats);

    // 2. Candidate Activity: deduplicated, drafts separate from sent, accepted separate from joined
    expect(report.candidateActivity.totals.sourcedInvited).toBe(0);
    expect(report.candidateActivity.totals.cvsReviewed).toBe(2); // app-1, app-2 (not Sep app-3)
    expect(report.candidateActivity.totals.screeningTotal).toBe(2);
    expect(report.candidateActivity.totals.screeningPassed).toBe(1);
    expect(report.candidateActivity.totals.screeningOnHold).toBe(1);
    expect(report.candidateActivity.totals.hrPanelTechnicalInterviews).toBe(1); // app-1 deduplicated across 2 interviews
    expect(report.candidateActivity.totals.preHireAssessments).toBe(1);
    expect(report.candidateActivity.totals.offerDrafts).toBe(1); // app-2 draft-only
    expect(report.candidateActivity.totals.offersActuallySent).toBe(1); // app-1 only
    expect(report.candidateActivity.totals.offersAccepted).toBe(1);
    expect(report.candidateActivity.totals.actualJoins).toBe(1); // app-3 joined in Oct

    // 3. Cohort Funnel: strictly Oct applied cohort (app-1 & app-2), not app-3
    expect(report.cohortFunnel.sourcedInvited.available).toBe(false);
    expect(report.cohortFunnel.sourcedInvited.count).toBe(0);
    const cvsStage = report.cohortFunnel.stages.find((s) => s.key === 'cvsApplied');
    const joinedStage = report.cohortFunnel.stages.find((s) => s.key === 'actualJoined');
    expect(cvsStage?.count).toBe(2);
    expect(joinedStage?.count).toBe(0); // Oct cohort hasn't joined yet; Sep joiner kept out of Oct cohort conversion!

    // 4. Joining Forecast: Cairo UTC+2 shifts 2026-10-31T22:30:00Z into 2026-11-01 (nextMonth), excludes Draft app-2 & Joined app-3
    expect(report.joiningForecast.summary.thisMonthCount).toBe(0);
    expect(report.joiningForecast.summary.nextMonthCount).toBe(1);
    expect(report.joiningForecast.summary.actualJoinsInPeriod).toBe(1);
    expect(report.joiningForecast.rows[0]?.expectedJoiningDate).toBe('2026-11-01');
    expect(report.joiningForecast.rows[0]?.branchTimezone).toBe('Africa/Cairo');

    // 5. Follow-up: surfaces vacancy blocker + Pending Final Approval case
    expect(report.followUp.rows.some((r) => r.kind === 'Vacancy Blocker' && r.delayReason === 'Awaiting MOH licensing slot')).toBe(true);
    expect(report.followUp.rows.some((r) => r.kind === 'Hiring & Pre-Hire' && r.referenceCode === 'APP-101')).toBe(true);

    // 6. Excel Reconciliation
    const buf = await svc.exportMonthlyManagerExcel('org-1', { month: '2026-10' }, adminUser);
    const wb = XLSX.read(buf, { type: 'buffer' });
    expect(wb.SheetNames).toEqual(
      expect.arrayContaining(['Summary', 'Vacancy Tracker', 'Vacancy By Branch', 'By Recruiter', 'Candidate Activity', 'Cohort Funnel', 'Recruiter Funnel', 'Applications in Process', 'Actual Starts by Role', 'Joining Forecast', 'Follow-Up']),
    );
    const vtRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets['Vacancy Tracker']!);
    const totalRow = vtRows.find((r) => r['Request Code'] === 'TOTAL');
    expect(totalRow?.['Planned Seats']).toBe(report.vacancyTracker.summary.plannedSeats);
    expect(totalRow?.['Remaining Seats']).toBe(report.vacancyTracker.summary.remainingSeats);
    expect(totalRow?.['On-Hold Seats']).toBe(report.vacancyTracker.summary.onHoldSeats);
  });

  it('scopes Vacancy Tracker requests and CandidateOutreach strictly to non-admin recruiter access scope', async () => {
    const prisma = {
      organization: { findUnique: vi.fn().mockResolvedValue({ timezone: 'Africa/Cairo' }) },
      vacancyRequest: { findMany: vi.fn().mockResolvedValue([]) },
      application: { findMany: vi.fn().mockResolvedValue([]) },
      candidateOutreach: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const accessControl = {
      getApplicationVisibilityWhere: vi.fn().mockResolvedValue({ primaryRecruiterId: 'rec-1' }),
    };

    const svc = new ReportsService(prisma as never, accessControl as never);
    await svc.getMonthlyManagerReport('org-1', { month: '2026-10' }, recruiterUser);

    expect(accessControl.getApplicationVisibilityWhere).toHaveBeenCalledWith(recruiterUser);
    const vrArg = prisma.vacancyRequest.findMany.mock.calls[0]?.[0];
    expect(JSON.stringify(vrArg.where)).toContain('rec-1');
    const outreachArg = prisma.candidateOutreach.findMany.mock.calls[0]?.[0];
    expect(outreachArg.where.invitedById).toEqual({ in: ['rec-1'] });
  });

  it('intersects job and recruiter filters with manager reporting scope in the report and Excel export', async () => {
    const prisma = {
      user: { findMany: vi.fn().mockResolvedValue([{ id: 'rec-1', managerId: 'mgr-1' }, { id: 'rec-2', managerId: 'mgr-1' }]) },
      vacancyRequest: { findMany: vi.fn().mockResolvedValue([]) },
      application: { findMany: vi.fn().mockResolvedValue([]) },
      candidateOutreach: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const manager = { ...recruiterUser, userId: 'mgr-1', roleCodes: ['TALENT_MANAGER'] };
    const filter = { month: '2026-10', ownerId: 'rec-1', vacancyId: 'vac-1', departmentId: 'dep-1', country: 'ARE' };
    const service = new ReportsService(prisma as never);
    await service.getMonthlyManagerReport('org-1', filter, manager);
    await service.exportMonthlyManagerExcel('org-1', filter, manager);

    const requestFilter = prisma.vacancyRequest.findMany.mock.calls[0][0].where;
    expect(requestFilter).toMatchObject({ organizationId: 'org-1', vacancy: { id: 'vac-1' }, departmentId: 'dep-1', branch: { country: { in: ['ARE', 'UAE'] } } });
    expect(requestFilter.AND).toEqual([
      expect.objectContaining({ OR: expect.arrayContaining([{ vacancy: { primaryRecruiterId: 'rec-1' } }]) }),
      expect.objectContaining({ OR: expect.arrayContaining([{ vacancy: { primaryRecruiterId: { in: ['mgr-1', 'rec-1', 'rec-2'] } } }]) }),
    ]);
    const outreachFilter = prisma.candidateOutreach.findMany.mock.calls[0][0].where;
    expect(outreachFilter).toMatchObject({ vacancyId: 'vac-1', invitedById: { in: ['rec-1'] }, vacancy: { branch: { country: { in: ['ARE', 'UAE'] } } } });
    expect(prisma.candidateOutreach.findMany.mock.calls[1][0].where).toEqual(outreachFilter);
    expect(prisma.vacancyRequest.findMany.mock.calls[1][0].where).toEqual(requestFilter);

    await service.getMonthlyManagerReport('org-1', { ...filter, ownerId: 'outside-team' }, manager);
    expect(prisma.candidateOutreach.findMany.mock.calls[2][0].where.invitedById).toEqual({ in: [] });
  });
});
