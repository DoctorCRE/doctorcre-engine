import assert from "node:assert/strict";
import test from "node:test";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { chromium } from "./browser-harness.mjs";

test("The shared shell ignores old Today preferences and invoices refresh from the status line", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());

  for (const width of [1440, 390]) {
    await t.test(`${width}px`, async (t) => {
      const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390 });
      t.after(() => page.close());
      await page.request.post(`${server.origin}/api/test/seed`, {
        data: { namespace: `no-generic-today-${width}`, viewer: "joe", reset: true },
      });
      await page.addInitScript(() => {
        for (const path of ["/invoices", "/relationships", "/calendar", "/deals"]) {
          localStorage.setItem(`doctorcre:today:${path}`, "open");
        }
      });
      const todayReads: string[] = [];
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/engine/home/today") todayReads.push(request.method());
      });
      for (const path of ["/invoices", "/relationships", "/calendar", "/deals"]) {
        await page.goto(`${server.origin}${path}`);
        await page.locator("#appStatusLine").waitFor();
        assert.equal(await page.locator("#appToday, #appTodayToggle").count(), 0, path);
        assert.equal(await page.locator("html[data-first-today]").count(), 0, path);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, path);
      }
      await page.goto(`${server.origin}/invoices?mode=live`);
      const refresh = page.locator("#appStatusLine #appSyncRefresh", { hasText: /^Updated / });
      await refresh.waitFor();
      assert.match((await refresh.getAttribute("aria-label")) ?? "", /^Refresh invoices\. Updated /);
      const read = page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === "/mcp" && request.postDataJSON()?.params?.name === "read-invoice-tracker",
      );
      await refresh.click();
      await read;
      assert.deepEqual(todayReads, []);
    });
  }
});
