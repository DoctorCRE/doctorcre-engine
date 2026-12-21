import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { createQaServer } from "../scripts/qa-fixture-server.ts";
import { chromium } from "./browser-harness.ts";

const server = await (await createQaServer()).start();
const browser = await chromium.launch();
test.after(async () => {
  await browser.close();
  await server.close();
});

const versionTiming = (version: string | null) => (version ? { "server-timing": `version;desc="${version}"` } : {});
const banner = (page: Page) => page.getByText("A new version is ready", { exact: false });

async function open(t: TestContext, loaded: string | null = "release-one") {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  await page.addInitScript(() =>
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ walkthroughSeen: { joe: true, dell: true } }),
    ),
  );
  await page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ contentType: "text/css", body: "" }));
  let navigations = 0;
  await page.route(
    (url) => url.origin === server.origin && url.pathname === "/vendors",
    async (route) => {
      navigations++;
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), ...versionTiming(loaded) } });
    },
  );
  await page.route("**/release-probe?*", (route) => {
    const version = new URL(route.request().url()).searchParams.get("version");
    return route.fulfill({ status: 204, headers: versionTiming(version) });
  });
  await page.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: "new-version", viewer: "joe", reset: true },
  });
  await page.goto(`${server.origin}/vendors`);
  await page.locator("#searchInput").waitFor();
  return { page, navigations: () => navigations };
}

let probes = 0;
function probePath(version: string | null) {
  return `/release-probe?${new URLSearchParams({ version: version ?? "", count: String(++probes) })}`;
}

// Observers run in creation order, so the shell has seen the probe by the time this resolves.
function observeVersion(page: Page, version: string | null) {
  return page.evaluate(async (path) => {
    const seen = new Promise<void>((resolve) =>
      new PerformanceObserver((list, observer) => {
        if (!list.getEntries().some((entry) => entry.name.endsWith(path))) return;
        observer.disconnect();
        resolve();
      }).observe({ type: "resource" }),
    );
    await fetch(path);
    await seen;
  }, probePath(version));
}

// Reports whether hiding the tab started a reload: a reload runs beforeunload before this evaluation returns.
function hide(page: Page) {
  return page.evaluate(() => {
    let reloading = false;
    addEventListener("beforeunload", () => (reloading = true), { once: true });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    return reloading;
  });
}

function show(page: Page) {
  return page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

async function hideAndReload(page: Page) {
  const loaded = page.waitForEvent("load");
  assert.equal(await hide(page), true);
  await loaded;
  await page.locator("#searchInput").waitFor();
}

test("a new release loads silently once the tab is hidden, and a stale edge cannot reload it again", async (t) => {
  const { page, navigations } = await open(t);
  await observeVersion(page, "release-one");
  await observeVersion(page, null);
  await observeVersion(page, "release-two");
  assert.equal(await banner(page).count(), 0);
  await show(page);
  assert.equal(navigations(), 1);

  await hideAndReload(page);
  assert.equal(navigations(), 2);
  await observeVersion(page, "release-two");
  assert.equal(await hide(page), false);
  assert.equal(await banner(page).count(), 0);

  await show(page);
  await observeVersion(page, "release-three");
  assert.equal(navigations(), 2);
  await hideAndReload(page);
  assert.equal(navigations(), 3);
});

test("typed search text and an open dialog keep the page until they are done", async (t) => {
  const { page, navigations } = await open(t);
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
  const search = page.locator("#searchInput");
  await search.fill("Example draft");
  await search.blur();
  await page.clock.fastForward(1000);
  await page.waitForURL((url) => url.searchParams.get("q") === "Example draft");
  await page.locator('#listRegion[aria-busy="false"]').waitFor();
  await observeVersion(page, "release-two");
  assert.equal(await hide(page), false);
  assert.equal(await search.inputValue(), "Example draft");

  await show(page);
  await search.fill("");
  await search.blur();
  await page.keyboard.press("?");
  await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
  assert.equal(await hide(page), false);
  assert.equal(navigations(), 1);

  await show(page);
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).searchParams.get("q"), "Example draft");
  await hideAndReload(page);
  assert.equal(navigations(), 2);
  assert.equal(await search.inputValue(), "Example draft");
});

test("waits for a known navigation release before comparing resource releases", async (t) => {
  const { page, navigations } = await open(t, null);
  await observeVersion(page, "release-two");
  assert.equal(await hide(page), false);
  assert.equal(navigations(), 1);
});

async function addControls(page: Page) {
  await page.evaluate(() => {
    const form = document.createElement("form");
    form.innerHTML =
      "<textarea id=draft></textarea><select id=schedule><option>Daily<option>Weekly</select><input id=time type=time>";
    document.body.append(form);
    // A controlled field, like Home's draft email, copies each edited value into its default.
    const draft = form.querySelector("textarea");
    draft?.addEventListener("blur", () => (draft.defaultValue = draft.value));
  });
}

test("a draft in a controlled field keeps the page until it is reverted", async (t) => {
  const { page, navigations } = await open(t);
  await addControls(page);
  const draft = page.locator("#draft");
  await draft.fill("Hi Example, following up on the lease");
  await draft.blur();
  await observeVersion(page, "release-two");
  assert.equal(await hide(page), false);
  assert.equal(await draft.inputValue(), "Hi Example, following up on the lease");

  await show(page);
  await draft.fill("");
  await draft.blur();
  await hideAndReload(page);
  assert.equal(navigations(), 2);
});

test("a focused select or time field keeps the page until it is left", async (t) => {
  const { page, navigations } = await open(t);
  await addControls(page);
  await observeVersion(page, "release-two");
  for (const id of ["#schedule", "#time"]) {
    await page.locator(id).focus();
    assert.equal(await hide(page), false, id);
    await show(page);
  }
  await page.locator("#time").blur();
  assert.equal(navigations(), 1);
  await hideAndReload(page);
  assert.equal(navigations(), 2);
});
