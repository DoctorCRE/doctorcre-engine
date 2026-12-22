/// <reference types="node" />
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { installBrowserFailureListeners, reportAppFailure, reportBoundaryFailure } from "./failure-report.ts";

async function loadTsxModule<T>(relativePath: string): Promise<T> {
  const compiled = await build({
    entryPoints: [new URL(relativePath, import.meta.url).pathname],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
    packages: "external",
    jsx: "automatic",
    logLevel: "silent",
  });
  const output = compiled.outputFiles[0];
  assert.ok(output);
  const moduleBag: { exports: unknown } = { exports: {} };
  new Function("require", "module", "exports", output.text)(
    createRequire(import.meta.url),
    moduleBag,
    moduleBag.exports,
  );
  // esbuild compiled the module whose exports this test loads.
  return moduleBag.exports as T;
}

function BrokenChild({ message }: { message: string }): ReactNode {
  throw new TypeError(message);
}

function CustomNamedCrash(): ReactNode {
  const error = new Error("secret body");
  error.name = "LeakyRecordError_ClientXYZ";
  throw error;
}

function Switchable({ fail }: { fail: boolean }): ReactNode {
  if (fail) throw new RangeError("secret deal detail");
  return createElement("p", { id: "ok" }, "Recovered");
}

function setupDom(t: TestContext, url = "https://example.test/deals?deal=00000000-0000-4000-8000-000000000001#secret") {
  const { window } = new JSDOM("<main></main>", { url });
  const globals = {
    window,
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const prior = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  const originalError = console.error;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  // Suppress React's expected error-boundary stderr noise while still letting assertions run.
  console.error = () => {};
  const roots: Array<{ unmount(): void }> = [];
  t.after(async () => {
    await roots.reduce(async (previous, root) => {
      await previous;
      await act(() => root.unmount());
    }, Promise.resolve());
    console.warn = originalWarn;
    console.error = originalError;
    window.close();
    for (const [key, descriptor] of prior) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const host = window.document.querySelector("main");
  assert.ok(host);
  return {
    window,
    document: window.document,
    host,
    warnings,
    track<R extends { unmount(): void }>(root: R): R {
      roots.push(root);
      return root;
    },
  };
}

test("PartnerErrorBoundary renders healthy children without extra wrapper elements", async (t) => {
  const { host, warnings, track } = setupDom(t);
  const { PartnerErrorBoundary } = await loadTsxModule<typeof import("./error-boundary.tsx")>("./error-boundary.tsx");
  const root = track(createRoot(host));

  await act(() => {
    root.render(
      createElement(PartnerErrorBoundary, { area: "deals" }, createElement("div", { id: "healthy" }, "Ready")),
    );
  });

  assert.equal(host.children.length, 1);
  assert.equal(host.firstElementChild?.id, "healthy");
  assert.equal(host.firstElementChild?.textContent, "Ready");
  assert.equal(warnings.length, 0);
});

test("PartnerErrorBoundary catches a throwing child, renders recovery UI, and reports only sanitized metadata", async (t) => {
  const { host, document, warnings, track } = setupDom(
    t,
    "https://example.test/doc-chats/private-id-123?client=SensitiveName#fragment",
  );
  const { PartnerErrorBoundary } = await loadTsxModule<typeof import("./error-boundary.tsx")>("./error-boundary.tsx");
  const root = track(createRoot(host));

  const secretMessage = "Failed for Synthetic Client 555-0199 sensitive@example.test";
  let reloaded = 0;
  await act(() => {
    root.render(
      createElement(
        PartnerErrorBoundary,
        {
          area: "ask-doc",
          onReload: () => {
            reloaded += 1;
          },
        },
        createElement(BrokenChild, { message: secretMessage }),
      ),
    );
  });

  const alert = document.querySelector('[role="alert"]');
  assert.ok(alert, "renders accessible alert recovery panel");
  assert.match(alert.textContent ?? "", /Something went wrong loading this section\./);

  const button = alert.querySelector("button");
  assert.ok(button, "renders Reload button");
  assert.equal(button.textContent, "Reload");
  await act(() => {
    button.click();
  });
  assert.equal(reloaded, 1);

  assert.equal(warnings.length, 1);
  const serialized = JSON.stringify(warnings[0]);
  assert.doesNotMatch(
    serialized,
    /Synthetic Client|555-0199|sensitive@example\.test|private-id-123|SensitiveName|fragment/,
  );
  assert.deepEqual(warnings[0], [
    "Partner UI section failed to render.",
    { area: "ask-doc", name: "TypeError", route: "/doc-chats" },
  ]);
});

test("PartnerErrorBoundary collapses unknown error names to generic Error", async (t) => {
  const { host, warnings, track } = setupDom(t, "https://example.test/deals");
  const { PartnerErrorBoundary } = await loadTsxModule<typeof import("./error-boundary.tsx")>("./error-boundary.tsx");
  const root = track(createRoot(host));

  await act(() => {
    root.render(createElement(PartnerErrorBoundary, { area: "deal-plan" }, createElement(CustomNamedCrash)));
  });

  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0], [
    "Partner UI section failed to render.",
    { area: "deal-plan", name: "Error", route: "/deals" },
  ]);
});

test("reportBoundaryFailure sanitizes unusual route paths and omits route when absent", (t) => {
  const { warnings } = setupDom(t);
  reportBoundaryFailure("home", new SyntaxError("secret"), "/");
  reportBoundaryFailure("deals", new Error("secret"), "/bad%20path/123");
  reportBoundaryFailure("leads", new Error("secret"));
  reportBoundaryFailure("calls", new Error("secret"), `/${"a".repeat(41)}/123`);

  assert.deepEqual(warnings, [
    ["Partner UI section failed to render.", { area: "home", name: "SyntaxError", route: "/" }],
    ["Partner UI section failed to render.", { area: "deals", name: "Error", route: "/" }],
    ["Partner UI section failed to render.", { area: "leads", name: "Error" }],
    ["Partner UI section failed to render.", { area: "calls", name: "Error", route: "/" }],
  ]);
});

test("createBoundedRoot catches render errors and recovers when element key changes", async (t) => {
  const { host, document, warnings, track } = setupDom(t, "https://example.test/calendar");
  const { createBoundedRoot } = await loadTsxModule<typeof import("./error-boundary.tsx")>("./error-boundary.tsx");
  const root = track(createBoundedRoot(host, "calendar"));

  await act(() => {
    root.render(createElement(Switchable, { key: "first", fail: true }));
  });
  assert.ok(document.querySelector('[role="alert"]'));
  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0], [
    "Partner UI section failed to render.",
    { area: "calendar", name: "RangeError", route: "/calendar" },
  ]);

  await act(() => {
    root.render(createElement(Switchable, { key: "second", fail: false }));
  });
  assert.equal(document.querySelector('[role="alert"]') === null, true);
  assert.equal(document.querySelector("#ok")?.textContent, "Recovered");
});

test("doc-chat render context helpers safely handle malformed draftRequest and emailQuoteAsk payloads without throwing", async (t) => {
  const { warnings } = setupDom(t, "https://example.test/doc-chats");
  const docChat = await loadTsxModule<typeof import("./doc-chat.tsx")>("./doc-chat.tsx");

  const validDraftId = "00000000-0000-4000-8000-000000000010";
  const validDraft = docChat.safeDraftRequestContext(
    {
      kind: "reply_draft",
      id: validDraftId,
      version: 2,
      activity_id: "00000000-0000-4000-8000-000000000011",
      mailbox_user_id: "00000000-0000-4000-8000-000000000012",
    },
    "Could not read reply draft context in Ask Doc.",
  );
  assert.deepEqual(validDraft, { value: { kind: "reply_draft", id: validDraftId, version: 2 } });

  const malformedDraft = docChat.safeDraftRequestContext(
    {
      kind: "reply_draft",
      id: "not-a-guid-SensitiveClientName",
      version: 0,
      secret_note: "Confidential 555-0142",
    },
    "Could not read reply draft context in Ask Doc.",
  );
  assert.equal(malformedDraft.value, undefined);
  assert.ok("failure" in malformedDraft);
  reportAppFailure(malformedDraft.failure.operation, malformedDraft.failure.error);

  const validEmailId = "00000000-0000-4000-8000-000000000020";
  const validQuote = docChat.safeEmailQuoteAskContext(
    {
      kind: "email",
      id: validEmailId.toUpperCase(),
      quote: "Rent starts in Q2.",
    },
    "Could not read quoted email context in Ask Doc.",
  );
  assert.deepEqual(validQuote, {
    value: { kind: "email", id: validEmailId, quote: "Rent starts in Q2." },
  });

  const malformedQuote = docChat.safeEmailQuoteAskContext(
    {
      kind: "email",
      id: validEmailId,
      quote: "   \0 Sensitive Client Quote 555-0188",
      unexpected_field: "private@example.test",
    },
    "Could not read quoted email context in Ask Doc.",
  );
  assert.equal(malformedQuote.value, undefined);
  assert.ok("failure" in malformedQuote);
  reportAppFailure(malformedQuote.failure.operation, malformedQuote.failure.error);

  assert.equal(warnings.length, 2);
  assert.deepEqual(warnings[0], ["Could not read reply draft context in Ask Doc.", { name: "ZodError" }]);
  assert.deepEqual(warnings[1], ["Could not read quoted email context in Ask Doc.", { name: "ZodError" }]);
  const serialized = JSON.stringify(warnings);
  assert.doesNotMatch(
    serialized,
    /SensitiveClientName|Confidential|555-0142|Sensitive Client Quote|555-0188|private@example\.test/,
  );
});

test("the Settings contract-date warnings section shows Reload and reports when its render crashes", async (t) => {
  const { host, document, warnings, window } = setupDom(t, "https://example.test/settings?token=secret");
  const reports: unknown[] = [];
  window.performance.getEntriesByType = () => [];
  // The page shell installs the reporter; the section below runs from its own esbuild bundle.
  installBrowserFailureListeners(
    Object.assign(window, {
      fetch(_path: string, init: RequestInit) {
        reports.push(JSON.parse(String(init.body)));
        return Promise.resolve(new Response(null, { status: 204 }));
      },
    }),
    () => ({ revoked: false, readOnly: false, verify: () => Promise.resolve({ csrf_token: "fixture-csrf" }) }),
  );
  t.after(() => Reflect.deleteProperty(globalThis, Symbol.for("doctorcre.browser-failure-reporter.v1")));
  const sessionEvents = new EventTarget();
  Object.defineProperty(globalThis, "addEventListener", {
    configurable: true,
    value: sessionEvents.addEventListener.bind(sessionEvents),
  });
  t.after(() => Reflect.deleteProperty(globalThis, "addEventListener"));
  const { mountDateReminderSettings } =
    await loadTsxModule<typeof import("./date-reminder-settings.tsx")>("./date-reminder-settings.tsx");
  const saved = {
    offsets: { option_notice: [30], lease_end: [90], loi_expiry: [7], other: [14] },
    delivery_time: "08:00",
    push_enabled: true,
    push_to_device: false,
    effective_from: null,
    base_version: 1,
  };
  const hostileName = {
    toString(): string {
      throw new RangeError("Synthetic Client 555-0100");
    },
  };

  let mounted: { dispose(): void } | undefined;
  await act(async () => {
    mounted = mountDateReminderSettings(host, {
      request: () => Promise.resolve(Response.json(saved)),
      // A name that fails to print forces a crash inside the section's render.
      partnerName: hostileName as unknown as string,
    });
  });
  await act(async () => {});

  const alert = document.querySelector('[role="alert"]');
  assert.ok(alert, "renders the shared recovery panel");
  assert.equal(alert.querySelector("button")?.textContent, "Reload");
  assert.deepEqual(warnings, [
    [
      "Partner UI section failed to render.",
      { area: "date-reminder-settings", name: "RangeError", route: "/settings" },
    ],
  ]);
  assert.deepEqual(reports, [
    { kind: "boundary", name: "RangeError", area: "date-reminder-settings", route: "/settings" },
  ]);
  await act(() => mounted?.dispose());
  assert.equal(host.childElementCount, 0);
});
