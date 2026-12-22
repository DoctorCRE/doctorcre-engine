import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { uiAssets } from "../scripts/ui-bundle.ts";

const assets = await uiAssets((path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8"));
const workerAsset = assets.get("public-shell/sw.js");
assert.ok(workerAsset, "bundle emits the service worker");
const source = workerAsset.toString();
function worker({
  fetchResponse = async (_request: Request, _init: RequestInit) => new Response(null, { status: 204 }),
  timeout = AbortSignal.timeout,
  windows = ["https://app.example.test/"],
  cachedEntries = [["https://app.example.test/offline.html", new Response("Cached sample shell")]],
}: {
  fetchResponse?: (request: Request, init: RequestInit) => Promise<Response>;
  timeout?: (ms: number) => AbortSignal;
  windows?: string[];
  cachedEntries?: [string, Response][];
} = {}) {
  const handlers = new Map<string, (event: object) => void>();
  const shown: { title: string; options: { body: string; data: { destination: string } } }[] = [];
  const opened: string[] = [],
    focused: string[] = [],
    deleted: string[] = [];
  const forwarded: Request[] = [];
  const shellEntries = new Map<string, Response>(cachedEntries.map(([url, res]) => [url, res.clone()]));
  const cacheMatches: { url: string; ignoreSearch: boolean; cacheName?: string | undefined }[] = [];
  const cachePuts: string[] = [];
  const cacheDeletes: { url: string; ignoreSearch: boolean }[] = [];
  const openedCaches: string[] = [];
  let unsubscribed = false;
  const urlOf = (request: Request | string) => new URL(typeof request === "string" ? request : request.url);
  const matchInShell = (request: Request | string, options?: { ignoreSearch?: boolean; cacheName?: string }) => {
    const target = urlOf(request);
    const ignoreSearch = Boolean(options?.ignoreSearch);
    const cacheName = options?.cacheName;
    cacheMatches.push({ url: target.href, ignoreSearch, cacheName });
    if (cacheName && cacheName !== "dealroom-shell-v8") return undefined;
    if (!ignoreSearch) return shellEntries.get(target.href)?.clone();
    for (const [key, value] of shellEntries) {
      const candidate = new URL(key);
      if (candidate.origin === target.origin && candidate.pathname === target.pathname) return value.clone();
    }
    return undefined;
  };
  const shellCache = {
    addAll: async () => {},
    match: async (request: Request | string, options?: { ignoreSearch?: boolean }) => matchInShell(request, options),
    put: async (request: Request | string, response: Response) => {
      const href = urlOf(request).href;
      cachePuts.push(href);
      shellEntries.set(href, response.clone());
    },
    delete: async (request: Request | string, options?: { ignoreSearch?: boolean }) => {
      const target = urlOf(request);
      const ignoreSearch = Boolean(options?.ignoreSearch);
      cacheDeletes.push({ url: target.href, ignoreSearch });
      if (!ignoreSearch) return shellEntries.delete(target.href);
      let removed = false;
      for (const key of [...shellEntries.keys()]) {
        const candidate = new URL(key);
        if (candidate.origin === target.origin && candidate.pathname === target.pathname) {
          shellEntries.delete(key);
          removed = true;
        }
      }
      return removed;
    },
  };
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
      match: async (request: Request | string, options?: { ignoreSearch?: boolean; cacheName?: string }) =>
        matchInShell(request, options),
      keys: async () => ["dealroom-shell-v7", "dealroom-shell-v8"],
      delete: async (name: string) => {
        deleted.push(name);
      },
      open: async (name: string) => {
        openedCaches.push(name);
        return shellCache;
      },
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
  return {
    shown,
    opened,
    focused,
    deleted,
    event,
    forwarded,
    shellEntries,
    cacheMatches,
    cachePuts,
    cacheDeletes,
    openedCaches,
    unsubscribed: () => unsubscribed,
  };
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

const IMMUTABLE_HEADERS = { "cache-control": "public, max-age=31536000, immutable" };

test("cached immutable fingerprinted scripts, styles, and shared chunks return from SHELL_CACHE without network or cache writes", async () => {
  const paths = [
    "/js/app.js?v=0123456789abcdef",
    "/js/module.mjs?v=fedcba9876543210",
    "/css/theme.css?v=0011223344556677",
    "/js/ui-shared-ABC12345.generated.js",
  ];
  const cachedEntries: [string, Response][] = paths.map((path) => [
    `https://app.example.test${path}`,
    new Response(`cached:${path}`, { status: 200, headers: IMMUTABLE_HEADERS }),
  ]);
  const w = worker({
    cachedEntries,
    fetchResponse: async () => {
      throw new Error("unexpected network fetch for cached immutable asset");
    },
  });

  for (const path of paths) {
    const response = await w.event("fetch", { request: new Request(`https://app.example.test${path}`) });
    assert.ok(response instanceof Response);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), `cached:${path}`);
  }

  assert.equal(w.forwarded.length, 0);
  assert.equal(w.openedCaches.length, 0);
  assert.equal(w.cacheDeletes.length, 0);
  assert.equal(w.cachePuts.length, 0);
  assert.deepEqual(
    w.cacheMatches,
    paths.map((path) => ({
      url: `https://app.example.test${path}`,
      ignoreSearch: false,
      cacheName: "dealroom-shell-v8",
    })),
  );
});

test("new ?v= token fetches once with 10s timeout, evicts prior version, and reuses cache on repeat loads", async () => {
  const oldUrl = "https://app.example.test/js/app.js?v=1111111111111111";
  const newUrl = "https://app.example.test/js/app.js?v=2222222222222222";
  const timeouts: number[] = [];
  let online = true;
  const w = worker({
    cachedEntries: [[oldUrl, new Response("old-release", { status: 200, headers: IMMUTABLE_HEADERS })]],
    timeout(ms) {
      timeouts.push(ms);
      return AbortSignal.timeout(ms);
    },
    async fetchResponse(request) {
      if (!online) throw new Error("offline");
      assert.equal(request.url, newUrl);
      return new Response("new-release", { status: 200, headers: IMMUTABLE_HEADERS });
    },
  });

  const first = await w.event("fetch", { request: new Request(newUrl) });
  assert.ok(first instanceof Response);
  assert.equal(await first.text(), "new-release");
  assert.deepEqual(timeouts, [10_000]);
  assert.equal(w.forwarded.length, 1);
  assert.deepEqual(w.openedCaches, ["dealroom-shell-v8"]);
  assert.deepEqual(w.cacheDeletes, [{ url: newUrl, ignoreSearch: true }]);
  assert.deepEqual(w.cachePuts, [newUrl]);
  assert.equal(w.shellEntries.has(oldUrl), false);
  assert.equal(w.shellEntries.has(newUrl), true);

  const second = await w.event("fetch", { request: new Request(newUrl) });
  assert.ok(second instanceof Response);
  assert.equal(await second.text(), "new-release");
  assert.equal(w.forwarded.length, 1);
  assert.equal(w.openedCaches.length, 1);
  assert.equal(w.cacheDeletes.length, 1);
  assert.equal(w.cachePuts.length, 1);

  online = false;
  const staleOffline = await w.event("fetch", { request: new Request(oldUrl) });
  assert.ok(staleOffline instanceof Response);
  assert.equal(staleOffline.status, 503);
});

test("non-immutable or stale ?v= responses are not cached, do not clobber cached versions, and offline misses return 503", async () => {
  const cachedUrl = "https://app.example.test/js/app.js?v=aaaaaaaaaaaaaaaa";
  const cases = [
    {
      url: "https://app.example.test/js/app.js?v=bbbbbbbbbbbbbbbb",
      response: new Response("not found", { status: 404, headers: { "cache-control": "no-store" } }),
    },
    {
      url: "https://app.example.test/js/app.js?v=cccccccccccccccc",
      response: new Response("stale fallback", { status: 200, headers: { "cache-control": "no-cache" } }),
    },
    {
      url: "https://app.example.test/js/app.js?v=dddddddddddddddd",
      response: new Response("private", {
        status: 200,
        headers: { "cache-control": "private, max-age=31536000, immutable" },
      }),
    },
    {
      url: "https://app.example.test/js/app.js?v=eeeeeeeeeeeeeeee",
      response: new Response("no-store", { status: 200, headers: { "cache-control": "no-store, immutable" } }),
    },
  ];

  const byUrl = new Map(cases.map((entry) => [entry.url, entry.response]));
  let online = true;
  const w = worker({
    cachedEntries: [[cachedUrl, new Response("good-cached", { status: 200, headers: IMMUTABLE_HEADERS })]],
    async fetchResponse(request) {
      if (!online) throw new Error("offline");
      const found = byUrl.get(request.url);
      assert.ok(found, `expected stub response for ${request.url}`);
      return found.clone();
    },
  });

  for (const entry of cases) {
    const res = await w.event("fetch", { request: new Request(entry.url) });
    assert.ok(res instanceof Response);
    assert.equal(res.status, entry.response.status);
    assert.equal(w.shellEntries.has(entry.url), false);
  }
  assert.equal(w.openedCaches.length, 0);
  assert.equal(w.cacheDeletes.length, 0);
  assert.equal(w.cachePuts.length, 0);
  assert.equal(w.forwarded.length, cases.length);

  const stillCached = await w.event("fetch", { request: new Request(cachedUrl) });
  assert.ok(stillCached instanceof Response);
  assert.equal(await stillCached.text(), "good-cached");
  assert.equal(w.forwarded.length, cases.length);

  online = false;
  const offlineMiss = await w.event("fetch", {
    request: new Request("https://app.example.test/js/app.js?v=ffffffffffffffff"),
  });
  assert.ok(offlineMiss instanceof Response);
  assert.equal(offlineMiss.status, 503);
});

test("non-immutable cached entry for a fingerprinted URL is not served as a cache hit, and hashed chunks with query strings stay network-first", async () => {
  const fingerprintedUrl = "https://app.example.test/js/app.js?v=1234567890abcdef";
  const hashedWithQuery = "https://app.example.test/js/ui-shared-ABC12345.generated.js?extra=1";
  let online = true;
  const w = worker({
    cachedEntries: [
      [
        fingerprintedUrl,
        new Response("non-immutable-cached", { status: 200, headers: { "cache-control": "no-cache" } }),
      ],
      [hashedWithQuery, new Response("cached-with-query", { status: 200, headers: IMMUTABLE_HEADERS })],
    ],
    async fetchResponse(request) {
      if (!online) throw new Error("offline");
      return new Response(`fresh:${new URL(request.url).pathname}`, { status: 200, headers: IMMUTABLE_HEADERS });
    },
  });

  online = false;
  const offlineFallback = await w.event("fetch", { request: new Request(fingerprintedUrl) });
  assert.ok(offlineFallback instanceof Response);
  assert.equal(offlineFallback.status, 200);
  assert.equal(await offlineFallback.text(), "non-immutable-cached");
  assert.deepEqual(w.cacheMatches.at(-1), {
    url: fingerprintedUrl,
    ignoreSearch: false,
    cacheName: "dealroom-shell-v8",
  });

  online = true;
  const first = await w.event("fetch", { request: new Request(fingerprintedUrl) });
  assert.ok(first instanceof Response);
  assert.equal(await first.text(), "fresh:/js/app.js");

  const second = await w.event("fetch", { request: new Request(hashedWithQuery) });
  assert.ok(second instanceof Response);
  assert.equal(await second.text(), "fresh:/js/ui-shared-ABC12345.generated.js");
  assert.equal(w.forwarded.length, 3);
});

test("unversioned shell assets stay network-first and fall back to cache offline", async () => {
  const paths = [
    "/offline.html",
    "/public-shell/session-ended.html?v=0123456789abcdef",
    "/js/example.js",
    "/public-shell/shell.css",
    "/js/app.js?v=nothex",
  ];
  const cachedEntries: [string, Response][] = paths.map((path) => [
    `https://app.example.test${path}`,
    new Response(`cached:${path}`, { status: 200, headers: IMMUTABLE_HEADERS }),
  ]);
  let online = true;
  const w = worker({
    cachedEntries,
    async fetchResponse(request) {
      if (!online) throw new Error("offline");
      return new Response(`network:${new URL(request.url).pathname}`, {
        status: 200,
        headers: { "cache-control": "no-cache" },
      });
    },
  });

  for (const path of paths) {
    const res = await w.event("fetch", { request: new Request(`https://app.example.test${path}`) });
    assert.ok(res instanceof Response);
    assert.equal(await res.text(), `network:${new URL(`https://app.example.test${path}`).pathname}`);
  }
  assert.equal(w.forwarded.length, paths.length);

  online = false;
  for (const path of paths) {
    const res = await w.event("fetch", { request: new Request(`https://app.example.test${path}`) });
    assert.ok(res instanceof Response);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), `network:${new URL(`https://app.example.test${path}`).pathname}`);
  }
});

test("non-GET requests to fingerprinted assets stay network-only and never consult CacheStorage", async () => {
  const url = "https://app.example.test/js/app.js?v=0123456789abcdef";
  const w = worker({
    cachedEntries: [[url, new Response("cached", { status: 200, headers: IMMUTABLE_HEADERS })]],
    async fetchResponse() {
      return new Response("post-ok", { status: 200 });
    },
  });

  const res = await w.event("fetch", { request: new Request(url, { method: "POST" }) });
  assert.ok(res instanceof Response);
  assert.equal(await res.text(), "post-ok");
  assert.equal(w.forwarded.length, 1);
  assert.equal(w.openedCaches.length, 0);
  assert.equal(w.cacheMatches.length, 0);
});
