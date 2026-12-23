import type {
  LightweightReadinessSummary,
  MissingScorecardItem,
  WorkflowBehaviorCode,
  WorkflowNextAction,
  WorkflowNextStageOption,
  WorkflowPendingApproval,
  WorkflowReadinessSummary,
  WorkflowRequirementStatus,
  WorkflowResolutionAction,
  WorkflowStageRef,
} from '@recruitflow/contracts';
import { ApiError, getApi } from '../../api/client';
import { pickInterview, type MyInterview } from '../../api/myInterviews';

export type {
  LightweightReadinessSummary,
  MissingScorecardItem,
  WorkflowBehaviorCode,
  WorkflowNextAction,
  WorkflowNextStageOption,
  WorkflowPendingApproval,
  WorkflowReadinessSummary,
  WorkflowRequirementStatus,
  WorkflowResolutionAction,
  WorkflowStageRef,
};

/**
 * Backend readiness emits `/v2/...` routes while React Router mounts V2 pages at root (`/...`).
 * Normalize `/v2` prefix as well as legacy aliases (`/jobs/:id` -> `/vacancies/:id`,
 * `/approvals?case=:id` -> `/hires/:id`, `/approvals` -> `/hires/approvals/inbox`)
 * while preserving query parameters.
 */
export function normalizeReadinessRoute(route?: string | null): string | null {
  if (!route || typeof route !== 'string') return null;
  const trimmed = route.trim();
  if (!trimmed) return null;
  let normalized = trimmed.replace(/^\/v2(?=\/|\?|$)/, '');
  if (normalized.length === 0) return '/';

  const qIdx = normalized.indexOf('?');
  const pathPart = qIdx >= 0 ? normalized.slice(0, qIdx) : normalized;
  const searchPart = qIdx >= 0 ? normalized.slice(qIdx + 1) : '';

  if (pathPart === '/jobs' || pathPart.startsWith('/jobs/')) {
    const rest = pathPart.slice('/jobs'.length);
    normalized = `/vacancies${rest}${searchPart ? `?${searchPart}` : ''}`;
  } else if (pathPart === '/approvals' || pathPart.startsWith('/approvals/')) {
    const params = new URLSearchParams(searchPart);
    const caseId = params.get('case')?.trim();
    if (caseId) {
      params.delete('case');
      const rem = params.toString();
      normalized = `/hires/${encodeURIComponent(caseId)}${rem ? `?${rem}` : ''}`;
    } else {
      normalized = `/hires/approvals/inbox${searchPart ? `?${searchPart}` : ''}`;
    }
  }

  return normalized;
}

const ROLE_LABELS: Record<string, string> = {
  RECRUITER: 'Recruiter',
  HIRING_MANAGER: 'Hiring manager',
  INTERVIEWER: 'Interviewer',
  OFFER_APPROVER: 'Offer approver',
  FINAL_HIRING_APPROVER: 'Final hiring approver',
  HR_MANAGER: 'HR manager',
  TALENT_MANAGER: 'Talent manager',
  LICENSE_SPECIALIST: 'Licence specialist',
  ADMINISTRATOR: 'Admin',
  CANDIDATE: 'Candidate',
};

export function roleLabel(role?: string | null): string | null {
  if (!role || !role.trim()) return null;
  const norm = role.trim().toUpperCase();
  if (ROLE_LABELS[norm]) return ROLE_LABELS[norm];
  return role
    .trim()
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

export function formatWaitingDuration(opts: {
  waitingDays?: number | null;
  waitingSince?: string | null;
  pendingDurationHours?: number | null;
}): string | null {
  let hours = typeof opts.pendingDurationHours === 'number' && Number.isFinite(opts.pendingDurationHours)
    ? Math.max(0, opts.pendingDurationHours)
    : null;
  if (hours == null && opts.waitingSince) {
    const ms = Date.parse(opts.waitingSince);
    if (Number.isFinite(ms)) {
      hours = Math.max(0, Math.floor((Date.now() - ms) / 3_600_000));
    }
  }
  const days = typeof opts.waitingDays === 'number' && Number.isFinite(opts.waitingDays)
    ? Math.max(0, opts.waitingDays)
    : hours != null
      ? Math.floor(hours / 24)
      : null;

  if (days != null && days >= 1) return `${days}d waiting`;
  if (hours != null && hours >= 1) return `${hours}h waiting`;
  if (days === 0 || hours === 0) return '<1h waiting';
  return null;
}

export type ResolvedFileTarget =
  | { kind: 'drawer'; drawer: 'stage' | 'screen' | 'schedule' | 'scorecard' | 'offer' | 'waiting' | 'send' | 'answer' | 'prehire' | 'decision' }
  | { kind: 'tab'; tab: 'overview' | 'documents' | 'interviews' | 'history' }
  | { kind: 'route'; to: string };

/**
 * Resolve a backend `resolutionAction` (or `nextAction.resolutionAction`) into a deterministic UI action
 * inside the Application File or across V2 pages.
 */
export function resolveFileActionTarget(
  action?: { code?: string; drawer?: string | null; route?: string | null } | null,
): ResolvedFileTarget | null {
  if (!action) return null;
  // An advance action points back at this same file. Open its stage form instead.
  if (action.code?.startsWith('advance-to-')) return { kind: 'drawer', drawer: 'stage' };
  const drawer = action.drawer?.trim().toLowerCase() ?? '';
  const route = normalizeReadinessRoute(action.route);

  // Direct external page navigation takes priority for dedicated routes like scorecard / approvals / hiring case.
  if (route && /\/interviews\/[^/]+\/scorecard/.test(route)) {
    return { kind: 'route', to: route };
  }

  switch (drawer) {
    case 'screen':
    case 'screening':
      return { kind: 'drawer', drawer: 'screen' };
    case 'schedule':
    case 'schedule-interview':
    case 'interview-noshow':
    case 'noshow':
      return { kind: 'drawer', drawer: 'schedule' };
    case 'scorecard':
      return route ? { kind: 'route', to: route } : { kind: 'drawer', drawer: 'scorecard' };
    case 'offer':
    case 'offer-create':
    case 'offer-edit':
    case 'offer-revision':
      return { kind: 'drawer', drawer: 'offer' };
    case 'offer-decision':
    case 'waiting':
      return { kind: 'drawer', drawer: 'waiting' };
    case 'offer-send':
    case 'send':
      return { kind: 'drawer', drawer: 'send' };
    case 'offer-response':
    case 'answer':
      return { kind: 'drawer', drawer: 'answer' };
    case 'prehire':
    case 'pre-hire':
    case 'joining':
    case 'assessment':
      return { kind: 'drawer', drawer: 'prehire' };
    case 'final-approval':
      return route ? { kind: 'route', to: route } : { kind: 'drawer', drawer: 'prehire' };
    case 'documents':
      return { kind: 'tab', tab: 'documents' };
    case 'candidate':
      return { kind: 'tab', tab: 'overview' };
    case 'stage':
    case 'reopen':
      return { kind: 'drawer', drawer: 'stage' };
    default:
      break;
  }

  if (route) {
    if (route.includes('tab=documents')) return { kind: 'tab', tab: 'documents' };
    if (route.includes('tab=interviews')) return { kind: 'tab', tab: 'interviews' };
    if (route.includes('tab=history')) return { kind: 'tab', tab: 'history' };
    if (route.includes('tab=offer')) return { kind: 'drawer', drawer: 'offer' };
    if (route.includes('tab=prehire')) return { kind: 'drawer', drawer: 'prehire' };
    return { kind: 'route', to: route };
  }
  return null;
}

export function drawerParamFromReadinessAction(
  action?: { drawer?: string | null; route?: string | null } | null,
): 'stage' | 'screen' | 'schedule' | 'scorecard' | 'offer' | 'waiting' | 'send' | 'answer' | 'prehire' | null {
  const resolved = resolveFileActionTarget(action);
  if (!resolved) return null;
  if (resolved.kind === 'drawer') {
    return resolved.drawer === 'decision' ? 'waiting' : resolved.drawer;
  }
  return null;
}

export type AnyReadiness = WorkflowReadinessSummary | LightweightReadinessSummary;

export function readinessBehaviorCode(r?: AnyReadiness | null): WorkflowBehaviorCode | null {
  if (!r) return null;
  return 'behaviorCode' in r ? r.behaviorCode : (r.currentStage?.behaviorCode ?? null);
}

export function readinessOverdue(r?: AnyReadiness | null): boolean {
  if (!r) return false;
  return 'behaviorCode' in r ? Boolean(r.overdue) : Boolean(r.currentStage?.overdue);
}

export function readinessDueAt(r?: AnyReadiness | null): string | null {
  if (!r) return null;
  return 'behaviorCode' in r ? (r.dueAt ?? null) : (r.currentStage?.dueAt ?? null);
}

export function readinessFirstBlocker(r?: AnyReadiness | null): string | null {
  if (!r) return null;
  const missing = 'missingRequirements' in r ? r.missingRequirements.find(req => req.blocking !== false) : null;
  return missing?.blockingReason?.trim() || r.blockingReasons?.[0]?.trim() || missing?.label
    || (r.nextAction?.disabled ? r.nextAction.disabledReason || r.nextAction.label : null);
}

/** Rejection and withdrawal can be allowed even when the next hiring stage is locked. */
export function forwardStage(r: WorkflowReadinessSummary) {
  return r.availableNextStages?.find(s => s.behaviorCode !== 'Rejected' && s.behaviorCode !== 'Withdrawn');
}

export function readinessIssue(r?: AnyReadiness | null): string | null {
  if (!r) return null;
  if (r.pendingApproval) return approvalLabel(r.pendingApproval);
  const scores = pendingScorecardCount(r);
  if (scores > 0) return `${scores} scorecard${scores === 1 ? '' : 's'} pending`;
  const reason = readinessFirstBlocker(r);
  if (reason) return reason;
  if ('canAdvance' in r && (!r.canAdvance || !forwardStage(r)?.allowed)) {
    return forwardStage(r)?.blockingReasons?.[0] || 'Review stage requirements';
  }
  return null;
}

export function readinessFirstRequirementCode(r?: AnyReadiness | null): string | undefined {
  if (!r || !('missingRequirements' in r)) return undefined;
  return r.missingRequirements.find(req => req.blocking !== false)?.code;
}

export function pendingScorecardCount(r?: AnyReadiness | null): number {
  if (!r) return 0;
  return 'missingScorecards' in r ? r.missingScorecards.length : r.missingScorecardCount ?? 0;
}

/** Use the decision owner, never the file's recruiter, for pending approvals. */
export function approvalLabel(approval: WorkflowPendingApproval): string {
  const kind = approval.kind === 'FinalHiring' ? 'Final approval' : 'Offer approval';
  const name = approval.approver?.name?.trim();
  const wait = formatWaitingDuration(approval);
  return [name ? `${kind}: ${name}` : kind, wait].filter(Boolean).join(' · ');
}

export function workflowOwner(r?: AnyReadiness | null): string | null {
  if (!r) return null;
  if (r.pendingApproval) return r.pendingApproval.approver?.name?.trim()
    || (r.pendingApproval.kind === 'FinalHiring' ? 'Final hiring approver' : 'Offer approver');
  return r.responsibleUser?.name?.trim() || roleLabel(r.responsibleRole);
}

export function readinessNextActionLabel(r?: AnyReadiness | null): string | null {
  if (!r) return null;
  return r.nextAction?.label ?? null;
}

export function extractReadinessSummary(raw: unknown): AnyReadiness | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { readiness?: AnyReadiness | null; readinessSummary?: AnyReadiness | null };
  return obj.readiness ?? obj.readinessSummary ?? null;
}

export type MyInterviewWithReadiness = MyInterview & {
  readinessSummary?: LightweightReadinessSummary | null;
  readiness?: WorkflowReadinessSummary | null;
};

export type ListMyInterviewsWithReadinessResult =
  | { available: true; items: MyInterviewWithReadiness[] }
  | { available: false };

export async function listMyInterviewsWithReadiness(
  scope: 'upcoming' | 'past' = 'upcoming',
): Promise<ListMyInterviewsWithReadinessResult> {
  try {
    const res = await getApi<{ data?: unknown[] } | unknown[]>(`/me/interviews?scope=${scope}`);
    const rows = Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : [];
    return {
      available: true,
      items: rows
        .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
        .map((r) => ({
          ...pickInterview(r),
          ...(r.readinessSummary && typeof r.readinessSummary === 'object'
            ? { readinessSummary: r.readinessSummary as LightweightReadinessSummary }
            : {}),
          ...(r.readiness && typeof r.readiness === 'object'
            ? { readiness: r.readiness as WorkflowReadinessSummary }
            : {}),
        })),
    };
  } catch (error) {
    if (error instanceof ApiError && [404, 405, 501].includes(error.statusCode)) {
      return { available: false };
    }
    throw error;
  }
}
