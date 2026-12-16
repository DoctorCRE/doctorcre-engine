import test from "node:test";
import { chromium } from "../browser-harness.mjs";
import { componentDocument } from "../component-document.ts";

test("negative fixture deliberately omits its unsubscribe", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await componentDocument(page, "http://localhost", { owner: "missing-unsubscribe fixture" });
    await page.evaluate(() => window.addEventListener("doctorcre-session-invalidated", () => {}));
  } finally {
    await browser.close();
  }
});
