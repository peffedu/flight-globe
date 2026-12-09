/**
 * Applies drizzle migrations from ./drizzle using DATABASE_URL_UNPOOLED (direct connection).
 * Used by `pnpm db:migrate`, `pnpm vercel-build` (before `next build`) and CI.
 *
 * Driver is chosen by URL host: Neon hosts use the Neon serverless WebSocket Pool, anything else
 * (CI's postgres:17 service, local Postgres) uses postgres-js.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATIONS_FOLDER = resolve(import.meta.dirname, '..', 'drizzle');

function isNeonUrl(url: string): boolean {
  const host = new URL(url).hostname;
  return host.endsWith('.neon.tech') || host.endsWith('.neon.build');
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL_UNPOOLED;
  if (!url) {
    throw new Error('DATABASE_URL_UNPOOLED is required to run migrations');
  }
  if (!existsSync(resolve(MIGRATIONS_FOLDER, 'meta', '_journal.json'))) {
    console.log('[migrate] no migrations in ./drizzle yet; nothing to apply');
    return;
  }

  const started = Date.now();
  if (isNeonUrl(url)) {
    const { Pool, neonConfig } = await import('@neondatabase/serverless');
    const { default: ws } = await import('ws');
    const { drizzle } = await import('drizzle-orm/neon-serverless');
    const { migrate } = await import('drizzle-orm/neon-serverless/migrator');
    neonConfig.webSocketConstructor = ws;
    const pool = new Pool({ connectionString: url });
    try {
      await migrate(drizzle({ client: pool }), { migrationsFolder: MIGRATIONS_FOLDER });
    } finally {
      await pool.end();
    }
  } else {
    const { default: postgres } = await import('postgres');
    const { drizzle } = await import('drizzle-orm/postgres-js');
    const { migrate } = await import('drizzle-orm/postgres-js/migrator');
    const sql = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await migrate(drizzle({ client: sql }), { migrationsFolder: MIGRATIONS_FOLDER });
    } finally {
      await sql.end();
    }
  }
  console.log(`[migrate] applied migrations in ${Date.now() - started}ms`);
}

main().catch((err: unknown) => {
  console.error('[migrate] failed:', err);
  process.exit(1);
});
