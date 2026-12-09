import { useQuery } from "@tanstack/react-query";
import { comingUp, parseCriticalDates } from "./deal-tiles";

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
