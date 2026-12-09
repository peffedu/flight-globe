import { and, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as s from '@/server/db/schema';
import { setScanConfigForTests } from '@/server/jobs/config';
import * as progress from '@/server/jobs/progress';
import { createFakeDeps, type FakeScanDeps } from '@/server/jobs/scan/fakes';
import { setScanDepsForTest } from '@/server/jobs/scan/deps';
import { onScanCancelled, SCAN_PIPELINE_FUNCTION_ID } from '@/server/jobs/scan/cancelled';
import { scanPipeline } from '@/server/jobs/scan/pipeline';
import { cancelScan, resumeScan, startScan, stopPausedScan } from '@/server/jobs/scans';
import { createTestDb, type TestDb } from '../db/harness';
import { make } from '../db/factories';
import { captureSends, runBatch, runFunction, runPipeline, seedScanUser } from './harness';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb({ inject: true });
});
afterAll(async () => {
  await t.close();
});
beforeEach(() => {
  setScanConfigForTests({ fakeDeps: false, batchSize: 20, maxMessages: 3000 });
});
afterEach(() => {
  setScanDepsForTest(undefined);
  setScanConfigForTests(undefined);
  vi.restoreAllMocks();
});

async function scanRow(id: string) {
  const [row] = await t.db.select().from(s.scanRuns).where(eq(s.scanRuns.id, id));
  return row!;
}

async function statusCounts(scanRunId: string) {
  const rows = await t.db
    .select({ status: s.sourceMessages.parseStatus, n: sql<number>`count(*)::int` })
    .from(s.sourceMessages)
    .where(eq(s.sourceMessages.lastSeenScanRunId, scanRunId))
    .groupBy(s.sourceMessages.parseStatus);
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

async function messageCount(userId: string) {
  const [r] = await t.db
    .select({ n: sql<number>`count(*)::int` })
    .from(s.sourceMessages)
    .where(eq(s.sourceMessages.userId, userId));
  return r!.n;
}

/** startScan + run the pipeline on the captured `scan.requested` event. */
async function scan(userId: string, fakes: FakeScanDeps, opts: { force?: boolean } = {}) {
  setScanDepsForTest(fakes);
  const sends = captureSends();
  const { scanRunId } = await startScan(userId, opts);
  const ev = sends.last('scan.requested');
  const out = await runPipeline({ name: ev.name, data: ev.data });
  sends.spy.mockRestore();
  return { scanRunId, out, event: ev, row: await scanRow(scanRunId) };
}

describe('scanPipeline: happy path and idempotency', () => {
  it('pipeline_happy_path_counts', async () => {
    const fakes = createFakeDeps({ messages: 45 });
    const { userId } = await seedScanUser(t.db);
    const { out, row } = await scan(userId, fakes);
    expect(out.error).toBeUndefined();
    expect(out.batches.map((b) => b.id).sort()).toEqual(['batch-0-0', 'batch-0-1', 'batch-0-2']);
    expect(row.status).toBe('succeeded');
    expect([row.messagesDone, row.messagesTotal, row.candidatesTotal]).toEqual([45, 45, 45]);
    expect([row.messagesFailed, row.messagesSkipped]).toEqual([0, 0]);
    expect(row.startedAt).not.toBeNull();
    expect(row.finishedAt).not.toBeNull();
    expect(row.inngestRunId).toBeTruthy();
    expect(fakes.calls.listPage).toBe(3);
    expect(fakes.calls.process).toBe(45);
    expect(fakes.calls.reconcile).toBe(1);
    expect(out.sent).toEqual([
      expect.objectContaining({
        name: 'scan.finished',
        data: { scanRunId: row.id, userId, status: 'succeeded' },
      }),
    ]);
    const [src] = await t.db
      .select()
      .from(s.emailSources)
      .where(eq(s.emailSources.id, row.emailSourceId));
    expect(src!.lastScanAt).not.toBeNull();
  });

  it('pipeline_rerun_no_duplicates', async () => {
    const fakes = createFakeDeps({ messages: 45 });
    const { userId } = await seedScanUser(t.db);
    await scan(userId, fakes);
    const before = await messageCount(userId);
    fakes.resetCalls();
    const { row } = await scan(userId, fakes);
    expect(await messageCount(userId)).toBe(before);
    expect(row.status).toBe('succeeded');
    expect(row.messagesSkipped).toBe(45);
    expect([row.messagesDone, row.messagesTotal]).toEqual([45, 45]);
    expect(fakes.calls.process).toBe(0);
  });

  it('pipeline_force_reprocesses', async () => {
    const fakes = createFakeDeps({ messages: 25 });
    const { userId } = await seedScanUser(t.db);
    await scan(userId, fakes);
    fakes.resetCalls();
    const { row } = await scan(userId, fakes, { force: true });
    expect(row.force).toBe(true);
    expect(fakes.calls.process).toBe(25);
    expect(row.messagesSkipped).toBe(0);
    expect(row.status).toBe('succeeded');
  });

  it('pipeline_extractor_version_bump_reprocesses', async () => {
    const fakes = createFakeDeps({ messages: 10 });
    const { userId } = await seedScanUser(t.db);
    await scan(userId, fakes);
    // simulate rows written by an older extractor
    await t.db
      .update(s.sourceMessages)
      .set({ extractorVersion: 'v-old' })
      .where(
        and(
          eq(s.sourceMessages.userId, userId),
          sql`${s.sourceMessages.providerMessageId} in ('fake-1', 'fake-2', 'fake-3')`,
        ),
      );
    fakes.resetCalls();
    const { row } = await scan(userId, fakes);
    expect(fakes.calls.process).toBe(3);
    expect(fakes.calls.processedIndexes.sort()).toEqual([1, 2, 3]);
    expect(row.messagesSkipped).toBe(7);
  });

  it('user_irrelevant_never_selected', async () => {
    const fakes = createFakeDeps({ messages: 5 });
    const { userId, emailSourceId } = await seedScanUser(t.db);
    // pre-existing, user-dismissed message that the lister will see again (also under force)
    await t.db.insert(s.sourceMessages).values(
      make.sourceMessage(userId, emailSourceId!, {
        providerMessageId: 'fake-2',
        parseStatus: 'user_irrelevant',
      }),
    );
    const { row } = await scan(userId, fakes, { force: true });
    expect(fakes.calls.processedIndexes.sort()).toEqual([0, 1, 3, 4]);
    expect(row.messagesSkipped).toBe(1);
    expect(row.status).toBe('succeeded');
  });

  it('truncates at SCAN_MAX_MESSAGES and ends partial', async () => {
    setScanConfigForTests({ fakeDeps: false, batchSize: 20, maxMessages: 30 });
    const fakes = createFakeDeps({ messages: 100, pageSize: 20 });
    const { userId } = await seedScanUser(t.db);
    const { row } = await scan(userId, fakes);
    expect(fakes.calls.listPage).toBe(2);
    expect(row.truncated).toBe(true);
    expect(row.candidatesTotal).toBe(40);
    expect(row.status).toBe('partial');
  });
});

describe('scanPipeline: failures', () => {
  it('batch_message_failure_marks_failed_continues', async () => {
    const fakes = createFakeDeps({ messages: 45 });
    const { userId, emailSourceId } = await seedScanUser(t.db);
    // Known id for message 7, so its step can carry a memoized "retries exhausted" error.
    const m7 = make.sourceMessage(userId, emailSourceId!, { providerMessageId: 'fake-7' });
    await t.db.insert(s.sourceMessages).values(m7);
    setScanDepsForTest(fakes);
    const sends = captureSends();
    const { scanRunId } = await startScan(userId);
    const ev = sends.last('scan.requested');
    const out = await runPipeline(
      { name: ev.name, data: ev.data },
      {
        batchSteps: [
          {
            id: `msg-${m7.id}`,
            handler: () => {
              throw new Error('gmail_backend_error');
            },
          },
        ],
      },
    );
    expect(out.error).toBeUndefined();
    const row = await scanRow(scanRunId);
    expect(row.status).toBe('partial');
    expect(row.messagesFailed).toBe(1);
    expect(row.messagesDone).toBe(44);
    const [msg] = await t.db.select().from(s.sourceMessages).where(eq(s.sourceMessages.id, m7.id));
    expect([msg!.parseStatus, msg!.parseReason]).toEqual(['failed_fetch', 'fetch_failed']);
    expect(fakes.calls.reconcile).toBe(1);
    // the failed message is picked up again by the next scan
    fakes.resetCalls();
    const next = await scan(userId, fakes);
    expect(fakes.calls.processedIndexes).toEqual([7]);
    expect(next.row.status).toBe('succeeded');
  });

  it('message_error_recorded_and_scan_succeeds', async () => {
    const fakes = createFakeDeps({ messages: 10, messageErrorOn: [4] });
    const { userId } = await seedScanUser(t.db);
    const { row, scanRunId } = await scan(userId, fakes);
    expect(await statusCounts(scanRunId)).toMatchObject({ failed_llm: 1 });
    expect(row.messagesFailed).toBe(1);
    expect(row.status).toBe('partial');
  });

  it('fatal_aborts_and_short_circuits', async () => {
    const fakes = createFakeDeps({ messages: 45, fatalOn: { index: 3, code: 'llm_key_invalid' } });
    const { userId } = await seedScanUser(t.db);
    const { row, out, scanRunId } = await scan(userId, fakes);
    expect(row.status).toBe('failed');
    expect(row.errorCode).toBe('llm_key_invalid');
    expect(row.finishedAt).not.toBeNull();
    expect(fakes.calls.reconcile).toBe(0);
    // batch 0 failed at message 3; no message after it in that batch was processed
    expect(fakes.calls.processedIndexes.filter((i) => i < 20)).toEqual([0, 1, 2, 3]);
    expect(fakes.calls.process).toBeLessThan(45);
    expect(out.batches.find((b) => b.id === 'batch-0-0')?.error).toBeDefined();
    expect(out.sent).toEqual([
      expect.objectContaining({
        name: 'scan.finished',
        data: { scanRunId, userId, status: 'failed', errorCode: 'llm_key_invalid' },
      }),
    ]);
    // any batch that starts after the abort returns `aborted` without processing
    fakes.resetCalls();
    const late = await runBatch({
      scanRunId,
      userId,
      emailSourceId: row.emailSourceId,
      sourceMessageIds: [crypto.randomUUID()],
      force: false,
    });
    expect(late.result).toEqual({ processed: 0, failed: 0, aborted: true });
    expect(fakes.calls.process).toBe(0);
  });

  it('fatal in listing fails the run via onFailure', async () => {
    const fakes = createFakeDeps({ messages: 5 });
    const { userId } = await seedScanUser(t.db);
    const { ScanAbortError } = await import('@/server/errors');
    fakes.lister.listPage = () => Promise.reject(new ScanAbortError('google_reauth_required'));
    const { out, scanRunId, event } = await scan(userId, fakes);
    expect(out.error).toBeDefined();
    expect((await scanRow(scanRunId)).errorCode).toBe('google_reauth_required');
    // The engine does not run onFailure; call it the way Inngest would.
    const sent: unknown[] = [];
    const step = {
      run: (_id: string, fn: () => unknown) => Promise.resolve(fn()),
      sendEvent: (_id: string, p: unknown) => {
        sent.push(p);
        return Promise.resolve({ ids: [] });
      },
    };
    const onFailure = scanPipeline.opts.onFailure as unknown as (a: unknown) => Promise<void>;
    await onFailure({
      event: {
        name: 'inngest/function.failed',
        data: { event, error: {}, function_id: '', run_id: '' },
      },
      error: out.error,
      step,
    });
    const row = await scanRow(scanRunId);
    expect([row.status, row.errorCode]).toEqual(['failed', 'google_reauth_required']);
    expect(sent).toEqual([
      expect.objectContaining({
        name: 'scan.finished',
        data: { scanRunId, userId, status: 'failed', errorCode: 'google_reauth_required' },
      }),
    ]);
  });

  it('every batch failing ends failed(batch_failures)', async () => {
    // The engine does not model retries, so a plain error fails the whole child run, as an
    // Inngest batch does once its own retries are exhausted.
    const fakes = createFakeDeps({ messages: 30, failOn: [0, 20] });
    const { userId } = await seedScanUser(t.db);
    const { out, row } = await scan(userId, fakes);
    expect(out.batches).toHaveLength(2);
    expect(out.batches.every((b) => b.error)).toBe(true);
    expect([row.status, row.errorCode]).toEqual(['failed', 'batch_failures']);
    expect(fakes.calls.reconcile).toBe(0);
  });

  it('some batches failing ends partial', async () => {
    const fakes = createFakeDeps({ messages: 30, failOn: [20] });
    const { userId } = await seedScanUser(t.db);
    const { row } = await scan(userId, fakes);
    expect(row.status).toBe('partial');
    expect(fakes.calls.reconcile).toBe(1);
  });

  it('refuses to restart a terminal run (dashboard rerun)', async () => {
    const fakes = createFakeDeps({ messages: 5 });
    const { userId } = await seedScanUser(t.db);
    const { event } = await scan(userId, fakes);
    fakes.resetCalls();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await runPipeline({ name: event.name, data: event.data });
    expect(out.result).toEqual({ skipped: 'succeeded' });
    expect(fakes.calls.listPage).toBe(0);
    expect(warn).toHaveBeenCalled();
  });
});

describe('scanPipeline: budget pause / resume / stop (A2)', () => {
  async function pausedScan() {
    const fakes = createFakeDeps({ messages: 45, budgetExceededOn: 25 });
    const { userId } = await seedScanUser(t.db);
    const res = await scan(userId, fakes);
    return { fakes, userId, ...res };
  }

  it('budget_exceeded_reconciles_then_pauses', async () => {
    const { fakes, row, out, scanRunId, userId } = await pausedScan();
    expect(row.status).toBe('paused_budget');
    expect(row.errorCode).toBeNull();
    expect(row.finishedAt).toBeNull();
    expect(fakes.calls.reconcile).toBe(1);
    const counts = await statusCounts(scanRunId);
    // batch 1 (messages 20..39) stopped at 25: 25..39 are skipped_budget, nothing left pending
    expect(counts.skipped_budget).toBe(15);
    expect(counts.pending).toBeUndefined();
    expect(row.messagesDone).toBe(30);
    expect(out.sent).toEqual([
      expect.objectContaining({
        name: 'scan.finished',
        data: { scanRunId, userId, status: 'paused_budget' },
      }),
    ]);
    const dto = await (await import('@/server/jobs/scans')).getScanStatus(userId, scanRunId);
    expect(dto).toMatchObject({
      status: 'paused_budget',
      messagesSkippedBudget: 15,
      messagesDone: 30,
      messagesTotal: 45,
      canExtend: true,
      budgetMicros: 2_000_000,
    });
  });

  it('resume_after_pause_processes_rest_and_reconciles', async () => {
    const { fakes, scanRunId, userId } = await pausedScan();
    // T16 extend-budget {action:'continue'}: raise budget, reset skipped_budget -> pending
    await t.db
      .update(s.scanRuns)
      .set({ budgetMicros: 4_000_000 })
      .where(eq(s.scanRuns.id, scanRunId));
    await t.db
      .update(s.sourceMessages)
      .set({ parseStatus: 'pending', parseReason: null })
      .where(
        and(
          eq(s.sourceMessages.lastSeenScanRunId, scanRunId),
          eq(s.sourceMessages.parseStatus, 'skipped_budget'),
        ),
      );
    const sends = captureSends();
    await resumeScan(userId, scanRunId);
    const ev = sends.last('scan.resume_requested');
    expect(ev).toMatchObject({ id: `${scanRunId}-1`, data: { scanRunId, userId, resumeSeq: 1 } });
    expect((await scanRow(scanRunId)).status).toBe('extracting');
    fakes.resetCalls();
    const out = await runPipeline({ name: ev.name, data: ev.data });
    expect(out.error).toBeUndefined();
    expect(fakes.calls.listPage).toBe(0);
    expect(fakes.calls.processedIndexes.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 15 }, (_, i) => 25 + i),
    );
    expect(fakes.calls.reconcile).toBe(1);
    expect(out.batches.map((b) => b.id)).toEqual(['batch-1-0']);
    const row = await scanRow(scanRunId);
    expect(row.status).toBe('succeeded');
    expect(row.resumeSeq).toBe(1);
    expect([row.messagesDone, row.messagesTotal]).toEqual([45, 45]);
    expect(out.sent[0]).toMatchObject({ data: { status: 'succeeded' } });
  });

  it('resume_without_reset_still_picks_up_skipped_budget', async () => {
    const { fakes, scanRunId, userId } = await pausedScan();
    const sends = captureSends();
    await resumeScan(userId, scanRunId);
    fakes.resetCalls();
    const ev = sends.last('scan.resume_requested');
    await runPipeline({ name: ev.name, data: ev.data });
    expect(fakes.calls.process).toBe(15);
    expect((await scanRow(scanRunId)).status).toBe('succeeded');
  });

  it('stop_paused_scan_partial', async () => {
    const { fakes, scanRunId, userId } = await pausedScan();
    const sends = captureSends();
    await stopPausedScan(userId, scanRunId);
    const row = await scanRow(scanRunId);
    expect(row.status).toBe('partial');
    expect(row.finishedAt).not.toBeNull();
    expect(fakes.calls.reconcile).toBe(1); // reconciled at pause, not again
    expect(sends.last('scan.finished').data).toEqual({ scanRunId, userId, status: 'partial' });
    expect((await statusCounts(scanRunId)).skipped_budget).toBe(15); // left for T15 review
    // a second stop / a resume of a finished scan are state errors
    const { ScanStateError } = await import('@/server/errors');
    await expect(stopPausedScan(userId, scanRunId)).rejects.toBeInstanceOf(ScanStateError);
    await expect(resumeScan(userId, scanRunId)).rejects.toBeInstanceOf(ScanStateError);
  });

  it('paused_scan_not_stale', async () => {
    const { scanRunId, userId } = await pausedScan();
    const later = new Date(Date.now() + 3 * 60 * 60_000);
    expect(await progress.freeStaleRuns(userId, later)).toEqual([]);
    expect((await scanRow(scanRunId)).status).toBe('paused_budget');
  });

  it('paused_scan_blocks_new_scan_409', async () => {
    const { scanRunId, userId } = await pausedScan();
    const { ScanConflictError } = await import('@/server/errors');
    captureSends();
    const err = await startScan(userId).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScanConflictError);
    expect((err as InstanceType<typeof ScanConflictError>).activeScanRunId).toBe(scanRunId);
  });

  it('paused_scan_auto_stops_after_24h', async () => {
    const { scanRunId, userId } = await pausedScan();
    const sends = captureSends();
    // within 24h: still blocks
    await expect(startScan(userId, { now: new Date(Date.now() + 60 * 60_000) })).rejects.toThrow();
    // after 24h: startScan auto-stops it (-> partial) and starts a new scan
    const { scanRunId: next } = await startScan(userId, {
      now: new Date(Date.now() + 25 * 60 * 60_000),
    });
    expect((await scanRow(scanRunId)).status).toBe('partial');
    expect(next).not.toBe(scanRunId);
    expect(sends.sent.some((e) => e.name === 'scan.finished' && e.data.status === 'partial')).toBe(
      true,
    );
  });
});

describe('scanPipeline: cancellation', () => {
  it('cancel_marks_cancelled_no_reconcile', async () => {
    const fakes = createFakeDeps({ messages: 45 });
    setScanDepsForTest(fakes);
    const { userId } = await seedScanUser(t.db);
    const sends = captureSends();
    const { scanRunId } = await startScan(userId);
    const requested = sends.last('scan.requested');
    // The run started (status listing) when the user cancels.
    await progress.markRunning(scanRunId, 'run-1', { resumeSeq: 0 });
    await cancelScan(userId, scanRunId);
    expect(sends.last('scan.cancel_requested')).toMatchObject({
      id: `${scanRunId}-cancel`,
      data: { scanRunId, userId },
    });
    expect((await scanRow(scanRunId)).cancelRequestedAt).not.toBeNull();
    // Batches still in flight stop without processing; the pipeline is cancelled by Inngest
    // (cancelOn matches data.scanRunId) and never reaches reconcile.
    const batch = await runBatch({
      scanRunId,
      userId,
      emailSourceId: requested.data.emailSourceId as string,
      sourceMessageIds: [crypto.randomUUID()],
      force: false,
    });
    expect(batch.result).toMatchObject({ aborted: true });
    expect(scanPipeline.opts.cancelOn).toEqual([
      expect.objectContaining({ match: 'data.scanRunId' }),
    ]);
    // Inngest then emits inngest/function.cancelled for the pipeline run.
    const out = await runFunction(onScanCancelled, {
      name: 'inngest/function.cancelled',
      data: { function_id: SCAN_PIPELINE_FUNCTION_ID, run_id: 'run-1', event: requested },
    });
    expect(out.result).toEqual({ status: 'cancelled' });
    const row = await scanRow(scanRunId);
    expect(row.status).toBe('cancelled');
    expect(row.finishedAt).not.toBeNull();
    expect(fakes.calls.reconcile).toBe(0);
    expect(out.sent).toEqual([
      expect.objectContaining({
        name: 'scan.finished',
        data: { scanRunId, userId, status: 'cancelled' },
      }),
    ]);
    // a cancelled event for a run that already finished is a no-op
    const again = await runFunction(onScanCancelled, {
      name: 'inngest/function.cancelled',
      data: { function_id: SCAN_PIPELINE_FUNCTION_ID, run_id: 'run-1', event: requested },
    });
    expect(again.result).toEqual({ skipped: 'terminal' });
  });

  it('a cancel seen before Inngest stops the run ends cancelled without reconcile', async () => {
    const fakes = createFakeDeps({ messages: 45 });
    const inner = fakes.processor.process.bind(fakes.processor);
    fakes.processor.process = async (ctx, id) => {
      const r = await inner(ctx, id);
      await t.db
        .update(s.scanRuns)
        .set({ cancelRequestedAt: new Date() })
        .where(eq(s.scanRuns.id, ctx.scanRunId));
      return r;
    };
    const { userId } = await seedScanUser(t.db);
    const { row, out, scanRunId } = await scan(userId, fakes);
    expect(row.status).toBe('cancelled');
    expect(row.errorCode).toBeNull();
    expect(fakes.calls.reconcile).toBe(0);
    expect(fakes.calls.process).toBeLessThan(45);
    expect(out.result).toEqual({ status: 'cancelled' });
    expect(out.sent).toEqual([
      expect.objectContaining({ data: { scanRunId, userId, status: 'cancelled' } }),
    ]);
  });

  it('cancelling a queued scan cancels directly and the run refuses to start', async () => {
    const fakes = createFakeDeps({ messages: 5 });
    setScanDepsForTest(fakes);
    const { userId } = await seedScanUser(t.db);
    const sends = captureSends();
    const { scanRunId } = await startScan(userId);
    const requested = sends.last('scan.requested');
    await cancelScan(userId, scanRunId);
    expect((await scanRow(scanRunId)).status).toBe('cancelled');
    expect(sends.sent.map((e) => e.name)).toEqual(
      expect.arrayContaining(['scan.cancel_requested', 'scan.finished']),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await runPipeline({ name: requested.name, data: requested.data });
    expect(out.result).toEqual({ skipped: 'cancelled' });
    expect(fakes.calls.listPage).toBe(0);
    // cancelling a finished scan is a no-op
    const before = sends.sent.length;
    await cancelScan(userId, scanRunId);
    expect(sends.sent.length).toBe(before);
  });
});
