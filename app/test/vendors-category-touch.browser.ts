import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import {
  richRelationships,
  richVendorId,
  vendorCategoryPath,
  vendorCategoryRead,
} from "../tests/fixtures/vendors-category-spatial.ts";
import { chromium } from "./browser-harness.mjs";
import { ownedServer } from "./fixture-probe.ts";

/** Controls and links narrower or shorter than a fingertip on a touch screen, inside a Vendors category and its card. */
const smallTargets = (page: Page, scope: string) =>
  page.evaluate(
    (scope) =>
      [...document.querySelectorAll(scope)]
        .flatMap((root) => [
          ...root.querySelectorAll(
            "a, button, summary, input:not([type='checkbox'], [type='radio']), select, textarea",
          ),
        ])
        .filter((node) => node.checkVisibility() && !node.closest("[inert]"))
        .filter((node) => {
          const { width, height } = node.getBoundingClientRect();
          return width < 44 || height < 44;
        })
        .map((node) => {
          const { width, height } = node.getBoundingClientRect();
          return `${node.textContent?.trim() || node.getAttribute("aria-label")} ${Math.round(width)}x${Math.round(height)}`;
        }),
    scope,
  );

for (const [width, height] of [
  [390, 844],
  [320, 568],
  [700, 900],
  [740, 390],
  [844, 390],
] as const)
  test(`every Vendors category control is a 44px touch target at ${width}x${height}`, async (t) => {
    const server = await ownedServer();
    t.after(() => server.stop());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    // Popovers measure at rest, not mid-way through their opening fade.
    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: true,
      isMobile: width < 900,
      reducedMotion: "reduce",
    });
    // The production switch that shows territory tiles marks the page itself.
    await page.route(
      (url) => url.pathname === "/vendors",
      async (route) => {
        const response = await route.fetch();
        const html = await response.text();
        return route.fulfill({ response, body: html.replace("<html ", "<html data-vendor-territory-tiles ") });
      },
    );
    await page.route("**/api/v1/business/vendors**", (route) =>
      route.fulfill({ body: vendorCategoryRead(route.request().url()), contentType: "application/json" }),
    );
    await page.route("**/api/engine/vendors/*/relationships", (route) => route.fulfill({ json: richRelationships }));
    await page.route("**/mcp", (route) =>
      route.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "{}" }] } } }),
    );
    await page.goto(`${server.url}${vendorCategoryPath("heavy")}`);
    await page.locator("#vendorTerritories > button").first().waitFor();
    assert.deepEqual(await smallTargets(page, "#main, .app-layout-tabs"), [], "the list's controls");
    await page.locator("#vendorTerritoryPicker").tap();
    await page.locator("#vendorTerritoryList:popover-open").waitFor();
    assert.deepEqual(await smallTargets(page, "#vendorTerritoryList"), [], "the territory choices");
    await page.keyboard.press("Escape");
    await page.locator("#vendorTerritoryList:popover-open").waitFor({ state: "detached" });

    await page.locator(`#row-${richVendorId}`).tap();
    await page.locator("#recordPanel .vendor-relationships-section .client-deal-head").waitFor();
    assert.deepEqual(await smallTargets(page, "#recordPanel"), [], "the card's controls");
    const more = page.locator("#recordMore");
    if (await more.isVisible()) {
      await more.tap();
      await page.locator("#recordActions:popover-open").waitFor();
      assert.deepEqual(await smallTargets(page, "#recordActions"), [], "the card's actions");
      await page.keyboard.press("Escape");
    }
    // A phone's card closes with Back; from a small window up the full-screen vendor closes with its x.
    const back = page.locator("#recordBack");
    await ((await back.isVisible()) ? back : page.locator("#recordClose")).tap();
    await page.locator("#recordPanel").waitFor({ state: "hidden" });
    assert.ok(await page.locator(`#row-${richVendorId}`).isVisible(), "closing returns to the list");
  });
