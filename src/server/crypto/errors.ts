import 'server-only';

/**
 * Thrown by `decrypt`/`rewrap`. Messages never include the envelope or plaintext.
 * Callers (T5/T6) map any DecryptError to a clean "reconnect" path: email source
 * `needs_reauth` + `status_reason='decrypt_failed'`, LLM credential `invalid`. Preview DBs branched
 * from prod hit `auth_failed`/`unknown_key` by design (different key ring).
 */
export type DecryptErrorCode = 'malformed' | 'unknown_key' | 'auth_failed';

export class DecryptError extends Error {
  override readonly name = 'DecryptError';
  constructor(
    readonly code: DecryptErrorCode,
    message: string = DECRYPT_MESSAGES[code],
  ) {
    super(message);
  }
}

const DECRYPT_MESSAGES: Record<DecryptErrorCode, string> = {
  malformed: 'Encrypted value is malformed',
  unknown_key: 'Encrypted value uses a key id that is not in the key ring',
  auth_failed: 'Encrypted value failed authentication (wrong key, context or tampering)',
};

/** Thrown at startup / first use when ENCRYPTION_KEYS or CONTENT_HASH_KEY is unusable. */
export class KeyConfigError extends Error {
  override readonly name = 'KeyConfigError';
}
