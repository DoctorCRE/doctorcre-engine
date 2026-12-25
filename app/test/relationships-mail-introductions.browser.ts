import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { relationshipNetworkFixture } from "../src/ui/js/relationship-network-fixture.ts";
import { chromium } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";

const id = "10000000-0000-4000-8000-000000000001";
const vendor = "party:demo-lender";
const quote = "Looping in my lender  Avery Reed.";

for (const width of [320, 390, 1440]) {
  test(`reviews and confirms a filed introduction with a coarse pointer at ${width}px`, async (t) => {
    const server = await ownedServer();
    t.after(() => server.stop());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: true });
    await page.route("https://**", (route) => route.abort());
    await page.route(/\/(api\/system-work\/session|auth\/session)$/, (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } }),
    );
    await page.route("**/api/v1/business/relationships**", (route) =>
      route.fulfill({
        json: { ...relationshipNetworkFixture(new Date().toISOString()), can_request_introductions: false },
      }),
    );
    let reviewed = false;
    const version = "f".repeat(64);
    await page.route("**/api/engine/relationships/mail-introductions**", async (route) => {
      if (route.request().method() === "GET")
        return route.fulfill({
          json: {
            suggestions: reviewed
              ? []
              : [
                  {
                    id,
                    version,
                    quote,
                    from: "Norah Example",
                    to: "Avery Reed",
                    maker: "Joe",
                    direction: "team",
                    recipients: ["Norah Example", "Avery Reed"],
                    date: "2026-11-02",
                    deal: "Example Suite",
                  },
                ],
          },
        });
      const body = route.request().postDataJSON();
      assert.equal(
        new URL(route.request().url()).pathname,
        `/api/engine/relationships/mail-introductions/${id}/confirm`,
      );
      assert.equal(route.request().headers()["x-carr-csrf"], "synthetic-session");
      assert.equal(body.version, version);
      assert.match(body.idempotency_key, /^[0-9a-f-]{36}$/);
      assert.deepEqual(Object.keys(body).sort(), ["idempotency_key", "version"]);
      reviewed = true;
      return route.fulfill({ json: { introduction_id: id } });
    });
    await page.goto(`${server.url}/relationships?mode=live&earlier=1&view=list&node=${encodeURIComponent(vendor)}`);
    const item = page.locator(`#networkNodes [data-node="${vendor}"]`);
    await item.waitFor();
    if (!(await page.locator("#networkDetail").isVisible())) await item.click();
    const suggestions = page.getByRole("region", { name: "Introductions found in email" });
    await expect(suggestions.locator("blockquote")).toHaveJSProperty("textContent", quote, { timeout: 3500 });
    await expect(suggestions).toContainText("Joe");
    await expect(suggestions).toContainText("Example Suite");
    await expect(suggestions).toContainText("Norah Example → Avery Reed");
    const button = suggestions.getByRole("button", { name: "Confirm introduction" });
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true);
    const box = await button.boundingBox();
    assert.ok(box && box.height >= 44 && box.width >= 44);
    assert.equal(await page.locator("#networkDetail [style]").count(), 0);
    assert.equal(await suggestions.evaluate((node) => node.scrollWidth > node.clientWidth), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await button.click();
    await expect(suggestions).toHaveCount(0);
    assert.equal(reviewed, true);
  });
}
