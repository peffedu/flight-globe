import { readFileSync, globSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FATAL_CODES, SCAN_ERROR_CODES, ScanAbortError, UnknownModelPrice } from '@/server/errors';
import {
  ScanBatchInput,
  messageRetryRequested,
  scanCancelRequested,
  scanFinished,
  scanRequested,
  scanResumeRequested,
} from '@/server/jobs/events';
import { defaultScanWindow, subtractMonthsUtc } from '@/server/jobs/window';
import { functions } from '@/server/jobs/functions';
import { SCAN_PIPELINE_FUNCTION_ID } from '@/server/jobs/scan/cancelled';

const RUN = '7b0c2f5e-3b8f-4c1e-9a4d-2f6b8e1c0a11';
const SRC = '0f8e1b2c-4d5a-4e6f-8a9b-0c1d2e3f4a5b';
const MSG = 'c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f';
const WINDOW = { after: '2025-11-08T00:00:00.000Z', before: '2026-12-08T00:00:00.000Z' };

describe('errors.ts (D16)', () => {
  it('error_codes_cover_fatal_codes', () => {
    for (const code of FATAL_CODES) expect(SCAN_ERROR_CODES).toContain(code);
    expect(SCAN_ERROR_CODES).toEqual(
      expect.arrayContaining(['batch_failures', 'stale', 'internal']),
    );
    expect(new Set(SCAN_ERROR_CODES).size).toBe(SCAN_ERROR_CODES.length);
  });

  it('unknown_model_price_is_fatal', () => {
    const err = new UnknownModelPrice('claude-unpriced-9');
    expect(err).toBeInstanceOf(ScanAbortError);
    expect(err.code).toBe('llm_model_unpriced');
    expect(err.message).toContain('claude-unpriced-9');
  });

  it('no_other_error_vocabulary', () => {
    // Every `class X extends Error` in src/server lives in errors.ts, except crypto's DecryptError /
    // KeyConfigError, which T5/T6 map onto errors.ts codes (T2 handoff).
    const root = resolve(import.meta.dirname, '../..');
    const offenders = globSync('src/**/*.{ts,tsx}', { cwd: root })
      .filter((f) => !f.endsWith('.test.ts'))
      .filter((f) => f !== 'src/server/errors.ts' && f !== 'src/server/crypto/errors.ts')
      .filter((f) =>
        /class\s+\w+\s+extends\s+\w*Error\b/.test(readFileSync(resolve(root, f), 'utf8')),
      );
    expect(offenders).toEqual([]);
  });
});

describe('events (ids only)', () => {
  const valid = {
    scanRunId: RUN,
    userId: 'user-1',
    emailSourceId: SRC,
    window: WINDOW,
    force: false,
    resumeSeq: 0 as const,
  };

  it('accepts the documented payloads', async () => {
    await expect(scanRequested.create(valid).validate()).resolves.toBeUndefined();
    await expect(
      scanResumeRequested.create({ scanRunId: RUN, userId: 'u', resumeSeq: 1 }).validate(),
    ).resolves.toBeUndefined();
    await expect(
      scanCancelRequested.create({ scanRunId: RUN, userId: 'u' }).validate(),
    ).resolves.toBeUndefined();
    await expect(
      scanFinished
        .create({ scanRunId: RUN, userId: 'u', status: 'failed', errorCode: 'llm_key_invalid' })
        .validate(),
    ).resolves.toBeUndefined();
    await expect(
      messageRetryRequested.create({ userId: 'u', sourceMessageId: MSG }).validate(),
    ).resolves.toBeUndefined();
  });

  it('events_reject_extra_pii_fields', async () => {
    const extras = [
      { subject: 'Your flight to Paris' },
      { body: 'Dear traveler, confirmation QZ4417' },
      { accessToken: 'ya29.fake' },
      { apiKey: 'sk-ant-fake' },
    ];
    for (const extra of extras) {
      const evt = scanRequested.create({ ...valid, ...extra });
      await expect(evt.validate(), JSON.stringify(extra)).rejects.toThrow();
    }
    await expect(
      scanFinished
        .create({ scanRunId: RUN, userId: 'u', status: 'failed', body: 'x' } as never)
        .validate(),
    ).rejects.toThrow();
    expect(
      ScanBatchInput.safeParse({
        scanRunId: RUN,
        userId: 'u',
        emailSourceId: SRC,
        sourceMessageIds: [MSG],
        force: false,
        text: 'email text',
      }).success,
    ).toBe(false);
    // and the schemas themselves declare no content-bearing fields
    const json = JSON.stringify(
      [
        scanRequested,
        scanResumeRequested,
        scanCancelRequested,
        scanFinished,
        messageRetryRequested,
      ].map((e) => Object.keys((e.schema as unknown as { shape: object }).shape)),
    );
    expect(json).not.toMatch(/subject|body|text|token|key|address|from/i);
  });

  it('rejects unknown error codes and non-uuid ids', async () => {
    await expect(
      scanFinished
        .create({ scanRunId: RUN, userId: 'u', status: 'failed', errorCode: 'oops' as never })
        .validate(),
    ).rejects.toThrow();
    await expect(
      scanRequested.create({ ...valid, scanRunId: 'nope' }).validate(),
    ).rejects.toThrow();
  });
});

describe('window (D20)', () => {
  it('default_window_13_months', () => {
    const now = new Date('2026-12-08T10:00:00.000Z');
    expect(defaultScanWindow(now)).toEqual({
      after: '2025-11-08T10:00:00.000Z',
      before: '2026-12-08T10:00:00.000Z',
    });
  });

  it('clamps the day of month', () => {
    expect(subtractMonthsUtc(new Date('2026-03-31T00:00:00Z'), 1).toISOString()).toBe(
      '2026-02-28T00:00:00.000Z',
    );
    expect(subtractMonthsUtc(new Date('2025-01-15T00:00:00Z'), 13).toISOString()).toBe(
      '2023-12-15T00:00:00.000Z',
    );
  });
});

describe('functions', () => {
  it('registers the four functions with stable ids', () => {
    expect(functions.map((f) => f.id('flight-globe'))).toEqual([
      'flight-globe-scan-pipeline',
      'flight-globe-scan-process-batch',
      'flight-globe-scan-on-cancelled',
      'flight-globe-legs-promote-departed',
    ]);
    // onScanCancelled filters on this id
    expect(functions[0]!.id('flight-globe')).toBe(SCAN_PIPELINE_FUNCTION_ID);
  });
});

describe('getScanDeps', () => {
  it('fake deps with SCAN_FAKE_DEPS=1, else refuses until T7/T8/T9 wire real adapters', async () => {
    const { getScanDeps, setScanDepsForTest } = await import('@/server/jobs/scan/deps');
    const { setScanConfigForTests } = await import('@/server/jobs/config');
    const { NonRetriableError } = await import('inngest');
    try {
      setScanConfigForTests({ fakeDeps: true });
      const a = getScanDeps();
      expect(a).toBe(getScanDeps());
      expect(a).toHaveProperty('calls');
      setScanConfigForTests({ fakeDeps: false });
      expect(() => getScanDeps()).toThrow(NonRetriableError);
      const injected = { lister: a.lister, processor: a.processor, reconciler: a.reconciler };
      setScanDepsForTest(injected);
      expect(getScanDeps()).toBe(injected);
    } finally {
      setScanDepsForTest(undefined);
      setScanConfigForTests(undefined);
    }
  });
});
