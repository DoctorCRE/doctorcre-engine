import {
  type LeadTargetRadarSignal,
  type LeadTargetSuggestion,
  leadCallRadarSource,
} from "../../../../shared/leads.ts";
import {
  decodeRecordInsight,
  publicInsightUrl,
  type RecordInsight,
  recordInsightOpenerFact,
  recordInsightRadarHref,
} from "../../../../shared/record-insight.ts";
import type { Child, dom } from "../dom.ts";
import { isRecord } from "../home/record.ts";
import { BUSINESS_TIME_ZONE } from "./business-date.ts";
import {
  type LeadFilters,
  type LeadRecord,
  leadMarket,
  leadTitle,
  normalizedStage,
  stageLabel,
  visibleLeads,
} from "./leads-model.ts";
import { contactEmailHref, contactPhoneLinks } from "./workspace-business-model.ts";

const LIMIT = 10;
type CallTarget = Pick<LeadTargetSuggestion, "lead_id" | "reason_summary"> & {
  reason_kind?: LeadTargetSuggestion["reason_kind"] | undefined;
  radar_signal?: Pick<LeadTargetRadarSignal, "title" | "source_url"> | null;
  insight?: RecordInsight | undefined;
};

type El = ReturnType<typeof dom>["el"];
type CallListEntry<Lead extends LeadRecord> = { lead: Lead; target: CallTarget };

const nullableText = (value: unknown): value is string | null => value === null || typeof value === "string";

function readCallTarget(value: unknown): CallTarget | null {
  if (!isRecord(value)) return null;
  const { lead_id, reason_summary, radar_signal } = value;
  if (typeof lead_id !== "string" || typeof reason_summary !== "string") return null;
  const target: CallTarget = { lead_id, reason_summary };
  if ("insight" in value) target.insight = decodeRecordInsight(value.insight);
  if (value.reason_kind === "territory_radar_signal") target.reason_kind = value.reason_kind;
  if (radar_signal == null) return target;
  if (!isRecord(radar_signal)) return null;
  const { title, source_url } = radar_signal;
  if (typeof title !== "string" || !nullableText(source_url)) return null;
  return { ...target, radar_signal: { title, source_url } };
}

export function projectCallList<Lead extends LeadRecord>(
  suggested: unknown,
  leads: ReadonlyMap<string, Lead>,
  filters: LeadFilters,
  needsAttention?: (lead: Lead) => boolean,
): CallListEntry<Lead>[] {
  if (!Array.isArray(suggested)) return [];
  const ranked = suggested.flatMap((value: unknown) => {
    const target = readCallTarget(value);
    const lead = target ? leads.get(target.lead_id) : undefined;
    return lead && target ? [{ lead, target }] : [];
  });
  const matching = visibleLeads(
    ranked.map(({ lead }) => lead),
    filters,
  );
  const eligible = new Set(matching.filter((lead) => !needsAttention || needsAttention(lead)).map(({ id }) => id));
  return ranked
    .filter(({ lead }) => !lead.do_not_contact && lead.contact_eligible !== false && eligible.delete(lead.id))
    .slice(0, LIMIT);
}

const stageName = (lead: LeadRecord) => stageLabel(String(normalizedStage(lead)));
const specialty = (lead: LeadRecord) => lead.specialty || lead.vertical;

function openerEvidence(target: CallTarget) {
  const reason = `Why now: ${target.reason_summary}`;
  if ("insight" in target) {
    const radarLed = target.reason_kind === "territory_radar_signal";
    const fallback = radarLed ? [] : [reason];
    const insight = decodeRecordInsight(target.insight);
    if (!insight) return fallback;
    if (insight.kind === "local_context" && !radarLed) return fallback;
    const fact = recordInsightOpenerFact(insight);
    if (!fact) return fallback;
    return [
      radarLed ? `Why now: ${fact.headline} · ${fact.event_date}` : reason,
      !radarLed && `Recorded fact: ${fact.headline} · ${fact.event_date}`,
      `Source ID: ${fact.source_id}`,
      `Link reason: ${fact.link_reason}`,
      `Opening question: ${fact.opener_prompt}`,
      fact.source_url && `Territory Radar source: ${fact.source_url}`,
    ];
  }
  const signal = target.radar_signal;
  const radar = signal && [signal.title, leadCallRadarSource(signal.source_url)].filter(Boolean).join(" · ");
  return [reason, radar && `Territory Radar source: ${radar}`];
}

export function callOpenerLaunch({ lead, target }: CallListEntry<LeadRecord>, live: boolean) {
  const label = leadTitle(lead);
  const setting = [
    stageName(lead),
    specialty(lead),
    [lead.city, lead.state].filter(Boolean).join(", ") || leadMarket(lead),
  ]
    .filter(Boolean)
    .join(" · ");
  const names = [...new Set([label, lead.practice_name].filter(Boolean))].join(" · ");
  const question = [
    `Draft a brief call opener and a short first email for ${names} (${setting}).`,
    ...openerEvidence(target),
    "Use the recorded evidence and flag any uncertainty.",
  ]
    .filter(Boolean)
    .join("\n");
  const query = new URLSearchParams({ lead: lead.party_id ?? lead.id });
  if (live) query.set("mode", "live");
  return { href: `/doc-chats?${query}`, label, question, send: true };
}

const actionClass = "v2-btn v2-btn--secondary";

function actionLink(el: El, label: string, href: string, attrs: { target?: string; rel?: string } = {}) {
  const link = el("a", { class: "v2-btn v2-btn--quiet", href, ...attrs }, label);
  link.addEventListener("click", (event) => event.stopPropagation());
  return link;
}

const insightDay = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: BUSINESS_TIME_ZONE,
});
const formatInsightDate = (date: string) =>
  insightDay.format(new Date(date.length === 10 ? `${date}T12:00:00Z` : date));

const insightPlatforms = { facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", x: "X" };
const insightChecks: Record<RecordInsight["kind"], string> = {
  inquiry: "Review the request",
  warm_reply: "Review the reply",
  public_research: "Verify location and timing",
  post_origin: "Review the source",
  local_context: "Verify location and timing",
};

type InsightPost =
  | NonNullable<Extract<RecordInsight, { kind: "inquiry" }>["evidence"]["post"]>
  | Extract<RecordInsight, { kind: "post_origin" }>["evidence"];

function wholePostMetricsText(metrics: NonNullable<InsightPost["whole_post_metrics"]>): string {
  const { reactions, reactions_measured_on, comments, comments_measured_on, measured_on, window_days } = metrics;
  const reactionsDate = formatInsightDate(reactions_measured_on ?? measured_on);
  const commentsDate = formatInsightDate(comments_measured_on ?? measured_on);
  if (reactions !== undefined && comments !== undefined && reactionsDate !== commentsDate) {
    return `Whole post · ${reactions} reactions (measured ${reactionsDate}) · ${comments} comments (measured ${commentsDate}) · ${window_days}-day window`;
  }
  const measuredDate = reactions !== undefined ? reactionsDate : commentsDate;
  return [
    "Whole post",
    reactions === undefined ? "" : `${reactions} reactions`,
    comments === undefined ? "" : `${comments} comments`,
    `Measured ${measuredDate} · ${window_days}-day window`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function postCitations(el: El, post: InsightPost, sourceId: string): Child[] {
  const platform = insightPlatforms[post.platform];
  const distribution = post.distribution === "paid" ? "Paid" : post.distribution === "organic" ? "Organic" : "";
  const channel = [distribution, platform].filter(Boolean).join(" ");
  const items: Child[] = [`${channel} · Published ${formatInsightDate(post.published_on)}`];
  if (post.post_id !== sourceId) items.push(`Post ID · ${post.post_id}`);
  const postUrl = publicInsightUrl(post.source_url);
  if (postUrl) items.push(insightSourceLink(el, "Open post", postUrl));
  if (post.whole_post_metrics) items.push(wholePostMetricsText(post.whole_post_metrics));
  return items;
}

export function recordInsightProofLine(insight: RecordInsight) {
  const date = formatInsightDate(insight.event_date);
  const dateLabel = insight.date_basis === "detected" ? `Detected ${date}` : date;
  const post =
    insight.kind === "inquiry" ? insight.evidence.post : insight.kind === "post_origin" ? insight.evidence : undefined;
  const platform = post && insightPlatforms[post.platform];
  const distribution = post?.distribution === "paid" ? "Paid" : post?.distribution === "organic" ? "Organic" : "";
  const channel = [distribution, platform].filter(Boolean).join(" ");
  return [insight.headline, dateLabel, insight.kind === "inquiry" ? channel : platform].filter(Boolean).join(" · ");
}

export function insightSourceLink(el: El, label: string, href: string) {
  const link = el("a", { href, target: "_blank", rel: "noopener noreferrer" }, label);
  Object.assign(link.style, {
    display: "inline-grid",
    alignContent: "center",
    minBlockSize: "44px",
    minInlineSize: "44px",
    maxInlineSize: "100%",
    overflowWrap: "anywhere",
  });
  return link;
}

function callCitations(el: El, insight: RecordInsight): Child[] {
  const { kind, evidence, source_id } = insight;
  switch (kind) {
    case "inquiry":
      return [`Offer · ${evidence.offer.label}`, ...(evidence.post ? postCitations(el, evidence.post, source_id) : [])];
    case "warm_reply":
      return [
        evidence.last_sent_step === undefined
          ? evidence.sequence_name
          : `${evidence.sequence_name} · Step ${evidence.last_sent_step}`,
      ];
    case "post_origin":
      return postCitations(el, evidence, source_id);
    case "public_research":
    case "local_context": {
      const sourceUrl = publicInsightUrl(evidence.source_url);
      return [
        "radar_item_id" in evidence && evidence.radar_stage.replaceAll("_", " "),
        sourceUrl ? insightSourceLink(el, evidence.source_label, sourceUrl) : evidence.source_label,
        "registry_source_id" in evidence
          ? `Registry source ID · ${evidence.registry_source_id}`
          : `Radar item ID · ${evidence.radar_item_id}`,
        "radar_item_id" in evidence && insightSourceLink(el, "All Signals", recordInsightRadarHref(evidence)),
      ];
    }
  }
}

function callEvidence(el: El, leadId: string, insight: RecordInsight) {
  const summary = el("summary", { "data-call-evidence": `${leadId}:${insight.source_id}` }, "Evidence");
  Object.assign(summary.style, { minBlockSize: "44px", alignContent: "center", cursor: "pointer" });
  return el(
    "details",
    null,
    summary,
    el(
      "ul",
      null,
      [insight.link_reason, `Source ID · ${insight.source_id}`, ...callCitations(el, insight)]
        .filter(Boolean)
        .map((citation) => el("li", null, citation)),
    ),
  );
}

function callReason(el: El, leadId: string, target: CallTarget) {
  const { insight } = target;
  const source = !("insight" in target) && leadCallRadarSource(target.radar_signal?.source_url);
  const proof = insight && recordInsightProofLine(insight);
  const usesProof = proof && target.reason_kind === "territory_radar_signal";
  const reason = el(
    "div",
    { class: "lead-call-reason" },
    el(
      "p",
      null,
      el("b", null, "Why now"),
      " ",
      usesProof ? proof : target.reason_summary,
      source ? [" ", actionLink(el, "Source", source, { target: "_blank", rel: "noopener noreferrer" })] : null,
    ),
    proof && !usesProof ? el("p", null, proof) : null,
    insight ? el("p", null, insight.opener_prompt ?? insightChecks[insight.kind]) : null,
    insight ? callEvidence(el, leadId, insight) : null,
  );
  Object.assign(reason.style, { minInlineSize: "0", overflowWrap: "anywhere" });
  return reason;
}

// A saved route is enough to call; reachability's verified classification only shapes research.
function contactActions(el: El, lead: LeadRecord) {
  const reachability = lead.reachability;
  if (!isRecord(reachability) || !isRecord(reachability.source_inputs)) return [];
  const { cell, email, phone } = reachability.source_inputs;
  if (!nullableText(cell) || !nullableText(phone) || !nullableText(email)) return [];
  const tel = (contactPhoneLinks(cell) ?? contactPhoneLinks(phone))?.tel;
  const mailto = contactEmailHref(email);
  return [tel && actionLink(el, "Call", tel), mailto && actionLink(el, "Email", mailto)];
}

export function renderCallList<Lead extends LeadRecord>(
  el: El,
  entries: readonly CallListEntry<Lead>[],
  {
    selectedId,
    owner,
    draft,
    filtered,
    reset,
    showBoard,
  }: {
    selectedId: string | null;
    owner: (lead: Lead) => Child;
    draft: (entry: CallListEntry<Lead>) => void;
    filtered: boolean;
    reset: () => void;
    showBoard: () => void;
  },
) {
  if (!entries.length) {
    const button = el("button", { type: "button", class: actionClass }, filtered ? "Reset filters" : "Show board");
    button.addEventListener("click", filtered ? reset : showBoard);
    return el(
      "div",
      { class: "filtered-empty" },
      el("p", null, filtered ? "No leads to call match these filters." : "No leads to call today."),
      button,
    );
  }
  return el(
    "ol",
    { class: "lead-list lead-calls", "aria-label": "Ranked call list", role: "list" },
    entries.map((entry, index) => {
      const { lead, target } = entry;
      const opener = el("button", { class: actionClass, type: "button", "data-draft-opener": lead.id }, "Draft opener");
      opener.addEventListener("click", (event) => {
        event.stopPropagation();
        draft(entry);
      });
      const selected = lead.id === selectedId;
      return el(
        "li",
        { class: "lead-call-row", "data-lead-id": lead.id, "data-shortcut-card": "" },
        el("span", { class: "lead-call-rank", "aria-label": `Rank ${index + 1}` }, index + 1),
        el(
          "div",
          { class: "lead-call-lead" },
          el(
            "button",
            {
              class: "v2-btn v2-btn--quiet lead-call-name",
              type: "button",
              "data-open": lead.id,
              "aria-current": selected ? "true" : null,
            },
            leadTitle(lead),
          ),
          el(
            "p",
            { class: "lead-call-meta" },
            [stageName(lead), specialty(lead), leadMarket(lead)].filter(Boolean).join(" · "),
          ),
        ),
        owner(lead),
        callReason(el, lead.id, target),
        el("div", { class: "lead-call-actions" }, contactActions(el, lead), opener),
      );
    }),
  );
}
