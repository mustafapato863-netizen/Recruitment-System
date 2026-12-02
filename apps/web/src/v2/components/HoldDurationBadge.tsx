import { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { formatHoldDuration, holdTickIntervalMs } from '../api/jobs';

/**
 * Live elapsed timer badge displayed while a vacancy is On Hold.
 * Ticks every second during the first hour so pausing a job shows immediate timer feedback.
 */
export function HoldDurationBadge({ heldAt }: { heldAt?: string | null }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const intervalMs = holdTickIntervalMs(heldAt, nowMs);

  useEffect(() => {
    if (!heldAt || intervalMs === null) return undefined;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [heldAt, intervalMs]);

  const label = formatHoldDuration(heldAt, nowMs);
  if (!label) return null;

  const sinceTitle = heldAt ? `Paused since ${new Date(heldAt).toLocaleString('en-GB', { timeZone: 'Africa/Cairo' })}` : undefined;

  return (
    <span className="rf2-hold-timer" title={sinceTitle} aria-label={`Paused for ${label}`}>
      <Clock aria-hidden="true" />
      <time dateTime={heldAt ?? undefined}>Paused · {label}</time>
    </span>
  );
}
