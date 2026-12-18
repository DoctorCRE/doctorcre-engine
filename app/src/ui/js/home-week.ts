import { BUSINESS_TIME_ZONE, meetingTime } from "../../../js/business-date.js";
import { addDays, toDay } from "../../../js/calendar-model.js";

export type HomeWeekAgendaEntry = {
  day: string | null;
  [key: string]: unknown;
};

export type HomeWeekMeetingInput = {
  start: string;
  title: string;
  location?: string | null | undefined;
  attendee_count?: number | null | undefined;
  all_day?: boolean | undefined;
  [key: string]: unknown;
};

export type HomeWeekMeetingEntry<TMeeting extends HomeWeekMeetingInput = HomeWeekMeetingInput> = TMeeting & {
  key: string;
  type: "meeting";
  day: string;
  label: string;
  time: string;
};

export type HomeWeekDay<
  TEntry extends HomeWeekAgendaEntry = HomeWeekAgendaEntry,
  TMeeting extends HomeWeekMeetingInput = HomeWeekMeetingInput,
> = {
  day: string;
  dated: TEntry[];
  allDay: HomeWeekMeetingEntry<TMeeting>[];
  timed: HomeWeekMeetingEntry<TMeeting>[];
};

export type HomeWeekOptions<
  TEntry extends HomeWeekAgendaEntry = HomeWeekAgendaEntry,
  TMeeting extends HomeWeekMeetingInput = HomeWeekMeetingInput,
> = {
  agenda?: { entries?: readonly TEntry[] | null | undefined } | null | undefined;
  calendar?: { state?: string | undefined; items?: readonly TMeeting[] | null | undefined } | null | undefined;
  today: string;
  timeZone?: string | undefined;
};

function placeCalendarMeeting<TEntry extends HomeWeekAgendaEntry, TMeeting extends HomeWeekMeetingInput>(
  meeting: TMeeting,
  byDay: ReadonlyMap<string, HomeWeekDay<TEntry, TMeeting>>,
  occurrences: Map<string, number>,
  dayFormat: Intl.DateTimeFormat,
  timeZone: string,
): void {
  const day = meeting.all_day ? toDay(meeting.start.slice(0, 10)) : dayFormat.format(new Date(meeting.start));
  const target = day ? byDay.get(day) : undefined;
  if (!day || !target) return;
  const identity = JSON.stringify([
    meeting.start,
    meeting.title,
    meeting.location,
    meeting.attendee_count,
    meeting.all_day,
  ]);
  const occurrence = occurrences.get(identity) ?? 0;
  occurrences.set(identity, occurrence + 1);
  const entry: HomeWeekMeetingEntry<TMeeting> = {
    ...meeting,
    key: `meeting:${identity}:${occurrence}`,
    type: "meeting",
    day,
    label: meeting.title,
    time: meeting.all_day ? "All day" : meetingTime(meeting.start, timeZone),
  };
  (meeting.all_day ? target.allDay : target.timed).push(entry);
}

export function homeWeek<
  TEntry extends HomeWeekAgendaEntry = HomeWeekAgendaEntry,
  TMeeting extends HomeWeekMeetingInput = HomeWeekMeetingInput,
>({
  agenda,
  calendar,
  today,
  timeZone = BUSINESS_TIME_ZONE,
}: HomeWeekOptions<TEntry, TMeeting>): HomeWeekDay<TEntry, TMeeting>[] {
  const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const days: HomeWeekDay<TEntry, TMeeting>[] = Array.from({ length: 7 }, (_, index) => ({
    day: addDays(today, index),
    dated: [],
    allDay: [],
    timed: [],
  }));
  const byDay = new Map(days.map((day) => [day.day, day]));
  for (const entry of agenda?.entries ?? []) {
    const day = entry.day ? byDay.get(entry.day) : undefined;
    if (day) day.dated.push(entry);
  }
  const occurrences = new Map<string, number>();
  const calendarReady = calendar?.state === "ready" || calendar?.state === "partial";
  if (calendarReady && calendar.items) {
    for (const meeting of calendar.items) {
      placeCalendarMeeting(meeting, byDay, occurrences, dayFormat, timeZone);
    }
  }
  for (const day of days) {
    day.timed.sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || a.key.localeCompare(b.key));
  }
  return days;
}
