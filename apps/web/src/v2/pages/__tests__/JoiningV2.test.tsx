import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as client from '../../../api/client';
import { JoiningV2 } from '../JoiningV2';

vi.mock('../../../auth/AuthContext', () => {
  const auth = { user: { permissions: ['APPLICATION_VIEW', 'CANDIDATE_EDIT', 'RECORD_ACTUAL_JOINING'] } };
  return { useAuth: () => auth, useOptionalAuth: () => auth };
});

vi.mock('../../../api/client', () => ({
  getApi: vi.fn(),
  postApi: vi.fn(),
  patchApi: vi.fn(),
  ApiError: class ApiError extends Error {
    statusCode: number;
    constructor(statusCode: number, message: string) {
      super(message);
      this.statusCode = statusCode;
    }
  },
}));

const mockHiringCases = [
  {
    id: 'case-1',
    candidateName: 'Ahmed Mansour',
    positionTitle: 'Senior Registered Nurse',
    branchName: 'SGH Dubai',
    plannedJoiningDate: '2026-12-01T08:00:00.000Z',
    status: 'Awaiting Joining',
    approvedHeadcount: 5,
    joinedHeadcount: 2,
    complianceRequirements: [
      { id: 'req-1', name: 'SCFHS Medical License', isRequired: true, status: 'Verified' },
      { id: 'req-2', name: 'Criminal Background Clearance', isRequired: true, status: 'Pending' },
    ],
  },
  {
    id: 'case-2',
    candidateName: 'Fatima Zahra',
    positionTitle: 'Consultant Radiologist',
    branchName: 'SGH Riyadh',
    plannedJoiningDate: '2026-11-20T08:00:00.000Z',
    status: 'Joined',
    approvedHeadcount: 2,
    joinedHeadcount: 2,
    complianceRequirements: [
      { id: 'req-3', name: 'DHA Specialist License', isRequired: true, status: 'Verified' },
    ],
  },
];

describe('JoiningV2 & OnboardingChecklistDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(client.getApi).mockResolvedValue(mockHiringCases);
  });

  it('renders summary cards, table rows, and filters correctly', async () => {
    render(
      <MemoryRouter initialEntries={['/joinings']}>
        <JoiningV2 />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Ahmed Mansour')).toBeInTheDocument();
    expect(screen.getByText('Fatima Zahra')).toBeInTheDocument();

    // Summary counts
    expect(screen.getAllByText('Awaiting Joining').length).toBeGreaterThan(0);
    expect(screen.getByText('Senior Registered Nurse')).toBeInTheDocument();
    expect(screen.getByText('SGH Dubai')).toBeInTheDocument();
  });

  it('filters by status when clicking status tabs', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/joinings']}>
        <JoiningV2 />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Ahmed Mansour')).toBeInTheDocument();

    const joinedTab = screen.getByRole('tab', { name: /Joined/ });
    await user.click(joinedTab);

    // Fatima should be present, Ahmed should be filtered out
    await waitFor(() => {
      expect(screen.queryByText('Ahmed Mansour')).not.toBeInTheDocument();
      expect(screen.getByText('Fatima Zahra')).toBeInTheDocument();
    });
  });

  it('opens onboarding drawer and submits joining update', async () => {
    const user = userEvent.setup();
    vi.mocked(client.postApi).mockResolvedValue({ success: true });

    render(
      <MemoryRouter initialEntries={['/joinings']}>
        <JoiningV2 />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Ahmed Mansour')).toBeInTheDocument();

    const confirmBtn = screen.getByRole('button', { name: 'Confirm joining' });
    await user.click(confirmBtn);

    const drawer = await screen.findByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(drawer).getByText(/Onboarding & Joining: Ahmed Mansour/)).toBeInTheDocument();

    const submitBtn = within(drawer).getByRole('button', { name: 'Record Joining Status' });
    await user.click(submitBtn);

    await waitFor(() => {
      expect(client.postApi).toHaveBeenCalledWith(
        '/hiring/case-1/joining',
        expect.objectContaining({ status: 'Joined' }),
      );
    });
  });

  it('saves expected joining date immediately, disables duplicate save, and omits redundant date on Day-One submit', async () => {
    const user = userEvent.setup();
    vi.mocked(client.getApi).mockImplementation(async (path: string) => {
      if (path === '/hiring') return structuredClone(mockHiringCases);
      return null;
    });
    vi.mocked(client.patchApi).mockResolvedValue({ success: true, plannedJoiningDate: '2026-12-15T00:00:00.000Z' });
    vi.mocked(client.postApi).mockResolvedValue({ success: true });

    render(
      <MemoryRouter initialEntries={['/joinings']}>
        <JoiningV2 />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Ahmed Mansour')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm joining' }));

    const drawer = await screen.findByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ });
    const expectedInput = within(drawer).getByLabelText('Expected Joining Date');
    await user.clear(expectedInput);
    await user.type(expectedInput, '2026-12-15');

    const saveDateBtn = within(drawer).getByRole('button', { name: 'Save expected date' });
    expect(saveDateBtn).toBeEnabled();
    await user.click(saveDateBtn);

    await waitFor(() => {
      expect(client.patchApi).toHaveBeenCalledWith('/hiring/case-1/planned-joining-date', {
        plannedJoiningDate: '2026-12-15',
      });
    });

    const savedBtn = await within(drawer).findByRole('button', { name: 'Saved' });
    expect(savedBtn).toBeDisabled();

    // Subsequent final Day-One submit should not re-send plannedJoiningDate since it is already persisted.
    await user.click(within(drawer).getByRole('button', { name: 'Record Joining Status' }));
    await waitFor(() => {
      expect(client.postApi).toHaveBeenCalledTimes(1);
    });
    const [, submitPayload] = vi.mocked(client.postApi).mock.calls[0];
    expect(submitPayload).toMatchObject({ status: 'Joined' });
    expect(submitPayload).not.toHaveProperty('plannedJoiningDate');
  });

  it('keeps the saved expected date and unsaved Day-One draft when a transient list refresh fails, then retries without a second PATCH', async () => {
    const user = userEvent.setup();
    let failed = false;
    let currentCases = structuredClone(mockHiringCases);
    vi.mocked(client.getApi).mockImplementation(async (path: string) => {
      if (path !== '/hiring') return null;
      if (failed) throw new client.ApiError(503, 'Service temporarily unavailable');
      return structuredClone(currentCases);
    });
    vi.mocked(client.patchApi).mockImplementation(async () => {
      currentCases = currentCases.map((c) => c.id === 'case-1' ? { ...c, plannedJoiningDate: '2026-12-15' } : c);
      failed = true;
      return { success: true };
    });
    render(<MemoryRouter initialEntries={['/joinings']}><JoiningV2 /></MemoryRouter>);
    await user.click(await screen.findByRole('button', { name: 'Confirm joining' }));
    const drawer = await screen.findByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ });
    await user.selectOptions(within(drawer).getByLabelText('Joining Outcome'), 'Postponed');
    await user.type(within(drawer).getByLabelText(/Reason for postponement/i), 'Fictional training draft');
    const date = within(drawer).getByLabelText('Expected Joining Date');
    await user.clear(date);
    await user.type(date, '2026-12-15');
    await user.click(within(drawer).getByRole('button', { name: 'Save expected date' }));
    expect(await screen.findByText(/Could not refresh joining records/)).toBeInTheDocument();
    expect(within(drawer).getByLabelText('Expected Joining Date')).toHaveValue('2026-12-15');
    expect(within(drawer).getByLabelText(/Reason for postponement/i)).toHaveValue('Fictional training draft');
    expect(within(drawer).getByRole('button', { name: 'Saved' })).toBeDisabled();
    failed = false;
    await user.click(screen.getByRole('button', { name: 'Retry refresh' }));
    await waitFor(() => expect(screen.queryByText(/Could not refresh joining records/)).not.toBeInTheDocument());
    expect(within(drawer).getByLabelText(/Reason for postponement/i)).toHaveValue('Fictional training draft');
    expect(client.patchApi).toHaveBeenCalledTimes(1);
    expect(client.postApi).not.toHaveBeenCalled();
  });

  it('does not keep cached joining content after a refresh returns 403', async () => {
    const user = userEvent.setup();
    let denied = false;
    vi.mocked(client.getApi).mockImplementation(async (path: string) => {
      if (path !== '/hiring') return null;
      if (denied) throw new client.ApiError(403, 'Access denied');
      return structuredClone(mockHiringCases);
    });
    vi.mocked(client.patchApi).mockImplementation(async () => { denied = true; return { success: true }; });
    render(<MemoryRouter initialEntries={['/joinings']}><JoiningV2 /></MemoryRouter>);
    await user.click(await screen.findByRole('button', { name: 'Confirm joining' }));
    const drawer = await screen.findByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ });
    const date = within(drawer).getByLabelText('Expected Joining Date');
    await user.clear(date);
    await user.type(date, '2026-12-15');
    await user.click(within(drawer).getByRole('button', { name: 'Save expected date' }));
    expect(await screen.findByText('Could not load joining record')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ })).not.toBeInTheDocument();
    expect(client.postApi).not.toHaveBeenCalled();
  });

  it('persists compliance PATCH immediately across leave/reopen and sends Pending for Not Required items', async () => {
    const user = userEvent.setup();
    const casesWithNotRequired = [
      {
        ...mockHiringCases[0],
        complianceRequirements: [
          { id: 'req-1', name: 'SCFHS Medical License', isRequired: true, status: 'Not Required' },
          { id: 'req-2', name: 'Criminal Background Clearance', isRequired: true, status: 'Pending' },
        ],
      },
      mockHiringCases[1],
    ];
    let currentCases = structuredClone(casesWithNotRequired);
    vi.mocked(client.getApi).mockImplementation(async (path: string) => {
      if (path === '/hiring') return structuredClone(currentCases);
      return null;
    });
    vi.mocked(client.patchApi).mockImplementation(async (path: string, body?: unknown) => {
      const status = (body as { status: string }).status;
      const reqId = path.split('/').pop();
      currentCases = currentCases.map((c) => (
        c.id !== 'case-1'
          ? c
          : {
              ...c,
              complianceRequirements: c.complianceRequirements.map((r) => (
                r.id === reqId ? { ...r, status } : r
              )),
            }
      ));
      return { id: reqId, status };
    });

    render(
      <MemoryRouter initialEntries={['/joinings']}>
        <JoiningV2 />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Ahmed Mansour')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm joining' }));
    const drawer = await screen.findByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ });

    // "Not Required" row shows "Mark Pending" and must PATCH status: "Pending" (never "Verified").
    await user.click(within(drawer).getByRole('button', { name: 'Mark Pending' }));
    await waitFor(() => {
      expect(client.patchApi).toHaveBeenCalledWith('/hiring/case-1/compliance/req-1', {
        status: 'Pending',
      });
    });

    // Toggle second item Pending -> Verified.
    const verifyButtons = within(drawer).getAllByRole('button', { name: 'Verify' });
    await user.click(verifyButtons[1]);
    await waitFor(() => {
      expect(client.patchApi).toHaveBeenCalledWith('/hiring/case-1/compliance/req-2', {
        status: 'Verified',
      });
    });

    // Return to list and verify checklist progress persisted, then reopen.
    await user.click(within(drawer).getByRole('button', { name: 'Back to joining' }));
    expect(await screen.findByText('Ahmed Mansour')).toBeInTheDocument();
    expect(screen.getByText('1/2 items')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Confirm joining' }));
    const reopened = await screen.findByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ });
    expect(within(reopened).getByText(/1\. Checklist \(1\/2\)/)).toBeInTheDocument();
    expect(within(reopened).getByRole('button', { name: 'Mark Pending' })).toBeInTheDocument();
  });

  it('guards against concurrent date save, compliance PATCH, and final Day-One submission', async () => {
    const user = userEvent.setup();
    let resolveDatePatch!: () => void;
    let resolveCompliancePatch!: () => void;
    vi.mocked(client.patchApi).mockImplementation((path: string) => {
      if (path.includes('planned-joining-date')) {
        return new Promise((resolve) => {
          resolveDatePatch = () => resolve({ success: true });
        });
      }
      return new Promise((resolve) => {
        resolveCompliancePatch = () => resolve({ success: true });
      });
    });

    render(
      <MemoryRouter initialEntries={['/joinings']}>
        <JoiningV2 />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Ahmed Mansour')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm joining' }));
    const drawer = await screen.findByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ });

    // Start expected date save and leave it in flight.
    const expectedInput = within(drawer).getByLabelText('Expected Joining Date');
    await user.clear(expectedInput);
    await user.type(expectedInput, '2026-12-20');
    await user.click(within(drawer).getByRole('button', { name: 'Save expected date' }));

    await waitFor(() => {
      expect(within(drawer).getByRole('button', { name: 'Record Joining Status' })).toBeDisabled();
      expect(within(drawer).getByRole('button', { name: 'Cancel' })).toBeDisabled();
      expect(within(drawer).getByRole('button', { name: 'Verify' })).toBeDisabled();
    });

    // Attempting Back while saving must stay on the page.
    await user.click(within(drawer).getByRole('button', { name: 'Back to joining' }));
    expect(screen.getByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ })).toBeInTheDocument();

    resolveDatePatch();
    await waitFor(() => {
      expect(within(drawer).getByRole('button', { name: 'Record Joining Status' })).toBeEnabled();
    });

    // Now start a compliance toggle and leave it in flight.
    await user.click(within(drawer).getByRole('button', { name: 'Verify' }));
    await waitFor(() => {
      expect(within(drawer).getByRole('button', { name: 'Record Joining Status' })).toBeDisabled();
      expect(within(drawer).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    });

    resolveCompliancePatch();
    await waitFor(() => {
      expect(within(drawer).getByRole('button', { name: 'Record Joining Status' })).toBeEnabled();
    });
  });

  it('shows readiness blockers alongside expired licence/capacity blockers and disables Joined submit', async () => {
    const user = userEvent.setup();
    vi.mocked(client.getApi).mockResolvedValue([
      {
        ...mockHiringCases[0],
        approvedHeadcount: 2,
        joinedHeadcount: 2,
        complianceRequirements: [
          {
            id: 'req-exp',
            name: 'SCFHS License',
            type: 'License',
            isRequired: true,
            status: 'Verified',
            expiryDate: '2020-01-15T00:00:00.000Z',
          },
        ],
        readinessSummary: {
          currentStage: { id: 's1', name: 'Joining', behaviorCode: 'Joining', overdue: true },
          missingRequirements: [
            { code: 'final_approval', label: 'Final hiring approval required', blocking: true, blockingReason: 'Final hiring approval is missing.' },
          ],
          blockingReasons: ['Final hiring approval is missing.'],
          missingScorecardCount: 0,
          nextAction: { label: 'Await final approval', disabled: true, disabledReason: 'Final hiring approval is missing.' },
        },
      },
    ]);

    render(
      <MemoryRouter initialEntries={['/joinings']}>
        <JoiningV2 />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Ahmed Mansour')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm joining' }));
    const drawer = await screen.findByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ });

    expect(within(drawer).getByText('Approved capacity is already filled.')).toBeInTheDocument();
    expect(within(drawer).getByText('The required licence is expired.')).toBeInTheDocument();
    expect(within(drawer).getByText('Final hiring approval is missing.')).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: 'Record Joining Status' })).toBeDisabled();

    // Switching to Postponed still allows postponing even when Joined is blocked.
    await user.selectOptions(within(drawer).getByLabelText('Joining Outcome'), 'Postponed');
    expect(within(drawer).getByRole('button', { name: 'Record Joining Status' })).toBeEnabled();
  });

  it('requires Postponed reason with inline error focus, clears error on edit, and supports dirty guard + back navigation', async () => {
    const user = userEvent.setup();
    vi.mocked(client.postApi).mockResolvedValue({ success: true, status: 'Postponed' });

    render(
      <MemoryRouter initialEntries={['/joinings?status=Awaiting%20Joining&search=Ahmed']}>
        <JoiningV2 />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Ahmed Mansour')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm joining' }));
    const drawer = await screen.findByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ });

    await user.selectOptions(within(drawer).getByLabelText('Joining Outcome'), 'Postponed');
    await user.click(within(drawer).getByRole('button', { name: 'Record Joining Status' }));

    const reasonInput = within(drawer).getByLabelText(/Reason for postponement/i);
    expect(reasonInput).toHaveFocus();
    expect(reasonInput).toHaveAttribute('aria-invalid', 'true');
    expect(within(drawer).getAllByRole('alert').length).toBeGreaterThanOrEqual(1);

    // Dirty guard triggers on Back before saving.
    await user.click(within(drawer).getByRole('button', { name: 'Back to joining' }));
    const discardDialog = await screen.findByRole('alertdialog');
    await user.click(within(discardDialog).getByRole('button', { name: /Keep editing/i }));
    expect(screen.getByRole('region', { name: /Onboarding & Joining: Ahmed Mansour/ })).toBeInTheDocument();

    // Typing clears the validation error.
    await user.type(reasonInput, 'Medical clearance rescheduled');
    expect(reasonInput).not.toHaveAttribute('aria-invalid');

    // Discard returns to list preserving status filter, search, and row button focus.
    await user.click(within(drawer).getByRole('button', { name: 'Back to joining' }));
    const discardDialog2 = await screen.findByRole('alertdialog');
    await user.click(within(discardDialog2).getByRole('button', { name: /Discard/i }));

    expect(await screen.findByText('Ahmed Mansour')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Awaiting/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Search candidates')).toHaveValue('Ahmed');
    expect(screen.getByRole('button', { name: 'Confirm joining' })).toHaveFocus();
  });

  it('shows recoverable empty state for stale checklist deep-links and locks terminal No-show cases', async () => {
    const user = userEvent.setup();
    vi.mocked(client.getApi).mockResolvedValue([
      ...mockHiringCases,
      {
        id: 'case-3',
        candidateName: 'Karim Nabil',
        positionTitle: 'ICU Nurse',
        branchName: 'SGH Jeddah',
        plannedJoiningDate: '2026-10-10T08:00:00.000Z',
        status: 'No-show',
        complianceRequirements: [],
      },
    ]);

    render(
      <MemoryRouter initialEntries={['/joinings?caseId=missing-999&drawer=checklist']}>
        <JoiningV2 />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Joining record not found')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to joining' }));

    expect(await screen.findByText('Karim Nabil')).toBeInTheDocument();
    expect(screen.getByLabelText('Search candidates')).toHaveFocus();
    const karimRow = screen.getByText('Karim Nabil').closest('tr')!;
    await user.click(within(karimRow).getByRole('button', { name: 'View checklist' }));

    const drawer = await screen.findByRole('region', { name: /Onboarding & Joining: Karim Nabil/ });
    expect(within(drawer).getByText(/recorded as No-show \(terminal\)/i)).toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: 'Record Joining Status' })).not.toBeInTheDocument();
  });
});
