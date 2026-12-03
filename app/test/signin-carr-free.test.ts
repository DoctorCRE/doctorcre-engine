import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/worker.js";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

const origin = "https://app.example.test";
const deals = "/deals?deal=example&tab=notes";

test("engine sign-in checks the live session before serving a private page", async (t) => {
  Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });
  t.after(() => Reflect.deleteProperty(globalThis, "HTMLRewriter"));
  const carr = t.mock.fn(async () => {
    throw new Error("App CARR called");
  });
  const page = t.mock.fn(async () => new Response("Synthetic private page"));
  let unavailable = false;
  const partner = t.mock.fn(async (request: Request) => {
    assert.equal(request.url, `${origin}/auth/session`);
    if (unavailable) throw new Error("PartnerApp unavailable");
    return Response.json({ actor: { slug: "joe", display: "Joe" }, csrf_token: "synthetic-csrf" });
  });
  const env = {
    APP_ENV: "staging",
    GIT_SHA: "0".repeat(40),
    PARTNER_SIGN_IN: "engine",
    CARR: { fetch: carr },
    PARTNER_APP: { fetch: partner },
    ASSETS: { fetch: page },
  };
  const browser = { cookie: "__Host-doctorcre_session=synthetic-session" };
  const request = (path: string, headers = {}) =>
    worker.fetch(new Request(origin + path, { headers: { ...browser, ...headers } }), env);

  const live = await request(deals);
  assert.equal(live.status, 200);
  assert.equal(live.headers.get("cache-control"), "no-store");
  assert.equal(await live.text(), "Synthetic private page");
  assert.equal(partner.mock.callCount(), 1);
  assert.equal(page.mock.callCount(), 1);

  const stale = await request("/auth/session", { referer: `${origin}/tours/day.html` });
  assert.equal(stale.status, 503);
  assert.equal(stale.headers.get("x-doctorcre-partner-sign-in"), "engine");
  assert.deepEqual(await stale.json(), { error: "tour_day_moved" });
  assert.equal(partner.mock.callCount(), 1);

  unavailable = true;
  const outage = await request(deals);
  assert.equal(outage.status, 503);
  assert.equal(outage.headers.get("cache-control"), "no-store");
  assert.match(await outage.text(), /DoctorCRE is temporarily unavailable/);
  assert.equal(partner.mock.callCount(), 2);
  assert.equal(page.mock.callCount(), 1);
  assert.equal(carr.mock.callCount(), 0);
});
