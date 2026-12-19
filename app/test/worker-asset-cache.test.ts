import assert from "node:assert/strict";

import test from "node:test";

import worker from "../src/worker.ts";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const origin = "https://app.example.test";
const cookie = "__Host-doctorcre_session=synthetic";
const etag = '"synthetic-etag"';
const lastModified = "Mon, 01 Jan 2024 00:00:00 GMT";
const chunk = "/js/ui-shared-AB12CD34.generated.js";

function fixture(
  options: { session?: () => Promise<Response>; kv?: (key: string) => Promise<string | null>; missing?: boolean } = {},
) {
  const assets: Request[] = [];
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "staging",
    CF_VERSION_METADATA: { id: "synthetic-version" },
    WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
    ENGINE_ROUTING: { get: options.kv ?? (async () => null) },
    PARTNER_APP: {
      fetch: options.session ?? (async () => Response.json({ actor: { slug: "joe" } })),
    },
    ASSETS: {
      fetch: async (request: Request) => {
        assets.push(request);
        const headers = {
          etag,
          "last-modified": lastModified,
          vary: "accept-encoding",
          "cache-control": "public, max-age=0",
          "content-type": "text/javascript",
        };
        if (options.missing) return new Response("not found", { status: 404, headers });
        const revalidating = request.headers.get("if-none-match") === etag || request.headers.has("if-modified-since");
        return revalidating
          ? new Response(null, { status: 304, headers })
          : new Response("<html><body>page</body></html>", { headers });
      },
    },
  };
  const get = (path: string, headers: HeadersInit = {}) => worker.fetch(new Request(origin + path, { headers }), env);
  return { assets, get };
}

test("a matching If-None-Match returns an empty 304 that keeps the validators and every header", async () => {
  const { assets, get } = fixture();
  const response = await get("/js/ui-pipeline.generated.js", {
    "if-none-match": etag,
    "if-modified-since": lastModified,
  });
  assert.equal(response.status, 304);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("etag"), etag);
  assert.equal(response.headers.get("last-modified"), lastModified);
  assert.equal(response.headers.get("vary"), "accept-encoding");
  assert.equal(response.headers.get("cache-control"), "no-cache");
  assert.equal(response.headers.get("server-timing"), 'version;desc="synthetic-version"');
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("content-security-policy") ?? "", /default-src 'self'/);
  assert.equal(assets[0]?.headers.get("if-none-match"), etag);
  assert.equal(assets[0]?.headers.get("if-modified-since"), lastModified);
});

test("a non-matching If-None-Match returns the full asset", async () => {
  const { get } = fixture();
  const response = await get("/js/ui-pipeline.generated.js", { "if-none-match": '"stale"' });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /page/);
  assert.equal(response.headers.get("cache-control"), "no-cache");
});

test("a request with no validators reaches the asset binding without any", async () => {
  const { assets, get } = fixture();
  assert.equal((await get("/css/app.css")).status, 200);
  assert.equal(assets[0]?.headers.has("if-none-match"), false);
  assert.equal(assets[0]?.headers.has("if-modified-since"), false);
});

test("a revalidated hashed chunk stays immutable", async () => {
  const { get } = fixture();
  const response = await get(chunk, { "if-none-match": etag });
  assert.equal(response.status, 304);
  assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
});

test("an immutable chunk replaces any cached release version with a non-version metric", async () => {
  const { get } = fixture();
  for (const headers of [{}, { "if-none-match": etag }]) {
    const response = await get(chunk, headers);
    assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(response.headers.get("server-timing"), "asset");
  }
});

test("pages, unhashed assets and API answers still carry the release version", async () => {
  const { get } = fixture();
  const version = 'version;desc="synthetic-version"';
  for (const path of ["/js/ui-pipeline.generated.js", "/css/app.css", "/js/ui-home.generated.js", "/api/unknown"]) {
    assert.equal((await get(path)).headers.get("server-timing"), version, path);
  }
  assert.equal(
    (await get("/js/ui-pipeline.generated.js", { "if-none-match": etag })).headers.get("server-timing"),
    version,
  );
  assert.equal((await get("/deals", { cookie })).headers.get("server-timing"), version);
});

test("a missing hashed chunk is never cached immutably and still carries the release version", async () => {
  const { get } = fixture({ missing: true });
  const response = await get(chunk);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-cache");
  assert.equal(response.headers.get("server-timing"), 'version;desc="synthetic-version"');
});

test("pages are never revalidated because their body changes with the routing switches", async () => {
  const { assets, get } = fixture();
  const response = await get("/deals", { cookie, "if-none-match": etag, "if-modified-since": lastModified });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /page/);
  assert.equal(assets[0]?.headers.has("if-none-match"), false);
  assert.equal(assets[0]?.headers.has("if-modified-since"), false);
});

test("only content-hashed chunks are immutable", async () => {
  const { get } = fixture();
  const cacheControl = async (path: string, headers: HeadersInit = {}) =>
    (await get(path, headers)).headers.get("cache-control");
  assert.equal(await cacheControl(chunk), "public, max-age=31536000, immutable");
  assert.equal(await cacheControl("/js/ui-pipeline.generated.js"), "no-cache");
  assert.equal(await cacheControl("/js/ui-home.generated.js"), "no-cache");
  assert.equal(await cacheControl("/js/ui-shared-AB12CD3.generated.js"), "no-cache");
  assert.equal(await cacheControl("/js/ui-shared-ab12cd34.generated.js"), "no-cache");
  assert.equal(await cacheControl("/css/ui-shared-AB12CD34.generated.js"), "no-cache");
  assert.equal(await cacheControl("/tours/js/ui-shared-AB12CD34.generated.js"), "no-cache");
  assert.equal(await cacheControl("/js/ui-shared-AB12CD34.generated.js.map"), "public, max-age=300");
  assert.equal(await cacheControl("/deals", { cookie }), "no-store");
  assert.equal(await cacheControl("/artifact-manifest.json"), "no-store");
});

test("the page gate and the routing reads start together", { timeout: 2000 }, async () => {
  const sessionAsked = Promise.withResolvers<void>();
  const settingsAsked = new Set<string>();
  const reads: string[] = [];
  const bothSettings = Promise.withResolvers<void>();
  const answerSession = Promise.withResolvers<Response>();
  const { get } = fixture({
    session: async () => {
      sessionAsked.resolve();
      return answerSession.promise;
    },
    kv: async (key) => {
      reads.push(key);
      settingsAsked.add(key);
      if (settingsAsked.has("deal-tours-from-engine") && settingsAsked.has("deal-cutover-date")) bothSettings.resolve();
      await bothSettings.promise;
      return null;
    },
  });
  const page = get("/deals", { cookie });
  await sessionAsked.promise;
  await bothSettings.promise;
  answerSession.resolve(Response.json({ actor: { slug: "joe" } }));
  const response = await page;
  assert.equal(response.status, 200);
  assert.match(await response.text(), /page/);
  assert.deepEqual(reads.toSorted(), ["deal-cutover-date", "deal-tours-from-engine"]);
});

test("a refused gate redirects cleanly and never fetches the page", async () => {
  const { assets, get } = fixture({
    session: async () => new Response(null, { status: 401 }),
    kv: async () => "2026-01-01",
  });
  const response = await get("/deals?x=1");
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), `${origin}/auth/login?return_to=%2Fdeals%3Fx%3D1`);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(await response.text(), "");
  assert.equal(assets.length, 0);
});

test("an unavailable session check shows the sign-in page and never fetches the page", async () => {
  const { assets, get } = fixture({ session: async () => new Response(null, { status: 503 }), kv: async () => "on" });
  const response = await get("/deals", { cookie });
  assert.equal(response.status, 503);
  assert.match(await response.text(), /temporarily unavailable/);
  assert.equal(assets.length, 0);
});
