import 'server-only';
import {
  ScanConflictError,
  ScanNotFoundError,
  ScanPreconditionError,
  ScanStateError,
  UnauthenticatedError,
} from '@/server/errors';

/**
 * Maps `src/server/errors.ts` classes to scan API responses (D21): 401 unauthenticated, 404
 * missing or foreign scan, 409 `{ activeScanRunId }` or `{ code }`, 422 `{ code }`. Anything else
 * is logged and returns 500 `{ code: 'internal' }` without details.
 */
export function errorResponse(err: unknown): Response {
  if (err instanceof UnauthenticatedError) {
    return Response.json({ code: 'unauthenticated' }, { status: 401 });
  }
  if (err instanceof ScanNotFoundError)
    return Response.json({ code: 'not_found' }, { status: 404 });
  if (err instanceof ScanConflictError) {
    return Response.json(
      { code: 'scan_active', activeScanRunId: err.activeScanRunId },
      { status: 409 },
    );
  }
  if (err instanceof ScanStateError) return Response.json({ code: err.code }, { status: 409 });
  if (err instanceof ScanPreconditionError) {
    return Response.json({ code: err.code }, { status: 422 });
  }
  console.error('[api/scans] unexpected error:', err instanceof Error ? err.name : typeof err);
  return Response.json({ code: 'internal' }, { status: 500 });
}
