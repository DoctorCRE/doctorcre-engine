import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import type { Locator } from "playwright";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

async function renderedText(locator: Locator): Promise<string> {
  await locator.waitFor({ state: "attached" });
  const texts = await locator.allInnerTexts();
  const [text] = texts;
  if (texts.length !== 1 || text === undefined) throw Error("Expected one element for rendered text");
  return text;
}

for (const width of [390, 1280])
  for (const theme of ["dark", "light"]) {
    test(`Account phases stay complete at ${width}px ${theme}`, async (t) => {
      const server = await fixtureServer();
      t.after(() => server.close());
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
      const shot = async (name: string) => {
        if (!process.env.UI_SCREENSHOT_DIR) return;
        await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: `${process.env.UI_SCREENSHOT_DIR}/${name}-${width}-${theme}.png`,
          fullPage: true,
        });
        await page.screenshot({ path: `${process.env.UI_SCREENSHOT_DIR}/${name}-${width}-${theme}-viewport.png` });
      };
      await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
      const card = page.locator(".account-card").first();
      await card.waitFor();
      const accountName = await renderedText(card.locator("h2"));
      const owner = await card.locator(".account-owner").getAttribute("title");
      await shot("accounts");
      const actionOffset = await card.evaluate((node) => {
        const action = node.querySelector(".account-next-action");
        if (!action) throw Error("Missing next account action");
        return action.getBoundingClientRect().top - node.getBoundingClientRect().top;
      });
      assert.ok(actionOffset <= 160, `account action starts ${actionOffset}px into the card`);
      assert.match(await renderedText(card), /Open account/);
      await card.click();
      const board = page.locator("#accountKanban");
      await board.waitFor();
      await shot("detail");
      const phases = await board.locator(".account-stage h3").allTextContents();
      assert.deepEqual(
        phases.map((label) => label.replace(/\d+$/, "")),
        ["Prospects", "Research", "Site Selection", "Negotiating", "Legal", "Due Diligence", "Closing"],
      );
      assert.equal(await card.getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator("h1").count(), 1, "the account is named once, in the top bar");
      assert.equal(await renderedText(page.locator("#workspaceTitle")), accountName);
      assert.equal(await renderedText(page.locator("#ownerButton")), owner);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    });
  }
