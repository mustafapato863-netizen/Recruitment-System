import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowRight, Briefcase, Building2, Globe, RotateCw, Search } from 'lucide-react';
import type { PublicJob, PublicJobsResponse } from '@recruitflow/contracts';
import { getApi } from '../api/client';
import { ButtonV2, EmptyStateV2, InputV2, PaginationBarV2, SkeletonV2 } from '../components/v2';
import { useDocumentMeta } from '../hooks/useDocumentMeta';
import { usePaginatedView } from '../v2/api/usePaginatedView';
import { PublicSiteLayout } from './PublicSiteLayout';

export function PublicJobsPage() {
  const { organizationCode = '' } = useParams<{ organizationCode: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState(searchParams.get('search') ?? '');
  const [result, setResult] = useState<PublicJobsResponse | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);

  useDocumentMeta(
    result?.organization.name ? `Open Roles • ${result.organization.name} Careers` : 'Open Roles • Careers',
    result?.organization.name
      ? `Explore open career opportunities at ${result.organization.name} and apply online.`
      : 'Explore open career opportunities and apply online.',
  );

  const loadJobs = useCallback(async () => {
    if (!organizationCode) return;
    setStatus('loading');
    setError('');
    try {
      const params = new URLSearchParams();
      const term = search.trim();
      if (term) params.set('search', term);
      const query = params.toString();
      setResult(
        await getApi<PublicJobsResponse>(
          `/public/organizations/${encodeURIComponent(organizationCode)}/jobs${query ? `?${query}` : ''}`,
        ),
      );
      setStatus('ready');
    } catch (reason) {
      setStatus('error');
      setError(reason instanceof Error ? reason.message : 'The jobs page could not be loaded.');
    }
  }, [organizationCode, search]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  const pager = usePaginatedView({
    items: result?.data ?? [],
    page,
    cacheKeyPrefix: `public:jobs:${organizationCode}:${search.trim().toLowerCase()}`,
  });

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPage(1);
    const next = new URLSearchParams(searchParams);
    if (search.trim()) next.set('search', search.trim());
    else next.delete('search');
    setSearchParams(next);
  };

  return (
    <PublicSiteLayout organizationCode={organizationCode} organizationName={result?.organization.name}>
      <main className="rf2-pub__main">
        <section className="rf2-pub__hero">
          <p className="rf2-pub__eyebrow">Join the team</p>
          <h1 className="rf2-pub__title">Find work that matters.</h1>
          <p className="rf2-pub__lead">
            Explore current opportunities at {result?.organization.name || 'our organization'} and apply directly to the role that fits your experience.
          </p>
        </section>

        <form onSubmit={submitSearch} className="rf2-pub__search" role="search">
          <div className="rf2-pub__search-input">
            <InputV2
              label="Search open roles"
              fieldClassName="rf2-sr-label"
              leadingIcon={<Search />}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
              placeholder="Search by role, skill, or location"
            />
          </div>
          <ButtonV2 type="submit">Search roles</ButtonV2>
        </form>

        {status === 'loading' ? <SkeletonV2 lines={6} label="Loading open roles…" /> : null}
        {status === 'error' ? (
          <div role="alert">
            <EmptyStateV2
              title="Jobs could not be loaded"
              body={error}
              action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => void loadJobs()}>Retry</ButtonV2>}
            />
          </div>
        ) : null}
        {status === 'ready' && result ? (
          result.data.length === 0 ? (
            <EmptyStateV2
              title="No open roles found"
              body={search ? 'Try a different search term or clear the filter.' : 'There are no published opportunities at the moment.'}
            />
          ) : (
            <section aria-labelledby="open-roles-heading" className="rf2-pub__card">
              <div className="rf2-pub__row-between">
                <h2 id="open-roles-heading" className="rf2-pub__section-title">Open roles</h2>
                <span className="rf2-pub__subhead">
                  {result.total} {result.total === 1 ? 'opportunity' : 'opportunities'}
                </span>
              </div>
              <div className="rf2-pub__jobs-grid">
                {pager.pageRows.map((job) => <PublicJobCard key={job.vacancyCode} job={job} />)}
              </div>
              <PaginationBarV2
                ariaLabel="Open roles pagination"
                itemLabel="roles"
                page={pager.safePage}
                pageCount={pager.pageCount}
                start={pager.start}
                end={pager.end}
                total={pager.total}
                onPageChange={setPage}
              />
            </section>
          )
        ) : null}
      </main>
    </PublicSiteLayout>
  );
}

function PublicJobCard({ job }: { job: PublicJob }) {
  return (
    <article className="rf2-pub__job-card">
      <div className="rf2-pub__row-between">
        <div style={{ minWidth: 0 }}>
          <p className="rf2-pub__eyebrow">{job.vacancyCode}</p>
          <h3 className="rf2-pub__section-title" style={{ marginTop: 4 }}>{job.positionTitle}</h3>
        </div>
        <span className="rf2-pub__icon-tile" aria-hidden="true">
          <Briefcase size={18} />
        </span>
      </div>
      <div className="rf2-pub__meta">
        <span className="rf2-pub__meta-item"><Building2 size={14} aria-hidden="true" />{job.branchName}</span>
        {job.location ? <span className="rf2-pub__meta-item"><Globe size={14} aria-hidden="true" />{job.location}</span> : null}
        {job.employmentType ? <span>{job.employmentType}</span> : null}
      </div>
      {job.jobSummary || job.description ? (
        <p className="rf2-pub__summary">{job.jobSummary || job.description}</p>
      ) : null}
      <div className="rf2-pub__card-foot">
        <span>Published {new Date(job.publishedAt).toLocaleDateString()}</span>
        <Link className="rf2-btn rf2-btn--secondary rf2-btn--sm" to={job.detailPath}>
          <span>View role</span>
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>
    </article>
  );
}
