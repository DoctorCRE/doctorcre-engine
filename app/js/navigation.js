import { navigationItems, sectionForRoute, routeKey, actionLinkRoute } from "./routes.js";
export { navigationItems };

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

export function activeDestination(pathname) {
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

function link({ el, svg, text = String }, { label, href }, current) {
  const active = href === current;
  const badge = label === "Updates" ? el("span", { class: "nav-badge", id: "navUnreadBadge", hidden: "" }) : "";
  const calendarDay =
    href === "/calendar" ? svg("path", { class: "app-shell-calendar-day", "data-calendar-day": "", d: "" }) : "";
  return el("a", {
      "data-app-nav-item": "",
      "aria-label": label,
      title: label,
      href: href,
      "aria-current": active ? "page" : null,
    },
    icon(svg, destinationIcons[href] ?? "undefined", calendarDay),
    el("span", { class: "app-shell-nav-label" }, text(label)),
    badge,
  );
}

function appShell({ el, svg, text }, pathname, items) {
  const current = activeDestination(pathname);
  const primary = items.filter((item) => !item.secondary).map((item) => link({ el, svg, text }, item, current));
  const secondary = items.filter((item) => item.secondary);
  const more = secondary.map((item) => link({ el, svg, text }, item, current));
  const moreActive = secondary.some((item) => item.href === current);
  return el("header", { class: "app-shell-header", "aria-label": "Workspace rail" },
    "\n    ", el("a", { class: "app-shell-brand", href: "/", "aria-label": "DoctorCRE Home" },
      "\n      ", svg("svg", { viewBox: "0 0 42 42", role: "img", "aria-label": "Work flows from leads through deals to delivery" },
        "\n        ", svg("path", { class: "app-shell-flow", d: "M7 21h9l6-9h9M16 21l6 9h9" }),
        "\n        ", svg("circle", { cx: "7", cy: "21", r: "3" }),
        svg("circle", { cx: "22", cy: "12", r: "3" }),
        svg("circle", { cx: "31", cy: "12", r: "3" }),
        svg("circle", { cx: "22", cy: "30", r: "3" }),
        svg("circle", { cx: "31", cy: "30", r: "3" }),
        "\n      ",
      ),
      el("span", { class: "app-shell-brand-name" },
        "Doctor",
        el("span", { class: "app-shell-brand-accent" }, "CRE"),
      ),
      "\n    ",
    ),
    "\n    ", el("div", { class: "app-shell-menu" },
      "\n      ", el("nav", { class: "app-shell-navigation", "aria-label": "Primary navigation" },
        primary,
        el("div", { class: "app-shell-more" },
          el("button", {
              type: "button",
              class: `app-shell-more-toggle${moreActive ? " app-shell-more-current" : ""}`,
              "aria-expanded": "false",
              "aria-label": "More",
              title: "More",
            },
            icon(svg, "M5 12h.01M12 12h.01M19 12h.01"),
            el("span", { class: "app-shell-nav-label" }, "More"),
          ),
          el("div", { class: "app-shell-more-list", hidden: "" }, more),
        ),
      ),
      "\n    ",
    ),
    "\n    ", el("a", {
        class: "app-shell-search",
        href: "/search",
        "aria-label": "Search",
        title: "Search",
        "aria-current": pathname === "/search" ? "page" : null,
      },
      icon(svg, "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm-1.5 4.5L21 21"),
    ),
    "\n    ", el("div", { class: "app-shell-controls", "aria-label": "Workspace controls" },
      "\n      ", el("a", {
          href: "/doc-chats",
          id: "askDocLink",
          "data-ask-doc": "",
          class: "app-shell-control app-shell-ask-doc",
          hidden: "",
          "aria-current": pathname === "/doc-chats" ? "page" : null,
        },
        "Ask Doc",
      ),
      "\n      ", el("button", {
          class: "app-shell-control",
          type: "button",
          "data-pref": "theme",
          "data-on": "dark",
          "data-off": "light",
          "aria-pressed": "true",
          "aria-label": "Dark mode",
          title: "Dark mode",
        },
        icon(svg, "M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5z"),
      ),
      "\n      ", el("button", {
          class: "app-shell-control",
          id: "callModeButton",
          type: "button",
          "aria-label": "Call mode",
          title: "Call mode",
          "aria-haspopup": "dialog",
          hidden: "",
        },
        el("span", { "aria-hidden": "true" }, "☎"),
      ),
      "\n      ", el("button", {
          class: "app-shell-control",
          id: "colorAssistButton",
          type: "button",
          "aria-pressed": "false",
          "aria-label": "Color assist",
          title: "Color assist",
        },
        icon(svg, "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 3v18m-6-5 6-6m-4 9 4-4M4 12l8-8"),
      ),
      "\n      ", el("div", { class: "app-shell-account" },
        el("button", {
            class: "app-shell-avatar",
            id: "selfAvatar",
            type: "button",
            "aria-label": "Account and settings",
            "aria-expanded": "false",
            "aria-controls": "accountMenu",
          },
          "…",
        ),
        "\n        ", el("div", { class: "app-shell-account-menu", id: "accountMenu", hidden: "" },
          "\n          ", el("strong", { id: "accountWorkspace" }, "Workspace"),
          "\n          ", el("div", { class: "app-shell-account-group", role: "group", "aria-label": "Account" },
            el("h3", null, "Account"),
            "\n          ", el("button", { type: "button", id: "accountProfile" }, "Profile"),
            "\n          ", el("button", { type: "button", id: "accountHelp", "aria-haspopup": "dialog" }, "How DoctorCRE works"),
            "\n          ", el("a", { href: "/settings", "aria-current": pathname === "/settings" ? "page" : null }, "Settings"),
            "\n          ", el("a", { href: "/settings#app-status" }, "Status"),
            "\n          ",
          ),
          "\n          ", el("div", {
              id: "accountWorkspaceControls",
              class: "app-shell-workspace-group",
              role: "group",
              "aria-label": "Workspace",
              hidden: "",
            },
            el("h3", null, "Workspace"),
          ),
          "\n          ", el("div", { class: "app-shell-call-availability" },
            "\n            ", el("span", { id: "callModeAvailability", role: "status" }, "Call recorder not connected"),
            "\n            ", el("button", { type: "button", id: "callModeRetry", "aria-describedby": "callModeAvailability" },
              "Check call recorder status",
            ),
            "\n          ",
          ),
          "\n          ", el("button", { type: "button", id: "accountSignOut" }, "Sign out"),
          "\n          ", el("p", { id: "accountStatus", role: "status" }),
          "\n        ",
        ),
        "\n      ",
      ),
      "\n    ",
    ),
    "\n  ",
  );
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
  return `<${tag}${attrs}>${children.flat(Infinity).join("")}</${tag}>`;
}

export function appShellMarkup(pathname, _search = "", items = navigationItems) {
  return appShell({ el: markupElement, svg: markupElement, text: escapeMarkup }, pathname, items);
}

export function mountNavigation(root = document, pathname = root.defaultView?.location.pathname || "/") {
  const host = root.getElementById("appShell");
  if (!host) return;
  const fontStylesheet = root.querySelector('link[data-font-stylesheet][rel="preload"][as="style"]');
  if (fontStylesheet) {
    const activate = () => { fontStylesheet.rel = "stylesheet"; };
    if (root.readyState === "complete") activate();
    else root.defaultView.addEventListener("load", activate, { once: true });
  }
  if (!root.documentElement.hasAttribute("data-first-paint") || !host.firstElementChild) {
    host.replaceChildren(appShell(domElements(root), pathname, navigationItems));
  }
  const today = String(new Date().getDate());
  const digits = [...today].map((digit, index) => `M${today.length === 1 ? 10.5 : 8 + index * 5} 13.2${calendarDigits[Number(digit)]}`).join(" ");
  host.querySelectorAll("[data-calendar-day]").forEach(day => { day.setAttribute("data-calendar-day", today); day.setAttribute("d", digits); });
  const moreButton = host.querySelector(".app-shell-more-toggle");
  const moreList = host.querySelector(".app-shell-more-list");
  const win = root.defaultView;
  const positionMoreList = () => {
    if (moreList.hidden || !win) return;
    const trigger = moreButton.getBoundingClientRect();
    const listHeight = moreList.offsetHeight || 180;
    const margin = 8;
    const maxTop = Math.max(margin, win.innerHeight - listHeight - margin);
    let top = trigger.top;
    if (top + listHeight > win.innerHeight - margin) {
      top = trigger.bottom - listHeight;
    }
    top = Math.min(maxTop, Math.max(margin, top));
    moreList.style.setProperty("--more-top", `${Math.round(top)}px`);
  };
  moreButton.addEventListener("click", () => {
    moreList.hidden = !moreList.hidden;
    moreButton.setAttribute("aria-expanded", String(!moreList.hidden));
    positionMoreList();
  });
  win?.addEventListener("resize", positionMoreList);
  host.querySelector(".app-shell-menu")?.addEventListener("scroll", positionMoreList, { passive: true });
  host.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!moreList.hidden) { moreList.hidden = true; moreButton.setAttribute("aria-expanded", "false"); moreButton.focus(); }
  });
  root.addEventListener("click", (event) => {
    if (!event.target.closest(".app-shell-more") && !moreList.hidden) { moreList.hidden = true; moreButton.setAttribute("aria-expanded", "false"); }
  });
  return host;
}
