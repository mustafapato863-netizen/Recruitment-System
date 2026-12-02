import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OperationalReportsPanel } from '../../components/OperationalReportsPanel';

const api = vi.hoisted(() => ({
  getApi: vi.fn(),
  postApi: vi.fn(),
  patchApi: vi.fn(),
  downloadFileApi: vi.fn(),
}));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
const shell = vi.hoisted(() => ({ value: { seat: 'manager' } as null | { seat: string } }));
vi.mock('../../../components/v2/shell/AppShellV2', () => ({ useV2Shell: () => shell.value }));
vi.mock('../../../auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u-mgr', displayName: 'Manager User', roles: [{ code: 'HIRING_MANAGER' }] } }),
}));

import { JobPipelineV2 } from '../JobPipelineV2';
import { TeamResultV2 } from '../TeamResultV2';

describe('Slice 4 — Monthly Manager Report & Role Workspaces', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    shell.value = { seat: 'manager' };
  });

  it('renders consolidated Monthly Manager Report with shared filters and downloads monthly-manager/export.xlsx', async () => {
    const user = userEvent.setup();
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-mm');
    const revokeUrl = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    api.getApi.mockResolvedValue({
      range: { from: '2026-10-01T00:00:00Z', to: '2026-10-31T23:59:59Z', month: '2026-10', organizationTimezone: 'Africa/Cairo' },
      definitions: {
        hiredVsAccepted: 'Actual Joined counts commenced hires separately from Offer Accepted.',
        sourcedInvited: 'Sourced / Invited counts explicit outreach events only.',
        cohortVsActivity: 'Monthly activity vs cohort conversion.',
      },
      vacancyTracker: {
        summary: { totalRequestsCount: 2, openRequestsCount: 2, plannedSeats: 5, filledSeats: 1, remainingSeats: 4, onHoldSeats: 2, offersInProgress: 1 },
        byBranch: [{ branchId: 'br-1', branchName: 'Cairo', openRequestsCount: 2, plannedSeats: 5, filledSeats: 1, remainingSeats: 4, onHoldSeats: 2, offersInProgress: 1 }],
        rows: [
          {
            requestId: 'vr-1',
            requestCode: 'VR-001',
            vacancyId: 'vac-1',
            vacancyCode: 'VAC-001',
            positionTitle: 'ICU Nurse',
            branchName: 'Cairo',
            departmentName: 'Nursing',
            openingType: 'New position',
            ownerName: 'Mariam',
            status: 'On Hold',
            plannedSeats: 5,
            filledSeats: 1,
            remainingSeats: 4,
            onHoldSeats: 2,
            offersInProgress: 1,
            blockerReason: 'Awaiting credentialing committee',
            blockerOwnerName: 'Mariam',
            blockerNextAction: 'Follow up Thursday',
            blockerTargetDate: '2026-10-20',
          },
        ],
      },
      candidateActivity: {
        totals: {
          uniqueApplications: 3,
          sourcedInvited: 0,
          cvsReviewed: 3,
          screeningTotal: 2,
          screeningPassed: 1,
          screeningOnHold: 1,
          screeningFailed: 0,
          hrPanelTechnicalInterviews: 1,
          preHireAssessments: 1,
          offerDrafts: 1,
          offersActuallySent: 1,
          offersAccepted: 1,
          offersDeclined: 0,
          actualJoins: 1,
        },
        byRecruiter: [
          {
            recruiterId: 'rec-1',
            recruiterName: 'Mariam',
            sourcedInvited: 0,
            cvsReviewed: 3,
            screeningTotal: 2,
            screeningPassed: 1,
            screeningOnHold: 1,
            screeningFailed: 0,
            interviews: 1,
            preHireAssessments: 1,
            offerDrafts: 1,
            offersSent: 1,
            offersAccepted: 1,
            offersDeclined: 0,
            actualJoins: 1,
          },
        ],
        declineReasons: [],
        rows: [],
      },
      cohortFunnel: {
        sourcedInvited: { available: false, count: 0, note: 'Explicit outreach only' },
        stages: [
          { key: 'cvsApplied', label: 'CV Reviewed / Applied', count: 3, conversionFromPreviousPct: null, cohortConversionPct: 100 },
          { key: 'screeningPassed', label: 'Screening Passed', count: 1, conversionFromPreviousPct: 33, cohortConversionPct: 33 },
        ],
      },
      joiningForecast: {
        summary: { thisMonthCount: 1, nextMonthCount: 0, actualJoinsInPeriod: 1 },
        byBranch: [{ branchId: 'br-1', branchName: 'Cairo', timezone: 'Africa/Cairo', thisMonthCount: 1, nextMonthCount: 0 }],
        rows: [
          {
            applicationId: 'app-1',
            applicationCode: 'APP-001',
            candidateName: 'Nora Adel',
            positionTitle: 'ICU Nurse',
            branchName: 'Cairo',
            branchTimezone: 'Africa/Cairo',
            recruiterName: 'Mariam',
            offerOrHiringStatus: 'Pending Final Approval',
            expectedJoiningDate: '2026-10-28',
            bucket: 'thisMonth',
          },
        ],
      },
      followUp: {
        totalOpenItems: 1,
        rows: [
          {
            kind: 'Vacancy Blocker',
            referenceCode: 'VAC-001',
            title: 'ICU Nurse',
            branchName: 'Cairo',
            delayReason: 'Awaiting credentialing committee',
            ownerName: 'Mariam',
            nextAction: 'Follow up Thursday',
            targetDate: '2026-10-20',
            vacancyId: 'vac-1',
            applicationId: null,
          },
        ],
      },
    });
    api.downloadFileApi.mockResolvedValue({ blob: new Blob(['xlsx']), filename: 'monthly-manager-report.xlsx' });

    render(
      <MemoryRouter>
        <OperationalReportsPanel
          initialTab="monthly"
          filters={{ month: '2026-10', branchId: 'br-1', departmentId: 'dep-1', ownerId: 'rec-1', vacancyId: 'vac-1' }}
        />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('mm-vt-planned')).toHaveTextContent('5');
    expect(screen.getByTestId('mm-vt-onhold')).toHaveTextContent('2');
    expect(screen.getByTestId('mm-vt-offers')).toHaveTextContent('1');
    expect(screen.getByTestId('mm-ca-joined')).toHaveTextContent('1');
    expect(screen.getByText(/Not recorded \(0 outreach events\)/)).toBeInTheDocument();
    expect(screen.getAllByText('Awaiting credentialing committee').length).toBeGreaterThanOrEqual(1);
    expect(api.getApi).toHaveBeenCalledWith(
      '/reports/monthly-manager?month=2026-10&branchId=br-1&departmentId=dep-1&ownerId=rec-1&vacancyId=vac-1',
    );

    await user.click(screen.getByRole('button', { name: /Export Excel/i }));
    await waitFor(() =>
      expect(api.downloadFileApi).toHaveBeenCalledWith(
        '/reports/monthly-manager/export.xlsx?month=2026-10&branchId=br-1&departmentId=dep-1&ownerId=rec-1&vacancyId=vac-1',
        'monthly-manager-report.xlsx',
      ),
    );
    createUrl.mockRestore();
    revokeUrl.mockRestore();
  });

  it('uses the explicit report month and filters for both preview and Excel when the overview is weekly', async () => {
    const user = userEvent.setup();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    api.downloadFileApi.mockResolvedValue({ blob: new Blob(['xlsx']), filename: 'manager.xlsx' });
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/results/team')) {
        return {
          scope: 'team',
          month: '2026-10',
          range: { from: '2026-10-01', to: '2026-10-31' },
          filters: { vacancyId: null, managerId: null },
          people: [{ id: 'rec-1', name: 'Mariam Farag' }],
          sites: [{ id: 'br-1', name: 'Cairo' }],
          tiles: {
            seats: { value: 1, of: 2, sampleSize: 1, detail: '', tooFewToJudge: false },
            overdueFollowUps: { value: 0, of: 1, sampleSize: 1, detail: '', tooFewToJudge: false },
            screensReachedInterview: { value: 1, of: 2, sampleSize: 2, detail: '', tooFewToJudge: false },
            offersAccepted: { value: 1, of: 1, sampleSize: 1, detail: '', tooFewToJudge: false },
          },
          rows: [],
          targets: [],
          perPerson: {},
        };
      }
      if (path.startsWith('/master-data/catalog/departments')) {
        return [{ id: 'dep-1', name: 'Critical Care', status: 'Active' }];
      }
      if (path.startsWith('/reports/monthly-manager')) {
        return {
          range: { from: '2026-10-01T00:00:00Z', to: '2026-10-31T23:59:59Z', month: '2026-10', organizationTimezone: 'Africa/Cairo' },
          definitions: { hiredVsAccepted: 'd1', sourcedInvited: 'd2', cohortVsActivity: 'd3' },
          vacancyTracker: { summary: { totalRequestsCount: 0, openRequestsCount: 0, plannedSeats: 0, filledSeats: 0, remainingSeats: 0, onHoldSeats: 0, offersInProgress: 0 }, byBranch: [], rows: [] },
          candidateActivity: { totals: { uniqueApplications: 0, sourcedInvited: 0, cvsReviewed: 0, screeningTotal: 0, screeningPassed: 0, screeningOnHold: 0, screeningFailed: 0, hrPanelTechnicalInterviews: 0, preHireAssessments: 0, offerDrafts: 0, offersActuallySent: 0, offersAccepted: 0, offersDeclined: 0, actualJoins: 0 }, byRecruiter: [], declineReasons: [], rows: [] },
          cohortFunnel: { sourcedInvited: { available: false, count: 0, note: '' }, stages: [] },
          joiningForecast: { summary: { thisMonthCount: 0, nextMonthCount: 0, actualJoinsInPeriod: 0 }, byBranch: [], rows: [] },
          followUp: { totalOpenItems: 0, rows: [] },
        };
      }
      return {};
    });

    render(
      <MemoryRouter initialEntries={['/reports?period=weekly&week=2026-W46&month=2026-10&site=br-1&dept=dep-1&owner=rec-1&job=vac-1&report=monthly']}>
        <Routes>
          <Route path="/reports" element={<TeamResultV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('monthly-manager-report')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Monthly Manager Report', selected: true })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Period' })).toHaveValue('2026-10');
    expect(screen.queryByRole('button', { name: 'Weekly' })).not.toBeInTheDocument();
    const query = '?month=2026-10&branchId=br-1&departmentId=dep-1&ownerId=rec-1&vacancyId=vac-1';
    expect(api.getApi).toHaveBeenCalledWith(`/reports/monthly-manager${query}`);
    await user.click(screen.getByRole('button', { name: 'Export Excel (.xlsx)' }));
    await waitFor(() => expect(api.downloadFileApi).toHaveBeenCalledWith(
      `/reports/monthly-manager/export.xlsx${query}`,
      'monthly-manager-report.xlsx',
    ));
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.getByRole('button', { name: 'Weekly' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('combobox', { name: 'Period' })).toHaveValue('2026-W46');
    expect(screen.queryByRole('combobox', { name: 'Department' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Recruiter' })).not.toBeInTheDocument();
    click.mockRestore();
  });

  it('shows the hiring issue apart from application requirements and can update or resolve it', async () => {
    const user = userEvent.setup();
    let issue: string | null = 'Awaiting budget sign-off';
    api.getApi.mockImplementation(async (path: string) => {
      if (path.startsWith('/vacancies/vac-1')) {
        return {
          id: 'vac-1',
          vacancyCode: 'VAC-001',
          title: 'ER Physician',
          status: 'Open',
          approvedHeadcount: 2,
          joinedHeadcount: 0,
          branch: { id: 'br-1', name: 'Cairo' },
          assignments: [{ userId: 'u-mgr', isActive: true, assignmentKind: 'PRIMARY', user: { displayName: 'Manager User' } }],
          blockerReason: issue,
          blockerOwnerId: issue ? 'u-mgr' : null,
          blockerOwnerName: issue ? 'Manager User' : null,
        };
      }
      if (path.startsWith('/applications')) {
        return [
          {
            id: 'app-1',
            applicationCode: 'APP-001',
            stage: 'Applied',
            version: 1,
            primaryRecruiterName: 'Mariam Farag',
            candidate: { firstName: 'Omar', lastName: 'Khaled', currentTitle: 'ER Doctor' },
            allowedTransitions: ['Screening'],
            gates: [],
          },
        ];
      }
      return {};
    });
    api.patchApi.mockImplementation(async (_: string, body: { reason: string | null }) => {
      issue = body.reason;
      return {};
    });

    render(
      <MemoryRouter initialEntries={['/vacancies/vac-1?view=list']}>
        <Routes>
          <Route path="/vacancies/:id" element={<JobPipelineV2 />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.click(await screen.findByText('Follow-up notes'));
    const issuePanel = await screen.findByRole('region', { name: 'Hiring issue' });
    expect(issuePanel).toHaveTextContent('Awaiting budget sign-off');
    expect(screen.getByText('Missing next steps').nextElementSibling).toHaveTextContent('0');
    expect(screen.getByRole('columnheader', { name: 'Owner' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'Mariam Farag' })).toBeInTheDocument();

    const edit = within(issuePanel).getByRole('button', { name: 'Edit hiring issue' });
    await user.click(edit);
    const reason = within(issuePanel).getByRole('textbox', { name: 'What is delaying hiring?' });
    expect(reason).toHaveFocus();
    await user.clear(reason);
    expect(within(issuePanel).getByRole('button', { name: 'Save hiring issue' })).toBeDisabled();
    await user.type(reason, 'Panel travel postponed');
    await user.click(within(issuePanel).getByRole('button', { name: 'Save hiring issue' }));

    await waitFor(() =>
      expect(api.patchApi).toHaveBeenCalledWith('/vacancies/vac-1/blocker', {
        reason: 'Panel travel postponed',
        nextAction: null,
        targetDate: null,
        ownerId: 'u-mgr',
      }),
    );
    expect(await within(issuePanel).findByText('Panel travel postponed')).toBeInTheDocument();
    expect(edit).toHaveFocus();

    await user.click(edit);
    await user.click(within(issuePanel).getByRole('button', { name: 'Mark resolved' }));
    expect(await within(issuePanel).findByRole('button', { name: 'Record a hiring issue' })).toBeInTheDocument();
    expect(within(issuePanel).getByRole('status')).toHaveTextContent('Hiring issue resolved.');
    expect(api.patchApi).toHaveBeenLastCalledWith('/vacancies/vac-1/blocker', {
      reason: null, nextAction: null, targetDate: null,
    });
  });
});
