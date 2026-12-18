import { activeDestination } from "./navigation.ts";
import { TOUCH_LAYOUT } from "./touch-layout.ts";

const REFRESH_ICON =
  '<svg class="app-shell-icon app-refresh-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8m0-5v5h-5"/></svg>';

type SlotKey = "title" | "tabs" | "actions" | "sidebar" | "freshness" | "status";

const isSlotKey = (value: string | undefined): value is SlotKey =>
  value === "title" ||
  value === "tabs" ||
  value === "actions" ||
  value === "sidebar" ||
  value === "freshness" ||
  value === "status";

function hasMoveBefore(node: Element): node is Element & { moveBefore(child: Node, before: Node | null): void } {
  return "moveBefore" in node && typeof node.moveBefore === "function";
}

function isDisabledControl(element: Element): boolean {
  return "disabled" in element && element.disabled === true;
}

function createAppLayout(root: Document, title: string): HTMLDivElement {
  const layout = root.createElement("div");
  layout.id = "appLayout";
  layout.className = "app-layout";
  layout.innerHTML = `<div id="appSheet" class="app-layout-center">
    <div id="appTopbar" class="app-layout-topbar" role="region" aria-label="App controls"><h1 class="app-layout-title"></h1><div id="appActionsSlot"></div></div>
    <div class="app-layout-tabbar" role="region" aria-label="Page controls"><div id="appTabsSlot" class="app-layout-tabs" role="group"></div><div id="appToolsSlot" class="app-layout-tools"></div></div>
    <div id="appMainSlot" class="app-layout-main"></div>
    <footer id="appStatusLine" class="app-freshness v2-status-line"><button id="appSyncRefresh" class="v2-btn v2-btn--ghost" type="button" aria-label="Refresh workspace" hidden>${REFRESH_ICON}</button><div id="appFreshnessSlot"></div><div id="appStatusFacts"></div></footer>
  </div>`;
  const heading = layout.querySelector(".app-layout-title");
  if (heading) heading.textContent = title;
  layout.querySelector("#appTabsSlot")?.setAttribute("aria-label", `${title} views`);
  return layout;
}

const SKIP_BODY_SELECTOR =
  ".app-first-loading, .app-shell-account-menu, .skip, .toast, .receipt-dock, .record-backdrop, aside.record-panel, .room-toast";

function deferFocusedSearchMove(
  root: Document,
  win: Window & typeof globalThis,
  node: Element,
  main: HTMLElement,
): void {
  const searchQuery = root.getElementById("searchQuery");
  let composing = searchQuery?.dataset.composing === "true";
  const moveWhenReady = (event?: Event) => {
    const related = event && "relatedTarget" in event ? event.relatedTarget : null;
    const relatedNode = related instanceof win.Node ? related : null;
    if (composing || (relatedNode && node.contains(relatedNode)) || node.contains(root.activeElement)) return;
    node.removeEventListener("focusout", moveWhenReady);
    node.removeEventListener("compositionstart", startComposition);
    node.removeEventListener("compositionend", endComposition);
    main.append(node);
  };
  const startComposition = () => {
    composing = true;
  };
  const endComposition = () => {
    composing = false;
    moveWhenReady();
  };
  node.addEventListener("compositionstart", startComposition);
  node.addEventListener("compositionend", endComposition);
  node.addEventListener("focusout", moveWhenReady);
}

function moveBodyNodes(
  root: Document,
  win: Window & typeof globalThis,
  host: Element,
  layout: HTMLElement,
  main: HTMLElement,
  pathname: string,
): void {
  for (const node of [...root.body.children]) {
    if (
      node === host ||
      node === layout ||
      ["SCRIPT", "DIALOG"].includes(node.tagName) ||
      node.matches(SKIP_BODY_SELECTOR)
    ) {
      continue;
    }
    const searchQuery = root.getElementById("searchQuery");
    const focusedSearch =
      pathname === "/search" && Boolean(searchQuery && node.contains(searchQuery)) && node.contains(root.activeElement);
    if (focusedSearch && hasMoveBefore(main)) main.moveBefore(node, null);
    else if (focusedSearch) deferFocusedSearchMove(root, win, node, main);
    else main.append(node);
  }
}

function wireTabControls(
  root: Document,
  win: Window & typeof globalThis,
  tabs: HTMLElement,
  phone: MediaQueryList,
): void {
  const showSelectedTab = () => {
    const selected = tabs.querySelector('[aria-current="page"],[aria-selected="true"],[aria-pressed="true"]');
    if (!selected) return;
    const edge = selected.getBoundingClientRect();
    const viewport = tabs.getBoundingClientRect();
    if (edge.right > viewport.right) tabs.scrollLeft += edge.right - viewport.right;
    else if (edge.left < viewport.left) tabs.scrollLeft -= viewport.left - edge.left;
  };
  // eslint-disable-next-line no-restricted-syntax -- A single initial frame scrolls the selected tab into view; it performs no reads.
  win.requestAnimationFrame(showSelectedTab);
  phone.addEventListener("change", showSelectedTab);
  tabs.addEventListener("keydown", (event) => {
    const target = event.target instanceof win.Element ? event.target : null;
    if (
      event.defaultPrevented ||
      target?.closest('[role="tablist"]') ||
      !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
    ) {
      return;
    }
    const items = [...tabs.querySelectorAll<HTMLElement>("a,button")].filter(
      (n) => !isDisabledControl(n) && n.getClientRects().length > 0,
    );
    const active = root.activeElement instanceof win.HTMLElement ? root.activeElement : null;
    const i = active ? items.indexOf(active) : -1;
    if (i < 0) return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : (i + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  });
}

function wireRefreshControls(root: Document, layout: HTMLElement): void {
  const sourceRefresh = [...root.querySelectorAll<HTMLElement>("[data-layout-refresh]")];
  const refresh = layout.querySelector<HTMLButtonElement>("#appStatusLine > #appSyncRefresh");
  if (!refresh) return;
  if (sourceRefresh.length === 1) {
    const [original] = sourceRefresh;
    if (original) {
      refresh.replaceWith(original);
      original.classList.add("app-status-refresh");
    }
  } else if (sourceRefresh.length > 1) {
    refresh.hidden = false;
    refresh.onclick = () => {
      for (const control of sourceRefresh) control.click();
    };
  }
}

function assignLayoutSlots(root: Document, layout: HTMLElement, slots: Record<SlotKey, HTMLElement>): void {
  for (const node of [...root.querySelectorAll<HTMLElement>("[data-layout-slot]")]) {
    const slot = node.dataset.layoutSlot;
    if (!isSlotKey(slot)) continue;
    const target = slots[slot];
    if (slot === "title") {
      node.classList.add("app-layout-title");
      target.replaceWith(node);
      slots.title = node;
    } else {
      target.append(node);
    }
  }
  const toolsHeading = layout.querySelector<HTMLElement>("#appToolsSlot h1");
  if (toolsHeading && !root.querySelector('[data-layout-slot="title"]')) {
    toolsHeading.classList.add("app-layout-title");
    slots.title.replaceWith(toolsHeading);
    slots.title = toolsHeading;
  }
}

// Move the original nodes so page listeners, pending edits and reads keep their owners.
export function mountAppLayout(root: Document, host: Element, pathname: string): void {
  if (root.getElementById("appLayout")) return;
  const win = root.defaultView;
  if (!win) return;
  const current = activeDestination(pathname, win.location.search);
  const label = host.querySelector('[aria-current="page"][data-app-nav-item]')?.getAttribute("aria-label");
  const title = (current === "/reports" ? "Reports" : label) ?? (root.title.split("·")[0] ?? "").trim();
  const layout = createAppLayout(root, title);
  host.after(layout);
  const skip = root.querySelector(".skip");
  if (skip) root.body.prepend(skip);
  const main = layout.querySelector<HTMLElement>("#appMainSlot");
  const titleSlot = layout.querySelector<HTMLElement>(".app-layout-title");
  const tabsSlot = layout.querySelector<HTMLElement>("#appTabsSlot");
  const actionsSlot = layout.querySelector<HTMLElement>("#appActionsSlot");
  const toolsSlot = layout.querySelector<HTMLElement>("#appToolsSlot");
  const freshnessSlot = layout.querySelector<HTMLElement>("#appFreshnessSlot");
  const statusSlot = layout.querySelector<HTMLElement>("#appStatusFacts");
  if (!main || !titleSlot || !tabsSlot || !actionsSlot || !toolsSlot || !freshnessSlot || !statusSlot) return;
  for (const node of root.querySelectorAll(".record-backdrop, aside.record-panel, .room-toast")) {
    root.body.append(node);
  }
  const slots: Record<SlotKey, HTMLElement> = {
    title: titleSlot,
    tabs: tabsSlot,
    actions: actionsSlot,
    sidebar: toolsSlot,
    freshness: freshnessSlot,
    status: statusSlot,
  };
  assignLayoutSlots(root, layout, slots);
  moveBodyNodes(root, win, host, layout, main, pathname);
  root.body.classList.add("has-app-layout");
  const phone = win.matchMedia(TOUCH_LAYOUT);
  const phoneTabs = [...slots.title.querySelectorAll('[data-phone-slot="tabs"]')];
  const placeTabs = () => {
    const target = phone.matches && !slots.title.querySelector("h1.repeats-page") ? slots.tabs : slots.title;
    for (const node of phoneTabs) if (node.parentNode !== target) target.prepend(node);
  };
  placeTabs();
  phone.addEventListener("change", placeTabs);
  if (phoneTabs.length) {
    new win.MutationObserver(placeTabs).observe(slots.title, { attributeFilter: ["class"], subtree: true });
  }
  // Page tab controllers retain selection and lazy reads. Give groups without
  // their own roving focus the same left/right keyboard affordance.
  wireTabControls(root, win, tabsSlot, phone);
  wireRefreshControls(root, layout);
  const pageMoves = main.querySelector('[data-layout-slot="moves"]');
  if (pageMoves) root.addEventListener("doctorcre:open-today", () => pageMoves.scrollIntoView({ block: "start" }));
}
