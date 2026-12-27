import assert from "node:assert/strict";

import test from "node:test";

import worker from "../src/worker.ts";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const origin = "https://app.example.test";

const payload = '{ "amount": "100.00", "synthetic": true }';
function call(name = "deal-room-board", args: unknown = {}, extra = {}) {
  return { jsonrpc: "2.0", id: "synthetic-request", method: "tools/call", params: { name, arguments: args }, ...extra };
}
function fixture(
  value: unknown = "on",
  answer: (request: Request) => Promise<Response> = async () => new Response(payload),
) {
  const engine: Request[] = [];
  const carr: string[] = [];
  const kv: unknown[] = [];
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "staging",
    ENGINE_ROUTING: {
      get: async (...args: unknown[]) => {
        kv.push(args);
        if (value instanceof Error) throw value;
        return value instanceof Map ? (value.get(args[0]) ?? null) : value;
      },
    },
    PARTNER_APP: {
      fetch: async (request: Request) => {
        engine.push(request);
        return answer(request);
      },
    },
    CARR: {
      fetch: async (request: Request) => {
        carr.push(await request.text());
        return new Response("old");
      },
    },
  };
  const send = (body = call(), headers: HeadersInit = { origin, cookie: "__Host-doctorcre_session=synthetic" }) =>
    worker.fetch(
      new Request(`${origin}/mcp`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
      env,
    );
  return { env, send, engine, carr, kv };
}

for (const verb of ["today-triage", "calendar-meeting-prep", "list-email-thread-filings"]) {
  for (const [shape, request] of [
    ["direct", call(verb)],
    ["wrapped", call("call-verb", { verb, args: {} })],
    ["wrapped with JSON arguments", call("call-verb", { verb, args: "{}" })],
  ] as const) {
    test(`refuses ${shape} ${verb} after Home cutover with CARR sign-in`, async () => {
      const { send, carr, engine } = fixture(new Map());
      const response = await send(request);
      assert.deepEqual(carr, []);
      assert.deepEqual(engine, []);
      const reply = await response.json();
      assert.equal(reply.id, request.id);
      assert.equal(reply.result.isError, true);
      assert.equal(JSON.parse(reply.result.content[0].text).error, "home_routing_changed");
    });
  }
}

test("Lead email acknowledgement uses only the engine changes route", async () => {
  const lead_id = "00000000-0000-4000-8000-000000000010";
  const args = { lead_id, base_version: 42, expected_actor: "joe", idempotency_key: lead_id };
  const command = call("acknowledge-lead-email", args);
  const switches = new Map([
    ["leads-from-engine", "on"],
    ["deals-saves-from-engine", "on"],
  ]);
  const enabled = fixture(switches, async () => Response.json({ ok: true, lead_id }));
  const reply = await (await enabled.send(command)).json();
  assert.deepEqual(JSON.parse(reply.result.content[0].text), { ok: true, lead_id });
  const request = enabled.engine[0];
  assert.ok(request);
  assert.equal(request.url, `${origin}/api/engine/leads/${lead_id}/changes`);
  const { lead_id: _, ...body } = args;
  assert.deepEqual(await request.json(), { ...body, action: "acknowledge_email" });
  assert.deepEqual(enabled.carr, []);

  const unavailable = fixture(switches, async () => Response.json({ error: "database_unavailable" }, { status: 503 }));
  assert.equal((await unavailable.send(command)).status, 503);
  assert.deepEqual(unavailable.carr, []);
});

test("old installed-app share URLs lead to Deals without forwarding the file", async () => {
  const files = new FormData();
  files.set("files", new File(["synthetic"], "Example.pdf", { type: "application/pdf" }));
  for (const signIn of ["carr", "engine"]) {
    const f = fixture(nextDealsOn);
    const env = { ...f.env, PARTNER_SIGN_IN: signIn };
    for (const [path, method] of [
      ["/share-target", "GET"],
      ["/share-target", "POST"],
      ["/share-intake.html", "GET"],
    ] as const) {
      const response = await worker.fetch(
        new Request(origin + path, { method, body: method === "POST" ? files : null }),
        env,
      );
      assert.equal(response.status, 303, `${signIn} ${method} ${path}`);
      assert.equal(response.headers.get("location"), "/deals");
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
    assert.deepEqual(f.carr, []);
    assert.deepEqual(f.engine, []);
  }
});

test("old deliverable HTTP routes are retired in both sign-in modes", async () => {
  for (const signIn of ["carr", "engine"]) {
    const f = fixture(nextDealsOn);
    const env = { ...f.env, PARTNER_SIGN_IN: signIn };
    for (const [path, method] of [
      ["", "POST"],
      ["/demo-deal", "GET"],
      ["/demo-deal/demo-file/download", "GET"],
      ["/demo-deal/demo-file/bytes", "PUT"],
    ] as const) {
      const response = await worker.fetch(new Request(origin + "/api/v1/deal-deliverables" + path, { method }), env);
      assert.equal(response.status, 404, `${signIn} ${method} ${path}`);
    }
    assert.deepEqual(f.carr, []);
    assert.deepEqual(f.engine, []);
  }
});

test("Knowledge and engine Vendors can open an authorized filed document with Deals reads off", async () => {
  const url = `${origin}/api/engine/documents/00000000-0000-4000-8000-000000000001`;
  const otherUrl = `${origin}/api/engine/documents/00000000-0000-4000-8000-000000000002`;
  const headers = { cookie: "__Host-doctorcre_session=synthetic" };
  const bytes = new Uint8Array([0, 128, 255]);
  for (const [screen, switches] of [
    ["/knowledge", new Map()],
    ["/vendors", new Map([["clients-vendors-from-engine", "on"]])],
  ] as const) {
    const { env, engine, carr } = fixture(switches, async (request) => {
      if (request.headers.get("cookie") !== headers.cookie) return new Response(null, { status: 401 });
      if (new URL(request.url).pathname === "/auth/session") return Response.json({ actor: { slug: "joe" } });
      if (request.url !== url) return new Response(null, { status: 404 });
      return new Response(bytes, {
        headers: { "content-disposition": 'attachment; filename="Example.pdf"', "content-type": "application/pdf" },
      });
    });
    const signedIn = {
      ...env,
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      ASSETS: {
        fetch: async () => new Response("<html><body></body></html>", { headers: { "content-type": "text/html" } }),
      },
    };
    const page = await worker.fetch(new Request(origin + screen, { headers }), signedIn);
    assert.equal(page.status, 200);
    if (screen === "/vendors") assert.match(await page.text(), /data-clients-vendors-from-engine/);
    const response = await worker.fetch(new Request(url, { headers }), signedIn);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-disposition"), 'attachment; filename="Example.pdf"');
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes);
    assert.equal((await worker.fetch(new Request(url), signedIn)).status, 401);
    assert.equal((await worker.fetch(new Request(otherUrl, { headers }), signedIn)).status, 404);
    assert.deepEqual(
      engine
        .filter((request) => new URL(request.url).pathname !== "/auth/session")
        .map((request) => [request.url, request.headers.get("cookie")]),
      [
        [url, headers.cookie],
        [url, null],
        [otherUrl, headers.cookie],
      ],
    );
    assert.equal(carr.length, 0);
  }
});

test("on routes declared board arguments on app host and wraps verbatim body", async () => {
  const f = fixture();
  const response = await f.send(call("deal-room-board", { workspace: "all deals", account_client_id: "demo&id" }));
  assert.equal(f.engine.length, 1);
  assert.equal(f.carr.length, 0);
  const request = f.engine[0];
  assert.ok(request);
  assert.equal(request.url, `${origin}/api/engine/deals?workspace=all+deals&account_client_id=demo%26id`);
  assert.equal(request.method, "GET");
  assert.equal(request.headers.get("cookie"), "__Host-doctorcre_session=synthetic");
  assert.equal(request.headers.get("origin"), origin);
  assert.deepEqual(f.kv, []);
  assert.deepEqual(await response.json(), {
    jsonrpc: "2.0",
    id: "synthetic-request",
    result: { content: [{ type: "text", text: payload }] },
  });
});

test("one deal encodes its reference and optional board arguments are absent", async () => {
  const f = fixture();
  await f.send(call("get-deal-room", { deal: "demo/a?b#c" }));
  assert.equal(f.engine[0]?.url, `${origin}/api/engine/deals/demo%2Fa%3Fb%23c`);
  await f.send();
  assert.equal(f.engine[1]?.url, `${origin}/api/engine/deals`);
});

test("the Deal page asks the Engine to leave its folded sections for later", async () => {
  const f = fixture();
  await f.send(call("get-deal-room", { deal: "demo", defer_sections: true }));
  assert.equal(f.engine[0]?.url, `${origin}/api/engine/deals/demo?defer_sections=true`);
  await f.send(call("get-deal-room", { deal: "demo", defer_sections: "yes" }));
  assert.equal(f.engine.length, 1, "any other value never reaches the Engine");
});

test("the Deals board forwards true and refuses other timeline deferral values", async () => {
  const f = fixture();
  await f.send(call("deal-room-board", { workspace: "team", defer_timeline: true }));
  assert.equal(f.engine[0]?.url, `${origin}/api/engine/deals?workspace=team&defer_timeline=true`);
  for (const defer_timeline of [false, "true", 1, null])
    await f.send(call("deal-room-board", { workspace: "team", defer_timeline }));
  assert.equal(f.engine.length, 1);
});

test("the Deal Room people picker searches engine people before the result limit", async () => {
  const args = { query: "Example & Co" };
  const body = call("search-parties-v1", args);
  const parties = JSON.stringify({
    ok: true,
    schema_version: "party-search.v1",
    parties: [{ id: "synthetic-person", display_name: "Example Person", kind: "person" }],
  });
  const enabled = fixture(new Map([["deals-from-engine", "on"]]), async () => new Response(parties));
  const response = await enabled.send(body);
  assert.equal(enabled.engine[0]?.url, `${origin}/api/engine/parties/search?kind=person&query=Example+%26+Co`);
  assert.equal((await response.json()).result.content[0].text, parties);
  assert.deepEqual(enabled.carr, []);
});

for (const status of [400, 404, 409, 422]) {
  test(`domain refusal ${status} wraps raw text and renews cookies`, async () => {
    const f = fixture(
      "on",
      async () =>
        new Response('{"error":"synthetic_refusal"}', {
          status,
          headers: [
            ["set-cookie", "session=fresh"],
            ["set-cookie", "other=fresh"],
          ],
        }),
    );
    const response = await f.send();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      jsonrpc: "2.0",
      id: "synthetic-request",
      result: { content: [{ type: "text", text: '{"error":"synthetic_refusal"}' }], isError: true },
    });
    assert.deepEqual(response.headers.getSetCookie(), ["session=fresh", "other=fresh"]);
    assert.equal(f.carr.length, 0);
  });
}
for (const status of [401, 403, 429]) {
  test(`refusal ${status} passes through without fallback`, async () => {
    const f = fixture(
      "on",
      async () => new Response(payload, { status, headers: { "retry-after": "5", "set-cookie": "session=fresh" } }),
    );
    const response = await f.send();
    assert.equal(response.status, status);
    assert.equal(await response.text(), payload);
    assert.equal(response.headers.get("retry-after"), "5");
    assert.equal(response.headers.get("set-cookie"), "session=fresh");
    assert.equal(f.carr.length, 0);
  });
}

test("foreign origin refuses before engine GET can bypass CSRF", async () => {
  const f = fixture();
  const response = await f.send(call(), {
    origin: "https://foreign.example.test",
    cookie: "__Host-doctorcre_session=synthetic",
  });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: "origin_mismatch" });
  assert.equal(f.engine.length, 0);
  assert.equal(f.carr.length, 0);
});

test("successful engine answer renews all session cookies", async () => {
  const f = fixture(
    "on",
    async () =>
      new Response(payload, {
        headers: [
          ["set-cookie", "session=fresh"],
          ["set-cookie", "other=fresh"],
        ],
      }),
  );
  assert.deepEqual((await f.send()).headers.getSetCookie(), ["session=fresh", "other=fresh"]);
});

const leadsOn = new Map([["leads-from-engine", "on"]]);

const leadBoard = call("lead-board", { workspace: "leads" });

// An engine answer that never comes; `asked` settles once the engine has the read.
function silentEngine() {
  let heard = () => {};
  const asked = new Promise<void>((resolve) => {
    heard = resolve;
  });
  let reply: (response: Response) => void = () => {};
  const answer = () => {
    heard();
    return new Promise<Response>((resolve) => {
      reply = resolve;
    });
  };
  return { asked, answer, reply: (response: Response) => reply(response) };
}

// Production and staging: the old system answers nothing, so a read waits for the engine.
function engineSignInFixture(answer: () => Promise<Response>) {
  const f = fixture(leadsOn, answer);
  return f;
}

for (const [read, body] of [
  ["lead board", leadBoard],
  ["Deals board", call("deal-room-board", { workspace: "team" })],
] as const) {
  test(`On engine sign-in a ${read} answer slower than two seconds reaches the partner`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const engine = silentEngine();
    const f = engineSignInFixture(engine.answer);
    const response = f.send(body);
    await engine.asked;
    t.mock.timers.tick(9_999);
    engine.reply(new Response(payload));
    const reply = await (await response).json();
    assert.equal(reply.result.content[0].text, payload);
    assert.deepEqual(f.carr, []);
  });
}

test("On engine sign-in a read the engine never answers ends unavailable after ten seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const engine = silentEngine();
  const f = engineSignInFixture(engine.answer);
  const response = f.send(leadBoard);
  await engine.asked;
  t.mock.timers.tick(10_000);
  const answered = await response;
  assert.equal(answered.status, 503);
  assert.deepEqual(await answered.json(), { error: "engine_unavailable" });
  assert.deepEqual(f.carr, []);
});
const cursor = { occurred_at: "2026-01-02T03:04:05.123+00:00", id: "00000000-0000-4000-8000-000000000002" };
for (const [name, args, path] of [
  ["lead-board", { workspace: "leads" }, "/api/engine/leads?workspace=leads"],
  [
    "lead-board",
    {
      workspace: "leads",
      lead_id: "00000000-0000-4000-8000-000000000001",
      correspondence_cursor: cursor,
      stage_history_cursor: "12",
    },
    `/api/engine/leads?workspace=leads&lead_id=00000000-0000-4000-8000-000000000001&correspondence_cursor=${encodeURIComponent(JSON.stringify(cursor))}&stage_history_cursor=12`,
  ],
  ["quiet-follow-ups", {}, "/api/engine/quiet-follow-ups"],
  [
    "quiet-follow-ups",
    { lead_days: 45, vendor_days: 90, owner_slug: "example-partner" },
    "/api/engine/quiet-follow-ups?lead_days=45&vendor_days=90&owner_slug=example-partner",
  ],
  ["list-practice-origination", { limit: 25, before_id: "7" }, "/api/engine/reasons-to-reach-out?limit=25&before_id=7"],
] as const) {
  test(`leads switch routes ${name} ${JSON.stringify(args)} to its engine read`, async () => {
    const f = fixture(leadsOn);
    const response = await f.send(call(name, args));
    assert.equal(f.engine[0]?.url, `${origin}${path}`);
    assert.equal(f.engine[0]?.headers.get("cookie"), "__Host-doctorcre_session=synthetic");
    assert.deepEqual(f.kv, []);
    assert.equal(f.carr.length, 0);
    assert.deepEqual((await response.json()).result, { content: [{ type: "text", text: payload }] });
  });
}

for (const body of [
  call("lead-board", {}),
  call("lead-board", { workspace: "other" }),
  call("lead-board", { workspace: "leads", correspondence_cursor: "text" }),
  call("lead-board", { workspace: "leads", correspondence_cursor: [] }),
  call("lead-board", { workspace: "leads", correspondence_cursor: null }),
  call("list-practice-origination", { limit: "25" }),
  call("list-practice-origination", { limit: 25, extra: "x" }),
  call("quiet-follow-ups", { lead_days: "45" }),
  call("quiet-follow-ups", { constructor: "x" }),
  call("quiet-follow-ups", JSON.parse('{"__proto__": "x"}')),
]) {
  test(`ineligible leads call stays on CARR without reading the switch ${JSON.stringify(body.params)}`, async () => {
    const f = fixture(leadsOn);
    assert.equal((await f.send(body)).status, 404);
    assert.equal(f.engine.length, 0);
    assert.equal(f.kv.length, 0);
  });
}

test("numeric MCP request id survives engine wrapping", async () => {
  const f = fixture();
  const response = await f.send(call("deal-room-board", {}, { id: 0 }));
  assert.equal((await response.json()).id, 0);
});

for (const method of ["GET", "HEAD"]) {
  test(`direct engine ${method} preserves the request without reading KV`, async () => {
    const f = fixture(new Error("KV must not be read"), async () => new Response(method === "HEAD" ? null : payload));
    const url = `${origin}/api/engine/deals/demo%2Fa?workspace=all%20deals&workspace=mine`;
    const response = await worker.fetch(
      new Request(url, {
        method,
        headers: { cookie: "__Host-doctorcre_session=synthetic", origin, accept: "application/json" },
      }),
      f.env,
    );
    assert.equal(response.status, 200);
    assert.equal(await response.text(), method === "HEAD" ? "" : payload);
    assert.equal(f.engine.length, 1);
    const request = f.engine[0];
    assert.ok(request);
    assert.equal(request.url, url);
    assert.equal(request.method, method);
    assert.equal(request.headers.get("cookie"), "__Host-doctorcre_session=synthetic");
    assert.equal(request.headers.get("origin"), origin);
    assert.equal(request.headers.get("accept"), "application/json");
    assert.equal(request.redirect, "manual");
    assert.deepEqual(f.kv, []);
    assert.deepEqual(f.carr, []);
  });
}

for (const status of [200, 302, 401, 403, 429, 503]) {
  test(`direct engine response ${status} preserves body, headers and separate cookies`, async () => {
    const upstream = new Response(payload, {
      status,
      statusText: "Synthetic",
      headers: [
        ["content-type", "application/json"],
        ["location", "/auth/login"],
        ["retry-after", "5"],
        ["set-cookie", "session=fresh; Expires=Wed, 21 Oct 2037 07:28:00 GMT; HttpOnly"],
        ["set-cookie", "other=fresh; Secure"],
      ],
    });
    const f = fixture("off", async () => upstream);
    const response = await worker.fetch(new Request(`${origin}/api/engine/deals?workspace=mine`), f.env);
    assert.equal(response.status, status);
    assert.equal(response.statusText, upstream.statusText);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("retry-after"), upstream.headers.get("retry-after"));
    assert.deepEqual(response.headers.getSetCookie(), upstream.headers.getSetCookie());
    assert.equal(await response.text(), payload);
    assert.deepEqual(f.kv, []);
    assert.deepEqual(f.carr, []);
  });
}

for (const appEnv of ["staging", "production"]) {
  test(`direct engine POST forwards unchanged bytes and security headers in ${appEnv}`, async () => {
    const upstream = new Response(payload, { status: 503, headers: { "retry-after": "5" } });
    const f = fixture(new Error("KV must not be read"), async () => upstream);
    const url = `${origin}/api/engine/presence?field=phase%20name&field=other`;
    const body = new Uint8Array([0, 255, 13, 10, 32, 123, 125]);
    const headers = {
      cookie: "__Host-doctorcre_session=synthetic",
      origin,
      "sec-fetch-site": "same-origin",
      "x-carr-csrf": "synthetic-csrf",
      "content-type": "application/octet-stream",
    };
    const response = await worker.fetch(new Request(url, { method: "POST", headers, body }), {
      ...f.env,
      APP_ENV: appEnv,
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("retry-after"), "5");
    assert.equal(await response.text(), payload);
    assert.equal(f.engine.length, 1);
    const request = f.engine[0];
    assert.ok(request);
    assert.equal(request.method, "POST");
    assert.equal(request.url, url);
    assert.deepEqual(new Uint8Array(await request.arrayBuffer()), body);
    for (const [name, value] of Object.entries(headers)) assert.equal(request.headers.get(name), value);
    assert.equal(request.redirect, "manual");
    assert.deepEqual(f.kv, []);
    assert.deepEqual(f.carr, []);
  });
}

for (const method of ["PUT", "PATCH", "DELETE", "OPTIONS"]) {
  test(`direct engine ${method} refuses with Allow before accessing bindings`, async () => {
    const response = await worker.fetch(new Request(`${origin}/api/engine/deals`, { method }), {
      GIT_SHA: "0".repeat(40),
      APP_ENV: "staging",
    });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "GET, HEAD, POST");
    assert.deepEqual(await response.json(), { error: "method_not_allowed" });
  });
}

test("direct engine missing binding returns fixed unavailable response", async () => {
  const f = fixture();
  const { PARTNER_APP, ...env } = f.env;
  assert.ok(PARTNER_APP);
  const response = await worker.fetch(new Request(`${origin}/api/engine/deals`), env);
  assert.equal(response.status, 503);
  assert.equal(await response.text(), '{"error":"engine_unavailable"}');
  assert.deepEqual(f.kv, []);
  assert.deepEqual(f.carr, []);
});

test("direct engine throwing binding returns fixed unavailable response without details", async () => {
  const f = fixture("on", async () => {
    throw new Error("sensitive synthetic details");
  });
  const response = await worker.fetch(new Request(`${origin}/api/engine/deals`), f.env);
  assert.equal(response.status, 503);
  assert.equal(await response.text(), '{"error":"engine_unavailable"}');
  assert.deepEqual(f.kv, []);
  assert.deepEqual(f.carr, []);
});

for (const path of ["/api/engine", "/api/engine-other/deals"]) {
  test(`direct engine prefix excludes ${path}`, async () => {
    const f = fixture();
    const response = await worker.fetch(new Request(`${origin}${path}`), f.env);
    assert.equal(response.status, 404);
    assert.deepEqual(f.engine, []);
    assert.deepEqual(f.kv, []);
  });
}

test("Home inbox uses the engine without consulting KV", async () => {
  const f = fixture(new Map([["home-from-engine", "off"]]), async () => new Response(null, { status: 503 }));
  const response = await f.send(call("read-home-inbox-v5"));
  assert.equal(response.status, 503);
  assert.equal(f.engine[0]?.url, origin + "/api/engine/home/inbox");
  assert.deepEqual(f.kv, []);
  assert.deepEqual(f.carr, []);
});

test("Home refuses old mark writes from a snapshot loaded before the switch", async () => {
  const f = fixture(new Map());
  const response = await f.send(
    call("settle-home-inbox", {
      idempotency_key: "4c719df9-2168-4b5a-a26b-95b20376a75f",
      items: [{ item_id: "next_action:00000000-0000-0000-0000-000000000001", base_version: "legacy" }],
    }),
  );
  assert.equal(JSON.parse((await response.json()).result.content[0].text).error, "home_routing_changed");
  assert.equal(f.engine.length + f.carr.length, 0);
});

const markPaidArgs = {
  commission_id: "00000000-0000-4000-8000-000000000001",
  base_version: 0,
  received_on: "2026-10-02",
  idempotency_key: "00000000-0000-4000-8000-000000000002",
};
const markPaid = call("record-commission-receipt", markPaidArgs);
const invoicesOn = new Map([["invoices-from-engine", "on"]]);

test("Mark paid follows the invoice tracker switch", async () => {
  const receipt = { ok: true, id: markPaidArgs.commission_id, received_on: markPaidArgs.received_on, base_version: 1 };
  const f = fixture(invoicesOn, async () => Response.json(receipt));
  const response = await f.send(markPaid, {
    origin,
    cookie: "__Host-doctorcre_session=synthetic",
    "sec-fetch-site": "same-origin",
    "x-carr-csrf": "synthetic",
  });
  const request = f.engine[0];
  assert.ok(request, "Mark paid must reach the engine with the invoice switch on");
  assert.equal(request.url, `${origin}/api/engine/invoices/mark-paid`);
  assert.equal(request.method, "POST");
  assert.equal(request.headers.get("cookie"), "__Host-doctorcre_session=synthetic");
  assert.equal(request.headers.get("origin"), origin);
  assert.equal(request.headers.get("sec-fetch-site"), "same-origin");
  assert.equal(request.headers.get("x-carr-csrf"), "synthetic");
  assert.deepEqual(await request.json(), markPaidArgs);
  assert.deepEqual(f.kv, []);
  assert.deepEqual(f.carr, []);
  assert.deepEqual((await response.json()).result, {
    content: [{ type: "text", text: JSON.stringify({ ...receipt, engine_receipt: true }) }],
  });
});

for (const [status, error] of [
  [400, "invalid_field_value"],
  [409, "version_conflict"],
  [409, "key_reuse"],
  [422, "invoice_not_unpaid"],
  [422, "payment_date_out_of_range"],
  [501, "old_system_required"],
  [503, "database_unavailable"],
] as const) {
  test(`Mark paid returns the engine's ${error} without trying CARR`, async () => {
    const refusal = { error };
    const f = fixture(invoicesOn, async () => Response.json(refusal, { status }));
    const response = await f.send(markPaid);
    assert.deepEqual(f.carr, []);
    const answer = await response.json();
    if (status === 503) assert.deepEqual(answer, refusal);
    else assert.deepEqual(answer.result, { isError: true, content: [{ type: "text", text: JSON.stringify(refusal) }] });
  });
}

test("charts switch encodes every client fit filter as query text", async () => {
  const f = fixture(new Map([["charts-from-engine", "on"]]));
  await f.send(call("ideal-client-profile", { vertical: "example & practice", city: "Example City", state: "EX" }));
  assert.equal(
    f.engine[0]?.url,
    `${origin}/api/engine/client-fit?vertical=example+%26+practice&city=Example+City&state=EX`,
  );
  assert.equal(f.carr.length, 0);
});

const searchOn = new Map([["search-from-engine", "on"]]);
const find = call("find", { query: " Example & Clinic " });

test("search switch routes find with its untrimmed query as query text", async () => {
  const f = fixture(searchOn);
  const response = await f.send(find);
  assert.equal(f.engine[0]?.url, `${origin}/api/engine/find?query=+Example+%26+Clinic+`);
  assert.equal(f.engine[0]?.method, "GET");
  assert.equal(f.engine[0]?.headers.get("cookie"), "__Host-doctorcre_session=synthetic");
  assert.deepEqual(f.kv, []);
  assert.equal(f.carr.length, 0);
  assert.deepEqual((await response.json()).result, { content: [{ type: "text", text: payload }] });
});

test("Global Search forwards its version without changing the find arguments", async () => {
  const f = fixture(searchOn);
  await f.send(find, { origin, "x-doctorcre-search": "search.v1" });
  const forwarded = f.engine[0];
  assert.ok(forwarded);
  assert.equal(forwarded.headers.get("x-doctorcre-search"), "search.v1");
  assert.deepEqual(Object.fromEntries(new URL(forwarded.url).searchParams), { query: " Example & Clinic " });
});

// Search's second read, find-and-catch-up, follows the Clients and Vendors switch.

const directoryOn = new Map([["clients-vendors-from-engine", "on"]]);

const recordId = "00000000-0000-4000-8000-0000000000aB";
const getRead = (f: ReturnType<typeof fixture>, path: string, method = "GET") =>
  worker.fetch(
    new Request(`${origin}${path}`, { method, headers: { cookie: "__Host-doctorcre_session=synthetic" } }),
    f.env,
  );

for (const [name, args, path] of [
  [
    "find-and-catch-up",
    { query: "Example Clinic", limit: 10 },
    "/api/engine/recent-activity?query=Example+Clinic&limit=10",
  ],
  [
    "read-vendor-meetings",
    { view: "suggested", q: "", limit: 5 },
    "/api/engine/vendor-meetings?view=suggested&q=&limit=5",
  ],
  [
    "read-vendor-meetings",
    { view: "research", q: "lender", limit: 5, cursor: "c3ludGhldGlj" },
    "/api/engine/vendor-meetings?view=research&q=lender&limit=5&cursor=c3ludGhldGlj",
  ],
] as const) {
  test(`clients and vendors switch routes ${name} ${JSON.stringify(args)} to its engine read`, async () => {
    const f = fixture(directoryOn);
    const response = await f.send(call(name, args));
    assert.equal(f.engine[0]?.url, `${origin}${path}`);
    assert.deepEqual(f.kv, []);
    assert.equal(f.carr.length, 0);
    assert.deepEqual((await response.json()).result, { content: [{ type: "text", text: payload }] });
  });
}

for (const [path, engine] of [
  ["/api/v1/business/clients", "/api/engine/clients"],
  [
    "/api/v1/business/clients?contract=vendor-directory.v1&q=a%20b&page=2",
    "/api/engine/clients?contract=vendor-directory.v1&q=a%20b&page=2",
  ],
  [`/api/v1/business/clients/${recordId}`, `/api/engine/clients/${recordId}`],
  [
    "/api/v1/business/vendors?contract=vendor-directory.v1&sort=territory",
    "/api/engine/vendors?contract=vendor-directory.v1&sort=territory",
  ],
  [
    `/api/v1/business/vendors/${recordId}?contract=vendor-directory.v2&history_page=1`,
    `/api/engine/vendors/${recordId}?contract=vendor-directory.v2&history_page=1`,
  ],
  ["/api/v1/business/vendors/summary?owner=dell", "/api/engine/vendors/summary?owner=dell"],
] as const) {
  test(`clients and vendors switch routes GET ${path} to the engine unchanged`, async () => {
    const f = fixture(directoryOn, async () => new Response(payload, { headers: { "set-cookie": "session=fresh" } }));
    const response = await getRead(f, path);
    assert.equal(f.engine[0]?.url, `${origin}${engine}`);
    assert.equal(f.engine[0]?.method, "GET");
    assert.equal(f.engine[0]?.headers.get("cookie"), "__Host-doctorcre_session=synthetic");
    assert.deepEqual(f.kv, []);
    assert.equal(f.carr.length, 0);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("set-cookie"), "session=fresh");
    assert.equal(await response.text(), payload);
  });
}

for (const status of [400, 401, 403, 404, 409, 422, 429]) {
  test(`business GET refusal ${status} comes back as the engine answered it`, async () => {
    const f = fixture(directoryOn, async () => new Response('{"error":"QUERY_INVALID"}', { status }));
    const response = await getRead(f, "/api/v1/business/vendors?page=0");
    assert.equal(response.status, status);
    assert.equal(await response.text(), '{"error":"QUERY_INVALID"}');
    assert.equal(f.carr.length, 0);
  });
}

const saveHeaders = {
  origin,
  cookie: "__Host-doctorcre_session=synthetic",
  "sec-fetch-site": "same-origin",
  "x-carr-csrf": "synthetic-token",
};
const answered =
  (text: string, status = 200) =>
  async () =>
    new Response(text, { status });

const nextDealsOn = new Map([
  ["deals-from-engine", "on"],
  ["deals-saves-from-engine", "on"],
]);
const dealId = "00000000-0000-4000-8000-000000000030";
const stepId = "00000000-0000-4000-8000-000000000031";
const operationId = "00000000-0000-4000-8000-000000000032";
const marketId = "00000000-0000-4000-8000-000000000033";

test("a hand-set attention patch is refused and never reaches the engine", async () => {
  const f = fixture(nextDealsOn);
  const attention = call("patch-deal-field", {
    deal: dealId,
    field: "attention",
    value: true,
    seen_change_id: 23,
    idempotency_key: operationId,
  });
  const response = await f.send(attention, saveHeaders);
  assert.equal(JSON.parse((await response.json()).result.content[0].text).error, "deal_save_unavailable");
  assert.equal(f.engine.length, 0);
  assert.equal(f.carr.length, 0);
});

const changesPath = `/deals/${dealId}/changes`;
const creation = {
  next_deal_save: true,
  idempotency_key: operationId,
  name: "Example Lease",
  client_id: stepId,
  owner: "dell",
  phase: "research",
  kind: "lease",
  market_id: marketId,
};

test("Add deal keeps its key, owner and client when the engine replays it", async () => {
  const receipt = { deal_id: dealId, change_id: 24, phase_changed_at: "2026-11-18T12:00:00Z" };
  const switches = new Map(nextDealsOn);
  const f = fixture(switches, answered(JSON.stringify(receipt), 201));
  for (let attempt = 0; attempt < 2; attempt++) {
    const { result } = await (await f.send(call("new-deal", creation), saveHeaders)).json();
    assert.deepEqual(JSON.parse(result.content[0].text), { ...receipt, ok: true });
  }
  const { next_deal_save, ...expected } = creation;
  assert.equal(next_deal_save, true);
  assert.equal(f.engine.length, 2);
  for (const request of f.engine) {
    assert.equal(request.url, `${origin}/api/engine/deals`);
    assert.deepEqual(await request.json(), expected);
  }
  assert.deepEqual(f.carr, []);
});

test("Add deal forwards who referred the client and refuses a malformed referrer", async () => {
  const receipt = { deal_id: dealId, change_id: 24, phase_changed_at: "2026-11-18T12:00:00Z" };
  const f = fixture(nextDealsOn, answered(JSON.stringify(receipt), 201));
  const referred = { ...creation, referred_by_party_id: marketId };
  await f.send(call("new-deal", referred), saveHeaders);
  const { next_deal_save, ...expected } = referred;
  assert.equal(next_deal_save, true);
  assert.equal(f.engine.length, 1);
  assert.deepEqual(await f.engine[0]?.json(), expected);

  const { result } = await (
    await f.send(call("new-deal", { ...creation, referred_by_party_id: "not-a-party" }), saveHeaders)
  ).json();
  assert.equal(result.isError, true);
  assert.equal(f.engine.length, 1);
  assert.deepEqual(f.carr, []);
});

for (const [error, rule, hint] of [
  ["database_refused_the_statement", "deal_party_party_id_fkey", "Choose an existing client."],
  ["database_refused_the_statement", "deal_market_id_fkey", "Choose an existing market."],
  ["deal_name_exists", null, "A deal with this name already exists."],
]) {
  test(`Add deal explains ${rule || error} and leaves the save in the engine`, async () => {
    const f = fixture(nextDealsOn, answered(JSON.stringify({ error, rule }), 422));
    const { result } = await (await f.send(call("new-deal", creation), saveHeaders)).json();
    assert.equal(result.isError, true);
    assert.deepEqual(JSON.parse(result.content[0].text), { error, rule, hint });
    assert.equal(f.engine.length, 1);
    assert.deepEqual(f.carr, []);
  });
}

const movedToEngine = [
  [
    "set-market-agent",
    { agent_party_id: marketId },
    `/deals/${dealId}/parties`,
    { party_id: marketId, role: "market_agent" },
    { deal_id: dealId, party_id: marketId, role: "market_agent" },
    201,
  ],
  [
    "remove-deal-participant",
    { party_id: marketId, role: "market_agent" },
    `/deals/${dealId}/parties/remove`,
    { party_id: marketId, role: "market_agent" },
    { deal_id: dealId, party_id: marketId, role: "market_agent" },
    200,
  ],
  [
    "add-critical-date",
    { kind: "phase_effective_date", due_on: "2027-01-02", source: "Sample agreement", note: "Signed" },
    `/deals/${dealId}/critical-dates`,
    { kind: "phase_effective_date", due_on: "2027-01-02", source: "Sample agreement", note: "Signed" },
    { critical_date_id: stepId, status: "open" },
    201,
  ],
  [
    "confirm-critical-date",
    { critical_date_id: stepId },
    `/critical-dates/${stepId}/confirm`,
    {},
    { critical_date_id: stepId, status: "open" },
    200,
  ],
  [
    "confirm-critical-date",
    { critical_date_id: stepId, replace_prior: true },
    `/critical-dates/${stepId}/confirm`,
    { replace_prior: true },
    { critical_date_id: stepId, status: "open" },
    200,
  ],
  ...["done", "dropped", "passed"].map(
    (resolution) =>
      [
        "resolve-critical-date",
        { critical_date_id: stepId, resolution, reason: "Sample decision" },
        `/critical-dates/${stepId}/resolve`,
        { resolution, reason: "Sample decision" },
        { critical_date_id: stepId, status: resolution },
        200,
      ] as const,
  ),
  ...[
    [
      { outcome: "won", closed_on: "2026-11-18", won_value: 125000 },
      { phase: { from: "closing", to: "closed", on: "2026-11-18" }, fields: { closed_value: 125000 } },
    ],
    [{ outcome: "won", closed_on: "2026-11-18" }, { phase: { from: "closing", to: "closed", on: "2026-11-18" } }],
    [
      { outcome: "lost", closed_on: "2026-11-18", lost_reason: "The client chose another site" },
      { phase: { from: "closing", to: "dead", on: "2026-11-18", reason: "The client chose another site" } },
    ],
  ].map(
    ([fields, expected]) =>
      [
        "update-deal",
        { fields, phase_from: "closing" },
        changesPath,
        { seen_change_id: 23, ...expected },
        { deal_id: dealId, change_id: 24 },
        200,
      ] as const,
  ),
  [
    "patch-deal-field",
    { field: "phase", value: "negotiation", phase_from: "research" },
    changesPath,
    { seen_change_id: 23, phase: { from: "research", to: "negotiation" } },
    { deal_id: dealId, change_id: 23 },
    200,
  ],
  [
    "patch-deal-field",
    {
      field: "phase",
      value: "negotiation",
      phase_from: "research",
      change_reason: "Synthetic reason",
      human_quote: "Synthetic quote",
    },
    changesPath,
    { seen_change_id: 23, phase: { from: "research", to: "negotiation", reason: "Synthetic reason" } },
    { deal_id: dealId, change_id: 23 },
    200,
  ],
  [
    "patch-deal-field",
    { field: "owner", value: "dell" },
    changesPath,
    { seen_change_id: 23, fields: { owner: "dell" } },
    { deal_id: dealId, change_id: 24 },
    200,
  ],
  ...[marketId, null].map(
    (value) =>
      [
        "patch-deal-field",
        { field: "market", value },
        changesPath,
        { seen_change_id: 23, fields: { market_id: value } },
        { deal_id: dealId, change_id: 24 },
        200,
      ] as const,
  ),
  [
    "set-next-step",
    { text: "Review sample plan", next_date: "2027-01-02" },
    "/next-steps",
    { deal_id: dealId, what: "Review sample plan", due_on: "2027-01-02", replaces: "current" },
    { next_step_id: stepId, change_id: 25 },
    201,
  ],
  [
    "complete-deal-item",
    { item_id: stepId, base_version: 0 },
    `/next-steps/${stepId}/end`,
    { resolution: "done", base_version: 0 },
    { next_step_id: stepId, status: "done" },
    200,
  ],
  [
    "patch-deal-field",
    { field: "operating_state", value: { state: "parked", reason: "other", note: "Sample pause" } },
    changesPath,
    { seen_change_id: 23, fields: { parking_reason: "other", parking_note: "Sample pause" } },
    { deal_id: dealId, change_id: 24 },
    200,
  ],
  [
    "patch-deal-field",
    { field: "operating_state", value: { state: "parked", reason: "client_paused", note: null } },
    changesPath,
    { seen_change_id: 23, fields: { parking_reason: "client_paused", parking_note: null } },
    { deal_id: dealId, change_id: 24 },
    200,
  ],
  [
    "patch-deal-field",
    { field: "operating_state", value: { state: "active" } },
    changesPath,
    { seen_change_id: 23, fields: { parking_reason: null, parking_note: null } },
    { deal_id: dealId, change_id: 24 },
    200,
  ],
  [
    "add-deal-note",
    { text: "A sample update", happened_at: "2026-11-18T12:00:00Z" },
    "/activities",
    { kind: "note", summary: "A sample update", happened_at: "2026-11-18T12:00:00Z", about: [{ deal_id: dealId }] },
    { activity_id: stepId },
    201,
  ],
  [
    "record-deal-item",
    { title: "Review plan", bullets: [], source_ref: "app:example" },
    "/next-steps",
    { deal_id: dealId, what: "Review plan", item: { title: "Review plan", bullets: [], source_ref: "app:example" } },
    { next_step_id: stepId, change_id: 25 },
    201,
  ],
] as const;

for (const [verb, args, path, expected, receipt, status] of movedToEngine) {
  test(`Deals cutover routes ${verb} ${path} once per attempt and keeps its key on retry`, async () => {
    const { phase_from, base_version, ...legacy } = { phase_from: undefined, base_version: undefined, ...args };
    const base = { deal: dealId, idempotency_key: operationId, ...legacy };
    const before = call(verb, base);
    const off = fixture(null);
    await off.send(before, saveHeaders);
    assert.deepEqual(off.carr, []);
    assert.equal(off.engine.length, 0);
    const on = fixture(nextDealsOn, answered(JSON.stringify(receipt), status));
    const save = call(verb, { ...base, seen_change_id: 23, ...(phase_from && { phase_from }), base_version });
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = (await (await on.send(save, saveHeaders)).json()).result;
      assert.deepEqual(JSON.parse(result.content[0].text), { ...receipt, ok: true });
    }
    assert.deepEqual(on.carr, []);
    assert.equal(on.engine.length, 2);
    for (const request of on.engine) {
      assert.equal(request.url, `${origin}/api/engine${path}`);
      assert.equal(request.method, "POST");
      assert.deepEqual(await request.json(), { idempotency_key: operationId, ...expected });
      for (const [key, value] of Object.entries(saveHeaders)) assert.equal(request.headers.get(key), value);
    }
  });
}

test("Deals cutover refuses to complete an item without a valid step version", async () => {
  const f = fixture(nextDealsOn);
  for (const base_version of [undefined, null, -1, 3.5, "7", Number.MAX_SAFE_INTEGER + 1]) {
    const save = call("complete-deal-item", {
      deal: dealId,
      item_id: stepId,
      seen_change_id: 23,
      idempotency_key: operationId,
      base_version,
    });
    const { result } = await (await f.send(save, saveHeaders)).json();
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).error, "version_conflict");
  }
  assert.deepEqual(f.engine, []);
  assert.deepEqual(f.carr, []);
});

test("Deals cutover refuses a bare market agent name before sending a write", async () => {
  const f = fixture(nextDealsOn);
  const save = call("set-market-agent", {
    deal: dealId,
    seen_change_id: 23,
    idempotency_key: operationId,
    agent_name: "Sample Agent",
  });
  const { result } = await (await f.send(save, saveHeaders)).json();
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).hint, "Choose an existing person as the market agent.");
  assert.deepEqual(f.engine, []);
  assert.deepEqual(f.carr, []);
});

test("a successful HTTP response with the wrong date status leaves the outcome unknown", async () => {
  const f = fixture(nextDealsOn, answered(JSON.stringify({ critical_date_id: stepId, status: "open" })));
  const save = call("resolve-critical-date", {
    deal: dealId,
    seen_change_id: 23,
    idempotency_key: operationId,
    critical_date_id: stepId,
    resolution: "done",
    reason: "Sample decision",
  });
  const response = await f.send(save, saveHeaders);
  assert.deepEqual([response.status, await response.json()], [503, { error: "engine_unavailable" }]);
  assert.deepEqual(f.carr, []);
});

for (const [verb, args] of [
  ["set-lead", { new_lead: "dell" }],
  ["add-deal-participant", { party_id: marketId, role: "listing_side" }],
] as const) {
  test(`Deals cutover refuses the old ${verb} save`, async () => {
    const f = fixture(nextDealsOn);
    const save = call(verb, { ...args, deal: dealId, seen_change_id: 23, idempotency_key: operationId });
    const reply = await (await f.send(save, saveHeaders)).json();
    assert.equal(reply.result.isError, true);
    assert.match(JSON.parse(reply.result.content[0].text).hint, /deal page/);
    assert.deepEqual(f.carr, []);
    assert.deepEqual(f.engine, []);
  });
}

test("Deals cutover explains a refused critical date decision", async () => {
  const f = fixture(
    nextDealsOn,
    answered('{"error":"database_refused_the_statement","rule":"critical_date_status_moves"}', 422),
  );
  const save = call("resolve-critical-date", {
    deal: dealId,
    seen_change_id: 23,
    idempotency_key: operationId,
    critical_date_id: stepId,
    resolution: "passed",
    reason: "Sample decision",
  });
  const { result } = await (await f.send(save, saveHeaders)).json();
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).hint, "This date cannot be marked that way.");
  assert.deepEqual(f.carr, []);
});

test("Deals cutover forwards a stale phase refusal and never tries CARR", async () => {
  const f = fixture(nextDealsOn, answered('{"error":"version_conflict","current_phase":"legal"}', 409));
  const save = call("patch-deal-field", {
    deal: dealId,
    field: "phase",
    value: "negotiation",
    phase_from: "research",
    seen_change_id: 23,
    idempotency_key: operationId,
  });
  const { result } = await (await f.send(save, saveHeaders)).json();
  assert.equal(result.isError, true);
  assert.deepEqual(JSON.parse(result.content[0].text), {
    error: "version_conflict",
    current_phase: "legal",
    hint: "This deal changed. Reload the deal before saving.",
  });
  assert.equal(f.engine.length, 1);
  assert.deepEqual(f.carr, []);
});

for (const verb of ["new-deal", "set-market-agent", "update-deal"]) {
  test(`Deals cutover refuses ${verb} while the signed-in save is unavailable`, async () => {
    const f = fixture(nextDealsOn);
    const { result } = await (
      await f.send(call(verb, { deal: dealId, idempotency_key: operationId }), saveHeaders)
    ).json();
    assert.equal(result.isError, true);
    assert.deepEqual(f.carr, []);
    assert.deepEqual(f.engine, []);
  });
}

test("Home forwards the single-card mark and preserves the engine refusal", async () => {
  const args = {
    idempotency_key: "4c719df9-2168-4b5a-a26b-95b20376a75f",
    item_id: "next_action:00000000-0000-0000-0000-000000000001",
    base_version: "2147483648:0:inbox",
    action: "snooze",
    until: "2099-01-01T00:00:00Z",
  };
  const refused = { error: "version_conflict", current_version: "2147483649:0:inbox" };
  const f = fixture(new Map(), async () => Response.json(refused, { status: 409 }));
  const response = await f.send(call("save-engine-home-mark", args));
  assert.equal(f.carr.length, 0);
  const [request] = f.engine;
  assert.ok(request);
  assert.equal(new URL(request.url).pathname, "/api/engine/home/marks");
  assert.deepEqual(await request.json(), args);
  assert.equal(request.headers.get("cookie"), "__Host-doctorcre_session=synthetic");
  assert.deepEqual((await response.json()).result, {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(refused) }],
  });
});

test("Home identifies a successful engine snapshot for the app's save routing", async () => {
  const f = fixture(new Map(), async () => Response.json({ ok: true, schema_version: "home-inbox.v5", items: [] }));
  const reply = await (await f.send(call("read-home-inbox-v5"))).json();
  assert.equal(JSON.parse(reply.result.content[0].text).engine_marks, true);
});

test("Home routes guarded step and review actions through signed-in engine doors", async () => {
  const id = "00000000-0000-0000-0000-000000000001";
  const f = fixture(new Map(), async () => Response.json({ success: true }));
  const step = { idempotency_key: id, base_version: 2147483648, resolution: "done" };
  await f.send(call("end-engine-home-step", { id, ...step }));
  await f.send(call("read-engine-home-proposal", { id }));
  await f.send(call("decide-engine-home-proposal", { id, idempotency_key: id, decision: "accept" }));
  await f.send(call("read-engine-home-draft", { id }));
  await f.send(
    call("edit-engine-home-draft", { id, idempotency_key: id, version: 2, subject: "Example", body: "Example reply" }),
  );
  assert.deepEqual(
    f.engine.map((request) => [request.method, new URL(request.url).pathname]),
    [
      ["POST", `/api/engine/next-steps/${id}/end`],
      ["GET", `/api/engine/proposals/${id}`],
      ["POST", `/api/engine/proposals/${id}/decision`],
      ["GET", `/api/engine/reply-drafts/${id}`],
      ["POST", `/api/engine/reply-drafts/${id}/edit`],
    ],
  );
  assert.deepEqual(await f.engine[0]?.json(), step);
  assert.deepEqual(f.carr, []);
});

test("Home forwards the selected deal when previewing a filing", async () => {
  const id = "00000000-0000-0000-0000-000000000001";
  const deal_id = "00000000-0000-0000-0000-000000000002";
  const f = fixture(new Map(), async () => Response.json({ reason_required: false, hint: null }));
  await f.send(call("read-engine-home-proposal", { id, deal_id }));
  assert.equal(f.engine[0]?.url, `${origin}/api/engine/proposals/${id}?deal_id=${deal_id}`);
  assert.deepEqual(f.carr, []);
});

test("the retired Mail priorities read no longer reaches the engine", async () => {
  const f = fixture(new Map(), async () => Response.json({ ok: true, items: [] }));
  const request = new Request(`${origin}/api/v1/intelligence/mail-needs-partner?limit=25`, {
    headers: { cookie: "__Host-doctorcre_session=synthetic" },
  });
  await worker.fetch(request, f.env);
  assert.deepEqual(f.engine, []);
});

test("an existing company name asks for separate-company confirmation", async () => {
  const candidates = [
    {
      id: "00000000-0000-4000-8000-000000000013",
      name: "Demo Matching Company",
      city: "Austin",
      deal_count: 3,
      is_national_account: true,
    },
  ];
  const on = fixture("on", async () => Response.json({ error: "account_name_exists", candidates }, { status: 409 }));
  const response = await on.send(
    call("create-national-account", {
      next_deal_save: true,
      idempotency_key: "00000000-0000-4000-8000-000000000012",
      name: candidates[0]?.name,
      owner: "joe",
    }),
  );
  const result = (await response.json()).result;
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(result.content[0].text).candidates, candidates);
  assert.equal(JSON.parse(result.content[0].text).needs_confirm, true);
});

test("a company conversion with a different account in the receipt stays unconfirmed", async () => {
  const company_id = "00000000-0000-4000-8000-000000000013";
  const idempotency_key = "00000000-0000-4000-8000-000000000012";
  const on = fixture("on", async () =>
    Response.json({ account_client_id: "00000000-0000-4000-8000-000000000014", owner: "joe" }),
  );
  const response = await on.send(
    call("create-national-account", {
      next_deal_save: true,
      company_id,
      idempotency_key,
      name: "Example Company",
      owner: "joe",
    }),
  );
  assert.equal(response.status, 503);
  assert.equal(on.engine.length, 1);
  assert.deepEqual(on.carr, []);
});

test("old settle operations cannot reach the engine Home marks door", async () => {
  const f = fixture(new Map());
  for (const action of ["settle", "unsettle"]) {
    const response = await f.send(call("save-engine-home-mark", { action }));
    assert.equal((await response.json()).result.isError, true);
  }
  assert.deepEqual(f.engine, []);
  assert.deepEqual(f.carr, []);
});

test("Home Today reads only the engine in the deployed app", async () => {
  const path = "/api/engine/home/today?owner=dell";
  const request = () => new Request(origin + path, { headers: { cookie: "__Host-doctorcre_session=synthetic" } });

  const on = fixture(new Map([["home-from-engine", "off"]]));
  const response = await worker.fetch(request(), on.env);
  assert.equal(await response.text(), payload);
  assert.equal(on.engine[0]?.url, origin + path);
  assert.equal(on.engine[0]?.headers.get("cookie"), "__Host-doctorcre_session=synthetic");
  assert.deepEqual(on.carr, []);

  const unavailable = fixture(new Map(), async () => new Response(null, { status: 503 }));
  assert.equal((await worker.fetch(request(), unavailable.env)).status, 503);
  assert.deepEqual(unavailable.carr, []);
});

test("Home Today preserves the engine's partner and owner refusals", async () => {
  const enabled = new Map();
  for (const [query, status, error] of [
    ["", 403, "AUTHORIZATION_REFUSED"],
    ["?owner=example", 400, "unknown_owner"],
  ] as const) {
    const f = fixture(enabled, async () => Response.json({ error }, { status }));
    const response = await worker.fetch(new Request(`${origin}/api/engine/home/today${query}`), f.env);
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
    assert.deepEqual(f.carr, []);
  }
});

test("Home meeting answers use the signed-in engine routes", async () => {
  const review = "0123456789abcdef";
  const key = "00000000-0000-8000-8000-000000000001";
  const activity = "/api/engine/activities";
  const dismissal = `/api/engine/calendar/reviews/${review}/dismissal`;
  const meeting = { kind: "meeting", calendar_review_key: review, idempotency_key: key };
  const legacy = [
    call("log-activity", { kind: "meeting", calendar_event_key: review }),
    call("answer-board-question", { board_id: "calendar-agenda", question_id: review }),
  ];
  const writes = [
    [activity, meeting],
    [dismissal, { idempotency_key: key }],
  ] as const;
  const post = (path: string, body: object) =>
    new Request(origin + path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-carr-csrf": "synthetic" },
      body: JSON.stringify(body),
    });
  const on = fixture(new Map());
  for (const request of legacy) {
    const answer = await (await on.send(request)).json();
    assert.equal(answer.result.isError, true);
    assert.equal(JSON.parse(answer.result.content[0].text).error, "home_routing_changed");
  }
  for (const [path, body] of writes) assert.equal((await worker.fetch(post(path, body), on.env)).status, 200);
  assert.deepEqual(on.carr, []);
  assert.deepEqual(
    on.engine.map((request) => new URL(request.url).pathname),
    [activity, dismissal],
  );
  assert.deepEqual(
    await Promise.all(on.engine.map((request) => request.json())),
    writes.map(([, body]) => body),
  );
  assert.ok(on.engine.every((request) => request.headers.get("x-carr-csrf") === "synthetic"));
});

test("Home-only legacy saves are refused independently of Deals", async () => {
  for (const name of ["review-deal-update", "snooze-home-inbox", "settle-home-inbox", "unsettle-home-inbox"]) {
    const home = fixture(new Map());
    const reply = await (await home.send(call(name))).json();
    assert.match(JSON.parse(reply.result.content[0].text).hint, /Home/);
    assert.deepEqual(home.carr, []);
  }
});

test("a wrapped Deal save cannot reach the old system", async () => {
  const f = fixture(nextDealsOn);
  const reply = await (await f.send(call("call-verb", { verb: "patch-deal-field", args: {} }))).json();
  assert.equal(reply.result.isError, true);
  assert.deepEqual(f.carr, []);
});

test("live client prospect and Monday review HTTP saves route to the engine", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const f = fixture(nextDealsOn);
  for (const [entry, target] of [
    ["prospects", "prospects"],
    ["prospects/note", "activities"],
    ["prospects/follow-up", "next-steps"],
    [`prospects/${id}/changes`, `prospects/${id}/changes`],
    [`prospects/${id}/drop`, `prospects/${id}/drop`],
    ["weekly-reviews", "weekly-reviews"],
    [`weekly-reviews/${id}/remove`, `weekly-reviews/${id}/remove`],
  ] as const) {
    const response = await worker.fetch(
      new Request(`${origin}/api/engine/${entry}`, {
        method: "POST",
        body: "{}",
      }),
      f.env,
    );
    assert.equal(response.status, 200, entry);
    assert.equal(f.engine.at(-1)?.url, `${origin}/api/engine/${target}`);
  }
  assert.deepEqual(f.carr, []);
});
