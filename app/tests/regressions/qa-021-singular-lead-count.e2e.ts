import { expect } from "e2e";
import { reproTest } from "./support.mjs";

const test = reproTest();
test("QA-021 one matching lead uses singular count", {
  tags: ["regression"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await app.open("/leads");
  await expect(browser.locator("#leadBoard")).toHaveAttribute("aria-busy", "false");
  await browser.locator("#leadFilter").click();
  await browser.locator("#stageFilter").selectOption({ value: "qualified" });
  await expect(browser.locator("#leadBoard [data-lead-id]")).toHaveCount(1);
  await expect(browser.locator("#leadCount")).toHaveText("1 lead");
});
