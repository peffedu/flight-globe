import { requireUser } from '@/server/auth/require-user';
import { errorResponse } from '@/server/jobs/http';
import { cancelScan } from '@/server/jobs/scans';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/scans/:id/cancel -> 204 (no-op on finished scans; 404 for other users' scans). */
export async function POST(
  _req: Request,
  ctx: RouteContext<'/api/scans/[id]/cancel'>,
): Promise<Response> {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    await cancelScan(user.userId, id);
    return new Response(null, { status: 204 });
  } catch (err) {
    return errorResponse(err);
  }
}
