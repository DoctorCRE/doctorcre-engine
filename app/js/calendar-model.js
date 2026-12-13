import { createPageBudget } from './read-budget.mjs';
import { BUSINESS_TIME_ZONE, businessDay, meetingTime } from './business-date.js';
import { partnerName } from './visual-system.js';
// Calendar days use UTC arithmetic. Today uses America/Chicago.

export const CALENDAR_VIEWS = Object.freeze(["month", "week", "list"]);
const OWNER_SCOPES = Object.freeze(["both", "joe", "dell"]);
const ENTRY_KINDS = Object.freeze(["date", "meeting", "tour"]);
/** The sheet's target when it lists the dates that could not be read. */
export const UNDATED = "undated";
const READ_CONCURRENCY = 4;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const SHORT_MONTHS = MONTHS.map((name) => name.slice(0, 3));
const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
// node-pg serialises a DATE column as midnight UTC when a view forgets the
// `to_jsonb(...)#>>'{}'` cast. Only that exact shape is accepted as a day; any
// other time of day would mean guessing which calendar day was meant.
const MIDNIGHT_PATTERN = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?(?:Z|[+-]00:?00)$/;

const KIND_LABEL = {
  loi_expiry: "LOI expiry",
  lease_expiration: "Lease expiration",
  option_window: "Option window",
  earnout: "Earnout",
};

/* ---------------------------------------------------------------- day values */

function asUtc(day) {
  const match = DAY_PATTERN.exec(day);
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

function fromUtc(date) {
  return date.toISOString().slice(0, 10);
}

/** A calendar day, or null when the value is not exactly one. */
export function toDay(value) {
  if (typeof value !== "string") return null;
  const day = DAY_PATTERN.test(value) ? value : MIDNIGHT_PATTERN.exec(value)?.[1];
  if (!day) return null;
  return fromUtc(asUtc(day)) === day ? day : null;
}

/** "Oct 8", with the year only when it is not this year's; non-dates pass through. */
export function shortDay(value, today) {
  const day = toDay(value);
  if (!day) return value;
  const [year, month, date] = day.split("-");
  const label = `${SHORT_MONTHS[Number(month) - 1]} ${Number(date)}`;
  return year === String(today).slice(0, 4) ? label : `${label}, ${year}`;
}

/** Strict date-only contracts share the calendar validation without midnight coercion. */
export function isCalendarDay(value) {
  return typeof value === "string" && DAY_PATTERN.test(value) && toDay(value) === value;
}

export const localToday = businessDay;

export function addDays(day, count) {
  const date = asUtc(day);
  date.setUTCDate(date.getUTCDate() + count);
  return fromUtc(date);
}

/** A month step that keeps the day of the month, clamped to the month's end. */
export function addMonths(day, count) {
  const date = asUtc(day);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return fromUtc(target);
}

export function daysBetween(from, to) {
  return Math.round((asUtc(to) - asUtc(from)) / 86_400_000);
}

function startOfWeek(day) {
  return addDays(day, -asUtc(day).getUTCDay());
}

function shortDate(day) {
  const date = asUtc(day);
  return `${SHORT_MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

/** The Sunday-first weeks that hold a day of the anchor's month: four to six. */
export function monthGrid(anchor) {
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
  return { title: `${MONTHS[month]} ${date.getUTCFullYear()}`, days };
}

/** The anchor's Sunday-first week. */
export function weekStrip(anchor) {
  const start = startOfWeek(anchor);
  const days = Array.from({ length: 7 }, (_, index) => ({ day: addDays(start, index), inMonth: true }));
  const end = days[6].day;
  const [startYear, endYear] = [start.slice(0, 4), end.slice(0, 4)];
  let title;
  if (startYear !== endYear) title = `${shortDate(start)}, ${startYear} – ${shortDate(end)}, ${endYear}`;
  else if (start.slice(5, 7) !== end.slice(5, 7)) title = `${shortDate(start)} – ${shortDate(end)}, ${endYear}`;
  else title = `${shortDate(start)} – ${asUtc(end).getUTCDate()}, ${endYear}`;
  return { title, days };
}

/* ---------------------------------------------------------------- URL memory */

/** The view the address names; anything unrecognised falls back, never errors. */
export function parseCalendarState(search, today, fallback = "month") {
  const params = new URLSearchParams(search || "");
  const requested = params.get("view");
  const day = params.get("day") === UNDATED ? UNDATED : toDay(params.get("day"));
  // A link to a day opens the month at that day, whatever the opening view; an old Day link opens its week.
  const view = CALENDAR_VIEWS.includes(requested) ? requested : requested === "day" ? "week" : day ? "month" : fallback;
  const anchor = toDay(params.get("d")) || toDay(day) || today;
  const owner = OWNER_SCOPES.includes(params.get("owner")) ? params.get("owner") : "both";
  const kinds = (params.get("kind") || "").split(",").filter(kind => ENTRY_KINDS.includes(kind));
  return settleOpenDay({ view, anchor, day: day || (requested === "day" ? anchor : null), owner, kinds: [...new Set(kinds)] });
}

/** The days a state shows: the month's weeks, or the anchor's week for Week and List. */
export function calendarLayout({ view, anchor }) {
  return view === "month" ? monthGrid(anchor) : weekStrip(anchor);
}

/** A move that leaves the selected day outside the shown period clears it, so the pane never shows a day the grid does not. */
export function settleOpenDay(state) {
  const shown = calendarLayout(state).days.some(cell => cell.inMonth && cell.day === state.day);
  return state.day && state.day !== UNDATED && !shown ? { ...state, day: null } : state;
}

export function calendarHref(state) {
  const params = new URLSearchParams({ view: state.view, d: state.anchor });
  if (state.day) params.set("day", state.day);
  if (state.owner && state.owner !== "both") params.set("owner", state.owner);
  if (state.kinds?.length) params.set("kind", state.kinds.join(","));
  return `/calendar?${params}`;
}

/** One period forward (1) or back (-1): a month, or a week for Week and List. */
export function stepAnchor(state, direction) {
  const anchor = state.view === "month" ? addMonths(state.anchor, direction) : addDays(state.anchor, 7 * direction);
  return { ...state, anchor };
}

/** The partners an entry belongs to. */
const entryOwners = entry => (entry.owners ?? [entry.owner]).filter(owner => typeof owner === "string" && owner);

/** The entries the owner scope and the chosen kinds leave on screen; no kind chosen means every kind. */
export function shownEntries(entries, { owner = "both", kinds = [] }) {
  return entries.filter(entry => (owner === "both" || entryOwners(entry).includes(owner)) && (!kinds.length || kinds.includes(entry.type)));
}

/** A meeting or tour on a past day happened or did not; a critical date stays open until it is resolved. */
export const isPast = (entry, today) => entry.type !== "date" && entry.day < today;

/* ---------------------------------------------------------------- entries */

function words(slug) {
  const text = String(slug).replace(/[_-]+/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}

function kindLabel(kind) {
  if (!kind) return null;
  return KIND_LABEL[kind] || words(kind);
}

/**
 * One deal's critical_date rows as calendar entries. The adapters may add a
 * label/date pair. A missing status stays unknown.
 */
export function criticalDateEntries(deal, detail) {
  const entries = [];
  const undated = [];
  (detail?.critical_dates || []).forEach((row, index) => {
    const kind = typeof row?.kind === "string" && row.kind ? row.kind : null;
    const rawLabel = row?.label || row?.note || kind;
    const label = rawLabel && rawLabel === kind ? kindLabel(kind) : (rawLabel || "Critical date");
    const status = typeof row?.status === "string" && row.status ? row.status : null;
    const entry = {
      key: row?.id ? String(row.id) : `${deal.id}:${index}`,
      deal_id: deal.id,
      deal_name: deal.name || "Unnamed deal",
      day: toDay(row?.due_on ?? row?.date ?? null),
      label,
      kind,
      kind_label: kindLabel(kind),
      source: typeof row?.source === "string" && row.source ? row.source : null,
      status,
      settled: status === "done",
    };
    (entry.day ? entries : undated).push(entry);
  });
  return { entries, undated };
}

/** Open before settled, then by label, within each day. */
export function entriesByDay(entries) {
  const map = new Map();
  for (const entry of entries) {
    if (!map.has(entry.day)) map.set(entry.day, []);
    map.get(entry.day).push(entry);
  }
  for (const rows of map.values()) {
    // Meetings come first, in the order they start.
    rows.sort((a, b) => Number(a.settled) - Number(b.settled) || Number(!a.at) - Number(!b.at)
      || (a.at ?? "").localeCompare(b.at ?? "")
      || a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
  }
  return map;
}

export function upcomingAfter(byDay, day, limit = 3) {
  return [...byDay.keys()].filter(later => later > day).sort()
    .flatMap(later => byDay.get(later).slice(0, limit).map(entry => ({ day: later, entry }))).slice(0, limit);
}

/* ---------------------------------------------------------------- timeline */

const CENTRAL_CLOCK = new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TIME_ZONE, hour: "numeric", minute: "numeric", hourCycle: "h23" });

/** Minutes past Central midnight. */
export function centralMinutes(instant) {
  const parts = Object.fromEntries(CENTRAL_CLOCK.formatToParts(new Date(instant)).map(part => [part.type, part.value]));
  return Number(parts.hour) * 60 + Number(parts.minute);
}

/* ---------------------------------------------------------------- template */

const RECORD_WORDS = { deal: "Deal" };
const dealRecord = (id, name) => ({ kind: "deal", name, url: id ? `/deals?deal=${encodeURIComponent(id)}` : null });

/** "Joe", or "Joe and Dell" for a meeting both partners attend. */
export const ownerNames = entry => entryOwners(entry).map(partnerName).join(" and ");

/** What an entry is for: its named records and the word for their kind, which stays blank when the kinds differ or are unknown. */
export function recordsFor(entry) {
  const records = entry.records.filter(record => record.name);
  const kind = records.every(record => record.kind === records[0].kind) ? records[0]?.kind : null;
  return { word: kind ? `${RECORD_WORDS[kind]}${records.length > 1 ? "s" : ""}` : "", records };
}

/** When an entry happens: a critical date's due day and how late it is, a meeting's time, nothing for a tour. */
export function entryWhen(entry, today) {
  if (entry.type === "meeting") return entry.all_day ? "All day" : meetingTime(entry.at, BUSINESS_TIME_ZONE);
  if (entry.type === "tour") return "";
  const late = daysBetween(entry.day, today);
  const due = `Due ${shortDay(entry.day, today)}`;
  return late > 0 ? `${late} ${late === 1 ? "day" : "days"} late · ${due}` : due;
}

/* ------------------------------------------------------------------- the read */

const endedSession = (error) => error?.status === 401 || error?.status === 403;

export async function readCalendar(client, {
  concurrency = READ_CONCURRENCY, onProgress, random = Math.random,
  pause = ms => new Promise(resolve => {
    // eslint-disable-next-line no-restricted-syntax -- Two waits max per deal read, within the shared 100-request calendar budget.
    setTimeout(resolve, ms);
  }),
} = {}) {
  const empty = { entries: [], undated: [], failed: [], dealCount: 0, readCount: 0 };
  if (client.getCalendarItems) {
    try {
      const { critical_dates } = await client.getCalendarItems();
      const entries = critical_dates.flatMap(row => {
        const day = toDay(row.due_on);
        if (!day || !row.id || !row.deal_id || typeof row.deal_name !== "string" ||
            typeof row.kind !== "string" || typeof row.done !== "boolean" ||
            (row.status !== undefined && row.status !== "confirmed" && row.status !== "proposed"))
          throw new Error("Calendar date unreadable");
        if (row.done) return [];
        return [{
          key: row.id, deal_id: row.deal_id, records: [dealRecord(row.deal_id, row.deal_name)], day,
          label: row.kind, owner: row.owner, type: "date", status: row.status ?? "confirmed", settled: false,
        }];
      });
      return { ...empty, status: "ready", entries };
    } catch (error) {
      if (error?.status !== 404) return { ...empty, status: endedSession(error) ? "unauthorized" : "unavailable" };
    }
  }
  let board;
  try {
    board = await client.getBoard({ workspace: "all" });
  } catch (error) {
    return { ...empty, status: endedSession(error) ? "unauthorized" : "unavailable" };
  }
  if (!Array.isArray(board?.deals)) return { ...empty, status: "unavailable" };

  const deals = board.deals.filter((deal) => deal && typeof deal.id === "string");
  const entries = [];
  const undated = [];
  const failed = [];
  let readCount = 0;
  let signedOut = false;
  let next = 0;

  const takePage = createPageBudget();
  const withJitter = ms => ms * (0.5 + random() * 0.5);
  async function getDeal(dealId) {
    // eslint-disable-next-line no-restricted-syntax -- Two retries max per legacy deal read, within the calendar page budget.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await client.getDeal(dealId);
      } catch (error) {
        const status = error?.status;
        // The legacy MCP client exposes the status but does not carry response headers.
        if (!(status === 408 || status >= 500 || error instanceof TypeError || error?.code === "read_timeout"))
          throw error;
        await pause(withJitter(200 * 2 ** attempt));
        if (signedOut) throw error;
        takePage();
      }
    }
    return client.getDeal(dealId);
  }
  async function readDeal(deal) {
    try {
      const detail = await getDeal(deal.id);
      if (!Array.isArray(detail?.critical_dates)) throw new Error("critical_dates unreadable");
      const read = criticalDateEntries(deal, {
        critical_dates: detail.critical_dates.filter(row => row?.status === "open" || (row?.status === "proposed" && row.review_reason !== "superseded")),
      });
      const asDate = row => ({ ...row, owner: deal.owner, type: "date", records: [dealRecord(deal.id, row.deal_name)] });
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
  async function worker() {
    // eslint-disable-next-line no-restricted-syntax -- Workers share a max of 100 pages; takePage consumes the budget before each deal read.
    while (!signedOut && next < deals.length) {
      try { takePage(); }
      catch {
        failed.push(...deals.slice(next).map(deal => ({ deal_id: deal.id, deal_name: deal.name || 'Unnamed deal' })));
        next = deals.length;
        return;
      }
      await readDeal(deals[next++]);
      if (!signedOut) onProgress?.({
        status: "reading", entries: [...entries], undated: [...undated], failed: [...failed],
        dealCount: deals.length, readCount, actor: board.actor || null,
      });
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, deals.length)) }, worker));
  if (signedOut) return { ...empty, status: "unauthorized" };
  failed.sort((a, b) => a.deal_name.localeCompare(b.deal_name));
  return { status: "ready", entries, undated, failed, dealCount: deals.length, readCount, actor: board.actor || null };
}

/** The one state the page shows. */
export function calendarPhase(result) {
  if (!result || result.status === "loading") return "loading";
  if (result.status === "unauthorized") return "unauthorized";
  if (result.status === "reading") return "reading";
  if (result.status !== "ready") return "unavailable";
  if (result.failed.length > 0) return "partial";
  if (result.entries.length === 0 && result.undated.length === 0) return "empty";
  return "ready";
}

/* ---------------------------------------------------------------- meetings */

const isInstant = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const isText = value => typeof value === "string" && value.trim() !== "";
const recordUrl = value => typeof value === "string" && /^\/(?:deals|relationships)\?/.test(value) ? value : null;
const SECTION_STATES = ["ready", "empty", "partial", "unavailable"];
const UNLOADED = { status: "unavailable", entries: [], notes: ["Meetings could not be loaded. Refresh to try again."] };

/** The visible period as the meetings read's inclusive range. */
export const visibleRange = days => ({ from: days[0].day, to: days.at(-1).day });

/** The deals a meeting matched, or else the person or company it matched. */
function meetingRecords(item) {
  const matches = Array.isArray(item.possible_deals) ? item.possible_deals : [];
  const deals = matches.flatMap(deal => isText(deal?.name) && recordUrl(deal.open_url) ? [{ kind: "deal", name: deal.name, url: deal.open_url }] : []);
  if (deals.length) return deals;
  return isText(item.context_label) ? [{ kind: null, name: item.context_label, url: recordUrl(item.open_url) }] : [];
}

/**
 * Both partners' meetings and planned tours for one period, as calendar
 * entries plus a note when a read failed. A partner's Outlook sync state is
 * for whoever runs the system, so it never becomes a note (owner, 2026-11-25).
 * `off` means the engine does not serve the read, so the page says nothing
 * about meetings. A meeting both partners attend is one entry owned by both.
 */
export async function readMeetings(client, range) {
  if (!client.getCalendarMeetings) return { status: "off", entries: [], notes: [] };
  let answer;
  try {
    answer = await client.getCalendarMeetings(range);
  } catch (error) {
    return error?.status === 404 ? { status: "off", entries: [], notes: [] } : UNLOADED;
  }
  try {
    const notes = [];
    const meetings = new Map();
    for (const section of answer.meetings) {
      if (!isText(section.partner) || !isText(section.name) || !SECTION_STATES.includes(section.state) || !Array.isArray(section.items))
        throw new Error("Meetings unreadable");
      if (section.state === "unavailable") continue;
      for (const item of section.items) {
        if (!isText(item?.title) || !isInstant(item.start)) throw new Error("Meeting unreadable");
        const start = new Date(item.start);
        const label = item.title.trim().replace(/\s+/g, " ");
        // The Outlook job's key is the same for every attendee's copy of a meeting.
        const key = `meeting:${isText(item.key) ? item.key : `${start.toISOString()}:${label.toLowerCase()}`}`;
        const known = meetings.get(key);
        if (known) { if (!known.owners.includes(section.partner)) known.owners.push(section.partner); continue; }
        meetings.set(key, {
          key, type: "meeting", day: businessDay(start), at: start.toISOString(), all_day: item.all_day === true,
          end: isInstant(item.end) ? new Date(item.end).toISOString() : null,
          location: isText(item.location) ? item.location.trim().replace(/\s+/g, " ") : null,
          label, owners: [section.partner], records: meetingRecords(item), settled: false,
        });
      }
    }
    const tours = answer.tours;
    if (!SECTION_STATES.includes(tours?.state) || !Array.isArray(tours.items)) throw new Error("Tours unreadable");
    if (tours.state === "unavailable") notes.push("Planned tours could not be loaded. Refresh to try again.");
    const planned = tours.state === "unavailable" ? [] : tours.items.map(tour => {
      if (!tour?.id || !isCalendarDay(tour.planned_on) || !isText(tour.deal_name) || !Number.isInteger(tour.stop_count))
        throw new Error("Tour unreadable");
      return {
        key: `tour:${tour.id}`, type: "tour", day: tour.planned_on,
        label: `${tour.stop_count} ${tour.stop_count === 1 ? "stop" : "stops"}`, owners: [tour.owner],
        records: [{ kind: "deal", name: tour.deal_name, url: recordUrl(tour.open_url) }], settled: false,
      };
    });
    return { status: notes.length ? "partial" : "ready", entries: [...meetings.values(), ...planned], notes: [...new Set(notes)] };
  } catch {
    return UNLOADED;
  }
}
