import { bannerError, fieldError, serverFormErrors } from '../forms/serverErrors';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Archive, ArrowRight, ChevronRight, CircleCheck, Copy, Info, KeyRound, MonitorSmartphone, Network, RotateCw, Search, ShieldCheck, UserMinus, UserPlus, UserCheck, Users, TriangleAlert } from 'lucide-react';
import { ButtonV2, DangerConfirmButton, DiscardChangesDialog, DrawerV2, EmptyStateV2, InputV2, PaginationBarV2, SelectV2, SkeletonV2, StatusChip, TextareaV2 } from '../../components/v2';
import { useUserDraftNavigation } from './useUserDraftNavigation';
import { PasswordStrengthMeter } from '../../components/auth/PasswordStrengthMeter';
import { evaluateStrongPassword, generateStrongPassword } from '../../auth/passwordPolicy';
import { SEAT_LABEL, SEATS, type Seat } from '../seat';
import { domainError } from '../api/gates';
import { override403Text } from './overrideErrors';
import { fetchReassignReasons, reassignError } from '../api/teamWork';
import { fetchOptions, type CatalogValue } from './configApi';
import { fetchRoles, roleSeat, type AdminRole } from './rolesApi';
import { getInitials } from '../userIdentity';
import { useOptionalAuth } from '../../auth/AuthContext';
import {
  adminChangePassword, createUser, deleteUser, fetchDeleteEligibility, fetchUserSessions, fetchUsers, inviteUser, isActive, isDescendant, ownedWork, revokeAllUserSessions, revokeUserSession, seatOf, setStatus, statusTone, updateUser,
  type AdminUser, type AdminUserSession, type DeleteEligibility, type OwnedWork,
  overrideReassign,
} from './usersApi';
import { AdminWorkspaceHeader } from './AdminWorkspaceHeader';
import { ReportingTreeV2 } from './ReportingTreeV2';
import { useCachedResource } from '../api/useCachedResource';
import { DEFAULT_PAGE_SIZE, usePaginatedView } from '../api/usePaginatedView';
import '../styles/v2-layout.css';
import './admin.css';

const Avatar = ({ name }: { name: string }) => <span className="rf2-avatar rf2-team__avatar" aria-hidden="true">{getInitials(name)}</span>;
/** Branch wins when it is non-empty; otherwise catalog lookup by branchId; otherwise the site; otherwise an em dash. */
function siteOf(u: Pick<AdminUser, 'branchId' | 'branchName' | 'branch' | 'site'>, branchesById?: ReadonlyMap<string, string>): string {
  if (u.branchName) return u.branchName;
  if (u.branch?.name) return u.branch.name;
  if (u.branchId && branchesById?.has(u.branchId)) return branchesById.get(u.branchId)!;
  if (u.site) return u.site;
  return '—';
}
const USER_PAGE_SIZE = DEFAULT_PAGE_SIZE;
const VALID_SEATS = new Set<string>(SEATS);
const parseSeatParam = (value: string | null): 'all' | Seat => (value && VALID_SEATS.has(value) ? (value as Seat) : 'all');
const parsePageParam = (value: string | null): number => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
};
const isAdministratorRole = (auth: ReturnType<typeof useOptionalAuth>) => Boolean(
  auth?.user?.roles?.some((r) => (typeof r === 'string' ? r : r.code)?.toUpperCase() === 'ADMINISTRATOR'),
);
const formatCairoDateTime = (value: string | null | undefined) => (
  value ? new Date(value).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' }) : '—'
);

/** A02 Users (Admin seat). Three seats; deactivate, never delete. */
export function UsersV2() {
  const auth = useOptionalAuth();
  const isAdmin = isAdministratorRole(auth);
  const [params, setParams] = useSearchParams();
  const [attempt, setAttempt] = useState(0);
  const [branchAttempt, setBranchAttempt] = useState(0);
  const q = params.get('q') ?? '';
  const seat = parseSeatParam(params.get('seat'));
  const branchId = params.get('branch') ?? '';
  const status = params.get('status') ?? '';
  const page = parsePageParam(params.get('page'));

  const usersRes = useCachedResource<AdminUser[]>({
    key: 'admin:users',
    attempt,
    fetcher: fetchUsers,
  });
  const branchesRes = useCachedResource<CatalogValue[]>({
    key: 'admin:branches',
    attempt: branchAttempt,
    fetcher: () => fetchOptions('branches'),
  });
  const users = usersRes.kind === 'ready' ? usersRes.data : null;
  const error = usersRes.kind === 'error' ? ((usersRes.error as { message?: string })?.message || 'Something went wrong.') : null;
  const branches = branchesRes.kind === 'ready' ? branchesRes.data : null;
  const branchError = branchesRes.kind === 'error' ? ((branchesRes.error as { message?: string })?.message || 'Could not load branches.') : null;
  const go = (patch: Record<string, string | null>, options?: { replace?: boolean }) => {
    setParams((prev) => {
      const n = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) (v ? n.set(k, v) : n.delete(k));
      return n;
    }, options);
  };
  const byId = useMemo(() => new Map((users ?? []).map((u) => [u.id, u])), [users]);
  const branchesById = useMemo(() => new Map((branches ?? []).map((b) => [b.id, b.name])), [branches]);
  const filteredRows = useMemo(() => (users ?? []).filter((u) =>
    (seat === 'all' || seatOf(u) === seat)
    && (!branchId || u.branchId === branchId || (!u.branchId && branchesById.get(branchId) === siteOf(u, branchesById)))
    && (!status || u.status === status)
    && (!q.trim() || `${u.displayName} ${u.email}`.toLowerCase().includes(q.trim().toLowerCase())))
    .sort((a, b) => Number(b.status !== 'Inactive') - Number(a.status !== 'Inactive') || a.displayName.localeCompare(b.displayName)), [users, q, seat, branchId, branchesById, status]);
  const {
    pageRows: rows,
    safePage: currentPage,
    pageCount,
    total: totalUsers,
    start: firstShown,
    end: lastShown,
  } = usePaginatedView({
    items: filteredRows,
    page,
    pageSize: USER_PAGE_SIZE,
    cacheKeyPrefix: `admin:users:q=${q.trim().toLowerCase()}:seat=${seat}:branch=${branchId}:status=${status}`,
  });
  const open = users?.find((u) => u.id === params.get('user')) ?? null;
  const drawer = params.get('drawer');
  const view = params.get('view') ?? 'directory';
  const [note, setNote] = useState<string | null>(null);
  const done = (m: string) => { setNote(m); go({ user: null, drawer: null, focus: null }); setAttempt((n) => n + 1); };
  const setPage = (nextPage: number) => go({ page: nextPage > 1 ? String(nextPage) : null }, { replace: true });
  const setFilter = (key: 'q' | 'seat' | 'branch' | 'status', value: string | null) => {
    go({ [key]: value, page: null }, { replace: true });
  };
  const activeCount = useMemo(() => (users ?? []).filter(isActive).length, [users]);
  const managerCount = useMemo(() => (users ?? []).filter((u) => isActive(u) && seatOf(u) !== 'employee').length, [users]);
  const assignedLinesCount = useMemo(
    () => (users ?? []).filter((u) => isActive(u) && Boolean(u.managerId && byId.has(u.managerId))).length,
    [users, byId],
  );
  const unassignedUsers = useMemo(
    () => (users ?? []).filter((u) => isActive(u) && seatOf(u) === 'employee' && (!u.managerId || !byId.has(u.managerId))),
    [users, byId],
  );

  const viewSwitcher = (
    <div className="rf2-segmented rf2-users-view-switcher" role="tablist" aria-label="Users workspace view" style={{ alignSelf: 'flex-start' }}>
      <button
        type="button"
        role="tab"
        aria-selected={view !== 'tree'}
        className="rf2-segmented__btn"
        onClick={() => go({ view: null })}
      >
        <Users size={14} aria-hidden="true" />
        <span>User Directory</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === 'tree'}
        className="rf2-segmented__btn"
        onClick={() => go({ view: 'tree' })}
      >
        <Network size={14} aria-hidden="true" />
        <span>Visual Org Chart &amp; Reporting Tree</span>
      </button>
    </div>
  );

  if (view === 'tree') {
    return (
      <div className="rf2-jobs rf2-admin">
        <AdminWorkspaceHeader
          group="Users & Access"
          title="Users & Reporting Hierarchy"
          subtitle="Interactive organizational hierarchy, reporting lines, and manager oversight structure."
        />
        {viewSwitcher}
        <ReportingTreeV2 hideHeader />
      </div>
    );
  }

  if (drawer === 'edit') {
    if (!isAdmin) {
      return (
        <div className="rf2-jobs rf2-admin">
          <DrawerV2 open presentation="page" closeLabel="Back to users" kicker="Edit user" title="Edit user" status="forbidden" onClose={() => go({ user: null, drawer: null })} />
        </div>
      );
    }
    if (error) {
      return (
        <div className="rf2-jobs rf2-admin">
          <DrawerV2 open presentation="page" closeLabel="Back to users" kicker="Edit user" title="Edit user" status="error" errorMessage={error} onRetry={() => setAttempt((n) => n + 1)} onClose={() => go({ user: null, drawer: null })} />
        </div>
      );
    }
    if (!users) {
      return (
        <div className="rf2-jobs rf2-admin">
          <DrawerV2 open presentation="page" closeLabel="Back to users" kicker="Edit user" title="Edit user" status="loading" onClose={() => go({ user: null, drawer: null })} />
        </div>
      );
    }
    if (!open) {
      return (
        <div className="rf2-jobs rf2-admin">
          <DrawerV2 open presentation="page" closeLabel="Back to users" kicker="Edit user" title="User not found" onClose={() => go({ user: null, drawer: null })}>
            <EmptyStateV2 title="User not found" body="The requested user could not be found in this directory." action={<ButtonV2 kind="secondary" onClick={() => go({ user: null, drawer: null })}>Back to users</ButtonV2>} />
          </DrawerV2>
        </div>
      );
    }
    return <div className="rf2-jobs rf2-admin"><UserEditDrawer key={open.id} user={open} users={users} branches={branches} branchError={branchError} onRetryBranches={() => setBranchAttempt((n) => n + 1)} onClose={() => go({ user: null, drawer: null })} onDone={done} onChangePassword={() => go({ user: open.id, drawer: 'password' })} /></div>;
  }
  if (drawer === 'create') {
    if (!isAdmin) {
      return (
        <div className="rf2-jobs rf2-admin">
          <DrawerV2 open presentation="page" closeLabel="Back to users" kicker="Users" title="Create user" status="forbidden" onClose={() => go({ drawer: null })} />
        </div>
      );
    }
    return <div className="rf2-jobs rf2-admin"><CreateUserDrawer users={users ?? []} branches={branches} branchError={branchError} onRetryBranches={() => setBranchAttempt((n) => n + 1)} onClose={() => go({ drawer: null })} onDone={done} /></div>;
  }

  return (
    <div className="rf2-jobs rf2-admin">
      <AdminWorkspaceHeader
        group="Users & Access"
        title="Users"
        subtitle="Manage directory access, reporting lines and account status."
      />
      {viewSwitcher}
      {note ? <p className="rf2-inline-note" data-tone="success" role="status"><CircleCheck aria-hidden="true" /> {note}</p> : null}
      {users ? (
        <ul className="rf2-admin-kpis" aria-label="Directory summary">
          <li className="rf2-admin-kpi">
            <span className="rf2-admin-kpi__icon" aria-hidden="true"><Users /></span>
            <span className="rf2-admin-kpi__copy">
              <span className="rf2-admin-kpi__value">{activeCount}</span>
              <span className="rf2-admin-kpi__label">Active users</span>
              <span className="rf2-admin-kpi__sub">{users.length} total in directory</span>
            </span>
          </li>
          <li className="rf2-admin-kpi">
            <span className="rf2-admin-kpi__icon" data-tone="success" aria-hidden="true"><ShieldCheck /></span>
            <span className="rf2-admin-kpi__copy">
              <span className="rf2-admin-kpi__value">{managerCount}</span>
              <span className="rf2-admin-kpi__label">Managers &amp; admins</span>
              <span className="rf2-admin-kpi__sub">Eligible reporting leads</span>
            </span>
          </li>
          <li className="rf2-admin-kpi rf2-admin-kpi--action">
            <button
              type="button"
              className="rf2-admin-kpi__btn"
              onClick={() => go({ view: 'tree' })}
            >
              <span className="rf2-admin-kpi__icon" aria-hidden="true"><Network /></span>
              <span className="rf2-admin-kpi__copy">
                <span className="rf2-admin-kpi__value">{assignedLinesCount}</span>
                <span className="rf2-admin-kpi__label">Reporting lines</span>
                <span className="rf2-admin-kpi__sub">
                  <span>Open visual org chart</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </span>
              </span>
            </button>
          </li>
          {unassignedUsers.length > 0 ? (
            <li className="rf2-admin-kpi rf2-admin-kpi--action">
              <button
                type="button"
                className="rf2-admin-kpi__btn"
                onClick={() => go({ view: 'tree' })}
              >
                <span className="rf2-admin-kpi__icon" data-tone="warning" aria-hidden="true"><TriangleAlert /></span>
                <span className="rf2-admin-kpi__copy">
                  <span className="rf2-admin-kpi__value" data-tone="warning">{unassignedUsers.length}</span>
                  <span className="rf2-admin-kpi__label">Needs manager</span>
                  <span className="rf2-admin-kpi__sub">
                    <span>Open visual org chart</span>
                    <ChevronRight size={14} aria-hidden="true" />
                  </span>
                </span>
              </button>
            </li>
          ) : (
            <li className="rf2-admin-kpi">
              <span className="rf2-admin-kpi__icon" data-tone="success" aria-hidden="true"><CircleCheck /></span>
              <span className="rf2-admin-kpi__copy">
                <span className="rf2-admin-kpi__value">0</span>
                <span className="rf2-admin-kpi__label">Unassigned</span>
                <span className="rf2-admin-kpi__sub">All employees mapped</span>
              </span>
            </li>
          )}
        </ul>
      ) : null}
      <div className="rf2-admin-filterbar rf2-admin-toolbar rf2-admin-users__toolbar">
        <div className="rf2-admin__filterset">
          <InputV2 label="Search users" fieldClassName="rf2-jobs__search rf2-sr-label" placeholder="Search users" leadingIcon={<Search />} value={q} onChange={(e) => setFilter('q', e.target.value || null)} />
          <SelectV2 label="Role filter" fieldClassName="rf2-sr-label" value={seat} onChange={(e) => { const next = e.target.value as 'all' | Seat; setFilter('seat', next === 'all' ? null : next); }}>
            <option value="all">Role: All</option>
            {SEATS.map((s) => <option key={s} value={s}>Role: {SEAT_LABEL[s]}</option>)}
          </SelectV2>
          <SelectV2 label="Branch filter" fieldClassName="rf2-sr-label" value={branchId} disabled={!branches} onChange={(e) => setFilter('branch', e.target.value || null)}>
            <option value="">Branch: All</option>
            {(branches ?? []).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </SelectV2>
          <SelectV2 label="Status filter" fieldClassName="rf2-sr-label" value={status} onChange={(e) => setFilter('status', e.target.value || null)}>
            <option value="">Status: All</option>
            <option value="Active">Status: Active</option>
            <option value="Invited">Status: Invited</option>
            <option value="Pending">Status: Pending</option>
            <option value="Inactive">Status: Inactive</option>
          </SelectV2>
        </div>
        {isAdmin ? (
          <div className="rf2-admin-toolbar__end">
            <ButtonV2 kind="secondary" icon={<UserPlus />} onClick={() => go({ drawer: 'create' })}>Create user</ButtonV2>
            <ButtonV2 icon={<UserPlus />} onClick={() => go({ drawer: 'invite' })}>Invite user</ButtonV2>
          </div>
        ) : null}
      </div>
      {branchError ? <p className="rf2-form-error rf2-admin-users__option-error" role="alert">{branchError} <ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setBranchAttempt((n) => n + 1)}>Retry branches</ButtonV2></p> : null}
      {!users && !error ? <SkeletonV2 lines={6} label="Loading users…" /> : null}
      {error ? <div role="alert"><EmptyStateV2 title="Could not load users" body={error} action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Try again</ButtonV2>} /></div> : null}
      {users ? (
        <div className="rf2-panel rf2-admin__card">
          <table className="rf2-jtable" aria-label="Users">
            <thead><tr><th scope="col">User</th><th scope="col">Role</th><th scope="col">Reports to</th><th scope="col">Branch</th><th scope="col">Status</th><th scope="col"><span className="rf2-sr-label">Actions</span></th></tr></thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.id} data-inactive={!isActive(u) || undefined}>
                  <th scope="row">
                    <button type="button" className="rf2-admin__person" onClick={() => go({ user: u.id })} aria-label={`Open ${u.displayName}`}>
                      <Avatar name={u.displayName} />
                      <span><span className="rf2-jtable__name">{u.displayName}</span><span className="rf2-jtable__sub">{u.email}</span></span>
                    </button>
                  </th>
                  <td className="rf2-admin__seat">{SEAT_LABEL[seatOf(u)]}{u.roles.length > 1 ? ` · ${u.roles.length} roles` : ''}</td>
                  <td>{u.managerId && byId.has(u.managerId) ? byId.get(u.managerId)?.displayName : isActive(u) && seatOf(u) === 'employee' ? <button type="button" className="rf2-admin-users__orphan rf2-admin-users__orphan-btn" onClick={() => go({ view: 'tree' })} aria-label={`Assign manager for ${u.displayName}`}><TriangleAlert aria-hidden="true" /> Unassigned manager</button> : '—'}</td>
                  <td>{siteOf(u, branchesById)}</td>
                  <td>
                    <span style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                      <StatusChip tone={statusTone(u.status)} label={u.status} />
                      {u.mustChangePassword ? <StatusChip tone="warning" label="Must change password" /> : null}
                    </span>
                  </td>
                  <td>
                    {isAdmin ? (
                      <span className="rf2-admin-users__row-actions">
                        <ButtonV2 kind="secondary" size="sm" aria-label={`Edit ${u.displayName}`} onClick={() => go({ user: u.id, drawer: 'edit' })}>Edit</ButtonV2>
                        <ButtonV2 kind="secondary" size="sm" aria-label={`Change password for ${u.displayName}`} onClick={() => go({ user: u.id, drawer: 'password' })}>Change password</ButtonV2>
                      </span>
                    ) : null}
                  </td>
                </tr>
              ))}
              {rows.length === 0 ? <tr><td colSpan={6}>No users match these filters.</td></tr> : null}
            </tbody>
          </table>
          <PaginationBarV2
            alwaysShow
            ariaLabel="User pagination"
            itemLabel="users"
            page={currentPage}
            pageCount={pageCount}
            start={firstShown}
            end={lastShown}
            total={totalUsers}
            onPageChange={setPage}
          />
        </div>
      ) : null}
      <p className="rf2-inline-note"><ShieldCheck aria-hidden="true" /> Interviewer is not a role. Any user picked as an interviewer can read that candidate’s CV and submit the scorecard, nothing else.</p>
      {open && users && drawer === 'password' ? (
        isAdmin
          ? <ChangePasswordDrawer key={open.id} user={open} onClose={() => go({ user: null, drawer: null })} onDone={done} />
          : <DrawerV2 open kicker="Users" title={`Change password for ${open.displayName}`} status="forbidden" onClose={() => go({ user: null, drawer: null })} />
      ) : null}
      {open && users && drawer === 'sessions' && isAdmin ? <UserSessionsDrawer key={open.id} user={open} onClose={() => go({ user: null, drawer: null })} onBack={() => go({ user: open.id, drawer: null })} /> : null}
      {open && users && drawer !== 'edit' && drawer !== 'password' && !(drawer === 'sessions' && isAdmin) ? <UserDrawer key={open.id} user={open} users={users} onClose={() => go({ user: null, drawer: null })} onDone={done} onChangePassword={() => go({ user: open.id, drawer: 'password' })} onOpenSessions={() => go({ user: open.id, drawer: 'sessions' })} /> : null}
      {drawer === 'invite' ? (
        isAdmin
          ? <InviteDrawer onClose={() => go({ drawer: null })} onDone={done} />
          : <DrawerV2 open kicker="Users" title="Invite user" status="forbidden" onClose={() => go({ drawer: null })} />
      ) : null}
    </div>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export function workSummary(w: OwnedWork): string[] {
  return [
    w.openApplicationsPrimary ? `${plural(w.openApplicationsPrimary, 'open file')} as primary recruiter` : '',
    w.openApplicationsTaskOwner ? `${plural(w.openApplicationsTaskOwner, 'open file')} as task owner` : '',
    w.openJobsPrimary ? `${plural(w.openJobsPrimary, 'open job')} as owner` : '',
    w.openRequisitions ? plural(w.openRequisitions, 'open requisition') : '',
  ].filter(Boolean);
}

/** Multi-role checkboxes shared by the create and edit drawers (same role source: fetchRoles, active first). */
function RoleCheckboxes({
  roles, checkedIds, onToggle, disabled, error, loading = false, emptyMessage = 'No active roles available.',
}: {
  roles: Array<{ role: AdminRole; seat: Seat | null }>;
  checkedIds: string[];
  onToggle: (roleId: string, checked: boolean) => void;
  disabled?: boolean;
  error?: string;
  loading?: boolean;
  emptyMessage?: string;
}) {
  return (
    <fieldset className="rf2-field rf2-admin-user-form__full" style={{ border: 0, margin: 0, padding: 0 }}>
      <legend className="rf2-field__label">Roles</legend>
      {loading ? <p className="rf2-jtable__sub" role="status">Loading roles…</p> : null}
      {!loading && roles.length === 0 ? <p className="rf2-jtable__sub">{emptyMessage}</p> : null}
      {roles.length > 0 ? (
        <span className="rf2-admin-user-form__roles">
          {roles.map(({ role, seat }) => (
            <label key={role.id} className="rf2-check">
              <input
                type="checkbox"
                checked={checkedIds.includes(role.id)}
                disabled={disabled}
                onChange={(event) => onToggle(role.id, event.target.checked)}
              />
              <span>{seat ? `${SEAT_LABEL[seat]} · ` : ''}{role.name}{role.status !== 'Active' ? ' (current)' : ''}</span>
            </label>
          ))}
        </span>
      ) : null}
      {error ? <p className="rf2-form-error" role="alert">{error}</p> : null}
    </fieldset>
  );
}

/** Password field with Generate strong password + Copy + live strength meter, shared by the create and admin-reset drawers. */
function PasswordWithTools({
  id, label, value, email, onChange, error, disabled,
}: {
  id: string;
  label: string;
  value: string;
  email?: string;
  onChange: (value: string) => void;
  error?: string;
  disabled?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [show, setShow] = useState(false);
  const generate = () => { onChange(generateStrongPassword()); setCopied(false); };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <span style={{ display: 'grid', gap: '8px' }}>
      <InputV2
        id={id}
        label={label}
        required
        type={show ? 'text' : 'password'}
        autoComplete="new-password"
        value={value}
        onChange={(event) => { onChange(event.target.value); setCopied(false); }}
        error={error}
        disabled={disabled}
      />
      <span style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
        <ButtonV2 kind="secondary" size="sm" onClick={generate} disabled={disabled}>Generate strong password</ButtonV2>
        <ButtonV2 kind="secondary" size="sm" icon={<Copy />} onClick={() => void copy()} disabled={disabled || !value}>{copied ? 'Copied' : 'Copy'}</ButtonV2>
        <ButtonV2 kind="secondary" size="sm" aria-pressed={show} onClick={() => setShow((current) => !current)} disabled={disabled}>{show ? 'Hide' : 'Show'}</ButtonV2>
      </span>
      {copied ? <p role="status" className="rf2-jtable__sub">Password copied to clipboard.</p> : null}
      <PasswordStrengthMeter password={value} email={email} />
    </span>
  );
}

type UserEditValues = { displayName: string; jobTitle: string; roleIds: string[]; managerId: string; branchId: string; status: string };
function UserEditDrawer({
  user, users, branches, branchError, onRetryBranches, onClose, onDone, onChangePassword,
}: {
  user: AdminUser;
  users: AdminUser[];
  branches: CatalogValue[] | null;
  branchError: string | null;
  onRetryBranches: () => void;
  onClose: () => void;
  onDone: (message: string) => void;
  onChangePassword: () => void;
}) {
  const [roles, setRoles] = useState<AdminRole[] | null>(null);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const [rolesAttempt, setRolesAttempt] = useState(0);
  const [form, setForm] = useState<UserEditValues>({
    displayName: user.displayName,
    jobTitle: user.jobTitle ?? '',
    roleIds: user.roles.map((role) => role.id),
    managerId: user.managerId ?? '',
    branchId: user.branchId ?? '',
    status: user.status,
  });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErrs, setFieldErrs] = useState<Record<string, string>>({});
  const [owned, setOwned] = useState<OwnedWork | null>(null);
  const [moved, setMoved] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setRoles(null);
    setRolesError(null);
    fetchRoles().then((items) => live && setRoles(items)).catch((e: { message?: string }) => live && setRolesError(e?.message || 'Could not load roles.'));
    return () => { live = false; };
  }, [rolesAttempt]);

  const roleOptions = useMemo(() => {
    if (!roles) return [];
    const activeMapped = roles.filter((role) => role.status === 'Active' && roleSeat(role));
    const existing = user.roles
      .filter((userRole) => !activeMapped.some((role) => role.id === userRole.id))
      .map((userRole) => roles.find((role) => role.id === userRole.id) ?? { ...userRole, status: 'Current', permissions: [] });
    const combined = [...activeMapped, ...existing];
    return combined.map((role) => ({ role, seat: roleSeat(role) }));
  }, [roles, user.roles]);
  const originalRoleIds = user.roles.map((role) => role.id);
  const roleReady = roles !== null && roleOptions.length > 0;
  const branchReady = branches !== null && !branchError;
  const initialBranchId = user.branchId ?? '';
  const initialManagerId = user.managerId ?? '';
  const sameRoleIds = form.roleIds.length === originalRoleIds.length && form.roleIds.every((id) => originalRoleIds.includes(id));
  const dirty = form.displayName.trim() !== user.displayName
    || (form.jobTitle.trim() || null) !== (user.jobTitle ?? null)
    || !sameRoleIds
    || form.managerId !== initialManagerId || form.branchId !== initialBranchId || form.status !== user.status;
  const manager = users.find((candidate) => candidate.id === user.managerId) ?? null;
  const managers = users
    .filter((candidate) => candidate.id !== user.id && isActive(candidate) && seatOf(candidate) !== 'employee' && !isDescendant(users, user.id, candidate.id))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const currentManagerUnavailable = !!form.managerId && !managers.some((candidate) => candidate.id === form.managerId);
  const branchOptions = branches ?? [];
  const currentBranch = user.branchId && !branchOptions.some((branch) => branch.id === user.branchId)
    ? [{ id: user.branchId, name: user.branchName || user.site || 'Current branch', status: 'Active' }]
    : [];
  const setValue = (key: keyof UserEditValues) => (value: string | string[]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErr(null);
    setFieldErrs({});
  };
  const { requestClose, requestAction, dialogProps } = useUserDraftNavigation(dirty, busy, onClose, 'Discard your unsaved user changes?');
  const guardedClose = () => {
    if (busyRef.current || busy) return;
    requestClose();
  };
  const save = async () => {
    if (busyRef.current || busy || !roleReady || !branchReady) return;
    const nextErrors: Record<string, string> = {};
    if (!form.displayName.trim()) nextErrors.displayName = 'Enter a name.';
    if (form.roleIds.length === 0) nextErrors.roleIds = 'Pick at least one role.';
    if (Object.keys(nextErrors).length) { setFieldErrs(nextErrors); return; }
    busyRef.current = true;
    setBusy(true);
    setErr(null);
    setFieldErrs({});
    setOwned(null);
    setMoved(null);
    try {
      await updateUser(user.id, {
        ...(form.displayName.trim() !== user.displayName ? { displayName: form.displayName.trim() } : {}),
        ...((form.jobTitle.trim() || null) !== (user.jobTitle ?? null) ? { jobTitle: form.jobTitle.trim() || null } : {}),
        managerId: form.managerId || null,
        branchId: form.branchId || null,
        ...(form.status !== user.status ? { status: form.status as 'Active' | 'Inactive' } : {}),
        roleIds: form.roleIds,
      });
      onDone(`${form.displayName.trim() || user.displayName} updated.`);
    } catch (e) {
      const work = ownedWork(e);
      if (work) {
        setOwned(work);
        return;
      }
      const fields = serverFormErrors(e);
      const mapped = {
        displayName: fieldError(fields, 'displayName'),
        jobTitle: fieldError(fields, 'jobTitle'),
        managerId: fieldError(fields, 'managerId'),
        branchId: fieldError(fields, 'branchId'),
        roleIds: fieldError(fields, 'roleIds') ?? fieldError(fields, 'roleId'),
        status: fieldError(fields, 'status'),
      };
      setFieldErrs(Object.fromEntries(Object.entries(mapped).filter(([, message]) => message)) as Record<string, string>);
      setErr(bannerError(fields, ['displayName', 'jobTitle', 'managerId', 'branchId', 'roleIds', 'roleId', 'status']) || fields.message || (e as { message?: string })?.message || 'Could not save user changes.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const loadStatus = rolesError ? 'error' : roles ? 'ready' : 'loading';
  return (
    <>
    <DrawerV2
      open
      onClose={guardedClose}
      confirmClose={() => !busyRef.current && !busy}
      presentation="page"
      closeLabel="Back to users"
      kicker="Edit user"
      title={`Edit ${user.displayName}`}
      subtitle={user.email}
      status={loadStatus}
      errorMessage={rolesError ?? undefined}
      onRetry={() => setRolesAttempt((current) => current + 1)}
      primaryAction={<ButtonV2 icon={<CircleCheck />} loading={busy} disabled={!dirty || !roleReady || !branchReady || busy || form.roleIds.length === 0 || !form.displayName.trim()} onClick={() => void save()}>Save changes</ButtonV2>}
      secondaryAction={<ButtonV2 kind="secondary" onClick={guardedClose} disabled={busy}>Cancel</ButtonV2>}
    >
      <div className="rf2-admin-user-form">
        <InputV2 label="Display name" required value={form.displayName} onChange={(event) => setValue('displayName')(event.target.value)} error={fieldErrs.displayName} disabled={busy} />
        <InputV2 label="Job title" value={form.jobTitle} onChange={(event) => setValue('jobTitle')(event.target.value)} error={fieldErrs.jobTitle} disabled={busy} />
        <RoleCheckboxes
          roles={roleOptions}
          checkedIds={form.roleIds}
          onToggle={(roleId, checked) => setValue('roleIds')(checked ? [...form.roleIds, roleId] : form.roleIds.filter((id) => id !== roleId))}
          disabled={!roleReady || busy}
          loading={!roles && !rolesError}
          error={fieldErrs.roleIds}
        />
        <SelectV2 label="Reports to" value={form.managerId} onChange={(event) => setValue('managerId')(event.target.value)} error={fieldErrs.managerId} disabled={busy}>
          <option value="">Nobody</option>
          {currentManagerUnavailable ? <option value={form.managerId}>{manager?.displayName ?? 'Current manager unavailable'}</option> : null}
          {managers.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.displayName} · {SEAT_LABEL[seatOf(candidate)]}</option>)}
        </SelectV2>
        <SelectV2 label="Branch" value={form.branchId} onChange={(event) => setValue('branchId')(event.target.value)} error={fieldErrs.branchId} disabled={!branchReady || busy}>
          <option value="">No branch</option>
          {[...currentBranch, ...branchOptions].map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </SelectV2>
        <SelectV2 label="Status" value={form.status} onChange={(event) => setValue('status')(event.target.value)} error={fieldErrs.status} disabled={busy}>
          {!['Active', 'Inactive'].includes(form.status) ? <option value={form.status}>{form.status} (current)</option> : null}
          <option value="Active">Active</option>
          <option value="Inactive">Deactivated</option>
        </SelectV2>
        <div className="rf2-admin-user-form__full">
          {!branches && !branchError ? <p className="rf2-jtable__sub" role="status">Loading branch choices…</p> : null}
          {branchError ? <p className="rf2-form-error" role="alert">{branchError} <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={onRetryBranches}>Retry branches</ButtonV2></p> : null}
          {branches && branches.length === 0 ? <p className="rf2-jtable__sub">No active branches are available. The branch can be left unassigned.</p> : null}
        </div>
        {user.mustChangePassword ? <p className="rf2-inline-note rf2-admin-user-form__full" data-tone="warning" role="status"><TriangleAlert aria-hidden="true" /> This user must change their password on next sign-in.</p> : null}
        <span className="rf2-admin-user-form__full">
          <ButtonV2 kind="secondary" icon={<KeyRound />} onClick={() => requestAction(onChangePassword)} disabled={busy}>Change password</ButtonV2>
        </span>
        {err ? <p className="rf2-form-error rf2-admin-user-form__full" role="alert">{err}</p> : null}
        {owned ? <div className="rf2-admin-user-form__full"><OwnedWorkPanel user={user} users={users} manager={manager} owned={owned} onMoved={(message) => { setOwned(null); setMoved(message.replace('Deactivate again.', 'Save changes again.')); }} /></div> : null}
        {moved ? <p className="rf2-inline-note rf2-admin-user-form__full" data-tone="success" role="status"><CircleCheck aria-hidden="true" /> {moved}</p> : null}
        <p className="rf2-inline-note rf2-admin-user-form__full"><Info aria-hidden="true" /> Deactivation preserves the user’s history. If they own open work, reassign it before saving the status change.</p>
      </div>
    </DrawerV2>
    <DiscardChangesDialog {...dialogProps} />
    </>
  );
}

/** User detail: deactivate (PATCH status) / reactivate; 409 USER_OWNS_OPEN_WORK → counts + reassign offer. */
function UserDrawer({ user, users, onClose, onDone, onChangePassword, onOpenSessions }: { user: AdminUser; users: AdminUser[]; onClose: () => void; onDone: (m: string) => void; onChangePassword: () => void; onOpenSessions: () => void }) {
  const auth = useOptionalAuth();
  const isAdmin = isAdministratorRole(auth);
  const actorId = auth?.user?.id ?? 'anonymous';
  const orgId = (auth?.user as { organizationId?: string; orgId?: string } | undefined)?.organizationId
    ?? (auth?.user as { organizationId?: string; orgId?: string } | undefined)?.orgId
    ?? 'default';
  const eligScopeKey = `${actorId}:${orgId}:${user.id}`;
  const isInvited = user.status === 'Invited';
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [owned, setOwned] = useState<OwnedWork | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const [eligAttempt, setEligAttempt] = useState(0);
  const [elig, setElig] = useState<{ scopeKey: string; status: 'idle' | 'loading' | 'ready' | 'error'; data?: DeleteEligibility; error?: string }>({ scopeKey: eligScopeKey, status: 'idle' });
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const manager = users.find((u) => u.id === user.managerId) ?? null;
  const activeScopeRef = useRef(eligScopeKey);
  activeScopeRef.current = eligScopeKey;
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    setDeleteConfirmOpen(false);
    setDeleteBusy(false);
    setDeleteErr(null);
  }, [eligScopeKey]);

  useEffect(() => {
    if (!isAdmin || !isInvited) {
      setElig({ scopeKey: eligScopeKey, status: 'idle' });
      return;
    }
    let live = true;
    const reqKey = eligScopeKey;
    setElig({ scopeKey: reqKey, status: 'loading' });
    fetchDeleteEligibility(user.id)
      .then((data) => {
        if (live && activeScopeRef.current === reqKey) setElig({ scopeKey: reqKey, status: 'ready', data });
      })
      .catch((e: { message?: string }) => {
        if (live && activeScopeRef.current === reqKey) setElig({ scopeKey: reqKey, status: 'error', error: e?.message || 'Could not check delete eligibility.' });
      });
    return () => { live = false; };
  }, [eligScopeKey, user.id, isAdmin, isInvited, eligAttempt]);

  const change = async (to: 'Active' | 'Inactive') => {
    const reqKey = eligScopeKey;
    setBusy(true); setErr(null);
    try {
      await setStatus(user.id, to);
      if (isMountedRef.current && activeScopeRef.current === reqKey) {
        onDone(to === 'Inactive' ? `${user.displayName} deactivated. History stays.` : `${user.displayName} is active again.`);
      }
    } catch (e) {
      if (!isMountedRef.current || activeScopeRef.current !== reqKey) return;
      const w = ownedWork(e);
      if (w) setOwned(w); else setErr((e as { message?: string })?.message || 'Could not save.');
    } finally {
      if (isMountedRef.current && activeScopeRef.current === reqKey) setBusy(false);
    }
  };
  const confirmDelete = async () => {
    const reqKey = eligScopeKey;
    setDeleteBusy(true);
    setDeleteErr(null);
    try {
      await deleteUser(user.id);
      if (isMountedRef.current && activeScopeRef.current === reqKey) {
        onDone(`${user.displayName} invitation archived.`);
      }
    } catch (e) {
      if (!isMountedRef.current || activeScopeRef.current !== reqKey) return;
      setDeleteErr((e as { message?: string })?.message || 'Could not archive invitation. The account has been retained.');
      setDeleteConfirmOpen(false);
      setEligAttempt((n) => n + 1);
    } finally {
      if (isMountedRef.current && activeScopeRef.current === reqKey) setDeleteBusy(false);
    }
  };
  const active = isActive(user);
  const inactive = user.status === 'Inactive';
  const currentElig = elig.scopeKey === eligScopeKey ? elig : { scopeKey: eligScopeKey, status: 'loading' as const };
  return (
    <DrawerV2 open onClose={onClose} kicker="User" title={user.displayName} subtitle={user.email}
      primaryAction={active
        ? <DangerConfirmButton icon={<UserMinus />} confirmLabel="Confirm deactivate" loading={busy} disabled={busy || deleteBusy || !!owned} onConfirm={() => void change('Inactive')}>Deactivate</DangerConfirmButton>
        : inactive
          ? <ButtonV2 icon={<UserCheck />} loading={busy} disabled={busy || deleteBusy} onClick={() => void change('Active')}>Reactivate</ButtonV2>
          : undefined}
      secondaryAction={<>{isAdmin ? <ButtonV2 kind="secondary" icon={<KeyRound />} onClick={onChangePassword} disabled={busy || deleteBusy}>Change password</ButtonV2> : null}<ButtonV2 kind="secondary" onClick={onClose} disabled={deleteBusy}>Close</ButtonV2></>}>
      <dl className="rf2-decide__facts">
        <dt>Role</dt><dd>{SEAT_LABEL[seatOf(user)]}{user.roles.length ? ` · ${user.roles.map((r) => r.name).join(', ')}` : ''}</dd>
        <dt>Roles</dt><dd>{user.roles.length ? `${user.roles.length} ${user.roles.length === 1 ? 'role' : 'roles'} · ${user.roles.map((r) => r.name).join(', ')}` : '—'}</dd>
        <dt>Password</dt><dd>{user.mustChangePassword ? <StatusChip tone="warning" label="Must change password" /> : 'No change required'}</dd>
        <dt>Reports to</dt><dd>{manager?.displayName ?? '—'}</dd>
        <dt>Status</dt><dd><StatusChip tone={statusTone(user.status)} label={user.status} /></dd>
        <dt>Last sign-in</dt><dd>{user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' }) : 'Never'}</dd>
      </dl>
      {err ? <p className="rf2-form-error" role="alert">{err}</p> : null}
      {owned ? <OwnedWorkPanel user={user} users={users} manager={manager} owned={owned} onMoved={(m) => { setOwned(null); setMoved(m); }} /> : null}
      {moved ? <p className="rf2-inline-note" data-tone="success" role="status"><CircleCheck aria-hidden="true" /> {moved}</p> : null}
      {isAdmin ? (
        <section className="rf2-admin-sessions__entry" aria-label="Active sessions">
          <div className="rf2-admin-sessions__entry-copy">
            <p className="rf2-jtable__name"><MonitorSmartphone aria-hidden="true" /> Active sessions</p>
            <p className="rf2-jtable__sub">View and revoke tracked sessions for {user.displayName}.</p>
          </div>
          <ButtonV2 kind="secondary" size="sm" icon={<MonitorSmartphone />} onClick={onOpenSessions} disabled={busy || deleteBusy}>
            Sessions
          </ButtonV2>
        </section>
      ) : null}
      {isAdmin && isInvited ? (
        <section className="rf2-admin__owned" aria-label="Archive invitation">
          <p className="rf2-jtable__name"><Archive aria-hidden="true" /> Archive invitation</p>
          {deleteErr ? (
            <p className="rf2-form-error" role="alert">
              {deleteErr}{' '}
              <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={() => setEligAttempt((n) => n + 1)} disabled={deleteBusy || currentElig.status === 'loading'}>
                Recheck eligibility
              </ButtonV2>
            </p>
          ) : null}
          {currentElig.status === 'loading' ? (
            <p className="rf2-jtable__sub" role="status">Checking archive eligibility…</p>
          ) : null}
          {currentElig.status === 'error' ? (
            <p className="rf2-form-error" role="alert">
              {currentElig.error}{' '}
              <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={() => setEligAttempt((n) => n + 1)}>
                Retry
              </ButtonV2>
            </p>
          ) : null}
          {currentElig.status === 'ready' && !currentElig.data?.eligible ? (
            <p className="rf2-jtable__sub">
              {currentElig.data?.reason || 'This account is not eligible for invitation archival.'} Deactivate the account instead to preserve history.
            </p>
          ) : null}
          {currentElig.status === 'ready' && currentElig.data?.eligible ? (
            <>
              <p className="rf2-jtable__sub">
                Archive the unused invitation for <strong>{user.displayName}</strong> ({user.email}). The pending link will be cancelled and audit history will be preserved.
              </p>
              {deleteConfirmOpen ? (
                <div style={{ display: 'grid', gap: '8px' }} role="group" aria-label={`Archive unused invitation for ${user.displayName}`}>
                  <p className="rf2-jtable__name" style={{ margin: 0 }}>Archive unused invitation?</p>
                  <p className="rf2-jtable__sub" style={{ margin: 0 }}>
                    This invitation has never been activated. Archiving cancels the pending link and hides the user from active lists while keeping a complete audit record.
                  </p>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <ButtonV2 kind="danger" icon={<Archive />} loading={deleteBusy} disabled={deleteBusy} onClick={() => void confirmDelete()}>
                      Archive invitation
                    </ButtonV2>
                    <ButtonV2 kind="secondary" disabled={deleteBusy} onClick={() => { setDeleteConfirmOpen(false); setDeleteErr(null); }}>
                      Cancel
                    </ButtonV2>
                  </div>
                </div>
              ) : (
                <ButtonV2 kind="danger" icon={<Archive />} disabled={busy || deleteBusy} onClick={() => setDeleteConfirmOpen(true)}>
                  Archive invitation
                </ButtonV2>
              )}
            </>
          ) : null}
        </section>
      ) : null}
      <p className="rf2-inline-note"><Info aria-hidden="true" /> Deactivating keeps every file, note and audit entry. Nothing is deleted.</p>
    </DrawerV2>
  );
}

/** ADM-08: separate admin user Sessions detail drawer (deep link ?user=:id&drawer=sessions). */
function UserSessionsDrawer({ user, onClose, onBack }: { user: AdminUser; onClose: () => void; onBack: () => void }) {
  const auth = useOptionalAuth();
  const isAdmin = isAdministratorRole(auth);
  const actorId = auth?.user?.id ?? 'anonymous';
  const orgId = (auth?.user as { organizationId?: string; orgId?: string } | undefined)?.organizationId
    ?? (auth?.user as { organizationId?: string; orgId?: string } | undefined)?.orgId
    ?? 'default';
  const scopeKey = `${actorId}:${orgId}:${user.id}`;
  const isSelf = Boolean(auth?.user?.id && auth.user.id === user.id);

  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{
    scopeKey: string;
    status: 'loading' | 'ready' | 'error';
    data?: AdminUserSession[];
    error?: string;
  }>({ scopeKey, status: 'loading' });
  const [confirmSessionId, setConfirmSessionId] = useState<string | null>(null);
  const [confirmAllOpen, setConfirmAllOpen] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);

  const activeScopeRef = useRef(scopeKey);
  activeScopeRef.current = scopeKey;
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => { isMountedRef.current = false; };
  }, []);

  useEffect(() => {
    setConfirmSessionId(null);
    setConfirmAllOpen(false);
    setRevokingId(null);
    setRevokingAll(false);
    setActionErr(null);
    setActionNote(null);
  }, [scopeKey]);

  useEffect(() => {
    if (!isAdmin) return;
    let live = true;
    const reqKey = scopeKey;
    setState({ scopeKey: reqKey, status: 'loading' });
    fetchUserSessions(user.id)
      .then((items) => {
        if (live && activeScopeRef.current === reqKey) {
          setState({ scopeKey: reqKey, status: 'ready', data: Array.isArray(items) ? items : [] });
        }
      })
      .catch((e: { message?: string }) => {
        if (live && activeScopeRef.current === reqKey) {
          setState({ scopeKey: reqKey, status: 'error', error: e?.message || 'Could not load sessions.' });
        }
      });
    return () => { live = false; };
  }, [isAdmin, scopeKey, user.id, attempt]);

  if (!isAdmin) return null;

  const current = state.scopeKey === scopeKey ? state : { scopeKey, status: 'loading' as const };
  const sessions = current.status === 'ready' ? (current.data ?? []) : [];
  const busy = Boolean(revokingId) || revokingAll;

  const confirmRevokeOne = async (session: AdminUserSession) => {
    const reqKey = scopeKey;
    const label = session.deviceLabel?.trim() || 'Unknown device';
    setRevokingId(session.id);
    setActionErr(null);
    setActionNote(null);
    try {
      await revokeUserSession(user.id, session.id);
      if (!isMountedRef.current || activeScopeRef.current !== reqKey) return;
      setConfirmSessionId(null);
      setActionNote(`Session "${label}" revoked for ${user.displayName}. Refreshing session list…`);
      setAttempt((n) => n + 1);
    } catch (e) {
      if (!isMountedRef.current || activeScopeRef.current !== reqKey) return;
      setActionErr((e as { message?: string })?.message || `Could not revoke session "${label}" for ${user.displayName}.`);
    } finally {
      if (isMountedRef.current && activeScopeRef.current === reqKey) setRevokingId(null);
    }
  };

  const confirmRevokeAll = async () => {
    const reqKey = scopeKey;
    setRevokingAll(true);
    setActionErr(null);
    setActionNote(null);
    try {
      await revokeAllUserSessions(user.id);
      if (!isMountedRef.current || activeScopeRef.current !== reqKey) return;
      setConfirmAllOpen(false);
      setActionNote(
        isSelf
          ? 'All sessions revoked. You may be signed out and asked to sign in again.'
          : `All sessions revoked for ${user.displayName}. Refreshing session list…`,
      );
      if (isSelf && auth?.refreshUser) {
        try {
          await auth.refreshUser();
        } catch {
          // Existing AuthContext unauthorized listener handles session loss.
        }
      } else {
        setAttempt((n) => n + 1);
      }
    } catch (e) {
      if (!isMountedRef.current || activeScopeRef.current !== reqKey) return;
      setActionErr((e as { message?: string })?.message || `Could not revoke all sessions for ${user.displayName}.`);
    } finally {
      if (isMountedRef.current && activeScopeRef.current === reqKey) setRevokingAll(false);
    }
  };

  return (
    <DrawerV2
      open
      onClose={onClose}
      kicker="User sessions"
      title={`Sessions · ${user.displayName}`}
      subtitle={user.email}
      status={current.status}
      errorMessage={current.error}
      onRetry={() => setAttempt((n) => n + 1)}
      primaryAction={current.status === 'ready' && sessions.length > 0 && !confirmAllOpen ? (
        <ButtonV2 kind="danger" disabled={busy} onClick={() => { setConfirmSessionId(null); setConfirmAllOpen(true); }}>
          Revoke all sessions
        </ButtonV2>
      ) : undefined}
      secondaryAction={(
        <>
          <ButtonV2 kind="secondary" onClick={onBack} disabled={busy}>Back to user</ButtonV2>
          <ButtonV2 kind="secondary" onClick={onClose} disabled={busy}>Close</ButtonV2>
        </>
      )}
    >
      <div className="rf2-admin-sessions">
        {isSelf ? (
          <p className="rf2-inline-note" data-tone="warning" role="note">
            <TriangleAlert aria-hidden="true" /> This is your own account. Revoking all sessions will sign you out and require you to sign in again.
          </p>
        ) : null}
        <p className="rf2-inline-note">
          <Info aria-hidden="true" /> Revoke all signs out tracked sessions listed here and signs out any older sessions as well.
        </p>
        {actionNote ? (
          <p className="rf2-inline-note" data-tone="success" role="status">
            <CircleCheck aria-hidden="true" /> {actionNote}
          </p>
        ) : null}
        {actionErr ? (
          <p className="rf2-form-error" role="alert">
            {actionErr}{' '}
            <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)} disabled={busy}>
              Retry
            </ButtonV2>
          </p>
        ) : null}
        {confirmAllOpen ? (
          <div className="rf2-admin-sessions__confirm" role="group" aria-label={`Confirm revoking all sessions for ${user.displayName}`}>
            <p className="rf2-form-error" style={{ margin: 0 }}>
              Revoke all tracked sessions for <strong>{user.displayName}</strong> ({user.email})?
              {isSelf ? ' You will be signed out and must sign in again.' : ''}
            </p>
            <div className="rf2-admin-sessions__actions">
              <ButtonV2 kind="danger" loading={revokingAll} disabled={busy} onClick={() => void confirmRevokeAll()}>
                Confirm revoke all
              </ButtonV2>
              <ButtonV2 kind="secondary" disabled={busy} onClick={() => setConfirmAllOpen(false)}>
                Cancel
              </ButtonV2>
            </div>
          </div>
        ) : null}
        {current.status === 'loading' ? <SkeletonV2 lines={4} label="Loading sessions…" /> : null}
        {current.status === 'ready' && sessions.length === 0 ? (
          <EmptyStateV2
            title="No active tracked sessions"
            body={`There are no active tracked sessions for ${user.displayName}.`}
            action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Refresh</ButtonV2>}
          />
        ) : null}
        {current.status === 'ready' && sessions.length > 0 ? (
          <ul className="rf2-admin-sessions__list" aria-label={`Active sessions for ${user.displayName}`}>
            {sessions.map((session) => {
              const label = session.deviceLabel?.trim() || 'Unknown device';
              const isConfirming = confirmSessionId === session.id;
              const isRevoking = revokingId === session.id;
              return (
                <li key={session.id} className="rf2-admin-sessions__item">
                  <div className="rf2-admin-sessions__meta">
                    <p className="rf2-jtable__name">{label}</p>
                    <dl className="rf2-admin-sessions__facts">
                      <div><dt>Created</dt><dd>{formatCairoDateTime(session.createdAt)}</dd></div>
                      <div><dt>Last recorded login or refresh</dt><dd>{formatCairoDateTime(session.lastActiveAt)}</dd></div>
                      <div><dt>Expires</dt><dd>{formatCairoDateTime(session.expiresAt)}</dd></div>
                    </dl>
                  </div>
                  {isConfirming ? (
                    <div className="rf2-admin-sessions__confirm" role="group" aria-label={`Confirm revoking session for ${user.displayName}`}>
                      <p className="rf2-form-error" style={{ margin: 0 }}>
                        Revoke session <strong>{label}</strong> for <strong>{user.displayName}</strong> ({user.email})?
                      </p>
                      <div className="rf2-admin-sessions__actions">
                        <ButtonV2 kind="danger" size="sm" loading={isRevoking} disabled={busy} onClick={() => void confirmRevokeOne(session)}>
                          Confirm revoke
                        </ButtonV2>
                        <ButtonV2 kind="secondary" size="sm" disabled={busy} onClick={() => setConfirmSessionId(null)}>
                          Cancel
                        </ButtonV2>
                      </div>
                    </div>
                  ) : (
                    <div className="rf2-admin-sessions__actions">
                      <ButtonV2
                        kind="danger"
                        size="sm"
                        disabled={busy}
                        aria-label={`Revoke ${label} for ${user.displayName}`}
                        onClick={() => { setConfirmAllOpen(false); setConfirmSessionId(session.id); setActionErr(null); }}
                      >
                        Revoke
                      </ButtonV2>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </DrawerV2>
  );
}

function OwnedWorkPanel({ user, users, manager, owned, onMoved }: { user: AdminUser; users: AdminUser[]; manager: AdminUser | null; owned: OwnedWork; onMoved: (m: string) => void }) {
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  // #21: the reason comes from master data 'reassign-reasons' ("Other" + note), same as the manager's Reassign.
  const [reasons, setReasons] = useState<string[] | null>(null);
  useEffect(() => { let live = true; void fetchReassignReasons().then((r) => live && setReasons(r)); return () => { live = false; }; }, []);
  const isOther = !!reasons && /^other$/i.test(reason);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [msg, setMsg] = useState<{ text: string; adminBlocked?: boolean } | null>(null);
  const [fieldErr, setFieldErr] = useState<{ to?: string; reason?: string; note?: string }>({});
  const files = owned.openApplicationsPrimary + owned.openApplicationsTaskOwner;
  const peers = users.filter((u) => u.id !== user.id && isActive(u) && seatOf(u) !== 'admin').sort((a, b) => a.displayName.localeCompare(b.displayName));
  const clear = () => { setMsg(null); setFieldErr({}); };
  const move = async () => {
    if (busyRef.current || busy) return;
    if (!to) return setMsg({ text: 'Pick who takes the files.' });
    if (reasons && !reason) return setFieldErr({ reason: 'Pick a reason.' });
    if (!reasons && reason.trim().length < 3) return setFieldErr({ reason: 'A reason is required (at least 3 characters); it is kept in the audit log.' });
    if (isOther && note.trim().length < 3) return setFieldErr({ note: '"Other" needs a short note (at least 3 characters).' });
    busyRef.current = true;
    setBusy(true); clear();
    try {
      await overrideReassign(user.id, to, reason.trim(), isOther ? note : undefined);
      onMoved(`Files moved to ${users.find((u) => u.id === to)?.displayName ?? 'the new owner'} (admin override, in Audit). Deactivate again.`);
    } catch (e) {
      const d = domainError(e);
      const x = e as { statusCode?: number; message?: string };
      if (d?.code === 'OVERRIDE_NOT_ALLOWED') {
        setMsg({ adminBlocked: true, text: `${x.message || 'This override is not available yet.'} ${manager ? `Meanwhile ${manager.displayName} (their manager) can move them from Team work → Reassign.` : ''}`.trim() });
      } else if (d?.code === 'REASON_REQUIRED' || fieldError(serverFormErrors(e), 'note')) {
        setFieldErr({ note: fieldError(serverFormErrors(e), 'note') ?? '"Other" needs a short note (at least 3 characters).' });
      } else if (x.statusCode === 403 && !d?.code?.startsWith('REASSIGN_')) {
        setMsg({ text: override403Text(e) });
      } else {
        // #23 400 field/fields and the B7 reassign codes share the manager Reassign mapping.
        const r = reassignError(e);
        if (r.field === 'to' || r.field === 'reason') setFieldErr({ [r.field]: r.text });
        else setMsg({ text: r.text });
      }
    } finally { busyRef.current = false; setBusy(false); }
  };
  return (
    <section className="rf2-admin__owned" role="alert" aria-label="Open work blocks deactivation">
      <p className="rf2-jtable__name"><TriangleAlert aria-hidden="true" /> {user.displayName} still owns open work</p>
      {owned.countsUnknown ? <p className="rf2-jtable__sub">The server did not say how much (no counts). Moving all their open files is still possible.</p> : <ul>{workSummary(owned).map((l) => <li key={l}>{l}</li>)}</ul>}
      <p className="rf2-jtable__sub">Move it first, then deactivate. Jobs and requisitions are changed on the job or requisition itself.</p>
      {files > 0 || owned.countsUnknown ? (
        <>
          <SelectV2 label="Move their open files to" value={to} disabled={busy} onChange={(e) => { setTo(e.target.value); clear(); }} error={fieldErr.to}>
            <option value="">Choose a person</option>
            {peers.map((p) => <option key={p.id} value={p.id}>{p.displayName} · {SEAT_LABEL[seatOf(p)]}</option>)}
          </SelectV2>
          {reasons ? (
            <SelectV2 label="Reason (admin override, kept in Audit)" required value={reason} disabled={busy} onChange={(e) => { setReason(e.target.value); clear(); }} error={fieldErr.reason} hint="From the Reassign reasons list in Master data.">
              <option value="">Choose a reason</option>
              {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
            </SelectV2>
          ) : (
            <TextareaV2 label="Reason (admin override, kept in Audit)" required rows={2} value={reason} disabled={busy} onChange={(e) => { setReason(e.target.value); clear(); }} placeholder={`${user.displayName.split(' ')[0]} is leaving`} error={fieldErr.reason} />
          )}
          {isOther ? <TextareaV2 label="Say why" required rows={2} value={note} disabled={busy} onChange={(e) => { setNote(e.target.value); clear(); }} error={fieldErr.note} /> : null}
          {msg ? <p className={msg.adminBlocked ? 'rf2-inline-note' : 'rf2-form-error'}>{msg.adminBlocked ? <Info aria-hidden="true" /> : null}{msg.text}</p> : null}
          <ButtonV2 kind="secondary" icon={<ArrowRight />} loading={busy} disabled={busy} onClick={() => void move()}>{owned.countsUnknown ? 'Reassign all open files' : `Reassign ${plural(files, 'file')}`}</ButtonV2>
          <p className="rf2-jtable__sub">Uses the admin override (file.reassign). Jobs keep their owner.</p>
        </>
      ) : null}
    </section>
  );
}



/** Admin creates a user with a temporary password; "Require password change on first sign-in" is on by default. */
function CreateUserDrawer({
  users, branches, branchError, onRetryBranches, onClose, onDone,
}: {
  users: AdminUser[];
  branches: CatalogValue[] | null;
  branchError: string | null;
  onRetryBranches: () => void;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [roles, setRoles] = useState<AdminRole[] | null>(null);
  const [rolesError, setRolesError] = useState<string | null>(null);
  const [rolesAttempt, setRolesAttempt] = useState(0);
  const [f, setF] = useState({ displayName: '', email: '', jobTitle: '', roleIds: [] as string[], managerId: '', branchId: '', password: '', mustChangePassword: true });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  useEffect(() => {
    let live = true;
    setRoles(null);
    setRolesError(null);
    void fetchRoles()
      .then((r) => { if (live) setRoles(r.filter((x) => x.status === 'Active')); })
      .catch(() => { if (live) setRolesError('Could not load roles.'); });
    return () => { live = false; };
  }, [rolesAttempt]);
  const roleOptions = useMemo(
    () => (roles ?? []).map((role) => ({ role, seat: roleSeat(role) })),
    [roles],
  );
  const managers = useMemo(
    () => users.filter((candidate) => isActive(candidate) && seatOf(candidate) !== 'employee').sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [users],
  );
  const branchOptions = branches ?? [];
  const evaluation = evaluateStrongPassword(f.password, f.email);
  const dirty = Boolean(
    f.displayName
    || f.email
    || f.jobTitle
    || f.roleIds.length > 0
    || f.managerId
    || f.branchId
    || f.password
    || f.mustChangePassword !== true,
  );
  const { requestClose, dialogProps } = useUserDraftNavigation(dirty, busy, onClose, 'Discard your unsaved user draft?');
  const guardedClose = () => {
    if (busyRef.current || busy) return;
    requestClose();
  };
  const submit = async () => {
    if (busyRef.current || busy) return;
    const e: Record<string, string> = {};
    if (!f.displayName.trim()) e.displayName = 'Enter a name.';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) e.email = 'Enter a valid email.';
    if (!evaluation.valid) e.password = `The temporary password must meet every requirement: ${evaluation.unmetLabels.join('; ')}.`;
    if (f.roleIds.length === 0) e.roleIds = 'Pick at least one role.';
    setErrs(e);
    if (Object.keys(e).length) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await createUser({
        email: f.email.trim(),
        displayName: f.displayName.trim(),
        jobTitle: f.jobTitle.trim() || null,
        password: f.password,
        roleIds: f.roleIds,
        managerId: f.managerId || null,
        branchId: f.branchId || null,
        mustChangePassword: f.mustChangePassword,
      });
      onDone(`Created ${f.displayName.trim()}.${f.mustChangePassword ? ' They must change their password on first sign-in.' : ''}`);
    } catch (x) {
      const sf = serverFormErrors(x);
      if (Object.keys(sf.byField).length) {
        const inline = {
          displayName: fieldError(sf, 'displayName'),
          email: fieldError(sf, 'email'),
          jobTitle: fieldError(sf, 'jobTitle'),
          password: fieldError(sf, 'password'),
          roleIds: fieldError(sf, 'roleIds'),
          managerId: fieldError(sf, 'managerId'),
          branchId: fieldError(sf, 'branchId'),
        };
        const banner = bannerError(sf, ['displayName', 'email', 'jobTitle', 'password', 'roleIds', 'managerId', 'branchId']);
        setErrs(Object.fromEntries(Object.entries({ ...inline, ...(banner ? { form: banner } : {}) }).filter(([, v]) => v)) as Record<string, string>);
      } else setErrs({ form: (x as { message?: string })?.message || 'Could not create user.' });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return (
    <>
      <DrawerV2 open onClose={guardedClose} presentation="page" closeLabel="Back to users" confirmClose={() => !busyRef.current && !busy} kicker="Users" title="Create user"
        primaryAction={<ButtonV2 icon={<UserPlus />} loading={busy} disabled={busy} onClick={() => void submit()}>Create user</ButtonV2>}
        secondaryAction={<ButtonV2 kind="secondary" onClick={guardedClose} disabled={busy}>Cancel</ButtonV2>}>
        <div className="rf2-admin-user-form">
          <InputV2 label="Name" required value={f.displayName} disabled={busy} onChange={(e) => setF({ ...f, displayName: e.target.value })} error={errs.displayName} />
          <InputV2 label="Email" required type="email" value={f.email} disabled={busy} onChange={(e) => setF({ ...f, email: e.target.value })} error={errs.email} />
          <InputV2 label="Job title" value={f.jobTitle} disabled={busy} onChange={(e) => setF({ ...f, jobTitle: e.target.value })} error={errs.jobTitle} />
          <SelectV2 label="Reports to" value={f.managerId} onChange={(e) => setF({ ...f, managerId: e.target.value })} error={errs.managerId} disabled={busy}>
            <option value="">Nobody</option>
            {managers.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.displayName} · {SEAT_LABEL[seatOf(candidate)]}</option>)}
          </SelectV2>
          <SelectV2 label="Branch" value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })} error={errs.branchId} disabled={!branches || busy}>
            <option value="">No branch</option>
            {branchOptions.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </SelectV2>
          <div className="rf2-admin-user-form__full">
            {!branches && !branchError ? <p className="rf2-jtable__sub" role="status">Loading branch choices…</p> : null}
            {branchError ? <p className="rf2-form-error" role="alert">{branchError} <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={onRetryBranches}>Retry branches</ButtonV2></p> : null}
          </div>
          {rolesError ? <p className="rf2-form-error rf2-admin-user-form__full" role="alert">{rolesError} <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={() => setRolesAttempt((current) => current + 1)}>Retry roles</ButtonV2></p> : null}
          <RoleCheckboxes
            roles={roleOptions}
            checkedIds={f.roleIds}
            onToggle={(roleId, checked) => setF((current) => ({ ...current, roleIds: checked ? [...current.roleIds, roleId] : current.roleIds.filter((id) => id !== roleId) }))}
            disabled={!roles || busy}
            loading={!roles && !rolesError}
            error={errs.roleIds}
          />
          <div className="rf2-admin-user-form__full">
            <PasswordWithTools
              id="create-user-password"
              label="Temporary password"
              value={f.password}
              email={f.email}
              onChange={(password) => setF((current) => ({ ...current, password }))}
              error={errs.password}
              disabled={busy}
            />
          </div>
          <label className="rf2-check rf2-admin-user-form__full">
            <input
              type="checkbox"
              checked={f.mustChangePassword}
              disabled={busy}
              onChange={(event) => setF((current) => ({ ...current, mustChangePassword: event.target.checked }))}
            />
            <span>Require password change on first sign-in</span>
          </label>
          {errs.form ? <p className="rf2-form-error rf2-admin-user-form__full" role="alert">{errs.form}</p> : null}
          <p className="rf2-inline-note rf2-admin-user-form__full"><Info aria-hidden="true" /> Share the temporary password with the new user over a trusted channel. With the checkbox on, they must replace it before using a workspace.</p>
        </div>
      </DrawerV2>
      <DiscardChangesDialog {...dialogProps} />
    </>
  );
}

/** Admin sets a user's password; "Require password change on next sign-in" is on by default. */
function ChangePasswordDrawer({ user, onClose, onDone }: { user: AdminUser; onClose: () => void; onDone: (m: string) => void }) {
  const [password, setPassword] = useState('');
  const [requireChange, setRequireChange] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const submit = async () => {
    if (busyRef.current || busy) return;
    const evaluation = evaluateStrongPassword(password, user.email);
    if (!evaluation.valid) {
      setErr(`The new password must meet every requirement: ${evaluation.unmetLabels.join('; ')}.`);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setErr(null);
    try {
      await adminChangePassword(user.id, { password, requireChangeOnNextLogin: requireChange });
      onDone(`${user.displayName}'s password was changed.${requireChange ? ' They must change it on next sign-in.' : ''}`);
    } catch (x) {
      const sf = serverFormErrors(x);
      setErr(bannerError(sf, ['password']) || fieldError(sf, 'password') || (x as { message?: string })?.message || 'Could not change the password.');
    } finally { busyRef.current = false; setBusy(false); }
  };
  return (
    <DrawerV2 open onClose={onClose} confirmClose={() => !busyRef.current && !busy} kicker="Users" title={`Change password for ${user.displayName}`} subtitle={user.email}
      primaryAction={<ButtonV2 icon={<KeyRound />} loading={busy} disabled={busy} onClick={() => void submit()}>Change password</ButtonV2>}
      secondaryAction={<ButtonV2 kind="secondary" onClick={onClose} disabled={busy}>Cancel</ButtonV2>}>
      <PasswordWithTools
        id="admin-change-password"
        label="New password"
        value={password}
        email={user.email}
        onChange={(value) => { setPassword(value); setErr(null); }}
        error={err ?? undefined}
        disabled={busy}
      />
      <label className="rf2-check">
        <input
          type="checkbox"
          checked={requireChange}
          disabled={busy}
          onChange={(event) => setRequireChange(event.target.checked)}
        />
        <span>Require password change on next sign-in</span>
      </label>
      <p className="rf2-inline-note"><Info aria-hidden="true" /> The user keeps their current sessions until they sign in again. With the checkbox on, they must replace this password before using a workspace.</p>
    </DrawerV2>
  );
}

function InviteDrawer({ onClose, onDone }: { onClose: () => void; onDone: (m: string) => void }) {
  const [roles, setRoles] = useState<AdminRole[] | null>(null);
  const [f, setF] = useState({ displayName: '', email: '', roleId: '' });
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  useEffect(() => {
    let live = true;
    void fetchRoles().then((r) => { if (live) setRoles(r.filter((x) => x.status === 'Active')); }).catch(() => { if (live) setRoles([]); });
    return () => { live = false; };
  }, []);
  const submit = async () => {
    if (busyRef.current || busy) return;
    const e: Record<string, string> = {};
    if (!f.displayName.trim()) e.displayName = 'Enter a name.';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) e.email = 'Enter a valid email.';
    setErrs(e); if (Object.keys(e).length) return;
    busyRef.current = true;
    setBusy(true);
    try { await inviteUser({ displayName: f.displayName.trim(), email: f.email.trim(), ...(f.roleId ? { roleIds: [f.roleId] } : {}) }); onDone(`Invitation sent to ${f.email.trim()}.`); }
    catch (x) {
      const sf = serverFormErrors(x);
      if (Object.keys(sf.byField).length) {
        const inline = { displayName: fieldError(sf, 'displayName'), email: fieldError(sf, 'email'), role: fieldError(sf, 'roleIds') };
        const banner = bannerError(sf, ['displayName', 'email', 'roleIds']);
        setErrs(Object.fromEntries(Object.entries({ ...inline, ...(banner ? { form: banner } : {}) }).filter(([, v]) => v)) as Record<string, string>);
      } else setErrs({ form: (x as { message?: string })?.message || 'Could not invite.' });
    } finally { busyRef.current = false; setBusy(false); }
  };
  return (
    <DrawerV2 open onClose={onClose} confirmClose={() => !busyRef.current && !busy} kicker="Users" title="Invite user"
      primaryAction={<ButtonV2 icon={<UserPlus />} loading={busy} disabled={busy} onClick={() => void submit()}>Send invitation</ButtonV2>}
      secondaryAction={<ButtonV2 kind="secondary" onClick={onClose} disabled={busy}>Cancel</ButtonV2>}>
      <InputV2 label="Name" required value={f.displayName} disabled={busy} onChange={(e) => setF({ ...f, displayName: e.target.value })} error={errs.displayName} />
      <InputV2 label="Email" required type="email" value={f.email} disabled={busy} onChange={(e) => setF({ ...f, email: e.target.value })} error={errs.email} />
      <SelectV2 label="Role" value={f.roleId} onChange={(e) => setF({ ...f, roleId: e.target.value })} disabled={!roles || busy} error={errs.role}>
        <option value="">Choose later</option>
        {(roles ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
      </SelectV2>
      {errs.form ? <p className="rf2-form-error" role="alert">{errs.form}</p> : null}
    </DrawerV2>
  );
}
