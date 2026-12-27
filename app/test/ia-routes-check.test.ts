import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { routeContract } from "../src/ui/js/routes.ts";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";

type WorkerModule = {
  handleDoctorcreRequest: (request: Request, bindings: typeof env) => Promise<Response>;
};
function isWorkerModule(value: unknown): value is WorkerModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "handleDoctorcreRequest" in value &&
    typeof value.handleDoctorcreRequest === "function"
  );
}
const workerModule: unknown = await import(import.meta.resolve("../src/worker.ts"));
if (!isWorkerModule(workerModule)) throw new Error("Missing expected exports from ../src/worker.ts");
const { handleDoctorcreRequest } = workerModule;

type NavigationModule = {
  appShellMarkup: (path: string) => string;
  navigationItems: { label: string; href: string }[];
};
function isNavigationModule(value: unknown): value is NavigationModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "appShellMarkup" in value &&
    typeof value.appShellMarkup === "function" &&
    "navigationItems" in value &&
    Array.isArray(value.navigationItems) &&
    value.navigationItems.every(
      (item: unknown) =>
        typeof item === "object" &&
        item !== null &&
        "label" in item &&
        typeof item.label === "string" &&
        "href" in item &&
        typeof item.href === "string",
    )
  );
}
const navigationModule: unknown = await import(import.meta.resolve("../src/ui/js/navigation.ts"));
if (!isNavigationModule(navigationModule)) throw new Error("Missing expected exports from ../src/ui/js/navigation.ts");
const { appShellMarkup, navigationItems } = navigationModule;

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

const origin = "https://app.doctorcre.com";
const originalPaths = [
  "/",
  "/workspace",
  "/deals",
  "/leads",
  "/clients",
  "/vendors",
  "/calendar",
  "/pipeline",
  "/business",
  "/status",
  "/notifications",
  "/notifications.html",
  "/updates",
  "/conversations",
  "/deal-workflow",
  "/calls",
  "/calls.html",
  "/reports",
  "/charts",
  "/review-workflows",
  "/client-portal",
];

const newHomes: Record<string, string> = {
  "/reports": "/?view=charts",
  "/charts": "/?view=charts",
  "/review-workflows": "/",
  "/client-portal": "/deals",
  "/workspace": "/",
  "/pipeline": "/deals?view=board",
  "/business": "/",
  "/notifications": "/",
  "/notifications.html": "/",
  "/updates": "/",
  "/conversations": "/doc-chats",
  "/deal-workflow": "/knowledge?tab=playbook",
  "/calls": "/deals",
  "/calls.html": "/deals",
};

const html = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const env = {
  WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
  PARTNER_APP: { fetch: async () => new Response("admitted") },
  ASSETS: {
    fetch: async (request: Request) => {
      const asset = new URL(request.url).pathname.slice(1);
      return new Response(await html(asset), { headers: { "content-type": "text/html" } });
    },
  },
};

test("the approved map accounts for every original path with a permanent home", async () => {
  assert.deepEqual(
    Object.keys(
      "redirects" in routeContract && routeContract.redirects && typeof routeContract.redirects === "object"
        ? routeContract.redirects
        : {},
    ).sort(),
    Object.keys(newHomes).sort(),
  );
  for (const path of originalPaths) {
    const response = await handleDoctorcreRequest(new Request(`${origin}${path}`), env);
    let destination = path;
    if (path in newHomes) {
      assert.equal(response.status, 308, `${path}: permanent redirect`);
      const location = new URL(required(response.headers.get("location")), origin);
      destination = `${location.pathname}${location.search}`;
      assert.equal(destination, newHomes[path], `${path}: approved home`);
    }
    const final =
      path in newHomes ? await handleDoctorcreRequest(new Request(`${origin}${destination}`), env) : response;
    assert.equal(final.status, 200, `${path}: destination renders`);
    const page = await final.text();
    assert.match(page, /id="appShell"/, `${path}: shared shell mount`);
    assert.match(page, /src="(?:\.\.\/)?\/?js\/ui-app-shell\.generated\.js"/, `${path}: shared shell script`);
    assert.deepEqual(
      [
        ...desktopNavigation(appShellMarkup(new URL(destination, origin).pathname)).matchAll(
          /data-app-nav-item[^>]*aria-label="([^"]+)"/g,
        ),
      ].map((match) => match[1]),
      navigationItems.map((item) => item.label),
      `${path}: identical navigation`,
    );
  }
});

test("unknown browser pages offer Home while missing API routes keep JSON", async () => {
  for (const method of ["GET", "HEAD"]) {
    const options = { method, headers: { accept: "text/html,application/xhtml+xml" } };
    const page = await handleDoctorcreRequest(new Request(origin + "/missing-page", options), env);
    assert.equal(page.status, 404);
    assert.match(page.headers.get("content-type") ?? "", /^text\/html/);
    if (method === "GET") assert.match(await page.text(), /Page not found\. <a href="\/">Go to Home<\/a>\./);
    else assert.equal(page.body, null);
    const api = await handleDoctorcreRequest(new Request(origin + "/api/missing", options), env);
    assert.equal(api.status, 404);
    assert.match(api.headers.get("content-type") ?? "", /^application\/json/);
    if (method === "GET") assert.deepEqual(await api.json(), { error: "not_found" });
  }
});

test("Updates is retired: its addresses keep their query on Home and the sidebar no longer lists it", async () => {
  const response = await handleDoctorcreRequest(new Request(`${origin}/updates?mode=live`), env);
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), `${origin}/?mode=live`);
  assert.ok(!navigationItems.some((item) => item.href === "/updates"), "no Updates destination");
  assert.doesNotMatch(appShellMarkup("/"), /navUnreadBadge|href="\/updates"/);
});

test("the old Deal workflow address keeps its deal on the Knowledge playbook tab", async () => {
  const response = await handleDoctorcreRequest(new Request(`${origin}/deal-workflow?deal=demo-deal`), env);
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), `${origin}/knowledge?tab=playbook&deal=demo-deal`);
});

test("the old Tours index leads to the Deals board", async () => {
  const response = await handleDoctorcreRequest(new Request(`${origin}/tours`), env);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "/deals?tours-moved=1");
});

const desktopNavigation = (shell: string) =>
  required(shell.match(/<nav[^>]+id="appShellNavigation"[^>]*>(.*?)<\/nav>/s)?.[1]);

test("Calendar is current in the sidebar and the phone has a current More tab", () => {
  const shell = appShellMarkup("/calendar");
  const desktop = desktopNavigation(shell);
  assert.match(desktop, /aria-label="Calendar"[^>]*href="\/calendar" aria-current="page"/);
  assert.doesNotMatch(desktop, /More/);
  assert.match(shell, /id="appPhoneMore"[^>]*aria-current="page"/);
  assert.match(shell, /id="appPhoneMoreSheet"[^>]*>.*aria-label="Calendar"[^>]*aria-current="page"/s);
});

test("the menu marks Marketing current on the Marketing route", () => {
  const shell = appShellMarkup("/marketing");
  assert.match(shell, /aria-label="Marketing"[^>]*href="\/marketing" aria-current="page"/);
  assert.doesNotMatch(shell, /app-shell-more-current/);
});

test("Territory Radar stays out of the desktop sidebar and highlights More and the account menu", () => {
  const shell = appShellMarkup("/territory-radar");
  const desktop = desktopNavigation(shell);
  assert.doesNotMatch(desktop, /Territory Radar|\/territory-radar/);
  assert.doesNotMatch(desktop, /aria-current="page"/);
  assert.match(shell, /id="appPhoneMore"[^>]*aria-current="page"/);
  assert.match(
    shell,
    /id="appPhoneMoreSheet"[^>]*>.*aria-label="Territory Radar"[^>]*href="\/territory-radar" aria-current="page"/s,
  );
  assert.match(shell, /id="accountMenu"[^>]*>.*href="\/territory-radar" aria-current="page"/s);
});

test("legacy search and board links retain the query after redirection", async () => {
  const search = await handleDoctorcreRequest(new Request(`${origin}/business?q=mobile%20clinic`), env);
  assert.equal(search.status, 308);
  assert.equal(new URL(required(search.headers.get("location"))).pathname, "/search");
  assert.equal(new URL(required(search.headers.get("location"))).searchParams.get("q"), "mobile clinic");
  const charts = await handleDoctorcreRequest(new Request(`${origin}/business?charts=1&group=phase&pick=Pending`), env);
  assert.equal(charts.status, 308);
  assert.equal(new URL(required(charts.headers.get("location"))).searchParams.get("view"), "charts");
  assert.equal(new URL(required(charts.headers.get("location"))).searchParams.get("group"), "phase");
  const board = await handleDoctorcreRequest(new Request(`${origin}/pipeline?filter=active`), env);
  assert.equal(board.status, 308);
  assert.equal(new URL(required(board.headers.get("location"))).pathname, "/deals");
  assert.equal(new URL(required(board.headers.get("location"))).searchParams.get("view"), "board");
  assert.equal(new URL(required(board.headers.get("location"))).searchParams.get("filter"), "active");
});

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
