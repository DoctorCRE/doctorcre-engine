import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { uiAssets } from "../scripts/ui-bundle.mjs";

const assets = await uiAssets((path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8"));
const workerAsset = assets.get("public-shell/sw.js");
assert.ok(workerAsset, "bundle emits the service worker");
const source = workerAsset.toString();
function worker({
  fetchResponse = async (_request: Request, _init: RequestInit) => new Response(null, { status: 204 }),
  timeout = AbortSignal.timeout,
  windows = ["https://app.example.test/"],
}: {
  fetchResponse?: (request: Request, init: RequestInit) => Promise<Response>;
  timeout?: (ms: number) => AbortSignal;
  windows?: string[];
} = {}) {
  const handlers = new Map<string, (event: object) => void>();
  const shown: { title: string; options: { body: string; data: { destination: string } } }[] = [];
  const opened: string[] = [],
    focused: string[] = [],
    deleted: string[] = [];
  const forwarded: Request[] = [];
  let unsubscribed = false;
  const context = {
    URL,
    Response,
    AbortSignal: { any: AbortSignal.any, timeout },
    fetch: async (request: Request, init: RequestInit) => {
      forwarded.push(request);
      return fetchResponse(request, init);
    },
    self: {
      location: { origin: "https://app.example.test" },
      addEventListener: (name: string, handler: (event: object) => void) => handlers.set(name, handler),
      skipWaiting: async () => {},
      registration: {
        pushManager: {
          getSubscription: async () => ({
            unsubscribe: async () => {
              unsubscribed = true;
              return true;
            },
          }),
        },
        showNotification: async (title: string, options: { body: string; data: { destination: string } }) => {
          shown.push({ title, options });
        },
      },
      clients: {
        claim: async () => {},
        matchAll: async () =>
          windows.map((url) => ({
            url,
            focus: async () => {
              focused.push(url === "https://app.example.test/" ? "home" : url);
            },
          })),
        openWindow: async (url: string) => {
          opened.push(url);
        },
      },
    },
    caches: {
      match: async (request: Request) =>
        new URL(request.url).pathname === "/offline.html" ? new Response("Cached sample shell") : undefined,
      keys: async () => ["dealroom-shell-v7", "dealroom-shell-v8"],
      delete: async (name: string) => {
        deleted.push(name);
      },
      open: async () => ({ addAll: async () => {} }),
    },
  };
  vm.runInNewContext(source, context);
  async function event(name: string, data: object) {
    let pending: Promise<unknown> | undefined;
    const handler = handlers.get(name);
    assert.ok(handler);
    handler({
      ...data,
      respondWith: (p: Promise<Response>) => {
        pending = p;
      },
      waitUntil: (p: Promise<unknown>) => {
        pending = p;
      },
    });
    return await pending;
  }
  return { shown, opened, focused, deleted, event, forwarded, unsubscribed: () => unsubscribed };
}
test("push shows only generic text and click opens the exact same-origin card", async () => {
  const w = worker();
  await w.event("push", {
    data: {
      json: () => ({
        schema_version: "web-push.v1",
        target_ref: "al1_exact-card",
        title: "private title",
        body: "private body",
      }),
    },
  });
  assert.equal(w.shown[0]?.title, "DoctorCRE");
  assert.equal(w.shown[0]?.options.body, "Open DoctorCRE to review.");
  await w.event("notificationclick", { notification: { close() {}, data: w.shown[0]?.options.data } });
  assert.deepEqual(w.opened, ["https://app.example.test/a/al1_exact-card"]);
  assert.deepEqual(w.focused, []);
});
test("malformed push and forged notification destination use the safe generic page", async () => {
  const w = worker();
  await w.event("push", {
    data: {
      json: () => {
        throw Error("bad");
      },
    },
  });
  assert.equal(w.shown.length, 1);
  await w.event("notificationclick", {
    notification: { close() {}, data: { destination: "https://foreign.example/private" } },
  });
  assert.deepEqual([w.opened, w.focused], [[], ["home"]], "the generic notice focuses the open Home");
});
test("an Ask Doc answer notice opens its chat, or focuses the window already showing it", async () => {
  const chat = "00000000-0000-4000-8000-000000000101";
  const notice = { close() {}, data: { destination: `/doc-chats?chat=${chat}` } };
  const closed = worker();
  await closed.event("notificationclick", { notification: notice });
  assert.deepEqual(closed.opened, [`https://app.example.test/doc-chats?chat=${chat}`]);
  const open = `https://app.example.test/doc-chats?mode=live&chat=${chat}`;
  const shown = worker({ windows: ["https://app.example.test/", open] });
  await shown.event("notificationclick", { notification: notice });
  assert.deepEqual(shown.focused, [open]);
  assert.deepEqual(shown.opened, []);
  const forged = worker();
  await forged.event("notificationclick", {
    notification: { close() {}, data: { destination: `/doc-chats?chat=${chat}&next=https://foreign.example` } },
  });
  assert.deepEqual([forged.opened, forged.focused], [[], ["home"]], "the generic notice focuses the open Home");
});
test("worker update retires the previous shell cache and session invalidation clears caches", async () => {
  const w = worker();
  await w.event("install", {});
  await w.event("activate", {});
  assert.deepEqual(w.deleted, ["dealroom-shell-v7"]);
  await w.event("message", { data: { type: "doctorcre-session-revoked" } });
  assert.deepEqual(w.deleted, ["dealroom-shell-v7", "dealroom-shell-v7", "dealroom-shell-v8"]);
  assert.equal(w.unsubscribed(), true);
});

test("the service worker sends old share submissions and unknown POSTs to the network", async () => {
  const w = worker();
  for (const path of ["/share-target", "/unknown"]) {
    const request = new Request("https://app.example.test" + path, { method: "POST", body: "synthetic" });
    const response = await w.event("fetch", { request });
    assert.ok(response instanceof Response);
    assert.equal(response.status, 204);
    assert.equal(w.forwarded.at(-1), request);
  }
});

test("MS-4 portal notifications show the fixed upload and message wording", async () => {
  const w = worker();
  for (const portal_notice of ["upload", "message"]) {
    await w.event("push", { data: { json: () => ({ schema_version: "web-push.v1", portal_notice }) } });
  }
  assert.deepEqual(
    w.shown.map(({ options }) => options.body),
    ["A client uploaded a requested file", "New client portal message"],
  );
});

test("a marketing inquiry notice shows fixed wording and opens only Leads", async () => {
  for (const payload of [
    { schema_version: "web-push.v1", notice: "marketing_inquiry" },
    {
      schema_version: "web-push.v1",
      notice: "marketing_inquiry",
      target_ref: "al1_forged",
      destination: "/a/al1_forged",
    },
  ]) {
    const w = worker();
    await w.event("push", { data: { json: () => payload } });
    assert.equal(w.shown[0]?.title, "DoctorCRE");
    assert.equal(w.shown[0]?.options.body, "New marketing inquiry");
    await w.event("notificationclick", { notification: { close() {}, data: w.shown[0]?.options.data } });
    assert.deepEqual(w.opened, ["https://app.example.test/leads"]);
  }
  const forged = worker();
  await forged.event("notificationclick", { notification: { close() {}, data: { destination: "/leads?next=x" } } });
  assert.deepEqual([forged.opened, forged.focused], [[], ["home"]], "the generic notice focuses the open Home");
});

test("an unknown notice stays generic", async () => {
  const w = worker();
  await w.event("push", { data: { json: () => ({ schema_version: "web-push.v1", notice: "sample_unknown" }) } });
  assert.equal(w.shown[0]?.options.body, "Open DoctorCRE to review.");
  await w.event("notificationclick", { notification: { close() {}, data: w.shown[0]?.options.data } });
  assert.deepEqual([w.opened, w.focused], [[], ["home"]], "the generic notice focuses the open Home");
});

test("the worker cancels stalled network requests and uses the existing offline responses", async () => {
  for (const path of ["/api/example", "/offline.html"]) {
    const client = new AbortController();
    const deadline = new AbortController();
    const timeouts: number[] = [];
    let upstream: AbortSignal | null | undefined;
    const w = worker({
      timeout(ms) {
        timeouts.push(ms);
        return deadline.signal;
      },
      async fetchResponse(_request, { signal }) {
        upstream = signal;
        assert.ok(signal);
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        );
      },
    });
    const request = new Request("https://app.example.test" + path, { signal: client.signal });
    const pending = w.event("fetch", { request });
    const shell = path === "/offline.html";
    assert.deepEqual(timeouts, [shell ? 10_000 : 60_000]);
    assert.equal(upstream?.aborted, false);
    if (shell) deadline.abort();
    else client.abort();
    const result = await pending;
    assert.ok(result instanceof Response);
    assert.equal(upstream?.aborted, true);
    assert.equal(result.status, shell ? 200 : 503);
    if (shell) assert.equal(await result.text(), "Cached sample shell");
    else assert.equal(result.headers.get("cache-control"), "no-store");
  }
});
