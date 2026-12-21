import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type SessionTransport = (path: string, init: RequestInit & { signal: AbortSignal }) => Response | Promise<Response>;
type SessionBoundary = {
  verify(options?: { fresh?: boolean }): Promise<unknown>;
  fetch(
    path: string,
    init?: RequestInit,
    options?: { boundRead?: boolean; recheckForbidden?: boolean },
  ): Promise<Response>;
  revoke(reason: string): void;
  readonly revoked: boolean;
  readonly readOnly: boolean;
};

type PrivateSession = {
  createSessionBoundary: (options: {
    fetchImpl: SessionTransport;
    invalidate(reason: string): void;
    now?: () => number;
    epoch?: () => string | null;
    anonymousDiagnostics?: boolean;
    pageSession?: Response | null;
  }) => SessionBoundary;
  takePageSession: (document: Document) => Response | null;
  sessionFetch: (path: string, init?: RequestInit) => Promise<Response>;
  SESSION_TRUST_MS: number;
};
function isPrivateSession(value: unknown): value is PrivateSession {
  return (
    typeof value === "object" &&
    value !== null &&
    "createSessionBoundary" in value &&
    typeof value.createSessionBoundary === "function" &&
    "sessionFetch" in value &&
    typeof value.sessionFetch === "function" &&
    "SESSION_TRUST_MS" in value &&
    typeof value.SESSION_TRUST_MS === "number" &&
    "takePageSession" in value &&
    typeof value.takePageSession === "function"
  );
}
const privateSession: unknown = await import(import.meta.resolve("../src/ui/js/private-session.ts"));
if (!isPrivateSession(privateSession)) throw new Error("Missing expected exports from ../src/ui/js/private-session.ts");
const { createSessionBoundary, sessionFetch, SESSION_TRUST_MS, takePageSession } = privateSession;
const session = (actor: string) => ({ actor: { slug: actor }, csrf_token: `synthetic-${actor}` });
test("session reads and guarded requests pass a deadline or the supplied cancellation to fetch", async (t) => {
  const timeout = new AbortController();
  const originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", (ms: number) => (ms === 30_000 ? timeout.signal : originalTimeout(ms)));
  const started = Promise.withResolvers<void>();
  const transport: SessionTransport = (path, { signal }) => {
    if (path === "/auth/session" && !signal.aborted) return Response.json(session("example"));
    started.resolve();
    return new Promise((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  const boundary = createSessionBoundary({
    fetchImpl: transport,
    invalidate: () => assert.fail("cancellation revoked the session"),
  });
  await boundary.verify();
  const guarded = boundary.fetch("/api/private");
  await started.promise;
  const deadline = new DOMException("Timed out", "TimeoutError");
  timeout.abort(deadline);
  await assert.rejects(guarded, (error) => error === deadline);

  const caller = AbortSignal.abort(new DOMException("Cancelled", "AbortError"));
  await assert.rejects(boundary.fetch("/auth/session", { signal: caller }), (error) => error === caller.reason);
  t.mock.method(globalThis, "fetch", transport);
  await assert.rejects(sessionFetch("/example"), (error) => error === deadline);
  await assert.rejects(sessionFetch("/example", { signal: caller }), (error) => error === caller.reason);
});
// Mirrors the old system: a POST whose CSRF token is not the cookie session's is refused.
const csrfServer =
  (identity: () => ReturnType<typeof session>, effect: (path: string, init: RequestInit) => Response) =>
  async (path: string, init: RequestInit = {}) => {
    if (path === "/auth/session") return Response.json(identity());
    const token = new Headers(init.headers).get("x-carr-csrf");
    if (token !== null && token !== identity().csrf_token)
      return Response.json({ error: "forbidden" }, { status: 403 });
    return effect(path, init);
  };
for (const change of ["switch-user", "renew-session"])
  test(`F01: ${change} clears the view and refuses an old editor's mutation before it takes effect`, async () => {
    let identity = session("joe"),
      visible = ["Joe private title"],
      sent = 0;
    const boundary = createSessionBoundary({
      invalidate() {
        visible = [];
      },
      fetchImpl: csrfServer(
        () => identity,
        () => {
          sent++;
          return Response.json({ private: "Joe content" });
        },
      ),
    });
    await boundary.fetch("/api/private");
    assert.equal(sent, 1);
    identity = change === "switch-user" ? session("dell") : { ...session("joe"), csrf_token: "synthetic-renewed" };
    await assert.rejects(boundary.fetch("/mcp", { method: "POST", body: "old editor intent" }), {
      code: "authentication_required",
    });
    assert.deepEqual(visible, []);
    assert.equal(sent, 1);
  });
test("F01: a newer denial aborts pending reads, and a transport ignoring abort cannot return its old private payload", async () => {
  let visible = ["Joe private title"],
    pending = Promise.withResolvers<Response>(),
    signal: AbortSignal | undefined;
  const boundary = createSessionBoundary({
    invalidate() {
      visible = [];
    },
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") return Response.json(session("joe"));
      if (path === "/denied") return new Response("{}", { status: 403 });
      signal = init.signal;
      return pending.promise;
    },
  });
  const old = boundary.fetch("/old");
  await new Promise((r) => setTimeout(r, 0));
  await assert.rejects(boundary.fetch("/denied"), { code: "authentication_required" });
  assert.equal(required(signal).aborted, true);
  assert.deepEqual(visible, []);
  pending.resolve(Response.json({ private: "Joe late content" }));
  await assert.rejects(old, { code: "authentication_required" });
});
test("F01: a POST after a cookie switch is refused before it takes effect, even inside the trust window", async () => {
  let identity = session("joe"),
    visible = ["Joe private title"];
  const boundary = createSessionBoundary({
    invalidate() {
      visible = [];
    },
    fetchImpl: csrfServer(
      () => identity,
      () => Response.json({ private: "Dell content" }),
    ),
  });
  await boundary.verify();
  identity = session("dell");
  await assert.rejects(boundary.fetch("/mcp", { method: "POST", body: "{}" }), { code: "authentication_required" });
  assert.deepEqual(visible, []);
});
test("repeated requests inside the trust window share one sign-in check, and the next window checks again", async () => {
  let clock = 0,
    checks = 0,
    sent = 0;
  const boundary = createSessionBoundary({
    invalidate() {},
    now: () => clock,
    fetchImpl: async (path) => {
      if (path === "/auth/session") {
        checks++;
        return Response.json(session("joe"));
      }
      sent++;
      return Response.json({ ok: true });
    },
  });
  await Promise.all([boundary.fetch("/a"), boundary.fetch("/b")]);
  for (clock = 1_000; clock < SESSION_TRUST_MS; clock += 30_000) await boundary.fetch("/poll");
  assert.equal(checks, 1);
  clock = SESSION_TRUST_MS;
  await boundary.fetch("/poll");
  assert.equal(checks, 2);
  assert.equal(sent, 2 + Math.ceil((SESSION_TRUST_MS - 1_000) / 30_000) + 1);
});
test("an epoch change discards a pending bound read without another verification", async () => {
  const reply = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const requests: string[] = [];
  let epoch = "original",
    clock = 0,
    reason: string | undefined,
    signal: AbortSignal | undefined;
  const boundary = createSessionBoundary({
    epoch: () => epoch,
    invalidate(value) {
      reason = value;
    },
    now: () => clock,
    fetchImpl(path, init) {
      requests.push(path);
      if (path === "/auth/session") return Response.json(session("joe"));
      signal = init.signal;
      started.resolve();
      return reply.promise;
    },
  });
  await boundary.verify();
  clock = SESSION_TRUST_MS + 1;
  const pending = boundary.fetch("/api/private", {}, { boundRead: true });
  await started.promise;
  epoch = "new account";
  reply.resolve(Response.json({ private: "old chat" }));
  await assert.rejects(pending, { code: "authentication_required" });
  assert.equal(reason, "session-changed");
  assert.equal(required(signal).aborted, true);
  assert.deepEqual(requests, ["/auth/session", "/api/private"]);
});
test("unreadable storage keeps the session while a readable epoch change still ends it", async () => {
  const reply = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  let epoch: string | null = "initial",
    reason: string | undefined;
  const boundary = createSessionBoundary({
    epoch: () => epoch,
    invalidate(value) {
      reason = value;
    },
    fetchImpl(path) {
      if (path === "/auth/session") return Response.json(session("joe"));
      if (path === "/api/draft") return Response.json({ saved: true });
      started.resolve();
      return reply.promise;
    },
  });
  await boundary.verify();
  const pending = boundary.fetch("/api/private");
  await started.promise;
  epoch = null;
  reply.resolve(Response.json({ private: "kept" }));
  assert.deepEqual(await (await pending).json(), { private: "kept" });
  assert.deepEqual(await (await boundary.fetch("/api/draft", { method: "POST" })).json(), { saved: true });
  assert.equal(boundary.revoked, false);

  epoch = "next-epoch";
  await assert.rejects(boundary.fetch("/api/private", {}, { boundRead: true }), { code: "authentication_required" });
  assert.equal(reason, "session-changed");
});
test("a cookie switch on a GET read is trusted inside the window and caught by the first request after it", async () => {
  let clock = 0,
    identity = session("joe"),
    reason = null,
    sent = 0;
  const boundary = createSessionBoundary({
    invalidate(why) {
      reason = why;
    },
    now: () => clock,
    fetchImpl: async (path) => {
      if (path === "/auth/session") return Response.json(identity);
      sent++;
      return Response.json({ ok: true });
    },
  });
  await boundary.fetch("/api/private");
  identity = session("dell");
  clock = SESSION_TRUST_MS - 1;
  await boundary.fetch("/api/private");
  assert.equal(reason, null);
  clock = SESSION_TRUST_MS;
  await assert.rejects(boundary.fetch("/api/private"), { code: "authentication_required" });
  assert.equal(reason, "session-changed");
  assert.equal(sent, 2);
});
test("an unauthorized answer inside the trust window ends the view and refuses later requests and checks", async () => {
  let checks = 0,
    reason = null,
    sent = 0,
    expired = false;
  const boundary = createSessionBoundary({
    invalidate(why) {
      reason = why;
    },
    fetchImpl: async (path) => {
      if (path === "/auth/session") {
        checks++;
        return Response.json(session("joe"));
      }
      sent++;
      return expired ? new Response("{}", { status: 401 }) : Response.json({ ok: true });
    },
  });
  await boundary.fetch("/api/private");
  expired = true;
  await assert.rejects(boundary.fetch("/api/private"), { code: "authentication_required" });
  assert.equal(reason, "denied");
  assert.equal(boundary.revoked, true);
  await assert.rejects(boundary.fetch("/api/private"), { code: "authentication_required" });
  await assert.rejects(boundary.verify(), { code: "authentication_required" });
  assert.equal(checks, 1);
  assert.equal(sent, 2);
});
test("a write reading the session inside the trust window gets a fresh check that catches a switch", async () => {
  let identity = session("joe"),
    reason = null,
    checks = 0;
  const boundary = createSessionBoundary({
    invalidate(why) {
      reason = why;
    },
    fetchImpl: async (path) => {
      if (path === "/auth/session") {
        checks++;
        return Response.json(identity);
      }
      return Response.json({ ok: true });
    },
  });
  const current: unknown = await (await boundary.fetch("/auth/session")).json();
  if (
    typeof current !== "object" ||
    current === null ||
    !("actor" in current) ||
    typeof current.actor !== "object" ||
    current.actor === null ||
    !("slug" in current.actor)
  ) {
    throw new Error("Expected the verified session actor");
  }
  assert.equal(current.actor.slug, "joe");
  identity = session("dell");
  await assert.rejects(boundary.fetch("/auth/session"), { code: "authentication_required" });
  assert.equal(reason, "session-changed");
  assert.equal(checks, 2);
});
test("after sign-out no later request or check reuses the trusted session", async () => {
  let reason = null,
    sent = 0;
  const boundary = createSessionBoundary({
    invalidate(why) {
      reason = why;
    },
    fetchImpl: async (path) => {
      if (path === "/auth/session") return Response.json(session("joe"));
      sent++;
      return Response.json({ ok: true });
    },
  });
  await boundary.fetch("/api/private");
  boundary.revoke("signed-out");
  assert.equal(reason, "signed-out");
  await assert.rejects(boundary.verify(), { code: "authentication_required" });
  await assert.rejects(boundary.fetch("/api/private"), { code: "authentication_required" });
  assert.equal(sent, 1);
});
test("F01: a same-session network outage does not revoke the view or misclassify it as sign-out", async () => {
  let invalidated = false;
  const boundary = createSessionBoundary({
    invalidate() {
      invalidated = true;
    },
    fetchImpl: async (path) => {
      if (path === "/auth/session") return Response.json(session("joe"));
      throw Error("offline");
    },
  });
  await assert.rejects(boundary.fetch("/api/private"), /offline/);
  assert.equal(invalidated, false);
});
for (const code of ["forbidden", "AUTHORIZATION_REFUSED", "AUTHENTICATION_REQUIRED"])
  test(`F01: explicit MCP ${code} revokes every view even with HTTP 200`, async () => {
    let invalidated = false;
    const boundary = createSessionBoundary({
      invalidate() {
        invalidated = true;
      },
      fetchImpl: async (path) =>
        path === "/auth/session"
          ? Response.json(session("joe"))
          : Response.json({
              result: { isError: true, content: [{ type: "text", text: JSON.stringify({ error: code }) }] },
            }),
    });
    await assert.rejects(boundary.fetch("/mcp"), { code: "authentication_required" });
    assert.equal(invalidated, true);
  });
test("public Status may start signed out, but loses the whole authenticated view after a verified session is denied", async () => {
  let signedIn = false,
    invalidated = false,
    clock = 0;
  const boundary = createSessionBoundary({
    anonymousDiagnostics: true,
    now: () => clock,
    invalidate() {
      invalidated = true;
    },
    fetchImpl: async () => (signedIn ? Response.json(session("joe")) : new Response("{}", { status: 401 })),
  });
  await assert.rejects(boundary.verify(), { code: "authentication_required" });
  assert.equal(invalidated, false);
  signedIn = true;
  await boundary.verify();
  signedIn = false;
  clock = SESSION_TRUST_MS;
  await assert.rejects(boundary.verify(), { code: "authentication_required" });
  assert.equal(invalidated, true);
});

test("F01: a retained operation cannot replace its original session token with the current one", async () => {
  let sent = 0;
  const boundary = createSessionBoundary({
    invalidate() {},
    fetchImpl: async (path) => {
      if (path === "/auth/session") return Response.json(session("dell"));
      sent++;
      return Response.json({ ok: true });
    },
  });
  await assert.rejects(boundary.fetch("/mcp", { method: "POST", headers: { "x-carr-csrf": "synthetic-joe" } }), {
    code: "authentication_required",
  });
  assert.equal(sent, 0);
});

test("recheckForbidden preserves 403 error payload when session stays valid and revokes when session ends", async () => {
  let invalidated = false;
  let activeSession: ReturnType<typeof session> | null = session("joe");
  const boundary = createSessionBoundary({
    invalidate() {
      invalidated = true;
    },
    fetchImpl: async (path) => {
      if (path === "/auth/session") {
        if (!activeSession) return new Response("{}", { status: 401 });
        return Response.json(activeSession);
      }
      return Response.json({ error: "AUTHORIZATION_REFUSED" }, { status: 403 });
    },
  });
  const refused = await boundary.fetch(
    "/api/engine/deals/x/documents/y/comments/z/edit",
    { method: "POST" },
    { recheckForbidden: true },
  );
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: "AUTHORIZATION_REFUSED" });
  assert.equal(invalidated, false);
  assert.equal(boundary.revoked, false);

  activeSession = null;
  await assert.rejects(
    boundary.fetch("/api/engine/deals/x/documents/y/comments/z/edit", { method: "POST" }, { recheckForbidden: true }),
    { code: "authentication_required" },
  );
  assert.equal(invalidated, true);
  assert.equal(boundary.revoked, true);
});

const pageWith = (script: string) =>
  new JSDOM(`<!doctype html><html data-partner-sign-in="engine"><head>${script}</head><body></body></html>`).window
    .document;
const embedded = (text: string) => `<script type="application/json" id="doctorcre-session">${text}</script>`;

test("a page's embedded session is read once and removed from the page", async () => {
  const verified = { ...session("joe"), read_only: true, note: "</script><!--" };
  const page = pageWith(embedded(JSON.stringify(verified).replaceAll("<", "\\u003c")));
  const response = required(takePageSession(page));
  assert.equal(page.getElementById("doctorcre-session"), null);
  assert.equal(response.headers.get("x-doctorcre-partner-sign-in"), "engine");
  assert.deepEqual(await response.json(), verified);
  assert.equal(takePageSession(page), null);
});

test("a missing or malformed embedded session yields nothing and still leaves the page", () => {
  for (const script of ["", embedded("{"), embedded('{"actor":{"slug":"joe"}}'), embedded("null")]) {
    const page = pageWith(script);
    assert.equal(takePageSession(page), null, script);
    assert.equal(page.getElementById("doctorcre-session"), null, script);
  }
});

test("boot uses the page session once and later checks read the server", async () => {
  const reads: string[] = [];
  let clock = 1_000;
  const boundary = createSessionBoundary({
    pageSession: Response.json(session("joe")),
    now: () => clock,
    fetchImpl: (path) => {
      reads.push(path);
      return Response.json(session("joe"));
    },
    invalidate: () => assert.fail("the page session revoked the view"),
  });
  assert.deepEqual(await boundary.verify({ fresh: true }), session("joe"));
  assert.deepEqual(await boundary.verify(), session("joe"));
  assert.deepEqual(reads, []);
  await boundary.verify({ fresh: true });
  assert.deepEqual(reads, ["/auth/session"]);
  clock += SESSION_TRUST_MS;
  await boundary.verify();
  assert.deepEqual(reads, ["/auth/session", "/auth/session"]);
});

test("a page session older than one trust window is ignored", async () => {
  const reads: string[] = [];
  const boundary = createSessionBoundary({
    pageSession: Response.json(session("joe")),
    now: () => SESSION_TRUST_MS,
    fetchImpl: (path) => {
      reads.push(path);
      return Response.json(session("dell"));
    },
    invalidate: () => assert.fail("a stale page session revoked the view"),
  });
  assert.deepEqual(await boundary.verify(), session("dell"));
  assert.deepEqual(reads, ["/auth/session"]);
});

test("readOnly reflects the verified session flag and clears once revoked", async () => {
  const writable = createSessionBoundary({
    fetchImpl: async () => Response.json(session("joe")),
    invalidate: () => assert.fail("writable verify revoked"),
  });
  assert.equal(writable.readOnly, false);
  await writable.verify();
  assert.equal(writable.readOnly, false);

  const readOnly = createSessionBoundary({
    fetchImpl: async () => Response.json({ ...session("joe"), read_only: true }),
    invalidate() {},
  });
  assert.equal(readOnly.readOnly, false);
  await readOnly.verify();
  assert.equal(readOnly.readOnly, true);
  readOnly.revoke("signed-out");
  assert.equal(readOnly.readOnly, false);
});

test("read-only session POST 403 re-verifies and preserves valid session, while revoked session or GET 403 revokes", async () => {
  let checks = 0;
  let invalidated = 0;
  let activeSession: Record<string, unknown> | null = { ...session("joe"), read_only: true };
  const boundary = createSessionBoundary({
    invalidate() {
      invalidated += 1;
    },
    fetchImpl: async (path) => {
      if (path === "/auth/session") {
        checks += 1;
        return activeSession ? Response.json(activeSession) : new Response("{}", { status: 401 });
      }
      return Response.json({ error: "read_only_session" }, { status: 403 });
    },
  });

  const refused = await boundary.fetch("/api/engine/records/deal/x/visits", { method: "POST" });
  assert.equal(refused.status, 403);
  assert.deepEqual(await refused.json(), { error: "read_only_session" });
  assert.equal(checks, 2);
  assert.equal(invalidated, 0);
  assert.equal(boundary.revoked, false);
  assert.equal(boundary.readOnly, true);

  activeSession = null;
  await assert.rejects(boundary.fetch("/api/engine/records/deal/x/visits", { method: "POST" }), {
    code: "authentication_required",
  });
  assert.equal(checks, 3);
  assert.equal(invalidated, 1);
  assert.equal(boundary.revoked, true);
  assert.equal(boundary.readOnly, false);

  let getInvalidated = 0;
  const getBoundary = createSessionBoundary({
    invalidate() {
      getInvalidated += 1;
    },
    fetchImpl: async (path) =>
      path === "/auth/session"
        ? Response.json({ ...session("joe"), read_only: true })
        : Response.json({ error: "forbidden" }, { status: 403 }),
  });
  await assert.rejects(getBoundary.fetch("/api/engine/leads", { method: "GET" }), {
    code: "authentication_required",
  });
  assert.equal(getInvalidated, 1);
  assert.equal(getBoundary.revoked, true);
});
