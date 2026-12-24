import type { ClientActiveDeal, ClientCheckIn } from "../../../../shared/directory.ts";
import { type Child, type dom, sameChildren } from "../dom.ts";
import type { icon } from "../primitives/index.ts";
import { type RelationshipKey, relationshipMark } from "../relationship-shapes.ts";
import { businessDay } from "./business-date.ts";
import { daysBetween } from "./calendar-model.ts";
import { partnerName, withoutRecordCodes } from "./visual-system.ts";
import {
  type DirectoryDataset,
  holdsWholeList,
  isPracticeTile,
  ownerPresentation,
  recordedCode,
  showsVendorTiles,
  type ViewQuery,
  vendorRelationship,
  viewHref,
} from "./workspace-business-model.ts";
import { formatDay } from "./workspace-business-vendor-sections.ts";

type VendorMarketRow = { territory?: unknown; markets?: { id: string }[] | null };

export type DirectoryTableRow = Record<string, unknown> &
  Partial<ClientCheckIn> &
  VendorMarketRow & {
    id: string;
    name: string;
    vertical?: string | null;
    recorded_category?: unknown;
    recorded_category_label?: unknown;
    active_deals?: ClientActiveDeal[] | null;
    quiet?: boolean;
    quiet_days?: number | null;
    relationship?: { last_contacted_at?: string | null } | null | undefined;
  };

type TableDom = Pick<ReturnType<typeof dom>, "el">;
type MenuDom = Pick<ReturnType<typeof dom>, "el" | "fragment"> & { document: Document };
type RowContext = TableDom & {
  document: Document;
  icon: (name: Parameters<typeof icon>[0]) => SVGElement;
};

type TerritoryContext = MenuDom & {
  dom: { territories: HTMLElement | null; territoryPicker: HTMLElement; territoryList: HTMLElement };
  view: { signedOut: boolean };
};
type TerritoryCounts = {
  count: number;
  markets?: { id: string; name: string; count: number }[];
  elsewhere?: number;
  no_territory?: number;
};
type VendorTerritorySummary = {
  all: TerritoryCounts;
  no_category: TerritoryCounts;
  categories: readonly (TerritoryCounts & { slug: string })[];
};

type TableFiltersContext = MenuDom & {
  dom: { tableFilters: HTMLElement };
  view: {
    dataset: DirectoryDataset | null;
    accounts: { list: readonly { id: string; name: string; counts: { total: number } }[] | null };
  };
};
type VendorFilterList = {
  page_count: number;
  total: number;
  rows: readonly (VendorMarketRow & { quiet?: boolean })[];
};
type ClientFilterCounts = {
  all: { no_deal_yet: number };
  practice_types: readonly { practice_type: string; total: number }[];
  not_set: { total: number };
  national_accounts: { total: number };
};

const RELATIONSHIP_KEYS: readonly string[] = [
  "core",
  "established",
  "building",
  "prospective",
  "not_rated",
  "parked",
  "avoid",
] satisfies RelationshipKey[];
export const isRelationshipKey = (key: string): key is RelationshipKey => RELATIONSHIP_KEYS.includes(key);

// A quiet vendor's last contact says how long it has been, in amber.
function contactDate(
  workspace: TableDom,
  contactedAt: string | null | undefined,
  quiet: boolean | undefined,
  quietDays?: number | null,
  labels = { last: "Last contacted ", empty: "No contact yet" },
) {
  const { el } = workspace;
  const date = contactedAt ? el("time", { datetime: contactedAt }, formatDay(contactedAt)) : quiet ? labels.empty : "";
  // With no contact recorded, quiet_days counts from the copy-in, which no partner would read as time since contact.
  const days =
    contactedAt && quiet && Number.isInteger(quietDays) ? ` · ${quietDays} ${quietDays === 1 ? "day" : "days"}` : "";
  return date
    ? el(
        "span",
        { class: `contact-note${quiet ? " quiet" : ""}` },
        el("span", { class: "fact-label" }, labels.last),
        date,
        days,
      )
    : "";
}

function clientContactDate(workspace: TableDom, lastTouch: ClientCheckIn["last_touch"] | undefined) {
  const { el } = workspace;
  if (lastTouch === undefined)
    return el("span", { class: "contact-note" }, cellLabel(workspace, "Last touch "), "Not recorded");
  const days = lastTouch ? Math.max(0, daysBetween(lastTouch, businessDay())) : null;
  return contactDate(workspace, lastTouch, true, days, { last: "Last touch ", empty: "No touch logged" });
}

export const dealHref = (id: string) => `/deals?deal=${encodeURIComponent(id)}`;

// A deal link follows the client row so the two links never nest.
function openDealLinks({ el }: TableDom, deals: ClientActiveDeal[] | null | undefined) {
  return el(
    "span",
    { class: "client-deals" },
    (deals ?? []).map(({ id, name, other_owner }) => {
      const owner = partnerName(other_owner);
      const href = dealHref(id);
      if (!owner) return el("a", { href }, name);
      return el(
        "a",
        { href, class: "client-deal-with-owner" },
        el("span", { class: "client-deal-name" }, name),
        el("span", { class: "client-deal-owner" }, " · ", el("span", { class: "sr-only" }, "Deal owner "), owner),
      );
    }),
  );
}

export function relationshipShape(workspace: Pick<RowContext, "document">, key: string) {
  const { document } = workspace;
  return isRelationshipKey(key) ? relationshipMark(document, key) : "";
}
export function wantToMeetHtml(workspace: TableDom, relationship: { wantToMeet: boolean }) {
  const { el } = workspace;
  return relationship.wantToMeet ? el("span", { class: "v2-tag want-tag" }, "Want to meet") : "";
}

const COLUMNS: Record<DirectoryDataset, string[]> = {
  clients: ["Name", "Type", "Owner", "Last contact", "Next date", "Open deals"],
  vendors: ["Name", "Type", "Owner", "Last contact", "Relationship"],
};
// The columns a heading click can sort, by the engine sort each one asks for.
const COLUMN_SORTS: Record<DirectoryDataset, Record<string, string>> = {
  clients: { Name: "name", Type: "vertical", Owner: "owner", "Last contact": "last_contact", "Next date": "next_date" },
  vendors: { Name: "name", Relationship: "relationship" },
};

function cellLabel(workspace: TableDom, text: string) {
  const { el } = workspace;
  return el("span", { class: "fact-label" }, text);
}
function factCell(workspace: TableDom, label: string, value: Child) {
  const { el } = workspace;
  return el(
    "span",
    { class: "row-fact", "data-fact": label },
    cellLabel(workspace, `${label} `),
    el("span", { class: "fact-value" }, value),
  );
}

export function rowHtml(
  workspace: RowContext,
  query: ViewQuery,
  dataset: DirectoryDataset,
  row: DirectoryTableRow,
  selectedId: string | null,
) {
  const { el, icon } = workspace;
  const owner = ownerPresentation(row);
  const selected = row.id === selectedId;
  const vendor = dataset === "vendors";
  const ownerLabel = vendor ? "Owner: " : "Client owner: ";
  const relationship = vendor ? vendorRelationship(row) : null;
  const name = relationship
    ? el(
        "span",
        { class: "row-name", "data-relationship": relationship.key },
        relationshipShape(workspace, relationship.key),
        withoutRecordCodes(row.name),
      )
    : el("span", { class: "row-name" }, row.name);
  const category = vendor ? recordedCode(row.recorded_category, row.recorded_category_label) : null;
  const cells = [
    el("span", { class: "row-head" }, name, relationship ? wantToMeetHtml(workspace, relationship) : ""),
    factCell(workspace, "Type", category ? (category.resolved ? category.text : "") : row.vertical || ""),
    el("span", { class: "row-owner" }, owner.known ? [cellLabel(workspace, ownerLabel), owner.text] : ""),
    vendor
      ? contactDate(workspace, row.relationship?.last_contacted_at, row.quiet, row.quiet_days) ||
        el("span", { class: "contact-note" })
      : clientContactDate(workspace, row.last_touch),
    vendor
      ? relationship && factCell(workspace, "Relationship", relationship.word)
      : el(
          "span",
          { class: "client-next-date" },
          row.next_date
            ? [
                cellLabel(workspace, "Next date "),
                el("time", { datetime: row.next_date }, formatDay(row.next_date)),
                ` · ${row.next_date_label}`,
              ]
            : "",
        ),
  ];
  return el(
    "li",
    { class: `record-item${selected ? " is-selected" : ""}` },
    el(
      "a",
      {
        class: `record-row${selected ? " selected" : ""}`,
        id: `row-${row.id}`,
        "data-record-id": row.id,
        href: viewHref(query, row.id),
        ...(selected ? { "aria-current": "true" } : null),
      },
      cells,
    ),
    vendor ? "" : openDealLinks(workspace, row.active_deals),
    el(
      "button",
      {
        type: "button",
        class: "v2-btn v2-btn--ghost v2-btn--icon",
        id: `quick-${row.id}`,
        "data-quick-menu": "",
        "aria-label": "Quick actions",
      },
      icon("more"),
    ),
  );
}

function columnHeading(workspace: TableDom, query: ViewQuery, dataset: DirectoryDataset, label: string) {
  const { el } = workspace;
  // A practice tile is always by name: its practice types are read apart and put back together in that order.
  const sort = !isPracticeTile(query) && COLUMN_SORTS[dataset][label];
  if (!sort) return el("span", null, label);
  const on = query.sort === sort;
  return el(
    "button",
    { type: "button", class: `column-sort${on ? " on" : ""}`, "data-column-sort": sort, "aria-pressed": on },
    label,
  );
}

export function headHtml(workspace: TableDom, query: ViewQuery, dataset: DirectoryDataset) {
  const { el } = workspace;
  return el(
    "li",
    { class: "list-head" },
    COLUMNS[dataset].map((label) => columnHeading(workspace, query, dataset, label)),
  );
}

// A group's heading stays at the top of the table while its rows scroll under it. Before every page is read, it says
// how many of the group's whole count are listed so far.
export function groupHtml(
  workspace: TableDom,
  { label, rows, total }: { label: string; rows: readonly unknown[]; total?: number | undefined },
) {
  const { el } = workspace;
  const count = total !== undefined && total > rows.length ? `${rows.length} of ${total}` : rows.length;
  return el("li", { class: "group-heading" }, el("h2", null, label, " ", el("span", { class: "v2-count" }, count)));
}

// The approved order of the partners' markets, from west to east.
const MARKET_ORDER = [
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
];

export function showsVendorTerritories(workspace: { document: Pick<Document, "documentElement"> }, query: ViewQuery) {
  const { document } = workspace;
  return (
    query.dataset === "vendors" &&
    query.scope === "team" &&
    document.documentElement.hasAttribute("data-vendor-territory-tiles")
  );
}

export function inVendorMarket(row: VendorMarketRow, market: string | undefined) {
  if (!market) return true;
  if (market === "no_territory") return !row.territory;
  if (market === "elsewhere") return Boolean(row.territory) && row.markets?.length === 0;
  return row.markets?.some(({ id }) => id === market);
}

export function renderVendorTerritories(
  workspace: TerritoryContext,
  query: ViewQuery,
  readSummary: () => VendorTerritorySummary | null,
) {
  const { document, dom, el, fragment, view } = workspace;
  const enabled =
    !view.signedOut &&
    document.body.dataset.directoryView !== "meetings" &&
    !showsVendorTiles(query) &&
    showsVendorTerritories(workspace, query);
  const summary = enabled ? readSummary() : null;
  // The summary carries each scope's territory counts while the territory tiles are on.
  const counts = query.category
    ? summary?.categories.find(({ slug }) => slug === query.category)
    : query.no_category
      ? summary?.no_category
      : summary?.all;
  if (!dom.territories) return;
  dom.territories.hidden = !counts?.markets;
  if (!counts?.markets) return;
  const markets = new Map(counts.markets.map((market) => [market.name, market]));
  const ordered = MARKET_ORDER.flatMap((name) => {
    const market = markets.get(name);
    return market ? [market] : [];
  });
  const tiles = [
    { id: "", name: "All territories", count: counts.count },
    ...ordered,
    { id: "elsewhere", name: "Elsewhere", count: counts.elsewhere },
    { id: "no_territory", name: "No territory", count: counts.no_territory },
  ];
  // One Territories button names the chosen territory; the choices wait in its popover.
  const chosen = tiles.find(({ id }) => id && id === query.market);
  const label = fragment([
    el("span", null, "Territories"),
    chosen
      ? el("span", { class: "territory-picker-pill" }, chosen.name, " ", el("span", { class: "tile-n" }, chosen.count))
      : "",
  ]);
  if (!sameChildren(dom.territoryPicker, label)) dom.territoryPicker.replaceChildren(label);
  const focus = document.activeElement?.getAttribute("data-market-filter");
  const content = fragment(
    tiles.map(({ id, name, count }) =>
      el(
        "button",
        {
          type: "button",
          class: "v2-menu-item",
          "data-market-filter": id,
          "aria-pressed": (query.market ?? "") === id,
        },
        el("span", null, name),
        el("span", { class: "tile-n" }, count),
      ),
    ),
  );
  if (sameChildren(dom.territoryList, content)) return;
  dom.territoryList.replaceChildren(content);
  if (focus != null)
    [...dom.territoryList.querySelectorAll("button")]
      .find((button) => button.dataset.marketFilter === focus)
      ?.focus({ preventScroll: true });
}

// A Filter choice: a checkable menu item with its count, when the count is known.
function filterItem(
  workspace: TableDom,
  label: string,
  attrs: Record<string, string>,
  on: boolean,
  count: number | null = null,
) {
  const { el } = workspace;
  return el(
    "button",
    { type: "button", class: "v2-menu-item", ...attrs, "aria-pressed": String(on) },
    el("span", null, label),
    count === null ? "" : el("span", { class: "v2-count" }, count),
  );
}
function filterGroup(workspace: TableDom, title: string, items: Child[]) {
  const { el } = workspace;
  return items.length ? el("div", { class: "filter-group" }, el("h3", null, title), items) : "";
}

// Quiet asks the engine for quiet vendors only; the stages are chips above the list.
function vendorFiltersHtml(workspace: TableDom, query: ViewQuery, payload: VendorFilterList | null) {
  const rows =
    payload && holdsWholeList(payload) ? payload.rows.filter((row) => inVendorMarket(row, query.market)) : null;
  return [
    filterGroup(workspace, "Contact", [
      filterItem(
        workspace,
        "Quiet",
        { "data-quiet-filter": "" },
        query.quiet === "true",
        rows ? rows.filter((row) => row.quiet).length : null,
      ),
    ]),
  ];
}

// Clients narrow by practice type, by No deal yet, or to national account locations.
function clientFiltersHtml(workspace: TableFiltersContext, query: ViewQuery, tiles: ClientFilterCounts | null) {
  const { view } = workspace;
  const { status, practice_type: type, not_set: notSet, national_account: account } = query;
  const types = tiles?.practice_types ?? [];
  return [
    filterGroup(workspace, "Stage", [
      filterItem(
        workspace,
        "No deal yet",
        { "data-status-filter": "no_deal_yet" },
        status === "no_deal_yet",
        tiles?.all.no_deal_yet ?? null,
      ),
    ]),
    filterGroup(workspace, "Practice type", [
      ...types.map((tile) => {
        if (type == null) throw new TypeError("Missing practice_type");
        return filterItem(
          workspace,
          tile.practice_type,
          { "data-practice-type-filter": tile.practice_type },
          type.toLowerCase() === tile.practice_type.toLowerCase(),
          tile.total,
        );
      }),
      ...(Number(tiles?.not_set.total) > 0 || notSet
        ? [
            filterItem(
              workspace,
              "Not set",
              { "data-not-set-filter": "" },
              Boolean(notSet),
              tiles?.not_set.total ?? null,
            ),
          ]
        : []),
    ]),
    filterGroup(
      workspace,
      "National accounts",
      Number(tiles?.national_accounts.total) > 0 || account
        ? [
            filterItem(
              workspace,
              "All locations",
              { "data-account-filter": "any" },
              account === "any",
              tiles?.national_accounts.total ?? null,
            ),
            ...(view.accounts.list ?? [])
              .filter((item) => item.counts.total > 0 || item.id === account)
              .map((item) =>
                filterItem(
                  workspace,
                  item.name,
                  { "data-account-filter": item.id },
                  account === item.id,
                  item.counts.total,
                ),
              ),
          ]
        : [],
    ),
  ];
}

export function renderTableFilters(
  workspace: TableFiltersContext,
  query: ViewQuery,
  payload: VendorFilterList | null,
  readClientCounts: () => ClientFilterCounts | null,
) {
  const { document, dom, fragment, view } = workspace;
  const clients = view.dataset === "clients";
  const active = document.activeElement;
  const focused =
    active && dom.tableFilters.contains(active)
      ? [...dom.tableFilters.querySelectorAll<Element>("button")].indexOf(active)
      : -1;
  const content = fragment(
    clients ? clientFiltersHtml(workspace, query, readClientCounts()) : vendorFiltersHtml(workspace, query, payload),
  );
  if (sameChildren(dom.tableFilters, content)) return;
  dom.tableFilters.replaceChildren(content);
  if (focused >= 0) dom.tableFilters.querySelectorAll("button")[focused]?.focus({ preventScroll: true });
}
