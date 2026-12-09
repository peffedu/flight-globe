import { requireUser } from '@/server/auth/require-user';
import { errorResponse } from '@/server/jobs/http';
import { getScanStatus } from '@/server/jobs/scans';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/scans/:id -> `ScanProgressDTO` (owner only; 404 otherwise). T11 polls it every 2s. */
export async function GET(_req: Request, ctx: RouteContext<'/api/scans/[id]'>): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const dto = await getScanStatus(user.userId, id);
    if (!dto) return Response.json({ code: 'not_found' }, { status: 404 });
    return Response.json(dto, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}
