import 'server-only';
import { createCipheriv, randomBytes } from 'node:crypto';
import { DecryptError } from './errors';
import {
  envKeyProvider,
  gcmOpen,
  IV_BYTES,
  KEY_BYTES,
  type KeyProvider,
  TAG_BYTES,
} from './keyring';

/**
 * Envelope encryption for OAuth tokens, LLM API keys and the Gmail OAuth state cookie (T2).
 *
 * Per call: random 32-byte DEK; data = AES-256-GCM(DEK, 12-byte IV, AAD); DEK wrapped with
 * AES-256-GCM(KEK[kid], own 12-byte IV, same AAD). AAD = `fge1|<purpose>|<userId>|<recordId>`,
 * so moving a ciphertext to another user, purpose or row fails authentication.
 *
 * Serialized: `fge1.<kid>.<b64u wrapIv>.<b64u wrappedDek‖tag>.<b64u iv>.<b64u ct‖tag>`.
 * Node runtime only (`node:crypto`).
 */
export type SecretPurpose =
  'oauth_refresh_token' | 'oauth_access_token' | 'llm_api_key' | 'gmail_oauth_state'; // T5 state cookie (A17)
export const SECRET_PURPOSES: readonly SecretPurpose[] = [
  'oauth_refresh_token',
  'oauth_access_token',
  'llm_api_key',
  'gmail_oauth_state',
];

export interface EncryptionContext {
  userId: string;
  purpose: SecretPurpose;
  recordId: string;
}

export const ENVELOPE_VERSION = 'fge1';
const B64U = /^[A-Za-z0-9_-]+$/;
const KID = /^k\d+$/;
const WRAPPED_BYTES = KEY_BYTES + TAG_BYTES;

let defaultProvider: KeyProvider | undefined;
/** Lazily built from env so importing this module never reads keys (e.g. during `next build`). */
export function defaultKeyProvider(): KeyProvider {
  return (defaultProvider ??= envKeyProvider());
}
/** Tests only: swap the provider used when none is passed explicitly. */
export function setKeyProviderForTests(provider: KeyProvider | undefined): void {
  defaultProvider = provider;
}

export function aadBytes(ctx: EncryptionContext): Buffer {
  if (!SECRET_PURPOSES.includes(ctx.purpose)) throw new TypeError('unknown secret purpose');
  for (const part of [ctx.userId, ctx.recordId]) {
    if (part === '' || part.includes('|')) {
      throw new TypeError('userId/recordId must be non-empty and contain no "|"');
    }
  }
  return Buffer.from(`${ENVELOPE_VERSION}|${ctx.purpose}|${ctx.userId}|${ctx.recordId}`, 'utf8');
}

interface ParsedEnvelope {
  kid: string;
  wrapIv: Buffer;
  wrapped: Buffer;
  iv: Buffer;
  sealed: Buffer;
}

function parse(envelope: string): ParsedEnvelope {
  const parts = typeof envelope === 'string' ? envelope.split('.') : [];
  if (parts.length !== 6 || parts[0] !== ENVELOPE_VERSION) throw new DecryptError('malformed');
  const [, kid = '', ...b64] = parts;
  if (!KID.test(kid) || !b64.every((p) => B64U.test(p))) throw new DecryptError('malformed');
  const [wrapIv, wrapped, iv, sealed] = b64.map((p) => Buffer.from(p, 'base64url')) as [
    Buffer,
    Buffer,
    Buffer,
    Buffer,
  ];
  if (
    wrapIv.length !== IV_BYTES ||
    wrapped.length !== WRAPPED_BYTES ||
    iv.length !== IV_BYTES ||
    sealed.length < TAG_BYTES
  ) {
    throw new DecryptError('malformed');
  }
  return { kid, wrapIv, wrapped, iv, sealed };
}

function serialize(p: ParsedEnvelope): string {
  return [
    ENVELOPE_VERSION,
    p.kid,
    p.wrapIv.toString('base64url'),
    p.wrapped.toString('base64url'),
    p.iv.toString('base64url'),
    p.sealed.toString('base64url'),
  ].join('.');
}

export function encrypt(
  plaintext: string,
  aad: EncryptionContext,
  provider: KeyProvider = defaultKeyProvider(),
): string {
  const aadBuf = aadBytes(aad);
  const dek = randomBytes(KEY_BYTES);
  try {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', dek, iv);
    cipher.setAAD(aadBuf);
    const sealed = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    const { kid, iv: wrapIv, wrapped } = provider.wrap(dek, aadBuf);
    return serialize({ kid, wrapIv, wrapped, iv, sealed });
  } finally {
    dek.fill(0);
  }
}

/** Throws DecryptError (`malformed` | `unknown_key` | `auth_failed`); never returns garbage. */
export function decrypt(
  envelope: string,
  aad: EncryptionContext,
  provider: KeyProvider = defaultKeyProvider(),
): string {
  const p = parse(envelope);
  const aadBuf = aadBytes(aad);
  const dek = provider.unwrap(p.kid, p.wrapIv, p.wrapped, aadBuf);
  try {
    return gcmOpen(dek, p.iv, p.sealed, aadBuf).toString('utf8');
  } finally {
    dek.fill(0);
  }
}

/**
 * Re-wraps the DEK under the active key; the data ciphertext is unchanged. Returns the envelope
 * as is when it already uses the active key. Throws DecryptError like `decrypt`.
 */
export function rewrap(
  envelope: string,
  aad: EncryptionContext,
  provider: KeyProvider = defaultKeyProvider(),
): string {
  const p = parse(envelope);
  if (p.kid === provider.activeKeyId) return envelope;
  const aadBuf = aadBytes(aad);
  const dek = provider.unwrap(p.kid, p.wrapIv, p.wrapped, aadBuf);
  try {
    // Prove the DEK opens the data before committing to the new wrap.
    gcmOpen(dek, p.iv, p.sealed, aadBuf);
    const { kid, iv: wrapIv, wrapped } = provider.wrap(dek, aadBuf);
    return serialize({ ...p, kid, wrapIv, wrapped });
  } finally {
    dek.fill(0);
  }
}

/** Key id an envelope was wrapped with (throws DecryptError('malformed') if unparseable). */
export function keyIdOf(envelope: string): string {
  return parse(envelope).kid;
}
