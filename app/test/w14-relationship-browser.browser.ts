import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import axe from "axe-core";
import type { Page } from "playwright";
import { isUiAsset, uiAssets } from "../scripts/ui-bundle.ts";
import { relationshipNetworkFixture } from "../src/ui/js/relationship-network-fixture.ts";
import { animationsSettled, chromium, returnToTab } from "./browser-harness.ts";
import { required } from "./test-values.ts";

type WireNode = { id: string; name: string; kind: string; [field: string]: unknown };
type WireEdge = { id: string; from: string; to: string; via?: string | null; [field: string]: unknown };
type WirePayload = {
  nodes: WireNode[];
  edges: WireEdge[];
  suggestions: { id: string; [field: string]: unknown }[];
  referrals: { node_id: string; [field: string]: unknown }[];
  [field: string]: unknown;
};
declare const window: Window & typeof globalThis & { axe: Pick<typeof axe, "run"> };

const renderedText = "innerText";

const root = new URL("../", import.meta.url);
const assets = await uiAssets((path) => readFile(new URL(path, root)));
async function open(t: TestContext, width = 1440) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 1000 },
  });
  await page.clock.install({ time: new Date() });
  const errors: string[] = [],
    verbs: string[] = [];
  let mode = "ok",
    version = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (r) => {
    const url = new URL(r.request().url());
    if (url.origin !== "http://localhost") return r.abort();
    if (url.pathname === "/api/v1/business/relationships") {
      if (mode === "auth")
        return r.fulfill({
          status: 401,
          json: { error: "AUTHENTICATION_REQUIRED" },
        });
      if (mode === "fail")
        return r.fulfill({
          status: 503,
          json: { error: "DEPENDENCY_UNAVAILABLE" },
        });
      const payload: WirePayload = relationshipNetworkFixture(await page.evaluate(() => new Date().toISOString()));
      if (mode.startsWith("without:")) {
        const id = mode.slice("without:".length);
        payload.nodes = payload.nodes.filter((node) => id !== "*" && node.id !== id);
        payload.edges = payload.edges.filter((edge) => id !== "*" && ![edge.from, edge.to, edge.via].includes(id));
        payload.suggestions = payload.suggestions.filter((row) => payload.edges.some((edge) => edge.id === row.id));
        payload.referrals = payload.referrals.filter((row) => id !== "*" && row.node_id !== id);
      }
      if (version) required(payload.nodes[0]).summary = "Demo refreshed summary";
      if (mode === "vendor-trade") {
        required(payload.nodes[0]).vendor_type = "Lender";
        required(payload.nodes[0]).also_client = true;
        payload.nodes.push({
          id: "party:demo-title",
          name: "Demo Title Services",
          kind: "vendor",
          vendor_type: "Title",
          verticals: [],
        });
      }
      if (mode === "malformed") required(payload.edges[0]).from = "missing";
      if (mode === "territory") required(payload.nodes[0]).territory = 123;
      if (mode === "labels") {
        required(payload.nodes[0]).name = "Demo Healthcare Lending North Partners";
        required(payload.nodes[0]).territory = "Demo Northern Coastal Territory";
        required(payload.nodes.find((n) => n.kind === "deal")).name = JSON.stringify({
          value: "Demo Dental Relocation",
        });
      }
      if (mode === "duplicate") required(payload.edges[0]).detail = required(payload.edges[0]).summary;
      if (mode === "connections" || mode === "reciprocal" || mode === "connection-ties") {
        const contact: WireNode = {
          id: "party:demo-contact",
          name: "Demo Contact (TBD)",
          kind: "contact",
          verticals: [],
        };
        payload.nodes.push(contact, { ...contact, id: "party:demo-isolated", name: "Demo Isolated" });
        const tied = mode === "connection-ties";
        if (tied && version) contact.summary = "Demo contact refreshed";
        for (let i = 1; i <= (tied ? 22 : 45); i++) {
          if (tied) {
            const id = String(i).padStart(2, "0");
            const name = i === 22 ? "Demo Aardvark" : `Demo Link ${i === 21 ? "20" : id}`;
            payload.nodes.push({ ...contact, id: `party:demo-tied-${id}`, name });
            payload.edges.push({
              id: `link:demo-tied-${id}`,
              from: contact.id,
              to: `party:demo-tied-${id}`,
              kind: "knows",
              when: i === 22 ? null : i === 1 ? "2026-02-01" : "2026-01-01",
            });
            continue;
          }
          const other = { ...contact, id: `party:demo-linked-${i}`, name: `Demo Link ${i}` };
          payload.nodes.push(other);
          payload.edges.push({
            id: `link:demo-${i}`,
            from: i === 1 ? other.id : contact.id,
            to: i === 1 ? "party:demo-build" : other.id,
            via: i === 1 ? contact.id : null,
            kind: i === 1 ? "introduced" : "knows",
            when: i === 1 ? null : new Date(Date.UTC(2026, 0, i)).toISOString(),
          });
        }
      }
      if (mode === "reciprocal") {
        payload.edges.push(
          {
            id: "link:demo-reverse",
            from: "party:demo-linked-2",
            to: "party:demo-contact",
            kind: "works_with",
            when: "2026-02-02",
            summary: "Demo project notes",
          },
          {
            id: "link:demo-repeat",
            from: "party:demo-linked-2",
            to: "party:demo-contact",
            kind: "knows",
            when: "2026-01-01",
          },
        );
      }
      if (mode === "connection-ties" && version) payload.edges.reverse();
      if (mode === "records")
        payload.nodes.push(
          {
            id: "party:isolated-vendor",
            record_id: "vendor & 1",
            name: "Demo Isolated Vendor",
            kind: "vendor",
            verticals: [],
          },
          { id: "party:demo-isolated", name: "Demo Isolated", kind: "contact", verticals: [] },
        );
      if (mode === "connector") {
        required(payload.edges[0]).via = "party:demo-build";
        required(payload.suggestions[0]).via = "party:demo-build";
      }
      if (mode === "route-text") required(payload.nodes[0]).name = "Demo <em>Lending</em> & Partners";
      if (mode === "twins") {
        required(payload.nodes[0]).name = "Demo Healthcare Lending North Partners (V-SUP-901)";
        required(payload.nodes[3]).name = "Demo Healthcare Lending South Partners";
        payload.edges.push({
          id: "demo-lender-client",
          from: "party:demo-lender",
          to: "party:demo-client",
          kind: "knows",
          via: null,
        });
      }
      return r.fulfill({ json: payload });
    }
    if (["/api/system-work/session", "/auth/session"].includes(url.pathname))
      return r.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } });
    if (url.pathname === "/mcp") {
      const verb = r.request().postDataJSON().params.name;
      verbs.push(verb);
      let payload: Record<string, unknown> = { ok: true };
      if (verb === "read-home-agenda") payload = { schema_version: "home-agenda.v1", deals: [], actor: "joe" };
      if (verb === "deal-room-board") payload = { deals: [], actor: "joe" };
      if (verb === "deal-room-changes") payload = { events: [], cursor: null };
      return r.fulfill({
        json: {
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [{ type: "text", text: JSON.stringify(payload) }],
          },
        },
      });
    }
    if (url.pathname.startsWith("/api/")) return r.fulfill({ json: {} });
    const file = url.pathname === "/relationships" ? "relationships.html" : url.pathname.slice(1);
    try {
      const body = isUiAsset(file) ? assets.get(file) : await readFile(new URL(file, root));
      if (!body) return r.fulfill({ status: 404, body: "" });
      return r.fulfill({
        body,
        contentType: /\.m?js$/.test(file)
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : file.endsWith(".json")
              ? "application/json"
              : "text/html",
      });
    } catch {
      return r.fulfill({ status: 404, body: "" });
    }
  });
  await mkdir(new URL("out/test-artifacts/w14", root), { recursive: true });
  return {
    page,
    errors,
    verbs,
    setMode: (v: string) => {
      mode = v;
    },
    setVersion: (v: number) => {
      version = v;
    },
  };
}
const PANE = "#networkDetail";
const LENS_CARDS = 3;
const lensCards = "#networkCanvas :is(.rel-node, .rel-lens-focus)";
const nodeIds = (page: Page, scope: string) =>
  page.locator(`${scope} [data-node]`).evaluateAll((nodes) => nodes.map((node) => node.dataset.node));
/** Filter opens a menu; its fields exist only while it is open. */
async function filters(page: Page) {
  if (!(await page.locator("#networkSearch").count())) await page.locator("#networkFilter").click();
  await page.locator("#networkSearch").waitFor();
}
/** Escape in the search field clears it first, so close the menu from its trigger. */
async function closeMenu(page: Page) {
  if (!(await page.locator(".v2-popover:popover-open").count())) return;
  await page.locator("#networkFilter").focus();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".v2-popover:popover-open"));
}

for (const width of [1440, 390])
  test(`W14 map, pane, referrals and filters at ${width}px`, async (t) => {
    const h = await open(t, width),
      { page } = h;
    await page.goto(
      "http://localhost/relationships?mode=live&earlier=1&" + (width === 390 ? "view=list" : "node=party:demo-client"),
    );
    await page.waitForSelector(width === 390 ? "#networkNodes [data-node]" : "#networkCanvas .rel-node");
    const title = required(await page.getByRole("heading", { level: 1, name: "Relationships" }).boundingBox());
    const tab = required(await page.getByRole("tab", { name: "Network" }).boundingBox());
    assert.ok(
      title.y + title.height <= tab.y || title.x + title.width <= tab.x,
      "Relationships title reads before the views",
    );
    assert.equal(await page.locator("#appLayout").count(), 1);
    assert.equal(
      await page.locator("#appActionsSlot #networkViews").count(),
      width === 390 ? 0 : 1,
      "a computer keeps the views in the header",
    );
    assert.equal(await page.locator("#appToolsSlot #networkCentre").count(), 1, "Centered on leads the band");
    assert.equal(
      await page.getByRole("tab", { name: width === 390 ? "List" : "Network" }).getAttribute("aria-selected"),
      "true",
    );
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: `out/test-artifacts/w14/network-${width}.png`, animations: "disabled" });
    const lender = page.locator(
      width === 390
        ? '#networkNodes [data-node="party:demo-lender"]'
        : '#networkCanvas .rel-path-node[data-node="party:demo-lender"]',
    );
    await lender.focus();
    await page.keyboard.press("Enter");
    const pane = page.locator(PANE);
    await pane.waitFor();
    assert.match(await pane[renderedText](), /Deals sent|Can introduce/);
    const box = required(await pane.boundingBox());
    if (width === 390) assert.ok(box.width >= width * 0.95, "the phone sheet is full width");
    else {
      assert.ok(Math.abs(box.width - 400) <= 1, `the docked pane is 400px, got ${box.width}`);
      await animationsSettled(page);
      await expect(page.locator(".rel-lens-focus")).toHaveAttribute("data-node", "party:demo-lender");
      await expect(page.locator('.rel-path.is-active [data-node="party:demo-client"]')).toHaveCount(1);
      const settled = await page.locator("#networkCanvas").evaluate((canvas) => {
        const frame = canvas.getBoundingClientRect();
        const cards = [...canvas.querySelectorAll(".rel-card")].map((card) => card.getBoundingClientRect());
        return {
          inside: cards.every(
            (card) =>
              card.left >= frame.left &&
              card.right <= frame.right &&
              card.top >= frame.top &&
              card.bottom <= frame.bottom,
          ),
          running: canvas.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running")
            .length,
        };
      });
      assert.deepEqual(settled, { inside: true, running: 0 });
    }
    await pane.locator('details[data-entry="demo-offer"] summary').click();
    assert.match(await pane.locator("details[open]")[renderedText](), /Original synthetic email/);
    await page.screenshot({ path: `out/test-artifacts/w14/detail-${width}.png`, animations: "disabled" });
    await page.keyboard.press("Escape");
    await pane.waitFor({ state: "detached" });
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute("data-node")),
      "party:demo-lender",
      "Dismissal restores the exact opening record",
    );
    await page.locator("#referralsTab").click();
    assert.equal(await page.locator("#networkReferrals [data-node]").count(), 2);
    assert.match(await page.locator("#networkReferrals")[renderedText](), /100% win rate/);
    await page.screenshot({ path: `out/test-artifacts/w14/referrals-${width}.png`, animations: "disabled" });
    await filters(page);
    await page.locator("#networkTerritory").selectOption("Demo Inland");
    assert.equal(await page.locator("#networkReferrals [data-node]").count(), 0);
    assert.equal(await page.locator("#networkFilterCount").textContent(), "1");
    if (width === 1440) assert.equal(await page.locator("#networkChips .v2-chip")[renderedText](), "Demo Inland");
    await page.locator("#networkReset").click();
    assert.equal(await page.locator("#networkReferrals [data-node]").count(), 2);
    assert.deepEqual(h.errors, []);
    assert.ok(
      h.verbs.every((v) =>
        [
          "deal-room-board",
          "morning-brief",
          "deal-room-changes",
          "unread-count",
          "list-feature-switches",
          "list-doc-suggestions",
        ].includes(v),
      ),
    );
  });

for (const width of [1440, 320])
  test(`W14 records keep full identity in their accessible names at ${width}px`, async (t) => {
    const h = await open(t, width),
      { page } = h;
    h.setMode("twins");
    await page.goto(
      "http://localhost/relationships?mode=live&earlier=1&" + (width === 320 ? "view=list" : "node=party:demo-client"),
    );
    const scope = width === 320 ? "#networkNodes" : "#networkCanvas";
    await page.waitForSelector(`${scope} [data-node]`);
    const names = width === 320 ? `${scope} .rel-row-name` : `${scope} .rel-card-name`;
    const shown = await page.locator(names).allTextContents();
    assert.equal(
      shown.filter((text) => text.startsWith("Demo Healthcare Lending")).length,
      2,
      "both similar names remain present for accessible identification",
    );
    for (const side of ["North", "South"]) {
      const name =
        width === 1440
          ? new RegExp(`^Demo Healthcare Lending ${side} Partners, Vendor · Demo Coast\\b`)
          : new RegExp(`^Demo Healthcare Lending ${side} Partners\\b`);
      assert.equal(await page.locator(scope).getByRole("button", { name }).count(), 1);
    }
    await page.locator("#listTab").click();
    const filtered = page.locator("#networkNodes");
    await filters(page);
    await page.locator("#networkSearch").fill("Demo Healthcare Lending North Partners");
    await expect(filtered.locator("[data-node]")).toHaveCount(1);
    assert.doesNotMatch(required(await filtered.textContent()), /V-SUP-901/);
    await page.locator("#networkSearch").fill("");
    await expect(filtered.getByRole("button", { name: /Demo Healthcare Lending South Partners/ })).toHaveCount(1);
    await closeMenu(page);
    await page.addScriptTag({ content: axe.source });
    const audit = await page.evaluate((scope) => {
      const context = document.querySelector(scope);
      if (!context) throw Error(`Expected ${scope}`);
      return window.axe.run(context, { runOnly: ["label-content-name-mismatch"] });
    }, scope);
    assert.deepEqual(audit.violations, []);
    assert.deepEqual(audit.incomplete, []);
    assert.deepEqual(h.errors, []);
  });

test("W14 autonomous refresh retains filters and expanded evidence, recovers failure and clears auth", async (t) => {
  const h = await open(t),
    { page } = h;
  await page.goto("http://localhost/relationships?mode=live&earlier=1&view=list");
  await page.waitForSelector("#networkNodes [data-node]");
  await filters(page);
  await page.locator("#networkSearch").fill("Lending");
  assert.equal(await page.locator("#networkNodes [data-node]").count(), 1);
  await closeMenu(page);
  await page.locator("#networkNodes [data-node]").click();
  await page.locator(`${PANE} .rel-detail summary`).first().click();
  h.setVersion(1);
  await returnToTab(page);
  await page.waitForFunction(() => {
    const detail = document.querySelector("#networkDetail");
    if (!detail) throw Error("Expected #networkDetail");
    return detail.textContent.includes("Demo refreshed summary");
  });
  assert.equal(await page.locator(`${PANE} .rel-detail details`).first().getAttribute("open"), "");
  await filters(page);
  assert.equal(await page.locator("#networkSearch").inputValue(), "Lending");
  await closeMenu(page);
  h.setMode("fail");
  await page.clock.fastForward(121_000);
  await page.waitForFunction(() => {
    const notice = document.querySelector("#networkNotice");
    if (!notice) throw Error("Expected #networkNotice");
    return notice.textContent.includes("unavailable");
  });
  assert.equal(await page.locator("#networkNodes [data-node]").count(), 0);
  assert.equal(await page.locator(PANE).count(), 0);
  h.setMode("ok");
  await returnToTab(page);
  await page.waitForSelector("#networkNodes [data-node]");
  await filters(page);
  assert.equal(await page.locator("#networkSearch").inputValue(), "Lending");
  h.setMode("auth");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForURL("**/public-shell/session-ended.html");
  assert.equal(await page.locator("#networkNodes [data-node]").count(), 0);
  assert.deepEqual(h.errors, []);
});

test("A successful expiry revalidation keeps the open relationship populated", async (t) => {
  const { page, setVersion } = await open(t);
  await page.goto("http://localhost/relationships?mode=live&earlier=1&view=list");
  await page.locator('#networkNodes [data-node="party:demo-lender"]').click();
  const heading = page.locator("#relationshipTitle", { hasText: "Demo Healthcare Lending" });
  await heading.waitFor();
  const rows = await page.locator("#networkNodes [data-node]").count();
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/api/v1/business/relationships*", async (route) => {
    reading.resolve();
    await release.promise;
    await route.fallback();
  });
  setVersion(1);
  try {
    await page.clock.runFor(125_000);
    await reading.promise;
    assert.equal(await heading.isVisible(), true, "the open relationship stays visible during revalidation");
    assert.equal(await page.locator("#networkNodes [data-node]").count(), rows);
  } finally {
    release.resolve();
  }
  await page.locator(PANE).getByText("Demo refreshed summary", { exact: true }).waitFor();
  assert.equal(await heading.isVisible(), true);
});

test("Expiry clears a relationship when the idle poller cannot revalidate on return", async (t) => {
  const { page } = await open(t);
  await page.goto("http://localhost/relationships?mode=live&earlier=1&view=list");
  await page.locator('#networkNodes [data-node="party:demo-lender"]').click();
  const pane = page.locator(PANE);
  await pane.waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(31 * 60_000);
  let reads = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/business/relationships") reads++;
  });
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await pane.waitFor({ state: "detached" });
  assert.equal(await page.locator("#networkNodes [data-node]").count(), 0);
  assert.equal(reads, 0);
});

test("W14 malformed data and measured reduced motion", async (t) => {
  const h = await open(t),
    { page } = h;
  h.setMode("malformed");
  await page.goto("http://localhost/relationships?mode=live&earlier=1&node=party:demo-client");
  await page.waitForFunction(() => {
    const notice = document.querySelector("#networkNotice");
    if (!notice) throw Error("Expected #networkNotice");
    return notice.textContent.includes("unavailable");
  });
  assert.equal(await page.locator(".rel-node").count(), 0);
  h.setMode("ok");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForSelector(".rel-node");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(
    await page
      .locator(".rel-card")
      .first()
      .evaluate((n) => getComputedStyle(n).transitionDuration),
    "0s",
  );
  assert.equal(await page.locator(lensCards).count(), LENS_CARDS);
  await page.locator(".rel-node").first().click();
  assert.equal(await page.locator(".rel-lens-focus").evaluate((node) => node.getAnimations().length), 0);
  assert.deepEqual(h.errors, []);
});

test("R2 relationship URL filters survive boot and intentional reset survives tab return and reload", async (t) => {
  const h = await open(t),
    { page } = h;
  await page.goto(
    "http://localhost/relationships?mode=live&earlier=1&node=party:demo-client&territory=Demo+Coast&vertical=dental",
  );
  await page.waitForSelector(".rel-node");
  assert.equal(new URL(page.url()).searchParams.get("territory"), "Demo Coast");
  assert.equal(new URL(page.url()).searchParams.get("vertical"), "dental");
  await filters(page);
  assert.equal(await page.locator("#networkTerritory").inputValue(), "Demo Coast");
  const refreshed = page.waitForResponse("**/api/v1/business/relationships*");
  await page.locator("#networkReset").click();
  await returnToTab(page);
  await refreshed;
  await page.waitForFunction(() => {
    const refresh = document.querySelector("#networkRefresh");
    if (!refresh) throw Error("Expected #networkRefresh");
    return refresh.getAttribute("aria-busy") === "false";
  });
  assert.equal(await page.locator("#networkTerritory").inputValue(), "");
  assert.equal(await page.locator("#networkVertical").inputValue(), "");
  assert.equal(new URL(page.url()).searchParams.has("territory"), false);
  await page.reload();
  await page.waitForSelector(".rel-node");
  await filters(page);
  assert.equal(await page.locator("#networkTerritory").inputValue(), "");
  assert.equal(await page.locator(lensCards).count(), LENS_CARDS);
  assert.deepEqual(h.errors, []);
});

for (const failure of ["auth", "expiry"])
  test(`R6 ${failure} invalidates relationship detail, facets, counts and controls`, async (t) => {
    const h = await open(t),
      { page } = h;
    await page.goto("http://localhost/relationships?mode=live&earlier=1&node=party:demo-client");
    await page.waitForSelector(".rel-node");
    await page.locator(".rel-node").first().click();
    await page.locator(PANE).waitFor();
    h.setMode(failure === "auth" ? "auth" : "fail");
    if (failure === "auth") {
      await returnToTab(page);
      await page.waitForURL("**/public-shell/session-ended.html");
      assert.equal(await page.locator(`${PANE},#networkCanvas,#networkTerritory`).count(), 0);
      assert.deepEqual(h.errors, []);
      return;
    }
    await page.clock.fastForward(121_000);
    await page.waitForFunction(() => {
      const notice = document.querySelector("#networkNotice");
      if (!notice) throw Error("Expected #networkNotice");
      return notice.textContent.includes("unavailable");
    });
    assert.equal(await page.locator(PANE).count(), 0);
    assert.equal(await page.locator("#networkNodes [data-node], #networkCanvas [data-node]").count(), 0);
    assert.equal(await page.locator("#networkSummary").textContent(), "");
    for (const id of ["networkCentre", "networkPaneToggle"])
      assert.equal(await page.locator(`#${id}`).isDisabled(), true, `${id} waits for records`);
    await filters(page);
    assert.equal(await page.locator("#networkTerritory option").count(), 1);
    assert.equal(await page.locator("#networkVertical option").count(), 1);
    assert.deepEqual(h.errors, []);
  });

test("List counts match a contact's links even when the other records are filtered out", async (t) => {
  const h = await open(t),
    { page } = h;
  h.setMode("connections");
  await page.goto("http://localhost/relationships?mode=live&earlier=1&view=list&q=Demo+Contact");
  const contact = page.locator('#networkNodes [data-node="party:demo-contact"]');
  await contact.waitFor();
  assert.match(await contact[renderedText](), /45 connections/);
  await contact.click();
  const pane = page.locator(PANE);
  assert.match(await pane.locator("#relationshipConnections")[renderedText](), /45/);
  await pane.getByRole("button", { name: "Show more", exact: true }).click();
  await pane.getByRole("button", { name: "Show more", exact: true }).click();
  assert.equal(await pane.locator(".rel-connection").count(), 45);
  assert.match(await pane[renderedText](), /Introduced · via Demo Contact \(TBD\)/);
  await page.keyboard.press("Escape");
  await filters(page);
  await page.locator("#networkSearch").fill("Demo Isolated");
  await closeMenu(page);
  const isolated = page.locator('#networkNodes [data-node="party:demo-isolated"]');
  assert.match(await isolated[renderedText](), /0 connections/);
  await isolated.click();
  assert.equal(await pane.getByText("No connections recorded", { exact: true }).count(), 1);
});

test("A contact's connections show newest first in batches", async (t) => {
  const h = await open(t, 390),
    { page } = h;
  h.setMode("connections");
  await page.goto("http://localhost/relationships?mode=live&earlier=1&view=list&q=Demo+Contact");
  await page.locator('#networkNodes [data-node="party:demo-contact"]').click();
  const sheet = page.getByRole("dialog");
  const entries = sheet.locator(".rel-connection");
  const more = sheet.getByRole("button", { name: "Show more", exact: true });
  assert.equal(await entries.count(), 20);
  assert.match(await entries.first()[renderedText](), /Demo Link 45/);
  assert.match(await entries.last()[renderedText](), /Demo Link 26/);
  await more.click();
  assert.equal(await entries.count(), 40);
  await more.click();
  assert.equal(await entries.count(), 45);
  assert.match(await entries.last()[renderedText](), /Demo Link 1\b/);
  assert.equal(await more.count(), 0);
});

test("Reciprocal links show one connection with every label and the latest date", async (t) => {
  const { page, setMode } = await open(t);
  setMode("reciprocal");
  await page.goto("http://localhost/relationships?mode=live&earlier=1&view=list&q=Demo+Contact");
  const contact = page.locator('#networkNodes [data-node="party:demo-contact"]');
  await contact.waitFor();
  assert.match(await contact[renderedText](), /45 connections/);
  await contact.click();
  const heading = page.locator("#relationshipConnections");
  assert.equal((await heading[renderedText]()).replace(/\s+/g, " "), "Connections 45");
  const link = page.locator(`${PANE} [data-open-node="party:demo-linked-2"]`);
  const entry = page
    .locator(`${PANE} .rel-connection`)
    .filter({ has: page.locator('[data-open-node="party:demo-linked-2"]') });
  assert.equal(await entry.count(), 1);
  const [kind, ...labels] = (await link.locator(".v2-row-meta")[renderedText]()).split(" · ");
  assert.equal(kind, "Contact");
  assert.deepEqual(labels.sort(), ["Knows", "Works with"]);
  assert.deepEqual(
    await entry.locator("time").evaluateAll((times: HTMLTimeElement[]) => times.map((time) => time.dateTime)),
    ["2026-02-02"],
  );
  assert.match(await entry[renderedText](), /Demo project notes/);
  await link.click();
  assert.equal((await heading[renderedText]()).replace(/\s+/g, " "), "Connections 1");
  assert.equal(
    await page.locator("#relationshipTitle").evaluate((node) => node === document.activeElement),
    true,
    "a chosen connection takes focus to its title",
  );
});

test("Tied connections keep the same first 20 when a refresh reverses the links", async (t) => {
  const { page, setMode, setVersion } = await open(t);
  setMode("connection-ties");
  await page.goto("http://localhost/relationships?mode=live&earlier=1&view=list&q=Demo+Contact");
  await page.locator('#networkNodes [data-node="party:demo-contact"]').click();
  const pane = page.locator(PANE);
  const linkedIds = () =>
    pane.locator("[data-open-node]").evaluateAll((buttons) => buttons.map((button) => button.dataset.openNode));
  const expected = Array.from({ length: 20 }, (_, i) => `party:demo-tied-${String(i + 1).padStart(2, "0")}`);
  assert.deepEqual(await linkedIds(), expected);
  setVersion(1);
  await returnToTab(page);
  await pane.getByText("Demo contact refreshed", { exact: true }).waitFor();
  assert.deepEqual(await linkedIds(), expected);
  await pane.getByRole("button", { name: "Show more", exact: true }).click();
  assert.deepEqual(await linkedIds(), [...expected, "party:demo-tied-21", "party:demo-tied-22"]);
});

test("A failed Connections read shows Retry even while an empty contact is open", async (t) => {
  const h = await open(t),
    { page } = h;
  h.setMode("fail");
  await page.goto("http://localhost/relationships?mode=live&earlier=1&node=party:demo-isolated");
  const notice = page.locator("#networkNotice");
  await notice.waitFor();
  assert.match(await notice[renderedText](), /unavailable/i);
  const again = notice.getByRole("button", { name: "Retry", exact: true });
  assert.equal(await again.count(), 1);
  h.setMode("connections");
  await again.click();
  const pane = page.locator(PANE);
  const empty = pane.getByText("No connections recorded", { exact: true });
  await empty.waitFor();
  h.setMode("fail");
  await returnToTab(page);
  await page.waitForFunction(() => {
    const notice = document.querySelector<HTMLElement>("#networkNotice");
    if (!notice) throw Error("Expected #networkNotice");
    return !notice.hidden;
  });
  assert.equal(await empty.count(), 0);
  h.setMode("connections");
  await pane.getByRole("button", { name: "Retry", exact: true }).click();
  await empty.waitFor();
  assert.deepEqual(h.errors, []);
});

test("R7 malformed optional field is rejected without poisoning retained snapshot or later interactions", async (t) => {
  const h = await open(t),
    { page } = h;
  await page.goto("http://localhost/relationships?mode=live&earlier=1&node=party:demo-client");
  await page.waitForSelector(".rel-node");
  const before = await page.locator("#networkCanvas").textContent();
  h.setMode("territory");
  await returnToTab(page);
  await page.waitForFunction(() => {
    const notice = document.querySelector<HTMLElement>("#networkNotice");
    if (!notice) throw Error("Expected #networkNotice");
    return !notice.hidden;
  });
  assert.equal(await page.locator("#networkCanvas").textContent(), before);
  await filters(page);
  await page.locator("#networkReset").click();
  await closeMenu(page);
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect(page.locator(".rel-lens")).toBeVisible();
  assert.deepEqual(h.errors, []);
  assert.equal(await page.locator(lensCards).count(), LENS_CARDS);
  assert.equal(await page.locator("#networkUpdated").isVisible(), true);
});

for (const width of [1440, 390])
  test(`S8 relationship names fit their cards and structured deal names read as text at ${width}px`, async (t) => {
    const { page, setMode } = await open(t, width);
    setMode("labels");
    await page.goto(
      "http://localhost/relationships?mode=live&earlier=1&" + (width === 390 ? "view=list" : "node=party:demo-client"),
    );
    await page.waitForSelector(width === 390 ? "#networkNodes [data-node]" : ".rel-lens-focus");
    assert.doesNotMatch(required(await page.locator("#networkNodes").textContent()), /"value"/);
    assert.match(required(await page.locator("#networkNodes").textContent()), /Demo Dental Relocation/);
    const names = page.locator(width === 390 ? "#networkNodes .rel-row-name" : ".rel-card-name");
    const overflow = await names.evaluateAll((nodes) =>
      nodes
        .filter((name) => {
          const button = name.closest("button");
          if (!button) throw Error("Expected a record button");
          const card = button.getBoundingClientRect();
          const box = name.getBoundingClientRect();
          return box.left < card.left - 1 || box.right > card.right + 1 || box.bottom > card.bottom + 1;
        })
        .map((name) => name.textContent),
    );
    assert.deepEqual(overflow, []);
    const font = await names.first().evaluate((n) => parseFloat(getComputedStyle(n).fontSize));
    assert.ok(font >= 14, `rendered record name ${font}px`);
  });

test("Relationships live boot loads its selected adapter without the fixture adapter", async (t) => {
  const { page } = await open(t),
    scripts: string[] = [];
  page.on("request", (request) => scripts.push(new URL(request.url()).pathname));
  await page.goto("http://localhost/relationships?mode=live&earlier=1");
  await page.getByRole("button", { name: /^Clients / }).waitFor();
  assert.equal(scripts.includes("/js/ui-fixture-client.generated.js"), false);
  assert.equal(scripts.includes("/js/ui-live-client.generated.js"), true);
});

for (const width of [1440, 390])
  for (const theme of ["light", "dark"])
    test(`H05 Relationships keeps the recorded introduction path at ${width}px ${theme}`, async (t) => {
      const { page, errors, setMode } = await open(t, width);
      await page.addInitScript(
        (theme) =>
          localStorage.setItem(
            "doctorcre.visual-preferences",
            JSON.stringify({ theme, walkthroughSeen: { joe: true, dell: true } }),
          ),
        theme,
      );
      setMode("connector");
      await page.goto("http://localhost/relationships?mode=live&earlier=1&view=referrals");
      const region = "#networkIntroductions";
      const path = page.locator(`${region} [data-node]`);
      await path.waitFor();
      assert.equal(
        await path.locator(".v2-row-title")[renderedText](),
        "Demo Healthcare Lending → Demo Practice Builders → Demo Dental Expansion",
      );
      await path.focus();
      await page.keyboard.press("Enter");
      await page.locator(PANE).waitFor();
      assert.equal(await page.locator("#relationshipTitle")[renderedText](), "Demo Dental Expansion");
      await page.keyboard.press("Escape");
      await page.locator(PANE).waitFor({ state: "detached" });
      assert.equal(await path.evaluate((node) => node === document.activeElement), true);
      await page.addScriptTag({ content: axe.source });
      const audit = await page.evaluate((region) => {
        const context = document.querySelector(region);
        if (!context) throw Error(`Expected ${region}`);
        return window.axe.run(context, { runOnly: ["color-contrast"] });
      }, region);
      assert.deepEqual(audit.violations, []);
      assert.deepEqual(audit.incomplete, []);
      await path.screenshot({
        path: `out/test-artifacts/w14/h05-path-Relationships-${width}-${theme}.png`,
        animations: "disabled",
      });
      setMode("ok");
      await returnToTab(page);
      await page.waitForFunction(
        (region) =>
          document.querySelector(`${region} .v2-row-title`)?.textContent ===
          "Demo Healthcare Lending → Demo Dental Expansion",
        region,
      );
      assert.deepEqual(errors, []);
    });

test("H05 introduction details omit internal tags and repeated evidence", async (t) => {
  const { page, errors, setMode } = await open(t);
  setMode("duplicate");
  await page.goto("http://localhost/relationships?mode=live&earlier=1&view=referrals");
  await page.locator("#networkIntroductions [data-node]").click();
  const detail = page.locator(`${PANE} .rel-detail`);
  await detail.waitFor();
  const text = await detail[renderedText]();
  assert.doesNotMatch(text, /dental|joe|party:|demo-offer|Details/);
  assert.equal(await detail.locator("details").count(), 0);
  assert.match(text, /Worked together on equipment financing; offered an introduction/);
  assert.deepEqual(errors, []);
});

test("H05 dates identify the recorded relationship without inventing a meeting", async (t) => {
  const { page, errors } = await open(t);
  await page.goto("http://localhost/relationships?mode=live&earlier=1&view=referrals");
  await page.locator("#networkIntroductions [data-node]").click();
  const detail = page.locator(`${PANE} .rel-detail`);
  await detail.waitFor();
  const dates = detail.locator("time");
  const meta = detail.locator('[aria-labelledby="relationshipConnections"] .v2-row-meta');
  assert.deepEqual(await meta.allTextContents(), ["Client · Referred", "Vendor · Can introduce"]);
  assert.deepEqual(await dates.allTextContents(), ["Oct 1, 2026", "Oct 1, 2026"]);
  assert.deepEqual(await dates.evaluateAll((nodes: HTMLTimeElement[]) => nodes.map((node) => node.dateTime)), [
    "2026-10-01T15:00:00Z",
    "2026-10-01T15:00:00Z",
  ]);
  assert.doesNotMatch(await detail[renderedText](), /Met on|Employer/);
  assert.deepEqual(errors, []);
});

test("H05 Relationships renders route names as literal text", async (t) => {
  const { page, errors, setMode } = await open(t);
  setMode("route-text");
  await page.goto("http://localhost/relationships?mode=live&earlier=1&node=party:demo-lender");
  const graphName = page
    .locator("#networkCanvas .rel-card-name")
    .filter({ hasText: "Demo <em>Lending</em> & Partners" });
  await graphName.waitFor();
  assert.equal(required(await graphName.textContent()).trim(), "Demo <em>Lending</em> & Partners");
  assert.equal(await graphName.locator("em").count(), 0);
  await page.locator("#referralsTab").click();
  const route = page.locator("#networkIntroductions .v2-row-title");
  assert.equal(await route[renderedText](), "Demo <em>Lending</em> & Partners → Demo Dental Expansion");
  assert.equal(await route.locator("em").count(), 0);
  assert.deepEqual(errors, []);
});

for (const width of [1440, 390])
  test(`Relationship records open by ID at ${width}px`, async (t) => {
    const { page, setMode } = await open(t, width);
    setMode("records");
    for (const [id, kind, destination] of [
      ["deal:demo-won", "deal", "/deals?deal=demo-won"],
      ["party:demo-client", "client", "/clients?record=demo-client"],
      ["party:demo-lender", "vendor", "/vendors?record=demo-lender"],
      ["party:isolated-vendor", "vendor", "/vendors?record=vendor%20%26%201"],
    ] as const) {
      await page.goto(`http://localhost/relationships?mode=live&earlier=1&node=${encodeURIComponent(id)}`);
      const link = page.locator(PANE).getByRole("link", { name: `Open ${kind}`, exact: true });
      await link.waitFor();
      assert.equal(await link.getAttribute("href"), destination);
      await link.click();
      await page.waitForURL(`http://localhost${destination}`);
    }
    await page.goto("http://localhost/relationships?mode=live&earlier=1&node=party%3Ademo-isolated");
    const pane = page.locator(PANE);
    await pane.getByText("No connections recorded").waitFor();
    assert.equal(await pane.getByRole("link", { name: /^Open / }).count(), 0);
  });

for (const view of ["map", "list"])
  for (const [refresh, removed, expected] of [
    ["identical", null, "demo-build"],
    ["opener removed", "party:demo-build", null],
    ["no records remain", "*", "heading"],
  ])
    test(`Focus stays in the ${view} after a refresh when ${refresh}`, async (t) => {
      const { page, setMode } = await open(t);
      const scope = view === "map" ? "#networkCanvas" : "#networkNodes";
      const place = view === "map" ? "node=party:demo-client" : "view=list";
      await page.goto(`http://localhost/relationships?mode=live&earlier=1&${place}`);
      if (view === "map") await page.waitForSelector('#networkCanvas .rel-lens [data-node="party:demo-build"]');
      const opener = page.locator(`${scope} [data-node="party:demo-build"]`);
      await opener.focus();
      const before = await nodeIds(page, scope);
      const oldRow = await opener.elementHandle();
      if (removed) setMode(`without:${removed}`);
      await returnToTab(page);
      await page.waitForFunction((el) => !el.isConnected, oldRow);
      const focus = await page.evaluate(() => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement || active instanceof SVGElement)) throw Error("Expected a focused element");
        return [
          active.closest("[data-relationship-surface]")?.id,
          active.matches("h2") ? "heading" : active.dataset.node?.split(":").at(-1),
        ];
      });
      const after = await nodeIds(page, scope);
      const replacement =
        expected ??
        required(after[Math.min(before.indexOf("party:demo-build"), after.length - 1)])
          .split(":")
          .at(-1);
      assert.deepEqual(focus, [`${view}View`, replacement], "Focus stays in the original surface");
    });

test("Closing the pane returns focus to the row that opened it, even after choosing a connection", async (t) => {
  const { page } = await open(t);
  await page.goto("http://localhost/relationships?mode=live&earlier=1&view=list");
  const opener = page.locator('#networkNodes [data-node="party:demo-build"]');
  await opener.click();
  await page.locator(`${PANE} [data-open-node="party:demo-client"]`).click();
  assert.equal(await page.locator("#relationshipTitle")[renderedText](), "Demo Coastal Dental");
  assert.equal(
    await page.locator('#networkNodes [data-node="party:demo-client"]').getAttribute("aria-current"),
    "true",
    "the list marks the record the pane shows",
  );
  await page.getByRole("button", { name: "Close relationship" }).click();
  await page.locator(PANE).waitFor({ state: "detached" });
  assert.equal(await opener.evaluate((node) => node === document.activeElement), true);
  assert.equal(await page.locator("#networkPaneToggle").getAttribute("aria-expanded"), "false");
  await page.locator("#networkPaneToggle").click();
  assert.equal(
    await page.locator("#relationshipTitle")[renderedText](),
    "Demo Coastal Dental",
    "the toggle reopens the chosen record",
  );
});

test("Centered on finds any record and puts it at the centre of the map", async (t) => {
  const { page, errors } = await open(t);
  await page.goto("http://localhost/relationships?mode=live&earlier=1");
  await page.getByRole("button", { name: /^Clients / }).waitFor();
  await page.locator("#networkCentre").click();
  // Deals belong to Deal Teams, so the Network's centre offers people only.
  await page.locator("#networkCentreSearch").fill("Therapy Search");
  assert.equal(await page.locator(".rel-centre-menu [data-centre]").count(), 0);
  await page.locator("#networkCentreSearch").fill("Healthcare Lending");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#networkCentreName")[renderedText](), "Demo Healthcare Lending");
  assert.equal(new URL(page.url()).searchParams.get("node"), "party:demo-lender");
  assert.equal(
    await page.locator("#networkCanvas .rel-lens-focus.is-selected").getAttribute("data-node"),
    "party:demo-lender",
  );
  assert.equal(await page.locator("#relationshipTitle")[renderedText](), "Demo Healthcare Lending");
  assert.equal(await page.locator("#networkCentre").evaluate((node) => node === document.activeElement), true);
  await page.getByRole("button", { name: "All categories" }).click();
  await expect(page.getByRole("button", { name: /^Clients / })).toBeVisible();
  await expect(page.locator(".rel-lens-focus")).toHaveCount(0);
  assert.equal(new URL(page.url()).searchParams.has("node"), false);
  assert.deepEqual(errors, []);
});

test("A connection opened inside the pane becomes the page address", async (t) => {
  const { page } = await open(t);
  const step = "00000000-0000-4000-8000-000000000001";
  await page.goto(`http://localhost/relationships?mode=live&earlier=1&node=party%3Ademo-build&step=${step}`);
  await page.locator(`${PANE} [data-open-node="party:demo-client"]`).click();
  const title = required(await page.locator("#relationshipTitle").textContent());
  const address = new URL(page.url());
  assert.equal(address.searchParams.get("node"), "party:demo-client");
  assert.equal(address.searchParams.has("step"), false, "The old record's step link is cleared");
  await page.reload();
  await page.locator("#relationshipTitle", { hasText: title }).waitFor();
});

test("A pane connection hidden by the filters stays open through a refresh", async (t) => {
  const { page } = await open(t);
  await page.goto("http://localhost/relationships?mode=live&earlier=1&kind=vendor&node=party%3Ademo-build");
  await page.locator(`${PANE} [data-open-node="party:demo-client"]`).click();
  const title = await page.locator("#relationshipTitle").textContent();
  const refreshed = page.waitForResponse("**/api/v1/business/relationships*");
  await returnToTab(page);
  await refreshed;
  await page.waitForFunction(() => document.querySelector("#networkUpdated")?.textContent !== "Updating…");
  assert.equal(await page.locator(PANE).isVisible(), true, "The pane stays open");
  assert.equal(await page.locator("#relationshipTitle").textContent(), title);
  const address = new URL(page.url());
  assert.equal(address.searchParams.get("node"), "party:demo-client");
  assert.equal(address.searchParams.get("kind"), "vendor");
});

test("Network category selection persists in the URL across reload and browser Back/Forward", async (t) => {
  const { page, errors } = await open(t);
  await page.goto("http://localhost/relationships?mode=live&earlier=1");
  const clientsTile = page.getByRole("button", { name: /^Clients / });
  await clientsTile.waitFor();
  assert.equal(new URL(page.url()).searchParams.has("category"), false);

  await clientsTile.click();
  await page.locator("#networkCanvas h3", { hasText: "Clients" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("category"), "client");

  await page.reload();
  await page.locator("#networkCanvas h3", { hasText: "Clients" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("category"), "client");

  await page.goBack();
  await clientsTile.waitFor();
  assert.equal(new URL(page.url()).searchParams.has("category"), false);

  await page.goForward();
  await page.locator("#networkCanvas h3", { hasText: "Clients" }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("category"), "client");

  await page.getByRole("button", { name: "All categories" }).click();
  await clientsTile.waitFor();
  assert.equal(new URL(page.url()).searchParams.has("category"), false);
  assert.deepEqual(errors, []);
});

test("Network categories keep vendor trades and include a client with both roles", async (t) => {
  const { page, setMode } = await open(t);
  setMode("vendor-trade");
  await page.goto("http://localhost/relationships?mode=live&earlier=1");
  await expect(page.getByRole("list", { name: "Categories" }).locator(".vendor-tile-name")).toHaveText([
    "Clients",
    "Lenders",
    "Title",
    "Other vendors",
    "Deals",
    "Leads",
  ]);
  await page.getByRole("button", { name: "Clients 3", exact: true }).click({ timeout: 3000 });
  await expect(page.getByRole("button", { name: /Demo Healthcare Lending/ })).toBeVisible();

  await page.getByRole("tab", { name: "List", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Clients 3", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Vendors 2", exact: true })).toBeVisible();

  await page.goto("http://localhost/relationships?mode=live&earlier=1&view=list&kind=client");
  await expect(page.locator("#networkNodes h3")).toHaveText(["Clients 3"]);
  await expect(page.getByRole("button", { name: /Demo Healthcare Lending/ })).toBeVisible();

  await page.goto("http://localhost/relationships?mode=live&earlier=1&kind=vendor");

  await expect(page.getByRole("button", { name: "Lenders 1", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Other vendors 1", exact: true }).click({ timeout: 3000 });
  await expect(page.getByRole("heading", { name: "Other vendors", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Demo Practice Builders/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Demo Healthcare Lending/ })).toHaveCount(0);

  await page.getByRole("tab", { name: "List", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Vendors 3", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Vendors", exact: true })).toBeVisible();
});
