import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test, { after, before, type TestContext } from "node:test";
import type { Page, Route } from "playwright";
import { chromium, settles, waitForAsync } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";
import { required } from "./test-values.ts";

type DocContext = { snapshot(): { page: string; label: string; state: string } };
type Entry = { id: string; kind: string; when: string | null; summary: string; detail: string | null };
type VendorPayload = {
  record: Record<string, unknown> & {
    verticals?: string[];
    relationship: Record<string, unknown> & {
      recent_entries: Entry[];
      introductions?: unknown[];
      last_contact_note?: string;
      last_contacted_at?: string;
    };
  };
};
type ClientPayload = { record?: Record<string, unknown>; page?: number; rows?: Record<string, unknown>[] };
type CatchUpCall = { name: string; arguments: { ref: unknown } };
declare const window: Window & typeof globalThis & { activitySettles?: number };

const renderedText = "innerText";

/** One vendor's detail read, which always carries its record. */
function vendorPayload(url: string) {
  // The fixture is declared as a loose record; a vendor detail read carries one record with its relationship.
  return directoryFixture(url) as VendorPayload;
}
function catchUpCall(route: Route) {
  // The MCP request body is JSON-RPC; tools/call params name the verb and its arguments.
  return route.request().postDataJSON().params as CatchUpCall;
}

let server: Awaited<ReturnType<typeof fixtureServer>> | undefined;
let origin = "";
// One vendor's read, never the category summary the tabs read beside it.
const VENDOR_RECORD = /\/api\/v1\/business\/vendors\/[0-9a-f-]{36}(?:\?|$)/;
before(async () => {
  server = await fixtureServer();
  origin = server.origin;
  await mkdir(new URL("../out/test-artifacts/w5", import.meta.url), { recursive: true });
});
after(() => server?.close());
// The directory rereads on live notices and on a return to the tab, not on a clock.
async function returnToTab(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

async function open(t: TestContext, width = 1440, touch = false) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : width === 820 ? 1180 : 1000 },
    hasTouch: touch,
    isMobile: touch,
  });
  const errors: string[] = [];
  const overrides = new Map<string, unknown>();
  const calls: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.install({ time: new Date("2026-10-01T18:00:00Z") });
  await page.route("https://**", (r) => r.abort());
  let fail = false;
  const writes: string[] = [];
  await page.route("**/api/v1/business/**", (r) => {
    calls.push(r.request().url());
    return fail
      ? r.fulfill({ status: 503, json: { error: "DEPENDENCY_UNAVAILABLE" } })
      : r.fulfill({ json: directoryFixture(r.request().url(), { overrides }) });
  });
  await page.route("**/{api/system-work/session,auth/session}", (r) =>
    r.fulfill({ json: { csrf_token: "synthetic-session", actor: { slug: "joe" } } }),
  );
  await page.route("**/mcp", (r) => {
    const { name } = catchUpCall(r);
    if (name === "update-vendor") writes.push(name);
    const payload = name === "find-and-catch-up" ? { state: "not_found", candidates: [] } : { ok: true };
    return r.fulfill({
      json: { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });
  return {
    page,
    errors,
    calls,
    overrides,
    writes,
    setFail: (value: boolean) => {
      fail = value;
    },
  };
}
test("V01 shared directory has neutral loading identity before its module starts", async (t) => {
  const { page } = await open(t);
  await page.route("**/js/ui-workspace-business.generated.js{,?v=*}", (route) => route.abort());
  await page.goto(`${origin}/vendors`);
  assert.equal(await page.title(), "Records · DoctorCRE");
  assert.equal(await page.locator("#resultsTitle").textContent(), "Records");
});
for (const width of [1440, 390])
  test(`V01 vendor search destination keeps Vendors identity at ${width}px`, async (t) => {
    const { page, errors } = await open(t, width);
    await page.goto(`${origin}/search?q=Demo&mode=fixture`);
    // A click previews a result; Enter opens its record.
    await page.getByRole("link", { name: "Demo Pensacola Buildout Contractors", exact: true }).press("Enter");
    await page.waitForURL(/\/vendors\?/);
    await page.waitForFunction(() => document.querySelector("#resultsTitle")?.textContent === "Vendors");
    assert.equal(await page.title(), "Vendors · DoctorCRE");
    assert.equal(await page.locator("#resultsTitle")[renderedText](), "Vendors");
    const context = await page.evaluate(async () => {
      const { pageDocContext }: { pageDocContext: DocContext } = await import(
        String("/js/ui-doc-context.generated.js")
      );
      return pageDocContext.snapshot();
    });
    assert.equal(context.page, "vendors");
    assert.equal(context.label, "Vendors");
    await page.screenshot({
      animations: "disabled",
      path: `out/test-artifacts/w5/vendor-search-identity-${width}.png`,
    });

    await page.goto(`${origin}/clients`);
    await page.waitForFunction(() => document.querySelector("#resultsTitle")?.textContent === "Clients");
    assert.equal(await page.title(), "Clients · DoctorCRE");
    assert.equal(await page.locator("#resultsTitle")[renderedText](), "Clients");
    const clientContext = await page.evaluate(async () => {
      const { pageDocContext }: { pageDocContext: DocContext } = await import(
        String("/js/ui-doc-context.generated.js")
      );
      return pageDocContext.snapshot();
    });
    assert.equal(clientContext.page, "clients");
    assert.equal(clientContext.label, "Clients");
    assert.deepEqual(errors, []);
  });
for (const width of [1440, 390])
  test(`W5 rendered directories, and a vendor docked beside the table or in a phone sheet, at ${width}px`, async (t) => {
    const h = await open(t, width),
      { page } = h;
    await page.goto(origin + "/vendors?all=true&mode=live", { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".record-row").catch(async () => {
      assert.fail(JSON.stringify({ errors: h.errors, body: await page.locator("main")[renderedText]() }));
    });
    assert.doesNotMatch(await page.locator(".record-row").first()[renderedText](), /Yours|Proven|Not recorded/);
    assert.equal(await page.locator("#pager").count(), 0);
    assert.doesNotMatch(
      await page.locator("main")[renderedText](),
      /Checked a while ago|About this list|source|No filters|read again/i,
    );
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ animations: "disabled", path: `out/test-artifacts/w5/vendors-${width}.png` });
    await page.locator(".record-row").first().click();
    await page.waitForSelector(".relationship-section");
    // A computer docks the vendor beside the table; a phone opens it as a bottom sheet over the list.
    const phone = width < 768,
      frame = page.locator(phone ? "dialog#recordSheet[open]" : "#recordPanel");
    assert.equal(await page.locator("#recordPanel").evaluate((el) => el.closest("dialog:modal") !== null), phone);
    // A re-render can cancel an entrance animation; a cancelled one has settled.
    await frame.evaluate((node) =>
      Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => null))),
    );
    const box = required(await frame.boundingBox());
    assert.ok(
      phone ? box.width >= width * 0.95 : Math.round(box.width) === 400,
      "the pane is 400px; a phone sheet spans the screen",
    );
    await page.screenshot({ animations: "disabled", path: `out/test-artifacts/w5/vendor-overview-${width}.png` });
    const head = required(await page.locator("#recordTitle").boundingBox());
    assert.ok(head.y >= box.y && head.y + head.height < box.y + box.height);
    assert.match(
      await page.locator("#recordBody")[renderedText](),
      /Loan programs|Introductions made|Suggested introductions/,
    );
    assert.equal(await page.locator('[data-details-key="intro-demo-intro"] .entry-detail').isVisible(), false);
    await page.locator('[data-details-key="intro-demo-intro"] summary').click();
    assert.match(
      await page.locator('[data-details-key="intro-demo-intro"]')[renderedText](),
      /Original synthetic introduction entry/,
    );
    await page.locator('[data-details-key="entry-demo-entry"] summary').click();
    assert.match(
      await page.locator('[data-details-key="entry-demo-entry"]')[renderedText](),
      /Original synthetic email/,
    );
    await page.screenshot({ animations: "disabled", path: `out/test-artifacts/w5/vendor-detail-${width}.png` });
    await page.keyboard.press("Escape");
    await page.locator("#recordPanel").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#appShell").evaluate((el) => el instanceof HTMLElement && el.inert), false);
    await page.goto(origin + "/clients?all=true", { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".record-row");
    await page.screenshot({ animations: "disabled", path: `out/test-artifacts/w5/clients-${width}.png` });
    assert.deepEqual(h.errors, []);
  });
for (const width of [390, 1440])
  for (const theme of ["light", "dark"])
    test(`vendor drawer shows deal-history metrics with no rating at ${width}px in ${theme}`, async (t) => {
      const h = await open(t, width),
        { page } = h;
      await page.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
      h.overrides.set("00000000-0000-4000-8000-000000000001", {
        tier: "Trial",
        reason: "Synthetic hand-set reason",
        recorded_by: "joe",
        recorded_at: "2026-09-01T12:00:00Z",
      });
      await page.goto(origin + "/vendors?all=true&mode=live", { waitUntil: "domcontentloaded" });
      await page.locator(".record-row").first().click();
      const record = page.locator(".relationship-section");
      await record.waitFor();
      assert.doesNotMatch(
        await page.locator("#recordBody")[renderedText](),
        /track record|working relationship|Trial|Proven|Established|Unrated|Synthetic hand-set reason|Trust rating|Save rating/,
      );
      assert.equal(await record.locator("form, select, input").count(), 0);
      assert.equal(await record.locator(".relationship-metric").count(), 4);
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({
        animations: "disabled",
        path: `out/test-artifacts/w5/vendor-track-record-${width}-${theme}.png`,
      });
      assert.deepEqual(h.writes, []);
      assert.deepEqual(h.errors, []);
    });
test("an old market bookmark opens the vendor tiles, and a vendor from All opens in the pane", async (t) => {
  const { page } = await open(t);
  await page.goto(`${origin}/vendors?vendorView=market&vendorMarket=example`);
  await page.waitForFunction(() => document.querySelector("#resultsTitle")?.textContent === "Vendors");
  assert.equal(new URL(page.url()).search, "");
  await page.locator('#vendorTiles [data-tile="all"]').click();
  await page.waitForURL((url) => url.searchParams.get("all") === "true");
  await page.locator(".record-row").first().click();
  await page.getByRole("complementary").locator("#recordTitle").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#recordPanel").waitFor({ state: "hidden" });
});

test("W5 filters, traversal and autonomous refresh recover without losing search", async (t) => {
  const h = await open(t),
    { page } = h;
  await page.goto(origin + "/vendors?all=true&mode=live", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".record-row");
  await page.locator('[data-owner="dell"]').click();
  await page.waitForFunction(() => document.querySelector("#resultSummary")?.textContent.startsWith("31 "));
  assert.match(required(h.calls.at(-1)), /owner=dell/);
  await page.locator('[data-column-sort="name"]').click();
  await page.waitForFunction(() => location.search.includes("sort=name"));
  const resetRead = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/v1/business/vendors" &&
      (url.searchParams.get("owner") || "all") === "all" &&
      !url.searchParams.get("territory") &&
      (url.searchParams.get("sort") || "name") === "name" &&
      (url.searchParams.get("page") || "1") === "1"
    );
  });
  await page.locator('[data-owner="all"]').click();
  await page.waitForFunction(() => !location.search.includes("owner="));
  await page.locator('[data-column-sort="name"]').click();
  await resetRead;
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".record-row").length >= 25 &&
      document.querySelector("#resultSummary")?.textContent.startsWith("62 "),
  );
  assert.equal(await page.locator('[data-column-sort="relationship"]').getAttribute("aria-pressed"), "true");
  await page.evaluate(() => {
    document.getElementById("listRegion")?.scrollTo(0, 1e6);
    scrollTo(0, 1e6);
  });
  await page.waitForFunction(() => document.querySelectorAll(".record-row").length > 25);
  const search = required(await page.locator("#searchInput").boundingBox()),
    listTop = await page.locator("#listRegion").evaluate((n) => n.getBoundingClientRect().top);
  assert.ok(search.y + search.height <= listTop, "the band stays above the scrolled table");
  assert.doesNotMatch(page.url(), /page=/);
  // A search in All reads every matching vendor at once, as a category does.
  const searchRead = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/v1/business/vendors" &&
      url.searchParams.get("q") === "Demo" &&
      (url.searchParams.get("page") || "1") === "1"
    );
  });
  await page.locator("#searchInput").fill("Demo");
  await page.clock.fastForward(400);
  await searchRead;
  await page.waitForFunction(
    () =>
      location.search.includes("q=Demo") &&
      document.querySelectorAll(".record-row").length === 62 &&
      document.querySelector("#listRegion")?.getAttribute("aria-busy") === "false",
  );
  const count = await page.locator(".record-row").count(),
    held: Route[] = [];
  // Keep the refresh read pending so retained rows cannot masquerade as a settled refresh.
  await page.route("**/api/v1/business/vendors?**", (r) => {
    const url = new URL(r.request().url());
    return url.searchParams.get("q") === "Demo" ? held.push(r) : r.fallback();
  });
  await returnToTab(page);
  await settles(() => assert.equal(held.length, 1));
  assert.equal(
    await page.evaluate(async () => {
      const { pageDocContext }: { pageDocContext: DocContext } = await import(
        String("/js/ui-doc-context.generated.js")
      );
      return pageDocContext.snapshot().state;
    }),
    "updating",
  );
  assert.ok((await page.locator(".record-row").count()) >= count);
  assert.equal(await page.locator("#searchInput").inputValue(), "Demo");
  await page.unroute("**/api/v1/business/vendors?**");
  const heldRead = required(held[0]);
  await heldRead.fulfill({ json: directoryFixture(heldRead.request().url()) });
  // Online coalesces with an in-flight poll; start the failure only after that read settles.
  await waitForAsync(page, async () => {
    const { pageDocContext }: { pageDocContext: DocContext } = await import(String("/js/ui-doc-context.generated.js"));
    return pageDocContext.snapshot().state === "ready";
  });
  assert.ok((await page.locator(".record-row").count()) >= count);
  assert.equal(await page.locator("#searchInput").inputValue(), "Demo");
  h.setFail(true);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.locator("#noticeRegion").getByText("Could not refresh", { exact: true }).waitFor();
  assert.ok((await page.locator(".record-row").count()) >= count);
  assert.equal(await page.locator(".record-empty").count(), 0);
  assert.equal(await page.locator("#searchInput").inputValue(), "Demo");
  h.setFail(false);
  await returnToTab(page);
  await page.waitForFunction(
    () => !document.querySelector("#noticeRegion")?.textContent?.includes("Could not refresh"),
  );
  assert.ok((await page.locator(".record-row").count()) >= count);
  assert.equal(await page.locator("#searchInput").inputValue(), "Demo");
  assert.deepEqual(h.errors, []);
});
test("a new search puts the reader at its first result at once", async (t) => {
  const { page } = await open(t);
  await page.goto(origin + "/vendors?all=true&mode=live", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".record-row");
  const top = await page.evaluate(() => {
    const main = document.getElementById("appMainSlot");
    const input = document.querySelector<HTMLInputElement>("#searchInput");
    if (!main || !input?.form) throw Error("Expected the main slot and the search form");
    main.scrollTo({ top: 1500, behavior: "instant" });
    input.value = "Demo";
    input.form.requestSubmit();
    return scrollY + main.scrollTop;
  });
  assert.equal(top, 0);
});
test("W5 reduced motion stops hover travel and pulse while keeping content visible", async (t) => {
  const { page } = await open(t);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(origin + "/vendors?all=true", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".record-row");
  await page.locator(".record-row").first().hover();
  const style = await page
    .locator(".record-row")
    .first()
    .evaluate((el) => ({
      animation: getComputedStyle(el).animationName,
      transform: getComputedStyle(el).transform,
      opacity: getComputedStyle(el).opacity,
    }));
  assert.deepEqual(style, { animation: "none", transform: "none", opacity: "1" });
  await page.screenshot({ animations: "disabled", path: "out/test-artifacts/w5/reduced-motion.png" });
});

test("W5 Clients sorts by its column names and owner without territory controls", async (t) => {
  const { page, calls } = await open(t);
  await page.goto(origin + "/clients?all=true");
  await page.waitForSelector(".record-row");
  assert.equal(await page.locator("#territoryField").count(), 0);
  for (const sort of ["vertical", "owner", "last_contact", "next_date"]) {
    await page.locator(`[data-column-sort="${sort}"]`).click();
    await page.waitForSelector(`[data-column-sort="${sort}"][aria-pressed="true"]`);
    await settles(() => assert.ok(calls.some((url) => new URL(url).searchParams.get("sort") === sort)));
  }
  await page.locator('[data-owner="joe"]').click();
  await page.waitForFunction(() => document.querySelector("#resultSummary")?.textContent === "31 clients");
});

test("W5 keyboard reaches disclosures and keeps focus across a refresh", async (t) => {
  const { page } = await open(t);
  await page.goto(origin + "/vendors?all=true&mode=live", { waitUntil: "domcontentloaded" });
  await page.locator(".record-row").first().click();
  await page.waitForSelector(".relationship-section");
  await page.locator('[data-details-key="intro-demo-intro"] summary').focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "SUMMARY");
  await page.locator('[data-details-key="entry-demo-entry"] summary').focus();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForTimeout(150);
  assert.equal(
    await page.evaluate(() => document.activeElement?.closest("details")?.dataset.detailsKey),
    "entry-demo-entry",
  );
});
test("W5 Back restores cached query rows while its read is pending", async (t) => {
  const { page } = await open(t);
  await page.goto(origin + "/vendors?all=true&mode=live", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".record-row");
  await page.locator('[data-owner="joe"]').click();
  await page.waitForFunction(() => document.querySelector("#resultSummary")?.textContent.startsWith("31 "));
  await page.locator('[data-owner="dell"]').click();
  await page.waitForFunction(() => document.querySelector(".record-row .row-owner")?.textContent.includes("Dell"));
  const held: Route[] = [];
  await page.route("**/api/v1/business/vendors?**", (r) =>
    new URL(r.request().url()).searchParams.get("owner") === "joe" ? held.push(r) : r.fallback(),
  );
  await page.goBack();
  await settles(async () => {
    assert.equal(await page.locator('[data-owner="joe"]').getAttribute("aria-pressed"), "true");
    assert.equal(
      await page
        .locator(".record-row .row-owner")
        .evaluateAll((rows) => rows.every((row) => row.textContent.includes("Joe"))),
      true,
    );
  });
  for (const r of held) await r.fulfill({ json: directoryFixture(r.request().url()) });
});
test("W5 failed continuous page is visible and polling retries without scroll", async (t) => {
  const { page } = await open(t);
  let fail = true,
    failedPage: Route | undefined;
  // Clients page their list; Vendors read a whole list.
  await page.route("**/api/v1/business/clients?**", (r) => {
    if (new URL(r.request().url()).searchParams.get("page") !== "2" || !fail) return r.fallback();
    failedPage = r;
  });
  await page.goto(origin + "/clients?all=true&mode=live", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".record-row");
  await page.evaluate(() => {
    document.getElementById("listRegion")?.scrollTo(0, 1e6);
    scrollTo(0, 1e6);
  });
  await settles(() => assert.ok(failedPage));
  assert.match(await page.locator("#noticeRegion")[renderedText](), /Loading more/);
  await required(failedPage).fulfill({ status: 503, json: { error: "DEPENDENCY_UNAVAILABLE" } });
  await page.getByText("Could not load more", { exact: true }).waitFor();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  assert.match(await page.locator("#noticeRegion")[renderedText](), /Could not load more/);
  assert.equal(await page.locator(".record-row").count(), 25);
  fail = false;
  await returnToTab(page);
  await page.waitForFunction(() => document.querySelectorAll(".record-row").length >= 50);
});
test("W5 missing original details never displays summary as original", async (t) => {
  const { page } = await open(t);
  await page.route(VENDOR_RECORD, (r) => {
    const p = vendorPayload(r.request().url());
    required(p.record.relationship.recent_entries[0]).detail = null;
    return r.fulfill({ json: p });
  });
  await page.goto(origin + "/vendors?all=true&mode=live", { waitUntil: "domcontentloaded" });
  await page.locator(".record-row").first().click();
  await page.waitForSelector(".relationship-section");
  assert.equal(await page.locator('[data-details-key="entry-demo-entry"]').count(), 0);
});
test("W5 vendor business facts remain visible on the card, with no Stage or Disposition beside the relationship", async (t) => {
  const { page } = await open(t);
  await page.route(VENDOR_RECORD, (r) => {
    const p = vendorPayload(r.request().url());
    p.record.verticals = ["Synthetic specialist vertical"];
    return r.fulfill({ json: p });
  });
  await page.goto(origin + "/vendors?all=true&mode=live", { waitUntil: "domcontentloaded" });
  await page.locator(".record-row", { hasText: "Demo Partner 01" }).click();
  await page.waitForSelector(".relationship-section");
  const body = await page.locator("#recordBody")[renderedText]();
  for (const value of ["Synthetic specialist vertical", "Banking"]) assert.ok(body.includes(value), value);
  assert.doesNotMatch(body, /Stage|Disposition|Warm/);
});
for (const width of [1440, 390])
  test(`vendor Conversations show newest notes first at ${width}px`, async (t) => {
    const h = await open(t, width),
      { page } = h;
    await page.route(VENDOR_RECORD, (r) => {
      const payload = vendorPayload(r.request().url());
      payload.record.relationship.recent_entries = [
        {
          id: "undated",
          kind: "note",
          when: null,
          summary: "Synthetic undated conversation",
          detail: "Synthetic undated original",
        },
        {
          id: "earlier",
          kind: "note",
          when: "2026-10-01T12:00:00.000001Z",
          summary: "Synthetic earlier conversation",
          detail: "Synthetic earlier original",
        },
        {
          id: "latest",
          kind: "note",
          when: "2026-10-01T07:00:00.000002-05:00",
          summary: "Synthetic latest conversation",
          detail: "Synthetic latest original",
        },
      ];
      return r.fulfill({ json: payload });
    });
    await page.goto(origin + "/vendors?all=true&mode=live");
    await page.locator(".record-row").first().click();
    const conversations = page
      .locator(".record-section")
      .filter({ has: page.getByRole("heading", { name: "Conversations", exact: true }) });
    await conversations.waitFor();
    assert.deepEqual(await conversations.locator(".note-summary").allTextContents(), [
      "Synthetic latest conversation",
      "Synthetic earlier conversation",
      "Synthetic undated conversation",
    ]);
    await conversations.locator('[data-details-key="entry-latest"] summary').click();
    assert.equal(await conversations.locator(".entry-detail").first().textContent(), "Synthetic latest original");
    assert.equal(await conversations.locator("li").last().locator("time").count(), 0);
    assert.equal(await conversations.locator("time").count(), 2);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.errors, []);
  });

for (const kind of ["introduced", "can_introduce"])
  test(`vendor ${kind} notes show dated introductions newest first`, async (t) => {
    const h = await open(t),
      { page } = h;
    await page.route(VENDOR_RECORD, (r) => {
      const payload = vendorPayload(r.request().url());
      payload.record.relationship.introductions = [
        { id: "undated", occurred_at: null, note: "Synthetic undated introduction" },
        { id: "earlier", occurred_at: "2026-09-20", note: "Synthetic earlier introduction" },
        { id: "latest", occurred_at: "2026-09-29", note: "Synthetic latest introduction" },
      ].map((item) => ({ ...item, kind, from_name: "Demo Partner", to_name: "Demo Practice", via_party: null }));
      return r.fulfill({ json: payload });
    });
    await page.goto(origin + "/vendors?all=true&mode=live");
    await page.locator(".record-row").first().click();
    const network = page.locator(".network-grid");
    await network.waitFor();
    assert.deepEqual(await network.locator(".note-summary").allTextContents(), [
      "Synthetic latest introduction",
      "Synthetic earlier introduction",
      "Synthetic undated introduction",
    ]);
    assert.equal(
      await network.locator('[data-details-key="intro-latest"] .entry-detail').textContent(),
      "Synthetic latest introduction",
    );
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.errors, []);
  });
for (const dataset of ["clients", "vendors"])
  test(`${dataset} record panel shows no deal evidence block`, async (t) => {
    const { page, errors } = await open(t);
    await page.goto(`${origin}/${dataset}?all=true`);
    await page.locator(".record-row .row-name").first().click();
    await page.waitForFunction(() => {
      const text = document.querySelector("#recordBody")?.textContent.trim();
      return text && !/loading/i.test(text);
    });
    assert.equal(await page.locator("#recordBody .correspondence-evidence").count(), 0);
    assert.doesNotMatch(
      await page.locator("#recordBody")[renderedText](),
      /Email threads|Meetings unavailable|Refresh deal|Retry evidence/,
    );
    assert.deepEqual(errors, []);
  });

for (const dataset of ["clients", "vendors"])
  test(`${dataset} record panel labels the owner`, async (t) => {
    const { page, errors } = await open(t);
    await page.goto(`${origin}/${dataset}?all=true`);
    await page
      .locator(".record-row", { has: page.locator(".row-owner", { hasText: "Joe" }) })
      .first()
      .click();
    const tone = page.locator("#recordPanel .record-tone").filter({ hasText: "Owner" });
    await tone.waitFor();
    assert.match(await tone[renderedText](), /Owner\s+Joe/);
    const [owner, fact] = await page.evaluate(() =>
      ["#recordPanel .record-tone .fact-label", "#recordBody .record-field dt"].map((selector) => {
        const element = document.querySelector(selector);
        if (!element) throw Error(`Expected ${selector}`);
        return getComputedStyle(element).color;
      }),
    );
    assert.equal(owner, fact, "the label reads like the other facts");
    assert.deepEqual(errors, []);
  });

for (const width of [390, 820, 1440])
  for (const theme of ["light", "dark"]) {
    test(`Clients show recorded facts and open activity at ${width}px in ${theme}`, async (t) => {
      const touch = width < 1024;
      const recordRole = touch ? "dialog" : "complementary";
      const { page, errors } = await open(t, width, touch);
      await page.addInitScript((theme) => localStorage.setItem("dealroom-theme", theme), theme);
      const id = "00000000-0000-4000-8000-000000000001";
      const deal = { id: "00000000-0000-4000-8000-000000000071", name: "Demo expansion" };
      const url = "/deals?deal=" + deal.id;
      const note =
        "The practice is reviewing three possible spaces. ".repeat(12) +
        "The last sentence stays whole. (Notes/Demo.md)";
      const listContracts: (string | null)[] = [];
      const recordContracts: (string | null)[] = [];
      await page.route("**/api/v1/business/clients**", async (route) => {
        const requestUrl = new URL(route.request().url());
        const contract = requestUrl.searchParams.get("contract");
        if (requestUrl.pathname === "/api/v1/business/clients") listContracts.push(contract);
        else recordContracts.push(contract);
        // The fixture is declared as a loose record; a clients read carries a record or a page of rows.
        const json = directoryFixture(route.request().url()) as ClientPayload;
        if (json.record?.id === id)
          Object.assign(json.record, {
            active_deals: [deal],
            acquisition_source: "cold_outreach",
            phone: "+12025550101 x45",
            cell: "+442079460123",
            notes: note,
          });
        if (json.record?.name === "Demo Practice 02")
          Object.assign(json.record, {
            name: "1234",
            vertical: "12345; Demo City",
            city: "FL",
            notes: "202-555-0100",
            acquisition_source: "not_recorded",
            acquisition_detail:
              "Existing active Salesforce opportunity imported; original acquisition source unavailable.",
          });
        if (json.page === 1) {
          Object.assign(required(json.rows?.[0]), { active_deals: [deal] });
          Object.assign(required(json.rows?.[1]), {
            name: "1234",
            recorded_status_active_pipeline: false,
            vertical: "12345; Demo City",
            city: "FL",
            state: null,
            deal_type: null,
          });
        }
        await route.fulfill({ json });
      });
      // The card names each deal from the engine's read of the client's deals.
      await page.route("**/api/engine/clients/*/deals", (route) =>
        route.fulfill({
          json: {
            deals: route.request().url().includes(id)
              ? [
                  {
                    ...deal,
                    phase: "touring",
                    phase_label: "Touring",
                    open: true,
                    closed_on: null,
                    owner: "joe",
                    vendors: [],
                    introductions: [],
                  },
                ]
              : [],
          },
        }),
      );
      await page.route("**/mcp", async (route) => {
        const { name, arguments: args } = catchUpCall(route);
        if (name !== "find-and-catch-up") return route.fallback();
        const entries = [
          {
            verb: "email",
            email_subject: "Re: Fwd: Lease update",
            summary: "Email from Demo Practice 01: Re: Fwd: Lease update",
            deal_id: deal.id,
            detail: "The updated lease is ready.",
          },
          { verb: "email", summary: "Email from demo@example.test: (no subject)", detail: "The saved email body." },
          { verb: "call", summary: "Called about timing", actor: "agent" },
          {
            verb: "email",
            email_subject: "Earlier lease update",
            summary: "Email from Demo Practice 01: Earlier lease update",
            deal_id: deal.id,
            detail: "The first lease draft is ready.",
          },
          { verb: "note", summary: "Earlier note" },
        ];
        await route.fulfill({
          json: {
            jsonrpc: "2.0",
            id: 1,
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    state: "completed",
                    match: { target: args.ref },
                    catch_up: {
                      timeline: entries.reverse().map((entry, index) => ({
                        entry_kind: "activity",
                        occurred_at: `2026-09-${19 + index}T15:00:00Z`,
                        actor: "old_system",
                        ...entry,
                      })),
                    },
                  }),
                },
              ],
            },
          },
        });
      });
      await page.goto(origin + "/clients?all=true&mode=live");
      await page.waitForSelector(".record-row");
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      const first = page.locator(".record-row", { hasText: "Demo Practice 01" });
      // A phone's two-line row leaves the open deals to the record.
      if (!touch)
        assert.equal(await page.getByRole("link", { name: deal.name, exact: true }).getAttribute("href"), url);
      assert.match(await first[renderedText](), /Primary care/);
      assert.doesNotMatch(
        await page.locator("#listRegion")[renderedText](),
        /Not in the active pipeline|Not recorded:/,
      );
      await page.screenshot({
        animations: "disabled",
        path: `out/test-artifacts/w5/clients-list-${width}-${theme}.png`,
      });
      await first.click();
      const panel = page.getByRole(recordRole, { name: /Demo Practice 01/ });
      assert.equal(await panel.getByRole("link", { name: deal.name, exact: true }).getAttribute("href"), url);
      assert.match(await panel[renderedText](), /How found\s+Cold outreach/);
      assert.match(await panel[renderedText](), /\(202\) 555-0101 x45/);
      assert.match(await panel[renderedText](), /\+442079460123/);
      assert.equal(await panel.locator("#recordBody").getByText("Details", { exact: true }).count(), 0);
      assert.doesNotMatch(await panel[renderedText](), /Internal reference|Notes\/Demo\.md/);
      await page.screenshot({
        animations: "disabled",
        path: `out/test-artifacts/w5/clients-drawer-${width}-${theme}.png`,
      });
      await panel.getByText("More", { exact: true }).click();
      assert.match(await panel[renderedText](), /The last sentence stays whole\./);
      const activity = panel.getByRole("region", { name: "Recent activity" });
      const linkedEmail = activity.getByRole("listitem").first();
      assert.equal(await linkedEmail.getByRole("link")[renderedText](), "Lease update from Client");
      assert.equal(await linkedEmail.locator(".activity-when")[renderedText](), "on Sep 23");
      assert.equal(await linkedEmail.getByRole("link", { name: "Lease update from Client" }).getAttribute("href"), url);
      assert.equal(await linkedEmail.getByText("The updated lease is ready.").isVisible(), false);
      const readEmail = linkedEmail.getByText("Read email", { exact: true });
      assert.equal(await readEmail.isVisible(), true);
      await readEmail.scrollIntoViewIfNeeded();
      const disclosureStyle = (el: Element) => ({
        display: getComputedStyle(el).display,
        marker: getComputedStyle(el).listStyleType,
        height: el.getBoundingClientRect().height,
      });
      const summary = await readEmail.evaluate(disclosureStyle);
      assert.equal(summary.display, "list-item");
      assert.equal(summary.marker, "disclosure-closed");
      if (touch) assert.ok(summary.height >= 44);
      await readEmail.press("Enter");
      assert.equal(await linkedEmail.getByText("Re: Fwd: Lease update", { exact: true }).isVisible(), true);
      assert.match(await linkedEmail.locator("details")[renderedText](), /Demo Practice 01/);
      assert.equal(await linkedEmail.locator("details time").getAttribute("datetime"), "2026-09-23T15:00:00Z");
      assert.equal(await linkedEmail.getByText("The updated lease is ready.").isVisible(), true);
      const recent = await activity[renderedText]();
      assert.doesNotMatch(
        recent,
        /demo@example\.test|old_system|· agent|Imported from prior records|Written by the assistant|\(no subject\)/,
      );
      assert.match(recent, /Written by Doc/);
      assert.equal(await activity.getByText("Earlier note").isVisible(), false);
      assert.equal(await activity.getByText("The saved email body.").isVisible(), false);
      await activity.getByText("Email without a subject", { exact: true }).click();
      assert.equal(await activity.getByText("The saved email body.").isVisible(), true);
      const showAll = activity.locator("summary").filter({ has: page.getByText("Show all", { exact: true }) });
      const olderEmail = showAll.locator("..").getByText("Read email", { exact: true });
      assert.equal(await olderEmail.isVisible(), false);
      await showAll.scrollIntoViewIfNeeded();
      const showAllStyle = await showAll.evaluate(disclosureStyle);
      assert.equal(showAllStyle.display, "flex");
      if (touch) assert.ok(showAllStyle.height >= 44);
      await showAll.click();
      assert.equal(await activity.getByText("Earlier note").isVisible(), true);
      await olderEmail.scrollIntoViewIfNeeded();
      const nested = await olderEmail.evaluate(disclosureStyle);
      assert.equal(nested.display, "list-item", "Read email inside Show all keeps its native disclosure");
      assert.equal(nested.marker, "disclosure-closed");
      if (touch) assert.ok(nested.height >= 44);
      await page.screenshot({
        animations: "disabled",
        path: `out/test-artifacts/w5/clients-activity-${width}-${theme}.png`,
      });
      await panel.getByRole("button", { name: "Close record", exact: true }).click();
      await page.getByRole("link", { name: /^1234/ }).click();
      const unchanged = page.getByRole(recordRole, { name: "1234", exact: true });
      await unchanged.getByText(/How found/).waitFor();
      assert.doesNotMatch(await unchanged[renderedText](), /Imported from Salesforce|Old system|Internal reference/);
      assert.match(await unchanged[renderedText](), /How found\s+Not recorded/);
      assert.match(await unchanged[renderedText](), /Source details\s+Not recorded/);
      assert.match(await unchanged[renderedText](), /12345; Demo City/);
      assert.match(await unchanged[renderedText](), /202-555-0100/);
      assert.equal(await unchanged.getByRole("link", { name: deal.name, exact: true }).count(), 0);
      assert.ok(listContracts.length >= 1 && listContracts.every((value) => value === "vendor-directory.v2"));
      assert.ok(recordContracts.length >= 2 && recordContracts.every((value) => value === "vendor-directory.v3"));
      await unchanged.getByRole("button", { name: "Close record", exact: true }).click();
      if (touch) await first.click();
      const dealLink = (touch ? panel : page).getByRole("link", { name: deal.name, exact: true });
      await Promise.all([page.waitForURL("**" + url), dealLink.click()]);
      assert.deepEqual(errors, []);
    });
  }

for (const width of [390, 1440])
  test(`vendor conversation provenance is hidden at ${width}px`, async (t) => {
    const { page, errors } = await open(t, width);
    await page.route(VENDOR_RECORD, (r) => {
      const payload = vendorPayload(r.request().url());
      payload.record.relationship.recent_entries = [
        {
          id: "plain",
          kind: "note",
          when: "2026-03-02T12:00:00Z",
          summary: "Met Alex — recovered from Alex's CARR calendar history",
          detail:
            "Met Alex — recovered from Alex's CARR calendar history\n\nMarch 2, 2026 from the historical CARR calendar read",
        },
      ];
      return r.fulfill({ json: payload });
    });
    await page.goto(origin + "/vendors?all=true&mode=live");
    await page.locator(".record-row").first().click();
    const conversation = page.locator('[data-details-key="entry-plain"]');
    await conversation.locator("summary").click();
    assert.equal(await conversation.locator(".entry-detail")[renderedText](), "Met Alex");
    assert.equal(await conversation.locator("..").locator(".note-summary")[renderedText](), "Met Alex");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({
      animations: "disabled",
      path: `out/test-artifacts/w5/vendor-plain-conversation-${width}.png`,
    });
    assert.deepEqual(errors, []);
  });

for (const width of [390, 1440])
  test(`vendor keyboard traversal stays visible under the sticky headings at ${width}px`, async (t) => {
    const { page } = await open(t, width);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const recording: { research: unknown } = JSON.parse(
      await readFile(new URL("./fixtures/vendor-meetings/recordings.json", import.meta.url), "utf8"),
    );
    await page.route("**/mcp", (r) =>
      r.fulfill({
        json: {
          jsonrpc: "2.0",
          id: 1,
          result: { content: [{ type: "text", text: JSON.stringify(recording.research) }] },
        },
      }),
    );
    await page.goto(origin + "/vendors?all=true&mode=live");
    await page.locator(".record-row").first().waitFor();
    await page.evaluate(() => {
      document.getElementById("listRegion")?.scrollTo(0, 1e6);
      scrollTo(0, 1e6);
    });
    await page.waitForFunction(() => document.querySelectorAll(".record-row").length >= 50);
    await page.evaluate(() => {
      document.getElementById("listRegion")?.scrollTo(0, 1e6);
      scrollTo(0, 1e6);
    });
    await page.waitForFunction(() => document.querySelectorAll(".record-row").length === 62);
    await page.clock.fastForward(50);
    const targets = ".record-row, .record-item > [data-quick-menu]";
    const expected = await page.locator(targets).evaluateAll((els) => els.map((el) => el.id));
    assert.equal(expected.length, 124, "each of the 62 vendors has a link and Quick actions");
    await page.locator("#searchInput").focus();
    for (const key of ["Tab", "Shift+Tab"]) {
      const forward = key === "Tab";
      const seen: string[] = [];
      for (let i = 0; i < expected.length + 60; i++) {
        const state = await page.evaluate((selector) => {
          const el = document.activeElement;
          if (!el) throw Error("Expected a focused element");
          if (!el.matches(selector)) return { id: el.id };
          const item = el.closest(".record-item");
          if (!item) throw Error("Expected a record item");
          // A phone row's link is display: contents, so its row stands in for its box.
          const box = (el.getBoundingClientRect().height ? el : item).getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return {
            id: el.id,
            top: box.top,
            bottom: box.bottom,
            height: innerHeight,
            hit: item.contains(hit),
          };
        }, targets);
        if (state.hit !== undefined) {
          seen.push(state.id);
          assert.ok(state.top >= 0 && state.bottom <= state.height && state.hit, JSON.stringify(state));
        }
        if (state.id === (forward ? expected.at(-1) : "searchInput") && seen.length > 0) break;
        await page.keyboard.press(key);
      }
      assert.deepEqual(seen, forward ? expected : expected.toReversed());
    }
    await page.locator("#searchInput").fill("Demo Partner 02");
    await page.clock.fastForward(400);
    await page.waitForFunction(() => document.querySelectorAll(".record-row").length === 1);
    await page.locator(".record-row").click();
    await page.getByRole(width < 768 ? "dialog" : "complementary", { name: "Demo Partner 02" }).waitFor();
  });

test("Clients can retry unavailable activity and retain keyboard focus", async (t) => {
  const { page } = await open(t, 390);
  const requests: unknown[] = [],
    release = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  await page.route("**/mcp", async (route) => {
    const { name, arguments: args } = catchUpCall(route);
    if (name !== "find-and-catch-up") return route.fallback();
    requests.push(args.ref);
    if (requests.length === 2) {
      started.resolve();
      await release.promise;
    }
    if (requests.length <= 2) return route.fulfill({ status: 503, body: "Unavailable" });
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                state: "completed",
                match: { target: args.ref },
                catch_up: {
                  timeline: [
                    {
                      entry_kind: "activity",
                      verb: "note",
                      summary: "Recovered history",
                      occurred_at: "2026-09-20T15:00:00Z",
                    },
                  ],
                },
              }),
            },
          ],
        },
      },
    });
  });
  await page.goto(origin + "/clients?all=true&mode=live");
  await page.locator(".record-row", { hasText: "Demo Practice 01" }).click();
  const panel = page.getByRole("dialog", { name: /Demo Practice 01/ });
  const activity = panel.getByRole("region", { name: "Recent activity" });
  await activity.locator('[data-state="unavailable"]').waitFor();
  assert.equal(await activity.locator('[data-state="unavailable"]').isVisible(), true, "Activity is unavailable");
  const retry = activity.getByRole("button", { name: "Retry" });
  assert.equal(await retry.isVisible(), true, "Unavailable activity offers a visible Retry button");
  await retry.focus();
  await page.keyboard.press("Enter");
  await started.promise;
  assert.equal(await activity.evaluate((el) => el.contains(document.activeElement)), true);
  release.resolve();
  await retry.waitFor();
  assert.equal(await retry.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press("Enter");
  await activity.getByText("Recovered history").waitFor();
  assert.equal(await panel.isVisible(), true);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[1], requests[0]);
  assert.deepEqual(requests[2], requests[0]);
});

test("A late activity retry cannot paint another client", async (t) => {
  const { page } = await open(t);
  const pending = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>();
  t.after(() => pending.resolve());
  await page.route(/ui-workspace-business\.generated\.js/, async (route) => {
    const response = await route.fetch();
    const original = await readFile(new URL("../js/ui-workspace-business.generated.js", import.meta.url), "utf8");
    // The activity read's settle follows its businessActivity doc ticket in the built module.
    const source = original.replace(
      /("businessActivity",\[\{dataset:\w+\.dataset,id:\w+\}\]\):null,\w+=\w+=>\{)/,
      "$1window.activitySettles=(window.activitySettles||0)+1;",
    );
    assert.notEqual(source, original, "the activity settle is instrumented");
    await route.fulfill({ response, body: source });
  });
  let reads = 0;
  await page.route("**/mcp", async (route) => {
    const { name, arguments: args } = catchUpCall(route);
    if (name !== "find-and-catch-up") return route.fallback();
    const read = ++reads;
    if (read === 1) return route.fulfill({ status: 503, body: "Unavailable" });
    if (read === 2) {
      started.resolve();
      await pending.promise;
    }
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                state: "completed",
                match: { target: args.ref },
                catch_up: {
                  timeline: [
                    {
                      entry_kind: "activity",
                      verb: "note",
                      summary: read === 2 ? "Earlier client history" : "Current client history",
                      occurred_at: "2026-09-20T15:00:00Z",
                    },
                  ],
                },
              }),
            },
          ],
        },
      },
    });
  });
  await page.goto(origin + "/clients?all=true&mode=live");
  await page.locator(".record-row .row-name", { hasText: "Demo Practice 01" }).click();
  const activity = page
    .getByRole("complementary", { name: /Demo Practice 01/ })
    .getByRole("region", { name: "Recent activity" });
  await activity.locator('[data-state="unavailable"]').waitFor();
  assert.equal(await activity.locator('[data-state="unavailable"]').isVisible(), true, "Activity is unavailable");
  const retry = activity.getByRole("button", { name: "Retry" });
  assert.equal(await retry.isVisible(), true, "Unavailable activity offers a visible Retry button");
  await retry.click();
  await started.promise;
  await page.keyboard.press("Escape");
  await page.locator(".record-row .row-name", { hasText: "Demo Practice 02" }).click();
  const second = page.getByRole("complementary", { name: /Demo Practice 02/ });
  await second.getByText("Current client history").waitFor();
  pending.resolve();
  await page.waitForFunction(() => (window.activitySettles ?? 0) >= 3);
  assert.equal(await second.isVisible(), true);
  assert.equal(await second.getByText("Earlier client history").count(), 0);
  assert.equal(await second.getByText("Current client history").count(), 1);
});

test("vendor conversations and partnership use the recorded role and Chicago day", async (t) => {
  const { page } = await open(t);
  const original = "Email from Demo Partner 01: Fwd: Re: 1 Demo Plaza - HVAC quote";
  await page.route("**/mcp", (route) => {
    const { name, arguments: args } = catchUpCall(route);
    if (name !== "find-and-catch-up") return route.fallback();
    const timeline = [
      {
        verb: "email",
        summary: original,
        email_line: "1 Demo Plaza - HVAC quote from Vendor",
        occurred_at: "2026-10-01T04:59:00Z",
      },
    ];
    const text = JSON.stringify({ state: "completed", match: { target: args.ref }, catch_up: { timeline } });
    return route.fulfill({ json: { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } } });
  });
  await page.route(VENDOR_RECORD, (route) => {
    const payload = vendorPayload(route.request().url());
    const stats = payload.record.relationship;
    const entry = required(stats.recent_entries[0]);
    entry.summary = stats.last_contact_note = original;
    entry.when = stats.last_contacted_at = "2026-10-01T04:59:00Z";
    return route.fulfill({ json: payload });
  });
  await page.goto(origin + "/vendors?all=true&mode=live");
  await page.locator(".record-row", { hasText: "Demo Partner 01" }).click();
  const conversation = page.locator('[data-vendor-entry="demo-entry"]');
  const partnership = page.locator(".relationship-section");
  assert.equal(await page.locator("#recordActivity .activity-what")[renderedText](), "HVAC quote from Vendor");
  assert.equal(await page.locator("#recordActivity time")[renderedText](), "yesterday");
  assert.equal(await conversation.locator(".note-summary")[renderedText](), "HVAC quote from Vendor");
  assert.equal(await conversation.locator("time").first()[renderedText](), "yesterday");
  assert.equal(await partnership.locator(".note-summary")[renderedText](), "HVAC quote from Vendor");
  assert.match(await partnership[renderedText](), /yesterday/);
  await conversation.locator("summary").click();
  assert.ok((await conversation.locator("details")[renderedText]()).includes(original));
  assert.match(await conversation.locator("details")[renderedText](), /Original synthetic email/);
});

test("a filed vendor email opens its exact mailbox transcript from Conversations", async (t) => {
  const { page } = await open(t);
  const id = "00000000-0000-4000-8000-000000000055";
  const lastLine = "The side entrance works after four.";
  await page.route(VENDOR_RECORD, (route) => {
    const payload = vendorPayload(route.request().url());
    payload.record.relationship.recent_entries = [
      {
        id,
        kind: "email",
        summary: "Site visit reminder",
        when: "2026-10-01T16:00:00Z",
        detail: null,
      },
    ];
    return route.fulfill({ json: payload });
  });
  await page.route(`**/api/engine/vendors/*/emails/${id}`, (route) =>
    route.fulfill({
      json: {
        subject: "Site visit reminder",
        thread: [{ activity_id: id, happened_at: "2026-10-01T16:00:00Z", body: `Call the designer.\n${lastLine}` }],
      },
    }),
  );
  await page.goto(origin + "/vendors?all=true&mode=live");
  await page.locator(".record-row", { hasText: "Demo Partner 01" }).click();
  const entry = page.locator(`[data-vendor-entry="${id}"]`);
  await entry.waitFor();
  assert.doesNotMatch(await entry[renderedText](), /side entrance/);
  assert.match(
    required(await entry.getByRole("link").getAttribute("href", { timeout: 1_500 })),
    new RegExp(`[?&]email=${id}(?:&|$)`),
  );
  await entry.getByRole("link").click();
  await entry.getByText(lastLine, { exact: false }).waitFor();
});

for (const dataset of ["clients", "vendors"] as const) {
  test(`${dataset} keeps the loaded list visible with a quiet retry notice when a background refresh fails, then recovers`, async (t) => {
    const h = await open(t);
    const { page } = h;
    let mode: "ok" | "503" | "abort" | "updated" = "ok";
    let listReads = 0;
    const updatedName = dataset === "clients" ? "Demo Updated Practice" : "Demo Updated Partner";
    await page.route(`**/api/v1/business/${dataset}**`, (route) => {
      const url = new URL(route.request().url());
      if (
        url.pathname !== `/api/v1/business/${dataset}` ||
        (url.searchParams.has("tiles") && !url.searchParams.has("check_in"))
      )
        return route.fallback();
      listReads++;
      if (mode === "503") return route.fulfill({ status: 503, json: { error: "DEPENDENCY_UNAVAILABLE" } });
      if (mode === "abort") return route.abort("failed");
      // The synthetic fixture returns a list payload with rows for directory list routes.
      const payload = directoryFixture(route.request().url()) as ClientPayload;
      if (mode === "updated" && payload.rows?.[0]) {
        payload.rows[0] = { ...payload.rows[0], name: updatedName };
      }
      return route.fulfill({ json: payload });
    });

    await page.goto(`${origin}/${dataset}?all=true&mode=live`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".record-row");
    const initialCount = await page.locator(".record-row").count();
    assert.ok(initialCount > 0);
    assert.equal(await page.locator("#noticeRegion").textContent(), "");

    mode = "503";
    const beforePoll = listReads;
    await returnToTab(page);
    await settles(() => assert.ok(listReads > beforePoll));
    const notice = page.locator("#noticeRegion");
    await notice.getByText("Could not refresh", { exact: true }).waitFor();
    assert.match(await notice[renderedText](), /Showing the last loaded list\./);
    assert.doesNotMatch(await notice[renderedText](), /automatically/i, "nothing retries on a clock");
    assert.equal(await notice.locator("[data-retry='list']").count(), 1);
    assert.equal(await page.locator(".record-row").count(), initialCount);
    assert.equal(await page.locator(".record-empty").count(), 0);
    assert.equal(
      await page.evaluate(async () => {
        const { pageDocContext }: { pageDocContext: DocContext } = await import(
          String("/js/ui-doc-context.generated.js")
        );
        return pageDocContext.snapshot().state;
      }),
      "unavailable",
    );

    if (dataset === "clients") {
      mode = "abort";
      const beforeAbort = listReads;
      await notice.locator("[data-retry='list']").click();
      await settles(() => assert.ok(listReads > beforeAbort));
      await notice.getByText("Could not refresh", { exact: true }).waitFor();
      assert.equal(await page.locator(".record-row").count(), initialCount);
      assert.equal(await page.locator(".record-empty").count(), 0);
    }

    mode = "updated";
    const beforeRecover = listReads;
    if (dataset === "clients") {
      await notice.locator("[data-retry='list']").click();
    } else {
      await returnToTab(page);
    }
    await settles(() => assert.ok(listReads > beforeRecover));
    await page.locator(".record-row", { hasText: updatedName }).waitFor();
    await page.waitForFunction(() => document.querySelector("#noticeRegion")?.textContent?.trim() === "");
    assert.equal(await page.locator(".record-row").count(), initialCount);
    assert.equal(
      await page.evaluate(async () => {
        const { pageDocContext }: { pageDocContext: DocContext } = await import(
          String("/js/ui-doc-context.generated.js")
        );
        return pageDocContext.snapshot().state;
      }),
      "ready",
    );
    assert.deepEqual(h.errors, []);
  });
}

test("Clients clears all rows and signs out immediately when a background refresh returns 401", async (t) => {
  const h = await open(t);
  const { page } = h;
  let unauthorized = false;
  await page.route("**/api/v1/business/clients**", (route) => {
    const url = new URL(route.request().url());
    if (
      !unauthorized ||
      url.pathname !== "/api/v1/business/clients" ||
      (url.searchParams.has("tiles") && !url.searchParams.has("check_in"))
    )
      return route.fallback();
    return route.fulfill({ status: 401, json: { error: "AUTHENTICATION_REQUIRED" } });
  });

  await page.goto(`${origin}/clients?all=true`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".record-row");
  assert.ok((await page.locator(".record-row").count()) > 0);

  unauthorized = true;
  await returnToTab(page);
  await page.locator(".record-empty").getByText("Your session has ended", { exact: true }).waitFor();
  assert.equal(await page.locator(".record-row").count(), 0);
  assert.equal(await page.locator("#noticeRegion").textContent(), "");
  assert.equal(await page.locator("#resultSummary").textContent(), "Signed out");
  assert.deepEqual(h.errors, []);
});

test("Clients clears all rows and shows the refusal state when a background refresh returns 403", async (t) => {
  const h = await open(t);
  const { page } = h;
  let refused = false;
  await page.route("**/api/v1/business/clients**", (route) => {
    const url = new URL(route.request().url());
    if (
      !refused ||
      url.pathname !== "/api/v1/business/clients" ||
      (url.searchParams.has("tiles") && !url.searchParams.has("check_in"))
    )
      return route.fallback();
    return route.fulfill({ status: 403, json: { error: "AUTHORIZATION_REFUSED" } });
  });

  await page.goto(`${origin}/clients?all=true`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".record-row");
  assert.ok((await page.locator(".record-row").count()) > 0);

  refused = true;
  await returnToTab(page);
  await page.locator(".record-empty").getByText("This did not load", { exact: true }).waitFor();
  assert.match(
    await page.locator(".record-empty")[renderedText](),
    /This account is not allowed to see these records\./,
  );
  assert.equal(await page.locator(".record-row").count(), 0);
  assert.equal(await page.locator("#noticeRegion").textContent(), "");
  assert.equal(await page.locator("#resultSummary").textContent(), "Nothing loaded");
  assert.deepEqual(h.errors, []);
});

for (const refusedRead of ["list", "counts"] as const) {
  test(`Clients practice tile clears all rows and shows the refusal state when a background ${refusedRead} read returns 403`, async (t) => {
    const h = await open(t);
    const { page } = h;
    let refused = false;
    await page.route("**/api/v1/business/clients**", (route) => {
      const url = new URL(route.request().url());
      if (!refused || url.pathname !== "/api/v1/business/clients") return route.fallback();
      const isTiles = url.searchParams.get("tiles") === "true";
      if (refusedRead === "counts" ? !isTiles : isTiles) return route.fallback();
      return route.fulfill({ status: 403, json: { error: "AUTHORIZATION_REFUSED" } });
    });

    await page.goto(`${origin}/clients?tile=dental`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".record-row");
    assert.equal(await page.locator(".record-row").count(), 25);

    refused = true;
    await returnToTab(page);
    await page.locator(".record-empty").getByText("This did not load", { exact: true }).waitFor();
    assert.match(
      await page.locator(".record-empty")[renderedText](),
      /This account is not allowed to see these records\./,
    );
    assert.equal(await page.locator(".record-row").count(), 0);
    assert.equal(await page.locator("#noticeRegion").textContent(), "");
    assert.equal(await page.locator("#resultSummary").textContent(), "Nothing loaded");
    assert.deepEqual(h.errors, []);
  });
}

test("Clients initial load failure still shows the full error state", async (t) => {
  const h = await open(t);
  const { page } = h;
  h.setFail(true);

  await page.goto(`${origin}/clients?all=true`, { waitUntil: "domcontentloaded" });
  await page.locator(".record-empty").getByText("This did not load", { exact: true }).waitFor();
  assert.equal(await page.locator(".record-row").count(), 0);
  assert.equal(await page.locator("#noticeRegion").textContent(), "");
  assert.equal(await page.locator("#resultSummary").textContent(), "Nothing loaded");
  assert.deepEqual(h.errors, []);
});
