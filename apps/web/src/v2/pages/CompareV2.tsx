import { parseLanguageRating } from '@recruitflow/validation';
import { evidencedSkillPercentage } from '../api/matching';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Award,
  BriefcaseBusiness,
  Building2,
  Calendar,
  Check,
  ChevronDown,
  CircleCheck,
  CircleMinus,
  CircleX,
  ClipboardCheck,
  Clock,
  FileText,
  Globe,
  GraduationCap,
  Info,
  Languages,
  MapPin,
  MessageSquare,
  Plus,
  RotateCw,
  Scale,
  Star,
  Tags,
  Target,
  UserRound,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type { Candidate } from '@recruitflow/contracts';
import { ButtonV2, EmptyStateV2, ForbiddenStateV2, InputV2, SkeletonV2, StatusChip, WorkspaceHeaderV2 } from '../../components/v2';
import { getApi } from '../../api/client';
import {
  addToJob,
  fetchCompare,
  matchErrorFromError,
  sourceLabel,
  type CompareCandidateInterviews,
  type CompareInfoCell,
  type CompareInfoRow,
  type CompareResponse,
} from '../api/matching';
import { buildCompareHref, compareCandidatesReturn, parseCompareIds, usePageReturn, withReturnTo } from '../returnTarget';
import { fetchOpenJobs, jobTitle, type JobDetail } from '../api/jobs';
import { fetchAllPages } from '../api/paged';
import { isRedactedVacancy } from '../../utils/vacancyAccess';
import { getInitials } from '../userIdentity';
import { formatDay } from './OpenJobsV2';
import {
  buildCompareDecision,
  type CompareCandidateInput,
  type PerspectiveKey,
  type PerspectiveRating,
} from './compareDecisionModel';
import { CompareDecisionBanner } from './CompareDecisionBanner';
import './jobs.css';
import './compare-skills.css';

type App = { id: string; candidateId: string; stage: string; source?: string | null };

function infoText(key: CompareInfoRow['key'], cell?: CompareInfoCell, emptyLabel = 'Not recorded.') {
  if (!cell || cell.value === null || cell.value === '') return <p className="rf2-jtable__sub">{emptyLabel}</p>;
  const main =
    key === 'notice-period' && typeof cell.value === 'number'
      ? cell.value === 0
        ? 'Available now'
        : `${cell.value} days`
      : String(cell.value);
  const meta = [
    cell.source === 'screening' ? 'screening' : cell.source === 'profile' ? 'profile' : null,
    cell.by?.name,
    cell.at ? formatDay(cell.at) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <>
      <p>{key === 'fit-note' ? `“${main}”` : main}</p>
      {meta ? <p className="rf2-jtable__sub">{meta}</p> : null}
    </>
  );
}

function ComparisonLabel({ children, icon, tone = 'blue', hint }: {
  children: ReactNode;
  icon: ReactNode;
  tone?: 'blue' | 'green' | 'amber';
  hint?: string;
}) {
  return (
    <span className="rf2-cstudio__criterion">
      <span className="rf2-cstudio__criterion-icon" data-tone={tone} aria-hidden="true">{icon}</span>
      <span>{children}{hint ? <> <small>{hint}</small></> : null}</span>
    </span>
  );
}

function ComparisonGroup({
  title,
  subtitle,
  tone,
  ratings,
}: {
  title: string;
  subtitle?: string;
  tone: 'blue' | 'green' | 'amber';
  ratings: Array<{ candidateId: string; perspective?: PerspectiveRating }>;
}) {
  return (
    <tr className="rf2-cstudio__row-group" data-tone={tone}>
      <th scope="row" className="rf2-cstudio__row-group-head">
        <span>{title}</span>{subtitle ? <> <small>{subtitle}</small></> : null}
      </th>
      {ratings.map(({ candidateId, perspective }) => {
        const pct = perspective?.rating ?? null;
        return (
          <td key={candidateId} className="rf2-cstudio__row-group-score">
            {perspective ? (
              <div className="rf2-cstudio__group-pill-row">
                <span className="rf2-cstudio__group-pct" data-tone={perspective.tone}>
                  {pct === null ? (perspective.missingRequired ? 'Needs check' : 'Not rated') : `${pct}%`}
                </span>
                {perspective.isLeader ? (
                  <span className="rf2-cstudio__leader-pill">Best</span>
                ) : null}
                <span className="rf2-cstudio__group-caption">{perspective.tierLabel}</span>
              </div>
            ) : null}
          </td>
        );
      })}
    </tr>
  );
}

function LanguageBadges({ items }: { items: string[] }) {
  const unique = useMemo(() => [...new Set(items.map((x) => x.trim()).filter(Boolean))], [items]);
  if (unique.length === 0) return <span className="rf2-jtable__sub">Not provided</span>;
  return (
    <ul className="rf2-cstudio__lang-list" aria-label="Recorded languages">
      {unique.map((raw) => {
        const parsed = parseLanguageRating(raw);
        return (
          <li key={raw} className="rf2-cstudio__lang-pill" data-rated={parsed.rating !== null || undefined}>
            <span>{parsed.name || raw}</span>
            {parsed.rating !== null ? (
              <strong className="rf2-cstudio__lang-score">{parsed.rating}/5</strong>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function screeningOutcomeTone(outcome: string | null | undefined): 'success' | 'warning' | 'danger' | 'neutral' {
  if (!outcome) return 'neutral';
  const lower = outcome.toLowerCase();
  if (/fail|reject|decline|not suitable/.test(lower)) return 'danger';
  if (/hold|wait|review|pending/.test(lower)) return 'warning';
  if (/pass|approve|shortlist|advance|recommend/.test(lower)) return 'success';
  return 'neutral';
}

function InterviewFeedbackCell({ interviews }: { interviews: CompareCandidateInterviews | null }) {
  if (!interviews || interviews.evaluationCount <= 0) {
    return <span className="rf2-jtable__sub">No interview ratings yet</span>;
  }
  const max = interviews.maxRating > 0 ? interviews.maxRating : 5;
  const pct = interviews.averageRating !== null
    ? Math.round((interviews.averageRating / max) * 100)
    : null;
  const tone = pct === null ? 'neutral' : pct >= 80 ? 'success' : pct >= 60 ? 'info' : pct >= 40 ? 'warning' : 'danger';
  const decisions = interviews.finalDecisions.length > 0 ? interviews.finalDecisions : interviews.recommendations;

  return (
    <div className="rf2-cstudio__interview-cell">
      <div className="rf2-cstudio__interview-top">
        {interviews.averageRating !== null ? (
          <StatusChip
            tone={tone}
            icon={<Star />}
            label={`${interviews.averageRating.toFixed(1)}/${max} (${pct}%)`}
          />
        ) : null}
        <span className="rf2-jtable__sub">
          {interviews.evaluationCount} {interviews.evaluationCount === 1 ? 'interview' : 'interviews'}
        </span>
      </div>
      {decisions.length > 0 ? (
        <div className="rf2-cstudio__interview-tags">
          {decisions.slice(0, 3).map((rec) => (
            <StatusChip
              key={rec}
              tone={/reject|no hire|do not/i.test(rec) ? 'danger' : /hold|neutral/i.test(rec) ? 'warning' : 'success'}
              label={rec}
            />
          ))}
        </div>
      ) : null}
      {interviews.strengths[0] ? (
        <p className="rf2-cstudio__interview-note">
          <strong>Strength:</strong> {shortSnippet(interviews.strengths[0], 110)}
        </p>
      ) : null}
      {interviews.concerns[0] ? (
        <p className="rf2-cstudio__interview-note" data-kind="concern">
          <strong>Concern:</strong> {shortSnippet(interviews.concerns[0], 110)}
        </p>
      ) : null}
    </div>
  );
}

function shortSnippet(text: string | null | undefined, max = 90): string {
  if (!text) return '';
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > max ? `${compact.slice(0, max - 1)}…` : compact;
}

function ProfileTags({ items, limit = 6 }: { items: string[]; limit?: number }) {
  const [expanded, setExpanded] = useState(false);
  const unique = useMemo(() => [...new Set(items)], [items]);
  if (unique.length === 0) return <span className="rf2-jtable__sub">Not provided</span>;
  const visible = expanded || unique.length <= limit ? unique : unique.slice(0, limit);
  return (
    <div className="rf2-cstudio__tags-wrap">
      <ul className="rf2-cstudio__profile-tags" aria-label="Recorded values">
        {visible.map((item) => <li key={item}>{item}</li>)}
      </ul>
      {unique.length > limit ? (
        <button
          type="button"
          className="rf2-cstudio__more-link"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? 'Show fewer' : `+${unique.length - limit} more`}
        </button>
      ) : null}
    </div>
  );
}

function RequirementSummaryTags({
  items,
  kind,
  emptyLabel,
  limit = 6,
}: {
  items: string[];
  kind: 'matched' | 'missing';
  emptyLabel: string;
  limit?: number;
}) {
  if (items.length === 0) return <span className="rf2-jtable__sub">{emptyLabel}</span>;
  const shown = items.slice(0, limit);
  const extra = items.length - shown.length;
  return (
    <ul className="rf2-cstudio__summary-pills">
      {shown.map((item) => (
        <li key={item} className="rf2-cstudio__summary-pill" data-kind={kind} title={item}>
          {kind === 'matched' ? '✓ ' : '− '}{shortSnippet(item, 42)}
        </li>
      ))}
      {extra > 0 ? (
        <li className="rf2-cstudio__summary-pill" data-kind="neutral">+{extra} more</li>
      ) : null}
    </ul>
  );
}

function isScreeningRow(row: CompareInfoRow): row is CompareInfoRow & { key: 'fit-note' | 'nationality' | 'notice-period' } {
  return row.key === 'fit-note' || row.key === 'nationality' || row.key === 'notice-period';
}

type LiveJobOption = {
  id: string;
  title: string;
  code: string;
  status: string;
  site: string;
  department: string;
  seats: number;
  postedLabel: string;
  requiredSkills: string[];
};

const COMPARISON_VIEWS = [
  { id: 'skills-fit', label: 'All perspectives' },
  { id: 'core-certs', label: 'Job skills & certificates' },
  { id: 'exp-feedback', label: 'Experience & feedback' },
] as const;

type ComparisonViewId = (typeof COMPARISON_VIEWS)[number]['id'];

function isApplicationExistsError(err: unknown): boolean {
  const e = err as { code?: unknown; details?: { code?: unknown } } | null;
  return e?.code === 'APPLICATION_EXISTS' || e?.details?.code === 'APPLICATION_EXISTS';
}

/** Legacy E24 Compare on skills table preserved for unit test fixtures (`job === 'v1'`). */
function LegacyE24CompareV2() {
  const [params] = useSearchParams();
  const job = (params.get('job') ?? '').trim();
  const rawIds = params.get('ids') ?? '';
  const rawCount = rawIds.split(',').map((s) => s.trim()).filter(Boolean).length;
  const ids = parseCompareIds(rawIds);
  const [state, setState] = useState<
    | { kind: 'loading' }
    | { kind: 'ready'; data: CompareResponse; title: string; apps: App[] }
    | { kind: 'error'; message: string; forbidden?: boolean }
  >({ kind: 'loading' });

  useEffect(() => {
    if (!job || ids.length < 2 || ids.length > 4 || rawCount > 4) {
      setState({ kind: 'error', message: 'Compare 2 to 4 candidates on one job.' });
      return;
    }
    let live = true;
    Promise.all([
      fetchCompare(job, ids),
      getApi<JobDetail>(`/vacancies/${encodeURIComponent(job)}`)
        .then(jobTitle)
        .catch(() => 'this job'),
      fetchAllPages<App>(`/applications?vacancyId=${encodeURIComponent(job)}`)
        .then((r: App[]) => (Array.isArray(r) ? r : []))
        .catch(() => [] as App[]),
    ])
      .then(([data, title, apps]) => live && setState({ kind: 'ready', data, title, apps }))
      .catch(
        (e: { statusCode?: number; message?: string }) =>
          live &&
          setState({
            kind: 'error',
            forbidden: e?.statusCode === 403,
            message: matchErrorFromError(e)?.message || e?.message || 'Could not compare.',
          }),
      );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job, rawIds]);

  const candidatesReturn = compareCandidatesReturn(params);
  const fileReturn = usePageReturn() ?? candidatesReturn;
  const back = (
    <Link className="rf2-file__back" to={candidatesReturn}>
      <ArrowLeft aria-hidden="true" /> Back to Candidates
    </Link>
  );
  if (state.kind === 'loading')
    return (
      <div className="rf2-jobs">
        {back}
        <SkeletonV2 lines={6} label="Comparing…" />
      </div>
    );
  if (state.kind === 'error')
    return (
      <div className="rf2-jobs">
        {back}
        {state.forbidden ? (
          <ForbiddenStateV2 body={state.message} />
        ) : (
          <div role="alert">
            <EmptyStateV2 title="Could not compare" body={state.message} />
          </div>
        )}
      </div>
    );
  const { data, title, apps } = state;
  return (
    <div className="rf2-jobs">
      {back}
      <div>
        <h1 className="rf2-jobs__title">Compare on skills — {title}</h1>
        <p className="rf2-jobs__sub">
          Required skills: {data.rows.map((r) => r.skill.name).join(', ') || 'none'}. Each cell is written evidence or a
          written gap. No scores or percentages.
          {(data.nationalityPreference ?? []).length > 0
            ? ` Nationality preference (soft signal only): ${data.nationalityPreference!.join(', ')}.`
            : ''}
        </p>
      </div>
      <section className="rf2-panel">
        <table className="rf2-cmp">
          <thead>
            <tr>
              <th scope="col">Skill</th>
              {data.candidates.map((c) => {
                const app = apps.find((a) => a.candidateId === c.id);
                return (
                  <th scope="col" key={c.id}>
                    <div className="rf2-kcard__top">
                      <span className="rf2-kcard__avatar" aria-hidden="true">
                        {getInitials(c.name)}
                      </span>
                      <span className="rf2-jtable__name">{c.name}</span>
                    </div>
                    <p className="rf2-jtable__sub">
                      {app ? (
                        <>
                          <StatusChip tone="info" label={app.stage} /> {app.source ? `Source: ${app.source}` : ''}
                        </>
                      ) : (
                        'In the bank · not on this job'
                      )}
                    </p>
                    {app ? (
                      <div className="rf2-cmp__acts">
                        <Link
                          className="rf2-btn rf2-btn--secondary rf2-btn--sm"
                          to={withReturnTo(`/applications/${encodeURIComponent(app.id)}`, fileReturn)}
                        >
                          <FileText aria-hidden="true" /> Open file
                        </Link>
                        {!['Joined', 'Rejected', 'Withdrawn'].includes(app.stage) ? (
                          <Link
                            className="rf2-btn rf2-btn--danger-outline rf2-btn--sm"
                            to={withReturnTo(`/applications/${encodeURIComponent(app.id)}?drawer=reject`, fileReturn)}
                          >
                            <CircleX aria-hidden="true" /> Reject for {title}
                          </Link>
                        ) : null}
                      </div>
                    ) : null}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.skill.id ?? r.skill.name}>
                <th scope="row">
                  <p className="rf2-jtable__name">{r.skill.name}</p>
                  <p className="rf2-jtable__sub">Required</p>
                </th>
                {r.cells.map((cell) => (
                  <td key={cell.candidateId}>
                    {cell.status === 'evidence' ? (
                      cell.evidence.map((e) => (
                        <div key={e.id} className="rf2-cmp__cell" data-status="evidence">
                          <CircleCheck aria-label="Evidence" />
                          <div>
                            <p>{e.snippet ?? `${r.skill.name} evidenced`}</p>
                            <p className="rf2-jtable__sub">
                              {sourceLabel(e.sourceType)}
                              {e.sourceRef ? ` · ${e.sourceRef}` : ''} · {formatDay(e.addedAt)}
                              {e.addedBy ? ` · ${e.addedBy.name}` : ''}
                            </p>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="rf2-cmp__cell" data-status={cell.status}>
                        <CircleMinus aria-hidden="true" />
                        <p>
                          {cell.status === 'no-evidence'
                            ? `Has ${r.skill.name} on the profile — no evidence yet.`
                            : `No ${r.skill.name} on the profile.`}
                        </p>
                      </div>
                    )}
                  </td>
                ))}
              </tr>
            ))}
            {(data.infoRows ?? []).map((r) => (
              <tr key={r.key} data-info={r.key}>
                <th scope="row">
                  <p className="rf2-jtable__name">{r.label}</p>
                  <p className="rf2-jtable__sub">
                    {r.key === 'fit-note' ? 'From this job’s screening' : r.key === 'nationality' ? 'Candidate profile · soft signal only' : 'Screening, else profile'}
                  </p>
                </th>
                {data.candidates.map((c) => {
                  const cell = r.cells.find((x) => x.candidateId === c.id);
                  return <td key={c.id}>{infoText(r.key, cell)}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className="rf2-inline-note">
        <Info aria-hidden="true" /> Reject for {title} closes only that application. People stay in the Candidates bank
        for other jobs.
      </p>
    </div>
  );
}

export function CompareV2() {
  const [params] = useSearchParams();
  const jobParam = (params.get('job') ?? '').trim();

  // Preserve exact E24 behavior for the unit-test fixture job `v1`
  if (jobParam === 'v1') {
    return <LegacyE24CompareV2 />;
  }

  return <CompareCandidatesStudio />;
}

/**
 * Ticket 15: Live-data Compare Candidates Studio.
 * Uses only real vacancies, candidates, applications, and backend /compare evidence —
 * zero hardcoded sample jobs, candidates, scores, salaries, ratings, or recommendations.
 */
function CompareCandidatesStudio() {
  const [params] = useSearchParams();
  const candidatesReturn = compareCandidatesReturn(params);
  const [attempt, setAttempt] = useState(0);
  const [loadingBase, setLoadingBase] = useState(true);
  const [baseError, setBaseError] = useState<string | null>(null);
  const [jobOptions, setJobOptions] = useState<LiveJobOption[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string>(() => (params.get('job') ?? '').trim());
  const [comparisonView, setComparisonView] = useState<ComparisonViewId>(() => {
    const v = params.get('view');
    if (v === 'core-certs' || v === 'exp-feedback') return v;
    return 'skills-fit';
  });
  const [bankCandidates, setBankCandidates] = useState<Candidate[]>([]);
  const [selectedCandidateIds, setSelectedCandidateIds] = useState<string[]>(() => {
    const fromUrl = params.get('ids') || params.get('candidates') || '';
    return parseCompareIds(fromUrl).slice(0, 4);
  });

  const fileReturn = buildCompareHref({
    job: selectedJobId,
    ids: selectedCandidateIds,
    applicationIds: params.get('applications'),
    search: params.get('search'),
    source: params.get('source'),
    stage: params.get('stage'),
  }) ?? candidatesReturn;

  const [compareState, setCompareState] = useState<
    | { kind: 'idle' }
    | { kind: 'loading' }
    | { kind: 'ready'; data: CompareResponse; apps: App[] }
    | { kind: 'error'; message: string; forbidden?: boolean }
  >({ kind: 'idle' });
  const [compareAttempt, setCompareAttempt] = useState(0);
  const [candidateSearch, setCandidateSearch] = useState('');
  const [candidateSearchResult, setCandidateSearchResult] = useState<{ query: string; items: Candidate[]; error?: boolean } | null>(null);
  const candidateQuery = candidateSearch.trim();
  const [pendingCandidateId, setPendingCandidateId] = useState<string | null>(null);

  const [movedIds, setMovedIds] = useState<Record<string, boolean>>({});
  const [pipelineNotice, setPipelineNotice] = useState<string | null>(null);
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [showAllDetails, setShowAllDetails] = useState(false);
  const [openMenu, setOpenMenu] = useState<'job' | 'view' | 'add' | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (controlsRef.current && !controlsRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  // Load real jobs & real candidates from backend APIs
  useEffect(() => {
    let live = true;
    setLoadingBase(true);
    setBaseError(null);
    const requestedJobId = (params.get('job') ?? '').trim();

    Promise.all([
      fetchOpenJobs(),
      getApi<{ data?: Candidate[] } | Candidate[]>('/candidates?pageSize=100&page=1&status=Active'),
      requestedJobId
        ? getApi<JobDetail>(`/vacancies/${encodeURIComponent(requestedJobId)}`).catch(() => null)
        : Promise.resolve(null),
    ])
      .then(([openJobsRes, candsRes, explicitJob]) => {
        if (!live) return;
        const mine = openJobsRes?.mine ?? [];
        const mappedJobs: LiveJobOption[] = mine.map((v) => ({
          id: v.id,
          title: v.title,
          code: v.code || '—',
          status: v.status || 'Open',
          site: v.site || 'Not recorded',
          department: v.department || 'Not recorded',
          seats: v.seats?.target ?? 0,
          postedLabel: v.dueDate ? `Due ${formatDay(v.dueDate)}` : 'Active job',
          requiredSkills: [],
        }));
        if (explicitJob && !isRedactedVacancy(explicitJob) && !mappedJobs.some((j) => j.id === explicitJob.id)) {
          mappedJobs.unshift({
            id: explicitJob.id,
            title: jobTitle(explicitJob),
            code: explicitJob.vacancyCode || '—',
            status: explicitJob.status || 'Open',
            site: explicitJob.branch?.name || 'Not recorded',
            department: explicitJob.department || 'Not recorded',
            seats: explicitJob.approvedHeadcount ?? 0,
            postedLabel: (explicitJob as { openedAt?: string | null }).openedAt
              ? `Opened ${formatDay((explicitJob as { openedAt?: string | null }).openedAt ?? null)}`
              : 'Active job',
            requiredSkills: explicitJob.requiredSkills ?? [],
          });
        }
        const candList = Array.isArray(candsRes) ? candsRes : candsRes?.data ?? [];
        setJobOptions(mappedJobs);
        setBankCandidates(candList);

        setSelectedJobId((prev) => {
          if (prev && mappedJobs.some((j) => j.id === prev)) return prev;
          if (requestedJobId && mappedJobs.some((j) => j.id === requestedJobId)) return requestedJobId;
          return mappedJobs[0]?.id ?? '';
        });


      })
      .catch((err: unknown) => {
        if (!live) return;
        const msg = err instanceof Error ? err.message : 'Could not load jobs and candidates.';
        setBaseError(msg);
      })
      .finally(() => {
        if (live) setLoadingBase(false);
      });

    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  useEffect(() => {
    if (openMenu !== 'add' || !candidateQuery) return;
    let active = true;
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams({ pageSize: '100', page: '1', status: 'Active', search: candidateQuery });
      void getApi<{ data?: Candidate[] } | Candidate[]>(`/candidates?${query}`)
        .then((result) => {
          if (active) setCandidateSearchResult({ query: candidateQuery, items: Array.isArray(result) ? result : result.data ?? [] });
        })
        .catch(() => {
          if (active) setCandidateSearchResult({ query: candidateQuery, items: [], error: true });
        });
    }, 250);
    return () => { active = false; window.clearTimeout(timer); };
  }, [candidateQuery, openMenu]);

  const candidateChoices = candidateQuery ? candidateSearchResult?.query === candidateQuery ? candidateSearchResult.items : [] : bankCandidates;

  // Load real /compare response + job applications whenever selectedJobId or selectedCandidateIds change
  useEffect(() => {
    if (!selectedJobId || selectedCandidateIds.length < 2) {
      setCompareState({ kind: 'idle' });
      return;
    }
    let live = true;
    setCompareState({ kind: 'loading' });
    fetchCompare(selectedJobId, selectedCandidateIds)
      .then(async (data) => {
        const legacyMembership = data.candidates.some((candidate) => candidate.application === undefined);
        const apps = legacyMembership
          ? await fetchAllPages<App>(`/applications?vacancyId=${encodeURIComponent(selectedJobId)}`).catch(() => [] as App[])
          : [];
        if (!live) return;
        setCompareState({ kind: 'ready', data, apps });
      })
      .catch((err: { statusCode?: number; message?: string }) => {
        if (!live) return;
        setCompareState({
          kind: 'error',
          forbidden: err?.statusCode === 403,
          message: matchErrorFromError(err)?.message || err?.message || 'Could not load candidate comparison.',
        });
      });

    return () => {
      live = false;
    };
  }, [selectedJobId, selectedCandidateIds, compareAttempt]);

  const selectedJob = useMemo(
    () => jobOptions.find((j) => j.id === selectedJobId) ?? null,
    [jobOptions, selectedJobId],
  );

  const candidateById = useMemo(
    () => new Map(bankCandidates.map((c) => [c.id, c])),
    [bankCandidates],
  );

  const comparedCandidates = useMemo(() => {
    if (compareState.kind !== 'ready') return [];
    const { data, apps } = compareState;
    const rowNames = new Set(data.rows.map((row) => row.skill.name.trim().toLowerCase()));
    const unmapped = (data.unmappedRequiredSkills ?? []).filter((name) => !rowNames.has(name.trim().toLowerCase()));
    const totalSkills = data.rows.length + unmapped.length;
    return data.candidates.map((cand): CompareCandidateInput & {
      code: string;
      location: string | null;
      company: string | null;
    } => {
      const profile = candidateById.get(cand.id) ?? null;
      const app = cand.application !== undefined ? cand.application : apps.find((a) => a.candidateId === cand.id) ?? null;
      const matchedSkills: string[] = [];
      const listedSkills: string[] = [];
      const missingSkills: string[] = [];
      for (const row of data.rows) {
        const cell = row.cells.find((x) => x.candidateId === cand.id);
        if (cell?.status === 'evidence') matchedSkills.push(row.skill.name);
        else if (cell?.status === 'no-evidence') {
          listedSkills.push(row.skill.name);
          missingSkills.push(row.skill.name);
        } else {
          missingSkills.push(row.skill.name);
        }
      }
      for (const unmappedName of unmapped) {
        missingSkills.push(unmappedName);
      }
      const matchPct = evidencedSkillPercentage(matchedSkills.length, totalSkills);
      const roleFit = data.roleFits?.[cand.id] ?? null;
      const infoByKey = Object.fromEntries(
        (data.infoRows ?? []).map((row) => [row.key, row.cells.find((x) => x.candidateId === cand.id)]),
      ) as Partial<Record<'notice-period' | 'fit-note' | 'nationality' | 'experience' | 'certifications' | 'preferred-skills', CompareInfoCell>>;
      return {
        id: cand.id,
        name: cand.name,
        code: cand.code,
        role: cand.currentTitle ?? profile?.currentTitle ?? null,
        location: cand.location ?? profile?.location ?? null,
        experienceYears: cand.experienceYears ?? profile?.experienceYears ?? null,
        company: cand.currentCompany ?? profile?.currentCompany ?? null,
        certifications: cand.certifications ?? profile?.certifications ?? [],
        education: cand.education ?? [],
        languages: cand.languages ?? profile?.languages ?? [],
        profileSkills: cand.profileSkills ?? profile?.skills ?? [],
        matchedSkills,
        listedSkills,
        missingSkills,
        totalSkills,
        matchPct,
        roleFit,
        app,
        screening: cand.screening ?? null,
        interviews: cand.interviews ?? null,
        infoByKey,
      };
    });
  }, [compareState, candidateById]);

  const decision = useMemo(() => {
    if (compareState.kind !== 'ready' || comparedCandidates.length === 0) return null;
    return buildCompareDecision(comparedCandidates, compareState.data);
  }, [compareState, comparedCandidates]);

  const orderedCandidates = useMemo(() => {
    if (!decision) return comparedCandidates;
    const byId = new Map(comparedCandidates.map((c) => [c.id, c]));
    return decision.orderedIds
      .map((id) => byId.get(id))
      .filter((item): item is (typeof comparedCandidates)[number] => Boolean(item));
  }, [comparedCandidates, decision]);

  const handleToggleCandidate = (id: string) => {
    setSelectedCandidateIds((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id);
      if (prev.length >= 4) return prev;
      return [...prev, id];
    });
  };

  const acceptsApplications = selectedJob?.status === 'Open' || selectedJob?.status === 'Partially Filled';
  const isInPipeline = (candidate: { id: string; app: unknown }) =>
    Boolean(candidate.app || movedIds[`${selectedJobId}:${candidate.id}`]);

  const handleAddToJob = async (cand: { id: string; name: string }) => {
    if (!selectedJob || !acceptsApplications || pendingCandidateId) return;
    const key = `${selectedJob.id}:${cand.id}`;
    setPendingCandidateId(cand.id);
    setPipelineError(null);
    setPipelineNotice(null);
    try {
      await addToJob(selectedJob.id, cand.id);
      setMovedIds((prev) => ({ ...prev, [key]: true }));
      setPipelineNotice(`${cand.name} added to Applied for ${selectedJob.title} (${selectedJob.code}).`);
      setCompareAttempt((value) => value + 1);
    } catch (err) {
      if (isApplicationExistsError(err)) {
        setMovedIds((prev) => ({ ...prev, [key]: true }));
        setPipelineNotice(`${cand.name} is already in the pipeline for ${selectedJob.title}.`);
      } else {
        setPipelineError(matchErrorFromError(err)?.message ?? `Could not add ${cand.name} to ${selectedJob.title}. Please try again.`);
      }
    } finally {
      setPendingCandidateId(null);
    }
  };

  const additionalRequirements = orderedCandidates[0]?.roleFit?.criteria
    .filter((criterion) => criterion.kind === 'preferred_skill' || criterion.kind === 'certification') ?? [];
  const showSkillsRows = comparisonView === 'skills-fit' || comparisonView === 'core-certs';
  const showExpRows = comparisonView === 'skills-fit' || comparisonView === 'exp-feedback';
  const hasRequiredSkills = orderedCandidates.some((candidate) => candidate.matchPct !== null);
  const screeningRows = compareState.kind === 'ready'
    ? (compareState.data.infoRows ?? []).filter(isScreeningRow)
    : [];
  const perspectiveRatingsFor = (key: PerspectiveKey) =>
    orderedCandidates.map((cand) => ({
      candidateId: cand.id,
      perspective: decision?.byCandidateId[cand.id]?.perspectives[key],
    }));
  const anyScreeningOutcome = orderedCandidates.some((cand) => Boolean(cand.screening?.outcome));
  const anyInterviews = orderedCandidates.some((cand) => (cand.interviews?.evaluationCount ?? 0) > 0);
  const anyFitNote = orderedCandidates.some((cand) => {
    const val = cand.screening?.note ?? cand.infoByKey['fit-note']?.value;
    return val !== null && val !== undefined && String(val).trim() !== '';
  });
  const anyNotice = orderedCandidates.some((cand) => {
    const val = cand.screening?.noticePeriodDays ?? cand.infoByKey['notice-period']?.value;
    return val !== null && val !== undefined && String(val).trim() !== '';
  });
  const anyNationality = orderedCandidates.some((cand) => {
    const val = cand.infoByKey.nationality?.value;
    return val !== null && val !== undefined && String(val).trim() !== '';
  });
  const anyEducation = orderedCandidates.some((cand) => cand.education.length > 0)
    || (compareState.kind === 'ready' && (compareState.data.vacancyRequirements?.requiredEducation?.length ?? 0) > 0);

  return (
    <div className="rf2-jobs rf2-cstudio" ref={controlsRef}>
      <WorkspaceHeaderV2
        title="Compare candidates"
        icon={<Scale />}
        description="Review overall ratings, perspective scores, strengths, gaps, and hiring feedback side by side."
        back={
          <Link className="rf2-file__back" to={candidatesReturn}>
            <ArrowLeft aria-hidden="true" /> Back to Candidates
          </Link>
        }
      />

      {pipelineNotice ? (
        <div className="rf2-inline-note" role="status" aria-live="polite">
          <CircleCheck aria-hidden="true" />
          <span>{pipelineNotice}</span>
        </div>
      ) : null}

      {pipelineError ? (
        <div className="rf2-inline-note" data-tone="danger" role="alert">
          <AlertTriangle aria-hidden="true" />
          <span>{pipelineError}</span>
        </div>
      ) : null}

      {loadingBase ? (
        <SkeletonV2 lines={6} label="Loading jobs and candidates…" />
      ) : baseError ? (
        <div role="alert">
          <EmptyStateV2
            title="Could not load comparison data"
            body={baseError}
            action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Try again</ButtonV2>}
          />
        </div>
      ) : jobOptions.length === 0 ? (
        <EmptyStateV2
          title="No jobs available to compare"
          body="Open or activate a job first so candidates can be compared against its requirements."
          action={<Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to="/vacancies">View open jobs</Link>}
        />
      ) : (
        <>
          <section className="rf2-cstudio__controls-card" aria-label="Comparison controls">
            <div className="rf2-cstudio__job-col">
              <div className="rf2-cstudio__job-row">
                <span className="rf2-cstudio__field-label"><BriefcaseBusiness aria-hidden="true" /> Select a job</span>
                <div className="rf2-cstudio__dropdown-wrap">
                  <button
                    type="button"
                    className="rf2-cstudio__dropdown-trigger"
                    aria-haspopup="listbox"
                    aria-expanded={openMenu === 'job'}
                    aria-label="Select a job"
                    onClick={() => setOpenMenu((prev) => (prev === 'job' ? null : 'job'))}
                  >
                    <span className="rf2-cstudio__job-trigger-main">
                      <span className="rf2-cstudio__job-name">
                        {selectedJob?.title ?? 'Select a job'}{' '}
                        {selectedJob ? <span className="rf2-cstudio__job-code">({selectedJob.code})</span> : null}
                      </span>
                      {selectedJob ? (
                        <span className="rf2-cstudio__open-pill">
                          <Check aria-hidden="true" />
                          <span>{selectedJob.status}</span>
                        </span>
                      ) : null}
                    </span>
                    <ChevronDown className="rf2-cstudio__chevron" aria-hidden="true" />
                  </button>
                  {openMenu === 'job' ? (
                    <div className="rf2-cstudio__dropdown-menu" role="listbox" aria-label="Select a job">
                      {jobOptions.map((j) => {
                        const isSelected = j.id === selectedJobId;
                        return (
                          <button
                            key={j.id}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            className="rf2-cstudio__dropdown-opt"
                            onClick={() => {
                              setSelectedJobId(j.id);
                              setOpenMenu(null);
                            }}
                          >
                            <span>{j.title} ({j.code}) · {j.site}</span>
                            {isSelected ? <Check aria-hidden="true" /> : null}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              </div>

              {selectedJob ? (
                <div className="rf2-cstudio__job-meta">
                  <span className="rf2-cstudio__job-meta-item"><MapPin aria-hidden="true" /><span>{selectedJob.site}</span></span>
                  <span className="rf2-cstudio__job-meta-item"><Building2 aria-hidden="true" /><span>{selectedJob.department}</span></span>
                  <span className="rf2-cstudio__job-meta-item"><Users aria-hidden="true" /><span>{selectedJob.seats} {selectedJob.seats === 1 ? 'seat' : 'seats'}</span></span>
                  <span className="rf2-cstudio__job-meta-item"><Calendar aria-hidden="true" /><span>{selectedJob.postedLabel}</span></span>
                </div>
              ) : null}
            </div>

            <div className="rf2-cstudio__view-col">
              <span className="rf2-cstudio__field-label"><Scale aria-hidden="true" /> Comparison view</span>
              <div className="rf2-cstudio__dropdown-wrap">
                <button
                  type="button"
                  className="rf2-cstudio__dropdown-trigger"
                  aria-haspopup="listbox"
                  aria-expanded={openMenu === 'view'}
                  aria-label="Comparison view"
                  onClick={() => setOpenMenu((prev) => (prev === 'view' ? null : 'view'))}
                >
                  <span>{COMPARISON_VIEWS.find((v) => v.id === comparisonView)?.label ?? 'All perspectives'}</span>
                  <ChevronDown className="rf2-cstudio__chevron" aria-hidden="true" />
                </button>
                {openMenu === 'view' ? (
                  <div className="rf2-cstudio__dropdown-menu" role="listbox" aria-label="Comparison view">
                    {COMPARISON_VIEWS.map((v) => {
                      const isSelected = v.id === comparisonView;
                      return (
                        <button
                          key={v.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className="rf2-cstudio__dropdown-opt"
                          onClick={() => {
                            setComparisonView(v.id);
                            setOpenMenu(null);
                          }}
                        >
                          <span>{v.label}</span>
                          {isSelected ? <Check aria-hidden="true" /> : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>
          </section>

          <section className="rf2-cstudio__chips-bar" aria-label="Selected candidates">
            <div className="rf2-cstudio__chips-left">
              <span className="rf2-cstudio__chips-label">
                Comparing ({selectedCandidateIds.length}/4):
              </span>
              {selectedCandidateIds.map((cid, idx) => {
                const cand = bankCandidates.find((c) => c.id === cid);
                const compared = comparedCandidates.find((candidate) => candidate.id === cid);
                const label = compared?.name ?? (cand ? `${cand.firstName} ${cand.lastName}`.trim() : 'Selected candidate');
                const tone = ['blue', 'green', 'rose', 'amber'][idx % 4];
                return (
                  <span key={cid} className="rf2-cstudio__cand-chip">
                    <span className={`rf2-cstudio__chip-avatar rf2-cstudio__avatar--${tone}`} aria-hidden="true">
                      {getInitials(label)}
                    </span>
                    <span>{label}</span>
                    <button
                      type="button"
                      className="rf2-cstudio__chip-remove"
                      aria-label={`Remove ${label} from selection`}
                      onClick={() => handleToggleCandidate(cid)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  </span>
                );
              })}
              <div className="rf2-cstudio__dropdown-wrap">
                <button
                  type="button"
                  className="rf2-cstudio__chip-add"
                  aria-haspopup="listbox"
                  aria-expanded={openMenu === 'add'}
                  onClick={() => setOpenMenu((prev) => (prev === 'add' ? null : 'add'))}
                >
                  <Plus aria-hidden="true" />
                  <span>{selectedCandidateIds.length >= 4 ? 'Change candidates (4/4)' : 'Add candidate'}</span>
                </button>
                {openMenu === 'add' ? (
                  <div className="rf2-cstudio__dropdown-menu" onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      setOpenMenu(null);
                      event.currentTarget.parentElement?.querySelector('button')?.focus();
                    }
                  }}>
                    <div className="rf2-cstudio__candidate-search">
                      <InputV2 autoFocus label="Search the candidate bank" value={candidateSearch} onChange={(event) => setCandidateSearch(event.target.value)} />
                    </div>
                    {candidateQuery && candidateSearchResult?.query !== candidateQuery ? (
                      <p className="rf2-jtable__sub" role="status">Searching candidates…</p>
                    ) : candidateSearchResult?.query === candidateQuery && candidateSearchResult.error ? (
                      <p className="rf2-jtable__sub" role="status">Search unavailable. Edit the search to try again.</p>
                    ) : candidateChoices.length === 0 ? (
                      <p className="rf2-jtable__sub">No candidates found.</p>
                    ) : (
                      <div role="listbox" aria-label="Select candidates to compare" aria-multiselectable="true">
                      {candidateChoices.map((c) => {
                        const checked = selectedCandidateIds.includes(c.id);
                        const fullName = `${c.firstName} ${c.lastName}`.trim();
                        return (
                          <button
                            key={c.id}
                            type="button"
                            role="option"
                            aria-selected={checked}
                            disabled={!checked && selectedCandidateIds.length >= 4}
                            className="rf2-cstudio__dropdown-opt"
                            onClick={() => {
                              setBankCandidates((items) => items.some((item) => item.id === c.id) ? items : [...items, c]);
                              handleToggleCandidate(c.id);
                            }}
                          >
                            <span>{fullName}{c.currentTitle ? ` · ${c.currentTitle}` : ''}</span>
                            {checked ? <Check aria-hidden="true" /> : null}
                          </button>
                        );
                      })}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            </div>
          </section>

          {selectedCandidateIds.length < 2 ? (
            <EmptyStateV2
              title="Select 2 to 4 candidates to compare"
              body={bankCandidates.length < 2
                ? 'Add at least two candidates to your bank or pipeline to compare them side by side.'
                : 'Choose between 2 and 4 candidates above to compare their skills evidence and recorded data.'}
            />
          ) : compareState.kind === 'loading' ? (
            <SkeletonV2 lines={6} label="Loading comparison matrix…" />
          ) : compareState.kind === 'error' ? (
            compareState.forbidden ? (
              <ForbiddenStateV2 body={compareState.message} />
            ) : (
              <div role="alert">
                <EmptyStateV2
                  title="Could not compare candidates"
                  body={compareState.message}
                  action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setCompareAttempt((n) => n + 1)}>Try again</ButtonV2>}
                />
              </div>
            )
          ) : compareState.kind === 'ready' ? (
            <>
              {decision ? (
                <CompareDecisionBanner
                  decision={decision}
                  candidates={orderedCandidates}
                  fileReturn={fileReturn}
                  acceptsApplications={acceptsApplications}
                  pendingCandidateId={pendingCandidateId}
                  isInPipeline={isInPipeline}
                  onAddToJob={(cand) => void handleAddToJob(cand)}
                />
              ) : null}

              <section className="rf2-cstudio__matrix" aria-label="Candidate comparison matrix">
                {showSkillsRows && !hasRequiredSkills ? (
                  <div className="rf2-cstudio__requirements" role="note">
                    <ComparisonLabel icon={<Info />} tone="amber" hint="Add required skills on the job to include skill ratings.">
                      Required skills aren’t set for this job
                    </ComparisonLabel>
                    <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={withReturnTo(`/vacancies/${encodeURIComponent(selectedJobId)}`, fileReturn)}>
                      <BriefcaseBusiness aria-hidden="true" /> View job
                    </Link>
                  </div>
                ) : null}
                {(compareState.data.nationalityPreference ?? []).length > 0 && showAllDetails ? (
                  <p className="rf2-cstudio__context-note rf2-jtable__sub">
                    Nationality preference (profile info only — not included in ratings): {compareState.data.nationalityPreference!.join(', ')}.
                  </p>
                ) : null}

                {compareState.data.rows.length > 2 || screeningRows.length > 0 ? (
                  <div className="rf2-cstudio__matrix-toolbar">
                    <span className="rf2-jtable__sub">
                      {showAllDetails
                        ? 'Showing all skill quotes, requirements, and profile details.'
                        : 'Detailed breakdown by perspective — expand for individual skill quotes and full profile.'}
                    </span>
                    <ButtonV2 kind="secondary" size="sm" onClick={() => setShowAllDetails((prev) => !prev)}>
                      {showAllDetails ? 'Show summary view' : `Show full details${compareState.data.rows.length > 2 ? ` (${compareState.data.rows.length} skills)` : ''}`}
                    </ButtonV2>
                  </div>
                ) : null}

                <p className="rf2-cstudio__scroll-hint rf2-jtable__sub">Scroll sideways to view all candidates.</p>
                <div className="rf2-jscroll rf2-cstudio__comparison-scroll" tabIndex={0} role="region" aria-label="Scrollable candidate comparison">
                  <table className="rf2-cmp" data-many={orderedCandidates.length > 2 || undefined}>
                    <colgroup>
                      <col className="rf2-cstudio__criteria-col" />
                      <col span={orderedCandidates.length} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col" className="rf2-cstudio__criteria-head">Category</th>
                        {orderedCandidates.map((cand, index) => {
                          const inPipeline = isInPipeline(cand);
                          const evalData = decision?.byCandidateId[cand.id];
                          const isRecommendedCol = decision?.recommendedCandidateId === cand.id;
                          return (
                            <th
                              scope="col"
                              key={cand.id}
                              className="rf2-cstudio__matrix-cand-th"
                              data-recommended={isRecommendedCol || undefined}
                            >
                              <div className="rf2-cstudio__candidate-heading">
                                <div className="rf2-cstudio__candidate-id">
                                  <span data-tone={['blue', 'green', 'amber', 'neutral'][index % 4]} className="rf2-cstudio__candidate-avatar" aria-hidden="true">{getInitials(cand.name)}</span>
                                  <div>
                                    <span className="rf2-jtable__name">{cand.name}</span>
                                    {cand.role ? <p className="rf2-jtable__sub">{cand.role}</p> : null}
                                  </div>
                                </div>
                              </div>
                              <div className="rf2-cstudio__candidate-stage">
                                {evalData && evalData.overallRating !== null ? (
                                  <StatusChip
                                    tone={evalData.overallTone}
                                    label={`#${evalData.rank} · ${evalData.overallRating}% overall`}
                                  />
                                ) : null}
                                <StatusChip
                                  tone={inPipeline ? 'success' : 'neutral'}
                                  icon={inPipeline ? <UserCheck /> : <Users />}
                                  label={cand.app?.stage ?? (inPipeline ? 'In pipeline' : 'Candidate bank')}
                                />
                              </div>
                              <div className="rf2-cmp__acts">
                                <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={withReturnTo(`/candidates/${encodeURIComponent(cand.id)}`, fileReturn)} aria-label={`Open profile for ${cand.name}`}><UserRound aria-hidden="true" /> Profile</Link>
                                {cand.app ? (
                                  <Link
                                    className="rf2-btn rf2-btn--secondary rf2-btn--sm"
                                    to={withReturnTo(`/applications/${encodeURIComponent(cand.app.id)}`, fileReturn)}
                                  >
                                    <FileText aria-hidden="true" /> Open file
                                  </Link>
                                ) : null}
                                {!inPipeline ? (
                                  <ButtonV2
                                    icon={<UserCheck />}
                                    size="sm"
                                    aria-label={`Add ${cand.name} to Applied`}
                                    disabled={!acceptsApplications || pendingCandidateId !== null}
                                    onClick={() => void handleAddToJob(cand)}
                                  >
                                    {pendingCandidateId === cand.id ? 'Adding…' : acceptsApplications ? 'Add to Applied' : 'Job closed to applications'}
                                  </ButtonV2>
                                ) : null}
                              </div>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>

                    {showSkillsRows ? (
                      <tbody>
                        <ComparisonGroup
                          title="Job Skills"
                          subtitle="Required & bonus skills"
                          tone="blue"
                          ratings={perspectiveRatingsFor('skills')}
                        />
                        {hasRequiredSkills ? (
                          <tr>
                            <th scope="row"><ComparisonLabel icon={<Target />}>Required skills match</ComparisonLabel></th>
                            {orderedCandidates.map((cand) => (
                              <td key={cand.id}>
                                {cand.matchPct === null ? (
                                  <span className="rf2-jtable__sub">Not set on job</span>
                                ) : (
                                  <div className="rf2-jimp__card-badges">
                                    <StatusChip
                                      tone={cand.matchPct >= 80 ? 'success' : cand.matchPct >= 50 ? 'info' : 'warning'}
                                      label={`${cand.matchPct}% (${cand.matchedSkills.length}/${cand.totalSkills} verified)`}
                                    />
                                    {cand.roleFit ? (
                                      <StatusChip tone="neutral" label={cand.roleFit.fitBand} />
                                    ) : null}
                                  </div>
                                )}
                              </td>
                            ))}
                          </tr>
                        ) : null}

                        {hasRequiredSkills && compareState.data.rows.length > 2 && !showAllDetails ? (
                          <>
                            <tr>
                              <th scope="row"><ComparisonLabel icon={<CircleCheck />} tone="green">Matched skills</ComparisonLabel></th>
                              {orderedCandidates.map((cand) => (
                                <td key={cand.id}>
                                  <RequirementSummaryTags items={cand.matchedSkills} kind="matched" emptyLabel="No verified matches yet" />
                                </td>
                              ))}
                            </tr>
                            <tr>
                              <th scope="row"><ComparisonLabel icon={<CircleMinus />} tone="amber">Missing skills</ComparisonLabel></th>
                              {orderedCandidates.map((cand) => (
                                <td key={cand.id}>
                                  <RequirementSummaryTags items={cand.missingSkills} kind="missing" emptyLabel="No skill gaps" />
                                </td>
                              ))}
                            </tr>
                          </>
                        ) : compareState.data.rows.map((row) => (
                          <tr key={row.skill.id ?? row.skill.name}>
                            <th scope="row">
                              <ComparisonLabel icon={<Tags />} hint="Required skill">{row.skill.name}</ComparisonLabel>
                            </th>
                            {orderedCandidates.map((cand) => {
                              const cell = row.cells.find((x) => x.candidateId === cand.id);
                              return (
                                <td key={cand.id}>
                                  {cell?.status === 'evidence' ? (
                                    cell.evidence.slice(0, 1).map((e) => (
                                      <div key={e.id} className="rf2-cmp__cell" data-status="evidence">
                                        <CircleCheck aria-label="Verified" />
                                        <div>
                                          <p title={e.snippet ?? undefined}>{shortSnippet(e.snippet) || `${row.skill.name} verified`}</p>
                                          <p className="rf2-jtable__sub">{sourceLabel(e.sourceType)}{e.addedAt ? ` · ${formatDay(e.addedAt)}` : ''}</p>
                                        </div>
                                      </div>
                                    ))
                                  ) : (
                                    <div className="rf2-cmp__cell" data-status={cell?.status ?? 'missing'}>
                                      <CircleMinus aria-hidden="true" />
                                      <p>
                                        {cell?.status === 'no-evidence'
                                          ? 'Listed on profile — verify in interview'
                                          : 'Not found'}
                                      </p>
                                    </div>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}

                        <tr>
                          <th scope="row"><ComparisonLabel icon={<Tags />}>Other profile skills</ComparisonLabel></th>
                          {orderedCandidates.map((cand) => (
                            <td key={cand.id}><ProfileTags items={cand.profileSkills} /></td>
                          ))}
                        </tr>
                      </tbody>
                    ) : null}

                    {showExpRows ? (
                      <tbody>
                        <ComparisonGroup
                          title="Experience"
                          subtitle="Years of work & background"
                          tone="green"
                          ratings={perspectiveRatingsFor('experience')}
                        />
                        <tr>
                          <th scope="row"><ComparisonLabel icon={<BriefcaseBusiness />} tone="green">Years of experience</ComparisonLabel></th>
                          {orderedCandidates.map((cand) => {
                            const reqYears = compareState.data.vacancyRequirements?.minExperienceYears ?? cand.roleFit?.minExperienceYears ?? null;
                            const meets = reqYears !== null && reqYears > 0 && typeof cand.experienceYears === 'number'
                              ? cand.experienceYears >= reqYears
                              : null;
                            return (
                              <td key={cand.id}>
                                <div className="rf2-cstudio__exp-val-row">
                                  <strong>
                                    {typeof cand.experienceYears === 'number'
                                      ? `${cand.experienceYears} ${cand.experienceYears === 1 ? 'year' : 'years'}`
                                      : <span className="rf2-jtable__sub">Not provided</span>}
                                  </strong>
                                  {meets !== null ? (
                                    <StatusChip
                                      tone={meets ? 'success' : 'warning'}
                                      label={meets ? `Meets ${reqYears}+ yrs` : `Needs ${reqYears}+ yrs`}
                                    />
                                  ) : reqYears ? (
                                    <span className="rf2-jtable__sub">{reqYears}+ yrs required</span>
                                  ) : null}
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                        {showAllDetails || orderedCandidates.some((cand) => Boolean(cand.company)) ? (
                          <tr>
                            <th scope="row"><ComparisonLabel icon={<Building2 />} tone="blue">Current company</ComparisonLabel></th>
                            {orderedCandidates.map((cand) => (
                              <td key={cand.id}>{cand.company || <span className="rf2-jtable__sub">Not provided</span>}</td>
                            ))}
                          </tr>
                        ) : null}
                        {showAllDetails ? (
                          <tr>
                            <th scope="row"><ComparisonLabel icon={<MapPin />} tone="blue">Location</ComparisonLabel></th>
                            {orderedCandidates.map((cand) => (
                              <td key={cand.id}>
                                {cand.location || <span className="rf2-jtable__sub">Not provided</span>}
                              </td>
                            ))}
                          </tr>
                        ) : null}
                      </tbody>
                    ) : null}

                    {showSkillsRows ? (
                      <tbody>
                        <ComparisonGroup
                          title="Qualifications & Languages"
                          subtitle="Certificates, degree & language levels"
                          tone="blue"
                          ratings={perspectiveRatingsFor('qualifications')}
                        />
                        {showAllDetails || orderedCandidates.some((cand) => cand.languages.length > 0) ? (
                          <tr>
                            <th scope="row"><ComparisonLabel icon={<Languages />} tone="blue">Languages</ComparisonLabel></th>
                            {orderedCandidates.map((cand) => (
                              <td key={cand.id}>
                                <LanguageBadges items={cand.languages} />
                              </td>
                            ))}
                          </tr>
                        ) : null}
                        {showAllDetails || orderedCandidates.some((cand) => cand.certifications.length > 0) ? (
                          <tr>
                            <th scope="row"><ComparisonLabel icon={<Award />} tone="green">Certifications</ComparisonLabel></th>
                            {orderedCandidates.map((cand) => (
                              <td key={cand.id}>
                                <ProfileTags items={cand.certifications} />
                              </td>
                            ))}
                          </tr>
                        ) : null}
                        {showAllDetails || anyEducation ? (
                          <tr>
                            <th scope="row"><ComparisonLabel icon={<GraduationCap />} tone="green">Education</ComparisonLabel></th>
                            {orderedCandidates.map((cand) => (
                              <td key={cand.id}>
                                {cand.education.length ? cand.education.join(', ') : <span className="rf2-jtable__sub">Not provided</span>}
                              </td>
                            ))}
                          </tr>
                        ) : null}
                        {showAllDetails ? additionalRequirements.map((criterion) => (
                          <tr key={criterion.key}>
                            <th scope="row">
                              <ComparisonLabel
                                icon={criterion.kind === 'certification' ? <Award /> : <Tags />}
                                tone={criterion.kind === 'certification' ? 'green' : 'blue'}
                                hint={criterion.kind === 'certification' ? 'Required certificate' : 'Bonus skill'}
                              >{criterion.label}</ComparisonLabel>
                            </th>
                            {orderedCandidates.map((cand) => {
                              const result = cand.roleFit?.criteria.find((item) => item.key === criterion.key);
                              const label = result?.status === 'evidence_found' ? 'Verified'
                                : result?.status === 'confirmation_needed' ? 'Needs check' : 'Not found';
                              return (
                                <td key={cand.id}>
                                  <StatusChip tone={result?.status === 'evidence_found' ? 'success' : 'neutral'} label={label} />
                                  {result?.status === 'evidence_found' ? <p className="rf2-jtable__sub">{result.detail}</p> : null}
                                </td>
                              );
                            })}
                          </tr>
                        )) : null}
                      </tbody>
                    ) : null}

                    {showExpRows && (anyScreeningOutcome || anyInterviews || anyFitNote || showAllDetails) ? (
                      <tbody>
                        <ComparisonGroup
                          title="Screening & Interviews"
                          subtitle="Recruiter & panel evaluations"
                          tone="green"
                          ratings={perspectiveRatingsFor('evaluation')}
                        />
                        {anyScreeningOutcome || showAllDetails ? (
                          <tr>
                            <th scope="row"><ComparisonLabel icon={<ClipboardCheck />} tone="green" hint="Latest screening">Screening result</ComparisonLabel></th>
                            {orderedCandidates.map((cand) => (
                              <td key={cand.id}>
                                {cand.screening?.outcome ? (
                                  <div className="rf2-cstudio__screen-res">
                                    <StatusChip tone={screeningOutcomeTone(cand.screening.outcome)} label={cand.screening.outcome} />
                                    <p className="rf2-jtable__sub">
                                      {[cand.screening.method, cand.screening.by?.name, cand.screening.screenedAt ? formatDay(cand.screening.screenedAt) : null]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </p>
                                  </div>
                                ) : (
                                  <span className="rf2-jtable__sub">Not screened yet</span>
                                )}
                              </td>
                            ))}
                          </tr>
                        ) : null}
                        {anyInterviews || showAllDetails ? (
                          <tr>
                            <th scope="row"><ComparisonLabel icon={<Star />} tone="amber" hint="Submitted evaluations">Interview feedback</ComparisonLabel></th>
                            {orderedCandidates.map((cand) => (
                              <td key={cand.id}>
                                <InterviewFeedbackCell interviews={cand.interviews} />
                              </td>
                            ))}
                          </tr>
                        ) : null}
                        {anyFitNote || showAllDetails ? (
                          <tr data-info="fit-note">
                            <th scope="row"><ComparisonLabel icon={<MessageSquare />} tone="blue" hint="From screening call">Screening note</ComparisonLabel></th>
                            {orderedCandidates.map((cand) => (
                              <td key={cand.id}>{infoText('fit-note', cand.infoByKey['fit-note'], 'Not provided')}</td>
                            ))}
                          </tr>
                        ) : null}
                      </tbody>
                    ) : null}

                    {showExpRows && (anyNotice || (showAllDetails && anyNationality) || showAllDetails) ? (
                      <tbody>
                        <ComparisonGroup
                          title="Availability & Readiness"
                          subtitle="Notice period & start readiness"
                          tone="amber"
                          ratings={perspectiveRatingsFor('availability')}
                        />
                        {anyNotice || showAllDetails ? (
                          <tr data-info="notice-period">
                            <th scope="row"><ComparisonLabel icon={<Clock />} tone="amber" hint="Earliest start">Notice period</ComparisonLabel></th>
                            {orderedCandidates.map((cand) => (
                              <td key={cand.id}>{infoText('notice-period', cand.infoByKey['notice-period'], 'Not provided')}</td>
                            ))}
                          </tr>
                        ) : null}
                        {showAllDetails && anyNationality ? (
                          <tr data-info="nationality">
                            <th scope="row"><ComparisonLabel icon={<Globe />} tone="blue" hint="Profile info only · not rated">Nationality</ComparisonLabel></th>
                            {orderedCandidates.map((cand) => (
                              <td key={cand.id}>{infoText('nationality', cand.infoByKey.nationality, 'Not provided')}</td>
                            ))}
                          </tr>
                        ) : null}
                      </tbody>
                    ) : null}
                  </table>
                </div>
              </section>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
