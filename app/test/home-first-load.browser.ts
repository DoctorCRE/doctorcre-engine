import assert from "node:assert/strict";
import test from "node:test";
import { expect, type Page, type Route, type WebSocketRoute } from "@playwright/test";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer } from "./fixture-probe.ts";
import { homeReminderDashboard } from "./fixtures/home-reminder.ts";
import { dashboard, dashboardOf, id, useHomeSectionsArtifact as prepareHome, step } from "./home-sections-fixture.ts";

prepareHome();

async function openHome(
  t: test.TestContext,
  prepare: (page: Page) => Promise<unknown> = async () => {},
  viewport = { width: 390, height: 844 },
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const server = await ownedFixtureServer();
  t.after(() => server.close());
  const page = await browser.newPage({ viewport, hasTouch: viewport.width < 600, isMobile: viewport.width < 600 });
  const responses = new Map<string, Promise<string>>();
  page.on("response", (response) => {
    responses.set(
      new URL(response.url()).pathname,
      response.text().catch(() => ""),
    );
  });
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    route.fulfill({ json: homeReminderDashboard }),
  );
  await prepare(page);
  await page.goto(server.origin);
  return { page, responses };
}

// On a phone every byte before the inbox paints delays it, so Home leaves out code its first screen never shows.
test("Home's first screen downloads no deal item editor or lease watch code", async (t) => {
  const { page, responses } = await openHome(t);
  await page.locator("#homeRoot[data-home-ready] [data-inbox-row]").first().waitFor();
  assert.equal(responses.has("/css/deal-items.css"), false);
  const bodies = await Promise.all(responses.values());
  assert.equal(
    bodies.some((body) => body.includes("Confirmed watch policy")),
    false,
  );
});

test("Home loads call mode once its inbox is ready", async (t) => {
  const { page, responses } = await openHome(t, (page) =>
    page.route("**/js/ui-inbox.generated.js{,?v=*}", (route) => route.abort()),
  );
  await page.locator("#appLayout").waitFor({ state: "attached" });
  await page.waitForLoadState("networkidle");
  assert.equal(responses.has("/js/ui-global-call-mode.generated.js"), false);
  const callMode = page.waitForResponse("**/js/ui-global-call-mode.generated.js{,?v=*}");
  await page.locator("#homeRoot").evaluate((home) => home.dispatchEvent(new Event("doctorcre:home-ready")));
  await callMode;
});

test("Check call recorder status works on Home before the inbox finishes loading", async (t) => {
  let probes = 0;
  const { page } = await openHome(
    t,
    async (page) => {
      await page.route("**/js/ui-inbox.generated.js{,?v=*}", (route) => route.abort());
      await page.route("http://127.0.0.1:4682/**", (route) => {
        probes++;
        return route.fulfill({ json: { state: "idle" } });
      });
    },
    { width: 1280, height: 800 },
  );
  await page.getByRole("button", { name: /account and settings/i }).click();
  await page.getByRole("button", { name: "Check call recorder status" }).click();
  const callMode = page.getByRole("button", { name: "Call mode", exact: true });
  await callMode.waitFor({ state: "visible", timeout: 3000 });
  assert.equal(probes, 1);
  await callMode.click();
  await page.getByRole("dialog", { name: "Call Mode" }).waitFor({ state: "visible", timeout: 3000 });
});

const dashboardRead = "**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6";
const rankedRead = "**/api/engine/doc/work/ranked";
const datesRead = "**/api/engine/calendar/critical-dates";
const snapshotKey = 'doctorcre:home-snapshot:v1:["joe"]';
const deviceSnapshot = (page: Page) => page.evaluate((key) => localStorage.getItem(key), snapshotKey);
const savedDesk = (page: Page) => deviceSnapshot(page).then((saved) => saved?.includes('"desk"') ?? false);
const moveTitles = (page: Page) => page.locator(".home-move-list .v2-row-title");

async function snapshotTab(page: Page, readOnly = false) {
  const tab = await page.context().newPage();
  const target = new URL("/?mode=live", page.url()).href;
  const freshTitle = "Send the updated lease";
  await tab.route(target, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: (await response.text()).replace("<html ", "<html data-home-today-from-engine "),
    });
  });
  await tab.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic", read_only: readOnly } }),
  );
  await tab.route(dashboardRead, (route) => route.fulfill({ json: dashboardOf([step(1, freshTitle)]) }));
  await tab.route(datesRead, (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [] } }),
  );
  await tab.route("**/api/engine/home/held-steps", (route) => route.fulfill({ json: { automatic_resolutions: [] } }));
  await tab.route(rankedRead, (route) => route.fulfill({ json: { items: [], unavailable_sources: [] } }));
  await tab.route("**/api/engine/doc/work/ready", (route) => route.fulfill({ json: { items: [] } }));
  return { tab, target, freshTitle };
}
const rankFloorPlanFirst = (page: Page) =>
  page.route(rankedRead, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            kind: "follow_up",
            record: { ref: { kind: "attention_item", id: id(4) }, label: "Ranked", href: "/" },
            rank_reason: "Partner ask",
          },
        ],
        unavailable_sources: [],
      },
    }),
  );

test("A filter with no ranked rows opens and highlights its first visible move", async (t) => {
  const { page, open, state } = await dashboard(t, 1440, "light");
  state.items = [
    step(101, "Confirm the sample tour", { deal_id: id(201) }),
    step(102, "Send the revised proposal", { deal_id: id(202), estimated_fee: 10000 }),
  ];
  await page.route(rankedRead, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            kind: "email",
            record: { ref: { kind: "attention_item", id: id(103) }, label: "Review sample email", href: "/" },
            rank_reason: "Waiting",
          },
        ],
        unavailable_sources: [],
      },
    }),
  );
  await open("/?mode=live");
  await expect(moveTitles(page).first()).toHaveText("Review sample email");
  await page.getByRole("button", { name: /^Tasks / }).click();
  const first = page.locator(".home-move-list .home-move-row").first();
  await expect(first.locator(".v2-row-title")).toHaveText("Confirm the sample tour");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".home-focus-host .v2-pane-title")).toHaveText("Confirm the sample tour");
});

// Holds a read until the test releases it, then lets the earlier routes answer.
async function hold(page: Page, url: string) {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(url, async (route) => {
    await released;
    await route.fallback();
  });
  return release;
}

test("Home paints its moves before the ranked desk and critical dates land, and keeps the open move when they do", async (t) => {
  const fixture = await dashboard(t, 1440, "light");
  const { page } = fixture;
  await page.route(rankedRead, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            kind: "follow_up",
            record: { ref: { kind: "attention_item", id: id(4) }, label: "Ranked", href: "/" },
            rank_reason: "Partner ask",
          },
        ],
        unavailable_sources: [],
      },
    }),
  );
  await page.route("**/api/engine/doc/work/ready", (route) => route.fulfill({ json: { items: [] } }));
  const releaseRanked = await hold(page, rankedRead);
  const releaseDates = await hold(page, datesRead);
  await fixture.open("/?mode=live");
  const titles = page.locator(".home-move-list .v2-row-title");
  const open = page.locator('.home-move-list [aria-pressed="true"] .v2-row-title');
  await expect(open).toHaveText("Send the signed lease");
  await page.locator('.home-move-list .home-move-row[aria-pressed="true"]').click();
  const unranked = await titles.allTextContents();
  assert.notEqual(unranked[0], "Send the sample floor plan");
  const ranked = page.waitForResponse(rankedRead);
  releaseRanked();
  releaseDates();
  await ranked;
  await expect(titles.first()).toHaveText("Send the sample floor plan");
  await expect(open).toHaveText("Send the signed lease");
});

test("an empty dashboard waits for the ranked desk before saying there are no moves", async (t) => {
  const fixture = await dashboard(t, 1440, "light");
  const { page, state } = fixture;
  state.items = [];
  await page.route("**/api/engine/home/held-steps", (route) => route.fulfill({ json: { automatic_resolutions: [] } }));
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        viewer: "joe",
        today: "2026-11-03",
        meetings: { state: "ready", items: [], follow_up_reviews: [] },
      },
    }),
  );
  const work = {
    id: id(101),
    kind: "deal_quiet",
    title: "Prepare lease follow-up",
    why_now: "The lead asked for plans.",
    version: "first",
    proposals: [],
    drafts: [],
  };
  await page.route(rankedRead, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            kind: "doc_work",
            record: { ref: { kind: "attention_item", id: work.id }, label: work.title, href: "/" },
            rank_reason: "Waiting since 2026-11-02",
          },
        ],
        unavailable_sources: [],
      },
    }),
  );
  await page.route("**/api/engine/doc/work/ready", (route) => route.fulfill({ json: { items: [work] } }));
  const release = await hold(page, rankedRead);
  const ranked = page.waitForRequest(rankedRead);
  const reads = ["**/api/engine/home/today", datesRead, dashboardRead].map((url) =>
    page.waitForResponse(url).then((response) => response.finished()),
  );
  await fixture.open("/?mode=live");
  await Promise.all([ranked, ...reads]);
  await page.locator("#homeRoot[data-home-ready]").waitFor({ state: "attached" });
  await page.evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
  assert.equal(await page.getByText("No open moves").count(), 0);
  release();
  await expect(page.locator(".home-move-list .v2-row-title")).toContainText([work.title]);
  assert.equal(await page.getByText("No open moves").count(), 0);
});

test("a new tab paints the partner's last Home before the fresh read lands, and sign-out erases it", async (t) => {
  const fixture = await dashboard(t, 1440, "light");
  const { page } = fixture;
  await page.route("**/api/engine/home/held-steps", (route) => route.fulfill({ json: { automatic_resolutions: [] } }));
  await rankFloorPlanFirst(page);
  await page.route("**/api/engine/doc/work/ready", (route) => route.fulfill({ json: { items: [] } }));
  let live: WebSocketRoute | undefined;
  await page.routeWebSocket("**/api/engine/live", (socket) => {
    live = socket;
  });
  await fixture.open("/?mode=live");
  const titles = moveTitles(page);
  await expect(titles.first()).toHaveText("Send the sample floor plan");
  const seen = await titles.allTextContents();

  const { tab, target, freshTitle } = await snapshotTab(page);
  await tab.addInitScript(() => Reflect.set(window, "initialSessionStorageSize", sessionStorage.length));
  const release = await hold(tab, dashboardRead);
  const releaseRanked = await hold(tab, rankedRead);
  t.after(release);
  t.after(releaseRanked);
  const reading = Promise.all([tab.waitForRequest(dashboardRead), tab.waitForRequest(rankedRead)]);
  await tab.goto(target);
  await reading;
  assert.equal(await tab.evaluate(() => Reflect.get(window, "initialSessionStorageSize")), 0);
  await expect(moveTitles(tab)).toHaveText(seen);
  assert.equal(await savedDesk(tab), true);
  release();
  releaseRanked();
  await expect(moveTitles(tab)).toHaveText([freshTitle, "Weekly opportunities"]);
  await tab.close();

  const releaseNotice = await hold(page, dashboardRead);
  t.after(releaseNotice);
  const noticeRead = page.waitForRequest(dashboardRead);
  live?.send(JSON.stringify({ type: "hello", epoch: "synthetic", seq: 1 }));
  live?.send(JSON.stringify({ type: "notice", seq: 2, topic: "email", id: id(70), version: 1 }));
  await noticeRead;
  assert.equal(await deviceSnapshot(page), null, "a live notice retires the shared Home");
  releaseNotice();
  await expect.poll(() => deviceSnapshot(page)).toBeTruthy();

  let releaseSave = () => {};
  const saveHeld = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  t.after(releaseSave);
  await page.route("**/mcp", async (route) => {
    if (route.request().postDataJSON()?.params?.name === "end-engine-home-step") await saveHeld;
    await route.fallback();
  });
  const saving = page.waitForRequest(
    (request) => request.url().endsWith("/mcp") && request.postDataJSON()?.params?.name === "end-engine-home-step",
  );
  await page.locator(".home-focus-host .v2-pane").getByRole("button", { name: "Mark done", exact: true }).click();
  await saving;
  assert.equal(await deviceSnapshot(page), null, "a save retires the shared Home");
  releaseSave();
  await page.getByText(/Marked done: /).waitFor();
  // The save's own live notice brings the next clean read.
  live?.send(JSON.stringify({ type: "notice", seq: 3, topic: "next_step", id: id(1), version: 2 }));
  await expect.poll(() => deviceSnapshot(page)).toBeTruthy();

  await page.evaluate(async () => {
    const { privateSession } = await import(`${location.origin}/js/ui-private-session.generated.js`);
    privateSession().revoke("signed-out");
  });
  await page.waitForURL("**/session-ended.html**");
  assert.equal(await deviceSnapshot(page), null, "sign-out clears the shared Home before the next session");
  const signedOut = await snapshotTab(page);
  const releaseAfterSignOut = await hold(signedOut.tab, dashboardRead);
  const releaseRankAfterSignOut = await hold(signedOut.tab, rankedRead);
  t.after(releaseAfterSignOut);
  t.after(releaseRankAfterSignOut);
  await signedOut.tab.goto(signedOut.target);
  await expect(signedOut.tab.locator(".home-inbox")).toBeAttached();
  assert.equal(await deviceSnapshot(signedOut.tab), null);
  await expect(moveTitles(signedOut.tab)).toHaveCount(0);
  releaseAfterSignOut();
  releaseRankAfterSignOut();
  await expect(moveTitles(signedOut.tab)).toHaveText([signedOut.freshTitle, "Weekly opportunities"]);
});

for (const readOnly of [false, true]) {
  test(
    readOnly ? "read-only Home skips the shared snapshot" : "Home evicts an expired snapshot before painting",
    async (t) => {
      const { page, open } = await dashboard(t, 1440, "light");
      await page.route("**/api/engine/home/held-steps", (route) =>
        route.fulfill({ json: { automatic_resolutions: [] } }),
      );
      await open("/?mode=live");
      await expect(moveTitles(page).first()).toBeVisible();
      await expect.poll(() => deviceSnapshot(page)).toBeTruthy();
      if (!readOnly)
        await page.evaluate((key) => {
          const saved = JSON.parse(localStorage.getItem(key) ?? "null");
          localStorage.setItem(key, JSON.stringify({ ...saved, saved_at: Date.now() - 13 * 60 * 60 * 1000 }));
        }, snapshotKey);
      const before = await deviceSnapshot(page);

      const { tab, target, freshTitle } = await snapshotTab(page, readOnly);
      const release = await hold(tab, dashboardRead);
      const releaseRanked = await hold(tab, rankedRead);
      t.after(release);
      t.after(releaseRanked);
      await tab.goto(target);
      await expect(tab.locator(".home-inbox")).toBeAttached();
      await expect(moveTitles(tab)).toHaveCount(0);
      assert.equal(await deviceSnapshot(tab), readOnly ? before : null);
      release();
      releaseRanked();
      await expect(moveTitles(tab)).toHaveText([freshTitle, "Weekly opportunities"]);
      if (readOnly) assert.equal(await deviceSnapshot(tab), before);
    },
  );
}

test("Home's first live hello records the cursor without reading Home again", async (t) => {
  const fixture = await dashboard(t, 1440, "light");
  const { page } = fixture;
  let live: WebSocketRoute | undefined;
  await page.routeWebSocket("**/api/engine/live", (socket) => {
    live = socket;
  });
  const reads = { dashboard: 0, dates: 0 };
  page.on("request", (request) => {
    if (request.url().includes("/api/engine/home/inbox?view=dashboard")) reads.dashboard++;
    if (request.url().endsWith("/api/engine/calendar/critical-dates")) reads.dates++;
  });
  await fixture.open("/?mode=live");
  await expect(page.locator(".home-move-list .v2-row-title").first()).toBeVisible();
  await expect.poll(() => live).toBeTruthy();
  await expect.poll(() => reads.dates).toBe(1);
  const datesAgain = page.waitForRequest(datesRead);
  live?.send(JSON.stringify({ type: "hello", epoch: "synthetic", seq: 1 }));
  live?.send(JSON.stringify({ type: "notice", seq: 2, topic: "critical_date", id: id(70), version: 1 }));
  await datesAgain;
  assert.deepEqual(reads, { dashboard: 1, dates: 2 });
});

async function openEngineInbox(t: test.TestContext) {
  const fixture = await dashboard(t, 1440, "light");
  await fixture.page.route(
    (url) => url.pathname === "/inbox" && url.searchParams.get("mode") === "live",
    async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text()).replace("<html ", "<html data-home-today-from-engine "),
      });
    },
  );
  return fixture;
}

test("the standalone Inbox reads its ranking beside its list instead of after it", async (t) => {
  const fixture = await openEngineInbox(t);
  const { page } = fixture;
  let releaseList = () => {};
  const listHeld = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  t.after(releaseList);
  await page.route("**/mcp", async (route) => {
    if (route.request().postDataJSON()?.params?.name === "read-home-inbox-v5") await listHeld;
    await route.fallback();
  });
  const ranking = page.waitForRequest(rankedRead, { timeout: 5000 });
  await fixture.open("/inbox?mode=live");
  await ranking;
  releaseList();
});

test("the standalone Inbox refuses a non-Engine snapshot and reports no badge count", async (t) => {
  const fixture = await openEngineInbox(t);
  const { page } = fixture;
  await page.addInitScript(() => {
    Reflect.set(window, "homeCounts", []);
    document.addEventListener("doctorcre:home-count", (event) => {
      if (event instanceof CustomEvent) Reflect.get(window, "homeCounts").push(event.detail);
    });
  });
  const legacy = step(1, "Send the signed lease");
  await page.route("**/mcp", async (route) => {
    const { id: rpc, params } = route.request().postDataJSON();
    const answer = (body: unknown) =>
      route.fulfill({
        json: { jsonrpc: "2.0", id: rpc, result: { content: [{ type: "text", text: JSON.stringify(body) }] } },
      });
    if (params.name === "read-home-inbox-v5")
      return answer({
        ok: true,
        schema_version: "home-inbox.v5",
        truncated: false,
        limit: 1000,
        items: [legacy],
        working_collapsed: true,
      });
    return route.fallback();
  });
  await page.route(rankedRead, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            kind: "follow_up",
            record: { ref: { kind: "attention_item", id: id(1) }, label: "Ranked", href: "/" },
            rank_reason: "Partner ask",
          },
        ],
        unavailable_sources: [],
      },
    }),
  );
  const ranked = page.waitForResponse(rankedRead).then((response) => response.finished());
  await fixture.open("/inbox?mode=live");
  await ranked;
  await page.getByRole("alert").filter({ hasText: "Inbox unavailable" }).waitFor();
  assert.equal(await page.locator("[data-inbox-row]").count(), 0);
  await page.evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
  assert.deepEqual(await page.evaluate(() => Reflect.get(window, "homeCounts")), []);
});

const homeBootPath = "/api/engine/home/boot";
const homeInboxPath = "/api/engine/home/inbox";

// Opens Home on the reviewed host, so it boots live with Engine boot reads, and counts the boot and dashboard reads.
async function openBootedHome(
  t: test.TestContext,
  boot: (route: Route) => Promise<unknown>,
  inboxHeld: Promise<void>,
  viewport = { width: 1440, height: 900 },
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const server = await ownedFixtureServer();
  t.after(() => server.close());
  const routed = await browser.newRoutedPage({
    viewport,
    isMobile: viewport.width < 600,
    hasTouch: viewport.width < 600,
  });
  const { page } = routed;
  t.after(async () => {
    if (!page.isClosed()) await page.unrouteAll({ behavior: "ignoreErrors" });
    await routed.close();
  });
  const hits = { boot: 0, dashboard: 0 };
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() =>
    addEventListener("unhandledrejection", (event) => console.error(`unhandled rejection ${String(event.reason)}`)),
  );
  page.on("console", (message) => {
    if (message.text().startsWith("unhandled rejection")) errors.push(message.text());
  });
  await page.route("https://app.doctorcre.com/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/auth/session")
      return route.fulfill({
        headers: { "x-doctorcre-partner-sign-in": "engine" },
        json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
      });
    if (url.pathname === homeBootPath) {
      hits.boot++;
      return boot(route);
    }
    if (url.pathname === homeInboxPath) {
      hits.dashboard++;
      return route.fulfill({ json: homeReminderDashboard });
    }
    if (url.pathname === "/js/ui-inbox.generated.js") await inboxHeld;
    const response = await fetch(`${server.origin}${url.pathname}${url.search}`, {
      method: request.method(),
      body: request.postData(),
      headers: { "content-type": request.headers()["content-type"] ?? "application/json" },
    });
    const headers = Object.fromEntries(response.headers);
    if (url.pathname !== "/")
      return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
    const body = (await response.text()).replace(
      "<html ",
      '<html data-home-boot data-home-today-from-engine data-partner-sign-in="engine" ',
    );
    return route.fulfill({ status: response.status, headers, body });
  });
  return { page, hits, errors };
}

const bootedDashboard = () => ({
  [`${homeInboxPath}?view=dashboard&contract=home-inbox.v6`]: homeReminderDashboard,
});

test("Home starts its one boot read while its page scripts download, and a reload reads it fresh", async (t) => {
  let bootStarted = () => {};
  const started = new Promise<void>((resolve) => {
    bootStarted = resolve;
  });
  const { page, hits, errors } = await openBootedHome(
    t,
    (route) => {
      bootStarted();
      return route.fulfill({ json: bootedDashboard() });
    },
    started,
  );
  await page.goto("https://app.doctorcre.com/");
  await page.locator("#homeRoot[data-home-ready]").waitFor();
  assert.deepEqual(hits, { boot: 1, dashboard: 0 }, "the boot read answers Home's dashboard once");
  await page.reload();
  await page.locator("#homeRoot[data-home-ready]").waitFor();
  assert.deepEqual(hits, { boot: 2, dashboard: 0 }, "a reload starts a fresh boot read");
  assert.deepEqual(errors, []);
});

test("Phone Home consumes one streamed boot request without retrying or aborting it", async (t) => {
  const { page, hits } = await openBootedHome(
    t,
    (route) =>
      route.fulfill({
        contentType: "application/x-ndjson",
        body:
          Object.entries(bootedDashboard())
            .map(([path, body]) => JSON.stringify({ path, body }))
            .join("\n") + "\n",
      }),
    Promise.resolve(),
    { width: 390, height: 844 },
  );
  const isBoot = (request: { url(): string }) => new URL(request.url()).pathname === homeBootPath;
  const failures: (string | undefined)[] = [];
  page.on("requestfailed", (request) => {
    if (isBoot(request)) failures.push(request.failure()?.errorText);
  });
  const finished = page.waitForEvent("requestfinished", isBoot);
  await page.goto("https://app.doctorcre.com/");
  await page.locator("#homeRoot[data-home-ready]").waitFor();
  await finished;
  assert.deepEqual(hits, { boot: 1, dashboard: 0 });
  assert.deepEqual(failures, []);
});

test("a boot read that fails before Home's scripts arrive leaves Home reading its dashboard directly", async (t) => {
  let bootAnswered = () => {};
  const answered = new Promise<void>((resolve) => {
    bootAnswered = resolve;
  });
  const { page, hits, errors } = await openBootedHome(
    t,
    async (route) => {
      await route.fulfill({ status: 500, json: { error: "database_unavailable" } });
      bootAnswered();
    },
    answered,
  );
  await page.goto("https://app.doctorcre.com/");
  await page.locator("#homeRoot[data-home-ready]").waitFor();
  assert.deepEqual(hits, { boot: 1, dashboard: 1 });
  assert.deepEqual(errors, []);
});

test("a boot read refused for an ended session before Home's scripts arrive ends the session cleanly", async (t) => {
  let bootAnswered = () => {};
  const answered = new Promise<void>((resolve) => {
    bootAnswered = resolve;
  });
  const { page, hits, errors } = await openBootedHome(
    t,
    async (route) => {
      await route.fulfill({ status: 401, json: { error: "unauthenticated" } });
      bootAnswered();
    },
    answered,
  );
  await page.goto("https://app.doctorcre.com/");
  await page.getByRole("heading", { name: "Session ended" }).waitFor();
  await page.waitForLoadState("networkidle");
  assert.deepEqual(hits, { boot: 1, dashboard: 0 });
  assert.deepEqual(errors, []);
});

test("Home opening on Deals starts no boot read", async (t) => {
  const { page, hits } = await openBootedHome(
    t,
    (route) => route.fulfill({ json: bootedDashboard() }),
    Promise.resolve(),
  );
  await page.addInitScript(() => localStorage.setItem("dealroom-open-on", "/deals"));
  await page.goto("https://app.doctorcre.com/");
  await page.waitForURL("**/deals");
  await page.waitForLoadState("networkidle");
  assert.equal(hits.boot, 0);
});
