import type { LeadPhone } from "../../../../shared/leads.ts";
import { decodeRecordInsight, publicInsightUrl, type RecordInsight } from "../../../../shared/record-insight.ts";
import { type Child, dom } from "../dom.ts";
import type { leadAttention, mountLeadGuidance } from "../lead-guidance.tsx";
import { type parseOpportunityTiming, renderTiming } from "../lead-opportunity-timing.ts";
import type { mountLeadResearch } from "../lead-research.tsx";
import { emailActivity, isEmailActivity, recentDay } from "../plain-activity.ts";
import { linkedRecordNodes } from "../record-links.ts";
import { filedSendOutcome } from "../send-outcome.ts";
import type { mountSinceLastVisit } from "../since-last-visit.tsx";
import { mountPartyStep, repeatMark } from "../step-repeat.ts";
import { dealsSaveToEngine } from "./boot-mode.ts";
import { BUSINESS_TIME_ZONE, businessDay } from "./business-date.ts";
import { shortDay, toDay } from "./calendar-model.ts";
import { stepOriginLabel } from "./email-source-line.ts";
import {
  type BoardLead,
  claimButton,
  type FocusIdentity,
  focusIdentity,
  ownerName,
  readOnlyMessage,
} from "./leads-board-views.ts";
import {
  automaticMove,
  FILTER_STAGES,
  type LeadCorrespondenceEntry,
  type LeadStageMove,
  leadMarket,
  leadTitle,
  normalizedStage,
  stageLabel,
  undoReview,
} from "./leads-model.ts";
import { privateSession, sessionFetch } from "./private-session.ts";
import { createSharedNote, type SharedNote, sharedNoteForm, sharedNotesOn } from "./shared-notes.ts";
import { formatCalendarDate, phoneLabel, withoutRecordCodes } from "./visual-system.ts";
import { contactPhoneLinks } from "./workspace-business-model.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type El = ReturnType<typeof dom>["el"];

const insightDay = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: BUSINESS_TIME_ZONE,
});
const formatInsightDate = (date: string) =>
  insightDay.format(new Date(date.length === 10 ? `${date}T12:00:00Z` : date));

const insightPlatforms = { facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", x: "X" };
const insightChecks = {
  inquiry: "Review the request",
  warm_reply: "Review the reply",
  public_research: "Verify location and timing",
  post_origin: "Review the source",
  local_context: "Verify location and timing",
};

const recordInsightStyles = {
  section: { minInlineSize: "0", overflowWrap: "anywhere" },
  summary: { minBlockSize: "44px", alignContent: "center", cursor: "pointer" },
  link: { maxInlineSize: "100%" },
};

type Citation = { text: string; href?: string };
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

function postCitation(post: InsightPost, sourceId: string, channel: string): Citation[] {
  const citation: Citation[] = [{ text: `${channel} · Published ${formatInsightDate(post.published_on)}` }];
  if (post.post_id !== sourceId) citation.push({ text: `Post ID · ${post.post_id}` });
  const postUrl = publicInsightUrl(post.source_url);
  if (postUrl) citation.push({ text: "Open post", href: postUrl });
  if (post.whole_post_metrics) {
    citation.push({ text: wholePostMetricsText(post.whole_post_metrics) });
  }
  return citation;
}

function recordInsightView(insight: RecordInsight) {
  const { kind, evidence, source_id } = insight;
  const post = kind === "inquiry" ? evidence.post : kind === "post_origin" ? evidence : undefined;
  const platform = post && insightPlatforms[post.platform];
  const distribution = post?.distribution === "paid" ? "Paid" : post?.distribution === "organic" ? "Organic" : "";
  const channel = [distribution, platform].filter(Boolean).join(" ");
  const headline = [insight.headline, formatInsightDate(insight.event_date), kind === "inquiry" ? channel : platform]
    .filter(Boolean)
    .join(" · ");
  const context = insight.opener_prompt ?? insightChecks[kind];
  const citation: Citation[] = [{ text: insight.link_reason }, { text: `Source ID · ${source_id}` }];

  if (kind === "inquiry") citation.push({ text: `Offer · ${evidence.offer.label}` });
  if (post) citation.push(...postCitation(post, source_id, channel));
  if (kind === "warm_reply") {
    const { sequence_name, last_sent_step } = evidence;
    citation.push({ text: last_sent_step === undefined ? sequence_name : `${sequence_name} · Step ${last_sent_step}` });
  }
  if (kind === "public_research" || kind === "local_context") {
    const sourceUrl = publicInsightUrl(evidence.source_url);
    citation.push(sourceUrl ? { text: evidence.source_label, href: sourceUrl } : { text: evidence.source_label });
    citation.push({
      text:
        "registry_source_id" in evidence
          ? `Registry source ID · ${evidence.registry_source_id}`
          : `Radar item ID · ${evidence.radar_item_id}`,
    });
  }
  return { headline, context, citation };
}

function leadInsight(el: El, value: unknown) {
  const insight = decodeRecordInsight(value);
  if (!insight) return null;
  const { headline, context, citation } = recordInsightView(insight);
  const summary = el("summary", null, "Evidence");
  Object.assign(summary.style, recordInsightStyles.summary);
  const section = el(
    "section",
    { class: "detail-panel", "data-record-insight": "" },
    el("p", null, headline),
    el("p", null, context),
    el(
      "details",
      { "data-entry-key": `record-insight:${insight.source_id}` },
      summary,
      el(
        "ul",
        null,
        citation.map(({ text, href }) => {
          if (!href) return el("li", null, text);
          const link = el("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);
          Object.assign(link.style, recordInsightStyles.link);
          return el("li", null, link);
        }),
      ),
    ),
  );
  Object.assign(section.style, recordInsightStyles.section);
  return section;
}

export type HistoryKind = "correspondence" | "stage_history";
type HistoryPage = { total?: number; has_more?: boolean; next_cursor?: unknown };
export type CorrespondenceEntry = LeadCorrespondenceEntry & {
  id: string;
  occurred_at: string;
  summary?: string | null;
  detail?: string | null;
  send_outcome?: unknown;
};
type StageHistoryEntry = {
  event_id: string;
  occurred_at: string;
  prior_stage?: string | null;
  stage?: string | null;
  reason?: string | null;
};
export type StageMoveFacts = LeadStageMove & {
  reason?: string | null;
  evidence_date?: string | null;
  occurred_at?: string | null;
  idempotency_key?: string | null;
};
type LeadResearch = Parameters<typeof mountLeadResearch>[1];
export type ResearchAttention = NonNullable<NonNullable<Parameters<typeof mountLeadResearch>[4]>["attention"]>;
type FocusedStep = {
  id?: string;
  party_id?: string;
  what?: string;
  status?: string;
  repeat_cadence?: unknown;
  set_by?: string | null;
  set_at?: string | null;
  set_from?: string | null;
};
type NoteEntry = { id?: string; summary?: unknown; occurred_at?: string; author_name?: string };
export type DetailIntent = {
  historyTails: Partial<Record<HistoryKind, unknown>>;
  actor: string | null;
  id: string;
  scroll: number;
  expanded: (string | undefined)[];
};

export type DetailLead = BoardLead & {
  last_stage_move?: StageMoveFacts | null | undefined;
  new_from_email?: boolean | null;
  new_inquiry?: unknown;
  inquiry?: unknown;
  next_action_date?: unknown;
  possible_clients?: { client_id: string; name: string }[];
  opportunity_timing?: ReturnType<typeof parseOpportunityTiming>;
  insight?: unknown;
  phone?: string | null;
  phones?: readonly LeadPhone[] | null | undefined;
  email?: string | null;
  notes?: string | null;
  plans?: string | null;
  est_lease_event?: string | null;
  owner_label?: string | null;
  correspondence: CorrespondenceEntry[];
  stage_history: StageHistoryEntry[];
  correspondence_page?: HistoryPage | undefined;
  stage_history_page?: HistoryPage | undefined;
  note_entries?: unknown;
  research?: LeadResearch;
  source_email?: { summary?: string | null; detail?: string | null; occurred_at?: string } | null;
  focused_step?: FocusedStep | null;
  doc_results?: unknown;
  record_links?: unknown;
};

export type LeadAttentionReason = ReturnType<typeof leadAttention>["reason"];

type LeadsDetailViewState<Detail extends DetailLead> = {
  readonly actor: string | null;
  readonly detail: Detail | null;
  readonly detailId: string | null;
  readonly historyRequest: { readonly kind: HistoryKind } | null;
  readonly historyError: { readonly kind: HistoryKind } | null;
};

export type LeadsDetailViewPorts<Detail extends DetailLead> = {
  readonly doc: Document;
  readonly state: LeadsDetailViewState<Detail>;
  readonly getDetailMode: () => string | null;
  readonly getLinkedLeadId: () => string | null;
  readonly activityId: string | null;
  readonly attentionFor: (lead: Detail, today: string) => { readonly reason: LeadAttentionReason };
  readonly reachOutButton: (lead: Detail) => Child;
  readonly inquiryDetail: (lead: Detail) => Child;
  readonly restoreFocus: (identity: FocusIdentity | null) => void;
  readonly locationFactory: (container: HTMLElement, lead: Detail) => Promise<unknown>;
  readonly mountGuidance: typeof mountLeadGuidance;
  readonly mountResearch: typeof mountLeadResearch;
  readonly loadSinceLastVisit: () => Promise<{ mountSinceLastVisit: typeof mountSinceLastVisit }>;
  readonly readDetail: (id: string, options: { open: boolean }) => unknown;
  readonly loadHistory: (kind: string | undefined) => void;
  readonly openReview: (id: string, target: string) => unknown;
  readonly activateProspect: (lead: Detail, reason: string) => unknown;
  readonly paintCommandFeedback: () => void;
  readonly reportLeadFailure: (operation: string, caught: unknown) => void;
  readonly mountStep?: typeof mountPartyStep;
  readonly createNote?: typeof createSharedNote;
  readonly isReadOnly?: () => boolean;
  readonly visitRequest?: typeof sessionFetch;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function phoneDedupKey(raw: string): string {
  const trimmed = raw.trim();
  const extMatch = /(?:extension|ext\.?|x|#)\s*(\d+)\s*$/i.exec(trimmed);
  const base = (extMatch ? trimmed.slice(0, extMatch.index) : trimmed).trim();
  const digits = base.replace(/\D/g, "");
  if (digits.length < 7) return trimmed.toLowerCase();
  const normalized = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  return extMatch?.[1] ? `${normalized};ext=${extMatch[1]}` : normalized;
}

function leadPhoneLabel(kind: string, repeated: boolean, hasPrior: boolean): string {
  if (kind === "mobile") return repeated ? "Mobile (alt)" : "Mobile";
  if (kind === "home") return repeated ? "Home (alt)" : "Home";
  if (kind === "work") return repeated ? "Work (alt)" : hasPrior ? "Work" : "Phone";
  if (!kind || kind === "other") return hasPrior ? "Other phone" : "Phone";
  const titled = kind.replaceAll("_", " ").replace(/^./, (char) => char.toUpperCase());
  return repeated ? `${titled} (alt)` : titled;
}

function leadPhoneFields(el: El, detail: Pick<DetailLead, "phone" | "phones">): [string, Child][] {
  const entries: { number: string; label: string }[] = [];
  const seen = new Set<string>();
  const add = (number: unknown, label: unknown) => {
    if (typeof number !== "string") return;
    const trimmed = number.trim();
    if (!trimmed) return;
    const key = phoneDedupKey(trimmed);
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ number: trimmed, label: typeof label === "string" ? label.trim().toLowerCase() : "" });
  };
  if (Array.isArray(detail.phones)) {
    for (const phone of detail.phones) if (isRecord(phone)) add(phone.number, phone.label);
  }
  add(detail.phone, "");
  const usedLabels = new Set<string>();
  const rows: [string, Child][] = [];
  for (const entry of entries) {
    const kind = entry.label;
    const repeated = usedLabels.has(kind);
    if (kind) usedLabels.add(kind);
    const display = phoneLabel(entry.number);
    const tel = contactPhoneLinks(entry.number)?.tel;
    rows.push([leadPhoneLabel(kind, repeated, rows.length > 0), tel ? el("a", { href: tel }, display) : display]);
  }
  return rows;
}

const yearIfNeeded = (date: Date) =>
  businessDay(date).slice(0, 4) !== businessDay().slice(0, 4) ? "numeric" : undefined;

export const shortDate = (value: unknown, calendarDate = false) => {
  const day =
    (calendarDate && toDay(value)) ||
    (Number.isFinite(Date.parse(String(value))) && businessDay(new Date(String(value))));
  return day ? shortDay(day, businessDay()) : "Date pending";
};

export const stamp = (value: unknown) =>
  Number.isFinite(Date.parse(String(value)))
    ? new Date(String(value)).toLocaleString("en-US", {
        timeZone: BUSINESS_TIME_ZONE,
        month: "short",
        day: "numeric",
        year: yearIfNeeded(new Date(String(value))),
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      })
    : "—";

export const summary = (value: unknown) =>
  String(value || "")
    .split(/\n\s*\n/)[0]
    ?.slice(0, 230);

// Opportunity and qualified leads hand off to the Prospects lane's Add deal, the same conversion it runs.
const turnIntoDealLink = (el: El, lead: Pick<DetailLead, "stage" | "do_not_contact" | "party_id">) =>
  ["opportunity", "qualified"].includes(String(normalizedStage(lead))) && UUID.test(lead.party_id ?? "")
    ? el(
        "a",
        {
          class: "v2-btn v2-btn--secondary",
          href: `/deals?${new URLSearchParams({ prospect: String(lead.party_id), convert: "1" })}`,
        },
        "Convert to deal",
      )
    : "";

export function createLeadsDetailViews<Detail extends DetailLead>(ports: LeadsDetailViewPorts<Detail>) {
  const {
    doc,
    state,
    getDetailMode,
    getLinkedLeadId,
    activityId,
    attentionFor,
    reachOutButton,
    inquiryDetail,
    restoreFocus,
    locationFactory,
    mountGuidance,
    mountResearch,
    loadSinceLastVisit,
    readDetail,
    loadHistory,
    openReview,
    activateProspect,
    paintCommandFeedback,
    reportLeadFailure,
    mountStep = mountPartyStep,
    createNote = createSharedNote,
    isReadOnly = () => Boolean(privateSession()?.readOnly),
    visitRequest = sessionFetch,
  } = ports;
  const { el, fragment } = dom(doc);
  const win = doc.defaultView || globalThis.window;
  const $ = (id: string) => doc.getElementById(id);

  function node(id: string): HTMLElement {
    const found = doc.getElementById(id);
    if (!found) throw new Error(`Missing lead workspace element #${id}`);
    return found;
  }

  function nodeAs<E extends HTMLElement>(id: string, type: { new (): E; prototype: E }): E {
    const found = node(id);
    if (!(found instanceof type)) throw new Error(`Unexpected lead workspace element #${id}`);
    return found;
  }

  const dialogNode = (id: string) => nodeAs(id, win.HTMLDialogElement);
  const selectNode = (id: string) => nodeAs(id, win.HTMLSelectElement);

  // The pane band and actions stay put; only the body scrolls.
  const paneBody = () => {
    const body = node("leadDetail").querySelector<HTMLElement>(".v2-pane-body");
    if (!body) throw new Error("Missing lead pane body");
    return body;
  };

  function activationNode() {
    const form = $("activateProspect");
    return form instanceof win.HTMLFormElement ? form : null;
  }

  function activationReason(form: HTMLFormElement) {
    const reason = form.querySelector<HTMLInputElement>('[name="reason"]');
    if (!reason) throw new Error("Missing activation reason");
    return reason;
  }

  let researchView: ReturnType<typeof mountLeadResearch> | null = null;
  let researchSubject: string | null = null;
  let researchKind = "";
  let researchAttention: ResearchAttention = "";
  let guidance: ReturnType<typeof mountLeadGuidance> | null = null;

  function clearResearch() {
    researchView?.dispose();
    researchView = null;
    researchSubject = null;
    researchKind = "";
    researchAttention = "";
  }

  function clearGuidance() {
    guidance?.dispose();
    guidance = null;
    clearResearch();
  }

  const hasResearchView = () => Boolean(researchView);

  function historySummary(detail: Detail, kind: HistoryKind): Child {
    const page = detail[`${kind}_page`];
    if (!page) return el("p", null, "History counts unavailable");
    const count = detail[kind].length;
    const entries = kind === "correspondence" ? "captured entries" : "stage changes";
    const counts = el(
      "p",
      null,
      "Showing ",
      count,
      " of ",
      page.total,
      " ",
      entries,
      page.has_more ? ". Newest entries first." : ".",
    );
    if (!page.has_more) return counts;
    const unavailable =
      state.historyError?.kind === kind ? el("p", { role: "status" }, "Older entries unavailable. Try again.") : "";
    const label =
      state.historyRequest?.kind === kind
        ? "Loading…"
        : kind === "correspondence"
          ? "Load older correspondence"
          : "Load older stage changes";
    return [
      counts,
      unavailable,
      el(
        "button",
        {
          type: "button",
          id: `load-${kind}`,
          "data-load-history": kind,
          ...(state.historyRequest ? { disabled: "" } : null),
        },
        label,
      ),
    ];
  }

  function docResults(results: unknown): Child {
    if (!Array.isArray(results)) return "";
    const entries = results.filter(
      (entry): entry is { text: string; job_id: string } =>
        isRecord(entry) &&
        typeof entry.text === "string" &&
        typeof entry.job_id === "string" &&
        /^[0-9a-f-]{36}$/i.test(entry.job_id) &&
        entry.href === `/api/engine/doc/child-jobs/${entry.job_id}`,
    );
    if (!entries.length) return "";
    return el(
      "section",
      { class: "detail-panel lead-doc", "aria-label": "Doc results" },
      el("h3", null, "Doc results"),
      el(
        "ul",
        { class: "lead-doc-results" },
        entries.map(({ job_id, text }) =>
          el("li", null, el("p", null, text), el("a", { href: `/doc-chats?job=${job_id}` }, "Open in Doc chat")),
        ),
      ),
    );
  }

  let sharedNote: (SharedNote & { detailId: string; actor: string | null }) | null = null;
  function clearSharedNote() {
    sharedNote = null;
  }

  let leadSinceLastVisit: {
    id: string;
    handle: ReturnType<typeof mountSinceLastVisit> | null;
  } | null = null;
  let leadSinceLastVisitGen = 0;

  function disposeLeadSinceLastVisit() {
    ++leadSinceLastVisitGen;
    leadSinceLastVisit?.handle?.dispose();
    leadSinceLastVisit = null;
    const host = $("leadSinceLastVisit");
    if (host) {
      host.replaceChildren();
      host.hidden = true;
    }
  }

  function syncLeadSinceLastVisit(detail: Detail | null) {
    const host = $("leadSinceLastVisit");
    const partyId = detail?.party_id;
    const open = Boolean(leadDialog()?.open);
    if (!host || !open || doc.documentElement.dataset.partnerSignIn !== "engine" || !partyId || !UUID.test(partyId)) {
      disposeLeadSinceLastVisit();
      return;
    }
    const mode = getDetailMode() === "page" ? "overview" : "beside";
    const readOnly = isReadOnly();
    if (leadSinceLastVisit?.id === partyId) {
      leadSinceLastVisit.handle?.update({ mode, visible: open, readOnly });
      return;
    }
    disposeLeadSinceLastVisit();
    const gen = ++leadSinceLastVisitGen;
    leadSinceLastVisit = { id: partyId, handle: null };
    void loadSinceLastVisit()
      .then(({ mountSinceLastVisit }) => {
        if (gen !== leadSinceLastVisitGen || !leadDialog()?.open || state.detail?.party_id !== partyId) return;
        host.hidden = false;
        leadSinceLastVisit = {
          id: partyId,
          handle: mountSinceLastVisit(host, {
            recordKind: "lead",
            recordId: partyId,
            mode,
            visible: Boolean(leadDialog()?.open),
            readOnly: isReadOnly(),
            request: visitRequest,
          }),
        };
      })
      .catch((error: unknown) => {
        if (gen !== leadSinceLastVisitGen) return;
        host.hidden = true;
        reportLeadFailure("open visit history", error);
      });
  }

  function leadDialog() {
    const dialog = $("leadDetail");
    return dialog instanceof win.HTMLDialogElement ? dialog : null;
  }

  function leadContactPanel(detail: Detail) {
    const fields: [string, Child][] = [
      ["Owner", ownerName(detail.owner_label || detail.owner)],
      ...leadPhoneFields(el, detail),
      ["Email", detail.email && el("a", { href: `mailto:${detail.email}` }, detail.email)],
      ["Market", leadMarket(detail)],
      ["Vertical", detail.specialty || detail.vertical],
    ];
    return el(
      "section",
      { class: "detail-panel" },
      el("h3", null, "Contact"),
      el(
        "dl",
        null,
        fields.filter(([, value]) => value).map(([label, value]) => [el("dt", null, label), el("dd", null, value)]),
      ),
    );
  }

  function leadReasonPanel(reason: LeadAttentionReason) {
    if (reason.confidence === "unknown") return "";
    const evidence = reason.evidence;
    const evidenceLabel = evidence.kind === "segment" ? "Recorded segment" : "Estimated lease date";
    const value =
      evidence.kind === "segment"
        ? evidence.value
        : el("time", { datetime: evidence.date }, shortDate(evidence.date, true));
    return el(
      "section",
      { class: "detail-panel" },
      el("h3", null, reason.label),
      el(
        "dl",
        evidence.kind === "lease_estimate" ? { class: "plan-window" } : null,
        el("dt", null, evidenceLabel),
        el("dd", null, value),
        evidence.kind === "lease_estimate" && evidence.confidence
          ? [el("dt", null, "Estimate confidence"), el("dd", null, evidence.confidence)]
          : "",
      ),
    );
  }

  function leadNotes(detail: Detail) {
    const plans = (detail.plans ?? detail.notes ?? "")
      .split(/\n\s*\n/)
      .map((text) => withoutRecordCodes(text.replace(/\bT\d+\s+(?:open|closed)\b[.]?/gi, "")))
      .filter(Boolean);
    const notes: readonly NoteEntry[] = Array.isArray(detail.note_entries) ? detail.note_entries : [];
    // The engine's Plans text is a cleaned copy of the newest note with a summary.
    const latestNote = notes.find(({ summary }) => typeof summary === "string");
    const [plan, ...planDetails] = latestNote ? [] : plans;
    const linkedLeadId = getLinkedLeadId();
    const noteHistory = notes.length
      ? el(
          "ol",
          { class: "correspondence lead-notes" },
          notes.map((note) => {
            const linked = detail.id === linkedLeadId && note.id === activityId;
            const text = note === latestNote && plans.length ? plans.join("\n\n") : note.summary;
            return el(
              "li",
              { ...(linked ? { id: `lead-note-${note.id}`, "data-linked-entry": "", tabindex: "-1" } : null) },
              el("time", { datetime: note.occurred_at }, stamp(note.occurred_at)),
              note.author_name ? el("small", null, " · ", note.author_name) : "",
              "\n        ",
              el("div", { class: "original-entry" }, linkedRecordNodes(doc, text, detail.record_links)),
            );
          }),
        )
      : "";
    return { plan, planDetails, noteHistory, notes };
  }

  function linkedLeadStep(detail: Detail) {
    const linkedStep = detail.focused_step;
    const stepOrigin = stepOriginLabel(linkedStep);
    const linkedRepeat = repeatMark(linkedStep?.repeat_cadence);
    return linkedStep
      ? el(
          "section",
          { class: "detail-panel" },
          el("h3", null, linkedStep.status === "done" ? "Completed step" : "Next step"),
          el(
            "p",
            { id: "lead-linked-step", class: "original-entry", "data-linked-entry": "", tabindex: "-1" },
            linkedStep.what,
            stepOrigin ? el("small", null, " · ", stepOrigin) : "",
            linkedRepeat ? el("small", null, " · ", linkedRepeat) : "",
          ),
        )
      : "";
  }

  function leadPlansPanel(detail: Detail, plan: string | undefined, planDetails: string[], leaseDate: string | null) {
    return plan || leaseDate
      ? el(
          "section",
          { class: "detail-panel" },
          el("h3", null, "Plans"),
          plan ? el("p", null, linkedRecordNodes(doc, plan, detail.record_links)) : "",
          planDetails.length
            ? el(
                "details",
                { class: "plan-details", "data-entry-key": "plans" },
                el("summary", null, "More about these plans"),
                el(
                  "div",
                  { class: "original-entry" },
                  linkedRecordNodes(doc, planDetails.join("\n\n"), detail.record_links),
                ),
              )
            : "",
          leaseDate
            ? el(
                "dl",
                { class: "plan-window" },
                el("dt", null, "Estimated lease date"),
                el("dd", null, el("time", { datetime: leaseDate }, shortDate(leaseDate, true))),
              )
            : "",
        )
      : "";
  }

  function leadSourceEmail(detail: Detail) {
    const source = detail.source_email;
    const sourceExcerpt = source && summary(source.summary?.trim() || source.detail?.trim());
    return source
      ? el(
          "section",
          { class: "detail-panel" },
          el("h3", null, "Source email"),
          el("time", null, stamp(source.occurred_at)),
          sourceExcerpt ? el("p", null, sourceExcerpt) : "",
          source.detail?.trim()
            ? el(
                "details",
                { "data-entry-key": "source-email" },
                el("summary", null, "Details"),
                el("div", { class: "original-entry" }, source.detail),
              )
            : "",
        )
      : "";
  }

  function correspondenceRow(entry: CorrespondenceEntry, detail: Detail) {
    const mail = isEmailActivity(entry.kind);
    const line = mail
      ? emailActivity({
          summary: entry.summary ?? null,
          contacts: [{ name: detail.name ?? detail.doctor_name ?? null, email: detail.email ?? null, role: "lead" }],
        })
      : entry.summary;
    return el(
      "li",
      null,
      el("p", null, summary(line), " ", el("time", { datetime: entry.occurred_at }, recentDay(entry.occurred_at))),
      entry.kind === "email" ? filedSendOutcome(doc, entry.send_outcome, entry.id) : "",
      el(
        "details",
        { "data-entry-key": entry.id },
        el("summary", null, "Details"),
        el("time", { datetime: entry.occurred_at }, stamp(entry.occurred_at)),
        mail && entry.detail && entry.summary ? el("p", null, entry.summary) : "",
        el("div", { class: "original-entry" }, entry.detail || entry.summary),
      ),
    );
  }

  function leadHistoryPanels(detail: Detail) {
    return el(
      "div",
      { class: "detail-columns" },
      el(
        "section",
        { class: "detail-panel" },
        el("h3", null, "Captured correspondence"),
        el("p", null, "Other communication may not have been captured."),
        historySummary(detail, "correspondence"),
        el(
          "ol",
          { class: "correspondence" },
          detail.correspondence?.length
            ? detail.correspondence.map((entry) => correspondenceRow(entry, detail))
            : el("li", { class: "empty" }, "No captured correspondence"),
        ),
      ),
      el(
        "section",
        { class: "detail-panel" },
        el("h3", null, "Stage history"),
        historySummary(detail, "stage_history"),
        el(
          "ol",
          { class: "history" },
          detail.stage_history?.length
            ? detail.stage_history.map((entry) =>
                el(
                  "li",
                  null,
                  el("time", null, stamp(entry.occurred_at)),
                  stageLabel(String(entry.prior_stage)),
                  " → ",
                  stageLabel(String(entry.stage)),
                  entry.reason ? [el("br", null), el("small", null, summary(entry.reason))] : "",
                ),
              )
            : el("li", { class: "empty" }, "No stage changes"),
        ),
      ),
    );
  }

  function mountDetailNotes(detail: Detail, stepHost: HTMLElement | null) {
    const stepSlot = node("detailBody").querySelector<HTMLElement>("[data-step-slot]");
    if (stepSlot) {
      if (stepHost && stepHost.dataset.partyStep === detail.party_id) stepSlot.replaceWith(stepHost);
      else mountStep(stepSlot, String(detail.party_id), formatCalendarDate);
    }
    const noteForm = node("detailBody").querySelector<HTMLFormElement>("form.activity-note");
    if (noteForm) {
      if (sharedNote?.detailId !== detail.id || sharedNote.actor !== state.actor) {
        const { id } = detail;
        sharedNote = {
          detailId: id,
          actor: state.actor,
          ...createNote({ kind: "lead", id: detail.party_id }, state.actor, () => {
            if (dialogNode("leadDetail").open && state.detailId === id) void readDetail(id, { open: false });
          }),
        };
      }
      sharedNote.mount(noteForm);
    }
  }

  function bindDetailControls(detail: Detail) {
    for (const button of node("detailBody").querySelectorAll<HTMLElement>("[data-load-history]"))
      button.addEventListener("click", () => loadHistory(button.dataset.loadHistory));
    const stage = selectNode("detailStage");
    stage.addEventListener("change", () => openReview(detail.id, stage.value));
    const activation = activationNode();
    activation?.addEventListener("submit", (event) => {
      event.preventDefault();
      const reason = activationReason(activation).value.trim();
      if (reason) void activateProspect(detail, reason);
    });
  }

  function mountDetailGuidance(
    detail: Detail,
    becameDeal: boolean,
    selectedKind: string,
    selectedAttention: ResearchAttention,
  ) {
    researchSubject = detail.id;
    researchKind = detail.research?.evidence.some((item) => item.kind === selectedKind) ? selectedKind : "";
    researchAttention = selectedAttention;
    researchView = mountResearch(
      node("leadResearch"),
      detail.research,
      researchKind,
      (kind) => {
        researchKind = kind;
      },
      {
        attention: researchAttention,
        onAttention: (attention) => {
          researchAttention = attention;
        },
      },
    );
    if (!becameDeal || detail.do_not_contact || detail.suppressed)
      guidance = mountGuidance(node("leadGuidance"), detail);
  }

  function restoreDetailView({
    expanded,
    focusedId,
    focusedEntry,
    focusedAction,
    scroll,
  }: {
    expanded: ReadonlySet<string | undefined>;
    focusedId: string | null;
    focusedEntry: string | null | undefined;
    focusedAction: FocusIdentity | null;
    scroll: number;
  }) {
    for (const details of node("detailBody").querySelectorAll<HTMLDetailsElement>("details"))
      details.open = expanded.has(details.dataset.entryKey);
    const focused = focusedId
      ? $(focusedId)
      : [...node("detailBody").querySelectorAll<HTMLElement>("details")]
          .find((details) => details.dataset.entryKey === focusedEntry)
          ?.querySelector<HTMLElement>("summary");
    if (focusedAction?.container === "detailBody") restoreFocus(focusedAction);
    else focused?.focus({ preventScroll: true });
    paneBody().scrollTop = scroll;
  }

  // Stage, score and the actions available now share one bar at the top of the lead.
  function leadCommandBar(detail: Detail, move: unknown, undo: unknown) {
    return el(
      "section",
      { class: "detail-summary" },
      el(
        "label",
        { class: "detail-stage" },
        "Stage",
        el(
          "select",
          { id: "detailStage", class: "v2-field" },
          FILTER_STAGES.filter(([key]) => key !== "do_not_contact").map(([key, text]) =>
            el("option", { value: key, ...(normalizedStage(detail) === key ? { selected: "" } : null) }, text),
          ),
        ),
      ),
      detail.score == null
        ? ""
        : el(
            "div",
            { class: "detail-score-box" },
            el("h3", null, "Lead score"),
            el("div", { class: "detail-score" }, Math.round(Number(detail.score)), el("span", null, "/ 100")),
          ),
      leadDetailActions(detail, move, undo),
    );
  }

  // The location picture is drawn once per lead and market and kept across repaints.
  let leadLocation: { key: string; node: Element; observer?: IntersectionObserver } | null = null;
  function mountLeadLocation(detail: Detail) {
    const slot = node("detailBody").querySelector("[data-lead-location]");
    const key = [detail.id, detail.city, detail.state, detail.market?.name].join("|");
    if (slot && leadLocation?.key === key) {
      slot.replaceWith(leadLocation.node);
      return;
    }
    leadLocation?.observer?.disconnect();
    leadLocation = slot ? { key, node: slot } : null;
    if (!slot || !leadLocation) return;
    const body = slot.querySelector<HTMLElement>(".lead-location-body");
    if (!body) throw new Error("Missing lead location body");
    const draw = () =>
      locationFactory(body, detail).catch(() => {
        body.replaceChildren(fragment(el("p", { class: "empty" }, "Map unavailable")));
        if (leadLocation?.node === slot) leadLocation = null;
      });
    // The picture reads its map data once half of it is on screen, so a phone that opens a lead to call never pays for it.
    const Observer = doc.defaultView?.IntersectionObserver;
    if (!Observer) return void draw();
    leadLocation.observer = new Observer(
      (entries, observer) => {
        if (!entries.some((entry) => entry.intersectionRatio >= 0.5)) return;
        observer.disconnect();
        void draw();
      },
      { threshold: 0.5 },
    );
    leadLocation.observer.observe(body);
  }

  function leadDetailActions(detail: Detail, move: unknown, undo: unknown) {
    const facts = detail.last_stage_move;
    return el(
      "div",
      { class: "detail-actions" },
      move && facts
        ? el(
            "p",
            { class: "auto-move" },
            "Moved automatically: ",
            facts.reason || "stage updated",
            " ",
            shortDate(facts.evidence_date || facts.occurred_at, !!facts.evidence_date),
            undo ? el("button", { class: "v2-btn v2-btn--ghost", type: "button", "data-undo": detail.id }, "Undo") : "",
          )
        : "",
      (detail.possible_clients ?? []).map((match) =>
        el(
          "button",
          {
            class: "v2-btn v2-btn--secondary client-hint",
            type: "button",
            "data-link": detail.id,
            "data-client-id": match.client_id,
          },
          "Link to client ",
          match.name,
        ),
      ),
    );
  }

  // The pane's one action bar: what a partner does with this lead now.
  function paintPaneActions(detail: Detail | null) {
    const open = detail && normalizedStage(detail) !== "archived";
    node("leadPaneActions").replaceChildren(
      fragment(
        detail
          ? [
              reachOutButton(detail),
              claimButton(el, detail),
              turnIntoDealLink(el, detail),
              open
                ? el(
                    "button",
                    { class: "v2-btn v2-btn--quiet", type: "button", "data-not-fit": detail.id },
                    "Not a fit",
                  )
                : "",
            ]
          : [],
      ),
    );
  }

  function paintPaneDoc(detail: Detail | null) {
    const lead = String(detail?.party_id ?? detail?.id);
    node("leadPaneDoc").replaceChildren(
      fragment(
        detail
          ? [
              docResults(detail.doc_results),
              el(
                "a",
                { class: "v2-btn v2-btn--secondary", href: `/doc-chats?${new URLSearchParams({ lead })}` },
                "Ask Doc about this lead",
              ),
            ]
          : [],
      ),
    );
  }

  function detailView(intent: DetailIntent | null) {
    const active = doc.activeElement;
    const focusedEntry = active?.matches("summary")
      ? active.closest<HTMLElement>("#detailBody details")?.dataset.entryKey
      : null;
    const focusedId = active && node("detailBody").contains(active) ? active.id : null;
    const focusedAction = focusIdentity(active);
    const expanded = new Set(
      intent?.expanded ??
        [...node("detailBody").querySelectorAll<HTMLElement>("details[open]")].map((open) => open.dataset.entryKey),
    );
    const scroll = intent?.scroll ?? paneBody().scrollTop;
    return { expanded, focusedId, focusedEntry, focusedAction, scroll };
  }

  function prospectActivation(detail: Detail) {
    return !dealsSaveToEngine(doc) && detail.prospect_client_id && detail.prospect_engagement_status === "inactive"
      ? el(
          "form",
          { id: "activateProspect" },
          el("label", null, "Reason", el("input", { name: "reason", maxlength: "1000", required: "" })),
          el("button", { type: "submit" }, "Mark active"),
        )
      : "";
  }

  function paintDetail(detail: Detail, intent: DetailIntent | null = null) {
    const view = detailView(intent);
    node("detailTitle").textContent = leadTitle(detail);
    node("detailEyebrow").textContent = stageLabel(String(normalizedStage(detail)));
    const contact = leadContactPanel(detail);
    const { plan, planDetails, noteHistory, notes } = leadNotes(detail);
    const addNote = sharedNotesOn(doc) && UUID.test(detail.party_id ?? "");
    const stepHost = node("detailBody").querySelector<HTMLElement>("[data-party-step]");
    const leaseDate = toDay(detail.est_lease_event);
    const { reason } = attentionFor(detail, businessDay());
    const planLeaseDate = "evidence" in reason && reason.evidence.kind === "lease_estimate" ? null : leaseDate;
    const lastArchive = detail.stage_history.find((entry) => entry.stage === "archived");
    const becameDeal =
      normalizedStage(detail) === "archived" && lastArchive?.reason === "became a deal in the old system";
    const move = automaticMove(detail);
    const undo = undoReview(detail);
    const selectedKind = researchSubject === detail.id ? researchKind : "";
    const selectedAttention = researchSubject === detail.id ? researchAttention : "";
    clearGuidance();
    node("detailBody").replaceChildren(
      fragment([
        leadCommandBar(detail, move, undo),
        becameDeal ? el("p", { class: "detail-archive-reason" }, "Became a deal.") : "",
        el("p", { id: "leadReadOnly", hidden: "" }, readOnlyMessage),
        linkedLeadStep(detail),
        addNote ? el("section", { class: "detail-panel", "data-step-slot": "" }) : "",
        el(
          "div",
          { class: "detail-overview" },
          contact,
          leadReasonPanel(reason),
          leadPlansPanel(detail, plan, planDetails, planLeaseDate),
          leadMarket(detail)
            ? el(
                "section",
                { class: "detail-panel lead-location", "data-lead-location": "" },
                el("h3", null, "Where"),
                el("div", { class: "lead-location-body" }),
              )
            : "",
        ),
        leadSourceEmail(detail),
        leadInsight(el, detail.insight),
        renderTiming(doc, detail.opportunity_timing, true, !!leaseDate),
        el("div", { id: "leadGuidance" }),
        el("div", { id: "leadResearch" }),
        addNote || noteHistory
          ? el(
              "section",
              { class: "detail-panel" },
              el("h3", null, notes.length ? "Shared notes" : "Shared note"),
              addNote ? sharedNoteForm(doc, isReadOnly()) : "",
              noteHistory,
            )
          : "",
        prospectActivation(detail),
        inquiryDetail(detail),
        leadHistoryPanels(detail),
      ]),
    );
    paintPaneActions(detail);
    paintPaneDoc(detail);
    mountLeadLocation(detail);
    mountDetailNotes(detail, stepHost);
    mountDetailGuidance(detail, becameDeal, selectedKind, selectedAttention);
    bindDetailControls(detail);
    restoreDetailView(view);
    syncLeadSinceLastVisit(detail);
    paintCommandFeedback();
  }

  return {
    historySummary,
    docResults,
    disposeLeadSinceLastVisit,
    syncLeadSinceLastVisit,
    leadDialog,
    leadContactPanel,
    leadReasonPanel,
    leadNotes,
    linkedLeadStep,
    leadPlansPanel,
    leadSourceEmail,
    correspondenceRow,
    leadHistoryPanels,
    mountDetailNotes,
    bindDetailControls,
    mountDetailGuidance,
    restoreDetailView,
    leadCommandBar,
    mountLeadLocation,
    leadDetailActions,
    paintPaneActions,
    paintPaneDoc,
    detailView,
    prospectActivation,
    paintDetail,
    clearSharedNote,
    clearResearch,
    clearGuidance,
    hasResearchView,
    activationNode,
    activationReason,
  };
}
