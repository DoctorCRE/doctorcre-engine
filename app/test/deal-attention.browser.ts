import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer } from "./fixture-probe.ts";

const root = new URL("../", import.meta.url);
const now = new Date("2026-10-01T15:00:00Z");

test("Deals cards show urgent pills and Needs attention keeps every reason", async (t) => {
  const server = await ownedFixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ timezoneId: "America/Chicago", reducedMotion: "reduce" });
  await page.clock.setFixedTime(now);
  const lateStep = "A next step is late.";
  const replyReason = "A client or broker email has had no answer for 2 working days.";
  const cases = [
    { id: "soon", reason: lateStep, pill: { label: "Date in 3d", reason: "Critical date due 2026-10-04." } },
    { id: "today", reason: lateStep, pill: { label: "Date today", reason: "Critical date due 2026-10-01." } },
    { id: "reply", reason: lateStep, pill: { label: "Reply due", reason: replyReason } },
    { id: "late-step", reason: lateStep },
    {
      id: "late-step-engine",
      reason: "Late step",
      expected: { label: "Late step", reason: "A next step is overdue." },
    },
    { id: "no-step", reason: "This deal has no next step and no suggestion." },
    { id: "suggestion", reason: "A suggestion has waited 2 days." },
    { id: "quiet", reason: "Nothing has happened for 14 days." },
  ];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/data/board-seed.json", async (route) => {
    const seed: { deals: Record<string, unknown>[] } = await (await route.fetch()).json();
    seed.deals = seed.deals
      .slice(0, 5)
      .map<Record<string, unknown>>((deal) => ({ ...deal, attention: null, card_attention: null }))
      .concat(
        cases.map(({ id, reason, pill }) => ({
          id,
          name: `Example ${id}`,
          phase: "Research",
          owner: "joe",
          operating_state: "active",
          workspace_kind: "team",
          attention: { reason, since: "2026-10-01" },
          card_attention: pill ?? null,
        })),
      );
    seed.deals.push({
      id: "parked",
      name: "Example Parked",
      phase: "Research",
      owner: "joe",
      operating_state: "parked",
      parking_reason: "client_paused",
      workspace_kind: "team",
    });
    await route.fulfill({ json: seed });
  });
  await page.goto(`${server.origin}/deals?view=board&mode=fixture`);
  const card = (id: string) => page.locator(`#kanban article[data-id="${id}"]`);
  await card("soon").waitFor();
  for (const { id, pill, expected = pill } of cases) {
    assert.equal(await card(id).count(), 1);
    const badges = card(id).locator(".deal-board-badge");
    assert.deepEqual(await badges.allTextContents(), expected ? [expected.label] : [], id);
    if (expected) {
      assert.equal(await badges.getAttribute("title"), expected.reason);
      assert.equal(await badges.locator("svg.v2-icon").count(), 1, `${id} has an icon`);
      assert.equal(await badges.locator(".v2-status-glyph").count(), 0, `${id} has no generic status mark`);
    }
  }
  assert.equal(await card("parked").count(), 0, "the Parked lane starts hidden");
  await page.getByRole("button", { name: "Display options" }).click();
  await page.getByRole("checkbox", { name: /^Parked/ }).click();
  await page.keyboard.press("Escape");
  assert.equal(await card("parked").locator(".deal-board-badge").textContent(), "Client paused");
  assert.equal(await card("parked").locator(".deal-board-badge svg").count(), 0);

  const attention = page.getByRole("button", { name: `Needs attention, ${cases.length}` });
  await attention.click();
  assert.equal(await attention.getAttribute("aria-pressed"), "true");
  assert.equal(
    await page.locator("#kanban .kanban-column[data-column] article.kanban-card").count(),
    cases.length,
    "the board keeps only deals that need attention",
  );
  await page.locator('#dealView [data-view="list"]').click();
  for (const { id, reason } of cases) {
    assert.equal(await card(id).locator(".deal-attention-reason").textContent(), reason);
  }
  await attention.click();
  assert.equal(await attention.getAttribute("aria-pressed"), "false");
  assert.deepEqual(errors, []);
});

test("Deals links open the no-next-step list and focus a board phase", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ timezoneId: "America/Chicago", reducedMotion: "reduce" });
  await page.clock.install({ time: now });
  const seed: { deals: Record<string, unknown>[] } = JSON.parse(
    await readFile(new URL("data/board-seed.json", root), "utf8"),
  );
  seed.deals.forEach((deal, i) => {
    Object.assign(deal, {
      id: `synthetic-plan-${i}`,
      name: `Demo Plan ${i}`,
      phase: i % 2 ? "Legal" : "Research",
      owner: "joe",
      attention: null,
      operating_state: "active",
      workspace_kind: "team",
      account_client_id: null,
      outcome: null,
      invoiced_on: null,
      next_step_required: i === 5 || i === 6,
    });
  });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    if (url.pathname === "/data/board-seed.json") return route.fulfill({ json: seed });
    if (url.pathname.startsWith("/api/") || url.pathname === "/app-release") return route.fulfill({ json: {} });
    const file = url.pathname === "/deals" ? "pipeline.html" : url.pathname.slice(1);
    try {
      return route.fulfill({
        body: await readFile(new URL(file, root)),
        contentType: /\.m?js$/.test(file) ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html",
      });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto("http://localhost/deals?view=list&filter=no-next-step");
  await page.locator(".deal-row").first().waitFor();
  assert.deepEqual((await page.locator(".deal-row h4").allTextContents()).sort(), ["Demo Plan 5", "Demo Plan 6"]);
  await page.goto("http://localhost/deals?column=legal");
  await page.locator(".kanban-card").first().waitFor();
  assert.equal(
    await page.evaluate(() => document.activeElement?.closest<HTMLElement>(".kanban-column")?.dataset.column),
    "legal",
  );
});

test("Deals with no next step hide the Prospects lane and its count", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ timezoneId: "America/Chicago", reducedMotion: "reduce" });
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    if (url.pathname === "/auth/session")
      return route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } });
    if (url.pathname === "/mcp") {
      const { id, params } = route.request().postDataJSON();
      const board = {
        schema_version: "local-deals-board.v2",
        actor: "joe",
        deals: [],
        board_from_engine: true,
        engine_prospects: true,
        next_deal_saves: true,
      };
      const value = params.name === "deal-room-board" ? board : { items: [] };
      return route.fulfill({
        json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(value) }] } },
      });
    }
    if (url.pathname === "/api/engine/deals")
      return route.fulfill({
        json: {
          schema_version: "local-deals-board.v2",
          actor: "joe",
          deals: [],
          board_from_engine: true,
          engine_prospects: true,
          next_deal_saves: true,
        },
      });
    if (url.pathname === "/api/engine/prospects") return route.fulfill({ json: { count: 0, prospects: [] } });
    if (url.pathname.startsWith("/api/") || url.pathname === "/app-release") return route.fulfill({ json: {} });
    const file = url.pathname === "/deals" ? "pipeline.html" : url.pathname.slice(1);
    try {
      return route.fulfill({
        body: await readFile(new URL(file, root)),
        contentType: /\.m?js$/.test(file) ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html",
      });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto("http://localhost/deals?mode=live");
  await page.locator("#prospectsLane").waitFor({ state: "attached" });
  await page.waitForFunction(() => /\bopen\b/.test(document.querySelector("#boardLive")?.textContent || ""));
  assert.equal(await page.locator("#prospectsLane").isVisible(), true);
  await page.goto("http://localhost/deals?view=list&filter=no-next-step&mode=live");
  await page.locator("#prospectsLane").waitFor({ state: "attached" });
  await page.waitForFunction(() => document.querySelector("#boardLive")?.textContent);
  assert.equal(await page.locator("#prospectsLane").isHidden(), true);
  const status = await page.locator("#boardLive").textContent();
  if (status === null) throw Error("Missing board status");
  assert.doesNotMatch(status, /prospect/i);
});
