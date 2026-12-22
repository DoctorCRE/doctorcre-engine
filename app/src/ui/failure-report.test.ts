/// <reference types="node" />
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { installBrowserFailureListeners, reportAppFailure, reportBoundaryFailure } from "./failure-report.ts";
import { browserFailureDelivery, type FailureSession } from "./js/browser-failure-delivery.ts";
import { createSessionBoundary } from "./js/private-session.ts";

type Sent = { path: string; init: RequestInit };
type Network = (path: string, init?: RequestInit) => Promise<Response>;

const SECRETS = /Synthetic Client|555-0100|private@example\.test|00000000-0000-4000-8000-000000000001|token|secret/;

function fakeSession(overrides: Partial<FailureSession> = {}): FailureSession {
  return {
    revoked: false,
    readOnly: false,
    verify: () => Promise.resolve({ csrf_token: "fixture-csrf" }),
    ...overrides,
  };
}

function setup(
  t: TestContext,
  session: FailureSession | null,
  {
    url = "https://app.example.test/deals/00000000-0000-4000-8000-000000000001?token=secret#secret",
    network = () => Promise.resolve(new Response(null, { status: 204 })),
  }: { url?: string; network?: Network } = {},
) {
  const { window } = new JSDOM("<main></main>", { url });
  t.after(() => {
    window.close();
    Reflect.deleteProperty(globalThis, "doctorcreBrowserFailureReporter");
  });
  const warn = t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  window.performance.getEntriesByType = () => [];
  const sent: Sent[] = [];
  const browser = {
    fetch(path: string, init: RequestInit) {
      sent.push({ path, init });
      return network(path, init);
    },
  };
  installBrowserFailureListeners(
    window,
    browserFailureDelivery(browser, () => session),
  );
  return { window, warn, sent };
}

const bodies = (sent: Sent[]): unknown[] => sent.map(({ init }) => JSON.parse(String(init.body)));

test("a section crash sends only its safe fields to the Engine", async (t) => {
  const { sent } = setup(t, fakeSession());

  reportBoundaryFailure("date-reminder-settings", new TypeError("Synthetic Client 555-0100"), "/settings/x?token=1");
  await setImmediate();

  const [request] = sent;
  assert.equal(request?.path, "/api/engine/browser-failures");
  assert.equal(request?.init.method, "POST");
  assert.equal(request?.init.credentials, "same-origin");
  assert.equal(request?.init.cache, "no-store");
  assert.equal(request?.init.keepalive, true);
  assert.ok(request?.init.signal instanceof AbortSignal);
  assert.deepEqual(request?.init.headers, {
    "content-type": "application/json",
    "x-carr-csrf": "fixture-csrf",
    "x-requested-with": "XMLHttpRequest",
  });
  reportBoundaryFailure("Deal plan for Synthetic Client", new RangeError("secret"));
  await setImmediate();

  assert.deepEqual(bodies(sent), [
    { kind: "boundary", name: "TypeError", area: "date-reminder-settings", route: "/settings" },
    { kind: "boundary", name: "RangeError", route: "/deals" },
  ]);
});

test("an app failure sends its operation as a bounded slug and its status", async (t) => {
  const { sent } = setup(t, fakeSession());

  reportAppFailure("Could not save the deal plan.", Object.assign(new Error("private@example.test"), { status: 503 }));
  reportAppFailure(`Could not read ${"very ".repeat(30)}long things`, new RangeError("secret"));
  reportAppFailure("!!!", new SyntaxError("secret"));
  await setImmediate();

  assert.deepEqual(bodies(sent), [
    { kind: "app", name: "Error", area: "could-not-save-the-deal-plan", route: "/deals", status: 503 },
    {
      kind: "app",
      name: "RangeError",
      area: "could-not-read-very-very-very-very-very-very-very-very-very-very",
      route: "/deals",
    },
    { kind: "app", name: "SyntaxError", route: "/deals" },
  ]);
  assert.doesNotMatch(JSON.stringify(bodies(sent)), SECRETS);
});

test("aborted reads and refused sessions are not sent", async (t) => {
  const { sent } = setup(t, fakeSession());

  reportAppFailure("Could not load deals.", new DOMException("stop", "AbortError"));
  reportAppFailure("Could not load deals.", Object.assign(new Error("x"), { status: 401 }));
  reportAppFailure("Could not load deals.", Object.assign(new Error("x"), { status: 403 }));
  await setImmediate();

  assert.equal(sent.length, 0);
});

test("uncaught errors and rejections send their safe name and top-level route only", async (t) => {
  const session = fakeSession();
  const { window, sent } = setup(t, session);
  installBrowserFailureListeners(
    window,
    browserFailureDelivery(
      { fetch: () => Promise.reject(new Error("a second install must keep the first")) },
      () => session,
    ),
  );

  window.dispatchEvent(
    new window.ErrorEvent("error", {
      error: new TypeError("Synthetic Client 555-0100"),
      message: "Uncaught TypeError: Synthetic Client 555-0100",
      filename: "https://app.example.test/js/app.js?token=secret",
    }),
  );
  const rejection = new window.Event("unhandledrejection");
  Object.defineProperty(rejection, "reason", { value: "private@example.test" });
  window.dispatchEvent(rejection);
  await setImmediate();

  assert.deepEqual(bodies(sent), [
    { kind: "runtime", name: "TypeError", route: "/deals" },
    { kind: "runtime", name: "Error", route: "/deals" },
  ]);
  assert.doesNotMatch(JSON.stringify(bodies(sent)), SECRETS);
});

test("the page release is sent when the Worker stamped one", async (t) => {
  const { window, sent } = setup(t, fakeSession());
  const navigation = { serverTiming: [{ name: "version", description: "0f3c2a1e-release" }] };
  Object.defineProperty(window.performance, "getEntriesByType", { value: () => [navigation] });

  reportBoundaryFailure("knowledge", new Error("secret"));
  await setImmediate();

  navigation.serverTiming[0] = { name: "version", description: "release with spaces" };
  reportBoundaryFailure("knowledge", new TypeError("secret"));
  await setImmediate();

  assert.deepEqual(bodies(sent), [
    { kind: "boundary", name: "Error", area: "knowledge", route: "/deals", release: "0f3c2a1e-release" },
    { kind: "boundary", name: "TypeError", area: "knowledge", route: "/deals" },
  ]);
});

async function assertNothingSent(t: TestContext, overrides: Partial<FailureSession>) {
  const { sent } = setup(t, fakeSession(overrides));

  reportBoundaryFailure("deals", new Error("secret"));
  await setImmediate();

  assert.equal(sent.length, 0);
}

test("nothing is sent for a revoked session", (t) => assertNothingSent(t, { revoked: true }));

test("nothing is sent for a read-only verification session", (t) => assertNothingSent(t, { readOnly: true }));

test("nothing is sent outside a live partner session", async (t) => {
  const { warn } = setup(t, null);

  assert.doesNotThrow(() => reportBoundaryFailure("deals", new Error("secret")));
  await setImmediate();

  assert.equal(warn.mock.callCount(), 1);
});

test("a session that turns out read-only on verification sends nothing", async (t) => {
  let readOnly = false;
  const lazy: FailureSession = {
    revoked: false,
    get readOnly() {
      return readOnly;
    },
    verify: () => {
      readOnly = true;
      return Promise.resolve({ csrf_token: "fixture-csrf" });
    },
  };
  const { sent } = setup(t, lazy);

  reportBoundaryFailure("deals", new Error("secret"));
  await setImmediate();

  assert.equal(sent.length, 0);
});

test("repeats within a minute are sent once and a page sends at most ten reports", async (t) => {
  const { sent } = setup(t, fakeSession());

  reportBoundaryFailure("deals", new Error("secret"));
  reportBoundaryFailure("deals", new Error("other secret"));
  t.mock.timers.tick(59_999);
  reportBoundaryFailure("deals", new Error("secret"));
  await setImmediate();
  assert.equal(sent.length, 1);

  t.mock.timers.tick(1);
  reportBoundaryFailure("deals", new Error("secret"));
  await setImmediate();
  assert.equal(sent.length, 2);

  for (const area of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]) reportBoundaryFailure(area, new Error("x"));
  await setImmediate();
  assert.equal(sent.length, 10);
});

test("a failed delivery is swallowed without reporting itself", async (t) => {
  const { warn, sent } = setup(t, fakeSession(), { network: () => Promise.reject(new TypeError("network down")) });

  assert.doesNotThrow(() => reportAppFailure("Could not save the deal plan.", new TypeError("secret")));
  await setImmediate();
  await setImmediate();

  assert.equal(sent.length, 1);
  assert.equal(warn.mock.callCount(), 1);
});

test("a session check that throws is swallowed", async (t) => {
  const session = fakeSession({
    verify() {
      throw new Error("Sign in to continue");
    },
  });
  const { warn, sent } = setup(t, session);

  assert.doesNotThrow(() => reportBoundaryFailure("deals", new Error("secret")));
  await setImmediate();

  assert.equal(sent.length, 0);
  assert.equal(warn.mock.callCount(), 1);
});

test("record IDs never leave the page as a route or area", async (t) => {
  const { sent } = setup(t, fakeSession(), { url: "https://app.example.test/00000000-0000-4000-8000-000000000001/x" });

  reportBoundaryFailure("00000000-0000-4000-8000-000000000001", new TypeError("secret"));
  reportAppFailure("Could not load deal 00000000000040008000000000000001", new RangeError("secret"));
  reportBoundaryFailure("d-1a2b3c4d", new SyntaxError("secret"), "/d-1a2b3c4d");
  reportBoundaryFailure("deals", new URIError("secret"), "/1234567/notes");
  await setImmediate();

  assert.deepEqual(bodies(sent), [
    { kind: "boundary", name: "TypeError", route: "/" },
    { kind: "app", name: "RangeError", route: "/" },
    { kind: "boundary", name: "SyntaxError", route: "/" },
    { kind: "boundary", name: "URIError", area: "deals", route: "/" },
  ]);
});

test("a refused report never ends the partner's session, even when the session check is down", async (t) => {
  const checks = [
    Response.json({ actor: { slug: "joe" }, csrf_token: "fixture-csrf" }),
    new Response(null, { status: 503 }),
  ];
  const network: Network = (path) =>
    Promise.resolve(
      path === "/auth/session"
        ? (checks.shift() ?? new Response(null, { status: 503 }))
        : new Response(null, { status: 403 }),
    );
  const invalidated: string[] = [];
  const boundary = createSessionBoundary({
    fetchImpl: network,
    invalidate: (reason) => invalidated.push(reason),
    now: () => 0,
  });
  const { sent } = setup(t, boundary, { network });
  await boundary.verify();

  reportBoundaryFailure("deals", new TypeError("secret"));
  await setImmediate();

  assert.equal(boundary.revoked, false);
  assert.deepEqual(invalidated, []);
  assert.deepEqual(
    sent.map(({ path }) => path),
    ["/api/engine/browser-failures"],
  );
});
