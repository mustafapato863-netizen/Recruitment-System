import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, RotateCw } from 'lucide-react';
import { ApiError } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { ButtonV2 } from '../../components/v2/Button';
import { DiscardChangesDialog } from '../../components/v2/DiscardChangesDialog';
import { InputV2, SelectV2, TextareaV2 } from '../../components/v2/Field';
import { EmptyStateV2, ForbiddenStateV2, SkeletonV2 } from '../../components/v2/PageStates';
import { StatusChip } from '../../components/v2/StatusChip';
import { sendScorecardReminder } from '../../api/myInterviews';
import { errorText } from '../drawers/FileDrawers';
import { isScorecardSubmitted } from '../../utils/scorecardStatus';
import { interviewReturnTo } from '../returnTarget';
import {
  extractReadinessSummary,
  readinessFirstBlocker,
  readinessNextActionLabel,
  readinessOverdue,
  type AnyReadiness,
} from '../api/readiness';
import {
  loadInterviewDetail,
  loadInterviewScorecards,
  reviseScorecard,
  submitScorecard,
  type InterviewItem,
  type Recommendation,
  type ScorecardCriterionRating,
  type ScorecardItem,
} from '../api/applicationFile';
import '../../components/v2/v2-primitives.css';
import './application-file.css';
import './scorecard-v2.css';

interface SghCriterionDef {
  key: string;
  name: string;
  description?: string;
  section: 'HR' | 'TECHNICAL';
  category: 'COMPETENCY' | 'SKILL';
}

export const SGH_EVALUATION_CRITERIA: readonly SghCriterionDef[] = [
  { key: 'sgh_hr_empathy', name: 'Empathy & emotional intelligence', description: 'Family and People Centric Culture · Listens with empathy, adapts their approach, and resolves interpersonal tension.', section: 'HR', category: 'COMPETENCY' },
  { key: 'sgh_hr_diversity', name: 'Diversity awareness', description: 'Respect · Communicates inclusively and respects different backgrounds and perspectives.', section: 'HR', category: 'COMPETENCY' },
  { key: 'sgh_hr_integrity', name: 'Transparency', description: 'Integrity · Acts honestly, communicates mistakes, and protects quality standards.', section: 'HR', category: 'COMPETENCY' },
  { key: 'sgh_hr_excellence', name: 'Commitment to excellence', description: 'Passion & Dedication · Maintains quality under pressure and shows drive and resilience.', section: 'HR', category: 'COMPETENCY' },
  { key: 'sgh_hr_ownership', name: 'Accountability & ownership', description: 'Responsibility · Follows through, owns outcomes and mistakes, and focuses on results.', section: 'HR', category: 'COMPETENCY' },
  { key: 'sgh_hr_teamwork', name: 'Teamwork & collaboration', description: 'Trust · Supports colleagues, shares information, and contributes to shared goals.', section: 'HR', category: 'COMPETENCY' },
  { key: 'sgh_hr_improvement', name: 'Self-improvement', description: 'Education & Innovation · Learns proactively, adopts digital tools, and applies feedback.', section: 'HR', category: 'COMPETENCY' },
  { key: 'sgh_tech_knowledge', name: 'Technical knowledge & expertise', section: 'TECHNICAL', category: 'SKILL' },
  { key: 'sgh_tech_duties', name: 'Core job duties & practical skills', section: 'TECHNICAL', category: 'SKILL' },
  { key: 'sgh_tech_systems', name: 'Required systems, tools & work procedures', section: 'TECHNICAL', category: 'SKILL' },
  { key: 'sgh_tech_judgment', name: 'Problem solving & sound judgment', section: 'TECHNICAL', category: 'SKILL' },
  { key: 'sgh_tech_planning', name: 'Planning & organizing (if relevant)', section: 'TECHNICAL', category: 'SKILL' },
];

const HR_RECOMMENDATIONS = ['Recommend', 'Recommend with reservations', 'Hold', 'Do not recommend'] as const;
const FINAL_DECISIONS = ['Select', 'Select with conditions', 'On hold', 'Reject'] as const;
const VALIDATION_OPTIONS = ['None', 'Reference check', 'Work sample', 'License check', 'Other'] as const;
const RATING_SCALE = [
  { value: 1, label: 'Below expectations' },
  { value: 2, label: 'Partially meets' },
  { value: 3, label: 'Meets expectations' },
  { value: 4, label: 'Exceeds expectations' },
  { value: 5, label: 'Significantly exceeds' },
] as const;

function RatingScale() {
  return (
    <ol className="rf2-scorecard__scale" aria-label="Rating scale">
      {RATING_SCALE.map(({ value, label }) => <li key={value}><strong>{value}</strong><span>{label}</span></li>)}
    </ol>
  );
}

function legacyRecommendationToDecision(value?: Recommendation | null): string {
  if (value === 'No Hire' || value === 'Strong No Hire') return 'Reject';
  if (value === 'Neutral') return 'On hold';
  return 'Select';
}

function decisionToRecommendation(value: string): Recommendation {
  if (value === 'Reject') return 'No Hire';
  if (value === 'On hold') return 'Neutral';
  return 'Hire';
}

type CriterionState = { rating: number | null; notObserved: boolean; comment: string };

export function buildCriteriaDefs(jdCriteria?: string[] | null): SghCriterionDef[] {
  const base: SghCriterionDef[] = [...SGH_EVALUATION_CRITERIA];
  if (!Array.isArray(jdCriteria) || jdCriteria.length === 0) return base;
  const seenNames = new Set(base.map((c) => c.name.trim().toLowerCase()));
  jdCriteria.forEach((skill, idx) => {
    const clean = skill?.trim();
    if (!clean || seenNames.has(clean.toLowerCase())) return;
    seenNames.add(clean.toLowerCase());
    const slug = clean.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    base.push({
      key: `jd_${slug || idx}`,
      name: clean,
      section: 'TECHNICAL',
      category: 'SKILL',
    });
  });
  return base;
}

function buildInitialCriteria(existing?: ScorecardItem, defs: readonly SghCriterionDef[] = SGH_EVALUATION_CRITERIA): Record<string, CriterionState> {
  const byKey = new Map((existing?.ratings ?? []).map((r) => [r.criterionKey, r]));
  const map: Record<string, CriterionState> = {};
  for (const def of defs) {
    const saved = byKey.get(def.key);
    map[def.key] = {
      rating: saved && !saved.notObserved && typeof saved.rating === 'number' ? saved.rating : null,
      notObserved: Boolean(saved?.notObserved),
      comment: saved?.comment ?? '',
    };
  }
  return map;
}

export function averageObservedRating(criteria: Record<string, CriterionState>): { avg: number | null; observedCount: number; notObservedCount: number } {
  const values = Object.values(criteria);
  const rated = values.filter((c) => !c.notObserved && typeof c.rating === 'number' && c.rating >= 1 && c.rating <= 5);
  const notObservedCount = values.filter((c) => c.notObserved).length;
  if (rated.length === 0) return { avg: null, observedCount: 0, notObservedCount };
  const total = rated.reduce((sum, item) => sum + (item.rating ?? 0), 0);
  return { avg: Math.round((total / rated.length) * 10) / 10, observedCount: rated.length, notObservedCount };
}

export function ScorecardPageV2() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ status?: number; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [interview, setInterview] = useState<(InterviewItem & {
    candidateName?: string;
    positionTitle?: string;
    applicationCode?: string;
    readinessSummary?: AnyReadiness | null;
    readiness?: AnyReadiness | null;
  }) | null>(null);
  const [scorecards, setScorecards] = useState<ScorecardItem[]>([]);

  const [criteria, setCriteria] = useState<Record<string, CriterionState>>(() => buildInitialCriteria());
  const [overallRating, setOverallRating] = useState<number>(0);
  const [hrRecommendation, setHrRecommendation] = useState('');
  const [technicalRecommendation, setTechnicalRecommendation] = useState('');
  const [finalDecision, setFinalDecision] = useState('');
  const [decisionSummary, setDecisionSummary] = useState('');
  const [hrEvidence, setHrEvidence] = useState('');
  const [hrComments, setHrComments] = useState('');
  const [technicalStrengths, setTechnicalStrengths] = useState('');
  const [developmentAreas, setDevelopmentAreas] = useState('');
  const [technicalNotes, setTechnicalNotes] = useState('');
  const [furtherValidation, setFurtherValidation] = useState<string[]>([]);
  const [furtherValidationOther, setFurtherValidationOther] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [nextStepOwnerId, setNextStepOwnerId] = useState('');
  const [followUpAt, setFollowUpAt] = useState('');
  const [revisionReason, setRevisionReason] = useState('');
  const [revising, setRevising] = useState(false);

  const [dirty, setDirty] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [reminderNote, setReminderNote] = useState<string | null>(null);
  const [reminderError, setReminderError] = useState<string | null>(null);
  const [reminderBusy, setReminderBusy] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    Promise.all([loadInterviewDetail(id), loadInterviewScorecards(id)])
      .then(([iv, cards]) => {
        if (!alive) return;
        setInterview(iv);
        setScorecards(cards);
        const mine = cards
          .filter((c) => c.interviewerId === user?.id)
          .sort((a, b) => (b.revision ?? 1) - (a.revision ?? 1))[0];
        const defs = buildCriteriaDefs(iv.jdTechnicalCriteria);
        setCriteria(buildInitialCriteria(mine, defs));
        setOverallRating(mine?.overallRating ?? 0);
        setHrRecommendation(mine?.hrRecommendation ?? '');
        setTechnicalRecommendation(mine?.technicalRecommendation ?? '');
        setFinalDecision(!mine ? '' : mine.evaluationTemplate === 'SGH_V2'
          ? (FINAL_DECISIONS.includes(mine.finalDecision as typeof FINAL_DECISIONS[number]) ? mine.finalDecision ?? '' : '')
          : legacyRecommendationToDecision(mine.recommendation));
        setDecisionSummary(mine?.decisionSummary ?? '');
        setHrEvidence(mine?.hrEvidence ?? mine?.notes ?? '');
        setHrComments(mine?.hrComments ?? '');
        setTechnicalStrengths(mine?.strengths ?? '');
        setDevelopmentAreas(mine?.developmentAreas ?? mine?.concerns ?? '');
        setTechnicalNotes(mine?.technicalNotes ?? '');
        setFurtherValidation(mine?.furtherValidation ?? []);
        setFurtherValidationOther(mine?.furtherValidationOther ?? '');
        setNextStep(mine?.nextStep ?? '');
        setNextStepOwnerId(mine?.nextStepOwnerId ?? '');
        setFollowUpAt(mine?.followUpAt ? mine.followUpAt.slice(0, 10) : '');
        setDirty(false);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        const status = e instanceof ApiError ? e.statusCode : undefined;
        setLoadError({ status, message: e instanceof Error ? e.message : 'Could not load interview scorecard.' });
        setLoading(false);
      });
    return () => { alive = false; };
  }, [id, attempt, user?.id]);

  const mine = useMemo(
    () => scorecards.filter((c) => c.interviewerId === user?.id).sort((a, b) => (b.revision ?? 1) - (a.revision ?? 1))[0],
    [scorecards, user?.id],
  );
  const mySubmitted = isScorecardSubmitted(mine);
  const attendees = interview?.attendees ?? [];
  const submittedByUser = useMemo(() => new Set(scorecards.filter(isScorecardSubmitted).map((c) => c.interviewerId)), [scorecards]);
  const draftByUser = useMemo(() => new Set(scorecards.filter((c) => !isScorecardSubmitted(c)).map((c) => c.interviewerId)), [scorecards]);
  const isPanelMember = Boolean(mine) || attendees.some((a) => a.userId && a.userId === user?.id);
  const started = interview ? interview.status === 'Completed' || new Date(interview.scheduledStart).getTime() <= Date.now() : false;
  const editable = isPanelMember && (!mySubmitted || revising);

  const summary = useMemo(() => averageObservedRating(criteria), [criteria]);
  const criteriaDefs = useMemo(() => buildCriteriaDefs(interview?.jdTechnicalCriteria), [interview?.jdTechnicalCriteria]);
  const legacyRatings = useMemo(() => (mine?.ratings ?? []).filter((rating) => !criteriaDefs.some((def) => def.key === rating.criterionKey)), [criteriaDefs, mine?.ratings]);

  const requestedReturn = new URLSearchParams(location.search).get('returnTo');
  const safeReturn = interviewReturnTo(requestedReturn);
  const backHref = safeReturn ?? (interview?.applicationId
    ? `/applications/${encodeURIComponent(interview.applicationId)}`
    : '/my-interviews');
  const backLabel = safeReturn ? 'Back to previous page' : interview?.applicationId ? 'Back to application' : 'Back to My interviews';

  const handleBack = () => {
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    navigate(backHref);
  };

  const remindPendingPanel = async () => {
    if (!id || reminderBusy) return;
    setReminderBusy(true);
    setReminderNote(null);
    setReminderError(null);
    try {
      await sendScorecardReminder(id);
      setReminderNote('Scorecard reminder sent to pending interviewers.');
    } catch (error) {
      setReminderError(errorText(error));
    } finally {
      setReminderBusy(false);
    }
  };

  const updateCriterion = (key: string, patch: Partial<CriterionState>) => {
    setCriteria((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));
    setDirty(true);
  };

  const buildPayload = (status: 'Draft' | 'Submitted') => {
    const criteriaRatings: ScorecardCriterionRating[] = criteriaDefs.flatMap((def) => {
      const state = criteria[def.key];
      if (!state) return [];
      if (!state.notObserved && state.rating === null && !state.comment.trim()) return [];
      return [{
        criterionKey: def.key,
        criterionName: def.name,
        category: def.category,
        rating: state.notObserved ? null : state.rating,
        notObserved: state.notObserved,
        comment: state.comment.trim() || null,
      }];
    });
    return {
      overallRating: overallRating || 0,
      recommendation: decisionToRecommendation(finalDecision),
      notes: technicalNotes.trim() || hrEvidence.trim(),
      hrEvidence: hrEvidence.trim(),
      hrComments: hrComments.trim(),
      hrRecommendation: hrRecommendation || null,
      technicalRecommendation: technicalRecommendation || null,
      technicalNotes: technicalNotes.trim(),
      strengths: technicalStrengths.trim(),
      concerns: developmentAreas.trim(),
      developmentAreas: developmentAreas.trim(),
      finalDecision: finalDecision || null,
      furtherValidation,
      furtherValidationOther: furtherValidationOther.trim(),
      evaluationTemplate: 'SGH_V2',
      decisionSummary: decisionSummary.trim(),
      nextStep: nextStep.trim(),
      nextStepOwnerId: nextStepOwnerId || null,
      followUpAt: followUpAt ? `${followUpAt}T00:00:00.000Z` : null,
      ...(criteriaRatings.length > 0 ? { criteriaRatings } : {}),
      status,
    };
  };

  const handleSave = async (status: 'Draft' | 'Submitted', e?: FormEvent) => {
    e?.preventDefault();
    if (busy || !isPanelMember) return;
    const next: Record<string, string> = {};
    if (status === 'Submitted') {
      if (overallRating < 1 || overallRating > 5) {
        next.overallRating = 'Choose an overall rating from 1 to 5.';
      }
      if (!hrEvidence.trim()) next.hrEvidence = 'Add the HR evidence and examples from the interview.';
      if (!technicalNotes.trim()) next.technicalNotes = 'Add technical assessment notes before submitting.';
      if (!decisionSummary.trim()) next.decisionSummary = 'Explain the final decision.';
      if (!hrRecommendation) next.hrRecommendation = 'Choose the HR recommendation.';
      if (!technicalRecommendation) next.technicalRecommendation = 'Choose the technical recommendation.';
      if (!finalDecision) next.finalDecision = 'Choose the final decision.';
      if (criteriaDefs.some((def) => !criteria[def.key]?.notObserved && !criteria[def.key]?.rating)) {
        next.criteria = 'Rate each criterion or mark it Not observed.';
      }
      if (furtherValidation.includes('None') && furtherValidation.length > 1) {
        next.furtherValidation = 'Choose None or one or more validation steps.';
      } else if (furtherValidation.length === 0) {
        next.furtherValidation = 'Choose None or select any checks that are required.';
      }
      if (furtherValidation.includes('Other') && !furtherValidationOther.trim()) {
        next.furtherValidationOther = 'Describe the additional validation required.';
      }
      if (finalDecision === 'Select with conditions' || nextStep.trim() || nextStepOwnerId || followUpAt) {
        if (!nextStep.trim()) next.nextStep = 'Describe the next action.';
        if (!nextStepOwnerId) next.nextStepOwnerId = 'Choose an action owner from the interview panel.';
        if (!followUpAt) next.followUpAt = 'Set a target date for this action.';
      }
    }
    if (revising && revisionReason.trim().length < 3) {
      next.revisionReason = 'Explain why you are revising this scorecard (at least 3 characters).';
    }
    setErrs(next);
    if (Object.keys(next).length > 0) return;

    setBusy(true);
    setFormError(null);
    setStatusNotice(null);
    try {
      const body = buildPayload(status);
      if (revising) {
        const { status: _s, ...revBody } = body;
        await reviseScorecard(id, { ...revBody, reason: revisionReason.trim() });
        setRevising(false);
        setRevisionReason('');
        setStatusNotice('Scorecard revision submitted.');
      } else {
        await submitScorecard(id, body);
        setStatusNotice(status === 'Submitted' ? 'Scorecard submitted.' : 'Draft saved.');
      }
      setDirty(false);
      setAttempt((n) => n + 1);
    } catch (err) {
      setFormError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="rf2-file">
        <SkeletonV2 lines={8} label="Loading SGH interview evaluation…" />
      </div>
    );
  }
  if (loadError?.status === 403) {
    return (
      <div className="rf2-file">
        <ForbiddenStateV2
          title="Scorecard is not available"
          body={loadError.message}
          action={<Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to="/my-interviews">Back to My interviews</Link>}
        />
      </div>
    );
  }
  if (loadError || !interview) {
    return (
      <div className="rf2-file" role="alert">
        <EmptyStateV2
          title="Could not load interview scorecard"
          body={loadError?.message ?? 'Interview details could not be loaded.'}
          action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Try again</ButtonV2>}
        />
      </div>
    );
  }

  const isPreHireAssessment = interview.stageContext === 'Pre-Hire' || interview.interviewType === 'Assessment';
  const readiness = extractReadinessSummary(interview);
  const readinessBlocker = readinessFirstBlocker(readiness);
  const readinessNext = readinessNextActionLabel(readiness);
  const readinessIsOverdue = readinessOverdue(readiness);
  const profile = interview.candidateProfile ?? {};
  const hrInterviewers = attendees.filter((att) => /hr|human resources/i.test(`${att.role ?? ''} ${att.jobTitle ?? ''}`));
  const hiringManagers = attendees.filter((att) => /hiring manager|manager/i.test(`${att.role ?? ''} ${att.jobTitle ?? ''}`));
  const completedCriteria = criteriaDefs.filter((def) => criteria[def.key]?.notObserved || criteria[def.key]?.rating).length;
  const scorecardStatus = mySubmitted ? 'Submitted' : mine ? 'Draft saved' : 'Not started';
  const hrSummary = averageObservedRating(Object.fromEntries(criteriaDefs.filter((def) => def.section === 'HR').map((def) => [def.key, criteria[def.key] ?? { rating: null, notObserved: false, comment: '' }])));
  const technicalSummary = averageObservedRating(Object.fromEntries(criteriaDefs.filter((def) => def.section === 'TECHNICAL').map((def) => [def.key, criteria[def.key] ?? { rating: null, notObserved: false, comment: '' }])));

  const renderCriterionRow = (def: SghCriterionDef) => {
    const row = criteria[def.key] ?? { rating: null, notObserved: false, comment: '' };
    return (
      <div key={def.key} className="rf2-scorecard__criterion">
        <div className="rf2-scorecard__criterion-head">
          <div>
            <h3>{def.name}</h3>
            {def.description ? <p>{def.description}</p> : null}
          </div>
          <label className="rf2-scorecard__not-observed">
            <input
              type="checkbox"
              checked={row.notObserved}
              disabled={!editable}
              onChange={(e) => updateCriterion(def.key, { notObserved: e.target.checked, rating: e.target.checked ? null : row.rating })}
            />
            Not observed
          </label>
        </div>
        <fieldset className="rf2-scorecard__rating-field" aria-describedby={errs.criteria ? 'scorecard-criteria-error' : undefined}>
          <legend>Rating</legend>
          <div className="rf2-scorecard__rating-options" role="radiogroup" aria-label={def.name}>
            {RATING_SCALE.map((scale) => (
              <label key={scale.value} className="rf2-scorecard__rating-option" title={scale.label}>
                <input
                  type="radio"
                  name={`crit-${def.key}`}
                  value={scale.value}
                  aria-label={`${scale.value} — ${scale.label}`}
                  disabled={!editable || row.notObserved}
                  checked={!row.notObserved && row.rating === scale.value}
                  onChange={() => updateCriterion(def.key, { rating: scale.value, notObserved: false })}
                />
                <span>{scale.value}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <TextareaV2
          label={`Evidence / comments for ${def.name} (optional)`}
          rows={2}
          value={row.comment}
          disabled={!editable}
          onChange={(e) => updateCriterion(def.key, { comment: e.target.value })}
        />
      </div>
    );
  };

  return (
    <div className="rf2-file rf2-scorecard">
      <header className="rf2-scorecard__header">
        <button type="button" className="rf2-file__back rf2-link-btn" onClick={handleBack}>
          <ArrowLeft aria-hidden="true" /> {backLabel}
        </button>
        <div className="rf2-scorecard__hero">
          <div>
            <p className="rf2-scorecard__eyebrow">Saudi German Health · Interview evaluation</p>
            <h1 id="scorecard-page-title">{interview.candidateName ?? 'Candidate evaluation'}</h1>
            <p>{interview.positionTitle ?? 'Position not recorded'} · {interview.title}</p>
          </div>
          <div className="rf2-scorecard__hero-status">
            <StatusChip tone={isPreHireAssessment ? 'info' : 'neutral'} label={isPreHireAssessment ? 'Pre-hire assessment' : 'Interview evaluation'} />
            <StatusChip tone={mySubmitted ? 'success' : mine ? 'info' : 'neutral'} label={scorecardStatus} />
            {readinessIsOverdue ? <StatusChip tone="danger" label="Overdue" /> : null}
          </div>
        </div>
        <nav className="rf2-scorecard__jump-nav" aria-label="Evaluation sections">
          <a href="#candidate-summary">Candidate & role</a>
          <a href="#hr-evaluation">HR assessment</a>
          <a href="#technical-evaluation">Technical assessment</a>
          <a href="#technical-notes">Assessment notes</a>
          <a href="#interview-summary">Interview summary</a>
          <a href="#final-decision">Final decision</a>
          <a href="#sign-off">Sign-off</a>
        </nav>
      </header>

      <div className="rf2-scorecard__gate" role="status" data-submitted={mySubmitted}>
        <strong>{mySubmitted ? 'Your scorecard is submitted' : 'Scorecard required'}</strong>
        <span>
          {readinessBlocker
            ? readinessBlocker
            : readinessNext
              ? `Next action: ${readinessNext}`
              : mySubmitted
                ? 'Offer readiness also checks that all required panel evaluations are submitted.'
                : 'A submitted evaluation is required before the offer can move forward.'}
        </span>
      </div>

      <div className="rf2-scorecard__stack">
        <section id="candidate-summary" className="rf2-card rf2-scorecard__section" aria-labelledby="candidate-summary-heading">
          <div className="rf2-scorecard__section-heading">
            <span className="rf2-scorecard__section-number">A</span>
            <div><h2 id="candidate-summary-heading">Candidate & position information</h2><p>Profile details available to the interview panel.</p></div>
          </div>
          <dl className="rf2-scorecard__profile-grid">
            {[
              ['Candidate name', interview.candidateName],
              ['Position', interview.positionTitle],
              ['Department / specialty', interview.departmentName],
              ['Company / location', interview.branchName],
              ['Interview date', new Date(interview.scheduledStart).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: interview.timezone || undefined })],
              ['Job level / assessment stage', interview.stageContext ?? interview.interviewType],
              ['HR interviewer', hrInterviewers.map((att) => att.displayName ?? att.userName ?? att.name).filter(Boolean).join(', ') || 'Not assigned by role'],
              ['Hiring manager', hiringManagers.map((att) => att.displayName ?? att.userName ?? att.name).filter(Boolean).join(', ') || 'Not assigned by role'],
              ['Nationality', profile.nationality],
              ['Current location', profile.location],
              ['Total experience', profile.totalExperienceYears == null ? null : `${profile.totalExperienceYears} years`],
              ['Relevant experience', profile.relevantExperience],
              ['Current / last employer', profile.currentEmployer],
              ['Current / last job title', profile.currentJobTitle],
              ['Educational qualification', profile.education],
              ['Professional certification / license', profile.certifications?.join(', ')],
              ['Systems & software used', profile.systemsAndSoftware?.join(', ')],
              ['Languages', profile.languages?.join(', ')],
              ['Availability to join', profile.availability],
              ['Notice period', profile.noticePeriodDays == null ? null : `${profile.noticePeriodDays} days`],
              ['Current / last salary', 'Restricted to authorized recruiting roles'],
              ['Expected salary', 'Restricted to authorized recruiting roles'],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value || <span className="rf2-scorecard__missing">Not recorded</span>}</dd>
              </div>
            ))}
          </dl>
          <p className="rf2-scorecard__privacy-note">Salary and contact details remain restricted by the recruiting data access policy. Candidate information shows “Not recorded” when the profile or screening record has no value.</p>
        </section>

        {!isPanelMember ? (
          <section className="rf2-card rf2-scorecard__section" role="status">
            <p>Only assigned interviewers can submit or revise this evaluation. You can review the submitted panel assessments below.</p>
          </section>
        ) : (
          <form className="rf2-scorecard__stack" onSubmit={(e) => void handleSave('Submitted', e)} noValidate>
            <section id="hr-evaluation" className="rf2-card rf2-scorecard__section" aria-labelledby="hr-eval-h">
              <div className="rf2-scorecard__section-heading">
                <span className="rf2-scorecard__section-number">B</span>
                <div><h2 id="hr-eval-h">HR interview — core competencies</h2><p>Rate the observed behavior and add examples from the interview.</p></div>
                <StatusChip tone="info" label={`${criteriaDefs.filter((c) => c.section === 'HR' && (criteria[c.key]?.rating || criteria[c.key]?.notObserved)).length}/7 complete`} />
              </div>
              <RatingScale />
              <div className="rf2-scorecard__criteria-list">
                {criteriaDefs.filter((c) => c.section === 'HR').map(renderCriterionRow)}
              </div>
              <div className="rf2-scorecard__fields">
                <TextareaV2 label="HR evidence / examples" required rows={3} value={hrEvidence} disabled={!editable} onChange={(e) => { setHrEvidence(e.target.value); setDirty(true); }} error={errs.hrEvidence} />
                <TextareaV2 label="HR comments / key concerns" rows={3} value={hrComments} disabled={!editable} onChange={(e) => { setHrComments(e.target.value); setDirty(true); }} error={errs.hrComments} />
                <SelectV2 label="HR recommendation" required value={hrRecommendation} disabled={!editable} onChange={(e) => { setHrRecommendation(e.target.value); setDirty(true); }} error={errs.hrRecommendation}>
                  <option value="">Choose HR recommendation</option>
                  {HR_RECOMMENDATIONS.map((value) => <option key={value} value={value}>{value}</option>)}
                </SelectV2>
              </div>
            </section>

            <section id="technical-evaluation" className="rf2-card rf2-scorecard__section" aria-labelledby="tech-eval-h">
              <div className="rf2-scorecard__section-heading">
                <span className="rf2-scorecard__section-number">C</span>
                <div><h2 id="tech-eval-h">Technical / functional evaluation</h2><p>Assess role-specific knowledge, work samples, and practical capability.</p></div>
                <StatusChip tone="info" label={`${criteriaDefs.filter((c) => c.section === 'TECHNICAL' && (criteria[c.key]?.rating || criteria[c.key]?.notObserved)).length}/${criteriaDefs.length - 7} complete`} />
              </div>
              <RatingScale />
              <div className="rf2-scorecard__criteria-list">
                {criteriaDefs.filter((c) => c.section === 'TECHNICAL').map(renderCriterionRow)}
              </div>
              <p className="rf2-scorecard__average" data-testid="observed-average">
                Overall observed rating average: {summary.avg === null ? 'Not rated' : `${summary.avg} / 5`} · {summary.observedCount} rated · {summary.notObservedCount} marked Not observed
              </p>
              <div className="rf2-scorecard__fields">
                <SelectV2 label="Technical / hiring manager recommendation" required value={technicalRecommendation} disabled={!editable} onChange={(e) => { setTechnicalRecommendation(e.target.value); setDirty(true); }} error={errs.technicalRecommendation}>
                  <option value="">Choose assessment recommendation</option>
                  {HR_RECOMMENDATIONS.map((value) => <option key={value} value={value}>{value}</option>)}
                </SelectV2>
              </div>
            </section>

            <section id="technical-notes" className="rf2-card rf2-scorecard__section" aria-labelledby="technical-notes-h">
              <div className="rf2-scorecard__section-heading">
                <span className="rf2-scorecard__section-number">D</span>
                <div><h2 id="technical-notes-h">Technical assessment notes</h2><p>Summarize the practical assessment, strengths, and development needs.</p></div>
              </div>
              <div className="rf2-scorecard__fields">
                <TextareaV2 label="Technical strengths / case outcome" rows={3} value={technicalStrengths} disabled={!editable} onChange={(e) => { setTechnicalStrengths(e.target.value); setDirty(true); }} />
                <TextareaV2 label="Development areas / gaps" rows={3} value={developmentAreas} disabled={!editable} onChange={(e) => { setDevelopmentAreas(e.target.value); setDirty(true); }} />
                <TextareaV2 label="Technical assessment notes" required rows={3} value={technicalNotes} disabled={!editable} onChange={(e) => { setTechnicalNotes(e.target.value); setDirty(true); }} error={errs.technicalNotes} />
              </div>
            </section>

            <section id="interview-summary" className="rf2-card rf2-scorecard__section" aria-labelledby="interview-summary-h">
              <div className="rf2-scorecard__section-heading">
                <span className="rf2-scorecard__section-number">E</span>
                <div><h2 id="interview-summary-h">Interview summary</h2><p>A concise HR and technical view for the final hiring decision.</p></div>
              </div>
              <div className="rf2-scorecard__summary-grid">
                <article>
                  <h3>HR assessment</h3>
                  <p><strong>{hrRecommendation || 'Recommendation not selected'}</strong></p>
                  <p>{hrSummary.avg === null ? 'No HR criteria rated' : `Average ${hrSummary.avg} / 5 · ${hrSummary.observedCount} rated · ${hrSummary.notObservedCount} not observed`}</p>
                  <p>{hrEvidence.trim() || 'HR evidence has not been added yet.'}</p>
                  {hrComments.trim() ? <p className="rf2-scorecard__summary-muted">Key concerns: {hrComments}</p> : null}
                </article>
                <article>
                  <h3>Technical / hiring manager assessment</h3>
                  <p><strong>{technicalRecommendation || 'Recommendation not selected'}</strong></p>
                  <p>{technicalSummary.avg === null ? 'No technical criteria rated' : `Average ${technicalSummary.avg} / 5 · ${technicalSummary.observedCount} rated · ${technicalSummary.notObservedCount} not observed`}</p>
                  <p>{technicalNotes.trim() || 'Technical assessment notes have not been added yet.'}</p>
                </article>
              </div>
            </section>

            <section id="final-decision" className="rf2-card rf2-scorecard__section" aria-labelledby="final-decision-h">
              <div className="rf2-scorecard__section-heading">
                <span className="rf2-scorecard__section-number">F</span>
                <div><h2 id="final-decision-h">Overall decision & next action</h2><p>Record the decision, rationale, validation needed, and accountable owner.</p></div>
              </div>
              <div className="rf2-scorecard__fields">
                <div className="rf2-scorecard__overall-scale"><RatingScale /></div>
                <fieldset className="rf2-scorecard__overall-rating" aria-describedby={errs.overallRating ? 'sgh-rating-err' : undefined}>
                  <legend>Overall rating <span aria-hidden="true">*</span></legend>
                  <div className="rf2-scorecard__rating-options">
                    {RATING_SCALE.map((scale) => <label key={scale.value} className="rf2-scorecard__rating-option" title={scale.label}>
                      <input type="radio" name="overall-rating" value={scale.value} disabled={!editable} checked={overallRating === scale.value} onChange={() => { setOverallRating(scale.value); setDirty(true); }} />
                      <span>{scale.value}</span>
                    </label>)}
                  </div>
                  {errs.overallRating ? <p id="sgh-rating-err" className="rf2-field__msg rf2-field__msg--error" role="alert">{errs.overallRating}</p> : null}
                </fieldset>
                <SelectV2 label="Final recommendation" required value={finalDecision} disabled={!editable} onChange={(e) => { setFinalDecision(e.target.value); setDirty(true); }} error={errs.finalDecision}>
                  <option value="">Choose final decision</option>
                  {FINAL_DECISIONS.map((value) => <option key={value} value={value}>{value}</option>)}
                </SelectV2>
                <TextareaV2 label="Decision rationale" required rows={3} value={decisionSummary} disabled={!editable} onChange={(e) => { setDecisionSummary(e.target.value); setDirty(true); }} error={errs.decisionSummary} />
              </div>
              <fieldset className="rf2-scorecard__validation" aria-describedby={errs.furtherValidation ? 'validation-error' : undefined}>
                <legend>Further validation</legend>
                <div className="rf2-scorecard__validation-options">
                  {VALIDATION_OPTIONS.map((option) => <label key={option}>
                    <input type="checkbox" disabled={!editable} checked={furtherValidation.includes(option)} onChange={(e) => {
                      setFurtherValidation((prev) => option === 'None'
                        ? e.target.checked ? ['None'] : []
                        : e.target.checked ? [...prev.filter((item) => item !== 'None'), option] : prev.filter((item) => item !== option));
                      setDirty(true);
                    }} />
                    {option}
                  </label>)}
                </div>
                {furtherValidation.includes('Other') ? <InputV2 label="Other validation details" required value={furtherValidationOther} disabled={!editable} onChange={(e) => { setFurtherValidationOther(e.target.value); setDirty(true); }} error={errs.furtherValidationOther} /> : null}
                {errs.furtherValidation ? <p id="validation-error" className="rf2-field__msg rf2-field__msg--error" role="alert">{errs.furtherValidation}</p> : null}
              </fieldset>
              <div className="rf2-scorecard__fields rf2-scorecard__next-action">
                <InputV2 label="Next action" placeholder="e.g. Complete reference check" value={nextStep} disabled={!editable} onChange={(e) => { setNextStep(e.target.value); setDirty(true); }} error={errs.nextStep} />
                <SelectV2 label="Action owner" value={nextStepOwnerId} disabled={!editable} onChange={(e) => { setNextStepOwnerId(e.target.value); setDirty(true); }} error={errs.nextStepOwnerId}>
                  <option value="">Select an owner</option>
                  {attendees.filter((att) => att.userId).map((att) => <option key={att.userId} value={att.userId!}>{att.displayName ?? att.userName ?? att.name ?? 'Interviewer'}{att.role ? ` · ${att.role}` : ''}</option>)}
                </SelectV2>
                <InputV2 label="Target date" type="date" value={followUpAt} disabled={!editable} onChange={(e) => { setFollowUpAt(e.target.value); setDirty(true); }} error={errs.followUpAt} />
              </div>
            </section>

            {revising ? <section className="rf2-card rf2-scorecard__section"><TextareaV2 label="Reason for revising" required rows={2} value={revisionReason} onChange={(e) => { setRevisionReason(e.target.value); setDirty(true); }} error={errs.revisionReason} /></section> : null}
            {legacyRatings.length > 0 ? <section className="rf2-card rf2-scorecard__section" aria-labelledby="legacy-rating-heading">
              <h2 id="legacy-rating-heading">Earlier scorecard criteria</h2><p>These ratings were saved on an earlier form and are preserved for reference.</p>
              <ul>{legacyRatings.map((rating) => <li key={rating.criterionKey}>{rating.criterionName}: {rating.notObserved ? 'Not observed' : `${rating.rating ?? 'No rating'} / 5`}{rating.comment ? ` · ${rating.comment}` : ''}</li>)}</ul>
            </section> : null}

            {errs.criteria ? <p id="scorecard-criteria-error" className="rf2-field__msg rf2-field__msg--error" role="alert">{errs.criteria}</p> : null}
            {!started && !mySubmitted ? <p className="rf2-scorecard__notice">This interview has not started. You can save a draft now and submit after it begins.</p> : null}
            {statusNotice ? <p className="rf2-inline-note" role="status">{statusNotice}</p> : null}
            {formError ? <p className="rf2-drawer-form__error" role="alert">{formError}</p> : null}
            <div className="rf2-scorecard__actions">
              {editable ? <>
                {!revising ? <ButtonV2 type="button" kind="secondary" disabled={busy} onClick={() => void handleSave('Draft')}>Save draft</ButtonV2> : null}
                <ButtonV2 type="submit" loading={busy} disabled={!started && !revising}>{revising ? 'Submit revision' : 'Submit evaluation'}</ButtonV2>
              </> : mySubmitted ? <ButtonV2 type="button" kind="secondary" onClick={() => setRevising(true)}>Revise with a reason</ButtonV2> : null}
              <ButtonV2 type="button" kind="tertiary" onClick={handleBack}>Back</ButtonV2>
              <span>{completedCriteria} / {criteriaDefs.length} criteria complete</span>
            </div>
          </form>
        )}

        {scorecards.filter((c) => c.id !== mine?.id).length > 0 ? (
          <section className="rf2-card rf2-scorecard__section" aria-labelledby="other-cards-h">
            <div className="rf2-scorecard__section-heading"><div><h2 id="other-cards-h">Other panel assessments</h2><p>Compare each reviewer’s submitted recommendation and evidence.</p></div></div>
            <div className="rf2-scorecard__panel-grid">
              {scorecards.filter((c) => c.id !== mine?.id).map((card) => (
                <article key={card.id} className="rf2-scorecard__panel-card">
                  <header><strong>{card.interviewerName ?? 'Interviewer'}</strong><StatusChip tone={isScorecardSubmitted(card) ? 'success' : 'neutral'} label={isScorecardSubmitted(card) ? 'Submitted' : 'Draft'} /></header>
                  <p>{card.overallRating > 0 ? `${card.overallRating} / 5` : 'Overall rating pending'} · {card.finalDecision ?? (card.evaluationTemplate === 'SGH_V2' ? 'Decision pending' : card.recommendation)}</p>
                  {card.hrRecommendation ? <p>HR assessment: {card.hrRecommendation}</p> : null}
                  {card.technicalRecommendation ? <p>Technical assessment: {card.technicalRecommendation}</p> : null}
                  {card.decisionSummary ? <p>{card.decisionSummary}</p> : null}
                  {card.hrEvidence ? <p>{card.hrEvidence}</p> : card.notes ? <p>{card.notes}</p> : null}
                </article>
              ))}
            </div>
          </section>
        ) : null}

        <section id="sign-off" className="rf2-card rf2-scorecard__section" aria-labelledby="panel-progress-h">
          <div className="rf2-scorecard__section-heading">
            <span className="rf2-scorecard__section-number">G</span>
            <div><h2 id="panel-progress-h">Sign-off & panel progress</h2><p>Each submitted scorecard is electronically signed by the reviewer account and timestamp.</p></div>
            {!isPanelMember && attendees.some((att) => att.userId && !submittedByUser.has(att.userId))
              ? <ButtonV2 kind="secondary" disabled={reminderBusy} onClick={() => void remindPendingPanel()}>{reminderBusy ? 'Sending reminder…' : 'Remind pending interviewers'}</ButtonV2>
              : null}
          </div>
          {reminderNote ? <p className="rf2-inline-note" role="status">{reminderNote}</p> : null}
          {reminderError ? <p className="rf2-drawer-form__error" role="alert">{reminderError}</p> : null}
          <ul className="rf2-scorecard__signoff-list" aria-label="Panel sign-off status">
            {attendees.length === 0 ? <li>No assigned interviewers are recorded.</li> : attendees.map((att, idx) => {
              const name = att.displayName ?? att.userName ?? att.name ?? 'Interviewer';
              const uid = att.userId ?? '';
              const statusLabel = uid && submittedByUser.has(uid) ? 'Submitted' : uid && draftByUser.has(uid) ? 'Draft saved' : 'Pending';
              const card = scorecards.filter((item) => item.interviewerId === uid).sort((a, b) => (b.revision ?? 1) - (a.revision ?? 1))[0];
              return <li key={uid || idx}>
                <div><strong>{name}</strong><span>{att.role ?? att.jobTitle ?? 'Interviewer'}</span></div>
                <StatusChip tone={statusLabel === 'Submitted' ? 'success' : statusLabel === 'Draft saved' ? 'info' : 'neutral'} label={statusLabel} />
                {card?.submittedAt && isScorecardSubmitted(card) ? <time dateTime={card.submittedAt}>{new Date(card.submittedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</time> : null}
              </li>;
            })}
          </ul>
          <p className="rf2-scorecard__privacy-note">A digital submission record is used in place of a handwritten signature. An approver is listed here only when assigned to the interview panel.</p>
        </section>
      </div>

      <DiscardChangesDialog
        open={discardOpen}
        onKeepEditing={() => setDiscardOpen(false)}
        onDiscard={() => {
          setDiscardOpen(false);
          setDirty(false);
          navigate(backHref);
        }}
      />
    </div>
  );
}
