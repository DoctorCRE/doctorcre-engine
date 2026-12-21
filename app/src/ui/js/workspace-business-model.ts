// The Clients and Vendors browser model: URL state, session state, payload
// validation and presentation, with no DOM in it.
//
// THIS FILE COUNTS NOTHING AND FILTERS NOTHING. The total, the page window and
// the filtered set are the server's answers; everything here either validates
// them or decides how to say them. That is deliberate — a browser-side count
// would be a second definition of "how many clients match", and the two would
// eventually disagree in front of a partner. The one exception is a vendor
// category: the server answers every vendor in it at once, so its relationship
// counts and filter are over that whole answer (see relationshipCounts).
//
// It also never fills a blank. A missing value reads "Not recorded", never 0,
// never an empty string that reads as "none", and never a guessed label.
import {
  CLIENT_CHECK_IN_PARAM,
  CLIENT_CHECK_IN_SORTS,
  type Dataset as DirectoryDataset,
} from "../../../../shared/directory.ts";
import { directoryName } from "../relationship-shapes.ts";
import { parseTimestamp } from "./business-date.ts";
import { isLegacyDirectoryRef } from "./routes.ts";
import { partnerName } from "./visual-system.ts";

export type { DirectoryDataset };

export type ViewQuery = {
  dataset: DirectoryDataset;
  scope: string;
  owner: string;
  territory: string;
  q: string;
  sort: string;
  page: number;
  group?: string | undefined;
  all?: string | undefined;
  status?: string | undefined;
  practice_type?: string | undefined;
  not_set?: string | undefined;
  national_account?: string | undefined;
  tab?: string | undefined;
  tile?: string | undefined;
  category?: string | undefined;
  no_category?: string | undefined;
  stage?: string | undefined;
  disposition?: string | undefined;
  quiet?: string | undefined;
  relationship?: string | undefined;
  market?: string | undefined;
  markets?: boolean | string | undefined;
  [filter: string]: string | number | boolean | undefined;
};

export type ViewState = {
  dataset: DirectoryDataset;
  query: ViewQuery;
  recordId: string | null;
  recordView: "page" | "native" | "beside" | null;
};

type TileCount = { total: number; open_deal: number; past_client: number; no_deal_yet: number };
type PracticeTileCount = TileCount & { practice_type: string };
type ClientTilesData = {
  all: TileCount;
  not_set: TileCount;
  national_accounts: TileCount & { accounts: number };
  practice_types: PracticeTileCount[];
};
type ClientTileCounts = ClientTilesData & { national: ClientTilesData };

type VendorCounts = {
  count: number;
  quiet: number;
  relationship: Record<string, number>;
};
type VendorSummary = {
  all: VendorCounts;
  no_category: VendorCounts;
  categories: (VendorCounts & { slug: string; label: string })[];
};

const DATASETS: readonly DirectoryDataset[] = ["clients", "vendors"];
export const DATASET_ROUTE: Record<DirectoryDataset, string> = { clients: "/clients", vendors: "/vendors" };
export const DATASET_LABEL: Record<DirectoryDataset, string> = { clients: "Clients", vendors: "Vendors" };
export const DATASET_SINGULAR: Record<DirectoryDataset, string> = { clients: "Client", vendors: "Vendor" };
export const SOURCE_LABEL: Record<DirectoryDataset, string> = { clients: "Client records", vendors: "Vendor records" };
const API_PREFIX = "/api/v1/business/";
const SCOPES = ["team", "mine"];
const DEFAULT_SCOPE = "team";
const SCOPE_LABEL = { team: "Team", mine: "My work" };
const SORTS = [
  "name",
  "recent",
  "vertical",
  "deal_type",
  "last_deal_desc",
  "last_deal_asc",
  "territory",
  "relationship",
  "status",
  "owner",
];
export const clientCheckInSort = (sort: string | null): boolean => CLIENT_CHECK_IN_SORTS.some((key) => key === sort);
/** Vendors are ordered by relationship, then name, unless a column heading says otherwise. */
export const defaultSort = (dataset: DirectoryDataset): string => (dataset === "vendors" ? "relationship" : "name");
export const PAGE_SIZE = 25;
const MAX_PAGE = 200;
export const MAX_QUERY_LENGTH = 80;
const NOT_RECORDED = "Not recorded";
const SIGNED_OUT_CODE = "AUTHENTICATION_REQUIRED";

const VIEWERS = new Set(["joe", "dell"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const FILTER_KEYS: Record<DirectoryDataset, readonly string[]> = {
  clients: ["status", "practice_type", "not_set", "national_account"],
  vendors: ["category", "no_category", "stage", "disposition", "quiet"],
};
const SOURCE_FOR: Record<DirectoryDataset, string> = { clients: "client", vendors: "vendor" };

export const LIST_ROW_KEYS: Record<DirectoryDataset, string[]> = {
  clients: [
    "id",
    "ref",
    "name",
    "party_kind",
    "city",
    "state",
    "recorded_status",
    "recorded_status_label",
    "recorded_status_active_pipeline",
    "recorded_etl_status",
    "recorded_client_type",
    "recorded_client_type_label",
    "vertical",
    "owner_label",
    "owned_by_viewer",
    "updated_at",
  ],
  vendors: [
    "id",
    "ref",
    "name",
    "party_kind",
    "city",
    "state",
    "recorded_category",
    "recorded_category_label",
    "recorded_stage",
    "recorded_stage_label",
    "recorded_disposition",
    "recorded_disposition_label",
    "relationship_level",
    "relationship_level_label",
    "referral_active",
    "is_target",
    "out_of_market",
    "last_touch",
    "owner_label",
    "owned_by_viewer",
    "updated_at",
  ],
};

// The engine adds these to vendor rows; an engine without them still answers a valid list.
const NEW_VENDOR_ROW_KEYS = ["categories", "quiet", "quiet_days", "markets", "revision"];

export const RECORD_KEYS: Record<DirectoryDataset, string[]> = {
  clients: [
    "id",
    "ref",
    "name",
    "party_kind",
    "city",
    "state",
    "county",
    "title",
    "specialty",
    "npi",
    "phone",
    "cell",
    "email",
    "contact_state",
    "contact_state_reason",
    "contact_state_until",
    "contact_state_cadence",
    "recorded_status",
    "recorded_status_label",
    "recorded_status_active_pipeline",
    "recorded_status_note",
    "recorded_etl_status",
    "recorded_client_type",
    "recorded_client_type_label",
    "vertical",
    "subtype",
    "acquisition_source",
    "referred_by_name",
    "acquisition_detail",
    "contact_label",
    "deal_type_label",
    "specialty_type_label",
    "possible_duplicate_label",
    "notes",
    "owner_label",
    "owned_by_viewer",
    "record_version",
    "created_at",
    "updated_at",
  ],
  vendors: [
    "id",
    "ref",
    "name",
    "party_kind",
    "city",
    "state",
    "county",
    "title",
    "phone",
    "cell",
    "email",
    "contact_state",
    "contact_state_reason",
    "contact_state_until",
    "contact_state_cadence",
    "recorded_category",
    "recorded_category_label",
    "recorded_stage",
    "recorded_stage_label",
    "recorded_disposition",
    "recorded_disposition_label",
    "relationship_level",
    "relationship_level_label",
    "relationship_level_note",
    "verticals",
    "territory",
    "offers",
    "seeking",
    "rivalry_group",
    "originated",
    "referral_active",
    "is_target",
    "out_of_market",
    "last_touch",
    "intro_notes",
    "links_label",
    "owner_label",
    "owned_by_viewer",
    "record_version",
    "created_at",
    "updated_at",
  ],
};

// ------------------------------------------------------------------ URL state

export function datasetForPath(pathname: string): DirectoryDataset | null {
  return DATASETS.find((dataset) => DATASET_ROUTE[dataset] === pathname) || null;
}

const GROUPS = ["type", "owner", "stage"];

export function defaultQuery(dataset: DirectoryDataset): ViewQuery {
  const base = {
    dataset,
    scope: DEFAULT_SCOPE,
    owner: "all",
    territory: "",
    q: "",
    sort: defaultSort(dataset),
    page: 1,
    group: "type",
  };
  return dataset === "clients"
    ? { ...base, status: "", practice_type: "", not_set: "", national_account: "", tab: "", all: "", tile: "" }
    : { ...base, all: "", category: "", no_category: "", stage: "", disposition: "", quiet: "", relationship: "" };
}

function readSlug(params: URLSearchParams, key: string): string {
  const raw = params.get(key) || "";
  return SLUG.test(raw) ? raw : "";
}

function readPage(params: URLSearchParams): number {
  const raw = params.get("page") || "";
  const value = Number(raw);
  return /^[1-9][0-9]{0,3}$/.test(raw) && value <= MAX_PAGE ? value : 1;
}

function applyClientParams(query: ViewQuery, params: URLSearchParams): void {
  query.status = readSlug(params, "status");
  query.practice_type = (params.get("practice_type") || "").trim().slice(0, MAX_QUERY_LENGTH);
  query.not_set = params.get("not_set") === "true" && !query.practice_type ? "true" : "";
  const account = params.get("national_account") || "";
  query.national_account = account === "any" || UUID.test(account) ? account.toLowerCase() : "";
  // The two date tabs read their own tables.
  const tab = params.get("tab");
  query.tab = tab === "anniversaries" || tab === "renewals" ? tab : "";
  const tile = params.get("tile") ?? "";
  query.tile = Object.hasOwn(CLIENT_TILE_LABEL, tile) ? tile : "";
}

function applyVendorParams(query: ViewQuery, params: URLSearchParams): void {
  query.category = readSlug(params, "category");
  query.stage = readSlug(params, "stage");
  query.disposition = readSlug(params, "disposition");
  query.quiet = params.get("quiet") === "true" ? "true" : "";
  query.no_category = params.get("no_category") === "true" && !query.category ? "true" : "";
  query.relationship = relationshipChoice(params.get("relationship"));
  const market = params.get("market");
  if (market === "elsewhere" || market === "no_territory" || (market !== null && UUID.test(market))) {
    query.market = market.toLowerCase();
  }
}

function resolveRecordView(
  dataset: DirectoryDataset,
  query: ViewQuery,
  params: URLSearchParams,
  record: string | null,
): ViewState {
  if (record && (UUID.test(record) || isLegacyDirectoryRef(dataset, record))) {
    return {
      dataset,
      query,
      recordId: UUID.test(record) ? record.toLowerCase() : record,
      recordView: params.get("record-view") === "page" ? "page" : "native",
    };
  }
  const besideRaw = params.get("beside") || "";
  const besideKind = SOURCE_FOR[dataset];
  const besideId = besideRaw.startsWith(`${besideKind}:`) ? besideRaw.slice(besideKind.length + 1) : null;
  if (besideId && UUID.test(besideId)) {
    return { dataset, query, recordId: besideId.toLowerCase(), recordView: "beside" };
  }
  return { dataset, query, recordId: null, recordView: null };
}

function applyAllListFlag(
  dataset: DirectoryDataset,
  query: ViewQuery,
  params: URLSearchParams,
  record: string | null,
): void {
  // Both directories open on their tiles; a record, a search or a filter outside a tile reads the All list.
  const openAll = params.get("all") === "true" || Boolean(record) || Boolean(params.get("beside"));
  if (dataset === "vendors") {
    if (!query.category && !query.no_category && (openAll || query.q || query.quiet || query.relationship)) {
      query.all = "true";
    }
    return;
  }
  if (!query.tile && (openAll || clientListImplied(query))) query.all = "true";
}

function pickAllowed(value: string | null, allowed: readonly string[], fallback: string): string {
  return value !== null && allowed.includes(value) ? value : fallback;
}

/**
 * The URL is the view's memory: search text, every filter, the sort, the page
 * and the open record all live in it, which is what makes Back restore a place
 * rather than reload a default. Anything unrecognised is dropped and the URL is
 * rewritten to its canonical form, so what is on screen and what is in the
 * address bar are the same thing.
 */
export function parseViewState(pathname: string, search: string): ViewState | null {
  const dataset = datasetForPath(pathname);
  if (!dataset) return null;
  const params = new URLSearchParams(search || "");
  const query: ViewQuery = {
    ...defaultQuery(dataset),
    scope: pickAllowed(params.get("scope"), SCOPES, DEFAULT_SCOPE),
    sort: pickAllowed(
      params.get("sort"),
      dataset === "clients" ? [...SORTS, ...CLIENT_CHECK_IN_SORTS] : SORTS,
      defaultSort(dataset),
    ),
    q: (params.get("q") || "").trim().slice(0, MAX_QUERY_LENGTH),
    page: readPage(params),
  };
  if (dataset === "clients") applyClientParams(query, params);
  else applyVendorParams(query, params);
  if (dataset === "clients" && query.tab === "renewals") {
    return resolveRecordView(dataset, { ...defaultQuery("clients"), tab: "renewals" }, params, null);
  }
  query.group = pickAllowed(params.get("group"), GROUPS, "type");
  query.owner = pickAllowed(params.get("owner"), ["joe", "dell"], "all");
  query.territory = dataset === "vendors" ? (params.get("territory") || "").slice(0, 80) : "";
  const record = params.get("record") ?? (dataset === "vendors" ? params.get("id") : null);
  applyAllListFlag(dataset, query, params, record);
  return resolveRecordView(dataset, query, params, record);
}

function queryPairs(query: ViewQuery): [string, string][] {
  const pairs: [string, string][] = [];
  if (query.scope !== DEFAULT_SCOPE) pairs.push(["scope", query.scope]);
  if (query.q) pairs.push(["q", query.q]);
  if (query.owner && query.owner !== "all") pairs.push(["owner", query.owner]);
  if (query.territory) pairs.push(["territory", query.territory]);
  for (const key of FILTER_KEYS[query.dataset]) {
    const value = query[key];
    if (typeof value === "string" && value) pairs.push([key, value]);
  }
  if (query.sort !== defaultSort(query.dataset)) pairs.push(["sort", query.sort]);
  if (query.page > 1) pairs.push(["page", String(query.page)]);
  return pairs;
}

/** The address a partner keeps. Defaults are omitted so the common URL stays short. */
export function viewHref(
  query: ViewQuery,
  recordId: string | null = null,
  { recordView = null }: { recordView?: string | null | undefined } = {},
): string {
  if (recordId && recordView === "page") {
    const params = new URLSearchParams({ record: recordId, "record-view": "page" });
    return `${DATASET_ROUTE[query.dataset]}?${params.toString()}`;
  }
  if (query.dataset === "clients" && query.tab === "renewals" && !recordId) {
    return `${DATASET_ROUTE.clients}?tab=renewals`;
  }
  const params = new URLSearchParams(queryPairs(query));
  // Grouped, filtered or tabbed in the browser, so none of these reach the read.
  // An open record already reads the All list, so its address stays the one partners share.
  if (query.all && !recordId && !(query.dataset === "clients" && clientListImplied(query))) params.set("all", "true");
  if (query.tile) params.set("tile", query.tile);
  if (query.relationship) params.set("relationship", query.relationship);
  if (query.market) params.set("market", query.market);
  if (query.group && query.group !== "type") params.set("group", query.group);
  if (query.tab) params.set("tab", query.tab);
  if (recordId) {
    if (recordView === "beside") params.set("beside", `${SOURCE_FOR[query.dataset]}:${recordId}`);
    else params.set("record", recordId);
  }
  const search = params.toString();
  return `${DATASET_ROUTE[query.dataset]}${search ? `?${search}` : ""}`;
}

/** The read the server answers. `record` is a UI concern and never travels here. */
export function listRequestUrl(query: ViewQuery, { tiles = false }: { tiles?: boolean | undefined } = {}): string {
  const params = new URLSearchParams(queryPairs(query));
  // The engine names Not set as an empty practice type.
  if (params.has("not_set")) {
    params.delete("not_set");
    params.set("practice_type", "");
  }
  if (tiles) params.set("tiles", "true");
  if (query.markets) params.set("markets", "true");
  if (query.tile === "national" && !query.national_account) params.set("national_account", "any");
  params.set("contract", query.dataset === "clients" ? "vendor-directory.v2" : "vendor-directory.v1");
  if (query.dataset === "clients" && !tiles) params.set(CLIENT_CHECK_IN_PARAM, "1");
  const search = params.toString();
  return `${API_PREFIX}${query.dataset}${search ? `?${search}` : ""}`;
}

function summaryRequestUrl(owner: string): string {
  return `${API_PREFIX}vendors/summary${owner && owner !== "all" ? `?owner=${owner}` : ""}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const validMarket = (market: unknown): market is { id: string; name: string; count?: unknown } =>
  isRecord(market) && typeof market.name === "string" && typeof market.id === "string" && UUID.test(market.id);
const validMarkets = (markets: unknown): markets is { id: string; name: string; count?: unknown }[] =>
  Array.isArray(markets) && markets.every(validMarket);
const validMarketCounts = (counts: Record<string, unknown>): boolean =>
  validMarkets(counts.markets) &&
  counts.markets.every(({ count }) => counted(count)) &&
  counted(counts.elsewhere) &&
  counted(counts.no_territory);
const validCounts = (counts: unknown): counts is VendorCounts => {
  if (
    !isRecord(counts) ||
    typeof counts.count !== "number" ||
    !Number.isInteger(counts.count) ||
    typeof counts.quiet !== "number" ||
    !Number.isInteger(counts.quiet)
  ) {
    return false;
  }
  const rel = counts.relationship;
  if (!isRecord(rel)) return false;
  if (!Object.keys(RELATIONSHIP_WORDS).every((key) => typeof rel[key] === "number" && Number.isInteger(rel[key]))) {
    return false;
  }
  return !("markets" in counts) || validMarketCounts(counts);
};

/** Whether an answer is the vendor summary the tiles draw. */
function validSummary(payload: unknown): payload is VendorSummary {
  return (
    isRecord(payload) &&
    validCounts(payload.all) &&
    validCounts(payload.no_category) &&
    Array.isArray(payload.categories) &&
    payload.categories.every(
      (tile) =>
        isRecord(tile) &&
        typeof tile.slug === "string" &&
        SLUG.test(tile.slug) &&
        typeof tile.label === "string" &&
        validCounts(tile),
    )
  );
}

/**
 * The counts behind the tiles and Filter: Vendors read a summary; Clients ride two list reads that carry them, the
 * second over national account locations alone so each practice tile can leave them to their own tile.
 */
export function tilesRequestUrls(query: ViewQuery): string[] {
  if (query.dataset === "vendors") return [summaryRequestUrl(query.owner)];
  const countedQuery = { ...defaultQuery(query.dataset), owner: query.owner };
  return [
    listRequestUrl({ ...countedQuery, sort: "recent" }, { tiles: true }),
    listRequestUrl({ ...countedQuery, national_account: "any" }, { tiles: true }),
  ];
}

/** Those counts from the answers, or null when any answer is not one. */
export function tilesFrom(
  dataset: DirectoryDataset,
  body: unknown,
  national?: unknown,
): VendorSummary | ClientTileCounts | null {
  if (dataset === "vendors") return validSummary(body) ? body : null;
  const readTiles = (answer: unknown): ClientTilesData | null =>
    validListPayload(answer, dataset) && isRecord(answer) && tilesValid(answer.tiles) ? answer.tiles : null;
  const mainTiles = readTiles(body);
  const nationalTiles = readTiles(national);
  return mainTiles && nationalTiles ? { ...mainTiles, national: nationalTiles } : null;
}

export function recordRequestUrl(
  dataset: DirectoryDataset,
  id: string,
  {
    people = false,
    clientNeeds = false,
    crossRoles = false,
  }: { people?: boolean | undefined; clientNeeds?: boolean | undefined; crossRoles?: boolean | undefined } = {},
): string {
  const version = dataset === "vendors" && clientNeeds ? "v3" : dataset === "clients" || people ? "v2" : "v1";
  const cross = crossRoles ? "&cross_roles=true" : "";
  return `${API_PREFIX}${dataset}/${id}?contract=vendor-directory.${version}${cross}`;
}

const CROSS_ROLE = {
  clients: { field: "also_vendor", target: "vendors", label: "Also a vendor · open" },
  vendors: { field: "also_client", target: "clients", label: "Also a client · open" },
} as const;

/** Cross-role link to the same party in the other directory, or null when absent or false. */
export function crossRoleLink(
  dataset: DirectoryDataset,
  record: { id: string; party_id?: string | null; also_vendor?: unknown; also_client?: unknown } | null | undefined,
): { label: string; href: string } | null {
  const spec = CROSS_ROLE[dataset];
  if (record?.[spec.field] !== true) return null;
  const raw = typeof record.party_id === "string" && UUID.test(record.party_id) ? record.party_id : record.id;
  const targetId = UUID.test(raw) ? raw.toLowerCase() : raw;
  return { label: spec.label, href: viewHref(defaultQuery(spec.target), targetId) };
}

export function sameQuery(left: ViewQuery | null | undefined, right: ViewQuery | null | undefined): boolean {
  if (!left || !right || left.dataset !== right.dataset) return false;
  // The tiles and the All list ask the engine for different reads.
  const keys = ["scope", "owner", "territory", "q", "sort", "page", "all", "tile", ...FILTER_KEYS[left.dataset]];
  return keys.every((key) => left[key] === right[key]);
}

const TILE_COUNTS = ["total", "open_deal", "past_client", "no_deal_yet"] as const;
const tileCounts = (tile: unknown, extra: readonly string[] = []): tile is TileCount & Record<string, unknown> =>
  exactKeys(tile, [...TILE_COUNTS, ...extra]) &&
  TILE_COUNTS.every((key) => counted(tile[key])) &&
  Number(tile.total) === Number(tile.open_deal) + Number(tile.past_client) + Number(tile.no_deal_yet);

function tilesValid(tiles: unknown): tiles is ClientTilesData {
  return (
    exactKeys(tiles, ["all", "national_accounts", "practice_types", "not_set"]) &&
    tileCounts(tiles.all) &&
    tileCounts(tiles.not_set) &&
    tileCounts(tiles.national_accounts, ["accounts"]) &&
    counted(tiles.national_accounts.accounts) &&
    Array.isArray(tiles.practice_types) &&
    tiles.practice_types.every(
      (tile) =>
        tileCounts(tile, ["practice_type"]) &&
        typeof tile.practice_type === "string" &&
        tile.practice_type.trim() !== "",
    )
  );
}

export function hasActiveFilters(query: ViewQuery): boolean {
  const base = defaultQuery(query.dataset);
  return ["scope", "owner", "territory", "q", "sort", "relationship", "market", ...FILTER_KEYS[query.dataset]].some(
    (key) => query[key] !== base[key],
  );
}

/** Every national account and its location counts from the grouped engine read, or null when malformed. */
export function accountsFrom(
  payload: unknown,
): { id: string; name: string; owner: string | null; counts: TileCount & { accounts: number } }[] | null {
  const accounts = isRecord(payload) ? payload.accounts : null;
  const valid =
    Array.isArray(accounts) &&
    accounts.every(
      (
        account,
      ): account is {
        account_client_id: string;
        account_name: string;
        account_owner: string | null;
        counts: TileCount & { accounts: number };
      } =>
        isRecord(account) &&
        typeof account.account_client_id === "string" &&
        UUID.test(account.account_client_id) &&
        typeof account.account_name === "string" &&
        (account.account_owner === null || typeof account.account_owner === "string") &&
        tileCounts(account.counts, ["accounts"]) &&
        counted(account.counts.accounts),
    );
  return valid
    ? accounts.map(({ account_client_id, account_name, account_owner, counts }) => ({
        id: account_client_id.toLowerCase(),
        name: account_name,
        owner: account_owner,
        counts,
      }))
    : null;
}

/** Every national account's locations counted the way the tiles count, for this owner chip. */
export const accountCountsUrl = (owner: string | null | undefined): string =>
  `/api/engine/clients/account-counts${owner && owner !== "all" ? `?owner=${encodeURIComponent(owner)}` : ""}`;

/** The one word the Clients screen uses for a client's state, the same as its tiles and chips. */
function clientStatusWord(status: unknown): string | null {
  if (!status) return null;
  return status === "active_deal" ? "Open deal" : status === "past_client" ? "Past client" : "No deal yet";
}

/** Clients' stages in the order a partner reads them; the tabs name the first two. */
const CLIENT_STAGES = ["active_deal", "past_client", "no_deal_yet"];

const lastOf =
  (missing: string | undefined) =>
  (a: { label: string }, b: { label: string }): number =>
    Number(a.label === missing) - Number(b.label === missing) || a.label.localeCompare(b.label);

function typeGroupDescriptor(row: Record<string, unknown>, vendors: boolean): { key: string; label: string } {
  if (vendors) {
    return {
      key: typeof row.recorded_category === "string" ? row.recorded_category : "",
      label:
        typeof row.recorded_category_label === "string" && row.recorded_category_label
          ? row.recorded_category_label
          : "No category",
    };
  }
  return {
    key: typeof row.vertical === "string" ? row.vertical : "",
    label: typeof row.vertical === "string" && row.vertical ? row.vertical : "Not set",
  };
}

function stageGroupDescriptor(
  row: Record<string, unknown>,
  vendors: boolean,
): { key: string; label: string; rank: number } {
  if (vendors) {
    const { key, word } = vendorRelationship(row);
    return { key, label: word, rank: Object.keys(RELATIONSHIP_WORDS).indexOf(key) };
  }
  const recordedStatus = typeof row.recorded_status === "string" ? row.recorded_status : "";
  const rank = CLIENT_STAGES.indexOf(recordedStatus);
  return rank < 0
    ? { key: "", label: "Not recorded", rank: CLIENT_STAGES.length }
    : { key: recordedStatus, label: clientStatusWord(recordedStatus) ?? "Not recorded", rank };
}

function rowGroupDescriptor(
  row: Record<string, unknown>,
  vendors: boolean,
  group: string,
): { key: string; label: string; rank?: number } {
  if (group === "type") return typeGroupDescriptor(row, vendors);
  if (group === "owner") {
    const owner = ownerPresentation(row);
    return owner.known ? { key: owner.text, label: owner.text } : { key: "", label: "No owner" };
  }
  if (group === "stage") return stageGroupDescriptor(row, vendors);
  throw new Error(`Unknown group: ${group}`);
}

/**
 * The table's groups, in reading order, each keeping the server's row order. A
 * missing value is its own group, said plainly and placed last.
 */
export function groupRows<T extends Record<string, unknown>>(
  dataset: DirectoryDataset,
  rows: readonly T[],
  group: string,
): { key: string; label: string; rows: T[] }[] {
  const vendors = dataset === "vendors";
  const groups = new Map<string, { key: string; label: string; rank: number; rows: T[] }>();
  for (const row of rows) {
    const { key, label, rank = 0 } = rowGroupDescriptor(row, vendors, group);
    const existing = groups.get(key);
    if (existing) existing.rows.push(row);
    else groups.set(key, { key, label, rank, rows: [row] });
  }
  const missing = group === "type" ? (vendors ? "No category" : "Not set") : group === "owner" ? "No owner" : undefined;
  return [...groups.values()]
    .sort(group === "stage" ? (a, b) => a.rank - b.rank : lastOf(missing))
    .map(({ key, label, rows: members }) => ({ key, label, rows: members }));
}

type FacetOption = { slug: string; label: string };
type Facets = { stages?: readonly FacetOption[] | undefined; dispositions?: readonly FacetOption[] | undefined };
type FilterChip = { key: string; label: string; value: string; reset: string };

function clientFilterChips(query: ViewQuery): FilterChip[] {
  const chips: FilterChip[] = [];
  // Active and Past are tabs, so only No deal yet needs a chip to show it.
  if (query.status === "no_deal_yet") {
    chips.push({ key: "status", label: "Stage", value: clientStatusWord(query.status) ?? "", reset: "" });
  }
  if (query.practice_type)
    chips.push({ key: "practice_type", label: "Practice type", value: query.practice_type, reset: "" });
  if (query.not_set) chips.push({ key: "not_set", label: "Practice type", value: "Not set", reset: "" });
  if (query.national_account) {
    chips.push({ key: "national_account", label: "Showing", value: "National account locations", reset: "" });
  }
  return chips;
}

function vendorFilterChips(query: ViewQuery, facets: Facets): FilterChip[] {
  const chips: FilterChip[] = [];
  const labelFor = (list: readonly FacetOption[] | undefined, slug: string) =>
    (list || []).find((option) => option.slug === slug)?.label || slug;
  // A category is a tile and the stages are chips above the list, so neither needs a chip here.
  if (query.stage) chips.push({ key: "stage", label: "Stage", value: labelFor(facets.stages, query.stage), reset: "" });
  if (query.disposition) {
    chips.push({
      key: "disposition",
      label: "Disposition",
      value: labelFor(facets.dispositions, query.disposition),
      reset: "",
    });
  }
  if (query.quiet) chips.push({ key: "quiet", label: "Showing", value: "Quiet", reset: "" });
  return chips;
}

/** Visible chips: every narrowing currently applied, each removable on its own. */
export function filterChips(query: ViewQuery, facets: Facets = {}): FilterChip[] {
  const chips: FilterChip[] = [];
  if (query.owner && query.owner !== "all") {
    chips.push({ key: "owner", label: "Owner", value: query.owner === "joe" ? "Joe" : "Dell", reset: "all" });
  }
  if (query.territory) chips.push({ key: "territory", label: "Territory", value: query.territory, reset: "" });
  if (query.scope === "mine")
    chips.push({ key: "scope", label: "Scope", value: SCOPE_LABEL.mine, reset: DEFAULT_SCOPE });
  if (query.q) chips.push({ key: "q", label: "Search", value: query.q, reset: "" });
  return [...chips, ...(query.dataset === "clients" ? clientFilterChips(query) : vendorFilterChips(query, facets))];
}

// ------------------------------------------------------ navigation intent
//
// Three small decisions the view used to make inline, and got wrong. They are
// here because they are decisions, not drawing: each one is a rule about what
// the reader should experience, and each is now checkable without a browser.

/**
 * Opening, closing or swapping a record leaves the SAME list underneath, so the
 * reader keeps their exact place. Changing the list itself — filter, sort,
 * page, dataset — is a different list and starts at the top.
 */
export function scrollIntent(currentQuery: ViewQuery | null | undefined, href: unknown): "keep" | "top" {
  if (!currentQuery) return "top";
  const [pathname = "", search = ""] = String(href).split("?");
  const parsed = parseViewState(pathname, search);
  return parsed && sameQuery(parsed.query, currentQuery) ? "keep" : "top";
}

/**
 * What the search box should say, or null to leave it alone. A LOCATION change
 * (first load, a link, Back, forward) is authoritative even while the box has
 * focus — otherwise Back restores the chips and rows but leaves stale text in
 * the input. An ordinary repaint is not authoritative and never overwrites a
 * draft someone is still typing.
 */
export function searchBoxValue({
  current,
  query,
  editing = false,
  fromLocation = false,
}: {
  current?: unknown;
  query?: string | null | undefined;
  editing?: boolean | undefined;
  fromLocation?: boolean | undefined;
}): string | null {
  const wanted = query || "";
  if (String(current ?? "") === wanted) return null;
  if (fromLocation) return wanted;
  return editing ? null : wanted;
}

// ----------------------------------------------------------- session state
//
// A KNOWN SIGN-OUT IS NOT A FAILED READ. When the server says the session has
// ended, everything this view is holding stops being showable: the list, the
// open record, the remembered answers Back would repaint, and any read still in
// flight. The two sequence numbers are bumped so a reply that left before the
// expiry cannot land after it. Ordinary failures — unreachable, refused filter,
// disagreeing counts, offline — are NOT this, and deliberately keep the
// remembered answers so Back and refresh still work once the trouble passes.

export type BusinessState = {
  dataset: DirectoryDataset | null;
  query: ViewQuery | null;
  recordId: string | null;
  facets: Record<string, unknown>;
  signedOut: boolean;
  list: { key: string | null; status: string; payload: unknown; code: string | null; sequence: number };
  record: { id: string | null; status: string; payload: unknown; code: string | null; sequence: number };
  cache: Map<string, unknown>;
};

export function createBusinessState(): BusinessState {
  return {
    dataset: null,
    query: null,
    recordId: null,
    facets: {},
    signedOut: false,
    list: { key: null, status: "loading", payload: null, code: null, sequence: 0 },
    record: { id: null, status: "idle", payload: null, code: null, sequence: 0 },
    cache: new Map(),
  };
}

/** True only for the answer that means "this session is over". */
export function isSessionExpiry(status: unknown, code: unknown): boolean {
  return status === 401 || status === "unauthorized" || code === SIGNED_OUT_CODE;
}

/**
 * The whole erasure, in one place: cleared cache, cleared list, cleared record,
 * cleared filter options, and both sequences moved past anything in flight.
 * Returns the replacement state and empties the caller's cache.
 */
export function expireSession(state: BusinessState): BusinessState {
  if (state.cache instanceof Map) state.cache.clear();
  return {
    ...state,
    signedOut: true,
    facets: {},
    list: {
      key: null,
      status: "unauthorized",
      payload: null,
      code: SIGNED_OUT_CODE,
      sequence: state.list.sequence + 1,
    },
    record: {
      id: null,
      status: "unauthorized",
      payload: null,
      code: SIGNED_OUT_CODE,
      sequence: state.record.sequence + 1,
    },
  };
}

/** A verified answer proves the session is back; nothing else may clear it. */
export function restoreSession(state: BusinessState): BusinessState {
  return state.signedOut ? { ...state, signedOut: false } : state;
}

/**
 * The only door to a remembered answer. While signed out it opens onto nothing,
 * which is what stops Back and forward from repainting records the reader is no
 * longer entitled to see.
 */
export function cachedPayload(state: BusinessState | null | undefined, key: string): unknown {
  if (!state || state.signedOut || !(state.cache instanceof Map)) return null;
  return state.cache.get(key) || null;
}

export function rememberPayload(
  state: BusinessState | null | undefined,
  key: string,
  payload: unknown,
  limit = 8,
): void {
  if (!state || state.signedOut || !(state.cache instanceof Map)) return;
  state.cache.set(key, payload);
  // eslint-disable-next-line no-restricted-syntax -- Cache eviction deletes 1 oldest key per iteration until state.cache.size is at most limit; 0 reads.
  while (state.cache.size > limit) {
    const oldest = state.cache.keys().next().value;
    if (oldest === undefined) break;
    state.cache.delete(oldest);
  }
}

// -------------------------------------------------------------- freshness

function iso(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(parseTimestamp(value));
}

type FreshnessSource = {
  source: string;
  source_ref: unknown;
  observed_at: string;
  valid_until: string;
  freshness: "fresh" | "stale" | "missing" | "unknown";
  correlation_id: string;
  safe_explanation: unknown;
};

function sourceValid(source: unknown, dataset: DirectoryDataset): source is FreshnessSource {
  const keys = [
    "source",
    "source_ref",
    "observed_at",
    "valid_until",
    "freshness",
    "correlation_id",
    "safe_explanation",
  ];
  return (
    isRecord(source) &&
    Object.keys(source).length === keys.length &&
    keys.every((key) => key in source) &&
    source.source === SOURCE_FOR[dataset] &&
    typeof source.freshness === "string" &&
    ["fresh", "stale", "missing", "unknown"].includes(source.freshness) &&
    iso(source.observed_at) &&
    iso(source.valid_until) &&
    parseTimestamp(source.valid_until) > parseTimestamp(source.observed_at) &&
    typeof source.correlation_id === "string" &&
    source.correlation_id.length > 0
  );
}

export function sourceIsFresh(source: unknown, dataset: DirectoryDataset, now: () => number): boolean {
  return sourceValid(source, dataset) && source.freshness === "fresh" && parseTimestamp(source.valid_until) > now();
}

/** What the read is against the CURRENT clock, not what it claimed when stamped. */
function displayedFreshness(source: unknown, dataset: DirectoryDataset, now: () => number): string {
  if (!sourceValid(source, dataset)) return "unknown";
  if (source.freshness !== "fresh") return source.freshness;
  return parseTimestamp(source.valid_until) > now() ? "fresh" : "expired";
}

// ------------------------------------------------------------- validation

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isRecord(value) && Object.keys(value).sort().join(",") === keys.slice().sort().join(",");
}

function extendedKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
): value is Record<string, unknown> {
  return (
    isRecord(value) &&
    required.every((k) => k in value) &&
    Object.keys(value).every((k) => required.includes(k) || optional.includes(k))
  );
}

function counted(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function facetList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every((option) => isRecord(option) && typeof option.slug === "string" && typeof option.label === "string")
  );
}

function partialValid(value: unknown): value is null | { count: number } {
  return (
    value === null ||
    (exactKeys(value, ["kind", "count", "fields", "note"]) &&
      value.kind === "unlabelled_recorded_codes" &&
      counted(value.count) &&
      value.count > 0 &&
      Array.isArray(value.fields) &&
      value.fields.every((field) => typeof field === "string") &&
      typeof value.note === "string")
  );
}

function activeDealsValid(deals: unknown): boolean {
  return (
    deals === undefined ||
    (Array.isArray(deals) &&
      deals.every(
        (deal) =>
          exactKeys(deal, ["id", "name"]) &&
          typeof deal.id === "string" &&
          UUID.test(deal.id) &&
          typeof deal.name === "string" &&
          deal.name.trim().length > 0,
      ))
  );
}

const validRevision = (revision: unknown): boolean =>
  revision === undefined || (typeof revision === "string" && revision.length > 0);

const CLIENT_CHECK_IN_KEYS = ["last_touch", "next_date", "next_date_label"];
function nullableDay(value: unknown): boolean {
  return (
    value === null ||
    (typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      iso(value) &&
      new Date(value).toISOString().slice(0, 10) === value)
  );
}

function clientCheckInValid(row: Record<string, unknown>): boolean {
  if (CLIENT_CHECK_IN_KEYS.every((key) => !(key in row))) return true;
  return (
    nullableDay(row.last_touch) &&
    nullableDay(row.next_date) &&
    (row.next_date === null
      ? row.next_date_label === null
      : typeof row.next_date_label === "string" && row.next_date_label.trim().length > 0)
  );
}

function rowValid(row: unknown, dataset: DirectoryDataset): boolean {
  return (
    extendedKeys(
      row,
      LIST_ROW_KEYS[dataset],
      dataset === "vendors"
        ? ["relationship", "vertical", "deal_type", "last_deal_at", "territory", ...NEW_VENDOR_ROW_KEYS]
        : ["deal_type", "last_deal_at", "active_deals", ...CLIENT_TILE_KEYS, ...CLIENT_CHECK_IN_KEYS],
    ) &&
    typeof row.id === "string" &&
    UUID.test(row.id) &&
    clientTileKeysValid(row) &&
    (dataset === "vendors" || clientCheckInValid(row)) &&
    directoryName(row) !== null &&
    validRevision(row.revision) &&
    relationshipValid(row.relationship) &&
    activeDealsValid(row.active_deals) &&
    (row.markets === undefined || validMarkets(row.markets))
  );
}

export function relationshipValid(value: unknown): boolean {
  if (value === undefined) return true; // prior directory contract
  const text = (v: unknown) => v === null || typeof v === "string";
  const date = (v: unknown) => v === null || (typeof v === "string" && Number.isFinite(parseTimestamp(v)));
  const count = (v: unknown) => v === null || counted(v);
  if (
    !exactKeys(value, [
      "coverage_verified_at",
      "deals_referred",
      "deals_worked",
      "won",
      "lost",
      "first_worked_at",
      "last_contacted_at",
      "last_contact_note",
      "override",
      "recent_entries",
      "introductions",
      "win_rate",
      "computed_tier",
      "formula_version",
    ])
  ) {
    return false;
  }
  if (
    typeof value.computed_tier !== "string" ||
    !["Unrated", "Trial", "Established", "Proven"].includes(value.computed_tier) ||
    value.formula_version !== "vendor-trust.v1"
  ) {
    return false;
  }
  if (
    ![value.coverage_verified_at, value.first_worked_at, value.last_contacted_at].every(date) ||
    !text(value.last_contact_note)
  ) {
    return false;
  }
  if (![value.deals_referred, value.deals_worked, value.won, value.lost].every(count)) return false;
  if (
    !(
      value.win_rate === null ||
      (typeof value.win_rate === "number" &&
        Number.isFinite(value.win_rate) &&
        value.win_rate >= 0 &&
        value.win_rate <= 1)
    )
  ) {
    return false;
  }
  if (value.override !== null) {
    const ov = value.override;
    if (
      !exactKeys(ov, ["tier", "reason", "recorded_by", "recorded_at"]) ||
      typeof ov.tier !== "string" ||
      !["Trial", "Established", "Proven"].includes(ov.tier) ||
      typeof ov.recorded_by !== "string" ||
      !["joe", "dell"].includes(ov.recorded_by) ||
      typeof ov.reason !== "string" ||
      !ov.reason.trim() ||
      !date(ov.recorded_at) ||
      !ov.recorded_at
    ) {
      return false;
    }
  }
  return (
    Array.isArray(value.recent_entries) &&
    value.recent_entries.length <= 20 &&
    value.recent_entries.every(
      (entry) =>
        exactKeys(entry, ["id", "kind", "when", "summary", "detail"]) &&
        typeof entry.id === "string" &&
        typeof entry.kind === "string" &&
        date(entry.when) &&
        typeof entry.summary === "string" &&
        text(entry.detail),
    ) &&
    Array.isArray(value.introductions) &&
    value.introductions.every(
      (entry) =>
        exactKeys(entry, ["id", "kind", "from_name", "to_name", "note", "occurred_at", "via_party"]) &&
        typeof entry.id === "string" &&
        typeof entry.kind === "string" &&
        ["introduced", "intro", "intro_received", "can_introduce", "intro_requested"].includes(entry.kind) &&
        typeof entry.from_name === "string" &&
        typeof entry.to_name === "string" &&
        text(entry.note) &&
        date(entry.occurred_at) &&
        text(entry.via_party),
    )
  );
}

/** The echoed query must be the query that was asked, or the answer is not this view's answer. */
export function echoesQuery(payload: unknown, query: ViewQuery): boolean {
  const echo = isRecord(payload) && isRecord(payload.query) ? payload.query : null;
  if (!echo || echo.dataset !== query.dataset) return false;
  const searched = query.q ? query.q : null;
  if ((echo.q ?? null) !== searched) return false;
  if (
    query.markets &&
    (echo.markets !== true ||
      !isRecord(payload) ||
      !Array.isArray(payload.rows) ||
      typeof payload.page_count !== "number" ||
      typeof payload.total !== "number" ||
      !holdsWholeList({ page_count: payload.page_count, rows: payload.rows, total: payload.total }) ||
      !payload.rows.every((row) => isRecord(row) && Boolean(row.markets)))
  ) {
    return false;
  }
  if ((echo.owner || "all") !== (query.owner || "all") || (echo.territory || "") !== (query.territory || "")) {
    return false;
  }
  if (
    echo.scope !== query.scope ||
    !echoesSort(echo, query) ||
    echo.page !== query.page ||
    echo.page_size !== PAGE_SIZE
  )
    return false;
  return FILTER_KEYS[query.dataset].every((key) => {
    const wanted = query[key];
    if (key === "practice_type") return (echo.practice_type ?? null) === (query.not_set ? "" : wanted || null);
    if (key === "not_set") return true;
    if (key === "national_account") {
      return (echo.national_account ?? null) === (wanted || (query.tile === "national" ? "any" : null));
    }
    if (key === "quiet" || key === "no_category") return (echo[key] === true) === (wanted === "true");
    return (echo[key] ?? null) === (wanted || null);
  });
}

function echoesSort(echo: Record<string, unknown>, query: ViewQuery): boolean {
  if (echo.sort === query.sort) return true;
  if (echo.sort !== "name") return false;
  if (query.dataset === "vendors") return query.sort === "relationship";
  return clientCheckInSort(query.sort) && echo[CLIENT_CHECK_IN_PARAM] === undefined;
}

type ValidatedListPayload = Record<string, unknown> & {
  page: number;
  page_size: number;
  page_count: number;
  total: number;
  out_of_range: boolean;
  rows: Record<string, unknown>[];
  source: FreshnessSource;
};

function validListFacets(facets: unknown, dataset: DirectoryDataset): boolean {
  if (!isRecord(facets)) return false;
  return dataset === "clients"
    ? exactKeys(facets, ["statuses", "types"]) && facetList(facets.statuses) && facetList(facets.types)
    : extendedKeys(facets, ["categories", "stages", "dispositions"], ["territories"]) &&
        facetList(facets.categories) &&
        facetList(facets.stages) &&
        facetList(facets.dispositions) &&
        (facets.territories === undefined || facetList(facets.territories));
}

function validListPagination(payload: Record<string, unknown>, rows: unknown[]): boolean {
  if (
    !counted(payload.total) ||
    typeof payload.page !== "number" ||
    !Number.isInteger(payload.page) ||
    payload.page < 1
  ) {
    return false;
  }
  // A vendor category or a client practice tile comes whole: one page as large as its total.
  const whole = payload.page_size === Math.max(payload.total, 1) && payload.page_count === 1;
  const size = payload.page_size;
  if (
    typeof size !== "number" ||
    (size !== PAGE_SIZE && !whole) ||
    typeof payload.page_count !== "number" ||
    !Number.isInteger(payload.page_count) ||
    payload.page_count < 1
  ) {
    return false;
  }
  if (rows.length > size) return false;
  // The page and the total have to be able to coexist: a page of rows that
  // reaches past its own total is a disagreement, not a rounding difference.
  // An empty page past the end is the one honest exception.
  if (rows.length > 0 && (payload.page - 1) * size + rows.length > payload.total) return false;
  return (
    payload.page_count === Math.max(1, Math.ceil(payload.total / size)) &&
    payload.out_of_range === payload.page > payload.page_count
  );
}

export function validListPayload(payload: unknown, dataset: DirectoryDataset): payload is ValidatedListPayload {
  if (
    !extendedKeys(
      payload,
      [
        "viewer",
        "dataset",
        "query",
        "total",
        "page",
        "page_size",
        "page_count",
        "out_of_range",
        "rows",
        "facets",
        "partial",
        "recorded_field_note",
        "source",
      ],
      dataset === "clients" ? ["tiles"] : [],
    )
  ) {
    return false;
  }
  if ("tiles" in payload && !tilesValid(payload.tiles)) return false;
  if (
    typeof payload.viewer !== "string" ||
    !VIEWERS.has(payload.viewer) ||
    payload.dataset !== dataset ||
    !sourceValid(payload.source, dataset)
  ) {
    return false;
  }
  if (
    typeof payload.out_of_range !== "boolean" ||
    typeof payload.recorded_field_note !== "string" ||
    !Array.isArray(payload.rows)
  ) {
    return false;
  }
  if (!validListPagination(payload, payload.rows)) return false;
  if (!payload.rows.every((row) => rowValid(row, dataset))) return false;
  if (!partialValid(payload.partial)) return false;
  // "N records use codes with no name" is a claim about the rows on screen, so
  // it cannot exceed them. Enforced here rather than trusted from the server:
  // the sentence is rendered by this file and must be true in this file.
  if (payload.partial && payload.partial.count > payload.rows.length) return false;
  return validListFacets(payload.facets, dataset);
}

function peopleValid(people: unknown): boolean {
  const named = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  const identity = (value: unknown) => typeof value === "string" && UUID.test(value);
  const nullableText = (value: unknown) => value === null || typeof value === "string";
  const nullableDate = (value: unknown) => value === null || iso(value);
  return (
    Array.isArray(people) &&
    people.every((person) => {
      if (!exactKeys(person, ["company", "contact", "office", "research"])) return false;
      const { company, contact, office, research } = person;
      if (
        company !== null &&
        (!exactKeys(company, ["id", "name"]) || !identity(company.id) || typeof company.name !== "string")
      ) {
        return false;
      }
      if (
        !exactKeys(contact, ["id", "name", "email", "phone", "cell"]) ||
        !identity(contact.id) ||
        !named(contact.name) ||
        ![contact.email, contact.phone, contact.cell].every(nullableText)
      ) {
        return false;
      }
      if (
        !exactKeys(research, ["status", "finding_id", "observed_at", "expires_on"]) ||
        typeof research.status !== "string" ||
        !["not_researched", "needs_review", "office_verified"].includes(research.status)
      ) {
        return false;
      }
      if (
        !(research.finding_id === null || identity(research.finding_id)) ||
        !nullableDate(research.observed_at) ||
        !nullableDate(research.expires_on)
      ) {
        return false;
      }
      if (
        research.status === "not_researched" &&
        [research.finding_id, research.observed_at, research.expires_on].some((value) => value !== null)
      ) {
        return false;
      }
      if (research.status !== "not_researched" && (!research.finding_id || !research.observed_at)) return false;
      if (research.status !== "office_verified") return office === null;
      return (
        exactKeys(office, ["street_address", "city", "state", "finding_id", "source", "observed_at", "expires_on"]) &&
        [office.street_address, office.city, office.state, office.source].every(named) &&
        office.finding_id === research.finding_id &&
        office.observed_at === research.observed_at &&
        office.expires_on === research.expires_on
      );
    })
  );
}

function validLoanProgramDetails(programs: unknown): boolean {
  if (programs == null) return true;
  return (
    isRecord(programs) &&
    typeof programs.deals_chosen === "number" &&
    Number.isSafeInteger(programs.deals_chosen) &&
    typeof programs.deals_closed === "number" &&
    Number.isSafeInteger(programs.deals_closed) &&
    Array.isArray(programs.programs) &&
    programs.programs.every(
      (program) =>
        isRecord(program) &&
        typeof program.loan_program === "string" &&
        Array.isArray(program.terms) &&
        program.terms.every(
          (term) =>
            isRecord(term) &&
            typeof term.title === "string" &&
            typeof term.item_id === "string" &&
            typeof term.version === "number" &&
            Number.isInteger(term.version) &&
            Array.isArray(term.sources) &&
            term.sources.every(
              (source) => isRecord(source) && (source.locator == null || typeof source.locator === "string"),
            ),
        ),
    )
  );
}

function validClientNeeds(needs: unknown): boolean {
  if (needs === undefined) return true;
  return (
    Array.isArray(needs) &&
    needs.every(
      (need) =>
        isRecord(need) &&
        (need.client_name === null || typeof need.client_name === "string") &&
        [need.deal_name, need.description, need.applicability, need.source_ref, need.source_revision].every(
          (text) => typeof text === "string",
        ),
    )
  );
}

const validCrossRoleFlags = (record: Record<string, unknown>): boolean =>
  (record.also_vendor === undefined || typeof record.also_vendor === "boolean") &&
  (record.also_client === undefined || typeof record.also_client === "boolean");

function validRecordBody(
  record: unknown,
  dataset: DirectoryDataset,
  withPeople: boolean,
): record is Record<string, unknown> & { id: string } {
  const optional = [
    "party_id",
    ...(dataset === "vendors"
      ? ["relationship", "loan_programs", "loan_program_details", "revision", "outreach", "client_needs", "also_client"]
      : [
          "deal_type",
          "last_deal_at",
          "active_deals",
          "record_links",
          "practice_type",
          "practice_stage",
          "also_vendor",
          "referred_by_party_id",
          ...CLIENT_TILE_KEYS,
        ]),
  ];
  if (
    !extendedKeys(record, [...RECORD_KEYS[dataset], ...(withPeople ? ["people"] : [])], optional) ||
    typeof record.id !== "string" ||
    !UUID.test(record.id) ||
    !clientTileKeysValid(record)
  ) {
    return false;
  }
  if (record.party_id !== undefined && (typeof record.party_id !== "string" || !UUID.test(record.party_id)))
    return false;
  if (
    record.referred_by_party_id != null &&
    (typeof record.referred_by_party_id !== "string" || !UUID.test(record.referred_by_party_id))
  )
    return false;
  if (
    [record.practice_type, record.practice_stage, record.referred_by_name].some(
      (value) => value != null && typeof value !== "string",
    )
  )
    return false;
  if (
    !validCrossRoleFlags(record) ||
    !validLoanProgramDetails(record.loan_program_details) ||
    !validClientNeeds(record.client_needs) ||
    !activeDealsValid(record.active_deals) ||
    (withPeople && !peopleValid(record.people)) ||
    directoryName(record) === null ||
    !validRevision(record.revision) ||
    !relationshipValid(record.relationship)
  )
    return false;
  return (
    record.loan_programs === undefined ||
    record.loan_programs === null ||
    (Array.isArray(record.loan_programs) && record.loan_programs.every((program) => typeof program === "string"))
  );
}

export function validRecordPayload(
  payload: unknown,
  dataset: DirectoryDataset,
  id: string | null = null,
  { people = false }: { people?: boolean | undefined } = {},
): boolean {
  if (
    !exactKeys(payload, ["viewer", "dataset", "record", "partial", "not_in_this_read", "recorded_field_note", "source"])
  ) {
    return false;
  }
  if (
    typeof payload.viewer !== "string" ||
    !VIEWERS.has(payload.viewer) ||
    payload.dataset !== dataset ||
    !sourceValid(payload.source, dataset)
  ) {
    return false;
  }
  if (!Array.isArray(payload.not_in_this_read) || !payload.not_in_this_read.every((item) => typeof item === "string")) {
    return false;
  }
  if (typeof payload.recorded_field_note !== "string" || !partialValid(payload.partial)) return false;
  // One record is one record: the same bound as the list, at its smallest size.
  if (payload.partial && payload.partial.count > 1) return false;
  const record = payload.record;
  if (!validRecordBody(record, dataset, dataset === "vendors" && people)) return false;
  return id === null || record.id.toLowerCase() === id.toLowerCase() || isLegacyDirectoryRef(dataset, id);
}

// ------------------------------------------------------------ presentation

export function contactPhoneLinks(raw: string | null | undefined): { tel: string; sms: string } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const extMatch = /(?:extension|ext\.?|x|#)\s*(\d+)\s*$/i.exec(trimmed);
  const base = (extMatch ? trimmed.slice(0, extMatch.index) : trimmed).trim();
  if (!/^\+?[\d\s().-]+$/.test(base)) return null;
  const digits = base.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  const dial = `${base.startsWith("+") ? "+" : ""}${digits}`;
  const ext = extMatch?.[1] ? `;ext=${extMatch[1]}` : "";
  return { tel: `tel:${dial}${ext}`, sms: `sms:${dial}` };
}

const hasControlChar = (value: string): boolean =>
  [...value].some((char) => char.charCodeAt(0) <= 0x1f || char.charCodeAt(0) === 0x7f);

export function contactEmailHref(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || hasControlChar(raw)) return null;
  const address = raw.trim();
  if (!/^[^\s@,;<>?"'\\#]+@[^\s@,;<>?"'\\#.]+\.[^\s@,;<>?"'\\#]+$/.test(address)) return null;
  if (address.endsWith(".") || address.includes("..")) return null;
  return `mailto:${encodeURIComponent(address).replaceAll("%40", "@").replaceAll("%2B", "+")}`;
}

/** A missing value stays missing. Nothing here turns an absent value into a fact. */
export function recordedValue(value: unknown): { known: boolean; text: string } {
  if (value === null || value === undefined) return { known: false, text: NOT_RECORDED };
  if (typeof value === "boolean") return { known: true, text: value ? "Yes" : "No" };
  if (Array.isArray(value))
    return value.length ? { known: true, text: value.join(", ") } : { known: false, text: NOT_RECORDED };
  const text = String(value).trim();
  return text ? { known: true, text } : { known: false, text: NOT_RECORDED };
}

/**
 * A stored code and the name for it are two different facts. When the code is
 * not in the current list of options, the code itself is shown and marked —
 * never renamed, never blanked.
 */
export function recordedCode(
  code: unknown,
  label: unknown,
): { known: boolean; resolved: boolean; text: string; code: string | null } {
  if (code === null || code === undefined || code === "") {
    return { known: false, resolved: false, text: NOT_RECORDED, code: null };
  }
  if (label === null || label === undefined || label === "") {
    return { known: true, resolved: false, text: String(code), code: String(code) };
  }
  return { known: true, resolved: true, text: String(label), code: String(code) };
}

/** People and organisations, said the way a person would say them. */
export function partyKindText(value: unknown): { known: boolean; text: string } {
  if (value === "org") return { known: true, text: "Organisation" };
  if (value === "person") return { known: true, text: "Person" };
  return recordedValue(value);
}

export const RELATIONSHIP_LEVELS = ["prospective", "building", "established", "core"] as const;
export const RELATIONSHIP_WORDS: Readonly<Record<string, string>> = {
  core: "Core",
  established: "Established",
  building: "Building",
  prospective: "Prospective",
  not_rated: "Not rated",
  parked: "Parked",
  avoid: "Avoid",
};

/** The chosen stages as the URL keeps them: known relationships, each once, in screen order. */
function relationshipChoice(value: string | null | undefined): string {
  const chosen = new Set((value ?? "").split(","));
  return Object.keys(RELATIONSHIP_WORDS)
    .filter((key) => chosen.has(key))
    .join(",");
}

/** The stages a vendor list shows; none chosen shows every stage. */
export const chosenRelationships = (query: Pick<ViewQuery, "relationship">): string[] =>
  query.relationship ? query.relationship.split(",") : [];

/** The stages after one chip is pressed: it joins or leaves the choice, and the empty key clears it. */
export const toggledRelationship = (query: Pick<ViewQuery, "relationship">, key: string): string =>
  !key
    ? ""
    : relationshipChoice(
        chosenRelationships(query).includes(key)
          ? chosenRelationships(query)
              .filter((chosen) => chosen !== key)
              .join(",")
          : `${query.relationship ?? ""},${key}`,
      );

// ------------------------------------------------------------ client tiles
//
// Clients open on one tile per kind of practice, plus All and National accounts. A client sits in one tile: a
// national account's locations in National accounts, everyone else by practice type. The engine names each row's
// tile; a row from an engine that predates it is placed by the same rule from its practice type.

export const CLIENT_TILE_LABEL: Readonly<Record<string, string>> = {
  chiropractic: "Chiropractic",
  dental: "Dental",
  medical: "Medical",
  wellness: "Wellness",
  veterinary: "Veterinary",
  optometry: "Optometry",
  national: "National accounts",
};
const CLIENT_TILE_KEYS = ["is_national_account", "client_tile_group"];
const clientTileKeysValid = (row: Record<string, unknown>): boolean =>
  (row.is_national_account === undefined || typeof row.is_national_account === "boolean") &&
  (row.client_tile_group === undefined ||
    row.client_tile_group === null ||
    (typeof row.client_tile_group === "string" && Object.hasOwn(CLIENT_TILE_LABEL, row.client_tile_group)));

// The engine's grouping (shared/directory.ts), checked in the same order.
const PRACTICE_GROUPS: readonly [string, RegExp][] = [
  ["chiropractic", /\bchiro/],
  ["dental", /\bdent|orthodont|endodont|periodont|prosthodont|oral surgery/],
  ["veterinary", /\bvet/],
  ["optometry", /\boptometr|\boptical/],
  ["wellness", /wellness|med ?spa|aesthetic|longevity|functional|iv therapy|fitness/],
  [
    "medical",
    /medic|health|clinic|physician|dermatolog|primary care|therapy|wound|urgent care|cardiolog|orthop|podiatr|\bent\b|pediatric|ob\/?gyn|ophthalmolog|nephrolog/,
  ],
];

/** The tile a practice type falls in, or null for one outside them. */
export function practiceTypeTile(practiceType: string | null | undefined): string | null {
  const practice = (practiceType ?? "").trim().toLowerCase();
  return PRACTICE_GROUPS.find(([, pattern]) => pattern.test(practice))?.[0] ?? null;
}

/** A client row's tile, as the engine names it or, from an older engine, by the same rule. */
export const clientTile = (row: {
  client_tile_group?: string | null | undefined;
  is_national_account?: boolean | undefined;
  vertical?: string | null | undefined;
}): string | null =>
  row.client_tile_group !== undefined
    ? row.client_tile_group
    : row.is_national_account === true
      ? "national"
      : practiceTypeTile(row.vertical);

/** A search, a stage or a Filter choice outside a tile is the All list's, so its address needs no all=true. */
const clientListImplied = (query: ViewQuery): boolean =>
  Boolean(query.q || query.status || query.practice_type || query.not_set || query.national_account);

/** Whether Clients shows its tiles rather than a list. */
export const showsClientTiles = (query: ViewQuery): boolean =>
  query.dataset === "clients" && !query.tab && !query.all && !query.tile;

/** Whether a client list is a practice tile, read whole from each practice type in it. */
export const isPracticeTile = (query: ViewQuery): boolean =>
  query.dataset === "clients" && !query.tab && Boolean(query.tile) && query.tile !== "national";

/** The practice types a tile reads, among those that hold any client. */
export const practiceTileTypes = (counts: { practice_types: readonly PracticeTileCount[] }, tile: string): string[] =>
  counts.practice_types
    .filter((type) => type.total > 0 && practiceTypeTile(type.practice_type) === tile)
    .map((type) => type.practice_type);

const STAGE_MIX = ["open_deal", "past_client", "no_deal_yet"] as const;
const mixSum = (types: readonly PracticeTileCount[], tile: string): TileCount => {
  const matching = types.filter((type) => practiceTypeTile(type.practice_type) === tile);
  return {
    total: matching.reduce((sum, type) => sum + type.total, 0),
    open_deal: matching.reduce((sum, type) => sum + type.open_deal, 0),
    past_client: matching.reduce((sum, type) => sum + type.past_client, 0),
    no_deal_yet: matching.reduce((sum, type) => sum + type.no_deal_yet, 0),
  };
};

export type ClientTileCard = {
  key: string;
  label: string;
  count: number;
  mix: Record<string, number>;
  place: { all?: string; tile?: string };
};

/**
 * The tiles in reading order: All, each kind of practice, then National accounts. A practice tile counts its
 * practice types less their national account locations, which National accounts counts.
 */
export function clientTiles(counts: ClientTileCounts): ClientTileCard[] {
  const tile = (
    key: string,
    label: string,
    mix: TileCount,
    place: { all?: string; tile?: string },
  ): ClientTileCard => ({
    key,
    label,
    count: mix.total,
    mix: Object.fromEntries(STAGE_MIX.map((stage) => [stage, mix[stage]])),
    place,
  });
  const practices = Object.keys(CLIENT_TILE_LABEL)
    .filter((key) => key !== "national")
    .map((key) => {
      const all = mixSum(counts.practice_types, key);
      const national = mixSum(counts.national.practice_types, key);
      const net: TileCount = {
        total: Math.max(0, all.total - national.total),
        open_deal: Math.max(0, all.open_deal - national.open_deal),
        past_client: Math.max(0, all.past_client - national.past_client),
        no_deal_yet: Math.max(0, all.no_deal_yet - national.no_deal_yet),
      };
      return tile(key, CLIENT_TILE_LABEL[key] ?? key, net, { tile: key });
    });
  return [
    tile("all", "All clients", counts.all, { all: "true" }),
    ...practices,
    tile("national", CLIENT_TILE_LABEL.national ?? "National accounts", counts.national_accounts, { tile: "national" }),
  ];
}

/** Split client tiles into populated categories (All always first) and empty ones, keeping each group's order. */
export const splitClientTiles = <T extends { key: string; count: number }>(tiles: readonly T[]) => ({
  populated: tiles.filter((tile) => tile.key === "all" || tile.count > 0),
  empty: tiles.filter((tile) => tile.key !== "all" && tile.count === 0),
});

/** The words under a client tile's strip, in the order its stages are read. */
export const CLIENT_STAGE_WORDS = { open_deal: "Open deal", past_client: "Past client", no_deal_yet: "No deal yet" };

type ClientTileRow = {
  id: string;
  name: string;
  client_tile_group?: string | null | undefined;
  is_national_account?: boolean | undefined;
  vertical?: string | null | undefined;
};

/** One answer for a practice tile from each of its practice types' whole answers: its clients only, by name. */
export function practiceTileAnswer<
  TRow extends ClientTileRow,
  TAnswer extends Record<string, unknown> & { rows: readonly TRow[] },
>(base: Record<string, unknown>, answers: readonly TAnswer[], tile: string) {
  const rows = [...answers.flatMap((answer) => answer.rows).filter((row) => clientTile(row) === tile)].sort(
    (a, b) =>
      Number(a.name.toLowerCase() > b.name.toLowerCase()) - Number(a.name.toLowerCase() < b.name.toLowerCase()) ||
      Number(a.id > b.id) - Number(a.id < b.id),
  );
  return {
    ...(answers[0] ?? base),
    total: rows.length,
    page: 1,
    page_size: Math.max(rows.length, 1),
    page_count: 1,
    out_of_range: false,
    rows,
    partial: null,
  };
}

/** Whether Vendors shows its category tiles rather than a list. */
export const showsVendorTiles = (query: ViewQuery): boolean =>
  query.dataset === "vendors" && !query.all && !query.category && !query.no_category;

/** Whether either directory shows its tiles rather than a list. */
export const showsTiles = (query: ViewQuery): boolean => showsVendorTiles(query) || showsClientTiles(query);

/**
 * The tiles in reading order: All vendors, each category with vendors in it by name, then No category when any
 * vendor lacks one. Each keeps its count and its count of each relationship.
 */
export function vendorTiles(summary: VendorSummary) {
  const categories = [...summary.categories.filter((tile) => tile.count > 0)]
    .sort((a, b) => a.label.localeCompare(b.label))
    .map(({ slug, label, count, relationship }) => ({
      key: slug,
      label,
      count,
      relationship,
      place: { category: slug },
    }));
  return [
    {
      key: "all",
      label: "All vendors",
      count: summary.all.count,
      relationship: summary.all.relationship,
      place: { all: "true" },
    },
    ...categories,
    ...(summary.no_category.count > 0
      ? [
          {
            key: "no_category",
            label: "No category",
            count: summary.no_category.count,
            relationship: summary.no_category.relationship,
            place: { no_category: "true" },
          },
        ]
      : []),
  ];
}

const PIPELINE = ["core", "established", "building", "prospective"] as const;
const HELD = ["not_rated", "parked", "avoid"] as const;

export const vendorTileMix = (relationship: Record<string, number>) => ({
  pipeline: PIPELINE.map((key) => ({ key, n: relationship[key] ?? 0 })),
  held: HELD.filter((key) => (relationship[key] ?? 0) > 0).map((key) => ({ key, n: relationship[key] ?? 0 })),
});

export const vendorsInSeveralCategories = (summary: VendorSummary): boolean =>
  summary.no_category.count + summary.categories.reduce((sum, category) => sum + category.count, 0) > summary.all.count;

/** Whether a list answer holds every vendor it counts, as a category answers. */
export const holdsWholeList = (payload: { page_count: number; rows: readonly unknown[]; total: number }): boolean =>
  payload.page_count === 1 && payload.rows.length === payload.total;

/** How many vendors of a whole answer hold each relationship, in screen order. */
export function relationshipCounts(rows: readonly Record<string, unknown>[]): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(Object.keys(RELATIONSHIP_WORDS).map((key) => [key, 0]));
  for (const row of rows) {
    const key = vendorRelationship(row).key;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** A vendor's relationship, from its ruling, level and target flag. A ruling outranks the level. */
export function vendorRelationship(row: Record<string, unknown>): { key: string; word: string; wantToMeet: boolean } {
  const ruling =
    row.recorded_disposition === "avoid" || row.recorded_disposition === "parked" ? row.recorded_disposition : null;
  const level = typeof row.relationship_level === "number" ? RELATIONSHIP_LEVELS[row.relationship_level] : undefined;
  const key = ruling ?? level ?? "not_rated";
  return { key, word: RELATIONSHIP_WORDS[key] ?? "Not rated", wantToMeet: row.is_target === true && key !== "avoid" };
}

/**
 * The owner shown is the partner written on the record, by first name. It is never what decides
 * whose work this is: that is `owned_by_viewer`, which the server works out
 * from the signed-in account rather than from this text.
 */
export function ownerPresentation(row: Record<string, unknown> | null | undefined) {
  const label = recordedValue(partnerName(row?.owner_label));
  return {
    text: label.text,
    known: label.known,
    ownedByViewer: row?.owned_by_viewer === true,
    note: "Owner is shown as written on the record.",
  };
}

export function pageSummary(payload: { total: number; page: number; page_count: number; rows: readonly unknown[] }) {
  const total = payload.total;
  const first = total === 0 ? 0 : (payload.page - 1) * PAGE_SIZE + 1;
  const last = (payload.page - 1) * PAGE_SIZE + payload.rows.length;
  return {
    total,
    page: payload.page,
    pageCount: payload.page_count,
    from: payload.rows.length ? first : 0,
    to: last,
    hasPrevious: payload.page > 1,
    hasNext: payload.page < payload.page_count,
    text:
      total === 0
        ? "0 records"
        : payload.rows.length === 0
          ? `No records on page ${payload.page} · ${total} match this filter`
          : `${first}–${last} of ${total}`,
  };
}

/**
 * Loading, refreshing, not current, empty-because-nothing-exists,
 * empty-because-the-filter-excludes-everything, past-the-last-page, signed out
 * and unavailable are eight different situations and must render as eight
 * different things.
 */
export function listPhase({
  status,
  payload,
  query,
  dataset,
  signedOut = false,
  now,
}: {
  status: string;
  payload: unknown;
  query: ViewQuery;
  dataset: DirectoryDataset;
  signedOut?: boolean | undefined;
  now: () => number;
}):
  | "unauthorized"
  | "unavailable"
  | "loading"
  | "refreshing"
  | "stale"
  | "out-of-range"
  | "ready"
  | "empty-no-matches"
  | "empty-no-records" {
  if (signedOut || status === "unauthorized") return "unauthorized";
  if (status === "error") return "unavailable";
  // Refreshing means an earlier verified answer is still on screen. Without one
  // there is nothing to refresh and this is simply a first read.
  if (!payload || !validListPayload(payload, dataset)) return "loading";
  if (status === "refreshing") return "refreshing";
  if (!sourceIsFresh(payload.source, dataset, now)) return "stale";
  if (payload.out_of_range) return "out-of-range";
  if (payload.total > 0) return "ready";
  return hasActiveFilters(query) ? "empty-no-matches" : "empty-no-records";
}

export function emptyCopy(dataset: DirectoryDataset, phase: string): string {
  const plural = DATASET_LABEL[dataset].toLowerCase();
  if (phase === "empty-no-matches") return `No ${plural} match these filters`;
  if (phase === "out-of-range") return "Nothing on this page";
  return `No ${plural} yet`;
}

const REFUSAL_COPY: Readonly<Record<string, string>> = {
  AUTHENTICATION_REQUIRED: "Your session has ended. Sign in again to see these records.",
  AUTHORIZATION_REFUSED: "This account is not allowed to see these records.",
  TENANT_SCOPE_REFUSED: "These records are outside this account.",
  QUERY_INVALID: "Choose another filter.",
  RECORD_NOT_FOUND: "This entry is no longer available.",
  VIEWER_OWNER_UNKNOWN: "Your list is temporarily unavailable.",
  FRESHNESS_UNKNOWN: "Updating…",
  DEPENDENCY_UNAVAILABLE: "These records cannot be reached right now.",
  // Not a failure of the read and not a statement about the records: this
  // deployment has not been given access to them yet.
  DEPENDENCY_NOT_PROVISIONED: "This list is temporarily unavailable.",
  // The installed service worker answers an unreachable read with this exact
  // code rather than a cached list, so it is a reachable state here.
  offline: "You are offline.",
  METHOD_NOT_ALLOWED: "This action is unavailable.",
  INTERNAL_ERROR: "Temporarily unavailable",
};

export function refusalCopy(code: string | null | undefined): string {
  return (code ? REFUSAL_COPY[code] : undefined) || REFUSAL_COPY.INTERNAL_ERROR || "Temporarily unavailable";
}

// -------------------------------------------------------------- detail view

type SectionSpec = {
  title: string;
  fields: readonly (readonly [string, string] | readonly [string, string, string])[];
};

const CLIENT_SECTIONS: readonly SectionSpec[] = [
  {
    title: "Status and type",
    fields: [
      ["recorded_status", "Status"],
      ["recorded_status_note", "What this status means"],
      ["recorded_etl_status", "ETL status"],
      ["recorded_client_type", "Client type", "recorded_client_type_label"],
      ["vertical", "Practice type"],
      ["practice_stage", "Practice stage"],
      ["subtype", "Subtype"],
      ["specialty_type_label", "Specialty type"],
      ["deal_type_label", "Deal type"],
    ],
  },
  {
    title: "Who they are",
    fields: [
      ["ref", "Client reference"],
      ["title", "Title"],
      ["specialty", "Specialty"],
      ["npi", "NPI"],
    ],
  },
  {
    title: "Where",
    fields: [
      ["city", "Territory"],
      ["state", "State"],
      ["county", "County"],
    ],
  },
  {
    title: "Contact",
    fields: [
      ["contact_label", "Main contact"],
      ["phone", "Phone"],
      ["cell", "Mobile"],
      ["email", "Email"],
      ["contact_state", "Contact status"],
      ["contact_state_reason", "Why"],
      ["contact_state_until", "Until"],
      ["contact_state_cadence", "How often to reach out"],
    ],
  },
  {
    title: "How it started",
    fields: [
      ["acquisition_source", "How found"],
      ["referred_by_name", "Referred by"],
      ["acquisition_detail", "Source details"],
      ["possible_duplicate_label", "Possible duplicate"],
    ],
  },
  {
    title: "About this record",
    fields: [
      ["owner_label", "Owner"],
      ["record_version", "Version"],
      ["created_at", "Added"],
      ["updated_at", "Last updated"],
    ],
  },
];

const VENDOR_SECTIONS: readonly SectionSpec[] = [
  {
    title: "Category",
    fields: [
      ["recorded_category", "Category", "recorded_category_label"],
      ["verticals", "Verticals"],
    ],
  },
  {
    title: "Who they are",
    fields: [
      ["ref", "Vendor reference"],
      ["title", "Title"],
    ],
  },
  {
    title: "Contact",
    fields: [
      ["phone", "Phone"],
      ["cell", "Mobile"],
      ["email", "Email"],
      ["contact_state", "Contact status"],
      ["contact_state_reason", "Why"],
      ["contact_state_until", "Until"],
      ["contact_state_cadence", "How often to reach out"],
    ],
  },
  {
    title: "Working together",
    fields: [
      ["referral_active", "Sending referrals"],
      ["last_touch", "Last touch"],
      ["offers", "What they offer"],
      ["seeking", "What they are looking for"],
      ["rivalry_group", "Competes with"],
      ["originated", "Where we met"],
      ["links_label", "Links"],
    ],
  },
  { title: "Notes", fields: [["intro_notes", "Intro notes"]] },
  {
    title: "Where",
    fields: [
      ["city", "City"],
      ["state", "State"],
      ["county", "County"],
      ["territory", "Territory"],
      ["out_of_market", "Out of market"],
    ],
  },
  {
    title: "About this record",
    fields: [
      ["owner_label", "Owner"],
      ["record_version", "Version"],
      ["created_at", "Added"],
      ["updated_at", "Last updated"],
    ],
  },
];

export const clientNoteText = (value: unknown): string =>
  typeof value === "string" ? value.replace(/[ \t]*\((?:[\w .-]+\/)+[\w .-]+\.[a-z0-9]{1,8}\)/gi, "").trim() : "";

const HOW_FOUND = new Map<string, string>([
  ["referral", "Referral"],
  ["vendor", "Vendor"],
  ["marketing_post", "Marketing post"],
  ["public_records", "Public records"],
  ["cold_outreach", "Cold outreach"],
  ["own_research", "Own research"],
  ["inbound", "Inbound"],
  ["national_account", "National account or corporate lead"],
  ["existing_relationship", "Existing relationship"],
  ["event", "Event"],
  ["not_recorded", "Not recorded"],
  ["old_system", "Old system"],
  ["agent", "Assistant"],
]);

const CONTACT_STATES = new Map<string, string>([
  ["active", "Active"],
  ["nurture", "Nurture"],
  ["paused", "Paused"],
  ["do_not_contact", "Do not contact"],
]);

function clientField(key: string, value: unknown): unknown {
  if (typeof value !== "string") return value;
  if (key === "practice_stage") return value.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
  if (key === "acquisition_source") return HOW_FOUND.get(value.trim().toLowerCase()) ?? value;
  if (
    key === "acquisition_detail" &&
    /^Existing active Salesforce opportunity imported; original acquisition source unavailable\.?$/i.test(value.trim())
  ) {
    return "Imported from Salesforce. Original source not recorded.";
  }
  if (key === "phone" || key === "cell") {
    const parts = /^(?:\+?1[ .-]?)?(?:\(([2-9]\d{2})\)|([2-9]\d{2}))[ .-]?([2-9]\d{2})[ .-]?(\d{4})( x\d+)?$/.exec(
      value,
    );
    if (parts) return `(${parts[1] || parts[2]}) ${parts[3]}-${parts[4]}${parts[5] || ""}`;
  }
  return value;
}

function sectionFieldValue(dataset: DirectoryDataset, key: string, raw: unknown): unknown {
  // A vendor's card says Contact status only when it is not Active, so it never reads "Active" beside its relationship.
  if (key === "contact_state") {
    if (dataset === "vendors" && raw === "active") return null;
    return (typeof raw === "string" ? CONTACT_STATES.get(raw) : undefined) ?? raw;
  }
  if (key === "owner_label") return partnerName(raw);
  if (key === "recorded_status" && dataset === "clients") return clientStatusWord(raw);
  return dataset === "clients" ? clientField(key, raw) : raw;
}

function presentSectionField(
  dataset: DirectoryDataset,
  record: Record<string, unknown> | null,
  [key, label, labelKey]: readonly [string, string] | readonly [string, string, string],
): { key: string; label: string; text: string; known: boolean; resolved: boolean; code: string | null } {
  const value = sectionFieldValue(dataset, key, record?.[key]);
  if (labelKey) {
    const presented = recordedCode(value, record?.[labelKey]);
    return {
      key,
      label,
      text: presented.text,
      known: presented.known,
      resolved: presented.resolved !== false,
      code: presented.code ?? null,
    };
  }
  const presented = recordedValue(value);
  return { key, label, text: presented.text, known: presented.known, resolved: true, code: null };
}

/**
 * The detail panel's whole content, derived once. Every field in the read model
 * appears exactly once, and a field with nothing in it still appears — as
 * "Not recorded", because "we do not know" is information a partner needs.
 */
export function recordSections(
  dataset: DirectoryDataset,
  record: Record<string, unknown> | null,
): {
  title: string;
  fields: { key: string; label: string; text: string; known: boolean; resolved: boolean; code: string | null }[];
}[] {
  const groups = dataset === "clients" ? CLIENT_SECTIONS : VENDOR_SECTIONS;
  return groups.map((group) => ({
    title: group.title,
    fields: group.fields
      .filter(([key]) => key !== "practice_stage" || Object.hasOwn(record ?? {}, key))
      .map((field) => presentSectionField(dataset, record, field)),
  }));
}

/** A response is only allowed to paint if no newer read has started since it left. */
export function acceptsResponse(currentSequence: unknown, responseSequence: unknown): boolean {
  return (
    typeof currentSequence === "number" &&
    Number.isInteger(currentSequence) &&
    typeof responseSequence === "number" &&
    Number.isInteger(responseSequence) &&
    responseSequence === currentSequence
  );
}

/** Everything whose rendering can change purely because the clock moved. */
export function freshnessSignature(payload: unknown, dataset: DirectoryDataset, now: () => number): string {
  if (!validListPayload(payload, dataset)) return "invalid";
  return [dataset, payload.page, displayedFreshness(payload.source, dataset, now)].join("|");
}
