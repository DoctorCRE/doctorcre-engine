import { openDoc } from "../doc-companion.ts";
import { dom } from "../dom.ts";
import { mountLiveRefresh as subscribeLive } from "../live-channel.ts";
import { icon, pane, popover, type RecordDetail, sheet, tag } from "../primitives/index.ts";
import { mountAutoRefresh, mountLiveRefresh, updatedLabel } from "./auto-refresh.ts";
import { resolveDealroomBoot } from "./boot-mode.ts";
import { BUSINESS_TIME_ZONE, businessDay } from "./business-date.ts";
import {
  addDays,
  type CalendarCell,
  type CalendarClient,
  type CalendarEntry,
  type CalendarReadResult,
  type CalendarState,
  type CalendarView,
  calendarAsOf,
  calendarHref,
  calendarLayout,
  calendarPhase,
  type EntryKind,
  entriesByDay,
  entryWhen,
  isPast,
  localToday,
  type OutlookSync,
  type OwnerScope,
  ownerNames,
  parseCalendarState,
  readCalendar,
  readMeetings,
  recordsFor,
  settleOpenDay,
  shortDay,
  shownEntries,
  stepAnchor,
  UNDATED,
  upcomingAfter,
  visibleRange,
} from "./calendar-model.ts";
import { pageDocContext, selectDocRecord } from "./doc-context.ts";
import { createLiveClient } from "./live-client.ts";
import { mountPrefs } from "./shell.ts";
import { TOUCH_LAYOUT } from "./touch-layout.ts";
import { formatCalendarDate, weekdayName } from "./visual-system.ts";

type MeetingsState = {
  range: { from: string; to: string } | null;
  status: Awaited<ReturnType<typeof readMeetings>>["status"] | "loading";
  entries: CalendarEntry[];
  notes: string[];
  outlook: OutlookSync[];
};

type SheetTarget = {
  day: string;
  entry: string | null;
  opener: string | null;
};

type SheetState = SheetTarget & {
  dialog: HTMLDialogElement;
};

type FilterMenuHandle = {
  close: () => void;
  setDay: (day: string) => void;
};

type CalendarPageClient = CalendarClient & {
  getDeal(dealId: string): Promise<unknown>;
};

const calendarUi = () => import("../calendar-side-panel.ts");

function requireEl(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing calendar element #${id}`);
  return node;
}

const errorName = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "name" in error && typeof error.name === "string"
    ? error.name
    : undefined;

const errorStatus = (error: unknown): number | undefined =>
  typeof error === "object" && error !== null && "status" in error && typeof error.status === "number"
    ? error.status
    : undefined;

const isCalendarView = (value: string | undefined): value is CalendarView =>
  value === "month" || value === "week" || value === "list";

const isOwnerScope = (value: string | undefined): value is OwnerScope =>
  value === "both" || value === "joe" || value === "dell";

const isEntryKind = (value: string | undefined): value is EntryKind =>
  value === "date" || value === "meeting" || value === "tour";

const { el, fragment } = dom(document);

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
/** A phone opens on List. */
const PHONE = window.matchMedia(TOUCH_LAYOUT);
/** Too narrow to dock the 328px pane beside the grid: a chosen day opens as a bottom sheet instead. */
const SHEET = window.matchMedia(`${TOUCH_LAYOUT},(max-width:1023px)`);
/** Wide enough that the pane opens on today when the page opens. */
const WIDE = window.matchMedia("(min-width:1280px)");
/** Too narrow for the view switch beside the stepper and Filter: Month, Week and List move into the Filter menu. */
const NARROW = window.matchMedia("(max-width:359px)");
const openingView = (): CalendarView => (PHONE.matches ? "list" : "month");
/** A month day shows at most this many chips; more fold into "N more". */
const MONTH_CHIPS = 3;
let paintedDay: string | null = null;

/** One place holds what this page believes. */
const view: {
  today: string;
  state: CalendarState;
  focusListDay: boolean;
  paneOpen: boolean;
  sheet: SheetState | null;
  focusEntry: string | null;
  result: CalendarReadResult;
  meetings: MeetingsState;
  meetingSequence: number;
  room: number;
  byDay: Map<string, CalendarEntry[]>;
  sequence: number;
  refreshFailed: boolean;
  filterMenu: FilterMenuHandle | null;
  askDraft: { key: string; text: string };
  updatedAt?: string;
} = {
  today: localToday(),
  /** `state.day` is the chosen day; the pane always shows the chosen day, else today. */
  state: parseCalendarState("", localToday(), openingView()),
  focusListDay: false,
  paneOpen: false,
  /** The open phone sheet and the control that opened it. */
  sheet: null,
  focusEntry: null,
  result: { status: "loading", entries: [], undated: [], failed: [], dealCount: 0, readCount: 0 },
  meetings: { range: null, status: "off", entries: [], notes: [], outlook: [] },
  meetingSequence: 0,
  /** How many chip rows a day holds under its date, measured from the grid; "N more" sits beside the date. */
  room: MONTH_CHIPS,
  byDay: new Map(),
  sequence: 0,
  refreshFailed: false,
  filterMenu: null,
  /** The Ask Doc question being typed, kept across repaints of the same day or event. */
  askDraft: { key: "", text: "" },
};

let client: CalendarPageClient | null = null;

function announce(text: string): void {
  const live = document.getElementById("calLive");
  if (live && live.textContent !== text) live.textContent = text;
}

const KINDS: readonly { type: EntryKind; label: string; many: string }[] = [
  { type: "date", label: "Critical date", many: "Critical dates" },
  { type: "meeting", label: "Meeting", many: "Meetings" },
  { type: "tour", label: "Tour", many: "Tours" },
];
const typeLabel = (entry: CalendarEntry): string => KINDS.find((kind) => kind.type === entry.type)?.label ?? "";
const eventCount = (count: number): string => `${count} ${count === 1 ? "event" : "events"}`;
const meetingsIncomplete = (): boolean => view.meetings.status === "loading" || view.meetings.status === "unavailable";
const dayEventCount = (count: number, empty = "0 events"): string =>
  count ? eventCount(count) : meetingsIncomplete() ? "" : empty;
const dayRows = (day: string): CalendarEntry[] => view.byDay.get(day) || [];
const weekdayOf = (day: string): string => WEEKDAYS[new Date(day).getUTCDay()] ?? "";
const dayHeading = (day: string): string => `${weekdayOf(day)}, ${shortDay(day, view.today)}`;
/** "9:30 AM" for a timed meeting, "All day" for everything else. */
const clock = (entry: CalendarEntry): string =>
  entry.type === "meeting" && !entry.all_day ? entryWhen(entry, view.today) : "All day";
/** The month chip's short time: "9:30a". */
const chipTime = (entry: CalendarEntry): string =>
  entry.type === "meeting" && !entry.all_day
    ? entryWhen(entry, view.today)
        .replace(/:00|\s/g, "")
        .replace(/M$/, "")
        .toLowerCase()
    : "";

/** Outlook's compose form on a day; the partner's Outlook places it in their own time zone. */
const newMeetingHref = (day: string): string =>
  `https://outlook.office.com/calendar/deeplink/compose?${new URLSearchParams({ startdt: `${day}T09:00:00`, enddt: `${day}T09:30:00` })}`;

function recordLinks(entry: CalendarEntry) {
  const { word, records } = recordsFor(entry);
  if (!records.length) return null;
  return [
    word ? `${word} ` : "",
    records.flatMap(({ name, url }, index) => [
      index ? ", " : "",
      url ? el("a", { href: url, "data-entry": entry.key }, name) : name,
    ]),
  ];
}

const recordNames = (entry: CalendarEntry, namedIn = ""): string =>
  recordsFor(entry)
    .records.map((record) => record.name)
    .filter((name) => !namedIn.toLowerCase().includes(name.toLowerCase()))
    .join(", ");

function entryTags(entry: CalendarEntry): HTMLElement[] {
  if (entry.type !== "date") return [];
  const kind = tag("Critical date", "warn", true);
  const status = dateStatusTag(entry);
  return status ? [kind, status] : [kind];
}

function dateStatus(entry: CalendarEntry): "Proposed" | "Confirmed" | null {
  if (entry.type !== "date") return null;
  if (entry.status === "proposed") return "Proposed";
  return entry.status === "confirmed" || entry.status === "open" ? "Confirmed" : null;
}

function dateStatusTag(entry: CalendarEntry): HTMLElement | null {
  const status = dateStatus(entry);
  return status ? tag(status, status === "Confirmed" ? "ok" : undefined) : null;
}

/** The kind's own coloured mark, the same one its month chip carries. */
const kindGlyph = (entry: CalendarEntry) =>
  el("span", { class: "cal-glyph", "data-kind": entry.type, "aria-hidden": "true" });

function entryChip(entry: CalendarEntry, { label = entry.label, title }: { label?: string; title?: string } = {}) {
  const time = chipTime(entry);
  return el(
    "span",
    {
      class: "cal-chip",
      "data-entry": entry.key,
      "data-kind": entry.type,
      title:
        title ??
        [[time, entry.label].filter(Boolean).join(" "), dateStatus(entry), entry.note].filter(Boolean).join("\n"),
      "data-proposed": entry.status === "proposed" ? "true" : null,
      "data-past": isPast(entry, view.today) ? "true" : null,
    },
    kindGlyph(entry),
    time ? el("span", { class: "cal-chip-time" }, time) : "",
    el("span", { class: "cal-chip-label" }, label),
  );
}

const selectedDay = (): string => view.state.day ?? defaultDay();

/** Today when it is shown, else the period's first day. */
function defaultDay(): string {
  const days = calendarLayout(view.state)
    .days.filter((cell) => cell.inMonth)
    .map((cell) => cell.day);
  return days.includes(view.today) ? view.today : (days[0] ?? view.today);
}

function dayCell(cell: CalendarCell, weekRules: string[] | null = null) {
  const isToday = cell.day === view.today;
  const number = el("span", { class: "cal-day-num", "data-today": isToday ? "true" : null }, Number(cell.day.slice(8)));
  if (!cell.inMonth) {
    return el(
      "div",
      { class: "cal-day", role: "gridcell", "data-day": cell.day, "data-out-month": "true" },
      el("span", { class: "cal-day-head" }, number),
    );
  }
  const rows = dayRows(cell.day);
  const shown = weekRules
    ? rows.filter((row) => !timedMeeting(row))
    : PHONE.matches
      ? rows
      : rows.slice(0, Math.min(MONTH_CHIPS, view.room));
  const more = weekRules ? 0 : rows.length - shown.length;
  const selected = cell.day === selectedDay();
  const readable = formatCalendarDate(cell.day);
  const label = [readable, isToday ? "today" : "", dayEventCount(rows.length, "no events")].filter(Boolean).join(", ");
  return el(
    "div",
    {
      class: "cal-day",
      role: "gridcell",
      "data-day": cell.day,
      "data-out-month": "false",
      "aria-selected": String(selected),
    },
    el(
      "button",
      {
        class: `cal-day-open v2-day${selected ? " is-selected" : ""}`,
        type: "button",
        "data-select-day": cell.day,
        tabindex: selected ? 0 : -1,
        "aria-label": label,
        "aria-controls": "calPaneHost",
      },
      el(
        "span",
        { class: "cal-day-head", "aria-hidden": "true" },
        el("span", { class: "cal-day-weekday" }, weekdayOf(cell.day)),
        number,
        more > 0
          ? el("span", { class: "cal-more" }, String(more), el("span", { class: "cal-more-word" }, " more"))
          : "",
      ),
      shown.length || weekRules
        ? el(
            "span",
            { class: "cal-chips", "aria-hidden": "true" },
            shown.map((entry) => entryChip(entry)),
          )
        : "",
      weekRules
        ? el(
            "span",
            { class: "cal-week-time", "aria-hidden": "true" },
            Array.from({ length: WEEK_HOURS + 1 }, () => el("span", { class: "cal-week-line" })),
            weekEvents(rows, weekRules),
          )
        : "",
    ),
  );
}

function paintGrid(layout: { title: string; days: CalendarCell[] }): void {
  const grid = requireEl("calGrid");
  const header = el(
    "div",
    { class: "cal-week cal-weekdays", role: "row" },
    WEEKDAYS.map((name) => el("div", { class: "cal-weekday", role: "columnheader" }, name)),
  );
  const weeks: HTMLElement[] = [];
  // eslint-disable-next-line no-restricted-syntax -- Calendar rendering advances seven days per iteration and will stop at layout.days.length; 0 reads.
  for (let start = 0; start < layout.days.length; start += 7) {
    weeks.push(
      el(
        "div",
        { class: "cal-week", role: "row" },
        layout.days.slice(start, start + 7).map((cell) => dayCell(cell)),
      ),
    );
  }
  grid.dataset.view = view.state.view;
  grid.dataset.weeks = String(weeks.length);
  grid.replaceChildren(fragment(header, weeks));
}

const WEEK_START = 7 * 60;
const WEEK_END = 19 * 60;
const WEEK_HOURS = (WEEK_END - WEEK_START) / 60;
const EDGE_CARD_MINUTES = 24;
const weekGeometry = new CSSStyleSheet();
const weekClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: BUSINESS_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const timedMeeting = (entry: CalendarEntry): boolean => entry.type === "meeting" && !entry.all_day;
const weekPercent = (minutes: number): number => (100 * minutes) / (WEEK_END - WEEK_START);

function wallMinutes(instant: string): number {
  const [hour = 0, minute = 0, second = 0] = weekClock.format(new Date(instant)).split(":").map(Number);
  return hour * 60 + minute + second / 60;
}

type WeekSlot = { entry: CalendarEntry; start: number; end: number; label: string };

function weekSlot(entry: CalendarEntry): WeekSlot {
  const at = entry.at ?? "";
  const startAt = wallMinutes(at);
  const endAt =
    entry.end && entry.end > at
      ? businessDay(new Date(entry.end)) === entry.day
        ? wallMinutes(entry.end)
        : 24 * 60
      : startAt + 30;
  const start = startAt >= WEEK_END ? WEEK_END - EDGE_CARD_MINUTES : Math.max(WEEK_START, startAt);
  const end = endAt <= WEEK_START ? WEEK_START + EDGE_CARD_MINUTES : Math.min(WEEK_END, endAt);
  const label = `${startAt < WEEK_START ? "↑ " : ""}${entry.label}${endAt > WEEK_END ? " ↓" : ""}`;
  return { entry, start, end, label };
}

function weekEvents(rows: readonly CalendarEntry[], rules: string[]) {
  const slots = rows
    .filter(timedMeeting)
    .map(weekSlot)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const groups: { end: number; lanes: number[]; cards: (WeekSlot & { lane: number })[] }[] = [];
  let group: { end: number; lanes: number[]; cards: (WeekSlot & { lane: number })[] } | undefined;
  // Connected overlaps share a lane width. A lane is reusable once its card ends.
  for (const slot of slots) {
    if (!group || slot.start >= group.end) {
      group = { end: slot.end, lanes: [], cards: [] };
      groups.push(group);
    }
    const free = group.lanes.findIndex((end) => end <= slot.start);
    const lane = free < 0 ? group.lanes.length : free;
    group.lanes[lane] = slot.end;
    group.end = Math.max(group.end, slot.end);
    group.cards.push({ ...slot, lane });
  }
  return groups.flatMap(({ lanes, cards }) =>
    cards.map(({ entry, start, end, lane, label }) => {
      const width = 100 / lanes.length;
      const slot = rules.length;
      rules.push(
        `.cal-week-event[data-slot="${slot}"] { --start:${weekPercent(start - WEEK_START)}%; --duration:${weekPercent(end - start)}%; --lane:${lane * width}%; --width:${width}%; }`,
      );
      return el(
        "span",
        { class: "cal-week-event", "data-slot": slot },
        entryChip(entry, { label, title: `${clock(entry)} · ${entry.label}` }),
      );
    }),
  );
}

function paintWeek(layout: { title: string; days: CalendarCell[] }): void {
  const grid = requireEl("calGrid");
  const newWeek =
    grid.dataset.view !== "week" || grid.querySelector<HTMLElement>(".cal-day")?.dataset.day !== layout.days[0]?.day;
  const hours = Array.from({ length: WEEK_HOURS + 1 }, (_, index) => {
    const hour = WEEK_START / 60 + index;
    return el("span", { class: "cal-week-hour" }, `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`);
  });
  const rail = el(
    "div",
    { class: "cal-week-rail", role: "rowheader", "aria-label": "7 AM to 7 PM Central" },
    el("span", { class: "cal-week-all-day" }, "All day"),
    el("span", { class: "cal-week-hours" }, hours),
  );
  grid.dataset.view = "week";
  const rules = [`.cal-week-schedule { --week-hours:${WEEK_HOURS}; }`];
  const schedule = el(
    "div",
    { class: "cal-week-schedule", role: "row" },
    rail,
    layout.days.map((cell) => dayCell(cell, rules)),
  );
  // Calendar's CSP blocks inline style attributes.
  weekGeometry.replaceSync(rules.join("\n"));
  if (!document.adoptedStyleSheets.includes(weekGeometry)) {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, weekGeometry];
  }
  grid.replaceChildren(schedule);
  if (newWeek && PHONE.matches) {
    const chosen = grid.querySelector('.cal-day[aria-selected="true"]');
    if (chosen) grid.scrollLeft += chosen.getBoundingClientRect().left - rail.getBoundingClientRect().right;
  }
}

function paintAgenda(days: readonly CalendarCell[]): void {
  requireEl("calAgenda").replaceChildren(
    fragment(
      days.map(({ day }) =>
        el(
          "section",
          { class: "cal-agenda-group", "data-day": day },
          el(
            "h2",
            { class: "cal-agenda-day" },
            dayHeading(day),
            day === view.today ? [" · ", el("span", { class: "cal-today-mark" }, "Today")] : "",
          ),
          dayRows(day).length
            ? el(
                "ul",
                { class: "cal-agenda-rows" },
                dayRows(day).map((entry) =>
                  el(
                    "li",
                    null,
                    el(
                      "button",
                      {
                        class: "cal-agenda-row v2-row",
                        type: "button",
                        "data-entry": entry.key,
                        "data-day": day,
                        "data-past": isPast(entry, view.today) ? "true" : null,
                      },
                      el("span", { class: "cal-agenda-time" }, clock(entry)),
                      el(
                        "span",
                        { class: "cal-agenda-main" },
                        el("span", { class: "v2-row-title cal-chip-label" }, entry.label),
                        el(
                          "span",
                          { class: "v2-row-meta" },
                          kindGlyph(entry),
                          entryTags(entry),
                          el(
                            "span",
                            { class: "cal-agenda-record" },
                            [
                              entry.type === "date" ? "" : typeLabel(entry),
                              recordNames(entry),
                              ownerNames(entry),
                              entry.location,
                            ]
                              .filter(Boolean)
                              .join(" · "),
                          ),
                        ),
                        entry.note ? el("span", { class: "cal-entry-when" }, entry.note) : "",
                      ),
                    ),
                  ),
                ),
              )
            : meetingsIncomplete()
              ? ""
              : el("p", { class: "cal-agenda-empty" }, "No events."),
        ),
      ),
    ),
  );
}

/** List: the week as seven date buttons over its agenda, grouped by day. */
function paintList(layout: { title: string; days: CalendarCell[] }): void {
  const chosen = selectedDay();
  const focusedDay = view.focusListDay ? chosen : null;
  requireEl("calStrip").replaceChildren(
    fragment(
      layout.days.map(({ day }) =>
        el(
          "button",
          {
            class: `cal-strip-day v2-day${day === chosen ? " is-selected" : ""}`,
            type: "button",
            "data-select-day": day,
            "aria-pressed": String(day === focusedDay),
            "aria-label": [
              formatCalendarDate(day),
              day === view.today ? "today" : "",
              dayEventCount(dayRows(day).length),
            ]
              .filter(Boolean)
              .join(", "),
          },
          el("span", { class: "cal-day-weekday" }, weekdayOf(day)),
          el("span", { class: "cal-day-num", "data-today": day === view.today ? "true" : null }, Number(day.slice(8))),
        ),
      ),
      focusedDay
        ? el("button", { class: "cal-full-week v2-btn v2-btn--quiet", type: "button", id: "calFullWeek" }, "Full week")
        : "",
    ),
  );
  paintAgenda(
    layout.days.filter(({ day }) => (focusedDay ? day === focusedDay : dayRows(day).length || day === chosen)),
  );
}

function dayEntryMetaNodes(entry: CalendarEntry) {
  const lead = [entry.type === "date" ? "" : typeLabel(entry), ownerNames(entry)].filter(Boolean).join(" · ");
  if (!lead && !entry.location) return null;
  if (!entry.location) return el("span", null, lead);
  if (!lead) return el("span", null, el("span", { class: "cal-meta-loc" }, entry.location));
  const ownLine = entry.location.length > 10 || /\s/.test(entry.location);
  return el(
    "span",
    null,
    lead,
    ownLine ? el("span", { class: "cal-meta-sep" }, " · ") : " · ",
    el("span", { class: ownLine ? "cal-meta-loc cal-meta-loc--block" : "cal-meta-loc" }, entry.location),
  );
}

/** The pane and the sheet read one shape: the day's events in full, each linking its record. */
function dayEntries(rows: readonly CalendarEntry[]) {
  return el(
    "ol",
    { class: "cal-day-entries" },
    rows.map((entry) =>
      el(
        "li",
        {
          class: "cal-day-entry",
          "data-entry": entry.key,
          "data-focus": entry.key === view.focusEntry ? "true" : null,
          "data-past": isPast(entry, view.today) ? "true" : null,
        },
        el(
          "span",
          { class: "cal-agenda-time" },
          entry.type === "meeting" && !entry.all_day
            ? el("time", { datetime: entry.at ?? "" }, clock(entry))
            : clock(entry),
        ),
        el(
          "div",
          null,
          el("h3", null, entry.label),
          el(
            "p",
            { class: "v2-row-meta" },
            kindGlyph(entry),
            entry.type === "date" ? tag("Critical date", "warn", true) : "",
            dayEntryMetaNodes(entry) ?? "",
          ),
          entry.type === "date" && dateStatus(entry) ? el("p", { class: "cal-entry-when" }, dateStatusTag(entry)) : "",
          recordLinks(entry) ? el("p", { class: "cal-entry-for" }, recordLinks(entry)) : "",
          entry.type === "date" ? el("p", { class: "cal-entry-when" }, entryWhen(entry, view.today)) : "",
          entry.note ? el("p", { class: "cal-entry-when" }, entry.note) : "",
        ),
      ),
    ),
  );
}

function comingUp(rows: readonly { day: string; entry: CalendarEntry }[]) {
  return el(
    "section",
    { class: "cal-day-next", "aria-labelledby": "calDayNextHeading" },
    el("h3", { class: "cal-day-next-heading", id: "calDayNextHeading" }, "Coming up"),
    el(
      "ol",
      null,
      rows.map(({ day, entry }) => {
        const names = entry.type === "date" ? recordNames(entry, entry.label) : "";
        const title = names ? `${entry.label} · ${names}` : entry.label;
        return el(
          "li",
          null,
          el(
            "button",
            { class: "v2-row cal-day-next-row", type: "button", "data-select-day": day },
            el(
              "span",
              { class: "cal-day-next-when" },
              [shortDay(day, view.today), entry.type === "meeting" ? clock(entry) : ""].filter(Boolean).join("\n"),
            ),
            el("span", { class: "cal-day-next-title" }, title),
          ),
        );
      }),
    ),
  );
}

function dayRecord(day: string, { upcoming = false }: { upcoming?: boolean } = {}): RecordDetail {
  const phase = calendarPhase(view.result);
  if (day === UNDATED) {
    const undated = view.result.undated || [];
    return {
      eyebrow: `${undated.length} without a date`,
      title: "Without a date",
      facts: [],
      renderDetails: (body) =>
        body.append(
          el(
            "ul",
            { class: "cal-day-entries", id: "calUndatedList" },
            undated.map((entry) =>
              el(
                "li",
                { class: "cal-day-entry" },
                el(
                  "div",
                  null,
                  el("h3", null, entry.label),
                  el("p", { class: "v2-row-meta" }, entryTags(entry)),
                  el("p", { class: "cal-entry-for" }, recordLinks(entry)),
                  el("p", { class: "cal-entry-when" }, "Date unavailable"),
                ),
              ),
            ),
          ),
        ),
    };
  }
  const rows = dayRows(day);
  const next =
    upcoming && rows.length <= 2 && (phase === "ready" || phase === "partial" || phase === "empty")
      ? upcomingAfter(view.byDay, day)
      : [];
  const status =
    phase === "unauthorized" || phase === "unavailable"
      ? "Calendar unavailable."
      : phase === "loading" || phase === "reading" || view.meetings.status === "loading"
        ? "Reading Calendar…"
        : phase === "partial"
          ? "Day may be incomplete. Refresh."
          : "";
  return {
    eyebrow: [dayEventCount(rows.length, "Nothing scheduled"), day === view.today ? "Today" : ""]
      .filter(Boolean)
      .join(" · "),
    title: formatCalendarDate(day) ?? day,
    facts: [],
    renderDetails: (body) =>
      body.append(
        fragment(
          status ? el("p", { class: "cal-pane-status" }, status) : "",
          rows.length
            ? dayEntries(rows)
            : status || meetingsIncomplete()
              ? ""
              : el("p", { class: "cal-pane-status" }, "No events scheduled."),
          next.length ? comingUp(next) : "",
        ),
      ),
  };
}

function entryRecord(entry: CalendarEntry): RecordDetail {
  const { records } = recordsFor(entry);
  const openHref = records.find((record) => record.url)?.url;
  const facts: { label: string; value: string }[] = [
    { label: "Day", value: formatCalendarDate(entry.day) ?? entry.day ?? "" },
    { label: "When", value: entry.type === "date" ? entryWhen(entry, view.today) : clock(entry) },
  ];
  if (records.length) facts.push({ label: "For", value: recordNames(entry) });
  const status = dateStatusTag(entry);
  return {
    eyebrow: [typeLabel(entry), ownerNames(entry)].filter(Boolean).join(" · "),
    title: entry.label,
    facts,
    renderDetails: (body) => {
      if (status) body.append(status);
      if (entry.note) body.append(el("p", { class: "cal-entry-when" }, entry.note));
    },
    ...(openHref ? { openHref } : {}),
  };
}

/** What a partner most often asks Doc about the chosen day or event, offered as a one-tap start. */
function askSuggestion(day: string, entry: CalendarEntry | null | undefined): string {
  if (entry) return entry.type === "date" ? "What needs to happen before this date?" : "Prep me for this meeting";
  if (day === UNDATED) return "Help me find the missing dates";
  const rows = dayRows(day);
  if (!rows.length) return "What should I follow up on this day?";
  if (rows.every((row) => row.type === "date")) return "What needs to happen before these dates?";
  const weekday = day === view.today ? "today" : weekdayName(day);
  return `Prep me for ${weekday}'s meetings`;
}

/** Doc reads the day or event the question came from, so the question carries it. */
function askContext(day: string, entry: CalendarEntry | null | undefined): string {
  if (entry) return [entry.label, formatCalendarDate(entry.day), recordNames(entry)].filter(Boolean).join(" · ");
  if (day === UNDATED) return "Calendar items without a date";
  return [`Calendar for ${formatCalendarDate(day)}`, ...dayRows(day).map((row) => `${clock(row)} · ${row.label}`)].join(
    "\n",
  );
}

/** Ask Doc under the day's details: the partner reviews the selected event or day in Doc before sending. */
function askDoc(day: string, entry: CalendarEntry | null | undefined) {
  const key = `${day}|${entry?.key ?? ""}`;
  const suggestion = askSuggestion(day, entry);
  const draft = view.askDraft.key === key ? view.askDraft.text : "";
  const input = el("input", {
    id: "calAskDoc",
    "aria-label": "Ask Doc",
    placeholder: entry ? "Ask Doc about this event" : "Ask Doc about this day",
    maxlength: "4000",
    autocomplete: "off",
  });
  input.value = draft;
  const ask = el("button", { class: "v2-btn v2-btn--secondary", type: "submit" }, "Ask");
  const chip = el(
    "button",
    { class: "v2-btn v2-btn--quiet cal-ask-doc-suggestion", type: "button", title: suggestion },
    suggestion,
  );
  const sync = () => {
    const typed = input.value.trim() !== "";
    view.askDraft = { key, text: input.value };
    ask.disabled = !typed;
    ask.className = `v2-btn ${typed ? "v2-btn--primary" : "v2-btn--secondary"}`;
    chip.hidden = input.value !== "";
  };
  chip.addEventListener("click", () => {
    input.value = suggestion;
    sync();
    input.focus();
  });
  input.addEventListener("input", sync);
  const form = el(
    "form",
    { class: "cal-ask-doc", "aria-label": "Ask Doc" },
    chip,
    el("div", { class: "v2-field cal-ask-doc-box" }, input, ask),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question) return;
    const source = askContext(day, entry);
    const scope = entry?.deal_id ? `?${new URLSearchParams({ deal: entry.deal_id })}` : "";
    const draftParams = new URLSearchParams({ question: `${source}\n\n${question}` });
    const label = scope && entry ? recordNames(entry) : (entry?.label ?? source.split("\n")[0] ?? "");
    openDoc(`/doc-chats${scope}#${draftParams}`, { label });
  });
  sync();
  return el("div", { class: "cal-ask-doc-host" }, form);
}

/**
 * The pane's actions: a critical date through Quick Add, and in the sheet a meeting on that day in Outlook. The docked
 * pane leaves New meeting to the header, which follows the chosen day.
 */
function withActions<T extends HTMLElement>(
  container: T,
  day: string,
  { meeting = false, entry = null }: { meeting?: boolean; entry?: CalendarEntry | null | undefined } = {},
): T {
  container.querySelector(".v2-pane-body")?.after(askDoc(day, entry));
  const actions = container.querySelector(".v2-pane-actions");
  const quickAdd = document.querySelector<HTMLButtonElement>("[data-quick-add-trigger]");
  const critical = el(
    "button",
    {
      class: "v2-btn v2-btn--secondary",
      type: "button",
      id: "calAddDate",
      disabled: quickAdd && !quickAdd.disabled ? null : "",
    },
    "Add critical date",
  );
  critical.addEventListener("click", () => document.querySelector<HTMLElement>("[data-quick-add-trigger]")?.click());
  if (meeting && actions) {
    actions.append(
      el(
        "a",
        {
          class: "v2-btn v2-btn--secondary",
          href: newMeetingHref(day === UNDATED ? view.today : day),
          target: "_blank",
          rel: "noopener",
        },
        icon("plus"),
        "New meeting",
      ),
    );
  }
  actions?.append(critical);
  container.querySelector(".v2-pane-band > button:last-child")?.setAttribute("aria-label", "Close day");
  const eyebrow = container.querySelector(".v2-pane-eyebrow");
  if (eyebrow && !entry && day === view.today) {
    const countText = dayEventCount(dayRows(day).length, "Nothing scheduled");
    eyebrow.replaceChildren(countText ? `${countText} · ` : "", el("span", { class: "cal-today-mark" }, "Today"));
  }
  const body = container.querySelector(".v2-pane-body");
  if (body) body.id = "dayPanelBody";
  return container;
}

/** The docked pane names the day and its count beside Close, so no header row holds the close button alone. */
function headInBand(panel: HTMLElement): void {
  const title = panel.querySelector(".v2-pane-body .v2-pane-title");
  const count = panel.querySelector(".v2-pane-body .v2-pane-eyebrow");
  if (title && count)
    panel.querySelector(".v2-pane-band")?.prepend(el("div", { class: "cal-pane-heading" }, title, count));
}

function revealDay(panel: HTMLElement): void {
  if (document.documentElement.dataset.motion === "reduced" || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  const style = getComputedStyle(document.documentElement);
  const duration = style.getPropertyValue("--duration-menu").trim();
  const timing = {
    duration: Number.parseFloat(duration) * (duration.endsWith("ms") ? 1 : 1000),
    easing: style.getPropertyValue("--ease-out").trim(),
  };
  panel.querySelector(".v2-pane-body")?.animate?.(
    [
      { opacity: 0.6, transform: "translateY(4px)" },
      { opacity: 1, transform: "none" },
    ],
    timing,
  );
  panel.querySelector(".cal-pane-heading")?.animate?.([{ opacity: 0.6 }, { opacity: 1 }], timing);
}

/** The docked pane follows the chosen day; a narrow screen uses the sheet instead. */
function paintPane(): void {
  const host = requireEl("calPaneHost");
  const docked = view.paneOpen && !SHEET.matches;
  const toggle = requireEl("calPaneToggle");
  toggle.hidden = SHEET.matches;
  toggle.setAttribute("aria-expanded", String(docked));
  host.hidden = !docked;
  if (!docked) {
    host.replaceChildren();
    paintedDay = null;
    return;
  }
  const day = selectedDay();
  const focused = host.contains(document.activeElement) ? focusAddress(document.activeElement) : null;
  const entry = dayRows(day).find((row) => row.key === view.focusEntry) ?? null;
  const panel = withActions(
    pane({ record: dayRecord(day, { upcoming: true }), docTab: false, onClose: closePane }),
    day,
    {
      entry,
    },
  );
  panel.id = "dayPanel";
  headInBand(panel);
  host.replaceChildren(panel);
  if (paintedDay && paintedDay !== day) revealDay(panel);
  paintedDay = day;
  if (focused) document.querySelector<HTMLElement>(focused)?.focus({ preventScroll: true });
}

function focusEvent(entry: CalendarEntry | null | undefined): void {
  view.focusEntry = entry?.key ?? null;
  if (!entry?.deal_id) {
    selectDocRecord(null, null);
    return;
  }
  selectDocRecord("deal", entry.deal_id);
  refreshSelectedDeal(entry.deal_id);
}

/**
 * The phone sheet shows a day, or one event of it, and repaints when a read lands. Closing hands focus back to its
 * opener, found again by address because a repaint replaces it.
 */
function showSheet(target: SheetTarget): void {
  const previous = view.sheet?.dialog;
  const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const at = previous && activeEl ? [...previous.querySelectorAll<HTMLElement>("a, button")].indexOf(activeEl) : -1;
  const entry = target.entry ? (dayRows(target.day).find((row) => row.key === target.entry) ?? null) : null;
  const dialog = withActions(
    sheet({
      record: entry ? entryRecord(entry) : dayRecord(target.day),
      docTab: false,
      onClose: () => {
        // An Escape close queues its close event a task later; never yank focus back if the user already moved on.
        const restore =
          !document.activeElement ||
          document.activeElement === document.body ||
          dialog.contains(document.activeElement);
        dialog.remove();
        if (view.sheet?.dialog !== dialog) return;
        view.sheet = null;
        focusEvent(null);
        if (restore && target.opener)
          document.querySelector<HTMLElement>(target.opener)?.focus({ preventScroll: true });
      },
    }),
    target.day,
    { meeting: true, entry },
  );
  dialog.id = "dayPanel";
  view.sheet = { ...target, dialog };
  previous?.remove();
  document.body.append(dialog);
  dialog.showModal();
  if (at >= 0) [...dialog.querySelectorAll<HTMLElement>("a, button")][at]?.focus();
}

function closePane(): void {
  view.paneOpen = false;
  focusEvent(null);
  paintPane();
  requireEl("calGrid").querySelector<HTMLElement>(".cal-day-open.is-selected")?.focus();
}

function paintBand(): void {
  const state = view.state;
  for (const button of document.querySelectorAll<HTMLElement>("#calViewSwitch [data-view]")) {
    button.setAttribute("aria-pressed", String(button.dataset.view === state.view));
  }
  for (const button of document.querySelectorAll<HTMLElement>("#calOwner [data-owner]")) {
    button.setAttribute("aria-pressed", String(button.dataset.owner === state.owner));
  }
  const unit = state.view === "month" ? "month" : "week";
  requireEl("calPrev").setAttribute("aria-label", `Previous ${unit}`);
  requireEl("calNext").setAttribute("aria-label", `Next ${unit}`);
  requireEl("calFilter").setAttribute(
    "aria-pressed",
    String(state.kinds.length > 0 || (PHONE.matches && state.owner !== "both")),
  );
  requireEl("calFilters").replaceChildren(
    fragment(
      state.kinds.map((type) => {
        const many = KINDS.find((kind) => kind.type === type)?.many ?? "";
        const remove = el("button", {
          type: "button",
          "data-remove-kind": type,
          "aria-label": `Remove filter: ${many}`,
        });
        remove.append(icon("close"));
        return el("span", { class: "v2-chip" }, many, remove);
      }),
    ),
  );
  const missing = view.result.undated?.length ?? 0;
  const undatedBtn = requireEl("calUndated");
  undatedBtn.hidden = missing === 0;
  undatedBtn.textContent = `${missing} without a date`;
  const day = selectedDay();
  const newMeeting = document.getElementById("calNewMeeting");
  if (newMeeting instanceof HTMLAnchorElement) newMeeting.href = newMeetingHref(day);
  view.filterMenu?.setDay(day);
}

function paintNotices(phase: ReturnType<typeof calendarPhase>): void {
  const notes = view.meetings.notes;
  const notices = [
    view.refreshFailed
      ? el(
          "div",
          { class: "notice", role: "status" },
          el("p", null, "Calendar could not refresh. Try again."),
          el("button", { class: "v2-btn v2-btn--secondary", type: "button", id: "calRetry" }, "Retry"),
        )
      : "",
    notes.length
      ? el(
          "div",
          { class: "notice", role: "status" },
          notes.map((note) => el("p", null, note)),
        )
      : "",
  ];
  const failed = phase === "partial" || (phase === "reading" && view.result.failed.length) ? view.result.failed : [];
  const names = failed
    .slice(0, 6)
    .map((row) => row.deal_name)
    .join(", ");
  const rest = failed.length > 6 ? ` and ${failed.length - 6} more` : "";
  requireEl("calNotices").replaceChildren(
    fragment(
      notices,
      failed.length
        ? el(
            "div",
            { class: "notice", role: "status" },
            el("p", null, failed.length, " of ", view.result.dealCount, " deals temporarily unavailable. "),
            el("p", null, "Not on this calendar: ", names, rest, "."),
          )
        : "",
    ),
  );
}

const STATE_COPY: Readonly<Record<string, string | undefined>> = {
  loading: "Reading Calendar…",
  reading: "Reading deal dates…",
  unauthorized: "Your session has ended.",
  unavailable: "Calendar unavailable. Refresh.",
};

function paintState(phase: ReturnType<typeof calendarPhase>): void {
  const message = STATE_COPY[phase] ?? (view.meetings.status === "loading" ? STATE_COPY.loading : undefined);
  const block = requireEl("calState");
  block.hidden = !message;
  const signIn =
    phase === "unauthorized"
      ? [
          " ",
          el(
            "a",
            { href: `/auth/login?return_to=${encodeURIComponent(location.pathname + location.search)}` },
            "Sign in",
          ),
        ]
      : "";
  block.replaceChildren(fragment(message ? el("p", null, message, signIn) : ""));
}

const FOCUS_KEYS: Readonly<Record<string, string>> = {
  selectDay: "data-select-day",
  entry: "data-entry",
  removeKind: "data-remove-kind",
};

/** A selector that finds the same control again after a repaint replaces it. */
function focusAddress(node: Element | null): string | null {
  if (!(node instanceof HTMLElement)) return null;
  if (node.id && ["calUndated", "calRetry", "calAskDoc", "calFullWeek"].includes(node.id)) return `#${node.id}`;
  const scope = node.closest("#calGrid, #calStrip, #calAgenda, #calPaneHost, #calFilters");
  const keys = Object.entries(FOCUS_KEYS)
    .filter(([key]) => node.dataset[key])
    .map(([key, attribute]) => `[${attribute}="${CSS.escape(node.dataset[key] ?? "")}"]`);
  return scope && keys.length ? `#${scope.id} ${node.localName}${keys.join("")}` : null;
}

function paintBoard(layout: { title: string; days: CalendarCell[] }, list: boolean, failed: boolean): void {
  if (list) {
    paintList(layout);
    return;
  }
  if (failed) {
    requireEl("calGrid").replaceChildren();
    return;
  }
  if (view.state.view === "week") {
    paintWeek(layout);
    return;
  }
  paintGrid(layout);
  if (PHONE.matches) {
    const chosen = selectedDay();
    const days = layout.days.filter(({ day, inMonth }) => inMonth && (dayRows(day).length || day === chosen));
    paintAgenda(days);
    return;
  }
  if (measureRoom()) paintGrid(layout);
}

function render(): void {
  const state = view.state;
  const focused = focusAddress(document.activeElement);
  const phase = calendarPhase(view.result);
  const layout = calendarLayout(state);
  const list = state.view === "list";
  const shown = ["ready", "partial", "reading", "empty"].includes(phase);
  view.byDay = shown
    ? entriesByDay(shownEntries([...(view.result.entries || []), ...view.meetings.entries], state))
    : new Map();
  if (view.focusEntry && !dayRows(selectedDay()).some((row) => row.key === view.focusEntry)) focusEvent(null);
  const periodRows = layout.days.flatMap((cell) => (cell.inMonth ? dayRows(cell.day) : []));
  requireEl("calPeriod").textContent = layout.title;
  const total =
    !meetingsIncomplete() && ["ready", "partial", "empty"].includes(phase) ? eventCount(periodRows.length) : "";
  const countEl = requireEl("calCount");
  if (countEl.textContent !== total) countEl.textContent = total;
  paintBand();
  paintNotices(phase);
  paintState(phase);
  requireEl("calAsOf").textContent = ["ready", "partial"].includes(view.result.status)
    ? calendarAsOf(updatedLabel(view.updatedAt), view.meetings.outlook, Date.now())
    : "";
  const grid = requireEl("calGrid");
  grid.setAttribute(
    "aria-busy",
    String(phase === "loading" || phase === "reading" || view.meetings.status === "loading"),
  );
  const failed = phase === "unauthorized" || phase === "unavailable";
  const phoneMonthAgenda = PHONE.matches && state.view === "month";
  grid.hidden = list || failed;
  requireEl("calStrip").hidden = !list;
  requireEl("calAgenda").hidden = (!list && !phoneMonthAgenda) || failed;
  paintBoard(layout, list, failed);
  paintPane();
  // A closed sheet's close event lands a task later; repainting it before then would reopen it.
  if (view.sheet?.dialog.open) {
    // Reopening the day sheet during a live refresh would put it above the conversation.
    const doc = document.getElementById("docCompanion");
    if (doc instanceof HTMLDialogElement && doc.open) doc.addEventListener("close", render, { once: true });
    else showSheet(view.sheet);
  } else if (focused) {
    document.querySelector<HTMLElement>(focused)?.focus({ preventScroll: true });
  }
}

function go(
  target: CalendarState,
  { push = true, entry = null }: { push?: boolean; entry?: CalendarEntry | null | undefined } = {},
): void {
  focusEvent(entry);
  const before = view.state;
  const next = settleOpenDay(target);
  view.state = next;
  const href = calendarHref(next);
  if (`${location.pathname}${location.search}` !== href) {
    if (push) history.pushState({ calendar: true }, "", href);
    else history.replaceState({ calendar: true }, "", href);
  }
  const moved = !before || before.view !== next.view || before.anchor !== next.anchor;
  if (moved || !next.day || next.day === UNDATED) view.focusListDay = false;
  if (moved) void loadMeetings();
  render();
  if (moved) {
    announce(`${requireEl("calPeriod").textContent}. ${(next.view[0] ?? "").toUpperCase()}${next.view.slice(1)} view.`);
  }
}

const inPeriod = (day: string): boolean => settleOpenDay({ ...view.state, day }).day === day;

function announceDay(day: string): void {
  if (day === UNDATED) {
    announce(`${view.result.undated?.length ?? 0} without a date.`);
    return;
  }
  const incomplete = calendarPhase(view.result) === "partial" ? " This day may be incomplete." : "";
  const count = dayEventCount(dayRows(day).length);
  announce(`${formatCalendarDate(day)}${count ? `: ${count}` : ""}.${incomplete}`);
}

function refreshSelectedDeal(dealId: string): void {
  if (!client) return;
  void client.getDeal(dealId).catch((error: unknown) => {
    const status = errorStatus(error);
    if (errorName(error) !== "AbortError" && status !== 401 && status !== 403) {
      console.warn("Could not read the selected Calendar deal", { name: errorName(error) });
    }
  });
}

/** Every control that chooses a day comes here. Choosing replaces history unless the period moves. */
function chooseDay(day: string, { entry = null, open = true }: { entry?: string | null; open?: boolean } = {}): void {
  const opener = focusAddress(document.activeElement);
  const currentEntry = dayRows(day).find((row) => row.key === entry) ?? null;
  const shown = day === UNDATED || inPeriod(day);
  if (open && !SHEET.matches) view.paneOpen = true;
  go({ ...view.state, day, anchor: shown ? view.state.anchor : day }, { push: !shown, entry: currentEntry });
  if (open && SHEET.matches) {
    showSheet({
      day,
      entry: currentEntry && (view.state.view === "list" || view.state.view === "month") ? entry : null,
      opener,
    });
  } else if (entry) {
    requireEl("calPaneHost")
      .querySelector<HTMLElement>(`[data-entry="${CSS.escape(entry)}"] a`)
      ?.focus();
  }
  announceDay(day);
}

function focusDay(day: string | null): void {
  if (!day) return;
  const target = view.state.view === "list" ? requireEl("calStrip") : requireEl("calGrid");
  target.querySelector<HTMLElement>(`[data-select-day="${day}"]`)?.focus();
}

/** Today moves the shown period to today and chooses it. */
function showToday(): void {
  go({ ...view.state, day: null, anchor: view.today });
  focusDay(view.today);
  announceDay(view.today);
}

/** Days an arrow key moves the choice; Up and Down move a week in the grid. */
const arrowStep = (key: string, list: boolean): number | undefined =>
  ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: list ? 0 : -7, ArrowDown: list ? 0 : 7 })[key];

/** The kinds to show, and on a phone, where the band has no room for it, the owner scope too. */
function toggleFilter(): void {
  const filter = requireEl("calFilter");
  if (!(filter instanceof HTMLButtonElement)) return;
  if (view.filterMenu) {
    view.filterMenu.close();
    view.filterMenu = null;
    return;
  }
  // A band segment hidden at this width is offered here as a radio that presses it.
  const mirrored = [NARROW.matches ? "calViewSwitch" : "", PHONE.matches ? "calOwner" : ""].filter(Boolean);
  const radios = mirrored.flatMap((group) =>
    [...document.querySelectorAll<HTMLElement>(`#${group} .v2-segment`)].map((segment) =>
      el(
        "button",
        {
          class: "v2-menu-item",
          type: "button",
          role: "menuitemradio",
          "data-group": group,
          "aria-checked": segment.getAttribute("aria-pressed"),
        },
        segment.textContent,
      ),
    ),
  );
  const menu = el(
    "div",
    { class: "cal-filter-menu", role: "menu", "aria-label": "Filter" },
    radios,
    KINDS.map((kind) =>
      el(
        "button",
        {
          class: "v2-menu-item",
          type: "button",
          role: "menuitemcheckbox",
          "data-kind": kind.type,
          "aria-checked": String(view.state.kinds.includes(kind.type)),
        },
        kind.many,
      ),
    ),
  );
  const officeVisits = el("a", { class: "v2-menu-item", role: "menuitem" }, "Plan office visits");
  function setDay(day: string): void {
    if (day === UNDATED) {
      officeVisits.remove();
      return;
    }
    officeVisits.href = `/leads?${new URLSearchParams({ tab: "sops", "walk-ins": day, mode: "live" })}`;
    if (!officeVisits.parentElement) menu.append(officeVisits);
  }
  setDay(selectedDay());
  menu.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const radio = target.closest<HTMLElement>("[data-group]");
    if (radio?.dataset.group) {
      const peers = [...menu.querySelectorAll<HTMLElement>(`[data-group="${radio.dataset.group}"]`)];
      for (const item of peers) item.setAttribute("aria-checked", String(item === radio));
      requireEl(radio.dataset.group).querySelectorAll<HTMLElement>(".v2-segment")[peers.indexOf(radio)]?.click();
      return;
    }
    const item = target.closest<HTMLElement>("[data-kind]");
    const kindValue = item?.dataset.kind;
    if (!item || !isEntryKind(kindValue)) return;
    const kinds = view.state.kinds.includes(kindValue)
      ? view.state.kinds.filter((kind) => kind !== kindValue)
      : [...view.state.kinds, kindValue];
    item.setAttribute("aria-checked", String(kinds.includes(kindValue)));
    go(
      { ...view.state, kinds: KINDS.map((kind) => kind.type).filter((type) => kinds.includes(type)) },
      { push: false },
    );
  });
  menu.addEventListener("keydown", (event) => {
    const items = [...menu.querySelectorAll<HTMLElement>("button, a")];
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const at = activeEl ? items.indexOf(activeEl) : -1;
    const steps: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };
    const step = steps[event.key];
    if (step && items.length) {
      event.preventDefault();
      items[(at + step + items.length) % items.length]?.focus();
    }
  });
  const opened = popover(filter, menu);
  view.filterMenu = {
    close: () => {
      opened.close();
      view.filterMenu = null;
    },
    setDay,
  };
  menu.parentElement?.addEventListener("toggle", () => {
    if (!menu.parentElement?.matches(":popover-open")) view.filterMenu = null;
  });
  menu.querySelector<HTMLElement>("button")?.focus();
}

const refit = (): void => {
  if (view.state?.view !== "month" || requireEl("calGrid").hidden) return;
  if (measureRoom()) render();
};

function wireGridAndAgenda(): void {
  requireEl("calNotices").addEventListener("click", (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest("#calRetry")) void refreshCalendar();
  });
  for (const id of ["calGrid", "calStrip"] as const) {
    requireEl(id).addEventListener("click", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("#calFullWeek")) {
        view.focusListDay = false;
        render();
        requireEl("calAgenda").scrollTop = 0;
        focusDay(selectedDay());
        announce("Full week.");
        return;
      }
      const dayEl = target.closest<HTMLElement>("[data-select-day]");
      const day = dayEl?.dataset.selectDay;
      if (!day) return;
      if (id === "calStrip") {
        view.focusListDay = true;
        chooseDay(day, { open: !SHEET.matches });
        requireEl("calAgenda").scrollTop = 0;
      } else {
        chooseDay(day);
      }
    });
    requireEl(id).addEventListener("keydown", (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const dayEl = target.closest<HTMLElement>("[data-select-day]");
      const step = arrowStep(event.key, id === "calStrip");
      if (!dayEl?.dataset.selectDay || !step) return;
      event.preventDefault();
      chooseDay(addDays(dayEl.dataset.selectDay, step), { open: false });
      focusDay(view.state.day);
    });
  }
  requireEl("calPaneHost").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const row = target.closest<HTMLElement>("[data-select-day]");
    if (!row?.dataset.selectDay) return;
    chooseDay(row.dataset.selectDay, { open: true });
    focusDay(view.state.day);
  });
  requireEl("calAgenda").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const row = target.closest<HTMLElement>(".cal-agenda-row");
    if (row?.dataset.day) chooseDay(row.dataset.day, { entry: row.dataset.entry ?? null });
  });
}

function wire(): void {
  requireEl("calPrev").append(icon("left"));
  requireEl("calNext").append(icon("right"));
  requireEl("calPaneToggle").append(icon("pane"));
  requireEl("calFilter").prepend(icon("filter"));
  requireEl("calRefresh").append(icon("refresh"));
  requireEl("calNewMeeting").prepend(icon("plus"));
  requireEl("calViewSwitch").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLElement>("button[data-view]");
    const nextView = button?.dataset.view;
    if (!isCalendarView(nextView) || nextView === view.state.view) return;
    go({
      ...view.state,
      view: nextView,
      anchor: view.state.day && view.state.day !== UNDATED ? view.state.day : view.state.anchor,
    });
  });
  requireEl("calOwner").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest<HTMLElement>("button[data-owner]");
    const owner = button?.dataset.owner;
    if (isOwnerScope(owner) && owner !== view.state.owner) go({ ...view.state, owner }, { push: false });
  });
  requireEl("calFilter").addEventListener("click", toggleFilter);
  requireEl("calFilters").addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const remove = target.closest<HTMLElement>("[data-remove-kind]");
    if (!remove) return;
    go(
      { ...view.state, kinds: view.state.kinds.filter((kind) => kind !== remove.dataset.removeKind) },
      { push: false },
    );
    (requireEl("calFilters").querySelector<HTMLElement>("[data-remove-kind]") || requireEl("calFilter")).focus();
  });
  requireEl("calPrev").addEventListener("click", () => go(stepAnchor({ ...view.state, day: null }, -1)));
  requireEl("calNext").addEventListener("click", () => go(stepAnchor({ ...view.state, day: null }, 1)));
  requireEl("calToday").addEventListener("click", showToday);
  requireEl("calUndated").addEventListener("click", () => chooseDay(UNDATED));
  requireEl("calRefresh").addEventListener("click", () => {
    void refreshCalendar();
  });
  requireEl("calPaneToggle").addEventListener("click", () => {
    if (view.paneOpen) {
      closePane();
      return;
    }
    view.paneOpen = true;
    paintPane();
    requireEl("calPaneHost").querySelector<HTMLElement>(".v2-pane-band button")?.focus();
  });
  // Escape inside the page closes the docked pane and goes no further, so a menu outside it keeps its own Escape.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || !view.paneOpen || SHEET.matches) return;
    const target = event.target;
    if (target !== document.body && (!(target instanceof Node) || !requireEl("main").contains(target))) return;
    event.preventDefault();
    closePane();
  });
  SHEET.addEventListener("change", () => {
    view.sheet?.dialog.close();
    focusEvent(null);
    paintPane();
  });
  PHONE.addEventListener("change", render);
  new ResizeObserver(refit).observe(requireEl("calGrid"));
  wireGridAndAgenda();
  window.addEventListener("popstate", () => {
    view.sheet?.dialog.close();
    focusEvent(null);
    view.focusListDay = false;
    view.state = parseCalendarState(location.search, view.today, openingView());
    void loadMeetings();
    render();
  });
}

/** Whole chips a day holds under its date: at most three in a month. */
function measureRoom(): boolean {
  const cell = requireEl("calGrid").querySelector<HTMLElement>(".cal-day-open");
  if (!cell || PHONE.matches) return false;
  const style = getComputedStyle(cell);
  const gap = Number.parseFloat(style.rowGap);
  const head = cell.querySelector<HTMLElement>(".cal-day-head");
  const roomPx =
    cell.clientHeight -
    Number.parseFloat(style.paddingTop) -
    Number.parseFloat(style.paddingBottom) -
    (head?.offsetHeight ?? 0);
  const room = Math.max(0, Math.floor(roomPx / (Number.parseFloat(style.getPropertyValue("--cal-chip")) + gap)));
  const changed = room !== view.room;
  view.room = room;
  return changed;
}

const sameRange = (a: { from: string; to: string } | null, b: { from: string; to: string }): boolean =>
  a?.from === b.from && a?.to === b.to;

/** A newly shown period's meetings. */
async function loadMeetings(): Promise<void> {
  const range = visibleRange(calendarLayout(view.state).days);
  if (!client || calendarPhase(view.result) === "unauthorized" || sameRange(view.meetings.range, range)) return;
  const sequence = ++view.meetingSequence;
  view.meetings = { ...view.meetings, range, status: "loading", entries: [], notes: [] };
  const read = await readMeetings(client, range);
  if (sequence !== view.meetingSequence) return;
  view.meetings = { ...read, range };
  render();
}

async function load(): Promise<boolean | undefined> {
  if (!client) return undefined;
  const sequence = ++view.sequence;
  const showingResults = ["ready", "partial"].includes(view.result.status);
  // Every load reads the shown period's meetings alongside the dates, so the page paints once.
  const range = visibleRange(calendarLayout(view.state).days);
  const meetingSequence = ++view.meetingSequence;
  const shownMeetings =
    sameRange(view.meetings.range, range) && ["ready", "partial"].includes(view.meetings.status) ? view.meetings : null;
  if (!sameRange(view.meetings.range, range))
    view.meetings = { ...view.meetings, range, status: "loading", entries: [], notes: [] };
  if (!showingResults) {
    view.result = { status: "loading", entries: [], undated: [], failed: [], dealCount: 0, readCount: 0 };
    render();
  }
  view.today = localToday();
  const [result, meetings] = await Promise.all([
    readCalendar(client, {
      onProgress: (progress) => {
        if (sequence !== view.sequence || (showingResults && progress.status === "reading")) return;
        view.result = progress;
        render();
      },
    }),
    readMeetings(client, range),
  ]);
  const current = meetingSequence === view.meetingSequence;
  // A failed refresh keeps the meetings already on screen, like the dates.
  const meetingsFailed = current && shownMeetings !== null && meetings.status === "unavailable";
  if (current && !meetingsFailed) view.meetings = { ...meetings, range };
  if (sequence !== view.sequence) return undefined;
  if (
    showingResults &&
    (result.status === "unavailable" ||
      (result.status === "ready" && result.failed.length > 0 && result.readCount === 0))
  ) {
    view.refreshFailed = true;
    render();
    announce("Calendar could not refresh. Try again.");
    return false;
  }
  view.refreshFailed = meetingsFailed;
  view.result = result;
  const selected = pageDocContext?.snapshot().selected;
  if (selected?.kind === "deal" && result.status === "ready") refreshSelectedDeal(selected.id);
  if (["ready", "partial"].includes(result.status) && !meetingsFailed) view.updatedAt = new Date().toISOString();
  render();
  announce(meetingsFailed ? "Calendar could not refresh. Try again." : STATE_COPY[calendarPhase(result)] || "");
  return result.status === "ready" && !meetingsFailed;
}

function liveCalendarClient(): CalendarPageClient {
  const live = createLiveClient();
  return {
    ...live,
    async getCalendarItems() {
      const [payload, { parseCalendarDates }] = await Promise.all([live.getCalendarItems(), calendarUi()]);
      return parseCalendarDates(payload);
    },
    async getCalendarMeetings(range) {
      const [payload, { parseCalendarMeetings }] = await Promise.all([live.getCalendarMeetings(range), calendarUi()]);
      return parseCalendarMeetings(payload);
    },
  };
}

async function boot(): Promise<void> {
  const resolved = resolveDealroomBoot(globalThis.location || { hostname: "", search: "" });
  mountPrefs();
  view.state = parseCalendarState(location.search, view.today, openingView());
  view.paneOpen = !SHEET.matches && (WIDE.matches || Boolean(view.state.day));
  history.replaceState({ calendar: true }, "", calendarHref(view.state));
  wire();
  render();
  void document.fonts.ready.then(refit);
  if (resolved.mode === "live") {
    client = liveCalendarClient();
  } else {
    const fixture = await (await import("./fixture-client.ts")).createFixtureClient(resolved.options);
    client = {
      getBoard: () => fixture.getBoard(),
      getDeal: (dealId) => fixture.getDeal(dealId),
      getCalendarMeetings: (range) => fixture.getCalendarMeetings(range),
    };
  }
  await refreshCalendar();
  mountAutoRefresh({ document, window: globalThis.window, refresh: refreshCalendar, periodic: false });
}

const { refresh: refreshCalendar } = mountLiveRefresh({
  document,
  subscribe: subscribeLive,
  keys: ["calendar"],
  refresh: () => (client ? load() : Promise.resolve(undefined)),
});

void boot();

export { view };
