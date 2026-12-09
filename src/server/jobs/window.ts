import 'server-only';
import { scanConfig } from './config';
import type { ScanWindow } from './events';

/**
 * Default scan window (D20): `{ after: now - GMAIL_LOOKBACK_MONTHS months, before: now }` as ISO
 * instants on the email **received** date. T7 turns them into Gmail `after:<epoch>`/`before:<epoch>`.
 * Month arithmetic is in UTC and clamps the day (Mar 31 - 1 month = Feb 28/29).
 */
export function defaultScanWindow(
  now: Date = new Date(),
  months: number = scanConfig().lookbackMonths,
): ScanWindow {
  return { after: subtractMonthsUtc(now, months).toISOString(), before: now.toISOString() };
}

export function subtractMonthsUtc(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() - months;
  const targetYear = y + Math.floor(m / 12);
  const targetMonth = ((m % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const d = new Date(date.getTime());
  d.setUTCFullYear(targetYear, targetMonth, Math.min(date.getUTCDate(), lastDay));
  return d;
}
