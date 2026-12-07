import { useQuery } from "@tanstack/react-query";
import * as z from "zod";
import { LEAD_COUNTS_VERSION, type LeadCounts } from "../../../../shared/leads.ts";
import { BoardSnapshot } from "./board-snapshot.tsx";

type Counts = { newFromEmail: number; followUpsLate: number };
const leadCountsSchema = z.object({
  schema_version: z.literal(LEAD_COUNTS_VERSION),
  new_from_email: z.int().nonnegative(),
  follow_ups_late: z.int().nonnegative(),
}) satisfies z.ZodType<LeadCounts>;

// The engine counts the Leads board's New from email and Follow-up late badges.
async function readLeadCounts(signal: AbortSignal): Promise<Counts> {
  const { sessionFetch } = await import(new URL("./private-session.js", import.meta.url).href);
  const response: Response = await sessionFetch("/api/engine/leads/counts", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw Error("Lead counts unavailable");
  const answer: unknown = await response.json();
  const counts = leadCountsSchema.safeParse(answer);
  if (!counts.success) throw Error("Lead counts unavailable");
  return { newFromEmail: counts.data.new_from_email, followUpsLate: counts.data.follow_ups_late };
}

/** The Leads board's two badges as a card that opens Leads. */
export function LeadBoardSnapshot({ enabled }: { enabled: boolean }) {
  const leads = useQuery({
    queryKey: ["home-leads"],
    queryFn: ({ signal }) => readLeadCounts(signal),
    enabled,
  });
  return (
    <BoardSnapshot
      title="Lead Board"
      icon="leads"
      href="/leads"
      status={leads.isError ? "Lead counts unavailable." : leads.data ? null : "Loading leads…"}
      counts={
        leads.data
          ? [
              ["new from email", leads.data.newFromEmail],
              [leads.data.followUpsLate === 1 ? "follow-up late" : "follow-ups late", leads.data.followUpsLate],
            ]
          : []
      }
    />
  );
}
