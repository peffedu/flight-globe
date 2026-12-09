import { globSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { config } from '@/proxy';

const root = resolve(import.meta.dirname, '..');
const matchers = config.matcher.map((m) => new RegExp(`^${m}$`));
const isMatched = (path: string) => matchers.some((re) => re.test(path));

// The (public) route group's paths (D14). Pages are added by T17/T18.
const PUBLIC_PATHS = ['/privacy', '/terms', '/goodbye', '/waitlist', '/beta'];

describe('src/proxy.ts matcher', () => {
  it('matcher_excludes_inngest_health_public', () => {
    for (const path of [
      '/',
      '/api/inngest',
      '/api/health',
      '/api/auth/callback/google',
      '/signin',
      '/auth/error',
      '/_next/static/chunks/main.js',
      '/_next/image',
      '/textures/earth.jpg',
      '/favicon.ico',
      '/robots.txt',
      ...PUBLIC_PATHS,
    ]) {
      expect(isMatched(path), path).toBe(false);
    }
  });

  it('matcher_includes_app_routes_and_gmail_callback', () => {
    for (const path of [
      '/globe',
      '/flights',
      '/review',
      '/settings',
      '/admin',
      '/api/gmail/callback',
      '/api/gmail/connect',
      '/api/scans',
    ]) {
      expect(isMatched(path), path).toBe(true);
    }
  });

  it('every_public_page_excluded', () => {
    const pages = globSync('src/app/(public)/**/page.tsx', { cwd: root });
    for (const page of pages) {
      const path =
        '/' +
        page
          .replace(/^src\/app\/\(public\)\/?/, '')
          .replace(/\/?page\.tsx$/, '')
          .split('/')
          .filter((seg) => !/^\(.*\)$/.test(seg))
          .join('/');
      expect(isMatched(path), `${page} -> ${path}`).toBe(false);
    }
  });
});
