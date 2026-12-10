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

const noticeButton = (page: Page, name: string) => page.locator(".app-new-version").getByRole("button", { name });

test("a new release waits for the partner's Reload, and a stale edge cannot bring the notice back", async (t) => {
  const { page, navigations } = await open(t);
  await observeVersion(page, "release-one");
  await observeVersion(page, null);
  assert.equal(await banner(page).count(), 0);

  await observeVersion(page, "release-two");
  await banner(page).waitFor();
  assert.equal(navigations(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await Promise.all([page.waitForEvent("load"), noticeButton(page, "Reload").click()]);
  await page.locator("#searchInput").waitFor();
  assert.equal(navigations(), 2);
  await observeVersion(page, "release-two");
  assert.equal(await banner(page).count(), 0);

  await observeVersion(page, "release-three");
  await banner(page).waitFor();
  assert.equal(navigations(), 2);
});

test("typing, dialogs and clicks carry on under the notice without a reload", async (t) => {
  const { page, navigations } = await open(t);
  const search = page.locator("#searchInput");
  await search.fill("Example");
  await observeVersion(page, "release-two");
  await banner(page).waitFor();
  await search.press("End");
  await page.keyboard.type(" draft");
  assert.equal(await search.inputValue(), "Example draft");
  await search.blur();
  await page.keyboard.press("?");
  await page.getByRole("dialog", { name: "Keyboard shortcuts" }).waitFor();
  await page.keyboard.press("Escape");
  await page.locator("main").click({ position: { x: 5, y: 5 } });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(navigations(), 1);
  assert.equal(await search.inputValue(), "Example draft");
});

test("closing the notice keeps the page and quiets that release", async (t) => {
  const { page, navigations } = await open(t);
  await observeVersion(page, "release-two");
  await noticeButton(page, "Close new version notice").click();
  assert.equal(await banner(page).count(), 0);
  await observeVersion(page, "release-two");
  assert.equal(await banner(page).count(), 0);
  assert.equal(navigations(), 1);
});

test("waits for a known navigation release before comparing resource releases", async (t) => {
  const { page, navigations } = await open(t, null);
  await observeVersion(page, "release-two");
  assert.equal(await banner(page).count(), 0);
  assert.equal(navigations(), 1);
});
