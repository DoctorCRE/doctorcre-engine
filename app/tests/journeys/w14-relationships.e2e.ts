import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("W14 Relationships opens a party with its evidence and filters by territory", async ({ app, browser }) => {
  await app.open("/relationships?view=list&earlier=1");

  const lender = browser.locator('#networkNodes [data-node="party:demo-lender"]');
  await expect(lender).toBeVisible();
  await lender.tap();
  const pane = browser.locator("#networkDetail");
  await expect(pane).toBeVisible();
  await expect(pane).toContainText("Demo Healthcare Lending");
  await expect(pane).toContainText("Can introduce");
  await browser.locator('#networkDetail details[data-entry="demo-offer"] summary').tap();
  await expect(browser.locator('#networkDetail details[data-entry="demo-offer"]')).toContainText(
    "Original synthetic email",
  );
  await browser.locator("#networkDetailClose").tap();
  await expect(pane).toBeHidden();

  await browser.locator("#referralsTab").tap();
  const referrals = browser.locator("#networkReferrals [data-node]");
  await expect(referrals).toHaveCount(2);
  await expect(browser.locator("#networkReferrals")).toContainText("100% win rate");
  await browser.locator("#networkFilter").tap();
  await browser.locator("#networkTerritory").selectOption("Demo Inland");
  await expect(referrals).toHaveCount(0);
  await browser.locator("#networkReset").tap();
  await expect(referrals).toHaveCount(2);
});
