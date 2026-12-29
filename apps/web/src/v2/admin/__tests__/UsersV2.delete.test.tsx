import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '../../../api/client';
import { UsersV2 } from '../UsersV2';
import type { AdminUser, DeleteEligibility } from '../usersApi';
import type * as UsersApiModule from '../usersApi';
import type * as ConfigApiModule from '../configApi';

const mockUseOptionalAuth = vi.fn();
vi.mock('../../../auth/AuthContext', () => ({
  useOptionalAuth: () => mockUseOptionalAuth(),
}));

const mockFetchUsers = vi.fn<() => Promise<AdminUser[]>>();
const mockFetchDeleteEligibility = vi.fn<(id: string) => Promise<DeleteEligibility>>();
const mockDeleteUser = vi.fn<(id: string) => Promise<void>>();
const mockInviteUser = vi.fn();

vi.mock('../usersApi', async () => {
  const actual = await vi.importActual<typeof UsersApiModule>('../usersApi');
  return {
    ...actual,
    fetchUsers: () => mockFetchUsers(),
    fetchDeleteEligibility: (id: string) => mockFetchDeleteEligibility(id),
    deleteUser: (id: string) => mockDeleteUser(id),
    inviteUser: (...args: unknown[]) => mockInviteUser(...args),
  };
});

vi.mock('../configApi', async () => {
  const actual = await vi.importActual<typeof ConfigApiModule>('../configApi');
  return {
    ...actual,
    fetchOptions: () => Promise.resolve([]),
  };
});

const invitedUser: AdminUser = {
  id: 'usr-inv-1',
  email: 'invitee@example.test',
  displayName: 'Invited Person',
  status: 'Invited',
  managerId: null,
  roles: [{ id: 'r-emp', code: 'EMPLOYEE', name: 'Employee' }],
  lastLoginAt: null,
};

const activeUser: AdminUser = {
  id: 'usr-act-1',
  email: 'active@example.test',
  displayName: 'Active Person',
  status: 'Active',
  managerId: null,
  roles: [{ id: 'r-emp', code: 'EMPLOYEE', name: 'Employee' }],
  lastLoginAt: '2026-01-01T10:00:00.000Z',
};

function renderAt(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/users" element={<UsersV2 />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('UsersV2 ADM-07 Option A archive invitation in UserDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseOptionalAuth.mockReturnValue({
      user: { id: 'admin-1', roles: [{ id: 'r-adm', code: 'ADMINISTRATOR', name: 'Administrator' }] },
    });
    mockFetchUsers.mockResolvedValue([invitedUser, activeUser]);
    mockFetchDeleteEligibility.mockResolvedValue({ eligible: true });
    mockDeleteUser.mockResolvedValue(undefined);
  });

  it('does not fetch eligibility or show archive section when auth context is absent', async () => {
    mockUseOptionalAuth.mockReturnValue(undefined);
    renderAt(`/users?user=${invitedUser.id}`);

    expect(await screen.findByRole('dialog', { name: 'Invited Person' })).toBeInTheDocument();
    expect(mockFetchDeleteEligibility).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Archive invitation' })).not.toBeInTheDocument();
  });

  it('does not fetch eligibility for non-invited (Active) accounts', async () => {
    renderAt(`/users?user=${activeUser.id}`);

    expect(await screen.findByRole('dialog', { name: 'Active Person' })).toBeInTheDocument();
    expect(mockFetchDeleteEligibility).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Archive invitation' })).not.toBeInTheDocument();
  });

  it('shows eligibility reason and deactivation alternative when ineligible', async () => {
    mockFetchDeleteEligibility.mockResolvedValue({
      eligible: false,
      reason: 'Account has linked audit records.',
    });
    renderAt(`/users?user=${invitedUser.id}`);

    expect(await screen.findByText(/Account has linked audit records\./i)).toBeInTheDocument();
    expect(screen.getByText(/Deactivate the account instead/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive invitation' })).not.toBeInTheDocument();
  });

  it('requires deliberate confirmation and refreshes after archiving invitation', async () => {
    const user = userEvent.setup();
    renderAt(`/users?user=${invitedUser.id}`);

    const openConfirmBtn = await screen.findByRole('button', { name: 'Archive invitation' });
    await user.click(openConfirmBtn);

    expect(screen.getByText('Archive unused invitation?')).toBeInTheDocument();
    expect(
      screen.getByText(/This invitation has never been activated\. Archiving cancels the pending link and hides the user from active lists while keeping a complete audit record\./i),
    ).toBeInTheDocument();
    expect(mockDeleteUser).not.toHaveBeenCalled();

    const confirmBtn = screen.getByRole('button', { name: 'Archive invitation' });
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(mockDeleteUser).toHaveBeenCalledWith(invitedUser.id);
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Invited Person invitation archived.');
  });

  it('retains the record and shows retryable alert on archive conflict/error', async () => {
    const user = userEvent.setup();
    mockDeleteUser.mockRejectedValueOnce({ statusCode: 409, message: 'Account state changed; cannot archive.' });
    renderAt(`/users?user=${invitedUser.id}`);

    await user.click(await screen.findByRole('button', { name: 'Archive invitation' }));
    await user.click(screen.getByRole('button', { name: 'Archive invitation' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Account state changed; cannot archive.');
    expect(screen.getByRole('button', { name: 'Recheck eligibility' })).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Invited Person' })).toBeInTheDocument();
  });

  it('shows inline email error when inviting an archived email and allows retry with a different email', async () => {
    const user = userEvent.setup();
    const archivedMsg =
      'This email belongs to an archived invitation. Archiving retains account identity and history, and re-invitation is not supported through normal create.';
    mockInviteUser
      .mockRejectedValueOnce(
        new ApiError(
          409,
          archivedMsg,
          { code: 'USER_EMAIL_ARCHIVED', message: archivedMsg, fields: { email: [archivedMsg] } },
          { code: 'USER_EMAIL_ARCHIVED', fields: { email: [archivedMsg] } },
        ),
      )
      .mockResolvedValueOnce({ id: 'usr-new-1' });

    renderAt('/users?drawer=invite');

    const nameInput = await screen.findByLabelText(/Name/i);
    const emailInput = screen.getByLabelText(/Email/i);
    await user.type(nameInput, 'Retry Person');
    await user.type(emailInput, 'archived@example.test');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    expect(await screen.findByText(archivedMsg)).toBeInTheDocument();
    expect(emailInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('dialog', { name: 'Invite user' })).toBeInTheDocument();

    await user.clear(emailInput);
    await user.type(emailInput, 'fresh@example.test');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));

    await waitFor(() => {
      expect(mockInviteUser).toHaveBeenLastCalledWith({
        displayName: 'Retry Person',
        email: 'fresh@example.test',
      });
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Invitation sent to fresh@example.test.');
  });
});
