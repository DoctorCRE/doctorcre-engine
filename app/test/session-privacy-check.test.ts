import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { ensureBrowserAssets } from "./browser-assets.ts";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type SavedView = { name: string; query: string; kinds: string[] };
type FetchEventStub = { request: Request; respondWith(value: Promise<Response>): void };

type SearchModel = {
  readSavedViews: (
    storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
    actor?: string,
  ) => readonly SavedView[];
  writeSavedViews: (
    storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
    views: readonly SavedView[],
    actor: string,
  ) => readonly SavedView[];
  SAVED_VIEWS_KEY: string;
};
function isSearchModel(value: unknown): value is SearchModel {
  return (
    typeof value === "object" &&
    value !== null &&
    "readSavedViews" in value &&
    typeof value.readSavedViews === "function" &&
    "writeSavedViews" in value &&
    typeof value.writeSavedViews === "function" &&
    "SAVED_VIEWS_KEY" in value &&
    typeof value.SAVED_VIEWS_KEY === "string"
  );
}
const searchModel: unknown = await import(import.meta.resolve("../src/ui/js/search-model.ts"));
if (!isSearchModel(searchModel)) throw new Error("Missing expected exports from ../src/ui/js/search-model.ts");
const { readSavedViews, writeSavedViews, SAVED_VIEWS_KEY } = searchModel;

type OfflineTourSession = {
  offlineTourSession: (window: JSDOM["window"]) => {
    save(binding: { scope: string; userRef: string; tourId: string }): void;
    read(tourId: string): unknown;
    revoke(): Promise<void>;
  };
};
function isOfflineTourSession(value: unknown): value is OfflineTourSession {
  return (
    typeof value === "object" &&
    value !== null &&
    "offlineTourSession" in value &&
    typeof value.offlineTourSession === "function"
  );
}
const tourSessionModule: unknown = await import(import.meta.resolve("../src/ui/js/offline-tour-session.ts"));
if (!isOfflineTourSession(tourSessionModule))
  throw new Error("Missing expected exports from ../src/ui/js/offline-tour-session.ts");
const { offlineTourSession } = tourSessionModule;

const storage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, String(v)),
    removeItem: (k: string) => values.delete(k),
    key: (i: number) => [...values.keys()][i],
    get length() {
      return values.size;
    },
  };
};
function tab(shared: ReturnType<typeof storage>) {
  const dom = new JSDOM("", { url: "https://app.doctorcre.com/tours/day.html" });
  Object.defineProperty(dom.window, "localStorage", { value: shared });
  return dom.window;
}

test("F07: user B cannot restore user A saved searches; legacy unscoped queries are discarded", () => {
  const store = storage();
  store.setItem(SAVED_VIEWS_KEY, JSON.stringify([{ name: "A private query", query: "A intention" }]));
  assert.deepEqual([...readSavedViews(store, "dell")], []);
  assert.equal(store.getItem(SAVED_VIEWS_KEY), null);
  writeSavedViews(store, [{ name: "A private query", query: "A intention", kinds: [] }], "joe");
  assert.deepEqual([...readSavedViews(store, "dell")], []);
  assert.deepEqual([...readSavedViews(store)], []);
  assert.equal(required(readSavedViews(store, "joe")[0]).query, "A intention");
});

test("F07: signing out in another tab invalidates an offline binding, including after offline reload", () => {
  const shared = storage(),
    a = tab(shared),
    b = tab(shared);
  const sessionA = offlineTourSession(a),
    sessionB = offlineTourSession(b);
  sessionA.save({ scope: "private-A", userRef: "joe", tourId: "tour-A" });
  sessionB.save({ scope: "private-A", userRef: "joe", tourId: "tour-A" });
  assert.ok(sessionB.read("tour-A"));
  void sessionA.revoke();
  assert.equal(sessionB.read("tour-A"), null);
  assert.equal(offlineTourSession(b).read("tour-A"), null);
  a.close();
  b.close();
});

test("an offline binding cannot be restored after browser storage fails", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const shared = storage();
  const win = tab(shared);
  t.after(() => win.close());
  const session = offlineTourSession(win);
  session.save({ scope: "sample-scope", userRef: "test-actor", tourId: "sample-tour" });
  assert.ok(session.read("sample-tour"));
  shared.getItem = () => {
    throw new win.DOMException("Blocked", "SecurityError");
  };
  assert.equal(session.read("sample-tour"), null);
  assert.equal(warn.mock.callCount(), 0);

  shared.getItem = () => {
    throw new Error("Synthetic private payload");
  };
  assert.equal(session.read("sample-tour"), null);
  assert.deepEqual(
    warn.mock.calls.map((call) => call.arguments),
    [["Could not read the offline tour session epoch."]],
  );
});

async function serviceWorker() {
  await ensureBrowserAssets();
  const handlers: Record<string, (event: FetchEventStub) => void> = {},
    stored = new Map([["/auth/session", new Response('{"actor":"previous"}')]]);
  let online = true;
  const cache = {
    addAll: async () => {},
    put: async (request: Request, response: Response) => stored.set(new URL(request.url).pathname, response),
    match: async (path: string) => stored.get(path),
  };
  const context = {
    URL,
    Response,
    AbortSignal,
    caches: {
      open: async () => cache,
      match: async (request: Request | string) =>
        stored.get(typeof request === "string" ? request : new URL(request.url).pathname),
      keys: async () => [],
      delete: async () => true,
    },
    fetch: async () => {
      if (!online) throw Error("offline");
      return new Response('{"actor":"A"}', { headers: { "cache-control": "no-store" } });
    },
    self: {
      location: { origin: "https://app.doctorcre.com" },
      addEventListener: (name: string, fn: (event: FetchEventStub) => void) => {
        handlers[name] = fn;
      },
      skipWaiting() {},
      clients: { claim: async () => {} },
    },
  };
  vm.runInNewContext(await readFile(new URL("../public-shell/sw.js", import.meta.url), "utf8"), context);
  return {
    stored,
    offline() {
      online = false;
    },
    async fetch(path: string) {
      let result: Promise<Response> | undefined;
      required(handlers.fetch)({
        request: new Request(`https://app.doctorcre.com${path}`),
        respondWith(value) {
          result = value;
        },
      });
      return required(result);
    },
  };
}

test("F08: authenticated auth responses bypass offline cache, even when an older cache contains them", async () => {
  const sw = await serviceWorker();
  sw.stored.clear();
  assert.equal((await sw.fetch("/auth/session")).status, 200);
  assert.equal(sw.stored.has("/auth/session"), false);
  sw.stored.set("/auth/session", new Response('{"actor":"previous"}'));
  sw.offline();
  assert.equal((await sw.fetch("/auth/session")).status, 503);
});

test("F08: successful no-store responses outside the static shell are never cached", async () => {
  const sw = await serviceWorker();
  await sw.fetch("/private-record");
  assert.equal(sw.stored.has("/private-record"), false);
  await sw.fetch("/js/ui-app-shell.generated.js");
  assert.equal(sw.stored.has("/js/ui-app-shell.generated.js"), false);
});
