import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { scenario } from './browser-scenario.mjs';
import worker from '../src/worker.js';
import { closeReview, snoozedToast, refreshOnReturn, NOW, outDir, now, id, step, dashboardOf, snapshot, dashboard, mailSource, mailThread, mailCard, dealChoice, vendorChoice, draftCard, useHomeSectionsArtifact } from './home-sections-fixture.mjs';

describe('test/home-sections-browser.test.mjs', () => {
useHomeSectionsArtifact();
const pageScrolls = page => page.evaluate(() => {
  const slot = document.getElementById('appMainSlot');
  return document.documentElement.scrollHeight > innerHeight + 1 || slot.scrollHeight > slot.clientHeight + 1;
});

for (const width of [390, 1440]) {
  test(`Home shows a 90-character Reminders action in full on its row and when opened at ${width}px`, async t => {
    const { page, open, state } = await dashboard(t, width, 'light');
    const title = 'Send the revised floor plan to the practice manager before the lease review next Thursday.';
    state.items[0] = step(1, title);
    await open('/?mode=live');
    const heading = page.getByRole('region', { name: 'Your Moves', exact: true })
      .getByRole('heading', { level: 3, name: title, exact: true });
    await heading.waitFor();
    const link = heading.getByRole('link', { name: title, exact: true });
    // A move reads without being opened: its whole title wraps on the row (owner, 2026-12-07).
    const preview = await link.evaluate(node => ({
      lineClamp: getComputedStyle(node).webkitLineClamp,
      hidden: node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1,
    }));
    assert.deepEqual(preview, { lineClamp: 'none', hidden: false });
    await link.click();
    const details = page.getByRole('region', { name: `Details for ${title}` });
    await details.waitFor();
    const detailHeading = details.getByRole('heading', { level: 4, name: title, exact: true });
    assert.equal(await detailHeading.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight), true);
  });

  test(`Home explains when a next step failed at ${width}px`, async t => {
    const { page, open, state } = await dashboard(t, width, 'light');
    state.items = ['Floor plan failed to send', 'Failed to save the floor plan']
      .map((title, index) => step(index + 1, title, { source_state: 'failed', why: null }));
    await open('/?mode=live');
    for (const item of state.items) {
      const title = page.getByRole('heading', { level: 3, name: item.title, exact: true });
      await title.waitFor();
      const card = page.locator('[data-inbox-row]').filter({ has: title });
      assert.deepEqual({
        cue: await card.getByText(/Didn't go through/).isVisible(),
        detail: await card.getByText(/Open the card to review the failed action\./).isVisible(),
        genericDetail: await card.getByText(/Ready for your attention/).isVisible(),
      }, { cue: true, detail: true, genericDetail: false }, item.title);
    }
  });

  test(`Home identifies a subject-only legacy reply as a draft at ${width}px`, async t => {
    const { page, open, state } = await dashboard(t, width, 'light');
    const draft = step(20, 'Floor plan', {
      item_id: `email_proposal:${id(20)}`, source_type: 'email_proposal', kind_label: 'Reply draft',
      action_id: null, action_version: null, open_url: null, deal_id: null,
    });
    state.items = [draft];
    await open('/?mode=live');
    const title = page.getByRole('heading', { level: 3, name: draft.title, exact: true });
    await title.waitFor();
    const card = page.locator('[data-inbox-row]').filter({ has: title });
    assert.equal(await card.getByText(/Draft ready/).isVisible(), true);
  });

  test(`Home shows the draft cue when the title asks for reply review at ${width}px`, async t => {
    const { page, open, state } = await dashboard(t, width, 'light');
    const draft = { ...draftCard(), title: 'Review the reply to the practice manager', primary_action: 'Review reply' };
    state.items = [draft];
    await open('/?mode=live');
    const title = page.getByRole('heading', { level: 3, name: draft.title, exact: true });
    await title.waitFor();
    const card = page.locator('[data-inbox-row]').filter({ has: title });
    assert.equal(await card.getByText(/Draft ready/).isVisible(), true);
  });

  test(`Home leaves the type label and cues off an ordinary action card at ${width}px`, async t => {
    const { page, open, state } = await dashboard(t, width, 'light');
    state.items = [{ ...mailCard, primary_action: 'Review suggestions' }];
    await open('/?mode=live');
    const action = page.getByRole('heading', { level: 3, name: mailCard.title, exact: true });
    await action.waitFor();
    const card = page.locator('[data-inbox-row]').filter({ has: action });
    assert.equal(await card.getByText(mailCard.kind_label, { exact: true }).isVisible(), false);
    assert.equal(await card.getByText(/Draft ready|Didn't go through/).count(), 0);
  });
}

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test(`Home dashboard at ${width}px in ${theme}`, async t => {
  const { page, open, state } = await dashboard(t, width, theme);
  // The engine leaves prospects and later reminders off the dashboard.
  state.items = [...state.items.filter(item => !/prospect|next week/.test(item.title)),
    step(10, 'Review the draft site plan'), step(11, 'Confirm the tour address')];
  let meetingItems = [scheduledMeeting];
  await page.route('**/api/engine/home/today', route => route.fulfill({ json: {
    ok: true, schema_version: 'home-today.v1', today: '2026-11-03', viewer: 'joe',
    meetings: { state: meetingItems.length ? 'ready' : 'empty', items: meetingItems },
  } }));
  await page.clock.install({ time: now });
  await open('/?mode=live');
  const heading = page.getByRole('heading', { name: /Tuesday, Nov 3/, level: 1 });
  await heading.waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Home', level: 1, exact: true }).count(), 0);
  assert.ok(await heading.isVisible(), 'the Central date heading is visible in the utility row');
  const tile = name => page.getByRole('region', { name, exact: true });
  // Waiting work sits in Your Moves beside the moves it follows.
  const reminders = tile('Your Moves'), waiting = reminders;
  const queue = tile('Email');
  const meetings = tile("Today's Schedule");
  await reminders.getByRole('heading', { name: 'Your Moves 7 · 1 late' }).waitFor();
  await meetings.getByRole('heading', { name: "Today's Schedule 1" }).waitFor();
  if (process.env.HOME_GRID_SCREENSHOTS) {
    await mkdir(process.env.HOME_GRID_SCREENSHOTS, { recursive: true });
    const viewport = page.viewportSize();
    if (width === 390) await page.setViewportSize({ width, height: 1400 });
    await page.screenshot({ path: join(process.env.HOME_GRID_SCREENSHOTS, `home-${width}-${theme}.png`), fullPage: true });
    if (width === 390) await page.setViewportSize(viewport);
  }
  for (const name of ['Today', 'Needs your attention', 'Done today', 'Earlier and undated completions', 'Mail priorities']) {
    assert.equal(await page.locator(`.home-slice[aria-label="${name}"]`).count(), 0, name);
  }
  for (const forbidden of ['Welcome home.', 'Refresh inbox', 'Search inbox', 'Today sidebar']) {
    assert.equal(await page.getByText(forbidden, { exact: true }).count(), 0, forbidden);
  }
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  assert.equal(await page.getByRole('button', { name: 'Today sidebar' }).isVisible(), false);
  assert.equal(await page.locator('#appToday').isVisible(), false);
  assert.equal(await page.locator('.app-shell-search').count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Search and quick switcher' }).isVisible(), true);
  assert.equal(await page.locator('.app-layout-status').count(), 0);
  // This dashboard has no email, so the confirmed-empty Email column is left out (owner, 2026-11-20).
  assert.equal(await queue.count(), 0, 'an empty Email column draws no tile');
  const [moves, schedule] = await Promise.all([reminders, meetings].map(tile => tile.boundingBox()));
  if (width === 390) {
    assert.equal(moves.x, schedule.x);
    assert.ok(schedule.y >= moves.y + moves.height, "Today's Schedule follows Your Moves");
  } else {
    const bar = await page.locator('.app-layout-topbar').boundingBox();
    assert.ok(Math.min(moves.y, schedule.y) >= bar.y + bar.height, 'the top bar never covers a tile title');
    assert.equal(await pageScrolls(page), false, 'Home never scrolls on a computer');
  }
  await reminders.locator('.home-tag', { hasText: /^Overdue$/ }).waitFor();
  await reminders.getByText(/3 days late/).waitFor();
  assert.equal(await page.getByText('Send the earlier note').count(), 0);
  const wake = waiting.getByRole('button', { name: 'Wake', exact: true });
  await wake.waitFor();
  await waiting.getByText(/Snoozed until/).waitFor();
  const lease = reminders.getByRole('link', { name: 'Send the signed lease' });
  assert.match(await lease.getAttribute('href'), /^\/inbox\/card\//, 'a reminder opens beside the list');
  assert.equal(await reminders.locator('[data-inbox-row]').count(), width === 390 ? 6 : 7, 'Your Moves previews five reminders and the waiting item on a phone and lists all seven on a computer');
  await reminders.locator('.home-tile-title-btn').click();
  const movesDialog = page.getByRole('dialog', { name: 'Your Moves' });
  // The window lists the column's rows, the waiting item included.
  assert.equal(await movesDialog.locator('[data-inbox-row]').count(), 7);
  await page.keyboard.press('Escape');
  await movesDialog.waitFor({ state: 'hidden' });
  await lease.click({ position: { x: 8, y: 8 } });
  await page.getByRole('region', { name: 'Details for Send the signed lease' }).getByRole('button', { name: 'Mark done', exact: true }).click();
  // Finishing an opened move opens the next one; close it to read the list.
  await page.getByRole('region', { name: 'Details for Call the practice manager' }).waitFor();
  await page.keyboard.press('Escape');
  await lease.waitFor({ state: 'detached' });
  await reminders.locator('.home-tag', { hasText: /^Overdue$/ }).waitFor({ state: 'detached' });
  await reminders.getByRole('heading', { name: 'Your Moves 6' }).waitFor();
  state.unavailable = true;
  await refreshOnReturn(page);
  await page.getByText('Reminders and Inbox unavailable.', { exact: true }).waitFor();
  assert.equal(await reminders.getByRole('heading', { name: 'Your Moves 6' }).count(), 1);
  state.unavailable = false;
  state.items = [];
  meetingItems = [];
  await refreshOnReturn(page);
  // A confirmed-empty section hides (owner, 2026-11-20).
  await reminders.waitFor({ state: 'detached' });
  await waiting.waitFor({ state: 'detached' });
  await meetings.locator('summary').first().waitFor({ state: 'detached' });
});

test('Home stacked layout has no nested scrollers at 900x599', async t => {
  const { page, open, state } = await dashboard(t, 900, 'dark');
  await page.setViewportSize({ width: 900, height: 599 });
  state.items = [...state.items, ...Array.from({ length: 30 }, (_, index) => step(200 + index, `Check sample ${index + 1}`))];
  await page.clock.install({ time: now });
  await open('/?mode=live');
  const reminders = page.getByRole('region', { name: 'Your Moves', exact: true });
  await reminders.locator('article.inbox-row').nth(4).waitFor();
  // Stacked, Your Moves previews five moves, then its two waiting items.
  assert.equal(await reminders.locator('article.inbox-row:not(.home-waiting-card)').count(), 5);
  assert.equal(await reminders.locator('article.inbox-row.home-waiting-card').count(), 2);
  assert.equal(await page.evaluate(() => {
    const scrolls = node => /^(auto|scroll)$/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight;
    return [...document.querySelectorAll('*')].some(node => scrolls(node) && [...node.querySelectorAll('*')].some(scrolls));
  }), false);
});

for (const [width, height] of [[1280, 800], [1440, 900]]) for (const theme of ['light', 'dark']) test(`Home fits one screen with Reminders alone at ${width}x${height} in ${theme}`, async t => {
  const { page, open, state } = await dashboard(t, width, theme);
  await page.setViewportSize({ width, height });
  state.items = [
    ...state.items.filter(item => item.section === 'inbox'),
    ...Array.from({ length: 12 }, (_, index) => step(70 + index, `Check the sample document ${index + 1}`)),
  ];
  await page.route('**/api/engine/home/today', route => route.fulfill({ json: {
    ok: true, schema_version: 'home-today.v1', today: '2026-11-03', viewer: 'joe',
    meetings: { state: 'partial', items: [], observed_at: '2026-11-03T14:00:00Z' },
  } }));
  await page.clock.install({ time: now });
  await open('/?mode=live');
  const reminders = page.getByRole('region', { name: 'Your Moves', exact: true });
  await reminders.getByRole('heading', { name: /^Your Moves/ }).waitFor();
  assert.equal(await page.getByText(/Last synced/).count(), 0);
  if (process.env.HOME_GRID_SCREENSHOTS) {
    await mkdir(process.env.HOME_GRID_SCREENSHOTS, { recursive: true });
    await page.screenshot({ path: join(process.env.HOME_GRID_SCREENSHOTS, `home-alone-${width}x${height}-${theme}.png`) });
  }
  const [tile, band] = await Promise.all([reminders, page.locator('.app-layout-topbar')]
    .map(node => node.boundingBox()));
  assert.ok(band.y + band.height <= 60, 'the page controls take one compact band');
  assert.ok(tile.y >= band.y + band.height, 'the top bar never covers the tile title');
  assert.equal(await pageScrolls(page), false, 'Home never scrolls');
  const frame = await reminders.evaluate(node => ({ bottom: node.getBoundingClientRect().bottom, scrolls: node.scrollHeight > node.clientHeight }));
  assert.ok(frame.bottom <= height, 'Your Moves keeps its frame on screen');
  assert.ok(frame.scrolls, 'Your Moves scrolls its own rows');
  await reminders.locator('.home-tile-title-btn').click();
  const modal = page.getByRole('dialog', { name: 'Your Moves' });
  await modal.waitFor();
  assert.ok(await modal.locator('.home-focus-list').evaluate(node => node.scrollHeight >= node.clientHeight));
  await page.keyboard.press('Escape');
});

for (const [width, height, withMeeting] of [[1280, 800, false], [1440, 900, false], ...[[1024, 768], [1280, 640], [1280, 800], [1440, 900]].map(size => [...size, true])]) test(`Home tiles fill one screen with long lists side by side${withMeeting ? ' and a meeting' : ''} at ${width}x${height}`, async t => {
  const meetings = withMeeting ? [scheduledMeeting] : [];
  const { page, open, state } = await dashboard(t, width, 'dark');
  await page.setViewportSize({ width, height });
  state.items = [
    ...Array.from({ length: 16 }, (_, index) => step(70 + index, `Check the sample document ${index + 1}`)),
    ...Array.from({ length: 6 }, (_, index) => step(110 + index, `Wait on the sample survey ${index + 1}`, { section: 'snoozed', disposition: 'snoozed', snoozed_until: '2026-11-04T16:00:00Z' })),
  ];
  await page.route('**/api/engine/home/today', route => route.fulfill({ json: {
    ok: true, schema_version: 'home-today.v1', today: '2026-11-03', viewer: 'joe', meetings: { state: meetings.length ? 'ready' : 'empty', items: meetings },
  } }));
  await page.clock.install({ time: now });
  await open('/?mode=live');
  const reminders = page.getByRole('region', { name: 'Your Moves', exact: true });
  const waiting = page.getByRole('region', { name: 'Your Moves', exact: true });
  const meeting = page.getByRole('region', { name: "Today's Schedule", exact: true });
  if (meetings.length) await meeting.getByRole('heading', { name: "Today's Schedule 1" }).waitFor();
  if (meetings.length) {
    const { last, heading, row } = await meeting.evaluate(tile => {
      const box = node => { const { y, height } = node.getBoundingClientRect(); return { y, height }; };
      return { last: box(tile), heading: box(tile.querySelector('h2')), row: box(tile.querySelector('.home-today-row')) };
    });
    assert.ok(row.y + row.height <= last.y + last.height, 'the meetings tile shows its heading and its meeting');
    assert.ok(heading.y >= last.y, 'the meetings heading is not cut off');
  }
  const stacked = await page.locator('.home-sections').evaluate(node => getComputedStyle(node).flexDirection === 'column');
  if (!stacked) assert.equal(await pageScrolls(page), false, 'Home never scrolls on a computer');
  for (const tile of [reminders, waiting, meeting]) {
    const frame = await tile.evaluate(node => ({ bottom: node.getBoundingClientRect().bottom, fits: node.scrollHeight <= node.clientHeight + 1 }));
    if (stacked) assert.equal(frame.fits, true, 'stacked Home tiles have zero inner scrollbars');
    else assert.ok(frame.bottom <= height, 'each tile keeps its frame on screen');
  }
  assert.equal(await waiting.locator('[data-inbox-row].home-waiting-card').count(), 6, 'every waiting item is listed');
});

for (const [width, height] of [[1280, 800], [1440, 779]]) test(`Home shows a grouped reminder once and saves each step it covers at ${width}x${height}`, async t => {
  const { page, open, state } = await dashboard(t, width, 'light');
  await page.setViewportSize({ width, height });
  const card = (number, title, fields) => step(number, title, { card_id: `step:${id(number)}`, ...fields });
  const cover = (number, record_name) => ({ item_id: `next_action:${id(number)}`, base_version: '1:0:inbox',
    action_id: id(number), action_version: 1, ...(record_name !== undefined && { record_name }) });
  const meeting = 'Follow up on the Oct 27 meeting';
  const grouped = (numbers, names = []) => ({ merged_source_ids: numbers.map(id),
    covers: numbers.map((number, index) => cover(number, names[index])) });
  const names = ['Maya Example', 'Sam Example', 'Lee Example', 'Ari Example'];
  state.items = [
    card(80, meeting, { due_on: '2026-10-30', days_late: 4, why: 'Send the site visit notes.', ...grouped([80, 81, 82, 83], names) }),
    card(84, 'Follow up with Pat Example', grouped([84, 85])),
    card(86, 'Send the tour notes', grouped([86, 87, 88], ['Maya Example', 'Sam Example', ''])),
    card(100, 'Send the parking survey', grouped([100, 101, 102], ['Maya Example', '', null])),
    ...Array.from({ length: 7 }, (_, index) => card(90 + index, `Send the sample lease summary ${index + 1}`)),
  ];
  await page.clock.install({ time: now });
  await open('/?mode=live');
  const reminders = page.getByRole('region', { name: 'Your Moves', exact: true });
  await reminders.getByRole('heading', { name: 'Your Moves 11 · 1 late', exact: true }).waitFor();
  const row = title => reminders.locator('[data-inbox-row]').filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await row(meeting).getByText(/Maya Example, Sam Example and 2 more/).waitFor();
  await row(meeting).getByText(/Covers 4 reminders/).waitFor();
  await row(meeting).getByText(/Send the site visit notes\./).waitFor();
  await row('Follow up with Pat Example').getByText(/Covers 2 reminders/).waitFor();
  assert.equal(await row('Follow up with Pat Example').locator('.inbox-detail').count(), 0, 'covered steps without names list none');
  await row('Send the tour notes').getByText(/Maya Example, Sam Example and 1 more/).waitFor();
  await row('Send the parking survey').getByText(/Maya Example and 2 more/).waitFor();
  assert.equal(await reminders.getByText(/Covers \d+ reminders/).count(), 4, 'a card without covers is one reminder');
  // Rows show in full, so a long list scrolls inside its tile while the page stays put.
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), true, 'the page does not scroll');

  const writes = [];
  let refused = id(82);
  await page.route('**/mcp', route => {
    const request = route.request().postDataJSON();
    const { name, arguments: args } = request.params;
    if (name !== 'end-engine-home-step') return route.fallback();
    writes.push(args);
    if (args.id !== refused) return route.fallback();
    const text = JSON.stringify({ error: 'version_conflict', http_status: 409 });
    return route.fulfill({ json: { jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text }] } } });
  });
  await row(meeting).locator('h3 a').focus();
  await row(meeting).getByRole('button', { name: 'Mark done', exact: true }).click();
  const notice = page.locator('.inbox-notice');
  await notice.getByText('Saved 3 of 4. Not saved: Lee Example.', { exact: true }).waitFor();
  assert.deepEqual(writes.map(args => [args.id, args.base_version]), names.map((_, index) => [id(80 + index), 1]));
  assert.equal(new Set(writes.map(args => args.idempotency_key)).size, 4, 'each covered step has its own retry key');
  refused = null;
  await notice.getByRole('button', { name: 'Retry the rest', exact: true }).click();
  await page.locator('.toast').getByText(`Marked done: ${meeting}.`, { exact: true }).waitFor();
  assert.deepEqual(writes.slice(4).map(args => args.idempotency_key), writes.slice(0, 4).map(args => args.idempotency_key),
    'Retry resends each step under the key it was first sent with');
});

for (const [width, height] of [[1024, 768], [1280, 720], [1440, 779], [1440, 900]]) test(`the first-visit walkthrough sits beside the rail and covers none of Home at ${width}x${height}`, async t => {
  const { page, open, state } = await dashboard(t, width, 'light');
  await page.addInitScript(() => localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ theme: 'light' })));
  await page.setViewportSize({ width, height });
  state.items = Array.from({ length: 8 }, (_, index) => step(90 + index, `Send the sample lease summary ${index + 1}`, { card_id: `step:${id(90 + index)}` }));
  await page.clock.install({ time: now });
  await open('/?mode=live');
  const guide = page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true });
  await guide.waitFor();
  await page.getByRole('region', { name: 'Your Moves', exact: true }).locator('[data-inbox-row]').first().waitFor();
  const placement = () => page.evaluate(() => {
    const box = document.querySelector('[data-walkthrough]').getBoundingClientRect();
    const target = document.querySelector('.app-walkthrough-target').getBoundingClientRect();
    const covered = ['.app-layout-topbar', '.app-layout-main'].filter(selector => {
      const edge = document.querySelector(selector).getBoundingClientRect();
      return edge.left < box.right && edge.right > box.left && edge.top < box.bottom && edge.bottom > box.top;
    });
    return { covered, beside: box.left > target.right && box.top === target.top, fits: box.bottom <= innerHeight };
  });
  assert.deepEqual(await placement(), { covered: [], beside: true, fits: true }, 'the first step sits beside Home in the rail');
  for (let next = guide.getByRole('button', { name: 'Next', exact: true }); await next.count();) {
    await next.click();
    const { covered, fits } = await placement();
    assert.deepEqual({ covered, fits }, { covered: [], fits: true }, 'no step covers the page');
  }
  assert.deepEqual(await page.evaluate(() => [document.scrollingElement].every(node => node.scrollWidth <= node.clientWidth)), true, 'the page makes room without scrolling sideways');
  await page.keyboard.press('Escape');
  await guide.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.app-layout-main').evaluate(node => node.getBoundingClientRect().left), 64, 'the page takes its room back');
});

for (const [width, height] of [[390, 844], [390, 600]]) test(`on a phone the first-visit walkthrough makes room so it covers neither the top bar nor the first tile at ${width}x${height}`, async t => {
  const { page, open, state } = await dashboard(t, width, 'light');
  await page.addInitScript(() => localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ theme: 'light' })));
  await page.setViewportSize({ width, height });
  state.items = Array.from({ length: 8 }, (_, index) => step(90 + index, `Send the sample lease summary ${index + 1}`, { card_id: `step:${id(90 + index)}` }));
  await page.clock.install({ time: now });
  await open('/?mode=live');
  const guide = page.getByRole('dialog', { name: 'How DoctorCRE works', exact: true });
  await guide.waitFor();
  await page.getByRole('region', { name: 'Your Moves', exact: true }).locator('[data-inbox-row]').first().waitFor();
  const placement = () => page.evaluate(() => {
    scrollTo(0, 0);
    const box = document.querySelector('[data-walkthrough]').getBoundingClientRect();
    const covered = ['.app-layout-topbar', '.app-layout-main h2'].filter(selector => {
      const edge = document.querySelector(selector).getBoundingClientRect();
      return edge.left < box.right && edge.right > box.left && edge.top < box.bottom && edge.bottom > box.top;
    });
    return { covered, position: document.querySelector('[data-walkthrough]').dataset.position };
  });
  for (let step = 0; ; step++) {
    const { covered, position } = await placement();
    assert.deepEqual(covered, [], `step ${step + 1} covers no part of Home's first view`);
    assert.ok(['top', 'bottom'].includes(position), `step ${step + 1} sits at the top or bottom`);
    const next = guide.getByRole('button', { name: 'Next', exact: true });
    if (!await next.count()) break;
    await next.click();
  }
  await page.keyboard.press('Escape');
  await guide.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => [getComputedStyle(document.body).paddingTop, document.querySelector('.app-layout-topbar').getBoundingClientRect().top]), ['0px', 0], 'the page takes its room back');
});

test('Home restores reply edits after Back and reload and compares a newer revision', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = draftCard();
  const otherDraft = {
    ...draft, item_id: `reply_draft:${id(21)}`, source_id: id(21), reply_draft_id: id(21), title: 'Reply to a different email',
    card_id: 'conversation:2',
  };
  state.items = [draft, otherDraft];
  state.otherDraft = { ...state.draft, draft_id: id(21), body: 'Different saved draft.' };
  await open('/?mode=live');
  const title = page.getByRole('region', { name: /^(Email|Your Moves)$/ }).getByRole('button', { name: draft.title });
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  const subject = review.getByRole('textbox', { name: 'Subject', exact: true });
  const message = review.getByRole('textbox', { name: 'Message', exact: true });

  await title.click();
  await review.getByRole('button', { name: 'Edit', exact: true }).click();
  await subject.fill('My sample subject');
  await message.fill('Keep this local edit.');
  await review.getByRole('button', { name: closeReview }).click();
  await page.getByRole('link', { name: otherDraft.title }).click();
  const otherReview = page.getByRole('region', { name: `Details for ${otherDraft.title}` });
  await otherReview.getByText('Different saved draft.', { exact: true }).waitFor();
  assert.equal(await otherReview.getByRole('textbox', { name: 'Message', exact: true }).count(), 0);
  await otherReview.getByRole('button', { name: closeReview }).click();
  await title.click();
  await subject.waitFor();
  assert.equal(await subject.inputValue(), 'My sample subject');
  assert.equal(await message.inputValue(), 'Keep this local edit.');

  await page.reload();
  await title.click();
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  assert.equal(await subject.count(), 1, 'Reload should reopen the editor');
  assert.equal(await subject.inputValue(), 'My sample subject');
  assert.equal(await message.inputValue(), 'Keep this local edit.');

  Object.assign(state.draft, { version: 2, subject: 'New saved subject', body: 'Saved somewhere else.' });
  state.items = [{ ...draft, source_version: '2' }];
  await page.reload();
  await title.click();
  await review.getByText('New saved subject', { exact: true }).waitFor();
  const unsaved = review.getByRole('region', { name: 'Your unsaved edit' });
  assert.equal(await unsaved.getByText('My sample subject', { exact: true }).count(), 1);
  assert.equal(await unsaved.getByText('Keep this local edit.', { exact: true }).count(), 1);
  assert.equal(await message.count(), 0);
  assert.deepEqual(state.draftWrites, []);
});

function draftTextIsStored(page, text) {
  return page.evaluate(value => [...Object.values(sessionStorage), ...Object.values(localStorage)].some(entry => entry.includes(value)), text);
}

for (const event of ['sign-out', 'partner change', 'drop']) test(`Home clears reply edits on ${event}`, async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = draftCard();
  const localEdit = 'My private sample reply.';
  let actor = 'joe';
  state.items = [draft];
  await page.route('**/auth/session', route => route.fulfill({
    status: actor ? 200 : 401,
    headers: { 'x-doctorcre-partner-sign-in': 'engine' },
    json: actor ? { actor: { slug: actor }, csrf_token: `synthetic-${actor}` } : {},
  }));
  await page.route('**/auth/signout', route => {
    actor = null;
    return route.fulfill({ status: 302, headers: { location: '/' } });
  });

  await open('/?mode=live');
  const title = page.getByRole('region', { name: /^(Email|Your Moves)$/ }).getByRole('button', { name: draft.title });
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  await title.click();
  await review.getByRole('button', { name: 'Edit', exact: true }).click();
  await review.getByRole('textbox', { name: 'Message', exact: true }).fill(localEdit);
  assert.equal(await draftTextIsStored(page, localEdit), true);

  if (event === 'drop') {
    await review.getByRole('button', { name: 'Drop', exact: true }).click();
    const reason = page.getByRole('dialog', { name: 'Drop with a reason' });
    await reason.getByRole('textbox', { name: 'Reason for dropping' }).fill('Handled elsewhere');
    await reason.getByRole('button', { name: 'Drop', exact: true }).click();
    await title.waitFor({ state: 'detached' });
    assert.equal(state.draft.status, 'dismissed');
  } else if (event === 'sign-out') {
    await page.locator('#selfAvatar').click();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.waitForURL('**/public-shell/session-ended.html');
  } else {
    actor = 'dell';
    await page.reload();
    await title.click();
    await review.getByText('First draft.', { exact: true }).waitFor();
    assert.equal(await review.getByRole('textbox', { name: 'Message', exact: true }).count(), 0);
  }
  assert.equal(await draftTextIsStored(page, localEdit), false);
});

test('Home skips edits from a retired session when the same partner signs back in elsewhere', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = draftCard();
  const edit = 'Sample edit from the retired session.';
  const filingCard = { ...mailCard, suggestions: [{ id: id(41) }], filing_choices: [dealChoice] };
  const filingReason = 'Sample reason for filing.';
  const dropReason = 'Sample reason for dropping.';
  state.items = [draft, filingCard];
  state.filingChoices = [dealChoice];
  state.filingChecks = [];
  let signedIn = true;
  const auth = route => route.fulfill({
    status: signedIn ? 200 : 401,
    headers: { 'x-doctorcre-partner-sign-in': 'engine' },
    json: signedIn ? { actor: { slug: 'joe' }, csrf_token: 'synthetic' } : {},
  });
  await page.route('**/auth/session', auth);
  await open('/?mode=live');
  const home = page.url();
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  await page.getByRole('button', { name: draft.title }).click();
  await review.getByRole('button', { name: 'Edit', exact: true }).click();
  await review.getByRole('textbox', { name: 'Message', exact: true }).fill(edit);
  await review.getByRole('button', { name: closeReview }).click();
  await page.getByRole('link', { name: filingCard.title }).click();
  const filing = page.getByRole('region', { name: 'File this email', exact: true });
  await filing.getByRole('button', { name: 'Choose deal', exact: true }).click();
  await filing.getByRole('combobox', { name: 'Selected deal', exact: true }).selectOption({ label: 'Sample clinic' });
  await filing.getByRole('textbox', { name: 'Reason for filing', exact: true }).fill(filingReason);
  await filing.getByRole('button', { name: 'Drop', exact: true }).click();
  await page.getByRole('textbox', { name: 'Reason for dropping', exact: true }).fill(dropReason);
  for (const text of [edit, filingReason, dropReason]) assert.equal(await draftTextIsStored(page, text), true);
  await open('/public-shell/session-ended.html');

  const otherTab = await page.context().newPage();
  await otherTab.route('**/auth/session', auth);
  await otherTab.route('**/auth/signout', route => {
    signedIn = false;
    return route.fulfill({ status: 302, headers: { location: '/' } });
  });
  await otherTab.goto(home);
  await otherTab.locator('#selfAvatar').click();
  await otherTab.getByRole('button', { name: 'Sign out', exact: true }).click();
  await otherTab.waitForURL('**/public-shell/session-ended.html');
  signedIn = true;
  await otherTab.goto(home);
  await otherTab.evaluate(async () => {
    const { privateSession } = await import('/js/private-session.js');
    await privateSession().verify();
  });
  for (const text of [edit, filingReason, dropReason]) {
    assert.equal(await draftTextIsStored(page, text), false, 'Sign-out in the other tab clears the unsent text');
  }

  await page.goto(home);
  await page.getByRole('button', { name: draft.title }).click();
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  assert.equal(await review.getByRole('textbox', { name: 'Message', exact: true }).count(), 0);
  assert.equal(await review.getByText('First draft.', { exact: true }).count(), 1);
});

test('Home evicts the old reply edit when browser storage rejects its replacement', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = draftCard();
  state.items = [draft];
  await open('/?mode=live');
  const title = page.getByRole('region', { name: /^(Email|Your Moves)$/ }).getByRole('button', { name: draft.title });
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  const message = review.getByRole('textbox', { name: 'Message', exact: true });
  await title.click();
  await review.getByRole('button', { name: 'Edit', exact: true }).click();
  await message.fill('First local edit.');
  assert.equal(await draftTextIsStored(page, 'First local edit.'), true);
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && value.includes('Latest local edit.')) throw new DOMException('Full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await message.fill('Latest local edit.');
  await review.getByRole('button', { name: closeReview }).click();
  await title.click();
  assert.equal(await message.inputValue(), 'Latest local edit.');
  await page.reload();
  await title.click();
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  assert.equal(await message.count(), 0, 'A failed write must not restore older text after reload');
  assert.equal(await review.getByText('First draft.', { exact: true }).count(), 1);
});

async function openHomeReplyEditor(t) {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = draftCard();
  state.items = [draft];
  await open('/?mode=live');
  const title = page.getByRole('region', { name: /^(Email|Your Moves)$/ }).getByRole('button', { name: draft.title });
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  await title.click();
  await review.getByRole('button', { name: 'Edit', exact: true }).click();
  return {
    page, state, draft, title, review,
    subject: review.getByRole('textbox', { name: 'Subject', exact: true }),
    message: review.getByRole('textbox', { name: 'Message', exact: true }),
  };
}

test('Home reply draft edits come back after a reload', async t => {
  const { page, title, review, message } = await openHomeReplyEditor(t);
  await message.fill('Kept after I came back.');
  await review.getByText('Unsaved edits', { exact: true }).waitFor();
  await review.getByRole('button', { name: 'Discard', exact: true }).waitFor();
  await page.reload();
  await title.click();
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  assert.equal(await message.inputValue(), 'Kept after I came back.');
  assert.equal(await review.getByText('Unsaved edits', { exact: true }).count(), 1);
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await title.click();
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  assert.equal(await message.inputValue(), 'Kept after I came back.', 'edits must survive a closed tab');
  assert.equal(await review.getByText('Unsaved edits', { exact: true }).count(), 1);
});

test('Home reply draft Save clears the kept edits', async t => {
  const { page, state, title, review, message } = await openHomeReplyEditor(t);
  await message.fill('This edit should be saved.');
  await review.getByText('Unsaved edits', { exact: true }).waitFor();
  await review.getByRole('button', { name: 'Save draft', exact: true }).click();
  await review.getByText('Saved as a draft. Nothing was sent.', { exact: true }).waitFor();
  assert.equal(state.draft.body, 'This edit should be saved.');
  assert.equal(await review.getByText('Unsaved edits', { exact: true }).count(), 0);
  await page.reload();
  await title.click();
  await review.getByRole('button', { name: 'Edit', exact: true }).waitFor();
  assert.equal(await review.getByRole('textbox', { name: 'Message', exact: true }).count(), 0);
  assert.equal(await review.getByText('This edit should be saved.', { exact: true }).count(), 1);
  assert.equal(await review.getByText('Unsaved edits', { exact: true }).count(), 0);
});

test('Home reply draft Discard restores the saved text', async t => {
  const { page, title, review, message } = await openHomeReplyEditor(t);
  await message.fill('A half-finished local edit.');
  await page.reload();
  await title.click();
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  assert.equal(await message.inputValue(), 'A half-finished local edit.');
  await review.getByRole('button', { name: 'Discard', exact: true }).click();
  await review.getByRole('button', { name: 'Edit', exact: true }).waitFor();
  assert.equal(await review.getByRole('textbox', { name: 'Message', exact: true }).count(), 0);
  assert.equal(await review.getByText('First draft.', { exact: true }).count(), 1);
  assert.equal(await review.getByText('Unsaved edits', { exact: true }).count(), 0);
  assert.equal(await review.getByText('A half-finished local edit.', { exact: true }).count(), 0);
});

test('Home keeps a filing reason through Back and reload and clears it on Cancel or File email', async t => {
  const { page, open, state } = await dashboard(t, 390, 'light');
  const item = { ...mailCard, suggestions: [{ id: id(41) }], filing_choices: [dealChoice] };
  state.items = [item];
  state.filingChoices = [dealChoice];
  state.filingChecks = [];
  state.filingDeals = [{ id: id(61), name: 'Sample clinic' }, { id: id(62), name: 'Sample dental office' }];
  state.filingWrites = [];
  await open('/?mode=live');

  const card = page.getByRole('link', { name: item.title });
  const review = page.getByRole('region', { name: `Details for ${item.title}` });
  const filing = review.getByRole('region', { name: 'File this email' });
  const reason = filing.getByRole('textbox', { name: 'Reason for filing', exact: true });
  const text = 'The sender confirmed the sample clinic.';
  const destination = filing.getByRole('combobox', { name: 'Selected deal', exact: true });
  async function selectDeal() {
    await card.click();
    await filing.getByRole('button', { name: 'Choose deal', exact: true }).click();
    await destination.selectOption({ label: 'Sample clinic' });
    return reason.inputValue();
  }

  assert.equal(await selectDeal(), '');
  await reason.fill(text);
  await review.getByRole('button', { name: 'Back', exact: true }).click();
  assert.equal(await selectDeal(), text);
  await page.goto(new URL('/deals?mode=live', page.url()).href);
  await page.goBack();
  assert.equal(await selectDeal(), text);
  await destination.selectOption({ label: 'Sample dental office' });
  assert.equal(await reason.inputValue(), '');
  await destination.selectOption({ label: 'Sample clinic' });
  assert.equal(await reason.inputValue(), text);
  await page.reload();
  assert.equal(await selectDeal(), text);

  await filing.getByRole('button', { name: 'Cancel', exact: true }).click();
  await review.getByRole('button', { name: 'Back', exact: true }).click();
  assert.equal(await selectDeal(), '');
  await reason.fill(text);
  await filing.getByRole('button', { name: 'File email', exact: true }).click();
  await card.waitFor({ state: 'hidden' });
  assert.equal(state.filingWrites[0].reason, text);
  state.items = [item];
  await page.reload();
  assert.equal(await selectDeal(), '');
});

async function homeFilingDrafts(t) {
  const { page, open, state } = await dashboard(t, 390, 'light');
  const item = { ...mailCard, suggestions: [{ id: id(41) }], filing_choices: [dealChoice] };
  state.items = [item];
  state.filingChoices = [dealChoice];
  state.filingChecks = [];
  state.filingDeals = [{ id: id(61), name: 'Sample clinic' }, { id: id(62), name: 'Sample dental office' }];
  state.filingWrites = [];
  async function openFiling(card) {
    await page.getByRole('link', { name: card.title, exact: true }).click();
    const review = page.getByRole('region', { name: `Details for ${card.title}` });
    const filing = review.getByRole('region', { name: 'File this email' });
    await filing.getByRole('button', { name: 'Choose deal', exact: true }).click();
    return { review, filing, destination: filing.getByRole('combobox', { name: 'Selected deal', exact: true }),
      reason: filing.getByRole('textbox', { name: 'Reason for filing', exact: true }) };
  }
  return { page, open, state, item, openFiling };
}

function localDraftIsStored(page, text) {
  return page.evaluate(value => Object.values(localStorage).includes(value), text);
}

test('Home clears a filing reason after an accepted receipt even when inbox readback returns 503', async t => {
  const { page, open, state, item, openFiling } = await homeFilingDrafts(t);
  const text = 'The sample clinic sent this floor plan.';
  let acceptFiling = false;
  let storedWhenReadbackStarted;
  await page.route('**/mcp', async route => {
    const { name } = route.request().postDataJSON().params;
    if (name === 'decide-engine-home-proposal' && !acceptFiling) return route.fulfill({
      status: 503, json: { error: 'unavailable' },
    });
    if (name === 'read-home-inbox-v5' && state.filingWrites.length) {
      storedWhenReadbackStarted ??= await localDraftIsStored(page, text);
      return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    }
    return route.fallback();
  });
  await open('/?mode=live');

  const { review, filing, destination, reason } = await openFiling(item);
  await destination.selectOption({ label: 'Sample clinic' });
  await reason.fill(text);
  await filing.getByRole('button', { name: 'File email', exact: true }).click();
  const retry = review.getByRole('button', { name: 'Retry same review request' });
  await retry.waitFor();
  assert.equal(await localDraftIsStored(page, text), true, 'A failed filing write keeps the reason');

  acceptFiling = true;
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/mcp') &&
      response.request().postDataJSON().params.name === 'read-home-inbox-v5' && response.status() === 503),
    retry.click(),
  ]);
  await retry.waitFor();
  assert.equal(state.filingWrites[0].reason, text);
  assert.equal(await localDraftIsStored(page, text), false, 'An accepted filing clears the draft despite the 503');
  assert.equal(storedWhenReadbackStarted, false, 'The draft is already clear when readback starts');
});

test('Home clears filing reasons for both deals on the accepted proposal and keeps unrelated drafts', async t => {
  const { page, open, state, item, openFiling } = await homeFilingDrafts(t);
  const other = { ...item, title: 'Review the other floor plan', item_id: `suggestion:${id(43)}`,
    source_id: id(43), card_id: 'conversation:3', suggestions: [{ id: id(43) }] };
  state.items.push(other);
  state.proposals = { [id(43)]: { kind: 'possible_new_deal', filing_choices: [dealChoice] } };
  await open('/?mode=live');

  const otherFiling = await openFiling(other);
  const otherText = 'This reason belongs to the other proposal.';
  await otherFiling.destination.selectOption({ label: 'Sample clinic' });
  await otherFiling.reason.fill(otherText);
  await otherFiling.review.getByRole('button', { name: 'Back', exact: true }).click();

  const { filing, destination, reason } = await openFiling(item);
  const alternateText = 'The sample dental office asked for this plan.';
  const text = 'The sample clinic asked for this plan.';
  await destination.selectOption({ label: 'Sample dental office' });
  await reason.fill(alternateText);
  await destination.selectOption({ label: 'Sample clinic' });
  await reason.fill(text);
  for (const draft of [text, alternateText, otherText]) assert.equal(await localDraftIsStored(page, draft), true);

  await filing.getByRole('button', { name: 'File email', exact: true }).click();
  await page.getByRole('link', { name: item.title, exact: true }).waitFor({ state: 'hidden' });
  assert.equal(state.filingWrites[0].reason, text);
  assert.equal(await localDraftIsStored(page, text), false);
  assert.equal(await localDraftIsStored(page, alternateText), false, 'The alternate deal draft is cleared too');
  assert.equal(await localDraftIsStored(page, otherText), true);
});

test('Home keeps a filing reason when the write returns already decided', async t => {
  const { page, open, state, item, openFiling } = await homeFilingDrafts(t);
  state.filingConflict = true;
  await open('/?mode=live');
  const { filing, destination, reason } = await openFiling(item);
  const text = 'The sample clinic confirmed this filing.';
  await destination.selectOption({ label: 'Sample clinic' });
  await reason.fill(text);
  assert.equal(await localDraftIsStored(page, text), true);

  await filing.getByRole('button', { name: 'File email', exact: true }).click();
  await page.getByRole('link', { name: item.title, exact: true }).waitFor({ state: 'hidden' });
  assert.equal(state.filingWrites[0].reason, text);
  assert.equal(await localDraftIsStored(page, text), true, 'An already-decided response keeps the reason');
});

test('Home isolates Drop drafts for same-label suggestions and focuses the reason on open', async t => {
  const { page, open, state } = await dashboard(t, 390, 'light');
  const item = { ...mailCard, suggestions: [{ id: id(41) }, { id: id(42) }] };
  state.items = [item];
  state.filingChoices = [dealChoice];
  state.proposals = { [id(42)]: { kind: 'possible_new_deal', filing_choices: [dealChoice] } };
  await open('/?mode=live');

  const card = page.getByRole('link', { name: item.title });
  const review = page.getByRole('region', { name: `Details for ${item.title}` });
  const drops = review.getByRole('region', { name: 'File this email', exact: true }).getByRole('button', { name: 'Drop', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Drop with a reason' });
  const reason = dialog.getByRole('textbox', { name: 'Reason for dropping' });
  const text = 'The first suggestion belongs to another email.';

  await card.click();
  await drops.first().waitFor();
  assert.equal(await drops.count(), 2);
  await drops.first().click();
  // Type before waiting for the field so a disabled textarea cannot steal the first keystroke.
  await page.keyboard.insertText(text);
  assert.equal(await reason.inputValue(), text);
  await page.reload();
  await card.click();
  await drops.last().click();
  assert.equal(await reason.inputValue(), '');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await drops.first().click();
  assert.equal(await reason.inputValue(), text);
});

test('Home keeps a drop reason through Back and reload and clears it on Cancel or Drop', async t => {
  const { page, state, open } = await dashboard(t, 1440, 'light');
  const draft = draftCard();
  state.items = [draft];
  await open('/?mode=live');
  const title = page.getByRole('region', { name: /^(Email|Your Moves)$/ }).getByRole('button', { name: draft.title });
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  const dialog = page.getByRole('dialog', { name: 'Drop with a reason' });
  const reason = dialog.getByRole('textbox', { name: 'Reason for dropping' });
  const text = 'Already handled in the synthetic fixture.';

  await title.click();
  await review.getByRole('button', { name: 'Drop', exact: true }).click();
  await reason.fill(text);
  await page.goto(new URL('/deals?mode=live', page.url()).href);
  await page.goBack();
  await title.click();
  await review.getByRole('button', { name: 'Drop', exact: true }).click();
  await page.waitForFunction(value => document.querySelector('[aria-label="Drop with a reason"] textarea')?.value === value, text);
  await page.reload();
  await title.click();
  await review.getByRole('button', { name: 'Drop', exact: true }).click();
  await page.waitForFunction(value => document.querySelector('[aria-label="Drop with a reason"] textarea')?.value === value, text);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await review.getByRole('button', { name: 'Drop', exact: true }).click();
  assert.equal(await reason.inputValue(), '');
  assert.equal(await draftTextIsStored(page, text), false);
  await reason.fill(text);
  await dialog.getByRole('button', { name: 'Drop', exact: true }).click();
  await title.waitFor({ state: 'detached' });
  assert.equal(await draftTextIsStored(page, text), false);
});

test('Home reply draft shows a newer server draft with Use my edits', async t => {
  const { page, state, draft, title, review, subject, message } = await openHomeReplyEditor(t);
  await subject.fill('My kept subject');
  await message.fill('My kept body.');
  Object.assign(state.draft, { version: 2, subject: 'Newer saved subject', body: 'Newer saved body.' });
  state.items = [{ ...draft, source_version: '2' }];
  await page.reload();
  await title.click();
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  await review.getByText('Newer saved subject', { exact: true }).waitFor();
  await review.getByText('Newer saved body.', { exact: true }).waitFor();
  assert.equal(await message.count(), 0);
  const unsaved = review.getByRole('region', { name: 'Your unsaved edit' });
  await unsaved.getByText('My kept subject', { exact: true }).waitFor();
  await unsaved.getByText('My kept body.', { exact: true }).waitFor();
  await unsaved.getByRole('button', { name: 'Use my edits', exact: true }).click();
  assert.equal(await subject.inputValue(), 'My kept subject');
  assert.equal(await message.inputValue(), 'My kept body.');
});

test('Home reply draft still lets the partner edit and save when storage throws', async t => {
  const { page, state, review, message } = await openHomeReplyEditor(t);
  await page.evaluate(() => {
    Storage.prototype.getItem = () => { throw new Error('denied'); };
    Storage.prototype.setItem = () => { throw new Error('denied'); };
  });
  await message.focus();
  assert.equal(await message.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('Typed while storage was blocked.');
  assert.equal(await message.inputValue(), 'Typed while storage was blocked.');
  await review.getByRole('button', { name: 'Save draft', exact: true }).click();
  await review.getByText('Saved as a draft. Nothing was sent.', { exact: true }).waitFor();
  assert.equal(state.draft.body, 'Typed while storage was blocked.');
  assert.deepEqual(state.draftWrites.map(write => write.body), ['Typed while storage was blocked.']);
});

for (const width of [390, 1440]) test(`Home links open exact mailbox reviews without loading the inbox at ${width}px`, async t => {
  const { page, open, state } = await dashboard(t, width, 'light');
  const draft = { ...draftCard(), suggestions: [{ id: id(43) }] };
  const suggestion = { ...mailCard, source_id: id(41), item_id: `suggestion:${id(41)}` };
  const writes = [];
  const listReads = [];
  let cardRouteAvailable = true;
  async function signIn(page, partner) {
    await page.route('**/auth/session', route => route.fulfill({ json: { actor: { slug: partner }, csrf_token: 'synthetic' } }));
    await page.route('**/mcp', async route => {
      const request = route.request();
      const name = request.postDataJSON()?.params?.name;
      if (name?.startsWith('read-home-inbox-')) listReads.push(name);
      if (!name?.includes('engine-home-') && !name?.startsWith('read-home-inbox-')) return route.fallback();
      const response = await worker.fetch(new Request(request.url(), {
        method: request.method(), headers: request.headers(), body: request.postData(),
      }), {
        APP_ENV: 'production',
        PARTNER_APP: { fetch: async request => {
          const [, , , collection, reviewId, action] = new URL(request.url).pathname.split('/');
          if (collection === 'home') {
            if (reviewId !== 'cards') return Response.json(snapshot([]));
            if (!cardRouteAvailable) return new Response('404 Not Found', { status: 404 });
            const itemId = decodeURIComponent(action);
            const card = [draft, suggestion].find(item => item.item_id === itemId ||
              item.suggestions.some(({ id }) => `suggestion:${id}` === itemId));
            if (partner !== 'joe' || !card) return Response.json({ error: 'not_found' }, { status: 404 });
            if (card === draft) return Response.json({ ...draft, source_version: String(state.draft.version) });
            const [{ id }] = suggestion.suggestions;
            return Response.json({ ...suggestion, source_id: id, item_id: `suggestion:${id}` });
          }
          if (collection === 'proposals' && [id(41), id(42), id(43)].includes(reviewId)) {
            if (partner !== 'joe') return Response.json({ error: 'not_found' }, { status: 404 });
            if (action === 'decision') {
              const { decision } = await request.json();
              writes.push([action, reviewId, decision]);
              if (reviewId === id(43)) draft.suggestions = [];
              else suggestion.suggestions = suggestion.suggestions.filter(({ id }) => id !== reviewId);
              return Response.json({ proposal_id: reviewId, status: 'accepted' });
            }
            return Response.json({
              proposal_id: reviewId, kind: reviewId === id(42) ? 'phase_move' : 'file_to_deal',
              target_name: 'Example Dental', evidence: 'Review the plan.', reason: 'The sender named the suite.',
              source_activity: mailSource, thread: mailThread,
            });
          }
          assert.equal(collection, 'reply-drafts');
          assert.equal(reviewId, id(20));
          if (partner !== 'joe') return Response.json({ error: 'not_mailbox_owner' }, { status: 403 });
          if (action) {
            const { version, subject, body } = await request.json();
            writes.push([action, reviewId, version, body]);
            state.draft = { ...state.draft, version: version + 1, subject, body,
              status: action === 'edit' ? 'pending' : 'approved' };
          }
          return Response.json({
            ...state.draft, to: 'sender@example.test', cc: 'partner@example.test', attachments: [],
            source_activity: mailSource, thread: mailThread,
          });
        } },
      });
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
    });
  }

  await signIn(page, 'joe');
  const path = item => `/inbox/card/${encodeURIComponent(item)}?mode=live`;
  const suggestionUrl = path(suggestion.item_id);
  const draftUrl = path(draft.item_id);
  await open(suggestionUrl);
  const thread = page.getByRole('region', { name: 'Email thread' });
  await thread.getByText(mailThread[0].body, { exact: true }).waitFor();
  await page.getByRole('region', { name: 'Deal progress', exact: true }).getByRole('button', { name: 'Accept' }).waitFor();
  assert.equal(await thread.getByText(mailThread[0].body, { exact: true }).count(), 1);
  await page.getByRole('region', { name: 'File this email', exact: true }).getByRole('button', { name: 'Accept' }).click();
  await page.getByText('Suggestion accepted.', { exact: true }).waitFor();
  await page.getByRole('region', { name: 'Deal progress', exact: true }).getByRole('button', { name: 'Accept' }).waitFor();

  await open(draftUrl);
  await page.getByText('First draft.', { exact: true }).waitFor();
  const filing = page.getByRole('region', { name: 'File this email', exact: true });
  await filing.getByText('The sender named the suite.', { exact: true }).waitFor();
  assert.equal(await thread.getByText(mailThread[0].body, { exact: true }).count(), 1);
  await filing.getByRole('button', { name: 'Accept' }).click();
  await page.getByText('Suggestion accepted.', { exact: true }).waitFor();
  await filing.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('Updated sample draft.');
  await page.goBack();
  await page.goForward();
  await message.waitFor();
  assert.equal(await message.inputValue(), 'Updated sample draft.');
  await page.reload();
  await message.waitFor();
  assert.equal(await message.inputValue(), 'Updated sample draft.');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await page.getByText('Saved as a draft. Nothing was sent.', { exact: true }).waitFor();
  assert.equal(await draftTextIsStored(page, 'Updated sample draft.'), false);

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await message.fill('Ready to send.');
  assert.equal(await draftTextIsStored(page, 'Ready to send.'), true);
  await page.getByRole('button', { name: 'Send reply', exact: true }).click();
  await page.getByText('Pending', { exact: true }).waitFor();
  assert.equal(await draftTextIsStored(page, 'Ready to send.'), false);
  assert.deepEqual(writes, [
    ['decision', id(41), 'accept'],
    ['decision', id(43), 'accept'],
    ['edit', id(20), 1, 'Updated sample draft.'],
    ['submission', id(20), 2, 'Ready to send.'],
  ]);

  const otherPartner = await scenario(t, { root: join(outDir, 'site'), page: { viewport: { width, height: 760 } } });
  otherPartner.page.setDefaultTimeout(4000);
  await signIn(otherPartner.page, 'dell');
  for (const url of [suggestionUrl, draftUrl]) {
    await otherPartner.open(url);
    const deniedPage = otherPartner.page;
    await deniedPage.getByText('This review is unavailable.', { exact: true }).waitFor();
    assert.equal(await deniedPage.getByRole('region', { name: 'Email thread' }).count(), 0);
    assert.equal(await deniedPage.getByText(/Sample email|Review the plan|Updated sample draft/).count(), 0);
    assert.equal(await deniedPage.getByRole('button', { name: /^(Accept|Edit|Send reply)$/ }).count(), 0);
  }
  cardRouteAvailable = false;
  await open(draftUrl);
  await page.getByText('This review is unavailable.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Back to Home' }).getAttribute('href'), '/');
  assert.deepEqual(listReads, []);
  assert.equal(state.dashboardReads, 0);
});

for (const width of [390, 1440]) {
  test(`A snoozed Home link shows its evidence without review actions at ${width}px`, async t => {
    const { page, open, state } = await dashboard(t, width, 'light');
    const draft = draftCard();
    state.linkedDisposition = {
      ...draft, suggestions: [{ id: id(41) }], disposition: 'snoozed', section: 'snoozed',
      snoozed_until: '2026-11-04T16:00:00Z', waiting_reason: 'Snoozed',
    };
    await open(`/inbox/card/${encodeURIComponent(draft.item_id)}?mode=live`);
    const review = page.getByRole('region', { name: `Details for ${draft.title}` });
    await review.getByText('First draft.', { exact: true }).waitFor();
    await review.getByRole('region', { name: 'File this email', exact: true }).waitFor();
    assert.equal(await review.getByRole('button', { name: /^(Accept|Drop|Edit|Send reply)$/ }).count(), 0);
    await page.getByText('Snoozed until Nov 4, 2026, 10:00 AM', { exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Back to Home' }).getAttribute('href'), '/');
  });

  test(`A snoozed Home link hides filing picker actions at ${width}px`, async t => {
    const { page, open, state } = await dashboard(t, width, 'light');
    const draft = draftCard();
    state.filingChoices = [dealChoice, vendorChoice];
    state.linkedDisposition = {
      ...draft, suggestions: [{ id: id(41) }], disposition: 'snoozed', section: 'snoozed',
      snoozed_until: '2026-11-04T16:00:00Z', waiting_reason: 'Snoozed',
    };
    await open(`/inbox/card/${encodeURIComponent(draft.item_id)}?mode=live`);
    const review = page.getByRole('region', { name: `Details for ${draft.title}` });
    await review.getByText('First draft.', { exact: true }).waitFor();
    await review.getByRole('region', { name: 'File this email', exact: true }).waitFor();
    assert.equal(await review.getByRole('button', { name: /^(Choose deal|Choose vendor|Dismiss|Drop|Edit|Send reply)$/ }).count(), 0);
    await page.getByText('Snoozed until Nov 4, 2026, 10:00 AM', { exact: true }).waitFor();
    assert.equal(await page.getByRole('link', { name: 'Back to Home' }).getAttribute('href'), '/');
  });

  test(`An older filing link keeps the exact proposal and the leader's waiting state at ${width}px`, async t => {
    const { page, open, state } = await dashboard(t, width, 'light');
    const proposalId = id(44);
    const requested_item_id = `suggestion:${proposalId}`;
    const leading = {
      ...mailCard, item_id: `suggestion:${id(41)}`, source_id: id(41),
      suggestions: [{ id: id(41), kind: 'possible_new_deal' }], requested_item_id,
    };
    state.filingChoices = [dealChoice, vendorChoice];
    state.proposals = {
      [proposalId]: { kind: 'possible_new_deal', filing_choices: state.filingChoices },
    };
    state.filingChecks = [];
    state.filingWrites = [];
    state.filingConflict = true;
    state.filingReasonHint = 'This email is already filed to another deal. Explain why you are moving it.';
    const path = `/inbox/card/${encodeURIComponent(requested_item_id)}?mode=live`;
    const filing = page.getByRole('region', { name: 'File this email', exact: true });
    state.linkedDisposition = {
      ...leading, disposition: 'snoozed', section: 'snoozed',
      snoozed_until: '2026-11-04T16:00:00Z', waiting_reason: 'Snoozed',
    };
    await open(path);
    await filing.waitFor();
    await page.getByText('Snoozed until Nov 4, 2026, 10:00 AM', { exact: true }).waitFor();
    assert.equal(await filing.getByRole('button', { name: /^(Choose deal|Choose vendor|Drop)$/ }).count(), 0);
    assert.deepEqual(state.filingChecks, []);
    assert.deepEqual(state.filingWrites, []);

    state.linkedDisposition = leading;
    await open(path);
    await filing.getByRole('button', { name: 'Choose vendor', exact: true }).waitFor();
    await page.getByRole('region', { name: 'Email thread' }).getByText(mailThread[0].body, { exact: true }).waitFor();
    await filing.getByRole('button', { name: 'Choose deal', exact: true }).click();
    await filing.getByRole('combobox', { name: 'Selected deal', exact: true }).selectOption({ label: 'Sample clinic' });
    await filing.getByText(state.filingReasonHint, { exact: true }).waitFor();
    const file = filing.getByRole('button', { name: 'File email', exact: true });
    assert.equal(await file.isDisabled(), true);
    assert.deepEqual(state.filingChecks, [{ id: proposalId, deal_id: id(61) }]);
    assert.deepEqual(state.filingWrites, []);
    const reason = 'The sender confirmed this is the right deal.';
    await filing.getByRole('textbox', { name: 'Reason for filing', exact: true }).fill(reason);
    await file.click();
    await page.getByText('This review is finished.', { exact: true }).waitFor();
    assert.equal(await page.getByText('Suggestion accepted.', { exact: true }).count(), 0);
    assert.equal(state.filingWrites.length, 1);
    const [{ id: proposal, deal_id: deal, reason: savedReason }] = state.filingWrites;
    assert.deepEqual([proposal, deal, savedReason], [proposalId, id(61), reason]);
  });
}

test('A link to a dropped or replaced Home draft shows its saved outcome', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = draftCard();
  const url = `/inbox/card/${encodeURIComponent(draft.item_id)}?mode=live`;
  for (const [disposition, label, reason] of [
    ['dropped', 'Draft dropped.', 'I already replied'],
    ['replaced', 'Draft replaced.', 'Replaced by a newer reply draft in this conversation'],
  ]) {
    state.draft.status = 'pending';
    state.linkedDisposition = draft;
    await open(url);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Unsent sample edit.');
    assert.equal(await draftTextIsStored(page, 'Unsent sample edit.'), true);
    state.linkedDisposition = { state: disposition, reason };
    await page.reload();
    await page.getByText(label, { exact: true }).waitFor();
    await page.getByText(reason, { exact: true }).waitFor();
    assert.equal(await page.getByText(/A reply needs the sender/).count(), 0);
    assert.equal(await page.getByRole('button', { name: /^(Edit|Drop|Send reply)$/ }).count(), 0);
    assert.equal(await draftTextIsStored(page, 'Unsent sample edit.'), false);
  }
});

test('The Home query link still opens its loaded draft', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = draftCard();
  state.items = [draft];
  await open(`/?mode=live&card=${encodeURIComponent(draft.item_id)}`);
  const review = page.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('button', { name: 'Send reply', exact: true }).waitFor();
  await review.getByRole('button', { name: closeReview }).click();
  assert.equal(await review.count(), 0);
  await page.getByRole('button', { name: draft.title }).waitFor();
});

for (const save of ['single', 'review']) test(`Home keeps grouped cards after a ${save} save`, async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light');
  const draft = draftCard();
  const done = step(1, 'Send the signed lease', { card_id: 'lease:1' });
  const next = step(2, 'Call the practice manager', { card_id: 'lease:2' });
  const untouched = step(3, 'Confirm the site visit', { card_id: 'lease:3', due_on: '2026-11-09' });
  state.items = [untouched, draft, done, next];
  await page.clock.install({ time: now });
  await open('/?mode=live');
  const reminders = page.getByRole('region', { name: 'Your Moves', exact: true });
  const unchanged = reminders.getByRole('link', { name: untouched.title });
  await unchanged.waitFor();
  const original = await unchanged.elementHandle();
  const reads = state.dashboardReads;

  if (save === 'single') {
    const doneRow = reminders.locator('[data-inbox-row]').filter({ hasText: done.title });
    await doneRow.locator('h3 a').focus();
    await doneRow.getByRole('button', { name: 'Mark done' }).click();
    await page.getByText(/Marked done: Send the signed lease/).waitFor();
    assert.equal(await reminders.getByRole('link', { name: done.title }).count(), 0);
  }
  if (save === 'review') {
    const inbox = page.getByRole('region', { name: /^(Email|Your Moves)$/ });
    await inbox.getByRole('button', { name: draft.title }).click();
    const review = page.getByRole('region', { name: `Details for ${draft.title}` });
    await review.getByRole('button', { name: 'Edit', exact: true }).click();
    await review.getByRole('textbox', { name: 'Message', exact: true }).fill('Edited sample draft.');
    await review.getByRole('button', { name: 'Save draft', exact: true }).click();
    await review.getByText('Saved as a draft. Nothing was sent.', { exact: true }).waitFor();
    await review.getByRole('button', { name: closeReview }).click();
  }

  assert.equal(state.dashboardReads, reads + 1);
  assert.equal(await original.evaluate(node => node.isConnected), true);
  await unchanged.waitFor();
});

for (const width of [390, 900, 1440]) for (const theme of ['light', 'dark']) test(`Home refreshes in place on return at ${width}px in ${theme}`, async t => {
  const { page, open, state } = await dashboard(t, width, theme);
  if (width === 900) await page.setViewportSize({ width, height: 599 });
  // Safari has no scroll anchoring, so Home keeps the page's place itself.
  if (width < 1000) await page.addInitScript(() => addEventListener('DOMContentLoaded', () =>
    document.head.append(Object.assign(document.createElement('style'), { textContent: '* { overflow-anchor: none !important; }' }))));
  const draft = draftCard();
  const tasks = Array.from({ length: 10 }, (_, index) => ({
    ...step(21 + index, `Call about sample suite ${index + 1}`), card_id: `suite:${index}`,
  }));
  state.items = [...tasks.slice(0, 5), draft, ...tasks.slice(5)];
  await page.clock.install({ time: now });
  await open('/?mode=live');
  const reminders = page.getByRole('region', { name: 'Your Moves', exact: true });
  const removedTask = reminders.getByRole('link', { name: tasks[0].title, exact: true });
  await removedTask.waitFor();
  const inbox = page.getByRole('region', { name: /^(Email|Your Moves)$/ });
  const draftTitle = inbox.getByRole('button', { name: draft.title });
  await draftTitle.click();
  const modal = page.getByRole('dialog', { name: 'Action Queue' });
  const review = modal.getByRole('region', { name: `Details for ${draft.title}` });
  await review.getByRole('button', { name: 'Edit', exact: true }).click();
  const message = review.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('Unsaved edit for the floor plan.');
  await message.scrollIntoViewIfNeeded();
  const before = await message.evaluate(node => ({ top: node.getBoundingClientRect().top }));
  assert.ok(before.top >= 0 && before.top < 760);
  const reads = state.dashboardReads;
  const added = { ...step(32, 'Confirm the site visit'), card_id: 'suite:new' };
  state.items = [added, ...state.items.filter(item => item !== tasks[0]).reverse()];
  await refreshOnReturn(page);
  await removedTask.waitFor({ state: 'detached' });
  assert.equal(state.dashboardReads, reads + 1);
  assert.equal(await message.inputValue(), 'Unsaved edit for the floor plan.');
  assert.equal(await message.evaluate(node => node === document.activeElement), true);
  const after = await message.evaluate(node => ({ top: node.getBoundingClientRect().top }));
  assert.ok(Math.abs(after.top - before.top) <= 2, JSON.stringify({ before, after }));

  state.items = state.items.filter(item => item !== draft);
  await refreshOnReturn(page);
  await review.getByText('This card was finished elsewhere.').waitFor();
  assert.equal(await message.inputValue(), 'Unsaved edit for the floor plan.');
  await review.getByRole('button', { name: closeReview }).click();
  await modal.waitFor({ state: 'hidden' });
  await reminders.getByRole('link', { name: tasks[1].title }).waitFor();
  assert.equal(await reminders.getByRole('link', { name: tasks[1].title }).evaluate(node => node === document.activeElement), true,
    'with Inbox empty, focus moves to the first card on Home');
  assert.equal(await removedTask.count(), 0);
  assert.deepEqual(await reminders.locator('article > .inbox-copy h3 a').allTextContents(),
    (width === 1440 ? [...tasks.slice(1), added] : tasks.slice(1, 6)).map(item => item.title));
  await reminders.locator('.home-tile-title-btn').click();
  const movesModal = page.getByRole('dialog', { name: 'Your Moves' });
  await movesModal.waitFor();
  assert.deepEqual(await movesModal.locator('article > .inbox-copy h3 a').allTextContents(),
    [...tasks.slice(1), added].map(item => item.title));
  await page.keyboard.press('Escape');
  await movesModal.waitFor({ state: 'hidden' });
  const readCount = state.dashboardReads;
  for (const property of ['hidden', 'offline']) {
    await page.evaluate(property => {
      if (property === 'hidden') {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
      } else {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        window.dispatchEvent(new Event('offline'));
      }
    }, property);
    await page.clock.fastForward(120_000);
    assert.equal(state.dashboardReads, readCount);
  }
});


const scheduledMeeting = {
  key: 'aaaaaaaaaaaaaaaa', title: 'Tour Cedar Suite', start: '2026-11-03T13:30:00Z', end: '2026-11-03T14:30:00Z',
};
const meetingOutcome = { ...scheduledMeeting, state: 'needs_review' };
const meetingDeal = { id: id(99), name: 'Example Dental', owner: 'joe' };

async function meetingDashboard(t, calendar, time = NOW, items = []) {
  const { page, open, state } = await dashboard(t, 1440, 'light', 'UTC');
  state.items = items;
  await page.clock.install({ time });
  const deal = { ...meetingDeal, next_step: 'Send the floor plan' };
  await page.route(request => request.pathname === '/mcp', route => {
    const { id, params } = route.request().postDataJSON();
    if (params.name !== 'deal-room-board') return route.fallback();
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: { content: [{ type: 'text',
      text: JSON.stringify({ actor: 'joe', deals: [deal] }),
    }] } } });
  });
  await page.route('**/api/engine/home/today', route => calendar.unavailable
    ? route.fulfill({ status: 503 })
    : route.fulfill({ json: {
      ok: true, schema_version: 'home-today.v1', today: '2026-11-03', viewer: 'joe',
      meetings: { state: 'ready', observed_at: '2026-11-03T14:00:00Z', items: [], follow_up_reviews: [], ...calendar },
    } }));
  await open('/?mode=live');
  return { page, deal, meetings: page.getByRole('region', { name: "Today's Schedule", exact: true }) };
}

const inboxReview = (page, key) => page.getByRole('region', { name: /^(Email|Your Moves)$/ }).locator(`[data-review="${key}"]`);

async function logMeeting(review) {
  await review.getByRole('button', { name: /^Confirm / }).press('Enter');
  await review.getByRole('combobox', { name: 'Deal', exact: true }).selectOption(meetingDeal.id);
  await review.getByRole('button', { name: 'It happened', exact: true }).click();
}

test('Home meetings rolls over at Central midnight even when the refresh fails, with no sync note', async t => {
  const calendar = { items: [scheduledMeeting] };
  const { page, meetings } = await meetingDashboard(t, calendar, new Date('2026-11-04T05:59:50Z'));
  await meetings.locator('summary').filter({ hasText: scheduledMeeting.title }).waitFor();
  calendar.unavailable = true;
  await page.clock.fastForward(20_000);
  await meetings.locator('summary').first().waitFor({ state: 'detached' });
  await refreshOnReturn(page);
  await page.getByText('Meetings unavailable.', { exact: true }).waitFor();
  assert.equal(await page.getByText(/Last synced/).count(), 0);
});

test('Home keeps an empty Your Moves until the meeting reviews read lands, and says when it fails', async t => {
  const { page, open, state } = await dashboard(t, 1440, 'light', 'UTC');
  state.items = [];
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/engine/home/today', async route => { await held; await route.fulfill({ status: 503 }); });
  await open('/?mode=live');
  const queue = page.getByRole('region', { name: 'Your Moves', exact: true });
  await queue.getByText('Loading meeting reviews…', { exact: true }).waitFor();
  assert.equal(await queue.getByText('No steps due.', { exact: true }).count(), 0, 'an unread meeting review is not called empty');
  release();
  await queue.getByText('Meeting reviews unavailable.', { exact: true }).waitFor();
  await page.getByText('Meetings unavailable.', { exact: true }).waitFor();
  assert.equal(await queue.count(), 1, 'an unknown queue is never hidden as empty');
});

test('Home reviews a review-only meeting in Inbox and keeps its row after the answer', async t => {
  const title = 'Review the sample practice schedule and the revised tour stops. '.repeat(12).trim();
  const calendar = { follow_up_reviews: [{ ...meetingOutcome, title }] };
  const { page, meetings } = await meetingDashboard(t, calendar);
  await page.route('**/api/engine/activities', route => {
    calendar.follow_up_reviews = [];
    return route.fulfill({ status: 201, json: { activity_id: id(91), existing: false } });
  });
  const row = meetings.locator('summary').filter({ hasText: title });
  await row.getByText('Ended', { exact: true }).waitFor();
  assert.equal(await meetings.getByRole('button', { name: 'It happened', exact: true }).count(), 0);
  const review = inboxReview(page, scheduledMeeting.key);
  const confirm = review.getByRole('button', { name: `Confirm ${title}`, exact: true });
  const preview = confirm.locator('span');
  // Your Moves reads a long meeting title in full, before and after it opens.
  const whole = () => preview.evaluate(node => getComputedStyle(node).webkitLineClamp === 'none' && node.scrollHeight <= node.clientHeight + 1);
  assert.ok(await whole(), 'the closed review shows its whole title');
  await confirm.press('Enter');
  assert.ok(await whole(), 'the opened review shows its whole title');
  await review.getByRole('combobox', { name: 'Deal', exact: true }).selectOption(meetingDeal.id);
  await review.getByRole('button', { name: 'It happened', exact: true }).click();
  await page.getByText('Meeting logged on Example Dental.', { exact: true }).waitFor();
  await review.waitFor({ state: 'detached' });
  calendar.state = 'partial';
  calendar.observed_at = '2026-11-03T14:01:00Z';
  await refreshOnReturn(page);
  await row.waitFor();
  assert.equal(await page.getByText(/Last synced/).count(), 0);
});

test('Home replaces meeting details with the newest row for the same key and reviews it in Inbox', async t => {
  const open_url = `/deals?deal=${meetingDeal.id}`;
  const location = 'Cedar Suite lobby';
  const calendar = { items: [{ ...scheduledMeeting, open_url, location, attendees: [{ name: 'Pat Example' }] }] };
  const { page, meetings } = await meetingDashboard(t, calendar);
  await meetings.locator('summary').filter({ hasText: scheduledMeeting.title }).press('Enter');
  await meetings.getByText('Pat Example', { exact: true }).waitFor();

  const { key, title, start, end } = {
    ...scheduledMeeting, title: 'Cedar Suite walkthrough',
    start: '2026-11-03T14:00:00.000Z', end: '2026-11-03T15:00:00.000Z',
  };
  calendar.items = [{
    key, title, start, end, location: null, organizer: { name: null, email: null },
    attendees: [], attendee_count: 0, all_day: false, recurring: false, time_changed: false,
    times: [], conflict: false, schedule_conflict: false, schedule_conflicts: [], schedule_conflicts_omitted: 0,
  }];
  calendar.follow_up_reviews = [{
    key, title, start, end, state: 'needs_review', prompt: 'Confirm whether this meeting happened.',
  }];
  await refreshOnReturn(page);

  const updated = meetings.locator('details[open]').filter({ has: page.locator('summary').filter({ hasText: title }) });
  await updated.waitFor();
  assert.equal(await updated.locator('summary time').getAttribute('datetime'), start);
  assert.equal(await updated.getByText('Pat Example', { exact: true }).count(), 0);
  assert.equal(await updated.getByText(location, { exact: true }).count(), 0);
  assert.equal(await updated.getByRole('link', { name: 'Open deal' }).count(), 0);
  assert.equal(await meetings.getByRole('button', { name: 'It happened', exact: true }).count(), 0);
  assert.equal(await inboxReview(page, key).locator('time').getAttribute('datetime'), start);
});

test('Home reviews an overnight meeting in Inbox while the tile lists it', async t => {
  const overnight = { ...scheduledMeeting, start: '2026-11-03T05:30:00Z', end: '2026-11-03T06:30:00Z' };
  const { page, meetings } = await meetingDashboard(t, {
    items: [overnight], follow_up_reviews: [{ ...meetingOutcome, ...overnight }],
  });
  await inboxReview(page, overnight.key).getByRole('button', { name: `Confirm ${overnight.title}` }).waitFor();
  await meetings.locator('summary').filter({ hasText: overnight.title }).press('Enter');
  assert.equal(await meetings.getByRole('button', { name: 'It happened', exact: true }).count(), 0);
});

test('Home keeps same-time Outlook invites separate when attendees and outcomes change', async t => {
  const pat = { ...scheduledMeeting, key: 'bbbbbbbbbbbbbbbb', attendees: [{ name: 'Pat Example' }] };
  const lee = { ...scheduledMeeting, attendees: [{ name: 'Lee Example' }] };
  const calendar = { items: [pat, lee] };
  const { page, meetings } = await meetingDashboard(t, calendar);
  await meetings.getByRole('heading', { name: "Today's Schedule 2" }).waitFor();
  for (const summary of await meetings.locator('summary').all()) await summary.press('Enter');
  await meetings.getByText('Lee Example', { exact: true }).waitFor();

  calendar.items = [pat, { ...lee, attendees: [{ name: 'Sam Example' }] }];
  calendar.follow_up_reviews = [meetingOutcome];
  await refreshOnReturn(page);
  await meetings.getByText('Sam Example', { exact: true }).waitFor();
  await inboxReview(page, lee.key).waitFor();
  assert.equal(await inboxReview(page, pat.key).count(), 0);
  assert.equal(await meetings.locator('summary').count(), 2);
});

test('Home keeps a legacy invite separate from an outcome with the same title and times', async t => {
  const legacy = { ...scheduledMeeting, key: undefined, attendees: [{ name: 'Pat Example' }] };
  const { page, meetings } = await meetingDashboard(t, {
    items: [legacy], follow_up_reviews: [meetingOutcome],
  });
  await inboxReview(page, meetingOutcome.key).waitFor();
  assert.equal(await meetings.locator('summary').count(), 2);
  assert.equal(await page.locator('[data-review]').count(), 1);
});

test('Home keeps the meeting deal picker focused when earlier meetings arrive and a deal step changes', async t => {
  const calendar = { items: [scheduledMeeting], follow_up_reviews: [meetingOutcome] };
  const { page, deal, meetings } = await meetingDashboard(t, calendar);
  const review = inboxReview(page, scheduledMeeting.key);
  await review.getByRole('button', { name: `Confirm ${scheduledMeeting.title}` }).press('Enter');
  const choice = review.getByRole('combobox', { name: 'Deal', exact: true });
  await choice.selectOption(deal.id);
  await choice.focus();
  const focusedPicker = await choice.elementHandle();
  const pickerOptions = node => Array.from(node.options, option => [option.value, option.text]);
  const options = await choice.evaluate(pickerOptions);
  const earlier = Array.from({ length: 3 }, (_, index) => ({
    key: `000000000000000${index}`, title: `Earlier sample meeting ${index + 1}`,
    start: '2026-11-03T12:00:00Z', end: '2026-11-03T13:00:00Z',
  }));
  calendar.items = [...earlier, scheduledMeeting];
  deal.next_step = 'Confirm the site visit';
  await refreshOnReturn(page);
  await meetings.getByRole('heading', { name: "Today's Schedule 4" }).waitFor();
  assert.deepEqual(await choice.evaluate(pickerOptions), options);
  assert.equal(await choice.inputValue(), deal.id);
  assert.deepEqual(await focusedPicker.evaluate(node => ({
    connected: node.isConnected,
    focused: node === document.activeElement,
  })), { connected: true, focused: true });
});

const movedMeeting = { ...scheduledMeeting, start: '2026-11-03T18:00:00Z', end: '2026-11-03T19:00:00Z' };
const movedReview = { ...meetingOutcome, start: '2026-11-02T19:00:00Z', end: '2026-11-02T20:00:00Z' };

async function meetingWrites(page) {
  const writes = [];
  await page.route('**/api/engine/activities', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { activity_id: id(91), existing: false } });
  });
  return writes;
}

test('Home shows a meeting moved to today once, asks about it in Inbox once it starts, and logs the time the tile shows', async t => {
  const { key } = movedMeeting;
  const { page, meetings } = await meetingDashboard(t, { items: [movedMeeting], follow_up_reviews: [movedReview] });
  const writes = await meetingWrites(page);
  const summary = meetings.locator('summary').filter({ hasText: movedMeeting.title });
  await summary.waitFor();
  assert.equal(await summary.count(), 1);
  assert.equal(await summary.locator('time').getAttribute('datetime'), movedMeeting.start);
  assert.equal(await page.locator(`[data-review="${key}"]`).count(), 0);

  await page.clock.fastForward('03:30:00');
  const review = inboxReview(page, key);
  await review.waitFor();
  assert.equal(await page.locator(`[data-review="${key}"]`).count(), 1);
  assert.equal(await meetings.getByRole('button', { name: 'It happened', exact: true }).count(), 0);
  await logMeeting(review);
  await page.getByText('Meeting logged on Example Dental.', { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].calendar_review_key, key);
  assert.equal(writes[0].happened_at, '2026-11-03T18:00:00.000Z');
});

test('Home logs the tile time when a meeting and its outcome are both today at different times', async t => {
  const item = { ...scheduledMeeting, start: '2026-11-03T15:00:00Z', end: '2026-11-03T16:00:00Z' };
  const { page, meetings } = await meetingDashboard(t, { items: [item], follow_up_reviews: [meetingOutcome] });
  const writes = await meetingWrites(page);
  const summary = meetings.locator('summary');
  await summary.filter({ hasText: item.title }).waitFor();
  assert.equal(await summary.count(), 1);
  assert.equal(await summary.locator('time').getAttribute('datetime'), item.start);
  await logMeeting(inboxReview(page, item.key));
  await page.getByText('Meeting logged on Example Dental.', { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].happened_at, '2026-11-03T15:00:00.000Z');
});

test('Home keeps an earlier outcome in Inbox and a later one off Home', async t => {
  const earlier = { key: 'bbbbbbbbbbbbbbbb', title: 'Visit Elm Suite',
    start: '2026-11-02T19:00:00Z', end: '2026-11-02T20:00:00Z', state: 'needs_review' };
  const later = { key: 'cccccccccccccccc', title: 'Tour Pine Suite',
    start: '2026-11-04T19:00:00Z', end: '2026-11-04T20:00:00Z', state: 'needs_review' };
  const { page, meetings } = await meetingDashboard(t, { items: [scheduledMeeting], follow_up_reviews: [earlier, later] });
  const writes = await meetingWrites(page);
  const inbox = page.getByRole('region', { name: /^(Email|Your Moves)$/ });
  const earlierReview = inboxReview(page, earlier.key);
  await earlierReview.waitFor();
  await meetings.locator('summary').filter({ hasText: scheduledMeeting.title }).waitFor();
  assert.equal(await page.locator(`[data-review="${earlier.key}"]`).count(), 1);
  assert.equal(await meetings.getByText(earlier.title).count(), 0);
  assert.equal(await page.locator(`[data-review="${later.key}"]`).count(), 0);
  assert.equal(await meetings.getByText(later.title).count(), 0);
  assert.equal(await inbox.getByText(later.title).count(), 0);
  await logMeeting(earlierReview);
  await page.getByText('Meeting logged on Example Dental.', { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].calendar_review_key, earlier.key);
  assert.equal(writes[0].happened_at, '2026-11-02T19:00:00.000Z');
});

test('Home keeps an unanswered moved meeting in Inbox through Central midnight', async t => {
  const { key } = movedMeeting;
  const calendar = { items: [movedMeeting], follow_up_reviews: [movedReview] };
  const { page, meetings } = await meetingDashboard(t, calendar, new Date('2026-11-04T05:59:50Z'));
  const review = inboxReview(page, key);
  await meetings.locator('summary').filter({ hasText: movedMeeting.title }).waitFor();
  assert.equal(await review.locator('time').getAttribute('datetime'), movedMeeting.start);
  calendar.items = [];
  await page.clock.fastForward(20_000);
  await refreshOnReturn(page);
  await meetings.locator('summary').first().waitFor({ state: 'detached' });
  assert.equal(await page.locator(`[data-review="${key}"]`).count(), 1);
  assert.equal(await review.locator('time').getAttribute('datetime'), movedReview.start);
});

test('Home with meetings and a late reminder keeps the Today rail hidden and never says overdue', async t => {
  const earlier = { ...movedReview, key: 'bbbbbbbbbbbbbbbb', title: 'Visit Elm Suite' };
  const { page, meetings } = await meetingDashboard(t, { items: [movedMeeting], follow_up_reviews: [movedReview, earlier] },
    NOW, [step(1, 'Send the signed lease', { due_on: '2026-10-31', days_late: 3 })]);
  const reminders = page.getByRole('region', { name: 'Your Moves', exact: true });
  await reminders.getByText(/3 days late/).waitFor();
  await inboxReview(page, earlier.key).waitFor();
  await meetings.locator('summary').filter({ hasText: movedMeeting.title }).waitFor();
  assert.equal(await page.locator('#appToday').isVisible(), false);
  assert.equal(await page.getByRole('heading', { name: 'Meetings', exact: true }).count(), 0);
  assert.equal(await reminders.locator('.home-tag', { hasText: /^Overdue$/ }).count(), 1);
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test(`Home meeting tile at ${width}px in ${theme}`, async t => {
  const { page, open } = await dashboard(t, width, theme);
  const deal = { id: id(99), name: 'Example Dental', owner: 'joe' };
  const current = { key: 'aaaaaaaaaaaaaaaa', title: 'Tour Cedar Suite', start: '2026-11-03T13:30:00Z', end: '2026-11-03T14:30:00Z',
    context_label: deal.name, attendees: [{ name: 'Pat Example' }], open_url: `/deals?deal=${deal.id}` };
  const later = ['Review sample terms', 'Visit Elm Suite', 'Tour Pine Suite', 'Tour Oak Suite', 'Discuss lease dates'].map((title, index) => ({
    title, start: `2026-11-03T${18 + index}:00:00Z`, end: `2026-11-03T${19 + index}:00:00Z`,
  }));
  const laterDay = { ...current, title: 'Tour tomorrow', start: '2026-11-04T18:00:00Z', end: '2026-11-04T19:00:00Z' };
  const completed = { ...current, key: 'aaaaaaaaaaaaaaaa', state: 'needs_review' };
  const earlier = { ...completed, key: 'bbbbbbbbbbbbbbbb', title: 'Yesterday’s site visit',
    start: '2026-11-02T19:00:00Z', end: '2026-11-02T20:00:00Z' };
  let items = [current, current, ...later, laterDay];
  let reviews = [completed, earlier, earlier];
  let meetingError = false;
  const writes = [];
  await page.route(request => request.pathname === '/mcp', route => {
    const { id, params } = route.request().postDataJSON();
    if (params.name !== 'deal-room-board') return route.fallback();
    return route.fulfill({ json: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({
      actor: 'joe', deals: [deal],
    }) }] } } });
  });
  await page.route('**/api/engine/home/today', route => meetingError ? route.fulfill({ status: 503 }) : route.fulfill({ json: {
    ok: true, schema_version: 'home-today.v1', today: '2026-11-03', viewer: 'joe',
    meetings: { state: items.length ? 'partial' : 'empty', observed_at: '2026-11-03T14:00:00Z', items, follow_up_reviews: reviews },
  } }));
  await page.route('**/api/engine/activities', route => {
    writes.push(route.request().postDataJSON());
    reviews = reviews.filter(review => review.key !== completed.key);
    return route.fulfill({ status: 201, json: { activity_id: id(91), existing: false } });
  });
  await page.route('**/api/engine/calendar/reviews/*/dismissal', route => {
    const key = new URL(route.request().url()).pathname.split('/').at(-2);
    reviews = reviews.filter(review => review.key !== key);
    return route.fulfill({ json: { key, dismissed_at: NOW.toISOString() } });
  });

  await page.clock.install({ time: NOW });
  await open('/?mode=live');
  const meetings = page.getByRole('region', { name: "Today's Schedule", exact: true });
  const inbox = page.getByRole('region', { name: /^(Email|Your Moves)$/ });
  const rows = meetings.locator('summary');
  await meetings.getByRole('heading', { name: "Today's Schedule 6" }).waitFor();
  await inbox.locator('[data-review]').nth(1).waitFor();
  assert.equal(await inbox.locator('[data-review]').count(), 2);
  assert.equal(await page.getByText(/Last synced/).count(), 0);
  assert.equal(await rows.count(), 6);
  assert.equal(await rows.filter({ hasText: current.title }).count(), 1);
  assert.equal(await rows.filter({ hasText: laterDay.title }).count(), 0);
  assert.equal(await rows.filter({ hasText: earlier.title }).count(), 0);
  assert.equal(await meetings.getByText('7:30 AM', { exact: true }).count(), 1);
  assert.equal(await meetings.getByRole('button', { name: 'It happened', exact: true }).count(), 0);
  // The header's title opens the tile's Focus Window and its one Calendar link opens today's day view.
  assert.equal(await meetings.locator('.home-tile-title-btn').count(), 1);
  assert.match(await meetings.getByRole('link', { name: /Calendar/ }).getAttribute('href'), /^\/calendar\?view=day&d=\d{4}-\d{2}-\d{2}$/);
  assert.equal(await page.locator('#appToday').isVisible(), false);
  assert.equal(await page.locator('.app-shell-search').count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Search and quick switcher' }).isVisible(), true);
  assert.equal(await page.locator('.app-layout-status').count(), 0);
  assert.equal(await page.getByRole('heading', { name: 'Home', exact: true }).count(), 0);
  assert.ok(await page.getByRole('heading', { name: /Tuesday, Nov 3/ }).isVisible());
  assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
  if (process.env.HOME_MEETING_SCREENSHOTS) {
    await mkdir(process.env.HOME_MEETING_SCREENSHOTS, { recursive: true });
    if (width === 390) await page.setViewportSize({ width, height: 1400 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({ path: join(process.env.HOME_MEETING_SCREENSHOTS, `home-meetings-${width}-${theme}.png`), fullPage: true });
    if (width === 390) await page.setViewportSize({ width, height: 760 });
  }
  await rows.filter({ hasText: current.title }).press('Enter');
  await meetings.getByText('Pat Example', { exact: true }).waitFor();
  assert.equal(await meetings.getByRole('link', { name: 'Open deal' }).getAttribute('href'), current.open_url);
  const review = inbox.locator(`[data-review="${completed.key}"]`);
  await review.getByRole('button', { name: `Confirm ${current.title}` }).press('Enter');
  const choose = review.getByRole('combobox', { name: 'Deal', exact: true });
  await choose.selectOption(deal.id);
  await choose.focus();
  const focusedPicker = await choose.elementHandle();
  meetingError = true;
  await refreshOnReturn(page);
  await page.getByText('Meetings unavailable.', { exact: true }).waitFor();
  assert.equal(await choose.inputValue(), deal.id);
  assert.equal(await choose.evaluate(node => node === document.activeElement), true);
  assert.equal(await focusedPicker.evaluate(node => node === document.activeElement), true);
  await review.getByRole('button', { name: 'It happened', exact: true }).click();
  await page.getByText('Meeting logged on Example Dental.', { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].calendar_review_key, completed.key);
  assert.deepEqual(writes[0].about, [{ deal_id: deal.id }]);

  const earlierReview = inbox.locator(`[data-review="${earlier.key}"]`);
  await earlierReview.getByRole('heading', { name: /Yesterday’s site visit/ }).waitFor();
  await earlierReview.getByRole('button', { name: /Confirm Yesterday’s site visit/ }).press('Enter');
  await earlierReview.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await earlierReview.waitFor({ state: 'detached' });
  meetingError = false;
  items = [laterDay];
  await refreshOnReturn(page);
  await page.getByText('Meetings unavailable.', { exact: true }).waitFor({ state: 'detached' });
  await meetings.getByRole('heading', { name: "Today's Schedule 1" }).waitFor();
  await rows.filter({ hasText: current.title }).waitFor();
  assert.equal(await rows.filter({ hasText: laterDay.title }).count(), 0);
  assert.equal(await inbox.locator('[data-review]').count(), 0, 'the answered and dismissed reviews leave the queue');
});

async function homeDropFixture(t, width, { items, invalidDrop = false, theme, path = '/' } = {}) {
  const { page, open } = await scenario(t, { root: join(outDir, 'site'), now: NOW, page: { viewport: { width, height: 900 } } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(theme => localStorage.setItem('doctorcre.visual-preferences', JSON.stringify({ theme, walkthroughSeen: { joe: true } })), theme);
  await page.route('**/auth/session', route => route.fulfill({ json: { actor: { slug: 'joe' }, csrf_token: 'synthetic' } }));
  const state = { items: items.map(card => ({ ...card })) };
  const writes = [];
  const env = {
    APP_ENV: 'production',
    PARTNER_APP: { fetch: async request => {
      const path = new URL(request.url).pathname;
      if (path === '/api/engine/home/inbox') return Response.json({
        ok: true, schema_version: 'home-inbox.v5', truncated: false, limit: 1000, working_collapsed: true,
        home_proposal_drop: true, home_mark_drop: true, items: state.items,
      });
      assert.equal(request.method, 'POST');
      const body = await request.json();
      writes.push({ path, body });
      if (path === '/api/engine/home/marks') {
        if (state.unanswered) return new Response('', { status: 503 });
        if (invalidDrop || (body.action === 'drop' && !/^(capture_post_call_action|notification):/.test(body.item_id)))
          return Response.json({ error: 'invalid_field_value', fields: ['action'] }, { status: 400 });
        if (body.action === 'drop') {
          state.items = state.items.filter(item => item.item_id !== body.item_id);
          return Response.json({ ok: true, item_id: body.item_id });
        }
        const card = state.items.find(item => item.item_id === body.item_id);
        const snoozed = body.action === 'snooze';
        Object.assign(card, { base_version: `${card.base_version}+`, disposition: snoozed ? 'snoozed' : 'inbox',
          section: snoozed ? 'snoozed' : 'inbox', snoozed_until: snoozed ? body.until : null, waiting_reason: snoozed ? 'Snoozed' : null });
        return Response.json({ ok: true, item_id: body.item_id, base_version: card.base_version,
          previous: { disposition: snoozed ? null : 'snoozed', snoozed_until: null } });
      }
      const proposal = path.match(/^\/api\/engine\/proposals\/([^/]+)\/decision$/);
      if (proposal) {
        const [, proposalId] = proposal;
        state.items = state.items.filter(item =>
          item.item_id !== `suggestion:${proposalId}` && !item.suggestions?.some(entry => entry.id === proposalId));
        return Response.json({ proposal_id: proposalId, status: 'dismissed', decided_at: NOW.toISOString(), created: {} });
      }
      const draft = path.match(/^\/api\/engine\/reply-drafts\/([^/]+)\/dismissal$/);
      if (draft) {
        const [, draftId] = draft;
        const card = state.items.find(item => item.reply_draft_id === draftId);
        if (!card || card.reply_draft_status !== 'pending')
          return Response.json({ error: 'draft_changed', version: Number(card?.source_version ?? 1) }, { status: 409 });
        state.items = state.items.filter(item => item.reply_draft_id !== draftId);
        return Response.json({ draft_id: draftId, version: body.version + 1, status: 'dismissed' });
      }
      assert.fail(`Unexpected engine write: ${path}`);
    } },
  };
  await page.route('**/mcp', async route => {
    const request = route.request();
    const response = await worker.fetch(new Request(request.url(), { method: request.method(), headers: request.headers(), body: request.postData() }), env);
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
  });
  await page.route('**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6', route => route.fulfill({ json: dashboardOf(state.items) }));
  await page.route(url => url.pathname === '/' && url.searchParams.get('mode') === 'live', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('<html ', '<html data-home-today-from-engine ') });
  });
  await page.clock.install({ time: NOW });
  await open(`${path}?mode=live`);
  const rows = items.map(card => page.locator(`[data-inbox-row="${card.item_id}"]`));
  for (const row of rows) await row.waitFor();
  const dialog = page.getByRole('dialog', { name: 'Drop with a reason' });
  const confirm = async (reason) => {
    await dialog.getByRole('textbox', { name: 'Reason for dropping' }).fill(reason);
    await dialog.getByRole('button', { name: 'Drop', exact: true }).click();
  };
  return { page, state, rows, writes, dialog, confirm, confirmation: page.locator('.toast[role="status"]'), alert: page.locator('.inbox-notice[role="alert"]') };
}

const dropCard = (number, fields) => ({
  source_id: id(number), source_version: '2', source_state: 'needs_attention',
  base_version: `2:${number}:inbox`, activity_at: '2026-11-02T12:00:00.000Z', completed_at: null, due_on: null,
  hold_until: null, snoozed_until: null, disposition: 'inbox', section: 'inbox', unseen: false,
  context_label: 'Example Dental', open_url: null, deal_id: null, action_id: null, action_version: null,
  merged_source_ids: [id(number)], waiting_version: 0, waiting_on: null, source_activity: null, ...fields,
});

// On Home a suggestion or reply draft is dropped from its loaded review; the card route stays on the Inbox page.
for (const [label, card, expectedPath, expectedBody, path = '/'] of [
  [
    'follow-up',
    dropCard(70, { item_id: `capture_post_call_action:${id(70)}`, source_type: 'capture_post_call_action',
      kind_label: 'Call follow-up', title: 'Call back the sample landlord', action_id: id(70), action_version: 2 }),
    '/api/engine/home/marks',
    (body) => ({ item_id: `capture_post_call_action:${id(70)}`, base_version: '2:70:inbox', action: 'drop', reason: 'Already handled.', idempotency_key: body.idempotency_key }),
  ],
  [
    'notification',
    dropCard(71, { item_id: `notification:${id(71)}`, source_type: 'notification', kind_label: 'Update', title: 'Checklist reminder for Example Dental' }),
    '/api/engine/home/marks',
    (body) => ({ item_id: `notification:${id(71)}`, base_version: '2:71:inbox', action: 'drop', reason: 'Already handled.', idempotency_key: body.idempotency_key }),
  ],
  [
    'suggestion',
    dropCard(72, { item_id: `suggestion:${id(72)}`, source_type: 'email_proposal', kind_label: 'Suggestion', title: 'Review the sample email' }),
    `/api/engine/proposals/${id(72)}/decision`,
    (body) => ({ decision: 'dismiss', reason: 'Already handled.', idempotency_key: body.idempotency_key }),
    '/inbox',
  ],
  [
    'reply draft',
    dropCard(73, { item_id: `reply_draft:${id(73)}`, source_type: 'email_proposal', kind_label: 'Reply draft',
      title: 'Reply to the sample landlord', reply_draft_id: id(73), reply_draft_status: 'pending' }),
    `/api/engine/reply-drafts/${id(73)}/dismissal`,
    (body) => ({ version: 2, reason: 'Already handled.', idempotency_key: body.idempotency_key }),
    '/inbox',
  ],
]) for (const width of [390, 1440]) test(`${path === '/' ? 'Home' : 'Inbox'} drops a ${label} card through its engine route with a trimmed reason at ${width}px`, async t => {
  const { page, rows: [row], writes, dialog, confirm, confirmation } = await homeDropFixture(t, width, { items: [card], path });
  const buttons = await row.getByRole('button').allTextContents();
  assert.equal(buttons[buttons.indexOf('Snooze') + 1], 'Drop', buttons.join(', '));
  const drop = row.getByRole('button', { name: 'Drop', exact: true });
  await row.hover();
  await drop.click();
  const submit = dialog.getByRole('button', { name: 'Drop', exact: true });
  assert.equal(await submit.isDisabled(), true);
  await dialog.getByRole('textbox', { name: 'Reason for dropping' }).fill('   ');
  assert.equal(await submit.isDisabled(), true);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.equal(writes.length, 0);
  assert.equal(await drop.evaluate(node => node === document.activeElement), true);
  await drop.click();
  await confirm('  Already handled.  ');
  await row.waitFor({ state: 'detached' });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, expectedPath);
  assert.deepEqual(writes[0].body, expectedBody(writes[0].body));
  assert.ok(writes[0].body.idempotency_key);
  await confirmation.getByText(`Dropped: ${card.title}.`, { exact: true }).waitFor();
  assert.equal(await confirmation.getByRole('button').count(), 0, 'a drop has no reverse route, so no Undo');
  assert.equal(await page.getByRole('button', { name: 'Undo', exact: true }).count(), 0);
});

for (const width of [390, 1440]) test(`Home hides Drop on Tour feedback, Fact review, and failed reply drafts at ${width}px`, async t => {
  const items = [
    dropCard(74, { item_id: `notification:${id(74)}`, source_type: 'notification', kind: 'tour_feedback', kind_label: 'Tour feedback', title: 'Tour feedback on Cedar Suite' }),
    dropCard(75, { item_id: `notification:${id(75)}`, source_type: 'notification', kind_label: 'Fact review', title: 'Lease fact on Cedar Suite' }),
    dropCard(76, { item_id: `reply_draft:${id(76)}`, source_type: 'email_proposal', kind_label: 'Reply draft',
      title: 'Failed reply to the sample landlord', source_state: 'failed', reply_draft_id: id(76), reply_draft_status: 'failed' }),
  ];
  const { rows } = await homeDropFixture(t, width, { items });
  for (const row of rows) {
    await row.getByRole('button', { name: 'Snooze', exact: true }).waitFor();
    assert.equal(await row.getByRole('button', { name: 'Drop', exact: true }).count(), 0);
  }
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test(`Home confirms a snooze at the bottom with Undo at ${width}px in ${theme}`, async t => {
  const card = dropCard(78, { item_id: `notification:${id(78)}`, source_type: 'notification', kind_label: 'Update', title: 'Sample reminder to snooze' });
  const { page, rows: [row], writes } = await homeDropFixture(t, width, { items: [card], theme });
  await row.hover();
  await row.getByRole('button', { name: 'Snooze', exact: true }).click();
  await page.getByRole('dialog', { name: 'Snooze cards' }).getByRole('button', { name: /^Tomorrow/ }).click();
  const toast = page.getByRole('status').filter({ hasText: snoozedToast('Sample reminder to snooze') });
  await toast.waitFor();
  assert.equal(await toast.getAttribute('aria-atomic'), 'true');
  const box = await toast.boundingBox();
  assert.ok(box.y > 900 / 2 && box.y + box.height <= 900, 'the confirmation sits at the bottom of the screen');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const colors = await toast.evaluate(node => [getComputedStyle(node).color, getComputedStyle(node).backgroundColor]);
  assert.notEqual(colors[0], colors[1], 'the message is readable on its own background');
  await mkdir('test-artifacts/save-confirmation', { recursive: true });
  await page.screenshot({ path: `test-artifacts/save-confirmation/home-${width}-${theme}.png` });
  await toast.getByRole('button', { name: 'Undo', exact: true }).click();
  const undone = page.getByRole('status').filter({ hasText: 'Undone.' });
  await undone.waitFor();
  assert.deepEqual(writes.map(write => write.body.action), ['snooze', 'unsnooze']);
  assert.equal(await undone.getByRole('button').count(), 0, 'an undo is not itself offered for undo');
  await row.getByRole('button', { name: 'Snooze', exact: true }).waitFor();
  await page.clock.runFor(5_000);
  await undone.waitFor({ state: 'detached' });
});

for (const width of [390, 1440]) test(`An Inbox row snoozes and drops without opening, with no Review button, at ${width}px`, async t => {
  const cards = [82, 83].map(n => dropCard(n, { item_id: `notification:${id(n)}`, source_type: 'notification', kind_label: 'Update', title: `Sample update ${n}` }));
  const { page, rows: [first, second], writes, confirm } = await homeDropFixture(t, width, { items: cards });
  const inbox = page.getByRole('region', { name: /^(Email|Your Moves)$/ });
  assert.equal(await inbox.getByRole('button', { name: 'Review', exact: true }).count(), 0);
  await first.hover();
  await first.getByRole('button', { name: 'Drop', exact: true }).click();
  await confirm('Already handled.');
  await first.waitFor({ state: 'detached' });
  await second.hover();
  await second.getByRole('button', { name: 'Snooze', exact: true }).click();
  await page.getByRole('dialog', { name: 'Snooze cards' }).getByRole('button', { name: /^Next week/ }).click();
  await page.getByRole('status').filter({ hasText: snoozedToast('Sample update 83') }).waitFor();
  assert.equal(await page.getByRole('region', { name: /^Details for/ }).count(), 0, 'neither row opened');
  assert.deepEqual(writes.map(write => write.body.action), ['drop', 'snooze']);
  assert.equal(writes[1].body.until, '2026-11-09T14:00:00.000Z', 'Next week is Monday 8:00 AM Central');
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) test(`Snooze's calendar picks a later month's day at 8:00 AM Central at ${width}px in ${theme}`, async t => {
  const card = dropCard(84, { item_id: `notification:${id(84)}`, source_type: 'notification', kind_label: 'Update', title: 'Sample update to schedule' });
  const { page, rows: [row], writes } = await homeDropFixture(t, width, { items: [card], theme });
  await row.hover();
  await row.getByRole('button', { name: 'Snooze', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Snooze cards' });
  const calendar = dialog.getByRole('region', { name: 'Pick a date' });
  assert.deepEqual(await dialog.getByRole('button', { name: /^(Tomorrow|Next week|1 hour)/ }).allTextContents(), ['TomorrowWed, Nov 4', 'Next weekMon, Nov 9']);
  await calendar.getByRole('heading', { name: 'November 2026' }).waitFor();
  assert.equal(await calendar.getByRole('button', { name: 'Previous month' }).isDisabled(), true);
  assert.equal(await calendar.getByRole('button', { name: 'Monday, November 2, 2026' }).isDisabled(), true, 'a past day');
  assert.equal(await calendar.getByRole('button', { name: 'Tuesday, November 3, 2026' }).isDisabled(), true, "today, after 8:00 AM");
  assert.equal(await calendar.getByRole('button', { name: 'Tuesday, November 3, 2026' }).evaluate(node => getComputedStyle(node).fontWeight), '400', 'a disabled today is not bold');
  assert.equal(await calendar.getByRole('button', { name: 'Wednesday, November 4, 2026' }).isDisabled(), false);
  const day = calendar.getByRole('button', { name: 'Tuesday, December 1, 2026' });
  await calendar.getByRole('button', { name: 'Next month' }).click();
  await calendar.getByRole('heading', { name: 'December 2026' }).waitFor();
  const ring = () => day.evaluate(node => getComputedStyle(node).borderColor);
  assert.equal(await ring(), 'rgba(0, 0, 0, 0)');
  await day.hover();
  assert.notEqual(await ring(), 'rgba(0, 0, 0, 0)', 'hovering draws a circle');
  assert.equal(await day.evaluate(node => getComputedStyle(node).borderRadius), '999px');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await mkdir('test-artifacts/snooze-calendar', { recursive: true });
  await page.screenshot({ path: `test-artifacts/snooze-calendar/home-${width}-${theme}.png` });
  await calendar.getByRole('button', { name: 'Previous month' }).click();
  await calendar.getByRole('heading', { name: 'November 2026' }).waitFor();
  await calendar.getByRole('button', { name: 'Next month' }).click();
  await day.click();
  await page.getByRole('status').filter({ hasText: 'Snoozed until Tue, Dec 1: Sample update to schedule.' }).waitFor();
  assert.deepEqual(writes.map(write => [write.body.action, write.body.until]), [['snooze', '2026-12-01T14:00:00.000Z']]);
});

for (const width of [1280, 1440]) for (const theme of ['light', 'dark']) test(`a long Email title never sits under Snooze and Drop on hover at ${width}px in ${theme}`, async t => {
  const title = 'Reply to the broker about the revised lease terms and confirm the tour times for the second building before Friday so the client can decide';
  // Email rows keep their own space for Snooze and Drop; Your Moves overlays them on the row's end.
  const card = dropCard(85, { item_id: `notification:${id(85)}`, source_type: 'notification', kind_label: 'Reply draft', title });
  const { page, rows: [row] } = await homeDropFixture(t, width, { items: [card], theme });
  await row.hover();
  const overlap = await row.evaluate(node => {
    const copy = node.querySelector('.inbox-copy').getBoundingClientRect();
    const actions = node.querySelector('.inbox-actions').getBoundingClientRect();
    return copy.right - actions.left;
  });
  assert.ok(overlap <= 0, `the title ends ${overlap}px past where the actions begin`);
  await mkdir('test-artifacts/snooze-calendar', { recursive: true });
  await page.screenshot({ path: `test-artifacts/snooze-calendar/long-row-${width}-${theme}.png` });
});

test('Home keeps the bottom Undo unusable while a later save is unresolved', async t => {
  const cards = [80, 81].map(n => dropCard(n, { item_id: `notification:${id(n)}`, source_type: 'notification', kind_label: 'Update', title: `Sample reminder ${n}` }));
  const { page, state, rows: [first, second], writes } = await homeDropFixture(t, 1440, { items: cards });
  const snooze = async row => {
    await row.hover();
    await row.getByRole('button', { name: 'Snooze', exact: true }).click();
    await page.getByRole('dialog', { name: 'Snooze cards' }).getByRole('button', { name: /^Tomorrow/ }).click();
  };
  await snooze(first);
  const undo = page.locator('.toast').getByRole('button', { name: 'Undo', exact: true });
  await undo.waitFor();
  state.unanswered = true;
  await snooze(second);
  await page.getByText(/Result uncertain/).waitFor();
  assert.equal(await undo.isDisabled(), true, 'Undo waits while the later save is unresolved');
  state.unanswered = false;
  await page.getByRole('button', { name: 'Retry same request', exact: true }).click();
  await page.getByRole('status').filter({ hasText: snoozedToast('Sample reminder 81') }).waitFor();
  assert.deepEqual(writes.map(write => [write.body.action, write.body.item_id]),
    [['snooze', cards[0].item_id], ['snooze', cards[1].item_id], ['snooze', cards[1].item_id]]);
});

for (const width of [390, 1440]) test(`Home alerts and keeps a card when the engine refuses Drop with 400 invalid_field_value at ${width}px`, async t => {
  const card = dropCard(77, { item_id: `notification:${id(77)}`, source_type: 'notification', kind_label: 'Update', title: 'Reminder the server refuses to drop' });
  const { page, rows: [row], writes, confirm, alert } = await homeDropFixture(t, width, { items: [card], invalidDrop: true });
  await row.hover();
  await row.getByRole('button', { name: 'Drop', exact: true }).click();
  await confirm('Already handled.');
  await alert.getByText("This card can't be dropped. Nothing was saved.", { exact: true }).waitFor();
  await page.clock.fastForward(5000);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, '/api/engine/home/marks');
  assert.equal(await row.isVisible(), true);
  assert.equal(await page.getByRole('button', { name: 'Retry same request' }).count(), 0);
  const title = row.locator(':is(h3 a, h3[tabindex])');
  await page.waitForFunction(node => node === document.activeElement, await title.elementHandle());
});

});
