import 'server-only';
import { neon, neonConfig, Pool } from '@neondatabase/serverless';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzleHttp } from 'drizzle-orm/neon-http';
import { drizzle as drizzleWs } from 'drizzle-orm/neon-serverless';
import ws from 'ws';
import { env } from '@/env';
import * as schema from './schema';

/**
 * DB access (T2).
 * - `db`: neon-http, one-shot queries (no interactive transactions).
 * - `withTx(fn)`: Neon WebSocket `Pool` for interactive transactions and `SELECT ... FOR UPDATE`
 *   (T5 token refresh, T9 reconcile, T17 deletion); the pool is closed in `finally`.
 * - `dbReadonly`: `DATABASE_URL_READONLY` when set (T16 admin metrics), else `db`.
 * - Tests inject a PGlite db with `setDbForTests` (tests/db/harness.ts); `db`, `withTx` and
 *   `dbReadonly` then all use it.
 * Connections are created lazily, so importing this module never connects or reads env.
 */
export type Schema = typeof schema;
export type Db = PgDatabase<PgQueryResultHKT, Schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

let httpDb: Db | undefined;
let readonlyDb: Db | undefined;
let testDb: Db | undefined;

function primary(): Db {
  if (testDb) return testDb;
  return (httpDb ??= drizzleHttp({ client: neon(env.DATABASE_URL), schema }) as unknown as Db);
}

function readonly(): Db {
  if (testDb) return testDb;
  const url = env.DATABASE_URL_READONLY;
  if (!url) return primary();
  return (readonlyDb ??= drizzleHttp({ client: neon(url), schema }) as unknown as Db);
}

/** Forwards every property to the current instance, so `setDbForTests` swaps it everywhere. */
function lazy(get: () => Db): Db {
  return new Proxy({} as Db, {
    get(_target, prop) {
      const target = get();
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
}

export const db: Db = lazy(primary);
export const dbReadonly: Db = lazy(readonly);

export async function withTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (testDb) return testDb.transaction(fn);
  neonConfig.webSocketConstructor ??= ws;
  const pool = new Pool({ connectionString: env.DATABASE_URL });
  try {
    const wsDb = drizzleWs({ client: pool, schema }) as unknown as Db;
    return await wsDb.transaction(fn);
  } finally {
    await pool.end();
  }
}

/** Tests only. Pass `undefined` to restore the real drivers. */
export function setDbForTests(instance: Db | undefined): void {
  testDb = instance;
}
