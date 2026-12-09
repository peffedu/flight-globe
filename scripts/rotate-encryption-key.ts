/**
 * Re-wraps every encrypted column value whose key id != ENCRYPTION_ACTIVE_KEY_ID (T2 rotation).
 *
 *   1. Add the new key to ENCRYPTION_KEYS (e.g. "k3:<b64>,k2:<b64>,k1:<b64>"), set
 *      ENCRYPTION_ACTIVE_KEY_ID=k3, deploy.
 *   2. pnpm db:rotate-key --dry-run   # counts only
 *      pnpm db:rotate-key             # re-wraps in batches of 500; safe to re-run (idempotent)
 *   3. Remove the old key from ENCRYPTION_KEYS once every column reports stale=0.
 *
 * Uses DATABASE_URL_UNPOOLED (direct connection). Never prints envelopes or plaintext. Values
 * that cannot be unwrapped (unknown key / wrong ring) are counted as `failed` and left as is; the
 * app treats them as "reconnect" (T5/T6).
 * Run via `pnpm db:rotate-key` (sets NODE_OPTIONS=--conditions=react-server for `server-only`).
 */
import { envKeyProvider } from '@/server/crypto/keyring';
import { rotateEncryptionKeys } from '@/server/crypto/rotate';
import type { Db } from '@/server/db/client';
import * as schema from '@/server/db/schema';

function isNeonUrl(url: string): boolean {
  const host = new URL(url).hostname;
  return host.endsWith('.neon.tech') || host.endsWith('.neon.build');
}

async function withDb<T>(url: string, fn: (db: Db) => Promise<T>): Promise<T> {
  if (isNeonUrl(url)) {
    const { Pool, neonConfig } = await import('@neondatabase/serverless');
    const { default: ws } = await import('ws');
    const { drizzle } = await import('drizzle-orm/neon-serverless');
    neonConfig.webSocketConstructor = ws;
    const pool = new Pool({ connectionString: url });
    try {
      return await fn(drizzle({ client: pool, schema }));
    } finally {
      await pool.end();
    }
  }
  const { default: postgres } = await import('postgres');
  const { drizzle } = await import('drizzle-orm/postgres-js');
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    return await fn(drizzle({ client: sql, schema }));
  } finally {
    await sql.end();
  }
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const url = process.env.DATABASE_URL_UNPOOLED;
  const ring = process.env.ENCRYPTION_KEYS;
  const active = process.env.ENCRYPTION_ACTIVE_KEY_ID;
  if (!url || !ring || !active) {
    throw new Error(
      'DATABASE_URL_UNPOOLED, ENCRYPTION_KEYS and ENCRYPTION_ACTIVE_KEY_ID are required',
    );
  }
  const provider = envKeyProvider({ ENCRYPTION_KEYS: ring, ENCRYPTION_ACTIVE_KEY_ID: active });
  const counts = await withDb(url, (db) => rotateEncryptionKeys(db, { provider, dryRun }));
  console.log(`[rotate] active=${active}${dryRun ? ' (dry run)' : ''}`);
  for (const [column, c] of Object.entries(counts)) {
    console.log(`[rotate] ${column}: stale=${c.stale} rewrapped=${c.rewrapped} failed=${c.failed}`);
  }
  if (Object.values(counts).some((c) => c.failed > 0)) process.exitCode = 2;
}

main().catch((err: unknown) => {
  console.error('[rotate] failed:', err instanceof Error ? err.message : 'unknown error');
  process.exit(1);
});
