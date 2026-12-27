import { expect } from "e2e";
import { proveVisibleFailure, refuseReads, reproTest } from "./support.ts";

const test = reproTest();
test("QA-003 unavailable Deals feedback is visibly readable", {
  tags: ["regression"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await refuseReads(app, browser);
  await app.open("/deals?mode=live");
  await expect(browser.locator("#boardLive")).toContainText("Deals couldn't load. Refresh to try again.");
  await proveVisibleFailure(browser, "#boardLive");
});
