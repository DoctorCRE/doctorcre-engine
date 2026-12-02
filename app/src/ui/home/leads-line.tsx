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

export function NewLeadsKpiTile({ enabled }: { enabled: boolean }) {
  const leads = useHomeLeads(enabled);
  const late = leads.data?.followUpsLate ?? 0;
  const newCount = leads.data?.newFromEmail ?? null;
  const subtext = leads.isError
    ? "Lead counts unavailable"
    : late > 0
      ? `${late} ${late === 1 ? "follow-up" : "follow-ups"} late`
      : "Open Leads";
  return (
    <a className="home-kpi-tile" href="/leads">
      <div className="home-kpi-top">
        <span className="home-kpi-label">New Leads</span>
        {late > 0 && <span className="home-kpi-badge warn">{late} late</span>}
      </div>
      <strong className="home-kpi-num" title={newCount === null ? "New Leads unavailable" : undefined}>
        {newCount ?? "—"}
      </strong>
      <span className="home-kpi-sub">{subtext}</span>
    </a>
  );
}
