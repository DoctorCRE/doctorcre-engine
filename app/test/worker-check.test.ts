import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { z } from "zod";
import { routeContract } from "../src/ui/js/routes.ts";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

type Upgrade = { status: 101; webSocket: EventTarget };
type Binding<T = Response> = { fetch(request: Request): Promise<T> };
type WorkerEnvironment<T extends Response | Upgrade = Response> = {
  APP_ENV?: string;
  GIT_SHA?: string;
  CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string } | undefined;
  APP_DOOR_KEY?: string | undefined;
  ENGINE?: Binding<T> | undefined;
  PARTNER_APP?: Binding<T> | undefined;
  CLIENT_PORTAL_ORIGIN?: string;
  CLIENT_PORTAL?: Binding;
  ASSETS?: Binding;
  MARKETING_INQUIRY_ORIGIN?: string;
  MARKETING_INQUIRY?: Binding;
  PARTNER_SIGN_IN?: string;
  ENGINE_ROUTING?: { get(): Promise<unknown> };
  WORKSPACE_COMMAND_CENTER_READ_ENABLED?: string;
  CARR_ERRORS?: { capture(): Promise<void> };
};
type WorkerModule = {
  handleDoctorcreRequest<T extends Response | Upgrade = Response>(
    request: Request,
    env: WorkerEnvironment<T>,
  ): Promise<Response | T>;
};
function isWorkerModule(value: unknown): value is WorkerModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "handleDoctorcreRequest" in value &&
    typeof value.handleDoctorcreRequest === "function"
  );
}
const workerModule: unknown = await import(import.meta.resolve("../src/worker.ts"));
if (!isWorkerModule(workerModule)) throw new Error("Missing handleDoctorcreRequest");
const { handleDoctorcreRequest } = workerModule;

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value");
  return value;
}

const HOST = "doctorcre-app-staging.joe-bookout-carr-us.workers.dev";
const request = (path: string, init?: RequestInit) => new Request(`https://${HOST}${path}`, init);

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

test("the old editor moves to Deals and protected pages deny framing", async () => {
  const env = environment({ partnerApp: { fetch: async () => new Response(null) } });
  for (const path of ["/tours/route-editor.html", "/tours"]) {
    const response = await handleDoctorcreRequest(request(path), env);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "/deals?tours-moved=1");
  }
  const deals = await handleDoctorcreRequest(request("/deals"), env);
  assert.equal(deals.headers.get("x-frame-options"), "DENY");
  assert.match(required(deals.headers.get("content-security-policy")), /frame-ancestors 'none'/);
});

test("blocking 1: shared map modules, CSS and derived worker URLs pass through deployed asset routing", async () => {
  const css = "/tours/vendor/maplibre-gl-6.4.1/maplibre-gl.css";
  const module = new URL("/tours/vendor/maplibre-gl-6.4.1/maplibre-gl.mjs", "https://example.test");
  for (const path of [
    "/js/ui-leads-territory-map.generated.js",
    "/js/ui-market-map-shell.generated.js",
    new URL(css, "https://example.test/").pathname,
    module.pathname,
    new URL("maplibre-gl-shared.mjs", module).pathname,
    new URL("maplibre-gl-worker.mjs", module).pathname,
  ]) {
    let calls = 0;
    const response = await handleDoctorcreRequest(
      request(path),
      environment({
        assets: {
          fetch: async () => {
            calls++;
            return new Response("asset");
          },
        },
      }),
    );
    assert.equal(response.status, 200, path);
    assert.equal(calls, 1, path);
  }
});

test("the dedicated inquiry host forwards the original request and returns the binding response", async () => {
  const origin = "https://go.example.test";
  const inquiry = new Request(`${origin}/inquire/aud0001`, {
    method: "POST",
    headers: {
      origin,
      cookie: "__Host-inquiry_form=fixture",
      "cf-connecting-ip": "192.0.2.1",
    },
    body: "name=Example",
  });
  const thanks = new Response(null, { status: 303, headers: { location: "/inquire/aud0001/thanks" } });
  const env = { MARKETING_INQUIRY_ORIGIN: origin };
  assert.equal(
    await handleDoctorcreRequest(inquiry, {
      ...env,
      MARKETING_INQUIRY: {
        fetch: async (forwarded) => {
          assert.equal(forwarded.url, inquiry.url);
          assert.equal(forwarded.method, inquiry.method);
          assert.equal(forwarded.headers.get("origin"), origin);
          assert.equal(forwarded.headers.get("cookie"), "__Host-inquiry_form=fixture");
          assert.equal(forwarded.headers.get("cf-connecting-ip"), "192.0.2.1");
          assert.equal(forwarded.headers.get("x-doctorcre-door"), null);
          assert.equal(await forwarded.text(), "name=Example");
          return thanks;
        },
      },
    }),
    thanks,
  );
  assert.equal((await handleDoctorcreRequest(inquiry, env)).status, 503);
});

function environment({
  partnerApp,
  assets,
}: {
  partnerApp?: Binding;
  assets?: Binding;
} = {}): Omit<WorkerEnvironment, "ENGINE"> {
  return {
    APP_ENV: "staging",
    GIT_SHA: "1".repeat(40),
    CF_VERSION_METADATA: { id: "version-one", tag: "staging-one", timestamp: "2026-09-14T00:00:00Z" },
    PARTNER_APP: partnerApp,
    ASSETS: assets || { fetch: async (assetRequest) => new Response(`asset:${new URL(assetRequest.url).pathname}`) },
  };
}

test("a failed routing lookup leaves the tour planner closed and reports the failure", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const response = await handleDoctorcreRequest(request("/api/engine/properties/search"), {
    ...environment({ partnerApp: { fetch: async () => assert.fail("Planner request reached the Engine") } }),
    ENGINE_ROUTING: {
      get: async () => {
        throw new Error("Synthetic private payload");
      },
    },
  });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "not_found" });
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [["Could not read an App routing setting.", { key: "deal-tours-from-engine" }]],
  );
});

test("older directory references reach only the corresponding engine read", async () => {
  const forwarded: URL[] = [];
  const env = {
    ...environment(),

    PARTNER_APP: {
      fetch: async (value: Request) => {
        forwarded.push(new URL(value.url));
        return new Response("directory record");
      },
    },
  };
  const query = "?contract=vendor-directory.v2";
  const base = "/api/v1/business";
  for (const record of [
    "clients/C-013",
    "vendors/V-102",
    "vendors/V-CPA-006",
    "clients/00000000-0000-4000-8000-000000000001",
  ]) {
    const response = await handleDoctorcreRequest(request(`${base}/${record}${query}`), env);
    assert.equal(await response.text(), "directory record");
    const actual = required(forwarded.pop());
    assert.equal(actual.pathname + actual.search, `/api/engine/${record}${query}`);
  }
  for (const record of [
    "clients/V-102",
    "vendors/C-013",
    "clients/C-013%2Fextra",
    "clients/C-013%0A",
    "vendors/V-",
    "vendors/V-102/extra",
    "relationships/V-102",
  ]) {
    assert.equal((await handleDoctorcreRequest(request(`${base}/${record}${query}`), env)).status, 404, record);
    assert.equal(forwarded.length, 0, record);
  }
});

test("public assets bypass CARR, while unknown and mutation routes fail closed", async () => {
  let carrCalls = 0;
  const env = environment({
    partnerApp: {
      fetch: async () => {
        carrCalls += 1;
        return new Response();
      },
    },
  });
  assert.equal(await (await handleDoctorcreRequest(request("/js/app.js"), env)).text(), "asset:/js/app.js");
  assert.equal(
    await (await handleDoctorcreRequest(request("/icons/dealroom.svg"), env)).text(),
    "asset:/public-shell/icons/dealroom.svg",
  );
  assert.equal(
    await (await handleDoctorcreRequest(request("/favicon.ico"), env)).text(),
    "asset:/public-shell/icons/dealroom.svg",
  );
  assert.equal(
    await (await handleDoctorcreRequest(request("/public-shell/shell.css"), env)).text(),
    "asset:/public-shell/shell.css",
  );
  assert.equal(carrCalls, 0);
  assert.equal((await handleDoctorcreRequest(request("/unknown"), env)).status, 404);
  assert.equal((await handleDoctorcreRequest(request("/leads", { method: "POST" }), env)).status, 405);
});

test("the served manifest lists both app icons", async () => {
  const manifest = z
    .object({ icons: z.array(z.object({ src: z.string(), sizes: z.string(), type: z.string() })).optional() })
    .passthrough()
    .parse(JSON.parse(await readFile(new URL("../manifest.webmanifest", import.meta.url), "utf8")));
  for (const size of [192, 512]) {
    const icon = { src: `/icons/dealroom-${size}.png`, sizes: `${size}x${size}`, type: "image/png" };
    assert.ok(
      manifest.icons?.some((entry) => entry.src === icon.src && entry.sizes === icon.sizes && entry.type === icon.type),
    );
  }
  assert.equal(Object.hasOwn(manifest, "share_target"), false);
});

test("the worker serves the manifest and app icons", async () => {
  for (const path of ["/manifest.webmanifest", "/icons/dealroom-192.png", "/icons/dealroom-512.png"]) {
    const assetPath = path.startsWith("/icons/") ? `/public-shell${path}` : path;
    assert.equal(await (await handleDoctorcreRequest(request(path), environment())).text(), `asset:${assetPath}`);
  }
});

test("the public shell manifest has current branding and no share target", async () => {
  const manifest = z
    .object({ description: z.string() })
    .passthrough()
    .parse(JSON.parse(await readFile(new URL("../public-shell/manifest.webmanifest", import.meta.url), "utf8")));
  assert.equal(manifest.description, "Joe and Dell's shared CRE workspace");
  assert.equal(Object.hasOwn(manifest, "share_target"), false);
});

test("the independent status page is served without a CARR call", async () => {
  let carrCalls = 0;
  const env = environment({
    partnerApp: {
      fetch: async () => {
        carrCalls += 1;
        return new Response();
      },
    },
  });
  assert.equal(await (await handleDoctorcreRequest(request("/status"), env)).text(), "asset:/status.html");
  assert.equal(carrCalls, 0, "the status page must not consult CARR");
  assert.equal((await handleDoctorcreRequest(request("/status", { method: "POST" }), env)).status, 405);
  assert.equal(carrCalls, 0);
  assert.equal((await handleDoctorcreRequest(request("/leads", { method: "POST" }), env)).status, 405);
});

test("the retired lease radar API returns 404 without reaching CARR", async () => {
  const forwarded: string[] = [];
  const response = await handleDoctorcreRequest(
    request("/api/v1/business/leases?scope=team", {
      headers: { cookie: "__Host-dealroom_session=opaque" },
    }),
    environment({
      partnerApp: {
        fetch: async (value: Request) => {
          forwarded.push(value.url);
          return new Response("old lease radar");
        },
      },
    }),
  );
  assert.equal(response.status, 404);
  assert.deepEqual(forwarded, []);
});

test("release identity is explicit", async () => {
  const release = await (await handleDoctorcreRequest(request("/app-release"), environment())).json();
  assert.deepEqual(release, {
    service: "doctorcre-app",
    environment: "staging",
    source_commit: "1".repeat(40),
    provider_version_id: "version-one",
    provider_version_tag: "staging-one",
    provider_version_created_at: "2026-09-14T00:00:00Z",
    route_contract: { schema: routeContract.schema, version: routeContract.version },
  });
});

test("app failures retain the generic response without invoking an unsupported sink", async () => {
  let captures = 0;
  const env = environment({
    assets: {
      fetch: async () => {
        throw new Error("synthetic private detail");
      },
    },
  });
  env.CARR_ERRORS = {
    capture: async () => {
      captures++;
    },
  };
  const response = await handleDoctorcreRequest(request("/js/app.js"), env);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "internal_error" });
  assert.equal(captures, 0);
});

test("every response names the deployed version for open tabs, and none without a version", async () => {
  const assets = { fetch: async () => new Response("asset") };
  const stamped = await handleDoctorcreRequest(request("/js/ui-routes.generated.js"), environment({ assets }));
  assert.equal(stamped.headers.get("server-timing"), 'version;desc="version-one"');
  const missing = await handleDoctorcreRequest(request("/no-such-page"), environment({ assets }));
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("server-timing"), 'version;desc="version-one"');
  const local = { ...environment({ assets }), CF_VERSION_METADATA: undefined };
  assert.equal(
    (await handleDoctorcreRequest(request("/js/ui-routes.generated.js"), local)).headers.get("server-timing"),
    null,
  );
});

test("Home forwards the exact retry key and preserves a newer-reply refusal", async () => {
  const [id, idempotency_key, attempt_id, previous_attempt_id, review_activity_id] = Array.from(
    { length: 5 },
    (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  );
  const retry = { idempotency_key, version: 3, attempt_id, previous_attempt_id };
  const refusal = { error: "draft_changed", reason: "newer_partner_reply", version: 3, review_activity_id };
  let forwarded: Request | undefined;
  const env = {
    ...environment(),
    PARTNER_APP: {
      fetch: async (value: Request) => {
        forwarded = value;
        return Response.json(refusal, { status: 409 });
      },
    },
  };
  const response = await handleDoctorcreRequest(
    request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-carr-csrf": "synthetic" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "retry-engine-home-draft",
          arguments: { id, ...retry },
        },
      }),
    }),
    env,
  );
  assert.equal(new URL(required(forwarded).url).pathname, `/api/engine/reply-drafts/${id}/retry`);
  assert.equal(required(forwarded).headers.get("x-carr-csrf"), "synthetic");
  assert.deepEqual(await required(forwarded).json(), retry);
  const payload: unknown = await response.json();
  if (typeof payload !== "object" || payload === null || !("result" in payload))
    throw new Error("Expected a tool result");
  const { result } = payload;
  if (
    typeof result !== "object" ||
    result === null ||
    !("isError" in result) ||
    !("content" in result) ||
    !Array.isArray(result.content)
  )
    throw new Error("Expected a tool result");
  const content: unknown = result.content[0];
  if (typeof content !== "object" || content === null || !("text" in content) || typeof content.text !== "string") {
    throw new Error("Expected a tool result message");
  }
  assert.equal(result.isError, true);
  assert.deepEqual(JSON.parse(content.text), refusal);
});

test("Doc share routes require engine partner sign-in and forward session and CSRF", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const copy = `/api/engine/doc/shares/${id}`;
  const outgoing = `/api/engine/doc/conversations/${id}/shares`;
  const routes: [string, string][] = [
    ["GET", "/api/engine/doc/shares"],
    ["GET", copy],
    ["POST", `${copy}/continue`],
    ["POST", `${copy}/revoke`],
    ["GET", outgoing],
    ["POST", outgoing],
    ["POST", `${outgoing}/preview`],
  ];
  const forwarded: (string | null)[][] = [];
  const env = {
    ...environment(),
    PARTNER_APP: {
      async fetch(value: Request) {
        forwarded.push([
          value.method,
          new URL(value.url).pathname,
          value.headers.get("cookie"),
          value.headers.get("x-carr-csrf"),
          await value.text(),
        ]);
        return new Response("engine binding");
      },
    },
  };
  const cookie = "__Host-doctorcre_session=fixture";
  for (const [method, path] of routes) {
    const headers = { cookie, "x-carr-csrf": "fixture-csrf" };
    const body = method === "POST" ? "{}" : undefined;
    const response = await handleDoctorcreRequest(
      request(path, { method, headers, ...(body === undefined ? {} : { body }) }),
      env,
    );
    assert.equal(await response.text(), "engine binding", path);
    assert.deepEqual(forwarded.at(-1), [method, path, cookie, "fixture-csrf", body ?? ""]);
  }
});

test("Doc child routes require engine partner sign-in and preserve the exact request", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const child = `/api/engine/doc/child-jobs/${id}`;
  const enqueue = `/api/engine/doc/conversations/${id}/turns/${id}/child-jobs`;
  const requests: [string, Record<string, unknown> | undefined][] = [
    [child, undefined],
    [enqueue, { jobs: [{ idempotency_key: id, lead_id: id, prompt: "Example" }] }],
    [`${child}/answer`, { question_id: id, answer: "Example" }],
    [`${child}/retry`, { idempotency_key: id }],
    [`${child}/cancel`, {}],
  ];
  const forwarded: (string | null)[][] = [];
  const headers = { cookie: "__Host-doctorcre_session=fixture", "x-carr-csrf": "fixture-csrf" };
  const env = {
    ...environment(),
    PARTNER_APP: {
      async fetch(value: Request) {
        forwarded.push([
          value.method,
          new URL(value.url).pathname,
          value.headers.get("cookie"),
          value.headers.get("x-carr-csrf"),
          await value.text(),
        ]);
        return Response.json({});
      },
    },
  };
  for (const [path, command] of requests) {
    const method = command ? "POST" : "GET";
    const body = command ? JSON.stringify(command) : undefined;
    const call = () => request(path, { method, headers, ...(body === undefined ? {} : { body }) });
    assert.equal((await handleDoctorcreRequest(call(), env)).status, 200, path);
    assert.deepEqual(forwarded.at(-1), [method, path, headers.cookie, headers["x-carr-csrf"], body ?? ""]);
  }
  assert.equal(forwarded.length, requests.length);
});

test("Doc question uploads preserve the multipart body and partner write proofs", async () => {
  const path = "/api/engine/doc/turns";
  const ask = JSON.stringify({
    question: "Read this example",
    idempotency_key: "00000000-0000-4000-8000-000000000001",
  });
  const form = new FormData();
  form.set("ask", ask);
  form.append("files", new File(["%PDF-1.7 example"], "Example.pdf", { type: "application/pdf" }));
  const proofs = {
    cookie: "__Host-doctorcre_session=fixture",
    origin: "https://app.doctorcre.com",
    "sec-fetch-site": "same-origin",
    "x-carr-csrf": "fixture-csrf",
    "x-requested-with": "XMLHttpRequest",
  };
  const source = request(path, { method: "POST", body: form });
  const type = required(source.headers.get("content-type"));
  assert.match(type, /^multipart\/form-data; boundary=/);
  const bytes = await source.arrayBuffer();
  const upload = (
    destination = path,
    method = "POST",
    headers: Record<string, string> = proofs,
    body: BodyInit = bytes,
  ) => request(destination, { method, headers: { ...headers, "content-type": type }, body });

  let calls = 0;
  const env = {
    ...environment(),

    PARTNER_APP: {
      async fetch(value: Request) {
        calls++;
        if (new URL(value.url).pathname !== path) return Response.json({ error: "not_found" }, { status: 404 });
        if (value.headers.get("cookie") !== proofs.cookie)
          return Response.json({ error: "unauthorized" }, { status: 401 });
        if (value.headers.get("origin") !== proofs.origin)
          return Response.json({ error: "forbidden" }, { status: 403 });
        if ((await value.clone().arrayBuffer()).byteLength > 5_065_536)
          return Response.json({ error: "too_large" }, { status: 413 });
        for (const [key, proof] of Object.entries(proofs)) assert.equal(value.headers.get(key), proof, key);
        assert.equal(value.headers.get("content-type"), type);
        assert.deepEqual(await value.clone().arrayBuffer(), bytes);
        const forwarded = await value.formData();
        assert.deepEqual(forwarded.getAll("ask"), [ask]);
        const [file] = forwarded.getAll("files");
        if (!(file instanceof File)) throw new Error("Expected the uploaded file");
        assert.equal(file.name, "Example.pdf");
        assert.equal(await file.text(), "%PDF-1.7 example");
        return Response.json({}, { status: 202 });
      },
    },
  };
  assert.equal((await handleDoctorcreRequest(upload(path, "PUT"), env)).status, 405);
  assert.equal(calls, 0);
  assert.equal((await handleDoctorcreRequest(upload(path, "POST", {}), env)).status, 401);
  assert.equal(
    (await handleDoctorcreRequest(upload(path, "POST", { ...proofs, origin: "https://example.test" }), env)).status,
    403,
  );
  assert.equal((await handleDoctorcreRequest(upload(`${path}/unknown`), env)).status, 404);
  assert.equal(
    (await handleDoctorcreRequest(upload(path, "POST", proofs, new Uint8Array(5_065_537)), env)).status,
    413,
  );
  assert.equal((await handleDoctorcreRequest(upload(), env)).status, 202);
});

test("Doc skill action links only redirect to valid Doc chat destinations", async (t) => {
  const id = "11111111-1111-4111-8111-111111111111";
  const ref = `al1_${Buffer.from(`ds:${id}`).toString("base64url")}`;
  const base = `/doc-chats?chat=${id}&turn=${id}`;
  let answer: (() => Response) | undefined;
  const calls: string[] = [];
  const env = {
    ...environment(),
    PARTNER_SIGN_IN: "engine",
    PARTNER_APP: {
      fetch: async (value: Request) => {
        calls.push(new URL(value.url).pathname);
        return new URL(value.url).pathname === "/auth/session"
          ? Response.json({ actor: { slug: "partner" } })
          : required(answer)();
      },
    },
  };
  const send = (suffix: string) =>
    handleDoctorcreRequest(
      request(`/a/${ref}${suffix}`, { headers: { cookie: "__Host-doctorcre_session=synthetic" } }),
      env,
    );
  for (const suffix of ["", `&child_job=${id}`, `&question=${id}`, `&child_job=${id}&question=${id}`]) {
    answer = () => Response.json({ kind: "doc_skill", path: base + suffix });
    const response = await send("?mode=live");
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), `https://${HOST}${base}${suffix}&mode=live`);
  }
  assert.ok(calls.includes(`/api/engine/action-links/${ref}`));
  for (const path of [
    base + "&extra=1",
    base + "#fragment",
    base.replace("/doc-chats", "/other"),
    base.replace(id, id.toUpperCase()).replace("11111111", "AAAAAAAA"),
    base.replace(id, "bad"),
    `https://evil.example${base}`,
    `//evil.example${base}`,
  ]) {
    answer = () => Response.json({ kind: "doc_skill", path });
    const response = await send("");
    assert.equal(response.status, 503, path);
    assert.equal(response.headers.get("location"), null);
  }
  for (const [kind, legacyIdentity, path, destination] of [
    ["lead", `ld:${id}`, `/leads?lead=${id}`, `/leads?lead=${id}`],
    ["reply_draft", `rd:${id}:joe:1`, `/api/engine/home/cards/reply_draft:${id}`, `/inbox/card/reply_draft:${id}`],
  ] satisfies [string, string, string, string][]) {
    await t.test(`refuses ${kind} for a Doc skill reference`, async () => {
      answer = () => Response.json({ kind, path });
      const mismatched = await send("");
      const legacyRef = `al1_${Buffer.from(legacyIdentity).toString("base64url")}`;
      const legacy = await handleDoctorcreRequest(
        request(`/a/${legacyRef}`, { headers: { cookie: "__Host-doctorcre_session=synthetic" } }),
        env,
      );
      assert.equal(legacy.status, 302, kind);
      assert.equal(legacy.headers.get("location"), `https://${HOST}${destination}`);
      assert.equal(mismatched.status, 503, kind);
      assert.equal(mismatched.headers.get("location"), null);
    });
  }
  answer = () => Response.json({ kind: "foreign", path: base });
  assert.equal((await send("")).status, 503);
  answer = () => new Response(null, { status: 404 });
  const missing = await send("");
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("location"), null);
});

test("document text proxy preserves the exact extraction request and engine refusal", async () => {
  const deal = "00000000-0000-4000-8000-000000000091";
  const document = "00000000-0000-4000-8000-000000000092";
  const extraction = "00000000-0000-4000-8000-000000000093";
  const unknown = "00000000-0000-4000-8000-000000000094";
  const path = `/api/engine/deals/${deal}/documents/${document}/text`;
  const pages = ["Example lease text."];
  const latest = { document_id: document, content_hash: "a".repeat(64), extraction_id: extraction, pages };

  for (const [query, expectedStatus, expectedBody] of [
    ["", 200, { pages }],
    ["?include_extraction=true", 200, latest],
    [`?extraction_id=${extraction}`, 200, latest],
    [`?extraction_id=${unknown}`, 404, { error: "not_found" }],
  ] satisfies [string, number, unknown][]) {
    const target = path + query;
    let forwarded = 0;
    const response = await handleDoctorcreRequest(request(target), {
      ...environment(),

      PARTNER_APP: {
        fetch: async (req) => {
          forwarded++;
          const url = new URL(req.url);
          assert.equal(url.pathname + url.search, target);
          return Response.json(expectedBody, { status: expectedStatus });
        },
      },
    });
    assert.equal(forwarded, 1);
    assert.equal(response.status, expectedStatus);
    assert.deepEqual(await response.json(), expectedBody);
  }
});

test("engine signed-in device calls preserve the request and return API responses", async () => {
  const cookie = "__Host-doctorcre_session=demo-session";
  const csrf = "synthetic-write-proof";
  const origin = `https://${HOST}`;
  const sessions = "/auth/sessions";
  for (const [method, path, status] of [
    ["GET", sessions, 200],
    ["GET", sessions, 401],
    ["GET", sessions, 503],
    ["GET", sessions, 502],
    ["POST", `${sessions}/example%2Fdevice/revoke`, 204],
    ["POST", `${sessions}/revoke-others`, 204],
  ] satisfies [string, string, number][]) {
    const body = status === 200 ? { sessions: [] } : { error: "fixture_refusal" };
    const forwarded: Request[] = [];
    const response = await handleDoctorcreRequest(
      request(path, {
        method,
        headers: {
          accept: "application/json",
          cookie: `${cookie}; __Host-dealroom_session=old-session`,
          ...(method === "POST" ? { origin, "x-carr-csrf": csrf, "sec-fetch-site": "same-origin" } : {}),
        },
      }),
      {
        ...environment(),

        PARTNER_APP: {
          fetch: async (req) => {
            forwarded.push(req);
            return status === 204 ? new Response(null, { status }) : Response.json(body, { status });
          },
        },
      },
    );

    assert.equal(forwarded.length, 1);
    const sent = required(forwarded[0]);
    assert.equal(sent.url, origin + path);
    assert.equal(sent.method, method);
    assert.equal(sent.headers.get("cookie"), cookie);
    assert.equal(sent.headers.get("accept"), "application/json");
    if (method === "POST") {
      assert.equal(sent.headers.get("origin"), origin);
      assert.equal(sent.headers.get("x-carr-csrf"), csrf);
      assert.equal(sent.headers.get("sec-fetch-site"), "same-origin");
    }
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.status, status === 502 ? 503 : status);
    if (status === 204) assert.equal(await response.text(), "");
    else {
      assert.match(required(response.headers.get("content-type")), /^application\/json/);
      assert.deepEqual(await response.json(), status === 502 ? { error: "sign_in_unavailable" } : body);
    }
  }
});

test("Standing job DELETE forwards only the partner route with its version and write proof", async () => {
  const path = "/api/engine/doc/standing-jobs/00000000-0000-4000-8000-000000000001";
  const proof = {
    cookie: "__Host-doctorcre_session=fixture",
    "x-carr-csrf": "fixture-csrf",
    "content-type": "application/json",
    origin: new URL(request(path).url).origin,
    "sec-fetch-site": "same-origin",
  };
  const forwarded: unknown[][] = [];
  const env = {
    ...environment(),
    PARTNER_APP: {
      async fetch(req: Request) {
        forwarded.push([req.method, new URL(req.url).pathname, await req.json()]);
        for (const [name, value] of Object.entries(proof)) assert.equal(req.headers.get(name), value);
        return new Response(null, { status: 204 });
      },
    },
  };
  const remove = (target: string) =>
    handleDoctorcreRequest(
      request(target, {
        method: "DELETE",
        headers: proof,
        body: JSON.stringify({ version: 7 }),
      }),
      env,
    );
  assert.equal((await remove(`${path}/run-now`)).status, 405);
  assert.equal((await remove(path)).status, 204);
  assert.deepEqual(forwarded, [["DELETE", path, { version: 7 }]]);
});

test("Deal Workbench and Side Panel engine routes forward cleanly with session and CSRF headers", async () => {
  const dealId = "00000000-0000-4000-8000-000000000011";
  const docId = "00000000-0000-4000-8000-000000000012";
  const commentId = "00000000-0000-4000-8000-000000000013";
  const receiptId = "00000000-0000-4000-8000-000000000014";
  const cookie = "__Host-doctorcre_session=fixture";
  const csrf = "fixture-csrf";
  const routes: [string, string][] = [
    ["GET", "/api/engine/preferences/contract-date-warnings"],
    ["POST", "/api/engine/preferences/contract-date-warnings"],
    ["GET", "/api/engine/commission-splits"],
    ["POST", "/api/engine/commission-splits/alex"],
    ["POST", `/api/engine/deals/${dealId}/commission`],
    ["GET", `/api/engine/deals/${dealId}/field-history`],
    ["POST", `/api/engine/deals/${dealId}/field-restore`],
    ["POST", `/api/engine/deals/${dealId}/field-restore/${receiptId}/undo`],
    ["GET", `/api/engine/deals/${dealId}/documents/${docId}/comments`],
    ["POST", `/api/engine/deals/${dealId}/documents/${docId}/comments`],
    ["POST", `/api/engine/deals/${dealId}/documents/${docId}/comments/${commentId}/edit`],
    ["POST", `/api/engine/deals/${dealId}/documents/${docId}/comments/${commentId}/delete`],
    ["POST", `/api/engine/deals/${dealId}/documents/${docId}/notes`],
    ["POST", `/api/engine/deals/${dealId}/document-comments/email-draft`],
    ["GET", "/api/engine/deals/step-owners"],
    ["GET", "/api/engine/deals/filing-options"],
    ["GET", `/api/engine/records/deal/${dealId}/visits`],
    ["POST", `/api/engine/records/deal/${dealId}/visits`],
    ["GET", `/api/engine/records/lead/${dealId}/visits`],
    ["GET", "/api/engine/marketing/inquiries"],
    ["POST", `/api/engine/marketing/inquiries/${dealId}/seen`],
    ["GET", `/api/engine/records/client/${dealId}/visits`],
    ["GET", `/api/engine/records/vendor/${dealId}/visits`],
  ];
  const forwarded: (string | null)[][] = [];
  const env = {
    ...environment(),

    PARTNER_APP: {
      async fetch(req: Request) {
        forwarded.push([
          req.method,
          new URL(req.url).pathname,
          req.headers.get("cookie"),
          req.headers.get("x-carr-csrf"),
        ]);
        return Response.json({ ok: true });
      },
    },
  };
  for (const [method, path] of routes) {
    const headers = {
      cookie,
      ...(method === "POST" ? { "content-type": "application/json", "x-carr-csrf": csrf } : {}),
    };
    const response = await handleDoctorcreRequest(
      request(path, {
        method,
        headers,
        ...(method === "POST" ? { body: "{}" } : {}),
      }),
      env,
    );
    assert.equal(response.status, 200, `${method} ${path}`);
    assert.deepEqual(await response.json(), { ok: true }, `${method} ${path}`);
    assert.deepEqual(forwarded.at(-1), [method, path, cookie, method === "POST" ? csrf : null], `${method} ${path}`);
  }
  assert.equal(forwarded.length, routes.length);
});

test("live upgrades forward the cursor and handshake and return the socket intact", async () => {
  const origin = `https://${HOST}`;
  const path = "/api/engine/live?after=first%3A3";
  const upgrade: Upgrade = { status: 101, webSocket: new EventTarget() };
  {
    const session = "__Host-doctorcre_session=demo";
    let forwarded: Request | undefined;
    const binding = {
      fetch: async (value: Request) => {
        forwarded = value;
        return upgrade;
      },
    };
    const response = await handleDoctorcreRequest(
      request(path, {
        headers: {
          upgrade: "websocket",
          origin,
          cookie: `${session}; __Host-dealroom_session=stale; unrelated=discard`,
          "sec-websocket-key": "synthetic-key",
          "sec-websocket-version": "13",
        },
      }),
      {
        ...environment(),
        PARTNER_APP: binding,
      },
    );
    assert.equal(response, upgrade);
    assert.equal(new URL(required(forwarded).url).pathname + new URL(required(forwarded).url).search, path);
    assert.equal(required(forwarded).headers.get("origin"), origin);
    assert.equal(required(forwarded).headers.get("cookie"), session);
    assert.equal(required(forwarded).headers.get("upgrade"), "websocket");
    assert.equal(required(forwarded).headers.get("sec-websocket-version"), "13");
    assert.equal(required(forwarded).headers.get("sec-websocket-key"), "synthetic-key");
  }
});

test("Attention OS uses the signed-in proxy for sweep preferences, tier cursors, handoff, and opaque receipts", async () => {
  const id = "00000000-0000-4000-8000-000000000011";
  const key = "00000000-0000-4000-8000-000000000012";
  const token = "A".repeat(43);
  const cookie = "__Host-doctorcre_session=fixture";
  const csrf = "fixture-csrf";
  const visits = `/api/engine/records/deal/${id}/visits`;
  const writes = new Map([
    [
      "/api/engine/preferences",
      {
        idempotency_key: key,
        base_version: 0,
        time_zone: "America/Chicago",
        sweep_times: ["08:00", "12:30", "16:30"],
        quiet_from: null,
        quiet_until: null,
        push_to_device: false,
      },
    ],
    [
      "/api/engine/home/handoff",
      {
        idempotency_key: key,
        proposal_id: id,
        expected_ball_user_id: id,
        expected_routing_revision: "1",
        recipient_id: key,
      },
    ],
    [visits, { idempotency_key: key, snapshot_receipt: token, snapshot_change_id: "41" }],
  ]);
  const requests: [string, string, unknown][] = [];
  const env = {
    ...environment(),
    PARTNER_SIGN_IN: "engine",
    PARTNER_APP: {
      async fetch(req: Request) {
        const url = new URL(req.url);
        assert.equal(req.headers.get("cookie"), cookie);
        assert.equal(req.headers.get("x-carr-csrf"), req.method === "POST" ? csrf : null);
        requests.push([req.method, url.pathname + url.search, req.method === "POST" ? await req.json() : null]);
        return Response.json(url.pathname === visits ? { snapshot_receipt: token } : { ok: true });
      },
    },
  };
  const reads = [
    "/api/engine/preferences",
    "/api/engine/updates?attention_tier=2&before=sample%7Etier-2",
    "/api/engine/updates/count?attention_tier=1",
    "/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6",
    visits + "?limit=1",
  ];
  for (const path of reads) {
    const response = await handleDoctorcreRequest(request(path, { headers: { cookie } }), env);
    assert.equal(response.status, 200);
    if (path.startsWith(visits)) {
      const receipt: unknown = await response.json();
      if (typeof receipt !== "object" || receipt === null || !("snapshot_receipt" in receipt)) {
        throw new Error("Expected a snapshot receipt");
      }
      assert.equal(receipt.snapshot_receipt, token);
    }
  }
  for (const [path, body] of writes) {
    const response = await handleDoctorcreRequest(
      request(path, {
        method: "POST",
        headers: { cookie, "content-type": "application/json", "x-carr-csrf": csrf },
        body: JSON.stringify(body),
      }),
      env,
    );
    assert.equal(response.status, 200);
  }
  assert.deepEqual(requests, [
    ...reads.map((path) => ["GET", path, null]),
    ...[...writes].map(([path, body]) => ["POST", path, body]),
  ]);
});

test("marketing revision dismissal forwards DELETE only for a post and slide position", async () => {
  const path = "/api/engine/marketing/posts/00000000-0000-4000-8000-000000000001/visual-revision";
  const forwarded: unknown[][] = [];
  const body = { idempotency_key: "00000000-0000-4000-8000-000000000002" };
  const env = {
    ...environment(),
    PARTNER_APP: {
      async fetch(req: Request) {
        forwarded.push([req.method, new URL(req.url).pathname, req.headers.get("x-carr-csrf"), await req.json()]);
        return new Response(null, { status: 204 });
      },
    },
  };
  const remove = (target: string) =>
    handleDoctorcreRequest(
      request(target, {
        method: "DELETE",
        headers: { "x-carr-csrf": "fixture-csrf", "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      env,
    );
  assert.equal((await remove(path)).status, 405);
  assert.equal((await remove(`${path}/first`)).status, 405);
  assert.equal((await remove(`${path}/2`)).status, 204);
  assert.deepEqual(forwarded, [["DELETE", `${path}/2`, "fixture-csrf", body]]);
});

test("marketing media forwards byte ranges and returns the partial response intact", async () => {
  const path = "/api/engine/marketing/media/00000000-0000-4000-8000-000000000001";
  const forwarded: (string | null)[][] = [];
  const env = {
    ...environment(),
    PARTNER_APP: {
      async fetch(req: Request) {
        forwarded.push([new URL(req.url).pathname, req.headers.get("range"), req.headers.get("if-range")]);
        return new Response("ab", {
          status: 206,
          headers: {
            "content-type": "video/mp4",
            "content-range": "bytes 0-1/10",
            "content-length": "2",
            "accept-ranges": "bytes",
          },
        });
      },
    },
  };
  const response = await handleDoctorcreRequest(
    request(path, {
      headers: { cookie: "__Host-doctorcre_session=fixture", range: "bytes=0-1", "if-range": '"fixture-etag"' },
    }),
    env,
  );
  assert.deepEqual(forwarded, [[path, "bytes=0-1", '"fixture-etag"']]);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), "bytes 0-1/10");
  assert.equal(response.headers.get("accept-ranges"), "bytes");
  assert.equal(await response.text(), "ab");
});

test("weekly call review view allows same-origin microphone and display capture only on view=review", async () => {
  const session = { fetch: async () => new Response(null, { status: 200 }) };
  const routingOn = { get: async () => "on" };
  const routingOff = { get: async () => "off" };
  const htmlAssets = {
    fetch: async (assetRequest: Request) =>
      new Response(`<!doctype html><html><body>${new URL(assetRequest.url).pathname}</body></html>`, {
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
  };
  const enabledEnv: WorkerEnvironment = {
    ...environment({ partnerApp: session, assets: htmlAssets }),
    ENGINE_ROUTING: routingOn,
    WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
  };
  const disabledEnv: WorkerEnvironment = {
    ...environment({ partnerApp: session, assets: htmlAssets }),
    ENGINE_ROUTING: routingOff,
  };

  const review = await handleDoctorcreRequest(request("/deals?view=review"), enabledEnv);
  assert.equal(review.status, 200);
  const reviewPolicy = required(review.headers.get("permissions-policy"));
  assert.match(reviewPolicy, /\bmicrophone=\(self\)/);
  assert.match(reviewPolicy, /\bdisplay-capture=\(self\)/);
  assert.match(reviewPolicy, /\bcamera=\(\)/);
  assert.match(required(review.headers.get("content-security-policy")), /media-src 'self' blob:/);

  const dropped = await handleDoctorcreRequest(request("/deals?view=dropped-prospect"), enabledEnv);
  assert.equal(dropped.status, 200);
  const droppedPolicy = required(dropped.headers.get("permissions-policy"));
  assert.match(droppedPolicy, /\bmicrophone=\(\)/);
  assert.match(droppedPolicy, /\bdisplay-capture=\(\)/);
  assert.match(droppedPolicy, /\bcamera=\(\)/);
  assert.doesNotMatch(required(dropped.headers.get("content-security-policy")), /media-src 'self' blob:/);

  const deals = await handleDoctorcreRequest(request("/deals"), enabledEnv);
  assert.equal(deals.status, 200);
  assert.equal(deals.headers.get("permissions-policy"), "camera=(), geolocation=(), microphone=(), payment=(), usb=()");

  const marketing = await handleDoctorcreRequest(request("/marketing"), enabledEnv);
  assert.equal(marketing.status, 200);
  assert.equal(
    marketing.headers.get("permissions-policy"),
    "camera=(), geolocation=(), microphone=(self), payment=(), usb=()",
  );

  const switchedOff = await handleDoctorcreRequest(request("/deals?view=review"), disabledEnv);
  assert.equal(switchedOff.status, 302);
  assert.equal(switchedOff.headers.get("location"), "/deals");
});

test("weekly call binary parts use POST with query metadata and reject PUT", async () => {
  const callId = "00000000-0000-4000-8000-000000000021";
  const inputId = "00000000-0000-4000-8000-000000000022";
  const digest = "a".repeat(64);
  const path = `/api/engine/weekly-calls/${callId}/inputs/${inputId}/parts/1?sha256=${digest}&byte_count=4`;
  const payload = new Uint8Array([1, 2, 3, 4]);
  const forwarded: { method: string; url: string; cookie: string | null; csrf: string | null; bytes: number[] }[] = [];
  const env = environment({
    partnerApp: {
      async fetch(req: Request) {
        const parsed = new URL(req.url);
        forwarded.push({
          method: req.method,
          url: parsed.pathname + parsed.search,
          cookie: req.headers.get("cookie"),
          csrf: req.headers.get("x-carr-csrf"),
          bytes: [...new Uint8Array(await req.arrayBuffer())],
        });
        return Response.json({ number: 1, etag: '"part-1"' }, { status: 201 });
      },
    },
  });
  const headers = {
    cookie: "__Host-doctorcre_session=fixture",
    "x-carr-csrf": "fixture-csrf",
    "content-type": "application/octet-stream",
  };
  assert.equal(
    (await handleDoctorcreRequest(request(path, { method: "PUT", headers, body: payload }), env)).status,
    405,
  );
  assert.equal(forwarded.length, 0);

  const response = await handleDoctorcreRequest(request(path, { method: "POST", headers, body: payload }), env);
  assert.equal(response.status, 201);
  assert.deepEqual(forwarded, [
    {
      method: "POST",
      url: path,
      cookie: "__Host-doctorcre_session=fixture",
      csrf: "fixture-csrf",
      bytes: [1, 2, 3, 4],
    },
  ]);
});

const pageHtml = "<!doctype html><html><head><title>Example</title></head><body><main></main></body></html>";
const htmlAssets: Binding = {
  fetch: async () => new Response(pageHtml, { headers: { "content-type": "text/html; charset=utf-8" } }),
};
const embeddedSession = (html: string) =>
  /<script type="application\/json" id="doctorcre-session">([^<]*)<\/script><\/head>/.exec(html)?.[1];

test("a gated page carries the session its gate verified as an inert JSON block", async () => {
  const verified = {
    actor: { slug: "joe", display_name: "</script><script>alert(1)</script><!-- & \u2028\u2029 >" },
    csrf_token: "synthetic-token",
    read_only: false,
  };
  const env = {
    ...environment({ partnerApp: { fetch: async () => Response.json(verified) }, assets: htmlAssets }),
    ENGINE_ROUTING: { get: async () => "on" },
  };
  for (const path of ["/deals", "/deals?view=review", "/claude/review/example"]) {
    const response = await handleDoctorcreRequest(request(path), env);
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get("cache-control"), "no-store", path);
    const policy = required(response.headers.get("content-security-policy"));
    assert.match(policy, /script-src 'self'(?: 'nonce-[A-Za-z0-9+/=]+')?(;|$)/, path);
    assert.doesNotMatch(policy, /'unsafe-inline'/, path);
    const html = await response.text();
    assert.doesNotMatch(html, /id="doctorcre-session"[^>]*nonce|nonce=[^>]*id="doctorcre-session"/, path);
    const text = required(embeddedSession(html));
    assert.doesNotMatch(text, /[<>&\u2028\u2029]/, path);
    assert.deepEqual(JSON.parse(text), verified, path);
  }
});

test("only a passed gate's HTML carries the session", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const session = () => Response.json({ actor: { slug: "joe" }, csrf_token: "synthetic-token" });
  const cases: [string, RequestInit | undefined, Binding][] = [
    ["/deals", undefined, { fetch: async () => json401() }],
    ["/deals", undefined, { fetch: async () => new Response("unavailable", { status: 503 }) }],
    ["/deals", undefined, { fetch: async () => new Response("not json") }],
    [
      "/deals",
      undefined,
      { fetch: async () => new Response("{", { headers: { "content-type": "application/json" } }) },
    ],
    ["/deals", { method: "HEAD" }, { fetch: async () => session() }],
    ["/status", undefined, { fetch: async () => session() }],
    ["/js/app.js", undefined, { fetch: async () => session() }],
  ];
  for (const [path, init, partnerApp] of cases) {
    const response = await handleDoctorcreRequest(request(path, init), environment({ partnerApp, assets: htmlAssets }));
    const body = await response.text();
    assert.doesNotMatch(body, /doctorcre-session|synthetic-token/, `${init?.method ?? "GET"} ${path}`);
  }
  const moved = await handleDoctorcreRequest(
    request("/pipeline"),
    environment({ partnerApp: { fetch: async () => session() }, assets: htmlAssets }),
  );
  assert.equal(moved.status, 308);
  assert.equal(await moved.text(), "");
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments[0]),
    ["Could not embed the verified session in the page."],
  );
});

const json401 = () => Response.json({ error: "not_authenticated" }, { status: 401 });

test("placed Engine door routes partner HTTP and live WebSocket upgrades and strips spoofed door headers", async () => {
  const origin = `https://${HOST}`;
  const doorKey = "synthetic-door-secret";
  const session = "__Host-doctorcre_session=fixture";

  const engineCalls: Request[] = [];
  const partnerCalls: Request[] = [];
  const engine: Binding = {
    fetch: async (req) => {
      engineCalls.push(req);
      return Response.json({ via: "engine" });
    },
  };
  const partner: Binding = {
    fetch: async (req) => {
      partnerCalls.push(req);
      return Response.json({ via: "partner" });
    },
  };

  const withDoor = await handleDoctorcreRequest(
    request("/api/engine/deals", {
      headers: { origin, cookie: session, "x-doctorcre-door": "spoofed" },
    }),
    { ...environment({ partnerApp: partner }), ENGINE: engine, APP_DOOR_KEY: `  ${doorKey}  ` },
  );
  assert.deepEqual(await withDoor.json(), { via: "engine" });
  assert.equal(engineCalls.length, 1);
  assert.equal(partnerCalls.length, 0);
  assert.equal(required(engineCalls[0]).headers.get("x-doctorcre-door"), doorKey);
  assert.equal(required(engineCalls[0]).headers.get("cookie"), session);

  for (const key of [undefined, "", "   "]) {
    const response = await handleDoctorcreRequest(
      request("/api/engine/deals", {
        headers: { origin, cookie: session, "x-doctorcre-door": "spoofed" },
      }),
      { ...environment({ partnerApp: partner }), ENGINE: engine, APP_DOOR_KEY: key },
    );
    assert.deepEqual(await response.json(), { via: "partner" });
    assert.equal(required(partnerCalls.at(-1)).headers.get("x-doctorcre-door"), null);
  }
  assert.equal(engineCalls.length, 1);
  assert.equal(partnerCalls.length, 3);

  const withoutEngine = await handleDoctorcreRequest(
    request("/api/engine/deals", { headers: { origin, cookie: session, "x-doctorcre-door": "spoofed" } }),
    { ...environment({ partnerApp: partner }), APP_DOOR_KEY: doorKey },
  );
  assert.deepEqual(await withoutEngine.json(), { via: "partner" });
  assert.equal(required(partnerCalls.at(-1)).headers.get("x-doctorcre-door"), null);

  const upgrade: Upgrade = { status: 101, webSocket: new EventTarget() };
  let wsRequest: Request | undefined;
  const wsResponse = await handleDoctorcreRequest(
    request("/api/engine/live?after=first%3A3", {
      headers: {
        upgrade: "websocket",
        connection: "Upgrade",
        origin,
        cookie: session,
        "sec-websocket-key": "synthetic-key",
        "sec-websocket-version": "13",
        "x-doctorcre-door": "spoofed",
      },
    }),
    {
      ...environment(),
      APP_DOOR_KEY: doorKey,
      ENGINE: {
        fetch: async (req) => {
          wsRequest = req;
          return upgrade;
        },
      },
      PARTNER_APP: {
        fetch: async () => assert.fail("WebSocket upgrade bypassed placed Engine door"),
      },
    },
  );
  assert.equal(wsResponse, upgrade);
  assert.equal(required(wsRequest).headers.get("x-doctorcre-door"), doorKey);
  assert.equal(required(wsRequest).headers.get("upgrade"), "websocket");
  assert.equal(required(wsRequest).headers.get("connection"), "Upgrade");
  assert.equal(required(wsRequest).headers.get("sec-websocket-key"), "synthetic-key");
  assert.equal(required(wsRequest).headers.get("sec-websocket-version"), "13");

  let wsFallbackRequest: Request | undefined;
  const wsFallback = await handleDoctorcreRequest(
    request("/api/engine/live?after=first%3A3", {
      headers: {
        upgrade: "websocket",
        connection: "Upgrade",
        origin,
        cookie: session,
        "sec-websocket-key": "synthetic-key",
        "sec-websocket-version": "13",
        "x-doctorcre-door": "spoofed",
      },
    }),
    {
      ...environment(),
      ENGINE: {
        fetch: async () => assert.fail("WebSocket upgrade used Engine without APP_DOOR_KEY"),
      },
      PARTNER_APP: {
        fetch: async (req) => {
          wsFallbackRequest = req;
          return upgrade;
        },
      },
    },
  );
  assert.equal(wsFallback, upgrade);
  assert.equal(required(wsFallbackRequest).headers.get("x-doctorcre-door"), null);
});

test("placed Engine door routes Own Claude forward and disconnect requests and strips spoofed headers", async () => {
  const origin = `https://${HOST}`;
  const doorKey = "synthetic-claude-door";
  const session = "__Host-doctorcre_session=fixture";
  const engineCalls: Request[] = [];
  const partnerCalls: Request[] = [];
  const engine: Binding = {
    fetch: async (req) => {
      engineCalls.push(req);
      return Response.json({ ok: true });
    },
  };
  const partner: Binding = {
    fetch: async (req) => {
      partnerCalls.push(req);
      return Response.json({ ok: true });
    },
  };

  const tokenReq = () =>
    request("/auth/oauth2/token", {
      method: "POST",
      headers: {
        authorization: "Basic c3ludGhldGlj",
        "content-type": "application/x-www-form-urlencoded",
        "x-doctorcre-door": "spoofed",
      },
      body: "grant_type=authorization_code",
    });
  const disconnectReq = () =>
    request("/auth/claude-connections/conn-1/revoke", {
      method: "POST",
      headers: {
        origin,
        cookie: session,
        "sec-fetch-site": "same-origin",
        "x-carr-csrf": "fixture-csrf",
        "x-doctorcre-door": "spoofed",
      },
    });

  const doorEnv = { ...environment({ partnerApp: partner }), ENGINE: engine, APP_DOOR_KEY: doorKey };
  assert.equal((await handleDoctorcreRequest(tokenReq(), doorEnv)).status, 200);
  assert.equal((await handleDoctorcreRequest(disconnectReq(), doorEnv)).status, 200);
  assert.equal(engineCalls.length, 2);
  assert.equal(partnerCalls.length, 0);
  assert.equal(required(engineCalls[0]).headers.get("x-doctorcre-door"), doorKey);
  assert.equal(required(engineCalls[0]).headers.get("authorization"), "Basic c3ludGhldGlj");
  assert.equal(required(engineCalls[1]).headers.get("x-doctorcre-door"), doorKey);
  assert.equal(await required(engineCalls[1]).text(), "");

  const fallbackEnv = { ...environment({ partnerApp: partner }), ENGINE: engine, APP_DOOR_KEY: "   " };
  assert.equal((await handleDoctorcreRequest(tokenReq(), fallbackEnv)).status, 200);
  assert.equal((await handleDoctorcreRequest(disconnectReq(), fallbackEnv)).status, 200);
  assert.equal(engineCalls.length, 2);
  assert.equal(partnerCalls.length, 2);
  assert.equal(required(partnerCalls[0]).headers.get("x-doctorcre-door"), null);
  assert.equal(required(partnerCalls[1]).headers.get("x-doctorcre-door"), null);
});

test("placed Engine door routes client portal requests and strips spoofed headers", async () => {
  const portalOrigin = "https://portal.example.test";
  const doorKey = "synthetic-portal-door";
  const engineCalls: Request[] = [];
  const portalCalls: Request[] = [];
  const engine: Binding = {
    fetch: async (req) => {
      engineCalls.push(req);
      return Response.json({ nonce: "n1", siteKey: "k1", action: "a1", next: "" });
    },
  };
  const clientPortal: Binding = {
    fetch: async (req) => {
      portalCalls.push(req);
      return Response.json({ nonce: "n2", siteKey: "k2", action: "a2", next: "" });
    },
  };
  const portalReq = () =>
    new Request(`${portalOrigin}/sign-in`, {
      headers: { accept: "application/json", "x-doctorcre-door": "spoofed" },
    });

  const viaDoor = await handleDoctorcreRequest(portalReq(), {
    ...environment(),
    CLIENT_PORTAL_ORIGIN: portalOrigin,
    CLIENT_PORTAL: clientPortal,
    ENGINE: engine,
    APP_DOOR_KEY: `  ${doorKey}  `,
  });
  assert.equal(viaDoor.status, 200);
  assert.equal(engineCalls.length, 1);
  assert.equal(portalCalls.length, 0);
  assert.equal(required(engineCalls[0]).headers.get("x-doctorcre-door"), doorKey);

  for (const key of [undefined, "   "]) {
    const fallback = await handleDoctorcreRequest(portalReq(), {
      ...environment(),
      CLIENT_PORTAL_ORIGIN: portalOrigin,
      CLIENT_PORTAL: clientPortal,
      ENGINE: engine,
      APP_DOOR_KEY: key,
    });
    assert.equal(fallback.status, 200);
    assert.equal(required(portalCalls.at(-1)).headers.get("x-doctorcre-door"), null);
  }
  const missingEngine = await handleDoctorcreRequest(portalReq(), {
    ...environment(),
    CLIENT_PORTAL_ORIGIN: portalOrigin,
    CLIENT_PORTAL: clientPortal,
    APP_DOOR_KEY: doorKey,
  });
  assert.equal(missingEngine.status, 200);
  assert.equal(required(portalCalls.at(-1)).headers.get("x-doctorcre-door"), null);
  assert.equal(engineCalls.length, 1);
  assert.equal(portalCalls.length, 3);
});

test("placed Engine door routes marketing inquiry requests, strips spoofed headers, and preserves 503 fallback", async () => {
  const origin = "https://go.example.test";
  const doorKey = "synthetic-inquiry-door";
  const makeInquiry = () =>
    new Request(`${origin}/inquire/aud0001`, {
      method: "POST",
      headers: {
        origin,
        cookie: "__Host-inquiry_form=fixture",
        "cf-connecting-ip": "192.0.2.1",
        "x-doctorcre-door": "spoofed-by-caller",
      },
      body: "name=Example",
    });

  const engineCalls: Request[] = [];
  const inquiryCalls: Request[] = [];
  const engine: Binding = {
    fetch: async (req) => {
      engineCalls.push(req);
      assert.equal(await req.text(), "name=Example");
      return new Response(null, { status: 303, headers: { location: "/inquire/aud0001/thanks" } });
    },
  };
  const inquiryBinding: Binding = {
    fetch: async (req) => {
      inquiryCalls.push(req);
      assert.equal(await req.text(), "name=Example");
      return new Response(null, { status: 303, headers: { location: "/inquire/aud0001/thanks" } });
    },
  };

  const viaDoor = await handleDoctorcreRequest(makeInquiry(), {
    MARKETING_INQUIRY_ORIGIN: origin,
    MARKETING_INQUIRY: inquiryBinding,
    ENGINE: engine,
    APP_DOOR_KEY: doorKey,
  });
  assert.equal(viaDoor.status, 303);
  assert.equal(engineCalls.length, 1);
  assert.equal(inquiryCalls.length, 0);
  assert.equal(required(engineCalls[0]).headers.get("x-doctorcre-door"), doorKey);
  assert.equal(required(engineCalls[0]).headers.get("cf-connecting-ip"), "192.0.2.1");

  const doorOnly = await handleDoctorcreRequest(makeInquiry(), {
    MARKETING_INQUIRY_ORIGIN: origin,
    ENGINE: engine,
    APP_DOOR_KEY: doorKey,
  });
  assert.equal(doorOnly.status, 303);
  assert.equal(engineCalls.length, 2);

  for (const key of [undefined, "   "]) {
    const fallback = await handleDoctorcreRequest(makeInquiry(), {
      MARKETING_INQUIRY_ORIGIN: origin,
      MARKETING_INQUIRY: inquiryBinding,
      ENGINE: engine,
      APP_DOOR_KEY: key,
    });
    assert.equal(fallback.status, 303);
    assert.equal(required(inquiryCalls.at(-1)).headers.get("x-doctorcre-door"), null);
    assert.equal(required(inquiryCalls.at(-1)).headers.get("cf-connecting-ip"), "192.0.2.1");
  }
  const missingEngine = await handleDoctorcreRequest(makeInquiry(), {
    MARKETING_INQUIRY_ORIGIN: origin,
    MARKETING_INQUIRY: inquiryBinding,
    APP_DOOR_KEY: doorKey,
  });
  assert.equal(missingEngine.status, 303);
  assert.equal(required(inquiryCalls.at(-1)).headers.get("x-doctorcre-door"), null);
  assert.equal(engineCalls.length, 2);
  assert.equal(inquiryCalls.length, 3);

  const unavailable = await handleDoctorcreRequest(makeInquiry(), {
    MARKETING_INQUIRY_ORIGIN: origin,
    APP_DOOR_KEY: doorKey,
  });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get("cache-control"), "no-store");
});

test("Server-Timing forwards through /api/engine/home/today and /mcp alongside version metadata", async () => {
  const upstreamTiming = "db;dur=12, total;dur=35";
  const cookie = "__Host-doctorcre_session=refreshed; Path=/; Secure";
  const makeEnv = (headers: Record<string, string>, status = 200, withVersion = true) => ({
    ...environment({
      partnerApp: {
        fetch: async () =>
          Response.json(status === 200 ? { schema_version: "home-inbox.v5", items: [] } : { error: "draft_changed" }, {
            status,
            headers,
          }),
      },
    }),
    ...(withVersion ? {} : { CF_VERSION_METADATA: undefined }),
  });

  const homeToday = await handleDoctorcreRequest(
    request("/api/engine/home/today"),
    makeEnv({ "server-timing": upstreamTiming, "set-cookie": cookie }),
  );
  assert.equal(homeToday.status, 200);
  assert.equal(homeToday.headers.get("server-timing"), `${upstreamTiming}, version;desc="version-one"`);
  assert.deepEqual(homeToday.headers.getSetCookie(), [cookie]);

  const homeTodayNoVersion = await handleDoctorcreRequest(
    request("/api/engine/home/today"),
    makeEnv({ "server-timing": upstreamTiming }, 200, false),
  );
  assert.equal(homeTodayNoVersion.headers.get("server-timing"), upstreamTiming);

  const homeTodayNoTiming = await handleDoctorcreRequest(request("/api/engine/home/today"), makeEnv({}, 200, false));
  assert.equal(homeTodayNoTiming.headers.get("server-timing"), null);

  const homeTodayBlankTiming = await handleDoctorcreRequest(
    request("/api/engine/home/today"),
    makeEnv({ "server-timing": "   " }, 200, true),
  );
  assert.equal(homeTodayBlankTiming.headers.get("server-timing"), 'version;desc="version-one"');

  const mcpCallReq = (name: string, args: Record<string, unknown>) =>
    request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-carr-csrf": "synthetic" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });

  const mcpSuccess = await handleDoctorcreRequest(
    mcpCallReq("read-home-inbox-v5", {}),
    makeEnv({ "server-timing": upstreamTiming, "set-cookie": cookie }),
  );
  assert.equal(mcpSuccess.status, 200);
  assert.equal(mcpSuccess.headers.get("server-timing"), `${upstreamTiming}, version;desc="version-one"`);
  assert.deepEqual(mcpSuccess.headers.getSetCookie(), [cookie]);

  const id = "00000000-0000-4000-8000-000000000001";
  const mcpError = await handleDoctorcreRequest(
    mcpCallReq("retry-engine-home-draft", {
      id,
      idempotency_key: id,
      version: 1,
      attempt_id: id,
      previous_attempt_id: id,
    }),
    makeEnv({ "server-timing": "db;dur=5, total;dur=14" }, 409),
  );
  assert.equal(mcpError.status, 200);
  assert.equal(mcpError.headers.get("server-timing"), 'db;dur=5, total;dur=14, version;desc="version-one"');
  const errorPayload: unknown = await mcpError.json();
  assert.equal(
    typeof errorPayload === "object" &&
      errorPayload !== null &&
      "result" in errorPayload &&
      typeof errorPayload.result === "object" &&
      errorPayload.result !== null &&
      "isError" in errorPayload.result &&
      errorPayload.result.isError,
    true,
  );

  const mcpErrorNoVersion = await handleDoctorcreRequest(
    mcpCallReq("retry-engine-home-draft", {
      id,
      idempotency_key: id,
      version: 1,
      attempt_id: id,
      previous_attempt_id: id,
    }),
    makeEnv({ "server-timing": "db;dur=5, total;dur=14" }, 409, false),
  );
  assert.equal(mcpErrorNoVersion.headers.get("server-timing"), "db;dur=5, total;dur=14");

  const localRefusal = await handleDoctorcreRequest(
    mcpCallReq("retry-engine-home-draft", { id: "not-a-uuid" }),
    makeEnv({ "server-timing": upstreamTiming }, 200, false),
  );
  assert.equal(localRefusal.headers.get("server-timing"), null);
});

test("App Wrangler config requires APP_DOOR_KEY in production and staging", async () => {
  const secretBlock = z.object({ secrets: z.object({ required: z.array(z.string()) }).optional() });
  const parsed = secretBlock
    .extend({ env: z.object({ staging: secretBlock }) })
    .parse(JSON.parse(await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8")));

  for (const [release, target] of [
    ["production", parsed],
    ["staging", parsed.env.staging],
  ] as const) {
    assert.ok(
      target.secrets?.required.includes("APP_DOOR_KEY") ?? false,
      `App ${release} must declare APP_DOOR_KEY in secrets.required`,
    );
  }
});
