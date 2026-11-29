import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { allowedReturn, usePageReturn, withReturnTo } from '../returnTarget';
import { routeActor } from '../destinations';
import { resolveSeat } from '../seat';
import { useDndContext } from '@dnd-kit/core';
import { ArrowRight, BriefcaseBusiness, Building2, CalendarDays, CircleAlert, CircleX, Clock, LayoutGrid, List, MoveRight, Pause, Play, RotateCw, Search, Upload, UserSearch } from 'lucide-react';
import { Kanban, KanbanBoard, KanbanColumn, KanbanColumnContent, KanbanItem, KanbanItemHandle, KanbanOverlay, type KanbanMoveEvent } from '../../components/ui/kanban';
import { ButtonV2, EmptyStateV2, ForbiddenStateV2, InputV2, SelectV2, SkeletonV2, StatusChip } from '../../components/v2';
import { patchApi } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import {
  ACCEPTING_JOB_STATUSES, ADMIN_STATUS_TEXT, BOARD_LABEL, BOARD_STAGES, MOVE_GATE_HINT, blockingGate, canChangeJobStatus, cardFileHref, cardNextAction, errorMessage, fetchAssignable, gateRefusesMove, isRedactedJob, isStaleStage, jobActions, jobErrorFromError, jobOwner, jobTitle, loadClosedFiles, loadJobBoard, moveCheck, savePipelineSourceSet, updateJobBlocker,
  type AssignablePerson, type BoardApplication, type BoardStage, type JobBoard, type JobDetail,
} from '../api/jobs';
import { GATE_COPY, type GateCode } from '../api/gates';
import { getInitials } from '../userIdentity';
import { JobStatusDrawer } from '../drawers/JobStatusDrawer';
import { ImportCvsDrawer } from '../drawers/ImportCvsDrawer';
import { SuggestDrawer } from '../drawers/SuggestDrawer';
import { STATUS_LABEL, STATUS_TONE, formatDay } from './OpenJobsV2';
import './jobs.css';

type State = { kind: 'loading' } | { kind: 'ready'; board: JobBoard } | { kind: 'error'; message: string } | { kind: 'forbidden'; message?: string } | { kind: 'missing' };
type Toast = { tone: 'danger' | 'success'; title: string; body?: string } | null;

export function cardName(a: BoardApplication): string {
  const n = `${a.candidate?.firstName ?? ''} ${a.candidate?.lastName ?? ''}`.trim();
  return n || a.applicationCode;
}
/** Card badge for the gate blocking the next move (B5 gates[]). */
const GATE_BADGE: Record<string, string> = { 'screen-note': 'Screen note missing', scorecard: 'Scorecard missing', 'offer-accepted': 'Offer not accepted yet', 'joining-checks': 'Joining checks open' };
/** "13 Oct, 10:00–11:00" in Cairo time. */
export function formatSlot(startAt: string, endAt: string): string {
  const s = new Date(startAt); const e = new Date(endAt);
  if (Number.isNaN(s.getTime())) return '';
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'short' }).format(s);
  const t = (d: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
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

/** Job-scoped scan. `stage` stays a return target; the toolbar stage filter is `filterStage`. */
function filterPipelineApps(apps: BoardApplication[], filters: { q: string; stageFilter: string; blockerFilter: string }): BoardApplication[] {
  const needle = filters.q.trim().toLowerCase();
  return apps.filter((app) => {
    if (needle) {
      const hay = [cardName(app), app.applicationCode, app.candidate?.currentTitle ?? '', app.source ?? '', app.lastActivityLabel ?? ''].join('\n').toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    if (filters.stageFilter && app.stage !== filters.stageFilter) return false;
    const blocked = Boolean(blockingGate(app));
    if (filters.blockerFilter === 'blocked' && !blocked) return false;
    if (filters.blockerFilter === 'ready' && blocked) return false;
    return true;
  });
}

/** E09 Job pipeline board + E11/E12 drawers (?drawer=import|status). */
export function JobPipelineV2() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const pageReturn = usePageReturn();
  const [params, setParams] = useSearchParams();
  const drawer = params.get('drawer');
  const q = params.get('q') ?? '';
  const stageFilter = params.get('filterStage') ?? '';
  const blockerFilter = params.get('blocked') ?? '';
  const view = params.get('view') === 'list' ? 'list' : 'board';
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [moving, setMoving] = useState<string | null>(null);
  const [toast, setToast] = useState<Toast>(null);
  const [closedOpen, setClosedOpen] = useState(false);
  const [blockerOpen, setBlockerOpen] = useState(false);
  const [blockerReason, setBlockerReason] = useState('');
  const [blockerNextAction, setBlockerNextAction] = useState('');
  const [blockerTargetDate, setBlockerTargetDate] = useState('');
  const [blockerBusy, setBlockerBusy] = useState(false);
  const [blockerError, setBlockerError] = useState<string | null>(null);
  const { user } = useAuth();
  const jobsBackHref = allowedReturn(params.get('returnTo'), routeActor(resolveSeat(user), user)) ?? '/vacancies';
  const me = user ? { id: user.id, isAdmin: (user.roles ?? []).some((r) => r.code === 'ADMINISTRATOR') } : null;
  const [reports, setReports] = useState<AssignablePerson[] | null>(null);
  const boardOwnerId = state.kind === 'ready' && !isRedactedJob(state.board.job) ? jobOwner(state.board.job)?.id ?? null : null;
  // Owner's manager check needs the owner's line manager: only asked when the viewer is not the owner.
  useEffect(() => {
    if (!boardOwnerId || !user || boardOwnerId === user.id) return;
    let live = true;
    fetchAssignable().then((r) => { if (live) setReports(r); }).catch(() => { if (live) setReports([]); });
    return () => { live = false; };
  }, [boardOwnerId, user]);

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
  useEffect(() => {
    let live = true;
    loadJobBoard(id)
      .then((board) => { if (live) setState({ kind: 'ready', board }); })
      .catch((e: { statusCode?: number; message?: string }) => {
        if (!live) return;
        if (e?.statusCode === 403) setState({ kind: 'forbidden', message: e.message });
        else if (e?.statusCode === 404) setState({ kind: 'missing' });
        else setState({ kind: 'error', message: e?.message || 'Something went wrong.' });
      });
    return () => { live = false; };
  }, [id, attempt]);

  const setDrawer = (d: string | null) => {
    const next = new URLSearchParams(params);
    if (d) next.set('drawer', d); else next.delete('drawer');
    setParams(next, { replace: false });
  };

  const move = async (app: BoardApplication, target: BoardStage) => {
    if (state.kind !== 'ready') return;
    const check = moveCheck(app, target, state.board.job);
    const name = cardName(app);
    if (!check.ok) { setToast({ tone: 'danger', title: `Can't move ${name} to ${BOARD_LABEL[target]}`, body: check.reason }); return; }
    if (gateRefusesMove(app, target, state.board.job)) { navigate(withReturnTo(cardFileHref(app), pageReturn)); return; }
    setMoving(app.id);
    setToast(null);
    try {
      await patchApi(`/applications/${encodeURIComponent(app.id)}/stage`, { stage: target, expectedStage: app.stage, expectedVersion: app.version });
      setToast({ tone: 'success', title: `${name} moved to ${BOARD_LABEL[target]}` });
      reload();
    } catch (e) {
      const d = jobErrorFromError(e);
      const gate = d && 'gate' in d && d.gate ? GATE_COPY[d.gate as GateCode] : null;
      if (gate) { navigate(withReturnTo(cardFileHref(app), pageReturn)); return; }
      const closedFile = d?.code === 'FILE_CLOSED';
      const body = isStaleStage(e) ? 'Someone changed this file first. The board was refreshed.'
        : closedFile ? `${d?.message || 'This file is closed.'} The board was refreshed.` : errorMessage(e, 'The move failed.');
      setToast({ tone: 'danger', title: `Can't move ${name} to ${BOARD_LABEL[target]}`, body });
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
  // #23 NEW-3: hold/reopen/close only for the owner or the owner's manager (else 403 JOB_NOT_OWNED).
  const mayChangeStatus = canChangeJobStatus(job, me, reports);
  const actions = mayChangeStatus ? jobActions(job.status) : [];
  const seats = { filled: job.targetChip?.filled ?? job.joinedHeadcount, target: job.targetChip?.target ?? job.approvedHeadcount };
  const due = job.targetChip?.dueDate ?? null;
  const overdue = due ? due < new Date().toISOString().slice(0, 10) : false;
  const filteredApps = filterPipelineApps(apps, { q, stageFilter, blockerFilter });
  const blockedCount = filteredApps.filter((a) => blockingGate(a)).length;
  const columns = Object.fromEntries(BOARD_STAGES.map((stage) => [stage, filteredApps.filter((a) => a.stage === stage)])) as Record<BoardStage, BoardApplication[]>;

  return (
    <div className="rf2-jobs rf2-pipeline">
      <section className="rf2-panel rf2-jobhead" aria-label="Job summary">
        <nav aria-label="Breadcrumb" className="rf2-crumbs"><Link to={jobsBackHref}>Open jobs</Link> › <span aria-current="page">{title}</span></nav>
        <div className="rf2-jobhead__top">
          <div className="rf2-jobhead__id">
            <span className="rf2-jobhead__mark" aria-hidden="true"><BriefcaseBusiness /></span>
            <div className="rf2-jobhead__copy">
              <h1 className="rf2-jobhead__title">{title} <StatusChip tone={STATUS_TONE[job.status]} label={STATUS_LABEL[job.status]} /></h1>
              {job.department || job.branch?.name || owner ? (
                <p className="rf2-jobhead__meta">
                  {job.department ? <span>{job.department}</span> : null}
                  {job.branch?.name ? <span><Building2 aria-hidden="true" />{job.branch.name}</span> : null}
                  {owner ? <span>Owner: {owner.name}</span> : null}
                  {/* Meeting notes 2026-11-25 (item 2): nationality preference is a soft signal. */}
                  {(job.nationalityPreference ?? []).length > 0 ? <span>Prefers: {job.nationalityPreference!.join(', ')}</span> : null}
                </p>
              ) : null}
              {me?.isAdmin ? <p className="rf2-jtable__sub" data-testid="admin-status-note">{ADMIN_STATUS_TEXT}</p> : null}
            </div>
          </div>
          <div className="rf2-jobhead__actions">
            {actions.includes('reopen') ? <ButtonV2 kind="tertiary" icon={<Play />} onClick={() => setDrawer('status')}>Reopen job</ButtonV2>
              : actions.length ? <ButtonV2 kind="tertiary" icon={<Pause />} onClick={() => setDrawer('status')}>Hold job</ButtonV2> : null}
            <ButtonV2
              kind="tertiary"
              icon={<CircleAlert />}
              onClick={() => {
                setBlockerError(null);
                setBlockerReason(job.blockerReason ?? '');
                setBlockerNextAction(job.blockerNextAction ?? '');
                setBlockerTargetDate(job.blockerTargetDate ? job.blockerTargetDate.slice(0, 10) : '');
                setBlockerOpen((v) => !v);
              }}
            >
              {job.blockerReason ? 'Edit blocker' : 'Record blocker'}
            </ButtonV2>
            <ButtonV2 kind="secondary" icon={<UserSearch />} onClick={() => setDrawer('suggest')}>Suggest from bank</ButtonV2>
            <ButtonV2 icon={<Upload />} onClick={() => navigate(withReturnTo(`/vacancies/${encodeURIComponent(job.id)}/upload-cv`, pageReturn))} disabled={!accepting} aria-describedby={accepting ? undefined : 'import-why'}>Import CVs</ButtonV2>
            {!accepting ? <span id="import-why" className="rf2-sr-only">{job.status === 'On Hold' ? 'A held job takes no new applications.' : `A ${STATUS_LABEL[job.status].toLowerCase()} job takes no new applications.`}</span> : null}
          </div>
        </div>
        <dl className="rf2-jobhead__stats">
          <div><dt>Seats</dt><dd className="rf2-num" data-tone={seats.filled > 0 ? 'success' : undefined}>{seats.filled} of {seats.target} filled</dd></div>
          <div><dt>Due</dt><dd className="rf2-num" data-tone={overdue ? 'warning' : undefined}>{formatDay(due)}</dd></div>
          <div><dt>Active files</dt><dd className="rf2-num">{filteredApps.length}</dd></div>
          <div><dt>Gate blocked</dt><dd className="rf2-num" data-tone={blockedCount ? 'warning' : undefined}>{blockedCount}</dd></div>
        </dl>
        {job.status === 'On Hold' ? <p className="rf2-jobhead__note"><Clock aria-hidden="true" /> On hold{job.holdUntil ? ` until ${formatDay(`${job.holdUntil.slice(0, 10)}T12:00:00Z`)}` : ''}: new applications are paused. Scheduled interviews, sent offers, and joining commitments stay on My Work.</p> : null}
        {job.blockerReason && !blockerOpen ? (
          <p className="rf2-jobhead__note" data-testid="job-blocker-banner">
            <CircleAlert aria-hidden="true" />
            <span>
              <strong>Vacancy blocker:</strong> {job.blockerReason}
              {job.blockerNextAction ? ` · Next action: ${job.blockerNextAction}` : ''}
              {job.blockerTargetDate ? ` · Target: ${formatDay(`${job.blockerTargetDate.slice(0, 10)}T12:00:00Z`)}` : ''}
              {job.blockerOwnerName ? ` · Owner: ${job.blockerOwnerName}` : ''}
            </span>
          </p>
        ) : null}
        {blockerOpen ? (
          <form
            className="rf2-jobhead__note"
            style={{ display: 'grid', gap: '0.75rem', alignItems: 'end', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}
            onSubmit={async (event) => {
              event.preventDefault();
              setBlockerBusy(true);
              setBlockerError(null);
              try {
                await updateJobBlocker(job.id, {
                  reason: blockerReason.trim() || null,
                  nextAction: blockerNextAction.trim() || null,
                  targetDate: blockerTargetDate || null,
                });
                setBlockerOpen(false);
                setToast({ tone: 'success', title: blockerReason.trim() ? 'Vacancy blocker saved' : 'Vacancy blocker cleared' });
                reload();
              } catch (err) {
                setBlockerError(errorMessage(err, 'Could not update the vacancy blocker.'));
              } finally {
                setBlockerBusy(false);
              }
            }}
          >
            <InputV2 label="Job-wide blocker reason" placeholder="e.g. Awaiting salary band sign-off" value={blockerReason} onChange={(e) => setBlockerReason(e.target.value)} />
            <InputV2 label="Next action" placeholder="e.g. Follow up with Finance" value={blockerNextAction} onChange={(e) => setBlockerNextAction(e.target.value)} />
            <InputV2 label="Target date" type="date" value={blockerTargetDate} onChange={(e) => setBlockerTargetDate(e.target.value)} />
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <ButtonV2 type="submit" disabled={blockerBusy}>{blockerBusy ? 'Saving…' : 'Save blocker'}</ButtonV2>
              {job.blockerReason ? (
                <ButtonV2
                  type="button"
                  kind="tertiary"
                  disabled={blockerBusy}
                  onClick={async () => {
                    setBlockerBusy(true);
                    setBlockerError(null);
                    try {
                      await updateJobBlocker(job.id, { reason: null, nextAction: null, targetDate: null });
                      setBlockerOpen(false);
                      setToast({ tone: 'success', title: 'Vacancy blocker cleared' });
                      reload();
                    } catch (err) {
                      setBlockerError(errorMessage(err, 'Could not clear the vacancy blocker.'));
                    } finally {
                      setBlockerBusy(false);
                    }
                  }}
                >
                  Clear blocker
                </ButtonV2>
              ) : null}
              <ButtonV2 type="button" kind="secondary" disabled={blockerBusy} onClick={() => setBlockerOpen(false)}>Cancel</ButtonV2>
            </div>
            {blockerError ? <p role="alert" className="rf2-jtable__sub">{blockerError}</p> : null}
          </form>
        ) : null}
      </section>

      <div className="rf2-jobs__filters" role="search" aria-label="Filter candidates in this job">
        <InputV2 label="Search candidates" fieldClassName="rf2-jobs__search rf2-sr-label" placeholder="Search candidates in this job" leadingIcon={<Search />} value={q} onChange={(event) => updateFilter('q', event.target.value)} />
        <SelectV2 label="Stage filter" fieldClassName="rf2-jobs__select rf2-sr-label" value={stageFilter} onChange={(event) => updateFilter('filterStage', event.target.value)}>
          <option value="">All active stages</option>
          {BOARD_STAGES.map((stage) => <option key={stage} value={stage}>{BOARD_LABEL[stage]}</option>)}
        </SelectV2>
        <SelectV2 label="Blocker filter" fieldClassName="rf2-jobs__select rf2-sr-label" value={blockerFilter} onChange={(event) => updateFilter('blocked', event.target.value)}>
          <option value="">All states</option>
          <option value="blocked">Gate blocked only</option>
          <option value="ready">Ready to advance</option>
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
          if (!app || !(BOARD_STAGES as readonly string[]).includes(target)) return;
          if (!moveCheck(app, target, job).ok) return;
          void move(app, target);
        }}
      >
        <p id="pipeline-board-help" className="rf2-sr-only">
          This pipeline has five stages. Drag a file by its initials, or move it with the Move to menu.
        </p>
        <KanbanBoard className="rf2-board" aria-describedby="pipeline-board-help" aria-label={`${title} pipeline`} role="region" tabIndex={0}>
          {BOARD_STAGES.map((stage) => (
            <Column key={stage} stage={stage} apps={columns[stage]} allApps={filteredApps} job={job} moving={moving} onMove={move} />
          ))}
        </KanbanBoard>
        <KanbanOverlay>
          {({ value, variant }) => {
            if (variant !== 'item') return null;
            const app = filteredApps.find((item) => item.id === value);
            return app ? <CardFace app={app} /> : null;
          }}
        </KanbanOverlay>
      </Kanban>
      )}

      <div className="rf2-board__foot">
        <button type="button" className="rf2-link rf2-closed-link" aria-expanded={closedOpen} aria-controls="closed-files" onClick={() => setClosedOpen((v) => !v)}>
          <ArrowRight aria-hidden="true" /> Closed for this job · {closed.rejected} rejected, {closed.joined} joined{closed.withdrawn ? `, ${closed.withdrawn} withdrawn` : ''}
        </button>
        {toast ? (
          <div className="rf2-toast" data-tone={toast.tone} role={toast.tone === 'danger' ? 'alert' : 'status'}>
            {toast.tone === 'danger' ? <CircleX aria-hidden="true" /> : null}
            <div><p className="rf2-toast__title">{toast.title}</p>{toast.body ? <p>{toast.body}</p> : null}</div>
            <button type="button" className="rf2-link" onClick={() => setToast(null)} aria-label="Dismiss">×</button>
          </div>
        ) : null}
      </div>
      {closedOpen ? <ClosedFiles id="closed-files" vacancyId={job.id} /> : null}

      {drawer === 'status' && mayChangeStatus ? <JobStatusDrawer job={job} onClose={() => setDrawer(null)} onDone={() => { setDrawer(null); reload(); }} /> : null}
      {drawer === 'suggest' ? <SuggestDrawer job={job} accepting={accepting} onClose={() => setDrawer(null)} onAdded={reload} /> : null}
      {drawer === 'import' ? <ImportCvsDrawer job={job} onClose={() => setDrawer(null)} onDone={() => { setDrawer(null); reload(); }} onImported={reload} /> : null}
    </div>
  );
}

function Column({ stage, apps, allApps, job, moving, onMove }: { stage: BoardStage; apps: BoardApplication[]; allApps: BoardApplication[]; job: JobDetail; moving: string | null; onMove: (a: BoardApplication, s: BoardStage) => void }) {
  const { active, over } = useDndContext();
  const activeApp = allApps.find((item) => item.id === active?.id);
  const overId = over?.id != null ? String(over.id) : '';
  const overHere = overId === stage || apps.some((item) => item.id === overId);
  const showDrop = Boolean(activeApp && overHere && moveCheck(activeApp, stage, job).ok);
  const headId = `col-${stage}-h`;
  return (
    <KanbanColumn value={stage} className="rf2-col" data-drop={showDrop || undefined} role="region" aria-labelledby={headId}>
      <h2 id={headId} className="rf2-col__head"><span>{BOARD_LABEL[stage]}</span><span className="rf2-col__count" aria-label={`${apps.length} files`}>{apps.length}</span></h2>
      <KanbanColumnContent value={stage} className="rf2-col__list">
        {apps.length === 0 ? <p className="rf2-col__empty">No files in {BOARD_LABEL[stage]}</p> : apps.map((a) => (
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
  const blocked = blockingGate(app);
  const followUp = app.followUpDate ?? app.nextFollowUpAt?.slice(0, 10) ?? null;
  const todayIso = new Date().toISOString().slice(0, 10);
  const activity = cardActivity(app);
  return (
    <>
      {activity ? <p className="rf2-kcard__sub">{activity}</p> : null}
      {app.interview ? <p className="rf2-kcard__iv"><CalendarDays aria-hidden="true" /> {app.interview.when === 'next' ? 'Interview' : 'Last interview'} {formatSlot(app.interview.startAt, app.interview.endAt)}{app.interview.room.name ? ` · ${app.interview.room.name}` : app.interview.room.url ? ' · room link' : ''}</p> : null}
      {blocked ? <p className="rf2-kcard__chip" data-tone="warning" data-testid={preview ? undefined : 'gate-badge'}><CircleAlert aria-hidden="true" /> {GATE_BADGE[blocked.gate]}</p> : null}
      {followUp ? <p className="rf2-kcard__chip" data-tone={followUp < todayIso ? 'warning' : 'info'}><Clock aria-hidden="true" /> Follow-up {formatDay(`${followUp}T12:00:00Z`)}</p> : null}
    </>
  );
}

function CardFace({ app }: { app: BoardApplication }) {
  const name = cardName(app);
  const next = cardNextAction(app);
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
  const targets = BOARD_STAGES.filter((s) => s !== app.stage).map((s) => ({ stage: s, ...moveCheck(app, s, job) }));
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
              <span>{BOARD_LABEL[t.stage]}</span>
              <span className="rf2-menu__hint">{t.ok ? MOVE_GATE_HINT[t.stage] ?? '' : t.reason}</span>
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
  const targets = BOARD_STAGES.filter((s) => s !== app.stage).map((s) => ({ stage: s, ...moveCheck(app, s, job) }));
  const canDrag = targets.some((t) => t.ok) && !moving;
  const next = cardNextAction(app);
  return (
    <KanbanItem value={app.id} asChild disabled={!canDrag}>
    <article className="rf2-kcard" aria-busy={moving || undefined} aria-label={`${name}, ${BOARD_LABEL[app.stage as BoardStage]}`}>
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
      {next ? <Link className="rf2-kcard__next" to={withReturnTo(cardFileHref(app), pageReturn)}>{next.label} <span className="rf2-sr-only">for {name}</span></Link> : null}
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
                const next = cardNextAction(app);
                const stageLabel = (BOARD_STAGES as readonly string[]).includes(app.stage) ? BOARD_LABEL[app.stage as BoardStage] : app.stage;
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
                    <td>{next ? <Link className="rf2-kcard__next" to={withReturnTo(cardFileHref(app), pageReturn)}>{next.label} <span className="rf2-sr-only">for {name}</span></Link> : '—'}</td>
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
    <section id={id} className="rf2-panel" aria-label="Closed files">
      {rows === null ? <SkeletonV2 lines={2} label="Loading closed files…" /> : error ? (
        <div role="alert">
          <EmptyStateV2
            headingLevel={3}
            title="Could not load closed files"
            body={error}
            action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => { setError(null); setRows(null); setAttempt((n) => n + 1); }}>Try again</ButtonV2>}
          />
        </div>
      ) : rows.length === 0 ? <p className="rf2-jtable__sub">No closed files yet.</p> : (
        <ul className="rf2-closed">{rows.map((a) => <li key={a.id}><Link to={withReturnTo(`/applications/${encodeURIComponent(a.id)}`, pageReturn)}>{cardName(a)}</Link> <StatusChip tone={a.stage === 'Joined' ? 'success' : 'neutral'} label={a.stage} /></li>)}</ul>
      )}
    </section>
  );
}
