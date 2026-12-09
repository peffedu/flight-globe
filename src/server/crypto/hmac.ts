import 'server-only';
import { createHmac } from 'node:crypto';
import { env } from '@/env';
import { decodeKey32 } from './keyring';

let contentKey: Buffer | undefined;

/** HMAC-SHA256 hex of `input` under `key`. */
export function hmacSha256Hex(key: Buffer | string, input: string): string {
  return createHmac('sha256', key).update(input, 'utf8').digest('hex');
}

/**
 * Keyed hash for T7 dedup (D18): HMAC-SHA256 hex with CONTENT_HASH_KEY (base64 32 bytes).
 * Never rotated in beta: rotating it breaks dedup of already-stored hashes.
 */
export function keyedHash(input: string, keyB64?: string): string {
  const key =
    keyB64 === undefined
      ? (contentKey ??= decodeKey32(env.CONTENT_HASH_KEY, 'CONTENT_HASH_KEY'))
      : decodeKey32(keyB64, 'CONTENT_HASH_KEY');
  return hmacSha256Hex(key, input);
}
