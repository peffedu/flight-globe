import 'server-only';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, withTx } from '@/server/db/client';
import { llmCredentials, scanRuns, users } from '@/server/db/schema';
import { ACTIVE_SCAN_STATUSES, type ScanTrigger } from '@/server/db/enums';
import {
  ScanAbortError,
  ScanConflictError,
  ScanNotFoundError,
  ScanPreconditionError,
  ScanStateError,
} from '@/server/errors';
import { assertGmailReadyForScan } from '@/server/gmail-auth/status';
import { inngest } from './client';
import { scanConfig } from './config';
import {
  scanCancelRequested,
  scanFinished,
  scanFinishedEventId,
  scanRequested,
  scanResumeRequested,
  ScanWindowSchema,
  type ScanFinishedPayload,
  type ScanWindow,
} from './events';
import * as progress from './progress';
import { ensureFakeEmailSource } from './scan/fakes';
import { defaultScanWindow } from './window';

/**
 * Start / resume / stop / cancel (T3, D21). Route handlers and the `startScanAction` server action
 * call these after `requireUser()`; every lookup is scoped to the caller's `userId`, so other
 * users' scans behave as missing (404).
 */
export interface StartScanOptions {
  window?: ScanWindow;
  force?: boolean;
  trigger?: ScanTrigger;
  now?: Date;
}

const isUuid = (v: string) => z.uuid().safeParse(v).success;

function pgCode(err: unknown): string | undefined {
  let e: unknown = err;
  for (let depth = 0; e && typeof e === 'object' && depth < 5; depth += 1) {
    if ('code' in e && typeof e.code === 'string') return e.code;
    e = 'cause' in e ? e.cause : undefined;
  }
  return undefined;
}

async function findOwnRun(userId: string, scanRunId: string) {
  if (!isUuid(scanRunId)) return null;
  const [row] = await db
    .select()
    .from(scanRuns)
    .where(and(eq(scanRuns.id, scanRunId), eq(scanRuns.userId, userId)))
    .limit(1);
  return row ?? null;
}

async function activeRunId(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: scanRuns.id })
    .from(scanRuns)
    .where(and(eq(scanRuns.userId, userId), inArray(scanRuns.status, [...ACTIVE_SCAN_STATUSES])))
    .limit(1);
  return row?.id ?? null;
}

/** Best effort: the DB transition already happened; a lost `scan.finished` only affects T16 metrics. */
async function emitFinished(payload: ScanFinishedPayload, resumeSeq: number): Promise<void> {
  try {
    await inngest.send(
      scanFinished.create(payload, {
        id: scanFinishedEventId(payload.scanRunId, payload.status, resumeSeq),
      }),
    );
  } catch (err) {
    console.warn(`[scans] scan.finished not sent for ${payload.scanRunId}:`, String(err));
  }
}

/**
 * Pre-checks, in order: account not being deleted (`user_deleting`), an LLM credential
 * (`llm_key_missing`, or `llm_key_invalid` when every key is invalid), Gmail ready (T5; with
 * `SCAN_FAKE_DEPS=1` a synthetic source instead). Then housekeeping (24h paused auto-stop, stale
 * guard), the `scan_runs` insert (the partial unique index turns a second active scan into
 * `ScanConflictError` -> 409), and `scan.requested` with event id `<scanRunId>-0`.
 */
export async function startScan(
  userId: string,
  opts: StartScanOptions = {},
): Promise<{ scanRunId: string }> {
  const now = opts.now ?? new Date();
  const cfg = scanConfig();

  const [user] = await db
    .select({ deletionRequestedAt: users.deletionRequestedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user || user.deletionRequestedAt !== null) throw new ScanPreconditionError('user_deleting');

  const creds = await db
    .select({ status: llmCredentials.status })
    .from(llmCredentials)
    .where(eq(llmCredentials.userId, userId));
  if (creds.length === 0) throw new ScanPreconditionError('llm_key_missing');
  if (!creds.some((c) => c.status === 'active')) throw new ScanPreconditionError('llm_key_invalid');

  let emailSourceId: string;
  try {
    ({ emailSourceId } = cfg.fakeDeps
      ? await ensureFakeEmailSource(userId)
      : await assertGmailReadyForScan(userId));
  } catch (err) {
    if (err instanceof ScanAbortError) throw new ScanPreconditionError(err.code);
    throw err;
  }

  await stopExpiredPausedScans(now, userId);
  await progress.freeStaleRuns(userId, now);

  const window = ScanWindowSchema.parse(opts.window ?? defaultScanWindow(now, cfg.lookbackMonths));
  const force = opts.force ?? false;
  const trigger = opts.trigger ?? ((await hasPriorScan(userId)) ? 'manual' : 'initial');
  const scanRunId = randomUUID();
  try {
    await db.insert(scanRuns).values({
      id: scanRunId,
      userId,
      emailSourceId,
      trigger,
      windowAfter: new Date(window.after),
      windowBefore: new Date(window.before),
      force,
      budgetMicros: cfg.budgetMicros,
    });
  } catch (err) {
    if (pgCode(err) === '23505') {
      const active = await activeRunId(userId);
      if (active) throw new ScanConflictError(active);
    }
    throw err;
  }

  try {
    await inngest.send(
      scanRequested.create(
        { scanRunId, userId, emailSourceId, window, force, resumeSeq: 0 },
        { id: `${scanRunId}-0` },
      ),
    );
  } catch (err) {
    await progress.finalizeFailed(scanRunId, err); // free the slot; the user can retry
    throw err;
  }
  return { scanRunId };
}

async function hasPriorScan(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: scanRuns.id })
    .from(scanRuns)
    .where(eq(scanRuns.userId, userId))
    .limit(1);
  return row !== undefined;
}

/**
 * A2: called by T16's extend-budget `{action:'continue'}` after it raised `budget_micros` and reset
 * `skipped_budget` -> `pending`. Requires `paused_budget`; sets `extracting`, `resume_seq += 1`, and
 * sends `scan.resume_requested` (event id `<scanRunId>-<resumeSeq>`).
 */
export async function resumeScan(userId: string, scanRunId: string): Promise<void> {
  if (!isUuid(scanRunId)) throw new ScanNotFoundError();
  const row = await withTx(async (tx) => {
    const [current] = await tx
      .select()
      .from(scanRuns)
      .where(and(eq(scanRuns.id, scanRunId), eq(scanRuns.userId, userId)))
      .for('update');
    if (!current) throw new ScanNotFoundError();
    if (current.status !== 'paused_budget') throw new ScanStateError('scan_not_paused');
    const [updated] = await tx
      .update(scanRuns)
      .set({ status: 'extracting', resumeSeq: current.resumeSeq + 1, heartbeatAt: sql`now()` })
      .where(eq(scanRuns.id, scanRunId))
      .returning();
    return updated!;
  });
  try {
    await inngest.send(
      scanResumeRequested.create(
        { scanRunId, userId, resumeSeq: row.resumeSeq },
        { id: `${scanRunId}-${row.resumeSeq}` },
      ),
    );
  } catch (err) {
    await db
      .update(scanRuns)
      .set({ status: 'paused_budget' })
      .where(
        and(
          eq(scanRuns.id, scanRunId),
          eq(scanRuns.status, 'extracting'),
          eq(scanRuns.resumeSeq, row.resumeSeq),
        ),
      );
    throw err;
  }
}

/**
 * T16 extend-budget `{action:'stop'}` ("Stop here") and the 24h auto-stop: `paused_budget` ->
 * `partial` with `finished_at`; emits `scan.finished`. Results were reconciled at pause.
 */
export async function stopPausedScan(userId: string, scanRunId: string): Promise<void> {
  const own = await findOwnRun(userId, scanRunId);
  if (!own) throw new ScanNotFoundError();
  const row = await progress.stopPaused(scanRunId);
  if (!row) throw new ScanStateError('scan_not_paused');
  await emitFinished({ scanRunId, userId, status: 'partial' }, row.resumeSeq);
}

/** Auto-stop budget pauses older than 24h (daily cron; on demand in `startScan` for one user). */
export async function stopExpiredPausedScans(now: Date, userId?: string): Promise<string[]> {
  const stopped: string[] = [];
  for (const run of await progress.expiredPausedRuns(now, userId)) {
    try {
      await stopPausedScan(run.userId, run.id);
      stopped.push(run.id);
    } catch (err) {
      if (!(err instanceof ScanStateError)) throw err; // raced with continue/stop/cancel
    }
  }
  return stopped;
}

/**
 * Cancel. Terminal: no-op. `paused_budget` / not-yet-started `queued`: `cancelled` directly (no run
 * to stop). Otherwise sets `cancel_requested_at` and sends `scan.cancel_requested`; in-flight steps
 * finish, no new steps start, and `onScanCancelled` sets `cancelled`. Reconcile does not run.
 */
export async function cancelScan(userId: string, scanRunId: string): Promise<void> {
  const row = await findOwnRun(userId, scanRunId);
  if (!row) throw new ScanNotFoundError();
  if (!(ACTIVE_SCAN_STATUSES as readonly string[]).includes(row.status)) return;

  if (row.status === 'paused_budget' || row.status === 'queued') {
    const cancelled = await progress.markCancelled(scanRunId, { onlyFrom: [row.status] });
    if (cancelled) {
      if (row.status === 'queued') await sendCancel(userId, scanRunId); // stop a pending run too
      await emitFinished({ scanRunId, userId, status: 'cancelled' }, cancelled.resumeSeq);
      return;
    }
  }

  await db
    .update(scanRuns)
    .set({ cancelRequestedAt: sql`coalesce(${scanRuns.cancelRequestedAt}, now())` })
    .where(and(eq(scanRuns.id, scanRunId), inArray(scanRuns.status, [...ACTIVE_SCAN_STATUSES])));
  await sendCancel(userId, scanRunId);
}

async function sendCancel(userId: string, scanRunId: string): Promise<void> {
  await inngest.send(
    scanCancelRequested.create({ scanRunId, userId }, { id: `${scanRunId}-cancel` }),
  );
}

/** T17 (D26): cancel every active scan of a user before deleting the account. */
export async function cancelUserScans(userId: string): Promise<void> {
  const rows = await db
    .select({ id: scanRuns.id })
    .from(scanRuns)
    .where(and(eq(scanRuns.userId, userId), inArray(scanRuns.status, [...ACTIVE_SCAN_STATUSES])));
  for (const { id } of rows) await cancelScan(userId, id);
}

/** `GET /api/scans/:id`: the owner's `ScanProgressDTO`, or null (404). */
export async function getScanStatus(
  userId: string,
  scanRunId: string,
): Promise<progress.ScanProgressDTO | null> {
  const row = await findOwnRun(userId, scanRunId);
  if (!row) return null;
  const counts = await progress.messageCounts(scanRunId);
  return progress.toProgressDTO(row, counts.skippedBudget);
}
