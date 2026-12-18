import { businessDay, isoTimestamp, parseBusinessDate, parseTimestamp } from "../../../js/business-date.js";
import { partnerName, withoutRecordCodes } from "../../../js/visual-system.js";
import { compareInstants } from "./change-receipts.ts";
import { leadName } from "./leads-model.ts";

// App-owned, ephemeral context. Values come from the same authorized responses
// as the page; names and screen text never resolve an identity or authorize work.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

export type DocContextFieldValue = string | number | boolean | null;

export type DocContextField = {
  label: string;
  value: DocContextFieldValue;
};

export type DocContextActivity = {
  text: string;
  at: string | null;
};

export type DocContextRecord = {
  kind: string;
  id: string;
  title: string;
  version: string | number | null;
  fields: DocContextField[];
  partyId?: string | null;
  latestSequence?: number | null;
  activityComplete?: boolean;
  activity: DocContextActivity[];
};

const field = (label: string, value: unknown): DocContextField => ({
  label,
  value:
    typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))
      ? value
      : null,
});

export const DOC_CONTEXT_TTL_MS = 60_000;

export const DOC_PAGES = Object.freeze({
  home: { label: "Home", reads: ["getHomeAgenda", "getLeadBoard"] },
  deals: { label: "Deals", reads: ["getBoard", "getDeal"] },
  leads: { label: "Leads", reads: ["getWorkspace", "getLeadDetail"] },
  tours: { label: "Tours", reads: ["tourLibrary", "tourDetail", "tourProperties"] },
  clients: { label: "Clients", reads: ["businessList", "businessRecord", "businessActivity"] },
  vendors: { label: "Vendors", reads: ["businessList", "businessRecord", "businessActivity"] },
  calendar: { label: "Calendar", reads: ["getBoard", "getDeal"] },
  updates: { label: "Updates", reads: ["notificationFeed"] },
  chats: { label: "Ask Doc", reads: ["listDocConversations", "readDocConversation"] },
  search: { label: "Search", reads: ["find"] },
  charts: { label: "Reports", reads: ["getBoard"] },
  inbox: { label: "Inbox", reads: [] },
  invoices: { label: "Invoices", reads: [] },
  knowledge: { label: "Knowledge", reads: [] },
  anniversaries: { label: "Closing anniversaries", reads: [] },
  marketing: { label: "Marketing", reads: [] },
  relationships: { label: "Relationships", reads: [] },
  settings: { label: "Settings", reads: [] },
  radar: { label: "Territory Radar", reads: [] },
  status: { label: "Status", reads: ["readAssuranceHealth"] },
  page: { label: "DoctorCRE", reads: [] },
} satisfies Record<string, { label: string; reads: readonly string[] }>);

export type DocPageId = keyof typeof DOC_PAGES;

const routes: Readonly<Record<string, DocPageId>> = {
  "/": "home",
  "/review-workflows": "home",
  "/workspace": "home",
  "/workspace.html": "home",
  "/business": "home",
  "/deals": "deals",
  "/index.html": "deals",
  "/pipeline": "deals",
  "/pipeline.html": "deals",
  "/leads": "leads",
  "/leads.html": "leads",
  "/tours": "tours",
  "/tours/index.html": "tours",
  "/tours/route-editor.html": "tours",
  "/clients": "clients",
  "/vendors": "vendors",
  "/business.html": "clients",
  "/calendar": "calendar",
  "/calendar.html": "calendar",
  "/inbox": "inbox",
  "/invoices": "invoices",
  "/knowledge": "knowledge",
  "/leases": "anniversaries",
  "/marketing": "marketing",
  "/relationships": "relationships",
  "/reports": "charts",
  "/settings": "settings",
  "/territory-radar": "radar",
  "/doc-chats": "chats",
  "/doc-chats.html": "chats",
  "/conversations.html": "chats",
  "/search": "search",
  "/search.html": "search",
  "/charts.html": "charts",
  "/status": "status",
  "/status.html": "status",
};

export function docPage(location: { pathname?: string | undefined; search?: string | undefined } = {}): DocPageId {
  const pathname = location.pathname ?? "";
  if (pathname.startsWith("/inbox/card/")) return "inbox";
  if (pathname.startsWith("/leads/")) return "leads";
  const page: DocPageId = (Object.hasOwn(routes, pathname) ? routes[pathname] : undefined) ?? "page";
  const params = new URLSearchParams(location.search);
  if (page === "home" && params.get("view") === "charts") return "charts";
  if (page === "clients" && params.get("tab") === "anniversaries") return "anniversaries";
  return page;
}

function record(
  kind: string,
  row: unknown,
  id: unknown,
  title: unknown,
  fields: DocContextField[],
  activity: readonly { text: unknown; at?: unknown }[] = [],
): DocContextRecord | null {
  if (!isRecord(row)) return null;
  const validId = (typeof id === "string" && Boolean(text(id))) || (typeof id === "number" && Number.isSafeInteger(id));
  const cleanTitle = text(title);
  if (!validId || !cleanTitle) return null;
  const candidate = row.version ?? row.record_version ?? row.base_version ?? row.revision ?? row.updated_at ?? null;
  const version =
    typeof candidate === "string" && text(candidate)
      ? candidate
      : typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0
        ? candidate
        : null;
  // The page can open an old record ID. Doc reads a lead or client by its current party ID.
  const partyId = kind === "lead" || kind === "clients" ? (row.party_id ?? id) : null;
  return {
    kind,
    id: String(id),
    title: cleanTitle,
    version,
    fields,
    ...(partyId !== null ? { partyId: text(partyId) } : {}),
    activity: activity.flatMap((item) => {
      const clean = text(item.text);
      return clean ? [{ text: clean, at: typeof item.at === "string" ? item.at : null }] : [];
    }),
  };
}

const deal = (row: unknown): DocContextRecord | null => {
  if (!isRecord(row)) return null;
  return record("deal", row, row.id, row.name, [
    field("Owner", partnerName(row.owner) || null),
    field("Stage", row.phase),
    field("Next step", row.next_step),
    field("Due", row.next_date),
    field("Needs attention", row.attention),
  ]);
};

const lead = (row: unknown): DocContextRecord | null => {
  if (!isRecord(row)) return null;
  return record("lead", row, row.id, leadName(row), [
    field("Owner", partnerName(row.owner) || null),
    field("Stage", row.stage),
    field("Score", row.score),
    field("Next step", row.next_action),
    field("Market", row.city),
    field("Do not contact", row.contact_state === "do_not_contact" ? true : row.do_not_contact),
    field("New inquiry", row.new_inquiry),
  ]);
};

const conversation = (row: unknown): DocContextRecord | null => {
  if (!isRecord(row)) return null;
  return record("conversation", row, row.id, row.title, [
    field("Visibility", row.visibility),
    field("Last activity", row.latest_turn_at),
    field("Status", row.archived_at ? "Archived" : "Open"),
  ]);
};

// Match Search's record destination. lead_id confirms that the lead is openable.
// Its party ID is the one Doc needs.
export function searchDocRole(row: unknown): "client" | "vendor" | "lead" | null {
  if (!isRecord(row) || !row.id || !Array.isArray(row.roles)) return null;
  if (row.roles.includes("client")) return "client";
  if (row.roles.includes("vendor")) return "vendor";
  return row.roles.includes("lead") && text(row.lead_id) ? "lead" : null;
}

function sortActivity(row: DocContextRecord): void {
  row.activity.sort((a, b) => compareInstants(a.at, b.at));
}

function activityList(
  items: readonly unknown[],
  pick: (item: Record<string, unknown>) => { text: unknown; at: unknown },
): DocContextActivity[] {
  return items.flatMap((raw) => {
    if (!isRecord(raw)) return [];
    const entry = pick(raw);
    const clean = text(entry.text);
    return clean ? [{ text: clean, at: typeof entry.at === "string" ? entry.at : null }] : [];
  });
}

function normalizeCollection(
  rows: unknown,
  map: (row: Record<string, unknown>) => DocContextRecord | null,
): DocContextRecord[] | null {
  if (!Array.isArray(rows) || rows.some((row) => !isRecord(row))) return null;
  const normalized: DocContextRecord[] = [];
  for (const row of rows) {
    if (!isRecord(row)) return null;
    const item = map(row);
    if (!item) return null;
    sortActivity(item);
    normalized.push(item);
  }
  return normalized;
}

function businessMapper(dataset: string | undefined, includeLastTouch: boolean) {
  return (row: Record<string, unknown>): DocContextRecord | null => {
    const fields = [
      field("Owner", partnerName(row.owner_label) || null),
      field(
        "Status",
        dataset === "vendors"
          ? row.recorded_stage_label || row.recorded_stage
          : row.recorded_status_label || row.recorded_status,
      ),
      field("Market", row.city),
    ];
    if (includeLastTouch) fields.push(field("Last activity", row.last_touch));
    return record(dataset || "party", row, row.id, row.name, fields);
  };
}

function tourMapper(row: Record<string, unknown>): DocContextRecord | null {
  return record("tour", row, row.id, row.name || row.title, [
    field("Status", row.status),
    field("Date", row.scheduled_at || row.tour_date),
    field("Client", row.client_name),
  ]);
}

function normalizeGetDeal(payload: Record<string, unknown>, args: readonly unknown[]): DocContextRecord[] | null {
  const row = deal(payload.deal ?? {});
  if (!row || row.id !== String(args[0])) return null;
  const rawItems: unknown[] = [
    ...(Array.isArray(payload.activities) ? payload.activities : []),
    ...(Array.isArray(payload.thread) ? payload.thread : []),
    ...(Array.isArray(payload.history) ? payload.history : []),
  ];
  row.activity = activityList(rawItems, (item) => ({
    text: item.summary || item.text || item.description,
    at: item.occurred_at || item.at || item.created_at || item.recorded_at,
  }));
  sortActivity(row);
  return [row];
}

function normalizeGetLeadDetail(payload: Record<string, unknown>, args: readonly unknown[]): DocContextRecord[] | null {
  const detail = payload.detail;
  const row = lead(detail);
  const firstArg = isRecord(args[0]) ? args[0] : null;
  if (!row || !isRecord(detail) || row.id !== firstArg?.id) return null;
  const correspondence = Array.isArray(detail.correspondence) ? detail.correspondence : [];
  row.activity = activityList(correspondence, (item) => ({ text: item.summary, at: item.occurred_at }));
  sortActivity(row);
  return [row];
}

function normalizeReadConversation(
  payload: Record<string, unknown>,
  args: readonly unknown[],
): DocContextRecord[] | null {
  const row = conversation(payload.identity || payload.conversation);
  const firstArg = isRecord(args[0]) ? args[0] : null;
  if (!row || row.id !== firstArg?.conversation_id) return null;
  row.latestSequence = typeof payload.latest_sequence === "number" ? payload.latest_sequence : null;
  row.activityComplete = payload.more !== true;
  const turns = Array.isArray(payload.turns) ? payload.turns : [];
  row.activity = activityList(turns, (item) => ({ text: item.body, at: item.at || item.created_at }));
  sortActivity(row);
  return [row];
}

function normalizeFind(payload: Record<string, unknown>): DocContextRecord[] | null {
  const deals = payload.deals === undefined ? [] : payload.deals;
  if (
    !Array.isArray(payload.parties) ||
    !Array.isArray(deals) ||
    !payload.parties.every(isRecord) ||
    !deals.every(isRecord)
  ) {
    return null;
  }
  const parties = payload.parties.map((row) => {
    const role = payload.schema_version === "search.v1" ? searchDocRole(row) : null;
    return record("party", row, row.id || row.ref, row.name, [
      field("Market", row.city),
      field("Specialty", row.specialty),
      field("Role", role),
    ]);
  });
  // Identity-less search matches cannot safely become the active record.
  return [...parties, ...deals.map(deal)].filter((item): item is DocContextRecord => item !== null);
}

function normalizeBusinessRecord(
  payload: Record<string, unknown>,
  args: readonly unknown[],
): DocContextRecord[] | null {
  const firstArg = isRecord(args[0]) ? args[0] : null;
  const dataset = typeof firstArg?.dataset === "string" ? firstArg.dataset : undefined;
  const rec = isRecord(payload.record) ? payload.record : null;
  if (rec?.id !== firstArg?.id) return null;
  return normalizeCollection(rec ? [rec] : null, businessMapper(dataset, true));
}

function normalizeTourDetail(payload: Record<string, unknown>, args: readonly unknown[]): DocContextRecord[] | null {
  const tour = isRecord(payload.tour) ? payload.tour : payload;
  if (tour.id !== args[0]) return null;
  return normalizeCollection([tour], tourMapper);
}

type DocNormalizer = (payload: Record<string, unknown>, args: readonly unknown[]) => DocContextRecord[] | null;

const DOC_READ_NORMALIZERS: Readonly<Record<string, DocNormalizer>> = Object.freeze({
  getHomeAgenda: (payload) => normalizeCollection(payload.deals, deal),
  getBoard: (payload) => normalizeCollection(payload.deals, deal),
  getDeal: normalizeGetDeal,
  getLeadBoard: (payload) => normalizeCollection(payload.leads, lead),
  getWorkspace: (payload) => normalizeCollection(payload.leads, lead),
  getLeadDetail: normalizeGetLeadDetail,
  notificationFeed: (payload) =>
    normalizeCollection(payload.notifications, (row) =>
      record("notification", row, row.id, row.reason, [
        field("Priority", row.severity),
        field("Date", row.created_at),
        field("Status", row.read_at ? "Seen" : "Unseen"),
      ]),
    ),
  listDocConversations: (payload) => normalizeCollection(payload.conversations, conversation),
  readDocConversation: normalizeReadConversation,
  businessList: (payload, args) => {
    const firstArg = isRecord(args[0]) ? args[0] : null;
    const dataset = typeof firstArg?.dataset === "string" ? firstArg.dataset : undefined;
    return normalizeCollection(payload.rows, businessMapper(dataset, false));
  },
  businessRecord: normalizeBusinessRecord,
  businessActivity: (payload, args) => {
    const base = normalizeBusinessRecord(payload, args);
    const first = base?.[0];
    if (!first || !Array.isArray(payload.activities)) return null;
    first.activity = activityList(payload.activities, (item) => ({ text: item.what, at: item.when }));
    sortActivity(first);
    return base;
  },
  tourLibrary: (payload) => normalizeCollection(payload.tours, tourMapper),
  tourDetail: normalizeTourDetail,
  tourProperties: (payload) =>
    normalizeCollection(payload.items || payload.properties, (row) =>
      record("property", row, row.id || row.property_id, row.name || row.display_name, [
        field("Size", row.area_sf),
        field("Rent", row.asking_rent),
        field("Address", row.address),
      ]),
    ),
  find: (payload) => normalizeFind(payload),
  readAssuranceHealth: (payload) =>
    normalizeCollection([payload], (row) => {
      const scope = isRecord(row.scope) ? row.scope : null;
      return record("workflow", row, scope?.workflow_key, scope?.workflow_key, [
        field("Status", row.state),
        field("Capability", row.capability_stage),
      ]);
    }),
});

// Normalizers enumerate supported fields; hostile note text stays inert text.
// A malformed collection fails closed, including a successful HTTP response.
export function normalizeDocRead(
  method: string,
  payload: unknown,
  args: readonly unknown[] = [],
): DocContextRecord[] | null {
  if (method === "tourLibrary" && Array.isArray(payload)) {
    return normalizeCollection(payload, tourMapper);
  }
  if (!isRecord(payload) || payload.ok === false || payload.error) return null;
  const normalizer = Object.hasOwn(DOC_READ_NORMALIZERS, method) ? DOC_READ_NORMALIZERS[method] : undefined;
  return normalizer ? normalizer(payload, args) : null;
}

function compareRevision(a: string | number | null, b: string | number | null): number | null {
  if (a === b) return 0;
  if (a == null || b == null) return a == null ? -1 : 1;
  const numeric = (value: string | number) => typeof value === "number" || /^\d+$/.test(value);
  if (numeric(a) && numeric(b)) return Math.sign(Number(a) - Number(b));
  if (numeric(a) !== numeric(b)) return null;
  const left = parseTimestamp(String(a));
  const right = parseTimestamp(String(b));
  if (Number.isFinite(left) && Number.isFinite(right)) return Math.sign(left - right);
  return String(a).localeCompare(String(b), "en", { numeric: true });
}

// The Leads workspace request reads the whole authorized collection without
// local search/filter arguments. Retain that source across filters; its old
// scope remains ineligible until the page explicitly projects the response.
const survivesFilters = (method: string): boolean => method === "getWorkspace";

export type DocContextTicket = {
  key: string;
  method: string;
  args: readonly unknown[];
  epoch: number;
  sequence: number;
};

type DocContextRead = {
  state: "pending" | "ready" | "unavailable";
  records: DocContextRecord[];
  at: number;
  epoch: number;
};

export type DocContextSnapshot = {
  schema: "doctorcre-doc-context.v1";
  page: DocPageId;
  label: string;
  epoch: number;
  authorizationGeneration: number;
  filters: Record<string, unknown>;
  selected: { kind: string; id: string } | null;
  active: DocContextRecord | null;
  records: DocContextRecord[];
  ready: boolean;
  observedAt: string | null;
  recentActivity: DocContextActivity[];
  state: "ready" | "updating" | "unavailable";
};

function mergeLatestRecords(validReads: readonly DocContextRead[]): DocContextRecord[] {
  const unique = new Map<string, DocContextRecord>();
  for (const read of [...validReads].sort((a, b) => a.at - b.at)) {
    for (const row of read.records) {
      const key = `${row.kind}:${row.id}`;
      const previous = unique.get(key);
      const order = previous ? compareRevision(row.version, previous.version) : 1;
      if (order === null || order > 0 || (order === 0 && (row.activity.length || !previous?.activity.length))) {
        unique.set(key, row);
      }
    }
  }
  return [...unique.values()];
}

export function createDocContext({ page: initialPage = "home", now }: { page?: DocPageId; now: () => number }) {
  let page: DocPageId = initialPage;
  let epoch = 0;
  let authorizationGeneration = 0;
  let selected: { kind: string; id: string } | null = null;
  let filters: Record<string, unknown> = {};
  let reads = new Map<string, DocContextRead>();
  let tickets = new Map<string, DocContextTicket>();
  const listeners = new Set<(snapshot: DocContextSnapshot) => void>();
  const emit = () => {
    const snap = snapshot();
    for (const listener of listeners) listener(snap);
  };

  function snapshot(): DocContextSnapshot {
    // Sources retain their read state and observation time across filters,
    // but only an explicit projection makes that source eligible in this scope.
    const current = [...reads.values()].filter((read) => read.epoch === epoch || read.state === "unavailable");
    const valid = current.filter((read) => read.state === "ready" && now() - read.at < DOC_CONTEXT_TTL_MS);
    const records = mergeLatestRecords(valid);
    const active = selected
      ? (records.find((row) => row.kind === selected?.kind && row.id === selected?.id) ?? null)
      : null;
    const ready = valid.length > 0 && valid.length === current.length && (!selected || Boolean(active));
    return {
      schema: "doctorcre-doc-context.v1",
      page,
      label: DOC_PAGES[page].label,
      epoch,
      authorizationGeneration,
      filters: { ...filters },
      selected: selected ? { ...selected } : null,
      active,
      records,
      ready,
      observedAt: valid.length ? isoTimestamp(Math.min(...valid.map((read) => read.at))) : null,
      recentActivity: active?.activityComplete === false ? [] : active?.activity.slice(0, 5) || [],
      state: ready ? "ready" : current.some((read) => read.state === "pending") ? "updating" : "unavailable",
    };
  }

  const clear = () => {
    authorizationGeneration += 1;
    epoch += 1;
    selected = null;
    filters = {};
    reads.clear();
    tickets.clear();
    emit();
  };

  return {
    snapshot,
    subscribe(listener: (snap: DocContextSnapshot) => void) {
      listeners.add(listener);
      listener(snapshot());
      return () => listeners.delete(listener);
    },
    navigate(next: DocPageId, nextFilters: Record<string, unknown> = {}) {
      page = next;
      epoch += 1;
      selected = null;
      filters = { ...nextFilters };
      reads = new Map();
      tickets = new Map();
      emit();
    },
    filter(next: Record<string, unknown>) {
      epoch += 1;
      selected = null;
      filters = { ...next };
      for (const [key, ticket] of tickets) {
        if (!survivesFilters(ticket.method)) tickets.delete(key);
      }
      emit();
    },
    project(method: string, payload: unknown, args: readonly unknown[] = []): boolean {
      const source = reads.get(method);
      if (source?.state !== "ready") return false;
      let records: DocContextRecord[] | null;
      try {
        records = normalizeDocRead(method, payload, args);
      } catch {
        records = null;
      }
      if (!records) return false;
      reads.set(method, { ...source, records, epoch });
      emit();
      return true;
    },
    release(method: string) {
      reads.delete(method);
      tickets.delete(method);
      emit();
    },
    select(kind: string, id: string | number | null | undefined) {
      selected = id ? { kind, id: String(id) } : null;
      emit();
    },
    begin(method: string, args: readonly unknown[] = []): DocContextTicket | null {
      const allowed: readonly string[] = DOC_PAGES[page].reads;
      if (!allowed.includes(method)) return null;
      const key = method;
      const ticket: DocContextTicket = { key, method, args, epoch, sequence: (tickets.get(key)?.sequence || 0) + 1 };
      tickets.set(key, ticket);
      reads.set(key, { state: "pending", records: [], at: now(), epoch });
      emit();
      return ticket;
    },
    finish(
      ticket: DocContextTicket | null | undefined,
      payload: unknown,
      { at = now() }: { at?: number } = {},
    ): boolean {
      if (
        !ticket ||
        tickets.get(ticket.key) !== ticket ||
        (ticket.epoch !== epoch && !survivesFilters(ticket.method))
      ) {
        return false;
      }
      let records: DocContextRecord[] | null;
      try {
        records = normalizeDocRead(ticket.method, payload, ticket.args);
      } catch {
        records = null;
      }
      reads.set(ticket.key, {
        state: records ? "ready" : "unavailable",
        records: records || [],
        at,
        epoch: ticket.epoch,
      });
      emit();
      return records !== null;
    },
    fail(ticket: DocContextTicket | null | undefined, error: { status?: unknown; code?: unknown } = {}) {
      if (error.status === 401 || error.status === 403 || error.code === "authentication_required") {
        clear();
        return;
      }
      if (
        !ticket ||
        tickets.get(ticket.key) !== ticket ||
        (ticket.epoch !== epoch && !survivesFilters(ticket.method))
      ) {
        return;
      }
      reads.set(ticket.key, { state: "unavailable", records: [], at: now(), epoch });
      emit();
    },
    clear,
    tick: emit,
  };
}

export function docAnswer(
  context: DocContextSnapshot,
  { recordId, kind, question }: { recordId?: string | undefined; kind?: string | undefined; question: string },
): {
  state: "answered" | "unavailable" | "unknown";
  value: DocContextFieldValue;
  recordId?: string;
  version?: string | number | null;
} {
  if (question === "page") return { state: "answered", value: context.label };
  if (!context.ready) return { state: "unavailable", value: null };
  const matches = context.records.filter((row) => row.id === recordId && (!kind || row.kind === kind));
  if (matches.length !== 1) return { state: "unknown", value: null };
  const row = matches[0];
  if (!row) return { state: "unknown", value: null };
  if (question === "Recent activity") {
    const value = row.activityComplete === false ? null : (row.activity[0]?.text ?? null);
    return { state: value === null ? "unknown" : "answered", value, recordId: row.id, version: row.version };
  }
  const value = question === "Name" ? row.title : (row.fields.find((item) => item.label === question)?.value ?? null);
  return {
    state: value === null || value === "" ? "unknown" : "answered",
    value: value === "" ? null : value,
    recordId: row.id,
    version: row.version,
  };
}

export type DocSuggestion = { label: string; question: string };

const suggestion = (label: string, question: string): DocSuggestion => ({ label, question });
const priorities = suggestion(
  "Plan my day",
  "Which three things should I tackle first today? Show the deadline and the next move for each.",
);
const mail = suggestion(
  "Triage my inbox",
  "Which emails still need my reply? Rank them by urgency and link the threads.",
);
const pageSuggestions: Partial<Record<DocPageId, DocSuggestion[]>> = {
  home: [priorities, mail],
  inbox: [mail, suggestion("Find open promises", "What have I promised in email this week that still looks open?")],
  deals: [
    suggestion("Spot stalled deals", "Which deals have an overdue step or no next move? Who can unblock each one?"),
  ],
  leads: [
    suggestion(
      "Prioritize follow-ups",
      "Which lead follow-ups are overdue? Flag any contact restrictions before recommending outreach.",
    ),
  ],
  clients: [
    suggestion(
      "Find client requests",
      "Which client requests in my recent email still need an answer? Link the relevant deals.",
    ),
  ],
  vendors: [suggestion("Find a vendor", "Help me shortlist local vendors. Ask me for the trade and market first.")],
  calendar: [
    suggestion("Check deadlines", "Which deal deadlines are coming up this week? What should I prepare for each?"),
  ],
  invoices: [
    suggestion(
      "Check payment updates",
      "Find recent emails about invoices and payments. Separate promised payment dates from confirmed receipts.",
    ),
  ],
  knowledge: [
    suggestion("Find a playbook", "Which approved playbook fits my next task? Ask me what I’m working on first."),
  ],
  marketing: [
    suggestion(
      "Draft a post",
      "Draft a short post for practice owners using approved guidance. Leave out client names and deal details.",
    ),
  ],
  relationships: [
    suggestion(
      "Find introductions",
      "Who could introduce me to a new contact? Ask who I want to meet, then check our shared connections.",
    ),
  ],
  radar: [
    suggestion(
      "Scan new signals",
      "Which recent development signals could affect our clients? Include the corridor and source for each.",
    ),
  ],
  charts: [suggestion("Compare phases", "Break down open deals by phase and flag where work is piling up.")],
  anniversaries: [
    suggestion("Draft a check-in", "Draft a warm closing anniversary note that asks how the space is working out."),
  ],
  search: [
    suggestion(
      "Find a record",
      "Help me find a record across deals, leads and clients. Ask what I know about it first.",
    ),
  ],
  settings: [suggestion("Review preferences", "What preferences are you using when you answer my questions?")],
  tours: [
    suggestion(
      "Prepare a tour",
      "Make me a site tour checklist for a medical practice. Include access, utilities and build-out risks.",
    ),
  ],
};

function recordSuggestions(
  kind: string,
  value: (label: string) => DocContextFieldValue | undefined,
  today: string,
): DocSuggestion[] {
  if (kind === "deal") {
    const due = value("Due");
    const parsedDue = typeof due === "string" ? parseBusinessDate(due) : null;
    const isOverdue = typeof due === "string" && due < today && parsedDue?.status === "ready" && parsedDue.day === due;
    const next = isOverdue
      ? suggestion(
          "Check overdue work",
          "Is the overdue step still open? Check recent activity and suggest who can unblock it.",
        )
      : value("Needs attention")
        ? suggestion(
            "Find the blocker",
            "Why does this deal need attention? Cite the latest evidence and suggest a next step.",
          )
        : suggestion(
            "Plan the next move",
            "What should I do next on this deal? Check the latest activity, dates and playbook.",
          );
    return [
      next,
      suggestion(
        "Prepare for a call",
        "Give me a short call brief with the latest terms, open questions and the decision I need.",
      ),
    ];
  }
  if (kind === "lead") {
    if (value("Do not contact") || value("Stage") === "do_not_contact") {
      return [
        suggestion(
          "Review contact restrictions",
          "Summarize the contact restrictions and any internal follow-up for this lead.",
        ),
      ];
    }
    const next = value("New inquiry")
      ? suggestion(
          "Review the inquiry",
          "What did this lead ask for? Check the latest messages and draft a reply for review.",
        )
      : suggestion(
          "Qualify this lead",
          "What do we know about timing, space and budget? Which questions are still open?",
        );
    return [
      next,
      suggestion(
        "Check prior contact",
        "Summarize our recent contact with this lead and flag any outreach restrictions.",
      ),
    ];
  }
  return [
    suggestion("Brief me on this client", "Summarize this client’s active deals, key people and pending decisions."),
    suggestion("Check commitments", "What did we last promise this client? Cite the relevant emails and notes."),
  ];
}

export function docRecordHref(kind: unknown, id: unknown): string | null {
  if (
    (kind !== "deal" && kind !== "lead" && kind !== "client" && kind !== "email") ||
    typeof id !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
  ) {
    return null;
  }
  return `/doc-chats?${kind}=${id}`;
}

export type DocFocus = {
  key: string;
  label: string;
  href: string;
  suggestions: DocSuggestion[];
};

// Only an explicit selection in a fresh, authorized read can attach a record. The
// screen chooses editable suggestions locally and never supplies hidden prompt text.
export function docFocus(snapshot: Partial<DocContextSnapshot> | null | undefined): DocFocus {
  const page: DocPageId = snapshot?.page && Object.hasOwn(DOC_PAGES, snapshot.page) ? snapshot.page : "page";
  const fallback: DocFocus = {
    key: `page:${page}`,
    label: DOC_PAGES[page].label,
    href: "/doc-chats",
    suggestions: pageSuggestions[page] ?? [priorities],
  };
  const active = snapshot?.ready ? snapshot.active : null;
  if (!active) return fallback;
  const value = (label: string) => active.fields.find((item) => item.label === label)?.value;
  const kind = active.kind === "party" ? value("Role") : active.kind === "clients" ? "client" : active.kind;
  const label = withoutRecordCodes(active.title);
  if (kind === "vendors" || kind === "vendor") {
    // A vendor link starts the outreach workflow, which an ordinary question must not do.
    return {
      ...fallback,
      key: `vendor:${active.id}`,
      label,
      suggestions: [
        suggestion(
          "Review this vendor",
          `Find the vendor named ${JSON.stringify(label)}. If the match is clear, summarize recent deals, notes and outreach.`,
        ),
      ],
    };
  }
  const id = Object.hasOwn(active, "partyId") ? active.partyId : active.id;
  const href = docRecordHref(kind, id);
  if (!href || typeof kind !== "string" || typeof id !== "string") return fallback;
  const observedMs = snapshot?.observedAt ? parseTimestamp(snapshot.observedAt) : undefined;
  return {
    key: `${kind}:${id}`,
    label,
    href,
    suggestions: recordSuggestions(kind, value, businessDay(observedMs)),
  };
}
