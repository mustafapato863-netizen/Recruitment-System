import { toFormErrs } from './formErrors';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, CircleCheck, GitBranch, Info, LogOut, PencilLine, Plus, RotateCw, ShieldCheck } from 'lucide-react';
import { ButtonV2, DrawerV2, EmptyStateV2, InputV2, SelectV2, SkeletonV2 } from '../../components/v2';
import { useAuth } from '../../auth/AuthContext';
import {
  applyWorkflowRule,
  canonicalStageTypeValue,
  createPipeline,
  createStage,
  fetchPipeline,
  fetchWorkflowRules,
  isExit,
  isSingleTemplate,
  normStageKey,
  previewWorkflowRule,
  renameStage,
  reorderStages,
  STAGE_INFO,
  STAGE_PRESETS,
  STAGE_TYPE_OPTIONS,
  stageInfo,
  withNextStage,
  updateStage,
  WORKFLOW_RULE_REASON_MAX,
  type PipelineStage,
  type PipelineTemplate,
  type WorkflowImpact,
  type WorkflowPosition,
} from './configApi';
import { AdminWorkspaceHeader } from './AdminWorkspaceHeader';
import { useCachedResource } from '../api/useCachedResource';
import '../styles/v2-layout.css';
import './admin.css';

/** A05 Pipeline template (Admin seat): ONE template; stages can be added or renamed, never deleted or added as a second template. */
export function PipelineV2() {
  const [attempt, setAttempt] = useState(0);
  const [editing, setEditing] = useState<PipelineStage | null>(null);
  const [adding, setAdding] = useState(false);
  const [quickBusy, setQuickBusy] = useState<'prehire' | 'hired' | 'both' | null>(null);
  const [note, setNote] = useState<{ tone: 'success' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [reviewingRules, setReviewingRules] = useState(false);
  const pipelineRes = useCachedResource<{ template: PipelineTemplate; stages: PipelineStage[] } | null>({
    key: 'admin:pipeline',
    attempt,
    fetcher: fetchPipeline,
  });
  const data = pipelineRes.kind === 'ready' ? pipelineRes.data : undefined;
  const error = pipelineRes.kind === 'error'
    ? ((pipelineRes.error as { message?: string })?.message || 'Something went wrong.')
    : null;
  const create = async () => {
    setBusy(true);
    try { await createPipeline(); setNote({ tone: 'success', text: 'Default pipeline created.' }); }
    catch (e) { setNote({ tone: 'info', text: isSingleTemplate(e) ? 'There is already one pipeline template — showing it.' : (e as { message?: string })?.message || 'Could not create.' }); }
    finally { setBusy(false); setAttempt((n) => n + 1); }
  };
  const stages = data?.stages.filter((s) => !isExit(s)) ?? [];
  const exits = data?.stages.filter(isExit) ?? [];
  const gateCount = stages.filter((s) => Boolean(stageInfo(stages, s)?.gate)).length;
  const hasPreHire = stages.some((s) => normStageKey(s.name) === 'pre-hire');
  const hasHired = stages.some(
    (s) => s.isHiredStage === true || ['joined', 'hired'].includes(normStageKey(s.name)),
  );
  const quickAddStandard = async (which: 'prehire' | 'hired' | 'both') => {
    if (!data || quickBusy) return;
    setQuickBusy(which);
    try {
      const needPre = (which === 'prehire' || which === 'both') && !hasPreHire;
      const needHired = (which === 'hired' || which === 'both') && !hasHired;
      if (needPre) {
        await createStage(data.template.id, { name: 'Pre-hire', stageType: 'Pre-Hire', isHiredStage: false });
      }
      if (needHired) {
        await createStage(data.template.id, { name: 'Hired', stageType: 'Joined', isHiredStage: true });
      }
      const addedLabel = needPre && needHired ? 'Stages “Pre-hire” and “Hired” added.' : needPre ? 'Stage “Pre-hire” added.' : 'Stage “Hired” added.';
      setNote({ tone: 'success', text: addedLabel });
      setAttempt((n) => n + 1);
    } catch (e) {
      setNote({ tone: 'info', text: (e as { message?: string })?.message || 'Could not add stage.' });
    } finally {
      setQuickBusy(null);
    }
  };
  return (
    <div className="rf2-jobs rf2-admin">
      {!reviewingRules ? (
        <>
          <AdminWorkspaceHeader
            group="Recruitment Setup"
            title="Pipeline template"
            subtitle="Maintain the canonical hiring stages, exit reasons and position joining checklists."
          />
          {note ? <p className="rf2-inline-note" data-tone={note.tone} role="status">{note.tone === 'success' ? <CircleCheck aria-hidden="true" /> : <Info aria-hidden="true" />} {note.text}</p> : null}
          {data === undefined && !error ? <SkeletonV2 lines={6} label="Loading pipeline…" /> : null}
          {error ? <div role="alert"><EmptyStateV2 title="Could not load the pipeline" body={error} action={<ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setAttempt((n) => n + 1)}>Try again</ButtonV2>} /></div> : null}
          {data === null ? <EmptyStateV2 title="No pipeline template yet" body="Create the one default template every job uses." action={<ButtonV2 icon={<Plus />} loading={busy} onClick={() => void create()}>Create the template</ButtonV2>} /> : null}
          {data ? (
            <>
              <ul className="rf2-admin-kpis rf2-admin-kpis--3" aria-label="Pipeline overview">
                <li className="rf2-admin-kpi">
                  <span className="rf2-admin-kpi__icon" aria-hidden="true"><GitBranch /></span>
                  <span className="rf2-admin-kpi__copy">
                    <span className="rf2-admin-kpi__value">{stages.length}</span>
                    <span className="rf2-admin-kpi__label">Active stages</span>
                    <span className="rf2-admin-kpi__sub">{data.template.name}</span>
                  </span>
                </li>
                <li className="rf2-admin-kpi">
                  <span className="rf2-admin-kpi__icon" data-tone="warning" aria-hidden="true"><ShieldCheck /></span>
                  <span className="rf2-admin-kpi__copy">
                    <span className="rf2-admin-kpi__value">{gateCount}</span>
                    <span className="rf2-admin-kpi__label">Enforced gates</span>
                    <span className="rf2-admin-kpi__sub">Server-verified transitions</span>
                  </span>
                </li>
                <li className="rf2-admin-kpi">
                  <span className="rf2-admin-kpi__icon" data-tone="danger" aria-hidden="true"><LogOut /></span>
                  <span className="rf2-admin-kpi__copy">
                    <span className="rf2-admin-kpi__value">{exits.length}</span>
                    <span className="rf2-admin-kpi__label">Exit stages</span>
                    <span className="rf2-admin-kpi__sub">Reachable from any stage</span>
                  </span>
                </li>
              </ul>
              <section className="rf2-panel rf2-admin__card" aria-labelledby="stages-h">
                <div className="rf2-row-between rf2-admin__head">
                  <div className="rf2-admin__head-copy">
                    <h2 id="stages-h" className="rf2-jtable__name">Stages</h2>
                    <span className="rf2-jtable__sub">{stages.length} stages · {data.template.name}</span>
                  </div>
                  <div className="rf2-admin__actions">
                    <ButtonV2 kind="secondary" size="sm" icon={<Plus />} onClick={() => setAdding(true)}>Add stage</ButtonV2>
                  </div>
                </div>
                <div className="rf2-pipeline-flow" aria-hidden="true">
                  {stages.map((s, i) => (
                    <span key={`flow-${s.id}`} style={{ display: 'contents' }}>
                      <span className="rf2-pipeline-flow__step">
                        <span className="rf2-admin__num">{i + 1}</span>
                        <span>{s.name}</span>
                      </span>
                      {i < stages.length - 1 ? <ArrowRight className="rf2-pipeline-flow__arrow" /> : null}
                    </span>
                  ))}
                </div>
                {(!hasPreHire || !hasHired) ? (
                  <div className="rf2-admin__quick-stages">
                    <span className="rf2-jtable__sub">Missing standard final stages:</span>
                    {!hasPreHire && !hasHired ? (
                      <ButtonV2 kind="secondary" size="sm" icon={<Plus />} loading={quickBusy === 'both'} disabled={quickBusy !== null} onClick={() => void quickAddStandard('both')}>
                        Add Pre-hire &amp; Hired
                      </ButtonV2>
                    ) : null}
                    {!hasPreHire ? (
                      <ButtonV2 kind="tertiary" size="sm" icon={<Plus />} loading={quickBusy === 'prehire'} disabled={quickBusy !== null} onClick={() => void quickAddStandard('prehire')}>
                        Add Pre-hire
                      </ButtonV2>
                    ) : null}
                    {!hasHired ? (
                      <ButtonV2 kind="tertiary" size="sm" icon={<Plus />} loading={quickBusy === 'hired'} disabled={quickBusy !== null} onClick={() => void quickAddStandard('hired')}>
                        Add Hired
                      </ButtonV2>
                    ) : null}
                  </div>
                ) : null}
                <ol className="rf2-admin__stages">
                  {stages.map((s, i) => { const info = stageInfo(stages, s); return (
                    <li key={s.id} className="rf2-admin__stage">
                      <span className="rf2-admin__num" aria-hidden="true">{i + 1}</span>
                      <p className="rf2-jtable__name">{s.name}</p>
                      {s.behaviorCode ? <span className="rf2-chip rf2-chip--neutral">{s.behaviorCode}</span> : null}
                      <div><p className="rf2-field__label">Drawer</p><p className="rf2-jtable__sub">{info?.drawer ?? '—'}</p></div>
                      <div><p className="rf2-field__label">Actions</p><p className="rf2-jtable__sub">{info?.actions || '—'}</p>
                        {info?.gate ? <p className="rf2-admin__gate"><ShieldCheck aria-hidden="true" /> {info.gate}</p> : null}</div>
                      <ButtonV2 kind="tertiary" size="sm" icon={<PencilLine />} onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}>Edit</ButtonV2>
                    </li>
                  ); })}
                </ol>
              </section>
              <section className="rf2-panel rf2-admin__card" aria-labelledby="exits-h">
                <div className="rf2-row-between rf2-admin__head"><h2 id="exits-h" className="rf2-jtable__name">Exits</h2><span className="rf2-jtable__sub">Reachable from any stage · listed under “Closed for this job”</span></div>
                {exits.length === 0 ? <p className="rf2-jtable__sub rf2-admin__pad">No exit stages on this template. Rejected and Withdrawn are still reachable from the file.</p> : (
                  <ul className="rf2-admin__stages">
                    {exits.map((s) => (
                      <li key={s.id} className="rf2-admin__stage rf2-admin__stage--exit">
                        <LogOut aria-hidden="true" className="rf2-admin__exit" />
                        <p className="rf2-jtable__name">{s.name}</p>
                        <p className="rf2-jtable__sub">{stageInfo(stages, s)?.drawer ?? '—'}</p>
                        <ButtonV2 kind="tertiary" size="sm" icon={<PencilLine />} onClick={() => setEditing(s)} aria-label={`Edit ${s.name}`}>Edit</ButtonV2>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          ) : null}
          <p className="rf2-inline-note"><Info aria-hidden="true" /> Stages can be added or renamed and exits can be renamed, never deleted, and there is no second template. Hold lives on the job; Cancelled lives on the requisition — neither is a stage.</p>
        </>
      ) : null}
      <JoiningRules onReviewOpenChange={setReviewingRules} />
      {!reviewingRules && adding && data ? (
        <AddStageDrawer
          templateId={data.template.id}
          stages={stages}
          exits={exits}
          onClose={() => setAdding(false)}
          onDone={(m) => { setAdding(false); setNote({ tone: 'success', text: m }); setAttempt((n) => n + 1); }}
        />
      ) : null}
      {!reviewingRules && editing && data ? (
        <StageDrawer
          stage={editing}
          stages={stages}
          exits={exits}
          templateId={data.template.id}
          onClose={() => setEditing(null)}
          onDone={(m) => { setEditing(null); setNote({ tone: 'success', text: m }); setAttempt((n) => n + 1); }}
        />
      ) : null}
    </div>
  );
}

type RuleProfile = 'technical' | 'clinical';
/** Empty until the user picks a proposal. Null metadata keeps the historical checks, so it is not Standard. */
type ProposedProfile = RuleProfile | '';

function profileOf(row: WorkflowPosition | undefined): ProposedProfile {
  return row?.profile === 'clinical' || row?.profile === 'technical' ? row.profile : '';
}
function profileLabel(profile: RuleProfile): string {
  return profile === 'clinical' ? 'Licence-required' : 'Standard';
}
function checklistText(profile: RuleProfile): string {
  return profile === 'clinical' ? 'ID · Signed contract · SCFHS licence' : 'ID · Signed contract';
}
function storedChecklist(profile: WorkflowPosition['profile']): string {
  if (profile === 'clinical') return 'Stored checklist: Clinical — ID, signed contract and SCFHS licence.';
  if (profile === 'technical') return 'Stored checklist: Standard — ID and signed contract.';
  return 'Stored checklist: none yet. New cases keep the historical checks until a profile is saved.';
}

/** Configure a position checklist here, review the impact, then save. Protected jobs stay preview-only. */
function JoiningRules({ onReviewOpenChange }: { onReviewOpenChange?: (open: boolean) => void }) {
  const { user } = useAuth();
  const canSave = (user?.permissions ?? []).includes('MASTER_DATA_MANAGE');
  const [positions, setPositions] = useState<WorkflowPosition[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [positionId, setPositionId] = useState('');
  const [profile, setProfile] = useState<ProposedProfile>('');
  const [impact, setImpact] = useState<WorkflowImpact | null>(null);
  const [reviewed, setReviewed] = useState<{ positionId: string; profile: RuleProfile } | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const returningFromReview = useRef(false);
  useLayoutEffect(() => {
    if (reviewOpen) {
      // The launcher is below the pipeline list. Its scroll position can
      // otherwise leave the page's Back control behind the sticky header.
      document.scrollingElement?.scrollTo?.({ top: 0, behavior: 'instant' });
      returningFromReview.current = true;
    } else if (returningFromReview.current) {
      returningFromReview.current = false;
      reviewTrigger.current?.focus();
    }
  }, [reviewOpen]);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState<{ positionId: string; profile: RuleProfile } | null>(null);
  const [checking, setChecking] = useState(false);
  const selectionRef = useRef<{ positionId: string; profile: ProposedProfile }>({ positionId: '', profile: '' });
  const requestId = useRef(0);
  const previewingRef = useRef(false);
  const savingRef = useRef(false);
  const checkingRef = useRef(false);
  const unconfirmedRef = useRef<{ positionId: string; profile: RuleProfile } | null>(null);
  const loadGen = useRef(0);
  selectionRef.current = { positionId, profile };
  unconfirmedRef.current = unconfirmed;

  useEffect(() => {
    const gen = ++loadGen.current;
    let live = true;
    setLoadError(null);
    setPositions(null);
    fetchWorkflowRules()
      .then((doc) => {
        if (!live || gen !== loadGen.current) return;
        const rows = doc.positions ?? [];
        setPositions(rows);
        setLoadError(null);
        const selectedId = selectionRef.current.positionId;
        if (!rows.some((row) => row.id === selectedId)) {
          const first = rows[0];
          const nextProfile = profileOf(first);
          selectionRef.current = { positionId: first?.id ?? '', profile: nextProfile };
          setPositionId(first?.id ?? '');
          setProfile(nextProfile);
        }
      })
      .catch((e: { message?: string }) => {
        if (!live || gen !== loadGen.current) return;
        setPositions(null);
        setLoadError(e?.message || 'Could not load joining rules.');
      });
    return () => { live = false; };
  }, [loadAttempt]);

  const showReviewPage = (open: boolean) => {
    setReviewOpen(open);
    onReviewOpenChange?.(open);
  };
  const dropInFlight = () => {
    requestId.current += 1;
    previewingRef.current = false;
    setPreviewing(false);
    setImpact(null);
    setReviewed(null);
    showReviewPage(false);
    setReason('');
    setReasonError(null);
    setApplyError(null);
    setSaved(null);
  };
  const closeReview = () => {
    setImpact(null);
    setReviewed(null);
    showReviewPage(false);
    setReason('');
    setReasonError(null);
    if (!unconfirmedRef.current) setApplyError(null);
  };
  const chooseJob = (id: string) => {
    if (savingRef.current || unconfirmedRef.current) return;
    const nextProfile = profileOf((positions ?? []).find((row) => row.id === id));
    selectionRef.current = { positionId: id, profile: nextProfile };
    dropInFlight();
    setPositionId(id);
    setProfile(nextProfile);
    setError(null);
  };
  const chooseProfile = (next: RuleProfile) => {
    if (savingRef.current || unconfirmedRef.current) return;
    selectionRef.current = { positionId, profile: next };
    dropInFlight();
    setProfile(next);
    setError(null);
  };
  const review = async () => {
    if (!positionId || previewingRef.current || savingRef.current || checkingRef.current || unconfirmedRef.current) return;
    if (profile !== 'technical' && profile !== 'clinical') {
      setError('Choose a checklist profile before reviewing the impact.');
      return;
    }
    const request = ++requestId.current;
    const requested = { positionId, profile };
    previewingRef.current = true;
    setPreviewing(true);
    setError(null);
    setApplyError(null);
    try {
      const next = await previewWorkflowRule(requested.positionId, requested.profile);
      if (request !== requestId.current) return;
      if (selectionRef.current.positionId !== requested.positionId || selectionRef.current.profile !== requested.profile) return;
      setImpact(next);
      setReviewed(requested);
      showReviewPage(true);
      setReason('');
      setReasonError(null);
      setSaved(null);
    } catch (e) {
      if (request !== requestId.current) return;
      setImpact(null);
      setReviewed(null);
      showReviewPage(false);
      setError((e as { message?: string })?.message || 'Could not preview this rule.');
    } finally {
      if (request === requestId.current) {
        previewingRef.current = false;
        setPreviewing(false);
      }
    }
  };
  const noteUnconfirmed = (requested: { positionId: string; profile: RuleProfile }) => {
    unconfirmedRef.current = requested;
    setUnconfirmed(requested);
    setApplyError('The joining rule could not be confirmed from the saved positions. It is not shown as saved.');
  };
  const checkSaved = async () => {
    const requested = unconfirmedRef.current;
    if (!requested || checkingRef.current || savingRef.current) return;
    const gen = ++loadGen.current;
    checkingRef.current = true;
    setChecking(true);
    setApplyError(null);
    try {
      const fresh = await fetchWorkflowRules();
      if (gen !== loadGen.current) return;
      const rows = fresh.positions ?? [];
      setPositions(rows);
      setLoadError(null);
      const persisted = rows.find((row) => row.id === requested.positionId);
      if (persisted?.profile === requested.profile) {
        unconfirmedRef.current = null;
        setUnconfirmed(null);
        selectionRef.current = { positionId: requested.positionId, profile: requested.profile };
        setPositionId(requested.positionId);
        setProfile(requested.profile);
        setSaved(`Joining rule saved for ${persisted.title}. Stored checklist is ${profileLabel(requested.profile)}.`);
        closeReview();
        return;
      }
      unconfirmedRef.current = null;
      setUnconfirmed(null);
      setApplyError('The joining rule was not saved. The position still shows its previous checklist.');
    } catch {
      if (gen !== loadGen.current) return;
      noteUnconfirmed(requested);
    } finally {
      if (gen === loadGen.current) {
        checkingRef.current = false;
        setChecking(false);
      }
    }
  };
  const confirm = async () => {
    if (savingRef.current || checkingRef.current || unconfirmedRef.current || !impact || !reviewed) return;
    if (!canSave || !impact.applyAllowed) return;
    if (reviewed.positionId !== positionId || reviewed.profile !== profile) {
      setApplyError('Review the impact again before saving.');
      return;
    }
    const trimmed = reason.trim();
    if (!trimmed) {
      setReasonError('Enter a reason.');
      return;
    }
    if (trimmed.length > WORKFLOW_RULE_REASON_MAX) {
      setReasonError('Use 500 characters or fewer.');
      return;
    }
    const requested = reviewed;
    const gen = ++loadGen.current;
    savingRef.current = true;
    setSaving(true);
    setApplyError(null);
    setReasonError(null);
    setSaved(null);
    let applied = false;
    try {
      await applyWorkflowRule(requested.positionId, requested.profile, trimmed);
      applied = true;
      const fresh = await fetchWorkflowRules();
      if (gen !== loadGen.current) return;
      const rows = fresh.positions ?? [];
      setPositions(rows);
      const persisted = rows.find((row) => row.id === requested.positionId);
      if (persisted?.profile === requested.profile) {
        setProfile(requested.profile);
        setSaved(`Joining rule saved for ${persisted.title}. Stored checklist is ${profileLabel(requested.profile)}.`);
        closeReview();
        return;
      }
      setApplyError('The joining rule was not saved. The position still shows its previous checklist.');
    } catch (e) {
      if (gen !== loadGen.current) return;
      if (applied) {
        noteUnconfirmed(requested);
        return;
      }
      const fe = toFormErrs(e, { reason: 'reason' }, 'Could not save this joining rule.');
      setReasonError(fe.reason ?? null);
      setApplyError(fe.form ?? null);
    } finally {
      if (gen === loadGen.current) {
        savingRef.current = false;
        setSaving(false);
      }
    }
  };
  const selected = positions?.find((row) => row.id === positionId) ?? null;
  const awaitingResult = Boolean(unconfirmed);
  const canConfirm = Boolean(canSave && impact?.applyAllowed && reviewed && !awaitingResult);
  if (reviewOpen && impact && reviewed) {
    return (
      <DrawerV2
        open
        presentation="page"
        closeLabel="Back to pipeline"
        onClose={closeReview}
        confirmClose={() => !savingRef.current && !checkingRef.current}
        kicker="Joining rules"
        title="Review joining-rule changes"
        subtitle="Check affected jobs before confirming a new checklist profile."
        primaryAction={awaitingResult
          ? <ButtonV2 icon={<RotateCw />} loading={checking} onClick={() => { void checkSaved(); }}>Check saved result</ButtonV2>
          : canConfirm ? <ButtonV2 icon={<CircleCheck />} loading={saving} onClick={() => { void confirm(); }}>Confirm rule change</ButtonV2> : undefined}
        secondaryAction={<ButtonV2 kind="secondary" disabled={saving || checking} onClick={closeReview}>Cancel</ButtonV2>}
      >
        <div className="rf2-admin__rules">
          <dl className="rf2-admin__rule-facts">
            <dt>Selected job</dt>
            <dd>{impact.positionTitle}</dd>
            <dt>Required profile</dt>
            <dd>{checklistText(reviewed.profile)}</dd>
            <dt>New cases</dt>
            <dd>Use the new profile after save. {impact.openCasesAdoptingProfile.length} open {impact.openCasesAdoptingProfile.length === 1 ? 'case' : 'cases'}.</dd>
            <dt>Accepted / existing cases</dt>
            <dd>Keep their recorded checklist and verification history. {impact.preservedSnapshots} accepted {impact.preservedSnapshots === 1 ? 'case' : 'cases'}.</dd>
            <dt>Final hiring approval</dt>
            <dd>Required for every hire · unchanged</dd>
          </dl>
          <p className="rf2-inline-note" data-tone={impact.applyAllowed ? 'info' : 'warning'}><Info aria-hidden="true" /> {impact.message}</p>
          {impact.vacancies.length ? (
            <div className="rf2-admin__card">
              <table className="rf2-jtable" aria-label="Jobs on this position">
                <thead><tr><th scope="col">Job</th><th scope="col">Status</th><th scope="col">Seats</th><th scope="col">Result</th></tr></thead>
                <tbody>
                  {impact.vacancies.map((vacancy) => (
                    <tr key={vacancy.code}>
                      <th scope="row">{vacancy.code}</th>
                      <td>{vacancy.status}</td>
                      <td>{vacancy.joinedHeadcount}/{vacancy.approvedHeadcount}</td>
                      <td>{vacancy.protected ? 'Preview only' : 'Status and seats unchanged'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="rf2-jtable__sub">This position has no jobs.</p>}
          {canConfirm ? (
            <InputV2 label="Reason" required maxLength={WORKFLOW_RULE_REASON_MAX} value={reason} disabled={saving} error={reasonError ?? undefined} hint="Required before this checklist is saved." onChange={(e) => { setReason(e.target.value); setReasonError(null); }} />
          ) : null}
          {!canSave ? <p className="rf2-jtable__sub">You can review this impact. Saving needs the master-data manage permission.</p> : null}
          {applyError ? <p className="rf2-form-error" role="alert">{applyError}</p> : null}
        </div>
      </DrawerV2>
    );
  }
  return (
    <section className="rf2-panel rf2-admin__card" aria-labelledby="rule-h">
      <div className="rf2-row-between rf2-admin__head">
        <div>
          <h2 id="rule-h" className="rf2-jtable__name">Joining checks by job</h2>
          <p className="rf2-jtable__sub">The required checklist follows the job configuration.</p>
        </div>
      </div>
      <div className="rf2-admin__pad rf2-admin__rules">
        <p className="rf2-jtable__name">Standard profile · Technical / administration</p>
        <p className="rf2-jtable__sub">ID and a signed contract. A professional licence is not required.</p>
        <p className="rf2-jtable__name">Clinical profile · Licence-required</p>
        <p className="rf2-jtable__sub">ID, a signed contract, and an SCFHS licence. Licence review stays limited to the assigned specialist.</p>
        <p className="rf2-jtable__sub">Final hiring approval stays required for every hire. Accepted cases keep their recorded checklist and history. Changing a profile shows affected jobs before saving.</p>
        <div className="rf2-admin__rule-lock">
          <p className="rf2-field__label">Licence reviewer permission</p>
          <p>Assigned licence checks only</p>
        </div>
        {positions === null && !loadError ? <SkeletonV2 lines={2} label="Loading positions…" /> : null}
        {loadError ? (
          <div role="alert">
            <p className="rf2-form-error">{loadError}</p>
            <div className="rf2-admin__rule-actions">
              <ButtonV2 kind="secondary" icon={<RotateCw />} onClick={() => setLoadAttempt((n) => n + 1)}>Try again</ButtonV2>
            </div>
          </div>
        ) : null}
        {positions && positions.length === 0 ? <p className="rf2-jtable__sub">No positions are available for a joining rule.</p> : null}
        {selected ? (
          <>
            <p className="rf2-jtable__sub">{storedChecklist(selected.profile)}</p>
            <div className="rf2-admin__rule-fields">
              <SelectV2 label="Job" value={positionId} disabled={saving || awaitingResult} onChange={(e) => chooseJob(e.target.value)}>
                {positions?.map((row) => <option key={row.id} value={row.id}>{row.title}</option>)}
              </SelectV2>
              <SelectV2 label="Checklist profile" value={profile} disabled={saving || awaitingResult} placeholder={profile === '' ? 'Choose profile' : undefined} onChange={(e) => { const value = e.target.value; if (value === 'clinical' || value === 'technical') chooseProfile(value); }}>
                <option value="technical">Standard</option>
                <option value="clinical">Licence-required</option>
              </SelectV2>
            </div>
            <div className="rf2-admin__rule-actions">
              <ButtonV2 ref={reviewTrigger} kind="secondary" icon={<ShieldCheck />} loading={previewing} disabled={saving || awaitingResult} onClick={() => { void review(); }}>Review impact</ButtonV2>
            </div>
          </>
        ) : null}
        {unconfirmed && !reviewOpen ? (
          <div role="alert">
            <p className="rf2-form-error">The joining rule could not be confirmed from the saved positions. It is not shown as saved.</p>
            <div className="rf2-admin__rule-actions">
              <ButtonV2 kind="secondary" icon={<RotateCw />} loading={checking} onClick={() => { void checkSaved(); }}>Check saved result</ButtonV2>
            </div>
          </div>
        ) : null}
        {applyError && !reviewOpen && !unconfirmed ? <p className="rf2-form-error" role="alert">{applyError}</p> : null}
        {error ? <p className="rf2-form-error" role="alert">{error}</p> : null}
        {saved ? <p className="rf2-inline-note" data-tone="success" role="status"><CircleCheck aria-hidden="true" /> {saved}</p> : null}
      </div>
    </section>
  );
}

function AddStageDrawer({
  templateId,
  stages,
  exits,
  onClose,
  onDone,
}: {
  templateId: string;
  stages: PipelineStage[];
  exits: PipelineStage[];
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const existingKeys = new Set([...stages, ...exits].map((s) => normStageKey(s.name)));
  const missingPresets = STAGE_PRESETS.filter((p) => !existingKeys.has(normStageKey(p.name)));
  const initialPreset = missingPresets[0] ?? { name: '', stageType: 'Custom', isHiredStage: false };
  const [name, setName] = useState(initialPreset.name);
  const [stageType, setStageType] = useState(initialPreset.stageType);
  const terminal = stages.find(s => s.isHiredStage || canonicalStageTypeValue(s.stageType) === 'Joined');
  const [placement, setPlacement] = useState(
    initialPreset.stageType === 'Custom' ? stages.find(s => s.stageType.toLowerCase() === 'offer')?.id ?? 'end' : 'end',
  );
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [behaviorCode, setBehaviorCode] = useState<string>('');
  const selectedBehavior = STAGE_INFO[normStageKey(behaviorCode || stageType)] ?? null;
  // The stage this one will sit in front of, so the preview names the real next step.
  const nextStageName = placement !== 'end' ? stages.find((s) => s.id === placement)?.name : undefined;

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) return setErr('Enter a stage name.');
    setBusy(true);
    setErr(null);
    try {
      const sortOrder = placement === 'end'
        ? stageType !== 'exit' && canonicalStageTypeValue(stageType) !== 'Joined' ? terminal?.sortOrder : undefined
        : stages.find((s) => s.id === placement)?.sortOrder;
      const isHiredStage = canonicalStageTypeValue(behaviorCode || stageType) === 'Joined';
      await createStage(templateId, {
        name: trimmed,
        stageType,
        ...(behaviorCode ? { behaviorCode } : {}),
        ...(sortOrder !== undefined ? { sortOrder } : {}),
        isHiredStage,
      });
      onDone(`Stage “${trimmed}” added.`);
    } catch (e) {
      const fe = toFormErrs(e, { name: 'name', stageType: 'stageType', behaviorCode: 'behaviorCode' }, 'Could not add stage.');
      setErr(fe.name ?? fe.stageType ?? fe.behaviorCode ?? fe.form ?? 'Could not add stage.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <DrawerV2
      open
      onClose={onClose}
      confirmClose={() => !busy}
      kicker="Pipeline template"
      title="Add stage"
      subtitle="Add a stage to this pipeline template without creating a second template."
      primaryAction={<ButtonV2 icon={<Plus />} loading={busy} disabled={!name.trim() || busy} onClick={() => void save()}>Add stage</ButtonV2>}
      secondaryAction={<ButtonV2 kind="secondary" disabled={busy} onClick={onClose}>Cancel</ButtonV2>}
    >
      <div className="rf2-admin__rules">
        {missingPresets.length > 0 ? (
          <div>
            <p className="rf2-field__label">Quick fill</p>
            <div className="rf2-admin__vars">
              {missingPresets.map((preset) => (
                <button
                  key={preset.name}
                  type="button"
                  className="rf2-admin__var"
                  onClick={() => {
                    setName(preset.name);
                    setStageType(preset.stageType);
                    setErr(null);
                  }}
                >
                  + {preset.name}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <InputV2
          label="Stage name"
          required
          placeholder="e.g. Pre-hire or Hired"
          value={name}
          disabled={busy}
          onChange={(e) => { setName(e.target.value); setErr(null); }}
          error={err ?? undefined}
        />
        <SelectV2
          label="Stage behavior"
          value={stageType}
          disabled={busy}
          onChange={(e) => { setStageType(e.target.value); setErr(null); }}
        >
          {STAGE_TYPE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </SelectV2>
        <SelectV2
          label="Semantic behavior code (optional)"
          value={behaviorCode}
          disabled={busy}
          onChange={(e) => { setBehaviorCode(e.target.value); setErr(null); }}
          hint="Pins workflow gates even if you rename this stage."
        >
          <option value="">Auto from stage type</option>
          {['Applied', 'Screening', 'Interview', 'Assessment', 'Offer', 'Pre-Hire', 'Joined', 'Rejected', 'Withdrawn', 'Custom'].map((code) => (
            <option key={code} value={code}>{code}</option>
          ))}
        </SelectV2>
        {stageType !== 'exit' && stages.length > 0 ? (
          <SelectV2
            label="Position in flow"
            value={placement}
            disabled={busy}
            onChange={(e) => setPlacement(e.target.value)}
          >
            <option value="end">{terminal ? 'Before ' + terminal.name : 'At end of active stages (after ' + stages[stages.length - 1]?.name + ')'}</option>
            {stages.filter(s => !terminal || s.sortOrder < terminal.sortOrder).map((s) => (
              <option key={s.id} value={s.id}>Before {s.name}</option>
            ))}
          </SelectV2>
        ) : null}
        {selectedBehavior ? (
          <p className="rf2-jtable__sub">
            Drawer: {selectedBehavior.drawer}{selectedBehavior.actions ? ` · Actions: ${withNextStage(selectedBehavior.actions, nextStageName)}` : ''}
          </p>
        ) : null}
      </div>
    </DrawerV2>
  );
}

function StageDrawer({
  stage,
  stages,
  exits,
  templateId,
  onClose,
  onDone,
}: {
  stage: PipelineStage;
  stages: PipelineStage[];
  exits: PipelineStage[];
  templateId: string;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const [name, setName] = useState(stage.name);
  const initialType = canonicalStageTypeValue(stage.stageType, stage.isHiredStage);
  const [stageType, setStageType] = useState(initialType);
  const initialBehavior = stage.behaviorCode ?? '';
  const [behaviorCode, setBehaviorCode] = useState(initialBehavior);
  const initialIndex = stages.findIndex((s) => s.id === stage.id);
  const [orderIndex, setOrderIndex] = useState(initialIndex >= 0 ? String(initialIndex) : '0');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const nameChanged = name.trim() !== stage.name;
  const typeChanged = stageType !== initialType;
  const behaviorChanged = behaviorCode !== initialBehavior;
  const orderChanged = initialIndex >= 0 && Number(orderIndex) !== initialIndex;
  const dirty = nameChanged || typeChanged || behaviorChanged || orderChanged;

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) return setErr('Enter a name.');
    setBusy(true);
    setErr(null);
    try {
      if (nameChanged && !typeChanged && !behaviorChanged) {
        await renameStage(templateId, stage.id, trimmed);
      } else if (nameChanged || typeChanged || behaviorChanged) {
        const isHiredStage = canonicalStageTypeValue(behaviorCode || stageType) === 'Joined';
        await updateStage(templateId, stage.id, {
          ...(nameChanged ? { name: trimmed } : {}),
          ...(typeChanged ? { stageType, isHiredStage } : {}),
          ...(behaviorChanged ? { behaviorCode: behaviorCode || null } : {}),
        });
      }
      if (orderChanged && initialIndex >= 0) {
        const reorderedActive = stages.filter((s) => s.id !== stage.id);
        reorderedActive.splice(Number(orderIndex), 0, stage);
        await reorderStages(templateId, [...reorderedActive, ...exits].map((s) => s.id));
      }
      onDone(nameChanged && !typeChanged && !behaviorChanged && !orderChanged ? `Stage renamed to “${trimmed}”.` : `Stage “${trimmed}” updated.`);
    } catch (e) {
      const fe = toFormErrs(e, { name: 'name', stageType: 'stageType', behaviorCode: 'behaviorCode' }, 'Could not save.');
      setErr(fe.name ?? fe.stageType ?? fe.behaviorCode ?? fe.form ?? 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <DrawerV2
      open
      onClose={onClose}
      confirmClose={() => !busy}
      kicker="Pipeline template"
      title={`Edit ${stage.name}`}
      primaryAction={<ButtonV2 icon={<CircleCheck />} loading={busy} disabled={!dirty || busy} onClick={() => void save()}>Save stage</ButtonV2>}
      secondaryAction={<ButtonV2 kind="secondary" disabled={busy} onClick={onClose}>Cancel</ButtonV2>}
    >
      <div className="rf2-admin__rules">
        <InputV2 label="Stage name" required value={name} disabled={busy} onChange={(e) => { setName(e.target.value); setErr(null); }} error={err ?? undefined} hint="The stage keeps its gates and history. It cannot be deleted." />
        <SelectV2 label="Stage behavior" value={stageType} disabled={busy} onChange={(e) => { setStageType(e.target.value); setErr(null); }}>
          {STAGE_TYPE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </SelectV2>
        <SelectV2 label="Semantic behavior code" value={behaviorCode} disabled={busy} onChange={(e) => { setBehaviorCode(e.target.value); setErr(null); }} hint="Pins workflow gates even if you rename this stage.">
          <option value="">Auto from stage type</option>
          {['Applied', 'Screening', 'Interview', 'Assessment', 'Offer', 'Pre-Hire', 'Joined', 'Rejected', 'Withdrawn', 'Custom'].map((code) => (
            <option key={code} value={code}>{code}</option>
          ))}
        </SelectV2>
        {initialIndex >= 0 && stages.length > 1 ? (
          <SelectV2 label="Position in flow" value={orderIndex} disabled={busy} onChange={(e) => setOrderIndex(e.target.value)}>
            {stages.map((_, idx) => (
              <option key={idx} value={String(idx)}>Step {idx + 1}</option>
            ))}
          </SelectV2>
        ) : null}
      </div>
    </DrawerV2>
  );
}
