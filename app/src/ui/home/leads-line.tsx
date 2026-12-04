import { useQuery } from "@tanstack/react-query";
import * as z from "zod";
import { LEAD_COUNTS_VERSION, type LeadCounts } from "../../../../shared/leads.ts";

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

function useHomeLeads(enabled: boolean) {
  return useQuery({
    queryKey: ["home-leads"],
    queryFn: ({ signal }) => readLeadCounts(signal),
    enabled,
    // eslint-disable-next-line no-restricted-syntax -- The Leads counts read once a minute while visible and online.
    refetchInterval: () => (navigator.onLine && document.visibilityState === "visible" ? 60_000 : false),
  });
}

/** New leads beside Home's date: hidden at zero, never a bare dash. */
export function NewLeadsLine({ enabled }: { enabled: boolean }) {
  const leads = useHomeLeads(enabled);
  if (leads.isError) return <span className="home-leads-line">Lead counts unavailable</span>;
  if (!leads.data) return null;
  const { newFromEmail, followUpsLate } = leads.data;
  if (!newFromEmail && !followUpsLate) return null;
  const parts = [
    newFromEmail ? `${newFromEmail} new ${newFromEmail === 1 ? "lead" : "leads"}` : "",
    followUpsLate ? `${followUpsLate} ${followUpsLate === 1 ? "follow-up" : "follow-ups"} late` : "",
  ].filter(Boolean);
  return (
    <a className="home-leads-line" href="/leads">
      {parts.join(" · ")}
    </a>
  );
}
