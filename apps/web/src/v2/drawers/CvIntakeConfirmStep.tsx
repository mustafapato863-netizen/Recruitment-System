import { Link } from 'react-router-dom';
import { ArrowUpRight, Check, CheckCircle2, CircleCheck, Copy, Play, TriangleAlert } from 'lucide-react';
import { ButtonV2 } from '../../components/v2';
import { FIELD_LABEL, type ExtractedCv, type ValidatedCvIntakeResult } from '../api/cvImport';
import { withReturnTo } from '../returnTarget';
import { resolveWorkflowLabel, type ScoredOpenJob } from './cvIntakeHelpers';

export interface CvIntakeConfirmStepProps {
  isPage: boolean;
  pageReturn: string | null;
  profile: ExtractedCv;
  savedResult: ValidatedCvIntakeResult;
  selectedJob: ScoredOpenJob | null;
  source: string;
  copiedCode: boolean;
  onCopyCode: (code: string) => void;
  onClose: () => void;
}

export function CvIntakeConfirmStep({
  isPage,
  pageReturn,
  profile,
  savedResult,
  selectedJob,
  source,
  copiedCode,
  onCopyCode,
  onClose,
}: CvIntakeConfirmStepProps) {
  return (
    <div className="rf2-intake__done" role="status">
      <span className="rf2-intake__done-icon" aria-hidden="true">
        <CheckCircle2 />
      </span>
      <h3 className="rf2-intake__done-title">
        {savedResult.linked ? 'Candidate linked & CV stored' : 'Candidate created & CV stored'}
      </h3>
      <p className="rf2-intake__done-sub">
        <strong>{profile.firstName} {profile.lastName}</strong>
        {savedResult.candidateCode ? ` (${savedResult.candidateCode})` : ''} has been saved with validated skills
        {selectedJob ? ` and ${savedResult.alreadyOnJob ? 'was already on' : 'applied to'} ${selectedJob.title}.` : ' in the CV Bank.'}
      </p>

      {savedResult.candidateCode ? (
        <div className="rf2-intake__code-copy">
          <span className="rf2-intake__code-pill">{savedResult.candidateCode}</span>
          <ButtonV2
            kind="secondary"
            size="sm"
            icon={copiedCode ? <Check /> : <Copy />}
            onClick={() => onCopyCode(savedResult.candidateCode!)}
          >
            {copiedCode ? 'Copied' : 'Copy code'}
          </ButtonV2>
        </div>
      ) : null}

      <dl className="rf2-intake__done-summary">
        <div>
          <dt>Identity status</dt>
          <dd>{savedResult.linked ? 'Linked to existing profile' : 'New candidate created'}</dd>
        </div>
        <div>
          <dt>CV file</dt>
          <dd>{savedResult.documentId ? savedResult.fileName : 'Manual entry (no file)'}</dd>
        </div>
        <div>
          <dt>Assigned open job</dt>
          <dd>{selectedJob ? `${selectedJob.title} (${Math.round(selectedJob.fit.score)}% Fit)` : 'CV Bank only'}</dd>
        </div>
        <div>
          <dt>Workflow status</dt>
          <dd>{resolveWorkflowLabel(savedResult.workflowAction)}</dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd>{source}</dd>
        </div>
        <div>
          <dt>Skills saved</dt>
          <dd>{profile.skills?.length ? `${profile.skills.length} skills` : 'None added'}</dd>
        </div>
      </dl>

      {profile.skills && profile.skills.length > 0 ? (
        <div className="rf2-intake__tags" aria-label="Saved competencies">
          {profile.skills.slice(0, 8).map((skill) => (
            <span key={skill} className="rf2-jimp__skill-pill">{skill}</span>
          ))}
        </div>
      ) : null}

      {savedResult.linkResult?.filled.length ? (
        <div className="rf2-intake__alert" data-tone="info">
          <CircleCheck aria-hidden="true" />
          <span>
            Enriched empty fields on existing profile: {savedResult.linkResult.filled.map((f) => FIELD_LABEL[f] ?? f).join(', ')}.
          </span>
        </div>
      ) : null}

      {savedResult.linkResult?.conflicts.length ? (
        <div className="rf2-intake__alert" data-tone="warning">
          <TriangleAlert aria-hidden="true" />
          <span>
            Existing bank values preserved for: {savedResult.linkResult.conflicts.map((c) => FIELD_LABEL[c.field] ?? c.field).join(', ')}.
          </span>
        </div>
      ) : null}

      <div className="rf2-intake__done-links">
        <Link
          className="rf2-btn rf2-btn--secondary rf2-btn--sm"
          to={`/candidates/${encodeURIComponent(savedResult.candidateId)}`}
          onClick={isPage ? undefined : onClose}
        >
          <span>Open Candidate Profile</span>
          <ArrowUpRight size={14} aria-hidden="true" />
        </Link>
        {savedResult.applicationId && savedResult.workflowAction === 'proceed_to_screening' ? (
          <Link
            className="rf2-btn rf2-btn--primary rf2-btn--sm"
            to={withReturnTo(`/applications/${encodeURIComponent(savedResult.applicationId)}/screening`, pageReturn)}
            onClick={isPage ? undefined : onClose}
          >
            <Play size={14} aria-hidden="true" />
            <span>Open screening form</span>
          </Link>
        ) : null}
        {savedResult.applicationId ? (
          <Link
            className={savedResult.workflowAction === 'proceed_to_screening' ? 'rf2-btn rf2-btn--secondary rf2-btn--sm' : 'rf2-btn rf2-btn--primary rf2-btn--sm'}
            to={`/applications/${encodeURIComponent(savedResult.applicationId)}`}
            onClick={isPage ? undefined : onClose}
          >
            <span>Open Application File</span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </Link>
        ) : null}
      </div>
    </div>
  );
}
