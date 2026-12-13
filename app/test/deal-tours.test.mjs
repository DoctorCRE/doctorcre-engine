import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFile } from 'node:fs/promises';
import { uiBundle } from '../scripts/ui-bundle.mjs';
const bundle = await uiBundle(path => readFile(new URL('../' + path, import.meta.url), 'utf8'));
const ui = await import('data:text/javascript;base64,' + bundle.toString('base64'));
const planner = await uiBundle(path => readFile(new URL('../' + path, import.meta.url), 'utf8'), 'src/ui/deal-tour-plans.ts');
const { mountDealTourPlans } = await import('data:text/javascript;base64,' + planner.toString('base64'));
const deal = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const tour = '33333333-3333-4333-8333-333333333333';
const row = {id:tour,deal_id:deal,name:'Demo tour',status:'draft'};
const settle = () => new Promise(resolve => setImmediate(resolve));
function open(client, navigate = () => {}) {
  const dom = new JSDOM('<div id="view"></div>');
  globalThis.window = dom.window; globalThis.document = dom.window.document;
  const root = document.querySelector('#view');
  const panel = ui.mountDealTours(root, {dealId:deal, client, navigate});
  return {root,panel,dom};
}
test('TOURS-IN-DEAL lists only the current deal and opens its shortlist and route editor', async () => {
  const {root,panel} = open({library:async () => [row,{...row,id:other,deal_id:other,name:'Other deal'},{...row,id:deal,deal_id:null,name:'Legacy'}],tour:async () => ({...row,stops:[]})});
  await settle();
  assert.match(root.textContent,/Demo tour/); assert.doesNotMatch(root.textContent,/Other deal|Legacy/);
  root.querySelector('[data-open-tour]').click(); await settle();
  assert.equal(new URL(root.querySelector('iframe').getAttribute('src'),'https://fixture.test').searchParams.get('tour'),tour);
  root.querySelector('[data-back-tours]').click(); await settle();
  assert.equal(root.querySelector('iframe'),null);
  root.querySelector('[data-start-tour]').click(); await settle();
  assert.equal(new URL(root.querySelector('iframe').getAttribute('src'),'https://fixture.test').searchParams.get('deal'),deal);
  assert.equal(new URL(root.querySelector('iframe').getAttribute('src'),'https://fixture.test').searchParams.has('tour'),false);
  panel.dispose();
});
test('empty, unavailable and retry are truthful without error dumps', async () => {
  let fail = false;
  const {root,panel} = open({library:async () => {if(fail) throw new Error('SQL secret'); return [];}});
  await settle(); assert.match(root.textContent,/No tours for this deal/);
  fail = true; await panel.refresh(); await settle();
  assert.match(root.textContent,/Tours unavailable/); assert.doesNotMatch(root.textContent,/SQL secret/);
  fail = false; root.querySelector('[data-refresh-tours]').click(); await settle();
  assert.match(root.textContent,/No tours for this deal/); panel.dispose();
});
test('inaccessible, malformed and other-deal detail all show not available', async () => {
  for (const result of [null,{...row,deal_id:other,stops:[]},{...row,stops:'bad'}]) {
    const {root,panel} = open({library:async () => [row],tour:async () => {if(!result) throw new Error('not_found SQL'); return result;}});
    await settle(); root.querySelector('[data-open-tour]').click(); await settle();
    assert.match(root.textContent,/Tour not available/); assert.equal(root.querySelector('[data-edit-tour]'),null); panel.dispose();
  }
});
test('refresh and disposal fence stale detail and library reads', async () => {
  let resolve;
  const {root,panel} = open({library:async () => [row],tour:() => new Promise(done => {resolve=done;})});
  await settle(); root.querySelector('[data-open-tour]').click(); await settle();
  await panel.refresh(); resolve({...row,stops:[{property_name:'Stale property'}]}); await settle();
  assert.doesNotMatch(root.textContent,/Stale property/); panel.dispose();
  let finish;
  const next = open({library:() => new Promise(done => {finish=done;})});
  next.panel.dispose(); finish([row]); await settle(); assert.equal(next.root.textContent,'');
});
test('session invalidation clears visible names and discards an in-flight read', async () => {
  let finish;
  const {root,panel,dom} = open({library:async () => [row],tour:() => new Promise(done => {finish=done;})});
  await settle(); root.querySelector('[data-open-tour]').click(); await settle();
  dom.window.dispatchEvent(new dom.window.Event('doctorcre-session-invalidated'));
  finish({...row,stops:[]}); await settle();
  assert.match(root.textContent,/session has changed/); assert.doesNotMatch(root.textContent,/Demo tour/); panel.dispose();
});

test('Opening to Open ignores an earlier tour reply and Open to List returns without leaving the workspace', async () => {
  const replies = new Map();
  const {root,panel} = open({library:async () => [row,{...row,id:other}],tour:id => new Promise(resolve => replies.set(id,resolve))});
  await settle();
  root.querySelectorAll('[data-open-tour]')[0].click();
  root.querySelectorAll('[data-open-tour]')[1].click();
  replies.get(other)({...row,id:other,stops:[]}); await settle();
  replies.get(tour)({...row,stops:[]}); await settle();
  assert.ok(root.querySelector('iframe').src.includes(other));
  await panel.refresh();
  assert.ok(root.querySelector('iframe').src.includes(other));
  root.querySelector('[data-back-tours]').click(); await settle();
  assert.equal(Boolean(root.querySelector('iframe')),false); panel.dispose();
});

test('NotAvailable to Opening retries the same tour and ignores frame messages after disposal', async () => {
  let failed = true;
  const {root,panel,dom} = open({library:async () => [row],tour:async () => {if(failed) throw Error('not_found'); return {...row,stops:[]};}});
  await settle(); root.querySelector('[data-open-tour]').click(); await settle();
  failed = false; [...root.querySelectorAll('button')].find(button => button.textContent === 'Retry tour').click(); await settle();
  const source = root.querySelector('iframe').contentWindow;
  panel.dispose();
  dom.window.dispatchEvent(new dom.window.MessageEvent('message',{source,data:{type:'deal-tour-opened',id:tour}}));
  assert.equal(root.textContent,'');
});

test('Creating to Retired clears the frame when the session changes', async () => {
  const {root,panel,dom} = open({library:async () => []});
  await settle(); root.querySelector('[data-start-tour]').click(); await settle();
  assert.ok(root.querySelector('iframe'));
  dom.window.dispatchEvent(new dom.window.Event('doctorcre-session-invalidated'));
  assert.equal(Boolean(root.querySelector('iframe')),false);
  assert.match(root.textContent,/session has changed/); panel.dispose();
});

for (const state of ['loading', 'list', 'error', 'opening', 'unavailable', 'creating', 'open', 'leaving']) for (const reason of ['session', 'scope']) {
  test(`${state} retires on ${reason} and refuses stale controls, reads and navigation`, async () => {
    let finishLibrary, finishDetail, changed, reads = 0, navigations = 0;
    const client = {
      scope: 'actor-a', onScopeChange(listener) { changed = listener; return () => {}; },
      library: () => { ++reads; if (state === 'loading') return new Promise(done => { finishLibrary = done; }); if (state === 'error') return Promise.reject(Error('outage')); return Promise.resolve([row]); },
      tour: () => { ++reads; if (state === 'opening') return new Promise(done => { finishDetail = done; }); if (state === 'unavailable') return Promise.reject(Error('outage')); return Promise.resolve({...row, stops: []}); },
    };
    const {root,panel,dom} = open(client, () => { ++navigations; });
    dom.reconfigure({url:'https://fixture.test/deals'});
    await settle();
    if (['opening','unavailable','open','leaving'].includes(state)) { root.querySelector('[data-open-tour]').click(); await settle(); }
    if (state === 'creating') root.querySelector('[data-start-tour]').click();
    let leave;
    const frame = root.querySelector('iframe');
    if (state === 'leaving') {
      dom.window.HTMLDialogElement.prototype.showModal = function() {};
      dom.window.HTMLDialogElement.prototype.close = function() {};
      frame.contentWindow.addEventListener('beforeunload', event => event.preventDefault());
      root.querySelector('[data-back-tours]').click();
      leave = panel.confirmLeave();
      assert.ok(dom.window.document.querySelector('dialog'));
    }
    const controls = [...root.querySelectorAll('button')];
    const count = reads, navigatePanel = navigations;
    if (reason === 'session') dom.window.dispatchEvent(new dom.window.Event('doctorcre-session-invalidated'));
    else { client.scope = 'actor-b'; changed(); }
    if (leave) assert.equal(await leave, false);
    assert.equal(dom.window.document.querySelector('dialog'), null);
    for (const button of controls) button.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}));
    await panel.refresh();
    finishLibrary?.([row]); finishDetail?.({...row,stops:[]});
    if (frame) dom.window.dispatchEvent(new dom.window.MessageEvent('message',{origin:'https://fixture.test',source:frame.contentWindow,data:{type:'deal-tour-opened',id:tour,generation:1}}));
    await settle();
    assert.equal(reads,count);
    assert.equal(navigations,navigatePanel);
    assert.equal(root.querySelector('iframe'),null);
    assert.equal(root.querySelector('button'),null);
    assert.match(root.textContent,/session has changed/);
    assert.equal(await panel.confirmLeave(),true);
    assert.equal(panel.hasUnsavedChanges(),false);
    panel.dispose();
    await panel.refresh(); assert.equal(reads,count);
  });
}
test('unchanged scope and initial verification preserve controls; a verified actor change retires', async () => {
  let changed;
  const client = { library: async () => [], onScopeChange(listener) { changed = listener; return () => {}; } };
  const {root,panel} = open(client); await settle();
  changed(); assert.ok(root.querySelector('[data-start-tour]'));
  client.scope = 'verified-first-actor'; changed();
  assert.ok(root.querySelector('[data-start-tour]'));
  client.scope = 'verified-new-actor'; changed();
  assert.match(root.textContent,/session has changed/); panel.dispose();
});

test('current frame invalidation retires the workspace and ignores subsequent frame messages', async () => {
  const {root,panel,dom} = open({library:async () => []});
  dom.reconfigure({url:'https://fixture.test/deals'});
  await settle(); root.querySelector('[data-start-tour]').click();
  const frame = root.querySelector('iframe');
  const generation = Number(new URL(frame.src).searchParams.get('generation'));
  const source = frame.contentWindow;
  dom.window.dispatchEvent(new dom.window.MessageEvent('message',{origin:'https://fixture.test',source,data:{type:'deal-tour-invalidated',generation}}));
  assert.match(root.textContent,/session has changed/);
  dom.window.dispatchEvent(new dom.window.MessageEvent('message',{origin:'https://fixture.test',source,data:{type:'deal-tour-opened',id:tour,generation}}));
  assert.equal(root.querySelector('iframe'),null); panel.dispose();
});


test('the Engine tour planner requires stops and shows their visiting order after a reload', { timeout: 5000 }, async (t) => {
  const dom = new JSDOM('<div id="view"></div>');
  t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network'); });
  t.mock.property(globalThis, 'document', dom.window.document);
  const root = document.querySelector('#view');
  const path = `/api/engine/deals/${deal}/tours`;
  const summary = { id: tour, planned_on: '2026-12-01', planned_start_time: null };
  const detail = {
    ...summary, deal_id: deal, revision: 1, notes: null, completed_activity_id: null, cancelled_at: null,
  };
  const stops = [
    { property_id: deal, position: 1, planned_start_time: null, name: null, address: '2 Example Way' },
    { property_id: other, position: 2, planned_start_time: null, name: 'Example Clinic', address: '1 Example Way' },
  ];
  let reply = { ...detail, properties: stops };
  const counts = [];
  const panel = mountDealTourPlans(root, {
    dealId: deal,
    tourSaved() { assert.fail('a read must not save the tour'); },
    counted(count) { counts.push(count); },
    async request(url) {
      if (url === path) return Response.json({ tours: [summary], past_tours: [] });
      assert.equal(url, `${path}/${tour}`);
      return Response.json(reply);
    },
  });
  t.after(() => {
    panel.dispose();
    dom.window.close();
  });

  function when(selector) {
    const found = root.querySelector(selector);
    if (found) return Promise.resolve(found);
    return new Promise((resolve) => {
      const observer = new dom.window.MutationObserver(() => {
        const node = root.querySelector(selector);
        if (!node) return;
        observer.disconnect();
        resolve(node);
      });
      t.after(() => observer.disconnect());
      observer.observe(root, { childList: true, subtree: true });
    });
  }

  const planned = await when('details');
  assert.deepEqual(counts, [1], 'the list read reports the deal has one tour');
  planned.open = true;
  const reload = await when('details button');
  assert.match(planned.textContent, /Could not load the tour/);
  assert.equal(reload.textContent, 'Reload tour');
  reply = { ...detail, stops };
  reload.click();
  const list = await when('[aria-label="Tour stops"]');
  assert.deepEqual([...list.children].map(stop => stop.textContent), ['2 Example Way', 'Example Clinic, 1 Example Way']);
});

test('planned tours need an outcome only after their Central scheduled date', async (t) => {
  const dom = new JSDOM('<div id="view"></div>');
  const previousDocument = globalThis.document;
  globalThis.document = dom.window.document;
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2025-12-02T05:30:00Z') });
  const root = document.querySelector('#view');
  const path = `/api/engine/deals/${deal}/tours`;
  const tours = [
    { id: tour, planned_on: '2025-11-30' },
    { id: other, planned_on: '2025-12-01' },
    { id: deal, planned_on: '2025-12-02' },
  ];
  const panel = mountDealTourPlans(root, {
    dealId: deal,
    tourSaved() { assert.fail('reading a tour must not change its outcome'); },
    counted() {},
    async request(url) {
      if (url === path) return Response.json({ tours, past_tours: [] });
      const summary = tours.find(({ id }) => url === `${path}/${id}`);
      assert.ok(summary);
      return Response.json({ ...summary, revision: 1, notes: null, stops: [],
        completed_activity_id: null, cancelled_at: null });
    },
  });
  t.after(() => {
    panel.dispose();
    dom.window.close();
    if (previousDocument) globalThis.document = previousDocument;
    else delete globalThis.document;
  });
  await settle();

  const [past, today, future] = root.querySelectorAll('details');
  const cue = /Past scheduled date/;
  assert.match(past.querySelector('summary').textContent, cue);
  assert.doesNotMatch(today.querySelector('summary').textContent, cue);
  assert.doesNotMatch(future.querySelector('summary').textContent, cue);
  assert.equal(root.querySelector('[aria-label="Past tours"] p').textContent, 'No past tours.');

  past.open = true;
  past.dispatchEvent(new dom.window.Event('toggle'));
  await settle();
  assert.match(past.querySelector('summary').textContent, cue);
  assert.deepEqual([...past.querySelectorAll('.deal-tour-actions button')].map(button => button.textContent),
    ['Edit tour', 'Mark done', 'Cancel tour']);

  t.mock.timers.setTime(Date.parse('2025-12-02T06:30:00Z'));
  today.open = true;
  today.dispatchEvent(new dom.window.Event('toggle'));
  await settle();
  assert.match(today.querySelector('summary').textContent, cue);
  assert.doesNotMatch(future.querySelector('summary').textContent, cue);
});
