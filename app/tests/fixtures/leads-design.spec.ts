import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { routeLeads } from "../../test/leads-browser-fixture.mjs";
import { targetFloor } from "./target-floor.ts";

for (const width of [1440, 390])
  for (const theme of ["light", "dark"] as const)
    test.describe(`${width} ${theme}`, () => {
      test.use({ hasTouch: width <= 760 });
      test(`Leads has flat framing and reachable territory at ${width}px ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
        await page.addInitScript(
          (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
          theme,
        );
        await routeLeads(page);
        await page.goto("http://localhost/leads");
        await page.locator("#leadBoard [data-open]").first().waitFor();
        const capture = async (name: string) => {
          if (!process.env.LEADS_DESIGN_DIR) return;
          await mkdir(process.env.LEADS_DESIGN_DIR, { recursive: true });
          await page.screenshot({
            path: `${process.env.LEADS_DESIGN_DIR}/${width}-${theme}-${name}.png`,
            fullPage: true,
          });
          await page.screenshot({ path: `${process.env.LEADS_DESIGN_DIR}/${width}-${theme}-${name}-viewport.png` });
        };
        await capture("leads");
        const framing = await page.locator("#leadBoard .stage-column").evaluateAll((columns) =>
          columns.map((column) => {
            const style = getComputedStyle(column);
            return [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].every(
              (value) => parseFloat(value) > 0,
            );
          }),
        );
        expect.soft(framing.some(Boolean), "stage columns have no surrounding outline").toBe(false);
        const accents = await page.locator("button, a").evaluateAll((nodes) => {
          const probe = document.createElement("span");
          probe.style.backgroundColor = "var(--accent)";
          document.body.append(probe);
          const accent = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return nodes.filter((node) => {
            const rect = node.getBoundingClientRect();
            return (
              rect.width &&
              rect.height &&
              rect.bottom > 0 &&
              rect.top < innerHeight &&
              getComputedStyle(node).backgroundColor === accent
            );
          }).length;
        });
        expect.soft(accents, "at most one visible primary action").toBeLessThanOrEqual(1);
        expect
          .soft(await page.locator("#hotLeads, .hot-row").count(), "the board is the only ranked lead list")
          .toBe(0);
        if (width >= 1024) {
          const region = await page.locator(".territory").boundingBox();
          assert.ok(region, "territory has a bounding box");
          expect
            .soft(region.y + Math.min(region.height, 120), "desktop shows territory on the first screen")
            .toBeLessThanOrEqual(1000);
        } else {
          // A phone shows one list grouped by stage, and Territory docks under it.
          await page.locator(".territory").scrollIntoViewIfNeeded();
          await expect(page.getByRole("heading", { name: "Territory", exact: true })).toBeInViewport();
        }
        await page.getByRole("button", { name: "Show territory", exact: true }).click();
        await page.locator(".market-marker").first().waitFor();
        await page.locator(".territory").scrollIntoViewIfNeeded();
        await capture("territory");
        const targets = await page.locator(".market-marker, #marketCounts button").evaluateAll((nodes) =>
          nodes.map((node) => {
            const r = node.getBoundingClientRect();
            return { width: r.width, height: r.height };
          }),
        );
        expect.soft(targets.length).toBeGreaterThan(0);
        const floor = targetFloor(width);
        expect
          .soft(
            targets.every((r) => r.width >= floor && r.height >= floor),
            `map and market targets are at least ${floor}px`,
          )
          .toBe(true);
        expect
          .soft(
            await page.getByRole("button", { name: "Territory shown", exact: true }).isVisible(),
            "loaded map does not leave a disabled heading action",
          )
          .toBe(false);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      });
    });
