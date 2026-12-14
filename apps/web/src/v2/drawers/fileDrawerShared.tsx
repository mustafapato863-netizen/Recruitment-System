import { useState, type ReactNode } from 'react';
import { CircleCheck, Clock, Info } from 'lucide-react';
import { DrawerV2, type DrawerV2Props } from '../../components/v2/Drawer';
import { moveStage, type ApplicationFile, type FileStage } from '../api/applicationFile';
import { bannerError, fieldError, serverFormErrors, NO_SERVER_ERRORS, type ServerFormErrors } from '../forms/serverErrors';
import { GATE_COPY, JOINING_CHECK_TYPES, domainError } from '../api/gates';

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

export const TZ = 'Africa/Cairo';

const CHECK_LABEL: Record<string, string> = Object.fromEntries(JOINING_CHECK_TYPES.map((c) => [c.type, c.label]));

/** Error copy by code (no message matching): GATE_* → gate copy + missing[]; other domain codes → the server's message; 403 is explicit. */
export function errorText(error: unknown): string {
  const d = domainError(error);
  if (d?.code === 'FILE_CLOSED') return d.message || 'This file is closed. Joined, Rejected and Withdrawn files do not move.';
  if (d?.code === 'JOB_NOT_OWNED') return 'Only the job owner or their manager can do this.';
  if (d?.gate) return `${GATE_COPY[d.gate].message}${d.missing?.length ? ` Missing: ${d.missing.map((m) => CHECK_LABEL[m] ?? m).join(', ')}.` : ''} ${GATE_COPY[d.gate].fix}`;
  if (d?.message) return d.message;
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
  const [server, setServer] = useState<ServerFormErrors>(NO_SERVER_ERRORS);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null); setServer(NO_SERVER_ERRORS);
    try { await fn(); onDone(); } catch (e) {
      const f = serverFormErrors(e);
      const inline = Object.keys(f.byField).length > 0;
      setServer(f);
      setError(inline ? bannerError(f, shown) : errorText(e));
    } finally { setBusy(false); }
  };
  const at = (...names: string[]) => fieldError(server, ...names);
  return { busy, error, run, setError, server, at };
}

export function FormError({ text }: { text: string | null }) {
  return text ? <p className="rf2-drawer-form__error" role="alert" data-testid="drawer-error">{text}</p> : null;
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

export function drawerSearch(params: URLSearchParams | undefined, drawer: DrawerKey): string {
  const next = new URLSearchParams(params);
  next.set('drawer', drawer);
  next.delete('interview');
  return `?${next.toString()}`;
}
