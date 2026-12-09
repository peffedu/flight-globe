import { describe, expect, it } from 'vitest';
import { decrypt, encrypt, type EncryptionContext, keyIdOf, rewrap } from './envelope';
import { DecryptError, KeyConfigError } from './errors';
import { keyedHash } from './hmac';
import { envKeyProvider, parseKeyRing, ringKeyProvider } from './keyring';

const K1 = Buffer.alloc(32, 1).toString('base64');
const K2 = Buffer.alloc(32, 2).toString('base64');
const K3 = Buffer.alloc(32, 3).toString('base64');
const ringV1 = ringKeyProvider(`k1:${K1}`, 'k1');
const ringV2 = ringKeyProvider(`k2:${K2},k1:${K1}`, 'k2');
const ctx: EncryptionContext = {
  userId: 'user-a',
  purpose: 'oauth_refresh_token',
  recordId: '3b7d2c38-0000-4000-8000-000000000001',
};

function code(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (err) {
    if (err instanceof DecryptError) return err.code;
    throw err;
  }
}

/** Flip one bit in base64url segment `index` (0-based over the 6 dot-separated parts). */
function tamper(envelope: string, index: number): string {
  const parts = envelope.split('.');
  const buf = Buffer.from(parts[index]!, 'base64url');
  buf[buf.length - 1]! ^= 1;
  parts[index] = buf.toString('base64url');
  return parts.join('.');
}

describe('envelope', () => {
  it('roundtrip_ascii_and_unicode', () => {
    for (const s of ['1//0g-refresh-token', '', 'Ryan ✈ 東京 — naïve 🔑']) {
      const env = encrypt(s, ctx, ringV2);
      expect(env.startsWith('fge1.k2.')).toBe(true);
      expect(env.split('.')).toHaveLength(6);
      expect(env).not.toContain(s || '\u0000');
      expect(decrypt(env, ctx, ringV2)).toBe(s);
    }
  });

  it('aad_user_mismatch_fails', () => {
    const env = encrypt('secret', ctx, ringV2);
    expect(code(() => decrypt(env, { ...ctx, userId: 'user-b' }, ringV2))).toBe('auth_failed');
  });

  it('aad_purpose_mismatch_fails', () => {
    const env = encrypt('secret', ctx, ringV2);
    expect(code(() => decrypt(env, { ...ctx, purpose: 'llm_api_key' }, ringV2))).toBe(
      'auth_failed',
    );
  });

  it('aad_record_mismatch_fails', () => {
    const env = encrypt('secret', ctx, ringV2);
    expect(code(() => decrypt(env, { ...ctx, recordId: 'other-row' }, ringV2))).toBe('auth_failed');
  });

  it('tampered_ciphertext_fails', () => {
    const env = encrypt('secret', ctx, ringV2);
    expect(code(() => decrypt(tamper(env, 5), ctx, ringV2))).toBe('auth_failed');
    expect(code(() => decrypt(tamper(env, 4), ctx, ringV2))).toBe('auth_failed');
  });

  it('tampered_wrapped_dek_fails', () => {
    const env = encrypt('secret', ctx, ringV2);
    expect(code(() => decrypt(tamper(env, 3), ctx, ringV2))).toBe('auth_failed');
    expect(code(() => decrypt(tamper(env, 2), ctx, ringV2))).toBe('auth_failed');
  });

  it('two_encryptions_differ', () => {
    const a = encrypt('same', ctx, ringV2);
    const b = encrypt('same', ctx, ringV2);
    expect(a).not.toBe(b);
    expect(a.split('.')[3]).not.toBe(b.split('.')[3]);
  });

  it('decrypt_with_old_key_after_rotation', () => {
    const old = encrypt('secret', ctx, ringV1);
    expect(keyIdOf(old)).toBe('k1');
    expect(decrypt(old, ctx, ringV2)).toBe('secret');
  });

  it('rewrap_changes_kid_keeps_plaintext', () => {
    const old = encrypt('secret', ctx, ringV1);
    const next = rewrap(old, ctx, ringV2);
    expect(keyIdOf(next)).toBe('k2');
    // Data ciphertext unchanged, only the wrap changed.
    expect(next.split('.').slice(4)).toEqual(old.split('.').slice(4));
    expect(decrypt(next, ctx, ringV2)).toBe('secret');
    // Old key can be removed afterwards.
    expect(decrypt(next, ctx, ringKeyProvider(`k2:${K2}`, 'k2'))).toBe('secret');
    // Already active: unchanged.
    expect(rewrap(next, ctx, ringV2)).toBe(next);
    // Wrong context cannot be rewrapped.
    expect(code(() => rewrap(old, { ...ctx, userId: 'user-b' }, ringV2))).toBe('auth_failed');
  });

  it('unknown_kid_throws', () => {
    const env = encrypt('secret', ctx, ringKeyProvider(`k3:${K3}`, 'k3'));
    expect(code(() => decrypt(env, ctx, ringV2))).toBe('unknown_key');
    expect(code(() => rewrap(env, ctx, ringV2))).toBe('unknown_key');
  });

  it('malformed_envelopes_throw', () => {
    const env = encrypt('secret', ctx, ringV2);
    for (const bad of [
      '',
      'plaintext-token',
      env.replace('fge1.', 'fge2.'),
      env.replace('.k2.', '.key2.'),
      `${env}.extra`,
      env.replace(/\.[^.]+$/, '.!!'),
      env.split('.').with(2, 'AAAA').join('.'),
      env.split('.').with(5, 'AAAA').join('.'),
    ]) {
      expect(
        code(() => decrypt(bad, ctx, ringV2)),
        bad,
      ).toBe('malformed');
    }
    expect(() => keyIdOf('nope')).toThrow(DecryptError);
    const err = (() => {
      try {
        decrypt(env, { ...ctx, userId: 'x' }, ringV2);
      } catch (e) {
        return e as Error;
      }
    })();
    expect(err?.message).not.toContain(env);
  });

  it('aad_rejects_separator_and_unknown_purpose', () => {
    expect(() => encrypt('s', { ...ctx, userId: 'a|b' }, ringV2)).toThrow(TypeError);
    expect(() => encrypt('s', { ...ctx, recordId: '' }, ringV2)).toThrow(TypeError);
    expect(() =>
      encrypt('s', { ...ctx, purpose: 'nope' as EncryptionContext['purpose'] }, ringV2),
    ).toThrow(TypeError);
  });
});

describe('keyring', () => {
  it('env_validation_rejects_short_key', () => {
    const short = Buffer.alloc(16, 1).toString('base64');
    expect(() => parseKeyRing(`k2:${K2},k1:${short}`, 'k2')).toThrow(KeyConfigError);
    expect(() => parseKeyRing(`k2:${K2},k1:${short}`, 'k2')).toThrow(/32 bytes/);
    expect(() =>
      envKeyProvider({ ENCRYPTION_KEYS: `k1:${short}`, ENCRYPTION_ACTIVE_KEY_ID: 'k1' }),
    ).toThrow(KeyConfigError);
  });

  it('ring_validation', () => {
    expect([...parseKeyRing(`k2:${K2},k1:${K1}`, 'k1').keys()]).toEqual(['k2', 'k1']);
    expect(() => parseKeyRing(`k2:${K2}`, 'k1')).toThrow(/not in ENCRYPTION_KEYS/);
    expect(() => parseKeyRing(`key2:${K2}`, 'key2')).toThrow(/ids must match/);
    expect(() => parseKeyRing(`k2:${K2},k2:${K1}`, 'k2')).toThrow(/duplicate/);
    expect(() => parseKeyRing('k2', 'k2')).toThrow(/32 bytes/);
    expect(() => parseKeyRing(`k2:${K2.slice(0, -1)}`, 'k2')).toThrow(/32 bytes/);
    expect(
      envKeyProvider({ ENCRYPTION_KEYS: `k2:${K2}`, ENCRYPTION_ACTIVE_KEY_ID: 'k2' }).activeKeyId,
    ).toBe('k2');
  });
});

describe('hmac', () => {
  it('keyed_hash_stable_and_key_dependent', () => {
    const a = keyedHash('<msg-id@example.test>', K1);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(keyedHash('<msg-id@example.test>', K1)).toBe(a);
    expect(keyedHash('<msg-id@example.test>', K2)).not.toBe(a);
    expect(keyedHash('<other@example.test>', K1)).not.toBe(a);
    expect(() => keyedHash('x', Buffer.alloc(16).toString('base64'))).toThrow(KeyConfigError);
  });
});
