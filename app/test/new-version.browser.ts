import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Page } from "playwright";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { chromium } from "./browser-harness.mjs";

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
  await page.route(`${server.origin}/vendors`, async (route) => {
    navigations++;
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), ...versionTiming(loaded) } });
  });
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

function sendVersion(page: Page, version: string) {
  return page.evaluate((path) => {
    void fetch(path);
  }, probePath(version));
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

test("reloads once per release while a stale edge keeps serving the old navigation", async (t) => {
  const { page, navigations } = await open(t);
  await observeVersion(page, "release-one");
  await observeVersion(page, null);
  assert.equal(navigations(), 1);

  await Promise.all([page.waitForEvent("load"), sendVersion(page, "release-two")]);
  await page.locator("#searchInput").waitFor();
  assert.equal(navigations(), 2);
  assert.equal(await banner(page).count(), 0);
  await observeVersion(page, "release-two");
  assert.equal(navigations(), 2);

  await Promise.all([page.waitForEvent("load"), sendVersion(page, "release-three")]);
  await page.locator("#searchInput").waitFor();
  assert.equal(navigations(), 3);
  await observeVersion(page, "release-two");
  await observeVersion(page, "release-three");
  assert.equal(navigations(), 3);
  assert.equal(await banner(page).count(), 0);
});

test("waits for the focused search input to blur before reloading", async (t) => {
  const { page, navigations } = await open(t);
  const search = page.locator("#searchInput");
  await search.fill("Example");
  await observeVersion(page, "release-two");
  await search.press("End");
  await page.keyboard.type(" draft");
  assert.equal(await search.inputValue(), "Example draft");
  assert.equal(await banner(page).count(), 0);
  assert.equal(navigations(), 1);

  await Promise.all([page.waitForEvent("load"), search.blur()]);
  assert.equal(navigations(), 2);
});

test("waits for the keyboard shortcuts dialog to close before reloading", async (t) => {
  const { page, navigations } = await open(t);
  await page.keyboard.press("?");
  await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
  await observeVersion(page, "release-two");
  assert.equal(navigations(), 1);
  assert.equal(await banner(page).count(), 0);

  await Promise.all([page.waitForEvent("load"), page.keyboard.press("Escape")]);
  assert.equal(navigations(), 2);
});

test("waits for a known navigation release before comparing resource releases", async (t) => {
  const { page, navigations } = await open(t, null);
  await observeVersion(page, "release-two");
  assert.equal(await banner(page).count(), 0);
  assert.equal(navigations(), 1);
});
