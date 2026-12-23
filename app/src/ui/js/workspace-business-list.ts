import { dismissCardQuickMenu } from "../card-quick-menu.ts";
import { type Child, type dom, sameChildren } from "../dom.ts";
import type { icon } from "../primitives/index.ts";
import { updatedLabel } from "./auto-refresh.ts";
import { BUSINESS_TIME_ZONE } from "./business-date.ts";
import {
  chosenRelationships,
  clientTypeTotal,
  DATASET_LABEL,
  DATASET_SINGULAR,
  type DirectoryDataset,
  emptyCopy,
  filterChips,
  freshnessSignature,
  groupRows,
  hasActiveFilters,
  holdsWholeList,
  listPhase,
  listTypeCounts,
  refusalCopy,
  searchBoxValue,
  showsTiles,
  typeGroupsCounted,
  type ViewQuery,
  vendorRelationship,
} from "./workspace-business-model.ts";
import { type DirectoryTableRow, groupHtml, headHtml, inVendorMarket, rowHtml } from "./workspace-business-table.ts";

type Notice = { kind: string; title: string; copy: string; retry?: boolean };
type FocusWithoutScrolling = (element: Element | null | undefined) => void;
type ElDom = Pick<ReturnType<typeof dom>, "el">;
type FragmentDom = Pick<ReturnType<typeof dom>, "fragment">;
type ReloadButtonContext = ElDom & Pick<ReturnType<typeof dom>, "svg">;

export type DirectoryListPayload<R extends DirectoryTableRow = DirectoryTableRow> = Record<string, unknown> & {
  page: number;
  page_size: number;
  page_count: number;
  total: number;
  out_of_range: boolean;
  rows: R[];
  source: { observed_at: string };
  facets?: Record<string, unknown>;
};

type ShowPressedTabContext = {
  dom: { tabs: HTMLElement };
  phoneWidth: Pick<MediaQueryList, "matches">;
};

type TabsContext = ShowPressedTabContext &
  ElDom &
  FragmentDom & {
    document: Document;
    view: {
      dataset: DirectoryDataset | null;
      query: ViewQuery | null;
    };
  };

type ControlsContext = TabsContext & {
  window: { clearTimeout(id?: number): void };
  dom: {
    tabs: HTMLElement;
    search: HTMLInputElement | null;
    resultsTitle: HTMLElement | null;
    addRecord: HTMLButtonElement;
  };
  partyEditor: { setDataset(dataset: DirectoryDataset): void } | null;
  searchTimer: number | null;
  scopeButtons: HTMLElement[];
  groupButtons: HTMLElement[];
};

type ControlsPorts = {
  partySavesOn: () => boolean;
  focusWithoutScrolling: FocusWithoutScrolling;
};

type ChipsContext = ElDom &
  FragmentDom & {
    dom: { chips: HTMLElement };
    icon: (name: "close") => SVGElement;
    view: {
      query: ViewQuery | null;
      facets: Record<string, unknown>;
    };
  };

type NoticesContext = ReloadButtonContext &
  FragmentDom & {
    dom: { notices: HTMLElement | null };
  };

type PaintListContext = FragmentDom & {
  document: Document;
  dom: {
    list: HTMLElement | null;
    listRegion: HTMLElement | null;
    summary: HTMLElement;
  };
};

type PaintListPorts = {
  syncPaneToggle: () => void;
  focusWithoutScrolling: FocusWithoutScrolling;
};

type EmptyListContext = PaintListContext &
  ElDom & {
    view: {
      dataset: DirectoryDataset | null;
      query: ViewQuery | null;
    };
  };

type PagerContext = {
  document: Document;
  view: { loadedPageCount?: number | undefined };
  pagerObserver: Pick<IntersectionObserver, "observe" | "unobserve"> | null;
};

type ListRefusalContext = PaintListContext &
  NoticesContext & {
    dom: { observedAt: HTMLElement };
  };

type ListRefusalPorts = PaintListPorts & {
  currentHref: () => string;
};

type ListNoticesContext = {
  view: {
    failedPage?: number | null | undefined;
    refreshFailed: boolean;
    loadingMore?: object | null | undefined;
  };
};

type RenderListContext<
  R extends DirectoryTableRow = DirectoryTableRow,
  P extends DirectoryListPayload<R> = DirectoryListPayload<R>,
> = ListRefusalContext &
  PagerContext &
  ListNoticesContext & {
    icon: (name: Parameters<typeof icon>[0]) => SVGElement;
    dom: {
      list: HTMLElement | null;
      listRegion: HTMLElement;
      summary: HTMLElement;
      observedAt: HTMLElement;
      notices: HTMLElement | null;
      renewals: HTMLElement;
      anniversaries: HTMLElement;
      vendorTiles: HTMLElement;
    };
    unmountRenewals: (() => void) | null | undefined;
    view: {
      dataset: DirectoryDataset | null;
      query: ViewQuery | null;
      signedOut: boolean;
      recordId: string | null;
      freshnessKey: string | null;
      loadedRows?: R[] | undefined;
      list: {
        status: string;
        payload: P | null;
        code?: string | null | undefined;
      };
    };
  };

type RenderListPorts<P extends DirectoryListPayload = DirectoryListPayload> = ListRefusalPorts & {
  renderVendorTerritories: () => void;
  renderScope: () => void;
  showRenewals: () => unknown;
  mountAnniversaries: (entering: boolean) => void;
  renderTiles: () => void;
  renderTableFilters: (payload: P) => void;
  readClientCounts: () => Parameters<typeof clientTypeTotal>[1];
};

function required<E extends Element>(document: Document, selector: string): E {
  const node = document.querySelector<E>(selector);
  if (!node) throw new TypeError(`Missing ${selector}`);
  return node;
}

function present<T>(node: T | null | undefined, name: string): T {
  if (node == null) throw new TypeError(`Missing ${name}`);
  return node;
}

/**
 * `syncSearch` is the difference between the two reasons this runs. A LOCATION
 * change (first load, a link, Back, forward) is authoritative about what the
 * search box should say, even while it holds focus, so Back cannot leave stale
 * text next to restored chips — and the pending keystroke timer is dropped so
 * the text it was about to submit cannot fire afterwards. An ordinary repaint
 * (a finished read, a refresh) is not authoritative and never touches a draft
 * the reader is still typing.
 */
export function renderControls(
  workspace: ControlsContext,
  { partySavesOn, focusWithoutScrolling }: ControlsPorts,
  { syncSearch = false } = {},
) {
  const { document, dom, view } = workspace;
  const dataset = present(view.dataset, "dataset");
  const query = present(view.query, "query");
  workspace.partyEditor?.setDataset(dataset);
  if (dom.search) {
    const next = searchBoxValue({
      current: dom.search.value,
      query: query.q,
      editing: document.activeElement === dom.search,
      fromLocation: syncSearch,
    });
    if (next !== null) {
      // A pending keystroke would otherwise fire after the reconciliation and
      // navigate back to the text the reader just left behind.
      if (workspace.searchTimer) workspace.window.clearTimeout(workspace.searchTimer);
      workspace.searchTimer = null;
      dom.search.value = next;
    }
    dom.search.placeholder = dataset === "clients" ? "Find a client" : "Find a vendor";
  }
  if (dom.resultsTitle) dom.resultsTitle.textContent = DATASET_LABEL[dataset];
  dom.addRecord.textContent = dataset === "clients" ? "+ Add client" : "Add vendor";
  dom.addRecord.hidden = !workspace.partyEditor && dataset !== "vendors";
  dom.addRecord.disabled = !workspace.partyEditor;
  if (dataset === "vendors" && !workspace.partyEditor) {
    dom.addRecord.title = partySavesOn()
      ? "Waiting for vendor saves to load."
      : "Vendor saves are unavailable on this page.";
  } else dom.addRecord.removeAttribute("title");
  const pressed: [HTMLElement[], "owner" | "group", string | undefined][] = [
    [workspace.scopeButtons, "owner", query.owner],
    [workspace.groupButtons, "group", query.group],
  ];
  for (const [buttons, key, value] of pressed) {
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset[key] === value));
  }
  renderTabs(workspace, { focusWithoutScrolling });
}

/** The header's tabs: Clients' categories and stages plus Closing anniversaries, or Vendors' categories plus People worth meeting. */
export function renderTabs(
  workspace: TabsContext,
  { focusWithoutScrolling }: { focusWithoutScrolling: FocusWithoutScrolling },
) {
  const { document, dom, el, fragment, view } = workspace;
  const { dataset, query } = view;
  if (!dom.tabs || !dataset || !query) return;
  const meetings = document.body.dataset.directoryView === "meetings";
  const tab = (label: string, attrs: Record<string, string>, on: boolean) =>
    el("button", { type: "button", class: "v2-tab", ...attrs, "aria-pressed": String(on) }, label);
  const tabs =
    dataset === "clients"
      ? [
          tab(
            "Categories",
            { "data-tab-categories": "" },
            !query.tab && !["active_deal", "past_client"].includes(query.status ?? ""),
          ),
          tab("Active", { "data-tab-status": "active_deal" }, !query.tab && query.status === "active_deal"),
          tab("Past", { "data-tab-status": "past_client" }, !query.tab && query.status === "past_client"),
          tab("Closing anniversaries", { "data-tab-anniversaries": "" }, query.tab === "anniversaries"),
          tab("Renewals", { "data-tab-renewals": "" }, query.tab === "renewals"),
        ]
      : [
          tab("Categories", { "data-tab-categories": "" }, !meetings),
          tab("People worth meeting", { "data-directory-view": "meetings" }, meetings),
        ];
  const active = document.activeElement;
  const focused = active && dom.tabs.contains(active) ? [...dom.tabs.children].indexOf(active) : -1;
  const content = fragment(tabs);
  if (sameChildren(dom.tabs, content)) return;
  dom.tabs.replaceChildren(content);
  if (focused >= 0) focusWithoutScrolling(dom.tabs.children[Math.min(focused, dom.tabs.children.length - 1)]);
  showPressedTab(workspace);
}

/** A phone's tab row slides sideways; it slides only far enough that the chosen tab shows whole, and the page never moves. */
export function showPressedTab(workspace: ShowPressedTabContext) {
  const { dom } = workspace;
  const pressed = dom.tabs.querySelector('[aria-pressed="true"]');
  if (!workspace.phoneWidth.matches || !pressed) return;
  for (const strip of [dom.tabs, dom.tabs.parentElement]) {
    if (!strip) throw new TypeError("Missing tab strip");
    const edge = pressed.getBoundingClientRect(),
      shown = strip.getBoundingClientRect();
    if (edge.right > shown.right) strip.scrollLeft += edge.right - shown.right;
    else if (edge.left < shown.left) strip.scrollLeft -= shown.left - edge.left;
  }
}

export function renderChips(workspace: ChipsContext) {
  const { dom, el, fragment, icon, view } = workspace;
  // The facets are the validated list answer's.
  const chips = filterChips(present(view.query, "query"), view.facets as Parameters<typeof filterChips>[1]);
  dom.chips.replaceChildren(
    fragment(
      chips.map((chip) =>
        el(
          "span",
          { class: "v2-chip" },
          el("span", null, chip.label, " ", chip.value),
          el(
            "button",
            {
              type: "button",
              "data-chip": chip.key,
              "data-chip-reset": chip.reset,
              "aria-label": `Remove ${chip.label} ${chip.value}`,
            },
            icon("close"),
          ),
        ),
      ),
    ),
  );
}

export function directoryReloadButton(
  workspace: ReloadButtonContext,
  area: string,
  label = "Refresh",
  className: string | null = "action secondary-action",
) {
  const { el, svg } = workspace;
  const icon = label === "Refresh";
  const button = el(
    "button",
    {
      type: "button",
      class: className,
      "aria-label": icon ? label : null,
      title: icon ? label : null,
    },
    icon
      ? svg(
          "svg",
          { class: "app-shell-icon app-refresh-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
          svg("path", { d: "M21 12a9 9 0 1 1-2.64-6.36L21 8" }),
          svg("path", { d: "M21 3v5h-5" }),
        )
      : label,
  );
  button.dataset.retry = area;
  return button;
}

export function renderNotices(workspace: NoticesContext, notices: readonly Notice[]) {
  const { dom, el, fragment } = workspace;
  if (!dom.notices) return;
  dom.notices.replaceChildren(
    fragment(
      notices.map((notice) =>
        el(
          "div",
          { class: `notice notice-${notice.kind}` },
          el("p", { class: "notice-title" }, notice.title),
          el("p", { class: "notice-copy" }, notice.copy),
          notice.retry ? directoryReloadButton(workspace, "list") : "",
        ),
      ),
    ),
  );
}

export function paintList(
  workspace: PaintListContext,
  html: Child,
  { syncPaneToggle, focusWithoutScrolling }: PaintListPorts,
  { busy = false } = {},
) {
  const { document, dom, fragment } = workspace;
  if (dom.list) dismissCardQuickMenu(dom.list);
  const activeId = dom.list?.contains(document.activeElement) ? document.activeElement?.id : null;
  if (dom.list) dom.list.replaceChildren(fragment(html));
  syncPaneToggle();
  if (dom.listRegion) dom.listRegion.setAttribute("aria-busy", busy ? "true" : "false");
  if (!activeId) return;
  // A repaint must not drop the reader's keyboard place. The same row is
  // preferred; when that row is genuinely gone, the results summary takes focus
  // so the next Tab continues from the list rather than from the page top.
  focusWithoutScrolling(dom.list?.querySelector(`#${CSS.escape(activeId)}`) || dom.summary);
}

export function renderEmpty(workspace: EmptyListContext, phase: string, ports: PaintListPorts) {
  const { el, view } = workspace;
  paintList(
    workspace,
    el(
      "li",
      { class: "record-empty" },
      el("p", { class: "empty-title" }, emptyCopy(present(view.dataset, "dataset"), phase)),
      hasActiveFilters(present(view.query, "query"))
        ? el("button", { type: "button", class: "v2-btn v2-btn--secondary", "data-chip": "all" }, "Clear filters")
        : "",
    ),
    ports,
  );
}

export function renderPager(workspace: PagerContext, payload: Pick<DirectoryListPayload, "page_count">) {
  const { view } = workspace;
  const sentinel = required<HTMLElement>(workspace.document, "#scrollSentinel");
  sentinel.hidden = Number(view.loadedPageCount) >= payload.page_count;
  // A page can end inside its frame, where the sentinel never stops intersecting, so it is watched afresh.
  if (!sentinel.hidden) {
    workspace.pagerObserver?.unobserve(sentinel);
    workspace.pagerObserver?.observe(sentinel);
  }
}

export function paintListRefusal(
  workspace: ListRefusalContext,
  phase: "unauthorized" | "unavailable",
  code: string | null | undefined,
  ports: ListRefusalPorts,
) {
  const { dom, el } = workspace;
  const signedOut = phase === "unauthorized";
  dom.summary.textContent = signedOut ? "Signed out" : "Nothing loaded";
  // The count already says "Nothing loaded"; the status line stays blank instead of repeating it.
  dom.observedAt.textContent = signedOut ? "Session ended" : "";
  renderNotices(workspace, []);
  paintList(
    workspace,
    el(
      "li",
      { class: "record-empty", role: "alert" },
      el("p", { class: "empty-title" }, signedOut ? "Your session has ended" : "This did not load"),
      el("p", { class: "empty-copy" }, refusalCopy(code || (signedOut ? "AUTHENTICATION_REQUIRED" : "INTERNAL_ERROR"))),
      signedOut
        ? el(
            "a",
            {
              class: "v2-btn v2-btn--secondary",
              href: `/auth/login?return_to=${encodeURIComponent(ports.currentHref())}`,
            },
            "Sign in",
          )
        : directoryReloadButton(workspace, "list"),
    ),
    ports,
  );
}

export function listNotices(workspace: ListNoticesContext): Notice[] {
  const { view } = workspace;
  if (view.failedPage || view.refreshFailed) {
    const title = view.failedPage ? "Could not load more" : "Could not refresh";
    const copy = view.failedPage ? "" : "Showing the last loaded list.";
    // eslint-disable-next-line no-restricted-syntax -- Business notice metadata only; 0 automatic attempts, and any retry requires a fresh user action.
    return [{ kind: "unavailable", title, copy, retry: true }];
  }
  return view.loadingMore ? [{ kind: "loading", title: "Loading more…", copy: "" }] : [];
}

export function emptyListKind(payload: Pick<DirectoryListPayload, "out_of_range">, query: ViewQuery) {
  return payload.out_of_range ? "out-of-range" : hasActiveFilters(query) ? "empty-no-matches" : "empty-no-records";
}

export function openTab(tab: string | undefined, ownTab: boolean, tiles: boolean) {
  return ownTab ? tab : tiles ? "tiles" : "list";
}

function typeCountSource<P extends DirectoryListPayload>(
  dataset: DirectoryDataset,
  query: ViewQuery,
  payload: P,
  readClientCounts: RenderListPorts<P>["readClientCounts"],
) {
  if (dataset !== "clients") return { counts: null, fromList: false };
  const payloadCounts = listTypeCounts(payload);
  if (payloadCounts) return { counts: payloadCounts, fromList: true };
  return { counts: typeGroupsCounted(query) ? readClientCounts() : null, fromList: false };
}

export function renderList<
  R extends DirectoryTableRow = DirectoryTableRow,
  P extends DirectoryListPayload<R> = DirectoryListPayload<R>,
>(workspace: RenderListContext<R, P>, ports: RenderListPorts<P>) {
  const { document, dom, el, view } = workspace;
  const { list } = view;
  const dataset = present(view.dataset, "dataset");
  const query = present(view.query, "query");
  ports.renderVendorTerritories();
  const anniversaries = query.tab === "anniversaries" && !view.signedOut;
  const enteringAnniversaries = anniversaries && dom.anniversaries.hidden !== false;
  const renewals = query.tab === "renewals" && !view.signedOut;
  const tiles = showsTiles(query) && !view.signedOut;
  document.body.dataset.directoryTab = openTab(query.tab, anniversaries || renewals, tiles);
  dom.listRegion.hidden = anniversaries || renewals || tiles;
  dom.renewals.hidden = !renewals;
  dom.anniversaries.hidden = !anniversaries;
  dom.vendorTiles.hidden = !tiles;
  if (renewals) {
    ports.renderScope();
    dom.summary.textContent = "";
    dom.observedAt.textContent = "";
    renderNotices(workspace, []);
    return void ports.showRenewals();
  }
  workspace.unmountRenewals?.();
  workspace.unmountRenewals = null;
  if (anniversaries) {
    ports.renderScope();
    dom.summary.textContent = "";
    renderNotices(workspace, []);
    return void ports.mountAnniversaries(enteringAnniversaries);
  }
  if (tiles) return ports.renderTiles();
  const phase = listPhase({
    status: list.status,
    payload: list.payload,
    query,
    dataset,
    signedOut: view.signedOut,
    now: Date.now,
  });
  view.freshnessKey = list.payload ? freshnessSignature(list.payload, dataset, Date.now) : null;

  ports.renderScope();
  if (phase === "loading") {
    dom.summary.textContent = "Checking…";
    dom.observedAt.textContent = "Checking…";
    renderNotices(workspace, []);
    paintList(
      workspace,
      Array.from({ length: 8 }, () =>
        el(
          "li",
          { class: "record-skeleton" },
          el("span", { class: "skeleton-line" }),
          el("span", { class: "skeleton-line short" }),
        ),
      ),
      ports,
      { busy: true },
    );
    return;
  }

  if (phase === "unauthorized" || phase === "unavailable") return paintListRefusal(workspace, phase, list.code, ports);

  const payload = present(list.payload, "list payload");
  dom.observedAt.textContent = updatedLabel(payload.source.observed_at, BUSINESS_TIME_ZONE);
  dom.summary.textContent = `${payload.total} ${(payload.total === 1 ? DATASET_SINGULAR[dataset] : DATASET_LABEL[dataset]).toLowerCase()}`;
  renderNotices(workspace, listNotices(workspace));

  ports.renderTableFilters(payload);
  const stages = chosenRelationships(query);
  const rows = (view.loadedRows || payload.rows).filter(
    (row) =>
      inVendorMarket(row, query.market) &&
      (!stages.length || !holdsWholeList(payload) || stages.includes(vendorRelationship(row).key)),
  );
  // Inside one category the scope bar already names the only Type group.
  const oneGroup = dataset === "vendors" && query.group === "type" && (query.category || query.no_category);
  if (rows.length === 0) {
    renderEmpty(workspace, emptyListKind(payload, query), ports);
  } else {
    const { counts, fromList } = typeCountSource(dataset, query, payload, ports.readClientCounts);
    paintList(
      workspace,
      [
        headHtml(workspace, query, dataset),
        groupRows(dataset, rows, String(query.group)).map((group) => [
          oneGroup
            ? ""
            : groupHtml(workspace, { ...group, total: clientTypeTotal(query, counts, group.key, { fromList }) }),
          group.rows.map((row) => rowHtml(workspace, query, dataset, row, view.recordId)),
        ]),
      ],
      ports,
    );
  }
  renderPager(workspace, payload);
}
