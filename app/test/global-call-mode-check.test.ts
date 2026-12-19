import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

type CallMode = {
  open(options?: { session: string }): Promise<boolean>;
  checkEligibility(): Promise<boolean>;
  dispose(): void;
};
type ActivityClient = { createDealActivity(args: object): Promise<unknown> };
type LiveClientModule = {
  createLiveClient: (options: {
    fetchImpl(path: string, init: { method: string; body: string }): Promise<Response>;
  }) => ActivityClient;
};
function isLiveClientModule(value: unknown): value is LiveClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createLiveClient" in value &&
    typeof value.createLiveClient === "function"
  );
}
const liveClientModule: unknown = await import(import.meta.resolve("../src/ui/js/live-client.ts"));
if (!isLiveClientModule(liveClientModule)) throw new Error("Missing expected exports from ../src/ui/js/live-client.ts");
const { createLiveClient } = liveClientModule;

type CallModeModule = {
  createCallMode: (options: { root: Document; client(): ActivityClient; fetchImpl(): Promise<Response> }) => CallMode;
};
function isCallModeModule(value: unknown): value is CallModeModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createCallMode" in value &&
    typeof value.createCallMode === "function"
  );
}
const callModeModule: unknown = await import(import.meta.resolve("../src/ui/js/call-mode.ts"));
if (!isCallModeModule(callModeModule)) throw new Error("Missing expected exports from ../src/ui/js/call-mode.ts");
const { createCallMode } = callModeModule;

type GlobalCallModeModule = {
  mountGlobalCallMode: (root: Document) => Promise<CallMode>;
};
function isGlobalCallModeModule(value: unknown): value is GlobalCallModeModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "mountGlobalCallMode" in value &&
    typeof value.mountGlobalCallMode === "function"
  );
}
const globalCallModeModule: unknown = await import(import.meta.resolve("../src/ui/js/global-call-mode.ts"));
if (!isGlobalCallModeModule(globalCallModeModule))
  throw new Error("Missing expected exports from ../src/ui/js/global-call-mode.ts");
const { mountGlobalCallMode } = globalCallModeModule;

test("the save switch hides the weekly call and keeps the standalone start", async (t) => {
  const dom = new JSDOM(
    '<html data-deals-saves-from-engine><button id="callModeButton"></button><span id="callModeAvailability"></span><button id="callModeRetry"></button>',
  );
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  dom.window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).startsWith("http://127.0.0.1:4682/")) assert.ok(init?.signal instanceof AbortSignal);
    return Response.json(String(url).includes("/api/state") ? { state: "idle" } : { deals: [], threads: {} });
  });
  const call = await mountGlobalCallMode(dom.window.document);
  t.after(() => {
    call.dispose();
    dom.window.close();
  });
  assert.equal(await call.open({ session: "synthetic-review" }), true);
  assert.equal(
    required(dom.window.document.querySelector<HTMLButtonElement>('[data-call-mode-start="weekly_deal_call"]')).hidden,
    true,
  );
  assert.equal(
    required(dom.window.document.querySelector<HTMLButtonElement>('[data-call-mode-start="other_call"]')).hidden,
    false,
  );
});

for (const state of ["idle", "recording"])
  test(`session revocation retires a pending ${state} companion probe`, async (t) => {
    const dom = new JSDOM(
      '<button id="callModeButton"></button><p id="callModeAvailability"></p><button id="callModeRetry"></button>',
    );
    t.after(() => dom.window.close());
    let finish: ((response: Response) => void) | undefined;
    t.mock.method(
      globalThis,
      "fetch",
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const call = await mountGlobalCallMode(dom.window.document);
    const mounting = call.checkEligibility();
    dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
    dom.window.document.body.replaceChildren();
    required(finish)(new Response(JSON.stringify({ state }), { headers: { "content-type": "application/json" } }));
    await mounting;
    assert.equal(dom.window.document.body.childElementCount, 0);
    assert.equal(await call.checkEligibility(), false);
    assert.equal(await call.open(), false);
    assert.equal(dom.window.document.body.childElementCount, 0);
  });

for (const result of ["idle", "recording", "unavailable"]) {
  test(`session invalidation retires an explicit Call Mode probe returning ${result}`, async (t) => {
    const dom = new JSDOM(
      '<button id="callModeButton"></button><span id="callModeAvailability"></span><button id="callModeRetry"></button>',
    );
    t.after(() => dom.window.close());
    const { promise: response, resolve: release } = Promise.withResolvers<Response>();
    const fetch = t.mock.method(globalThis, "fetch", () => response);
    const call = await mountGlobalCallMode(dom.window.document);
    const pending = call.checkEligibility();
    dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
    dom.window.document.body.innerHTML = "<main>Session ended</main>";
    release(result === "unavailable" ? Response.error() : Response.json({ state: result }));
    await pending;
    assert.equal(dom.window.document.body.innerHTML, "<main>Session ended</main>");
    assert.equal(await call.checkEligibility(), false);
    assert.equal(await call.open(), false);
    assert.equal(fetch.mock.calls.length, 1, "a retired mount cannot contact the companion again");
  });
}

test("explicit disposal retires a pending Call Mode retry", async (t) => {
  const dom = new JSDOM(
    '<button id="callModeButton"></button><span id="callModeAvailability"></span><button id="callModeRetry"></button>',
  );
  t.after(() => dom.window.close());
  const { promise: response, resolve: release } = Promise.withResolvers<Response>();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ state: "idle" }));
  const call = await mountGlobalCallMode(dom.window.document);
  fetch.mock.mockImplementation(() => response);
  const retry = call.checkEligibility();
  call.dispose();
  dom.window.document.body.innerHTML = "<main>Session ended</main>";
  release(Response.json({ state: "recording" }));
  assert.equal(await retry, false);
  assert.equal(dom.window.document.body.innerHTML, "<main>Session ended</main>");
  assert.equal(await call.checkEligibility(), false);
  assert.equal(await call.open(), false);
  assert.equal(fetch.mock.calls.length, 1);
});

test("session invalidation cancels a pending Call Mode open before it starts a timer", async (t) => {
  const dom = new JSDOM(
    '<button id="callModeButton"></button><span id="callModeAvailability"></span><button id="callModeRetry"></button>',
  );
  t.after(() => dom.window.close());
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  const location = globalThis.location;
  Object.assign(globalThis, { location: new URL("https://app.doctorcre.com") });
  t.after(() => {
    if (location === undefined) Reflect.deleteProperty(globalThis, "location");
    else globalThis.location = location;
  });
  let reads = 0;
  const { promise: held, resolve: release } = Promise.withResolvers<Response>();
  const { promise: started, resolve: reached } = Promise.withResolvers<void>();
  const timers = t.mock.method(globalThis, "setInterval", () => 123);
  t.mock.method(globalThis, "clearInterval", () => {});
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    if (String(url).endsWith("/api/state")) {
      if (++reads === 2) {
        reached();
        return held;
      }
      return Response.json({ state: "idle" });
    }
    return Response.json({ status: "filed" });
  });
  const call = await mountGlobalCallMode(dom.window.document);
  t.after(() => call.dispose());
  const opening = call.open({ session: "synthetic-review" });
  await started;
  dom.window.dispatchEvent(new dom.window.Event("doctorcre-session-invalidated"));
  dom.window.document.body.innerHTML = "<main>Session ended</main>";
  release(Response.json({ state: "idle" }));
  assert.equal(await opening, false);
  assert.equal(timers.mock.calls.length, 0, "a retired open cannot start another timer");
  assert.equal(dom.window.document.body.innerHTML, "<main>Session ended</main>");
});

test("manual Call Mode validates, guards submission and refreshes only after a confirmed call", async (t) => {
  const deal = "11111111-1111-4111-8111-111111111111";
  const activity = "22222222-2222-4222-8222-222222222222";
  const dom = new JSDOM(await readFile(new URL("../index.html", import.meta.url), "utf8"), {
    url: `https://fixture.test/deals?deal=${deal}`,
  });
  const root = dom.window.document;
  required(root.querySelector<HTMLDialogElement>("#callModeDialog")).showModal = function () {
    this.open = true;
  };
  const refreshedDeals: unknown[] = [];
  let sessionReads = 0;
  root.addEventListener("doctorcre:deal-activity-saved", (event) => {
    if (!(event instanceof dom.window.CustomEvent)) throw new Error("Expected deal activity event");
    refreshedDeals.push(event.detail);
  });
  const requests: { path: string; method: string; body: ActivityBody }[] = [];
  const { promise: posting, resolve: arrived } = Promise.withResolvers<void>();
  const { promise: answer, resolve: acknowledge } = Promise.withResolvers<Response>();
  const client = createLiveClient({
    fetchImpl: async (path, init) => {
      if (path === "/auth/session") {
        sessionReads++;
        return Response.json({ actor: { slug: "joe" }, csrf_token: "fixture-csrf" });
      }
      requests.push({ path, method: init.method, body: activityRequest(init.body) });
      arrived();
      return answer;
    },
  });
  const call = createCallMode({ root, client: () => client, fetchImpl: async () => Response.json({ state: "idle" }) });
  t.after(() => {
    acknowledge(Response.error());
    call.dispose();
    dom.window.close();
  });
  await call.open();
  const form = root.querySelector("#callModeDialog form");
  assert.ok(form, "a selected deal offers a manual activity form");
  const submit = () => form.dispatchEvent(new dom.window.Event("submit", { cancelable: true }));
  const summary = required(form.querySelector("textarea"));
  const button = required(form.querySelector<HTMLButtonElement>('button[type="submit"]'));
  const status = required(form.querySelector('[role="status"]'));
  summary.value = "   ";
  submit();
  assert.match(required(status.textContent), /enter a summary/i);
  const initialRequests: unknown = requests;
  assert.deepEqual(initialRequests, []);

  summary.value = "  Discussed the example lease.  ";
  submit();
  submit();
  await posting;
  assert.equal(button.disabled, true);
  assert.deepEqual(refreshedDeals, []);
  dom.reconfigure({ url: "https://fixture.test/deals?deal=33333333-3333-4333-8333-333333333333" });
  await call.open();
  dom.reconfigure({ url: `https://fixture.test/deals?deal=${deal}` });
  await call.open();
  const reopened = required(root.querySelector("#callModeDialog form"));
  assert.equal(required(reopened.querySelector("textarea")).value, summary.value);
  assert.equal(required(reopened.querySelector<HTMLButtonElement>('button[type="submit"]')).disabled, true);
  acknowledge(Response.json({ activity_id: activity }, { status: 201 }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 1);
  const { path, method, body: activityBody } = required(requests[0]);
  const { idempotency_key, ...body } = activityBody;
  assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
  assert.equal(path, "/api/engine/activities");
  assert.equal(method, "POST");
  assert.deepEqual(body, { kind: "call", summary: "Discussed the example lease.", about: [{ deal_id: deal }] });
  assert.deepEqual(refreshedDeals, [deal]);
  assert.equal(summary.value, "");
  assert.match(required(status.textContent), /call saved/i);

  dom.reconfigure({ url: "https://fixture.test/deals" });
  summary.value = "This draft has no selected deal.";
  submit();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sessionReads, 1);
  await call.open();
  assert.equal(root.querySelector("#callModeDialog form"), null);
});

type ActivityBody = { idempotency_key: string; [key: string]: unknown };

function activityRequest(body: string): ActivityBody {
  const value: unknown = JSON.parse(body);
  if (
    typeof value !== "object" ||
    value === null ||
    !("idempotency_key" in value) ||
    typeof value.idempotency_key !== "string"
  ) {
    throw new Error("Expected activity request key");
  }
  return { ...value, idempotency_key: value.idempotency_key };
}

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
