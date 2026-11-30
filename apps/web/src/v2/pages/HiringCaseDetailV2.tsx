import { useCallback, useEffect, useRef, useState } from 'react';
import { isForbiddenError } from '../../utils/vacancyAccess';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { getApi, patchApi, postApi } from '../../api/client';
import type { HiringCase, ComplianceStatus } from '@recruitflow/contracts';
import { PageFrame } from '../../components/ui/PageFrame';
import { PageState } from '../../components/ui/PageState';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { ActivityTimeline } from '../../components/ui/ActivityTimeline';
import { ProgressBar } from '../../components/ui/ProgressBar';
import { StatusBadge } from '../../components/StatusBadge';
import { CalendarCheck, CheckCircle2, ClipboardCheck, ShieldCheck } from 'lucide-react';
import { Icon, type IconName } from '../../components/Icon';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ListSkeleton } from '../../components/ui/Skeleton';
import { ActivityFeed, type FeedEntry } from '../../components/candidate/ActivityFeed';
import { JoiningChecklist, cairoCalendarDate, isExpiredRequiredLicence, joiningBlockerSentences, requirementCleared, type ComplianceItem } from '../../components/candidate/JoiningChecklist';
import { useAuth } from '../../auth/AuthContext';
import { useV2Shell } from '../../components/v2/shell/AppShellV2';
import { useSetBreadcrumbTitle } from '../../context/BreadcrumbContext';
import { routeActor } from '../destinations';
import { allowedReturn, withReturnTo } from '../returnTarget';
import { resolveSeat } from '../seat';
import '../../pages/PageEnhancementsV2.css';
import { isLicenseCheckOnly, LICENSE_SCOPE_TEXT } from '../../utils/licenseCheck';

function getErrorMessage(error: unknown): string {
  if ((error as { code?: string } | null)?.code === 'LICENSE_CHECK_SCOPE') return LICENSE_SCOPE_TEXT;
  return error instanceof Error ? error.message : 'An unexpected error occurred.';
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
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const shellSeat = useV2Shell()?.seat;
  const seat = shellSeat ?? resolveSeat(user);
  const back = allowedReturn(searchParams.get('returnTo'), routeActor(seat, user));
  const backHref = back ?? '/hires';
  const licenseOnly = isLicenseCheckOnly(user?.permissions, (user?.roles ?? []).some((r) => r.code === 'ADMINISTRATOR'));
  const [hiringCase, setHiringCase] = useState<HiringCaseDetail | null>(null);
  const hiringCaseRef = useRef(hiringCase);
  hiringCaseRef.current = hiringCase;
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forbidden403, setIsForbiddenError] = useState(false);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmState>(initialConfirmState);
  const [actualJoiningDate, setActualJoiningDate] = useState<string>(() => cairoCalendarDate(new Date()));
  const [postponedDate, setPostponedDate] = useState<string>(() => cairoCalendarDate(new Date(Date.now() + 7 * 86_400_000)));

  useSetBreadcrumbTitle(
    hiringCase?.candidateName
      ? `${hiringCase.candidateName} - Hire`
      : 'Hiring Case'
  );

  const canConfirmJoining = Boolean(user?.permissions?.includes('RECORD_ACTUAL_JOINING'));

  const loadCase = useCallback(async () => {
    if (!id) return;
    if (hiringCaseRef.current) {
      setIsRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      setHiringCase(await getApi<HiringCaseDetail>(`/hiring/${id}`));
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
      setIsForbiddenError(isForbiddenError(reason));
    } finally {
      setLoading(false);
      setIsRefreshing(false);
    }
  }, [id]);

  useEffect(() => {
    void loadCase();
  }, [loadCase]);

  const submitForApproval = async () => {
    if (!id) return;
    setBusyAction('submit');
    setError(null);
    setActionMessage(null);
    try {
      await postApi(`/hiring/${id}/submit`);
      setActionMessage('Hiring case submitted for final approval.');
      await loadCase();
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
    } finally {
      setBusyAction(null);
    }
  };

  const handleItemToggle = async (itemId: string, isCompleted: boolean) => {
    if (!id) return;
    const status: ComplianceStatus = isCompleted ? 'Verified' : 'Pending';
    try {
      await patchApi(`/hiring/${id}/compliance/${itemId}`, { status });
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
      return;
    }
    await loadCase();
  };

  const handleItemNoteSave = async (itemId: string, notes: string) => {
    if (!id || !hiringCase) return;
    const req = (hiringCase.complianceRequirements ?? []).find((i) => i.id === itemId);
    const label = req?.name ?? 'Compliance Item';
    try {
      await patchApi(`/hiring/${id}/compliance/${itemId}`, {
        status: (req?.status ?? 'Pending') as ComplianceStatus,
        verificationNote: notes,
      });
      setActionMessage(`Saved verification details for ${label}.`);
      await loadCase();
    } catch (reason: unknown) {
      setError(getErrorMessage(reason));
    }
  };

  const recordJoining = async () => {
    if (!id) return;
    const result = await postApi<{ alreadyJoined?: boolean }>(`/hiring/${id}/joining`, {
      status: 'Joined',
      actualJoiningDate: actualJoiningDate && /^\d{4}-\d{2}-\d{2}$/.test(actualJoiningDate) ? `${actualJoiningDate}T00:00:00.000Z` : new Date().toISOString(),
    });
    setActionMessage(result?.alreadyJoined
      ? 'This hire was already recorded. The completed-hire count did not change.'
      : 'Joining recorded once. The completed-hire count increased by one.');
    await loadCase();
  };

  const handleConfirmJoining = async () => {
    await recordJoining();
  };

  const triggerFinalApproval = (decision: 'Approve' | 'Reject') => {
    if (!id || !hiringCase) return;
    const isApprove = decision === 'Approve';
    setConfirmDialog({
      isOpen: true,
      title: isApprove ? `Grant Final Hiring Approval — ${hiringCase.candidateName ?? '—'}` : `Reject Hiring Case — ${hiringCase.candidateName ?? '—'}`,
      description: isApprove
        ? `Approve ${hiringCase.candidateName ?? '—'} for ${hiringCase.positionTitle ?? '—'}. The case moves to Awaiting Joining. The completed-hire count stays the same until the responsible recruiter records joining.`
        : `Rejecting this hiring case will halt candidate onboarding.`,
      confirmLabel: isApprove ? 'Grant Approval' : 'Reject Case',
      tone: isApprove ? 'success' : 'danger',
      icon: isApprove ? 'check-circle' : 'alert-triangle',
      withComment: true,
      commentPlaceholder: isApprove ? 'Optional executive approval notes...' : 'Reason for rejection...',
      action: async (comment?: string) => {
        setBusyAction(decision);
        setError(null);
        setActionMessage(null);
        try {
          await postApi(`/hiring/${id}/final-approval`, { decision, comment });
          setActionMessage(`Final approval ${decision.toLowerCase()}d successfully.`);
          await loadCase();
        } catch (reason: unknown) {
          setError(getErrorMessage(reason));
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
      commentPlaceholder: 'Reason for postponing actual joining...',
      action: async (comment?: string) => {
        setBusyAction('postpone');
        setError(null);
        setActionMessage(null);
        try {
          await postApi(`/hiring/${id}/joining`, {
            status: 'Postponed',
            plannedJoiningDate: `${postponedDate}T00:00:00.000Z`,
            ...(comment?.trim() ? { notes: comment.trim() } : {}),
          });
          setActionMessage(`Expected joining postponed to ${postponedDate}.`);
          await loadCase();
        } catch (reason: unknown) {
          setError(getErrorMessage(reason));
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
        setError(null);
        setActionMessage(null);
        try {
          await recordJoining();
        } catch (reason: unknown) {
          setError(getErrorMessage(reason));
        } finally {
          setBusyAction(null);
          setConfirmDialog(initialConfirmState);
        }
      },
    });
  };

  if (loading) {
    return (
      <PageFrame title="Hire">
        <PageState kind="loading" title="Loading hiring case" description="Fetching pre-hire readiness checklist." />
      </PageFrame>
    );
  }

  if (!hiringCase) {
    const isForbidden = forbidden403 || error?.toLowerCase().includes('denied') || error?.toLowerCase().includes('permission') || error?.includes('403');
    return (
      <PageFrame title="Hire">
        {isForbidden ? (
          <PageState
            kind="forbidden"
            title="Access restricted"
            description="You do not have permission to view this hiring case."
            actionLabel="Back to hires"
            onAction={() => navigate(backHref)}
          />
        ) : (
          <PageState
            kind="empty"
            title="Hire not found"
            description="This hiring case does not exist or was removed."
            actionLabel="Back to hires"
            onAction={() => navigate(backHref)}
          />
        )}
      </PageFrame>
    );
  }

  // LICENSE_CHECK-only users see (and verify) licence items only.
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

  // Plain derivation (not a hook) so it stays valid below the early returns.
  const hiringFeedEntries: FeedEntry[] = (() => {
    if (!hiringCase) return [];

    const entries: FeedEntry[] = [];

    // 1. Approvals mapping
    if (hiringCase.approvals && hiringCase.approvals.length > 0) {
      for (const app of hiringCase.approvals) {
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
    }

    // 2. Compliance status changes
    if (hiringCase.complianceRequirements && hiringCase.complianceRequirements.length > 0) {
      for (const req of hiringCase.complianceRequirements) {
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
    }

    // 3. Case creation system event
    if (hiringCase.createdAt) {
      entries.push({
        type: 'system',
        id: `case-created-${hiringCase.id}`,
        label: `Hiring case initiated with status: ${hiringCase.status}`,
        createdAt: hiringCase.createdAt,
      });
    }

    // 4. Joining event if recorded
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

  return (
    <PageFrame
      title={hiringCase.candidateName ?? 'Hire'}
      description={`${hiringCase.positionTitle ?? 'Role'} · ${hiringCase.branchName ?? '—'} · ${hiringCase.status}`}
      actions={
        <>
          <StatusBadge status={hiringCase.status} />
          <Button variant="ghost" size="sm" asChild>
            <Link to={backHref}>
              <Icon name="arrow-left" size={13} />
              Back
            </Link>
          </Button>
          {!licenseOnly && hiringCase.status === 'Pending Compliance' && (
            <Button
              variant="primary"
              size="sm"
              loading={busyAction === 'submit'}
              loadingLabel="Submitting"
              disabled={!isReady}
              onClick={() => void submitForApproval()}
            >
              Submit approval
            </Button>
          )}
          {!licenseOnly && hiringCase.status === 'Pending Final Approval' && (
            <>
              <Button
                variant="danger"
                size="sm"
                loading={busyAction === 'Reject'}
                loadingLabel="Rejecting"
                onClick={() => triggerFinalApproval('Reject')}
              >
                Reject
              </Button>
              <Button
                variant="success"
                size="sm"
                loading={busyAction === 'Approve'}
                loadingLabel="Approving"
                onClick={() => triggerFinalApproval('Approve')}
              >
                Approve
              </Button>
            </>
          )}
          {!licenseOnly && canConfirmJoining && (hiringCase.status === 'Awaiting Joining' || hiringCase.status === 'Postponed') && joiningBlockers.length === 0 && (
            <Button
              variant="success"
              size="sm"
              loading={busyAction === 'joining'}
              loadingLabel="Recording"
              disabled={!isReady}
              title={!isReady ? 'Verify required checks before recording joining' : undefined}
              onClick={triggerConfirmJoining}
            >
              Record actual joining
            </Button>
          )}
        </>
      }
    >
      {actionMessage && (
        <Alert tone="success" title="Success">
          {actionMessage}
        </Alert>
      )}

      {error && (
        <Alert
          tone="danger"
          title="Error"
          action={
            <Button variant="outline" size="sm" onClick={() => void loadCase()}>
              Retry
            </Button>
          }
        >
          {error}
        </Alert>
      )}

      {!isReady && hiringCase.status === 'Awaiting Joining' && (
        <Alert tone="warning" title="Checks still open">
          {requiredCount - verifiedCount} required item{requiredCount - verifiedCount === 1 ? '' : 's'} must be verified before confirming joining.
        </Alert>
      )}

      {!isReady && hiringCase.status === 'Pending Compliance' && (
        <Alert tone="warning" title="Complete the checklist">
          Verify required items before submitting for approval.
        </Alert>
      )}

      <ol className="mb-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4" aria-label="Joining case steps">
        {[
          { label: '1. Pre-hire checks', state: hiringCase.status === 'Pending Compliance' ? (isReady ? 'done' : 'current') : 'done', icon: ClipboardCheck },
          { label: '2. Final approval', state: hiringCase.status === 'Pending Compliance' ? 'later' : hiringCase.status === 'Pending Final Approval' ? 'current' : 'done', icon: ShieldCheck },
          { label: '3. Joining readiness', state: hiringCase.status === 'Awaiting Joining' || hiringCase.status === 'Postponed' ? 'current' : hiringCase.status === 'Joined' ? 'done' : 'later', icon: CalendarCheck },
          { label: '4. Joined on file', state: hiringCase.status === 'Joined' ? 'done' : 'later', icon: CheckCircle2 },
        ].map((step) => {
          const StepIcon = step.icon;
          const toneCls = step.state === 'done'
            ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
            : step.state === 'current'
              ? 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300'
              : 'border-slate-200 bg-slate-50 text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400';
          return (
            <li key={step.label} className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold ${toneCls}`}>
              <StepIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{step.label}</span>
            </li>
          );
        })}
      </ol>

      <div className="mb-4 flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:bg-slate-900">
        <div>
          <p className="text-[11px] font-semibold text-slate-500">Next</p>
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            {hiringCase.status === 'Pending Compliance'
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
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="secondary" size="sm" asChild>
                <Link to={withReturnTo(`/applications/${hiringCase.applicationId}?drawer=prehire`, back)}>Open pre-hire file</Link>
              </Button>
            </div>
          ) : null
        ) : <div className="flex shrink-0 items-center gap-2">
          {hiringCase.status === 'Pending Compliance' && (
            <Button variant="primary" size="sm" loading={busyAction === 'submit'} disabled={!isReady} onClick={() => void submitForApproval()}>
              Submit approval
            </Button>
          )}
          {hiringCase.status === 'Pending Final Approval' && (
            <Button variant="primary" size="sm" loading={busyAction === 'Approve'} onClick={() => triggerFinalApproval('Approve')}>
              Approve
            </Button>
          )}
          {canConfirmJoining && (hiringCase.status === 'Awaiting Joining' || hiringCase.status === 'Postponed') && joiningBlockers.length === 0 && (
            <>
              <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                <span>Actual joining date</span>
                <input
                  type="date"
                  aria-label="Actual joining date"
                  value={actualJoiningDate}
                  onChange={(e) => setActualJoiningDate(e.target.value)}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </label>
              <Button variant="primary" size="sm" loading={busyAction === 'joining'} disabled={!isReady} onClick={triggerConfirmJoining}>
                Record actual joining
              </Button>
              <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                <span>Postpone to</span>
                <input
                  type="date"
                  aria-label="Postpone expected joining date"
                  value={postponedDate}
                  onChange={(e) => setPostponedDate(e.target.value)}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
              </label>
              <Button variant="secondary" size="sm" loading={busyAction === 'postpone'} onClick={triggerPostponeJoining}>
                Postpone joining
              </Button>
            </>
          )}
          {hiringCase.applicationId && (
            <Button variant="secondary" size="sm" asChild>
              <Link to={withReturnTo(`/applications/${hiringCase.applicationId}`, back)}>Application</Link>
            </Button>
          )}
        </div>}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className={licenseOnly ? 'flex flex-col gap-6 lg:col-span-3' : 'lg:col-span-2 flex flex-col gap-6'}>
          {(hiringCase.outstandingActions ?? []).length > 0 && (
            <section className="rf-panel rounded-2xl border border-amber-300/70 bg-amber-50/40 p-5 shadow-xs dark:border-amber-700/50 dark:bg-amber-950/20" aria-label="Outstanding actions">
              <h3 className="text-xs font-bold text-rf-ink m-0 mb-2">Outstanding actions &amp; owners</h3>
              <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-200">
                {(hiringCase.outstandingActions ?? []).map((item, idx) => (
                  <li key={idx}>
                    <strong>{item.item}</strong> ({item.status}) — Owner: {item.ownerName}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(hiringCase.postponements ?? []).length > 0 && (
            <section className="rf-panel rounded-2xl border border-rf-border-subtle/90 bg-white p-5 shadow-xs" aria-label="Postponement history">
              <h3 className="text-xs font-bold text-rf-ink m-0 mb-2">Joining postponement history</h3>
              <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
                {(hiringCase.postponements ?? []).map((p) => (
                  <li key={p.id}>
                    {p.previousDate ? new Date(p.previousDate).toLocaleDateString('en-GB') : 'Unset'} → <strong>{new Date(p.newDate).toLocaleDateString('en-GB')}</strong>
                    {p.reason ? ` · ${p.reason}` : ''}{p.postponedByName ? ` (${p.postponedByName})` : ''}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Compliance Progress Bar */}
          <section className="rf-panel rounded-2xl border border-rf-border-subtle/90 bg-white p-5 shadow-xs">
            <div className="flex justify-between items-center mb-2">
              <h3 className="text-xs font-bold text-rf-ink m-0">Checks</h3>
              <span className="text-xs font-bold text-rf-ink">{compliancePercentage}%</span>
            </div>
            <ProgressBar value={compliancePercentage} max={100} tone={complianceTone} />
          </section>

          {/* Compliance Checklist */}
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
              onConfirmJoining={handleConfirmJoining}
              onItemNoteSave={handleItemNoteSave}
            />
          </section>

          {/* Collapsible Activity Section */}
          <details
            open
            className="rf-panel rounded-2xl border border-rf-border-subtle/90 bg-white shadow-xs overflow-hidden group"
          >
            <summary className="p-4 border-b border-rf-border-subtle bg-rf-surface-subtle/50 cursor-pointer flex items-center justify-between select-none list-none [&::-webkit-details-marker]:hidden">
              <div className="flex items-center gap-2.5">
                <Icon name="chat" size={16} className="text-rf-ink-muted shrink-0" />
                <div>
                  <h3 className="text-xs font-bold text-rf-ink m-0">Activity &amp; Notes</h3>
                  <p className="text-[11px] text-rf-ink-muted font-medium m-0 mt-0.5">
                    Approvals, checks, and notes.
                  </p>
                </div>
              </div>
              <Icon
                name="chevron-down"
                size={16}
                className="text-rf-ink-muted transition-transform group-open:rotate-180 shrink-0"
              />
            </summary>
            <div className="p-5">
              {isRefreshing ? (
                <ListSkeleton count={3} />
              ) : (
                <ActivityFeed
                  entityType="hiringCase"
                  entityId={id!}
                  entries={hiringFeedEntries}
                  onRefresh={loadCase}
                />
              )}
            </div>
          </details>
        </div>

        {licenseOnly ? null : <aside className="flex flex-col gap-6">
          <section className="rf-panel rf-detail-hero rounded-2xl border border-rf-border-subtle/90 bg-white p-5 shadow-xs">
            <div className="pb-3 border-b border-rf-border-subtle mb-4">
              <h3 className="text-xs font-bold text-rf-ink m-0">Approvals</h3>
              <p className="text-[11px] text-rf-ink-muted font-medium m-0 mt-0.5">Recorded sign-offs.</p>
            </div>
            <div className="flex flex-col gap-3">
              <ActivityTimeline items={approvalTimelineItems} />
            </div>
          </section>

          <section className="rf-panel rounded-2xl border border-rf-border-subtle/90 bg-white p-5 shadow-xs">
            <div className="pb-3 border-b border-rf-border-subtle mb-4">
              <h3 className="text-xs font-bold text-rf-ink m-0">Case</h3>
              <p className="text-[11px] text-rf-ink-muted font-medium m-0 mt-0.5">Owner and dates.</p>
            </div>
            <div className="grid grid-cols-1 gap-3 text-xs">
              <div>
                <span className="text-[11px] text-rf-ink-muted font-medium block mb-0.5">Owner</span>
                <strong className="text-rf-ink font-bold">{hiringCase.ownerName?.trim() || hiringCase.ownerUserId || 'Unassigned'}</strong>
              </div>
              <div>
                <span className="text-[11px] text-rf-ink-muted font-medium block mb-0.5">Created</span>
                <strong className="text-rf-ink font-bold">{hiringCase.createdAt ? new Date(hiringCase.createdAt).toLocaleDateString('en-GB') : '—'}</strong>
              </div>
            </div>
          </section>
        </aside>}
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
    </PageFrame>
  );
}
export { HiringCasePage as HiringCaseDetailV2 };
