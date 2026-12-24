import type { LeadTargetRadarSignal, LeadTargetSuggestion } from "../../../../shared/leads.ts";
import type { Child, dom } from "../dom.ts";
import { isRecord } from "../home/record.ts";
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
  radar_signal?: Pick<LeadTargetRadarSignal, "title" | "source_url"> | null;
};

type El = ReturnType<typeof dom>["el"];
type CallListEntry<Lead extends LeadRecord> = { lead: Lead; target: CallTarget };

const nullableText = (value: unknown): value is string | null => value === null || typeof value === "string";

function readCallTarget(value: unknown): CallTarget | null {
  if (!isRecord(value)) return null;
  const { lead_id, reason_summary, radar_signal } = value;
  if (typeof lead_id !== "string" || typeof reason_summary !== "string") return null;
  if (radar_signal == null) return { lead_id, reason_summary };
  if (!isRecord(radar_signal)) return null;
  const { title, source_url } = radar_signal;
  if (typeof title !== "string" || !nullableText(source_url)) return null;
  return { lead_id, reason_summary, radar_signal: { title, source_url } };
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
const httpsSource = (value: string | null | undefined) => {
  if (!value || !/^https:\/\//i.test(value)) return null;
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.username && !url.password ? url.href : null;
};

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
  const signal = target.radar_signal;
  const radar = signal ? [signal.title, httpsSource(signal.source_url)].filter(Boolean).join(" · ") : null;
  const question = [
    `Draft a brief call opener and a short first email for ${names} (${setting}).`,
    `Why now: ${target.reason_summary}`,
    radar && `Territory Radar source: ${radar}`,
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
      const source = httpsSource(target.radar_signal?.source_url);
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
        el(
          "p",
          { class: "lead-call-reason" },
          el("b", null, "Why now"),
          " ",
          target.reason_summary,
          " ",
          source && actionLink(el, "Source", source, { target: "_blank", rel: "noopener noreferrer" }),
        ),
        el("div", { class: "lead-call-actions" }, contactActions(el, lead), opener),
      );
    }),
  );
}
