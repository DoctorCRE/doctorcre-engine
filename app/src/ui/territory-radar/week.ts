const calendarDay = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const calendarDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  year: "numeric",
  month: "short",
  day: "numeric",
});
const isoDate = /^\d{4}-\d{2}-\d{2}$/;

/** The Monday that starts the week holding a calendar date, as YYYY-MM-DD, or null for a date that does not exist. */
export function mondayOf(date: string): string | null {
  const day = new Date(`${date}T00:00:00Z`);
  if (!isoDate.test(date) || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) return null;
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

/** A week's Monday, such as "Week of Dec 7". */
export function formatWeekOf(weekOf: string): string {
  const date = new Date(`${weekOf}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? "This week" : `Week of ${calendarDay.format(date)}`;
}

/** A week's Monday with its year, such as "Week of Dec 7, 2026". */
export function formatWeekOfYear(weekOf: string): string {
  const date = new Date(`${weekOf}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? "This week" : `Week of ${calendarDate.format(date)}`;
}

/** The address's edition week, kept only when it names a Monday, the only weeks the Engine stores. */
export function weekFromParams(params: URLSearchParams): string | null {
  const week = params.get("week");
  return week && mondayOf(week) === week ? week : null;
}

export const weeklyEditionHref = (weekOf: string): string => `/territory-radar?week=${weekOf}`;
