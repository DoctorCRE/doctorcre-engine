import { useEffect, useState } from "react";

const central = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", ...options });
const dayFormat = central({ weekday: "short", month: "short", day: "numeric" });
const timeFormat = central({ hour: "numeric", minute: "2-digit" });
const weekdayFormat = central({ weekday: "short" });
const monthDayFormat = central({ month: "short", day: "numeric" });
export const centralDay = (instant: string) => dayFormat.format(new Date(instant));
export const centralTime = (instant: string) => timeFormat.format(new Date(instant));
export const centralWeekday = (instant: string) => weekdayFormat.format(new Date(instant));
export const centralMonthDay = (instant: string) => monthDayFormat.format(new Date(instant));
export const dateLabel = (day: string, today: string) => (day === today ? "Today" : centralDay(`${day}T12:00:00Z`));
export const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

export const glyph = (d: string) => (
  <svg className="v2-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const change = () => setMatches(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, [query]);
  return matches;
}
