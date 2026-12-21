import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { verifySignedInScreens } from "../scripts/verify-signed-in-screens.ts";

const engine = "https://engine.example.test";
const app = "https://app.example.test";
const version = "deployed-version";
const accessId = "synthetic-access-id";
const accessSecret = "synthetic-access-secret";
const code = "synthetic-redeem-code";
const cookie = "__Host-doctorcre_session=synthetic-session-cookie";
const csrf = "synthetic-csrf-proof";
const client = "Synthetic Canary Client";
const privateText = [accessId, accessSecret, code, cookie.split("=")[1] ?? "", csrf, client];
const mint = "/jobs/agent-verify-session";
const redeem = "/auth/agent-verify";
const session = "/auth/session";
const signout = "/auth/signout";
const pages = ["/", "/deals", "/calendar", "/invoices", "/clients"];
const apis = [
  "/api/engine/home/boot",
  "/api/engine/deals",
  "/api/engine/calendar/list",
  "/api/engine/invoices",
  "/api/engine/clients",
];
const expected = { signed_in: true, read_only: true, screens_checked: 5, apis_checked: 5, signed_out: true };
const actor = { slug: "joe", display: "Synthetic Partner" };

function signedIn(body: object = { actor, read_only: true, csrf_token: csrf }, provider = "engine") {
  return Response.json(body, { headers: { "x-doctorcre-partner-sign-in": provider } });
}

function html(timing = `edge;dur=1, version;desc="${version}"`) {
  return new Response("<!doctype html>", {
    headers: { "content-type": "text/html; charset=utf-8", "server-timing": timing },
  });
}

function fixture(overrides: Record<string, () => Response> = {}) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const delays: number[] = [];
  const warnings: string[] = [];
  const options = {
    engineOrigin: engine,
    appOrigin: app,
    providerVersion: version,
    accessId,
    accessSecret,
    pause: (ms: number) => {
      delays.push(ms);
    },
    warn: (message: string) => {
      warnings.push(message);
    },
    fetch: async (url: URL, init: RequestInit) => {
      calls.push({ url, init });
      const path = url.pathname;
      if (overrides[path]) return overrides[path]();
      if (path === mint) return Response.json({ url: `${app}${redeem}?code=${code}` }, { status: 201 });
      if (path === redeem) {
        return new Response(null, {
          status: 303,
          headers: [
            ["set-cookie", "unrelated=example; Expires=Thu, 01 Jan 1970 00:00:00 GMT"],
            ["set-cookie", `${cookie}; Secure; HttpOnly`],
            ["location", "/"],
          ],
        });
      }
      if (path === session) return signedIn();
      if (path === signout) return new Response(null, { status: 303, headers: { location: "/" } });
      if (pages.includes(path)) return html();
      if (apis.includes(path)) return Response.json({ client });
      throw new Error("unexpected route");
    },
  };
  return { options, calls, delays, warnings, paths: () => calls.map(({ url }) => url.pathname) };
}

function assertPrivate(output: string) {
  for (const value of privateText) assert.equal(output.includes(value), false);
}

async function refuses(options: ReturnType<typeof fixture>["options"], pattern: RegExp) {
  await assert.rejects(verifySignedInScreens(options), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, pattern);
    assertPrivate(inspect(error));
    return true;
  });
}

test("checks every authenticated route and signs out using the Engine proof", async () => {
  const { options, calls, paths, warnings } = fixture();
  assert.deepEqual(await verifySignedInScreens(options), expected);
  assert.deepEqual(paths(), [mint, redeem, session, ...pages, ...apis, signout]);
  assert.deepEqual(warnings, []);
  const [mintCall, redemption, ...signedInCalls] = calls;
  assert.equal(mintCall?.url.origin, engine);
  assert.equal(mintCall?.init.method, "POST");
  const mintHeaders = new Headers(mintCall?.init.headers);
  assert.equal(mintHeaders.get("content-type"), "application/json");
  assert.equal(mintHeaders.get("engine-job"), "agent_verify");
  assert.equal(mintHeaders.get("cf-access-client-id"), accessId);
  assert.equal(mintHeaders.get("cf-access-client-secret"), accessSecret);
  assert.equal(mintCall?.init.body, '{"partner_slug":"joe","return_to":"/"}');
  assert.equal(redemption?.url.href, `${app}${redeem}?code=${code}`);
  for (const { url, init } of calls) {
    assert.equal(init.redirect, "manual");
    if (url.pathname === mint) continue;
    assert.equal(url.origin, app);
    const headers = new Headers(init.headers);
    assert.equal(headers.has("cf-access-client-id"), false);
    assert.equal(headers.has("cf-access-client-secret"), false);
  }
  for (const { url, init } of signedInCalls) {
    const headers = new Headers(init.headers);
    assert.equal(headers.get("cookie"), cookie);
    assert.equal(init.method, url.pathname === signout ? "POST" : "GET");
  }
  const signoutHeaders = new Headers(calls.at(-1)?.init.headers);
  assert.equal(signoutHeaders.get("origin"), app);
  assert.equal(signoutHeaders.get("sec-fetch-site"), "same-origin");
  assert.equal(signoutHeaders.get("x-carr-csrf"), csrf);
});

test("refuses missing or blank credentials before any request", async () => {
  for (const credentials of [{ accessId: "" }, { accessSecret: "  " }]) {
    const { options, calls } = fixture();
    await refuses({ ...options, ...credentials }, /missing.*Access credentials/i);
    assert.equal(calls.length, 0);
  }
});

test("only the Engine's read-only partner session can start screen checks", async () => {
  for (const response of [
    () => signedIn({ actor, read_only: false, csrf_token: csrf }),
    () => signedIn({ actor, read_only: "true", csrf_token: csrf }),
    () => signedIn({ actor, read_only: true, csrf_token: "" }),
    () => signedIn({ actor: { ...actor, slug: "" }, read_only: true, csrf_token: csrf }),
    () => signedIn(undefined, "other"),
    () => Response.json({ read_only: true }, { status: 401 }),
  ]) {
    const { options, paths } = fixture({ [session]: response });
    await refuses(options, /session.*\/auth\/session/i);
    assert.deepEqual(paths(), [mint, redeem, session, signout]);
  }
});

test("mint refuses authorization failures immediately", async () => {
  const { options, paths, delays } = fixture({ [mint]: () => new Response(client, { status: 403 }) });
  await refuses(options, /mint.*HTTP 403/i);
  assert.deepEqual(paths(), [mint]);
  assert.deepEqual(delays, []);
});

test("mint retries network errors, 408, 429, and 503 with bounded delays", async () => {
  for (const transient of [
    () => {
      throw new TypeError(privateText.join(" "));
    },
    ...[408, 429, 503].map((status) => () => new Response(client, { status, headers: { "retry-after": "1" } })),
  ]) {
    let count = 0;
    const { options, delays } = fixture({
      [mint]: () => {
        if (count++ === 0) return transient();
        return Response.json({ url: `${app}${redeem}?code=${code}` }, { status: 201 });
      },
    });
    assert.deepEqual(await verifySignedInScreens(options), expected);
    assert.equal(count, 2);
    assert.equal(delays.length, 1);
    assert.ok(delays.every((delay) => delay > 0 && delay <= 8_000));
  }
});

test("mint rejects responses that cannot be redeemed on the App", async () => {
  for (const respond of [
    () => Response.json({ url: `https://outside.example.test${redeem}?code=${code}` }, { status: 201 }),
    () => Response.json({ url: `${app}/auth/login?code=${code}` }, { status: 201 }),
    () => Response.json({ url: `${app}${redeem}?code=` }, { status: 201 }),
    () => Response.json({ url: `${app}${redeem}?code=${code}` }, { status: 200 }),
    () => new Response(client, { status: 201 }),
  ]) {
    const { options, paths } = fixture({ [mint]: respond });
    await refuses(options, /mint/i);
    assert.deepEqual(paths(), [mint]);
  }
});

test("mint stops when the retry delay exceeds the budget and keeps network errors private", async () => {
  const delayed = fixture({
    [mint]: () => new Response(client, { status: 429, headers: { "retry-after": "60" } }),
  });
  await refuses(delayed.options, /mint.*HTTP 429/i);
  assert.deepEqual(delayed.paths(), [mint]);
  assert.deepEqual(delayed.delays, []);

  const unavailable = fixture({
    [mint]: () => {
      throw new TypeError(privateText.join(" "));
    },
  });
  await refuses(unavailable.options, /mint.*network error/i);
  assert.deepEqual(unavailable.paths(), [mint, mint, mint]);
});

test("redeem requires a session cookie and a redirect to the App home", async () => {
  for (const headers of [
    { "set-cookie": "unrelated=example", location: "/" },
    { "set-cookie": cookie, location: "https://outside.example.test/" },
    { "set-cookie": cookie, location: "/auth/login" },
    { "set-cookie": cookie, location: "" },
  ]) {
    const { options, paths } = fixture({ [redeem]: () => new Response(null, { status: 303, headers }) });
    await refuses(options, /redeem.*\/auth\/agent-verify/i);
    assert.deepEqual(paths(), headers["set-cookie"] === cookie ? [mint, redeem, signout] : [mint, redeem]);
  }
});

test("redeem accepts a 302 and the combined Set-Cookie fallback", async () => {
  const { options } = fixture({
    [redeem]: () => {
      const response = new Response(null, {
        status: 302,
        headers: {
          "set-cookie": `unrelated=example; Expires=Thu, 01 Jan 1970 00:00:00 GMT, ${cookie}; Secure; HttpOnly`,
          location: app,
        },
      });
      Object.defineProperty(response.headers, "getSetCookie", { value: undefined });
      return response;
    },
  });
  assert.deepEqual(await verifySignedInScreens(options), expected);
});

test("a login redirect refuses immediately and still signs out", async () => {
  const { options, paths, warnings } = fixture({
    "/deals": () => new Response(client, { status: 302, headers: { location: "/auth/login" } }),
    [signout]: () => new Response(privateText.join(" "), { status: 500 }),
  });
  await refuses(options, /screen.*\/deals.*HTTP 302/i);
  assert.deepEqual(paths(), [mint, redeem, session, "/", "/deals", signout]);
  assert.deepEqual(warnings, []);
});

test("a screen refuses an HTML challenge and a non-HTML response", async () => {
  for (const response of [
    () => new Response(client, { headers: { "content-type": "text/html", "cf-mitigated": "challenge" } }),
    () => Response.json({ client }),
  ]) {
    const { options, paths } = fixture({ "/": response });
    await refuses(options, /screen.*\/.*HTTP 200/i);
    assert.deepEqual(paths(), [mint, redeem, session, "/", signout]);
  }
});

test("a screen retries stale version timing and a transient 503", async () => {
  const responses = [html('version;desc="stale"'), new Response(client, { status: 503 }), html()];
  const { options, paths, delays } = fixture({ "/": () => responses.shift() ?? html() });
  assert.deepEqual(await verifySignedInScreens(options), expected);
  assert.equal(paths().filter((path) => path === "/").length, 3);
  assert.equal(delays.length, 2);
});

test("a screen with permanently stale timing fails within the retry budget", async () => {
  const { options, paths, delays } = fixture({ "/": () => html(`version;desc="stale-${version}"`) });
  await refuses(options, /screen.*\/.*stale.*HTTP 200/i);
  assert.equal(paths().filter((path) => path === "/").length, 3);
  assert.equal(paths().at(-1), signout);
  assert.equal(delays.length, 2);
});

test("version timing is optional and an unrelated timing metric is ignored", async () => {
  const { options } = fixture({ "/": () => html('edge;desc="unrelated"'), "/deals": () => html("") });
  assert.deepEqual(await verifySignedInScreens(options), expected);
  const noVersion = fixture({ "/": () => html('version;desc="unrequested"') });
  assert.deepEqual(await verifySignedInScreens({ ...noVersion.options, providerVersion: "" }), expected);
});

test("Engine read failures keep response bodies private and still sign out", async () => {
  for (const response of [
    () => Response.json({ client }, { status: 500 }),
    () => new Response(privateText.join(" "), { headers: { "content-type": "application/json" } }),
    () => new Response(JSON.stringify({ client }), { headers: { "content-type": "text/plain" } }),
    () => Response.json([client]),
    () => Response.json(null),
  ]) {
    const { options, paths, calls } = fixture({ "/api/engine/deals": response });
    await refuses(options, /API.*\/api\/engine\/deals.*HTTP (200|500)/i);
    assert.deepEqual(paths(), [mint, redeem, session, ...pages, ...apis.slice(0, 2), signout]);
    assert.equal(new Headers(calls.at(-1)?.init.headers).get("x-carr-csrf"), csrf);
  }
});

test("sign-out failure after successful verification issues a sanitized warning", async () => {
  const { options, warnings } = fixture({ [signout]: () => new Response(privateText.join(" "), { status: 500 }) });
  assert.deepEqual(await verifySignedInScreens(options), { ...expected, signed_out: false });
  assert.match(warnings.join("\n"), /sign.?out.*HTTP 500/i);
  assertPrivate(warnings.join("\n"));
});

test("the CLI prints a compact success or a sanitized failure", () => {
  const responses = {
    [mint]: { status: 201, body: JSON.stringify({ url: `${app}${redeem}?code=${code}` }) },
    [redeem]: { status: 303, headers: { "set-cookie": cookie, location: "/" } },
    [session]: {
      status: 200,
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      body: JSON.stringify({ actor, read_only: true, csrf_token: csrf }),
    },
    [signout]: { status: 303 },
    ...Object.fromEntries(pages.map((path) => [path, { status: 200, headers: { "content-type": "text/html" } }])),
    ...Object.fromEntries(
      apis.map((path) => [
        path,
        { status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ client }) },
      ]),
    ),
  };
  for (const failing of [false, true]) {
    const fixtureResponses = failing
      ? {
          ...responses,
          "/api/engine/clients": {
            status: 200,
            headers: { "content-type": "application/json" },
            body: privateText.join(" "),
          },
        }
      : responses;
    const module = `globalThis.fetch = async (url) => {
      const { body, ...init } = ${JSON.stringify(fixtureResponses)}[new URL(url).pathname];
      return new Response(body, init);
    };`;
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(module)}`,
        fileURLToPath(new URL("../scripts/verify-signed-in-screens.ts", import.meta.url)),
        engine,
        app,
        version,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          AGENT_VERIFY_ACCESS_CLIENT_ID: accessId,
          AGENT_VERIFY_ACCESS_CLIENT_SECRET: accessSecret,
        },
      },
    );
    assert.ifError(result.error);
    assertPrivate(result.stdout + result.stderr);
    if (failing) {
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /API.*\/api\/engine\/clients.*HTTP 200/i);
    } else {
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout.trim(), JSON.stringify(expected));
    }
  }
});
