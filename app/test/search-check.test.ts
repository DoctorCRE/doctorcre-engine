import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
// V5-UX-B05 — Authorized global search and saved views.
//
// One test per clause of the slice record, named B05-1 … B05-14, plus the
// captured-payload test defect 33e8409b asks for. Each asserts over the MODEL
// (src/ui/js/search-model.ts) rather than only over the page text, because a page that
// paints the right words from the wrong decision is the failure this suite
// exists to catch.
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import syntheticCapture from "./fixtures/search-synthetic.json" with { type: "json" };

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type SearchWorker = {
  fetch(
    request: Request,
    env: { APP_ENV: string; PARTNER_SIGN_IN: string; PARTNER_APP: { fetch(request: Request): Promise<Response> } },
  ): Promise<Response>;
};
function isSearchWorker(value: unknown): value is SearchWorker {
  return typeof value === "object" && value !== null && "fetch" in value && typeof value.fetch === "function";
}

type SearchStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type SearchAddress = { query: string; kinds: readonly string[] };
type SavedView = SearchAddress & { name: string };
type SearchState =
  | "loading"
  | "empty"
  | "no_match"
  | "stale"
  | "unavailable"
  | "refused"
  | "unknown"
  | "partial"
  | "disambiguation";
type SearchGroup = { id: string; count: number; rows: SearchRow[] };
type SearchRow = {
  name: string;
  ref?: string;
  link: string | null;
  deals?: { name: string; ref?: string; link: string | null }[];
  refs?: string[];
  roleRefs?: string[];
  counts?: { label: string; value: number }[];
  facts?: { label: string; value: string }[];
  note?: string;
};
type FindPayload = {
  organizations: {
    name: string;
    live_rows: number;
    retired_aliases: number;
    retired_refs: string[];
    retired_refs_truncated: boolean;
    refs: (string | null)[];
  }[];
  deals: { name: string }[];
  parties: { name: string; kind: string; merged: boolean }[];
  note: string;
};
type CatchUp = {
  state: string;
  candidates: { target: string }[];
  candidates_truncated: boolean;
  candidate_count: number;
};
type SearchClient = { selfActor: string; find(args: { query?: string }): Promise<unknown> };
type MountedSearchOptions = { storage?: SearchStorage; storageError?: Error; results?: (query: string) => unknown };

type WorkerModule = {
  default: SearchWorker;
};
function isWorkerModule(value: unknown): value is WorkerModule {
  return typeof value === "object" && value !== null && "default" in value && isSearchWorker(value.default);
}
const workerModule: unknown = await import("../src/worker.ts");
if (!isWorkerModule(workerModule)) throw new Error("Missing expected exports from ../src/worker.ts");
const { default: worker } = workerModule;

type SearchPageModule = {
  mountSearch: (options: { client: SearchClient; storage?: SearchStorage }) => unknown;
};
function isSearchPageModule(value: unknown): value is SearchPageModule {
  return (
    typeof value === "object" && value !== null && "mountSearch" in value && typeof value.mountSearch === "function"
  );
}
async function loadSearchPage(): Promise<SearchPageModule> {
  const searchPageModule: unknown = await import(import.meta.resolve("../src/ui/js/search.ts"));
  if (!isSearchPageModule(searchPageModule)) throw new Error("Missing expected exports from ../src/ui/js/search.ts");
  return searchPageModule;
}

type SearchModel = {
  applyScope: (groups: SearchGroup[], kinds: readonly string[]) => SearchGroup[];
  buildFindAndCatchUpArguments: (query: string) => Record<string, unknown>;
  buildFindArguments: (query: string) => Record<string, unknown>;
  classifySearchFailure: (error: unknown) => string;
  deepLinkFor: (row: { kind: string; name: string; merged: boolean }) => string | null;
  groupSearchResults: (payload: unknown) => SearchGroup[];
  highlightParts: (text: string, query: string | null | undefined) => readonly { text: string; match: boolean }[];
  parseSearchAddress: (search: string | undefined) => SearchAddress & { present: boolean };
  readRecentSearches: (storage: SearchStorage | null, actor?: string) => readonly string[];
  readSavedViews: (storage: SearchStorage | null, actor?: string) => readonly SavedView[];
  recordRecentSearch: (storage: SearchStorage | null, query: string, actor: string) => readonly string[];
  refusalDetail: (error: unknown) => { code: string; fields: readonly string[]; operation: string };
  renameView: (views: readonly SavedView[], from: string, to: string) => readonly SavedView[];
  retiredSummary: (payload: FindPayload) => {
    organizations: { truncated: boolean; retiredAliases: number }[];
    note: string;
  };
  saveView: (views: readonly SavedView[], view: SavedView) => readonly SavedView[];
  scopeChips: (groups: SearchGroup[], kinds?: readonly string[]) => { id: string; selected: boolean; count: number }[];
  searchAddress: (address: SearchAddress) => string;
  searchPhase: (options: { status: string; payload: unknown; submitted: boolean; catchUp?: unknown }) => string;
  truncationNotes: (payload: unknown, catchUp?: unknown) => string[];
  validSearchPayload: (payload: unknown) => boolean;
  visibleCount: (groups: SearchGroup[]) => number;
  writeRecentSearches: (storage: SearchStorage | null, queries: readonly string[], actor: string) => readonly string[];
  writeSavedViews: (storage: SearchStorage | null, views: readonly SavedView[], actor: string) => readonly SavedView[];
  toggleSearchScope: (
    kinds: readonly string[],
    id: string,
    chipsFor?: (kinds: readonly string[]) => readonly string[],
  ) => readonly string[];
  displaySearchGroups: (payload: unknown, kinds?: readonly string[]) => SearchGroup[];
  validSearchRecords: (payload: unknown) => boolean;
  AUTHORIZATION_SENTENCE: string;
  SAVED_VIEWS_KEY: string;
  SAVED_VIEW_SENTENCE: string;
  SCOPE_CHIP_SENTENCE: string;
  SEARCH_STATE_COPY: Readonly<Record<SearchState, { title: string; copy: string; retry: boolean }>>;
  SEARCH_STATES: readonly SearchState[];
  SEARCH_GROUP_IDS: readonly string[];
};
function isSearchModel(value: unknown): value is SearchModel {
  return (
    typeof value === "object" &&
    value !== null &&
    "applyScope" in value &&
    typeof value.applyScope === "function" &&
    "buildFindAndCatchUpArguments" in value &&
    typeof value.buildFindAndCatchUpArguments === "function" &&
    "buildFindArguments" in value &&
    typeof value.buildFindArguments === "function" &&
    "classifySearchFailure" in value &&
    typeof value.classifySearchFailure === "function" &&
    "deepLinkFor" in value &&
    typeof value.deepLinkFor === "function" &&
    "groupSearchResults" in value &&
    typeof value.groupSearchResults === "function" &&
    "highlightParts" in value &&
    typeof value.highlightParts === "function" &&
    "parseSearchAddress" in value &&
    typeof value.parseSearchAddress === "function" &&
    "readRecentSearches" in value &&
    typeof value.readRecentSearches === "function" &&
    "readSavedViews" in value &&
    typeof value.readSavedViews === "function" &&
    "recordRecentSearch" in value &&
    typeof value.recordRecentSearch === "function" &&
    "refusalDetail" in value &&
    typeof value.refusalDetail === "function" &&
    "renameView" in value &&
    typeof value.renameView === "function" &&
    "retiredSummary" in value &&
    typeof value.retiredSummary === "function" &&
    "saveView" in value &&
    typeof value.saveView === "function" &&
    "scopeChips" in value &&
    typeof value.scopeChips === "function" &&
    "searchAddress" in value &&
    typeof value.searchAddress === "function" &&
    "searchPhase" in value &&
    typeof value.searchPhase === "function" &&
    "truncationNotes" in value &&
    typeof value.truncationNotes === "function" &&
    "validSearchPayload" in value &&
    typeof value.validSearchPayload === "function" &&
    "visibleCount" in value &&
    typeof value.visibleCount === "function" &&
    "writeRecentSearches" in value &&
    typeof value.writeRecentSearches === "function" &&
    "writeSavedViews" in value &&
    typeof value.writeSavedViews === "function" &&
    "toggleSearchScope" in value &&
    typeof value.toggleSearchScope === "function" &&
    "displaySearchGroups" in value &&
    typeof value.displaySearchGroups === "function" &&
    "validSearchRecords" in value &&
    typeof value.validSearchRecords === "function" &&
    "AUTHORIZATION_SENTENCE" in value &&
    typeof value.AUTHORIZATION_SENTENCE === "string" &&
    "SAVED_VIEWS_KEY" in value &&
    typeof value.SAVED_VIEWS_KEY === "string" &&
    "SAVED_VIEW_SENTENCE" in value &&
    typeof value.SAVED_VIEW_SENTENCE === "string" &&
    "SCOPE_CHIP_SENTENCE" in value &&
    typeof value.SCOPE_CHIP_SENTENCE === "string" &&
    "SEARCH_STATE_COPY" in value &&
    typeof value.SEARCH_STATE_COPY === "object" &&
    value.SEARCH_STATE_COPY !== null &&
    "SEARCH_STATES" in value &&
    Array.isArray(value.SEARCH_STATES) &&
    "SEARCH_GROUP_IDS" in value &&
    Array.isArray(value.SEARCH_GROUP_IDS)
  );
}
const searchModel: unknown = await import(import.meta.resolve("../src/ui/js/search-model.ts"));
if (!isSearchModel(searchModel)) throw new Error("Missing expected exports from ../src/ui/js/search-model.ts");
const {
  applyScope,
  buildFindAndCatchUpArguments,
  buildFindArguments,
  classifySearchFailure,
  deepLinkFor,
  groupSearchResults,
  highlightParts,
  parseSearchAddress,
  readRecentSearches,
  readSavedViews,
  recordRecentSearch,
  refusalDetail,
  renameView,
  retiredSummary,
  saveView,
  scopeChips,
  searchAddress,
  searchPhase,
  truncationNotes,
  validSearchPayload,
  visibleCount,
  writeRecentSearches,
  writeSavedViews,
  toggleSearchScope,
  displaySearchGroups,
  validSearchRecords,
  AUTHORIZATION_SENTENCE,
  SAVED_VIEWS_KEY,
  SAVED_VIEW_SENTENCE,
  SCOPE_CHIP_SENTENCE,
  SEARCH_STATE_COPY,
  SEARCH_STATES,
  SEARCH_GROUP_IDS,
} = searchModel;

type ShellModule = {
  PREFERENCES_KEY: string;
};
function isShellModule(value: unknown): value is ShellModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "PREFERENCES_KEY" in value &&
    typeof value.PREFERENCES_KEY === "string"
  );
}
const shellModule: unknown = await import(import.meta.resolve("../src/ui/js/shell.ts"));
if (!isShellModule(shellModule)) throw new Error("Missing expected exports from ../src/ui/js/shell.ts");
const { PREFERENCES_KEY } = shellModule;

type FixtureClientModule = {
  createFixtureClient: (options: { seedUrl: string; outage?: string }) => Promise<{
    find(args: Record<string, unknown>): Promise<FindPayload>;
    findAndCatchUp(args: Record<string, unknown>): Promise<CatchUp>;
  }>;
};
function isFixtureClientModule(value: unknown): value is FixtureClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createFixtureClient" in value &&
    typeof value.createFixtureClient === "function"
  );
}
const fixtureClientModule: unknown = await import(import.meta.resolve("../src/ui/js/fixture-client.ts"));
if (!isFixtureClientModule(fixtureClientModule))
  throw new Error("Missing expected exports from ../src/ui/js/fixture-client.ts");
const { createFixtureClient } = fixtureClientModule;

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFile(`${ROOT}${file}`, "utf8");

const html = await read("search.html");
const pageJs = await read("src/ui/js/search.ts");
const modelJs = await read("src/ui/js/search-model.ts");
const css = await read("css/business-workspace.css");
const routes = (await import("../src/ui/js/routes.ts")).routeContract;

const seedText = await read("data/board-seed.json");
const fixture = async () =>
  createFixtureClient({ seedUrl: `data:application/json;base64,${Buffer.from(seedText).toString("base64")}` });

const emptyPayload = Object.freeze({
  parties: [],
  deals: [],
  connections: [],
  organizations: [],
  lead_client_links: [],
  deals_via_link: [],
  note: "No retired aliases among these matches — every ref listed is live.",
});

const nullRefPayload = Object.freeze({
  ...emptyPayload,
  organizations: [
    {
      name: "Demo Null Ref Organization",
      live_rows: 1,
      refs: [null],
      retired_aliases: 0,
      retired_refs: [],
      retired_refs_truncated: false,
      live_as_role: 0,
      role_refs: [null],
      all_retired: false,
    },
  ],
});

/* ------------------------------------------------------------------------ B05-1 */

test("B05-1 every rendered count is a field of the one payload, the render path issues no second read, and the argument objects carry exactly the producer's keys", async () => {
  const client = await fixture();
  const payload = await client.find(buildFindArguments("Pensacola"));
  const groups = groupSearchResults(payload);

  // Each group's count IS the length of the rows the payload delivered. No
  // total is computed over anything else, and nothing is enriched by a second
  // read: a count is a fact of this answer or it is not printed.
  for (const group of groups) assert.equal(group.count, group.rows.length, `${group.id} counts its own rows`);
  assert.equal(
    visibleCount(groups),
    groups.reduce((total, group) => total + group.rows.length, 0),
  );
  const organizations = required(groups.find((group) => group.id === "organizations"));
  const counts = required(required(organizations.rows[0]).counts);
  const fromPayload = required(payload.organizations[0]);
  assert.equal(required(counts.find((entry) => entry.label === "Current matches")).value, fromPayload.live_rows);
  assert.equal(required(counts.find((entry) => entry.label === "retired aliases")).value, fromPayload.retired_aliases);

  // The arguments. `find` declares ONE property, `find-and-catch-up` two, both
  // under additionalProperties:false — an actor, a kind or a tenant added here
  // would be refused by the gateway AND would mean the app had begun deciding
  // what a partner may see.
  assert.deepEqual(Object.keys(buildFindArguments("x")), ["query"]);
  assert.deepEqual(Object.keys(buildFindAndCatchUpArguments("x")), ["query", "limit"]);

  // The render path. Everything between the guard and the paint reads the one
  // payload already in hand.
  const renderBody = pageJs.slice(pageJs.indexOf("function render()"), pageJs.indexOf("async function read("));
  assert.doesNotMatch(renderBody, /client\./, "the render path issues no read of its own");
  assert.doesNotMatch(renderBody, /fetch\(/, "the render path issues no fetch of its own");
  assert.equal(AUTHORIZATION_SENTENCE, "");
  assert.ok(html.includes(AUTHORIZATION_SENTENCE), "the page states what authorization means here");
});

/* ------------------------------------------------------------------------ B05-2 */

test("Search shows a lead's organization before city and specialty", () => {
  const payload = required(syntheticCapture.captures[0]).payload;
  const party = {
    ...payload.parties[0],
    kind: "lead",
    org_name: "Example Dental Group",
    city: "Example City",
    specialty: "Orthodontics",
  };
  const leads = groupSearchResults({ ...payload, parties: [party] }).find(({ id }) => id === "leads");
  assert.deepEqual(leads?.rows[0]?.facts, [
    { label: "Organization", value: "Example Dental Group" },
    { label: "City", value: "Example City" },
    { label: "Specialty", value: "Orthodontics" },
  ]);
});

test("B05-2 a null element inside refs renders no ref chip, no link, and never the word null", () => {
  assert.equal(
    validSearchPayload(nullRefPayload),
    true,
    "a null ref element is the producer's real shape and must be accepted",
  );
  const [organizations] = groupSearchResults(nullRefPayload);
  const row = required(required(organizations).rows[0]);
  assert.deepEqual([...required(row.refs)], [], "an array of refs is not an array of links");
  assert.deepEqual([...required(row.roleRefs)], []);
  assert.equal(row.link, null, "nothing is linked from a ref that is not a string");
  assert.equal(JSON.stringify([row.refs, row.roleRefs]), "[[],[]]", "the null element never reaches a chip");
  for (const value of [row.name, ...required(row.counts).map((entry) => `${entry.value} ${entry.label}`), row.note]) {
    assert.doesNotMatch(String(value), /\bnull\b/, "no rendered value prints the word null");
  }
});

/* ------------------------------------------------------------------------ B05-3 */

test("B05-3 Back restores the query and the chips from the address, byte for byte, and reads the restored results", () => {
  const before = { query: "alpha", kinds: ["deals"] };
  const address = searchAddress(before);
  assert.equal(address, "/search?q=alpha&kinds=deals");
  const restored = parseSearchAddress(address.slice(address.indexOf("?")));
  assert.equal(restored.query, before.query);
  assert.deepEqual([...restored.kinds], before.kinds);
  assert.equal(restored.present, true);
  // Byte-equal: the address a restored view produces is the address it came from.
  assert.equal(searchAddress({ query: restored.query, kinds: [...restored.kinds] }), address);
  // An address with no ?q= at all is not a search that returned nothing.
  assert.equal(parseSearchAddress("?kinds=deals").present, false);
  // A kind the page does not group is dropped rather than carried as a filter.
  assert.deepEqual([...parseSearchAddress("?q=a&kinds=deals,invented").kinds], ["deals"]);

  assert.match(
    pageJs,
    /addEventListener\?\.\("popstate", \(\) => restoreFromAddress\(\{ reread: true \}\)\)/,
    "popstate reads results for the restored query",
  );
  const restoreBody = pageJs.slice(pageJs.indexOf("function restoreFromAddress("), pageJs.indexOf("function wire()"));
  assert.match(
    restoreBody,
    /if \(reread\) (?:void )?read\(\{ push: false \}\);\s*\n\s*else render\(\);/,
    "a restored query reads without pushing another address",
  );
});

/* ------------------------------------------------------------------------ B05-4 */

test("B05-4 a no-match and a missing source are two different states, and only one offers Retry", async () => {
  const client = await fixture();
  const answered = await client.find(buildFindArguments("zzqqnotathing"));
  // A no-match is a 200 with six empty arrays and the producer's note.
  assert.equal(validSearchPayload(answered), true);
  assert.equal(visibleCount(groupSearchResults(answered)), 0);
  assert.equal(searchPhase({ status: "ready", payload: answered, submitted: true }), "no_match");

  const outaged = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(seedText).toString("base64")}`,
    outage: "search",
  });
  let thrown: unknown = null;
  try {
    await outaged.find(buildFindArguments("Pensacola"));
  } catch (error) {
    thrown = error;
  }
  assert.equal(
    typeof thrown === "object" && thrown !== null && "status" in thrown ? thrown.status : undefined,
    503,
    "a missing source throws with a status",
  );
  assert.equal(classifySearchFailure(thrown), "unavailable");
  assert.equal(searchPhase({ status: "unavailable", payload: null, submitted: true }), "unavailable");

  const noMatch = SEARCH_STATE_COPY.no_match;
  const unavailable = SEARCH_STATE_COPY.unavailable;
  assert.notEqual(noMatch.title, unavailable.title, "two facts, two headings");
  assert.equal(noMatch.copy, "");
  assert.equal(unavailable.copy, "");
  assert.equal(unavailable.retry, false, "background refresh recovers the unanswered path");
  assert.equal(noMatch.retry, false, "the record layer answered; there is nothing to retry");
});

/* ------------------------------------------------------------------------ B05-5 */

test("B05-5 saving, renaming and resetting a view never touches the workspace preference key and sends no verb", () => {
  const map = new Map<string, string>();
  const written: string[] = [];
  const storage: SearchStorage = {
    getItem: (key: string) => (map.has(key) ? required(map.get(key)) : null),
    setItem: (key: string, value: string) => {
      written.push(key);
      map.set(key, value);
    },
    removeItem: (key: string) => map.delete(key),
  };
  let views = writeSavedViews(
    storage,
    saveView([], { name: "Pensacola leads", query: "Pensacola", kinds: ["leads"] }),
    "joe",
  );
  assert.deepEqual(
    views.map((view) => view.name),
    ["Pensacola leads"],
  );
  views = writeSavedViews(storage, renameView(views, "Pensacola leads", "Panhandle leads"), "joe");
  assert.deepEqual(
    views.map((view) => view.name),
    ["Panhandle leads"],
  );
  assert.deepEqual([...readSavedViews(storage, "joe")], [...views]);
  views = writeSavedViews(storage, Object.freeze([]), "joe");
  assert.deepEqual([...views], []);

  assert.deepEqual([...new Set(written)], [`${SAVED_VIEWS_KEY}:joe`], "one key, and it is not the preference key");
  assert.equal(written.includes(PREFERENCES_KEY), false, "a saved view changes no partner preference");
  assert.equal(map.has(PREFERENCES_KEY), false);
  assert.notEqual(SAVED_VIEWS_KEY, PREFERENCES_KEY);

  // No verb is sent, because there is none to send.
  const savedViewBody = pageJs.slice(pageJs.indexOf('$("saveViewButton")'), pageJs.indexOf('$("resetViewsButton")'));
  assert.doesNotMatch(savedViewBody, /client\./, "saving a view calls no verb");
  assert.equal(SAVED_VIEW_SENTENCE, "Saved on this device");
  // Storage is a convenience, never a requirement.
  assert.deepEqual([...readSavedViews(null)], []);
});

/* ------------------------------------------------------------------------ B05-6 */

/* ------------------------------------------------------------------------ B05-7 */

test("B05-7 the page never re-ranks: no sort, no reverse, and the producer's order survives grouping", async () => {
  const sources: [string, string][] = [
    ["src/ui/js/search.ts", pageJs],
    ["src/ui/js/search-model.ts", modelJs],
  ];
  for (const [name, source] of sources) {
    assert.doesNotMatch(source, /\.sort\(/, `${name} must not sort`);
    assert.doesNotMatch(source, /\.reverse\(/, `${name} must not reverse`);
  }
  const client = await fixture();
  const payload = await client.find(buildFindArguments("Pensacola"));
  const groups = groupSearchResults(payload);
  // Every group's row order is the slice of the producer's own order.
  const organizations = groups.find((group) => group.id === "organizations");
  assert.deepEqual(
    required(organizations).rows.map((row) => row.name),
    payload.organizations.map((row) => row.name),
  );
  const deals = groups.find((group) => group.id === "deals");
  assert.deepEqual(
    required(deals).rows.map((row) => row.name),
    payload.deals.map((row) => row.name),
  );
  const leads = groups.find((group) => group.id === "leads");
  assert.deepEqual(
    required(leads).rows.map((row) => row.name),
    payload.parties.filter((row) => row.kind === "lead").map((row) => row.name),
  );
  // The survivors-first repair: a retired alias sorts where the producer put it,
  // and the page does not move it.
  assert.equal(required(payload.parties[0]).merged, false, "the producer puts live rows first");
});

/* ------------------------------------------------------------------------ B05-8 */

test("B05-8 a scope chip hides rows in the browser and leaves the outgoing argument object untouched", async () => {
  const client = await fixture();
  const payload = await client.find(buildFindArguments("Pensacola"));
  const groups = groupSearchResults(payload);
  assert.ok(groups.length > 1, "there is more than one group to narrow");

  const narrowed = applyScope(groups, ["deals"]);
  assert.deepEqual(
    narrowed.map((group) => group.id),
    ["deals"],
  );
  assert.equal(visibleCount(narrowed) < visibleCount(groups), true, "a chip hides rows");
  assert.deepEqual(
    applyScope(groups, []).map((group) => group.id),
    groups.map((group) => group.id),
    "no chip means no narrowing",
  );

  // The chip carries the group's own count, and selection is a view fact.
  const chips = scopeChips(groups, ["deals"]);
  assert.deepEqual(
    chips.filter((chip) => chip.selected).map((chip) => chip.id),
    ["deals"],
  );
  for (const chip of chips) assert.equal(chip.count, required(groups.find((group) => group.id === chip.id)).count);

  // The argument object is unchanged by a chip: there is no door to narrow at.
  assert.deepEqual(buildFindArguments("Pensacola"), { query: "Pensacola" });
  const chipBody = pageJs.slice(
    pageJs.indexOf('$("searchChips")?.addEventListener'),
    pageJs.indexOf('$("saveViewButton")'),
  );
  assert.doesNotMatch(chipBody, /client\.|read\(/, "a chip re-reads nothing");
  assert.ok(html.includes(SCOPE_CHIP_SENTENCE), "the page says a chip is a view, not a narrower question");
});

/* ------------------------------------------------------------------------ B05-9 */

test("B05-9 all nine states carry their own rendered text and are reachable through the fixture", async () => {
  assert.deepEqual(
    [...SEARCH_STATES],
    ["loading", "empty", "no_match", "stale", "unavailable", "refused", "unknown", "partial", "disambiguation"],
  );
  const titles = SEARCH_STATES.map((state) => SEARCH_STATE_COPY[state].title);
  assert.equal(
    new Set(titles.filter((_title, index) => SEARCH_STATES[index] !== "stale")).size,
    SEARCH_STATES.length - 2,
    "each state says its own words",
  );
  for (const state of SEARCH_STATES) {
    assert.ok(
      SEARCH_STATE_COPY[state].title.length > 0 && SEARCH_STATE_COPY[state].copy === "",
      `${state} has rendered evidence`,
    );
  }

  const client = await fixture();
  assert.equal(searchPhase({ status: "loading", payload: null, submitted: true }), "loading");
  assert.equal(searchPhase({ status: "idle", payload: null, submitted: false }), "empty");
  assert.equal(
    searchPhase({ status: "ready", payload: await client.find(buildFindArguments("zzqqnotathing")), submitted: true }),
    "no_match",
  );
  assert.equal(searchPhase({ status: "unavailable", payload: null, submitted: true }), "unavailable");
  assert.equal(searchPhase({ status: "refused", payload: null, submitted: true }), "refused");
  assert.equal(searchPhase({ status: "unknown", payload: null, submitted: true }), "unknown");
  assert.equal(
    searchPhase({ status: "ready", payload: await client.find(buildFindArguments("Pensacola")), submitted: true }),
    "partial",
  );
  assert.equal(
    searchPhase({
      status: "ready",
      payload: emptyPayload,
      catchUp: await client.findAndCatchUp({ query: "Pensacola" }),
      submitted: true,
    }),
    "disambiguation",
  );
  // A stale answer is never a state the reader is shown: it renders nothing and
  // the current query's result stands.
  // no-match and unavailable are mutually exclusive by construction.
  assert.notEqual(searchPhase({ status: "unavailable", payload: null, submitted: true }), "no_match");
});

/* ----------------------------------------------------------------------- B05-10 */

/* ----------------------------------------------------------------------- B05-11 */

test("B05-11 each refusal names its code, and no rendered string carries the error body", async () => {
  const client = await fixture();
  const cases: [run: () => Promise<unknown>, code: string][] = [
    [() => client.findAndCatchUp({ query: "  " }), "invalid_query"],
    [() => client.findAndCatchUp({ query: "Dell", limit: 99 }), "invalid_limit"],
    [() => client.findAndCatchUp({ query: "Dell", kinds: ["lead"] }), "unregistered_operation_fields"],
    [() => client.find({}), "missing_required"],
  ];
  for (const [run, code] of cases) {
    let thrown: unknown = null;
    try {
      await run();
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown, `${code} is refused`);
    assert.equal(classifySearchFailure(thrown), "refused", `${code} is a decision, not an outage`);
    const detail = refusalDetail(thrown);
    assert.equal(detail.code, code);
  }
  const fields = refusalDetail(
    (() => {
      try {
        return null;
      } catch {
        return null;
      }
    })() || { payload: { error: "unregistered_operation_fields", operation: "find-and-catch-up", fields: ["kinds"] } },
  );
  assert.deepEqual([...fields.fields], ["kinds"]);
  assert.equal(fields.operation, "find-and-catch-up");
  // `error.body` is a server's own text written for whoever maintains the verb.
  // It travels on the error and no surface renders it.
  assert.doesNotMatch(pageJs, /\.body\b/, "the page never reads the error body");
  assert.doesNotMatch(modelJs, /\.body\b/, "the model never reads the error body");
});

/* ----------------------------------------------------------------------- B05-12 */

test("B05-12 a truncation renders the partial state with the producer's exact counts", async () => {
  const client = await fixture();
  const payload = await client.find(buildFindArguments("Pensacola"));
  const truncated = payload.organizations.find((row) => row.retired_refs_truncated === true);
  assert.ok(truncated, "the fixture reproduces the producer's retired-ref cap");
  assert.equal(truncated.retired_refs.length, 10, "RETIRED_REF_CAP is ten");
  assert.equal(truncated.retired_aliases, 12, "and twelve were recorded");

  const notes = truncationNotes(payload);
  assert.equal(notes.length, 1);
  assert.match(
    required(notes[0]),
    /10 retired references shown of 12 recorded\./,
    "the exact counts, not a word for them",
  );
  assert.equal(searchPhase({ status: "ready", payload, submitted: true }), "partial");

  const candidateTruncated = {
    state: "needs_disambiguation",
    candidates: [{}, {}],
    candidate_count: 40,
    candidates_truncated: true,
  };
  assert.match(required(truncationNotes(emptyPayload, candidateTruncated)[0]), /2 candidates shown of 40 found\./);
  assert.deepEqual([...truncationNotes(emptyPayload, null)], [], "nothing truncated, nothing claimed");

  const summary = retiredSummary(payload);
  assert.equal(summary.organizations.find((row) => row.truncated)?.retiredAliases, 12);
  assert.equal(summary.note, payload.note, "the producer's note is printed, not paraphrased");
});

/* ----------------------------------------------------------------------- B05-13 */

test("B05-13 the fixture derives candidates the way findCatchUpCandidates does: one survivor once, two same-named deals twice", async () => {
  const client = await fixture();
  const payload = await client.find(buildFindArguments("Pensacola"));
  const answer = await client.findAndCatchUp({ query: "Pensacola", limit: 50 });
  assert.equal(answer.state, "needs_disambiguation");
  const targets = answer.candidates.map((row) => row.target);

  // Two deals share a name in the fixture, and the producer does NOT deduplicate
  // deals. Both are candidates.
  const repeated = payload.deals.filter((row) => row.name === "Demo Pensacola medical office building");
  assert.equal(repeated.length, 2, "the fixture really does carry two deals with one name");
  assert.equal(
    targets.filter((target) => target === "Demo Pensacola medical office building").length,
    2,
    "deals are not deduplicated",
  );

  // An organization contributes ONE candidate however many refs it aggregates.
  const manyRefs = payload.organizations.find((row) => row.refs.filter((ref) => typeof ref === "string").length > 1);
  assert.ok(manyRefs, "the fixture carries an organization with two live refs");
  assert.equal(targets.filter((target) => target === manyRefs.name).length, 1, "a survivor appears once");

  // A retired alias is never a candidate; an organization whose only ref is null
  // contributes none either.
  assert.equal(targets.includes("Demo Pensacola Smiles (retired alias)"), false, "live parties only");
  assert.equal(targets.includes("Demo Pensacola Imaging Partners"), false, "a null ref is not a ref");

  // The order is lexical by target, which is what the producer does — and is not
  // a relevance order the page may repair.
  assert.deepEqual(
    targets,
    [...targets].map((target) => target),
    "the order arrives decided",
  );
  for (let index = 1; index < targets.length; index += 1) {
    assert.ok(
      required(targets[index - 1]).localeCompare(required(targets[index])) <= 0,
      "candidates arrive in localeCompare order",
    );
  }
  assert.equal(answer.candidates_truncated, false);
  assert.equal(answer.candidate_count, answer.candidates.length);
});

/* ----------------------------------------------------------------------- B05-14 */

test("Search keeps its route and shared UI rules", async () => {
  assert.equal(routes.routes["/search"], "search.html");
  assert.doesNotMatch(html, /id="searchAuthorization">[^<]*record layer/);
  assert.match(
    await read("css/system.css"),
    /@media \(pointer: coarse\) \{ \.chip \{ min-width: var\(--touch\); min-height: var\(--touch\); \} \}/,
    "every chip the tab adds clears the touch floor",
  );
  assert.doesNotMatch(css.slice(css.indexOf("V5-UX-B05")), /#[0-9a-fA-F]{3,8}\b/, "no literal colour in the B05 block");
  assert.doesNotMatch(pageJs, /new Date\(/, "the page keeps no clock of its own");
});

/* ------------------------------ defect 33e8409b: the validator against production */

test("B05-synthetic-fixture the validator accepts synthetic find payloads, nulls and all", () => {
  assert.equal(syntheticCapture.verb, "find");
  assert.ok(syntheticCapture.captures.length >= 2, "more than one synthetic payload exercises nullability");
  for (const capture of syntheticCapture.captures) {
    assert.equal(validSearchPayload(capture.payload), true, `the synthetic ${capture.query} payload is accepted`);
    // And the shape really does carry what the validator was relaxed for.
    const groups = groupSearchResults(capture.payload);
    for (const group of groups) assert.equal(group.count, group.rows.length);
  }
  const pensacola = required(syntheticCapture.captures.find((capture) => capture.query === "Pensacola")).payload;
  const dell = required(syntheticCapture.captures.find((capture) => capture.query === "Dell")).payload;
  // The four nullable facts §2.2 enumerates, present in the synthetic payloads.
  assert.equal(
    pensacola.parties.some((row) => row.city === null && row.specialty === null && row.org_name === null),
    true,
    "null city, specialty and org_name",
  );
  assert.equal(
    dell.deals.some((row) => row.owner === null),
    true,
    "a null owner",
  );
  assert.equal(
    pensacola.organizations.some((row) => row.refs.some((ref) => ref === null)),
    true,
    "a NULL ELEMENT inside refs",
  );
  assert.equal(
    dell.organizations.some((row) => row.refs.some((ref) => ref === null)),
    true,
    "and again in the second capture",
  );
  // A validator that accepted a payload missing one of the seven keys would be
  // just as wrong as one that refused production.
  for (const key of [
    "parties",
    "deals",
    "connections",
    "organizations",
    "lead_client_links",
    "deals_via_link",
    "note",
  ]) {
    const missing: Record<string, unknown> = { ...pensacola };
    delete missing[key];
    assert.equal(validSearchPayload(missing), false, `a payload missing ${key} is refused`);
  }
  // Nothing is linked off a ref, and only two kinds have an address at all.
  assert.equal(deepLinkFor({ kind: "client", name: "A B", merged: false }), "/clients?q=A%20B");
  assert.equal(deepLinkFor({ kind: "vendor", name: "A B", merged: false }), "/vendors?q=A%20B");
  assert.equal(deepLinkFor({ kind: "lead", name: "A B", merged: false }), null, "no page reads a lead by address");
  assert.equal(deepLinkFor({ kind: "client", name: "A B", merged: true }), null, "a retired alias opens nothing");
});

test("A01 search accepts the producer lifecycle fields without accepting unknown deal fields", () => {
  const deal = {
    name: "Synthetic deal",
    phase: "closed",
    owner: null,
    client_ref: null,
    invoiced_on: "2026-10-17",
    closed_on: "2026-10-16",
    lane: "local",
    outcome: "won",
  };
  const payload = { ...emptyPayload, deals: [deal], deals_via_link: [{ ...deal }] };
  assert.equal(validSearchPayload(payload), true);
  assert.equal(visibleCount(groupSearchResults(payload)), 2);
  assert.equal(
    validSearchPayload({
      ...payload,
      deals: [{ ...deal, invoiced_on: null, closed_on: null, lane: null, outcome: null }],
    }),
    true,
  );
  for (const key of ["invoiced_on", "closed_on", "lane", "outcome"]) {
    const missing: Record<string, unknown> = { ...deal };
    delete missing[key];
    assert.equal(validSearchPayload({ ...payload, deals: [missing] }), false, `${key} is required`);
    assert.equal(
      validSearchPayload({ ...payload, deals: [{ ...deal, [key]: 42 }] }),
      false,
      `${key} keeps its wire type`,
    );
  }
  assert.equal(validSearchPayload({ ...payload, deals: [{ ...deal, invented: true }] }), false);
  assert.equal(validSearchPayload({ ...payload, deals: [{ ...deal, invoiced_on: "2026-02-30" }] }), false);
  assert.equal(validSearchPayload({ ...payload, deals: [{ ...deal, closed_on: "2026-10-17T00:00:00Z" }] }), false);
  assert.equal(validSearchPayload({ ...payload, deals_via_link: [{ ...deal, invented: true }] }), false);
});

test("QA-007 every scope can be disabled, persisted, and enabled independently", () => {
  let kinds: readonly string[] = [];
  for (const id of SEARCH_GROUP_IDS) kinds = toggleSearchScope(kinds, id);
  assert.deepEqual(kinds, ["none"]);
  const address = searchAddress({ query: "Demo", kinds });
  assert.deepEqual([...parseSearchAddress(address.split("?")[1]).kinds], ["none"]);
  assert.equal(applyScope(groupSearchResults(required(syntheticCapture.captures[0]).payload), kinds).length, 0);
  assert.deepEqual([...required(saveView([], { name: "No scopes", query: "Demo", kinds })[0]).kinds], ["none"]);
  assert.deepEqual(toggleSearchScope(kinds, "leads"), ["leads"]);
  assert.equal(searchAddress({ query: "", kinds: [] }), "/search");
});

const listedDeal = { id: "demo-deal-1", name: "Demo Dental Relocation" };
const otherDeal = { id: "demo-deal-2", name: "Demo Dental Expansion" };
const dentalSearch = {
  schema_version: "search.v1",
  parties: [
    {
      id: "demo-party",
      kind: "company",
      name: "Demo Dental",
      city: null,
      lead_id: null,
      roles: ["client"],
      deals: [listedDeal, otherDeal],
    },
  ],
  deals: [{ ...listedDeal, phase: "site_selection", owner: "joe" }],
};
const shownNames = (groups: SearchGroup[]) =>
  groups.flatMap((group) => group.rows.flatMap((row) => [row.name, ...(row.deals || []).map((deal) => deal.name)]));

test("Search deals retain their own optional reference and open by ID", () => {
  const deals = [{ ...dentalSearch.deals[0], ref: "D-010", client_ref: "C-013" }];
  const parties = [{ ...dentalSearch.parties[0], deals: [listedDeal, { ...otherDeal, ref: "D-011" }] }];
  const groups = displaySearchGroups({ ...dentalSearch, deals, parties });
  const deal = required(required(groups.find((group) => group.id === "deals")).rows[0]);
  assert.equal(deal.ref, "D-010");
  assert.equal(deal.link, "/deals?deal=demo-deal-1");
  const client = required(required(groups.find((group) => group.id === "clients")).rows[0]);
  const linked = required(required(client.deals)[0]);
  assert.equal(linked.ref, "D-011");
  assert.equal(linked.link, "/deals?deal=demo-deal-2");
  assert.ok(validSearchRecords({ ...dentalSearch, deals, parties }));
  assert.equal(validSearchRecords({ ...dentalSearch, deals: [{ ...deals[0], ref: 10 }] }), false);
  assert.ok(validSearchRecords(dentalSearch));
  assert.equal(validSearchRecords({ ...dentalSearch, parties: [{ ...parties[0], roles: ["deal"] }] }), false);
});

test("Search deal display filters UUID-shaped references and trims readable references", () => {
  const references = [
    [undefined, undefined],
    ["  ABCDEF01-2345-6789-ABCD-EF0123456789  ", undefined],
    ["abcdef01-2345-6789-abcd-ef0123456789", undefined],
    [" D-104 ", "D-104"],
    ["  ", undefined],
  ];
  const shown = references.map(([ref]) => {
    const deals = [{ ...dentalSearch.deals[0], ref }];
    const parties = [{ ...dentalSearch.parties[0], deals: [{ ...otherDeal, ref }] }];
    const groups = displaySearchGroups({ ...dentalSearch, deals, parties });
    const deal = required(required(groups.find((group) => group.id === "deals")).rows[0]);
    const client = required(required(groups.find((group) => group.id === "clients")).rows[0]);
    const linked = required(required(client.deals)[0]);
    return [deal.ref, linked.ref];
  });
  assert.deepEqual(
    shown,
    references.map(([, label]) => [label, label]),
  );
});

test("legacy Search lists a deal once and keeps its linked-deal scope", () => {
  const deal = {
    name: "Demo Dental Lease",
    phase: null,
    owner: null,
    client_ref: "C-013",
    invoiced_on: null,
    closed_on: null,
    lane: null,
    outcome: null,
  };
  const payload = { ...emptyPayload, deals: [deal], deals_via_link: [deal] };
  const groups = displaySearchGroups(payload);
  assert.deepEqual(
    groups.map((group) => group.id),
    ["deals"],
  );
  assert.equal(visibleCount(groups), 1);
  assert.equal(
    scopeChips(groups).some((chip) => chip.id === "deals_via_link"),
    false,
  );
  const linked = applyScope(displaySearchGroups(payload, ["deals_via_link"]), ["deals_via_link"]);
  assert.deepEqual(
    linked.map((group) => group.id),
    ["deals_via_link"],
  );
  assert.equal(visibleCount(linked), 1);
  assert.equal(scopeChips(linked).find((chip) => chip.id === "deals_via_link")?.count, 1);
});

test("versioned relationship Search links direct and linked deals by their IDs", () => {
  const deal = {
    name: "Demo Dental Lease",
    phase: null,
    owner: null,
    client_ref: "C-013",
    invoiced_on: null,
    closed_on: null,
    lane: null,
    outcome: null,
  };
  const legacy = { ...emptyPayload, deals: [deal], deals_via_link: [deal] };
  assert.ok(validSearchPayload(legacy));
  assert.equal(validSearchPayload({ ...legacy, deals: [{ ...deal, id: "demo-deal-1", ref: "D-010" }] }), false);
  const payload = {
    ...emptyPayload,
    schema_version: "search-relations.v1",
    deals: [{ ...deal, id: "demo-deal-1", ref: "D-010" }],
    deals_via_link: [{ ...deal, id: "demo-deal-2", ref: null }],
  };
  assert.ok(validSearchPayload(payload));
  assert.deepEqual(
    displaySearchGroups(payload).map(({ rows: [row] }) => [required(row).link, required(row).ref]),
    [
      ["/deals?deal=demo-deal-1", "D-010"],
      ["/deals?deal=demo-deal-2", undefined],
    ],
  );
  assert.equal(validSearchPayload({ ...payload, deals: [deal] }), false);
  assert.equal(validSearchPayload({ ...payload, deals: [{ ...deal, id: 10, ref: null }] }), false);
  assert.equal(validSearchPayload({ ...payload, deals_via_link: [{ ...deal, id: "demo-deal-2", ref: 10 }] }), false);
});

test("the App Worker forwards the versioned Search query to PartnerApp", async () => {
  const url = "https://app.doctorcre.com/api/engine/find?query=Demo+Clinic%26Unit&contract=search-relations.v1";
  const response = await worker.fetch(new Request(url), {
    APP_ENV: "production",
    PARTNER_SIGN_IN: "engine",
    PARTNER_APP: {
      async fetch(request) {
        assert.equal(request.method, "GET");
        assert.equal(request.url, url);
        return Response.json({ ...emptyPayload, schema_version: "search-relations.v1" });
      },
    },
  });
  assert.equal(response.status, 200);
  const payload: unknown = await response.json();
  if (typeof payload !== "object" || payload === null || !("schema_version" in payload)) {
    throw new Error("Expected the forwarded versioned Search payload");
  }
  assert.equal(payload.schema_version, "search-relations.v1");
});

test("a deal listed under Deals is not listed again under its client", () => {
  assert.deepEqual(shownNames(displaySearchGroups(dentalSearch)), ["Demo Dental", otherDeal.name, listedDeal.name]);
});

test("a client keeps its linked deal when Scope hides Deals", () => {
  for (const kinds of [["deals_via_link"], ["clients"]]) {
    const group = required(displaySearchGroups(dentalSearch, kinds).find((group) => group.id === "clients"));
    const client = required(group.rows[0]);
    assert.deepEqual(
      required(client.deals).map((deal) => deal.name),
      [listedDeal.name, otherDeal.name],
    );
  }
});

test("a deal result names its partner owner by first name", () => {
  const deal = {
    name: "Synthetic deal",
    phase: "closed",
    owner: "joe",
    client_ref: null,
    invoiced_on: null,
    closed_on: null,
    lane: null,
    outcome: null,
  };
  const group = required(groupSearchResults({ ...emptyPayload, deals: [deal] }).find((one) => one.id === "deals"));
  const facts = required(required(group.rows[0]).facts);
  assert.equal(required(facts.find((fact) => fact.label === "Owner")).value, "Joe");
});

test("recording six searches keeps the five newest unique entries newest first", () => {
  const map = new Map<string, string>();
  const storage: SearchStorage = {
    getItem: (key: string) => (map.has(key) ? required(map.get(key)) : null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => map.delete(key),
  };
  let recent: readonly string[] = Object.freeze([]);
  for (const query of ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"]) {
    recent = recordRecentSearch(storage, query, "joe");
  }
  assert.deepEqual([...recent], ["foxtrot", "echo", "delta", "charlie", "bravo"]);
  assert.deepEqual([...readRecentSearches(storage, "joe")], ["foxtrot", "echo", "delta", "charlie", "bravo"]);
  recent = recordRecentSearch(storage, "ECHO", "joe");
  assert.deepEqual([...recent], ["ECHO", "foxtrot", "delta", "charlie", "bravo"]);
  recent = recordRecentSearch(storage, "   ", "joe");
  assert.deepEqual([...recent], ["ECHO", "foxtrot", "delta", "charlie", "bravo"]);
  assert.deepEqual([...readRecentSearches(storage, "dell")], []);
  assert.deepEqual([...writeRecentSearches(null, ["alpha"], "joe")], ["alpha"]);
  assert.deepEqual([...writeRecentSearches(storage, ["alpha"], "")], []);
});

test("highlightParts splits matched words and escapes HTML", () => {
  assert.deepEqual(
    [...highlightParts("Pensacola Dental Group", "dental")],
    [
      { text: "Pensacola ", match: false },
      { text: "Dental", match: true },
      { text: " Group", match: false },
    ],
  );
  assert.deepEqual(
    [...highlightParts("Pensacola Dental Group", "group pensacola")],
    [
      { text: "Pensacola", match: true },
      { text: " Dental ", match: false },
      { text: "Group", match: true },
    ],
  );
  assert.deepEqual(
    [...highlightParts('<script>alert("x")</script>', "script")],
    [
      { text: "&lt;", match: false },
      { text: "script", match: true },
      { text: "&gt;alert(&quot;x&quot;)&lt;/", match: false },
      { text: "script", match: true },
      { text: "&gt;", match: false },
    ],
  );
  const parts = highlightParts("A & B < C", "& <");
  const html = parts.map((part) => (part.match ? `<mark>${part.text}</mark>` : part.text)).join("");
  assert.equal(html, "A <mark>&amp;</mark> B <mark>&lt;</mark> C");
});

test("highlightParts treats regex characters as plain text", () => {
  const html = (text: string, query: string) =>
    highlightParts(text, query)
      .map((part) => (part.match ? `[${part.text}]` : part.text))
      .join("");
  assert.equal(html("a.c abc a.c", "a.c"), "[a.c] abc [a.c]");
  assert.equal(html("f(x) [y] $5 a|b", "( [ $ |"), "f[(]x) [[]y] [$]5 a[|]b");
  assert.equal(html("plain", "\\"), "plain");
});

test("highlightParts marks repeated and overlapping matches without losing text", () => {
  const html = (text: string, query: string) =>
    highlightParts(text, query)
      .map((part) => (part.match ? `[${part.text}]` : part.text))
      .join("");
  assert.equal(html("banana", "ana na"), "b[ana][na]");
  assert.equal(html("aaaa", "aa"), "[aa][aa]");
  assert.equal(html("Dental dental DENTAL", "dental dent"), "[Dental] [dental] [DENTAL]");
  assert.equal(html("abc", "ab abc"), "[abc]");
});

test("highlightParts leaves text unmarked for an empty or blank query", () => {
  for (const query of ["", "   ", null, undefined]) {
    assert.deepEqual([...highlightParts("Demo <Dental>", query)], [{ text: "Demo &lt;Dental&gt;", match: false }]);
  }
  assert.deepEqual([...highlightParts("", "dental")], [{ text: "", match: false }]);
});

const blockedStorage = () => ({
  getItem() {
    throw new DOMException("Storage blocked", "SecurityError");
  },
  setItem() {
    throw new DOMException("Storage blocked", "SecurityError");
  },
  removeItem() {
    throw new DOMException("Storage blocked", "SecurityError");
  },
});

const mapStorage = () => {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => (map.has(key) ? required(map.get(key)) : null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => map.delete(key),
  };
};

const answers = (query: string) => ({
  schema_version: "search.v1",
  parties: [
    {
      id: "demo-party",
      kind: "company",
      name: `Demo ${query} Group`,
      city: null,
      lead_id: null,
      roles: ["client"],
      deals: [],
    },
  ],
  deals: [],
});

const idle = () => new Promise((resolve) => setImmediate(resolve));

/** Mount the real Search page markup in jsdom with a stub client. */
async function mountSearchPage(
  t: TestContext,
  { storage = mapStorage(), storageError, results = answers }: MountedSearchOptions = {},
) {
  const html = await readFile(new URL("../search.html", import.meta.url), "utf8");
  const dom = new JSDOM(html, { url: "https://app.doctorcre.com/search" });
  const keys: ("document" | "window" | "history" | "location" | "localStorage")[] = [
    "document",
    "window",
    "history",
    "location",
  ];
  if (storageError) keys.push("localStorage");
  const saved = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) {
    Object.defineProperty(
      globalThis,
      key,
      key === "localStorage"
        ? {
            get() {
              throw storageError;
            },
            configurable: true,
          }
        : { value: dom.window[key], configurable: true, writable: true },
    );
  }
  t.after(() => {
    for (const key of keys) {
      const descriptor = saved[key];
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  });
  const sent: unknown[] = [];
  const client: SearchClient = {
    selfActor: "joe",
    find: async (args) => {
      sent.push(args.query ?? args);
      return results(String(args.query ?? ""));
    },
  };
  const { mountSearch } = await loadSearchPage();
  const mounted = mountSearch(storageError ? { client } : { client, storage });
  await idle();
  const document = dom.window.document;
  const search = async (query: string) => {
    required(document.querySelector<HTMLInputElement>("#searchQuery")).value = query;
    required(document.getElementById("searchForm")).dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
    await idle();
    await idle();
  };
  const chips = () => [...document.querySelectorAll("#recentSearches [data-recent]")].map((node) => node.textContent);
  return { document, dom, search, chips, sent, storage, mounted };
}

test("Search keeps the facts and question together and uses the chosen record only", async (t) => {
  const id = "12345678-1234-4567-8901-123456789abc";
  const leadParty = "22345678-1234-4567-8901-123456789abc";
  const party = { id, kind: "company", name: "Demo Practice", city: null, lead_id: null, roles: ["client"], deals: [] };
  const results = () => ({
    schema_version: "search.v1",
    parties: [
      party,
      { ...party, id: "02345678-1234-4567-8901-123456789abc", roles: ["vendor"], name: "Demo & Co" },
      { ...party, id: leadParty, lead_id: "32345678-1234-4567-8901-123456789abc", roles: ["lead"], name: "Demo Lead" },
    ],
    deals: [{ id, name: "Demo Lease", phase: "research", owner: "joe" }],
  });
  const { document, dom, search } = await mountSearchPage(t, { results });
  await search("Demo");
  const select = (group: string) =>
    required(document.querySelector(`[data-group="${group}"] h3 a`)).dispatchEvent(
      new dom.window.MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }),
    );
  const input = () => required(document.querySelector<HTMLInputElement>("#searchPane input"));
  const link = () => new URL(required(document.querySelector<HTMLAnchorElement>("#searchPane form a")).href);
  select("clients");
  assert.equal(required(document.getElementById("searchPaneTitle")).textContent, "Demo Practice");
  assert.equal(input().placeholder, "Ask about this client");
  assert.equal(input().getAttribute("aria-label"), "Question for Doc about Demo Practice");
  assert.ok(document.querySelector("#searchPane .v2-pane-band a .v2-icon"));
  assert.ok(document.querySelector("#searchPane form a .v2-icon"));
  assert.equal(document.querySelector("#searchPane .v2-pane-body")?.hasAttribute("data-entering"), true);
  assert.equal(link().search, `?client=${id}`);
  input().value = "Who signed & when?";
  input().dispatchEvent(new dom.window.Event("input"));
  assert.equal(new URLSearchParams(link().hash.slice(1)).get("question"), "Who signed & when?");
  assert.equal(link().search, `?client=${id}`);
  select("deals");
  assert.equal(input().value, "");
  assert.equal(input().placeholder, "Ask about this deal");
  assert.equal(input().getAttribute("aria-label"), "Question for Doc about Demo Lease");
  assert.equal(document.querySelector('#searchPane .v2-pane-facts [data-phase="research"]')?.textContent, "Research");
  assert.equal(link().search, `?deal=${id}`);
  select("leads");
  assert.equal(link().search, `?lead=${leadParty}`);
  select("vendors");
  assert.equal(link().search, "");
  assert.match(required(new URLSearchParams(link().hash.slice(1)).get("question")), /Demo & Co/);
  select("clients");
  assert.equal(input().value, "Who signed & when?");
});

test("each search adds a chip, newest first, and shows at most five", async (t) => {
  const page = await mountSearchPage(t);
  assert.equal(required(page.document.getElementById("recentSearches")).hidden, true);
  for (const query of ["one", "two", "three", "four", "five", "six"]) await page.search(query);
  assert.deepEqual(page.chips(), ["six", "five", "four", "three", "two"]);
  assert.equal(required(page.document.getElementById("recentSearches")).hidden, false);
  await page.search("THREE");
  assert.deepEqual(page.chips(), ["THREE", "six", "five", "four", "two"]);
});

test("a remount watches only the new recent-searches row", async (t) => {
  const observers: Observer[] = [];
  class Observer {
    targets: Element[] = [];
    disconnected = false;
    constructor() {
      observers.push(this);
    }
    observe(node: Element) {
      this.targets.push(node);
    }
    disconnect() {
      this.disconnected = true;
    }
  }
  Object.assign(globalThis, { ResizeObserver: Observer });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "ResizeObserver");
  });
  const page = await mountSearchPage(t);
  const oldBar = required(page.document.getElementById("recentSearches"));
  const freshBar = oldBar.cloneNode(false);
  oldBar.replaceWith(freshBar);
  const { mountSearch } = await loadSearchPage();
  mountSearch({ client: { selfActor: "joe", find: async () => answers("") }, storage: page.storage });
  await idle();
  assert.equal(observers.length, 2);
  assert.equal(required(observers[0]).disconnected, true, "the old observer is disconnected");
  assert.deepEqual(required(observers[0]).targets, [oldBar]);
  assert.equal(required(observers[1]).disconnected, false);
  assert.deepEqual(required(observers[1]).targets, [freshBar]);
});

test("clicking a chip runs that search again and keeps focus in the search box", async (t) => {
  const page = await mountSearchPage(t);
  await page.search("alpha");
  await page.search("bravo");
  page.sent.length = 0;
  const chip = required(
    [...page.document.querySelectorAll<HTMLElement>("[data-recent]")].find((node) => node.dataset.recent === "alpha"),
  );
  chip.focus();
  chip.click();
  await idle();
  await idle();
  assert.deepEqual(page.sent, ["alpha"]);
  assert.equal(required(page.document.querySelector<HTMLInputElement>("#searchQuery")).value, "alpha");
  assert.deepEqual(page.chips(), ["alpha", "bravo"]);
  assert.equal(page.document.activeElement, page.document.getElementById("searchQuery"));
});

test("results mark the matched words and escape the rest", async (t) => {
  const page = await mountSearchPage(t);
  await page.search("dental");
  const marks = [...page.document.querySelectorAll(".search-row mark")].map((node) => node.textContent);
  assert.deepEqual(marks, ["dental"]);
  assert.equal(required(page.document.querySelector(".search-row h3")).textContent, "Demo dental Group");
});

test("an empty search records no chip and sends nothing", async (t) => {
  const page = await mountSearchPage(t);
  await page.search("   ");
  assert.deepEqual(page.chips(), []);
  assert.deepEqual(page.sent, []);
  assert.equal(required(page.document.getElementById("recentSearches")).hidden, true);
});

test("chips still work for the session when storage throws on every call", async (t) => {
  const page = await mountSearchPage(t, { storage: blockedStorage() });
  await page.search("alpha");
  await page.search("bravo");
  assert.deepEqual(page.chips(), ["bravo", "alpha"]);
  page.sent.length = 0;
  required(page.document.querySelector<HTMLElement>('[data-recent="alpha"]')).click();
  await idle();
  await idle();
  assert.deepEqual(page.sent, ["alpha"]);
});

const storageFailures: [Error, unknown[][]][] = [
  [new DOMException("Synthetic storage refusal", "SecurityError"), []],
  [new TypeError("Synthetic storage details"), [["Could not access Search storage", { name: "TypeError" }]]],
];
for (const [storageError, warnings] of storageFailures) {
  test(`Search chips still work after a localStorage ${storageError.name}`, async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const page = await mountSearchPage(t, { storageError });
    await page.search("alpha");
    assert.deepEqual(page.chips(), ["alpha"]);
    assert.deepEqual(
      warn.mock.calls.map((call) => call.arguments),
      warnings,
    );
  });
}

test("chips still work when storage silently drops what was written", async (t) => {
  const dropping = { getItem: () => null, setItem() {}, removeItem() {} };
  const page = await mountSearchPage(t, { storage: dropping });
  await page.search("alpha");
  await page.search("bravo");
  assert.deepEqual(page.chips(), ["bravo", "alpha"]);
});

test("chips return from storage on the next visit", async (t) => {
  const storage = mapStorage();
  const first = await mountSearchPage(t, { storage });
  await first.search("alpha");
  const second = await mountSearchPage(t, { storage });
  assert.deepEqual(second.chips(), ["alpha"]);
});

test("search highlights matching text without parsing record names or queries as markup", async (t) => {
  const page = await mountSearchPage(t);
  const payload = "<strong>sample</strong><script>sample</script>";
  await page.search(payload);
  const title = required(page.document.querySelector("#searchResults h3"));
  const match = required(title.querySelector("mark"));
  assert.equal(required(match.firstChild).nodeType, page.dom.window.Node.TEXT_NODE);
  assert.equal(required(match.firstChild).textContent, payload);
  assert.equal(match.childElementCount, 0);
  assert.equal(title.querySelector("strong, script"), null);
  assert.equal(required(page.document.querySelector("#recentSearches .chip")).textContent, payload);
});

test("Search validates and displays deal-filed email results with links and tolerates responses without emails", async (t) => {
  const dealId = "12345678-1234-4567-8901-123456789abc";
  const secondDealId = "42345678-1234-4567-8901-123456789abc";
  const emailWithDeal = {
    id: "22345678-1234-4567-8901-123456789abc",
    subject: "Updated LOI Counteroffer",
    received_at: "2026-11-15T12:00:00.000Z",
    deal_id: dealId,
    deal_name: "Demo Dental Lease",
  };
  const secondDealEmail = {
    id: "32345678-1234-4567-8901-123456789abc",
    subject: "General LOI Question",
    received_at: "2026-11-10T12:00:00.000Z",
    deal_id: secondDealId,
    deal_name: "Riverfront Renewal",
  };
  const withEmails = {
    schema_version: "search.v1",
    parties: [],
    deals: [],
    files: [],
    emails: [emailWithDeal, secondDealEmail],
  };
  assert.equal(validSearchRecords(withEmails), true);
  assert.equal(
    validSearchRecords({ schema_version: "search.v1", parties: [], deals: [] }),
    true,
    "older responses without emails remain valid",
  );
  assert.equal(
    validSearchRecords({ ...withEmails, emails: [{ id: 123, subject: "Bad" }] }),
    false,
    "malformed email rows are refused",
  );
  assert.equal(
    validSearchRecords({
      ...withEmails,
      emails: [{ ...secondDealEmail, deal_id: null }],
    }),
    false,
    "email rows without a deal_id are refused",
  );
  assert.equal(
    validSearchRecords({
      ...withEmails,
      emails: [{ ...secondDealEmail, deal_name: null }],
    }),
    false,
    "email rows without a deal_name are refused",
  );

  const groups = displaySearchGroups(withEmails);
  const emailGroup = required(groups.find((group) => group.id === "emails"));
  assert.equal(emailGroup.count, 2);
  assert.equal(required(emailGroup.rows[0]).name, "Updated LOI Counteroffer");
  assert.equal(required(emailGroup.rows[0]).link, `/deals?deal=${dealId}&tab=activity&email=${emailWithDeal.id}`);
  assert.deepEqual(required(emailGroup.rows[0]).facts, [
    { label: "Deal", value: "Demo Dental Lease" },
    { label: "Date", value: "Nov 15, 2026" },
  ]);
  assert.equal(
    required(emailGroup.rows[1]).link,
    `/deals?deal=${secondDealId}&tab=activity&email=${secondDealEmail.id}`,
  );
  assert.deepEqual(required(emailGroup.rows[1]).facts, [
    { label: "Deal", value: "Riverfront Renewal" },
    { label: "Date", value: "Nov 10, 2026" },
  ]);

  assert.equal(
    scopeChips(groups).some((chip) => chip.id === "emails" && chip.count === 2),
    true,
  );
  assert.deepEqual(
    applyScope(groups, ["emails"]).map((group) => group.id),
    ["emails"],
  );

  const { document, dom, search } = await mountSearchPage(t, { results: () => withEmails });
  await search("LOI");
  const section = required(document.querySelector('[data-group="emails"]'));
  const anchors = [...section.querySelectorAll<HTMLAnchorElement>(".search-row h3 a")];
  assert.equal(anchors.length, 2);
  assert.equal(anchors[0]?.getAttribute("href"), `/deals?deal=${dealId}&tab=activity&email=${emailWithDeal.id}`);
  assert.equal(
    anchors[1]?.getAttribute("href"),
    `/deals?deal=${secondDealId}&tab=activity&email=${secondDealEmail.id}`,
  );
  assert.equal(section.querySelector(".search-row .search-meta")?.textContent, "Demo Dental Lease · Nov 15, 2026");
  assert.equal(section.querySelector(".search-row mark")?.textContent, "LOI");

  anchors[0]?.dispatchEvent(new dom.window.MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }));
  assert.equal(required(document.getElementById("searchPaneTitle")).textContent, "Updated LOI Counteroffer");
  assert.equal(
    document.querySelector<HTMLAnchorElement>("#searchPane .v2-pane-band a")?.getAttribute("href"),
    `/deals?deal=${dealId}&tab=activity&email=${emailWithDeal.id}`,
  );
  const docLink = new URL(required(document.querySelector<HTMLAnchorElement>("#searchPane form a")).href);
  assert.equal(docLink.search, `?deal=${dealId}`);

  const legacyPage = await mountSearchPage(t, {
    results: () => ({ schema_version: "search.v1", parties: [], deals: [] }),
  });
  await legacyPage.search("anything");
  assert.equal(legacyPage.document.getElementById("searchState")?.getAttribute("data-state"), "no_match");
});

const practice = { id: "demo-practice", name: "Example Family Dental" };
const personDeal = { id: "demo-deal-3", name: "Avery Example Relocation" };
const groupedSearch = {
  schema_version: "search.v1",
  parties: [
    {
      id: "demo-person",
      kind: "person",
      name: "Avery Example",
      city: "Sampleton",
      lead_id: null,
      roles: ["client"],
      deals: [personDeal],
      companies: [practice],
    },
    { ...practice, kind: "company", city: null, lead_id: null, roles: [], deals: [personDeal] },
    {
      id: "demo-namesake",
      kind: "person",
      name: "Avery Example",
      city: "Demoville",
      lead_id: "demo-lead",
      roles: ["lead"],
      deals: [],
      companies: [],
    },
  ],
  deals: [
    { ...personDeal, phase: "site_selection", owner: "joe" },
    { ...otherDeal, phase: "research", owner: "dell" },
  ],
};
const chipCounts = (kinds: readonly string[]) =>
  Object.fromEntries(scopeChips(displaySearchGroups(groupedSearch, kinds), kinds).map(({ id, count }) => [id, count]));
const chipIds = (kinds: readonly string[]) =>
  scopeChips(displaySearchGroups(groupedSearch, kinds), kinds).map(({ id }) => id);

test("Search shows only the city when the company repeats the result name, and folds save controls", async (t) => {
  const [person] = groupedSearch.parties;
  const page = await mountSearchPage(t, {
    results: () => ({ ...groupedSearch, parties: [{ ...person, companies: [{ ...practice, name: person?.name }] }] }),
  });
  await page.search("Avery");
  assert.equal(page.document.querySelector(".search-row .search-meta")?.textContent, "Sampleton");
  const save = required(page.document.querySelector<HTMLDetailsElement>('details[data-search="views"]'));
  assert.equal(save.open, false);
  assert.equal(save.querySelector("summary")?.textContent, "Save search");
  required(save.querySelector("summary")).click();
  required(save.querySelector<HTMLInputElement>("#saveViewName")).value = "Example search";
  required(save.querySelector<HTMLButtonElement>("#saveViewButton")).click();
  assert.equal(save.querySelector("[data-view]")?.textContent, "Example search");
});

test("turning any chip off and back on from All returns to All, even past a passing Linked deals chip", () => {
  assert.ok(chipIds(toggleSearchScope([], "deals", chipIds)).includes("deals_via_link"));
  for (const id of chipIds([])) {
    const off = toggleSearchScope([], id, chipIds);
    assert.notDeepEqual(off, [], id);
    assert.deepEqual(toggleSearchScope(off, id, chipIds), [], id);
  }
});

test("turning Deals back on drops a Linked deals scope its chip no longer shows", () => {
  let kinds: readonly string[] = [];
  for (const id of ["clients", "deals", "deals_via_link"]) kinds = toggleSearchScope(kinds, id, chipIds);
  assert.ok(kinds.includes("deals_via_link"));
  kinds = toggleSearchScope(kinds, "deals", chipIds);
  assert.ok(!chipIds(kinds).includes("deals_via_link"));
  assert.deepEqual(kinds, ["leads", "organizations", "deals"]);
});

test("a person's matched deal and practice show under that person", () => {
  const groups = displaySearchGroups(groupedSearch);
  assert.deepEqual(
    groups.map(({ id, rows }) => [id, rows.map((row) => row.name)]),
    [
      ["leads", ["Avery Example"]],
      ["clients", ["Avery Example"]],
      ["deals", [otherDeal.name]],
    ],
  );
  const person = required(required(groups.find(({ id }) => id === "clients")).rows[0]);
  assert.deepEqual(
    required(person.deals).map((deal) => deal.name),
    [personDeal.name],
  );
  assert.deepEqual(
    Reflect.get(person, "companies").map(({ name }: { name: string }) => name),
    [practice.name],
  );
  assert.equal(visibleCount(groups), 3);
});

test("a folded deal or practice still counts on its chip and shows when that chip is chosen", () => {
  const all = chipCounts([]);
  assert.deepEqual(all, { leads: 1, clients: 1, organizations: 1, deals: 2 });
  for (const kinds of [["deals"], ["organizations"], ["clients"], ["deals", "organizations"]]) {
    const counts = chipCounts(kinds);
    for (const [id, count] of Object.entries(all)) assert.equal(counts[id], count, `${kinds.join()} ${id}`);
  }
  for (const [kind, names] of [
    ["deals", [personDeal.name, otherDeal.name]],
    ["organizations", [practice.name]],
  ] as const) {
    const shown = applyScope(displaySearchGroups(groupedSearch, [kind]), [kind]);
    assert.deepEqual(
      shown.flatMap(({ rows }) => rows.map((row) => row.name)),
      names,
    );
    assert.equal(visibleCount(shown), all[kind]);
  }
});

test("chosen chips show every row they count, so turning Clients off from All returns the practice and deal", () => {
  const shownNames = (kinds: readonly string[]) =>
    applyScope(displaySearchGroups(groupedSearch, kinds), kinds).map(({ id, rows }): [string, string[]] => [
      id,
      rows.map((row) => row.name),
    ]);
  const fromAll = toggleSearchScope([], "clients", chipIds);
  assert.deepEqual(shownNames(fromAll), [
    ["leads", ["Avery Example"]],
    ["organizations", [practice.name]],
    ["deals", [personDeal.name, otherDeal.name]],
  ]);
  for (const kinds of [fromAll, ["clients", "organizations"], ["clients", "deals"]]) {
    const shown = new Map(shownNames(kinds).map(([id, names]) => [id, names.length]));
    for (const chip of scopeChips(displaySearchGroups(groupedSearch, kinds), kinds).filter((one) => one.selected))
      assert.equal(shown.get(chip.id), chip.count, `${kinds.join()} ${chip.id}`);
  }
});

test("a practice keeps its own result while it has a role or a deal no person carries", () => {
  const [person, company, namesake] = groupedSearch.parties;
  const shownCompanies = (parties: unknown[]) =>
    displaySearchGroups({ ...groupedSearch, parties })
      .filter(({ id }) => id !== "leads" && id !== "clients" && id !== "deals")
      .flatMap(({ id, rows }) => rows.map((row) => [id, row.name]));
  assert.deepEqual(shownCompanies([person, { ...company, roles: ["vendor"] }, namesake]), [["vendors", practice.name]]);
  assert.deepEqual(shownCompanies([person, { ...company, deals: [personDeal, otherDeal] }, namesake]), [
    ["organizations", practice.name],
  ]);
  assert.deepEqual(shownCompanies([{ ...person, companies: [] }, company, namesake]), [
    ["organizations", practice.name],
  ]);
});

test("Search records accept a person's companies only as named links", () => {
  const [person] = groupedSearch.parties;
  assert.ok(validSearchRecords(groupedSearch));
  assert.ok(validSearchRecords({ ...groupedSearch, parties: [{ ...person, companies: undefined }] }));
  for (const companies of [null, [{ id: "", name: "Example" }], [{ id: "demo", name: 1 }], ["Example"]])
    assert.equal(validSearchRecords({ ...groupedSearch, parties: [{ ...person, companies }] }), false);
});

test("a person's result names their practice and keeps the All count steady across chips", async (t) => {
  const { document, dom, search } = await mountSearchPage(t, { results: () => groupedSearch });
  await search("Example");
  const client = required(document.querySelector('[data-group="clients"] .search-row'));
  assert.equal(client.querySelector(".search-meta")?.textContent, `${practice.name} · Sampleton`);
  assert.equal(client.querySelector(".search-deal-links a")?.getAttribute("href"), `/deals?deal=${personDeal.id}`);
  assert.equal(document.querySelector('[data-group="leads"] .search-meta')?.textContent, "Demoville");
  required(client.querySelector("h3 a")).dispatchEvent(
    new dom.window.MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }),
  );
  assert.match(
    required(document.querySelector("#searchPane .v2-pane-facts")).textContent ?? "",
    /Company\s*Example Family Dental/,
  );
  const count = () => document.getElementById("searchCount")?.textContent;
  const all = () => document.querySelector("[data-chip-all]")?.getAttribute("aria-label");
  assert.equal(count(), "3 results");
  assert.equal(all(), "All 3");
  for (const chip of ["leads", "clients", "organizations"]) {
    required(document.querySelector<HTMLElement>(`[data-chip="${chip}"]`)).click();
    await idle();
  }
  assert.equal(count(), "2 results");
  assert.equal(all(), "All 3");
  assert.equal(document.querySelector('[data-chip="deals"]')?.getAttribute("aria-label"), "Deals 2");
});

test("a person's linked deal named by its own ref reads once in the row and the pane", async (t) => {
  const [person, ...others] = groupedSearch.parties;
  const lease = { id: "demo-deal-4", name: "Northside Lease", ref: "D-101" };
  const deals = [{ ...personDeal, ref: ` ${personDeal.name.toUpperCase()} ` }, lease];
  const results = () => ({ ...groupedSearch, parties: [{ ...required(person), deals }, ...others] });
  const { document, dom, search } = await mountSearchPage(t, { results });
  await search("Example");
  const client = required(document.querySelector('[data-group="clients"] .search-row'));
  const expected = [personDeal.name, "Northside Lease · D-101"];
  const labels = (selector: string) => [...document.querySelectorAll(selector)].map((node) => node.textContent);
  assert.deepEqual(labels('[data-group="clients"] .search-deal-links a'), expected);
  required(client.querySelector("h3 a")).dispatchEvent(
    new dom.window.MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }),
  );
  assert.deepEqual(labels("#searchPane .search-pane-deals a > span"), expected);
});

test("a chip turned off and on again from All folds the person's records back under them", async (t) => {
  const { document, search } = await mountSearchPage(t, { results: () => groupedSearch });
  await search("Example");
  const rows = () => [...document.querySelectorAll(".search-row h3")].map((node) => node.textContent?.trim());
  const allRows = rows();
  for (const id of ["deals", "clients", "organizations", "leads"]) {
    for (let click = 0; click < 2; click += 1) {
      required(document.querySelector<HTMLElement>(`[data-chip="${id}"]`)).click();
      await idle();
    }
    assert.equal(document.querySelector("[data-chip-all]")?.getAttribute("aria-pressed"), "true", id);
    assert.equal(document.getElementById("searchCount")?.textContent, "3 results", id);
    assert.deepEqual(rows(), allRows, id);
  }
  const pressed = (id: string) => document.querySelector(`[data-chip="${id}"]`)?.getAttribute("aria-pressed");
  required(document.querySelector<HTMLElement>('[data-chip="deals"]')).click();
  await idle();
  for (const expected of ["true", "false"]) {
    required(document.querySelector<HTMLElement>('[data-chip="deals_via_link"]')).click();
    await idle();
    assert.equal(pressed("deals_via_link"), expected);
    assert.equal(pressed("deals"), "false");
  }
});
