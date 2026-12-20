import type { LightweightReadinessSummary } from '@recruitflow/contracts';
/**
 * M2 adapters: Manager team work + reassign (Figma M02 / M06).
 *
 * Preferred: GET /team/work (coming, CoS) → TeamWorkApi below. When it is absent (404/405/501) we compose existing endpoints:
 * - GET /users/assignable                         → the people list, always (#21 B2-16: any signed-in user, the caller's own reports)
 * - GET /applications?primaryRecruiterId=:id      → each report's files (B5 list: stage, followUpDate, gates[], interview, positionTitle, vacancyBranchName)
 * - GET /offers?status=Pending Approval           → offers waiting on the Manager's decision (B7: the owner's manager decides)
 * Reassign is B7 (#15, feat/b7-manager-decision):
 * - POST /files/reassign {applicationIds? | fromUserId?, toUserId, reason} → {batchId, toUserId, moved[{applicationId, fromUserId}], unchanged[]}
 *   Codes: REASSIGN_ADMIN_FORBIDDEN 403, REASSIGN_NOT_MANAGER, REASSIGN_TARGET_INELIGIBLE, REASSIGN_FILE_CLOSED 409,
 *   REASSIGN_CONFLICT 409, REASSIGN_REASON_REQUIRED, REASSIGN_SCOPE, REASSIGN_FILE_NOT_FOUND. All-or-nothing.
 *   Jobs are not reassigned by B7 (files only); "Whole job" = that report's open files on the job.
 * The Manager's own pending scorecards come from GET /me/work (B4 items of type "scorecard").
 * Reassign reasons: GET /master-data/catalog/reassign-reasons when present (coming), free text otherwise.
 * Team work never shows pay: every read goes through stripPay().
 */
import { getApi, postApi } from '../../api/client';
import { stripPay } from './paySafety';
import { domainError } from './gates';
import { serverFormErrors } from '../forms/serverErrors';
import { blockingGate, cairoToday, isRedactedJob, type CardInterview, type FileGate, type JobDetail, type JobStatus, type JobWorkQueueItem, type RedactedJob } from './jobs';
import { fetchAllPages } from './paged';
import { fetchPeople, type Person } from './requisitions';
import { fetchMyWorkApi, type WorkItem } from './myWork';
import { splitPersonIdentity } from '../userIdentity';

const enc = encodeURIComponent;
const list = <T,>(r: T[] | { data: T[] } | null | undefined): T[] => (Array.isArray(r) ? r : r?.data ?? []);
export const CLOSED_STAGES = ['Joined', 'Rejected', 'Withdrawn'] as const;
/** Open-file count at which a recruiter card displays a subtle High capacity warning chip. */
export const CAPACITY_WARNING_THRESHOLD = 10;

export interface RawTeamApp {
  id: string; applicationCode: string; vacancyId: string; stage: string; primaryRecruiterId?: string | null;
  followUpDate?: string | null; positionTitle?: string | null; vacancyBranchName?: string | null; vacancyLocation?: string | null;
  candidate?: { firstName?: string; lastName?: string } | null; gates?: FileGate[]; interview?: CardInterview | null; updatedAt?: string;
  lastActivityAt?: string | null; lastActivityLabel?: string | null;
  readiness?: LightweightReadinessSummary;
}
export interface TeamFile {
  id: string; code: string; candidate: string; vacancyId: string; job: string; site: string | null; stage: string; followUpDate: string | null;
  gates?: FileGate[]; interview?: CardInterview | null; updatedAt?: string; lastActivityAt?: string | null; lastActivityLabel?: string | null;
  readiness?: LightweightReadinessSummary;
}
export type TaskTone = 'overdue' | 'today' | 'week' | 'waiting' | null;
export type TaskKind = 'followup-overdue' | 'gate' | 'offer' | 'followup' | 'interview' | 'next';
export interface TeamTask { fileId: string; kind: TaskKind; title: string; meta: string; tone: TaskTone; blockerLabel?: string }
export interface ReportWork { person: Person; files: TeamFile[]; tasks: TeamTask[]; open: number; overdue: number }
export interface WaitingOffer { offerId: string; versionId: string; versionNumber: number; applicationId: string; candidate: string; job: string; ownerName: string | null; submittedAt: string | null }
export interface WaitingScorecard { interviewId: string; applicationId: string | null; candidate: string; job: string | null; dueAt: string | null; overdue: boolean }
export interface TeamWork { reports: ReportWork[] | null; waiting: WaitingOffer[]; scorecards: WaitingScorecard[]; source: 'team-work' | 'composed' }
export interface TeamWorkloadRank { name: string; overdueCount: number; openCount: number; interviewsCount: number | null }

export function compareTeamWorkload(a: TeamWorkloadRank, b: TeamWorkloadRank): number {
  return b.overdueCount - a.overdueCount
    || b.openCount - a.openCount
    || (b.interviewsCount ?? -1) - (a.interviewsCount ?? -1)
    || a.name.localeCompare(b.name);
}

/** Typed adapter for the coming GET /team/work (shape from FRONTEND_GAP M2; every field optional so a partial server works). */
export interface TeamWorkApi {
  waitingOnYou?: Array<{
    type: 'offer' | 'scorecard' | string; offerId?: string; versionId?: string; versionNumber?: number; applicationId?: string;
    candidateName?: string; positionTitle?: string; ownerName?: string | null; submittedAt?: string | null; interviewId?: string; dueAt?: string | null;
  }>;
  reports: Array<{ user: { id: string; displayName?: string; name?: string; roleName?: string | null }; files: RawTeamApp[]; open?: number; overdue?: number }>;
}

const toFile = (a: RawTeamApp): TeamFile => {
  const effectiveUpdatedAt = a.lastActivityAt && (!a.updatedAt || a.lastActivityAt > a.updatedAt) ? a.lastActivityAt : a.updatedAt;
  return {
    id: a.id, code: a.applicationCode, vacancyId: a.vacancyId, stage: a.stage, followUpDate: a.followUpDate?.slice(0, 10) ?? null,
    candidate: `${a.candidate?.firstName ?? ''} ${a.candidate?.lastName ?? ''}`.trim() || a.applicationCode,
    job: a.positionTitle ?? 'Job', site: a.vacancyBranchName ?? a.vacancyLocation ?? null, gates: a.gates, updatedAt: effectiveUpdatedAt,
    lastActivityAt: a.lastActivityAt ?? null, lastActivityLabel: a.lastActivityLabel ?? null,
    readiness: a.readiness,
    // Missing `interview` is unknown. An explicit null means this file has no scheduled interview.
    interview: a.interview === undefined ? undefined : a.interview,
  };
};

/** Sunday–Saturday week containing `today` (YYYY-MM-DD), using the calendar date (Cairo dates are already calendar days). */
export function cairoWeekBounds(today = cairoToday()): { start: string; end: string } {
  const noon = new Date(`${today}T12:00:00Z`);
  const start = new Date(noon);
  start.setUTCDate(start.getUTCDate() - noon.getUTCDay());
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

/**
 * Interviews on these files whose start falls in the current Cairo week.
 * Returns null when any file omitted `interview` (unknown — do not show 0).
 * An explicit null interview is a known “none”.
 */
export function interviewsThisWeekCount(
  files: ReadonlyArray<{ interview?: { startAt: string } | null }>,
  today = cairoToday(),
): number | null {
  if (files.some((file) => file.interview === undefined)) return null;
  const { start, end } = cairoWeekBounds(today);
  return files.filter((file) => {
    const at = file.interview?.startAt;
    if (!at) return false;
    const day = cairoToday(new Date(at));
    return day >= start && day <= end;
  }).length;
}

const GATE_TASK: Record<string, string> = { 'screen-note': 'Screen note missing', scorecard: 'Scorecard missing', 'offer-accepted': 'Offer not accepted yet', 'joining-checks': 'Joining checks open' };
const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const cairoDay = (iso: string) => cairoToday(new Date(iso));
const dayNumber = (day: string) => {
  const [year, month, date] = day.split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, date) / 86_400_000);
};

function taskAge(f: TeamFile, today: string): string | null {
  if (f.followUpDate && f.followUpDate < today) {
    const days = Math.max(1, dayNumber(today) - dayNumber(f.followUpDate));
    return `${days}d overdue`;
  }
  if (!f.updatedAt) return null;
  const days = dayNumber(today) - dayNumber(cairoDay(f.updatedAt));
  return days > 0 ? `${days}d since update` : null;
}

/** One task per file, most urgent first: overdue follow-up › blocked gate › offer waiting › follow-up today › interview › next step. */
export function taskFor(f: TeamFile, today = cairoToday()): TeamTask {
  const meta = [f.job, f.site, taskAge(f, today)].filter(Boolean).join(' · ');
  if (f.readiness) {
    const r = f.readiness;
    const isOverdue = Boolean(r.overdue || (f.followUpDate && f.followUpDate < today));
    const blocker = r.blockingReasons[0];
    if (blocker) {
      return {
        fileId: f.id,
        kind: 'gate',
        title: `${r.nextAction.label || blocker} — ${f.candidate}`,
        meta,
        tone: isOverdue ? 'overdue' : r.pendingApproval ? 'waiting' : 'today',
        blockerLabel: blocker,
      };
    }
    if (isOverdue) {
      return { fileId: f.id, kind: 'followup-overdue', title: `${r.nextAction.label || 'Follow-up overdue'} — ${f.candidate}`, meta, tone: 'overdue' };
    }
    if (r.pendingApproval) {
      return { fileId: f.id, kind: 'offer', title: `${r.nextAction.label || 'Waiting approval'} — ${f.candidate}`, meta, tone: 'waiting' };
    }
    if (r.nextAction?.label) {
      return {
        fileId: f.id,
        kind: 'next',
        title: `${r.nextAction.label} — ${f.candidate}`,
        meta,
        tone: f.followUpDate === today ? 'today' : f.followUpDate && f.followUpDate <= addDays(today, 7) ? 'week' : null,
      };
    }
  }
  if (f.followUpDate && f.followUpDate < today) return { fileId: f.id, kind: 'followup-overdue', title: `Follow-up overdue — ${f.candidate}`, meta, tone: 'overdue' };
  const g = blockingGate({ stage: f.stage as never, gates: f.gates, interview: f.interview ?? undefined });
  if (g) return { fileId: f.id, kind: 'gate', title: `${GATE_TASK[g.gate] ?? 'Gate open'} — ${f.candidate}`, meta, tone: 'overdue', blockerLabel: GATE_TASK[g.gate] ?? 'Gate open' };
  if (f.stage === 'Offer') return { fileId: f.id, kind: 'offer', title: `Offer in progress — ${f.candidate}`, meta, tone: 'waiting' };
  if (f.followUpDate === today) return { fileId: f.id, kind: 'followup', title: `Follow up — ${f.candidate}`, meta, tone: 'today' };
  if (f.interview?.when === 'next') {
    const d = cairoDay(f.interview.startAt);
    return { fileId: f.id, kind: 'interview', title: `Interview — ${f.candidate}`, meta, tone: d === today ? 'today' : d <= addDays(today, 7) ? 'week' : null };
  }
  return { fileId: f.id, kind: 'next', title: `${f.stage} — ${f.candidate}`, meta, tone: f.followUpDate && f.followUpDate <= addDays(today, 7) ? 'week' : null };
}
const RANK: Record<string, number> = { overdue: 0, today: 1, waiting: 2, week: 3, null: 4 };

export async function fetchReportFiles(personId: string): Promise<TeamFile[]> {
  const first = await getApi<RawTeamApp[] | { data?: RawTeamApp[]; total?: number; meta?: { total?: number } }>(
    `/applications?${new URLSearchParams({ primaryRecruiterId: personId, pageSize: '100' })}`,
  );
  const firstRows = Array.isArray(first) ? first : (first?.data ?? []);
  const allRows: RawTeamApp[] = [...firstRows];
  if (!Array.isArray(first)) {
    const total = first?.total ?? first?.meta?.total;
    for (let page = 2; page <= 5 && firstRows.length === 100 && (typeof total !== 'number' || allRows.length < total); page += 1) {
      const next = await getApi<RawTeamApp[] | { data?: RawTeamApp[] }>(
        `/applications?${new URLSearchParams({ primaryRecruiterId: personId, page: String(page), pageSize: '100' })}`,
      );
      const nextRows = Array.isArray(next) ? next : (next?.data ?? []);
      allRows.push(...nextRows);
      if (nextRows.length < 100) break;
    }
  }
  const rows = stripPay(allRows);
  // Defence-in-depth: only this person's open files, whatever the filter returned.
  return rows.filter((a) => (a.primaryRecruiterId ?? personId) === personId && !(CLOSED_STAGES as readonly string[]).includes(a.stage)).map(toFile);
}

type RawOffer = { id: string; applicationId: string; candidateName?: string; positionTitle?: string; status: string; currentVersionId?: string | null;
  currentVersion?: { id: string; versionNumber: number; status?: string; createdAt?: string } | null; versions?: Array<{ id: string; versionNumber: number; status?: string; createdAt?: string }> };
/** Offers in Pending Approval on my reports' files (the Manager decides, B7). */
export async function fetchWaitingOffers(owners: Map<string, string>): Promise<WaitingOffer[]> {
  let rows: RawOffer[];
  try { rows = list(stripPay(await getApi<RawOffer[] | { data: RawOffer[] }>(`/offers?${new URLSearchParams({ status: 'Pending Approval', pageSize: '100' })}`))); } catch { return []; }
  return rows.filter((o) => o.status === 'Pending Approval' && owners.has(o.applicationId)).map((o) => {
    const v = o.currentVersion ?? o.versions?.find((x) => x.id === o.currentVersionId) ?? [...(o.versions ?? [])].sort((a, b) => b.versionNumber - a.versionNumber)[0];
    return { offerId: o.id, versionId: v?.id ?? '', versionNumber: v?.versionNumber ?? 1, applicationId: o.applicationId, candidate: o.candidateName ?? 'Candidate', job: o.positionTitle ?? 'Job', ownerName: owners.get(o.applicationId) ?? null, submittedAt: v?.createdAt ?? null };
  }).filter((w) => w.versionId);
}

const NOT_THERE = new Set([404, 405, 501]);
function buildReport(person: Person, files: TeamFile[], today: string, server?: { open?: number; overdue?: number }): ReportWork {
  const tasks = files.map((f) => taskFor(f, today)).sort((a, b) => RANK[String(a.tone)] - RANK[String(b.tone)]);
  return { person, files, tasks, open: server?.open ?? files.length, overdue: server?.overdue ?? files.filter((f) => f.followUpDate && f.followUpDate < today).length };
}
/** My own scorecards still to submit (I interviewed), from /me/work. Never fatal. */
export async function fetchMyScorecards(): Promise<WaitingScorecard[]> {
  try {
    const w = await fetchMyWorkApi('today');
    const items: Array<WorkItem & { _overdue?: boolean }> = [...w.overdue.map((i) => ({ ...i, _overdue: true })), ...w.dueToday];
    const seen = new Set<string>();
    return items.filter((i) => i.type === 'scorecard' && !seen.has(i.entity.id) && seen.add(i.entity.id)).map((i) => ({
      interviewId: i.entity.id, applicationId: i.applicationId ?? null, candidate: i.candidate?.name ?? i.title, job: i.reason || null, dueAt: i.dueAt, overdue: !!i._overdue,
    }));
  } catch { return []; }
}

export async function fetchTeamWork(): Promise<TeamWork> {
  const today = cairoToday();
  const [api, people] = await Promise.all([
    getApi<TeamWorkApi>('/team/work').then((raw) => stripPay(raw)).catch((e) => {
      if (!NOT_THERE.has((e as { statusCode?: number })?.statusCode ?? 0)) throw e;
      return null;
    }),
    fetchPeople(),
  ]);
  if (api && Array.isArray(api.reports)) {
    // #21 (B2-16): the people list is GET /users/assignable (any signed-in user, the caller's own reports), so a
    // report with no open files still has a row and is a reassign target. /team/work supplies each person's files.
    const byId = new Map(api.reports.map((r) => [r.user.id, r]));
    const roster: Person[] = people ?? api.reports.map((r) => {
      const identity = splitPersonIdentity(r.user.displayName ?? r.user.name ?? 'Unnamed', r.user.roleName);
      return { id: r.user.id, name: identity.displayName, detail: identity.jobTitle ?? undefined };
    });
    const reports = roster.map((person) => {
      const r = byId.get(person.id);
      return buildReport({ ...person, detail: person.detail ?? r?.user.roleName ?? undefined },
        (r?.files ?? []).filter((a) => !(CLOSED_STAGES as readonly string[]).includes(a.stage)).map(toFile), today, r);
    }).sort((a, b) => a.person.name.localeCompare(b.person.name));
    const items = api.waitingOnYou ?? [];
    const waiting = items.filter((w) => w.type === 'offer' && w.offerId && w.versionId).map((w) => ({
      offerId: w.offerId!, versionId: w.versionId!, versionNumber: w.versionNumber ?? 1, applicationId: w.applicationId ?? '', candidate: w.candidateName ?? 'Candidate', job: w.positionTitle ?? 'Job', ownerName: w.ownerName ?? null, submittedAt: w.submittedAt ?? null,
    }));
    const serverCards = items.filter((w) => w.type === 'scorecard' && w.interviewId).map((w) => ({
      interviewId: w.interviewId!, applicationId: w.applicationId ?? null, candidate: w.candidateName ?? 'Candidate', job: w.positionTitle ?? null, dueAt: w.dueAt ?? null, overdue: !!w.dueAt && w.dueAt.slice(0, 10) < today,
    }));
    return { reports, waiting, scorecards: serverCards.length ? serverCards : await fetchMyScorecards(), source: 'team-work' };
  }
  if (!people) return { reports: null, waiting: [], scorecards: await fetchMyScorecards(), source: 'composed' };
  const reports = await Promise.all([...people].sort((a, b) => a.name.localeCompare(b.name)).map(async (person) => buildReport(person, await fetchReportFiles(person.id), today)));
  const owners = new Map<string, string>();
  for (const r of reports) for (const f of r.files) owners.set(f.id, r.person.name);
  const [waiting, scorecards] = await Promise.all([fetchWaitingOffers(owners), fetchMyScorecards()]);
  return { reports, waiting, scorecards, source: 'composed' };
}

/** Reassign reasons from master data when the list exists (coming); null → free text. Active names only. */
export async function fetchReassignReasons(): Promise<string[] | null> {
  try {
    const r = await getApi<Array<{ name?: string; status?: string }> | { data: Array<{ name?: string; status?: string }> }>('/master-data/catalog/reassign-reasons');
    const names = list(r).filter((x) => x.name?.trim() && (x.status ?? 'Active') === 'Active').map((x) => x.name!.trim());
    return names.length ? names : null;
  } catch { return null; }
}

/** = ReassignFilesDto: reason is a reassign-reasons list value; "Other" sends the free text in `note` (REASON_REQUIRED if < 3). */
export type ReassignBody = ({ applicationIds: string[] } | { fromUserId: string }) & { toUserId: string; reason: string; note?: string };
export interface ReassignResult { batchId: string; toUserId: string; moved: Array<{ applicationId: string; fromUserId: string | null }>; unchanged: string[] }
export const reassignFiles = (body: ReassignBody) => postApi<ReassignResult>('/files/reassign', body);

const REASSIGN_TEXT: Record<string, { field?: 'to' | 'reason' | 'what'; text: string }> = {
  REASSIGN_ADMIN_FORBIDDEN: { text: 'Administrators cannot reassign files.' },
  REASSIGN_NOT_MANAGER: { field: 'what', text: 'You can only move files owned by your direct reports.' },
  REASSIGN_TARGET_INELIGIBLE: { field: 'to', text: 'That person cannot own files (inactive or an administrator).' },
  /** #23 603d44d: 400 {field:'toUserId'}: a manager can only hand files to someone in their own tree. */
  REASSIGN_TARGET_NOT_IN_TEAM: { field: 'to', text: 'Pick someone from your own team (your reports and their reports).' },
  REASSIGN_FILE_CLOSED: { field: 'what', text: 'A closed file (Joined, Rejected or Withdrawn) cannot move. Nothing was moved.' },
  REASSIGN_CONFLICT: { text: 'A file changed while reassigning; nothing was moved. Reload and try again.' },
  REASSIGN_REASON_REQUIRED: { field: 'reason', text: 'A reason is required.' },
  REASSIGN_SCOPE: { field: 'what', text: 'Pick a file, a job or a person to move.' },
  REASSIGN_FILE_NOT_FOUND: { field: 'what', text: 'That file no longer exists or is not visible to you.' },
  REASON_NOT_IN_LIST: { field: 'reason', text: 'Pick a reason from the Reassign reasons list.' },
  REASON_REQUIRED: { field: 'reason', text: '"Other" needs a short note (at least 3 characters).' },
};
/** Codes first (B7 passes them through), else the server message. */
export function reassignError(e: unknown): { field?: 'to' | 'reason' | 'what'; text: string; code?: string } {
  // #23: a 400's field/fields name the body path (toUserId, reason, applicationIds…): put it on that input.
  const f = serverFormErrors(e);
  const API: Record<string, 'to' | 'reason' | 'what'> = { toUserId: 'to', reason: 'reason', note: 'reason', applicationIds: 'what', fromUserId: 'what' };
  const hit = Object.keys(f.byField).find((k) => API[k.split('.')[0]]);
  if (hit) return { field: API[hit.split('.')[0]], text: f.byField[hit], ...(f.code ? { code: f.code } : {}) };
  const d = domainError(e);
  if (d && REASSIGN_TEXT[d.code]) return { ...REASSIGN_TEXT[d.code], code: d.code };
  const x = e as { statusCode?: number; message?: string } | null;
  if (x?.statusCode === 403) return { text: 'You do not have permission to reassign these files.' };
  return { text: x?.message || 'Something went wrong. Try again.' };
}

export const fileHref = (id: string) => `/applications/${enc(id)}`;

/**
 * B2F-6: the jobs your reports own, so the owner's manager can hold or close them from Team work
 * (#23 B2R-1: owner or owner's manager; hold/close reasons from master data; "Other" needs a note).
 * Source: GET /vacancies/work-queue (paged ≤ 100), which shows an HM their reports' jobs unredacted.
 */
export interface TeamJob { id: string; code: string; title: string; site: string | null; status: JobStatus; ownerId: string; ownerName: string | null; holdUntil: string | null; filled: number; target: number }
const OPEN_JOB: ReadonlySet<string> = new Set(['Open', 'Partially Filled', 'On Hold']);
function toTeamJob(r: JobWorkQueueItem, ownerId: string): TeamJob {
  return { id: r.id, code: r.code, title: r.title, site: r.branch?.name ?? null, status: r.status, ownerId, ownerName: r.owner?.displayName ?? null, holdUntil: r.holdUntil ?? null, filled: r.headcount?.joined ?? 0, target: r.headcount?.approved ?? 0 };
}

/** Jobs owned by the reporting line, including filled and closed. Redacted rows are omitted. */
export async function fetchManagedJobs(reportIds: ReadonlySet<string>): Promise<TeamJob[]> {
  const rows = stripPay(await fetchAllPages<JobWorkQueueItem | RedactedJob>('/vacancies/work-queue'));
  const out: TeamJob[] = [];
  for (const r of rows) {
    if (isRedactedJob(r)) continue;
    const ownerId = r.owner?.id;
    if (!ownerId || !reportIds.has(ownerId)) continue;
    out.push(toTeamJob(r, ownerId));
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

export async function fetchTeamJobs(reportIds: ReadonlySet<string>): Promise<TeamJob[]> {
  return (await fetchManagedJobs(reportIds)).filter((job) => OPEN_JOB.has(job.status));
}
/** The JobDetail subset JobStatusDrawer reads. */
export const teamJobDetail = (j: TeamJob): JobDetail => ({
  id: j.id, vacancyCode: j.code, status: j.status, title: j.title, branch: j.site ? { id: '', name: j.site } : null,
  approvedHeadcount: j.target, joinedHeadcount: j.filled, targetStartDate: null, holdUntil: j.holdUntil,
});
