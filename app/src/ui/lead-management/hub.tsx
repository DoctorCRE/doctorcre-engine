import { markPageEntryLoaded } from "../../../js/boot-mode.js";
import type { LeadClient } from "./client.ts";
import type { NonBoardTab } from "./hub-views.tsx";

const tabs = [
  ["categories", "Categories"],
  ["board", "Board"],
  ["campaigns", "Campaigns"],
  ["sops", "SOPs"],
  ["sources", "Sources"],
] as const;

type Tab = (typeof tabs)[number][0];

function parseTab(value: string | null): Tab {
  return tabs.find(([key]) => key === value)?.[0] ?? "board";
}

function renderTabs(tabsHost: HTMLElement, active: Tab, params: URLSearchParams) {
  const doc = tabsHost.ownerDocument;
  const bar = doc.createElement("div");
  bar.className = "v2-segmented lead-management-tabs";
  for (const [key, label] of tabs) {
    const query = new URLSearchParams({ tab: key });
    for (const name of ["mode", "actor"]) {
      const value = params.get(name);
      if (value !== null) query.set(name, value);
    }
    const link = doc.createElement("a");
    link.className = key === active ? "v2-segment is-selected" : "v2-segment";
    link.href = `/leads?${query}`;
    if (key === active) link.setAttribute("aria-current", "page");
    link.textContent = label;
    bar.append(link);
  }
  tabsHost.replaceChildren(bar);
}

export function mountLeadHub({
  host,
  tabsHost,
  location,
  client,
}: {
  host: HTMLElement;
  tabsHost: HTMLElement;
  location: Location;
  client?: LeadClient;
}) {
  const params = new URLSearchParams(location.search);
  const tab = parseTab(params.get("tab"));
  const mode = params.get("mode") ?? "";

  renderTabs(tabsHost, tab, params);
  if (tab === "board") return () => tabsHost.replaceChildren();

  const doc = host.ownerDocument;
  // Shell slots can already have moved. Remove Board nodes before its entry looks for leadBoard.
  for (const node of doc.querySelectorAll("[data-leads-board]")) node.remove();
  doc.body.classList.remove("leads-body");
  const skip = doc.querySelector<HTMLAnchorElement>("a.skip");
  if (skip) {
    skip.href = "#leadManagement";
    skip.textContent = "Skip to lead management";
  }
  host.hidden = false;

  let disposed = false;
  let unmountView: (() => void) | undefined;
  const viewTab: NonBoardTab = tab;
  void import("./hub-views.tsx").then(({ mountHubView }) => {
    if (disposed) return;
    unmountView = mountHubView({ host, tab: viewTab, params, mode, location, client });
  });

  return () => {
    disposed = true;
    unmountView?.();
    tabsHost.replaceChildren();
  };
}

const host = typeof document === "undefined" ? null : document.getElementById("leadManagement");
const tabsHost = typeof document === "undefined" ? null : document.getElementById("leadManagementTabs");
if (host && tabsHost) {
  markPageEntryLoaded();
  mountLeadHub({ host, tabsHost, location });
}
