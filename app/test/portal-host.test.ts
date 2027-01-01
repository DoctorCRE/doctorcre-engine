import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { TurnstileOptions } from "../src/ui/client-portal/sign-in.ts";
import worker from "../src/worker.ts";

const handleDoctorcreRequest = worker.fetch;

const portal = "https://client.example.test";
const partner = "https://partner.example.test";
const noCookie = "__Host-doctorcre_session=partner; __Host-dealroom_session=old; unrelated=other";
const portalCookies =
  "__Host-doctorcre_portal=client; __Host-doctorcre_preview=preview; __Host-doctorcre_portal_form=form; __Host-doctorcre_portal_handoff=handoff";

function request(path: string, init?: RequestInit, origin = portal) {
  return new Request(origin + path, init);
}

function environment() {
  const calls: { portal: Request[]; assets: string[]; partners: Request[] } = { portal: [], assets: [], partners: [] };
  const env = {
    APP_ENV: "staging",
    GIT_SHA: "",
    CLIENT_PORTAL_ORIGIN: portal,
    PARTNER_APP: {
      fetch: async (request: Request) => {
        calls.partners.push(request);
        return Response.json({ partner: true });
      },
    },
    ENGINE: { fetch: async () => assert.fail("portal reached public Engine") },
    ASSETS: {
      fetch: async (request: Request) => {
        const { pathname } = new URL(request.url);
        calls.assets.push(pathname);
        const file = pathname.includes(".") ? pathname : `${pathname}.html`;
        return new Response(await readFile(new URL(`..${file}`, import.meta.url), "utf8"));
      },
    },
    CLIENT_PORTAL: {
      fetch: async (request: Request) => {
        calls.portal.push(request);
        const { pathname } = new URL(request.url);
        if (pathname === "/sign-in")
          return Response.json(
            {
              nonce: "form-nonce",
              siteKey: "fixture-widget",
              action: "portal_magic_link",
              next: "",
            },
            {
              headers: {
                "set-cookie": "__Host-doctorcre_portal_form=fixture; Path=/; Secure; HttpOnly; SameSite=Strict",
              },
            },
          );
        if (pathname.startsWith("/l/"))
          return new Response(null, {
            status: 303,
            headers: {
              location: "/confirm",
              "set-cookie": "__Host-doctorcre_portal_handoff=fixture; Path=/; Secure; HttpOnly; SameSite=Lax",
            },
          });
        if (pathname === "/confirm" && request.method === "GET") return Response.json({ nonce: "confirm-nonce" });
        if (pathname === "/confirm" && request.method === "POST")
          return Response.json({ error: "link_expired" }, { status: 410 });
        if (pathname === "/preview")
          return Response.json({ error: "not_found", message: "This preview ended" }, { status: 404 });
        return Response.json(
          { viewer: { name: "Example", preview: false, app_origin: null, deals: [] } },
          { headers: { "x-portal-csrf": "session-proof" } },
        );
      },
    },
  };
  return { env, calls };
}

for (const [legacy, canonical] of Object.entries({
  "https://client.doctorcre.com": "https://portal.doctorcre.com",
  "https://client-staging.doctorcre.com": "https://portal-staging.doctorcre.com",
})) {
  test(`${legacy} redirects links to its portal and refuses writes`, async () => {
    const { env, calls } = environment();
    env.CLIENT_PORTAL_ORIGIN = canonical;
    for (const [method, path] of [
      ["GET", "/l/example-token?next=%2Fw%2Fexample&ref=one&ref=two"],
      ["HEAD", "/api/engine/deals?view=all"],
      ["GET", "//outside.example.test/path?q=example"],
    ] as const) {
      const response = await handleDoctorcreRequest(request(path, { method }, legacy), env);
      assert.equal(response.status, 308);
      assert.equal(response.headers.get("location"), canonical + path);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
      assert.deepEqual(response.headers.getSetCookie(), []);
      assert.equal(await response.text(), "");
    }
    const refused = await handleDoctorcreRequest(
      request("/preview/exchange", { method: "POST", body: new URLSearchParams({ grant: "fixture" }) }, legacy),
      env,
    );
    assert.equal(refused.status, 405);
    assert.equal(refused.headers.get("allow"), "GET, HEAD");
    assert.equal(refused.headers.get("location"), null);
    assert.deepEqual(await refused.json(), { error: "method_not_allowed" });
    assert.equal(calls.portal.length, 0);
    assert.equal(calls.assets.length, 0);
    assert.equal(calls.partners.length, 0);

    const signIn = await handleDoctorcreRequest(request("/sign-in", undefined, canonical), env);
    assert.equal(signIn.status, 200);
    assert.equal(calls.portal[0]?.url, `${canonical}/sign-in`);
  });
}

test("portal host refuses routes outside its allowlist before any partner, public or asset fallback", async () => {
  const { env, calls } = environment();
  for (const path of [
    "/api/engine/deals",
    "/mcp",
    "/auth/signout",
    "/api/auth/sign-in",
    "/doc-link",
    "/api/engine/doc/link",
    "/intake",
    "/jobs",
    "/pipeline.html",
    "/sw.js",
    "/portal/sign-in.html",
    "/css/deal-client-portal.css",
  ]) {
    const response = await handleDoctorcreRequest(request(path, { headers: { cookie: noCookie } }), env);
    assert.equal(response.status, 404, path);
    assert.deepEqual(await response.json(), { error: "not_found" }, path);
    assert.equal(response.headers.get("cache-control"), "private, no-store", path);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
    assert.deepEqual(response.headers.getSetCookie(), [], path);
  }
  assert.deepEqual(calls, { portal: [], assets: [], partners: [] });
});

test("only the exact origin can reach the named portal binding", async () => {
  const { env, calls } = environment();
  for (const other of [
    partner,
    "http://client.example.test",
    "https://client.example.test:444",
    "https://not-client.example.test",
  ]) {
    await handleDoctorcreRequest(request("/sign-in", undefined, other), env);
  }
  assert.equal(calls.portal.length, 0);
  const response = await handleDoctorcreRequest(request("/api/engine/deals", undefined, partner), env);
  assert.equal(response.status, 200);
  assert.equal(calls.partners.length, 1);
});

test("portal binding receives only portal cookies and allowlisted headers", async () => {
  const { env, calls } = environment();
  const response = await handleDoctorcreRequest(
    request("/sign-in", {
      headers: {
        cookie: `${noCookie}; ${portalCookies}`,
        authorization: "Bearer fixture",
        origin: portal,
        "x-carr-csrf": "partner-proof",
        "x-portal-csrf": "portal-proof",
        "x-csrf-token": "site-proof",
        "x-vital-csrf": "template-proof",
        "cf-connecting-ip": "192.0.2.17",
        "x-forwarded-for": "192.0.2.18",
      },
    }),
    env,
  );
  assert.equal(response.status, 200);
  const forwarded = calls.portal[0];
  assert.ok(forwarded);
  assert.equal(forwarded.redirect, "manual");
  assert.equal(forwarded.headers.get("cookie"), portalCookies);
  for (const header of ["authorization", "x-carr-csrf", "x-forwarded-for"]) {
    assert.equal(forwarded.headers.get(header), null, header);
  }
  assert.equal(forwarded.headers.get("x-portal-csrf"), "portal-proof");
  assert.equal(forwarded.headers.get("x-csrf-token"), "site-proof");
  assert.equal(forwarded.headers.get("x-vital-csrf"), "template-proof");
  assert.equal(forwarded.headers.get("cf-connecting-ip"), "192.0.2.17");
  assert.equal(forwarded.headers.get("origin"), portal);
});

test("an uploaded site's reads and its two writes reach the portal binding and nothing else does", async () => {
  const { env, calls } = environment();
  const id = "00000000-0000-4000-8000-0000000000d1";
  for (const prefix of ["", "/preview"]) {
    const site = `${prefix}/deals/${id}/website`;
    for (const [method, path, forwarded] of [
      ["GET", "/", true],
      ["HEAD", "/styles.css", true],
      ["GET", "/vendor/map.mjs", true],
      ["GET", "/photos/front.png", true],
      ["GET", "/auth/status", true],
      ["GET", "/api/selection", true],
      ["POST", "/auth/logout", true],
      ["PUT", "/api/selection", true],
      ["GET", `/photos/${id}`, false],
      ["GET", `/photos/${id}?release=wrong`, false],
      ["POST", "", false],
      ["POST", "/", false],
      ["POST", "/api/selection", false],
      ["POST", "/auth/logout/more", false],
      ["PUT", "", false],
      ["PUT", "/auth/logout", false],
      ["PUT", "/api/selection/more", false],
      ["DELETE", "/api/selection", false],
    ] as const) {
      const response = await handleDoctorcreRequest(request(site + path, { method }), env);
      const sent = calls.portal.splice(0).map(({ method, url }) => `${method} ${url}`);
      assert.deepEqual(sent, forwarded ? [`${method} ${portal}${site}${path}`] : [], `${method} ${path}`);
      assert.equal(response.status, forwarded ? 200 : 404, `${method} ${path}`);
    }
  }
  const outside = await handleDoctorcreRequest(request(`/deals/${id}/messages`, { method: "PUT" }), env);
  assert.equal(outside.status, 404);
  assert.deepEqual(calls.portal, []);
});

test("portal renders the Managed Turnstile form and the script-free, token-free confirm form", async () => {
  const { env, calls } = environment();
  const browser = { headers: { accept: "text/html" } };
  const signIn = await handleDoctorcreRequest(request("/sign-in", browser), env);
  assert.match(
    signIn.headers.get("content-security-policy") ?? "",
    /script-src 'self' https:\/\/challenges\.cloudflare\.com/,
  );
  assert.match(signIn.headers.getSetCookie()[0] ?? "", /^__Host-doctorcre_portal_form=/);
  const form = await signIn.text();
  assert.match(form, /Use the email address on your invitation\./);
  assert.doesNotMatch(form, /\bbroker\b/i);
  assert.match(form, /name="email"/);
  assert.match(form, /name="nonce" value="form-nonce"/);
  assert.match(form, /data-sitekey="fixture-widget" data-action="portal_magic_link"/);
  assert.match(form, /Retry verification/);
  assert.match(form, /src="\/js\/ui-client-portal-sign-in\.generated\.js" type="module"/);

  for (const method of ["GET", "HEAD"]) {
    const landing = await handleDoctorcreRequest(request("/l/fixture-link-token", { ...browser, method }), env);
    assert.equal(landing.status, 303);
    assert.equal(landing.headers.get("location"), "/confirm");
    assert.equal(landing.headers.get("referrer-policy"), "no-referrer");
    assert.equal(landing.headers.get("cache-control"), "no-store");
    assert.match(landing.headers.getSetCookie()[0] ?? "", /__Host-doctorcre_portal_handoff=.*; Path=\//);
    assert.equal(await landing.text(), "");
  }
  const confirm = await handleDoctorcreRequest(request("/confirm", browser), env);
  assert.equal(confirm.headers.get("referrer-policy"), "strict-origin");
  const markup = await confirm.text();
  assert.match(markup, /<form action="\/confirm" method="post">/);
  assert.match(markup, /name="nonce" value="confirm-nonce"/);
  assert.match(markup, /Continue to your portal<\/button>/);
  assert.doesNotMatch(markup, /<script|fixture-link-token/);
  const expired = await handleDoctorcreRequest(
    request("/confirm", {
      ...browser,
      method: "POST",
      body: new URLSearchParams({ nonce: "confirm-nonce" }),
    }),
    env,
  );
  assert.equal(expired.status, 410);
  assert.match(await expired.text(), /href="\/sign-in">Request a new link/);
  assert.deepEqual(calls.assets, ["/portal/sign-in", "/portal/confirm", "/portal/confirm"]);
});

test("the portal shell exposes sign out with the session token and renders an ended preview", async () => {
  const { env } = environment();
  const browser = { headers: { accept: "text/html" } };
  const home = await handleDoctorcreRequest(request("/", browser), env);
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /Waiting on an update/);
  assert.match(html, /<form action="\/sign-out" method="post">/);
  assert.match(html, /name="csrf" value="session-proof"/);
  const preview = await handleDoctorcreRequest(request("/preview", browser), env);
  assert.equal(preview.status, 404);
  assert.match(await preview.text(), /This preview ended/);
});

test("an HTML message post can retry a 503 with the same text and idempotency key", async () => {
  const path = "/deals/00000000-0000-4000-8000-0000000000d1/messages";
  const draft = "\nExample </textarea> message";
  const key = "00000000-0000-4000-8000-0000000000e1";
  const { env } = environment();
  const submit = (accept: string) =>
    handleDoctorcreRequest(
      request(path, {
        method: "POST",
        headers: { accept },
        body: new URLSearchParams({ body: draft, csrf: "fixture-csrf", idempotency_key: key }),
      }),
      env,
    );
  for (const fetch of [
    async () => Response.json({ error: "portal_unavailable" }, { status: 503 }),
    async () => {
      throw new Error("Unavailable binding");
    },
  ]) {
    env.CLIENT_PORTAL.fetch = fetch;
    const response = await submit("text/html");
    assert.equal(response.status, 503);
    assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const { window } = new JSDOM(await response.text(), { url: portal });
    try {
      const form = window.document.querySelector("form");
      assert.ok(form);
      assert.equal(form.getAttribute("action"), path);
      assert.equal(form.querySelector("textarea")?.value, draft);
      assert.equal(form.querySelector<HTMLInputElement>('input[name="idempotency_key"]')?.value, key);
      assert.equal(
        form.querySelector('[role="status"]')?.textContent,
        "Couldn't send. Your message is still here. Try again.",
      );
      assert.doesNotMatch(window.document.body.textContent ?? "", /portal_unavailable/);
    } finally {
      window.close();
    }
  }
  const json = await submit("application/json");
  assert.deepEqual(await json.json(), { error: "portal_unavailable" });
});

test("malformed browser message posts never reach the portal binding", async () => {
  const path = "/deals/00000000-0000-4000-8000-0000000000d1/messages";
  const { env, calls } = environment();
  const draft = {
    body: "Example message",
    csrf: "fixture-csrf",
    idempotency_key: "00000000-0000-4000-8000-0000000000e1",
  };
  const duplicated = new URLSearchParams(draft);
  duplicated.append("body", "A second body");
  const unsupported = new FormData();
  unsupported.set("body", new Blob(["A file"]), "message.txt");
  for (const body of [
    new URLSearchParams({ ...draft, body: " " }),
    new URLSearchParams({ ...draft, idempotency_key: "invalid" }),
    new URLSearchParams({ ...draft, csrf: "" }),
    duplicated,
    unsupported,
    "invalid form data",
  ]) {
    const response = await handleDoctorcreRequest(
      request(path, { method: "POST", headers: { accept: "text/html" }, body }),
      env,
    );
    assert.equal(response.status, 400);
    const html = await response.text();
    assert.match(html, /Return to Messages/);
    assert.doesNotMatch(html, /<form|Example message/);
  }
  assert.deepEqual(calls.portal, []);
});

test("a stalled service binding or asset read aborts and returns a secured 503", async (t) => {
  const { env } = environment();
  const deadlines: { controller: AbortController; ms: number }[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    const controller = new AbortController();
    deadlines.push({ controller, ms });
    return controller.signal;
  });
  const stalled = (request: Request) =>
    new Promise<Response>((_, reject) => {
      request.signal.addEventListener("abort", () => reject(request.signal.reason), { once: true });
    });
  env.CLIENT_PORTAL.fetch = stalled;
  env.ASSETS.fetch = stalled;
  const id = "00000000-0000-4000-8000-0000000000d1";
  for (const [path, method, timeoutMs] of [
    ["/sign-in", "GET", 15_000],
    ["/css/portal.css", "GET", 15_000],
    [`/files/${id}`, "GET", 180_000],
    [`/deals/${id}/website`, "GET", 15_000],
    [`/deals/${id}/website/documents/plan.pdf`, "GET", 180_000],
    [`/deals/${id}/requests/${id}/upload`, "POST", 180_000],
  ] as const) {
    const pending = handleDoctorcreRequest(request(path, { method }), env);
    const deadline = deadlines.pop();
    assert.ok(deadline);
    assert.equal(deadline.ms, timeoutMs);
    deadline.controller.abort(new DOMException("Timed out", "TimeoutError"));
    const response = await pending;
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await response.json(), { error: "portal_unavailable" });
  }
});

test("verification retry refreshes the nonce and keeps the typed email after a script failure or expiry", async (t) => {
  const { env } = environment();
  const browser = { headers: { accept: "text/html" } };
  const response = await handleDoctorcreRequest(request("/sign-in", browser), env);
  const { window } = new JSDOM(await response.text(), { url: `${portal}/sign-in` });
  const challenges: TurnstileOptions[] = [];
  const signInDeadline = new AbortController();
  const originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => (ms === 15_000 ? signInDeadline.signal : originalTimeout(ms)));
  for (const [name, value] of Object.entries({
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    HTMLFormElement: window.HTMLFormElement,
    HTMLInputElement: window.HTMLInputElement,
    FormData: window.FormData,
    location: window.location,
    matchMedia: () => ({ matches: false }),
    fetch: async (_url: string, init: RequestInit) => {
      if (init.method === "POST") {
        assert.equal(init.signal, signInDeadline.signal);
        return new Promise<Response>((_, reject) => {
          signInDeadline.signal.addEventListener("abort", () => reject(signInDeadline.signal.reason), { once: true });
        });
      }
      assert.ok(init.signal instanceof AbortSignal);
      return Response.json({ nonce: "fresh-nonce" });
    },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.after(() => window.close());
  const address = window.document.querySelector<HTMLInputElement>("#portal-email");
  const retry = window.document.querySelector<HTMLElement>("#portal-retry");
  const submit = window.document.querySelector<HTMLButtonElement>('button[type="submit"]');
  const retryButton = retry?.querySelector("button");
  assert.ok(address && retry && submit && retryButton);
  address.value = "contact@example.test";

  await import("../src/ui/client-portal/sign-in.ts");
  const script = window.document.querySelector('script[src^="https://challenges.cloudflare.com/"]');
  assert.ok(script);
  script.dispatchEvent(new window.Event("error"));
  await new Promise(setImmediate);
  assert.equal(retry.hidden, false);
  assert.equal(submit.disabled, true);

  window.turnstile = {
    remove() {},
    render(_target: HTMLElement, options: TurnstileOptions) {
      challenges.push(options);
      return "widget";
    },
  };
  retryButton.click();
  await new Promise(setImmediate);
  const [challengeOptions] = challenges;
  assert.ok(challengeOptions);
  assert.equal(challengeOptions.action, "portal_magic_link");
  assert.equal(challengeOptions.cData, "fresh-nonce");
  assert.equal(address.value, "contact@example.test");
  challengeOptions.callback();
  assert.equal(submit.disabled, false);
  submit.click();
  signInDeadline.abort(new DOMException("Timed out", "TimeoutError"));
  await new Promise(setImmediate);
  assert.equal(retry.hidden, false);
  assert.equal(address.value, "contact@example.test");
  challengeOptions["expired-callback"]();
  assert.equal(submit.disabled, true);
  assert.equal(retry.hidden, false);
  assert.equal(address.value, "contact@example.test");
});

test("the partner Deals document permits a top-level form to the exact portal origin", async () => {
  const { env, calls } = environment();
  env.CLIENT_PORTAL_ORIGIN = "https://portal.doctorcre.com";
  const response = await handleDoctorcreRequest(request("/deals", { method: "HEAD" }, partner), env);
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-security-policy") ?? "",
    /form-action 'self' https:\/\/portal\.doctorcre\.com;/,
  );
  assert.equal(response.headers.get("referrer-policy"), "strict-origin");
  assert.equal(calls.portal.length, 0);
});

for (const preview of [false, true]) {
  const path = preview ? "/preview" : "/";
  test(`a malformed viewer at ${path} shows an unavailable page in the requested scope`, async () => {
    const { env } = environment();
    const deal = { id: "00000000-0000-4000-8000-0000000000d1", name: "Example clinic" };
    const viewer = { name: "Example Contact", preview, app_origin: preview ? partner : null, deals: [deal] };
    for (const invalid of [
      { ...viewer, deals: {} },
      undefined,
      { ...viewer, preview: undefined },
      { ...viewer, preview: String(preview) },
      { ...viewer, preview: !preview },
      { ...viewer, name: null },
      { ...viewer, app_origin: 1 },
      { ...viewer, deals: [deal, null] },
      { ...viewer, deals: [{ ...deal, id: "invalid" }] },
      { ...viewer, deals: [{ id: deal.id }] },
      { ...viewer, deals: [{ ...deal, has_website: "false" }] },
    ]) {
      env.CLIENT_PORTAL.fetch = async () => Response.json({ viewer: invalid });
      const response = await handleDoctorcreRequest(request(path, { headers: { accept: "text/html" } }), env);
      assert.equal(response.status, 503, JSON.stringify({ viewer: invalid }));
      const html = await response.text();
      assert.match(html, /This page isn’t available/);
      assert.ok(html.includes(`href="${path}">Portal home`));
      assert.doesNotMatch(html, /Waiting on an update|Example Contact|Deal sections|Partner Preview/);
    }
    env.CLIENT_PORTAL.fetch = async () =>
      Response.json({ deal, composer: { csrf: "proof", idempotency_key: deal.id } });
    const messages = `${preview ? "/preview" : ""}/deals/${deal.id}/messages`;
    const response = await handleDoctorcreRequest(request(messages, { headers: { accept: "text/html" } }), env);
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /<textarea|data-portal-message/);
  });
}

test("deal navigation works from the single-deal landing and stays in the selected scope on every page", async () => {
  const { env } = environment();
  // PostgreSQL identifiers on imported deals need not have RFC version or variant bits.
  const id = "00000000-0000-c000-d000-0000000000d1";
  const deal = { id, name: "Example <Clinic>", has_website: true };
  const sections = ["", "/documents", "/properties", "/tours", "/website", "/messages"];
  for (const preview of [true, false]) {
    const prefix = preview ? "/preview" : "";
    const base = `${prefix}/deals/${id}`;
    for (const suffix of [null, ...sections]) {
      env.CLIENT_PORTAL.fetch = async () =>
        Response.json({
          viewer: { name: "Example", preview, app_origin: preview ? partner : null, deals: [deal] },
          deal: !suffix || suffix === "/messages" ? deal : id,
          preview,
          writable: !preview,
          csrf: preview ? null : "proof",
          deal_id: id,
          release_id: id,
          properties: [],
          documents: [],
          requests: [],
          tours: [],
          messages: [],
        });
      const response = await handleDoctorcreRequest(
        request(suffix === null ? prefix || "/" : base + suffix, { headers: { accept: "text/html" } }),
        env,
      );
      const { window } = new JSDOM(await response.text());
      try {
        const { document } = window;
        const nav = document.querySelector('nav[aria-label="Deal sections"]');
        assert.ok(nav, suffix ?? "landing");
        for (const target of sections) assert.ok(nav.querySelector(`a[href="${base}${target}"]`), target);
        const newTabs = [...document.querySelectorAll('a[target="_blank"]')];
        const websiteLinks = [...document.querySelectorAll(`a[href="${base}/website"]`)];
        assert.deepEqual(newTabs, websiteLinks);
        assert.equal(websiteLinks.length, suffix ? 1 : 2);
        for (const link of websiteLinks) assert.equal(link.getAttribute("rel"), "noopener");
        assert.equal(nav.querySelector('[aria-current="page"]')?.getAttribute("href"), base + (suffix ?? ""));
        assert.equal(document.querySelectorAll("h1").length, 1);
        assert.doesNotMatch(document.querySelector("h1")?.textContent ?? "", /isn’t available/);
        assert.equal(document.querySelectorAll(".portal-preview-banner").length, Number(preview));
        assert.equal(document.querySelectorAll("clinic").length, 0);
        if (preview) assert.equal(document.querySelectorAll('[href^="/deals"], [action^="/deals"]').length, 0);
      } finally {
        window.close();
      }
    }
  }
});

test("an expired preview shows a way back without entering a client session", async () => {
  const { env } = environment();
  env.CLIENT_PORTAL.fetch = async () => Response.json({ error: "link_expired" }, { status: 410 });
  const response = await handleDoctorcreRequest(
    request("/preview/exchange", { method: "POST", headers: { accept: "text/html" } }),
    env,
  );
  const html = await response.text();
  assert.equal(response.status, 410);
  assert.match(html, /Open a new preview from the deal/);
  assert.doesNotMatch(html, /link_expired|href="\/"|href="\/sign-in"/);
});
