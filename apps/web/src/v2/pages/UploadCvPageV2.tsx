import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, BriefcaseBusiness, Building2, Layers, RotateCw, Sparkles } from 'lucide-react';
import { ButtonV2, EmptyStateV2, ForbiddenStateV2, SkeletonV2, StatusChip } from '../../components/v2';
import { ACCEPTING_JOB_STATUSES, isRedactedJob, jobTitle, loadJobBoard, type JobDetail } from '../api/jobs';
import { CvIntakeEngineCore } from '../drawers/CvIntakeEngineDrawer';
import { CvUploadCore } from '../drawers/ImportCvsDrawer';
import { STATUS_LABEL, STATUS_TONE } from './OpenJobsV2';
import './jobs.css';

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; job: JobDetail | null }
  | { kind: 'forbidden'; message?: string }
  | { kind: 'missing' }
  | { kind: 'error'; message: string };

type IntakeMode = 'guided' | 'batch';

/**
 * Full-page CV Intake & Profile Extraction workspace:
 * - /candidates/upload-cv -> defaults to Guided 4-stage Intake Studio (with 1-click Batch Queue switch)
 * - /vacancies/:id/upload-cv -> defaults to Batch Queue for multi-CV job intake (with 1-click Guided Studio switch)
 */
export function UploadCvPageV2() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const hasVacancyParam = Boolean(id);
  const [state, setState] = useState<State>(hasVacancyParam ? { kind: 'loading' } : { kind: 'ready', job: null });
  const [attempt, setAttempt] = useState(0);

  const requestedMode = searchParams.get('mode');
  const defaultMode: IntakeMode = hasVacancyParam ? 'batch' : 'guided';
  const intakeMode: IntakeMode = requestedMode === 'guided' || requestedMode === 'batch' ? requestedMode : defaultMode;

  const setIntakeMode = (next: IntakeMode) => {
    const nextParams = new URLSearchParams(searchParams);
    if (next === defaultMode) nextParams.delete('mode');
    else nextParams.set('mode', next);
    setSearchParams(nextParams, { replace: true });
  };

  useEffect(() => {
    if (!id) {
      setState({ kind: 'ready', job: null });
      return;
    }
    let live = true;
    setState({ kind: 'loading' });
    loadJobBoard(id)
      .then((board) => {
        if (!live) return;
        if (isRedactedJob(board.job)) {
          setState({ kind: 'forbidden', message: 'Only the job owner and their manager can upload CVs to this job.' });
          return;
        }
        setState({ kind: 'ready', job: board.job });
      })
      .catch((e: { statusCode?: number; message?: string }) => {
        if (!live) return;
        if (e?.statusCode === 403) setState({ kind: 'forbidden', message: e.message });
        else if (e?.statusCode === 404) setState({ kind: 'missing' });
        else setState({ kind: 'error', message: e?.message || 'Could not load this job.' });
      });
    return () => {
      live = false;
    };
  }, [id, attempt]);

  const backHref = id ? `/vacancies/${encodeURIComponent(id)}` : '/candidates';

  if (state.kind === 'loading') {
    return <div className="rf2-jobs"><SkeletonV2 lines={6} label="Loading CV intake workspace…" /></div>;
  }
  if (state.kind === 'forbidden') {
    return (
      <div className="rf2-jobs">
        <ForbiddenStateV2
          body={state.message || 'You do not have permission to upload CVs to this job.'}
          action={<Link className="rf2-link" to="/vacancies">Back to Open jobs</Link>}
        />
      </div>
    );
  }
  if (state.kind === 'missing') {
    return (
      <div className="rf2-jobs">
        <EmptyStateV2
          title="Job not found"
          body="This vacancy could not be found in your scope."
          action={<Link className="rf2-link" to="/vacancies">Back to Open jobs</Link>}
        />
      </div>
    );
  }
  if (state.kind === 'error') {
    return (
      <div className="rf2-jobs" role="alert">
        <EmptyStateV2
          title="Could not load job"
          body={state.message}
          action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Try again</ButtonV2>}
        />
      </div>
    );
  }

  const { job } = state;
  const title = job ? jobTitle(job) : 'Candidates';
  const accepting = job ? ACCEPTING_JOB_STATUSES.includes(job.status) : true;

  return (
    <div className="rf2-jobs">
      <nav aria-label="Breadcrumb" className="rf2-crumbs">
        {job ? (
          <>
            <Link to="/vacancies">Open jobs</Link>
            {' › '}
            <Link to={backHref}>{title}</Link>
            {' › '}
            <span aria-current="page">Upload CVs</span>
          </>
        ) : (
          <>
            <Link to="/candidates">Candidates</Link>
            {' › '}
            <span aria-current="page">CV Intake &amp; Profile Extraction</span>
          </>
        )}
      </nav>

      <section className="rf2-panel rf2-jobhead" aria-label="CV intake header">
        <div className="rf2-jobhead__top">
          <div className="rf2-jobhead__id">
            <span className="rf2-jobhead__mark" aria-hidden="true"><BriefcaseBusiness /></span>
            <div className="rf2-jobhead__copy">
              <h1 className="rf2-jobhead__title">
                {job ? `Upload CVs — ${title}` : 'CV Intake & Profile Extraction'}{' '}
                {job ? <StatusChip tone={STATUS_TONE[job.status]} label={STATUS_LABEL[job.status]} /> : null}
              </h1>
              {job ? (
                <p className="rf2-jobhead__meta">
                  {job.vacancyCode ? <span>{job.vacancyCode}</span> : null}
                  {job.department ? <span>{job.department}</span> : null}
                  {job.branch?.name ? <span><Building2 aria-hidden="true" />{job.branch.name}</span> : null}
                </p>
              ) : (
                <p className="rf2-jobhead__meta">
                  <span>Automated entity parsing, duplicate identity resolution, AI open-job matching, and candidate ingestion.</span>
                </p>
              )}
            </div>
          </div>
          <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={backHref}>
            <ArrowLeft aria-hidden="true" /> Back to {title}
          </Link>
        </div>
      </section>

      {!accepting && job ? (
        <EmptyStateV2
          title="Job is not accepting new CVs"
          body={`This job is ${STATUS_LABEL[job.status].toLowerCase()}. Reopen it to add candidates.`}
          action={<Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={backHref}>Back to {title}</Link>}
        />
      ) : (
        <section className="rf2-panel" aria-label="CV upload workspace">
          <div className="rf2-intake__mode-bar">
            <div className="rf2-seg" role="tablist" aria-label="CV intake mode">
              <button
                type="button"
                role="tab"
                aria-selected={intakeMode === 'guided'}
                className="rf2-seg__opt"
                onClick={() => setIntakeMode('guided')}
              >
                <Sparkles size={14} aria-hidden="true" /> Guided Intake Studio
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={intakeMode === 'batch'}
                className="rf2-seg__opt"
                onClick={() => setIntakeMode('batch')}
              >
                <Layers size={14} aria-hidden="true" /> Batch Upload Queue
              </button>
            </div>
          </div>

          {intakeMode === 'guided' ? (
            <CvIntakeEngineCore
              active
              mode="page"
              initialVacancyId={job?.id ?? searchParams.get('job')}
              initialCandidateId={searchParams.get('candidateId')}
              onClose={() => navigate(backHref)}
            />
          ) : (
            <CvUploadCore
              job={job}
              mode="page"
              onClose={() => navigate(backHref)}
              onDone={() => navigate(backHref)}
            />
          )}
        </section>
      )}
    </div>
  );
}
