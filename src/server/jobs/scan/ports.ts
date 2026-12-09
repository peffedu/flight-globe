import 'server-only';
import type { ParseReason, ParseStatus } from '@/domain/flight';

/**
 * Scan step bodies are ports (T3). T7 implements `CandidateLister` and the fetch half of
 * `MessageProcessor`, T8 the extraction half, T9 `Reconciler`. Until they land the pipeline runs
 * on `fakes.ts` (`SCAN_FAKE_DEPS=1`, tests).
 *
 * Rules for implementations (Vercel timeouts, T3):
 * - one message per `process` call: target < 60s, hard limit < 300s (LLM client timeout 120s);
 * - `listPage` handles one Gmail page (<= 500 ids, `messages.list` only);
 * - `reconcile` finishes < 120s at 3000 messages (bulk loads, no N+1);
 * - return values stay small (counts/ids). Never return message text.
 * - throw only `src/server/errors.ts` classes (D16); anything else is retried as transient.
 */
export interface ScanContext {
  scanRunId: string;
  userId: string;
  emailSourceId: string; // T7 calls getGoogleAccessToken(ctx.emailSourceId) (D24)
  window: { after: string; before: string }; // ISO instants, email received date (D20)
  force: boolean;
}

/**
 * T7. One page of candidates per call. Upserts `source_messages` itself on
 * `(user_id, email_source_id, provider_message_id)` with
 * `ON CONFLICT DO UPDATE SET last_seen_scan_run_id = ctx.scanRunId` (never duplicating), and sets
 * `first_seen_scan_run_id` on insert only.
 */
export interface CandidateLister {
  listPage(
    ctx: ScanContext,
    cursor: string | null,
  ): Promise<{ upserted: number; nextCursor: string | null }>;
}

/** Both from T2 flight.ts (D4, A16). */
export interface MessageOutcome {
  parseStatus: ParseStatus;
  parseReason?: ParseReason;
  legCandidates?: number;
}

/**
 * T7 (fetch, truncate, dedup) composed with T8 (extract). Idempotent per `sourceMessageId`: returns
 * the stored status when `parse_status` is terminal, `extractor_version` is current and not
 * `force`; otherwise replaces `source_messages.extraction` in one transaction (D5). Writes
 * `parse_status` itself. Budget denial (T16 `BudgetExceededError`) is caught by T8, which marks the
 * message `skipped_budget` / `budget_exhausted` and returns that outcome.
 */
export interface MessageProcessor {
  process(ctx: ScanContext, sourceMessageId: string): Promise<MessageOutcome>;
}

export interface ReconcileResult {
  legsCreated: number;
  legsUpdated: number;
  legsUnchanged: number;
  conflicts: number;
}

/**
 * T9. Rebuilds bookings/legs from all extractions. Deterministic, idempotent; never overwrites
 * `userEdited` fields or tombstones. Derives `scanWindowStart` from `ctx.window.after`.
 */
export interface Reconciler {
  reconcile(ctx: ScanContext): Promise<ReconcileResult>;
}

export interface ScanDeps {
  lister: CandidateLister;
  processor: MessageProcessor;
  reconciler: Reconciler;
}
