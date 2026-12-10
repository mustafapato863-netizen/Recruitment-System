import { canUseMyInterviews } from '../auth/interviewer';
import { allowedReturn, withReturnTo } from './returnTarget';
import type { Seat } from './seat';

/**
 * B2-17 / B2-18 (Roadmap v2 §1 "A page the seat cannot use is absent", §5, §6, §7):
 * where each v2 seat may go. "/" and the v1 Command Center are never a v2 home; any other
 * path a seat can't use redirects to its v2 equivalent (or the seat's home). The API still
 * guards the data; this is routing only.
 */
export const SEAT_HOME: Record<Seat, string> = { employee: '/my-work', manager: '/team-work', admin: '/users' };
export const TEMPLATE_VIEW_PERMISSIONS = ['MASTER_DATA_MANAGE', 'MASTER_DATA_VIEW', 'APPLICATION_VIEW', 'VACANCY_VIEW'];

/** Everyone: the shell's own menus (profile, notifications page, search). */
const COMMON = ['/profile', '/notifications', '/search'];
const TEMPLATE_ROUTES = ['/whatsapp-templates', '/email-templates'];

/** Path prefixes per seat ("/x" allows "/x" and "/x/…"). Keep in step with navConfig + the v2 pages. */
export const SEAT_DESTINATIONS: Record<Seat, string[]> = {
  employee: ['/offers/:id', '/my-work', '/my-result', '/interviews', '/interviews/:id/scorecard', '/reports', '/vacancies', '/vacancies/:id', '/vacancies/:id/upload-cv', '/candidates', '/candidates/upload-cv', '/candidates/compare', '/applications/:id', '/applications/:id/screening', '/sourcing-match', ...TEMPLATE_ROUTES],
  // '/interviews/:id' stays for the Manager's own scorecard (Team work → Waiting on you → Submit scorecard).
  // v2 default: '/vacancy-requests' is the list only (the drawers carry ?req= / ?req=new); detail and create URLs redirect.
  manager: ['/offers/:id', '/my-work', '/team-work', '/vacancy-requests', '/approvals', '/team-interviews', '/interviews/:id/scorecard', '/reports', '/applications/:id', '/applications/:id/screening', '/vacancies', '/vacancies/:id', '/vacancies/:id/upload-cv', '/candidates', '/candidates/upload-cv', '/joinings', ...TEMPLATE_ROUTES],
  admin: ['/users', '/roles', '/licenses', '/pipeline-settings', '/master-data', ...TEMPLATE_ROUTES, '/reports', '/audit-log', '/integrations'],
};

/**
 * v2 default (no v1 UI): v1 URLs that carry an id keep it on the v2 page. Checked before the seat's destinations,
 * so e.g. /vacancies/:id/analytics never reaches a v1 page. `$1` is the id.
 */
const PARAM_EQUIVALENT: Array<{ from: RegExp; to: Partial<Record<Seat, string>> }> = [
  // The v1 interview page → the full v2 evaluation page.
  { from: /^\/interviews\/(?!calendar\/?$)([^/]+)\/?$/, to: { employee: '/interviews/$1/scorecard', manager: '/interviews/$1/scorecard' } },
  { from: /^\/offers\/create\/?$/, to: { employee: '/my-work', manager: '/my-work' } },
  { from: /^\/vacancy-requests\/create\/?$/, to: { manager: '/vacancy-requests?req=new' } },
  { from: /^\/vacancy-requests\/([^/]+)\/?$/, to: { manager: '/vacancy-requests?req=$1' } },
  { from: /^\/vacancies\/([^/]+)\/(?!upload-cv\/?$).+$/, to: { employee: '/vacancies/$1' } },
  { from: /^\/applications\/([^/]+)\/(?!screening\/?$).+$/, to: { employee: '/applications/$1', manager: '/applications/$1' } },
];

/**
 * Classic staff URLs. A signed-in visit redirects to the closest v2 surface (classicStaffLanding).
 * Keep in step with App.tsx. The sidebar no longer lists them.
 */
export const CLASSIC_PATHS: RegExp[] = [
  /^\/hires(\/approvals\/inbox|\/[^/]+)?\/?$/, /^\/licenses\/?$/, /^\/joinings?\/?$/,
  /^\/interviews(\/calendar)?\/?$/, /^\/offers\/?$/, /^\/vacancies\/[^/]+\/analytics\/?$/,
  /^\/candidates\/(?!compare\/?$)[^/]+(\/documents)?\/?$/, /^\/cv-bank\/?$/, /^\/talent-pools(\/[^/]+)?\/?$/, /^\/talent-pool\/?$/,
  /^\/import(\/[^/]+\/[^/]+)?\/?$/, /^\/classic\/(candidates|vacancies|master-data|pipeline-settings)\/?$/,
  /^\/settings(\/targets)?\/?$/, /^\/access-control\/?$/,
];
export const isClassicPath = (pathname: string) => CLASSIC_PATHS.some((r) => r.test(pathname));

/**
 * Final hiring approvers and licence specialists keep the queue that already lists their work.
 * My Work only loads files the caller owns, so it is not that queue.
 */
export function specialHome(user: { roles?: ReadonlyArray<{ code: string }>; permissions?: readonly string[] } | null | undefined): string | null {
  const codes = new Set((user?.roles ?? []).map((r) => r.code.trim().toUpperCase()));
  const perms = new Set(user?.permissions ?? []);
  if (codes.has('FINAL_HIRING_APPROVER') && perms.has('FINAL_HIRING_APPROVAL')) return '/hires/approvals/inbox';
  // #34: GET /hiring accepts APPLICATION_VIEW or LICENSE_CHECK.
  if (codes.has('LICENSE_SPECIALIST') && (perms.has('LICENSE_CHECK') || perms.has('APPLICATION_VIEW'))) return '/licenses';
  return null;
}

/**
 * PR33-3: each signed-in route's PermissionGate (App.tsx, v1 gates for classic pages). The shell sends a URL the
 * user can't open to their home instead of showing the v1 "Access Restricted" page. ADMINISTRATOR passes, as in v1.
 * Most specific first.
 */
type Gate = { all?: string[]; any?: string[] };
const ROUTE_GATES: Array<[RegExp, Gate]> = [
  [/^\/team-work\/?$/, { all: ['APPLICATION_VIEW'] }],
  [/^\/hires\/approvals\/inbox\/?$/, { all: ['FINAL_HIRING_APPROVAL'] }],
  // GET /hiring/:id allows any of these (the final approver opens the case she approves).
  [/^\/hires\/[^/]+\/?$/, { any: ['APPLICATION_VIEW', 'APPROVE_OFFERS', 'FINAL_HIRING_APPROVAL', 'LICENSE_CHECK'] }],
  [/^\/licenses\/?$/, { any: ['APPLICATION_VIEW', 'LICENSE_CHECK', 'USERS_VIEW'] }],
  [/^\/(hires|joinings|offers|reports)\/?$/, { all: ['APPLICATION_VIEW'] }],
  [/^\/applications\/[^/]+\/screening\/?$/, { all: ['APPLICATION_VIEW'] }],
  // #34: final-hire approvers read the file. LICENSE_CHECK opens the same file on the pre-hire drawer.
  [/^\/applications\/[^/]+\/?$/, { any: ['APPLICATION_VIEW', 'FINAL_HIRING_APPROVAL', 'LICENSE_CHECK'] }],
  [/^\/(candidates|cv-bank|sourcing-match|talent-pools|classic\/candidates)(\/|$)/, { all: ['CANDIDATE_VIEW'] }],
  [/^\/import\/candidates\/[^/]+\/?$/, { all: ['CANDIDATE_VIEW'] }],
  [/^\/import\/vacancy-requests\/[^/]+\/?$/, { all: ['VACANCY_REQUEST_VIEW'] }],
  [/^\/import\/(?:branches|positions|departments|skills|candidate-sources|interview-types)\/[^/]+\/?$/, { all: ['MASTER_DATA_VIEW'] }],
  [/^\/import\/?$/, { any: ['CANDIDATE_VIEW', 'VACANCY_REQUEST_VIEW', 'MASTER_DATA_VIEW', 'CANDIDATE_CREATE', 'VACANCY_REQUEST_CREATE', 'MASTER_DATA_MANAGE'] }],
  [/^\/(my-interviews|team-interviews|vacancies|interviews|classic\/vacancies)(\/|$)/, { all: ['VACANCY_VIEW'] }],
  [/^\/notifications\/?$/, { all: ['NOTIFICATION_VIEW'] }],
  [/^\/vacancy-requests(\/|$)/, { all: ['VACANCY_REQUEST_VIEW'] }],
  [/^\/(users|access-control)\/?$/, { all: ['USERS_VIEW'] }],
  [/^\/roles\/?$/, { all: ['ROLES_VIEW'] }],
  [/^\/(master-data|integrations|classic\/master-data)\/?$/, { all: ['MASTER_DATA_VIEW'] }],
  [/^\/audit-log\/?$/, { all: ['AUDIT_VIEW'] }],
  [/^\/pipeline-settings\/?$/, { all: ['MASTER_DATA_VIEW'] }],
  [/^\/classic\/pipeline-settings\/?$/, { all: ['OVERRIDE_WORKFLOW'] }],
  [/^\/(email|whatsapp)-templates\/?$/, { any: TEMPLATE_VIEW_PERMISSIONS }],
  [/^\/settings\/targets\/?$/, { any: ['VACANCY_REQUEST_APPROVE', 'USERS_MANAGE', 'VACANCY_MANAGE', 'VACANCY_ASSIGN', 'VACANCY_REASSIGN', 'MASTER_DATA_VIEW'] }],
  [/^\/settings\/?$/, { any: ['USERS_VIEW', 'MASTER_DATA_VIEW', 'OVERRIDE_WORKFLOW', 'AUDIT_VIEW'] }],
];
const MASTER_IMPORT_DATASETS = new Set([
  'branches',
  'positions',
  'departments',
  'skills',
  'candidate-sources',
  'interview-types',
]);
const UNSUPPORTED_IMPORT_BATCH_ROUTE = /^\/import\/(?!(?:candidates|vacancy-requests|branches|positions|departments|skills|candidate-sources|interview-types)\/[^/]+\/?$)[^/]+\/[^/]+\/?$/;

function importDatasetViewPermission(dataset: string): string | null {
  if (dataset === 'candidates') return 'CANDIDATE_VIEW';
  if (dataset === 'vacancy-requests') return 'VACANCY_REQUEST_VIEW';
  if (MASTER_IMPORT_DATASETS.has(dataset)) return 'MASTER_DATA_VIEW';
  return null;
}

function importDatasetCreatePermission(dataset: string): string | null {
  if (dataset === 'candidates') return 'CANDIDATE_CREATE';
  if (dataset === 'vacancy-requests') return 'VACANCY_REQUEST_CREATE';
  if (MASTER_IMPORT_DATASETS.has(dataset)) return 'MASTER_DATA_MANAGE';
  return null;
}

function isInvalidImportQuery(path: string, query: string): boolean {
  if (!/^\/import\/?$/.test(path) || !query) return false;
  const params = new URLSearchParams(query);
  if (params.has('dataset')) {
    const dataset = params.get('dataset')?.trim() ?? '';
    if (!importDatasetViewPermission(dataset)) return true;
  }
  if (params.has('jobId')) {
    const jobId = params.get('jobId')?.trim() ?? '';
    if (!jobId) return true;
  }
  return false;
}

export function canOpenRoute(pathname: string, permissions: readonly string[] | undefined, isAdministrator = false): boolean {
  const [beforeHash] = pathname.split('#');
  const [path, query = ''] = beforeHash.split('?');
  try {
    decodeURIComponent(path);
    if (query) decodeURIComponent(query);
  } catch {
    return false;
  }
  if (UNSUPPORTED_IMPORT_BATCH_ROUTE.test(path) || isInvalidImportQuery(path, query)) return false;
  if (isAdministrator) return true;
  if (/^\/(users|roles|access-control)\/?$/.test(path)) return false;
  if (/^\/import\/?$/.test(path) && query) {
    const params = new URLSearchParams(query);
    const dataset = params.get('dataset')?.trim() || null;
    if (params.has('jobId')) {
      const requiredView = importDatasetViewPermission(dataset ?? 'candidates');
      return requiredView ? new Set(permissions ?? []).has(requiredView) : false;
    }
    if (dataset) {
      const requiredView = importDatasetViewPermission(dataset);
      const requiredCreate = importDatasetCreatePermission(dataset);
      const held = new Set(permissions ?? []);
      return Boolean((requiredView && held.has(requiredView)) || (requiredCreate && held.has(requiredCreate)));
    }
  }
  const gate = ROUTE_GATES.find(([re]) => re.test(path))?.[1];
  if (!gate) return true;
  const held = new Set(permissions ?? []);
  return (!gate.all || gate.all.every((p) => held.has(p))) && (!gate.any || gate.any.some((p) => held.has(p)));
}

/** v1 page → v2 equivalent, per seat; anything else unknown goes home. */
const EQUIVALENT: Array<{ from: RegExp; to: Partial<Record<Seat, string>> }> = [
  { from: /^\/tasks\/?$/, to: { employee: '/my-work', manager: '/my-work' } },
  { from: /^\/(interviews|offers|hires|approval-inbox|inbox|joinings?|licenses|applications\/?$)/, to: { employee: '/my-work', manager: '/my-work' } },
  { from: /^\/(cv-bank|sourcing-match|cv-intake|import)/, to: { employee: '/candidates' } },
  { from: /^\/(team-result|performance)/, to: { manager: '/reports' } },
  { from: /^\/(access-control|role)/, to: { admin: '/roles' } },
  { from: /^\/settings\/?/, to: { admin: '/master-data' } },
  { from: /^\/reporting-tree\/?$/, to: { admin: '/users' } },
  { from: /^\/(vacancies|candidates)(\/|$)/, to: { manager: '/my-work' } },
];

function matches(pattern: string, pathname: string): boolean {
  if (pattern.includes('/:')) {
    return new RegExp(`^${pattern.replace(/\/:[^/]+/g, '/[^/]+')}/?$`).test(pathname);
  }
  return pathname === pattern || pathname.startsWith(`${pattern}/`);
}

export function isV2Destination(seat: Seat, pathname: string): boolean {
  return [...COMMON, ...SEAT_DESTINATIONS[seat]].some((p) => matches(p, pathname));
}

/**
 * Backend #21 (B2-3, migration b3e): the RECRUITER role no longer holds VACANCY_REQUEST_VIEW/CREATE,
 * so requisitions answer 403. A user whose only role is Recruiter never sees them (nav or route),
 * even with a stale permission list; otherwise VACANCY_REQUEST_VIEW decides, like the API.
 */
export function isRecruiterOnly(roles: ReadonlyArray<{ code: string }> | undefined): boolean {
  const codes = (roles ?? []).map((r) => r.code);
  return codes.length > 0 && codes.every((c) => c === 'RECRUITER');
}
export function canUseRequisitions(user: { roles?: ReadonlyArray<{ code: string }>; permissions?: readonly string[] } | null | undefined): boolean {
  if (!user || isRecruiterOnly(user.roles)) return false;
  return (user.roles ?? []).some((r) => r.code === 'ADMINISTRATOR') || (user.permissions ?? []).includes('VACANCY_REQUEST_VIEW');
}
const REQUISITIONS = /^\/vacancy-requests([/?]|$)/;
const MY_INTERVIEWS = /^\/my-interviews\/?$/;

/** null = stay; otherwise where to go instead. `opts.requisitions === false` drops /vacancy-requests (Recruiter role). */
/**
 * B2V-2: an interviewer-only user (interviewer, no APPLICATION_VIEW) can use My Work, My interviews and the shell's
 * own pages; every other URL (e.g. /candidates, /applications/:id) would be a v1 "Access Restricted" page, so it
 * goes to /my-interviews instead.
 */
const INTERVIEWER_ONLY_OK = ['/my-work', '/my-interviews', '/interviews/:id/scorecard', ...COMMON];
// Temporary, permission-gated bridge for import landing and supported dataset batch review routes.
const IMPORT_BRIDGE = /^\/import(?:\/(?:candidates|vacancy-requests|branches|positions|departments|skills|candidate-sources|interview-types)\/[^/]+)?\/?$/;
const PERSON_BRIDGE = /^\/(?:candidates\/(?!compare\/?$)[^/]+(?:\/documents)?|cv-bank)\/?$/;
/** Native V2 lists and hiring-case detail must remain reachable from workflow links. */
const V2_WORKFLOW_BRIDGE = /^\/(?:offers|hires(?:\/[^/]+)?|joinings)\/?$/;
const RECORD_TARGET = /^\/(?:applications|offers|hires|candidates)\/(?!compare(?:\/|$))[^/?#]+$/;
export function isInterviewerOnly(user: { permissions?: readonly string[] } | null | undefined, interviewer: boolean): boolean {
  return interviewer && !(user?.permissions ?? []).includes('APPLICATION_VIEW');
}
function resolveSeatHome(seat: Seat, opts: { home?: string | null; permissions?: readonly string[]; isAdministrator?: boolean }): string {
  const base = opts.home ?? SEAT_HOME[seat];
  if (seat === 'manager' && opts.permissions && !opts.permissions.includes('APPLICATION_VIEW')) return '/my-work';
  if (seat === 'admin' && opts.permissions && !opts.isAdministrator && !canOpenRoute(base, opts.permissions, false)) {
    const firstPermitted = SEAT_DESTINATIONS.admin.find((p) => p !== '/email-templates' && canOpenRoute(p, opts.permissions, false));
    if (firstPermitted) return firstPermitted;
  }
  return base;
}

export function v2Redirect(seat: Seat, pathname: string, opts: { requisitions?: boolean; interviews?: boolean; interviewerOnly?: boolean; home?: string | null; permissions?: readonly string[]; isAdministrator?: boolean } = {}): string | null {
  // Stay on /applications/:id. A redirect that only adds ?drawer= keeps the same pathname, and the
  // shell would render Navigate instead of the file on every pass. The licence file opens that drawer.
  const [beforeHash] = pathname.split('#');
  const [cleanPath, query = ''] = beforeHash.split('?');
  const home = resolveSeatHome(seat, opts);
  try {
    if (query) decodeURIComponent(query);
  } catch {
    return home;
  }
  if (isInvalidImportQuery(cleanPath, query)) return home;
  if (seat !== 'admin' && opts.home && opts.home !== SEAT_HOME[seat] && TEMPLATE_ROUTES.some((route) => matches(route, cleanPath))) return home;
  const rawReturn = query ? new URLSearchParams(query).get('returnTo') : null;
  const validatedReturn = rawReturn ? allowedReturn(rawReturn, { seat, ...opts }) : null;
  let to = v2RedirectByPath(seat, cleanPath, { ...opts, home });
  // A permissioned reviewer can open the native approval or licence desk even
  // without the dedicated reviewer role/home. The API and App PermissionGate
  // still enforce file ownership and the underlying action permission.
  if (!opts.interviewerOnly && (opts.permissions || opts.isAdministrator)) {
    const held = new Set(opts.permissions ?? []);
    if (cleanPath === '/hires/approvals/inbox' &&
      (opts.isAdministrator || held.has('FINAL_HIRING_APPROVAL'))) to = null;
    if (cleanPath === '/licenses' &&
      (opts.isAdministrator || ['APPLICATION_VIEW', 'LICENSE_CHECK', 'USERS_VIEW'].some((permission) => held.has(permission)))) to = null;
  }
  if (seat === 'admin' && /^\/reporting-tree\/?$/.test(cleanPath) && query) {
    const params = new URLSearchParams(query);
    const focus = (params.get('focus') ?? '').trim();
    to = focus && /^[A-Za-z0-9_-]+$/.test(focus) ? `/users?drawer=tree&focus=${encodeURIComponent(focus)}` : '/users?drawer=tree';
  }
  if (to && validatedReturn) {
    const toPath = to.split('?')[0];
    if (RECORD_TARGET.test(toPath)) {
      to = withReturnTo(to, validatedReturn);
    } else if (to === home) {
      to = validatedReturn;
    }
  }
  // A URL, or a redirect target, the route gate refuses goes home instead of the v1 Access Restricted page.
  if (!opts.permissions && !opts.isAdministrator) return samePath(pathname, to) ? null : to;
  const target = to ?? beforeHash;
  if (!canOpenRoute(target, opts.permissions, opts.isAdministrator)) return validatedReturn ?? home;
  // A same-path result only adds a query. The shell would replace the page with Navigate and the file would never mount.
  return samePath(pathname, to) ? null : to;
}

function samePath(pathname: string, to: string | null): boolean {
  return Boolean(to) && to!.split('?')[0] === pathname.split('?')[0];
}

/** Closest existing v2 page for a classic staff URL. Null when the path is not classic, or when it is the caller's own queue. */
function classicStaffLanding(seat: Seat, pathname: string, opts: { interviews?: boolean; home?: string | null }): string | null {
  if (!isClassicPath(pathname)) return null;
  const seatHome = SEAT_HOME[seat];
  const focused = opts.home && opts.home !== seatHome ? opts.home : null;
  const here = pathname.replace(/\/$/, '') || '/';
  // The approval inbox and the licence desk are the queues. A hiring case the gate already allows stays so its file link can open.
  if (focused && here === focused.replace(/\/$/, '')) return null;
  if (focused && /^\/hires\/(?!approvals\/)[^/]+$/.test(here)) return null;
  const home = focused ?? seatHome;
  if (/^\/interviews(\/calendar)?\/?$/.test(pathname)) {
    if (seat === 'admin' || (seat === 'employee' && opts.interviews === false)) return home;
    return '/my-interviews';
  }
  if (/^\/(talent-pools(\/[^/]+)?|talent-pool)\/?$/.test(pathname)) return seat === 'employee' ? '/sourcing-match' : home;
  if (/^\/(cv-bank|classic\/candidates)\/?$/.test(pathname) || /^\/import(\/[^/]+\/[^/]+)?\/?$/.test(pathname)) return seat === 'employee' ? '/candidates' : home;
  if (/^\/classic\/vacancies\/?$/.test(pathname)) return seat === 'employee' ? '/vacancies' : home;
  if (/^\/access-control\/?$/.test(pathname)) return seat === 'admin' ? '/roles' : home;
  if (/^\/(settings(\/targets)?|classic\/master-data)\/?$/.test(pathname)) return seat === 'admin' ? '/master-data' : home;
  if (/^\/classic\/pipeline-settings\/?$/.test(pathname)) return seat === 'admin' ? '/pipeline-settings' : home;
  return home;
}
/** Candidate entry paths. They are public routes, never the staff seat home. */
const CANDIDATE_ENTRY = /^\/(?:portal(?:\/.*)?|my-applications)\/?$/;

function v2RedirectByPath(seat: Seat, pathname: string, opts: { requisitions?: boolean; interviews?: boolean; interviewerOnly?: boolean; home?: string | null } = {}): string | null {
  if (pathname === '/' || pathname === '') return opts.home ?? SEAT_HOME[seat];
  if (CANDIDATE_ENTRY.test(pathname)) return null;
  if (seat === 'employee' && !opts.interviewerOnly && PERSON_BRIDGE.test(pathname)) {
    try { decodeURIComponent(pathname); return null; } catch { return opts.home ?? SEAT_HOME[seat]; }
  }
  for (const rule of PARAM_EQUIVALENT) {
    const m = rule.from.exec(pathname);
    const to = m ? rule.to[seat] : undefined;
    if (to) {
      if (opts.requisitions === false && REQUISITIONS.test(to)) return SEAT_HOME[seat];
      try { return to.replace('$1', encodeURIComponent(decodeURIComponent(m![1] ?? ''))); }
      catch { return opts.home ?? SEAT_HOME[seat]; }
    }
  }
  if (opts.interviewerOnly && seat !== 'admin') return INTERVIEWER_ONLY_OK.some((p) => matches(p, pathname)) ? null : '/my-interviews';
  // Normal employee/manager workspaces can open actual V2 offer and hire desks.
  // Dedicated approver/licence homes remain restricted to their own queues and case files.
  if (seat !== 'admin' && (!opts.home || opts.home === SEAT_HOME[seat]) && V2_WORKFLOW_BRIDGE.test(pathname)) return null;
  if (UNSUPPORTED_IMPORT_BATCH_ROUTE.test(pathname)) return opts.home ?? SEAT_HOME[seat];
  if (seat === 'employee' && IMPORT_BRIDGE.test(pathname)) { try { decodeURIComponent(pathname); return null; } catch { return opts.home ?? SEAT_HOME[seat]; } }
  // B2F-3: an interviewer (any non-admin seat) reads the CV and submits their scorecard on /my-interviews, inside the v2 shell.
  // The Manager seat always may: its own scorecards (Team work → Waiting on you) open there.
  if (MY_INTERVIEWS.test(pathname) && seat !== 'admin') return opts.interviews === false && seat !== 'manager' ? SEAT_HOME[seat] : null;
  if (opts.requisitions === false && REQUISITIONS.test(pathname)) return SEAT_HOME[seat];
  if (isV2Destination(seat, pathname)) return null;
  // Null here means stay. A classic path must not fall through to EQUIVALENT, which would send /hires/:id home.
  if (isClassicPath(pathname)) return classicStaffLanding(seat, pathname, opts);
  for (const rule of EQUIVALENT) if (rule.from.test(pathname) && rule.to[seat]) return rule.to[seat]!;
  return SEAT_HOME[seat];
}

/** Seat plus the same flags the shell passes to v2Redirect. */
export interface RoutePolicy {
  seat: Seat;
  permissions?: readonly string[];
  isAdministrator?: boolean;
  interviewerOnly?: boolean;
  requisitions?: boolean;
  interviews?: boolean;
  home?: string | null;
}

/** The shell's route actor: special home, interviewer desk, and requisition rights. */
export function routeActor(
  seat: Seat,
  user: { roles?: ReadonlyArray<{ code: string }>; permissions?: readonly string[] } | null | undefined,
): RoutePolicy {
  const hasExplicitPolicy = Boolean((user?.permissions && user.permissions.length > 0) || (user?.roles && user.roles.length > 0));
  const permissions = hasExplicitPolicy ? (user?.permissions ?? []) : undefined;
  const isAdministrator = (user?.roles ?? []).some((role) => role.code === 'ADMINISTRATOR');
  const interviews = canUseMyInterviews(user as Parameters<typeof canUseMyInterviews>[0]);
  return {
    seat,
    permissions,
    isAdministrator,
    interviews,
    interviewerOnly: isInterviewerOnly(user, interviews),
    requisitions: canUseRequisitions(user),
    home: specialHome(user),
  };
}

/**
 * Where a direct offer/hire link goes when the record cannot be opened.
 * Interviewer-only users stay on My interviews. Specialists stay on their queue.
 */
export function authorizedLanding(actor: RoutePolicy): string {
  if (actor.interviewerOnly && actor.seat !== 'admin') {
    const desk = '/my-interviews';
    if ((!actor.permissions && !actor.isAdministrator) || canOpenRoute(desk, actor.permissions, actor.isAdministrator)) return desk;
  }
  const preferred = actor.home ?? SEAT_HOME[actor.seat];
  if ((actor.permissions || actor.isAdministrator) && !canOpenRoute(preferred, actor.permissions, actor.isAdministrator)) {
    const seatHome = SEAT_HOME[actor.seat];
    if (seatHome !== preferred && canOpenRoute(seatHome, actor.permissions, actor.isAdministrator)) return seatHome;
    if (actor.seat === 'manager' && canOpenRoute('/my-work', actor.permissions, actor.isAdministrator)) return '/my-work';
    if (actor.seat === 'admin') {
      return resolveSeatHome('admin', actor);
    }
  }
  return preferred;
}
