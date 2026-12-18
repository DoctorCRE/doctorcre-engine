import { clientTileGroupOf } from "../../../shared/directory.ts";
import { record, required } from "../test-values.ts";

type Dataset = "clients" | "vendors";
type ViewQuery = { q: string; page: number; [key: string]: string | number };
type DirectoryModel = {
  LIST_ROW_KEYS: Record<Dataset, string[]>;
  RECORD_KEYS: Record<Dataset, string[]>;
  PAGE_SIZE: number;
  parseViewState(pathname: string, search: string): { query: ViewQuery } | null;
};
function isDirectoryModel(value: unknown): value is DirectoryModel {
  return (
    record(value) &&
    record(value.LIST_ROW_KEYS) &&
    record(value.RECORD_KEYS) &&
    typeof value.PAGE_SIZE === "number" &&
    typeof value.parseViewState === "function"
  );
}
const directoryModel: unknown = await import("../../src/ui/js/workspace-business-model.ts");
if (!isDirectoryModel(directoryModel)) throw new Error("Missing directory model exports");
const { LIST_ROW_KEYS, PAGE_SIZE, parseViewState, RECORD_KEYS } = directoryModel;

type Category = { slug: string; label: string };
type Market = { id: string; name: string };
type DirectoryRow = {
  id: string;
  ref: string;
  name: string;
  owner_label: "Joe" | "Dell";
  owned_by_viewer: boolean;
  is_national_account: boolean;
  recorded_status: string;
  vertical: string;
  deal_type: string;
  last_deal_at: string;
  recorded_disposition: "active" | "parked" | "avoid";
  relationship_level: number | null;
  territory: string | null;
  city: string;
  state: string;
  is_target: boolean;
  relationship: { last_contacted_at: string | null; [field: string]: unknown };
  [field: string]: unknown;
};
type Vendor = DirectoryRow & {
  markets: Market[];
  recorded_category: string | null;
  recorded_category_label: string | null;
  categories: Category[];
  quiet: boolean;
  quiet_days: number | null;
};
export type VendorRoster = { rows: Vendor[]; categories: Category[]; markets: Market[] };
type DirectoryQuery = {
  q: string | null;
  page: number;
  scope?: string;
  sort?: string;
  owner?: string;
  territory?: string | null;
  category?: string | null;
  no_category?: true;
  quiet?: string | true;
  status?: string | null;
  practice_type?: string;
  national_account?: string;
  [key: string]: unknown;
};

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tileMix = (total: number, open_deal: number, past_client: number) => ({
  total,
  open_deal,
  past_client,
  no_deal_yet: total - open_deal - past_client,
});
// A client's status cycles so each status chip has rows; an open deal names the client.
const CLIENT_STATUSES: [string, string][] = [
  ["active_deal", "Active deal"],
  ["past_client", "Past client"],
  ["roster", "Roster"],
];
// Like the engine, the tiles Clients opens on count the clients that match, by practice type and national account.
function clientTiles(rows: DirectoryRow[]) {
  const mix = (group: DirectoryRow[]) =>
    tileMix(
      group.length,
      group.filter((row) => row.recorded_status === "active_deal").length,
      group.filter((row) => row.recorded_status === "past_client").length,
    );
  const types = [...new Set(rows.map((row) => row.vertical).filter(Boolean))]
    .map((practice_type) => ({ practice_type, ...mix(rows.filter((row) => row.vertical === practice_type)) }))
    .sort((a, b) => b.total - a.total);
  const national = rows.filter((row) => row.is_national_account);
  return {
    all: mix(rows),
    national_accounts: { accounts: Number(national.length > 0), ...mix(national) },
    practice_types: types,
    not_set: mix(rows.filter((row) => !row.vertical)),
  };
}

function directoryRecords(dataset: Dataset, now: number, overrides: Map<string, unknown>): DirectoryRow[] {
  return Array.from({ length: 62 }, (_, n) => ({
    ...Object.fromEntries(RECORD_KEYS[dataset].map((key) => [key, null])),
    id: id(n + 1),
    ref: `${dataset === "vendors" ? "V" : "C"}-DEMO-${n + 1}`,
    name: `Demo ${dataset === "vendors" ? "Partner" : "Practice"} ${String(n + 1).padStart(2, "0")}`,
    party_kind: "org",
    city: "Demo City",
    state: "FL",
    owner_label: n % 2 ? "Dell" : "Joe",
    owned_by_viewer: n % 2 === 0,
    record_version: overrides.has(id(n + 1)) ? 2 : 1,
    created_at: "2022-01-01T00:00:00Z",
    updated_at: "2026-10-01T12:00:00Z",
    is_national_account: n % 10 === 9,
    client_tile_group: clientTileGroupOf(n % 10 === 9, n % 2 ? "Dental" : "Primary care", null),
    recorded_status: dataset === "clients" ? required(CLIENT_STATUSES[n % 3])[0] : "active",
    recorded_status_label: dataset === "clients" ? required(CLIENT_STATUSES[n % 3])[1] : "Active",
    recorded_status_active_pipeline: true,
    recorded_client_type: "practice",
    recorded_client_type_label: "Practice",
    vertical: n % 2 ? "Dental" : "Primary care",
    deal_type: n % 2 ? "Purchase" : "Lease",
    deal_type_label: n % 2 ? "Purchase" : "Lease",
    last_deal_at: `2026-09-${String((n % 28) + 1).padStart(2, "0")}T00:00:00Z`,
    notes: "Discussed the upcoming assignment.\nOriginal synthetic entry with more details.",
    recorded_stage: "warm",
    recorded_stage_label: "Warm",
    recorded_disposition: n % 11 === 7 ? "avoid" : n % 13 === 5 ? "parked" : "active",
    recorded_disposition_label: n % 11 === 7 ? "Avoid" : n % 13 === 5 ? "Parked" : "Active",
    relationship_level: [3, 2, 1, 0, null][n % 5] ?? null,
    relationship_level_label: ["Core", "Established", "Building", "Prospective", null][n % 5] ?? null,
    is_target: n % 6 === 2,
    verticals: [n % 2 ? "Dental" : "Primary care"],
    territory: n % 2 ? "Demo North" : "Demo South",
    offers: "Practice finance and equipment loans.\nSynthetic service description.",
    loan_programs: n % 2 ? [] : ["Practice acquisition", "Equipment finance", "Owner-occupied real estate"],
    relationship: {
      coverage_verified_at: new Date(now).toISOString(),
      deals_referred: 12,
      deals_worked: 10,
      won: 8,
      lost: 2,
      win_rate: 0.8,
      first_worked_at: "2022-01-01T00:00:00Z",
      last_contacted_at: "2026-09-30T16:30:00Z",
      last_contact_note: "Discussed financing for a new office.",
      computed_tier: n % 3 === 0 ? "Proven" : n % 3 === 1 ? "Established" : "Trial",
      formula_version: "vendor-trust.v1",
      override: overrides.get(id(n + 1)) || null,
      introductions: [
        {
          id: "demo-intro",
          kind: "introduced",
          from_name: "Demo Partner A",
          to_name: "Demo Practice B",
          note: "Practice financing introduction.\nOriginal synthetic introduction entry with the recorded conversation.",
          occurred_at: "2026-09-23",
          via_party: null,
        },
        {
          id: "demo-suggestion",
          kind: "can_introduce",
          from_name: "Demo Partner C",
          to_name: "Demo Practice D",
          note: "Shared dental focus.",
          occurred_at: null,
          via_party: null,
        },
      ],
      recent_entries: [
        {
          id: "demo-entry",
          kind: "email_in",
          when: "2026-09-30T16:30:00Z",
          summary: "Discussed financing for a new office.",
          detail: "Original synthetic email: We discussed the new office and the equipment financing options.",
        },
      ],
    },
  }));
}

const MARKETS = [
  "Mobile",
  "Eastern Shore",
  "Orange Beach / Gulf Shores",
  "Dothan",
  "Pensacola",
  "Pace",
  "Milton",
  "Gulf Breeze",
  "Navarre",
  "Crestview",
  "Niceville",
  "Fort Walton Beach",
  "Destin",
  "Miramar Beach",
  "30A / Santa Rosa Beach",
  "Freeport",
  "Panama City Beach",
  "Panama City",
  "Tallahassee",
].map((name, index): Market => ({ id: id(800 + index), name }));

export function vendorRoster({
  uncategorized = false,
  banking = "Banking",
  markets = false,
  noQuietContact = false,
  now = Date.now(),
  overrides = new Map<string, unknown>(),
}: {
  uncategorized?: boolean;
  banking?: string;
  markets?: boolean;
  noQuietContact?: boolean;
  now?: number;
  overrides?: Map<string, unknown>;
} = {}): VendorRoster {
  const categories: [Category, Category, Category] = [
    { slug: "architect", label: "Architecture" },
    { slug: "attorney", label: "Attorney" },
    { slug: "banker", label: banking },
  ];
  const rows = directoryRecords("vendors", now, overrides).map((row, n): Vendor => {
    const category = n % 2 ? categories[0] : categories[2];
    const quiet = n % 4 === 0;
    if (quiet && noQuietContact) row.relationship.last_contacted_at = null;
    const territory = markets && (n === 2 || n === 3) ? null : row.territory;
    const covered: Market[] = !markets || (n >= 2 && n < 6) ? [] : n < 2 ? MARKETS : MARKETS.slice(1);
    return {
      ...row,
      territory,
      markets: covered,
      recorded_category: category.slug,
      recorded_category_label: category.label,
      categories: [category],
      quiet,
      quiet_days: quiet ? 90 + n : null,
    };
  });
  if (uncategorized) {
    for (const [n, row] of rows.slice(0, 3).entries()) {
      rows.push({
        ...row,
        id: id(63 + n),
        ref: `V-DEMO-${63 + n}`,
        name: `Uncategorized ${n + 1}`,
        owner_label: "Joe",
        owned_by_viewer: true,
        recorded_category: null,
        recorded_category_label: null,
        categories: [],
        recorded_disposition: "active",
        recorded_disposition_label: "Active",
        relationship_level: n === 0 ? 3 : null,
        relationship_level_label: n === 0 ? "Core" : null,
        markets: [],
        is_target: false,
        quiet: false,
        quiet_days: null,
      });
    }
  }
  return { rows, categories, markets: markets ? MARKETS : [] };
}

function datasetOf(segment: string | undefined): Dataset {
  if (segment === "clients" || segment === "vendors") return segment;
  throw new Error(`No synthetic directory for ${segment}`);
}

export function directoryFixture(
  url: string,
  {
    now = Date.now(),
    overrides = new Map<string, unknown>(),
    roster,
  }: { now?: number; overrides?: Map<string, unknown>; roster?: VendorRoster } = {},
): Record<string, unknown> {
  const u = new URL(url),
    path = u.pathname.replace("/api/v1/business", "");
  const dataset = datasetOf(path.split("/")[1]),
    recordId = path.split("/")[2];
  const source = {
    source: dataset === "vendors" ? "vendor" : "client",
    source_ref: "synthetic",
    observed_at: new Date(now).toISOString(),
    valid_until: new Date(now + 60000).toISOString(),
    freshness: "fresh",
    correlation_id: "synthetic-directory",
    safe_explanation: "Synthetic fixture",
  };
  const vendors = dataset === "vendors" ? (roster ?? vendorRoster({ now, overrides })) : null;
  const records: DirectoryRow[] = vendors?.rows ?? directoryRecords(dataset, now, overrides);
  if (path === "/vendors/summary" && vendors) return vendorSummary(vendors, u.searchParams.get("owner"));
  const marketRead = dataset === "vendors" && u.searchParams.get("markets") === "true";
  const allowed = (row: DirectoryRow, keys: string[], optional: string[]): Record<string, unknown> =>
    Object.fromEntries([...keys, ...optional].map((key) => [key, row[key] ?? null]));
  const optional =
    dataset === "vendors"
      ? [
          "relationship",
          "vertical",
          "deal_type",
          "last_deal_at",
          "territory",
          "categories",
          "quiet",
          "quiet_days",
          ...(marketRead ? ["markets"] : []),
        ]
      : ["deal_type", "last_deal_at", "active_deals", "is_national_account", "client_tile_group"];
  if (dataset === "clients")
    for (const row of records)
      row.active_deals = row.recorded_status === "active_deal" ? [{ id: row.id, name: `New office ${row.ref}` }] : [];
  if (recordId) {
    const row = required(records.find((row) => row.id === recordId));
    const record = allowed(
      row,
      RECORD_KEYS[dataset],
      dataset === "vendors"
        ? ["relationship", "loan_programs"]
        : ["deal_type", "last_deal_at", "is_national_account", "client_tile_group"],
    );
    const contract = u.searchParams.get("contract");
    if (dataset === "vendors" && (contract === "vendor-directory.v2" || contract === "vendor-directory.v3")) {
      const office = {
        street_address: "1 Demo Plaza",
        city: "Demo Office City",
        state: "FL",
        finding_id: id(9001),
        source: "Synthetic office evidence",
        observed_at: "2026-10-01T12:00:00Z",
        expires_on: null,
      };
      record.people = ["Alpha", "Beta", "Gamma"].map((name, n) => ({
        company: { id: row.id, name: row.name },
        contact: {
          id: id(1000 + Number(recordId.slice(-4)) * 3 + n),
          name: `Demo Contact ${name}`,
          email: null,
          phone: null,
          cell: null,
        },
        office: n === 0 ? office : null,
        research:
          n === 0
            ? {
                status: "office_verified",
                finding_id: office.finding_id,
                observed_at: office.observed_at,
                expires_on: null,
              }
            : n === 1
              ? { status: "needs_review", finding_id: id(9002), observed_at: office.observed_at, expires_on: null }
              : { status: "not_researched", finding_id: null, observed_at: null, expires_on: null },
      }));
    }
    if (dataset === "vendors" && contract === "vendor-directory.v3") record.client_needs = [];
    return {
      viewer: "joe",
      dataset,
      record,
      partial: null,
      not_in_this_read: [],
      recorded_field_note: "Synthetic",
      source,
    };
  }
  const parsed = required(parseViewState(`/${dataset}`, u.search)),
    { all, no_category, market, relationship: _, ...asked } = parsed.query,
    query: DirectoryQuery = {
      ...asked,
      ...(no_category ? { no_category: true } : {}),
      ...(asked.quiet ? { quiet: true } : {}),
      q: parsed.query.q || null,
      page_size: PAGE_SIZE,
      ...(marketRead && { markets: true }),
    };
  for (const key of ["category", "stage", "disposition", "status", "territory"])
    if (key in query && !query[key]) query[key] = null;
  // Like the engine, the tile filters echo only when sent, and the app's own key never travels.
  for (const key of ["practice_type", "national_account"])
    if (u.searchParams.has(key)) query[key] = u.searchParams.get(key);
    else delete query[key];
  delete query.not_set;
  const filtered = records.filter(
    (row) =>
      (!query.q || row.name.toLowerCase().includes(query.q.toLowerCase())) &&
      (!vendors || query.scope !== "mine" || row.owned_by_viewer) &&
      (query.owner === "all" || row.owner_label.toLowerCase() === query.owner) &&
      (!query.territory || row.territory === query.territory) &&
      (!query.category || row.recorded_category === query.category) &&
      (!query.no_category || row.recorded_category === null) &&
      (!query.quiet || row.quiet) &&
      (!query.status ||
        (query.status === "no_deal_yet"
          ? !["active_deal", "past_client"].includes(row.recorded_status)
          : row.recorded_status === query.status)) &&
      (vendors ||
        query.practice_type === undefined ||
        (row.vertical ?? "").toLowerCase() === query.practice_type.toLowerCase()) &&
      (vendors || !query.national_account || row.is_national_account),
  );
  const rank = (row: DirectoryRow) =>
    row.recorded_disposition === "avoid"
      ? 6
      : row.recorded_disposition === "parked"
        ? 5
        : row.relationship_level === null
          ? 4
          : 3 - row.relationship_level;
  const byTerritory = (a: DirectoryRow, b: DirectoryRow) =>
    Number(a.territory === null) - Number(b.territory === null) ||
    (a.territory ?? "").toLowerCase().localeCompare((b.territory ?? "").toLowerCase()) ||
    a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
    a.id.localeCompare(b.id);
  filtered.sort((a, b) =>
    query.sort === "last_deal_desc"
      ? b.last_deal_at.localeCompare(a.last_deal_at)
      : query.sort === "last_deal_asc"
        ? a.last_deal_at.localeCompare(b.last_deal_at)
        : query.sort === "status"
          ? a.recorded_status.localeCompare(b.recorded_status) || a.name.localeCompare(b.name)
          : query.sort === "owner"
            ? a.owner_label.localeCompare(b.owner_label) || a.name.localeCompare(b.name)
            : query.sort === "territory"
              ? byTerritory(a, b)
              : query.sort === "vertical" || query.sort === "deal_type"
                ? a[query.sort].localeCompare(b[query.sort]) || a.name.localeCompare(b.name)
                : query.sort === "relationship"
                  ? rank(a) - rank(b) || a.name.localeCompare(b.name)
                  : a.name.localeCompare(b.name),
  );
  // Like the engine, a vendor category answers every vendor in one page.
  const size =
    dataset === "vendors" && (query.category || query.no_category || marketRead)
      ? Math.max(filtered.length, 1)
      : PAGE_SIZE;
  const tiles = dataset === "clients" && u.searchParams.get("tiles") === "true" ? { tiles: clientTiles(filtered) } : {};
  return {
    ...tiles,
    viewer: "joe",
    dataset,
    query,
    total: filtered.length,
    page: query.page,
    page_size: size,
    page_count: Math.max(1, Math.ceil(filtered.length / size)),
    out_of_range: query.page > Math.max(1, Math.ceil(filtered.length / size)),
    rows: filtered
      .slice((query.page - 1) * size, query.page * size)
      .map((row) => allowed(row, LIST_ROW_KEYS[dataset], optional)),
    facets: vendors
      ? {
          categories: vendors.categories,
          stages: [],
          dispositions: [],
          territories: [
            { slug: "Demo North", label: "Demo North" },
            { slug: "Demo South", label: "Demo South" },
          ],
        }
      : { statuses: [{ slug: "active", label: "Active" }], types: [] },
    partial: null,
    recorded_field_note: "Synthetic",
    source,
  };
}

// The engine's category tiles over the same made-up vendors.
function vendorSummary({ rows: records, categories, markets }: VendorRoster, owner: string | null) {
  const words = ["core", "established", "building", "prospective", "not_rated", "parked", "avoid"];
  const vendors = records.filter((row) => !owner || row.owner_label.toLowerCase() === owner);
  const counts = (rows: Vendor[]) => ({
    count: rows.length,
    quiet: rows.filter((row) => row.quiet).length,
    relationship: Object.fromEntries(
      words.map((word) => [
        word,
        rows.filter(
          (row) =>
            (row.recorded_disposition === "avoid"
              ? "avoid"
              : row.recorded_disposition === "parked"
                ? "parked"
                : ((row.relationship_level === null
                    ? undefined
                    : ["prospective", "building", "established", "core"][row.relationship_level]) ?? "not_rated")) ===
            word,
        ).length,
      ]),
    ),
    ...(markets.length
      ? {
          markets: markets
            .toReversed()
            .map((market) => ({
              ...market,
              count: rows.filter((row) => row.markets.some(({ id }) => id === market.id)).length,
            }))
            .filter((market) => market.count > 0),
          elsewhere: rows.filter((row) => row.territory && !row.markets.length).length,
          no_territory: rows.filter((row) => !row.territory).length,
        }
      : {}),
  });
  return {
    all: counts(vendors),
    no_category: counts(vendors.filter((row) => row.recorded_category === null)),
    categories: categories.map((c) => ({ ...c, ...counts(vendors.filter((row) => row.recorded_category === c.slug)) })),
  };
}

export { PAGE_SIZE };
