import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { appAssetSnapshot } from '../scripts/fixture-app-assets.mjs';
import { startWorkerFixture } from '../scripts/fixture-http.mjs';
import { chromium } from './browser-harness.mjs';

const deal = { id: '11111111-1111-4111-8111-111111111111', name: 'Demo tour deal', owner: 'joe', phase: 'research' };
const tourId = '22222222-2222-4222-8222-222222222222';
const address = '100 Example Way';
const propertyId = '33333333-3333-4333-8333-333333333333';
const properties = [{ id: propertyId, name: null, address }];
const toursPath = `/api/engine/deals/${deal.id}/tours`;
const detailPath = `${toursPath}/${tourId}`;
const plannedOn = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
const plannedLabel = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(plannedOn));
const notes = 'Bring the updated sample floor plan.';

async function engineTours(t, { holdSave = false, listUnavailable = false } = {}) {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const writes = [];
  let tour;
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      ENGINE_ROUTING: { get: async key => key === 'deal-tours-from-engine' ? 'on' : null },
      PARTNER_APP: { fetch: async request => {
        const { pathname } = new URL(request.url);
        if (pathname === '/auth/session') return Response.json({ actor: { slug: 'joe' }, csrf_token: 'synthetic' });
        if (pathname === '/api/engine/deals') return Response.json({ schema_version: 'local-deals-board.v2', actor: 'joe', deals: [deal] });
        if (pathname === `/api/engine/deals/${deal.id}`) return Response.json({ ...deal, deal_id: deal.id, properties, email_follow_ups: [] });
        if (pathname === detailPath && tour) return Response.json(tour);
        if (pathname === toursPath && request.method === 'GET') return listUnavailable
          ? Response.json({ error: 'synthetic_unavailable' }, { status: 503 })
          : Response.json({ tours: tour ? [tour] : [], past_tours: [] });
        if (pathname === toursPath && request.method === 'POST') {
          const body = await request.json();
          writes.push(body);
          started.resolve();
          if (holdSave) await release.promise;
          tour = { id: tourId, deal_id: deal.id, revision: 1, planned_on: body.planned_on, notes: body.notes,
            completed_activity_id: null, cancelled_at: null,
            stops: [{ property_id: propertyId, name: null, address, position: 1 }] };
          return Response.json({ id: tourId, revision: tour.revision }, { status: 201 });
        }
        return new Response(null, { status: 404 });
      } },
    },
  });
  t.after(async () => { release.resolve(); await server.close(); });
  return { url: server.origin, started: started.promise, release: release.resolve, writes,
    restoreList() { listUnavailable = false; } };
}

async function plan(page, url) {
  page.setDefaultTimeout(5000);
  await page.route(target => target.origin !== url, route => route.abort());
  await page.goto(url + '/deals?mode=live');
  await page.locator('.card-open').filter({ hasText: deal.name }).click();
  await page.getByRole('tab', { name: 'Tours', exact: true }).or(page.getByRole('button', { name: 'Plan a tour' })).filter({ visible: true }).click();
  await page.getByText('No planned tours.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Plan tour', exact: true }).click();
  await page.getByLabel('Tour date').fill(plannedOn);
  await page.getByRole('button', { name: `Add ${address}`, exact: true }).click();
  await page.getByLabel('Tour notes (optional)').fill(notes);
  assert.match(await page.getByRole('list', { name: 'Tour stops' }).innerText(), /100 Example Way/);
}

async function assertSaved(page) {
  await page.getByRole('list', { name: 'Tour stops' }).getByText(address, { exact: true }).waitFor();
  await page.getByText(notes, { exact: true }).waitFor();
  assert.equal(await page.locator('.tour-plan[open]').count(), 1);
}

describe('test/deal-tours-browser.test.mjs', () => {
test('deal Tours lists, opens, starts and recovers on the fixture server', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [390, 1440]) await t.test(String(width), async t => {
    const { url, writes } = await engineTours(t);
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await plan(page, url);
      await page.getByRole('button', { name: 'Save tour', exact: true }).click();
      await assertSaved(page);
      assert.equal(writes.length, 1);
      assert.deepEqual(writes[0].stops, [{ property_id: propertyId }]);
      assert.equal(writes[0].planned_on, plannedOn);
      assert.equal(writes[0].notes, notes);
      await page.reload();
      await page.getByRole('tab', { name: 'Tours', exact: true }).or(page.getByRole('button', { name: 'Plan a tour' })).filter({ visible: true }).click();
      await page.locator('.tour-plan > summary').filter({ hasText: plannedLabel }).click();
      await assertSaved(page);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(writes.length, 1);
    } finally {
      await page.close();
    }
  });
});

test('Tours settles a failed list read and reloads inside the same deal', async t => {
  const { url, restoreList } = await engineTours(t, { listUnavailable: true });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route(target => target.origin !== url, route => route.abort());
  await page.goto(`${url}/deals?deal=${deal.id}&tab=tours&mode=live`);
  await page.getByText('Could not load tours.', { exact: true }).waitFor();
  const reload = page.getByRole('button', { name: 'Reload tours', exact: true });
  await reload.click();
  await reload.waitFor();
  restoreList();
  await reload.click();
  await page.getByText('No planned tours.', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('deal'), deal.id);
});

test('creation and pending-write departures preserve history and saved notes', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [390, 1440]) await t.test(`${width} pending keep`, async t => {
    const { url, started, release, writes } = await engineTours(t, { holdSave: true });
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await plan(page, url);
      await page.getByRole('button', { name: 'Save tour', exact: true }).click();
      await started;
      const tourUrl = page.url();
      const asked = page.waitForEvent('dialog');
      const navigation = page.goBack();
      const prompt = await asked;
      assert.match(prompt.message(), /discard the unsaved edits/);
      await prompt.dismiss();
      await navigation;
      await page.waitForURL(tourUrl);
      assert.equal(await page.getByLabel('Tour notes (optional)').inputValue(), notes);
      release();
      await assertSaved(page);
      await page.goBack();
      await page.locator('.card-open').filter({ hasText: deal.name }).waitFor();
      await page.goForward();
      await page.getByRole('tab', { name: 'Tours', exact: true }).or(page.getByRole('button', { name: 'Plan a tour' })).filter({ visible: true }).click();
      await page.locator('.tour-plan > summary').filter({ hasText: plannedLabel }).click();
      await assertSaved(page);
      assert.equal(writes.length, 1);
    } finally {
      release();
      await page.close();
    }
  });
});
});
