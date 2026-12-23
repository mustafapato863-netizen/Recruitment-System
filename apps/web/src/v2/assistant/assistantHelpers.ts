import { matchPath } from 'react-router-dom';
import { SCREEN_ROUTES } from '../screenRegistry';
import type { GuideCopy } from './guideCopy';

const NATIVE_V2_PATTERNS = SCREEN_ROUTES
  .filter((route) => route.surface === 'v2')
  .map((route) => route.path);

export type AssistantErrorKind = 'rate-limited' | 'restricted' | 'auth' | 'retryable';

export interface ClassifiedAssistantError {
  kind: AssistantErrorKind;
  message: string;
  canRetry: boolean;
}

export type SuggestionCardKind = 'report' | 'blocker' | 'access' | 'interview' | 'offer' | 'guide';

const SAFE_ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{2,64}$/;
const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'code',
  'password',
  'pass',
  'secret',
  'email',
  'phone',
  'mobile',
  'invite',
  'reset',
  'key',
  'apikey',
  'authorization',
  'auth',
  'ssn',
  'iqama',
  'nationalid',
]);

/** Allow only safe app-relative paths (no protocol, no protocol-relative //, no backslashes or whitespace). */
export function isSafeInternalRoute(route: string): boolean {
  if (typeof route !== 'string') return false;
  const trimmed = route.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return false;
  if (/[\s\\]/.test(trimmed)) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** Match pathname strictly against registered native V2 routes (excludes redirects, public routes, and catch-all). */
export function isRegisteredNativeRoute(pathname: string): boolean {
  return NATIVE_V2_PATTERNS.some((pattern) => Boolean(matchPath({ path: pattern, end: true }, pathname)));
}

/**
 * Validate and normalize an assistant action route:
 * - must be a safe app-relative path
 * - must match a registered native V2 screen (preserves valid query/hash)
 * - must satisfy the optional shell permission/seat predicate
 */
export function resolveSafeAssistantRoute(
  route: string,
  canOpenRoute?: (route: string) => boolean,
): string | null {
  if (!isSafeInternalRoute(route)) return null;
  const trimmed = route.trim();
  const hashIdx = trimmed.indexOf('#');
  const beforeHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const hash = hashIdx >= 0 ? trimmed.slice(hashIdx) : '';
  const queryIdx = beforeHash.indexOf('?');
  const pathname = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash;
  const search = queryIdx >= 0 ? beforeHash.slice(queryIdx) : '';
  try {
    decodeURIComponent(pathname);
    if (search.length > 1) decodeURIComponent(search.slice(1));
  } catch {
    return null;
  }
  if (!isRegisteredNativeRoute(pathname)) return null;
  const normalized = `${pathname}${search}${hash}`;
  if (canOpenRoute && !canOpenRoute(normalized)) return null;
  return normalized;
}

export function sanitizeErrorCode(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const normalized = raw.trim().toUpperCase();
  return SAFE_ERROR_CODE_RE.test(normalized) ? normalized : undefined;
}

/** Keep pathname and safe non-sensitive query params so tokens/emails/secrets are never sent as context. */
export function sanitizeRouteContext(pathname: string, search: string): string {
  const safePath = pathname.startsWith('/') ? pathname : '/';
  if (!search || search === '?') return safePath;
  const incoming = new URLSearchParams(search);
  const filtered = new URLSearchParams();
  incoming.forEach((value, key) => {
    const lowerKey = key.toLowerCase();
    if (SENSITIVE_QUERY_KEYS.has(lowerKey)) return;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 120) return;
    if (trimmed.includes('@')) return;
    filtered.set(key, trimmed);
  });
  const qs = filtered.toString();
  return qs ? `${safePath}?${qs}` : safePath;
}

export function classifyAskError(err: unknown, copy: GuideCopy): ClassifiedAssistantError {
  const apiErr = (err && typeof err === 'object' ? err : {}) as {
    statusCode?: number;
    status?: number;
    retryAfterSeconds?: number | null;
    message?: string;
  };
  const status = apiErr.statusCode ?? apiErr.status;
  if (status === 429) {
    const wait = typeof apiErr.retryAfterSeconds === 'number' && Number.isFinite(apiErr.retryAfterSeconds) && apiErr.retryAfterSeconds > 0
      ? Math.ceil(apiErr.retryAfterSeconds)
      : 30;
    return {
      kind: 'rate-limited',
      message: copy.errorAskRateLimited(wait),
      canRetry: true,
    };
  }
  if (status === 403) {
    return {
      kind: 'restricted',
      message: apiErr.message?.trim() || copy.errorAskRestricted,
      canRetry: false,
    };
  }
  if (status === 401) {
    return {
      kind: 'auth',
      message: copy.errorAskAuth,
      canRetry: false,
    };
  }
  return {
    kind: 'retryable',
    message: apiErr.message?.trim() || copy.errorAskFallback,
    canRetry: true,
  };
}

export function classifySuggestionsError(err: unknown, copy: GuideCopy): ClassifiedAssistantError {
  const apiErr = (err && typeof err === 'object' ? err : {}) as { statusCode?: number; status?: number };
  const status = apiErr.statusCode ?? apiErr.status;
  if (status === 429) {
    return { kind: 'rate-limited', message: copy.errorSuggestionsRateLimited, canRetry: true };
  }
  if (status === 403) {
    return { kind: 'restricted', message: copy.errorSuggestionsRestricted, canRetry: false };
  }
  if (status === 401) {
    return { kind: 'auth', message: copy.errorAskAuth, canRetry: false };
  }
  return { kind: 'retryable', message: copy.errorSuggestionsRetryable, canRetry: true };
}

export function classifySuggestionKind(prompt: string): SuggestionCardKind {
  if (/GATE_[A-Z0-9_]+|OFFER_[A-Z0-9_]+|USER_OWNS_|DUE_DATE|FILE_CLOSED|blocked|error|fail|خطأ|معطل|عائق|ليه/i.test(prompt)) {
    return 'blocker';
  }
  if (/report|count|total|how many|live|metric|number|kpi|تقرير|كام|عدد|إجمالي|أرقام/i.test(prompt)) {
    return 'report';
  }
  if (/user|role|permission|access|deactivate|reactivate|invite|مستخدم|صلاحي|دور|تعطيل|تفعيل/i.test(prompt)) {
    return 'access';
  }
  if (/interview|scorecard|schedule|مقابل|تقييم|جدول/i.test(prompt)) {
    return 'interview';
  }
  if (/offer|salary|joining|عرض|أوفر|مباشر/i.test(prompt)) {
    return 'offer';
  }
  return 'guide';
}

/** Extract explicitly labeled scope / date-range lines from a live-report answer; never fabricates values. */
export function extractVerifiedLiveScope(text: string): { scope?: string; dateRange?: string } {
  const lines = text.split(/\r?\n/);
  let scope: string | undefined;
  let dateRange: string | undefined;
  for (const raw of lines) {
    const clean = raw.replace(/\*\*/g, '').replace(/^[-*•]\s+/, '').trim();
    if (!scope) {
      const m = clean.match(/^(?:Scope|Verified scope|النطاق(?:\s+الموثّ?ق)?)\s*:\s*(.+)$/iu);
      if (m?.[1]?.trim()) scope = m[1].trim();
    }
    if (!dateRange) {
      const m = clean.match(/^(?:Date range|Period|Range|Time range|الفترة(?:\s+الزمنية)?|النطاق\s+الزمني)\s*:\s*(.+)$/iu);
      if (m?.[1]?.trim()) dateRange = m[1].trim();
    }
    if (scope && dateRange) break;
  }
  return {
    ...(scope ? { scope } : {}),
    ...(dateRange ? { dateRange } : {}),
  };
}

export function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.reducedMotion === 'true') {
    return true;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return false;
}
