import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import type { Plan } from "../src/ui/deal-plan-model.ts";
import { chromium } from "./browser-harness.mjs";

const openDeal = { id: "open-example", name: "Example Open Deal", owner: "joe", phase: "research" };
const won = {
  id: "won-example",
  name: "Example Won Deal",
  owner: "joe",
  phase: "closed",
  outcome: "won",
  closed_on: "2026-11-22",
  attention: { reason: "A next step is late." },
};
const invoiced = {
  id: "invoiced-example",
  name: "Example Invoiced Deal",
  owner: "dell",
  phase: "invoiced",
  invoiced_on: "2026-11-26",
};
const datedPhase = {
  id: "phase-example",
  name: "Example Closed by Phase",
  owner: "joe",
  phase: "closed",
  phase_at: "2026-11-22",
};
const lost = { ...won, id: "lost-example", name: "Example Lost Deal", outcome: "lost" };
const closedDeals = [
  won,
  datedPhase,
  invoiced,
  lost,
  { ...won, id: "dead-example", outcome: null, phase: "dead" },
  { ...won, id: "national-example", workspace_kind: "national_account" },
  { ...won, id: "account-example", account_client_id: "example-national-account" },
];
const plan: Plan = {
  phases: [
    {
      phase: "closing",
      from_on: "2026-11-19",
      to_on: "2026-11-22",
      expected_from_on: null,
      expected_to_on: null,
    },
  ],
  rows: [
    {
      id: "recorded-lease",
      kind: "todo",
      phase: "closing",
      label: "Example lease executed",
      state: "finished",
      typical_days: null,
      from_on: "2026-11-19",
      to_on: "2026-11-22",
    },
  ],
  arrows: [],
  expected_signing_on: null,
  stale: null,
};

let assets: ReturnType<typeof appAssetSnapshot> | undefined;

async function boardFixture(t: TestContext, { legacy = false } = {}) {
  assets ??= appAssetSnapshot();
  const snapshot = {
    schema_version: "local-deals-board.v2",
    actor: "joe",
    deals: [openDeal],
    closed_deals: [...closedDeals],
    lost_deals: [lost],
  };
  const server = await startWorkerFixture({
    assets: await assets,
    env: {
      ENGINE_ROUTING: { get: async () => "on" },
      PARTNER_APP: {
        async fetch(request: Request) {
          const path = new URL(request.url).pathname;
          if (path === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          if (path === "/api/engine/deals")
            return Response.json(legacy ? { actor: "joe", deals: [openDeal, ...closedDeals] } : snapshot);
          if (path === "/api/engine/prospects") return Response.json({ count: 0, prospects: [] });
          if (path === `/api/engine/deals/${won.id}`)
            return Response.json({ ...won, deal_id: won.id, plan, email_follow_ups: [] });
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  return { server, browser, snapshot };
}

async function expectClosedPlan(page: Page) {
  await expect(page.getByRole("heading", { name: won.name, level: 1 })).toBeVisible();
  await page.getByRole("tab", { name: "Plan", exact: true }).click();
  const planTab = page.getByRole("tabpanel", { name: "Plan" });
  const closing = planTab.getByRole("button", { name: /^Closing/ });
  if ((page.viewportSize()?.width ?? 0) > 760) await closing.click();
  await expect(planTab.getByText("Example lease executed", { exact: true }).first()).toBeVisible();
  await expect(
    planTab
      .getByText(/Nov 22/)
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
}

test("Board Closed shows recent local wins for the selected owner and opens their recorded Plan", async (t) => {
  const { server, browser, snapshot } = await boardFixture(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date("2026-12-04T18:00:00Z"));
  await page.goto(`${server.origin}/deals?mode=live`);
  const headline = page.locator("#boardLive");
  await expect(headline).toHaveText(/1 open deals/);
  const closed = page.locator(".closed-column");
  assert.equal(await closed.count(), 1, "the board renders a rightmost Closed column");
  const toggle = closed.locator("[data-collapse-stage='closed']");
  await expect(toggle).toHaveAccessibleName("Closed · 3");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(closed).toHaveAttribute("data-collapsed", "true");
  await expect(closed.getByRole("button", { name: won.name })).toBeHidden();
  await toggle.click();
  assert.equal(await page.locator("#kanban").evaluate((board) => board.getAnimations().length), 0);
  const cards = closed.locator(".closed-cards .work-card");
  await expect(cards.locator("button[data-open]")).toHaveText([invoiced.name, datedPhase.name, won.name]);
  assert.deepEqual(await cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("draggable"))), [
    null,
    null,
    null,
  ]);
  await expect(closed.getByText(/Invoiced.*Nov 26/)).toBeVisible();
  await expect(closed.getByText("Needs attention")).toHaveCount(0);
  const dataTransfer = await page.evaluateHandle((id) => {
    const transfer = new DataTransfer();
    transfer.setData("text/plain", id);
    return transfer;
  }, openDeal.id);
  await closed.dispatchEvent("dragover", { dataTransfer });
  await expect(closed).not.toHaveAttribute("data-drop");
  await closed.dispatchEvent("drop", { dataTransfer });
  await dataTransfer.dispose();
  await expect(page.locator("#completionTitle")).toBeHidden();
  for (const [owner, names] of [
    ["Joe", [datedPhase.name, won.name]],
    ["Dell", [invoiced.name]],
    ["All", [invoiced.name, datedPhase.name, won.name]],
  ] as const) {
    await page.getByRole("button", { name: owner, exact: true }).click();
    await expect(toggle).toHaveAccessibleName(`Closed · ${names.length}`);
    await expect(closed).toHaveAttribute("data-collapsed", "false");
    await expect(cards.locator("button[data-open]")).toHaveText([...names]);
  }

  snapshot.closed_deals = [
    ...closedDeals,
    { ...won, id: "another-win", name: "Example Recent Win", closed_on: "2026-11-28" },
  ];
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(toggle).toHaveAccessibleName("Closed · 4");
  await expect(closed).toHaveAttribute("data-collapsed", "false");
  await expect(cards.locator("button[data-open]").first()).toHaveText("Example Recent Win");
  await expect(headline).toHaveText(/1 open deals/);
  await closed.getByRole("button", { name: won.name, exact: true }).click();
  await expectClosedPlan(page);
});

test("Closed opens and folds in place and fits both themes at desktop and phone widths", async (t) => {
  const { server, browser } = await boardFixture(t);
  for (const width of [390, 1280, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: theme });
      try {
        await page.addInitScript((value) => localStorage.setItem("dealroom-theme", value), theme);
        await page.goto(`${server.origin}/deals?mode=live`);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(page.getByText("No prospects in this view", { exact: true })).toBeVisible();
        const board = page.locator("#kanban");
        const closed = board.locator(".closed-column");
        const toggle = closed.locator("[data-collapse-stage='closed']");
        const cards = closed.locator(".closed-cards");
        await expect(toggle).toHaveAttribute("aria-expanded", "false");
        const bounds = await closed.evaluate((column) => {
          const closing = column.previousElementSibling?.getBoundingClientRect();
          return {
            spine: column.getBoundingClientRect().width,
            rightOfClosing: !!closing && closing.right < column.getBoundingClientRect().left,
          };
        });
        assert.equal(bounds.rightOfClosing, width > 760);
        if (width > 760) assert.ok(bounds.spine >= 40 && bounds.spine <= 48);
        await expect(cards).toHaveAttribute("inert", "");
        const column = await closed.elementHandle();
        assert.ok(column);
        for (const expanded of [true, false]) {
          const animations = await toggle.evaluate(async (button) => {
            if (!(button instanceof HTMLButtonElement)) return [];
            button.click();
            const column = button.closest(".closed-column");
            const board = column?.parentElement;
            if (!column || !board) return [];
            void board.offsetWidth;
            const animations = board
              .getAnimations({ subtree: true })
              .filter((animation) => animation instanceof CSSTransition);
            await Promise.all(animations.map((animation) => animation.finished));
            return animations.map((animation) => animation.transitionProperty);
          });
          assert.ok(animations.includes(width > 760 ? "grid-template-columns" : "grid-template-rows"));
          assert.ok(await column.evaluate((node) => node.isConnected), "the column stays mounted during the toggle");
          await expect(toggle).toHaveAttribute("aria-expanded", String(expanded));
          await expect(closed).toHaveAttribute("data-collapsed", String(!expanded));
          const fit = await closed.evaluate((column) => ({
            width: column.getBoundingClientRect().width,
            verticalLabel:
              new DOMMatrixReadOnly(getComputedStyle(column.querySelector("button > span") ?? column).transform).b <
              -0.9,
            pageFits: document.documentElement.scrollWidth <= innerWidth,
            boardFits: !!column.parentElement && column.parentElement.scrollWidth <= column.parentElement.clientWidth,
          }));
          assert.ok(fit.pageFits, `${width}px ${theme} page has no horizontal overflow`);
          // Below a wide screen an open Closed beside Prospects slides the board sideways rather than clip phase names.
          if (!expanded || width >= 1440 || width <= 760)
            assert.ok(fit.boardFits, `${width}px ${theme} board has no horizontal overflow`);
          if (width > 760) {
            assert.ok(expanded ? fit.width >= 176 : fit.width <= 48);
            assert.equal(fit.verticalLabel, !expanded);
          }
          if (expanded) await expect(cards.getByRole("button", { name: won.name, exact: true })).toBeVisible();
          else await expect(cards).toHaveAttribute("inert", "");
        }
        await page.locator("html").evaluate((html) => html.setAttribute("data-motion", "reduced"));
        await toggle.click();
        assert.equal(await board.evaluate((node) => node.getAnimations({ subtree: true }).length), 0);
      } finally {
        await page.close();
      }
    }
  }
});

test("List Closed starts folded and opens the same recorded Plan", async (t) => {
  const { server, browser } = await boardFixture(t);
  const page = await browser.newPage({ viewport: { width: 320, height: 700 }, colorScheme: "dark" });
  await page.clock.setFixedTime(new Date("2026-12-04T18:00:00Z"));
  await page.goto(`${server.origin}/deals?mode=live&view=list&owner=me`);
  await expect(page.locator("#boardLive")).toHaveText(/1 open deals/);
  const closed = page.locator(".deal-list-phase[data-column='closed']");
  assert.equal(await closed.count(), 1, "the list renders a Closed group");
  const toggle = closed.getByRole("button", { name: "Closed 2", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".deal-list-phase").last()).toHaveAttribute("data-column", "closed");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(closed.locator("button[data-open]")).toHaveText([datedPhase.name, won.name]);
  assert.ok(await closed.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await closed.getByRole("button", { name: won.name, exact: true }).click();
  await expectClosedPlan(page);
});

test("A legacy board can find closed deals without a separate snapshot", async (t) => {
  const { server, browser } = await boardFixture(t, { legacy: true });
  const page = await browser.newPage();
  await page.goto(`${server.origin}/deals?mode=live`);
  const closed = page.locator(".closed-column");
  const toggle = closed.getByRole("button", { name: "Closed · 3", exact: true });
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(closed.locator("button[data-open]")).toHaveText([invoiced.name, datedPhase.name, won.name]);
});
