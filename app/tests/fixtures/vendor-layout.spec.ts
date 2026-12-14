import assert from "node:assert/strict";
import { expect, test } from "@playwright/test";
import { ownedServer as startFixtureServer } from "../../test/fixture-probe.ts";
import { directoryFixture } from "../../test/fixtures/vendor-directory.synthetic.mjs";

test.use({
  baseURL: async ({ browserName: _browserName }, use) => {
    const server = await startFixtureServer();
    try {
      await use(server.url);
    } finally {
      await server.stop();
    }
  },
});

for (const width of [1440, 390])
  for (const theme of ["light", "dark"]) {
    test(`Vendor layout at ${width} in ${theme}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript(
        (theme) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme })),
        theme,
      );
      await page.route("**/api/v1/business/**", (route) =>
        route.fulfill({ json: directoryFixture(route.request().url()) }),
      );
      await page.addLocatorHandler(page.getByRole("button", { name: "Dismiss morning brief" }), (dismiss) =>
        dismiss.click(),
      );
      await page.goto("/vendors?all=true");
      await expect(page.locator(".record-row").first()).toBeVisible();
      await expect(page.getByRole("heading", { name: "Vendors", exact: true, level: 1 })).toBeVisible();
      // Quiet lives in Filter beside the always-visible owner scope.
      await page.getByRole("button", { name: "Filter", exact: true }).click();
      await expect(page.getByRole("button", { name: /^Quiet/ })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator(".result-heading").getByRole("button", { name: "Market", exact: true })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`directory-${width}-${theme}.png`) });
      if (width === 1440) {
        const rows = await page.locator(".record-row").first().boundingBox();
        assert.ok(rows, "the vendor row has a bounding box");
        expect.soft(rows.width).toBeGreaterThan(950);
      } else {
        const completeRows = await page.locator(".record-row").evaluateAll((rows) => {
          const bottom = innerHeight;
          return rows.filter((row) => {
            const rect = row.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= bottom;
          }).length;
        });
        expect.soft(completeRows).toBeGreaterThanOrEqual(3);
      }
      const row = page.locator(".record-row").first();
      const rowName = row.locator(".row-name");
      await rowName.waitFor({ state: "attached" });
      const [name] = await rowName.allInnerTexts();
      assert.ok(name !== undefined, "the vendor row has a name");
      await row.click();
      // A computer docks the vendor in the reading pane beside the table; a phone opens it in a bottom sheet.
      const panel = page.locator("#recordPanel");
      await expect(panel.getByRole("heading", { name, exact: true, level: 2 })).toBeVisible();
      expect(await panel.evaluate((node) => node.closest("dialog.v2-sheet")?.matches(":modal") ?? false)).toBe(
        width === 390,
      );
      await expect(page.locator("#recordBody")).toContainText("Suggested introductions");
      await expect(page.locator(".record-panel-actions .doc-presence")).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`detail-${width}-${theme}.png`) });
      await page.getByRole("button", { name: "Close record", exact: true }).click();
      await expect(panel).toBeHidden();
      if (width === 390) {
        const owner = page.getByRole("group", { name: "Owner", exact: true });
        await owner.getByRole("button", { name: "Dell", exact: true }).click();
        await expect(page).toHaveURL(/owner=dell/);
        await owner.getByRole("button", { name: "All", exact: true }).click();
        await expect(page).not.toHaveURL(/owner=/);
        await page.setViewportSize({ width: 1440, height: 844 });
        await expect(page.getByLabel("Category", { exact: true })).toBeHidden();
      }
    });
  }
