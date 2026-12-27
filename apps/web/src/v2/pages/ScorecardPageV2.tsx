import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  FileText,
  Lock,
  MapPin,
  RotateCw,
  Send,
  Star,
} from 'lucide-react';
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
import { getInitials } from '../userIdentity';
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

const STEP_SECTIONS = [
  { id: 'candidate-summary', num: '01', label: 'Candidate & role' },
  { id: 'hr-evaluation', num: '02', label: 'HR assessment' },
  { id: 'technical-evaluation', num: '03', label: 'Technical assessment' },
  { id: 'technical-notes', num: '04', label: 'Assessment notes' },
  { id: 'interview-summary', num: '05', label: 'Interview summary' },
  { id: 'final-decision', num: '06', label: 'Final decision' },
  { id: 'sign-off', num: '07', label: 'Sign-off' },
] as const;

function RatingScale() {
  return (
    <ol className="rf2-scorecard__scale" aria-label="Rating scale">
      {RATING_SCALE.map(({ value, label }) => (
        <li key={value}>
          <strong>{value}</strong>
          <span>{label}</span>
        </li>
      ))}
    </ol>
  );
}

function recommendationTone(value: string): 'success' | 'info' | 'warning' | 'danger' | 'neutral' {
  if (!value) return 'neutral';
  if (value === 'Recommend' || value === 'Select') return 'success';
  if (value === 'Recommend with reservations' || value === 'Select with conditions') return 'info';
  if (value === 'Hold' || value === 'On hold') return 'warning';
  if (value === 'Do not recommend' || value === 'Reject') return 'danger';
  return 'neutral';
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

function StarRatingGroup({
  name,
  value,
  disabled,
  size = 'md',
  groupAriaLabel,
  describedBy,
  labelMode = 'detailed',
  onChange,
}: {
  name: string;
  value: number | null;
  disabled: boolean;
  size?: 'md' | 'lg';
  groupAriaLabel?: string;
  describedBy?: string;
  labelMode?: 'detailed' | 'numeric';
  onChange: (next: number) => void;
}) {
  const [hoverValue, setHoverValue] = useState<number | null>(null);
  const activeValue = hoverValue ?? value ?? 0;

  return (
    <div
      className={`rf2-scorecard__stars rf2-scorecard__stars--${size}`}
      role={groupAriaLabel ? 'radiogroup' : undefined}
      aria-label={groupAriaLabel}
      aria-describedby={describedBy}
      onMouseLeave={() => setHoverValue(null)}
    >
      {RATING_SCALE.map((scale) => {
        const filled = activeValue >= scale.value;
        const checked = value === scale.value;
        const iconSize = size === 'lg' ? 24 : 20;
        return (
          <label
            key={scale.value}
            className="rf2-scorecard__star-option"
            data-filled={filled}
            data-checked={checked}
            title={`${scale.value} — ${scale.label}`}
            onMouseEnter={() => { if (!disabled) setHoverValue(scale.value); }}
          >
            <input
              type="radio"
              name={name}
              value={scale.value}
              aria-label={labelMode === 'numeric' ? String(scale.value) : `${scale.value} — ${scale.label}`}
              disabled={disabled}
              checked={checked}
              onChange={() => onChange(scale.value)}
            />
            <Star size={iconSize} strokeWidth={1.75} aria-hidden="true" />
            <span className="rf2-visually-hidden">{scale.value}</span>
          </label>
        );
      })}
    </div>
  );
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

  const [activeStep, setActiveStep] = useState<string>(STEP_SECTIONS[0].id);
  const clickLockRef = useRef<number>(0);
  const actionBarRef = useRef<HTMLDivElement>(null);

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

  // Keep 01-07 step tab bar synced with the section visible in the viewport.
  useEffect(() => {
    if (loading || !interview || typeof IntersectionObserver === 'undefined') return undefined;
    const elements = STEP_SECTIONS
      .map((s) => document.getElementById(s.id))
      .filter((el): el is HTMLElement => Boolean(el));
    if (elements.length === 0) return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        if (Date.now() < clickLockRef.current) return;
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        const topId = visible[0]?.target.id;
        if (topId) setActiveStep(topId);
      },
      { rootMargin: '-18% 0px -65% 0px', threshold: [0, 0.25] },
    );

    for (const el of elements) observer.observe(el);
    return () => observer.disconnect();
  }, [loading, interview]);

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

  // The shell floating button is outside this page; measure the actual responsive
  // action bar rather than assuming a fixed height when its controls wrap.
  useEffect(() => {
    const bar = actionBarRef.current;
    if (!bar) return undefined;
    const documentRoot = document.documentElement;
    const variable = '--rf2-scorecard-footer-height';
    const update = () => {
      documentRoot.style.setProperty(variable, `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    };
    update();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(update);
    observer?.observe(bar);
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
      documentRoot.style.removeProperty(variable);
    };
  }, [loading, isPanelMember, revising]);

  const summary = useMemo(() => averageObservedRating(criteria), [criteria]);
  const criteriaDefs = useMemo(() => buildCriteriaDefs(interview?.jdTechnicalCriteria), [interview?.jdTechnicalCriteria]);
  const hrDefs = useMemo(() => criteriaDefs.filter((c) => c.section === 'HR'), [criteriaDefs]);
  const techDefs = useMemo(() => criteriaDefs.filter((c) => c.section === 'TECHNICAL'), [criteriaDefs]);
  const legacyRatings = useMemo(() => (mine?.ratings ?? []).filter((rating) => !criteriaDefs.some((def) => def.key === rating.criterionKey)), [criteriaDefs, mine?.ratings]);

  const requestedReturn = new URLSearchParams(location.search).get('returnTo');
  const safeReturn = interviewReturnTo(requestedReturn);
  const backHref = safeReturn ?? (interview?.applicationId
    ? `/applications/${encodeURIComponent(interview.applicationId)}`
    : '/my-interviews');
  const backLabel = safeReturn ? 'Back to previous page' : interview?.applicationId ? 'Back to application' : 'Back to interviews';

  const handleBack = () => {
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    navigate(backHref);
  };

  const handleStepClick = (sectionId: string) => {
    setActiveStep(sectionId);
    clickLockRef.current = Date.now() + 700;
    const target = document.getElementById(sectionId);
    if (!target) return;
    // The two-row workspace navigation is taller than the previous sidebar header.
    // Measure it at the point of navigation so responsive wrapping cannot hide the heading.
    const headerHeight = document.querySelector('.rf2-shell__header')?.getBoundingClientRect().height ?? 0;
    if (headerHeight > 0) {
      target.style.scrollMarginTop = `${Math.ceil(headerHeight) + 12}px`;
    }
    const prefersReduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'start' });
    }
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
  const isCriterionComplete = (key: string) => Boolean(criteria[key]?.notObserved || criteria[key]?.rating);
  const hrCompleted = hrDefs.filter((c) => isCriterionComplete(c.key)).length;
  const techCompleted = techDefs.filter((c) => isCriterionComplete(c.key)).length;
  const completedCriteria = hrCompleted + techCompleted;
  const totalCriteria = criteriaDefs.length;
  const scorecardStatus = mySubmitted ? 'Submitted' : mine ? 'Draft saved' : 'Not started';
  const hrSummary = averageObservedRating(Object.fromEntries(hrDefs.map((def) => [def.key, criteria[def.key] ?? { rating: null, notObserved: false, comment: '' }])));
  const technicalSummary = averageObservedRating(Object.fromEntries(techDefs.map((def) => [def.key, criteria[def.key] ?? { rating: null, notObserved: false, comment: '' }])));
  const formattedInterviewDate = new Date(interview.scheduledStart).toLocaleString('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: interview.timezone || undefined,
  });

  const stepDoneMap: Record<string, boolean> = {
    'hr-evaluation': hrDefs.length > 0 && hrCompleted === hrDefs.length,
    'technical-evaluation': techDefs.length > 0 && techCompleted === techDefs.length,
    'technical-notes': Boolean(technicalNotes.trim()),
    'final-decision': Boolean(overallRating >= 1 && finalDecision && decisionSummary.trim()),
    'sign-off': mySubmitted,
  };

  const visibleSteps = isPanelMember
    ? STEP_SECTIONS
    : STEP_SECTIONS.filter((s) => s.id === 'candidate-summary' || s.id === 'sign-off');

  const renderCriterionRow = (def: SghCriterionDef) => {
    const row = criteria[def.key] ?? { rating: null, notObserved: false, comment: '' };
    return (
      <div key={def.key} className="rf2-scorecard__row">
        <div className="rf2-scorecard__row-info">
          <h3>{def.name}</h3>
          {def.description ? <p>{def.description}</p> : null}
        </div>
        <div className="rf2-scorecard__row-rating">
          <StarRatingGroup
            name={`crit-${def.key}`}
            value={row.notObserved ? null : row.rating}
            disabled={!editable || row.notObserved}
            groupAriaLabel={def.name}
            describedBy={errs.criteria ? 'scorecard-criteria-error' : undefined}
            onChange={(val) => updateCriterion(def.key, { rating: val, notObserved: false })}
          />
          <span className="rf2-scorecard__rating-divider" aria-hidden="true" />
          <label className="rf2-scorecard__not-observed">
            <input
              type="checkbox"
              checked={row.notObserved}
              disabled={!editable}
              onChange={(e) => updateCriterion(def.key, { notObserved: e.target.checked, rating: e.target.checked ? null : row.rating })}
            />
            <span>Not observed</span>
          </label>
        </div>
        <div className="rf2-scorecard__row-comment">
          <input
            type="text"
            className="rf2-scorecard__comment-input"
            aria-label={`Evidence / comments for ${def.name} (optional)`}
            placeholder="Add an observation or example..."
            value={row.comment}
            disabled={!editable}
            onChange={(e) => updateCriterion(def.key, { comment: e.target.value })}
          />
        </div>
      </div>
    );
  };

  const infoEntries: Array<{ label: string; value: string | null | undefined; restricted?: boolean }> = [
    { label: 'Candidate name', value: interview.candidateName },
    { label: 'Position', value: interview.positionTitle },
    { label: 'Department / specialty', value: interview.departmentName },
    { label: 'Company / location', value: interview.branchName },
    { label: 'Interview date', value: formattedInterviewDate },
    { label: 'Job level / assessment stage', value: interview.stageContext ?? interview.interviewType },
    { label: 'HR interviewer', value: hrInterviewers.map((att) => att.displayName ?? att.userName ?? att.name).filter(Boolean).join(', ') || 'Not assigned by role' },
    { label: 'Hiring manager', value: hiringManagers.map((att) => att.displayName ?? att.userName ?? att.name).filter(Boolean).join(', ') || 'Not assigned by role' },
    { label: 'Current location', value: profile.location },
    { label: 'Total experience', value: profile.totalExperienceYears == null ? null : `${profile.totalExperienceYears} years` },
    { label: 'Relevant experience', value: profile.relevantExperience },
    { label: 'Nationality', value: profile.nationality },
    { label: 'Current / last employer', value: profile.currentEmployer },
    { label: 'Current / last job title', value: profile.currentJobTitle },
    { label: 'Educational qualification', value: profile.education },
    { label: 'Professional certification / license', value: profile.certifications?.join(', ') },
    { label: 'Systems & software used', value: profile.systemsAndSoftware?.join(', ') },
    { label: 'Languages', value: profile.languages?.join(', ') },
    { label: 'Availability to join', value: profile.availability },
    { label: 'Notice period', value: profile.noticePeriodDays == null ? null : `${profile.noticePeriodDays} days` },
    { label: 'Current / last salary', value: 'Restricted to authorized recruiting roles', restricted: true },
    { label: 'Expected salary', value: 'Restricted to authorized recruiting roles', restricted: true },
  ];

  return (
    <div className="rf2-file rf2-scorecard">
      <button type="button" className="rf2-file__back rf2-scorecard__back" onClick={handleBack}>
        <ArrowLeft size={16} aria-hidden="true" />
        <span>{backLabel}</span>
      </button>

      <header className="rf2-scorecard__hero-card">
        <div className="rf2-scorecard__hero">
          <svg
            className="rf2-scorecard__hero-wave"
            viewBox="0 0 600 220"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path d="M40 220 C 160 120, 260 210, 390 95 C 470 25, 535 110, 620 20" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.22" />
            <path d="M70 230 C 190 135, 290 220, 420 110 C 500 40, 560 125, 640 40" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.16" />
            <path d="M100 240 C 220 150, 315 230, 445 125 C 520 55, 580 140, 650 55" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.12" />
            <path d="M10 210 C 140 95, 250 185, 375 75 C 455 5, 520 90, 600 5" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.20" />
            <path d="M-20 205 C 120 80, 240 175, 360 65 C 445 -10, 515 80, 610 -5" fill="none" stroke="currentColor" strokeWidth="0.9" opacity="0.12" />
          </svg>

          <div className="rf2-scorecard__hero-main">
            <p className="rf2-scorecard__eyebrow">
              Saudi German Health / Interview evaluation
            </p>
            <div className="rf2-scorecard__title-row">
              <h1 id="scorecard-page-title">{interview.candidateName ?? 'Candidate evaluation'}</h1>
              {isPreHireAssessment ? (
                <span className="rf2-scorecard__hero-pill" data-tone="info">
                  <FileText size={13} aria-hidden="true" />
                  <span>Pre-hire assessment</span>
                </span>
              ) : null}
              <span
                className="rf2-scorecard__hero-pill"
                data-tone={mySubmitted ? 'success' : mine ? 'info' : 'neutral'}
              >
                {mySubmitted ? <CheckCircle2 size={13} aria-hidden="true" /> : <Clock size={13} aria-hidden="true" />}
                <span>{scorecardStatus}</span>
              </span>
              {readinessIsOverdue ? (
                <span className="rf2-scorecard__hero-pill" data-tone="danger">
                  <AlertTriangle size={13} aria-hidden="true" />
                  <span>Overdue</span>
                </span>
              ) : null}
            </div>
            <p className="rf2-scorecard__hero-role">{interview.positionTitle ?? 'Position not recorded'}</p>
            <div className="rf2-scorecard__hero-meta">
              <span>
                <FileText size={14} aria-hidden="true" />
                {interview.title || interview.stageContext || interview.interviewType || 'Interview'}
              </span>
              <span className="rf2-scorecard__meta-sep" aria-hidden="true">|</span>
              <span>
                <Calendar size={14} aria-hidden="true" />
                {formattedInterviewDate}
              </span>
              {interview.branchName ? (
                <>
                  <span className="rf2-scorecard__meta-sep" aria-hidden="true">|</span>
                  <span>
                    <MapPin size={14} aria-hidden="true" />
                    {interview.branchName}
                  </span>
                </>
              ) : null}
            </div>
          </div>

          <div className="rf2-scorecard__progress-card" aria-label="Evaluation progress">
            <p className="rf2-scorecard__progress-label">Evaluation progress</p>
            <p className="rf2-scorecard__progress-count">
              <strong>{completedCriteria} / {totalCriteria}</strong>
              <span>criteria complete</span>
            </p>
            <div
              className="rf2-scorecard__progress-segments"
              role="progressbar"
              aria-valuenow={completedCriteria}
              aria-valuemin={0}
              aria-valuemax={totalCriteria}
              aria-label={`${completedCriteria} of ${totalCriteria} criteria complete`}
            >
              {criteriaDefs.map((def) => (
                <span
                  key={def.key}
                  className="rf2-scorecard__progress-seg"
                  data-done={isCriterionComplete(def.key)}
                />
              ))}
            </div>
            <div className="rf2-scorecard__progress-breakdown">
              <div>
                <span>HR assessment</span>
                <strong>{hrCompleted} / {hrDefs.length}</strong>
              </div>
              <div>
                <span>Technical assessment</span>
                <strong>{techCompleted} / {techDefs.length}</strong>
              </div>
            </div>
          </div>
        </div>

        <nav className="rf2-scorecard__step-nav" aria-label="Evaluation sections">
          {visibleSteps.map((step) => {
            const isActive = activeStep === step.id;
            const isDone = Boolean(stepDoneMap[step.id]);
            return (
              <a
                key={step.id}
                href={`#${step.id}`}
                className="rf2-scorecard__step-link"
                aria-current={isActive ? 'step' : undefined}
                data-active={isActive}
                data-done={isDone}
                onClick={(e) => {
                  e.preventDefault();
                  handleStepClick(step.id);
                }}
              >
                <span className="rf2-scorecard__step-num">{step.num}</span>
                <span>{step.label}</span>
              </a>
            );
          })}
        </nav>
      </header>

      <div className="rf2-scorecard__gate" role="status" data-submitted={mySubmitted}>
        {mySubmitted ? <CheckCircle2 size={18} aria-hidden="true" /> : <AlertTriangle size={18} aria-hidden="true" />}
        <div>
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
      </div>

      <div className="rf2-scorecard__stack">
        <section id="candidate-summary" className="rf2-scorecard__section" aria-labelledby="candidate-summary-heading">
          <div className="rf2-scorecard__section-heading">
            <span className="rf2-scorecard__section-number" aria-hidden="true">01</span>
            <div>
              <h2 id="candidate-summary-heading">Candidate & position information</h2>
              <p>Profile details available to the interview panel.</p>
            </div>
          </div>
          <dl className="rf2-scorecard__profile-grid">
            {infoEntries.map(({ label, value, restricted }) => (
              <div key={label} className={restricted ? 'rf2-scorecard__profile-item--restricted' : undefined}>
                <dt>{label}</dt>
                <dd>
                  {restricted ? (
                    <span className="rf2-scorecard__restricted">
                      <Lock size={13} aria-hidden="true" />
                      <span>{value}</span>
                    </span>
                  ) : value ? (
                    value
                  ) : (
                    <span className="rf2-scorecard__missing">Not recorded</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <p className="rf2-scorecard__info-bar">
            <Lock size={14} aria-hidden="true" />
            <span>Salary and contact details are restricted by recruiting data access policy. &ldquo;Not recorded&rdquo; means the profile or screening record has no value.</span>
          </p>
        </section>

        {!isPanelMember ? (
          <section className="rf2-scorecard__section" role="status">
            <p className="rf2-scorecard__readonly-copy">Only assigned interviewers can submit or revise this evaluation. You can review the submitted panel assessments below.</p>
          </section>
        ) : (
          <form className="rf2-scorecard__stack" onSubmit={(e) => void handleSave('Submitted', e)} noValidate>
            <section id="hr-evaluation" className="rf2-scorecard__section" aria-labelledby="hr-eval-h">
              <div className="rf2-scorecard__section-heading">
                <span className="rf2-scorecard__section-number" aria-hidden="true">02</span>
                <div>
                  <h2 id="hr-eval-h">HR interview — core competencies</h2>
                  <p>Rate observed behaviors and support your ratings with interview examples.</p>
                </div>
                <span className="rf2-scorecard__count-pill" data-done={hrCompleted === hrDefs.length && hrDefs.length > 0}>
                  {hrCompleted} / {hrDefs.length} complete
                </span>
              </div>
              <RatingScale />
              <div className="rf2-scorecard__table">
                <div className="rf2-scorecard__table-head" aria-hidden="true">
                  <span>Core competency</span>
                  <span>Rating</span>
                  <span>Evidence / comments (optional)</span>
                </div>
                {hrDefs.map(renderCriterionRow)}
              </div>
              <div className="rf2-scorecard__fields rf2-scorecard__fields--3">
                <TextareaV2
                  label="HR evidence / examples"
                  placeholder="Capture examples that support your ratings."
                  required
                  rows={3}
                  value={hrEvidence}
                  disabled={!editable}
                  onChange={(e) => { setHrEvidence(e.target.value); setDirty(true); }}
                  error={errs.hrEvidence}
                />
                <TextareaV2
                  label="HR comments / key concerns"
                  placeholder="Add context or concerns for the panel."
                  rows={3}
                  value={hrComments}
                  disabled={!editable}
                  onChange={(e) => { setHrComments(e.target.value); setDirty(true); }}
                  error={errs.hrComments}
                />
                <SelectV2
                  label="HR recommendation"
                  required
                  value={hrRecommendation}
                  disabled={!editable}
                  onChange={(e) => { setHrRecommendation(e.target.value); setDirty(true); }}
                  error={errs.hrRecommendation}
                >
                  <option value="">Choose HR recommendation</option>
                  {HR_RECOMMENDATIONS.map((value) => <option key={value} value={value}>{value}</option>)}
                </SelectV2>
              </div>
            </section>

            <section id="technical-evaluation" className="rf2-scorecard__section" aria-labelledby="tech-eval-h">
              <div className="rf2-scorecard__section-heading">
                <span className="rf2-scorecard__section-number" aria-hidden="true">03</span>
                <div>
                  <h2 id="tech-eval-h">Technical / functional evaluation</h2>
                  <p>Assess role-specific knowledge, work samples, and practical capability.</p>
                </div>
                <span className="rf2-scorecard__count-pill" data-done={techCompleted === techDefs.length && techDefs.length > 0}>
                  {techCompleted} / {techDefs.length} complete
                </span>
              </div>
              <RatingScale />
              <div className="rf2-scorecard__table">
                <div className="rf2-scorecard__table-head" aria-hidden="true">
                  <span>Technical competency</span>
                  <span>Rating</span>
                  <span>Evidence / comments (optional)</span>
                </div>
                {techDefs.map(renderCriterionRow)}
              </div>
              <div className="rf2-scorecard__average" data-testid="observed-average">
                <strong>Observed rating average</strong>
                <span>
                  {summary.avg === null ? 'Not rated' : `${summary.avg} / 5`} · {summary.observedCount} rated · {summary.notObservedCount} marked Not observed
                </span>
              </div>
              <div className="rf2-scorecard__fields rf2-scorecard__fields--1">
                <SelectV2
                  label="Technical / hiring manager recommendation"
                  required
                  value={technicalRecommendation}
                  disabled={!editable}
                  onChange={(e) => { setTechnicalRecommendation(e.target.value); setDirty(true); }}
                  error={errs.technicalRecommendation}
                >
                  <option value="">Choose assessment recommendation</option>
                  {HR_RECOMMENDATIONS.map((value) => <option key={value} value={value}>{value}</option>)}
                </SelectV2>
              </div>
            </section>

            <section id="technical-notes" className="rf2-scorecard__section" aria-labelledby="technical-notes-h">
              <div className="rf2-scorecard__section-heading">
                <span className="rf2-scorecard__section-number" aria-hidden="true">04</span>
                <div>
                  <h2 id="technical-notes-h">Technical assessment notes</h2>
                  <p>Summarize the practical assessment, strengths, and development needs.</p>
                </div>
              </div>
              <div className="rf2-scorecard__fields rf2-scorecard__fields--3">
                <TextareaV2
                  label="Technical strengths / case outcome"
                  placeholder="Describe strengths and the practical assessment outcome."
                  rows={3}
                  value={technicalStrengths}
                  disabled={!editable}
                  onChange={(e) => { setTechnicalStrengths(e.target.value); setDirty(true); }}
                />
                <TextareaV2
                  label="Development areas / gaps"
                  placeholder="Note skills or knowledge that need development."
                  rows={3}
                  value={developmentAreas}
                  disabled={!editable}
                  onChange={(e) => { setDevelopmentAreas(e.target.value); setDirty(true); }}
                />
                <TextareaV2
                  label="Technical assessment notes"
                  placeholder="Summarize your technical assessment for the panel."
                  required
                  rows={3}
                  value={technicalNotes}
                  disabled={!editable}
                  onChange={(e) => { setTechnicalNotes(e.target.value); setDirty(true); }}
                  error={errs.technicalNotes}
                />
              </div>
            </section>

            <section id="interview-summary" className="rf2-scorecard__section" aria-labelledby="interview-summary-h">
              <div className="rf2-scorecard__section-heading">
                <span className="rf2-scorecard__section-number" aria-hidden="true">05</span>
                <div>
                  <h2 id="interview-summary-h">Interview summary</h2>
                  <p>A concise HR and technical view for the final hiring decision.</p>
                </div>
              </div>
              <div className="rf2-scorecard__summary-grid">
                <article className="rf2-scorecard__summary-card">
                  <h3>HR assessment</h3>
                  <StatusChip
                    tone={recommendationTone(hrRecommendation)}
                    label={hrRecommendation || 'Recommendation not selected'}
                  />
                  <p className="rf2-scorecard__summary-metric">
                    {hrSummary.avg === null ? 'No HR criteria rated' : `Average ${hrSummary.avg} / 5 · ${hrSummary.observedCount} rated · ${hrSummary.notObservedCount} not observed`}
                  </p>
                  <p className={hrEvidence.trim() ? undefined : 'rf2-scorecard__summary-muted'}>
                    {hrEvidence.trim() || 'HR evidence has not been added yet.'}
                  </p>
                  {hrComments.trim() ? <p className="rf2-scorecard__summary-muted">Key concerns: {hrComments}</p> : null}
                </article>
                <article className="rf2-scorecard__summary-card">
                  <h3>Technical / hiring manager assessment</h3>
                  <StatusChip
                    tone={recommendationTone(technicalRecommendation)}
                    label={technicalRecommendation || 'Recommendation not selected'}
                  />
                  <p className="rf2-scorecard__summary-metric">
                    {technicalSummary.avg === null ? 'No technical criteria rated' : `Average ${technicalSummary.avg} / 5 · ${technicalSummary.observedCount} rated · ${technicalSummary.notObservedCount} not observed`}
                  </p>
                  <p className={technicalNotes.trim() ? undefined : 'rf2-scorecard__summary-muted'}>
                    {technicalNotes.trim() || 'Technical assessment notes have not been added yet.'}
                  </p>
                </article>
              </div>
            </section>

            <section id="final-decision" className="rf2-scorecard__section" aria-labelledby="final-decision-h">
              <div className="rf2-scorecard__section-heading">
                <span className="rf2-scorecard__section-number" aria-hidden="true">06</span>
                <div>
                  <h2 id="final-decision-h">Overall decision & next action</h2>
                  <p>Record the decision, rationale, further validation, and accountable owner.</p>
                </div>
              </div>
              <RatingScale />
              <div className="rf2-scorecard__fields rf2-scorecard__fields--2">
                <fieldset className="rf2-scorecard__overall-rating" aria-describedby={errs.overallRating ? 'sgh-rating-err' : undefined}>
                  <legend>Overall rating <span className="rf2-scorecard__req" aria-hidden="true">*</span></legend>
                  <StarRatingGroup
                    name="overall-rating"
                    value={overallRating > 0 ? overallRating : null}
                    disabled={!editable}
                    size="lg"
                    labelMode="numeric"
                    onChange={(val) => { setOverallRating(val); setDirty(true); }}
                  />
                  {errs.overallRating ? <p id="sgh-rating-err" className="rf2-field__msg rf2-field__msg--error" role="alert">{errs.overallRating}</p> : null}
                </fieldset>
                <SelectV2
                  label="Final recommendation"
                  required
                  value={finalDecision}
                  disabled={!editable}
                  onChange={(e) => { setFinalDecision(e.target.value); setDirty(true); }}
                  error={errs.finalDecision}
                >
                  <option value="">Choose final decision</option>
                  {FINAL_DECISIONS.map((value) => <option key={value} value={value}>{value}</option>)}
                </SelectV2>
              </div>
              <TextareaV2
                label="Decision rationale"
                placeholder="Explain your recommendation and cite the key evidence."
                required
                rows={3}
                value={decisionSummary}
                disabled={!editable}
                onChange={(e) => { setDecisionSummary(e.target.value); setDirty(true); }}
                error={errs.decisionSummary}
              />
              <fieldset className="rf2-scorecard__validation" aria-describedby={errs.furtherValidation ? 'validation-error' : undefined}>
                <legend>Further validation</legend>
                <div className="rf2-scorecard__validation-options">
                  {VALIDATION_OPTIONS.map((option) => (
                    <label key={option}>
                      <input
                        type="checkbox"
                        disabled={!editable}
                        checked={furtherValidation.includes(option)}
                        onChange={(e) => {
                          setFurtherValidation((prev) => option === 'None'
                            ? e.target.checked ? ['None'] : []
                            : e.target.checked ? [...prev.filter((item) => item !== 'None'), option] : prev.filter((item) => item !== option));
                          setDirty(true);
                        }}
                      />
                      <span>{option}</span>
                    </label>
                  ))}
                </div>
                {furtherValidation.includes('Other') ? (
                  <InputV2
                    label="Other validation details"
                    required
                    value={furtherValidationOther}
                    disabled={!editable}
                    onChange={(e) => { setFurtherValidationOther(e.target.value); setDirty(true); }}
                    error={errs.furtherValidationOther}
                  />
                ) : null}
                {errs.furtherValidation ? <p id="validation-error" className="rf2-field__msg rf2-field__msg--error" role="alert">{errs.furtherValidation}</p> : null}
              </fieldset>
              <div className="rf2-scorecard__fields rf2-scorecard__fields--3 rf2-scorecard__next-action">
                <InputV2
                  label="Next action"
                  placeholder="e.g. Complete reference check"
                  value={nextStep}
                  disabled={!editable}
                  onChange={(e) => { setNextStep(e.target.value); setDirty(true); }}
                  error={errs.nextStep}
                />
                <SelectV2
                  label="Action owner"
                  value={nextStepOwnerId}
                  disabled={!editable}
                  onChange={(e) => { setNextStepOwnerId(e.target.value); setDirty(true); }}
                  error={errs.nextStepOwnerId}
                >
                  <option value="">Select an owner</option>
                  {attendees.filter((att) => att.userId).map((att) => (
                    <option key={att.userId} value={att.userId!}>
                      {att.displayName ?? att.userName ?? att.name ?? 'Interviewer'}{att.role ? ` · ${att.role}` : ''}
                    </option>
                  ))}
                </SelectV2>
                <InputV2
                  label="Target date"
                  type="date"
                  value={followUpAt}
                  disabled={!editable}
                  onChange={(e) => { setFollowUpAt(e.target.value); setDirty(true); }}
                  error={errs.followUpAt}
                />
              </div>
            </section>

            {revising ? (
              <section className="rf2-scorecard__section">
                <TextareaV2
                  label="Reason for revising"
                  required
                  rows={2}
                  value={revisionReason}
                  onChange={(e) => { setRevisionReason(e.target.value); setDirty(true); }}
                  error={errs.revisionReason}
                />
              </section>
            ) : null}

            {legacyRatings.length > 0 ? (
              <section className="rf2-scorecard__section" aria-labelledby="legacy-rating-heading">
                <div className="rf2-scorecard__section-heading">
                  <div>
                    <h2 id="legacy-rating-heading">Earlier scorecard criteria</h2>
                    <p>These ratings were saved on an earlier form and are preserved for reference.</p>
                  </div>
                </div>
                <ul className="rf2-scorecard__legacy-list">
                  {legacyRatings.map((rating) => (
                    <li key={rating.criterionKey}>
                      <strong>{rating.criterionName}:</strong> {rating.notObserved ? 'Not observed' : `${rating.rating ?? 'No rating'} / 5`}{rating.comment ? ` · ${rating.comment}` : ''}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {errs.criteria ? <p id="scorecard-criteria-error" className="rf2-field__msg rf2-field__msg--error" role="alert">{errs.criteria}</p> : null}
            {!started && !mySubmitted ? <p className="rf2-scorecard__notice">This interview has not started. You can save a draft now and submit after it begins.</p> : null}
            {statusNotice ? <p className="rf2-inline-note" role="status">{statusNotice}</p> : null}
            {formError ? <p className="rf2-drawer-form__error" role="alert">{formError}</p> : null}

            <div ref={actionBarRef} className="rf2-scorecard__actions">
              <div className="rf2-scorecard__actions-left">
                <button type="button" className="rf2-file__back rf2-scorecard__back" onClick={handleBack}>
                  <ArrowLeft size={15} aria-hidden="true" />
                  <span>Back</span>
                </button>
                <span className="rf2-scorecard__actions-count">{completedCriteria} / {totalCriteria} criteria complete</span>
              </div>
              <div className="rf2-scorecard__actions-right">
                {editable ? (
                  <>
                    {!revising ? (
                      <ButtonV2 type="button" kind="secondary" disabled={busy} onClick={() => void handleSave('Draft')}>
                        Save draft
                      </ButtonV2>
                    ) : null}
                    <ButtonV2 type="submit" loading={busy} disabled={!started && !revising} icon={<Send size={15} aria-hidden="true" />}>
                      {revising ? 'Submit revision' : 'Submit evaluation'}
                    </ButtonV2>
                  </>
                ) : mySubmitted ? (
                  <ButtonV2 type="button" kind="secondary" onClick={() => setRevising(true)}>
                    Revise with a reason
                  </ButtonV2>
                ) : null}
              </div>
            </div>
          </form>
        )}

        {scorecards.filter((c) => c.id !== mine?.id).length > 0 ? (
          <section className="rf2-scorecard__section" aria-labelledby="other-cards-h">
            <div className="rf2-scorecard__section-heading">
              <div>
                <h2 id="other-cards-h">Other panel assessments</h2>
                <p>Compare each reviewer’s submitted recommendation and evidence.</p>
              </div>
            </div>
            <div className="rf2-scorecard__panel-grid">
              {scorecards.filter((c) => c.id !== mine?.id).map((card) => (
                <article key={card.id} className="rf2-scorecard__panel-card">
                  <header>
                    <div className="rf2-scorecard__person">
                      <span className="rf2-scorecard__avatar" aria-hidden="true">
                        {getInitials(card.interviewerName ?? 'Interviewer')}
                      </span>
                      <strong>{card.interviewerName ?? 'Interviewer'}</strong>
                    </div>
                    <StatusChip tone={isScorecardSubmitted(card) ? 'success' : 'neutral'} label={isScorecardSubmitted(card) ? 'Submitted' : 'Draft'} />
                  </header>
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

        <section id="sign-off" className="rf2-scorecard__section" aria-labelledby="panel-progress-h">
          <div className="rf2-scorecard__section-heading">
            <span className="rf2-scorecard__section-number" aria-hidden="true">07</span>
            <div>
              <h2 id="panel-progress-h">Sign-off & panel progress</h2>
              <p>Each submitted scorecard is electronically signed by the reviewer account and timestamp.</p>
            </div>
            {!isPanelMember && attendees.some((att) => att.userId && !submittedByUser.has(att.userId)) ? (
              <ButtonV2 kind="secondary" disabled={reminderBusy} onClick={() => void remindPendingPanel()}>
                {reminderBusy ? 'Sending reminder…' : 'Remind pending interviewers'}
              </ButtonV2>
            ) : null}
          </div>
          {reminderNote ? <p className="rf2-inline-note" role="status">{reminderNote}</p> : null}
          {reminderError ? <p className="rf2-drawer-form__error" role="alert">{reminderError}</p> : null}
          <ul className="rf2-scorecard__signoff-list" aria-label="Panel sign-off status">
            {attendees.length === 0 ? (
              <li className="rf2-scorecard__signoff-empty">No assigned interviewers are recorded.</li>
            ) : attendees.map((att, idx) => {
              const name = att.displayName ?? att.userName ?? att.name ?? 'Interviewer';
              const uid = att.userId ?? '';
              const statusLabel = uid && submittedByUser.has(uid) ? 'Submitted' : uid && draftByUser.has(uid) ? 'Draft saved' : 'Pending';
              const card = scorecards.filter((item) => item.interviewerId === uid).sort((a, b) => (b.revision ?? 1) - (a.revision ?? 1))[0];
              return (
                <li key={uid || idx}>
                  <div className="rf2-scorecard__person">
                    <span className="rf2-scorecard__avatar" aria-hidden="true">{getInitials(name)}</span>
                    <div>
                      <strong>{name}</strong>
                      <span>{att.role ?? att.jobTitle ?? 'Interviewer'}</span>
                    </div>
                  </div>
                  <div className="rf2-scorecard__signoff-status">
                    {card?.submittedAt && isScorecardSubmitted(card) ? (
                      <time dateTime={card.submittedAt}>
                        {new Date(card.submittedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
                      </time>
                    ) : null}
                    <StatusChip
                      tone={statusLabel === 'Submitted' ? 'success' : statusLabel === 'Draft saved' ? 'info' : 'neutral'}
                      icon={statusLabel === 'Submitted' ? <CheckCircle2 size={13} aria-hidden="true" /> : <Clock size={13} aria-hidden="true" />}
                      label={statusLabel}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="rf2-scorecard__signoff-note">
            <CheckCircle2 size={15} aria-hidden="true" />
            <span>A digital submission record replaces a handwritten signature. Approvers appear here only when assigned to the interview panel.</span>
          </p>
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
