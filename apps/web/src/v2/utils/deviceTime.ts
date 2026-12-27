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
 * Resolve an exact wall clock in the requested IANA timezone.
 *
 * A UTC guess can fall on the opposite side of a DST transition from the actual
 * instant. Check the possible offsets on both sides, then require an exact
 * round trip. Reject skipped and repeated wall times instead of silently
 * scheduling an interview at a different or ambiguous instant.
 */
export function localDateTimeToIso(
  date: string,
  time: string,
  timeZone: string = deviceTimeZone(),
): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    throw new Error('Pick a valid date and start time.');
  }
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const checkDate = new Date(guess);
  if (checkDate.getUTCFullYear() !== y || checkDate.getUTCMonth() !== m - 1 ||
      checkDate.getUTCDate() !== d || checkDate.getUTCHours() !== hh ||
      checkDate.getUTCMinutes() !== mm) {
    throw new Error('Pick a valid date and start time.');
  }
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const wallTime = (instant: number): number => {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map((p) => [p.type, p.value]));
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  };

  const offsets = new Set<number>();
  // All current IANA UTC offsets lie within this window. Sample both sides
  // (including half-hour shifts) so the requested wall time determines which
  // offset is valid, rather than the offset at the original UTC guess.
  for (const hours of [-36, -24, -12, 0, 12, 24, 36]) {
    const instant = guess + hours * 3_600_000;
    offsets.add(wallTime(instant) - instant);
  }
  const matches = [...offsets]
    .map((offset) => guess - offset)
    .filter((instant) => wallTime(instant) === guess);
  if (matches.length === 0) {
    throw new Error('This start time does not exist in your device timezone because the clocks change. Choose another time.');
  }
  if (matches.length > 1) {
    throw new Error('This start time occurs twice in your device timezone because the clocks change. Choose another time.');
  }
  return new Date(matches[0]).toISOString();
}

/** Show the actual local end time after the elapsed interview duration, even across a clock change. */
export function computeEndTimeLabel(
  date: string,
  startTime: string,
  durationMinutes: number,
  timeZone: string = deviceTimeZone(),
): string | null {
  if (!date || !Number.isFinite(durationMinutes) || durationMinutes <= 0) return null;
  try {
    const start = localDateTimeToIso(date, startTime.trim(), timeZone);
    const end = new Date(new Date(start).getTime() + durationMinutes * 60_000);
    return new Intl.DateTimeFormat('en-GB', {
      timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
    }).format(end);
  } catch {
    return null;
  }
}
