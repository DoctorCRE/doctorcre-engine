import { useEffect, useState } from "react";
import { z } from "zod";
import {
  MARKETING_DRAFT_FORMATS,
  MARKETING_DRAFT_VOICES,
  MARKETING_RECIPIENT_SCOPES,
  type MarketingPlan,
} from "../../../shared/marketing-plan-wire.ts";
import { fetchRead } from "../../js/live-client.js";
import { openDoc } from "./doc-companion.ts";

const marketingPlan = z.object({
  week_start: z.string(),
  company_voice_available: z.boolean(),
  deferred_client_stories: z.int().nonnegative(),
  drafts: z.array(
    z.object({
      audience: z.string(),
      angle: z.string(),
      format: z.enum(MARKETING_DRAFT_FORMATS),
      voice: z.enum(MARKETING_DRAFT_VOICES),
      approval_mode: z.literal("explicit_required"),
      recipient_scope: z.enum(MARKETING_RECIPIENT_SCOPES),
      social_account_id: z.uuid().nullable(),
      claim: z.string(),
      offer: z.object({ label: z.string(), copy: z.string() }),
      body: z.string(),
      sources: z.array(z.object({ title: z.string(), url: z.url({ protocol: /^https?$/ }) })),
    }),
  ),
}) satisfies z.ZodType<MarketingPlan>;

const formatNames = {
  post: "Social post",
  speaking_outreach: "Speaking outreach",
  reader_brief: "Brief for opted-in readers",
};

function PlanDraft({ draft }: { draft: MarketingPlan["drafts"][number] }) {
  const label = formatNames[draft.format];
  return (
    <article>
      <h3>{draft.audience}</h3>
      <p>
        {label} · {draft.voice} · Needs approval
      </p>
      <h4>{draft.angle}</h4>
      <p style={{ whiteSpace: "pre-line" }}>{draft.body}</p>
      <p>Offer · {draft.offer.label}</p>
      <ul aria-label="Sources">
        {draft.sources.map(({ title, url }) => (
          <li key={url}>
            <a href={url} target="_blank" rel="noreferrer">
              {title}
            </a>
          </li>
        ))}
      </ul>
      <button
        className="v2-btn v2-btn--secondary"
        type="button"
        onClick={() => {
          const sources = draft.sources.map(({ title, url }) => `${title} – ${url}`).join("\n");
          openDoc("/doc-chats", {
            label,
            question: `Help refine this ${label.toLowerCase()} for ${draft.audience.toLowerCase()} in ${draft.voice}'s voice. Keep it as a draft for review. Use the cited public evidence.\n\n${draft.body}\n\nSources\n${sources}`,
          });
        }}
      >
        Revise in Ask Doc
      </button>
    </article>
  );
}

type PlanRead = { state: "loading" | "failed" } | { state: "ready"; plan: MarketingPlan };

function DraftPlan({ week }: { week: string }) {
  const [request, setRequest] = useState({ company: false });
  const [companyAvailable, setCompanyAvailable] = useState(false);
  const [read, setRead] = useState<PlanRead>({ state: "loading" });
  const reload = (company = request.company) => {
    setRead({ state: "loading" });
    setRequest({ company });
  };

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ week, ...(request.company && { voice: "company" }) });
    fetchRead(`/api/engine/marketing/queue/plan?${query}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Weekly plan unavailable");
        return marketingPlan.parse(await response.json(), { jitless: true });
      })
      .then((plan) => {
        if (controller.signal.aborted) return;
        setCompanyAvailable(plan.company_voice_available);
        setRead({ state: "ready", plan });
      })
      .catch(() => {
        if (!controller.signal.aborted) setRead({ state: "failed" });
      });
    return () => controller.abort();
  }, [week, request]);

  return (
    <>
      {companyAvailable && (
        <label>
          Voice{" "}
          <select
            value={request.company ? "company" : "partner"}
            onChange={(event) => reload(event.target.value === "company")}
          >
            <option value="partner">My voice</option>
            <option value="company">Company voice</option>
          </select>
        </label>
      )}
      {read.state === "loading" && <p role="status">Preparing weekly drafts…</p>}
      {read.state === "failed" && (
        <p role="status">
          Weekly drafts are unavailable.{" "}
          <button className="v2-btn v2-btn--secondary" type="button" onClick={() => reload()}>
            Try again
          </button>
        </p>
      )}
      {read.state === "ready" && (
        <>
          {read.plan.drafts.length === 0 && <p>No fresh, approved evidence for this week.</p>}
          {read.plan.drafts.map((draft) => (
            <PlanDraft key={draft.audience} draft={draft} />
          ))}
          {read.plan.deferred_client_stories > 0 && <p>{read.plan.deferred_client_stories} client stories deferred.</p>}
        </>
      )}
    </>
  );
}

export function WeeklyContentPlan({ week }: { week: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="marketing-plan" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Weekly content plan</summary>
      {open && <DraftPlan key={week} week={week} />}
    </details>
  );
}
