import test from 'node:test';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountGlobalCallMode } from '../js/global-call-mode.js';
import { createCallMode } from '../js/call-mode.js';
import { createLiveClient } from '../js/live-client.js';

test('the save switch hides the weekly call and keeps the standalone start', async t => {
  const dom = new JSDOM('<html data-deals-saves-from-engine><button id="callModeButton"></button><span id="callModeAvailability"></span><button id="callModeRetry"></button>');
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  t.mock.method(globalThis, 'fetch', async url =>
    Response.json(String(url).includes('/api/state') ? { state: 'idle' } : { deals: [], threads: {} }));
  const call = await mountGlobalCallMode(dom.window.document);
  t.after(() => { call.dispose(); dom.window.close(); });
  assert.equal(await call.open({ session: 'synthetic-review' }), true);
  assert.equal(dom.window.document.querySelector('[data-call-mode-start="weekly_deal_call"]').hidden, true);
  assert.equal(dom.window.document.querySelector('[data-call-mode-start="other_call"]').hidden, false);
});

for (const state of ['idle', 'recording']) test(`session revocation retires a pending ${state} companion probe`, async t => {
  const dom = new JSDOM('<button id="callModeButton"></button><p id="callModeAvailability"></p><button id="callModeRetry"></button>');
  t.after(() => dom.window.close());
  let finish;
  t.mock.method(globalThis, 'fetch', () => new Promise(resolve => { finish = resolve; }));
  const call = await mountGlobalCallMode(dom.window.document);
  const mounting = call.checkEligibility();
  dom.window.dispatchEvent(new dom.window.Event('doctorcre-session-invalidated'));
  dom.window.document.body.replaceChildren();
  finish(new Response(JSON.stringify({ state }), { headers: { 'content-type': 'application/json' } }));
  await mounting;
  assert.equal(dom.window.document.body.childElementCount, 0);
  assert.equal(await call.checkEligibility(), false);
  assert.equal(await call.open(), false);
  assert.equal(dom.window.document.body.childElementCount, 0);
});

for (const result of ['idle', 'recording', 'unavailable']) {
  test(`session invalidation retires an explicit Call Mode probe returning ${result}`, async t => {
    const dom = new JSDOM('<button id="callModeButton"></button><span id="callModeAvailability"></span><button id="callModeRetry"></button>');
    t.after(() => dom.window.close());
    let release;
    const response = new Promise(resolve => { release = resolve; });
    t.mock.method(globalThis, 'fetch', () => response);
    const call = await mountGlobalCallMode(dom.window.document);
    const pending = call.checkEligibility();
    dom.window.dispatchEvent(new dom.window.Event('doctorcre-session-invalidated'));
    dom.window.document.body.innerHTML = '<main>Session ended</main>';
    release(result === 'unavailable' ? Response.error() : Response.json({ state: result }));
    await pending;
    assert.equal(dom.window.document.body.innerHTML, '<main>Session ended</main>');
    assert.equal(await call.checkEligibility(), false);
    assert.equal(await call.open(), false);
    assert.equal(globalThis.fetch.mock.calls.length, 1, 'a retired mount cannot contact the companion again');
  });
}

test('explicit disposal retires a pending Call Mode retry', async t => {
  const dom = new JSDOM('<button id="callModeButton"></button><span id="callModeAvailability"></span><button id="callModeRetry"></button>');
  t.after(() => dom.window.close());
  let release;
  const response = new Promise(resolve => { release = resolve; });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ state: 'idle' }));
  const call = await mountGlobalCallMode(dom.window.document);
  globalThis.fetch.mock.mockImplementation(() => response);
  const retry = call.checkEligibility();
  call.dispose();
  dom.window.document.body.innerHTML = '<main>Session ended</main>';
  release(Response.json({ state: 'recording' }));
  assert.equal(await retry, false);
  assert.equal(dom.window.document.body.innerHTML, '<main>Session ended</main>');
  assert.equal(await call.checkEligibility(), false);
  assert.equal(await call.open(), false);
  assert.equal(globalThis.fetch.mock.calls.length, 1);
});

test('session invalidation cancels a pending Call Mode open before it starts a timer', async t => {
  const dom = new JSDOM('<button id="callModeButton"></button><span id="callModeAvailability"></span><button id="callModeRetry"></button>');
  t.after(() => dom.window.close());
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const location = globalThis.location;
  globalThis.location = new URL('https://app.doctorcre.com');
  t.after(() => {
    if (location === undefined) delete globalThis.location;
    else globalThis.location = location;
  });
  let reads = 0, release, reached;
  const held = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { reached = resolve; });
  const timers = t.mock.method(globalThis, 'setInterval', () => 123);
  t.mock.method(globalThis, 'clearInterval', () => {});
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).endsWith('/api/state')) {
      if (++reads === 2) { reached(); return held; }
      return Response.json({ state: 'idle' });
    }
    return Response.json({ status: 'filed' });
  });
  const call = await mountGlobalCallMode(dom.window.document);
  t.after(() => call.dispose());
  const opening = call.open({ session: 'synthetic-review' });
  await started;
  dom.window.dispatchEvent(new dom.window.Event('doctorcre-session-invalidated'));
  dom.window.document.body.innerHTML = '<main>Session ended</main>';
  release(Response.json({ state: 'idle' }));
  assert.equal(await opening, false);
  assert.equal(timers.mock.calls.length, 0, 'a retired open cannot start another timer');
  assert.equal(dom.window.document.body.innerHTML, '<main>Session ended</main>');
});

test('manual Call Mode validates, guards submission and refreshes only after a confirmed call', async t => {
  const deal = '11111111-1111-4111-8111-111111111111';
  const activity = '22222222-2222-4222-8222-222222222222';
  const dom = new JSDOM(await readFile(new URL('../index.html', import.meta.url), 'utf8'), {
    url: `https://fixture.test/deals?deal=${deal}`,
  });
  const root = dom.window.document;
  root.getElementById('callModeDialog').showModal = function () { this.open = true; };
  let refreshes = 0;
  let sessionReads = 0;
  const refresh = root.createElement('button');
  refresh.setAttribute('data-refresh-detail', '');
  refresh.onclick = () => { refreshes++; };
  const panel = root.createElement('section');
  panel.id = 'panelBody';
  panel.append(refresh);
  root.body.append(panel);
  const requests = [];
  let acknowledge, arrived;
  const posting = new Promise(resolve => { arrived = resolve; });
  const answer = new Promise(resolve => { acknowledge = resolve; });
  const client = createLiveClient({ fetchImpl: async (path, init) => {
    if (path === '/auth/session') {
      sessionReads++;
      return Response.json({ actor: { slug: 'joe' }, csrf_token: 'fixture-csrf' });
    }
    requests.push({ path, method: init.method, body: JSON.parse(init.body) });
    arrived();
    return answer;
  } });
  const call = createCallMode({ root, client: () => client, fetchImpl: async () => Response.json({ state: 'idle' }) });
  t.after(() => { acknowledge(Response.error()); call.dispose(); dom.window.close(); });
  await call.open();
  const form = root.querySelector('#callModeDialog form');
  assert.ok(form, 'a selected deal offers a manual activity form');
  const submit = () => form.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  const summary = form.querySelector('textarea');
  const button = form.querySelector('button[type="submit"]');
  const status = form.querySelector('[role="status"]');
  summary.value = '   ';
  submit();
  assert.match(status.textContent, /enter a summary/i);
  assert.deepEqual(requests, []);

  summary.value = '  Discussed the example lease.  ';
  submit();
  submit();
  await posting;
  assert.equal(button.disabled, true);
  assert.equal(refreshes, 0);
  dom.reconfigure({ url: 'https://fixture.test/deals?deal=33333333-3333-4333-8333-333333333333' });
  await call.open();
  dom.reconfigure({ url: `https://fixture.test/deals?deal=${deal}` });
  await call.open();
  const reopened = root.querySelector('#callModeDialog form');
  assert.equal(reopened.querySelector('textarea').value, summary.value);
  assert.equal(reopened.querySelector('button[type="submit"]').disabled, true);
  acknowledge(Response.json({ activity_id: activity }, { status: 201 }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.length, 1);
  const [{ path, method, body: { idempotency_key, ...body } }] = requests;
  assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
  assert.equal(path, '/api/engine/activities');
  assert.equal(method, 'POST');
  assert.deepEqual(body, { kind: 'call', summary: 'Discussed the example lease.', about: [{ deal_id: deal }] });
  assert.equal(refreshes, 1);
  assert.equal(summary.value, '');
  assert.match(status.textContent, /call saved/i);

  dom.reconfigure({ url: 'https://fixture.test/deals' });
  summary.value = 'This draft has no selected deal.';
  submit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sessionReads, 1);
  await call.open();
  assert.equal(root.querySelector('#callModeDialog form'), null);
});
