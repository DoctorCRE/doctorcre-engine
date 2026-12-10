import { expect, type Page, test } from "@playwright/test";

// Clients opens on its category tiles; All is one table grouped by type.
async function openClients(page: Page) {
  await page.goto("/clients?all=true");
  await expect(page.locator(".record-row").first()).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.addLocatorHandler(page.getByRole("button", { name: "Dismiss morning brief" }), async (dismiss) => {
    await dismiss.click();
  });
});

test("Clients search, clear and a column sort keep the place in the URL", async ({ page }) => {
  await openClients(page);
  await page.locator("#searchInput").fill("V2 no matching client 35f9009c");
  await expect(page.locator(".record-row")).toHaveCount(0);
  await page.getByRole("button", { name: "Clear filters", exact: true }).click();
  await expect(page.locator(".record-row").first()).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]q=/);
  await page.locator('[data-column-sort="owner"]').click();
  await expect(page).toHaveURL(/sort=owner/);
  await expect(page.locator('[data-column-sort="owner"]')).toHaveAttribute("aria-pressed", "true");
});

test("Clients open a complete record and return to results", async ({ page }) => {
  await openClients(page);
  // The row's open deal name opens the deal, so the client is opened by its own name.
  await page.locator(".record-row .row-name").first().click();
  await expect(page.locator("#recordPanel")).toBeVisible();
  await expect(page.locator("#recordTitle")).not.toHaveText("Opening…");
  await expect(page.locator("#recordBody")).not.toBeEmpty();
  await page.getByRole("button", { name: "Close record", exact: true }).click();
  await expect(page.locator("#recordPanel")).toBeHidden();
  await expect(page.locator(".record-row").first()).toBeVisible();
});

test("Clients apply owner and business filters, then return to all records", async ({ page }) => {
  await openClients(page);
  const owner = page.getByRole("group", { name: "Owner", exact: true });
  await owner.getByRole("button", { name: "Joe", exact: true }).click();
  await expect(owner.getByRole("button", { name: "Joe", exact: true })).toHaveAttribute("aria-pressed", "true");
  const filter = page.getByRole("button", { name: "Filter", exact: true });
  const noDeal = page.locator('[data-status-filter="no_deal_yet"]');
  await filter.click();
  await noDeal.click();
  await expect(page).toHaveURL(/status=no_deal_yet/);
  await owner.getByRole("button", { name: "All", exact: true }).click();
  await expect(page).toHaveURL(/status=no_deal_yet/);
  await filter.click();
  await expect(noDeal).toHaveAttribute("aria-pressed", "true");
  await noDeal.click();
  await expect(page).not.toHaveURL(/status=/);
  await expect(page.locator(".record-row").first()).toBeVisible();
});
