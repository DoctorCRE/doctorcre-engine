/// <reference types="node" />
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import {
  type FailureSession,
  installBrowserFailureListeners,
  reportAppFailure,
  reportBoundaryFailure,
} from "./failure-report.ts";

type Sent = { path: string; init: RequestInit | undefined; options: unknown };

const SECRETS = /Synthetic Client|555-0100|private@example\.test|00000000-0000-4000-8000-000000000001|token|secret/;

function fakeSession(overrides: Partial<FailureSession> = {}) {
  const sent: Sent[] = [];
  const session: FailureSession = {
    revoked: false,
    readOnly: false,
    verify: () => Promise.resolve({ actor: { slug: "joe" }, csrf_token: "fixture-csrf" }),
    fetch(path, init, options) {
      sent.push({ path, init, options });
      return Promise.resolve(new Response(null, { status: 204 }));
    },
    ...overrides,
  };
  return { session, sent };
}

function setup(
  t: TestContext,
  session: FailureSession | null,
  url = "https://app.example.test/deals/00000000-0000-4000-8000-000000000001?token=secret#secret",
) {
  const { window } = new JSDOM("<main></main>", { url });
  t.after(() => window.close());
  const warn = t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  window.performance.getEntriesByType = () => [];
  installBrowserFailureListeners(window, () => session);
  return { window, warn };
}

const bodies = (sent: Sent[]): unknown[] => sent.map(({ init }) => JSON.parse(String(init?.body)));

test("a section crash sends only its safe fields to the Engine", async (t) => {
  const { session, sent } = fakeSession();
  setup(t, session);

  reportBoundaryFailure("date-reminder-settings", new TypeError("Synthetic Client 555-0100"), "/settings/x?token=1");
  await setImmediate();

  const [request] = sent;
  assert.equal(request?.path, "/api/engine/browser-failures");
  assert.equal(request?.init?.method, "POST");
  assert.equal(request?.init?.keepalive, true);
  assert.deepEqual(request?.init?.headers, { "content-type": "application/json" });
  assert.deepEqual(request?.options, { waitForBudget: false, recheckForbidden: true });
  reportBoundaryFailure("Deal plan for Synthetic Client", new RangeError("secret"));
  await setImmediate();

  assert.deepEqual(bodies(sent), [
    { kind: "boundary", name: "TypeError", area: "date-reminder-settings", route: "/settings" },
    { kind: "boundary", name: "RangeError", route: "/deals" },
  ]);
});

test("an app failure sends its operation as a bounded slug and its status", async (t) => {
  const { session, sent } = fakeSession();
  setup(t, session);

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
  const { session, sent } = fakeSession();
  setup(t, session);

  reportAppFailure("Could not load deals.", new DOMException("stop", "AbortError"));
  reportAppFailure("Could not load deals.", Object.assign(new Error("x"), { status: 401 }));
  reportAppFailure("Could not load deals.", Object.assign(new Error("x"), { status: 403 }));
  await setImmediate();

  assert.equal(sent.length, 0);
});

test("uncaught errors and rejections send their safe name and top-level route only", async (t) => {
  const { session, sent } = fakeSession();
  const { window } = setup(t, session);
  installBrowserFailureListeners(window, () => session);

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
  const { session, sent } = fakeSession();
  const { window } = setup(t, session);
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
  const { session, sent } = fakeSession(overrides);
  setup(t, session);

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
  const { session, sent } = fakeSession();
  const lazy: FailureSession = {
    ...session,
    get readOnly() {
      return readOnly;
    },
    verify: () => {
      readOnly = true;
      return session.verify();
    },
    fetch: session.fetch,
  };
  setup(t, lazy);

  reportBoundaryFailure("deals", new Error("secret"));
  await setImmediate();

  assert.equal(sent.length, 0);
});

test("repeats within a minute are sent once and a page sends at most ten reports", async (t) => {
  const { session, sent } = fakeSession();
  setup(t, session);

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
  let attempts = 0;
  const { session } = fakeSession({
    fetch() {
      attempts++;
      return Promise.reject(new TypeError("network down"));
    },
  });
  const { warn } = setup(t, session);

  assert.doesNotThrow(() => reportAppFailure("Could not save the deal plan.", new TypeError("secret")));
  await setImmediate();
  await setImmediate();

  assert.equal(attempts, 1);
  assert.equal(warn.mock.callCount(), 1);
});

test("a session check that throws is swallowed", async (t) => {
  const { session, sent } = fakeSession({
    verify() {
      throw new Error("Sign in to continue");
    },
  });
  const { warn } = setup(t, session);

  assert.doesNotThrow(() => reportBoundaryFailure("deals", new Error("secret")));
  await setImmediate();

  assert.equal(sent.length, 0);
  assert.equal(warn.mock.callCount(), 1);
});
