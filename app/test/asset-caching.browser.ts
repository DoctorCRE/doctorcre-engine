import assert from "node:assert/strict";
import test from "node:test";
import type { Page, Request as PlaywrightRequest } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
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
const RECENTS_KEY = "doctorcre.quick-switcher.recents.v1";

// Under CPU load, Playwright's 500 ms networkidle can resolve while Home is still evaluating
// its bundle, before post-boot dynamic imports (ui-switcher-history, global-call-mode,
// today-meetings -> live-client -> status-model/conversations-model) finish caching.
function createSettleWaiter(page: Page, origin: string) {
  const inFlight = new Set<PlaywrightRequest>();
  let onIdle: (() => void) | null = null;
  const finish = (request: PlaywrightRequest) => {
    inFlight.delete(request);
    if (inFlight.size === 0) {
      const done = onIdle;
      onIdle = null;
      done?.();
    }
  };
  page.on("request", (request) => {
    if (request.url().startsWith(origin)) inFlight.add(request);
  });
  page.on("requestfinished", finish);
  page.on("requestfailed", finish);
  const drainInFlight = async () => {
    while (inFlight.size > 0) {
      await new Promise<void>((resolve) => {
        onIdle = resolve;
      });
    }
  };
  return async (path: string) => {
    const expectedRecent = path.includes("deal=") ? null : `page:${path}`;
    const requiredResource =
      path === "/"
        ? "/api/engine/calendar/meetings"
        : path === "/deals"
          ? "/data/board-seed.json"
          : path.includes("deal=")
            ? "/js/ui-switcher-history.generated.js"
            : null;
    await page.waitForFunction(
      ({ recentsKey, recent, isHome, resourcePath }) => {
        if (isHome && document.getElementById("homeRoot")?.dataset.homeReady !== "true") return false;
        if (document.getElementById("callModeAvailability")?.textContent !== "Not connected") return false;
        if (recent) {
          try {
            const recents: unknown = JSON.parse(sessionStorage.getItem(recentsKey) || "[]");
            const first = Array.isArray(recents) ? recents[0] : null;
            const firstId =
              typeof first === "string"
                ? first
                : typeof first === "object" && first !== null && "id" in first
                  ? first.id
                  : null;
            if (firstId !== recent) return false;
          } catch {
            return false;
          }
        }
        if (
          resourcePath &&
          !performance.getEntriesByType("resource").some((entry) => new URL(entry.name).pathname === resourcePath)
        ) {
          return false;
        }
        return true;
      },
      { recentsKey: RECENTS_KEY, recent: expectedRecent, isHome: path === "/", resourcePath: requiredResource },
    );
    await drainInFlight();
  };
}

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
  const waitForSettled = createSettleWaiter(page, server.origin);
  const assetsSince = (from: number) =>
    server.requests
      .slice(from)
      .filter(({ path }) => ASSET.test(path))
      .map(({ target }) => target);
  for (const path of PAGES) {
    const first = server.requests.length;
    await page.goto(server.origin + path, { waitUntil: "networkidle" });
    await waitForSettled(path);
    const unversioned = assetsSince(first).filter(
      (target) => !/\?v=[0-9a-f]{16}$|\/ui-shared-[A-Z0-9]{8}\./.test(target),
    );
    assert.deepEqual(unversioned, [], `${path} names every asset by its content`);
    await page.evaluate((key) => sessionStorage.removeItem(key), RECENTS_KEY);
    const reload = server.requests.length;
    await page.reload({ waitUntil: "networkidle" });
    await waitForSettled(path);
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
    await page.evaluate(() => import(String("/js/ui-private-session.generated.js")));
    assert.deepEqual(assetsSince(settled), [], `${path} a bare module URL reuses the page's instance`);
    assert.deepEqual(
      used.filter(({ transferred }) => transferred !== 0),
      [],
      `${path} reload transfers no asset`,
    );
  }
});
