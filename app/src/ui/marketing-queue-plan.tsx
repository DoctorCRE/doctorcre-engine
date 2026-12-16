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
import type { Api } from "./marketing.tsx";

const planPath = "/api/engine/marketing/queue/plan";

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

const alreadyQueued = "This draft is already queued.";
const queueErrors: Readonly<Record<string, string>> = {
  post_exists: alreadyQueued,
  identifier_found: "This draft contains a private identifier. Revise it in Ask Doc before queuing.",
  brand_firewall: "This draft uses a name or handle that does not belong on this channel. Revise it in Ask Doc.",
  platform_rules: "This draft does not fit this channel’s posting rules. Revise it in Ask Doc.",
  no_plan_slot: "There is no time left for review this week. Choose a later week.",
  not_your_account: "You can queue drafts for your own accounts and company accounts.",
  format_not_offered: "This account does not accept text-only posts.",
  rotation_conflict: "This post exceeds a rotation limit for the account. Choose another draft.",
  plan_source_changed: "A source for this draft has changed. Reopen the weekly plan for fresh drafts.",
  guidance_changed: "The account’s guidance has changed. Reopen the weekly plan for fresh drafts.",
};
const replay = z.object({ replayed: z.literal(true) });

type PlanProps = { week: string; save: Api["save"]; onQueued: () => void };

function PlanDraft({ draft, week, save, onQueued }: PlanProps & { draft: MarketingPlan["drafts"][number] }) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const label = formatNames[draft.format];
  const { audience, angle, format, social_account_id, body, sources } = draft;
  async function queue() {
    setSaving(true);
    setMessage("");
    const result = await save(planPath, { week, draft: { audience, angle, format, social_account_id, body, sources } });
    setSaving(false);
    if (result.ok) {
      setMessage(replay.safeParse(result.data, { jitless: true }).success ? alreadyQueued : "Queued for approval");
      onQueued();
    } else {
      setMessage(queueErrors[result.error] ?? "The draft could not be queued. Try again.");
      if (result.error === "post_exists") onQueued();
    }
  }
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
      <div className="v2-decision-actions">
        {format === "post" && social_account_id !== null && (
          <button className="v2-btn v2-btn--primary" type="button" disabled={saving} onClick={() => void queue()}>
            {saving ? "Queuing…" : "Queue this"}
          </button>
        )}
        <button
          className="v2-btn v2-btn--secondary"
          type="button"
          onClick={() => {
            const citations = sources.map(({ title, url }) => `${title} – ${url}`).join("\n");
            openDoc("/doc-chats", {
              label,
              question: `Help refine this ${label.toLowerCase()} for ${audience.toLowerCase()} in ${draft.voice}'s voice. Keep it as a draft for review. Use the cited public evidence.\n\n${body}\n\nSources\n${citations}`,
            });
          }}
        >
          Revise in Ask Doc
        </button>
      </div>
      {message && <p role="status">{message}</p>}
    </article>
  );
}

type PlanRead = { state: "loading" | "failed" } | { state: "ready"; plan: MarketingPlan };

function DraftPlan({ week, save, onQueued }: PlanProps) {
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
    fetchRead(`${planPath}?${query}`, { signal: controller.signal })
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
            <PlanDraft key={draft.audience} draft={draft} week={read.plan.week_start} save={save} onQueued={onQueued} />
          ))}
          {read.plan.deferred_client_stories > 0 && <p>{read.plan.deferred_client_stories} client stories deferred.</p>}
        </>
      )}
    </>
  );
}

export function WeeklyContentPlan({ week, save, onQueued }: PlanProps) {
  const [open, setOpen] = useState(false);
  return (
    <details className="marketing-plan" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Weekly content plan</summary>
      {open && <DraftPlan key={week} week={week} save={save} onQueued={onQueued} />}
    </details>
  );
}
