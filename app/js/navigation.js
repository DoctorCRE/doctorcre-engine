import { navigationGroups, navigationItems, sectionForRoute, routeKey, actionLinkRoute } from "./routes.js";
import { RAIL_LAYOUT, TOUCH_LAYOUT } from "./touch-layout.js";
export { navigationItems };

const sidebarPreferenceKey = "doctorcre:sidebar-mode";

export function domChildren(...children) {
  const nodes = [];
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false || child === "") continue;
    const last = nodes.length - 1;
    if (typeof child === "object") nodes.push(child);
    else if (typeof nodes[last] === "string") nodes[last] += child;
    else nodes.push(String(child));
  }
  return nodes;
}

export function domElements(doc) {
  function make(namespace, tag, attributes, children) {
    const owner = doc ?? document;
    const node = namespace ? owner.createElementNS(namespace, tag) : owner.createElement(tag);
    for (const [name, value] of Object.entries(attributes ?? {})) {
      if (value != null) node.setAttribute(name, String(value));
    }
    node.append(...domChildren(children));
    return node;
  }
  return {
    el: (tag, attrs, ...children) => make(null, tag, attrs, children),
    svg: (tag, attrs, ...children) => make("http://www.w3.org/2000/svg", tag, attrs, children),
  };
}

const paintedChildren = new WeakMap();

export function paintChangedChildren(host, children) {
  const fragment = host.ownerDocument.createDocumentFragment();
  fragment.append(...domChildren(children));
  if (fragment.isEqualNode(paintedChildren.get(host) ?? null)) return false;
  paintedChildren.set(host, fragment.cloneNode(true));
  host.replaceChildren(fragment);
  return true;
}

export function activeDestination(pathname, search = "") {
  if (pathname === "/" && new URLSearchParams(search).get("view") === "charts") return "/reports";
  return sectionForRoute[routeKey(actionLinkRoute(pathname))] || pathname;
}

const destinationIcons = {
  "/": "M3 10.5 12 3l9 7.5M5 9v11h5v-6h4v6h5V9",
  "/deals": "M3 5h18v14H3zM9 5v14m6-14v14",
  "/leads": "M15 20H3v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4zM13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM17 9h5m-2.5-2.5v5",
  "/vendors": "M3 10h18l-2-6H5zM5 10v10h14V10M10 20v-6h4v6",
  "/clients": "M5 3h13v18H5zM3 7h4m-4 5h4m-4 5h4m3 0a2 2 0 0 1 2-2h1a2 2 0 0 1 2 2m-1-7a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z",
  "/calendar": "M4 6h16v15H4zM8 3v5m8-5v5M4 10h16",
  "/relationships": "M10 13a4 4 0 0 0 6 1l4-4a4 4 0 0 0-6-6l-2 2m2 5a4 4 0 0 0-6-1l-4 4a4 4 0 0 0 6 6l2-2",
  "/invoices": "M5 3h14v18l-3-2-4 2-4-2-3 2zM9 8h6m-6 4h6m-6 4h3",
  "/leases": "M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h6",
  "/marketing": "M3 10h4l8-4v12l-8-4H3zM7 14l2 6h3l-1.5-4.25M19 9l2-1m-2 4h2m-2 3 2 1",
  "/doc-chats": "M12 3l2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3z",
  "/knowledge": "M12 5v15M3 4h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5v15h-5a4 4 0 0 0-4 2 4 4 0 0 0-4-2H3z",
  "/reports": "M4 4v16h16M8 16v-3m5 3V9m5 7V6",
  "/territory-radar": "M12 12l7-7M21 12a9 9 0 1 1-9-9m5 9a5 5 0 1 1-5-5m0 5h.01",
  "/updates": "M18 8a6 6 0 0 0-12 0c0 6-1 7-3 9h18c-2-2-3-3-3-9m-8 12a2 2 0 0 0 4 0",
};

const calendarDigits = [
  "m0 0h3v5h-3z", "m0 1 1.5-1v5m-1.5 0h3", "m0 0h3v2.5h-3v2.5h3",
  "m0 0h3v5h-3m0-2.5h3", "m0 0v2.5h3m0-2.5v5", "m3 0h-3v2.5h3v2.5h-3",
  "m3 0h-3v5h3v-2.5h-3", "m0 0h3l-2 5", "m0 0h3v5h-3z m0 2.5h3",
  "m3 2.5h-3v-2.5h3v5h-3",
];

function icon(svg, path, content = null) {
  return svg("svg", { class: "app-shell-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
    svg("path", { d: path }),
    content,
  );
}

const phoneDestinations = new Set(["/", "/deals", "/leads", "/doc-chats"]);
const phoneOrder = ["/", "/deals", "/leads", "/doc-chats"];
const phoneIcon = "M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z";
const closeIcon = "m6 6 12 12M18 6 6 18";
// Lucide user, circle-help, settings, activity, mic and log-out, one path each, for the account menu's icon column.
const accountIcons = {
  profile: "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0zM9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01",
  settings: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  status: "M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2",
  recorder: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3zM19 10v2a7 7 0 0 1-14 0v-2M12 19v3",
  signOut: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
};

function link({ el, svg, text = String }, { label, href }, current, surface) {
  const badge = surface === "desktop" && href === "/updates"
    ? el("span", { class: "nav-badge v2-count v2-count--unread", id: "navUnreadBadge", hidden: "" }) : null;
  const calendarDay = href === "/calendar" ? svg("path", { class: "app-shell-calendar-day", "data-calendar-day": "", d: "" }) : null;
  return el("a", {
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
  badge);
}

function groupedNavigation(api, current, surface, items) {
  const { el } = api;
  return navigationGroups.map(({ label, items: group }) => {
    const visible = group.filter(item => items.some(({ href }) => href === item.href));
    return visible.length ? el("section", { class: "app-shell-nav-group", "aria-label": label || "Everyday" },
      label && el("h2", { class: "app-shell-nav-group-label" }, label),
      visible.map(item => link(api, item, current, surface))) : null;
  });
}

function appShell(api, pathname, search, items) {
  const { el, svg, text = String } = api;
  const current = activeDestination(pathname, search);
  const title = items.find(item => item.href === current)?.label ?? (pathname === "/settings" ? "Settings" : pathname === "/search" ? "Search" : "DoctorCRE");
  const shellButton = (label, path, attributes = {}) => el("button", {
    class: "v2-btn v2-btn--quiet v2-btn--icon", type: "button", "aria-label": label, title: label, ...attributes,
  }, icon(svg, path));
  const menuButton = (label, path, attributes = {}) => el("button", {
    class: "v2-menu-item app-shell-control", type: "button", ...attributes,
  }, icon(svg, path), label);
  return [
    el("header", { class: "app-shell-header", "aria-label": "Workspace rail" },
      el("div", { class: "app-shell-brand-row" },
        el("a", { class: "app-shell-brand", href: "/", "aria-label": "DoctorCRE Home" },
          svg("svg", { viewBox: "0 0 42 42", "aria-hidden": "true" },
            svg("path", { class: "app-shell-flow", d: "M7 21h9l6-9h9M16 21l6 9h9" }),
            [[7,21],[22,12],[31,12],[22,30],[31,30]].map(([cx,cy]) => svg("circle", { cx, cy, r: 3 }))),
          el("span", { class: "app-shell-brand-name" }, "DoctorCRE")),
        shellButton("Toggle sidebar", "M3 4h18v16H3zM9 4v16", {
          id: "appShellCollapse", "aria-controls": "appShellNavigation", "aria-keyshortcuts": "Meta+Backslash Control+Backslash",
        })),
      el("div", { class: "app-shell-phone-title", "aria-hidden": "true" }, text(title)),
      el("div", { class: "app-shell-tools" },
        el("a", { class: "app-shell-search v2-btn v2-btn--quiet", href: "/search", "aria-label": "Search", title: "Search" },
          icon(svg, "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm-1.5 4.5L21 21"),
          el("span", { class: "app-shell-search-label" }, "Search"),
          el("kbd", null, icon(svg, "M8 8h8v8H8zM8 8H6a2 2 0 1 1 2-2zm8 0V6a2 2 0 1 1 2 2zm0 8h2a2 2 0 1 1-2 2zm-8 0v2a2 2 0 1 1-2-2z"))),
        shellButton("Quick add", "M12 5v14m-7-7h14", { "data-shell-add-placeholder": "" })),
      el("nav", { class: "app-shell-navigation", id: "appShellNavigation", "aria-label": "Primary navigation" },
        groupedNavigation(api, current, "desktop", items)),
      el("div", { class: "app-shell-account" },
        el("button", { class: "app-shell-avatar v2-btn v2-btn--quiet", id: "selfAvatar", type: "button",
          "aria-label": "Account and settings", "aria-expanded": "false", "aria-controls": "accountMenu" },
        el("span", { class: "v2-avatar", id: "selfAvatarInitial", "aria-hidden": "true", "data-initial": "…" }),
        el("span", { class: "app-shell-account-name", id: "selfAvatarName" }, "Account"),
        icon(svg, "m6 9 6 6 6-6")))),
    el("nav", { class: "app-phone-navigation", "aria-label": "Phone navigation" },
      phoneOrder.map(href => items.find(item => item.href === href)).filter(Boolean)
        .map(item => link(api, item, current, "phone")),
      el("button", { type: "button", class: "app-phone-tab v2-phone-tab", id: "appPhoneMore",
        "aria-expanded": "false", "aria-controls": "appPhoneMoreSheet", "aria-haspopup": "dialog",
        "aria-current": !phoneDestinations.has(current) ? "page" : null },
      // Filled dots carry the same optical weight as the 1.5px outline icons beside them.
      el("span", { class: "app-shell-nav-mark" }, svg("svg", { class: "app-shell-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
        [5, 12, 19].map(cx => svg("circle", { cx, cy: 12, r: 1.75, fill: "currentColor", stroke: "none" })))),
      el("span", { class: "app-shell-nav-label" }, "More"))),
    el("dialog", { id: "appPhoneMoreSheet", class: "v2-sheet app-phone-more", "aria-label": "More destinations" },
      el("header", { class: "v2-pane-band" }, el("h2", null, "More"), shellButton("Close", closeIcon, { "data-close-more": "" })),
      el("nav", { class: "v2-pane-body", "aria-label": "All destinations" }, groupedNavigation(api, current, "more", items))),
    el("div", { class: "app-shell-account-menu v2-popover", id: "accountMenu", hidden: "" },
      el("strong", { id: "accountWorkspace" }, "Workspace"),
      el("div", { class: "app-shell-account-group", role: "group", "aria-label": "Account" },
        menuButton("Theme", "M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5z",
          { "data-pref": "theme", "data-on": "dark", "data-off": "light", "aria-pressed": "true" }),
        menuButton("Color assist", "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 3v18m-6-5 6-6m-4 9 4-4M4 12l8-8",
          { id: "colorAssistButton", "aria-pressed": "false" }),
        menuButton("Call mode", phoneIcon, { id: "callModeButton", "aria-haspopup": "dialog", hidden: "" }),
        el("button", { class: "v2-menu-item", type: "button", id: "accountProfile" }, icon(svg, accountIcons.profile), "Profile"),
        el("button", { class: "v2-menu-item", type: "button", id: "accountHelp", "aria-haspopup": "dialog" }, icon(svg, accountIcons.help), "How DoctorCRE works"),
        el("a", { class: "v2-menu-item", href: "/settings", "aria-current": pathname === "/settings" ? "page" : null }, icon(svg, accountIcons.settings), "Settings"),
        el("a", { class: "v2-menu-item", href: "/settings#app-status" }, icon(svg, accountIcons.status), "Status")),
      el("div", { id: "accountWorkspaceControls", class: "app-shell-workspace-group", role: "group", "aria-label": "Workspace", hidden: "" },
        el("h3", null, "Workspace")),
      el("div", { class: "app-shell-call-availability" },
        el("span", { id: "callModeAvailability", role: "status" }, "Call recorder not connected"),
        el("button", { class: "v2-menu-item", type: "button", id: "callModeRetry", "aria-describedby": "callModeAvailability" }, icon(svg, accountIcons.recorder), "Check call recorder status")),
      el("button", { class: "v2-menu-item", type: "button", id: "accountSignOut" }, icon(svg, accountIcons.signOut), "Sign out"),
      el("p", { id: "accountStatus", role: "status" })),
  ];
}

// The Worker uses this renderer for first paint, before there is a browser document.
const escapeMarkup = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char],
  );

function markupElement(tag, attributes, ...children) {
  const attrs = Object.entries(attributes ?? {})
    .filter(([, value]) => value != null)
    .map(([name, value]) => (value === "" ? ` ${name}` : ` ${name}="${escapeMarkup(value)}"`))
    .join("");
  return `<${tag}${attrs}>${children.flat(Infinity).filter(value => value != null && value !== false).join("")}</${tag}>`;
}

export function appShellMarkup(pathname, search = "", items = navigationItems) {
  return appShell({ el: markupElement, svg: markupElement, text: escapeMarkup }, pathname, search, items).join("");
}

export function mountNavigation(root = document, pathname = root.defaultView?.location.pathname || "/") {
  const host = root.getElementById("appShell");
  const win = root.defaultView;
  if (!host || !win) return;
  if (!root.documentElement.hasAttribute("data-first-paint") || !host.firstElementChild) {
    host.replaceChildren(...appShell(domElements(root), pathname, win.location.search, navigationItems));
  }
  const today = String(new Date().getDate());
  const digits = [...today].map((digit, index) => `M${today.length === 1 ? 10.5 : 8 + index * 5} 13.2${calendarDigits[Number(digit)]}`).join(" ");
  host.querySelectorAll("[data-calendar-day]").forEach(day => {
    day.setAttribute("data-calendar-day", today);
    day.setAttribute("d", digits);
  });
  const html = root.documentElement;
  const collapse = root.getElementById("appShellCollapse");
  const rail = win.matchMedia?.(RAIL_LAYOUT) ?? { matches: false, addEventListener() {} };
  const phone = win.matchMedia?.(TOUCH_LAYOUT) ?? { matches: false, addEventListener() {} };
  const expanded = () => html.dataset.sidebarMode ? html.dataset.sidebarMode === "expanded" : !rail.matches;
  const paint = () => {
    const label = expanded() ? "Collapse sidebar" : "Expand sidebar";
    collapse.setAttribute("aria-expanded", String(expanded()));
    collapse.setAttribute("aria-label", label);
    collapse.title = label;
  };
  const toggle = () => {
    html.dataset.sidebarMode = expanded() ? "rail" : "expanded";
    try { win.localStorage.setItem(sidebarPreferenceKey, html.dataset.sidebarMode); } catch (error) { console.warn("Could not save sidebar preference", { name: error?.name }); }
    paint();
  };
  collapse.addEventListener("click", toggle);
  rail.addEventListener("change", paint);
  // The walkthrough follows a visible destination as the phone navigation takes over.
  const sidebarLinks = [...host.querySelectorAll("#appShellNavigation [data-app-nav-item]")];
  const phoneLinks = [...host.querySelectorAll(".app-phone-navigation [data-app-nav-item]")];
  const sidebarDoc = sidebarLinks.find(link => link.getAttribute("href") === "/doc-chats");
  const phoneDoc = phoneLinks.find(link => link.getAttribute("href") === "/doc-chats");
  const paintDestinations = () => {
    sidebarDoc?.removeAttribute("id");
    phoneDoc?.removeAttribute("id");
    (phone.matches ? phoneDoc : sidebarDoc)?.setAttribute("id", "askDocLink");
    sidebarLinks.forEach(link => { link.hidden = phone.matches; });
    phoneLinks.forEach(link => { link.hidden = !phone.matches; });
  };
  phone.addEventListener("change", paintDestinations);
  paintDestinations();
  root.addEventListener("keydown", event => {
    if (!phone.matches && (event.metaKey || event.ctrlKey) && event.code === "Backslash" && !event.altKey && !event.shiftKey && !event.repeat) {
      event.preventDefault();
      toggle();
    }
  });
  paint();
  const more = root.getElementById("appPhoneMore");
  const sheet = root.getElementById("appPhoneMoreSheet");
  more.addEventListener("click", () => {
    sheet.showModal();
    more.setAttribute("aria-expanded", "true");
  });
  sheet.querySelector("[data-close-more]").addEventListener("click", () => sheet.close());
  sheet.addEventListener("close", () => more.setAttribute("aria-expanded", "false"));
  phone.addEventListener("change", () => { if (!phone.matches) sheet.close(); });
  return host;
}
