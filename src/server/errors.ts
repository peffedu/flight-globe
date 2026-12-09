import 'server-only';
import type { ParseStatus } from '@/domain/flight';

/**
 * The only error vocabulary in the app (D16, T3). T5, T6, T7, T8 and T16 throw these classes;
 * `scan_runs.error_code` only ever holds a `SCAN_ERROR_CODES` value. Inside Inngest steps
 * `runGuarded` (src/server/jobs/guard.ts) maps them to Inngest's retry semantics; route handlers
 * map them to HTTP with `errorResponse` (src/server/jobs/http.ts).
 *
 * Messages never contain email content, tokens or API keys: they end up in logs, Inngest run
 * history and `scan_runs.error_message`.
 */

/** Codes that stop a scan immediately (never retried). */
export const FATAL_CODES = [
  'google_reauth_required',
  'google_scope_missing',
  'source_disconnected',
  'llm_key_missing',
  'llm_key_invalid',
  'llm_quota_exhausted',
  'llm_model_unpriced',
  'user_deleting',
] as const;
/** Every value `scan_runs.error_code` may hold (D12). */
export const SCAN_ERROR_CODES = [...FATAL_CODES, 'batch_failures', 'stale', 'internal'] as const;

export type FatalCode = (typeof FATAL_CODES)[number];
export type ScanErrorCode = (typeof SCAN_ERROR_CODES)[number];

export function isFatalCode(value: unknown): value is FatalCode {
  return typeof value === 'string' && (FATAL_CODES as readonly string[]).includes(value);
}

export function isScanErrorCode(value: unknown): value is ScanErrorCode {
  return typeof value === 'string' && (SCAN_ERROR_CODES as readonly string[]).includes(value);
}

/**
 * Fatal for the whole scan: Google `invalid_grant` (revoked or 7-day testing expiry), missing
 * scope, LLM 401, billing/quota, unpriced model, user deletion in progress.
 */
export class ScanAbortError extends Error {
  override name = 'ScanAbortError';
  constructor(
    readonly code: FatalCode,
    msg?: string,
  ) {
    super(`[${code}] ${msg ?? ''}`.trim());
  }
}

/** D17, A14: thrown by T6 when a model has no price, so no call runs without a budget guard. */
export class UnknownModelPrice extends ScanAbortError {
  override name = 'UnknownModelPrice';
  constructor(readonly model: string) {
    super('llm_model_unpriced', model);
  }
}

/** Retry later (LLM 429, Gmail `rateLimitExceeded`, token endpoint 5xx). */
export class TransientError extends Error {
  override name = 'TransientError';
  constructor(
    msg: string,
    readonly retryAfterMs?: number,
  ) {
    super(msg);
  }
}

/** A per-message failure: recorded on the message with `parseStatus`/`reason`; the step succeeds. */
export class MessageError extends Error {
  override name = 'MessageError';
  constructor(
    readonly parseStatus: ParseStatus,
    readonly reason: string,
  ) {
    super(reason);
  }
}

/** A2: thrown by T16 `withBudget` when a reservation would exceed `budget_micros`. Never retried. */
export class BudgetExceededError extends Error {
  override name = 'BudgetExceededError';
  constructor(
    readonly scanRunId: string,
    readonly spentMicros: number,
    readonly budgetMicros: number,
  ) {
    super('budget_exceeded');
  }
}

// ---- HTTP-facing errors (scan API, server action) ------------------------------------------

/** HTTP 409: the user already has an active scan (including `paused_budget`). */
export class ScanConflictError extends Error {
  override name = 'ScanConflictError';
  constructor(readonly activeScanRunId: string) {
    super('scan_active');
  }
}

/** HTTP 422: a scan cannot start (no LLM key, Gmail not ready, account being deleted). */
export class ScanPreconditionError extends Error {
  override name = 'ScanPreconditionError';
  constructor(readonly code: FatalCode) {
    super(code);
  }
}

/** HTTP 404: no scan with that id for this user (other users' scans also 404). */
export class ScanNotFoundError extends Error {
  override name = 'ScanNotFoundError';
  constructor() {
    super('scan_not_found');
  }
}

/** HTTP 409: the scan is not in a state that allows the operation (e.g. resume a non-paused scan). */
export class ScanStateError extends Error {
  override name = 'ScanStateError';
  constructor(readonly code: 'scan_not_paused') {
    super(code);
  }
}

/** HTTP 401: thrown by T5 `requireUser()` in route handlers and actions when there is no session. */
export class UnauthenticatedError extends Error {
  override name = 'UnauthenticatedError';
  constructor() {
    super('unauthenticated');
  }
}
