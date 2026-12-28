import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Calendar, Clock, AlertTriangle, Users, RotateCw, CheckCircle2, ClipboardCheck, FileSignature, Search, ShieldCheck, UserX } from 'lucide-react';
import { ButtonV2, EmptyStateV2, PaginationBarV2, SkeletonV2, StatusChip, WorkspaceHeaderV2 } from '../../components/v2';
import { InputV2 } from '../../components/v2/Field';
import { getApi, ApiError } from '../../api/client';
import { useMediaQuery } from '../../components/ui/useMediaQuery';
import { useOptionalAuth } from '../../auth/AuthContext';
import { useCachedResource } from '../api/useCachedResource';
import { usePaginatedView } from '../api/usePaginatedView';
import {
  extractReadinessSummary,
  readinessFirstBlocker,
  readinessNextActionLabel,
  readinessOverdue,
  type AnyReadiness,
} from '../api/readiness';
import {
  requirementCleared,
} from '../../components/candidate/JoiningChecklist';
import { OnboardingChecklistDrawer, type OnboardingCase, type OnboardingCasePatch } from '../drawers/OnboardingChecklistDrawer';
import { getInitials } from '../userIdentity';
import './jobs.css';
import './team.css';
import './joining-v2.css';

export interface JoiningCase extends OnboardingCase {
  ownerUserId: string | null;
  checklistProgress?: number;
  completedItems?: number;
  totalItems?: number;
  readinessSummary?: AnyReadiness | null;
  readiness?: AnyReadiness | null;
}

const statusTone = (status: string): 'info' | 'success' | 'warning' | 'danger' => {
  switch (status) {
    case 'Joined':
      return 'success';
    case 'Awaiting Joining':
      return 'info';
    case 'Postponed':
      return 'warning';
    case 'No-show':
      return 'danger';
    default:
      return 'info';
  }
};

export interface JoiningForecastItem {
  applicationId: string;
  hiringCaseId: string | null;
  offerId: string | null;
  candidateName: string;
  positionTitle: string;
  branchId: string | null;
  branchName: string;
  expectedJoiningDate: string;
  monthKey: string;
  contractSigned: boolean;
  stage: string;
  offerStatus: string | null;
  ownerName: string;
}

export interface JoiningForecastBucket {
  month: string;
  total: number;
  signed: number;
  pendingSignature: number;
  items: JoiningForecastItem[];
}

export interface JoiningForecast {
  timezone: string;
  asOf: string;
  thisMonth: JoiningForecastBucket;
  nextMonth: JoiningForecastBucket;
}

const forecastMonthFormatter = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function forecastMonthLabel(month: string): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? month : forecastMonthFormatter.format(date);
}

function formatPlannedDate(value: string | null | undefined): string {
  if (!value) return 'Not set';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Not set' : date.toLocaleDateString('en-GB', { timeZone: 'UTC' });
}

function withChecklistProgress(item: JoiningCase): JoiningCase {
  const reqs = item.complianceRequirements ?? [];
  const completed = reqs.filter((req) => req && requirementCleared(req)).length;
  const total = reqs.length;
  const checklistProgress = total > 0 ? Math.round((completed / total) * 100) : 0;
  return {
    ...item,
    checklistProgress,
    completedItems: completed,
    totalItems: total,
  };
}

// Network, rate limit and server-side errors can be retried. Permission or
// missing-record errors must not keep previously scoped content visible.
function retainJoiningOnRefreshError(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof ApiError && (error.statusCode === 429 || error.statusCode >= 500));
}

function JoiningContext({ compact, title, children }: { compact: boolean; title: string; children: ReactNode }) {
  if (!compact) return <>{children}</>;
  return (
    <details className="rf2-joining__context">
      <summary>{title}</summary>
      {children}
    </details>
  );
}

export function JoiningV2() {
  const compact = useMediaQuery('(max-width: 1023px)');
  const canRecord = useOptionalAuth()?.user?.permissions?.includes('RECORD_ACTUAL_JOINING');
  const [params, setParams] = useSearchParams();
  const [attempt, setAttempt] = useState(0);
  const [forecastBucket, setForecastBucket] = useState<'thisMonth' | 'nextMonth' | null>(null);
  const [page, setPage] = useState(1);
  const [forecastPage, setForecastPage] = useState(1);
  const lastOpenedCaseIdRef = useRef<string | null>(null);
  const shouldRestoreFocusRef = useRef(false);
  const joiningSearchRef = useRef<HTMLInputElement>(null);

  const statusFilter = params.get('status') || '';
  const searchFilter = params.get('search') || '';
  const activeCaseId = params.get('caseId');
  const drawerMode = params.get('drawer');

  const updateParams = (patch: Record<string, string | null>) => {
    if ('status' in patch || 'search' in patch) {
      setPage(1);
      setForecastPage(1);
    }
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [key, val] of Object.entries(patch)) {
        if (val) next.set(key, val);
        else next.delete(key);
      }
      return next;
    });
  };

  const joiningRes = useCachedResource<JoiningCase[]>({
    key: 'joining',
    attempt,
    retainOnRefreshError: retainJoiningOnRefreshError,
    fetcher: () => getApi<JoiningCase[]>('/hiring').then((data) =>
      (Array.isArray(data) ? data : []).map(withChecklistProgress),
    ),
  });

  const forecastRes = useCachedResource<JoiningForecast | null>({
    key: 'joining-forecast',
    attempt,
    fetcher: () => getApi<JoiningForecast>('/hiring/forecast').catch(() => null),
  });
  const forecast = forecastRes.kind === 'ready'
    && forecastRes.data
    && forecastRes.data.thisMonth
    && forecastRes.data.nextMonth
    ? forecastRes.data
    : null;
  const activeForecast = forecast && forecastBucket ? forecast[forecastBucket] : null;
  const activeForecastItems = (activeForecast?.items ?? []).filter((item) => {
    if (!searchFilter) return true;
    const q = searchFilter.toLowerCase();
    return item.candidateName.toLowerCase().includes(q)
      || item.positionTitle.toLowerCase().includes(q)
      || item.branchName.toLowerCase().includes(q);
  });

  const items = joiningRes.kind === 'ready' ? joiningRes.data : [];
  const loading = joiningRes.kind === 'loading';
  const refreshWarning = joiningRes.kind === 'ready' && joiningRes.refreshError ? (
    <div className="rf2-panel" role="alert">
      <p className="rf2-inline-note" data-tone="warning"><AlertTriangle aria-hidden="true" /> Could not refresh joining records. Your last saved changes and open draft are still here.</p>
      <ButtonV2 kind="secondary" icon={<RotateCw />} loading={joiningRes.isRefreshing} onClick={() => setAttempt((n) => n + 1)}>Retry refresh</ButtonV2>
    </div>
  ) : null;
  const error = joiningRes.kind === 'error'
    ? (joiningRes.error instanceof ApiError ? joiningRes.error.message : 'Could not load joining records.')
    : null;

  const awaitingCount = items.filter((i) => i.status === 'Awaiting Joining').length;
  const joinedCount = items.filter((i) => i.status === 'Joined').length;
  const postponedCount = items.filter((i) => i.status === 'Postponed').length;
  const noshowCount = items.filter((i) => i.status === 'No-show').length;
  const totalCount = items.length;

  const filtered = items.filter((item) => {
    if (statusFilter && item.status !== statusFilter) return false;
    if (searchFilter) {
      const q = searchFilter.toLowerCase();
      const matchName = item.candidateName?.toLowerCase().includes(q);
      const matchPos = item.positionTitle?.toLowerCase().includes(q);
      const matchBranch = item.branchName?.toLowerCase().includes(q);
      if (!matchName && !matchPos && !matchBranch) return false;
    }
    return true;
  });

  const pager = usePaginatedView({
    items: filtered,
    page,
    cacheKeyPrefix: `joining:s=${statusFilter}:q=${searchFilter.trim().toLowerCase()}`,
  });
  const forecastPager = usePaginatedView({
    items: activeForecastItems,
    page: forecastPage,
    cacheKeyPrefix: `joining:forecast:${forecastBucket ?? 'none'}:q=${searchFilter.trim().toLowerCase()}`,
  });

  const activeCase = items.find((i) => i.id === activeCaseId);
  const isChecklistRoute = drawerMode === 'checklist' && Boolean(activeCaseId);

  useEffect(() => {
    if (isChecklistRoute || loading || !shouldRestoreFocusRef.current) return;
    shouldRestoreFocusRef.current = false;
    const targetId = lastOpenedCaseIdRef.current;
    const btn = targetId ? Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-case-id]'))
      .find((el) => el.dataset.caseId === targetId) : undefined;
    (btn ?? joiningSearchRef.current)?.focus();
  }, [isChecklistRoute, loading]);

  const handleCloseChecklist = () => {
    shouldRestoreFocusRef.current = true;
    updateParams({ caseId: null, drawer: null });
  };

  const handleChecklistUpdated = (caseId: string, patch?: OnboardingCasePatch) => {
    if (patch && joiningRes.kind === 'ready') {
      const nextItems = joiningRes.data.map((item) => (
        item.id === caseId
          ? withChecklistProgress({
              ...item,
              ...(patch.plannedJoiningDate !== undefined ? { plannedJoiningDate: patch.plannedJoiningDate } : {}),
              ...(patch.complianceRequirements !== undefined ? { complianceRequirements: patch.complianceRequirements } : {}),
            })
          : item
      ));
      joiningRes.setData(nextItems);
    }
    setAttempt((n) => n + 1);
  };

  if (isChecklistRoute) {
    if (activeCase) {
      return (
        <div className="rf2-jobs rf2-team rf2-joining">
          {refreshWarning}
          <OnboardingChecklistDrawer
            hiringCase={activeCase}
            onClose={handleCloseChecklist}
            onUpdated={(patch) => handleChecklistUpdated(activeCase.id, patch)}
          />
        </div>
      );
    }
    if (loading) {
      return (
        <div className="rf2-jobs rf2-team rf2-joining">
          <section className="rf2-panel">
            <SkeletonV2 lines={6} label="Loading onboarding checklist…" />
          </section>
        </div>
      );
    }
    return (
      <div className="rf2-jobs rf2-team rf2-joining">
        <section className="rf2-panel">
          <EmptyStateV2
            title={error ? 'Could not load joining record' : 'Joining record not found'}
            body={error ?? 'This onboarding record is unavailable or outside your scope.'}
            action={(
              <div className="rf2-joining__empty-actions">
                <ButtonV2 kind="secondary" onClick={handleCloseChecklist}>
                  Back to joining
                </ButtonV2>
                {error ? (
                  <ButtonV2 kind="primary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>
                    Try again
                  </ButtonV2>
                ) : null}
              </div>
            )}
          />
        </section>
      </div>
    );
  }

  return (
    <div className="rf2-jobs rf2-team rf2-joining">
      <WorkspaceHeaderV2
        variant="hero"
        eyebrow="Saudi German Health · Joining & onboarding"
        title="Joining & Onboarding"
        icon={<Calendar />}
        description="Check start dates, pre-boarding tasks, and who has joined."
        heroAside={!compact && (
          <div className="rf2-hero-stats">
            <div className="rf2-hero-stats__top">
              <span className="rf2-hero-stats__label">Onboarding snapshot</span>
            </div>
            <dl className="rf2-hero-stats__grid" aria-label="Onboarding snapshot">
              <div className="rf2-hero-stats__item">
                <dt>Awaiting</dt>
                <dd>{awaitingCount}</dd>
              </div>
              <div className="rf2-hero-stats__item">
                <dt>Joined</dt>
                <dd>{joinedCount}</dd>
              </div>
              <div className="rf2-hero-stats__item">
                <dt>Total</dt>
                <dd>{totalCount}</dd>
              </div>
            </dl>
          </div>
        )}
      />

      <ul className="rf2-team__summary-cards rf2-team__summary-cards--5" aria-label="Joining summary">
        <li>
          <span className="rf2-team__sum-icon" data-tone="info" aria-hidden="true"><Clock /></span>
          <span className="rf2-team__sum-copy">
            <span className="rf2-team__sum-value">{awaitingCount}</span>
            <span className="rf2-team__sum-label">Awaiting Joining</span>
          </span>
        </li>
        <li>
          <span className="rf2-team__sum-icon" data-tone="success" aria-hidden="true"><CheckCircle2 /></span>
          <span className="rf2-team__sum-copy">
            <span className="rf2-team__sum-value">{joinedCount}</span>
            <span className="rf2-team__sum-label">Joined</span>
          </span>
        </li>
        <li>
          <span className="rf2-team__sum-icon" data-tone="warning" aria-hidden="true"><AlertTriangle /></span>
          <span className="rf2-team__sum-copy">
            <span className="rf2-team__sum-value">{postponedCount}</span>
            <span className="rf2-team__sum-label">Postponed</span>
          </span>
        </li>
        <li>
          <span className="rf2-team__sum-icon" data-tone="danger" aria-hidden="true"><UserX /></span>
          <span className="rf2-team__sum-copy">
            <span className="rf2-team__sum-value">{noshowCount}</span>
            <span className="rf2-team__sum-label">No-show</span>
          </span>
        </li>
        <li>
          <span className="rf2-team__sum-icon" data-tone="info" aria-hidden="true"><Users /></span>
          <span className="rf2-team__sum-copy">
            <span className="rf2-team__sum-value">{totalCount}</span>
            <span className="rf2-team__sum-label">Total in scope</span>
          </span>
        </li>
      </ul>

      <JoiningContext compact={compact} title="Joining workflow guide">
        <ol className="rf2-joining__steps" aria-label="Joining workflow guide">
          <li>
            <span className="rf2-joining__step-ico" aria-hidden="true"><FileSignature /></span>
            <div>
              <strong>1. Offer accepted</strong>
              <span>Candidate enters pre-boarding with target start date</span>
            </div>
          </li>
          <li>
            <span className="rf2-joining__step-ico" aria-hidden="true"><ClipboardCheck /></span>
            <div>
              <strong>2. Pre-boarding &amp; licences</strong>
              <span>Verify required SCFHS, background, and medical checks</span>
            </div>
          </li>
          <li>
            <span className="rf2-joining__step-ico" aria-hidden="true"><ShieldCheck /></span>
            <div>
              <strong>3. Final hiring approval</strong>
              <span>Approved headcount and compliance sign-off completed</span>
            </div>
          </li>
          <li>
            <span className="rf2-joining__step-ico" aria-hidden="true"><CheckCircle2 /></span>
            <div>
              <strong>4. Record Day-One joining</strong>
              <span>Confirm actual start date, postponed, or no-show status</span>
            </div>
          </li>
        </ol>
      </JoiningContext>

      {forecast ? (
        <JoiningContext compact={compact} title="Expected joiners forecast">
          <section className="rf2-panel rf2-joining__forecast" aria-labelledby="forecast-h">
            <header className="rf2-joining__forecast-head">
                <h2 id="forecast-h" className="rf2-card__title">Expected joiners forecast</h2>
                <p className="rf2-file__muted">Upcoming start dates for active offers ({forecast.timezone}).</p>
            </header>
            <div className="rf2-joining__forecast-months">
              {(['thisMonth', 'nextMonth'] as const).map((key) => {
                const bucket = forecast[key];
                const isSelected = forecastBucket === key;
                return (
                  <div key={key} className="rf2-joining__month" data-testid={`forecast-card-${key}`} data-selected={isSelected || undefined}>
                    <div className="rf2-joining__month-head">
                      <div>
                        <h3>{forecastMonthLabel(bucket.month)}</h3>
                        <p className="rf2-file__muted">{key === 'thisMonth' ? 'This month' : 'Next month'}</p>
                      </div>
                      <span className="rf2-team__sum-value" data-testid={`forecast-total-${key}`}>{bucket.total}</span>
                    </div>
                    <div className="rf2-joining__month-status">
                      <StatusChip tone="success" label={`${bucket.signed} verified signed`} />
                      <StatusChip tone="warning" label={`${bucket.pendingSignature} pending signature`} />
                    </div>
                    <ButtonV2
                      kind="secondary"
                      size="sm"
                      aria-expanded={isSelected}
                      aria-controls={isSelected ? 'joining-forecast-detail' : undefined}
                      onClick={() => {
                        setForecastPage(1);
                        setForecastBucket(isSelected ? null : key);
                      }}
                    >
                      {isSelected ? 'Hide list' : `View ${key === 'thisMonth' ? 'this month' : 'next month'} list`}
                    </ButtonV2>
                  </div>
                );
              })}
            </div>

            {activeForecast ? (
              <div className="rf2-joining__forecast-detail" id="joining-forecast-detail" data-testid="forecast-drilldown">
                <h3 className="rf2-card__title">
                  Expected joiners for {forecastMonthLabel(activeForecast.month)} ({activeForecastItems.length})
                </h3>
                {activeForecastItems.length === 0 ? (
                  <p className="rf2-file__muted">{activeForecast.total === 0 ? 'No expected joiners for this month.' : 'No expected joiners match your search.'}</p>
                ) : (
                  <>
                  <div className="rf2-jscroll" role="region" aria-label="Scrollable expected joiners" tabIndex={0}>
                    <table className="rf2-jtable" aria-label={`Expected joiners for ${activeForecast.month}`}>
                      <thead>
                        <tr>
                          <th scope="col">Candidate</th>
                          <th scope="col">Position & Site</th>
                          <th scope="col">Expected Date</th>
                          <th scope="col">Contract</th>
                          <th scope="col">Stage</th>
                          <th scope="col">Owner</th>
                        </tr>
                      </thead>
                      <tbody>
                        {forecastPager.pageRows.map((row) => (
                          <tr key={row.applicationId}>
                            <td>
                              <Link className="rf2-kcard__name" to={`/applications/${encodeURIComponent(row.applicationId)}`}>
                                {row.candidateName}
                              </Link>
                            </td>
                            <td>{[row.positionTitle, row.branchName].filter(Boolean).join(' · ')}</td>
                            <td>{row.expectedJoiningDate}</td>
                            <td>
                              <StatusChip
                                tone={row.contractSigned ? 'success' : 'warning'}
                                label={row.contractSigned ? 'Verified signed' : 'Pending signature'}
                              />
                            </td>
                            <td>{row.stage}</td>
                            <td>{row.ownerName}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBarV2
                    ariaLabel="Expected joiners pagination"
                    itemLabel="joiners"
                    page={forecastPager.safePage}
                    pageCount={forecastPager.pageCount}
                    start={forecastPager.start}
                    end={forecastPager.end}
                    total={forecastPager.total}
                    onPageChange={setForecastPage}
                  />
                  </>
                )}
              </div>
            ) : null}
          </section>
        </JoiningContext>
      ) : null}

      <div className="rf2-team__toolbar">
        <div className="rf2-row-between" style={{ width: '100%', gap: '1rem', flexWrap: 'wrap' }}>
          <div className="rf2-tabs" role="tablist" aria-label="Status filters">
            <button
              type="button"
              className="rf2-tab"
              role="tab"
              aria-selected={!statusFilter}
              onClick={() => updateParams({ status: null })}
            >
              All
              <span className="rf2-tab__count" aria-hidden={!compact}>{totalCount}</span>
            </button>
            <button
              type="button"
              className="rf2-tab"
              role="tab"
              aria-selected={statusFilter === 'Awaiting Joining'}
              onClick={() => updateParams({ status: 'Awaiting Joining' })}
            >
              Awaiting
              <span className="rf2-tab__count" aria-hidden={!compact}>{awaitingCount}</span>
            </button>
            <button
              type="button"
              className="rf2-tab"
              role="tab"
              aria-selected={statusFilter === 'Joined'}
              onClick={() => updateParams({ status: 'Joined' })}
            >
              Joined
              <span className="rf2-tab__count" aria-hidden={!compact}>{joinedCount}</span>
            </button>
            <button
              type="button"
              className="rf2-tab"
              role="tab"
              aria-selected={statusFilter === 'Postponed'}
              onClick={() => updateParams({ status: 'Postponed' })}
            >
              Postponed
              <span className="rf2-tab__count" aria-hidden={!compact}>{postponedCount}</span>
            </button>
            <button
              type="button"
              className="rf2-tab"
              role="tab"
              aria-selected={statusFilter === 'No-show'}
              onClick={() => updateParams({ status: 'No-show' })}
            >
              No-show
              <span className="rf2-tab__count" aria-hidden={!compact}>{noshowCount}</span>
            </button>
          </div>

          <div style={{ flex: '1 1 300px', minWidth: 'min(100%, 300px)', maxWidth: 420 }}>
            <InputV2
              ref={joiningSearchRef}
              label="Search candidates"
              fieldClassName="rf2-jobs__search rf2-sr-label"
              placeholder="Search candidate, position or site…"
              leadingIcon={<Search />}
              value={searchFilter}
              onChange={(e) => updateParams({ search: e.target.value || null })}
            />
          </div>
        </div>
      </div>

      {refreshWarning}
      <section className="rf2-panel">
        {loading ? <SkeletonV2 lines={6} label="Loading onboarding candidates…" /> : null}

        {error ? (
          <div role="alert">
            <EmptyStateV2
              title="Could not load joining records"
              body={error}
              action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Try again</ButtonV2>}
            />
          </div>
        ) : null}

        {!loading && !error && filtered.length === 0 ? (
          <EmptyStateV2
            title="No joining records found"
            body={items.length === 0 ? 'No accepted offers are currently awaiting or recording onboarding.' : 'No candidates match the selected filters.'}
          />
        ) : null}

        {!loading && !error && filtered.length > 0 ? (
          <>
            <div className="rf2-jscroll" role="region" aria-label="Joining candidates list" tabIndex={compact ? undefined : 0}>
              <table className="rf2-jtable rf2-joining__cases" aria-label="Joining candidates">
                <thead>
                  <tr>
                    <th scope="col">Candidate</th>
                    <th scope="col">Position & Site</th>
                    <th scope="col">Target Start Date</th>
                    <th scope="col">Pre-boarding Checklist</th>
                    <th scope="col">Status</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {pager.pageRows.map((item) => {
                    const readiness = extractReadinessSummary(item);
                    const blocker = readinessFirstBlocker(readiness);
                    const overdue = readinessOverdue(readiness);
                    const nextLabel = readinessNextActionLabel(readiness);
                    return (
                    <tr key={item.id}>
                      <td>
                        <div className="rf2-intv-mgr__cand">
                          <span className="rf2-avatar rf2-team__avatar" aria-hidden="true">{getInitials(item.candidateName)}</span>
                          <span className="rf2-jtable__name">{item.candidateName}</span>
                        </div>
                      </td>
                      <td data-label="Position & Site">
                        <div>
                          <strong className="block font-medium">{item.positionTitle}</strong>
                          <span className="block text-sm rf2-ink-muted">{item.branchName}</span>
                        </div>
                      </td>
                      <td data-label="Target Start Date">
                        <span className="rf2-intv-mgr__when">
                          <Calendar aria-hidden="true" />
                          {formatPlannedDate(item.plannedJoiningDate)}
                        </span>
                      </td>
                      <td data-label="Pre-boarding Checklist">
                        <div className="rf2-joining__progress">
                          <span className="text-xs font-medium">
                            {item.completedItems ?? 0}/{item.totalItems ?? 0} items
                          </span>
                          <div className="rf2-joining__progress-track">
                            <div
                              className="rf2-joining__progress-fill"
                              data-done={(item.checklistProgress ?? 0) === 100 || undefined}
                              style={{ width: `${item.checklistProgress ?? 0}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td data-label="Status">
                        <div className="rf2-joining__status-cell">
                          <div className="rf2-joining__status-chips">
                            <StatusChip tone={statusTone(item.status)} label={item.status} />
                            {blocker || overdue ? (
                              <StatusChip
                                tone={overdue ? 'danger' : 'warning'}
                                label={blocker ? `${overdue ? 'Overdue · ' : ''}${blocker}` : 'Overdue'}
                              />
                            ) : null}
                          </div>
                          {nextLabel ? <p className="rf2-jtable__sub">{nextLabel}</p> : null}
                        </div>
                      </td>
                      <td>
                        <ButtonV2
                          kind="secondary"
                          size="sm"
                          data-case-id={item.id}
                          onClick={() => {
                            lastOpenedCaseIdRef.current = item.id;
                            shouldRestoreFocusRef.current = true;
                            updateParams({ caseId: item.id, drawer: 'checklist' });
                          }}
                        >
                          {canRecord && item.status === 'Awaiting Joining' ? 'Confirm joining' : 'View checklist'}
                        </ButtonV2>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <PaginationBarV2
              ariaLabel="Joining candidates pagination"
              itemLabel="candidates"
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

    </div>
  );
}
