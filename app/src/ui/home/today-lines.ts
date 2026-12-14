import { centralInstant, centralToday } from "../central-time.ts";

export type Meeting = Record<string, unknown> & { key: string | null; title: string; start: string; end: string };
type Review = Meeting & { key: string };
export type MeetingRow = { id: string; meeting: Meeting; reviewed: boolean };
export type Agenda = { day: "today" | "tomorrow"; date: string };
/**
 * A timed meeting on the Day Ribbon as shares of its span: where it starts and ends, where its chip
 * begins and where its label must stop, and its lane among the chips that would otherwise cover it.
 */
export type RibbonSlot = { from: number; to: number; left: number; until: number; lane: number; lanes: number };

const calendarDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const nextDay = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export const scheduleTitle = (tomorrow: boolean) => (tomorrow ? "Tomorrow's Schedule" : "Today's Schedule");

/** After the workday the Engine may roll the meetings rail to tomorrow; a read without that word stays on today. */
export function agendaOf(answer: { today: string; agenda_day?: unknown; agenda_date?: unknown }): Agenda {
  if (answer.agenda_day !== "tomorrow") return { day: "today", date: answer.today };
  return { day: "tomorrow", date: calendarDay(answer.agenda_date) ? answer.agenda_date : nextDay(answer.today) };
}

const lastDay = (meeting: Meeting) =>
  centralToday(new Date(Math.max(Date.parse(meeting.start), Date.parse(meeting.end) - 1)));
export const onDay = (meeting: Meeting, today: string) =>
  centralToday(new Date(meeting.start)) <= today && lastDay(meeting) >= today;
export const ended = (meeting: Meeting, now: number) => meeting.all_day !== true && Date.parse(meeting.end) <= now;

/**
 * Today's meetings in time order, all-day ones first. A review for today with no calendar row shows
 * its own title and times. A row whose review was answered stays through the day even when Outlook's
 * next snapshot drops the ended meeting.
 */
export function meetingRows(
  read: { items: Meeting[]; reviews: Review[] },
  today: string,
  revision: number,
  previous: readonly MeetingRow[],
): MeetingRow[] {
  const rows = new Map<string, MeetingRow>();
  for (const [index, meeting] of read.items.entries())
    if (onDay(meeting, today)) {
      const id = meeting.key ?? `unkeyed:${revision}:${index}`;
      rows.set(id, { id, meeting, reviewed: false });
    }
  for (const review of read.reviews) {
    const listed = rows.get(review.key);
    if (listed) rows.set(review.key, { ...listed, reviewed: true });
    else if (onDay(review, today)) rows.set(review.key, { id: review.key, meeting: review, reviewed: true });
  }
  for (const old of previous) {
    if (!old.reviewed) continue;
    const current = rows.get(old.id);
    if (current) rows.set(old.id, { ...current, reviewed: true });
    else if (onDay(old.meeting, today)) rows.set(old.id, old);
  }
  const order = (row: MeetingRow) => (row.meeting.all_day === true ? -Infinity : Date.parse(row.meeting.start));
  return [...rows.values()].sort((a, b) => order(a) - order(b));
}

/** Where the current-time line sits: before the first timed meeting that has not started. */
export function nowLine(rows: readonly MeetingRow[], now: number) {
  const next = rows.findIndex(({ meeting }) => meeting.all_day !== true && Date.parse(meeting.start) > now);
  return next === -1 ? rows.length : next;
}

/** The next moment a meeting starts or ends, when the tile must redraw. */
export function nextChange(rows: readonly MeetingRow[], now: number) {
  return Math.min(
    ...rows.flatMap(({ meeting }) => [Date.parse(meeting.start), Date.parse(meeting.end)].filter((at) => at > now)),
  );
}

/** How long until a meeting starts, as the ribbon's quiet cue: "50m", "1h 5m", "2h". */
export function startsIn(start: string, now: number) {
  const minutes = Math.max(1, Math.ceil((Date.parse(start) - now) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

const hour = 3_600_000;
const ribbonHours = 12;
// The room a chip keeps clear for its start time on a desktop ribbon, and the Next chip for its cue as well.
const labelRoom = 1.5 * hour;
const nextRoom = 3 * hour;

const ribbonOpens = (day: string) => Date.parse(centralInstant(`${day}T07:00`));

/** Where an instant sits on the Day Ribbon's 7 AM to 7 PM Central span, pinned to its ends. */
export function ribbonScale(day: string) {
  const opens = ribbonOpens(day);
  return (at: number) => Math.min(1, Math.max(0, (at - opens) / (ribbonHours * hour)));
}

type Chip = { row: number; start: number; end: number; left: number; reach: number };

/**
 * Each row's place on the Day Ribbon, null for an all-day meeting, which has no time to hold. A chip
 * covers its meeting and the room its label needs; a chip too late for that room ends at 7 PM instead.
 * Chips that would cover each other take the lowest free lane, and each run of them shares its lane count.
 * The row at `next` is the Next chip.
 */
export function ribbonSlots(rows: readonly MeetingRow[], day: string, next: number): (RibbonSlot | null)[] {
  const opens = ribbonOpens(day);
  const closes = opens + ribbonHours * hour;
  const pin = (at: number) => Math.min(closes, Math.max(opens, at));
  const share = (at: number) => (at - opens) / (closes - opens);
  const slots: (RibbonSlot | null)[] = rows.map(() => null);
  let run: { chip: Chip; lane: number }[] = [];
  let reaches: number[] = [];
  const settle = (next: number) =>
    run.forEach(({ chip, lane }, index) => {
      const until = run.slice(index + 1).find((later) => later.lane === lane)?.chip.left ?? next;
      const { start, end, left } = chip;
      slots[chip.row] = {
        from: share(start),
        to: share(end),
        left: share(left),
        until: share(until),
        lane,
        lanes: reaches.length,
      };
    });
  for (const [row, { meeting }] of rows.entries()) {
    if (meeting.all_day === true) continue;
    const start = pin(Date.parse(meeting.start));
    const end = pin(Date.parse(meeting.end));
    const room = row === next ? nextRoom : labelRoom;
    const left = Math.min(start, closes - room);
    const chip = { row, start, end, left, reach: Math.max(end, left + room) };
    if (reaches.every((reach) => reach <= left)) {
      settle(left);
      run = [];
      reaches = [];
    }
    const free = reaches.findIndex((reach) => reach <= left);
    const lane = free === -1 ? reaches.length : free;
    reaches[lane] = chip.reach;
    run.push({ chip, lane });
  }
  settle(closes);
  return slots;
}
