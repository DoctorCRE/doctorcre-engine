import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addLocatorHandler(page.getByRole("button", { name: "Dismiss morning brief" }), async (dismiss) => {
    await dismiss.click();
  });
});

test("Relationships switches views and opens a source", async ({ page }) => {
  await page.goto("/relationships");
  await expect(page.getByRole("tab", { name: "Deal team", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Referrals", exact: true }).click();
  await page.locator("#rmapRail .rmap-seat").first().click();
  await expect(page.locator("#rmapDecision #rmapHeadline")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#rmapRail .rmap-seat").first()).toBeVisible();
});

test("Relationships search and clear filters", async ({ page }) => {
  await page.goto("/relationships?view=ref");
  await expect(page.locator("#rmapRail .rmap-seat").first()).toBeVisible();
  await page.locator("#sourceSearch").fill("V2 no connection 35f9009c");
  await expect(page.locator("#rmapRail .rmap-seat")).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters", exact: true }).click();
  await expect(page.locator("#rmapRail .rmap-seat").first()).toBeVisible();
});
