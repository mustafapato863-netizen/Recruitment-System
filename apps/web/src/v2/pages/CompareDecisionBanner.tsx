import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  FileText,
  Scale,
  Sparkles,
  Trophy,
  UserCheck,
  Users,
} from 'lucide-react';
import { ButtonV2, StatusChip } from '../../components/v2';
import { openGuideAssistant } from '../assistant/openAssistant';
import { getInitials } from '../userIdentity';
import { withReturnTo } from '../returnTarget';
import type {
  CandidateDecisionEvaluation,
  CompareCandidateInput,
  CompareDecisionSummary,
  RatingTone,
} from './compareDecisionModel';

function ringStrokeForTone(tone: RatingTone): string {
  switch (tone) {
    case 'success':
      return 'var(--rf2-success)';
    case 'info':
      return 'var(--rf2-action)';
    case 'warning':
      return 'var(--rf2-warning)';
    case 'danger':
      return 'var(--rf2-danger)';
    default:
      return 'var(--rf2-muted)';
  }
}

export function OverallRatingRing({
  rating,
  label,
  tone,
}: {
  rating: number | null;
  label: string;
  tone: RatingTone;
}) {
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const clamped = rating === null ? 0 : Math.max(0, Math.min(100, rating));
  const dashOffset = circumference - (clamped / 100) * circumference;
  const display = rating === null ? '—' : `${clamped}%`;

  return (
    <div
      className="rf2-cstudio__ring-wrap"
      role="img"
      aria-label={rating === null ? `Overall rating ${label}` : `Overall rating ${clamped}% — ${label}`}
    >
      <div className="rf2-cstudio__ring">
        <svg viewBox="0 0 64 64" aria-hidden="true">
          <circle
            cx="32"
            cy="32"
            r={radius}
            fill="none"
            stroke="var(--rf2-divider)"
            strokeWidth="5"
          />
          {rating !== null ? (
            <circle
              cx="32"
              cy="32"
              r={radius}
              fill="none"
              stroke={ringStrokeForTone(tone)}
              strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          ) : null}
        </svg>
        <span className="rf2-cstudio__ring-value">{display}</span>
      </div>
      <span className="rf2-cstudio__ring-tier" data-tone={tone}>
        {label}
      </span>
    </div>
  );
}

export interface CompareDecisionBannerProps {
  decision: CompareDecisionSummary;
  candidates: readonly CompareCandidateInput[];
  fileReturn: string;
  acceptsApplications: boolean;
  pendingCandidateId: string | null;
  isInPipeline: (candidate: { id: string; app: unknown }) => boolean;
  onAddToJob: (candidate: { id: string; name: string }) => void;
}

export function CompareDecisionBanner({
  decision,
  candidates,
  fileReturn,
  acceptsApplications,
  pendingCandidateId,
  isInPipeline,
  onAddToJob,
}: CompareDecisionBannerProps) {
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const orderedEvaluations: Array<{ candidate: CompareCandidateInput; evalData: CandidateDecisionEvaluation }> =
    decision.orderedIds
      .map((id) => {
        const candidate = byId.get(id);
        const evalData = decision.byCandidateId[id];
        return candidate && evalData ? { candidate, evalData } : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

  const recommendedCand = decision.recommendedCandidateId
    ? byId.get(decision.recommendedCandidateId) ?? null
    : null;
  const recommendedInPipeline = recommendedCand ? isInPipeline(recommendedCand) : false;

  const VerdictIcon =
    decision.verdict === 'recommended'
      ? Trophy
      : decision.verdict === 'close_call'
        ? Scale
        : decision.verdict === 'needs_more_candidates'
          ? AlertTriangle
          : Sparkles;

  return (
    <section className="rf2-cstudio__decision" aria-label="Decision summary and ratings">
      <div className="rf2-cstudio__decision-hero" data-tone={decision.tone}>
        <div className="rf2-cstudio__decision-main">
          <div className="rf2-cstudio__decision-kicker">
            <StatusChip tone={decision.tone} icon={<VerdictIcon />} label={decision.badge} />
            <span className="rf2-cstudio__decision-eyebrow">Decision summary</span>
          </div>
          <h2 className="rf2-cstudio__decision-title">{decision.headline}</h2>
          <p className="rf2-cstudio__decision-copy">{decision.explanation}</p>
          <p className="rf2-cstudio__decision-next">
            <strong>Next step:</strong> {decision.nextStepHint}
          </p>
        </div>

        {recommendedCand ? (
          <div className="rf2-cstudio__decision-cta">
            {recommendedCand.app ? (
              <Link
                className="rf2-btn rf2-btn--primary rf2-btn--md"
                to={withReturnTo(`/applications/${encodeURIComponent(recommendedCand.app.id)}`, fileReturn)}
              >
                <FileText aria-hidden="true" /> Review {recommendedCand.name}’s file
              </Link>
            ) : !recommendedInPipeline && acceptsApplications ? (
              <ButtonV2
                kind="primary"
                size="md"
                icon={<UserCheck />}
                disabled={pendingCandidateId !== null}
                onClick={() => onAddToJob(recommendedCand)}
              >
                {pendingCandidateId === recommendedCand.id
                  ? 'Adding…'
                  : `Shortlist ${recommendedCand.name}`}
              </ButtonV2>
            ) : null}
          </div>
        ) : null}
      </div>

      {decision.activeWeights.length > 0 ? (
        <div className="rf2-cstudio__weights-bar" aria-label="Overall rating breakdown weights">
          <span className="rf2-cstudio__weights-label">Overall rating weights:</span>
          <ul className="rf2-cstudio__weights-list">
            {decision.activeWeights.map((w) => (
              <li key={w.key}>
                {w.label} <strong>{w.weight}%</strong>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="rf2-cstudio__weights-help"
            onClick={() =>
              openGuideAssistant({
                question: 'How are the overall % rating and recommendation calculated on Candidate Compare?',
                autoSubmit: true,
              })
            }
          >
            <Sparkles size={13} aria-hidden="true" />
            <span>How ratings work</span>
          </button>
        </div>
      ) : null}

      <div className="rf2-cstudio__cards-grid" data-count={orderedEvaluations.length}>
        {orderedEvaluations.map(({ candidate, evalData }, index) => {
          const isTop = evalData.rank === 1 && !evalData.hasRiskBlocker && evalData.overallRating !== null;
          const isRecommendedCard = decision.recommendedCandidateId === candidate.id;
          const inPipeline = isInPipeline(candidate);
          const avatarTone = ['blue', 'green', 'amber', 'neutral'][index % 4];
          const rankLabel = isRecommendedCard && decision.verdict === 'recommended'
            ? '#1 Recommended'
            : isTop && decision.verdict === 'close_call'
              ? '#1 Top contender'
              : isTop
                ? '#1 Closest match'
                : `#${evalData.rank}`;

          return (
            <article
              key={candidate.id}
              className="rf2-cstudio__scorecard"
              data-recommended={isRecommendedCard || undefined}
              data-blocked={evalData.hasRiskBlocker || undefined}
              aria-label={`${candidate.name} rating summary`}
            >
              <div className="rf2-cstudio__scorecard-head">
                <div className="rf2-cstudio__scorecard-person">
                  <div className="rf2-cstudio__scorecard-badges">
                    <StatusChip
                      tone={
                        isRecommendedCard && decision.verdict === 'recommended'
                          ? 'success'
                          : isTop
                            ? 'info'
                            : evalData.hasRiskBlocker
                              ? 'danger'
                              : 'neutral'
                      }
                      icon={isTop ? <Award /> : undefined}
                      label={rankLabel}
                    />
                    <StatusChip
                      tone={inPipeline ? 'success' : 'neutral'}
                      icon={inPipeline ? <UserCheck /> : <Users />}
                      label={candidate.app?.stage ?? (inPipeline ? 'In pipeline' : 'Candidate bank')}
                    />
                  </div>
                  <div className="rf2-cstudio__scorecard-id">
                    <span
                      className="rf2-cstudio__candidate-avatar"
                      data-tone={avatarTone}
                      aria-hidden="true"
                    >
                      {getInitials(candidate.name)}
                    </span>
                    <div className="rf2-cstudio__scorecard-names">
                      <h3 className="rf2-cstudio__scorecard-name">{candidate.name}</h3>
                      <p className="rf2-jtable__sub">{candidate.role || 'Current role not provided'}</p>
                    </div>
                  </div>
                </div>

                <OverallRatingRing
                  rating={evalData.overallRating}
                  label={evalData.overallLabel}
                  tone={evalData.overallTone}
                />
              </div>

              <div className="rf2-cstudio__perspectives" aria-label={`Ratings by perspective for ${candidate.name}`}>
                {evalData.perspectiveList.map((p) => {
                  const pct = p.rating;
                  return (
                    <div key={p.key} className="rf2-cstudio__perspective-row">
                      <div className="rf2-cstudio__perspective-top">
                        <span className="rf2-cstudio__perspective-name">
                          {p.label}
                          {p.isLeader ? (
                            <span className="rf2-cstudio__leader-pill">Best</span>
                          ) : null}
                        </span>
                        <span className="rf2-cstudio__perspective-val" data-tone={p.tone}>
                          {pct === null ? (p.missingRequired ? 'Needs check' : '—') : `${pct}%`}
                        </span>
                      </div>
                      <div className="rf2-cstudio__bar-track" aria-hidden="true">
                        <div
                          className="rf2-cstudio__bar-fill"
                          data-tone={p.tone}
                          style={{ width: `${pct ?? 0}%` }}
                        />
                      </div>
                      <p className="rf2-cstudio__perspective-sub">{p.summary}</p>
                    </div>
                  );
                })}
              </div>

              {(evalData.strengths.length > 0 || evalData.gaps.length > 0) ? (
                <div className="rf2-cstudio__highlights">
                  {evalData.strengths.length > 0 ? (
                    <ul className="rf2-cstudio__highlight-list" data-kind="strength" aria-label={`Strengths for ${candidate.name}`}>
                      {evalData.strengths.slice(0, 2).map((item) => (
                        <li key={item}>
                          <CheckCircle2 aria-hidden="true" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {evalData.gaps.length > 0 ? (
                    <ul className="rf2-cstudio__highlight-list" data-kind="gap" aria-label={`Gaps for ${candidate.name}`}>
                      {evalData.gaps.slice(0, 2).map((item) => (
                        <li key={item}>
                          <AlertTriangle aria-hidden="true" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}
