import { expect } from "@playwright/test";
import { test } from "./privacy.ts";
import { designated, needs, visible } from "./ui.ts";

type Invoice = { name: string; commission_id: string | null; deal_id: string };

test("25 unit:invoice-owning-deal-link", async ({ page }) => {
  const pending = page.waitForResponse(
    (response) =>
      response.url().endsWith("/mcp") && response.request().postDataJSON()?.params?.name === "read-invoice-tracker",
  );
  await page.goto("/invoices");
  const envelope = await (await pending).json();
  const payload: { entries: Invoice[] } = JSON.parse(
    envelope.result.content.find((entry: { type: string }) => entry.type === "text").text,
  );
  const record = payload.entries.find((entry) => designated.test(entry.name));
  if (!record) return needs(true, "invoice belonging to a designated TEST deal");
  const key = record.commission_id || `awaiting:${record.deal_id}`;
  await page.locator(`[data-invoice=${JSON.stringify(key)}]`).click();
  const dialog = page.getByRole("dialog", { name: designated });
  await visible(dialog);
  const link = dialog.getByRole("link", { name: "Open deal", exact: true });
  const href = await link.getAttribute("href");
  expect(new URL(href ?? "", "https://app.doctorcre.com").searchParams.get("deal") === record.deal_id).toBe(true);
  await link.click();
  await visible(page.locator("#recordPanel"));
  expect(new URL(page.url()).searchParams.get("deal") === record.deal_id).toBe(true);
  await page.goBack();
  await visible(page.locator(`[data-invoice=${JSON.stringify(key)}]`));
});
