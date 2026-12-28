import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JoiningV2 } from '../JoiningV2';

const api = vi.hoisted(() => ({ getApi: vi.fn(), patchApi: vi.fn(), postApi: vi.fn() }));
const auth = vi.hoisted(() => ({ user: { permissions: [] as string[] } }));
vi.mock('../../../api/client', async () => ({ ...(await vi.importActual<object>('../../../api/client')), ...api }));
vi.mock('../../../auth/AuthContext', () => ({ useAuth: () => auth, useOptionalAuth: () => auth }));

const record = {
  id: 'case-permissions', status: 'Awaiting Joining', candidateName: 'Sample Candidate',
  positionTitle: 'Nurse', branchName: 'Cairo', plannedJoiningDate: '2027-01-10',
  complianceRequirements: [
    { id: 'license', type: 'License', name: 'Medical license', status: 'Pending' },
    { id: 'background', type: 'Background', name: 'License history check', status: 'Pending' },
  ],
};

async function openChecklist(...permissions: string[]) {
  auth.user.permissions = ['APPLICATION_VIEW', ...permissions];
  const user = userEvent.setup();
  render(<MemoryRouter initialEntries={['/joinings']}><JoiningV2 /></MemoryRouter>);
  await user.click(await screen.findByRole('button', {
    name: permissions.includes('RECORD_ACTUAL_JOINING') ? 'Confirm joining' : 'View checklist',
  }));
  await screen.findByRole('region', { name: /Onboarding & Joining/ });
  return user;
}

describe('Joining checklist permissions and cancellation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getApi.mockImplementation(async (path: string) => path === '/hiring' ? [record] : null);
  });

  it('keeps the checklist and expected date visible to a viewer without mutation actions', async () => {
    await openChecklist();
    expect(screen.getByText('Medical license')).toBeVisible();
    expect(screen.getByText(/Expected joining date: 10\/01\/2027/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Verify|Save expected date|Record Joining Status/ })).toBeNull();
    expect(screen.queryByLabelText('Joining Outcome')).toBeNull();
    fireEvent.submit(screen.getByText('Medical license').closest('form')!);
    expect(api.postApi).not.toHaveBeenCalled();
    expect(api.patchApi).not.toHaveBeenCalled();
  });

  it('only verifies License type requirements with LICENSE_CHECK, even if another name includes License', async () => {
    const user = await openChecklist('LICENSE_CHECK');
    expect(screen.queryByRole('button', { name: /Save expected date|Record Joining Status/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    expect(api.patchApi).toHaveBeenCalledExactlyOnceWith('/hiring/case-permissions/compliance/license', { status: 'Verified' });
    expect(api.postApi).not.toHaveBeenCalled();
  });

  it('allows date and checklist edits without granting Day-One submission and guards dirty Cancel', async () => {
    const user = await openChecklist('CANDIDATE_EDIT');
    expect(screen.getAllByRole('button', { name: 'Verify' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Record Joining Status' })).toBeNull();
    const date = screen.getByLabelText('Expected Joining Date');
    fireEvent.change(date, { target: { value: '2027-02-02' } });
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Keep editing' }));
    expect(date).toHaveValue('2027-02-02');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByRole('button', { name: 'View checklist' })).toBeVisible();
    expect(api.patchApi).not.toHaveBeenCalled();
    expect(api.postApi).not.toHaveBeenCalled();
  });

  it('allows recording the outcome without access to expected date or compliance writes', async () => {
    const user = await openChecklist('RECORD_ACTUAL_JOINING');
    expect(screen.queryByRole('button', { name: /Save expected date|Verify/ })).toBeNull();
    expect(screen.queryByLabelText('Expected Joining Date')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Record Joining Status' }));
    expect(api.postApi).toHaveBeenCalledExactlyOnceWith('/hiring/case-permissions/joining', {
      status: 'Joined', actualJoiningDate: expect.any(String),
    });
    expect(api.patchApi).not.toHaveBeenCalled();
  });

  it('does not block a valid outcome based on planned-date text or an unrelated disabled action', async () => {
    api.getApi.mockImplementation(async (path: string) => path === '/hiring' ? [{
      ...record,
      readinessSummary: {
        currentStage: 'Pre-Hire', behaviorCode: 'Pre-Hire',
        blockingReasons: ['SCFHS licence expires before the planned joining date.'],
        nextAction: { disabled: true, disabledReason: 'Another action is unavailable' },
      },
    }] : null);
    await openChecklist('RECORD_ACTUAL_JOINING');
    expect(screen.getByText('SCFHS licence expires before the planned joining date.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Record Joining Status' })).toBeEnabled();
  });

  it('blocks Joined and Postponed while final hiring approval is pending', async () => {
    api.getApi.mockImplementation(async (path: string) => path === '/hiring' ? [{
      ...record, status: 'Pending Final Approval', readinessSummary: { pendingApproval: { kind: 'FinalHiring' } },
    }] : null);
    auth.user.permissions = ['APPLICATION_VIEW', 'RECORD_ACTUAL_JOINING'];
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={['/joinings?caseId=case-permissions&drawer=checklist']}><JoiningV2 /></MemoryRouter>);
    const submit = await screen.findByRole('button', { name: 'Record Joining Status' });
    expect(submit).toBeDisabled();
    await user.selectOptions(screen.getByLabelText('Joining Outcome'), 'Postponed');
    expect(submit).toBeDisabled();
    expect(api.postApi).not.toHaveBeenCalled();
  });
});
