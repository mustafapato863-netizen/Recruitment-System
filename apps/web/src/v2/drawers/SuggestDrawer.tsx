import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Scale, UserPlus } from 'lucide-react';
import { ButtonV2, DrawerV2, EmptyStateV2, SkeletonV2, StatusChip } from '../../components/v2';
import { findExistingFile, isApplicationExists } from '../api/applicationExists';
import type { RoleFitCriterion } from '../api/cvImport';
import { addToJob, canAdd, fetchSuggestions, matchErrorFromError, sourceLabel, type Suggestion, type SuggestionsResponse } from '../api/matching';
import { jobTitle, type JobDetail } from '../api/jobs';
import { buildCandidatesHref, usePageReturn, withReturnTo } from '../returnTarget';
import { formatDay } from '../pages/OpenJobsV2';

type LoadState = { kind: 'loading' } | { kind: 'ready'; data: SuggestionsResponse } | { kind: 'error'; message: string; forbidden: boolean };
type AddState = { kind: 'busy' } | { kind: 'done' } | { kind: 'existing'; fileId: string | null } | { kind: 'error'; message: string };

const CRITERION_STATUS = {
  evidence_found: { label: 'Evidence found', tone: 'success' },
  confirmation_needed: { label: 'Confirmation needed', tone: 'warning' },
  missing: { label: 'Missing', tone: 'neutral' },
} as const;

function matchCriteria(suggestion: Suggestion, data: SuggestionsResponse): RoleFitCriterion[] {
  if (suggestion.roleFit) return suggestion.roleFit.criteria;

  // Older payloads only include skill evidence. Keep unmapped JD skills in the denominator.
  return [...data.requiredSkills.map((skill) => skill.name), ...data.unmappedRequiredSkills].map((label) => {
    const match = suggestion.matchedSkills.find(({ skill }) => skill.name === label);
    return {
      key: label,
      label,
      kind: 'required_skill',
      status: match?.hasEvidence ? 'evidence_found' : match ? 'confirmation_needed' : 'missing',
      detail: '',
      evidence: match?.evidence ?? [],
    };
  });
}

function shortlist(data: SuggestionsResponse) {
  return data.suggestions
    .filter((suggestion) => !suggestion.alreadyOnJob && !suggestion.applicationId)
    .flatMap((suggestion) => {
      const criteria = matchCriteria(suggestion, data);
      const required = criteria.filter((criterion) => criterion.kind !== 'preferred_skill');
      const counted = required.length ? required : criteria;
      const covered = counted.filter((criterion) => criterion.status === 'evidence_found').length;
      // Use the role-fit evaluator's Good fit boundary before rounding for display.
      if (counted.length === 0 || covered * 2 < counted.length) return [];
      const skills = criteria.filter((criterion) =>
        criterion.status === 'evidence_found' && (criterion.kind === 'required_skill' || criterion.kind === 'preferred_skill'),
      ).slice(0, 3);
      return [{ suggestion, criteria, skills, covered, total: counted.length, ratio: covered / counted.length }];
    })
    .sort((a, b) => b.ratio - a.ratio);
}

function MatchBreakdown({ criteria }: { criteria: RoleFitCriterion[] }) {
  return (
    <details className="rf2-sugg__details">
      <summary>Requirement breakdown</summary>
      <ul className="rf2-sugg__criteria">
        {criteria.map((criterion) => (
          <li key={criterion.key}>
            <div className="rf2-sugg__heading">
              <strong>{criterion.label}{criterion.kind === 'preferred_skill' ? ' (preferred)' : ''}</strong>
              <StatusChip {...CRITERION_STATUS[criterion.status]} />
            </div>
            {criterion.evidence.length ? (
              <ul className="rf2-evid">
                {criterion.evidence.map((evidence) => (
                  <li key={evidence.id}>
                    <span>{evidence.snippet ? `“${evidence.snippet}” · ` : ''}{sourceLabel(evidence.sourceType)} · {formatDay(evidence.addedAt)}</span>
                  </li>
                ))}
              </ul>
            ) : criterion.detail ? <p className="rf2-jtable__sub">{criterion.detail}</p> : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function SuggestDrawer({ job, accepting, fullPage, onClose, onOpenFullPage, onAdded }: {
  job: JobDetail;
  accepting: boolean;
  fullPage: boolean;
  onClose: () => void;
  onOpenFullPage: () => void;
  onAdded: () => void;
}) {
  const pageReturn = usePageReturn();
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [added, setAdded] = useState<Record<string, AddState>>({});
  const [picked, setPicked] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    fetchSuggestions(job.id).then((data) => {
      if (active) setState({ kind: 'ready', data });
    }).catch((error: { statusCode?: number; message?: string }) => {
      if (active) setState({
        kind: 'error',
        forbidden: error?.statusCode === 403,
        message: matchErrorFromError(error)?.message || error?.message || 'Could not load suggestions.',
      });
    });
    return () => { active = false; };
  }, [job.id, attempt]);

  const retry = () => {
    setState({ kind: 'loading' });
    setAttempt((previous) => previous + 1);
  };

  const add = async (suggestion: Suggestion) => {
    const id = suggestion.candidate.id;
    setAdded((previous) => ({ ...previous, [id]: { kind: 'busy' } }));
    try {
      await addToJob(job.id, id);
      setAdded((previous) => ({ ...previous, [id]: { kind: 'done' } }));
      onAdded();
    } catch (error) {
      if (isApplicationExists(error)) {
        const fileId = await findExistingFile(job.id, id);
        setAdded((previous) => ({ ...previous, [id]: { kind: 'existing', fileId } }));
      } else {
        const message = matchErrorFromError(error)?.message || (error as Error)?.message || 'Could not add.';
        setAdded((previous) => ({ ...previous, [id]: { kind: 'error', message } }));
      }
    }
  };

  const toggle = (id: string) => setPicked((previous) =>
    previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id],
  );
  const matches = state.kind === 'ready' ? shortlist(state.data).filter(({ suggestion }) => {
    const result = added[suggestion.candidate.id]?.kind;
    return fullPage || (result !== 'done' && result !== 'existing');
  }) : [];
  const compareHref = `/candidates/compare?job=${encodeURIComponent(job.id)}&ids=${picked.map(encodeURIComponent).join(',')}`;
  const CandidateHeading = fullPage ? 'h2' : 'h3';

  return (
    <DrawerV2
      open
      presentation={fullPage ? 'page' : 'drawer'}
      onClose={onClose}
      closeLabel={fullPage ? 'Back to suggestions' : 'Close'}
      kicker={jobTitle(job)}
      title={fullPage ? 'Candidate matching' : 'Candidate matches'}
      primaryAction={state.kind !== 'ready' ? undefined : fullPage
        ? picked.length >= 2
          ? <Link className="rf2-btn rf2-btn--primary rf2-btn--md" to={compareHref}><Scale aria-hidden="true" /> Compare {picked.length} on skills</Link>
          : undefined
        : <ButtonV2 icon={<ArrowRight />} onClick={onOpenFullPage}>View full matching</ButtonV2>}
    >
      {state.kind === 'loading' ? <SkeletonV2 lines={3} label="Finding people in the bank." /> : null}
      {state.kind === 'error' ? (
        <div role="alert">
          <EmptyStateV2 headingLevel={3}
            title={state.forbidden ? 'Suggestions are restricted for this job' : 'Could not load suggestions'}
            body={state.message}
            action={state.forbidden ? undefined : <ButtonV2 kind="secondary" onClick={retry}>Try again</ButtonV2>}
          />
        </div>
      ) : null}
      {state.kind === 'ready' ? (
        <div className="rf2-drawer-form rf2-sugg-content">
          {fullPage ? (
            <div className="rf2-sugg__intro">
              <p>JD fit is the share of mandatory requirements with evidence. When the JD has only preferred criteria, those criteria determine the percentage.</p>
              <Link className="rf2-link" to={buildCandidatesHref({ tab: 'bank', job: job.id })}>Open Candidate bank for this job</Link>
              {!accepting ? <p>This job is closed to new applications.</p> : null}
              {matches.length > 1 ? <p>Select 2 to 4 candidates to compare.</p> : null}
            </div>
          ) : null}
          {matches.length === 0 ? (
            <EmptyStateV2 headingLevel={3} title="No new candidate matches"
              body="Candidates appear here when there is evidence for at least half of the JD requirements." />
          ) : (
            <ul className="rf2-sugg" aria-label="Suggestions" role="list">
              {matches.map(({ suggestion, criteria, skills, covered, total, ratio }) => {
                const { id, name } = suggestion.candidate;
                const result = added[id];
                return (
                  <li key={id} className="rf2-sugg__card">
                    <div className="rf2-sugg__heading">
                      <CandidateHeading>{name}</CandidateHeading>
                      <span className="rf2-chip rf2-chip--info">{Math.round(ratio * 100)}% JD fit</span>
                    </div>
                    {skills.length ? (
                      <ul className="rf2-chips" aria-label="Matched skills" role="list">
                        {skills.map((skill) => <li key={skill.key} className="rf2-chip rf2-chip--neutral">{skill.label}</li>)}
                      </ul>
                    ) : null}
                    {fullPage ? (
                      <>
                        <p className="rf2-jtable__sub">{covered} of {total} JD criteria evidenced</p>
                        <MatchBreakdown criteria={criteria} />
                        <div className="rf2-sugg__actions">
                          {matches.length > 1 ? (
                            <label className="rf2-sugg__select">
                              <input type="checkbox" aria-label={`Select ${name} to compare`} checked={picked.includes(id)}
                                disabled={!picked.includes(id) && picked.length >= 4} onChange={() => toggle(id)} />
                              Compare
                            </label>
                          ) : null}
                          {result?.kind === 'existing' ? (result.fileId
                            ? <Link className="rf2-link" to={withReturnTo(`/applications/${encodeURIComponent(result.fileId)}`, pageReturn)}>Already on this job · open the file</Link>
                            : <StatusChip tone="info" label="Already on this job" />)
                            : result?.kind === 'done' ? <StatusChip tone="success" label="Added to Applied" />
                            : <ButtonV2 kind="secondary" icon={<UserPlus />} loading={result?.kind === 'busy'}
                              disabled={!accepting || !canAdd(suggestion)} onClick={() => void add(suggestion)}
                              aria-label={`Add ${name} to this job`}>Add to this job</ButtonV2>}
                        </div>
                        {result?.kind === 'error' ? <p className="rf2-form-error" role="alert">{result.message}</p> : null}
                      </>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </DrawerV2>
  );
}
