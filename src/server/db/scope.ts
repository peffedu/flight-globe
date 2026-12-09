import 'server-only';
import { and, eq, isNull, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { bookings, flightLegs } from './schema';

/**
 * Every query on a user-owned table filters on `user_id = $session.userId` (T2 conventions).
 *
 *   const where = scoped(userId);
 *   db.select().from(emailSources).where(where(emailSources, eq(emailSources.status, 'active')));
 */
export function scoped(userId: string) {
  return (table: { userId: AnyPgColumn }, ...extra: (SQL | undefined)[]): SQL =>
    and(eq(table.userId, userId), ...extra)!;
}

/** Live (non-tombstoned, D6) legs of a user. T9 reads tombstones too, so it uses `scoped`. */
export function liveLegs(userId: string, ...extra: (SQL | undefined)[]): SQL {
  return and(eq(flightLegs.userId, userId), isNull(flightLegs.deletedAt), ...extra)!;
}

/** Live (non-tombstoned, D6) bookings of a user. */
export function liveBookings(userId: string, ...extra: (SQL | undefined)[]): SQL {
  return and(eq(bookings.userId, userId), isNull(bookings.deletedAt), ...extra)!;
}
