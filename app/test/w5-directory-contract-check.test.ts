import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { clientTileGroupOf } from "../../shared/directory.ts";
import { activityState } from "../src/ui/js/record-activity-model.ts";
import { createDirectoryWorkspace } from "../src/ui/js/workspace-business.ts";
import {
  defaultQuery,
  needsListTypeCountsReload,
  listRequestUrl as requestUrl,
  type VendorConversationEntry,
  validListPayload as validList,
  validRecordPayload,
} from "../src/ui/js/workspace-business-model.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";
import { openDom } from "./jsdom-harness.ts";

type Dataset = "clients" | "vendors";
type Query = {
  dataset: Dataset;
  owner: string;
  territory: string;
  sort: string;
  quiet?: string;
  all: string;
  status?: string;
  tab?: string;
  tile?: string;
  relationship?: string;
};
type ViewState = { query: Query; recordId: string | null; recordView?: string | null };
type Entry = VendorConversationEntry & { summary: string; when: string | null };
type WorkspaceRow = Parameters<ReturnType<typeof createDirectoryWorkspace>["rowHtml"]>[1];
type Introduction = NonNullable<NonNullable<WorkspaceRow["relationship"]>["introductions"]>[number];
type Relationship = {
  last_contacted_at: string | null;
  recent_entries: Entry[];
  introductions: Introduction[];
};
type DirectoryRecord = {
  id: string;
  ref: string;
  name: string;
  owner_label?: string;
  relationship?: Relationship;
  vertical?: string | null;
  is_national_account?: boolean;
  client_tile_group?: string | null;
};
type DirectoryRow = DirectoryRecord & { updated_at: string };
type ListReply = Record<string, unknown> & {
  rows: DirectoryRow[];
  source: { valid_until: string };
  query: Record<string, unknown>;
  page: number;
  total: number;
  page_count: number;
};
type RecordReply = Record<string, unknown> & {
  record: DirectoryRecord;
  viewer: string;
  source: { observed_at: string };
};
type Tile = { key: string; label: string; count: number; place: Record<string, string> };
type Mix = { total: number; open_deal: number; past_client: number; no_deal_yet: number };
type ClientTileCounts = {
  all: Mix;
  national_accounts: Mix & { accounts: number };
  practice_types: (Mix & { practice_type: string })[];
  not_set: Mix;
};
type ClientCounts = ClientTileCounts & { national: ClientTileCounts };
type VendorCount = { count: number; relationship: Record<string, number> };
type VendorCounts = {
  all: VendorCount;
  no_category: VendorCount;
  categories: (VendorCount & { slug: string; label: string })[];
};
type DirectoryModel = {
  validRecordPayload: typeof validRecordPayload;
  chosenRelationships(query: Query): string[];
  clientTile(row: Pick<DirectoryRow, "client_tile_group" | "is_national_account" | "vertical">): string | null;
  clientTiles(counts: ClientCounts): (Tile & { mix: Omit<Mix, "total"> })[];
  echoesQuery(payload: unknown, query: Query): boolean;
  filterChips(query: Query): { key: string; reset: string }[];
  holdsWholeList(payload: ListReply): boolean;
  isPracticeTile(query: Query): boolean;
  listRequestUrl(query: Query): string;
  practiceTileAnswer(base: ListReply, answers: ListReply[], tile: string): ListReply;
  practiceTileTypes(counts: ClientCounts, tile: string): string[];
  practiceTypeTile(practiceType: string | null): string | null;
  relationshipCounts(rows: DirectoryRow[]): Record<string, number>;
  relationshipValid(value: unknown): boolean;
  sameQuery(left: Query, right: Query): boolean;
  showsClientTiles(query: Query | undefined): boolean;
  showsVendorTiles(query: Query | undefined): boolean;
  splitClientTiles<T extends Tile>(tiles: T[]): { populated: T[]; empty: T[] };
  tilesFrom(dataset: "clients", list: unknown, national: unknown): ClientCounts | null;
  tilesRequestUrls(query: Query): string[];
  toggledRelationship(query: Query, key: string): string;
  validListPayload(payload: unknown, dataset: Dataset): boolean;
  parseViewState(path: string, search: string): ViewState | null;
  vendorsInSeveralCategories(summary: {
    all: { count: number };
    no_category: { count: number };
    categories: { count: number }[];
  }): boolean;
  vendorTileMix(relationship: Record<string, number>): {
    pipeline: { key: string; n: number }[];
    held: { key: string; n: number }[];
  };
  vendorTiles(counts: VendorCounts): Tile[];
  viewHref(query: Query, recordId?: string | null, options?: { recordView?: string | null }): string;
  defaultQuery(dataset: Dataset): Query;
  sourceIsFresh(source: unknown, dataset: Dataset, now: () => number): boolean;
  listPhase(phase: { status: string; payload: ListReply; query: Query; dataset: Dataset; now: () => number }): string;
  freshnessSignature(payload: ListReply, dataset: Dataset, now: () => number): string;
  accountCountsUrl(owner?: string): string;
  accountsFrom(payload: unknown): unknown;
};

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value");
  return value;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function isEntry(value: unknown): value is Entry {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.kind === "string" &&
    typeof value.summary === "string" &&
    (value.when === null || typeof value.when === "string")
  );
}
function isRelationship(value: unknown): value is Relationship {
  return (
    isRecord(value) &&
    (value.last_contacted_at === null || typeof value.last_contacted_at === "string") &&
    Array.isArray(value.recent_entries) &&
    value.recent_entries.every(isEntry) &&
    Array.isArray(value.introductions) &&
    value.introductions.every(
      (entry: unknown) =>
        isRecord(entry) &&
        typeof entry.id === "string" &&
        typeof entry.kind === "string" &&
        typeof entry.from_name === "string" &&
        typeof entry.to_name === "string",
    )
  );
}
function isDirectoryRecord(value: unknown): value is DirectoryRecord {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.ref === "string" &&
    typeof value.name === "string" &&
    (value.relationship === undefined || isRelationship(value.relationship))
  );
}
function isDirectoryRow(value: unknown): value is DirectoryRow {
  return isDirectoryRecord(value) && "updated_at" in value && typeof value.updated_at === "string";
}
function isListReply(value: Record<string, unknown>): value is ListReply {
  return (
    Array.isArray(value.rows) &&
    value.rows.every(isDirectoryRow) &&
    isRecord(value.source) &&
    typeof value.source.valid_until === "string" &&
    isRecord(value.query) &&
    typeof value.page === "number" &&
    typeof value.total === "number" &&
    typeof value.page_count === "number"
  );
}
function listFixture(url: string): ListReply {
  const value = directoryFixture(url);
  if (!isListReply(value)) throw new Error("Expected a directory list fixture");
  return value;
}
function isRecordReply(value: Record<string, unknown>): value is RecordReply {
  return (
    isDirectoryRecord(value.record) &&
    typeof value.viewer === "string" &&
    isRecord(value.source) &&
    typeof value.source.observed_at === "string"
  );
}
function recordFixture(url: string): RecordReply {
  const value = directoryFixture(url);
  if (!isRecordReply(value)) throw new Error("Expected a directory record fixture");
  return value;
}
const modelFunctions: readonly (keyof DirectoryModel)[] = [
  "chosenRelationships",
  "clientTile",
  "clientTiles",
  "echoesQuery",
  "filterChips",
  "holdsWholeList",
  "isPracticeTile",
  "listRequestUrl",
  "practiceTileAnswer",
  "practiceTileTypes",
  "practiceTypeTile",
  "relationshipCounts",
  "relationshipValid",
  "sameQuery",
  "showsClientTiles",
  "showsVendorTiles",
  "splitClientTiles",
  "tilesFrom",
  "tilesRequestUrls",
  "toggledRelationship",
  "validListPayload",
  "parseViewState",
  "vendorsInSeveralCategories",
  "vendorTileMix",
  "vendorTiles",
  "viewHref",
  "defaultQuery",
  "sourceIsFresh",
  "listPhase",
  "freshnessSignature",
  "accountCountsUrl",
  "accountsFrom",
  "validRecordPayload",
];
function isDirectoryModel(value: unknown): value is DirectoryModel {
  return isRecord(value) && modelFunctions.every((name) => typeof value[name] === "function");
}
const directoryModel: unknown = await import(import.meta.resolve("../src/ui/js/workspace-business-model.ts"));
if (!isDirectoryModel(directoryModel)) throw new Error("Missing directory model functions");
const model = directoryModel;
const {
  chosenRelationships,
  clientTile,
  clientTiles,
  echoesQuery,
  filterChips,
  holdsWholeList,
  isPracticeTile,
  listRequestUrl,
  practiceTileAnswer,
  practiceTileTypes,
  practiceTypeTile,
  relationshipCounts,
  relationshipValid,
  sameQuery,
  showsClientTiles,
  showsVendorTiles,
  splitClientTiles,
  tilesFrom,
  tilesRequestUrls,
  toggledRelationship,
  validListPayload,
  parseViewState,
  vendorsInSeveralCategories,
  vendorTileMix,
  vendorTiles,
  viewHref,
} = model;

test("W5 validates the complete partnership payload and rejects malformed evidence before rendering", () => {
  const list = listFixture("http://demo.example/api/v1/business/vendors");
  assert.equal(validListPayload(list, "vendors"), true);
  const record = recordFixture(`http://demo.example/api/v1/business/vendors/${required(list.rows[0]).id}`);
  assert.equal(validRecordPayload(record, "vendors"), true);
  const stats = required(required(list.rows[0]).relationship);
  for (const patch of [
    { win_rate: 2 },
    { deals_worked: -1 },
    { computed_tier: "Trusted" },
    { recent_entries: {} },
    { introductions: [{}] },
    { override: { tier: "Trial", reason: "", recorded_by: "joe", recorded_at: "2026-10-01" } },
  ])
    assert.equal(relationshipValid({ ...stats, ...patch }), false, JSON.stringify(patch));
  assert.equal(
    relationshipValid({
      ...stats,
      coverage_verified_at: null,
      deals_worked: null,
      deals_referred: null,
      win_rate: null,
      computed_tier: "Unrated",
    }),
    true,
  );
  assert.equal(relationshipValid({ ...stats, coverage_verified_at: null, override: null }), true);
  assert.equal(
    validListPayload(
      {
        ...list,
        rows: list.rows.map((row) => ({
          ...row,
          relationship: { ...row.relationship, coverage_verified_at: null, override: null },
        })),
      },
      "vendors",
    ),
    true,
  );
  assert.equal(
    validRecordPayload(
      {
        ...record,
        record: {
          ...record.record,
          relationship: { ...record.record.relationship, coverage_verified_at: null, override: null },
        },
      },
      "vendors",
    ),
    true,
  );
  assert.equal(validRecordPayload({ ...record, record: { ...record.record, loan_programs: 42 } }, "vendors"), false);
});

test("W5 owner and territory survive canonical navigation; client territory is dropped", () => {
  const vendor = required(parseViewState("/vendors", "?owner=dell&territory=Demo%20North&sort=last_deal_asc")).query;
  assert.equal(vendor.owner, "dell");
  assert.equal(vendor.territory, "Demo North");
  assert.equal(vendor.sort, "last_deal_asc");
  assert.equal(new URL(viewHref(vendor), "http://demo.example").searchParams.get("territory"), "Demo North");
  assert.equal(required(parseViewState("/clients", "?territory=Demo&owner=other")).query.territory, "");
  assert.equal(required(parseViewState("/clients", "?owner=other")).query.owner, "all");
});

test("older client and vendor addresses keep their directory reference", () => {
  for (const [dataset, query, ref] of [
    ["clients", "?record=C-013", "C-013"],
    ["vendors", "?id=V-102", "V-102"],
    ["vendors", "?record=V-CPA-006", "V-CPA-006"],
  ] satisfies [Dataset, string, string][]) {
    const state = required(parseViewState(`/${dataset}`, query));
    assert.equal(state.recordId, ref);
    assert.equal(viewHref(state.query, state.recordId, state), `/${dataset}?record=${ref}`);
  }
  for (const record of ["V-013", "C-013/extra", "C-013?other=1", "C-013\n", "C-"]) {
    assert.equal(required(parseViewState("/clients", `?record=${encodeURIComponent(record)}`)).recordId, null);
  }
});

test("directory reads can resolve an older reference to a current UUID", () => {
  for (const [dataset, ref] of [
    ["clients", "C-013"],
    ["vendors", "V-CPA-006"],
  ] satisfies [Dataset, string][]) {
    const base = `https://example.test/api/v1/business/${dataset}`;
    const {
      rows: [row],
    } = listFixture(base);
    const payload = recordFixture(`${base}/${required(row).id}`);
    assert.ok(validRecordPayload(payload, dataset, ref));
    assert.equal(validRecordPayload(payload, dataset, "00000000-0000-4000-8000-000000000099"), false);
    assert.equal(validRecordPayload(payload, dataset, "C-013/extra"), false);
    assert.equal(validRecordPayload({ ...payload, record: { ...payload.record, id: ref } }, dataset, ref), false);
  }
});

test("the vendor read accepts approved needs and rejects malformed need rows", () => {
  const payload = recordFixture("https://example.test/api/v1/business/vendors/00000000-0000-4000-8000-000000000001");
  const need = {
    client_name: null,
    deal_name: "Example Office",
    description: "Ground floor suite",
    applicability: "First office",
    source_ref: "Example memo",
    source_revision: "v1",
  };
  const withNeeds = (client_needs: unknown) => ({ ...payload, record: { ...payload.record, client_needs } });
  assert.equal(validRecordPayload(withNeeds([need]), "vendors"), true);
  assert.equal(validRecordPayload(withNeeds([]), "vendors"), true);
  for (const value of [null, {}, [null], [{ ...need, client_name: 12 }], [{ ...need, description: [] }]]) {
    assert.equal(validRecordPayload(withNeeds(value), "vendors"), false);
  }
});

test("Quiet vendors is a filter on the same vendor list that a second press removes", () => {
  const quiet = required(parseViewState("/vendors", "?quiet=true&owner=dell")).query;
  assert.equal(quiet.quiet, "true");
  assert.equal(new URL(listRequestUrl(quiet), "http://demo.example").searchParams.get("quiet"), "true");
  assert.equal(
    filterChips(quiet).find((chip) => chip.key === "quiet")?.reset,
    "",
    "Quiet is chosen under Filter and removed from its chip",
  );
  const all = { ...quiet, quiet: "" };
  assert.equal(new URL(viewHref(all), "http://demo.example").searchParams.has("quiet"), false);
  assert.equal(sameQuery(quiet, all), false);
  assert.equal(required(parseViewState("/vendors", "?quiet=yes")).query.quiet, "");
  assert.equal(required(parseViewState("/clients", "?quiet=true")).query.quiet, undefined);
  const answer = {
    query: {
      ...quiet,
      q: null,
      territory: null,
      category: null,
      stage: null,
      disposition: null,
      page_size: 25,
      quiet: true,
    },
  };
  assert.equal(echoesQuery(answer, quiet), true);
  assert.equal(echoesQuery(answer, all), false);
  assert.equal(echoesQuery({ query: { ...answer.query, quiet: undefined } }, quiet), false);
});

test("directory reads become stale at the supplied clock boundary", () => {
  const dataset: Dataset = "vendors";
  const query = model.defaultQuery(dataset);
  const payload = listFixture("https://example.test/api/v1/business/vendors");
  const expires = Date.parse(payload.source.valid_until);
  let nowMs = expires - 1;
  const now = () => nowMs;
  const phase = { status: "ready", payload, query, dataset, now };
  assert.equal(model.sourceIsFresh(payload.source, dataset, now), true);
  assert.equal(model.listPhase(phase), "ready");
  assert.equal(model.freshnessSignature(payload, dataset, now), `vendors|${payload.page}|fresh`);
  nowMs = expires;
  assert.equal(model.sourceIsFresh(payload.source, dataset, now), false);
  assert.equal(model.listPhase(phase), "stale");
  assert.equal(model.freshnessSignature(payload, dataset, now), `vendors|${payload.page}|expired`);
});

const page = readFileSync(new URL("../business.html", import.meta.url), "utf8");

function setup(dataset: Dataset, locale = "en-US", dependencies?: Parameters<typeof createDirectoryWorkspace>[1]) {
  const { window } = openDom(page, { url: `https://example.test/${dataset}`, runScripts: "outside-only" });
  window.matchMedia = (media) =>
    Object.assign(new window.EventTarget(), {
      media,
      matches: false,
      onchange: null,
      addListener() {},
      removeListener() {},
    });
  // Emulate a browser whose default clock is 24-hour without changing the
  // renderer. Explicit locales and clock options still reach native Intl.
  const nativeLocaleString = window.Date.prototype.toLocaleString;
  window.Date.prototype.toLocaleString = function (locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
    return nativeLocaleString.call(this, !locales || locales.length === 0 ? locale : locales, options);
  };
  const app = createDirectoryWorkspace(window, dependencies);
  app.view.dataset = dataset;
  app.view.query = defaultQuery(dataset);
  const list = listFixture(`https://example.test/api/v1/business/${dataset}`);
  const payload = recordFixture(`https://example.test/api/v1/business/${dataset}/${required(list.rows[0]).id}`);
  return { window, document: window.document, app, row: required(list.rows[0]), payload };
}

function liveDirectory(dataset: Dataset) {
  const subscriptions: { keys: readonly string[]; notify: () => void; active: boolean }[] = [];
  const reads: { path: string; answer: (response: Response) => void }[] = [];
  const { window, app } = setup(dataset, "en-US", {
    subscribeLive(_document: Document, keys: readonly string[], notify: () => void) {
      const subscription = { keys, notify, active: true };
      subscriptions.push(subscription);
      return () => {
        subscription.active = false;
      };
    },
    fetchRead: (path: string) => new Promise<Response>((answer) => reads.push({ path, answer })),
  });
  app.view.query = { ...defaultQuery(dataset), all: "true" };
  const isTileSummary = (url: URL) => url.searchParams.has("tiles") && !url.searchParams.has("check_in");
  const listReads = () =>
    reads.filter(({ path }) => {
      const url = new URL(path, "https://example.test");
      return url.pathname === `/api/v1/business/${dataset}` && !isTileSummary(url);
    });
  const notify = () => {
    for (const subscription of subscriptions) if (subscription.active) subscription.notify();
  };
  const refuseAll = () => {
    for (const { answer } of reads) answer(new Response(JSON.stringify({}), { status: 503 }));
  };
  return { window, app, subscriptions, reads, listReads, notify, refuseAll };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("Clients and Vendors listen for their own live notices and move with the directory on screen", () => {
  const { app, subscriptions } = liveDirectory("clients");
  const other = liveDirectory("vendors");
  other.app.followLiveNotices("vendors");
  app.followLiveNotices("clients");
  assert.deepEqual(
    subscriptions.map(({ keys, active }) => [[...keys], active]),
    [[["clients"], true]],
  );
  app.followLiveNotices("vendors");
  assert.deepEqual(
    subscriptions.map(({ keys, active }) => [[...keys], active]),
    [
      [["clients"], false],
      [["vendors"], true],
    ],
  );
  assert.deepEqual(
    other.subscriptions.map(({ keys, active }) => [[...keys], active]),
    [[["vendors"], true]],
  );
  assert.equal(app.view.dataset, "clients");
  assert.equal(other.app.view.dataset, "vendors");
});

for (const dataset of ["clients", "vendors"] satisfies Dataset[]) {
  test(`${dataset}: a live notice rereads the list once, folding notices heard during the read into one more`, async () => {
    const { app, listReads, notify, refuseAll } = liveDirectory(dataset);
    app.followLiveNotices(dataset);
    notify();
    await settle();
    assert.equal(listReads().length, 1);
    notify();
    notify();
    await settle();
    assert.equal(listReads().length, 1, "notices during a read wait for it");
    refuseAll();
    await settle();
    assert.equal(listReads().length, 2, "the notices heard during the read become one more read");
  });
}

test("a live notice rereads the open record after the list", async () => {
  const { app, reads, notify, refuseAll } = liveDirectory("vendors");
  app.view.recordId = "demo-vendor";
  app.followLiveNotices("vendors");
  notify();
  await settle();
  refuseAll();
  await settle();
  assert.ok(
    reads.some(({ path }) => new URL(path, "https://example.test").pathname.endsWith("/vendors/demo-vendor")),
    reads.map(({ path }) => path).join(", "),
  );
});

test("an open directory sets no refresh clock and rereads when the partner returns to the tab", async () => {
  const { app, listReads } = liveDirectory("vendors");
  app.followLiveNotices("vendors");
  const timers: number[] = [];
  const window = Object.assign(new EventTarget(), {
    setTimeout: (_run: () => void, ms: number) => timers.push(ms),
    clearTimeout() {},
    setInterval: (_run: () => void, ms: number) => timers.push(ms),
    clearInterval() {},
  });
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const refresh = app.mountDirectoryRefresh({ document, window });
  assert.deepEqual(timers, [], "no periodic read is scheduled");
  window.dispatchEvent(new Event("focus"));
  await settle();
  assert.equal(listReads().length, 1);
  refresh.dispose();
});

test("a signed-out directory ignores live notices", async () => {
  const { window, app, subscriptions, listReads, notify } = liveDirectory("clients");
  app.followLiveNotices("clients");
  window.dispatchEvent(new window.Event("doctorcre-session-invalidated"));
  assert.equal(required(subscriptions[0]).active, false);
  notify();
  required(subscriptions[0]).notify();
  await settle();
  assert.equal(listReads().length, 0);
});

const pathOf = (path: string) => new URL(path, "https://example.test").pathname;
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

test("All clients' Type headings count the whole directory once its counts arrive after an older list payload", async () => {
  const { window, app, reads, listReads, notify } = liveDirectory("clients");
  const headings = () =>
    [...window.document.querySelectorAll("#recordList .group-heading h2")].map((heading) => heading.textContent);
  const answer = (read: (typeof reads)[number], omitTiles = false) => {
    const body = directoryFixture(`https://example.test${read.path}`);
    if (omitTiles) delete body.tiles;
    read.answer(json(body));
  };
  app.followLiveNotices("clients");
  notify();
  await settle();
  const listRead = required(listReads()[0]);
  const listUrl = new URL(listRead.path, "https://example.test");
  assert.equal(listUrl.searchParams.get("tiles"), "true");
  assert.equal(listUrl.searchParams.get("check_in"), "1");
  answer(listRead, true);
  await settle();
  assert.deepEqual(headings(), ["Dental 12", "Primary care 13"]);
  for (const read of reads.filter(({ path }) => path.includes("tiles=true") && !path.includes("check_in=1")))
    answer(read);
  await settle();
  assert.deepEqual(headings(), ["Dental 12 of 31", "Primary care 13 of 31"]);
});

test("Filtered, searched, and scoped Type-grouped client lists request tiles=true and count matching clients immediately", async () => {
  for (const patch of [{ status: "no_deal_yet" }, { q: "Demo" }, { scope: "mine" }] as const) {
    const { window, app, listReads, notify } = liveDirectory("clients");
    app.view.query = { ...defaultQuery("clients"), all: "true", ...patch };
    app.followLiveNotices("clients");
    notify();
    await settle();
    const read = required(listReads()[0]);
    const url = new URL(read.path, "https://example.test");
    assert.equal(url.searchParams.get("tiles"), "true", JSON.stringify(patch));
    assert.equal(url.searchParams.get("check_in"), "1", JSON.stringify(patch));
    const body = directoryFixture(`https://example.test${read.path}`);
    const mix = (total: number) => ({ total, open_deal: 0, past_client: 0, no_deal_yet: total });
    body.tiles = {
      all: mix(74),
      national_accounts: { accounts: 0, ...mix(0) },
      practice_types: [
        { practice_type: "Dental", ...mix(37) },
        { practice_type: "Primary care", ...mix(37) },
      ],
      not_set: mix(0),
    };
    read.answer(json(body));
    await settle();
    const headings = [...window.document.querySelectorAll("#recordList .group-heading h2")].map((h) => h.textContent);
    assert.ok(
      headings.every((heading) => heading?.includes(" of 37")),
      `${JSON.stringify(patch)} rendered ${JSON.stringify(headings)}`,
    );
  }
});

test("Switching a filtered client list from Owner or Stage grouping to Type reloads with tiles=true and keeps later group toggles refetch-free", async () => {
  const mix = (total: number) => ({ total, open_deal: 0, past_client: 0, no_deal_yet: total });
  const listReads: URL[] = [];
  const { window } = openDom(page, {
    url: "https://example.test/clients?status=no_deal_yet&group=owner",
    runScripts: "outside-only",
  });
  window.Element.prototype.scrollTo = () => {};
  window.matchMedia = (media) =>
    Object.assign(new window.EventTarget(), {
      media,
      matches: false,
      onchange: null,
      addListener() {},
      removeListener() {},
    });
  const app = createDirectoryWorkspace(window, {
    subscribeLive: () => () => {},
    fetchRead: async (path: string) => {
      const url = new URL(path, "https://example.test");
      if (url.pathname === "/api/v1/business/clients" && url.searchParams.has("check_in")) listReads.push(url);
      const body = directoryFixture(url.href);
      if (url.searchParams.get("tiles") === "true" && url.searchParams.has("check_in")) {
        body.tiles = {
          all: mix(62),
          national_accounts: { accounts: 0, ...mix(0) },
          practice_types: [
            { practice_type: "Dental", ...mix(31) },
            { practice_type: "Primary care", ...mix(31) },
          ],
          not_set: mix(0),
        };
      } else {
        delete body.tiles;
      }
      return json(body);
    },
  });
  const headings = () =>
    [...window.document.querySelectorAll("#recordList .group-heading h2")].map((heading) => heading.textContent);
  const clickGroup = (group: string) => {
    const button = window.document.querySelector<HTMLButtonElement>(`[data-group="${group}"]`);
    required(button).click();
  };

  app.start();
  await settle();
  await settle();
  assert.equal(listReads.length, 1);
  assert.equal(listReads[0]?.searchParams.has("tiles"), false, "group=owner loads without tiles=true");

  clickGroup("stage");
  await settle();
  assert.equal(listReads.length, 1, "switching owner -> stage does not refetch");

  clickGroup("type");
  await settle();
  await settle();
  assert.equal(listReads.length, 2, "switching to Type without payload.tiles reloads with tiles=true");
  assert.equal(listReads[1]?.searchParams.get("tiles"), "true");
  assert.equal(listReads[1]?.searchParams.get("check_in"), "1");
  assert.deepEqual(headings(), ["Dental 10 of 31", "Primary care 10 of 31"]);

  clickGroup("owner");
  await settle();
  clickGroup("stage");
  await settle();
  clickGroup("type");
  await settle();
  assert.equal(listReads.length, 2, "later group toggles reuse the loaded payload.tiles with zero refetches");
  assert.deepEqual(headings(), ["Dental 10 of 31", "Primary care 10 of 31"]);
});

test("needsListTypeCountsReload reloads only when entering Type grouping without matching payload.tiles", () => {
  const mix = (total: number) => ({ total, open_deal: 0, past_client: 0, no_deal_yet: total });
  const withTiles = {
    tiles: {
      all: mix(31),
      national_accounts: { accounts: 0, ...mix(0) },
      practice_types: [{ practice_type: "Dental", ...mix(31) }],
      not_set: mix(0),
    },
  };
  const owner = { ...defaultQuery("clients"), all: "true", status: "no_deal_yet", group: "owner" };
  const stage = { ...owner, group: "stage" };
  const type = { ...owner, group: "type" };

  assert.equal(needsListTypeCountsReload(owner, type, {}), true, "owner -> type without tiles reloads");
  assert.equal(needsListTypeCountsReload(stage, type, null), true, "stage -> type without tiles reloads");
  assert.equal(needsListTypeCountsReload(owner, type, withTiles), false, "owner -> type with tiles does not reload");
  assert.equal(needsListTypeCountsReload(owner, stage, {}), false, "owner -> stage does not reload");
  assert.equal(
    needsListTypeCountsReload(type, type, {}),
    false,
    "staying on type (e.g. opening a record) does not reload",
  );
  assert.equal(
    needsListTypeCountsReload(
      { ...defaultQuery("clients"), tile: "dental", group: "owner" },
      { ...defaultQuery("clients"), tile: "dental", group: "type" },
      {},
    ),
    false,
    "practice tiles never reload for tiles=true",
  );
  assert.equal(
    needsListTypeCountsReload(
      { ...defaultQuery("clients"), group: "owner" },
      { ...defaultQuery("clients"), group: "type" },
      {},
    ),
    false,
    "opening client tiles screen does not reload a list",
  );
  assert.equal(
    needsListTypeCountsReload(
      { ...defaultQuery("clients"), all: "true", tab: "anniversaries", group: "owner" },
      { ...defaultQuery("clients"), all: "true", tab: "anniversaries", group: "type" },
      {},
    ),
    false,
    "custom tabs do not reload a list",
  );
  assert.equal(
    needsListTypeCountsReload(
      { ...defaultQuery("vendors"), all: "true", group: "owner" },
      { ...defaultQuery("vendors"), all: "true", group: "type" },
      {},
    ),
    false,
    "vendors never reload for client tiles counts",
  );
});

test("Direct /vendors?all=true load does not fetch /vendors/summary", async () => {
  const reads: string[] = [];
  const { window } = openDom(page, { url: "https://example.test/vendors?all=true", runScripts: "outside-only" });
  window.matchMedia = (media) =>
    Object.assign(new window.EventTarget(), {
      media,
      matches: false,
      onchange: null,
      addListener() {},
      removeListener() {},
    });
  const app = createDirectoryWorkspace(window, {
    subscribeLive: () => () => {},
    fetchRead: async (path: string) => {
      reads.push(path);
      return json(directoryFixture(`https://example.test${path}`));
    },
  });
  app.start();
  await settle();
  await settle();
  assert.equal(
    reads.some((path) => pathOf(path) === "/api/v1/business/vendors/summary"),
    false,
    `unexpected summary read in ${JSON.stringify(reads)}`,
  );
  assert.ok(window.document.querySelectorAll("#recordList .record-row").length > 0);
});

test("a vendor notice heard while the category counts are read brings one more counts read", async () => {
  const { window, app, reads, notify } = liveDirectory("vendors");
  app.view.query = defaultQuery("vendors");
  const summaryReads = () => reads.filter(({ path }) => pathOf(path) === "/api/v1/business/vendors/summary");
  const relationship = { core: 1, established: 0, building: 0, prospective: 0, not_rated: 0, parked: 0, avoid: 0 };
  const summary = (count: number) => ({
    all: { count, quiet: 0, relationship },
    no_category: { count: 0, quiet: 0, relationship },
    categories: [{ slug: "lender", label: "Lender", count, quiet: 0, relationship }],
  });
  app.followLiveNotices("vendors");
  notify();
  await settle();
  assert.equal(summaryReads().length, 1);
  notify();
  await settle();
  assert.equal(summaryReads().length, 1, "a notice during the counts read waits for it");
  required(summaryReads()[0]).answer(json(summary(4)));
  await settle();
  assert.equal(summaryReads().length, 2, "the notice heard during the counts read becomes one more read");
  required(summaryReads()[1]).answer(json(summary(5)));
  await settle();
  assert.equal(window.document.querySelector('[data-tile="lender"] .vendor-tile-count')?.textContent, "5");
});

test("a Clients notice under the same owner rereads the national account counts for the named filters", async () => {
  const { window, app, reads, notify } = liveDirectory("clients");
  const account = "0d9e3a4c-0000-4000-8000-00000000a001";
  const mix = (total: number) => ({ total, open_deal: 0, past_client: 0, no_deal_yet: total });
  const tiles = { all: mix(3), national_accounts: { accounts: 1, ...mix(1) }, practice_types: [], not_set: mix(0) };
  Object.assign(app.view, {
    tiles: { sequence: 0, key: "clients:all", status: "ready", payload: { ...tiles, national: tiles } },
    accounts: { sequence: 0, key: "all", status: "ready", list: [] },
  });
  const accountsPath = "/api/engine/clients/account-counts";
  const accountReads = () => reads.filter(({ path }) => pathOf(path) === accountsPath);
  const accounts = (total: number) =>
    json({
      accounts: [
        {
          account_client_id: account,
          account_name: "Demo Brand",
          account_owner: "joe",
          counts: { accounts: 1, ...mix(total) },
        },
      ],
    });
  const named = () => window.document.querySelector(`#tableFilters [data-account-filter="${account}"] .v2-count`);
  app.followLiveNotices("clients");
  notify();
  await settle();
  assert.equal(accountReads().length, 1, "the notice rereads the account counts");
  for (const read of reads) if (pathOf(read.path) !== accountsPath) read.answer(json({}));
  await settle();
  notify();
  await settle();
  assert.equal(accountReads().length, 1, "a notice during the account counts read waits for it");
  required(accountReads()[0]).answer(accounts(1));
  await settle();
  assert.equal(named()?.textContent, "1");
  assert.equal(accountReads().length, 2, "the notice heard during the read becomes one more read");
  required(accountReads()[1]).answer(accounts(2));
  await settle();
  assert.equal(named()?.textContent, "2");
});

for (const dataset of ["clients", "vendors"] satisfies Dataset[]) {
  test(`${dataset}: primary row names the record without an internal reference`, () => {
    const { document, app, row } = setup(dataset);
    required(document.querySelector("#recordList")).replaceChildren(app.rowHtml(dataset, row, row.id));
    const link = required(document.querySelector<HTMLAnchorElement>(".record-row"));
    assert.equal(required(link.querySelector(".row-name")).textContent, row.name);
    assert.doesNotMatch(required(link.textContent), new RegExp(row.ref));
    assert.equal(link.querySelector(".row-ref"), null);
    assert.equal(link.dataset.recordId, row.id, "exact record identity still drives opening");
    assert.equal(new URL(link.href).searchParams.get("record"), row.id);
    assert.equal(link.getAttribute("aria-current"), "true");
    assert.equal(
      link.querySelector(".row-owner")?.textContent,
      dataset === "clients" ? "Client owner: Joe" : "Owner: Joe",
    );
  });

  test(`${dataset}: markup-like names stay text in the directory and drawer`, () => {
    const { document, app, row, payload } = setup(dataset);
    const name = "Demo <span data-fixture-text>Party</span> & Partners";
    row.name = payload.record.name = name;
    required(document.querySelector("#recordList")).replaceChildren(app.rowHtml(dataset, row, row.id));
    assert.equal(required(document.querySelector(".row-name")).textContent, name);
    assert.equal(document.querySelector("#recordList [data-fixture-text]"), null);
    app.view.recordId = payload.record.id;
    app.view.record = { ...app.view.record, status: "ready", payload };
    app.renderRecordPanel();
    assert.equal(required(document.querySelector("#recordTitle")).textContent, name);
    assert.equal(document.querySelector("#recordTitle [data-fixture-text]"), null);
  });

  test(`${dataset}: drawer follows the internal reference visibility for this directory`, () => {
    const { document, app, payload } = setup(dataset);
    app.view.recordId = payload.record.id;
    app.view.record = { ...app.view.record, status: "ready", payload };
    app.renderRecordPanel();
    assert.equal(required(document.querySelector("#recordTitle")).textContent, payload.record.name);
    const body = required(document.querySelector("#recordBody"));
    assert.equal(
      required(body.querySelector('#recordActivity [id="recordActivityTitle"]')).textContent,
      "Recent activity",
    );
    const reference = [...body.querySelectorAll("details")].find((el) =>
      required(el.textContent).includes(payload.record.ref),
    );
    if (dataset === "vendors") {
      assert.equal(reference, undefined);
      return;
    }
    assert.ok(reference, "the existing read reference remains accessible in Details");
    assert.equal(required(reference.querySelector("summary")).textContent, "Details");
    assert.equal(reference.open, false);
    reference.open = true;
    app.renderRecordPanel();
    assert.equal(
      required(
        [...body.querySelectorAll("details")].find((el) => required(el.textContent).includes(payload.record.ref)),
      ).open,
      true,
      "refresh preserves the disclosure state",
    );
    for (const details of body.querySelectorAll("details")) details.remove();
    assert.doesNotMatch(required(body.textContent), new RegExp(payload.record.ref));
  });

  for (const locale of ["en-GB", "de-DE"]) {
    test(`${dataset}: ${locale} defaults cannot put broker timestamps on a 24-hour clock`, () => {
      const { document, app, row, payload } = setup(dataset, locale);
      for (const hour of [0, 9, 12, 17, 23]) {
        const value = new Date(Date.UTC(2026, 9, 1, hour + 5, 7)).toISOString();
        const expected = `${hour % 12 || 12}:07 ${hour < 12 ? "AM" : "PM"}`;
        assert.ok(required(app.formatMoment(value)).includes(expected), required(app.formatMoment(value)));
      }
      required(document.querySelector("#recordList")).replaceChildren(app.rowHtml(dataset, row, null));
      if (dataset === "vendors") {
        assert.equal(required(document.querySelector(".contact-note time")).textContent, "Sep 30, 2026");
      } else {
        assert.equal(required(document.querySelector(".contact-note")).textContent, "Last touch Not recorded");
      }
      app.view.recordId = payload.record.id;
      app.view.record = { ...app.view.record, status: "ready", payload };
      app.view.activity = {
        ...app.view.activity,
        id: payload.record.id,
        result: {
          state: "ready",
          rows: [{ what: "Synthetic conversation", when: row.updated_at, kind: "activity", actor: null, owed: null }],
        },
      };
      app.renderRecordPanel();
      assert.match(required(document.querySelector<HTMLElement>("#recordActivity time")).title, /\b(?:AM|PM)\b/);
      if (dataset === "vendors") {
        assert.match(required(document.querySelector<HTMLElement>(".relationship-metric time")).title, /\b(?:AM|PM)\b/);
        // Conversations is the card's first list, ahead of the introductions' dates.
        assert.match(required(document.querySelector<HTMLElement>(".network-list time")).title, /\b(?:AM|PM)\b/);
      }
      assert.equal(app.formatMoment("invalid"), "an unknown time");
    });
  }
}

test("Vendors show recorded facts and keep names, phones and notes readable", () => {
  const { document, app, row, payload } = setup("vendors");
  row.name = payload.record.name = "(TBD: intake contact) (V-SUP-901)";
  row.owner_label = "Avery Example";
  Object.assign(required(row.relationship), { computed_tier: "Trial", win_rate: null });
  Object.assign(payload.record, { phone: "+15550102000", intro_notes: "Recovered from CARR calendar history" });
  required(document.querySelector("#recordList")).replaceChildren(app.rowHtml("vendors", row, row.id));
  const link = required(document.querySelector<HTMLAnchorElement>(".record-row"));
  assert.equal(required(link.querySelector(".row-name")).textContent, "(TBD: intake contact)");
  assert.equal(required(link.querySelector(".row-owner")).textContent, "Owner: Avery");
  assert.doesNotMatch(required(link.textContent), /Trial|CARR|Not recorded|Win rate/);
  assert.equal(required(link.querySelector(".contact-note")).textContent, "Last contacted Sep 30, 2026 · 90 days");
  assert.ok(required(link.querySelector(".contact-note")).classList.contains("quiet"), "a quiet vendor says how long");
  app.view.recordId = payload.record.id;
  app.view.record = { ...app.view.record, status: "ready", payload };
  app.renderRecordPanel();
  assert.equal(required(document.querySelector("#recordTitle")).textContent, "(TBD: intake contact)");
  assert.match(required(required(document.querySelector("#recordBody")).textContent), /\(555\) 010-2000/);
  assert.doesNotMatch(
    required(required(document.querySelector("#recordBody")).textContent),
    /CARR|Relationship level|Proven/,
  );
});

test("a vendor's copied intro appears once, with the full note available in Conversations", () => {
  const { document, app, payload } = setup("vendors");
  const firstLine = `Discussed the next office. ${"Requested a floor plan. ".repeat(7)}`.trim();
  const summary = `${firstLine}\nSend the plan next week.`;
  const notes = () => document.querySelector("#recordBody .detail-columns");
  const entry = required(required(payload.record.relationship).recent_entries[0]);
  Object.assign(entry, { kind: "note", detail: null, summary: `${summary}\nCalendar event Jan 2, 2026` });
  Object.assign(payload.record, { intro_notes: `  ${summary.replace(/\s+/g, "  ")}  ` });
  app.view.recordId = payload.record.id;
  app.view.record = { ...app.view.record, status: "ready", payload };
  app.renderRecordPanel();
  assert.doesNotMatch(notes()?.textContent ?? "", /Intro notes/);
  assert.equal(document.querySelector(".record-conversations .entry-detail")?.textContent, summary);

  Object.assign(payload.record, { intro_notes: firstLine.slice(0, 140) });
  app.renderRecordPanel();
  assert.doesNotMatch(notes()?.textContent ?? "", /Intro notes/);

  Object.assign(payload.record, { intro_notes: summary.replace("next week", "in January") });
  app.renderRecordPanel();
  assert.match(notes()?.textContent ?? "", /Intro notes/);
  assert.match(notes()?.textContent ?? "", /Send the plan in January/);
});

test("vendor recent activity hides copied conversations and keeps distinct activity", () => {
  const record = {
    ref: "V-DEMO-1",
    relationship: {
      recent_entries: [
        { id: "entry-1", kind: "note", summary: "Original wording" },
        { id: "entry-2", kind: "note", summary: "Reviewed the office. — recovered from the calendar backfill" },
        { id: "entry-3", kind: "call", summary: "Call", detail: "Discussed  parking." },
        {
          id: "entry-4",
          kind: "email",
          summary: "Equipment quote",
          detail: "Quote for chairs",
          when: "2026-09-30T16:30:00Z",
        },
      ],
    },
  };
  const rows = [
    { id: "entry-1", verb: "note", summary: "Updated wording" },
    { verb: "note", summary: "  Reviewed   the office. " },
    { verb: "call", summary: "Called the vendor", detail: "Discussed parking." },
    { entry_kind: "event", summary: "Reviewed the office." },
    { verb: "email", summary: "Reviewed the office." },
    { verb: "email", summary: "Equipment quote", detail: "Quote for lights" },
    { verb: "email", summary: "Equipment quote", occurred_at: "2026-10-01T16:30:00Z" },
  ];
  const answer = (timeline: unknown[]) => ({
    state: "completed",
    match: { target: record.ref },
    catch_up: { timeline },
  });
  const activity = activityState(record, answer(rows), "vendors");
  assert.equal(activity.state, "ready");
  assert.ok("visibleRows" in activity, "the vendor has activity already shown in Conversations");
  assert.deepEqual(
    activity.visibleRows.map(({ what }) => what),
    ["Equipment quote", "Reviewed the office.", "Reviewed the office.", "Equipment quote"],
  );
  assert.equal(activity.rows.length, rows.length);
  assert.deepEqual(activityState(record, answer([]), "vendors"), { state: "empty", rows: [] });
});

test("Vendor contact dates keep their calendar day while timestamps use Central", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-09T18:00:00Z") });
  const { document, app, row, payload } = setup("vendors");
  required(row.relationship).last_contacted_at = required(payload.record.relationship).last_contacted_at = "2026-03-08";
  required(document.querySelector("#recordList")).replaceChildren(app.rowHtml("vendors", row, row.id));
  assert.equal(required(document.querySelector(".contact-note time")).textContent, "Mar 8, 2026");
  app.view.recordId = payload.record.id;
  app.view.record = { ...app.view.record, status: "ready", payload };
  app.renderRecordPanel();
  assert.equal(required(document.querySelector(".relationship-metric:last-child strong")).textContent, "yesterday");
  assert.match(required(app.formatMoment("2026-03-08T00:00:00Z")), /^Mar 7, 2026.*6:00 PM$/);
  const originalZone = process.env.TZ;
  try {
    for (const zone of ["Pacific/Honolulu", "Pacific/Kiritimati"]) {
      process.env.TZ = zone;
      assert.equal(app.formatMoment("2024-02-29"), "Feb 29, 2024", zone);
      assert.equal(app.formatMoment("2026-03-08"), "Mar 8, 2026", zone);
      assert.equal(app.formatMoment("2026-02-29"), null, zone);
    }
  } finally {
    if (originalZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalZone;
  }
});

test("A vendor shows one relationship by shape, word and name color, the same on its row and its card", () => {
  const { document, app, row, payload } = setup("vendors");
  const list = required(document.querySelector("#recordList"));
  const cases: [
    { recorded_disposition: string; relationship_level: number | null; is_target: boolean },
    string,
    string,
    boolean,
  ][] = [
    [{ recorded_disposition: "avoid", relationship_level: 3, is_target: true }, "avoid", "Avoid", false],
    [{ recorded_disposition: "parked", relationship_level: 2, is_target: true }, "parked", "Parked", true],
    [{ recorded_disposition: "active", relationship_level: 3, is_target: false }, "core", "Core", false],
    [{ recorded_disposition: "active", relationship_level: 2, is_target: false }, "established", "Established", false],
    [{ recorded_disposition: "active", relationship_level: 1, is_target: true }, "building", "Building", true],
    [{ recorded_disposition: "active", relationship_level: 0, is_target: false }, "prospective", "Prospective", false],
    [{ recorded_disposition: "active", relationship_level: null, is_target: false }, "not_rated", "Not rated", false],
  ];
  for (const [facts, key, word, wantToMeet] of cases) {
    Object.assign(row, facts);
    list.replaceChildren(app.rowHtml("vendors", row, row.id));
    const name = required(list.querySelector<HTMLElement>(".row-name"));
    assert.equal(name.dataset.relationship, key, word);
    assert.ok(name.querySelector("svg.rel-shape"), `${word} has a shape before the name`);
    assert.equal(required(list.querySelector('[data-fact="Relationship"] .fact-value')).textContent, word);
    assert.equal(Boolean(list.querySelector(".want-tag")), wantToMeet, `${word} want to meet`);
    Object.assign(payload.record, facts);
    app.view.recordId = payload.record.id;
    app.view.record = { ...app.view.record, status: "ready", payload };
    app.renderRecordPanel();
    assert.equal(required(document.querySelector<HTMLElement>("#recordTitle")).dataset.relationship, key);
    assert.equal(required(document.querySelector("#recordRelationship .rel-word")).textContent, word);
    assert.equal(Boolean(document.querySelector("#recordRelationship .want-tag")), wantToMeet);
    assert.doesNotMatch(required(required(document.querySelector("#recordPanel")).textContent), /workable/i);
  }
  app.view.record = { ...app.view.record, status: "loading", payload: null };
  app.renderRecordPanel();
  assert.equal(
    required(document.querySelector<HTMLElement>("#recordTitle")).dataset.relationship,
    undefined,
    "the next record starts uncolored",
  );
});

test("An undated vendor conversation shows the note without a time", () => {
  const { document, app, payload } = setup("vendors");
  const entry = required(required(payload.record.relationship).recent_entries[0]);
  entry.when = null;
  assert.ok(model.validRecordPayload(payload, "vendors"));
  app.view.recordId = payload.record.id;
  app.view.record = { ...app.view.record, status: "ready", payload };
  app.renderRecordPanel();
  const conversation = required(document.querySelector('.record-section:has([data-details-key="entry-demo-entry"])'));
  assert.equal(required(conversation.querySelector(".note-summary")).textContent, entry.summary);
  assert.equal(conversation.querySelector("time"), null);
});

test("Vendor conversations hide import provenance and retain partner words", () => {
  const { document, app, payload } = setup("vendors");
  const examples: [string, string][] = [
    ["Met Alex — recovered from Alex's CARR calendar history", "Met Alex"],
    ["Met Alex\n\nMarch 2, 2026 from the historical CARR calendar read", "Met Alex"],
    ["Backfilled Mar 2, 2026 from the CARR calendar in April 2026, discussed financing", "discussed financing"],
    ["Met Alex — recovered from the calendar backfill\nCalendar event March 2, 2026", "Met Alex"],
    ["Met Alex (recovered from the March 2, 2026 mailbox sweep)", "Met Alex"],
    ["Met Alex (recovered from the 2026-07-25 mailbox sweep)", "Met Alex"],
    ["Before (recovered from the March 2, 2026 mailbox sweep) after", "Before after"],
    ["Sent through the CARR example import bundle", "Sent through the CARR example import bundle"],
    ["CARR represents the client", "CARR represents the client"],
    ["a local CARR agent", "a local CARR agent"],
    ["CARR invoice", "CARR invoice"],
    [
      "A dash — real note recovered from Alex's CARR calendar history continues",
      "A dash — real note recovered from Alex's CARR calendar history continues",
    ],
    [
      "Met Alex — recovered from a meeting with Alex's CARR calendar history",
      "Met Alex — recovered from a meeting with Alex's CARR calendar history",
    ],
    [
      "Discussed Backfilled Mar 2, 2026 from the CARR calendar in April 2026 today",
      "Discussed Backfilled Mar 2, 2026 from the CARR calendar in April 2026 today",
    ],
    [
      "Met Alex — recovered from the calendar backfill and discussed CARR",
      "Met Alex — recovered from the calendar backfill and discussed CARR",
    ],
    [
      "name and specialty still unrecovered from the source email",
      "name and specialty still unrecovered from the source email",
    ],
    [
      "Below is either read out of those records, recovered from the mailbox sweep, researched fresh this session",
      "Below is either read out of those records, recovered from the mailbox sweep, researched fresh this session",
    ],
  ];
  app.view.recordId = payload.record.id;
  required(payload.record.relationship).introductions = [];
  for (const [summary, expected] of examples) {
    required(payload.record.relationship).recent_entries = [
      { id: "example", kind: "note", summary, detail: summary, when: "2026-03-02T12:00:00Z" },
    ];
    app.view.record = { ...app.view.record, status: "ready", payload };
    app.renderRecordPanel();
    const entry = required(document.querySelector(".network-list li"));
    assert.equal(required(entry.querySelector(".note-summary")).textContent, expected);
    assert.equal(required(entry.querySelector(".entry-detail")).textContent, expected);
  }
});

test("A provenance-only conversation shows its date alone", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-09T18:00:00Z") });
  const { document, app, payload } = setup("vendors");
  required(payload.record.relationship).introductions = [];
  required(payload.record.relationship).recent_entries = [
    {
      id: "empty",
      kind: "note",
      summary: "(recovered from the 2026-07-25 mailbox sweep)",
      detail: "(recovered from the 2026-07-25 mailbox sweep)",
      when: "2026-03-02T12:00:00Z",
    },
  ];
  app.view.recordId = payload.record.id;
  app.view.record = { ...app.view.record, status: "ready", payload };
  app.renderRecordPanel();
  const entry = required(document.querySelector(".network-list li"));
  assert.equal(entry.querySelector(".note-summary"), null);
  assert.equal(entry.querySelector("details"), null);
  assert.equal(entry.textContent, "on Mar 2");
});

test("A vendor category answers whole, in relationship order, and its relationship filter stays in the browser", () => {
  const asked = required(parseViewState("/vendors", "?category=banker&relationship=core")).query;
  assert.equal(asked.sort, "relationship");
  const request = new URL(listRequestUrl(asked), "http://demo.example");
  assert.equal(request.searchParams.has("sort"), false, "the engine default is relationship");
  assert.equal(request.searchParams.has("relationship"), false, "the filter never reaches the read");
  assert.equal(new URL(viewHref(asked), "http://demo.example").searchParams.get("relationship"), "core");
  assert.equal(required(parseViewState("/vendors", "?relationship=friendly")).query.relationship, "");
  assert.equal(sameQuery(asked, { ...asked, relationship: "" }), true, "changing it re-reads nothing");
  const whole = listFixture(`http://demo.example/api/v1/business/vendors${request.search}`);
  assert.equal(whole.rows.length, 31);
  assert.equal(whole.page_size, 31);
  assert.equal(validListPayload(whole, "vendors"), true);
  assert.equal(echoesQuery(whole, asked), true);
  assert.equal(holdsWholeList(whole), true);
  const counts = relationshipCounts(whole.rows);
  assert.equal(
    Object.values(counts).reduce((a, b) => a + b),
    31,
  );
  assert.deepEqual(Object.keys(counts), [
    "core",
    "established",
    "building",
    "prospective",
    "not_rated",
    "parked",
    "avoid",
  ]);
  assert.equal(validListPayload({ ...whole, page_size: 30 }, "vendors"), false, "a short page is not whole");
  assert.equal(validListPayload({ ...whole, dataset: "clients" }, "clients"), false);
  assert.equal(
    echoesQuery({ query: { ...whole.query, sort: "name" } }, asked),
    true,
    "an engine before relationship order answers by name",
  );
  assert.equal(echoesQuery({ query: { ...whole.query, sort: "territory" } }, asked), false);
  const paged = listFixture("http://demo.example/api/v1/business/vendors");
  assert.equal(holdsWholeList(paged), false, "All vendors pages at 25, so it shows no counts");
});

test("National account tile counts use the grouped engine endpoint and validate every account payload", () => {
  assert.equal(model.accountCountsUrl("all"), "/api/engine/clients/account-counts");
  assert.equal(model.accountCountsUrl(), "/api/engine/clients/account-counts");
  assert.equal(model.accountCountsUrl("joe"), "/api/engine/clients/account-counts?owner=joe");
  assert.equal(model.accountCountsUrl("dell"), "/api/engine/clients/account-counts?owner=dell");

  const first = "0D9E3A4C-0000-4000-8000-00000000A001";
  const empty = "0d9e3a4c-0000-4000-8000-00000000a002";
  const parsed = model.accountsFrom({
    accounts: [
      {
        account_client_id: first,
        account_name: "Demo Brand A",
        account_owner: "joe",
        counts: { accounts: 1, total: 6, open_deal: 1, past_client: 2, no_deal_yet: 3 },
      },
      {
        account_client_id: empty,
        account_name: "Demo Brand B",
        account_owner: null,
        counts: { accounts: 0, total: 0, open_deal: 0, past_client: 0, no_deal_yet: 0 },
      },
    ],
  });
  assert.deepEqual(parsed, [
    {
      id: first.toLowerCase(),
      name: "Demo Brand A",
      owner: "joe",
      counts: { accounts: 1, total: 6, open_deal: 1, past_client: 2, no_deal_yet: 3 },
    },
    {
      id: empty,
      name: "Demo Brand B",
      owner: null,
      counts: { accounts: 0, total: 0, open_deal: 0, past_client: 0, no_deal_yet: 0 },
    },
  ]);
  assert.deepEqual(model.accountsFrom({ accounts: [] }), []);

  const validAccount = {
    account_client_id: empty,
    account_name: "Demo Brand",
    account_owner: "dell",
    counts: { accounts: 1, total: 2, open_deal: 1, past_client: 0, no_deal_yet: 1 },
  };
  for (const malformed of [
    null,
    [],
    {},
    { accounts: null },
    { accounts: [{ account_client_id: empty, account_name: "Demo Brand", account_owner: "dell" }] },
    { accounts: [{ ...validAccount, account_client_id: "not-a-uuid" }] },
    { accounts: [{ ...validAccount, account_name: 42 }] },
    { accounts: [{ ...validAccount, account_owner: 42 }] },
    {
      accounts: [{ ...validAccount, counts: { accounts: 1, total: 3, open_deal: 1, past_client: 0, no_deal_yet: 1 } }],
    },
    {
      accounts: [{ ...validAccount, counts: { accounts: -1, total: 2, open_deal: 1, past_client: 0, no_deal_yet: 1 } }],
    },
    { accounts: [{ ...validAccount, counts: { total: 2, open_deal: 1, past_client: 0, no_deal_yet: 1 } }] },
    {
      accounts: [
        { ...validAccount, counts: { accounts: 1, total: 2, open_deal: 1, past_client: 0, no_deal_yet: 1, extra: 0 } },
      ],
    },
  ]) {
    assert.equal(model.accountsFrom(malformed), null, JSON.stringify(malformed));
  }
});

const vendors = (search: string) => parseViewState("/vendors", search)?.query ?? assert.fail("a vendors address");

test("Vendors open on their tiles; a tile, a search, a filter or a record opens a list", () => {
  assert.equal(showsVendorTiles(vendors("")), true);
  assert.equal(showsVendorTiles(vendors("?owner=dell")), true, "the owner scope counts the tiles");
  for (const search of [
    "?all=true",
    "?category=banker",
    "?no_category=true",
    "?q=Demo",
    "?quiet=true",
    "?relationship=core",
  ])
    assert.equal(showsVendorTiles(vendors(search)), false, search);
  const opened = parseViewState("/vendors", "?record=00000000-0000-4000-8000-000000000001");
  assert.ok(opened);
  assert.equal(opened.query.all, "true", "a record opens over the All list");
  assert.equal(viewHref(opened.query), "/vendors?all=true", "closing it leaves All");
  assert.equal(vendors("?all=true&category=banker").all, "", "a category is its own list");
  assert.equal(showsVendorTiles(parseViewState("/clients", "")?.query), false);
});

test("All is a list of its own read, and the engine never hears the word", () => {
  const all = vendors("?all=true");
  assert.equal(sameQuery(all, vendors("")), false, "leaving the tiles reads the list");
  assert.equal(new URL(listRequestUrl(all), "http://demo.example").searchParams.has("all"), false);
  assert.equal(viewHref(all), "/vendors?all=true");
});

test("Stage chips choose any mix of stages, kept once each in screen order", () => {
  const none = vendors("?category=banker");
  const core = { ...none, relationship: toggledRelationship(none, "core") };
  const two = { ...core, relationship: toggledRelationship(core, "avoid") };
  assert.equal(two.relationship, "core,avoid");
  assert.equal(
    { ...two, relationship: toggledRelationship({ ...two }, "prospective") }.relationship,
    "core,prospective,avoid",
  );
  assert.deepEqual(chosenRelationships({ ...two, relationship: toggledRelationship(two, "core") }), ["avoid"]);
  assert.equal(toggledRelationship(two, ""), "", "All stages clears the choice");
  assert.equal(vendors("?category=banker&relationship=avoid,core,friendly,core").relationship, "core,avoid");
  assert.equal(new URL(viewHref(two), "http://demo.example").searchParams.get("relationship"), "core,avoid");
  assert.equal(sameQuery(none, two), true, "choosing stages re-reads nothing");
  assert.equal(
    filterChips(two).some((chip) => chip.key === "relationship"),
    false,
    "the stage chips show the choice",
  );
});

test("The tiles lead with All vendors, list categories with vendors by name and close with No category", () => {
  const relationship = { core: 1, established: 0, building: 0, prospective: 1, not_rated: 0, parked: 0, avoid: 0 };
  const counts = (count: number) => ({ count, quiet: 0, relationship });
  const summary = {
    all: counts(5),
    no_category: counts(1),
    categories: [
      { slug: "lender", label: "Lender", ...counts(2) },
      { slug: "empty", label: "Aardvark", ...counts(0) },
      { slug: "attorney", label: "Attorney", ...counts(2) },
    ],
  };
  assert.deepEqual(
    vendorTiles(summary).map(({ key, label, count, place }) => [key, label, count, place]),
    [
      ["all", "All vendors", 5, { all: "true" }],
      ["attorney", "Attorney", 2, { category: "attorney" }],
      ["lender", "Lender", 2, { category: "lender" }],
      ["no_category", "No category", 1, { no_category: "true" }],
    ],
  );
  assert.equal(vendorTiles({ ...summary, no_category: counts(0) }).at(-1)?.key, "lender", "no empty No category tile");
});

test("Vendor tiles keep all four stages in place and show only held counts above zero", () => {
  assert.deepEqual(vendorTileMix({ avoid: 1, prospective: 3, parked: 0, core: 2, building: 0, not_rated: 5 }), {
    pipeline: [
      { key: "core", n: 2 },
      { key: "established", n: 0 },
      { key: "building", n: 0 },
      { key: "prospective", n: 3 },
    ],
    held: [
      { key: "not_rated", n: 5 },
      { key: "avoid", n: 1 },
    ],
  });
  assert.deepEqual(vendorTileMix({ parked: 2 }).held, [{ key: "parked", n: 2 }]);
});

test("Vendor categories overlap only when memberships plus uncategorized vendors exceed All vendors", () => {
  const summary = { all: { count: 49 }, no_category: { count: 0 }, categories: [{ count: 24 }, { count: 27 }] };
  assert.equal(vendorsInSeveralCategories(summary), true);
  required(summary.categories[1]).count = 25;
  assert.equal(vendorsInSeveralCategories(summary), false);
  assert.equal(vendorsInSeveralCategories({ ...summary, no_category: { count: 1 } }), true);
});

const clients = (search: string) => parseViewState("/clients", search)?.query ?? assert.fail("a clients address");

test("client lists negotiate check-in dates independently of category counts and detail", () => {
  const query = { ...defaultQuery("clients"), sort: "next_date" };
  const url = new URL(requestUrl(query), "http://demo.example");
  assert.equal(url.searchParams.get("check_in"), "1");
  assert.equal(url.searchParams.get("sort"), "next_date");
  assert.equal(clients("?all=true&sort=last_contact").sort, "last_contact");
  assert.ok(tilesRequestUrls(clients("")).every((url) => !url.includes("check_in")));
  const legacy = listFixture("http://demo.example/api/v1/business/clients?contract=vendor-directory.v2");
  assert.equal(validList(legacy, "clients"), true);
  const signal = { last_touch: "2026-09-14", next_date: "2026-10-01", next_date_label: "Next step" };
  const withSignal = (fields: object) => ({
    ...legacy,
    rows: legacy.rows.map((row) => ({ ...row, ...fields })),
  });
  assert.equal(validList(withSignal(signal), "clients"), true);
  assert.equal(validList(withSignal({ last_touch: null, next_date: null, next_date_label: null }), "clients"), true);
  assert.equal(validList(withSignal({ ...signal, last_touch: "yesterday" }), "clients"), false);
  assert.equal(validList(withSignal({ ...signal, next_date: "2026-02-30" }), "clients"), false);
  assert.equal(validList(withSignal({ ...signal, next_date_label: null }), "clients"), false);
  assert.equal(validList(withSignal({ last_touch: signal.last_touch }), "clients"), false);
  const detail = recordFixture(
    `http://demo.example/api/v1/business/clients/${legacy.rows[0]?.id}?contract=vendor-directory.v2`,
  );
  assert.equal(
    validRecordPayload({ ...detail, record: { ...detail.record, ...signal } }, "clients", detail.record.id),
    false,
  );
});
const mix = (total: number, open_deal = 0, past_client = 0) => ({
  total,
  open_deal,
  past_client,
  no_deal_yet: total - open_deal - past_client,
});

test("Clients open on their tiles; a tile, All, a search, a stage, a filter or a record opens a list", () => {
  assert.equal(showsClientTiles(clients("")), true);
  assert.equal(showsClientTiles(clients("?owner=dell")), true, "the owner scope counts the tiles");
  for (const search of [
    "?all=true",
    "?tile=dental",
    "?tile=national",
    "?tile=other",
    "?q=Demo",
    "?status=active_deal",
    "?practice_type=Dental",
    "?not_set=true",
    "?national_account=any",
    "?tab=anniversaries",
  ])
    assert.equal(showsClientTiles(clients(search)), false, search);
  assert.equal(clients("?tile=Dental").tile, "", "an unknown tile opens the tiles");
  const opened = parseViewState("/clients", "?record=00000000-0000-4000-8000-000000000001");
  assert.equal(opened?.query.all, "true", "a record opens over the All list");
  assert.equal(viewHref(required(opened).query), "/clients?all=true", "closing it leaves All");
  assert.equal(viewHref(clients("?status=active_deal")), "/clients?status=active_deal", "a stage needs no all=true");
  assert.equal(
    viewHref(clients("?tile=dental&status=past_client")),
    "/clients?status=past_client&tile=dental",
    "a stage keeps its tile",
  );
  assert.equal(sameQuery(clients("?tile=dental"), clients("?tile=medical")), false, "another tile reads again");
  assert.equal(sameQuery(clients("?all=true"), clients("")), false, "leaving the tiles reads the list");
  assert.equal(isPracticeTile(clients("?tile=dental")), true);
  assert.equal(isPracticeTile(clients("?tile=national")), false, "National accounts is one engine read");
  assert.equal(isPracticeTile(clients("?tile=other")), true, "Other is read whole from its practice types");
});

test("National accounts reads every account location, and the engine never hears the tile", () => {
  const national = clients("?tile=national");
  const asked = new URL(listRequestUrl(national), "http://demo.example").searchParams;
  assert.equal(asked.get("national_account"), "any");
  assert.equal(asked.has("tile"), false);
  assert.equal(new URL(listRequestUrl(clients("?all=true")), "http://demo.example").searchParams.has("all"), false);
  assert.equal(
    echoesQuery(
      {
        query: {
          dataset: "clients",
          q: null,
          owner: "all",
          scope: "team",
          sort: "name",
          page: 1,
          page_size: 25,
          status: null,
          national_account: "any",
        },
      },
      national,
    ),
    true,
  );
  assert.equal(filterChips(national).length, 0, "the scope bar names the tile, so no chip repeats it");
  const [counted, locations] = tilesRequestUrls(clients("?owner=dell")).map(
    (url) => new URL(url, "http://demo.example").searchParams,
  );
  assert.equal(required(counted).get("tiles"), "true");
  assert.equal(required(counted).get("sort"), "recent");
  assert.equal(required(counted).get("owner"), "dell");
  assert.equal(required(counted).has("national_account"), false);
  assert.equal(
    required(locations).get("national_account"),
    "any",
    "the second read counts national account locations by practice type",
  );
});

test("A practice type falls in the same tile in the App and the engine", () => {
  const labels = [
    "Behavioral health",
    "Cardiology",
    "Chiropractic",
    "Dental",
    "Dermatology",
    "Healthcare",
    "Nephrology",
    "Occupational therapy",
    "Optometry",
    "Oral surgery",
    "Orthodontics",
    "Other",
    "Physical therapy",
    "Primary care",
    "Urgent care",
    "Veterinary",
    "Wound care",
    "Med spa",
    "Functional medicine",
    "Pediatric dentistry",
    "Optical",
    "",
    "  ",
    "Example finance",
  ];
  for (const label of labels) assert.equal(practiceTypeTile(label), clientTileGroupOf(false, label, null), label);
  assert.equal(practiceTypeTile(null), null);
});

test("A client row's tile is the engine's, or by the same rule from an older engine", () => {
  assert.equal(
    clientTile({ client_tile_group: "wellness", is_national_account: false, vertical: "Dental" }),
    "wellness",
  );
  assert.equal(
    clientTile({ client_tile_group: null, is_national_account: false, vertical: "Dental" }),
    null,
    "the engine's blank holds",
  );
  assert.equal(clientTile({ vertical: "Dermatology" }), "medical");
  assert.equal(clientTile({ is_national_account: true, vertical: "Dental" }), "national");
  assert.equal(clientTile({ vertical: null }), null);
  const list = listFixture("http://demo.example/api/v1/business/clients");
  assert.equal(validListPayload(list, "clients"), true);
  const legacy = { ...list, rows: list.rows.map(({ is_national_account: _, client_tile_group: __, ...row }) => row) };
  assert.equal(validListPayload(legacy, "clients"), true, "an engine without the fields still answers a list");
  for (const patch of [{ client_tile_group: "spa" }, { client_tile_group: "other" }, { is_national_account: "yes" }])
    assert.equal(
      validListPayload({ ...list, rows: [{ ...required(list.rows[0]), ...patch }] }, "clients"),
      false,
      JSON.stringify(patch),
    );
  const record = recordFixture(`http://demo.example/api/v1/business/clients/${required(list.rows[0]).id}`);
  assert.equal(validRecordPayload(record, "clients"), true, "a client record carries its tile");
});

test("Client tiles lead with All, give each kind of practice less its national account locations, then National accounts and Other", () => {
  const counts = {
    all: mix(40, 6, 10),
    national_accounts: { accounts: 2, ...mix(7, 2, 1) },
    practice_types: [
      { practice_type: "Dental", ...mix(14, 3, 4) },
      { practice_type: "Orthodontics", ...mix(2, 0, 1) },
      { practice_type: "Dermatology", ...mix(5, 1, 1) },
      { practice_type: "Primary care", ...mix(6, 1, 2) },
      { practice_type: "Veterinary", ...mix(4, 1, 0) },
      { practice_type: "Other", ...mix(3) },
    ],
    not_set: mix(6),
    national: {
      all: mix(7, 2, 1),
      national_accounts: { accounts: 2, ...mix(7, 2, 1) },
      practice_types: [
        { practice_type: "Dental", ...mix(5, 1, 1) },
        { practice_type: "Primary care", ...mix(2, 1, 0) },
      ],
      not_set: mix(0),
    },
  };
  assert.deepEqual(
    clientTiles(counts).map(({ key, label, count, mix, place }) => [key, label, count, mix, place]),
    [
      ["all", "All clients", 40, { open_deal: 6, past_client: 10, no_deal_yet: 24 }, { all: "true" }],
      ["chiropractic", "Chiropractic", 0, { open_deal: 0, past_client: 0, no_deal_yet: 0 }, { tile: "chiropractic" }],
      ["dental", "Dental", 11, { open_deal: 2, past_client: 4, no_deal_yet: 5 }, { tile: "dental" }],
      ["medical", "Medical", 9, { open_deal: 1, past_client: 3, no_deal_yet: 5 }, { tile: "medical" }],
      ["wellness", "Wellness", 0, { open_deal: 0, past_client: 0, no_deal_yet: 0 }, { tile: "wellness" }],
      ["veterinary", "Veterinary", 4, { open_deal: 1, past_client: 0, no_deal_yet: 3 }, { tile: "veterinary" }],
      ["optometry", "Optometry", 0, { open_deal: 0, past_client: 0, no_deal_yet: 0 }, { tile: "optometry" }],
      ["national", "National accounts", 7, { open_deal: 2, past_client: 1, no_deal_yet: 4 }, { tile: "national" }],
      ["other", "Other", 9, { open_deal: 0, past_client: 2, no_deal_yet: 7 }, { tile: "other" }],
    ],
  );
  assert.deepEqual(practiceTileTypes(counts, "dental"), ["Dental", "Orthodontics"]);
  assert.deepEqual(practiceTileTypes(counts, "wellness"), []);
  assert.deepEqual(practiceTileTypes(counts, "other"), ["Other"]);
});

test("Client tiles always add up to All, in clients and in open deals", () => {
  const national = { accounts: 1, ...mix(3, 1, 0) };
  const counts = {
    all: mix(30, 9, 4),
    national_accounts: national,
    practice_types: [
      { practice_type: "Dental", ...mix(8, 3, 1) },
      { practice_type: "Oral surgery", ...mix(2, 1, 0) },
      { practice_type: "Healthcare", ...mix(4, 1, 1) },
      { practice_type: "Other", ...mix(7, 2, 1) },
    ],
    not_set: mix(9, 2, 1),
    national: {
      all: mix(3, 1, 0),
      national_accounts: national,
      practice_types: [{ practice_type: "Other", ...mix(2, 1, 0) }],
      not_set: mix(1),
    },
  };
  const [all, ...rest] = clientTiles(counts);
  const sum = (pick: (tile: (typeof rest)[number]) => number) => rest.reduce((total, tile) => total + pick(tile), 0);
  assert.equal(
    sum((tile) => tile.count),
    required(all).count,
  );
  assert.equal(
    sum((tile) => tile.mix.open_deal ?? 0),
    required(all).mix.open_deal,
  );
  const other = required(rest.find(({ key }) => key === "other"));
  assert.deepEqual(
    [other.count, other.mix.open_deal],
    [13, 3],
    "Other less its national account locations, and Not set",
  );
  assert.deepEqual(other.place, { tile: "other" });
  assert.equal(clients("?tile=other").tile, "other");
});

test("Client tiles split populated categories before empty ones while keeping All first", () => {
  const counts = {
    all: mix(40, 6, 10),
    national_accounts: { accounts: 2, ...mix(7, 2, 1) },
    practice_types: [
      { practice_type: "Dental", ...mix(14, 3, 4) },
      { practice_type: "Orthodontics", ...mix(2, 0, 1) },
      { practice_type: "Dermatology", ...mix(5, 1, 1) },
      { practice_type: "Primary care", ...mix(6, 1, 2) },
      { practice_type: "Veterinary", ...mix(4, 1, 0) },
      { practice_type: "Other", ...mix(3) },
    ],
    not_set: mix(6),
    national: {
      all: mix(7, 2, 1),
      national_accounts: { accounts: 2, ...mix(7, 2, 1) },
      practice_types: [
        { practice_type: "Dental", ...mix(5, 1, 1) },
        { practice_type: "Primary care", ...mix(2, 1, 0) },
      ],
      not_set: mix(0),
    },
  };
  const split = splitClientTiles(clientTiles(counts));
  assert.deepEqual(
    split.populated.map(({ key }) => key),
    ["all", "dental", "medical", "veterinary", "national", "other"],
  );
  assert.deepEqual(
    split.empty.map(({ key }) => key),
    ["chiropractic", "wellness", "optometry"],
  );

  const zero = {
    all: mix(0),
    national_accounts: { accounts: 0, ...mix(0) },
    practice_types: [],
    not_set: mix(0),
    national: {
      all: mix(0),
      national_accounts: { accounts: 0, ...mix(0) },
      practice_types: [],
      not_set: mix(0),
    },
  };
  const allZero = splitClientTiles(clientTiles(zero));
  assert.deepEqual(
    allZero.populated.map(({ key }) => key),
    ["all"],
  );
  assert.deepEqual(
    allZero.empty.map(({ key }) => key),
    ["chiropractic", "dental", "medical", "wellness", "veterinary", "optometry", "national"],
  );
});

test("A practice tile answers whole: its clients only, by name, as one list", () => {
  const base = listFixture("http://demo.example/api/v1/business/clients?tiles=true&contract=vendor-directory.v2");
  const page = (practice_type: string, n: number) =>
    listFixture(
      `http://demo.example/api/v1/business/clients?practice_type=${encodeURIComponent(practice_type)}&page=${n}&contract=vendor-directory.v2`,
    );
  const read = (practice_type: string) => {
    const first = page(practice_type, 1);
    return {
      ...first,
      rows: Array.from({ length: first.page_count }, (_, n) => page(practice_type, n + 1).rows).flat(),
    };
  };
  const dental = read("Dental");
  assert.equal(
    dental.rows.every((row) => row.vertical === "Dental"),
    true,
    "the fixture narrows like the engine",
  );
  const answer = practiceTileAnswer(base, [dental, read("Primary care")], "dental");
  assert.equal(validListPayload(answer, "clients"), true);
  assert.equal(holdsWholeList(answer), true);
  assert.equal(
    answer.rows.some((row) => row.is_national_account),
    false,
    "national account locations have their own tile",
  );
  assert.equal(
    answer.rows.every((row) => row.client_tile_group === "dental"),
    true,
  );
  assert.deepEqual(
    answer.rows.map((row) => row.name),
    answer.rows.map((row) => row.name).toSorted((a, b) => a.localeCompare(b)),
  );
  const empty = practiceTileAnswer(base, [], "wellness");
  assert.equal(validListPayload(empty, "clients"), true, "an empty tile is still a list");
  assert.equal(empty.total, 0);
  const unsorted = {
    ...dental,
    rows: [
      {
        ...required(dental.rows[0]),
        id: "00000000-0000-4000-8000-000000000301",
        vertical: null,
        client_tile_group: "dental",
      },
      {
        ...required(dental.rows[0]),
        id: "00000000-0000-4000-8000-000000000302",
        vertical: null,
        client_tile_group: null,
      },
      {
        ...required(dental.rows[0]),
        id: "00000000-0000-4000-8000-000000000303",
        vertical: null,
        client_tile_group: "national",
        is_national_account: true,
        recorded_client_type: "practice",
      },
      {
        ...required(dental.rows[0]),
        id: "00000000-0000-4000-8000-000000000304",
        vertical: null,
        client_tile_group: "national",
        is_national_account: true,
        recorded_client_type: "national_account",
      },
    ],
  };
  assert.deepEqual(
    practiceTileAnswer(base, [unsorted], "other").rows.map((row) => row.id.slice(-3)),
    ["301", "302", "304"],
    "Other keeps what its reads return, less national account locations; the account's own record is not one",
  );
  const counted = tilesFrom(
    "clients",
    base,
    listFixture(
      "http://demo.example/api/v1/business/clients?tiles=true&national_account=any&contract=vendor-directory.v2",
    ),
  );
  const tile = clientTiles(required(counted)).find(({ key }) => key === "dental");
  assert.equal(tile?.count, answer.total, "the tile counts what it lists");
  assert.equal(tilesFrom("clients", base, { ...base, tiles: undefined }), null, "both counts or none");
});

test("Clients Renewals clears stale status and list params from parsed state and hrefs", () => {
  const fromPast = parseViewState("/clients", "?status=past_client&tab=renewals");
  assert.equal(fromPast?.query.tab, "renewals");
  assert.equal(fromPast?.query.status, "");
  assert.equal(fromPast?.query.all, "");
  assert.equal(viewHref(required(fromPast).query), "/clients?tab=renewals");
  assert.equal(
    viewHref({ ...clients("?status=active_deal&tile=dental&q=Demo"), tab: "renewals" }),
    "/clients?tab=renewals",
  );
  assert.equal(showsClientTiles(required(fromPast).query), false);
});
