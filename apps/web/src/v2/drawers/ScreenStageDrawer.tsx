import { InformationWhatsApp } from '../components/InformationWhatsApp';
import { screeningPlan } from '../drawers/fileDrawerShared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ClipboardCheck, DollarSign, MessageSquare } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { ButtonV2 } from '../../components/v2/Button';
import { InputV2, SelectV2, TextareaV2 } from '../../components/v2/Field';
import { StatusChip } from '../../components/v2/StatusChip';
import { StageFormSection } from './StageFormSection';
import { resolveScreeningOutcomeBehavior } from '@recruitflow/validation';
import {
  candidateName, fetchScreeningCatalog, fetchScreeningCatalogItems, gateState, loadScreeningContext, loadScreeningDraft, logScreening, moveStage,
  rejectionReasons, requestApplicationInformation, saveScreeningDraft,
  type FileStage, type ScreeningCatalogOption, type ScreeningContext, type ScreeningDraftLoad,
  needsReasonNote, OTHER_NOTE_MIN,
} from '../api/applicationFile';
import {
  CURRENCIES, FIT_BADGE, PERIODS, SCREEN_METHODS, SCREEN_NEXT_STEPS, SCREEN_OUTCOMES,
  computeSalaryFit, formatRange, todayInputDate,
} from '../pages/screeningShared';
import { SYSTEM_REJECTION_REASONS } from '../api/gates';
import {
  ApplicationStagePage, FormError, Note, errorText, useSubmit,
  type DrawerProps, type StageCursor,
} from './fileDrawerShared';

type DraftField =
  | 'outcome' | 'notes' | 'notice' | 'method' | 'evidenceSource' | 'nextStep' | 'screenedAt'
  | 'currentSalary' | 'expectedSalary' | 'salaryCurrency' | 'salaryPeriod' | 'infoNote' | 'followUpDate';

/* ── E14 Screen ─────────────────────────────────────────────────────────── */
export function ScreenDrawer({ file, onClose, onDone }: DrawerProps) {
  const { user } = useAuth();
  const canViewCurrentSalary = Boolean(
    user?.permissions?.includes('VIEW_CURRENT_SALARY') || user?.roles?.some((role) => role.code === 'ADMINISTRATOR'),
  );
  const app = file.workspace.application;
  const [screenMethods, setScreenMethods] = useState<string[]>([...SCREEN_METHODS]);
  const [screenOutcomes, setScreenOutcomes] = useState<string[]>([...SCREEN_OUTCOMES]);
  const [outcomeCatalog, setOutcomeCatalog] = useState<ScreeningCatalogOption[]>([]);
  const [screenNextSteps, setScreenNextSteps] = useState<string[]>([...SCREEN_NEXT_STEPS]);
  const [screenContext, setScreenContext] = useState<ScreeningContext | null>(null);
  const [outcome, setOutcome] = useState<string>('Passed');
  const [notes, setNotes] = useState('');
  const [notice, setNotice] = useState('');
  const [method, setMethod] = useState<string>('Phone');
  const [screenedAt, setScreenedAt] = useState<string>(() => todayInputDate());
  const [evidenceSource, setEvidenceSource] = useState('');
  const [currentSalary, setCurrentSalary] = useState('');
  const [expectedSalary, setExpectedSalary] = useState('');
  const [salaryCurrency, setSalaryCurrency] = useState('');
  const [salaryPeriod, setSalaryPeriod] = useState<'Monthly' | 'Annual' | ''>('');
  const [nextStep, setNextStep] = useState('');
  const [infoNote, setInfoNote] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [reasons, setReasons] = useState<string[]>(SYSTEM_REJECTION_REASONS);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectNote, setRejectNote] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftSaved, setDraftSaved] = useState(false);
  const [draftRead, setDraftRead] = useState<ScreeningDraftLoad | { status: 'loading' }>({ status: 'loading' });
  const [draftAttempt, setDraftAttempt] = useState(0);
  const [partialNotice, setPartialNotice] = useState<string | null>(null);
  const dirty = useRef<Set<DraftField>>(new Set());
  const currentAppId = useRef(app.id);
  currentAppId.current = app.id;
  const cursorRef = useRef<StageCursor>({ id: app.id, stage: app.stage as FileStage, version: app.version });
  const loggedKeyRef = useRef<string | null>(null);
  const idempotencyRef = useRef<{ screenKey: string; key: string } | null>(null);
  const s = useSubmit(onDone, [
    'notes', 'noticePeriodDays', 'outcome', 'method', 'evidenceSource', 'nextStep',
    'reason', 'note', 'screenedAt', 'currentSalary', 'expectedSalary', 'salaryCurrency', 'salaryPeriod',
  ]);
  const plan = screeningPlan(file);
  const canMove = ['Applied', 'Screening'].includes(cursorRef.current.stage);

  const gate = gateState(file);
  const screeningState = file.sections?.screening;
  const screeningUnknown = gate.unknown.screening;
  const draftKnown = draftRead.status === 'ready' || draftRead.status === 'empty';

  const draftFailed = !screeningUnknown && (draftRead.status === 'error' || draftRead.status === 'unavailable');
  const draftBlocked = screeningUnknown || !draftKnown;

  const draftLoadedRef = useRef<{ outcome: boolean; method: boolean }>({ outcome: false, method: false });
  const catalogDefaultsRef = useRef<{ outcome: string; method: string }>({ outcome: 'Passed', method: 'Phone' });

  useEffect(() => {
    let alive = true;
    rejectionReasons().then((list) => {
      if (alive) setReasons(Array.from(new Set([...list, ...SYSTEM_REJECTION_REASONS])));
    }).catch(() => undefined);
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
          catalogDefaultsRef.current.method = methods.includes('Phone') ? 'Phone' : methods[0];
          if (!dirty.current.has('method') && !draftLoadedRef.current.method) {
            setMethod((cur) => (methods.includes(cur) ? cur : methods[0]));
          }
        }
        if (outcomes.length > 0) {
          setScreenOutcomes(outcomes);
          const passedItem = outcomeItems.find((o) => resolveScreeningOutcomeBehavior(o) === 'PASSED');
          catalogDefaultsRef.current.outcome = passedItem?.name ?? (outcomes.includes('Passed') ? 'Passed' : outcomes[0]);
          if (!dirty.current.has('outcome') && !draftLoadedRef.current.outcome) {
            setOutcome((cur) => (outcomes.includes(cur) ? cur : catalogDefaultsRef.current.outcome));
          }
        }
        if (actions.length > 0) setScreenNextSteps(actions);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    dirty.current.clear();
    draftLoadedRef.current = { outcome: false, method: false };
    cursorRef.current = { id: app.id, stage: app.stage as FileStage, version: app.version };
    loggedKeyRef.current = null;
    idempotencyRef.current = null;
    setPartialNotice(null);
    setOutcome(catalogDefaultsRef.current.outcome);
    setNotes('');
    setNotice('');
    setMethod(catalogDefaultsRef.current.method);
    setScreenedAt(todayInputDate());
    setEvidenceSource('');
    setCurrentSalary('');
    setExpectedSalary('');
    setSalaryCurrency('');
    setSalaryPeriod('');
    setNextStep('');
    setInfoNote('');
    setFollowUpDate('');
    setRejectReason('');
    setRejectNote('');
    setDraftSaved(false);
  }, [app.id, app.stage, app.version]);

  useEffect(() => {
    let cancelled = false;
    loadScreeningContext(app.id)
      .then((ctx) => {
        if (cancelled) return;
        setScreenContext(ctx);
        const edited = dirty.current;
        const defaultCurrency = ctx.latestExpectedSalary?.currency ?? ctx.vacancySalaryRange?.currency ?? '';
        const defaultPeriod = ctx.latestExpectedSalary?.period ?? ctx.vacancySalaryRange?.period ?? '';
        if (!edited.has('salaryCurrency') && defaultCurrency) setSalaryCurrency(defaultCurrency);
        if (!edited.has('salaryPeriod') && (defaultPeriod === 'Monthly' || defaultPeriod === 'Annual')) setSalaryPeriod(defaultPeriod);
        if (!edited.has('expectedSalary') && ctx.latestExpectedSalary?.amount != null) {
          setExpectedSalary(String(ctx.latestExpectedSalary.amount));
        }
      })
      .catch(() => {
        if (!cancelled) setScreenContext(null);
      });
    return () => { cancelled = true; };
  }, [app.id]);

  useEffect(() => {
    let cancelled = false;
    const applicationId = app.id;
    if (screeningState?.status === 'unavailable') {
      setDraftRead({ status: 'unavailable' });
      return undefined;
    }
    setDraftRead({ status: 'loading' });
    void loadScreeningDraft(applicationId).then((result) => {
      if (cancelled) return;
      setDraftRead(result);
      if (result.status !== 'ready') return;
      const draft = result.draft;
      const edited = dirty.current;
      if (!edited.has('outcome')) {
        draftLoadedRef.current.outcome = true;
        setOutcome(draft.outcome);
      }
      if (!edited.has('notes')) setNotes(draft.notes ?? '');
      if (!edited.has('notice')) setNotice(draft.noticePeriodDays == null ? '' : String(draft.noticePeriodDays));
      if (!edited.has('method')) {
        const draftMethod = draft.method?.trim();
        if (draftMethod) {
          draftLoadedRef.current.method = true;
          setMethod(draftMethod);
        }
      }
      if (!edited.has('evidenceSource')) setEvidenceSource(draft.evidenceSource ?? '');
      if (!edited.has('nextStep')) setNextStep(draft.nextStep ?? '');
    });
    return () => { cancelled = true; };
  }, [app.id, draftAttempt, screeningState?.status]);

  const selectedOutcomeObj = outcomeCatalog.find((o) => o.name === outcome) ?? { name: outcome };
  const outcomeBehavior = resolveScreeningOutcomeBehavior(selectedOutcomeObj);
  const isPassedOutcome = outcomeBehavior === 'PASSED';
  const willMoveToInterview = canMove && isPassedOutcome && (nextStep === '' || nextStep === 'Move to interview');
  const willRequestInfo = canMove && (nextStep === 'Request information' || outcomeBehavior === 'INFO_REQUESTED');
  const willReject = canMove && (nextStep === 'Do not proceed' || outcomeBehavior === 'FAILED');
  const otherReject = needsReasonNote(rejectReason);
  const salaryFit = computeSalaryFit(expectedSalary, salaryCurrency, salaryPeriod, screenContext?.vacancySalaryRange);
  const fitBadge = FIT_BADGE[salaryFit];

  const saveDraft = () => {
    if (draftBlocked || draftBusy || s.busy) return;
    const applicationId = app.id;
    setDraftBusy(true);
    setDraftSaved(false);
    s.setError(null);
    void (async () => {
      try {
        await saveScreeningDraft(applicationId, {
          outcome,
          notes: notes.trim() || null,
          noticePeriodDays: notice.trim() === '' ? null : Number(notice),
          method: method.trim() || null,
          evidenceSource: evidenceSource.trim() || null,
          nextStep: nextStep.trim() || null,
          moveToInterview: isPassedOutcome && (nextStep === '' || nextStep === 'Move to interview'),
        });
        if (currentAppId.current === applicationId) setDraftSaved(true);
      } catch (e) {
        if (currentAppId.current === applicationId) s.setError(errorText(e));
      } finally {
        if (currentAppId.current === applicationId) setDraftBusy(false);
      }
    })();
  };
  const touch = (field: DraftField) => { dirty.current.add(field); };
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if (draftBlocked || draftBusy || s.busy) return;
    const next: Record<string, string> = {};
    if (!method.trim()) next.method = 'Choose how you screened.';
    if (!evidenceSource.trim()) next.evidenceSource = 'Write the evidence source.';
    if (!nextStep.trim()) next.nextStep = 'Choose the next step.';
    else if (nextStep === 'Move to interview' && !isPassedOutcome) next.nextStep = 'Only a passing screen outcome can move to Interview.';
    if (!notes.trim()) next.notes = 'Write the screen note. Interview needs a saved screen note.';

    const parsedSalary = expectedSalary.trim() === '' ? null : Number(expectedSalary);
    if (parsedSalary !== null && (!Number.isFinite(parsedSalary) || parsedSalary <= 0)) {
      next.expectedSalary = 'Expected salary must be a positive number.';
    }
    if (willMoveToInterview && (parsedSalary === null || !Number.isFinite(parsedSalary) || parsedSalary <= 0)) {
      next.expectedSalary = 'Expected salary is required before moving to Interview.';
    }
    const parsedCurrentSalary = currentSalary.trim() === '' ? null : Number(currentSalary);
    if (canViewCurrentSalary && parsedCurrentSalary !== null && (!Number.isFinite(parsedCurrentSalary) || parsedCurrentSalary < 0)) {
      next.currentSalary = 'Current salary must be a valid non-negative number.';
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
    if (nextStep === 'Do not proceed' && canMove) {
      if (!rejectReason) next.rejectReason = 'Pick a reason. Rejected needs a reason from the list.';
      if (otherReject && rejectNote.trim().length < OTHER_NOTE_MIN) next.rejectNote = 'Say why in a short note (at least 3 characters). "Other" needs it.';
    }
    setErrs(next);
    if (Object.keys(next).length) return;
    const includeDate = dirty.current.has('screenedAt') && Boolean(screenedAt.trim());
    const includeCurrentPay = canViewCurrentSalary && parsedCurrentSalary !== null;
    const includeExpectedPay = parsedSalary !== null;
    const screenKey = JSON.stringify({
      outcome,
      notes: notes.trim(),
      method: method.trim(),
      evidenceSource: evidenceSource.trim(),
      nextStep: nextStep.trim(),
      notice: notice.trim(),
      screenedAt: includeDate ? screenedAt : '',
      currentSalary: includeCurrentPay ? parsedCurrentSalary : null,
      expectedSalary: includeExpectedPay ? parsedSalary : null,
      salaryCurrency: includeCurrentPay || includeExpectedPay ? salaryCurrency : '',
      salaryPeriod: includeCurrentPay || includeExpectedPay ? salaryPeriod : '',
    });
    const alreadyInFile = file.screening.some((row) =>
      row.outcome === outcome
      && (row.notes ?? '').trim() === notes.trim()
      && (row.method ?? '').trim() === method.trim()
      && (row.evidenceSource ?? '').trim() === evidenceSource.trim()
      && (row.nextStep ?? '').trim() === nextStep.trim()
    );
    const idempotencyKey = idempotencyRef.current?.screenKey === screenKey
      ? idempotencyRef.current.key
      : (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `scr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
    idempotencyRef.current = { screenKey, key: idempotencyKey };
    void s.run(async () => {
      if (loggedKeyRef.current !== screenKey && !alreadyInFile) {
        await logScreening({
          applicationId: app.id,
          outcome,
          notes: notes.trim(),
          method: method.trim(),
          evidenceSource: evidenceSource.trim(),
          nextStep: nextStep.trim(),
          idempotencyKey,
          ...(includeDate ? { screenedAt: new Date(`${screenedAt}T12:00:00Z`).toISOString() } : {}),
          ...(notice ? { noticePeriodDays: Number(notice) } : {}),
          ...(includeCurrentPay ? { currentSalary: parsedCurrentSalary } : {}),
          ...(includeExpectedPay ? { expectedSalary: parsedSalary } : {}),
          ...((includeCurrentPay || includeExpectedPay) ? { salaryCurrency, salaryPeriod: salaryPeriod as 'Monthly' | 'Annual' } : {}),
        });
        loggedKeyRef.current = screenKey;
      } else {
        loggedKeyRef.current = screenKey;
      }
      if (nextStep === 'Move to interview' && canMove && isPassedOutcome) {
        try {
          await plan.advance(cursorRef);
        } catch (err) {
          setPartialNotice('Screening note saved, but moving to ' + plan.name + ' did not finish. Retry to complete the stage move without logging a duplicate screen.');
          throw err;
        }
      } else if (willRequestInfo) {
        try {
          await requestApplicationInformation(app.id, {
            note: infoNote.trim(),
            ...(followUpDate ? { followUpDate } : {}),
          });
        } catch (err) {
          setPartialNotice('Screening note saved, but requesting candidate information did not finish. Retry to complete the request.');
          throw err;
        }
      } else if (nextStep === 'Do not proceed' && canMove) {
        try {
          await moveStage(cursorRef.current, 'Rejected', rejectReason, otherReject ? rejectNote.trim() : undefined);
          cursorRef.current = { ...cursorRef.current, stage: 'Rejected', version: cursorRef.current.version + 1 };
        } catch (err) {
          setPartialNotice('Screening note saved, but closing the file as Rejected did not finish. Retry to complete the rejection without logging a duplicate screen.');
          throw err;
        }
      }
    });
  };
  const primaryLabel = willReject
    ? 'Save and reject'
    : willMoveToInterview
      ? 'Save and move to ' + plan.name
      : willRequestInfo
        ? 'Save and request information'
        : 'Save screen';
  return (
    <ApplicationStagePage open onClose={onClose} kicker="Screen" title={`Log screen — ${candidateName(app)}`} subtitle={`${app.positionTitle ?? ''} · ${cursorRef.current.stage}`}
      dirty={Boolean(notes.trim() || expectedSalary.trim() || currentSalary.trim())} discardBody="Discard your unsaved screening changes?"
      primaryAction={<ButtonV2 kind={willReject ? 'danger' : 'primary'} onClick={() => submit()} loading={s.busy} disabled={draftBusy || draftBlocked}>{primaryLabel}</ButtonV2>}
      secondaryAction={<ButtonV2 kind="secondary" onClick={onClose}>Cancel</ButtonV2>}>
      <form className="rf2-drawer-form rf2-stage-form" onSubmit={submit} noValidate>
        {screeningUnknown ? (
          screeningState?.status === 'loading' ? <Note>Loading screening. Saving stays off until this read finishes.</Note>
          : screeningState?.status === 'unavailable' ? <Note tone="warning">Screening is not available for this role. Saving is turned off so a failed read is not replaced.</Note>
          : <Note tone="warning">Screening could not be checked. Saving is turned off so a failed read is not replaced.</Note>
        ) : null}
        {!screeningUnknown && draftRead.status === 'loading' ? <Note>Loading screening draft. Saving stays off until this read finishes.</Note> : null}
        {!screeningUnknown && draftRead.status === 'unavailable' ? <Note tone="warning">The screening draft is not available for this role. Saving is turned off so a failed read is not replaced.</Note> : null}
        {!screeningUnknown && draftRead.status === 'error' ? (
          <Note tone="warning">
            {draftRead.failure === 'not-found' ? 'The screening draft could not be found for this file.' : draftRead.failure === 'transient' ? 'The screening draft could not be loaded. Try again.' : draftRead.message}
            {' '}Saving stays off until this read succeeds.
          </Note>
        ) : null}
        {draftFailed ? <ButtonV2 kind="secondary" onClick={() => { setDraftRead({ status: 'loading' }); setDraftAttempt((n) => n + 1); }}>Retry screening draft</ButtonV2> : null}
        {partialNotice ? <Note tone="warning">{partialNotice}</Note> : null}

        <div className="rf2-screen__layout">
          <section className="rf2-card" aria-labelledby="drawer-screen-details-h">
            <h2 id="drawer-screen-details-h" className="rf2-card__title">Screening evidence</h2>
            <StageFormSection title="Call & evidence" icon={ClipboardCheck}>
              <div className="rf2-drawer-form__row">
                <SelectV2 label="Outcome" value={outcome} onChange={(e) => { touch('outcome'); setOutcome(e.target.value); }} error={s.at('outcome')}>
                  {(outcome && !screenOutcomes.includes(outcome) ? [outcome, ...screenOutcomes] : screenOutcomes).map((item) => (
                    <option key={item} value={item}>{item === 'Passed' ? 'Pass' : item}</option>
                  ))}
                </SelectV2>
                <SelectV2 label="Method" required value={method} onChange={(e) => { touch('method'); setMethod(e.target.value); }} error={errs.method ?? s.at('method')}>
                  {(method && !screenMethods.includes(method) ? [method, ...screenMethods] : screenMethods).map((item) => <option key={item} value={item}>{item}</option>)}
                </SelectV2>
                <InputV2 label="Screening date" type="date" value={screenedAt} onChange={(e) => { touch('screenedAt'); setScreenedAt(e.target.value); }} error={s.at('screenedAt')} />
              </div>
              <div className="rf2-drawer-form__row">
                <InputV2 label="Evidence source" required placeholder="Screening call" maxLength={500} value={evidenceSource} onChange={(e) => { touch('evidenceSource'); setEvidenceSource(e.target.value); }} error={errs.evidenceSource ?? s.at('evidenceSource')} />
                <InputV2 label="Notice period (days)" type="number" min={0} max={3650} inputMode="numeric" placeholder="e.g. 30" value={notice} onChange={(e) => { touch('notice'); setNotice(e.target.value); }} error={s.at('noticePeriodDays')} />
              </div>
              <TextareaV2 label="Screen note" required value={notes} onChange={(e) => { touch('notes'); setNotes(e.target.value); }} error={errs.notes ?? s.at('notes')}
                placeholder="Document candidate readiness, key skills verified, availability, and takeaways…"
                hint="What you checked and what you found, with evidence. Required to move to Interview." rows={6} />
            </StageFormSection>
          </section>

          <div className="rf2-screen__side">
            <section className="rf2-card" aria-labelledby="drawer-salary-fit-h">
              <h2 id="drawer-salary-fit-h" className="rf2-card__title">Salary fit</h2>
              <StageFormSection title="Vacancy salary range vs candidate expectation" icon={DollarSign} tone="success">
                <div className="rf2-screen__salary-band">
                  <dl className="rf2-screen__salary-meta">
                    <dt>Approved vacancy salary range</dt>
                    <dd data-testid="drawer-vacancy-salary-range">{formatRange(screenContext?.vacancySalaryRange)}</dd>
                  </dl>
                  <div data-testid="drawer-salary-fit-status">
                    <StatusChip tone={fitBadge.tone} label={fitBadge.label} />
                  </div>
                </div>
                <div className="rf2-screen__salary-grid">
                  {canViewCurrentSalary ? (
                    <InputV2 label="Current salary" type="number" min={0} step="any" placeholder="Optional"
                      value={currentSalary} onChange={(e) => { touch('currentSalary'); setCurrentSalary(e.target.value); }}
                      error={errs.currentSalary ?? s.at('currentSalary')} hint="Authorized reviewers only." />
                  ) : null}
                  <InputV2 label="Expected salary" required={willMoveToInterview} type="number" min={0} step="any" placeholder="e.g. 12000"
                    value={expectedSalary} onChange={(e) => { touch('expectedSalary'); setExpectedSalary(e.target.value); }}
                    error={errs.expectedSalary ?? s.at('expectedSalary')}
                    hint={willMoveToInterview ? 'Required before moving to Interview.' : 'Optional — compared against vacancy salary range.'} />
                  <SelectV2 label="Currency" required={willMoveToInterview || Boolean(expectedSalary.trim() || currentSalary.trim())} value={salaryCurrency} onChange={(e) => { touch('salaryCurrency'); setSalaryCurrency(e.target.value); }}
                    error={errs.salaryCurrency ?? s.at('salaryCurrency')}>
                    <option value="">Select currency…</option>
                    {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </SelectV2>
                  <SelectV2 label="Salary period" required={willMoveToInterview || Boolean(expectedSalary.trim() || currentSalary.trim())} value={salaryPeriod} onChange={(e) => { touch('salaryPeriod'); setSalaryPeriod(e.target.value as 'Monthly' | 'Annual' | ''); }}
                    error={errs.salaryPeriod ?? s.at('salaryPeriod')}>
                    <option value="">Select period…</option>
                    {PERIODS.map((p) => <option key={p} value={p}>{p}</option>)}
                  </SelectV2>
                </div>
                <p className="rf2-screen__policy-note">
                  Out-of-range salary expectations remain informational and do not override your screening outcome.
                </p>
              </StageFormSection>
            </section>

            <section className="rf2-card" aria-labelledby="drawer-next-step-h">
              <h2 id="drawer-next-step-h" className="rf2-card__title">Decision &amp; next step</h2>
              <StageFormSection title="Workflow outcome" icon={MessageSquare}>
                <SelectV2 label="Next step" required placeholder="Choose next step" value={nextStep} onChange={(e) => { touch('nextStep'); setNextStep(e.target.value); }} error={errs.nextStep ?? s.at('nextStep')}>
                  {(nextStep && !screenNextSteps.includes(nextStep) ? [nextStep, ...screenNextSteps] : screenNextSteps).map((item) => <option key={item} value={item}>{item === 'Move to interview' && plan.name !== 'Interview' ? 'Move to ' + plan.name : item}</option>)}
                </SelectV2>
                {willRequestInfo ? (
                  <div className="rf2-drawer-form__row">
                    <TextareaV2 label="Information requested" required rows={2} value={infoNote}
                      onChange={(e) => { touch('infoNote'); setInfoNote(e.target.value); }}
                      error={errs.infoNote} placeholder="Clarify missing certificate, notice period, or portfolio link." />
                    <InputV2 label="Follow-up target date" type="date" value={followUpDate}
                      onChange={(e) => { touch('followUpDate'); setFollowUpDate(e.target.value); }} />
                  </div>
                ) : null}
                {willRequestInfo && app && <InformationWhatsApp key={app.id} app={app} request={infoNote} />}
                {willReject ? (
                  <>
                    <SelectV2 label="Rejection reason" required value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Choose a reason" error={errs.rejectReason ?? s.at('reason')}>
                      {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
                    </SelectV2>
                    {otherReject ? (
                      <TextareaV2 label="Rejection note" required rows={2} value={rejectNote} onChange={(e) => setRejectNote(e.target.value)} error={errs.rejectNote ?? s.at('note')}
                        hint='Required for "Other". Saved with the reason as "Other: <note>".' />
                    ) : null}
                  </>
                ) : null}
              </StageFormSection>
            </section>
          </div>
        </div>

        <div className="rf2-drawer-form__actions">
          <ButtonV2 kind="secondary" onClick={saveDraft} loading={draftBusy} disabled={s.busy || draftBlocked}>Save draft</ButtonV2>
          <Link className="rf2-btn rf2-btn--tertiary rf2-btn--md" to={`/applications/${encodeURIComponent(app.id)}/screening`}>Open full screening page</Link>
        </div>
        {draftSaved ? <Note>Draft saved. It stays private to you on this application.</Note> : null}
        <FormError text={s.error} />
      </form>
    </ApplicationStagePage>
  );
}
