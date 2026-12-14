import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { chromium } from "./browser-harness.mjs";
import { chooseFilter, routeLeads } from "./leads-browser-fixture.mjs";

const renderedText = "innerText";

for (const width of [390, 800, 1280])
  for (const theme of ["dark", "light"] satisfies ("light" | "dark")[]) {
    test(`Lead filters and records precede supporting panels at ${width}px ${theme}`, async (t) => {
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await routeLeads(page);
      await page.goto("http://localhost/leads");
      await page.getByRole("button", { name: "Show territory", exact: true }).click();
      await page.locator(".market-marker").first().waitFor();
      if (process.env.UI_SCREENSHOT_DIR) {
        await mkdir(process.env.UI_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({ path: `${process.env.UI_SCREENSHOT_DIR}/leads-${width}-${theme}.png`, fullPage: true });
        await page.screenshot({ path: `${process.env.UI_SCREENSHOT_DIR}/leads-${width}-${theme}-viewport.png` });
      }
      assert.equal(await page.locator("#leadSearch").isVisible(), true, "search is available in the main page");
      const controlsFit = await page.locator(".leads-band").evaluate((node) => {
        const box = node.getBoundingClientRect();
        return [...node.querySelectorAll("input, select, button")].every((child) => {
          const bounds = child.getBoundingClientRect();
          return bounds.width === 0 || (bounds.left >= box.left && bounds.right <= box.right);
        });
      });
      assert.equal(controlsFit, true, "the band fits the available width");
      {
        const positions = await page.evaluate(() => {
          const top = (selector: string) => {
            const element = document.querySelector(selector);
            if (!element) throw Error(`Missing element ${selector}`);
            return element.getBoundingClientRect().top;
          };
          return {
            "#leadSearch": top("#leadSearch"),
            "#leadBoard [data-lead-id]": top("#leadBoard [data-lead-id]"),
            ".territory": top(".territory"),
          };
        });
        assert.ok(positions["#leadSearch"] < positions["#leadBoard [data-lead-id]"], JSON.stringify(positions));
        assert.ok(positions["#leadBoard [data-lead-id]"] < 700, "matching records start on the first screen");
        assert.ok(
          positions["#leadBoard [data-lead-id]"] < positions[".territory"],
          "matching records precede territory",
        );
      }

      await chooseFilter(page, "stage", "qualified");
      assert.equal(await page.locator("#leadCount")[renderedText](), "1 lead");
      assert.equal(await page.locator("#filterSummary")[renderedText](), "1 matching lead");
      assert.equal(await page.locator("#hotLeads").count(), 0);
      if (process.env.UI_SCREENSHOT_DIR)
        await page.screenshot({
          path: `${process.env.UI_SCREENSHOT_DIR}/qualified-${width}-${theme}.png`,
          fullPage: true,
        });
      await page.locator("#leadBoard .lead-open").first().click();
      await page.locator("#detailStage").waitFor();
      if (process.env.UI_SCREENSHOT_DIR)
        await page.screenshot({
          path: `${process.env.UI_SCREENSHOT_DIR}/detail-${width}-${theme}.png`,
          fullPage: true,
        });
      const detailLayout = await page.locator("#detailBody").evaluate((node) => {
        const score = node.querySelector(".detail-score");
        const stage = node.querySelector("#detailStage");
        const contact = [...node.querySelectorAll("h3")].find((heading) => heading.textContent === "Contact");
        if (!score || !stage || !contact) throw Error("Missing score, stage action, or contact heading");
        return {
          scoreTop: score.getBoundingClientRect().top,
          stageTop: stage.getBoundingClientRect().top,
          contactTop: contact.getBoundingClientRect().top,
          panelsAreFlat: [...node.querySelectorAll(".detail-panel")].every((panel) => {
            const style = getComputedStyle(panel);
            return (
              style.backgroundColor === "rgba(0, 0, 0, 0)" &&
              parseFloat(style.borderLeftWidth) === 0 &&
              parseFloat(style.borderRadius) === 0
            );
          }),
        };
      });
      assert.ok(
        detailLayout.scoreTop < detailLayout.contactTop && detailLayout.stageTop < detailLayout.contactTop,
        "score and stage action lead the detail",
      );
      assert.equal(detailLayout.panelsAreFlat, true, "detail groups use spacing and dividers instead of nested cards");
      const detailText = await page.locator("#detailBody")[renderedText]();
      assert.doesNotMatch(
        detailText,
        /[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i,
        "human details do not expose raw record UUIDs",
      );
      const sizes = await page
        .locator(".history small")
        .evaluateAll((nodes) => nodes.map((node) => parseFloat(getComputedStyle(node).fontSize)));
      // The small step of the type scale is 12px with a pointer and 13px on a touch screen.
      assert.ok(
        sizes.every((size) => size >= 12),
        JSON.stringify(sizes),
      );
      await page.locator("#closeDetail").click();
      await page.locator("#leadSearch").fill("no-synthetic-result");
      assert.equal(await page.locator("#leadBoard [data-lead-id]").count(), 0);
      assert.equal(await page.locator("#filterSummary")[renderedText](), "0 matching leads");
      if (process.env.UI_SCREENSHOT_DIR)
        await page.screenshot({ path: `${process.env.UI_SCREENSHOT_DIR}/empty-${width}-${theme}.png`, fullPage: true });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    });
  }
