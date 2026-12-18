import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value");
  return value;
}

type Navigation = {
  appShellMarkup(route: string): string;
  navigationItems: { label: string }[];
};
function isNavigation(value: unknown): value is Navigation {
  return (
    typeof value === "object" &&
    value !== null &&
    "appShellMarkup" in value &&
    typeof value.appShellMarkup === "function" &&
    "navigationItems" in value &&
    Array.isArray(value.navigationItems) &&
    value.navigationItems.every(
      (item: unknown) => typeof item === "object" && item !== null && "label" in item && typeof item.label === "string",
    )
  );
}
const navigation: unknown = await import(import.meta.resolve("../src/ui/js/navigation.ts"));
if (!isNavigation(navigation)) throw new Error("Missing workspace navigation");
const { appShellMarkup, navigationItems } = navigation;

const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("workspace surfaces share navigation and standalone pages use dedicated readers", async () => {
  const routes = (await import("../src/ui/js/routes.ts")).routeContract;
  for (const [route, file] of Object.entries(routes.routes)) {
    const html = await readFile(`${ROOT}/${file}`, "utf8");
    if (route === "/client-portal") {
      assert.match(html, /<h1>Client websites<\/h1>/);
      assert.doesNotMatch(html, /appShell|app-shell|aria-label="Primary navigation"/);
      continue;
    }
    assert.match(html, /id="appShell"/, `${route}: shared shell mount`);
    const nav = required(
      required(appShellMarkup(route).match(/<nav[^>]+id="appShellNavigation"[^>]*>(.*?)<\/nav>/s))[1],
    );
    assert.equal((nav.match(/data-app-nav-item/g) || []).length, navigationItems.length, `${route}: same destinations`);
  }
  assert.deepEqual(
    navigationItems.map(({ label }) => label),
    [
      "Home",
      "Calendar",
      "Ask Doc",
      "Deals",
      "Leads",
      "Invoices",
      "Clients",
      "Vendors",
      "Relationships",
      "Marketing",
      "Knowledge",
      "Reports",
      "Territory Radar",
    ],
  );
});

test("People offers both directories in the shared shell", () => {
  assert.match(appShellMarkup("/clients"), /href="\/clients" aria-current="page">.*?Clients<\/span><\/a>/);
  assert.match(appShellMarkup("/vendors"), /href="\/vendors" aria-current="page">.*?Vendors<\/span><\/a>/);
});

test("The shared shell exposes Reports and keeps Search available", () => {
  const nav = appShellMarkup("/");
  for (const route of ["/relationships", "/invoices", "/reports"]) {
    assert.match(nav, new RegExp(`href="${route}"`));
  }
  assert.match(nav, /href="\/search" aria-label="Search"/);
});
