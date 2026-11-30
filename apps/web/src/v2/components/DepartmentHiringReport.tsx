import { useEffect, useId, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Armchair, BriefcaseBusiness, Building2, ChevronDown, ClipboardList, RotateCw, UserCheck } from 'lucide-react';
import type { DepartmentHiring } from '@recruitflow/contracts';
import { getApi } from '../../api/client';
import { ButtonV2, EmptyStateV2, SelectV2, SkeletonV2, StatusChip } from '../../components/v2';
import { withReturnTo } from '../returnTarget';
import { buildOperationalReportQuery, type OperationalReportsFilter } from './OperationalReportsPanel';
import './department-hiring-report.css';

type LoadState =
  | { key: string; kind: 'loading' }
  | { key: string; kind: 'ready'; rows: DepartmentHiring[] }
  | { key: string; kind: 'error'; message: string };

export function DepartmentHiringReport({ filters, refresh = 0, showJobLinks = true }: {
  filters: Omit<OperationalReportsFilter, 'country'>;
  refresh?: number;
  showJobLinks?: boolean;
}) {
  const titleId = useId();
  const detailId = useId();
  const { pathname, search } = useLocation();
  const [attempt, setAttempt] = useState(0);
  const [selection, setSelection] = useState<string | null>(null);
  const [view, setView] = useState('all');
  const query = buildOperationalReportQuery(filters);
  const key = `${query}:${attempt}:${refresh}`;
  const [state, setState] = useState<LoadState>({ key, kind: 'loading' });

  useEffect(() => {
    let active = true;
    setState({ key, kind: 'loading' });
    getApi<DepartmentHiring[]>(`/reports/hiring-by-department${query}`)
      .then((rows) => {
        if (!active) return;
        if (!Array.isArray(rows) || rows.some((row) => !Array.isArray(row.jobs))) {
          throw new Error('Department job details are unavailable.');
        }
        setState({ key, kind: 'ready', rows });
      })
      .catch((err: unknown) => {
        if (active) setState({ key, kind: 'error', message: err instanceof Error ? err.message : 'Could not load departments.' });
      });
    return () => { active = false; };
  }, [key, query]);

  const current = state.key === key ? state : null;
  const rows = current?.kind === 'ready' ? current.rows : [];
  const visible = view === 'open' ? rows.filter((row) => row.openJobs > 0)
    : view === 'no-applications' ? rows.filter((row) => row.jobs.some((job) => job.remainingSeats > 0 && job.applications === 0))
    : rows;
  const selected = visible.find((row) => row.key === selection);
  const totals = visible.reduce((all, row) => ({
    jobs: all.jobs + row.openJobs,
    seats: all.seats + row.remainingSeats,
    applications: all.applications + row.applications,
    hires: all.hires + row.joined,
  }), { jobs: 0, seats: 0, applications: 0, hires: 0 });

  return (
    <section className="rf2-department-report" aria-labelledby={titleId}>
      <header className="rf2-department-report__head">
        <div className="rf2-department-report__heading">
          <span className="rf2-department-report__icon" data-tone="info"><Building2 aria-hidden="true" /></span>
          <div>
            <h2 id={titleId}>Hiring by department</h2>
            <p>Open jobs and seats today. Applications and recorded hires for the selected period.</p>
          </div>
        </div>
        {rows.length ? (
          <SelectV2 label="Show departments" value={view} onChange={(event) => { setView(event.target.value); setSelection(null); }}>
            <option value="all">All departments</option>
            <option value="open">With open jobs</option>
            <option value="no-applications">Open jobs with no applications</option>
          </SelectV2>
        ) : null}
      </header>

      {!current || current.kind === 'loading' ? <SkeletonV2 lines={4} label="Loading department report" /> : null}
      {current?.kind === 'error' ? (
        <EmptyStateV2 headingLevel={3} title="Could not load the department report" body={current.message}
          action={<ButtonV2 size="sm" kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Retry department report</ButtonV2>} />
      ) : null}
      {current?.kind === 'ready' && !visible.length ? (
        <EmptyStateV2 headingLevel={3} title={rows.length ? 'No departments match this view' : 'No hiring data in this scope'}
          body={rows.length ? 'Choose All departments to see the available results.' : 'Open jobs and activity in the selected period will appear here.'} />
      ) : null}
      {visible.length > 0 ? (
        <>
          <dl className="rf2-department-report__metrics">
            {[
              { label: 'Open jobs', value: totals.jobs, Icon: BriefcaseBusiness, tone: 'info' },
              { label: 'Remaining seats', value: totals.seats, Icon: Armchair, tone: 'warning' },
              { label: 'Applications', value: totals.applications, Icon: ClipboardList, tone: 'info' },
              { label: 'Recorded hires', value: totals.hires, Icon: UserCheck, tone: 'success' },
            ].map(({ label, value, Icon, tone }) => (
              <div key={label}>
                <dt><span className="rf2-department-report__icon" data-tone={tone}><Icon aria-hidden="true" /></span>{label}</dt>
                <dd>{value.toLocaleString('en-GB')}</dd>
              </div>
            ))}
          </dl>
          <div className="rf2-department-report__scroll" role="region" aria-label="Department totals" tabIndex={0}>
            <table className="rf2-jtable" aria-label="Department hiring totals">
              <thead><tr><th scope="col">Department</th><th scope="col">Open jobs</th><th scope="col">Remaining seats</th><th scope="col">Applications</th><th scope="col">Recorded hires</th></tr></thead>
              <tbody>
                {visible.map((row) => (
                  <tr key={row.key} data-selected={selected?.key === row.key || undefined}>
                    <th scope="row">
                      <button type="button" className="rf2-department-report__toggle" aria-expanded={selected?.key === row.key}
                        aria-controls={selected?.key === row.key ? detailId : undefined}
                        onClick={() => setSelection(selected?.key === row.key ? null : row.key)}>
                        {row.department}<ChevronDown aria-hidden="true" />
                      </button>
                    </th>
                    <td>{row.openJobs}</td><td>{row.remainingSeats}</td><td>{row.applications}</td><td>{row.joined}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      {selected ? (
        <section className="rf2-department-report__detail" id={detailId} aria-labelledby={`${detailId}-title`}>
          <h3 id={`${detailId}-title`}>{selected.department} jobs</h3>
          <div className="rf2-department-report__scroll" role="region" aria-label="Jobs in selected department" tabIndex={0}>
            <table className="rf2-jtable" aria-label={`${selected.department} jobs`}>
              <thead><tr><th scope="col">Job</th><th scope="col">Site</th><th scope="col">Status</th><th scope="col">Remaining seats</th><th scope="col">Applications</th><th scope="col">Recorded hires</th></tr></thead>
              <tbody>
                {selected.jobs.map((job) => (
                  <tr key={job.id}>
                    <th scope="row">
                      {showJobLinks ? <Link className="rf2-link" to={withReturnTo(`/vacancies/${encodeURIComponent(job.id)}`, pathname + search)}>{job.title}</Link> : <span>{job.title}</span>}
                      <p className="rf2-jtable__sub">{job.code}</p>
                    </th>
                    <td>{job.site}</td>
                    <td><StatusChip tone={job.status === 'On Hold' ? 'warning' : job.remainingSeats > 0 ? 'info' : 'neutral'} label={job.status} /></td>
                    <td>{job.remainingSeats}</td><td data-needs-applications={job.remainingSeats > 0 && job.applications === 0 || undefined}>{job.applications}</td><td>{job.joined}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </section>
  );
}
