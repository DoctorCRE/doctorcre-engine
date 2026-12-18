import { isoTimestamp, parseTimestamp } from "../../../js/business-date.js";
import { type CriticalDateEntry, criticalDateEntries, toDay } from "../../../js/calendar-model.js";
import { readHomeCallFollowups } from "../../../js/home-call-tasks.js";
import { readWithDeadline } from "./auto-refresh.ts";
import { type DealReviewRow, localDeals, scopedDeals, validDealBoard } from "./deal-review-model.ts";
import { validInvoiceTracker } from "./invoice-tracker-model.ts";
import { type LeadRecord, visibleLeads } from "./leads-model.ts";
import { validNetwork } from "./relationship-network-model.ts";

type HomeReadFn = typeof readHomeDashboard | typeof readHomeAgenda;

export function createHomeReadQueue() {
  let pending: HomeReadFn | null = null;
  return {
    request(read: HomeReadFn) {
      if (pending !== readHomeDashboard) pending = read;
    },
    take(): HomeReadFn {
      const read = pending || readHomeDashboard;
      pending = null;
      return read;
    },
  };
}

export const HIDDEN_HOME_WIDGETS = Object.freeze({
  vendors: "New vendor prospects with compatibility evidence",
  listings: "Fresh client/listing matches with listing URL, agent contact and authorized attachments",
  capture: "Doc task/idea classification and document-now/table workflow",
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// Validate the fields Home needs to identify complete feeds. Missing ranking
// evidence can leave an identified lead unranked; missing rows or identities
// cannot establish an empty feed or a count.
const validHomeRows = (payload: unknown, key: string): boolean => {
  if (!isRecord(payload) || !Array.isArray(payload[key])) return false;
  return payload[key].every((row) => isRecord(row) && typeof row.id === "string" && row.id.trim().length > 0);
};

export type AgendaDateEntry = CriticalDateEntry & { type: "date" };

export type AgendaTaskEntry = {
  key: string;
  action_id: string;
  version: unknown;
  deal_id: string;
  deal_name: string | null | undefined;
  day: string | null;
  owner: unknown;
  label: string;
  type: "task";
};

export type AgendaEntry = AgendaDateEntry | AgendaTaskEntry;

export type AgendaSnapshot = {
  entries: AgendaEntry[];
  briefTasks: AgendaTaskEntry[];
  failed: string[];
  undated: CriticalDateEntry[];
  upcoming: AgendaEntry[];
  dueToday: AgendaEntry[];
  overdue: AgendaEntry[];
};

export type DealSnapshot = {
  active: number;
  inMarket: number | null;
  national: number;
  flagged: (DealReviewRow & { overdue_since: string })[] | null;
};

export function dealSnapshot(
  board: unknown,
  scope = "team",
  agenda?: { overdue?: readonly { deal_id: string; day: string | null }[]; failed: readonly string[] } | null,
): DealSnapshot | null {
  const deals = scopedDeals(board, scope);
  if (!deals) return null;
  const local = localDeals(deals);
  // Entries arrive oldest first, so the first one per deal is how long it has waited.
  const overdue = new Map<string, string>();
  for (const entry of agenda?.overdue ?? []) {
    if (entry.day && !overdue.has(entry.deal_id)) overdue.set(entry.deal_id, entry.day);
  }
  const complete = Boolean(agenda) && !local.some((deal) => agenda?.failed.includes(deal.id));
  const flagged = complete
    ? local
        .flatMap((deal) => {
          const since = overdue.get(deal.id);
          return since ? [{ ...deal, overdue_since: since }] : [];
        })
        .sort((a, b) => a.overdue_since.localeCompare(b.overdue_since))
    : local.length
      ? null
      : [];
  return {
    active: deals.length,
    // No current contract supplies in-market membership. Neither city nor
    // pipeline stage is evidence of it; the UI retains an unknown value.
    inMarket: deals.every((deal) => typeof deal.in_market === "boolean")
      ? deals.filter((deal) => deal.in_market).length
      : null,
    national: deals.filter((deal) => deal.workspace_kind === "national_account" || deal.account_client_id).length,
    flagged,
  };
}

export function dealHref(id: string): string {
  return `/deals?deal=${encodeURIComponent(id)}`;
}

type RankedLead = LeadRecord & { score: number; created_at: string };

export function topNewLeads(
  payload: { leads?: readonly unknown[] | null | undefined } | null | undefined,
  { scope = "team", actor, now }: { scope?: string | undefined; actor?: string | null | undefined; now: number },
): RankedLead[] {
  if (!Array.isArray(payload?.leads) || (scope === "mine" && !actor)) return [];
  const validRows = payload.leads.filter((lead): lead is LeadRecord => isRecord(lead) && typeof lead.id === "string");
  return visibleLeads(validRows)
    .map((lead) => ({
      ...lead,
      score: typeof lead.score === "string" && /^-?\d+(?:\.\d+)?$/.test(lead.score) ? Number(lead.score) : lead.score,
    }))
    .filter((lead): lead is RankedLead => {
      if (typeof lead.score !== "number" || !Number.isFinite(lead.score)) return false;
      if (typeof lead.created_at !== "string") return false;
      const createdAt = parseTimestamp(lead.created_at);
      return (
        Number.isFinite(createdAt) &&
        createdAt >= now - 7 * 86_400_000 &&
        createdAt <= now &&
        (scope !== "mine" || lead.owner === actor)
      );
    })
    .sort(
      (a, b) =>
        b.score - a.score || parseTimestamp(b.created_at) - parseTimestamp(a.created_at) || a.id.localeCompare(b.id),
    )
    .slice(0, 3);
}

function collectDealAgenda(
  deal: DealReviewRow,
  detail: unknown,
  actor: string | null | undefined,
  scope: string,
  today: string,
): { failed: boolean; entries: AgendaEntry[]; briefTasks: AgendaTaskEntry[]; undated: CriticalDateEntry[] } {
  if (!isRecord(detail) || !Array.isArray(detail.critical_dates) || !Array.isArray(detail.next_actions)) {
    return { failed: true, entries: [], briefTasks: [], undated: [] };
  }
  const dateRows = detail.critical_dates.filter(isRecord);
  const taskRows = detail.next_actions.filter(
    (row): row is Record<string, unknown> =>
      isRecord(row) && typeof row.id === "string" && typeof row.status === "string",
  );
  const failed = dateRows.length !== detail.critical_dates.length || taskRows.length !== detail.next_actions.length;
  const dates = criticalDateEntries(deal, { critical_dates: dateRows });
  const entries: AgendaEntry[] = dates.entries
    .filter((entry) => !entry.settled)
    .map((entry) => ({ ...entry, type: "date" as const }));
  const briefTasks: AgendaTaskEntry[] = [];
  for (const task of taskRows) {
    const day = toDay(task.due_on);
    if (task.status !== "open" || (scope === "mine" && task.owner !== actor)) continue;
    const entry: AgendaTaskEntry = {
      key: `task:${String(task.id)}`,
      action_id: String(task.id),
      version: task.version,
      deal_id: deal.id,
      deal_name: deal.name,
      day,
      owner: task.owner,
      label: typeof task.description === "string" && task.description ? task.description : "Task",
      type: "task",
    };
    briefTasks.push(entry);
    const holdUntil = toDay(task.hold_until);
    if (!(holdUntil && holdUntil > today)) entries.push(entry);
  }
  return { failed, entries, briefTasks, undated: dates.undated };
}

export function agendaSnapshot(
  board: unknown,
  details: ReadonlyMap<string, unknown>,
  { scope = "team", today }: { scope?: string | undefined; today: string },
): AgendaSnapshot | null {
  if (!validDealBoard(board)) return null;
  const deals = scopedDeals(board, scope);
  if (!deals) return null;
  const entries: AgendaEntry[] = [];
  const briefTasks: AgendaTaskEntry[] = [];
  const failed: string[] = [];
  const undated: CriticalDateEntry[] = [];
  for (const deal of deals) {
    const collected = collectDealAgenda(deal, details.get(deal.id), board.actor, scope, today);
    if (collected.failed) failed.push(deal.id);
    undated.push(...collected.undated);
    entries.push(...collected.entries);
    briefTasks.push(...collected.briefTasks);
  }
  const priority = (entry: AgendaEntry): number => (!entry.day ? 1 : entry.day <= today ? 0 : 2);
  const order = (a: AgendaEntry, b: AgendaEntry): number =>
    priority(a) - priority(b) || (a.day || "").localeCompare(b.day || "") || a.key.localeCompare(b.key);
  entries.sort(order);
  briefTasks.sort(order);
  return {
    entries,
    briefTasks,
    failed,
    undated,
    upcoming: entries,
    dueToday: entries.filter((entry) => entry.day === today),
    overdue: entries.filter((entry) => Boolean(entry.day && entry.day < today)),
  };
}

export type HomeFeedKey = "board" | "invoices" | "leads" | "relationships" | "callTasks";

export type HomeReadStatus = { state: "loading" } | { state: "read" } | { state: "error"; code: string };

export type HomeReadResult = {
  board: unknown;
  details: Map<string, DealReviewRow>;
  leads: unknown;
  invoices: unknown;
  relationships: unknown;
  callTasks: unknown;
  unauthorized: boolean;
  updatedAt: string | null;
  loading: boolean;
  reads: Partial<Record<HomeFeedKey, HomeReadStatus>>;
};

export type HomeClient = {
  getHomeAgenda(options?: { signal?: AbortSignal }): Promise<unknown>;
  getInvoiceTracker(options?: { signal?: AbortSignal }): Promise<unknown>;
  getLeadBoard(options?: { signal?: AbortSignal }): Promise<unknown>;
  getRelationshipNetwork(options?: { signal?: AbortSignal }): Promise<unknown>;
  getPostCallFollowups(options?: { signal?: AbortSignal }): Promise<unknown>;
};

export type ReadHomeOptions = {
  now: () => number;
  onUpdate?: ((result: HomeReadResult) => void) | undefined;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
};

type FeedTuple = readonly [Exclude<HomeFeedKey, "board">, (signal?: AbortSignal) => Promise<unknown>];

function validateHomeFeed(name: HomeFeedKey, value: unknown, nowMs: number): void {
  if (name === "invoices" && !validInvoiceTracker(value)) {
    throw Object.assign(new Error("Invoices unavailable"), { code: "invalid_payload" });
  }
  if (name === "relationships") {
    const validUntil =
      isRecord(value) && typeof value.valid_until === "string" ? parseTimestamp(value.valid_until) : NaN;
    if (!validNetwork(value) || validUntil <= nowMs) {
      throw Object.assign(new Error("Relationships unavailable"), { code: "invalid_payload" });
    }
  }
  if (name === "board") {
    const boardValid =
      validDealBoard(value) &&
      value.schema_version === "home-agenda.v1" &&
      typeof value.actor === "string" &&
      value.actor.trim().length > 0 &&
      new Set(value.deals.map((deal) => deal.id)).size === value.deals.length;
    if (!boardValid) {
      throw Object.assign(new Error("Home board unavailable"), { code: "malformed_response" });
    }
  }
  if (name === "leads" && !validHomeRows(value, "leads")) {
    throw Object.assign(new Error("Home board unavailable"), { code: "malformed_response" });
  }
}

// A single bounded snapshot supplies flags, dates and tasks. Slow or failed optional
// data never prevents the deals from arriving. Every read has a deadline.
export function readHomeDashboard(client: HomeClient, options: ReadHomeOptions): Promise<HomeReadResult> {
  return readHome(
    client,
    [
      ["invoices", (signal) => client.getInvoiceTracker(signal ? { signal } : {})],
      ["leads", (signal) => client.getLeadBoard(signal ? { signal } : {})],
      ["relationships", (signal) => client.getRelationshipNetwork(signal ? { signal } : {})],
      ["callTasks", (signal) => readHomeCallFollowups(client, signal ? { signal } : {})],
    ],
    options,
  );
}

export function readHomeAgenda(client: HomeClient, options: ReadHomeOptions): Promise<HomeReadResult> {
  return readHome(client, [], options);
}

async function readHome(
  client: HomeClient,
  feeds: readonly FeedTuple[],
  { now, onUpdate = () => {}, timeoutMs = 10_000, signal }: ReadHomeOptions,
): Promise<HomeReadResult> {
  const reads: Partial<Record<HomeFeedKey, HomeReadStatus>> = { board: { state: "loading" } };
  for (const [key] of feeds) reads[key] = { state: "loading" };
  const result: HomeReadResult = {
    board: null,
    details: new Map(),
    leads: null,
    invoices: null,
    relationships: null,
    callTasks: null,
    unauthorized: false,
    updatedAt: null,
    loading: true,
    reads,
  };
  const publish = () => onUpdate(result);
  const take = async (name: HomeFeedKey, read: (readSignal?: AbortSignal) => Promise<unknown>) => {
    try {
      if (signal?.aborted) return;
      const value = await readWithDeadline(read, { timeoutMs, signal });
      validateHomeFeed(name, value, now());
      result[name] = value;
      result.reads[name] = { state: "read" };
      if (name === "board") {
        for (const deal of scopedDeals(value, "team") ?? []) result.details.set(deal.id, deal);
      }
      result.updatedAt = isoTimestamp(now());
    } catch (error) {
      result[name] = null;
      const code = isRecord(error) && typeof error.code === "string" && error.code ? error.code : "unavailable";
      result.reads[name] = { state: "error", code };
      const status = isRecord(error) && typeof error.status === "number" ? error.status : undefined;
      if (status === 401 || status === 403) result.unauthorized = true;
    }
    publish();
  };
  const board = take("board", (readSignal) => client.getHomeAgenda(readSignal ? { signal: readSignal } : {}));
  await Promise.all([board, ...feeds.map(([key, read]) => take(key, read))]);
  result.loading = false;
  publish();
  return result;
}
