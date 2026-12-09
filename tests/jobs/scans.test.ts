import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as s from '@/server/db/schema';
import { setRequireUserForTests } from '@/server/auth/require-user';
import { ScanConflictError, ScanNotFoundError, ScanPreconditionError } from '@/server/errors';
import { setScanConfigForTests } from '@/server/jobs/config';
import { promoteDepartedCron } from '@/server/jobs/cron';
import * as progress from '@/server/jobs/progress';
import { createFakeDeps } from '@/server/jobs/scan/fakes';
import { setScanDepsForTest } from '@/server/jobs/scan/deps';
import { cancelScan, cancelUserScans, getScanStatus, startScan } from '@/server/jobs/scans';
import { startScanAction } from '@/app/(app)/scan-actions';
import { POST as postScan } from '@/app/api/scans/route';
import { GET as getScan } from '@/app/api/scans/[id]/route';
import { POST as postCancel } from '@/app/api/scans/[id]/cancel/route';
import { promoteDepartedLegs } from '@/server/reconcile/promote';
import { createTestDb, type TestDb } from '../db/harness';
import { insertUser, make } from '../db/factories';
import { captureSends, runFunction, runPipeline, seedScanUser } from './harness';

vi.mock('@/server/reconcile/promote', () => ({
  promoteDepartedLegs: vi.fn(() => Promise.resolve({ promoted: 3, skippedNoTz: 1 })),
}));

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb({ inject: true });
});
afterAll(async () => {
  await t.close();
});
beforeEach(() => {
  setScanConfigForTests({ fakeDeps: false });
});
afterEach(() => {
  setScanDepsForTest(undefined);
  setScanConfigForTests(undefined);
  setRequireUserForTests(undefined);
  vi.restoreAllMocks();
});

async function scanRow(id: string) {
  const [row] = await t.db.select().from(s.scanRuns).where(eq(s.scanRuns.id, id));
  return row!;
}

function signIn(userId: string) {
  setRequireUserForTests(() => Promise.resolve({ userId, email: `${userId}@example.test` }));
}

const params = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const jsonReq = (body: unknown) =>
  new Request('http://localhost/api/scans', { method: 'POST', body: JSON.stringify(body) });

describe('startScan', () => {
  it('inserts a queued run and sends scan.requested with id <run>-0', async () => {
    const { userId, emailSourceId } = await seedScanUser(t.db);
    const sends = captureSends();
    const now = new Date('2026-12-08T10:00:00.000Z');
    const { scanRunId } = await startScan(userId, { now });
    const row = await scanRow(scanRunId);
    expect(row).toMatchObject({
      status: 'queued',
      trigger: 'initial',
      emailSourceId,
      budgetMicros: 2_000_000,
      force: false,
      resumeSeq: 0,
    });
    expect(row.windowAfter.toISOString()).toBe('2025-11-08T10:00:00.000Z');
    expect(sends.last('scan.requested')).toEqual({
      name: 'scan.requested',
      id: `${scanRunId}-0`,
      data: {
        scanRunId,
        userId,
        emailSourceId,
        window: { after: '2025-11-08T10:00:00.000Z', before: '2026-12-08T10:00:00.000Z' },
        force: false,
        resumeSeq: 0,
      },
    });
  });

  it('accepts a pinned window (T9 harness) and caps the budget at the hard cap', async () => {
    setScanConfigForTests({ fakeDeps: false, budgetMicros: 10_000_000 });
    const { userId } = await seedScanUser(t.db);
    captureSends();
    const window = { after: '2025-12-08T00:00:00.000Z', before: '2026-12-08T00:00:00.000Z' };
    const { scanRunId } = await startScan(userId, { window, trigger: 'rescan' });
    const row = await scanRow(scanRunId);
    expect(row.windowAfter.toISOString()).toBe(window.after);
    expect(row.trigger).toBe('rescan');
    expect(row.budgetMicros).toBe(10_000_000);
  });

  it('start_conflict_409', async () => {
    const { userId } = await seedScanUser(t.db);
    captureSends();
    const { scanRunId } = await startScan(userId);
    const err = await startScan(userId).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ScanConflictError);
    expect((err as ScanConflictError).activeScanRunId).toBe(scanRunId);
    signIn(userId);
    const res = await postScan(jsonReq({}));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ code: 'scan_active', activeScanRunId: scanRunId });
  });

  it('start_requires_llm_key', async () => {
    const { userId } = await seedScanUser(t.db, { llmKey: false });
    await expect(startScan(userId)).rejects.toEqual(new ScanPreconditionError('llm_key_missing'));
    await t.db
      .insert(s.llmCredentials)
      .values(make.llmCredential(userId, { status: 'invalid', statusReason: 'invalid_key' }));
    await expect(startScan(userId)).rejects.toMatchObject({ code: 'llm_key_invalid' });
    signIn(userId);
    const res = await postScan(jsonReq({}));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ code: 'llm_key_invalid' });
  });

  it('start_rejects_deleting_user', async () => {
    const userId = await insertUser(t.db, { deletionRequestedAt: new Date() });
    await t.db.insert(s.llmCredentials).values(make.llmCredential(userId));
    await expect(startScan(userId)).rejects.toMatchObject({ code: 'user_deleting' });
  });

  it('maps Gmail readiness to 422 codes (T5 seam)', async () => {
    const none = await seedScanUser(t.db, { gmail: false });
    await expect(startScan(none.userId)).rejects.toMatchObject({ code: 'source_disconnected' });
    const reauth = await seedScanUser(t.db, { gmail: false });
    await t.db
      .insert(s.emailSources)
      .values(
        make.emailSource(reauth.userId, { status: 'needs_reauth', statusReason: 'testing_expiry' }),
      );
    await expect(startScan(reauth.userId)).rejects.toMatchObject({
      code: 'google_reauth_required',
    });
    const scope = await seedScanUser(t.db, { gmail: false });
    await t.db
      .insert(s.emailSources)
      .values(
        make.emailSource(scope.userId, { status: 'needs_reauth', statusReason: 'missing_scope' }),
      );
    await expect(startScan(scope.userId)).rejects.toMatchObject({ code: 'google_scope_missing' });
  });

  it('stale_run_freed_on_start', async () => {
    const { userId, emailSourceId } = await seedScanUser(t.db);
    const stale = make.scanRun(userId, emailSourceId!, {
      status: 'extracting',
      heartbeatAt: new Date(Date.now() - 31 * 60_000),
    });
    await t.db.insert(s.scanRuns).values(stale);
    captureSends();
    const { scanRunId } = await startScan(userId);
    expect(scanRunId).not.toBe(stale.id);
    const old = await scanRow(stale.id);
    expect([old.status, old.errorCode]).toEqual(['failed', 'stale']);
    expect((await scanRow(scanRunId)).trigger).toBe('manual');
  });

  it('a fresh heartbeat is not stale; a queued run that never started is', async () => {
    const { userId, emailSourceId } = await seedScanUser(t.db);
    const live = make.scanRun(userId, emailSourceId!, {
      status: 'listing',
      heartbeatAt: new Date(),
    });
    await t.db.insert(s.scanRuns).values(live);
    expect(await progress.freeStaleRuns(userId)).toEqual([]);
    await t.db
      .update(s.scanRuns)
      .set({ status: 'queued', createdAt: new Date(Date.now() - 40 * 60_000) })
      .where(eq(s.scanRuns.id, live.id));
    expect(await progress.freeStaleRuns(userId)).toEqual([live.id]);
  });

  it('frees the slot when the event cannot be sent', async () => {
    const { userId } = await seedScanUser(t.db);
    const sends = captureSends();
    sends.spy.mockRejectedValueOnce(new Error('inngest down'));
    await expect(startScan(userId)).rejects.toThrow('inngest down');
    const [row] = await t.db.select().from(s.scanRuns).where(eq(s.scanRuns.userId, userId));
    expect([row!.status, row!.errorCode]).toEqual(['failed', 'internal']);
    const retry = await startScan(userId);
    expect(retry.scanRunId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
  });

  it('uses a synthetic Gmail source with fake deps (previews, A11)', async () => {
    setScanConfigForTests({ fakeDeps: true });
    const { userId } = await seedScanUser(t.db, { gmail: false });
    captureSends();
    const { scanRunId } = await startScan(userId);
    const row = await scanRow(scanRunId);
    const [src] = await t.db
      .select()
      .from(s.emailSources)
      .where(eq(s.emailSources.id, row.emailSourceId));
    expect(src).toMatchObject({ externalAccountId: 'fake-scan-source', status: 'active' });
  });
});

describe('server action and routes (D21)', () => {
  it('start_action_returns_codes', async () => {
    const { userId } = await seedScanUser(t.db);
    signIn(userId);
    captureSends();
    const first = await startScanAction();
    expect(first.ok).toBe(true);
    const second = await startScanAction();
    expect(second).toEqual({
      ok: false,
      code: 'scan_active',
      activeScanRunId: first.ok ? first.scanRunId : '',
    });
    const noKey = await seedScanUser(t.db, { llmKey: false });
    signIn(noKey.userId);
    expect(await startScanAction()).toEqual({ ok: false, code: 'llm_key_missing' });
  });

  it('requires a session (T5 stub -> 401)', async () => {
    expect((await postScan(jsonReq({}))).status).toBe(401);
    expect((await getScan(new Request('http://x'), params(crypto.randomUUID()))).status).toBe(401);
    expect((await postCancel(new Request('http://x'), params(crypto.randomUUID()))).status).toBe(
      401,
    );
    await expect(startScanAction()).rejects.toMatchObject({ name: 'UnauthenticatedError' });
  });

  it('POST /api/scans validates the body and passes force', async () => {
    const { userId } = await seedScanUser(t.db);
    signIn(userId);
    captureSends();
    expect((await postScan(jsonReq({ force: 'yes' }))).status).toBe(400);
    expect((await postScan(jsonReq({ subject: 'x' }))).status).toBe(400);
    expect(
      (await postScan(new Request('http://x', { method: 'POST', body: '{nope' }))).status,
    ).toBe(400);
    const res = await postScan(jsonReq({ force: true }));
    expect(res.status).toBe(201);
    const { scanRunId } = (await res.json()) as { scanRunId: string };
    expect((await scanRow(scanRunId)).force).toBe(true);
  });

  it('status_route_owner_only', async () => {
    const owner = await seedScanUser(t.db);
    const other = await seedScanUser(t.db);
    captureSends();
    const { scanRunId } = await startScan(owner.userId);
    signIn(owner.userId);
    const res = await getScan(new Request('http://x'), params(scanRunId));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: scanRunId, status: 'queued', canExtend: false });
    signIn(other.userId);
    expect((await getScan(new Request('http://x'), params(scanRunId))).status).toBe(404);
    expect((await postCancel(new Request('http://x'), params(scanRunId))).status).toBe(404);
    expect((await getScan(new Request('http://x'), params('not-a-uuid'))).status).toBe(404);
    expect(await getScanStatus(other.userId, scanRunId)).toBeNull();
    await expect(cancelScan(other.userId, scanRunId)).rejects.toBeInstanceOf(ScanNotFoundError);
    signIn(owner.userId);
    expect((await postCancel(new Request('http://x'), params(scanRunId))).status).toBe(204);
    expect((await scanRow(scanRunId)).status).toBe('cancelled');
  });

  it('e2e_fake_scan_completes (in-process: POST, pipeline, poll GET)', async () => {
    setScanConfigForTests({ fakeDeps: true, batchSize: 20 });
    setScanDepsForTest(createFakeDeps({ messages: 45 }));
    const { userId } = await seedScanUser(t.db, { gmail: false });
    signIn(userId);
    const sends = captureSends();
    const res = await postScan(jsonReq({}));
    expect(res.status).toBe(201);
    const { scanRunId } = (await res.json()) as { scanRunId: string };
    const poll = async () =>
      (await (await getScan(new Request('http://x'), params(scanRunId))).json()) as {
        status: string;
        messagesDone: number;
        messagesTotal: number;
      };
    expect((await poll()).status).toBe('queued');
    const ev = sends.last('scan.requested');
    await runPipeline({ name: ev.name, data: ev.data });
    expect(await poll()).toMatchObject({
      status: 'succeeded',
      messagesDone: 45,
      messagesTotal: 45,
    });
  });
});

describe('cancelUserScans (T17, D26)', () => {
  it('cancel_user_scans_covers_paused', async () => {
    const { userId, emailSourceId } = await seedScanUser(t.db);
    const paused = make.scanRun(userId, emailSourceId!, {
      status: 'paused_budget',
      heartbeatAt: new Date(),
    });
    const old = make.scanRun(userId, emailSourceId!, { status: 'succeeded' });
    await t.db.insert(s.scanRuns).values([paused, old]);
    const sends = captureSends();
    await cancelUserScans(userId);
    expect((await scanRow(paused.id)).status).toBe('cancelled');
    expect((await scanRow(old.id)).status).toBe('succeeded');
    expect(sends.last('scan.finished').data).toEqual({
      scanRunId: paused.id,
      userId,
      status: 'cancelled',
    });
  });

  it('sends scan.cancel_requested for a running scan', async () => {
    const { userId, emailSourceId } = await seedScanUser(t.db);
    const running = make.scanRun(userId, emailSourceId!, {
      status: 'extracting',
      heartbeatAt: new Date(),
    });
    await t.db.insert(s.scanRuns).values(running);
    const sends = captureSends();
    await cancelUserScans(userId);
    expect(sends.last('scan.cancel_requested').data).toEqual({ scanRunId: running.id, userId });
    const row = await scanRow(running.id);
    expect(row.status).toBe('extracting'); // onScanCancelled finalizes once Inngest cancels the run
    expect(row.cancelRequestedAt).not.toBeNull();
  });
});

describe('progress', () => {
  it('progress_recompute_idempotent', async () => {
    const { userId, emailSourceId } = await seedScanUser(t.db);
    const run = make.scanRun(userId, emailSourceId!, { status: 'extracting' });
    await t.db.insert(s.scanRuns).values(run);
    const statuses = [
      'extracted',
      'extracted',
      'not_flight',
      'failed_llm',
      'pending',
      'skipped_budget',
    ] as const;
    await t.db
      .insert(s.sourceMessages)
      .values(
        statuses.map((parseStatus) =>
          make.sourceMessage(userId, emailSourceId!, { parseStatus, lastSeenScanRunId: run.id }),
        ),
      );
    const a = await progress.refresh(run.id);
    const b = await progress.refresh(run.id);
    expect(a).toEqual(b);
    expect(a).toEqual({ total: 6, done: 3, failed: 1, skippedBudget: 1, pending: 1 });
    const row = await scanRow(run.id);
    expect([row.messagesTotal, row.messagesDone, row.messagesFailed]).toEqual([6, 3, 1]);
    expect(row.heartbeatAt).not.toBeNull();
    expect(progress.toProgressDTO(row, 1)).toMatchObject({
      messagesSkippedBudget: 1,
      errorCode: null,
      canExtend: false,
    });
  });

  it('finalizeFailed keeps the stored fatal code and never overwrites terminal runs', async () => {
    const { userId, emailSourceId } = await seedScanUser(t.db);
    const run = make.scanRun(userId, emailSourceId!, { status: 'extracting' });
    await t.db.insert(s.scanRuns).values(run);
    await progress.abort(run.id, 'llm_quota_exhausted', 'billing');
    expect(await progress.finalizeFailed(run.id, new Error('x'))).toBe('llm_quota_exhausted');
    expect(await progress.finalizeFailed(run.id, new Error('x'))).toBeNull();
    const done = make.scanRun(userId, emailSourceId!, { status: 'succeeded' });
    await t.db.insert(s.scanRuns).values(done);
    expect(await progress.finalizeFailed(done.id)).toBeNull();
    expect((await scanRow(done.id)).status).toBe('succeeded');
  });

  it('canExtend follows the hard cap', () => {
    setScanConfigForTests({ extendMicros: 2_000_000, hardCapMicros: 10_000_000 });
    expect(progress.canExtendBudget({ status: 'paused_budget', budgetMicros: 8_000_000 })).toBe(
      true,
    );
    expect(progress.canExtendBudget({ status: 'paused_budget', budgetMicros: 9_000_000 })).toBe(
      false,
    );
    expect(progress.canExtendBudget({ status: 'extracting', budgetMicros: 2_000_000 })).toBe(false);
  });
});

describe('promoteDepartedCron (D7)', () => {
  it('cron_calls_promote_departed_legs', async () => {
    const { userId, emailSourceId } = await seedScanUser(t.db);
    const oldPause = make.scanRun(userId, emailSourceId!, {
      status: 'paused_budget',
      heartbeatAt: new Date(Date.now() - 25 * 60 * 60_000),
    });
    await t.db.insert(s.scanRuns).values(oldPause);
    captureSends();
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const out = await runFunction(promoteDepartedCron, {
      name: 'inngest/scheduled.timer',
      data: { cron: 'TZ=UTC 30 6 * * *' },
    });
    expect(promoteDepartedLegs).toHaveBeenCalledTimes(1);
    expect(vi.mocked(promoteDepartedLegs).mock.calls[0]![0]).toBeInstanceOf(Date);
    expect(out.result).toEqual({ promoted: 3, skippedNoTz: 1, pausedScansStopped: 1 });
    expect((await scanRow(oldPause.id)).status).toBe('partial');
    expect(promoteDepartedCron.opts.triggers).toEqual([{ cron: 'TZ=UTC 30 6 * * *' }]);
  });
});
