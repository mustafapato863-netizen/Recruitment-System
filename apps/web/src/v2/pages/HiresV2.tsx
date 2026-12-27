import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ClipboardCheck, RotateCw, Search } from 'lucide-react';
import { ButtonV2, EmptyStateV2, InputV2, PaginationBarV2, SkeletonV2, StatusChip, type StatusTone, WorkspaceHeaderV2 } from '../../components/v2';
import { getApi } from '../../api/client';
import { useCachedResource } from '../api/useCachedResource';
import { usePaginatedView } from '../api/usePaginatedView';
import {
  extractReadinessSummary,
  readinessFirstBlocker,
  readinessNextActionLabel,
  readinessOverdue,
  type AnyReadiness,
} from '../api/readiness';
import '../styles/v2-layout.css';

type HiringCaseRow = {
  id: string;
  candidateName: string;
  positionTitle: string;
  branchName: string;
  plannedJoiningDate?: string | null;
  status: string;
  /** Meeting notes 2026-11-25 (item 6): reporting cycle recorded at Joined. */
  reportingCycle?: string | null;
  /** Meeting notes 2026-11-25 (item 6): the NewJoinerTargets task status. */
  newJoinerTargetsStatus?: 'Pending' | 'Done' | null;
  ownerUserId?: string | null;
  approvedHeadcount?: number | null;
  joinedHeadcount?: number | null;
  readinessSummary?: AnyReadiness | null;
  readiness?: AnyReadiness | null;
};

const filters = ['', 'Pending Compliance', 'Pending Final Approval', 'Awaiting Joining', 'Joined', 'Postponed', 'No-show', 'Withdrawn'] as const;
const tone: Record<string, StatusTone> = {
  'Pending Compliance': 'warning',
  'Pending Final Approval': 'warning',
  'Awaiting Joining': 'info',
  Joined: 'success',
  Postponed: 'warning',
  'No-show': 'danger',
  Withdrawn: 'neutral',
};
function nextStep(status: string): string {
  if (status === 'Pending Compliance') return 'Complete checks';
  if (status === 'Pending Final Approval') return 'Review approval';
  if (status === 'Awaiting Joining') return 'Confirm joining';
  return 'View case';
}
function caseHref(id: string, status: string): string {
  const path = `/hires/${encodeURIComponent(id)}`;
  return status === 'Awaiting Joining' ? `${path}#checklist` : path;
}
function dateLabel(value: string | null | undefined): string {
  if (!value) return 'Not set';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not set' : new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }).format(date);
}

/** Native V2 hiring-case index; detail actions stay in the authorized hiring-case API. */
export function HiresV2() {
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState(1);
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const search = params.get('q') ?? '';

  const hiresRes = useCachedResource<HiringCaseRow[]>({
    key: 'hires',
    attempt,
    fetcher: async () => {
      const rows = await getApi<HiringCaseRow[]>('/hiring');
      if (!Array.isArray(rows)) throw new Error('The hiring-case response was invalid.');
      return rows;
    },
  });
  const state = useMemo(() => (
    hiresRes.kind === 'loading'
      ? ({ kind: 'loading' } as const)
      : hiresRes.kind === 'error'
        ? ({ kind: 'error', message: hiresRes.error instanceof Error ? hiresRes.error.message : 'Unable to load hiring cases.' } as const)
        : ({ kind: 'ready', records: hiresRes.data } as const)
  ), [hiresRes]);

  const rows = useMemo(() => {
    if (state.kind !== 'ready') return [];
    const query = search.trim().toLocaleLowerCase();
    return state.records.filter((item) => (!status || item.status === status)
      && (!query || [item.candidateName, item.positionTitle, item.branchName].some((field) => field.toLocaleLowerCase().includes(query))));
  }, [state, status, search]);

  const pager = usePaginatedView({
    items: rows,
    page,
    cacheKeyPrefix: `hires:s=${status}:q=${search.trim().toLocaleLowerCase()}`,
  });

  const change = (patch: Record<string, string | null>) => {
    setPage(1);
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
  };

  return (
    <div className="rf2-jobs rf2-team">
      <WorkspaceHeaderV2
        variant="hero"
        eyebrow="Saudi German Health · Hiring cases"
        title="Hiring cases"
        icon={<ClipboardCheck />}
        description="Check compliance, final approvals, and confirmed start dates."
        actions={
          <ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Refresh</ButtonV2>
        }
      />

      <div className="rf2-team__toolbar">
        <div className="rf2-row-between" style={{ flexWrap: 'wrap', width: '100%', gap: '1rem' }}>
          <div className="rf2-tabs" role="group" aria-label="Hiring-case status">
            {filters.map((value) => (
              <button key={value} type="button" className="rf2-tab" aria-pressed={status === value}
                onClick={() => change({ status: value || null })}>
                {value || 'All cases'}
                {state.kind === 'ready' ? <span className="rf2-tab__count" aria-hidden="true">{value ? state.records.filter((x) => x.status === value).length : state.records.length}</span> : null}
              </button>
            ))}
          </div>
          <div style={{ width: 285, maxWidth: '100%' }}>
            <InputV2 label="Search hiring cases" fieldClassName="rf2-jobs__search rf2-sr-label" leadingIcon={<Search />}
              placeholder="Candidate, position or site" value={search} onChange={(e) => change({ q: e.target.value || null })} />
          </div>
        </div>
      </div>
      <section className="rf2-panel">
        {state.kind === 'loading' ? <SkeletonV2 lines={5} label="Loading hiring cases…" /> : null}
        {state.kind === 'error' ? <div role="alert"><EmptyStateV2 title="Unable to load hiring cases" body={state.message}
          action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Try again</ButtonV2>} /></div> : null}
        {state.kind === 'ready' && rows.length === 0 ? (
          <EmptyStateV2 title="No hiring cases found" body={state.records.length ? 'No records match the selected filters.' : 'When an offer is accepted, its hiring case will appear here.'} />
        ) : null}
        {state.kind === 'ready' && rows.length > 0 ? (
          <>
            <div className="rf2-jscroll">
              <table className="rf2-jtable" aria-label="Hiring cases">
                <thead><tr><th scope="col">Candidate</th><th scope="col">Position / Site</th><th scope="col">Planned start</th><th scope="col">Status</th><th scope="col">Reporting cycle</th><th scope="col">Next step</th></tr></thead>
                <tbody>{pager.pageRows.map((item) => {
                  const readiness = extractReadinessSummary(item);
                  const blocker = readinessFirstBlocker(readiness);
                  const overdue = readinessOverdue(readiness);
                  const actionLabel = readinessNextActionLabel(readiness) ?? nextStep(item.status);
                  return (
                  <tr key={item.id}>
                    <td><strong className="rf2-jtable__name">{item.candidateName}</strong></td>
                    <td><strong>{item.positionTitle}</strong><p className="rf2-jtable__sub">{item.branchName}</p></td>
                    <td>{dateLabel(item.plannedJoiningDate)}</td>
                    <td>
                      <StatusChip tone={tone[item.status] ?? 'neutral'} label={item.status} />
                      {blocker || overdue ? (
                        <StatusChip
                          tone={overdue ? 'danger' : 'warning'}
                          label={blocker ? `${overdue ? 'Overdue · ' : ''}${blocker}` : 'Overdue'}
                        />
                      ) : null}
                    </td>
                    <td>{item.reportingCycle ? `${item.reportingCycle === 'weekly' ? 'Weekly' : 'Monthly'}${item.newJoinerTargetsStatus ? ` · Targets ${item.newJoinerTargetsStatus === 'Done' ? 'set' : 'pending'}` : ''}` : '—'}</td>
                    <td><Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={caseHref(item.id, item.status)}>{actionLabel}</Link></td>
                  </tr>
                  );
                })}</tbody>
              </table>
            </div>
            <PaginationBarV2
              ariaLabel="Hiring cases pagination"
              itemLabel="cases"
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
      <p className="rf2-jtable__sub">Final approval does not automatically mark the candidate as Joined. The responsible recruiter records the actual start separately.</p>
    </div>
  );
}
