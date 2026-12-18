import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type NavigationModule = {
  appShellMarkup(path: string): string;
};
function isNavigationModule(value: unknown): value is NavigationModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "appShellMarkup" in value &&
    typeof value.appShellMarkup === "function"
  );
}
const navigation: unknown = await import(import.meta.resolve("../src/ui/js/navigation.ts"));
if (!isNavigationModule(navigation)) throw new Error("Missing expected exports from ../src/ui/js/navigation.ts");

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const at = (html: string, needle: string) => {
  const i = html.indexOf(needle);
  assert.ok(i >= 0, `missing ${needle}`);
  return i;
};

test("Conversations puts the list before the transcript", async () => {
  const html = await read("conversations.html");
  assert.ok(at(html, 'data-section="list"') < at(html, 'data-section="turns"'));
});

test("Conversations carries no no-thread or unknown-status copy in the hero", async () => {
  const html = await read("conversations.html");
  const js = await read("src/ui/js/conversations.ts");
  const hero = html.slice(at(html, 'data-section="hero"'), at(html, 'id="conversationLive"'));
  assert.doesNotMatch(hero, /No conversation is open|no conversation open|>unknown</i);
  assert.doesNotMatch(js, /No conversation is open|no conversation open/);
  for (const id of ["conversationId", "conversationAsOf", "visibilityBadge", "heroFacts", "titleHistoryLine"]) {
    assert.match(hero, new RegExp(`id="${id}"[^>]*hidden`), `${id} starts hidden`);
  }
  assert.match(js, /piece\.hidden = !header/);
});

test("Search keeps Scope in the search toolbar and puts results ahead of Saved views", async () => {
  const html = await read("search.html");
  assert.ok(
    at(html, 'data-search="scope"') < at(html, 'id="searchResults"'),
    "scope sits in the toolbar above results",
  );
  assert.ok(at(html, 'id="searchResults"') < at(html, 'data-search="views"'), "results before saved views");
});

test("no page or script points Home or sign-in at /business", async () => {
  for (const file of ["workspace.html", "review-workflows-moved.html", "src/ui/js/app-shell.ts"]) {
    const src = await read(file);
    assert.doesNotMatch(
      src,
      /href="\/business|return_to=\/business|"\/business"\s*,\s*href/,
      `${file} must not target /business`,
    );
  }
  const markup = navigation.appShellMarkup("/search");
  assert.match(markup, /aria-label="DoctorCRE Home"/);
  assert.match(markup, /class="app-shell-brand" href="\/"/);
  assert.match(markup, /aria-label="Home"[^>]*href="\/"/);
  assert.doesNotMatch(markup, /\/business/);
});

test("the Review workflows guidance links to routed pages", async () => {
  const html = await read("review-workflows-moved.html");
  const routes = (await import("../src/ui/js/routes.ts")).routeContract;
  if (!("redirects" in routes) || typeof routes.redirects !== "object" || routes.redirects === null) {
    throw new Error("Expected route redirects");
  }
  const redirects: Record<string, unknown> = { ...routes.redirects };
  const targets = [...html.matchAll(/<a [^>]*href="(\/[^"?#]*)/g)].map((m) => required(m[1]));
  for (const target of targets)
    assert.ok(
      target === "/" || routes.routes[target] || redirects[target] || target.startsWith("/auth/"),
      `${target} is a routed path`,
    );
  assert.equal(redirects["/business"], "/");
});

test("Deal Room phone strips scroll in their own regions with token scrollbars", async () => {
  const css = await read("css/app.css");
  const shell = await read("css/app-shell.css");
  // V2 S1: app.css reads scrollbar colours from css/tokens.css, as the shell does.
  assert.match(
    css,
    /\.focus,\s*\.table-frame[^{]*\{[^}]*max-width:\s*100%[^}]*overscroll-behavior-x:\s*contain[^}]*scrollbar-color:\s*var\(--hairline-strong\) transparent/,
  );
  assert.match(css, /\.focus::-webkit-scrollbar-thumb[^{]*\{[^}]*background:\s*var\(--hairline-strong\)/);
  assert.match(css, /\.focus\s*\{[^}]*overflow:\s*auto/);
  assert.match(
    css,
    /@media\s*\(max-width:\s*680px\)\s*\{\s*html,\s*body\s*\{\s*max-width:\s*100%;\s*overflow-x:\s*clip;?\s*\}/,
  );
  assert.match(shell, /\.app-phone-navigation[^}]*grid-template-columns:\s*repeat\(5,/);
});
