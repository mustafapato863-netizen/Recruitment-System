import { useEffect, useMemo, useState } from 'react';
import { Award, Briefcase, CalendarDays, CircleCheck, CircleDollarSign, Clock, FileText, Info, PencilLine, Plus, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import { ButtonV2, DangerConfirmButton, DrawerV2, initials, InputV2, SelectV2, StatusChip, TextareaV2 } from '../../components/v2';
import {
  bandFor, bandPosition, calculateOfferCompensationSummary, computeCompensationDiff, CURRENCIES, currentVersion, decide, decisionError, defaultCurrency, loadDecision, money, normalizeCompensationCurrency, normalizeCompensationFrequency, normalizeCompensationType, payOf,
  type Decision, type DecisionComponentInput, type DecisionError, type DecisionOffer, type DecisionPay, type GradeBand,
} from '../api/offerDecision';
import { fieldError } from '../forms/serverErrors';

const fmtDay = (d?: string | null) => (d ? new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 10)}T12:00:00Z`)).replace(/^(\w{3}),/, '$1') : '—');
const fmtWhen = (iso?: string | null) => (iso ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)).replace(/^(\w{3}),/, '$1') : '');
const waitingFor = (iso?: string | null) => { if (!iso) return null; const d = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)); return d === 0 ? 'Waiting today' : `Waiting ${d} ${d === 1 ? 'day' : 'days'}`; };

interface EditablePayItem {
  id?: string;
  type: 'Allowance' | 'Benefit';
  name: string;
  amount: string;
  currency: string;
  frequency: 'Monthly' | 'Annual' | 'Once';
  isTaxable: boolean;
}

interface PayFormState {
  baseId?: string;
  baseName: string;
  base: string;
  baseFrequency: 'Monthly' | 'Annual';
  baseIsTaxable: boolean;
  currency: string;
  items: EditablePayItem[];
}

/** M05 Offer decision (Manager, B7). Pay + band only when showPay (Manager seat with OFFER_PAY_VIEW). */
export function OfferDecisionDrawer({ offerId, ownerName, showPay, onClose, onDone }: {
  offerId: string; ownerName: string | null; showPay: boolean; onClose: () => void; onDone: (message: string) => void;
}) {
  const [state, setState] = useState<{ kind: 'loading' } | { kind: 'ready'; offer: DecisionOffer; bands: GradeBand[] | null } | { kind: 'error'; message: string }>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<Decision | null>(null);
  const [err, setErr] = useState<DecisionError | null>(null);
  const [confirmedChange, setConfirmedChange] = useState(false);

  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    setForm(null);
    setConfirmedChange(false);
    setErr(null);
    loadDecision(offerId, showPay).then((r) => live && setState({ kind: 'ready', ...r })).catch((e: { message?: string }) => live && setState({ kind: 'error', message: e?.message || 'Could not load the offer.' }));
    return () => { live = false; };
  }, [offerId, showPay, attempt]);

  const offer = state.kind === 'ready' ? state.offer : null;
  const v = offer ? currentVersion(offer) : null;
  const pay = showPay ? payOf(v) : null;
  // CoS: the Manager sets pay on Approve. Prefilled from the version; editable only with showPay (Manager seat + OFFER_PAY_VIEW).
  const [form, setForm] = useState<PayFormState | null>(null);

  useEffect(() => {
    if (!showPay || !v || form) return;
    const comps = (v.components ?? []).filter((c) => typeof c.amount === 'number');
    const salary = comps.find((c) => normalizeCompensationType(c.type) === 'Salary');
    const others = comps.filter((c) => ['allowance', 'benefit'].includes(c.type.trim().toLowerCase()));
    const fromBand = offer && state.kind === 'ready' ? defaultCurrency(state.bands, offer) : null;
    const salaryFreq = salary && normalizeCompensationFrequency(salary.frequency) === 'Annual' ? 'Annual' : 'Monthly';
    const baseCurrency = pay?.base?.currency
      ?? fromBand
      ?? (salary?.currency ? normalizeCompensationCurrency(salary.currency) : null)
      ?? (others[0]?.currency ? normalizeCompensationCurrency(others[0].currency) : null)
      ?? CURRENCIES[0];
    setForm({
      ...(salary?.id ? { baseId: salary.id } : {}),
      baseName: salary?.name?.trim() || 'Base pay',
      base: typeof salary?.amount === 'number' ? String(salary.amount) : pay?.base ? String(pay.base.amount) : '',
      baseFrequency: salaryFreq,
      baseIsTaxable: salary?.isTaxable ?? true,
      currency: baseCurrency,
      items: others.map((c) => ({
        ...(c.id ? { id: c.id } : {}),
        type: normalizeCompensationType(c.type) === 'Benefit' ? 'Benefit' : 'Allowance',
        name: c.name,
        amount: String(c.amount),
        currency: c.currency ? normalizeCompensationCurrency(c.currency, baseCurrency) : baseCurrency,
        frequency: normalizeCompensationFrequency(c.frequency),
        isTaxable: c.isTaxable ?? false,
      })),
    });
  }, [showPay, v, form, pay?.base, offer, state]);

  const beforeComponents = useMemo(
    () => (v?.components ?? []).filter((c) => typeof c.amount === 'number'),
    [v?.components],
  );
  const hasExistingPay = beforeComponents.length > 0;

  const baseNum = form && form.base.trim() !== '' && Number.isFinite(Number(form.base)) ? Number(form.base) : null;
  const monthlyBaseAmount = baseNum === null
    ? null
    : form?.baseFrequency === 'Annual'
      ? Math.round((baseNum / 12) * 100) / 100
      : baseNum;
  const band = offer && state.kind === 'ready' ? bandFor(state.bands, offer, form?.currency ?? pay?.base?.currency ?? null) : null;
  const pos = bandPosition(band, monthlyBaseAmount);

  const draftComponents = useMemo<DecisionComponentInput[]>(() => {
    if (!form) return [];
    const list: DecisionComponentInput[] = [];
    if (baseNum !== null && baseNum > 0) {
      list.push({
        ...(form.baseId ? { id: form.baseId } : {}),
        type: 'Salary',
        name: form.baseName.trim() || 'Base pay',
        amount: baseNum,
        currency: form.currency,
        frequency: form.baseFrequency,
        isTaxable: form.baseIsTaxable,
      });
    }
    for (const item of form.items) {
      const amt = item.amount.trim() === '' ? NaN : Number(item.amount);
      if (item.name.trim() && Number.isFinite(amt) && amt >= 0) {
        list.push({
          ...(item.id ? { id: item.id } : {}),
          type: item.type,
          name: item.name.trim(),
          amount: amt,
          currency: item.currency || form.currency,
          frequency: item.frequency,
          isTaxable: item.isTaxable,
        });
      }
    }
    return list;
  }, [form, baseNum]);

  const summary = useMemo(
    () => (form ? calculateOfferCompensationSummary(draftComponents, form.currency) : null),
    [form, draftComponents],
  );

  const diff = useMemo(
    () => (showPay && form && hasExistingPay ? computeCompensationDiff(beforeComponents, draftComponents, form.currency) : null),
    [showPay, form, hasExistingPay, beforeComponents, draftComponents],
  );

  const pending = v?.status === 'Pending Approval' || (!v?.status && offer?.status === 'Pending Approval');
  const requiresConfirmation = Boolean(pending && showPay && hasExistingPay && diff?.hasPayChange);

  const updateForm = (updater: (prev: PayFormState) => PayFormState) => {
    setForm((prev) => (prev ? updater(prev) : prev));
    setConfirmedChange(false);
    setErr(null);
  };

  const payBody = (): DecisionPay | null => {
    if (!form) return null;
    if (baseNum === null || baseNum <= 0) {
      setErr({ field: 'pay', text: 'Enter the monthly basic pay.' });
      return null;
    }
    const bad = form.items.find((a) => !a.name.trim() || !(Number(a.amount) >= 0) || a.amount.trim() === '');
    if (bad) {
      setErr({
        field: 'pay',
        text: bad.type === 'Benefit'
          ? 'Each benefit needs a name and an amount (0 or more).'
          : 'Each allowance needs a name and an amount (0 or more).',
      });
      return null;
    }
    const useStructured = hasExistingPay
      || form.baseFrequency !== 'Monthly'
      || form.items.some((item) => item.type === 'Benefit' || item.frequency !== 'Monthly' || item.currency !== form.currency);
    return {
      basePay: monthlyBaseAmount!,
      currency: form.currency,
      allowances: form.items
        .filter((item) => item.type === 'Allowance')
        .map((a) => ({
          ...(a.id ? { id: a.id } : {}),
          name: a.name.trim(),
          amount: Number(a.amount),
          frequency: a.frequency,
        })),
      ...(useStructured ? { components: draftComponents } : {}),
    };
  };

  const setItemField = (i: number, patch: Partial<EditablePayItem>) => {
    updateForm((f) => ({
      ...f,
      items: f.items.map((a, j) => (j === i ? { ...a, ...patch } : a)),
    }));
  };

  const owner = ownerName ?? 'the owner';
  const first = owner.split(' ')[0];

  const run = async (d: Decision) => {
    if (!offer || !v) return;
    if (d !== 'Approve' && reason.trim().length < 3) {
      setErr({ field: 'reason', text: d === 'Reject' ? 'Write a comment to reject (at least 3 characters).' : 'Write a comment to request changes (at least 3 characters).' });
      return;
    }
    let body: DecisionPay | undefined;
    if (d === 'Approve' && showPay) {
      const b = payBody();
      if (!b) return;
      if (requiresConfirmation && !confirmedChange) {
        setErr({ field: 'confirm', text: 'Confirm the compensation changes before approving.' });
        return;
      }
      body = b;
    }
    setBusy(d);
    setErr(null);
    try {
      const expectedUpdatedAt = v.versionStamp ?? v.updatedAt;
      const expectedLockVersion = v.lockVersion ?? offer.lockVersion;
      await decide(offer.id, v.id, d, reason.trim() || undefined, body, {
        ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
        ...(expectedLockVersion !== undefined ? { expectedLockVersion } : {}),
        ...(d === 'Approve' && requiresConfirmation ? { confirmCompensationChange: true } : {}),
      });
      const who = offer.candidateName ?? 'the candidate';
      onDone(
        d === 'Approve'
          ? `Offer for ${who} approved. ${first} can send it now.`
          : d === 'RequestChanges'
            ? `Changes requested on ${who}’s offer. It is back with ${first} as a draft.`
            : `Offer v${v.versionNumber} for ${who} rejected. The file stays in Offer; ${first} drafts a new version or closes the file.`,
      );
    } catch (e) {
      setErr(decisionError(e));
    } finally {
      setBusy(null);
    }
  };

  const errBand = err?.band;
  const shownBand = band ?? (errBand ? { id: String(errBand.id ?? ''), grade: errBand.grade ? { id: '', name: String(errBand.grade) } : null, site: errBand.site ? { id: '', name: String(errBand.site) } : null, currency: String(errBand.currency ?? ''), minMonthlyBase: typeof errBand.minMonthlyBase === 'number' ? errBand.minMonthlyBase : undefined, maxMonthlyBase: typeof errBand.maxMonthlyBase === 'number' ? errBand.maxMonthlyBase : undefined } : null);
  const amount = (showPay ? monthlyBaseAmount : null) ?? err?.offered ?? null;
  const shownPos = pos ?? bandPosition(shownBand, amount);

  let allowanceCounter = 0;
  let benefitCounter = 0;

  return (
    <DrawerV2 open onClose={onClose} kicker={`Offer decision${v ? ` · v${v.versionNumber}` : ''}`} title={offer?.candidateName ? `Offer for ${offer.candidateName}` : 'Offer decision'}
      status={state.kind === 'loading' ? 'loading' : state.kind === 'error' ? 'error' : 'ready'} errorMessage={state.kind === 'error' ? state.message : undefined} onRetry={() => setAttempt((n) => n + 1)}
      primaryAction={pending ? <ButtonV2 icon={<CircleCheck />} loading={busy === 'Approve'} disabled={!!busy || !v} onClick={() => void run('Approve')}>Approve offer</ButtonV2> : <ButtonV2 onClick={onClose}>Close</ButtonV2>}
      secondaryAction={pending ? <ButtonV2 kind="secondary" icon={<PencilLine />} loading={busy === 'RequestChanges'} disabled={!!busy} onClick={() => void run('RequestChanges')}>Request changes</ButtonV2> : null}
      dirty={Boolean(reason.trim() || (requiresConfirmation && confirmedChange))} discardBody="Discard your decision comment?">
      {offer && v ? (
        <div className="rf2-drawer-form rf2-decide">
          <ol className="rf2-decide__steps" aria-label="Offer approval steps">
            <li data-state="done"><CircleCheck aria-hidden="true" /> 1. Submitted by recruiter</li>
            <li data-state={pending ? 'current' : 'done'} aria-current={pending ? 'step' : undefined}><Clock aria-hidden="true" /> 2. Manager review &amp; pay</li>
            <li data-state={!pending && (v.status === 'Approved' || offer.status === 'Approved') ? 'done' : 'later'}><ShieldCheck aria-hidden="true" /> 3. Ready to send</li>
          </ol>
          <div className="rf2-decide__by">
            <span className="rf2-avatar" aria-hidden="true">{initials(owner)}</span>
            <div>
              <p className="rf2-jtable__name">Submitted by {owner}</p>
              <p className="rf2-jtable__sub">
                {fmtWhen(v.createdAt)}
                {offer.responsibleApprover?.name ? ` · Approver: ${offer.responsibleApprover.name}` : ''}
                {offer.nextActor ? ` · Next: ${offer.nextActor}` : ''}
              </p>
            </div>
            {pending && waitingFor(offer.pendingSince ?? v.createdAt) ? <StatusChip tone="warning" label={waitingFor(offer.pendingSince ?? v.createdAt)!} /> : <StatusChip tone="info" label={v.status ?? offer.status} />}
          </div>
          <dl className="rf2-decide__facts">
            <div><dt><Briefcase aria-hidden="true" /> Job</dt><dd>{[offer.positionTitle, offer.location].filter(Boolean).join(' · ') || '—'}</dd></div>
            {offer.grade?.name ? <div><dt><Award aria-hidden="true" /> Grade</dt><dd>{offer.grade.name}</dd></div> : null}
            <div><dt><CalendarDays aria-hidden="true" /> Start date</dt><dd>{fmtDay(v.proposedJoiningDate)}</dd></div>
            <div><dt><FileText aria-hidden="true" /> Contract</dt><dd>{v.contractType ?? '—'}</dd></div>
            <div><dt><Clock aria-hidden="true" /> Probation</dt><dd>{v.probationPeriod ?? '—'}</dd></div>
          </dl>
          {showPay ? (
            <>
              {form ? (
                <fieldset className="rf2-decide__payform" disabled={!pending}>
                  <legend className="rf2-field__label"><CircleDollarSign aria-hidden="true" /> Pay (set by you on Approve)</legend>
                  {err?.field === 'pay' && err.text && !fieldError(err.inline, 'basePay', 'currency') ? <p className="rf2-form-error" role="alert" ref={(el) => el?.scrollIntoView?.({ block: 'nearest' })} data-testid="decision-error">{err.text}</p> : null}
                  {pay?.mixed ? <p className="rf2-jtable__sub">The version mixes currencies; pick one.</p> : null}
                  <div className="rf2-req__row">
                    <InputV2
                      label={`${form.baseFrequency === 'Annual' ? 'Annual' : 'Monthly'} basic pay (${form.currency})`}
                      required
                      type="number"
                      min={0}
                      inputMode="numeric"
                      value={form.base}
                      onChange={(e) => updateForm((f) => ({ ...f, base: e.target.value }))}
                      data-testid="base-pay"
                      error={fieldError(err?.inline, 'basePay', 'pay')}
                    />
                    <SelectV2
                      label="Base pay frequency"
                      value={form.baseFrequency}
                      onChange={(e) => updateForm((f) => ({ ...f, baseFrequency: e.target.value === 'Annual' ? 'Annual' : 'Monthly' }))}
                    >
                      <option value="Monthly">Monthly</option>
                      <option value="Annual">Annual</option>
                    </SelectV2>
                    <SelectV2
                      label="Currency"
                      value={form.currency}
                      onChange={(e) => {
                        const nextCurrency = e.target.value;
                        updateForm((f) => ({
                          ...f,
                          currency: nextCurrency,
                          items: f.items.map((item) => (item.currency === f.currency ? { ...item, currency: nextCurrency } : item)),
                        }));
                      }}
                      error={fieldError(err?.inline, 'currency')}
                    >
                      {[...new Set([form.currency, ...CURRENCIES])].map((c) => <option key={c} value={c}>{c}</option>)}
                    </SelectV2>
                  </div>

                  {form.items.map((item, i) => {
                    const typeIdx = item.type === 'Benefit' ? ++benefitCounter : ++allowanceCounter;
                    const labelPrefix = `${item.type} ${typeIdx}`;
                    return (
                      <div className="rf2-decide__allow" key={item.id ?? `item-${i}`} style={{ gridTemplateColumns: 'minmax(96px, 110px) 1fr 110px minmax(96px, 110px) auto' }}>
                        <SelectV2
                          label={`${labelPrefix} type`}
                          value={item.type}
                          onChange={(e) => setItemField(i, { type: e.target.value === 'Benefit' ? 'Benefit' : 'Allowance' })}
                        >
                          <option value="Allowance">Allowance</option>
                          <option value="Benefit">Benefit</option>
                        </SelectV2>
                        <InputV2
                          label={`${labelPrefix} name`}
                          value={item.name}
                          onChange={(e) => setItemField(i, { name: e.target.value })}
                          error={fieldError(err?.inline, `allowances.${i}.name`)}
                        />
                        <InputV2
                          label={`${labelPrefix} (${item.currency})`}
                          type="number"
                          min={0}
                          value={item.amount}
                          onChange={(e) => setItemField(i, { amount: e.target.value })}
                          error={fieldError(err?.inline, `allowances.${i}.amount`, `allowances.${i}.frequency`, `allowances.${i}`)}
                        />
                        <SelectV2
                          label={`${labelPrefix} frequency`}
                          value={item.frequency}
                          onChange={(e) => setItemField(i, { frequency: normalizeCompensationFrequency(e.target.value) })}
                        >
                          <option value="Monthly">Monthly</option>
                          <option value="Annual">Annual</option>
                          <option value="Once">Once</option>
                        </SelectV2>
                        <ButtonV2
                          kind="tertiary"
                          size="sm"
                          icon={<Trash2 />}
                          aria-label={`Remove ${item.type.toLowerCase()} ${typeIdx}`}
                          onClick={() => updateForm((f) => ({ ...f, items: f.items.filter((_, j) => j !== i) }))}
                        />
                      </div>
                    );
                  })}

                  <div className="rf2-row-between">
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--rf2-space-1)' }}>
                      <ButtonV2
                        kind="tertiary"
                        size="sm"
                        icon={<Plus />}
                        onClick={() => updateForm((f) => ({
                          ...f,
                          items: [...f.items, { type: 'Allowance', name: '', amount: '', currency: f.currency, frequency: 'Monthly', isTaxable: true }],
                        }))}
                      >
                        Add allowance
                      </ButtonV2>
                      <ButtonV2
                        kind="tertiary"
                        size="sm"
                        icon={<Plus />}
                        onClick={() => updateForm((f) => ({
                          ...f,
                          items: [...f.items, { type: 'Benefit', name: '', amount: '', currency: f.currency, frequency: 'Once', isTaxable: false }],
                        }))}
                      >
                        Add benefit
                      </ButtonV2>
                    </div>
                    {summary ? (
                      <p className="rf2-jtable__sub">
                        Allowances {money(summary.byType.Allowance.monthlyRecurringEquiv, form.currency)} / month · not counted in the {band ? 'band' : 'base pay check'}
                      </p>
                    ) : null}
                  </div>

                  {summary && (summary.monthlyRecurringTotal > 0 || summary.annualRecurringTotal > 0 || summary.oneTimeTotal > 0) ? (
                    <section aria-label="Compensation totals" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--rf2-space-0-5)' }}>
                      <div className="rf2-decide__package-total">
                        <span><CircleDollarSign aria-hidden="true" /> Monthly recurring</span>
                        <strong data-testid="monthly-recurring-total">{money(summary.monthlyRecurringTotal, form.currency)}</strong>
                      </div>
                      <div className="rf2-decide__package-total">
                        <span><CalendarDays aria-hidden="true" /> Annual recurring</span>
                        <strong data-testid="annual-recurring-total">{money(summary.annualRecurringTotal, form.currency)}</strong>
                      </div>
                      <div className="rf2-decide__package-total">
                        <span><Award aria-hidden="true" /> One-time payments (excluded from recurring)</span>
                        <strong data-testid="one-time-total">{money(summary.oneTimeTotal, form.currency)}</strong>
                      </div>
                    </section>
                  ) : null}
                </fieldset>
              ) : null}

              {requiresConfirmation && diff ? (
                <section className="rf2-decide__band" aria-label="Compensation comparison" data-testid="compensation-diff">
                  <div className="rf2-row-between">
                    <p className="rf2-jtable__name">Before &amp; after compensation comparison</p>
                    <StatusChip tone="warning" label="Confirmation required" />
                  </div>
                  <div className="rf2-jtable__sub" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--rf2-space-0-5)' }}>
                    <p>
                      Monthly recurring: <strong>{money(diff.beforeSummary.monthlyRecurringTotal, diff.beforeSummary.primaryCurrency)}</strong> →{' '}
                      <strong>{money(diff.afterSummary.monthlyRecurringTotal, diff.afterSummary.primaryCurrency)}</strong>
                    </p>
                    <p>
                      Annual recurring: <strong>{money(diff.beforeSummary.annualRecurringTotal, diff.beforeSummary.primaryCurrency)}</strong> →{' '}
                      <strong>{money(diff.afterSummary.annualRecurringTotal, diff.afterSummary.primaryCurrency)}</strong>
                    </p>
                    <p>
                      One-time payments: <strong>{money(diff.beforeSummary.oneTimeTotal, diff.beforeSummary.primaryCurrency)}</strong> →{' '}
                      <strong>{money(diff.afterSummary.oneTimeTotal, diff.afterSummary.primaryCurrency)}</strong>
                    </p>
                  </div>
                  <ul className="rf2-approvals" aria-label="Compensation item changes">
                    {diff.updated.map((u, idx) => (
                      <li key={`u-${u.after.id ?? idx}`}>
                        Updated {u.before.type} · {u.before.name}: {money(u.before.amount, u.before.currency)} ({u.before.frequency}) → {money(u.after.amount, u.after.currency)} ({u.after.frequency})
                      </li>
                    ))}
                    {diff.added.map((a, idx) => (
                      <li key={`a-${idx}`}>
                        Added {a.type} · {a.name}: {money(a.amount, a.currency)} ({a.frequency})
                      </li>
                    ))}
                    {diff.removed.map((r, idx) => (
                      <li key={`r-${r.id ?? idx}`}>
                        Removed {r.type} · {r.name}: {money(r.amount, r.currency)} ({r.frequency})
                      </li>
                    ))}
                  </ul>
                  <label className="rf2-checklist__item" style={{ display: 'flex', alignItems: 'center', gap: 'var(--rf2-space-1)', padding: 'var(--rf2-space-1)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={confirmedChange}
                      onChange={(e) => { setConfirmedChange(e.target.checked); setErr(null); }}
                      data-testid="confirm-compensation-change"
                    />
                    <span>I confirm these compensation changes and want to approve this offer.</span>
                  </label>
                  {err?.field === 'confirm' ? (
                    <p className="rf2-form-error" role="alert" data-testid="decision-confirm-error">{err.text}</p>
                  ) : null}
                </section>
              ) : null}

              <BandPanel band={shownBand} grade={offer.grade?.name ?? null} amount={amount} pos={shownPos} code={err?.code} bandsListed={state.kind === 'ready' && state.bands !== null} />
            </>
          ) : <p className="rf2-inline-note"><ShieldCheck aria-hidden="true" /> Pay and the band are visible to the Manager only.</p>}
          {err && err.text && (!err.field || (err.field === 'pay' && !(showPay && form))) ? <p className="rf2-form-error" role="alert" ref={(el) => el?.scrollIntoView?.({ block: 'nearest' })} data-testid="decision-error">{err.text}</p> : null}
          <TextareaV2 label={`Comment to ${first} (required for Request changes or Reject)`} rows={2} value={reason} onChange={(e) => { setReason(e.target.value); setErr(null); }} error={err?.field === 'reason' ? err.text : fieldError(err?.inline, 'reason')} disabled={!pending} />
          {pending ? (
            <div className="rf2-decide__reject">
              <DangerConfirmButton size="sm" confirmLabel={`Confirm reject v${v.versionNumber}`} loading={busy === 'Reject'} disabled={!!busy} onConfirm={() => void run('Reject')}>Reject this version</DangerConfirmButton>
              <p className="rf2-jtable__sub">Withdraws v{v.versionNumber} only. The offer goes back to draft and the file stays in Offer.</p>
            </div>
          ) : <p className="rf2-inline-note"><Info aria-hidden="true" /> This version is {v.status ?? offer.status}; there is nothing to decide.</p>}
          <p className="rf2-inline-note"><ShieldCheck aria-hidden="true" /> Only the Manager sees pay. {first} sees “Pay set by the Manager”.</p>
        </div>
      ) : offer ? <p className="rf2-inline-note"><Info aria-hidden="true" /> This offer has no version to decide.</p> : null}
    </DrawerV2>
  );
}

function BandPanel({ band, grade, amount, pos, code, bandsListed }: { band: GradeBand | null; grade: string | null; amount: number | null; pos: 'inside' | 'below' | 'above' | null; code?: string; bandsListed: boolean }) {
  const has = band && typeof band.minMonthlyBase === 'number' && typeof band.maxMonthlyBase === 'number';
  if (!has) {
    const refused = code === 'GRADE_BAND_MISSING';
    const Icon = refused ? TriangleAlert : Info;
    return (
      <section className="rf2-decide__band" aria-label="Pay band" data-state={refused ? 'missing' : 'unknown'}>
        <p className="rf2-jtable__name"><Icon aria-hidden="true" /> {grade ? `${grade} band` : 'Pay band'}</p>
        <p className="rf2-jtable__sub">{refused ? `No active band for ${grade ?? 'this job (no grade)'}${band?.site ? ` at ${band.site.name}` : ''}${band?.currency ? ` in ${band.currency}` : ''}. Approve is refused until an admin adds it (GRADE_BAND_MISSING).` : (bandsListed && !band) || !grade ? 'No active band applies. Approve checks the requisition salary budget instead.' : 'The band list is not available to you; Approve checks the applicable band or requisition salary budget.'}</p>
      </section>
    );
  }
  const min = band!.minMonthlyBase!; const max = band!.maxMonthlyBase!; const mid = Math.round((min + max) / 2);
  const span = Math.max(1, max - min); const lo = min - span * 0.1; const hi = max + span * 0.1;
  const at = (n: number) => `${Math.min(100, Math.max(0, ((n - lo) / (hi - lo)) * 100))}%`;
  return (
    <section className="rf2-decide__band" aria-label="Pay band" data-state={pos ?? 'unknown'}>
      <div className="rf2-row-between">
        <p className="rf2-jtable__name">{band!.grade?.name ?? grade} band · monthly basic, {band!.currency}</p>
        {pos === 'inside' ? <StatusChip tone="success" label="Inside band" /> : pos ? <StatusChip tone="danger" label={pos === 'below' ? 'Below band' : 'Above band'} /> : null}
      </div>
      <div className="rf2-decide__bar" aria-hidden="true">
        <span className="rf2-decide__range" style={{ left: at(min), right: `calc(100% - ${at(max)})` }} />
        <span className="rf2-decide__mid" style={{ left: at(mid) }} />
        {amount !== null ? <span className="rf2-decide__offer" style={{ left: at(amount) }}><span>Offer {money(amount)}</span></span> : null}
      </div>
      <div className="rf2-row-between rf2-jtable__sub"><span>Min {money(min)}</span><span>Mid {money(mid)}</span><span>Max {money(max)}</span></div>
      <p className="rf2-jtable__sub" data-testid="band-text">{amount === null ? 'No base pay on this version yet.' : pos === 'inside' ? `Offer ${money(amount)} sits inside the band, ${money(Math.abs(amount - mid))} ${amount >= mid ? 'above' : 'below'} the midpoint.` : `Offer ${money(amount)} is ${pos === 'below' ? `${money(min - amount)} below the minimum` : `${money(amount - max)} above the maximum`}. Approve is refused (OFFER_PAY_OUTSIDE_BAND).`}</p>
    </section>
  );
}
