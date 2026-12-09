import { describe, expect, it } from 'vitest';
import type { Booking, FlightLeg } from '@/domain/flight';
import {
  bookingToRow,
  dbLocalToDomain,
  domainLocalToDb,
  flightLegToRow,
  localToUtc,
  provenanceToRow,
  rowToBooking,
  rowToFlightLeg,
} from './mappers';
import type { BookingRow, FlightLegRow, ProvenanceRow } from './schema';

const TZ: Record<string, string> = {
  HND: 'Asia/Tokyo',
  LAX: 'America/Los_Angeles',
  JFK: 'America/New_York',
  CDG: 'Europe/Paris',
};
const tz = (iata: string) => TZ[iata];
const now = new Date('2026-01-01T00:00:00Z');

/** What the DB hands back for an inserted leg row (defaults + generated column filled in). */
function asLegRow(row: ReturnType<typeof flightLegToRow>): FlightLegRow {
  return {
    ...row,
    id: row.id!,
    departDate: row.departLocal.slice(0, 10),
    operatingCarrier: row.operatingCarrier ?? null,
    airlineLabel: row.airlineLabel ?? null,
    departTimeKnown: row.departTimeKnown ?? true,
    arriveLocal: row.arriveLocal ?? null,
    departUtc: row.departUtc ?? null,
    arriveUtc: row.arriveUtc ?? null,
    cabin: row.cabin ?? null,
    fareClass: row.fareClass ?? null,
    seats: row.seats ?? null,
    cancelledOn: row.cancelledOn ?? null,
    passengerCount: row.passengerCount ?? null,
    passengerNames: row.passengerNames ?? null,
    userOnBoard: row.userOnBoard ?? 'unknown',
    notes: row.notes ?? null,
    userEdited: row.userEdited ?? false,
    editedFields: row.editedFields ?? [],
    deletedAt: row.deletedAt ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

function asBookingRow(row: ReturnType<typeof bookingToRow>): BookingRow {
  return {
    id: row.id!,
    userId: row.userId,
    confirmation: row.confirmation,
    confirmationScope: row.confirmationScope ?? '',
    bookedVia: row.bookedVia,
    bookedOn: row.bookedOn ?? null,
    bookedOnBefore: row.bookedOnBefore ?? null,
    payment: row.payment,
    cashAmountMinor: row.cashAmountMinor ?? null,
    cashCurrency: row.cashCurrency ?? null,
    cashScope: row.cashScope ?? null,
    cashPassengerName: row.cashPassengerName ?? null,
    pointsAmount: row.pointsAmount ?? null,
    pointsProgram: row.pointsProgram ?? null,
    pointsPerPassenger: row.pointsPerPassenger ?? null,
    pointsNote: row.pointsNote ?? null,
    refs: row.refs ?? [],
    refund: row.refund ?? null,
    replacedByBookingId: row.replacedByBookingId ?? null,
    notes: row.notes ?? null,
    userEdited: row.userEdited ?? false,
    editedFields: row.editedFields ?? [],
    deletedAt: row.deletedAt ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

const baseLeg: FlightLeg = {
  id: '11111111-1111-4111-8111-111111111111',
  bookingId: '22222222-2222-4222-8222-222222222222',
  flightNumber: 'DL7',
  marketingCarrier: 'Delta',
  airlineLabel: null,
  origin: 'HND',
  destination: 'LAX',
  departLocal: '2026-03-03T00:45',
  departTimeKnown: true,
  arriveLocal: '2026-03-02T18:30', // dateline: arrives "before" it departs
  status: 'upcoming',
  userOnBoard: 'unknown',
  provenance: [],
  userEdited: false,
  editedFields: [],
  deletedAt: null,
};

describe('local times', () => {
  it('format conversion', () => {
    expect(domainLocalToDb('2026-03-03T00:45')).toBe('2026-03-03 00:45:00');
    expect(dbLocalToDomain('2026-03-03 00:45:00')).toBe('2026-03-03T00:45');
    expect(dbLocalToDomain('2026-03-03T00:45:00.000')).toBe('2026-03-03T00:45');
    expect(() => domainLocalToDb('2026-03-03 00:45')).toThrow(RangeError);
    expect(() => dbLocalToDomain('nope')).toThrow(RangeError);
    expect(() => localToUtc('3/3/2026', 'UTC')).toThrow(RangeError);
  });

  it('local_to_utc_handles_zones_and_dst', () => {
    expect(localToUtc('2026-03-03T00:45', 'Asia/Tokyo').toISOString()).toBe(
      '2026-03-02T15:45:00.000Z',
    );
    expect(localToUtc('2026-07-01T08:00', 'America/Los_Angeles').toISOString()).toBe(
      '2026-07-01T15:00:00.000Z',
    );
    expect(localToUtc('2026-01-01T08:00', 'America/Los_Angeles').toISOString()).toBe(
      '2026-01-01T16:00:00.000Z',
    );
    // Fall-back ambiguity takes the earlier instant (PDT).
    expect(localToUtc('2026-11-01T01:30', 'America/Los_Angeles').toISOString()).toBe(
      '2026-11-01T08:30:00.000Z',
    );
  });
});

describe('leg mappers', () => {
  it('leg_roundtrip_local_times', () => {
    const row = flightLegToRow(baseLeg, tz, 'user-a');
    expect(row.departLocal).toBe('2026-03-03 00:45:00');
    expect(row.arriveLocal).toBe('2026-03-02 18:30:00');
    expect(row.departUtc?.toISOString()).toBe('2026-03-02T15:45:00.000Z');
    expect(row.arriveUtc?.toISOString()).toBe('2026-03-03T02:30:00.000Z');
    expect(row.userId).toBe('user-a');
    expect(rowToFlightLeg(asLegRow(row), [])).toEqual(baseLeg);
  });

  it('leg_unknown_airport_leaves_utc_null', () => {
    const { arriveLocal: _arrive, ...noArrive } = baseLeg;
    const row = flightLegToRow({ ...noArrive, origin: 'ZZZ' }, tz, 'u');
    expect(row.departUtc).toBeNull();
    expect(row.arriveUtc).toBeNull();
    expect(row.arriveLocal).toBeNull();
  });

  it('leg_roundtrip_new_fields', () => {
    const leg: FlightLeg = {
      ...baseLeg,
      origin: 'JFK',
      destination: 'CDG',
      flightNumber: 'AF8739',
      operatingCarrier: 'Air France',
      airlineLabel: 'Delta',
      departLocal: '2026-05-01T12:00',
      departTimeKnown: false,
      arriveLocal: '2026-05-02T01:30',
      cabin: 'Main',
      fareClass: 'K',
      seats: ['31A', '31B'],
      status: 'cancelled',
      cancelledOn: '2026-04-20',
      passengerCount: 2,
      passengerNames: ['QUILL/AVERY MR', 'Rowan Quill'],
      userOnBoard: 'yes',
      notes: 'synthetic',
      userEdited: true,
      editedFields: ['cabin', 'userOnBoard'],
      deletedAt: '2026-04-21T10:00:00.000Z',
      provenance: [
        {
          sourceMessageId: 'm2',
          kind: 'cancellation',
          observedAt: '2026-04-20T09:00:00.000Z',
          tier: 1,
        },
        {
          sourceMessageId: 'm1',
          kind: 'receipt',
          observedAt: '2026-01-10T09:00:00.000Z',
          fields: ['cabin'],
        },
      ],
    };
    const row = flightLegToRow(leg, tz, 'user-a');
    const prov = leg.provenance.map((p): ProvenanceRow => ({
      ...provenanceToRow('user-a', leg.id, p),
      tier: p.tier ?? null,
      fields: p.fields ?? [],
      createdAt: now,
    }));
    prov.push({ ...prov[0]!, flightLegId: 'another-leg' });
    const back = rowToFlightLeg(asLegRow(row), prov);
    expect(back).toEqual({ ...leg, provenance: [leg.provenance[1], leg.provenance[0]] });
  });
});

describe('booking mappers', () => {
  const base: Booking = {
    id: '33333333-3333-4333-8333-333333333333',
    userId: 'user-a',
    confirmation: 'QZ4417',
    confirmationScope: '',
    bookedVia: 'Virgin Atlantic',
    payment: 'cash_award',
    refs: [],
    userEdited: false,
    editedFields: [],
    deletedAt: null,
  };

  it('booking_money_points_flatten', () => {
    const b: Booking = {
      ...base,
      bookedOnBefore: '2025-12-08',
      cash: { amountMinor: 1_234_500, currency: 'JPY' },
      cashScope: 'one_passenger',
      cashPassengerName: 'Avery Quill',
      points: { amount: 40_000, program: 'Flying Club', perPassenger: 20_000 },
      replacedByBookingId: '44444444-4444-4444-8444-444444444444',
      notes: 'n',
    };
    const row = bookingToRow({ ...b, confirmation: 'qz4417' });
    expect(row).toMatchObject({
      confirmation: 'QZ4417',
      cashAmountMinor: 1_234_500,
      cashCurrency: 'JPY',
      cashScope: 'one_passenger',
      pointsAmount: 40_000,
      pointsProgram: 'Flying Club',
      pointsPerPassenger: 20_000,
      bookedOn: null,
      bookedOnBefore: '2025-12-08',
    });
    expect(rowToBooking(asBookingRow(row))).toEqual(b);
  });

  it('booking_refs_refund_roundtrip', () => {
    const b: Booking = {
      ...base,
      bookedOn: '2026-01-02',
      refs: [
        { kind: 'airline_pnr', value: 'QZ4417', carrier: 'Air France' },
        { kind: 'ota', value: 'XK2291' },
        { kind: 'ecredit', value: '0062345678901' },
      ],
      refund: {
        cash: [{ amountMinor: 50_000, currency: 'MXN' }],
        ecreditIssued: { amountMinor: 12_000, currency: 'USD' },
        pointsRedeposited: { amount: null, program: 'SkyMiles' },
        requestedOn: '2026-02-01',
        issuedOn: '2026-02-05',
        passengerName: 'Rowan Quill',
        fullTicket: false,
      },
      deletedAt: '2026-03-01T00:00:00.000Z',
    };
    const row = bookingToRow(b);
    expect(row.deletedAt).toEqual(new Date('2026-03-01T00:00:00.000Z'));
    expect(rowToBooking(asBookingRow(row))).toEqual(b);
    expect(() => bookingToRow({ ...b, refs: [{ kind: 'bogus' as 'ota', value: 'x' }] })).toThrow();
  });

  it('points_null_amount_with_note', () => {
    const b: Booking = {
      ...base,
      payment: 'award',
      points: { amount: null, program: 'SkyMiles' },
      pointsNote: 'about 40k',
    };
    const row = bookingToRow(b);
    expect(row.pointsAmount).toBeNull();
    expect(row.pointsNote).toBe('about 40k');
    expect(rowToBooking(asBookingRow(row))).toEqual(b);
    // Amount without a program still maps to a Points value.
    const r2 = asBookingRow({ ...bookingToRow(base), pointsAmount: 500 });
    expect(rowToBooking(r2).points).toEqual({ amount: 500, program: '' });
  });
});
