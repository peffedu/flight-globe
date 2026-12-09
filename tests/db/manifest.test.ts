import { count, eq, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as s from '@/server/db/schema';
import { GLOBAL_TABLES, SET_NULL_LINKS, USER_SCOPED_TABLES } from '@/server/db/schema';
import { seedGlobals, seedUserGraph } from './factories';
import { createTestDb, type TestDb } from './harness';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

interface Fk {
  table: string;
  column: string;
  ref: string;
  onDelete: 'cascade' | 'set null' | 'other';
}

/** FKs as Postgres sees them (single-column FKs only; the schema has no composite FKs). */
async function catalogFks(): Promise<Fk[]> {
  const { rows } = await t.client.query<{
    table: string;
    column: string;
    ref: string;
    deltype: string;
    ncols: number;
  }>(`
    select c.conrelid::regclass::text as table, a.attname as column, c.confrelid::regclass::text as ref,
           c.confdeltype as deltype, array_length(c.conkey, 1) as ncols
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.connamespace = 'public'::regnamespace`);
  expect(rows.every((r) => r.ncols === 1)).toBe(true);
  return rows.map((r) => ({
    table: r.table,
    column: r.column,
    ref: r.ref,
    onDelete: r.deltype === 'c' ? 'cascade' : r.deltype === 'n' ? 'set null' : 'other',
  }));
}

const schemaTables = Object.values(s as Record<string, unknown>).filter((v): v is PgTable =>
  is(v, PgTable),
);

describe('table manifest', () => {
  it('every_table_classified', async () => {
    const scoped = USER_SCOPED_TABLES.map((e) => getTableName(e.table));
    const global = GLOBAL_TABLES.map((tb) => getTableName(tb));
    const all = [...scoped, ...global];
    expect(new Set(all).size).toBe(all.length); // exactly one list each
    expect(schemaTables.map((tb) => getTableName(tb)).sort()).toEqual([...all].sort());
    const { rows } = await t.client.query<{ name: string }>(
      "select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
    );
    expect(rows.map((r) => r.name).sort()).toEqual([...all].sort());
    expect(all).toHaveLength(19);
  });

  it('set_null_fks_match_allowlist', async () => {
    const fks = await catalogFks();
    const setNull = fks
      .filter((f) => f.onDelete === 'set null')
      .map((f) => `${f.table}.${f.column}`);
    expect(setNull.sort()).toEqual([...SET_NULL_LINKS].sort());
    expect(fks.filter((f) => f.onDelete === 'other')).toEqual([]); // every other FK cascades
    // No FK to users is set null (D13).
    expect(fks.filter((f) => f.ref === 'users' && f.onDelete !== 'cascade')).toEqual([]);
  });

  it('user_scoped_tables_cascade_from_users', async () => {
    const fks = await catalogFks();
    const cascades = (table: string) =>
      fks.filter((f) => f.table === table && f.onDelete === 'cascade');
    const reaches = (table: string, seen = new Set<string>()): boolean => {
      if (table === 'users') return true;
      if (seen.has(table)) return false;
      seen.add(table);
      return cascades(table).some((f) => reaches(f.ref, seen));
    };
    for (const entry of USER_SCOPED_TABLES) {
      const name = getTableName(entry.table);
      expect(reaches(name), name).toBe(true);
      if (entry.userPath === 'user_id') {
        expect(
          cascades(name).some((f) => f.column === 'user_id' && f.ref === 'users'),
          name,
        ).toBe(true);
        const { rows } = await t.client.query<{ nullable: string }>(
          `select is_nullable as nullable from information_schema.columns where table_name = $1 and column_name = 'user_id'`,
          [name],
        );
        expect(rows[0]?.nullable, name).toBe(entry.nullableUser ? 'YES' : 'NO');
      }
    }
    for (const tb of GLOBAL_TABLES) {
      expect(fks.filter((f) => f.table === getTableName(tb))).toEqual([]);
    }
  });

  it('no_plaintext_secret_columns', async () => {
    const { rows } = await t.client.query<{ table: string; column: string }>(
      "select table_name as table, column_name as column from information_schema.columns where table_schema = 'public'",
    );
    const names = rows.map((r) => `${r.table}.${r.column}`);
    // Never stored anywhere (O2): bodies, subjects, From addresses.
    expect(
      names.filter((n) =>
        /(body|subject|from_address|sender_address|raw_text|html)$/.test(n.split('.')[1]!),
      ),
    ).toEqual([]);
    // Secrets: only envelope columns (`*_enc`), plus Auth.js token columns that a CHECK keeps NULL.
    const secretish = names.filter((n) => /(token|api_key|secret|password)/.test(n.split('.')[1]!));
    expect(
      secretish.filter((n) => !n.endsWith('_enc') && !n.endsWith('_expires_at')).sort(),
    ).toEqual(
      [
        'accounts.access_token',
        'accounts.id_token',
        'accounts.refresh_token',
        'accounts.token_type',
        'sessions.session_token',
        'verification_tokens.token',
        'source_messages.est_tokens',
        'llm_usage.input_tokens',
        'llm_usage.output_tokens',
        'llm_usage.cache_read_tokens',
        'llm_usage.cache_write_tokens',
      ].sort(),
    );
  });
});

describe('deletion', () => {
  it('delete_user_cascades_everything', async () => {
    const a = await seedUserGraph(t.db);
    const b = await seedUserGraph(t.db);
    await seedGlobals(t.db);
    // A pre-accept invite (no user) is untouched by deleting A.
    await t.db.insert(s.betaInvites).values({ email: 'pending@example.test' });

    const countFor = async (userId: string) => {
      const out: Record<string, number> = {};
      for (const entry of USER_SCOPED_TABLES) {
        const col =
          entry.userPath === 'id' ? s.users.id : (entry.table as typeof s.accounts).userId;
        const [row] = await t.db.select({ n: count() }).from(entry.table).where(eq(col, userId));
        out[getTableName(entry.table)] = row?.n ?? -1;
      }
      return out;
    };
    const globalCounts = async () => {
      const out: Record<string, number> = {};
      for (const tb of GLOBAL_TABLES) {
        const [row] = await t.db.select({ n: count() }).from(tb);
        out[getTableName(tb)] = row?.n ?? -1;
      }
      return out;
    };

    const beforeA = await countFor(a.userId);
    expect(Object.values(beforeA).every((n) => n === 1)).toBe(true);
    const beforeB = await countFor(b.userId);
    const globalsBefore = await globalCounts();
    expect(Object.values(globalsBefore).every((n) => n >= 1)).toBe(true);

    await t.db.delete(s.users).where(eq(s.users.id, a.userId));

    expect(Object.values(await countFor(a.userId)).every((n) => n === 0)).toBe(true);
    expect(await countFor(b.userId)).toEqual(beforeB);
    expect(await globalCounts()).toEqual(globalsBefore);
    const pending = await t.db
      .select()
      .from(s.betaInvites)
      .where(eq(s.betaInvites.email, 'pending@example.test'));
    expect(pending).toHaveLength(1);
  });
});
