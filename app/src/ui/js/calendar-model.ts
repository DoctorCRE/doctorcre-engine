import { criticalDateDisplayLabel } from "../../../../shared/calendar.ts";
import { BUSINESS_TIME_ZONE, businessDay, meetingTime } from "./business-date.ts";
import { createPageBudget } from "./read-budget.ts";
import { partnerName } from "./visual-system.ts";
// Calendar days use UTC arithmetic. Today uses America/Chicago.

export type CalendarView = "month" | "week" | "list";
export type OwnerScope = "both" | "joe" | "dell";
export type EntryKind = "date" | "meeting" | "tour";

export const CALENDAR_VIEWS: readonly CalendarView[] = Object.freeze(["month", "week", "list"]);
const OWNER_SCOPES: readonly OwnerScope[] = Object.freeze(["both", "joe", "dell"]);
const ENTRY_KINDS: readonly EntryKind[] = Object.freeze(["date", "meeting", "tour"]);
/** The sheet's target when it lists the dates that could not be read. */
export const UNDATED = "undated";
const READ_CONCURRENCY = 4;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;
const SHORT_MONTHS = MONTHS.map((name) => name.slice(0, 3));
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
// node-pg serialises a DATE column as midnight UTC when a view forgets the
// `to_jsonb(...)#>>'{}'` cast. Only that exact shape is accepted as a day; any
// other time of day would mean guessing which calendar day was meant.
const MIDNIGHT_PATTERN = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?(?:Z|[+-]00:?00)$/;

const KIND_LABEL: Readonly<Record<string, string>> = {
  loi_expiry: "LOI expiry",
  lease_expiration: "Lease expiration",
  option_window: "Option window",
  earnout: "Earnout",
};

export type CalendarState = {
  view: CalendarView;
  anchor: string;
  day: string | null;
  owner: OwnerScope;
  kinds: EntryKind[];
};

export type CalendarCell = { day: string; inMonth: boolean };

export type CalendarRecord = {
  kind: "deal" | null;
  name: string;
  url: string | null;
};

export type CriticalDateEntry = {
  key: string;
  deal_id: string;
  deal_name: string;
  day: string | null;
  label: string;
  kind: string | null;
  kind_label: string | null;
  source: string | null;
  note?: string | undefined;
  status: string | null;
  settled: boolean;
};

export type CalendarEntry = {
  key: string;
  type: EntryKind;
  day: string | null;
  label: string;
  settled: boolean;
  owner?: string | null | undefined;
  owners?: string[] | undefined;
  records: CalendarRecord[];
  at?: string | undefined;
  all_day?: boolean | undefined;
  end?: string | null | undefined;
  location?: string | null | undefined;
  deal_id?: string | undefined;
  deal_name?: string | undefined;
  kind?: string | null | undefined;
  kind_label?: string | null | undefined;
  source?: string | null | undefined;
  note?: string | undefined;
  status?: string | null | undefined;
};

export type FailedCalendarDeal = { deal_id: string; deal_name: string };

export type CalendarReadResult = {
  status: "loading" | "unauthorized" | "reading" | "ready" | "unavailable";
  entries: CalendarEntry[];
  undated: CalendarEntry[];
  failed: FailedCalendarDeal[];
  dealCount: number;
  readCount: number;
  actor?: string | null | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isCalendarView = (value: string | null): value is CalendarView =>
  value === "month" || value === "week" || value === "list";

const isOwnerScope = (value: string | null): value is OwnerScope =>
  value === "both" || value === "joe" || value === "dell";

const isEntryKind = (value: string): value is EntryKind => value === "date" || value === "meeting" || value === "tour";

/* ---------------------------------------------------------------- day values */

function asUtc(day: string): Date {
  const match = DAY_PATTERN.exec(day);
  if (!match) return new Date(Number.NaN);
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

function fromUtc(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** A calendar day, or null when the value is not exactly one. */
export function toDay(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const day = DAY_PATTERN.test(value) ? value : MIDNIGHT_PATTERN.exec(value)?.[1];
  if (!day) return null;
  return fromUtc(asUtc(day)) === day ? day : null;
}

/** "Oct 8", with the year only when it is not this year's; non-dates pass through. */
export function shortDay<T>(value: T, today: string | number | null | undefined): string | T {
  const day = toDay(value);
  if (!day) return value;
  const [year, month, date] = day.split("-");
  const label = `${SHORT_MONTHS[Number(month) - 1] ?? ""} ${Number(date)}`;
  return year === String(today).slice(0, 4) ? label : `${label}, ${year}`;
}

/** Strict date-only contracts share the calendar validation without midnight coercion. */
export function isCalendarDay(value: unknown): value is string {
  return typeof value === "string" && DAY_PATTERN.test(value) && toDay(value) === value;
}

export const localToday = businessDay;

export function addDays(day: string, count: number): string {
  const date = asUtc(day);
  date.setUTCDate(date.getUTCDate() + count);
  return fromUtc(date);
}

/** A month step that keeps the day of the month, clamped to the month's end. */
export function addMonths(day: string, count: number): string {
  const date = asUtc(day);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return fromUtc(target);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((asUtc(to).valueOf() - asUtc(from).valueOf()) / 86_400_000);
}

function startOfWeek(day: string): string {
  return addDays(day, -asUtc(day).getUTCDay());
}

function shortDate(day: string): string {
  const date = asUtc(day);
  return `${SHORT_MONTHS[date.getUTCMonth()] ?? ""} ${date.getUTCDate()}`;
}

/** The Sunday-first weeks that hold a day of the anchor's month: four to six. */
export function monthGrid(anchor: string): { title: string; days: CalendarCell[] } {
  const date = asUtc(anchor);
  const first = fromUtc(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)));
  const start = startOfWeek(first);
  const month = date.getUTCMonth();
  const monthDays = new Date(Date.UTC(date.getUTCFullYear(), month + 1, 0)).getUTCDate();
  const weeks = Math.ceil((asUtc(first).getUTCDay() + monthDays) / 7);
  const days = Array.from({ length: weeks * 7 }, (_, index) => {
    const day = addDays(start, index);
    return { day, inMonth: asUtc(day).getUTCMonth() === month };
  });
  return { title: `${MONTHS[month] ?? ""} ${date.getUTCFullYear()}`, days };
}

/** The anchor's Sunday-first week. */
export function weekStrip(anchor: string): { title: string; days: CalendarCell[] } {
  const start = startOfWeek(anchor);
  const days = Array.from({ length: 7 }, (_, index) => ({ day: addDays(start, index), inMonth: true }));
  const end = days[6]?.day ?? start;
  const [startYear, endYear] = [start.slice(0, 4), end.slice(0, 4)];
  let title: string;
  if (startYear !== endYear) title = `${shortDate(start)}, ${startYear} – ${shortDate(end)}, ${endYear}`;
  else if (start.slice(5, 7) !== end.slice(5, 7)) title = `${shortDate(start)} – ${shortDate(end)}, ${endYear}`;
  else title = `${shortDate(start)} – ${asUtc(end).getUTCDate()}, ${endYear}`;
  return { title, days };
}

/* ---------------------------------------------------------------- URL memory */

/** The view the address names; anything unrecognised falls back, never errors. */
export function parseCalendarState(
  search: string | null | undefined,
  today: string,
  fallback: CalendarView = "month",
): CalendarState {
  const params = new URLSearchParams(search || "");
  const requested = params.get("view");
  const day = params.get("day") === UNDATED ? UNDATED : toDay(params.get("day"));
  // A link to a day opens the month at that day, whatever the opening view; an old Day link opens its week.
  const view: CalendarView = isCalendarView(requested)
    ? requested
    : requested === "day"
      ? "week"
      : day
        ? "month"
        : fallback;
  const anchor = toDay(params.get("d")) || toDay(day) || today;
  const rawOwner = params.get("owner");
  const owner: OwnerScope = isOwnerScope(rawOwner) && OWNER_SCOPES.includes(rawOwner) ? rawOwner : "both";
  const kinds = (params.get("kind") || "")
    .split(",")
    .filter((kind): kind is EntryKind => isEntryKind(kind) && ENTRY_KINDS.includes(kind));
  return settleOpenDay({
    view,
    anchor,
    day: day || (requested === "day" ? anchor : null),
    owner,
    kinds: [...new Set(kinds)],
  });
}

/** The days a state shows: the month's weeks, or the anchor's week for Week and List. */
export function calendarLayout({ view, anchor }: Pick<CalendarState, "view" | "anchor">): {
  title: string;
  days: CalendarCell[];
} {
  return view === "month" ? monthGrid(anchor) : weekStrip(anchor);
}

/** A move that leaves the selected day outside the shown period clears it, so the pane never shows a day the grid does not. */
export function settleOpenDay(state: CalendarState): CalendarState {
  const shown = calendarLayout(state).days.some((cell) => cell.inMonth && cell.day === state.day);
  return state.day && state.day !== UNDATED && !shown ? { ...state, day: null } : state;
}

export function calendarHref(state: Partial<CalendarState> & { view: CalendarView; anchor: string }): string {
  const params = new URLSearchParams({ view: state.view, d: state.anchor });
  if (state.day) params.set("day", state.day);
  if (state.owner && state.owner !== "both") params.set("owner", state.owner);
  if (state.kinds?.length) params.set("kind", state.kinds.join(","));
  return `/calendar?${params}`;
}

/** One period forward (1) or back (-1): a month, or a week for Week and List. */
export function stepAnchor(state: CalendarState, direction: number): CalendarState {
  const anchor = state.view === "month" ? addMonths(state.anchor, direction) : addDays(state.anchor, 7 * direction);
  return { ...state, anchor };
}

/** The partners an entry belongs to. */
const entryOwners = (entry: {
  owner?: string | null | undefined;
  owners?: readonly (string | null | undefined)[] | undefined;
}): string[] =>
  (entry.owners ?? [entry.owner]).filter((owner): owner is string => typeof owner === "string" && owner.length > 0);

/** The entries the owner scope and the chosen kinds leave on screen; no kind chosen means every kind. */
export function shownEntries<
  T extends { owner?: string | null | undefined; owners?: readonly string[] | undefined; type: EntryKind },
>(
  entries: readonly T[],
  { owner = "both", kinds = [] }: { owner?: OwnerScope | undefined; kinds?: readonly EntryKind[] | undefined },
): T[] {
  return entries.filter(
    (entry) =>
      (owner === "both" || entryOwners(entry).includes(owner)) && (!kinds.length || kinds.includes(entry.type)),
  );
}

export const isPast = (entry: { day: string | null }, today: string): boolean =>
  entry.day !== null && entry.day < today;

/* ---------------------------------------------------------------- entries */

function words(slug: unknown): string {
  const text = String(slug).replace(/[_-]+/g, " ").trim();
  const first = text[0];
  return first ? first.toUpperCase() + text.slice(1) : "";
}

function kindLabel(kind: string | null): string | null {
  if (!kind) return null;
  return criticalDateDisplayLabel(KIND_LABEL[kind] || words(kind));
}

const dateText = (value: unknown): string | null => (typeof value === "string" && value ? value : null);

/**
 * One deal's critical_date rows as calendar entries. The adapters may add a
 * label/date pair. A missing status stays unknown.
 */
export function criticalDateEntries(
  deal: { id: string; name?: string | null | undefined },
  detail: { critical_dates?: readonly Record<string, unknown>[] } | null | undefined,
): { entries: CriticalDateEntry[]; undated: CriticalDateEntry[] } {
  const entries: CriticalDateEntry[] = [];
  const undated: CriticalDateEntry[] = [];
  (detail?.critical_dates || []).forEach((row, index) => {
    const kind = dateText(row?.kind);
    const namedKind = kindLabel(kind);
    const note = dateText(row?.note)?.trim();
    const rawLabel = dateText(row?.label) ?? (kind?.toLowerCase() === "other" ? null : note);
    const label = rawLabel && rawLabel !== kind ? criticalDateDisplayLabel(rawLabel) : (namedKind ?? "Critical date");
    const status = dateText(row?.status);
    const entry: CriticalDateEntry = {
      key: row?.id ? String(row.id) : `${deal.id}:${index}`,
      deal_id: deal.id,
      deal_name: deal.name || "Unnamed deal",
      day: toDay(row?.due_on ?? row?.date ?? null),
      label,
      kind,
      kind_label: namedKind,
      source: dateText(row?.source),
      ...(note && note !== label ? { note } : {}),
      status,
      settled: status === "done",
    };
    (entry.day ? entries : undated).push(entry);
  });
  return { entries, undated };
}

/** Open before settled, then by label, within each day. */
export function entriesByDay<
  T extends { day: string | null; settled: boolean; at?: string | undefined; label: string; key: string },
>(entries: readonly T[]): Map<string | null, T[]> {
  const map = new Map<string | null, T[]>();
  for (const entry of entries) {
    const list = map.get(entry.day);
    if (list) list.push(entry);
    else map.set(entry.day, [entry]);
  }
  for (const rows of map.values()) {
    // Meetings come first, in the order they start.
    rows.sort(
      (a, b) =>
        Number(a.settled) - Number(b.settled) ||
        Number(!a.at) - Number(!b.at) ||
        (a.at ?? "").localeCompare(b.at ?? "") ||
        a.label.localeCompare(b.label) ||
        a.key.localeCompare(b.key),
    );
  }
  return map;
}

export function upcomingAfter<T>(
  byDay: ReadonlyMap<string | null, readonly T[]>,
  day: string,
  limit = 3,
  horizonDays = 90,
): { day: string; entry: T }[] {
  if (!isCalendarDay(day) || !Number.isFinite(horizonDays) || horizonDays <= 0) return [];
  return [...byDay.keys()]
    .filter(
      (later): later is string => typeof later === "string" && later > day && daysBetween(day, later) <= horizonDays,
    )
    .sort()
    .flatMap((later) => (byDay.get(later) ?? []).slice(0, limit).map((entry) => ({ day: later, entry })))
    .slice(0, limit);
}

/* ---------------------------------------------------------------- timeline */

const CENTRAL_CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIME_ZONE,
  hour: "numeric",
  minute: "numeric",
  hourCycle: "h23",
});

/** Minutes past Central midnight. */
export function centralMinutes(instant: string | number | Date): number {
  const parts = Object.fromEntries(
    CENTRAL_CLOCK.formatToParts(new Date(instant)).map((part) => [part.type, part.value]),
  );
  return Number(parts.hour) * 60 + Number(parts.minute);
}

/* ---------------------------------------------------------------- template */

const RECORD_WORDS: Readonly<Record<string, string>> = { deal: "Deal" };
const dealRecord = (id: string | null | undefined, name: string): CalendarRecord => ({
  kind: "deal",
  name,
  url: id ? `/deals?deal=${encodeURIComponent(id)}` : null,
});

/** "Joe", or "Joe and Dell" for a meeting both partners attend. */
export const ownerNames = (entry: {
  owner?: string | null | undefined;
  owners?: readonly (string | null | undefined)[] | undefined;
}): string => entryOwners(entry).map(partnerName).join(" and ");

/** What an entry is for: its named records and the word for their kind, which stays blank when the kinds differ or are unknown. */
export function recordsFor(entry: { records: readonly CalendarRecord[] }): { word: string; records: CalendarRecord[] } {
  const records = entry.records.filter((record) => record.name);
  const firstKind = records[0]?.kind ?? null;
  const kind = firstKind && records.every((record) => record.kind === firstKind) ? firstKind : null;
  return { word: kind ? `${RECORD_WORDS[kind] ?? ""}${records.length > 1 ? "s" : ""}` : "", records };
}

/** When an entry happens: a critical date's day, a meeting's time, nothing for a tour. */
export function entryWhen(
  entry: { type: EntryKind; day: string | null; at?: string | undefined; all_day?: boolean | undefined },
  today: string,
): string {
  if (entry.type === "meeting") return entry.all_day ? "All day" : meetingTime(entry.at ?? "", BUSINESS_TIME_ZONE);
  if (entry.type === "tour") return "";
  return `${isPast(entry, today) ? "Passed" : "Due"} ${shortDay(entry.day, today) ?? ""}`;
}

/* ------------------------------------------------------------------- the read */

const errorStatus = (error: unknown): number | undefined =>
  isRecord(error) && typeof error.status === "number" ? error.status : undefined;

const errorCode = (error: unknown): unknown => (isRecord(error) ? error.code : undefined);

const endedSession = (error: unknown): boolean => {
  const status = errorStatus(error);
  return status === 401 || status === 403;
};

export type CalendarClient = {
  getCalendarItems?: (() => Promise<unknown>) | undefined;
  getBoard(options: { workspace: string }): Promise<unknown>;
  getDeal(dealId: string): Promise<unknown>;
  getCalendarMeetings?: ((range: { from: string; to: string }) => Promise<unknown>) | undefined;
};

export type ReadCalendarOptions = {
  concurrency?: number | undefined;
  onProgress?: ((state: CalendarReadResult) => void) | undefined;
  random?: (() => number) | undefined;
  pause?: ((ms: number) => Promise<void>) | undefined;
};

function parseCalendarItemRow(row: unknown): CalendarEntry | null {
  if (!isRecord(row)) throw new Error("Calendar date unreadable");
  const day = toDay(row.due_on);
  if (
    !day ||
    typeof row.id !== "string" ||
    !row.id ||
    typeof row.deal_id !== "string" ||
    !row.deal_id ||
    typeof row.deal_name !== "string" ||
    typeof row.kind !== "string" ||
    typeof row.done !== "boolean" ||
    (row.status !== undefined && row.status !== "confirmed" && row.status !== "proposed")
  ) {
    throw new Error("Calendar date unreadable");
  }
  if (row.done) return null;
  const note = dateText(row.note)?.trim();
  return {
    key: row.id,
    deal_id: row.deal_id,
    records: [dealRecord(row.deal_id, row.deal_name)],
    day,
    label: criticalDateDisplayLabel(row.kind),
    ...(note ? { note } : {}),
    owner: typeof row.owner === "string" ? row.owner : null,
    type: "date",
    status: row.status ?? "confirmed",
    settled: false,
  };
}

async function readEngineCalendarItems(
  getCalendarItems: () => Promise<unknown>,
  empty: Omit<CalendarReadResult, "status">,
): Promise<CalendarReadResult | null> {
  try {
    const payload = await getCalendarItems();
    const criticalDates = isRecord(payload) && Array.isArray(payload.critical_dates) ? payload.critical_dates : null;
    if (!criticalDates) throw new Error("Calendar date unreadable");
    const entries = criticalDates.map(parseCalendarItemRow).filter((entry): entry is CalendarEntry => entry !== null);
    return { ...empty, status: "ready", entries };
  } catch (error) {
    if (errorStatus(error) === 404) return null;
    return { ...empty, status: endedSession(error) ? "unauthorized" : "unavailable" };
  }
}

export async function readCalendar(
  client: CalendarClient,
  {
    concurrency = READ_CONCURRENCY,
    onProgress,
    random = Math.random,
    pause = (ms) =>
      new Promise((resolve) => {
        // eslint-disable-next-line no-restricted-syntax -- Two waits max per deal read, within the shared 100-request calendar budget.
        setTimeout(resolve, ms);
      }),
  }: ReadCalendarOptions = {},
): Promise<CalendarReadResult> {
  const empty: Omit<CalendarReadResult, "status"> = {
    entries: [],
    undated: [],
    failed: [],
    dealCount: 0,
    readCount: 0,
  };
  if (client.getCalendarItems) {
    const engineResult = await readEngineCalendarItems(client.getCalendarItems, empty);
    if (engineResult) return engineResult;
  }
  let board: unknown;
  try {
    board = await client.getBoard({ workspace: "all" });
  } catch (error) {
    return { ...empty, status: endedSession(error) ? "unauthorized" : "unavailable" };
  }
  if (!isRecord(board) || !Array.isArray(board.deals)) return { ...empty, status: "unavailable" };

  type BoardDeal = { id: string; name?: string | null | undefined; owner?: string | null | undefined };
  const deals: BoardDeal[] = board.deals
    .filter((deal): deal is Record<string, unknown> & { id: string } => isRecord(deal) && typeof deal.id === "string")
    .map((deal) => ({
      id: deal.id,
      name: typeof deal.name === "string" ? deal.name : null,
      owner: typeof deal.owner === "string" ? deal.owner : null,
    }));
  const actor = typeof board.actor === "string" ? board.actor : null;
  const entries: CalendarEntry[] = [];
  const undated: CalendarEntry[] = [];
  const failed: FailedCalendarDeal[] = [];
  let readCount = 0;
  let signedOut = false;
  let next = 0;

  const takePage = createPageBudget();
  const withJitter = (ms: number) => ms * (0.5 + random() * 0.5);
  async function getDeal(dealId: string): Promise<unknown> {
    // eslint-disable-next-line no-restricted-syntax -- Two retries max per legacy deal read, within the calendar page budget.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await client.getDeal(dealId);
      } catch (error) {
        const status = errorStatus(error);
        // The legacy MCP client exposes the status but does not carry response headers.
        if (
          !(
            status === 408 ||
            (status !== undefined && status >= 500) ||
            error instanceof TypeError ||
            errorCode(error) === "read_timeout"
          )
        ) {
          throw error;
        }
        await pause(withJitter(200 * 2 ** attempt));
        if (signedOut) throw error;
        takePage();
      }
    }
    return client.getDeal(dealId);
  }

  async function readDeal(deal: BoardDeal): Promise<void> {
    try {
      const detail = await getDeal(deal.id);
      if (!isRecord(detail) || !Array.isArray(detail.critical_dates)) throw new Error("critical_dates unreadable");
      const openDates = detail.critical_dates.filter(
        (row): row is Record<string, unknown> =>
          isRecord(row) && (row.status === "open" || (row.status === "proposed" && row.review_reason !== "superseded")),
      );
      const read = criticalDateEntries(deal, { critical_dates: openDates });
      const asDate = (row: CriticalDateEntry): CalendarEntry => ({
        ...row,
        owner: deal.owner,
        type: "date",
        records: [dealRecord(deal.id, row.deal_name)],
      });
      entries.push(...read.entries.map(asDate));
      undated.push(...read.undated.map(asDate));
      readCount += 1;
    } catch (error) {
      if (endedSession(error)) {
        signedOut = true;
        onProgress?.({ ...empty, status: "unauthorized" });
        return;
      }
      failed.push({ deal_id: deal.id, deal_name: deal.name || "Unnamed deal" });
    }
  }

  async function worker(): Promise<void> {
    // eslint-disable-next-line no-restricted-syntax -- Workers share a max of 100 pages; takePage consumes the budget before each deal read.
    while (!signedOut && next < deals.length) {
      try {
        takePage();
      } catch {
        failed.push(...deals.slice(next).map((deal) => ({ deal_id: deal.id, deal_name: deal.name || "Unnamed deal" })));
        next = deals.length;
        return;
      }
      const deal = deals[next++];
      if (!deal) return;
      await readDeal(deal);
      if (!signedOut) {
        onProgress?.({
          status: "reading",
          entries: [...entries],
          undated: [...undated],
          failed: [...failed],
          dealCount: deals.length,
          readCount,
          actor,
        });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, deals.length)) }, worker));
  if (signedOut) return { ...empty, status: "unauthorized" };
  failed.sort((a, b) => a.deal_name.localeCompare(b.deal_name));
  return { status: "ready", entries, undated, failed, dealCount: deals.length, readCount, actor };
}

/** The one state the page shows. */
export function calendarPhase(
  result: Pick<CalendarReadResult, "status" | "failed" | "entries" | "undated"> | null | undefined,
): "loading" | "unauthorized" | "reading" | "unavailable" | "partial" | "empty" | "ready" {
  if (!result || result.status === "loading") return "loading";
  if (result.status === "unauthorized") return "unauthorized";
  if (result.status === "reading") return "reading";
  if (result.status !== "ready") return "unavailable";
  if (result.failed.length > 0) return "partial";
  if (result.entries.length === 0 && result.undated.length === 0) return "empty";
  return "ready";
}

/* ---------------------------------------------------------------- meetings */

const isInstant = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const recordUrl = (value: unknown): string | null =>
  typeof value === "string" && /^\/(?:deals|relationships)\?/.test(value) ? value : null;
const SECTION_STATES = ["ready", "empty", "partial", "unavailable"];
/** One partner's stored Outlook calendar: when it synced and how far ahead it reaches. */
export type OutlookSync = { name: string; observed_at: string | null; window_end: string | null; stale: boolean };
type MeetingsRead = {
  status: "off" | "ready" | "partial" | "unavailable";
  entries: CalendarEntry[];
  notes: string[];
  outlook: OutlookSync[];
};
const UNLOADED: MeetingsRead = {
  status: "unavailable",
  entries: [],
  notes: ["Meetings could not be loaded. Refresh to try again."],
  outlook: [],
};
const OFF: MeetingsRead = { status: "off", entries: [], notes: [], outlook: [] };
const centralDay = new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TIME_ZONE, month: "short", day: "numeric" });
const syncedDay = (at: string) => centralDay.format(new Date(at));

function syncedAgo(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  return minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} hr ago`;
}

/**
 * Calendar's as-of line. A partner whose Outlook is behind leads it, so a phone that cuts the line short
 * still says so; otherwise it ends with the oldest sync and the nearest reach.
 */
export function calendarAsOf(updated: string, syncs: readonly OutlookSync[], now: number): string {
  const behind = syncs.flatMap(({ name, observed_at, stale }) => {
    if (!observed_at) return [`${name}'s Outlook not synced`];
    return stale ? [`${name}'s Outlook behind (last synced ${syncedDay(observed_at)})`] : [];
  });
  if (behind.length || !syncs.length) return [...behind, updated].join(" · ");
  const oldest = Math.min(...syncs.map((sync) => Date.parse(sync.observed_at ?? "")));
  const reaches = syncs.map((sync) => sync.window_end);
  const nearest = reaches.every(isInstant) ? reaches.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b)) : null;
  // The stored agenda's window_end is exclusive (Central midnight after its last day), so name the day before it.
  const reach = nearest ? ` · through ${centralDay.format(Date.parse(nearest) - 1)}` : "";
  return `${updated} · Outlook synced ${syncedAgo(now - oldest)}${reach}`;
}

/** The visible period as the meetings read's inclusive range. */
export const visibleRange = (days: readonly { day: string }[]): { from: string; to: string } => ({
  from: days[0]?.day ?? "",
  to: days.at(-1)?.day ?? "",
});

/** The deals a meeting matched, or else the person or company it matched. */
function meetingRecords(item: Record<string, unknown>): CalendarRecord[] {
  const matches = Array.isArray(item.possible_deals) ? item.possible_deals : [];
  const deals: CalendarRecord[] = matches.flatMap((deal) => {
    const url = isRecord(deal) ? recordUrl(deal.open_url) : null;
    return isRecord(deal) && isText(deal.name) && url ? [{ kind: "deal" as const, name: deal.name, url }] : [];
  });
  if (deals.length) return deals;
  return isText(item.context_label) ? [{ kind: null, name: item.context_label, url: recordUrl(item.open_url) }] : [];
}

function ingestMeetingItem(
  meetings: Map<string, CalendarEntry & { owners: string[] }>,
  partner: string,
  item: unknown,
): void {
  if (!isRecord(item) || !isText(item.title) || !isInstant(item.start)) throw new Error("Meeting unreadable");
  const start = new Date(item.start);
  const label = item.title.trim().replace(/\s+/g, " ");
  // The Outlook job's key is the same for every attendee's copy of a meeting.
  const key = `meeting:${isText(item.key) ? item.key : `${start.toISOString()}:${label.toLowerCase()}`}`;
  const known = meetings.get(key);
  if (known) {
    if (!known.owners.includes(partner)) known.owners.push(partner);
    return;
  }
  meetings.set(key, {
    key,
    type: "meeting",
    day: businessDay(start),
    at: start.toISOString(),
    all_day: item.all_day === true,
    end: isInstant(item.end) ? new Date(item.end).toISOString() : null,
    location: isText(item.location) ? item.location.trim().replace(/\s+/g, " ") : null,
    label,
    owners: [partner],
    records: meetingRecords(item),
    settled: false,
  });
}

function parseMeetingSection(
  meetings: Map<string, CalendarEntry & { owners: string[] }>,
  section: unknown,
): OutlookSync {
  if (
    !isRecord(section) ||
    !isText(section.partner) ||
    !isText(section.name) ||
    typeof section.state !== "string" ||
    !SECTION_STATES.includes(section.state) ||
    !Array.isArray(section.items)
  ) {
    throw new Error("Meetings unreadable");
  }
  if (section.state !== "unavailable")
    for (const item of section.items) ingestMeetingItem(meetings, section.partner, item);
  return {
    name: partnerName(section.name),
    observed_at: isInstant(section.observed_at) ? section.observed_at : null,
    window_end: isInstant(section.window_end) ? section.window_end : null,
    stale: section.stale === true,
  };
}

function parseTourSection(tours: unknown, notes: string[]): CalendarEntry[] {
  if (
    !isRecord(tours) ||
    typeof tours.state !== "string" ||
    !SECTION_STATES.includes(tours.state) ||
    !Array.isArray(tours.items)
  ) {
    throw new Error("Tours unreadable");
  }
  if (tours.state === "unavailable") {
    notes.push("Planned tours could not be loaded. Refresh to try again.");
    return [];
  }
  return tours.items.map((tour): CalendarEntry => {
    if (
      !isRecord(tour) ||
      !tour.id ||
      !isCalendarDay(tour.planned_on) ||
      !isText(tour.deal_name) ||
      typeof tour.stop_count !== "number" ||
      !Number.isInteger(tour.stop_count)
    ) {
      throw new Error("Tour unreadable");
    }
    return {
      key: `tour:${String(tour.id)}`,
      type: "tour",
      day: tour.planned_on,
      label: `${tour.stop_count} ${tour.stop_count === 1 ? "stop" : "stops"}`,
      owners: typeof tour.owner === "string" ? [tour.owner] : [],
      records: [{ kind: "deal", name: tour.deal_name, url: recordUrl(tour.open_url) }],
      settled: false,
    };
  });
}

/**
 * Both partners' meetings and planned tours for one period, as calendar
 * entries plus a note when a read failed. A partner's Outlook sync state
 * never becomes a note (owner, 2026-11-25); it shows only in the as-of line.
 * `off` means the engine does not serve the read, so the page says nothing
 * about meetings. A meeting both partners attend is one entry owned by both.
 */
export async function readMeetings(
  client: Pick<CalendarClient, "getCalendarMeetings">,
  range: { from: string; to: string },
): Promise<MeetingsRead> {
  if (!client.getCalendarMeetings) return OFF;
  let answer: unknown;
  try {
    answer = await client.getCalendarMeetings(range);
  } catch (error) {
    return errorStatus(error) === 404 ? OFF : UNLOADED;
  }
  try {
    if (!isRecord(answer) || !Array.isArray(answer.meetings)) throw new Error("Meetings unreadable");
    const notes: string[] = [];
    const meetings = new Map<string, CalendarEntry & { owners: string[] }>();
    const outlook = answer.meetings.map((section) => parseMeetingSection(meetings, section));
    const planned = parseTourSection(answer.tours, notes);
    return {
      status: notes.length ? "partial" : "ready",
      entries: [...meetings.values(), ...planned],
      notes: [...new Set(notes)],
      outlook,
    };
  } catch {
    return UNLOADED;
  }
}
