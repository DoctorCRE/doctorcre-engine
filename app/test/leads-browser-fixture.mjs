import { fileURLToPath } from 'node:url';
import { appAssetSnapshot } from '../scripts/fixture-app-assets.mjs';
import { handleDoctorcreRequest } from '../src/worker.js';
import { workspace, detail, emptyQuietFollowUps } from './leads-workspace-fixture.mjs';
import { FixtureHtmlRewriter } from './fixtures/worker-html.ts';

Object.defineProperty(globalThis, 'HTMLRewriter', { configurable: true, value: FixtureHtmlRewriter });

let assetSnapshot;

// Owner is a segmented control on the band; market, specialty, stage and contact evidence wait in the Filter panel.
export async function chooseFilter(page, filter, value) {
  if (filter === 'owner') return page.locator(`#ownerScope [data-owner="${value}"]`).click();
  const select = page.locator(`#${filter}Filter`);
  const panel = page.locator('#leadFilterPanel');
  if (!(await panel.evaluate(node => node.matches(':popover-open')))) await page.locator('#leadFilter').click();
  await select.selectOption(value);
  await panel.evaluate(node => node.hidePopover());
}

export async function routeLeads(page, {
  getBoard = workspace,
  getGroupedBoard,
  leadCounts,
  getQuiet = emptyQuietFollowUps,
  getReasons = () => ({ ok: true, contract: 'practice-origination.v1', cards: [], coverage: [], next_cursor: null, outreach_started: false }),
  getDetail = row => detail(row),
  actor = 'example-partner',
  engineSignIn = false,
  saveLead,
  onRead = () => {},
  onWrite = () => {},
} = {}) {
  async function readBoard(args) {
    onRead();
    const board = await (args.group && getGroupedBoard ? getGroupedBoard(args.group) : getBoard());
    if (!args.lead_id) return board;
    if (args.correspondence_cursor) args.correspondence_cursor = JSON.parse(args.correspondence_cursor);
    return { ...board, detail: await getDetail(board.leads.find(row => row.id === args.lead_id), args) };
  }

  const snapshot = await (assetSnapshot ||= appAssetSnapshot(undefined, fileURLToPath(new URL('../', import.meta.url))));
  await page.route('**/*', async route => {
    const incoming = route.request();
    const url = new URL(incoming.url());
    if (url.origin !== 'http://localhost') return route.abort();

    const env = {
      APP_ENV: 'fixture',
      ...(engineSignIn && { PARTNER_SIGN_IN: 'engine' }),
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: 'true',
      PARTNER_APP: {
        async fetch(request) {
          const { pathname, searchParams } = new URL(request.url);
          if (pathname === '/auth/session')
            return Response.json({ actor: { slug: actor }, csrf_token: 'synthetic-test-token' });
          if (pathname === '/api/engine/leads/counts' && leadCounts) return Response.json(leadCounts);
          if (pathname === '/api/engine/leads') return Response.json(await readBoard(Object.fromEntries(searchParams)));
          if (pathname === '/api/engine/quiet-follow-ups') return Response.json(await getQuiet());
          if (pathname === '/api/engine/reasons-to-reach-out')
            return Response.json(await getReasons(Object.fromEntries(searchParams)));
          const change = /^\/api\/engine\/leads\/([^/]+)\/changes$/.exec(pathname);
          if (change && request.method === 'POST') {
            const body = await request.json();
            if (incoming.method() === 'POST' && url.pathname === '/mcp') onWrite(incoming.postDataJSON().params);
            return saveLead ? saveLead(change[1], body) : Response.json({ ok: true });
          }
          if (pathname === '/api/engine/deals') return Response.json({ actor, deals: [] });
          if (pathname === '/api/engine/marketing/inquiries') return Response.json({ inquiries: [] });
          return new Response(null, { status: 404 });
        },
      },
      ASSETS: {
        async fetch(request) {
          const asset = snapshot.get(new URL(request.url).pathname);
          return asset ? new Response(asset.body, {
            status: asset.status || 200,
            headers: { ...asset.headers, 'content-type': asset.contentType || 'application/octet-stream' },
          }) : new Response(null, { status: 404 });
        },
      },
    };
    const body = incoming.postData();
    const response = await handleDoctorcreRequest(new Request(incoming.url(), {
      method: incoming.method(), headers: incoming.headers(), ...(body === null ? {} : { body }),
    }), env);
    return route.fulfill({
      status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()),
    });
  });
}
