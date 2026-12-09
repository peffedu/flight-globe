import 'server-only';
import { promoteDepartedLegs } from '@/server/reconcile/promote';
import { inngest } from './client';
import { stopExpiredPausedScans } from './scans';

/**
 * Daily status cron (D7): T9's `promoteDepartedLegs` moves departed `upcoming` legs to `taken`.
 * It is idempotent and skips tombstoned legs; the cron only schedules it and logs the count.
 * The same run auto-stops budget-paused scans older than 24h (`stopPausedScan` -> `partial`).
 */
export const promoteDepartedCron = inngest.createFunction(
  {
    id: 'legs-promote-departed',
    triggers: [{ cron: 'TZ=UTC 30 6 * * *' }],
    retries: 3,
    concurrency: { limit: 1 },
  },
  async ({ step }) => {
    const promoted = await step.run('promote', () => promoteDepartedLegs(new Date()));
    console.info(
      `[legs-promote-departed] promoted=${promoted.promoted} skippedNoTz=${promoted.skippedNoTz}`,
    );
    const stopped = await step.run('auto-stop-paused', () => stopExpiredPausedScans(new Date()));
    return { ...promoted, pausedScansStopped: stopped.length };
  },
);
