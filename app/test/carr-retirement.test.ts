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

test("the retired Deal Room hostname has no special bookmark redirect", async () => {
  const env = { ...release };
  const bookmark = await worker.fetch(new Request("https://dealroom.doctorcre.com/deals"), env);
  const ordinary = await worker.fetch(new Request("https://app.example.test/deals"), env);
  assert.equal(bookmark.status, ordinary.status);
  assert.equal(bookmark.headers.get("location"), ordinary.headers.get("location"));
  const response = await worker.fetch(new Request("https://dealroom.doctorcre.com/share-target"), env);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/deals");
});
