import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Building2, Globe, Info } from 'lucide-react';
import type { PublicJob } from '@recruitflow/contracts';
import { getApi } from '../api/client';
import { EmptyStateV2, SkeletonV2 } from '../components/v2';
import { useDocumentMeta } from '../hooks/useDocumentMeta';
import { PublicSiteLayout } from './PublicSiteLayout';

export function PublicJobDetailPage() {
  const { organizationCode = '', vacancyCode = '' } = useParams<{ organizationCode: string; vacancyCode: string }>();
  const [job, setJob] = useState<PublicJob | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');

  useDocumentMeta(
    job ? `${job.positionTitle} • ${job.organizationName} Careers` : 'Role Details • Careers',
    job?.jobSummary || job?.description || 'View role responsibilities, qualifications, and apply online.',
  );

  const loadJob = useCallback(async () => {
    setStatus('loading');
    try {
      setJob(
        await getApi<PublicJob>(
          `/public/organizations/${encodeURIComponent(organizationCode)}/jobs/${encodeURIComponent(vacancyCode)}`,
        ),
      );
      setStatus('ready');
    } catch (reason) {
      setStatus('error');
      setError(reason instanceof Error ? reason.message : 'This role could not be loaded.');
    }
  }, [organizationCode, vacancyCode]);

  useEffect(() => {
    void loadJob();
  }, [loadJob]);

  return (
    <PublicSiteLayout organizationCode={organizationCode} organizationName={job?.organizationName}>
      <main className="rf2-pub__main rf2-pub__main--narrow">
        {status === 'loading' ? <SkeletonV2 lines={8} label="Loading role…" /> : null}
        {status === 'error' ? (
          <EmptyStateV2
            title="Role unavailable"
            body={error}
            action={
              <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={`/careers/${encodeURIComponent(organizationCode)}/jobs`}>
                Browse open roles
              </Link>
            }
          />
        ) : null}
        {status === 'ready' && job ? (
          <>
            <Link to={`/careers/${encodeURIComponent(organizationCode)}/jobs`} className="rf2-pub__back">
              <ArrowLeft size={15} aria-hidden="true" />
              <span>All open roles</span>
            </Link>

            <section className="rf2-pub__card rf2-pub__card--hero">
              <div className="rf2-pub__row-between">
                <div style={{ minWidth: 0 }}>
                  <p className="rf2-pub__eyebrow">{job.vacancyCode}</p>
                  <h1 className="rf2-pub__title" style={{ marginTop: 6 }}>{job.positionTitle}</h1>
                  <div className="rf2-pub__meta" style={{ marginTop: 12 }}>
                    <span className="rf2-pub__meta-item"><Building2 size={14} aria-hidden="true" />{job.branchName}</span>
                    {job.location ? <span className="rf2-pub__meta-item"><Globe size={14} aria-hidden="true" />{job.location}</span> : null}
                    {job.employmentType ? <span>{job.employmentType}</span> : null}
                  </div>
                </div>
                <Link
                  className="rf2-btn rf2-btn--primary rf2-btn--md"
                  to={`/careers/${encodeURIComponent(organizationCode)}/jobs/${encodeURIComponent(vacancyCode)}/apply`}
                >
                  <span>Apply for this role</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </Link>
              </div>
            </section>

            <div className="rf2-pub__detail-grid">
              <article className="rf2-pub__card">
                <h2 className="rf2-pub__section-title">About the role</h2>
                <p className="rf2-pub__prose">
                  {job.description || 'The hiring team has not added a role description yet. Submit your profile and we will review your experience against this opening.'}
                </p>

                {job.responsibilities ? (
                  <div className="rf2-pub__divider-section">
                    <h3 className="rf2-pub__subhead">Key responsibilities</h3>
                    <p className="rf2-pub__prose">{job.responsibilities}</p>
                  </div>
                ) : null}

                {job.qualifications ? (
                  <div className="rf2-pub__divider-section">
                    <h3 className="rf2-pub__subhead">Required qualifications</h3>
                    <p className="rf2-pub__prose">{job.qualifications}</p>
                  </div>
                ) : null}

                {job.benefits ? (
                  <div className="rf2-pub__divider-section">
                    <h3 className="rf2-pub__subhead">Benefits &amp; highlights</h3>
                    <p className="rf2-pub__prose">{job.benefits}</p>
                  </div>
                ) : null}

                {job.requiredSkills.length > 0 ? (
                  <div className="rf2-pub__divider-section">
                    <h3 className="rf2-pub__subhead">Skills we are looking for</h3>
                    <div className="rf2-pub__skills">
                      {job.requiredSkills.map((skill) => (
                        <span key={skill} className="rf2-pub__skill">{skill}</span>
                      ))}
                    </div>
                  </div>
                ) : null}
              </article>

              <aside style={{ display: 'flex', flexDirection: 'column', gap: 'var(--rf2-space-2)' }}>
                <section className="rf2-pub__card">
                  <h2 className="rf2-pub__subhead">Role snapshot</h2>
                  <dl className="rf2-pub__dl">
                    <div>
                      <dt>Organization</dt>
                      <dd>{job.organizationName}</dd>
                    </div>
                    {job.minExperienceYears !== null ? (
                      <div>
                        <dt>Experience</dt>
                        <dd>{job.minExperienceYears}+ years</dd>
                      </div>
                    ) : null}
                    {job.targetStartDate ? (
                      <div>
                        <dt>Target start</dt>
                        <dd>{new Date(`${job.targetStartDate}T00:00:00`).toLocaleDateString()}</dd>
                      </div>
                    ) : null}
                  </dl>
                </section>
                <p className="rf2-inline-note" data-tone="info" role="note">
                  <Info aria-hidden="true" /> A fair, direct application: your profile goes straight to the hiring organization. You can apply once per opening.
                </p>
              </aside>
            </div>
          </>
        ) : null}
      </main>
    </PublicSiteLayout>
  );
}
