import { expect, type Page } from "@playwright/test";

export async function parkedDeals(page: Page, deal = page.locator(".card-open").first()) {
  await page.goto("/deals");
  await expect(deal).toBeVisible();
  const lane = page.locator('.kanban-column[data-column="parked"]');
  const parked = page.getByRole("checkbox", { name: /^Parked · \d+$/ });
  await page.getByRole("button", { name: "Display options", exact: true }).click();
  await parked.click();
  await expect(parked).toBeChecked();
  await expect(lane.locator(".card-open").first()).toBeVisible();
  await parked.click();
  await expect(parked).not.toBeChecked();
  await expect(lane).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Today sidebar", exact: true })).toHaveCount(0);
  await expect(page.locator("#appToday")).toHaveCount(0);
}
