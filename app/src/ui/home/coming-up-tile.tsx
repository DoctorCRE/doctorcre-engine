import { useQuery } from "@tanstack/react-query";
import { comingUp, parseCriticalDates } from "./deal-tiles";

async function readDates(signal: AbortSignal) {
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  const response: Response = await sessionFetch("/api/engine/calendar/critical-dates", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw Error("Coming up unavailable");
  return parseCriticalDates(await response.json());
}

export function useComingUpDates(enabled: boolean, today: string, viewer?: string | null) {
  const dates = useQuery({
    queryKey: ["home-coming-up"],
    queryFn: ({ signal }) => readDates(signal),
    enabled,
  });
  const rows = dates.data ? comingUp(dates.data, today, viewer) : [];
  return {
    rows,
    isError: dates.isError,
    loaded: Boolean(dates.data) && !dates.isFetching,
    settled: dates.data !== undefined || dates.isError,
  };
}
