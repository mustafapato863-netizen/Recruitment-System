import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, FileUp, Layers, RotateCw, Sparkles } from 'lucide-react';
import { ButtonV2, EmptyStateV2, ForbiddenStateV2, SkeletonV2, StatusChip, TabsV2, WorkspaceHeaderV2 } from '../../components/v2';
import { ACCEPTING_JOB_STATUSES, isRedactedJob, jobTitle, loadJobBoard, type JobDetail } from '../api/jobs';
import { CvIntakeEngineCore } from '../drawers/CvIntakeEngineDrawer';
import { CvUploadCore } from '../drawers/ImportCvsDrawer';
import { STATUS_LABEL, STATUS_TONE } from './OpenJobsV2';
import '../styles/v2-layout.css';

type State =
  | { kind: 'loading' }
  | { kind: 'ready'; job: JobDetail | null }
  | { kind: 'forbidden'; message?: string }
  | { kind: 'missing' }
  | { kind: 'error'; message: string };

type IntakeMode = 'guided' | 'batch';

/** Guided intake for a job, with a separate bank-only batch option in Candidates. */
export function UploadCvPageV2() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [state, setState] = useState<State>(id ? { kind: 'loading' } : { kind: 'ready', job: null });
  const [attempt, setAttempt] = useState(0);
  const intakeMode: IntakeMode = !id && searchParams.get('mode') === 'batch' ? 'batch' : 'guided';

  const setIntakeMode = (next: IntakeMode) => {
    const nextParams = new URLSearchParams(searchParams);
    if (next === 'guided') nextParams.delete('mode');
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

  const backHref = id ? `/vacancies/${encodeURIComponent(id)}` : intakeMode === 'batch' ? '/candidates?tab=bank' : '/candidates';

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
  const title = job ? jobTitle(job) : intakeMode === 'batch' ? 'Candidate Bank' : 'Candidates';
  const accepting = job ? ACCEPTING_JOB_STATUSES.includes(job.status) : true;

  return (
    <div className="rf2-jobs rf2-intake-workspace">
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

      <WorkspaceHeaderV2
        variant="hero"
        eyebrow="Saudi German Health · CV intake"
        title={job ? `Upload CVs — ${title}` : 'CV Intake & Profile Extraction'}
        icon={<FileUp />}
        description={job
          ? [job.vacancyCode, job.department, job.branch?.name].filter(Boolean).join(' · ')
          : intakeMode === 'batch' ? 'Review and save multiple CVs to the Candidate Bank.' : 'Upload a CV and review the extracted profile before saving.'}
        actions={
          <>
            {job ? <StatusChip tone={STATUS_TONE[job.status]} label={STATUS_LABEL[job.status]} /> : null}
            <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={backHref}>
              <ArrowLeft aria-hidden="true" /> Back to {title}
            </Link>
          </>
        }
      >
        {!id ? (
          <TabsV2
            workspace
            ariaLabel="CV intake mode"
            activeKey={`intake-${intakeMode}`}
            items={[
              { key: 'intake-guided', label: 'Guided Intake Studio', icon: <Sparkles />, controls: intakeMode === 'guided' ? 'intake-panel' : undefined },
              { key: 'intake-batch', label: 'Batch Upload to Bank', icon: <Layers />, controls: intakeMode === 'batch' ? 'intake-panel' : undefined },
            ]}
            onChange={(key) => setIntakeMode(key === 'intake-batch' ? 'batch' : 'guided')}
          />
        ) : null}
      </WorkspaceHeaderV2>

      {!accepting && job ? (
        <EmptyStateV2
          title="Job is not accepting new CVs"
          body={`This job is ${STATUS_LABEL[job.status].toLowerCase()}. CV upload is available when the job is open.`}
          action={<Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={backHref}>Back to {title}</Link>}
        />
      ) : (
        <section className="rf2-panel rf2-intake-workspace__panel" id="intake-panel" role={id ? undefined : "tabpanel"} aria-labelledby={id ? undefined : `rf2-tab-intake-${intakeMode}`}>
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
              onClose={() => navigate(backHref)}
            />
          )}
        </section>
      )}
    </div>
  );
}
