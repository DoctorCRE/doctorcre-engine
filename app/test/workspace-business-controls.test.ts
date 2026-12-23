import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import { COPY_LINK_DONE, wireControls } from "../src/ui/js/workspace-business-controls.ts";
import {
  type DirectoryDataset,
  defaultQuery,
  MAX_QUERY_LENGTH,
  type ViewQuery,
} from "../src/ui/js/workspace-business-model.ts";
import type { RelationshipChoice, VendorRole } from "../src/ui/vendor-relationship.ts";

type FakeRecord = { id: string; party_id?: string | null; name: string };

type ScheduledTimer = {
  id: number;
  delay: number;
  callback: () => void;
  cleared: boolean;
};

function setup(
  t: TestContext,
  {
    dataset = "clients",
    query = defaultQuery(dataset),
    url = `https://example.test/${dataset}`,
    withIntersectionObserver = true,
    withPartyEditor = false,
  }: {
    dataset?: DirectoryDataset;
    query?: ViewQuery;
    url?: string;
    withIntersectionObserver?: boolean;
    withPartyEditor?: boolean;
  } = {},
) {
  const { window } = new JSDOM("", { url });
  t.after(() => window.close());
  const { document } = window;
  const { el } = dom(document);

  const previousCustomEvent = Object.getOwnPropertyDescriptor(globalThis, "CustomEvent");
  Object.defineProperty(globalThis, "CSS", { configurable: true, value: { escape: String } });
  Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: window.CustomEvent });
  Object.defineProperty(globalThis, "HTMLButtonElement", { configurable: true, value: window.HTMLButtonElement });
  Object.defineProperty(globalThis, "HTMLInputElement", { configurable: true, value: window.HTMLInputElement });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "CSS");
    if (previousCustomEvent) Object.defineProperty(globalThis, "CustomEvent", previousCustomEvent);
    else Reflect.deleteProperty(globalThis, "CustomEvent");
    Reflect.deleteProperty(globalThis, "HTMLButtonElement");
    Reflect.deleteProperty(globalThis, "HTMLInputElement");
  });

  // JSDOM lacks Popover API methods and :popover-open/:modal CSS pseudo-classes.
  const openPopovers = new Set<Element>();
  const openModals = new Set<Element>();
  let territoryHideCalls = 0;

  Object.defineProperty(window.HTMLElement.prototype, "showPopover", {
    configurable: true,
    writable: true,
    value(this: HTMLElement) {
      openPopovers.add(this);
    },
  });
  Object.defineProperty(window.HTMLElement.prototype, "hidePopover", {
    configurable: true,
    writable: true,
    value(this: HTMLElement) {
      openPopovers.delete(this);
    },
  });

  const nativeMatches = window.Element.prototype.matches;
  Object.defineProperty(window.Element.prototype, "matches", {
    configurable: true,
    value(this: Element, selector: string) {
      if (selector === ":popover-open") return openPopovers.has(this);
      if (selector === "dialog:modal") return openModals.has(this);
      return nativeMatches.call(this, selector);
    },
  });
  const nativeClosest = window.Element.prototype.closest;
  window.Element.prototype.closest = function closest(selector: string) {
    if (selector === "dialog:modal") {
      let node: Element | null = this;
      while (node) {
        if (openModals.has(node)) return node;
        node = node.parentElement;
      }
      return null;
    }
    return nativeClosest.call(this, selector);
  };
  const nativeQuerySelector = window.Element.prototype.querySelector;
  window.Element.prototype.querySelector = function querySelector(selector: string) {
    if (selector === ":popover-open") {
      for (const popover of openPopovers) {
        if (this.contains(popover)) return popover;
      }
      return null;
    }
    return nativeQuerySelector.call(this, selector);
  };

  const refreshList = el("button", { id: "refreshList", type: "button" }, "Refresh");
  const territories = el("div", { id: "vendorTerritories" });
  const territoryList = el("div", { id: "vendorTerritoryList" });
  territoryList.hidePopover = () => {
    territoryHideCalls += 1;
    openPopovers.delete(territoryList);
  };
  const tableFilters = el("div", { id: "tableFilters" });
  const filterButton = el("button", { id: "filterButton", type: "button" }, "Filters");
  const filterMenu = el("div", { id: "filterMenu" });
  const tabs = el("div", { id: "directoryTabs" });
  const vendorTiles = el("div", { id: "vendorTiles" });
  const vendorScope = el("div", { id: "vendorScope" });
  const summary = el("div", { id: "resultSummary", tabindex: "-1" });
  const addRecord = el("button", { id: "addRecord", type: "button" }, "Add");
  const paneToggle = el("button", { id: "recordPaneToggle", type: "button" }, "Pane");
  const sheet = el("dialog", { id: "recordSheet" });
  const listRegion = el("section", { id: "listRegion" });
  const list = el("ul", { id: "recordList" });
  const scrollSentinel = el("div", { id: "scrollSentinel" });
  listRegion.append(list, scrollSentinel);
  const form = el("form", { id: "filterForm" });
  const search = el("input", { id: "searchInput", type: "search" });
  form.append(search);
  const chips = el("div", { id: "chipBar" });
  const notices = el("div", { id: "noticeRegion" });
  const scopeMine = el("button", { type: "button", "data-owner": "mine" }, "Mine");
  const scopeAll = el("button", { type: "button", "data-owner": "all" }, "All");
  const scopeOther = el("button", { type: "button", "data-owner": "dell" }, "Dell");
  const groupNone = el("button", { type: "button", "data-group": "none" }, "None");
  const groupType = el("button", { type: "button", "data-group": "type" }, "Type");

  const panel = el("aside", { id: "recordPanel" });
  const panelClose = el("button", { id: "recordClose", type: "button" }, "Close");
  const panelOpen = el("a", { id: "recordOpen", href: `/${dataset}?record=rec-1&view=page` }, "Open");
  const panelRelationship = el("div", { id: "recordRelationship" });
  const panelActions = el("div", { id: "recordActions" });
  const panelMore = el("button", { id: "recordMore", type: "button" }, "More");
  const panelBody = el("div", { id: "recordBody" });
  const panelDoc = el("div", { id: "recordDoc" });
  const panelFooter = el("div", { id: "recordFooter" });
  panel.append(panelClose, panelOpen, panelRelationship, panelMore, panelActions, panelBody, panelDoc, panelFooter);

  document.body.append(
    refreshList,
    territories,
    territoryList,
    tableFilters,
    filterButton,
    filterMenu,
    tabs,
    vendorTiles,
    vendorScope,
    summary,
    addRecord,
    paneToggle,
    sheet,
    listRegion,
    form,
    chips,
    notices,
    scopeMine,
    scopeAll,
    scopeOther,
    groupNone,
    groupType,
    panel,
  );

  const timers: ScheduledTimer[] = [];
  let nextTimerId = 1;
  let clipboardImpl: (text: string) => Promise<void> = async (text) => {
    clipboardWrites.push(text);
  };
  const clipboardWrites: string[] = [];

  let observerCallback: IntersectionObserverCallback | null = null;
  let observerOptions: IntersectionObserverInit | undefined;
  const observedElements: Element[] = [];

  class FakeIntersectionObserver implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin = "";
    readonly scrollMargin = "";
    readonly thresholds = [];
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      observerCallback = callback;
      observerOptions = options;
    }
    observe(target: Element) {
      observedElements.push(target);
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  let currentQuery: ViewQuery = { ...query };
  let currentDataset: DirectoryDataset = dataset;
  let innerHeight = 800;

  const calls: {
    updateQuery: { changes: Partial<ViewQuery>; options?: { replace?: boolean } }[];
    navigate: { href: string; options?: { replace?: boolean; relationshipRuling?: string | null } }[];
    applyLocation: { reason: string; restoreScroll: number | null }[];
    loadList: string[];
    loadMore: number;
    loadPlaceCounts: string[];
    loadRole: (string | null)[];
    loadRecord: string[];
    loadActivity: { id: string; record: FakeRecord }[];
    renderRecordPanel: number;
    closeRecord: number;
    showDirectoryView: string[];
    focused: (Element | null | undefined)[];
    openNoteForm: string[];
    showRulingQuestion: ("parked" | "avoid" | null)[];
    chooseRelationship: RelationshipChoice[];
    closePanelMenu: number;
    copyRecordLink: number;
    launchVendorEmail: number;
    openDoc: { href: string; options?: { label?: string } }[];
    partyAddContactEmail: { contactId: string; element: Element }[];
    partyEdit: number;
    partyLink: string[];
  } = {
    updateQuery: [],
    navigate: [],
    applyLocation: [],
    loadList: [],
    loadMore: 0,
    loadPlaceCounts: [],
    loadRole: [],
    loadRecord: [],
    loadActivity: [],
    renderRecordPanel: 0,
    closeRecord: 0,
    showDirectoryView: [],
    focused: [],
    openNoteForm: [],
    showRulingQuestion: [],
    chooseRelationship: [],
    closePanelMenu: 0,
    copyRecordLink: 0,
    launchVendorEmail: 0,
    openDoc: [],
    partyAddContactEmail: [],
    partyEdit: 0,
    partyLink: [],
  };

  const partyEditor = withPartyEditor
    ? {
        addContactEmail(contactId: string, element: Element) {
          calls.partyAddContactEmail.push({ contactId, element });
        },
        edit() {
          calls.partyEdit += 1;
        },
        link(name: string) {
          calls.partyLink.push(name);
        },
      }
    : null;

  const fakeSetTimeout = (callback: TimerHandler, delay = 0) => {
    const fn =
      typeof callback === "function"
        ? () => {
            callback();
          }
        : () => {};
    const entry: ScheduledTimer = { id: nextTimerId++, delay, callback: fn, cleared: false };
    timers.push(entry);
    return entry.id;
  };

  const workspaceWindow = {
    Element: window.Element,
    HTMLFormElement: window.HTMLFormElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    get innerHeight() {
      return innerHeight;
    },
    location: window.location,
    navigator: {
      clipboard: {
        writeText: (text: string) => clipboardImpl(text),
      },
    },
    addEventListener: window.addEventListener.bind(window),
    // JSDOM harness uses a synchronous timer queue for deterministic debounce tests.
    setTimeout: fakeSetTimeout as Window["setTimeout"],
    clearTimeout(id?: number) {
      const entry = timers.find((item) => item.id === id);
      if (entry) entry.cleared = true;
    },
    ...(withIntersectionObserver ? { IntersectionObserver: FakeIntersectionObserver } : {}),
  };

  const workspace: {
    window: typeof workspaceWindow;
    document: Document;
    dom: {
      territories: HTMLElement | null;
      territoryList: HTMLElement;
      listRegion: HTMLElement;
      tableFilters: HTMLElement;
      filterMenu: HTMLElement;
      filterButton: HTMLElement;
      tabs: HTMLElement;
      vendorTiles: HTMLElement;
      vendorScope: HTMLElement;
      summary: HTMLElement;
      addRecord: HTMLButtonElement;
      paneToggle: HTMLButtonElement;
      sheet: HTMLDialogElement;
      form: HTMLFormElement | null;
      search: HTMLInputElement | null;
      chips: HTMLElement | null;
      list: HTMLElement | null;
      notices: HTMLElement | null;
      panelClose: HTMLElement | null;
      panelDoc: HTMLElement;
      panelFooter: HTMLElement;
      panelOpen: HTMLAnchorElement;
      panelRelationship: HTMLElement;
      panelActions: HTMLElement;
      panelMore: HTMLElement;
      panel: HTMLElement;
      panelBody: HTMLElement;
    };
    view: {
      dataset: DirectoryDataset | null;
      recordId: string | null;
      lastRecordId?: string | undefined;
      returnFocusId: string | null;
      signedOut: boolean;
      record: { payload: { record: FakeRecord } | null };
      role: { value: Pick<VendorRole, "is_target"> | null };
    };
    groupButtons: HTMLElement[];
    scopeButtons: HTMLElement[];
    pagerObserver: IntersectionObserver | null;
    searchTimer: number | null;
    pageOriginHref: string | null;
    partyEditor: typeof partyEditor;
  } = {
    window: workspaceWindow,
    document,
    dom: {
      territories,
      territoryList,
      listRegion,
      tableFilters,
      filterMenu,
      filterButton,
      tabs,
      vendorTiles,
      vendorScope,
      summary,
      addRecord,
      paneToggle,
      sheet,
      form,
      search,
      chips,
      list,
      notices,
      panelClose,
      panelDoc,
      panelFooter,
      panelOpen,
      panelRelationship,
      panelActions,
      panelMore,
      panel,
      panelBody,
    },
    view: {
      dataset: currentDataset,
      recordId: null,
      lastRecordId: undefined,
      returnFocusId: null,
      signedOut: false,
      record: { payload: null },
      role: { value: null },
    },
    groupButtons: [groupNone, groupType],
    scopeButtons: [scopeMine, scopeAll, scopeOther],
    pagerObserver: null,
    searchTimer: null,
    pageOriginHref: null,
    partyEditor,
  };

  let currentHrefValue = `/${dataset}?all=1`;

  const ports = {
    presentQuery: () => currentQuery,
    presentDataset: () => currentDataset,
    updateQuery: (changes: Partial<ViewQuery>, options?: { replace?: boolean }) => {
      calls.updateQuery.push({ changes, ...(options ? { options } : {}) });
    },
    clearedQuery: () => defaultQuery(currentDataset),
    navigate: (href: string, options?: { replace?: boolean; relationshipRuling?: string | null }) => {
      calls.navigate.push({ href, ...(options ? { options } : {}) });
    },
    currentHref: () => currentHrefValue,
    applyLocation: (options: { reason: string; restoreScroll: number | null }) => {
      calls.applyLocation.push(options);
    },
    closeRecord: () => {
      calls.closeRecord += 1;
    },
    showDirectoryView: (name: string) => {
      calls.showDirectoryView.push(name);
    },
    focusWithoutScrolling: (element: Element | null | undefined) => {
      calls.focused.push(element);
      if (element instanceof window.HTMLElement) element.focus({ preventScroll: true });
    },
    loadList: (reason: string) => {
      calls.loadList.push(reason);
    },
    loadMore: () => {
      calls.loadMore += 1;
    },
    loadPlaceCounts: (key: string) => {
      calls.loadPlaceCounts.push(key);
    },
    loadRole: (id: string | null) => {
      calls.loadRole.push(id);
    },
    loadRecord: (id: string) => {
      calls.loadRecord.push(id);
    },
    loadActivity: (id: string, record: FakeRecord) => {
      calls.loadActivity.push({ id, record });
    },
    renderRecordPanel: () => {
      calls.renderRecordPanel += 1;
    },
    recordLink: (ds: string | null, id: string) => `https://example.test/${ds}?record=${encodeURIComponent(id)}`,
    openNoteForm: (kind: string) => {
      calls.openNoteForm.push(kind);
    },
    showRulingQuestion: (ruling: "parked" | "avoid" | null) => {
      calls.showRulingQuestion.push(ruling);
    },
    chooseRelationship: (choice: RelationshipChoice) => {
      calls.chooseRelationship.push(choice);
    },
    closePanelMenu: () => {
      calls.closePanelMenu += 1;
    },
    copyRecordLink: () => {
      calls.copyRecordLink += 1;
    },
    launchVendorEmail: () => {
      calls.launchVendorEmail += 1;
    },
    openDoc: (href: string, options?: { label?: string }) => {
      calls.openDoc.push({ href, ...(options ? { options } : {}) });
    },
  };

  wireControls(workspace, ports);

  return {
    window,
    document,
    el,
    workspace,
    calls,
    timers,
    clipboardWrites,
    openPopovers,
    openModals,
    refreshList,
    scrollSentinel,
    get territoryHideCalls() {
      return territoryHideCalls;
    },
    setQuery(next: Partial<ViewQuery>) {
      currentQuery = { ...currentQuery, ...next };
    },
    setDataset(next: DirectoryDataset) {
      currentDataset = next;
      workspace.view.dataset = next;
    },
    setCurrentHref(href: string) {
      currentHrefValue = href;
    },
    setInnerHeight(value: number) {
      innerHeight = value;
    },
    setClipboard(fn: (text: string) => Promise<void>) {
      clipboardImpl = fn;
    },
    triggerObserver(entries: { isIntersecting: boolean }[]) {
      assert.ok(observerCallback);
      assert.ok(workspace.pagerObserver);
      // IntersectionObserver callback only inspects entry.isIntersecting in this harness.
      observerCallback(entries as IntersectionObserverEntry[], workspace.pagerObserver);
    },
    get observerOptions() {
      return observerOptions;
    },
    observedElements,
  };
}

function dispatchToggle(
  window: { Event: typeof globalThis.Event },
  target: EventTarget,
  type: "toggle" | "beforetoggle",
  newState: "open" | "closed",
) {
  const event = new window.Event(type);
  Object.defineProperty(event, "newState", { value: newState });
  target.dispatchEvent(event);
}

test("filter clicks toggle market, status, quiet, practice_type, not_set, national_account and update filterMenu aria-expanded", (t) => {
  const ctx = setup(t, { dataset: "clients" });
  const { el, workspace, calls } = ctx;

  ctx.refreshList.click();
  assert.deepEqual(calls.loadList, ["background"]);

  const marketButton = el("button", { type: "button", "data-market-filter": "austin" }, "Austin");
  const clearMarketButton = el("button", { type: "button", "data-market-filter": "" }, "All markets");
  workspace.dom.territories?.append(marketButton, clearMarketButton);
  workspace.dom.listRegion.scrollTop = 240;
  marketButton.click();
  assert.equal(ctx.territoryHideCalls, 1);
  assert.equal(workspace.dom.listRegion.scrollTop, 0);
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { market: "austin" } });

  ctx.setQuery({ market: "austin" });
  marketButton.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { market: "" } });

  ctx.setQuery({ market: "denver" });
  const beforeClearMarket = calls.updateQuery.length;
  clearMarketButton.click();
  assert.equal(calls.updateQuery.length, beforeClearMarket + 1);
  assert.equal(ctx.territoryHideCalls, 3);
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { market: "" } });

  const statusBtn = el("button", { type: "button", "data-status-filter": "active_deal" });
  const quietBtn = el("button", { type: "button", "data-quiet-filter": "" });
  const practiceBtn = el("button", { type: "button", "data-practice-type-filter": "Dental" });
  const notSetBtn = el("button", { type: "button", "data-not-set-filter": "" });
  const accountBtn = el("button", { type: "button", "data-account-filter": "acct-9" });
  workspace.dom.tableFilters.append(statusBtn, quietBtn, practiceBtn, notSetBtn, accountBtn);

  statusBtn.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { status: "active_deal" } });
  ctx.setQuery({ status: "active_deal" });
  statusBtn.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { status: "" } });

  quietBtn.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { quiet: "true" } });
  ctx.setQuery({ quiet: "true" });
  quietBtn.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { quiet: "" } });

  practiceBtn.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { practice_type: "Dental", not_set: "" } });
  ctx.setQuery({ practice_type: "dental" });
  practiceBtn.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { practice_type: "", not_set: "" } });

  notSetBtn.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { not_set: "true", practice_type: "" } });
  ctx.setQuery({ not_set: "true" });
  notSetBtn.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { not_set: "", practice_type: "" } });

  accountBtn.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { national_account: "acct-9" } });
  ctx.setQuery({ national_account: "acct-9" });
  accountBtn.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { national_account: "" } });

  dispatchToggle(ctx.window, workspace.dom.filterMenu, "toggle", "open");
  assert.equal(workspace.dom.filterButton.getAttribute("aria-expanded"), "true");
  dispatchToggle(ctx.window, workspace.dom.filterMenu, "toggle", "closed");
  assert.equal(workspace.dom.filterButton.getAttribute("aria-expanded"), "false");
});

test("tabs, vendor tiles, scope back link, stage chips, group buttons, addRecord, paneToggle, sheet, and chips navigate and restore focus", (t) => {
  const ctx = setup(t, { dataset: "vendors", query: { ...defaultQuery("vendors"), category: "lender", page: 3 } });
  const { document, el, window, workspace, calls } = ctx;

  const meetingsTab = el("button", { type: "button", "data-directory-view": "meetings" });
  const statusTab = el("button", { type: "button", "data-tab-status": "active_deal" });
  const renewalsTab = el("button", { type: "button", "data-tab-renewals": "" });
  const anniversariesTab = el("button", { type: "button", "data-tab-anniversaries": "" });
  const categoriesTab = el("button", { type: "button", "data-tab-categories": "" });
  workspace.dom.tabs.append(meetingsTab, statusTab, renewalsTab, anniversariesTab, categoriesTab);

  meetingsTab.click();
  assert.deepEqual(calls.showDirectoryView, ["meetings"]);

  document.body.dataset.directoryView = "meetings";
  ctx.setDataset("clients");
  ctx.setQuery({ ...defaultQuery("clients"), page: 3 });
  statusTab.click();
  assert.deepEqual(calls.showDirectoryView, ["meetings", "list"]);
  assert.match(calls.navigate.at(-1)?.href ?? "", /status=active_deal/);
  assert.doesNotMatch(calls.navigate.at(-1)?.href ?? "", /page=3/);

  renewalsTab.click();
  assert.equal(calls.navigate.at(-1)?.href, "/clients?tab=renewals");

  anniversariesTab.click();
  assert.match(calls.navigate.at(-1)?.href ?? "", /tab=anniversaries/);

  ctx.setDataset("vendors");
  ctx.setQuery({ ...defaultQuery("vendors"), category: "lender", page: 3 });
  categoriesTab.click();
  assert.equal(calls.navigate.at(-1)?.href, "/vendors");

  const tileRetry = el("button", { type: "button", "data-retry": "tiles" });
  const tileLink = el("a", { href: "/vendors?category=lender", "data-tile": "lender" }, "Lender");
  workspace.dom.vendorTiles.append(tileRetry, tileLink);
  const scopeTitle = el("h2", { id: "vendorScopeTitle", tabindex: "-1" }, "Lender");
  const backLink = el("a", { href: "/vendors", "data-tiles-back": "" }, "Categories");
  const stageChip = el("button", { type: "button", "data-stage": "building" }, "Building");
  workspace.dom.vendorScope.append(scopeTitle, backLink, stageChip);

  tileRetry.click();
  assert.deepEqual(calls.loadPlaceCounts, ["vendors:all"]);

  const modifiedTileClick = new window.MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    button: 0,
    metaKey: true,
  });
  tileLink.dispatchEvent(modifiedTileClick);
  assert.equal(modifiedTileClick.defaultPrevented, false);

  const plainTileClick = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  tileLink.dispatchEvent(plainTileClick);
  assert.equal(plainTileClick.defaultPrevented, true);
  assert.equal(calls.navigate.at(-1)?.href, "/vendors?category=lender");
  assert.equal(calls.focused.at(-1), scopeTitle);

  const modifiedBackClick = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 1 });
  backLink.dispatchEvent(modifiedBackClick);
  assert.equal(modifiedBackClick.defaultPrevented, false);

  const plainBackClick = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  backLink.dispatchEvent(plainBackClick);
  assert.equal(plainBackClick.defaultPrevented, true);
  assert.equal(calls.navigate.at(-1)?.href, "/vendors");
  assert.equal(calls.focused.at(-1), tileLink);

  tileLink.remove();
  backLink.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  assert.equal(calls.focused.at(-1), workspace.dom.summary);

  stageChip.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { relationship: "building" } });

  workspace.groupButtons[1]?.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { group: "type" } });

  let partyNewClicked = 0;
  const heading = el("div", { class: "result-heading" });
  const partyNew = el("button", { type: "button", class: "party-new" });
  partyNew.addEventListener("click", () => {
    partyNewClicked += 1;
  });
  heading.append(partyNew);
  document.body.append(heading);
  workspace.dom.addRecord.click();
  assert.equal(partyNewClicked, 1);

  const row1 = el("a", { id: "row-v1", class: "record-row", href: "/vendors?record=v1" }, "Alpha");
  const row2 = el("a", { id: "row-v2", class: "record-row", href: "/vendors?record=v2" }, "Beta");
  workspace.dom.list?.append(row1, row2);
  workspace.dom.paneToggle.click();
  assert.equal(workspace.view.returnFocusId, "row-v1");
  assert.equal(calls.navigate.at(-1)?.href, "/vendors?record=v1");

  workspace.view.lastRecordId = "v2";
  workspace.dom.paneToggle.click();
  assert.equal(workspace.view.returnFocusId, "row-v2");
  assert.equal(calls.navigate.at(-1)?.href, "/vendors?record=v2");

  workspace.view.recordId = "v2";
  workspace.dom.paneToggle.click();
  assert.equal(calls.closeRecord, 1);

  const cancelEvent = new window.Event("cancel", { cancelable: true });
  workspace.dom.sheet.dispatchEvent(cancelEvent);
  assert.equal(cancelEvent.defaultPrevented, true);
  assert.equal(calls.closeRecord, 2);

  workspace.dom.sheet.getBoundingClientRect = () => new window.DOMRect(0, 200, 400, 500);
  workspace.dom.sheet.dispatchEvent(new window.MouseEvent("click", { bubbles: true, clientY: 250 }));
  assert.equal(calls.closeRecord, 2);
  workspace.dom.sheet.dispatchEvent(new window.MouseEvent("click", { bubbles: true, clientY: 120 }));
  assert.equal(calls.closeRecord, 3);

  const chipDefault = el("button", { type: "button", "data-chip": "market" }, "Austin");
  const chipReset = el("button", { type: "button", "data-chip": "owner", "data-chip-reset": "all" }, "Mine");
  workspace.dom.chips?.append(chipDefault, chipReset);
  chipDefault.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { market: "" } });
  chipReset.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { owner: "all" } });
});

test("search input debounces at 350ms with history-replace semantics and form submit flushes immediately", (t) => {
  const ctx = setup(t, { dataset: "clients" });
  const { window, workspace, calls, timers } = ctx;
  const search = workspace.dom.search;
  const form = workspace.dom.form;
  assert.ok(search && form);

  search.value = "  north ";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(timers.length, 1);
  assert.equal(timers[0]?.delay, 350);

  search.value = "  northstar  ";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(timers[0]?.cleared, true);
  assert.equal(timers.length, 2);
  timers[1]?.callback();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { q: "northstar" }, options: { replace: false } });

  ctx.setQuery({ q: "northstar" });
  search.value = "northstar";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  timers.at(-1)?.callback();
  assert.equal(calls.updateQuery.length, 1);

  search.value = "northstar dental";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  timers.at(-1)?.callback();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { q: "northstar dental" }, options: { replace: true } });

  ctx.setQuery({ q: "northstar dental" });
  search.value = "   ";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  timers.at(-1)?.callback();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { q: "" }, options: { replace: false } });

  search.value = `  ${"x".repeat(MAX_QUERY_LENGTH + 25)}  `;
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  const pendingTimer = timers.at(-1);
  assert.ok(pendingTimer);
  const submitEvent = new window.Event("submit", { bubbles: true, cancelable: true });
  form.dispatchEvent(submitEvent);
  assert.equal(submitEvent.defaultPrevented, true);
  assert.equal(pendingTimer.cleared, true);
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { q: "x".repeat(MAX_QUERY_LENGTH) } });
});

test("scope buttons support click and roving keyboard navigation (ArrowLeft, ArrowRight, Home, End)", (t) => {
  const ctx = setup(t, { dataset: "clients", query: { ...defaultQuery("clients"), owner: "all" } });
  const { window, workspace, calls } = ctx;
  const [mine, all, dell] = workspace.scopeButtons;
  assert.ok(mine && all && dell);

  mine.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { owner: "mine", scope: "team" } });

  const ignoredKey = new window.KeyboardEvent("keydown", { key: "Enter", cancelable: true });
  mine.dispatchEvent(ignoredKey);
  assert.equal(ignoredKey.defaultPrevented, false);

  const arrowLeft = new window.KeyboardEvent("keydown", { key: "ArrowLeft", cancelable: true });
  mine.dispatchEvent(arrowLeft);
  assert.equal(arrowLeft.defaultPrevented, true);
  assert.equal(calls.focused.at(-1), dell);
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { owner: "dell", scope: "team" } });

  const arrowRight = new window.KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true });
  mine.dispatchEvent(arrowRight);
  assert.equal(arrowRight.defaultPrevented, true);
  assert.equal(calls.focused.at(-1), all);
  assert.equal(calls.updateQuery.length, 2);

  const homeKey = new window.KeyboardEvent("keydown", { key: "Home", cancelable: true });
  dell.dispatchEvent(homeKey);
  assert.equal(calls.focused.at(-1), mine);
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { owner: "mine", scope: "team" } });

  const endKey = new window.KeyboardEvent("keydown", { key: "End", cancelable: true });
  mine.dispatchEvent(endKey);
  assert.equal(calls.focused.at(-1), dell);
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { owner: "dell", scope: "team" } });
});

test("pagination wires IntersectionObserver with 400px rootMargin and passive capture scroll fallback", (t) => {
  const ctx = setup(t, { dataset: "clients" });
  const { document, window, calls, scrollSentinel } = ctx;

  assert.deepEqual(ctx.observerOptions, { rootMargin: "400px" });
  assert.deepEqual(ctx.observedElements, [scrollSentinel]);

  ctx.triggerObserver([{ isIntersecting: false }]);
  assert.equal(calls.loadMore, 0);

  ctx.triggerObserver([{ isIntersecting: false }, { isIntersecting: true }]);
  assert.equal(calls.loadMore, 1);

  ctx.setInnerHeight(600);
  scrollSentinel.getBoundingClientRect = () => new window.DOMRect(0, 1050, 100, 10);
  document.dispatchEvent(new window.Event("scroll"));
  assert.equal(calls.loadMore, 1);

  scrollSentinel.getBoundingClientRect = () => new window.DOMRect(0, 999, 100, 10);
  document.dispatchEvent(new window.Event("scroll"));
  assert.equal(calls.loadMore, 2);
});

test("list click handles column sort toggle, clear-all chip, retry, plain vs modified record clicks, and notices retry", (t) => {
  const ctx = setup(t, { dataset: "clients", query: { ...defaultQuery("clients"), sort: "updated" } });
  const { el, window, workspace, calls } = ctx;
  workspace.view.recordId = "rec-9";

  const sortCol = el("button", { type: "button", "data-column-sort": "updated" }, "Updated");
  const clearAll = el("button", { type: "button", "data-chip": "all" }, "Clear filters");
  const retryList = el("button", { type: "button", "data-retry": "list" }, "Try again");
  const rowLink = el("a", { id: "row-c1", href: "/clients?record=c1", "data-record-id": "c1" }, "Maple Clinic");
  workspace.dom.list?.append(sortCol, clearAll, retryList, rowLink);

  sortCol.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { sort: "name" } });

  ctx.setQuery({ sort: "name" });
  sortCol.click();
  assert.deepEqual(calls.updateQuery.at(-1), { changes: { sort: "updated" } });

  const clearEvent = new window.MouseEvent("click", { bubbles: true, cancelable: true });
  clearAll.dispatchEvent(clearEvent);
  assert.equal(clearEvent.defaultPrevented, true);
  assert.equal(calls.navigate.at(-1)?.href, "/clients?record=rec-9");

  const retryEvent = new window.MouseEvent("click", { bubbles: true, cancelable: true });
  retryList.dispatchEvent(retryEvent);
  assert.equal(retryEvent.defaultPrevented, true);
  assert.deepEqual(calls.loadList, ["retry"]);

  for (const init of [
    { button: 1 },
    { button: 0, metaKey: true },
    { button: 0, ctrlKey: true },
    { button: 0, shiftKey: true },
    { button: 0, altKey: true },
  ]) {
    const modEvent = new window.MouseEvent("click", { bubbles: true, cancelable: true, ...init });
    rowLink.dispatchEvent(modEvent);
    assert.equal(modEvent.defaultPrevented, false);
  }

  const prevented = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  prevented.preventDefault();
  rowLink.dispatchEvent(prevented);
  assert.equal(calls.navigate.length, 1);

  const plainRowClick = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  rowLink.dispatchEvent(plainRowClick);
  assert.equal(plainRowClick.defaultPrevented, true);
  assert.equal(workspace.view.returnFocusId, "row-c1");
  assert.equal(calls.navigate.at(-1)?.href, "/clients?record=c1");

  const noticeRetry = el("button", { type: "button", "data-retry": "list" }, "Reload");
  workspace.dom.notices?.append(noticeRetry);
  noticeRetry.click();
  assert.deepEqual(calls.loadList, ["retry", "background"]);
});

test("card quick menu runs Open beside, Open as page, Copy link (success and failure), and Park for eligible vendors", async (t) => {
  const ctx = setup(t, { dataset: "vendors", withPartyEditor: true });
  const { document, el, window, workspace, calls, clipboardWrites } = ctx;
  ctx.setCurrentHref("/vendors?category=lender");

  const statusNode = workspace.dom.list?.previousElementSibling;
  assert.ok(statusNode instanceof window.HTMLParagraphElement);
  assert.equal(statusNode.getAttribute("role"), "status");
  assert.equal(statusNode.hidden, true);

  const buildCard = (id: string, name: string, relationship: string) => {
    const card = el("li", { class: "record-item" });
    const row = el(
      "a",
      { class: "record-row", href: `/vendors?record=${id}`, "data-record-id": id },
      el("span", { class: "row-name", "data-relationship": relationship }, name),
    );
    const trigger = el("button", { id: `menu-${id}`, type: "button", "data-quick-menu": "" }, "More");
    trigger.getClientRects = () => {
      // JSDOM returns empty client rects; quick menu checks length > 0 to treat controls as visible.
      return { length: 1, item: () => null, [Symbol.iterator]: [][Symbol.iterator] } as DOMRectList;
    };
    card.append(row, trigger);
    workspace.dom.list?.append(card);
    return trigger;
  };

  const openMenu = (trigger: HTMLButtonElement) => {
    trigger.click();
    const menu = document.querySelector<HTMLElement>(".card-quick-menu");
    assert.ok(menu);
    return [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  };

  const workingTrigger = buildCard("v-10", "Summit Equipment", "working");
  const parkedTrigger = buildCard("v-11", "Harbor Supply", "parked");

  let items = openMenu(workingTrigger);
  assert.deepEqual(
    items.map((item) => item.textContent),
    ["Open beside", "Open as page", "Copy link", "Park"],
  );
  items[0]?.click();
  assert.equal(workspace.view.returnFocusId, "menu-v-10");
  assert.equal(calls.navigate.at(-1)?.href, "/vendors?beside=vendor%3Av-10");

  items = openMenu(workingTrigger);
  items[1]?.click();
  assert.equal(workspace.view.returnFocusId, "menu-v-10");
  assert.equal(workspace.pageOriginHref, "/vendors?category=lender");
  assert.equal(calls.navigate.at(-1)?.href, "/vendors?record=v-10&record-view=page");

  items = openMenu(workingTrigger);
  items[2]?.click();
  await Promise.resolve();
  assert.deepEqual(clipboardWrites, ["https://example.test/vendors?record=v-10"]);
  assert.equal(statusNode.hidden, false);
  assert.equal(statusNode.textContent, COPY_LINK_DONE);

  ctx.setClipboard(async () => {
    throw new Error("denied");
  });
  items = openMenu(workingTrigger);
  items[2]?.click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(statusNode.textContent, "Could not copy link.");

  items = openMenu(workingTrigger);
  items[3]?.click();
  assert.equal(workspace.view.returnFocusId, "menu-v-10");
  assert.deepEqual(calls.navigate.at(-1), {
    href: "/vendors?record=v-10",
    options: { relationshipRuling: "parked" },
  });

  items = openMenu(parkedTrigger);
  assert.deepEqual(
    items.map((item) => item.textContent),
    ["Open beside", "Open as page", "Copy link"],
  );
});

test("panel controls handle close, Ask Doc submit, notes, panelOpen, relationship actions/reason, party actions, retries, and Escape precedence", (t) => {
  const ctx = setup(t, { dataset: "vendors", url: "https://example.test/vendors?mode=live", withPartyEditor: true });
  const { document, el, window, workspace, calls, openPopovers, openModals } = ctx;
  const record: FakeRecord = { id: "v-1", party_id: "p-1", name: "Summit Equipment (V-SUP-101)" };
  workspace.view.recordId = "v-1";
  workspace.view.record.payload = { record };
  workspace.view.role.value = { is_target: false };
  ctx.setCurrentHref("/vendors?record=v-1");

  workspace.dom.panelClose?.click();
  assert.equal(calls.closeRecord, 1);

  const docForm = el("form", null, el("textarea", { name: "question" }));
  workspace.dom.panelDoc.append(docForm);
  const questionField = docForm.querySelector("textarea");
  assert.ok(questionField);

  questionField.value = "  What terms do they offer?  ";
  const docSubmit = new window.Event("submit", { bubbles: true, cancelable: true });
  docForm.dispatchEvent(docSubmit);
  assert.equal(docSubmit.defaultPrevented, true);
  assert.equal(calls.openDoc.length, 1);
  assert.equal(calls.openDoc[0]?.options?.label, "Summit Equipment");
  assert.match(calls.openDoc[0]?.href ?? "", /mode=live/);
  assert.match(calls.openDoc[0]?.href ?? "", /About\+%22Summit\+Equipment%22%3A\+What\+terms\+do\+they\+offer%3F/);

  questionField.value = "Summarize Summit Equipment history";
  docForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  assert.doesNotMatch(calls.openDoc.at(-1)?.href ?? "", /About\+/);

  workspace.view.recordId = "different";
  docForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  assert.equal(calls.openDoc.length, 2);
  workspace.view.recordId = "v-1";

  const noteBtn = el("button", { type: "button", "data-pane-note": "call" }, "Log call");
  workspace.dom.panelFooter.append(noteBtn);
  noteBtn.click();
  assert.deepEqual(calls.openNoteForm, ["call"]);

  const modifiedOpen = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
  workspace.dom.panelOpen.dispatchEvent(modifiedOpen);
  assert.equal(modifiedOpen.defaultPrevented, false);

  const plainOpen = new window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  workspace.dom.panelOpen.dispatchEvent(plainOpen);
  assert.equal(plainOpen.defaultPrevented, true);
  assert.equal(workspace.pageOriginHref, "/vendors?record=v-1");
  assert.equal(calls.navigate.at(-1)?.href, "/vendors?record=rec-1&view=page");

  const relMenu = el("div", { id: "relationshipMenu" });
  const relButton = el("button", { type: "button", class: "rel-button" }, "Working");
  const retryRel = el("button", { type: "button", "data-retry": "relationship" });
  const levelNull = el("button", { type: "button", "data-rel-level": "null" });
  const levelTwo = el("button", { type: "button", "data-rel-level": "2" });
  const levelBad = el("button", { type: "button", "data-rel-level": "9" });
  const rulingPark = el("button", { type: "button", "data-rel-ruling": "parked" });
  const rulingBad = el("button", { type: "button", "data-rel-ruling": "other" });
  const targetBtn = el("button", { type: "button", "data-rel-target": "" });
  const cancelBtn = el("button", { type: "button", "data-rel-cancel": "" });
  const reasonForm = el("form", { "data-rel-reason": "avoid" }, el("textarea", null));
  relMenu.append(retryRel, levelNull, levelTwo, levelBad, rulingPark, rulingBad, targetBtn, cancelBtn, reasonForm);
  workspace.dom.panelRelationship.append(relButton, relMenu);

  dispatchToggle(window, relMenu, "beforetoggle", "open");
  assert.deepEqual(calls.showRulingQuestion, [null]);
  dispatchToggle(window, relMenu, "beforetoggle", "closed");
  assert.equal(calls.showRulingQuestion.length, 1);

  retryRel.click();
  assert.deepEqual(calls.loadRole, ["v-1"]);
  levelNull.click();
  levelTwo.click();
  levelBad.click();
  targetBtn.click();
  assert.deepEqual(calls.chooseRelationship, [{ level: null }, { level: 2 }, { wantToMeet: true }]);

  rulingPark.click();
  rulingBad.click();
  assert.deepEqual(calls.showRulingQuestion, [null, "parked", null]);

  cancelBtn.click();
  assert.equal(calls.closePanelMenu, 1);

  const reasonField = reasonForm.querySelector("textarea");
  assert.ok(reasonField);
  reasonField.value = "   ";
  reasonForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  assert.equal(calls.chooseRelationship.length, 3);
  reasonField.value = "  Outside coverage area  ";
  reasonForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  assert.deepEqual(calls.chooseRelationship.at(-1), { ruling: "avoid", reason: "Outside coverage area" });

  dispatchToggle(window, workspace.dom.panelActions, "toggle", "open");
  assert.equal(workspace.dom.panelMore.getAttribute("aria-expanded"), "true");
  dispatchToggle(window, workspace.dom.panelActions, "toggle", "closed");
  assert.equal(workspace.dom.panelMore.getAttribute("aria-expanded"), "false");

  const copyBtn = el("button", { type: "button", "data-copy-record-link": "" });
  const launchEmailBtn = el("button", { type: "button", "data-launch-vendor-email": "" });
  const addEmailBtn = el("button", { type: "button", "data-add-vendor-email": "contact-7" });
  const editBtn = el("button", { type: "button", "data-party-edit": "" });
  const linkBtn = el("button", { type: "button", "data-party-link": "" });
  const retryRecBtn = el("button", { type: "button", "data-retry": "record" });
  const retryActBtn = el("button", { type: "button", "data-retry": "activity" });
  const activitySection = el("section", { id: "recordActivity", tabindex: "-1" });
  workspace.dom.panelActions?.append(copyBtn, editBtn, linkBtn);
  workspace.dom.panelBody.append(launchEmailBtn, addEmailBtn, retryRecBtn, retryActBtn, activitySection);

  copyBtn.click();
  assert.equal(calls.closePanelMenu, 2);
  assert.equal(calls.copyRecordLink, 1);

  launchEmailBtn.click();
  assert.equal(calls.launchVendorEmail, 1);

  addEmailBtn.click();
  assert.deepEqual(calls.partyAddContactEmail, [{ contactId: "contact-7", element: addEmailBtn }]);

  editBtn.click();
  assert.equal(calls.closePanelMenu, 3);
  assert.equal(calls.partyEdit, 1);

  linkBtn.click();
  assert.equal(calls.closePanelMenu, 4);
  assert.deepEqual(calls.partyLink, ["Summit Equipment (V-SUP-101)"]);

  retryRecBtn.click();
  assert.deepEqual(calls.loadRecord, ["v-1"]);

  retryActBtn.click();
  assert.deepEqual(calls.loadActivity, [{ id: "v-1", record }]);
  assert.equal(calls.renderRecordPanel, 1);
  assert.equal(calls.focused.at(-1), activitySection);

  workspace.view.signedOut = true;
  retryActBtn.click();
  assert.equal(calls.loadActivity.length, 1);
  workspace.view.signedOut = false;

  const modal = el("dialog", null);
  const modalInner = el("button", { type: "button" });
  modal.append(modalInner);
  document.body.append(modal);
  openModals.add(modal);
  const escInModal = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  modalInner.dispatchEvent(escInModal);
  assert.equal(escInModal.defaultPrevented, false);
  openModals.delete(modal);

  openPopovers.add(workspace.dom.filterMenu);
  const escWithFilter = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.body.dispatchEvent(escWithFilter);
  assert.equal(escWithFilter.defaultPrevented, false);
  openPopovers.delete(workspace.dom.filterMenu);

  openPopovers.add(workspace.dom.panelActions);
  const escActions = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.body.dispatchEvent(escActions);
  assert.equal(escActions.defaultPrevented, true);
  assert.equal(calls.closePanelMenu, 5);
  assert.equal(document.activeElement, workspace.dom.panelMore);
  assert.equal(calls.closeRecord, 1);
  openPopovers.delete(workspace.dom.panelActions);

  openPopovers.add(relMenu);
  const escRel = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.body.dispatchEvent(escRel);
  assert.equal(escRel.defaultPrevented, true);
  assert.equal(calls.closePanelMenu, 6);
  assert.equal(document.activeElement, relButton);
  assert.equal(calls.closeRecord, 1);
  openPopovers.delete(relMenu);

  const escPanel = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.body.dispatchEvent(escPanel);
  assert.equal(escPanel.defaultPrevented, true);
  assert.equal(calls.closeRecord, 2);
});

test("popstate restores finite numeric scrollY and passes null for missing or non-finite state", (t) => {
  const ctx = setup(t, { dataset: "clients" });
  const { window, calls } = ctx;

  window.dispatchEvent(new window.PopStateEvent("popstate", { state: { scrollY: 420 } }));
  window.dispatchEvent(new window.PopStateEvent("popstate", { state: { scrollY: Number.NaN } }));
  window.dispatchEvent(new window.PopStateEvent("popstate", { state: { scrollY: Number.POSITIVE_INFINITY } }));
  window.dispatchEvent(new window.PopStateEvent("popstate", { state: "invalid" }));
  window.dispatchEvent(new window.PopStateEvent("popstate", { state: null }));

  assert.deepEqual(calls.applyLocation, [
    { reason: "history", restoreScroll: 420 },
    { reason: "history", restoreScroll: null },
    { reason: "history", restoreScroll: null },
    { reason: "history", restoreScroll: null },
    { reason: "history", restoreScroll: null },
  ]);
});
