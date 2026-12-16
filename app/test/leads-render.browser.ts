import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import type { Locator } from "playwright";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.mjs";
import { chromium, returnToTab } from "./browser-harness.mjs";
import { chooseFilter, routeLeads } from "./leads-browser-fixture.mjs";
import { id, workspace } from "./leads-workspace-fixture.mjs";
import { required } from "./test-values.ts";

function renderedText(locator: Locator) {
  return locator.evaluate((element, property: "innerText") => {
    if (!(element instanceof HTMLElement)) throw Error("Expected an HTML element for rendered text");
    return element[property];
  }, "innerText");
}

for (const width of [1440, 390])
  test(`Leads rendered board, map and wide popup fit ${width}px with automatic freshness`, async (t) => {
    const browser = await chromium.launch({
      args: [...CHROMIUM_SAFETY_ARGS, "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 960 }, reducedMotion: "reduce" });
    await page.clock.install({ time: new Date("2026-10-01T16:00:00Z") });
    const errors: string[] = [],
      writes: unknown[] = [];
    let board = workspace(),
      reads = 0;
    page.on("pageerror", (e) => errors.push(e.message));
    const routes = { getBoard: () => board, onRead: () => reads++, onWrite: (p: unknown) => writes.push(p) };
    await routeLeads(page, routes);
    await page.goto("http://localhost/leads");
    await page
      .locator("#leadBoard [data-lead-id]")
      .first()
      .waitFor({ state: "attached" })
      .catch(async (e) => {
        console.log(
          await page
            .locator("#leadBoardError")
            .textContent()
            .catch(() => "page unresponsive"),
          reads,
          errors,
        );
        throw e;
      });
    await page.getByRole("button", { name: "Show territory", exact: true }).click();
    await page.locator(".market-marker").first().waitFor({ state: "attached" });
    const leads = page.locator("#leadBoard [data-lead-id]"),
      shown = await leads.count();
    assert.equal(await page.locator(".hot-row").count(), 0);
    if (width === 1440) {
      assert.equal(await page.locator(".stage-column").count(), 5);
      const lanes = await page
        .locator(".stage-column")
        .evaluateAll((nodes) =>
          nodes.map((n) => [n.dataset.stage, Math.round(n.getBoundingClientRect().width)] as const),
        );
      assert.ok(
        lanes.every(([, laneWidth]) => laneWidth >= 172),
        `lanes keep 172px or more beside the pane: ${JSON.stringify(lanes)}`,
      );
    }
    const layout = await page.evaluate(() => ({
      width: innerWidth,
      scroll: document.documentElement.scrollWidth,
      cards: [...document.querySelectorAll("#leadBoard [data-lead-id]")].map((e) => e.getBoundingClientRect().right),
    }));
    assert.ok(layout.scroll <= layout.width, JSON.stringify(layout));
    if (width === 390) assert.ok(layout.cards.every((r) => r <= width));
    const before = reads;
    Object.assign(required(board.leads[0]), { doctor_name: "Dr. Example Updated" });
    await returnToTab(page);
    await leads.filter({ hasText: "Dr. Example Updated" }).first().waitFor();
    assert.ok(reads > before);
    assert.equal(writes.length, 0, "refresh never writes");
    assert.equal(await leads.first().evaluate((e) => getComputedStyle(e).animationName), "none");
    if (process.env.W3_SCREENSHOT_DIR) {
      await mkdir(process.env.W3_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: `${process.env.W3_SCREENSHOT_DIR}/leads-${width}.png`, fullPage: true });
    }
    const cluster = page.getByRole("button", { name: /Zoom to markets/ });
    assert.equal(await renderedText(cluster), "12", "the nearby markets cluster excludes Nurture on both screens");
    assert.equal(await page.getByRole("button", { name: "1 in Nurture", exact: true }).isVisible(), true);
    const gulfBreeze = page.getByRole("button", { name: "Gulf Breeze, FL: 1 leads · 1 need action", exact: true });
    await cluster.click();
    await gulfBreeze.click();
    await page.locator("#closeDetail").click();
    await page.waitForFunction(() => {
      const root = document.getElementById("territoryMap");
      return root && root.querySelector("canvas")?.clientWidth === root.clientWidth;
    });
    assert.equal(await page.locator("#marketFilter").inputValue(), "", "opening a record preserves filters");
    assert.equal(await leads.count(), shown);
    assert.equal(
      await page.locator('#leadBoard [data-lead-id]:has(.lead-open[aria-pressed="true"])').getAttribute("data-lead-id"),
      id(8),
    );
    const position = await gulfBreeze.evaluate((e) => e.style.transform);
    const canvas = await page.locator("#territoryMap canvas").elementHandle();
    await chooseFilter(page, "market", "Gulf Breeze, FL");
    assert.equal(await leads.count(), 1);
    await chooseFilter(page, "market", "");
    assert.equal(await leads.count(), shown);
    assert.ok(await canvas.evaluate((e) => e.isConnected), "filter updates preserve the map instance");
    assert.equal(
      await gulfBreeze.evaluate((e) => e.style.transform),
      position,
      "filter updates preserve the zoomed territory",
    );
    await page.locator(".lead-open").first().click();
    await page.locator("#detailStage").waitFor();
    const box = required(await page.locator("#leadDetail").boundingBox());
    assert.ok(
      width === 1440 ? Math.round(box.width) === 400 : box.width >= width - 32,
      `docked pane or full-width sheet: ${box.width}`,
    );
    await page.locator("#detailBody .plan-details > summary").click();
    assert.match(await renderedText(page.locator("#detailBody")), /Original synthetic entry/);
    if (process.env.W3_SCREENSHOT_DIR)
      await page.screenshot({ path: `${process.env.W3_SCREENSHOT_DIR}/lead-detail-${width}.png` });
    await page.locator("#detailStage").selectOption("engaged");
    await page.locator(".stage-proposal").waitFor();
    const prompt = required(await page.locator("#stageDialog").boundingBox());
    assert.ok(prompt.width >= Math.min(680, width - 32));
    assert.equal(await page.locator("#stageQuestions textarea").count(), 0);
    assert.equal(await page.locator(".stage-evidence li").count(), 2);
    assert.equal(writes.length, 0, "opening a stage prompt never records a move");
    if (process.env.W3_SCREENSHOT_DIR)
      await page.screenshot({ path: `${process.env.W3_SCREENSHOT_DIR}/stage-prompt-${width}.png` });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
  });
