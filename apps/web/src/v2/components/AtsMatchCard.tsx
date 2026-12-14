import { sourceLabel } from '../api/matching';
import { useEffect, useState } from 'react';
import { AlertTriangle, Briefcase, CheckCircle2, ChevronDown, ChevronUp, FileSearch, RefreshCw, XCircle } from 'lucide-react';
import { fetchApplicationAts } from '../api/ats';
import type { AtsEvaluationResult } from '@recruitflow/contracts';
import { ButtonV2 } from '../../components/v2/Button';
import { StatusChip } from '../../components/v2/StatusChip';
import './ats-card.css';

interface AtsMatchCardProps {
  applicationId: string;
  onSuggestJobs?: () => void;
  /** One line ("matches 2 of 3 required skills") that opens the full breakdown. */
  collapsible?: boolean;
}

export function AtsMatchCard({ applicationId, onSuggestJobs, collapsible = false }: AtsMatchCardProps) {
  const [data, setData] = useState<AtsEvaluationResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showEvidence, setShowEvidence] = useState(false);
  const [open, setOpen] = useState(!collapsible);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    fetchApplicationAts(applicationId)
      .then((res) => {
        if (alive) {
          setData(res);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (alive) {
          setError(err instanceof Error ? err.message : 'Unable to evaluate ATS score.');
          setLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [applicationId]);

  if (loading) {
    return (
      <section className="rf2-card rf2-ats-card" aria-label="ATS candidate evaluation">
        <div className="rf2-ats-card__loading">
          <RefreshCw className="rf2-ats-card__pulse-icon" aria-hidden="true" />
          <span>Evaluating candidate qualifications against JD criteria…</span>
        </div>
      </section>
    );
  }

  if (error || !data) {
    return (
      <section className="rf2-card rf2-ats-card" aria-label="ATS candidate evaluation">
        <header className="rf2-ats-card__header">
          <h3 className="rf2-card__title">ATS Evaluation</h3>
        </header>
        <p className="rf2-ats-card__error">{error || 'No ATS criteria configured for this vacancy.'}</p>
      </section>
    );
  }

  const { atsScore, atsKnockoutPass, breakdown } = data;
  const manualReview = breakdown.manualReviewRequired ?? [];
  const hasEvaluatedExp = breakdown.experienceMatch?.actualYears != null && breakdown.experienceMatch.requiredYears > 0;
  const hasEvaluatedCriteria =
    breakdown.mustHaveTotalCount > 0 ||
    breakdown.niceToHaveTotalCount > 0 ||
    hasEvaluatedExp ||
    breakdown.knockoutFailures.length > 0 ||
    atsScore > 0;

  const scoreTone = !atsKnockoutPass
    ? 'danger'
    : manualReview.length > 0
      ? 'warning'
      : !hasEvaluatedCriteria
        ? 'neutral'
        : atsScore >= 70
          ? 'success'
          : atsScore >= 50
            ? 'warning'
            : 'danger';
  const scoreLabel = !atsKnockoutPass
    ? `${atsScore}% (Knockout Flagged)`
    : manualReview.length > 0
      ? `${atsScore}% — Provisional (review needed)`
      : !hasEvaluatedCriteria
        ? 'Not scored — No JD criteria'
        : atsScore >= 70
          ? `${atsScore}% — Strong Fit`
          : atsScore >= 50
            ? `${atsScore}% — Moderate Fit`
            : `${atsScore}% — Low Fit`;

  const skillsWithEvidence = breakdown.skillBreakdown.filter((s) => s.matched && s.evidenceSnippet);
  const requiredProfileOnly = breakdown.skillBreakdown.filter((s) => s.isMustHave && s.profileOnly).length;

  return (
    <section className="rf2-card rf2-ats-card" aria-labelledby="ats-fit-heading">
      <header className="rf2-ats-card__header">
        <div className="rf2-ats-card__title-group">
          <FileSearch className="rf2-ats-card__icon" aria-hidden="true" />
          <h3 id="ats-fit-heading" className="rf2-card__title">{collapsible ? 'Skills & fit' : 'ATS Fit & Requirement Analysis'}</h3>
        </div>
        <div className="rf2-ats-card__header-actions">
          <StatusChip tone={scoreTone} label={scoreLabel} />
          {collapsible ? (
            <button type="button" className="rf2-link rf2-ats-card__toggle" aria-expanded={open} aria-controls="ats-fit-body" onClick={() => setOpen((value) => !value)}>
              {open ? 'Hide detail' : 'See detail'}
              {open ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
            </button>
          ) : null}
        </div>
      </header>
      {collapsible ? (
        <p className="rf2-ats-card__summary">
          <strong>{breakdown.mustHaveMatchedCount} of {breakdown.mustHaveTotalCount}</strong> required skills matched
          {breakdown.missingKeywords.length > 0 ? <span className="rf2-ats-card__summary-missing"> · {breakdown.missingKeywords.join(', ')} missing</span> : null}
        </p>
      ) : null}
      {open ? (
        <div id="ats-fit-body" className="rf2-ats-card__body">

      {!atsKnockoutPass ? (
        <div className="rf2-ats-card__alert rf2-ats-card__alert--warning" role="alert">
          <AlertTriangle className="rf2-ats-card__alert-icon" aria-hidden="true" />
          <div>
            <strong>Knockout criteria flagged for human review</strong>
            <p className="rf2-ats-card__alert-sub">
              {breakdown.knockoutFailures.length > 0
                ? breakdown.knockoutFailures.join('. ')
                : 'Candidate does not satisfy minimum mandatory criteria.'}
            </p>
            <p className="rf2-ats-card__notice">
              Per October governance, automated knockouts do not auto-reject files. Recruiter confirmation required.
            </p>
          </div>
        </div>
      ) : manualReview.length > 0 ? (
        <div className="rf2-ats-card__alert rf2-ats-card__alert--warning" role="status">
          <AlertTriangle className="rf2-ats-card__alert-icon" aria-hidden="true" />
          <div>
            <strong>Human verification required</strong>
            <p className="rf2-ats-card__alert-sub">{manualReview.join(' ')}</p>
            <p className="rf2-ats-card__notice">No verified knockout failed, but unverified requirements are not marked as passed. This score is advisory only.</p>
          </div>
        </div>
      ) : !hasEvaluatedCriteria ? (
        <div className="rf2-ats-card__alert rf2-ats-card__alert--info" role="status">
          <FileSearch className="rf2-ats-card__alert-icon" aria-hidden="true" />
          <div>
            <strong>No structured JD criteria configured yet</strong>
            <p className="rf2-ats-card__alert-sub">
              This vacancy has no required skills or tenure weights set for ATS scoring. Review screening notes and interview scorecards directly.
            </p>
          </div>
        </div>
      ) : (
        <div className="rf2-ats-card__alert rf2-ats-card__alert--success" role="status">
          <CheckCircle2 className="rf2-ats-card__alert-icon" aria-hidden="true" />
          <div>
            <strong>No evaluated knockout failures</strong>
            <p className="rf2-ats-card__alert-sub">This does not replace a recruiter's hiring review.</p>
          </div>
        </div>
      )}
      <p className="rf2-ats-card__notice">Evidence-based indicator: scores use evaluated skills and experience only. Unverified education and languages do not earn points.</p>

      <div className="rf2-ats-card__stats-grid">
        <div className="rf2-ats-card__stat-box">
          <span className="rf2-ats-card__stat-label">Must-Have Skills</span>
          <span className="rf2-ats-card__stat-val">
            {breakdown.mustHaveMatchedCount} / {breakdown.mustHaveTotalCount}
          </span>
          <span className="rf2-ats-card__stat-hint">
            {breakdown.mustHaveTotalCount === 0
              ? 'None configured'
              : breakdown.mustHaveSkillsPassed
                ? '100% matched'
                : `${breakdown.mustHaveTotalCount - breakdown.mustHaveMatchedCount} without evidence${requiredProfileOnly ? ` · ${requiredProfileOnly} listed on profile` : ''}`}
          </span>
        </div>

        <div className="rf2-ats-card__stat-box">
          <span className="rf2-ats-card__stat-label">Nice-To-Have Skills</span>
          <span className="rf2-ats-card__stat-val">
            {breakdown.niceToHaveMatchedCount} / {breakdown.niceToHaveTotalCount}
          </span>
          <span className="rf2-ats-card__stat-hint">
            {breakdown.niceToHaveTotalCount === 0 ? 'None configured' : 'Preferred additions'}
          </span>
        </div>

        <div className="rf2-ats-card__stat-box">
          <span className="rf2-ats-card__stat-label">Experience Weight</span>
          <span className="rf2-ats-card__stat-val">
            {breakdown.experienceMatch?.actualYears != null && breakdown.experienceMatch.requiredYears > 0
              ? `${Math.min(100, Math.round((breakdown.experienceMatch.actualYears / breakdown.experienceMatch.requiredYears) * 100))}%`
              : 'Not evaluated'}
          </span>
          <span className="rf2-ats-card__stat-hint">Evidence-based tenure</span>
        </div>
      </div>

      {breakdown.missingKeywords.length > 0 ? (
        <div className="rf2-ats-card__keywords-section">
          <span className="rf2-ats-card__subheading">Missing Keywords & Skills:</span>
          <div className="rf2-ats-card__chips">
            {breakdown.missingKeywords.map((kw) => (
              <span key={kw} className="rf2-ats-card__missing-chip">
                <XCircle aria-hidden="true" size={13} /> {kw}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {skillsWithEvidence.length > 0 ? (
        <div className="rf2-ats-card__evidence-section">
          <button
            type="button"
            className="rf2-ats-card__evidence-toggle"
            aria-expanded={showEvidence}
            onClick={() => setShowEvidence((prev) => !prev)}
          >
            <FileSearch aria-hidden="true" size={15} />
            <span>Skill evidence ({skillsWithEvidence.length} matches)</span>
            {showEvidence ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>

          {showEvidence ? (
            <ul className="rf2-ats-card__evidence-list">
              {skillsWithEvidence.map((s) => (
                <li key={s.skillName} className="rf2-ats-card__evidence-item">
                  <div className="rf2-ats-card__evidence-title">
                    <CheckCircle2 size={13} className="rf2-ats-card__check" aria-hidden="true" />
                    <strong>{s.skillName}</strong>
                    {s.sourceType ? <span>{sourceLabel(s.sourceType)}</span> : null}
                    {s.isMustHave ? <span className="rf2-ats-card__tag-req">Must-have</span> : null}
                  </div>
                  {s.evidenceSnippet ? (
                    <blockquote className="rf2-ats-card__snippet">
                      "{s.evidenceSnippet}"
                    </blockquote>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {onSuggestJobs ? (
        <div className="rf2-ats-card__footer">
          <ButtonV2
            kind="secondary"
            size="md"
            icon={<Briefcase />}
            onClick={onSuggestJobs}
          >
            Suggest Other Open Roles
          </ButtonV2>
        </div>
      ) : null}
        </div>
      ) : null}
    </section>
  );
}
