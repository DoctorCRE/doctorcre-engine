import { z } from "zod";
import {
  type BrokerClaimReview,
  type BrokerEvidence,
  type BrokerPricing,
  type BrokerQuestion,
  type BrokerRequestGroup,
  type BrokerRequests,
  brokerInquiry,
  brokerQuestionLabels,
  brokerQuestions,
  quotePricing,
} from "../../../shared/broker-requests.ts";
import { disclosureChevron } from "./deal-path.ts";
import { dom } from "./dom.ts";

const questionSchema = z.enum(brokerQuestions);
const pricingSchema = z.enum(["missing", "unpriced", "quoted"]);
const id = z.guid();
const contactSchema = z.union([
  z.object({
    kind: z.enum(["listing_agent", "landlord_rep", "market_contact"]),
    id,
    name: z.string(),
    email: z.string().nullable(),
  }),
  z.object({ kind: z.enum(["missing", "ambiguous"]) }),
]);
const requestSchema: z.ZodType<BrokerRequests> = z.object({
  groups: z.array(
    z.object({
      property: z.object({ id, address: z.string() }),
      contact: contactSchema,
      open_questions: z.array(questionSchema),
      pricing: pricingSchema,
      draft: z.object({ to: z.string().nullable(), subject: z.string(), body: z.string() }).nullable(),
    }),
  ),
});
const claimSchema = z.object({
  quote: z.string(),
  source: z.object({ kind: z.enum(["reply", "document", "suite", "offer"]), id }),
});
const reviewSchema: z.ZodType<BrokerClaimReview> = z.object({
  state: z.enum(["new", "matches", "disputed"]),
  recorded: claimSchema.nullable(),
  incoming: claimSchema,
  pricing: pricingSchema.nullable(),
});

export type BrokerRequestSource = Omit<BrokerEvidence, "quote"> & { name: string };
const sourceKey = ({ kind, id }: BrokerRequestSource) => `${kind}:${id}`;
const roleLabels = {
  listing_agent: "Listing agent",
  landlord_rep: "Landlord’s representative",
  market_contact: "Market contact",
};

type Ports = { path: string; deal: string; sources: BrokerRequestSource[]; document: Document };
const request = async (path: string, init?: RequestInit) => {
  const { fetchRead }: { fetchRead: typeof fetch } = await import(new URL("./current-read.mjs", import.meta.url).href);
  return fetchRead(path, init);
};

export function brokerRequestsPanel(document: Document, deal: string, sources: BrokerRequestSource[]) {
  const { el } = dom(document);
  const path = `/api/engine/broker-requests/${encodeURIComponent(deal)}`;
  const content = el("div", null);
  const panel = el(
    "details",
    { class: "activity-broker-requests" },
    el("summary", null, disclosureChevron(document), "Broker requests"),
    content,
  );
  const status = el("p", { role: "status" });
  const retry = el("button", { type: "button", class: "btn" }, "Retry");
  async function load() {
    status.textContent = "Loading broker requests…";
    content.replaceChildren(status);
    try {
      const response = await request(path);
      if (!response.ok) throw new Error("Broker requests unavailable");
      const { groups } = requestSchema.parse(await response.json());
      content.replaceChildren(
        ...(groups.length
          ? groups.map((group) => propertyRequest({ document, path, deal, sources }, group))
          : [el("p", null, "No properties linked to this deal.")]),
      );
    } catch {
      status.textContent = "Broker requests could not load.";
      content.append(retry);
    }
  }
  retry.addEventListener("click", () => void load());
  panel.addEventListener("toggle", () => {
    if (panel.open && !content.hasChildNodes()) void load();
  });
  return panel;
}

function propertyRequest(ports: Ports, group: BrokerRequestGroup) {
  const { el } = dom(ports.document);
  const { property, contact } = group;
  const contactLine =
    "id" in contact
      ? `${roleLabels[contact.kind]} · ${contact.name}${contact.email ? ` · ${contact.email}` : ""}`
      : contact.kind === "ambiguous"
        ? "Multiple contacts on file. Confirm who covers this property."
        : "No contact identified for this property.";
  const open = new Set(group.open_questions);
  const progress = el("div", null);
  const card = el(
    "section",
    { "aria-label": property.address },
    el("h3", null, property.address),
    el("p", null, contactLine),
    progress,
  );
  let pricing = group.pricing;
  let draft = group.draft;
  function renderProgress() {
    const questions = [...open];
    progress.replaceChildren(
      el("p", null, pricing === "quoted" ? "Rate basis recorded" : "Unpriced"),
      questions.length
        ? el(
            "ul",
            { "aria-label": "Unanswered questions" },
            questions.map((key) => el("li", null, brokerQuestionLabels[key])),
          )
        : el("p", null, "All questions answered for this review."),
      ...(draft ? [copyable(ports.document, draft)] : []),
    );
  }
  renderProgress();
  if (ports.sources.length)
    card.append(
      answerForm(ports, property.id, (question, answerPricing) => {
        if (answerPricing) pricing = answerPricing;
        if (answerPricing === "unpriced") open.add(question);
        else open.delete(question);
        draft = "id" in contact ? brokerInquiry(property.address, contact.email, [...open]) : null;
        renderProgress();
      }),
    );
  return card;
}

function copyable(document: Document, draft: NonNullable<BrokerRequestGroup["draft"]>) {
  const { el } = dom(document);
  const text = `${draft.to ? `To: ${draft.to}\n` : ""}Subject: ${draft.subject}\n\n${draft.body}`;
  const value = el("textarea", { "aria-label": "Inquiry draft", rows: 6, readonly: "" }, text);
  const button = el("button", { type: "button", class: "btn" }, "Copy draft");
  const status = el("span", { role: "status" });
  button.addEventListener("click", async () => {
    try {
      await document.defaultView?.navigator.clipboard.writeText(text);
      status.textContent = "Draft copied.";
    } catch {
      value.focus();
      value.select();
      status.textContent = "Draft selected. Copy it manually.";
    }
  });
  return el("div", null, value, el("p", null, button, " ", status));
}

function answerForm(
  { document, path, deal, sources }: Ports,
  property: string,
  accept: (question: BrokerQuestion, pricing: BrokerPricing | null) => void,
) {
  const { el } = dom(document);
  const question = el(
    "select",
    null,
    brokerQuestions.map((key) => el("option", { value: key }, brokerQuestionLabels[key])),
  );
  const sourceSelect = (prompt: string) =>
    el(
      "select",
      null,
      el("option", { value: "" }, prompt),
      sources.map((source) =>
        el("option", { value: sourceKey(source) }, `${source.kind === "reply" ? "Reply" : "File"} · ${source.name}`),
      ),
    );
  const incomingSource = sourceSelect("Choose a reply or file");
  const earlierSource = sourceSelect("Choose a reply or file");
  const quote = el("textarea", { required: "", maxlength: 2000, rows: 2 });
  const earlierQuote = el("textarea", { maxlength: 2000, rows: 2 });
  const button = el("button", { type: "submit", class: "btn" }, "Compare answer");
  const status = el("p", { role: "status" });
  const result = el("div", null);
  const field = (label: string, control: HTMLElement) => el("p", null, el("label", null, `${label} `, control));
  const sourceFor = (select: HTMLSelectElement) => sources.find((item) => sourceKey(item) === select.value);
  function sourceField(label: string, select: HTMLSelectElement) {
    const row = field(label, select);
    const link = el("a", { target: "_blank", rel: "noopener", hidden: "" }, "Open source");
    row.append(" ", link);
    select.addEventListener("change", () => {
      const source = sourceFor(select);
      link.hidden = !source;
      if (!source) return;
      const params = new URLSearchParams({ deal, tab: source.kind === "reply" ? "activity" : "documents" });
      params.set(source.kind === "reply" ? "email" : "document", source.id);
      link.href = `/deals?${params}`;
    });
    return row;
  }
  incomingSource.required = true;
  const form = el(
    "form",
    null,
    field("Question", question),
    sourceField("Incoming source", incomingSource),
    field("Quoted answer", quote),
    el(
      "details",
      null,
      el("summary", null, disclosureChevron(document), "Compare with an earlier source"),
      sourceField("Earlier source", earlierSource),
      field("Earlier quoted answer", earlierQuote),
    ),
    button,
    status,
    result,
  );
  const accepted = new Map<BrokerQuestion, BrokerEvidence>();
  const cited = (select: HTMLSelectElement, value: string): BrokerEvidence | undefined => {
    const source = sourceFor(select);
    return source && value.trim() ? { kind: source.kind, id: source.id, quote: value.trim() } : undefined;
  };
  form.addEventListener("input", () => {
    result.replaceChildren();
    status.textContent = "";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const field = questionSchema.parse(question.value);
    const incoming = cited(incomingSource, quote.value);
    const suppliedEarlier = cited(earlierSource, earlierQuote.value);
    const earlier = suppliedEarlier ?? accepted.get(field);
    result.replaceChildren();
    if (!incoming || ((earlierSource.value || earlierQuote.value.trim()) && !suppliedEarlier)) {
      status.textContent = "Choose a source and enter its exact wording for each answer.";
      return;
    }
    const controls = [button, question, incomingSource, earlierSource, quote, earlierQuote];
    for (const control of controls) control.disabled = true;
    status.textContent = "Comparing answers…";
    try {
      const response = await request(`${path}/compare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ property_id: property, question: field, incoming, earlier }),
      });
      if (response.status === 422) {
        status.textContent = "The quoted wording is unavailable in the selected source.";
        return;
      }
      if (!response.ok) throw new Error("Comparison unavailable");
      const review = reviewSchema.parse(await response.json());
      status.textContent = "";
      showReview(document, result, status, review, (choice) => {
        const claim = choice === "incoming" ? review.incoming : review.recorded;
        if (!claim) return;
        const { kind, id } = claim.source;
        if (kind === "reply" || kind === "document") accepted.set(field, { kind, id, quote: claim.quote });
        else accepted.delete(field);
        accept(field, field === "rate" ? quotePricing(claim.quote) : null);
      });
    } catch {
      status.textContent = "The comparison could not load.";
    } finally {
      for (const control of controls) control.disabled = false;
    }
  });
  return el("details", null, el("summary", null, disclosureChevron(document), "Compare an answer"), form);
}

function showReview(
  document: Document,
  target: HTMLElement,
  status: HTMLElement,
  review: BrokerClaimReview,
  accept: (choice: "incoming" | "recorded") => void,
) {
  const { el } = dom(document);
  target.append(
    el(
      "p",
      null,
      review.state === "disputed"
        ? "Disputed change"
        : review.state === "matches"
          ? "Matches the earlier answer"
          : "New answer",
    ),
    ...(review.recorded ? [el("p", null, "Earlier answer · ", review.recorded.quote)] : []),
    el("p", null, "Incoming answer · ", review.incoming.quote),
  );
  if (review.pricing === "unpriced") target.append(el("p", null, "Unpriced. Confirm how the amount is quoted."));
  const use = el("button", { type: "button", class: "btn" }, "Use incoming in review");
  const keep = el("button", { type: "button", class: "btn" }, "Keep earlier answer");
  use.addEventListener("click", () => {
    accept("incoming");
    status.textContent = "Incoming answer selected for this review.";
    choices.remove();
  });
  keep.addEventListener("click", () => {
    accept("recorded");
    status.textContent = "Earlier answer kept for this review.";
    choices.remove();
  });
  const choices = el("p", null, use, " ", review.state === "disputed" ? keep : null);
  target.append(choices);
}
