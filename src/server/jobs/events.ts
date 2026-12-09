import 'server-only';
import { eventType } from 'inngest';
import { z } from 'zod';
import { SCAN_ERROR_CODES } from '@/server/errors';

/**
 * Typed Inngest events (T3). Naming: `<noun>.<verb_past>` for facts, `<noun>.<verb>_requested`
 * for commands. Payloads carry ids only: **no email content, tokens or keys ever go in events**.
 * Every schema is strict, so an extra field (e.g. a subject or body) is rejected by `validate()`.
 *
 * The SDK rejects schemas whose input and output types differ, so there are no zod `.default()`s:
 * senders always pass `force` and `resumeSeq` explicitly (`scan.requested` always has resumeSeq 0).
 */
export const ScanWindowSchema = z.strictObject({
  after: z.iso.datetime({ offset: true }),
  before: z.iso.datetime({ offset: true }),
}); // received-date window, D20
export type ScanWindow = z.infer<typeof ScanWindowSchema>;

export const ScanRequestedData = z.strictObject({
  scanRunId: z.uuid(),
  userId: z.string().min(1),
  emailSourceId: z.uuid(),
  window: ScanWindowSchema,
  force: z.boolean(),
  resumeSeq: z.literal(0),
});
export const scanRequested = eventType('scan.requested', { schema: ScanRequestedData });

/** A2: after a budget pause. The pipeline loads window, source and `force` from the row. */
export const ScanResumeRequestedData = z.strictObject({
  scanRunId: z.uuid(),
  userId: z.string().min(1),
  resumeSeq: z.number().int().min(1),
});
export const scanResumeRequested = eventType('scan.resume_requested', {
  schema: ScanResumeRequestedData,
});

export const ScanCancelRequestedData = z.strictObject({
  scanRunId: z.uuid(),
  userId: z.string().min(1),
});
export const scanCancelRequested = eventType('scan.cancel_requested', {
  schema: ScanCancelRequestedData,
});

export const SCAN_FINISHED_STATUSES = [
  'succeeded',
  'partial',
  'paused_budget',
  'failed',
  'cancelled',
] as const;
export const ScanFinishedData = z.strictObject({
  scanRunId: z.uuid(),
  userId: z.string().min(1),
  status: z.enum(SCAN_FINISHED_STATUSES),
  errorCode: z.enum(SCAN_ERROR_CODES).optional(),
});
/** Consumed by T16 (metrics, problem prompts). */
export const scanFinished = eventType('scan.finished', { schema: ScanFinishedData });
export type ScanFinishedPayload = z.infer<typeof ScanFinishedData>;

/** T15 "Retry" on one message. */
export const MessageRetryRequestedData = z.strictObject({
  userId: z.string().min(1),
  sourceMessageId: z.uuid(),
  forceModel: z.enum(['strong']).optional(),
});
export const messageRetryRequested = eventType('message.retry_requested', {
  schema: MessageRetryRequestedData,
});

/** `processScanBatch` input, `step.invoke()` only. */
export const ScanBatchInput = z.strictObject({
  scanRunId: z.uuid(),
  userId: z.string().min(1),
  emailSourceId: z.uuid(),
  sourceMessageIds: z.array(z.uuid()).min(1).max(100),
  force: z.boolean(),
});
export type ScanBatchInputData = z.infer<typeof ScanBatchInput>;

/** Event id for `scan.finished`, so a retried emit step never double-counts in T16. */
export function scanFinishedEventId(scanRunId: string, status: string, resumeSeq = 0): string {
  return `${scanRunId}-finished-${status}-${resumeSeq}`;
}
