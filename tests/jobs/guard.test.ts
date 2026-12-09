import { eq } from 'drizzle-orm';
import { NonRetriableError, RetryAfterError } from 'inngest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as s from '@/server/db/schema';
import {
  BudgetExceededError,
  MessageError,
  ScanAbortError,
  TransientError,
  UnknownModelPrice,
} from '@/server/errors';
import { classifyExhausted, runGuarded, runMessageGuarded } from '@/server/jobs/guard';
import { createTestDb, type TestDb } from '../db/harness';
import { insertUser, make } from '../db/factories';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb({ inject: true });
});
afterAll(async () => {
  await t.close();
});

async function seedRun(o: { deleting?: boolean } = {}) {
  const userId = await insertUser(
    t.db,
    o.deleting ? { deletionRequestedAt: new Date('2026-12-01T00:00:00Z') } : {},
  );
  const src = make.emailSource(userId);
  await t.db.insert(s.emailSources).values(src);
  const run = make.scanRun(userId, src.id, { status: 'extracting' });
  await t.db.insert(s.scanRuns).values(run);
  const msg = make.sourceMessage(userId, src.id, { lastSeenScanRunId: run.id });
  await t.db.insert(s.sourceMessages).values(msg);
  return { userId, scanRunId: run.id, msgId: msg.id, sourceId: src.id };
}

async function runRow(id: string) {
  const [row] = await t.db.select().from(s.scanRuns).where(eq(s.scanRuns.id, id));
  return row!;
}

async function catchErr(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected rejection');
}

describe('runGuarded', () => {
  it('guard_google_invalid_grant_fatal', async () => {
    const { userId, scanRunId } = await seedRun();
    const err = await catchErr(
      runGuarded({ scanRunId, userId }, () =>
        Promise.reject(new ScanAbortError('google_reauth_required', 'invalid_grant')),
      ),
    );
    expect(err).toBeInstanceOf(NonRetriableError);
    expect((err as NonRetriableError).cause).toBeInstanceOf(ScanAbortError);
    const row = await runRow(scanRunId);
    expect(row.errorCode).toBe('google_reauth_required');
    expect(row.status).toBe('extracting'); // finalized later by check-abort / onFailure
  });

  it('guard_llm_401_fatal', async () => {
    const { userId, scanRunId } = await seedRun();
    await expect(
      runGuarded({ scanRunId, userId }, () =>
        Promise.reject(new ScanAbortError('llm_key_invalid')),
      ),
    ).rejects.toBeInstanceOf(NonRetriableError);
    // first fatal wins
    await expect(
      runGuarded({ scanRunId, userId }, () => Promise.reject(new UnknownModelPrice('m'))),
    ).rejects.toBeInstanceOf(NonRetriableError);
    expect((await runRow(scanRunId)).errorCode).toBe('llm_key_invalid');
  });

  it('guard_429_retry_after', async () => {
    const { userId, scanRunId } = await seedRun();
    const err = await catchErr(
      runGuarded({ scanRunId, userId }, () =>
        Promise.reject(new TransientError('llm_rate_limited', 30_000)),
      ),
    );
    expect(err).toBeInstanceOf(RetryAfterError);
    expect(String((err as RetryAfterError).retryAfter)).toBe('30');
    // without retryAfterMs: plain rethrow -> Inngest backoff
    const plain = new TransientError('gmail_backend');
    await expect(runGuarded({ scanRunId, userId }, () => Promise.reject(plain))).rejects.toBe(
      plain,
    );
    expect((await runRow(scanRunId)).errorCode).toBeNull();
  });

  it('rethrows unknown errors and makes budget errors non-retriable', async () => {
    const { userId, scanRunId } = await seedRun();
    const boom = new Error('boom');
    await expect(runGuarded({ scanRunId, userId }, () => Promise.reject(boom))).rejects.toBe(boom);
    await expect(
      runGuarded({ scanRunId, userId }, () =>
        Promise.reject(new BudgetExceededError(scanRunId, 2, 2)),
      ),
    ).rejects.toBeInstanceOf(NonRetriableError);
    await expect(runGuarded({ scanRunId, userId }, () => Promise.resolve(7))).resolves.toBe(7);
  });

  it('fk_violation_while_deleting_is_user_deleting', async () => {
    const { userId, scanRunId } = await seedRun({ deleting: true });
    const fk = Object.assign(new Error('insert violates foreign key'), { code: '23503' });
    await expect(
      runGuarded({ scanRunId, userId }, () => Promise.reject(fk)),
    ).rejects.toBeInstanceOf(NonRetriableError);
    expect((await runRow(scanRunId)).errorCode).toBe('user_deleting');
    // an FK error for a normal user is just rethrown (retried)
    const other = await seedRun();
    await expect(
      runGuarded({ scanRunId: other.scanRunId, userId: other.userId }, () => Promise.reject(fk)),
    ).rejects.toBe(fk);
  });
});

describe('runMessageGuarded', () => {
  it('message_error_not_retried', async () => {
    const { userId, scanRunId, msgId } = await seedRun();
    const r = await runMessageGuarded({ scanRunId, userId }, msgId, () =>
      Promise.reject(new MessageError('failed_llm', 'llm_invalid_output')),
    );
    expect(r).toEqual({
      kind: 'outcome',
      outcome: { parseStatus: 'failed_llm', parseReason: 'llm_invalid_output' },
    });
    const [msg] = await t.db.select().from(s.sourceMessages).where(eq(s.sourceMessages.id, msgId));
    expect([msg!.parseStatus, msg!.parseReason]).toEqual(['failed_llm', 'llm_invalid_output']);
  });

  it('unknown reason falls back to a listed code', async () => {
    const { userId, scanRunId, msgId } = await seedRun();
    await runMessageGuarded({ scanRunId, userId }, msgId, () =>
      Promise.reject(new MessageError('failed_fetch', 'something_new')),
    );
    const [msg] = await t.db.select().from(s.sourceMessages).where(eq(s.sourceMessages.id, msgId));
    expect(msg!.parseReason).toBe('fetch_failed');
  });

  it('escaped BudgetExceededError becomes a skipped_budget outcome', async () => {
    const { userId, scanRunId, msgId } = await seedRun();
    const r = await runMessageGuarded({ scanRunId, userId }, msgId, () =>
      Promise.reject(new BudgetExceededError(scanRunId, 2_000_000, 2_000_000)),
    );
    expect(r).toEqual({
      kind: 'outcome',
      outcome: { parseStatus: 'skipped_budget', parseReason: 'budget_exhausted' },
    });
  });

  it('skips work once the scan is aborted', async () => {
    const { userId, scanRunId, msgId } = await seedRun();
    await t.db
      .update(s.scanRuns)
      .set({ errorCode: 'llm_key_invalid' })
      .where(eq(s.scanRuns.id, scanRunId));
    let called = false;
    const r = await runMessageGuarded({ scanRunId, userId }, msgId, () => {
      called = true;
      return Promise.resolve({ parseStatus: 'extracted' as const });
    });
    expect(r).toEqual({ kind: 'aborted' });
    expect(called).toBe(false);
  });
});

describe('classifyExhausted', () => {
  it('llm errors -> failed_llm, everything else -> failed_fetch', () => {
    expect(classifyExhausted(new TransientError('llm_overloaded'))).toEqual({
      status: 'failed_llm',
      reason: 'llm_provider_error',
    });
    expect(
      classifyExhausted({ name: 'StepError', message: 'x', cause: { message: 'llm_timeout' } }),
    ).toEqual({ status: 'failed_llm', reason: 'llm_provider_error' });
    expect(classifyExhausted(new TransientError('gmail_rate_limited'))).toEqual({
      status: 'failed_fetch',
      reason: 'fetch_failed',
    });
    expect(classifyExhausted('weird')).toEqual({ status: 'failed_fetch', reason: 'fetch_failed' });
  });
});
