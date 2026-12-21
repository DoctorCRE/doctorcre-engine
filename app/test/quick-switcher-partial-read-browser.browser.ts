import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import type { Page } from "playwright";
import { SEARCH_RECORDS_VERSION, type SearchRecordsResponse } from "../../shared/search.ts";
import { chromium } from "./browser-harness.ts";
import { ownedServer as startFixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

type QuickSwitcherModule = {
  openQuickSwitcher(options: {
    opener: Element | null;
    pages: { label: string; href: string }[];
    search: (query: string) => Promise<unknown>;
  }): void;
};
type FindMode = "ok" | "empty" | "held" | "http" | "network" | "malformed" | "denied";
declare const window: Window &
  typeof globalThis & { searchCount: number; finishSearch(value: unknown): void; nextPayload?: unknown };

const searchPayload: SearchRecordsResponse = {
  schema_version: SEARCH_RECORDS_VERSION,
  deals: [{ id: "switcher-deal", name: "Transport Deal", phase: "research", owner: "joe" }],
  parties: [
    {
      id: "demo-client",
      kind: "company",
      name: "Demo Coastal Dental",
      city: "Demo Coast",
      lead_id: null,
      roles: ["client"],
      deals: [],
    },
  ],
  files: [{ id: "switcher-doc", name: "Transport LOI.pdf", deal_id: "switcher-deal", deal_name: "Transport Deal" }],
  emails: [
    {
      id: "switcher-email",
      subject: "Transport Counteroffer",
      received_at: "2026-11-18T14:00:00.000Z",
      deal_id: "switcher-deal",
      deal_name: "Transport Deal",
    },
  ],
};

const server = await startFixtureServer();
test.after(() => server.stop());

async function open(page: Page, payload: unknown, mode: "resolved" | "held" | "rejected" = "resolved") {
  await page.evaluate(
    async ({ payload, mode }) => {
      const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
      window.searchCount = 0;
      openQuickSwitcher({
        opener: document.querySelector(".quick-switcher-toggle"),
        pages: [
          { label: "Calendar", href: "/calendar" },
          { label: "Deals", href: "/deals" },
        ],
        search: () => {
          window.searchCount++;
          if (mode === "held")
            return new Promise((resolve) => {
              window.finishSearch = resolve;
            });
          if (mode === "rejected") return Promise.reject(Error("Unavailable"));
          return Promise.resolve(window.nextPayload ?? payload);
        },
      });
    },
    { payload, mode },
  );
  await page.getByRole("combobox").waitFor();
}

for (const [name, payload, message, count] of [
  ["valid search.v1 payload", searchPayload, null, 4],
  [
    "empty search.v1 payload",
    { schema_version: "search.v1", deals: [], parties: [], files: [], emails: [] },
    "No matches.",
    0,
  ],
  ["malformed payload rejected", { schema_version: "search.v1", deals: null, parties: [] }, "Search unavailable.", 0],
  [
    "malformed email rejected",
    { ...searchPayload, emails: [{ id: "e1", subject: "Bad", received_at: null, deal_id: "", deal_name: "X" }] },
    "Search unavailable.",
    0,
  ],
  [
    "malformed file rejected",
    { ...searchPayload, files: [{ id: "f1", name: "Bad.pdf", deal_id: "", deal_name: "X" }] },
    "Search unavailable.",
    0,
  ],
] satisfies [string, object, string | null, number][])
  test(name, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(server.url);
      await page.getByRole("button", { name: "Quick switcher" }).waitFor();
      await open(page, payload);
      await page.getByRole("combobox").fill("Transport");
      if (message) await page.getByRole("status").filter({ hasText: message }).waitFor({ timeout: 2500 });
      else
        await page
          .getByRole("status")
          .filter({ hasText: `${count} results` })
          .waitFor({ timeout: 2500 });
      assert.equal(await page.getByRole("option").count(), count);
      await page.getByRole("combobox").press("Escape");
      assert.equal(await page.locator("[data-quick-switcher]").count(), 0);
    } finally {
      await browser.close();
    }
  });

for (const close of ["Escape", "invalidate"])
  test(`late search completion after ${close} cannot publish or write history`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(server.url);
      await page.locator("#homeRoot[data-home-ready]").waitFor();
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.evaluate(() => sessionStorage.clear());
      await open(page, null, "held");
      await page.getByRole("combobox").fill("Transport");
      await page.getByRole("status").filter({ hasText: "Loading…" }).waitFor();
      await page.waitForFunction(() => typeof window.finishSearch === "function");
      if (close === "Escape") await page.getByRole("combobox").press("Escape");
      else await page.evaluate(() => window.dispatchEvent(new Event("doctorcre-session-invalidated")));
      await page.evaluate((payload) => window.finishSearch(payload), searchPayload);
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.locator("[data-quick-switcher]").count(), 0);
      assert.equal(await page.evaluate(() => sessionStorage.getItem("doctorcre.quick-switcher.recents.v1")), null);
    } finally {
      await browser.close();
    }
  });

test("search rejection retries immediately into full results and selection follows current results", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(server.url);
    await page.getByRole("button", { name: "Quick switcher" }).waitFor();
    await page.evaluate(async () => {
      const { openQuickSwitcher }: QuickSwitcherModule = await import(String("/js/ui-quick-switcher.generated.js"));
      let count = 0;
      openQuickSwitcher({
        opener: document.querySelector(".quick-switcher-toggle"),
        pages: [{ label: "Calendar", href: "/calendar" }],
        search: () =>
          ++count === 1
            ? Promise.reject(Error("Unavailable"))
            : new Promise((resolve) => {
                window.finishSearch = resolve;
              }),
      });
    });
    await page.getByRole("combobox").fill("Transport");
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "Loading…" }).waitFor();
    await page.waitForFunction(() => typeof window.finishSearch === "function");
    await page.evaluate((payload) => window.finishSearch(payload), searchPayload);
    await page.getByRole("option", { name: /Transport Deal.*Deal/ }).waitFor();
    assert.equal(await page.getByRole("combobox").getAttribute("aria-activedescendant"), "quick-option-0");
    await page.getByRole("combobox").press("ArrowDown");
    await page.getByRole("combobox").press("Enter");
    await page.waitForURL("**/clients?record=demo-client");
  } finally {
    await browser.close();
  }
});

async function shell(page: Page, state: { mode: FindMode }) {
  const reads = { find: 0, bulk: 0 };
  let releaseFind: (() => Promise<void>) | undefined;
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-switcher-session" } }),
  );
  await page.route("**/api/engine/find**", async (route) => {
    reads.find++;
    if (state.mode === "held") {
      releaseFind = () => route.fulfill({ json: searchPayload });
      return;
    }
    if (state.mode === "network") return route.abort("failed");
    if (state.mode === "http") return route.fulfill({ status: 503, json: { error: "synthetic_unavailable" } });
    if (state.mode === "denied") return route.fulfill({ status: 401, json: { error: "authentication_required" } });
    if (state.mode === "malformed") return route.fulfill({ json: { schema_version: "search.v1", deals: null } });
    if (state.mode === "empty")
      return route.fulfill({ json: { schema_version: "search.v1", deals: [], parties: [], files: [], emails: [] } });
    return route.fulfill({ json: searchPayload });
  });
  await page.route("**/api/v1/business/relationships**", (route) => {
    reads.bulk++;
    return route.fulfill({ status: 503, json: { error: "unexpected_bulk" } });
  });
  await page.route("**/mcp", (route) => {
    reads.bulk++;
    return route.fulfill({ status: 503, json: { error: "unexpected_bulk" } });
  });

  await page.goto(`${server.url}/search?mode=live`);
  await page.getByRole("button", { name: "Quick switcher" }).click();
  await page.getByRole("combobox").waitFor();
  assert.equal(reads.find, 0, "Opening Quick Switcher does not call /api/engine/find");
  assert.equal(reads.bulk, 0, "Opening Quick Switcher makes zero bulk fetches");
  return { reads, release: () => releaseFind };
}

async function status(page: Page, message: string | RegExp) {
  await page.locator('[data-quick-switcher] [role="status"]').filter({ hasText: message }).waitFor({ timeout: 15000 });
}

for (const failure of ["http", "network", "malformed"] as const)
  test(`shell keeps pages usable and Retry recovers after /api/engine/find ${failure} failure`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const state: { mode: FindMode } = { mode: failure };
      const { reads } = await shell(page, state);
      const input = page.getByRole("combobox");
      await input.fill("Calendar");
      await status(page, "Search unavailable.");
      await page.getByRole("option", { name: "Calendar Page", exact: true }).waitFor();
      assert.equal(reads.find, 1);
      assert.equal(reads.bulk, 0);

      state.mode = "ok";
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await page.getByRole("option", { name: /Transport Deal.*Deal/ }).waitFor();
      assert.equal(reads.find, 2);
      assert.equal(reads.bulk, 0);
    } finally {
      await browser.close();
    }
  });

for (const close of ["Escape", "outside", "invalidate", "denied"])
  test(`shell close fences late search reads after ${close}`, async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const state: { mode: FindMode } = { mode: close === "denied" ? "denied" : "held" };
      const { release } = await shell(page, state);
      await page.getByRole("combobox").fill("Transport");
      if (close === "denied") {
        await page.waitForURL("**/public-shell/session-ended.html");
        await page.getByRole("heading", { name: "Session ended" }).waitFor();
        assert.equal(await page.locator("[data-quick-switcher]").count(), 0);
        assert.equal(await page.evaluate(() => sessionStorage.getItem("doctorcre.quick-switcher.recents.v1")), null);
        return;
      }
      await status(page, "Loading…");
      await page.waitForFunction(() => true);
      if (close === "Escape") await page.getByRole("combobox").press("Escape");
      else if (close === "outside") await page.mouse.click(5, 5);
      else await page.evaluate(() => dispatchEvent(new Event("doctorcre-session-invalidated")));
      await page.getByRole("combobox").waitFor({ state: "detached" });
      const before = page.url();
      await release()?.().catch(() => {});
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.locator("[data-quick-switcher]").count(), 0);
      assert.equal(page.url(), before);
      if (close === "invalidate")
        assert.equal(await page.getByRole("button", { name: "Quick switcher" }).isDisabled(), true);
    } finally {
      await browser.close();
    }
  });

for (const theme of ["light", "dark"] as const)
  for (const width of [390, 1440])
    test(`server search results render cleanly in ${theme} at ${width}px`, async () => {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
        await shell(page, { mode: "ok" });
        await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
        await page.getByRole("combobox").fill("Transport");
        await page.getByRole("option", { name: /Transport Deal.*Deal/ }).waitFor();
        await page.getByRole("option", { name: /Transport LOI\.pdf.*File/ }).waitFor();
        await page.getByRole("option", { name: /Transport Counteroffer.*Email/ }).waitFor();
        const bounds = required(await page.locator("[data-quick-switcher]").boundingBox());
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
        mkdirSync("out/test-artifacts/quick-switcher-partial-read", { recursive: true });
        await page.screenshot({ path: `out/test-artifacts/quick-switcher-partial-read/${theme}-${width}.png` });
      } finally {
        await browser.close();
      }
    });
