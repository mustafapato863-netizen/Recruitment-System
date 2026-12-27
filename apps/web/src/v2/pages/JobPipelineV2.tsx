import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { allowedReturn, usePageReturn, withInterviewReturnTo, withReturnTo } from '../returnTarget';
import { routeActor } from '../destinations';
import { resolveSeat } from '../seat';
import { useV2Shell } from '../../components/v2/shell/AppShellV2';
import { useDndContext } from '@dnd-kit/core';
import { Archive, ArrowLeft, BriefcaseBusiness, Building2, CalendarDays, ChevronDown, CircleAlert, CircleX, Clock, Ellipsis, LayoutGrid, List, LoaderCircle, MoveRight, Pause, Play, RotateCw, Search, Upload, UserRound, UserSearch, UsersRound } from 'lucide-react';
import { Kanban, KanbanBoard, KanbanColumn, KanbanColumnContent, KanbanItem, KanbanItemHandle, KanbanOverlay, type KanbanMoveEvent } from '../../components/ui/kanban';
import { ButtonV2, EmptyStateV2, ForbiddenStateV2, InputV2, SelectV2, SkeletonV2, StatusChip } from '../../components/v2';
import { patchApi } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import {
  ACCEPTING_JOB_STATUSES, boardLabel, boardStages, MOVE_GATE_HINT, pipelineStep, canChangeJobStatus, cardFileHref, cardNextAction, changeJobStatus, errorMessage, fetchAssignable, gateRefusesMove, isRedactedJob, isStaleStage, jobActions, jobErrorFromError, jobOwner, jobTitle, loadClosedFiles, loadJobBoard, moveCheck, pauseJob, savePipelineSourceSet, updateJobBlocker,
  type AssignablePerson, type BoardApplication, type BoardStage, type JobBoard, type JobDetail,
} from '../api/jobs';
import { GATE_COPY, type GateCode } from '../api/gates';
import { getInitials } from '../userIdentity';
import { deviceTimeZone } from '../utils/deviceTime';
import { readinessOverdue, workflowOwner } from '../api/readiness';
import { JobStatusDrawer } from '../drawers/JobStatusDrawer';
import { SuggestDrawer } from '../drawers/SuggestDrawer';
import { HoldDurationBadge } from '../components/HoldDurationBadge';
import { STATUS_LABEL, STATUS_TONE, formatDay } from './OpenJobsV2';
import { useCachedResource } from '../api/useCachedResource';
import './jobs.css';

type State = { kind: 'loading' } | { kind: 'ready'; board: JobBoard } | { kind: 'error'; message: string } | { kind: 'forbidden'; message?: string } | { kind: 'missing' };
type Toast = { tone: 'danger' | 'success'; title: string; body?: string } | null;

export function cardName(a: BoardApplication): string {
  const n = `${a.candidate?.firstName ?? ''} ${a.candidate?.lastName ?? ''}`.trim();
  return n || a.applicationCode;
}
/** Card badge for the gate blocking the next move (B5 gates[]). */
const GATE_BADGE: Record<string, string> = { 'screen-note': 'Screen note missing', scorecard: 'Scorecard missing', 'offer-accepted': 'Offer not accepted yet', 'joining-checks': 'Joining checks open' };
/** "13 Oct, 10:00–11:00" in device local time. */
export function formatSlot(startAt: string, endAt: string): string {
  const s = new Date(startAt); const e = new Date(endAt);
  if (Number.isNaN(s.getTime())) return '';
  const tz = deviceTimeZone();
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short' }).format(s);
  const t = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  return `${day}, ${t(s)}${Number.isNaN(e.getTime()) ? '' : `–${t(e)}`}`;
}
function cardRole(app: BoardApplication): string | null {
  const title = app.candidate?.currentTitle?.trim();
  return title || null;
}
/** File code, applied day, and source. Contact details and pay stay off the card. */
function cardFacts(app: BoardApplication): { code: string; applied: string; source: string } {
  return {
    code: app.applicationCode?.trim() || '',
    applied: app.appliedAt ? `Applied ${formatDay(app.appliedAt)}` : '',
    source: app.source?.trim() || '',
  };
}
/** Latest activity, except a bare note or update line that does not say what changed. */
function cardActivity(app: BoardApplication): string | null {
  const label = app.lastActivityLabel?.trim();
  if (!label || /^(note added|application updated)$/i.test(label)) return null;
  return `${label}${app.lastActivityAt ? ` · ${formatDay(app.lastActivityAt)}` : ''}`;
}

function pipelineActionHref(app: BoardApplication, job: JobDetail, pageReturn: string | null) {
  const href = cardFileHref(app, job);
  return href.startsWith('/interviews/') ? withInterviewReturnTo(href, pageReturn) : withReturnTo(href, pageReturn);
}

/** Job-scoped scan. `stage` stays a return target; the toolbar stage filter is `filterStage`. */
function filterPipelineApps(apps: BoardApplication[], filters: { q: string; stageFilter: string; blockerFilter: string }): BoardApplication[] {
  const needle = filters.q.trim().toLowerCase();
  return apps.filter((app) => {
    if (needle) {
      const hay = [cardName(app), app.applicationCode, app.candidate?.currentTitle, app.source, app.lastActivityLabel,
        app.primaryRecruiterName, workflowOwner(app.readiness), app.readiness?.nextAction.label].join('\n').toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    if (filters.stageFilter && app.stage !== filters.stageFilter) return false;
    switch (filters.blockerFilter) {
      case 'blocked': return pipelineStep(app).blocked;
      case 'ready': return !pipelineStep(app).blocked;
      case 'approval': return pipelineStep(app).waiting;
      case 'scorecards': return pipelineStep(app).scorecards;
      case 'overdue': return readinessOverdue(app.readiness);
      default: return true;
    }
  });
}

/** Job pipeline, with manager status actions and a link to guided CV intake. */
export function JobPipelineV2() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const pageReturn = usePageReturn();
  const [params, setParams] = useSearchParams();
  const drawer = params.get('drawer');
  const fullMatching = drawer === 'matching';
  const q = params.get('q') ?? '';
  const stageFilter = params.get('filterStage') ?? '';
  const blockerFilter = params.get('blocked') ?? '';
  const view = params.get('view') === 'list' ? 'list' : 'board';
  const [attempt, setAttempt] = useState(0);
  const [moving, setMoving] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [closedOpen, setClosedOpen] = useState(false);
  const [changingStatus, setChangingStatus] = useState(false);
  const [lifecycleFeedback, setLifecycleFeedback] = useState<{ jobId: string; message: string; kind: 'paused' | 'resumed' | 'error' } | null>(null);
  const filtersRef = useRef<HTMLDivElement>(null);
  const { user } = useAuth();
  const boardRes = useCachedResource<JobBoard>({
    key: `job-board:${id}`,
    enabled: Boolean(id),
    attempt,
    userId: user?.id ?? null,
    fetcher: () => loadJobBoard(id),
  });
  const state: State = useMemo(() => (
    boardRes.kind === 'loading'
      ? { kind: 'loading' }
      : boardRes.kind === 'error'
        ? ((boardRes.error as { statusCode?: number })?.statusCode === 403
            ? { kind: 'forbidden', message: (boardRes.error as { message?: string })?.message }
            : (boardRes.error as { statusCode?: number })?.statusCode === 404
              ? { kind: 'missing' }
              : { kind: 'error', message: (boardRes.error as { message?: string })?.message || 'Something went wrong.' })
        : { kind: 'ready', board: boardRes.data }
  ), [boardRes]);
  const savedJobsBackHref = allowedReturn(params.get('returnTo'), routeActor(resolveSeat(user), user)) ?? '/vacancies';
  const feedback = lifecycleFeedback?.jobId === id ? lifecycleFeedback : null;
  const openJobsReturn = new URL(savedJobsBackHref, window.location.origin);
  if (feedback?.kind === 'resumed' && openJobsReturn.searchParams.get('status') === 'hold') {
    openJobsReturn.searchParams.delete('status');
  }
  const jobsBackHref = openJobsReturn.pathname + openJobsReturn.search;
  const shell = useV2Shell();
  const seat = resolveSeat(user);
  const isManager = seat === 'manager' && (!shell || shell.seat === 'manager');
  const me = user ? { id: user.id, isAdmin: seat === 'admin', isManager } : null;
  const [reports, setReports] = useState<AssignablePerson[] | null>(null);
  const boardOwnerId = state.kind === 'ready' && !isRedactedJob(state.board.job) ? jobOwner(state.board.job)?.id ?? null : null;
  useEffect(() => {
    if (!isManager || !boardOwnerId || !user || boardOwnerId === user.id) return;
    let live = true;
    fetchAssignable().then((r) => { if (live) setReports(r); }).catch(() => { if (live) setReports([]); });
    return () => { live = false; };
  }, [boardOwnerId, isManager, user]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && !drawer) reload();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [drawer, reload]);
  const updateFilter = (key: 'q' | 'filterStage' | 'blocked' | 'view', value: string) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      const omit = value === '' || (key === 'view' && value === 'board');
      if (omit) next.delete(key);
      else next.set(key, value);
      return next;
    }, { replace: true });
  };
  useEffect(() => {
    if (state.kind !== 'ready' || isRedactedJob(state.board.job)) return;
    const visible = filterPipelineApps(state.board.apps, { q, stageFilter, blockerFilter });
    savePipelineSourceSet({
      vacancyId: state.board.job.id,
      applicationIds: visible.map((app) => app.id),
      returnHref: pageReturn ?? `/vacancies/${encodeURIComponent(state.board.job.id)}`,
    });
  }, [state, q, stageFilter, blockerFilter, pageReturn]);

  const setDrawer = (d: string | null) => {
    const next = new URLSearchParams(params);
    if (d) next.set('drawer', d); else next.delete('drawer');
    setParams(next, { replace: false });
  };

  const togglePause = async (job: JobDetail) => {
    if (changingStatus) return;
    const resuming = job.status === 'On Hold';
    setChangingStatus(true);
    setLifecycleFeedback(null);
    try {
      const updated = resuming
        ? await changeJobStatus(job.id, 'reopen', { reason: 'Resumed from the job pipeline' })
        : await pauseJob(job.id);
      if (state.kind === 'ready' && state.board.job.id === job.id && !isRedactedJob(state.board.job)) {
        boardRes.setData({
          ...state.board,
          job: { ...state.board.job, status: updated.status, heldAt: updated.heldAt ?? null, holdUntil: null },
        });
      }
      const message = resuming
        ? ACCEPTING_JOB_STATUSES.includes(updated.status) ? 'Job resumed and available in Open jobs.' : 'Job resumed.'
        : 'Job paused. New applications are paused.';
      setLifecycleFeedback({ jobId: job.id, kind: resuming ? 'resumed' : 'paused', message });
    } catch (err) {
      setLifecycleFeedback({
        jobId: job.id,
        kind: 'error',
        message: errorMessage(err, resuming ? 'Could not resume the job.' : 'Could not pause the job.'),
      });
    } finally {
      reload();
      setChangingStatus(false);
    }
  };

  const move = async (app: BoardApplication, target: BoardStage) => {
    if (state.kind !== 'ready') return;
    const job = state.board.job;
    if (isRedactedJob(job)) return;
    const check = moveCheck(app, target, job);
    const name = cardName(app);
    if (!check.ok) { setToast({ tone: 'danger', title: `Can't move ${name} to ${boardLabel(job, target)}`, body: check.reason }); return; }
    if (gateRefusesMove(app, target, state.board.job)) { navigate(pipelineActionHref(app, job, pageReturn)); return; }
    setMoving(app.id);
    setToast(null);
    try {
      await patchApi(`/applications/${encodeURIComponent(app.id)}/stage`, { stage: target, expectedStage: app.stage, expectedVersion: app.version });
      setToast({ tone: 'success', title: `${name} moved to ${boardLabel(job, target)}` });
      reload();
    } catch (e) {
      const d = jobErrorFromError(e);
      const gate = d && 'gate' in d && d.gate ? GATE_COPY[d.gate as GateCode] : null;
      if (gate) { navigate(pipelineActionHref(app, job, pageReturn)); return; }
      const closedFile = d?.code === 'FILE_CLOSED';
      const body = isStaleStage(e) ? 'Someone changed this file first. The board was refreshed.'
        : closedFile ? `${d?.message || 'This file is closed.'} The board was refreshed.` : errorMessage(e, 'The move failed.');
      setToast({ tone: 'danger', title: `Can't move ${name} to ${boardLabel(job, target)}`, body });
      if (isStaleStage(e) || closedFile) reload();
    } finally { setMoving(null); }
  };

  if (state.kind === 'loading') return <div className="rf2-jobs rf2-pipeline"><SkeletonV2 lines={8} label="Loading the pipeline…" /></div>;
  if (state.kind === 'forbidden') return <div className="rf2-jobs rf2-pipeline"><ForbiddenStateV2 body={state.message || 'Only the job owner and their manager can open this pipeline.'} action={<Link className="rf2-link" to={jobsBackHref}>Back to Open jobs</Link>} /></div>;
  if (state.kind === 'missing') return <div className="rf2-jobs rf2-pipeline"><EmptyStateV2 title="Job not found" body="It may have been removed from your scope." action={<Link className="rf2-link" to={jobsBackHref}>Back to Open jobs</Link>} /></div>;
  if (state.kind === 'error') return <div className="rf2-jobs rf2-pipeline" role="alert"><EmptyStateV2 title="Could not load this pipeline" body={state.message} action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={reload}>Try again</ButtonV2>} /></div>;

  const { job, apps, closed } = state.board;
  if (isRedactedJob(job)) {
    return (
      <div className="rf2-jobs rf2-pipeline">
        <nav aria-label="Breadcrumb" className="rf2-crumbs"><Link to={jobsBackHref}>Open jobs</Link> › <span aria-current="page">{job.title}</span></nav>
        <ForbiddenStateV2 title={`${job.title} is owned by another recruiter`} body={`${job.site?.name ?? 'Site not shown'} · ${job.seats.filled} of ${job.seats.target} seats.`} action={<Link className="rf2-link" to={jobsBackHref}>Back to Open jobs</Link>} />
      </div>
    );
  }
  const title = jobTitle(job);
  const owner = jobOwner(job);
  const accepting = ACCEPTING_JOB_STATUSES.includes(job.status);
  if (drawer === 'import') {
    return <Navigate replace to={withReturnTo(`/vacancies/${encodeURIComponent(job.id)}/upload-cv`, savedJobsBackHref)} />;
  }
  const mayChangeStatus = canChangeJobStatus(job, me, reports);
  const actions = mayChangeStatus ? jobActions(job.status) : [];
  const paused = job.status === 'On Hold';
  const toggleLabel = paused ? 'Resume job' : 'Pause job';
  const canEditFollowUp = Boolean(me && !me.isAdmin);
  const seats = { filled: job.targetChip?.filled ?? job.joinedHeadcount, target: job.targetChip?.target ?? job.approvedHeadcount };
  const due = job.targetChip?.dueDate ?? null;
  const overdue = due ? due < new Date().toISOString().slice(0, 10) : false;
  const matchingApps = filterPipelineApps(apps, { q, stageFilter, blockerFilter: '' });
  const steps = matchingApps.map(pipelineStep);
  const blockedCount = steps.filter(s => s.blocked).length;
  const filteredApps = blockerFilter ? filterPipelineApps(matchingApps, { q: '', stageFilter: '', blockerFilter }) : matchingApps;
  const stages = boardStages(job);
  const columns = Object.fromEntries(stages.map((stage) => [stage, filteredApps.filter((a) => a.stage === stage)])) as Record<BoardStage, BoardApplication[]>;

  const pipeline = fullMatching ? null : (
    <div className="rf2-jobs rf2-pipeline">
      <section className="rf2-panel rf2-jobhead rf2-jobhead--ocean" aria-label="Job summary">
        <div className="rf2-jobhead__hero">
          <svg className="rf2-jobhead__wave" viewBox="0 0 600 220" preserveAspectRatio="none" aria-hidden="true">
            <path d="M40 220 C 160 120, 260 210, 390 95 C 470 25, 535 110, 620 20" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.22" />
            <path d="M70 230 C 190 135, 290 220, 420 110 C 500 40, 560 125, 640 40" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.16" />
            <path d="M10 210 C 140 95, 250 185, 375 75 C 455 5, 520 90, 600 5" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.20" />
          </svg>
          <nav aria-label="Job navigation" className="rf2-crumbs">
            <Link to={jobsBackHref}><ArrowLeft aria-hidden="true" /> Open jobs</Link>
          </nav>
          <div className="rf2-jobhead__id">
            <span className="rf2-jobhead__mark" aria-hidden="true"><BriefcaseBusiness /></span>
            <div className="rf2-jobhead__copy">
              <p className="rf2-jobhead__eyebrow">Saudi German Health · Hiring pipeline</p>
              <h1 className="rf2-jobhead__title">{title}</h1>
              <div className="rf2-jobhead__meta">
                <StatusChip tone={STATUS_TONE[job.status]} label={STATUS_LABEL[job.status]} />
                {job.status === 'On Hold' ? <HoldDurationBadge heldAt={job.heldAt} /> : null}
                {job.branch?.name ? <span><Building2 aria-hidden="true" />{job.branch.name}</span> : null}
                {job.priority === 'Critical' ? <StatusChip tone="danger" label="Critical" /> : null}
                {job.departments?.length ? <span>{job.departments.join(', ')}</span> : job.department ? <span>{job.department}</span> : null}
                {owner?.name ? <span><UserRound aria-hidden="true" />Owner · {owner.name}</span> : null}
                {job.nationalityPreference?.length ? <span>Prefers: {job.nationalityPreference.join(', ')}</span> : null}
              </div>
            </div>
          </div>
          <div className="rf2-jobhead__toolbar">
            {actions.length ? (
              <div className="rf2-jobhead__lifecycle">
                {actions.includes('hold') || actions.includes('reopen') ? (
                  <ButtonV2
                    className="rf2-jobhead__icon-button"
                    kind="secondary"
                    size="lg"
                    data-operation={paused ? 'resume' : 'pause'}
                    aria-label={toggleLabel}
                    title={toggleLabel}
                    aria-disabled={changingStatus || undefined}
                    aria-busy={changingStatus || undefined}
                    icon={changingStatus ? <LoaderCircle className="rf2-spin" /> : paused ? <Play /> : <Pause />}
                    onClick={() => void togglePause(job)}
                  />
                ) : null}
                <ButtonV2
                  className="rf2-jobhead__icon-button"
                  kind="tertiary"
                  size="lg"
                  aria-label="Job status and history"
                  title="Job status and history"
                  icon={<Ellipsis />}
                  onClick={() => setDrawer('status')}
                />
              </div>
            ) : null}
            {me?.isAdmin ? <p className="rf2-jobhead__admin" data-testid="admin-status-note">Change job status in the Admin workspace under Reports → Open jobs.</p> : null}
            <div className="rf2-jobhead__actions">
              <ButtonV2 kind="secondary" icon={<UserSearch />} onClick={() => setDrawer('suggest')}>Suggest from bank</ButtonV2>
              <ButtonV2 icon={<Upload />} onClick={() => navigate(withReturnTo(`/vacancies/${encodeURIComponent(job.id)}/upload-cv`, pageReturn))} disabled={!accepting} aria-describedby={accepting ? undefined : 'import-why'}>Import CVs</ButtonV2>
              {!accepting ? <span id="import-why" className="rf2-sr-only">{job.status === 'On Hold' ? 'A held job takes no new applications.' : `A ${STATUS_LABEL[job.status].toLowerCase()} job takes no new applications.`}</span> : null}
            </div>
          </div>
        </div>
        <dl className="rf2-jobhead__stats">
          <div><dt><BriefcaseBusiness aria-hidden="true" /> Seats</dt><dd className="rf2-num" data-tone={seats.filled > 0 ? 'success' : undefined}>{seats.filled} of {seats.target} filled</dd></div>
          <div><dt><CalendarDays aria-hidden="true" /> Fill by</dt><dd className="rf2-num" data-tone={overdue ? 'warning' : undefined}>{formatDay(due)}</dd></div>
          <div><dt><UsersRound aria-hidden="true" /> Active applications</dt><dd className="rf2-num">{matchingApps.length}</dd></div>
          <div data-attention={blockedCount > 0 || undefined}>
            <dt><CircleAlert aria-hidden="true" /> Missing next steps</dt>
            <dd className="rf2-num">
              {blockedCount}
              {blockedCount > 0 || blockerFilter === 'blocked' ? (
                <ButtonV2
                  kind="tertiary"
                  size="sm"
                  aria-label={blockerFilter === 'blocked' ? 'Clear step filter' : 'View affected applications'}
                  onClick={() => {
                    updateFilter('blocked', blockerFilter === 'blocked' ? '' : 'blocked');
                    filtersRef.current?.focus();
                  }}
                >{blockerFilter === 'blocked' ? 'Clear filter' : 'View affected'}</ButtonV2>
              ) : null}
            </dd>
            <dd className="rf2-jobhead__stat-help">Applications waiting on a required step.</dd>
          </div>
        </dl>
        {feedback?.kind === 'error' ? <p className="rf2-form-error" role="alert">{feedback.message}</p>
          : feedback ? <p className="rf2-jobissue__status" role="status">{feedback.message}</p> : null}
        {paused ? (
          <div className="rf2-jobhead__note">
            <Clock aria-hidden="true" />
            <div>
              {job.holdUntil ? <div>Follow-up on {formatDay(`${job.holdUntil.slice(0, 10)}T12:00:00Z`)}.</div> : null}
              <div>New applications are paused. Scheduled interviews, sent offers, and joining commitments stay on My Work.</div>
            </div>
          </div>
        ) : null}
        {canEditFollowUp || job.blockerReason ? (
          <details className="rf2-jobhead__follow-up" key={job.id}>
            <summary>Follow-up notes</summary>
            <JobHiringIssue job={job} canEdit={canEditFollowUp} onSaved={reload} />
          </details>
        ) : null}
      </section>

      <div ref={filtersRef} tabIndex={-1} className="rf2-jobs__filters" role="search" aria-label="Filter candidates in this job">
        <InputV2 label="Search candidates" fieldClassName="rf2-jobs__search rf2-sr-label" placeholder="Candidate, recruiter or approver" leadingIcon={<Search />} value={q} onChange={(event) => updateFilter('q', event.target.value)} />
        <SelectV2 label="Stage filter" fieldClassName="rf2-jobs__select rf2-sr-label" value={stageFilter} onChange={(event) => updateFilter('filterStage', event.target.value)}>
          <option value="">All active stages</option>
          {stages.map((stage) => <option key={stage} value={stage}>{boardLabel(job, stage)}</option>)}
        </SelectV2>
        <SelectV2 label="Next-step filter" fieldClassName="rf2-jobs__select rf2-sr-label" value={blockerFilter} onChange={(event) => updateFilter('blocked', event.target.value)}>
          <option value="">Any next-step status</option>
          <option value="blocked">Missing a next step</option>
          <option value="approval">Awaiting approval ({steps.filter(s => s.waiting).length})</option>
          <option value="scorecards">Pending scorecards ({steps.filter(s => s.scorecards).length})</option>
          <option value="overdue">Overdue stage ({matchingApps.filter(app => readinessOverdue(app.readiness)).length})</option>
          <option value="ready">No missing next step</option>
        </SelectV2>
        <div className="rf2-jobs__tools">
          <div className="rf2-view" role="group" aria-label="Pipeline view">
            <button type="button" className="rf2-view__opt" aria-pressed={view === 'board'} onClick={() => updateFilter('view', 'board')}>
              <LayoutGrid aria-hidden="true" /> Board
            </button>
            <button type="button" className="rf2-view__opt" aria-pressed={view === 'list'} onClick={() => updateFilter('view', 'list')}>
              <List aria-hidden="true" /> List
            </button>
          </div>
        </div>
      </div>

      {q || stageFilter || blockerFilter ? (
        <div className="rf2-pipeline__filter-summary">
          <span role="status">{filteredApps.length} of {apps.length} active applications</span>
          <button type="button" className="rf2-btn rf2-btn--secondary rf2-btn--sm" onClick={() => {
            const next = new URLSearchParams(params);
            for (const key of ['q', 'filterStage', 'blocked']) next.delete(key);
            setParams(next, { replace: true });
            filtersRef.current?.focus();
          }}>Clear filters</button>
        </div>
      ) : null}
      {view === 'list' ? (
        <PipelineList title={title} apps={filteredApps} job={job} moving={moving} onMove={move} pageReturn={pageReturn} />
      ) : (
      <Kanban
        value={columns}
        onValueChange={() => {}}
        getItemValue={(item) => item.id}
        onMove={(event: KanbanMoveEvent) => {
          if (event.activeContainer === event.overContainer) return;
          const app = columns[event.activeContainer as BoardStage]?.[event.activeIndex];
          const target = event.overContainer as BoardStage;
          if (!app || !stages.includes(target)) return;
          if (!moveCheck(app, target, job).ok) return;
          void move(app, target);
        }}
      >
        <p id="pipeline-board-help" className="rf2-sr-only">
          This pipeline has {stages.length === 5 ? 'five' : stages.length} stages. Drag a file by its initials, or move it with the Move to menu.
        </p>
        <KanbanBoard className="rf2-board" data-expanded={stages.length > 5 || undefined} aria-describedby="pipeline-board-help" aria-label={`${title} pipeline`} role="region" tabIndex={0}>
          {stages.map((stage) => (
            <Column key={stage} stage={stage} apps={columns[stage]} allApps={filteredApps} job={job} moving={moving} onMove={move} />
          ))}
        </KanbanBoard>
        <KanbanOverlay>
          {({ value, variant }) => {
            if (variant !== 'item') return null;
            const app = filteredApps.find((item) => item.id === value);
            return app ? <CardFace job={job} app={app} /> : null;
          }}
        </KanbanOverlay>
      </Kanban>
      )}

      <div className="rf2-board__foot">
        {toast ? (
          <div className="rf2-toast" data-tone={toast.tone} role={toast.tone === 'danger' ? 'alert' : 'status'}>
            {toast.tone === 'danger' ? <CircleX aria-hidden="true" /> : null}
            <div><p className="rf2-toast__title">{toast.title}</p>{toast.body ? <p>{toast.body}</p> : null}</div>
            <button type="button" className="rf2-link" onClick={() => setToast(null)} aria-label="Dismiss">×</button>
          </div>
        ) : null}
        <div className="rf2-panel rf2-closed-card" data-open={closedOpen || undefined}>
          <button
            type="button"
            className="rf2-closed-toggle"
            aria-expanded={closedOpen}
            aria-controls="closed-files"
            onClick={() => setClosedOpen((v) => !v)}
          >
            <span className="rf2-closed-toggle__left">
              <span className="rf2-closed-toggle__icon" aria-hidden="true"><Archive /></span>
              <span className="rf2-closed-toggle__copy">
                <span className="rf2-closed-toggle__title">
                  Closed for this job · {closed.rejected} rejected, {closed.joined} joined{closed.withdrawn ? `, ${closed.withdrawn} withdrawn` : ''}
                </span>
                <span className="rf2-closed-toggle__sub" aria-hidden="true">
                  Hires, rejections, and withdrawals recorded for this vacancy
                </span>
              </span>
            </span>
            <span className="rf2-closed-toggle__right" aria-hidden="true">
              <span className="rf2-closed-stat" data-tone={closed.joined > 0 ? 'success' : 'neutral'}>{closed.joined} Joined</span>
              <span className="rf2-closed-stat" data-tone="neutral">{closed.rejected} Rejected</span>
              {closed.withdrawn ? <span className="rf2-closed-stat" data-tone="warning">{closed.withdrawn} Withdrawn</span> : null}
              <span className="rf2-closed-toggle__chev"><ChevronDown /></span>
            </span>
          </button>
          {closedOpen ? <ClosedFiles id="closed-files" vacancyId={job.id} /> : null}
        </div>
      </div>

      {drawer === 'status' && mayChangeStatus ? (
        <JobStatusDrawer
          job={job}
          initial={actions.includes('reopen') ? 'reopen' : 'hold'}
          onClose={() => setDrawer(null)}
          onDone={(doneAction) => {
            setDrawer(null);
            if (doneAction === 'hold') {
              setToast({ tone: 'success', title: 'Vacancy paused', body: 'Timer started. Use Play anytime to reactivate.' });
            } else if (doneAction === 'reopen') {
              setToast({ tone: 'success', title: 'Vacancy reactivated', body: 'Returned to Open jobs and accepting candidates.' });
            }
            reload();
          }}
        />
      ) : null}
    </div>
  );
  return (
    <>
      {pipeline}
      {drawer === 'suggest' || fullMatching ? (
        <SuggestDrawer key={job.id} job={job} accepting={accepting} fullPage={fullMatching}
          onClose={() => setDrawer(fullMatching ? 'suggest' : null)}
          onOpenFullPage={() => setDrawer('matching')} onAdded={reload} />
      ) : null}
    </>
  );
}

/** The job-wide issue is recorded for follow-up separately from application stage requirements. */
function JobHiringIssue({ job, canEdit, onSaved }: { job: JobDetail; canEdit: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState('');
  const [nextAction, setNextAction] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const editButton = useRef<HTMLButtonElement>(null);
  const reasonInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) reasonInput.current?.focus();
  }, [editing]);

  if (!canEdit && !job.blockerReason) return null;

  const close = () => {
    setEditing(false);
    setError(null);
    editButton.current?.focus();
  };

  const save = async (resolve: boolean) => {
    if (busy || (!resolve && !reason.trim())) return;
    setBusy(true);
    setError(null);
    try {
      await updateJobBlocker(job.id, {
        reason: resolve ? null : reason.trim(),
        nextAction: resolve ? null : nextAction.trim() || null,
        targetDate: resolve ? null : targetDate || null,
        ...(!resolve && job.blockerOwnerId ? { ownerId: job.blockerOwnerId } : {}),
      });
      setMessage(resolve ? 'Hiring issue resolved.' : 'Hiring issue saved.');
      close();
      onSaved();
    } catch (err) {
      const code = jobErrorFromError(err)?.code;
      setError(code === 'JOB_NOT_OWNED' || code === 'ADMIN_CANNOT_CHANGE_JOB_STATUS'
        ? 'Only the job owner or a manager in their reporting line can update this hiring issue.'
        : errorMessage(err, 'Could not update the hiring issue.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rf2-jobissue" aria-labelledby="hiring-issue-heading" data-attention={Boolean(job.blockerReason) || undefined}>
      <div className="rf2-jobissue__header">
        <CircleAlert aria-hidden="true" />
        <div className="rf2-jobissue__summary">
          <h2 id="hiring-issue-heading">Hiring issue</h2>
          {job.blockerReason ? <p>{job.blockerReason}</p>
            : <p>Record a delay affecting the whole job, such as a pending approval.</p>}
        </div>
        {canEdit ? (
          <ButtonV2
            ref={editButton}
            kind="secondary"
            aria-expanded={editing}
            aria-controls={editing ? 'hiring-issue-form' : undefined}
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              if (editing) { close(); return; }
              setMessage('');
              setReason(job.blockerReason ?? '');
              setNextAction(job.blockerNextAction ?? '');
              setTargetDate(job.blockerTargetDate?.slice(0, 10) ?? '');
              setEditing(true);
            }}
          >{job.blockerReason ? 'Edit hiring issue' : 'Record a hiring issue'}</ButtonV2>
        ) : null}
      </div>
      {job.blockerReason && !editing && (job.blockerNextAction || job.blockerTargetDate || job.blockerOwnerName) ? (
        <dl className="rf2-jobissue__details">
          {job.blockerNextAction ? <div><dt>Next action</dt><dd>{job.blockerNextAction}</dd></div> : null}
          {job.blockerTargetDate ? <div><dt>Follow-up date</dt><dd>{formatDay(`${job.blockerTargetDate.slice(0, 10)}T12:00:00Z`)}</dd></div> : null}
          {job.blockerOwnerName ? <div><dt>Follow-up owner</dt><dd>{job.blockerOwnerName}</dd></div> : null}
        </dl>
      ) : null}
      {canEdit && editing ? (
        <form id="hiring-issue-form" className="rf2-jobissue__form" aria-labelledby="hiring-issue-heading" aria-busy={busy || undefined} onSubmit={(event) => { event.preventDefault(); void save(false); }}>
          {job.blockerReason ? <p className="rf2-jobissue__hint">Use this for a delay affecting the whole job.</p> : null}
          <InputV2 ref={reasonInput} label="What is delaying hiring?" placeholder="e.g. Waiting for approval" maxLength={500} required disabled={busy} value={reason} onChange={(e) => setReason(e.target.value)} />
          <InputV2 label="Next action" placeholder="e.g. Follow up with Finance" maxLength={500} disabled={busy} value={nextAction} onChange={(e) => setNextAction(e.target.value)} />
          <InputV2 label="Follow-up date" type="date" disabled={busy} value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
          <div className="rf2-jobissue__actions">
            <ButtonV2 type="submit" disabled={busy || !reason.trim()}>Save hiring issue</ButtonV2>
            <ButtonV2 kind="secondary" disabled={busy} onClick={close}>Cancel</ButtonV2>
            {job.blockerReason ? <ButtonV2 kind="tertiary" disabled={busy} onClick={() => { void save(true); }}>Mark resolved</ButtonV2> : null}
          </div>
          {error ? <p role="alert" className="rf2-form-error">{error}</p> : null}
        </form>
      ) : null}
      {message ? <p role="status" className="rf2-jobissue__status">{message}</p> : null}
    </section>
  );
}

function Column({ stage, apps, allApps, job, moving, onMove }: { stage: BoardStage; apps: BoardApplication[]; allApps: BoardApplication[]; job: JobDetail; moving: string | null; onMove: (a: BoardApplication, s: BoardStage) => void }) {
  const { active, over } = useDndContext();
  const activeApp = allApps.find((item) => item.id === active?.id);
  const overId = over?.id != null ? String(over.id) : '';
  const overHere = overId === stage || apps.some((item) => item.id === overId);
  const showDrop = Boolean(activeApp && overHere && moveCheck(activeApp, stage, job).ok);
  const headId = `col-${encodeURIComponent(stage)}-h`;
  return (
    <KanbanColumn value={stage} className="rf2-col" data-drop={showDrop || undefined} role="region" aria-labelledby={headId}>
      <h2 id={headId} className="rf2-col__head"><span>{boardLabel(job, stage)}</span><span className="rf2-col__count" aria-label={`${apps.length} files`}>{apps.length}</span></h2>
      <KanbanColumnContent value={stage} className="rf2-col__list">
        {apps.length === 0 ? <p className="rf2-col__empty">No files in {boardLabel(job, stage)}</p> : apps.map((a) => (
          <Card key={a.id} app={a} job={job} moving={moving === a.id} onMove={onMove} />
        ))}
      </KanbanColumnContent>
    </KanbanColumn>
  );
}

function CardTag({ app }: { app: BoardApplication }) {
  const source = cardFacts(app).source;
  if (!source) return null;
  return <p className="rf2-kcard__chip" data-tone="source"><span className="rf2-kcard__dot" aria-hidden="true" />{source}</p>;
}

function CardStamp({ app }: { app: BoardApplication }) {
  const { code, applied } = cardFacts(app);
  if (!code && !applied) return null;
  return (
    <p className="rf2-kcard__meta">
      {applied ? <span className="rf2-kcard__when"><CalendarDays aria-hidden="true" />{applied}</span> : null}
      {code ? <span className="rf2-kcard__code">{code}</span> : null}
    </p>
  );
}

function CardSignals({ app, preview = false }: { app: BoardApplication; preview?: boolean }) {
  const { legacy, reason, waiting } = pipelineStep(app);
  const blockerLabel = reason ?? (legacy ? GATE_BADGE[legacy.gate] : null);
  const owner = workflowOwner(app.readiness);
  const followUp = app.followUpDate ?? app.nextFollowUpAt?.slice(0, 10) ?? null;
  const todayIso = new Date().toISOString().slice(0, 10);
  const activity = cardActivity(app);
  return (
    <>
      {activity ? <p className="rf2-kcard__sub">{activity}</p> : null}
      {app.interview ? <p className="rf2-kcard__iv"><CalendarDays aria-hidden="true" /> {app.interview.when === 'next' ? 'Interview' : 'Last interview'} {formatSlot(app.interview.startAt, app.interview.endAt)}{app.interview.room.name ? ` · ${app.interview.room.name}` : app.interview.room.url ? ' · room link' : ''}</p> : null}
      {blockerLabel ? <p className="rf2-kcard__chip" data-tone={waiting ? 'info' : 'warning'} data-testid={preview ? undefined : 'gate-badge'}>
        {waiting ? <Clock aria-hidden="true" /> : <CircleAlert aria-hidden="true" />} {blockerLabel}
      </p> : null}
      {owner && !waiting && blockerLabel ? <p className="rf2-kcard__responsible"><UserRound aria-hidden="true" /> Next up · {owner}</p> : null}
      {readinessOverdue(app.readiness) ? <p className="rf2-kcard__chip" data-tone="warning"><Clock aria-hidden="true" /> Overdue</p> : null}
      {followUp ? <p className="rf2-kcard__chip" data-tone={followUp < todayIso ? 'warning' : 'info'}><Clock aria-hidden="true" /> Follow-up {formatDay(`${followUp}T12:00:00Z`)}</p> : null}
    </>
  );
}

function CardFace({ app, job }: { app: BoardApplication; job: JobDetail }) {
  const name = cardName(app);
  const next = cardNextAction(app, job);
  return (
    <article className="rf2-kcard" aria-hidden="true">
      <CardTag app={app} />
      <div className="rf2-kcard__top">
        <span className="rf2-kcard__avatar">{getInitials(name)}</span>
        <span className="rf2-kcard__who"><span className="rf2-kcard__name">{name}</span>{cardRole(app) ? <span className="rf2-kcard__role">{cardRole(app)}</span> : null}</span>
      </div>
      <CardSignals app={app} preview />
      <div className="rf2-kcard__foot">
        <CardStamp app={app} />
        {next ? <span className="rf2-kcard__next">{next.label}</span> : null}
      </div>
    </article>
  );
}

function MoveMenu({ app, job, moving, onMove }: { app: BoardApplication; job: JobDetail; moving: boolean; onMove: (a: BoardApplication, s: BoardStage) => void }) {
  const name = cardName(app);
  const targets = boardStages(job).filter((s) => s !== app.stage).map((s) => ({ stage: s, ...moveCheck(app, s, job) }));
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
    const close = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node) && e.target !== btnRef.current) setMenu(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [menu]);
  return (
    <div className="rf2-kcard__menu">
      <button ref={btnRef} type="button" className="rf2-link" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu((v) => !v)} disabled={moving}>
        <MoveRight aria-hidden="true" /> Move to…<span className="rf2-sr-only"> ({name})</span>
      </button>
      {menu ? (
        <div ref={menuRef} role="menu" aria-label={`Move ${name} to`} className="rf2-menu"
          onKeyDown={(e) => {
            const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
            const i = items.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === 'Escape') { setMenu(false); btnRef.current?.focus(); }
            if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length]?.focus(); }
            if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length]?.focus(); }
          }}>
          {targets.map((t) => (
            <button key={t.stage} type="button" role="menuitem" aria-disabled={!t.ok || undefined} className="rf2-menu__item"
              onClick={() => { if (!t.ok) return; setMenu(false); btnRef.current?.focus(); onMove(app, t.stage); }}>
              <span>{boardLabel(job, t.stage)}</span>
              <span className="rf2-menu__hint">{!t.ok ? t.reason : app.readiness
                ? (gateRefusesMove(app, t.stage, job) ? pipelineStep(app).reason ?? 'Review stage requirements' : '')
                : MOVE_GATE_HINT[t.stage] ?? ''}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Card({ app, job, moving, onMove }: { app: BoardApplication; job: JobDetail; moving: boolean; onMove: (a: BoardApplication, s: BoardStage) => void }) {
  const pageReturn = usePageReturn();
  const name = cardName(app);
  const targets = boardStages(job).filter((s) => s !== app.stage).map((s) => ({ stage: s, ...moveCheck(app, s, job) }));
  const canDrag = targets.some((t) => t.ok) && !moving;
  const next = cardNextAction(app, job);
  return (
    <KanbanItem value={app.id} asChild disabled={!canDrag}>
    <article className="rf2-kcard" aria-busy={moving || undefined} aria-label={`${name}, ${boardLabel(job, app.stage)}`}>
      <CardTag app={app} />
      <div className="rf2-kcard__top">
        <KanbanItemHandle asChild>
          <span className="rf2-kcard__avatar" aria-label={`Drag ${name}`}>{getInitials(name)}</span>
        </KanbanItemHandle>
        <div className="rf2-kcard__who">
          <Link className="rf2-kcard__name" to={withReturnTo(`/applications/${encodeURIComponent(app.id)}`, pageReturn)}>{name}</Link>
          {cardRole(app) ? <p className="rf2-kcard__role">{cardRole(app)}</p> : null}
        </div>
      </div>
      <CardSignals app={app} />
      <div className="rf2-kcard__foot">
      <CardStamp app={app} />
      {next ? <Link className="rf2-kcard__next" to={pipelineActionHref(app, job, pageReturn)}>{next.label} <span className="rf2-sr-only">for {name}</span></Link> : null}
      <MoveMenu app={app} job={job} moving={moving} onMove={onMove} />
      </div>
    </article>
    </KanbanItem>
  );
}

function PipelineList({ title, apps, job, moving, onMove, pageReturn }: { title: string; apps: BoardApplication[]; job: JobDetail; moving: string | null; onMove: (a: BoardApplication, s: BoardStage) => void; pageReturn: string | null }) {
  return (
    <section className="rf2-panel" aria-label={`${title} candidate list`}>
      {apps.length === 0 ? <EmptyStateV2 headingLevel={3} title="No candidates match these filters" body="Try clearing the search or stage filter." /> : (
        <div className="rf2-jscroll">
          <table className="rf2-jtable" aria-label={`${title} pipeline list`}>
            <thead>
              <tr>
                <th scope="col">Candidate</th>
                <th scope="col">Stage</th>
                <th scope="col">Owner</th>
                <th scope="col">Status & signals</th>
                <th scope="col">Next action</th>
                <th scope="col">Move</th>
              </tr>
            </thead>
            <tbody>
              {apps.map((app) => {
                const name = cardName(app);
                const role = cardRole(app);
                const facts = cardFacts(app);
                const factLine = [facts.code, facts.applied, facts.source].filter(Boolean).join(' · ');
                const next = cardNextAction(app, job);
                const stageLabel = boardLabel(job, app.stage);
                return (
                  <tr key={app.id}>
                    <td>
                      <Link className="rf2-kcard__name" to={withReturnTo(`/applications/${encodeURIComponent(app.id)}`, pageReturn)}>{name}</Link>
                      {role ? <p className="rf2-kcard__role">{role}</p> : null}
                      {factLine ? <p className="rf2-jtable__sub">{factLine}</p> : null}
                    </td>
                    <td><StatusChip tone="neutral" label={stageLabel} /></td>
                    <td>{app.primaryRecruiterName?.trim() || jobOwner(job)?.name || 'Unassigned'}</td>
                    <td><CardSignals app={app} /></td>
                    <td>{next ? <Link className="rf2-kcard__next" to={pipelineActionHref(app, job, pageReturn)}>{next.label} <span className="rf2-sr-only">for {name}</span></Link> : '-'}</td>
                    <td><MoveMenu app={app} job={job} moving={moving === app.id} onMove={onMove} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ClosedFiles({ id, vacancyId }: { id: string; vacancyId: string }) {
  const pageReturn = usePageReturn();
  const [rows, setRows] = useState<BoardApplication[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    setRows(null);
    void loadClosedFiles(vacancyId)
      .then((data) => { if (live) setRows(data); })
      .catch((err: unknown) => {
        if (!live) return;
        setError(err instanceof Error ? err.message : 'Could not load closed files.');
        setRows([]);
      });
    return () => { live = false; };
  }, [vacancyId, attempt]);
  return (
    <div id={id} className="rf2-closed-body" role="region" aria-label="Closed files">
      {rows === null ? <SkeletonV2 lines={2} label="Loading closed files…" /> : error ? (
        <div role="alert">
          <EmptyStateV2
            headingLevel={3}
            title="Could not load closed files"
            body={error}
            action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => { setError(null); setRows(null); setAttempt((n) => n + 1); }}>Try again</ButtonV2>}
          />
        </div>
      ) : rows.length === 0 ? (
        <div className="rf2-closed-empty">
          <span className="rf2-closed-empty__icon" aria-hidden="true"><Archive /></span>
          <div className="rf2-closed-empty__copy">
            <p className="rf2-closed-empty__title">No closed files yet</p>
            <p className="rf2-closed-empty__sub">Candidates who join, withdraw, or are rejected will appear here for reference.</p>
          </div>
        </div>
      ) : (
        <ul className="rf2-closed">
          {rows.map((a) => {
            const name = cardName(a);
            const meta = [cardRole(a), a.applicationCode].filter(Boolean).join(' · ');
            const chipTone = a.stage === 'Joined' ? 'success' : a.stage === 'Withdrawn' ? 'warning' : 'neutral';
            return (
              <li key={a.id} className="rf2-closed__item">
                <span className="rf2-closed__av" aria-hidden="true">{getInitials(name)}</span>
                <div className="rf2-closed__who">
                  <Link className="rf2-closed__name" to={withReturnTo(`/applications/${encodeURIComponent(a.id)}`, pageReturn)}>{name}</Link>
                  {meta ? <p className="rf2-closed__meta">{meta}</p> : null}
                </div>
                <StatusChip tone={chipTone} label={a.stage} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
