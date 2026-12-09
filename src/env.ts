/**
 * The single owner of every environment variable the app reads (D15).
 *
 * Import `env` from `@/env`; `process.env` is banned elsewhere by ESLint.
 * A later task that needs a new var adds it here AND to `.env.example` and `.env.ci`
 * in the same PR (tests/env-parity.test.ts enforces this).
 */
import { createEnv } from '@t3-oss/env-nextjs';
import { z } from 'zod';

const base64ByteLength = (s: string): number => {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4 !== 0) return -1;
  const padding = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  return (s.length / 4) * 3 - padding;
};
const b64Key32 = z.string().refine((s) => base64ByteLength(s) === 32, 'must be base64 of 32 bytes');
// "k2:<b64>,k1:<b64>": ids unique, each key base64 of exactly 32 bytes (T2 keyring re-checks).
const keyRing = z
  .string()
  .regex(
    /^k\d+:[A-Za-z0-9+/=]+(,k\d+:[A-Za-z0-9+/=]+)*$/,
    'must look like "k2:<base64>,k1:<base64>"',
  )
  .refine(
    (ring) => ring.split(',').every((entry) => base64ByteLength(entry.split(':')[1] ?? '') === 32),
    'every key must be base64 of 32 bytes',
  )
  .refine((ring) => {
    const ids = ring.split(',').map((entry) => entry.split(':')[0]);
    return new Set(ids).size === ids.length;
  }, 'key ids must be unique');
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

export const serverSchema = {
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // Auth.js v5 (T5)
  AUTH_SECRET: z.string().min(32),
  AUTH_SECRET_1: z.string().min(32).optional(), // previous secret during rotation
  AUTH_URL: z.url().optional(), // only needed off-Vercel
  AUTH_TRUST_HOST: z.enum(['true', 'false']).optional(),
  AUTH_REDIRECT_PROXY_URL: z.url().optional(), // set on prod AND preview (sign-in redirect proxy)
  AUTH_GOOGLE_ID: z.string().min(1),
  AUTH_GOOGLE_SECRET: z.string().min(1),
  // Neon / Drizzle (T2)
  DATABASE_URL: z.url(), // pooled, used by the app at runtime
  DATABASE_URL_UNPOOLED: z.url(), // direct, used by migrations
  DATABASE_URL_READONLY: z.url().optional(), // read-only role for T16 admin metrics
  // Envelope encryption + keyed hashing (T2 scheme, D15)
  ENCRYPTION_KEYS: keyRing, // all KEKs, active + decrypt-only
  ENCRYPTION_ACTIVE_KEY_ID: z.string().regex(/^k\d+$/), // must be an id in ENCRYPTION_KEYS
  CONTENT_HASH_KEY: b64Key32, // HMAC key for T7 dedup hashes
  // Gmail (T5/T7)
  GOOGLE_OAUTH_TESTING_MODE: bool.default(true), // 7-day refresh-token expiry handling
  GMAIL_LOOKBACK_MONTHS: z.coerce.number().int().min(1).max(60).default(13), // scan window (D20)
  // Inngest (T3)
  INNGEST_EVENT_KEY: z.string().min(1).optional(), // required in prod/preview, absent in dev
  INNGEST_SIGNING_KEY: z.string().min(1).optional(),
  INNGEST_SIGNING_KEY_FALLBACK: z.string().optional(),
  INNGEST_DEV: z.string().optional(), // "1" locally -> dev server
  // LLM defaults (T6/T8): model is config, not code
  LLM_ANTHROPIC_MODEL: z.string().default('claude-sonnet-5-5'),
  LLM_ANTHROPIC_FAST_MODEL: z.string().default('claude-haiku-5-5'),
  LLM_OPENAI_MODEL: z.string().min(1), // no default: picked at T6 time
  LLM_OPENAI_FAST_MODEL: z.string().min(1),
  EVAL_ANTHROPIC_API_KEY: z.string().optional(), // owner key for T8/T9 eval harness only
  // Scan tuning (T3/T7)
  SCAN_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
  SCAN_MAX_MESSAGES: z.coerce.number().int().min(1).default(3000),
  SCAN_FAKE_DEPS: z.enum(['0', '1']).default('0'), // '1' on previews (A11); rejected in production
  FAKE_FAIL_RATE: z.coerce.number().min(0).max(1).default(0),
  SCAN_MAX_COST_USD: z.coerce.number().positive().default(2), // T16 per-scan budget
  SCAN_MAX_COST_HARD_CAP_USD: z.coerce.number().positive().default(10), // T16 ceiling for Continue
  REFERENCE_CSV_PATH: z.string().optional(), // dev/CI only: real reference CSV, gitignored (O3)
  // Email (T16 sendEmail, shared by T17/T18)
  RESEND_API_KEY: z.string().min(1).optional(), // required in production (assertDeployEnv)
  EMAIL_FROM: z.string().min(3).default('Flight Globe <noreply@localhost>'),
  OWNER_NOTIFY_EMAIL: z.email().optional(),
  // Ops, admin and beta (T16/T18)
  ADMIN_EMAILS: z
    .string()
    .default('')
    .transform((s) =>
      s
        .split(',')
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean),
    ),
  BETA_GATE: bool.default(true), // invite-only sign-in (T18)
  WAITLIST_SALT: z.string().min(16), // waitlist ip_hash (T18)
  SENTRY_DSN: z.url().optional(), // T16
  // Vercel-provided (read-only)
  VERCEL_ENV: z.enum(['production', 'preview', 'development']).optional(),
  VERCEL_GIT_COMMIT_SHA: z.string().optional(),
};

export const clientSchema = {
  NEXT_PUBLIC_APP_URL: z.url(),
  NEXT_PUBLIC_TEXTURE_BASE: z.string().default('/textures'), // T11
};

type RawEnv = Record<string, string | undefined>;

/** Ids in an `ENCRYPTION_KEYS` ring, e.g. "k2:...,k1:..." -> ["k2", "k1"]. */
export function keyRingIds(ring: string): string[] {
  return ring
    .split(',')
    .map((entry) => entry.split(':')[0]?.trim() ?? '')
    .filter(Boolean);
}

const fullSchema = z.object({ ...serverSchema, ...clientSchema }).superRefine((e, ctx) => {
  if (!keyRingIds(e.ENCRYPTION_KEYS).includes(e.ENCRYPTION_ACTIVE_KEY_ID)) {
    ctx.addIssue({
      code: 'custom',
      path: ['ENCRYPTION_ACTIVE_KEY_ID'],
      message: `ENCRYPTION_ACTIVE_KEY_ID "${e.ENCRYPTION_ACTIVE_KEY_ID}" is not an id in ENCRYPTION_KEYS`,
    });
  }
});

export type Env = z.infer<typeof fullSchema>;

const emptyToUndefined = (raw: RawEnv): RawEnv =>
  Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v === '' ? undefined : v]));

/**
 * Pure parser used by tests and by `assertDeployEnv`. Same schema as `env`, plus the
 * cross-field checks (active key id in ring). Throws a readable error listing every bad var.
 */
export function parseEnv(raw: RawEnv): Env {
  const result = fullSchema.safeParse(emptyToUndefined(raw));
  if (!result.success) {
    const lines = result.error.issues.map((i) => `  ${i.path.join('.') || '(env)'}: ${i.message}`);
    throw new Error(`Invalid environment variables:\n${lines.join('\n')}`);
  }
  return result.data;
}

/**
 * Deploy-environment rules (VERCEL_ENV = production | preview). Returns a list of problems,
 * empty when the env is fine. Local dev / CI (no VERCEL_ENV or "development") has no extra rules.
 */
export function deployEnvProblems(raw: RawEnv): string[] {
  const e = emptyToUndefined(raw);
  const target = e.VERCEL_ENV;
  if (target !== 'production' && target !== 'preview') return [];
  const problems: string[] = [];
  if (!e.INNGEST_EVENT_KEY) problems.push('INNGEST_EVENT_KEY is required on Vercel deploys');
  if (!e.INNGEST_SIGNING_KEY) problems.push('INNGEST_SIGNING_KEY is required on Vercel deploys');
  if (e.INNGEST_DEV) problems.push('INNGEST_DEV must be unset on Vercel deploys');
  if (e.ENCRYPTION_KEYS && e.ENCRYPTION_ACTIVE_KEY_ID) {
    if (!keyRingIds(e.ENCRYPTION_KEYS).includes(e.ENCRYPTION_ACTIVE_KEY_ID)) {
      problems.push('ENCRYPTION_ACTIVE_KEY_ID must be an id in ENCRYPTION_KEYS');
    }
  }
  if (target === 'production') {
    if (e.SCAN_FAKE_DEPS === '1') problems.push('SCAN_FAKE_DEPS=1 is not allowed in production');
    if (!e.RESEND_API_KEY) problems.push('RESEND_API_KEY is required in production');
  }
  if (target === 'preview') {
    if (!e.AUTH_REDIRECT_PROXY_URL) {
      problems.push('AUTH_REDIRECT_PROXY_URL is required on previews (sign-in via prod proxy)');
    }
    // A11: Connect Gmail is disabled on previews, so scans there must run on fake deps.
    if (e.SCAN_FAKE_DEPS !== '1') problems.push('SCAN_FAKE_DEPS must be "1" on previews (A11)');
  }
  return problems;
}

/** Called from next.config.ts so a misconfigured Vercel deploy fails at build time. */
export function assertDeployEnv(raw: RawEnv = process.env): void {
  if (raw.SKIP_ENV_VALIDATION) return;
  const problems = deployEnvProblems(raw);
  if (problems.length > 0) {
    throw new Error(`Invalid deploy environment (${raw.VERCEL_ENV}):\n  ${problems.join('\n  ')}`);
  }
}

/**
 * NEXT_PUBLIC_APP_URL, falling back to the branch URL Vercel injects on previews (set by hand on
 * production to the prod domain).
 */
export function appUrlFallback(raw: RawEnv = process.env): string | undefined {
  if (raw.NEXT_PUBLIC_APP_URL) return raw.NEXT_PUBLIC_APP_URL;
  const host = raw.VERCEL_BRANCH_URL || raw.VERCEL_URL;
  return host ? `https://${host}` : undefined;
}

const skipValidation = !!process.env.SKIP_ENV_VALIDATION;

export const env = createEnv({
  server: serverSchema,
  client: clientSchema,
  experimental__runtimeEnv: {
    NEXT_PUBLIC_APP_URL:
      typeof window === 'undefined' ? appUrlFallback() : process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_TEXTURE_BASE: process.env.NEXT_PUBLIC_TEXTURE_BASE,
  },
  skipValidation,
  emptyStringAsUndefined: true,
});

// Cross-field check createEnv cannot express; server only (the ring is not exposed to the client).
if (!skipValidation && typeof window === 'undefined') {
  const ring = process.env.ENCRYPTION_KEYS;
  const active = process.env.ENCRYPTION_ACTIVE_KEY_ID;
  if (ring && active && !keyRingIds(ring).includes(active)) {
    throw new Error(
      `Invalid environment variables:\n  ENCRYPTION_ACTIVE_KEY_ID "${active}" is not an id in ENCRYPTION_KEYS`,
    );
  }
}

/**
 * Connect Gmail (T5) is disabled on Vercel previews (A11, T1 edge case): Google only redirects to
 * the registered localhost/prod `/api/gmail/callback` URIs, and the Auth.js redirect proxy does
 * not cover that custom route. Previews run scans on fake deps (`SCAN_FAKE_DEPS=1`) instead.
 */
export function isGmailConnectEnabled(vercelEnv: Env['VERCEL_ENV'] = env.VERCEL_ENV): boolean {
  return vercelEnv !== 'preview';
}
