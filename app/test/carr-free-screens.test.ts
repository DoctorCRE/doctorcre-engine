import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import worker from "../src/worker.js";
import { legacyAsset, partnerPages } from "./fixtures/carr-free-pages.ts";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const origin = "https://app.example.test";

function app() {
  const carr: string[] = [];
  const engine: string[] = [];
  const assets: string[] = [];
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "staging",
    PARTNER_SIGN_IN: "engine",
    WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
    ENGINE_ROUTING: { get: async () => null },
    CARR: {
      fetch(request: Request) {
        carr.push(request.url);
        throw new Error("Unexpected CARR request");
      },
    },
    PARTNER_APP: {
      async fetch(request: Request) {
        const { pathname } = new URL(request.url);
        engine.push(pathname);
        if (pathname === "/api/engine/home/boot") return Response.json({});
        assert.equal(pathname, "/auth/session");
        return Response.json({ actor: { slug: "joe", display: "Example Partner" } });
      },
    },
    ASSETS: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        assets.push(path);
        return new Response(await readFile(new URL(`..${path}`, import.meta.url), "utf8"), {
          headers: { "content-type": "text/html" },
        });
      },
    },
  };
  const open = (path: string, init?: RequestInit) => worker.fetch(new Request(origin + path, init), env);
  return { env, carr, engine, assets, open };
}

for (const [path, asset] of partnerPages) {
  test(`${path} renders its signed-in shell without a direct CARR URL`, async (t) => {
    const outbound = t.mock.method(globalThis, "fetch", () =>
      assert.fail("An outbound request bypassed the service bindings"),
    );
    const { open, carr, engine, assets } = app();
    const response = await open(path);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /data-partner-sign-in="engine"/);
    assert.doesNotMatch(html, legacyAsset);
    // Home asks for its first reads beside the gate.
    assert.deepEqual(engine.sort(), path === "/" ? ["/api/engine/home/boot", "/auth/session"] : ["/auth/session"]);
    assert.deepEqual(assets, [asset]);
    assert.equal(outbound.mock.callCount(), 0);
    assert.deepEqual(carr, []);
  });
}

test("unsupported old URLs and stale tabs terminate before either backend is called", async () => {
  const { open, carr, engine, assets } = app();
  for (const [path, status, error] of [
    ["/api/room/today", 404, "not_found"],
    ["/api/v1/deal-deliverables", 404, "not_found"],
    ["/api/v1/fact-review/list", 404, "not_found"],
    ["/api/v1/call-sessions", 410, "phone_capture_retired"],
  ] as const) {
    const response = await open(path);
    assert.equal(response.status, status, path);
    assert.deepEqual(await response.json(), { error });
  }

  const staleTour = await open("/auth/session", { headers: { referer: `${origin}/tours/day.html` } });
  assert.equal(staleTour.status, 503);
  assert.deepEqual(await staleTour.json(), { error: "tour_day_moved" });

  const staleDeal = await open("/mcp", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "stale-deal",
      method: "tools/call",
      params: {
        name: "patch-deal-field",
        arguments: {
          deal: "00000000-0000-4000-8000-000000000001",
          field: "phase",
          value: "touring",
          phase_from: "research",
          idempotency_key: "00000000-0000-4000-8000-000000000002",
        },
      },
    }),
  });
  assert.equal(staleDeal.status, 200);
  const reply: unknown = await staleDeal.json();
  assert.partialDeepStrictEqual(reply, {
    id: "stale-deal",
    result: {
      isError: true,
      content: [
        {
          text: JSON.stringify({
            error: "version_conflict",
            hint: "Reload the deal before saving.",
          }),
        },
      ],
    },
  });
  assert.deepEqual(engine, []);
  assert.deepEqual(assets, []);
  assert.deepEqual(carr, []);
});
