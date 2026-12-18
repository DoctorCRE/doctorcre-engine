import { queryOptions, useQuery } from "@tanstack/react-query";
import { reportAppFailure } from "../failure-report.ts";
import { dealContext, parseHomeDeals } from "./deal-tiles.ts";

const sibling = (path: string) => import(new URL(path, import.meta.url).href);

async function readHomeDeals(signal: AbortSignal) {
  // Column labels are the Deals board's own, loaded from its module at run time.
  const [{ sessionFetch }, { columnBySlug }] = await Promise.all(
    ["./ui-private-session.generated.js", "./ui-pipeline-model.generated.js"].map(sibling),
  );
  const response: Response = await sessionFetch("/api/engine/deals/home-context", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw Object.assign(Error("Deals unavailable"), { status: response.status });
  return parseHomeDeals(await response.json(), (phase: string) => columnBySlug(phase)?.label);
}

/** Home's one deals read, shared by the move context and the meeting review deal choice. */
export const homeDealsQuery = queryOptions({
  queryKey: ["home-deals"],
  queryFn: ({ signal }) =>
    readHomeDeals(signal).catch((error: unknown) => {
      if (!signal.aborted) reportAppFailure("Could not read Home deals.", error);
      throw error;
    }),
});

export function useHomeDealContext(enabled: boolean) {
  return useQuery({ ...homeDealsQuery, enabled, select: dealContext });
}
