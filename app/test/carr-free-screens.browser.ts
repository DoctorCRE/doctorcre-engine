import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";
import { legacyAsset, partnerPages } from "./fixtures/carr-free-pages.ts";

const assetTypes = new Set(["script", "stylesheet", "font", "image", "media", "manifest"]);

test("partner pages load App assets without a browser or service request to CARR", async (t) => {
  const carrCalls: string[] = [];
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_SIGN_IN: "engine",
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      ENGINE_ROUTING: { get: () => null },
      PARTNER_APP: {
        async fetch(request) {
          if (new URL(request.url).pathname === "/auth/session")
            return Response.json({
              actor: { slug: "joe", display: "Example Partner" },
              csrf_token: "example-session",
            });
          return Response.json({ error: "engine_unavailable" }, { status: 503 });
        },
      },
      CARR: {
        async fetch(request) {
          carrCalls.push(request.url);
          throw new Error("Unexpected CARR binding request");
        },
      },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  for (const width of [390, 1440]) {
    for (const [path] of partnerPages) {
      await t.test(`${width}px ${path}`, async (screen) => {
        const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: "block" });
        screen.after(() => context.close());
        const { source, flags } = legacyAsset;
        await context.addInitScript(
          ({ source, flags }) => {
            const retired = new RegExp(source, flags);
            document.addEventListener("securitypolicyviolation", (event) => {
              if (retired.test(event.blockedURI)) document.documentElement.dataset.blockedCarr = event.blockedURI;
            });
          },
          { source, flags },
        );

        const page = await context.newPage();
        const retiredRequests: string[] = [];
        const loaded = new Set<string>();
        const failures: string[] = [];
        const localAsset = (url: string, type: string) => new URL(url).origin === server.origin && assetTypes.has(type);
        page.on("request", (request) => {
          if (legacyAsset.test(request.url())) retiredRequests.push(request.url());
        });
        page.on("requestfailed", (request) => {
          if (localAsset(request.url(), request.resourceType())) failures.push(request.url());
        });
        page.on("response", (response) => {
          if (!localAsset(response.url(), response.request().resourceType())) return;
          if (response.ok()) loaded.add(response.url());
          else failures.push(`${response.status()} ${response.url()}`);
        });

        const response = await page.goto(new URL(path, server.origin).href);
        assert.equal(response?.status(), 200);
        const html = page.locator("html");
        assert.equal(await html.getAttribute("data-partner-sign-in"), "engine");
        const linkedAssets = await page
          .locator('script[src], link[rel="stylesheet"][href]')
          .evaluateAll((nodes) =>
            nodes.map((node) => (node instanceof HTMLScriptElement ? node.src : node.getAttribute("href"))),
          );
        const missing = linkedAssets
          .filter((url): url is string => url !== null)
          .map((url) => new URL(url, page.url()))
          .filter((url) => url.origin === server.origin && !loaded.has(url.href));
        assert.ok(loaded.size > 0, "The browser loads the real App assets");
        assert.deepEqual(
          missing.map((url) => url.pathname),
          [],
        );
        assert.deepEqual(failures, []);
        assert.equal(await html.getAttribute("data-blocked-carr"), null, "CSP caught a CARR request");
        assert.deepEqual(retiredRequests, []);
        assert.deepEqual(carrCalls, []);
      });
    }
  }
});
