/**
 * Runs T3's Inngest functions in-process with `@inngest/test` (InngestTestEngine) on the PGlite
 * test DB and fake ports. The engine does not execute `step.invoke` or send events, so
 * `transformCtx` swaps them for memoized `step.run`s:
 * - `step.invoke(id, { data })` runs `processScanBatch` in a nested engine and returns its result;
 *   a failed child surfaces as a rejected invoke (as Inngest does after the child exhausts retries).
 * - `step.sendEvent(id, payload)` records the payload in `sent`.
 * Retries are not modelled by the engine: a step that throws ends the run (the "exhausted"
 * path is exercised by mocking a step's memoized error via `steps`).
 */
import { InngestTestEngine, mockCtx } from '@inngest/test';
import type { Context, EventPayload } from 'inngest';
import { vi } from 'vitest';
import type { Db } from '@/server/db/client';
import * as s from '@/server/db/schema';
import { inngest } from '@/server/jobs/client';
import { processScanBatch } from '@/server/jobs/scan/batch';
import { scanPipeline } from '@/server/jobs/scan/pipeline';
import type { ScanBatchInputData } from '@/server/jobs/events';
import { insertUser, make } from '../db/factories';

type AnyFn = (...args: unknown[]) => unknown;
type MockedStep = InngestTestEngine.MockedStep;

export interface RunOutput {
  result?: unknown;
  error?: unknown;
  sent: { name: string; data: Record<string, unknown>; id?: string }[];
  batches: { id: string; result?: unknown; error?: unknown }[];
}

export async function runBatch(
  data: ScanBatchInputData,
  steps: MockedStep[] = [],
): Promise<{ result?: unknown; error?: unknown }> {
  const t = new InngestTestEngine({
    function: processScanBatch,
    events: [{ name: 'inngest/function.invoked', data }],
    steps,
  });
  const out = (await t.execute()) as { result?: unknown; error?: unknown };
  return out;
}

export interface PipelineRunOptions {
  /** Mocked steps for every child batch (e.g. a memoized error for one `msg-<id>`). */
  batchSteps?: MockedStep[];
  /** Mocked steps for the pipeline itself. */
  steps?: MockedStep[];
  runId?: string;
}

export async function runFunction(
  fn: InngestTestEngine.Options['function'],
  event: EventPayload,
  opts: PipelineRunOptions = {},
): Promise<RunOutput> {
  const sent: RunOutput['sent'] = [];
  const batches: RunOutput['batches'] = [];
  const memo = new Map<string, Promise<unknown>>();
  const t = new InngestTestEngine({
    function: fn,
    events: [event],
    steps: opts.steps ?? [],
    transformCtx: (raw: Context.Any) => {
      const ctx = mockCtx(raw) as Context.Any & { step: Record<string, AnyFn> };
      const step = ctx.step as unknown as {
        run: (id: string, fn: () => unknown) => Promise<unknown>;
        invoke: AnyFn;
        sendEvent: AnyFn;
      };
      // The engine re-executes parallel branches (and the steps after them) once per branch;
      // Inngest runs each step once. Memoize step bodies by id so the harness matches Inngest.
      const run0 = step.run;
      step.run = (id: string, body: () => unknown) =>
        run0(id, () => {
          let p = memo.get(id);
          if (!p) {
            p = Promise.resolve().then(body);
            memo.set(id, p);
          }
          return p;
        });
      step.invoke = async (id: unknown, invokeOpts: unknown) => {
        const { data } = invokeOpts as { data: ScanBatchInputData };
        const r = (await step.run(String(id), async () => {
          const out = await runBatch(data, opts.batchSteps);
          batches.push({ id: String(id), ...out });
          if (out.error) {
            const e = out.error as { message?: unknown };
            return { __invokeError: typeof e.message === 'string' ? e.message : 'batch failed' };
          }
          return out.result ?? null;
        })) as { __invokeError?: string } | null;
        if (r && typeof r === 'object' && '__invokeError' in r) throw new Error(r.__invokeError);
        return r;
      };
      step.sendEvent = (id: unknown, payload: unknown) =>
        step.run(String(id), () => {
          const list = Array.isArray(payload) ? payload : [payload];
          for (const p of list as RunOutput['sent']) {
            sent.push({ name: p.name, data: p.data, ...(p.id ? { id: p.id } : {}) });
          }
          return { ids: list.map(() => 'test') };
        });
      return ctx;
    },
  });
  const out = (await t.execute()) as { result?: unknown; error?: unknown };
  return { ...out, sent, batches };
}

export function runPipeline(event: EventPayload, opts: PipelineRunOptions = {}) {
  return runFunction(scanPipeline, event, opts);
}

interface SentEvent {
  name: string;
  data: Record<string, unknown>;
  id?: string;
}

/** Captures `inngest.send` calls (outside functions: startScan, resume, cancel, stop). */
export function captureSends() {
  const sent: SentEvent[] = [];
  const spy = vi.spyOn(inngest, 'send').mockImplementation((payload: unknown) => {
    const list = (Array.isArray(payload) ? payload : [payload]) as SentEvent[];
    for (const p of list) sent.push({ name: p.name, data: p.data, ...(p.id ? { id: p.id } : {}) });
    return Promise.resolve({ ids: list.map(() => 'test') });
  });
  return {
    sent,
    spy,
    last(name: string) {
      const found = [...sent].reverse().find((e) => e.name === name);
      if (!found) throw new Error(`no ${name} event sent`);
      return found;
    },
  };
}

/** A user ready to scan: user row + active LLM credential (+ a real-looking Gmail source). */
export async function seedScanUser(db: Db, o: { llmKey?: boolean; gmail?: boolean } = {}) {
  const userId = await insertUser(db);
  if (o.llmKey !== false) await db.insert(s.llmCredentials).values(make.llmCredential(userId));
  let emailSourceId: string | undefined;
  if (o.gmail !== false) {
    const src = make.emailSource(userId);
    await db.insert(s.emailSources).values(src);
    emailSourceId = src.id;
  }
  return { userId, emailSourceId };
}
