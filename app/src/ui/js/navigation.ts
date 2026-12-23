import {
  accountMenuPages,
  actionLinkRoute,
  type NavigationItem,
  navigationGroups,
  navigationItems,
  phoneMorePages,
  recordDestinationIcons,
  routeKey,
  sectionForRoute,
  switcherUtilityPages,
} from "./routes.ts";
import { RAIL_LAYOUT, TOUCH_LAYOUT } from "./touch-layout.ts";

export type { NavigationItem };
export { navigationItems };

export type DomChild = Node | string | number | boolean | null | undefined | readonly DomChild[];
type Attributes = Record<string, string | number | boolean | null | undefined> | null | undefined;
type RenderChild<TNode> = TNode | string | number | boolean | null | undefined | readonly RenderChild<TNode>[];
type MarkupChild = RenderChild<string>;

type RenderApi<TNode> = {
  el(tag: string, attributes?: Attributes, ...children: RenderChild<TNode>[]): TNode;
  svg(tag: string, attributes?: Attributes, ...children: RenderChild<TNode>[]): TNode;
  text?: (value: string) => string;
};

const sidebarPreferenceKey = "doctorcre:sidebar-mode";

const isDomNode = (value: DomChild): value is Node =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function pushDomChildren(nodes: (Node | string)[], items: readonly DomChild[]): void {
  for (const child of items) {
    if (Array.isArray(child)) {
      pushDomChildren(nodes, child);
      continue;
    }
    if (child == null || child === false || child === "") continue;
    const last = nodes.length - 1;
    if (isDomNode(child)) {
      nodes.push(child);
    } else if (typeof nodes[last] === "string") {
      nodes[last] += String(child);
    } else {
      nodes.push(String(child));
    }
  }
}

export function domChildren(...children: DomChild[]): (Node | string)[] {
  const nodes: (Node | string)[] = [];
  pushDomChildren(nodes, children);
  return nodes;
}

export function domElements(doc?: Document | null): {
  el(tag: string, attributes?: Attributes, ...children: DomChild[]): HTMLElement;
  svg(tag: string, attributes?: Attributes, ...children: DomChild[]): SVGElement;
} {
  function applyAttributes(node: Element, attributes: Attributes, children: DomChild[]): void {
    for (const [name, value] of Object.entries(attributes ?? {})) {
      if (value != null) node.setAttribute(name, String(value));
    }
    node.append(...domChildren(children));
  }
  return {
    el(tag, attrs, ...children) {
      const owner = doc ?? document;
      const node = owner.createElement(tag);
      applyAttributes(node, attrs, children);
      return node;
    },
    svg(tag, attrs, ...children) {
      const owner = doc ?? document;
      const node = owner.createElementNS("http://www.w3.org/2000/svg", tag);
      applyAttributes(node, attrs, children);
      return node;
    },
  };
}

const paintedChildren = new WeakMap<Element, Node>();

export function paintChangedChildren(host: Element, children: DomChild): boolean {
  const fragment = host.ownerDocument.createDocumentFragment();
  fragment.append(...domChildren(children));
  if (fragment.isEqualNode(paintedChildren.get(host) ?? null)) return false;
  paintedChildren.set(host, fragment.cloneNode(true));
  host.replaceChildren(fragment);
  return true;
}

export function activeDestination(pathname: string, search = ""): string {
  if (pathname === "/" && new URLSearchParams(search).get("view") === "charts") return "/reports";
  return sectionForRoute[routeKey(actionLinkRoute(pathname))] || pathname;
}

const destinationIcons: Readonly<Record<string, string>> = {
  ...recordDestinationIcons,
  "/": "M3 10.5 12 3l9 7.5M5 9v11h5v-6h4v6h5V9",
  "/calendar": "M3 4.5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM8 1.5v2.5m8-2.5v2.5M3 7.5h18",
  "/invoices": "M5 3h14v18l-3-2-4 2-4-2-3 2zM9 8h6m-6 4h6m-6 4h3",
  "/leases": "M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h6",
  "/marketing": "M3 11l18-5v12L3 14v-3zM11.6 16.8a3 3 0 1 1-5.8-1.6",
  "/territory-radar":
    "M4 22h16a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16a2 2 0 0 1-2 2zm0 0a2 2 0 0 1-2-2v-9c0-1.1.9-2 2-2h2M18 14h-8M15 18h-5M10 6h8v4h-8z",
  "/doc-chats": "M12 3l2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3z",
  "/knowledge": "M12 5v15M3 4h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5v15h-5a4 4 0 0 0-4 2 4 4 0 0 0-4-2H3z",
  "/reports": "M3 3v18h18M18 17V9M13 17V5M8 17v-3",
  "/settings":
    "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  "/status":
    "M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2",
};

// Rounded typographic paths for live calendar days so single and double digits read cleanly at 16px.
const calendarSingleDigits: readonly string[] = [
  "M12 10.2c-1.8 0-2.8 1.5-2.8 4.5s1 4.5 2.8 4.5 2.8-1.5 2.8-4.5-1-4.5-2.8-4.5z",
  "M10.4 11.7l1.8-1.5v9m-1.8 0h3.6",
  "M9.5 12c0-1.1 1-1.8 2.5-1.8s2.5.7 2.5 1.9c0 1.4-1.2 2.4-5 5.4v1.7h5.2",
  "M9.6 11.4c.5-.8 1.3-1.2 2.4-1.2 1.5 0 2.5.8 2.5 2 0 1.1-.8 1.9-2.1 2.1 1.5.2 2.4 1.1 2.4 2.4 0 1.5-1.1 2.5-2.9 2.5-1.1 0-2-.4-2.5-1.2",
  "M13.6 19.2v-9l-4.2 6h5.4",
  "M14.5 10.2H10l-.4 4c.6-.4 1.3-.6 2.1-.6 1.8 0 3 1.1 3 2.8s-1.2 2.8-2.9 2.8c-1.1 0-2-.4-2.5-1.1",
  "M14.3 11.2c-.5-.6-1.2-1-2.1-1-1.8 0-2.9 1.6-2.9 4.5 0 2.8 1.1 4.5 2.9 4.5 1.6 0 2.7-1.1 2.7-2.6 0-1.6-1-2.6-2.6-2.6-1.2 0-2.1.6-2.7 1.6",
  "M9.4 10.2h5.4l-3.3 9",
  "M12 14.4c-1.75 0-2.65-.85-2.65-2.1s.9-2.1 2.65-2.1 2.65.85 2.65 2.1-.9 2.1-2.65 2.1zm0 0c-2 0-3 1-3 2.45s1 2.45 3 2.45 3-1 3-2.45-1-2.45-3-2.45z",
  "M9.7 18.2c.5.6 1.2 1 2.1 1 1.8 0 2.9-1.6 2.9-4.5 0-2.8-1.1-4.5-2.9-4.5-1.6 0-2.7 1.1-2.7 2.6 0 1.6 1 2.6 2.6 2.6 1.2 0 2.1-.6 2.7-1.6",
];

function calendarDoubleDigit(digit: number, x: number): string {
  const paths = [
    `M${x} 10.8c-1.3 0-2 1.3-2 3.9s.7 3.9 2 3.9 2-1.3 2-3.9-.7-3.9-2-3.9z`,
    `M${x - 1.1} 12l1.2-1.2v7.8m-1.2 0h2.4`,
    `M${x - 1.8} 12.2c0-.9.7-1.4 1.8-1.4s1.8.6 1.8 1.6c0 1.2-.9 2-3.6 4.7v1.5h3.8`,
    `M${x - 1.8} 11.7c.4-.6 1-.9 1.8-.9 1.1 0 1.8.6 1.8 1.6 0 .9-.6 1.5-1.5 1.7 1.1.2 1.7.9 1.7 2 0 1.2-.8 2.1-2.1 2.1-.8 0-1.5-.3-1.9-.9`,
    `M${x + 1.1} 18.6v-7.8l-3 5.2h3.9`,
    `M${x + 1.8} 10.8h-3.2l-.3 3.4c.5-.3 1-.5 1.6-.5 1.3 0 2.1.9 2.1 2.4s-.9 2.5-2.1 2.5c-.8 0-1.5-.3-1.8-.9`,
    `M${x + 1.6} 11.6c-.4-.5-.9-.8-1.5-.8-1.3 0-2.1 1.3-2.1 3.9s.8 3.9 2.1 3.9c1.2 0 2-.9 2-2.2 0-1.4-.7-2.2-1.9-2.2-.9 0-1.5.5-1.9 1.3`,
    `M${x - 1.9} 10.8h3.8l-2.3 7.8`,
    `M${x} 14.4c-1.25 0-1.9-.7-1.9-1.8s.65-1.8 1.9-1.8 1.9.7 1.9 1.8-.65 1.8-1.9 1.8zm0 0c-1.45 0-2.15.85-2.15 2.1s.7 2.1 2.15 2.1 2.15-.85 2.15-2.1-.7-2.1-2.15-2.1z`,
    `M${x - 1.6} 17.8c.4.5.9.8 1.5.8 1.3 0 2.1-1.3 2.1-3.9s-.8-3.9-2.1-3.9c-1.2 0-2 .9-2 2.2 0 1.4.7 2.2 1.9 2.2.9 0 1.5-.5 1.9-1.3`,
  ];
  return paths[digit] ?? "";
}

function icon<TNode>(
  svg: RenderApi<TNode>["svg"],
  path: string | undefined,
  content: RenderChild<TNode> = null,
): TNode {
  return svg(
    "svg",
    { class: "app-shell-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
    svg("path", { d: path }),
    content,
  );
}

const phoneDestinations = new Set(["/", "/deals", "/leads", "/doc-chats"]);
const phoneOrder = ["/", "/deals", "/leads", "/doc-chats"] as const;
const sidebarCloseIcon = "M3 4h18v16H3zM8 4v16m8.5-11.5-3.5 3.5 3.5 3.5";
const sidebarOpenIcon = "M3 4h18v16H3zM8 4v16m5-11.5 3.5 3.5-3.5 3.5";
const closeIcon = "m6 6 12 12M18 6 6 18";
// Lucide circle-help, mic and log-out, one path each, for the account menu's icon column.
const accountIcons = {
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0zM9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01",
  recorder: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3",
  signOut: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
};

function link<TNode>(
  { el, svg, text = String }: RenderApi<TNode>,
  { label, href }: NavigationItem,
  current: string,
  surface: "desktop" | "phone" | "more",
): TNode {
  const calendarDay: RenderChild<TNode> =
    href === "/calendar" ? svg("path", { class: "app-shell-calendar-day", "data-calendar-day": "", d: "" }) : null;
  return el(
    "a",
    {
      class: surface === "phone" ? "app-phone-tab v2-phone-tab" : "app-shell-nav-row",
      "data-app-nav-item": surface === "more" ? null : "",
      "aria-label": label,
      title: label,
      href,
      id: href === "/doc-chats" && surface === "desktop" ? "askDocLink" : null,
      "aria-current": href === current ? "page" : null,
    },
    el("span", { class: "app-shell-nav-mark" }, icon(svg, destinationIcons[href], calendarDay)),
    el("span", { class: "app-shell-nav-label" }, text(label)),
  );
}

function groupedNavigation<TNode>(
  api: RenderApi<TNode>,
  current: string,
  surface: "desktop" | "phone" | "more",
  items: readonly NavigationItem[],
): RenderChild<TNode>[] {
  const { el } = api;
  const groups =
    surface === "more"
      ? navigationGroups.map((group) =>
          group.label === "Practice" ? { ...group, items: [...group.items, ...phoneMorePages] } : group,
        )
      : navigationGroups;
  const allowed = surface === "more" ? [...items, ...phoneMorePages] : items;
  return groups.map(({ label, items: group }) => {
    const visible = group.filter((item) => allowed.some(({ href }) => href === item.href));
    return visible.length
      ? el(
          "section",
          { class: "app-shell-nav-group", "aria-label": label || "Everyday" },
          label ? el("h2", { class: "app-shell-nav-group-label" }, label) : null,
          visible.map((item) => link(api, item, current, surface)),
        )
      : null;
  });
}

function appShell<TNode>(
  api: RenderApi<TNode>,
  pathname: string,
  search: string,
  items: readonly NavigationItem[],
): TNode[] {
  const { el, svg, text = String } = api;
  const current = activeDestination(pathname, search);
  const primaryPage = items.find(({ href }) => href === current);
  const moreCurrent =
    (primaryPage !== undefined && !phoneDestinations.has(current)) ||
    phoneMorePages.some(({ href }) => href === current);
  const title = primaryPage?.label ?? switcherUtilityPages.find(({ href }) => href === current)?.label ?? "DoctorCRE";
  const shellButton = (label: string, path: string, attributes: Record<string, string | null> = {}) =>
    el(
      "button",
      {
        class: "v2-btn v2-btn--quiet v2-btn--icon",
        type: "button",
        "aria-label": label,
        title: label,
        ...attributes,
      },
      icon(svg, path),
    );
  const menuButton = (label: RenderChild<TNode>, path: string, attributes: Record<string, string | null> = {}) =>
    el(
      "button",
      {
        class: "v2-menu-item app-shell-control",
        type: "button",
        ...attributes,
      },
      icon(svg, path),
      label,
    );
  const phoneLinks = phoneOrder
    .map((href) => items.find((item) => item.href === href))
    .filter((item): item is NavigationItem => item !== undefined)
    .map((item) => link(api, item, current, "phone"));

  return [
    el(
      "header",
      { class: "app-shell-header", "aria-label": "Workspace rail" },
      el(
        "div",
        { class: "app-shell-brand-row" },
        el(
          "a",
          { class: "app-shell-brand", href: "/", "aria-label": "DoctorCRE Home" },
          svg(
            "svg",
            { viewBox: "0 0 42 42", "aria-hidden": "true" },
            svg("path", { class: "app-shell-flow", d: "M7 21h9l6-9h9M16 21l6 9h9" }),
            (
              [
                [7, 21],
                [22, 12],
                [31, 12],
                [22, 30],
                [31, 30],
              ] as const
            ).map(([cx, cy]) => svg("circle", { cx, cy, r: 3 })),
          ),
          el("span", { class: "app-shell-brand-name" }, "DoctorCRE"),
        ),
        shellButton("Toggle sidebar", sidebarCloseIcon, {
          id: "appShellCollapse",
          "aria-controls": "appShellNavigation",
          "aria-keyshortcuts": "Meta+Backslash Control+Backslash",
        }),
      ),
      el("div", { class: "app-shell-phone-title", "aria-hidden": "true" }, text(title)),
      el(
        "div",
        { class: "app-shell-tools" },
        el(
          "a",
          {
            class: "app-shell-search v2-btn v2-btn--quiet",
            href: "/search",
            "aria-label": "Search",
            title: "Search",
            "aria-current": pathname === "/search" ? "page" : null,
          },
          icon(svg, "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm-1.5 4.5L21 21"),
          el("span", { class: "app-shell-search-label" }, "Search"),
          el(
            "kbd",
            { "aria-hidden": "true" },
            icon(svg, "M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"),
            "K",
          ),
        ),
        shellButton("Quick add", "M12 5v14m-7-7h14", { "data-shell-add-placeholder": "" }),
      ),
      el(
        "nav",
        { class: "app-shell-navigation", id: "appShellNavigation", "aria-label": "Primary navigation" },
        groupedNavigation(api, current, "desktop", items),
      ),
      el(
        "div",
        { class: "app-shell-account" },
        el(
          "button",
          {
            class: "app-shell-avatar v2-btn v2-btn--quiet",
            id: "selfAvatar",
            type: "button",
            "aria-label": "Account and settings",
            "aria-expanded": "false",
            "aria-controls": "accountMenu",
          },
          el("span", { class: "v2-avatar", id: "selfAvatarInitial", "aria-hidden": "true", "data-initial": "…" }),
          el("span", { class: "app-shell-account-name", id: "selfAvatarName" }, "Account"),
          icon(svg, "m6 15 6-6 6 6"),
        ),
      ),
    ),
    el(
      "nav",
      { class: "app-phone-navigation", "aria-label": "Phone navigation" },
      phoneLinks,
      el(
        "button",
        {
          type: "button",
          class: "app-phone-tab v2-phone-tab",
          id: "appPhoneMore",
          "aria-expanded": "false",
          "aria-controls": "appPhoneMoreSheet",
          "aria-haspopup": "dialog",
          "aria-current": moreCurrent ? "page" : null,
        },
        // Filled dots carry the same optical weight as the 1.5px outline icons beside them.
        el(
          "span",
          { class: "app-shell-nav-mark" },
          svg(
            "svg",
            { class: "app-shell-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
            [5, 12, 19].map((cx) => svg("circle", { cx, cy: 12, r: 1.75, fill: "currentColor", stroke: "none" })),
          ),
        ),
        el("span", { class: "app-shell-nav-label" }, "More"),
      ),
    ),
    el(
      "dialog",
      { id: "appPhoneMoreSheet", class: "v2-sheet app-phone-more", "aria-label": "More destinations" },
      el(
        "header",
        { class: "v2-pane-band" },
        el("h2", null, "More"),
        shellButton("Close", closeIcon, { "data-close-more": "" }),
      ),
      el(
        "nav",
        { class: "v2-pane-body", "aria-label": "All destinations" },
        groupedNavigation(api, current, "more", items),
      ),
    ),
    el(
      "div",
      { class: "app-shell-account-menu v2-popover", id: "accountMenu", hidden: "" },
      el("strong", { id: "accountWorkspace" }, "Workspace"),
      el(
        "div",
        { class: "app-shell-account-group", role: "group", "aria-label": "Account" },
        menuButton("Theme", "M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5z", {
          "data-pref": "theme",
          "data-on": "dark",
          "data-off": "light",
          "aria-pressed": "true",
        }),
        menuButton("Color assist", "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 3v18m0-13a4 4 0 0 1 0 8", {
          id: "colorAssistButton",
          "aria-pressed": "false",
        }),
        el(
          "button",
          { class: "v2-menu-item", type: "button", id: "accountHelp", "aria-haspopup": "dialog" },
          icon(svg, accountIcons.help),
          "How DoctorCRE works",
        ),
        accountMenuPages.map(({ href, label }) =>
          el(
            "a",
            { class: "v2-menu-item", href, "aria-current": href === current ? "page" : null },
            icon(svg, destinationIcons[href]),
            text(label),
          ),
        ),
      ),
      el(
        "div",
        { class: "app-shell-call-availability" },
        menuButton(
          ["Call recorder", el("span", { class: "app-shell-recorder-status" }, "Connected")],
          accountIcons.recorder,
          {
            id: "callModeButton",
            "aria-label": "Call mode",
            "aria-haspopup": "dialog",
            hidden: "",
          },
        ),
        el(
          "button",
          {
            class: "v2-menu-item",
            type: "button",
            id: "callModeRetry",
            "aria-label": "Check call recorder status",
            "aria-describedby": "callModeAvailability",
          },
          icon(svg, accountIcons.recorder),
          "Call recorder",
          el(
            "span",
            { class: "app-shell-recorder-status", id: "callModeAvailability", role: "status" },
            "Not connected",
          ),
        ),
      ),
      el(
        "div",
        {
          id: "accountWorkspaceControls",
          class: "app-shell-workspace-group",
          role: "group",
          "aria-label": "Coverage",
        },
        el("h3", null, "Coverage"),
      ),
      el(
        "button",
        { class: "v2-menu-item", type: "button", id: "accountSignOut" },
        icon(svg, accountIcons.signOut),
        "Sign out",
      ),
      el("p", { id: "accountStatus", role: "status" }),
    ),
  ];
}

// The Worker uses this renderer for first paint, before there is a browser document.
const HTML_ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const escapeMarkup = (value: unknown): string =>
  String(value).replace(/[&<>"']/g, (char) => HTML_ENTITIES[char] ?? char);

function flattenMarkup(items: readonly MarkupChild[], out: string[]): void {
  for (const value of items) {
    if (Array.isArray(value)) {
      flattenMarkup(value, out);
      continue;
    }
    if (value != null && value !== false) out.push(String(value));
  }
}

function markupElement(tag: string, attributes?: Attributes, ...children: MarkupChild[]): string {
  const attrs = Object.entries(attributes ?? {})
    .filter(([, value]) => value != null)
    .map(([name, value]) => (value === "" ? ` ${name}` : ` ${name}="${escapeMarkup(value)}"`))
    .join("");
  const inner: string[] = [];
  flattenMarkup(children, inner);
  return `<${tag}${attrs}>${inner.join("")}</${tag}>`;
}

export function appShellMarkup(
  pathname: string,
  search = "",
  items: readonly NavigationItem[] = navigationItems,
): string {
  return appShell<string>({ el: markupElement, svg: markupElement, text: escapeMarkup }, pathname, search, items).join(
    "",
  );
}

function errorName(error: unknown): unknown {
  return typeof error === "object" && error !== null && "name" in error ? error.name : undefined;
}

export function mountNavigation(
  root: Document = document,
  pathname: string = root.defaultView?.location.pathname || "/",
): HTMLElement | undefined {
  const host = root.getElementById("appShell");
  const win = root.defaultView;
  if (!host || !win) return;
  if (!root.documentElement.hasAttribute("data-first-paint") || !host.firstElementChild) {
    host.replaceChildren(...appShell<Node>(domElements(root), pathname, win.location.search, navigationItems));
  }
  const today = String(new Date().getDate());
  const digits =
    today.length === 1
      ? (calendarSingleDigits[Number(today)] ?? "")
      : [...today].map((digit, index) => calendarDoubleDigit(Number(digit), index === 0 ? 8.4 : 15.6)).join(" ");
  host.querySelectorAll("[data-calendar-day]").forEach((day) => {
    day.setAttribute("data-calendar-day", today);
    day.setAttribute("d", digits);
  });
  const html = root.documentElement;
  const collapse = root.getElementById("appShellCollapse");
  const fallbackMedia = { matches: false, addEventListener() {} };
  const rail = win.matchMedia?.(RAIL_LAYOUT) ?? fallbackMedia;
  const phone = win.matchMedia?.(TOUCH_LAYOUT) ?? fallbackMedia;
  const expanded = () => (html.dataset.sidebarMode ? html.dataset.sidebarMode === "expanded" : !rail.matches);
  const paint = () => {
    if (!collapse) return;
    const isExpanded = expanded();
    const label = isExpanded ? "Collapse sidebar" : "Expand sidebar";
    collapse.setAttribute("aria-expanded", String(isExpanded));
    collapse.setAttribute("aria-label", label);
    collapse.title = label;
    collapse.querySelector("path")?.setAttribute("d", isExpanded ? sidebarCloseIcon : sidebarOpenIcon);
  };
  const toggle = () => {
    html.dataset.sidebarMode = expanded() ? "rail" : "expanded";
    try {
      win.localStorage.setItem(sidebarPreferenceKey, html.dataset.sidebarMode);
    } catch (error) {
      console.warn("Could not save sidebar preference", { name: errorName(error) });
    }
    paint();
  };
  collapse?.addEventListener("click", toggle);
  rail.addEventListener("change", paint);
  // The walkthrough follows a visible destination as the phone navigation takes over.
  const sidebarLinks = [...host.querySelectorAll<HTMLElement>("#appShellNavigation [data-app-nav-item]")];
  const phoneLinks = [...host.querySelectorAll<HTMLElement>(".app-phone-navigation [data-app-nav-item]")];
  const sidebarDoc = sidebarLinks.find((item) => item.getAttribute("href") === "/doc-chats");
  const phoneDoc = phoneLinks.find((item) => item.getAttribute("href") === "/doc-chats");
  const paintDestinations = () => {
    sidebarDoc?.removeAttribute("id");
    phoneDoc?.removeAttribute("id");
    (phone.matches ? phoneDoc : sidebarDoc)?.setAttribute("id", "askDocLink");
    for (const item of sidebarLinks) item.hidden = phone.matches;
    for (const item of phoneLinks) item.hidden = !phone.matches;
  };
  phone.addEventListener("change", paintDestinations);
  paintDestinations();
  root.addEventListener("keydown", (event) => {
    if (
      !phone.matches &&
      (event.metaKey || event.ctrlKey) &&
      event.code === "Backslash" &&
      !event.altKey &&
      !event.shiftKey &&
      !event.repeat
    ) {
      event.preventDefault();
      toggle();
    }
  });
  paint();
  const more = root.getElementById("appPhoneMore");
  const sheet = root.getElementById("appPhoneMoreSheet");
  const dialog = sheet && sheet.tagName === "DIALOG" && "showModal" in sheet && "close" in sheet ? sheet : null;
  const closeDialog = () => {
    if (dialog && typeof dialog.close === "function") dialog.close();
  };
  more?.addEventListener("click", () => {
    if (dialog && typeof dialog.showModal === "function") dialog.showModal();
    more.setAttribute("aria-expanded", "true");
  });
  dialog?.querySelector("[data-close-more]")?.addEventListener("click", closeDialog);
  dialog?.addEventListener("close", () => more?.setAttribute("aria-expanded", "false"));
  phone.addEventListener("change", () => {
    if (!phone.matches) closeDialog();
  });
  return host;
}
