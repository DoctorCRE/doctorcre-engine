import { expect } from "e2e";
import { reproTest } from "../support.mjs";

const test = reproTest();
test("QA-034 National Accounts detail preserves an unassigned market agent", {
  tags: ["regression"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await app.open("/deals?view=national");
  await expect(browser.locator('[data-account="demo-account-001"]')).toBeVisible();
  await browser.locator('[data-account="demo-account-001"]').tap();
  await expect(browser.locator("#accountGrid")).toBeHidden();
  expect(await browser.evaluate(() => document.body.textContent.includes("Next overdue action"))).toBe(false);
  const assign = browser.locator('#accountKanban [data-market-agent="d05"]');
  await expect(assign).toHaveText("Assign agent…");
  await assign.tap();
  const form = browser.locator("#formDialog");
  await expect(form).toBeVisible();
  await expect(form.getByRole("heading")).toHaveText(/Market assignment — Demo Family Clinic/);
  await form.getByRole("button", { name: "Cancel" }).tap();
  await browser.locator('#accountKanban [data-open-deal="d05"]').tap();
  await expect(browser.locator("#recordPanel")).toBeVisible();
  await expect(browser.locator("#appTopbar")).toContainText("Demo Family Clinic");
  const agent = await browser.evaluate(() => {
    const field = [...document.querySelectorAll("#recordPanel .deal-snapshot-facts > div")].find(
      (node) => node.querySelector("dt")?.textContent === "Market agent",
    );
    return field?.querySelector("dd")?.textContent || null;
  });
  console.log("Unassigned listing market agent in detail:", agent);
  await app.screenshot("qa-034-national-unassigned-market-agent-detail");
  expect(agent).toMatch(/unassigned|not assigned|not captured/i);
});
