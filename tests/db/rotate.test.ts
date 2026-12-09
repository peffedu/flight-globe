import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decrypt, encrypt, keyIdOf } from '@/server/crypto/envelope';
import { ringKeyProvider } from '@/server/crypto/keyring';
import { rotateEncryptionKeys } from '@/server/crypto/rotate';
import * as s from '@/server/db/schema';
import { insertUser, make } from './factories';
import { createTestDb, type TestDb } from './harness';

const K1 = Buffer.alloc(32, 1).toString('base64');
const K2 = Buffer.alloc(32, 2).toString('base64');
const K9 = Buffer.alloc(32, 9).toString('base64');
const v1 = ringKeyProvider(`k1:${K1}`, 'k1');
const v2 = ringKeyProvider(`k2:${K2},k1:${K1}`, 'k2');

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

describe('rotation', () => {
  it('rotation_dry_run_counts_then_idempotent', async () => {
    const userId = await insertUser(t.db);
    const sources = Array.from({ length: 3 }, () => make.emailSource(userId));
    for (const src of sources) {
      src.refreshTokenEnc = encrypt(
        `refresh-${src.id}`,
        { userId, purpose: 'oauth_refresh_token', recordId: src.id },
        v1,
      );
      src.accessTokenEnc = encrypt(
        `access-${src.id}`,
        { userId, purpose: 'oauth_access_token', recordId: src.id },
        v1,
      );
    }
    // One source already on the active key, one with no access token.
    sources[2]!.accessTokenEnc = null;
    sources[1]!.refreshTokenEnc = encrypt(
      'r',
      { userId, purpose: 'oauth_refresh_token', recordId: sources[1]!.id },
      v2,
    );
    await t.db.insert(s.emailSources).values(sources);
    const cred = make.llmCredential(userId);
    cred.apiKeyEnc = encrypt(
      'sk-ant-test',
      { userId, purpose: 'llm_api_key', recordId: cred.id },
      v1,
    );
    const foreign = make.llmCredential(userId, { provider: 'openai' });
    foreign.apiKeyEnc = encrypt(
      'sk-x',
      { userId, purpose: 'llm_api_key', recordId: foreign.id },
      ringKeyProvider(`k9:${K9}`, 'k9'),
    );
    await t.db.insert(s.llmCredentials).values([cred, foreign]);

    const dry = await rotateEncryptionKeys(t.db, { provider: v2, dryRun: true, batchSize: 2 });
    expect(dry).toEqual({
      'email_sources.refresh_token_enc': { stale: 2, rewrapped: 0, failed: 0 },
      'email_sources.access_token_enc': { stale: 2, rewrapped: 0, failed: 0 },
      'llm_credentials.api_key_enc': { stale: 2, rewrapped: 0, failed: 1 },
    });
    const untouched = await t.db
      .select()
      .from(s.emailSources)
      .where(eq(s.emailSources.id, sources[0]!.id));
    expect(keyIdOf(untouched[0]!.refreshTokenEnc!)).toBe('k1');

    const real = await rotateEncryptionKeys(t.db, { provider: v2, batchSize: 2 });
    expect(real).toEqual({
      'email_sources.refresh_token_enc': { stale: 2, rewrapped: 2, failed: 0 },
      'email_sources.access_token_enc': { stale: 2, rewrapped: 2, failed: 0 },
      'llm_credentials.api_key_enc': { stale: 2, rewrapped: 1, failed: 1 },
    });

    const again = await rotateEncryptionKeys(t.db, { provider: v2 });
    expect(again).toEqual({
      'email_sources.refresh_token_enc': { stale: 0, rewrapped: 0, failed: 0 },
      'email_sources.access_token_enc': { stale: 0, rewrapped: 0, failed: 0 },
      'llm_credentials.api_key_enc': { stale: 1, rewrapped: 0, failed: 1 },
    });

    // Old key can now be dropped for every rotated value.
    const onlyK2 = ringKeyProvider(`k2:${K2}`, 'k2');
    const rows = await t.db.select().from(s.emailSources).where(eq(s.emailSources.userId, userId));
    for (const row of rows) {
      expect(
        decrypt(
          row.refreshTokenEnc!,
          { userId, purpose: 'oauth_refresh_token', recordId: row.id },
          onlyK2,
        ),
      ).toMatch(/^r/);
    }
    const [c] = await t.db.select().from(s.llmCredentials).where(eq(s.llmCredentials.id, cred.id));
    expect(
      decrypt(c!.apiKeyEnc, { userId, purpose: 'llm_api_key', recordId: cred.id }, onlyK2),
    ).toBe('sk-ant-test');
  });
});
