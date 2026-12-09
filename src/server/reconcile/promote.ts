import 'server-only';

/**
 * STUB until T9 lands (D7). T9 replaces this body: `update flight_legs set status='taken' where
 * status='upcoming' and deleted_at is null and depart_utc < now` across all users (origin tz),
 * idempotent, skipping tombstones. Signature per T9:
 * `promoteDepartedLegs(now: Date, db = defaultDb): Promise<{ promoted: number; skippedNoTz: number }>`.
 */
export function promoteDepartedLegs(
  _now: Date,
): Promise<{ promoted: number; skippedNoTz: number }> {
  return Promise.resolve({ promoted: 0, skippedNoTz: 0 });
}
