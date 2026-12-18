import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Page, Request } from "playwright";
import { buildArtifact } from "../scripts/artifact.ts";
import { createQaServer } from "../scripts/qa-fixture-server.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium } from "./browser-harness.ts";

type OfflineTourSessionModule = {
  offlineTourSession(window: Window): {
    save(binding: { scope: string; userRef: string; tourId: string }): void;
    read(tourId: string): unknown;
  };
};
type DayStore = {
  putTour(scope: string, tour: { id: string; name: string }): Promise<unknown>;
  put(note: { scope: string; id: string; tour_id: string; audio: Blob }): Promise<unknown>;
};
type DayStoreModule = { createDayStore(indexedDB: IDBFactory): DayStore };
type PrivateSessionModule = {
  privateSession(): { verify(options: { fresh: boolean }): Promise<{ csrf_token: string }>; revoke(): void };
  sessionFetch(path: string, init: RequestInit): Promise<Response>;
};
type DraftRecord = { id: string };
declare const window: Window & typeof globalThis & { previousStore: DayStore };

const root = new URL("../", import.meta.url);
async function open(t: TestContext) {
  const outDir = await temporaryDirectory("session-lifecycle-");
  t.after(() => rm(outDir, { recursive: true, force: true }));
  await buildArtifact({ root: root.pathname, outDir, commit: "1".repeat(40) });
  const server = await (await createQaServer({ buildRoot: join(outDir, "site") })).start();
  t.after(() => server.close());
  const origin = server.origin;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage(),
    context = page.context(),
    errors: string[] = [];
  let actor: string | null = "joe",
    denied = false,
    writes = 0;
  const id = "11111111-1111-4111-8111-111111111111";
  const title = "Demo — Crestview";
  context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
  page.on("pageerror", (e) => errors.push(e.message));
  // The QA server's gate cannot see the browser-routed session below, so pages boot by reading that route.
  await context.route("**/*", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    const response = await route.fetch({ maxRedirects: 0 });
    return route.fulfill({
      response,
      body: (await response.text()).replace(
        /<script type="application\/json" id="doctorcre-session">[^<]*<\/script>/,
        "",
      ),
    });
  });
  await context.route("**/auth/signout", (route) => {
    actor = null;
    return route.fulfill({ status: 302, headers: { location: "/" } });
  });
  // This fixture exercises expiry and account changes in a previously opened tab.
  await context.route("**/auth/session", (route) =>
    route.fulfill({
      status: actor ? 200 : 401,
      json: actor ? { actor: { slug: actor }, csrf_token: `synthetic-${actor}` } : {},
    }),
  );
  await context.routeWebSocket("**/api/engine/live*", () => {});
  await context.route("**/api/engine/doc/**", (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") {
      writes++;
      return route.fulfill({ status: 403, json: { error: "forbidden" } });
    }
    if (url.searchParams.has("before") && denied) return route.fulfill({ status: 403, json: { error: "forbidden" } });
    return route.fulfill({
      json: { conversations: [{ id, title, created_at: "2026-01-01T00:00:00Z" }], next_before: id },
    });
  });
  await page.request.post(`${origin}/api/test/seed`, { data: { namespace: "session-test", reset: true } });
  const visit = async (p: Page) => {
    await p.goto(`${origin}/doc-chats?mode=live`);
    await p.getByRole("link", { name: title }).waitFor();
  };
  await visit(page);
  return {
    page,
    context,
    origin,
    visit,
    errors,
    get writes() {
      return writes;
    },
    get actor() {
      return actor;
    },
    switchActor() {
      actor = "dell";
    },
    deny() {
      denied = true;
    },
  };
}
async function seedPrivate(page: Page) {
  await page.evaluate(async () => {
    localStorage.setItem(
      "doctorcre.saved-views.v1:joe",
      JSON.stringify([{ name: "Joe private query", query: "Joe private intention" }]),
    );
    sessionStorage.setItem("doctorcre-tour-pending-v1", "Joe private editor");
    const { offlineTourSession }: OfflineTourSessionModule = await import(
      String("/js/ui-offline-tour-session.generated.js")
    );
    offlineTourSession(window).save({ scope: "Joe-scope", userRef: "joe", tourId: "Joe-tour" });
    const { createDayStore }: DayStoreModule = await import(String("/js/ui-tour-day-store.generated.js"));
    window.previousStore = createDayStore(indexedDB);
    await window.previousStore.putTour("Joe-scope", { id: "Joe-tour", name: "Joe private tour" });
    await window.previousStore.put({
      scope: "Joe-scope",
      id: "note-A",
      tour_id: "Joe-tour",
      audio: new Blob(["private audio"]),
    });
    await (await caches.open("old-private-cache")).put("/auth/session", new Response("Joe private session"));
  });
}
async function assertPreviousSessionRetired(page: Page) {
  const state = await page.evaluate(async () => {
    const { offlineTourSession }: OfflineTourSessionModule = await import(
      String("/js/ui-offline-tour-session.generated.js")
    );
    const records = await new Promise<DraftRecord[]>((resolve, reject) => {
      const req = indexedDB.open("doctorcre-tour-day-drafts-v1", 1);
      req.onerror = reject;
      req.onsuccess = () => {
        const db = req.result,
          tx = db.transaction(["notes", "tours"], "readonly"),
          values: DraftRecord[] = [];
        for (const name of ["notes", "tours"]) {
          const r = tx.objectStore(name).getAll();
          r.onsuccess = () => values.push(...r.result);
        }
        tx.oncomplete = () => {
          db.close();
          resolve(values);
        };
      };
    });
    return {
      text: document.body.textContent,
      saved: localStorage.getItem("doctorcre.saved-views.v1:joe"),
      pending: sessionStorage.getItem("doctorcre-tour-pending-v1"),
      binding: offlineTourSession(window).read("Joe-tour"),
      caches: await caches.keys(),
      records,
    };
  });
  assert.doesNotMatch(state.text, /Joe private|Demo — Crestview/);
  assert.equal(state.saved, null);
  assert.equal(state.pending, "Joe private editor");
  assert.equal(state.binding, null);
  assert.deepEqual(state.caches, []);
  assert.deepEqual(
    state.records.map((record) => record.id),
    ["note-A"],
  );
}
test("S1 browser: sign-out retires both tabs and offline access while retaining saved Tours work", async (t) => {
  const app = await open(t);
  await seedPrivate(app.page);
  const other = await app.context.newPage();
  await app.visit(other);
  await seedPrivate(other);
  await app.page.locator("#selfAvatar").click();
  await app.page.getByText("Sign out", { exact: true }).click();
  await Promise.all([
    app.page.waitForURL("**/public-shell/session-ended.html"),
    other.waitForURL("**/public-shell/session-ended.html"),
  ]);
  await assertPreviousSessionRetired(app.page);
  await assertPreviousSessionRetired(other);
  await app.context.setOffline(true);
  const restored = await other.evaluate(async () => {
    const { offlineTourSession }: OfflineTourSessionModule = await import(
      String("/js/ui-offline-tour-session.generated.js")
    );
    return offlineTourSession(window).read("Joe-tour");
  });
  assert.equal(restored, null);
  assert.deepEqual(app.errors, []);
});
test("S1 browser: account switch with an old editor prevents its write and retires previous-session access", async (t) => {
  const app = await open(t);
  await seedPrivate(app.page);
  app.switchActor();
  await app.page.evaluate(() => {
    void import(String("/js/ui-private-session.generated.js"))
      .then(async ({ privateSession, sessionFetch }: PrivateSessionModule) => {
        const session = await privateSession().verify({ fresh: true });
        await sessionFetch("/api/engine/doc/conversations/11111111-1111-4111-8111-111111111111", {
          method: "PATCH",
          headers: { "content-type": "application/json", "x-carr-csrf": session.csrf_token },
          body: JSON.stringify({ title: "Joe private edit" }),
        });
      })
      .catch(() => {});
  });
  await app.page.waitForURL("**/public-shell/session-ended.html");
  assert.equal(app.writes, 0);
  await assertPreviousSessionRetired(app.page);
  assert.deepEqual(app.errors, []);
});
test("S1 browser: denied later Doc Chat page clears the view and retires previous-session access", async (t) => {
  const app = await open(t);
  await seedPrivate(app.page);
  app.deny();
  await app.page.getByRole("button", { name: "Older chats", exact: true }).click();
  await app.page.waitForURL("**/public-shell/session-ended.html");
  await assertPreviousSessionRetired(app.page);
  assert.deepEqual(app.errors, []);
});
test("S1 browser: Back reloads private pages once and checks the current session", async (t) => {
  const app = await open(t);
  for (const path of ["/", "/deals", "/leads", "/clients", "/doc-chats", "/settings"]) {
    await app.page.goto(`${app.origin}${path}?mode=live`);
    await app.page.waitForFunction(() => document.querySelector("#selfAvatarName")?.textContent === "Joe");
    const url = app.page.url();
    const navigations: string[] = [];
    const track = (request: Request) => {
      if (request.isNavigationRequest()) navigations.push(request.url());
    };
    app.page.on("request", track);
    const loaded = app.page.waitForEvent("load", { timeout: 5_000 });
    await app.page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await loaded;
    await app.page.waitForFunction(() => document.querySelector("#selfAvatarName")?.textContent === "Joe");
    app.page.off("request", track);
    assert.deepEqual(navigations, [url], path);
  }
  await app.visit(app.page);
  await seedPrivate(app.page);
  app.switchActor();
  await app.page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await app.page.waitForURL("**/public-shell/session-ended.html");
  await assertPreviousSessionRetired(app.page);
  assert.deepEqual(app.errors, []);
});

test("S1 browser: revocation clears a private tab title before asynchronous storage cleanup", async (t) => {
  const app = await open(t);
  await seedPrivate(app.page);
  const title = await app.page.evaluate(async () => {
    const { privateSession }: PrivateSessionModule = await import(String("/js/ui-private-session.generated.js"));
    document.title = "Joe private conversation title";
    privateSession().revoke();
    return document.title;
  });
  assert.equal(title, "Session ended");
  await app.page.waitForURL("**/public-shell/session-ended.html");
  await assertPreviousSessionRetired(app.page);
  assert.deepEqual(app.errors, []);
});
