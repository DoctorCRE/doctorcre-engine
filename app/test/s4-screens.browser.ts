import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";

const tourId = "11111111-1111-4111-8111-111111111111";
const routeId = "22222222-2222-4222-8222-222222222222";
const tour = {
  id: tourId,
  name: "Synthetic recovery tour",
  route_version_id: routeId,
  route_version_state: "draft",
  accepted_route_version: 0,
  stops: [],
  routes: [{ id: routeId, route_version: 1, accepted: false, stops: [] }],
};

for (const failure of [401, 403, 503, "network", "malformed", "timeout"] as const)
  test(`F04 Tour detail ${failure} settles loading and offers visible recovery`, async (t) => {
    const server = await fixtureServer();
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    let failing = false;
    await page.route("**/api/tours/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/tours/detail" && failing) {
        if (failure === "network") return route.abort();
        if (failure === "timeout") return;
        if (failure === "malformed") return route.fulfill({ json: { data: {}, csrf_token: "synthetic" } });
        return route.fulfill({ status: failure, json: { error: "synthetic_refusal" } });
      }
      const data = path === "/api/tours/library" ? { tours: [tour] } : path === "/api/tours/detail" ? tour : {};
      return route.fulfill({ json: { data, csrf_token: "synthetic" } });
    });
    await page.goto(`${server.origin}/tours/route-editor.html`);
    await page.locator("#empty-tours button").click();
    await page.locator("#tour-panel").waitFor({ state: "visible" });
    failing = true;
    if (failure === "timeout") await page.clock.install();
    await page.locator("#tour-list button").click();
    if (failure === "timeout") await page.clock.fastForward(16000);
    await page.waitForFunction(
      () => /unavailable|Sign in/i.test(document.querySelector("#status")?.textContent ?? ""),
      {},
      { timeout: 2500 },
    );
    assert.equal(await page.locator("#tour-panel").isVisible(), false);
    const recovery = page.locator(failure === 401 || failure === 403 ? "[data-tour-signin]" : "[data-tour-retry]");
    assert.equal(await recovery.isVisible(), true);
    assert.deepEqual(errors, []);
  });

test("F06 Search works without a catch-up read", async (t) => {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/js/ui-fixture-client.generated.js{,?v=*}", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has("original")) {
      await route.continue();
      return;
    }
    await route.fulfill({
      contentType: "text/javascript",
      body: `import { createFixtureClient as originalCreateClient } from "/js/ui-fixture-client.generated.js?original";
export * from "/js/ui-fixture-client.generated.js?original";
export async function createFixtureClient(...args){await new Promise(resolve=>setTimeout(resolve,250));const client=await originalCreateClient(...args);client.findAndCatchUp=async()=>{throw Object.assign(new Error('synthetic'),{status:window.s4Denied?401:503});};return client;}`,
    });
  });
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.goto(`${server.origin}/search?mode=fixture&q=Demo`);
  await page.locator(".search-row").first().waitFor();
  assert.equal(await page.locator("#searchState").isVisible(), false);
});
