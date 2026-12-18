export const BUSINESS_TIME_ZONE = "America/Chicago";
const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const zoneName = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" })
    .formatToParts(date)
    .find((part) => part.type === "timeZoneName")?.value;

const meetingFormat = (timeZone: string, date: boolean, showZone = false) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone,
    ...(date ? { month: "short", day: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    ...(showZone ? { timeZoneName: "short" } : {}),
  });
const centralTime = meetingFormat(BUSINESS_TIME_ZONE, false);
const centralDateTime = meetingFormat(BUSINESS_TIME_ZONE, true);

/** A clock time. Both partners work in Central, so only a time shown in another zone names its zone. */
export const meetingTime = (
  value: string | number | Date,
  timeZone: string,
  { date = false }: { date?: boolean } = {},
): string => {
  const instant = new Date(value);
  if (timeZone === BUSINESS_TIME_ZONE) return (date ? centralDateTime : centralTime).format(instant);
  const showZone = zoneName(instant, timeZone) !== zoneName(instant, BUSINESS_TIME_ZONE);
  return meetingFormat(timeZone, date, showZone).format(instant);
};

export const parseTimestamp: (value: string) => number = Date.parse;
export const isoTimestamp = (nowMs: number): string => new Date(nowMs).toISOString();

const dateParts = (format: Intl.DateTimeFormat, date: Date | number) =>
  Object.fromEntries(format.formatToParts(date).map(({ type, value }) => [type, value]));

export function businessDay(now: Date | number = new Date()): string {
  const parts = dateParts(dayFormat, now);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function overnightCutoff(now: Date | number = new Date()): string {
  const previous = new Date(`${businessDay(now)}T00:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  const target = new Date(`${previous.toISOString().slice(0, 10)}T17:00:00Z`);
  const values = dateParts(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: BUSINESS_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }),
    target,
  );
  const wall = Date.parse(
    `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}:${values.second}Z`,
  );
  return new Date(target.valueOf() + target.valueOf() - wall).toISOString();
}

const weekdays = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const months = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const utcDay = (day: string) => new Date(`${day}T00:00:00Z`);
const dateOnly = (date: Date) => date.toISOString().slice(0, 10);
const weekIndex = (day: string) => (utcDay(day).getUTCDay() + 6) % 7;
const nameIndex = (names: readonly string[], value: string | undefined) =>
  names.findIndex((name) => value === name || value === name.slice(0, 3));

function daysAfter(day: string, count: number) {
  const date = utcDay(day);
  date.setUTCDate(date.getUTCDate() + count);
  return dateOnly(date);
}

export function businessDateChoices(now: Date | number = new Date()): ReadonlyArray<{ label: string; day: string }> {
  const today = businessDay(now);
  const end = utcDay(today);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return [
    { label: "Today", day: today },
    { label: "Tomorrow", day: daysAfter(today, 1) },
    { label: "Next Monday", day: daysAfter(today, 7 - weekIndex(today)) },
    { label: "In 2 weeks", day: daysAfter(today, 14) },
    { label: "End of month", day: dateOnly(end) },
  ];
}

function validDay(day: string) {
  const date = utcDay(day);
  return !day.startsWith("0000-") && Number.isFinite(date.getTime()) && dateOnly(date) === day;
}

function namedDay(year: string, month: number, day: string) {
  return `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
}

export type BusinessDateResult =
  | { status: "ready"; day: string }
  | { status: "empty" | "invalid" }
  | { status: "ambiguous"; needs: "date" | "year" };

function weekdayDate(today: string, weekday: number): BusinessDateResult {
  const remaining = weekday - weekIndex(today);
  return remaining > 0 ? { status: "ready", day: daysAfter(today, remaining) } : { status: "ambiguous", needs: "date" };
}

function monthDate(
  today: string,
  monthName: string | undefined,
  number: string,
  year: string | undefined,
): BusinessDateResult {
  const month = nameIndex(months, monthName) + 1;
  const day = namedDay(year ?? today.slice(0, 4), month, number);
  if (!validDay(day)) {
    return !year && validDay(namedDay("2000", month, number))
      ? { status: "ambiguous", needs: "year" }
      : { status: "invalid" };
  }
  return !year && day < today ? { status: "ambiguous", needs: "year" } : { status: "ready", day };
}

function numericDate(first: string, second: string): BusinessDateResult {
  return validDay(namedDay("2000", Number(first), second)) || validDay(namedDay("2000", Number(second), first))
    ? { status: "ambiguous", needs: "date" }
    : { status: "invalid" };
}

export function parseBusinessDate(text: string, now: Date | number = new Date()): BusinessDateResult {
  const value = text.trim().toLowerCase();
  if (!value) return { status: "empty" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return validDay(value) ? { status: "ready", day: value } : { status: "invalid" };
  }

  const today = businessDay(now);
  const weekday = nameIndex(weekdays, value);
  if (weekday >= 0) return weekdayDate(today, weekday);

  const name = /^([a-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?$/.exec(value);
  if (name?.[2] !== undefined) return monthDate(today, name[1], name[2], name[3]);

  const numeric = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2}|\d{4}))?$/.exec(value);
  if (numeric?.[1] !== undefined && numeric[2] !== undefined) return numericDate(numeric[1], numeric[2]);
  return { status: "invalid" };
}
