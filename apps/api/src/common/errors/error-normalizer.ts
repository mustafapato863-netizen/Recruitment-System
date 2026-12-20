import { HttpException, HttpStatus } from '@nestjs/common';
import { errorCodes } from '@recruitflow/contracts';
import type {
  ErrorCode,
  ErrorEnvelope,
  ErrorFieldErrors,
} from '@recruitflow/contracts';

/**
 * M1-G3 — Single source of truth for translating any exception thrown inside
 * the API into the shared stable error envelope.
 *
 * Security rules enforced here:
 * - Never expose raw Prisma codes/meta/messages, SQL, stack traces, schema
 *   details, filesystem paths, tokens, passwords, or internal service names.
 * - Preserve HTTP status codes established by existing contracts.
 * - Preserve safe, pre-authored public messages that are part of known
 *   contracts.
 * - Never convert an authorization failure into a successful response.
 * - Tenant-isolation 404/403 behavior must stay a safe, existence-neutral 404.
 */

export const GENERIC_500_MESSAGE =
  'An unexpected server error occurred. Please contact support if the issue persists.';

/** Server log includes the resolved request ID so operators can correlate. */
export const GENERIC_503_MESSAGE =
  'A required service is temporarily unavailable. Please try again shortly.';

const VALIDATION_MESSAGE = 'Please correct the highlighted fields.';
const UNAUTHENTICATED_MESSAGE =
  'Authentication is required. Please sign in to continue.';
const FORBIDDEN_MESSAGE =
  'You do not have permission to perform this action.';
const NOT_FOUND_MESSAGE = 'The requested record or resource was not found.';
const CONFLICT_MESSAGE =
  'The request conflicts with the current state of the resource.';
const FILE_TOO_LARGE_MESSAGE = 'The uploaded file is too large.';
const FILE_INVALID_MESSAGE = 'The uploaded file is invalid or unsupported.';
const TOKEN_INVALID_MESSAGE =
  'Your sign-in token is invalid. Please sign in again.';
const SESSION_EXPIRED_MESSAGE =
  'Your session has expired. Please sign in again to continue.';

/**
 * Legacy machine codes thrown by services before M1-G3 are mapped onto the
 * stable public registry. The existing `message` strings are preserved because
 * they are part of known frontend contracts.
 */
const LEGACY_CODE_MAP: Record<string, ErrorCode> = {
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  INACTIVE_ACCOUNT: 'UNAUTHENTICATED',
  ACCOUNT_LOCKED: 'RATE_LIMITED',
  USER_NOT_FOUND: 'UNAUTHENTICATED',
  INVALID_REFRESH_TOKEN: 'TOKEN_INVALID',
  INVALID_PASSWORD_RESET_TOKEN: 'TOKEN_INVALID',
  INVALID_EMAIL_VERIFICATION_TOKEN: 'TOKEN_INVALID',
  INVALID_VERIFICATION_TOKEN: 'TOKEN_INVALID',
};

const FAIL_SAFE_AUDIT_REASON = 'An unexpected server error occurred';

type PrismaErrorLike = {
  name: string;
  code?: string;
  message?: string;
  meta?: unknown;
};

type MulterErrorLike = {
  name: string;
  code?: string;
  message?: string;
};

type JwtErrorLike = {
  name: string;
  message?: string;
  expiredAt?: Date;
};

function isPrismaKnownError(err: unknown): err is PrismaErrorLike {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as PrismaErrorLike).name === 'PrismaClientKnownRequestError'
  );
}

function messageIndicatesInvalidUuid(message: string | undefined): boolean {
  if (!message) return false;
  return (
    /invalid input syntax for type uuid/i.test(message) ||
    /error creating uuid/i.test(message)
  );
}

function invalidUuidValidationError(logContext: string): NormalizedError {
  return {
    statusCode: HttpStatus.BAD_REQUEST,
    code: 'VALIDATION_ERROR',
    message: VALIDATION_MESSAGE,
    retryable: false,
    retryAfterSeconds: null,
    logContext,
  };
}

function isPrismaValidationError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as PrismaErrorLike).name === 'PrismaClientValidationError'
  );
}

function isPrismaUnknownRequestError(err: unknown): err is PrismaErrorLike {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as PrismaErrorLike).name === 'PrismaClientUnknownRequestError'
  );
}

function isPrismaInitError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as PrismaErrorLike).name === 'PrismaClientInitializationError'
  );
}

function isMulterError(err: unknown): err is MulterErrorLike {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as MulterErrorLike).name === 'MulterError'
  );
}

function isTokenExpiredError(err: unknown): err is JwtErrorLike {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as JwtErrorLike).name === 'TokenExpiredError'
  );
}

function isJsonWebTokenError(err: unknown): err is JwtErrorLike {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as JwtErrorLike).name === 'JsonWebTokenError'
  );
}

function stableCodeByStatus(status: number): ErrorCode {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return 'VALIDATION_ERROR';
    case HttpStatus.UNAUTHORIZED:
      return 'UNAUTHENTICATED';
    case HttpStatus.FORBIDDEN:
      return 'FORBIDDEN';
    case HttpStatus.NOT_FOUND:
      return 'NOT_FOUND';
    case HttpStatus.CONFLICT:
      return 'CONFLICT';
    case HttpStatus.TOO_MANY_REQUESTS:
      return 'RATE_LIMITED';
    case HttpStatus.SERVICE_UNAVAILABLE:
      return 'INTEGRATION_UNAVAILABLE';
    case HttpStatus.BAD_GATEWAY:
      return 'ASYNC_JOB_FAILED';
    default:
      return 'INTERNAL_ERROR';
  }
}

function isRetryableStatus(status: number): boolean {
  return (
    status === HttpStatus.TOO_MANY_REQUESTS ||
    status === HttpStatus.SERVICE_UNAVAILABLE ||
    status === HttpStatus.BAD_GATEWAY
  );
}

export interface NormalizedError {
  statusCode: number;
  code: ErrorCode;
  message: string;
  fields?: ErrorFieldErrors;
  details?: Record<string, unknown>;
  retryable: boolean;
  retryAfterSeconds?: number | null;
  gate?: string;
  missing?: string[];
  band?: Record<string, string | number | null>;
  offeredMonthlyBase?: number;
  /** B2-15: the first offending input on a 400 (dotted path). */
  field?: string;
  /** B2-9: per-kind counts on blocking 409s (USER_OWNS_OPEN_WORK, JOB_HAS_OPEN_APPLICATIONS). */
  counts?: Record<string, number>;
  /** Server-side diagnostic context (sanitized). Never returned to clients. */
  logContext?: string;
}

function safeMessage(input: unknown, fallback: string): string {
  let text = '';
  if (typeof input === 'string' && input.trim()) {
    text = input;
  } else if (Array.isArray(input)) {
    const strings = input.filter(
      (item): item is string => typeof item === 'string' && Boolean(item.trim()),
    );
    if (strings.length > 0) text = strings.join(', ');
  }

  if (!text) return fallback;

  if (text.length > 320 || containsUnsafeDiagnostic(text)) {
    return fallback;
  }

  return text;
}

/**
 * Error messages are server-authored today, but they can still accidentally
 * contain runtime diagnostics or secret material when a new integration is
 * added. Keep this check centralized and fail safe for both response messages
 * and persisted audit reasons.
 */
function containsUnsafeDiagnostic(input: string): boolean {
  return [
    /\b(?:prisma|sql|database|query|node_modules)\b/i,
    /\b(?:password|passwd|secret|api[ _-]?key|access[ _-]?token|refresh[ _-]?token|authorization|cookie)\b/i,
    /\b(?:bearer|jwt|stack(?:\s+trace)?|referenceerror|typeerror|exception)\b/i,
    /\b(?:select\s+.+\s+from|insert\s+into|update\s+.+\s+set|delete\s+from)\b/i,
    /(?:[a-z]:\\|\/home\/|\/usr\/|\/var\/|\/opt\/|\/tmp\/|\/etc\/|file:\/\/)/i,
    /\beyj[a-z0-9_-]{12,}\b/i,
    /\[object\s+object\]/i,
  ].some((pattern) => pattern.test(input));
}

function safeFallbackMessage(status: number, code: ErrorCode): string {
  switch (code) {
    case 'VALIDATION_ERROR':
      return VALIDATION_MESSAGE;
    case 'UNAUTHENTICATED':
      return UNAUTHENTICATED_MESSAGE;
    case 'INVALID_CREDENTIALS':
      return 'Invalid email or password';
    case 'TOKEN_INVALID':
    case 'TOKEN_EXPIRED':
      return TOKEN_INVALID_MESSAGE;
    case 'SESSION_EXPIRED':
      return SESSION_EXPIRED_MESSAGE;
    case 'FORBIDDEN':
      return FORBIDDEN_MESSAGE;
    case 'NOT_FOUND':
      return NOT_FOUND_MESSAGE;
    case 'CONFLICT':
      return CONFLICT_MESSAGE;
    case 'FILE_TOO_LARGE':
      return FILE_TOO_LARGE_MESSAGE;
    case 'FILE_INVALID':
    case 'FILE_UNSAFE':
      return FILE_INVALID_MESSAGE;
    case 'IMPORT_INVALID':
    case 'IMPORT_CONFLICT':
      return 'The import could not be processed safely.';
    case 'EXPORT_FAILED':
      return 'The export could not be completed. Please try again.';
    case 'ASYNC_JOB_FAILED':
    case 'INTEGRATION_UNAVAILABLE':
      return GENERIC_503_MESSAGE;
    case 'RATE_LIMITED':
      return 'Too many requests. Please try again later.';
    default:
      return status >= 500 ? GENERIC_500_MESSAGE : 'The request could not be completed.';
  }
}

function sanitizeDiagnostic(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) return 'redacted diagnostic';
  const text = input.trim();
  if (containsUnsafeDiagnostic(text)) return 'redacted diagnostic';
  return text.length > 1000 ? `${text.slice(0, 997)}...` : text;
}

export function safeStackForLogs(exception: unknown): string | undefined {
  if (!(exception instanceof Error)) return undefined;
  return sanitizeDiagnostic(exception.stack ?? exception.message);
}

/**
 * Convert an arbitrary exception into the stable envelope used by the global
 * filter and by audit logging. Pure function — performs no I/O and no logging.
 */
export function normalizeError(
  exception: unknown,
  path?: string,
): NormalizedError {
  const requestPath = path ?? '';

  // ── Multer / file upload errors ─────────────────────────────────────────
  if (isMulterError(exception)) {
    if (exception.code === 'LIMIT_FILE_SIZE') {
      return {
        statusCode: HttpStatus.BAD_REQUEST,
        code: 'FILE_TOO_LARGE',
        message: FILE_TOO_LARGE_MESSAGE,
        retryable: false,
        retryAfterSeconds: null,
        logContext: sanitizeDiagnostic(`Multer file size limit exceeded: ${exception.message}`),
      };
    }
    return {
      statusCode: HttpStatus.BAD_REQUEST,
      code: 'FILE_INVALID',
      message: FILE_INVALID_MESSAGE,
      retryable: false,
      retryAfterSeconds: null,
      logContext: sanitizeDiagnostic(`Multer upload error: ${exception.message}`),
    };
  }

  // ── Prisma known request errors ─────────────────────────────────────────
  if (isPrismaKnownError(exception)) {
    const code = exception.code;
    const logContext = `Prisma request error (internal code ${code ?? 'unknown'})`;
    switch (code) {
      case 'P2002':
      case 'P2003':
      case 'P2011':
      case 'P2014':
        return {
          statusCode: HttpStatus.CONFLICT,
          code: 'CONFLICT',
          message: CONFLICT_MESSAGE,
          retryable: false,
          retryAfterSeconds: null,
          logContext,
        };
      case 'P2025':
        return {
          statusCode: HttpStatus.NOT_FOUND,
          code: 'NOT_FOUND',
          message: NOT_FOUND_MESSAGE,
          retryable: false,
          retryAfterSeconds: null,
          logContext,
        };
      case 'P2034':
        return {
          statusCode: HttpStatus.CONFLICT,
          code: 'CONFLICT',
          message:
            'A temporary conflict prevented this request from completing. Please try again.',
          retryable: true,
          retryAfterSeconds: null,
          logContext,
        };
      case 'P2023':
        if (messageIndicatesInvalidUuid(exception.message)) {
          return invalidUuidValidationError('Rejected a malformed UUID stored as a database error');
        }
        return {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          code: 'INTERNAL_ERROR',
          message: GENERIC_500_MESSAGE,
          retryable: false,
          retryAfterSeconds: null,
          logContext,
        };
      default:
        return {
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          code: 'INTERNAL_ERROR',
          message: GENERIC_500_MESSAGE,
          retryable: false,
          retryAfterSeconds: null,
          logContext,
        };
    }
  }

  // ── Prisma validation errors ────────────────────────────────────────────
  if (isPrismaValidationError(exception)) {
    return {
      statusCode: HttpStatus.BAD_REQUEST,
      code: 'VALIDATION_ERROR',
      message: VALIDATION_MESSAGE,
      retryable: false,
      retryAfterSeconds: null,
      logContext: 'Prisma validation error',
    };
  }

  // ── Prisma initialization / connection errors ───────────────────────────
  if (isPrismaInitError(exception)) {
    return {
      statusCode: HttpStatus.SERVICE_UNAVAILABLE,
      code: 'INTEGRATION_UNAVAILABLE',
      message: GENERIC_503_MESSAGE,
      retryable: true,
      retryAfterSeconds: null,
      logContext: 'Prisma client initialization/connection error',
    };
  }

  // ── JWT expiry / invalidity surfaced by passport strategies ─────────────
  if (isTokenExpiredError(exception)) {
    const onRefresh = requestPath.endsWith('/auth/refresh');
    return {
      statusCode: HttpStatus.UNAUTHORIZED,
      code: onRefresh ? 'SESSION_EXPIRED' : 'TOKEN_EXPIRED',
      message: onRefresh ? SESSION_EXPIRED_MESSAGE : TOKEN_INVALID_MESSAGE,
      retryable: false,
      retryAfterSeconds: null,
      logContext: onRefresh ? 'Refresh token expired' : 'Access token expired',
    };
  }

  if (isJsonWebTokenError(exception)) {
    return {
      statusCode: HttpStatus.UNAUTHORIZED,
      code: 'TOKEN_INVALID',
      message: TOKEN_INVALID_MESSAGE,
      retryable: false,
      retryAfterSeconds: null,
      logContext: 'JWT validation failed',
    };
  }

  // ── NestJS HttpException (controllers, services, guards, pipes) ─────────
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const res = exception.getResponse();

    if (status === HttpStatus.PAYLOAD_TOO_LARGE) {
      return {
        statusCode: status,
        code: 'FILE_TOO_LARGE',
        message: FILE_TOO_LARGE_MESSAGE,
        retryable: false,
        retryAfterSeconds: null,
        logContext: 'Upload payload exceeded the configured file size limit',
      };
    }

    if (typeof res === 'string') {
      const code = stableCodeByStatus(status);
      const uuidPipeMessage = status === HttpStatus.BAD_REQUEST && /^validation failed \(uuid\b/i.test(res);
      return {
        statusCode: status,
        code,
        message: status >= 500
          ? code === 'INTEGRATION_UNAVAILABLE'
            ? GENERIC_503_MESSAGE
            : GENERIC_500_MESSAGE
          : uuidPipeMessage
            ? VALIDATION_MESSAGE
            : safeMessage(res, safeFallbackMessage(status, code)),
        retryable: isRetryableStatus(status),
        retryAfterSeconds: null,
        ...(status >= 500
          ? { logContext: `HttpException (${status}) with plain message` }
          : {}),
      };
    }

    if (typeof res === 'object' && res !== null) {
      const resObj = res as Record<string, unknown>;

      const bodyCode =
        typeof resObj.code === 'string' ? resObj.code : undefined;
      const stableCode: ErrorCode | null = resolveStableCode(
        bodyCode,
        status,
      );

      const hasFieldErrors = isFieldErrors(resObj.fields);
      const fields = hasFieldErrors
        ? (resObj.fields as ErrorFieldErrors)
        : undefined;
      const details =
        (status === HttpStatus.CONFLICT || status === HttpStatus.BAD_REQUEST || bodyCode === 'STAGE_GATE_BLOCKED') &&
        isSafePublicDetails(resObj.details)
          ? resObj.details
          : undefined;

      // B5: gate 409s keep { gate, missing[] } (short strings only).
      const gateInfo =
        stableCode.startsWith('GATE_') &&
        typeof resObj.gate === 'string' && resObj.gate.length <= 60 &&
        Array.isArray(resObj.missing) &&
        resObj.missing.every((m: unknown) => typeof m === 'string' && m.length <= 80)
          ? { gate: resObj.gate, missing: resObj.missing as string[] }
          : undefined;

      // B7: band errors keep the band (flat scalars only; pay figures are already
      // omitted by the service for callers without OFFER_PAY_VIEW).
      const flat = (v: unknown): v is Record<string, string | number | null> =>
        typeof v === 'object' && v !== null && !Array.isArray(v) &&
        Object.values(v).every((x) => x === null || typeof x === 'number' || (typeof x === 'string' && x.length <= 120));
      const bandInfo =
        (stableCode === 'GRADE_BAND_MISSING' || stableCode === 'OFFER_PAY_OUTSIDE_BAND') && flat(resObj.band)
          ? { band: resObj.band, ...(typeof resObj.offeredMonthlyBase === 'number' ? { offeredMonthlyBase: resObj.offeredMonthlyBase } : {}) }
          : undefined;

      // B2-9: 409s that block a deactivation keep their counts (flat non-negative integers only).
      const counts =
        status === HttpStatus.CONFLICT && typeof resObj.counts === 'object' && resObj.counts !== null && !Array.isArray(resObj.counts) &&
        Object.keys(resObj.counts).length <= 20 &&
        Object.entries(resObj.counts as Record<string, unknown>).every(([k, v]) => /^[A-Za-z]{1,60}$/.test(k) && Number.isInteger(v) && (v as number) >= 0)
          ? (resObj.counts as Record<string, number>)
          : undefined;

      const rawMessage = Array.isArray(resObj.message)
        ? resObj.message
        : typeof resObj.message === 'string'
          ? resObj.message
          : undefined;

      let message: string;
      if (status >= 500) {
        message =
          stableCode === 'INTEGRATION_UNAVAILABLE'
            ? GENERIC_503_MESSAGE
            : GENERIC_500_MESSAGE;
      } else if (hasFieldErrors && stableCode === 'VALIDATION_ERROR') {
        message = VALIDATION_MESSAGE;
      } else if (rawMessage !== undefined) {
        message = safeMessage(rawMessage, safeFallbackMessage(status, stableCode));
      } else if (hasFieldErrors) {
        message = VALIDATION_MESSAGE;
      } else if (stableCode === 'VALIDATION_ERROR') {
        message = VALIDATION_MESSAGE;
      } else if (status === HttpStatus.UNAUTHORIZED) {
        message = UNAUTHENTICATED_MESSAGE;
      } else if (status === HttpStatus.FORBIDDEN) {
        message = FORBIDDEN_MESSAGE;
      } else {
        message = GENERIC_500_MESSAGE;
      }

      const retryAfter =
        typeof resObj.retryAfterSeconds === 'number'
          ? resObj.retryAfterSeconds
          : typeof resObj.retryAfterSeconds === 'string' &&
              /^\d+$/.test(resObj.retryAfterSeconds)
            ? Number(resObj.retryAfterSeconds)
            : undefined;

      const retryable =
        typeof resObj.retryable === 'boolean'
          ? resObj.retryable
          : stableCode === 'RATE_LIMITED' ||
            status === HttpStatus.TOO_MANY_REQUESTS ||
            (status >= 500 && status <= 599 && retryable5xx(stableCode));

      return {
        statusCode: status,
        code: stableCode,
        message,
        ...(hasFieldErrors && fields ? { fields } : {}),
        ...(details ? { details } : {}),
        ...(gateInfo ?? {}),
        ...(bandInfo ?? {}),
        ...(counts ? { counts } : {}),
        ...(status === HttpStatus.BAD_REQUEST && typeof resObj.field === 'string' && /^[A-Za-z0-9_.]{1,120}$/.test(resObj.field) ? { field: resObj.field } : {}),
        retryable,
        retryAfterSeconds:
          retryAfter ?? (status === HttpStatus.TOO_MANY_REQUESTS ? null : null),
        ...(status >= 500
          ? { logContext: `HttpException (${status}) code=${stableCode}` }
          : {}),
      };
    }

    // Defensive fallback for exotic HttpException shapes.
    return {
      statusCode: status,
      code: stableCodeByStatus(status),
      message:
        status === HttpStatus.UNAUTHORIZED
          ? UNAUTHENTICATED_MESSAGE
          : GENERIC_500_MESSAGE,
      retryable: isRetryableStatus(status),
      retryAfterSeconds:
        status === HttpStatus.TOO_MANY_REQUESTS ? null : null,
    };
  }

  // ── Driver errors that bypassed the UUID pipe ──────────────────────────
  if (
    isPrismaUnknownRequestError(exception) &&
    messageIndicatesInvalidUuid(exception.message)
  ) {
    return invalidUuidValidationError('Rejected a malformed UUID reported by the database driver');
  }

  // ── Unknown runtime errors ──────────────────────────────────────────────
  if (exception instanceof Error) {
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      code: 'INTERNAL_ERROR',
      message: GENERIC_500_MESSAGE,
      retryable: false,
      retryAfterSeconds: null,
      logContext: sanitizeDiagnostic(exception.message || exception.name),
    };
  }

  return {
    statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
    code: 'INTERNAL_ERROR',
    message: GENERIC_500_MESSAGE,
    retryable: false,
    retryAfterSeconds: null,
    logContext: 'Unknown non-Error exception',
  };
}

function retryable5xx(code: ErrorCode): boolean {
  return (
    code === 'INTEGRATION_UNAVAILABLE' ||
    code === 'ASYNC_JOB_FAILED' ||
    code === 'EXPORT_FAILED'
  );
}

function resolveStableCode(
  bodyCode: string | undefined,
  status: number,
): ErrorCode {
  if (bodyCode) {
    const direct = LEGACY_CODE_MAP[bodyCode];
    if (direct) return direct;
    if (isStableCode(bodyCode)) return bodyCode as ErrorCode;
  }
  return stableCodeByStatus(status);
}

/** Allowlist = the shared registry in @recruitflow/contracts (incl. B3/B4/B5/B6 domain codes). */
function isStableCode(value: string): boolean {
  return (errorCodes as readonly string[]).includes(value);
}

function isFieldErrors(value: unknown): value is ErrorFieldErrors {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (item) =>
        Array.isArray(item) && item.every((entry) => typeof entry === 'string'),
    )
  );
}

/** Builds the exact public envelope emitted to API clients. */
export function buildErrorEnvelope(normalized: NormalizedError, requestId: string): ErrorEnvelope {
  const envelope: ErrorEnvelope = {
    statusCode: normalized.statusCode,
    code: normalized.code,
    message: normalized.message,
    retryable: normalized.retryable,
    retryAfterSeconds: normalized.retryAfterSeconds ?? null,
    requestId,
  };
  if (normalized.fields && Object.keys(normalized.fields).length > 0) {
    envelope.fields = normalized.fields;
  }
  if (normalized.details) envelope.details = normalized.details;
  if (normalized.gate !== undefined) envelope.gate = normalized.gate;
  if (normalized.missing !== undefined) envelope.missing = normalized.missing;
  if (normalized.band !== undefined) envelope.band = normalized.band;
  if (normalized.offeredMonthlyBase !== undefined) envelope.offeredMonthlyBase = normalized.offeredMonthlyBase;
  if (normalized.field !== undefined) envelope.field = normalized.field;
  if (normalized.counts !== undefined) envelope.counts = normalized.counts;
  return envelope;
}

function isSafePublicDetails(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.every((key) => key === 'currentApplication' || key === 'currentStage' || key === 'currentVersion')) {
    return true;
  }
  if (keys.length >= 1 && keys.every((key) => key === 'requiresConfirmation' || key === 'diff')) {
    const r = value as { requiresConfirmation?: unknown; diff?: unknown };
    if (r.requiresConfirmation !== true) return false;
    if (r.diff === undefined) return true;
    return isSafeCompensationDiff(r.diff);
  }
  // B2R-4: CANDIDATE_EXISTS names the existing person by id + code only (no contact details).
  if (keys.length === 2 && keys.includes('candidateId') && keys.includes('candidateCode')) {
    const r = value as { candidateId?: unknown; candidateCode?: unknown };
    return typeof r.candidateId === 'string' && /^[0-9a-f-]{36}$/i.test(r.candidateId) && typeof r.candidateCode === 'string' && r.candidateCode.length <= 60;
  }
  // Phase 2 R4/R5/R6/R7/R8/R9 safe public workflow context (no pay figures, no candidate PII)
  const phase2Keys = new Set([
    'missingScorecards',
    'missingRequirements',
    'blockingReasons',
    'currentLockVersion',
    'expectedVersion',
    'currentStatus',
    'currentStage',
    'affectedStageId',
    'activeApplicationCount',
    'invalidStages',
    'existingLogId',
    'applicationId',
    'applicationCode',
    'stage',
    'emailCandidateId',
    'phoneCandidateId',
  ]);
  if (keys.length >= 1 && keys.every((key) => phase2Keys.has(key))) {
    return isSafePhase2Details(value as Record<string, unknown>);
  }
  if (!keys.every((key) => key === 'targetStage' || key === 'requirements')) return false;
  const record = value as { targetStage?: unknown; requirements?: unknown };
  if (typeof record.targetStage !== 'string' || !Array.isArray(record.requirements)) return false;
  return record.requirements.every((requirement) => {
    if (typeof requirement !== 'object' || requirement === null || Array.isArray(requirement)) return false;
    const item = requirement as Record<string, unknown>;
    const allowedKeys = new Set([
      'id',
      'code',
      'label',
      'kind',
      'required',
      'complete',
      'blocking',
      'reason',
      'actionLabel',
      'actionTab',
    ]);
    if (!Object.keys(item).every((key) => allowedKeys.has(key))) return false;
    return typeof item.id === 'string' &&
      typeof item.code === 'string' &&
      typeof item.label === 'string' &&
      (item.kind === 'entry' || item.kind === 'exit') &&
      typeof item.required === 'boolean' &&
      typeof item.complete === 'boolean' &&
      typeof item.blocking === 'boolean' &&
      (item.reason === undefined || item.reason === null || typeof item.reason === 'string') &&
      (item.actionLabel === undefined || item.actionLabel === null || typeof item.actionLabel === 'string') &&
      (item.actionTab === undefined || item.actionTab === null || typeof item.actionTab === 'string');
  });
}

function isSafeCompensationLine(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const allowed = new Set(['id', 'type', 'name', 'amount', 'currency', 'frequency', 'isTaxable']);
  if (!Object.keys(item).every((k) => allowed.has(k))) return false;
  return (
    (item.id === undefined || (typeof item.id === 'string' && item.id.length <= 64)) &&
    typeof item.type === 'string' && item.type.length <= 32 &&
    typeof item.name === 'string' && item.name.length <= 160 && !containsUnsafeDiagnostic(item.name) &&
    typeof item.amount === 'number' && Number.isFinite(item.amount) &&
    typeof item.currency === 'string' && /^[A-Z]{3}$/.test(item.currency) &&
    typeof item.frequency === 'string' && item.frequency.length <= 20 &&
    (item.isTaxable === undefined || typeof item.isTaxable === 'boolean')
  );
}

function isSafeCompensationTotals(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const allowed = new Set(['monthlyRecurringTotal', 'annualRecurringTotal', 'oneTimeTotal', 'primaryCurrency']);
  if (!Object.keys(item).every((k) => allowed.has(k))) return false;
  return (
    typeof item.monthlyRecurringTotal === 'number' && Number.isFinite(item.monthlyRecurringTotal) &&
    typeof item.annualRecurringTotal === 'number' && Number.isFinite(item.annualRecurringTotal) &&
    typeof item.oneTimeTotal === 'number' && Number.isFinite(item.oneTimeTotal) &&
    (item.primaryCurrency === undefined || (typeof item.primaryCurrency === 'string' && /^[A-Z]{3}$/.test(item.primaryCurrency)))
  );
}

function isSafeCompensationDiff(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  const allowed = new Set(['hasPayChange', 'added', 'updated', 'removed', 'beforeSummary', 'afterSummary']);
  if (!Object.keys(d).every((k) => allowed.has(k))) return false;
  if (typeof d.hasPayChange !== 'boolean') return false;
  if (d.added !== undefined && (!Array.isArray(d.added) || d.added.length > 50 || !d.added.every(isSafeCompensationLine))) return false;
  if (d.removed !== undefined && (!Array.isArray(d.removed) || d.removed.length > 50 || !d.removed.every(isSafeCompensationLine))) return false;
  if (d.updated !== undefined) {
    if (!Array.isArray(d.updated) || d.updated.length > 50) return false;
    const validUpdated = d.updated.every((u) => {
      if (typeof u !== 'object' || u === null || Array.isArray(u)) return false;
      const entry = u as Record<string, unknown>;
      return Object.keys(entry).every((k) => k === 'before' || k === 'after' || k === 'amountDelta') &&
        isSafeCompensationLine(entry.before) &&
        isSafeCompensationLine(entry.after) &&
        (entry.amountDelta === undefined || (typeof entry.amountDelta === 'number' && Number.isFinite(entry.amountDelta)));
    });
    if (!validUpdated) return false;
  }
  if (d.beforeSummary !== undefined && !isSafeCompensationTotals(d.beforeSummary)) return false;
  if (d.afterSummary !== undefined && !isSafeCompensationTotals(d.afterSummary)) return false;
  return true;
}

function isSafeShortString(v: unknown, maxLen = 240): v is string {
  return typeof v === 'string' && v.length <= maxLen && !containsUnsafeDiagnostic(v);
}

function isSafePhase2Details(d: Record<string, unknown>): boolean {
  if (d.currentLockVersion !== undefined && !Number.isInteger(d.currentLockVersion)) return false;
  if (d.expectedVersion !== undefined && !Number.isInteger(d.expectedVersion)) return false;
  if (d.activeApplicationCount !== undefined && (!Number.isInteger(d.activeApplicationCount) || (d.activeApplicationCount as number) < 0)) return false;
  for (const k of ['currentStatus', 'currentStage', 'affectedStageId', 'existingLogId', 'applicationId', 'applicationCode', 'stage', 'emailCandidateId', 'phoneCandidateId']) {
    if (d[k] !== undefined && !isSafeShortString(d[k], 120)) return false;
  }
  if (d.blockingReasons !== undefined) {
    if (!Array.isArray(d.blockingReasons) || d.blockingReasons.length > 25 || !d.blockingReasons.every((r) => isSafeShortString(r, 240))) {
      return false;
    }
  }
  if (d.missingScorecards !== undefined) {
    if (!Array.isArray(d.missingScorecards) || d.missingScorecards.length > 50) return false;
    const valid = d.missingScorecards.every((item) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) return false;
      const r = item as Record<string, unknown>;
      const allowed = new Set(['interviewId', 'interviewTitle', 'roundName', 'scheduledEnd', 'interviewerId', 'interviewerName', 'scorecardRoute']);
      return Object.keys(r).every((k) => allowed.has(k)) &&
        isSafeShortString(r.interviewId, 64) &&
        isSafeShortString(r.interviewTitle, 160) &&
        isSafeShortString(r.roundName, 100) &&
        isSafeShortString(r.scheduledEnd, 64) &&
        isSafeShortString(r.interviewerId, 64) &&
        isSafeShortString(r.interviewerName, 160) &&
        isSafeShortString(r.scorecardRoute, 200);
    });
    if (!valid) return false;
  }
  if (d.missingRequirements !== undefined) {
    if (!Array.isArray(d.missingRequirements) || d.missingRequirements.length > 50) return false;
    const valid = d.missingRequirements.every((item) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) return false;
      const r = item as Record<string, unknown>;
      const allowed = new Set(['code', 'label', 'blockingReason', 'responsibleRole', 'resolutionAction']);
      if (!Object.keys(r).every((k) => allowed.has(k))) return false;
      if (!isSafeShortString(r.code, 80) || !isSafeShortString(r.label, 160)) return false;
      if (r.blockingReason !== undefined && r.blockingReason !== null && !isSafeShortString(r.blockingReason, 240)) return false;
      if (r.responsibleRole !== undefined && r.responsibleRole !== null && !isSafeShortString(r.responsibleRole, 80)) return false;
      if (r.resolutionAction !== undefined && r.resolutionAction !== null) {
        if (typeof r.resolutionAction !== 'object' || Array.isArray(r.resolutionAction)) return false;
        const ra = r.resolutionAction as Record<string, unknown>;
        if (!Object.keys(ra).every((k) => k === 'label' || k === 'drawer' || k === 'route')) return false;
        if (!isSafeShortString(ra.label, 120)) return false;
        if (ra.drawer !== undefined && ra.drawer !== null && !isSafeShortString(ra.drawer, 80)) return false;
        if (ra.route !== undefined && ra.route !== null && !isSafeShortString(ra.route, 200)) return false;
      }
      return true;
    });
    if (!valid) return false;
  }
  if (d.invalidStages !== undefined) {
    if (!Array.isArray(d.invalidStages) || d.invalidStages.length > 50) return false;
    const valid = d.invalidStages.every((item) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) return false;
      const r = item as Record<string, unknown>;
      const allowed = new Set(['stageId', 'name', 'reason']);
      return Object.keys(r).every((k) => allowed.has(k)) &&
        (r.stageId === undefined || isSafeShortString(r.stageId, 64)) &&
        isSafeShortString(r.name, 120) &&
        isSafeShortString(r.reason, 240);
    });
    if (!valid) return false;
  }
  return true;
}

/**
 * Safe human-readable reason for audit-log persistence. Never exposes Prisma
 * codes, SQL, or raw stack text to the audit record.
 */
export function auditReasonFrom(exception: unknown): string {
  const normalized = normalizeError(exception);
  if (normalized.code === 'INTERNAL_ERROR') return FAIL_SAFE_AUDIT_REASON;
  return normalized.message;
}
