import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/server/db/client';
import { emailSources, scanRuns, sourceMessages } from '@/server/db/schema';
import { BudgetExceededError, MessageError, ScanAbortError, type FatalCode } from '@/server/errors';
import { CURRENT_EXTRACTOR_VERSION } from '@/server/extraction/version';
import { DONE_STATUSES } from '../progress';
import type { MessageOutcome, ScanContext, ScanDeps } from './ports';

/**
 * Fake scan ports (T3) for tests and `SCAN_FAKE_DEPS=1` (dev, e2e, Vercel previews; rejected in
 * production by T1 `assertDeployEnv`). They touch only the DB, never Gmail or an LLM, and store no
 * content: `extraction` is a marker object.
 *
 * Message `i` (0-based, in list order) is `provider_message_id = fake-<i>`. Knobs:
 * - `messages` candidates over pages of `pageSize`;
 * - `failRate`: deterministic share of messages that throw a plain error (retried, then exhausted);
 * - `failOn`: indexes that throw a plain error; `messageErrorOn`: indexes that throw `MessageError`;
 * - `fatalOn`: `ScanAbortError(code)` on message `index`;
 * - `budgetExceededOn`: `BudgetExceededError` on message `index` while the run's `resume_seq` is 0,
 *   so a resumed run gets past it.
 */
export interface FakeScanOptions {
  messages: number;
  pageSize: number;
  failRate: number;
  failOn: number[];
  messageErrorOn: number[];
  fatalOn?: { index: number; code: FatalCode };
  budgetExceededOn?: number;
}

export interface FakeScanCalls {
  listPage: number;
  process: number;
  reconcile: number;
  processedIndexes: number[];
}

export interface FakeScanDeps extends ScanDeps {
  options: FakeScanOptions;
  calls: FakeScanCalls;
  resetCalls(): void;
}

export const FAKE_PROVIDER_PREFIX = 'fake-';
export const FAKE_EXTERNAL_ACCOUNT_ID = 'fake-scan-source';

const DEFAULTS: FakeScanOptions = {
  messages: 45,
  pageSize: 20,
  failRate: 0,
  failOn: [],
  messageErrorOn: [],
};

/** Deterministic pseudo-random in [0, 1) per index. */
function unitHash(i: number): number {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function indexOf(providerMessageId: string): number {
  return Number(providerMessageId.slice(FAKE_PROVIDER_PREFIX.length));
}

export function createFakeDeps(opts: Partial<FakeScanOptions> = {}): FakeScanDeps {
  const options: FakeScanOptions = { ...DEFAULTS, ...opts };
  const calls: FakeScanCalls = { listPage: 0, process: 0, reconcile: 0, processedIndexes: [] };

  return {
    options,
    calls,
    resetCalls() {
      Object.assign(calls, { listPage: 0, process: 0, reconcile: 0, processedIndexes: [] });
    },

    lister: {
      async listPage(ctx: ScanContext, cursor: string | null) {
        calls.listPage += 1;
        const start = cursor === null ? 0 : Number(cursor);
        const end = Math.min(start + options.pageSize, options.messages);
        const after = Date.parse(ctx.window.after);
        const span = Math.max(Date.parse(ctx.window.before) - after, 1);
        const rows = [];
        for (let i = start; i < end; i += 1) {
          rows.push({
            userId: ctx.userId,
            emailSourceId: ctx.emailSourceId,
            provider: 'gmail' as const,
            providerMessageId: `${FAKE_PROVIDER_PREFIX}${i}`,
            providerThreadId: `${FAKE_PROVIDER_PREFIX}thread-${i}`,
            internalDate: new Date(after + Math.floor((span * (i + 1)) / (options.messages + 1))),
            senderDomain: 'fake-air.test',
            firstSeenScanRunId: ctx.scanRunId,
            lastSeenScanRunId: ctx.scanRunId,
          });
        }
        if (rows.length > 0) {
          await db
            .insert(sourceMessages)
            .values(rows)
            .onConflictDoUpdate({
              target: [
                sourceMessages.userId,
                sourceMessages.emailSourceId,
                sourceMessages.providerMessageId,
              ],
              set: { lastSeenScanRunId: ctx.scanRunId },
            });
        }
        return { upserted: rows.length, nextCursor: end < options.messages ? String(end) : null };
      },
    },

    processor: {
      async process(ctx: ScanContext, sourceMessageId: string): Promise<MessageOutcome> {
        calls.process += 1;
        const [msg] = await db
          .select()
          .from(sourceMessages)
          .where(and(eq(sourceMessages.id, sourceMessageId), eq(sourceMessages.userId, ctx.userId)))
          .limit(1);
        if (!msg) throw new MessageError('failed_fetch', 'gmail_not_found');
        if (
          !ctx.force &&
          msg.extractorVersion === CURRENT_EXTRACTOR_VERSION &&
          (DONE_STATUSES as readonly string[]).includes(msg.parseStatus)
        ) {
          return { parseStatus: msg.parseStatus };
        }
        const i = indexOf(msg.providerMessageId);
        calls.processedIndexes.push(i);
        if (options.fatalOn?.index === i) {
          throw new ScanAbortError(options.fatalOn.code, 'fake fatal');
        }
        if (options.budgetExceededOn === i) {
          const [run] = await db
            .select({ resumeSeq: scanRuns.resumeSeq, budgetMicros: scanRuns.budgetMicros })
            .from(scanRuns)
            .where(eq(scanRuns.id, ctx.scanRunId));
          if ((run?.resumeSeq ?? 0) === 0) {
            throw new BudgetExceededError(
              ctx.scanRunId,
              run?.budgetMicros ?? 0,
              run?.budgetMicros ?? 0,
            );
          }
        }
        if (options.messageErrorOn.includes(i)) {
          throw new MessageError('failed_llm', 'llm_invalid_output');
        }
        if (options.failOn.includes(i) || unitHash(i) < options.failRate) {
          throw new Error('fake_fetch_failed');
        }
        const parseStatus = i % 5 === 4 ? 'not_flight' : 'extracted';
        await db
          .update(sourceMessages)
          .set({
            parseStatus,
            parseReason: null,
            kind: parseStatus === 'extracted' ? 'receipt' : 'not_flight',
            extraction: parseStatus === 'extracted' ? { fake: true, legs: 1 } : null,
            extractorId: 'fake@1',
            extractorVersion: CURRENT_EXTRACTOR_VERSION,
            attempts: sql`${sourceMessages.attempts} + 1`,
            parsedAt: new Date(),
          })
          .where(eq(sourceMessages.id, sourceMessageId));
        return { parseStatus, legCandidates: parseStatus === 'extracted' ? 1 : 0 };
      },
    },

    reconciler: {
      async reconcile(ctx: ScanContext) {
        calls.reconcile += 1;
        const [r] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(sourceMessages)
          .where(
            and(
              eq(sourceMessages.userId, ctx.userId),
              eq(sourceMessages.emailSourceId, ctx.emailSourceId),
              eq(sourceMessages.parseStatus, 'extracted'),
            ),
          );
        return { legsCreated: 0, legsUpdated: 0, legsUnchanged: r?.n ?? 0, conflicts: 0 };
      },
    },
  };
}

/**
 * With fake deps there is no Gmail connection (previews cannot connect Gmail, A11), so scans run
 * against a synthetic active `gmail` source, created on first use.
 */
export async function ensureFakeEmailSource(userId: string): Promise<{ emailSourceId: string }> {
  const [row] = await db
    .insert(emailSources)
    .values({
      userId,
      provider: 'gmail',
      externalAccountId: FAKE_EXTERNAL_ACCOUNT_ID,
      address: 'fake-scan@example.test',
      status: 'active',
    })
    .onConflictDoUpdate({
      target: [emailSources.userId, emailSources.provider, emailSources.externalAccountId],
      set: { status: 'active' },
    })
    .returning({ id: emailSources.id });
  if (!row) throw new Error('ensureFakeEmailSource: no row');
  return { emailSourceId: row.id };
}
