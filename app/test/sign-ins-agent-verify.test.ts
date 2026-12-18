import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/worker.ts";

const origin = "https://app.example.test";
const link = "/auth/agent-verify?code=example-code";
const sessionCookie = "__Host-doctorcre_session=example-signed-token";
const issued = `${sessionCookie}; Path=/; Max-Age=1800; Secure; HttpOnly; SameSite=Lax`;

test("a one-time verification link reaches PartnerApp alone and keeps its cookie, redirect and referrer policy", async () => {
  const forwarded: Request[] = [];
  const env = {
    APP_ENV: "staging",
    GIT_SHA: "0".repeat(40),
    PARTNER_SIGN_IN: "engine",
    PARTNER_APP: {
      fetch: async (input: Request) => {
        forwarded.push(input);
        return new Response(null, {
          status: 303,
          headers: {
            location: `${origin}/deals`,
            "set-cookie": issued,
            "referrer-policy": "no-referrer",
            "cache-control": "public",
          },
        });
      },
    },
  };
  const response = await worker.fetch(
    new Request(origin + link, { headers: { cookie: "__Host-dealroom_session=stale; preference=example" } }),
    env,
  );
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), `${origin}/deals`);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.ok(response.headers.getSetCookie().includes(issued));
  assert.equal(forwarded.length, 1);
  const [request] = forwarded;
  assert.ok(request);
  assert.equal(request.url, origin + link);
  assert.equal(request.method, "GET");
  assert.equal(request.redirect, "manual");
  assert.equal(request.headers.get("cookie"), null);
});
