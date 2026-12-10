import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addLocatorHandler(page.getByRole("button", { name: "Dismiss morning brief" }), async (dismiss) => {
    await dismiss.click();
  });
});

test("Invoices switch all statuses and inspect original invoice facts", async ({ page }) => {
  await page.goto("/invoices");
  await expect(page.locator(".invoice-row").first()).toBeVisible();
  for (const name of ["Unpaid", "Awaiting invoice", "Paid", "All"]) {
    const button = page
      .getByRole("group", { name: "Invoice status", exact: true })
      .getByRole("button", { name, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
  }
  await page.locator(".invoice-row").first().click();
  const facts = page.locator("#invoiceDetailFacts");
  await expect(facts).toBeVisible();
  await expect(page.locator("#invoiceDetail .v2-pane-eyebrow")).not.toBeEmpty();
  await expect(facts.locator("#invoiceDetailStatus")).not.toBeEmpty();
  await expect(page.getByRole("region", { name: "Payment history", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close invoice", exact: true }).click();
  await expect(facts).toBeHidden();
});

test("Invoices search, reset and refresh without marking a payment", async ({ page }) => {
  await page.goto("/invoices");
  await expect(page.locator(".invoice-row").first()).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search invoices" });
  await expect(search).toBeVisible();
  await search.fill("No matching synthetic invoice");
  await expect(page.locator(".invoice-row")).toHaveCount(0);
  await expect(page.getByText("No invoices match", { exact: true })).toBeVisible();
  await search.clear();
  await expect(page.locator(".invoice-row").first()).toBeVisible();
  await page.getByRole("button", { name: /^Refresh invoices/ }).click();
  await expect(page.locator("#invoiceRows")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".invoice-row").first()).toBeVisible();
});
