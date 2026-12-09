import { navigationItems } from "../js/navigation.js";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { ensureBrowserAssets } from "./browser-assets.ts";

const root = new URL("../", import.meta.url);
const routes = (await import("../js/routes.js")).routeContract.routes;
const pages = [...new Set(Object.values(routes))];
const expected = navigationItems.map(item => item.label);

test("Calendar icon shows the local day when navigation mounts", async (t) => {
  const { appShellMarkup, mountNavigation } = await import("../js/navigation.js");
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 0, 3) });
  for (const firstPaint of [false, true]) {
    const shell = firstPaint ? appShellMarkup("/") : "";
    const dom = new JSDOM(`<html${firstPaint ? " data-first-paint" : ""}><body><div id="appShell">${shell}</div></body></html>`, { url: "https://example.test/" });
    mountNavigation(dom.window.document);
    const link = dom.window.document.querySelector('[href="/calendar"]');
    const day = link.querySelector('[data-calendar-day]');
    assert.equal(day.getAttribute('data-calendar-day'), "3");
    const firstPath = day.getAttribute('d');
    assert.ok(firstPath);
    assert.equal(link.textContent.trim(), "Calendar");
    t.mock.timers.setTime(new Date(2026, 0, 24).getTime());
    mountNavigation(dom.window.document);
    const updatedLink = dom.window.document.querySelector('[href="/calendar"]');
    const updatedDay = updatedLink.querySelector('[data-calendar-day]');
    assert.equal(updatedDay.getAttribute('data-calendar-day'), "24");
    assert.ok(updatedDay.getAttribute('d'));
    assert.notEqual(updatedDay.getAttribute('d'), firstPath);
    assert.equal(updatedLink.textContent.trim(), "Calendar");
    t.mock.timers.setTime(new Date(2026, 0, 3).getTime());
    dom.window.close();
  }
});

test("workspace routes share navigation and standalone pages have their own controls", () => {
  for (const page of pages) {
    if (page === "client-website-moved.html") continue;
    const html = readFileSync(new URL(page, root), "utf8");
    assert.match(html, /<link rel="stylesheet" href="\/css\/app-shell\.css">/, `${page}: shared shell styles`);
    assert.match(html, /<div id="appShell"><\/div>\s*<script type="module" src="\/js\/app-shell\.js"><\/script>/, `${page}: shared shell mount`);
    assert.equal((html.match(/id="appShell"/g) || []).length, 1, `${page}: exactly one shell`);
    assert.doesNotMatch(html, /class="(?:primary-nav|mobile-nav|leads-nav|room-nav|workspaces|system-work-session)"/, `${page}: no second global navigation`);
  }
});

test("the shared navigation has one stable set of destinations, including every partner destination", async () => {
  const { appShellMarkup, activeDestination } = await import("../js/navigation.js");
  for (const route of Object.keys(routes)) {
    const html = appShellMarkup(route);
    const desktop = html.match(/<nav[^>]+id="appShellNavigation"[^>]*>(.*?)<\/nav>/s)[1];
    const labels = [...desktop.matchAll(/data-app-nav-item[^>]*aria-label="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(labels, expected, `${route}: same order and items`);
    assert.doesNotMatch(html, />Agent (?:Room|Queue)<\/a>/);
    const current = navigationItems.some(item => item.href === activeDestination(route));
    assert.equal((desktop.match(/aria-current="page"/g) || []).length, Number(current), `${route}: current when present in navigation`);
  }
});

test("Deals has one global Deals link and local views are labelled as views", () => {
  const html = readFileSync(new URL("index.html", root), "utf8");
  assert.match(html, /<body class="dealroom-page">\s*<script src="\/js\/theme-boot\.js"><\/script>/, "theme lives on <html>; the body carries no theme class");
  assert.doesNotMatch(html, /<nav class="workspaces"/);
  assert.match(html, /href="\/deals">Local Deals<\/a>/);
  assert.match(html, /href="\/deals\?view=national" aria-current="page" aria-label="National Accounts">/);
});

test('navigation has one public module; the app shell exports only app mounting', async () => {
  await ensureBrowserAssets();
  const shell = await import('../js/app-shell.js');
  assert.deepEqual(Object.keys(shell).sort(), ['mountAppShell', 'partnerIdentity']);
  const navigation = await import('../js/navigation.js');
  assert.deepEqual(Object.keys(navigation).sort(), ['activeDestination', 'appShellMarkup', 'domChildren', 'domElements', 'mountNavigation', 'navigationItems', 'paintChangedChildren']);
});
