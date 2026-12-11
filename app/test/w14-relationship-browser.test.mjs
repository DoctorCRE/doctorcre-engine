import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { expect } from "@playwright/test";
import { componentDocument, animationsSettled, chromium, returnToTab, waitForAsync } from "./browser-harness.mjs";
import { isUiAsset, uiAssets } from "../scripts/ui-bundle.mjs";
import { relationshipNetworkFixture } from "../js/relationship-network-fixture.js";
import axe from "axe-core";
const root = new URL("../", import.meta.url);
const assets = await uiAssets(path => readFile(new URL(path, root)));
async function open(t, width = 1440) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 1000 },
  });
  await page.clock.install({ time: new Date() });
  const errors = [],
    verbs = [];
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
      const payload = relationshipNetworkFixture(
        await page.evaluate(() => new Date().toISOString()),
      );
      if (mode.startsWith("without:")) {
        const id = mode.slice("without:".length);
        payload.nodes = payload.nodes.filter(node => id !== "*" && node.id !== id);
        payload.edges = payload.edges.filter(edge => id !== "*" && ![edge.from, edge.to, edge.via].includes(id));
        payload.suggestions = payload.suggestions.filter(row => payload.edges.some(edge => edge.id === row.id));
        payload.referrals = payload.referrals.filter(row => id !== "*" && row.node_id !== id);
      }
      if (version) payload.nodes[0].summary = "Demo refreshed summary";
      if (mode === "malformed") payload.edges[0].from = "missing";
      if (mode === "territory") payload.nodes[0].territory = 123;
      if (mode === "labels") {
        payload.nodes[0].name = "Demo Healthcare Lending North Partners";
        payload.nodes[0].territory = "Demo Northern Coastal Territory";
        payload.nodes.find(n => n.kind === "deal").name = JSON.stringify({value:"Demo Dental Relocation"});
      }
      if (mode === "duplicate") payload.edges[0].detail = payload.edges[0].summary;
      if (mode === "connections" || mode === "reciprocal" || mode === "connection-ties") {
        const contact = { id: "party:demo-contact", name: "Demo Contact (TBD)", kind: "contact", verticals: [] };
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
          { id: "link:demo-reverse", from: "party:demo-linked-2", to: "party:demo-contact",
            kind: "works_with", when: "2026-02-02", summary: "Demo project notes" },
          { id: "link:demo-repeat", from: "party:demo-linked-2", to: "party:demo-contact",
            kind: "knows", when: "2026-01-01" },
        );
      }
      if (mode === "connection-ties" && version) payload.edges.reverse();
      if (mode === "records") payload.nodes.push({ id: "party:isolated-vendor", record_id: "vendor & 1", name: "Demo Isolated Vendor", kind: "vendor", verticals: [] }, { id: "party:demo-isolated", name: "Demo Isolated", kind: "contact", verticals: [] });
      if (mode === "connector") {
        payload.edges[0].via = "party:demo-build";
        payload.suggestions[0].via = "party:demo-build";
      }
      if (mode === "route-text") payload.nodes[0].name = "Demo <em>Lending</em> & Partners";
      if (mode === "twins") {
        payload.nodes[0].name = "Demo Healthcare Lending North Partners (V-SUP-901)";
        payload.nodes[3].name = "Demo Healthcare Lending South Partners";
      }
      return r.fulfill({ json: payload });
    }
    if (['/api/system-work/session','/auth/session'].includes(url.pathname))
      return r.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic-session" } });
    if (url.pathname === "/mcp") {
      const verb = r.request().postDataJSON().params.name;
      verbs.push(verb);
      let payload = { ok: true };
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
    setMode: (v) => {
      mode = v;
    },
    setVersion: (v) => {
      version = v;
    },
  };
}
async function dragLender(page) {
  // Let the shared harness finish layout motion and retry false samples.
  await animationsSettled(page);
  await waitForAsync(
    page,
    () =>
      new Promise((resolve) => {
        const read = () => {
          const r = document
            .querySelector('[data-node="party:demo-lender"]')
            .getBoundingClientRect();
          return `${document.querySelector("#networkScene").getAttribute("transform")} ${r.x} ${r.y} ${r.width} ${r.height}`;
        };
        const first = read();
        requestAnimationFrame(() =>
          requestAnimationFrame(() => resolve(read() === first)),
        );
      }),
  );
  const dragged = page.locator('[data-node="party:demo-lender"]').first();
  const box = await dragged.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 35, y + 25, { steps: 4 });
  await page.mouse.up();
}

const PANE = "#networkDetail";
// The fixture's people with a person-to-person link; deals and deal-only links stay off the Network.
const PEOPLE_ON_MAP = 4;
const nodeIds = (page, scope) => page.locator(`${scope} [data-node]`).evaluateAll(nodes => nodes.map(node => node.dataset.node));
/** Filter opens a menu; its fields exist only while it is open. */
async function filters(page) {
  if (!(await page.locator("#networkSearch").count())) await page.locator("#networkFilter").click();
  await page.locator("#networkSearch").waitFor();
}
/** Escape in the search field clears it first, so close the menu from its trigger. */
async function closeMenu(page) {
  if (!(await page.locator(".v2-popover:popover-open").count())) return;
  await page.locator("#networkFilter").focus();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".v2-popover:popover-open"));
}

for (const width of [1440, 390])
  test(`W14 map, pane, referrals and filters at ${width}px`, async (t) => {
    const h = await open(t, width),
      { page } = h;
    await page.goto("http://localhost/relationships?mode=live");
    await page.waitForSelector(width === 390 ? "#networkNodes [data-node]" : "#networkCanvas .rel-node");
    const title = await page.getByRole("heading", { level: 1, name: "Relationships" }).boundingBox();
    const tab = await page.getByRole("tab", { name: "Network" }).boundingBox();
    assert.ok(title.y + title.height <= tab.y || title.x + title.width <= tab.x, "Relationships title reads before the views");
    assert.equal(await page.locator("#appLayout").count(), 1);
    assert.equal(await page.locator("#appActionsSlot #networkViews").count(), width === 390 ? 0 : 1, "a computer keeps the views in the header");
    assert.equal(await page.locator("#appToolsSlot #networkCentre").count(), 1, "Centered on leads the band");
    assert.equal(await page.getByRole("tab", { name: width === 390 ? "List" : "Network" }).getAttribute("aria-selected"), "true");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: `out/test-artifacts/w14/network-${width}.png`, animations: "disabled" });
    const lender = page.locator(width === 390 ? '#networkNodes [data-node="party:demo-lender"]' : '#networkCanvas [data-node="party:demo-lender"]');
    await lender.focus();
    await page.keyboard.press("Enter");
    const pane = page.locator(PANE);
    await pane.waitFor();
    assert.match(await pane.innerText(), /Deals sent|Can introduce/);
    const box = await pane.boundingBox();
    if (width === 390) assert.ok(box.width >= width * 0.95, "the phone sheet is full width");
    else {
      assert.ok(Math.abs(box.width - 400) <= 1, `the docked pane is 400px, got ${box.width}`);
      // The step back fades in, so the map is read once it settles.
      await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => null))));
      const map = await page.locator("#networkCanvas").evaluate(canvas => ({
        focused: canvas.querySelector("svg").hasAttribute("data-focused"),
        selected: canvas.querySelector(".rel-node.is-selected")?.dataset.node,
        dimmed: [...canvas.querySelectorAll(".rel-node:not(.is-near)")].map(node => getComputedStyle(node).opacity),
        active: canvas.querySelectorAll(".rel-edge.is-active").length,
      }));
      assert.equal(map.focused, true);
      assert.equal(map.selected, "party:demo-lender");
      assert.ok(map.dimmed.length > 0 && map.dimmed.every(opacity => opacity === "0.25"), "records not linked to the selection step back");
      assert.ok(map.active > 0, "the selection's links come forward");
      await page.waitForSelector('#networkCanvas .rel-pan-space svg[data-layout="layered"] .rel-node.is-selected');
      const settled = await page.locator("#networkCanvas").evaluate(async canvas => {
        await Promise.all(canvas.getAnimations({ subtree: true }).map(animation => animation.finished));
        await new Promise(requestAnimationFrame);
        const frame = canvas.getBoundingClientRect();
        const boxes = [...canvas.querySelectorAll(".rel-node.is-near > .rel-node-card, .rel-edge.is-active")]
          .map(node => node.getBoundingClientRect());
        const left = Math.min(...boxes.map(box => box.left));
        const right = Math.max(...boxes.map(box => box.right));
        const top = Math.min(...boxes.map(box => box.top));
        const bottom = Math.max(...boxes.map(box => box.bottom));
        const scroll = [canvas.scrollLeft, canvas.scrollTop];
        await new Promise(requestAnimationFrame);
        return {
          inside: left >= frame.left && right <= frame.right && top >= frame.top && bottom <= frame.bottom,
          centerOffset: [(left + right - frame.left - frame.right) / 2, (top + bottom - frame.top - frame.bottom) / 2],
          scroll,
          nextScroll: [canvas.scrollLeft, canvas.scrollTop],
          running: canvas.getAnimations({ subtree: true }).filter(animation => animation.playState === "running").length,
        };
      });
      assert.ok(settled.inside, "selected records, their neighbours and active links fit inside the canvas");
      assert.ok(settled.centerOffset.every(offset => Math.abs(offset) <= 1), "the neighbourhood is centered in the canvas");
      assert.equal(settled.running, 0);
      assert.deepEqual(settled.nextScroll, settled.scroll, "the framed map stays still");
    }
    await pane.locator('details[data-entry="demo-offer"] summary').click();
    assert.match(await pane.locator("details[open]").innerText(), /Original synthetic email/);
    await page.screenshot({ path: `out/test-artifacts/w14/detail-${width}.png`, animations: "disabled" });
    await page.keyboard.press("Escape");
    await pane.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("data-node")), "party:demo-lender", "Dismissal restores the exact opening record");
    await page.locator("#referralsTab").click();
    assert.equal(await page.locator("#networkReferrals [data-node]").count(), 2);
    assert.match(await page.locator("#networkReferrals").innerText(), /100% win rate/);
    await page.screenshot({ path: `out/test-artifacts/w14/referrals-${width}.png`, animations: "disabled" });
    await filters(page);
    await page.locator("#networkTerritory").selectOption("Demo Inland");
    assert.equal(await page.locator("#networkReferrals [data-node]").count(), 0);
    assert.equal(await page.locator("#networkFilterCount").textContent(), "1");
    if (width === 1440) assert.equal(await page.locator("#networkChips .v2-chip").innerText(), "Demo Inland");
    await page.locator("#networkReset").click();
    assert.equal(await page.locator("#networkReferrals [data-node]").count(), 2);
    assert.deepEqual(h.errors, []);
    assert.ok(h.verbs.every((v) => ["deal-room-board", "morning-brief", "deal-room-changes", "unread-count", "list-feature-switches", "list-doc-suggestions"].includes(v)));
  });

for (const width of [1440, 320])
  test(`W14 records keep full identity in their accessible names at ${width}px`, async (t) => {
    const h = await open(t, width),
      { page } = h;
    h.setMode("twins");
    await page.goto("http://localhost/relationships?mode=live");
    const scope = width === 320 ? "#networkNodes" : "#networkCanvas";
    await page.waitForSelector(`${scope} [data-node]`);
    const shown = await page.locator(`${scope} [data-node]`).evaluateAll(nodes => nodes.map(node => node.querySelector(".rel-node-name, .rel-row-name").textContent));
    assert.equal(shown.filter(text => text.startsWith("Demo Healthcare Lending")).length, 2, "both similar names remain present for accessible identification");
    for (const side of ["North", "South"]) {
      const name = width === 1440
        ? new RegExp(`^Demo Healthcare Lending ${side} Partners, Vendor · Demo Coast$`)
        : new RegExp(`^Demo Healthcare Lending ${side} Partners\\b`);
      assert.equal(await page.locator(scope).getByRole("button", { name }).count(), 1);
    }
    await filters(page);
    await page.locator("#networkSearch").fill("Demo Healthcare Lending North Partners");
    await expect(page.locator(`${scope} [data-node]`)).toHaveCount(1);
    assert.doesNotMatch(await page.locator(scope).textContent(), /V-SUP-901/);
    await page.locator("#networkSearch").fill("");
    await expect(page.locator(scope).getByRole("button", { name: /Demo Healthcare Lending South Partners/ })).toHaveCount(1);
    await closeMenu(page);
    await page.addScriptTag({ content: axe.source });
    const audit = await page.evaluate(scope => window.axe.run(document.querySelector(scope), { runOnly: ["label-content-name-mismatch"] }), scope);
    assert.deepEqual(audit.violations, []);
    assert.deepEqual(audit.incomplete, []);
    const passed = (audit.passes[0]?.nodes || []).map(node => node.html);
    if (width === 1440) for (const id of ["party:demo-lender", "party:demo-build"])
      assert.ok(passed.some(html => html.includes(`data-node="${id}"`)), `${id} shows a label contained in its name`);
    assert.deepEqual(h.errors, []);
  });

test("W14 autonomous refresh retains filters and expanded evidence, recovers failure and clears auth", async (t) => {
  const h = await open(t),
    { page } = h;
  await page.goto("http://localhost/relationships?mode=live&view=list");
  await page.waitForSelector("#networkNodes [data-node]");
  await filters(page);
  await page.locator("#networkSearch").fill("Lending");
  assert.equal(await page.locator("#networkNodes [data-node]").count(), 1);
  await closeMenu(page);
  await page.locator("#networkNodes [data-node]").click();
  await page.locator(`${PANE} .rel-detail summary`).first().click();
  h.setVersion(1);
  await returnToTab(page);
  await page.waitForFunction(() => document.querySelector("#networkDetail").textContent.includes("Demo refreshed summary"));
  assert.equal(await page.locator(`${PANE} .rel-detail details`).first().getAttribute("open"), "");
  await filters(page);
  assert.equal(await page.locator("#networkSearch").inputValue(), "Lending");
  await closeMenu(page);
  h.setMode("fail");
  await page.clock.fastForward(121_000);
  await page.waitForFunction(() => document.querySelector("#networkNotice").textContent.includes("unavailable"));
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
  await page.goto("http://localhost/relationships?mode=live&view=list");
  await page.locator('#networkNodes [data-node="party:demo-lender"]').click();
  const heading = page.locator("#relationshipTitle", { hasText: "Demo Healthcare Lending" });
  await heading.waitFor();
  const rows = await page.locator("#networkNodes [data-node]").count();
  const reading = Promise.withResolvers();
  const release = Promise.withResolvers();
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
  await page.goto("http://localhost/relationships?mode=live&view=list");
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

test("W14 malformed data, zoom fit and measured reduced motion", async (t) => {
  const h = await open(t),
    { page } = h;
  h.setMode("malformed");
  await page.goto("http://localhost/relationships?mode=live");
  await page.waitForFunction(() => document.querySelector("#networkNotice").textContent.includes("unavailable"));
  assert.equal(await page.locator(".rel-node").count(), 0);
  h.setMode("ok");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.waitForSelector(".rel-node");
  await page.locator("#networkZoomIn").click();
  assert.match(await page.locator("#networkScene").getAttribute("transform"), /scale\(1.2\)/);
  await page.locator("#networkFit").click();
  assert.match(await page.locator("#networkScene").getAttribute("transform"), /scale\(1\)/);
  const dragged = page.locator('#networkCanvas [data-node="party:demo-lender"]');
  const before = await dragged.getAttribute("transform");
  await dragLender(page);
  assert.notEqual(await dragged.getAttribute("transform"), before);
  assert.equal(await page.locator(PANE).count(), 0, "a drag never selects");
  const animated = () => page.locator("#networkCanvas").evaluate((root) => [...root.querySelectorAll("*")].filter((n) => getComputedStyle(n).animationName !== "none").length);
  assert.equal(await animated(), 0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await animated(), 0);
  assert.equal(await page.locator(".rel-node-card").first().evaluate((n) => getComputedStyle(n).transitionDuration), "0s");
  assert.equal(await page.locator(".rel-node").count(), PEOPLE_ON_MAP);
  assert.deepEqual(h.errors, []);
});

test("R2 relationship URL filters survive boot and intentional reset survives tab return and reload", async (t) => {
  const h = await open(t),
    { page } = h;
  await page.goto("http://localhost/relationships?mode=live&territory=Demo+Coast&vertical=dental");
  await page.waitForSelector(".rel-node");
  assert.equal(new URL(page.url()).searchParams.get("territory"), "Demo Coast");
  assert.equal(new URL(page.url()).searchParams.get("vertical"), "dental");
  await filters(page);
  assert.equal(await page.locator("#networkTerritory").inputValue(), "Demo Coast");
  const refreshed = page.waitForResponse("**/api/v1/business/relationships*");
  await page.locator("#networkReset").click();
  await returnToTab(page);
  await refreshed;
  await page.waitForFunction(() => document.querySelector("#networkRefresh").getAttribute("aria-busy") === "false");
  assert.equal(await page.locator("#networkTerritory").inputValue(), "");
  assert.equal(await page.locator("#networkVertical").inputValue(), "");
  assert.equal(new URL(page.url()).searchParams.has("territory"), false);
  await page.reload();
  await page.waitForSelector(".rel-node");
  await filters(page);
  assert.equal(await page.locator("#networkTerritory").inputValue(), "");
  assert.equal(await page.locator(".rel-node").count(), PEOPLE_ON_MAP);
  assert.deepEqual(h.errors, []);
});

for (const failure of ["auth", "expiry"])
  test(`R6 ${failure} invalidates relationship detail, facets, counts and controls`, async (t) => {
    const h = await open(t),
      { page } = h;
    await page.goto("http://localhost/relationships?mode=live");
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
    await page.waitForFunction(() => document.querySelector("#networkNotice").textContent.includes("unavailable"));
    assert.equal(await page.locator(PANE).count(), 0);
    assert.equal(await page.locator("#networkNodes [data-node], #networkCanvas [data-node]").count(), 0);
    assert.equal(await page.locator("#networkSummary").textContent(), "");
    assert.equal(await page.locator("#networkMore").isVisible(), false);
    for (const id of ["networkZoomIn", "networkCentre", "networkPaneToggle"])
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
  await page.goto("http://localhost/relationships?mode=live&view=list&q=Demo+Contact");
  const contact = page.locator('#networkNodes [data-node="party:demo-contact"]');
  await contact.waitFor();
  assert.match(await contact.innerText(), /45 connections/);
  await contact.click();
  const pane = page.locator(PANE);
  assert.match(await pane.locator("#relationshipConnections").innerText(), /45/);
  await pane.getByRole("button", { name: "Show more", exact: true }).click();
  await pane.getByRole("button", { name: "Show more", exact: true }).click();
  assert.equal(await pane.locator(".rel-connection").count(), 45);
  assert.match(await pane.innerText(), /Introduced · via Demo Contact \(TBD\)/);
  await page.keyboard.press("Escape");
  await filters(page);
  await page.locator("#networkSearch").fill("Demo Isolated");
  await closeMenu(page);
  const isolated = page.locator('#networkNodes [data-node="party:demo-isolated"]');
  assert.match(await isolated.innerText(), /0 connections/);
  await isolated.click();
  assert.equal(await pane.getByText("No connections recorded", { exact: true }).count(), 1);
});

test("A contact's connections show newest first in batches", async (t) => {
  const h = await open(t, 390),
    { page } = h;
  h.setMode("connections");
  await page.goto("http://localhost/relationships?mode=live&q=Demo+Contact");
  await page.locator('#networkNodes [data-node="party:demo-contact"]').click();
  const sheet = page.getByRole("dialog");
  const entries = sheet.locator(".rel-connection");
  const more = sheet.getByRole("button", { name: "Show more", exact: true });
  assert.equal(await entries.count(), 20);
  assert.match(await entries.first().innerText(), /Demo Link 45/);
  assert.match(await entries.last().innerText(), /Demo Link 26/);
  await more.click();
  assert.equal(await entries.count(), 40);
  await more.click();
  assert.equal(await entries.count(), 45);
  assert.match(await entries.last().innerText(), /Demo Link 1\b/);
  assert.equal(await more.count(), 0);
});

test("Reciprocal links show one connection with every label and the latest date", async (t) => {
  const { page, setMode } = await open(t);
  setMode("reciprocal");
  await page.goto("http://localhost/relationships?mode=live&view=list&q=Demo+Contact");
  const contact = page.locator('#networkNodes [data-node="party:demo-contact"]');
  await contact.waitFor();
  assert.match(await contact.innerText(), /45 connections/);
  await contact.click();
  const heading = page.locator("#relationshipConnections");
  assert.equal((await heading.innerText()).replace(/\s+/g, " "), "Connections 45");
  const link = page.locator(`${PANE} [data-open-node="party:demo-linked-2"]`);
  const entry = page.locator(`${PANE} .rel-connection`).filter({ has: page.locator('[data-open-node="party:demo-linked-2"]') });
  assert.equal(await entry.count(), 1);
  const [kind, ...labels] = (await link.locator(".v2-row-meta").innerText()).split(" · ");
  assert.equal(kind, "Contact");
  assert.deepEqual(labels.sort(), ["Knows", "Works with"]);
  assert.deepEqual(await entry.locator("time").evaluateAll(times => times.map(time => time.dateTime)), ["2026-02-02"]);
  assert.match(await entry.innerText(), /Demo project notes/);
  await link.click();
  assert.equal((await heading.innerText()).replace(/\s+/g, " "), "Connections 1");
  assert.equal(await page.locator("#relationshipTitle").evaluate(node => node === document.activeElement), true, "a chosen connection takes focus to its title");
});

test("Tied connections keep the same first 20 when a refresh reverses the links", async (t) => {
  const { page, setMode, setVersion } = await open(t);
  setMode("connection-ties");
  await page.goto("http://localhost/relationships?mode=live&view=list&q=Demo+Contact");
  await page.locator('#networkNodes [data-node="party:demo-contact"]').click();
  const pane = page.locator(PANE);
  const linkedIds = () => pane.locator("[data-open-node]").evaluateAll(buttons => buttons.map(button => button.dataset.openNode));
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
  await page.goto("http://localhost/relationships?mode=live&node=party:demo-isolated");
  const notice = page.locator("#networkNotice");
  await notice.waitFor();
  assert.match(await notice.innerText(), /unavailable/i);
  const again = notice.getByRole("button", { name: "Retry", exact: true });
  assert.equal(await again.count(), 1);
  h.setMode("connections");
  await again.click();
  const pane = page.locator(PANE);
  const empty = pane.getByText("No connections recorded", { exact: true });
  await empty.waitFor();
  h.setMode("fail");
  await returnToTab(page);
  await page.waitForFunction(() => !document.querySelector("#networkNotice").hidden);
  assert.equal(await empty.count(), 0);
  h.setMode("connections");
  await pane.getByRole("button", { name: "Retry", exact: true }).click();
  await empty.waitFor();
  assert.deepEqual(h.errors, []);
});

test("R7 malformed optional field is rejected without poisoning retained snapshot or later interactions", async (t) => {
  const h = await open(t),
    { page } = h;
  await page.goto("http://localhost/relationships?mode=live");
  await page.waitForSelector(".rel-node");
  const before = await page.locator("#networkCanvas").textContent();
  h.setMode("territory");
  await returnToTab(page);
  await page.waitForFunction(() => !document.querySelector("#networkNotice").hidden);
  assert.equal(await page.locator("#networkCanvas").textContent(), before);
  await filters(page);
  await page.locator("#networkReset").click();
  await closeMenu(page);
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.locator("#networkZoomIn").click();
  assert.deepEqual(h.errors, []);
  assert.equal(await page.locator(".rel-node").count(), PEOPLE_ON_MAP);
  assert.equal(await page.locator("#networkUpdated").isVisible(), true);
});

test("W14 drag stays pending during graph resizing and uses the settled center", async (t) => {
  const browser = await chromium.launch();
  let dragging;
  // Drain input before closing its page, including on assertion failure.
  t.after(async () => {
    try { await dragging; } finally { await browser.close(); }
  });
  const page = await browser.newPage();
  await page.clock.install({ time: new Date() });
  await componentDocument(page, 'http://localhost', {html: `
    <style>
      #canvas { width: 820px; transition: width 2s linear; }
      svg { display: block; width: 100%; height: 200px; }
    </style>
    <div id="canvas"><svg viewBox="0 0 820 200">
      <g id="networkScene" transform="translate(0 0)">
        <rect data-node="party:demo-lender" x="300" y="50" width="100" height="100" />
      </g>
    </svg></div>
  `});
  await page.evaluate(() => {
    window.dragInputs = [];
    document.querySelector('[data-node="party:demo-lender"]').addEventListener("pointerdown", event => {
      window.dragInputs.push({ x: event.clientX, y: event.clientY, width: document.querySelector("#canvas").getBoundingClientRect().width });
    });
    document.querySelector("#canvas").getBoundingClientRect();
    document.querySelector("#canvas").style.width = "320px";
  });
  await page.waitForFunction(() => document.getAnimations().some(animation => animation.playState === "running"));
  let completed = false;
  dragging = dragLender(page).then(() => { completed = true; });
  await delay(150);
  assert.equal(completed, false, "drag must stay pending while the target is moving");
  assert.deepEqual(await page.evaluate(() => window.dragInputs), [], "no input before geometry settles");
  await dragging;
  const box = await page.locator('[data-node="party:demo-lender"]').boundingBox();
  const inputs = await page.evaluate(() => window.dragInputs);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].width, 320, "measure only after the resize finishes");
  assert.ok(Math.abs(inputs[0].x - (box.x + box.width / 2)) <= 1);
  assert.ok(Math.abs(inputs[0].y - (box.y + box.height / 2)) <= 1);
});

for (const width of [1440, 390])
  test(`S8 relationship names fit their cards and structured deal names read as text at ${width}px`, async (t) => {
    const { page, setMode } = await open(t, width);
    setMode("labels");
    await page.goto("http://localhost/relationships?mode=live");
    // The map first draws a grid, then replaces it with the layered layout; measure the final drawing.
    await page.waitForSelector(width === 390 ? "#networkNodes [data-node]" : '#networkCanvas svg[data-layout="layered"] .rel-node');
    assert.doesNotMatch(await page.locator("#networkNodes").textContent(), /"value"/);
    assert.match(await page.locator("#networkNodes").textContent(), /Demo Dental Relocation/);
    const overflow = await page.locator(".rel-node").evaluateAll(nodes => nodes.flatMap(n => {
      const box = n.querySelector(".rel-node-card").getBoundingClientRect();
      return [...n.querySelectorAll("foreignObject")].filter(text => {
        const r = text.getBoundingClientRect();
        return r.left < box.left - 1 || r.right > box.right + 1 || r.bottom > box.bottom + 1;
      }).map(text => text.textContent);
    }));
    assert.deepEqual(overflow, []);
    const font = await page.locator(width === 390 ? "#networkNodes .rel-row-name" : ".rel-node").first().evaluate(n => {
      if (!n.ownerSVGElement) return parseFloat(getComputedStyle(n).fontSize);
      return parseFloat(getComputedStyle(n.querySelector(".rel-node-name")).fontSize) * n.ownerSVGElement.getScreenCTM().a;
    });
    assert.ok(font >= 12, `rendered record name ${font}px`);
  });

test("Relationships live boot loads its selected adapter without the fixture adapter", async (t) => {
  const { page } = await open(t),
    scripts = [];
  page.on("request", request => scripts.push(new URL(request.url()).pathname));
  await page.goto("http://localhost/relationships?mode=live");
  await page.locator('#networkNodes [data-node="party:demo-lender"]').waitFor({ state: "attached" });
  assert.equal(scripts.includes("/js/fixture-client.js"), false);
  assert.equal(scripts.includes("/js/live-client.js"), true);
});

for (const width of [1440, 390]) for (const theme of ["light", "dark"])
  test(`H05 Relationships keeps the recorded introduction path at ${width}px ${theme}`, async (t) => {
    const { page, errors, setMode } = await open(t, width);
    await page.addInitScript(theme => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true, dell: true } })), theme);
    setMode("connector");
    await page.goto("http://localhost/relationships?mode=live&view=referrals");
    const region = "#networkIntroductions";
    const path = page.locator(`${region} [data-node]`);
    await path.waitFor();
    assert.equal(await path.locator(".v2-row-title").innerText(), "Demo Healthcare Lending → Demo Practice Builders → Demo Dental Expansion");
    await path.focus();
    await page.keyboard.press("Enter");
    await page.locator(PANE).waitFor();
    assert.equal(await page.locator("#relationshipTitle").innerText(), "Demo Dental Expansion");
    await page.keyboard.press("Escape");
    await page.locator(PANE).waitFor({ state: "detached" });
    assert.equal(await path.evaluate(node => node === document.activeElement), true);
    await page.addScriptTag({ content: axe.source });
    const audit = await page.evaluate(region => window.axe.run(document.querySelector(region), { runOnly: ["color-contrast"] }), region);
    assert.deepEqual(audit.violations, []);
    assert.deepEqual(audit.incomplete, []);
    await path.screenshot({ path: `out/test-artifacts/w14/h05-path-Relationships-${width}-${theme}.png`, animations: "disabled" });
    setMode("ok");
    await returnToTab(page);
    await page.waitForFunction(region => document.querySelector(`${region} .v2-row-title`)?.textContent === "Demo Healthcare Lending → Demo Dental Expansion", region);
    assert.deepEqual(errors, []);
  });

test("H05 introduction details omit internal tags and repeated evidence", async (t) => {
  const { page, errors, setMode } = await open(t);
  setMode("duplicate");
  await page.goto("http://localhost/relationships?mode=live&view=referrals");
  await page.locator("#networkIntroductions [data-node]").click();
  const detail = page.locator(`${PANE} .rel-detail`);
  await detail.waitFor();
  const text = await detail.innerText();
  assert.doesNotMatch(text, /dental|joe|party:|demo-offer|Details/);
  assert.equal(await detail.locator("details").count(), 0);
  assert.match(text, /Worked together on equipment financing; offered an introduction/);
  assert.deepEqual(errors, []);
});

test("H05 dates identify the recorded relationship without inventing a meeting", async (t) => {
  const { page, errors } = await open(t);
  await page.goto("http://localhost/relationships?mode=live&view=referrals");
  await page.locator("#networkIntroductions [data-node]").click();
  const detail = page.locator(`${PANE} .rel-detail`);
  await detail.waitFor();
  const dates = detail.locator("time");
  const meta = detail.locator('[aria-labelledby="relationshipConnections"] .v2-row-meta');
  assert.deepEqual(await meta.allTextContents(), ["Client · Referred", "Vendor · Can introduce"]);
  assert.deepEqual(await dates.allTextContents(), ["Oct 1, 2026", "Oct 1, 2026"]);
  assert.deepEqual(await dates.evaluateAll(nodes => nodes.map(node => node.dateTime)), ["2026-10-01T15:00:00Z", "2026-10-01T15:00:00Z"]);
  assert.doesNotMatch(await detail.innerText(), /Met on|Employer/);
  assert.deepEqual(errors, []);
});

test("H05 Relationships renders route names as literal text", async (t) => {
  const { page, errors, setMode } = await open(t);
  setMode("route-text");
  await page.goto("http://localhost/relationships?mode=live");
  const graphName = page.locator("#networkCanvas .rel-node-name").filter({ hasText: "Demo <em>Lending</em> & Partners" });
  await graphName.waitFor();
  assert.equal((await graphName.textContent()).trim(), "Demo <em>Lending</em> & Partners");
  assert.equal(await graphName.locator("em").count(), 0);
  assert.equal(await graphName.evaluate(node => node.closest("foreignObject").namespaceURI), "http://www.w3.org/2000/svg");
  await page.locator("#referralsTab").click();
  const route = page.locator("#networkIntroductions .v2-row-title");
  assert.equal(await route.innerText(), "Demo <em>Lending</em> & Partners → Demo Dental Expansion");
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
    ]) {
      await page.goto(`http://localhost/relationships?mode=live&node=${encodeURIComponent(id)}`);
      const link = page.locator(PANE).getByRole("link", { name: `Open ${kind}`, exact: true });
      await link.waitFor();
      assert.equal(await link.getAttribute("href"), destination);
      await link.click();
      await page.waitForURL(`http://localhost${destination}`);
    }
    await page.goto("http://localhost/relationships?mode=live&node=party%3Ademo-isolated");
    const pane = page.locator(PANE);
    await pane.getByText("No connections recorded").waitFor();
    assert.equal(await pane.getByRole("link", { name: /^Open / }).count(), 0);
  });

for (const view of ["map", "list"]) for (const [refresh, removed, expected] of [
  ["identical", null, "demo-build"],
  ["opener removed", "party:demo-build", null],
  ["no records remain", "*", "heading"],
]) test(`Focus stays in the ${view} after a refresh when ${refresh}`, async (t) => {
  const { page, setMode } = await open(t);
  const scope = view === "map" ? "#networkCanvas" : "#networkNodes";
  await page.goto(`http://localhost/relationships?mode=live&view=${view}`);
  if (view === "map") await page.waitForSelector('#networkCanvas svg[data-layout="layered"] [data-node="party:demo-build"]');
  const opener = page.locator(`${scope} [data-node="party:demo-build"]`);
  await opener.focus();
  const before = await nodeIds(page, scope);
  const oldRow = await opener.elementHandle();
  if (removed) setMode(`without:${removed}`);
  await returnToTab(page);
  await page.waitForFunction(el => !el.isConnected, oldRow);
  const focus = await page.evaluate(() => {
    const active = document.activeElement;
    return [active.closest("[data-relationship-surface]")?.id, active.matches("h2") ? "heading" : active.dataset.node?.split(":").at(-1)];
  });
  const after = await nodeIds(page, scope);
  const replacement = expected ?? after[Math.min(before.indexOf("party:demo-build"), after.length - 1)].split(":").at(-1);
  assert.deepEqual(focus, [`${view}View`, replacement], "Focus stays in the original surface");
});

test("Closing the pane returns focus to the row that opened it, even after choosing a connection", async (t) => {
  const { page } = await open(t);
  await page.goto("http://localhost/relationships?mode=live&view=list");
  const opener = page.locator('#networkNodes [data-node="party:demo-build"]');
  await opener.click();
  await page.locator(`${PANE} [data-open-node="party:demo-client"]`).click();
  assert.equal(await page.locator("#relationshipTitle").innerText(), "Demo Coastal Dental");
  assert.equal(await page.locator('#networkNodes [data-node="party:demo-client"]').getAttribute("aria-current"), "true", "the list marks the record the pane shows");
  await page.getByRole("button", { name: "Close relationship" }).click();
  await page.locator(PANE).waitFor({ state: "detached" });
  assert.equal(await opener.evaluate(node => node === document.activeElement), true);
  assert.equal(await page.locator("#networkPaneToggle").getAttribute("aria-expanded"), "false");
  await page.locator("#networkPaneToggle").click();
  assert.equal(await page.locator("#relationshipTitle").innerText(), "Demo Coastal Dental", "the toggle reopens the chosen record");
});

test("Centered on finds any record and puts it at the centre of the map", async (t) => {
  const { page, errors } = await open(t);
  await page.goto("http://localhost/relationships?mode=live");
  await page.waitForSelector(".rel-node");
  await page.locator("#networkCentre").click();
  // Deals belong to Deal Teams, so the Network's centre offers people only.
  await page.locator("#networkCentreSearch").fill("Therapy Search");
  assert.equal(await page.locator(".rel-centre-menu [data-centre]").count(), 0);
  await page.locator("#networkCentreSearch").fill("Healthcare Lending");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#networkCentreName").innerText(), "Demo Healthcare Lending");
  assert.equal(new URL(page.url()).searchParams.get("node"), "party:demo-lender");
  assert.equal(await page.locator("#networkCanvas .rel-node.is-selected").getAttribute("data-node"), "party:demo-lender");
  assert.equal(await page.locator("#relationshipTitle").innerText(), "Demo Healthcare Lending");
  assert.equal(await page.locator("#networkCentre").evaluate(node => node === document.activeElement), true);
  await page.locator("#networkCentre").click();
  await page.locator('[data-centre=""]').click();
  assert.equal(await page.locator("#networkCentreName").innerText(), "Most connected");
  assert.equal(new URL(page.url()).searchParams.has("node"), false);
  assert.deepEqual(errors, []);
});

test("A connection opened inside the pane becomes the page address", async (t) => {
  const { page } = await open(t);
  const step = "00000000-0000-4000-8000-000000000001";
  await page.goto(`http://localhost/relationships?mode=live&node=party%3Ademo-build&step=${step}`);
  await page.locator(`${PANE} [data-open-node="party:demo-client"]`).click();
  const title = await page.locator("#relationshipTitle").textContent();
  const address = new URL(page.url());
  assert.equal(address.searchParams.get("node"), "party:demo-client");
  assert.equal(address.searchParams.has("step"), false, "The old record's step link is cleared");
  await page.reload();
  await page.locator("#relationshipTitle", { hasText: title }).waitFor();
});

test("A pane connection hidden by the filters stays open through a refresh", async (t) => {
  const { page } = await open(t);
  await page.goto("http://localhost/relationships?mode=live&kind=vendor&node=party%3Ademo-build");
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
