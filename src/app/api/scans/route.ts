import { z } from 'zod';
import { requireUser } from '@/server/auth/require-user';
import { errorResponse } from '@/server/jobs/http';
import { startScan } from '@/server/jobs/scans';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ force: z.boolean().optional() });

/** POST /api/scans `{ force?: boolean }` -> 201 `{ scanRunId }` | 409 `{ activeScanRunId }` | 422 `{ code }`. */
export async function POST(req: Request): Promise<Response> {
  try {
    const user = await requireUser();
    const text = await req.text();
    let raw: unknown = {};
    try {
      raw = text.trim() === '' ? {} : JSON.parse(text);
    } catch {
      return Response.json({ code: 'invalid_body' }, { status: 400 });
    }
    const body = Body.safeParse(raw);
    if (!body.success) return Response.json({ code: 'invalid_body' }, { status: 400 });
    const { scanRunId } = await startScan(
      user.userId,
      body.data.force === undefined ? {} : { force: body.data.force },
    );
    return Response.json({ scanRunId }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
