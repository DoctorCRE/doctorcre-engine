import { centralInstant, centralToday } from "../central-time.ts";

export type Meeting = Record<string, unknown> & { key: string | null; title: string; start: string; end: string };
type Review = Meeting & { key: string };
export type MeetingRow = { id: string; meeting: Meeting; reviewed: boolean };
export type Agenda = { day: "today" | "tomorrow"; date: string };
/** A timed meeting on the Day Ribbon as shares of its span: where it starts and ends, and where the next one starts. */
export type RibbonSlot = { from: number; to: number; until: number };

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

const ribbonHours = 12;

/** Where an instant sits on the Day Ribbon's 7 AM to 7 PM Central span, pinned to its ends. */
export function ribbonScale(day: string) {
  const opens = Date.parse(centralInstant(`${day}T07:00`));
  return (at: number) => Math.min(1, Math.max(0, (at - opens) / (ribbonHours * 3_600_000)));
}

/** Each row's place on the Day Ribbon, null for an all-day meeting, which has no time to hold. */
export function ribbonSlots(rows: readonly MeetingRow[], day: string): (RibbonSlot | null)[] {
  const share = ribbonScale(day);
  const timed = rows.flatMap(({ meeting }) => (meeting.all_day === true ? [] : [Date.parse(meeting.start)]));
  return rows.map(({ meeting }) => {
    if (meeting.all_day === true) return null;
    const start = Date.parse(meeting.start);
    // With no later meeting the next start is Infinity, which the scale pins to the ribbon's end.
    const next = Math.min(...timed.filter((at) => at > start));
    return { from: share(start), to: share(Date.parse(meeting.end)), until: share(next) };
  });
}
