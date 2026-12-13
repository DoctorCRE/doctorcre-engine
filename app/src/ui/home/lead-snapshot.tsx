import { useQuery } from "@tanstack/react-query";
import * as z from "zod";
import { LEAD_COUNTS_VERSION, type LeadCounts } from "../../../../shared/leads.ts";
import { BoardSnapshot } from "./board-snapshot.tsx";

type LeadFunnelCounts = Pick<LeadCounts, "schema_version" | "hot_leads" | "engaged" | "etl_sent">;

const leadCountsSchema = z.object({
  schema_version: z.literal(LEAD_COUNTS_VERSION),
  hot_leads: z.int().nonnegative(),
  engaged: z.int().nonnegative(),
  etl_sent: z.int().nonnegative(),
}) satisfies z.ZodType<LeadFunnelCounts>;

async function readLeadCounts(signal: AbortSignal): Promise<LeadFunnelCounts> {
  const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
  const response: Response = await sessionFetch("/api/engine/leads/counts", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw Error("Lead counts unavailable");
  const answer: unknown = await response.json();
  const counts = leadCountsSchema.safeParse(answer);
  if (!counts.success) throw Error("Lead counts unavailable");
  return counts.data;
}

export function LeadBoardSnapshot({ enabled }: { enabled: boolean }) {
  const leads = useQuery({
    queryKey: ["home-leads"],
    queryFn: ({ signal }) => readLeadCounts(signal),
    enabled,
  });
  const counts = leads.data;
  const total = counts ? counts.hot_leads + counts.engaged + counts.etl_sent : undefined;
  return (
    <BoardSnapshot
      title="Lead Board"
      href="/leads"
      total={total}
      status={counts ? null : leads.isError ? "Lead counts unavailable." : "Loading leads…"}
      note={counts && leads.isError ? "Counts may be out of date." : null}
      counts={
        counts
          ? [
              ["Hot Leads", counts.hot_leads, "/leads?group=hot-leads"],
              ["Engaged", counts.engaged, "/leads?group=engaged"],
              ["ETL Sent", counts.etl_sent, "/leads?group=etl-sent"],
            ]
          : []
      }
    />
  );
}
