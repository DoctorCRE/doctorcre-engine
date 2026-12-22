import { CLIENT_CHECK_IN_PARAM, type ClientCheckIn } from "../../../../shared/directory.ts";
import { bindCardQuickMenu, dismissCardQuickMenu } from "../card-quick-menu.ts";
import type { CardSectionProps, mountClientDeals as MountClientDeals } from "../client-deals.tsx";
import type { Saved, VendorDoors } from "../deal-vendor-menu.tsx";
import { openDoc } from "../doc-companion.ts";
import { type Child, dom as createDom, revealHorizontalChild, sameChildren } from "../dom.ts";
import { createReopenLastRecord } from "../keyboard-shortcuts.ts";
import { mountLiveRefresh as subscribeLive } from "../live-channel.ts";
import type {
  mountPartyEditor as MountPartyEditor,
  vendorOutreachAction as VendorOutreachAction,
  vendorOutreachSession as VendorOutreachSession,
} from "../party-editor.ts";
import { isEmailActivity, recentDay, vendorEmailThread } from "../plain-activity.ts";
import { icon } from "../primitives/index.ts";
import { quickAddParty } from "../quick-add.ts";
import { linkedRecordNodes } from "../record-links.ts";
import { type RelationshipKey, relationshipMark } from "../relationship-shapes.ts";
import type { mountSinceLastVisit as MountSinceLastVisit } from "../since-last-visit.tsx";
import { mountPartyStep } from "../step-repeat.ts";
import type { RelationshipChoice, VendorRole } from "../vendor-relationship.ts";
import type { openWorkflowTodo as OpenWorkflowTodo } from "../workflow-todo.tsx";
import {
  type AutoRefreshOptions,
  fetchRead,
  mountAutoRefresh,
  mountLiveRefresh,
  updatedLabel,
} from "./auto-refresh.ts";
import { markPageEntryLoaded, resolveDealroomBoot } from "./boot-mode.ts";
import { BUSINESS_TIME_ZONE, businessDay } from "./business-date.ts";
import { daysBetween } from "./calendar-model.ts";
import { compareInstants } from "./change-receipts.ts";
import { pageDocContext, selectDocRecord, setDocFilters } from "./doc-context.ts";
import type { FixtureClient } from "./fixture-client.ts";
import type { LiveClient } from "./live-client.ts";
import { privateSession, sessionFetch } from "./private-session.ts";
import { createPageBudget } from "./read-budget.ts";
import {
  type ActivityRow,
  type ActivityStateResult,
  activityCopy,
  activityRequest,
  activityState,
  type ClientActivityRow,
  vendorActivity,
} from "./record-activity-model.ts";
import { relationshipMapHref } from "./routes.ts";
import { createSharedNote, type SharedNote, sharedNoteForm, sharedNotesOn } from "./shared-notes.ts";
import { mountNotificationBadge } from "./shell.ts";
import { pageScroller, TOUCH_LAYOUT } from "./touch-layout.ts";
import { mountLocalTicker } from "./visibility-poll.ts";
import { formatCalendarDate, phoneLabel, withoutRecordCodes } from "./visual-system.ts";
import {
  acceptsResponse,
  accountCountsUrl,
  accountsFrom,
  type BusinessState,
  CLIENT_STAGE_WORDS,
  CLIENT_TILE_LABEL,
  type ClientTileCard,
  cachedPayload,
  chosenRelationships,
  clientCheckInSort,
  clientNoteText,
  clientTile,
  clientTiles,
  contactEmailHref,
  contactPhoneLinks,
  createBusinessState,
  crossRoleLink,
  DATASET_LABEL,
  DATASET_ROUTE,
  DATASET_SINGULAR,
  type DirectoryDataset,
  datasetForPath,
  defaultQuery,
  defaultSort,
  echoesQuery,
  emptyCopy,
  expireSession,
  filterChips,
  freshnessSignature,
  groupRows,
  hasActiveFilters,
  holdsWholeList,
  isPracticeTile,
  isSessionExpiry,
  listPhase,
  listRequestUrl,
  MAX_QUERY_LENGTH,
  ownerPresentation,
  parseViewState,
  practiceTileAnswer,
  practiceTileTypes,
  RELATIONSHIP_LEVELS,
  RELATIONSHIP_WORDS,
  recordedCode,
  recordedValue,
  recordRequestUrl,
  recordSections,
  refusalCopy,
  relationshipCounts,
  rememberPayload,
  restoreSession,
  sameQuery,
  scrollIntent,
  searchBoxValue,
  shortNote,
  showsTiles,
  showsVendorTiles,
  splitClientTiles,
  tilesFrom,
  tilesRequestUrls,
  toggledRelationship,
  type VendorConversationEntry,
  type ViewQuery,
  type ViewState,
  validListPayload,
  validRecordPayload,
  vendorConversationContains,
  vendorNote,
  vendorRelationship,
  vendorsInSeveralCategories,
  vendorTileMix,
  vendorTiles,
  viewHref,
} from "./workspace-business-model.ts";

// Clients and Vendors: the browser half of the Journey 1 business read.
//
// THE URL IS THE VIEW'S MEMORY. Search text, every filter, the sort, the page
// and the open record all live in the address, so Back restores a place instead
// of reloading a default, and opening a record never costs the reader the list
// they were reading. Scroll rides in the history entry beside it.
//
// A LATE ANSWER NEVER PAINTS. Every read carries a sequence number, and the
// server's echoed query has to be the query that was asked; a response failing
// either test is dropped rather than allowed to repaint someone else's filter
// over the one on screen.
//
// A SIGN-OUT ERASES EVERYTHING THIS VIEW HOLDS. One 401 clears the list, the
// open record, the remembered answers Back would repaint and both in-flight
// generations (see expireSession). Ordinary trouble — unreachable, offline, a
// refused filter — deliberately does none of that.
//
// The server supplies the matching set. The whole vendor table also applies
// its relationship and market filters locally.

type Market = { id: string; name: string; count: number };
type ContactPerson = {
  company?: { name: string } | null;
  contact: { id: string; name: string; email?: string | null; phone?: string | null; cell?: string | null };
  office?: {
    street_address: string;
    city: string;
    state: string;
    source: string;
    observed_at: string;
    expires_on?: string | null;
  } | null;
};
type Introduction = {
  id: string;
  kind: string;
  from_name: string;
  to_name: string;
  note?: string | null;
  occurred_at?: string | null;
};
type RelationshipStats = {
  last_contacted_at?: string | null;
  recent_entries?: VendorConversationEntry[];
  introductions?: Introduction[];
  deals_referred?: number | null;
  deals_worked?: number | null;
  win_rate?: number | null;
  won?: number;
  lost?: number;
  last_contact_note?: string | null;
};
// Display-only dates the knowledge read reports for a term.
type TermDates = Partial<Record<"effective_on" | "last_checked_on" | "expires_on", string | null>>;
type LoanTerm = TermDates & {
  item_id: string;
  version: string | number;
  title: string;
  unit?: string | null;
  amount?: number | string | null;
  upper_amount?: number | string | null;
  sources: { locator?: string | null; document_id?: string | null; observed_on?: string | null }[];
};
type LoanProgramDetails = {
  deals_chosen: number;
  deals_closed: number;
  programs?: { loan_program: string; terms: LoanTerm[] }[];
};
type ClientNeed = {
  deal_name: string;
  client_name?: string | null;
  description: string;
  applicability: string;
  source_ref: string;
  source_revision: string;
};
/** A list row as the directory contract sends it. */
type DirectoryRow = Record<string, unknown> &
  Partial<ClientCheckIn> & {
    id: string;
    name: string;
    vertical?: string | null;
    updated_at?: string | null;
    city?: string | null;
    state?: string | null;
    recorded_category?: unknown;
    recorded_category_label?: unknown;
    recorded_status_label?: string | null;
    active_deals?: { id: string; name: string }[] | null;
    territory?: unknown;
    markets?: { id: string }[] | null;
    quiet?: boolean;
    quiet_days?: number | null;
    relationship?: RelationshipStats | null;
    client_tile_group?: string | null;
    is_national_account?: boolean;
  };
/** An opened record as the directory contract sends it. */
type DirectoryRecord = DirectoryRow & {
  party_id?: string | null;
  party_kind?: string | null;
  people?: ContactPerson[];
  email?: string | null;
  ref?: string | null;
  notes?: unknown;
  record_links?: unknown;
  offers?: string | null;
  loan_programs?: string[] | null;
  loan_program_details?: LoanProgramDetails | null;
  client_needs?: ClientNeed[] | null;
  also_vendor?: boolean | undefined;
  also_client?: boolean | undefined;
};
type ValidatedList = typeof validListPayload extends (payload: unknown, dataset: never) => payload is infer T
  ? T
  : never;
type ListPayload = Record<string, unknown> & {
  page: number;
  page_size: number;
  page_count: number;
  total: number;
  out_of_range: boolean;
  rows: DirectoryRow[];
  source: ValidatedList["source"];
  facets?: Record<string, unknown>;
};
type RecordPayload = { viewer: string; record: DirectoryRecord; source: { observed_at: string } };
type TileCounts = NonNullable<ReturnType<typeof tilesFrom>>;
type VendorSummary = Extract<TileCounts, { categories: unknown }>;
type VendorCounts = VendorSummary["all"] & { markets?: Market[]; elsewhere?: number; no_territory?: number };
type ClientCounts = Exclude<TileCounts, VendorSummary>;
type VendorTile = ReturnType<typeof vendorTiles>[number];
type DocTicket = ReturnType<NonNullable<typeof pageDocContext>["begin"]>;
type VendorThread = ReturnType<typeof vendorEmailThread>;
type PanelState = { id: string; open: string[]; focus?: { disclosure: string | undefined } | null; scroll?: number };
type DirectoryView = Omit<BusinessState, "list" | "record"> & {
  list: Omit<BusinessState["list"], "payload"> & { payload: ListPayload | null; docTicket?: DocTicket | undefined };
  record: Omit<BusinessState["record"], "payload"> & {
    payload: RecordPayload | null;
    emailThread?: VendorThread | undefined;
  };
  freshnessKey: string | null;
  returnFocusId: string | null;
  activity: { id: string | null; sequence: number; result: ActivityStateResult | null };
  sessionGeneration: number;
  tiles: {
    sequence: number;
    key: string | null;
    status: string;
    payload: TileCounts | null;
    pending?: Promise<void>;
    base?: ListPayload | null;
    refusal?: string | null;
    at?: string;
  };
  accounts: { sequence: number; key: string | null; status?: string; list: ReturnType<typeof accountsFrom> };
  panelState: PanelState | null;
  role: { id: string | null; value: VendorRole | null };
  saveNotice: { id: string | null; text: string };
  recordView?: ViewState["recordView"] | undefined;
  email?: string | null | undefined;
  filedEmail?: string | null | undefined;
  lastRecordId?: string;
  loadingMore?: object | null;
  failedPage?: number | null;
  refreshFailed: boolean;
  loadedRows?: DirectoryRow[];
  loadedPageCount?: number;
};
type PartyEditor = ReturnType<typeof MountPartyEditor>;
type CardHandle = ReturnType<typeof MountClientDeals>;
// A card validates its own read as it draws, so the page passes each answer through untyped.
type CardMount = { mount(host: HTMLElement, props: CardSectionProps<unknown>): CardHandle }["mount"];
type CardKind = {
  className: string;
  read(id: string): string;
  answer(body: unknown): unknown;
  mount(): Promise<CardMount>;
  failed: string;
  doors?: () => VendorDoors | null;
};
type OpenCardSection = {
  key: string;
  subject: CardSectionProps<unknown>["subject"];
  host: HTMLElement;
  stage: HTMLElement;
  handle: CardHandle | null;
};
type PrefetchedDeals = {
  id: string;
  sequence: number;
  count: number | null;
  settled: boolean;
  consumed: boolean;
  error: unknown;
  promise: Promise<unknown> | null;
};
type WorkflowPorts = Parameters<typeof OpenWorkflowTodo>[1]["ports"];
type WorkflowDetail = Awaited<ReturnType<Parameters<typeof OpenWorkflowTodo>[1]["read"]>>;
/** Narrowed fixture client shape required by the directory workspace and workflow drawer. */
type FixtureDirectoryClient = FixtureClient &
  WorkflowPorts & {
    getFixtureClientDeals(client: string): Promise<unknown>;
    getFixtureLoanPrograms(vendor: string): Promise<LoanProgramDetails | null>;
    findAndCatchUp(args?: Record<string, unknown>): Promise<unknown>;
    updatesCount(): Promise<{ unread_count?: number | null } | null>;
  };
type DirectoryClient = LiveClient | FixtureDirectoryClient;
type Notice = { kind: string; title: string; copy: string; retry?: boolean };

const { el, fragment } = createDom(document);
const { svg } = createDom(document);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EXPIRY_TICK_MS = 5_000;
const SEARCH_DEBOUNCE_MS = 350;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const errorFacts = (error: unknown) => (isRecord(error) ? error : {});
const RELATIONSHIP_KEYS: readonly string[] = [
  "core",
  "established",
  "building",
  "prospective",
  "not_rated",
  "parked",
  "avoid",
] satisfies RelationshipKey[];
const isRelationshipKey = (key: string): key is RelationshipKey => RELATIONSHIP_KEYS.includes(key);
const isRuling = (value: string | undefined): value is "parked" | "avoid" => value === "parked" || value === "avoid";
// The elements that take focus here, HTML or SVG, both carry a dataset.
const datasetOf = (node: Element) => (node as HTMLElement).dataset;
const isLevel = (value: number): value is 0 | 1 | 2 | 3 => value === 0 || value === 1 || value === 2 || value === 3;

function required<E extends Element>(selector: string): E {
  const node = document.querySelector<E>(selector);
  if (!node) throw new TypeError(`Missing ${selector}`);
  return node;
}
function present<T>(node: T | null | undefined, name: string): T {
  if (node == null) throw new TypeError(`Missing ${name}`);
  return node;
}

const dom = {
  resultsTitle: document.querySelector<HTMLElement>("#resultsTitle"),
  tabs: required<HTMLElement>("#directoryTabs"),
  paneToggle: required<HTMLButtonElement>("#recordPaneToggle"),
  addRecord: required<HTMLButtonElement>("#addRecord"),
  observedAt: required<HTMLElement>("#observedAt"),
  form: document.querySelector<HTMLFormElement>("#filterForm"),
  search: document.querySelector<HTMLInputElement>("#searchInput"),
  scopeSwitch: document.querySelector<HTMLElement>("#scopeSwitch"),
  filterButton: required<HTMLElement>("#filterButton"),
  filterMenu: required<HTMLElement>("#filterMenu"),
  tableFilters: required<HTMLElement>("#tableFilters"),
  territories: document.querySelector<HTMLElement>("#vendorTerritories"),
  territoryPicker: required<HTMLElement>("#vendorTerritoryPicker"),
  territoryList: required<HTMLElement>("#vendorTerritoryList"),
  chips: required<HTMLElement>("#chipBar"),
  groupBy: document.querySelector<HTMLElement>("#groupBy"),
  notices: document.querySelector<HTMLElement>("#noticeRegion"),
  summary: required<HTMLElement>("#resultSummary"),
  listRegion: required<HTMLElement>("#listRegion"),
  vendorTiles: required<HTMLElement>("#vendorTiles"),
  vendorScope: required<HTMLElement>("#vendorScope"),
  renewals: required<HTMLElement>("#clientRenewals"),
  anniversaries: required<HTMLElement>("#clientAnniversaries"),
  list: document.querySelector<HTMLElement>("#recordList"),
  panel: document.querySelector<HTMLElement>("#recordPanel"),
  sheet: required<HTMLDialogElement>("#recordSheet"),
  panelOpen: required<HTMLAnchorElement>("#recordOpen"),
  panelScroll: required<HTMLElement>("#recordScroll"),
  panelTitle: document.querySelector<HTMLElement>("#recordTitle"),
  panelMeta: document.querySelector<HTMLElement>("#recordMeta"),
  panelRelationship: required<HTMLElement>("#recordRelationship"),
  panelActions: document.querySelector<HTMLElement>("#recordActions"),
  panelMore: document.querySelector<HTMLElement>("#recordMore"),
  panelStatus: document.querySelector<HTMLElement>("#recordStatus"),
  panelSinceLastVisit: document.querySelector<HTMLElement>("#recordSinceLastVisit"),
  panelBody: required<HTMLElement>("#recordBody"),
  panelDoc: required<HTMLElement>("#recordDoc"),
  panelFooter: required<HTMLElement>("#recordFooter"),
  panelClose: required<HTMLElement>("#recordClose"),
};
const listNode = () => present(dom.list, "#recordList");
const panelNode = () => present(dom.panel, "#recordPanel");

// A phone opens the record as a bottom sheet over the list; wider screens dock it beside the table.
const phoneWidth = window.matchMedia(TOUCH_LAYOUT);
phoneWidth.addEventListener("change", () => applyPanelModality());

let reopenLastRecord: ReturnType<typeof createReopenLastRecord<{ id: string; returnFocusId: string | null }>> | null =
  null;
let pageOriginHref: string | null = null;
let lastHistoryIndex = window.navigation?.currentEntry?.index ?? null;
function showDirectoryView(name: string) {
  document.body.dataset.directoryView = name;
  if (name === "meetings") renderVendorTerritories();
  renderTabs();
}

const scopeButtons = dom.scopeSwitch ? [...dom.scopeSwitch.querySelectorAll<HTMLElement>("[data-owner]")] : [];
const groupButtons = dom.groupBy ? [...dom.groupBy.querySelectorAll<HTMLElement>("[data-group]")] : [];

// One place holds what this view believes. Every renderer reads it, and the
// session-state transitions live in the model so they can be tested without a
// browser.
const business = createBusinessState();
const view: DirectoryView = Object.assign(business, {
  // The model's state leaves payloads open; this view validates each before it lands.
  list: { ...business.list, payload: null },
  record: { ...business.record, payload: null },
  freshnessKey: null,
  returnFocusId: null,
  // V5-UX-B04: the open record's recent activity, verified against its ref (see
  // js/record-activity-model.ts). Its own sequence, so a slow answer for a record
  // that has since been closed or replaced never paints.
  activity: { id: null, sequence: 0, result: null },
  sessionGeneration: 0,
  // The counts behind the tabs and Filter: a vendor summary, or the client practice types.
  tiles: { sequence: 0, key: null, status: "idle", payload: null },
  // The national accounts with their locations counted for one owner chip.
  accounts: { sequence: 0, key: null, status: "idle", list: null },
  panelState: null,
  // The open vendor's stored relationship, read beside the card for its ruling reason and the values a save names.
  role: { id: null, value: null },
  // A refused relationship save's message, which the card redraws after the save would otherwise clear.
  saveNotice: { id: null, text: "" },
  refreshFailed: false,
});
let vendorMeetings: { dispose(): void } | null = null;
let vendorMeetingsHost: HTMLElement | null = null;
let vendorMeetingsGeneration = 0;

function clearVendorMeetings() {
  vendorMeetingsGeneration++;
  vendorMeetings?.dispose();
  vendorMeetings = null;
  vendorMeetingsHost?.remove();
  vendorMeetingsHost = null;
}

// A card's diagram section (a client's Deals, a vendor's Relationships) keeps its own state, such as an opened view, across card repaints.
let cardSection: OpenCardSection | null = null;
const loadedCardMounts: Partial<Record<DirectoryDataset, CardMount>> = {};
let prefetchedClientDeals: PrefetchedDeals | null = null;

function preloadCardMount(dataset: DirectoryDataset) {
  const kind = CARD_SECTIONS[dataset];
  if (!kind) return null;
  const loaded = loadedCardMounts[dataset];
  if (loaded) return Promise.resolve(loaded);
  return kind.mount().then((mount) => {
    loadedCardMounts[dataset] = mount;
    return mount;
  });
}

function prefetchClientDealsFor(id: string, sequence: number) {
  if (!UUID.test(id ?? "")) return;
  if (cardSection?.key === `clients:${id}`) {
    prefetchedClientDeals = null;
    return;
  }
  if (
    prefetchedClientDeals?.id === id &&
    prefetchedClientDeals.sequence === sequence &&
    !prefetchedClientDeals.consumed
  )
    return;
  const entry: PrefetchedDeals = {
    id,
    sequence,
    count: null,
    settled: false,
    consumed: false,
    error: null,
    promise: null,
  };
  const promise = readCardSection(CARD_SECTIONS.clients, id).then(
    (deals) => {
      entry.count = Array.isArray(deals) ? deals.length : null;
      entry.settled = true;
      return deals;
    },
    (error: unknown) => {
      entry.settled = true;
      throw error;
    },
  );
  entry.promise = promise;
  // Prevent unhandled rejection if the user navigates away before cardSectionHost consumes the prefetch.
  promise.catch((error: unknown) => {
    entry.error = error;
  });
  prefetchedClientDeals = entry;
  void preloadCardMount("clients");
}

const CARD_SECTIONS: Record<DirectoryDataset, CardKind> = {
  clients: {
    className: "client-deals-section",
    read: (id) => `/api/engine/clients/${encodeURIComponent(id)}/deals`,
    answer: (body) => (isRecord(body) && Array.isArray(body.deals) ? body.deals : null),
    mount: () => import("../client-deals.tsx").then((module) => module.mountClientDeals),
    failed: "Couldn't load deals.",
    doors: () => (dealPartySavesOn() ? vendorDoors : null),
  },
  vendors: {
    className: "vendor-relationships-section",
    read: (id) => `/api/engine/vendors/${encodeURIComponent(id)}/relationships`,
    answer: (body) => (isRecord(body) && body.counts ? body : null),
    mount: () => import("../vendor-relationships.tsx").then((module) => module.mountVendorRelationships),
    failed: "Couldn't load relationships.",
  },
};

function clearCardSection() {
  cardSection?.handle?.dispose();
  cardSection?.stage.remove();
  closeClientWorkflow?.();
  closeClientWorkflow = null;
  cardSection = null;
}

async function readCardSection(kind: CardKind, id: string, signal?: AbortSignal) {
  const response = await fetchRead(kind.read(id), {
    headers: { accept: "application/json" },
    cache: "no-store",
    ...(signal && { signal }),
  });
  if (response.status === 401) expireNow();
  if (!response.ok) throw new Error(`Card read answered ${response.status}`);
  const answer = kind.answer(await response.json());
  if (!answer) throw new Error("Card read answered an unexpected shape");
  return answer;
}

// The deal party doors behind a vendor box on a client's deal; party saves follow the Clients and Vendors switch.
const vendorDoors: VendorDoors = {
  add: (deal, party, role) => saveDealParty(deal, "", party, role),
  remove: (deal, party, role) => saveDealParty(deal, "/remove", party, role),
  recordSource: saveIntroduction,
  removeIntroduction,
  findVendors: readVendorMatches,
  roles: readVendorRoles,
  vendorHref: (id) => viewHref(defaultQuery("vendors"), id),
  openVendor: (id) => navigate(viewHref(defaultQuery("vendors"), id)),
};

/** Party saves run only on the live client; the fixture client has no save doors. */
async function savingClient() {
  const client = await dealroomClient();
  if (client.mode !== "live") throw new TypeError("client.savePartnerRecordOnce is not a function");
  return client;
}

async function saveDealParty(deal: string, suffix: string, party_id: string, role: string) {
  const client = await savingClient();
  const path = `/api/engine/deals/${encodeURIComponent(deal)}/parties${suffix}`;
  // A refused save's problem carries the engine's error code where the deal card reads it.
  return (await client.savePartnerRecordOnce(path, "party_id", { party_id, role })) as Saved;
}

async function removeIntroduction({ id, version }: Parameters<VendorDoors["removeIntroduction"]>[0]) {
  const client = await savingClient();
  // A refused save's problem carries the engine's error code where the deal card reads it.
  return (await client.savePartnerRecordOnce(
    `/api/engine/introductions/${encodeURIComponent(id)}/remove`,
    "introduction_id",
    { version },
  )) as Saved;
}

type SourceSave = Awaited<ReturnType<VendorDoors["recordSource"]>>;
async function saveIntroduction({
  deal,
  client,
  vendor,
  by,
  on,
  replaces,
  guarded,
}: Parameters<VendorDoors["recordSource"]>[0]): Promise<SourceSave> {
  const session = await savingClient();
  if (by === "unrecorded") {
    const outcome: Saved = replaces ? await removeIntroduction(replaces) : { ok: true };
    return outcome.ok ? { ok: true, introduction: null } : outcome;
  }
  const args = {
    made_by: by === "client" ? "client" : "team",
    ...(by === "client" ? {} : { introduced_by: by }),
    introduced_party_id: client,
    vendor_id: vendor,
    deal_id: deal,
    introduced_on: on,
    ...(guarded && { unrecorded_only: true }),
    ...(replaces && { replaces: replaces.id, replace_version: replaces.version }),
  };
  if (!guarded && replaces) return { ok: false, problem: { error: "introduction_already_recorded" } };
  const result = await session.savePartnerRecordOnce("/api/engine/introductions", "introduction_id", args);
  // A refused save's problem carries the engine's error code where the deal card reads it.
  if (!result.ok) return result as Saved & { ok: false };
  const { made_by, introduced_by, introduction_id, version, introduced_on, introduced_party_id } = result.data;
  const savedBy = made_by === "client" ? "client" : introduced_by;
  if (savedBy !== "client" && savedBy !== "joe" && savedBy !== "dell") return { ok: false, pending: true };
  // The introduction door answers its id, version, date and party as text.
  const introduction = {
    id: introduction_id,
    by: savedBy,
    version,
    on: introduced_on,
    party: introduced_party_id,
  } as Extract<SourceSave, { ok: true }>["introduction"];
  return { ok: true, introduction };
}

async function readVendorMatches(query: string, signal: AbortSignal) {
  const response = await fetchRead(`/api/engine/vendors?${new URLSearchParams({ q: query })}`, {
    headers: { accept: "application/json" },
    cache: "no-store",
    signal,
  });
  if (response.status === 401) expireNow();
  if (!response.ok) throw new Error(`Vendor list read answered ${response.status}`);
  const body: unknown = await response.json();
  if (!isRecord(body) || !Array.isArray(body.rows)) throw new Error("Vendor list read answered no rows");
  // The vendor list's rows carry an id and a name.
  return body.rows.map(({ id, name }: { id: string; name: string }) => ({ id, name }));
}

async function readVendorRoles(signal: AbortSignal) {
  const response = await fetchRead("/api/engine/vendors/summary", {
    headers: { accept: "application/json" },
    cache: "no-store",
    signal,
  });
  if (response.status === 401) expireNow();
  if (!response.ok) throw new Error(`Vendor summary read answered ${response.status}`);
  const body: unknown = await response.json();
  if (!isRecord(body) || !Array.isArray(body.categories)) throw new Error("Vendor summary read answered no categories");
  // The vendor summary's categories carry a slug and a label.
  return body.categories.map(({ slug, label }: { slug: string; label: string }) => ({ role: slug, label }));
}

let closeClientWorkflow: (() => void) | null | undefined;
async function openClientWorkflow(deal: string, opener: HTMLElement) {
  const record = view.record.payload?.record;
  if (!record) return;
  const [{ openWorkflowTodo }, ports] = await Promise.all([import("../workflow-todo.tsx"), dealroomClient()]);
  if (view.recordId !== record.id || !opener.isConnected) return;
  closeClientWorkflow?.();
  closeClientWorkflow = openWorkflowTodo(opener, {
    deal,
    clientPartyId: record.party_id ?? record.id,
    title: "Client workflow",
    // The workflow dialog reads the knowledge and deal answers it draws.
    ports: ports as WorkflowPorts,
    // The workflow card reads the deal detail that getDeal returns.
    read: () => ports.getDeal(deal) as Promise<WorkflowDetail>,
  });
}

function cardSectionHost(dataset: DirectoryDataset, record: DirectoryRecord) {
  const kind = CARD_SECTIONS[dataset];
  const id = record.party_id ?? record.id;
  const key = `${dataset}:${id}`;
  const demoWorkflow =
    dataset === "clients" && initialBootMode.mode === "fixture" && Object.hasOwn(record, "practice_stage");
  const clientWorkflow =
    dataset === "clients" && (demoWorkflow || (dealPartySavesOn() && Object.hasOwn(record, "practice_stage")));
  const relationshipKey = vendorRelationship(record).key;
  const subject = {
    id,
    name: record.name,
    ...(dataset === "vendors" && isRelationshipKey(relationshipKey) && { relationship: relationshipKey }),
  };
  if (cardSection?.key === key) {
    if (prefetchedClientDeals?.id === id) prefetchedClientDeals = null;
    cardSection.subject = subject;
    cardSection.handle?.update(subject);
    return cardSection.host;
  }
  clearCardSection();
  const section: OpenCardSection = {
    key,
    subject,
    host: document.createElement("section"),
    stage: document.createElement("div"),
    handle: null,
  };
  cardSection = section;
  section.host.className = `record-section ${kind.className}`;
  section.host.id = "recordCardSection";
  const prefetched =
    dataset === "clients" &&
    !demoWorkflow &&
    prefetchedClientDeals?.id === id &&
    prefetchedClientDeals.sequence === view.record.sequence &&
    !prefetchedClientDeals.consumed
      ? prefetchedClientDeals
      : null;
  if (prefetched) prefetchedClientDeals = null;
  if (prefetched?.settled && (prefetched.count ?? 0) > 0) {
    section.host.dataset.dealsLoading = (prefetched.count ?? 0) >= 2 ? "2" : "1";
  }
  section.stage.className = "client-deal-stage";
  present(dom.listRegion.closest(".result-column"), ".result-column").append(section.stage);
  new MutationObserver(() => followCardStage(section)).observe(section.stage, { childList: true });
  const load = (signal: AbortSignal): Promise<unknown> => {
    if (demoWorkflow) return dealroomClient().then((client) => fixtureClient(client).getFixtureClientDeals(id));
    if (prefetched && !prefetched.consumed) {
      prefetched.consumed = true;
      return present(prefetched.promise, "prefetched deals");
    }
    return readCardSection(kind, id, signal);
  };
  const mountNow = (mount: CardMount) => {
    if (cardSection !== section) return;
    const doors = kind.doors?.();
    section.handle = mount(section.host, {
      subject: section.subject,
      stage: section.stage,
      ...(doors !== undefined && { doors }),
      ...(clientWorkflow && { openWorkflow: openClientWorkflow }),
      load,
    });
  };
  const loaded = loadedCardMounts[dataset];
  if (loaded) mountNow(loaded);
  else
    preloadCardMount(dataset)?.then(mountNow, () => {
      section.host.textContent = kind.failed;
    });
  return section.host;
}

// A vendor drawer steps aside for the large relationships view, so focus follows to its Back and returns to the opener.
function followCardStage(section: OpenCardSection) {
  if (cardSection !== section) return;
  applyPanelModality();
  const opened = section.stage.childElementCount > 0;
  const home = opened ? section.stage : dom.panel;
  if (!home?.contains(document.activeElement))
    (opened ? section.stage : section.host).querySelector<HTMLElement>(".client-deal-control")?.focus();
}

async function syncVendorMeetings() {
  if (view.dataset !== "vendors" || view.signedOut) {
    clearVendorMeetings();
    return;
  }
  if (vendorMeetingsHost) return;
  const generation = ++vendorMeetingsGeneration;
  const host = document.createElement("div");
  vendorMeetingsHost = host;
  host.className = "vendor-meetings-host";
  // It takes the table's place beside the pane, so a person opened from it docks beside the overview.
  present(dom.listRegion.closest(".result-column"), ".result-column").after(host);
  try {
    const { mountVendorMeetings } = await import("../vendor-meetings.tsx");
    const { createMcpRequests } = await import("./mcp-requests.ts");
    if (generation !== vendorMeetingsGeneration) return;
    const requestMeetings = createMcpRequests();
    vendorMeetings = mountVendorMeetings(host, {
      nameLabel: withoutRecordCodes,
      phoneLabel,
      // Meetings carry instants, and an instant always formats; only an impossible calendar date gives null.
      timeLabel: formatMoment as (instant: string) => string,
      load: async (query, signal) => {
        const result = await requestMeetings(
          "read-vendor-meetings",
          { ...query, view: "research" },
          { signal, timeoutMs: 15000 },
        );
        if (result.kind !== "payload" || result.isError) throw new Error("Vendor meetings unavailable");
        return result.payload;
      },
      href: (id) => viewHref(presentQuery(), id),
      open: (href, returnFocusId) => {
        view.returnFocusId = returnFocusId;
        const url = new URL(href, window.location.href);
        navigate(`${url.pathname}${url.search}`);
      },
    });
  } catch {
    if (generation === vendorMeetingsGeneration) host.textContent = "People worth meeting is unavailable.";
  }
}

let searchTimer: ReturnType<typeof setTimeout> | null = null;
let dealroomClientPromise: Promise<DirectoryClient> | null = null;
const initialBootMode = resolveDealroomBoot(window.location);
// Party saves land in the new database, so the controls follow the Clients and Vendors switch.
const vendorOutreachOn = () =>
  datasetForPath(location.pathname) === "vendors" &&
  initialBootMode.mode === "live" &&
  document.documentElement.dataset.partnerSignIn === "engine";
const vendorLiveQuery = vendorOutreachOn() && new URLSearchParams(location.search).get("mode") === "live";
const partySavesOn = () =>
  vendorOutreachOn() ||
  (initialBootMode.mode === "live" && document.documentElement.hasAttribute("data-clients-vendors-from-engine"));
// A deal's vendors are deal saves too, so they also need the deal-saves switch.
const dealPartySavesOn = () => partySavesOn() && document.documentElement.hasAttribute("data-deals-saves-from-engine");
let partyEditor: PartyEditor | null = null;
let readOutreachAction: typeof VendorOutreachAction | undefined;
let outreachSession: typeof VendorOutreachSession | undefined;
let openingOutreach: { recordId: string; generation: number } | null = null;

/**
 * The one dealroom client this page builds, for the MCP reads it makes (the
 * unread badge and a record's activity). The list and record reads above stay
 * plain REST against DATASET_ROUTE. Both clients load on first use, so the list
 * never waits on them: the fixture client alone is the largest script here.
 */
function dealroomClient(): Promise<DirectoryClient> {
  if (!dealroomClientPromise) {
    const bootMode = initialBootMode;
    dealroomClientPromise =
      bootMode.mode === "live"
        ? import("./live-client.ts").then(({ createLiveClient }) => createLiveClient())
        : import("./fixture-client.ts").then(({ createFixtureClient }) =>
            // FixtureClient implements the directory and workflow ports with wider JSON types.
            createFixtureClient(bootMode.options).then((client) => client as FixtureDirectoryClient),
          );
  }
  return dealroomClientPromise;
}

/** The demo's own reads run only on the fixture client. */
function fixtureClient(client: DirectoryClient) {
  if (client.mode !== "fixture") throw new TypeError("client.getFixtureClientDeals is not a function");
  return client;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function formatMoment(value: string) {
  if (DATE_ONLY.test(value)) return formatDay(value);
  const date = new Date(value || NaN);
  if (Number.isNaN(date.valueOf())) return "an unknown time";
  return date.toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: BUSINESS_TIME_ZONE,
    hour12: true,
  });
}

function formatDay(value: string) {
  const calendarDay = DATE_ONLY.test(value);
  const date = new Date(calendarDay ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(date.valueOf()) || (calendarDay && date.toISOString().slice(0, 10) !== value)) return null;
  return date.toLocaleDateString("en-US", { dateStyle: "medium", timeZone: calendarDay ? "UTC" : BUSINESS_TIME_ZONE });
}

async function readDirectoryJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

async function readListRequest(path: string) {
  const options = { headers: { accept: "application/json" }, cache: "no-store" } as const;
  const response = await fetchRead(path, options);
  if (response.status !== 400) return response;
  const url = new URL(path, location.origin);
  if (!url.searchParams.has(CLIENT_CHECK_IN_PARAM)) return response;
  const refusal = errorFacts(await readDirectoryJson(response.clone()));
  const detail = errorFacts(refusal.detail);
  if (
    refusal.error !== "QUERY_INVALID" ||
    detail.parameter !== CLIENT_CHECK_IN_PARAM ||
    detail.reason !== "unsupported"
  )
    return response;
  url.searchParams.delete(CLIENT_CHECK_IN_PARAM);
  if (clientCheckInSort(url.searchParams.get("sort"))) url.searchParams.delete("sort");
  return fetchRead(url.pathname + url.search, options);
}

function reportDirectoryFailure(operation: string, error: unknown) {
  const facts = errorFacts(error);
  if (view.signedOut || facts.name === "AbortError" || isSessionExpiry(facts.status, facts.code)) return;
  console.warn("Directory operation failed", { operation, name: facts.name });
}

/** validListPayload checks the envelope and every row; the rows follow the directory contract. */
function listPayload(payload: unknown, dataset: DirectoryDataset | null): ListPayload | null {
  // validListPayload checked the envelope and rows against the directory contract.
  return validListPayload(payload, present(dataset, "dataset")) ? (payload as ListPayload) : null;
}

/** The query on screen once a location has been read. */
const presentQuery = () => present(view.query, "query");
const presentDataset = () => present(view.dataset, "dataset");

// ------------------------------------------------------------- navigation

function currentHref() {
  return `${window.location.pathname}${window.location.search}`;
}

/**
 * Record where the reader is before leaving this history entry, so coming Back
 * to it puts them at the same row rather than at the top of the list.
 */
function rememberScroll() {
  window.history.replaceState(
    { ...(window.history.state || {}), scrollY: Math.round(pageScroller().scrollTop) },
    "",
    currentHref(),
  );
}

/**
 * Opening, closing or swapping a record leaves the list underneath untouched,
 * so the reader's exact position is CARRIED INTO the new history entry and
 * restored after any focus move. Changing the list itself — a filter, a sort, a
 * page, the other dataset — is a new list and starts at the top.
 */
function navigate(
  href: string,
  { replace = false, relationshipRuling = null }: { replace?: boolean; relationshipRuling?: string | null } = {},
) {
  if (href === currentHref()) {
    if (relationshipRuling && view.recordId) void loadRecord(view.recordId, { relationshipRuling });
    return;
  }
  const scrollY = Math.round(pageScroller().scrollTop);
  const nextScroll = scrollIntent(view.query, href) === "keep" ? scrollY : 0;
  if (replace) window.history.replaceState({ ...(window.history.state || {}), scrollY: nextScroll }, "", href);
  else {
    rememberScroll();
    window.history.pushState({ scrollY: nextScroll }, "", href);
  }
  applyLocation({ reason: "navigate", restoreScroll: nextScroll, relationshipRuling });
}

/** Focus that never scrolls; the scroll position is restored deliberately, once. */
function focusWithoutScrolling(element: Element | null | undefined) {
  if (element && "focus" in element && typeof element.focus === "function")
    // Focus moves only to the record's own focusable elements.
    (element as HTMLElement).focus({ preventScroll: true });
}

// ------------------------------------------------------------- the controls

/**
 * `syncSearch` is the difference between the two reasons this runs. A LOCATION
 * change (first load, a link, Back, forward) is authoritative about what the
 * search box should say, even while it holds focus, so Back cannot leave stale
 * text next to restored chips — and the pending keystroke timer is dropped so
 * the text it was about to submit cannot fire afterwards. An ordinary repaint
 * (a finished read, a refresh) is not authoritative and never touches a draft
 * the reader is still typing.
 */
function renderControls({ syncSearch = false } = {}) {
  const dataset = presentDataset();
  const query = presentQuery();
  partyEditor?.setDataset(dataset);
  if (dom.search) {
    const next = searchBoxValue({
      current: dom.search.value,
      query: query.q,
      editing: document.activeElement === dom.search,
      fromLocation: syncSearch,
    });
    if (next !== null) {
      // A pending keystroke would otherwise fire after the reconciliation and
      // navigate back to the text the reader just left behind.
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = null;
      dom.search.value = next;
    }
    dom.search.placeholder = dataset === "clients" ? "Find a client" : "Find a vendor";
  }
  if (dom.resultsTitle) dom.resultsTitle.textContent = DATASET_LABEL[dataset];
  dom.addRecord.textContent = dataset === "clients" ? "Add client" : "Add vendor";
  dom.addRecord.hidden = !partyEditor && dataset !== "vendors";
  dom.addRecord.disabled = !partyEditor;
  if (dataset === "vendors" && !partyEditor) {
    dom.addRecord.title = partySavesOn()
      ? "Waiting for vendor saves to load."
      : "Vendor saves are unavailable on this page.";
  } else dom.addRecord.removeAttribute("title");
  const pressed: [HTMLElement[], "owner" | "group", string | undefined][] = [
    [scopeButtons, "owner", query.owner],
    [groupButtons, "group", query.group],
  ];
  for (const [buttons, key, value] of pressed) {
    for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset[key] === value));
  }
  renderTabs();
}

/** The header's tabs: Clients' categories and stages plus Closing anniversaries, or Vendors' categories plus People worth meeting. */
function renderTabs() {
  const { dataset, query } = view;
  if (!dom.tabs || !dataset || !query) return;
  const meetings = document.body.dataset.directoryView === "meetings";
  const tab = (label: string, attrs: Record<string, string>, on: boolean) =>
    el("button", { type: "button", class: "v2-tab", ...attrs, "aria-pressed": String(on) }, label);
  const tabs =
    dataset === "clients"
      ? [
          tab(
            "Categories",
            { "data-tab-categories": "" },
            !query.tab && !["active_deal", "past_client"].includes(query.status ?? ""),
          ),
          tab("Active", { "data-tab-status": "active_deal" }, !query.tab && query.status === "active_deal"),
          tab("Past", { "data-tab-status": "past_client" }, !query.tab && query.status === "past_client"),
          tab("Closing anniversaries", { "data-tab-anniversaries": "" }, query.tab === "anniversaries"),
          tab("Renewals", { "data-tab-renewals": "" }, query.tab === "renewals"),
        ]
      : [
          tab("Categories", { "data-tab-categories": "" }, !meetings),
          tab("People worth meeting", { "data-directory-view": "meetings" }, meetings),
        ];
  const active = document.activeElement;
  const focused = active && dom.tabs.contains(active) ? [...dom.tabs.children].indexOf(active) : -1;
  const content = fragment(tabs);
  if (sameChildren(dom.tabs, content)) return;
  dom.tabs.replaceChildren(content);
  if (focused >= 0) focusWithoutScrolling(dom.tabs.children[Math.min(focused, dom.tabs.children.length - 1)]);
  showPressedTab();
}

/** A phone's tab row slides sideways; it slides only far enough that the chosen tab shows whole, and the page never moves. */
function showPressedTab() {
  const pressed = dom.tabs.querySelector('[aria-pressed="true"]');
  if (!phoneWidth.matches || !pressed) return;
  for (const strip of [dom.tabs, dom.tabs.parentElement]) {
    if (!strip) throw new TypeError("Missing tab strip");
    const edge = pressed.getBoundingClientRect(),
      shown = strip.getBoundingClientRect();
    if (edge.right > shown.right) strip.scrollLeft += edge.right - shown.right;
    else if (edge.left < shown.left) strip.scrollLeft -= shown.left - edge.left;
  }
}

function renderChips() {
  // The facets are the validated list answer's.
  const chips = filterChips(presentQuery(), view.facets as Parameters<typeof filterChips>[1]);
  dom.chips.replaceChildren(
    fragment(
      chips.map((chip) =>
        el(
          "span",
          { class: "v2-chip" },
          el("span", null, chip.label, " ", chip.value),
          el(
            "button",
            {
              type: "button",
              "data-chip": chip.key,
              "data-chip-reset": chip.reset,
              "aria-label": `Remove ${chip.label} ${chip.value}`,
            },
            icon("close"),
          ),
        ),
      ),
    ),
  );
}

function directoryReloadButton(area: string, label = "Refresh", className: string | null = "action secondary-action") {
  const icon = label === "Refresh";
  const button = el(
    "button",
    {
      type: "button",
      class: className,
      "aria-label": icon ? label : null,
      title: icon ? label : null,
    },
    icon
      ? svg(
          "svg",
          { class: "app-shell-icon app-refresh-icon", viewBox: "0 0 24 24", "aria-hidden": "true" },
          svg("path", { d: "M21 12a9 9 0 1 1-2.64-6.36L21 8" }),
          svg("path", { d: "M21 3v5h-5" }),
        )
      : label,
  );
  button.dataset.retry = area;
  return button;
}

function renderNotices(notices: Notice[]) {
  if (!dom.notices) return;
  dom.notices.replaceChildren(
    fragment(
      notices.map((notice) =>
        el(
          "div",
          { class: `notice notice-${notice.kind}` },
          el("p", { class: "notice-title" }, notice.title),
          el("p", { class: "notice-copy" }, notice.copy),
          notice.retry ? directoryReloadButton("list") : "",
        ),
      ),
    ),
  );
}

// --------------------------------------------------------------- the list

const winRate = (stats: RelationshipStats) =>
  Number.isFinite(stats?.win_rate) ? `${Math.round(Number(stats.win_rate) * 100)}%` : "—";
// A quiet vendor's last contact says how long it has been, in amber.
function contactDate(contactedAt: string | null | undefined, quiet: boolean | undefined, quietDays?: number | null) {
  const date = contactedAt
    ? el("time", { datetime: contactedAt }, formatDay(contactedAt))
    : quiet
      ? "No contact yet"
      : "";
  // With no contact recorded, quiet_days counts from the copy-in, which no partner would read as time since contact.
  const days =
    contactedAt && quiet && Number.isInteger(quietDays) ? ` · ${quietDays} ${quietDays === 1 ? "day" : "days"}` : "";
  return date
    ? el(
        "span",
        { class: `contact-note${quiet ? " quiet" : ""}` },
        el("span", { class: "fact-label" }, "Last contacted "),
        date,
        days,
      )
    : "";
}

function clientContactDate(lastTouch: DirectoryRow["last_touch"]) {
  if (lastTouch === undefined)
    return el("span", { class: "contact-note" }, cellLabel("Last contacted "), "Not recorded");
  const days = lastTouch ? Math.max(0, daysBetween(lastTouch, businessDay())) : null;
  return contactDate(lastTouch, true, days);
}

const vendorField = (label: string, value: Child | null | undefined) =>
  value ? el("div", { class: "record-field" }, el("dt", null, label), el("dd", null, value)) : "";

function contactPhoneValue(raw: string | null | undefined, who?: string): Child {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "";
  const display = phoneLabel(text);
  const links = contactPhoneLinks(text);
  if (!links) return display;
  const callLabel = who ? `Call ${who} at ${display}` : `Call ${display}`;
  const textLabel = who ? `Text ${who} at ${display}` : `Text ${display}`;
  return el(
    "span",
    { class: "contact-phone-actions" },
    el("a", { class: "contact-link contact-call", href: links.tel, "aria-label": callLabel }, display),
    el("a", { class: "contact-sms", href: links.sms, "aria-label": textLabel }, "Text"),
  );
}

function contactEmailValue(raw: string | null | undefined): Child {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "";
  const href = contactEmailHref(raw);
  return href ? el("a", { class: "contact-link contact-email", href }, text) : text;
}
function loanProgramsHtml(record: DirectoryRecord) {
  const details = record.loan_program_details;
  if (!details)
    return record.loan_programs?.length
      ? [
          el("h3", null, "Loan programs"),
          el(
            "ul",
            null,
            record.loan_programs.map((program) => el("li", null, program)),
          ),
        ]
      : "";
  if (!details.programs?.length) return "";
  const usd = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
    minimumFractionDigits: 0,
  });
  const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 4 });
  const numeral = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
  const date = (value: string | null | undefined) => (value ? formatDay(value) : "");
  return el(
    "div",
    { class: "loan-programs" },
    el("h3", null, "Loan programs"),
    el("p", null, details.deals_chosen, " deals chosen · ", details.deals_closed, " closed"),
    "\n    ",
    details.programs.map(({ loan_program, terms }) =>
      el(
        "details",
        { class: "record-details", "data-details-key": `program:${loan_program}` },
        el("summary", null, loan_program),
        "\n      ",
        terms.length
          ? el(
              "ul",
              null,
              terms.map((term) => {
                const format = term.unit === "usd" ? usd : term.unit === "fraction" ? percent : numeral;
                const value = [term.amount, term.upper_amount]
                  .filter((amount) => amount != null)
                  .map((amount) => format.format(Number(amount)))
                  .join("–");
                const unit =
                  term.unit && !["usd", "fraction"].includes(term.unit) ? ` ${term.unit.replaceAll("_", " ")}` : "";
                const dates = [
                  term.effective_on && `Effective ${date(term.effective_on)}`,
                  term.last_checked_on && `Checked ${date(term.last_checked_on)}`,
                  term.expires_on && `Expires ${date(term.expires_on)}`,
                ].filter(Boolean);
                const href = `/knowledge?item=${encodeURIComponent(term.item_id)}&version=${encodeURIComponent(term.version)}`;
                return el(
                  "li",
                  null,
                  el("strong", null, term.title),
                  " · Version ",
                  term.version,
                  "\n          ",
                  value ? el("p", null, value + unit) : "",
                  dates.length ? el("p", null, dates.join(" · ")) : "",
                  "\n          ",
                  term.sources.length
                    ? el(
                        "ul",
                        { "aria-label": "Sources" },
                        term.sources.map((source) => {
                          const url = URL.parse(source.locator ?? "");
                          const label = source.locator || (source.document_id ? "Filed document" : "Recorded activity");
                          const sourceHref = source.document_id
                            ? `/api/engine/documents/${encodeURIComponent(source.document_id)}`
                            : url?.protocol === "https:" || url?.protocol === "http:"
                              ? url.href
                              : null;
                          return el(
                            "li",
                            null,
                            sourceHref ? el("a", { href: sourceHref }, label) : label,
                            source.observed_on ? ` · ${date(source.observed_on)}` : "",
                          );
                        }),
                      )
                    : "",
                  el("a", { href: `${href}&edit=1` }, "Propose term edit"),
                );
              }),
            )
          : el("p", null, "No sourced terms yet."),
        "\n    ",
      ),
    ),
  );
}

function outreachHref(chatId: string) {
  const query = new URLSearchParams({ chat: chatId });
  if (vendorLiveQuery) query.set("mode", "live");
  return `/doc-chats?${query}`;
}

function addVendorEmailHtml(record: DirectoryRecord) {
  const contacts = record.people?.filter(({ contact }) => !contact.email) ?? [];
  const button = (id: string, label: string) =>
    el("button", { type: "button", class: "action secondary-action", "data-add-vendor-email": id }, label);
  if (contacts.length <= 1) {
    return button(
      contacts[0]?.contact.id ?? (record.party_kind === "person" ? (record.party_id ?? record.id) : ""),
      "Add email",
    );
  }
  return el(
    "details",
    { class: "record-details", "data-details-key": "add-email" },
    el("summary", null, "Add email"),
    el(
      "div",
      { class: "vendor-email-contacts" },
      contacts.map(({ contact }) => button(contact.id, withoutRecordCodes(contact.name))),
    ),
  );
}

function vendorOutreachHtml(record: DirectoryRecord) {
  if (!vendorOutreachOn()) return "";
  const action = readOutreachAction?.(record);
  if (!action) return "";
  let content: Child;
  switch (action.kind) {
    case "blocked":
      content = el("p", null, "Do not contact", action.reason ? `: ${action.reason}` : "");
      break;
    case "add_email":
      content = [el("p", null, "No email on file"), addVendorEmailHtml(record)];
      break;
    case "launch":
      content = el(
        "button",
        {
          type: "button",
          class: "action primary-action",
          "data-launch-vendor-email": "",
          ...(openingOutreach?.recordId === record.id ? { disabled: "" } : null),
        },
        "Draft email",
      );
      break;
    case "reopen": {
      const words: Record<string, string> = { working: "Working", needs_input: "Needs input", done: "Done" };
      const status = words[action.state];
      const date = action.state === "done" && action.completedAt && formatDay(action.completedAt);
      content = el(
        "a",
        { class: "action primary-action", href: outreachHref(action.chatId) },
        "Draft email",
        status ? ` · ${status}` : "",
        date ? ` ${date}` : "",
      );
      break;
    }
  }
  return el("div", { class: "vendor-outreach" }, content);
}

function enableVendorEmailLaunch() {
  const launch = dom.panelBody.querySelector<HTMLButtonElement>("[data-launch-vendor-email]");
  if (launch) launch.disabled = false;
}

async function launchVendorEmail() {
  const record = view.record.payload?.record;
  const action = vendorOutreachOn() ? readOutreachAction?.(record) : undefined;
  if (!record || action?.kind !== "launch" || openingOutreach?.recordId === record.id) return;
  const session = privateSession();
  if (!session) return;
  const attempt = { recordId: record.id, generation: view.sessionGeneration };
  const current = () =>
    !view.signedOut &&
    view.sessionGeneration === attempt.generation &&
    view.dataset === "vendors" &&
    view.recordId === record.id &&
    openingOutreach === attempt;
  openingOutreach = attempt;
  const button = dom.panelBody.querySelector<HTMLButtonElement>("[data-launch-vendor-email]");
  if (button) button.disabled = true;
  setPanelStatus("Opening Ask Doc…");
  try {
    const { actor } = await session.verify({ fresh: true, waitForBudget: true });
    if (!current() || actor.slug !== view.record.payload?.viewer) return;
    const response = await session.fetch(
      `/api/engine/doc/skill-sessions/vendor/${action.vendorId}/vendor_outreach`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idempotency_key: crypto.randomUUID() }),
        signal: AbortSignal.timeout(12_000),
      },
      { waitForBudget: true },
    );
    const body: unknown = await response.json();
    const verified = await session.verify({ fresh: true, waitForBudget: true });
    if (!current() || verified.actor.slug !== actor.slug) return;
    if (response.status === 409 && isRecord(body) && body.error === "target_changed") {
      void loadRecord(record.id);
      return;
    }
    const result = response.ok && outreachSession?.safeParse(body).data;
    if (!result || result.record.ref.id !== action.vendorId || !result.conversation_id)
      throw new Error("Vendor outreach unavailable");
    setPanelStatus("");
    openDoc(outreachHref(result.conversation_id), { label: result.record.label });
  } catch {
    if (current()) setPanelStatus("Couldn’t open Ask Doc. Try again.");
  } finally {
    if (current()) enableVendorEmailLaunch();
    if (openingOutreach === attempt) openingOutreach = null;
  }
}

function vendorContactsHtml(record: DirectoryRecord) {
  const vendorName = withoutRecordCodes(record.name);
  const contacts = (record.people || []).map(({ company, contact, office }) => {
    const companyName = company ? withoutRecordCodes(company.name) : "";
    const contactName = withoutRecordCodes(contact.name);
    return el(
      "li",
      null,
      el("h4", null, contactName),
      "\n      ",
      companyName && companyName !== vendorName ? el("p", { class: "note-summary" }, companyName) : "",
      "\n      ",
      el(
        "dl",
        null,
        "\n        ",
        vendorField("Email", contactEmailValue(contact.email)),
        "\n        ",
        vendorField("Phone", contactPhoneValue(contact.phone, contactName)),
        "\n        ",
        vendorField("Mobile", contactPhoneValue(contact.cell, contactName)),
        "\n        ",
        vendorField("Office", office && `${office.street_address}, ${office.city}, ${office.state}`),
        "\n      ",
      ),
      "\n      ",
      office
        ? el(
            "p",
            { class: "observed" },
            office.source,
            " · ",
            formatMoment(office.observed_at),
            office.expires_on ? ` · Expires ${office.expires_on}` : "",
          )
        : "",
      "\n    ",
    );
  });
  if (!contacts.length) return "";
  return el(
    "section",
    { class: "record-section vendor-contacts-section", "aria-label": "Vendor contacts" },
    el("h3", null, "Contacts & offices"),
    el("ul", { class: "vendor-contacts" }, contacts),
  );
}

function activityTime(at: string) {
  return el("time", { datetime: at, title: formatMoment(at) }, recentDay(at));
}

function vendorEmailThreadHtml(thread: VendorThread | undefined) {
  const messages = thread?.messages
    .filter((message) => message.body || message.folded?.trim())
    .map((message) =>
      el(
        "article",
        null,
        el(
          "p",
          null,
          "From ",
          message.sender || "an unknown sender",
          " · ",
          el("time", { datetime: message.occurredAt }, formatMoment(message.occurredAt)),
        ),
        message.body ? el("p", { class: "entry-detail" }, message.body) : "",
        message.folded?.trim()
          ? el(
              "details",
              { class: "record-details" },
              el("summary", null, "Earlier text"),
              el("p", { class: "entry-detail" }, message.folded.trim()),
            )
          : "",
      ),
    );
  const fallback =
    thread === undefined
      ? "Loading the conversation…"
      : thread === null
        ? "This email couldn't be loaded."
        : "This email's text isn't in your mailbox.";
  return thread && messages?.length
    ? [thread.subject ? el("p", null, thread.subject) : "", messages]
    : el("p", { role: "status" }, fallback);
}

function conversationDetails(entry: VendorConversationEntry, mail: boolean, note: string, summary: string) {
  const detail = mail ? entry.detail : vendorNote(entry.detail);
  const fullNote = !mail && summary !== note && note !== detail ? note : "";
  if (!detail && !fullNote) return "";
  return el(
    "details",
    { class: "record-details", "data-details-key": `entry-${entry.id}` },
    el("summary", null, "Details"),
    mail ? el("p", null, entry.summary) : "",
    mail && entry.when ? el("time", { datetime: entry.when }, formatMoment(entry.when)) : "",
    fullNote ? el("p", { class: "entry-detail" }, fullNote) : "",
    detail ? el("p", { class: "entry-detail" }, detail) : "",
  );
}

function conversationsHtml(record: DirectoryRecord) {
  const entries = record.relationship?.recent_entries || [];
  const email = view.filedEmail;
  const filed = entries.find((entry) => entry.id === email);
  const linked = email
    ? el(
        "li",
        { "data-vendor-entry": email },
        el(
          "details",
          { class: "record-details", "data-details-key": `entry-${email}` },
          el(
            "summary",
            null,
            filed ? vendorActivity(record, vendorNote(filed.summary)) : "Filed email",
            filed?.when ? [" ", activityTime(filed.when)] : "",
          ),
          el("div", { "data-vendor-thread": "" }, vendorEmailThreadHtml(view.record.emailThread)),
        ),
      )
    : "";
  const recent = entries
    .filter((entry) => entry.id !== email)
    .sort((a, b) => compareInstants(a.when, b.when))
    .map((entry) => {
      const mail = isEmailActivity(entry.kind);
      const note = vendorNote(entry.summary);
      const summary = note ? shortNote(mail ? vendorActivity(record, note) : note) : "";
      const href = new URL(window.location.href);
      href.searchParams.set("email", entry.id);
      return el(
        "li",
        { "data-vendor-entry": entry.id },
        mail && UUID.test(entry.id)
          ? el("p", { class: "note-summary" }, el("a", { href: href.pathname + href.search }, summary || "Open email"))
          : summary
            ? el("p", { class: "note-summary" }, summary)
            : "",
        entry.when ? activityTime(entry.when) : "",
        conversationDetails(entry, mail, note, summary),
      );
    });
  return linked || recent.length
    ? el(
        "section",
        { class: "record-section record-conversations" },
        el("h3", null, "Conversations"),
        el("ol", { class: "network-list" }, linked, recent),
      )
    : "";
}

function partnershipHtml(record: DirectoryRecord) {
  const stats: RelationshipStats = record.relationship || {};
  const intro = stats.introductions || [];
  const list = (kind: "made" | "suggested") => {
    const items = intro
      .filter((item) =>
        kind === "made"
          ? ["intro", "intro_received", "introduced"].includes(item.kind)
          : ["can_introduce", "intro_requested"].includes(item.kind),
      )
      .sort((a, b) => compareInstants(a.occurred_at, b.occurred_at));
    return items.length
      ? el(
          "ol",
          { class: "network-list" },
          items.map((item) =>
            el(
              "li",
              null,
              item.from_name,
              " → ",
              item.to_name,
              el("p", { class: "note-summary" }, shortNote(vendorNote(item.note))),
              item.occurred_at ? el("time", null, formatDay(item.occurred_at)) : "",
              kind === "suggested" ? el("span", { class: "observed" }, "Suggested · not yet made") : "",
              item.note
                ? el(
                    "details",
                    { class: "record-details", "data-details-key": `intro-${item.id}` },
                    el("summary", null, "Details"),
                    el("p", { class: "entry-detail" }, vendorNote(item.note)),
                  )
                : "",
            ),
          ),
        )
      : "";
  };
  const allMetrics: [string, Child][] = [
    ["Deals referred", stats.deals_referred],
    ["Deals worked", stats.deals_worked],
    [
      stats.win_rate == null
        ? "Win rate"
        : `Win rate · ${stats.won} won / ${Number(stats.won) + Number(stats.lost)} resolved`,
      stats.win_rate == null ? null : winRate(stats),
    ],
    ["Last contacted", stats.last_contacted_at && activityTime(stats.last_contacted_at)],
  ];
  const metrics = allMetrics.filter(([, value]) => value != null && value !== 0);
  const note = vendorNote(stats.last_contact_note);
  const contactNote = note && shortNote(vendorActivity(record, note));
  return [
    metrics.length || contactNote
      ? el(
          "section",
          { class: "record-section relationship-section", "aria-labelledby": "partnershipTitle" },
          el("h3", { id: "partnershipTitle" }, "Partnership"),
          "\n    ",
          metrics.length
            ? el(
                "div",
                { class: "relationship-metrics" },
                metrics.map(([label, value]) =>
                  el("div", { class: "relationship-metric" }, el("strong", null, value), el("span", null, label)),
                ),
              )
            : "",
          "\n    ",
          contactNote ? el("p", { class: "note-summary" }, contactNote) : "",
        )
      : "",
    record.offers || record.loan_programs?.length || record.loan_program_details?.programs?.length
      ? el(
          "section",
          { class: "record-section" },
          el("h3", null, "Services & products"),
          record.offers ? el("p", { class: "note-summary" }, shortNote(vendorNote(record.offers))) : "",
          record.offers
            ? el(
                "details",
                { class: "record-details", "data-details-key": "offers" },
                el("summary", null, "Details"),
                el("p", { class: "entry-detail" }, vendorNote(record.offers)),
              )
            : "",
          loanProgramsHtml(record),
        )
      : "",
    intro.length
      ? el(
          "section",
          { class: "record-section" },
          el("h3", null, "Networking"),
          el(
            "div",
            { class: "network-grid" },
            el("div", null, el("h4", null, "Introductions made"), list("made")),
            el("div", null, el("h4", null, "Suggested introductions"), list("suggested")),
          ),
        )
      : "",
  ];
}

function vendorClientNeedsHtml(record: DirectoryRecord) {
  if (!record.client_needs?.length) return "";
  const needs = record.client_needs.map((need) =>
    el(
      "li",
      null,
      el("h4", null, need.deal_name),
      "\n    ",
      need.client_name ? el("p", null, need.client_name) : "",
      "\n    ",
      el("p", { class: "entry-detail" }, need.description),
      el(
        "dl",
        null,
        el("div", { class: "record-field" }, el("dt", null, "Why it matches"), el("dd", null, need.applicability)),
        el("div", { class: "record-field" }, el("dt", null, "Source"), el("dd", null, need.source_ref)),
        el("div", { class: "record-field" }, el("dt", null, "Source version"), el("dd", null, need.source_revision)),
      ),
    ),
  );
  return el(
    "section",
    { class: "record-section client-needs", "aria-labelledby": "vendorClientNeedsTitle" },
    el("h3", { id: "vendorClientNeedsTitle" }, "Approved client needs"),
    el("ul", { class: "client-needs-list" }, needs),
  );
}

function capturePanelState() {
  const id = dom.panelBody.dataset.recordId;
  if (!id) return;
  const previous = view.panelState?.id === id ? view.panelState : { id, open: [] };
  // Error/loading markup cannot overwrite the last disclosure state.
  if (!dom.panelBody.querySelector("details")) return;
  const active = dom.panelBody.contains(document.activeElement) ? document.activeElement : null;
  view.panelState = {
    ...previous,
    open: [...dom.panelBody.querySelectorAll<HTMLElement>("details[open][data-details-key]")].map(
      (details) => details.dataset.detailsKey ?? "",
    ),
    focus: active?.matches("summary")
      ? { disclosure: present(active.parentElement, "summary parent").dataset.detailsKey }
      : null,
    scroll: dom.panelScroll.scrollTop,
  };
}
function restorePanelState() {
  const state = view.panelState;
  if (!state || state.id !== view.recordId) return;
  for (const details of dom.panelBody.querySelectorAll<HTMLDetailsElement>("details[data-details-key]")) {
    details.open = state.open.includes(details.dataset.detailsKey ?? "");
  }
  const focus = [...dom.panelBody.querySelectorAll<HTMLElement>("details[data-details-key]")]
    .find((details) => details.dataset.detailsKey === state.focus?.disclosure)
    ?.querySelector("summary");
  focusWithoutScrolling(focus);
  dom.panelScroll.scrollTop = Number(state.scroll);
}
const dealHref = (id: string) => `/deals?deal=${encodeURIComponent(id)}`;
const relationshipShape = (key: string) => (isRelationshipKey(key) ? relationshipMark(document, key) : "");
const wantToMeetHtml = (relationship: { wantToMeet: boolean }) =>
  relationship.wantToMeet ? el("span", { class: "v2-tag want-tag" }, "Want to meet") : "";

const COLUMNS: Record<DirectoryDataset, string[]> = {
  clients: ["Name", "Type", "Owner", "Last contact", "Next date", "Open deals"],
  vendors: ["Name", "Type", "Owner", "Last contact", "Relationship"],
};
// The columns a heading click can sort, by the engine sort each one asks for.
const COLUMN_SORTS: Record<DirectoryDataset, Record<string, string>> = {
  clients: { Name: "name", Type: "vertical", Owner: "owner", "Last contact": "last_contact", "Next date": "next_date" },
  vendors: { Name: "name", Relationship: "relationship" },
};

const cellLabel = (text: string) => el("span", { class: "fact-label" }, text);
const factCell = (label: string, value: Child) =>
  el(
    "span",
    { class: "row-fact", "data-fact": label },
    cellLabel(`${label} `),
    el("span", { class: "fact-value" }, value),
  );

function rowHtml(dataset: DirectoryDataset, row: DirectoryRow, selectedId: string | null) {
  const owner = ownerPresentation(row);
  const selected = row.id === selectedId;
  const vendor = dataset === "vendors";
  const relationship = vendor ? vendorRelationship(row) : null;
  const name = relationship
    ? el(
        "span",
        { class: "row-name", "data-relationship": relationship.key },
        relationshipShape(relationship.key),
        withoutRecordCodes(row.name),
      )
    : el("span", { class: "row-name" }, row.name);
  const category = vendor ? recordedCode(row.recorded_category, row.recorded_category_label) : null;
  const cells = [
    el("span", { class: "row-head" }, name, relationship ? wantToMeetHtml(relationship) : ""),
    factCell("Type", category ? (category.resolved ? category.text : "") : row.vertical || ""),
    el("span", { class: "row-owner" }, owner.known ? [cellLabel("Owner: "), owner.text] : ""),
    vendor
      ? contactDate(row.relationship?.last_contacted_at, row.quiet, row.quiet_days) ||
        el("span", { class: "contact-note" })
      : clientContactDate(row.last_touch),
    vendor
      ? relationship && factCell("Relationship", relationship.word)
      : el(
          "span",
          { class: "client-next-date" },
          row.next_date
            ? [
                cellLabel("Next date "),
                el("time", { datetime: row.next_date }, formatDay(row.next_date)),
                ` · ${row.next_date_label}`,
              ]
            : "",
        ),
  ];
  // A deal's own link cannot sit inside the row's, so the Open deals cell follows the row link.
  const deals = vendor
    ? ""
    : el(
        "span",
        { class: "client-deals" },
        (row.active_deals ?? []).map((deal) => el("a", { href: dealHref(deal.id) }, deal.name)),
      );
  return el(
    "li",
    { class: `record-item${selected ? " is-selected" : ""}` },
    el(
      "a",
      {
        class: `record-row${selected ? " selected" : ""}`,
        id: `row-${row.id}`,
        "data-record-id": row.id,
        href: viewHref(presentQuery(), row.id),
        ...(selected ? { "aria-current": "true" } : null),
      },
      cells,
    ),
    deals,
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

function columnHeading(dataset: DirectoryDataset, label: string) {
  const query = presentQuery();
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

function headHtml(dataset: DirectoryDataset) {
  return el(
    "li",
    { class: "list-head" },
    COLUMNS[dataset].map((label) => columnHeading(dataset, label)),
  );
}

// A group's heading stays at the top of the table while its rows scroll under it.
function groupHtml({ label, rows }: { label: string; rows: readonly unknown[] }) {
  return el(
    "li",
    { class: "group-heading" },
    el("h2", null, label, " ", el("span", { class: "v2-count" }, rows.length)),
  );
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

function showsVendorTerritories(query: ViewQuery) {
  return (
    query.dataset === "vendors" &&
    query.scope === "team" &&
    document.documentElement.hasAttribute("data-vendor-territory-tiles")
  );
}

function inVendorMarket(row: DirectoryRow, market: string | undefined) {
  if (!market) return true;
  if (market === "no_territory") return !row.territory;
  if (market === "elsewhere") return Boolean(row.territory) && row.markets?.length === 0;
  return row.markets?.some(({ id }) => id === market);
}

/** The vendor summary from the tile counts. */
const vendorSummary = (counts: TileCounts | null | undefined) => (counts && "categories" in counts ? counts : null);
/** The client practice types from the tile counts. */
const clientCounts = (counts: TileCounts | null | undefined): ClientCounts | null =>
  counts && "practice_types" in counts ? counts : null;

function renderVendorTerritories() {
  const query = presentQuery();
  const enabled =
    !view.signedOut &&
    document.body.dataset.directoryView !== "meetings" &&
    !showsVendorTiles(query) &&
    showsVendorTerritories(query);
  const summary = enabled ? vendorSummary(directoryTileCounts()) : null;
  // The summary carries each scope's territory counts while the territory tiles are on.
  const counts = (
    query.category
      ? summary?.categories.find(({ slug }) => slug === query.category)
      : query.no_category
        ? summary?.no_category
        : summary?.all
  ) as VendorCounts | undefined;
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
  const active = document.activeElement;
  const focus = active ? datasetOf(active).marketFilter : undefined;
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
  if (focus !== undefined)
    focusWithoutScrolling(dom.territoryList.querySelector(`[data-market-filter="${CSS.escape(focus)}"]`));
}

// A Filter choice: a checkable menu item with its count, when the count is known.
const filterItem = (label: string, attrs: Record<string, string>, on: boolean, count: number | null = null) =>
  el(
    "button",
    { type: "button", class: "v2-menu-item", ...attrs, "aria-pressed": String(on) },
    el("span", null, label),
    count === null ? "" : el("span", { class: "v2-count" }, count),
  );
const filterGroup = (title: string, items: Child[]) =>
  items.length ? el("div", { class: "filter-group" }, el("h3", null, title), items) : "";

// Quiet asks the engine for quiet vendors only; the stages are chips above the list.
function vendorFiltersHtml(payload: ListPayload | null) {
  const query = presentQuery();
  const rows =
    payload && holdsWholeList(payload) ? payload.rows.filter((row) => inVendorMarket(row, query.market)) : null;
  return [
    filterGroup("Contact", [
      filterItem(
        "Quiet",
        { "data-quiet-filter": "" },
        query.quiet === "true",
        rows ? rows.filter((row) => row.quiet).length : null,
      ),
    ]),
  ];
}

// Clients narrow by practice type, by No deal yet, or to national account locations.
function clientFiltersHtml(tiles: ClientCounts | null) {
  const { status, practice_type: type, not_set: notSet, national_account: account } = presentQuery();
  const types = tiles?.practice_types ?? [];
  return [
    filterGroup("Stage", [
      filterItem(
        "No deal yet",
        { "data-status-filter": "no_deal_yet" },
        status === "no_deal_yet",
        tiles?.all.no_deal_yet ?? null,
      ),
    ]),
    filterGroup("Practice type", [
      ...types.map((tile) =>
        filterItem(
          tile.practice_type,
          { "data-practice-type-filter": tile.practice_type },
          present(type, "practice_type").toLowerCase() === tile.practice_type.toLowerCase(),
          tile.total,
        ),
      ),
      ...(Number(tiles?.not_set.total) > 0 || notSet
        ? [filterItem("Not set", { "data-not-set-filter": "" }, Boolean(notSet), tiles?.not_set.total ?? null)]
        : []),
    ]),
    filterGroup(
      "National accounts",
      Number(tiles?.national_accounts.total) > 0 || account
        ? [
            filterItem(
              "All locations",
              { "data-account-filter": "any" },
              account === "any",
              tiles?.national_accounts.total ?? null,
            ),
            ...(view.accounts.list ?? [])
              .filter((item) => item.counts.total > 0 || item.id === account)
              .map((item) =>
                filterItem(item.name, { "data-account-filter": item.id }, account === item.id, item.counts.total),
              ),
          ]
        : [],
    ),
  ];
}

function renderTableFilters(payload: ListPayload | null) {
  const clients = view.dataset === "clients";
  const active = document.activeElement;
  const focused =
    active && dom.tableFilters.contains(active)
      ? [...dom.tableFilters.querySelectorAll<Element>("button")].indexOf(active)
      : -1;
  const content = fragment(
    clients ? clientFiltersHtml(clientCounts(directoryTileCounts())) : vendorFiltersHtml(payload),
  );
  if (sameChildren(dom.tableFilters, content)) return;
  dom.tableFilters.replaceChildren(content);
  if (focused >= 0) focusWithoutScrolling(dom.tableFilters.querySelectorAll("button")[focused]);
}

/** Reuse the opening tile counts until the list refreshes. */
function directoryTileCounts() {
  const key = `${view.dataset}:${presentQuery().owner}`;
  if (view.tiles.key === key && view.tiles.payload) return view.tiles.payload;
  if (view.tiles.key !== key || view.tiles.status === "idle") void loadPlaceCounts(key);
  return null;
}

/** The counts once read: a practice tile needs them to know which practice types to read. */
async function placeCounts() {
  if (view.signedOut) return null;
  if (view.tiles.status === "error") void loadPlaceCounts(`${view.dataset}:${presentQuery().owner}`);
  let counts = directoryTileCounts();
  // eslint-disable-next-line no-restricted-syntax -- Loops only until the newest counts read settles; each pass awaits that read once, and a failure ends it.
  while (view.tiles.status === "loading") {
    await view.tiles.pending;
    if (view.signedOut) return null;
    counts = directoryTileCounts();
  }
  if (view.tiles.refusal) throw new ListRefusalError(view.tiles.refusal);
  return counts;
}

function loadPlaceCounts(key: string) {
  view.tiles.pending = readPlaceCounts(key);
  return view.tiles.pending;
}

async function readPlaceCounts(key: string) {
  const sequence = ++view.tiles.sequence;
  const dataset = presentDataset();
  const query = presentQuery();
  const previous = view.tiles.key === key ? view.tiles.payload : null;
  Object.assign(view.tiles, { key, status: "loading", payload: previous, refusal: null });
  let payload: TileCounts | null = null;
  let bodies: unknown[] | null = null;
  let refusal: string | null = null;
  try {
    const responses = await Promise.all(
      tilesRequestUrls({ ...query, dataset, owner: query.owner }).map((url) =>
        fetchRead(url, { headers: { accept: "application/json" }, cache: "no-store" }),
      ),
    );
    if (responses.some((response) => response.status === 401)) return expireNow();
    const failed = responses.filter((response) => !response.ok);
    if (failed.length) {
      const refusals = await Promise.all(
        failed.map(async (response) => ({ status: response.status, ...(await readRefusal(response)) })),
      );
      if (refusals.some((facts) => facts.expired)) return expireNow();
      refusal = refusals.find((facts) => facts.status === 403)?.code ?? null;
    } else {
      bodies = await Promise.all(responses.map((response): Promise<unknown> => response.json()));
      payload = tilesFrom(dataset, bodies[0], bodies[1]);
    }
  } catch {
    payload = null;
  }
  if (sequence !== view.tiles.sequence) return;
  // Keep recent rows and the empty practice list on the same owner scope as the counts.
  if (payload && dataset === "clients") view.tiles.base = listPayload(bodies?.[0], dataset);
  if (refusal) view.tiles.base = null;
  Object.assign(view.tiles, {
    status: payload ? "ready" : "error",
    payload: refusal ? null : (payload ?? previous),
    refusal,
    ...(payload && { at: new Date().toISOString() }),
  });
  if (dataset !== view.dataset) return;
  // The new and edit forms list the categories; a vendor tab may open before the list that usually carries them.
  const vendors = vendorSummary(payload);
  if (vendors && dataset === "vendors")
    view.facets = { categories: vendors.categories.map(({ slug, label }) => ({ slug, label })), ...view.facets };
  if (dataset === "vendors") renderVendorTerritories();
  renderTabs();
  renderTableFilters(view.list.payload);
  if (showsTiles(presentQuery())) renderList();
  // A category's name may arrive after its list.
  else renderScope();
}

function paintList(html: Child, { busy = false } = {}) {
  if (dom.list) dismissCardQuickMenu(dom.list);
  const activeId = dom.list?.contains(document.activeElement) ? document.activeElement?.id : null;
  if (dom.list) dom.list.replaceChildren(fragment(html));
  syncPaneToggle();
  if (dom.listRegion) dom.listRegion.setAttribute("aria-busy", busy ? "true" : "false");
  if (!activeId) return;
  // A repaint must not drop the reader's keyboard place. The same row is
  // preferred; when that row is genuinely gone, the results summary takes focus
  // so the next Tab continues from the list rather than from the page top.
  focusWithoutScrolling(dom.list?.querySelector(`#${CSS.escape(activeId)}`) || dom.summary);
}

function renderEmpty(phase: string) {
  paintList(
    el(
      "li",
      { class: "record-empty" },
      el("p", { class: "empty-title" }, emptyCopy(presentDataset(), phase)),
      hasActiveFilters(presentQuery())
        ? el("button", { type: "button", class: "v2-btn v2-btn--secondary", "data-chip": "all" }, "Clear filters")
        : "",
    ),
  );
}

let pagerObserver: IntersectionObserver | null = null;

function renderPager(payload: ListPayload) {
  const sentinel = required<HTMLElement>("#scrollSentinel");
  sentinel.hidden = Number(view.loadedPageCount) >= payload.page_count;
  // A page can end inside its frame, where the sentinel never stops intersecting, so it is watched afresh.
  if (!sentinel.hidden) {
    pagerObserver?.unobserve(sentinel);
    pagerObserver?.observe(sentinel);
  }
}

async function loadMore() {
  if (
    view.query?.tab ||
    view.loadingMore ||
    view.failedPage ||
    view.list.status !== "ready" ||
    Number(view.loadedPageCount) >= Number(view.list.payload?.page_count)
  )
    return;
  const operation = {};
  view.loadingMore = operation;
  const epoch = view.list.sequence;
  const query = { ...presentQuery(), page: Number(view.loadedPageCount) + 1 };
  renderList();
  try {
    const response = await readListRequest(listRequestUrl(query));
    if (response.status === 401) return expireNow();
    const body: unknown = response.ok ? await response.json() : null;
    if (epoch !== view.list.sequence) return;
    const payload = listPayload(body, view.dataset);
    if (!payload || !echoesQuery(payload, query) || payload.total !== view.list.payload?.total)
      throw new Error("Page unavailable");
    const loaded = present(view.loadedRows, "loaded rows");
    const ids = new Set(loaded.map((row) => row.id));
    if (payload.rows.some((row) => ids.has(row.id))) throw new Error("Page overlap");
    loaded.push(...payload.rows);
    view.loadedPageCount = Number(view.loadedPageCount) + 1;
  } catch {
    if (epoch === view.list.sequence) view.failedPage = query.page;
  } finally {
    if (view.loadingMore === operation) {
      view.loadingMore = null;
      renderList();
    }
  }
}

let unmountRenewals: (() => void) | null | undefined;
async function showRenewals() {
  try {
    const { mountClientRenewals } = await import("../client-anniversaries.tsx");
    if (!dom.renewals.hidden && !unmountRenewals && !view.signedOut)
      // Renewals asks by path, which is all sessionFetch takes.
      unmountRenewals = mountClientRenewals(dom.renewals, sessionFetch as typeof fetch);
  } catch (error) {
    reportDirectoryFailure("open renewals", error);
    dom.renewals.textContent = "Couldn’t load renewals. Reload Clients to try again.";
  }
}

function paintListRefusal(phase: "unauthorized" | "unavailable", code: DirectoryView["list"]["code"]) {
  const signedOut = phase === "unauthorized";
  dom.summary.textContent = signedOut ? "Signed out" : "Nothing loaded";
  // The count already says "Nothing loaded"; the status line stays blank instead of repeating it.
  dom.observedAt.textContent = signedOut ? "Session ended" : "";
  renderNotices([]);
  paintList(
    el(
      "li",
      { class: "record-empty", role: "alert" },
      el("p", { class: "empty-title" }, signedOut ? "Your session has ended" : "This did not load"),
      el("p", { class: "empty-copy" }, refusalCopy(code || (signedOut ? "AUTHENTICATION_REQUIRED" : "INTERNAL_ERROR"))),
      signedOut
        ? el(
            "a",
            {
              class: "v2-btn v2-btn--secondary",
              href: `/auth/login?return_to=${encodeURIComponent(currentHref())}`,
            },
            "Sign in",
          )
        : directoryReloadButton("list"),
    ),
  );
}

function listNotices() {
  if (view.failedPage || view.refreshFailed) {
    const title = view.failedPage ? "Could not load more" : "Could not refresh";
    const copy = view.failedPage ? "" : "Showing the last loaded list.";
    // eslint-disable-next-line no-restricted-syntax -- Business notice metadata only; 0 automatic attempts, and any retry requires a fresh user action.
    return [{ kind: "unavailable", title, copy, retry: true }];
  }
  return view.loadingMore ? [{ kind: "loading", title: "Loading more…", copy: "" }] : [];
}

function emptyListKind(payload: ListPayload, query: ReturnType<typeof presentQuery>) {
  return payload.out_of_range ? "out-of-range" : hasActiveFilters(query) ? "empty-no-matches" : "empty-no-records";
}

function openTab(tab: string | undefined, ownTab: boolean, tiles: boolean) {
  return ownTab ? tab : tiles ? "tiles" : "list";
}

function renderList() {
  const { list } = view;
  const dataset = presentDataset();
  const query = presentQuery();
  renderVendorTerritories();
  const anniversaries = query.tab === "anniversaries" && !view.signedOut;
  const enteringAnniversaries = anniversaries && dom.anniversaries.hidden !== false;
  const renewals = query.tab === "renewals" && !view.signedOut;
  const tiles = showsTiles(query) && !view.signedOut;
  document.body.dataset.directoryTab = openTab(query.tab, anniversaries || renewals, tiles);
  dom.listRegion.hidden = anniversaries || renewals || tiles;
  dom.renewals.hidden = !renewals;
  dom.anniversaries.hidden = !anniversaries;
  dom.vendorTiles.hidden = !tiles;
  if (renewals) {
    renderScope();
    dom.summary.textContent = "";
    dom.observedAt.textContent = "";
    renderNotices([]);
    return void showRenewals();
  }
  unmountRenewals?.();
  unmountRenewals = null;
  if (anniversaries) {
    renderScope();
    dom.summary.textContent = "";
    renderNotices([]);
    return void mountAnniversaries(enteringAnniversaries);
  }
  if (tiles) return renderTiles();
  const phase = listPhase({
    status: list.status,
    payload: list.payload,
    query,
    dataset,
    signedOut: view.signedOut,
    now: Date.now,
  });
  view.freshnessKey = list.payload ? freshnessSignature(list.payload, dataset, Date.now) : null;

  renderScope();
  if (phase === "loading") {
    dom.summary.textContent = "Checking…";
    dom.observedAt.textContent = "Checking…";
    renderNotices([]);
    paintList(
      Array.from({ length: 8 }, () =>
        el(
          "li",
          { class: "record-skeleton" },
          el("span", { class: "skeleton-line" }),
          el("span", { class: "skeleton-line short" }),
        ),
      ),
      { busy: true },
    );
    return;
  }

  if (phase === "unauthorized" || phase === "unavailable") return paintListRefusal(phase, list.code);

  const payload = present(list.payload, "list payload");
  dom.observedAt.textContent = updatedLabel(payload.source.observed_at, BUSINESS_TIME_ZONE);
  dom.summary.textContent = `${payload.total} ${(payload.total === 1 ? DATASET_SINGULAR[dataset] : DATASET_LABEL[dataset]).toLowerCase()}`;
  renderNotices(listNotices());

  renderTableFilters(payload);
  const stages = chosenRelationships(query);
  const rows = (view.loadedRows || payload.rows).filter(
    (row) =>
      inVendorMarket(row, query.market) &&
      (!stages.length || !holdsWholeList(payload) || stages.includes(vendorRelationship(row).key)),
  );
  // Inside one category the scope bar already names the only Type group.
  const oneGroup = dataset === "vendors" && query.group === "type" && (query.category || query.no_category);
  if (rows.length === 0) {
    renderEmpty(emptyListKind(payload, query));
  } else {
    paintList([
      headHtml(dataset),
      groupRows(dataset, rows, String(query.group)).map((group) => [
        oneGroup ? "" : groupHtml(group),
        group.rows.map((row) => rowHtml(dataset, row, view.recordId)),
      ]),
    ]);
  }
  renderPager(payload);
}

// -------------------------------------------------------------------- tiles
//
// Each directory opens on its tiles: Vendors one per category plus All vendors, Clients one per kind of practice
// plus All and National accounts. A tile opens its list under a scope bar that leads back to the tiles; a vendor
// list's bar also holds the stage chips, so several stages can be shown at once.

const tilesPlace = () => {
  const query = presentQuery();
  return {
    ...defaultQuery(presentDataset()),
    scope: query.scope,
    owner: query.owner,
    group: query.group,
  };
};
const stageOrder = Object.keys(RELATIONSHIP_WORDS);
const clientStages = Object.keys(CLIENT_STAGE_WORDS);
const clientStagePlurals: Record<string, string> = {
  open_deal: "Open deals",
  past_client: "Past clients",
  no_deal_yet: "No deal yet",
};

// A client stage's mark, drawn like a vendor's relationship mark so each word matches its strip segment by shape too.
const CLIENT_STAGE_MARKS: Record<string, () => SVGElement> = {
  open_deal: () => svg("circle", { cx: 6, cy: 6, r: 5.4, fill: "currentColor" }),
  past_client: () => svg("rect", { x: 1.2, y: 1.2, width: 9.6, height: 9.6, rx: 1.6, fill: "currentColor" }),
  no_deal_yet: () =>
    svg("circle", {
      cx: 6,
      cy: 6,
      r: 4.7,
      fill: "currentColor",
      "fill-opacity": 0.18,
      stroke: "currentColor",
      "stroke-width": 1.6,
      "stroke-dasharray": "2.2 2.2",
    }),
};
const clientStageShape = (key: string) =>
  svg(
    "svg",
    { class: "rel-shape", viewBox: "0 0 12 12", "aria-hidden": "true" },
    present(CLIENT_STAGE_MARKS[key], `client stage ${key}`)(),
  );

/** A tile's mix: a proportional strip for the eye, then each part's shape and count in words. */
function tileMixHtml(tile: VendorTile | ClientTileCard) {
  const vendors = "relationship" in tile;
  const counts = "relationship" in tile ? tile.relationship : tile.mix;
  const parts = (vendors ? stageOrder : clientStages).filter((key) => Number(counts[key]) > 0);
  const kind = vendors ? "data-relationship" : "data-client-stage";
  const strip = el(
    "span",
    { class: "vendor-tile-strip", "aria-hidden": "true" },
    parts.map((key) => el("span", { [kind]: key, "data-share": counts[key] })),
  );
  if ("relationship" in tile) {
    const { pipeline, held } = vendorTileMix(tile.relationship);
    const entry = ({ key, n }: { key: string; n: number }) =>
      el(
        "li",
        { "data-relationship": key, "data-empty": n === 0 ? "" : null },
        relationshipShape(key),
        el("span", { class: "vendor-tile-n" }, n),
        " ",
        RELATIONSHIP_WORDS[key],
      );
    return [
      strip,
      el("ul", { class: "vendor-tile-mix", "aria-label": "By stage" }, tile.count > 0 ? pipeline.map(entry) : []),
      held.length
        ? el("ul", { class: "vendor-tile-held", "aria-label": "Not rated, parked or avoided" }, held.map(entry))
        : null,
    ];
  }
  const stageWords: Record<string, string> = CLIENT_STAGE_WORDS;
  return [
    strip,
    el(
      "ul",
      { class: "vendor-tile-mix", "aria-label": "By stage" },
      parts.map((key) =>
        el(
          "li",
          { [kind]: key },
          clientStageShape(key),
          el("span", { class: "vendor-tile-n" }, counts[key]),
          " ",
          (counts[key] === 1 ? stageWords : clientStagePlurals)[key],
        ),
      ),
    ),
  ];
}

function recentClients(rows: readonly DirectoryRow[]) {
  return el(
    "section",
    { class: "recent-clients", "aria-labelledby": "recentClientsTitle" },
    el("h2", { id: "recentClientsTitle" }, "Recently updated clients"),
    rows.slice(0, 8).map((row) => {
      const category = CLIENT_TILE_LABEL[String(clientTile(row))] ?? row.vertical;
      const location = [row.city, row.state].filter(Boolean).join(", ");
      return el(
        "a",
        { href: viewHref(presentQuery(), row.id) },
        el("span", { class: "row-name" }, row.name),
        el("span", null, [category, location, row.recorded_status_label].filter(Boolean).join(" · ")),
      );
    }),
  );
}

function renderTiles() {
  const vendors = view.dataset === "vendors";
  const summary = directoryTileCounts();
  dom.vendorTiles.setAttribute("aria-label", vendors ? "Vendor categories" : "Client categories");
  dom.vendorScope.hidden = true;
  dom.listRegion.setAttribute("aria-busy", "false");
  syncPaneToggle();
  renderNotices([]);
  if (!summary) {
    const failed = view.tiles.status === "error";
    dom.summary.textContent = failed ? "Nothing loaded" : "Checking…";
    dom.observedAt.textContent = "";
    const content = failed
      ? el(
          "div",
          { class: "record-empty", role: "alert" },
          el("p", { class: "empty-title" }, "This did not load"),
          directoryReloadButton("tiles", "Try again", "v2-btn v2-btn--secondary"),
        )
      : el(
          "ul",
          { class: "vendor-tile-grid", "aria-busy": "true" },
          Array.from({ length: 6 }, () =>
            el(
              "li",
              { class: "vendor-tile vendor-tile-skeleton" },
              el("span", { class: "skeleton-line" }),
              el("span", { class: "skeleton-line short" }),
            ),
          ),
        );
    dom.vendorTiles.replaceChildren(fragment(content));
    return;
  }
  const vendorCounts = vendorSummary(summary);
  const tiles: (VendorTile | ClientTileCard)[] = vendorCounts
    ? vendorTiles(vendorCounts)
    : clientTiles(present(clientCounts(summary), "client counts"));
  const all = present(tiles[0], "first tile").count;
  const dataset = presentDataset();
  dom.summary.textContent = `${all} ${(all === 1 ? DATASET_SINGULAR : DATASET_LABEL)[dataset].toLowerCase()}`;
  dom.observedAt.textContent = view.tiles.at ? updatedLabel(view.tiles.at, BUSINESS_TIME_ZONE) : "";
  const focused = document.activeElement?.closest<HTMLElement>("#vendorTiles [data-tile]")?.dataset.tile;
  const tileItem = (tile: VendorTile | ClientTileCard) =>
    el(
      "li",
      null,
      el(
        "a",
        { class: "vendor-tile", href: viewHref({ ...tilesPlace(), ...tile.place }), "data-tile": tile.key },
        el(
          "span",
          { class: "vendor-tile-head" },
          el("h2", { class: "vendor-tile-name" }, tile.label),
          el("span", { class: "vendor-tile-count" }, tile.count),
        ),
        tileMixHtml(tile),
      ),
    );
  const { populated, empty } = vendors ? { populated: tiles, empty: [] } : splitClientTiles(tiles);
  const content = fragment(el("ul", { class: "vendor-tile-grid" }, populated.map(tileItem)));
  if (empty.length) {
    content.append(el("ul", { class: "client-tiles-empty", "aria-label": "Empty categories" }, empty.map(tileItem)));
  }
  if (!vendors) {
    const { rows } = present(view.tiles.base, "tile base");
    if (rows.length) content.append(recentClients(rows));
  }
  if (vendors && vendorCounts && vendorsInSeveralCategories(vendorCounts)) {
    content.append(el("p", { class: "vendor-tiles-note" }, "Some vendors are in more than one category."));
  }
  if (sameChildren(dom.vendorTiles, content)) return;
  dom.vendorTiles.replaceChildren(content);
  for (const share of dom.vendorTiles.querySelectorAll<HTMLElement>("[data-share]"))
    share.style.setProperty("--share", share.dataset.share ?? null);
  if (focused) focusWithoutScrolling(dom.vendorTiles.querySelector(`[data-tile="${CSS.escape(focused)}"]`));
}

/** The open list's name: its category or tile, No category, or the whole directory. */
function scopeTitle({ dataset, category, no_category, tile }: ViewQuery) {
  if (dataset === "clients") return CLIENT_TILE_LABEL[String(tile)] ?? "All clients";
  if (no_category) return "No category";
  if (!category) return "All vendors";
  const categories =
    vendorSummary(directoryTileCounts())?.categories ??
    // Vendor facets list each category as a slug and its label.
    (view.facets.categories as { slug: string; label: string }[] | undefined) ??
    [];
  return categories.find(({ slug }) => slug === category)?.label ?? "Category";
}

/** The tile the open list came from, for focus on the way back. */
const scopeTile = ({ dataset, category, no_category, tile }: ViewQuery) =>
  (dataset === "clients" ? tile : category || (no_category && "no_category")) || "all";

/** The open list's vendors before any stage is chosen, once every vendor in it is read. */
function scopeRows() {
  const payload = ["ready", "refreshing"].includes(view.list.status) ? view.list.payload : null;
  return payload && holdsWholeList(payload)
    ? payload.rows.filter((row) => inVendorMarket(row, presentQuery().market))
    : null;
}

const stageChip = (key: string, label: Child, on: boolean, count: number | null | undefined = null) =>
  el(
    "button",
    {
      type: "button",
      class: "stage-chip",
      "data-stage": key,
      "aria-pressed": String(on),
      ...(key && { "data-relationship": key }),
    },
    key ? relationshipShape(key) : "",
    label,
    count === null ? "" : el("span", { class: "v2-count" }, count),
  );

function stageChipsHtml(rows: readonly DirectoryRow[], chosen: string[]) {
  const counts = relationshipCounts(rows);
  return el(
    "div",
    { class: "stage-chips", role: "group", "aria-label": "Stages" },
    stageChip("", "All stages", !chosen.length),
    stageOrder
      .filter((key) => Number(counts[key]) > 0 || chosen.includes(key))
      .map((key) => stageChip(key, RELATIONSHIP_WORDS[key], chosen.includes(key), counts[key])),
  );
}

/** Where focus was in the scope bar, so a redraw can put it back. */
function scopeFocus() {
  const active = dom.vendorScope.contains(document.activeElement) ? document.activeElement : null;
  if (!active) return null;
  const { stage } = datasetOf(active);
  if (stage !== undefined) return `[data-stage="${CSS.escape(stage)}"]`;
  return active.matches("[data-tiles-back]") ? "[data-tiles-back]" : "#vendorScopeTitle";
}

/** A client list's count, once its answer is on screen. */
function clientScopeCount() {
  const payload = ["ready", "refreshing"].includes(view.list.status) ? view.list.payload : null;
  return payload ? el("span", { class: "v2-count" }, payload.total) : "";
}

/** Keep the stage chip bar's scroll position across DOM replacement and reveal the active chip when selection changes. */
function syncStageChipScroll(bar: HTMLElement | null, unchanged: boolean, prevScroll: number, focus: string | null) {
  if (!bar || unchanged) return;
  bar.scrollLeft = prevScroll;
  const focusTarget = focus ? dom.vendorScope.querySelector<HTMLElement>(focus) : null;
  const activeChip =
    focusTarget?.closest(".stage-chips") === bar
      ? focusTarget
      : bar.querySelector<HTMLElement>('.stage-chip[aria-pressed="true"]');
  if (activeChip) revealHorizontalChild(bar, activeChip, 8);
}

/** The open list's scope: back to the tiles, its name and count, and a vendor list's stage chips once every vendor in it is read. */
function renderScope() {
  const query = presentQuery();
  const vendors = view.dataset === "vendors";
  const show = !showsTiles(query) && !view.signedOut && (vendors || !query.tab);
  dom.vendorScope.hidden = !show;
  if (!show) return;
  const rows = vendors ? scopeRows() : null;
  const chosen = chosenRelationships(query);
  const shown = rows?.filter((row) => !chosen.length || chosen.includes(vendorRelationship(row).key)).length;
  const focus = scopeFocus();
  const count = vendors ? (rows ? el("span", { class: "v2-count" }, shown) : "") : clientScopeCount();
  const content = fragment([
    el(
      "div",
      { class: "vendor-scope-head" },
      el(
        "a",
        { class: "v2-btn v2-btn--quiet vendor-scope-back", href: viewHref(tilesPlace()), "data-tiles-back": "" },
        icon("left"),
        "Categories",
      ),
      el("h2", { class: "vendor-scope-title", id: "vendorScopeTitle", tabindex: "-1" }, scopeTitle(query), count),
    ),
    rows ? stageChipsHtml(rows, chosen) : "",
  ]);
  const prevScroll = dom.vendorScope.querySelector(".stage-chips")?.scrollLeft ?? 0;
  const unchanged = sameChildren(dom.vendorScope, content);
  if (!unchanged) dom.vendorScope.replaceChildren(content);
  syncStageChipScroll(dom.vendorScope.querySelector<HTMLElement>(".stage-chips"), unchanged, prevScroll, focus);
  if (!unchanged && focus)
    focusWithoutScrolling(dom.vendorScope.querySelector(focus) ?? dom.vendorScope.querySelector("#vendorScopeTitle"));
}

// Closing anniversaries is its own read and table, mounted once into its tab and read again on each return, so a
// hold or finished check-in since the last visit takes its drafts away. The footer says when its rows last
// settled, since the shared list read that usually stamps it never runs here.
let anniversariesMounted = false;
let anniversariesPanel: { refresh(): void } | null = null;
let anniversariesFreshness = "Checking…";
function mountAnniversaries(entering: boolean) {
  dom.observedAt.textContent = anniversariesFreshness;
  if (anniversariesMounted) return void (entering && anniversariesPanel?.refresh());
  anniversariesMounted = true;
  let reading = true;
  new MutationObserver(() => {
    const busy = dom.anniversaries.querySelector(".anniversary-body")?.getAttribute("aria-busy");
    if (busy === "true") reading = true;
    if (busy !== "false" || !reading) return;
    reading = false;
    anniversariesFreshness = dom.anniversaries.querySelector('[role="alert"]')
      ? ""
      : updatedLabel(new Date().toISOString(), BUSINESS_TIME_ZONE);
    if (document.body.dataset.directoryTab === "anniversaries") dom.observedAt.textContent = anniversariesFreshness;
  }).observe(dom.anniversaries, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-busy"] });
  import("../client-anniversaries.tsx").then(
    ({ mountClientAnniversaries }) => {
      anniversariesPanel = mountClientAnniversaries(dom.anniversaries);
    },
    (error: unknown) => {
      anniversariesMounted = false;
      reportDirectoryFailure("open closing anniversaries", error);
    },
  );
}

/** One grouped engine read names every national account, its owner and its location counts for this owner chip. */
async function loadAccounts() {
  const { owner } = presentQuery();
  const sequence = ++view.accounts.sequence;
  if (view.accounts.key !== owner) view.accounts.list = null;
  Object.assign(view.accounts, { key: owner, status: view.accounts.list ? "refreshing" : "loading" });
  let list: ReturnType<typeof accountsFrom> = null;
  try {
    const response = await fetchRead(accountCountsUrl(owner), {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    if (response.status === 401) return expireNow();
    if (response.ok) list = accountsFrom(await response.json());
  } catch {
    list = null;
  }
  if (sequence !== view.accounts.sequence) return;
  Object.assign(view.accounts, { status: list ? "ready" : "error", list });
  renderTableFilters(view.list.payload);
}

// ------------------------------------------------------------- the record
//
// A record opens in one pane: docked beside the table from a small window up,
// moved into a bottom sheet over the list on a phone, and the whole sheet as its
// full page. The phone sheet is a modal dialog, so the browser keeps focus
// inside it; closing either returns focus to the row that opened it.

let paneMode: "sheet" | "pane" | null = null;

function syncPaneToggle() {
  dom.paneToggle.disabled = !view.recordId && !listNode().querySelector("a.record-row");
}

function panelIsModal() {
  return Boolean(view.recordId) && view.recordView !== "page" && phoneWidth.matches;
}

function applyPanelModality() {
  if (!dom.panel) return;
  const open = Boolean(view.recordId);
  const pageMode = open && view.recordView === "page";
  const modal = panelIsModal();
  if (pageMode) document.body.dataset.recordView = "page";
  else delete document.body.dataset.recordView;
  document.body.toggleAttribute("data-card-open", open && !modal && !pageMode);
  document.body.classList.toggle("record-open", modal);
  dom.panel.hidden = !open;
  dom.paneToggle.setAttribute("aria-expanded", String(open));
  syncPaneToggle();
  const mode = open ? (modal ? "sheet" : "pane") : null;
  if (mode === paneMode) return;
  const sheetOpen = paneMode === "sheet";
  paneMode = mode;
  if (mode === "sheet") {
    dom.sheet.append(dom.panel);
    dom.sheet.showModal();
  } else {
    if (sheetOpen) dom.sheet.close();
    if (dom.panel.parentElement === dom.sheet) dom.sheet.before(dom.panel);
  }
}

function clientNote({ notes, record_links }: DirectoryRecord) {
  const note = clientNoteText(notes);
  if (!note) return "";
  return el(
    "section",
    { class: "record-section client-note" },
    el("h3", null, "Notes"),
    el("p", { class: "entry-detail" }, linkedRecordNodes(document, note, record_links)),
    el(
      "details",
      { class: "record-details", "data-details-key": "notes" },
      el("summary", null, el("span", null, "More"), el("span", null, "Less")),
    ),
  );
}

const COPY_LINK_DONE = "Link copied";
const COPY_LINK_FAILED = "Could not copy link. Copy the address from your browser.";

let copyLinkTimer: ReturnType<typeof setTimeout> | null = null;

// The drawer's own status line: visible with the menu closed and with the page behind the drawer inert.
function setPanelStatus(text: string) {
  if (copyLinkTimer !== null) clearTimeout(copyLinkTimer);
  copyLinkTimer = null;
  if (dom.panelStatus) dom.panelStatus.textContent = text;
}

function recordActionsHtml() {
  const copy = el(
    "button",
    { type: "button", class: "action secondary-action", "data-copy-record-link": "" },
    "Copy link",
  );
  const opening = partyEditor?.actionsHtml().includes("data-party-edit disabled");
  return el(
    "div",
    { class: "party-record-actions" },
    partyEditor
      ? [
          el(
            "button",
            { type: "button", class: "action secondary-action", "data-party-edit": "", disabled: opening ? "" : null },
            opening ? "Opening…" : "Edit",
          ),
          el("button", { type: "button", class: "action secondary-action", "data-party-link": "" }, "Link to someone"),
        ]
      : null,
    copy,
  );
}

const recordLink = (dataset: string | null, id: string) =>
  `${location.origin}/${dataset}?record=${encodeURIComponent(id)}`;

async function copyRecordLink() {
  const dataset = view.dataset;
  const recordId = view.recordId;
  if (!dataset || !recordId) return;
  setPanelStatus("");
  const url = recordLink(dataset, recordId);
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    if (view.dataset === dataset && view.recordId === recordId) setPanelStatus(COPY_LINK_FAILED);
    return;
  }
  if (view.dataset !== dataset || view.recordId !== recordId) return;
  setPanelStatus(COPY_LINK_DONE);
  // eslint-disable-next-line no-restricted-syntax -- Single 2 s status, cleared on the next copy, record change or close.
  copyLinkTimer = setTimeout(() => setPanelStatus(""), 2000);
}

/** The header's status, owner, relationship and record actions; empty while nothing has loaded. */
function paintPanelHead(meta: Child = "", actions: Child = "", relationship: Child = "") {
  setPanelStatus(view.saveNotice.id === view.recordId ? view.saveNotice.text : "");
  if (dom.panelMeta) dom.panelMeta.replaceChildren(fragment(meta));
  if (dom.panelActions) dom.panelActions.replaceChildren(fragment(actions));
  dom.panelRelationship.replaceChildren(fragment(relationship));
  dom.panelRelationship.hidden = !relationship;
  dom.panelTitle?.removeAttribute("title");
  dom.panelTitle?.removeAttribute("data-relationship");
}

/** The record actions on a phone and the relationship choices open as menus; one closes once a choice is made. */
function closePanelMenu() {
  dom.panel?.querySelector<HTMLElement>(":popover-open")?.hidePopover();
}

const LEVEL_CHOICES: [string, number | null][] = [
  ...RELATIONSHIP_LEVELS.map((key, level): [string, number | null] => [key, level]).reverse(),
  ["not_rated", null],
];
const RULING_VERB: Record<"parked" | "avoid", string> = { parked: "Park", avoid: "Avoid" };

/**
 * The relationship as a button whose menu changes it. Its choices wait for the
 * stored relationship, which names what a save changes; without party saves the
 * relationship is a word, as it is on the row.
 */
function relationshipControlHtml(relationship: { key: string; word: string; wantToMeet: boolean }) {
  const shown = [relationshipShape(relationship.key), relationship.word];
  const read = view.role.id === view.recordId;
  const role = read ? view.role.value : null;
  if (!partyEditor || (read && !role)) {
    const label = [
      el("span", { class: "rel-word", "data-relationship": relationship.key }, shown),
      wantToMeetHtml(relationship),
    ];
    return partyEditor
      ? [
          label,
          el("span", { role: "alert" }, "Could not load the relationship."),
          directoryReloadButton("relationship", "Try again"),
        ]
      : label;
  }
  const item = (attrs: Record<string, string | boolean>, label: Child, current = false) =>
    el(
      "button",
      { type: "button", class: "rel-choice", ...attrs, ...(current ? { "aria-current": "true" } : null) },
      label,
    );
  const choices = [
    ...LEVEL_CHOICES.map(([key, level]) =>
      item(
        { "data-rel-level": String(level), "data-relationship": key },
        [relationshipShape(key), RELATIONSHIP_WORDS[key]],
        key === relationship.key,
      ),
    ),
    el("hr", null),
    ...Object.entries(RULING_VERB).map(([ruling, verb]) =>
      item(
        { "data-rel-ruling": ruling, "data-relationship": ruling },
        [relationshipShape(ruling), verb, "…"],
        ruling === relationship.key,
      ),
    ),
    relationship.key === "avoid"
      ? ""
      : [el("hr", null), item({ "data-rel-target": "", "aria-pressed": role?.is_target === true }, "Want to meet")],
  ];
  const reason =
    role?.disposition && role.disposition_reason ? el("span", { class: "rel-reason" }, role.disposition_reason) : "";
  const ask = el(
    "form",
    { class: "rel-reason-form", hidden: "" },
    el("label", { for: "relReason" }),
    el("textarea", { id: "relReason", rows: "3", required: "", maxlength: "500" }),
    el(
      "div",
      { class: "rel-reason-actions" },
      el("button", { type: "button", class: "action secondary-action", "data-rel-cancel": "" }, "Cancel"),
      el("button", { type: "submit", class: "action primary-action" }),
    ),
  );
  return [
    el(
      "button",
      {
        type: "button",
        class: "rel-button",
        "data-relationship": relationship.key,
        popovertarget: "relationshipMenu",
        ...(role ? null : { disabled: "" }),
      },
      shown,
      el("span", { class: "rel-caret", "aria-hidden": "true" }, "▾"),
      el("span", { class: "visually-hidden" }, ", change relationship"),
    ),
    wantToMeetHtml(relationship),
    reason,
    el(
      "div",
      { class: "rel-menu", id: "relationshipMenu", popover: "" },
      el("div", { class: "rel-choices" }, choices),
      ask,
    ),
  ];
}

/** Park and Avoid ask why before they save: the menu shows that one question until it next opens. */
function showRulingQuestion(ruling: "parked" | "avoid" | null) {
  const menu = present(panelNode().querySelector("#relationshipMenu"), "#relationshipMenu");
  const form = present(menu.querySelector("form"), "relationship form");
  present(menu.querySelector<HTMLElement>(".rel-choices"), ".rel-choices").hidden = Boolean(ruling);
  form.hidden = !ruling;
  if (!ruling) return form.reset();
  form.dataset.relReason = ruling;
  present(form.querySelector("label"), "relationship label").textContent =
    `Why ${RULING_VERB[ruling].toLowerCase()} ${withoutRecordCodes(view.record.payload?.record?.name ?? "")}?`;
  present(form.querySelector("[type=submit]"), "relationship submit").textContent = RULING_VERB[ruling];
  focusWithoutScrolling(form.querySelector("textarea"));
}

async function chooseRelationship(choice: RelationshipChoice) {
  const role = view.role.id === view.recordId ? view.role.value : null;
  closePanelMenu();
  focusWithoutScrolling(dom.panelRelationship.querySelector(".rel-button"));
  if (!role || !partyEditor) return;
  view.saveNotice = { id: null, text: "" };
  setPanelStatus("Saving…");
  const problem = await partyEditor.setRelationship(role, choice);
  view.saveNotice = { id: view.recordId, text: problem ?? "" };
  setPanelStatus(view.saveNotice.text);
}

async function loadRole(id: string | null, ruling: string | null = null) {
  if (!partyEditor || view.dataset !== "vendors" || view.record.status !== "ready") return;
  const sequence = view.record.sequence;
  if (view.role.id === id && !view.role.value) {
    view.role = { id: null, value: null };
    renderRecordPanel();
  }
  const value = await partyEditor.vendorRole();
  if (view.recordId !== id || !acceptsResponse(view.record.sequence, sequence)) return;
  view.role = { id, value };
  renderRecordPanel();
  if (ruling && value && value.disposition !== ruling) {
    dom.panelRelationship.querySelector<HTMLElement>(".rel-button")?.click();
    showRulingQuestion(isRuling(ruling) ? ruling : null);
  }
}

let vendorSharedNote: (SharedNote & { id: string; actor: string }) | null | undefined;
let panelSinceLastVisit: {
  key: string;
  handle: ReturnType<typeof MountSinceLastVisit> | null;
} | null = null;
let panelSinceLastVisitGen = 0;

function disposeSinceLastVisit() {
  ++panelSinceLastVisitGen;
  panelSinceLastVisit?.handle?.dispose();
  panelSinceLastVisit = null;
  if (dom.panelSinceLastVisit) {
    dom.panelSinceLastVisit.replaceChildren();
    dom.panelSinceLastVisit.hidden = true;
  }
}

function syncSinceLastVisit(recordId: string | null) {
  const host = dom.panelSinceLastVisit;
  const session = privateSession();
  if (
    !host ||
    !session?.engineSignIn ||
    session.revoked ||
    view.signedOut ||
    dom.panel?.hidden ||
    !recordId ||
    !UUID.test(recordId ?? "")
  ) {
    disposeSinceLastVisit();
    return;
  }
  const recordKind = view.dataset === "vendors" ? "vendor" : "client";
  const mode = view.recordView === "page" ? "overview" : "beside";
  const key = `${recordKind}:${recordId}`;
  if (panelSinceLastVisit?.key === key) {
    panelSinceLastVisit.handle?.update({ mode, visible: !panelNode().hidden, readOnly: Boolean(session.readOnly) });
    return;
  }
  disposeSinceLastVisit();
  const gen = ++panelSinceLastVisitGen;
  panelSinceLastVisit = { key, handle: null };
  void import("../since-last-visit.tsx")
    .then(({ mountSinceLastVisit }) => {
      if (
        gen !== panelSinceLastVisitGen ||
        session.revoked ||
        view.signedOut ||
        dom.panel?.hidden ||
        view.recordId !== recordId
      )
        return;
      host.hidden = false;
      panelSinceLastVisit = {
        key,
        handle: mountSinceLastVisit(host, {
          recordKind,
          recordId,
          mode,
          visible: !panelNode().hidden,
          readOnly: Boolean(session.readOnly),
          request: sessionFetch,
        }),
      };
    })
    .catch((error: unknown) => {
      if (gen !== panelSinceLastVisitGen || session.revoked) return;
      host.hidden = true;
      reportDirectoryFailure("open visit history", error);
    });
}

window.addEventListener("doctorcre-session-invalidated", disposeSinceLastVisit);

function paintPanelSignedOut() {
  disposeSinceLastVisit();
  if (dom.panelTitle) dom.panelTitle.textContent = "Your session has ended";
  if (dom.panelBody) {
    dom.panelBody.replaceChildren(
      fragment([
        el("p", { class: "attention-copy" }, refusalCopy("AUTHENTICATION_REQUIRED")),
        el(
          "a",
          { class: "action primary-action", href: `/auth/login?return_to=${encodeURIComponent(currentHref())}` },
          "Sign in",
        ),
      ]),
    );
  }
}

function paintPanelLoading() {
  disposeSinceLastVisit();
  if (dom.panelTitle) dom.panelTitle.textContent = "Opening…";
  if (dom.panelBody)
    dom.panelBody.replaceChildren(
      fragment([
        el("p", { class: "attention-copy" }, "Opening this record."),
        el("div", { class: "skeleton-line" }),
        el("div", { class: "skeleton-line short" }),
      ]),
    );
}

function paintPanelUnavailable(code: DirectoryView["record"]["code"]) {
  disposeSinceLastVisit();
  const unavailableTitle =
    code === "RECORD_NOT_FOUND"
      ? "Not here"
      : code === "AUTHORIZATION_REFUSED" || code === "TENANT_SCOPE_REFUSED"
        ? "Record unavailable"
        : "This did not load";
  if (dom.panelTitle) dom.panelTitle.textContent = unavailableTitle;
  if (dom.panelBody)
    dom.panelBody.replaceChildren(
      fragment([el("p", { class: "attention-copy" }, refusalCopy(code)), directoryReloadButton("record")]),
    );
}

function paintRecordHead(record: DirectoryRecord, vendor: boolean) {
  const owner = ownerPresentation(record);
  const relationship = vendor ? vendorRelationship(record) : null;
  const category = vendor ? recordedCode(record.recorded_category, record.recorded_category_label) : null;
  // A person vendor's firm is the company their contact line names.
  const firm =
    vendor && record.party_kind === "person" ? record.people?.find((person) => person.company)?.company?.name : null;
  paintPanelHead(
    [
      firm ? el("span", null, withoutRecordCodes(firm)) : "",
      category?.resolved ? el("span", null, category.text) : "",
      owner.known
        ? el(
            "span",
            { class: "row-fact" },
            el("span", { class: "fact-label" }, "Owner"),
            " ",
            el("span", { class: "fact-value" }, owner.text),
          )
        : "",
    ],
    recordActionsHtml(),
    relationship ? relationshipControlHtml(relationship) : "",
  );
  return relationship;
}

function paintRecordTitle(record: DirectoryRecord, vendor: boolean, relationship: { key: string } | null) {
  if (dom.panelTitle) {
    const title = vendor ? withoutRecordCodes(record.name) : record.name;
    dom.panelTitle.title = title;
    dom.panelTitle.textContent = title;
  }
  if (relationship) present(dom.panelTitle, "#recordTitle").prepend(fragment(relationshipShape(relationship.key)));
  if (relationship && dom.panelTitle) dom.panelTitle.dataset.relationship = relationship.key;
}

function recordReference(record: DirectoryRecord, vendor: boolean) {
  const ref = recordedValue(record.ref);
  return !vendor && ref.known
    ? el(
        "details",
        { class: "record-details", "data-details-key": "reference" },
        el("summary", null, "Details"),
        el(
          "dl",
          null,
          el("div", { class: "record-field" }, el("dt", null, "Internal reference"), el("dd", null, ref.text)),
        ),
      )
    : "";
}

function recordSectionCards(dataset: DirectoryDataset, record: DirectoryRecord, vendor: boolean) {
  const hiddenFields = [
    "ETL status",
    "What this status means",
    "Version",
    "Vendor reference",
    "Client reference",
    "What they offer",
    "Last touch",
  ];
  // A person vendor's only listed contact is themself, shown under Contacts & offices with their own phone and email.
  if (vendor && record.party_kind === "person" && record.people?.length) hiddenFields.push("Phone", "Mobile", "Email");
  const recordName = withoutRecordCodes(record.name);
  const conversations = vendor ? (record.relationship?.recent_entries ?? []) : [];
  return recordSections(dataset, record)
    .filter(
      (section) =>
        ![
          "About this record",
          "Status on the record",
          "What they offer and need",
          "Introduction notes",
          "Record",
          "Recorded state",
        ].includes(section.title),
    )
    .map((section) => {
      const fields = section.fields.filter(
        (field) =>
          !hiddenFields.includes(field.label) &&
          field.known &&
          (!vendor || field.resolved) &&
          (field.key !== "intro_notes" || !vendorConversationContains(conversations, { summary: field.text })),
      );
      if (!fields.length) return "";
      return el(
        "section",
        { class: "record-section" },
        el("h3", null, section.title),
        el(
          "dl",
          null,
          fields.map((field) => {
            const rawValue = record[field.key];
            const raw = typeof rawValue === "string" ? rawValue : field.text;
            const value = vendor && ["Phone", "Mobile"].includes(field.label) ? phoneLabel(field.text) : field.text;
            const mark = field.resolved ? null : el("span", { class: "unresolved-flag" }, "Not recorded");
            const note = section.title === "Notes" && vendor ? vendorNote(value) : value;
            const body: Child =
              section.title === "Notes"
                ? [
                    el("p", { class: "note-summary" }, shortNote(note)),
                    el(
                      "details",
                      { class: "record-details", "data-details-key": "notes" },
                      el("summary", null, "Details"),
                      el("p", { class: "entry-detail" }, note),
                    ),
                  ]
                : section.title === "Contact" && (field.key === "phone" || field.key === "cell")
                  ? contactPhoneValue(raw, recordName)
                  : section.title === "Contact" && field.key === "email"
                    ? contactEmailValue(raw)
                    : value;
            return el(
              "div",
              { class: `record-field${field.resolved ? "" : " unresolved"}` },
              el("dt", null, field.label),
              el("dd", null, body, mark),
            );
          }),
        ),
      );
    });
}

function crossRoleLinkHtml(dataset: DirectoryDataset, record: DirectoryRecord) {
  const link = crossRoleLink(dataset, record);
  if (!link) return "";
  return el(
    "p",
    { class: "record-cross-role" },
    el("a", { class: "record-cross-role-link", href: link.href, "data-cross-role-link": "" }, link.label),
  );
}

function recordBodyHtml(
  dataset: DirectoryDataset,
  payload: RecordPayload,
  sections: ReturnType<typeof recordSectionCards>,
  referenceDetails: ReturnType<typeof recordReference>,
) {
  const stepSlot =
    partySavesOn() && document.documentElement.hasAttribute("data-home-today-from-engine")
      ? el("section", { class: "record-section", "data-step-slot": "" })
      : "";
  return fragment([
    crossRoleLinkHtml(dataset, payload.record),
    stepSlot,
    dataset === "vendors"
      ? [
          vendorOutreachHtml(payload.record),
          vendorContactsHtml(payload.record),
          conversationsHtml(payload.record),
          el("section", { id: "cardSectionSlot" }),
          partnershipHtml(payload.record),
          vendorClientNeedsHtml(payload.record),
          partySavesOn() && sharedNotesOn()
            ? el("section", { class: "record-section" }, el("h3", null, "Shared activity"), sharedNoteForm(document))
            : "",
        ]
      : [
          el("section", { id: "cardSectionSlot" }),
          el(
            "section",
            { class: "record-section" },
            el(
              "header",
              { class: "client-deal-head" },
              el("h3", null, "Relationships"),
              el(
                "a",
                {
                  class: "relationship-map-link",
                  href: relationshipMapHref(payload.record.party_id ?? payload.record.id),
                },
                "Open full map",
              ),
            ),
          ),
        ],
    el("div", { class: "detail-columns" }, sections),
    dataset === "clients" ? clientNote(payload.record) : "",
    referenceDetails,
    activityHtml(payload.record.id),
    el("p", { class: "observed" }, updatedLabel(payload.source?.observed_at, BUSINESS_TIME_ZONE)),
  ]);
}

function placeRecordStep(stepHost: HTMLElement | null, recordId: string) {
  const step = dom.panelBody.querySelector<HTMLElement>("[data-step-slot]");
  if (step) {
    if (stepHost && stepHost.dataset.partyStep === recordId) step.replaceWith(stepHost);
    else mountPartyStep(step, recordId, formatCalendarDate);
  }
}

function mountRecordNote(restoreNote: ((form: HTMLFormElement) => void) | null, record: DirectoryRecord) {
  const form = dom.panelBody.querySelector<HTMLFormElement>("form.activity-note");
  if (form && restoreNote) restoreNote(form);
  else if (form) {
    form.hidden = true;
    void privateSession()
      ?.verify()
      .then(({ actor }) => {
        if (!form.isConnected) return;
        if (vendorSharedNote?.id !== record.id || vendorSharedNote.actor !== actor.slug) {
          vendorSharedNote = {
            id: record.id,
            actor: actor.slug,
            ...createSharedNote(
              { kind: "vendor", id: record.id },
              actor.slug,
              () => {
                if (view.recordId === record.id) void loadActivity(record.id, record);
              },
              { callPartyId: record.party_id ?? record.id },
            ),
          };
        }
        vendorSharedNote.mount(form);
        form.hidden = false;
      })
      .catch((error: unknown) => {
        if (form.isConnected) reportDirectoryFailure("open shared vendor note", error);
      });
  }
}

function fitClientNote() {
  const note = dom.panelBody.querySelector(".client-note > p");
  if (note) {
    const more = present(note.nextElementSibling, "notes disclosure");
    if (more instanceof HTMLDetailsElement) more.hidden = !more.open && note.scrollHeight <= note.clientHeight;
  }
}

function paintRecordBody(
  dataset: DirectoryDataset,
  payload: RecordPayload,
  sections: ReturnType<typeof recordSectionCards>,
  referenceDetails: ReturnType<typeof recordReference>,
) {
  // docs/screens/vendors.md orders the card: Relationships follows Conversations.
  const stepHost = dom.panelBody.querySelector<HTMLElement>("[data-party-step]");
  // Keep a mounted note form across async panel redraws (party editor, vendor role).
  const restoreNote =
    dom.panelBody.dataset.recordId === payload.record.id && vendorSharedNote?.id === payload.record.id
      ? vendorSharedNote.preserve(dom.panelBody)
      : null;
  dom.panelBody.replaceChildren(recordBodyHtml(dataset, payload, sections, referenceDetails));
  dom.panelBody.dataset.recordId = payload.record.id;
  dom.panelBody.querySelector("#cardSectionSlot")?.replaceWith(cardSectionHost(dataset, payload.record));
  restorePanelState();
  placeRecordStep(stepHost, payload.record.id);
  mountRecordNote(restoreNote, payload.record);
  fitClientNote();
}

function renderRecordPanel() {
  if (!dom.panel) return;
  const { record } = view;
  if (!view.signedOut) capturePanelState();
  if (!view.recordId) {
    prefetchedClientDeals = null;
    disposeSinceLastVisit();
    clearCardSection();
    closePanelMenu();
    applyPanelModality();
    return;
  }
  const dataset = presentDataset();
  applyPanelModality();
  paintPaneChrome(record.status === "ready" && !view.signedOut ? record.payload?.record : null);
  // A redraw keeps focus on the record action that had it, such as Edit after a save.
  const actions = () => [...(dom.panelActions?.querySelectorAll<Element>("button") ?? [])];
  const active = document.activeElement;
  const action = active ? actions().indexOf(active) : -1;
  const relationshipFocused = dom.panelRelationship.contains(document.activeElement);
  paintPanelHead();
  // A known sign-out empties the panel before anything else can render from it.
  if (view.signedOut) {
    paintPanelSignedOut();
    return;
  }
  if (record.status === "loading") {
    paintPanelLoading();
    return;
  }
  if (record.status !== "ready" || !record.payload) {
    paintPanelUnavailable(record.code);
    return;
  }
  const payload = record.payload;
  const vendor = dataset === "vendors";
  const relationship = paintRecordHead(payload.record, vendor);
  if (action >= 0) focusWithoutScrolling(actions()[action]);
  if (relationshipFocused) {
    focusWithoutScrolling(
      dom.panelRelationship.querySelector(".rel-button:not([disabled]), [data-retry='relationship']") ??
        dom.panelRelationship,
    );
  }
  paintRecordTitle(payload.record, vendor, relationship);
  const referenceDetails = recordReference(payload.record, vendor);
  const sections = recordSectionCards(dataset, payload.record, vendor);
  if (dom.panelBody) paintRecordBody(dataset, payload, sections, referenceDetails);
  paintPaneChrome(payload.record);
  syncSinceLastVisit(view.recordId);
}

const paneButton = (label: string, attrs: Record<string, string> = {}) =>
  el("button", { type: "button", class: "v2-btn v2-btn--secondary", ...attrs }, label);

/** Client questions carry a party ID. Vendor links start outreach, so a general question names the vendor in the editable text. */
function docHref(question: string, record: DirectoryRecord) {
  const params = new URLSearchParams();
  if (view.dataset === "clients") params.set("client", record.party_id ?? record.id);
  if (new URLSearchParams(location.search).get("mode") === "live") params.set("mode", "live");
  return `/doc-chats${params.size ? `?${params}` : ""}#${new URLSearchParams({ question })}`;
}

function recordAskDoc(name: string) {
  const prompt =
    view.dataset === "clients"
      ? `What did we last promise ${name}? Check recent emails and notes.`
      : `Catch me up on ${name}: recent deals, notes and outreach.`;
  return el(
    "form",
    { class: "record-ask-doc", "data-ask-doc": "", "aria-labelledby": "recordAskDocTitle" },
    el("h3", { id: "recordAskDocTitle" }, "Ask Doc"),
    el("label", { class: "visually-hidden", for: "recordAskDocQuestion" }, `Question for Doc about ${name}`),
    el(
      "textarea",
      { class: "v2-field", id: "recordAskDocQuestion", name: "question", rows: "3", maxlength: "2000", required: "" },
      prompt,
    ),
    el("button", { type: "submit", class: "v2-btn v2-btn--primary" }, "Ask Doc"),
  );
}

/** Keep details, Doc and the same record actions together on the pane, page and phone sheet. */
function paintPaneChrome(record: DirectoryRecord | null | undefined) {
  dom.panelOpen.href = viewHref(presentQuery(), view.recordId, { recordView: "page" });
  dom.panelOpen.hidden = view.recordView === "page";
  const name = record ? withoutRecordCodes(record.name) : "";
  // A question being typed survives the record's redraws.
  const docKey = record ? `${view.dataset}:${record.party_id ?? record.id}:${name}` : "";
  if (dom.panelDoc.dataset.docKey !== docKey) {
    dom.panelDoc.replaceChildren(fragment(record ? recordAskDoc(name) : []));
    dom.panelDoc.dataset.docKey = docKey;
  }
  const outreach = record && dom.panelBody.querySelector("[data-launch-vendor-email]");
  const noteForm = record && dom.panelBody.querySelector("form.activity-note");
  const noNote = { disabled: "", title: "Notes are not saved from this record yet" };
  const recordEmailHref = contactEmailHref(record?.email);
  const actions = [
    outreach
      ? paneButton("Email", { "data-launch-vendor-email": "" })
      : recordEmailHref
        ? el("a", { class: "v2-btn v2-btn--secondary", href: recordEmailHref }, "Email")
        : paneButton("Email", { disabled: "", title: "No email recorded" }),
    paneButton("Log a call", noteForm ? { "data-pane-note": "call" } : noNote),
    paneButton("Add note", noteForm ? { "data-pane-note": "note" } : noNote),
  ];
  const content = fragment(actions);
  if (!sameChildren(dom.panelFooter, content)) dom.panelFooter.replaceChildren(content);
}

function openNoteForm(kind: string) {
  const form = dom.panelBody.querySelector<HTMLFormElement>("form.activity-note");
  const field = form?.elements.namedItem("text");
  if (!form || !(field instanceof HTMLElement) || form.hidden) return;
  present(vendorSharedNote, "shared vendor note").open(form, kind);
  form.scrollIntoView({ block: "nearest" });
  field.focus();
}

function clientActivityList(rows: readonly ClientActivityRow[]) {
  return el(
    "ol",
    { class: "activity-list client-activity" },
    rows.map((row, index) => {
      const text = row.what;
      const link = row.dealId ? el("a", { href: dealHref(row.dealId) }, text) : null;
      const disclosure = row.email
        ? el(
            "details",
            { "data-details-key": `email-${row.when ?? ""}-${index}` },
            el("summary", null, link ? "Read email" : text),
            row.email.subject ? el("p", null, row.email.subject) : "",
            row.email.header ? el("p", null, row.email.header) : "",
            row.when ? el("time", { datetime: row.when }, formatMoment(row.when)) : "",
            el("p", { class: "entry-detail" }, row.email.body),
          )
        : null;
      const where = [row.stepOwner, row.filedOn]
        .filter(Boolean)
        .map((part) => `· ${part}`)
        .join(" ");
      const entry = [
        link || disclosure ? [link, disclosure] : text,
        where ? [" ", el("span", { class: "activity-filed" }, where)] : null,
      ];
      return el(
        "li",
        { class: "activity-row" },
        el("span", { class: "activity-dot", "aria-hidden": "true" }),
        el("div", { class: "activity-what" }, entry),
        row.when
          ? el(
              "time",
              { class: "activity-when", datetime: row.when, title: formatMoment(row.when) },
              recentDay(row.when),
              row.actor ? ` · ${row.actor}` : "",
            )
          : "",
      );
    }),
  );
}

function clientActivity(rows: readonly ClientActivityRow[]) {
  const rest = rows.slice(3);
  return [
    clientActivityList(rows.slice(0, 3)),
    rest.length
      ? el(
          "details",
          { class: "record-details", "data-details-key": "more-activity" },
          el("summary", null, el("span", null, "Show all"), el("span", null, "Show less")),
          clientActivityList(rest),
        )
      : "",
  ];
}

/** The record's recent activity, or the plain reason none is shown. */
function activityHtml(recordId: string) {
  const result = view.activity.id === recordId ? view.activity.result : null;
  const state: ActivityStateResult | { state: "loading" } = result || { state: "loading" };
  const hidden = state.state === "ready" && state.visibleRows?.length === 0;
  const body =
    state.state === "ready"
      ? view.dataset === "clients"
        ? clientActivity(
            // The activity model projects a client's rows with its filed-on and step owner fields.
            state.rows as ClientActivityRow[],
          )
        : el(
            "ol",
            { class: "activity-list" },
            // activityState shapes client rows for Clients and vendor rows for Vendors.
            ((state.visibleRows ?? state.rows) as ActivityRow[]).map((row) =>
              el(
                "li",
                { class: "activity-row", "data-kind": row.kind },
                el("span", { class: "activity-dot", "aria-hidden": "true" }),
                el(
                  "span",
                  { class: "activity-what" },
                  row.what,
                  row.owed ? [" ", el("b", null, "· owed: ", row.owed)] : "",
                ),
                el(
                  "span",
                  { class: "activity-when" },
                  row.when ? activityTime(row.when) : "an unknown time",
                  row.actor ? ` · ${row.actor}` : "",
                ),
              ),
            ),
          )
      : el(
          "p",
          { class: "record-note activity-note", "data-state": state.state },
          activityCopy(state),
          view.dataset === "clients" && state.state === "unavailable"
            ? [" ", directoryReloadButton("activity", "Retry", null)]
            : "",
        );
  return el(
    "section",
    {
      class: "record-section",
      id: "recordActivity",
      hidden: hidden ? "" : null,
      tabindex: "-1",
      "aria-labelledby": "recordActivityTitle",
      "aria-live": "polite",
    },
    el("h3", { id: "recordActivityTitle" }, "Recent activity"),
    body,
  );
}

/** Arriving activity replaces only its own section, so the note a partner is reading or clicking stays put. */
function paintActivity(id: string) {
  const section = dom.panelBody?.querySelector("#recordActivity");
  if (!section) return;
  capturePanelState();
  section.replaceWith(fragment(activityHtml(id)));
  restorePanelState();
}

/**
 * One activity read per opened record. The answer paints only while the same
 * record is still open and no newer read has started.
 */
async function loadActivity(id: string, record: DirectoryRecord) {
  const sequence = ++view.activity.sequence;
  view.activity.id = id;
  view.activity.result = null;
  const dataset = view.dataset;
  const request = activityRequest(record, dataset ?? undefined);
  const docTicket = request ? pageDocContext?.begin("businessActivity", [{ dataset: view.dataset, id }]) : null;
  const settle = (result: ActivityStateResult) => {
    if (view.activity.sequence !== sequence || view.recordId !== id) return;
    const activityHadFocus = document.activeElement === dom.panelBody?.querySelector("#recordActivity");
    view.activity.result = result;
    if (result.state === "ready" || result.state === "empty")
      pageDocContext?.finish(docTicket, {
        record,
        activities: result.rows.map(({ what, when }) => ({ what, when })),
      });
    else if (docTicket) pageDocContext?.fail(docTicket);
    paintActivity(id);
    if (activityHadFocus)
      focusWithoutScrolling(
        dom.panelBody?.querySelector("[data-retry='activity']") || dom.panelBody?.querySelector("#recordActivity"),
      );
  };
  if (!request) return settle({ state: "no_ref" });
  try {
    const client = await dealroomClient();
    settle(activityState(record, await client.findAndCatchUp(request), dataset ?? undefined));
  } catch {
    settle({ state: "unavailable" });
  }
}

// -------------------------------------------------------------- the reads

/**
 * The one place a known sign-out is handled. It throws away every answer this
 * view is holding — list, record, remembered answers and both in-flight
 * generations — and repaints as signed out.
 */
function expireNow() {
  prefetchedClientDeals = null;
  reopenLastRecord?.clear();
  pageOriginHref = null;
  vendorSharedNote = null;
  clearVendorMeetings();
  clearCardSection();
  pageDocContext?.clear();
  view.sessionGeneration++;
  view.panelState = null;
  delete dom.panelBody.dataset.recordId;
  view.loadingMore = null;
  view.failedPage = null;
  view.refreshFailed = false;
  view.loadedRows = [];
  view.loadedPageCount = 0;
  view.tiles = { sequence: view.tiles.sequence + 1, key: null, status: "idle", payload: null };
  view.accounts = { sequence: view.accounts.sequence + 1, key: null, status: "idle", list: null };
  view.activity = { id: null, sequence: view.activity.sequence + 1, result: null };
  view.role = { id: null, value: null };
  Object.assign(view, expireSession(view));
  renderControls();
  renderChips();
  renderList();
  renderRecordPanel();
}

type ListOutcome = { status: string; payload?: ListPayload | null; code?: string | null };

function retainedPageTarget(reason: string) {
  return reason === "background" ? Math.max(1, view.loadedPageCount || 1, view.failedPage || 1) : 1;
}

function listKey(query: ViewQuery) {
  // A practice tile is read from several practice types, so its remembered answer is kept under its own name.
  return isPracticeTile(query) ? `${listRequestUrl(query)}#${query.tile}` : listRequestUrl(query);
}

function listReadQuery(viewQuery: ViewQuery, dataset: DirectoryDataset): ViewQuery {
  // All reads every vendor at once, as a category does, so its stage chips count and filter the whole list.
  return {
    ...viewQuery,
    page: 1,
    ...((showsVendorTerritories(viewQuery) || (dataset === "vendors" && viewQuery.all)) && { markets: true }),
  };
}

function primeList(reason: string, key: string, dataset: DirectoryDataset) {
  // Remembered answers are only for restoring a place, and only while the
  // session is known good; cachedPayload refuses to open once signed out.
  const cached = reason === "initial" || reason === "history" ? listPayload(cachedPayload(view, key), dataset) : null;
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

async function settlePracticeTile(query: ViewQuery, sequence: number) {
  const payload = await readPracticeTile(query);
  if (!acceptsResponse(view.list.sequence, sequence)) return;
  view.failedPage = null;
  view.loadedRows = [...payload.rows];
  view.loadedPageCount = 1;
  return settleList({ status: "ready", payload }, sequence);
}

class ListRefusalError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

async function readRefusal(response: Response) {
  const failure = errorFacts(await response.json().catch(() => ({})));
  const rawError = typeof failure.error === "string" ? failure.error : errorFacts(failure.error).code;
  return {
    expired: isSessionExpiry(response.status, rawError),
    code: String(rawError || (response.status === 403 ? "AUTHORIZATION_REFUSED" : "INTERNAL_ERROR")),
  };
}

async function settleRefusedList(response: Response, sequence: number, retainOnError = false) {
  const refusal = await readRefusal(response);
  if (refusal.expired) return expireNow();
  if (!acceptsResponse(view.list.sequence, sequence)) return;
  return settleList({ status: "error", code: refusal.code }, sequence, retainOnError && response.status !== 403);
}

async function readRetainedPage(
  query: ViewQuery,
  page: number,
  payload: ListPayload,
  refreshedRows: DirectoryRow[],
  sequence: number,
  retainOnError: boolean,
): Promise<DirectoryRow[] | null> {
  const nextQuery = { ...query, page };
  const nextResponse = await readListRequest(listRequestUrl(nextQuery));
  if (nextResponse.status === 401) {
    expireNow();
    return null;
  }
  if (!nextResponse.ok) {
    const refusal = await readRefusal(nextResponse);
    if (refusal.expired) {
      expireNow();
      return null;
    }
    if (!acceptsResponse(view.list.sequence, sequence)) return null;
    settleList(
      { status: "error", code: nextResponse.status === 403 ? refusal.code : "FRESHNESS_UNKNOWN" },
      sequence,
      retainOnError && nextResponse.status !== 403,
    );
    return null;
  }
  const nextBody: unknown = await nextResponse.json();
  if (!acceptsResponse(view.list.sequence, sequence)) return null;
  const next = listPayload(nextBody, view.dataset);
  if (
    !next ||
    !echoesQuery(next, nextQuery) ||
    next.total !== payload.total ||
    next.rows.some((row) => refreshedRows.some((old) => old.id === row.id))
  ) {
    settleList({ status: "error", code: "FRESHNESS_UNKNOWN" }, sequence, retainOnError);
    return null;
  }
  return next.rows;
}

/** The pages after the first that a refresh keeps, or null once the read has settled or gone stale. */
async function readRetainedPages(
  query: ViewQuery,
  payload: ListPayload,
  targetPages: number,
  sequence: number,
  retainOnError = false,
) {
  const refreshedRows = [...payload.rows];
  const takePage = createPageBudget();
  // eslint-disable-next-line no-restricted-syntax -- Retained business pages call takePage before each read; a max of 100 additional pages per refresh.
  for (let page = 2; page <= Math.min(targetPages, payload.page_count); page++) {
    takePage();
    const rows = await readRetainedPage(query, page, payload, refreshedRows, sequence, retainOnError);
    if (!rows) return null;
    refreshedRows.push(...rows);
  }
  return refreshedRows;
}

function settleListError(error: unknown, sequence: number, retainOnError: boolean) {
  if (!acceptsResponse(view.list.sequence, sequence)) return;
  if (error instanceof ListRefusalError) {
    settleList({ status: "error", code: error.code }, sequence, false);
    return;
  }
  settleList({ status: "error", code: "DEPENDENCY_UNAVAILABLE" }, sequence, retainOnError);
}

async function loadList(reason = "initial"): Promise<void> {
  if (view.signedOut) return;
  if (reason !== "background") {
    view.failedPage = null;
    view.refreshFailed = false;
  }
  const viewQuery = presentQuery();
  const dataset = presentDataset();
  if (viewQuery.tab) return renderList();
  const query = listReadQuery(viewQuery, dataset);
  await Promise.all([...readCounts(reason, viewQuery, query, dataset), readList(reason, viewQuery, query, dataset)]);
}

/** A background read waits for its counts too, so a notice heard during them brings one more read. */
function readCounts(reason: string, viewQuery: ViewQuery, query: ViewQuery, dataset: DirectoryDataset) {
  const clients = dataset === "clients";
  if (reason !== "background") {
    if (clients && view.accounts.key !== viewQuery.owner) void loadAccounts();
    return [];
  }
  return [...(clients ? [loadAccounts()] : []), loadPlaceCounts(`${query.dataset}:${query.owner}`)];
}

async function readList(reason: string, viewQuery: ViewQuery, query: ViewQuery, dataset: DirectoryDataset) {
  // The tiles read only the summary; a late list answer must not paint behind them.
  if (showsTiles(viewQuery)) {
    view.list.sequence++;
    return renderList();
  }
  const targetPages = retainedPageTarget(reason);
  view.loadingMore = null;
  const key = listKey(query);
  const retainOnError = reason === "background" && view.list.key === key && view.list.payload !== null;
  const sequence = ++view.list.sequence;
  setDocFilters({ ...query });
  view.list.docTicket = pageDocContext?.begin("businessList", [{ dataset: view.dataset }]);
  primeList(reason, key, dataset);
  renderList();
  try {
    if (isPracticeTile(query)) return await settlePracticeTile(query, sequence);
    const response = await readListRequest(key);
    // THE SIGN-OUT IS HEARD EVEN WHEN THE ANSWER IS STALE. A superseded read is
    // not allowed to paint its DATA, but it still learned something true about
    // this session, and dropping that would leave records on screen that the
    // session can no longer fetch. The expiry check therefore runs BEFORE the
    // sequence guard; everything below it stays behind the guard.
    if (response.status === 401) return expireNow();
    if (!response.ok) return await settleRefusedList(response, sequence, retainOnError);
    const body = await readDirectoryJson(response);
    if (!acceptsResponse(view.list.sequence, sequence)) return;
    // Shape AND echo are checked: an answer to a different filter is not an
    // answer to this one, however fresh it is.
    const payload = listPayload(body, view.dataset);
    if (!payload || !echoesQuery(payload, query)) {
      return settleList({ status: "error", code: "FRESHNESS_UNKNOWN" }, sequence, retainOnError);
    }
    const refreshedRows = await readRetainedPages(query, payload, targetPages, sequence, retainOnError);
    if (!refreshedRows) return;
    if (!acceptsResponse(view.list.sequence, sequence)) return;
    view.failedPage = null;
    view.loadedRows = refreshedRows;
    view.loadedPageCount = Math.min(targetPages, payload.page_count);
    settleList({ status: "ready", payload }, sequence);
  } catch (error) {
    settleListError(error, sequence, retainOnError);
  }
}

/** Every page of one read, checked as one list: the same total throughout and no client twice. */
async function readWhole(query: ViewQuery) {
  const rows: DirectoryRow[] = [];
  const seen = new Set<string>();
  let first: ListPayload | null = null;
  const takePage = createPageBudget();
  // eslint-disable-next-line no-restricted-syntax -- Each page calls takePage before its read; a max of 100 pages per practice type.
  for (let page = 1; page <= (first?.page_count ?? 1); page++) {
    if (page > 1) takePage();
    const pageQuery = { ...query, page };
    const response = await readListRequest(listRequestUrl(pageQuery));
    if (response.status === 401) {
      expireNow();
      throw new Error("Signed out");
    }
    if (!response.ok) {
      const refusal = await readRefusal(response);
      if (refusal.expired) {
        expireNow();
        throw new Error("Signed out");
      }
      if (response.status === 403) throw new ListRefusalError(refusal.code);
      throw new Error("Practice type unavailable");
    }
    const body = await readDirectoryJson(response);
    const payload = listPayload(body, query.dataset);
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
async function readPracticeTile(query: ViewQuery): Promise<ListPayload> {
  const counts = clientCounts(await placeCounts());
  if (!counts || !view.tiles.base) throw new Error("Tile counts unavailable");
  // A Filter choice of practice type narrows the tile to that type; Not set is outside every practice tile.
  const types = query.not_set
    ? []
    : practiceTileTypes(counts, String(query.tile)).filter(
        (type) => !query.practice_type || type.toLowerCase() === query.practice_type.toLowerCase(),
      );
  const read = { ...query, tile: "", all: "", sort: "name", not_set: "" };
  const answers = await Promise.all(types.map((practice_type) => readWhole({ ...read, practice_type })));
  const base = view.tiles.base;
  const answer = practiceTileAnswer<DirectoryRow, ListPayload>(base, answers, String(query.tile));
  // The answer keeps the envelope of the first answer, or of the counts read, so its source is theirs.
  return { ...answer, source: (answers[0] ?? base).source };
}

function settleList({ status, payload = null, code = null }: ListOutcome, sequence: number, retainOnError = false) {
  if (!acceptsResponse(view.list.sequence, sequence)) return;
  // A verified answer is the only thing that proves the session is back.
  if (status === "ready") Object.assign(view, restoreSession(view));
  if (status === "error" && retainOnError && !view.signedOut && view.list.payload) {
    view.list.status = "ready";
    view.list.code = null;
    view.refreshFailed = true;
    pageDocContext?.fail(view.list.docTicket);
    renderControls();
    renderChips();
    renderList();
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
  renderControls();
  renderChips();
  renderList();
}

async function loadVendorEmail(id: string, email: string, sequence: number) {
  const path = `/api/engine/vendors/${encodeURIComponent(id)}/emails/${encodeURIComponent(email)}`;
  let thread: VendorThread = null;
  try {
    const response = await fetchRead(path, { headers: { accept: "application/json" }, cache: "no-store" });
    if (response.status === 401) return expireNow();
    if (response.ok) thread = vendorEmailThread(await response.json());
  } catch (error) {
    if (!acceptsResponse(view.record.sequence, sequence) || view.recordId !== id) return;
    reportDirectoryFailure("read vendor conversation", error);
  }
  if (!acceptsResponse(view.record.sequence, sequence) || view.recordId !== id) return;
  view.record.emailThread = thread;
  const slot = dom.panelBody.querySelector("[data-vendor-thread]");
  if (slot) slot.replaceChildren(fragment(vendorEmailThreadHtml(thread)));
}

async function settleRefusedRecord(
  response: Response,
  settle: (status: string, code: string | null) => string | undefined,
) {
  const failure = errorFacts(await response.json().catch(() => ({})));
  const rawError = typeof failure.error === "string" ? failure.error : errorFacts(failure.error).code;
  if (isSessionExpiry(response.status, rawError)) return expireNow();
  const fallbackCode =
    response.status === 404 ? "RECORD_NOT_FOUND" : response.status === 403 ? "AUTHORIZATION_REFUSED" : "INTERNAL_ERROR";
  return settle("error", rawError ? String(rawError) : fallbackCode);
}

async function attachFixtureLoanPrograms(dataset: DirectoryDataset, id: string, payload: RecordPayload) {
  if (
    dataset === "vendors" &&
    initialBootMode.mode === "fixture" &&
    payload.record.loan_programs?.includes("Example Equipment Loan")
  ) {
    const details = await fixtureClient(await dealroomClient()).getFixtureLoanPrograms(id);
    if (details) payload.record.loan_program_details = details;
  }
}

function openRecordEmail(recordId: string, focusEmail: boolean, sequence: number) {
  const email = view.email;
  if (!email) return;
  const entryId = view.filedEmail ?? email;
  if (focusEmail) {
    const entry = dom.panelBody.querySelector(`[data-vendor-entry="${CSS.escape(entryId)}"]`);
    const details = entry?.querySelector("details");
    if (details) details.open = true;
    entry?.scrollIntoView({ block: "center", behavior: "instant" });
    focusWithoutScrolling(details?.querySelector("summary"));
  }
  if (view.filedEmail) void loadVendorEmail(recordId, view.filedEmail, sequence);
}

async function loadRecord(
  id: string | null,
  {
    focusOnOpen = false,
    relationshipRuling = null,
  }: { focusOnOpen?: boolean; relationshipRuling?: string | null } = {},
) {
  if (view.signedOut || view.recordId !== id || id === null) return;
  const dataset = presentDataset();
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
  if (dataset === "clients") prefetchClientDealsFor(id, sequence);
  renderRecordPanel();
  if (focusOnOpen) focusWithoutScrolling(dom.panelTitle);
  const settle = (status: string, code: string | null, payload: RecordPayload | null = null) => {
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
    if (recordId !== id) renderList();
    renderRecordPanel();
    return recordId;
  };
  try {
    const response = await fetchRead(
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
    if (response.status === 401) return expireNow();
    if (!response.ok) return await settleRefusedRecord(response, settle);
    if (!acceptsResponse(view.record.sequence, sequence) || view.recordId !== id) return;
    const body = await readDirectoryJson(response);
    if (!validRecordPayload(body, dataset, id, { people: dataset === "vendors" }))
      return settle("error", "FRESHNESS_UNKNOWN");
    // validRecordPayload checked the envelope and the record body against the directory contract.
    const payload = body as RecordPayload;
    await attachFixtureLoanPrograms(dataset, id, payload);
    const recordId = settle("ready", null, payload);
    if (recordId && acceptsResponse(view.record.sequence, sequence) && view.recordId === recordId) {
      openRecordEmail(recordId, focusEmail, sequence);
      void loadActivity(recordId, payload.record);
      void loadRole(recordId, relationshipRuling);
    }
  } catch {
    settle("error", "DEPENDENCY_UNAVAILABLE");
  }
}

// ------------------------------------------------------------ orchestration

function locationEmail(parsed: ViewState) {
  const linkedEmail =
    parsed.dataset === "vendors" && parsed.recordId ? new URLSearchParams(window.location.search).get("email") : null;
  const filedEmail = linkedEmail && UUID.test(linkedEmail ?? "") ? linkedEmail.toLowerCase() : null;
  return { filedEmail, email: filedEmail ?? linkedEmail };
}

function canonicalizeAddress(parsed: ViewState, email: string | null) {
  // THE ADDRESS AND THE VIEW SAY THE SAME THING. Anything unrecognised was
  // already dropped by the parser; rewriting the current entry to the canonical
  // form is what stops a bookmarked `?scope=everyone&owner=dell&page=0` from
  // living on in the address bar beside an empty chip bar. It rewrites within
  // the route it was already on and never invents a destination.
  const wanted = new URL(viewHref(parsed.query, parsed.recordId, { recordView: parsed.recordView }), location.origin);
  if (email) wanted.searchParams.set("email", email);
  if (vendorLiveQuery && parsed.dataset === "vendors") wanted.searchParams.set("mode", "live");
  const wantedHref = wanted.pathname + wanted.search;
  if (wantedHref !== currentHref()) {
    window.history.replaceState({ ...(window.history.state || {}) }, "", wantedHref);
  }
}

function directoryHostKey() {
  return view.dataset ? `${view.dataset}:${document.body.dataset.directoryView || "list"}` : null;
}

function recordHistoryMove(reason: string) {
  const currentHistoryIndex = window.navigation?.currentEntry?.index ?? null;
  const historyMovedBack =
    reason !== "history" ||
    currentHistoryIndex === null ||
    lastHistoryIndex === null ||
    currentHistoryIndex < lastHistoryIndex;
  lastHistoryIndex = currentHistoryIndex;
  return historyMovedBack;
}

type ClosedRecord = {
  reopenable: boolean;
  id: string | null;
  recordView: DirectoryView["recordView"];
  hostKey: string | null;
  returnFocusId: string | null;
};

function settleClosedRecord(hadRecord: boolean, previous: ClosedRecord) {
  view.record = { id: null, status: "idle", payload: null, code: null, sequence: view.record.sequence + 1 };
  renderRecordPanel();
  if (!hadRecord) return;
  if (previous.reopenable && previous.id && previous.recordView !== "page" && previous.hostKey) {
    reopenLastRecord?.remember({ id: previous.id, returnFocusId: previous.returnFocusId }, previous.hostKey);
  }
  // Focus returns to the row that opened the panel — the modal case needs
  // this most — and never drags the list somewhere else while doing it.
  const row = view.returnFocusId ? document.querySelector(`#${CSS.escape(view.returnFocusId)}`) : null;
  focusWithoutScrolling(row || dom.summary);
  view.returnFocusId = null;
}

function syncLocationList(queryChanged: boolean, reason: string) {
  if (queryChanged) void loadList(reason === "navigate" ? "navigate" : "history").then(syncVendorMeetings);
  else {
    renderList();
    void syncVendorMeetings();
  }
}

type LocationRecordChange = {
  recordChanged: boolean;
  emailChanged: boolean;
  viewModeChanged: boolean;
  hadRecord: boolean;
  email: string | null;
  relationshipRuling: string | null;
  closed: ClosedRecord;
};

function syncLocationRecord(
  parsed: ViewState,
  { recordChanged, emailChanged, viewModeChanged, hadRecord, email, relationshipRuling, closed }: LocationRecordChange,
) {
  if (recordChanged || (parsed.recordId && emailChanged)) {
    if (parsed.recordId) {
      void loadRecord(parsed.recordId, {
        focusOnOpen: !hadRecord || parsed.recordView === "page" || Boolean(email),
        relationshipRuling,
      });
    } else {
      settleClosedRecord(hadRecord, closed);
    }
  } else if (parsed.recordId) {
    renderRecordPanel();
    if (viewModeChanged) focusWithoutScrolling(dom.panelTitle);
  }
}

async function backgroundRefresh() {
  await loadList("background");
  if (view.recordId) await loadRecord(view.recordId);
}

let liveRefresh: ReturnType<typeof mountLiveRefresh> | null = null;

// A save can move this tab between Clients and Vendors, so notices follow the directory on screen.
function followLiveNotices(dataset: DirectoryDataset) {
  liveRefresh?.dispose();
  liveRefresh = mountLiveRefresh({ document, subscribe: subscribeLive, keys: [dataset], refresh: backgroundRefresh });
}

// Live notices replace the minute clock; a return to the tab still rereads.
function mountDirectoryRefresh(host: Pick<AutoRefreshOptions, "document" | "window">) {
  return mountAutoRefresh({ ...host, refresh: ({ signal }) => liveRefresh?.refresh({ signal }), periodic: false });
}

function applyLocation({
  reason = "initial",
  restoreScroll = null,
  relationshipRuling = null,
}: {
  reason?: string;
  restoreScroll?: number | null;
  relationshipRuling?: string | null;
} = {}) {
  if (view.signedOut) return;
  const parsed = parseViewState(window.location.pathname, window.location.search);
  if (!parsed) return;
  parsed.query.page = 1;
  if (!showsVendorTerritories(parsed.query)) delete parsed.query.market;
  const { filedEmail, email } = locationEmail(parsed);
  canonicalizeAddress(parsed, email);
  if (parsed.dataset !== view.dataset) pageDocContext?.navigate(parsed.dataset);
  if (!parsed.recordId) selectDocRecord(null, null);
  const previousRecordId = view.recordId;
  const previousRecordView = view.recordView;
  const previousHostKey = directoryHostKey();
  const previousReturnFocusId = view.returnFocusId;
  const historyMovedBack = recordHistoryMove(reason);
  const datasetChanged = parsed.dataset !== view.dataset;
  // Closing anniversaries reads its own table, so leaving it reads the list it skipped.
  const queryChanged = datasetChanged || !sameQuery(parsed.query, view.query) || parsed.query.tab !== view.query?.tab;
  const recordChanged = datasetChanged || parsed.recordId !== view.recordId;
  const viewModeChanged = parsed.recordView !== view.recordView;
  const emailChanged = email !== view.email;
  const hadRecord = Boolean(view.recordId);
  capturePanelState();
  if (recordChanged || emailChanged) view.record.emailThread = undefined;
  if (recordChanged) {
    view.panelState = null;
    delete dom.panelBody.dataset.recordId;
    clearCardSection();
  }
  document.body.dataset.directory = parsed.dataset;
  view.dataset = parsed.dataset;
  view.query = parsed.query;
  view.recordId = parsed.recordId;
  if (parsed.recordId) view.lastRecordId = parsed.recordId;
  view.recordView = parsed.recordView;
  view.email = email;
  view.filedEmail = filedEmail;
  if (datasetChanged) {
    followLiveNotices(parsed.dataset);
    pageOriginHref = null;
    clearVendorMeetings();
    showDirectoryView("list");
  }
  if (parsed.recordView !== "page") pageOriginHref = null;
  document.title = `${DATASET_LABEL[parsed.dataset]} · DoctorCRE`;
  if (datasetChanged) {
    view.cache.clear();
    view.facets = {};
  }
  // A location change is authoritative about the search box; an ordinary
  // repaint is not (see renderControls).
  renderControls({ syncSearch: true });
  renderChips();

  // Opening or closing a record never re-reads the list, so the reader's place,
  // scroll and rows survive the panel.
  syncLocationList(queryChanged, reason);

  syncLocationRecord(parsed, {
    recordChanged,
    emailChanged,
    viewModeChanged,
    hadRecord,
    email,
    relationshipRuling,
    closed: {
      reopenable: !datasetChanged && historyMovedBack,
      id: previousRecordId,
      recordView: previousRecordView,
      hostKey: previousHostKey,
      returnFocusId: previousReturnFocusId,
    },
  });
  // Last, so it corrects any scroll a focus move would otherwise have caused. Instant, because
  // "auto" follows the page's smooth scrolling and a new list would paint near the old bottom.
  if (typeof restoreScroll === "number") pageScroller().scrollTo({ top: restoreScroll, behavior: "instant" });
}

function updateQuery(changes: Partial<ViewQuery>, { replace = false } = {}) {
  const next = { ...presentQuery(), ...changes };
  // Any narrowing returns to the first page; a page number carried over from
  // the previous filter would silently point at a different set of records.
  if (!("page" in changes)) next.page = 1;
  navigate(viewHref(next, view.recordId), { replace });
}

// Clearing filters keeps the place: the tab and the grouping.
function clearedQuery() {
  const { all, category, no_category, tile, status, tab, group } = presentQuery();
  const place =
    view.dataset === "vendors"
      ? { all, category, no_category }
      : { all, tile, status: ["active_deal", "past_client"].includes(status ?? "") ? status : "", tab };
  return { ...defaultQuery(presentDataset()), group, ...place };
}

function closeRecord() {
  if (!view.recordId) return;
  if (view.recordView === "page" && pageOriginHref) {
    const target = pageOriginHref;
    pageOriginHref = null;
    navigate(target, { replace: true });
    return;
  }
  // Close is deterministic: it rewrites the current entry as the list it came
  // from, so it always lands on the list and never reopens whichever record
  // happened to be behind this one. Back is the other way out, and it closes
  // the panel by returning to the entry that existed before it opened.
  navigate(viewHref(presentQuery()), { replace: true });
}

// ------------------------------------------------------------------ events

const hrefOf = (link: Element) => String(link.getAttribute("href"));

function wireControls() {
  required<HTMLElement>("#refreshList").addEventListener("click", () => loadList("background"));
  dom.territories?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const market = target.closest<HTMLElement>("[data-market-filter]")?.dataset.marketFilter;
    if (market === undefined) return;
    dom.territoryList.hidePopover?.();
    dom.listRegion.scrollTop = 0;
    updateQuery({ market: presentQuery().market === market ? "" : market });
  });
  dom.tableFilters.addEventListener("click", (event) => {
    const query = presentQuery();
    const target = event.target;
    if (!(target instanceof Element)) return;
    const status = target.closest<HTMLElement>("[data-status-filter]")?.dataset.statusFilter;
    if (status) return updateQuery({ status: query.status === status ? "" : status });
    if (target.closest<HTMLElement>("[data-quiet-filter]")) return updateQuery({ quiet: query.quiet ? "" : "true" });
    const type = target.closest<HTMLElement>("[data-practice-type-filter]")?.dataset.practiceTypeFilter;
    if (type)
      return updateQuery({
        practice_type: present(query.practice_type, "practice_type").toLowerCase() === type.toLowerCase() ? "" : type,
        not_set: "",
      });
    if (target.closest<HTMLElement>("[data-not-set-filter]"))
      return updateQuery({ not_set: query.not_set ? "" : "true", practice_type: "" });
    const account = target.closest<HTMLElement>("[data-account-filter]")?.dataset.accountFilter;
    if (account) updateQuery({ national_account: query.national_account === account ? "" : account });
  });
  dom.filterMenu.addEventListener("toggle", (event) =>
    // A popover toggle listener receives a ToggleEvent.
    dom.filterButton.setAttribute("aria-expanded", String((event as ToggleEvent).newState === "open")),
  );
  dom.tabs.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const tab = target.closest<HTMLElement>("button");
    if (!tab) return;
    if ("directoryView" in tab.dataset) return showDirectoryView(String(tab.dataset.directoryView));
    if (document.body.dataset.directoryView === "meetings") showDirectoryView("list");
    const base = { ...presentQuery(), page: 1 };
    if ("tabStatus" in tab.dataset) return navigate(viewHref({ ...base, tab: "", status: tab.dataset.tabStatus }));
    if ("tabRenewals" in tab.dataset) return navigate(viewHref({ ...defaultQuery("clients"), tab: "renewals" }));
    if ("tabAnniversaries" in tab.dataset) return navigate(viewHref({ ...base, tab: "anniversaries" }));
    if ("tabCategories" in tab.dataset) navigate(viewHref(tilesPlace()));
  });
  // A tile opens its list with focus on the list's name; Categories goes back with focus on the tile it left.
  dom.vendorTiles.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest<HTMLElement>("[data-retry='tiles']"))
      return void loadPlaceCounts(`${view.dataset}:${presentQuery().owner}`);
    const link = target.closest<HTMLElement>("a[data-tile]");
    if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(hrefOf(link));
    focusWithoutScrolling(dom.vendorScope.querySelector("#vendorScopeTitle"));
  });
  dom.vendorScope.addEventListener("click", (event) => {
    const left = scopeTile(presentQuery());
    const target = event.target;
    if (!(target instanceof Element)) return;
    const back = target.closest<HTMLElement>("a[data-tiles-back]");
    if (back && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      navigate(hrefOf(back));
      return focusWithoutScrolling(
        dom.vendorTiles.querySelector(`[data-tile="${CSS.escape(String(left))}"]`) ?? dom.summary,
      );
    }
    const stage = target.closest<HTMLElement>("[data-stage]")?.dataset.stage;
    if (stage !== undefined) updateQuery({ relationship: toggledRelationship(presentQuery(), stage) });
  });
  for (const button of groupButtons)
    button.addEventListener("click", () => updateQuery({ group: button.dataset.group }));
  // The editor's own New button waits hidden in the header; Add is the header's quiet way to it.
  dom.addRecord.addEventListener("click", () =>
    document.querySelector<HTMLElement>(".result-heading .party-new")?.click(),
  );
  // The toggle closes the open record, or opens the last one read, else the first row.
  dom.paneToggle.addEventListener("click", () => {
    if (view.recordId) return closeRecord();
    const last = view.lastRecordId && document.getElementById(`row-${view.lastRecordId}`);
    const row = last || listNode().querySelector("a.record-row");
    if (!row) return;
    view.returnFocusId = row.id;
    navigate(hrefOf(row));
  });
  // A phone sheet's Escape, or a tap on its scrim, closes the record the way Close does.
  dom.sheet.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeRecord();
  });
  dom.sheet.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches("#recordSheet") && event.clientY < dom.sheet.getBoundingClientRect().top) closeRecord();
  });
  const sentinel = required<HTMLElement>("#scrollSentinel");
  if (typeof IntersectionObserver === "function") {
    pagerObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadMore();
      },
      { rootMargin: "400px" },
    );
    pagerObserver.observe(sentinel);
  }
  document.addEventListener(
    "scroll",
    () => {
      if (sentinel.getBoundingClientRect().top < window.innerHeight + 400) void loadMore();
    },
    { capture: true, passive: true },
  );
  dom.form?.addEventListener("submit", (event) => {
    event.preventDefault();
    if (searchTimer) clearTimeout(searchTimer);
    updateQuery({ q: (dom.search?.value || "").trim().slice(0, MAX_QUERY_LENGTH) });
  });
  dom.search?.addEventListener("input", () => {
    if (searchTimer) clearTimeout(searchTimer);
    // eslint-disable-next-line no-restricted-syntax -- Search debounce keeps at most 1 pending callback, replacing it on each input; query length is capped by MAX_QUERY_LENGTH.
    searchTimer = setTimeout(() => {
      const value = (dom.search?.value || "").trim().slice(0, MAX_QUERY_LENGTH);
      const query = presentQuery();
      if (value === query.q) return;
      // The first character of a search earns its own history entry, so Back
      // clears the search; the keystrokes after it replace that entry.
      updateQuery({ q: value }, { replace: Boolean(query.q) && Boolean(value) });
    }, SEARCH_DEBOUNCE_MS);
  });

  for (const button of scopeButtons) {
    button.addEventListener("click", () => updateQuery({ owner: button.dataset.owner ?? "", scope: "team" }));
    button.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const index = scopeButtons.indexOf(button);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? scopeButtons.length - 1
            : (index + (event.key === "ArrowRight" ? 1 : scopeButtons.length - 1)) % scopeButtons.length;
      const target = scopeButtons[next];
      focusWithoutScrolling(target);
      if (target && target.dataset.owner !== presentQuery().owner)
        updateQuery({ owner: target.dataset.owner ?? "", scope: "team" });
    });
  }

  dom.chips?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const chip = target.closest<HTMLElement>("[data-chip]");
    if (!chip) return;
    updateQuery({ [String(chip.dataset.chip)]: chip.dataset.chipReset ?? "" });
  });

  if (dom.list) {
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.hidden = true;
    dom.list.before(status);
    bindCardQuickMenu(dom.list, {
      card: ".record-item",
      exclude: ".row-name, .client-deals",
      rowLink: ".record-row",
      name: (row) => String(present(row.querySelector(".row-name"), ".row-name").textContent).trim(),
      focusTarget: (row) => row.querySelector<HTMLElement>("[data-quick-menu]"),
      actions: (row) => {
        const control = present(row.querySelector<HTMLElement>("[data-quick-menu]"), "[data-quick-menu]");
        const record = present(row.querySelector<HTMLElement>(".record-row"), ".record-row");
        const id = String(record.dataset.recordId);
        const actions = [
          {
            label: "Open beside",
            control,
            run: () => {
              view.returnFocusId = control.id;
              navigate(viewHref(presentQuery(), id, { recordView: "beside" }));
            },
          },
          {
            label: "Open as page",
            control,
            run: () => {
              view.returnFocusId = control.id;
              pageOriginHref = currentHref();
              navigate(viewHref(presentQuery(), id, { recordView: "page" }));
            },
          },
          {
            label: "Copy link",
            control,
            run: async () => {
              status.hidden = false;
              status.textContent = "";
              try {
                await navigator.clipboard.writeText(recordLink(view.dataset, id));
                status.textContent = COPY_LINK_DONE;
              } catch {
                status.textContent = "Could not copy link.";
              }
            },
          },
        ];
        const relationship = present(row.querySelector<HTMLElement>(".row-name"), ".row-name").dataset.relationship;
        if (partyEditor && view.dataset === "vendors" && relationship !== "parked") {
          actions.push({
            label: "Park",
            control,
            run: () => {
              view.returnFocusId = control.id;
              navigate(hrefOf(record), { relationshipRuling: "parked" });
            },
          });
        }
        return actions;
      },
    });
  }

  dom.list?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const column = target.closest<HTMLElement>("[data-column-sort]")?.dataset.columnSort;
    if (column) return updateQuery({ sort: presentQuery().sort === column ? defaultSort(presentDataset()) : column });
    if (target.closest<HTMLElement>("[data-chip='all']")) {
      event.preventDefault();
      return navigate(viewHref(clearedQuery(), view.recordId));
    }
    if (target.closest<HTMLElement>("[data-retry='list']")) {
      event.preventDefault();
      return void loadList("retry");
    }
    const row = target.closest<HTMLElement>("a[data-record-id]");
    // Modifier clicks and middle clicks stay ordinary link activations, so a
    // record can still be opened in a new tab from its own real address.
    if (
      !row ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    view.returnFocusId = row.id;
    navigate(hrefOf(row));
  });

  dom.notices?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest<HTMLElement>("[data-retry='list']")) void loadList("background");
  });

  dom.panelClose?.addEventListener("click", () => closeRecord());
  dom.panelDoc.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    const field = form instanceof HTMLFormElement ? form.elements.namedItem("question") : null;
    const question = field instanceof HTMLTextAreaElement ? field.value.trim() : undefined;
    const record = view.record.payload?.record;
    if (!question || !record || record.id !== view.recordId) return;
    const label = withoutRecordCodes(record.name);
    const text = view.dataset === "vendors" && !question.includes(label) ? `About "${label}": ${question}` : question;
    openDoc(docHref(text, record), { label });
  });
  dom.panelFooter.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const note = target.closest<HTMLElement>("[data-pane-note]");
    if (note) openNoteForm(String(note.dataset.paneNote));
  });
  dom.panelOpen.addEventListener("click", (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    pageOriginHref = currentHref();
    navigate(hrefOf(dom.panelOpen));
  });
  dom.panelRelationship.addEventListener(
    "beforetoggle",
    (event) => {
      // A popover toggle listener receives a ToggleEvent.
      if ((event as ToggleEvent).newState === "open") showRulingQuestion(null);
    },
    true,
  );
  dom.panelRelationship.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest<HTMLElement>("[data-retry='relationship']")) return void loadRole(view.recordId);
    const level = target.closest<HTMLElement>("[data-rel-level]")?.dataset.relLevel;
    if (level !== undefined) {
      const value = Number(level);
      if (level === "null") return void chooseRelationship({ level: null });
      if (isLevel(value)) return void chooseRelationship({ level: value });
      return;
    }
    const ruling = target.closest<HTMLElement>("[data-rel-ruling]")?.dataset.relRuling;
    if (ruling) return showRulingQuestion(isRuling(ruling) ? ruling : null);
    if (target.closest<HTMLElement>("[data-rel-target]"))
      return void chooseRelationship({ wantToMeet: !view.role.value?.is_target });
    if (target.closest<HTMLElement>("[data-rel-cancel]")) closePanelMenu();
  });
  dom.panelRelationship.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const reason = present(form.querySelector("textarea"), "reason").value.trim();
    const ruling = form.dataset.relReason;
    if (reason && isRuling(ruling)) void chooseRelationship({ ruling, reason });
  });
  // Every way the menu opens or closes ends here, so the button always says which.
  dom.panelActions?.addEventListener("toggle", (event) => {
    // A popover toggle listener receives a ToggleEvent.
    dom.panelMore?.setAttribute("aria-expanded", String((event as ToggleEvent).newState === "open"));
  });
  dom.panel?.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest<HTMLElement>("#recordActions button")) closePanelMenu();
    const copy = target.closest<HTMLElement>("[data-copy-record-link]");
    if (copy) return void copyRecordLink();
    if (target.closest<HTMLElement>("[data-launch-vendor-email]")) return void launchVendorEmail();
    const addEmail = target.closest<HTMLElement>("[data-add-vendor-email]");
    if (addEmail) return partyEditor?.addContactEmail(String(addEmail.dataset.addVendorEmail), addEmail);
    const edit = target.closest<HTMLElement>("[data-party-edit]");
    if (edit) return partyEditor?.edit();
    if (target.closest<HTMLElement>("[data-party-link]"))
      return partyEditor?.link(view.record.payload?.record?.name ?? "");
    if (target.closest<HTMLElement>("[data-retry='record']") && view.recordId) void loadRecord(view.recordId);
    const opened = view.record.payload?.record;
    if (
      target.closest<HTMLElement>("[data-retry='activity']") &&
      !view.signedOut &&
      opened &&
      view.recordId === opened.id
    ) {
      void loadActivity(view.recordId, opened);
      renderRecordPanel();
      focusWithoutScrolling(dom.panelBody.querySelector("#recordActivity"));
    }
  });

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest<HTMLElement>("dialog:modal") || dom.filterMenu.matches(":popover-open")) return;
    if (event.key !== "Escape" || !view.recordId) return;
    // Escape leaves the panel, never the page, and never the reader's place.
    event.preventDefault();
    // An open menu is the innermost layer: Escape closes only it.
    const menu = dom.panel?.querySelector(":popover-open");
    if (menu) {
      closePanelMenu();
      (menu === dom.panelActions
        ? dom.panelMore
        : dom.panelRelationship.querySelector<HTMLElement>(".rel-button")
      )?.focus();
      return;
    }
    closeRecord();
  });

  window.addEventListener("popstate", (event) => {
    const state: unknown = event.state;
    const scrollY = isRecord(state) ? state.scrollY : undefined;
    applyLocation({
      reason: "history",
      restoreScroll: typeof scrollY === "number" && Number.isFinite(scrollY) ? scrollY : null,
    });
  });
}

/**
 * A local clock that has passed the freshness window must stop presenting rows
 * as current. The tick repaints only on a real change of that state; it never
 * refetches on its own, so nothing reshuffles under a reader mid-sentence.
 */
function watchExpiry() {
  return mountLocalTicker({
    intervalMs: EXPIRY_TICK_MS,
    tick: () => {
      if (!view.list.payload || view.list.status === "loading") return;
      const signature = freshnessSignature(view.list.payload, presentDataset(), Date.now);
      if (signature === view.freshnessKey) return;
      view.freshnessKey = signature;
      renderList();
    },
  });
}

function start() {
  if (!dom.list) return;
  if (!datasetForPath(window.location.pathname)) {
    // The asset is only served at the two view routes; anything else is a stale
    // bookmark and is sent to the canonical one.
    window.location.replace(DATASET_ROUTE.clients);
    return;
  }
  if ("scrollRestoration" in window.history) window.history.scrollRestoration = "manual";
  quickAddParty.forms = {
    activeRecord() {
      if (view.dataset !== "vendors" || !view.recordId || view.signedOut) return null;
      const payload = view.record.payload;
      const partyId = payload?.record.party_id ?? payload?.record.id;
      const actor = payload?.viewer;
      const canSave =
        partySavesOn() &&
        view.record.status === "ready" &&
        payload?.record.id === view.recordId &&
        (actor === "joe" || actor === "dell");
      return {
        kind: "vendor",
        id: partyId ?? view.recordId,
        label: withoutRecordCodes(payload?.record.name ?? ""),
        ...(canSave
          ? { actor }
          : {
              disabledReason: partySavesOn()
                ? "Wait for the vendor to load before adding to it."
                : "Vendor saves are unavailable on this page.",
            }),
      };
    },
    refresh() {
      void loadRecord(view.recordId);
    },
  };
  if (partySavesOn())
    void import("../party-editor.ts").then((module) => {
      readOutreachAction = module.vendorOutreachAction;
      outreachSession = module.vendorOutreachSession;
      partyEditor = module.mountPartyEditor({
        document,
        client: savingClient,
        dataset: presentDataset,
        // Directory facets list each filter's choices as a slug and its label.
        facets: () => view.facets as Record<string, { slug: string; label: string }[] | undefined>,
        phoneLabel,
        // A drawer opened by an old UUID answers that UUID as its id; party_id is the id the party saves take.
        recordParty: () => {
          const record = view.record.payload?.record;
          return record?.party_id ?? record?.id ?? null;
        },
        saved: (id, dataset) => {
          if (dataset !== view.dataset) return navigate(viewHref(defaultQuery(dataset), id));
          if (view.recordId === id || (dataset === "vendors" && view.record.payload?.record?.party_id === id)) {
            void loadRecord(view.recordId);
          } else navigate(viewHref(presentQuery(), id));
          void loadList("background");
        },
      });
      renderControls();
      if (view.recordId) {
        renderRecordPanel();
        void loadRole(view.recordId);
      }
    });
  // A phone has no room for the tabs beside the title, so they lead the shell's tab bar, above owner and search, as on Deals.
  const placeTabs = () => {
    present(
      phoneWidth.matches ? document.querySelector("#appTabsSlot") : dom.paneToggle.parentElement,
      "tab slot",
    ).prepend(dom.tabs);
    showPressedTab();
  };
  phoneWidth.addEventListener("change", placeTabs);
  placeTabs();
  dom.paneToggle.replaceChildren(icon("pane"));
  dom.panelClose.replaceChildren(icon("close"));
  // The shell's quick add in a vendor's band says what it is, as Open and Actions do beside it.
  const quickAdd = panelNode().querySelector(".v2-pane-band .quick-add-trigger");
  quickAdd?.classList.remove("v2-btn--icon");
  quickAdd?.append("Quick add");
  dom.filterButton.prepend(icon("filter"));
  present(dom.search, "#searchInput").before(icon("search"));
  wireControls();
  reopenLastRecord = createReopenLastRecord<{ id: string; returnFocusId: string | null }>({
    doc: document,
    hostKey: () => `${view.dataset ?? ""}:${document.body.dataset.directoryView || "list"}`,
    isOpen: () => Boolean(view.recordId),
    canReopen: () => !view.signedOut && Boolean(view.dataset),
    reopen: ({ id, returnFocusId }) => {
      view.returnFocusId = returnFocusId;
      navigate(viewHref(presentQuery(), id, { recordView: "beside" }));
    },
  });
  const expiryTimer = watchExpiry();
  const autoRefresh = mountDirectoryRefresh({ document, window: globalThis.window });
  window.addEventListener(
    "doctorcre-session-invalidated",
    () => {
      reopenLastRecord?.dispose();
      autoRefresh.dispose();
      expiryTimer.dispose();
      if (searchTimer !== null) clearTimeout(searchTimer);
      expireNow();
    },
    { once: true },
  );
  window.history.replaceState({ ...(window.history.state || {}), scrollY: 0 }, "", currentHref());
  applyLocation({ reason: "initial" });
  document.documentElement.removeAttribute("data-first-paint");
  markPageEntryLoaded();
  // The unread badge is chrome, not content: it loads the dealroom client, so
  // it waits until the browser is idle after the first rows have painted.
  // eslint-disable-next-line no-restricted-syntax -- Schedules the unread badge once after initial paint, using requestIdleCallback with a 4-second timeout or a 1500ms fallback.
  if (window.requestIdleCallback) window.requestIdleCallback(() => mountBadge(), { timeout: 4000 });
  // eslint-disable-next-line no-restricted-syntax -- 1 unread-badge mount after a 1500ms fallback.
  else setTimeout(() => mountBadge(), 1500);
}

/**
 * V5-UX-B12b: the unread badge next to Notifications in the More disclosure.
 * One read, no polling loop, and a failure or a zero hides it — see
 * mountNotificationBadge in shell.ts. This page has no dealroom client of its
 * own (its reads above are plain REST against DATASET_ROUTE), so a small one
 * is built for this one call alone, the same way notifications.ts does.
 */
async function mountBadge() {
  try {
    await mountNotificationBadge(await dealroomClient());
  } catch (error) {
    reportDirectoryFailure("open unread badge", error);
  }
}

start();
