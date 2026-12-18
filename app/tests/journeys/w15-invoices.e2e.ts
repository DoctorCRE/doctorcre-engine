import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { businessDay } from "../../src/ui/js/business-date.ts";

const today = businessDay();

test("W15 invoice tracker filters by age and status and records a payment", async ({ app, browser }) => {
  await app.open("/invoices");
  const rows = browser.locator("[data-invoice]");

  await expect(rows).toHaveCount(6);
  const age = browser.locator('#invoiceAging [data-age="2"]');
  await age.tap();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Demo Bay Relocation");
  // A second tap on the chosen age clears it.
  await age.tap();
  await expect(age).toHaveAttribute("aria-pressed", "false");
  await expect(rows).toHaveCount(6);

  await browser.locator('[data-status="awaiting"]').tap();
  await expect(rows).toHaveCount(1);
  await rows.tap();
  await expect(browser.locator("#invoiceDetailFacts")).toContainText("Awaiting invoice");
  await expect(browser.locator("#invoicePayment")).toBeHidden();
  await browser.locator("#closeInvoiceDetail").tap();

  await browser.locator('[data-status="unpaid"]').tap();
  await rows.filter({ hasText: "Demo Harbor Renewal" }).tap();
  await expect(browser.locator("#invoiceDetail")).toBeVisible();
  await browser.locator("#openInvoicePayment").tap();
  await browser.locator("#invoicePaidDate").fill(today);
  await browser.locator("#markInvoicePaid").tap();
  await expect(browser.locator("#invoiceDetailFacts")).toContainText("Paid");
  await expect(browser.locator("#invoicePayment")).toBeHidden();
});
