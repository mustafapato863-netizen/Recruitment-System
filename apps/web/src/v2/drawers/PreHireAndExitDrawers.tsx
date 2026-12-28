import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, CircleCheck, ClipboardCheck, Clock, FileSignature, ShieldCheck, TriangleAlert } from 'lucide-react';
import { isScorecardSubmitted } from '../../utils/scorecardStatus';
import { useAuth } from '../../auth/AuthContext';
import { DrawerV2 } from '../../components/v2/Drawer';
import { ButtonV2 } from '../../components/v2/Button';
import { InputV2, SelectV2, TextareaV2 } from '../../components/v2/Field';
import { StageFormSection } from './StageFormSection';
import {
  addNote, candidateName, createHiringCase, gateState, isoDate, moveStage,
  recordActualJoining, rejectionReasons, setJoiningCheck, submitHiringCase,
  updateHiringJoining, updatePlannedJoiningDate,
  type FileStage, needsReasonNote, OTHER_NOTE_MIN,
} from '../api/applicationFile';
import { SYSTEM_REJECTION_REASONS } from '../api/gates';
import {
  ApplicationStagePage, FormError, Gate, Note, TZ, advanceTo, drawerSearch, errorText, useSubmit,
  type DrawerProps, type StageCursor,
} from './fileDrawerShared';

/* ── E21 Pre-hire checklist ─────────────────────────────────────────────── */
/** E21: the checklist is the job's required checks. Final approval and actual joining are separate. */
export function PreHireDrawer({ file, onDone }: DrawerProps) {
  const { user } = useAuth();
  const app = file.workspace.application;
  const gate = gateState(file);
  const s = useSubmit(onDone);
  const [checks, setChecks] = useState(file.joiningChecks);
  const [expiry, setExpiry] = useState<Record<string, string>>({});
  const [docPick, setDocPick] = useState<Record<string, string>>({});
  const [actualJoiningDate, setActualJoiningDate] = useState(() => new Date().toLocaleDateString('en-CA', { timeZone: TZ }));
  const [plannedJoiningDate, setPlannedJoiningDate] = useState(() => file.hiring?.plannedJoiningDate?.slice(0, 10) ?? '');
  const [postponeReason, setPostponeReason] = useState('');
  const [joiningOutcome, setJoiningOutcome] = useState<'Joined' | 'Postponed' | 'No-show'>('Joined');
  const [busyType, setBusyType] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [savingDate, setSavingDate] = useState(false);
  const [checkErr, setCheckErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [partialNotice, setPartialNotice] = useState<string | null>(null);
  const cursorRef = useRef<StageCursor>({ id: app.id, stage: app.stage as FileStage, version: app.version });
  const caseIdRef = useRef<string | null>(file.hiring?.id ?? null);
  const checksKnown = !gate.unknown.joining;
  const offerKnown = !gate.unknown.offer;
  const hiringKnown = !gate.unknown.hiring;
  const readiness = file.workspace.readiness ?? app.readiness;
  const assessmentRequired = file.hiring?.assessmentRequired !== false && (
    Boolean(readiness?.missingRequirements.some((r) => r.code === 'GATE_ASSESSMENT_INCOMPLETE'))
    || Boolean(readiness?.completedRequirements.some((r) => r.code === 'GATE_ASSESSMENT_INCOMPLETE'))
    || file.interviews.some((i) => i.stageContext === 'Pre-Hire')
    || file.hiring?.assessmentRequired === true
  );
  const allDone = checksKnown && checks.length > 0 && checks.every((c) => c.verified);
  const inOffer = cursorRef.current.stage === 'Offer';
  const status = file.hiring?.status ?? '';
  const canRecord = Boolean(user?.permissions?.includes('RECORD_ACTUAL_JOINING'));
  const waitingApproval = status === 'Pending Final Approval';
  const awaiting = status === 'Awaiting Joining' || status === 'Postponed';
  const joined = cursorRef.current.stage === 'Joined' || status === 'Joined';
  const savePlannedDate = async () => {
    const hiringId = caseIdRef.current ?? file.hiring?.id;
    if (!hiringId || !plannedJoiningDate || joined) return;
    setSavingDate(true);
    setCheckErr(null);
    setNotice(null);
    try {
      await updatePlannedJoiningDate(hiringId, { plannedJoiningDate: isoDate(plannedJoiningDate) ?? `${plannedJoiningDate}T00:00:00.000Z` });
      setNotice('Expected joining date updated.');
    } catch (e) { setCheckErr(errorText(e)); } finally { setSavingDate(false); }
  };
  const toggle = async (type: (typeof checks)[number]['type'], verified: boolean, expiryDate?: string, documentId?: string) => {
    if (joined) return;
    setBusyType(type); setCheckErr(null);
    try {
      setChecks(await setJoiningCheck(app.id, type, {
        verified,
        ...(expiryDate ? { expiryDate: isoDate(expiryDate) } : {}),
        ...(verified && documentId ? { documentId } : {}),
      }));
    } catch (e) { setCheckErr(errorText(e)); } finally { setBusyType(null); }
  };
  const record = async () => {
    const hiringId = caseIdRef.current ?? file.hiring?.id;
    if (!hiringId || joined) return;
    if (joiningOutcome === 'Joined') {
      if (!actualJoiningDate) {
        setCheckErr('Pick the actual joining date.');
        return;
      }
      setRecording(true); setCheckErr(null); setNotice(null);
      try {
        const result = await recordActualJoining(hiringId, isoDate(actualJoiningDate) ?? `${actualJoiningDate}T00:00:00.000Z`);
        if (result.alreadyJoined) {
          setNotice('This hire was already recorded. The completed-hire count did not change.');
          return;
        }
        onDone();
      } catch (e) { setCheckErr(errorText(e)); } finally { setRecording(false); }
      return;
    }
    if (joiningOutcome === 'Postponed' && !postponeReason.trim()) {
      setCheckErr('Write a reason for postponing the joining date.');
      return;
    }
    setRecording(true); setCheckErr(null); setNotice(null);
    try {
      await updateHiringJoining(hiringId, {
        status: joiningOutcome,
        ...(joiningOutcome === 'Postponed' && plannedJoiningDate ? { plannedJoiningDate: isoDate(plannedJoiningDate) ?? `${plannedJoiningDate}T00:00:00.000Z` } : {}),
        ...(postponeReason.trim() ? { reason: postponeReason.trim() } : {}),
      });
      onDone();
    } catch (e) { setCheckErr(errorText(e)); } finally { setRecording(false); }
  };
  const primary = inOffer
    ? <ButtonV2 onClick={() => {
        if (!offerKnown || !gate.offerAccepted) return;
        void s.run(async () => {
          if (cursorRef.current.stage === 'Offer') await advanceTo(cursorRef, 'Pre-Hire');
          if (!caseIdRef.current && file.offer) {
            try {
              const created = await createHiringCase(file.offer.id);
              if (created?.id) caseIdRef.current = created.id;
            } catch (err) {
              setPartialNotice('File moved to Pre-hire, but opening the hiring case did not finish. Retry to open the hiring case without moving the stage again.');
              throw err;
            }
          }
        });
      }} loading={s.busy} disabled={!offerKnown || !gate.offerAccepted}>Move to Pre-hire</ButtonV2>
    : waitingApproval
      ? <ButtonV2 disabled>Waiting for final approval</ButtonV2>
      : awaiting && canRecord
        ? <ButtonV2 onClick={() => { if (!hiringKnown || !checksKnown) return; void record(); }} loading={recording} disabled={!hiringKnown || (joiningOutcome === 'Joined' && !allDone)}>
            {joiningOutcome === 'Joined' ? 'Record actual joining' : joiningOutcome === 'Postponed' ? 'Postpone joining' : 'Mark no-show'}
          </ButtonV2>
        : awaiting
          ? <ButtonV2 disabled>Waiting for the responsible recruiter</ButtonV2>
          : joined
            ? <ButtonV2 disabled>Joined (terminal)</ButtonV2>
            : <ButtonV2 onClick={() => { if (!checksKnown || !hiringKnown || !offerKnown) return; void s.run(async () => {
                if (!caseIdRef.current) {
                  if (!file.offer) throw new Error('An accepted offer is required before final approval.');
                  caseIdRef.current = (await createHiringCase(file.offer.id)).id;
                }
                try {
                  await submitHiringCase(caseIdRef.current);
                } catch (err) {
                  setPartialNotice('Hiring case is open, but submitting for final approval did not finish. Retry to submit without creating a duplicate hiring case.');
                  throw err;
                }
              }); }} loading={s.busy} disabled={!allDone || cursorRef.current.stage !== 'Pre-Hire' || !hiringKnown || !offerKnown}>Submit for final approval</ButtonV2>;
  return (
    <ApplicationStagePage open onClose={onDone} kicker="Pre-hire" title={`Pre-hire checklist — ${candidateName(app)}`}
      primaryAction={primary}
      secondaryAction={<ButtonV2 kind="secondary" onClick={onDone}>Close</ButtonV2>}>
      <div className="rf2-drawer-form rf2-stage-form">
        <ol className="rf2-decide__steps rf2-decide__steps--4" aria-label="Pre-hire steps">
          <li data-state={inOffer ? (gate.offerAccepted ? 'done' : 'current') : 'done'}>
            <FileSignature aria-hidden="true" /> 1. Offer accepted
          </li>
          <li data-state={inOffer ? 'later' : allDone ? 'done' : 'current'}>
            <ShieldCheck aria-hidden="true" /> 2. Checks ({checks.filter((c) => c.verified).length}/{checks.length})
          </li>
          <li data-state={awaiting || joined ? 'done' : waitingApproval ? 'current' : 'later'}>
            <ClipboardCheck aria-hidden="true" /> 3. Final approval
          </li>
          <li data-state={joined ? 'done' : awaiting ? 'current' : 'later'}>
            <CircleCheck aria-hidden="true" /> 4. Record joining
          </li>
        </ol>
        {partialNotice ? <Note tone="warning">{partialNotice}</Note> : null}
        {inOffer ? <ul className="rf2-gates" aria-label="Gate to Pre-hire"><Gate ok={gate.offerAccepted} unknown={gate.unknown.offer} label="The candidate accepted the offer" hint="record the answer first" /></ul> : null}
        {!checksKnown ? <Note tone="warning">Joining checks could not be checked. Verification and final approval stay off so a failed read is not treated as a job with no checks.</Note> : null}
        {!hiringKnown ? <Note tone="warning">Hiring could not be checked. A new hiring case is not opened from this view.</Note> : null}
        {waitingApproval ? <Note>Submitted for final hiring approval. Waiting on the final hiring approver before the responsible recruiter can record actual joining.</Note> : null}
        {awaiting ? <Note>{canRecord ? 'Final hiring approval is complete. Record actual joining once the candidate starts.' : 'Final hiring approval is complete. Waiting on the responsible recruiter to record actual joining.'}</Note> : null}
        {!joined && !inOffer && file.hiring?.id ? (
          <StageFormSection headingLevel={2} title="Expected joining date" icon={CalendarClock}>
            <div className="rf2-drawer-form__row">
              <InputV2 label="Expected joining date" type="date" value={plannedJoiningDate} onChange={(e) => setPlannedJoiningDate(e.target.value)} />
              <ButtonV2 kind="secondary" size="sm" loading={savingDate} disabled={!plannedJoiningDate} onClick={() => void savePlannedDate()}>Save expected date</ButtonV2>
            </div>
          </StageFormSection>
        ) : null}
        {awaiting && canRecord ? (
          <StageFormSection headingLevel={2} title="Day-one joining outcome" icon={CalendarClock} tone="success">
            <SelectV2 label="Joining status" value={joiningOutcome} onChange={(e) => setJoiningOutcome(e.target.value as 'Joined' | 'Postponed' | 'No-show')}>
              <option value="Joined">Joined (confirmed start)</option>
              <option value="Postponed">Postponed (new expected date)</option>
              <option value="No-show">No-show</option>
            </SelectV2>
            {joiningOutcome === 'Joined' ? (
              <InputV2 label="Actual joining date" type="date" required value={actualJoiningDate} onChange={(e) => setActualJoiningDate(e.target.value)} />
            ) : null}
            {joiningOutcome === 'Postponed' ? (
              <>
                <InputV2 label="New expected joining date" type="date" value={plannedJoiningDate} onChange={(e) => setPlannedJoiningDate(e.target.value)} />
                <TextareaV2 label="Reason for postponement" required rows={2} value={postponeReason} onChange={(e) => setPostponeReason(e.target.value)} placeholder="Explain why the joining date moved." />
              </>
            ) : null}
            {joiningOutcome === 'No-show' ? (
              <TextareaV2 label="No-show note (optional)" rows={2} value={postponeReason} onChange={(e) => setPostponeReason(e.target.value)} />
            ) : null}
          </StageFormSection>
        ) : null}
        {assessmentRequired ? (
          <StageFormSection headingLevel={2} title="Pre-hire assessment interview" icon={CalendarClock}>
            {(() => {
              const assessments = file.interviews.filter(
                (i) => i.stageContext === 'Pre-Hire' && i.status !== 'Cancelled' && i.status !== 'No-show',
              );
              if (assessments.length === 0) {
                return (
                  <p className="rf2-file__muted">
                    No pre-hire assessment interview scheduled.{' '}
                    <Link className="rf2-link" to={drawerSearch(undefined, 'schedule') + '&context=prehire'}>Schedule assessment interview</Link>
                  </p>
                );
              }
              return (
                <ul className="rf2-approvals" aria-label="Pre-hire assessment interviews">
                  {assessments.map((iv) => {
                    const cards = (file.scorecards[iv.id] ?? []).filter(isScorecardSubmitted);
                    const expected = iv.attendees?.length ?? 0;
                    const done = expected > 0 ? cards.length >= expected : cards.length > 0;
                    return (
                      <li key={iv.id}>
                        <strong>{iv.title}</strong> · {done ? 'Evaluation complete' : `${cards.length}/${expected || 1} scorecards submitted`}{' '}
                        <Link className="rf2-link" to={`/interviews/${encodeURIComponent(iv.id)}/scorecard`}>Open SGH form</Link>
                      </li>
                    );
                  })}
                </ul>
              );
            })()}
          </StageFormSection>
        ) : null}
        <StageFormSection headingLevel={2} title="Joining checks" icon={ShieldCheck}>
          <ul className="rf2-checklist" aria-label="Joining checks">
            {checks.map((row) => {
              const ok = Boolean(row.verified);
              const needsExpiry = row.type === 'SCFHS_LICENCE' && !ok;
              const linkedDoc = row.documentId ? file.documents.find((d) => d.id === row.documentId) : undefined;
              return (
                <li key={row.type} className="rf2-checklist__item" data-done={ok}>
                  <span>{ok ? <CircleCheck aria-hidden="true" /> : <Clock aria-hidden="true" />} {row.label}
                    {ok && row.verifiedBy ? <span className="rf2-checklist__by"> · verified by {row.verifiedBy.name}{row.verifiedAt ? `, ${new Date(row.verifiedAt).toLocaleDateString('en-GB', { timeZone: TZ, day: 'numeric', month: 'short' })}` : ''}</span> : null}
                    {ok && row.expiryDate ? <span className="rf2-checklist__by"> · expires {new Date(row.expiryDate).toLocaleDateString('en-GB', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' })}</span> : null}
                    {ok && row.documentId ? <span className="rf2-checklist__by"> · evidence: {linkedDoc ? linkedDoc.name : row.documentId}</span> : null}</span>
                  {!ok && file.documents.length > 0 ? (
                    <SelectV2 label={`Evidence document (${row.label})`} value={docPick[row.type] ?? ''} onChange={(e) => setDocPick((prev) => ({ ...prev, [row.type]: e.target.value }))}>
                      <option value="">None selected</option>
                      {file.documents.map((doc) => <option key={doc.id} value={doc.id}>{doc.name} ({doc.type})</option>)}
                    </SelectV2>
                  ) : null}
                  {needsExpiry ? <InputV2 label={`${row.label} expiry`} type="date" value={expiry[row.type] ?? ''} onChange={(e) => setExpiry((prev) => ({ ...prev, [row.type]: e.target.value }))} /> : null}
                  {joined ? null : ok
                    ? <ButtonV2 kind="tertiary" size="sm" loading={busyType === row.type} onClick={() => void toggle(row.type, false)} aria-label={`Undo ${row.label} verified`}>Undo</ButtonV2>
                    : <ButtonV2 kind="secondary" size="sm" loading={busyType === row.type} disabled={needsExpiry && !expiry[row.type]} onClick={() => void toggle(row.type, true, expiry[row.type], docPick[row.type])} aria-label={`Mark ${row.label} verified`}>Mark verified</ButtonV2>}
                </li>
              );
            })}
          </ul>
        </StageFormSection>
        {checksKnown && checks.length === 0 ? <Note tone="warning">This job has no required checks on the file yet.</Note> : null}
        <Note>Verified checks are recorded on the file. They are not joining. The responsible recruiter records joining once, after final approval.</Note>
        {notice ? <p className="rf2-drawer-form__note" role="status">{notice}</p> : null}
        <FormError text={checkErr ?? s.error} />
      </div>
    </ApplicationStagePage>
  );
}

/* ── E22 Reject with a reason ───────────────────────────────────────────── */
export function RejectDrawer({ file, onClose, onDone }: DrawerProps) {
  const app = file.workspace.application;
  const [reasons, setReasons] = useState<string[]>(SYSTEM_REJECTION_REASONS);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [errs, setErrs] = useState<{ reason?: string; note?: string }>({});
  const [partialNotice, setPartialNotice] = useState<string | null>(null);
  const cursorRef = useRef<StageCursor>({ id: app.id, stage: app.stage as FileStage, version: app.version });
  const rejectedRef = useRef<boolean>(false);
  const s = useSubmit(onDone, ['reason', 'note']);
  useEffect(() => {
    rejectionReasons().then((list) => setReasons(Array.from(new Set([...list, ...SYSTEM_REJECTION_REASONS])))).catch(() => undefined);
  }, []);
  const other = needsReasonNote(reason);
  const submit = () => {
    const next: { reason?: string; note?: string } = {};
    if (!reason) next.reason = 'Pick a reason. Rejected needs a reason from the list.';
    // #21: "Other" needs a short note (400 REASON_REQUIRED, field "note"); it is stored as "Other: <note>".
    if (other && note.trim().length < OTHER_NOTE_MIN) next.note = 'Say why in a short note (at least 3 characters). "Other" needs it.';
    setErrs(next);
    if (next.reason || next.note) return;
    void s.run(async () => {
      if (other) { await moveStage(cursorRef.current, 'Rejected', reason, note); return; }
      if (!rejectedRef.current) {
        await moveStage(cursorRef.current, 'Rejected', reason);
        rejectedRef.current = true;
      }
      if (note.trim()) {
        try {
          await addNote(app.id, `Rejected (${reason}): ${note.trim()}`);
        } catch (err) {
          setPartialNotice('File closed as Rejected, but saving the rejection note did not finish. Retry to save the note without rejecting again.');
          throw err;
        }
      }
    });
  };
  const noteErr = errs.note ?? s.at('note') ?? (s.server.code === 'REASON_REQUIRED' ? s.server.message ?? undefined : undefined);
  return (
    <DrawerV2 open onClose={onClose} confirmClose={() => !s.busy} kicker="Reject" title={`Reject — ${candidateName(app)}`} subtitle={`${app.positionTitle ?? ''} · ${app.stage}`}
      primaryAction={<ButtonV2 kind="danger" onClick={submit} loading={s.busy}>Reject</ButtonV2>}
      secondaryAction={<ButtonV2 kind="secondary" onClick={onClose} disabled={s.busy}>Cancel</ButtonV2>}>
      <div className="rf2-drawer-form rf2-stage-form">
        {partialNotice ? <Note tone="warning">{partialNotice}</Note> : null}
        <StageFormSection title="Rejection details" icon={TriangleAlert} tone="danger">
          <SelectV2 label="Reason" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Choose a reason" error={errs.reason ?? s.at('reason')}>
            {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
          </SelectV2>
          <TextareaV2 label={other ? 'Note' : 'Note (optional)'} required={other} rows={3} value={note} onChange={(e) => setNote(e.target.value)} error={noteErr}
            hint={other ? 'Required for "Other". Saved with the reason as "Other: <note>".' : 'Saved as a note on the file.'} />
        </StageFormSection>
        <Note>
          {app.stage === 'Applied' || app.stage === 'Screening'
            ? `The file closes and its history stays. Rejecting from ${app.stage} for suitability also counts as a completed CV screening.`
            : 'The file closes. Its history stays.'}
        </Note>
        <FormError text={s.server.code === 'REASON_REQUIRED' && noteErr ? null : s.error} />
      </div>
    </DrawerV2>
  );
}
