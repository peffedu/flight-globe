import 'server-only';
import { UnauthenticatedError } from '@/server/errors';

export interface SessionUser {
  userId: string;
  email: string;
}

let testUser: (() => Promise<SessionUser>) | undefined;

/**
 * STUB until T5 lands: T5 owns this file and replaces the body with the Auth.js database-session
 * check (`auth()`; redirects pages, throws 401 in handlers). The signature is T5's:
 * `requireUser(): Promise<{ userId: string; email: string }>`.
 *
 * Until then every request is unauthenticated (`UnauthenticatedError` -> HTTP 401), except in tests
 * that install a user with `setRequireUserForTests`.
 */
export async function requireUser(): Promise<SessionUser> {
  if (testUser) return testUser();
  return Promise.reject(new UnauthenticatedError());
}

/** Tests only (T5 keeps an equivalent seam). Pass `undefined` to restore. */
export function setRequireUserForTests(fn: (() => Promise<SessionUser>) | undefined): void {
  testUser = fn;
}
