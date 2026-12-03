import type { ScreeningContext } from '../api/applicationFile';

export const SCREEN_METHODS = ['Phone', 'Video', 'In person', 'WhatsApp', 'Email'] as const;
export const SCREEN_OUTCOMES = ['Passed', 'On Hold', 'Failed'] as const;
export const SCREEN_NEXT_STEPS = ['Move to interview', 'Keep in screening', 'Request information', 'Do not proceed'] as const;
export const CURRENCIES = ['EGP', 'SAR', 'AED', 'USD'] as const;
export const PERIODS = ['Monthly', 'Annual'] as const;

export function todayInputDate(): string {
  try {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export type SalaryFitStatus = 'below' | 'within' | 'above' | 'not_comparable' | 'range_missing' | 'not_recorded';

export function computeSalaryFit(
  expectedRaw: string,
  expectedCurrency: string,
  expectedPeriod: string,
  range: ScreeningContext['vacancySalaryRange'] | null | undefined,
): SalaryFitStatus {
  const trimmed = expectedRaw.trim();
  if (!trimmed) return 'not_recorded';
  const expected = Number(trimmed);
  if (!Number.isFinite(expected) || expected < 0) return 'not_recorded';
  if (!range || (range.min == null && range.max == null)) return 'range_missing';
  const rCurrency = (range.currency ?? '').trim().toUpperCase();
  const eCurrency = expectedCurrency.trim().toUpperCase();
  const rPeriod = (range.period ?? '').trim().toLowerCase();
  const ePeriod = expectedPeriod.trim().toLowerCase();
  if (!rCurrency || !eCurrency || !rPeriod || !ePeriod || rCurrency !== eCurrency || rPeriod !== ePeriod) {
    return 'not_comparable';
  }
  if (range.min != null && expected < range.min) return 'below';
  if (range.max != null && expected > range.max) return 'above';
  return 'within';
}

export const FIT_BADGE: Record<SalaryFitStatus, { tone: 'success' | 'warning' | 'neutral' | 'info'; label: string }> = {
  within: { tone: 'success', label: 'Within Range' },
  below: { tone: 'info', label: 'Below Range' },
  above: { tone: 'warning', label: 'Overscale' },
  not_comparable: { tone: 'warning', label: 'Incomparable salary data — currency or period differs / incomplete' },
  range_missing: { tone: 'neutral', label: 'Salary range unavailable or restricted' },
  not_recorded: { tone: 'neutral', label: 'Expected salary not recorded' },
};

export function formatRange(range: ScreeningContext['vacancySalaryRange'] | null | undefined): string {
  if (!range || (range.min == null && range.max == null)) return 'Unavailable (not set or restricted)';
  const minText = range.min != null ? range.min.toLocaleString('en-US') : '—';
  const maxText = range.max != null ? range.max.toLocaleString('en-US') : '—';
  const cur = range.currency ? ` ${range.currency}` : '';
  const period = range.period ? ` / ${range.period}` : '';
  return `${minText} – ${maxText}${cur}${period}`;
}
