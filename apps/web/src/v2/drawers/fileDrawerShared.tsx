import { useState, type ReactNode } from 'react';
import { CircleCheck, Clock, Info, Sparkles } from 'lucide-react';
import { DrawerV2, type DrawerV2Props } from '../../components/v2/Drawer';
import { moveStage, type ApplicationFile, type FileStage } from '../api/applicationFile';
import { bannerError, fieldError, serverFormErrors, NO_SERVER_ERRORS, type ServerFormErrors } from '../forms/serverErrors';
import { DOMAIN_ERROR_COPY, GATE_COPY, JOINING_CHECK_TYPES, domainError } from '../api/gates';
import { openGuideAssistant } from '../assistant/openAssistant';
import { deviceTimeZone } from '../utils/deviceTime';

export type DrawerKey = 'stage' | 'screen' | 'schedule' | 'scorecard' | 'offer' | 'waiting' | 'send' | 'answer' | 'prehire' | 'reject';
export const DRAWER_KEYS: DrawerKey[] = ['stage', 'screen', 'schedule', 'scorecard', 'offer', 'waiting', 'send', 'answer', 'prehire', 'reject'];

export interface DrawerProps {
  file: ApplicationFile;
  onClose: () => void;
  onDone: () => void;
  params?: URLSearchParams;
}

export function ApplicationStagePage(props: DrawerV2Props) {
  return <DrawerV2 {...props} presentation="page" closeLabel="Back to application" />;
}

export const TZ = deviceTimeZone();

const CHECK_LABEL: Record<string, string> = Object.fromEntries(JOINING_CHECK_TYPES.map((c) => [c.type, c.label]));

/** Error copy by code (no message matching): GATE_* → gate copy + missing[]; other domain codes → the server's message; 403 is explicit. */
export function errorText(error: unknown): string {
  const d = domainError(error);
  if (d?.code === 'FILE_CLOSED') return d.message || 'This file is closed. Joined, Rejected and Withdrawn files do not move.';
  if (d?.code === 'JOB_NOT_OWNED') return 'Only the job owner or their manager can do this.';
  if (d?.gate) return `${GATE_COPY[d.gate].message}${d.missing?.length ? ` Missing: ${d.missing.map((m) => CHECK_LABEL[m] ?? m).join(', ')}.` : ''} ${GATE_COPY[d.gate].fix}`;
  if (d?.message) return d.message;
  if (d?.code && DOMAIN_ERROR_COPY[d.code]) return DOMAIN_ERROR_COPY[d.code];
  const e = error as { statusCode?: number; status?: number; message?: string } | null;
  if (e?.statusCode === 403 || e?.status === 403) {
    if (e?.message && !/^(access denied|forbidden)\.?$/i.test(e.message.trim()) && !/belongs to another owner/i.test(e.message)) {
      return e.message;
    }
    return 'You can\'t change this file: it belongs to another owner.';
  }
  return e?.message || 'Something went wrong. Try again.';
}

/**
 * #23 (B2-15/B2-7): a 400's `field`/`fields` go inline on the inputs named in `shown` (API paths);
 * the banner keeps whatever no input shows, so nothing is dropped.
 */
export function useSubmit(onDone: () => void, shown: readonly string[] = []) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [server, setServer] = useState<ServerFormErrors>(NO_SERVER_ERRORS);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null); setErrorCode(null); setServer(NO_SERVER_ERRORS);
    try { await fn(); onDone(); } catch (e) {
      const f = serverFormErrors(e);
      const inline = Object.keys(f.byField).length > 0;
      setServer(f);
      setErrorCode(domainError(e)?.code ?? f.code ?? null);
      setError(inline ? bannerError(f, shown) : errorText(e));
    } finally { setBusy(false); }
  };
  const at = (...names: string[]) => fieldError(server, ...names);
  return { busy, error, errorCode, run, setError, server, at };
}

function inferSafeErrorCode(text: string, explicitCode?: string | null): string | undefined {
  if (explicitCode && /^[A-Z][A-Z0-9_]{3,}$/.test(explicitCode.trim())) {
    return explicitCode.trim();
  }
  const inlineCode = text.match(/\b(?:GATE|OFFER|FILE|ADMIN|REOPEN|ROOM|DUE|SEATS|REASSIGN|LICENCE|SCORECARD|GRADE|JOB)_[A-Z0-9_]+\b/)?.[0];
  if (inlineCode) return inlineCode;
  if (/screen note/i.test(text)) return 'GATE_SCREEN_NOTE_MISSING';
  if (/scorecard/i.test(text)) return 'GATE_SCORECARD_NOT_SUBMITTED';
  if (/accepted offer/i.test(text)) return 'GATE_OFFER_NOT_ACCEPTED';
  if (/scfhs|joining check/i.test(text)) return 'GATE_JOINING_CHECKS_INCOMPLETE';
  if (/rejection reason/i.test(text)) return 'GATE_REJECT_REASON_REQUIRED';
  if (/outside.*band|grade band/i.test(text)) return 'OFFER_PAY_OUTSIDE_BAND';
  if (/template/i.test(text)) return 'OFFER_SEND_REQUIRES_TEMPLATE';
  if (/file is closed|cannot move/i.test(text)) return 'FILE_CLOSED';
  return undefined;
}

export function FormError({ text, errorCode }: { text: string | null; errorCode?: string | null }) {
  if (!text) return null;
  const code = inferSafeErrorCode(text, errorCode);
  return (
    <div className="rf2-drawer-form__error" role="alert" data-testid="drawer-error">
      <span className="rf2-drawer-form__error-text">{text}</span>
      <button
        type="button"
        className="rf2-drawer-form__help"
        onClick={() =>
          openGuideAssistant({
            question: code
              ? `Why did this action fail with ${code} and what is my Next action?`
              : 'Why was this workflow action blocked and what is my Next action?',
            ...(code ? { errorCode: code } : {}),
            autoSubmit: true,
          })
        }
      >
        <Sparkles size={13} aria-hidden="true" />
        <span>Ask AI Guide</span>
      </button>
    </div>
  );
}

export function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warning' }) {
  return <p className={`rf2-drawer-form__note rf2-drawer-form__note--${tone}`}><Info aria-hidden="true" /> <span>{children}</span></p>;
}

export function Gate({ ok, unknown = false, label, hint }: { ok: boolean; unknown?: boolean; label: string; hint?: string }) {
  return (
    <li className="rf2-gate" data-ok={unknown ? 'unknown' : ok ? 'true' : 'false'}>
      {ok && !unknown ? <CircleCheck aria-hidden="true" /> : <Clock aria-hidden="true" />}
      <span>{label}{unknown ? <span className="rf2-gate__hint"> — could not be checked</span> : hint && !ok ? <span className="rf2-gate__hint"> — {hint}</span> : null}</span>
      <span className="rf2-visually-hidden">{unknown ? '(unknown)' : ok ? '(done)' : '(not done)'}</span>
    </li>
  );
}

export function screeningPlan(file?: ApplicationFile | null) {
  const steps = file?.workspace.stages ?? [];
  const key = (step: typeof steps[number]) => step.stageKey ?? step.name;
  const current = steps.findIndex(step => step.isCurrent);
  const screening = steps.findIndex(step => key(step) === 'Screening');
  const immediate = current >= 0 ? steps[current + 1] : undefined;
  const direct = file?.workspace.application.stage === 'Applied' && immediate && key(immediate) !== 'Screening';
  const configured = direct ? immediate : screening >= 0 ? steps[screening + 1] : undefined;
  const destination = configured ? key(configured) : 'Interview';
  return {
    name: configured?.name ?? 'Interview',
    async advance(ref: { current: StageCursor | null }) {
      if (!ref.current) throw new Error('Reload the application and retry.');
      if (!direct && ref.current.stage === 'Applied') {
        const res = await moveStage(ref.current, 'Screening');
        ref.current = { ...ref.current, stage: 'Screening', version: res?.version ?? ref.current.version + 1 };
      }
      await moveStage(ref.current, destination);
    },
  };
}

export type StageCursor = { id: string; stage: FileStage; version: number };

/** Moves forward one stage at a time (Applied→Screening→Interview), refreshing the version in between and updating the caller's cursor ref. */
export async function advanceTo(cursorRef: { current: StageCursor }, target: FileStage) {
  const order: FileStage[] = ['Applied', 'Screening', 'Interview', 'Offer', 'Pre-Hire', 'Joined'];
  if (!order.includes(cursorRef.current.stage)) throw new Error('Review the current pipeline stage before moving this file.');
  while (order.indexOf(cursorRef.current.stage) < order.indexOf(target)) {
    const next = order[order.indexOf(cursorRef.current.stage) + 1];
    const res = await moveStage(cursorRef.current, next);
    cursorRef.current = {
      id: cursorRef.current.id,
      stage: next,
      version: typeof res?.version === 'number' ? res.version : cursorRef.current.version + 1,
    };
  }
}

export function drawerSearch(params: URLSearchParams | undefined, drawer: DrawerKey, extra?: Record<string, string>): string {
  const next = new URLSearchParams(params);
  next.set('drawer', drawer);
  next.delete('interview');
  next.delete('revise');
  for (const [k, v] of Object.entries(extra ?? {})) next.set(k, v);
  return `?${next.toString()}`;
}
