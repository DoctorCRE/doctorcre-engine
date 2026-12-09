import { useQuery } from "@tanstack/react-query";
import { type CriticalDate, comingUp, parseCriticalDates } from "./deal-tiles";
import { lateDays } from "./sections";

const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });

async function readDates(signal: AbortSignal) {
  const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
  const response: Response = await sessionFetch("/api/engine/calendar/critical-dates", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw Error("Coming up unavailable");
  return parseCriticalDates(await response.json());
}

export function useComingUpDates(enabled: boolean, today: string) {
  const dates = useQuery({
    queryKey: ["home-coming-up"],
    queryFn: ({ signal }) => readDates(signal),
    enabled,
  });
  const rows = dates.data ? comingUp(dates.data, today) : [];
  return { rows, isError: dates.isError, loaded: Boolean(dates.data) };
}

/** An open critical date in the next 14 days as a Your Moves row; the whole row opens that day on Calendar. */
export function CriticalDateRow({ date, today }: { date: CriticalDate; today: string }) {
  const days = lateDays(today, date.day);
  return (
    <article className="inbox-row home-date-row" data-row-opens="">
      <div className="inbox-copy">
        <h3>
          <a href={`/calendar?day=${date.day}`}>{date.kind}</a>
        </h3>
        <span className="home-tag home-tag-date">Critical date</span>
        <p className="inbox-why">{date.dealName}</p>
      </div>
      <time className={days <= 3 ? "home-edge home-late" : "home-edge"} dateTime={date.day}>
        {days === 0 ? "Today" : weekday.format(new Date(date.day))}
      </time>
    </article>
  );
}
