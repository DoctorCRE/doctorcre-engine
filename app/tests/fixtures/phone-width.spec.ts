import assert from "node:assert/strict";
import { expect, test } from "@playwright/test";
import { navigationItems } from "../../src/ui/js/routes.ts";
import { ownedServer as startFixtureServer } from "../../test/fixture-probe.ts";

test.use({ viewport: { width: 390, height: 844 } });

let server: Awaited<ReturnType<typeof startFixtureServer>>;
test.beforeAll(async () => {
  server = await startFixtureServer();
});
test.afterAll(async () => {
  await server?.stop();
});

for (const { label, href } of navigationItems)
  for (const theme of ["light", "dark"]) {
    test(`${label} fits a phone in ${theme}`, async ({ page }) => {
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await page.goto(`${server.url}${href}`);
      await expect(page.getByRole("main")).toBeVisible();
      await expect(page.locator("#appShell")).toBeAttached();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.locator("body").evaluate(() => document.fonts.ready);
      const result = await page.evaluate(() => {
        const selectors =
          '[data-layout-slot="tabs"], [role="tablist"], [role="toolbar"], .app-section-tabs, .board-toolbar, .cal-toolbar, .cr-boards-toolbar, .queue-toolbar';
        const controls = [...document.querySelectorAll(selectors)].flatMap((group) => [
          ...group.querySelectorAll<HTMLElement>('button, a, [role="tab"]'),
        ]);
        const failures = [...new Set(controls)].flatMap((control) => {
          const rect = control.getBoundingClientRect();
          if (!rect.width || !rect.height || getComputedStyle(control).visibility !== "visible") return [];
          const lines = [];
          const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            if (!walker.currentNode.textContent?.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(walker.currentNode);
            for (const line of range.getClientRects()) if (line.width && line.height) lines.push(line);
          }
          const rows: { top: number; bottom: number }[] = [];
          for (const line of lines) {
            const row = rows.find((row) => line.top < row.bottom && line.bottom > row.top);
            if (row) {
              row.top = Math.max(row.top, line.top);
              row.bottom = Math.min(row.bottom, line.bottom);
            } else rows.push({ top: line.top, bottom: line.bottom });
          }
          let clipped =
            rect.left < -0.5 ||
            rect.right > innerWidth + 0.5 ||
            lines.some((line) => line.left < rect.left - 0.5 || line.right > rect.right + 0.5);
          for (let parent = control.parentElement; parent; parent = parent.parentElement) {
            if (!["hidden", "clip", "auto", "scroll"].includes(getComputedStyle(parent).overflowX)) continue;
            const bounds = parent.getBoundingClientRect();
            if (rect.left < bounds.left - 0.5 || rect.right > bounds.right + 0.5) clipped = true;
          }
          return clipped || rows.length > 1
            ? [{ label: control.textContent, left: rect.left, right: rect.right, lines: rows.length }]
            : [];
        });
        return { scrollWidth: document.documentElement.scrollWidth, viewport: innerWidth, failures };
      });
      expect.soft(result.scrollWidth, "document fits the viewport").toBeLessThanOrEqual(result.viewport);
      expect(result.failures, "toolbar controls fit and labels stay on one line").toEqual([]);
    });
  }

for (const width of [390, 1440])
  for (const theme of ["light", "dark"]) {
    test(`Local Deals layout at ${width} in ${theme}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await page.goto(`${server.url}/deals`);
      const view = (name: string) => page.locator(`#dealView [data-view="${name}"]`);
      await expect(view("board")).toHaveAttribute("aria-pressed", "true");
      await page.locator("body").evaluate(() => document.fonts.ready);
      await page.screenshot({ path: testInfo.outputPath(`local-deals-${width}-${theme}.png`), animations: "disabled" });
      // A phone shows only the grouped board; the List view is a computer's.
      if (width <= 760) {
        await expect(page.locator("#dealView")).toBeHidden();
        return;
      }
      await view("list").click();
      await expect(view("list")).toHaveAttribute("aria-pressed", "true");
      await view("board").click();
      await expect(view("board")).toHaveAttribute("aria-pressed", "true");
    });
  }

for (const width of [390, 1440])
  for (const theme of ["light", "dark"]) {
    test.describe(`Shared shell at ${width} in ${theme}`, () => {
      test.use({ viewport: { width, height: 900 } });
      test.beforeEach(async ({ page }) => {
        await page.addInitScript(
          (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
          theme,
        );
      });

      test(width === 390 ? "page tabs have their own row" : "page controls sit in the 40px band", async ({ page }) => {
        await page.goto(`${server.url}/deals`);
        const search = page.getByRole("button", { name: /Search and quick switcher/ });
        await expect(search).toBeVisible();
        await expect(page.locator("#boardChips button").first()).toBeVisible();
        const views = page.getByRole("region", { name: "Page controls" });
        await expect(views.locator("#boardChips")).toBeVisible();
        if (width !== 390) {
          const viewBox = await views.boundingBox();
          assert.ok(viewBox, "the page controls have a bounding box");
          expect(viewBox.height, "the band is always 40px").toBe(40);
          return;
        }
        const [viewBox, searchBox] = await Promise.all([views.boundingBox(), search.boundingBox()]);
        assert.ok(viewBox && searchBox, "page controls and search have bounding boxes");
        expect(searchBox.y + searchBox.height, "Search fits above the page tabs").toBeLessThanOrEqual(viewBox.y);
        expect(viewBox.height, "Deals tabs stay compact").toBeLessThanOrEqual(170);
      });

      test("only phone navigation reserves space at the bottom", async ({ page }) => {
        await page.goto(`${server.url}/deals`);
        await expect(page.locator("#boardAsOf")).toHaveText(/^Updated /);
        expect(await page.locator("body").evaluate((body) => parseFloat(getComputedStyle(body).paddingBottom))).toBe(
          width === 390 ? 56 : 0,
        );
      });
    });
  }
