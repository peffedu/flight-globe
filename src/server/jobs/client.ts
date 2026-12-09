import 'server-only';
import { Inngest } from 'inngest';
import { env } from '@/env';

/**
 * The Inngest client (T3). Keys come from T1's env (`INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`,
 * required on every Vercel deploy by `assertDeployEnv`); locally `INNGEST_DEV=1` points the
 * client at the dev server (`pnpm dev:all`, dashboard at http://localhost:8288).
 *
 * Checkpointing (v4 default) is capped at 210s so a request returns to Inngest well before the
 * route's `maxDuration = 300`.
 */
export const inngest = new Inngest({
  id: 'flight-globe',
  isDev: env.INNGEST_DEV === '1',
  checkpointing: { maxRuntime: '210s' },
  ...(env.INNGEST_EVENT_KEY ? { eventKey: env.INNGEST_EVENT_KEY } : {}),
  ...(env.INNGEST_SIGNING_KEY ? { signingKey: env.INNGEST_SIGNING_KEY } : {}),
  ...(env.INNGEST_SIGNING_KEY_FALLBACK
    ? { signingKeyFallback: env.INNGEST_SIGNING_KEY_FALLBACK }
    : {}),
});
