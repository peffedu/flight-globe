import 'server-only';
import { and, eq, inArray, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { ParseReason, ParseStatus } from '@/domain/flight';
import { db } from '@/server/db/client';
import { emailSources, scanRuns, sourceMessages, type ScanRunRow } from '@/server/db/schema';
import { ACTIVE_SCAN_STATUSES, type ScanStatus } from '@/server/db/enums';
import { isFatalCode, isScanErrorCode, type FatalCode, type ScanErrorCode } from '@/server/errors';
import { CURRENT_EXTRACTOR_VERSION } from '@/server/extraction/version';
import { scanConfig } from './config';
import type { ReconcileResult, ScanContext } from './scan/ports';

/**
 * `scan_runs` state transitions and progress (T3). Counters are **recomputed** from
 * `source_messages` (`GROUP BY parse_status WHERE last_seen_scan_run_id = $run`), never
 * incremented, so retries and parallel batches cannot drift them. Every transition is a
 * conditional UPDATE, so racing writers (cancel vs. start, two retries) cannot regress a status.
 *
 * Counter definitions (all over the run's candidates, `last_seen_scan_run_id = run`):
 * - `candidates_total` / `messages_total`: every candidate message.
 * - `messages_done`: terminal outcomes (`DONE_STATUSES`), including ones processed by an earlier
 *   scan, so a rerun shows 45/45 at once.
 * - `messages_failed`: `failed_fetch` / `failed_llm` (retried by the next scan).
 * - `messages_skipped`: candidates `select-work` did not pick (already processed, or
 *   `user_irrelevant`). Set by `selectWork`.
 * - `messagesSkippedBudget` (DTO only): `skipped_budget` rows, computed live.
 */
export type { ScanStatus };

export const TERMINAL_SCAN_STATUSES = ['succeeded', 'partial', 'failed', 'cancelled'] as const;
const RUNNING_STATUSES = ['listing', 'extracting', 'reconciling'] as const;

/** Terminal message outcomes counted as "done". `failed_validation` keeps partial evidence (T8). */
export const DONE_STATUSES = [
  'extracted',
  'not_flight',
  'needs_review',
  'failed_validation',
  'skipped_duplicate',
  'user_irrelevant',
] as const satisfies readonly ParseStatus[];
export const FAILED_STATUSES = [
  'failed_fetch',
  'failed_llm',
] as const satisfies readonly ParseStatus[];
/** Statuses `select-work` reprocesses without `force` (plus any stale `extractor_version`). */
export const REPROCESS_STATUSES = [
  'pending',
  'failed_fetch',
  'failed_llm',
  'skipped_budget',
] as const satisfies readonly ParseStatus[];

/** A listing/extracting/reconciling run without a heartbeat for this long is freed. */
export const STALE_AFTER_MS = 30 * 60_000;
/** A budget-paused run is auto-stopped (-> `partial`) after this long. */
export const PAUSE_AUTO_STOP_MS = 24 * 60 * 60_000;

export interface ScanProgressDTO {
  id: string;
  status: ScanStatus;
  candidatesTotal: number;
  messagesTotal: number;
  messagesDone: number;
  messagesFailed: number;
  messagesSkipped: number;
  messagesSkippedBudget: number;
  legsCreated: number;
  legsUpdated: number;
  truncated: boolean;
  errorCode: ScanErrorCode | null;
  startedAt: string | null;
  finishedAt: string | null;
  budgetMicros: number;
  costSpentMicros: number;
  canExtend: boolean; // T16 hard-cap check (A2)
}

const runById = (scanRunId: string) => eq(scanRuns.id, scanRunId);
const inRun = (scanRunId: string) => eq(sourceMessages.lastSeenScanRunId, scanRunId);
const notTerminal = () => inArray(scanRuns.status, [...ACTIVE_SCAN_STATUSES]);

/** Short, content-free message for `scan_runs.error_message`. */
export function sanitizeErrorMessage(message: unknown): string | null {
  if (typeof message !== 'string' || message.trim() === '') return null;
  return message.replace(/\s+/g, ' ').trim().slice(0, 200);
}

export function toScanContext(row: ScanRunRow): ScanContext {
  return {
    scanRunId: row.id,
    userId: row.userId,
    emailSourceId: row.emailSourceId,
    window: { after: row.windowAfter.toISOString(), before: row.windowBefore.toISOString() },
    force: row.force,
  };
}

export async function loadRun(scanRunId: string): Promise<ScanRunRow | null> {
  const [row] = await db.select().from(scanRuns).where(runById(scanRunId)).limit(1);
  return row ?? null;
}

export type MarkRunningResult =
  { ok: true; ctx: ScanContext } | { ok: false; status: ScanStatus | 'missing' };

/**
 * Step `start`. `start`: `queued|listing` -> `listing`, sets `started_at` (first run only),
 * `inngest_run_id`, `heartbeat_at`. `resume`: the row must already be `extracting` with this
 * `resume_seq` (set by `resumeScan`). Anything else (a terminal run rerun from the dashboard, a
 * cancelled queued run) is refused.
 */
export async function markRunning(
  scanRunId: string,
  inngestRunId: string,
  mode: { resumeSeq: number },
): Promise<MarkRunningResult> {
  const where =
    mode.resumeSeq === 0
      ? and(runById(scanRunId), inArray(scanRuns.status, ['queued', 'listing']))
      : and(
          runById(scanRunId),
          eq(scanRuns.status, 'extracting'),
          eq(scanRuns.resumeSeq, mode.resumeSeq),
        );
  const [row] = await db
    .update(scanRuns)
    .set({
      ...(mode.resumeSeq === 0 ? { status: 'listing' as const } : {}),
      startedAt: sql`coalesce(${scanRuns.startedAt}, now())`,
      inngestRunId,
      heartbeatAt: sql`now()`,
    })
    .where(where)
    .returning();
  if (row) return { ok: true, ctx: toScanContext(row) };
  const current = await loadRun(scanRunId);
  return { ok: false, status: current?.status ?? 'missing' };
}

async function countCandidates(scanRunId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(sourceMessages)
    .where(inRun(scanRunId));
  return r?.n ?? 0;
}

/**
 * After one `listPage`: recompute `candidates_total`; stop (and set `truncated`) once it reaches
 * `SCAN_MAX_MESSAGES` while more pages remain.
 */
export async function afterListPage(
  scanRunId: string,
  nextCursor: string | null,
): Promise<{ candidatesTotal: number; nextCursor: string | null; truncated: boolean }> {
  const candidatesTotal = await countCandidates(scanRunId);
  const truncated = nextCursor !== null && candidatesTotal >= scanConfig().maxMessages;
  await db
    .update(scanRuns)
    .set({ candidatesTotal, heartbeatAt: sql`now()`, ...(truncated ? { truncated: true } : {}) })
    .where(runById(scanRunId));
  return { candidatesTotal, nextCursor: truncated ? null : nextCursor, truncated };
}

/**
 * Step `select-work`: the run's candidates that need processing, ordered by received date. Ids
 * only (3000 uuids < 150 KB). Sets status `extracting`, `messages_total`, `messages_skipped`.
 */
export async function selectWork(scanRunId: string, force: boolean): Promise<string[]> {
  const needsWork: SQL | undefined = force
    ? undefined
    : or(
        inArray(sourceMessages.parseStatus, [...REPROCESS_STATUSES]),
        sql`${sourceMessages.extractorVersion} is distinct from ${CURRENT_EXTRACTOR_VERSION}`,
      );
  const rows = await db
    .select({ id: sourceMessages.id })
    .from(sourceMessages)
    .where(and(inRun(scanRunId), ne(sourceMessages.parseStatus, 'user_irrelevant'), needsWork))
    .orderBy(sql`${sourceMessages.internalDate} asc nulls last`, sourceMessages.id);
  const ids = rows.map((r) => r.id);
  const total = await countCandidates(scanRunId);
  await db
    .update(scanRuns)
    .set({
      status: 'extracting',
      candidatesTotal: total,
      messagesTotal: total,
      messagesSkipped: total - ids.length,
      heartbeatAt: sql`now()`,
    })
    .where(and(runById(scanRunId), notTerminal()));
  await refresh(scanRunId);
  return ids;
}

export interface MessageCounts {
  total: number;
  done: number;
  failed: number;
  skippedBudget: number;
  pending: number;
}

export async function messageCounts(scanRunId: string): Promise<MessageCounts> {
  const rows = await db
    .select({ status: sourceMessages.parseStatus, n: sql<number>`count(*)::int` })
    .from(sourceMessages)
    .where(inRun(scanRunId))
    .groupBy(sourceMessages.parseStatus);
  const counts: MessageCounts = { total: 0, done: 0, failed: 0, skippedBudget: 0, pending: 0 };
  for (const { status, n } of rows) {
    counts.total += n;
    if ((DONE_STATUSES as readonly string[]).includes(status)) counts.done += n;
    else if ((FAILED_STATUSES as readonly string[]).includes(status)) counts.failed += n;
    else if (status === 'skipped_budget') counts.skippedBudget += n;
    else if (status === 'pending') counts.pending += n;
  }
  return counts;
}

/** Recompute counters from `source_messages` and bump `heartbeat_at`. Idempotent. */
export async function refresh(scanRunId: string): Promise<MessageCounts> {
  const counts = await messageCounts(scanRunId);
  await db
    .update(scanRuns)
    .set({
      messagesTotal: counts.total,
      messagesDone: counts.done,
      messagesFailed: counts.failed,
      heartbeatAt: sql`now()`,
    })
    .where(runById(scanRunId));
  return counts;
}

/**
 * Record a fatal error. First code wins; status is left to the finalizer (`check-abort` or the
 * pipeline's `onFailure`), so in-flight batches can still observe `isAborted`.
 */
export async function abort(scanRunId: string, code: FatalCode, message?: string): Promise<void> {
  await db
    .update(scanRuns)
    .set({ errorCode: code, errorMessage: sanitizeErrorMessage(message) })
    .where(and(runById(scanRunId), isNull(scanRuns.errorCode)));
}

/** True after a fatal error, or once the run is failed/cancelled (or cancel was requested). */
export async function isAborted(scanRunId: string): Promise<boolean> {
  const row = await loadRun(scanRunId);
  if (!row) return true; // deleted (T17): nothing left to write to
  return (
    isFatalCode(row.errorCode) ||
    row.status === 'failed' ||
    row.status === 'cancelled' ||
    row.cancelRequestedAt !== null
  );
}

export type AbortCheck =
  | { status: 'failed'; errorCode: ScanErrorCode; changed: boolean }
  | { status: 'cancelled'; changed: boolean }
  | null;

/**
 * Step `check-abort`. Cancel requested (or already cancelled) -> `cancelled`; a stored fatal code
 * or an already-failed run -> `failed`; `allBatchesFailed` -> `failed('batch_failures')`; else
 * null (continue). `changed` is false when another writer already finalized the run.
 */
export async function checkAbort(
  scanRunId: string,
  allBatchesFailed: boolean,
): Promise<AbortCheck> {
  const row = await loadRun(scanRunId);
  if (!row) return { status: 'cancelled', changed: false };
  if (row.status === 'cancelled' || row.cancelRequestedAt !== null) {
    return { status: 'cancelled', changed: (await markCancelled(scanRunId)) !== null };
  }
  if (isFatalCode(row.errorCode) || row.status === 'failed' || allBatchesFailed) {
    const code = await finalizeFailed(scanRunId, undefined, 'batch_failures');
    const final = code ?? (await loadRun(scanRunId))?.errorCode;
    return {
      status: 'failed',
      errorCode: isScanErrorCode(final) ? final : 'internal',
      changed: code !== null,
    };
  }
  return null;
}

/** Write a per-message outcome (MessageError, budget denial, exhausted retries). */
export async function markMessage(
  sourceMessageId: string,
  userId: string,
  parseStatus: ParseStatus,
  parseReason: ParseReason | null,
): Promise<void> {
  await db
    .update(sourceMessages)
    .set({ parseStatus, parseReason })
    .where(and(eq(sourceMessages.id, sourceMessageId), eq(sourceMessages.userId, userId)));
}

export async function setStatus(scanRunId: string, status: 'reconciling'): Promise<void> {
  await db
    .update(scanRuns)
    .set({ status, heartbeatAt: sql`now()` })
    .where(and(runById(scanRunId), notTerminal()));
}

/** Persist leg counters. Accumulates across a budget pause and its resume. */
export async function recordReconcile(scanRunId: string, r: ReconcileResult): Promise<void> {
  await db
    .update(scanRuns)
    .set({
      legsCreated: sql`${scanRuns.legsCreated} + ${r.legsCreated}`,
      legsUpdated: sql`${scanRuns.legsUpdated} + ${r.legsUpdated}`,
      heartbeatAt: sql`now()`,
    })
    .where(runById(scanRunId));
}

/** True when any message of the run was denied budget (T16 pause contract). */
export async function hasSkippedBudget(scanRunId: string): Promise<boolean> {
  const [r] = await db
    .select({ id: sourceMessages.id })
    .from(sourceMessages)
    .where(and(inRun(scanRunId), eq(sourceMessages.parseStatus, 'skipped_budget')))
    .limit(1);
  return r !== undefined;
}

/**
 * Budget pause (A2): the run's remaining `pending` messages become `skipped_budget`
 * (`budget_exhausted`); status `paused_budget`; `error_code` stays null; the row keeps the user's
 * active slot. `heartbeat_at` marks the pause time for the 24h auto-stop.
 */
export async function pause(scanRunId: string): Promise<void> {
  await db
    .update(sourceMessages)
    .set({ parseStatus: 'skipped_budget', parseReason: 'budget_exhausted' })
    .where(and(inRun(scanRunId), eq(sourceMessages.parseStatus, 'pending')));
  await refresh(scanRunId);
  await db
    .update(scanRuns)
    .set({ status: 'paused_budget', heartbeatAt: sql`now()` })
    .where(and(runById(scanRunId), notTerminal()));
}

async function touchSourceLastScan(row: Pick<ScanRunRow, 'emailSourceId' | 'userId'>) {
  await db
    .update(emailSources)
    .set({ lastScanAt: sql`now()` })
    .where(and(eq(emailSources.id, row.emailSourceId), eq(emailSources.userId, row.userId)));
}

/**
 * Step `finalize`: `succeeded`, or `partial` when any message failed, any batch errored or the
 * candidate list was truncated. Updates `email_sources.last_scan_at`.
 */
export async function finalize(
  scanRunId: string,
  opts: { batchErrored: boolean },
): Promise<'succeeded' | 'partial' | null> {
  const counts = await refresh(scanRunId);
  const row = await loadRun(scanRunId);
  if (!row) return null;
  const status = counts.failed > 0 || opts.batchErrored || row.truncated ? 'partial' : 'succeeded';
  const [updated] = await db
    .update(scanRuns)
    .set({ status, finishedAt: sql`now()`, heartbeatAt: sql`now()` })
    .where(and(runById(scanRunId), notTerminal()))
    .returning({ id: scanRuns.id });
  if (!updated) return null;
  await touchSourceLastScan(row);
  return status;
}

function errorCodeOf(error: unknown): ScanErrorCode | null {
  let e: unknown = error;
  for (let depth = 0; e && typeof e === 'object' && depth < 5; depth += 1) {
    if ('code' in e && isScanErrorCode(e.code)) return e.code;
    e = 'cause' in e ? e.cause : undefined;
  }
  return null;
}

/**
 * `failed` with the stored `error_code` (a fatal recorded by `abort`), else the code carried by
 * `error`, else `internal`. No-op on terminal runs. Returns the final code, or null if unchanged.
 */
export async function finalizeFailed(
  scanRunId: string,
  error?: unknown,
  fallback: ScanErrorCode = 'internal',
): Promise<ScanErrorCode | null> {
  const row = await loadRun(scanRunId);
  if (!row || !(ACTIVE_SCAN_STATUSES as readonly string[]).includes(row.status)) return null;
  const code: ScanErrorCode = isScanErrorCode(row.errorCode)
    ? row.errorCode
    : (errorCodeOf(error) ?? fallback);
  const message =
    row.errorMessage ?? sanitizeErrorMessage(error instanceof Error ? error.message : error);
  const [updated] = await db
    .update(scanRuns)
    .set({ status: 'failed', errorCode: code, errorMessage: message, finishedAt: sql`now()` })
    .where(and(runById(scanRunId), notTerminal()))
    .returning({ id: scanRuns.id });
  return updated ? code : null;
}

/** `cancelled` + `finished_at` unless already terminal. Returns the row when it changed. */
export async function markCancelled(
  scanRunId: string,
  opts: { onlyFrom?: readonly ScanStatus[] } = {},
): Promise<ScanRunRow | null> {
  const from = opts.onlyFrom ?? ACTIVE_SCAN_STATUSES;
  const [row] = await db
    .update(scanRuns)
    .set({
      status: 'cancelled',
      finishedAt: sql`now()`,
      cancelRequestedAt: sql`coalesce(${scanRuns.cancelRequestedAt}, now())`,
    })
    .where(and(runById(scanRunId), inArray(scanRuns.status, [...from])))
    .returning();
  return row ?? null;
}

/**
 * Stale guard (run on scan start): a `listing|extracting|reconciling` run whose `heartbeat_at`
 * is older than 30 min, or a `queued` run created more than 30 min ago that never started (e.g.
 * the event was never delivered), is marked `failed('stale')`. `paused_budget` is never stale.
 */
export async function freeStaleRuns(userId: string, now: Date = new Date()): Promise<string[]> {
  const cutoff = new Date(now.getTime() - STALE_AFTER_MS);
  const rows = await db
    .update(scanRuns)
    .set({ status: 'failed', errorCode: 'stale', finishedAt: now })
    .where(
      and(
        eq(scanRuns.userId, userId),
        or(
          and(
            inArray(scanRuns.status, [...RUNNING_STATUSES]),
            or(lt(scanRuns.heartbeatAt, cutoff), isNull(scanRuns.heartbeatAt)),
          ),
          and(eq(scanRuns.status, 'queued'), lt(scanRuns.createdAt, cutoff)),
        ),
      ),
    )
    .returning({ id: scanRuns.id });
  return rows.map((r) => r.id);
}

/** Budget-paused runs older than 24h (by pause time = `heartbeat_at`), optionally for one user. */
export async function expiredPausedRuns(
  now: Date = new Date(),
  userId?: string,
): Promise<{ id: string; userId: string }[]> {
  const cutoff = new Date(now.getTime() - PAUSE_AUTO_STOP_MS);
  return db
    .select({ id: scanRuns.id, userId: scanRuns.userId })
    .from(scanRuns)
    .where(
      and(
        eq(scanRuns.status, 'paused_budget'),
        lt(scanRuns.heartbeatAt, cutoff),
        userId ? eq(scanRuns.userId, userId) : undefined,
      ),
    );
}

/** `paused_budget` -> `partial` ("Stop here"); results were reconciled at pause. */
export async function stopPaused(scanRunId: string): Promise<ScanRunRow | null> {
  const [row] = await db
    .update(scanRuns)
    .set({ status: 'partial', finishedAt: sql`now()` })
    .where(and(runById(scanRunId), eq(scanRuns.status, 'paused_budget')))
    .returning();
  if (row) await touchSourceLastScan(row);
  return row ?? null;
}

/**
 * Whether "Continue" is allowed: another `SCAN_MAX_COST_USD` increment stays within
 * `SCAN_MAX_COST_HARD_CAP_USD`. Seam for T16, which owns the hard-cap rule (A2) and may replace
 * this body; the DTO field is stable.
 */
export function canExtendBudget(row: Pick<ScanRunRow, 'status' | 'budgetMicros'>): boolean {
  const cfg = scanConfig();
  return row.status === 'paused_budget' && row.budgetMicros + cfg.extendMicros <= cfg.hardCapMicros;
}

export function toProgressDTO(row: ScanRunRow, messagesSkippedBudget: number): ScanProgressDTO {
  return {
    id: row.id,
    status: row.status,
    candidatesTotal: row.candidatesTotal,
    messagesTotal: row.messagesTotal,
    messagesDone: row.messagesDone,
    messagesFailed: row.messagesFailed,
    messagesSkipped: row.messagesSkipped,
    messagesSkippedBudget,
    legsCreated: row.legsCreated,
    legsUpdated: row.legsUpdated,
    truncated: row.truncated,
    errorCode: isScanErrorCode(row.errorCode) ? row.errorCode : null,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    budgetMicros: row.budgetMicros,
    costSpentMicros: row.costSpentMicros,
    canExtend: canExtendBudget(row),
  };
}
