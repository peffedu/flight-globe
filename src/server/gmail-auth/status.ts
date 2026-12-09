import 'server-only';
import { and, desc, eq, ne } from 'drizzle-orm';
import { db } from '@/server/db/client';
import { emailSources } from '@/server/db/schema';
import { ScanAbortError } from '@/server/errors';

/**
 * SEAM until T5 lands: T5 owns this file (`getGmailConnectionStatus`, `assertGmailReadyForScan`)
 * and replaces this body, adding the `gmailAccessExpiry < now + 1h` check. Called by T3's
 * `startScan` and mapped to HTTP 422 (`ScanPreconditionError`).
 *
 * none / disconnected / revoked -> `source_disconnected`; needs_reauth + missing_scope ->
 * `google_scope_missing`; other needs_reauth -> `google_reauth_required`.
 */
export async function assertGmailReadyForScan(userId: string): Promise<{ emailSourceId: string }> {
  const [source] = await db
    .select({ id: emailSources.id, status: emailSources.status, reason: emailSources.statusReason })
    .from(emailSources)
    .where(
      and(
        eq(emailSources.userId, userId),
        eq(emailSources.provider, 'gmail'),
        ne(emailSources.externalAccountId, 'fake-scan-source'),
      ),
    )
    .orderBy(desc(emailSources.updatedAt))
    .limit(1);
  if (!source || source.status === 'disconnected' || source.status === 'revoked') {
    throw new ScanAbortError('source_disconnected');
  }
  if (source.status === 'needs_reauth') {
    throw new ScanAbortError(
      source.reason === 'missing_scope' ? 'google_scope_missing' : 'google_reauth_required',
    );
  }
  return { emailSourceId: source.id };
}
