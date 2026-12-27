import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  CalendarCheck,
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  ClipboardCheck,
  MessageSquare,
  RotateCw,
  ShieldCheck,
} from 'lucide-react';
import type { ComplianceStatus, HiringCase } from '@recruitflow/contracts';
import { getApi, patchApi, postApi } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import type { IconName } from '../../components/Icon';
import { ActivityFeed, type FeedEntry } from '../../components/candidate/ActivityFeed';
import {
  JoiningChecklist,
  cairoCalendarDate,
  isExpiredRequiredLicence,
  joiningBlockerSentences,
  requirementCleared,
  type ComplianceItem,
} from '../../components/candidate/JoiningChecklist';
import { ActivityTimeline } from '../../components/ui/ActivityTimeline';
import {
  ButtonV2,
  EmptyStateV2,
  ForbiddenStateV2,
  SkeletonV2,
  StatusChip,
  type StatusTone,
  WorkspaceHeaderV2,
} from '../../components/v2';
import { useV2Shell } from '../../components/v2/shell/AppShellV2';
import { useSetBreadcrumbTitle } from '../../context/BreadcrumbContext';
import { isLicenseCheckOnly, LICENSE_SCOPE_TEXT } from '../../utils/licenseCheck';
import { isForbiddenError } from '../../utils/vacancyAccess';
import { useCachedResource } from '../api/useCachedResource';
import {
  extractReadinessSummary,
  readinessFirstBlocker,
  readinessNextActionLabel,
  readinessOverdue,
  type AnyReadiness,
} from '../api/readiness';
import { routeActor } from '../destinations';
import { allowedReturn, withReturnTo } from '../returnTarget';
import { resolveSeat } from '../seat';
import '../styles/v2-layout.css';
import './hiring-case-detail.css';

function getErrorMessage(error: unknown): string {
  if ((error as { code?: string } | null)?.code === 'LICENSE_CHECK_SCOPE') return LICENSE_SCOPE_TEXT;
  return error instanceof Error ? error.message : 'An unexpected error occurred.';
}

function caseTone(status: string): StatusTone {
  switch (status) {
    case 'Joined':
      return 'success';
    case 'Awaiting Joining':
      return 'info';
    case 'Pending Compliance':
    case 'Pending Final Approval':
    case 'Postponed':
      return 'warning';
    case 'No-show':
    case 'Rejected':
      return 'danger';
    default:
      return 'neutral';
  }
}

interface ConfirmState {
  isOpen: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  tone: 'primary' | 'success' | 'danger' | 'warning';
  icon?: IconName;
  withComment?: boolean;
  commentPlaceholder?: string;
  action: (comment?: string) => Promise<void>;
}

type HiringCaseDetail = HiringCase & {
  approvedHeadcount?: number | null;
  joinedHeadcount?: number | null;
  readinessSummary?: AnyReadiness | null;
  readiness?: AnyReadiness | null;
  postponements?: Array<{
    id: string;
    previousDate: string | null;
    newDate: string;
    reason: string | null;
    postponedByName: string | null;
    createdAt: string;
  }>;
};

const initialConfirmState: ConfirmState = {
  isOpen: false,
  title: '',
  description: '',
  confirmLabel: 'Confirm',
  tone: 'primary',
  action: async () => {},
};

export function HiringCasePage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const shellSeat = useV2Shell()?.seat;
  const seat = shellSeat ?? resolveSeat(user);
  const back = allowedReturn(searchParams.get('returnTo'), routeActor(seat, user));
  const backHref = back ?? '/hires';
  const licenseOnly = isLicenseCheckOnly(user?.permissions, (user?.roles ?? []).some((r) => r.code === 'ADMINISTRATOR'));
  const canConfirmJoining = Boolean(user?.permissions?.includes('RECORD_ACTUAL_JOINING'));

  const [attempt, setAttempt] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmState>(initialConfirmState);
  const [actualJoiningDate, setActualJoiningDate] = useState<string>(() => cairoCalendarDate(new Date()));
  const [postponedDate, setPostponedDate] = useState<string>(() => cairoCalendarDate(new Date(Date.now() + 7 * 86_400_000)));
  const [plannedDateDraft, setPlannedDateDraft] = useState<{ caseId: string; value: string } | null>(null);

  const caseRes = useCachedResource<HiringCaseDetail>({
    key: `hiring-case:${id}`,
    enabled: Boolean(id),
    attempt,
    userId: user?.id ?? null,
    fetcher: () => getApi<HiringCaseDetail>(`/hiring/${encodeURIComponent(id)}`),
  });

  const hiringCase = caseRes.kind === 'ready' ? caseRes.data : null;
  const plannedJoiningDate = hiringCase && plannedDateDraft?.caseId === hiringCase.id
    ? plannedDateDraft.value
    : (hiringCase?.plannedJoiningDate?.slice(0, 10) ?? '');
  const loadError = caseRes.kind === 'error' ? getErrorMessage(caseRes.error) : null;
  const forbidden403 = caseRes.kind === 'error' && isForbiddenError(caseRes.error);
  const error = mutationError ?? loadError;

  useSetBreadcrumbTitle(
    hiringCase?.candidateName
      ? `${hiringCase.candidateName} - Hire`
      : 'Hiring Case',
  );

  const reloadCase = () => setAttempt((n) => n + 1);

  const submitForApproval = async () => {
    if (!id) return;
    setBusyAction('submit');
    setMutationError(null);
    setActionMessage(null);
    try {
      await postApi(`/hiring/${encodeURIComponent(id)}/submit`);
      setActionMessage('Hiring case submitted for final approval.');
      reloadCase();
    } catch (reason: unknown) {
      setMutationError(getErrorMessage(reason));
    } finally {
      setBusyAction(null);
    }
  };

  const handleItemToggle = async (itemId: string, isCompleted: boolean) => {
    if (!id) return;
    const status: ComplianceStatus = isCompleted ? 'Verified' : 'Pending';
    setMutationError(null);
    try {
      await patchApi(`/hiring/${encodeURIComponent(id)}/compliance/${encodeURIComponent(itemId)}`, { status });
      reloadCase();
    } catch (reason: unknown) {
      setMutationError(getErrorMessage(reason));
    }
  };

  const handleItemNoteSave = async (itemId: string, notes: string) => {
    if (!id || !hiringCase) return;
    const req = (hiringCase.complianceRequirements ?? []).find((i) => i.id === itemId);
    const label = req?.name ?? 'Compliance Item';
    setMutationError(null);
    try {
      await patchApi(`/hiring/${encodeURIComponent(id)}/compliance/${encodeURIComponent(itemId)}`, {
        status: (req?.status ?? 'Pending') as ComplianceStatus,
        verificationNote: notes,
      });
      setActionMessage(`Saved verification details for ${label}.`);
      reloadCase();
    } catch (reason: unknown) {
      setMutationError(getErrorMessage(reason));
    }
  };

  const recordJoining = async () => {
    if (!id) return;
    const result = await postApi<{ alreadyJoined?: boolean }>(`/hiring/${encodeURIComponent(id)}/joining`, {
      status: 'Joined',
      actualJoiningDate: actualJoiningDate && /^\d{4}-\d{2}-\d{2}$/.test(actualJoiningDate) ? `${actualJoiningDate}T00:00:00.000Z` : new Date().toISOString(),
    });
    setActionMessage(
      result?.alreadyJoined
        ? 'This hire was already recorded. The completed-hire count did not change.'
        : 'Joining recorded once. The completed-hire count increased by one.',
    );
    reloadCase();
  };

  const triggerFinalApproval = (decision: 'Approve' | 'Reject') => {
    if (!id || !hiringCase) return;
    const isApprove = decision === 'Approve';
    setConfirmDialog({
      isOpen: true,
      title: isApprove ? `Grant Final Hiring Approval — ${hiringCase.candidateName ?? '—'}` : `Reject Hiring Case — ${hiringCase.candidateName ?? '—'}`,
      description: isApprove
        ? `Approve ${hiringCase.candidateName ?? '—'} for ${hiringCase.positionTitle ?? '—'}. The case moves to Awaiting Joining. The completed-hire count stays the same until the responsible recruiter records joining.`
        : 'Rejecting this hiring case will halt candidate onboarding.',
      confirmLabel: isApprove ? 'Grant Approval' : 'Reject Case',
      tone: isApprove ? 'success' : 'danger',
      icon: isApprove ? 'check-circle' : 'alert-triangle',
      withComment: true,
      commentPlaceholder: isApprove ? 'Optional executive approval notes...' : 'Reason for rejection...',
      action: async (comment?: string) => {
        setBusyAction(decision);
        setMutationError(null);
        setActionMessage(null);
        try {
          await postApi(`/hiring/${encodeURIComponent(id)}/final-approval`, { decision, comment });
          setActionMessage(`Final approval ${decision.toLowerCase()}d successfully.`);
          reloadCase();
        } catch (reason: unknown) {
          setMutationError(getErrorMessage(reason));
        } finally {
          setBusyAction(null);
          setConfirmDialog(initialConfirmState);
        }
      },
    });
  };

  const triggerPostponeJoining = () => {
    if (!id || !hiringCase) return;
    setConfirmDialog({
      isOpen: true,
      title: `Postpone Joining — ${hiringCase.candidateName ?? '—'}`,
      description: `Record postponement for ${hiringCase.candidateName ?? '—'} to ${postponedDate}. History is preserved and the hire can still join on the updated date.`,
      confirmLabel: 'Confirm Postponement',
      tone: 'warning',
      icon: 'clock',
      withComment: true,
      commentPlaceholder: 'Reason for postponing actual joining (required)...',
      action: async (comment?: string) => {
        if (!comment?.trim()) {
          setMutationError('A postponement reason is required.');
          return;
        }
        setBusyAction('postpone');
        setMutationError(null);
        setActionMessage(null);
        try {
          await postApi(`/hiring/${encodeURIComponent(id)}/joining`, {
            status: 'Postponed',
            plannedJoiningDate: `${postponedDate}T00:00:00.000Z`,
            reason: comment.trim(),
          });
          setActionMessage(`Expected joining postponed to ${postponedDate}.`);
          reloadCase();
        } catch (reason: unknown) {
          setMutationError(getErrorMessage(reason));
        } finally {
          setBusyAction(null);
          setConfirmDialog(initialConfirmState);
        }
      },
    });
  };

  const savePlannedJoiningDate = async () => {
    if (!id || !hiringCase) return;
    setBusyAction('plannedDate');
    setMutationError(null);
    setActionMessage(null);
    try {
      await patchApi(`/hiring/${encodeURIComponent(id)}/planned-joining-date`, {
        plannedJoiningDate: plannedJoiningDate || null,
      });
      setPlannedDateDraft(null);
      setActionMessage('Expected joining date updated.');
      reloadCase();
    } catch (reason: unknown) {
      setMutationError(getErrorMessage(reason));
    } finally {
      setBusyAction(null);
    }
  };

  const triggerMarkNoShow = () => {
    if (!id || !hiringCase) return;
    setConfirmDialog({
      isOpen: true,
      title: `Record No-show — ${hiringCase.candidateName ?? '—'}`,
      description: `Record that ${hiringCase.candidateName ?? '—'} did not join as scheduled. This closes the hiring case without counting a hire.`,
      confirmLabel: 'Record No-show',
      tone: 'danger',
      icon: 'alert-triangle',
      withComment: true,
      commentPlaceholder: 'Reason or details for no-show (optional)...',
      action: async (comment?: string) => {
        setBusyAction('noshow');
        setMutationError(null);
        setActionMessage(null);
        try {
          await postApi(`/hiring/${encodeURIComponent(id)}/joining`, {
            status: 'No-show',
            ...(comment?.trim() ? { reason: comment.trim() } : {}),
          });
          setActionMessage('No-show recorded on this hiring case.');
          reloadCase();
        } catch (reason: unknown) {
          setMutationError(getErrorMessage(reason));
        } finally {
          setBusyAction(null);
          setConfirmDialog(initialConfirmState);
        }
      },
    });
  };

  const triggerConfirmJoining = () => {
    if (!id || !hiringCase) return;
    setConfirmDialog({
      isOpen: true,
      title: `Confirm Candidate Joining — ${hiringCase.candidateName ?? '—'}`,
      description: `Record that ${hiringCase.candidateName ?? '—'} has started. A repeated confirmation does not count a second hire.`,
      confirmLabel: 'Confirm Joining',
      tone: 'success',
      icon: 'check-circle',
      action: async () => {
        setBusyAction('joining');
        setMutationError(null);
        setActionMessage(null);
        try {
          await recordJoining();
        } catch (reason: unknown) {
          setMutationError(getErrorMessage(reason));
        } finally {
          setBusyAction(null);
          setConfirmDialog(initialConfirmState);
        }
      },
    });
  };

  if (caseRes.kind === 'loading') {
    return (
      <div className="rf2-jobs rf2-hc">
        <WorkspaceHeaderV2 variant="hero" eyebrow="Saudi German Health · Hiring case" title="Hiring Case" icon={<ClipboardCheck />} description="Fetching pre-hire readiness checklist." />
        <SkeletonV2 lines={8} label="Loading hiring case…" />
      </div>
    );
  }

  if (!hiringCase) {
    const isForbidden = forbidden403 || Boolean(loadError?.toLowerCase().includes('denied') || loadError?.toLowerCase().includes('permission') || loadError?.includes('403'));
    return (
      <div className="rf2-jobs rf2-hc">
        {isForbidden ? (
          <ForbiddenStateV2
            title="Access restricted"
            body="You do not have permission to view this hiring case."
            action={<ButtonV2 kind="secondary" icon={<ArrowLeft />} onClick={() => navigate(backHref)}>Back to hires</ButtonV2>}
          />
        ) : (
          <EmptyStateV2
            title="Hire not found"
            body="This hiring case does not exist or was removed."
            action={<ButtonV2 kind="secondary" icon={<ArrowLeft />} onClick={() => navigate(backHref)}>Back to hires</ButtonV2>}
          />
        )}
      </div>
    );
  }

  const readiness = extractReadinessSummary(hiringCase);
  const readinessBlocker = readinessFirstBlocker(readiness);
  const readinessNext = readinessNextActionLabel(readiness);
  const readinessIsOverdue = readinessOverdue(readiness);
  const canEditPlannedDate = !licenseOnly
    && !['Joined', 'No-show', 'Rejected', 'Withdrawn'].includes(hiringCase.status)
    && (canConfirmJoining || Boolean(user?.permissions?.some((p) => ['HIRING_MANAGE', 'APPLICATION_VIEW', 'APPLICATION_MOVE_STAGE'].includes(p))));
  const plannedDateChanged = plannedJoiningDate !== (hiringCase.plannedJoiningDate?.slice(0, 10) ?? '');

  const requirements = (hiringCase.complianceRequirements ?? []).filter((r) => !licenseOnly || r.type === 'License');
  const requiredCount = requirements.filter((item) => item.isRequired).length;
  const verifiedCount = requirements.filter((item) => item.isRequired && requirementCleared(item)).length;
  const isReady = requiredCount > 0 ? requiredCount === verifiedCount : true;
  const joiningBlockers = joiningBlockerSentences({
    approvedHeadcount: hiringCase.approvedHeadcount,
    joinedHeadcount: hiringCase.joinedHeadcount,
    requirements,
  });

  const compliancePercentage = requirements.length === 0 ? 0 : Math.round((requirements.filter((item) => requirementCleared(item)).length / requirements.length) * 100);
  const complianceTone = compliancePercentage >= 80 ? 'success' : compliancePercentage >= 50 ? 'warning' : 'danger';

  const checklistItems: ComplianceItem[] = requirements.map((item) => {
    const expired = isExpiredRequiredLicence(item);
    return {
      id: item.id,
      label: item.name,
      type: item.type,
      isRequired: item.isRequired,
      expiryDate: item.expiryDate ?? null,
      isCompleted: !expired && (item.status === 'Verified' || item.status === 'Not Required'),
      notes: item.status === 'Not Required' ? 'Exempt / Not Required' : ((item as { verificationNote?: string | null }).verificationNote ?? null),
      completedAt: expired ? null : (item.verifiedAt ?? null),
    };
  });

  const approvalTimelineItems: Array<{ id: string; title: string; timestamp: string; actor?: string; tone: 'action' | 'success' | 'warning' | 'danger' | 'neutral'; description?: string }> = hiringCase.approvals && hiringCase.approvals.length > 0
    ? hiringCase.approvals.map((app) => ({
        id: app.id,
        title: `${app.roleCode} — ${app.status}`,
        timestamp: app.decidedAt ? new Date(app.decidedAt).toLocaleString() : 'Pending',
        actor: app.approverName || 'Approver',
        tone: (app.status === 'Approved' ? 'success' : app.status === 'Rejected' ? 'danger' : 'warning') as 'success' | 'danger' | 'warning',
        description: app.comment || undefined,
      }))
    : hiringCase.createdAt
      ? [{
          id: 'created',
          title: 'Hiring Case Created',
          timestamp: new Date(hiringCase.createdAt).toLocaleString(),
          tone: 'success' as const,
        }]
      : [];

  const hiringFeedEntries: FeedEntry[] = (() => {
    const entries: FeedEntry[] = [];
    for (const app of hiringCase.approvals ?? []) {
      if (app.status === 'Approved' || app.status === 'Rejected') {
        entries.push({
          type: 'stage_change',
          id: `approval-${app.id}`,
          label: `${app.roleCode} approval: ${app.status}${app.comment ? ` — "${app.comment}"` : ''}`,
          byUser: app.approverName?.trim() || 'Approver',
          createdAt: app.decidedAt || hiringCase.updatedAt || hiringCase.createdAt,
        });
      } else {
        entries.push({
          type: 'system',
          id: `approval-${app.id}`,
          label: `${app.roleCode} approval pending`,
          createdAt: hiringCase.createdAt,
        });
      }
    }
    for (const req of hiringCase.complianceRequirements ?? []) {
      if (req.verifiedAt || req.status === 'Verified' || req.status === 'Not Required') {
        const expired = isExpiredRequiredLicence(req);
        const statusText = expired ? 'expired' : req.status === 'Not Required' ? 'marked as Exempt / Not Required' : 'verified';
        if (req.verifiedBy) {
          entries.push({
            type: 'stage_change',
            id: `compliance-${req.id}`,
            label: `Compliance "${req.name}" ${statusText}`,
            byUser: req.verifiedBy,
            createdAt: req.verifiedAt || hiringCase.updatedAt || hiringCase.createdAt,
          });
        } else {
          entries.push({
            type: 'system',
            id: `compliance-${req.id}`,
            label: `Compliance "${req.name}" ${statusText}`,
            createdAt: req.verifiedAt || hiringCase.updatedAt || hiringCase.createdAt,
          });
        }
      }
    }
    if (hiringCase.createdAt) {
      entries.push({
        type: 'system',
        id: `case-created-${hiringCase.id}`,
        label: `Hiring case initiated with status: ${hiringCase.status}`,
        createdAt: hiringCase.createdAt,
      });
    }
    if (hiringCase.actualJoiningDate) {
      entries.push({
        type: 'stage_change',
        id: `case-joined-${hiringCase.id}`,
        label: 'Candidate confirmed as Joined',
        byUser: hiringCase.ownerName?.trim() || 'HR Ops',
        createdAt: hiringCase.actualJoiningDate,
      });
    }
    return entries;
  })();

  const steps = [
    { label: '1. Pre-hire checks', state: hiringCase.status === 'Pending Compliance' ? (isReady ? 'done' : 'current') : 'done', icon: ClipboardCheck },
    { label: '2. Final approval', state: hiringCase.status === 'Pending Compliance' ? 'later' : hiringCase.status === 'Pending Final Approval' ? 'current' : 'done', icon: ShieldCheck },
    { label: '3. Joining readiness', state: hiringCase.status === 'Awaiting Joining' || hiringCase.status === 'Postponed' ? 'current' : hiringCase.status === 'Joined' ? 'done' : 'later', icon: CalendarCheck },
    { label: '4. Joined on file', state: hiringCase.status === 'Joined' ? 'done' : 'later', icon: CheckCircle2 },
  ] as const;

  return (
    <div className="rf2-jobs rf2-hc">
      <WorkspaceHeaderV2
        variant="hero"
        eyebrow="Saudi German Health · Hiring case"
        title={hiringCase.candidateName ?? 'Hire'}
        icon={<ClipboardCheck />}
        description={`${hiringCase.positionTitle ?? 'Role'} · ${hiringCase.branchName ?? '—'} · ${hiringCase.status}`}
        actions={
          <div className="rf2-hc__actions">
            <StatusChip tone={caseTone(hiringCase.status)} label={hiringCase.status} />
            {readinessIsOverdue ? <StatusChip tone="danger" label="Overdue" /> : null}
            <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={backHref}>
              <ArrowLeft size={14} aria-hidden="true" />
              <span>Back</span>
            </Link>
            {!licenseOnly && hiringCase.status === 'Pending Compliance' ? (
              <ButtonV2 size="sm" loading={busyAction === 'submit'} disabled={!isReady} onClick={() => void submitForApproval()}>
                Submit approval
              </ButtonV2>
            ) : null}
            {!licenseOnly && hiringCase.status === 'Pending Final Approval' ? (
              <>
                <ButtonV2 kind="danger-outline" size="sm" loading={busyAction === 'Reject'} onClick={() => triggerFinalApproval('Reject')}>
                  Reject
                </ButtonV2>
                <ButtonV2 size="sm" loading={busyAction === 'Approve'} onClick={() => triggerFinalApproval('Approve')}>
                  Approve
                </ButtonV2>
              </>
            ) : null}
            {!licenseOnly && canConfirmJoining && (hiringCase.status === 'Awaiting Joining' || hiringCase.status === 'Postponed') && joiningBlockers.length === 0 ? (
              <ButtonV2
                size="sm"
                loading={busyAction === 'joining'}
                disabled={!isReady}
                title={!isReady ? 'Verify required checks before recording joining' : undefined}
                onClick={triggerConfirmJoining}
              >
                Record actual joining
              </ButtonV2>
            ) : null}
          </div>
        }
      />

      {actionMessage ? (
        <p className="rf2-inline-note" data-tone="success" role="status">
          <CircleCheck aria-hidden="true" /> {actionMessage}
        </p>
      ) : null}

      {error ? (
        <p className="rf2-form-error" role="alert">
          {error}{' '}
          <ButtonV2 kind="secondary" size="sm" icon={<RotateCw />} onClick={reloadCase}>Retry</ButtonV2>
        </p>
      ) : null}

      {!isReady && hiringCase.status === 'Awaiting Joining' ? (
        <p className="rf2-inline-note" data-tone="warning" role="status">
          <CircleAlert aria-hidden="true" /> {requiredCount - verifiedCount} required item{requiredCount - verifiedCount === 1 ? '' : 's'} must be verified before confirming joining.
        </p>
      ) : null}

      {!isReady && hiringCase.status === 'Pending Compliance' ? (
        <p className="rf2-inline-note" data-tone="warning" role="status">
          <CircleAlert aria-hidden="true" /> Complete the checklist: verify required items before submitting for approval.
        </p>
      ) : null}

      <ol className="rf2-hc__steps" aria-label="Joining case steps">
        {steps.map((step) => {
          const StepIcon = step.icon;
          return (
            <li key={step.label} className="rf2-hc__step" data-state={step.state}>
              <StepIcon size={15} aria-hidden="true" />
              <span>{step.label}</span>
            </li>
          );
        })}
      </ol>

      <section className="rf2-hc__next" aria-label="Next action">
        <div>
          <p className="rf2-hc__next-kicker">Next action</p>
          <p className="rf2-hc__next-text">
            {readinessBlocker
              ? readinessBlocker
              : readinessNext && hiringCase.status !== 'Joined'
                ? readinessNext
                : hiringCase.status === 'Pending Compliance'
                  ? isReady
                    ? 'Checks are complete. Submit for approval.'
                    : `Finish ${Math.max(0, requiredCount - verifiedCount)} required check${requiredCount - verifiedCount === 1 ? '' : 's'}.`
                  : hiringCase.status === 'Pending Final Approval'
                    ? 'This hire is waiting for final approval.'
                    : hiringCase.status === 'Awaiting Joining' || hiringCase.status === 'Postponed'
                      ? joiningBlockers.length > 0
                        ? joiningBlockers.join(' ')
                        : isReady
                          ? canConfirmJoining
                            ? 'Record actual joining (or postpone with a new expected date). This counts the hire once.'
                            : 'Waiting for the responsible recruiter to record joining.'
                          : 'Finish required checks, then record joining.'
                      : hiringCase.status === 'Joined'
                        ? 'This candidate has joined.'
                        : `Status: ${hiringCase.status}`}
          </p>
        </div>

        {licenseOnly ? (
          hiringCase.applicationId ? (
            <div className="rf2-hc__controls">
              <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={withReturnTo(`/applications/${hiringCase.applicationId}?drawer=prehire`, back)}>
                Open pre-hire file
              </Link>
            </div>
          ) : null
        ) : (
          <div className="rf2-hc__controls">
            {canEditPlannedDate ? (
              <>
                <label className="rf2-hc__date-field">
                  <span>Expected joining date</span>
                  <input
                    type="date"
                    aria-label="Expected joining date"
                    value={plannedJoiningDate}
                    onChange={(e) => setPlannedDateDraft({ caseId: hiringCase.id, value: e.target.value })}
                    className="rf2-hc__date-input"
                  />
                </label>
                <ButtonV2
                  kind="secondary"
                  size="sm"
                  loading={busyAction === 'plannedDate'}
                  disabled={!plannedDateChanged || busyAction !== null}
                  onClick={() => void savePlannedJoiningDate()}
                >
                  Save expected date
                </ButtonV2>
              </>
            ) : null}
            {hiringCase.status === 'Pending Compliance' ? (
              <ButtonV2 size="sm" loading={busyAction === 'submit'} disabled={!isReady} onClick={() => void submitForApproval()}>
                Submit approval
              </ButtonV2>
            ) : null}
            {hiringCase.status === 'Pending Final Approval' ? (
              <ButtonV2 size="sm" loading={busyAction === 'Approve'} onClick={() => triggerFinalApproval('Approve')}>
                Approve
              </ButtonV2>
            ) : null}
            {canConfirmJoining && (hiringCase.status === 'Awaiting Joining' || hiringCase.status === 'Postponed') && joiningBlockers.length === 0 ? (
              <>
                <label className="rf2-hc__date-field">
                  <span>Actual joining date</span>
                  <input
                    type="date"
                    aria-label="Actual joining date"
                    value={actualJoiningDate}
                    onChange={(e) => setActualJoiningDate(e.target.value)}
                    className="rf2-hc__date-input"
                  />
                </label>
                <ButtonV2 size="sm" loading={busyAction === 'joining'} disabled={!isReady} onClick={triggerConfirmJoining}>
                  Record actual joining
                </ButtonV2>
                <label className="rf2-hc__date-field">
                  <span>Postpone to</span>
                  <input
                    type="date"
                    aria-label="Postpone expected joining date"
                    value={postponedDate}
                    onChange={(e) => setPostponedDate(e.target.value)}
                    className="rf2-hc__date-input"
                  />
                </label>
                <ButtonV2 kind="secondary" size="sm" loading={busyAction === 'postpone'} onClick={triggerPostponeJoining}>
                  Postpone joining
                </ButtonV2>
              </>
            ) : null}
            {canConfirmJoining && (hiringCase.status === 'Awaiting Joining' || hiringCase.status === 'Postponed') ? (
              <ButtonV2 kind="danger-outline" size="sm" loading={busyAction === 'noshow'} onClick={triggerMarkNoShow}>
                Record No-show
              </ButtonV2>
            ) : null}
            {hiringCase.applicationId ? (
              <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={withReturnTo(`/applications/${hiringCase.applicationId}`, back)}>
                Application
              </Link>
            ) : null}
          </div>
        )}
      </section>

      <div className={licenseOnly ? 'rf2-hc__grid' : 'rf2-hc__grid rf2-hc__grid--with-aside'}>
        <div className="rf2-hc__col">
          {(hiringCase.outstandingActions ?? []).length > 0 ? (
            <section className="rf2-hc__card rf2-hc__card--warning" aria-label="Outstanding actions">
              <h2 className="rf2-hc__card-title">Outstanding actions &amp; owners</h2>
              <ul className="rf2-hc__list">
                {(hiringCase.outstandingActions ?? []).map((item, idx) => (
                  <li key={idx}>
                    <strong>{item.item}</strong> ({item.status}) — Owner: {item.ownerName}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {(hiringCase.postponements ?? []).length > 0 ? (
            <section className="rf2-hc__card" aria-label="Postponement history">
              <h2 className="rf2-hc__card-title">Joining postponement history</h2>
              <ul className="rf2-hc__list">
                {(hiringCase.postponements ?? []).map((p) => (
                  <li key={p.id}>
                    {p.previousDate ? new Date(p.previousDate).toLocaleDateString('en-GB') : 'Unset'} →{' '}
                    <strong>{new Date(p.newDate).toLocaleDateString('en-GB')}</strong>
                    {p.reason ? ` · ${p.reason}` : ''}
                    {p.postponedByName ? ` (${p.postponedByName})` : ''}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="rf2-hc__card" aria-label="Checks readiness">
            <div className="rf2-hc__card-head">
              <h2 className="rf2-hc__card-title">Checks</h2>
              <StatusChip tone={complianceTone} label={`${compliancePercentage}%`} />
            </div>
            <div
              className="rf2-hc__meter"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={compliancePercentage}
              aria-label="Compliance checklist progress"
            >
              <div className="rf2-hc__meter-fill" data-tone={complianceTone} style={{ width: `${compliancePercentage}%` }} />
            </div>
          </section>

          <section id="checklist">
            <JoiningChecklist
              hiringCaseId={hiringCase.id}
              candidateName={hiringCase.candidateName ?? 'Candidate'}
              items={checklistItems}
              hiringCaseStatus={hiringCase.status}
              canConfirmJoining={!licenseOnly && canConfirmJoining && joiningBlockers.length === 0}
              approvedHeadcount={hiringCase.approvedHeadcount}
              joinedHeadcount={hiringCase.joinedHeadcount}
              onItemToggle={handleItemToggle}
              onConfirmJoining={recordJoining}
              onItemNoteSave={handleItemNoteSave}
            />
          </section>

          <details open className="rf2-hc__details">
            <summary className="rf2-hc__summary">
              <div className="rf2-hc__actions">
                <MessageSquare size={16} aria-hidden="true" />
                <div>
                  <h2 className="rf2-hc__card-title">Activity &amp; Notes</h2>
                  <p className="rf2-hc__card-sub">Approvals, checks, and notes.</p>
                </div>
              </div>
              <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <div className="rf2-hc__details-body">
              {caseRes.isRefreshing ? (
                <SkeletonV2 lines={3} label="Refreshing activity…" />
              ) : (
                <ActivityFeed
                  entityType="hiringCase"
                  entityId={id}
                  entries={hiringFeedEntries}
                  onRefresh={reloadCase}
                />
              )}
            </div>
          </details>
        </div>

        {licenseOnly ? null : (
          <aside className="rf2-hc__col" aria-label="Hiring case approvals and metadata">
            <section className="rf2-hc__card">
              <div className="rf2-hc__card-head">
                <div>
                  <h2 className="rf2-hc__card-title">Approvals</h2>
                  <p className="rf2-hc__card-sub">Recorded sign-offs.</p>
                </div>
              </div>
              <ActivityTimeline items={approvalTimelineItems} />
            </section>

            <section className="rf2-hc__card">
              <div className="rf2-hc__card-head">
                <div>
                  <h2 className="rf2-hc__card-title">Case</h2>
                  <p className="rf2-hc__card-sub">Owner and dates.</p>
                </div>
              </div>
              <dl className="rf2-hc__facts">
                <div>
                  <dt>Owner</dt>
                  <dd>{hiringCase.ownerName?.trim() || hiringCase.ownerUserId || 'Unassigned'}</dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>{hiringCase.createdAt ? new Date(hiringCase.createdAt).toLocaleDateString('en-GB') : '—'}</dd>
                </div>
              </dl>
            </section>
          </aside>
        )}
      </div>

      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        onClose={() => setConfirmDialog(initialConfirmState)}
        onConfirm={confirmDialog.action}
        title={confirmDialog.title}
        description={confirmDialog.description}
        confirmLabel={confirmDialog.confirmLabel}
        tone={confirmDialog.tone}
        icon={confirmDialog.icon}
        withComment={confirmDialog.withComment}
        commentPlaceholder={confirmDialog.commentPlaceholder}
        isLoading={busyAction !== null}
      />
    </div>
  );
}

export { HiringCasePage as HiringCaseDetailV2 };
