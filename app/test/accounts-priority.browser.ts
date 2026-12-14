import assert from "node:assert/strict";
import test from "node:test";
import type { Browser, BrowserContextOptions, Locator, Page } from "playwright";
import { isRecord } from "../src/ui/home/record.ts";
import { chromium, WAIT_MS } from "./browser-harness.mjs";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

async function renderedText(locator: Locator): Promise<string> {
  await locator.waitFor({ state: "attached" });
  const texts = await locator.allInnerTexts();
  const [text] = texts;
  if (texts.length !== 1 || text === undefined) throw Error("Expected one element for rendered text");
  return text;
}

type AccountBrowser = Pick<Browser, "newPage" | "close">;
type FixtureServer = Awaited<ReturnType<typeof fixtureServer>>;

function dealSeed(value: unknown): Record<string, unknown> & { deals: Record<string, unknown>[] } {
  if (!isRecord(value) || !Array.isArray(value.deals) || !value.deals.every(isRecord)) {
    throw Error("Invalid fixture deal seed");
  }
  return { ...value, deals: value.deals };
}

async function accountFixture(
  t: { after(hook: () => Promise<void>): void },
  options: BrowserContextOptions,
  engine: { launch(): Promise<AccountBrowser> } = chromium,
  serve = fixtureServer,
) {
  const server = await serve();
  let browser: AccountBrowser | undefined;
  let page: Page | undefined;
  t.after(async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const openedPage = page;
      if (openedPage)
        await Promise.race([
          (async () => {
            await openedPage.waitForLoadState("networkidle");
            await openedPage.unrouteAll({ behavior: "wait" });
          })(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("Accounts fixture routes did not drain")), WAIT_MS);
          }),
        ]);
    } finally {
      clearTimeout(timer);
      try {
        await browser?.close();
      } finally {
        await server.close();
      }
    }
  });
  browser = await engine.launch();
  page = await browser.newPage(options);
  return { server, page };
}

for (const failure of ["launch", "newPage"]) {
  test(`Accounts fixture closes acquired resources when ${failure} fails`, async () => {
    const cleanup: (() => Promise<void>)[] = [];
    const acquired: { server?: FixtureServer } = {};
    let browserClosed = false;
    const startupError = new Error(`injected ${failure} failure`);
    const engine = {
      async launch() {
        if (failure === "launch") throw startupError;
        return {
          async newPage() {
            throw startupError;
          },
          async close() {
            browserClosed = true;
          },
        };
      },
    };
    try {
      await assert.rejects(
        accountFixture({ after: (hook) => cleanup.push(hook) }, {}, engine, async () => {
          acquired.server = await fixtureServer();
          return acquired.server;
        }),
        (error) => error === startupError,
      );
      for (const hook of cleanup) await hook();
      if (!acquired.server) throw Error("Fixture server was not acquired");
      await assert.rejects(fetch(acquired.server.origin), "failed setup stops its fixture server");
      assert.equal(browserClosed, failure === "newPage", "an acquired browser closes too");
    } finally {
      await acquired.server?.close();
    }
  });
}

for (const width of [390, 1280])
  for (const theme of ["dark", "light"]) {
    test(`Account opens with the oldest overdue action at ${width}px ${theme}`, async (t) => {
      const { server, page } = await accountFixture(t, { viewport: { width, height: 900 }, reducedMotion: "reduce" });
      await page.clock.setFixedTime(new Date("2026-10-19T15:00:00Z"));
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
      await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
      await page.locator(".account-card").first().click();
      const summary = page.locator("#stats");
      assert.match(await renderedText(summary), /Next overdue action/);
      const nextAction = summary.getByRole("button");
      assert.match(await renderedText(nextAction), /Review sample documents/);
      assert.match(await renderedText(nextAction), /Demo Vision Center/);
      assert.match(await renderedText(summary), /5 overdue dates/);
      assert.equal(await renderedText(page.locator("#focusStrip")), "");
      assert.ok(
        await nextAction.evaluate((node) => node.getBoundingClientRect().bottom < innerHeight),
        "next action fits the first phone viewport",
      );
      await nextAction.click();
      await page.waitForURL("**/deals?deal=*");
      await page.locator("#detailUpdateForm").waitFor();
      assert.match(await renderedText(page.locator("#panelTitle")), /Demo Vision Center/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    });
  }

for (const width of [390, 1280])
  for (const theme of ["dark", "light"]) {
    test(`Empty account search keeps the query and recovery in the workspace at ${width}px ${theme}`, async (t) => {
      const { server, page } = await accountFixture(t, { viewport: { width, height: 900 }, reducedMotion: "reduce" });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
      await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
      await page.locator(".account-card").first().click();
      await page.locator("#search").fill("zz-no-synthetic-match");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Escape");
      assert.match(await renderedText(page.locator("#emptyState")), /zz-no-synthetic-match/);
      assert.equal(await page.locator("#stats").isVisible(), false, "empty results have no zero-value dashboard");
      const clear = page.locator("#emptyState").getByRole("button", { name: "Clear search", exact: true });
      assert.equal(await clear.isVisible(), true);
      await clear.click();
      await page.locator("#accountKanban .card-open").first().waitFor();
      assert.equal(await page.locator("#search").inputValue(), "");
      assert.equal(await page.locator("#emptyState").isVisible(), false);
      assert.equal(await page.locator("#stats").isVisible(), true);
      assert.equal(
        await page.evaluate(() => document.activeElement?.id),
        "workspaceTitle",
        "recovery restores focus to the account heading",
      );
    });
  }

test("Clearing an empty portfolio search returns focus to the account card", async (t) => {
  const { server, page } = await accountFixture(t, { viewport: { width: 390, height: 900 }, reducedMotion: "reduce" });
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
  await page.locator(".account-card").first().waitFor();
  await page.locator("#search").fill("zz-no-synthetic-match");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  await page.locator("#emptyState").getByRole("button", { name: "Clear search", exact: true }).click();
  await page.locator(".account-card").first().waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-account")), "demo-account-001");
});

for (const reverse of [false, true]) {
  test(`Account fallback agrees with the portfolio regardless of input order (reversed=${reverse})`, async (t) => {
    const { server, page } = await accountFixture(t, {
      viewport: { width: 1280, height: 900 },
      reducedMotion: "reduce",
    });
    await page.clock.setFixedTime(new Date("2026-10-19T15:00:00Z"));
    await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
    await page.route("**/data/board-seed.json", async (route) => {
      const seed = dealSeed(await (await route.fetch()).json());
      seed.deals = seed.deals.slice(0, 5).map((deal) => ({ ...deal, attention: null, next_date: "2026-11-30" }));
      const [later, , sooner, tied, undated] = seed.deals;
      if (!later || !sooner || !tied || !undated) throw Error("Missing seed deals for action ordering");
      Object.assign(later, { next_step: "Later action" });
      Object.assign(sooner, {
        name: "Demo Same Name",
        next_date: "2026-10-20",
        next_step: "Sooner flagged action",
        attention: { reason: "A suggestion has waited 2 days.", since: "2026-10-19" },
      });
      Object.assign(tied, { name: "Demo Same Name", next_date: "2026-10-20", next_step: "Tied action" });
      Object.assign(undated, {
        next_date: null,
        next_step: "Undated flagged action",
        attention: { reason: "A suggestion has waited 2 days.", since: "2026-10-19" },
      });
      if (reverse) seed.deals.reverse();
      await route.fulfill({ json: seed });
    });
    await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
    const card = page.locator(".account-card").first();
    assert.equal(await page.title(), "Deals · DoctorCRE");
    assert.equal(await renderedText(card.locator(".account-next-action span").first()), "Next step");
    const cardAction = await renderedText(card.locator(".account-next-action strong"));
    await card.click();
    assert.equal(await renderedText(page.locator("#stats .next-action-label")), "Next step");
    const action = page.locator("#stats .next-account-action");
    const accountAction = await renderedText(action.locator("strong"));
    assert.deepEqual(
      { cardAction, accountAction },
      {
        cardAction: "Sooner flagged action",
        accountAction: "Sooner flagged action",
      },
    );
    await action.click();
    await page.waitForURL(
      (url) =>
        url.pathname === "/deals" &&
        url.searchParams.get("deal") === "d03" &&
        url.searchParams.get("mode") === "fixture",
    );
    await page.locator("#panelTitle").getByText("Demo Same Name", { exact: true }).waitFor();
    await page.locator("#workspace-overview").getByText("Sooner flagged action", { exact: true }).waitFor();
  });
}

test("national account search results show the next action and latest activity", async (t) => {
  const { server, page } = await accountFixture(t, { viewport: { width: 390, height: 844 } });
  await page.clock.setFixedTime(new Date("2026-10-29T15:00:00Z"));
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/data/board-seed.json", async (route) => {
    const seed = dealSeed(await (await route.fetch()).json());
    const deal = seed.deals[0];
    if (!deal || typeof deal.id !== "string") throw Error("Fixture deal is missing an ID");
    Object.assign(deal, {
      next_step: "",
      next_date: null,
      email_actions: [
        {
          id: "detail-only",
          status: "open",
          owner: "joe",
          description: "Tour the sample property",
          due_on: "2026-10-30",
        },
      ],
    });
    seed.history = {
      ...(isRecord(seed.history) ? seed.history : {}),
      [deal.id]: [{ id: "sent-proposal", summary: "Sent the sample proposal", recorded_at: "2026-10-22T12:00:00Z" }],
    };
    await route.fulfill({ json: seed });
  });
  await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
  await page.locator(".account-card").first().click();
  await page.locator("#search").fill("Demo Dental North");
  const row = page.locator("#rows tr").filter({ hasText: "Tour the sample property" });
  assert.match((await row.textContent()) ?? "", /Next: Tour the sample property · Fri Oct 30/);
  assert.match((await row.textContent()) ?? "", /Last: Sent the sample proposal · Thu Oct 22/);
});
