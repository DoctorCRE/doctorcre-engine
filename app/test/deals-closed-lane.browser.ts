import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import type { Plan } from "../src/ui/deal-plan-model.ts";
import { chromium } from "./browser-harness.ts";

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

async function showClosed(page: Page, count: number) {
  await page.getByRole("button", { name: "Display options" }).click();
  await page.getByRole("checkbox", { name: `Closed · ${count}` }).click();
  await page.keyboard.press("Escape");
}

test("Board Closed shows recent local wins for the selected owner and opens their recorded Plan", async (t) => {
  const { server, browser, snapshot } = await boardFixture(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date("2026-12-04T18:00:00Z"));
  await page.goto(`${server.origin}/deals?mode=live`);
  const headline = page.locator("#boardLive");
  await expect(headline).toHaveText("1 open");
  const closed = page.locator('.kanban-column[data-column="closed"]');
  await expect(closed).toHaveCount(0);
  await showClosed(page, 3);
  await expect(page.locator("#kanban > .kanban-column").last()).toHaveAttribute("data-column", "closed");
  const cards = closed.locator(".kanban-card");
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
    await expect(cards.locator("button[data-open]")).toHaveText([...names]);
  }

  snapshot.closed_deals = [
    ...closedDeals,
    { ...won, id: "another-win", name: "Example Recent Win", closed_on: "2026-11-28" },
  ];
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(cards.locator("button[data-open]").first()).toHaveText("Example Recent Win");
  await expect(headline).toHaveText("1 open");
  await closed.getByRole("button", { name: won.name, exact: true }).click();
  await expectClosedPlan(page);
});

test("a Prospects stage holding prospect deals never says it has no prospects, on the board or the list", async (t) => {
  const { server, browser, snapshot } = await boardFixture(t);
  const prospectDeal = { id: "prospect-example", name: "Example Prospect Deal", owner: "joe", phase: "pending" };
  snapshot.deals = [openDeal, prospectDeal];
  for (const view of ["board", "list"]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.goto(`${server.origin}/deals?mode=live&view=${view}`);
      const lane = page.locator("#prospectsLane");
      await expect(lane.locator("#prospectDealCards").getByText(prospectDeal.name)).toBeVisible();
      await expect(lane.getByRole("button", { name: "Add prospect" })).toBeVisible();
      await expect(lane.getByText("No prospects in this view", { exact: true })).toHaveCount(0);
    } finally {
      await page.close();
    }
  }
});

test("Display shows the Closed lane last and hides it again, in both themes at desktop and phone widths", async (t) => {
  const { server, browser } = await boardFixture(t);
  for (const width of [390, 1280, 1440]) {
    for (const theme of ["light", "dark"] as const) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: theme });
      try {
        await page.addInitScript((value) => localStorage.setItem("dealroom-theme", value), theme);
        await page.goto(`${server.origin}/deals?mode=live`);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(page.getByText("No prospects in this view", { exact: true })).toBeVisible();
        const closed = page.locator('#kanban > .kanban-column[data-column="closed"]');
        await expect(closed).toHaveCount(0);
        await showClosed(page, 3);
        const fit = await closed.evaluate((lane) => {
          const closing = lane.parentElement?.querySelector('[data-column="closing"]')?.getBoundingClientRect();
          const box = lane.getBoundingClientRect();
          return {
            width: box.width,
            afterClosing: !!closing && (closing.right < box.left || closing.bottom <= box.top),
            pageFits: document.documentElement.scrollWidth <= innerWidth,
          };
        });
        assert.ok(fit.afterClosing, `${width}px ${theme} Closed follows Closing`);
        assert.ok(fit.pageFits, `${width}px ${theme} page has no horizontal overflow`);
        if (width > 760) assert.ok(fit.width >= 148, `${width}px ${theme} Closed is a full lane`);
        await expect(closed.getByRole("button", { name: won.name, exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Display options" }).click();
        await page.getByRole("checkbox", { name: "Closed · 3" }).click();
        await page.keyboard.press("Escape");
        await expect(closed).toHaveCount(0);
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
  await expect(page.locator("#boardLive")).toHaveText("1 open");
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
  await showClosed(page, 3);
  const closed = page.locator('.kanban-column[data-column="closed"]');
  await expect(closed.locator("button[data-open]")).toHaveText([invoiced.name, datedPhase.name, won.name]);
});
