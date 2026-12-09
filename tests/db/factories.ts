/**
 * Row factories (T2): one valid row per table, synthetic values only (O3: invented names, PNRs,
 * addresses; never real data). Each builder takes overrides; `seedUserGraph` puts one row in
 * every USER_SCOPED_TABLES table for a user, `seedGlobals` one row in every GLOBAL_TABLES table.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '@/server/db/client';
import * as s from '@/server/db/schema';

type Insert<T extends { $inferInsert: unknown }> = T['$inferInsert'];

let seq = 0;
const next = () => (seq += 1);

export const make = {
  user: (o: Partial<Insert<typeof s.users>> = {}) => {
    const n = next();
    return {
      name: `Test Traveler ${n}`,
      email: `traveler${n}@example.test`,
      ...o,
      id: o.id ?? randomUUID(),
    } satisfies Insert<typeof s.users>;
  },
  account: (userId: string, o: Partial<Insert<typeof s.accounts>> = {}) =>
    ({
      userId,
      type: 'oidc',
      provider: 'google',
      providerAccountId: `sub-${next()}`,
      ...o,
    }) satisfies Insert<typeof s.accounts>,
  session: (userId: string, o: Partial<Insert<typeof s.sessions>> = {}) =>
    ({
      sessionToken: `sess-${randomUUID()}`,
      userId,
      expires: new Date('2030-01-01T00:00:00Z'),
      ...o,
    }) satisfies Insert<typeof s.sessions>,
  travelerName: (userId: string, o: Partial<Insert<typeof s.userTravelerNames>> = {}) =>
    ({
      userId,
      display: 'QUILL/AVERY',
      nameNormalized: 'avery quill',
      source: 'google_profile',
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.userTravelerNames>,
  llmCredential: (userId: string, o: Partial<Insert<typeof s.llmCredentials>> = {}) =>
    ({
      userId,
      provider: 'anthropic',
      apiKeyEnc: 'fge1.k2.placeholder',
      keyHint: 'WXYZ',
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.llmCredentials>,
  emailSource: (userId: string, o: Partial<Insert<typeof s.emailSources>> = {}) =>
    ({
      userId,
      provider: 'gmail',
      externalAccountId: `google-sub-${next()}`,
      address: 'avery.quill@example.test',
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.emailSources>,
  scanRun: (userId: string, emailSourceId: string, o: Partial<Insert<typeof s.scanRuns>> = {}) =>
    ({
      userId,
      emailSourceId,
      trigger: 'initial',
      status: 'succeeded',
      windowAfter: new Date('2025-12-08T00:00:00Z'),
      windowBefore: new Date('2026-12-08T00:00:00Z'),
      budgetMicros: 2_000_000,
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.scanRuns>,
  sourceMessage: (
    userId: string,
    emailSourceId: string,
    o: Partial<Insert<typeof s.sourceMessages>> = {},
  ) =>
    ({
      userId,
      emailSourceId,
      provider: 'gmail',
      providerMessageId: `msg-${next()}`,
      internalDate: new Date('2026-01-15T12:00:00Z'),
      senderDomain: 'example-air.test',
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.sourceMessages>,
  booking: (userId: string, o: Partial<Insert<typeof s.bookings>> = {}) =>
    ({
      userId,
      confirmation: `QZ${String(4400 + next()).padStart(4, '0')}`,
      bookedVia: 'Delta',
      payment: 'cash',
      cashAmountMinor: 45_600,
      cashCurrency: 'USD',
      cashScope: 'total',
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.bookings>,
  leg: (userId: string, bookingId: string, o: Partial<Insert<typeof s.flightLegs>> = {}) =>
    ({
      userId,
      bookingId,
      flightNumber: 'DL960',
      marketingCarrier: 'Delta',
      origin: 'LAX',
      destination: 'JFK',
      departLocal: '2026-03-03 08:15:00',
      arriveLocal: '2026-03-03 16:40:00',
      status: 'upcoming',
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.flightLegs>,
  provenance: (
    userId: string,
    flightLegId: string,
    sourceMessageId: string,
    o: Partial<Insert<typeof s.flightLegProvenance>> = {},
  ) =>
    ({
      userId,
      flightLegId,
      sourceMessageId,
      kind: 'receipt',
      observedAt: new Date('2026-01-15T12:00:00Z'),
      ...o,
    }) satisfies Insert<typeof s.flightLegProvenance>,
  conflict: (
    userId: string,
    bookingId: string,
    sourceMessageId: string,
    o: Partial<Insert<typeof s.reconcileConflicts>> = {},
  ) =>
    ({
      userId,
      bookingId,
      sourceMessageId,
      field: 'departLocal',
      current: '2026-03-03T08:15',
      incoming: '2026-03-03T09:00',
      kind: 'schedule_change',
      reason: 'user_edited',
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.reconcileConflicts>,
  llmUsage: (userId: string, o: Partial<Insert<typeof s.llmUsage>> = {}) =>
    ({
      userId,
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      operation: 'extract',
      priceTableVersion: 'test-1',
      inputTokens: 1200,
      outputTokens: 300,
      costMicros: 1_500,
      ok: true,
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.llmUsage>,
  problemReport: (userId: string, o: Partial<Insert<typeof s.problemReports>> = {}) =>
    ({
      userId,
      page: 'globe',
      path: '/globe',
      category: 'wrong_flight',
      message: 'Synthetic report',
      shareConsent: false,
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.problemReports>,
  betaInvite: (o: Partial<Insert<typeof s.betaInvites>> = {}) =>
    ({ email: `invitee${next()}@example.test`, ...o }) satisfies Insert<typeof s.betaInvites>,
  verificationToken: (o: Partial<Insert<typeof s.verificationTokens>> = {}) =>
    ({
      identifier: `vt${next()}@example.test`,
      token: randomUUID(),
      expires: new Date('2030-01-01T00:00:00Z'),
      ...o,
    }) satisfies Insert<typeof s.verificationTokens>,
  waitlistEntry: (o: Partial<Insert<typeof s.waitlistEntries>> = {}) =>
    ({
      email: `wait${next()}@example.test`,
      ipHash: 'f'.repeat(64),
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.waitlistEntries>,
  metricsSnapshot: (o: Partial<Insert<typeof s.betaMetricsSnapshots>> = {}) =>
    ({
      weekStart: new Date(Date.UTC(2026, 0, 5 + 7 * next())).toISOString().slice(0, 10),
      computedAt: new Date('2026-06-08T00:00:00Z'),
      ...o,
      id: o.id ?? randomUUID(),
    }) satisfies Insert<typeof s.betaMetricsSnapshots>,
};

export async function insertUser(db: Db, o: Partial<Insert<typeof s.users>> = {}): Promise<string> {
  const row = make.user(o);
  await db.insert(s.users).values(row);
  return row.id;
}

/** One row in every USER_SCOPED_TABLES table, linked the way the app links them. */
export async function seedUserGraph(db: Db, userId?: string) {
  const uid = userId ?? (await insertUser(db));
  const source = make.emailSource(uid);
  const run = make.scanRun(uid, source.id);
  const msg = make.sourceMessage(uid, source.id, {
    firstSeenScanRunId: run.id,
    lastSeenScanRunId: run.id,
  });
  const booking = make.booking(uid);
  const leg = make.leg(uid, booking.id);
  const credential = make.llmCredential(uid);
  await db.insert(s.accounts).values(make.account(uid));
  await db.insert(s.sessions).values(make.session(uid));
  await db.insert(s.userTravelerNames).values(make.travelerName(uid));
  await db.insert(s.llmCredentials).values(credential);
  await db.insert(s.emailSources).values(source);
  await db.insert(s.scanRuns).values(run);
  await db.insert(s.sourceMessages).values(msg);
  await db.insert(s.bookings).values(booking);
  await db.insert(s.flightLegs).values(leg);
  await db.insert(s.flightLegProvenance).values(make.provenance(uid, leg.id, msg.id));
  await db
    .insert(s.reconcileConflicts)
    .values(make.conflict(uid, booking.id, msg.id, { flightLegId: leg.id }));
  await db.insert(s.llmUsage).values(
    make.llmUsage(uid, {
      scanRunId: run.id,
      sourceMessageId: msg.id,
      llmCredentialId: credential.id,
    }),
  );
  await db
    .insert(s.problemReports)
    .values(make.problemReport(uid, { scanRunId: run.id, flightLegIds: [leg.id] }));
  await db.insert(s.betaInvites).values(make.betaInvite({ userId: uid, status: 'accepted' }));
  return { userId: uid, source, run, msg, booking, leg, credential };
}

/** One row in every GLOBAL_TABLES table (idempotent for the single-row ledger). */
export async function seedGlobals(db: Db): Promise<void> {
  await db.insert(s.verificationTokens).values(make.verificationToken());
  await db.insert(s.betaSlotLedger).values({ id: 1, slotsConsumed: 3 }).onConflictDoNothing();
  await db.insert(s.waitlistEntries).values(make.waitlistEntry());
  await db.insert(s.betaMetricsSnapshots).values(make.metricsSnapshot());
}
