import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowUpRight, CheckCircle2, Clock3, FileSignature, MessageCircle, RotateCw, Search, Send, type LucideIcon } from 'lucide-react';
import type { Offer, OfferStatus } from '@recruitflow/contracts';
import { getApi } from '../../api/client';
import { ButtonV2, EmptyStateV2, InputV2, PaginationBarV2, SelectV2, SkeletonV2, StatusChip, type StatusTone, WorkspaceHeaderV2 } from '../../components/v2';
import { useCachedResource } from '../api/useCachedResource';
import { usePaginatedView } from '../api/usePaginatedView';
import { extractReadinessSummary, readinessFirstBlocker, readinessNextActionLabel, readinessOverdue } from '../api/readiness';
import '../styles/v2-layout.css';
import { cairoToday } from '../api/jobs';
import { withReturnTo } from '../returnTarget';
import './offers-v2.css';

type OfferResponse = Offer[] | { data: Offer[] };

const STATUS: Record<OfferStatus, { label: string; tone: StatusTone; next: string }> = {
  Draft: { label: 'Draft', tone: 'neutral', next: 'Prepare or submit for approval' },
  'Pending Approval': { label: 'Pending approval', tone: 'warning', next: 'Waiting for an approval decision' },
  Approved: { label: 'Approved', tone: 'info', next: 'Ready to send to candidate' },
  Sent: { label: 'Sent', tone: 'info', next: 'Awaiting candidate response' },
  Revised: { label: 'Revised', tone: 'neutral', next: 'Review latest version' },
  Accepted: { label: 'Accepted', tone: 'success', next: 'Review pre-hire status' },
  Declined: { label: 'Declined', tone: 'danger', next: 'View recorded response' },
  Expired: { label: 'Expired', tone: 'danger', next: 'Review whether to revise' },
  Withdrawn: { label: 'Withdrawn', tone: 'neutral', next: 'Create new version or close file' },
};

const QUEUE: Array<{ status: OfferStatus; label: string; tone: StatusTone; icon: LucideIcon }> = [
  { status: 'Pending Approval', label: 'Awaiting approval', tone: 'warning', icon: Clock3 },
  { status: 'Approved', label: 'Ready to send', tone: 'info', icon: Send },
  { status: 'Sent', label: 'Awaiting response', tone: 'info', icon: MessageCircle },
  { status: 'Accepted', label: 'Accepted offers', tone: 'success', icon: CheckCircle2 },
];

const belongsToStatus = (offer: Offer, status: string) => status === 'all' || offer.status === status;

function displayDate(raw: string | null | undefined): string {
  if (!raw) return 'Not recorded';
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? 'Not recorded' : new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Africa/Cairo' }).format(date);
}

/**
 * V2 offers index.
 *
 * Offer work queue. Changes to an offer take place in its application file.
 */
export function OffersV2() {
  const [params, setParams] = useSearchParams();
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState(1);

  const rawStatus = params.get('status');
  const filter = rawStatus === 'pending' ? 'Pending Approval'
    : rawStatus && Object.hasOwn(STATUS, rawStatus) ? rawStatus : 'all';
  const search = params.get('q') || '';
  const vacancyId = params.get('vacancyId') || '';

  const offersRes = useCachedResource<Offer[]>({
    key: 'offers',
    attempt: refresh,
    fetcher: async () => {
      const response = await getApi<OfferResponse>('/offers');
      const offers = Array.isArray(response) ? response : response.data;
      if (!Array.isArray(offers)) throw new Error('The offers response was not a list.');
      return offers;
    },
  });
  const state = useMemo(() => (
    offersRes.kind === 'loading'
      ? ({ kind: 'loading' } as const)
      : offersRes.kind === 'error'
        ? ({ kind: 'error', message: offersRes.error instanceof Error ? offersRes.error.message : 'Could not load offers.' } as const)
        : ({ kind: 'ready', offers: offersRes.data } as const)
  ), [offersRes]);

  const available = useMemo(() => (state.kind === 'ready' ? state.offers : []), [state]);
  const scoped = useMemo(
    () => available.filter((offer) => !vacancyId || offer.vacancyId === vacancyId),
    [available, vacancyId],
  );
  const jobOptions = useMemo(() => {
    const jobs = new Map<string, string>();
    for (const offer of available) {
      if (offer.vacancyId) jobs.set(offer.vacancyId, offer.positionTitle || 'Position unavailable');
    }
    return [...jobs].sort(([, a], [, b]) => a.localeCompare(b));
  }, [available]);
  const shown = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return scoped
      .filter((offer) => belongsToStatus(offer, filter))
      .filter((offer) => !query || [offer.offerCode, offer.candidateName ?? '', offer.positionTitle ?? '', offer.applicationCode ?? '']
        .some((field) => field.toLocaleLowerCase().includes(query)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [scoped, filter, search]);
  const pager = usePaginatedView({
    items: shown,
    page,
    cacheKeyPrefix: `offers:s=${filter}:v=${vacancyId}:q=${search.trim().toLocaleLowerCase()}`,
  });

  const updateQuery = (patch: Record<string, string | null>) => {
    setPage(1);
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (value && value !== 'all') next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
  };

  const returnHref = params.size ? `/offers?${params}` : '/offers';
  const today = cairoToday();

  return (
    <div className="rf2-jobs rf2-offers">
      <WorkspaceHeaderV2
        variant="hero"
        eyebrow="Saudi German Health · Offers"
        title="Offers"
        icon={<FileSignature />}
        description="Track approvals, offers to send, and candidate responses."
        actions={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setRefresh((n) => n + 1)}>Refresh</ButtonV2>}
      />

      {state.kind === 'ready' ? (
        <section className="rf2-offers__queue" aria-label="Offer queue">
          {QUEUE.map(({ status, label, tone, icon: Icon }) => (
            <button className="rf2-offers__queue-card" type="button" key={status} aria-pressed={filter === status}
              onClick={() => updateQuery({ status: filter === status ? null : status })}>
              <span className="rf2-offers__icon" data-tone={tone}><Icon aria-hidden="true" /></span>
              <span>{label}</span>
              <strong>{scoped.filter((offer) => offer.status === status).length}</strong>
            </button>
          ))}
        </section>
      ) : null}

      <section className="rf2-panel rf2-offers__list" aria-label="Offer list">
        <div className="rf2-offers__filters">
          <InputV2 label="Search offers" placeholder="Candidate, position or offer code" leadingIcon={<Search />} value={search} onChange={(event) => updateQuery({ q: event.target.value || null })} />
          <SelectV2 label="Job" value={vacancyId} onChange={(event) => updateQuery({ vacancyId: event.target.value || null })}>
            <option value="">All jobs</option>
            {vacancyId && !jobOptions.some(([id]) => id === vacancyId) ? <option value={vacancyId}>Selected job</option> : null}
            {jobOptions.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
          </SelectV2>
          <SelectV2 label="Offer status" value={filter} onChange={(event) => updateQuery({ status: event.target.value })}>
            <option value="all">All offers</option>
            {Object.entries(STATUS).map(([value, status]) => <option value={value} key={value}>{status.label}</option>)}
          </SelectV2>
          {state.kind === 'ready' ? (
            <div className="rf2-offers__results">
              <span role="status">{shown.length} of {scoped.length} {scoped.length === 1 ? 'offer' : 'offers'}</span>
              {search || vacancyId || filter !== 'all' ? (
                <ButtonV2 kind="tertiary" size="sm" onClick={() => updateQuery({ q: null, vacancyId: null, status: null })}>Clear filters</ButtonV2>
              ) : null}
            </div>
          ) : null}
        </div>
        {state.kind === 'loading' ? <SkeletonV2 lines={5} label="Loading offers…" /> : null}
        {state.kind === 'error' ? (
          <div role="alert"><EmptyStateV2 title="Could not load offers" body={state.message} action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setRefresh((n) => n + 1)}>Try again</ButtonV2>} /></div>
        ) : null}
        {state.kind === 'ready' && shown.length === 0 ? (
          <EmptyStateV2 title="No offers found" body={available.length ? 'Change the job, status, or search to see other offers.' : 'Open an eligible application file to prepare its first offer.'}
            action={available.length ? undefined : <Link to="/my-work" className="rf2-btn rf2-btn--secondary rf2-btn--md">Open My Work</Link>} />
        ) : null}
        {state.kind === 'ready' && shown.length > 0 ? (
          <>
            <div className="rf2-jscroll" role="region" aria-label="Scrollable offers" tabIndex={0}>
              <table className="rf2-jtable rf2-offers__table" aria-label="Offers">
                <thead><tr><th scope="col">Candidate / job</th><th scope="col">Status and next step</th><th scope="col">Updated</th></tr></thead>
                <tbody>
                  {pager.pageRows.map((offer) => {
                    const version = offer.currentVersion ?? offer.versions?.find((item) => item.id === offer.currentVersionId);
                    const expiry = offer.status === 'Sent' ? version?.offerExpiry : null;
                    const expiryPassed = expiry && expiry.slice(0, 10) < today;
                    const status = STATUS[offer.status];
                    const readiness = extractReadinessSummary(offer);
                    const blocker = readinessFirstBlocker(readiness);
                    const overdue = readinessOverdue(readiness);
                    const next = readinessNextActionLabel(readiness)
                      ?? (offer.status === 'Draft' && version?.status === 'Changes Requested'
                        ? 'Revise and resubmit' : status?.next ?? 'Open the application file');
                    const candidate = offer.candidateName || 'Candidate unavailable';
                    return (
                      <tr key={offer.id}>
                        <th scope="row">
                          <span className="rf2-jtable__name">{candidate}</span>
                          <span className="rf2-jtable__sub">{offer.positionTitle || 'Position unavailable'}</span>
                          <Link className="rf2-link rf2-offers__open" to={withReturnTo(`/offers/${encodeURIComponent(offer.id)}`, returnHref)}
                            aria-label={`${offer.offerCode}, open offer for ${candidate}`}>
                            {offer.offerCode} <ArrowUpRight aria-hidden="true" />
                          </Link>
                        </th>
                        <td>
                          <StatusChip tone={status?.tone ?? 'neutral'} label={status?.label ?? offer.status} />
                          {blocker || overdue ? (
                            <StatusChip
                              tone={overdue ? 'danger' : 'warning'}
                              label={blocker ? `${overdue ? 'Overdue · ' : ''}${blocker}` : 'Overdue'}
                            />
                          ) : null}
                          <span className="rf2-jtable__sub">{next}</span>
                          {expiry ? <span className="rf2-offers__deadline" data-overdue={expiryPassed || undefined}>
                            {expiryPassed ? 'Response deadline passed' : 'Response due'} · {displayDate(expiry)}
                          </span> : null}
                        </td>
                        <td>{displayDate(offer.updatedAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <PaginationBarV2
              ariaLabel="Offers pagination"
              itemLabel="offers"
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
