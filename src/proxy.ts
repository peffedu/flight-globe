import { NextResponse } from 'next/server';

/**
 * Next 16 proxy (formerly middleware). T1: matcher + pass-through.
 * T5 adds the optimistic session-cookie redirect here; the real check is `requireUser()` in the
 * (app) layout, server actions and route handlers (database sessions, D14).
 */
export function proxy(): NextResponse {
  return NextResponse.next();
}

/**
 * Excluded: Inngest (signature auth, T3), health, Auth.js routes, `/` (landing: `.+` means the
 * bare `/` never matches), T5's signin/auth error pages, static assets, and every (public) route
 * (route groups are not in URLs, so their paths are listed). `/api/gmail/callback` stays matched.
 */
export const config = {
  matcher: [
    '/((?!api/inngest|api/health|api/auth|signin|auth/error|_next/static|_next/image|textures/|fonts/|favicon.ico|robots.txt|privacy|terms|goodbye|waitlist|beta).+)',
  ],
};
