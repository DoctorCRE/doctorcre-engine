import { expect } from "e2e";
import { refuseReads, reproTest } from "./support.mjs";

const test = reproTest();
test("QA-019 an expired session on a Tours bookmark offers sign-in", {
  tags: ["regression"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser, screen }) => {
  await refuseReads(app, browser, 401);
  await app.open("/tours?mode=live");
  await expect(screen.getByRole("heading", "Session ended")).toBeVisible();
  await expect(browser).toHaveURL("/public-shell/session-ended.html");
  await expect(browser.locator("#workPanel, .tour-plan")).toHaveCount(0);
  await expect(screen.getByRole("link", /^Sign in again$/i)).toHaveAttribute("href", /auth\/login/);
});
