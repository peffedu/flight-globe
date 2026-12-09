import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, dbReadonly, withTx } from '@/server/db/client';
import * as s from '@/server/db/schema';
import { make } from './factories';
import { createTestDb, type TestDb } from './harness';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb({ inject: true });
});
afterAll(async () => {
  await t.close();
});

describe('client', () => {
  it('set_db_for_tests_routes_db_and_readonly', async () => {
    const user = make.user();
    await db.insert(s.users).values(user);
    const rows = await dbReadonly.select().from(s.users).where(eq(s.users.id, user.id));
    expect(rows).toHaveLength(1);
  });

  it('with_tx_commits_and_rolls_back', async () => {
    const kept = make.user();
    await withTx(async (tx) => {
      await tx.insert(s.users).values(kept);
      await tx.execute(sql`select 1 from users where id = ${kept.id} for update`);
    });
    const dropped = make.user();
    await expect(
      withTx(async (tx) => {
        await tx.insert(s.users).values(dropped);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await db.select().from(s.users).where(eq(s.users.id, kept.id))).toHaveLength(1);
    expect(await db.select().from(s.users).where(eq(s.users.id, dropped.id))).toHaveLength(0);
  });
});
