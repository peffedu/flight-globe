import { env } from '@/env';

// Liveness only: no DB or external calls, so it is safe to hit from uptime checks and e2e.
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json({ ok: true, sha: env.VERCEL_GIT_COMMIT_SHA ?? null });
}
