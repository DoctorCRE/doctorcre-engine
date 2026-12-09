import { dom } from "./dom.ts";

type ElementBuilder = ReturnType<typeof dom>["el"];

function line(el: ElementBuilder, short = false) {
  return el("span", { class: short ? "skeleton-line short" : "skeleton-line" });
}

export function boardPlaceholder(document: Document, view: string | null) {
  const { el, fragment } = dom(document);
  if (view === "list") {
    return el(
      "div",
      { class: "deal-list board-placeholder", "aria-hidden": "true" },
      Array.from({ length: 6 }, () => el("div", { class: "board-placeholder-row" }, line(el), line(el, true))),
    );
  }
  // A phone's phase strip arrives with the read, so its row is held here and the lanes stay put.
  return fragment(
    el("div", { class: "deals-phase-jump", "aria-hidden": "true" }),
    [3, 2, 2, 1, 1, 1, 1].map((cards) =>
      el(
        "div",
        { class: "kanban-column board-placeholder", "aria-hidden": "true" },
        el("h3", null, line(el, true)),
        Array.from({ length: cards }, () => el("div", { class: "board-placeholder-card" }, line(el), line(el, true))),
      ),
    ),
  );
}

export function dealPlaceholder(document: Document) {
  const { el, fragment } = dom(document);
  return fragment(
    el("p", { class: "sr-only", role: "status" }, "Updating…"),
    el(
      "div",
      { class: "deal-placeholder", "aria-hidden": "true" },
      Array.from({ length: 2 }, () =>
        el("section", { class: "panel-section" }, line(el, true), line(el), line(el), line(el), line(el, true)),
      ),
    ),
  );
}

export function directoryTilePlaceholder(document: Document, count: number) {
  const { el } = dom(document);
  return el(
    "ul",
    { class: "directory-tile-grid", "aria-hidden": "true" },
    Array.from({ length: count }, () =>
      el("li", null, el("span", { class: "directory-tile" }, line(el), line(el, true))),
    ),
  );
}

export const workspaceTabs = [
  { id: "overview", label: "Overview" },
  { id: "plan", label: "Plan" },
  { id: "activity", label: "Activity" },
  { id: "tours", label: "Tours" },
  { id: "documents", label: "Documents" },
  { id: "client-portal", label: "Client portal" },
] as const;
type WorkspaceTab = (typeof workspaceTabs)[number]["id"];

export function requestedDealTab(params: URLSearchParams): WorkspaceTab {
  const tab = params.get("tab");
  if (params.has("property") || tab === "tours") return "tours";
  if (params.has("document") || tab === "documents") return "documents";
  if (tab === "timeline" || tab === "correspondence") return "activity";
  if (tab === "client-view") return "client-portal";
  return tab === "plan" || tab === "activity" || tab === "client-portal" ? tab : "overview";
}

export function dealTabs(document: Document, selected: WorkspaceTab) {
  const { el } = dom(document);
  const isHidden = (id: WorkspaceTab) => id === "plan" || id === "client-portal";
  const active = isHidden(selected) ? "overview" : selected;
  return workspaceTabs.map(({ id, label }) =>
    el(
      "button",
      {
        class: "workspace-tab",
        type: "button",
        role: "tab",
        id: `tab-${id}`,
        "aria-controls": `workspace-${id}`,
        "aria-selected": id === active,
        tabindex: id === active ? 0 : -1,
        "data-workspace-tab": id,
        hidden: isHidden(id) ? "" : null,
      },
      label,
    ),
  );
}
