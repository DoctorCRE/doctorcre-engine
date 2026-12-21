import { z } from "zod";
import { openDoc } from "../doc-companion.ts";
import type { Child, dom } from "../dom.ts";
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
const callTarget = z.object({
  lead_id: z.string(),
  reason_summary: z.string(),
  radar_signal: z.object({ title: z.string(), source_url: z.string().nullable() }).nullish(),
});
const reachableRoutes = z.object({
  classification: z.literal("reachable"),
  source_inputs: z.object({ cell: z.string().nullable(), phone: z.string().nullable(), email: z.string().nullable() }),
});

type El = ReturnType<typeof dom>["el"];
type CallListEntry<Lead extends LeadRecord> = { lead: Lead; target: z.infer<typeof callTarget> };

export function projectCallList<Lead extends LeadRecord>(
  suggested: unknown,
  leads: ReadonlyMap<string, Lead>,
  filters: LeadFilters,
  needsAttention?: (lead: Lead) => boolean,
): CallListEntry<Lead>[] {
  if (!Array.isArray(suggested)) return [];
  const ranked = suggested.flatMap((value: unknown) => {
    const parsed = callTarget.safeParse(value);
    const lead = parsed.success ? leads.get(parsed.data.lead_id) : undefined;
    return lead && parsed.success ? [{ lead, target: parsed.data }] : [];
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

export function callOpenerQuestion({ lead, target }: CallListEntry<LeadRecord>): string {
  const setting = [
    stageName(lead),
    specialty(lead),
    [lead.city, lead.state].filter(Boolean).join(", ") || leadMarket(lead),
  ]
    .filter(Boolean)
    .join(" · ");
  const names = [...new Set([leadTitle(lead), lead.practice_name].filter(Boolean))].join(" · ");
  const signal = target.radar_signal;
  const radar = signal ? [signal.title, httpsSource(signal.source_url)].filter(Boolean).join(" · ") : null;
  return [
    `Draft a brief call opener and a short first email for ${names} (${setting}).`,
    `Why now: ${target.reason_summary}`,
    radar && `Territory Radar source: ${radar}`,
    "Use the recorded evidence and flag any uncertainty.",
  ]
    .filter(Boolean)
    .join("\n");
}

const actionClass = "v2-btn v2-btn--secondary";

function actionLink(el: El, label: string, href: string, attrs: { target?: string; rel?: string } = {}) {
  const link = el("a", { class: "v2-btn v2-btn--quiet", href, ...attrs }, label);
  link.addEventListener("click", (event) => event.stopPropagation());
  return link;
}

function contactActions(el: El, lead: LeadRecord) {
  const routes = reachableRoutes.safeParse(lead.reachability);
  if (!routes.success) return [];
  const { cell, email, phone } = routes.data.source_inputs;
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
    draft: (entry: CallListEntry<Lead>, trigger: HTMLButtonElement) => void;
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
        draft(entry, opener);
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

export function renderCallOpener(el: El, draft: { question: string; href: string }) {
  const field = el("textarea", { class: "v2-field", rows: 7, "aria-label": "Opener prompt", maxlength: 4000 });
  field.value = draft.question;
  field.addEventListener("input", () => {
    draft.question = field.value;
  });
  const form = el(
    "form",
    { class: "lead-call-opener" },
    field,
    el("button", { class: "v2-btn v2-btn--primary", type: "submit" }, "Open in Ask Doc"),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    openDoc(draft.href, { question: field.value });
  });
  return form;
}
