import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/worker.js";

const release = { APP_ENV: "staging", GIT_SHA: "0".repeat(40) };

test("the App uses PartnerApp and closes old transport paths with no CARR binding", async () => {
  const calls: string[] = [];
  const env = {
    ...release,
    PARTNER_APP: {
      fetch: async (request: Request) => {
        calls.push(new URL(request.url).pathname);
        return Response.json({ actor: { slug: "joe" }, csrf_token: "example" });
      },
    },
  };
  const ask = (path: string) => worker.fetch(new Request(`https://app.example.test${path}`), env);
  assert.equal((await ask("/auth/session")).status, 200);
  assert.equal((await ask("/pipeline/changes")).status, 200);
  for (const path of ["/api/system-work/session", "/api/call-context", "/api/post-call/sync", "/api/tours/library"]) {
    assert.equal((await ask(path)).status, 404, path);
  }
  assert.equal((await ask("/api/v1/call-sessions")).status, 410);
  assert.deepEqual(calls, ["/auth/session", "/api/engine/pipeline/changes"]);
});

test("the Deal Room hostname only redirects its admitted bookmarks", async () => {
  const env = { ...release, PARTNER_APP: { fetch: async () => assert.fail("bookmark used a service binding") } };
  const send = (path: string, method: string) =>
    worker.fetch(new Request(`https://dealroom.doctorcre.com${path}`, { method }), env);
  for (const [path, method] of [
    ["/", "GET"],
    ["/workspace.html?return_to=%2Finbox", "GET"],
    ["/deals", "HEAD"],
  ] as const) {
    const response = await send(path, method);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://app.doctorcre.com/deals");
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  for (const [path, method] of [
    ["/api/v1/business/clients", "GET"],
    ["/js/app.js", "GET"],
    ["/deals", "POST"],
  ] as const)
    assert.equal((await send(path, method)).status, 404);
});
