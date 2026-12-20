import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, Clock, Copy, ExternalLink, FileSignature, MessageSquare, ShieldCheck } from 'lucide-react';
import { ButtonV2 } from '../../components/v2/Button';
import { InputV2, SelectV2, TextareaV2 } from '../../components/v2/Field';
import { StatusChip } from '../../components/v2/StatusChip';
import { StageFormSection } from './StageFormSection';
import {
  addNote, candidateName, createOfferDraft, createOfferRevision, gateState, isoDate, moveStage,
  offerTemplates, sendOffer, setOfferStatus, submitOffer,
  type ApplicationFile, type FileStage, type OfferTemplate, type OfferTerms, type SendChannel, type SendOfferResult,
} from '../api/applicationFile';
import { WITHDRAWN_BY_CANDIDATE_REASON } from '../api/gates';
import { formatWaitingDuration, roleLabel } from '../api/readiness';
import {
  ApplicationStagePage, FormError, Gate, Note, advanceTo, drawerSearch, errorText, useSubmit,
  type DrawerProps, type StageCursor,
} from './fileDrawerShared';

/* ── E17 Offer draft (NO pay) ───────────────────────────────────────────── */
function TermsFields({ terms, set, errs, at = () => undefined }: { terms: OfferTerms; set: (t: OfferTerms) => void; errs: Record<string, string>; at?: (...names: string[]) => string | undefined }) {
  return (
    <>
      <div className="rf2-drawer-form__row">
        <SelectV2 label="Contract" value={terms.contractType ?? ''} onChange={(e) => set({ ...terms, contractType: e.target.value || undefined })} placeholder="Choose" error={at('contractType')}>
          {['Full-time · 2 years', 'Full-time · 1 year', 'Full-time · open-ended', 'Part-time'].map((c) => <option key={c}>{c}</option>)}
        </SelectV2>
        <SelectV2 label="Probation" value={terms.probationPeriod ?? ''} onChange={(e) => set({ ...terms, probationPeriod: e.target.value || undefined })} placeholder="Choose" error={at('probationPeriod')}>
          {['3 months', '6 months', 'None'].map((c) => <option key={c}>{c}</option>)}
        </SelectV2>
      </div>
      <div className="rf2-drawer-form__row">
        <InputV2 label="Start date" type="date" required value={terms.proposedJoiningDate ?? ''} onChange={(e) => set({ ...terms, proposedJoiningDate: e.target.value || undefined })} error={errs.start ?? at('proposedJoiningDate')} />
        <InputV2 label="Offer valid until" type="date" value={terms.offerExpiry ?? ''} onChange={(e) => set({ ...terms, offerExpiry: e.target.value || undefined })} error={at('offerExpiry')} />
      </div>
      <InputV2 label="Work location" value={terms.workLocation ?? ''} onChange={(e) => set({ ...terms, workLocation: e.target.value || undefined })} error={at('workLocation')} />
    </>
  );
}

const PayNote = () => (
  <p className="rf2-drawer-form__note rf2-drawer-form__note--info" data-testid="pay-note">
    <ShieldCheck aria-hidden="true" /> <span>Pay is not shown to you. The approving manager sets and approves pay at the offer decision.</span>
  </p>
);

/** Current version of an offer (B5 offers carry status per version). */
const currentVersion = (o: ApplicationFile['offer']) => {
  if (!o) return null;
  const withId = o as ApplicationFile['offer'] & { currentVersionId?: string | null };
  return o.currentVersion
    ?? (withId.currentVersionId ? o.versions?.find((v) => v.id === withId.currentVersionId) : undefined)
    ?? o.versions?.[0]
    ?? null;
};

/** The Manager sent the version back (B7: Reject → version Changes Requested, offer Draft, file stays in Offer). */
export const sentBack = (o: ApplicationFile['offer']) => o?.status === 'Draft' && currentVersion(o)?.status === 'Changes Requested';
export const isWithdrawnVersion = (o: ApplicationFile['offer']) =>
  Boolean(o && (o.status === 'Withdrawn' || currentVersion(o)?.status === 'Withdrawn'));

function existingOfferAction(offer: NonNullable<ApplicationFile['offer']>, params?: URLSearchParams): { to: string; label: string } | null {
  const status = offer.status;
  if (isWithdrawnVersion(offer)) return { to: drawerSearch(params, 'offer', { revise: '1' }), label: 'Create new offer version' };
  if (status === 'Approved') return { to: drawerSearch(params, 'send'), label: 'Send offer' };
  if (status === 'Sent') return { to: drawerSearch(params, 'answer'), label: 'Record candidate answer' };
  if (status === 'Accepted') return { to: drawerSearch(params, 'prehire'), label: 'Move to Pre-hire' };
  if (status === 'Draft') return { to: drawerSearch(params, 'waiting'), label: 'Continue draft' };
  if (status === 'Pending Approval') return { to: drawerSearch(params, 'waiting'), label: 'View approval' };
  return null;
}

function existingOfferChip(offer: NonNullable<ApplicationFile['offer']>): { tone: 'success' | 'warning' | 'info' | 'neutral' | 'danger'; label: string } {
  const status = offer.status;
  if (isWithdrawnVersion(offer)) return { tone: 'danger', label: 'Withdrawn (rejected) — revise or close' };
  if (status === 'Pending Approval') return { tone: 'warning', label: 'Pending approval' };
  if (status === 'Approved') return { tone: 'success', label: 'Approved — ready to send' };
  if (status === 'Sent') return { tone: 'info', label: 'Sent — waiting on candidate' };
  if (status === 'Accepted') return { tone: 'success', label: 'Accepted' };
  if (status === 'Declined' || status === 'Expired') return { tone: 'danger', label: status };
  return { tone: 'neutral', label: status };
}

/** An offer that already exists. Opening ?drawer=offer must not start a second v1 or invent a scorecard gate. */
function ExistingOfferView({ file, offer, onClose, params }: { file: ApplicationFile; offer: NonNullable<ApplicationFile['offer']>; onClose: () => void; params?: URLSearchParams }) {
  const app = file.workspace.application;
  const version = currentVersion(offer);
  const chip = existingOfferChip(offer);
  const withdrawn = isWithdrawnVersion(offer);
  const action = ['Joined', 'Rejected', 'Withdrawn'].includes(app.stage) ? null : existingOfferAction(offer, params);
  const waitDuration = formatWaitingDuration({ pendingDurationHours: offer.pendingDurationHours, waitingSince: offer.pendingSince });
  const nextWho = offer.nextActor || roleLabel(offer.nextActorRole);
  return (
    <ApplicationStagePage open onClose={onClose} kicker={`Offer · v${version?.versionNumber ?? 1}`} title={`Offer overview — ${candidateName(app)}`}
      primaryAction={action ? <Link className="rf2-btn rf2-btn--primary rf2-btn--md" to={action.to}>{action.label}</Link> : undefined}
      secondaryAction={withdrawn && !['Joined', 'Rejected', 'Withdrawn'].includes(app.stage)
        ? <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={drawerSearch(params, 'reject')}>Close application</Link>
        : <ButtonV2 kind="secondary" onClick={onClose}>Close</ButtonV2>}>
      <div className="rf2-drawer-form rf2-stage-form">
        {withdrawn ? (
          <Note tone="warning">
            Offer v{version?.versionNumber ?? 1} was rejected and marked Withdrawn. Create a new offer version to propose revised terms, or close this application.
          </Note>
        ) : null}
        <StageFormSection headingLevel={2} title="Offer status & approvals" icon={FileSignature}>
          <p><StatusChip tone={chip.tone} label={chip.label} /> <strong>{offer.offerCode}</strong></p>
          {(offer.responsibleApprover?.name || waitDuration || nextWho) ? (
            <p className="rf2-file__muted">
              {[
                offer.responsibleApprover?.name ? `Approver: ${offer.responsibleApprover.name}` : null,
                waitDuration,
                nextWho ? `Next actor: ${nextWho}` : null,
              ].filter(Boolean).join(' · ')}
            </p>
          ) : null}
          <ul className="rf2-approvals" aria-label="Approvals">
            {(version?.approvals ?? []).map((approval) => <li key={approval.id}>{approval.approverName ?? 'Offer approver'} · {approval.status}{approval.comment ? ` · “${approval.comment}”` : ''}</li>)}
            {!version?.approvals?.length ? <li>{offer.status === 'Pending Approval' ? 'Waiting for approval' : 'No approval record'}</li> : null}
          </ul>
        </StageFormSection>
        <StageFormSection headingLevel={2} title="Offer details" icon={CalendarClock} tone="neutral">
          <dl className="rf2-terms">
            <dt>Start date</dt><dd>{version?.proposedJoiningDate?.slice(0, 10) ?? '—'}</dd>
            <dt>Offer valid until</dt><dd>{version?.offerExpiry?.slice(0, 10) ?? '—'}</dd>
            <dt>Contract</dt><dd>{version?.contractType ?? '—'}</dd>
            <dt>Probation</dt><dd>{version?.probationPeriod ?? '—'}</dd>
            <dt>Work location</dt><dd>{version?.workLocation ?? '—'}</dd>
          </dl>
        </StageFormSection>
        <PayNote />
      </div>
    </ApplicationStagePage>
  );
}

/** E17: create a Draft (no pay; CreateOfferDto has no grade/approver-note field) then POST /offers/:id/submit. From Expired or sent back: a new version, then submit. */
export function OfferDraftDrawer({ file, onClose, onDone, params }: DrawerProps) {
  const wantRevision = params?.get('revise') === '1';
  const revisable = Boolean(file.offer && (sentBack(file.offer) || file.offer.status === 'Expired' || (isWithdrawnVersion(file.offer) && wantRevision)));
  const activeOffer = file.offer && !revisable ? file.offer : null;
  if (activeOffer) return <ExistingOfferView file={file} offer={activeOffer} onClose={onClose} params={params} />;
  return <OfferDraftForm file={file} onClose={onClose} onDone={onDone} params={params} />;
}

function OfferDraftForm({ file, onClose, onDone }: DrawerProps) {
  const app = file.workspace.application;
  const prior = file.offer && (file.offer.status === 'Expired' || sentBack(file.offer) || isWithdrawnVersion(file.offer)) ? file.offer : null;
  const pv = currentVersion(prior);
  const [terms, setTerms] = useState<OfferTerms>(pv ? {
    contractType: pv.contractType ?? undefined, probationPeriod: pv.probationPeriod ?? undefined, proposedJoiningDate: pv.proposedJoiningDate?.slice(0, 10) ?? undefined,
    offerExpiry: undefined, workLocation: pv.workLocation ?? undefined,
  } : { workLocation: app.vacancyLocation ?? app.vacancyBranchName ?? undefined });
  const [note, setNote] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [partialNotice, setPartialNotice] = useState<string | null>(null);
  const cursorRef = useRef<StageCursor>({ id: app.id, stage: app.stage as FileStage, version: app.version });
  const savedOfferRef = useRef<{ key: string; offerId: string } | null>(null);
  const savedNoteRef = useRef<string | null>(null);
  const s = useSubmit(onDone, ['contractType', 'probationPeriod', 'proposedJoiningDate', 'offerExpiry', 'workLocation']);
  const gate = gateState(file);
  const needsMove = cursorRef.current.stage === 'Interview';
  const nextVersion = prior ? (pv?.versionNumber ?? 1) + 1 : 1;
  const back = prior && sentBack(prior) ? pv?.approvals?.find((x) => x.status === 'Rejected') : undefined;
  const submit = () => {
    const next: Record<string, string> = {};
    if (!terms.proposedJoiningDate) next.start = 'Pick the start date.';
    setErrs(next);
    if (Object.keys(next).length || gate.unknown.offer || (needsMove && (gate.unknown.scorecards || !gate.scorecard))) return;
    const termsKey = JSON.stringify({ priorId: prior?.id ?? null, terms });
    const noteKey = note.trim();
    void s.run(async () => {
      if (cursorRef.current.stage === 'Interview') await advanceTo(cursorRef, 'Offer');
      if (savedOfferRef.current?.key !== termsKey) {
        let offerId: string;
        if (prior) {
          await createOfferRevision(prior.id, {
            ...terms,
            ...(pv?.lockVersion !== undefined ? { expectedLockVersion: pv.lockVersion } : {}),
            ...(pv?.updatedAt ?? prior.updatedAt ? { expectedUpdatedAt: pv?.updatedAt ?? prior.updatedAt } : {}),
          });
          offerId = prior.id;
        } else {
          offerId = await createOfferDraft(app.id, terms);
        }
        savedOfferRef.current = { key: termsKey, offerId };
      }
      const offerId = savedOfferRef.current.offerId;
      if (noteKey && savedNoteRef.current !== noteKey) {
        try {
          await addNote(app.id, `Note to approver: ${noteKey}`);
          savedNoteRef.current = noteKey;
        } catch (err) {
          setPartialNotice('Offer draft saved, but saving the approver note did not finish. Retry to complete submission without creating a duplicate offer version.');
          throw err;
        }
      }
      try {
        const lockVer = prior ? (pv?.lockVersion ?? prior.lockVersion) : undefined;
        await submitOffer(offerId, lockVer !== undefined ? {
          expectedLockVersion: lockVer,
          ...(pv?.updatedAt ?? prior?.updatedAt ? { expectedUpdatedAt: pv?.updatedAt ?? prior?.updatedAt } : {}),
        } : undefined);
      } catch (err) {
        setPartialNotice('Offer draft saved, but submitting for approval did not finish. Retry to submit the saved draft without creating a duplicate offer version.');
        throw err;
      }
    });
  };
  return (
    <ApplicationStagePage open onClose={onClose} kicker={`Offer · Draft v${nextVersion}`} title={`${prior ? (sentBack(prior) ? 'Revise and resubmit' : 'New offer version') : 'Draft offer'} — ${candidateName(app)}`}
      primaryAction={<ButtonV2 onClick={submit} loading={s.busy} disabled={gate.unknown.offer || (needsMove && (gate.unknown.scorecards || !gate.scorecard))}>Submit for approval</ButtonV2>}
      secondaryAction={<ButtonV2 kind="secondary" onClick={onClose}>Cancel</ButtonV2>}>
      <div className="rf2-drawer-form rf2-stage-form">
        {partialNotice ? <Note tone="warning">{partialNotice}</Note> : null}
        {gate.unknown.offer ? <Note tone="warning">The offer could not be checked. A new draft stays unavailable so this failure is not treated as a missing offer.</Note> : null}
        {needsMove ? <ul className="rf2-gates" aria-label="Gate to Offer"><Gate ok={gate.scorecard} unknown={gate.unknown.scorecards} label="A scorecard is submitted" hint="submit or chase the scorecard first" /></ul> : null}
        {prior && sentBack(prior) ? <Note tone="warning">The manager sent v{pv?.versionNumber} back{back?.comment ? `: “${back.comment}”` : ''}. Change the terms and submit v{nextVersion}.</Note> : null}
        <StageFormSection headingLevel={2} title="Offer terms" icon={FileSignature}>
          <InputV2 label="Job" readOnly value={[app.positionTitle, app.vacancyBranchName].filter(Boolean).join(' · ')} />
          <TermsFields terms={terms} set={setTerms} errs={errs} at={s.at} />
        </StageFormSection>
        <StageFormSection headingLevel={2} title="Approval note" icon={MessageSquare} tone="success">
          <TextareaV2 label="Note to approver" rows={3} value={note} onChange={(e) => setNote(e.target.value)} hint="Saved as a note on the application file." />
        </StageFormSection>
        <Note>Saved as a Draft, then sent to the approving manager.</Note>
        <PayNote />
        <FormError text={s.error} />
      </div>
    </ApplicationStagePage>
  );
}

/* ── E18 Waiting on approval ────────────────────────────────────────────── */
export function WaitingDrawer({ file, onClose, onDone, params }: DrawerProps) {
  const app = file.workspace.application;
  const offer = file.offer;
  const v = currentVersion(offer);
  const s = useSubmit(onDone);
  const back = sentBack(offer);
  const withdrawn = isWithdrawnVersion(offer);
  const unsentDraft = offer?.status === 'Draft' && !back && !withdrawn;
  const sent = offer?.status === 'Sent';
  const waitDuration = offer ? formatWaitingDuration({ pendingDurationHours: offer.pendingDurationHours, waitingSince: offer.pendingSince }) : null;
  const nextWho = offer?.nextActor || roleLabel(offer?.nextActorRole);
  const chip = withdrawn ? { tone: 'danger' as const, label: 'Version rejected & withdrawn' }
    : back ? { tone: 'danger' as const, label: 'Sent back by the manager' }
    : unsentDraft ? { tone: 'neutral' as const, label: 'Draft — not submitted' }
    : sent ? { tone: 'info' as const, label: 'Sent — waiting on candidate' }
    : offer?.status === 'Approved' ? { tone: 'success' as const, label: 'Approved' }
    : { tone: 'warning' as const, label: 'Waiting on approver' };
  return (
    <ApplicationStagePage open onClose={onClose} kicker={`Offer · v${v?.versionNumber ?? 1}`} title={`${withdrawn ? 'Offer version withdrawn' : back ? 'Sent back' : unsentDraft ? 'Draft offer' : 'Waiting on approval'} — ${candidateName(app)}`}
      primaryAction={withdrawn ? <Link className="rf2-btn rf2-btn--primary rf2-btn--md" to={drawerSearch(params, 'offer', { revise: '1' })}>Create new offer version</Link>
        : back ? <Link className="rf2-btn rf2-btn--primary rf2-btn--md" to={drawerSearch(params, 'offer')}>Revise and resubmit</Link>
        : unsentDraft && offer ? <ButtonV2 onClick={() => {
            const lockVer = v?.lockVersion ?? offer.lockVersion;
            return s.run(() => submitOffer(offer.id, lockVer !== undefined ? { expectedLockVersion: lockVer, ...(v?.updatedAt ?? offer.updatedAt ? { expectedUpdatedAt: v?.updatedAt ?? offer.updatedAt } : {}) } : undefined));
          }} loading={s.busy}>Submit for approval</ButtonV2>
        : sent ? <Link className="rf2-btn rf2-btn--primary rf2-btn--md" to={drawerSearch(params, 'answer')}>Record candidate answer</Link>
        : <ButtonV2 onClick={onClose}>Back to the file</ButtonV2>}
      secondaryAction={withdrawn ? <Link className="rf2-btn rf2-btn--secondary rf2-btn--md" to={drawerSearch(params, 'reject')}>Close application</Link>
        : back || unsentDraft || sent ? <ButtonV2 kind="secondary" onClick={onClose}>Close</ButtonV2> : undefined}>
      <div className="rf2-drawer-form rf2-stage-form">
        <StageFormSection headingLevel={2} title="Approval progress" icon={Clock} tone={withdrawn || back ? 'warning' : offer?.status === 'Approved' ? 'success' : 'info'}>
          <p><StatusChip tone={chip.tone} label={chip.label} /> <strong>{offer?.offerCode}</strong></p>
          {(offer?.responsibleApprover?.name || waitDuration || nextWho) ? (
            <p className="rf2-file__muted">
              {[
                offer?.responsibleApprover?.name ? `Approver: ${offer.responsibleApprover.name}` : null,
                waitDuration,
                nextWho ? `Next actor: ${nextWho}` : null,
              ].filter(Boolean).join(' · ')}
            </p>
          ) : null}
          <ul className="rf2-approvals" aria-label="Approvals">
            {(v?.approvals ?? []).map((a) => <li key={a.id}>{a.approverName ?? 'Offer approver'} · {a.status}{a.comment ? ` · “${a.comment}”` : ''}</li>)}
            {!v?.approvals?.length && !unsentDraft && !withdrawn ? <li>Offer approver · Pending</li> : null}
          </ul>
        </StageFormSection>
        <StageFormSection headingLevel={2} title="Submitted terms" icon={FileSignature} tone="neutral">
          <dl className="rf2-terms">
            <dt>Start date</dt><dd>{v?.proposedJoiningDate?.slice(0, 10) ?? '—'}</dd>
            <dt>Contract</dt><dd>{v?.contractType ?? '—'}</dd>
            <dt>Probation</dt><dd>{v?.probationPeriod ?? '—'}</dd>
          </dl>
        </StageFormSection>
        {withdrawn ? <Note tone="warning">The manager rejected v{v?.versionNumber}, marking it Withdrawn. You cannot resubmit a withdrawn version — create a new version or close the application.</Note>
          : back ? <Note tone="warning">The manager requested changes on v{v?.versionNumber}. The offer is back in Draft and the file stays in Offer. Change the terms and submit again.</Note>
          : unsentDraft ? <Note>This draft has not gone to the manager yet.</Note>
          : sent ? <Note>The offer is with the candidate. Record their answer when it arrives.</Note>
          : <Note>Nothing to do until the manager decides. You&apos;ll see it on My Work when it&apos;s approved.</Note>}
        <PayNote />
        <FormError text={s.error} />
      </div>
    </ApplicationStagePage>
  );
}

/* ── E19 Send offer ─────────────────────────────────────────────────────── */
/** E19: POST /offers/:id/send {channel, templateId}. Email → outbox; WhatsApp → prepare first, send manually, then confirm Sent. */
export function SendOfferDrawer({ file, onClose, onDone }: DrawerProps) {
  const app = file.workspace.application;
  const offer = file.offer;
  const approved = offer?.status === 'Approved' || offer?.status === 'Sent';
  const isResend = offer?.status === 'Sent';
  const savedJoiningDate = (currentVersion(offer)?.proposedJoiningDate ?? '').slice(0, 10);
  const channel: SendChannel = 'whatsapp';
  const [templates, setTemplates] = useState<OfferTemplate[] | null>(null);
  const [templatesError, setTemplatesError] = useState<string | null>(null);
  const [templateReload, setTemplateReload] = useState(0);
  const [templateId, setTemplateId] = useState('');
  const [expectedJoiningDate, setExpectedJoiningDate] = useState(savedJoiningDate);
  const [result, setResult] = useState<SendOfferResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setExpectedJoiningDate((currentVersion(offer)?.proposedJoiningDate ?? '').slice(0, 10));
  }, [offer]);
  useEffect(() => {
    let alive = true;
    setTemplates(null);
    setTemplatesError(null);
    setTemplateId('');
    offerTemplates(channel)
      .then((t) => {
        if (alive) {
          setTemplates(t);
          setTemplateId(t[0]?.id ?? '');
        }
      })
      .catch((e: unknown) => {
        if (alive) {
          const status = (e as { statusCode?: number; status?: number } | null)?.statusCode ?? (e as { status?: number } | null)?.status;
          setTemplatesError(
            status === 403
              ? 'Offer templates are not available for this role.'
              : errorText(e) || 'Offer templates could not be loaded. Try again.',
          );
        }
      });
    return () => { alive = false; };
  }, [channel, templateReload]);
  const send = async (prepareOnly = false) => {
    if (!offer) return;
    if (!templateId) { setError('Pick a template.'); return; }
    if (!expectedJoiningDate.trim()) { setError('Pick the expected joining date before sending the offer.'); return; }
    setBusy(true); setError(null);
    try {
      const dateChanged = expectedJoiningDate.trim() !== savedJoiningDate;
      const res = await sendOffer(offer.id, {
        channel,
        templateId,
        ...(isResend ? { resend: true } : {}),
        ...(prepareOnly ? { prepareOnly: true } : {}),
        ...(dateChanged ? { proposedJoiningDate: isoDate(expectedJoiningDate.trim()) } : {}),
        ...((currentVersion(offer)?.lockVersion ?? offer.lockVersion) !== undefined
          ? {
              expectedLockVersion: currentVersion(offer)?.lockVersion ?? offer.lockVersion,
              ...(currentVersion(offer)?.updatedAt ?? offer.updatedAt ? { expectedUpdatedAt: currentVersion(offer)?.updatedAt ?? offer.updatedAt } : {}),
            }
          : {}),
      });
      setResult(prepareOnly ? { ...res, prepared: true, status: 'Approved' } : { ...res, prepared: false });
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  const copy = async () => { if (result?.message) { try { await navigator.clipboard.writeText(result.message); setCopied(true); } catch { setCopied(false); } } };
  if (result) {
    const isPreparedOnly = result.prepared === true || result.status === 'Approved';
    return (
      <ApplicationStagePage open onClose={isPreparedOnly ? onClose : onDone} kicker={`Offer · ${offer?.offerCode ?? ''}`} title={`${isPreparedOnly ? 'WhatsApp offer prepared' : 'Offer sent'} — ${candidateName(app)}`}
        primaryAction={isPreparedOnly ? <ButtonV2 onClick={() => void send(false)} loading={busy}>Confirm sent on WhatsApp</ButtonV2> : <ButtonV2 onClick={onDone}>Done</ButtonV2>}
        secondaryAction={isPreparedOnly ? <ButtonV2 kind="secondary" onClick={onClose}>Cancel</ButtonV2> : result.channel === 'email' ? <ButtonV2 kind="secondary" onClick={() => setResult(null)}>Send or retry again</ButtonV2> : undefined}>
        <div className="rf2-drawer-form">
          {result.channel === 'email' ? (
            <>
              <p><StatusChip tone={result.queued ? 'info' : 'warning'} label={result.queued ? 'Queued in outbox — delivery pending' : 'Recorded only — not queued'} /> Email</p>
              <Note tone={result.queued ? 'info' : 'warning'}>{result.queued ? 'The offer email is queued in the outbox (delivery pending). Queuing does not confirm external mailbox delivery; check outbox status or retry if delivery fails.' : 'Recorded as Sent on the file only. No email outbox is configured, so no external email was queued or delivered.'}</Note>
            </>
          ) : isPreparedOnly ? (
            <>
              <p><StatusChip tone="warning" label="Prepared — not yet sent" /> WhatsApp</p>
              <TextareaV2 label="Message to send" readOnly rows={7} value={result.message ?? ''} />
              <div className="rf2-drawer-form__actions">
                <ButtonV2 kind="secondary" icon={<Copy />} onClick={() => void copy()}>{copied ? 'Copied' : 'Copy text'}</ButtonV2>
                {result.waLink ? <a className="rf2-btn rf2-btn--secondary rf2-btn--md" href={result.waLink} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" /> Open WhatsApp</a> : null}
              </div>
              <Note>This WhatsApp message is prepared and has not yet been recorded as Sent. Copy or open WhatsApp to send it, then click Confirm sent on WhatsApp.</Note>
            </>
          ) : (
            <>
              <p><StatusChip tone="success" label="Recorded as sent" /> WhatsApp</p>
              <TextareaV2 label="Message to send" readOnly rows={7} value={result.message ?? ''} />
              <div className="rf2-drawer-form__actions">
                <ButtonV2 kind="secondary" icon={<Copy />} onClick={() => void copy()}>{copied ? 'Copied' : 'Copy text'}</ButtonV2>
                {result.waLink ? <a className="rf2-btn rf2-btn--secondary rf2-btn--md" href={result.waLink} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" /> Open WhatsApp</a> : null}
              </div>
              <Note>RecruitFlow recorded the offer as Sent by WhatsApp after your confirmation.</Note>
            </>
          )}
          <FormError text={error} />
        </div>
      </ApplicationStagePage>
    );
  }
  return (
    <ApplicationStagePage open onClose={onClose} kicker={`Offer · ${offer?.offerCode ?? ''}`} title={`Send offer — ${candidateName(app)}`}
      primaryAction={<ButtonV2 onClick={() => void send(true)} loading={busy} disabled={!approved || !templateId || Boolean(templatesError)}>{isResend ? 'Prepare WhatsApp resend' : 'Prepare WhatsApp offer'}</ButtonV2>}
      secondaryAction={<ButtonV2 kind="secondary" onClick={onClose}>Cancel</ButtonV2>}>
      <div className="rf2-drawer-form">
        <ul className="rf2-gates" aria-label="Before sending"><Gate ok={approved} label="The manager approved this version" hint="waiting on approval" /></ul>
        <SelectV2 label="Template" required value={templateId} onChange={(e) => setTemplateId(e.target.value)} disabled={Boolean(templatesError) || !templates?.length}>
          {templatesError ? <option value="">Templates unavailable</option> : templates === null ? <option value="">Loading…</option> : templates.length === 0 ? <option value="">No active WhatsApp template</option>
            : templates.map((t) => <option key={t.id} value={t.id}>{t.name}{t.isDefault ? ' (default)' : ''}</option>)}
        </SelectV2>
        <InputV2
          label="Expected joining date"
          type="date"
          required
          value={expectedJoiningDate}
          onChange={(e) => setExpectedJoiningDate(e.target.value)}
          hint="Required before sending the contract. Used for expected joiners forecast."
        />
        {templatesError ? (
          <div className="rf2-drawer-form__error" role="alert" data-testid="templates-error">
            <span>{templatesError}</span>{' '}
            <ButtonV2 kind="secondary" size="sm" onClick={() => setTemplateReload((n) => n + 1)}>Retry templates</ButtonV2>
          </div>
        ) : null}
        <PayNote />
        <FormError text={error} />
      </div>
    </ApplicationStagePage>
  );
}

/* ── E20 Record answer ──────────────────────────────────────────────────── */
export function AnswerDrawer({ file, onClose, onDone }: DrawerProps) {
  const app = file.workspace.application;
  const offer = file.offer;
  const v = currentVersion(offer);
  const partialWithdrawn = offer?.status === 'Withdrawn' && app.stage !== 'Rejected';
  const [answer, setAnswer] = useState<'Accepted' | 'Declined' | 'Expired' | 'Withdrawn' | ''>(partialWithdrawn ? 'Withdrawn' : '');
  const [why, setWhy] = useState('');
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [partialNotice, setPartialNotice] = useState<string | null>(
    partialWithdrawn ? 'Offer status is already recorded as Withdrawn. Submit to finish closing this file as Rejected.' : null,
  );
  const cursorRef = useRef<StageCursor>({ id: app.id, stage: app.stage as FileStage, version: app.version });
  const statusSavedRef = useRef<string | null>(partialWithdrawn ? 'Withdrawn' : null);
  const stageMovedRef = useRef<boolean>(false);
  const s = useSubmit(onDone, ['status', 'reason', 'note']);
  const submit = () => {
    const next: Record<string, string> = {};
    if (!answer) next.answer = 'Choose the candidate\'s answer.';
    if ((answer === 'Declined' || answer === 'Withdrawn') && !why.trim() && !partialWithdrawn) next.why = 'Say what the candidate told you.';
    setErrs(next);
    if (Object.keys(next).length || !offer) return;
    const lockVer = v?.lockVersion ?? offer.lockVersion;
    const lockOpts = lockVer !== undefined ? {
      expectedLockVersion: lockVer,
      ...(v?.updatedAt ?? offer.updatedAt ? { expectedUpdatedAt: v?.updatedAt ?? offer.updatedAt } : {}),
    } : undefined;
    void s.run(async () => {
      if (answer === 'Accepted' || answer === 'Expired') { await setOfferStatus(offer.id, answer, undefined, lockOpts); return; }
      if (answer === 'Declined') {
        // #11 + Figma E20 + R06: PATCH /offers/:id/status { status: 'Declined', reason } atomically updates the offer,
        // closes the file as Rejected ("Declined offer"), and records the decline note inside one backend transaction.
        if (statusSavedRef.current !== 'Declined') {
          await setOfferStatus(offer.id, 'Declined', why.trim(), lockOpts);
          statusSavedRef.current = 'Declined';
        }
        return;
      }
      // Withdrawn records the offer status + note in the offer status transaction, then closes the file with a reason.
      if (statusSavedRef.current !== 'Withdrawn') {
        await setOfferStatus(offer.id, 'Withdrawn', why.trim(), lockOpts);
        statusSavedRef.current = 'Withdrawn';
      }
      if (!stageMovedRef.current && cursorRef.current.stage !== 'Rejected') {
        try {
          await moveStage(cursorRef.current, 'Rejected', WITHDRAWN_BY_CANDIDATE_REASON);
          stageMovedRef.current = true;
          cursorRef.current = { ...cursorRef.current, stage: 'Rejected', version: cursorRef.current.version + 1 };
        } catch (err) {
          setPartialNotice('Offer status recorded as Withdrawn, but closing the file as Rejected did not finish. Retry to complete closing the file.');
          throw err;
        }
      }
    });
  };
  const choices = [
    { v: 'Accepted', label: 'Accepted', help: 'The file can move to Pre-hire.' },
    { v: 'Declined', label: 'Declined', help: 'The file closes as Rejected — "Declined offer".' },
    { v: 'Expired', label: 'No answer — expired', help: 'The file stays in Offer. You can draft a new version for the manager.' },
    { v: 'Withdrawn', label: 'Withdrawn', help: 'The candidate is out. The file closes as Rejected — "Withdrawn by candidate".' },
  ] as const;
  return (
    <ApplicationStagePage open onClose={onClose} kicker={`Offer · v${v?.versionNumber ?? 1} · Sent`} title={`Record answer — ${candidateName(app)}`}
      primaryAction={<ButtonV2 onClick={submit} loading={s.busy} disabled={offer?.status !== 'Sent' && !statusSavedRef.current}>Record answer</ButtonV2>}
      secondaryAction={<ButtonV2 kind="secondary" onClick={onClose}>Cancel</ButtonV2>}>
      <div className="rf2-drawer-form rf2-stage-form">
        {partialNotice ? <Note tone="warning">{partialNotice}</Note> : null}
        {offer?.status !== 'Sent' && !statusSavedRef.current ? <Note tone="warning">Only a sent offer can be answered.</Note> : null}
        <StageFormSection headingLevel={2} title="Candidate response" icon={MessageSquare} tone="success">
          <fieldset className="rf2-choices" aria-describedby={errs.answer ? 'ans-err' : undefined}>
            <legend className="rf2-field__label">Candidate&apos;s answer<span className="rf2-field__req" aria-hidden="true">*</span></legend>
            {choices.map((c) => (
              <label key={c.v} className="rf2-choice"><input type="radio" name="answer" value={c.v} checked={answer === c.v} onChange={() => setAnswer(c.v)} />
                <span><strong>{c.label}</strong><span className="rf2-choice__help">{c.help}</span></span></label>
            ))}
            {errs.answer ? <p id="ans-err" className="rf2-field__msg rf2-field__msg--error" role="alert">{errs.answer}</p> : null}
          </fieldset>
          {answer === 'Declined' || answer === 'Withdrawn' ? (
            <TextareaV2 label={answer === 'Declined' ? 'Why they declined' : 'Why they withdrew'} required rows={3} value={why} onChange={(e) => setWhy(e.target.value)} error={errs.why ?? s.at('reason', 'note')} />
          ) : null}
        </StageFormSection>
        <PayNote />
        <FormError text={s.error} />
      </div>
    </ApplicationStagePage>
  );
}
