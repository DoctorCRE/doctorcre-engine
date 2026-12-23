import { bindCardQuickMenu } from "../card-quick-menu.ts";
import type { RelationshipChoice, VendorRole } from "../vendor-relationship.ts";
import { withoutRecordCodes } from "./visual-system.ts";
import { docHref } from "./workspace-business-detail.ts";
import {
  type DirectoryDataset,
  defaultQuery,
  defaultSort,
  MAX_QUERY_LENGTH,
  toggledRelationship,
  type ViewQuery,
  viewHref,
} from "./workspace-business-model.ts";
import { scopeTile, tilesPlace } from "./workspace-business-tiles.ts";

const SEARCH_DEBOUNCE_MS = 350;

export const COPY_LINK_DONE = "Link copied";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const isRuling = (value: string | undefined): value is "parked" | "avoid" =>
  value === "parked" || value === "avoid";

const isLevel = (value: number): value is 0 | 1 | 2 | 3 => value === 0 || value === 1 || value === 2 || value === 3;
const hrefOf = (link: Element) => String(link.getAttribute("href"));
const toggleOpen = (event: Event) => "newState" in event && event.newState === "open";

function required<E extends Element>(document: Document, selector: string): E {
  const node = document.querySelector<E>(selector);
  if (!node) throw new TypeError(`Missing ${selector}`);
  return node;
}

function present<T>(node: T | null | undefined, name: string): T {
  if (node == null) throw new TypeError(`Missing ${name}`);
  return node;
}

type DirectoryControlsRecord = {
  id: string;
  party_id?: string | null;
  name: string;
};

type DirectoryControlsContext<R extends DirectoryControlsRecord = DirectoryControlsRecord> = {
  window: Pick<Window, "addEventListener" | "setTimeout" | "clearTimeout"> & {
    Element: typeof globalThis.Element;
    HTMLFormElement: typeof globalThis.HTMLFormElement;
    HTMLTextAreaElement: typeof globalThis.HTMLTextAreaElement;
    IntersectionObserver?: typeof IntersectionObserver;
    innerHeight: number;
    location: Pick<Location, "search">;
    navigator: { clipboard: Pick<Clipboard, "writeText"> };
  };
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
    panelActions: HTMLElement | null;
    panelMore: HTMLElement | null;
    panel: HTMLElement | null;
    panelBody: HTMLElement;
  };
  view: {
    dataset: DirectoryDataset | null;
    recordId: string | null;
    lastRecordId?: string | undefined;
    returnFocusId: string | null;
    signedOut: boolean;
    record: { payload: { record: R } | null };
    role: { value: Pick<VendorRole, "is_target"> | null };
  };
  groupButtons: HTMLElement[];
  scopeButtons: HTMLElement[];
  pagerObserver: IntersectionObserver | null;
  searchTimer: number | null;
  pageOriginHref: string | null;
  partyEditor: {
    addContactEmail(contactId: string, from: Element): unknown;
    edit(): unknown;
    link(name: string): unknown;
  } | null;
};

type DirectoryControlsPorts<R extends DirectoryControlsRecord = DirectoryControlsRecord> = {
  presentQuery: () => ViewQuery;
  presentDataset: () => DirectoryDataset;
  updateQuery: (changes: Partial<ViewQuery>, options?: { replace?: boolean }) => void;
  clearedQuery: () => ViewQuery;
  navigate: (href: string, options?: { replace?: boolean; relationshipRuling?: string | null }) => void;
  currentHref: () => string;
  applyLocation: (options: { reason: string; restoreScroll: number | null }) => void;
  closeRecord: () => void;
  showDirectoryView: (name: string) => void;
  focusWithoutScrolling: (element: Element | null | undefined) => void;
  loadList: (reason: string) => unknown;
  loadMore: () => unknown;
  loadPlaceCounts: (key: string) => unknown;
  loadRole: (id: string | null) => unknown;
  loadRecord: (id: string) => unknown;
  loadActivity: (id: string, record: R) => unknown;
  renderRecordPanel: () => void;
  recordLink: (dataset: string | null, id: string) => string;
  openNoteForm: (kind: string) => void;
  showRulingQuestion: (ruling: "parked" | "avoid" | null) => void;
  chooseRelationship: (choice: RelationshipChoice) => unknown;
  closePanelMenu: () => void;
  copyRecordLink: () => unknown;
  launchVendorEmail: () => unknown;
  openDoc: (href: string, options?: { label?: string }) => void;
};

function wireFilterControls<R extends DirectoryControlsRecord>(
  workspace: DirectoryControlsContext<R>,
  ports: DirectoryControlsPorts<R>,
) {
  const { dom } = workspace;
  required<HTMLElement>(workspace.document, "#refreshList").addEventListener("click", () =>
    ports.loadList("background"),
  );
  dom.territories?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof workspace.window.Element)) return;
    const market = target.closest<HTMLElement>("[data-market-filter]")?.dataset.marketFilter;
    if (market === undefined) return;
    dom.territoryList.hidePopover?.();
    dom.listRegion.scrollTop = 0;
    ports.updateQuery({ market: ports.presentQuery().market === market ? "" : market });
  });
  dom.tableFilters.addEventListener("click", (event) => {
    const query = ports.presentQuery();
    const target = event.target;
    if (!(target instanceof workspace.window.Element)) return;
    const status = target.closest<HTMLElement>("[data-status-filter]")?.dataset.statusFilter;
    if (status) return ports.updateQuery({ status: query.status === status ? "" : status });
    if (target.closest<HTMLElement>("[data-quiet-filter]"))
      return ports.updateQuery({ quiet: query.quiet ? "" : "true" });
    const type = target.closest<HTMLElement>("[data-practice-type-filter]")?.dataset.practiceTypeFilter;
    if (type)
      return ports.updateQuery({
        practice_type: present(query.practice_type, "practice_type").toLowerCase() === type.toLowerCase() ? "" : type,
        not_set: "",
      });
    if (target.closest<HTMLElement>("[data-not-set-filter]"))
      return ports.updateQuery({ not_set: query.not_set ? "" : "true", practice_type: "" });
    const account = target.closest<HTMLElement>("[data-account-filter]")?.dataset.accountFilter;
    if (account) ports.updateQuery({ national_account: query.national_account === account ? "" : account });
  });
  dom.filterMenu.addEventListener("toggle", (event) =>
    dom.filterButton.setAttribute("aria-expanded", String(toggleOpen(event))),
  );
  dom.chips?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof workspace.window.Element)) return;
    const chip = target.closest<HTMLElement>("[data-chip]");
    if (!chip) return;
    ports.updateQuery({ [String(chip.dataset.chip)]: chip.dataset.chipReset ?? "" });
  });
}

function wireNavigationControls<R extends DirectoryControlsRecord>(
  workspace: DirectoryControlsContext<R>,
  ports: DirectoryControlsPorts<R>,
) {
  const { document, dom, view } = workspace;
  dom.tabs.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof workspace.window.Element)) return;
    const tab = target.closest<HTMLElement>("button");
    if (!tab) return;
    if ("directoryView" in tab.dataset) return ports.showDirectoryView(String(tab.dataset.directoryView));
    if (document.body.dataset.directoryView === "meetings") ports.showDirectoryView("list");
    const base = { ...ports.presentQuery(), page: 1 };
    if ("tabStatus" in tab.dataset)
      return ports.navigate(viewHref({ ...base, tab: "", status: tab.dataset.tabStatus }));
    if ("tabRenewals" in tab.dataset) return ports.navigate(viewHref({ ...defaultQuery("clients"), tab: "renewals" }));
    if ("tabAnniversaries" in tab.dataset) return ports.navigate(viewHref({ ...base, tab: "anniversaries" }));
    if ("tabCategories" in tab.dataset) ports.navigate(viewHref(tilesPlace(ports.presentQuery())));
  });
  // A tile opens its list with focus on the list's name; Categories goes back with focus on the tile it left.
  dom.vendorTiles.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof workspace.window.Element)) return;
    if (target.closest<HTMLElement>("[data-retry='tiles']"))
      return void ports.loadPlaceCounts(`${view.dataset}:${ports.presentQuery().owner}`);
    const link = target.closest<HTMLElement>("a[data-tile]");
    // Keep click modifier checks inline: phone-accessibility.ts inspects click listener ASTs and forbids passing event to helpers.
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    ports.navigate(hrefOf(link));
    ports.focusWithoutScrolling(dom.vendorScope.querySelector("#vendorScopeTitle"));
  });
  dom.vendorScope.addEventListener("click", (event) => {
    const left = scopeTile(ports.presentQuery());
    const target = event.target;
    if (!(target instanceof workspace.window.Element)) return;
    const back = target.closest<HTMLElement>("a[data-tiles-back]");
    if (back && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      ports.navigate(hrefOf(back));
      return ports.focusWithoutScrolling(
        dom.vendorTiles.querySelector(`[data-tile="${CSS.escape(String(left))}"]`) ?? dom.summary,
      );
    }
    const stage = target.closest<HTMLElement>("[data-stage]")?.dataset.stage;
    if (stage !== undefined) ports.updateQuery({ relationship: toggledRelationship(ports.presentQuery(), stage) });
  });
  for (const button of workspace.groupButtons)
    button.addEventListener("click", () => ports.updateQuery({ group: button.dataset.group }));
  // The editor's own New button waits hidden in the header; Add is the header's quiet way to it.
  dom.addRecord.addEventListener("click", () =>
    document.querySelector<HTMLElement>(".result-heading .party-new")?.click(),
  );
  // The toggle closes the open record, or opens the last one read, else the first row.
  dom.paneToggle.addEventListener("click", () => {
    if (view.recordId) return ports.closeRecord();
    const last = view.lastRecordId && document.getElementById(`row-${view.lastRecordId}`);
    const row = last || present(dom.list, "#recordList").querySelector("a.record-row");
    if (!row) return;
    view.returnFocusId = row.id;
    ports.navigate(hrefOf(row));
  });
  // A phone sheet's Escape, or a tap on its scrim, closes the record the way Close does.
  dom.sheet.addEventListener("cancel", (event) => {
    event.preventDefault();
    ports.closeRecord();
  });
  dom.sheet.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof workspace.window.Element)) return;
    if (target.matches("#recordSheet") && event.clientY < dom.sheet.getBoundingClientRect().top) ports.closeRecord();
  });
}

function wirePaginationControls<R extends DirectoryControlsRecord>(
  workspace: DirectoryControlsContext<R>,
  ports: DirectoryControlsPorts<R>,
) {
  const { document, window } = workspace;
  const sentinel = required<HTMLElement>(document, "#scrollSentinel");
  if (typeof window.IntersectionObserver === "function") {
    workspace.pagerObserver = new window.IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void ports.loadMore();
      },
      { rootMargin: "400px" },
    );
    workspace.pagerObserver.observe(sentinel);
  }
  document.addEventListener(
    "scroll",
    () => {
      if (sentinel.getBoundingClientRect().top < window.innerHeight + 400) void ports.loadMore();
    },
    { capture: true, passive: true },
  );
}

function wireSearchAndScopeControls<R extends DirectoryControlsRecord>(
  workspace: DirectoryControlsContext<R>,
  ports: DirectoryControlsPorts<R>,
) {
  const { dom, window } = workspace;
  dom.form?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (workspace.searchTimer) window.clearTimeout(workspace.searchTimer);
    ports.updateQuery({ q: (dom.search?.value || "").trim().slice(0, MAX_QUERY_LENGTH) });
  });
  dom.search?.addEventListener("input", () => {
    if (workspace.searchTimer) window.clearTimeout(workspace.searchTimer);
    // eslint-disable-next-line no-restricted-syntax -- Search debounce keeps at most 1 pending callback, replacing it on each input; query length is capped by MAX_QUERY_LENGTH.
    workspace.searchTimer = window.setTimeout(() => {
      const value = (dom.search?.value || "").trim().slice(0, MAX_QUERY_LENGTH);
      const query = ports.presentQuery();
      if (value === query.q) return;
      // The first character of a search earns its own history entry, so Back
      // clears the search; the keystrokes after it replace that entry.
      ports.updateQuery({ q: value }, { replace: Boolean(query.q) && Boolean(value) });
    }, SEARCH_DEBOUNCE_MS);
  });
  for (const button of workspace.scopeButtons) {
    button.addEventListener("click", () => ports.updateQuery({ owner: button.dataset.owner ?? "", scope: "team" }));
    button.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const index = workspace.scopeButtons.indexOf(button);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? workspace.scopeButtons.length - 1
            : (index + (event.key === "ArrowRight" ? 1 : workspace.scopeButtons.length - 1)) %
              workspace.scopeButtons.length;
      const target = workspace.scopeButtons[next];
      ports.focusWithoutScrolling(target);
      if (target && target.dataset.owner !== ports.presentQuery().owner)
        ports.updateQuery({ owner: target.dataset.owner ?? "", scope: "team" });
    });
  }
}

function wireListControls<R extends DirectoryControlsRecord>(
  workspace: DirectoryControlsContext<R>,
  ports: DirectoryControlsPorts<R>,
) {
  const { document, dom, view } = workspace;
  if (dom.list) {
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.hidden = true;
    dom.list.before(status);
    bindCardQuickMenu(dom.list, {
      card: ".record-item",
      exclude: ".row-name, .client-deals",
      rowLink: ".record-row",
      name: (row) => String(present(row.querySelector(".row-name"), ".row-name").textContent).trim(),
      focusTarget: (row) => row.querySelector<HTMLElement>("[data-quick-menu]"),
      actions: (row) => {
        const control = present(row.querySelector<HTMLElement>("[data-quick-menu]"), "[data-quick-menu]");
        const record = present(row.querySelector<HTMLElement>(".record-row"), ".record-row");
        const id = String(record.dataset.recordId);
        const actions = [
          {
            label: "Open beside",
            control,
            run: () => {
              view.returnFocusId = control.id;
              ports.navigate(viewHref(ports.presentQuery(), id, { recordView: "beside" }));
            },
          },
          {
            label: "Open as page",
            control,
            run: () => {
              view.returnFocusId = control.id;
              workspace.pageOriginHref = ports.currentHref();
              ports.navigate(viewHref(ports.presentQuery(), id, { recordView: "page" }));
            },
          },
          {
            label: "Copy link",
            control,
            run: async () => {
              status.hidden = false;
              status.textContent = "";
              try {
                await workspace.window.navigator.clipboard.writeText(ports.recordLink(view.dataset, id));
                status.textContent = COPY_LINK_DONE;
              } catch {
                status.textContent = "Could not copy link.";
              }
            },
          },
        ];
        const relationship = present(row.querySelector<HTMLElement>(".row-name"), ".row-name").dataset.relationship;
        if (workspace.partyEditor && view.dataset === "vendors" && relationship !== "parked") {
          actions.push({
            label: "Park",
            control,
            run: () => {
              view.returnFocusId = control.id;
              ports.navigate(hrefOf(record), { relationshipRuling: "parked" });
            },
          });
        }
        return actions;
      },
    });
  }

  dom.list?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof workspace.window.Element)) return;
    const column = target.closest<HTMLElement>("[data-column-sort]")?.dataset.columnSort;
    if (column)
      return ports.updateQuery({
        sort: ports.presentQuery().sort === column ? defaultSort(ports.presentDataset()) : column,
      });
    if (target.closest<HTMLElement>("[data-chip='all']")) {
      event.preventDefault();
      return ports.navigate(viewHref(ports.clearedQuery(), view.recordId));
    }
    if (target.closest<HTMLElement>("[data-retry='list']")) {
      event.preventDefault();
      return void ports.loadList("retry");
    }
    const row = target.closest<HTMLElement>("a[data-record-id]");
    // Modifier clicks and middle clicks stay ordinary link activations, so a
    // record can still be opened in a new tab from its own real address.
    if (
      !row ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    view.returnFocusId = row.id;
    ports.navigate(hrefOf(row));
  });

  dom.notices?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof workspace.window.Element)) return;
    if (target.closest<HTMLElement>("[data-retry='list']")) void ports.loadList("background");
  });
}

function wirePanelControls<R extends DirectoryControlsRecord>(
  workspace: DirectoryControlsContext<R>,
  ports: DirectoryControlsPorts<R>,
) {
  const { dom, view, window } = workspace;
  dom.panelClose?.addEventListener("click", () => ports.closeRecord());
  dom.panelDoc.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    const field = form instanceof window.HTMLFormElement ? form.elements.namedItem("question") : null;
    const question = field instanceof window.HTMLTextAreaElement ? field.value.trim() : undefined;
    const record = view.record.payload?.record;
    if (!question || !record || record.id !== view.recordId) return;
    const label = withoutRecordCodes(record.name);
    const text = view.dataset === "vendors" && !question.includes(label) ? `About "${label}": ${question}` : question;
    ports.openDoc(docHref(workspace, text, record), { label });
  });
  dom.panelFooter.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof window.Element)) return;
    const note = target.closest<HTMLElement>("[data-pane-note]");
    if (note) ports.openNoteForm(String(note.dataset.paneNote));
  });
  dom.panelOpen.addEventListener("click", (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    workspace.pageOriginHref = ports.currentHref();
    ports.navigate(hrefOf(dom.panelOpen));
  });
  dom.panelRelationship.addEventListener(
    "beforetoggle",
    (event) => {
      if (toggleOpen(event)) ports.showRulingQuestion(null);
    },
    true,
  );
  dom.panelRelationship.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof window.Element)) return;
    if (target.closest<HTMLElement>("[data-retry='relationship']")) return void ports.loadRole(view.recordId);
    const level = target.closest<HTMLElement>("[data-rel-level]")?.dataset.relLevel;
    if (level !== undefined) {
      const value = Number(level);
      if (level === "null") return void ports.chooseRelationship({ level: null });
      if (isLevel(value)) return void ports.chooseRelationship({ level: value });
      return;
    }
    const ruling = target.closest<HTMLElement>("[data-rel-ruling]")?.dataset.relRuling;
    if (ruling) return ports.showRulingQuestion(isRuling(ruling) ? ruling : null);
    if (target.closest<HTMLElement>("[data-rel-target]"))
      return void ports.chooseRelationship({ wantToMeet: !view.role.value?.is_target });
    if (target.closest<HTMLElement>("[data-rel-cancel]")) ports.closePanelMenu();
  });
  dom.panelRelationship.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof window.HTMLFormElement)) return;
    const reason = present(form.querySelector("textarea"), "reason").value.trim();
    const ruling = form.dataset.relReason;
    if (reason && isRuling(ruling)) void ports.chooseRelationship({ ruling, reason });
  });
  // Every way the menu opens or closes ends here, so the button always says which.
  dom.panelActions?.addEventListener("toggle", (event) => {
    dom.panelMore?.setAttribute("aria-expanded", String(toggleOpen(event)));
  });
  dom.panel?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof window.Element)) return;
    if (target.closest<HTMLElement>("#recordActions button")) ports.closePanelMenu();
    const copy = target.closest<HTMLElement>("[data-copy-record-link]");
    if (copy) return void ports.copyRecordLink();
    if (target.closest<HTMLElement>("[data-launch-vendor-email]")) return void ports.launchVendorEmail();
    const addEmail = target.closest<HTMLElement>("[data-add-vendor-email]");
    if (addEmail) return workspace.partyEditor?.addContactEmail(String(addEmail.dataset.addVendorEmail), addEmail);
    const edit = target.closest<HTMLElement>("[data-party-edit]");
    if (edit) return workspace.partyEditor?.edit();
    if (target.closest<HTMLElement>("[data-party-link]"))
      return workspace.partyEditor?.link(view.record.payload?.record?.name ?? "");
    if (target.closest<HTMLElement>("[data-retry='record']") && view.recordId) void ports.loadRecord(view.recordId);
    const opened = view.record.payload?.record;
    if (
      target.closest<HTMLElement>("[data-retry='activity']") &&
      !view.signedOut &&
      opened &&
      view.recordId === opened.id
    ) {
      void ports.loadActivity(view.recordId, opened);
      ports.renderRecordPanel();
      ports.focusWithoutScrolling(dom.panelBody.querySelector("#recordActivity"));
    }
  });
}

function wireWindowControls<R extends DirectoryControlsRecord>(
  workspace: DirectoryControlsContext<R>,
  ports: DirectoryControlsPorts<R>,
) {
  const { document, dom, view, window } = workspace;
  document.addEventListener("keydown", (event) => {
    const target = event.target;
    if (!(target instanceof window.Element)) return;
    if (target.closest<HTMLElement>("dialog:modal") || dom.filterMenu.matches(":popover-open")) return;
    if (event.key !== "Escape" || !view.recordId) return;
    // Escape leaves the panel, never the page, and never the reader's place.
    event.preventDefault();
    // An open menu is the innermost layer: Escape closes only it.
    const menu = dom.panel?.querySelector(":popover-open");
    if (menu) {
      ports.closePanelMenu();
      (menu === dom.panelActions
        ? dom.panelMore
        : dom.panelRelationship.querySelector<HTMLElement>(".rel-button")
      )?.focus();
      return;
    }
    ports.closeRecord();
  });

  window.addEventListener("popstate", (event) => {
    const state: unknown = event.state;
    const scrollY = isRecord(state) ? state.scrollY : undefined;
    ports.applyLocation({
      reason: "history",
      restoreScroll: typeof scrollY === "number" && Number.isFinite(scrollY) ? scrollY : null,
    });
  });
}

export function wireControls<R extends DirectoryControlsRecord>(
  workspace: DirectoryControlsContext<R>,
  ports: DirectoryControlsPorts<R>,
) {
  wireFilterControls(workspace, ports);
  wireNavigationControls(workspace, ports);
  wirePaginationControls(workspace, ports);
  wireSearchAndScopeControls(workspace, ports);
  wireListControls(workspace, ports);
  wirePanelControls(workspace, ports);
  wireWindowControls(workspace, ports);
}
