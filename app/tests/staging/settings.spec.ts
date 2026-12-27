import { expect, test } from "@playwright/test";

test.describe.configure({ retries: 0 });

test("Settings reads Doc check times without quiet-hours or version copy", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.locator("#prefForm")).toBeVisible({ timeout: 27000 });
  await expect(page.locator("#prefForm")).not.toContainText(/version\s*\d|quiet hours|device push/i);
  const original = await page.locator("#sweepTimes").inputValue();
  await page.locator("#sweepTimes").fill("8:00 AM, 1:00 PM");
  await page.locator("#sweepTimes").fill(original);
});
