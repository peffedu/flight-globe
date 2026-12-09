import { describe, expect, it } from 'vitest';
import { clientSchema, deployEnvProblems, parseEnv, serverSchema } from './env';

const KEY1 = Buffer.alloc(32, 1).toString('base64');
const KEY2 = Buffer.alloc(32, 2).toString('base64');

const validEnv = (): Record<string, string | undefined> => ({
  NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
  AUTH_SECRET: 'x'.repeat(32),
  AUTH_GOOGLE_ID: 'google-id',
  AUTH_GOOGLE_SECRET: 'google-secret',
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  DATABASE_URL_UNPOOLED: 'postgres://u:p@localhost:5432/db',
  ENCRYPTION_KEYS: `k2:${KEY2},k1:${KEY1}`,
  ENCRYPTION_ACTIVE_KEY_ID: 'k2',
  CONTENT_HASH_KEY: KEY1,
  LLM_OPENAI_MODEL: 'openai-model',
  LLM_OPENAI_FAST_MODEL: 'openai-fast-model',
  WAITLIST_SALT: 's'.repeat(16),
});

const deployEnv = (target: 'production' | 'preview', extra: Record<string, string> = {}) => ({
  ...validEnv(),
  VERCEL_ENV: target,
  INNGEST_EVENT_KEY: 'evt',
  INNGEST_SIGNING_KEY: 'sign',
  ...(target === 'production'
    ? { RESEND_API_KEY: 're_123' }
    : { AUTH_REDIRECT_PROXY_URL: 'https://flight-globe.vercel.app/api/auth', SCAN_FAKE_DEPS: '1' }),
  ...extra,
});

describe('src/env.ts', () => {
  it('valid_full_env_parses', () => {
    const env = parseEnv(validEnv());
    expect(env.AUTH_GOOGLE_ID).toBe('google-id');
    expect(env.NODE_ENV).toBe('development');
    expect(env.GOOGLE_OAUTH_TESTING_MODE).toBe(true);
    expect(env.BETA_GATE).toBe(true);
    expect(env.LLM_ANTHROPIC_MODEL).toBe('claude-sonnet-5-5');
    expect(env.LLM_ANTHROPIC_FAST_MODEL).toBe('claude-haiku-5-5');
    expect(env.SCAN_FAKE_DEPS).toBe('0');
    expect(env.NEXT_PUBLIC_TEXTURE_BASE).toBe('/textures');
  });

  it('missing_auth_secret_throws', () => {
    const raw = validEnv();
    delete raw.AUTH_SECRET;
    expect(() => parseEnv(raw)).toThrow(/AUTH_SECRET/);
  });

  it('empty_string_counts_as_missing', () => {
    expect(() => parseEnv({ ...validEnv(), AUTH_SECRET: '' })).toThrow(/AUTH_SECRET/);
  });

  it('bad_content_hash_key_length_throws', () => {
    const short = Buffer.alloc(16, 1).toString('base64');
    expect(() => parseEnv({ ...validEnv(), CONTENT_HASH_KEY: short })).toThrow(/CONTENT_HASH_KEY/);
    expect(() => parseEnv({ ...validEnv(), CONTENT_HASH_KEY: 'not base64!' })).toThrow(
      /CONTENT_HASH_KEY/,
    );
  });

  it('active_key_id_must_be_in_ring', () => {
    expect(() => parseEnv({ ...validEnv(), ENCRYPTION_ACTIVE_KEY_ID: 'k3' })).toThrow(
      /ENCRYPTION_ACTIVE_KEY_ID/,
    );
    expect(() => parseEnv({ ...validEnv(), ENCRYPTION_KEYS: 'garbage' })).toThrow(
      /ENCRYPTION_KEYS/,
    );
  });

  it('key_ring_keys_must_be_32_bytes_and_unique', () => {
    const short = Buffer.alloc(16, 1).toString('base64');
    expect(() => parseEnv({ ...validEnv(), ENCRYPTION_KEYS: `k2:${KEY2},k1:${short}` })).toThrow(
      /32 bytes/,
    );
    expect(() => parseEnv({ ...validEnv(), ENCRYPTION_KEYS: `k2:${KEY2},k2:${KEY1}` })).toThrow(
      /unique/,
    );
  });

  it('admin_emails_split_lowercased', () => {
    const env = parseEnv({ ...validEnv(), ADMIN_EMAILS: ' Owner@Example.com, ,b@x.io ' });
    expect(env.ADMIN_EMAILS).toEqual(['owner@example.com', 'b@x.io']);
    expect(parseEnv(validEnv()).ADMIN_EMAILS).toEqual([]);
  });

  it('lookback_defaults_13', () => {
    expect(parseEnv(validEnv()).GMAIL_LOOKBACK_MONTHS).toBe(13);
    expect(parseEnv({ ...validEnv(), GMAIL_LOOKBACK_MONTHS: '6' }).GMAIL_LOOKBACK_MONTHS).toBe(6);
  });

  it('scan_cost_defaults_2_and_10', () => {
    const env = parseEnv(validEnv());
    expect(env.SCAN_MAX_COST_USD).toBe(2);
    expect(env.SCAN_MAX_COST_HARD_CAP_USD).toBe(10);
  });

  it('bool_vars_parse_false', () => {
    const env = parseEnv({ ...validEnv(), BETA_GATE: 'false', GOOGLE_OAUTH_TESTING_MODE: 'false' });
    expect(env.BETA_GATE).toBe(false);
    expect(env.GOOGLE_OAUTH_TESTING_MODE).toBe(false);
  });

  it('local_and_ci_have_no_deploy_rules', () => {
    expect(deployEnvProblems(validEnv())).toEqual([]);
    expect(deployEnvProblems({ ...validEnv(), VERCEL_ENV: 'development' })).toEqual([]);
  });

  it('complete_deploy_envs_pass', () => {
    expect(deployEnvProblems(deployEnv('production'))).toEqual([]);
    expect(deployEnvProblems(deployEnv('preview'))).toEqual([]);
  });

  it('preview_requires_redirect_proxy', () => {
    const raw = deployEnv('preview', { AUTH_REDIRECT_PROXY_URL: '' });
    expect(deployEnvProblems(raw).join()).toMatch(/AUTH_REDIRECT_PROXY_URL/);
  });

  it('preview_requires_fake_deps', () => {
    const raw = deployEnv('preview', { SCAN_FAKE_DEPS: '0' });
    expect(deployEnvProblems(raw).join()).toMatch(/SCAN_FAKE_DEPS/);
  });

  it('prod_rejects_fake_deps', () => {
    const raw = deployEnv('production', { SCAN_FAKE_DEPS: '1' });
    expect(deployEnvProblems(raw).join()).toMatch(/SCAN_FAKE_DEPS/);
  });

  it('prod_rejects_inngest_dev', () => {
    const raw = deployEnv('production', { INNGEST_DEV: '1' });
    expect(deployEnvProblems(raw).join()).toMatch(/INNGEST_DEV/);
  });

  it('deploys_require_inngest_keys', () => {
    const raw = deployEnv('preview', { INNGEST_EVENT_KEY: '', INNGEST_SIGNING_KEY: '' });
    const problems = deployEnvProblems(raw).join();
    expect(problems).toMatch(/INNGEST_EVENT_KEY/);
    expect(problems).toMatch(/INNGEST_SIGNING_KEY/);
  });

  it('prod_requires_resend_key', () => {
    const raw = deployEnv('production', { RESEND_API_KEY: '' });
    expect(deployEnvProblems(raw).join()).toMatch(/RESEND_API_KEY/);
  });

  it('deploy_checks_active_key_in_ring', () => {
    const raw = deployEnv('production', { ENCRYPTION_ACTIVE_KEY_ID: 'k9' });
    expect(deployEnvProblems(raw).join()).toMatch(/ENCRYPTION_ACTIVE_KEY_ID/);
  });

  it('no_legacy_names', () => {
    const keys = [...Object.keys(serverSchema), ...Object.keys(clientSchema)];
    expect(keys.filter((k) => /^ENCRYPTION_MASTER_KEY|^EXTRACTION_MODEL_/.test(k))).toEqual([]);
  });

  it('d15_names_present', () => {
    const keys = new Set([...Object.keys(serverSchema), ...Object.keys(clientSchema)]);
    for (const name of [
      'ENCRYPTION_KEYS',
      'ENCRYPTION_ACTIVE_KEY_ID',
      'CONTENT_HASH_KEY',
      'LLM_ANTHROPIC_MODEL',
      'LLM_ANTHROPIC_FAST_MODEL',
      'LLM_OPENAI_MODEL',
      'LLM_OPENAI_FAST_MODEL',
      'GOOGLE_OAUTH_TESTING_MODE',
      'GMAIL_LOOKBACK_MONTHS',
      'RESEND_API_KEY',
      'EMAIL_FROM',
      'OWNER_NOTIFY_EMAIL',
      'ADMIN_EMAILS',
      'BETA_GATE',
      'WAITLIST_SALT',
      'SCAN_MAX_COST_USD',
      'SCAN_MAX_COST_HARD_CAP_USD',
      'SENTRY_DSN',
      'DATABASE_URL_READONLY',
      'REFERENCE_CSV_PATH',
      'SCAN_FAKE_DEPS',
    ]) {
      expect(keys.has(name), name).toBe(true);
    }
  });
});
