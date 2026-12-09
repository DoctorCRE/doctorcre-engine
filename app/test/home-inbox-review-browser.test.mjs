import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import axe from 'axe-core';
import { animationsSettled } from './browser-harness.mjs';
import { scenario } from './browser-scenario.mjs';
import worker from '../src/worker.js';
import { controlFloor } from "./control-floor.ts";
import { closeReview, snoozedToast, refreshOnReturn, NOW, outDir, now, id, step, dashboardOf, dashboard, mailSource, mailThread, mailCard, dealChoice, vendorChoice, draftCard, mailSuggestions, useHomeSectionsArtifact } from './home-sections-fixture.mjs';

const closeItem = /^(Close|Back)$/;
const closeAny = /^(Close|Back)/;

describe('test/home-inbox-review-browser.test.mjs', () => {
useHomeSectionsArtifact();
// The card moves before the mocked save is recorded, so a test that reads `writes` waits for the save's response first.
const snoozeSaved = (page, click) => Promise.all([
  page.waitForResponse(response => response.url().endsWith('/mcp') && JSON.parse(response.request().postData()).params?.arguments?.action === 'snooze'),
  click(),
]);

for (const width of [1440, 390]) test(`Home opens inbox cards with plain wording and source excerpts at ${width}px`, async t => {
  const { page, open, hold } = await scenario(t, { root: join(outDir, 'site'), now: NOW, page: { viewport: { width, height: 900 } } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ walkthroughSeen: { joe: true } })));
  await page.route('**/auth/session', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));

  const dealId = '00000000-0000-0000-0000-000000000001';
  const callId = '00000000-0000-0000-0000-000000000002';
  const partyId = '00000000-0000-0000-0000-000000000003';
  const tasks = [
    { title: 'Read the sample lease', label: 'Example Dental', path: `/deals?deal=${dealId}&focus=next-step&step=00000000-0000-0000-0000-000000000010`, dealId },
    { title: 'Send the sample floor plan', label: 'Call summary', path: `/calls?session=${callId}`, dealId, call: true },
    { title: 'Check in about the sample site', label: 'Example Contact',
      path: `/relationships?node=party:${partyId}` },
  ];
  const records = () => ({
    ok: true, schema_version: 'home-inbox.v5', truncated: false, limit: 1000, working_collapsed: true,
    home_proposal_drop: true, home_mark_drop: true,
    items: tasks.map((task, index) => {
      const id = `00000000-0000-0000-0000-00000000001${index}`;
      const source = task.call ? 'capture_post_call_action' : 'next_action';
      return {
        item_id: `${source}:${id}`, source_type: source, source_id: id, source_version: '2147483648',
        source_state: 'needs_attention', base_version: '2147483648:0:inbox', title: task.title,
        activity_at: '2026-11-02T12:00:00.000Z', completed_at: null, due_on: '2026-11-03',
        hold_until: null, snoozed_until: null, disposition: 'inbox', section: 'inbox', unseen: false,
        context_label: task.call ? 'Example Dental' : task.label,
        open_url: task.path, kind_label: task.call ? 'Call follow-up' : 'Task', action_id: id, action_version: 2147483648,
        deal_id: task.dealId ?? null, merged_source_ids: [id], waiting_version: 0, waiting_on: null,
        source_activity: task.call ? { kind: 'call', id: callId, happened_at: '2026-11-03T02:00:00.000Z',
          contact: 'Example Contact', summary: 'Discussed plans &amp; schedules.', quote: 'Send the plan <today> to R&D.' } : null,
      };
    }),
  });
  const state = records();
  state.items.push({
    ...state.items[0], item_id: `notification:${partyId}`, source_type: 'notification', source_id: partyId,
    action_id: null, action_version: null, due_on: null, kind_label: 'Update', title: 'The sample deal moved ahead',
  });
  {
    const id = '00000000-0000-0000-0000-000000000013';
    state.items.push({
      ...state.items[0], item_id: `next_action:${id}`, source_id: id, action_id: id, merged_source_ids: [id],
      title: 'Wait for sample terms', section: 'held', hold_until: '2026-11-05T06:00:00Z', due_on: null,
    });
  }
  const details = new Map();
  const proposalRefusals = new Map();
  const snapshot = reader => ({ ...state, items: state.items.map(item => ({
    ...item, title: `${item.title} (${reader})`,
    ...(item.completion_review && item.disposition === 'inbox' && { title: 'Did this happen? Review the sample site', source_type: 'notification', action_id: null }),
  })) });
  const reads = [];
  const writes = [];
  let conflict = false;
  function mark({ item_id, action, until }, reader) {
    const item = state.items.find(item => item.item_id === item_id);
    const previous = { disposition: item.disposition === 'inbox' ? null : item.disposition, snoozed_until: item.snoozed_until };
    const disposition = action === 'snooze' ? 'snoozed' : action === 'settle' ? 'settled' : 'inbox';
    const base_version = `2147483648:${writes.length}:${disposition}`;
    Object.assign(item, { disposition, section: disposition, base_version, snoozed_until: until ?? null });
    return { ok: true, item_id, base_version, previous, item: snapshot(reader).items.find(item => item.item_id === item_id) };
  }
  const env = {
    APP_ENV: 'production',
    PARTNER_APP: { fetch: async request => {
      const path = new URL(request.url).pathname;
      if (path === '/api/engine/home/inbox') {
        reads.push('GET /api/engine/home/inbox');
        return Response.json(snapshot('new inbox'));
      }
      const [, , , collection, id, action] = path.split('/');
      if (request.method === 'GET') return Response.json(details.get(id));
      if (collection !== 'home') {
        const args = await request.json();
        writes.push([path, args]);
        const item = state.items.find(row => [row.action_id, row.reply_draft_id, row.fallback_reply_draft?.id, row.completion_review?.proposal_id].includes(id) ||
          row.suggestions?.some(suggestion => suggestion.id === id));
        assert.ok(item);
        if (collection === 'next-steps') {
          assert.equal(args.base_version, item.action_version);
          const done = action === 'end';
          if (done) assert.equal(args.resolution, 'done');
          const change_id = ++item.action_version;
          Object.assign(item, { source_state: done ? 'done' : 'needs_attention', completed_at: done ? NOW.toISOString() : null,
            ...(item === state.items[0] && { undo_completion: done }), section: done ? 'done' : 'inbox', disposition: done ? 'settled' : 'inbox', base_version: `${change_id}:0:${done ? 'settled' : 'inbox'}` });
          return Response.json({ next_step_id: id, status: done ? 'done' : 'open', ...(done && { change_id }) });
        }
        if (collection === 'proposals') {
          if (args.decision === 'accept' && proposalRefusals.has(id)) {
            const [error, status] = proposalRefusals.get(id);
            proposalRefusals.delete(id);
            return Response.json({ error }, { status });
          }
          if (item.completion_review) delete item.completion_review;
          else {
            item.suggestions = item.suggestions.filter(row => row.id !== id);
            if (item.reply_draft_id) item.due_on = item.suggestions.map(row => details.get(row.id)?.due_on).filter(Boolean).sort()[0] ?? null;
            if (!item.suggestions.length && !item.reply_draft_id) state.items.splice(state.items.indexOf(item), 1);
          }
          return Response.json({ proposal_id: id, status: args.decision === 'accept' ? 'accepted' : 'dismissed' });
        }
        const draft = details.get(id);
        assert.equal(args.version, draft.version);
        draft.version++;
        draft.subject = args.subject ?? draft.subject;
        draft.body = args.body ?? draft.body;
        draft.status = action === 'submission' ? 'approved' : action === 'dismissal' ? 'dismissed' : 'pending';
        const receipt = { draft_id: id, version: draft.version, status: draft.status };
        if (item.fallback_reply_draft) {
          item.fallback_reply_draft = { id, version: String(draft.version), status: draft.status, failure_reason: null };
          return Response.json(receipt);
        }
        if (draft.status !== 'pending' && item.suggestions?.length) {
          const [first] = item.suggestions;
          const { reply_draft_id, reply_draft_status, ...remaining } = item;
          state.items.splice(state.items.indexOf(item), 1, { ...remaining, item_id: `suggestion:${first.id}`, source_id: first.id,
            kind_label: 'Suggestion', title: 'Remaining email suggestion', source_version: '43',
            ...(draft.status === 'approved' && { fallback_reply_draft: { id, version: String(draft.version), status: 'approved', failure_reason: null } }) });
          return Response.json(receipt);
        }
        if (draft.status === 'dismissed') state.items.splice(state.items.indexOf(item), 1);
        Object.assign(item, { source_version: String(draft.version), reply_draft_status: draft.status, source_state: action === 'submission' ? 'working' : 'needs_attention',
          section: action === 'submission' ? 'working' : 'inbox' });
        return Response.json(receipt);
      }
      assert.equal(path, '/api/engine/home/marks');
      const args = await request.json();
      writes.push([path, args]);
      assert.equal(args.base_version, state.items.find(item => item.item_id === args.item_id)?.base_version);
      if (args.action === 'drop') {
        assert.ok(args.reason.trim());
        state.items.splice(state.items.findIndex(item => item.item_id === args.item_id), 1);
        return Response.json({ ok: true, item_id: args.item_id });
      }
      if (conflict) {
        conflict = false;
        const item = state.items.find(item => item.item_id === args.item_id);
        item.title = 'Read the revised sample lease';
        item.base_version = '2147483649:0:inbox';
        return Response.json({ error: 'version_conflict', current_version: item.base_version }, { status: 409 });
      }
      return Response.json(mark(args, 'new inbox'));
    } },
  };
  const routeWorker = async route => {
    const request = route.request();
    const response = await worker.fetch(new Request(request.url(), { method: request.method(), headers: request.headers(), body: request.postData() }), env);
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
  };
  await page.route('**/mcp', routeWorker);

  await page.route('**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6', route => {
    reads.push('dashboard');
    return route.fulfill({ json: dashboardOf(snapshot('new inbox').items.map(item => ({ why: null, ...item }))) });
  });
  await page.route(/\/\?mode=live$/, async route => {
    const response = await route.fetch();
    const html = (await response.text()).replace('<html ', '<html data-home-today-from-engine ');
    await route.fulfill({ response, body: html });
  });
  await page.clock.install({ time: NOW });
  await open('/?mode=live#homeEmailFollowups');
  const reader = 'new inbox';
  const inbox = page.getByRole('region', { name: 'Inbox cards', exact: true });
  // One item is open at a time and on a computer it covers the other Inbox rows, so another open item closes first.
  const closeOther = async row => {
    const close = page.locator('.home-inline-review > header button:last-child');
    if (!(await row.locator('.home-inline-review').count()) && (await close.count())) await close.click();
  };
  // A save from an open item opens the next one; the steps below go on from the list.
  const closeOpen = async () => {
    const close = page.locator('.home-inline-review > header button:last-child');
    if (await close.count()) await close.click();
  };
  const openRow = async row => {
    await closeOther(row);
    await row.locator('h3 a').click();
  };
  // A row opens from its title and closes from inside the review.
  const toggle = async row => {
    await closeOther(row);
    const close = row.getByRole('button', { name: closeReview });
    return (await close.count()) ? close.click() : row.locator('h3 a').click();
  };
  const waiting = inbox.getByRole('region', { name: 'Your Moves', exact: true });
  const confirmDrop = async (reason) => {
    const dialog = page.getByRole('dialog', { name: 'Drop with a reason' });
    await dialog.getByRole('textbox', { name: 'Reason for dropping' }).fill(reason);
    await dialog.getByRole('button', { name: 'Drop', exact: true }).click();
  };
  const first = inbox.getByRole('link', { name: new RegExp(`^${tasks[0].title}`) });
  await first.waitFor();
  assert.equal(await inbox.getByText('Partner inbox', { exact: true }).count(), 0);
  assert.equal(await inbox.getByText(/Completed today in Chicago/).count(), 0);
  assert.equal(await page.locator('#appWorkingList').count(), 0);
  assert.equal(await first.textContent(), `${tasks[0].title} (${reader})`);
  assert.equal(new URL(page.url()).pathname, '/');
  assert.equal(new URL(page.url()).hash, '');
  assert.equal(await inbox.getByRole('navigation', { name: 'Review workflows' }).count(), 0);
  const held = waiting.locator('[data-inbox-row].home-waiting-card');
  await held.getByText(/On hold until Nov 5, 2026/).waitFor();
  assert.doesNotMatch(await held.innerText(), /needs attention|Ready for your attention/i);
  assert.equal(await held.getByRole('button').count(), 0);
  assert.match(await held.getByRole('link', { name: /^Wait for sample terms/ }).getAttribute('href'), /^\/inbox\/card\//);
  assert.equal(await inbox.locator('[data-inbox-row]').count(), state.items.length);
  assert.equal(await inbox.getByText('needs attention', { exact: true }).count(), 0);
  assert.equal(await inbox.getByText(/Ready for your attention/).count(), 0);
  for (const task of tasks) {
    const title = `${task.title} (${reader})`;
    const link = inbox.getByRole('link', { name: title, exact: true });
    assert.equal(await link.count(), 1);
    const card = inbox.locator('[data-inbox-row]').filter({ has: page.getByRole('link', { name: title, exact: true }) });
    assert.deepEqual(await card.getByRole('button').allTextContents(), ['Mark done', 'Snooze', 'Drop']);
    assert.ok(await card.getByRole('button', { name: 'Mark done' }).isEnabled());
    assert.equal(await card.getByText('Today', { exact: true }).count(), 1);
    await link.click();
    const details = page.getByRole('region', { name: `Details for ${title}` });
    assert.equal(await details.getByRole('link', { name: task.label, exact: true }).getAttribute('href'), task.path);
    if (task.call) {
      assert.equal(await details.getByText(/Discussed plans/).textContent(), 'Discussed plans & schedules.');
      assert.equal(await details.locator('blockquote').textContent(), 'Send the plan <today> to R&D.');
    }
    await details.getByRole('button', { name: closeItem }).click();
  }
  assert.deepEqual(reads, ['dashboard']);
  const today = inbox.getByRole('region', { name: 'Your Moves', exact: true });
  const card = today.locator('[data-inbox-row]:not(.home-waiting-card)').filter({ has: page.getByRole('link', { name: /^Read the sample lease/ }) });
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const clickSnooze = async () => {
    await card.hover();
    await card.getByRole('button', { name: 'Snooze', exact: true }).click();
    await page.getByRole('dialog', { name: 'Snooze cards' }).getByRole('button', { name: /^Tomorrow/ }).click();
  };
  const original = state.items[0].base_version;
  const id = state.items[0].item_id;
  await clickSnooze();
  await card.waitFor({ state: 'detached' });
  assert.equal(writes.length, 1);
  const [door, applied] = writes[0];
  assert.deepEqual(applied, { item_id: id, base_version: original, action: 'snooze', until: applied.until, idempotency_key: applied.idempotency_key });
  assert.equal(door, '/api/engine/home/marks');
  const snoozed = waiting.locator('[data-inbox-row].home-waiting-card').filter({ has: page.getByRole('link', { name: /^Read the sample lease/ }) });
  await snoozed.getByText(/^Snoozed until .* [AP]M$/).waitFor();
  assert.deepEqual(await snoozed.getByRole('button').allTextContents(), ['Wake']);
  const snoozedVersion = state.items[0].base_version;
  await undo.click();
  await card.waitFor();
  assert.equal(writes.length, 2);
  assert.notEqual(writes[1][1].idempotency_key, applied.idempotency_key);
  assert.deepEqual(writes[1][1], { item_id: id, base_version: snoozedVersion, action: 'unsnooze', idempotency_key: writes[1][1].idempotency_key });
  assert.equal(await inbox.getByRole('region', { name: 'Your Moves', exact: true }).getByRole('checkbox').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Snooze selected', exact: true }).count(), 0);
  conflict = true;
  await clickSnooze();
  await page.getByText('This card changed. Refreshing your inbox. Your change was not saved.', { exact: true }).waitFor();
  await today.getByRole('link', { name: /Read the revised sample lease/ }).waitFor();
  assert.equal(writes.length, 3);
  const notice = { ...state.items[3] };
  const update = inbox.getByRole('region', { name: /^(Email|Your Moves)$/ }).locator('[data-inbox-row]')
    .filter({ has: page.getByRole('link', { name: /The sample deal moved ahead/ }) });
  await update.hover();
  await update.getByRole('button', { name: 'Drop', exact: true }).click();
  await confirmDrop('Already reviewed.');
  await update.waitFor({ state: 'detached' });
  assert.equal(writes[3][1].action, 'drop');
  assert.equal(writes[3][1].item_id, `notification:${partyId}`);
  assert.equal(writes[3][1].reason, 'Already reviewed.');
  assert.equal(await undo.count(), 0);

  const revised = today.locator('[data-inbox-row]').filter({ has: page.getByRole('link', { name: /Read the revised sample lease/ }) });
  await revised.locator('h3 a').focus();

  await revised.getByRole('button', { name: 'Mark done', exact: true }).click();
  await revised.waitFor({ state: 'detached' });
  const completed = writes.at(-1);
  assert.match(completed[0], /\/next-steps\/.+\/end$/);
  assert.equal(completed[1].base_version, 2147483648);
  await undo.click();
  await revised.waitFor();
  assert.match(writes.at(-1)[0], /\/reopen$/);
  assert.equal(writes.at(-1)[1].base_version, 2147483649);

  const prospect = today.locator('[data-inbox-row]').filter({ has: page.getByRole('link', { name: /Check in about the sample site/ }) });
  await prospect.locator('h3 a').focus();

  await prospect.getByRole('button', { name: 'Mark done', exact: true }).click();
  await prospect.waitFor({ state: 'detached' });
  assert.equal(writes.at(-1)[0], '/api/engine/next-steps/00000000-0000-0000-0000-000000000012/end');
  await undo.click();
  await prospect.waitFor();

  const proposal = '00000000-0000-0000-0000-000000000020';
  const log = '00000000-0000-0000-0000-000000000021';
  const draft = '00000000-0000-0000-0000-000000000022';
  const next = '00000000-0000-0000-0000-000000000023';
  const decline = '00000000-0000-0000-0000-000000000024';
  const leading = '00000000-0000-0000-0000-000000000025';
  const phase = '00000000-0000-0000-0000-000000000026';
  const nested = '00000000-0000-0000-0000-000000000027';
  const remaining = '00000000-0000-0000-0000-000000000028';
  const dismissNested = '00000000-0000-0000-0000-000000000029';
  const otherEmail = '00000000-0000-0000-0000-000000000031';
  const evidence = { evidence: 'Discussed next steps.', source_activity: { kind: 'call', summary: 'The sample call summary.', happened_at: NOW.toISOString() } };
  state.items[2].completion_review = { proposal_id: proposal, can_resolve: false };
  details.set(proposal, { ...evidence, proposal_id: proposal, kind: 'next_step_done' });
  state.items.push(
    { ...notice, title: 'Call suggestions', item_id: `suggestion:${log}`, source_id: log, source_type: 'capture_session',
      deal_id: null, kind_label: 'Call', suggestions: [{ id: log }, { id: phase }] },
    { ...notice, title: 'Sample Sender · Floor plan', item_id: `suggestion:${otherEmail}`, source_id: otherEmail, source_type: 'email_proposal',
      deal_id: null, kind_label: 'Suggestion', suggestions: [{ id: otherEmail }],
      source_activity: { kind: 'email', id: otherEmail, happened_at: '2026-11-03T03:30:00Z' } },
    { ...notice, title: 'Sample Sender · Floor plan', item_id: `suggestion:${leading}`, source_id: leading, source_type: 'email_proposal',
      deal_id: null, kind_label: 'Suggestion', due_on: '2026-11-01', suggestions: [{ id: leading }, { id: next }],
      source_activity: { kind: 'email', id: log, happened_at: '2026-11-01T16:00:00Z' } },
    { ...notice, title: 'Reply to the sample email', item_id: `reply_draft:${draft}`, source_id: draft, source_type: 'email_proposal',
      deal_id: null, due_on: '2026-11-01', kind_label: 'Reply draft', source_version: '1', reply_draft_id: draft, reply_draft_status: 'pending',
      suggestions: [{ id: nested }, { id: dismissNested }, { id: remaining }] },
  );
  details.set(log, { ...evidence, proposal_id: log, kind: 'log_call', target_name: 'Example Dental', what: 'Log the sample call' });
  details.set(next, { ...evidence, proposal_id: next, kind: 'next_step', what: 'Share the plan', due_on: '2026-11-04' });
  details.set(phase, { ...evidence, proposal_id: phase, kind: 'phase_move', to_phase: 'legal' });
  details.set(leading, { ...evidence, proposal_id: leading, kind: 'possible_new_deal',
    source_activity: { kind: 'email' },
    thread: [{ activity_id: leading, happened_at: NOW.toISOString(), sender_name: null,
      body: '&amp;lt; is a literal reference. Our R&D team said &lt;strong&gt;Ready&#33;&lt;/strong&gt;' }] });
  details.set(nested, { ...evidence, proposal_id: nested, kind: 'next_step', what: 'Share the sample plan', due_on: '2026-11-04' });
  details.set(remaining, { ...evidence, proposal_id: remaining, kind: 'possible_new_deal' });
  details.set(dismissNested, { ...evidence, proposal_id: dismissNested, kind: 'file_to_deal', filing_choices: [{ kind: 'deal', label: 'Choose deal' }] });
  details.set(draft, { draft_id: draft, version: 1, status: 'pending', subject: 'Sample reply', body: 'First draft.',
    to: 'sender@example.test', cc: 'partner@example.test', attachments: [{ document_id: dealId, name: 'Sample plan' }],
    source_activity: { kind: 'email', subject: 'Sample email' },
    thread: [{ activity_id: draft, sender_name: 'Pat Example', happened_at: NOW.toISOString(),
      body: '&#65279;Tom &amp; Pat&#39;s &lt;sample&gt;&nbsp;plan.' }] });
  const lead = '00000000-0000-0000-0000-000000000030';
  state.items.push({ ...notice, title: 'New Example · Possible lead', item_id: `suggestion:${lead}`, source_id: lead,
    source_type: 'email_proposal', deal_id: null, open_url: null, source_activity: null,
    suggestions: [{ id: lead, kind: 'email_lead', candidate_id: partyId, activity_id: null }] });
  details.set(lead, { proposal_id: lead, kind: 'email_lead', target_name: 'New Example',
    evidence: 'Asked about leasing a suite.', evidence_quote: 'I am looking to lease a suite.',
    source_activity: { kind: 'email', id: null, sender: 'new@example.test', sender_name: 'New Example',
      happened_at: '2026-01-08T12:00:00Z', subject: null, body: null, summary: null } });
  await refreshOnReturn(page);
  await inbox.getByRole('region', { name: 'Your Moves', exact: true }).locator('.home-tile-title-btn').click();
  const queueModal = page.getByRole('dialog', { name: 'Action Queue' });
  await queueModal.waitFor();
  // Emails open in the Email column's window and every other card in Your Moves'; one window is open at a time.
  const movesModal = page.getByRole('dialog', { name: 'Your Moves' });
  const columnOf = window => window === queueModal ? 'Email' : 'Your Moves';
  const windowOf = new Map();
  const detail = page.locator('.home-focus-detail');
  const closeWindow = async window => {
    await window.getByRole('button', { name: 'Close focus window' }).click();
    await window.waitFor({ state: 'hidden' });
  };
  const ensureModalOpen = async (window = queueModal) => {
    if (await window.isVisible()) return;
    const other = window === queueModal ? movesModal : queueModal;
    if (await other.isVisible()) await closeWindow(other);
    await inbox.getByRole('region', { name: columnOf(window), exact: true }).locator('.home-tile-title-btn').click();
    await window.waitFor();
  };
  const openModalRow = async row => {
    await ensureModalOpen(windowOf.get(row));
    if (width < 1000) {
      const back = detail.getByRole('button', { name: closeReview });
      if (await back.count()) await back.click();
    }
    await row.locator('h3 a').click();
  };
  const closeModalReview = async () => {
    // Every Your Moves card here is followed by an email, so its window closes.
    if (await movesModal.isVisible()) await closeWindow(movesModal);
    else if (width < 1000) {
      const back = detail.getByRole('button', { name: closeReview });
      if (await back.count()) await back.click();
    } else {
      for (const window of [queueModal, movesModal]) if (await window.isVisible()) await closeWindow(window);
    }
  };
  const cardFor = (name, window = queueModal) => {
    const row = window.locator('[data-inbox-row]').filter({ has: page.getByRole('link', { name }) });
    windowOf.set(row, window);
    return row;
  };
  const leadCard = queueModal.locator(`[data-inbox-row="suggestion:${lead}"]`);
  await openModalRow(leadCard);
  await detail.getByRole('heading', { name: 'Possible lead · New Example' }).waitFor();
  await detail.getByText('Asked about leasing a suite.', { exact: true }).waitFor();
  assert.equal(await detail.getByText('I am looking to lease a suite.', { exact: true }).count(), 0);
  await detail.getByText(/new@example.test/).waitFor();
  await detail.getByText(/Jan 8, 2026/).waitFor();
  const leadReview = detail.getByRole('region', { name: /Details for New Example/ });
  assert.equal(await leadReview.getByRole('button', { name: 'Accept', exact: true }).count(), 1);
  assert.equal(await leadReview.getByRole('button', { name: 'Drop', exact: true }).count(), 1);
  await leadReview.getByRole('button', { name: 'Accept', exact: true }).click();
  await leadCard.waitFor({ state: 'detached' });
  await closeModalReview();
  assert.equal(writes.at(-1)[1].decision, 'accept');
  const review = cardFor(/Did this happen\? Review the sample site/, movesModal);
  await openModalRow(review);
  await detail.getByRole('button', { name: 'Snooze', exact: true }).click();
  await page.getByRole('dialog', { name: 'Snooze cards' }).getByRole('button', { name: /^Tomorrow/ }).click();
  await review.waitFor({ state: 'detached' });
  await closeModalReview();
  assert.equal(writes.at(-1)[1].item_id, state.items[2].item_id);
  await undo.click();
  await page.getByText('Undone.', { exact: true }).waitFor();
  await ensureModalOpen(movesModal);
  await review.waitFor();
  await openModalRow(review);
  await detail.getByText('Discussed next steps.', { exact: true }).waitFor();
  await detail.getByText(/From your call on/).waitFor();
  await detail.getByText('Words that prompted this suggestion', { exact: true }).waitFor();
  await detail.getByText(/This step changed after the suggestion/).waitFor();
  assert.equal(await detail.getByRole('button', { name: 'Yes, it’s done' }).isDisabled(), true);
  await detail.getByRole('button', { name: 'Not yet', exact: true }).click();
  await review.waitFor({ state: 'detached' });
  await closeModalReview();
  assert.equal(writes.at(-1)[1].decision, 'dismiss');
  const suggestions = cardFor(/Call suggestions/, movesModal);
  const reply = cardFor(/Reply to the sample email/);
  for (const [row, id] of [[suggestions, `suggestion:${log}`], [reply, `reply_draft:${draft}`]]) {
    const base_version = state.items.find(card => card.item_id === id).base_version;
    await openModalRow(row);
    await detail.getByRole('button', { name: 'Snooze', exact: true }).click();
    await snoozeSaved(page, () => page.getByRole('dialog', { name: 'Snooze cards' }).getByRole('button', { name: /^Tomorrow/ }).click());
    // A snoozed card stays in its column's window, marked snoozed; on a phone its open detail covers the list.
    const snoozed = windowOf.get(row).locator(`[data-inbox-row="${id}"]`).getByText(/^Snoozed until/);
    await snoozed.waitFor({ state: 'attached' });
    await closeModalReview();
    assert.equal(writes.at(-1)[1].item_id, id);
    assert.equal(writes.at(-1)[1].base_version, base_version);
    await undo.click();
    await page.getByText('Undone.', { exact: true }).waitFor();
    await ensureModalOpen(windowOf.get(row));
    await snoozed.waitFor({ state: 'detached' });
  }
  const writesBeforeReview = writes.length;
  await openModalRow(suggestions);
  await detail.getByRole('heading', { name: 'Log a call · Example Dental' }).waitFor();
  await openModalRow(reply);
  await detail.getByRole('region', { name: 'Email thread', exact: true }).waitFor();
  await detail.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await detail.getByRole('region', { name: /Details for Call suggestions/ }).count(), 0);
  await detail.getByRole('textbox', { name: 'Subject', exact: true }).fill('Revised sample reply');
  await detail.getByRole('textbox', { name: 'Message', exact: true }).fill('Edited reply.');
  await openModalRow(suggestions);
  await detail.getByRole('heading', { name: 'Log a call · Example Dental' }).waitFor();
  await openModalRow(reply);
  assert.equal(await detail.getByRole('textbox', { name: 'Subject', exact: true }).inputValue(), 'Revised sample reply');
  assert.equal(await detail.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), 'Edited reply.');
  assert.equal(writes.length, writesBeforeReview);
  await openModalRow(suggestions);
  await detail.getByRole('heading', { name: 'Log a call · Example Dental' }).waitFor();
  await detail.getByRole('button', { name: 'Accept', exact: true }).first().click();
  // The card stays open on the decision left.
  await detail.getByRole('button', { name: 'Accept', exact: true }).nth(1).waitFor({ state: 'detached' });
  assert.equal(writes.at(-1)[1].decision, 'accept');
  proposalRefusals.set(phase, ['version_conflict', 409]);
  await detail.getByRole('button', { name: 'Accept', exact: true }).click();
  await detail.getByRole('alert').filter({ hasText: /This deal has moved since the suggestion/ }).waitFor();
  assert.equal(await detail.getByRole('button', { name: 'Review updated card' }).count(), 0);
  const callReview = detail.getByRole('region', { name: /Details for Call suggestions/ });
  const callDrop = callReview.getByRole('button', { name: 'Drop', exact: true });
  await callDrop.click();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Drop with a reason' }).waitFor({ state: 'detached' });
  assert.equal(await callReview.isVisible(), true);
  assert.equal(await callDrop.evaluate(node => node === document.activeElement), true);
  await callDrop.click();
  await confirmDrop('The deal already moved.');
  await suggestions.waitFor({ state: 'detached' });
  await closeModalReview();
  assert.equal(writes.at(-1)[1].decision, 'dismiss');
  await ensureModalOpen();
  const email = queueModal.locator(`[data-inbox-row="suggestion:${leading}"]`);
  const sameSubject = queueModal.locator(`[data-inbox-row="suggestion:${otherEmail}"]`);
  const subjectLinks = queueModal.getByRole('link', { name: /Sample Sender · Floor plan/ });
  assert.equal(await subjectLinks.count(), 2);
  await sameSubject.getByText(/Nov 2, 2026, 9:30 PM/).waitFor();
  await email.getByText(/Nov 1, 2026, 10:00 AM/).waitFor();
  assert.equal(await subjectLinks.first().locator('xpath=ancestor::article').getAttribute('data-inbox-row'), `suggestion:${otherEmail}`);
  await openModalRow(reply);
  await detail.getByRole('textbox', { name: 'Subject', exact: true }).waitFor();
  await closeModalReview();
  await ensureModalOpen();
  await email.getByRole('link', { name: /Sample Sender · Floor plan/ }).focus();
  await page.keyboard.press('Enter');
  await detail.getByRole('region', { name: /Details for Reply to the sample email/ }).waitFor({ state: 'detached' });
  assert.equal(await email.getByText('Suggestion', { exact: true }).count(), 0);
  assert.equal(await email.getByText(/days late/).count(), 0);
  assert.equal(await email.getByRole('button', { name: 'Mark done', exact: true }).count(), 0);
  const possibleDeal = detail.getByRole('region', { name: 'Possible new deal', exact: true });
  await possibleDeal.getByRole('button', { name: 'Accept', exact: true }).waitFor();
  const suggestionExcerpt = detail.getByRole('region', { name: 'Email thread', exact: true })
    .getByText(/is a literal reference/);
  assert.equal(await suggestionExcerpt.textContent(), '&lt; is a literal reference. Our R&D team said <strong>Ready!</strong>');
  assert.equal(await suggestionExcerpt.locator('strong').count(), 0);
  await possibleDeal.getByRole('button', { name: 'Drop', exact: true }).waitFor();
  const step = detail.getByRole('region', { name: 'Next step', exact: true });
  for (const [error, status, message] of [
    ['open_step_exists', 409, /You already have an open step for this client or deal/],
    ['invalid_field_value', 422, /This suggestion could not be saved/],
  ]) {
    proposalRefusals.set(next, [error, status]);
    await step.getByRole('button', { name: 'Accept', exact: true }).click();
    await detail.getByRole('alert').filter({ hasText: message }).waitFor();
    assert.equal(await detail.getByRole('button', { name: 'Retry same review request' }).count(), 0);
    await page.keyboard.press('Escape');
    if (width >= 1000) await queueModal.waitFor({ state: 'hidden' });
    await openModalRow(email);
  }
  await step.getByRole('textbox', { name: 'Next step', exact: true }).fill('Share the revised plan');
  await step.getByRole('button', { name: 'Accept', exact: true }).click();
  await detail.getByRole('textbox', { name: 'Next step', exact: true }).waitFor({ state: 'detached' });
  assert.ok(writes.at(-1)[0].includes(next));
  assert.deepEqual(writes.at(-1)[1].edits, { what: 'Share the revised plan', due_on: '2026-11-04' });
  assert.equal(await reply.getByText(/days late/).count(), 0);
  await openModalRow(reply);
  const replyExcerpt = detail.getByRole('region', { name: 'Email thread', exact: true }).getByText(/Tom & Pat/);
  await replyExcerpt.waitFor();
  assert.equal(await replyExcerpt.textContent(), "Tom & Pat's <sample>\u00a0plan.");
  await detail.getByRole('link', { name: 'Sample plan', exact: true }).waitFor();
  assert.equal(await cardFor(/Remaining email suggestion/).count(), 0);
  await detail.getByRole('button', { name: 'Accept', exact: true }).first().click();
  await detail.getByText('Suggestion accepted.', { exact: true }).waitFor();
  assert.match(writes.at(-1)[0], new RegExp(`/proposals/${nested}/decision$`));
  const filingRegion = detail.getByRole('region', { name: 'File this email', exact: true });
  assert.equal(await filingRegion.getByRole('button', { name: 'Dismiss' }).count(), 0);
  await filingRegion.getByRole('button', { name: 'Drop', exact: true }).click();
  const filingDialog = page.getByRole('dialog', { name: 'Drop with a reason' });
  await filingDialog.getByRole('heading', { name: 'Drop this filing suggestion?' }).waitFor();
  await page.keyboard.press('Escape');
  await filingDialog.waitFor({ state: 'detached' });
  const dropFiling = filingRegion.getByRole('button', { name: 'Drop', exact: true });
  assert.equal(await dropFiling.evaluate(node => node === document.activeElement), true);
  await dropFiling.click();
  await confirmDrop('Already filed.');
  await detail.getByText('Suggestion dropped.', { exact: true }).waitFor();
  assert.match(writes.at(-1)[0], new RegExp(`/proposals/${dismissNested}/decision$`));
  assert.equal(writes.at(-1)[1].decision, 'dismiss');
  assert.equal(writes.at(-1)[1].reason, 'Already filed.');
  assert.equal(await detail.getByRole('region', { name: /Details for Reply to the sample email/ }).evaluate(node => node === document.activeElement), true);
  assert.equal(await detail.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), 'Edited reply.');
  await detail.getByRole('button', { name: 'Save draft', exact: true }).click();
  await detail.getByText('Saved as a draft. Nothing was sent.', { exact: true }).waitFor();
  assert.deepEqual(writes.at(-1)[1], { idempotency_key: writes.at(-1)[1].idempotency_key, version: 1, subject: 'Revised sample reply', body: 'Edited reply.' });
  const draftCard = state.items.find(row => row.reply_draft_id === draft);
  const draftRecord = details.get(draft);
  await closeModalReview();
  Object.assign(draftRecord, { version: 3, body: 'Saved again from another tab.' });
  Object.assign(draftCard, { source_version: '3', title: 'Reply to the sample email (updated)' });
  await refreshOnReturn(page);
  await ensureModalOpen();
  await reply.getByRole('link', { name: `Reply to the sample email (updated) (${reader})`, exact: true }).waitFor();
  await openModalRow(reply);
  const message = detail.getByRole('textbox', { name: 'Message', exact: true });
  await detail.getByText('Saved again from another tab.', { exact: true }).waitFor();
  await detail.getByRole('button', { name: 'Edit', exact: true }).click();
  await message.fill('Final edited reply.');
  await openModalRow(email);
  await openModalRow(reply);
  await detail.getByRole('button', { name: 'Send reply', exact: true }).click();
  await reply.waitFor({ state: 'detached' });
  await closeModalReview();
  await ensureModalOpen();
  const fallback = cardFor(/Remaining email suggestion/);
  await fallback.locator('.inbox-why').getByText(/(^| · )Sending( · |$)/).waitFor();
  assert.deepEqual(writes.at(-1)[1], { idempotency_key: writes.at(-1)[1].idempotency_key, version: 3, subject: 'Revised sample reply',
    body: 'Final edited reply.', to: 'sender@example.test', cc: 'partner@example.test', document_ids: [dealId] });
  await openModalRow(fallback);
  await detail.getByRole('status').filter({ hasText: 'Sending' }).waitFor();
  assert.equal(await detail.getByRole('button', { name: 'Accept', exact: true }).isEnabled(), true);
  assert.equal(await detail.getByRole('button', { name: 'Send reply', exact: true }).count(), 0);
  await closeModalReview();
  const fallbackCard = state.items.find(row => row.item_id === `suggestion:${remaining}`);
  Object.assign(draftRecord, { status: 'failed', failure_reason: 'submission_recipients_invalid' });
  Object.assign(fallbackCard.fallback_reply_draft, { status: 'failed', failure_reason: draftRecord.failure_reason });
  await refreshOnReturn(page);
  await ensureModalOpen();
  await fallback.locator('.inbox-why').getByText(/Didn't send/).waitFor();
  await openModalRow(fallback);
  await detail.getByRole('status').filter({ hasText: /^Didn't send/ }).waitFor();
  await detail.getByRole('status').filter({ hasText: /Correct them and send again/ }).waitFor();
  assert.equal(await detail.getByRole('textbox', { name: 'Reason for declining' }).count(), 0);
  const to = detail.getByRole('textbox', { name: 'To', exact: true });
  assert.equal(await to.inputValue(), 'sender@example.test');
  await to.fill('not an address');
  await detail.getByRole('button', { name: 'Send reply', exact: true }).click();
  assert.equal(writes.at(-1)[1].version, 3);
  await to.fill('sender@example.org');
  const cc = detail.getByRole('textbox', { name: 'CC', exact: true });
  await cc.fill('');
  await detail.getByRole('button', { name: 'Send reply', exact: true }).click();
  assert.equal(writes.at(-1)[1].version, 3);
  await cc.fill('partner@example.org');
  await detail.getByRole('button', { name: 'Send reply', exact: true }).click();
  await detail.getByRole('status').filter({ hasText: 'Sending' }).waitFor();
  assert.deepEqual(writes.at(-1)[1], { idempotency_key: writes.at(-1)[1].idempotency_key, version: 4, subject: 'Revised sample reply',
    body: 'Final edited reply.', to: 'sender@example.org', cc: 'partner@example.org', document_ids: [dealId] });
  await closeModalReview();
  Object.assign(draftRecord, { status: 'failed', failure_reason: 'mailbox_rejected' });
  Object.assign(fallbackCard.fallback_reply_draft, { status: 'failed', failure_reason: draftRecord.failure_reason });
  await refreshOnReturn(page);
  await ensureModalOpen();
  await fallback.locator('.inbox-why').getByText(/Didn't send/).waitFor();
  await openModalRow(fallback);
  await detail.getByRole('status').filter({ hasText: /Reply from Outlook/ }).waitFor();
  assert.equal(await detail.getByRole('button', { name: 'Send reply', exact: true }).count(), 0);
  assert.equal(await detail.getByRole('textbox', { name: /^(To|CC)$/ }).count(), 0);
  await closeModalReview();
  Object.assign(draftRecord, { status: 'failed', failure_reason: 'aborted_before_dispatch' });
  Object.assign(fallbackCard.fallback_reply_draft, { status: 'failed', failure_reason: draftRecord.failure_reason });
  await refreshOnReturn(page);
  await ensureModalOpen();
  await fallback.getByText(/Sending stopped before delivery/).waitFor();
  await openModalRow(fallback);
  await detail.getByRole('button', { name: 'Send reply', exact: true }).click();
  // The card keeps its suggestion, so it stays open.
  await detail.getByRole('status').filter({ hasText: 'Sending' }).waitFor();
  await closeModalReview();
  await ensureModalOpen();
  await fallback.locator('.inbox-why').getByText(/(^| · )Sending( · |$)/).waitFor();
  assert.equal(writes.at(-1)[1].version, 5);
  details.set(decline, { ...details.get(draft), draft_id: decline, version: 1, status: 'pending' });
  state.items.push({ ...notice, title: 'Another sample draft', item_id: `reply_draft:${decline}`, source_id: decline,
    source_type: 'email_proposal', deal_id: null, kind_label: 'Reply draft', source_version: '1', reply_draft_id: decline, reply_draft_status: 'pending' });
  await refreshOnReturn(page);
  const declined = cardFor(/Another sample draft/);
  await openModalRow(declined);
  await detail.getByRole('button', { name: 'Edit', exact: true }).click();
  const declinedMessage = detail.getByRole('textbox', { name: 'Message', exact: true });
  assert.equal(await declinedMessage.inputValue(), 'Final edited reply.');
  await declinedMessage.fill('Unsaved text to drop.');
  const draftReview = detail.getByRole('region', { name: /Details for Another sample draft/ });
  const draftDrop = draftReview.getByRole('button', { name: 'Drop', exact: true });
  await draftDrop.click();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Drop with a reason' }).waitFor({ state: 'detached' });
  assert.equal(await draftReview.isVisible(), true);
  assert.equal(await draftDrop.evaluate(node => node === document.activeElement), true);
  await draftDrop.click();
  await confirmDrop('Already answered.');
  await declined.waitFor({ state: 'detached' });
  await closeModalReview();
  if (await queueModal.isVisible()) {
    await page.keyboard.press('Escape');
    await queueModal.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(writes.at(-1)[1], { idempotency_key: writes.at(-1)[1].idempotency_key, version: 1, reason: 'Already answered.' });
  const lease = inbox.locator('[data-inbox-row]').filter({ has: page.getByRole('link', { name: /Read the revised sample lease/ }) });
  await lease.hover();
  await lease.getByRole('button', { name: 'Snooze', exact: true }).click();
  await snoozeSaved(page, () => page.getByRole('dialog', { name: 'Snooze cards' }).getByRole('button', { name: /^Tomorrow/ }).click());
  const earlierUntil = writes.at(-1)[1].until;
  async function undoRestore(label, action, until, advanceClock = false) {
    // The bottom toast sits over In motion and waiting at 1440px, so this uses the keyboard.
    await lease.getByRole('button', { name: label, exact: true }).press('Enter');
    await today.getByRole('link', { name: /Read the revised sample lease/ }).waitFor();
    const version = state.items[0].base_version;
    const key = writes.at(-1)[1].idempotency_key;
    if (advanceClock) await page.clock.setFixedTime(new Date(Date.parse(earlierUntil) + 60_000));
    await undo.click();
    await page.locator('.toast').getByText('Undone.', { exact: true }).waitFor();
    const restored = writes.at(-1)[1];
    assert.deepEqual(restored, { item_id: id, base_version: version, action, idempotency_key: restored.idempotency_key,
      ...(until && { until }) });
    assert.notEqual(restored.idempotency_key, key);
  }
  await undoRestore('Wake', 'snooze', earlierUntil);
  await undoRestore('Wake', 'unsnooze', undefined, true);
  assert.equal(await lease.getByRole('button', { name: 'Hide from inbox', exact: true }).count(), 0);
  await lease.locator('h3 a').click();
  await page.locator('.home-inline-review a.inbox-source').first().click();
  await page.waitForURL(url => url.pathname === '/deals' && url.searchParams.get('step') === state.items[0].action_id);
});

for (const [width, theme, planner] of [[390, 'light'], [390, 'dark'], [1440, 'light'], [1440, 'dark'], [390, 'dark', true]]) test(`engine card copy and actions ${width} ${theme}${planner ? ' with tour planning on' : ''}`, async t => {
  const { page, open } = await scenario(t, { root: join(outDir, 'site'), now: NOW, page: { viewport: { width, height: 900 } } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(theme => localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ theme, walkthroughSeen: { joe: true } })), theme);
  await page.route('**/auth/session', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));

  await page.route(url => url.pathname === '/deals' && !url.searchParams.has('mode'), route => {
    const url = new URL(route.request().url());
    url.searchParams.set('mode', 'live');
    return route.fulfill({ status: 302, headers: { location: url.href } });
  });

  if (planner) await page.route(url => url.pathname === '/deals' && url.searchParams.has('mode'), async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('<html', '<html data-deal-tours-from-engine') });
  });
  const tourRequests = [];
  await page.route('**/api/engine/deals/*/tours', route => {
    tourRequests.push(route.request().url());
    return route.fulfill({ json: { tours: [] } });
  });

  const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
  const deal = id(1), step = id(2), checklist = id(3), otherStep = id(4), reviewStep = id(5), property = id(14);
  const carrPropertyRequests = [];
  await page.route('**/api/tours/property-evidence/v1?*', route => {
    const selected = new URL(route.request().url()).searchParams.get('property_id');
    carrPropertyRequests.push(selected);
    return route.fulfill({ json: { data: { schema: 'tour-property-evidence.v1', property_id: selected,
      facts: { site_address: { status: 'reviewed', value: selected === property ? '100 Cedar Suite' : '200 Other Suite' } },
    } } });
  });
  const dealUrl = `/deals?deal=${deal}`;
  const stepUrl = id => `${dealUrl}&focus=next-step&step=${id}`;
  const row = (number, source_type, title, why, primary_action, fields = {}) => ({
    item_id: `${source_type}:${id(number)}`, source_type, source_id: id(number), source_version: '1',
    source_state: 'needs_attention', base_version: '1:0:inbox', title, why, primary_action,
    activity_at: NOW.toISOString(), completed_at: null, due_on: null, hold_until: null, snoozed_until: null,
    disposition: 'inbox', section: 'inbox', unseen: false, context_label: 'Example Dental', open_url: dealUrl,
    kind_label: 'Task', action_id: null, action_version: null, deal_id: deal, merged_source_ids: [id(number)],
    waiting_version: 0, waiting_on: null, ...fields,
  });
  const completed = { source_state: 'done', section: 'done', completed_at: NOW.toISOString() };
  const task = row(2, 'next_action', 'Follow-up due for Example Dental — send the lease', 'Pat requested the lease at the tour.', 'Mark done',
    { action_id: step, action_version: 1, open_url: stepUrl(step), due_on: '2026-11-02', days_late: 1 });
  const followUp = row(19, 'capture_post_call_action', 'Call with Pat Example left a follow-up — call Pat back',
    'Pat asked for a callback.', 'Mark done', { kind_label: 'Call follow-up', action_id: id(19), action_version: 1,
      open_url: `/calls?session=${id(12)}`, source_activity: { kind: 'call', happened_at: NOW.toISOString(), contact: 'Pat Example' } });
  const completion = row(5, 'notification', 'A call may confirm a step for Example Dental — check whether the plan was sent',
    'The call mentions that the plan was sent.', 'Review completion',
    { open_url: stepUrl(reviewStep), completion_review: { proposal_id: id(8), next_step_id: reviewStep, can_resolve: true } });
  const activity = { kind: 'meeting', id: id(9), happened_at: '2026-11-03T02:00:00Z', summary: 'The practice asked for a floor plan.' };
  const meeting = row(6, 'notification', 'Meeting about Example Dental left a decision — review suggestions', 'The practice asked for a floor plan.',
    'Review suggestions', { item_id: `suggestion:${id(6)}`, kind_label: 'Suggestion', deal_id: null, suggestions: [{ id: id(10) }], source_activity: activity });
  const call = row(11, 'capture_session', 'Call with Pat Example left a decision — review suggestions', 'Pat asked for a callback.',
    'Review suggestions', { item_id: `suggestion:${id(11)}`, kind_label: 'Call', deal_id: null, open_url: `/calls?session=${id(12)}`,
      suggestions: [{ id: id(13) }], source_activity: { ...activity, kind: 'call', id: id(12) } });
  const reminder = row(3, 'notification', 'Checklist item due for Example Dental — review lease clauses', 'The lease checklist is due today.',
    'Open checklist item', { kind_label: 'Update', checklist_item_ref: `deal-item:${checklist}` });
  const requirement = row(18, 'notification', 'Checklist item due for Example Dental — read attorney comments',
    'The attorney comments are ready.', 'Open checklist item', { kind_label: 'Update', checklist_item_ref: 'attorney_comments' });
  const feedback = row(7, 'notification', 'Tour feedback on Cedar Suite — review feedback', 'The exam rooms are bright. Recorded Nov 3, 2026.',
    'Review feedback', { kind: 'tour_feedback', kind_label: 'Tour feedback', open_url: `${dealUrl}&property=${property}${planner ? '&mode=live' : ''}` });
  const ownDone = row(15, 'next_action', 'Follow-up completed for Example Dental — send the brochure', 'Pat had asked for a brochure.', 'Open',
    { ...completed, action_id: id(15), action_version: 1, undo_completion: true, open_url: stepUrl(id(15)) });
  const otherDone = row(4, 'next_action', 'Follow-up completed for Example Dental — send the brochure cover', undefined, 'Open',
    { ...completed, action_id: otherStep, action_version: 1, undo_completion: false, open_url: `${dealUrl}&focus=next-step` });
  const legacy = row(16, 'email_proposal', 'Pat Example · Sample lease', undefined, undefined,
    { item_id: `suggestion:${id(16)}`, kind_label: 'Suggestion', deal_id: null, suggestions: [{ id: id(17) }] });
  let items = [task, followUp, reminder, requirement, completion, meeting, call, feedback, legacy, ownDone, otherDone];
  let shown;
  let savedStepDescription = 'Send the signed lease';
  const writes = [];
  await page.route('**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6', route =>
    route.fulfill({ json: dashboardOf(shown ? items.filter(item => item.item_id === shown) : items) }));
  await page.route('**/mcp', route => {
    const { name, arguments: args } = route.request().postDataJSON().params;
    let result = { ok: true, items: [], deals: [] };
    if (name === 'read-home-inbox-v5') result = { ...result, schema_version: 'home-inbox.v5', engine_marks: true, home_mark_drop: true,
      home_proposal_drop: true, truncated: false, limit: 1000, working_collapsed: true, items };
    if (name === 'get-deal-room') result = { deal_id: args.deal, name: 'Example Dental', email_follow_ups: [],
      next_actions: [{ id: step, description: savedStepDescription, owner: 'joe', status: 'done',
        ...(width === 1440 && { title: 'Signed lease' }) }],
      items: [{ id: checklist, title: 'Review lease clauses', status: 'open', bullets: [] }],
      checklist: { schema_version: 'deal-checklist.v1', template_state: 'current', due_items: [], phases: [
        { id: 'legal', label: 'Legal', items: [{ id: 'attorney_comments', label: 'Read attorney comments', status: 'due',
          evidence_ref: 'Example attorney memo', source: { record_verb: 'add-deal-note' } }] },
      ] } };
    if (name === 'read-engine-home-proposal') result = { proposal_id: args.id,
      kind: args.id === id(8) ? 'next_step_done' : 'next_step', what: 'Send the floor plan', evidence: 'Discussed the plan.', source_activity: { ...activity, kind: args.id === id(13) ? 'call' : 'meeting' } };
    if (name === 'decide-engine-home-proposal') {
      writes.push([name, args.id, args.decision]);
      items = items.filter(item => item.completion_review?.proposal_id !== args.id && !item.suggestions?.some(entry => entry.id === args.id));
      result = { proposal_id: args.id, status: 'accepted' };
    }
    if (name === 'end-engine-home-step') {
      writes.push([name, args.id, args.resolution]);
      items = items.map(item => item === task ? { ...item, ...completed, primary_action: 'Open', action_version: 2, undo_completion: true } : item);
      result = { next_step_id: args.id, status: 'done', change_id: 2 };
    }
    if (name === 'reopen-engine-home-step') {
      writes.push([name, args.id]);
      items = items.map(item => item === ownDone ? { ...item, source_state: 'needs_attention', section: 'inbox', completed_at: null, primary_action: 'Mark done', undo_completion: false } : item);
      result = { next_step_id: args.id, status: 'open' };
    }
    if (name === 'save-engine-home-mark') {
      writes.push([name, args.item_id, args.action]);
      items = items.filter(item => item.item_id !== args.item_id);
      result = { ok: true, item_id: args.item_id, base_version: '1:1:inbox', previous: { disposition: null, snoozed_until: null } };
    }
    return route.fulfill({ json: { result: { content: [{ type: 'text', text: JSON.stringify(result) }] } } });
  });
  await open('/?mode=live');
  const card = item => page.locator(`[data-inbox-row="${item.item_id}"]`);
  // A save from an open item opens the next one; the steps below go on from the list.
  const closeOpen = async () => {
    const close = page.locator('.home-inline-review > header button:last-child');
    if (await close.count()) await close.click();
  };
  const section = name => page.getByRole('region', { name, exact: true });
  const reminder_ = item => item.action_id !== null;
  // With a pointer, a move's Mark done shows once its row has keyboard focus.
  const button = item => reminder_(item) ? card(item).getByRole('button', { name: 'Mark done', exact: true }) : card(item).locator('h3 a');
  const reveal = item => reminder_(item) ? card(item).locator('h3 a').focus() : undefined;
  await card(task).waitFor();
  const gone = item => page.waitForFunction(id =>
    ![...document.querySelectorAll('[data-inbox-row]')].some(row => row.dataset.inboxRow === id), item.item_id);
  const show = async item => {
    shown = item.item_id;
    await open('/?mode=live');
    await card(item).waitFor();
  };
  if (process.env.HOME_CARD_SCREENSHOTS) {
    await mkdir(process.env.HOME_CARD_SCREENSHOTS, { recursive: true });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(process.env.HOME_CARD_SCREENSHOTS, `home-${width}-${theme}.png`), fullPage: true });
  }

  for (const item of [task, followUp, reminder, requirement, completion, meeting, call, feedback]) {
    await show(item);
    const title = card(item).getByRole('heading', { name: item.title, exact: true });
    assert.ok((await title.evaluate(heading => heading.parentElement.querySelector(':scope > .inbox-why')?.textContent)).endsWith(item.why));
    await reveal(item);
    const box = await (reminder_(item) ? button(item) : card(item).getByRole('button').first()).boundingBox();
    assert.ok(box?.width >= controlFloor(width) && box?.height >= controlFloor(width), `${item.primary_action} touch target`);
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (width === 390) {
    await page.addScriptTag({ content: axe.source });
    const violations = await section('Inbox cards').evaluate(async root =>
      (await window.axe.run(root, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations);
    assert.deepEqual(violations, []);
  }
  for (const item of [task, followUp, reminder, requirement, completion, meeting, call, feedback]) {
    await show(item);
    const actions = await card(item).getByRole('button').allTextContents();
    if (reminder_(item)) assert.deepEqual(actions, ['Mark done', 'Snooze', 'Drop']);
    else assert.ok(actions.includes('Snooze') && !actions.includes('Review'), `${item.title} snoozes from its row: ${actions}`);
  }
  await show(task);
  await card(task).getByText('1 day late', { exact: false }).waitFor();
  assert.equal(await card(ownDone).count(), 0);
  assert.equal(await card(otherDone).count(), 0);
  await show(legacy);
  assert.deepEqual(await card(legacy).getByRole('button').allTextContents(), ['Snooze', 'Drop']);

  await show(meeting);
  await button(meeting).click();
  await page.getByText(/From this meeting.*Nov 2/).waitFor();
  await page.getByRole('region', { name: /Details for/ }).getByRole('button', { name: closeAny }).click();
  await show(call);
  await button(call).click();
  await page.getByText(/From your call.*Nov 2/).waitFor();
  assert.equal(await card(meeting).getByRole('region', { name: /Details for/ }).count(), 0);
  await page.getByRole('region', { name: /Details for/ }).getByRole('button', { name: 'Accept', exact: true }).click();
  await gone(call);
  assert.deepEqual(writes.at(-1), ['decide-engine-home-proposal', id(13), 'accept']);
  await closeOpen();
  await show(completion);
  await button(completion).click();
  const detail = page.getByRole('region', { name: /Details for/ });
  await detail.getByText('Discussed the plan.', { exact: true }).waitFor();
  assert.equal(await detail.getByRole('link', { name: 'Example Dental', exact: true }).getAttribute('href'), stepUrl(reviewStep));
  await detail.getByRole('button', { name: 'Yes, it’s done', exact: true }).click();
  await gone(completion);
  await closeOpen();
  assert.deepEqual(writes.at(-1), ['decide-engine-home-proposal', id(8), 'accept']);
  await show(feedback);
  await button(feedback).click();
  const feedbackReview = page.getByRole('region', { name: /Details for/ });
  await feedbackReview.getByText(feedback.why, { exact: true }).waitFor();
  await feedbackReview.getByRole('link', { name: 'Open property', exact: true }).click();
  if (planner) await page.locator('html[data-deal-tours-from-engine]').waitFor({ state: 'attached' });
  const propertyView = page.getByRole('region', { name: 'Property from tour feedback' });
  await propertyView.getByText('100 Cedar Suite', { exact: true }).waitFor();
  assert.deepEqual(carrPropertyRequests, [property]);
  assert.equal(await propertyView.getByText('200 Other Suite', { exact: true }).count(), 0);
  // The deal page counts its tours to fold an empty Tours tab; the property view reads none of its own.
  assert.ok(tourRequests.every(url => url.endsWith(`/api/engine/deals/${deal}/tours`)), tourRequests.join());
  await open('/?mode=live');
  await show(feedback);
  await button(feedback).click();
  await feedbackReview.getByRole('button', { name: 'Done', exact: true }).click();
  await gone(feedback);
  await closeOpen();
  assert.deepEqual(writes.at(-1), ['save-engine-home-mark', feedback.item_id, 'done']);
  await show(task);
  await reveal(task);
  await button(task).click();
  await gone(task);
  assert.deepEqual(writes.at(-1), ['end-engine-home-step', step, 'done']);
  // A checklist item opens beside the list; its record link opens the item on the deal page.
  await show(reminder);
  await button(reminder).click();
  await page.locator('.home-inline-review a.inbox-source').click();
  await page.getByRole('dialog', { name: 'Review lease clauses', exact: true }).waitFor();
  await open('/?mode=live');
  await show(requirement);
  await button(requirement).click();
  await page.locator('.home-inline-review a.inbox-source').click();
  await page.getByText('Example attorney memo', { exact: true }).waitFor();
  await open(`${stepUrl(step)}&mode=live`);
  const completedStep = page.getByRole('region', { name: 'Completed step', exact: true });
  await completedStep.getByText('Send the signed lease', { exact: true }).waitFor();
  await page.waitForFunction(id => document.activeElement?.getAttribute('data-detail-focus') === `next-step-${id}`, step);
  savedStepDescription = 'Send the updated signed lease';
  // Refresh waits in Edit details; this deal read starts from it without leaving Overview.
  await page.locator('[data-refresh-detail][aria-label="Refresh deal"]').dispatchEvent('click');
  await completedStep.getByText(savedStepDescription, { exact: true }).waitFor();
});

for (const width of [390, 1440]) test(`Follow-up destinations retain exact steps and their origin at ${width}px`, async t => {
  const { page, open } = await scenario(t, { root: join(outDir, 'site'), now: NOW, page: { viewport: { width, height: 900 } } });
  page.setDefaultTimeout(5000);
  const prospect = '00000000-0000-4000-8000-000000000031';
  const person = '00000000-0000-4000-8000-000000000032';
  const prospectStep = '00000000-0000-4000-8000-000000000033';
  const relationshipStep = '00000000-0000-4000-8000-000000000034';
  const otherStep = '00000000-0000-4000-8000-000000000035';
  const completedStep = '00000000-0000-4000-8000-000000000036';
  const tasks = [
    [prospectStep, 'Ask about the site', `/deals?prospect=${prospect}&focus=follow-up&step=${prospectStep}&mode=live`],
    [relationshipStep, 'Send the floor plan', `/relationships?node=party:${person}&step=${relationshipStep}&mode=live`],
    [completedStep, 'Confirm the tour', `/deals?prospect=${prospect}&focus=follow-up&step=${completedStep}&mode=live`],
  ];
  const at = NOW.toISOString();
  const inbox = {
    ok: true, schema_version: 'home-inbox.v5', truncated: false, limit: 1000, engine_marks: true,
    working_collapsed: true, home_mark_drop: true,
    items: tasks.map(([id, title, open_url]) => ({
      item_id: `next_action:${id}`, source_id: id, source_type: 'next_action', source_version: '3',
      source_state: id === completedStep ? 'done' : 'needs_attention', activity_at: at,
      completed_at: id === completedStep ? at : null, due_on: '2026-11-03',
      hold_until: null, unseen: false, disposition: 'inbox', snoozed_until: null, section: id === completedStep ? 'done' : 'inbox',
      base_version: '3:0:inbox', waiting_version: 0, waiting_on: null, context_label: 'Example contact', title, open_url, kind_label: 'Task',
      merged_source_ids: [id], action_id: id, action_version: 3, deal_id: null,
    })),
  };
  const origin = { set_by: 'Example Partner', set_at: at };
  const prospectRow = { party_id: prospect, name: 'Example Practice', how_found: 'referral',
    owner: 'joe', needs_attention: false, latest_note: null, change_id: 1, notes: [],
    follow_ups: [
      { next_step_id: otherStep, owner: 'dell', what: 'Older step with no recorded origin',
        due_on: '2026-11-01', change_id: 2, set_at: at, set_by: null, set_from: null },
      { next_step_id: prospectStep, owner: 'joe', what: tasks[0][1],
        due_on: '2026-11-03', change_id: 3, ...origin, set_from: 'email' },
    ],
  };
  await page.addInitScript(() => localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ walkthroughSeen: { joe: true } })));
  await page.route('**/auth/session', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
  await page.route('**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6', route =>
    route.fulfill({ json: dashboardOf(inbox.items) }));
  await page.route('**/mcp', route => {
    const { id, params } = route.request().postDataJSON();
    const board = { schema_version: 'local-deals-board.v2', actor: 'joe', deals: [], board_from_engine: true, engine_prospects: true, next_deal_saves: true };
    const value = params.name === 'read-home-inbox-v5' ? inbox : params.name === 'deal-room-board' ? board : { items: [] };
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(value) }] } } });
  });
  await page.route('**/api/engine/prospects**', route => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith(prospect)) return route.fulfill({ json: { prospects: [prospectRow], count: 1 } });
    const completed = url.searchParams.get('step') === completedStep;
    return route.fulfill({ json: { ...prospectRow, ...(completed && { completed_follow_up: {
      next_step_id: completedStep, owner: 'joe', what: tasks[2][1],
      due_on: '2026-11-03', change_id: 4, ...origin, set_from: 'email',
    } }) } });
  });
  let olderEngine = false;
  await page.route('**/api/v1/business/relationships?*', route => {
    const step = new URL(route.request().url()).searchParams.get('step');
    if (olderEngine && step) return route.fulfill({ status: 400, json: { error: 'QUERY_INVALID' } });
    return route.fulfill({ json: { schema: 'carr-relationship-network.v1',
      observed_at: at, valid_until: new Date(NOW.getTime() + 120_000).toISOString(),
      nodes: [{ id: `party:${person}`, kind: 'contact', name: 'Example Contact', verticals: [] }],
      referrals: [], edges: [], suggestions: [],
      ...(step === relationshipStep && { focused_step: { id: step, party_id: person, what: tasks[1][1], status: 'open', ...origin, set_from: 'meeting' } }),
    } });
  });

  for (const [id, title] of tasks) {
    const isProspect = id !== relationshipStep;
    await open('/?mode=live');
    const link = page.getByRole('link', { name: title, exact: true });
    if (id === completedStep) {
      await page.getByRole('region', { name: 'Your Moves', exact: true }).waitFor();
      assert.equal(await link.count(), 0);
      await open(tasks.find(([stepId]) => stepId === id)[2]);
    } else {
      await link.click();
      await page.getByRole('region', { name: `Details for ${title}` }).locator('a.inbox-source').click();
    }
    const dialog = page.getByRole('dialog', { name: isProspect ? 'Example Practice' : 'Example Contact' });
    const step = dialog.locator(':focus');
    await step.getByText(/Set by Example Partner · Nov 3.*10:00 AM · From an? (email|meeting)/).waitFor();
    assert.match(await step.innerText(), new RegExp(title));
    assert.match(await step.innerText(), isProspect ? /From an email/ : /From a meeting/);
    if (id === completedStep) assert.match(await step.innerText(), /Done/);
    const box = await step.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 900);
    if (isProspect) {
      const unknown = dialog.getByRole('listitem').filter({ hasText: 'Older step with no recorded origin' });
      assert.doesNotMatch(await unknown.innerText(), /Set |From /);
    }
  }
  olderEngine = true;
  await open(tasks[1][2]);
  const contact = page.getByRole('dialog', { name: 'Example Contact' });
  await contact.waitFor();
  assert.equal(await contact.getByText(tasks[1][1], { exact: true }).count(), 0);
  assert.equal(await page.getByText('Connections temporarily unavailable').isVisible(), false);
});

for (const fragment of ['homeCallTasks', 'homeEmailFollowups', 'homeOverdueReviews', 'homeBrief', 'homeReplyOutcomes']) test(`legacy Home bookmark ${fragment}`, async t => {
  const run = await scenario(t, { root: join(outDir, 'site'), now: NOW, page: {} });
  const { page } = run;
  await run.open(`/?review=2#${fragment}`);
  await page.waitForURL(url => url.pathname === '/' && url.search === '?review=2' && !url.hash, { timeout: 5000 });
  await page.locator('#homeRoot[data-home-ready]').waitFor();
});

test('Calendar rail stays empty with no Page tools at narrow desktop sizes', async t => {
  const run = await scenario(t, { root: join(outDir, 'site'), now: NOW, page: {} });
  const { page } = run;
  for (const width of [1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 700 });
    await run.open(`/calendar`);
    assert.equal(await page.locator('#appSidebar .app-layout-working, #appSidebar [data-layout-slot=sidebar], #appSidebar .calendar-panel-followup').count(), 0);
    assert.equal(await page.locator('.app-layout-page-tools').count(), 0);
    assert.ok(await page.locator('#appSidebar').evaluate(node => node.scrollHeight <= node.clientHeight));
  }
});

test('late automatic Home walkthrough preserves an open account menu', async t => {
  const run = await scenario(t, { root: join(outDir, 'site'), now: NOW, page: {} });
  const { page } = run;
  await page.route('**/auth/session', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
  await page.route('**/mcp', route => route.fulfill({ json: { result: { content: [{ type: 'text', text: '{}' }] } } }));
  const gate = await run.hold('**/js/app-walkthrough.js');
  await run.open(`/?mode=live`, { waitUntil: 'domcontentloaded' });
  const account = page.getByRole('button', { name: 'Joe: account and settings', exact: true });
  await account.click();
  assert.equal(await page.locator('#accountMenu').isVisible(), true);
  await gate.requested;
  gate.release();
  await page.evaluate(() => import('/js/app-walkthrough.js').then(() => true));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator('#accountMenu').isVisible(), true);
  assert.equal(await page.locator('[data-walkthrough]').count(), 0);
});


test('Home uses reported lateness', async t => {
  const { page, open, state } = await dashboard(t, 390, 'light', 'UTC');
  await page.clock.setSystemTime(new Date('2026-11-04T02:00:00Z'));
  state.items = [
    step(1, 'Send the signed lease', { card_id: 'lease', due_on: '2026-10-31', days_late: 3 }),
    step(3, 'Check in with the surveyor', { card_id: 'vendor', due_on: '2026-11-01', days_late: 2,
      deal_id: null, open_url: `/relationships?node=party:${id(90)}&step=${id(3)}` }),
    step(4, 'Review the completed site visit', { card_id: 'completion', due_on: '2026-11-02', days_late: 1,
      source_type: 'notification', source_id: id(44), merged_source_ids: [id(44)], action_id: null,
      why: 'A meeting note says the visit happened.', primary_action: 'Review completion',
      completion_review: { proposal_id: id(44), next_step_id: id(4), can_resolve: true } }),
    { ...mailCard, title: 'Review where to file the email', primary_action: 'Choose vendor', filing_choices: [vendorChoice] },
    step(2, 'Ask the surveyor for pricing', { card_id: 'pricing', due_on: '2026-11-02' }),
  ];
  await open('/?mode=live');
  const reminders = page.getByRole('region', { name: 'Your Moves', exact: true });
  const email = page.getByRole('region', { name: 'Your Moves', exact: true });
  await email.getByRole('link', { name: 'Review where to file the email' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'All reasons', exact: true }).count(), 0);
  assert.deepEqual(await email.locator('article h3').allTextContents(), ['Review where to file the email']);
  assert.deepEqual(await reminders.locator('article h3').allTextContents(), [
    'Review the completed site visit', 'Send the signed lease', 'Check in with the surveyor', 'Ask the surveyor for pricing',
  ]);
  const late = reminders.locator('article').filter({ has: page.locator('.home-tag', { hasText: /^Overdue$/ }) });
  assert.deepEqual(await late.locator('h3').allTextContents(), ['Send the signed lease', 'Check in with the surveyor']);
  for (const label of ['3 days late', '2 days late']) {
    assert.ok(await late.getByText(new RegExp(`${label}$`)).isVisible(), await reminders.innerText());
  }
});

for (const width of [390, 1440]) test(`Home review shows the whole next-step instruction at ${width}px`, async t => {
  const { page, open, state } = await dashboard(t, width, 'light');
  state.items = [mailCard];
  state.proposalInstruction = 'Check the dimensions and send the revised floor plan to the practice manager. '.repeat(8).trim();
  await open('/?mode=live');
  await page.getByRole('button', { name: mailCard.title }).click();
  const field = page.getByRole('textbox', { name: 'Next step', exact: true });
  await field.waitFor();
  assert.equal(await field.inputValue(), state.proposalInstruction);
  assert.deepEqual(await field.evaluate(node => [
    node.scrollWidth <= node.clientWidth, node.scrollHeight <= node.clientHeight,
    node.clientHeight > 44,
  ]), [true, true, true]);
});

test('Home suggestion instructions submit on Enter and add a line on Shift+Enter', async t => {
  const { page, open, state } = await dashboard(t, 390, 'light');
  state.items = [mailCard];
  state.filingWrites = [];
  await open('/?mode=live');
  await page.getByRole('button', { name: mailCard.title }).click();
  const field = page.getByRole('textbox', { name: 'Next step', exact: true });
  await field.fill('Check the floor plan');
  await field.press('Shift+Enter');
  assert.equal(await field.inputValue(), 'Check the floor plan\n');
  assert.deepEqual(state.filingWrites, []);
  await field.press('S');
  await field.press('Enter');
  await field.waitFor({ state: 'hidden' });
  assert.deepEqual(state.filingWrites.map(({ decision, edits }) => ({ decision, edits })), [
    { decision: 'accept', edits: { what: 'Check the floor plan\nS', due_on: null } },
  ]);
});

for (const scenario of ['after refreshing a conflict', 'without a current step', 'after changing its owner']) test(`Home accepts a call suggestion ${scenario}`, async t => {
  const { page, open, state } = await dashboard(t, 390, 'light');
  const changeOwner = scenario === 'after changing its owner';
  const staleStep = scenario === 'after refreshing a conflict';
  const proposalId = id(42);
  const joe = id(45);
  const dell = id(46);
  await page.route('**/api/engine/deals/step-owners', route => route.fulfill({ json: [
    { slug: 'joe', owner_party_id: joe, label: 'Joe' },
    { slug: 'dell', owner_party_id: dell, label: 'Dell' },
  ] }));
  const card = { ...mailCard, title: 'Review a call about the floor plan', source_type: 'capture_session',
    kind_label: 'Call', suggestions: [{ id: proposalId }] };
  const currentStep = { next_step_id: id(43), change_id: 41, what: 'Share the sample plan', due_on: '2026-11-08' };
  const proposal = { deal_id: id(90), what: currentStep.what, due_on: '2026-11-10', thread: undefined,
    evidence: 'Discussed next steps.', source_activity: { kind: 'call', id: id(44), happened_at: NOW.toISOString() },
    owner_party_id: joe, current_step: staleStep || changeOwner ? currentStep : null };
  state.items = [card];
  state.proposals = { [proposalId]: proposal };
  const writes = [];
  await page.route('**/mcp', async route => {
    const request = route.request();
    if (request.postDataJSON().params.name !== 'decide-engine-home-proposal') return route.fallback();
    const response = await worker.fetch(new Request(request.url(), {
      method: request.method(), headers: request.headers(), body: request.postData(),
    }), { APP_ENV: 'production', PARTNER_APP: { fetch: async engineRequest => {
      assert.equal(new URL(engineRequest.url).pathname, `/api/engine/proposals/${proposalId}/decision`);
      const body = await engineRequest.json();
      writes.push(body);
      if (body.edits?.owner_party_id === dell && body.seen_current_step != null) {
        return Response.json({ error: 'version_conflict', current_version: null }, { status: 409 });
      }
      if (staleStep && writes.length === 1) {
        proposal.current_step = { ...currentStep, change_id: 42, due_on: '2026-11-09' };
        return Response.json({ error: 'version_conflict', current_version: 42 }, { status: 409 });
      }
      state.items = [];
      return Response.json({ proposal_id: proposalId, status: 'accepted' });
    } } });
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
  });
  await open('/?mode=live');
  const row = page.getByRole('button', { name: card.title, exact: true });
  await row.click();
  const review = page.getByRole('region', { name: `Details for ${card.title}` });
  const draftStep = review.getByRole('textbox', { name: 'Next step', exact: true });
  const draftDate = review.getByLabel('Due date', { exact: true });
  const owner = review.getByRole('combobox', { name: 'Owner', exact: true });
  const accept = review.getByRole('button', { name: 'Accept', exact: true });
  assert.equal(await owner.inputValue(), joe);
  if (changeOwner) await owner.selectOption({ label: 'Dell' });
  await draftStep.fill('  SHARE the sample plan  ');
  await draftDate.fill('2026-11-12');
  const decision = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/mcp' &&
    response.request().postDataJSON()?.params?.name === 'decide-engine-home-proposal');
  await accept.click();
  assert.equal((await decision).status(), staleStep ? 409 : 200);
  if (staleStep) {
    await review.getByRole('alert').filter({ hasText: 'The deal’s next step changed before you saved.' }).waitFor();
    assert.deepEqual(writes[0].seen_current_step, { next_step_id: currentStep.next_step_id, change_id: 41 });
    assert.equal(await accept.isDisabled(), true);
    await review.getByRole('button', { name: 'Refresh current next step' }).click();
    await review.getByText(/Current next step.*Nov 9, 2026/).waitFor();
    await review.getByText('Discussed next steps.', { exact: true }).waitFor();
    assert.equal(await draftStep.inputValue(), '  SHARE the sample plan  ');
    assert.equal(await draftDate.inputValue(), '2026-11-12');
    assert.equal(writes.length, 1);
    await accept.click();
  }
  await row.waitFor({ state: 'detached' });
  const saved = writes.at(-1);
  if (changeOwner) assert.equal(Object.hasOwn(saved, 'seen_current_step'), false);
  else assert.deepEqual(saved.seen_current_step, staleStep ? { next_step_id: currentStep.next_step_id, change_id: 42 } : null);
  assert.deepEqual(saved.edits, { what: '  SHARE the sample plan  ', due_on: '2026-11-12', ...(changeOwner && { owner_party_id: dell }) });
  if (staleStep) assert.notEqual(writes[0].idempotency_key, saved.idempotency_key);
});

for (const available of [true, false]) test(`Home email suggestions ${available ? 'share one thread' : 'hide a missing mailbox source'}`, async t => {
  const { page, open, state } = await dashboard(t, 390, 'light', 'UTC');
  const why = 'The practice manager asked for the floor plan.';
  state.items = [{ ...mailCard, why, primary_action: 'Review suggestions' }];
  if (!available) state.thread = [];
  await open('/?mode=live');
  const queue = page.getByRole('region', { name: /^(Email|Your Moves)$/ });
  const row = queue.locator('[data-inbox-row]').filter({ has: page.getByRole('button', { name: mailCard.title, exact: true }) });
  await row.getByRole('button', { name: mailCard.title, exact: true }).click();
  const review = page.getByRole('region', { name: `Details for ${mailCard.title}` });
  await page.locator('.home-focus-host .v2-pane-facts').getByText(why).waitFor();
  if (available) {
    const thread = review.getByRole('region', { name: 'Email thread' });
    await thread.waitFor();
    assert.deepEqual(await thread.locator('time').allTextContents(), ['Nov 2', 'Nov 3']);
    assert.match(await thread.innerText(), /From Maya · Nov 2[\s\S]+From Pat · Nov 3/);
    await thread.getByText(mailSource.subject, { exact: true }).waitFor();
    for (const message of mailThread) assert.equal(await review.getByText(message.body, { exact: true }).count(), 1);
  } else {
    await review.getByText('The original email is unavailable.', { exact: true }).waitFor();
    assert.equal(await review.getByText(mailSource.subject, { exact: true }).count(), 0);
  }
  await review.getByText('The email names the suite.', { exact: true }).waitFor();
  await review.getByText('The manager needs the floor plan.', { exact: true }).waitFor();
  assert.equal(await review.getByText(mailSource.body, { exact: true }).count(), 0);
  assert.equal(await review.getByRole('button', { name: 'Accept', exact: true }).count(), 2);
});

const dealChoiceEmail = (number, name, sender, subject, why, happened_at) => {
  const item_id = `suggestion:${id(number)}`;
  return { ...mailCard, item_id, card_id: item_id, source_id: id(number),
    title: `Choose the deal for ${name}'s email`, why, primary_action: 'Choose deal',
    source_activity: { kind: 'email', id: id(number + 100), sender, sender_name: name, subject, happened_at },
    suggestions: [{ id: id(number) }], filing_choices: [dealChoice] };
};
const fridayEmail = dealChoiceEmail(71, 'Maya Example', 'maya@example.test', 'Friday tour', 'Friday morning works.', '2026-11-03T15:00:00Z');
const parkingEmail = dealChoiceEmail(72, 'Maya Example', 'MAYA@example.test', 'Parking plan', 'Use the west entrance.', '2026-11-02T20:00:00Z');

for (const width of [390, 1440]) test(`Home lists each deal-choice email as its own row and keeps each actionable at ${width}px`, async t => {
  const { page, open, state } = await dashboard(t, width, 'light', 'America/Chicago');
  const first = fridayEmail;
  const second = parkingEmail;
  const single = dealChoiceEmail(73, 'Pat Example', 'pat@example.test', 'Suite photos', 'The photos are ready.', '2026-11-02T17:00:00Z');
  state.items = [first, single, second];
  state.filingChecks = [];
  state.filingWrites = [];
  state.proposals = Object.fromEntries(state.items.map(({ source_id, source_activity }) => [source_id, {
    kind: 'possible_new_deal', filing_choices: [dealChoice], source_activity,
    thread: [{ activity_id: source_activity.id, happened_at: source_activity.happened_at,
      sender_name: source_activity.sender_name, body: `More about ${source_activity.subject}.` }],
  }]));
  await open('/?mode=live');
  const queue = page.getByRole('region', { name: 'Your Moves', exact: true });
  await queue.getByRole('button', { name: single.title, exact: true }).waitFor();
  assert.equal(await queue.locator('details, summary').count(), 0, 'Email rows are flat');
  assert.equal(await queue.getByRole('button', { name: first.title, exact: true }).count(), 2, "each of one sender's emails keeps its own row");
  const row = text => queue.locator('article').filter({ hasText: text });
  await row(/Friday morning works\. · Received Nov 3, 2026, 9:00 AM/).waitFor();
  await row(/Use the west entrance\. · Received Nov 2, 2026, 2:00 PM/).waitFor();
  const friday = row('Friday morning works.').getByRole('button', { name: first.title, exact: true });
  await friday.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Action Queue', exact: true });
  const filing = dialog.getByRole('region', { name: 'File this email', exact: true });
  await dialog.getByText('More about Friday tour.', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await friday.evaluate(link => link === document.activeElement), true);
  await page.keyboard.press('Enter');
  await filing.getByRole('button', { name: 'Choose deal', exact: true }).click();
  await filing.getByRole('combobox', { name: 'Selected deal' }).selectOption({ label: 'Sample clinic' });
  await filing.getByRole('button', { name: 'File email' }).click();
  await dialog.getByText('More about Suite photos.', { exact: true }).waitFor();
  assert.deepEqual(state.filingWrites.map(({ id, decision, deal_id }) => [id, decision, deal_id]), [[id(71), 'accept', id(61)]]);
  await page.locator('.home-focus-host .v2-pane-actions').getByRole('button', { name: 'Drop', exact: true }).click();
  const drop = page.getByRole('dialog', { name: 'Drop with a reason' });
  await drop.getByRole('textbox', { name: 'Reason for dropping' }).fill('A copy was already filed.');
  await drop.getByRole('button', { name: 'Drop', exact: true }).click();
  await dialog.getByText('More about Parking plan.', { exact: true }).waitFor();
  assert.deepEqual(state.filingWrites.map(({ id, decision }) => [id, decision]), [[id(71), 'accept'], [id(73), 'dismiss']]);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await queue.getByRole('button', { name: second.title, exact: true }).click();
  await dialog.getByText('More about Parking plan.', { exact: true }).waitFor();
});

for (const width of [390, 1440]) test(`Home refresh keeps focus on a surviving email row at ${width}px`, async t => {
  const { page, open, state } = await dashboard(t, width, 'light');
  state.items = [fridayEmail, parkingEmail];
  await page.clock.install({ time: now });
  await open('/?mode=live');
  const queue = page.getByRole('region', { name: 'Your Moves', exact: true });
  const link = text => queue.locator('article').filter({ hasText: text }).getByRole('button', { name: fridayEmail.title, exact: true });
  await link('Friday morning works.').focus();
  state.items = [{ ...fridayEmail, why: 'Friday afternoon works.' }, parkingEmail];
  await refreshOnReturn(page);
  await queue.getByText(/Friday afternoon works/).waitFor();
  assert.equal(await link('Friday afternoon works.').evaluate(node => node === document.activeElement), true, 'focus stays on the same email');
});



for (const { name, choices, kind, focus, dismiss, reasonRefused, reasonRequired, filterDeals, retryCheck } of [
  { name: 'mixed choices file to a deal', choices: [dealChoice, vendorChoice], kind: 'deal' },
  { name: 'the deal picker keeps the selected deal while searching', choices: [dealChoice], kind: 'deal', filterDeals: true },
  { name: 'a required reason blocks the first save', choices: [dealChoice], kind: 'deal', reasonRequired: true },
  { name: 'an unavailable check keeps the chosen deal and allows retry', choices: [dealChoice], kind: 'deal', retryCheck: true },
  { name: 'a reason refusal keeps the chosen deal and allows retry', choices: [dealChoice], kind: 'deal', reasonRefused: true },
  { name: 'vendor-only choices file to a vendor', choices: [vendorChoice], kind: 'vendor' },
  { name: 'an already decided filing opens the next card', choices: [vendorChoice], kind: 'vendor', focus: 'next' },
  { name: 'an already decided last filing opens the previous card', choices: [vendorChoice], kind: 'vendor', focus: 'previous' },
  { name: 'a filing can be dismissed', choices: [dealChoice], dismiss: true },
  { name: 'an older filing keeps Accept', choices: undefined },
]) test(`Home filing: ${name}`, async t => {
  const { page, open, state } = await dashboard(t, 390, 'light');
  state.items = [{ ...mailCard, suggestions: [{ id: id(41) }], ...(choices && {
    filing_choices: choices, primary_action: choices.length === 1 ? choices[0].label : 'Review filing',
  }) }];
  state.filingChoices = choices;
  state.filingConflict = Boolean(focus);
  state.filingReasonRequired = reasonRequired || reasonRefused;
  state.failFirstFilingCheck = retryCheck;
  state.filingChecks = [];
  let finishFilingCheck;
  if (reasonRequired) {
    state.filingReasonHint = 'This email is already filed to another deal. Explain why you are moving it.';
    state.waitForFilingCheck = new Promise(resolve => { finishFilingCheck = resolve; });
  }
  state.filingWrites = [];
  // Focus moves within the Email column, so the neighbours are emails to file.
  const update = { source_type: 'notification', action_id: null, action_version: null, kind_label: 'Update' };
  const previous = step(63, 'File the sample project email', { ...update, item_id: `notification:${id(63)}`, card_id: 'project:63' });
  const next = step(64, 'File the sample space email', { ...update, item_id: `notification:${id(64)}`, card_id: 'project:64' });
  if (focus) state.items.unshift(previous);
  if (focus === 'next') state.items.push(next);
  await page.route('**/api/v1/business/vendors?**', route => route.fulfill({
    json: { rows: [{ id: id(62), name: 'Sample surveyors' }], page_count: 1 },
  }));
  await open('/?mode=live');
  const card = page.getByRole('button', { name: mailCard.title });
  await card.click();
  const review = page.getByRole('region', { name: `Details for ${mailCard.title}` });
  const filing = review.getByRole('region', { name: 'File this email' });
  await filing.waitFor();
  const expected = { id: id(41), decision: dismiss ? 'dismiss' : 'accept' };
  if (choices) {
    for (const choice of [dealChoice, vendorChoice]) {
      assert.equal(await filing.getByRole('button', { name: choice.label, exact: true }).count(),
        Number(choices.includes(choice)));
    }
    assert.equal(await filing.getByRole('button', { name: 'Accept', exact: true }).count(), 0);
    if (dismiss) {
      await page.locator('.home-focus-host .v2-pane-actions').getByRole('button', { name: 'Drop', exact: true }).click();
      let dialog = page.getByRole('dialog', { name: 'Drop with a reason' });
      await dialog.waitFor();
      assert.equal(await dialog.getByRole('button', { name: 'Drop', exact: true }).isDisabled(), true);
      await dialog.getByRole('textbox', { name: 'Reason for dropping' }).fill('   ');
      assert.equal(await dialog.getByRole('button', { name: 'Drop', exact: true }).isDisabled(), true);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      assert.deepEqual(state.filingWrites, []);
      await page.locator('.home-focus-host .v2-pane-actions').getByRole('button', { name: 'Drop', exact: true }).click();
      dialog = page.getByRole('dialog', { name: 'Drop with a reason' });
      await dialog.getByRole('textbox', { name: 'Reason for dropping' }).fill('  Not relevant  ');
      await dialog.getByRole('button', { name: 'Drop', exact: true }).click();
      expected.reason = 'Not relevant';
    }
    else {
      await filing.getByRole('button', { name: `Choose ${kind}` }).click();
      if (kind === 'vendor') {
        await filing.getByRole('searchbox', { name: 'Vendor name' }).fill('surveyors');
        const searched = page.waitForRequest(request => new URL(request.url()).searchParams.get('q') === 'surveyors');
        await filing.getByRole('button', { name: 'Search vendors' }).click();
        await searched;
      }
      const destination = filing.getByRole('combobox', { name: kind === 'deal' ? /^(Deal|Selected deal)$/ : 'Vendor', exact: true });
      const label = kind === 'deal' ? 'Sample clinic' : 'Sample surveyors';
      await destination.selectOption({ label });
      if (filterDeals) {
        await filing.getByRole('searchbox', { name: /Deal name|Search existing deals/ }).fill('other practice');
        assert.equal(await destination.inputValue(), id(61));
      }
      const file = filing.getByRole('button', { name: 'File email' });
      assert.deepEqual(state.filingWrites, []);
      if (kind === 'deal') {
        if (reasonRequired) {
          await filing.getByRole('status').getByText('Checking filing requirements…').waitFor();
          assert.equal(await file.isDisabled(), true);
          finishFilingCheck();
        }
        if (retryCheck) {
          const retry = filing.getByRole('button', { name: 'Retry', exact: true });
          await retry.waitFor();
          assert.equal(await file.isDisabled(), true);
          assert.equal(await destination.inputValue(), id(61));
          assert.deepEqual(state.filingWrites, []);
          await retry.click();
        }
        if (reasonRefused) {
          const reason = filing.getByRole('textbox', { name: /Reason/ });
          assert.equal(await reason.getAttribute('aria-required'), null);
          await file.click();
          const refusal = filing.getByRole('alert');
          await refusal.waitFor();
          assert.equal(await refusal.textContent(),
            "This email isn't linked to that deal yet. Add a short reason to file it there.");
          await page.waitForFunction(() => document.activeElement?.getAttribute('aria-invalid') === 'true');
          assert.equal(await reason.getAttribute('aria-required'), 'true');
          assert.equal(await file.isDisabled(), true);
          assert.equal(await destination.inputValue(), id(61));
          const [{ idempotency_key, ...first }] = state.filingWrites;
          assert.deepEqual(first, { ...expected, deal_id: id(61) });
        }
        const reason = filing.getByRole('textbox', { name: 'Reason for filing', exact: true });
        await reason.waitFor();
        const check = { id: id(41), deal_id: id(61) };
        assert.deepEqual(state.filingChecks, retryCheck ? [check, check] : [check]);
        assert.equal(await reason.getAttribute('aria-required'), reasonRequired || reasonRefused ? 'true' : null);
        if (reasonRequired) {
          await filing.getByText(state.filingReasonHint, { exact: true }).waitFor();
          assert.equal(await file.isDisabled(), true);
          assert.deepEqual(state.filingWrites, []);
        }
        if (reasonRequired || reasonRefused) {
          expected.reason = 'This email is about the sample clinic.';
          await reason.fill(expected.reason);
        }
      }
      await file.click();
      expected[`${kind}_id`] = kind === 'deal' ? id(61) : id(62);
    }
  } else {
    assert.equal(await filing.getByRole('button', { name: /^Choose / }).count(), 0);
    await filing.getByRole('button', { name: 'Accept', exact: true }).click();
  }
  await card.waitFor({ state: 'hidden' });
  await review.waitFor({ state: 'hidden' });
  assert.equal(state.filingWrites.length, reasonRefused ? 2 : 1);
  const { idempotency_key, ...request } = state.filingWrites.at(-1);
  assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
  assert.deepEqual(request, expected);
  if (focus) {
    const selected = page.locator('.home-move-row[aria-pressed="true"]');
    const name = (focus === 'next' ? next : previous).title;
    assert.equal(await selected.getAttribute('aria-label'), name);
  }
});

for (const width of [390, 1440]) test(`Home preserves authored lines and empty message disclosures at ${width}px`, async t => {
  const { page, open, state } = await dashboard(t, width, 'light');
  state.items = [mailCard];
  state.thread = [
    { ...mailThread[0], body: 'First line\nSecond line\n\nA postscript.', folded: null },
    { ...mailThread[1], body: '', folded: '' },
    { ...mailThread[1], activity_id: id(43), body: '', folded: 'Earlier conversation.' },
  ];
  await open('/?mode=live');
  await page.getByRole('button', { name: mailCard.title }).click();
  const thread = page.getByRole('region', { name: 'Email thread' });
  await thread.waitFor();
  const articles = thread.getByRole('article');
  assert.equal(await articles.count(), 3);
  const body = articles.nth(0).getByText('First line', { exact: false });
  assert.equal(await body.innerText(), state.thread[0].body);
  assert.equal(await body.evaluate(node => getComputedStyle(node).whiteSpace), 'pre-wrap');
  assert.equal(await articles.nth(0).getByRole('button').count(), 0);
  assert.match(await articles.nth(1).innerText(), /From Pat · Nov 3/);
  const toggle = articles.nth(1).getByRole('button', { name: 'Show earlier text' });
  assert.equal(await toggle.isVisible(), true);
  await toggle.click();
  assert.equal(await articles.nth(1).getByRole('button', { name: 'Hide earlier text' }).getAttribute('aria-expanded'), 'true');
  const earlier = articles.nth(2);
  await earlier.getByRole('button', { name: 'Show earlier text' }).click();
  assert.equal(await earlier.getByText('Earlier conversation.').isVisible(), true);
});

test('Home reveals earlier text only for the selected email message', async t => {
  const { page, open, state } = await dashboard(t, 390, 'light');
  const earlier = ['Can we use the east entrance?\n\nPat Example', 'The sample suite is open.'];
  state.items = [mailCard];
  state.thread = [
    ...mailThread.map((message, index) => ({ ...message, folded: earlier[index] })),
    { ...mailThread[1], activity_id: id(43), body: 'This message has nothing folded.', folded: null },
    { ...mailThread[1], activity_id: id(44), body: 'This message uses the old response.' },
  ];
  await open('/?mode=live');
  await page.getByRole('button', { name: mailCard.title }).click();

  const thread = page.getByRole('region', { name: 'Email thread' });
  await thread.waitFor();
  const [first, second, noFold, legacy] = await thread.getByRole('article').all();
  for (const [index, article] of [first, second, noFold, legacy].entries()) {
    assert.equal(await article.getByText(state.thread[index].body, { exact: true }).isVisible(), true);
  }
  assert.deepEqual(await legacy.getByRole('paragraph').allTextContents(), [state.thread[3].body]);
  assert.equal(await noFold.getByRole('button').count(), 0);
  assert.equal(await legacy.getByRole('button').count(), 0);

  const firstToggle = first.getByRole('button', { name: /earlier text/ });
  const secondToggle = second.getByRole('button', { name: /earlier text/ });
  assert.equal(await thread.getByRole('button', { name: 'Show earlier text', exact: true }).count(), 2);
  const firstText = first.getByText('Can we use the east entrance?', { exact: false });
  const secondText = second.getByText(earlier[1], { exact: true });
  assert.equal(await firstText.isVisible(), false);
  assert.equal(await firstToggle.getAttribute('aria-expanded'), 'false');

  await firstToggle.focus();
  await page.keyboard.press('Enter');
  assert.equal(await firstToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await first.getByRole('button', { name: 'Hide earlier text', exact: true }).isVisible(), true);
  assert.equal(await firstText.innerText(), earlier[0]);
  assert.equal(await firstText.evaluate(node => getComputedStyle(node).whiteSpace), 'pre-wrap');
  assert.equal(await secondToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await secondText.isVisible(), false);

  await secondToggle.click();
  assert.equal(await secondText.isVisible(), true);
  assert.equal(await firstText.isVisible(), true);
  await firstToggle.focus();
  await page.keyboard.press('Space');
  assert.equal(await firstToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await first.getByRole('button', { name: 'Show earlier text', exact: true }).isVisible(), true);
  assert.equal(await firstText.isVisible(), false);
  assert.equal(await secondText.isVisible(), true);
});

for (const width of [390, 1280, 1440]) test(`Home names the person the reply answers above the draft at ${width}px`, async t => {
  const { page, open, state } = await dashboard(t, width, 'light');
  const draft = { ...draftCard(), title: 'Review the reply to Pat Example' };
  state.items = [draft];
  state.draftSource = { ...mailSource, id: mailThread[1].activity_id };
  await open('/?mode=live');
  await page.getByRole('button', { name: draft.title }).click();
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('button', { name: 'Edit', exact: true }).waitFor();
  const thread = review.getByRole('region', { name: 'Email thread' });
  assert.deepEqual(await thread.getByRole('heading', { level: 5 }).allTextContents(), ['From Maya · Nov 2', 'From Pat · Nov 3']);
  assert.equal(await review.getByText('Your reply to Pat', { exact: true }).isVisible(), true);
  if (process.env.HOME_THREAD_SCREENSHOTS) {
    await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.HOME_THREAD_SCREENSHOTS, `reply-to-${width}.png`), fullPage: true });
  }
});

test('Home separates Your reply from the email thread', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'dark');
  const draft = draftCard();
  state.items = [draft];
  await open('/?mode=live');
  await page.getByRole('button', { name: draft.title }).click();

  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('button', { name: 'Edit', exact: true }).waitFor();
  const thread = review.getByRole('region', { name: 'Email thread' });
  const label = review.getByText('Your reply', { exact: true });
  assert.equal(await label.isVisible(), true);
  assert.equal(await thread.getByText(state.draft.body, { exact: true }).count(), 0);
  assert.equal(await review.getByText(state.draft.body, { exact: true }).isVisible(), true);
  assert.ok((await label.boundingBox()).y > (await thread.boundingBox()).y + (await thread.boundingBox()).height);
  assert.equal(await label.evaluate(node => getComputedStyle(node).borderTopWidth), '1px');
});

for (const draftHasMail of [false, true]) test(`Home combines a draft with its proposal threads when draft mail is ${draftHasMail ? 'partial' : 'missing'}`, async t => {
  const { page, open, state } = await dashboard(t, 390, 'light');
  const draft = { ...draftCard(), suggestions: mailSuggestions };
  const extra = { ...mailThread[0], activity_id: id(43), happened_at: '2026-11-02T16:00:00Z', body: 'The draft source.' };
  state.items = [draft];
  state.draftThread = draftHasMail ? [mailThread[1], extra] : [];
  await open('/?mode=live');
  await page.getByRole('button', { name: draft.title }).click();
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('button', { name: 'Edit', exact: true }).waitFor();
  const thread = review.getByRole('region', { name: 'Email thread' });
  assert.equal(await thread.count(), 1);
  const expected = draftHasMail ? [extra, ...mailThread] : mailThread;
  assert.deepEqual(await thread.getByRole('paragraph').allTextContents(), [mailSource.subject, ...expected.map(row => row.body)]);
  assert.equal(await review.getByText('The original email is unavailable.', { exact: true }).count(), 0);
});

test('Home shows the email once and keeps the reasons and targets of its suggestions', async t => {
  const { page, open, state } = await dashboard(t, 390, 'light');
  state.items = [mailCard];
  state.proposalEvidence = 'From: maya@example.test\n' + mailThread[0].body;
  await open('/?mode=live');
  await page.getByRole('button', { name: mailCard.title }).click();
  const review = page.getByRole('region', { name: `Details for ${mailCard.title}` });
  await review.getByRole('heading', { name: 'File this email · Example Dental' }).waitFor();
  assert.equal(await review.getByText(mailThread[0].body).count(), 1);
  assert.equal(await review.getByText('From: maya@example.test', { exact: false }).count(), 0);
  await review.getByText('The email names the suite.', { exact: true }).waitFor();
  await review.getByText('The manager needs the floor plan.', { exact: true }).waitFor();
});

async function reviewShot(page, name) {
  if (!process.env.HOME_THREAD_SCREENSHOTS) return;
  await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
  await page.setViewportSize({ width: page.viewportSize().width, height: 1400 });
  await page.screenshot({ path: join(process.env.HOME_THREAD_SCREENSHOTS, `${name}.png`), fullPage: true });
}

for (const [width, theme] of [[390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']]) test(`Home shows each email's text as the engine stored it at ${width}px in ${theme}`, async t => {
  const { page, open, state } = await dashboard(t, width, theme);
  await page.setViewportSize({ width, height: width === 1280 ? 640 : 844 });
  const written = 'The east suite also works.\n\nThanks,\nPat Example\nExample Realty Group\nP: (555) 010-0100 | F: 555.010.0101\npat@example.test';
  const unsplit = 'What is the story on this building?\n\nFrom: Sam Example <sam@example.test>\nSent: Monday, November 23, 2026 3:23 PM\nSubject: Building';
  const earlier = 'On Nov 2, Maya Example wrote:\nCan you send the plan?';
  state.items = [mailCard];
  state.thread = [
    { ...mailThread[0], body: unsplit, folded: null },
    { ...mailThread[1], body: written, folded: earlier },
  ];
  await open('/?mode=live');
  await page.getByRole('button', { name: mailCard.title }).click();
  const thread = page.getByRole('region', { name: 'Email thread' });
  await thread.waitFor();
  const [first, second] = await thread.getByRole('article').all();
  assert.equal(await first.getByRole('heading', { level: 5 }).innerText(), 'From Maya · Nov 2');
  assert.equal(await first.locator('p').first().innerText(), unsplit, 'a body with no stored split shows whole');
  assert.equal(await first.getByRole('button').count(), 0);
  assert.equal(await second.getByRole('heading', { level: 5 }).innerText(), 'From Pat · Nov 3');
  assert.equal(await second.locator('p').first().innerText(), written, 'the stored message shows verbatim, signature included');
  assert.equal(await second.getByText(/Maya Example wrote/).isVisible(), false);
  if (process.env.HOME_THREAD_SCREENSHOTS) {
    await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.HOME_THREAD_SCREENSHOTS, `dn-u5-${width}-${theme}.png`) });
  }
  await second.getByRole('button', { name: 'Show earlier text', exact: true }).click();
  assert.equal(await second.locator('.home-email-earlier-text').innerText(), earlier);
});

test('Home shows who and why for a possible new deal from an email', async t => {
  const { page, open, state } = await dashboard(t, 390, 'light');
  state.items = [mailCard];
  state.proposals = { [id(41)]: {
    kind: 'possible_new_deal', target_name: null, reason: null,
    evidence: 'From: pat@example.test\nOn Nov 2, 2026, Maya Example wrote:\n> Hi Joe,\n> Pat is opening a second clinic in the spring.',
    source_activity: { ...mailSource, sender_name: 'Pat Example' },
  } };
  await open('/?mode=live');
  await page.getByRole('button', { name: mailCard.title }).click();
  const suggestion = page.getByRole('region', { name: 'Possible new deal' });
  await suggestion.getByRole('heading', { name: 'Possible new deal · Pat Example', exact: true }).waitFor();
  assert.deepEqual(await suggestion.getByRole('paragraph').allTextContents(), ['Pat is opening a second clinic in the spring.']);
  await reviewShot(page, 'possible-new-deal');
});

test('Home shows every next step and settles only the one the partner decides', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = { ...draftCard(), suggestions: [{ id: id(42) }, { id: id(43) }] };
  state.items = [draft];
  state.filingWrites = [];
  state.proposals = {
    [id(42)]: { what: 'Send the LOI', due_on: '2026-11-01' },
    [id(43)]: { what: 'Book the tour', due_on: '2026-10-20' },
  };
  await open('/?mode=live');
  await page.getByRole('button', { name: draft.title }).click();
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('button', { name: 'Edit', exact: true }).waitFor();
  const steps = review.getByRole('region', { name: 'Next step' });
  assert.equal(await steps.count(), 2);
  await steps.nth(0).getByText('Already late. Due Nov 1.', { exact: true }).waitFor();
  await steps.nth(1).getByText('Already late. Due Oct 20.', { exact: true }).waitFor();
  await steps.nth(1).getByLabel('Due date').fill('2026-12-15');
  assert.equal(await steps.nth(1).getByText(/Already late/).count(), 0);
  await steps.nth(0).getByLabel('Due date').fill('2026-11-02');
  await steps.nth(0).getByText('Already late. Due Nov 2.', { exact: true }).waitFor();
  await reviewShot(page, 'next-steps-and-doc-status');
  await steps.nth(0).getByRole('button', { name: 'Accept', exact: true }).click();
  await review.getByText('Suggestion accepted.', { exact: true }).waitFor();
  assert.deepEqual(state.filingWrites.map(({ id, decision, edits }) => [id, decision, edits?.due_on]), [
    [id(42), 'accept', '2026-11-02'],
  ]);
});

test('Home shows no Doc setup note under a reply it cannot talk to Doc about', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'dark');
  const draft = draftCard();
  state.items = [draft];
  await open('/?mode=live');
  await page.getByRole('button', { name: draft.title }).click();
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  assert.equal(await review.getByText(/Talk to Doc|Claude Code|Sign in with DoctorCRE/).count(), 0);
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test(`Home draft Edit saves once at ${width}px in ${theme}`, async t => {
  const { page, open, state } = await dashboard(t, width, theme);
  const draft = { ...draftCard(), suggestions: mailSuggestions };
  state.items = [draft];
  await open('/?mode=live');
  const background = locator => locator.evaluate(node => getComputedStyle(node).backgroundColor);
  const opener = page.getByRole('button', { name: 'Snooze', exact: true });
  const accent = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.background = 'var(--accent)';
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  await page.getByRole('button', { name: draft.title }).click();
  assert.notEqual(await background(opener), accent, 'Snooze is a quiet button');
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  const edit = review.getByRole('button', { name: 'Edit', exact: true });
  await edit.waitFor();
  await page.mouse.move(0, 0);
  await animationsSettled(page);
  assert.equal(await background(review.getByRole('button', { name: 'Send reply', exact: true })), accent, 'Send reply is the primary button');
  const primaries = await page.getByRole('button').evaluateAll((nodes, accent) =>
    nodes.filter(node => getComputedStyle(node).backgroundColor === accent).map(node => node.textContent), accent);
  assert.deepEqual(primaries, ['Send reply'], 'one primary button in view');
  assert.equal(await review.getByRole('textbox', { name: 'Message' }).count(), 0);
  assert.equal(await review.getByText('First draft.', { exact: true }).count(), 1);
  assert.equal(await review.getByText('Current saved reply').count(), 0);
  for (const message of mailThread) assert.equal(await review.getByText(message.body, { exact: true }).count(), 1);
  assert.equal(await review.getByText(mailSource.body, { exact: true }).count(), 0);
  if (process.env.HOME_THREAD_SCREENSHOTS) {
    await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
    await page.setViewportSize({ width, height: 1100 });
    await page.screenshot({ path: join(process.env.HOME_THREAD_SCREENSHOTS, `reply-${width}-${theme}.png`), fullPage: true });
  }
  await edit.click();
  const subject = review.getByRole('textbox', { name: 'Subject', exact: true });
  assert.equal(await subject.evaluate(node => node === document.activeElement), true);
  await subject.fill('Updated sample subject');
  await review.getByRole('textbox', { name: 'Message' }).fill('Edited sample draft.');
  await review.getByRole('button', { name: 'Save draft' }).click();
  await review.getByText('Saved as a draft. Nothing was sent.', { exact: true }).waitFor();
  assert.equal(await review.getByText('Edited sample draft.', { exact: true }).count(), 1);
  assert.equal(await review.getByRole('textbox', { name: 'Message' }).count(), 0);
  assert.equal(state.draftWrites.length, 1);
  assert.equal(state.draftWrites[0].version, 1);
  assert.equal(state.draft.subject, 'Updated sample subject');
  assert.equal(state.draft.body, 'Edited sample draft.');
});

for (const width of [1440]) test(`Home keeps other cards usable while a review is open at ${width}px`, async t => {
  const { page, open, state } = await dashboard(t, width, 'light');
  const draft = draftCard();
  const other = { ...step(30, 'Call the practice manager', { card_id: 'other' }), tile: 'inbox', action_id: null, action_version: null, deal_id: null, open_url: null, source_type: 'email_proposal', kind_label: 'Suggestion', item_id: `suggestion:${id(30)}` };
  const swiped = { ...step(31, 'Ask the surveyor for pricing', { card_id: 'swiped' }), tile: 'inbox', action_id: null, action_version: null, deal_id: null, open_url: null, source_type: 'email_proposal', kind_label: 'Suggestion', item_id: `suggestion:${id(31)}` };
  state.items = [draft, other, swiped];
  await open('/?mode=live');
  await page.getByRole('button', { name: draft.title }).click();
  const modal = page.locator('.home-focus-host :is(.v2-pane, .v2-sheet[open])');
  const review = modal.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  const card = title => modal.locator('[data-inbox-row]').filter({ has: page.getByRole('link', { name: title }) });
  const button = (title, name) => card(title).locator(':scope > .inbox-actions > button, :scope > .home-done > input')
    .and(page.getByRole(name === 'Mark done' ? 'checkbox' : 'button', { name, exact: true }));
  for (const name of ['Snooze', 'Drop']) assert.equal(await button(draft.title, name).count(), 0, `the card under review shows no ${name} of its own`);
  if (process.env.HOME_THREAD_SCREENSHOTS) {
    await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.HOME_THREAD_SCREENSHOTS, `review-open-${width}.png`), fullPage: true });
  }
  for (const name of ['Snooze', 'Drop']) assert.equal(await button(other.title, name).isDisabled(), false, name);
  await card(other.title).hover();
  await button(other.title, 'Snooze').click();
  await page.getByRole('dialog', { name: 'Snooze cards' }).getByRole('button', { name: /^Tomorrow/ }).click();
  await page.getByRole('status').filter({ hasText: snoozedToast(other.title) }).waitFor();
  await card(swiped.title).evaluate(node => {
    const touch = x => new Touch({ identifier: 1, target: node, clientX: x, clientY: 100 });
    node.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch(300)] }));
    node.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [touch(180)] }));
  });
  await page.getByRole('dialog', { name: 'Snooze cards' }).getByRole('button', { name: /^Tomorrow/ }).click();
  await page.getByRole('status').filter({ hasText: snoozedToast(swiped.title) }).waitFor();
  assert.equal(await review.getByRole('button', { name: 'Send reply', exact: true }).isVisible(), true, 'the review stays open');
});

for (const [width, height] of [[1280, 800], [1440, 900]]) test(`Home keeps other cards usable while the open review saves at ${width}px`, async t => {
  const { page, open, state } = await dashboard(t, width, 'light');
  await page.setViewportSize({ width, height });
  const draft = { ...draftCard(), suggestions: [{ id: id(42) }] };
  const snoozed = { ...step(30, 'Call the practice manager', { card_id: 'snoozed' }), tile: 'inbox', action_id: null, action_version: null, deal_id: null, open_url: null, source_type: 'email_proposal', kind_label: 'Suggestion', item_id: `suggestion:${id(30)}`, suggestions: [{ id: id(130) }] };
  const dropped = { ...step(32, 'Send the sample floor plan', { card_id: 'dropped' }), tile: 'inbox', action_id: null, action_version: null, deal_id: null, open_url: null, source_type: 'email_proposal', kind_label: 'Suggestion', item_id: `suggestion:${id(32)}`, suggestions: [{ id: id(132) }] };
  state.items = [draft, snoozed, dropped];
  state.filingWrites = [];
  let decide;
  const decided = new Promise(resolve => { decide = resolve; });
  await page.route('**/mcp', async route => {
    if (route.request().postDataJSON().params.name === 'decide-engine-home-proposal') await decided;
    await route.fallback();
  });
  await open('/?mode=live');
  await page.getByRole('button', { name: draft.title }).click();
  const modal = page.locator('.home-focus-host :is(.v2-pane, .v2-sheet[open])');
  const review = modal.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  const card = title => modal.locator('[data-inbox-row]').filter({ has: page.getByRole('link', { name: title }) });
  const button = (title, name) => card(title).locator(':scope > .inbox-actions > button, :scope > .home-done > input')
    .and(page.getByRole(name === 'Mark done' ? 'checkbox' : 'button', { name, exact: true }));
  for (const name of ['Snooze', 'Drop', 'Mark done'])
    assert.equal(await button(draft.title, name).count(), 0, `the card under review shows no ${name} of its own`);
  assert.equal(await card(draft.title).locator(':scope > .inbox-actions .inbox-guidance').count(), 0, 'no explainer under the card');

  await review.getByRole('region', { name: 'Next step' }).getByRole('button', { name: 'Accept', exact: true }).click();
  await review.getByText('Waiting for server confirmation…', { exact: true }).waitFor();
  const otherTitle = modal.getByRole('link', { name: dropped.title });
  assert.equal(await otherTitle.getAttribute('aria-disabled'), 'true', 'no other review replaces this one mid-save');
  for (const other of [snoozed, dropped]) for (const name of ['Snooze', 'Drop'])
    assert.equal(await button(other.title, name).isDisabled(), false, `${name} on ${other.title} stays usable while the review saves`);
  await card(snoozed.title).hover();
  await button(snoozed.title, 'Snooze').click();
  await page.getByRole('dialog', { name: 'Snooze cards' }).getByRole('button', { name: /^Tomorrow/ }).click();
  await page.getByRole('status').filter({ hasText: snoozedToast(snoozed.title) }).waitFor();
  await button(dropped.title, 'Drop').click();
  const reason = page.getByRole('dialog', { name: 'Drop with a reason' });
  await reason.waitFor();
  await page.keyboard.press('Escape');
  await reason.waitFor({ state: 'detached' });

  decide();
  await review.getByText('Suggestion accepted.', { exact: true }).waitFor();
  assert.equal(await review.getByRole('button', { name: 'Send reply', exact: true }).isVisible(), true, 'the review stays open');
  assert.equal(await otherTitle.getAttribute('aria-disabled'), 'false');
  assert.deepEqual(state.filingWrites.map(({ id: proposal, decision }) => [proposal, decision]), [[id(42), 'accept']]);
  assert.equal(state.items.find(item => item.item_id === snoozed.item_id).section, 'snoozed');
});

test('Home refreshes on return around a review save and stays quiet during the save', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = { ...draftCard(), suggestions: [{ id: id(42) }] };
  state.items = [draft, step(30, 'Call the practice manager', { card_id: 'other' })];
  state.filingWrites = [];
  await page.clock.install({ time: now });
  let decide;
  let decides = 0;
  const decided = new Promise(resolve => { decide = resolve; });
  await page.route('**/mcp', async route => {
    if (route.request().postDataJSON().params.name !== 'decide-engine-home-proposal') return route.fallback();
    if (++decides === 1) return route.abort('connectionreset');
    await decided;
    await route.fallback();
  });
  await open('/?mode=live');
  await page.getByRole('button', { name: draft.title }).click();
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('region', { name: 'Next step' }).getByRole('button', { name: 'Accept', exact: true }).click();
  const retry = review.getByRole('button', { name: 'Retry same review request', exact: true });
  await retry.waitFor();

  const reads = state.dashboardReads;
  // The counting route runs after the request event, so wait for the answer.
  const dashboardRead = () => page.waitForResponse('**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6');
  const read = dashboardRead();
  await refreshOnReturn(page);
  await read;
  assert.equal(state.dashboardReads, reads + 1, 'returning still reads after an uncertain review');

  await retry.click();
  await review.getByText('Waiting for server confirmation…', { exact: true }).waitFor();
  await refreshOnReturn(page);
  assert.equal(state.dashboardReads, reads + 1, 'returning during a save does not start a competing read');
  const ownRead = dashboardRead();
  decide();
  await ownRead;
  await review.getByText('Waiting for server confirmation…', { exact: true }).waitFor({ state: 'detached' });
  assert.equal(await retry.count(), 0, 'the retry confirmed');
  assert.deepEqual(state.filingWrites.map(({ decision }) => decision), ['accept'], 'the retry saved');
  assert.equal(state.dashboardReads, reads + 2, 'only the save\'s own read lands while the review saves');
  const resumed = dashboardRead();
  await refreshOnReturn(page);
  await resumed;
  assert.equal(state.dashboardReads, reads + 3, 'returning after the save reads again');
});

test('Home moves a snoozed card while the open review saves', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = { ...draftCard(), suggestions: [{ id: id(42) }] };
  const snoozed = { ...step(30, 'Call the practice manager', { card_id: 'snoozed' }), tile: 'inbox', action_id: null, action_version: null, deal_id: null, open_url: null, source_type: 'email_proposal', kind_label: 'Suggestion', item_id: `suggestion:${id(30)}`, suggestions: [{ id: id(130) }] };
  state.items = [draft, snoozed];
  state.filingWrites = [];
  let release;
  let hold;
  let decide;
  const decided = new Promise(resolve => { decide = resolve; });
  await page.route('**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6', async route => {
    await hold;
    await route.fallback().catch(() => {});
  });
  await page.route('**/mcp', async route => {
    if (route.request().postDataJSON().params.name === 'decide-engine-home-proposal') await decided;
    await route.fallback();
  });
  await open('/?mode=live');
  await page.getByRole('button', { name: draft.title }).click();
  const modal = page.locator('.home-focus-host :is(.v2-pane, .v2-sheet[open])');
  const review = modal.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  const snoozedRow = modal.locator('[data-inbox-row]').filter({ has: page.getByRole('link', { name: snoozed.title }) });

  hold = new Promise(resolve => { release = resolve; });
  await snoozedRow.hover();
  const followUp = page.waitForRequest('**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6');
  await snoozedRow.locator(':scope > .inbox-actions').getByRole('button', { name: 'Snooze', exact: true }).click();
  await page.getByRole('dialog', { name: 'Snooze cards' }).getByRole('button', { name: /^Tomorrow/ }).click();
  await followUp;
  await review.getByRole('region', { name: 'Next step' }).getByRole('button', { name: 'Accept', exact: true }).click();
  await review.getByText('Waiting for server confirmation…', { exact: true }).waitFor();
  release();
  // A snoozed email stays in the Email window, marked snoozed.
  await snoozedRow.getByText(/^Snoozed until/).waitFor();
  assert.equal(await review.getByText('Waiting for server confirmation…', { exact: true }).isVisible(), true, 'the review is still saving');
  decide();
  await review.getByText('Suggestion accepted.', { exact: true }).waitFor();
});

test('Inbox keeps Undo on another finished card usable while a review is open', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = draftCard();
  const finished = step(32, 'Send the sample brochure', {
    section: 'done', source_state: 'done', completed_at: now.toISOString(), undo_completion: true,
  });
  state.items = [draft, finished];
  await open('/inbox?mode=live');
  await page.getByRole('button', { name: 'Review reply', exact: true }).click();
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  await page.locator('summary').filter({ hasText: 'Done' }).click();
  const undo = page.locator(`[data-inbox-row="${finished.item_id}"]`).getByRole('button', { name: 'Undo', exact: true });
  assert.equal(await undo.isDisabled(), false, 'Undo stays usable on another card');
  await undo.click();
  await page.locator('.toast').getByText('Undone.', { exact: true }).waitFor();
  await page.locator(`section[aria-label="Inbox"] [data-inbox-row="${finished.item_id}"]`).waitFor();
  assert.equal(await review.getByRole('button', { name: 'Send reply', exact: true }).isVisible(), true, 'the review stays open');
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test(`Home shows a stale edit alongside the saved draft at ${width}px in ${theme}`, async t => {
  const { page, open, state } = await dashboard(t, width, theme);
  const draft = draftCard();
  state.items = [draft];
  await open('/?mode=live');
  const title = page.getByRole('region', { name: /^(Email|Your Moves)$/ }).getByRole('button', { name: draft.title });
  await title.click();
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  const edit = review.getByRole('button', { name: 'Edit', exact: true });
  const send = review.getByRole('button', { name: 'Send reply', exact: true });
  await edit.click();
  const message = review.getByRole('textbox', { name: 'Message' });
  const subject = review.getByRole('textbox', { name: 'Subject' });
  await subject.fill('My sample subject');
  await message.fill('Keep this local edit.');
  Object.assign(state.draft, { version: 2, subject: 'New saved subject', body: 'Saved somewhere else.' });
  state.items = [{ ...draft, source_version: '2' }];
  const save = review.getByRole('button', { name: 'Save draft' });
  const close = review.getByRole('button', { name: closeReview });
  if (width === 390) {
    await save.click();
    await review.getByRole('alert').filter({ hasText: 'Your edits are kept.' }).waitFor();
    assert.equal(await message.inputValue(), 'Keep this local edit.');
    assert.equal(await save.isDisabled(), true);
    await review.getByRole('button', { name: 'Review updated card' }).click();
    await review.getByText(/Updated evidence loaded/).waitFor();
  } else {
    await close.click();
    await title.click();
    await send.waitFor();
  }

  assert.equal(await send.isDisabled(), true);
  assert.equal(await save.isDisabled(), true);
  await review.getByText('New saved subject', { exact: true }).waitFor();
  await review.getByText('Saved somewhere else.', { exact: true }).waitFor();
  const unsaved = review.getByRole('region', { name: 'Your unsaved edit' });
  await unsaved.getByText('My sample subject', { exact: true }).waitFor();
  await unsaved.getByText('Keep this local edit.', { exact: true }).waitFor();
  assert.equal(await message.count(), 0);
  const attemptedVersions = width === 390 ? [1] : [];
  assert.deepEqual(state.draftWrites.map(write => write.version), attemptedVersions);

  if (process.env.HOME_THREAD_SCREENSHOTS) {
    await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
    if (width === 390) await unsaved.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(process.env.HOME_THREAD_SCREENSHOTS, `stale-reply-${width}-${theme}.png`), fullPage: width !== 390 });
  }

  if (theme === 'dark') {
    await unsaved.getByRole('button', { name: 'Discard' }).click();
    await edit.waitFor();
    assert.equal(await send.isEnabled(), true);
    assert.equal(await unsaved.count(), 0);
    await close.click();
    await title.click();
    await edit.click();
    assert.equal(await subject.inputValue(), 'New saved subject');
    assert.equal(await message.inputValue(), 'Saved somewhere else.');
    assert.deepEqual(state.draftWrites.map(write => write.version), attemptedVersions);
    return;
  }

  await unsaved.getByRole('button', { name: 'Use my edits' }).click();
  assert.equal(await subject.inputValue(), 'My sample subject');
  assert.equal(await message.inputValue(), 'Keep this local edit.');
  assert.equal(await send.isEnabled(), true);
  await close.click();
  await title.click();
  assert.equal(await message.inputValue(), 'Keep this local edit.');
  await save.click();
  await review.getByText('Saved as a draft. Nothing was sent.', { exact: true }).waitFor();
  assert.deepEqual(state.draftWrites.map(write => write.version), [...attemptedVersions, 2]);
  assert.equal(state.draft.body, 'Keep this local edit.');
});

});
