import { useQuery } from "@tanstack/react-query";
import * as z from "zod";
import { LEAD_COUNTS_VERSION, type LeadCounts } from "../../../../shared/leads.ts";
import { BoardSnapshot } from "./board-snapshot.tsx";

const leadCountsSchema = z.object({
  schema_version: z.literal(LEAD_COUNTS_VERSION),
  new_from_email: z.int().nonnegative(),
  follow_ups_late: z.int().nonnegative(),
  outreach_active: z.int().nonnegative(),
}) satisfies z.ZodType<LeadCounts>;

// The engine counts the Leads board's New from email and Follow-up late badges and its Outreach Active column.
async function readLeadCounts(signal: AbortSignal): Promise<LeadCounts> {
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

/** The Leads board's badges and active outreach as a card that opens Leads. */
export function LeadBoardSnapshot({ enabled }: { enabled: boolean }) {
  const leads = useQuery({
    queryKey: ["home-leads"],
    queryFn: ({ signal }) => readLeadCounts(signal),
    enabled,
  });
  const counts = leads.data;
  return (
    <BoardSnapshot
      title="Lead Board"
      icon="leads"
      href="/leads"
      status={counts ? null : leads.isError ? "Lead counts unavailable." : "Loading leads…"}
      note={counts && leads.isError ? "Counts may be out of date." : null}
      counts={
        counts
          ? [
              ["new from email", counts.new_from_email],
              [counts.follow_ups_late === 1 ? "follow-up late" : "follow-ups late", counts.follow_ups_late, "danger"],
              ["active outreach", counts.outreach_active],
            ]
          : []
      }
    />
  );
}
