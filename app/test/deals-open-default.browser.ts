import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { WebSocketRoute } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { chromium } from "./browser-harness.ts";

const openDeal = {
  id: "00000000-0000-4000-8000-00000000f101",
  name: "Example Open Dental Lease",
  owner: "joe",
  phase: "negotiation",
  operating_state: "active",
  seen: 5,
  open_actions: [],
};
const wonJoe = {
  id: "00000000-0000-4000-8000-00000000f201",
  name: "Example Closed Joe Office",
  owner: "joe",
  phase: "closed",
  outcome: "won",
  closed_on: "2026-11-22",
  operating_state: "active",
  seen: 6,
};
const wonDell = {
  id: "00000000-0000-4000-8000-00000000f202",
  name: "Example Closed Dell Clinic",
  owner: "dell",
  phase: "invoiced",
  outcome: "won",
  closed_on: "2026-11-26",
  invoiced_on: "2026-11-26",
  operating_state: "active",
  seen: 7,
};
const lostJoe = {
  id: "00000000-0000-4000-8000-00000000f301",
  name: "Example Lost Ortho Deal",
  owner: "joe",
  phase: "dead",
  outcome: "lost",
  closed_on: "2026-10-15",
  lost_reason: "Example client paused",
  operating_state: "active",
  seen: 8,
};

let assets: ReturnType<typeof appAssetSnapshot> | undefined;

async function openBoardFixture(t: TestContext) {
  assets ??= appAssetSnapshot();
  const requests: { workspace: string | null; include: string | null }[] = [];
  const state: {
    openDeals: (typeof openDeal)[];
    closedDeals: (typeof wonJoe | typeof wonDell)[];
    lostDeals: (typeof lostJoe)[];
    failInclude: string | null;
  } = {
    openDeals: [openDeal],
    closedDeals: [wonJoe, wonDell],
    lostDeals: [lostJoe],
    failInclude: null,
  };
  const server = await startWorkerFixture({
    assets: await assets,
    env: {
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const url = new URL(request.url);
          if (url.pathname === "/auth/session")
            return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-joe" });
          if (url.pathname === "/api/engine/deals") {
            const workspace = url.searchParams.get("workspace");
            const include = url.searchParams.get("include");
            requests.push({ workspace, include });
            if (state.failInclude && include === state.failInclude) {
              return Response.json({ error: "database_unavailable" }, { status: 503 });
            }
            const byOwner: Record<string, number> = {};
            for (const deal of state.closedDeals) {
              byOwner[deal.owner] = (byOwner[deal.owner] ?? 0) + 1;
            }
            if (include === "closed") {
              return Response.json({
                schema_version: "local-deals-board.v2",
                actor: "joe",
                deals: [],
                closed_deals: state.closedDeals,
                accounts: [],
                open_session: null,
              });
            }
            if (include === "lost") {
              return Response.json({
                schema_version: "local-deals-board.v2",
                actor: "joe",
                deals: [],
                lost_deals: state.lostDeals,
                accounts: [],
                open_session: null,
              });
            }
            if (include === "all") {
              return Response.json({
                schema_version: "local-deals-board.v2",
                actor: "joe",
                deals: state.openDeals,
                closed_deals: state.closedDeals,
                lost_deals: state.lostDeals,
                accounts: [],
                open_session: null,
              });
            }
            return Response.json({
              schema_version: "local-deals-board.v2",
              actor: "joe",
              deals: state.openDeals,
              closed_counts: { all: state.closedDeals.length, by_owner: byOwner },
              accounts: [],
              open_session: null,
            });
          }
          if (url.pathname === "/api/engine/prospects") return Response.json({ count: 0, prospects: [] });
          if (url.pathname === "/api/engine/find") {
            const query = (url.searchParams.get("query") ?? "").trim().toLowerCase();
            const allDeals = [...state.openDeals, ...state.closedDeals, ...state.lostDeals];
            const deals = query
              ? allDeals
                  .filter((deal) => deal.name.toLowerCase().includes(query))
                  .map((deal) => ({ id: deal.id, name: deal.name, phase: deal.phase, owner: deal.owner }))
              : [];
            return Response.json({ schema_version: "search.v1", deals, parties: [], files: [], emails: [] });
          }
          if (url.pathname === "/api/engine/relationships") return Response.json({ nodes: [], edges: [] });
          if (url.pathname === "/api/engine/home/inbox") return Response.json({ items: [], truncated: false });
          return Response.json({});
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  t.after(() => assert.deepEqual(pageErrors, []));
  await page.addInitScript(() => {
    if (location.protocol === "about:") return;
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ walkthroughSeen: { joe: true, dell: true } }),
    );
  });
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, (socket) => {
    sockets.push(socket);
  });
  return {
    page,
    requests,
    state,
    origin: server.origin,
    async notice() {
      await expect.poll(() => sockets.length).toBeGreaterThan(0);
      const socket = sockets.at(-1);
      socket?.send(JSON.stringify({ type: "hello", epoch: "synthetic", seq: 0 }));
      socket?.send(JSON.stringify({ type: "notice", topic: "deal", id: wonJoe.id, seq: 1, version: 2 }));
    },
  };
}

test("Deals loads open deals only by default, shows closed counts, and fetches closed and lost cohorts on demand without double-fetching", async (t) => {
  const fixture = await openBoardFixture(t);
  await fixture.page.goto(`${fixture.origin}/deals?mode=live`);
  await expect(fixture.page.getByRole("button", { name: openDeal.name, exact: true })).toBeVisible();
  assert.deepEqual(fixture.requests, [{ workspace: "team", include: null }]);

  await fixture.page.getByRole("button", { name: "Display options" }).click();
  await expect(fixture.page.getByRole("checkbox", { name: "Closed · 2" })).toBeVisible();
  assert.equal(fixture.requests.length, 1, "showing Closed · 2 uses closed_counts without fetching closed deals");

  await fixture.page.getByRole("button", { name: "Closed deals", exact: true }).click();
  const archive = fixture.page.locator("#closedDealsView");
  await expect(archive.getByText(wonJoe.name, { exact: true })).toBeVisible();
  await expect(archive.getByText(wonDell.name, { exact: true })).toBeVisible();
  assert.deepEqual(
    fixture.requests.filter((r) => r.include === "closed"),
    [{ workspace: "team", include: "closed" }],
    "opening Closed deals fetches include=closed once",
  );

  await fixture.page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(fixture.page.getByRole("button", { name: openDeal.name, exact: true })).toBeVisible();
  await fixture.page.getByRole("button", { name: "Display options" }).click();
  await fixture.page.getByRole("button", { name: "Closed deals", exact: true }).click();
  await expect(archive.getByText(wonJoe.name, { exact: true })).toBeVisible();
  assert.equal(
    fixture.requests.filter((r) => r.include === "closed").length,
    1,
    "reopening Closed deals uses the cached cohort without double-fetching",
  );

  await fixture.page.getByRole("button", { name: "Display options" }).click();
  await fixture.page.getByRole("button", { name: "Lost deals", exact: true }).click();
  await expect(archive.getByText(lostJoe.name, { exact: true })).toBeVisible();
  assert.deepEqual(
    fixture.requests.filter((r) => r.include === "lost"),
    [{ workspace: "team", include: "lost" }],
    "opening Lost deals fetches include=lost once",
  );

  await fixture.page.getByRole("button", { name: "Board", exact: true }).click();
  await fixture.page.getByRole("button", { name: "Display options" }).click();
  await fixture.page.getByRole("button", { name: "Lost deals", exact: true }).click();
  await expect(archive.getByText(lostJoe.name, { exact: true })).toBeVisible();
  assert.equal(
    fixture.requests.filter((r) => r.include === "lost").length,
    1,
    "reopening Lost deals uses the cached cohort without double-fetching",
  );
});

test("Board Closed lane, List Closed fold, Retry on failure, live notice refresh, and Quick Switcher all work cleanly", async (t) => {
  const fixture = await openBoardFixture(t);
  await fixture.page.goto(`${fixture.origin}/deals?mode=live`);
  await expect(fixture.page.getByRole("button", { name: openDeal.name, exact: true })).toBeVisible();

  await fixture.page.getByRole("button", { name: "List", exact: true }).click();
  const closedListGroup = fixture.page.locator('.deal-list-phase[data-column="closed"]');
  const listToggle = closedListGroup.getByRole("button", { name: "Closed 2", exact: true });
  await expect(listToggle).toHaveAttribute("aria-expanded", "false");
  assert.equal(
    fixture.requests.filter((r) => r.include === "closed").length,
    0,
    "List view renders folded Closed 2 from closed_counts without fetching closed deals",
  );

  await listToggle.click();
  await expect(listToggle).toHaveAttribute("aria-expanded", "true");
  await expect(closedListGroup.getByRole("button", { name: wonJoe.name, exact: true })).toBeVisible();
  assert.equal(
    fixture.requests.filter((r) => r.include === "closed").length,
    1,
    "expanding List Closed fetches include=closed once",
  );

  fixture.state.closedDeals = [
    ...fixture.state.closedDeals,
    {
      ...wonJoe,
      id: "00000000-0000-4000-8000-00000000f203",
      name: "Example Newly Closed Deal",
      closed_on: "2026-11-30",
    },
  ];
  await fixture.notice();
  await expect(closedListGroup.getByRole("button", { name: "Example Newly Closed Deal", exact: true })).toBeVisible();
  assert.equal(
    fixture.requests.filter((r) => r.include === "closed").length,
    2,
    "a live notice refreshes the visible closed cohort cleanly",
  );

  fixture.state.failInclude = "lost";
  await fixture.page.getByRole("button", { name: "Display options" }).click();
  await fixture.page.getByRole("button", { name: "Lost deals", exact: true }).click();
  await expect(fixture.page.getByText("Could not load lost deals.", { exact: true })).toBeVisible();
  const retry = fixture.page.locator("#retryHistory");
  await expect(retry).toBeVisible();
  fixture.state.failInclude = null;
  await retry.click();
  await expect(fixture.page.locator("#closedDealsView").getByText(lostJoe.name, { exact: true })).toBeVisible();

  await fixture.page.getByRole("button", { name: /Search and quick switcher/ }).click();
  const switcher = fixture.page.locator("[data-quick-switcher]");
  await expect(switcher).toBeVisible();
  await switcher.getByRole("combobox", { name: "Jump to" }).fill("Example Lost Ortho");
  await expect(switcher.getByRole("option", { name: /Example Lost Ortho Deal/ })).toBeVisible();
  assert.equal(
    fixture.requests.filter((r) => r.include === "all").length,
    0,
    "Quick Switcher uses /api/engine/find instead of fetching include=all",
  );
});
