import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UsersV2 } from './UsersV2';
import type * as UsersApi from './usersApi';
import type { AdminUser, AdminUserSession } from './usersApi';

const refreshUser = vi.fn<() => Promise<void>>();
const mockAuthState = {
  user: {
    id: 'admin-1',
    organizationId: 'org-1',
    roles: [{ code: 'ADMINISTRATOR' }],
  } as { id: string; organizationId?: string; roles: Array<{ code: string } | string> } | null,
  refreshUser,
};

const fetchUsers = vi.fn<() => Promise<AdminUser[]>>();
const fetchOptions = vi.fn<() => Promise<Array<{ id: string; name: string; status: string }>>>();
const fetchUserSessions = vi.fn<(userId: string) => Promise<AdminUserSession[]>>();
const revokeUserSession = vi.fn<(userId: string, sessionId: string) => Promise<void>>();
const revokeAllUserSessions = vi.fn<(userId: string) => Promise<void>>();
const fetchDeleteEligibility = vi.fn();

vi.mock('../../auth/AuthContext', () => ({
  useOptionalAuth: () => mockAuthState,
}));

vi.mock('./configApi', () => ({
  fetchOptions: () => fetchOptions(),
}));

vi.mock('./usersApi', async () => {
  const actual = await vi.importActual<typeof UsersApi>('./usersApi');
  return {
    ...actual,
    fetchUsers: () => fetchUsers(),
    fetchUserSessions: (userId: string) => fetchUserSessions(userId),
    revokeUserSession: (userId: string, sessionId: string) => revokeUserSession(userId, sessionId),
    revokeAllUserSessions: (userId: string) => revokeAllUserSessions(userId),
    fetchDeleteEligibility: (...args: unknown[]) => fetchDeleteEligibility(...args),
  };
});

const ADMIN_USER: AdminUser = {
  id: 'admin-1',
  email: 'admin@example.com',
  displayName: 'Ada Admin',
  status: 'Active',
  managerId: null,
  roles: [{ id: 'r-admin', code: 'ADMINISTRATOR', name: 'Administrator' }],
  lastLoginAt: '2026-12-23T10:00:00.000Z',
};

const TARGET_USER: AdminUser = {
  id: 'user-2',
  email: 'sam@example.com',
  displayName: 'Sam Recruiter',
  status: 'Active',
  managerId: 'admin-1',
  roles: [{ id: 'r-rec', code: 'RECRUITER', name: 'Recruiter' }],
  lastLoginAt: '2026-12-23T09:00:00.000Z',
};

const SESSIONS: AdminUserSession[] = [
  {
    id: 'sess-alpha-internal',
    deviceLabel: 'Chrome on Windows',
    createdAt: '2026-12-20T08:00:00.000Z',
    lastActiveAt: '2026-12-23T11:30:00.000Z',
    expiresAt: '2026-12-30T08:00:00.000Z',
  },
  {
    id: 'sess-beta-internal',
    deviceLabel: 'Safari on iPhone',
    createdAt: '2026-12-21T09:15:00.000Z',
    lastActiveAt: '2026-12-23T12:00:00.000Z',
    expiresAt: '2026-12-31T09:15:00.000Z',
  },
];

function renderUsers(initialEntry = '/admin/users') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/admin/users" element={<UsersV2 />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('UsersV2 ADM-08 sessions drawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState.user = {
      id: 'admin-1',
      organizationId: 'org-1',
      roles: [{ code: 'ADMINISTRATOR' }],
    };
    fetchUsers.mockResolvedValue([ADMIN_USER, TARGET_USER]);
    fetchOptions.mockResolvedValue([]);
    fetchUserSessions.mockResolvedValue(SESSIONS);
    revokeUserSession.mockResolvedValue(undefined);
    revokeAllUserSessions.mockResolvedValue(undefined);
    refreshUser.mockResolvedValue(undefined);
    fetchDeleteEligibility.mockResolvedValue({ eligible: false });
  });

  it('hides Sessions entry and blocks deep-link drawer for non-ADMINISTRATOR users', async () => {
    mockAuthState.user = {
      id: 'mgr-1',
      organizationId: 'org-1',
      roles: [{ code: 'MANAGER' }],
    };

    renderUsers('/admin/users?user=user-2&drawer=sessions');

    const drawer = await screen.findByRole('dialog', { name: 'Sam Recruiter' });
    expect(within(drawer).getByText('Sam Recruiter')).toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: 'Sessions' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: /Sessions · Sam Recruiter/i })).not.toBeInTheDocument();
    expect(fetchUserSessions).not.toHaveBeenCalled();
  });

  it('opens Sessions drawer for ADMINISTRATOR, hides raw session IDs, and revokes one after confirmation', async () => {
    const user = userEvent.setup();
    renderUsers('/admin/users?user=user-2');

    const sessionsBtn = await screen.findByRole('button', { name: 'Sessions' });
    await user.click(sessionsBtn);

    const sessionsList = await screen.findByRole('list', { name: /Active sessions for Sam Recruiter/i });
    expect(within(sessionsList).getByText('Chrome on Windows')).toBeInTheDocument();
    expect(within(sessionsList).getByText('Safari on iPhone')).toBeInTheDocument();
    expect(screen.queryByText(/sess-alpha-internal/i)).not.toBeInTheDocument();
    expect(screen.getByText(/signs out tracked sessions listed here and signs out any older sessions/i)).toBeInTheDocument();
    expect(screen.getAllByText('Last recorded login or refresh').length).toBeGreaterThan(0);

    let resolveRevoke!: () => void;
    revokeUserSession.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveRevoke = resolve; }),
    );

    await user.click(within(sessionsList).getByRole('button', { name: /Revoke Chrome on Windows for Sam Recruiter/i }));
    const confirmGroup = within(sessionsList).getByRole('group', { name: /Confirm revoking session for Sam Recruiter/i });
    expect(confirmGroup).toHaveTextContent('Sam Recruiter');
    expect(confirmGroup).toHaveTextContent('Chrome on Windows');

    await user.click(within(confirmGroup).getByRole('button', { name: 'Confirm revoke' }));

    // No optimistic removal while pending
    expect(revokeUserSession).toHaveBeenCalledWith('user-2', 'sess-alpha-internal');
    expect(within(sessionsList).getByText('Chrome on Windows', { selector: 'p' })).toBeInTheDocument();

    fetchUserSessions.mockResolvedValueOnce([SESSIONS[1]]);
    resolveRevoke();

    await waitFor(() => {
      expect(fetchUserSessions).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText(/revoked for Sam Recruiter/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(within(sessionsList).queryByText('Chrome on Windows')).not.toBeInTheDocument();
    });
  });

  it('warns on self revoke-all and invokes revokeAllUserSessions and refreshUser after confirmation', async () => {
    const user = userEvent.setup();
    renderUsers('/admin/users?user=admin-1&drawer=sessions');

    expect(await screen.findByText(/This is your own account/i)).toBeInTheDocument();
    expect(screen.getByText(/sign you out and require you to sign in again/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Revoke all sessions' }));
    const confirmGroup = screen.getByRole('group', { name: /Confirm revoking all sessions for Ada Admin/i });
    expect(confirmGroup).toHaveTextContent('Ada Admin');

    await user.click(within(confirmGroup).getByRole('button', { name: 'Confirm revoke all' }));

    await waitFor(() => {
      expect(revokeAllUserSessions).toHaveBeenCalledWith('admin-1');
      expect(refreshUser).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/All sessions revoked/i)).toBeInTheDocument();
  });

  it('shows error alert with retry and keeps sessions visible when revoke fails', async () => {
    const user = userEvent.setup();
    revokeUserSession.mockRejectedValueOnce(new Error('Network failure'));
    renderUsers('/admin/users?user=user-2&drawer=sessions');

    const sessionsList = await screen.findByRole('list', { name: /Active sessions for Sam Recruiter/i });
    expect(within(sessionsList).getByText('Chrome on Windows')).toBeInTheDocument();
    await user.click(within(sessionsList).getByRole('button', { name: /Revoke Chrome on Windows for Sam Recruiter/i }));
    await user.click(within(sessionsList).getByRole('button', { name: 'Confirm revoke' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Network failure');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(within(sessionsList).getByText('Chrome on Windows', { selector: 'p' })).toBeInTheDocument();
  });
});
