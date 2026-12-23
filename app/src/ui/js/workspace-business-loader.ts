import type { dom } from "../dom.ts";
import { vendorEmailThread } from "../plain-activity.ts";
import type { VendorRole } from "../vendor-relationship.ts";
import { pageDocContext, selectDocRecord, setDocFilters } from "./doc-context.ts";
import { createPageBudget } from "./read-budget.ts";
import {
  acceptsResponse,
  type BusinessState,
  cachedPayload,
  type DirectoryDataset,
  echoesQuery,
  isPracticeTile,
  isSessionExpiry,
  listRequestUrl,
  practiceTileAnswer,
  practiceTileTypes,
  recordRequestUrl,
  rememberPayload,
  restoreSession,
  showsTiles,
  type tilesFrom,
  type ViewQuery,
  validRecordPayload,
} from "./workspace-business-model.ts";
import { showsVendorTerritories } from "./workspace-business-table.ts";
import {
  type LoanProgramDetails,
  type VendorThread,
  vendorEmailThreadHtml,
} from "./workspace-business-vendor-sections.ts";

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const errorFacts = (error: unknown) => (isRecord(error) ? error : {});

function present<T>(node: T | null | undefined, name: string): T {
  if (node == null) throw new TypeError(`Missing ${name}`);
  return node;
}

type TileCounts = NonNullable<ReturnType<typeof tilesFrom>>;
type VendorSummary = Extract<TileCounts, { categories: unknown }>;
type ClientCounts = Exclude<TileCounts, VendorSummary>;
type DocTicket = ReturnType<NonNullable<typeof pageDocContext>["begin"]>;

const clientCounts = (counts: TileCounts | null | undefined): ClientCounts | null =>
  counts && "practice_types" in counts ? counts : null;

export type LoaderRow = Record<string, unknown> & {
  id: string;
  name: string;
  client_tile_group?: string | null | undefined;
  is_national_account?: boolean | undefined;
  vertical?: string | null | undefined;
};

export type LoaderListPayload<R extends LoaderRow = LoaderRow, S = { observed_at: string }> = Record<
  string,
  unknown
> & {
  page: number;
  page_size: number;
  page_count: number;
  total: number;
  out_of_range: boolean;
  rows: R[];
  source: S;
  facets?: Record<string, unknown>;
};

export type ListOutcome<R extends LoaderRow = LoaderRow, S = { observed_at: string }> = {
  status: string;
  payload?: LoaderListPayload<R, S> | null;
  code?: string | null;
};

export type LoaderRecord = {
  id: string;
  loan_programs?: string[] | null;
  loan_program_details?: LoanProgramDetails | null;
};

export type LoaderRecordPayload<TRecord extends LoaderRecord = LoaderRecord> = {
  viewer: string;
  record: TRecord;
  source: { observed_at: string };
};

export type ListLoaderContext<R extends LoaderRow = LoaderRow, S = { observed_at: string }> = {
  document: Pick<Document, "documentElement">;
  view: Omit<BusinessState, "list"> & {
    list: Omit<BusinessState["list"], "payload"> & {
      payload: LoaderListPayload<R, S> | null;
      docTicket?: DocTicket | undefined;
    };
    loadedRows?: R[] | undefined;
    loadedPageCount?: number | undefined;
    failedPage?: number | null | undefined;
    refreshFailed: boolean;
    loadingMore?: object | null | undefined;
    tiles: { base?: LoaderListPayload<R, S> | null };
    accounts: { key: string | null };
  };
};

export type ListLoaderPorts<R extends LoaderRow = LoaderRow, S = { observed_at: string }> = {
  presentQuery: () => ViewQuery;
  presentDataset: () => DirectoryDataset;
  listPayload: (payload: unknown, dataset: DirectoryDataset | null) => LoaderListPayload<R, S> | null;
  readListRequest: (path: string) => Promise<Response>;
  expireNow: () => void;
  loadAccounts: () => Promise<void>;
  loadPlaceCounts: (key: string) => Promise<void>;
  placeCounts: () => Promise<TileCounts | null>;
  renderControls: () => void;
  renderChips: () => void;
  renderList: () => void;
};

type LoaderDom = Pick<ReturnType<typeof dom>, "el" | "fragment">;

export type RecordLoaderContext<TRecord extends LoaderRecord = LoaderRecord> = LoaderDom & {
  window: {
    Date: DateConstructor;
    location: Pick<Location, "href">;
    history: Pick<History, "state" | "replaceState">;
  };
  dom: {
    panelTitle: HTMLElement | null;
    panelBody: HTMLElement;
  };
  initialBootMode: { mode: string };
  fetchRead: (path: string, init?: RequestInit) => Promise<Response>;
  view: {
    dataset: DirectoryDataset | null;
    signedOut: boolean;
    recordId: string | null;
    email?: string | null | undefined;
    filedEmail?: string | null | undefined;
    role: { id: string | null; value: VendorRole | null };
    record: {
      id: string | null;
      status: string;
      payload: LoaderRecordPayload<TRecord> | null;
      code: string | null;
      sequence: number;
      emailThread?: VendorThread | undefined;
    };
  };
};

export type RecordLoaderPorts<TRecord extends LoaderRecord = LoaderRecord> = {
  presentDataset: () => DirectoryDataset;
  prefetchClientDealsFor: (id: string, sequence: number) => void;
  renderRecordPanel: () => void;
  renderList: () => void;
  focusWithoutScrolling: (element: Element | null | undefined) => void;
  expireNow: () => void;
  reportDirectoryFailure: (operation: string, error: unknown) => void;
  getFixtureLoanPrograms: (id: string) => Promise<LoanProgramDetails | null>;
  loadActivity: (id: string, record: TRecord) => unknown;
  loadRole: (id: string, ruling: string | null) => unknown;
};

export async function readDirectoryJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export class ListRefusalError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export function retainedPageTarget(
  workspace: { view: { loadedPageCount?: number | undefined; failedPage?: number | null | undefined } },
  reason: string,
) {
  const { view } = workspace;
  return reason === "background" ? Math.max(1, view.loadedPageCount || 1, view.failedPage || 1) : 1;
}

export function listKey(query: ViewQuery) {
  // A practice tile is read from several practice types, so its remembered answer is kept under its own name.
  return isPracticeTile(query) ? `${listRequestUrl(query)}#${query.tile}` : listRequestUrl(query);
}

export function listReadQuery(
  workspace: { document: Pick<Document, "documentElement"> },
  viewQuery: ViewQuery,
  dataset: DirectoryDataset,
): ViewQuery {
  // All reads every vendor at once, as a category does, so its stage chips count and filter the whole list.
  return {
    ...viewQuery,
    page: 1,
    ...((showsVendorTerritories(workspace, viewQuery) || (dataset === "vendors" && viewQuery.all)) && {
      markets: true,
    }),
  };
}

export function primeList<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  workspace: ListLoaderContext<R, S>,
  reason: string,
  key: string,
  dataset: DirectoryDataset,
  ports: Pick<ListLoaderPorts<R, S>, "listPayload">,
) {
  const { view } = workspace;
  // Remembered answers are only for restoring a place, and only while the
  // session is known good; cachedPayload refuses to open once signed out.
  const cached =
    reason === "initial" || reason === "history" ? ports.listPayload(cachedPayload(view, key), dataset) : null;
  const sameKey = view.list.key === key;
  view.list.key = key;
  view.list.code = view.signedOut ? "AUTHENTICATION_REQUIRED" : null;
  if (cached) {
    view.loadedRows = [...cached.rows];
    view.loadedPageCount = 1;
    view.list.payload = cached;
    view.list.status = "refreshing";
  } else if (reason === "background" && sameKey && view.list.payload) {
    view.list.status = "refreshing";
  } else {
    view.loadedRows = [];
    view.loadedPageCount = 0;
    view.list.payload = null;
    view.list.status = view.signedOut ? "unauthorized" : "loading";
  }
}

export async function settlePracticeTile<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  workspace: ListLoaderContext<R, S>,
  query: ViewQuery,
  sequence: number,
  ports: ListLoaderPorts<R, S>,
) {
  const { view } = workspace;
  const payload = await readPracticeTile(workspace, query, ports);
  if (!acceptsResponse(view.list.sequence, sequence)) return;
  view.failedPage = null;
  view.loadedRows = [...payload.rows];
  view.loadedPageCount = 1;
  return settleList(workspace, { status: "ready", payload }, sequence, ports);
}

export async function readRefusal(response: Response) {
  const failure = errorFacts(await response.json().catch(() => ({})));
  const rawError = typeof failure.error === "string" ? failure.error : errorFacts(failure.error).code;
  return {
    expired: isSessionExpiry(response.status, rawError),
    code: String(rawError || (response.status === 403 ? "AUTHORIZATION_REFUSED" : "INTERNAL_ERROR")),
  };
}

export async function settleRefusedList<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  workspace: ListLoaderContext<R, S>,
  response: Response,
  sequence: number,
  ports: Pick<ListLoaderPorts<R, S>, "expireNow" | "renderControls" | "renderChips" | "renderList">,
  retainOnError = false,
) {
  const { view } = workspace;
  const refusal = await readRefusal(response);
  if (refusal.expired) return ports.expireNow();
  if (!acceptsResponse(view.list.sequence, sequence)) return;
  return settleList(
    workspace,
    { status: "error", code: refusal.code },
    sequence,
    ports,
    retainOnError && response.status !== 403,
  );
}

export async function readRetainedPage<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  workspace: ListLoaderContext<R, S>,
  query: ViewQuery,
  page: number,
  payload: LoaderListPayload<R, S>,
  refreshedRows: R[],
  sequence: number,
  retainOnError: boolean,
  ports: Pick<
    ListLoaderPorts<R, S>,
    "readListRequest" | "expireNow" | "listPayload" | "renderControls" | "renderChips" | "renderList"
  >,
): Promise<R[] | null> {
  const { view } = workspace;
  const nextQuery = { ...query, page };
  const nextResponse = await ports.readListRequest(listRequestUrl(nextQuery));
  if (nextResponse.status === 401) {
    ports.expireNow();
    return null;
  }
  if (!nextResponse.ok) {
    const refusal = await readRefusal(nextResponse);
    if (refusal.expired) {
      ports.expireNow();
      return null;
    }
    if (!acceptsResponse(view.list.sequence, sequence)) return null;
    settleList(
      workspace,
      { status: "error", code: nextResponse.status === 403 ? refusal.code : "FRESHNESS_UNKNOWN" },
      sequence,
      ports,
      retainOnError && nextResponse.status !== 403,
    );
    return null;
  }
  const nextBody: unknown = await nextResponse.json();
  if (!acceptsResponse(view.list.sequence, sequence)) return null;
  const next = ports.listPayload(nextBody, view.dataset);
  if (
    !next ||
    !echoesQuery(next, nextQuery) ||
    next.total !== payload.total ||
    next.rows.some((row) => refreshedRows.some((old) => old.id === row.id))
  ) {
    settleList(workspace, { status: "error", code: "FRESHNESS_UNKNOWN" }, sequence, ports, retainOnError);
    return null;
  }
  return next.rows;
}

/** The pages after the first that a refresh keeps, or null once the read has settled or gone stale. */
export async function readRetainedPages<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  workspace: ListLoaderContext<R, S>,
  query: ViewQuery,
  payload: LoaderListPayload<R, S>,
  targetPages: number,
  sequence: number,
  ports: Pick<
    ListLoaderPorts<R, S>,
    "readListRequest" | "expireNow" | "listPayload" | "renderControls" | "renderChips" | "renderList"
  >,
  retainOnError = false,
) {
  const refreshedRows = [...payload.rows];
  const takePage = createPageBudget();
  // eslint-disable-next-line no-restricted-syntax -- Retained business pages call takePage before each read; a max of 100 additional pages per refresh.
  for (let page = 2; page <= Math.min(targetPages, payload.page_count); page++) {
    takePage();
    const rows = await readRetainedPage(workspace, query, page, payload, refreshedRows, sequence, retainOnError, ports);
    if (!rows) return null;
    refreshedRows.push(...rows);
  }
  return refreshedRows;
}

export function settleListError<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  workspace: ListLoaderContext<R, S>,
  error: unknown,
  sequence: number,
  ports: Pick<ListLoaderPorts<R, S>, "renderControls" | "renderChips" | "renderList">,
  retainOnError: boolean,
) {
  const { view } = workspace;
  if (!acceptsResponse(view.list.sequence, sequence)) return;
  if (error instanceof ListRefusalError) {
    settleList(workspace, { status: "error", code: error.code }, sequence, ports, false);
    return;
  }
  settleList(workspace, { status: "error", code: "DEPENDENCY_UNAVAILABLE" }, sequence, ports, retainOnError);
}

export async function loadList<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  workspace: ListLoaderContext<R, S>,
  ports: ListLoaderPorts<R, S>,
  reason = "initial",
): Promise<void> {
  const { view } = workspace;
  if (view.signedOut) return;
  if (reason !== "background") {
    view.failedPage = null;
    view.refreshFailed = false;
  }
  const viewQuery = ports.presentQuery();
  const dataset = ports.presentDataset();
  if (viewQuery.tab) return ports.renderList();
  const query = listReadQuery(workspace, viewQuery, dataset);
  await Promise.all([
    ...readCounts(workspace, reason, viewQuery, query, dataset, ports),
    readList(workspace, reason, viewQuery, query, dataset, ports),
  ]);
}

/** A background read waits for its counts too, so a notice heard during them brings one more read. */
export function readCounts<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  workspace: ListLoaderContext<R, S>,
  reason: string,
  viewQuery: ViewQuery,
  query: ViewQuery,
  dataset: DirectoryDataset,
  ports: Pick<ListLoaderPorts<R, S>, "loadAccounts" | "loadPlaceCounts">,
) {
  const { view } = workspace;
  const clients = dataset === "clients";
  if (reason !== "background") {
    if (clients && view.accounts.key !== viewQuery.owner) void ports.loadAccounts();
    return [];
  }
  return [...(clients ? [ports.loadAccounts()] : []), ports.loadPlaceCounts(`${query.dataset}:${query.owner}`)];
}

export async function readList<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  workspace: ListLoaderContext<R, S>,
  reason: string,
  viewQuery: ViewQuery,
  query: ViewQuery,
  dataset: DirectoryDataset,
  ports: ListLoaderPorts<R, S>,
) {
  const { view } = workspace;
  // The tiles read only the summary; a late list answer must not paint behind them.
  if (showsTiles(viewQuery)) {
    view.list.sequence++;
    return ports.renderList();
  }
  const targetPages = retainedPageTarget(workspace, reason);
  view.loadingMore = null;
  const key = listKey(query);
  const retainOnError = reason === "background" && view.list.key === key && view.list.payload !== null;
  const sequence = ++view.list.sequence;
  setDocFilters({ ...query });
  view.list.docTicket = pageDocContext?.begin("businessList", [{ dataset: view.dataset }]);
  primeList(workspace, reason, key, dataset, ports);
  ports.renderList();
  try {
    if (isPracticeTile(query)) return await settlePracticeTile(workspace, query, sequence, ports);
    const response = await ports.readListRequest(key);
    // THE SIGN-OUT IS HEARD EVEN WHEN THE ANSWER IS STALE. A superseded read is
    // not allowed to paint its DATA, but it still learned something true about
    // this session, and dropping that would leave records on screen that the
    // session can no longer fetch. The expiry check therefore runs BEFORE the
    // sequence guard; everything below it stays behind the guard.
    if (response.status === 401) return ports.expireNow();
    if (!response.ok) return await settleRefusedList(workspace, response, sequence, ports, retainOnError);
    const body = await readDirectoryJson(response);
    if (!acceptsResponse(view.list.sequence, sequence)) return;
    // Shape AND echo are checked: an answer to a different filter is not an
    // answer to this one, however fresh it is.
    const payload = ports.listPayload(body, view.dataset);
    if (!payload || !echoesQuery(payload, query)) {
      return settleList(workspace, { status: "error", code: "FRESHNESS_UNKNOWN" }, sequence, ports, retainOnError);
    }
    const refreshedRows = await readRetainedPages(
      workspace,
      query,
      payload,
      targetPages,
      sequence,
      ports,
      retainOnError,
    );
    if (!refreshedRows) return;
    if (!acceptsResponse(view.list.sequence, sequence)) return;
    view.failedPage = null;
    view.loadedRows = refreshedRows;
    view.loadedPageCount = Math.min(targetPages, payload.page_count);
    settleList(workspace, { status: "ready", payload }, sequence, ports);
  } catch (error) {
    settleListError(workspace, error, sequence, ports, retainOnError);
  }
}

/** Every page of one read, checked as one list: the same total throughout and no client twice. */
export async function readWhole<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  query: ViewQuery,
  ports: Pick<ListLoaderPorts<R, S>, "readListRequest" | "expireNow" | "listPayload">,
): Promise<LoaderListPayload<R, S>> {
  const rows: R[] = [];
  const seen = new Set<string>();
  let first: LoaderListPayload<R, S> | null = null;
  const takePage = createPageBudget();
  // eslint-disable-next-line no-restricted-syntax -- Each page calls takePage before its read; a max of 100 pages per practice type.
  for (let page = 1; page <= (first?.page_count ?? 1); page++) {
    if (page > 1) takePage();
    const pageQuery = { ...query, page };
    const response = await ports.readListRequest(listRequestUrl(pageQuery));
    if (response.status === 401) {
      ports.expireNow();
      throw new Error("Signed out");
    }
    if (!response.ok) {
      const refusal = await readRefusal(response);
      if (refusal.expired) {
        ports.expireNow();
        throw new Error("Signed out");
      }
      if (response.status === 403) throw new ListRefusalError(refusal.code);
      throw new Error("Practice type unavailable");
    }
    const body = await readDirectoryJson(response);
    const payload = ports.listPayload(body, query.dataset);
    if (
      !payload ||
      !echoesQuery(payload, pageQuery) ||
      (first && payload.total !== first.total) ||
      payload.rows.some((row) => seen.has(row.id))
    )
      throw new Error("Practice type unavailable");
    first ??= payload;
    for (const row of payload.rows) seen.add(row.id);
    rows.push(...payload.rows);
  }
  return { ...present(first, "first page"), rows };
}

/** A practice tile: each practice type in it read whole, its national account locations left to their own tile. */
export async function readPracticeTile<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  workspace: ListLoaderContext<R, S>,
  query: ViewQuery,
  ports: Pick<ListLoaderPorts<R, S>, "placeCounts" | "readListRequest" | "expireNow" | "listPayload">,
): Promise<LoaderListPayload<R, S>> {
  const { view } = workspace;
  const counts = clientCounts(await ports.placeCounts());
  if (!counts || !view.tiles.base) throw new Error("Tile counts unavailable");
  // A Filter choice of practice type narrows the tile to that type; Not set is outside every practice tile.
  const types = query.not_set
    ? []
    : practiceTileTypes(counts, String(query.tile)).filter(
        (type) => !query.practice_type || type.toLowerCase() === query.practice_type.toLowerCase(),
      );
  const read = { ...query, tile: "", all: "", sort: "name", not_set: "" };
  const answers = await Promise.all(types.map((practice_type) => readWhole({ ...read, practice_type }, ports)));
  const base = view.tiles.base;
  const answer = practiceTileAnswer<R, LoaderListPayload<R, S>>(base, answers, String(query.tile));
  // The answer keeps the envelope of the first answer, or of the counts read, so its source is theirs.
  return { ...answer, source: (answers[0] ?? base).source };
}

export function settleList<R extends LoaderRow = LoaderRow, S = { observed_at: string }>(
  workspace: ListLoaderContext<R, S>,
  { status, payload = null, code = null }: ListOutcome<R, S>,
  sequence: number,
  ports: Pick<ListLoaderPorts<R, S>, "renderControls" | "renderChips" | "renderList">,
  retainOnError = false,
) {
  const { view } = workspace;
  if (!acceptsResponse(view.list.sequence, sequence)) return;
  // A verified answer is the only thing that proves the session is back.
  if (status === "ready") Object.assign(view, restoreSession(view));
  if (status === "error" && retainOnError && !view.signedOut && view.list.payload) {
    view.list.status = "ready";
    view.list.code = null;
    view.refreshFailed = true;
    pageDocContext?.fail(view.list.docTicket);
    ports.renderControls();
    ports.renderChips();
    ports.renderList();
    return;
  }
  view.list.status = status;
  view.refreshFailed = false;
  if (status === "ready") {
    pageDocContext?.finish(view.list.docTicket, payload);
  } else {
    pageDocContext?.fail(view.list.docTicket);
  }
  view.list.code = code;
  // A refused or failed read never keeps an older answer alive as if current.
  view.list.payload = status === "ready" ? payload : null;
  if (status === "ready") {
    if (payload?.facets) view.facets = payload.facets;
    rememberPayload(view, String(view.list.key), payload);
  }
  ports.renderControls();
  ports.renderChips();
  ports.renderList();
}

export async function loadVendorEmail<TRecord extends LoaderRecord = LoaderRecord>(
  workspace: RecordLoaderContext<TRecord>,
  id: string,
  email: string,
  sequence: number,
  ports: Pick<RecordLoaderPorts<TRecord>, "expireNow" | "reportDirectoryFailure">,
) {
  const { dom, fragment, view } = workspace;
  const path = `/api/engine/vendors/${encodeURIComponent(id)}/emails/${encodeURIComponent(email)}`;
  let thread: VendorThread = null;
  try {
    const response = await workspace.fetchRead(path, { headers: { accept: "application/json" }, cache: "no-store" });
    if (response.status === 401) return ports.expireNow();
    if (response.ok) thread = vendorEmailThread(await response.json());
  } catch (error) {
    if (!acceptsResponse(view.record.sequence, sequence) || view.recordId !== id) return;
    ports.reportDirectoryFailure("read vendor conversation", error);
  }
  if (!acceptsResponse(view.record.sequence, sequence) || view.recordId !== id) return;
  view.record.emailThread = thread;
  const slot = dom.panelBody.querySelector("[data-vendor-thread]");
  if (slot) slot.replaceChildren(fragment(vendorEmailThreadHtml(workspace, thread)));
}

export async function settleRefusedRecord(
  response: Response,
  settle: (status: string, code: string | null) => string | undefined,
  ports: Pick<RecordLoaderPorts, "expireNow">,
) {
  const failure = errorFacts(await response.json().catch(() => ({})));
  const rawError = typeof failure.error === "string" ? failure.error : errorFacts(failure.error).code;
  if (isSessionExpiry(response.status, rawError)) return ports.expireNow();
  const fallbackCode =
    response.status === 404 ? "RECORD_NOT_FOUND" : response.status === 403 ? "AUTHORIZATION_REFUSED" : "INTERNAL_ERROR";
  return settle("error", rawError ? String(rawError) : fallbackCode);
}

export async function attachFixtureLoanPrograms<TRecord extends LoaderRecord = LoaderRecord>(
  workspace: { initialBootMode: { mode: string } },
  dataset: DirectoryDataset,
  id: string,
  payload: LoaderRecordPayload<TRecord>,
  ports: Pick<RecordLoaderPorts<TRecord>, "getFixtureLoanPrograms">,
) {
  if (
    dataset === "vendors" &&
    workspace.initialBootMode.mode === "fixture" &&
    payload.record.loan_programs?.includes("Example Equipment Loan")
  ) {
    const details = await ports.getFixtureLoanPrograms(id);
    if (details) payload.record.loan_program_details = details;
  }
}

export function openRecordEmail<TRecord extends LoaderRecord = LoaderRecord>(
  workspace: RecordLoaderContext<TRecord>,
  recordId: string,
  focusEmail: boolean,
  sequence: number,
  ports: Pick<RecordLoaderPorts<TRecord>, "focusWithoutScrolling" | "expireNow" | "reportDirectoryFailure">,
) {
  const { dom, view } = workspace;
  const email = view.email;
  if (!email) return;
  const entryId = view.filedEmail ?? email;
  if (focusEmail) {
    const entry = dom.panelBody.querySelector(`[data-vendor-entry="${CSS.escape(entryId)}"]`);
    const details = entry?.querySelector("details");
    if (details) details.open = true;
    entry?.scrollIntoView({ block: "center", behavior: "instant" });
    ports.focusWithoutScrolling(details?.querySelector("summary"));
  }
  if (view.filedEmail) void loadVendorEmail(workspace, recordId, view.filedEmail, sequence, ports);
}

export async function loadRecord<TRecord extends LoaderRecord = LoaderRecord>(
  workspace: RecordLoaderContext<TRecord>,
  id: string | null,
  ports: RecordLoaderPorts<TRecord>,
  {
    focusOnOpen = false,
    relationshipRuling = null,
  }: { focusOnOpen?: boolean; relationshipRuling?: string | null } = {},
) {
  const { dom, view, window } = workspace;
  if (view.signedOut || view.recordId !== id || id === null) return;
  const dataset = ports.presentDataset();
  const sequence = ++view.record.sequence;
  const focusEmail = focusOnOpen || view.record.status === "error";
  view.role = { id: null, value: null };
  selectDocRecord(view.dataset, id);
  let docTicket = pageDocContext?.begin("businessRecord", [{ dataset: view.dataset, id }]);
  view.record.id = id;
  if (view.record.payload?.record?.id !== id) {
    view.record.status = "loading";
    view.record.payload = null;
  }
  view.record.code = null;
  if (dataset === "clients") ports.prefetchClientDealsFor(id, sequence);
  ports.renderRecordPanel();
  if (focusOnOpen) ports.focusWithoutScrolling(dom.panelTitle);
  const settle = (status: string, code: string | null, payload: LoaderRecordPayload<TRecord> | null = null) => {
    if (!acceptsResponse(view.record.sequence, sequence) || view.recordId !== id) return;
    const recordId = payload && !UUID.test(id) ? payload.record.id.toLowerCase() : id;
    if (recordId !== id) {
      const url = new URL(window.location.href);
      url.searchParams.set("record", recordId);
      window.history.replaceState(window.history.state, "", url);
      view.recordId = recordId;
      view.record.id = recordId;
      selectDocRecord(view.dataset, recordId);
      docTicket = pageDocContext?.begin("businessRecord", [{ dataset: view.dataset, id: recordId }]);
    }
    view.record.status = status;
    if (status === "ready") pageDocContext?.finish(docTicket, payload);
    else pageDocContext?.fail(docTicket);
    view.record.code = code;
    view.record.payload = payload;
    if (recordId !== id) ports.renderList();
    ports.renderRecordPanel();
    return recordId;
  };
  try {
    const response = await workspace.fetchRead(
      recordRequestUrl(dataset, id, { clientNeeds: dataset === "vendors", crossRoles: true }),
      {
        headers: { accept: "application/json" },
        cache: "no-store",
      },
    );
    // A record read is as authoritative about the session as a list read, and
    // it stays authoritative after the panel closes or another record is
    // opened. The expiry check runs before the selection and sequence guards
    // for exactly that reason; the DATA below it still cannot paint.
    if (response.status === 401) return ports.expireNow();
    if (!response.ok) return await settleRefusedRecord(response, settle, ports);
    if (!acceptsResponse(view.record.sequence, sequence) || view.recordId !== id) return;
    const body = await readDirectoryJson(response);
    if (!validRecordPayload(body, dataset, id, { people: dataset === "vendors" }))
      return settle("error", "FRESHNESS_UNKNOWN");
    // validRecordPayload checked the envelope and the record body against the directory contract.
    const payload = body as LoaderRecordPayload<TRecord>;
    await attachFixtureLoanPrograms(workspace, dataset, id, payload, ports);
    const recordId = settle("ready", null, payload);
    if (recordId && acceptsResponse(view.record.sequence, sequence) && view.recordId === recordId) {
      openRecordEmail(workspace, recordId, focusEmail, sequence, ports);
      void ports.loadActivity(recordId, payload.record);
      void ports.loadRole(recordId, relationshipRuling);
    }
  } catch {
    settle("error", "DEPENDENCY_UNAVAILABLE");
  }
}
