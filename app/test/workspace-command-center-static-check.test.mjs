import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { appShellMarkup, navigationItems } from "../js/navigation.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));


test("workspace surfaces share navigation and standalone pages use dedicated readers", async () => {
  const routes = (await import("../js/routes.js")).routeContract;
  for (const [route, file] of Object.entries(routes.routes)) {
    const html = await readFile(`${ROOT}/${file}`, "utf8");
    if (route === "/client-portal") {
      assert.match(html, /<h1>Client websites<\/h1>/);
      assert.doesNotMatch(html, /appShell|app-shell|aria-label="Primary navigation"/);
      continue;
    }
    assert.match(html, /id="appShell"/, `${route}: shared shell mount`);
    const nav = appShellMarkup(route).match(/<nav[^>]+id="appShellNavigation"[^>]*>(.*?)<\/nav>/s)[1];
    assert.equal((nav.match(/data-app-nav-item/g) || []).length, navigationItems.length, `${route}: same destinations`);
  }
  assert.deepEqual(navigationItems.map(({ label }) => label),
    ["Home", "Updates", "Calendar", "Ask Doc", "Deals", "Leads", "Invoices", "Clients", "Vendors", "Relationships", "Marketing", "Knowledge", "Reports", "Territory Radar"]);
});

test("People offers both directories in the shared shell", () => {
  assert.match(appShellMarkup("/clients"), /href="\/clients" aria-current="page">.*?Clients<\/span><\/a>/);
  assert.match(appShellMarkup("/vendors"), /href="\/vendors" aria-current="page">.*?Vendors<\/span><\/a>/);
});

test("The shared shell exposes Reports and keeps Search available", () => {
  const nav = appShellMarkup("/");
  for (const route of ["/updates", "/relationships", "/invoices", "/reports"]) {
    assert.match(nav, new RegExp(`href="${route}"`));
  }
  assert.match(nav, /href="\/search" aria-label="Search"/);
});
