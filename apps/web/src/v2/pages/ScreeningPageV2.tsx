import { InformationWhatsApp } from '../components/InformationWhatsApp';
import { screeningPlan } from '../drawers/fileDrawerShared';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ClipboardCheck, DollarSign, MessageSquare, RotateCw } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { routeActor } from '../destinations';
import { allowedReturn, withReturnTo } from '../returnTarget';
import { resolveSeat } from '../seat';
import { ApiError } from '../../api/client';
import { ButtonV2 } from '../../components/v2/Button';
import { DiscardChangesDialog } from '../../components/v2/DiscardChangesDialog';
import { InputV2, SelectV2, TextareaV2 } from '../../components/v2/Field';
import { EmptyStateV2, ForbiddenStateV2, SkeletonV2 } from '../../components/v2/PageStates';
import { StatusChip } from '../../components/v2/StatusChip';
import { StageFormSection } from '../drawers/StageFormSection';
import { errorText } from '../drawers/FileDrawers';
import { resolveScreeningOutcomeBehavior } from '@recruitflow/validation';
import {
  fetchScreeningCatalog,
  fetchScreeningCatalogItems,
  loadApplicationFile,
  loadScreeningContext,
  loadScreeningDraft,
  logScreening,
  moveStage,
  needsReasonNote,
  OTHER_NOTE_MIN,
  rejectionReasons,
  requestApplicationInformation,
  saveScreeningDraft,
  type ApplicationFile,
  type FileStage,
  type ScreeningCatalogOption,
  type ScreeningContext,
} from '../api/applicationFile';
import { SYSTEM_REJECTION_REASONS } from '../api/gates';
import {
  CURRENCIES,
  FIT_BADGE,
  PERIODS,
  SCREEN_METHODS,
  SCREEN_NEXT_STEPS,
  SCREEN_OUTCOMES,
  computeSalaryFit,
  formatRange,
  todayInputDate,
} from './screeningShared';
import '../../components/v2/v2-primitives.css';
import './application-file.css';

export { computeSalaryFit };

export function ScreeningPageV2() {
  const { id = '' } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const returnTo = allowedReturn(searchParams.get('returnTo'), routeActor(resolveSeat(user), user));
  const queueIds = useMemo(
    () => (searchParams.get('queue') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    [searchParams],
  );
  const queueIndex = queueIds.indexOf(id);
  const nextQueuedId = queueIndex >= 0 && queueIndex + 1 < queueIds.length ? queueIds[queueIndex + 1] : null;

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ status?: number; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [context, setContext] = useState<ScreeningContext | null>(null);
  const [file, setFile] = useState<ApplicationFile | null>(null);

  const [screenMethods, setScreenMethods] = useState<string[]>([...SCREEN_METHODS]);
  const [screenOutcomes, setScreenOutcomes] = useState<string[]>([...SCREEN_OUTCOMES]);
  const [outcomeCatalog, setOutcomeCatalog] = useState<ScreeningCatalogOption[]>([]);
  const [screenNextSteps, setScreenNextSteps] = useState<string[]>([...SCREEN_NEXT_STEPS]);
  const [outcome, setOutcome] = useState<string>('Passed');
  const [method, setMethod] = useState<string>('Phone');
  const [screenedAt, setScreenedAt] = useState<string>(() => todayInputDate());
  const [evidenceSource, setEvidenceSource] = useState('');
  const [notes, setNotes] = useState('');
  const [notice, setNotice] = useState('');
  const [currentSalary, setCurrentSalary] = useState('');
  const [expectedSalary, setExpectedSalary] = useState('');
  const [salaryCurrency, setSalaryCurrency] = useState<string>('');
  const [salaryPeriod, setSalaryPeriod] = useState<'Monthly' | 'Annual' | ''>('');
  const [nextStep, setNextStep] = useState<string>('Move to interview');
  const [infoNote, setInfoNote] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [reasons, setReasons] = useState<string[]>(SYSTEM_REJECTION_REASONS);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectNote, setRejectNote] = useState('');

  const [dirty, setDirty] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [draftNotice, setDraftNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draftBusy, setDraftBusy] = useState(false);

  const cursorRef = useRef<{ id: string; stage: FileStage; version: number } | null>(null);
  const loggedKeyRef = useRef<string | null>(null);
  const idempotencyRef = useRef<{ screenKey: string; key: string } | null>(null);
  const touchedRef = useRef<{ outcome: boolean; method: boolean; nextStep: boolean }>({
    outcome: false,
    method: false,
    nextStep: false,
  });

  useEffect(() => {
    let alive = true;
    rejectionReasons()
      .then((list) => {
        if (alive) setReasons(Array.from(new Set([...list, ...SYSTEM_REJECTION_REASONS])));
      })
      .catch(() => undefined);
    Promise.all([
      fetchScreeningCatalog('screening-methods'),
      fetchScreeningCatalogItems('screening-outcomes'),
      fetchScreeningCatalog('screening-next-actions'),
    ])
      .then(([methods, outcomeItems, actions]) => {
        if (!alive) return;
        const outcomes = outcomeItems.map((o) => o.name);
        setOutcomeCatalog(outcomeItems);
        if (methods.length > 0) {
          setScreenMethods(methods);
          if (!touchedRef.current.method) {
            setMethod((cur) => (methods.includes(cur) ? cur : methods[0]));
          }
        }
        if (outcomes.length > 0) {
          setScreenOutcomes(outcomes);
          const passedItem = outcomeItems.find((o) => resolveScreeningOutcomeBehavior(o) === 'PASSED');
          const preferred = passedItem?.name ?? (outcomes.includes('Passed') ? 'Passed' : outcomes[0]);
          if (!touchedRef.current.outcome) {
            setOutcome((cur) => (outcomes.includes(cur) ? cur : preferred));
          }
        }
        if (actions.length > 0) {
          setScreenNextSteps(actions);
          if (!touchedRef.current.nextStep) {
            setNextStep((cur) => (actions.includes(cur) ? cur : actions[0]));
          }
        }
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    Promise.all([
      loadScreeningContext(id),
      loadApplicationFile(id),
      loadScreeningDraft(id),
    ])
      .then(([ctx, appFile, draftRes]) => {
        if (!alive) return;
        setContext(ctx);
        setFile(appFile);
        const app = appFile.workspace.application;
        cursorRef.current = { id: app.id, stage: app.stage as FileStage, version: app.version };

        const defaultCurrency = ctx.latestExpectedSalary?.currency
          ?? ctx.vacancySalaryRange?.currency
          ?? '';
        const defaultPeriod = ctx.latestExpectedSalary?.period
          ?? ctx.vacancySalaryRange?.period
          ?? '';

        setSalaryCurrency(defaultCurrency);
        setSalaryPeriod(defaultPeriod === 'Annual' ? 'Annual' : defaultPeriod === 'Monthly' ? 'Monthly' : '');
        if (ctx.latestExpectedSalary?.amount != null) {
          setExpectedSalary(String(ctx.latestExpectedSalary.amount));
        } else {
          setExpectedSalary('');
        }
        if (ctx.latestCurrentSalary?.amount != null) {
          setCurrentSalary(String(ctx.latestCurrentSalary.amount));
        } else {
          setCurrentSalary('');
        }

        if (draftRes.status === 'ready') {
          const d = draftRes.draft;
          touchedRef.current.outcome = true;
          setOutcome(d.outcome);
          setNotes(d.notes ?? '');
          setNotice(d.noticePeriodDays == null ? '' : String(d.noticePeriodDays));
          if (d.method?.trim()) {
            touchedRef.current.method = true;
            setMethod(d.method.trim());
          }
          setEvidenceSource(d.evidenceSource ?? '');
          if (d.nextStep?.trim()) {
            touchedRef.current.nextStep = true;
            setNextStep(d.nextStep.trim());
          }
        }
        setDirty(false);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        const status = e instanceof ApiError ? e.statusCode : undefined;
        setLoadError({ status, message: e instanceof Error ? e.message : 'Could not load screening.' });
        setLoading(false);
      });
    return () => { alive = false; };
  }, [id, attempt]);

  const liveFit = useMemo(
    () => computeSalaryFit(expectedSalary, salaryCurrency, salaryPeriod, context?.vacancySalaryRange),
    [expectedSalary, salaryCurrency, salaryPeriod, context?.vacancySalaryRange],
  );
  const fitBadge = FIT_BADGE[liveFit];

  const selectedOutcomeObj = outcomeCatalog.find((o) => o.name === outcome) ?? { name: outcome };
  const outcomeBehavior = resolveScreeningOutcomeBehavior(selectedOutcomeObj);
  const isPassedOutcome = outcomeBehavior === 'PASSED';
  const app = file?.workspace.application;
  const plan = screeningPlan(file);
  const canMove = Boolean(app && ['Applied', 'Screening'].includes(app.stage));
  const willMoveToInterview = canMove && isPassedOutcome && nextStep === 'Move to interview';
  const willRequestInfo = canMove && (nextStep === 'Request information' || outcomeBehavior === 'INFO_REQUESTED');
  const willReject = canMove && (nextStep === 'Do not proceed' || outcomeBehavior === 'FAILED');
  const otherReject = needsReasonNote(rejectReason);
  const canViewCurrentSalary = Boolean(
    (context && 'latestCurrentSalary' in context && context.latestCurrentSalary !== undefined)
    || user?.permissions?.includes('VIEW_CURRENT_SALARY'),
  );

  const backDestination = returnTo ?? `/applications/${encodeURIComponent(id)}`;

  const handleBack = () => {
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    navigate(backDestination);
  };

  const handleSaveDraft = async () => {
    if (draftBusy || busy) return;
    setDraftBusy(true);
    setDraftNotice(null);
    setFormError(null);
    try {
      await saveScreeningDraft(id, {
        outcome,
        notes: notes.trim() || null,
        noticePeriodDays: notice.trim() === '' ? null : Number(notice),
        method: method.trim() || null,
        evidenceSource: evidenceSource.trim() || null,
        nextStep: nextStep.trim() || null,
        moveToInterview: isPassedOutcome && nextStep === 'Move to interview',
      });
      setDraftNotice('Draft saved. Expected salary is not stored in private drafts and is saved when you submit screening.');
      setDirty(false);
    } catch (e) {
      setFormError(errorText(e));
    } finally {
      setDraftBusy(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || draftBusy || !app || !cursorRef.current) return;
    const next: Record<string, string> = {};
    if (!method.trim()) next.method = 'Choose how you screened.';
    if (!evidenceSource.trim()) next.evidenceSource = 'Write the evidence source.';
    if (!notes.trim()) next.notes = 'Write the screen note. Interview needs a saved screen note.';
    if (!nextStep.trim()) next.nextStep = 'Choose the next step.';
    else if (nextStep === 'Move to interview' && !isPassedOutcome) {
      next.nextStep = 'Only a passing screen outcome can move to Interview.';
    }

    const parsedSalary = expectedSalary.trim() === '' ? null : Number(expectedSalary);
    if (parsedSalary !== null && (!Number.isFinite(parsedSalary) || parsedSalary <= 0)) {
      next.expectedSalary = 'Expected salary must be a positive number.';
    }
    const parsedCurrentSalary = currentSalary.trim() === '' ? null : Number(currentSalary);
    if (canViewCurrentSalary && parsedCurrentSalary !== null && (!Number.isFinite(parsedCurrentSalary) || parsedCurrentSalary < 0)) {
      next.currentSalary = 'Current salary must be a valid non-negative number.';
    }
    if (willMoveToInterview && (parsedSalary === null || !Number.isFinite(parsedSalary) || parsedSalary <= 0)) {
      next.expectedSalary = 'Expected salary is required before moving to Interview.';
    }
    if ((willMoveToInterview || parsedSalary !== null || (canViewCurrentSalary && parsedCurrentSalary !== null)) && !salaryCurrency.trim()) {
      next.salaryCurrency = 'Choose the salary currency explicitly.';
    }
    if ((willMoveToInterview || parsedSalary !== null || (canViewCurrentSalary && parsedCurrentSalary !== null)) && !salaryPeriod) {
      next.salaryPeriod = 'Choose the pay period explicitly.';
    }
    if (willRequestInfo && infoNote.trim().length < OTHER_NOTE_MIN) {
      next.infoNote = 'Specify what information is needed from the candidate.';
    }
    if (willReject) {
      if (!rejectReason) next.rejectReason = 'Pick a rejection reason.';
      if (otherReject && rejectNote.trim().length < OTHER_NOTE_MIN) {
        next.rejectNote = 'Write a short note (at least 3 characters) when selecting Other.';
      }
    }

    setErrs(next);
    if (Object.keys(next).length > 0) return;

    setBusy(true);
    setFormError(null);
    const includeCurrentPay = canViewCurrentSalary && parsedCurrentSalary !== null;
    const includeExpectedPay = parsedSalary !== null;
    const screenKey = JSON.stringify({
      id: app.id,
      outcome,
      notes: notes.trim(),
      method: method.trim(),
      evidenceSource: evidenceSource.trim(),
      nextStep: nextStep.trim(),
      notice: notice.trim(),
      screenedAt,
      currentSalary: includeCurrentPay ? parsedCurrentSalary : null,
      expectedSalary: includeExpectedPay ? parsedSalary : null,
      salaryCurrency: includeCurrentPay || includeExpectedPay ? salaryCurrency : '',
      salaryPeriod: includeCurrentPay || includeExpectedPay ? salaryPeriod : '',
    });
    const idempotencyKey = idempotencyRef.current?.screenKey === screenKey
      ? idempotencyRef.current.key
      : (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `scr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    idempotencyRef.current = { screenKey, key: idempotencyKey };
    try {
      if (loggedKeyRef.current !== screenKey) {
        await logScreening({
          applicationId: app.id,
          outcome,
          notes: notes.trim(),
          method: method.trim(),
          evidenceSource: evidenceSource.trim(),
          nextStep: nextStep.trim(),
          idempotencyKey,
          ...(screenedAt ? { screenedAt: new Date(`${screenedAt}T12:00:00Z`).toISOString() } : {}),
          ...(notice.trim() ? { noticePeriodDays: Number(notice) } : {}),
          ...(includeCurrentPay ? { currentSalary: parsedCurrentSalary } : {}),
          ...(includeExpectedPay ? { expectedSalary: parsedSalary } : {}),
          ...((includeCurrentPay || includeExpectedPay) ? { salaryCurrency, salaryPeriod: salaryPeriod as 'Monthly' | 'Annual' } : {}),
        });
        loggedKeyRef.current = screenKey;
      }

      if (willMoveToInterview) {
        await plan.advance(cursorRef);
      } else if (willRequestInfo) {
        await requestApplicationInformation(app.id, {
          note: infoNote.trim(),
          ...(followUpDate ? { followUpDate } : {}),
        });
      } else if (willReject) {
        await moveStage(cursorRef.current, 'Rejected', rejectReason, otherReject ? rejectNote.trim() : undefined);
      }

      setDirty(false);
      if (nextQueuedId) {
        const nextUrl = `/applications/${encodeURIComponent(nextQueuedId)}/screening?queue=${encodeURIComponent(queueIds.join(','))}`;
        navigate(returnTo ? withReturnTo(nextUrl, returnTo) : nextUrl);
      } else {
        navigate(backDestination);
      }
    } catch (err) {
      setFormError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="rf2-file">
        <SkeletonV2 lines={8} label="Loading screening workspace…" />
      </div>
    );
  }
  if (loadError?.status === 403) {
    return (
      <div className="rf2-file">
        <ForbiddenStateV2
          title="Screening is not available for this file"
          body={loadError.message}
          action={<Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to="/my-work">Back to My Work</Link>}
        />
      </div>
    );
  }
  if (loadError || !context || !file) {
    return (
      <div className="rf2-file" role="alert">
        <EmptyStateV2
          title="Could not load screening"
          body={loadError?.message ?? 'Application screening details could not be loaded.'}
          action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Try again</ButtonV2>}
        />
      </div>
    );
  }

  const stepOutcomeDone = Boolean(method.trim() && evidenceSource.trim());
  const stepNotesDone = Boolean(notes.trim());
  const salaryNum = expectedSalary.trim() === '' ? null : Number(expectedSalary);
  const stepSalaryDone = !willMoveToInterview
    ? (salaryNum === null || (Number.isFinite(salaryNum) && salaryNum > 0 && Boolean(salaryCurrency.trim()) && Boolean(salaryPeriod)))
    : Boolean(salaryNum !== null && Number.isFinite(salaryNum) && salaryNum > 0 && salaryCurrency.trim() && salaryPeriod);
  const stepDecisionDone = Boolean(
    nextStep.trim()
    && (!willMoveToInterview || isPassedOutcome)
    && (!willRequestInfo || infoNote.trim().length >= OTHER_NOTE_MIN)
    && (!willReject || (rejectReason && (!otherReject || rejectNote.trim().length >= OTHER_NOTE_MIN))),
  );
  const guideSteps = [
    { num: '01', label: 'Outcome & evidence', href: '#screen-details-h', done: stepOutcomeDone, required: true },
    { num: '02', label: 'Screen note', href: '#screen-details-h', done: stepNotesDone, required: true },
    { num: '03', label: willMoveToInterview ? 'Expected salary' : 'Salary (optional)', href: '#salary-fit-h', done: stepSalaryDone, required: willMoveToInterview },
    { num: '04', label: 'Decision & next step', href: '#next-step-h', done: stepDecisionDone, required: true },
  ];
  const requiredSteps = guideSteps.filter((s) => s.required);
  const doneRequiredCount = requiredSteps.filter((s) => s.done).length;

  return (
    <div className="rf2-file">
      <section className="rf2-screen-hero" aria-labelledby="screening-page-title">
        <div className="rf2-screen-hero__banner">
          <svg className="rf2-screen-hero__wave" viewBox="0 0 600 220" preserveAspectRatio="none" aria-hidden="true">
            <path d="M40 220 C 160 120, 260 210, 390 95 C 470 25, 535 110, 620 20" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.22" />
            <path d="M70 230 C 190 135, 290 220, 420 110 C 500 40, 560 125, 640 40" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.16" />
            <path d="M10 210 C 140 95, 250 185, 375 75 C 455 5, 520 90, 600 5" fill="none" stroke="currentColor" strokeWidth="1.5" opacity="0.20" />
          </svg>
          <div className="rf2-screen-hero__top">
            <button type="button" className="rf2-screen-hero__back" onClick={handleBack}>
              <ArrowLeft aria-hidden="true" /> Back to application file
            </button>
            <div className="rf2-file__identity-meta">
              {queueIds.length > 1 && queueIndex >= 0 ? (
                <StatusChip tone="info" label={`Screening queue ${queueIndex + 1} of ${queueIds.length}`} />
              ) : null}
              <StatusChip tone={fitBadge.tone} label={fitBadge.label} />
            </div>
          </div>
          <div className="rf2-screen-hero__row">
            <div className="rf2-screen-hero__main">
              <p className="rf2-screen-hero__eyebrow">Saudi German Health · Screening guide</p>
              <h1 id="screening-page-title" className="rf2-screen-hero__title">Screening — {context.candidateName}</h1>
              <p className="rf2-screen-hero__meta">
                {context.positionTitle} · Stage: {context.stage}
              </p>
            </div>
            <div className="rf2-screen-hero__progress" aria-label="Screening checklist progress">
              <span className="rf2-screen-hero__progress-label">Required steps complete</span>
              <div className="rf2-screen-hero__progress-val">
                <strong>{doneRequiredCount} / {requiredSteps.length}</strong>
                <span>{doneRequiredCount === requiredSteps.length ? 'Ready to submit' : 'Finish highlighted steps'}</span>
              </div>
              <div className="rf2-screen-hero__bars" aria-hidden="true">
                {requiredSteps.map((s) => (
                  <span key={s.num} data-done={s.done ? 'true' : undefined} />
                ))}
              </div>
            </div>
          </div>
        </div>
        <nav className="rf2-screen-guide" aria-label="Screening steps">
          <ol>
            {guideSteps.map((step) => (
              <li key={step.num}>
                <a className="rf2-screen-guide__step" href={step.href} data-done={step.done ? 'true' : undefined}>
                  <span className="rf2-screen-guide__num">{step.done ? '✓' : step.num}</span>
                  <span>{step.label}</span>
                </a>
              </li>
            ))}
          </ol>
        </nav>
      </section>

      <form className="rf2-screen__layout" onSubmit={(e) => void handleSubmit(e)} noValidate>
        <section className="rf2-card" aria-labelledby="screen-details-h">
          <h2 id="screen-details-h" className="rf2-card__title">Screening evidence</h2>
          <StageFormSection title="Call & evidence" icon={ClipboardCheck}>
            <div className="rf2-drawer-form__row">
              <SelectV2
                label="Outcome"
                value={outcome}
                onChange={(e) => { touchedRef.current.outcome = true; setOutcome(e.target.value); setDirty(true); }}
              >
                {(outcome && !screenOutcomes.includes(outcome) ? [outcome, ...screenOutcomes] : screenOutcomes).map((item) => (
                  <option key={item} value={item}>{item === 'Passed' ? 'Pass' : item}</option>
                ))}
              </SelectV2>
              <SelectV2
                label="Method"
                required
                value={method}
                onChange={(e) => { touchedRef.current.method = true; setMethod(e.target.value); setDirty(true); }}
                error={errs.method}
              >
                {(method && !screenMethods.includes(method) ? [method, ...screenMethods] : screenMethods).map((item) => <option key={item} value={item}>{item}</option>)}
              </SelectV2>
              <InputV2
                label="Screening date"
                type="date"
                value={screenedAt}
                onChange={(e) => { setScreenedAt(e.target.value); setDirty(true); }}
              />
            </div>
            <div className="rf2-drawer-form__row">
              <InputV2
                label="Evidence source"
                required
                placeholder="Screening call"
                maxLength={500}
                value={evidenceSource}
                onChange={(e) => { setEvidenceSource(e.target.value); setDirty(true); }}
                error={errs.evidenceSource}
              />
              <InputV2
                label="Notice period (days)"
                type="number"
                min={0}
                max={3650}
                inputMode="numeric"
                placeholder="e.g. 30"
                value={notice}
                onChange={(e) => { setNotice(e.target.value); setDirty(true); }}
              />
            </div>
            <TextareaV2
              label="Screen note"
              required
              rows={6}
              value={notes}
              onChange={(e) => { setNotes(e.target.value); setDirty(true); }}
              error={errs.notes}
              placeholder="Document candidate readiness, key skills verified, availability, and takeaways…"
              hint="Summarize qualifications, availability, and screening evidence."
            />
          </StageFormSection>
        </section>

        <div className="rf2-screen__side">
          <section className="rf2-card" aria-labelledby="salary-fit-h">
            <h2 id="salary-fit-h" className="rf2-card__title">Salary fit</h2>
            <StageFormSection title="Vacancy salary range vs candidate expectation" icon={DollarSign} tone="success">
              <div className="rf2-screen__salary-band">
                <dl className="rf2-screen__salary-meta">
                  <dt>Approved vacancy salary range</dt>
                  <dd data-testid="vacancy-salary-range">{formatRange(context.vacancySalaryRange)}</dd>
                </dl>
                <div data-testid="salary-fit-status">
                  <StatusChip tone={fitBadge.tone} label={fitBadge.label} />
                </div>
              </div>
              <div className="rf2-screen__salary-grid">
                {canViewCurrentSalary ? (
                  <InputV2
                    label="Current salary"
                    type="number"
                    min={0}
                    step="any"
                    placeholder="Optional"
                    value={currentSalary}
                    onChange={(e) => { setCurrentSalary(e.target.value); setDirty(true); }}
                    error={errs.currentSalary}
                    hint="Authorized reviewers only."
                  />
                ) : null}
                <InputV2
                  label="Expected salary"
                  type="number"
                  min={0}
                  step="any"
                  required={willMoveToInterview}
                  placeholder="e.g. 12000"
                  value={expectedSalary}
                  onChange={(e) => { setExpectedSalary(e.target.value); setDirty(true); }}
                  error={errs.expectedSalary}
                  hint="Required before moving to Interview."
                />
                <SelectV2
                  label="Currency"
                  value={salaryCurrency}
                  onChange={(e) => { setSalaryCurrency(e.target.value); setDirty(true); }}
                  error={errs.salaryCurrency}
                >
                  <option value="">Select currency…</option>
                  {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </SelectV2>
                <SelectV2
                  label="Salary period"
                  value={salaryPeriod}
                  onChange={(e) => { setSalaryPeriod(e.target.value as 'Monthly' | 'Annual' | ''); setDirty(true); }}
                  error={errs.salaryPeriod}
                >
                  <option value="">Select period…</option>
                  {PERIODS.map((p) => <option key={p} value={p}>{p}</option>)}
                </SelectV2>
              </div>
              <p className="rf2-screen__policy-note">
                Out-of-range salary expectations remain informational and do not override your screening outcome.
              </p>
            </StageFormSection>
          </section>

          <section className="rf2-card" aria-labelledby="next-step-h">
            <h2 id="next-step-h" className="rf2-card__title">Decision &amp; next step</h2>
            <StageFormSection title="Workflow outcome" icon={MessageSquare}>
              <SelectV2
                label="Next step"
                required
                value={nextStep}
                onChange={(e) => { touchedRef.current.nextStep = true; setNextStep(e.target.value); setDirty(true); }}
                error={errs.nextStep}
              >
                {(nextStep && !screenNextSteps.includes(nextStep) ? [nextStep, ...screenNextSteps] : screenNextSteps).map((item) => <option key={item} value={item}>{item === 'Move to interview' && plan.name !== 'Interview' ? 'Move to ' + plan.name : item}</option>)}
              </SelectV2>
              {willRequestInfo ? (
                <div className="rf2-drawer-form__row">
                  <TextareaV2
                    label="Information requested"
                    required
                    rows={2}
                    value={infoNote}
                    onChange={(e) => { setInfoNote(e.target.value); setDirty(true); }}
                    error={errs.infoNote}
                    placeholder="Clarify missing certificate, notice period, or portfolio link."
                  />
                  <InputV2
                    label="Follow-up target date"
                    type="date"
                    value={followUpDate}
                    onChange={(e) => { setFollowUpDate(e.target.value); setDirty(true); }}
                  />
                </div>
              ) : null}
              {willRequestInfo && app && <InformationWhatsApp key={app.id} app={app} request={infoNote} />}
              {willReject ? (
                <>
                  <SelectV2
                    label="Rejection reason"
                    required
                    placeholder="Choose a reason"
                    value={rejectReason}
                    onChange={(e) => { setRejectReason(e.target.value); setDirty(true); }}
                    error={errs.rejectReason}
                  >
                    {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
                  </SelectV2>
                  {otherReject ? (
                    <TextareaV2
                      label="Rejection note"
                      required
                      rows={2}
                      value={rejectNote}
                      onChange={(e) => { setRejectNote(e.target.value); setDirty(true); }}
                      error={errs.rejectNote}
                      hint='Required for "Other". Saved as "Other: <note>".'
                    />
                  ) : null}
                </>
              ) : null}
            </StageFormSection>

            {draftNotice ? <p className="rf2-inline-note" role="status">{draftNotice}</p> : null}
            {formError ? <p className="rf2-drawer-form__error" role="alert">{formError}</p> : null}

            <div className="rf2-drawer-form__actions">
              <ButtonV2 type="submit" kind={willReject ? 'danger' : 'primary'} loading={busy} disabled={draftBusy}>
                {nextQueuedId
                  ? (willReject ? 'Save, reject & next' : willMoveToInterview ? 'Save, move & next candidate' : willRequestInfo ? 'Save, request info & next' : 'Save & next candidate')
                  : (willReject ? 'Save and reject' : willMoveToInterview ? 'Save and move to ' + plan.name : willRequestInfo ? 'Save and request information' : 'Save screening')}
              </ButtonV2>
              <ButtonV2 type="button" kind="secondary" loading={draftBusy} disabled={busy} onClick={() => void handleSaveDraft()}>
                Save draft
              </ButtonV2>
              <ButtonV2 type="button" kind="tertiary" onClick={handleBack}>
                Cancel
              </ButtonV2>
            </div>
          </section>
        </div>
      </form>

      <DiscardChangesDialog
        open={discardOpen}
        onKeepEditing={() => setDiscardOpen(false)}
        onDiscard={() => {
          setDiscardOpen(false);
          setDirty(false);
          navigate(backDestination);
        }}
      />
    </div>
  );
}
