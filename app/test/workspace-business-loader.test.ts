import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import {
  attachFixtureLoanPrograms,
  type ListLoaderContext,
  type ListLoaderPorts,
  ListRefusalError,
  type LoaderListPayload,
  type LoaderRecord,
  type LoaderRecordPayload,
  type LoaderRow,
  listKey,
  listReadQuery,
  loadList,
  loadRecord,
  loadVendorEmail,
  openRecordEmail,
  primeList,
  type RecordLoaderContext,
  type RecordLoaderPorts,
  readCounts,
  readDirectoryJson,
  readList,
  readPracticeTile,
  readRefusal,
  readRetainedPage,
  readRetainedPages,
  readWhole,
  retainedPageTarget,
  settleList,
  settleListError,
  settlePracticeTile,
  settleRefusedList,
  settleRefusedRecord,
} from "../src/ui/js/workspace-business-loader.ts";
import {
  createBusinessState,
  type DirectoryDataset,
  defaultQuery,
  listRequestUrl,
  recordRequestUrl,
  type tilesFrom,
  type ViewQuery,
  validListPayload,
} from "../src/ui/js/workspace-business-model.ts";
import type { LoanProgramDetails } from "../src/ui/js/workspace-business-vendor-sections.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";
import { required } from "./test-values.ts";

type TileCounts = NonNullable<ReturnType<typeof tilesFrom>>;

const CLIENT_UUID_1 = "00000000-0000-4000-8000-000000000101";
const CLIENT_UUID_2 = "00000000-0000-4000-8000-000000000102";
const VENDOR_UUID_1 = "00000000-0000-4000-8000-000000000001";
const EMAIL_UUID_1 = "00000000-0000-4000-8000-000000000901";

type ValidatedList = typeof validListPayload extends (payload: unknown, dataset: never) => payload is infer T
  ? T
  : never;
type TestListPayload = LoaderListPayload<LoaderRow, ValidatedList["source"]>;

function syntheticListPayload(
  path: string,
  dataset: DirectoryDataset,
  overrides: Partial<TestListPayload> = {},
): TestListPayload {
  const raw = directoryFixture(`https://example.test${path}`);
  const merged: unknown = { ...raw, ...overrides };
  if (!validListPayload(merged, dataset)) {
    throw new Error(`Synthetic payload for ${path} failed validListPayload`);
  }
  // validListPayload verified the envelope and rows against the directory contract.
  return merged as TestListPayload;
}

function syntheticRecordPayload(
  path: string,
  overrides: Partial<LoaderRecordPayload<LoaderRecord>> = {},
): LoaderRecordPayload<LoaderRecord> {
  const raw = directoryFixture(`https://example.test${path}`);
  if (!raw || typeof raw !== "object" || !("record" in raw)) {
    throw new Error(`Expected synthetic record payload for ${path}`);
  }
  // Synthetic fixture matches the directory record envelope verified by validRecordPayload.
  return { ...(raw as LoaderRecordPayload<LoaderRecord>), ...overrides };
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function queryObject(payload: TestListPayload): Record<string, unknown> {
  return isPlainObject(payload.query) ? payload.query : {};
}

function listPayloadFrom(payload: unknown, dataset: DirectoryDataset | null): TestListPayload | null {
  if (!dataset) return null;
  // validListPayload verified the envelope and rows against the directory contract.
  return validListPayload(payload, dataset) ? (payload as TestListPayload) : null;
}

function setupListHarness(
  t: TestContext,
  {
    dataset = "clients",
    query = defaultQuery(dataset),
    territoryTiles = false,
  }: {
    dataset?: DirectoryDataset;
    query?: ViewQuery;
    territoryTiles?: boolean;
  } = {},
) {
  const { window } = new JSDOM("", { url: `https://example.test/${dataset}` });
  t.after(() => window.close());
  const { document } = window;
  if (territoryTiles) document.documentElement.setAttribute("data-vendor-territory-tiles", "");

  const business = createBusinessState();
  const listView: ListLoaderContext<LoaderRow, ValidatedList["source"]>["view"] = {
    ...business,
    dataset,
    query,
    list: { ...business.list, payload: null },
    record: { ...business.record, payload: null },
    loadedRows: [],
    loadedPageCount: 0,
    failedPage: null,
    refreshFailed: false,
    loadingMore: null,
    tiles: { base: null },
    accounts: { key: null },
  };
  const workspace: ListLoaderContext<LoaderRow, ValidatedList["source"]> = {
    document,
    view: listView,
  };

  const calls: string[] = [];
  const requestedPaths: string[] = [];
  let readListHandler: (path: string) => Promise<Response> = async (path) =>
    Response.json(directoryFixture(`https://example.test${path}`));
  let placeCountsHandler: () => Promise<TileCounts | null> = async () => null;

  const ports: ListLoaderPorts<LoaderRow, ValidatedList["source"]> = {
    presentQuery: () => {
      if (!workspace.view.query) throw new TypeError("Missing query");
      return workspace.view.query;
    },
    presentDataset: () => {
      if (!workspace.view.dataset) throw new TypeError("Missing dataset");
      return workspace.view.dataset;
    },
    listPayload: listPayloadFrom,
    readListRequest: async (path: string) => {
      requestedPaths.push(path);
      return readListHandler(path);
    },
    expireNow: () => {
      calls.push("expireNow");
      workspace.view.signedOut = true;
      workspace.view.list.sequence++;
      workspace.view.list.status = "unauthorized";
      workspace.view.list.payload = null;
      workspace.view.list.code = "AUTHENTICATION_REQUIRED";
      workspace.view.cache.clear();
    },
    loadAccounts: async () => {
      calls.push("loadAccounts");
    },
    loadPlaceCounts: async (key: string) => {
      calls.push(`loadPlaceCounts:${key}`);
    },
    placeCounts: () => placeCountsHandler(),
    renderControls: () => {
      calls.push("renderControls");
    },
    renderChips: () => {
      calls.push("renderChips");
    },
    renderList: () => {
      calls.push("renderList");
    },
  };

  return {
    window,
    document,
    workspace,
    ports,
    calls,
    requestedPaths,
    setReadList: (handler: (path: string) => Promise<Response>) => {
      readListHandler = handler;
    },
    setPlaceCounts: (handler: () => Promise<TileCounts | null>) => {
      placeCountsHandler = handler;
    },
  };
}

function setupRecordHarness(
  t: TestContext,
  {
    dataset = "clients",
    recordId = CLIENT_UUID_1,
    url = `https://example.test/${dataset}?record=${recordId ?? ""}`,
    bootMode = "live",
  }: {
    dataset?: DirectoryDataset;
    recordId?: string | null;
    url?: string;
    bootMode?: string;
  } = {},
) {
  const { window } = new JSDOM("", { url });
  t.after(() => window.close());
  const { document } = window;
  const { el, fragment } = dom(document);

  Object.defineProperty(globalThis, "CSS", { configurable: true, value: { escape: String } });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "CSS");
  });

  const panelTitle = el("h2", { id: "recordTitle", tabindex: "-1" }, "Record");
  const panelBody = el("div", { id: "recordBody" });
  document.body.append(panelTitle, panelBody);

  const calls: string[] = [];
  const fetchCalls: string[] = [];
  const focused: (Element | null | undefined)[] = [];
  const failures: { operation: string; error: unknown }[] = [];
  const activityCalls: { id: string; record: LoaderRecord }[] = [];
  const roleCalls: { id: string; ruling: string | null }[] = [];
  const prefetchCalls: { id: string; sequence: number }[] = [];

  let fetchHandler: (path: string, init?: RequestInit) => Promise<Response> = async (path) =>
    Response.json(directoryFixture(`https://example.test${path}`));
  let loanProgramHandler: (id: string) => Promise<LoanProgramDetails | null> = async () => null;

  const workspace: RecordLoaderContext<LoaderRecord> = {
    window,
    el,
    fragment,
    dom: { panelTitle, panelBody },
    initialBootMode: { mode: bootMode },
    fetchRead: async (path: string, init?: RequestInit) => {
      fetchCalls.push(path);
      return fetchHandler(path, init);
    },
    view: {
      dataset,
      signedOut: false,
      recordId,
      email: null,
      filedEmail: null,
      role: { id: null, value: null },
      record: {
        id: null,
        status: "idle",
        payload: null,
        code: null,
        sequence: 0,
        emailThread: undefined,
      },
    },
  };

  const ports: RecordLoaderPorts<LoaderRecord> = {
    presentDataset: () => {
      if (!workspace.view.dataset) throw new TypeError("Missing dataset");
      return workspace.view.dataset;
    },
    prefetchClientDealsFor: (id: string, sequence: number) => {
      prefetchCalls.push({ id, sequence });
      calls.push(`prefetch:${id}:${sequence}`);
    },
    renderRecordPanel: () => {
      calls.push("renderRecordPanel");
    },
    renderList: () => {
      calls.push("renderList");
    },
    focusWithoutScrolling: (element) => {
      focused.push(element);
      if (element instanceof window.HTMLElement) element.focus({ preventScroll: true });
    },
    expireNow: () => {
      calls.push("expireNow");
      workspace.view.signedOut = true;
      workspace.view.record.sequence++;
      workspace.view.record.status = "unauthorized";
      workspace.view.record.payload = null;
      workspace.view.record.code = "AUTHENTICATION_REQUIRED";
    },
    reportDirectoryFailure: (operation, error) => {
      failures.push({ operation, error });
      calls.push(`report:${operation}`);
    },
    getFixtureLoanPrograms: (id: string) => loanProgramHandler(id),
    loadActivity: (id, record) => {
      activityCalls.push({ id, record });
      calls.push(`loadActivity:${id}`);
    },
    loadRole: (id, ruling) => {
      roleCalls.push({ id, ruling });
      calls.push(`loadRole:${id}:${ruling ?? ""}`);
    },
  };

  return {
    window,
    document,
    el,
    panelTitle,
    panelBody,
    workspace,
    ports,
    calls,
    fetchCalls,
    focused,
    failures,
    activityCalls,
    roleCalls,
    prefetchCalls,
    setFetch: (handler: (path: string, init?: RequestInit) => Promise<Response>) => {
      fetchHandler = handler;
    },
    setLoanPrograms: (handler: (id: string) => Promise<LoanProgramDetails | null>) => {
      loanProgramHandler = handler;
    },
  };
}

test("retainedPageTarget, listKey, and listReadQuery compute refresh page target, cache key, and markets flag", (t) => {
  const { workspace } = setupListHarness(t, { dataset: "vendors", territoryTiles: false });
  workspace.view.loadedPageCount = 3;
  workspace.view.failedPage = 4;

  assert.equal(retainedPageTarget(workspace, "initial"), 1);
  assert.equal(retainedPageTarget(workspace, "navigate"), 1);
  assert.equal(retainedPageTarget(workspace, "background"), 4);

  workspace.view.failedPage = null;
  assert.equal(retainedPageTarget(workspace, "background"), 3);

  workspace.view.loadedPageCount = 0;
  assert.equal(retainedPageTarget(workspace, "background"), 1);

  const clientQuery = { ...defaultQuery("clients"), all: "true" };
  const clientKeyUrl = new URL(listKey(clientQuery), "https://example.test");
  assert.equal(clientKeyUrl.searchParams.get("tiles"), "true");
  assert.equal(clientKeyUrl.searchParams.get("check_in"), "1");

  for (const narrowed of [{ status: "no_deal_yet" }, { q: "dental" }, { scope: "mine" }, { owner: "dell" }]) {
    const narrowedUrl = new URL(listKey({ ...clientQuery, ...narrowed }), "https://example.test");
    assert.equal(narrowedUrl.searchParams.get("tiles"), "true", `${JSON.stringify(narrowed)} asks for tiles`);
    assert.equal(narrowedUrl.searchParams.get("check_in"), "1", `${JSON.stringify(narrowed)} keeps check_in`);
  }

  const ownerGrouped = new URL(listKey({ ...clientQuery, group: "owner" }), "https://example.test");
  assert.equal(ownerGrouped.searchParams.has("tiles"), false);
  assert.equal(ownerGrouped.searchParams.get("check_in"), "1");

  const tileQuery = { ...defaultQuery("clients"), tile: "dental" };
  assert.equal(listKey(tileQuery), `${listRequestUrl(tileQuery)}#dental`);
  assert.equal(new URL(listKey(tileQuery), "https://example.test").searchParams.has("tiles"), false);

  const vendorAll = { ...defaultQuery("vendors"), all: "true", page: 3 };
  const readAll = listReadQuery(workspace, vendorAll, "vendors");
  assert.equal(readAll.page, 1);
  assert.equal(readAll.markets, true);

  const vendorCategory = { ...defaultQuery("vendors"), category: "lender", page: 2 };
  const readCatNoFlag = listReadQuery(workspace, vendorCategory, "vendors");
  assert.equal(readCatNoFlag.page, 1);
  assert.equal("markets" in readCatNoFlag, false);

  workspace.document.documentElement.setAttribute("data-vendor-territory-tiles", "");
  const readCatWithFlag = listReadQuery(workspace, vendorCategory, "vendors");
  assert.equal(readCatWithFlag.markets, true);
});

test("primeList restores cached rows on initial/history, preserves background same-key payload, and refuses cache when signed out", (t) => {
  const { workspace, ports } = setupListHarness(t, { dataset: "clients" });
  const query = { ...defaultQuery("clients"), all: "true" };
  const key = listKey(query);
  const cached = syntheticListPayload(listRequestUrl(query), "clients");
  workspace.view.cache.set(key, cached);

  primeList(workspace, "initial", key, "clients", ports);
  assert.equal(workspace.view.list.status, "refreshing");
  assert.equal(workspace.view.list.payload, cached);
  assert.equal(workspace.view.loadedPageCount, 1);
  assert.deepEqual(workspace.view.loadedRows, cached.rows);
  assert.notEqual(workspace.view.loadedRows, cached.rows);

  // Navigate does not open cache; clears payload and enters loading.
  primeList(workspace, "navigate", key, "clients", ports);
  assert.equal(workspace.view.list.status, "loading");
  assert.equal(workspace.view.list.payload, null);
  assert.deepEqual(workspace.view.loadedRows, []);
  assert.equal(workspace.view.loadedPageCount, 0);

  // History restores cache again.
  primeList(workspace, "history", key, "clients", ports);
  assert.equal(workspace.view.list.status, "refreshing");
  assert.equal(workspace.view.list.payload, cached);

  // Background refresh for same key keeps existing payload & loadedPageCount.
  workspace.view.loadedPageCount = 2;
  primeList(workspace, "background", key, "clients", ports);
  assert.equal(workspace.view.list.status, "refreshing");
  assert.equal(workspace.view.list.payload, cached);
  assert.equal(workspace.view.loadedPageCount, 2);

  // Background refresh for a different key clears stale rows.
  primeList(workspace, "background", `${key}&q=other`, "clients", ports);
  assert.equal(workspace.view.list.status, "loading");
  assert.equal(workspace.view.list.payload, null);
  assert.equal(workspace.view.loadedPageCount, 0);

  // Signed-out state never opens cache and reports unauthorized.
  workspace.view.signedOut = true;
  primeList(workspace, "initial", key, "clients", ports);
  assert.equal(workspace.view.list.status, "unauthorized");
  assert.equal(workspace.view.list.code, "AUTHENTICATION_REQUIRED");
  assert.equal(workspace.view.list.payload, null);
});

test("readRefusal and settleRefusedList handle expiry, 403 non-retention, 500 retention, and stale sequences", async (t) => {
  const { workspace, ports, calls } = setupListHarness(t, { dataset: "clients" });
  const query = { ...defaultQuery("clients"), all: "true" };
  const existing = syntheticListPayload(listRequestUrl(query), "clients");

  assert.deepEqual(await readRefusal(Response.json({ error: "QUERY_INVALID" }, { status: 400 })), {
    expired: false,
    code: "QUERY_INVALID",
  });
  assert.deepEqual(await readRefusal(Response.json({ error: { code: "RATE_LIMITED" } }, { status: 429 })), {
    expired: false,
    code: "RATE_LIMITED",
  });
  assert.deepEqual(await readRefusal(new Response("not-json", { status: 403 })), {
    expired: false,
    code: "AUTHORIZATION_REFUSED",
  });
  assert.deepEqual(await readRefusal(new Response("not-json", { status: 500 })), {
    expired: false,
    code: "INTERNAL_ERROR",
  });
  assert.deepEqual(await readRefusal(Response.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 403 })), {
    expired: true,
    code: "AUTHENTICATION_REQUIRED",
  });

  // 500 with retainOnError retains existing payload and sets refreshFailed.
  workspace.view.list.sequence = 2;
  workspace.view.list.payload = existing;
  await settleRefusedList(workspace, Response.json({ error: "UPSTREAM_DOWN" }, { status: 500 }), 2, ports, true);
  assert.equal(workspace.view.list.status, "ready");
  assert.equal(workspace.view.list.payload, existing);
  assert.equal(workspace.view.refreshFailed, true);

  // 403 NEVER retains existing payload even when retainOnError is true.
  await settleRefusedList(workspace, Response.json({ error: "FORBIDDEN_SCOPE" }, { status: 403 }), 2, ports, true);
  assert.equal(workspace.view.list.status, "error");
  assert.equal(workspace.view.list.code, "FORBIDDEN_SCOPE");
  assert.equal(workspace.view.list.payload, null);
  assert.equal(workspace.view.refreshFailed, false);

  // Stale non-expired refusal is ignored.
  calls.splice(0);
  workspace.view.list.sequence = 5;
  await settleRefusedList(workspace, Response.json({ error: "QUERY_INVALID" }, { status: 400 }), 4, ports, false);
  assert.equal(calls.length, 0);

  // Expired refusal fires expireNow even when the sequence is stale.
  await settleRefusedList(
    workspace,
    Response.json({ error: "AUTHENTICATION_REQUIRED" }, { status: 403 }),
    4,
    ports,
    false,
  );
  assert.ok(calls.includes("expireNow"));
  assert.equal(workspace.view.signedOut, true);
});

test("settleList and settleListError enforce stale-sequence guards, retention vs clearing, and ListRefusalError clearing", (t) => {
  const { workspace, ports, calls } = setupListHarness(t, { dataset: "clients" });
  const query = { ...defaultQuery("clients"), all: "true" };
  const key = listKey(query);
  const existing = syntheticListPayload(listRequestUrl(query), "clients");
  workspace.view.list.key = key;
  workspace.view.list.sequence = 3;

  // Stale sequence is ignored.
  settleList(workspace, { status: "ready", payload: existing }, 2, ports);
  assert.equal(workspace.view.list.payload, null);
  assert.deepEqual(calls, []);

  // Ready restores signedOut, saves facets, remembers payload, and renders all three surfaces.
  workspace.view.signedOut = true;
  settleList(workspace, { status: "ready", payload: existing }, 3, ports);
  assert.equal(workspace.view.signedOut, false);
  assert.equal(workspace.view.list.status, "ready");
  assert.equal(workspace.view.list.payload, existing);
  assert.equal(workspace.view.refreshFailed, false);
  assert.equal(workspace.view.cache.get(key), existing);
  assert.deepEqual(calls, ["renderControls", "renderChips", "renderList"]);

  // Generic error with retainOnError=true retains payload and marks refreshFailed.
  calls.length = 0;
  settleListError(workspace, new Error("network down"), 3, ports, true);
  assert.equal(workspace.view.list.status, "ready");
  assert.equal(workspace.view.list.code, null);
  assert.equal(workspace.view.list.payload, existing);
  assert.equal(workspace.view.refreshFailed, true);
  assert.deepEqual(calls, ["renderControls", "renderChips", "renderList"]);

  // ListRefusalError always clears payload even when retainOnError=true.
  calls.length = 0;
  settleListError(workspace, new ListRefusalError("AUTHORIZATION_REFUSED"), 3, ports, true);
  assert.equal(workspace.view.list.status, "error");
  assert.equal(workspace.view.list.code, "AUTHORIZATION_REFUSED");
  assert.equal(workspace.view.list.payload, null);
  assert.equal(workspace.view.refreshFailed, false);

  // Stale settleListError is ignored.
  calls.length = 0;
  settleListError(workspace, new Error("late error"), 2, ports, false);
  assert.deepEqual(calls, []);

  // Generic error with retainOnError=false settles DEPENDENCY_UNAVAILABLE and clears payload.
  workspace.view.list.payload = existing;
  settleListError(workspace, new Error("offline"), 3, ports, false);
  assert.equal(workspace.view.list.status, "error");
  assert.equal(workspace.view.list.code, "DEPENDENCY_UNAVAILABLE");
  assert.equal(workspace.view.list.payload, null);
});

test("readRetainedPages loads pages 2..target and rejects total drift, duplicate rows, 401, 403, and stale sequences", async (t) => {
  const { workspace, ports, calls, setReadList } = setupListHarness(t, { dataset: "clients" });
  const query = { ...defaultQuery("clients"), all: "true" };
  const basePayload = syntheticListPayload(listRequestUrl(query), "clients");
  const sampleRow = basePayload.rows[0];
  assert.ok(sampleRow);

  const page1Row = { ...sampleRow, id: CLIENT_UUID_1, name: "Northwind Dental" };
  const page2Row = { ...sampleRow, id: CLIENT_UUID_2, name: "Southwind Dental" };
  const page1: TestListPayload = {
    ...basePayload,
    total: 26,
    page: 1,
    page_size: 25,
    page_count: 2,
    out_of_range: false,
    rows: [page1Row],
  };
  const page2: TestListPayload = {
    ...basePayload,
    total: 26,
    page: 2,
    page_size: 25,
    page_count: 2,
    out_of_range: false,
    query: { ...queryObject(basePayload), page: 2 },
    rows: [page2Row],
  };

  workspace.view.list.sequence = 1;
  setReadList(async () => Response.json(page2));
  const combined = await readRetainedPages(workspace, query, page1, 3, 1, ports, true);
  assert.deepEqual(
    combined?.map((row) => row.id),
    [CLIENT_UUID_1, CLIENT_UUID_2],
  );

  // Duplicate row across pages settles FRESHNESS_UNKNOWN (retaining payload on refresh).
  workspace.view.list.payload = page1;
  setReadList(async () => Response.json({ ...page2, rows: [page1Row] }));
  const overlap = await readRetainedPage(workspace, query, 2, page1, [page1Row], 1, true, ports);
  assert.equal(overlap, null);
  assert.equal(workspace.view.refreshFailed, true);

  // Total mismatch clears payload when retainOnError is false.
  setReadList(async () => Response.json({ ...page2, total: 27 }));
  const totalDrift = await readRetainedPage(workspace, query, 2, page1, [page1Row], 1, false, ports);
  assert.equal(totalDrift, null);
  assert.equal(workspace.view.list.status, "error");
  assert.equal(workspace.view.list.code, "FRESHNESS_UNKNOWN");

  // 403 on retained page settles refusal code without retaining payload.
  workspace.view.list.payload = page1;
  setReadList(async () => Response.json({ error: "FORBIDDEN_PAGE" }, { status: 403 }));
  const refused = await readRetainedPage(workspace, query, 2, page1, [page1Row], 1, true, ports);
  assert.equal(refused, null);
  assert.equal(workspace.view.list.status, "error");
  assert.equal(workspace.view.list.code, "FORBIDDEN_PAGE");
  assert.equal(workspace.view.list.payload, null);

  // 500 on retained page settles FRESHNESS_UNKNOWN and retains payload when retainOnError is true.
  workspace.view.list.payload = page1;
  workspace.view.refreshFailed = false;
  setReadList(async () => Response.json({ error: "TEMP_ERROR" }, { status: 500 }));
  const failed500 = await readRetainedPage(workspace, query, 2, page1, [page1Row], 1, true, ports);
  assert.equal(failed500, null);
  assert.equal(workspace.view.list.status, "ready");
  assert.equal(workspace.view.refreshFailed, true);

  // Stale sequence after fetch returns null without settling.
  calls.splice(0);
  setReadList(async () => {
    workspace.view.list.sequence = 9;
    return Response.json(page2);
  });
  const stale = await readRetainedPage(workspace, query, 2, page1, [page1Row], 1, false, ports);
  assert.equal(stale, null);
  assert.equal(calls.length, 0);

  // 401 on retained page calls expireNow even when sequence changed.
  setReadList(async () => Response.json({}, { status: 401 }));
  const expired = await readRetainedPage(workspace, query, 2, page1, [page1Row], 1, false, ports);
  assert.equal(expired, null);
  assert.ok(calls.includes("expireNow"));
});

test("readCounts, readList, and loadList coordinate counts, tabs, tiles, stale guards, and 401 expiry", async (t) => {
  const { workspace, ports, calls, requestedPaths, setReadList } = setupListHarness(t, { dataset: "clients" });
  const query = { ...defaultQuery("clients"), all: "true" };
  workspace.view.query = query;

  // Non-background readCounts starts loadAccounts once when owner key differs and returns [].
  const initialCounts = readCounts(workspace, "initial", query, query, "clients", ports);
  assert.equal(initialCounts.length, 0);
  assert.deepEqual(calls, ["loadAccounts"]);

  // Background readCounts returns promises for loadAccounts + loadPlaceCounts.
  calls.length = 0;
  const bgCounts = readCounts(workspace, "background", query, query, "clients", ports);
  await Promise.all(bgCounts);
  assert.equal(bgCounts.length, 2);
  assert.deepEqual(calls, ["loadAccounts", "loadPlaceCounts:clients:all"]);

  // Tab query skips fetching and renders list directly.
  calls.length = 0;
  requestedPaths.length = 0;
  workspace.view.query = { ...defaultQuery("clients"), tab: "anniversaries" };
  workspace.view.failedPage = 2;
  workspace.view.refreshFailed = true;
  await loadList(workspace, ports, "navigate");
  assert.equal(workspace.view.failedPage, null);
  assert.equal(workspace.view.refreshFailed, false);
  assert.deepEqual(requestedPaths, []);
  assert.deepEqual(calls, ["renderList"]);

  // Tile view increments list.sequence and renders without fetching.
  calls.length = 0;
  workspace.view.query = defaultQuery("clients");
  const seqBeforeTiles = workspace.view.list.sequence;
  await readList(workspace, "initial", workspace.view.query, workspace.view.query, "clients", ports);
  assert.equal(workspace.view.list.sequence, seqBeforeTiles + 1);
  assert.deepEqual(requestedPaths, []);
  assert.deepEqual(calls, ["renderList"]);

  // Stale 200 answer is dropped before reading retained pages and does not overwrite the newer payload.
  workspace.view.query = query;
  const firstPayload = syntheticListPayload(listRequestUrl(query), "clients");
  const sampleRow = firstPayload.rows[0];
  assert.ok(sampleRow);
  const stalePage1 = { ...firstPayload, total: 26, page: 1, page_size: 25, page_count: 2, rows: [sampleRow] };
  const firstGate = Promise.withResolvers<void>();
  let fetchIndex = 0;
  requestedPaths.splice(0);
  setReadList(async () => {
    fetchIndex++;
    if (fetchIndex === 1) {
      await firstGate.promise;
      return Response.json(stalePage1);
    }
    return Response.json(firstPayload);
  });
  workspace.view.loadedPageCount = 2;
  const firstLoad = loadList(workspace, ports, "background");
  const secondLoad = loadList(workspace, ports, "navigate");
  await secondLoad;
  assert.equal(workspace.view.list.status, "ready");
  assert.equal(workspace.view.list.payload?.total, firstPayload.total);
  const pathsAfterWinner = requestedPaths.length;
  const winningSequence = workspace.view.list.sequence;
  firstGate.resolve();
  await firstLoad;
  assert.equal(workspace.view.list.sequence, winningSequence);
  assert.equal(workspace.view.list.payload?.total, firstPayload.total);
  assert.equal(requestedPaths.length, pathsAfterWinner);

  // Stale 401 STILL expires the session (expiry check runs before sequence guard).
  const expireGate = Promise.withResolvers<void>();
  setReadList(async () => {
    await expireGate.promise;
    return Response.json({}, { status: 401 });
  });
  const expiredRead = readList(workspace, "navigate", query, query, "clients", ports);
  workspace.view.list.sequence++;
  expireGate.resolve();
  await expiredRead;
  assert.equal(workspace.view.signedOut, true);
  assert.ok(calls.includes("expireNow"));

  // Once signed out, loadList is a no-op.
  requestedPaths.length = 0;
  await loadList(workspace, ports, "initial");
  assert.deepEqual(requestedPaths, []);
});

test("readWhole, readPracticeTile, and settlePracticeTile assemble multi-type practice tiles and enforce refusal/stale guards", async (t) => {
  const { workspace, ports, requestedPaths, setReadList, setPlaceCounts } = setupListHarness(t, {
    dataset: "clients",
  });
  const baseQuery = { ...defaultQuery("clients"), all: "true" };
  const basePayload = syntheticListPayload(listRequestUrl(baseQuery), "clients");
  const sampleRow = basePayload.rows[0];
  assert.ok(sampleRow);

  const dentalRowA = {
    ...sampleRow,
    id: CLIENT_UUID_2,
    name: "Zeta Dental",
    vertical: "General Dentistry",
    client_tile_group: "dental",
    is_national_account: false,
  };
  const dentalRowB = {
    ...sampleRow,
    id: CLIENT_UUID_1,
    name: "Alpha Dental",
    vertical: "Orthodontics",
    client_tile_group: "dental",
    is_national_account: false,
  };
  const nationalRow = {
    ...sampleRow,
    id: "00000000-0000-4000-8000-000000000103",
    name: "Beta National Dental",
    vertical: "General Dentistry",
    client_tile_group: "national",
    is_national_account: true,
  };

  const clientTileCounts: TileCounts = {
    all: { total: 3, open_deal: 1, past_client: 1, no_deal_yet: 1 },
    not_set: { total: 0, open_deal: 0, past_client: 0, no_deal_yet: 0 },
    national_accounts: { total: 1, open_deal: 0, past_client: 0, no_deal_yet: 1, accounts: 1 },
    practice_types: [
      { practice_type: "General Dentistry", total: 2, open_deal: 1, past_client: 0, no_deal_yet: 1 },
      { practice_type: "Orthodontics", total: 1, open_deal: 0, past_client: 1, no_deal_yet: 0 },
    ],
    national: {
      all: { total: 1, open_deal: 0, past_client: 0, no_deal_yet: 1 },
      not_set: { total: 0, open_deal: 0, past_client: 0, no_deal_yet: 0 },
      national_accounts: { total: 1, open_deal: 0, past_client: 0, no_deal_yet: 1, accounts: 1 },
      practice_types: [{ practice_type: "General Dentistry", total: 1, open_deal: 0, past_client: 0, no_deal_yet: 1 }],
    },
  };

  // Missing counts or base throws Tile counts unavailable.
  setPlaceCounts(async () => null);
  await assert.rejects(
    readPracticeTile(workspace, { ...defaultQuery("clients"), tile: "dental" }, ports),
    /Tile counts unavailable/,
  );

  workspace.view.tiles.base = basePayload;
  setPlaceCounts(async () => clientTileCounts);
  setReadList(async (path) => {
    const url = new URL(path, "https://example.test");
    const type = url.searchParams.get("practice_type");
    const rows = type === "Orthodontics" ? [dentalRowB] : [dentalRowA, nationalRow];
    return Response.json({
      ...basePayload,
      query: { ...queryObject(basePayload), practice_type: type ?? "", sort: "name", page: 1 },
      total: rows.length,
      page: 1,
      page_size: 25,
      page_count: 1,
      out_of_range: false,
      rows,
    });
  });

  const tileQuery = { ...defaultQuery("clients"), tile: "dental" };
  const tilePayload = await readPracticeTile(workspace, tileQuery, ports);
  // National account row is excluded by clientTile; remaining rows sorted by name.
  assert.deepEqual(
    tilePayload.rows.map((row) => row.name),
    ["Alpha Dental", "Zeta Dental"],
  );
  assert.equal(tilePayload.total, 2);

  // practice_type filter narrows to only that type.
  requestedPaths.length = 0;
  const narrowed = await readPracticeTile(workspace, { ...tileQuery, practice_type: "orthodontics" }, ports);
  assert.equal(requestedPaths.length, 1);
  assert.deepEqual(
    narrowed.rows.map((row) => row.name),
    ["Alpha Dental"],
  );

  // not_set yields empty rows with base source and zero list requests.
  requestedPaths.length = 0;
  const notSet = await readPracticeTile(workspace, { ...tileQuery, not_set: "true" }, ports);
  assert.equal(requestedPaths.length, 0);
  assert.equal(notSet.total, 0);
  assert.deepEqual(notSet.source, basePayload.source);

  // settlePracticeTile populates loadedRows for the current sequence and drops late tile settlements.
  workspace.view.list.sequence = 4;
  workspace.view.list.key = listKey(tileQuery);
  workspace.view.failedPage = 2;
  await settlePracticeTile(workspace, tileQuery, 4, ports);
  assert.equal(workspace.view.list.status, "ready");
  assert.equal(workspace.view.failedPage, null);
  assert.equal(workspace.view.loadedPageCount, 1);
  assert.equal(workspace.view.loadedRows?.length, 2);

  const lateTileGate = Promise.withResolvers<void>();
  setReadList(async (path) => {
    await lateTileGate.promise;
    const url = new URL(path, "https://example.test");
    const type = url.searchParams.get("practice_type");
    const rows = type === "Orthodontics" ? [dentalRowB] : [dentalRowA, nationalRow];
    return Response.json({
      ...basePayload,
      query: { ...queryObject(basePayload), practice_type: type ?? "", sort: "name", page: 1 },
      total: rows.length,
      page: 1,
      page_size: 25,
      page_count: 1,
      out_of_range: false,
      rows,
    });
  });
  const lateTilePromise = settlePracticeTile(workspace, tileQuery, 4, ports);
  workspace.view.list.sequence = 5;
  const newerRows = [sampleRow];
  workspace.view.loadedRows = newerRows;
  workspace.view.loadedPageCount = 3;
  workspace.view.failedPage = 4;
  settleList(workspace, { status: "ready", payload: basePayload }, 5, ports);
  lateTileGate.resolve();
  await lateTilePromise;
  assert.equal(workspace.view.list.sequence, 5);
  assert.equal(workspace.view.list.payload, basePayload);
  assert.deepEqual(workspace.view.loadedRows, newerRows);
  assert.equal(workspace.view.loadedPageCount, 3);
  assert.equal(workspace.view.failedPage, 4);

  // readWhole throws ListRefusalError on 403.
  setReadList(async () => Response.json({ error: "FORBIDDEN_PRACTICE" }, { status: 403 }));
  await assert.rejects(
    readWhole({ ...defaultQuery("clients"), practice_type: "Orthodontics" }, ports),
    (error: unknown) => error instanceof ListRefusalError && error.code === "FORBIDDEN_PRACTICE",
  );
});

test("the Other tile reads every practice type outside the named tiles and Not set, leaving national accounts out", async (t) => {
  const { workspace, ports, requestedPaths, setReadList, setPlaceCounts } = setupListHarness(t, { dataset: "clients" });
  const basePayload = syntheticListPayload(listRequestUrl({ ...defaultQuery("clients"), all: "true" }), "clients");
  const sampleRow = required(basePayload.rows[0]);
  const row = (id: string, name: string, vertical: string | null, group: string | null, national = false) => ({
    ...sampleRow,
    id: `00000000-0000-4000-8000-00000000020${id}`,
    name,
    vertical,
    client_tile_group: group,
    is_national_account: national,
  });
  const rowsFor: Record<string, ReturnType<typeof row>[]> = {
    Other: [row("1", "Zulu Books", "Other", null), row("2", "National Shop", "Other", "national", true)],
    "": [row("3", "Alpha Unsorted", null, null), row("4", "Mike Smiles", null, "dental")],
  };
  const none = { total: 0, open_deal: 0, past_client: 0, no_deal_yet: 0 };
  const counts: TileCounts = {
    all: { total: 5, open_deal: 0, past_client: 0, no_deal_yet: 5 },
    not_set: { total: 2, open_deal: 0, past_client: 0, no_deal_yet: 2 },
    national_accounts: { total: 1, open_deal: 0, past_client: 0, no_deal_yet: 1, accounts: 1 },
    practice_types: [
      { practice_type: "Dental", total: 1, open_deal: 0, past_client: 0, no_deal_yet: 1 },
      { practice_type: "Other", total: 2, open_deal: 0, past_client: 0, no_deal_yet: 2 },
    ],
    national: {
      all: { total: 1, open_deal: 0, past_client: 0, no_deal_yet: 1 },
      not_set: none,
      national_accounts: { total: 1, open_deal: 0, past_client: 0, no_deal_yet: 1, accounts: 1 },
      practice_types: [{ practice_type: "Other", total: 1, open_deal: 0, past_client: 0, no_deal_yet: 1 }],
    },
  };
  setPlaceCounts(async () => counts);
  workspace.view.tiles.base = basePayload;
  setReadList(async (path) => {
    const type = new URL(path, "https://example.test").searchParams.get("practice_type") ?? "missing";
    const rows = rowsFor[type] ?? [];
    return Response.json({
      ...basePayload,
      query: { ...queryObject(basePayload), practice_type: type, sort: "name", page: 1 },
      total: rows.length,
      page: 1,
      page_size: 25,
      page_count: 1,
      out_of_range: false,
      rows,
    });
  });

  const other = { ...defaultQuery("clients"), tile: "other" };
  const answer = await readPracticeTile(workspace, other, ports);
  assert.deepEqual(
    requestedPaths.map((path) => new URL(path, "https://example.test").searchParams.get("practice_type")),
    ["Other", ""],
  );
  assert.deepEqual(
    answer.rows.map((client) => client.name),
    ["Alpha Unsorted", "Mike Smiles", "Zulu Books"],
  );

  requestedPaths.length = 0;
  const notSet = await readPracticeTile(workspace, { ...other, not_set: "true" }, ports);
  assert.equal(requestedPaths.length, 1);
  assert.deepEqual(
    notSet.rows.map((client) => client.name),
    ["Alpha Unsorted", "Mike Smiles"],
  );

  requestedPaths.length = 0;
  const chosen = await readPracticeTile(workspace, { ...other, practice_type: "other" }, ports);
  assert.equal(requestedPaths.length, 1, "a Filter choice of practice type leaves Not set out");
  assert.deepEqual(
    chosen.rows.map((client) => client.name),
    ["Zulu Books"],
  );

  requestedPaths.length = 0;
  setPlaceCounts(async () => ({ ...counts, not_set: none }));
  await readPracticeTile(workspace, other, ports);
  assert.equal(requestedPaths.length, 1, "no client without a practice type, no read for them");
});

test("loadVendorEmail and openRecordEmail render threads, focus entries, report failures, and guard stale sequences", async (t) => {
  const { el, panelBody, workspace, ports, calls, fetchCalls, focused, failures, setFetch } = setupRecordHarness(t, {
    dataset: "vendors",
    recordId: VENDOR_UUID_1,
  });

  const details = el("details", null, el("summary", null, "Subject line"));
  const slot = el("div", { "data-vendor-thread": "" });
  const entry = el("div", { "data-vendor-entry": EMAIL_UUID_1 }, details, slot);
  let scrolled = false;
  entry.scrollIntoView = () => {
    scrolled = true;
  };
  panelBody.append(entry);

  workspace.view.record.sequence = 3;
  const emailRead: { fetch: Promise<Response> | null; body: Promise<unknown> | null } = { fetch: null, body: null };
  const baseFetchRead = workspace.fetchRead;
  workspace.fetchRead = (path, init) => {
    const pending = baseFetchRead(path, init);
    emailRead.fetch = pending;
    return pending;
  };
  setFetch(async () => {
    const response = Response.json({
      subject: "Equipment financing follow-up",
      thread: [
        {
          activity_id: "00000000-0000-4000-8000-000000000902",
          sender_name: "Alex Lender",
          happened_at: "2026-12-01T15:00:00Z",
          body: "Synthetic email body.",
          folded: "",
        },
      ],
    });
    const readBody = response.json.bind(response);
    response.json = () => {
      const body = readBody();
      emailRead.body = body;
      return body;
    };
    return response;
  });

  workspace.view.email = EMAIL_UUID_1;
  workspace.view.filedEmail = EMAIL_UUID_1;
  openRecordEmail(workspace, VENDOR_UUID_1, true, 3, ports);
  assert.equal(details.open, true);
  assert.equal(scrolled, true);
  assert.equal(focused[0], details.querySelector("summary"));
  assert.deepEqual(fetchCalls, [`/api/engine/vendors/${VENDOR_UUID_1}/emails/${EMAIL_UUID_1}`]);
  assert.ok(emailRead.fetch, "openRecordEmail should start the filed email read");

  await emailRead.fetch;
  assert.ok(emailRead.body, "loadVendorEmail should read the filed email JSON body");
  await emailRead.body;
  assert.ok(workspace.view.record.emailThread);
  assert.match(slot.textContent ?? "", /Synthetic email body/);

  // Stale sequence drops email update.
  workspace.view.record.emailThread = undefined;
  setFetch(async () => {
    workspace.view.record.sequence = 4;
    return Response.json({ subject: "Late thread", messages: [] });
  });
  await loadVendorEmail(workspace, VENDOR_UUID_1, EMAIL_UUID_1, 3, ports);
  assert.equal(workspace.view.record.emailThread, undefined);

  // Network error reports failure and renders fallback text when current.
  setFetch(async () => {
    throw new Error("socket closed");
  });
  await loadVendorEmail(workspace, VENDOR_UUID_1, EMAIL_UUID_1, 4, ports);
  assert.equal(failures.length, 1);
  assert.equal(failures[0]?.operation, "read vendor conversation");
  assert.equal(workspace.view.record.emailThread, null);
  assert.match(slot.textContent ?? "", /couldn't be loaded/);

  // 401 expires session even when sequence is stale.
  setFetch(async () => Response.json({}, { status: 401 }));
  await loadVendorEmail(workspace, VENDOR_UUID_1, EMAIL_UUID_1, 1, ports);
  assert.ok(calls.includes("expireNow"));
  assert.equal(workspace.view.signedOut, true);
});

test("settleRefusedRecord, attachFixtureLoanPrograms, and loadRecord handle happy, legacy ID, refused, invalid, stale, and 401 paths", async (t) => {
  const {
    window,
    panelTitle,
    workspace,
    ports,
    calls,
    focused,
    activityCalls,
    roleCalls,
    prefetchCalls,
    setFetch,
    setLoanPrograms,
  } = setupRecordHarness(t, {
    dataset: "vendors",
    recordId: VENDOR_UUID_1,
    bootMode: "fixture",
  });

  // settleRefusedRecord fallbacks and expiry.
  const settled: [string, string | null][] = [];
  const captureSettle = (status: string, code: string | null) => {
    settled.push([status, code]);
    return undefined;
  };
  await settleRefusedRecord(new Response("{}", { status: 404 }), captureSettle, ports);
  await settleRefusedRecord(new Response("{}", { status: 403 }), captureSettle, ports);
  await settleRefusedRecord(new Response("{}", { status: 500 }), captureSettle, ports);
  await settleRefusedRecord(Response.json({ error: { code: "CUSTOM_DENIED" } }, { status: 403 }), captureSettle, ports);
  assert.deepEqual(settled, [
    ["error", "RECORD_NOT_FOUND"],
    ["error", "AUTHORIZATION_REFUSED"],
    ["error", "INTERNAL_ERROR"],
    ["error", "CUSTOM_DENIED"],
  ]);

  // attachFixtureLoanPrograms attaches only for fixture vendors with Example Equipment Loan.
  const sampleLoanDetails: LoanProgramDetails = {
    deals_chosen: 2,
    deals_closed: 1,
    programs: [{ loan_program: "Example Equipment Loan", terms: [] }],
  };
  setLoanPrograms(async () => sampleLoanDetails);
  const vendorRecordUrl = recordRequestUrl("vendors", VENDOR_UUID_1, { clientNeeds: true, crossRoles: true });
  const vendorPayload = syntheticRecordPayload(vendorRecordUrl);
  vendorPayload.record.loan_programs = ["Example Equipment Loan"];
  await attachFixtureLoanPrograms(workspace, "vendors", VENDOR_UUID_1, vendorPayload, ports);
  assert.deepEqual(vendorPayload.record.loan_program_details, sampleLoanDetails);

  // Happy path loadRecord for vendor: focuses title, attaches loan programs, loads activity and role with ruling.
  const freshVendorPayload = syntheticRecordPayload(vendorRecordUrl);
  freshVendorPayload.record.loan_programs = ["Example Equipment Loan"];
  setFetch(async () => Response.json(freshVendorPayload));
  await loadRecord(workspace, VENDOR_UUID_1, ports, { focusOnOpen: true, relationshipRuling: "parked" });
  assert.equal(workspace.view.record.status, "ready");
  assert.deepEqual(workspace.view.record.payload?.record.loan_program_details, sampleLoanDetails);
  assert.equal(focused[0], panelTitle);
  assert.equal(activityCalls.length, 1);
  assert.deepEqual(roleCalls, [{ id: VENDOR_UUID_1, ruling: "parked" }]);

  // Client loadRecord negotiates v3 for phones, prefetches deals, and canonicalizes legacy record ref to lowercase UUID.
  const clientId = "00000000-0000-4000-8000-000000000001";
  workspace.view.dataset = "clients";
  workspace.view.recordId = "C-001";
  window.history.replaceState({}, "", "/clients?record=C-001");
  const clientPayload = syntheticRecordPayload(
    recordRequestUrl("clients", clientId, { phones: true, crossRoles: true }),
  );
  let requestedClientUrl = "";
  setFetch(async (url) => {
    requestedClientUrl = String(url);
    return Response.json(clientPayload);
  });
  calls.length = 0;
  await loadRecord(workspace, "C-001", ports);
  assert.equal(new URL(requestedClientUrl, "https://example.test").searchParams.get("contract"), "vendor-directory.v3");
  assert.equal(new URL(requestedClientUrl, "https://example.test").searchParams.get("cross_roles"), "true");
  assert.equal(prefetchCalls.length, 1);
  assert.equal(workspace.view.recordId, clientId);
  assert.equal(workspace.view.record.id, clientId);
  assert.equal(new URL(window.location.href).searchParams.get("record"), clientId);
  assert.ok(calls.includes("renderList"));

  // 403 refusal during a record refresh settles error with the refusal code and clears the prior payload.
  workspace.view.recordId = clientId;
  assert.equal(workspace.view.record.status, "ready");
  assert.ok(workspace.view.record.payload);
  setFetch(async () => Response.json({ error: { code: "RECORD_FORBIDDEN" } }, { status: 403 }));
  await loadRecord(workspace, clientId, ports);
  assert.equal(workspace.view.record.status, "error");
  assert.equal(workspace.view.record.code, "RECORD_FORBIDDEN");
  assert.equal(workspace.view.record.payload, null);

  // 404 refusal on an initial record open settles RECORD_NOT_FOUND instead of leaving the drawer loading.
  workspace.view.record.id = null;
  workspace.view.record.status = "idle";
  workspace.view.record.payload = null;
  setFetch(async () => new Response("{}", { status: 404 }));
  await loadRecord(workspace, clientId, ports);
  assert.equal(workspace.view.record.status, "error");
  assert.equal(workspace.view.record.code, "RECORD_NOT_FOUND");
  assert.equal(workspace.view.record.payload, null);

  // Invalid record payload settles FRESHNESS_UNKNOWN.
  workspace.view.recordId = clientId;
  setFetch(async () => Response.json({ viewer: "joe", record: { id: "wrong" } }));
  await loadRecord(workspace, clientId, ports);
  assert.equal(workspace.view.record.status, "error");
  assert.equal(workspace.view.record.code, "FRESHNESS_UNKNOWN");

  // Network throw settles DEPENDENCY_UNAVAILABLE.
  setFetch(async () => {
    throw new Error("connection reset");
  });
  await loadRecord(workspace, clientId, ports);
  assert.equal(workspace.view.record.status, "error");
  assert.equal(workspace.view.record.code, "DEPENDENCY_UNAVAILABLE");

  // Stale 200 response is dropped when a newer sequence begins.
  const staleGate = Promise.withResolvers<void>();
  setFetch(async () => {
    await staleGate.promise;
    return Response.json(clientPayload);
  });
  const staleLoad = loadRecord(workspace, clientId, ports);
  workspace.view.record.sequence++;
  staleGate.resolve();
  await staleLoad;
  assert.equal(workspace.view.record.status, "loading");
  assert.equal(workspace.view.record.payload, null);

  // Stale 401 still expires the session.
  setFetch(async () => {
    workspace.view.record.sequence++;
    return Response.json({}, { status: 401 });
  });
  await loadRecord(workspace, clientId, ports);
  assert.equal(workspace.view.signedOut, true);
  assert.ok(calls.includes("expireNow"));
});

test("readDirectoryJson returns parsed JSON, null on SyntaxError, and rethrows other errors", async () => {
  assert.deepEqual(await readDirectoryJson(Response.json({ ok: true })), { ok: true });
  assert.equal(await readDirectoryJson(new Response("{bad", { status: 200 })), null);
  const broken = new Response("{}", { status: 200 });
  broken.json = async () => {
    throw new TypeError("stream failed");
  };
  await assert.rejects(readDirectoryJson(broken), /stream failed/);
});
