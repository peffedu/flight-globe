'use server';

import { requireUser } from '@/server/auth/require-user';
import { ScanConflictError, ScanPreconditionError, type FatalCode } from '@/server/errors';
import { startScan } from '@/server/jobs/scans';

export type StartScanActionResult =
  | { ok: true; scanRunId: string }
  | { ok: false; code: 'scan_active'; activeScanRunId: string }
  | { ok: false; code: FatalCode };

/** The Scan button's server action (D21; T11 calls it). */
export async function startScanAction(): Promise<StartScanActionResult> {
  const user = await requireUser();
  try {
    const { scanRunId } = await startScan(user.userId);
    return { ok: true, scanRunId };
  } catch (err) {
    if (err instanceof ScanConflictError) {
      return { ok: false, code: 'scan_active', activeScanRunId: err.activeScanRunId };
    }
    if (err instanceof ScanPreconditionError) return { ok: false, code: err.code };
    throw err;
  }
}
