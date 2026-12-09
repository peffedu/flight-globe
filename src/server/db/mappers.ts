import 'server-only';
import {
  type Booking,
  BookingRefSchema,
  type FlightLeg,
  type Provenance,
  RefundInfoSchema,
} from '@/domain/flight';
import type {
  BookingRow,
  FlightLegRow,
  NewBookingRow,
  NewFlightLegRow,
  NewProvenanceRow,
  ProvenanceRow,
} from './schema';

/**
 * Row <-> domain mappers (T2). Money/Points flatten to columns, `refs`/`refund` pass through the
 * zod schemas from `flight.ts`, timestamps <-> ISO strings, leg local times
 * `"2026-03-03 00:45:00"` <-> `"2026-03-03T00:45"`. Every D1/D2 field is carried.
 */

const BookingRefsSchema = BookingRefSchema.array();
const DOMAIN_LOCAL = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/;
const DB_LOCAL = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/;

/** Keeps only keys whose value is not undefined/null (exactOptionalPropertyTypes-friendly). */
function present<T extends object>(obj: { [K in keyof T]: T[K] | null | undefined }): Partial<T> {
  const out: Partial<T> = {};
  for (const key of Object.keys(obj) as (keyof T)[]) {
    const v = obj[key];
    if (v !== undefined && v !== null) out[key] = v;
  }
  return out;
}

const toIso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const toDate = (s: string | null | undefined): Date | null => (s ? new Date(s) : null);

/** `"2026-03-03 00:45:00"` (DB, timestamp without time zone) -> `"2026-03-03T00:45"`. */
export function dbLocalToDomain(value: string): string {
  const m = DB_LOCAL.exec(value);
  if (!m) throw new RangeError(`unexpected local timestamp ${JSON.stringify(value)}`);
  return `${m[1]}T${m[2]}`;
}

/** `"2026-03-03T00:45"` -> `"2026-03-03 00:45:00"`. */
export function domainLocalToDb(value: string): string {
  const m = DOMAIN_LOCAL.exec(value);
  if (!m) throw new RangeError(`expected "YYYY-MM-DDTHH:mm", got ${JSON.stringify(value)}`);
  return `${m[1]} ${m[2]}:00`;
}

/** Offset (ms) of `zone` at instant `utcMs`: local wall time minus UTC. */
function zoneOffsetMs(utcMs: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/**
 * Wall-clock `"YYYY-MM-DDTHH:mm"` in IANA `zone` -> UTC instant. Nonexistent DST-gap times map
 * forward by the gap; ambiguous fall-back times take the earlier instant.
 */
export function localToUtc(local: string, zone: string): Date {
  const m = DOMAIN_LOCAL.exec(local);
  if (!m) throw new RangeError(`expected "YYYY-MM-DDTHH:mm", got ${JSON.stringify(local)}`);
  const naive = Date.parse(`${m[1]}T${m[2]}:00Z`);
  const first = naive - zoneOffsetMs(naive, zone);
  const second = naive - zoneOffsetMs(first, zone);
  return new Date(Math.min(first, second));
}

export function rowToBooking(row: BookingRow): Booking {
  const cash =
    row.cashAmountMinor !== null && row.cashCurrency !== null
      ? { amountMinor: row.cashAmountMinor, currency: row.cashCurrency.trim() }
      : undefined;
  const points =
    row.pointsProgram !== null || row.pointsAmount !== null
      ? {
          amount: row.pointsAmount,
          program: row.pointsProgram ?? '',
          ...present({ perPassenger: row.pointsPerPassenger }),
        }
      : undefined;
  return {
    id: row.id,
    userId: row.userId,
    confirmation: row.confirmation,
    confirmationScope: row.confirmationScope,
    bookedVia: row.bookedVia,
    payment: row.payment,
    refs: BookingRefsSchema.parse(row.refs),
    userEdited: row.userEdited,
    editedFields: row.editedFields,
    deletedAt: toIso(row.deletedAt),
    ...present({
      bookedOn: row.bookedOn,
      bookedOnBefore: row.bookedOnBefore,
      cash,
      cashScope: row.cashScope,
      cashPassengerName: row.cashPassengerName,
      points,
      pointsNote: row.pointsNote,
      refund: row.refund === null ? undefined : RefundInfoSchema.parse(row.refund),
      replacedByBookingId: row.replacedByBookingId,
      notes: row.notes,
    }),
  };
}

export function bookingToRow(b: Booking): NewBookingRow {
  return {
    id: b.id,
    userId: b.userId,
    confirmation: b.confirmation.toUpperCase(),
    confirmationScope: b.confirmationScope,
    bookedVia: b.bookedVia,
    bookedOn: b.bookedOn ?? null,
    bookedOnBefore: b.bookedOnBefore ?? null,
    payment: b.payment,
    cashAmountMinor: b.cash?.amountMinor ?? null,
    cashCurrency: b.cash?.currency ?? null,
    cashScope: b.cashScope ?? null,
    cashPassengerName: b.cashPassengerName ?? null,
    pointsAmount: b.points?.amount ?? null,
    pointsProgram: b.points?.program ?? null,
    pointsPerPassenger: b.points?.perPassenger ?? null,
    pointsNote: b.pointsNote ?? null,
    refs: BookingRefsSchema.parse(b.refs),
    refund: b.refund === undefined ? null : RefundInfoSchema.parse(b.refund),
    replacedByBookingId: b.replacedByBookingId ?? null,
    notes: b.notes ?? null,
    userEdited: b.userEdited,
    editedFields: b.editedFields,
    deletedAt: toDate(b.deletedAt),
  };
}

export function rowToProvenance(row: ProvenanceRow): Provenance {
  return {
    sourceMessageId: row.sourceMessageId,
    kind: row.kind,
    observedAt: row.observedAt.toISOString(),
    ...present({ tier: row.tier, fields: row.fields.length > 0 ? row.fields : undefined }),
  };
}

export function provenanceToRow(
  userId: string,
  flightLegId: string,
  p: Provenance,
): NewProvenanceRow {
  return {
    userId,
    flightLegId,
    sourceMessageId: p.sourceMessageId,
    kind: p.kind,
    tier: p.tier ?? null,
    observedAt: new Date(p.observedAt),
    fields: p.fields ?? [],
  };
}

export function rowToFlightLeg(row: FlightLegRow, provenance: ProvenanceRow[]): FlightLeg {
  return {
    id: row.id,
    bookingId: row.bookingId,
    flightNumber: row.flightNumber,
    marketingCarrier: row.marketingCarrier,
    airlineLabel: row.airlineLabel,
    origin: row.origin,
    destination: row.destination,
    departLocal: dbLocalToDomain(row.departLocal),
    departTimeKnown: row.departTimeKnown,
    status: row.status,
    userOnBoard: row.userOnBoard,
    provenance: provenance
      .filter((p) => p.flightLegId === row.id)
      .map(rowToProvenance)
      .sort((a, b) => a.observedAt.localeCompare(b.observedAt)),
    userEdited: row.userEdited,
    editedFields: row.editedFields,
    deletedAt: toIso(row.deletedAt),
    ...present({
      operatingCarrier: row.operatingCarrier,
      arriveLocal: row.arriveLocal === null ? undefined : dbLocalToDomain(row.arriveLocal),
      cabin: row.cabin,
      fareClass: row.fareClass,
      seats: row.seats,
      cancelledOn: row.cancelledOn,
      passengerCount: row.passengerCount,
      passengerNames: row.passengerNames,
      notes: row.notes,
    }),
  };
}

/**
 * `tz(iata)` returns the airport's IANA zone (T4 `tzOf`); unknown airports leave `depart_utc` /
 * `arrive_utc` null and the row is still stored. `userId` is not on FlightLeg, so it is passed in.
 * Provenance rows are written separately (`provenanceToRow`).
 */
export function flightLegToRow(
  leg: FlightLeg,
  tz: (iata: string) => string | undefined,
  userId: string,
): NewFlightLegRow {
  const originTz = tz(leg.origin);
  const destTz = tz(leg.destination);
  return {
    id: leg.id,
    userId,
    bookingId: leg.bookingId,
    flightNumber: leg.flightNumber,
    marketingCarrier: leg.marketingCarrier,
    operatingCarrier: leg.operatingCarrier ?? null,
    airlineLabel: leg.airlineLabel,
    origin: leg.origin,
    destination: leg.destination,
    departLocal: domainLocalToDb(leg.departLocal),
    departTimeKnown: leg.departTimeKnown,
    arriveLocal: leg.arriveLocal === undefined ? null : domainLocalToDb(leg.arriveLocal),
    departUtc: originTz ? localToUtc(leg.departLocal, originTz) : null,
    arriveUtc: destTz && leg.arriveLocal ? localToUtc(leg.arriveLocal, destTz) : null,
    cabin: leg.cabin ?? null,
    fareClass: leg.fareClass ?? null,
    seats: leg.seats ?? null,
    status: leg.status,
    cancelledOn: leg.cancelledOn ?? null,
    passengerCount: leg.passengerCount ?? null,
    passengerNames: leg.passengerNames ?? null,
    userOnBoard: leg.userOnBoard,
    notes: leg.notes ?? null,
    userEdited: leg.userEdited,
    editedFields: leg.editedFields,
    deletedAt: toDate(leg.deletedAt),
  };
}
