import test from 'node:test';
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { appAssetSnapshot } from '../scripts/fixture-app-assets.mjs';
import { startWorkerFixture } from '../scripts/fixture-http.mjs';
import { chromium } from './browser-harness.mjs';

test('signed-in Calendar crosses PartnerApp and opens the recorded Tour deal', async t => {
  const day = '2026-10-21';
  const deal = '00000000-0000-4000-8000-000000000001';
  const calls = [];
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      APP_ENV: 'staging',
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: 'true',
      PARTNER_APP: { async fetch(request) {
        const url = new URL(request.url);
        calls.push(url.pathname);
        if (request.headers.get('cookie') !== '__Host-doctorcre_session=calendar-fixture')
          return Response.json({ error: 'unauthorized' }, { status: 401 });
        if (url.pathname === '/auth/session')
          return Response.json({ actor: { slug: 'joe', display: 'Example Partner' }, csrf_token: 'calendar-proof' });
        if (url.pathname === '/api/engine/calendar/critical-dates')
          return Response.json({ schema_version: 'calendar-critical-dates.v1', critical_dates: [], next_steps: [] });
        if (url.pathname === '/api/engine/calendar/meetings')
          return Response.json({ ok: true, schema_version: 'calendar-meetings.v1', meetings: [],
            tours: { state: 'ready', reason: null, items: [
              { id: 'example-tour', deal_id: deal, deal_name: 'Example clinic tour', owner: 'joe',
                planned_on: day, stop_count: 2, open_url: '/deals?deal=' + deal },
            ] } });
        return Response.json({ error: 'not_found' }, { status: 404 });
      } },
    },
  });
  let browser;
  let page;
  let closing = false;
  const pendingRoutes = new Set();
  t.after(async () => {
    closing = true;
    try {
      await page?.unrouteAll({ behavior: 'ignoreErrors' });
      await Promise.allSettled(pendingRoutes);
      await browser?.close();
    } finally {
      await server.close();
    }
  });
  browser = await chromium.launch();
  page = await browser.newPage();
  await page.clock.setFixedTime(new Date('2026-10-21T02:00:00Z'));
  const origin = 'https://doctorcre-app-staging.joe-bookout-carr-us.workers.dev';
  const route = '/calendar?d=2026-10-01&day=2026-10-20';
  const signedOut = await page.request.get(server.origin + route, { maxRedirects: 0 });
  assert.equal(signedOut.status(), 302);
  assert.equal(new URL(signedOut.headers().location).searchParams.get('return_to'), route);
  await page.route('**/*', async handler => {
    if (closing) return handler.abort();
    const pending = proxy(handler);
    pendingRoutes.add(pending);
    try { await pending; } finally { pendingRoutes.delete(pending); }
  });
  async function proxy(handler) {
    const request = handler.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return handler.abort();
    const headers = await request.allHeaders();
    await handler.fulfill({ response: await page.request.fetch(server.origin + url.pathname + url.search, {
      method: request.method(), headers, data: request.postData() ?? undefined, maxRedirects: 0,
    }) });
  }
  await page.context().addCookies([{ name: '__Host-doctorcre_session', value: 'calendar-fixture', url: origin, secure: true }]);
  await page.goto(origin + route);
  await page.locator('#calGrid [data-select-day="' + day + '"]').click();
  const tour = page.locator('#dayPanelBody .cal-day-entry').filter({ hasText: 'Example clinic tour' });
  await expect(tour.getByRole('link')).toHaveAttribute('href', '/deals?deal=' + deal);
  await page.reload();
  await expect(tour).toBeVisible();
  assert.ok(calls.includes('/api/engine/calendar/meetings'));
});
