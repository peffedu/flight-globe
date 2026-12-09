import 'server-only';
import { inngest } from '../client';
import { scanFinished, scanFinishedEventId } from '../events';
import * as progress from '../progress';

/** Full Inngest function id of the scan pipeline (`<client id>-<function id>`). */
export const SCAN_PIPELINE_FUNCTION_ID = 'flight-globe-scan-pipeline';

/**
 * Runs when a scan pipeline run is cancelled: user cancel (`scan.cancel_requested`),
 * `timeouts.finish`, dashboard cancels and T17 deletion. Sets `cancelled` + `finished_at` and emits
 * `scan.finished`. In-flight steps finish, stored extractions remain (the next scan skips them),
 * and reconcile does **not** run.
 */
export const onScanCancelled = inngest.createFunction(
  {
    id: 'scan-on-cancelled',
    triggers: [
      {
        event: 'inngest/function.cancelled',
        if: `event.data.function_id == '${SCAN_PIPELINE_FUNCTION_ID}'`,
      },
    ],
    retries: 3,
  },
  async ({ event, step }) => {
    const original = (event.data as { event?: { data?: { scanRunId?: unknown } } }).event;
    const scanRunId = original?.data?.scanRunId;
    if (typeof scanRunId !== 'string') return { skipped: 'no scanRunId' };
    const row = await step.run('mark-cancelled', async () => {
      const r = await progress.markCancelled(scanRunId);
      return r ? { userId: r.userId, resumeSeq: r.resumeSeq } : null;
    });
    if (!row) return { skipped: 'terminal' };
    await step.sendEvent(
      'emit-finished',
      scanFinished.create(
        { scanRunId, userId: row.userId, status: 'cancelled' },
        { id: scanFinishedEventId(scanRunId, 'cancelled', row.resumeSeq) },
      ),
    );
    return { status: 'cancelled' };
  },
);
