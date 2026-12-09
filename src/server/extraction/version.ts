import 'server-only';

/**
 * Version of the extraction pipeline (prompts, schemas, rules). T3's `select-work` reprocesses
 * every message whose `source_messages.extractor_version` differs from this value.
 *
 * Seam owned by T8: T8 bumps the value whenever extraction output changes and re-exports it from
 * `src/server/extraction/extract.ts` (T8 spec). T3 imports it from here so the pipeline works
 * before T8 lands.
 */
export const CURRENT_EXTRACTOR_VERSION = 'v0';
