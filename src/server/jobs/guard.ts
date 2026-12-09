import 'server-only';
import { eq } from 'drizzle-orm';
import { NonRetriableError, RetryAfterError } from 'inngest';
import { isParseReason, type ParseReason, type ParseStatus } from '@/domain/flight';
import { db } from '@/server/db/client';
import { users } from '@/server/db/schema';
import { BudgetExceededError, MessageError, ScanAbortError, TransientError } from '@/server/errors';
import * as progress from './progress';
import type { MessageOutcome } from './scan/ports';

/**
 * `runGuarded(run, fn)`, used inside every `step.run` (T3). Maps the `src/server/errors.ts`
 * classes to Inngest semantics:
 * - `ScanAbortError`: `progress.abort(scanRunId, code)` first (a DB write survives serialization),
 *   then `NonRetriableError`.
 * - `TransientError` with `retryAfterMs`: `RetryAfterError`; without: rethrown (normal backoff).
 * - `BudgetExceededError`: never retried (`NonRetriableError`); message steps handle it earlier.
 * - FK violation (23503) while the user is being deleted (or is gone): `ScanAbortError('user_deleting')`
 *   (T17, D26).
 * - Anything else: rethrown, Inngest retries with exponential backoff.
 */
export interface GuardedRun {
  scanRunId: string;
  userId: string;
}

export async function runGuarded<T>(run: GuardedRun, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw await toInngestError(run, err);
  }
}

export async function toInngestError(run: GuardedRun, err: unknown): Promise<unknown> {
  const fatal = err instanceof ScanAbortError ? err : await userDeletingAbort(run, err);
  if (fatal) {
    await progress.abort(run.scanRunId, fatal.code, fatal.message);
    return new NonRetriableError(fatal.message, { cause: fatal });
  }
  if (err instanceof TransientError) {
    return err.retryAfterMs !== undefined
      ? new RetryAfterError(err.message, err.retryAfterMs, { cause: err })
      : err;
  }
  if (err instanceof BudgetExceededError) {
    return new NonRetriableError(err.message, { cause: err });
  }
  return err;
}

function pgCode(err: unknown): string | undefined {
  let e: unknown = err;
  for (let depth = 0; e && typeof e === 'object' && depth < 5; depth += 1) {
    if ('code' in e && typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
    e = 'cause' in e ? e.cause : undefined;
  }
  return undefined;
}

async function userDeletingAbort(run: GuardedRun, err: unknown): Promise<ScanAbortError | null> {
  if (pgCode(err) !== '23503') return null;
  const [user] = await db
    .select({ deletionRequestedAt: users.deletionRequestedAt })
    .from(users)
    .where(eq(users.id, run.userId))
    .limit(1);
  if (user && user.deletionRequestedAt === null) return null;
  return new ScanAbortError('user_deleting', 'user row missing or deletion requested');
}

/** What one `msg-<id>` step returns: an outcome, or `aborted` when the scan already stopped. */
export type MessageStepResult = { kind: 'outcome'; outcome: MessageOutcome } | { kind: 'aborted' };

const FALLBACK_REASON: Partial<Record<ParseStatus, ParseReason>> = {
  failed_fetch: 'fetch_failed',
  failed_llm: 'llm_provider_error',
};

/**
 * Body of one message step: skips work once the scan is aborted (so in-flight batches stop
 * within one message), records `MessageError` on the message (step succeeds, not retried),
 * turns an escaped `BudgetExceededError` into a `skipped_budget` outcome, and guards the rest.
 */
export async function runMessageGuarded(
  run: GuardedRun,
  sourceMessageId: string,
  fn: () => Promise<MessageOutcome>,
): Promise<MessageStepResult> {
  if (await progress.isAborted(run.scanRunId)) return { kind: 'aborted' };
  return runGuarded(run, async () => {
    try {
      return { kind: 'outcome', outcome: await fn() };
    } catch (err) {
      if (err instanceof MessageError) {
        const reason = isParseReason(err.reason)
          ? err.reason
          : (FALLBACK_REASON[err.parseStatus] ?? null);
        await progress.markMessage(sourceMessageId, run.userId, err.parseStatus, reason);
        return {
          kind: 'outcome',
          outcome: { parseStatus: err.parseStatus, ...(reason ? { parseReason: reason } : {}) },
        };
      }
      if (err instanceof BudgetExceededError) {
        await progress.markMessage(
          sourceMessageId,
          run.userId,
          'skipped_budget',
          'budget_exhausted',
        );
        return {
          kind: 'outcome',
          outcome: { parseStatus: 'skipped_budget', parseReason: 'budget_exhausted' },
        };
      }
      throw err;
    }
  });
}

/**
 * After a message step exhausted its retries: `failed_llm` when the last error came from the LLM
 * layer (T6 codes start with `llm_`), else `failed_fetch` (T5/T7 Gmail and token errors).
 */
export function classifyExhausted(err: unknown): { status: ParseStatus; reason: ParseReason } {
  const text: string[] = [];
  let e: unknown = err;
  for (let depth = 0; e !== undefined && e !== null && depth < 5; depth += 1) {
    if (typeof e === 'string') {
      text.push(e);
      break;
    }
    if (typeof e !== 'object') break;
    const o = e as { name?: unknown; message?: unknown; cause?: unknown };
    if (typeof o.name === 'string') text.push(o.name);
    if (typeof o.message === 'string') text.push(o.message);
    e = o.cause;
  }
  return /llm/i.test(text.join(' '))
    ? { status: 'failed_llm', reason: 'llm_provider_error' }
    : { status: 'failed_fetch', reason: 'fetch_failed' };
}
