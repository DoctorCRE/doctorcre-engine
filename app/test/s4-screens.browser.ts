import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import test from "node:test";
import { uiAssets } from "../scripts/ui-bundle.ts";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { required } from "./test-values.ts";

declare const window: Window & {
  s4App: {
    state: {
      accountId: string;
      deals: Map<string, object>;
      client: Record<string, (args: unknown) => Promise<unknown>>;
    };
    startAgenda(): Promise<void>;
  };
  s4Requests: unknown[];
};

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const s4AppAsset = (async () => {
  const source = await read("src/ui/js/app.ts");
  const assets = await uiAssets((path) =>
    path === "src/ui/js/app.ts"
      ? Promise.resolve(
          `${source}\nReflect.set(globalThis, "s4App", { state, startAgenda, advanceAgenda, finishAgenda });`,
        )
      : readFile(new URL(`../${path}`, import.meta.url)),
  );
  return required(assets.get("js/ui-app.generated.js"));
})();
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

async function national(t: TestContext) {
  const server = await fixtureServer();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const body = await s4AppAsset;
  await page.route("**/js/ui-app.generated.js{,?v=*}", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body,
    }),
  );
  await page.route("**/api/**", (route) => route.fulfill({ json: {} }));
  await page.goto(`${server.origin}/deals?view=national&mode=fixture`);
  await page.waitForFunction(() => window.s4App?.state.deals.size > 0);
  await page.evaluate(() => {
    const a = window.s4App;
    a.state.accountId = "demo-account";
    a.state.deals = new Map([
      [
        "demo-deal",
        {
          id: "demo-deal",
          name: "Synthetic agenda deal",
          account_client_id: "demo-account",
          workspace_kind: "national_account",
          phase: "active",
        },
      ],
    ]);
  });
  return page;
}
for (const operation of ["startReview", "reviewDeal", "endReview"])
  test(`F04 ${operation} rejection is visible and outcome check reuses the request`, async (t) => {
    const page = await national(t);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.evaluate(async (operation) => {
      const a = window.s4App;
      if (operation === "reviewDeal" || operation === "endReview") await a.startAgenda();
      a.state.client[operation] = async (args) => {
        window.s4Requests ??= [];
        window.s4Requests.push(args);
        throw new Error("synthetic network failure");
      };
    }, operation);
    if (operation === "reviewDeal" || operation === "endReview")
      assert.equal(
        await page.locator("#agendaPanel").isVisible(),
        true,
        (await page.locator("#screenActionStatus").textContent()) ?? "",
      );
    if (operation === "startReview")
      await page.evaluate(() => {
        void window.s4App.startAgenda();
      });
    if (operation === "reviewDeal") await page.locator("#agendaReviewed").click();
    if (operation === "endReview") await page.locator("#agendaEnd").click();
    await page.locator("[data-screen-outcome]").waitFor({ state: "visible", timeout: 2500 });
    assert.match(required(await page.locator("[data-screen-outcome]").textContent()), /not be confirmed|unknown/i);
    await page.locator("[data-screen-retry]").click();
    assert.deepEqual(await page.evaluate(() => window.s4Requests[0]), await page.evaluate(() => window.s4Requests[1]));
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

for (const failure of [401, 403, 503, "malformed", "refusal", "timeout"])
  test(`F04 agenda ${failure} has a settled recovery state without unhandled rejection`, async (t) => {
    const page = await national(t),
      errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    if (failure === "timeout") await page.clock.install();
    await page.evaluate((failure) => {
      window.s4App.state.client.startReview = async () => {
        if (failure === "timeout") return new Promise(() => {});
        if (failure === "malformed") return {};
        if (failure === "refusal") return { ok: false, error: "invalid_request" };
        throw Object.assign(new Error("synthetic failure"), { status: failure });
      };
      void window.s4App.startAgenda();
    }, failure);
    if (failure === "timeout") await page.clock.fastForward(31000);
    await page.waitForFunction(() =>
      document.querySelector("[data-screen-outcome]")?.textContent.match(/unknown|refused|not saved|not be confirmed/),
    );
    assert.doesNotMatch(required(await page.locator("[data-screen-outcome]").textContent()), /Saving…/);
    if (failure === 401 || failure === 403) {
      assert.equal(await page.locator('[data-screen-outcome] a[href="/auth/login"]').count(), 1);
      assert.equal(await page.evaluate(() => window.s4App.state.deals.size), 0);
    }
    assert.deepEqual(errors, []);
  });
