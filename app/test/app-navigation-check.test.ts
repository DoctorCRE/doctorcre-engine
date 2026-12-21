import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { ensureBrowserAssets } from "./browser-assets.ts";

type NavigationModule = {
  navigationItems: { label: string; href: string }[];
  appShellMarkup: (route: string) => string;
  activeDestination: (route: string) => string;
  mountNavigation: (document: Document) => void;
};
const navigationModule: unknown = await import(import.meta.resolve("../src/ui/js/navigation.ts"));
// The legacy navigation.js module has no types for these exports.
const { navigationItems, appShellMarkup, activeDestination, mountNavigation } = navigationModule as NavigationModule;

const root = new URL("../", import.meta.url);
const routes = (await import("../src/ui/js/routes.ts")).routeContract.routes;
const pages = [...new Set(Object.values(routes))];
const expected = ["Home", "Calendar", "Ask Doc", "Deals", "Leads", "Invoices", "Clients", "Vendors", "Marketing"];

test("Calendar icon shows the local day when navigation mounts", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 0, 3) });
  for (const firstPaint of [false, true]) {
    const shell = firstPaint ? appShellMarkup("/") : "";
    const dom = new JSDOM(
      `<html${firstPaint ? " data-first-paint" : ""}><body><div id="appShell">${shell}</div></body></html>`,
      { url: "https://example.test/" },
    );
    mountNavigation(dom.window.document);
    const link = required(dom.window.document.querySelector('[href="/calendar"]'));
    const day = required(link.querySelector("[data-calendar-day]"));
    assert.equal(day.getAttribute("data-calendar-day"), "3");
    const firstPath = day.getAttribute("d");
    assert.ok(firstPath);
    assert.equal(required(link.textContent).trim(), "Calendar");
    t.mock.timers.setTime(new Date(2026, 0, 24).getTime());
    mountNavigation(dom.window.document);
    const updatedLink = required(dom.window.document.querySelector('[href="/calendar"]'));
    const updatedDay = required(updatedLink.querySelector("[data-calendar-day]"));
    assert.equal(updatedDay.getAttribute("data-calendar-day"), "24");
    assert.ok(updatedDay.getAttribute("d"));
    assert.notEqual(updatedDay.getAttribute("d"), firstPath);
    assert.equal(required(updatedLink.textContent).trim(), "Calendar");
    t.mock.timers.setTime(new Date(2026, 0, 3).getTime());
    dom.window.close();
  }
});

test("workspace routes share navigation and standalone pages have their own controls", () => {
  for (const page of pages) {
    if (page === "client-website-moved.html") continue;
    const html = readFileSync(new URL(page, root), "utf8");
    assert.match(html, /<link rel="stylesheet" href="\/css\/app-shell\.css">/, `${page}: shared shell styles`);
    assert.match(
      html,
      /<div id="appShell"><\/div>\s*<script type="module" src="\/js\/ui-app-shell\.generated\.js"><\/script>/,
      `${page}: shared shell mount`,
    );
    assert.equal((html.match(/id="appShell"/g) || []).length, 1, `${page}: exactly one shell`);
    assert.doesNotMatch(
      html,
      /class="(?:primary-nav|mobile-nav|leads-nav|room-nav|workspaces|system-work-session)"/,
      `${page}: no second global navigation`,
    );
  }
});

test("the shared sidebar lists the same nine primary destinations on every page", () => {
  for (const route of Object.keys(routes)) {
    const html = appShellMarkup(route);
    const desktop = required(html.match(/<nav[^>]+id="appShellNavigation"[^>]*>(.*?)<\/nav>/s)?.[1]);
    const labels = [...desktop.matchAll(/data-app-nav-item[^>]*aria-label="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(labels, expected, `${route}: same order and items`);
    assert.doesNotMatch(html, />Agent (?:Room|Queue)<\/a>/);
    const current = navigationItems.some((item) => item.href === activeDestination(route));
    assert.equal(
      (desktop.match(/aria-current="page"/g) || []).length,
      Number(current),
      `${route}: current when present in navigation`,
    );
  }
});

test("Deals has one global Deals link and local views are labelled as views", () => {
  const html = readFileSync(new URL("index.html", root), "utf8");
  assert.match(
    html,
    /<body class="dealroom-page">\s*<script src="\/js\/theme-boot\.js"><\/script>/,
    "theme lives on <html>; the body carries no theme class",
  );
  assert.doesNotMatch(html, /<nav class="workspaces"/);
  assert.match(html, /href="\/deals">Local Deals<\/a>/);
  assert.match(html, /href="\/deals\?view=national" aria-current="page" aria-label="National Accounts">/);
});

test("navigation has one public module; the app shell exports only app mounting", async () => {
  await ensureBrowserAssets();
  const shell: unknown = await import(import.meta.resolve("../src/ui/js/app-shell.ts"));
  if (typeof shell !== "object" || shell === null) throw new Error("Expected App shell exports");
  assert.deepEqual(Object.keys(shell).sort(), ["mountAppShell", "partnerIdentity"]);
  if (typeof navigationModule !== "object" || navigationModule === null) throw new Error("Expected navigation exports");
  assert.deepEqual(Object.keys(navigationModule).sort(), [
    "activeDestination",
    "appShellMarkup",
    "domChildren",
    "domElements",
    "mountNavigation",
    "navigationItems",
    "paintChangedChildren",
  ]);
});

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
