import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountDealItemSheet } from '../js/deal-item-sheet.js';
import { privateTextDraft } from '../js/private-session.js';
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('Tell Dr. CRE keeps the draft and does not submit', async () => {
 const {window} = new JSDOM('<body></body>'); const {document} = window;
 window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
 let writes = 0; const sheet = mountDealItemSheet({document, read: async () => ({items:[{id:'demo',title:'Demo',status:'open',bullets:[{kind:'status',text:'Earlier history'}]}]}), send: async () => { writes++; }, refresh() {}});
 sheet.open('deal','demo'); await tick(); const input=document.querySelector('textarea'); input.value='Synthetic draft';
 assert.equal(document.querySelector('[type="submit"]').disabled,true);
 assert.match(document.querySelector('form').textContent,/Not submitted\. This control cannot send a request to Dr\. CRE\./);
 document.querySelector('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true})); await tick();
 assert.equal(input.value,'Synthetic draft'); assert.equal(writes,0); assert.match(document.body.textContent,/Earlier history/);
});

test('an open engine item without a version uses the unavailable item state', async () => {
  const { window } = new JSDOM('<body></body>');
  const { document } = window;
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const item = { id: 'example-item', title: 'Review the floor plan', status: 'open' };
  let version;
  const writes = [];
  const sheet = mountDealItemSheet({
    document,
    read: async () => ({
      items: [item],
      next_actions: [{ id: item.id, change_id: version }],
      next_deal_saves: true,
    }),
    send: async (_key, { args }) => { writes.push(args); },
    refresh() {},
  });

  sheet.open('example-deal', item.id);
  await Promise.resolve();
  assert.equal(document.querySelector('[role="status"]').textContent, 'Item unavailable.');
  assert.equal(document.querySelector('[data-complete-item]'), null);
  assert.deepEqual(writes, []);

  version = 0;
  document.querySelector('[data-retry-item]').click();
  await Promise.resolve();
  document.querySelector('[data-complete-item]').click();
  assert.deepEqual(writes, [{ deal: 'example-deal', item_id: item.id, base_version: 0 }]);
});

test('deal item text stays with its item and clears on cancel or confirmed completion', async () => {
  const { window } = new JSDOM('<body></body>', { url: 'https://app.example.test/deals' });
  const { document } = window;
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new window.Event('close'));
  };
  const item = { id: 'checklist-item', title: 'Review the sample checklist', status: 'open' };
  const text = 'Check the sample plan before replying.';
  const draft = () => document.querySelector('textarea');
  let result = { status: 'failed', code: 'version_conflict' };
  let sheet;
  function mount() {
    document.body.replaceChildren();
    sheet = mountDealItemSheet({
      document,
      read: async () => ({ items: [item, { ...item, id: 'other-item' }] }),
      send: async () => result,
      refresh() {},
      textDraft: (deal, itemId) => privateTextDraft(window, 'joe', 'deal-item', deal, itemId),
    });
  }
  async function open(deal, itemId = item.id) {
    sheet.open(deal, itemId);
    await Promise.resolve();
  }
  function type() {
    draft().value = text;
    draft().dispatchEvent(new window.Event('input', { bubbles: true }));
  }

  mount();
  await open('sample-deal');
  type();
  mount();
  await open('other-deal');
  assert.equal(draft().value, '');
  await open('sample-deal', 'other-item');
  assert.equal(draft().value, '');
  await open('sample-deal');
  assert.equal(draft().value, text);

  document.querySelector('[data-close-item]').click();
  await open('sample-deal');
  assert.equal(draft().value, '');

  type();
  document.querySelector('[data-complete-item]').click();
  await Promise.resolve();
  document.querySelector('[data-retry-item]').click();
  await Promise.resolve();
  assert.equal(draft().value, text);

  result = { status: 'ok' };
  document.querySelector('[data-complete-item]').click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(draft().value, '');
  mount();
  await open('sample-deal');
  assert.equal(draft().value, '');
});
