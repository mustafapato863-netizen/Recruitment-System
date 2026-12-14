import { Link } from 'react-router-dom';
import { BriefcaseBusiness, Check, Layers, MapPin, MoreVertical, PlusCircle } from 'lucide-react';
import type { Candidate } from '@recruitflow/contracts';
import {
  AVATAR_TONES,
  availabilityLabel,
  getGaugeMeta,
  type MatchSkillsVacancy,
  type RingMode,
  type ScoredBenchCandidate,
} from './matchSkillsModel';

export function MatchRingGauge({ score, mode }: { score: number; mode: RingMode }) {
  const hideScore = mode === 'needs-requirements' || mode === 'no-job' || mode === 'unavailable' || mode === 'not-evaluated';
  const meta = mode === 'unavailable' || mode === 'not-evaluated'
    ? { label: mode === 'unavailable' ? 'Match unavailable' : 'Not evaluated', tone: 'low' as const, color: 'var(--rf2-muted)' }
    : mode === 'needs-requirements' || mode === 'no-job'
      ? {
          label: mode === 'no-job' ? 'No requirements' : 'Requirements needed',
          tone: 'low' as const,
          color: 'var(--rf2-muted)',
        }
      : mode === 'no-evidence'
        ? { label: 'No evidence found', tone: 'low' as const, color: 'var(--rf2-danger)' }
        : getGaugeMeta(score);
  const radius = 23;
  const circumference = 2 * Math.PI * radius;
  const clamped = hideScore ? 0 : Math.max(0, Math.min(100, score));
  const dashOffset = circumference - (clamped / 100) * circumference;
  const valueText = hideScore ? '—' : `${clamped}%`;

  return (
    <div className="rf2-ms__gauge" role="img" aria-label={`${valueText} ${meta.label}`}>
      <div className="rf2-ms__gauge-ring">
        <svg className="rf2-ms__gauge-svg" viewBox="0 0 56 56" aria-hidden="true">
          <circle cx="28" cy="28" r={radius} stroke="var(--rf2-border)" strokeWidth="4.5" fill="none" />
          {hideScore ? null : (
            <circle
              cx="28"
              cy="28"
              r={radius}
              stroke={meta.color}
              strokeWidth="4.5"
              strokeLinecap="round"
              fill="none"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          )}
        </svg>
        <span className="rf2-ms__gauge-pct">{valueText}</span>
      </div>
      <span className="rf2-ms__gauge-label" data-tone={meta.tone}>{meta.label}</span>
    </div>
  );
}

export interface MatchCandidateCardProps {
  row: ScoredBenchCandidate;
  rowIndex: number;
  selected: boolean;
  expanded: boolean;
  selectedVacancy: MatchSkillsVacancy | null;
  totalSkillsCount: number;
  pipelineBlocked: boolean;
  jobNotAccepting: boolean;
  onToggleSelect: (id: string) => void;
  onToggleExpand: (id: string) => void;
  onFastTrack: (target: { candidate: Candidate; evidenceLabel: string }) => void;
  onSaveToPool: (target: { ids: string[]; label: string }) => void;
}

export function MatchCandidateCard({
  row,
  rowIndex,
  selected,
  expanded,
  selectedVacancy,
  totalSkillsCount,
  pipelineBlocked,
  jobNotAccepting,
  onToggleSelect,
  onToggleExpand,
  onFastTrack,
  onSaveToPool,
}: MatchCandidateCardProps) {
  const {
    candidate,
    matchedSkills,
    profileOnlySkills,
    missingSkills,
    displayScore,
    availability,
    evidenceSnippets,
    alreadyOnJob,
    applicationId,
    stage,
    addable,
    scoreState,
  } = row;

  const fullName = `${candidate.firstName || ''} ${candidate.lastName || ''}`.trim() || 'Unnamed Candidate';
  const initials = ((candidate.firstName?.[0] || 'C') + (candidate.lastName?.[0] || 'D')).toUpperCase();
  const tone = AVATAR_TONES[rowIndex % AVATAR_TONES.length];
  const skillChips = evidenceSnippets.length > 0
    ? evidenceSnippets
    : matchedSkills.map((skill) => ({ skill, snippets: [] as string[] }));
  const addDisabled = pipelineBlocked || addable === false || jobNotAccepting;

  return (
    <article className="rf2-ms__card">
      <div className="rf2-ms__card-row">
        {/* Column 1: Checkbox + Avatar + Candidate Info */}
        <div className="rf2-ms__cand-col">
          <input
            type="checkbox"
            className="rf2-ms__check"
            aria-label={`Select ${fullName}`}
            checked={selected}
            onChange={() => onToggleSelect(candidate.id)}
          />
          <span className="rf2-ms__avatar" data-tone={tone} aria-hidden="true">{initials}</span>
          <div className="rf2-ms__cand-info">
            <h3 className="rf2-ms__cand-name">{fullName}</h3>
            <span className="rf2-ms__cand-role">{candidate.currentTitle || 'Title not specified'}</span>
            <div className="rf2-ms__cand-meta">
              <span className="rf2-ms__cand-meta-bit">
                <MapPin aria-hidden="true" />
                <span>{candidate.location || 'Location not specified'}</span>
              </span>
              <span className="rf2-ms__cand-meta-bit">
                <BriefcaseBusiness aria-hidden="true" />
                <span>{candidate.experienceYears != null ? `${candidate.experienceYears} years` : 'Experience not specified'}</span>
              </span>
              <span className="rf2-ms__avail-pill" data-tone={availability}>
                {availabilityLabel(availability)}
              </span>
            </div>
          </div>
        </div>

        {/* Column 2: Circular Ring Gauge */}
        <MatchRingGauge
          score={displayScore}
          mode={!selectedVacancy ? 'no-job' : scoreState ?? (matchedSkills.length ? 'score' : 'no-evidence')}
        />

        {/* Column 3: Matched & Missing Skills */}
        <div className="rf2-ms__skills-col" role="group" aria-label="Matched and missing skills">
          {scoreState === 'unavailable' ? (
            <p>Server skill match is unavailable.</p>
          ) : scoreState === 'not-evaluated' ? (
            <p>Compare this candidate to review their evidence against the job.</p>
          ) : (
            <>
              <span className="rf2-ms__skill-group-label">
                Matched skills <span>({matchedSkills.length}{'/'}{totalSkillsCount})</span>
              </span>
              <div className="rf2-ms__skill-chips">
                {skillChips.slice(0, 6).map((chip) => {
                  const evidence = chip.snippets[0];
                  return (
                    <span
                      key={chip.skill}
                      className="rf2-ms__skill-chip"
                      data-kind="matched"
                      title={evidence ? `${chip.skill} — Evidence: ${evidence}` : chip.skill}
                    >
                      <Check aria-hidden="true" />
                      <span>{chip.skill.length > 42 ? `${chip.skill.slice(0, 39)}…` : chip.skill}</span>
                      {evidence ? (
                        <span className="rf2-ms__evidence-tip" role="tooltip">{evidence}</span>
                      ) : null}
                    </span>
                  );
                })}
                {skillChips.length > 6 ? (
                  <span className="rf2-ms__skill-chip" data-kind="matched">
                    <span>+{skillChips.length - 6} more</span>
                  </span>
                ) : null}
              </div>
              {profileOnlySkills.length > 0 ? (
                <p className="rf2-ms__skill-group-label">Needs evidence: {profileOnlySkills.join(', ')}</p>
              ) : null}
              {missingSkills.length > 0 ? (
                <>
                  <span className="rf2-ms__skill-group-label rf2-ms__skill-group-label--spaced">
                    Missing skills <span>({missingSkills.length})</span>
                  </span>
                  <div className="rf2-ms__skill-chips">
                    {missingSkills.slice(0, 3).map((skill) => (
                      <span key={skill} className="rf2-ms__skill-chip" data-kind="missing" title={skill}>
                        <span>{skill.length > 42 ? `${skill.slice(0, 39)}…` : skill}</span>
                      </span>
                    ))}
                    {missingSkills.length > 3 ? (
                      <span className="rf2-ms__skill-chip" data-kind="missing">
                        <span>+{missingSkills.length - 3} more</span>
                      </span>
                    ) : null}
                  </div>
                </>
              ) : null}
            </>
          )}
        </div>

        {/* Column 4: Actions */}
        <div className="rf2-ms__actions-col" role="group" aria-label="Candidate actions">
          <div className="rf2-ms__actions-stack">
            <Link className="rf2-ms__btn-primary" to={`/candidates/${encodeURIComponent(candidate.id)}`}>
              View profile
            </Link>
            {alreadyOnJob && applicationId ? (
              <Link className="rf2-ms__btn-secondary rf2-ms__btn-secondary--link" to={`/applications/${encodeURIComponent(applicationId)}`}>
                Open application ({stage || 'Applied'})
              </Link>
            ) : alreadyOnJob ? (
              <button type="button" className="rf2-ms__btn-secondary" disabled>
                Already in pipeline ({stage || 'Applied'})
              </button>
            ) : (
              <button
                type="button"
                className="rf2-ms__btn-secondary"
                onClick={() => onFastTrack({
                  candidate,
                  evidenceLabel: scoreState ? 'Evidence coverage unavailable' : `${matchedSkills.length} of ${totalSkillsCount} required skills evidenced`,
                })}
                disabled={addDisabled}
                title={jobNotAccepting ? 'Job is not accepting new applications' : undefined}
              >
                <PlusCircle aria-hidden="true" />
                <span>Add to pipeline</span>
              </button>
            )}
            <button
              type="button"
              className="rf2-ms__btn-secondary"
              onClick={() => onSaveToPool({ ids: [candidate.id], label: fullName })}
            >
              <Layers aria-hidden="true" />
              <span>Save to pool</span>
            </button>
          </div>
          <button
            type="button"
            className="rf2-ms__more-btn"
            aria-label={expanded ? `Hide fit details for ${fullName}` : `Show fit details for ${fullName}`}
            title={expanded ? 'Hide fit details' : 'View fit details'}
            onClick={() => onToggleExpand(candidate.id)}
          >
            <MoreVertical aria-hidden="true" />
          </button>
        </div>
      </div>

      {expanded ? (
        <div className="rf2-ms__expanded">
          <p>{scoreState ? 'Evidence coverage unavailable.' : `Required skills with evidence: ${matchedSkills.length} of ${totalSkillsCount}.`}</p>
          <p>Profile skills: {(candidate.skills ?? []).join(', ') || 'Not recorded'}</p>
          <p>
            Experience: {candidate.experienceYears == null ? 'Not recorded' : `${candidate.experienceYears} yrs`}
            {selectedVacancy?.minExperienceYears ? ` · ${selectedVacancy.minExperienceYears}+ yrs required` : ''}
          </p>
          <p>Certifications: {(candidate.certifications ?? []).join(', ') || 'Not recorded'}</p>
        </div>
      ) : null}
    </article>
  );
}
