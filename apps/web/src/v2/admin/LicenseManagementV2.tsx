import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, ShieldCheck, UserCheck, Users } from 'lucide-react';
import { ButtonV2, EmptyStateV2, PaginationBarV2, SkeletonV2, StatusChip } from '../../components/v2';
import { InputV2 } from '../../components/v2/Field';
import { getApi } from '../../api/client';
import { useCachedResource } from '../api/useCachedResource';
import { usePaginatedView } from '../api/usePaginatedView';
import { AdminWorkspaceHeader } from './AdminWorkspaceHeader';
import { PROVISIONAL_ROLE_SEATS, isSeat, type Seat } from '../seat';
import '../styles/v2-layout.css';
import './admin.css';

interface UserSeatRow {
  id: string;
  displayName: string;
  email: string;
  seat: Seat;
  roles: string[];
  status: string;
  hasDirectReports: boolean;
}

interface UserSeatWire {
  id: string;
  displayName?: string | null;
  name?: string | null;
  email?: string | null;
  roles?: Array<string | { code?: string; name?: string }>;
  seat?: string | null;
  directReportCount?: number;
  hasDirectReports?: boolean;
  status?: string;
}

export function LicenseManagementV2() {
  const [params, setParams] = useSearchParams();
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState(1);

  const search = params.get('q') || '';
  const seatFilter = params.get('seat') || '';

  const updateParams = (patch: Record<string, string | null>) => {
    setPage(1);
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next);
  };

  const usersRes = useCachedResource<UserSeatRow[]>({
    key: 'admin:license-seats',
    attempt,
    fetcher: async () => {
      const rawUsers = await getApi<UserSeatWire[] | { data?: UserSeatWire[] }>('/users');
      const list = Array.isArray(rawUsers) ? rawUsers : Array.isArray(rawUsers?.data) ? rawUsers.data : null;
      if (!list) throw new Error('The user directory returned an invalid list.');
      return list.map((u: UserSeatWire) => {
        const roles = Array.isArray(u.roles)
          ? u.roles.map((role) => typeof role === 'string' ? role : role.code ?? role.name ?? '').filter(Boolean)
          : [];
        const hasReports = Boolean(u.directReportCount || u.hasDirectReports);
        const rank: Record<Seat, number> = { employee: 0, manager: 1, admin: 2 };
        const fromRoles = roles.reduce<Seat>((acc, code) => {
          const mapped = PROVISIONAL_ROLE_SEATS[code.toUpperCase()];
          return mapped && rank[mapped] > rank[acc] ? mapped : acc;
        }, 'employee');
        let seat: Seat = fromRoles;
        if (isSeat(u.seat)) {
          const explicit = String(u.seat).toLowerCase() as Seat;
          if (rank[explicit] > rank[seat]) seat = explicit;
        }
        if (roles.some((r) => r.toUpperCase() === 'ADMIN')) seat = 'admin';
        else if (seat === 'employee' && hasReports) seat = 'manager';

        return {
          id: u.id,
          displayName: u.displayName || u.name || 'User',
          email: u.email || '',
          seat,
          roles,
          status: u.status || 'Unknown',
          hasDirectReports: hasReports,
        };
      });
    },
  });

  const loading = usersRes.kind === 'loading';
  const error = usersRes.kind === 'error'
    ? (usersRes.error instanceof Error ? usersRes.error.message : 'Could not load user seat assignments.')
    : null;
  const users = useMemo(() => (usersRes.kind === 'ready' ? usersRes.data : []), [usersRes]);

  const filteredUsers = useMemo(() => users.filter((u) => {
    if (seatFilter && u.seat !== seatFilter) return false;
    if (search) {
      const q = search.toLowerCase();
      if (!u.displayName.toLowerCase().includes(q) && !u.email.toLowerCase().includes(q)) return false;
    }
    return true;
  }), [users, seatFilter, search]);

  const pager = usePaginatedView({
    items: filteredUsers,
    page,
    cacheKeyPrefix: `admin:license-seats:s=${seatFilter}:q=${search.trim().toLowerCase()}`,
  });

  const activeCounts = {
    employee: users.filter((u) => u.seat === 'employee' && u.status === 'Active').length,
    manager: users.filter((u) => u.seat === 'manager' && u.status === 'Active').length,
    admin: users.filter((u) => u.seat === 'admin' && u.status === 'Active').length,
  };

  return (
    <div className="rf2-jobs rf2-admin">
      <AdminWorkspaceHeader
        group="Users & Access"
        title="User seats & access"
        subtitle="Review actual user assignments. Licensed capacity is not reported by the user directory."
      />

      {error ? (
        <div className="rf2-admin-error" role="alert">
          <AlertTriangle aria-hidden="true" />
          <span>{error}</span>
          <ButtonV2 kind="secondary" size="sm" onClick={() => setAttempt((n) => n + 1)}>Retry</ButtonV2>
        </div>
      ) : null}

      <p className="rf2-inline-note" role="note">
        V2 is the signed-in interface. This page does not turn V1 back on.
        Counts reflect active user records, not purchased seats or a verified licensing limit.
      </p>
      <div className="rf2-admin-seat-grid" aria-label="Active users by workspace">
        {(['employee', 'manager', 'admin'] as const).map((seat) => {
          const Icon = seat === 'admin' ? ShieldCheck : seat === 'manager' ? UserCheck : Users;
          const tone = seat === 'admin' ? 'warning' : seat === 'manager' ? 'success' : 'info';
          return (
            <div key={seat} className="rf2-admin-seat-card">
              <div className="rf2-row-between">
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span className="rf2-admin-kpi__icon" data-tone={tone} aria-hidden="true"><Icon /></span>
                  <div>
                    <h3 className="rf2-admin-seat-card__title">
                      {seat.charAt(0).toUpperCase() + seat.slice(1)} workspace
                    </h3>
                    <span className="rf2-admin-seat-card__quota">
                      {loading ? 'Loading users…' : error ? 'Unavailable' : `${activeCounts[seat]} active user${activeCounts[seat] === 1 ? '' : 's'}`}
                    </span>
                  </div>
                </div>
                <StatusChip tone="neutral" label="V2 interface" />
              </div>
            </div>
          );
        })}
      </div>

      <div className="rf2-admin-filterbar rf2-team__toolbar">
        <div className="rf2-row-between" style={{ width: '100%', gap: '1rem', flexWrap: 'wrap' }}>
          <div className="rf2-tabs" role="tablist" aria-label="Seat filters">
            <button
              type="button"
              className="rf2-tab"
              role="tab"
              aria-selected={!seatFilter}
              onClick={() => updateParams({ seat: null })}
            >
              All Seats
              <span className="rf2-tab__count">{users.length}</span>
            </button>
            <button
              type="button"
              className="rf2-tab"
              role="tab"
              aria-selected={seatFilter === 'employee'}
              onClick={() => updateParams({ seat: 'employee' })}
            >
              Employees
              <span className="rf2-tab__count">{activeCounts.employee}</span>
            </button>
            <button
              type="button"
              className="rf2-tab"
              role="tab"
              aria-selected={seatFilter === 'manager'}
              onClick={() => updateParams({ seat: 'manager' })}
            >
              Managers
              <span className="rf2-tab__count">{activeCounts.manager}</span>
            </button>
            <button
              type="button"
              className="rf2-tab"
              role="tab"
              aria-selected={seatFilter === 'admin'}
              onClick={() => updateParams({ seat: 'admin' })}
            >
              Admins
              <span className="rf2-tab__count">{activeCounts.admin}</span>
            </button>
          </div>

          <div style={{ flex: '1 1 260px', minWidth: 'min(100%, 260px)', maxWidth: 360 }}>
            <InputV2
              label="Search users"
              fieldClassName="rf2-jobs__search rf2-sr-label"
              placeholder="Search user name or email…"
              value={search}
              onChange={(e) => updateParams({ q: e.target.value || null })}
            />
          </div>
        </div>
      </div>

      <section className="rf2-panel rf2-admin__card">
        {loading ? <SkeletonV2 lines={6} label="Loading users and seat assignments…" /> : null}

        {!loading && !error && filteredUsers.length === 0 ? (
          <EmptyStateV2
            title="No users found"
            body={users.length === 0 ? 'No active users in organization.' : 'No users match the search criteria.'}
          />
        ) : null}

        {!loading && !error && filteredUsers.length > 0 ? (
          <>
            <div className="rf2-jscroll">
              <table className="rf2-jtable" aria-label="User seat allocations">
                <thead>
                  <tr>
                    <th scope="col">User</th>
                    <th scope="col">Email</th>
                    <th scope="col">Assigned Seat</th>
                    <th scope="col">Assigned Roles</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {pager.pageRows.map((u) => {
                    return (
                      <tr key={u.id}>
                        <td>
                          <strong className="font-semibold">{u.displayName}</strong>
                        </td>
                        <td>
                          <span className="rf2-ink-muted">{u.email}</span>
                        </td>
                        <td>
                          <span className="rf2-chip rf2-chip--neutral">
                            {u.seat.charAt(0).toUpperCase() + u.seat.slice(1)}
                          </span>
                        </td>
                        <td>
                          <span className="text-xs">{u.roles.join(', ') || 'Recruiter'}</span>
                        </td>
                        <td>
                          <StatusChip
                            tone={u.status === 'Active' ? 'success' : 'neutral'}
                            label={u.status}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <PaginationBarV2
              ariaLabel="User seat allocations pagination"
              itemLabel="users"
              page={pager.safePage}
              pageCount={pager.pageCount}
              start={pager.start}
              end={pager.end}
              total={pager.total}
              onPageChange={setPage}
            />
          </>
        ) : null}
      </section>
    </div>
  );
}
