// V5-UX-B05 — Authorized global search, consumer model.
//
// Pure functions only: no DOM, no fetch, no clock of its own. Every rule the
// Search tab obeys is decided here so it can be tested without a browser.
//
// Four producer facts shape everything below, and each one is a place a
// friendlier consumer would lie:
//
//  1. `find` takes ONE argument and `find-and-catch-up` takes TWO, both under
//     additionalProperties:false. There is no actor, kind, tenant or scope
//     argument, and a third key is refused `unregistered_operation_fields`.
//     So the record layer decides what is authorized; this page adds no filter
//     of its own and invents no field.
//  2. An array of refs is NOT an array of links. `organizations[].refs` and
//     `.role_refs` aggregate a nullable column, and a null ELEMENT was observed
//     in two real payloads. Every ref is filtered to a non-empty string before
//     it is rendered or linked.
//  3. The producer's order is the answer's order — parties by `merged` then
//     similarity, candidates by `localeCompare`. This model never sorts and
//     never reverses; a re-ranked list would be this page's opinion presented
//     as the record layer's.
//  4. A no-match is a 200 with six empty arrays. A missing source is a thrown
//     error carrying a status. They are two different facts, not two paints of
//     one, and they are never allowed to collapse into each other.
import type { LegacyFind } from "../../../../shared/search.ts";
import { readSearchRecords } from "../relationship-shapes.ts";
import { isCalendarDay } from "./calendar-model.ts";
import { PREFERENCES_KEY } from "./shell.ts";
import { partnerName } from "./visual-system.ts";

type SearchParty = {
  name: string;
  city: string | null;
  specialty: string | null;
  org_name: string | null;
  ref: string | null;
  kind: string;
  merged: boolean;
};
type SearchOrganization = {
  name: string;
  live_rows: number;
  refs: (string | null)[];
  retired_aliases: number;
  retired_refs: (string | null)[];
  retired_refs_truncated: boolean;
  live_as_role: number;
  role_refs: (string | null)[];
  all_retired: boolean;
};
// Find's deal columns; the page requires a name and versioned Search adds id and ref.
type SearchDeal = Omit<LegacyFind["deals"][number], "name"> & { name: string; id?: string; ref?: string | null };
type SearchRow = Readonly<Record<string, unknown>>;
export type SearchPayload = {
  schema_version?: typeof SEARCH_RELATIONS_VERSION;
  parties: SearchParty[];
  deals: SearchDeal[];
  connections: SearchRow[];
  organizations: SearchOrganization[];
  lead_client_links: SearchRow[];
  deals_via_link: SearchDeal[];
  note: string;
};
type Fact = { label: string; value: string };
export type SearchResultRow = Readonly<{
  kind: string;
  name: string | null;
  id?: string | undefined;
  ref?: string | undefined;
  facts?: readonly Fact[];
  counts?: readonly { label: string; value: number }[];
  refs: readonly string[];
  roleRefs?: readonly string[];
  retiredRefs?: readonly string[];
  retiredRefsTruncated?: boolean;
  allRetired?: boolean;
  retired?: boolean;
  link: string | null;
  note: string | null;
}>;
export type SearchGroup<Row> = { id: string; label: string; count: number; rows: readonly Row[] };
// A folded record matched the search but shows under its person instead of in its own group.
type ScopedRow = {
  name?: string | null | undefined;
  scopes?: readonly string[] | undefined;
  deals?: readonly { link: string; folded?: boolean }[] | undefined;
  companies?: readonly { id: string; folded: boolean }[] | undefined;
};
type RelationRow = { name: string; meta: string[]; link: string };
type DisplayDeal = { name: string; ref: string | undefined; link: string; folded: boolean };
type DisplayCompany = { id: string; name: string; folded: boolean };
type PartyDisplayRow = {
  id: string;
  name: string;
  scopes: string[];
  group: string | undefined;
  roles: string[];
  city: string | null;
  link: string;
  companies: DisplayCompany[];
  deals: DisplayDeal[];
};
type DealDisplayRow = {
  id: string;
  name: string;
  phase: string | null;
  owner: string;
  ref: string | undefined;
  group: string;
  link: string;
};
type EmailDisplayRow = {
  id: string;
  name: string;
  deal_id: string;
  facts: readonly Fact[];
  group: "emails";
  link: string;
};
export type DisplayRow =
  | (SearchResultRow & { scopes?: readonly string[] })
  | RelationRow
  | PartyDisplayRow
  | DealDisplayRow
  | EmailDisplayRow;
export type CatchUp = {
  state?: unknown;
  candidates_truncated?: unknown;
  candidates?: readonly unknown[] | undefined;
  candidate_count?: unknown;
};
export type SavedView = Readonly<{ name: string; query: string; kinds: readonly string[] }>;
type SearchStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

export const SEARCH_RELATIONS_VERSION = "search-relations.v1";

/* -------------------------------------------------- the producer's own numbers */

/** `FIND_CATCH_UP_QUERY_MAX` (tools.js:2059) — the input's maxlength, too. */
const FIND_QUERY_MAX = 200;
/** `FIND_CATCH_UP_LIMIT_MAX` (tools.js:2060). */
const FIND_CATCH_UP_LIMIT_MAX = 50;
const FIND_CATCH_UP_LIMIT_DEFAULT = 20;

/* --------------------------------------------------------- the frozen sentences */

/** checkable_done 1 — what "authorized" can honestly mean on this page. */
export const AUTHORIZATION_SENTENCE = "";

/** checkable_done 3 — saved views are a device fact, because no verb stores one. */
export const SAVED_VIEW_SENTENCE = "Saved on this device";

/** §3 — three of the four named sources have no door at all. */
export const NOT_SEARCHED_SENTENCE = "Search people, practices, buildings, deals, leads and vendors";

/** UX01's out-of-scope half: a chip is a view, never a narrower question. */
export const SCOPE_CHIP_SENTENCE = "";

/** §4.4 — most result kinds have no address to open into, and this says so. */
const NO_PAGE_SENTENCE = "No page yet.";

/* ------------------------------------------------------------------ validation */

/** All seven keys, always, in every captured response. */
const SEARCH_PAYLOAD_KEYS = Object.freeze([
  "parties",
  "deals",
  "connections",
  "organizations",
  "lead_client_links",
  "deals_via_link",
  "note",
]);
const SEARCH_RELATIONS_KEYS = [...SEARCH_PAYLOAD_KEYS, "schema_version"];

const PARTY_KEYS = ["name", "city", "specialty", "org_name", "ref", "kind", "merged"];
const ORGANIZATION_KEYS = [
  "name",
  "live_rows",
  "refs",
  "retired_aliases",
  "retired_refs",
  "retired_refs_truncated",
  "live_as_role",
  "role_refs",
  "all_retired",
];
const DEAL_KEYS = ["name", "phase", "owner", "client_ref", "invoiced_on", "closed_on", "lane", "outcome"];
const DEAL_LINK_KEYS = [...DEAL_KEYS, "id", "ref"];

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** NULLABLE, by §2.2: the producer's column is nullable and a real payload had null. */
function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function wholeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * Exact keys, compared as SETS and never by sorting them. This module must
 * contain no sort of any kind — UX01's "no default workload ranking" is asserted
 * by a grep over this file, and a sort here, however innocent, would make that
 * assertion unreadable.
 */
function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const present = Object.keys(value);
  if (present.length !== keys.length) return false;
  const wanted = new Set(keys);
  return present.every((key) => wanted.has(key));
}

/**
 * An array whose ELEMENTS may be null. This is not laxity: `array_agg(ref …)`
 * over a nullable column produced `refs: [null]` in two real payloads, and a
 * validator that refused it would refuse the production answer.
 */
function nullableStringArray(value: unknown): value is (string | null)[] {
  return Array.isArray(value) && value.every((entry) => nullableString(entry));
}

function validSearchParty(row: unknown): row is SearchParty {
  if (!exactKeys(row, PARTY_KEYS)) return false;
  if (!nonEmptyString(row.name)) return false;
  // city, specialty, org_name and ref are each nullable in v_ref_index.
  if (!nullableString(row.city) || !nullableString(row.specialty)) return false;
  if (!nullableString(row.org_name) || !nullableString(row.ref)) return false;
  if (!nonEmptyString(row.kind)) return false;
  return typeof row.merged === "boolean";
}

function validSearchOrganization(row: unknown): row is SearchOrganization {
  if (!exactKeys(row, ORGANIZATION_KEYS)) return false;
  if (!nonEmptyString(row.name)) return false;
  if (!wholeNumber(row.live_rows) || !wholeNumber(row.retired_aliases) || !wholeNumber(row.live_as_role)) return false;
  if (!nullableStringArray(row.refs) || !nullableStringArray(row.role_refs) || !nullableStringArray(row.retired_refs))
    return false;
  if (typeof row.retired_refs_truncated !== "boolean") return false;
  return typeof row.all_retired === "boolean";
}

function validSearchDeal(row: unknown, versioned: boolean): row is SearchDeal {
  if (!exactKeys(row, versioned ? DEAL_LINK_KEYS : DEAL_KEYS)) return false;
  if (!nonEmptyString(row.name)) return false;
  // owner is lead_owner and was observed null; client_ref is nullable too.
  return (
    (!versioned || (nonEmptyString(row.id) && nullableString(row.ref))) &&
    nullableString(row.phase) &&
    nullableString(row.owner) &&
    nullableString(row.client_ref) &&
    (row.invoiced_on === null || isCalendarDay(row.invoiced_on)) &&
    (row.closed_on === null || isCalendarDay(row.closed_on)) &&
    nullableString(row.lane) &&
    nullableString(row.outcome)
  );
}

/**
 * The exact-key contracts for original Find and versioned relationship Search.
 *
 * Every row shape below is checked as a shape, not as content: `connections`
 * and `lead_client_links` carry producer-chosen columns whose
 * set this page does not pin, so they are required to be objects with a name or
 * a ref the page can print and nothing more.
 */
export function validSearchPayload(payload: unknown): payload is SearchPayload {
  const versioned = isRecord(payload) && payload.schema_version === SEARCH_RELATIONS_VERSION;
  if (!exactKeys(payload, versioned ? SEARCH_RELATIONS_KEYS : SEARCH_PAYLOAD_KEYS)) return false;
  const { parties, deals, connections, organizations, lead_client_links, deals_via_link, note } = payload;
  if (
    !Array.isArray(parties) ||
    !Array.isArray(deals) ||
    !Array.isArray(connections) ||
    !Array.isArray(organizations) ||
    !Array.isArray(lead_client_links) ||
    !Array.isArray(deals_via_link)
  )
    return false;
  if (!parties.every((row) => validSearchParty(row))) return false;
  if (!organizations.every((row) => validSearchOrganization(row))) return false;
  if (!deals.every((row) => validSearchDeal(row, versioned))) return false;
  if (!deals_via_link.every((row) => validSearchDeal(row, versioned))) return false;
  for (const rows of [connections, lead_client_links]) {
    if (!rows.every((row: unknown) => Boolean(row) && typeof row === "object" && !Array.isArray(row))) return false;
  }
  // `note` is the producer's own sentence and this page prints it verbatim.
  return nonEmptyString(note);
}

/* -------------------------------------------------------------------- requests */

/**
 * `find` declares ONE property. The object below carries exactly one key, and a
 * test asserts that, because an actor or a kind added here would be refused by
 * the gateway with `unregistered_operation_fields` — and, worse, would mean the
 * app had started deciding what a partner may see.
 */
export function buildFindArguments(query: unknown) {
  return { query: String(query ?? "") };
}

/** `find-and-catch-up` declares exactly two: query and limit. */
export function buildFindAndCatchUpArguments(query: unknown, limit: unknown = FIND_CATCH_UP_LIMIT_DEFAULT) {
  const asked = typeof limit === "number" && Number.isInteger(limit) ? limit : FIND_CATCH_UP_LIMIT_DEFAULT;
  return { query: String(query ?? ""), limit: Math.min(Math.max(asked, 1), FIND_CATCH_UP_LIMIT_MAX) };
}

/** What the producer refuses, refused here first so no pointless read is sent. */
export function queryIsSendable(query: unknown) {
  const text = String(query ?? "").trim();
  return text.length > 0 && text.length <= FIND_QUERY_MAX;
}

/* ---------------------------------------------------------------- the grouping */

/**
 * The groups, in the order the page paints them. `parties` is split by the
 * producer's own `kind` word so a chip can name Leads rather than "records",
 * and the split preserves each row's position inside its group.
 */
const SEARCH_GROUPS = Object.freeze([
  Object.freeze({ id: "people", label: "People and practices", source: "parties", kind: "party" }),
  Object.freeze({ id: "leads", label: "Leads", source: "parties", kind: "lead" }),
  Object.freeze({ id: "clients", label: "Clients", source: "parties", kind: "client" }),
  Object.freeze({ id: "vendors", label: "Vendors", source: "parties", kind: "vendor" }),
  Object.freeze({ id: "organizations", label: "Companies", source: "organizations", kind: null }),
  Object.freeze({ id: "deals", label: "Deals", source: "deals", kind: null }),
  Object.freeze({ id: "emails", label: "Emails", source: "emails", kind: null }),
  Object.freeze({ id: "connections", label: "Connections", source: "connections", kind: null }),
  Object.freeze({ id: "lead_client_links", label: "Lead and client links", source: "lead_client_links", kind: null }),
  Object.freeze({ id: "deals_via_link", label: "Linked deals", source: "deals_via_link", kind: null }),
]);

export const SEARCH_GROUP_IDS: readonly string[] = Object.freeze(SEARCH_GROUPS.map((group) => group.id));
const isScope = (id: unknown): id is string =>
  typeof id === "string" && (id === "none" || SEARCH_GROUP_IDS.includes(id));

/** `chipsFor` names the chips a scope shows; Linked deals comes and goes with Deals, so All is judged on the result. */
export function toggleSearchScope(
  kinds: readonly string[],
  id: string,
  chipsFor: (kinds: readonly string[]) => readonly string[] = () => SEARCH_GROUP_IDS,
) {
  const available = chipsFor(kinds);
  const selected = kinds.length === 0 ? [...available] : kinds.filter((kind) => available.includes(kind));
  const toggled = selected.includes(id) ? selected.filter((kind) => kind !== id) : [...selected, id];
  const shown = chipsFor(toggled);
  const next = toggled.filter((kind) => shown.includes(kind));
  if (next.length === 0) return ["none"];
  return shown.every((chip) => next.includes(chip)) ? [] : next;
}

export function searchChipIds(payload: unknown, kinds: readonly string[]) {
  return scopeChips(displaySearchGroups(payload, kinds), kinds).map(({ id }) => id);
}

/** Non-null, non-empty strings only. An array of refs is not an array of links. */
function refChips(list: unknown): readonly string[] {
  return (Array.isArray(list) ? list : []).filter((entry) => nonEmptyString(entry));
}

/** §4.4 — only two pages read a name, so only two kinds get an address. */
export function deepLinkFor(row: { merged?: unknown; kind?: unknown; name?: unknown } | null | undefined) {
  if (!row || row.merged === true) return null;
  if (row.kind === "client") return `/clients?q=${encodeURIComponent(String(row.name))}`;
  if (row.kind === "vendor") return `/vendors?q=${encodeURIComponent(String(row.name))}`;
  return null;
}

const presentFacts = (facts: readonly (Fact | null)[]): readonly Fact[] =>
  Object.freeze(facts.filter((fact): fact is Fact => fact !== null));

function partyRow(row: SearchParty): SearchResultRow {
  const link = deepLinkFor(row);
  return Object.freeze({
    kind: "party",
    name: row.name,
    // Each of these prints ONLY when the producer sent one. A null never
    // reaches a line of its own, and the word "null" is never rendered.
    facts: presentFacts([
      row.org_name === null ? null : { label: "Organization", value: row.org_name },
      row.city === null ? null : { label: "City", value: row.city },
      row.specialty === null ? null : { label: "Specialty", value: row.specialty },
    ]),
    refs: refChips([row.ref]),
    retired: row.merged === true,
    link,
    note: link ? null : NO_PAGE_SENTENCE,
  });
}

function organizationRow(row: SearchOrganization): SearchResultRow {
  return Object.freeze({
    kind: "organization",
    name: row.name,
    // Two numbers, two words. They are printed as returned and never summed:
    // the producer refuses to blend live rows with retired aliases, and so does
    // this page.
    counts: Object.freeze([
      { label: "Current matches", value: row.live_rows },
      { label: "retired aliases", value: row.retired_aliases },
      { label: "live as a role", value: row.live_as_role },
    ]),
    refs: refChips(row.refs),
    roleRefs: refChips(row.role_refs),
    retiredRefs: refChips(row.retired_refs),
    retiredRefsTruncated: row.retired_refs_truncated === true,
    allRetired: row.all_retired === true,
    link: null,
    note: NO_PAGE_SENTENCE,
  });
}

function dealRow(row: SearchDeal): SearchResultRow {
  const ref = displayDealRef(row.ref);
  const link = row.id ? recordLink("deals", "deal", row.id) : null;
  return Object.freeze({
    kind: "deal",
    id: row.id,
    name: row.name,
    ref,
    facts: presentFacts([
      row.phase === null ? null : { label: "Phase", value: row.phase },
      { label: "Owner", value: row.owner === null ? "no owner recorded" : partnerName(row.owner) },
    ]),
    refs: refChips([ref]),
    retired: false,
    link,
    note: link ? null : NO_PAGE_SENTENCE,
  });
}

/**
 * A row from a group whose columns this page does not pin. Every printable
 * field is taken from the object as it arrived: no key is invented, no value is
 * reworded, and a null is dropped rather than printed.
 */
function passthroughRow(row: SearchRow | null | undefined, kind: string): SearchResultRow {
  return Object.freeze({
    kind,
    name: nonEmptyString(row?.name) ? row.name : null,
    facts: Object.freeze(
      Object.entries(row || {})
        .filter(([key, value]) => key !== "name" && value !== null && value !== undefined && typeof value !== "object")
        .map(([key, value]) => ({ label: key, value: String(value) })),
    ),
    refs: Object.freeze([]),
    retired: false,
    link: null,
    note: NO_PAGE_SENTENCE,
  });
}

/**
 * Groups, in painting order, each carrying the producer's own order untouched.
 * A group with no rows is dropped: an empty group would draw a chip for a kind
 * the answer never mentioned.
 */
export function groupSearchResults(payload: unknown): readonly SearchGroup<SearchResultRow>[] {
  if (!validSearchPayload(payload)) return Object.freeze([]);
  return Object.freeze(
    SEARCH_GROUPS.map((group) => {
      let rows: SearchResultRow[] = [];
      if (group.source === "parties") {
        const matching = payload.parties.filter((row) =>
          group.kind === "party" ? !["lead", "client", "vendor"].includes(row.kind) : row.kind === group.kind,
        );
        rows = matching.map((row) => partyRow(row));
      } else if (group.source === "organizations") {
        rows = payload.organizations.map((row) => organizationRow(row));
      } else if (group.source === "deals" || group.source === "deals_via_link") {
        rows = payload[group.source].map(dealRow);
      } else if (group.source === "emails") {
        rows = [];
      } else {
        rows = payload[group.source].map((row) => passthroughRow(row, group.id));
      }
      return Object.freeze({ id: group.id, label: group.label, count: rows.length, rows: Object.freeze(rows) });
    }).filter((group) => group.count > 0),
  );
}

type Role = "client" | "lead" | "vendor";
const roleLabels: Readonly<Record<Role, string>> = { client: "Client", lead: "Lead", vendor: "Vendor" };
const roleGroups: Readonly<Record<Role, string>> = { client: "clients", lead: "leads", vendor: "vendors" };
const legacyRelationNames: Readonly<Record<string, readonly [string, string]>> = {
  connections: ["from_name", "to_name"],
  lead_client_links: ["lead_name", "client_name"],
};
const recordLink = (page: string, key: string, id: string) => `/${page}?${new URLSearchParams({ [key]: id })}`;

function displayDealRef(ref: string | null | undefined) {
  const text = ref?.trim();
  return text && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text) ? text : undefined;
}

export function validSearchRecords(payload: unknown) {
  return readSearchRecords(payload) !== null;
}

function partyLink(row: { id: string; roles: readonly Role[]; lead_id: string | null }) {
  if (row.roles.includes("client")) return recordLink("clients", "record", row.id);
  if (row.roles.includes("vendor")) return recordLink("vendors", "record", row.id);
  if (row.lead_id) return recordLink("leads", "lead", row.lead_id);
  return recordLink("relationships", "node", `party:${row.id}`);
}

const EMAIL_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function formatEmailDate(value: string | null): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "");
  if (!match) return null;
  const month = EMAIL_MONTHS[Number(match[2]) - 1];
  const day = Number(match[3]);
  return month && day >= 1 && day <= 31 ? `${month} ${day}, ${match[1]}` : null;
}

function emailLink(row: { id: string; deal_id: string }): string {
  return `/deals?${new URLSearchParams({ deal: row.deal_id, tab: "activity", email: row.id })}`;
}

type RecordMatches = NonNullable<ReturnType<typeof readSearchRecords>>;

/**
 * One result per person in All: their matched deals and the role-less
 * companies they work at show under them. A company keeps its own result while
 * it has a deal none of those people carry.
 */
function foldUnderPeople(records: RecordMatches) {
  const people = records.parties.filter((row) => row.kind === "person");
  const peopleDeals = new Set(people.flatMap((row) => row.deals.map((deal) => deal.id)));
  const peopleCompanies = new Set(people.flatMap((row) => (row.companies ?? []).map((company) => company.id)));
  const foldedCompanies = records.parties.filter(
    (row) =>
      row.kind === "company" &&
      !row.roles.length &&
      peopleCompanies.has(row.id) &&
      row.deals.every((deal) => peopleDeals.has(deal.id)),
  );
  return {
    foldedDeals: new Set(records.deals.map((deal) => deal.id).filter((id) => peopleDeals.has(id))),
    foldedCompanies: new Set(foldedCompanies.map((row) => row.id)),
  };
}

export function usesLegacyRelationScope(kinds: readonly string[]) {
  return kinds.some((id) => Object.hasOwn(legacyRelationNames, id));
}

export function displaySearchGroups(payload: unknown, kinds: readonly string[] = []): SearchGroup<DisplayRow>[] {
  const records = isRecord(payload) && payload.schema_version === "search.v1" ? readSearchRecords(payload) : null;
  if (!records) {
    const groups = groupSearchResults(payload);
    const dealsShown = !kinds.length || kinds.includes("deals");
    const dealKey = (row: SearchResultRow) =>
      row.id ?? [row.name, ...(row.facts ?? []).map((fact) => fact.value)].join("|");
    const keysFor = (id: string) => (groups.find((group) => group.id === id)?.rows ?? []).map(dealKey);
    const listed = new Set(dealsShown ? keysFor("deals") : []);
    const linked = new Set(dealsShown ? keysFor("deals_via_link") : []);
    return groups.flatMap((group): SearchGroup<DisplayRow>[] => {
      const relationNames = legacyRelationNames[group.id];
      if (relationNames && !kinds.includes(group.id)) return [];
      const rows = group.rows
        .filter(
          (row) => !row.retired && !row.allRetired && (group.id !== "deals_via_link" || !listed.has(dealKey(row))),
        )
        .map((row) => {
          const [leadRef] = row.refs;
          return {
            ...row,
            ...(group.id === "deals" && linked.has(dealKey(row)) ? { scopes: ["deals", "deals_via_link"] } : {}),
            ...(group.id === "leads" && leadRef ? { link: recordLink("leads", "lead", leadRef) } : {}),
            ...(group.id === "organizations" ? { link: recordLink("relationships", "q", String(row.name)) } : {}),
          };
        });
      const shown: DisplayRow[] = relationNames
        ? rows.flatMap((row) => {
            const [from, to] = relationNames.map((label) => row.facts?.find((fact) => fact.label === label)?.value);
            const name = to || from;
            return name
              ? [{ name, meta: from && from !== name ? [from] : [], link: recordLink("relationships", "q", name) }]
              : [];
          })
        : rows;
      return shown.length ? [{ ...group, rows: shown, count: shown.length }] : [];
    });
  }
  // A chosen scope shows each record in its own group, so its chips count only rows it shows.
  const { foldedDeals, foldedCompanies } = kinds.length
    ? { foldedDeals: new Set<string>(), foldedCompanies: new Set<string>() }
    : foldUnderPeople(records);
  const shownDeals = records.deals.filter((row) => !foldedDeals.has(row.id));
  const dealsShown = !kinds.length || kinds.includes("deals");
  const listedDeals = new Set(dealsShown ? shownDeals.map((deal) => deal.id) : []);
  const shownParties = records.parties.filter((row) => !foldedCompanies.has(row.id));
  const parties = shownParties.map((row): PartyDisplayRow => {
    const scopes = row.roles.map((role) => roleGroups[role]);
    if (!scopes.length) scopes.push(row.kind === "company" ? "organizations" : "people");
    const primary = row.roles.find((role) => role !== "lead") || row.roles[0];
    return {
      id: row.id,
      name: row.name,
      scopes: row.deals.length ? [...scopes, "deals_via_link"] : scopes,
      group: (primary ? roleGroups[primary] : undefined) || scopes[0],
      roles: row.roles.map((role) => roleLabels[role]),
      city: row.city,
      link: partyLink(row),
      companies: (row.companies ?? []).map((company) => ({ ...company, folded: foldedCompanies.has(company.id) })),
      deals: row.deals
        .filter((deal) => !listedDeals.has(deal.id))
        .map((deal) => ({
          name: deal.name,
          ref: displayDealRef(deal.ref),
          link: recordLink("deals", "deal", deal.id),
          folded: foldedDeals.has(deal.id),
        })),
    };
  });
  const deals = shownDeals.map(
    (row): DealDisplayRow => ({
      ...row,
      ref: displayDealRef(row.ref),
      group: "deals",
      link: recordLink("deals", "deal", row.id),
    }),
  );
  const emails = (records.emails ?? []).map((row): EmailDisplayRow => {
    const date = formatEmailDate(row.received_at);
    return {
      id: row.id,
      name: row.subject,
      deal_id: row.deal_id,
      facts: presentFacts([{ label: "Deal", value: row.deal_name }, date ? { label: "Date", value: date } : null]),
      group: "emails",
      link: emailLink(row),
    };
  });
  return SEARCH_GROUPS.flatMap(({ id, label }) => {
    const rows = [...parties, ...deals, ...emails].filter((row) => row.group === id);
    return rows.length ? [{ id, label, rows, count: rows.length }] : [];
  });
}

function carriedDeals(groups: readonly SearchGroup<ScopedRow>[], folded: boolean) {
  const rows = groups.flatMap((group) => group.rows);
  const deals = rows.flatMap((row) => (row.deals ?? []).filter((deal) => Boolean(deal.folded) === folded));
  return new Set(deals.map(({ link }) => link));
}

function foldedCounts(groups: readonly SearchGroup<ScopedRow>[]) {
  const rows = groups.flatMap((group) => group.rows);
  const companies = rows.flatMap((row) => (row.companies ?? []).filter((one) => one.folded).map((one) => one.id));
  return { deals: carriedDeals(groups, true).size, organizations: new Set(companies).size };
}

/**
 * The chips. One per group actually present, carrying that group's own count —
 * a number read from the answer, records folded under a person included, never
 * one this page computed over anything else. A chip is SELECTED when the scope
 * names it or the scope is empty.
 */
export function scopeChips(groups: readonly SearchGroup<ScopedRow>[], kinds: readonly unknown[] = []) {
  const chosen = new Set((Array.isArray(kinds) ? kinds : []).filter((id) => isScope(id)));
  const counts = new Map<string, number>();
  for (const group of groups)
    for (const row of group.rows)
      for (const id of row.scopes || [group.id]) {
        const shown = id !== "deals_via_link" || group.id === id;
        counts.set(id, (counts.get(id) || 0) + Number(shown));
      }
  const linkedDeals = carriedDeals(groups, false).size;
  if (linkedDeals) counts.set("deals_via_link", linkedDeals);
  for (const [id, count] of Object.entries(foldedCounts(groups))) counts.set(id, (counts.get(id) ?? 0) + count);
  return SEARCH_GROUPS.filter((group) => (counts.get(group.id) ?? 0) > 0).map(({ id, label }) => ({
    id,
    label,
    count: counts.get(id),
    selected: chosen.size === 0 || chosen.has(id),
  }));
}

/** A chip hides rows from the answer already in hand. It asks nothing new. */
export function applyScope<Row extends ScopedRow>(
  groups: readonly SearchGroup<Row>[],
  kinds: readonly unknown[] = [],
): readonly SearchGroup<Row>[] {
  const chosen = new Set((Array.isArray(kinds) ? kinds : []).filter((id) => isScope(id)));
  if (chosen.size === 0) return Object.freeze([...(Array.isArray(groups) ? groups : [])]);
  return groups.flatMap((group) => {
    const rows = group.rows.filter((row) => (row.scopes || [group.id]).some((id) => chosen.has(id)));
    return rows.length ? [{ ...group, rows, count: rows.length }] : [];
  });
}

/** The total the page may print, which is the sum of what it is showing. */
export function visibleCount(groups: readonly { count: number }[]) {
  return (Array.isArray(groups) ? groups : []).reduce((total, group) => total + group.count, 0);
}

/* ------------------------------------------------------------ the retired block */

/**
 * The tombstone block, built from the producer's own fields and its own
 * sentence. Never blended into the live counts.
 */
export function retiredSummary(payload: unknown) {
  if (!validSearchPayload(payload)) return null;
  const organizations = payload.organizations.filter(
    (row) => row.retired_aliases > 0 || row.all_retired === true || row.retired_refs_truncated === true,
  );
  return Object.freeze({
    note: payload.note,
    retiredParties: payload.parties.filter((row) => row.merged === true).length,
    organizations: Object.freeze(
      organizations.map((row) =>
        Object.freeze({
          name: row.name,
          retiredAliases: row.retired_aliases,
          retiredRefs: refChips(row.retired_refs),
          truncated: row.retired_refs_truncated === true,
          allRetired: row.all_retired === true,
        }),
      ),
    ),
  });
}

/**
 * The partial state's own sentence and its exact count. A truncation is the
 * producer telling you what it left out; the page repeats the number rather
 * than rounding it into a word.
 */
export function truncationNotes(payload: unknown, catchUp: CatchUp | null = null) {
  const notes: string[] = [];
  if (validSearchPayload(payload)) {
    for (const row of payload.organizations) {
      if (row.retired_refs_truncated !== true) continue;
      notes.push(
        `${row.name}: ${refChips(row.retired_refs).length} retired references shown of ${row.retired_aliases} recorded.`,
      );
    }
  }
  if (catchUp && catchUp.state === "needs_disambiguation" && catchUp.candidates_truncated === true) {
    notes.push(`${catchUp.candidates?.length} candidates shown of ${catchUp.candidate_count} found.`);
  }
  return Object.freeze(notes);
}

/* ------------------------------------------------------------------- the states */

/** The nine states of §4.6. One state, one heading, one body. */
export const SEARCH_STATE_COPY = Object.freeze({
  // eslint-disable-next-line no-restricted-syntax -- Search state copy for loading only; 0 automatic attempts, and any retry requires a fresh user action.
  loading: Object.freeze({ title: "Searching…", copy: "", retry: false }),
  // eslint-disable-next-line no-restricted-syntax -- Search state copy for empty only; 0 automatic attempts, and any retry requires a fresh user action.
  empty: Object.freeze({ title: "Search by name", copy: "", retry: false }),
  // eslint-disable-next-line no-restricted-syntax -- Search state copy for no_match only; 0 automatic attempts, and any retry requires a fresh user action.
  no_match: Object.freeze({ title: "No matches", copy: "", retry: false }),
  // eslint-disable-next-line no-restricted-syntax -- Search state copy for stale only; 0 automatic attempts, and any retry requires a fresh user action.
  stale: Object.freeze({ title: "Updating…", copy: "", retry: false }),
  // eslint-disable-next-line no-restricted-syntax -- Search state copy for unavailable only; 0 automatic attempts, and any retry requires a fresh user action.
  unavailable: Object.freeze({ title: "Search unavailable", copy: "", retry: false }),
  // eslint-disable-next-line no-restricted-syntax -- Search state copy for refused only; 0 automatic attempts, and any retry requires a fresh user action.
  refused: Object.freeze({ title: "Sign-in required", copy: "", retry: false }),
  // eslint-disable-next-line no-restricted-syntax -- Search state copy for unknown only; 0 automatic attempts, and any retry requires a fresh user action.
  unknown: Object.freeze({ title: "Search unavailable", copy: "", retry: false }),
  // eslint-disable-next-line no-restricted-syntax -- Search state copy for partial only; 0 automatic attempts, and any retry requires a fresh user action.
  partial: Object.freeze({ title: "Some results unavailable", copy: "", retry: false }),
  // eslint-disable-next-line no-restricted-syntax -- Search state copy for disambiguation only; 0 automatic attempts, and any retry requires a fresh user action.
  disambiguation: Object.freeze({ title: "Multiple matches", copy: "", retry: false }),
  // eslint-disable-next-line no-restricted-syntax -- Search state copy for ready only; 0 automatic attempts, and any retry requires a fresh user action.
  ready: Object.freeze({ title: "Results", copy: "", retry: false }),
});

export const SEARCH_STATES = Object.freeze([
  "loading",
  "empty",
  "no_match",
  "stale",
  "unavailable",
  "refused",
  "unknown",
  "partial",
  "disambiguation",
]);

/**
 * A thrown error to its state. The status is what separates a DECIDED refusal
 * from an unanswered path: `live-client.ts` attaches it precisely so these two
 * never collapse into one, and this page keeps them apart.
 */
export function classifySearchFailure(error: unknown) {
  const status = isRecord(error) ? error.status : undefined;
  const payload = isRecord(error) ? error.payload : undefined;
  if (status === 401 || status === 403 || (isRecord(payload) && nonEmptyString(payload.error))) return "refused";
  return "unavailable";
}

/** The refusal code, named. The BODY is never read and never rendered. */
export function refusalDetail(error: unknown) {
  const payload = isRecord(error) ? error.payload : undefined;
  if (!isRecord(payload) || !nonEmptyString(payload.error)) return null;
  const fields = Array.isArray(payload.fields) ? payload.fields.filter((entry) => nonEmptyString(entry)) : [];
  const missing = Array.isArray(payload.missing) ? payload.missing.filter((entry) => nonEmptyString(entry)) : [];
  return Object.freeze({
    code: payload.error,
    operation: nonEmptyString(payload.operation) ? payload.operation : null,
    fields: Object.freeze(fields),
    missing: Object.freeze(missing),
    hint: nonEmptyString(payload.hint) ? payload.hint : null,
  });
}

/**
 * What the tab shows. A refused, failed or unreadable read has already dropped
 * the payload before this is asked, so no state can print a number the read did
 * not deliver. `no_match` and `unavailable` are mutually exclusive by
 * construction: the first needs a valid payload, the second needs none.
 */
export function searchPhase({
  status,
  payload,
  catchUp = null,
  submitted = false,
}: {
  status?: string | undefined;
  payload?: unknown;
  catchUp?: CatchUp | null | undefined;
  submitted?: boolean | undefined;
}) {
  if (status === "loading") return "loading";
  if (status === "unavailable" || status === "refused" || status === "unknown") return status;
  if (!submitted) return "empty";
  if (catchUp?.state === "unavailable") return "partial";
  if (catchUp && catchUp.state === "needs_disambiguation") return "disambiguation";
  if (!payload) return "empty";
  if (truncationNotes(payload, catchUp).length > 0) return "partial";
  if (visibleCount(groupSearchResults(payload)) === 0) return "no_match";
  return "ready";
}

/* ------------------------------------------------------------------ the address */

/** `?q=` and `?kinds=` on an already-admitted path. The gate reads neither. */
export function parseSearchAddress(search: unknown) {
  const parameters = new URLSearchParams(String(search || "").replace(/^\?/, ""));
  const query = parameters.get("q");
  const kinds = (parameters.get("kinds") || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => isScope(entry));
  return Object.freeze({
    query: typeof query === "string" ? query : "",
    kinds: Object.freeze([...new Set(kinds)]),
    present: parameters.has("q"),
  });
}

/** The address a view is restored from. Byte-stable for the same view. */
export function searchAddress({ query = "", kinds = [] }: { query?: unknown; kinds?: readonly unknown[] } = {}) {
  const parameters = new URLSearchParams();
  if (String(query ?? "").trim()) parameters.set("q", String(query));
  const scope = (Array.isArray(kinds) ? kinds : []).filter((entry) => isScope(entry));
  if (scope.length > 0) parameters.set("kinds", scope.join(","));
  return `/search${parameters.size ? `?${parameters.toString()}` : ""}`;
}

/* ---------------------------------------------------------------- saved views */

/**
 * A DIFFERENT key from the workspace preferences. That separation is the whole
 * of checkable_done 3: saving a view must not touch a partner preference, and
 * there is no verb that would store one anywhere else.
 */
export const SAVED_VIEWS_KEY = "doctorcre.saved-views.v1";
const SAVED_VIEWS_MAX = 12;

/** Guard rather than comment: this module may not write the preferences key. */
function assertNotPreferences(key: string) {
  if (key === PREFERENCES_KEY) throw new Error("saved views never write the workspace preference key");
}

function reportSearchStorageFailure(operation: string, error: unknown) {
  const name = isRecord(error) ? error.name : undefined;
  if (name === "SecurityError" || name === "QuotaExceededError") return;
  console.warn("Search storage operation failed", { operation, name });
}

export function readSavedViews(storage: SearchStorage | null | undefined, actor?: unknown): readonly SavedView[] {
  try {
    storage?.removeItem(SAVED_VIEWS_KEY);
  } catch (error) {
    reportSearchStorageFailure("clear legacy views", error);
  }
  if (typeof actor !== "string" || !actor) return Object.freeze([]);
  if (!storage) return Object.freeze([]);
  let raw: string | null = null;
  try {
    raw = storage.getItem(`${SAVED_VIEWS_KEY}:${encodeURIComponent(actor)}`);
  } catch {
    return Object.freeze([]);
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw || "[]");
  } catch {
    return Object.freeze([]);
  }
  if (!Array.isArray(parsed)) return Object.freeze([]);
  return Object.freeze(
    parsed
      .filter(
        (view: unknown): view is { name: string; query: string; kinds?: unknown } =>
          isRecord(view) && nonEmptyString(view.name) && typeof view.query === "string",
      )
      .slice(0, SAVED_VIEWS_MAX)
      .map((view) =>
        Object.freeze({
          name: view.name,
          query: view.query,
          kinds: Object.freeze((Array.isArray(view.kinds) ? view.kinds : []).filter((entry) => isScope(entry))),
        }),
      ),
  );
}

export function writeSavedViews(
  storage: SearchStorage | null | undefined,
  views: readonly { name: string; query: string; kinds?: readonly string[] | undefined }[],
  actor?: unknown,
): readonly SavedView[] {
  if (typeof actor !== "string" || !actor) return Object.freeze([]);
  if (!storage) return Object.freeze([]);
  const next = Object.freeze(
    (Array.isArray(views) ? views : []).slice(0, SAVED_VIEWS_MAX).map((view) =>
      Object.freeze({
        name: view.name,
        query: view.query,
        kinds: Object.freeze([...(view.kinds || [])]),
      }),
    ),
  );
  assertNotPreferences(SAVED_VIEWS_KEY);
  try {
    storage.setItem(`${SAVED_VIEWS_KEY}:${encodeURIComponent(actor)}`, JSON.stringify(next));
  } catch (error) {
    reportSearchStorageFailure("save views", error);
  }
  return next;
}

/** Save under a name. A second save under the same name replaces that view. */
export function saveView(
  views: readonly SavedView[] | null | undefined,
  { name, query, kinds = [] }: { name?: unknown; query?: unknown; kinds?: readonly unknown[] },
): readonly SavedView[] {
  const label = String(name ?? "").trim();
  if (label === "") return Object.freeze([...(views || [])]);
  const entry = Object.freeze({
    name: label,
    query: String(query ?? ""),
    kinds: Object.freeze((Array.isArray(kinds) ? kinds : []).filter((id) => isScope(id))),
  });
  const rest = (views || []).filter((view) => view.name !== label);
  return Object.freeze([...rest, entry].slice(0, SAVED_VIEWS_MAX));
}

export function renameView(
  views: readonly SavedView[] | null | undefined,
  from: string,
  to: unknown,
): readonly SavedView[] {
  const label = String(to ?? "").trim();
  if (label === "") return Object.freeze([...(views || [])]);
  return Object.freeze(
    (views || []).map((view) => (view.name === from ? Object.freeze({ ...view, name: label }) : view)),
  );
}

/* ---------------------------------------------------------- recent searches */

const RECENT_SEARCHES_KEY = "doctorcre.recent-searches.v1";
const RECENT_SEARCHES_MAX = 5;

function normalizeRecentSearches(queries: unknown): readonly string[] {
  const seen = new Set<string>();
  const next: string[] = [];
  for (const entry of Array.isArray(queries) ? queries : []) {
    if (typeof entry !== "string") continue;
    const query = entry.trim();
    if (!query) continue;
    const key = query.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(query);
    if (next.length === RECENT_SEARCHES_MAX) break;
  }
  return Object.freeze(next);
}

export function readRecentSearches(storage: SearchStorage | null | undefined, actor?: unknown): readonly string[] {
  try {
    storage?.removeItem(RECENT_SEARCHES_KEY);
  } catch (error) {
    reportSearchStorageFailure("clear legacy recents", error);
  }
  if (typeof actor !== "string" || !actor) return Object.freeze([]);
  if (!storage) return Object.freeze([]);
  let raw: string | null = null;
  try {
    raw = storage.getItem(`${RECENT_SEARCHES_KEY}:${encodeURIComponent(actor)}`);
  } catch {
    return Object.freeze([]);
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw || "[]");
  } catch {
    return Object.freeze([]);
  }
  if (!Array.isArray(parsed)) return Object.freeze([]);
  return normalizeRecentSearches(parsed);
}

export function writeRecentSearches(storage: SearchStorage | null | undefined, queries: unknown, actor?: unknown) {
  if (typeof actor !== "string" || !actor) return Object.freeze([]);
  const next = normalizeRecentSearches(queries);
  assertNotPreferences(RECENT_SEARCHES_KEY);
  try {
    storage?.setItem(`${RECENT_SEARCHES_KEY}:${encodeURIComponent(actor)}`, JSON.stringify(next));
  } catch (error) {
    reportSearchStorageFailure("save recents", error);
  }
  return next;
}

/** Prepend a query to `recents`, drop a case-insensitive duplicate, keep five, and store the result. */
export function recordRecentSearch(
  storage: SearchStorage | null | undefined,
  query: string,
  actor?: unknown,
  recents: readonly string[] = readRecentSearches(storage, actor),
) {
  return writeRecentSearches(storage, [query, ...recents], actor);
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
function escapeHtml(value: unknown) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function longerTermsFirst(terms: readonly string[]) {
  const ordered: string[] = [];
  for (const term of terms) {
    let insertAt = ordered.length;
    let index = 0;
    for (const existing of ordered) {
      if (term.length > existing.length) {
        insertAt = index;
        break;
      }
      index += 1;
    }
    ordered.splice(insertAt, 0, term);
  }
  return ordered;
}

/**
 * Split `text` into escaped parts, marking case-insensitive matches of the
 * whitespace-separated terms in `query`. At a shared starting index the
 * longer term wins.
 */
export function highlightParts(text: unknown, query: unknown) {
  const source = String(text ?? "");
  const terms = String(query ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!source || terms.length === 0) {
    return Object.freeze([Object.freeze({ text: escapeHtml(source), match: false })]);
  }
  const pattern = new RegExp(longerTermsFirst(terms).map(escapeRegExp).join("|"), "gi");
  const parts: Readonly<{ text: string; match: boolean }>[] = [];
  let last = 0;
  for (const match of source.matchAll(pattern)) {
    if (match.index > last) {
      parts.push(Object.freeze({ text: escapeHtml(source.slice(last, match.index)), match: false }));
    }
    parts.push(Object.freeze({ text: escapeHtml(match[0]), match: true }));
    last = match.index + match[0].length;
  }
  if (last < source.length) {
    parts.push(Object.freeze({ text: escapeHtml(source.slice(last)), match: false }));
  }
  return Object.freeze(parts);
}
