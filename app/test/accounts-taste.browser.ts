import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import type { TestContext } from "node:test";
import test from "node:test";
import type { Locator, Page } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

async function renderedText(locator: Locator): Promise<string> {
  await locator.waitFor({ state: "attached" });
  const texts = await locator.allInnerTexts();
  const [text] = texts;
  if (texts.length !== 1 || text === undefined) throw Error("Expected one element for rendered text");
  return text;
}

async function accountPage(t: TestContext, width: number, theme: string) {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  await page.clock.setFixedTime(new Date("2026-10-19T15:00:00Z"));
  await page.addInitScript(
    (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
    theme,
  );
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
  await page.locator(".account-card").first().waitFor();
  return page;
}

async function screenshot(page: Page, name: string, width: number, theme: string) {
  if (!process.env.UI_SCREENSHOT_DIR) return;
  await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${process.env.UI_SCREENSHOT_DIR}/${name}-${width}-${theme}.png` });
}

for (const width of [390, 1280])
  for (const theme of ["dark", "light"]) {
    test(`Portfolio card leads with the oldest overdue action at ${width}px ${theme}`, async (t) => {
      const page = await accountPage(t, width, theme);
      const card = page.locator(".account-card").first();
      await screenshot(page, "cards", width, theme);
      const urgency = card.locator(".account-next-action");
      assert.equal(await urgency.count(), 1, "the card names one next action");
      assert.match(await renderedText(urgency), /Review sample documents/);
      assert.match(await renderedText(urgency), /Jan 18 · 274d overdue/);
      const sizes = await card.evaluate((node) => {
        const action = node.querySelector(".account-next-action strong");
        const metric = node.querySelector(".account-metrics b");
        if (!action || !metric) throw Error("Missing action or metric");
        return {
          action: parseFloat(getComputedStyle(action).fontSize),
          metric: parseFloat(getComputedStyle(metric).fontSize),
        };
      });
      assert.equal(await card.locator(".account-flow-labels").isVisible(), false);
      assert.ok(sizes.action > sizes.metric, "action dominates supporting counts");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    });

    test(`Opening an overdue deal shows its checklist title and due chip above the update at ${width}px ${theme}`, async (t) => {
      const page = await accountPage(t, width, theme);
      const account = page.locator(".account-card").first();
      const description = await renderedText(account.locator(".account-next-action strong"));
      await account.click();
      await screenshot(page, "account", width, theme);
      await page.locator("#accountKanban").getByRole("button", { name: "Demo Vision Center" }).click();
      await page.waitForURL("**/deals?deal=*");
      await page.locator("#detailUpdateForm").waitFor();
      await screenshot(page, "record", width, theme);
      const snapshot = page.locator(".deal-opening-snapshot");
      assert.equal(await snapshot.count(), 1, "the opening snapshot retains the selected action");
      assert.match(await renderedText(snapshot), new RegExp(description));
      assert.equal(await snapshot.getByRole("button", { name: description, exact: true }).count(), 1);
      assert.match(await renderedText(snapshot), /Overdue action/);
      assert.equal(
        await snapshot.locator("time").getAttribute("datetime"),
        "2026-01-18",
        "the opening retains the selected action due date",
      );
      const order = await page.evaluate(() => {
        const snapshot = document.querySelector(".deal-opening-snapshot");
        const update = document.querySelector("#detailUpdateForm");
        if (!snapshot || !update) throw Error("Missing opening snapshot or update form");
        return {
          snapshotBeforeUpdate: Boolean(snapshot.compareDocumentPosition(update) & Node.DOCUMENT_POSITION_FOLLOWING),
          actionVisible: snapshot.getBoundingClientRect().bottom < innerHeight,
        };
      });
      assert.deepEqual(order, { snapshotBeforeUpdate: true, actionVisible: true });
      assert.equal(await page.locator(".deal-updates").count(), 0, "an account action without notes omits Updates");
      assert.equal(await page.locator("#dealUpdate").getAttribute("placeholder"), null);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    });
  }

for (const theme of ["dark", "light"]) {
  test(`Account columns stay readable beside the workspace tools in ${theme}`, async (t) => {
    const page = await accountPage(t, 1280, theme);
    await page.locator(".account-card").first().click();
    assert.equal(await page.getByRole("button", { name: "Workspace sidebar", exact: true }).count(), 0);
    await screenshot(page, "columns", 1280, theme);
    const headings = page.locator("#accountKanban .account-stage > h3");
    assert.match((await headings.allTextContents()).join(" "), /Prospects.*Research.*Closing/);
    const clipped = await headings.evaluateAll((nodes) =>
      nodes
        .filter((node) => node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight)
        .map((node) => node.textContent),
    );
    assert.deepEqual(clipped, [], "stage headings fit their columns");
    const links = page.locator("#accountKanban .card-open");
    assert.ok((await links.count()) > 0);
    assert.deepEqual(
      await links.evaluateAll((nodes) =>
        nodes.filter((node) => node.scrollWidth > node.clientWidth).map((node) => node.textContent),
      ),
      [],
      "deal names fit their cards",
    );
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  });
}
