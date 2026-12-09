import { expect, test } from '@playwright/test';

test('health_ok', async ({ request }) => {
  const res = await request.get('/api/health');
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { ok: boolean };
  expect(body.ok).toBe(true);
});

test('landing_renders', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('landing-title')).toHaveText('Flight Globe');
});

test('app_routes_exist', async ({ request }) => {
  // T5 changes these to redirect to sign-in; until then they render placeholders.
  for (const path of ['/globe', '/flights', '/review', '/settings', '/admin']) {
    const res = await request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBeLessThan(500);
  }
});

test('fonts_and_tokens_loaded', async ({ page }) => {
  await page.goto('/');
  const fontFamily = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
  expect(fontFamily).toMatch(/Barlow/i);
  const route = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--route').trim(),
  );
  expect(route).not.toBe('');
});
