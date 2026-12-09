import 'server-only';
import { env } from '@/env';

/**
 * Scan tuning read from `env` (D15 names), with the schema defaults applied again here: unit
 * tests run with SKIP_ENV_VALIDATION, where `env` holds raw strings or nothing.
 */
export interface ScanConfig {
  batchSize: number; // SCAN_BATCH_SIZE
  maxMessages: number; // SCAN_MAX_MESSAGES
  lookbackMonths: number; // GMAIL_LOOKBACK_MONTHS
  budgetMicros: number; // min(SCAN_MAX_COST_USD, SCAN_MAX_COST_HARD_CAP_USD) in micro-USD
  hardCapMicros: number; // SCAN_MAX_COST_HARD_CAP_USD in micro-USD
  extendMicros: number; // SCAN_MAX_COST_USD: one "Continue" increment (T16)
  fakeDeps: boolean; // SCAN_FAKE_DEPS=1
  fakeFailRate: number; // FAKE_FAIL_RATE
}

let override: Partial<ScanConfig> | undefined;

function num(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const USD = 1_000_000;

export function scanConfig(): ScanConfig {
  const maxCost = num(env.SCAN_MAX_COST_USD, 2);
  const hardCap = num(env.SCAN_MAX_COST_HARD_CAP_USD, 10);
  return {
    batchSize: num(env.SCAN_BATCH_SIZE, 20),
    maxMessages: num(env.SCAN_MAX_MESSAGES, 3000),
    lookbackMonths: num(env.GMAIL_LOOKBACK_MONTHS, 13),
    budgetMicros: Math.round(Math.min(maxCost, hardCap) * USD),
    hardCapMicros: Math.round(hardCap * USD),
    extendMicros: Math.round(maxCost * USD),
    fakeDeps: String(env.SCAN_FAKE_DEPS) === '1',
    fakeFailRate: num(env.FAKE_FAIL_RATE, 0),
    ...override,
  };
}

/** Tests only. Pass `undefined` to restore env-derived values. */
export function setScanConfigForTests(values: Partial<ScanConfig> | undefined): void {
  override = values;
}
