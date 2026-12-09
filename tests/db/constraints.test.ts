import { and, eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as s from '@/server/db/schema';
import { liveBookings, liveLegs, scoped } from '@/server/db/scope';
import { insertUser, make } from './factories';
import { createTestDb, MIGRATIONS_FOLDER, pgErrorCode, type TestDb } from './harness';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

async function userWithSource() {
  const userId = await insertUser(t.db);
  const source = make.emailSource(userId);
  await t.db.insert(s.emailSources).values(source);
  return { userId, sourceId: source.id };
}

async function userWithBooking() {
  const userId = await insertUser(t.db);
  const booking = make.booking(userId);
  await t.db.insert(s.bookings).values(booking);
  return { userId, bookingId: booking.id };
}

describe('migrations', () => {
  it('migrations_apply_clean', async () => {
    const { rows } = await t.client.query<{ n: number }>(
      "select count(*)::int as n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
    );
    expect(rows[0]?.n).toBe(19);
    const ext = await t.client.query("select 1 from pg_extension where extname = 'citext'");
    expect(ext.rows).toHaveLength(1);
    // Re-applying is a no-op.
    await migrate(drizzle({ client: t.client }), { migrationsFolder: MIGRATIONS_FOLDER });
    const applied = await t.client.query<{ n: number }>(
      'select count(*)::int as n from drizzle.__drizzle_migrations',
    );
    expect(applied.rows[0]?.n).toBeGreaterThanOrEqual(1);
  });
});

describe('constraints', () => {
  it('accounts_rejects_plaintext_tokens', async () => {
    const userId = await insertUser(t.db);
    for (const token of ['access_token', 'refresh_token', 'id_token'] as const) {
      expect(
        await pgErrorCode(
          t.db.insert(s.accounts).values(make.account(userId, { [token]: 'ya29.x' })),
        ),
        token,
      ).toBe('23514');
    }
    expect(await pgErrorCode(t.db.insert(s.accounts).values(make.account(userId)))).toBeUndefined();
  });

  it('source_message_unique_per_source', async () => {
    const { userId, sourceId } = await userWithSource();
    const other = make.emailSource(userId, { provider: 'csv', externalAccountId: 'csv' });
    await t.db.insert(s.emailSources).values(other);
    const run1 = make.scanRun(userId, sourceId);
    const run2 = make.scanRun(userId, sourceId);
    await t.db.insert(s.scanRuns).values([run1, run2]);
    const msg = make.sourceMessage(userId, sourceId, {
      providerMessageId: 'gm-1',
      firstSeenScanRunId: run1.id,
      lastSeenScanRunId: run1.id,
    });
    await t.db.insert(s.sourceMessages).values(msg);
    const dup = make.sourceMessage(userId, sourceId, { providerMessageId: 'gm-1' });
    expect(await pgErrorCode(t.db.insert(s.sourceMessages).values(dup))).toBe('23505');
    // Same provider id on another source is fine.
    await t.db
      .insert(s.sourceMessages)
      .values(make.sourceMessage(userId, other.id, { providerMessageId: 'gm-1' }));
    // Rescan: upsert bumps last_seen, no new row (T3).
    await t.db
      .insert(s.sourceMessages)
      .values({ ...dup, lastSeenScanRunId: run2.id, firstSeenScanRunId: run2.id })
      .onConflictDoUpdate({
        target: [
          s.sourceMessages.userId,
          s.sourceMessages.emailSourceId,
          s.sourceMessages.providerMessageId,
        ],
        set: { lastSeenScanRunId: run2.id },
      });
    const rows = await t.db
      .select()
      .from(s.sourceMessages)
      .where(scoped(userId)(s.sourceMessages, eq(s.sourceMessages.emailSourceId, sourceId)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: msg.id,
      firstSeenScanRunId: run1.id,
      lastSeenScanRunId: run2.id,
    });
  });

  it('booking_unique_user_confirmation_scope', async () => {
    const { userId } = await userWithBooking();
    await t.db.insert(s.bookings).values(make.booking(userId, { confirmation: 'HQ7R2X' }));
    expect(
      await pgErrorCode(
        t.db.insert(s.bookings).values(make.booking(userId, { confirmation: 'HQ7R2X' })),
      ),
    ).toBe('23505');
    // PNR reuse a year later (A7) gets its own scope.
    await t.db
      .insert(s.bookings)
      .values(make.booking(userId, { confirmation: 'HQ7R2X', confirmationScope: 'r20271104' }));
    // Another user may have the same PNR.
    const other = await insertUser(t.db);
    await t.db.insert(s.bookings).values(make.booking(other, { confirmation: 'HQ7R2X' }));
  });

  it('booking_checks', async () => {
    const { userId } = await userWithBooking();
    expect(
      await pgErrorCode(
        t.db.insert(s.bookings).values(make.booking(userId, { cashCurrency: null })),
      ),
    ).toBe('23514');
    expect(
      await pgErrorCode(
        t.db
          .insert(s.bookings)
          .values(make.booking(userId, { bookedOn: '2026-01-01', bookedOnBefore: '2026-01-05' })),
      ),
    ).toBe('23514');
    const self = make.booking(userId);
    expect(
      await pgErrorCode(t.db.insert(s.bookings).values({ ...self, replacedByBookingId: self.id })),
    ).toBe('23514');
    expect(
      await pgErrorCode(
        t.db.insert(s.bookings).values(make.booking(userId, { refs: sql`'{}'::jsonb` as never })),
      ),
    ).toBe('23514');
  });

  it('leg_unique_booking_flight_date', async () => {
    const { userId, bookingId } = await userWithBooking();
    await t.db.insert(s.flightLegs).values(make.leg(userId, bookingId));
    expect(
      await pgErrorCode(
        t.db
          .insert(s.flightLegs)
          .values(make.leg(userId, bookingId, { departLocal: '2026-03-03 21:00:00' })),
      ),
    ).toBe('23505');
    await t.db
      .insert(s.flightLegs)
      .values(make.leg(userId, bookingId, { departLocal: '2026-03-04 08:15:00' }));
    const [row] = await t.db
      .select({ d: s.flightLegs.departDate })
      .from(s.flightLegs)
      .where(eq(s.flightLegs.bookingId, bookingId))
      .orderBy(s.flightLegs.departLocal)
      .limit(1);
    expect(row?.d).toBe('2026-03-03');
  });

  it('leg_checks', async () => {
    const { userId, bookingId } = await userWithBooking();
    const bad = [
      { origin: 'lax' },
      { destination: 'JF1' },
      { destination: 'LAX' },
      { status: 'taken' as const, cancelledOn: '2026-01-01' },
    ];
    for (const o of bad) {
      expect(
        await pgErrorCode(t.db.insert(s.flightLegs).values(make.leg(userId, bookingId, o))),
        JSON.stringify(o),
      ).toBe('23514');
    }
    await t.db
      .insert(s.flightLegs)
      .values(make.leg(userId, bookingId, { status: 'cancelled', cancelledOn: '2026-01-01' }));
  });

  it('tombstone_keeps_unique_key', async () => {
    const { userId, bookingId } = await userWithBooking();
    const leg = make.leg(userId, bookingId);
    await t.db.insert(s.flightLegs).values(leg);
    await t.db
      .update(s.flightLegs)
      .set({ deletedAt: new Date() })
      .where(eq(s.flightLegs.id, leg.id));
    await t.db
      .update(s.bookings)
      .set({ deletedAt: new Date() })
      .where(eq(s.bookings.id, bookingId));
    // A rescan that sees the leg again hits the tombstone's key instead of resurrecting it.
    expect(await pgErrorCode(t.db.insert(s.flightLegs).values(make.leg(userId, bookingId)))).toBe(
      '23505',
    );
    expect(await t.db.select().from(s.flightLegs).where(liveLegs(userId))).toHaveLength(0);
    expect(await t.db.select().from(s.bookings).where(liveBookings(userId))).toHaveLength(0);
    expect(await t.db.select().from(s.flightLegs).where(scoped(userId)(s.flightLegs))).toHaveLength(
      1,
    );
  });

  it('unknown_time_requires_noon', async () => {
    const { userId, bookingId } = await userWithBooking();
    expect(
      await pgErrorCode(
        t.db.insert(s.flightLegs).values(make.leg(userId, bookingId, { departTimeKnown: false })),
      ),
    ).toBe('23514');
    await t.db
      .insert(s.flightLegs)
      .values(
        make.leg(userId, bookingId, { departTimeKnown: false, departLocal: '2026-03-03 12:00:00' }),
      );
  });

  it('one_active_scan_per_user', async () => {
    const { userId, sourceId } = await userWithSource();
    const queued = make.scanRun(userId, sourceId, { status: 'queued' });
    await t.db.insert(s.scanRuns).values(queued);
    expect(
      await pgErrorCode(
        t.db.insert(s.scanRuns).values(make.scanRun(userId, sourceId, { status: 'extracting' })),
      ),
    ).toBe('23505');
    // Finished scans do not hold the slot.
    await t.db.insert(s.scanRuns).values(make.scanRun(userId, sourceId, { status: 'succeeded' }));
    await t.db.insert(s.scanRuns).values(make.scanRun(userId, sourceId, { status: 'failed' }));
    // A budget-paused scan keeps the slot.
    await t.db
      .update(s.scanRuns)
      .set({ status: 'paused_budget' })
      .where(eq(s.scanRuns.id, queued.id));
    expect(
      await pgErrorCode(
        t.db.insert(s.scanRuns).values(make.scanRun(userId, sourceId, { status: 'queued' })),
      ),
    ).toBe('23505');
    await t.db.update(s.scanRuns).set({ status: 'cancelled' }).where(eq(s.scanRuns.id, queued.id));
    await t.db.insert(s.scanRuns).values(make.scanRun(userId, sourceId, { status: 'queued' }));
    // Another user is independent.
    const other = await userWithSource();
    await t.db
      .insert(s.scanRuns)
      .values(make.scanRun(other.userId, other.sourceId, { status: 'queued' }));
  });

  it('one_default_llm_credential', async () => {
    const userId = await insertUser(t.db);
    await t.db.insert(s.llmCredentials).values(make.llmCredential(userId, { isDefault: true }));
    expect(
      await pgErrorCode(
        t.db
          .insert(s.llmCredentials)
          .values(make.llmCredential(userId, { provider: 'openai', isDefault: true })),
      ),
    ).toBe('23505');
    expect(
      await pgErrorCode(t.db.insert(s.llmCredentials).values(make.llmCredential(userId))),
    ).toBe('23505'); // unique (user_id, provider)
    await t.db.insert(s.llmCredentials).values(make.llmCredential(userId, { provider: 'openai' }));
  });

  it('traveler_name_unique_per_user', async () => {
    const userId = await insertUser(t.db);
    await t.db.insert(s.userTravelerNames).values(make.travelerName(userId));
    expect(
      await pgErrorCode(
        t.db
          .insert(s.userTravelerNames)
          .values(make.travelerName(userId, { display: 'Avery Quill', source: 'user' })),
      ),
    ).toBe('23505');
    const other = await insertUser(t.db);
    await t.db.insert(s.userTravelerNames).values(make.travelerName(other));
  });

  it('refs_gin_query_finds_alias', async () => {
    const { userId } = await userWithBooking();
    const b = make.booking(userId, {
      confirmation: 'MN4KQ2',
      refs: [
        { kind: 'ota', value: 'XK2291', carrier: 'Expedia' },
        { kind: 'airline_pnr', value: 'MN4KQ2', carrier: 'Delta' },
      ],
    });
    await t.db.insert(s.bookings).values(b);
    const found = await t.db
      .select({ id: s.bookings.id })
      .from(s.bookings)
      .where(
        and(
          eq(s.bookings.userId, userId),
          sql`${s.bookings.refs} @> ${JSON.stringify([{ value: 'XK2291' }])}::jsonb`,
        ),
      );
    expect(found).toEqual([{ id: b.id }]);
    await t.client.exec('set enable_seqscan = off');
    const plan = await t.client.query<{ 'QUERY PLAN': string }>(
      `explain select id from bookings where refs @> '[{"value":"XK2291"}]'::jsonb`,
    );
    await t.client.exec('set enable_seqscan = on');
    expect(plan.rows.map((r) => r['QUERY PLAN']).join('\n')).toContain('bookings_refs_gin_idx');
  });

  it('replaced_by_set_null', async () => {
    const { userId, bookingId } = await userWithBooking();
    const rebooked = make.booking(userId);
    await t.db.insert(s.bookings).values(rebooked);
    await t.db
      .update(s.bookings)
      .set({ replacedByBookingId: rebooked.id })
      .where(eq(s.bookings.id, bookingId));
    await t.db.delete(s.bookings).where(eq(s.bookings.id, rebooked.id));
    const [row] = await t.db.select().from(s.bookings).where(eq(s.bookings.id, bookingId));
    expect(row?.replacedByBookingId).toBeNull();
  });

  it('beta_invites_citext_email', async () => {
    await t.db.insert(s.betaInvites).values(make.betaInvite({ email: 'Case@Example.test' }));
    expect(
      await pgErrorCode(
        t.db.insert(s.betaInvites).values(make.betaInvite({ email: 'case@example.TEST' })),
      ),
    ).toBe('23505');
    expect(await pgErrorCode(t.db.insert(s.betaSlotLedger).values({ id: 2 }))).toBe('23514');
  });

  it('problem_report_message_max_2000', async () => {
    const userId = await insertUser(t.db);
    expect(
      await pgErrorCode(
        t.db
          .insert(s.problemReports)
          .values(make.problemReport(userId, { message: 'x'.repeat(2001) })),
      ),
    ).toBe('23514');
    await t.db
      .insert(s.problemReports)
      .values(make.problemReport(userId, { message: 'x'.repeat(2000) }));
  });

  it('updated_at_set_by_app', async () => {
    const userId = await insertUser(t.db);
    const before = (await t.db.select().from(s.users).where(eq(s.users.id, userId)))[0]!.updatedAt;
    await new Promise((r) => setTimeout(r, 5));
    await t.db
      .update(s.users)
      .set({ timeZone: 'America/Los_Angeles' })
      .where(eq(s.users.id, userId));
    const after = (await t.db.select().from(s.users).where(eq(s.users.id, userId)))[0]!.updatedAt;
    expect(after.getTime()).toBeGreaterThan(before.getTime());
  });
});
