import 'server-only';
import { z } from 'zod';
import { inngest } from '../client';
import { scanConfig } from '../config';
import {
  scanCancelRequested,
  scanFinished,
  scanFinishedEventId,
  scanRequested,
  scanResumeRequested,
  type ScanFinishedPayload,
} from '../events';
import { runGuarded } from '../guard';
import * as progress from '../progress';
import { processScanBatch, type BatchResult } from './batch';
import { getScanDeps } from './deps';

type BatchOutcome = BatchResult | { error: string };

/** The ids `onFailure` needs from the original `scan.requested` / `scan.resume_requested`. */
const FailedRunData = z.object({ scanRunId: z.string(), userId: z.string() });

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function errorText(e: unknown): string {
  return progress.sanitizeErrorMessage(e instanceof Error ? e.message : String(e)) ?? 'error';
}

/**
 * The durable scan (T3): start -> list pages -> select work -> fan out batches -> check abort ->
 * check budget (pause) -> reconcile -> finalize -> emit `scan.finished`. Step ids are stable.
 * A resume (`scan.resume_requested`, A2) skips listing and starts at `select-work`.
 */
export const scanPipeline = inngest.createFunction(
  {
    id: 'scan-pipeline',
    triggers: [scanRequested, scanResumeRequested],
    retries: 2,
    singleton: { key: 'event.data.userId', mode: 'skip' },
    idempotency: 'event.data.scanRunId + "-" + string(event.data.resumeSeq)',
    cancelOn: [{ event: scanCancelRequested, match: 'data.scanRunId' }],
    timeouts: { start: '10m', finish: '2h' },
    onFailure: async ({ event, error, step }) => {
      const { scanRunId, userId } = FailedRunData.parse(event.data.event.data);
      const code = await step.run('finalize-failed', () =>
        progress.finalizeFailed(scanRunId, error),
      );
      if (code) {
        await step.sendEvent(
          'emit-finished-failed',
          scanFinished.create(
            { scanRunId, userId, status: 'failed', errorCode: code },
            { id: scanFinishedEventId(scanRunId, 'failed') },
          ),
        );
      }
    },
  },
  async ({ event, step, runId }) => {
    const { scanRunId, userId } = event.data;
    const resumeSeq = event.name === 'scan.resume_requested' ? event.data.resumeSeq : 0;
    const run = { scanRunId, userId };

    const emit = (payload: Omit<ScanFinishedPayload, 'scanRunId' | 'userId'>) =>
      step.sendEvent(
        'emit-finished',
        scanFinished.create(
          { scanRunId, userId, ...payload },
          { id: scanFinishedEventId(scanRunId, payload.status, resumeSeq) },
        ),
      );

    // 1. start
    const started = await step.run('start', () =>
      progress.markRunning(scanRunId, runId, { resumeSeq }),
    );
    if (!started.ok) {
      console.warn(
        `[scan-pipeline] refusing run for scan ${scanRunId} in status ${started.status}`,
      );
      return { skipped: started.status };
    }
    const ctx = started.ctx;

    // 2. list-page-<n>, one page per step
    if (resumeSeq === 0) {
      let cursor: string | null = null;
      for (let n = 0; ; n += 1) {
        const page: { nextCursor: string | null } = await step.run(`list-page-${n}`, () =>
          runGuarded(run, async () => {
            const r = await getScanDeps().lister.listPage(ctx, cursor);
            return progress.afterListPage(scanRunId, r.nextCursor);
          }),
        );
        cursor = page.nextCursor;
        if (cursor === null) break;
      }
    }

    // 3. select-work
    const ids = await step.run('select-work', () => progress.selectWork(scanRunId, ctx.force));

    // 4. fan out
    const results: BatchOutcome[] = await Promise.all(
      chunk(ids, scanConfig().batchSize).map((sourceMessageIds, i) =>
        step
          .invoke(`batch-${resumeSeq}-${i}`, {
            function: processScanBatch,
            data: {
              scanRunId,
              userId,
              emailSourceId: ctx.emailSourceId,
              sourceMessageIds,
              force: ctx.force,
            },
            timeout: '45m',
          })
          .catch((e: unknown): BatchOutcome => ({ error: errorText(e) })),
      ),
    );
    const batchErrored = results.some((r) => 'error' in r);

    // 5. check-abort: a fatal error (or every batch failing) ends the run `failed`; a cancel that
    // reached the DB before Inngest cancelled this run ends it `cancelled`. No reconcile either way.
    const stop = await step.run('check-abort', () =>
      progress.checkAbort(scanRunId, results.length > 0 && results.every((r) => 'error' in r)),
    );
    if (stop) {
      if (stop.changed) {
        await emit(
          stop.status === 'failed'
            ? { status: 'failed', errorCode: stop.errorCode }
            : { status: 'cancelled' },
        );
      }
      return { status: stop.status };
    }

    // 6. check-budget: reconcile what was extracted, then pause (A2, T16 pause contract)
    const overBudget = await step.run(
      'check-budget',
      async () =>
        results.some((r) => 'budgetExceeded' in r && r.budgetExceeded === true) ||
        (await progress.hasSkippedBudget(scanRunId)),
    );
    if (overBudget) {
      await step.run('reconcile-before-pause', () =>
        runGuarded(run, async () => {
          await progress.setStatus(scanRunId, 'reconciling');
          await progress.recordReconcile(scanRunId, await getScanDeps().reconciler.reconcile(ctx));
        }),
      );
      await step.run('pause', () => progress.pause(scanRunId));
      await emit({ status: 'paused_budget' });
      return { status: 'paused_budget' };
    }

    // 7. reconcile
    await step.run('reconcile', () =>
      runGuarded(run, async () => {
        await progress.setStatus(scanRunId, 'reconciling');
        await progress.recordReconcile(scanRunId, await getScanDeps().reconciler.reconcile(ctx));
      }),
    );

    // 8. finalize
    const status = await step.run('finalize', () => progress.finalize(scanRunId, { batchErrored }));
    if (!status) return { skipped: 'terminal' };

    // 9. emit-finished
    await emit({ status });
    return { status };
  },
);
