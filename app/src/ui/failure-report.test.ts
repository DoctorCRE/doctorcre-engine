/// <reference types="node" />
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { parse } from "@babel/parser";
import { JSDOM } from "jsdom";
import { isBrowserFailureArea, isBrowserFailureRoute } from "../../../shared/browser-failure-wire.ts";
import { installBrowserFailureListeners, reportAppFailure, reportBoundaryFailure } from "./failure-report.ts";
import { browserFailureDelivery, type FailureSession } from "./js/browser-failure-delivery.ts";
import { createSessionBoundary, SESSION_TRUST_MS } from "./js/private-session.ts";
import { routeEntries } from "./js/routes.ts";

type Sent = { path: string; init: RequestInit };
type Network = (path: string, init?: RequestInit) => Promise<Response>;

const SECRETS = /Synthetic Client|555-0100|private@example\.test|00000000-0000-4000-8000-000000000001|token|secret/;

function fakeSession(overrides: Partial<FailureSession> = {}): FailureSession {
  return {
    revoked: false,
    readOnly: false,
    cachedCsrfToken: "fixture-csrf",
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

test("an app failure sends its recognized operation slug and 5xx status, and skips 4xx telemetry", async (t) => {
  const { warn, sent } = setup(t, fakeSession());

  reportAppFailure(
    "Could not refresh the deal plan after saving.",
    Object.assign(new Error("private@example.test"), { status: 503 }),
  );
  reportAppFailure("Could not check Outlook delivery.", Object.assign(new Error("upstream down"), { status: 502 }));
  reportAppFailure("Could not read Doc link status.", Object.assign(new Error("missing"), { status: 404 }));
  reportAppFailure("Could not save client requirements.", Object.assign(new Error("invalid"), { status: 400 }));
  reportAppFailure("Could not save the signed lease.", Object.assign(new Error("conflict"), { status: 409 }));
  reportAppFailure("Could not load the lease review.", Object.assign(new Error("unprocessable"), { status: 422 }));
  reportAppFailure("Could not load presentation brand.", new TypeError("network down"));
  reportAppFailure("!!!", new SyntaxError("secret"));
  await setImmediate();

  assert.equal(warn.mock.callCount(), 8);
  assert.deepEqual(bodies(sent), [
    {
      kind: "app",
      name: "Error",
      area: "could-not-refresh-the-deal-plan-after-saving",
      route: "/deals",
      status: 503,
    },
    { kind: "app", name: "Error", area: "could-not-check-outlook-delivery", route: "/deals", status: 502 },
    { kind: "app", name: "TypeError", area: "could-not-load-presentation-brand", route: "/deals" },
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

test("the page release is sent only when the Worker stamped recognized release metadata", async (t) => {
  const { window, sent } = setup(t, fakeSession());
  const navigation = { serverTiming: [{ name: "version", description: "production-0123456789ab" }] };
  Object.defineProperty(window.performance, "getEntriesByType", { value: () => [navigation] });

  reportBoundaryFailure("knowledge", new Error("secret"));
  navigation.serverTiming[0] = { name: "version", description: "0123456789abcdef0123456789abcdef01234567" };
  reportBoundaryFailure("home", new Error("secret"));
  navigation.serverTiming[0] = { name: "version", description: "01234567-89ab-4def-8123-456789abcdef" };
  reportBoundaryFailure("timeline", new Error("secret"));
  navigation.serverTiming[0] = { name: "version", description: "acme-clinic-lease" };
  reportBoundaryFailure("marketing", new TypeError("secret"));
  navigation.serverTiming[0] = { name: "version", description: "deal-d-1a2b3c" };
  reportBoundaryFailure("ask-doc", new RangeError("secret"));
  navigation.serverTiming[0] = { name: "version", description: "release with spaces" };
  reportBoundaryFailure("deal-plan", new URIError("secret"));
  await setImmediate();

  assert.deepEqual(bodies(sent), [
    { kind: "boundary", name: "Error", area: "knowledge", route: "/deals", release: "production-0123456789ab" },
    {
      kind: "boundary",
      name: "Error",
      area: "home",
      route: "/deals",
      release: "0123456789abcdef0123456789abcdef01234567",
    },
    {
      kind: "boundary",
      name: "Error",
      area: "timeline",
      route: "/deals",
      release: "01234567-89ab-4def-8123-456789abcdef",
    },
    { kind: "boundary", name: "TypeError", area: "marketing", route: "/deals" },
    { kind: "boundary", name: "RangeError", area: "ask-doc", route: "/deals" },
    { kind: "boundary", name: "URIError", area: "deal-plan", route: "/deals" },
  ]);
});

async function assertNothingSent(t: TestContext, overrides: Partial<FailureSession>) {
  const { sent } = setup(t, fakeSession(overrides));

  reportBoundaryFailure("deal-plan", new Error("secret"));
  await setImmediate();

  assert.equal(sent.length, 0);
}

test("nothing is sent for a revoked session", (t) => assertNothingSent(t, { revoked: true }));

test("nothing is sent for a read-only verification session", (t) => assertNothingSent(t, { readOnly: true }));

test("nothing is sent when the session has no cached CSRF token", (t) =>
  assertNothingSent(t, { cachedCsrfToken: null }));

test("nothing is sent outside a live partner session", async (t) => {
  const { warn } = setup(t, null);

  assert.doesNotThrow(() => reportBoundaryFailure("deal-plan", new Error("secret")));
  await setImmediate();

  assert.equal(warn.mock.callCount(), 1);
});

test("repeats within a minute are sent once and a page sends at most ten reports", async (t) => {
  const { sent } = setup(t, fakeSession());

  reportBoundaryFailure("deal-plan", new Error("secret"));
  reportBoundaryFailure("deal-plan", new Error("other secret"));
  t.mock.timers.tick(59_999);
  reportBoundaryFailure("deal-plan", new Error("secret"));
  await setImmediate();
  assert.equal(sent.length, 1);

  t.mock.timers.tick(1);
  reportBoundaryFailure("deal-plan", new Error("secret"));
  await setImmediate();
  assert.equal(sent.length, 2);

  for (const area of [
    "home",
    "knowledge",
    "timeline",
    "marketing",
    "action-link",
    "ask-doc",
    "call-review",
    "deal-tours",
    "deal-diagram",
    "deal-checklist",
  ]) {
    reportBoundaryFailure(area, new Error("x"));
  }
  await setImmediate();
  assert.equal(sent.length, 10);
});

test("a failed delivery is swallowed without reporting itself", async (t) => {
  const { warn, sent } = setup(t, fakeSession(), { network: () => Promise.reject(new TypeError("network down")) });

  assert.doesNotThrow(() => reportAppFailure("Could not refresh the deal plan after saving.", new TypeError("secret")));
  await setImmediate();
  await setImmediate();

  assert.equal(sent.length, 1);
  assert.equal(warn.mock.callCount(), 1);
});

test("record IDs and unknown routes or areas never leave the page", async (t) => {
  const { sent } = setup(t, fakeSession(), { url: "https://app.example.test/00000000-0000-4000-8000-000000000001/x" });

  reportBoundaryFailure("00000000-0000-4000-8000-000000000001", new TypeError("secret"));
  reportAppFailure("Could not load deal 00000000000040008000000000000001", new RangeError("secret"));
  reportAppFailure("Could not load d-1a2b3c details", new ReferenceError("secret"));
  reportBoundaryFailure("d-1a2b3c4d", new SyntaxError("secret"), "/d-1a2b3c4d");
  reportBoundaryFailure("deal-plan", new URIError("secret"), "/unknown-screen/notes");
  await setImmediate();

  assert.deepEqual(bodies(sent), [
    { kind: "boundary", name: "TypeError", route: "/" },
    { kind: "app", name: "RangeError", route: "/" },
    { kind: "app", name: "ReferenceError", route: "/" },
    { kind: "boundary", name: "SyntaxError", route: "/" },
    { kind: "boundary", name: "URIError", area: "deal-plan", route: "/" },
  ]);
});

test("telemetry after the trust window never fetches /auth/session or revokes the view when /auth/session returns 403", async (t) => {
  let clock = 0;
  let sessionChecks = 0;
  const network: Network = (path) => {
    if (path === "/auth/session") {
      sessionChecks += 1;
      return Promise.resolve(
        sessionChecks === 1
          ? Response.json({ actor: { slug: "joe" }, csrf_token: "fixture-csrf" })
          : new Response(null, { status: 403 }),
      );
    }
    return Promise.resolve(new Response(null, { status: 403 }));
  };
  const invalidated: string[] = [];
  const boundary = createSessionBoundary({
    fetchImpl: network,
    invalidate: (reason) => invalidated.push(reason),
    now: () => clock,
  });
  const { sent } = setup(t, boundary, { network });
  await boundary.verify();
  assert.equal(sessionChecks, 1);

  clock = SESSION_TRUST_MS + 1;
  reportBoundaryFailure("date-reminder-settings", new TypeError("secret"));
  await setImmediate();

  assert.equal(sessionChecks, 1);
  assert.equal(boundary.revoked, false);
  assert.deepEqual(invalidated, []);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.path, "/api/engine/browser-failures");
  assert.deepEqual(sent[0]?.init.headers, {
    "content-type": "application/json",
    "x-carr-csrf": "fixture-csrf",
    "x-requested-with": "XMLHttpRequest",
  });
});

test("telemetry on a cold unverified session skips delivery with zero network requests and never revokes", async (t) => {
  let sessionChecks = 0;
  const network: Network = (path) => {
    if (path === "/auth/session") sessionChecks += 1;
    return Promise.resolve(new Response(null, { status: 403 }));
  };
  const invalidated: string[] = [];
  const boundary = createSessionBoundary({
    fetchImpl: network,
    invalidate: (reason) => invalidated.push(reason),
    now: () => 0,
  });
  const { sent } = setup(t, boundary, { network });

  reportBoundaryFailure("date-reminder-settings", new TypeError("secret"));
  await setImmediate();

  assert.equal(sessionChecks, 0);
  assert.equal(boundary.revoked, false);
  assert.deepEqual(invalidated, []);
  assert.equal(sent.length, 0);
});

test("cachedCsrfToken returns null for unverified, read-only, and revoked boundaries without side effects", async () => {
  const readOnlyBoundary = createSessionBoundary({
    fetchImpl: () => Promise.resolve(Response.json({ actor: { slug: "joe" }, csrf_token: "ro-csrf", read_only: true })),
    invalidate: () => assert.fail("must not revoke"),
  });
  assert.equal(readOnlyBoundary.cachedCsrfToken, null);
  await readOnlyBoundary.verify();
  assert.equal(readOnlyBoundary.cachedCsrfToken, null);

  const writableBoundary = createSessionBoundary({
    fetchImpl: () => Promise.resolve(Response.json({ actor: { slug: "joe" }, csrf_token: "wr-csrf" })),
    invalidate: () => {},
  });
  assert.equal(writableBoundary.cachedCsrfToken, null);
  await writableBoundary.verify();
  assert.equal(writableBoundary.cachedCsrfToken, "wr-csrf");
  writableBoundary.revoke("signed-out");
  assert.equal(writableBoundary.cachedCsrfToken, null);
});

test("every real App failure area and route call site is in the canonical wire allowlist", () => {
  const srcDir = new URL("../", import.meta.url).pathname;
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return /\.(ts|tsx)$/.test(entry.name) && !/\.(test|browser)\.(ts|tsx)$/.test(entry.name) ? [full] : [];
    });
  const toSlug = (operation: string) =>
    operation
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 64)
      .replace(/^-+|-+$/g, "");
  const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";
  const stringValue = (node: unknown): string | null => {
    if (!isRecord(node) || typeof node.type !== "string") return null;
    if (node.type === "StringLiteral" && typeof node.value === "string") return node.value;
    if (
      node.type === "TemplateLiteral" &&
      Array.isArray(node.expressions) &&
      node.expressions.length === 0 &&
      Array.isArray(node.quasis)
    ) {
      const first: unknown = node.quasis[0];
      if (isRecord(first) && isRecord(first.value) && typeof first.value.cooked === "string") {
        return first.value.cooked;
      }
    }
    return null;
  };
  const visit = (node: unknown, fn: (n: Record<string, unknown>) => void): void => {
    if (!isRecord(node)) return;
    if (typeof node.type === "string") fn(node);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) for (const item of value) visit(item, fn);
      else if (isRecord(value) && "type" in value) visit(value, fn);
    }
  };

  const allowedDynamicWrappers = new Set([
    "ui/doc-chat.tsx:reportAppFailure",
    "ui/error-boundary.tsx:reportBoundaryFailure",
    "ui/error-boundary.tsx:PartnerErrorBoundary",
    "ui/failure-report.ts:reportAppFailure",
  ]);
  const missingAreas: string[] = [];
  const unexpectedDynamic: string[] = [];
  let checkedCalls = 0;

  for (const file of walk(srcDir)) {
    const relative = path.relative(srcDir, file).replaceAll(path.sep, "/");
    const ast = parse(readFileSync(file, "utf8"), { sourceType: "module", plugins: ["typescript", "jsx"] });
    visit(ast, (node) => {
      if (node.type === "CallExpression" && isRecord(node.callee)) {
        const { callee } = node;
        if (callee.type === "Identifier" && typeof callee.name === "string" && Array.isArray(node.arguments)) {
          const name = callee.name;
          const argIndex =
            name === "createBoundedRoot" ||
            name === "readAppResponseJson" ||
            name === "safeDraftRequestContext" ||
            name === "safeEmailQuoteAskContext"
              ? 1
              : name === "reportBoundaryFailure" || name === "reportAppFailure"
                ? 0
                : -1;
          if (argIndex >= 0 && node.arguments.length > argIndex) {
            const raw = stringValue(node.arguments[argIndex]);
            if (raw === null) {
              if (!allowedDynamicWrappers.has(`${relative}:${name}`)) {
                unexpectedDynamic.push(`${relative}:${name}`);
              }
            } else {
              checkedCalls += 1;
              const area = name === "createBoundedRoot" || name === "reportBoundaryFailure" ? raw : toSlug(raw);
              if (!isBrowserFailureArea(area)) missingAreas.push(`${relative}:${name} -> ${area}`);
            }
          }
        }
      }
      if (node.type === "JSXOpeningElement" && isRecord(node.name)) {
        const tag = node.name;
        if (tag.type === "JSXIdentifier" && tag.name === "PartnerErrorBoundary" && Array.isArray(node.attributes)) {
          const attr = node.attributes.find(
            (item) =>
              isRecord(item) && item.type === "JSXAttribute" && isRecord(item.name) && item.name.name === "area",
          );
          const raw = isRecord(attr) ? stringValue(attr.value) : null;
          if (raw === null) {
            if (!allowedDynamicWrappers.has(`${relative}:PartnerErrorBoundary`)) {
              unexpectedDynamic.push(`${relative}:PartnerErrorBoundary`);
            }
          } else {
            checkedCalls += 1;
            if (!isBrowserFailureArea(raw)) missingAreas.push(`${relative}:PartnerErrorBoundary -> ${raw}`);
          }
        }
      }
    });
  }

  assert.ok(checkedCalls > 150, `expected >150 failure call sites, checked ${checkedCalls}`);
  assert.deepEqual(unexpectedDynamic, []);
  assert.deepEqual(missingAreas, []);

  for (const [routePath] of routeEntries) {
    const first = routePath.split("/").filter(Boolean)[0];
    const topLevel = `/${first ?? ""}`;
    assert.equal(isBrowserFailureRoute(topLevel), true, `missing route ${topLevel}`);
  }
});
