/**
 * A1 Users + reporting tree (Admin seat). Mirrors contracts UserRecord (#21 B9 base):
 *   GET /users · PATCH /users/:id {status | managerId} · POST /users/invitations.
 * Deactivate via PATCH {status:'Inactive'}; ADM-07 DELETE /users/:id is now accepted.
 * B2 #6 owner block: 409 USER_OWNS_OPEN_WORK {counts:{openApplicationsPrimary, openApplicationsTaskOwner, openJobsPrimary, openRequisitions}}.
 * Reassign offered from that 409 (B2-9, CoS): Admin file moves go through the B9 override ONLY:
 *   POST /admin/overrides/file-reassign = ReassignFilesDto {fromUserId:<the user leaving>, toUserId, reason (reassign-reasons value), note? ("Other")}.
 *   (B9 file.reassign via B7; the generic POST /admin/overrides answers OVERRIDE_NOT_ALLOWED for file.reassign.) Audited as ADMIN_OVERRIDE.
 *   Codes: REASSIGN_TARGET_INELIGIBLE, REASSIGN_FILE_CLOSED, REASSIGN_CONFLICT, REASSIGN_REASON_REQUIRED, REASON_NOT_IN_LIST, REASON_REQUIRED, 403.
 */
import type { UserSessionRecord } from '@recruitflow/contracts';
import { deleteApi, getApi, patchApi, postApi } from '../../api/client';
import { domainError } from '../api/gates';
import { fetchAllPages } from '../api/paged';
import { PROVISIONAL_ROLE_SEATS, SEAT_LABEL, isSeat, type Seat } from '../seat';

export interface AdminUser {
  id: string; email: string; displayName: string; jobTitle?: string | null; status: string; managerId: string | null;
  roles: Array<{ id: string; code: string; name: string }>; lastLoginAt: string | null;
  /** True when the account must pick a new password on next sign-in (admin-created or admin-reset). Contracts UserRecord.mustChangePassword. */
  mustChangePassword?: boolean;
  /** B10 may send the seat per user; else derived from role codes (provisional table). */
  seat?: string | null; branchId?: string | null; branchName?: string | null; branch?: { id: string; name: string } | null; site?: string | null;
}
export interface AdminUserUpdate {
  displayName?: string;
  jobTitle?: string | null;
  managerId?: string | null;
  branchId?: string | null;
  status?: 'Active' | 'Inactive';
  roleIds?: string[];
  mustChangePassword?: boolean;
}
/**
 * Admin-created user (POST /users). Matches contracts CreateUserInput:
 * `roles` are role codes, `roleIds` are role ids — send at most one.
 */
export interface AdminCreateUserInput {
  email: string;
  displayName: string;
  jobTitle?: string | null;
  password: string;
  roles?: string[];
  roleIds?: string[];
  managerId?: string | null;
  branchId?: string | null;
  mustChangePassword?: boolean;
}
/** Admin password reset for one user (POST /users/:id/password). Matches contracts AdminChangeUserPasswordInput. */
export interface AdminChangeUserPasswordInput {
  password: string;
  requireChangeOnNextLogin?: boolean;
}
const RANK: Record<Seat, number> = { employee: 0, manager: 1, admin: 2 };
export function seatOf(u: Pick<AdminUser, 'roles' | 'seat'>): Seat {
  if (isSeat(u.seat)) return String(u.seat).toLowerCase() as Seat;
  return (u.roles ?? []).reduce<Seat>((s, r) => { const m = PROVISIONAL_ROLE_SEATS[r.code?.toUpperCase()]; return m && RANK[m] > RANK[s] ? m : s; }, 'employee');
}
export const seatLabel = (u: AdminUser) => SEAT_LABEL[seatOf(u)];
/** Sub-line: "Employee · Recruiter-onshore" (job title, else the first non-seat role name). */
export const subLine = (u: AdminUser) => [seatLabel(u), u.jobTitle || u.roles.find((r) => !['ADMINISTRATOR'].includes(r.code))?.name].filter(Boolean).join(' · ');
export const isActive = (u: AdminUser) => u.status === 'Active';
export const statusTone = (s: string) => (s === 'Active' ? 'success' : s === 'Invited' || s === 'Pending' ? 'info' : 'neutral') as 'success' | 'info' | 'neutral';

export async function fetchUsers(): Promise<AdminUser[]> {
  return (await fetchAllPages<AdminUser>('/users?directory=1')).map((u) => ({
    ...u,
    roles: u.roles ?? [],
    managerId: u.managerId ?? null,
    branchName: u.branchName || u.branch?.name || null,
  }));
}
export const updateUser = (id: string, update: AdminUserUpdate) => patchApi<AdminUser>(`/users/${encodeURIComponent(id)}`, update);
export const setStatus = (id: string, status: 'Active' | 'Inactive') => updateUser(id, { status });
export const setManager = (id: string, managerId: string | null) => updateUser(id, { managerId });
export const inviteUser = (body: { email: string; displayName: string; roleIds?: string[] }) => postApi<{ id: string }>('/users/invitations', body);
/** Admin creates a user with a temporary password (POST /users). */
export const createUser = (input: AdminCreateUserInput) => postApi<AdminUser>('/users', input);
/** Admin sets a user's password (POST /users/:id/password). */
export const adminChangePassword = (userId: string, input: AdminChangeUserPasswordInput) =>
  postApi<{ id: string; message?: string }>(`/users/${encodeURIComponent(userId)}/password`, input);

/** ADM-07 (Option A): archive eligibility for unused invited accounts. */
export interface DeleteEligibility {
  eligible: boolean;
  reason?: string;
}
export const fetchDeleteEligibility = (userId: string) =>
  getApi<DeleteEligibility>(`/users/${encodeURIComponent(userId)}/delete-eligibility`);
/** ADM-07 (Option A): archive an eligible unused invited account (cancels pending link, keeps audit history). */
export const deleteUser = (userId: string) =>
  deleteApi<void>(`/users/${encodeURIComponent(userId)}`, { confirmUserId: userId });

/** ADM-08: tracked active session record (GET /users/:id/sessions). Never carries raw tokens. */
export type AdminUserSession = UserSessionRecord;
/** ADM-08: list tracked sessions for one user (GET /users/:id/sessions). */
export const fetchUserSessions = (userId: string) =>
  getApi<AdminUserSession[]>(`/users/${encodeURIComponent(userId)}/sessions`);
/** ADM-08: revoke one tracked session for a user (DELETE /users/:id/sessions/:sessionId). */
export const revokeUserSession = (userId: string, sessionId: string) =>
  deleteApi<void>(`/users/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(sessionId)}`);
/** ADM-08: revoke all tracked sessions for a user (DELETE /users/:id/sessions). */
export const revokeAllUserSessions = (userId: string) =>
  deleteApi<void>(`/users/${encodeURIComponent(userId)}/sessions`);

export interface OwnedWork { openApplicationsPrimary: number; openApplicationsTaskOwner: number; openJobsPrimary: number; openRequisitions: number; countsUnknown?: boolean }
/**
 * USER_OWNS_OPEN_WORK → counts. B2-9: until the normalizer passes the code and counts through, the wire carries
 * 409 {code:'CONFLICT', message:'This user still owns open work…'}; that still opens the reassign path, with countsUnknown.
 */
export function ownedWork(e: unknown): OwnedWork | null {
  const d = domainError(e);
  const x = e as { statusCode?: number; message?: string; counts?: Partial<OwnedWork>; details?: { counts?: Partial<OwnedWork> } };
  const legacy = x?.statusCode === 409 && /owns open work/i.test(x.message ?? '');
  if (d?.code !== 'USER_OWNS_OPEN_WORK' && !legacy) return null;
  const raw = x.counts ?? x.details?.counts;
  const c = raw ?? {};
  return { openApplicationsPrimary: c.openApplicationsPrimary ?? 0, openApplicationsTaskOwner: c.openApplicationsTaskOwner ?? 0, openJobsPrimary: c.openJobsPrimary ?? 0, openRequisitions: c.openRequisitions ?? 0, ...(raw ? {} : { countsUnknown: true }) };
}

/** Reporting tree: roots = no manager (or manager not in the list); children sorted by name; cycles cut. */
export interface TreeNode { user: AdminUser; children: TreeNode[]; depth: number }
export function buildTree(users: AdminUser[]): TreeNode[] {
  const byId = new Map(users.map((u) => [u.id, u]));
  const kids = new Map<string, AdminUser[]>();
  for (const u of users) if (u.managerId && byId.has(u.managerId) && u.managerId !== u.id) kids.set(u.managerId, [...(kids.get(u.managerId) ?? []), u]);
  const name = (a: AdminUser, b: AdminUser) => a.displayName.localeCompare(b.displayName);
  const seen = new Set<string>();
  const grow = (u: AdminUser, depth: number): TreeNode => { seen.add(u.id); return { user: u, depth, children: (kids.get(u.id) ?? []).filter((c) => !seen.has(c.id)).sort(name).map((c) => grow(c, depth + 1)) }; };
  const roots = users.filter((u) => !u.managerId || !byId.has(u.managerId)).sort(name).map((u) => grow(u, 0));
  // Anything left is in a cycle: show it at the top so it can be fixed.
  for (const u of users.filter((x) => !seen.has(x.id)).sort(name)) if (!seen.has(u.id)) roots.push(grow(u, 0));
  return roots;
}
export const flatten = (nodes: TreeNode[]): TreeNode[] => nodes.flatMap((n) => [n, ...flatten(n.children)]);

/** Flatten hierarchy forest into BFS level rows (Level 1, Level 2, ...) for visual chart layout. */
export function flattenLevels(forest: TreeNode[]): TreeNode[][] {
  const levels: TreeNode[][] = [];
  const seen = new Set<string>();
  let current = forest.filter((node) => {
    if (seen.has(node.user.id)) return false;
    seen.add(node.user.id);
    return true;
  });
  while (current.length > 0) {
    levels.push(current);
    const next: TreeNode[] = [];
    for (const node of current) {
      for (const child of node.children) {
        if (!seen.has(child.user.id)) {
          seen.add(child.user.id);
          next.push(child);
        }
      }
    }
    current = next;
  }
  return levels;
}
/** Would `managerId` sit under `userId`? (picking a descendant would make a loop) */
export function isDescendant(users: AdminUser[], userId: string, managerId: string): boolean {
  const byId = new Map(users.map((u) => [u.id, u]));
  let cur = byId.get(managerId); const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) { if (cur.id === userId) return true; seen.add(cur.id); cur = cur.managerId ? byId.get(cur.managerId) : undefined; }
  return false;
}

/** B2-9: the Admin moves a leaving user's open files via the B9 override (never /files/reassign). */
export const OVERRIDE_REASON_MIN = 10;
export const overrideReassign = (fromUserId: string, toUserId: string, reason: string, note?: string) =>
  postApi<unknown>('/admin/overrides/file-reassign', { fromUserId, toUserId, reason, ...(note?.trim() ? { note: note.trim() } : {}) });
