/**
 * Device-local timezone helpers for scheduling and displaying interview dates/times.
 * Uses the user's browser/device IANA timezone, falling back to 'Africa/Cairo' only
 * if Intl resolution is unavailable in a legacy environment.
 */
const FALLBACK_TIME_ZONE = 'Africa/Cairo';

export function deviceTimeZone(): string {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (resolved && typeof resolved === 'string' && resolved.trim().length > 0) {
      return resolved.trim();
    }
  } catch {
    // Fall back below when Intl timezone lookup is unavailable.
  }
  return FALLBACK_TIME_ZONE;
}

/** Human-readable city/zone label, e.g. "Asia/Riyadh" -> "Riyadh", "Africa/Cairo" -> "Cairo". */
export function deviceTimeZoneLabel(timeZone: string = deviceTimeZone()): string {
  const parts = timeZone.split('/');
  return (parts[parts.length - 1] || timeZone).replace(/_/g, ' ');
}

/**
 * Convert a wall-clock YYYY-MM-DD + HH:mm pair in the given timezone (defaults to the
 * user's device timezone) into a UTC ISO-8601 string.
 */
export function localDateTimeToIso(
  date: string,
  time: string,
  timeZone: string = deviceTimeZone(),
): string {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(guess))
      .map((p) => [p.type, p.value]),
  );
  const asZone = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return new Date(guess - (asZone - guess)).toISOString();
}

/** Compute an HH:mm end time preview from start HH:mm + duration minutes. */
export function computeEndTimeLabel(startTime: string, durationMinutes: number): string | null {
  const match = /^(\d{2}):(\d{2})$/.exec(startTime.trim());
  if (!match || !Number.isFinite(durationMinutes) || durationMinutes <= 0) return null;
  const total = (Number(match[1]) * 60 + Number(match[2]) + durationMinutes) % (24 * 60);
  const hh = String(Math.floor(total / 60)).padStart(2, '0');
  const mm = String(total % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}
