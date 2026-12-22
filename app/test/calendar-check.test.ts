import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

type CalendarModelModule = {
  addDays: (day: string, count: number) => string;
  addMonths: (day: string, count: number) => string;
  CALENDAR_VIEWS: readonly string[];
  calendarHref: (state: CalendarState) => string;
  calendarPhase: (result: Pick<CalendarRead, "status"> & Partial<CalendarRead>) => string;
  criticalDateEntries: (deal: object, detail: unknown) => { entries: CalendarEntry[]; undated: CalendarEntry[] };
  daysBetween: (from: string, to: string) => number;
  entriesByDay: <T extends { day: string }>(entries: T[]) => Map<string, T[]>;
  entryWhen: (entry: { type: string; day: string }, today: string) => string;
  isPast: (entry: { type: string; day: string }, today: string) => boolean;
  localToday: (date: Date) => string;
  monthGrid: (day: string) => DayLayout;
  ownerNames: (entry: object) => string;
  parseCalendarState: (search: string | undefined, today: string, fallback?: string) => CalendarState;
  readCalendar: (
    client: CalendarClient,
    options?: {
      random?: () => number;
      pause?: (ms: number) => Promise<unknown>;
      concurrency?: number;
      maxDeals?: number;
    },
  ) => Promise<CalendarRead>;
  readMeetings: (
    client: CalendarClient,
    range: { from: string; to: string },
  ) => Promise<{ status: string; entries: CalendarEntry[] }>;
  recordsFor: (entry: object) => { word: string; records: { name: string; url: string | null }[] };
  settleOpenDay: (state: CalendarState) => CalendarState;
  shownEntries: <T>(entries: T[], filters: CalendarFilters) => T[];
  stepAnchor: (state: CalendarState, direction: number) => CalendarState;
  toDay: (input: unknown) => string | null;
  UNDATED: string;
  upcomingAfter: <T>(
    days: Map<string, T[]>,
    day: string,
    limit?: number,
    horizonDays?: number,
  ) => {
    day: string;
    entry: T;
  }[];
  weekStrip: (day: string) => DayLayout;
};
const calendarModelModule: unknown = await import(import.meta.resolve("../src/ui/js/calendar-model.ts"));
// The legacy calendar-model.js module has no types for these exports.
const calendarModelExports = calendarModelModule as CalendarModelModule;
const {
  addDays,
  addMonths,
  CALENDAR_VIEWS,
  calendarHref,
  calendarPhase,
  criticalDateEntries,
  daysBetween,
  entriesByDay,
  entryWhen,
  isPast,
  localToday,
  monthGrid,
  ownerNames,
  parseCalendarState,
  readCalendar,
  readMeetings,
  recordsFor,
  settleOpenDay,
  shownEntries,
  stepAnchor,
  toDay,
  UNDATED,
  upcomingAfter,
  weekStrip,
} = calendarModelExports;

type CalendarEntry = {
  key: string;
  day: string;
  type: string;
  label: string;
  status?: string;
  settled?: boolean;
  source?: string;
  kind?: string;
  location?: string | null;
};
type CalendarState = { view: string; anchor: string; day: string | null; owner?: string; kinds?: string[] };
type CalendarClient = {
  getBoard?: (options: { workspace: string }) => Promise<unknown>;
  getDeal?: (id: string) => Promise<unknown>;
  getCalendarItems?: () => Promise<unknown>;
  getCalendarMeetings?: (range: { from: string; to: string }) => Promise<unknown>;
};
type CalendarRead = {
  entries: CalendarEntry[];
  undated: CalendarEntry[];
  failed: { deal_id: string; deal_name: string }[];
  status: string;
  dealCount: number;
  readCount: number;
};
type CalendarFilters = { owner?: string; kinds?: string[] };
type DayLayout = { title: string; days: { day: string; inMonth: boolean }[] };

// V5-UX-B04 — the critical-dates Calendar.
//
// The calendar is a READ surface over two verbs the app already pins:
// `deal-room-board` (which deals exist) and `get-deal-room` (each deal's own
// critical_date rows, every horizon — not today-triage's 14-day window). These
// tests pin four things:
//
//   1. the date arithmetic is calendar arithmetic on YYYY-MM-DD, never on a
//      local clock that can slide a date across midnight;
//   2. the read is honest — a deal that could not be read makes the page
//      PARTIAL and names the deal, a row with no readable date is listed as
//      undated instead of being dropped, and a signed-out session shows nothing;
//   3. the URL is the view's memory (view, anchor, selected day, owner, kinds);
//   4. the stylesheet keeps the v2 craft rules: no motion of its own, no
//      gradients, no edge stripes, token colours and the type ramp.
import test from "node:test";
import { uiBundle } from "../scripts/ui-bundle.ts";

const ROOT = new URL("../", import.meta.url);
const read = (path: string) => readFile(new URL(path, ROOT), "utf8");

/* ------------------------------------------------------------ date arithmetic */

test("toDay accepts a calendar date and node-pg's midnight timestamp, and refuses anything it would have to guess", () => {
  assert.equal(toDay("2026-09-30"), "2026-09-30");
  assert.equal(toDay("2026-09-30T00:00:00.000Z"), "2026-09-30");
  assert.equal(toDay("2026-09-30T00:00:00Z"), "2026-09-30");
  assert.equal(toDay("2026-09-30T00:00:00+00:00"), "2026-09-30");
  assert.equal(toDay("2026-09-30T14:00:00.000Z"), null, "a time of day is not a calendar date");
  assert.equal(toDay("2026-02-30"), null, "an impossible date is refused, not rolled over");
  assert.equal(toDay("next Tuesday"), null);
  assert.equal(toDay(null), null);
  assert.equal(toDay(undefined), null);
  assert.equal(toDay(20260930), null);
});

test("day arithmetic crosses month and year ends, and a month step clamps to the month's last day", () => {
  assert.equal(addDays("2026-09-30", 1), "2026-10-01");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2028-01-31", 1), "2028-02-29", "a leap year keeps the 29th");
  assert.equal(addMonths("2026-12-15", 1), "2027-01-15");
  assert.equal(addMonths("2026-01-15", -1), "2025-12-15");
  assert.equal(daysBetween("2026-09-24", "2026-10-01"), 7);
  assert.equal(daysBetween("2026-09-24", "2026-09-20"), -4);
});

test("today follows the Chicago business calendar across UTC midnight", () => {
  assert.equal(localToday(new Date("2026-09-25T04:00:00Z")), "2026-09-24");
  assert.equal(localToday(new Date("2026-09-25T05:00:00Z")), "2026-09-25");
});

test("the month grid is the Sunday-first weeks holding the anchor's month, with the month marked", () => {
  const grid = monthGrid("2026-09-24");
  assert.equal(grid.title, "September 2026");
  assert.equal(grid.days.length, 35, "September 2026 spans five weeks, so no week of only October shows");
  assert.equal(required(grid.days[0]).day, "2026-08-30", "Sep 1 2026 is a Tuesday, so the grid opens on Sunday Aug 30");
  assert.equal(required(grid.days[2]).day, "2026-09-01");
  assert.equal(required(grid.days[2]).inMonth, true);
  assert.equal(required(grid.days[0]).inMonth, false);
  assert.equal(grid.days.filter((cell) => cell.inMonth).length, 30);
  assert.equal(required(grid.days[34]).day, "2026-10-03");
  assert.equal(monthGrid("2026-10-01").days.length, 35, "October 2026 ends on a Saturday row");
  assert.equal(monthGrid("2026-08-01").days.length, 42, "August 2026 opens on a Saturday and needs six weeks");
  assert.equal(monthGrid("2026-02-01").days.length, 28, "February 2026 fills exactly four weeks");
});

test("the week strip is the anchor's Sunday-first week with a readable range title", () => {
  const week = weekStrip("2026-09-24");
  assert.deepEqual(
    week.days.map((cell) => cell.day),
    ["2026-09-20", "2026-09-21", "2026-09-22", "2026-09-23", "2026-09-24", "2026-09-25", "2026-09-26"],
  );
  assert.equal(week.title, "Sep 20 – 26, 2026");
  assert.equal(weekStrip("2026-09-30").title, "Sep 27 – Oct 3, 2026");
  assert.equal(weekStrip("2026-12-31").title, "Dec 27, 2026 – Jan 2, 2027");
});

/* ---------------------------------------------------------------- URL memory */

test("the address is the view's memory: view, anchor, chosen day, owner and kinds round-trip, and junk is dropped", () => {
  const today = "2026-09-24";
  const plain = { view: "month", anchor: today, day: null, owner: "both", kinds: [] };
  assert.deepEqual(parseCalendarState("", today), plain);
  assert.deepEqual(parseCalendarState("", today, "list"), { ...plain, view: "list" });
  assert.equal(parseCalendarState("?view=month", today, "list").view, "month");
  assert.equal(parseCalendarState("?day=2026-10-07", today, "list").view, "month");
  const state = parseCalendarState("?view=week&d=2026-10-05&day=2026-10-07&owner=dell&kind=meeting,tour", today);
  assert.deepEqual(state, {
    view: "week",
    anchor: "2026-10-05",
    day: "2026-10-07",
    owner: "dell",
    kinds: ["meeting", "tour"],
  });
  assert.equal(calendarHref(state), "/calendar?view=week&d=2026-10-05&day=2026-10-07&owner=dell&kind=meeting%2Ctour");
  assert.deepEqual(parseCalendarState(calendarHref(state).split("?")[1], today), state);
  assert.deepEqual(parseCalendarState("?view=year&d=soon&day=2026-02-30&owner=sam&kind=step", today), plain);
  assert.equal(calendarHref(plain), "/calendar?view=month&d=2026-09-24");
  assert.deepEqual(CALENDAR_VIEWS, ["month", "week", "list"]);
  const undated = parseCalendarState("?view=list&d=2026-10-05&day=undated", today);
  assert.equal(undated.day, UNDATED, "the undated list survives any move");
  assert.deepEqual(parseCalendarState(calendarHref(undated).split("?")[1], today), undated);
  assert.deepEqual(
    parseCalendarState("?view=day&d=2026-10-05", today),
    { ...plain, view: "week", anchor: "2026-10-05", day: "2026-10-05" },
    "an old Day link opens that day in its week",
  );
});

test("the owner scope and the chosen kinds decide which entries are shown", () => {
  const entries = [
    { key: "a", type: "date", owner: "joe" },
    { key: "b", type: "meeting", owners: ["joe", "dell"] },
    { key: "c", type: "tour", owners: ["dell"] },
    { key: "d", type: "date", owner: null },
  ];
  const keys = (filters: CalendarFilters) => shownEntries(entries, filters).map((entry) => entry.key);
  assert.deepEqual(keys({}), ["a", "b", "c", "d"]);
  assert.deepEqual(keys({ owner: "dell" }), ["b", "c"], "a shared meeting shows for either partner");
  assert.deepEqual(keys({ owner: "both", kinds: ["date"] }), ["a", "d"]);
  assert.deepEqual(keys({ owner: "joe", kinds: ["meeting", "tour"] }), ["b"]);
});

test("the open day stays only while the shown period holds it", () => {
  const open = { view: "month", anchor: "2026-10-01", day: "2026-10-29" };
  assert.deepEqual(settleOpenDay(open), open);
  assert.equal(settleOpenDay(stepAnchor(open, 1)).day, null, "next month closes it");
  assert.equal(settleOpenDay({ ...open, view: "week", anchor: "2026-10-29" }).day, "2026-10-29", "its week keeps it");
  assert.equal(settleOpenDay({ ...open, view: "week" }).day, null, "another week closes it");
  assert.equal(
    parseCalendarState("?view=month&d=2026-10-01&day=2026-11-12", "2026-10-20").day,
    null,
    "an address cannot open a hidden day",
  );
  assert.deepEqual(
    parseCalendarState("?day=2026-12-15", "2026-10-20"),
    { view: "month", anchor: "2026-12-15", day: "2026-12-15", owner: "both", kinds: [] },
    "a link with a day and no anchor opens that day's month",
  );
});

test("stepping moves a month, or a week for Week and List", () => {
  const month = { view: "month", anchor: "2026-09-24", day: null };
  assert.equal(stepAnchor(month, 1).anchor, "2026-10-24");
  assert.equal(stepAnchor(month, -1).anchor, "2026-08-24");
  const week = { view: "week", anchor: "2026-09-24", day: "2026-09-25" };
  assert.equal(stepAnchor(week, 1).anchor, "2026-10-01");
  assert.equal(stepAnchor(week, 1).day, "2026-09-25", "a step keeps the selected day");
  assert.equal(stepAnchor({ ...week, view: "list" }, -1).anchor, "2026-09-17");
});

/* ------------------------------------------------------------------- the past */

test("a meeting, tour or critical date on an earlier day has passed", () => {
  const today = "2026-09-24";
  assert.equal(isPast({ day: "2026-09-20", type: "meeting" }, today), true);
  assert.equal(isPast({ day: "2026-09-20", type: "tour" }, today), true);
  assert.equal(isPast({ day: "2026-09-20", type: "date" }, today), true);
  assert.equal(isPast({ day: today, type: "date" }, today), false);
  assert.equal(isPast({ day: today, type: "meeting" }, today), false);
});

/* ------------------------------------------------------------- the entries */

const deal = { id: "d1", name: "Demo Crestview Dental", phase: "Negotiation", owner: "joe", operating_state: "active" };

test("a live get-deal-room row becomes an entry with its label, kind, source and status, and a row with no readable date is kept as undated", () => {
  const detail = {
    critical_dates: [
      {
        id: "cd-1",
        kind: "loi_expiry",
        due_on: "2026-10-02",
        note: "LOI expires",
        source: "LOI draft v3",
        status: "open",
        label: "LOI expires",
        date: "2026-10-02",
      },
      {
        id: "cd-2",
        kind: "option_window",
        due_on: "2026-09-01",
        note: null,
        source: "lease §4",
        status: "done",
        label: "option_window",
        date: "2026-09-01",
      },
      {
        id: "cd-3",
        kind: "earnout",
        due_on: null,
        note: "Earnout",
        source: null,
        status: "open",
        label: "Earnout",
        date: null,
      },
    ],
  };
  const { entries, undated } = criticalDateEntries(deal, detail);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0], {
    key: "cd-1",
    deal_id: "d1",
    deal_name: "Demo Crestview Dental",
    day: "2026-10-02",
    label: "LOI expires",
    kind: "loi_expiry",
    kind_label: "LOI expiry",
    source: "LOI draft v3",
    status: "open",
    settled: false,
  });
  assert.equal(required(entries[1]).settled, true, "a done date is settled");
  assert.equal(required(entries[1]).label, "Option window", "a bare kind slug is shown as words");
  assert.equal(undated.length, 1);
  assert.equal(required(undated[0]).label, "Earnout");
  assert.equal(required(undated[0]).day, null);
});

test("the fixture adapter's {label, date} rows read the same way, with stable keys", () => {
  const { entries } = criticalDateEntries(deal, {
    critical_dates: [{ label: "Lease commencement", date: "2026-11-01" }],
  });
  assert.equal(required(entries[0]).key, "d1:0");
  assert.equal(required(entries[0]).day, "2026-11-01");
  assert.equal(required(entries[0]).status, null, "a missing status is unknown, not open");
  assert.equal(required(entries[0]).settled, false);
  assert.equal(required(entries[0]).source, null);
});

test("entriesByDay groups by day and orders open before settled, then by label", () => {
  const rows = [
    { key: "b", day: "2026-10-02", label: "Zeta", settled: false },
    { key: "a", day: "2026-10-02", label: "Alpha", settled: true },
    { key: "c", day: "2026-10-02", label: "Beta", settled: false },
    { key: "d", day: "2026-10-03", label: "Gamma", settled: false },
  ];
  const map = entriesByDay(rows);
  assert.deepEqual(
    required(map.get("2026-10-02")).map((row) => row.key),
    ["c", "b", "a"],
  );
  assert.equal(required(map.get("2026-10-03")).length, 1);
});

test("upcomingAfter takes the first later entries across days in calendar order", () => {
  const first = { key: "a" };
  const second = { key: "b" };
  const third = { key: "c" };
  const fourth = { key: "d" };
  const byDay = new Map([
    ["2026-10-08", [third, fourth]],
    ["2026-10-02", [{ key: "earlier" }]],
    ["2026-10-04", []],
    ["2026-10-06", [first, second]],
    ["2026-10-03", [{ key: "today" }]],
  ]);
  assert.deepEqual(upcomingAfter(byDay, "2026-10-03"), [
    { day: "2026-10-06", entry: first },
    { day: "2026-10-06", entry: second },
    { day: "2026-10-08", entry: third },
  ]);
  assert.deepEqual(upcomingAfter(byDay, "2026-10-03", 1), [{ day: "2026-10-06", entry: first }]);
  assert.deepEqual(upcomingAfter(byDay, "2026-10-03", 0), []);
  assert.deepEqual(upcomingAfter(byDay, "2026-10-08"), []);
});

test("upcomingAfter includes day 90 across a leap February and excludes later days", () => {
  const byDay = new Map([
    ["2033-01-01", ["lease end"]],
    ["2028-04-01", ["day 91"]],
    ["2028-03-31", ["day 90"]],
  ]);
  assert.deepEqual(upcomingAfter(byDay, "2028-01-01"), [{ day: "2028-03-31", entry: "day 90" }]);
});

test("upcomingAfter handles a custom horizon over leap day and month end", () => {
  const byDay = new Map([
    ["2028-02-29", ["leap day"]],
    ["2028-03-01", ["month start"]],
    ["2028-03-02", ["later"]],
  ]);
  assert.deepEqual(upcomingAfter(byDay, "2028-02-28", 3, 2), [
    { day: "2028-02-29", entry: "leap day" },
    { day: "2028-03-01", entry: "month start" },
  ]);
});

test("upcomingAfter returns no entries for a zero horizon or an invalid selected day", () => {
  const byDay = new Map([["2028-03-01", ["later"]]]);
  assert.deepEqual(upcomingAfter(byDay, "2028-02-28", 3, 0), []);
  assert.deepEqual(upcomingAfter(byDay, "2028-02-30"), []);
});

/* ------------------------------------------------------------------ the read */

function stubClient({
  board,
  details = {},
  boardError = null,
  detailErrors = {},
}: {
  board?: unknown;
  details?: Record<string, unknown>;
  boardError?: Error | null;
  detailErrors?: Record<string, Error>;
} = {}) {
  const calls: [string, unknown][] = [];
  const client: CalendarClient & { calls: [string, unknown][] } = {
    calls,
    async getBoard(options: { workspace: string }) {
      calls.push(["getBoard", options]);
      if (boardError) throw boardError;
      return board;
    },
    async getDeal(id: string) {
      calls.push(["getDeal", id]);
      if (detailErrors[id]) throw detailErrors[id];
      return details[id];
    },
  };
  return client;
}

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

test("readCalendar reads the board once and every deal's own record, and reports ready with every entry", async () => {
  const client = stubClient({
    board: { actor: "joe", deals: [deal, { ...deal, id: "d2", name: "Demo Bayside Ortho" }] },
    details: {
      d1: {
        critical_dates: [
          { id: "x", kind: "loi_expiry", due_on: "2026-10-02", note: "LOI", source: "s", status: "open" },
        ],
      },
      d2: { critical_dates: [] },
    },
  });
  const result = await readCalendar(client);
  assert.equal(result.status, "ready");
  assert.equal(result.dealCount, 2);
  assert.equal(result.readCount, 2);
  assert.equal(result.entries.length, 1);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(client.calls[0], ["getBoard", { workspace: "all" }]);
  assert.deepEqual(
    client.calls
      .slice(1)
      .map((call) => call[1])
      .sort(),
    ["d1", "d2"],
  );
  assert.equal(calendarPhase(result), "ready");
});

test("calendar dates keep their record, owner, and due date when the feed includes reminders", async () => {
  const step = (id: string, record_kind: string | undefined, record_label: string, due_on: string, owner = "joe") => ({
    id,
    what: `Example step ${id}`,
    why: null,
    owner,
    record_kind,
    record_label,
    due_on,
    display_on: due_on,
    days_late: Math.max(0, daysBetween(due_on, "2026-10-20")),
    open_url: `/relationships?node=party:${id}`,
  });
  const { entries } = await readCalendar({
    getCalendarItems: async () => ({
      critical_dates: [
        {
          id: "c1",
          deal_id: "d1",
          deal_name: "Example lease",
          owner: "dell",
          kind: "LOI expiry",
          due_on: "2026-10-25",
          done: false,
        },
      ],
      next_steps: [
        step("s1", "deal", "Example lease", "2026-10-17"),
        step("s2", "vendor", "Example Supply", "2026-10-19", "dell"),
        step("s3", "building", "Example Tower", "2026-10-20"),
        // An engine from before record_kind still names the record.
        { ...step("s4", undefined, "Example Clinic", "2026-10-21"), record_kind: undefined },
      ],
    }),
  });
  const template = (entry: CalendarEntry) => {
    const { word, records } = recordsFor(entry);
    return [
      entry.label,
      word,
      records.map((record) => `${record.name} ${record.url}`).join(", "),
      ownerNames(entry),
      entryWhen(entry, "2026-10-20"),
    ];
  };
  assert.deepEqual(entries.map(template), [
    ["LOI expiry", "Deal", "Example lease /deals?deal=d1", "Dell", "Due Oct 25"],
  ]);
  const meeting = {
    type: "meeting",
    day: "2026-10-20",
    at: "2026-10-20T15:00:00.000Z",
    owners: ["joe", "dell"],
    records: [
      { kind: "deal", name: "Example lease", url: null },
      { kind: null, name: "Example Person", url: null },
    ],
  };
  assert.deepEqual(
    [recordsFor(meeting).word, ownerNames(meeting), entryWhen(meeting, "2026-10-20")],
    ["", "Joe and Dell", "10:00 AM"],
  );
  assert.equal(
    recordsFor({
      records: [
        { kind: "deal", name: "A" },
        { kind: "deal", name: "B" },
      ],
    }).word,
    "Deals",
  );
  assert.equal(entryWhen({ type: "tour", day: "2026-10-18" }, "2026-10-20"), "");
  assert.equal(entryWhen({ type: "date", day: "2026-10-18" }, "2026-10-20"), "Passed Oct 18");
  assert.equal(entryWhen({ type: "date", day: "2026-10-20" }, "2026-10-20"), "Due Oct 20");
});

test("Calendar reads Engine dates and meetings through the bundled wire parsers", async () => {
  const bundle = await uiBundle(read, "src/ui/calendar-side-panel.ts");
  const wire: unknown = await import(`data:text/javascript;base64,${bundle.toString("base64")}`);
  // The bundle above is built from the Calendar wire parsers.
  const { parseCalendarDates, parseCalendarMeetings } = wire as {
    parseCalendarDates: (payload: unknown) => unknown;
    parseCalendarMeetings: (payload: unknown) => unknown;
  };
  const day = "2026-12-01";
  const range = { from: day, to: day };
  const dates = {
    schema_version: "calendar-critical-dates.v1",
    critical_dates: [
      {
        id: "date-1",
        deal_id: "deal-1",
        deal_name: "Example Deal",
        owner: "joe",
        due_on: day,
        kind: "LOI expiry",
        done: false,
      },
    ],
  };
  const meetings = {
    ok: true,
    schema_version: "calendar-meetings.v1",
    ...range,
    meetings: [
      {
        partner: "joe",
        name: "Alex Example",
        state: "ready",
        items: [
          {
            title: "Example meeting",
            start: `${day}T15:00:00Z`,
            end: `${day}T16:00:00Z`,
            location: "  Example   Conference\n Room  ",
          },
          { title: "Example check-in", start: `${day}T16:00:00Z`, location: "   " },
          { title: "Example handoff", start: `${day}T17:00:00Z` },
          { title: "Late call", start: "2026-12-02T05:30:00Z", end: "2026-12-02T06:30:00Z" },
          { title: "Office closed", start: `${day}T06:00:00Z`, end: "2026-12-02T06:00:00Z", all_day: true },
        ],
      },
    ],
    tours: { state: "empty", reason: null, items: [] },
  };
  const dated = await readCalendar({ getCalendarItems: async () => parseCalendarDates(dates) });
  assert.deepEqual(
    dated.entries.map(({ day, label }) => [day, label]),
    [[day, "LOI expiry"]],
  );
  const schedule = await readMeetings({ getCalendarMeetings: async () => parseCalendarMeetings(meetings) }, range);
  assert.deepEqual(
    schedule.entries.map((entry) => [entry.day, entry.label, entry.location, entryWhen(entry, day)]),
    [
      [day, "Example meeting", "Example Conference Room", "9:00 AM"],
      [day, "Example check-in", null, "10:00 AM"],
      [day, "Example handoff", null, "11:00 AM"],
      [day, "Late call", null, "11:30 PM"],
      [day, "Office closed", null, "All day"],
    ],
  );
  const { meetings: sections, ...missingMeetings } = meetings;
  assert.equal(
    (
      await readMeetings(
        {
          getCalendarMeetings: async () => parseCalendarMeetings({ ...missingMeetings, sections }),
        },
        range,
      )
    ).status,
    "unavailable",
  );
});

test("Calendar uses individual deal reads only when the engine read is missing", async () => {
  const cases: [number, string][] = [
    [404, "empty"],
    [401, "unauthorized"],
    [403, "unauthorized"],
    [429, "unavailable"],
    [503, "unavailable"],
  ];
  for (const [status, expected] of cases) {
    const client = stubClient({ board: { deals: [deal] }, details: { d1: { critical_dates: [] } } });
    client.getCalendarItems = async () => {
      throw httpError(status);
    };
    assert.equal(calendarPhase(await readCalendar(client)), expected);
    assert.deepEqual(
      client.calls.map(([method]) => method),
      status === 404 ? ["getBoard", "getDeal"] : [],
    );
  }
});

test("a deal whose record cannot be read makes the page PARTIAL and names it; its dates are not guessed", async () => {
  const client = stubClient({
    board: { deals: [deal, { ...deal, id: "d2", name: "Demo Bayside Ortho" }] },
    details: { d1: { critical_dates: [{ id: "x", due_on: "2026-10-02", kind: "loi_expiry", status: "open" }] } },
    detailErrors: { d2: httpError(502) },
  });
  const pauses: number[] = [];
  const result = await readCalendar(client, { random: () => 0.5, pause: async (ms) => pauses.push(ms) });
  assert.deepEqual(pauses, [150, 300]);
  assert.equal(client.calls.filter(([, id]) => id === "d2").length, 3);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.failed, [{ deal_id: "d2", deal_name: "Demo Bayside Ortho" }]);
  assert.equal(result.entries.length, 1);
  assert.equal(calendarPhase(result), "partial");
});

test("a transient deal read recovers while a missing deal is read only once", async () => {
  const attempts: string[] = [];
  const result = await readCalendar(
    {
      getBoard: async () => ({ deals: [deal, { ...deal, id: "missing" }] }),
      getDeal: async (id) => {
        attempts.push(id);
        if (id === "missing") throw httpError(404);
        if (attempts.length === 1) throw httpError(503);
        return { critical_dates: [] };
      },
    },
    { concurrency: 1, random: () => 0, pause: async () => {} },
  );
  assert.deepEqual(attempts, [deal.id, deal.id, "missing"]);
  assert.equal(result.readCount, 1);
  assert.deepEqual(
    result.failed.map((row) => row.deal_id),
    ["missing"],
  );
});

test("a malformed deal answer counts as unread, never as a deal with no dates", async () => {
  for (const detail of [{ critical_dates: "soon" }, {}, null]) {
    const client = stubClient({ board: { deals: [deal] }, details: { d1: detail } });
    const result = await readCalendar(client);
    assert.deepEqual(
      result.failed.map((row) => row.deal_id),
      ["d1"],
      JSON.stringify(detail),
    );
    assert.equal(result.readCount, 0);
    assert.equal(calendarPhase(result), "partial");
  }
});

test("an ended session on any read shows nothing at all", async () => {
  const onBoard = await readCalendar(stubClient({ boardError: httpError(401) }));
  assert.equal(onBoard.status, "unauthorized");
  assert.equal(calendarPhase(onBoard), "unauthorized");
  const onDeal = await readCalendar(
    stubClient({
      board: { deals: [deal] },
      detailErrors: { d1: httpError(403) },
    }),
  );
  assert.equal(onDeal.status, "unauthorized");
  assert.deepEqual(onDeal.entries, [], "no half-read dates survive a sign-out");
});

test("an unreadable board is unavailable, and an empty book is empty — the two are never confused", async () => {
  assert.equal(calendarPhase(await readCalendar(stubClient({ boardError: httpError(502) }))), "unavailable");
  assert.equal(calendarPhase(await readCalendar(stubClient({ board: { deals: "none" } }))), "unavailable");
  assert.equal(calendarPhase(await readCalendar(stubClient({ board: { deals: [] } }))), "empty");
  const noDates = await readCalendar(stubClient({ board: { deals: [deal] }, details: { d1: { critical_dates: [] } } }));
  assert.equal(calendarPhase(noDates), "empty");
  assert.equal(calendarPhase({ status: "loading" }), "loading");
});

test("the per-deal reads are bounded: never more than the concurrency limit in flight", async () => {
  let inFlight = 0;
  let peak = 0;
  const deals = Array.from({ length: 12 }, (_, index) => ({ ...deal, id: `d${index}` }));
  const client = {
    async getBoard() {
      return { deals };
    },
    async getDeal() {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight -= 1;
      return { critical_dates: [] };
    },
  };
  const result = await readCalendar(client, { concurrency: 3 });
  assert.equal(result.readCount, 12);
  assert.ok(peak <= 3, `peak ${peak} exceeded the limit`);
});

test("the calendar reads through the fixture adapter's real getBoard/getDeal shapes", async () => {
  const module: unknown = await import(import.meta.resolve("../src/ui/js/fixture-client.ts"));
  // The fixture adapter supplies the same Calendar reads as the model's stub.
  const { createFixtureClient } = module as {
    createFixtureClient: (options: { seedUrl: string }) => Promise<CalendarClient>;
  };
  const seedText = await read("data/board-seed.json");
  const client = await createFixtureClient({
    seedUrl: `data:application/json;base64,${Buffer.from(seedText).toString("base64")}`,
  });
  const result = await readCalendar(client);
  assert.equal(result.status, "ready");
  assert.ok(result.dealCount > 0);
  assert.deepEqual(
    result.entries.map(({ key, day, kind }) => ({ key, day, kind })),
    [{ key: "demo-option-notice", day: "2026-10-15", kind: "option_notice" }],
  );
});

/* ----------------------------------------------------------------- the page */

test("the Calendar is a routed, shipped read-only surface", async () => {
  const routes = (await import("../src/ui/js/routes.ts")).routeContract;
  assert.equal(routes.routes["/calendar"], "calendar.html");

  const js = await read("src/ui/js/calendar.ts");
  const model = await read("src/ui/js/calendar-model.ts");
  // Reads only: no write verb, no idempotency key, no fixture on the live path.
  for (const source of [js, model]) {
    assert.doesNotMatch(source, /addCriticalDate|patchDealField|idempotency_key|setNextStep/);
  }
  assert.match(js, /resolveDealroomBoot/, "live or fixture is decided by the reviewed boot rule, never by the page");
  assert.doesNotMatch(model, /fixture-client|createFixtureClient|board-seed/, "the model has no fixture branch");
  assert.match(js, /history\.(pushState|replaceState)/, "the address carries the view");
});

test("the Calendar page carries the shared shell, an accessible grid and an agenda that never waits on motion", async () => {
  const html = await read("calendar.html");
  assert.match(html, /<html lang="en" data-theme="dark" data-density="comfortable" data-motion="full">/);
  assert.match(html, /<a class="skip" href="#main">/);
  assert.match(html, /<link rel="stylesheet" href="\/css\/system\.css">/);
  assert.match(html, /<link rel="stylesheet" href="\/css\/calendar\.css">/);
  assert.match(html, /id="appShell"/);
  assert.doesNotMatch(html, /<button class="doc-fab" type="button" id="docFab"/);
  assert.doesNotMatch(html, /id="docReading">Doc is reading: Calendar</);
  assert.match(html, /id="receiptDock"/);
  assert.match(html, /id="calGrid"[^>]*role="grid"/);
  assert.match(html, /data-view="month"[^>]*aria-pressed="true"/);
  assert.match(html, /data-view="week"[^>]*aria-pressed="false"/);
  assert.match(html, /id="calPrev"/);
  assert.match(html, /id="calToday"/);
  assert.match(html, /id="calNext"/);
  assert.match(html, /id="calPeriod"[^>]*aria-live="polite"/);
  assert.match(html, /data-view="list"[^>]*aria-pressed="false"/);
  assert.match(html, /id="calOwner"[^>]*class="v2-segmented"|class="v2-segmented" id="calOwner"/);
  assert.match(html, /id="calFilter"/);
  assert.match(html, /id="calStrip"/, "List has its week strip");
  assert.match(html, /id="calAgenda"/, "List has its agenda");
  assert.match(html, /id="calUndated"/, "undated rows have a place, so missing is not shown as empty");
  assert.match(html, /id="calPaneHost"/, "the chosen day reads in the docked pane");
  assert.match(
    html,
    /class="v2-btn v2-btn--secondary" id="calNewMeeting"/,
    "New meeting is the quiet neutral button, never orange",
  );
  assert.match(
    html,
    /data-owner="both" aria-pressed="true">All</,
    "the combined partner scope reads All, as on every other list",
  );
  assert.doesNotMatch(html, /v2-btn--primary/);
  assert.match(html, /<script type="module" src="\/js\/ui-calendar\.generated\.js"><\/script>/);
  assert.doesNotMatch(html, /<p class="(?:intro|lede|description)"/);
});

/* ------------------------------------------------------------------- craft */

const css = (await read("css/calendar.css")).replace(/\/\*[\s\S]*?\*\//g, "");

test("the Calendar stylesheet keeps the v2 craft rules: flat colour, full rings, the type ramp and no motion of its own", () => {
  assert.doesNotMatch(css, /gradient\(/i, "no gradients");
  assert.doesNotMatch(css, /@keyframes|animation|transition/, "motion comes from the primitives only");
  assert.doesNotMatch(css, /#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(/i, "colours come from tokens");
  for (const [, property, value] of css.matchAll(/(?:^|[;{])\s*([\w-]+)\s*:\s*([^;{}]+)/gm)) {
    if (/^border-(?:top|bottom|left|right|(?:inline|block)-(?:start|end))$/.test(required(property)))
      assert.match(
        required(value),
        /^(?:0|1px solid var\(--line-1\))$/,
        `${property} is a hairline, never an accent or status stripe`,
      );
    if (/^font(?:-size)?$/.test(required(property)))
      assert.match(required(value), /^var\(--font-size-(?:small|body|title|figure)\)$/, `${property}: ${value}`);
  }
  assert.match(
    css,
    /\.cal-chip\[data-proposed="true"\] \{[^}]*outline: 1px dashed var\(--ring\)/,
    "a proposal has a dashed full outline",
  );
  assert.match(
    css,
    /\.cal-chip\[data-kind="date"\] \{[^}]*var\(--warn\) 14%[^}]*color: var\(--warn-ink\)/,
    "a critical date is on the warning tint",
  );
  assert.match(
    css,
    /\.cal-day-num\[data-today="true"\] \{[^}]*background-color: var\(--accent-mark\);[^}]*color: var\(--on-accent\);[^}]*font-weight: var\(--font-weight-strong\);/,
    "today is strong ink in the orange circle",
  );
  assert.match(
    css,
    /\.cal-grid \{ --cal-out-month: var\(--bg-sheet\);/,
    "days from the months either side recede one quiet step onto the sheet, never the near-black ground",
  );
  assert.match(
    css,
    /\.cal-day\[data-out-month="true"\] \{[^}]*background-color: var\(--cal-out-month\)/,
    "days from the months either side recede",
  );
  assert.match(
    css,
    /\.cal-day-open\.v2-day\.is-selected \{ background-color: var\(--cal-chosen\); \}/,
    "the chosen day uses its theme's selection fill",
  );
  for (const [, declarations] of css.matchAll(/:hover\b[^{}]*\{([^{}]*)\}/gi))
    assert.doesNotMatch(
      required(declarations),
      /(?:^|;)\s*(?:display|visibility|opacity)\s*:/i,
      "hover never reveals or hides content",
    );
});

test("the Calendar paints every cell whole and writes no inline style", async () => {
  const js = await read("src/ui/js/calendar.ts");
  assert.doesNotMatch(js, /\.style\./, "the Worker's CSP refuses inline styles");
  assert.match(js, /cal-day-open v2-day/, "a day is one v2 day button");
  assert.doesNotMatch(js, /behavior:\s*["']smooth["']/, "no hard-coded smooth scrolling");
});

test("Calendar bounds its batch read and reports the remaining deals as unread", async () => {
  let reads = 0;
  let pauses = 0;
  const result = await readCalendar(
    {
      getBoard: async () => ({
        deals: Array.from({ length: 120 }, (_, i) => ({ id: `demo-${i}`, name: `Demo ${i}` })),
      }),
      getDeal: async () => {
        if (++reads === 1) throw httpError(503);
        return { critical_dates: [] };
      },
    },
    {
      concurrency: 1,
      random: () => 0,
      pause: async () => {
        pauses++;
      },
    },
  );
  assert.equal(reads, 100);
  assert.equal(pauses, 1);
  assert.equal(result.failed.length, 21);
  assert.equal(calendarPhase(result), "partial");
});

test("a calendar entry's owner byline names a partner by first name", () => {
  assert.equal(ownerNames({ owners: ["joe", "dell"] }), "Joe and Dell");
  assert.equal(ownerNames({ owner: "Quinn Sample" }), "Quinn");
});

const exampleDeal = { id: "example-deal", name: "Example lease", owner: "joe" };

test("a proposed critical date stays active", () => {
  const { entries } = criticalDateEntries(exampleDeal, {
    critical_dates: [{ id: "proposed-date", kind: "lease_expiration", due_on: "2026-11-01", status: "proposed" }],
  });
  assert.equal(entries.length, 1);
  assert.equal(required(entries[0]).status, "proposed");
  assert.equal(required(entries[0]).settled, false);
});

test("the Calendar feed keeps proposed and confirmed dates and omits completed dates", async () => {
  const date = {
    deal_id: exampleDeal.id,
    deal_name: exampleDeal.name,
    owner: "joe",
    kind: "Lease expiration",
    due_on: "2026-11-01",
  };
  const result = await readCalendar({
    getCalendarItems: async () => ({
      critical_dates: [
        { ...date, id: "proposed-date", status: "proposed", done: false },
        { ...date, id: "confirmed-date", status: "confirmed", done: false },
        { ...date, id: "completed-date", done: true },
      ],
    }),
  });
  assert.equal(result.status, "ready");
  assert.deepEqual(
    result.entries.map(({ key, status, settled }) => [key, status, settled]),
    [
      ["proposed-date", "proposed", false],
      ["confirmed-date", "confirmed", false],
    ],
  );
});

test("the per-deal fallback reads open and proposed dates and omits resolved dates", async () => {
  const result = await readCalendar({
    async getBoard() {
      return { deals: [exampleDeal] };
    },
    async getDeal() {
      return {
        critical_dates: [
          { id: "open-date", kind: "loi_expiry", due_on: "2026-10-02", status: "open" },
          { id: "proposed-date", kind: "lease_expiration", due_on: "2026-11-02", status: "proposed" },
          { id: "done-date", kind: "earnout", due_on: "2026-12-02", status: "done" },
          { id: "dropped-date", kind: "earnout", due_on: "2026-12-02", status: "dropped" },
          { id: "passed-date", kind: "earnout", due_on: "2026-12-02", status: "passed" },
        ],
      };
    },
  });
  assert.equal(result.status, "ready");
  assert.deepEqual(
    result.entries.map(({ key, status }) => [key, status]),
    [
      ["open-date", "open"],
      ["proposed-date", "proposed"],
    ],
  );
});

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
