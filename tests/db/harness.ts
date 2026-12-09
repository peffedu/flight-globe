/**
 * PGlite test DB (T2). Applies the committed ./drizzle migrations to an in-memory Postgres, so
 * tests exercise the exact SQL that ships. One instance per test file (`beforeAll`); tests keep
 * isolation by using fresh user ids from the factories.
 */
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { citext } from '@electric-sql/pglite/contrib/citext';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { type Db, setDbForTests } from '@/server/db/client';
import * as schema from '@/server/db/schema';

export const MIGRATIONS_FOLDER = resolve(import.meta.dirname, '../../drizzle');

export interface TestDb {
  db: Db;
  client: PGlite;
  close(): Promise<void>;
}

export async function createTestDb({ inject = false }: { inject?: boolean } = {}): Promise<TestDb> {
  const client = new PGlite({ extensions: { citext } });
  const db = drizzle({ client, schema }) as unknown as Db;
  await migrate(drizzle({ client }), { migrationsFolder: MIGRATIONS_FOLDER });
  if (inject) setDbForTests(db);
  return {
    db,
    client,
    async close() {
      if (inject) setDbForTests(undefined);
      await client.close();
    },
  };
}

/** Postgres error code (e.g. 23505 unique, 23514 check, 23503 FK) of a rejected promise. */
export async function pgErrorCode(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (err) {
    let e: unknown = err;
    while (e && typeof e === 'object') {
      if ('code' in e && typeof e.code === 'string') return e.code;
      e = 'cause' in e ? e.cause : undefined;
    }
    throw err;
  }
}
