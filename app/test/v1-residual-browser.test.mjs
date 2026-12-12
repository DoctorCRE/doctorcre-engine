// PR184 V1 residual controls and the Updates audit (findings 15, 21, 25b),
// exercised through each page's real boot: the shipped modules load in
// Chromium and only the in-memory fixture adapter is wrapped with synthetic
// hooks. No page source is sliced, and no request leaves the machine.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, settles } from './browser-harness.mjs';
import { ownedFixtureServer as fixtureServer } from './fixture-probe.ts';

let server, origin;
before(async () => { server = await fixtureServer(); origin = server.origin; });
after(() => server?.close());

const viewports = [{ width: 1440, height: 960 }, { width: 390, height: 844 }];

async function open(t, { viewport = viewports[0], reducedMotion = 'no-preference', hooks = '', init = () => {} } = {}) {
  const browser = await chromium.launch(); t.after(() => browser.close());
  const page = await browser.newPage({ viewport, reducedMotion, timezoneId: 'UTC' });
  await page.clock.install({ time: new Date('2026-10-12T15:00:00Z') });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(init);
  await page.route('**/{api/system-work/session,auth/session}', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
  await page.route('**/js/fixture-client.js', async route => {
    let source = await readFile(new URL('../js/fixture-client.js', import.meta.url), 'utf8');
    source = source.replace('export async function createFixtureClient', 'async function originalFixture');
    source += `\nexport async function createFixtureClient(opts){const c=await originalFixture(opts);${hooks}return c;}`;
    await route.fulfill({ contentType: 'text/javascript', body: source });
  });
  return { page, errors };
}

const settingsHooks = `
const pref=await c.notificationPreferences();
await c.setNotificationPreference({idempotency_key:'synthetic-pref-seed',base_version:pref.version,device_opt_in:true,quiet_hours_start:'22:00',quiet_hours_end:'07:30',timezone:'UTC'});
window.prefWrites=[];
const write=c.setNotificationPreference;
window.saveElsewhere=async (start,device_opt_in)=>{
 const {version}=await c.notificationPreferences();
 return write({idempotency_key:'synthetic-other-device-'+version,base_version:version,quiet_hours_start:start,device_opt_in});
};
c.setNotificationPreference=async args=>{
 window.prefWrites.push(args);
 if(window.concurrentPreference) {
  await window.saveElsewhere(...window.concurrentPreference);
  delete window.concurrentPreference;
 }
 return write(args);
};
`;

for (const viewport of viewports) test(`V1 audit 25b: Settings reads and saves quiet hours in AM/PM at ${viewport.width}px`, async t => {
  const { page, errors } = await open(t, { viewport, hooks: settingsHooks });
  // Quiet hours read and summarize in AM/PM on Settings; the version is not shown.
  await page.goto(origin + '/settings', { waitUntil: 'domcontentloaded' });
  await settles(async () => assert.equal(await page.locator('#quietStart').inputValue(), '10:00 PM'));
  assert.equal(await page.locator('#quietEnd').inputValue(), '7:30 AM');
  const summary=page.locator('#prefSummary');
  const originalSummary='Last confirmed · Quiet hours 10:00 PM to 7:30 AM · device push on';
  assert.equal(await summary.textContent(), originalSummary);
  assert.doesNotMatch(await page.locator('#prefForm').evaluate(node => {
    const copy = node.cloneNode(true); copy.querySelectorAll('details').forEach(d => d.remove()); return copy.textContent;
  }), /version/i);

  // Editing the switch and time changes the draft. Only Save changes the confirmed values.
  await page.getByRole('switch',{name:'Device push'}).uncheck();
  assert.equal(await page.evaluate(() => window.prefWrites.length), 0);
  assert.equal(await summary.textContent(), originalSummary);
  await page.locator('#quietStart').fill('9 pm');
  await page.locator('#prefSave').click();
  await settles(async () => assert.equal(await page.evaluate(() => window.prefWrites.length), 1));
  const [write] = await page.evaluate(() => window.prefWrites);
  assert.equal(write.quiet_hours_start, '21:00');
  assert.equal(write.quiet_hours_end, '07:30');
  assert.equal(write.device_opt_in,false);
  assert.equal(typeof write.base_version, 'number');
  await settles(async () => assert.equal(await page.locator('#prefMessage').textContent(), 'Saved'));
  assert.equal(await page.locator('#quietStart').inputValue(), '9:00 PM');
  assert.equal(await summary.textContent(), 'Last confirmed · Quiet hours 9:00 PM to 7:30 AM · device push off');
  assert.equal(await page.locator('.toast').textContent(), 'Save notification preferences');
  assert.equal(await page.locator('#receiptDock .receipt[data-state="confirmed"]').count(),0);

  // An unreadable time is refused in words, and nothing is sent.
  await page.locator('#quietEnd').fill('25:00');
  await page.locator('#prefSave').click();
  await settles(async () => assert.match(await page.locator('#prefMessage').textContent(), /AM or PM/));
  assert.equal(await page.evaluate(() => window.prefWrites.length), 1);

  // A preference changed elsewhere appears beside the kept draft at either version check.
  await page.locator('#quietEnd').fill('8 am');
  await page.evaluate(() => window.saveElsewhere('20:00',true));
  await page.locator('#prefSave').click();
  await settles(async () => assert.equal(await summary.textContent(),
    'Last confirmed · Quiet hours 8:00 PM to 7:30 AM · device push on'));
  assert.equal(await page.evaluate(() => window.prefWrites.length), 1);
  assert.equal(await page.locator('#quietEnd').inputValue(), '8 am');
  assert.equal(await page.getByRole('switch',{name:'Device push'}).isChecked(),false);

  await page.evaluate(() => {window.concurrentPreference=['19:00',true];});
  await page.locator('#prefSave').click();
  await settles(async () => assert.equal(await summary.textContent(),
    'Last confirmed · Quiet hours 7:00 PM to 7:30 AM · device push on'));
  assert.equal(await page.evaluate(() => window.prefWrites.length), 2);
  assert.equal(await page.locator('#quietEnd').inputValue(), '8 am');
  assert.match(await page.locator('#prefMessage').textContent(), /draft is kept/i);

  assert.deepEqual(errors, []);
});

for (const viewport of viewports) test(`QA-009 Doc Chats offers sharing only for an open conversation at ${viewport.width}px`, async t => {
  const { page, errors } = await open(t, { viewport });
  await page.goto(origin + '/doc-chats?mode=live', { waitUntil: 'domcontentloaded' });
  const share = page.getByRole('button', { name: 'Share read-only copy', exact: true });
  assert.equal(await share.count(), 0);
  if (viewport.width === 390) await page.getByRole('button', { name: 'Recent chats' }).click();
  await page.getByRole('link', { name: /Sample timing chat/ }).click();
  await share.waitFor();
  assert.equal(await share.isEnabled(), true);
  await page.goBack();
  await settles(async () => assert.equal(await share.count(), 0));
  assert.deepEqual(errors, []);
});

test('QA-008 Deals freshness says unavailable after failed reads and recovers to an AM/PM update', async t => {
  const { page, errors } = await open(t, { init: () => { window.refuseBoard = true; },
    hooks: `const read=c.getBoard;c.getBoard=async(...args)=>{if(window.refuseBoard)throw Object.assign(new Error('synthetic outage'),{status:503});return read.apply(c,args);};` });
  await page.goto(origin + '/deals', { waitUntil: 'domcontentloaded' });
  await settles(async () => assert.equal(await page.locator('#boardAsOf').textContent(), 'Unavailable'));
  assert.doesNotMatch(await page.locator('#boardAsOf').textContent(), /Updating/);
  await page.locator('#dealView [data-view="list"]').click();
  assert.equal(await page.locator('#boardAsOf').textContent(), 'Unavailable');
  await page.evaluate(() => { window.refuseBoard = false; });
  await page.evaluate(async () => (await import('/js/pipeline.js')).state.boardSync.refreshBoard({ reason: 'test' }));
  await settles(async () => assert.match(await page.locator('#boardAsOf').textContent(), /^Updated \d{1,2}:\d\d (AM|PM)$/));
  assert.deepEqual(errors.filter(message => !/synthetic outage/.test(message)), []);
});
