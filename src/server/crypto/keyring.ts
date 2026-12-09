import 'server-only';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from '@/env';
import { DecryptError, KeyConfigError } from './errors';

export const KEY_BYTES = 32;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;
const KEY_ID = /^k\d+$/;
const STRICT_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Wraps/unwraps data keys under a KEK. Today: env key ring; later a KMS provider, same shape. */
export interface KeyProvider {
  activeKeyId: string;
  wrap(dek: Buffer, aad: Buffer): { kid: string; iv: Buffer; wrapped: Buffer };
  unwrap(kid: string, iv: Buffer, wrapped: Buffer, aad: Buffer): Buffer;
}

/** Strict base64 -> exactly 32 bytes, else KeyConfigError naming only `label`. */
export function decodeKey32(b64: string, label: string): Buffer {
  const s = b64.trim();
  const buf = STRICT_BASE64.test(s) && s.length % 4 === 0 ? Buffer.from(s, 'base64') : null;
  if (!buf || buf.length !== KEY_BYTES || buf.toString('base64') !== s) {
    throw new KeyConfigError(`${label} must be base64 of exactly ${KEY_BYTES} bytes`);
  }
  return buf;
}

/**
 * Parses `ENCRYPTION_KEYS="k2:<b64>,k1:<b64>"`. Validates: ids `^k\d+$`, unique, every key
 * decodes to 32 bytes, active id present.
 */
export function parseKeyRing(ring: string, activeKeyId: string): Map<string, Buffer> {
  const keys = new Map<string, Buffer>();
  for (const entry of ring.split(',')) {
    const sep = entry.indexOf(':');
    const kid = (sep === -1 ? entry : entry.slice(0, sep)).trim();
    if (!KEY_ID.test(kid)) throw new KeyConfigError('ENCRYPTION_KEYS ids must match ^k\\d+$');
    if (keys.has(kid)) throw new KeyConfigError(`ENCRYPTION_KEYS has duplicate id ${kid}`);
    keys.set(kid, decodeKey32(sep === -1 ? '' : entry.slice(sep + 1), `ENCRYPTION_KEYS ${kid}`));
  }
  if (!keys.has(activeKeyId)) {
    throw new KeyConfigError(`ENCRYPTION_ACTIVE_KEY_ID ${activeKeyId} is not in ENCRYPTION_KEYS`);
  }
  return keys;
}

export function ringKeyProvider(ring: string, activeKeyId: string): KeyProvider {
  const keys = parseKeyRing(ring, activeKeyId);
  return {
    activeKeyId,
    wrap(dek, aad) {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', keys.get(activeKeyId)!, iv);
      cipher.setAAD(aad);
      const wrapped = Buffer.concat([cipher.update(dek), cipher.final(), cipher.getAuthTag()]);
      return { kid: activeKeyId, iv, wrapped };
    },
    unwrap(kid, iv, wrapped, aad) {
      const kek = keys.get(kid);
      if (!kek) throw new DecryptError('unknown_key');
      return gcmOpen(kek, iv, wrapped, aad);
    },
  };
}

type KeyEnv = { ENCRYPTION_KEYS: string; ENCRYPTION_ACTIVE_KEY_ID: string };

/** Key provider from the T1 env (D15 names). */
export function envKeyProvider(e: KeyEnv = env): KeyProvider {
  return ringKeyProvider(e.ENCRYPTION_KEYS, e.ENCRYPTION_ACTIVE_KEY_ID);
}

/** AES-256-GCM open of `ct‖tag`; any failure is `auth_failed`. */
export function gcmOpen(key: Buffer, iv: Buffer, sealed: Buffer, aad: Buffer): Buffer {
  if (iv.length !== IV_BYTES || sealed.length < TAG_BYTES) throw new DecryptError('malformed');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
    return Buffer.concat([
      decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)),
      decipher.final(),
    ]);
  } catch {
    throw new DecryptError('auth_failed');
  }
}
