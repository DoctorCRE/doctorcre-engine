import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import { defaultQuery } from "../src/ui/js/workspace-business-model.ts";
import { renderScope, renderTiles } from "../src/ui/js/workspace-business-tiles.ts";
import { icon } from "../src/ui/primitives/index.ts";
import { required } from "./test-values.ts";

function setup(t: TestContext) {
  const { window } = new JSDOM("", { url: "https://example.test" });
  t.after(() => window.close());
  const { document } = window;
  const { el, svg, fragment } = dom(document);
  const nodes = {
    vendorTiles: el("div", { id: "vendorTiles" }),
    vendorScope: el("div", null),
    listRegion: el("section", null),
    summary: el("div", null),
    observedAt: el("div", null),
  };
  document.body.append(...Object.values(nodes));
  const focusWithoutScrolling = (target: Element | null) => {
    if (target instanceof window.HTMLElement) target.focus({ preventScroll: true });
  };
  return {
    window,
    context: { document, el, svg, fragment, dom: nodes, icon: (name: "left") => icon(name, 16, document) },
    tileActions: {
      readCounts: () => null,
      prepareList: () => {},
      reloadButton: () => el("button", { type: "button", "data-retry": "tiles" }, "Try again"),
      focusWithoutScrolling,
    },
    scopeActions: { readCategories: () => [{ slug: "lending", label: "Lenders" }], focusWithoutScrolling },
  };
}

const texts = (element: ParentNode, selector: string) =>
  Array.from(element.querySelectorAll(selector), (node) => node.textContent);
const vendorQuery = defaultQuery("vendors");
const clientQuery = defaultQuery("clients");
const vendorCount = (count: number, relationship: Record<string, number> = {}) => ({ count, quiet: 0, relationship });
const vendorCounts = {
  all: vendorCount(3, { core: 2, parked: 1 }),
  no_category: vendorCount(0),
  categories: [
    { slug: "lending", label: "Lenders", ...vendorCount(3, { core: 2, parked: 1 }) },
    { slug: "design", label: "Designers", ...vendorCount(1, { core: 1 }) },
  ],
};

test("unread categories show six busy skeletons and clear the previous scope and freshness", (t) => {
  const { context, tileActions } = setup(t);
  const { dom } = context;
  dom.observedAt.textContent = "Old timestamp";
  dom.listRegion.setAttribute("aria-busy", "true");
  let prepared = false;
  renderTiles({ ...context, view: { tiles: { status: "loading" } } }, vendorQuery, {
    ...tileActions,
    prepareList: () => {
      prepared = true;
    },
  });
  assert.equal(prepared, true);
  assert.equal(dom.vendorScope.hidden, true);
  assert.equal(dom.vendorTiles.getAttribute("aria-label"), "Vendor categories");
  assert.equal(dom.listRegion.getAttribute("aria-busy"), "false");
  assert.equal(dom.summary.textContent, "Checking…");
  assert.equal(dom.observedAt.textContent, "");
  assert.equal(dom.vendorTiles.querySelectorAll('[aria-busy="true"] > .vendor-tile-skeleton').length, 6);
});

test("failed categories offer a tile reload in an alert", (t) => {
  const { context, tileActions } = setup(t);
  const { dom } = context;
  renderTiles({ ...context, view: { tiles: { status: "error" } } }, clientQuery, tileActions);
  assert.equal(dom.summary.textContent, "Nothing loaded");
  assert.equal(dom.vendorTiles.querySelector('[role="alert"] p')?.textContent, "This did not load");
  assert.equal(dom.vendorTiles.querySelector('[role="alert"] button[data-retry="tiles"]')?.textContent, "Try again");
  assert.equal(dom.vendorTiles.querySelector("[aria-busy]"), null);
});

test("vendor tiles show proportional strips, stage counts, and the overlapping category note", (t) => {
  const { context, tileActions } = setup(t);
  const { dom } = context;
  renderTiles(
    { ...context, view: { tiles: { status: "ready", at: "2026-12-01T18:00:00Z" } } },
    { ...vendorQuery, owner: "dell" },
    { ...tileActions, readCounts: () => vendorCounts },
  );
  assert.equal(dom.summary.textContent, "3 vendors");
  assert.match(dom.observedAt.textContent ?? "", /^Updated .*12:00/);
  const all = required(dom.vendorTiles.querySelector('[data-tile="all"]'));
  assert.deepEqual(
    Array.from(all.querySelectorAll<HTMLElement>(".vendor-tile-strip > span"), (part) => [
      part.dataset.relationship,
      part.style.getPropertyValue("--share"),
    ]),
    [
      ["core", "2"],
      ["parked", "1"],
    ],
  );
  assert.deepEqual(texts(all, ".vendor-tile-mix li"), ["2 Core", "0 Established", "0 Building", "0 Prospective"]);
  assert.deepEqual(texts(all, ".vendor-tile-held li"), ["1 Parked"]);
  assert.equal(
    dom.vendorTiles.querySelector(".vendor-tiles-note")?.textContent,
    "Some vendors are in more than one category.",
  );
  const lending = required(dom.vendorTiles.querySelector<HTMLAnchorElement>('[data-tile="lending"]'));
  assert.equal(new URL(lending.href).searchParams.get("owner"), "dell");
  assert.equal(new URL(lending.href).searchParams.get("category"), "lending");
});

test("client tiles put populated categories first, use stage labels by count, and list eight recent clients", (t) => {
  const { context, tileActions } = setup(t);
  const zero = { total: 0, open_deal: 0, past_client: 0, no_deal_yet: 0 };
  const empty = { all: zero, not_set: zero, national_accounts: { ...zero, accounts: 0 }, practice_types: [] };
  const mix = { total: 3, open_deal: 1, past_client: 2, no_deal_yet: 0 };
  const rows = Array.from({ length: 9 }, (_, i) => ({
    id: `client-${i + 1}`,
    name: `Example Client ${i + 1}`,
    vertical: "Dental",
    city: "Example City",
    state: "IL",
    recorded_status_label: "Open deal",
  }));
  const { vendorTiles, summary } = context.dom;
  renderTiles({ ...context, view: { tiles: { status: "ready", base: { rows } } } }, clientQuery, {
    ...tileActions,
    readCounts: () => ({ ...empty, all: mix, practice_types: [{ ...mix, practice_type: "Dental" }], national: empty }),
  });
  assert.equal(vendorTiles.getAttribute("aria-label"), "Client categories");
  assert.deepEqual(texts(vendorTiles, ".vendor-tile-grid h2"), ["All clients", "Dental"]);
  assert.deepEqual(texts(vendorTiles, ".client-tiles-empty h2"), [
    "Chiropractic",
    "Medical",
    "Wellness",
    "Veterinary",
    "Optometry",
    "National accounts",
  ]);
  assert.deepEqual(texts(vendorTiles, '[data-tile="dental"] .vendor-tile-mix li'), ["1 Open deal", "2 Past clients"]);
  const recent = required(vendorTiles.querySelector(".recent-clients"));
  assert.deepEqual(
    texts(recent, "a .row-name"),
    rows.slice(0, 8).map((row) => row.name),
  );
  const first = required(recent.querySelector("a"));
  assert.equal(new URL(first.href).searchParams.get("record"), "client-1");
  assert.equal(first.lastElementChild?.textContent, "Dental · Example City, IL · Open deal");
  assert.equal(summary.textContent, "3 clients");

  renderTiles({ ...context, view: { tiles: { status: "ready", base: { rows: [] } } } }, clientQuery, {
    ...tileActions,
    readCounts: () => ({ ...empty, all: { ...zero, total: 1, no_deal_yet: 1 }, national: empty }),
  });
  assert.equal(summary.textContent, "1 client");
  assert.equal(vendorTiles.querySelector(".recent-clients"), null);
});

test("a tile keeps focus when its counts redraw", (t) => {
  const { context, tileActions } = setup(t);
  Object.defineProperty(globalThis, "CSS", { configurable: true, value: { escape: String } });
  t.after(() => Reflect.deleteProperty(globalThis, "CSS"));
  const workspace = { ...context, view: { tiles: { status: "ready" } } };
  const { vendorTiles } = context.dom;
  renderTiles(workspace, vendorQuery, { ...tileActions, readCounts: () => vendorCounts });
  const before = required(vendorTiles.querySelector<HTMLElement>('[data-tile="lending"]'));
  before.focus();
  renderTiles(workspace, vendorQuery, {
    ...tileActions,
    readCounts: () => ({ ...vendorCounts, all: vendorCount(4, { core: 3, parked: 1 }) }),
  });
  const after = required(vendorTiles.querySelector('[data-tile="lending"]'));
  assert.notEqual(before, after);
  assert.equal(context.document.activeElement, after);
});

test("the scope bar names the selected place and counts a ready or refreshing client list", (t) => {
  const { context, scopeActions } = setup(t);
  const { vendorScope } = context.dom;
  const clientList = { total: 9, page_count: 2, rows: [] };
  for (const [query, title] of [
    [{ ...vendorQuery, all: "true" }, "All vendors"],
    [{ ...vendorQuery, category: "lending" }, "Lenders"],
    [{ ...vendorQuery, no_category: "true" }, "No category"],
    [{ ...clientQuery, all: "true" }, "All clients9"],
    [{ ...clientQuery, tile: "dental" }, "Dental9"],
  ] as const) {
    renderScope(
      { ...context, view: { signedOut: false, list: { status: "refreshing", payload: clientList } } },
      query,
      scopeActions,
    );
    assert.equal(vendorScope.hidden, false);
    assert.equal(vendorScope.querySelector("#vendorScopeTitle")?.textContent, title);
    assert.deepEqual(texts(vendorScope, ".v2-count"), query.dataset === "clients" ? ["9"] : []);
  }
  renderScope(
    { ...context, view: { signedOut: false, list: { status: "loading", payload: clientList } } },
    { ...clientQuery, tile: "national" },
    scopeActions,
  );
  assert.equal(vendorScope.querySelector("#vendorScopeTitle")?.textContent, "National accounts");
  renderScope(
    { ...context, view: { signedOut: false, list: { status: "ready", payload: null } } },
    clientQuery,
    scopeActions,
  );
  assert.equal(vendorScope.hidden, true);
});

test("vendor stages keep selected zero-count chips and count the visible vendors", (t) => {
  const { context, scopeActions } = setup(t);
  const { vendorScope } = context.dom;
  const rows = [{ relationship_level: 3 }, { relationship_level: 3 }, { relationship_level: 1 }];
  const workspace = {
    ...context,
    view: { signedOut: false, list: { status: "ready", payload: { page_count: 1, total: 3, rows } } },
  };
  const query = { ...vendorQuery, category: "lending" };
  renderScope(workspace, { ...query, relationship: "core,parked" }, scopeActions);
  assert.deepEqual(texts(vendorScope, '.stage-chip[aria-pressed="true"]'), ["Core2", "Parked0"]);
  assert.deepEqual(texts(vendorScope, '.stage-chip[aria-pressed="false"]'), ["All stages", "Building1"]);
  assert.deepEqual(texts(vendorScope, "#vendorScopeTitle .v2-count"), ["2"]);
  renderScope(workspace, query, scopeActions);
  assert.deepEqual(texts(vendorScope, '.stage-chip[aria-pressed="true"]'), ["All stages"]);
  assert.deepEqual(texts(vendorScope, "#vendorScopeTitle .v2-count"), ["3"]);
});

test("the stage bar restores horizontal scroll and reveals the selected chip across a redraw", (t) => {
  const { window, context, scopeActions } = setup(t);
  Object.defineProperties(window.HTMLElement.prototype, {
    clientWidth: { configurable: true, value: 100 },
    scrollWidth: { configurable: true, value: 200 },
  });
  t.mock.method(window.HTMLElement.prototype, "getBoundingClientRect", function (this: HTMLElement) {
    return this.dataset.stage === "building" ? new window.DOMRect(110, 0, 20, 20) : new window.DOMRect(0, 0, 100, 20);
  });
  const rows = [{ relationship_level: 3 }, { relationship_level: 1 }];
  const workspace = {
    ...context,
    view: { signedOut: false, list: { status: "ready", payload: { page_count: 1, total: 2, rows } } },
  };
  const query = { ...vendorQuery, category: "lending" };
  renderScope(workspace, query, scopeActions);
  const before = required(context.dom.vendorScope.querySelector(".stage-chips"));
  before.scrollLeft = 40;
  const selected = { ...query, relationship: "building" };
  renderScope(workspace, selected, scopeActions);
  const after = required(context.dom.vendorScope.querySelector(".stage-chips"));
  assert.notEqual(after, before);
  assert.equal(after.scrollLeft, 78);
  renderScope(workspace, selected, scopeActions);
  assert.equal(context.dom.vendorScope.querySelector(".stage-chips"), after);
  assert.equal(after.scrollLeft, 78);
});
