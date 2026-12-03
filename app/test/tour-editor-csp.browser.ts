import assert from "node:assert/strict";
import test from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.mjs";

test("old Tour editor bookmarks reach the Deals planner under the App CSP", async (t) => {
  const deal = "11111111-1111-4111-8111-111111111111";
  const tour = "22222222-2222-4222-8222-222222222222";
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_APP: { fetch: async () => new Response(null) },
      ENGINE_ROUTING: { get: async (key: string) => (key === "deal-tours-from-engine" ? "on" : null) },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      const response = await page.goto(`${server.origin}/tours/route-editor.html?deal=${deal}&tour=${tour}`);
      assert.equal(response?.status(), 200);
      const destination = new URL(page.url());
      assert.equal(destination.pathname, "/deals");
      assert.deepEqual(Object.fromEntries(destination.searchParams), { deal, tour, tab: "tours" });
      const policy = response.headers()["content-security-policy"] ?? "";
      assert.match(policy, /script-src 'self'/);
      assert.doesNotMatch(policy, /unsafe-eval/);
      assert.equal(await page.locator("html").getAttribute("data-deal-tours-from-engine"), "");
    } finally {
      await page.close();
    }
  }
  assert.ok(!server.requests.some(({ path }) => path.startsWith("/api/tours/")));
});
