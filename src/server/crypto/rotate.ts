import 'server-only';
import { and, asc, eq, getTableColumns, gt, isNotNull, like, not, type SQL } from 'drizzle-orm';
import type { Db } from '@/server/db/client';
import { rewrap } from './envelope';
import { DecryptError } from './errors';
import type { KeyProvider } from './keyring';
import { ENCRYPTED_COLUMNS, type EncryptedColumn } from './registry';

export interface RotationCounts {
  /** Values not yet under the active key. */
  stale: number;
  rewrapped: number;
  /** Values that could not be unwrapped (unknown key / auth failure / malformed). */
  failed: number;
}

export interface RotationOptions {
  provider: KeyProvider;
  dryRun?: boolean;
  batchSize?: number;
  columns?: readonly EncryptedColumn[];
}

/**
 * Re-wraps every encrypted value whose kid != active key, in keyset batches (default 500). Data
 * ciphertext is unchanged. Idempotent: values already under the active key are skipped, and each
 * update is guarded on the old value so a concurrent writer wins.
 */
export async function rotateEncryptionKeys(
  db: Db,
  { provider, dryRun = false, batchSize = 500, columns = ENCRYPTED_COLUMNS }: RotationOptions,
): Promise<Record<string, RotationCounts>> {
  const result: Record<string, RotationCounts> = {};
  const activePrefix = `fge1.${provider.activeKeyId}.%`;
  for (const entry of columns) {
    const counts: RotationCounts = { stale: 0, rewrapped: 0, failed: 0 };
    const property = Object.entries(getTableColumns(entry.table)).find(
      ([, col]) => col === entry.column,
    )?.[0];
    if (!property) throw new Error(`${entry.name}: column not found on its table`);
    let lastId: string | undefined;
    for (;;) {
      const conditions: SQL[] = [isNotNull(entry.column), not(like(entry.column, activePrefix))];
      if (lastId !== undefined) conditions.push(gt(entry.idColumn, lastId));
      const rows = (await db
        .select({ id: entry.idColumn, userId: entry.userIdColumn, value: entry.column })
        .from(entry.table)
        .where(and(...conditions))
        .orderBy(asc(entry.idColumn))
        .limit(batchSize)) as { id: string; userId: string; value: string }[];
      if (rows.length === 0) break;
      lastId = rows[rows.length - 1]!.id;
      for (const row of rows) {
        counts.stale += 1;
        let next: string;
        try {
          next = rewrap(
            row.value,
            { userId: row.userId, purpose: entry.purpose, recordId: row.id },
            provider,
          );
        } catch (err) {
          if (err instanceof DecryptError) {
            counts.failed += 1;
            continue;
          }
          throw err;
        }
        if (dryRun) continue;
        await db
          .update(entry.table)
          .set({ [property]: next })
          .where(and(eq(entry.idColumn, row.id), eq(entry.column, row.value)));
        counts.rewrapped += 1;
      }
      if (rows.length < batchSize) break;
    }
    result[entry.name] = counts;
  }
  return result;
}
