import { serve } from 'inngest/next';
import { inngest } from '@/server/jobs/client';
import { functions } from '@/server/jobs/functions';

// Inngest authenticates by request signature, so `/api/inngest` is excluded from the proxy matcher
// (T1, D14). Vercel Fluid compute: Hobby and Pro both allow 300s.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export const { GET, POST, PUT } = serve({ client: inngest, functions });
