import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import {
  type DirectoryListPayload,
  directoryReloadButton,
  emptyListKind,
  listNotices,
  openTab,
  paintList,
  paintListRefusal,
  renderChips,
  renderControls,
  renderEmpty,
  renderList,
  renderNotices,
  renderPager,
  renderTabs,
  showPressedTab,
} from "../src/ui/js/workspace-business-list.ts";
import { type DirectoryDataset, defaultQuery, type ViewQuery } from "../src/ui/js/workspace-business-model.ts";
import type { DirectoryTableRow } from "../src/ui/js/workspace-business-table.ts";
import { icon } from "../src/ui/primitives/index.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";
import { required } from "./test-values.ts";

type ClientTypeCounts = {
  practice_types: {
    practice_type: string;
    total: number;
    open_deal: number;
    past_client: number;
    no_deal_yet: number;
  }[];
  not_set: { total: number; open_deal: number; past_client: number; no_deal_yet: number };
};

function setup(
  t: TestContext,
  {
    dataset = "clients",
    query = dataset ? defaultQuery(dataset) : null,
    url = `https://example.test/${dataset ?? "clients"}`,
    signedOut = false,
    phone = false,
  }: {
    dataset?: DirectoryDataset | null;
    query?: ViewQuery | null;
    url?: string;
    signedOut?: boolean;
    phone?: boolean;
  } = {},
) {
  const { window } = new JSDOM("", { url });
  t.after(() => window.close());
  const { document } = window;
  const { el, svg, fragment } = dom(document);
  const tabsWrap = el("div", { id: "tabsWrap" });
  const tabs = el("div", { id: "directoryTabs" });
  tabsWrap.append(tabs);
  const search = el("input", { id: "searchInput", type: "search" });
  const resultsTitle = el("h1", { id: "resultsTitle" });
  const addRecord = el("button", { id: "addRecord", type: "button" });
  const chips = el("div", { id: "chipBar" });
  const notices = el("div", { id: "noticeRegion" });
  const summary = el("div", { id: "resultSummary", tabindex: "-1" });
  const observedAt = el("div", { id: "observedAt" });
  const listRegion = el("section", { id: "listRegion" });
  const list = el("ul", { id: "recordList" });
  const scrollSentinel = el("div", { id: "scrollSentinel" });
  listRegion.append(list, scrollSentinel);
  const vendorTiles = el("div", { id: "vendorTiles", hidden: "" });
  const renewals = el("div", { id: "clientRenewals", hidden: "" });
  const anniversaries = el("div", { id: "clientAnniversaries", hidden: "" });
  const scopeMine = el("button", { type: "button", "data-owner": "mine" }, "Mine");
  const scopeAll = el("button", { type: "button", "data-owner": "all" }, "All");
  const groupNone = el("button", { type: "button", "data-group": "none" }, "None");
  const groupType = el("button", { type: "button", "data-group": "type" }, "Type");

  document.body.append(
    tabsWrap,
    search,
    resultsTitle,
    addRecord,
    chips,
    notices,
    summary,
    observedAt,
    listRegion,
    vendorTiles,
    renewals,
    anniversaries,
    scopeMine,
    scopeAll,
    groupNone,
    groupType,
  );

  const clearedTimers: number[] = [];
  const observed: Element[] = [];
  const unobserved: Element[] = [];
  const focusWithoutScrolling = (target: Element | null | undefined) => {
    if (target instanceof window.HTMLElement) target.focus({ preventScroll: true });
  };

  const workspace: {
    window: { clearTimeout(id: number): void };
    document: Document;
    el: typeof el;
    svg: typeof svg;
    fragment: typeof fragment;
    icon: (name: Parameters<typeof icon>[0]) => SVGElement;
    dom: {
      tabs: HTMLElement;
      search: HTMLInputElement;
      resultsTitle: HTMLElement;
      addRecord: HTMLButtonElement;
      chips: HTMLElement;
      notices: HTMLElement;
      summary: HTMLElement;
      observedAt: HTMLElement;
      listRegion: HTMLElement;
      list: HTMLElement;
      vendorTiles: HTMLElement;
      renewals: HTMLElement;
      anniversaries: HTMLElement;
    };
    phoneWidth: { matches: boolean };
    partyEditor: { setDataset(dataset: DirectoryDataset): void } | null;
    searchTimer: number | null;
    scopeButtons: HTMLElement[];
    groupButtons: HTMLElement[];
    unmountRenewals: (() => void) | null | undefined;
    pagerObserver: { observe(target: Element): void; unobserve(target: Element): void };
    view: {
      dataset: DirectoryDataset | null;
      query: ViewQuery | null;
      facets: Record<string, unknown>;
      signedOut: boolean;
      recordId: string | null;
      freshnessKey: string | null;
      failedPage: number | null;
      refreshFailed: boolean;
      loadingMore: object | null;
      loadedRows: DirectoryTableRow[] | undefined;
      loadedPageCount: number | undefined;
      list: { status: string; payload: DirectoryListPayload | null; code: string | null };
    };
  } = {
    window: {
      clearTimeout: (id: number) => {
        clearedTimers.push(id);
      },
    },
    document,
    el,
    svg,
    fragment,
    icon: (name: Parameters<typeof icon>[0]) => icon(name, 16, document),
    dom: {
      tabs,
      search,
      resultsTitle,
      addRecord,
      chips,
      notices,
      summary,
      observedAt,
      listRegion,
      list,
      vendorTiles,
      renewals,
      anniversaries,
    },
    phoneWidth: { matches: phone },
    partyEditor: null,
    searchTimer: null,
    scopeButtons: [scopeMine, scopeAll],
    groupButtons: [groupNone, groupType],
    unmountRenewals: null,
    pagerObserver: {
      observe: (target: Element) => {
        observed.push(target);
      },
      unobserve: (target: Element) => {
        unobserved.push(target);
      },
    },
    view: {
      dataset,
      query,
      facets: {},
      signedOut,
      recordId: null,
      freshnessKey: null,
      failedPage: null,
      refreshFailed: false,
      loadingMore: null,
      loadedRows: undefined,
      loadedPageCount: 1,
      list: {
        status: "loading",
        payload: null,
        code: null,
      },
    },
  };

  const calls: string[] = [];
  const ports = {
    partySavesOn: () => false,
    syncPaneToggle: () => {
      calls.push("syncPaneToggle");
    },
    focusWithoutScrolling,
    currentHref: () => `/${dataset ?? "clients"}?q=dental`,
    renderVendorTerritories: () => {
      calls.push("renderVendorTerritories");
    },
    renderScope: () => {
      calls.push("renderScope");
    },
    showRenewals: () => {
      calls.push("showRenewals");
    },
    mountAnniversaries: (entering: boolean) => {
      calls.push(`mountAnniversaries:${entering}`);
    },
    renderTiles: () => {
      calls.push("renderTiles");
    },
    renderTableFilters: (_payload: DirectoryListPayload) => {
      calls.push("renderTableFilters");
    },
    readClientCounts: (): ClientTypeCounts | null => null,
  };

  return {
    window,
    document,
    workspace,
    ports,
    calls,
    clearedTimers,
    observed,
    unobserved,
    scrollSentinel,
    tabsWrap,
  };
}

function validFixturePayload(path: string): DirectoryListPayload {
  const payload = directoryFixture(`https://example.test${path}`);
  if (!Array.isArray(payload.rows) || typeof payload.total !== "number" || typeof payload.page_count !== "number") {
    throw new Error(`Expected synthetic list payload for ${path}`);
  }
  // Synthetic fixture matches DirectoryListPayload contract verified by validListPayload.
  return payload as DirectoryListPayload;
}

const texts = (root: ParentNode, selector: string) =>
  [...root.querySelectorAll(selector)].map((node) => node.textContent);

test("openTab, emptyListKind, and listNotices map directory state deterministically", () => {
  assert.equal(openTab("renewals", true, false), "renewals");
  assert.equal(openTab("anniversaries", true, true), "anniversaries");
  assert.equal(openTab(undefined, false, true), "tiles");
  assert.equal(openTab(undefined, false, false), "list");

  const clientQuery = defaultQuery("clients");
  assert.equal(emptyListKind({ out_of_range: true }, clientQuery), "out-of-range");
  assert.equal(emptyListKind({ out_of_range: false }, { ...clientQuery, q: "dental" }), "empty-no-matches");
  assert.equal(emptyListKind({ out_of_range: false }, clientQuery), "empty-no-records");

  assert.deepEqual(listNotices({ view: { failedPage: 2, refreshFailed: true, loadingMore: {} } }), [
    { kind: "unavailable", title: "Could not load more", copy: "", retry: true },
  ]);
  assert.deepEqual(listNotices({ view: { failedPage: null, refreshFailed: true, loadingMore: null } }), [
    { kind: "unavailable", title: "Could not refresh", copy: "Showing the last loaded list.", retry: true },
  ]);
  assert.deepEqual(listNotices({ view: { failedPage: null, refreshFailed: false, loadingMore: {} } }), [
    { kind: "loading", title: "Loading more…", copy: "" },
  ]);
  assert.deepEqual(listNotices({ view: { failedPage: null, refreshFailed: false, loadingMore: null } }), []);
});

test("directoryReloadButton renders a refresh SVG icon by default and plain text for custom labels", (t) => {
  const { workspace } = setup(t);
  const refresh = directoryReloadButton(workspace, "list");
  assert.equal(refresh.type, "button");
  assert.equal(refresh.className, "action secondary-action");
  assert.equal(refresh.dataset.retry, "list");
  assert.equal(refresh.getAttribute("aria-label"), "Refresh");
  assert.equal(refresh.getAttribute("title"), "Refresh");
  assert.equal(refresh.querySelector("svg.app-shell-icon.app-refresh-icon")?.getAttribute("aria-hidden"), "true");
  assert.equal(refresh.querySelectorAll("svg path").length, 2);

  const custom = directoryReloadButton(workspace, "tiles", "Try again", "v2-btn v2-btn--secondary");
  assert.equal(custom.className, "v2-btn v2-btn--secondary");
  assert.equal(custom.dataset.retry, "tiles");
  assert.equal(custom.textContent, "Try again");
  assert.equal(custom.querySelector("svg"), null);
  assert.equal(custom.hasAttribute("aria-label"), false);
  assert.equal(custom.hasAttribute("title"), false);
});

test("renderTabs renders clients and vendors tab sets, preserves focus across redraws, and slides pressed tab on phone width", (t) => {
  const { window, document, workspace, ports, tabsWrap } = setup(t, {
    dataset: "clients",
    query: { ...defaultQuery("clients"), status: "active_deal" },
  });
  renderTabs(workspace, ports);
  assert.deepEqual(texts(workspace.dom.tabs, "button.v2-tab"), [
    "Categories",
    "Active",
    "Past",
    "Closing anniversaries",
    "Renewals",
  ]);
  assert.deepEqual(texts(workspace.dom.tabs, 'button[aria-pressed="true"]'), ["Active"]);

  const activeButton = required(workspace.dom.tabs.querySelector<HTMLButtonElement>('[data-tab-status="active_deal"]'));
  activeButton.focus();
  renderTabs(workspace, ports);
  assert.equal(workspace.dom.tabs.querySelector('[data-tab-status="active_deal"]'), activeButton);

  workspace.view.query = { ...defaultQuery("clients"), tab: "renewals" };
  renderTabs(workspace, ports);
  assert.deepEqual(texts(workspace.dom.tabs, 'button[aria-pressed="true"]'), ["Renewals"]);
  assert.equal(document.activeElement, workspace.dom.tabs.children[1]);

  workspace.view.dataset = "vendors";
  workspace.view.query = defaultQuery("vendors");
  document.body.dataset.directoryView = "meetings";
  renderTabs(workspace, ports);
  assert.deepEqual(texts(workspace.dom.tabs, "button.v2-tab"), ["Categories", "People worth meeting"]);
  assert.deepEqual(texts(workspace.dom.tabs, 'button[aria-pressed="true"]'), ["People worth meeting"]);
  assert.equal(document.activeElement, workspace.dom.tabs.children[1]);

  workspace.phoneWidth.matches = true;
  t.mock.method(window.HTMLElement.prototype, "getBoundingClientRect", function (this: HTMLElement) {
    if (this.getAttribute("aria-pressed") === "true") return new window.DOMRect(140, 0, 80, 32);
    return new window.DOMRect(0, 0, 120, 32);
  });
  showPressedTab(workspace);
  assert.equal(workspace.dom.tabs.scrollLeft, 100);
  assert.equal(tabsWrap.scrollLeft, 100);
});

test("renderControls syncs search and clears timer only on authoritative sync, updates buttons and vendor disabled titles", (t) => {
  const { workspace, ports, clearedTimers } = setup(t, {
    dataset: "clients",
    query: { ...defaultQuery("clients"), q: "dental", owner: "mine", group: "type" },
  });
  const editorDatasets: DirectoryDataset[] = [];
  workspace.partyEditor = {
    setDataset: (next) => {
      editorDatasets.push(next);
    },
  };
  workspace.dom.search.value = "draft";
  workspace.dom.search.focus();
  workspace.searchTimer = 42;

  renderControls(workspace, ports);
  assert.deepEqual(editorDatasets, ["clients"]);
  assert.equal(workspace.dom.search.value, "draft");
  assert.equal(workspace.searchTimer, 42);
  assert.deepEqual(clearedTimers, []);
  assert.equal(workspace.dom.search.placeholder, "Find a client");
  assert.equal(workspace.dom.resultsTitle.textContent, "Clients");
  assert.equal(workspace.dom.addRecord.textContent, "+ Add client");
  assert.equal(workspace.dom.addRecord.hidden, false);
  assert.equal(workspace.dom.addRecord.disabled, false);
  assert.equal(workspace.dom.addRecord.hasAttribute("title"), false);
  assert.equal(workspace.scopeButtons[0]?.getAttribute("aria-pressed"), "true");
  assert.equal(workspace.scopeButtons[1]?.getAttribute("aria-pressed"), "false");
  assert.equal(workspace.groupButtons[0]?.getAttribute("aria-pressed"), "false");
  assert.equal(workspace.groupButtons[1]?.getAttribute("aria-pressed"), "true");

  renderControls(workspace, ports, { syncSearch: true });
  assert.equal(workspace.dom.search.value, "dental");
  assert.equal(workspace.searchTimer, null);
  assert.deepEqual(clearedTimers, [42]);

  workspace.partyEditor = null;
  workspace.view.dataset = "vendors";
  workspace.view.query = defaultQuery("vendors");
  renderControls(workspace, { ...ports, partySavesOn: () => false });
  assert.equal(workspace.dom.search.placeholder, "Find a vendor");
  assert.equal(workspace.dom.addRecord.textContent, "Add vendor");
  assert.equal(workspace.dom.addRecord.hidden, false);
  assert.equal(workspace.dom.addRecord.disabled, true);
  assert.equal(workspace.dom.addRecord.title, "Vendor saves are unavailable on this page.");

  renderControls(workspace, { ...ports, partySavesOn: () => true });
  assert.equal(workspace.dom.addRecord.title, "Waiting for vendor saves to load.");

  workspace.view.dataset = "clients";
  workspace.view.query = defaultQuery("clients");
  renderControls(workspace, { ...ports, partySavesOn: () => true });
  assert.equal(workspace.dom.addRecord.hidden, true);
  assert.equal(workspace.dom.addRecord.hasAttribute("title"), false);
});

test("renderChips and renderNotices render filter chips and retry button only when requested", (t) => {
  const { workspace } = setup(t, {
    dataset: "clients",
    query: { ...defaultQuery("clients"), q: "dental", owner: "joe" },
  });
  renderChips(workspace);
  const chipButtons = [...workspace.dom.chips.querySelectorAll<HTMLButtonElement>("button[data-chip]")];
  assert.deepEqual(
    chipButtons.map((button) => [button.dataset.chip, button.dataset.chipReset, button.getAttribute("aria-label")]),
    [
      ["owner", "all", "Remove Owner Joe"],
      ["q", "", "Remove Search dental"],
    ],
  );
  assert.equal(chipButtons[0]?.querySelector("svg") !== null, true);

  renderNotices(workspace, [
    { kind: "loading", title: "Loading more…", copy: "" },
    { kind: "unavailable", title: "Could not refresh", copy: "Showing the last loaded list.", retry: true },
  ]);
  const cards = [...workspace.dom.notices.querySelectorAll(".notice")];
  assert.equal(cards.length, 2);
  assert.equal(cards[0]?.className, "notice notice-loading");
  assert.equal(cards[0]?.querySelector("button[data-retry]"), null);
  assert.equal(cards[1]?.className, "notice notice-unavailable");
  assert.equal(cards[1]?.querySelector(".notice-title")?.textContent, "Could not refresh");
  assert.equal(cards[1]?.querySelector(".notice-copy")?.textContent, "Showing the last loaded list.");
  assert.equal(cards[1]?.querySelector('button[data-retry="list"]')?.getAttribute("aria-label"), "Refresh");
});

test("paintList preserves focus on surviving rows, falls back to summary when removed, and toggles aria-busy", (t) => {
  const { document, workspace, ports, calls } = setup(t);
  Object.defineProperty(globalThis, "CSS", { configurable: true, value: { escape: String } });
  t.after(() => Reflect.deleteProperty(globalThis, "CSS"));

  const row = (id: string, label: string) => workspace.el("li", null, workspace.el("a", { id, href: `#${id}` }, label));

  paintList(workspace, [row("row-a", "Alpha"), row("row-b", "Beta")], ports, { busy: true });
  assert.equal(workspace.dom.listRegion.getAttribute("aria-busy"), "true");
  assert.deepEqual(calls, ["syncPaneToggle"]);

  const linkA = required(workspace.dom.list.querySelector<HTMLAnchorElement>("#row-a"));
  linkA.focus();
  paintList(workspace, [row("row-a", "Alpha updated"), row("row-b", "Beta")], ports);
  const nextA = required(workspace.dom.list.querySelector<HTMLAnchorElement>("#row-a"));
  assert.notEqual(nextA, linkA);
  assert.equal(document.activeElement, nextA);
  assert.equal(workspace.dom.listRegion.getAttribute("aria-busy"), "false");

  paintList(workspace, [row("row-b", "Beta")], ports);
  assert.equal(document.activeElement, workspace.dom.summary);
});

test("renderEmpty shows Clear filters only when filters are active", (t) => {
  const { workspace, ports } = setup(t, {
    dataset: "clients",
    query: defaultQuery("clients"),
  });
  renderEmpty(workspace, "empty-no-records", ports);
  assert.equal(workspace.dom.list.querySelector(".empty-title")?.textContent, "No clients yet");
  assert.equal(workspace.dom.list.querySelector('button[data-chip="all"]'), null);

  workspace.view.query = { ...defaultQuery("clients"), q: "dental" };
  renderEmpty(workspace, "empty-no-matches", ports);
  assert.equal(workspace.dom.list.querySelector(".empty-title")?.textContent, "No clients match these filters");
  assert.equal(workspace.dom.list.querySelector('button[data-chip="all"]')?.textContent, "Clear filters");
});

test("paintListRefusal renders Sign in for unauthorized and reload button for unavailable", (t) => {
  const { workspace, ports } = setup(t, { dataset: "clients" });
  renderNotices(workspace, [{ kind: "loading", title: "Loading more…", copy: "" }]);

  paintListRefusal(workspace, "unauthorized", null, {
    ...ports,
    currentHref: () => "/clients?q=dental&status=active_deal",
  });
  assert.equal(workspace.dom.summary.textContent, "Signed out");
  assert.equal(workspace.dom.observedAt.textContent, "Session ended");
  assert.equal(workspace.dom.notices.children.length, 0);
  assert.equal(workspace.dom.list.querySelector('[role="alert"] .empty-title')?.textContent, "Your session has ended");
  const signIn = required(workspace.dom.list.querySelector<HTMLAnchorElement>('[role="alert"] a'));
  assert.equal(signIn.textContent, "Sign in");
  assert.equal(signIn.getAttribute("href"), "/auth/login?return_to=%2Fclients%3Fq%3Ddental%26status%3Dactive_deal");

  paintListRefusal(workspace, "unavailable", "UNREACHABLE", ports);
  assert.equal(workspace.dom.summary.textContent, "Nothing loaded");
  assert.equal(workspace.dom.observedAt.textContent, "");
  assert.equal(workspace.dom.list.querySelector('[role="alert"] .empty-title')?.textContent, "This did not load");
  assert.equal(workspace.dom.list.querySelector('[role="alert"] button[data-retry="list"]') !== null, true);
});

test("renderPager hides the sentinel on the final page and re-observes it when more pages exist", (t) => {
  const { workspace, observed, unobserved, scrollSentinel } = setup(t);
  workspace.view.loadedPageCount = 1;
  renderPager(workspace, { page_count: 3 });
  assert.equal(scrollSentinel.hidden, false);
  assert.deepEqual(unobserved, [scrollSentinel]);
  assert.deepEqual(observed, [scrollSentinel]);

  workspace.view.loadedPageCount = 3;
  renderPager(workspace, { page_count: 3 });
  assert.equal(scrollSentinel.hidden, true);
  assert.equal(observed.length, 1);
});

test("renderList routes renewals, anniversaries, and tiles tabs and unmounts renewals on exit", (t) => {
  const { document, workspace, ports, calls } = setup(t, {
    dataset: "clients",
    query: { ...defaultQuery("clients"), tab: "renewals" },
  });
  let unmounted = 0;
  workspace.unmountRenewals = () => {
    unmounted++;
  };
  workspace.dom.summary.textContent = "Old";
  workspace.dom.observedAt.textContent = "Old";
  renderList(workspace, ports);
  assert.equal(document.body.dataset.directoryTab, "renewals");
  assert.equal(workspace.dom.listRegion.hidden, true);
  assert.equal(workspace.dom.renewals.hidden, false);
  assert.equal(workspace.dom.anniversaries.hidden, true);
  assert.equal(workspace.dom.vendorTiles.hidden, true);
  assert.equal(workspace.dom.summary.textContent, "");
  assert.equal(workspace.dom.observedAt.textContent, "");
  assert.equal(unmounted, 0);
  assert.deepEqual(calls, ["renderVendorTerritories", "renderScope", "showRenewals"]);

  calls.length = 0;
  workspace.view.query = { ...defaultQuery("clients"), tab: "anniversaries" };
  renderList(workspace, ports);
  assert.equal(unmounted, 1);
  assert.equal(workspace.unmountRenewals, null);
  assert.equal(document.body.dataset.directoryTab, "anniversaries");
  assert.equal(workspace.dom.anniversaries.hidden, false);
  assert.deepEqual(calls, ["renderVendorTerritories", "renderScope", "mountAnniversaries:true"]);

  calls.length = 0;
  renderList(workspace, ports);
  assert.deepEqual(calls, ["renderVendorTerritories", "renderScope", "mountAnniversaries:false"]);

  calls.length = 0;
  workspace.view.query = defaultQuery("clients");
  renderList(workspace, ports);
  assert.equal(document.body.dataset.directoryTab, "tiles");
  assert.equal(workspace.dom.vendorTiles.hidden, false);
  assert.equal(workspace.dom.listRegion.hidden, true);
  assert.deepEqual(calls, ["renderVendorTerritories", "renderTiles"]);
});

test("renderList paints loading skeletons, refusals, single-group vendor category without group heading, and grouped rows with pager", (t) => {
  const { document, workspace, ports, calls, scrollSentinel } = setup(t, {
    dataset: "clients",
    query: { ...defaultQuery("clients"), all: "true" },
  });
  workspace.view.list.status = "loading";
  renderList(workspace, ports);
  assert.equal(document.body.dataset.directoryTab, "list");
  assert.equal(workspace.dom.listRegion.hidden, false);
  assert.equal(workspace.dom.listRegion.getAttribute("aria-busy"), "true");
  assert.equal(workspace.dom.summary.textContent, "Checking…");
  assert.equal(workspace.dom.observedAt.textContent, "Checking…");
  assert.equal(workspace.dom.list.querySelectorAll("li.record-skeleton").length, 8);

  workspace.view.signedOut = true;
  renderList(workspace, ports);
  assert.equal(workspace.dom.summary.textContent, "Signed out");
  assert.equal(workspace.dom.list.querySelector('[role="alert"] a')?.textContent, "Sign in");

  workspace.view.signedOut = false;
  const clientPayload = validFixturePayload("/api/v1/business/clients?page=1&owner=all&sort=name");
  workspace.view.dataset = "clients";
  workspace.view.query = { ...defaultQuery("clients"), all: "true", group: "owner" };
  workspace.view.list = { status: "ready", payload: clientPayload, code: null };
  workspace.view.loadedRows = clientPayload.rows;
  workspace.view.loadedPageCount = 1;
  calls.length = 0;
  renderList(workspace, ports);
  assert.equal(workspace.dom.listRegion.getAttribute("aria-busy"), "false");
  assert.equal(workspace.dom.summary.textContent, `${clientPayload.total} clients`);
  assert.ok(workspace.dom.list.querySelector("li.list-head"));
  assert.ok(workspace.dom.list.querySelectorAll("li.group-heading").length > 0);
  assert.equal(workspace.dom.list.querySelectorAll("li.record-item").length, clientPayload.rows.length);
  assert.equal(scrollSentinel.hidden, clientPayload.page_count <= 1);
  assert.equal(calls.includes("renderTableFilters"), true);

  const vendorPayload = validFixturePayload("/api/v1/business/vendors?page=1&owner=all&sort=name&category=banker");
  assert.ok(vendorPayload.rows.length > 0);
  workspace.view.dataset = "vendors";
  workspace.view.query = { ...defaultQuery("vendors"), category: "banker", group: "type" };
  workspace.view.list = { status: "ready", payload: vendorPayload, code: null };
  workspace.view.loadedRows = vendorPayload.rows;
  workspace.view.loadedPageCount = vendorPayload.page_count;
  renderList(workspace, ports);
  assert.equal(workspace.dom.list.querySelectorAll("li.group-heading").length, 0);
  assert.equal(workspace.dom.list.querySelectorAll("li.record-item").length, vendorPayload.rows.length);
  assert.equal(scrollSentinel.hidden, true);
});

test("All clients grouped by Type counts each group from the whole directory, not the pages read so far", (t) => {
  const { workspace, ports } = setup(t, { dataset: "clients", query: { ...defaultQuery("clients"), all: "true" } });
  const payload = validFixturePayload("/api/v1/business/clients?page=1&owner=all&sort=name");
  // One client has neither a practice type nor an owner, so Not set and No owner share the blank group key.
  const rows = payload.rows.map((row, index) => (index === 0 ? { ...row, vertical: null, owner_label: null } : row));
  const listed = new Map<string, number>();
  for (const row of rows) listed.set(row.vertical ?? "", (listed.get(row.vertical ?? "") ?? 0) + 1);
  const mix = (total: number) => ({ total, open_deal: 0, past_client: 0, no_deal_yet: total });
  const counts: ClientTypeCounts = {
    practice_types: [...listed].flatMap(([type, n]) => (type ? [{ practice_type: type, ...mix(n + 10) }] : [])),
    not_set: mix((listed.get("") ?? 0) + 10),
  };
  workspace.view.list = { status: "ready", payload, code: null };
  workspace.view.loadedRows = rows;
  workspace.view.loadedPageCount = 1;
  const headings = () => texts(workspace.dom.list, "li.group-heading .v2-count");
  const wholeCounts = [...listed]
    .sort(([a], [b]) => Number(a === "") - Number(b === "") || a.localeCompare(b))
    .map(([, n]) => `${n} of ${n + 10}`);
  assert.ok(wholeCounts.length > 0);

  renderList(workspace, { ...ports, readClientCounts: () => counts });
  assert.deepEqual(headings(), wholeCounts);

  for (const narrowed of [
    { q: "dental" },
    { scope: "mine" },
    { group: "owner" },
    { all: "", tile: "dental" },
    { all: "", practice_type: "Dental" },
  ]) {
    workspace.view.query = { ...defaultQuery("clients"), all: "true", ...narrowed };
    renderList(workspace, { ...ports, readClientCounts: () => counts });
    assert.equal(
      headings().some((count) => count?.includes(" of ")),
      false,
      `${JSON.stringify(narrowed)} lists other than the directory's counts`,
    );
  }
});

test("Filtered, searched, and scoped Type-grouped client lists render matching counts from payload.tiles without reading opening counts", (t) => {
  const { workspace, ports } = setup(t, {
    dataset: "clients",
    query: { ...defaultQuery("clients"), status: "no_deal_yet" },
  });
  const payload = validFixturePayload("/api/v1/business/clients?page=1&owner=all&sort=name");
  const rows = payload.rows.map((row, index) => (index === 0 ? { ...row, vertical: null, owner_label: null } : row));
  const listed = new Map<string, number>();
  for (const row of rows) listed.set(row.vertical ?? "", (listed.get(row.vertical ?? "") ?? 0) + 1);
  const mix = (total: number) => ({ total, open_deal: 0, past_client: 0, no_deal_yet: total });
  const practiceTypes = [...listed].flatMap(([type, n]) => (type ? [{ practice_type: type, ...mix(n + 7) }] : []));
  const notSetTotal = (listed.get("") ?? 0) + 7;
  const total = practiceTypes.reduce((sum, item) => sum + item.total, notSetTotal);
  const payloadWithTiles: DirectoryListPayload = {
    ...payload,
    tiles: {
      all: mix(total),
      national_accounts: { accounts: 0, ...mix(0) },
      practice_types: practiceTypes,
      not_set: mix(notSetTotal),
    },
  };
  workspace.view.list = { status: "ready", payload: payloadWithTiles, code: null };
  workspace.view.loadedRows = rows;
  workspace.view.loadedPageCount = 1;
  const headings = () => texts(workspace.dom.list, "li.group-heading .v2-count");
  const expected = [...listed]
    .sort(([a], [b]) => Number(a === "") - Number(b === "") || a.localeCompare(b))
    .map(([, n]) => `${n} of ${n + 7}`);

  let readOpeningCounts = 0;
  const countedPorts = {
    ...ports,
    readClientCounts: () => {
      readOpeningCounts++;
      return null;
    },
  };

  for (const narrowed of [
    { status: "no_deal_yet" },
    { q: "dental" },
    { scope: "mine" },
    { owner: "dell" },
    { practice_type: "Dental" },
  ]) {
    workspace.view.query = { ...defaultQuery("clients"), all: "true", ...narrowed };
    renderList(workspace, countedPorts);
    assert.deepEqual(headings(), expected, `${JSON.stringify(narrowed)} uses matching payload.tiles counts`);
  }
  assert.equal(readOpeningCounts, 0, "matching payload.tiles avoids reading opening tile counts");

  // Practice tiles and non-Type groupings never show payload.tiles denominators.
  for (const uncounted of [{ group: "owner" }, { all: "", tile: "dental" }]) {
    workspace.view.query = { ...defaultQuery("clients"), all: "true", ...uncounted };
    renderList(workspace, countedPorts);
    assert.equal(
      headings().some((count) => count?.includes(" of ")),
      false,
      `${JSON.stringify(uncounted)} never adds a Type denominator`,
    );
  }
});

test("Direct /vendors?all=true render does not call readClientCounts", (t) => {
  const { workspace, ports } = setup(t, {
    dataset: "vendors",
    query: { ...defaultQuery("vendors"), all: "true" },
  });
  const payload = validFixturePayload("/api/v1/business/vendors?page=1&owner=all&sort=name");
  workspace.view.list = { status: "ready", payload, code: null };
  workspace.view.loadedRows = payload.rows;
  workspace.view.loadedPageCount = 1;
  let readOpeningCounts = 0;
  renderList(workspace, {
    ...ports,
    readClientCounts: () => {
      readOpeningCounts++;
      return null;
    },
  });
  assert.equal(readOpeningCounts, 0, "vendors list never reads client counts");
});
