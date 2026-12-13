import { markPageEntryLoaded } from "../../../js/boot-mode.js";
import type { LeadClient } from "./client.ts";
import type { NonBoardTab } from "./hub-views.tsx";

const tabs = [
  ["categories", "Categories"],
  ["board", "Pipeline"],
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
  const bar = doc.createElement("nav");
  bar.className = "lead-management-tabs";
  bar.setAttribute("aria-label", "Lead pages");
  for (const [key, label] of tabs) {
    const query = new URLSearchParams({ tab: key });
    for (const name of ["mode", "actor"]) {
      const value = params.get(name);
      if (value !== null) query.set(name, value);
    }
    const link = doc.createElement("a");
    link.className = "v2-tab";
    link.href = `/leads?${query}`;
    if (key === active) link.setAttribute("aria-current", "page");
    link.textContent = label;
    bar.append(link);
  }
  bar.addEventListener("keydown", (event) => {
    const links = [...bar.querySelectorAll("a")];
    const index = links.findIndex((link) => link === doc.activeElement);
    if (index < 0) return;
    const target = new Map([
      ["ArrowLeft", (index + links.length - 1) % links.length],
      ["ArrowRight", (index + 1) % links.length],
      ["Home", 0],
      ["End", links.length - 1],
    ]).get(event.key);
    if (target === undefined) return;
    event.preventDefault();
    links[target]?.focus();
  });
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
