import 'server-only';
import { invoke, NonRetriableError } from 'inngest';
import { inngest } from '../client';
import { ScanBatchInput, scanCancelRequested } from '../events';
import { classifyExhausted, runMessageGuarded } from '../guard';
import * as progress from '../progress';
import { getScanDeps } from './deps';

export interface BatchResult {
  processed: number;
  failed: number;
  aborted?: true;
  budgetExceeded?: true;
}

/**
 * Processes up to `SCAN_BATCH_SIZE` messages, one memoized step per message, so a batch retry
 * never re-calls the LLM for a message that already succeeded (T3).
 *
 * - Stops issuing message steps after the first `skipped_budget` outcome (T16 pause contract) and
 *   returns `{ budgetExceeded: true }`.
 * - A message step that exhausts its retries is caught: the message is marked `failed_fetch` or
 *   `failed_llm` and the batch continues, unless the scan is aborted (fatal), which fails the batch
 *   with `NonRetriableError`.
 * - Children are not cancelled with the parent, hence their own `cancelOn`.
 */
export const processScanBatch = inngest.createFunction(
  {
    id: 'scan-process-batch',
    triggers: [invoke(ScanBatchInput)],
    retries: 4,
    concurrency: [{ key: 'event.data.userId', limit: 4 }, { limit: 50 }],
    cancelOn: [{ event: scanCancelRequested, match: 'data.scanRunId' }],
  },
  async ({ event, step }): Promise<BatchResult> => {
    const { scanRunId, userId, sourceMessageIds } = event.data;
    const run = { scanRunId, userId };

    const ctx = await step.run('abort-check', async () => {
      if (await progress.isAborted(scanRunId)) return null;
      const row = await progress.loadRun(scanRunId);
      return row ? { ...progress.toScanContext(row), force: event.data.force } : null;
    });
    if (!ctx) return { processed: 0, failed: 0, aborted: true };

    let processed = 0;
    let failed = 0;
    let budgetExceeded = false;
    let aborted = false;

    for (const id of sourceMessageIds) {
      try {
        const r = await step.run(`msg-${id}`, () =>
          runMessageGuarded(run, id, () => getScanDeps().processor.process(ctx, id)),
        );
        if (r.kind === 'aborted') {
          aborted = true;
          break;
        }
        processed += 1;
        if (r.outcome.parseStatus === 'skipped_budget') {
          budgetExceeded = true;
          break;
        }
      } catch (err) {
        const isAborted = await step.run(`abort-recheck-${id}`, () =>
          progress.isAborted(scanRunId),
        );
        if (isAborted) throw new NonRetriableError('scan aborted', { cause: err });
        const { status, reason } = classifyExhausted(err);
        await step.run(`fail-${id}`, () => progress.markMessage(id, userId, status, reason));
        failed += 1;
      }
    }

    await step.run('progress', async () => {
      await progress.refresh(scanRunId);
    });
    return {
      processed,
      failed,
      ...(aborted ? { aborted: true as const } : {}),
      ...(budgetExceeded ? { budgetExceeded: true as const } : {}),
    };
  },
);
