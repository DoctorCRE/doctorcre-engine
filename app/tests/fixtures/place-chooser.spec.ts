import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { routeLeads } from "../../test/leads-browser-fixture.ts";
import { lead, workspace } from "../../test/leads-workspace-fixture.ts";

for (const width of [1440, 390])
  for (const theme of ["light", "dark"]) {
    test(`place chooser at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript(
        (theme) => localStorage.setItem("dealroom-theme", theme === "dark" ? "night" : "light"),
        theme,
      );
      await routeLeads(page, {
        getBoard: () => ({ ...workspace(), leads: Array.from({ length: 6 }, (_, i) => lead(i + 1)) }),
      });
      await page.route("**/maplibre-gl.mjs{,?v=*}", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: `
      export * from './maplibre-gl.mjs?provider';
      import { Map as ProviderMap } from './maplibre-gl.mjs?provider';
      export class Map extends ProviderMap {
        constructor(options) { super(options); globalThis.leadsRenderer = this; }
      }
    `,
        }),
      );
      await page.goto("http://localhost/leads");
      await page.getByRole("button", { name: "Show territory", exact: true }).click();
      const marker = page.locator(".market-marker");
      await marker.waitFor();
      await page.evaluate(() => {
        const renderer: unknown = Reflect.get(globalThis, "leadsRenderer");
        if (
          typeof renderer !== "object" ||
          renderer === null ||
          !("jumpTo" in renderer) ||
          typeof renderer.jumpTo !== "function"
        ) {
          throw new Error("The fixture map renderer must expose jumpTo");
        }
        renderer.jumpTo({ center: [-87.191242, 30.440989], zoom: 11 });
      });
      if (width === 390) {
        const point = await marker.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const y = innerHeight - 120;
          window.scrollBy({ top: rect.top + rect.height / 2 - y, behavior: "instant" });
          const scrolled = node.getBoundingClientRect();
          return { x: scrolled.left + scrolled.width / 2, y: scrolled.top + scrolled.height / 2 };
        });
        await page.mouse.click(point.x, point.y);
      } else {
        await marker.click();
      }
      const chooser = page.getByRole("region", { name: "Leads in this place", exact: true });
      await expect(chooser).toBeVisible();
      if (width === 390) {
        const visibleRows = await chooser.locator("[data-map-lead]").evaluateAll(
          (rows) =>
            rows.filter((row) => {
              const rect = row.getBoundingClientRect();
              if (!row.parentElement) throw new Error("The lead row must have a parent");
              const list = row.parentElement.getBoundingClientRect();
              return rect.top >= list.top && rect.bottom <= list.bottom;
            }).length,
        );
        expect(visibleRows, "fully visible member rows").toBeGreaterThanOrEqual(4);
        await page.waitForFunction(() => {
          const map = document.getElementById("territoryMap");
          const canvas = map?.querySelector("canvas");
          if (!map || !canvas) throw new Error("The territory map and canvas must be present");
          return canvas.clientHeight === map.clientHeight;
        });
        expect(
          await marker.evaluate((node) => {
            const rect = node.getBoundingClientRect();
            return document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === node;
          }),
          "selected place marker is unobscured",
        ).toBe(true);
      }
      await mkdir("out/test-artifacts/place-chooser", { recursive: true });
      await page.locator(".territory").screenshot({ path: `out/test-artifacts/place-chooser/${width}-${theme}.png` });
    });
  }
