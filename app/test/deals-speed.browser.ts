import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page, WebSocketRoute } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { routeContract } from "../src/ui/js/routes.ts";
import { chromium } from "./browser-harness.ts";

const dealId = "00000000-0000-4000-8000-00000000e301";
const otherDealId = "00000000-0000-4000-8000-00000000e302";
const joeDeal = "Example Dental Relocation";
const dellDeal = "Example Vision Expansion";
// Deal-pane code the board itself never runs.
const dealPaneScripts = [
  "/js/ui-deal-plan.generated.js",
  "/js/ui-deal-command-center.generated.js",
  "/js/ui-deal-activity.generated.js",
  "/js/ui-deal-client-portal.generated.js",
  "/js/ui-deal-overview-side.generated.js",
  "/js/ui-deal-suggestion-email.generated.js",
  "/js/ui-commission-installment.generated.js",
  "/js/ui-step-repeat.generated.js",
  "/js/ui-shared-notes.generated.js",
  "/js/ui-leads-workspace-app.generated.js",
  "/js/ui-deal-item-sheet.generated.js",
  "/js/ui-tour-day-store.generated.js",
];

type Gate = PromiseWithResolvers<void>;

async function openDeals(t: TestContext) {
  const data = {
    actor: "joe",
    csrf: "synthetic-joe",
    name: joeDeal,
    phase: "negotiation",
    signedIn: true,
    readOnly: false,
    release: "example-release",
    nextDealSaves: false,
  };
  const counts = { board: 0, writes: 0 };
  const gates: { board: Gate | null; write: Gate | null } = { board: null, write: null };
  const deal = () => ({
    id: data.actor === "joe" ? dealId : otherDealId,
    name: data.actor === "joe" ? data.name : dellDeal,
    owner: data.actor,
    phase: data.phase,
    operating_state: "active",
    seen: 7 + counts.writes,
    open_actions: [],
  });
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname } = new URL(request.url);
          if (!data.signedIn) return Response.json({ error: "authentication_required" }, { status: 401 });
          if (pathname === "/auth/signout" && request.method === "POST") {
            data.signedIn = false;
            return new Response(null, { status: 303, headers: { location: "/" } });
          }
          if (pathname === "/auth/session")
            return Response.json({ actor: { slug: data.actor }, csrf_token: data.csrf, read_only: data.readOnly });
          if (pathname === "/api/engine/deals") {
            counts.board++;
            const board = {
              schema_version: "local-deals-board.v2",
              actor: data.actor,
              deals: [deal()],
              closed_deals: [],
              lost_deals: [],
              accounts: [],
              next_deal_saves: data.nextDealSaves,
            };
            await gates.board?.promise;
            return Response.json(board);
          }
          if (request.method === "POST" && pathname === `/api/engine/deals/${dealId}/plan-dates`) {
            await gates.write?.promise;
            return Response.json({ base_version: 18, previous_on: null });
          }
          if (request.method === "POST" && pathname === `/api/engine/deals/${dealId}/changes`) {
            const body = await request.json();
            await gates.write?.promise;
            counts.writes++;
            if (typeof body.phase?.to === "string") data.phase = body.phase.to;
            return Response.json({ deal_id: dealId, change_id: 7 + counts.writes });
          }
          if (pathname === `/api/engine/deals/${dealId}`) {
            return Response.json({
              ...deal(),
              deal_id: dealId,
              email_follow_ups: [],
              correspondence: [],
              activities: [
                {
                  id: "example-call",
                  kind: "call",
                  summary: "Reviewed the example lease",
                  occurred_at: "2026-11-20T12:00:00Z",
                },
              ],
              plan: {
                rows: [
                  {
                    kind: "todo",
                    id: "move_in",
                    phase: "closing",
                    label: "Move-in",
                    state: "undated",
                    typical_days: null,
                    expected_from_on: null,
                    expected_to_on: null,
                  },
                ],
                phases: [
                  {
                    phase: "negotiation",
                    from_on: "2026-11-12",
                    to_on: null,
                    expected_from_on: null,
                    expected_to_on: null,
                  },
                  { phase: "closing", from_on: null, to_on: null, expected_from_on: null, expected_to_on: null },
                ],
                arrows: [],
                stale: null,
                forecast_gap: null,
                expected_signing_on: "2027-03-10",
                own_dates: {},
                base_version: 17,
              },
            });
          }
          if (pathname.endsWith("/workflow-playbook")) return Response.json({ gates: [], deal: { advisories: [] } });
          if (pathname.endsWith("/prospects")) return Response.json({ count: 0, prospects: [] });
          if (pathname.endsWith("/client-portal/sharing/state")) return Response.json({ website_parity_revision: 1 });
          if (pathname.endsWith("/client-portal/websites/1"))
            return Response.json({ revision: 1, properties: [], reactions: [] });
          if (pathname.endsWith("/client-portal/requests/list")) return Response.json({ contacts: [], requests: [] });
          if (pathname.endsWith("/client-portal/tours/list"))
            return Response.json({ contacts: [], tours: [], reactions: [] });
          return Response.json({});
        },
      },
    },
  });
  t.after(async () => {
    gates.board?.resolve();
    gates.write?.resolve();
    await server.close();
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const scripts: string[] = [];
  const painted = new Set<string>();
  const pageErrors: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "script") scripts.push(new URL(request.url()).pathname);
  });
  const pages: { path: string }[] = [];
  page.on("request", (request) => {
    if (!["script", "document"].includes(request.resourceType())) pages.push({ path: new URL(request.url()).pathname });
  });
  const violations: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  t.after(() => assert.deepEqual({ pageErrors, violations }, { pageErrors: [], violations: [] }));
  await page.exposeFunction("recordPaintedDeal", (name: string) => painted.add(name));
  await page.exposeFunction("recordCspViolation", (violation: string) => violations.push(violation));
  await page.addInitScript(() => {
    if (location.protocol === "about:") return;
    document.addEventListener("securitypolicyviolation", (event) =>
      Reflect.get(
        window,
        "recordCspViolation",
      )(`${event.effectiveDirective} ${event.sourceFile}:${event.columnNumber}`),
    );
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ walkthroughSeen: { joe: true, dell: true } }),
    );
    new MutationObserver(() => {
      for (const card of document.querySelectorAll(".kanban-card .card-open"))
        Reflect.get(window, "recordPaintedDeal")(card.textContent ?? "");
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, (socket) => {
    sockets.push(socket);
  });
  const boardUrl = `${server.origin}/deals?mode=live`;
  await context.route(`${boardUrl}*`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "server-timing": `version;desc="${data.release}"` },
    });
  });
  let visitSockets = 0;
  return {
    page,
    data,
    counts,
    scripts,
    pages,
    painted,
    boardUrl,
    origin: server.origin,
    async visit(query = "") {
      visitSockets = sockets.length;
      await page.goto(boardUrl + query);
    },
    async leave() {
      await page.goto("about:blank");
    },
    hold(kind: "board" | "write") {
      const gate = Promise.withResolvers<void>();
      gates[kind] = gate;
      return () => {
        if (gates[kind] === gate) gates[kind] = null;
        gate.resolve();
      };
    },
    async notice() {
      await expect.poll(() => sockets.length).toBeGreaterThan(visitSockets);
      const socket = sockets.at(-1);
      socket?.send(JSON.stringify({ type: "hello", epoch: "synthetic", seq: 0 }));
      socket?.send(JSON.stringify({ type: "notice", topic: "deal", id: dealId, seq: 1, version: 2 }));
    },
  };
}

const card = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const snapshotPrefix = "doctorcre:deals-board:v1:";
const joeSnapshotKey = `${snapshotPrefix}["joe","team"]`;
const savedBoards = (page: Page) =>
  page.evaluate((prefix) => Object.keys(localStorage).filter((key) => key.startsWith(prefix)).length, snapshotPrefix);

test("a fresh tab paints the saved board before the live read, which then replaces it", async (t) => {
  const deals = await openDeals(t);
  await deals.visit();
  await card(deals.page, joeDeal).waitFor();
  assert.equal(deals.counts.board, 1, "the first visit reads the board once");
  await deals.leave();
  const tab = await deals.page.context().newPage();

  // A phone often finishes the board read's session check before the larger Deals script arrives.
  let readWhileHeld = false;
  await tab.route("**/js/ui-pipeline.generated.js{,?v=*}", async (route) => {
    await expect
      .poll(() => deals.counts.board)
      .toBe(2)
      .catch(() => {});
    readWhileHeld = deals.counts.board === 2;
    await route.continue();
  });
  const release = deals.hold("board");
  deals.data.name = "Example Dental Relocation Renamed";
  await tab.goto(deals.boardUrl);
  await expect(card(tab, joeDeal)).toBeVisible();
  assert.ok(readWhileHeld, "the board read starts while the Deals script is still downloading");
  assert.equal(deals.counts.board, 2, "the saved board paints while its live read is still open");
  release();
  await card(tab, deals.data.name).waitFor();
  await expect(card(tab, joeDeal)).toHaveCount(0);
  assert.equal(deals.counts.board, 2, "the new tab reads the board once");
});

for (const reason of ["expired", "from another release"] as const) {
  test(`a snapshot is erased before a fresh tab paints when it is ${reason}`, async (t) => {
    const deals = await openDeals(t);
    await deals.visit();
    await expect(card(deals.page, joeDeal)).toBeVisible();
    assert.equal(await savedBoards(deals.page), 1);
    if (reason === "expired") {
      await deals.page.evaluate((key) => {
        const saved = JSON.parse(localStorage.getItem(key) ?? "null");
        localStorage.setItem(key, JSON.stringify({ ...saved, saved_at: Date.now() - 13 * 60 * 60 * 1000 }));
      }, joeSnapshotKey);
    } else {
      deals.data.release = "next-example-release";
    }
    await deals.leave();

    const tab = await deals.page.context().newPage();
    const release = deals.hold("board");
    await tab.goto(deals.boardUrl);
    await expect.poll(() => deals.counts.board).toBe(2);
    await expect.poll(() => savedBoards(tab)).toBe(0);
    await expect(tab.locator("#kanban")).toHaveAttribute("aria-busy", "true");
    await expect(card(tab, joeDeal)).toHaveCount(0);
    release();
    await expect(card(tab, joeDeal)).toBeVisible();
    assert.equal(await savedBoards(tab), 1);
  });
}

test("read-only Deals draws live without persisting a board", async (t) => {
  const deals = await openDeals(t);
  deals.data.readOnly = true;
  await deals.visit();
  await expect(card(deals.page, joeDeal)).toBeVisible();
  assert.equal(await savedBoards(deals.page), 0);
  assert.equal(
    await deals.page.evaluate(() => Object.keys(sessionStorage).some((key) => key.includes('"deals-board"'))),
    false,
  );
});

test("a read-only tab skips a board saved by a writable tab", async (t) => {
  const deals = await openDeals(t);
  await deals.visit();
  await expect(card(deals.page, joeDeal)).toBeVisible();
  const saved = (page: Page) => page.evaluate((key) => localStorage.getItem(key), joeSnapshotKey);
  const before = await saved(deals.page);
  assert.ok(before);
  await deals.leave();

  deals.data.readOnly = true;
  deals.data.name = "Example Dental Relocation Renamed";
  const tab = await deals.page.context().newPage();
  const release = deals.hold("board");
  await tab.goto(deals.boardUrl);
  await expect(tab.locator("#kanban")).toHaveAttribute("aria-busy", "true");
  await expect(card(tab, joeDeal)).toHaveCount(0);
  release();
  await expect(card(tab, deals.data.name)).toBeVisible();
  assert.equal(await saved(tab), before);
});

test("a saved board never paints for another partner", async (t) => {
  const deals = await openDeals(t);
  await deals.visit();
  await card(deals.page, joeDeal).waitFor();
  await expect.poll(() => savedBoards(deals.page)).toBe(1);
  await deals.leave();

  Object.assign(deals.data, { actor: "dell", csrf: "synthetic-dell" });
  deals.painted.clear();
  const release = deals.hold("board");
  const board = deals.counts.board;
  await deals.visit();
  await expect.poll(() => deals.counts.board).toBeGreaterThan(board);
  await deals.page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(await savedBoards(deals.page), 0, "the session change erased the saved board");
  release();
  await card(deals.page, dellDeal).waitFor();
  assert.deepEqual([...deals.painted], [dellDeal]);
});

test("Deals scripts that arrive after the board preload ended the session start nothing", async (t) => {
  const deals = await openDeals(t);
  await deals.visit();
  await card(deals.page, joeDeal).waitFor();
  await deals.leave();

  // Dell's session check in the preload ends Joe's page before the Deals scripts arrive. The ended page reloads once
  // its private storage is cleared, so holding that clear keeps the page open until those scripts have run.
  Object.assign(deals.data, { actor: "dell", csrf: "synthetic-dell" });
  const ended = Promise.withResolvers<void>();
  const ran = Promise.withResolvers<void>();
  await deals.page.exposeFunction("holdPrivateStorageClear", () => {
    ended.resolve();
    return ran.promise;
  });
  await deals.page.exposeFunction("recordDealsScriptRan", () => ran.resolve());
  await deals.page.addInitScript(() => {
    const keys = CacheStorage.prototype.keys;
    CacheStorage.prototype.keys = async function (this: CacheStorage) {
      await Reflect.get(window, "holdPrivateStorageClear")();
      return keys.call(this);
    };
  });
  // Keep both routes registered instead of using `{ times: 1 }`. Playwright disables interception and continues
  // still-in-flight requests unmodified once one expiring handler finishes after every `{ times: 1 }` slot is claimed.
  const held = new Set<string>();
  for (const script of ["**/js/ui-app-shell.generated.js{,?v=*}", "**/js/ui-pipeline.generated.js{,?v=*}"])
    await deals.page.route(script, async (route) => {
      if (held.has(script)) {
        await route.continue();
        return;
      }
      held.add(script);
      await ended.promise;
      const response = await route.fetch();
      const body = await response.text();
      await route.fulfill({
        response,
        body: script.includes("ui-pipeline") ? `${body}\nvoid globalThis.recordDealsScriptRan();` : body,
      });
    });
  await deals.visit();
  await card(deals.page, dellDeal).waitFor();
});

test("sign-out erases the saved board before a new tab opens", async (t) => {
  const deals = await openDeals(t);
  await deals.visit();
  await card(deals.page, joeDeal).waitFor();
  await expect.poll(() => savedBoards(deals.page)).toBe(1);
  await deals.page.locator("#selfAvatar").click();
  await deals.page.locator("#accountSignOut").click();
  await deals.page.waitForURL(/session-ended/);
  assert.equal(await savedBoards(deals.page), 0);
  deals.data.signedIn = true;
  const tab = await deals.page.context().newPage();
  const release = deals.hold("board");
  await tab.goto(deals.boardUrl);
  await expect(tab.locator("#kanban")).toHaveAttribute("aria-busy", "true");
  await expect(card(tab, joeDeal)).toHaveCount(0);
  assert.equal(await savedBoards(tab), 0);
  release();
  await expect(card(tab, joeDeal)).toBeVisible();
});

test("a live notice retires the saved board until its fresh read lands", async (t) => {
  const deals = await openDeals(t);
  await deals.visit();
  await card(deals.page, joeDeal).waitFor();
  await expect.poll(() => savedBoards(deals.page)).toBe(1);
  const release = deals.hold("board");
  const board = deals.counts.board;
  await deals.notice();
  await expect.poll(() => deals.counts.board).toBeGreaterThan(board);
  assert.equal(await savedBoards(deals.page), 0, "the board behind the notice is no longer saved");
  await deals.leave();
  deals.painted.clear();
  await deals.visit();
  await expect.poll(() => deals.counts.board).toBeGreaterThan(board + 1);
  await deals.page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.deepEqual([...deals.painted], [], "the retired board does not paint on return");
  release();
  await card(deals.page, joeDeal).waitFor();
  await expect.poll(() => savedBoards(deals.page)).toBe(1);
});

test("a live notice during the first read retires the saved board before that read lands", async (t) => {
  const deals = await openDeals(t);
  await deals.visit();
  await card(deals.page, joeDeal).waitFor();
  await expect.poll(() => savedBoards(deals.page)).toBe(1);
  await deals.leave();

  const release = deals.hold("board");
  const board = deals.counts.board;
  await deals.visit();
  await card(deals.page, joeDeal).waitFor();
  await deals.notice();
  await expect.poll(() => savedBoards(deals.page)).toBe(0);
  assert.equal(deals.counts.board, board + 1, "the first read is still open");
  await deals.leave();
  deals.painted.clear();
  await deals.visit();
  await expect.poll(() => deals.counts.board).toBeGreaterThan(board + 1);
  await deals.page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.deepEqual([...deals.painted], [], "the retired board does not paint on return");
  release();
  await card(deals.page, joeDeal).waitFor();
});

test("a Plan date save retires the saved board without a live notice", async (t) => {
  const deals = await openDeals(t);
  deals.data.nextDealSaves = true;
  await deals.visit(`&deal=${dealId}&tab=plan`);
  const plan = deals.page.getByRole("tabpanel", { name: "Plan" });
  await plan.locator(".timeline-label").getByRole("button", { name: "Move-in", exact: true }).click();
  const moveIn = plan.getByRole("region", { name: "Move-in" });
  await moveIn.getByRole("button", { name: "Set your own date", exact: true }).click();
  await moveIn.getByLabel("New date", { exact: true }).fill("2027-06-15");
  await expect.poll(() => savedBoards(deals.page)).toBe(1);
  const board = deals.counts.board;
  const release = deals.hold("write");
  await moveIn.getByRole("button", { name: "Save date", exact: true }).click();
  await expect.poll(() => savedBoards(deals.page)).toBe(0);
  release();
  await expect(moveIn.getByRole("button", { name: "Save date", exact: true })).toHaveCount(0);
  assert.equal(deals.counts.board, board, "no board read follows without a live notice");
  assert.equal(await savedBoards(deals.page), 0, "the board saved before the Plan change stays retired");
});

test("a board read opened before a Plan date save is not kept when it lands after the save", async (t) => {
  const deals = await openDeals(t);
  deals.data.nextDealSaves = true;
  await deals.visit(`&deal=${dealId}&tab=plan`);
  const plan = deals.page.getByRole("tabpanel", { name: "Plan" });
  await plan.locator(".timeline-label").getByRole("button", { name: "Move-in", exact: true }).click();
  const moveIn = plan.getByRole("region", { name: "Move-in" });
  await moveIn.getByRole("button", { name: "Set your own date", exact: true }).click();
  await moveIn.getByLabel("New date", { exact: true }).fill("2027-06-15");
  await expect.poll(() => savedBoards(deals.page)).toBe(1);
  const release = deals.hold("board");
  const board = deals.counts.board;
  const beforeSave = "Example Dental Relocation Before Save";
  deals.data.name = beforeSave;
  await deals.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => deals.counts.board).toBeGreaterThan(board);
  deals.data.name = joeDeal;
  await moveIn.getByRole("button", { name: "Save date", exact: true }).click();
  await expect(moveIn.getByRole("button", { name: "Save date", exact: true })).toHaveCount(0);
  assert.equal(await savedBoards(deals.page), 0, "the board saved before the Plan change is retired");
  release();
  await deals.page.locator(".kanban-card .card-open", { hasText: beforeSave }).waitFor({ state: "attached" });
  assert.equal(await savedBoards(deals.page), 0, "a read that began before the save does not bring the old board back");
  await deals.leave();
  deals.painted.clear();
  const releaseRevisit = deals.hold("board");
  await deals.visit();
  await expect.poll(() => deals.counts.board).toBeGreaterThan(board + 1);
  await deals.page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.deepEqual([...deals.painted], [], "the pre-save board does not paint on return");
  releaseRevisit();
  await card(deals.page, joeDeal).waitFor();
});

test("a board read opened during a Plan date save is not kept when it lands after the save", async (t) => {
  const deals = await openDeals(t);
  deals.data.nextDealSaves = true;
  await deals.visit(`&deal=${dealId}&tab=plan`);
  const plan = deals.page.getByRole("tabpanel", { name: "Plan" });
  await plan.locator(".timeline-label").getByRole("button", { name: "Move-in", exact: true }).click();
  const moveIn = plan.getByRole("region", { name: "Move-in" });
  await moveIn.getByRole("button", { name: "Set your own date", exact: true }).click();
  await moveIn.getByLabel("New date", { exact: true }).fill("2027-06-15");
  await expect.poll(() => savedBoards(deals.page)).toBe(1);
  const releaseWrite = deals.hold("write");
  await moveIn.getByRole("button", { name: "Save date", exact: true }).click();
  await expect.poll(() => savedBoards(deals.page)).toBe(0);
  const releaseBoard = deals.hold("board");
  const board = deals.counts.board;
  const beforeSave = "Example Dental Relocation Before Save";
  deals.data.name = beforeSave;
  await deals.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => deals.counts.board).toBeGreaterThan(board);
  deals.data.name = joeDeal;
  releaseWrite();
  await expect(moveIn.getByRole("button", { name: "Save date", exact: true })).toHaveCount(0);
  releaseBoard();
  await deals.page.locator(".kanban-card .card-open", { hasText: beforeSave }).waitFor({ state: "attached" });
  assert.equal(await savedBoards(deals.page), 0, "a read that began during the save does not bring the old board back");
  await deals.leave();
  deals.painted.clear();
  const releaseRevisit = deals.hold("board");
  await deals.visit();
  await expect.poll(() => deals.counts.board).toBeGreaterThan(board + 1);
  await deals.page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.deepEqual([...deals.painted], [], "the pre-save board does not paint on return");
  releaseRevisit();
  await card(deals.page, joeDeal).waitFor();
});

test("a deal move retires the saved board while the write is open", async (t) => {
  const deals = await openDeals(t);
  await deals.visit();
  const moved = deals.page.locator(`.kanban-card[data-id="${dealId}"]`);
  await moved.waitFor();
  await expect.poll(() => savedBoards(deals.page)).toBe(1);
  const release = deals.hold("write");
  await moved.focus();
  await deals.page.keyboard.press("Enter");
  await deals.page.keyboard.press("ArrowRight");
  await deals.page.keyboard.press("Enter");
  const question = deals.page.getByRole("dialog", { name: "Move this deal to Legal?" });
  await question.waitFor();
  await deals.page.keyboard.press("Enter");
  await expect.poll(() => savedBoards(deals.page)).toBe(0);
  const board = deals.counts.board;
  await deals.notice();
  await expect.poll(() => deals.counts.board).toBeGreaterThan(board);
  await deals.page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  assert.equal(await savedBoards(deals.page), 0, "a board read during the open write is not kept");
  release();
  await question.waitFor({ state: "hidden" });
  await deals.page.locator(`.kanban-column[data-column="legal"] [data-id="${dealId}"]`).waitFor();
  await expect.poll(() => savedBoards(deals.page)).toBe(1);
});

test("the board loads without deal-pane code, and opening a deal loads it for every tab", async (t) => {
  const deals = await openDeals(t);
  await deals.visit();
  await card(deals.page, joeDeal).waitFor();
  await deals.page.waitForLoadState("networkidle");
  assert.deepEqual(
    dealPaneScripts.filter((path) => deals.scripts.includes(path)),
    [],
  );

  const first = "/js/ui-deal-command-center.generated.js";
  const order: string[] = [];
  deals.page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (dealPaneScripts.includes(pathname) && pathname !== first) order.push(pathname);
  });
  deals.page.on("requestfinished", (request) => {
    if (new URL(request.url()).pathname === first) order.push(first);
  });
  await card(deals.page, joeDeal).click();
  const tabs = deals.page.getByRole("tablist", { name: "Deal workspace tabs" });
  await expect(tabs.getByRole("tab")).toHaveText(["Overview", "Plan", "Documents", "Client portal", "Deal Analysis"]);
  for (const name of ["Plan", "Documents", "Client portal", "Deal Analysis", "Overview"]) {
    await tabs.getByRole("tab", { name, exact: true }).click();
    await expect(deals.page.getByRole("tabpanel", { name })).toBeVisible();
  }
  assert.equal(order[0], first, "Zod's jitless setting loads with Command Center, before any other deal-pane schema");

  for (const [tab, name] of [
    ["plan", "Plan"],
    ["documents", "Documents"],
    ["client-portal", "Client portal"],
    ["analysis", "Deal Analysis"],
    ["overview", "Overview"],
  ] as const) {
    await deals.visit(`&deal=${dealId}&tab=${tab}`);
    await expect(tabs.getByRole("tab", { name, exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(deals.page.getByRole("tabpanel", { name })).toBeVisible();
  }
});

test("the Reading pane loads only Ask Doc's code until a deal opens", async (t) => {
  const deals = await openDeals(t);
  await deals.page.addInitScript(() => {
    if (location.protocol !== "about:") localStorage.setItem("dealroom-pane:joe", "on");
  });
  await deals.visit();
  await card(deals.page, joeDeal).waitFor();
  await expect(deals.page.locator("#dealPane").getByText("Ask Doc", { exact: true })).toBeVisible();
  await deals.page.waitForLoadState("networkidle");
  assert.deepEqual(
    dealPaneScripts.filter((path) => deals.scripts.includes(path)),
    ["/js/ui-deal-command-center.generated.js"],
  );
});

test("Timeline loads its plan code before it draws", async (t) => {
  const deals = await openDeals(t);
  await deals.visit("&view=timeline");
  await expect(deals.page.locator("#boardTimeline")).toBeVisible();
  await expect(deals.page.locator("#boardTimeline > .deal-plan[data-board]")).toBeAttached();
  assert.ok(deals.scripts.includes("/js/ui-deal-plan.generated.js"));
});

test("hovering or focusing a nav link prefetches that page's module once, never this page's or with Save-Data", async (t) => {
  const deals = await openDeals(t);
  await deals.page.clock.install();
  await deals.visit();
  await card(deals.page, joeDeal).waitFor();
  const nav = (href: string) => deals.page.locator(`.app-shell-nav-row[data-app-nav-item][href="${href}"]`);
  const hints = () =>
    deals.page.evaluate(() =>
      [...document.querySelectorAll('link[rel="prefetch"]')].map((link) => link.getAttribute("href")),
    );
  const fetched = (path: string) => deals.pages.filter((entry) => entry.path === path).length;

  await nav("/calendar").hover();
  await nav("/deals").hover();
  await nav("/calendar").hover();
  await nav("/leads").focus();
  await nav("/clients").hover();
  await nav("/vendors").hover();
  await nav("/doc-chats").hover();
  await nav("/").hover();
  const [calendar, leads, business, home] = [
    "/js/ui-calendar.generated.js",
    "/js/ui-lead-management.generated.js",
    "/js/ui-workspace-business.generated.js",
    "/js/ui-inbox.generated.js",
  ] as const;
  const modules = [calendar, leads, business, home];
  assert.deepEqual(await hints(), modules);
  await expect.poll(() => modules.map(fetched)).toEqual([1, 1, 1, 1]);
  for (const [route, module] of [
    ["/", home],
    ["/calendar", calendar],
    ["/clients", business],
    ["/leads", leads],
    ["/vendors", business],
  ] as const) {
    const page = await readFile(new URL(`../${routeContract.routes[route] ?? "missing"}`, import.meta.url), "utf8");
    assert.ok(page.includes(`<script type="module" src="${module}"`), `${route} loads ${module}`);
  }

  await deals.page.clock.runFor(5 * 60_000);
  await deals.page.mouse.move(0, 0);
  await nav("/calendar").hover();
  assert.deepEqual(await hints(), [leads, business, home, calendar]);
  await expect.poll(() => fetched(calendar)).toBe(2);

  await deals.page.addInitScript(() =>
    Object.defineProperty(navigator, "connection", { value: { saveData: true }, configurable: true }),
  );
  await deals.visit();
  await card(deals.page, joeDeal).waitFor();
  await nav("/vendors").hover();
  assert.deepEqual(await hints(), []);
});
