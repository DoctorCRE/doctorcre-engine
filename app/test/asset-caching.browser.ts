import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.ts";

const dealId = "00000000-0000-4000-8000-00000000c301";
const deal = {
  id: dealId,
  deal_id: dealId,
  name: "Example Dental Relocation",
  owner: "joe",
  phase: "negotiation",
  operating_state: "active",
  seen: 7,
  open_actions: [],
};
const PAGES = ["/", "/deals", "/inbox", "/clients", `/deals?deal=${dealId}`];
const ASSET = /\.(?:m?js|css|woff2)$/;

async function engine(request: Request) {
  const { pathname } = new URL(request.url);
  if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-joe" });
  if (pathname === "/api/engine/deals")
    return Response.json({
      schema_version: "local-deals-board.v2",
      actor: "joe",
      deals: [deal],
      closed_deals: [],
      lost_deals: [],
      accounts: [],
      next_deal_saves: false,
    });
  if (pathname === `/api/engine/deals/${dealId}`) return Response.json(deal);
  return Response.json({});
}

test("reloading Home, Deals, Inbox, Clients and a deal fetches no cached script, style or font", async (t) => {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: { fetch: engine },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // Playwright turns off the HTTP cache once any route is set, and the harness context routes every request.
  const harness = await browser.newContext();
  t.after(() => harness.close());
  const context = await (harness.browser() ?? assert.fail("no browser")).newContext({
    viewport: { width: 1440, height: 900 },
  });
  t.after(() => context.close());
  const page = await context.newPage();
  const assetsSince = (from: number) =>
    server.requests
      .slice(from)
      .filter(({ path }) => ASSET.test(path))
      .map(({ target }) => target);
  for (const path of PAGES) {
    const first = server.requests.length;
    await page.goto(server.origin + path, { waitUntil: "networkidle" });
    const unversioned = assetsSince(first).filter(
      (target) => !/\?v=[0-9a-f]{16}$|\/ui-shared-[A-Z0-9]{8}\./.test(target),
    );
    assert.deepEqual(unversioned, [], `${path} names every asset by its content`);
    const reload = server.requests.length;
    await page.reload({ waitUntil: "networkidle" });
    const used = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter((entry) => /\.(?:m?js|css|woff2)(?:\?|$)/.test(entry.name))
        .map((entry) => ({
          name: entry.name,
          transferred: entry instanceof PerformanceResourceTiming ? entry.transferSize : -1,
        })),
    );
    assert.ok(used.length > 10, `${path} uses ${used.length} scripts, styles and fonts`);
    assert.deepEqual(assetsSince(reload), [], `${path} reload reaches the server for no asset`);
    const settled = server.requests.length;
    await page.evaluate(() => import(String("/js/private-session.js")));
    assert.deepEqual(assetsSince(settled), [], `${path} a bare module URL reuses the page's instance`);
    assert.deepEqual(
      used.filter(({ transferred }) => transferred !== 0),
      [],
      `${path} reload transfers no asset`,
    );
  }
});
