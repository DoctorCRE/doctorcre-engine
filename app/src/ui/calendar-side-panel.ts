import * as z from "zod";
import type { CalendarCriticalDates, CalendarMeetings } from "../../../shared/calendar.ts";

const datesSchema = z.looseObject({
  schema_version: z.literal("calendar-critical-dates.v1" satisfies CalendarCriticalDates["schema_version"]),
  critical_dates: z.array(z.unknown()),
} satisfies Record<keyof Pick<CalendarCriticalDates, "schema_version" | "critical_dates">, z.ZodType>);
const meetingsSchema = z.looseObject({
  schema_version: z.literal("calendar-meetings.v1" satisfies CalendarMeetings["schema_version"]),
  meetings: z.array(z.unknown()),
} satisfies Record<keyof Pick<CalendarMeetings, "schema_version" | "meetings">, z.ZodType>);

export function parseCalendarDates(payload: unknown) {
  return datesSchema.parse(payload);
}

export function parseCalendarMeetings(payload: unknown) {
  return meetingsSchema.parse(payload);
}
