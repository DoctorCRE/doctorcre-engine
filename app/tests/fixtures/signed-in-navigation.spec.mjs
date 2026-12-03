import { expect, test } from '@playwright/test';
import { ownedServer as startFixtureServer } from '../../test/fixture-probe.ts';

const origin = 'https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev';
test.use({ baseURL: origin });

let server;
test.beforeEach(async ({ page }) => {
  server = await startFixtureServer();
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/auth/session') return route.fulfill({
      json: { actor: { slug: 'joe', display_name: 'Joe' }, csrf_token: 'synthetic-session' },
    });
    if (url.pathname.startsWith('/api/') || url.pathname === '/mcp') return route.fulfill({ json: {} });
    const response = await route.fetch({ url: `${server.url}${url.pathname}${url.search}` });
    return route.fulfill({ response });
  });
});
test.afterEach(() => server?.stop());

test('serves a burst of app asset requests during signed-in navigation', async ({ page }) => {
  await page.goto('/leads');
  const statuses = await page.evaluate(() => Promise.all(
    Array.from({ length: 384 }, async (_, index) => {
      const response = await fetch(`/js/market-map-shell.js?asset=${index}`);
      await response.arrayBuffer();
      return response.status;
    }),
  ));
  expect(statuses.filter(status => status !== 200)).toEqual([]);
});

import '../staging/signed-in.spec.ts';
