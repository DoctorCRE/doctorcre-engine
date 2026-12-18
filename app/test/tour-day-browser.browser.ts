import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import { chromium } from "./browser-harness.ts";
import { tourId } from "./fixtures/tour-day.synthetic.ts";
import { required } from "./test-values.ts";

declare const document: Document & { featurePolicy: { allowsFeature(feature: string): boolean } };

const deal = "22222222-2222-4222-8222-222222222222";

async function signedInServer(t: TestContext) {
  const partnerRequests: string[] = [];
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      ENGINE_ROUTING: { get: async (key) => (key === "deal-tours-from-engine" ? "on" : null) },
      PARTNER_APP: {
        fetch: async (request) => {
          const { pathname } = new URL(request.url);
          partnerRequests.push(pathname);
          if (pathname === "/auth/session") return Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic" });
          return new Response(null, { status: 404 });
        },
      },
    },
  });
  t.after(() => server.close());
  return { server, partnerRequests };
}

test("Tour Day bookmarks reach the deal with microphone access disabled", async (t) => {
  const { server } = await signedInServer(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    try {
      await page.route(
        (url) => url.origin !== server.origin,
        (route) => route.abort(),
      );
      const response = await page.goto(`${server.origin}/tours/day.html?deal=${deal}&tour=${tourId}`);
      assert.equal(required(response).status(), 200);
      const destination = new URL(page.url());
      assert.equal(destination.pathname, "/deals");
      assert.deepEqual(Object.fromEntries(destination.searchParams), { deal, tab: "tours", tour: tourId });
      assert.match(required(required(response).headers()["permissions-policy"]), /microphone=\(\)/);
      assert.equal(await page.evaluate(() => document.featurePolicy.allowsFeature("microphone")), false);
      assert.equal(await page.locator("#day-record").count(), 0);
    } finally {
      await page.close();
    }
  }
  assert.ok(!server.requests.some(({ path }) => path.startsWith("/api/tours/")));
});

test("a cached Tour Day page receives neither the new session nor old tour detail", async (t) => {
  const { server, partnerRequests } = await signedInServer(t);
  const headers = { referer: `${server.origin}/tours/day.html?tour=${tourId}` };
  const session = await fetch(`${server.origin}/auth/session`, { headers });
  assert.equal(session.status, 503);
  assert.deepEqual(await session.json(), { error: "tour_day_moved" });
  const tour = await fetch(`${server.origin}/api/tours/detail?tour_id=${tourId}`, { headers });
  assert.equal(tour.status, 404);
  assert.deepEqual(partnerRequests, []);
  const currentSession = await fetch(`${server.origin}/auth/session`);
  assert.equal(currentSession.status, 200);
  assert.equal((await currentSession.json()).actor.slug, "joe");
});
