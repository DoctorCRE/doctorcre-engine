import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import test from "node:test";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

async function accountPage(t: TestContext, { width = 1280 }: { width?: number } = {}) {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  await page.clock.install({ time: new Date("2026-10-19T15:00:00Z") });
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
  await page.locator(".account-card").first().waitFor();
  return page;
}

test("Add national account labels resolve uniquely to their editable fields", async (t) => {
  const page = await accountPage(t);
  await page.getByRole("button", { name: "Add national account" }).click();
  await page.locator("#formDialog").waitFor({ state: "visible" });
  const duplicates = await page.evaluate(() => {
    const ids = [...document.querySelectorAll("[id]")].map((node) => node.id);
    return ids.filter((id, index) => ids.indexOf(id) !== index);
  });
  assert.deepEqual(duplicates, [], "form and account context IDs must be unique");
  await page.getByLabel("Company name", { exact: true }).fill("Demo New Account");
  await page.getByLabel("Account owner", { exact: true }).selectOption("joe");
  assert.equal(await page.locator('#dialogBody input[name="name"]').inputValue(), "Demo New Account");
});

for (const recovery of [false, true])
  for (const interval of [60_000]) {
    test(`${recovery ? "Clear search" : "Deal card"} keeps keyboard focus after ${interval}ms refresh`, async (t) => {
      const page = await accountPage(t);
      await page.locator(".account-card").first().click();
      if (recovery) {
        await page.locator("#search").fill("zz-no-synthetic-match");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Escape");
      }
      const control = page.locator(recovery ? "[data-clear-search]" : "#accountKanban [data-open-deal]").first();
      await control.focus();
      const identity = await control.getAttribute(recovery ? "data-clear-search" : "data-open-deal");
      await page.clock.fastForward(interval);
      assert.equal(
        await control.evaluate((node) => document.activeElement === node),
        true,
        "refresh retains the same logical control",
      );
      assert.equal(await control.getAttribute(recovery ? "data-clear-search" : "data-open-deal"), identity);
    });
  }

test("Searching inside an account retains the account title and owner", async (t) => {
  const page = await accountPage(t);
  await page.locator(".account-card").first().click();
  const heading = await page.locator("#workspaceTitle").textContent();
  assert.equal(await page.locator("#ownerButton").isVisible(), true);
  await page.locator("#search").fill("Demo");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Escape");
  assert.ok((await page.locator("#rows tr").count()) > 0);
  assert.equal(await page.locator("#workspaceTitle").textContent(), heading);
  assert.equal(await page.locator("#ownerButton").isVisible(), true);
});

for (const query of ["Demo", "zz-no-synthetic-match"]) {
  test(`Returning to accounts clears search and restores the selected phone card for ${query}`, async (t) => {
    const page = await accountPage(t, { width: 390 });
    const card = page.locator(".account-card").first();
    const accountId = await card.getAttribute("data-account");
    await card.click();
    await page.locator("#search").fill(query);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await page.locator("#accountBack").click();
    assert.equal(
      await page.locator("#accountGrid").isVisible(),
      true,
      "return shows the account grid even with a search",
    );
    assert.equal(await page.locator("#search").inputValue(), "");
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-account")), accountId);
    await page.clock.fastForward(15000);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-account")), accountId);
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#ownerButton").isVisible(), true);
  });
}
