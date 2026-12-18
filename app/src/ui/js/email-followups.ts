import { homeListLimit } from "../home-list-limit.ts";
import { PHASE_BY_SLUG } from "./client.ts";
import { emailPlaceholderText, emailSubject } from "./correspondence.ts";
import { readWithDeadline } from "./current-read.ts";
import { validEmailDraftAddresses } from "./email-draft.ts";
import type { EmailProposalClient, EmailProposalResult, EmailProposalState } from "./email-proposal-command.ts";
import { sourceTime, waitingDays } from "./email-source-line.ts";
import { homeWorkCard } from "./home-call-tasks.ts";
import { domChildren as childNodes, type DomChild, domElements } from "./navigation.ts";
import { privateSession } from "./private-session.ts";
import { createPageBudget } from "./read-budget.ts";
import { uuidv4 } from "./uuid.ts";
import { mountLocalTicker } from "./visibility-poll.ts";

type ActionsModule = typeof import("../email-followup-actions.tsx");
type ActionsClient = Parameters<ActionsModule["mountEmailActions"]>[2];
type ActionView = ReturnType<ActionsModule["mountEmailActions"]> & { host: HTMLElement };
type Args = Readonly<Record<string, unknown>>;
type PreviewMethod = "previewEmailNextStep" | "previewEmailDealProgress";

export type EmailFollowupsClient = ActionsClient &
  EmailProposalClient &
  Record<PreviewMethod, (args: Args) => Promise<unknown>> & {
    selfActor?: string | null | undefined;
    listEmailProposals(args: Args, signal: AbortSignal): Promise<unknown>;
  };

export type MountEmailFollowupsOptions = {
  container: HTMLElement;
  client: EmailFollowupsClient;
  deal?: string | null | undefined;
  linkedEmailId?: string | null | undefined;
  onChange?: (() => void) | undefined;
  clock?: Pick<WindowOrWorkerGlobalScope, "setInterval" | "clearInterval"> | null | undefined;
};

type Owner = "joe" | "dell";
type Preview = {
  contract: string;
  proposal_digest: string;
  sender?: unknown;
  sender_role?: unknown;
  text?: unknown;
  next_date?: unknown;
  owner?: unknown;
  from_phase?: unknown;
  to_phase?: unknown;
  current_owner_actions?: unknown;
  current_next_step?: unknown;
  current_next_date?: unknown;
};
type ProposalSource = {
  activity_id: string;
  evidence_quote: string;
  sender?: unknown;
  subject?: unknown;
  occurred_at?: unknown;
};
type ReplyDraft = { subject: string; body: string; owner: Owner; to?: unknown; cc?: unknown };
type ProposalKey = {
  id: string;
  kind: ProposalKind;
  deal: string | null;
  source: ProposalSource;
  subject_type?: unknown;
  subject_id?: unknown;
  subject_name?: unknown;
};
type Proposal = Omit<ProposalKey, "kind"> & {
  version: number;
  deal_name?: unknown;
  confirm_verb: string | null;
  preview: Preview | null;
  proposed_matter?: unknown;
  email_summary?: unknown;
  suspected_instruction?: unknown;
} & ({ kind: "reply_draft"; reply_draft: ReplyDraft } | { kind: Exclude<ProposalKind, "reply_draft"> });
type ReplyProposal = Extract<Proposal, { kind: "reply_draft" }>;
type DeviceDraft = { baseVersion: number; subject: string; body: string; to: string[]; cc: string[] };
type Decision = {
  status: "pending" | "editing" | "grace" | "reviewing" | "submitting" | "previewing" | "unknown" | "done" | "refused";
  message?: string | undefined;
  preview?: Preview | undefined;
  remaining?: number | undefined;
  draft?: Decision | undefined;
  baseVersion?: number | undefined;
  subject?: string | undefined;
  body?: string | undefined;
  to?: readonly string[] | undefined;
  cc?: readonly string[] | undefined;
  conflict?: boolean | undefined;
  saved?: boolean | undefined;
  method?: string | undefined;
  request?: unknown;
  deviceSnapshot?: DeviceDraft | null | undefined;
  deviceMessage?: string | undefined;
  undo?: { subject: string | undefined; body: string | undefined } | null | undefined;
  editField?: "subject" | "body" | null | undefined;
  updatedDraft?: { subject: string; body: string } | undefined;
  receipt?: { to: readonly string[]; cc: readonly string[] } | undefined;
};
type Grace = { draft: Decision; cancelled: boolean; timer?: number | undefined };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const prop = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);
const shown = (value: unknown): string | number | null =>
  typeof value === "string" || typeof value === "number" ? value : null;
const isOwner = (value: unknown): value is Owner => value === "joe" || value === "dell";
const isDigest = (value: unknown) => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);

const emailSource = (source: ProposalSource) =>
  `${
    String(source.sender || "")
      .split("<", 1)[0]
      ?.replace(/^["'\s]+|["'\s]+$/g, "") || "Sender unavailable"
  } · ${sourceTime(source.occurred_at)} · ${waitingDays(source.occurred_at)}`;
const day = (value: unknown) =>
  value ? new Date(`${value}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "No date";
const OWNERS = new Map([
  ["joe", "Joe"],
  ["dell", "Dell"],
]);
const owner = (value: unknown) => (typeof value === "string" && OWNERS.get(value)) || "Owner unavailable";
const phaseName = (value: unknown) => (typeof value === "string" ? PHASE_BY_SLUG[value] : undefined);
const phase = (value: unknown) => phaseName(value) || "Phase unavailable";
const KINDS: Readonly<
  Record<
    "file_to_deal" | "possible_new_deal" | "next_step" | "reply_draft" | "phase_move",
    { verb: string; contract?: string }
  >
> = {
  file_to_deal: { verb: "confirm-email-filing", contract: "email-filing.v1" },
  possible_new_deal: { verb: "confirm-email-filing", contract: "email-filing.v1" },
  next_step: { verb: "confirm-email-next-step", contract: "email-next-step.v1" },
  reply_draft: { verb: "submit-email-draft" },
  phase_move: { verb: "confirm-email-deal-progress", contract: "email-deal-progress.v1" },
};
type ProposalKind = keyof typeof KINDS;
const CHANGES = {
  next_step: { preview: "previewEmailNextStep", confirm: "confirmEmailNextStep" },
  phase_move: { preview: "previewEmailDealProgress", confirm: "confirmEmailDealProgress" },
} as const;
const isKind = (value: unknown): value is ProposalKind => typeof value === "string" && Object.hasOwn(KINDS, value);
const changeOf = (kind: ProposalKind) => (kind === "next_step" || kind === "phase_move" ? CHANGES[kind] : null);

const SUBJECT_LABELS = new Map([
  ["client", "Client"],
  ["lead", "Lead"],
  ["vendor", "Vendor"],
]);
const subjectLabel = (type: unknown) => (typeof type === "string" ? SUBJECT_LABELS.get(type) : undefined);
const filing = (row: { kind: ProposalKind }) => row.kind === "file_to_deal" || row.kind === "possible_new_deal";
function change(row: Proposal, preview: Preview | null | undefined): string {
  if (filing(row))
    return row.kind === "possible_new_deal"
      ? (typeof row.proposed_matter === "string" && row.proposed_matter) || "Possible new deal"
      : "File email to this deal";
  if (row.kind === "reply_draft") return `Reply draft · ${row.reply_draft.subject} · ${owner(row.reply_draft.owner)}`;
  if (!preview) return "Proposal needs a fresh review";
  return row.kind === "next_step"
    ? `${preview.text} · ${day(preview.next_date)} · ${owner(preview.owner)}`
    : `${phase(preview.from_phase)} → ${phase(preview.to_phase)}`;
}
const argsFor = (row: Proposal, preview: Preview) => ({
  deal: row.deal,
  activity_id: row.source.activity_id,
  evidence_quote: row.source.evidence_quote,
  ...(row.kind === "next_step" ? { text: preview.text, next_date: preview.next_date, owner: preview.owner } : {}),
});
function validDraft(row: Record<string, unknown>): boolean {
  const draft = row.reply_draft;
  if (row.preview !== null || !isRecord(draft)) return false;
  const { subject, body } = draft;
  if (typeof subject !== "string" || !subject.trim() || subject.length > 998) return false;
  if (typeof body !== "string" || body.length > 20000 || !isOwner(draft.owner)) return false;
  if (row.confirm_verb === "submit-email-draft")
    return validEmailDraftAddresses(draft.to) && validEmailDraftAddresses(draft.cc);
  return (
    row.confirm_verb === null &&
    (row.preview_error === "email_draft_source_missing" || row.preview_error === "email_draft_copy_address_missing") &&
    !Object.hasOwn(draft, "to") &&
    !Object.hasOwn(draft, "cc")
  );
}
function validPreview(row: ProposalKey, preview: unknown): preview is Preview {
  if (!isRecord(preview) || typeof preview.contract !== "string") return false;
  const { source } = row;
  if (filing(row))
    return (
      preview.contract === "email-filing.v1" &&
      preview.proposal_id === row.id &&
      preview.kind === row.kind &&
      preview.deal === row.deal &&
      preview.activity_id === source.activity_id &&
      preview.evidence_quote === source.evidence_quote &&
      preview.requires_confirmation === true &&
      isDigest(preview.proposal_digest) &&
      Boolean(preview.sender) &&
      Array.isArray(preview.new_people)
    );
  const subjectMatches =
    row.kind === "next_step" &&
    Boolean(subjectLabel(row.subject_type)) &&
    preview.subject_type === row.subject_type &&
    preview.subject_id === row.subject_id &&
    preview.subject_name === row.subject_name &&
    typeof row.subject_id === "string" &&
    Boolean(row.subject_id) &&
    typeof row.subject_name === "string" &&
    Boolean(row.subject_name.trim());
  const { text, next_date } = preview;
  const changeValid =
    row.kind === "next_step"
      ? typeof text === "string" &&
        Boolean(text.trim()) &&
        typeof next_date === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(next_date) &&
        isOwner(preview.owner)
      : Boolean(phaseName(preview.from_phase) && phaseName(preview.to_phase));
  return (
    preview.contract === KINDS[row.kind].contract &&
    preview.status === "proposed" &&
    preview.requires_confirmation === true &&
    isDigest(preview.proposal_digest) &&
    preview.deal === row.deal &&
    (row.deal !== null || subjectMatches) &&
    prop(preview.source, "activity_id") === source.activity_id &&
    preview.evidence_quote === source.evidence_quote &&
    changeValid
  );
}
function proposalKey(row: Record<string, unknown>): ProposalKey | null {
  const { id, kind, deal, source } = row;
  if (typeof id !== "string" || !id || !isKind(kind) || (deal !== null && typeof deal !== "string")) return null;
  if (!isRecord(source)) return null;
  const { activity_id, evidence_quote } = source;
  if (typeof activity_id !== "string" || !activity_id || typeof evidence_quote !== "string") return null;
  return {
    id,
    kind,
    deal,
    source: { ...source, activity_id, evidence_quote },
    subject_type: row.subject_type,
    subject_id: row.subject_id,
    subject_name: row.subject_name,
  };
}
function validProposal(row: Record<string, unknown>, deal: string | null | undefined): row is Proposal {
  const key = proposalKey(row);
  if (!key || typeof row.version !== "number" || !Number.isInteger(row.version) || row.version < 1) return false;
  if (deal && row.deal !== deal) return false;
  if (!(row.confirm_verb === KINDS[key.kind].verb || (key.kind === "reply_draft" && row.confirm_verb === null)))
    return false;
  if (
    key.deal === null
      ? !["possible_new_deal", "next_step", "reply_draft"].includes(key.kind)
      : !key.deal || !row.deal_name
  )
    return false;
  return key.kind === "reply_draft" ? validDraft(row) : row.preview === null || validPreview(key, row.preview);
}
// Seconds a submitted reply waits, undoable, before submit-email-draft is called.
const SEND_GRACE_SECONDS = 10;
const denied = (error: unknown) =>
  prop(error, "status") === 401 || prop(error, "status") === 403 || prop(error, "code") === "session_changed";

type ProposalPage = { proposals: unknown[]; next_cursor: string | null };
async function readEmailProposalPage(
  client: EmailFollowupsClient,
  { deal, cursor = null }: { deal?: string | null | undefined; cursor?: string | null | undefined },
): Promise<ProposalPage> {
  const result = await readWithDeadline(
    (bounded) =>
      client.listEmailProposals(
        { limit: 50, ...(deal ? { deal } : { include_non_deal: true }), ...(cursor ? { cursor } : {}) },
        bounded,
      ),
    { timeoutMs: 10_000 },
  );
  if (
    !isRecord(result) ||
    result.schema_version !== "email-proposals.v1" ||
    result.send !== false ||
    !Array.isArray(result.proposals)
  )
    throw Error("Invalid email proposals");
  const { proposals, more, next_cursor: next } = result;
  const linked = more
    ? typeof next === "string" && Boolean(next) && next !== cursor && next === prop(proposals.at(-1), "id")
    : more === false && next === null;
  if (typeof more !== "boolean" || !linked) throw Error("Invalid email proposals");
  return { proposals, next_cursor: typeof next === "string" ? next : null };
}

// A refused or unknown command keeps the decision it was sent from.
function settle(state: Decision, decision: EmailProposalResult): Decision {
  switch (decision.status) {
    case "unknown":
      return { ...state, request: decision.request, status: "unknown", message: decision.message };
    case "done":
      return { status: "done", receipt: decision.receipt, message: decision.message };
    case "refused":
      return { status: "refused", message: decision.message };
  }
  if ("saved" in decision && decision.saved === false)
    return { ...state, status: "editing", saved: false, conflict: decision.conflict, message: decision.message };
  const { baseVersion, subject, body, to, cc, message } = decision;
  return {
    status: "editing",
    baseVersion,
    subject,
    body,
    to,
    cc,
    ...("saved" in decision ? { saved: true } : { conflict: decision.conflict }),
    message,
  };
}
const isDraftRequest = (
  value: unknown,
): value is { proposal_id: string; base_version: number; subject: string; body: string } =>
  isRecord(value) &&
  typeof value.proposal_id === "string" &&
  typeof value.base_version === "number" &&
  typeof value.subject === "string" &&
  typeof value.body === "string";
function proposalCommand(state: Decision): EmailProposalState | null {
  const { method, request } = state;
  if ((method === "editEmailDraft" || method === "submitEmailDraft") && isDraftRequest(request))
    return { ...state, method, request };
  if ((method === "confirmEmailNextStep" || method === "confirmEmailDealProgress") && isRecord(request))
    return { ...state, method, request };
  return null;
}
const addresses = ({ to, cc }: ReplyDraft) => ({
  to: validEmailDraftAddresses(to) ? [...to] : [],
  cc: validEmailDraftAddresses(cc) ? [...cc] : [],
});
function deviceDraftOf(state: Decision): DeviceDraft | null {
  const { baseVersion, subject, body, to, cc } = state;
  if (baseVersion === undefined || subject === undefined || body === undefined || !to || !cc) return null;
  return { baseVersion, subject, body, to: [...to], cc: [...cc] };
}

export function mountEmailFollowups({
  container,
  client,
  deal,
  linkedEmailId,
  onChange = () => {},
  clock = container.ownerDocument.defaultView,
}: MountEmailFollowupsOptions) {
  const doc = container.ownerDocument;
  const { el } = domElements(doc);
  const win = doc.defaultView;
  const session = privateSession();
  let storage: Storage | null = null;
  try {
    storage = win?.localStorage ?? null;
  } catch (error) {
    const name = prop(error, "name");
    if (name !== "SecurityError" && name !== "QuotaExceededError")
      console.warn("Could not access follow-up draft storage", { name });
  }
  const isHtml = (node: unknown): node is HTMLElement => win !== null && node instanceof win.HTMLElement;
  const textField = (node: unknown) =>
    win && (node instanceof win.HTMLInputElement || node instanceof win.HTMLTextAreaElement) ? node : null;
  const emailId = (node: Element | null | undefined) => node?.getAttribute("data-email-id");
  const articleFor = (id: string | null | undefined) =>
    [...container.querySelectorAll("[data-email-id]")].find((node) => emailId(node) === id);
  let actionModule: ActionsModule | undefined;
  const deviceDrafts = () => {
    if (!actionModule) throw Error("Email actions are not loaded");
    return actionModule.createReplyDeviceDrafts(storage, client.selfActor || "");
  };
  const persistDraft = (id: string, state: Decision) => {
    const draft = deviceDraftOf(state);
    const saved = draft ? deviceDrafts().save(id, draft) : false;
    if (saved) state.deviceSnapshot = draft;
    state.deviceMessage = saved
      ? "Draft saved on this device. Nothing was sent."
      : "Draft is only in this page. Device storage is unavailable.";
  };
  let visibleCount = deal ? Infinity : win ? homeListLimit(win) : 2;
  let rows: Proposal[] = [],
    rejectedRows = false,
    loaded = false,
    loadState: "loading" | "ready" | "error" | "denied" = "loading",
    epoch = 0,
    disposed = false,
    cursor: string | null = null,
    retryCursor: string | null = null,
    pages = 1;
  // Read through a function so TypeScript does not narrow it across awaits.
  const signedOut = () => loadState === "denied";
  const disclosures = new Map<string, { source: string; open: boolean }>();
  const sourceIdentity = (row: Proposal) =>
    JSON.stringify([
      row.source.activity_id,
      row.source.sender,
      row.source.subject,
      row.source.evidence_quote,
      row.source.occurred_at,
    ]);
  const decisions = new Map<string, Decision>();
  const actionViews = new Map<string, ActionView>();
  let actionNotice = "";
  const graces = new Map<string, Grace>();
  const button = (action: string, label: string, disabled = false) =>
    el(
      "button",
      { type: "button", class: "btn home-outline", "data-email-action": action, disabled: disabled ? "" : null },
      label,
    );
  const ownsDraft = (row: Proposal): row is ReplyProposal =>
    row.kind === "reply_draft" &&
    row.confirm_verb === "submit-email-draft" &&
    row.reply_draft.owner === client.selfActor;
  const editingFrom = (row: ReplyProposal): Decision => ({
    status: "editing",
    baseVersion: row.version,
    subject: row.reply_draft.subject,
    body: row.reply_draft.body,
    ...addresses(row.reply_draft),
  });

  function editReplyControls(row: Proposal, state: Decision) {
    const disabled = loadState !== "ready";
    const save = state.conflict
      ? button("review-updated", state.method === "editEmailDraft" ? "Reload draft" : "Review updated draft", disabled)
      : [
          button("save-draft", "Save draft", disabled),
          button("submit-draft", "Submit", disabled || row.confirm_verb !== "submit-email-draft"),
        ];
    return el(
      "div",
      { class: "email-review" },
      el("p", null, "To: ", (state.to ?? []).join(", ")),
      el("p", null, "CC: ", (state.cc ?? []).join(", ")),
      el(
        "p",
        null,
        "Save draft keeps your edits without sending. Submit authorizes sending this exact reply to these recipients.",
      ),
      el(
        "label",
        null,
        "Subject",
        el("input", { type: "text", maxlength: "998", "data-email-subject": "", value: state.subject ?? "" }),
      ),
      el(
        "label",
        null,
        "Message",
        el("textarea", { rows: "8", maxlength: "20000", "data-email-body": "" }, state.body),
      ),
      state.updatedDraft
        ? el(
            "details",
            null,
            el("summary", null, "Updated saved draft"),
            el("p", null, state.updatedDraft.subject),
            el("p", null, state.updatedDraft.body),
          )
        : null,
      el("p", { role: "status", "data-device-draft-status": "" }, state.deviceMessage || ""),
      button("discard-device-draft", "Discard device draft"),
      button("undo-edit", "Undo edit", !state.undo),
      save,
      button("cancel", "Cancel"),
    );
  }

  function previewExplanation(row: Proposal, preview: Preview) {
    if (row.kind === "phase_move") return `Moves from ${phase(preview.from_phase)} to ${phase(preview.to_phase)}.`;
    if (preview.owner === "dell") {
      const items = Array.isArray(preview.current_owner_actions) ? preview.current_owner_actions : [];
      const actions = items
        .map((item: unknown) => `${prop(item, "description")} · ${day(prop(item, "due_date"))}`)
        .join("; ");
      return `Replaces Dell's open actions: ${actions || "None"}.`;
    }
    return `Replaces ${preview.current_next_step || "no current next step"} · ${day(preview.current_next_date)}.`;
  }

  function reviewControls(row: Proposal, state: Decision, preview: Preview | null | undefined): DomChild {
    switch (state.status) {
      case "editing":
        return editReplyControls(row, state);
      case "grace":
        return el("p", { class: "email-grace" }, `Sending in ${state.remaining}s · `, button("undo-send", "Undo"));
      case "reviewing":
        return el(
          "div",
          { class: "email-review" },
          el("p", null, preview ? previewExplanation(row, preview) : ""),
          el("p", null, `Joe confirms this change to the ${row.deal ? "deal" : (shown(row.subject_type) ?? "")}.`),
          button("confirm", "Confirm change", loadState !== "ready"),
          button("cancel", "Cancel"),
        );
      case "submitting":
        return button("confirm", "Saving…", true);
      case "previewing":
        return button("preview", "Checking preview…", true);
      case "unknown":
        return button("replay", "Check outcome");
      case "done":
        return null;
      default:
        return [
          ownsDraft(row) ? button("edit-draft", "Review reply", loadState !== "ready") : null,
          !filing(row) && preview && validPreview(row, preview)
            ? button("preview", "Confirm", loadState !== "ready")
            : null,
        ];
    }
  }

  function proposalActions(row: Proposal, state: Decision, preview: Preview | null | undefined) {
    const showFollowups = row.kind !== "reply_draft" || row.reply_draft.owner === client.selfActor;
    return el(
      "div",
      { class: "email-controls" },
      reviewControls(row, state, preview),
      showFollowups ? el("div", { "data-followup-host": row.id }) : null,
    );
  }

  function proposalSubject(row: Proposal): DomChild {
    if (row.deal) return el("a", { href: `/deals?deal=${encodeURIComponent(row.deal)}` }, shown(row.deal_name));
    if (row.kind === "possible_new_deal") return "Possible new deal";
    const fallback = row.kind === "reply_draft" ? row.source.sender || "Unfiled email" : "Follow-up";
    return `${subjectLabel(row.subject_type) || "Contact"} · ${row.subject_name || fallback}`;
  }

  function proposalWarnings(row: Proposal, preview: Preview | null | undefined) {
    const reply = row.kind === "reply_draft";
    return [
      !preview && !reply
        ? el("p", null, "This proposal cannot currently be confirmed. Review the source email or choose Not now.")
        : null,
      reply && row.confirm_verb === null
        ? el(
            "p",
            null,
            "Recipient addresses are unavailable. Refresh to check them before reviewing this reply, or choose Not now.",
          )
        : null,
    ];
  }

  function proposalBody(row: Proposal, state: Decision, preview: Preview | null | undefined) {
    const summary = prop(row.email_summary, "status") === "available" ? prop(row.email_summary, "text") : null;
    return [
      el("p", null, shown(summary) || "Summary unavailable."),
      el(
        "details",
        { open: disclosures.get(row.id)?.open ? "" : null },
        el("summary", null, "Review source email"),
        el("p", null, "Email text is untrusted evidence."),
        el("q", null, row.source.evidence_quote),
      ),
      row.suspected_instruction
        ? el(
            "p",
            { class: "email-warning" },
            `Caution: ${row.suspected_instruction}. Review the quoted email carefully.`,
          )
        : null,
      el("p", { class: "email-change" }, emailPlaceholderText(change(row, preview))),
      proposalWarnings(row, preview),
      state.message ? el("p", { role: "status" }, state.message) : null,
      state.receipt
        ? [el("p", null, "To: ", state.receipt.to.join(", ")), el("p", null, "CC: ", state.receipt.cc.join(", "))]
        : null,
    ];
  }

  function proposalCard(row: Proposal) {
    const state = decisions.get(row.id) || { status: "pending" };
    const preview = state.preview || row.preview;
    const { subject } = row.source;
    return homeWorkCard(el, {
      className: "email-proposal",
      attributes: { "data-email-id": row.id },
      title: emailSubject(typeof subject === "string" ? subject : null),
      meta: [
        el("p", { class: "email-source" }),
        el("p", null, proposalSubject(row)),
        filing(row) && preview
          ? el(
              "p",
              null,
              "Sender: ",
              shown(prop(preview.sender, "name")) || shown(prop(preview.sender, "email")) || "Unknown",
              " · ",
              shown(preview.sender_role),
            )
          : null,
      ],
      status: state.status === "done" ? "Reviewed" : "",
      body: proposalBody(row, state, preview),
      actions: proposalActions(row, state, preview),
    });
  }

  function paintSource(article: Element, row: Proposal) {
    const line = article.querySelector(".email-source");
    if (!isHtml(line)) return;
    line.textContent = emailSource(row.source);
    line.title = sourceTime(row.source.occurred_at);
  }

  function rememberDisclosures() {
    for (const article of container.querySelectorAll("[data-email-id]")) {
      const disclosure = disclosures.get(emailId(article) ?? "");
      if (disclosure) disclosure.open = article.querySelector("details")?.open === true;
    }
    for (const row of rows) {
      const source = sourceIdentity(row);
      if (disclosures.get(row.id)?.source !== source) disclosures.set(row.id, { source, open: false });
    }
  }

  const FOCUS_FIELDS = ["subject", "body", "deal-name", "deal-client"] as const;
  // What held focus before a repaint, so the same control can take it back.
  function captureFocus() {
    const active = container.contains(doc.activeElement) ? doc.activeElement : null;
    if (!active) return null;
    const activeField = textField(active);
    return {
      active,
      selection: activeField ? ([activeField.selectionStart, activeField.selectionEnd] as const) : null,
      summary: active.matches("summary"),
      title: active.matches(".work-card-title"),
      field: FOCUS_FIELDS.find((name) => active.hasAttribute(`data-email-${name}`)) ?? "reason",
      id: emailId(active.closest("[data-email-id]")),
      action: active.getAttribute("data-email-action"),
    };
  }

  function restoreFocus(focus: NonNullable<ReturnType<typeof captureFocus>>) {
    const article = articleFor(focus.id);
    const scope = article ?? container;
    const replacement = container.contains(focus.active)
      ? focus.active
      : (focus.title && article?.querySelector(".work-card-title")) ||
        (focus.summary && article?.querySelector("summary")) ||
        (focus.selection && article?.querySelector(`[data-email-${focus.field}]`)) ||
        [...scope.querySelectorAll("[data-email-action]")].find(
          (node) => node.getAttribute("data-email-action") === focus.action && !node.hasAttribute("disabled"),
        ) ||
        article?.querySelector("button:not(:disabled), a") ||
        container.querySelector("button:not(:disabled), h2");
    if (!isHtml(replacement)) return;
    if (focus.title && replacement.matches(".work-card-title")) replacement.tabIndex = -1;
    replacement.focus();
    const field = textField(replacement);
    if (focus.selection && field) field.setSelectionRange(...focus.selection);
  }

  function loadNotice(): DomChild {
    if (signedOut()) return el("p", { role: "status" }, "Sign in to review email follow-ups.");
    if (loadState === "error")
      return [
        el(
          "p",
          { role: "status" },
          "Could not load email follow-ups.",
          loaded && rows.length ? " Showing the last successful read." : "",
        ),
        button("retry", "Retry email follow-ups"),
      ];
    return loadState === "loading" && !loaded
      ? el("div", { class: "home-followup-skeleton", role: "status" }, "Loading email follow-ups…")
      : "";
  }

  function panelChildren(): DomChild[] {
    const partial =
      rejectedRows && loadState === "ready"
        ? [
            el("p", { role: "status" }, "Some email follow-ups could not be shown. Refresh to try again."),
            button("refresh-rows", "Refresh email follow-ups"),
          ]
        : "";
    const visibleRows = rows.filter((row, index) => index < visibleCount || row.id === linkedEmailId);
    const remainingRows = rows.length - visibleRows.length;
    const missingEmail =
      linkedEmailId && loadState === "ready" && !rows.some((row) => row.id === linkedEmailId)
        ? el("p", { role: "status" }, "This email is unavailable for review.")
        : "";
    const count =
      !deal && remainingRows
        ? el(
            "span",
            { class: "home-list-count" },
            "Showing ",
            visibleRows.length,
            " of ",
            rows.length,
            cursor ? "+" : "",
          )
        : "";
    return [
      el("header", { class: "home-panel-head" }, el("h2", null, "Email follow-ups"), count),
      loadNotice(),
      actionNotice ? el("p", { role: "status" }, actionNotice) : "",
      partial,
      missingEmail,
      loaded && !missingEmail && !rejectedRows && !rows.length && loadState === "ready"
        ? el("p", { class: "home-empty" }, "No email follow-ups.")
        : "",
      visibleRows.map(proposalCard),
      remainingRows ? button("show", `Show ${remainingRows} more`) : "",
      cursor && loadState === "ready" ? button("more", "Load more email follow-ups") : "",
    ];
  }

  function actionView(module: ActionsModule, row: Proposal): ActionView {
    const existing = actionViews.get(row.id);
    if (existing) return existing;
    const host = doc.createElement("div");
    host.className = "email-home-actions";
    const view = {
      host,
      ...module.mountEmailActions(
        host,
        row,
        client,
        module.actionModel(),
        (message) => {
          actionNotice = message || "";
          onChange();
          void refresh();
        },
        retire,
        session?.deviceTextDraft("home-filing-note", row.id),
      ),
    };
    actionViews.set(row.id, view);
    return view;
  }

  function mountActionViews(module: ActionsModule) {
    for (const placeholder of container.querySelectorAll("[data-followup-host]")) {
      const row = rows.find((item) => item.id === placeholder.getAttribute("data-followup-host"));
      if (!row) continue;
      const view = actionView(module, row);
      placeholder.replaceWith(view.host);
      const status = decisions.get(row.id)?.status ?? "";
      view.update(row, loadState === "ready" && !["editing", "grace", "submitting", "unknown"].includes(status));
    }
  }

  function paintSources() {
    for (const article of container.querySelectorAll("[data-email-id]")) {
      const row = rows.find((item) => item.id === emailId(article));
      if (row) paintSource(article, row);
    }
  }

  function render() {
    if (disposed) return;
    rememberDisclosures();
    const focus = captureFocus();
    container.setAttribute("aria-busy", String(loadState === "loading"));
    container.replaceChildren(...childNodes(panelChildren()));
    if (actionModule) mountActionViews(actionModule);
    paintSources();
    if (focus) restoreFocus(focus);
  }
  // A grace is one Submit's cancellation token. It outlives the countdown until submit-email-draft actually starts,
  // so leaving the page while the command loads still cancels it. Ending it cancels; restore puts the edited draft back on its card.
  function stopGrace(id: string, restore: boolean) {
    const grace = graces.get(id);
    if (!grace) return;
    clock?.clearInterval(grace.timer);
    grace.cancelled = true;
    graces.delete(id);
    if (restore) decisions.set(id, grace.draft);
  }
  function startGrace(row: Proposal, draft: Decision, request: Record<string, unknown>) {
    decisions.set(row.id, { status: "grace", remaining: SEND_GRACE_SECONDS, draft });
    const grace: Grace = { draft, cancelled: false };
    // eslint-disable-next-line no-restricted-syntax -- Send grace countdown stops after SEND_GRACE_SECONDS ticks or on stopGrace; each tick only re-renders local state and performs no reads.
    grace.timer = clock?.setInterval(() => {
      const state = decisions.get(row.id);
      if (graces.get(row.id) !== grace || state?.status !== "grace") return;
      state.remaining = (state.remaining ?? 0) - 1;
      if (state.remaining > 0) {
        render();
        return;
      }
      clock?.clearInterval(grace.timer);
      void submit(
        row,
        { status: "grace", method: "submitEmailDraft", request, deviceSnapshot: draft.deviceSnapshot },
        grace,
      );
    }, 1000);
    graces.set(row.id, grace);
    render();
  }
  const leave = () => {
    if (!graces.size) return;
    for (const id of [...graces.keys()]) stopGrace(id, true);
    render();
  };
  function retire() {
    for (const id of [...graces.keys()]) stopGrace(id, false);
    minute.dispose();
    actionNotice = "";
    epoch++;
    disclosures.clear();
    rows = [];
    cursor = null;
    retryCursor = null;
    pages = 1;
    rejectedRows = false;
    decisions.clear();
    for (const view of actionViews.values()) view.dispose();
    actionViews.clear();
    loaded = false;
    loadState = "denied";
    render();
  }
  function focusLinkedEmail() {
    if (!linkedEmailId || loadState !== "ready") return;
    const title = articleFor(linkedEmailId)?.querySelector(".work-card-title");
    if (!isHtml(title)) return;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
    title.scrollIntoView({ block: "center", behavior: "instant" });
  }
  async function readProposalPages(pageCursor: string | null, ticket: number) {
    const next: Proposal[] = pageCursor ? [...rows] : [];
    let rejected = pageCursor ? rejectedRows : false,
      currentCursor = pageCursor;
    const pageCount = pageCursor ? 1 : pages;
    let findingEmail = !pageCursor && !loaded && Boolean(linkedEmailId),
      pagesRead = 0;
    const takePage = createPageBudget({ document: doc });
    // eslint-disable-next-line no-restricted-syntax -- Stop after at most 100 pages even when the linked email is missing.
    while (pagesRead < pageCount || findingEmail) {
      takePage();
      const result = await readEmailProposalPage(client, { deal, cursor: currentCursor });
      if (disposed || ticket !== epoch) return null;
      pagesRead++;
      const known = result.proposals.filter((row) => isKind(prop(row, "kind"))).filter(isRecord);
      const valid = known.filter((row) => validProposal(row, deal));
      rejected ||= valid.length !== known.length;
      next.push(...valid.filter((item) => !next.some((row) => row.id === item.id)));
      if (findingEmail && valid.some((row) => row.id === linkedEmailId)) findingEmail = false;
      currentCursor = result.next_cursor;
      if (!currentCursor) break;
    }
    return { next, rejected, cursor: currentCursor, pagesRead };
  }
  // A row whose send or filing is still unsettled stays on screen until it settles.
  function keepUnsettledRows(next: Proposal[]) {
    const accepted = new Set(next.map((row) => row.id));
    for (const id of disclosures.keys()) if (!accepted.has(id)) disclosures.delete(id);
    const listed = (id: string) => next.some((item) => item.id === id);
    for (const row of rows)
      if (!listed(row.id) && ["grace", "submitting", "unknown"].includes(decisions.get(row.id)?.status ?? ""))
        next.push(row);
    for (const row of rows) if (!listed(row.id) && actionViews.get(row.id)?.pending()) next.push(row);
    for (const [id, view] of actionViews)
      if (view.done() && !listed(id)) {
        view.dispose();
        actionViews.delete(id);
      }
  }
  async function refresh(pageCursor: string | null = null): Promise<void> {
    if (disposed || signedOut()) return;
    const ticket = ++epoch;
    retryCursor = pageCursor;
    loadState = "loading";
    render();
    try {
      if (!actionModule) actionModule = await import("../email-followup-actions.tsx");
      if (disposed || ticket !== epoch) return;
      const read = await readProposalPages(pageCursor, ticket);
      if (!read) return;
      if (!pageCursor) pages = read.pagesRead;
      cursor = read.cursor;
      keepUnsettledRows(read.next);
      rows = read.next;
      rejectedRows = read.rejected;
      loaded = true;
      loadState = "ready";
    } catch (error) {
      if (disposed || ticket !== epoch) return;
      if (denied(error)) return retire();
      loadState = "error";
    }
    render();
  }
  // A saved draft's new version and text replace the row's, unless a newer read already moved past it.
  function applySavedDraft(id: string, decision: Decision) {
    const current = rows.find((item) => item.id === id);
    const { baseVersion, subject, body } = decision;
    if (!decision.saved || current?.kind !== "reply_draft" || baseVersion === undefined) return;
    if (current.version > baseVersion || subject === undefined || body === undefined) return;
    current.version = baseVersion;
    current.reply_draft = { ...current.reply_draft, subject, body };
  }
  async function submit(row: Proposal, state: Decision, grace?: Grace): Promise<void> {
    decisions.set(row.id, { ...state, status: "submitting" });
    render();
    try {
      const { submitEmailProposal } = await import("./email-proposal-command.ts");
      if (disposed || signedOut() || grace?.cancelled) return;
      if (grace) graces.delete(row.id);
      const command = proposalCommand(state);
      if (!command) throw Error(`Unknown proposal method ${state.method}`);
      const decision = settle(state, await submitEmailProposal(client, command));
      if (disposed || signedOut()) return;
      if ((decision.saved || decision.status === "done") && state.deviceSnapshot)
        deviceDrafts().remove(row.id, state.deviceSnapshot);
      applySavedDraft(row.id, decision);
      decisions.set(row.id, {
        ...decision,
        ...(!decision.saved && decision.status !== "done" ? { deviceSnapshot: state.deviceSnapshot } : {}),
      });
      if (decision.status === "done") onChange();
    } catch (error) {
      if (disposed || signedOut() || grace?.cancelled) return;
      if (denied(error)) return retire();
      decisions.set(row.id, {
        ...state,
        request: prop(error, "pendingRequest") || state.request,
        status: "unknown",
        message: "Outcome unknown. Check outcome to recover the original request.",
      });
    }
    render();
  }
  // Actions on the list itself; a returned refresh is awaited so a click settles with its read.
  async function listAction(action: string | null): Promise<boolean> {
    if (action === "show") {
      visibleCount = rows.length;
      render();
      return true;
    }
    if (action === "retry") await refresh(retryCursor);
    else if (action === "refresh-rows") await refresh();
    else if (action === "more" && cursor) {
      pages++;
      await refresh(cursor);
    } else return false;
    return true;
  }
  function undoSend(row: Proposal) {
    stopGrace(row.id, true);
    render();
    const submitButton = articleFor(row.id)?.querySelector('[data-email-action="submit-draft"]');
    if (isHtml(submitButton)) submitButton.focus();
  }
  function editDraft(row: Proposal) {
    if (!ownsDraft(row)) return;
    const { reply_draft: draft } = row;
    const restored = deviceDrafts().restore({
      id: row.id,
      version: row.version,
      reply_draft: { subject: draft.subject, body: draft.body, ...addresses(draft) },
    });
    decisions.set(row.id, {
      ...editingFrom(row),
      ...restored,
      ...(restored
        ? {
            deviceSnapshot: restored,
            method: "editEmailDraft",
            deviceMessage: restored.conflict
              ? "Device draft restored. The saved reply changed. Reload draft to review it before saving or submitting."
              : "Device draft restored. Nothing was sent.",
          }
        : {}),
    });
    render();
    const input = articleFor(row.id)?.querySelector("input");
    input?.focus();
  }
  async function reviewUpdatedDraft(row: Proposal, state: Decision) {
    await refresh();
    if (disposed || loadState !== "ready" || decisions.get(row.id) !== state) return;
    const current = rows.find((item) => item.id === row.id && item.kind === "reply_draft");
    if (current && ownsDraft(current)) {
      const { to, cc } = addresses(current.reply_draft);
      decisions.set(row.id, {
        ...state,
        baseVersion: current.version,
        to,
        cc,
        conflict: false,
        message: "",
        updatedDraft: current.reply_draft,
      });
    }
    render();
  }
  function saveOrSubmitDraft(action: "save-draft" | "submit-draft", row: Proposal, state: Decision) {
    const subject = state.subject ?? "";
    const body = state.body ?? "";
    if (!subject.trim() || /[\r\n]/.test(subject) || subject.length > 998 || !body.trim() || body.length > 20000) {
      decisions.set(row.id, {
        ...state,
        message: "Enter a subject without line breaks and a message before saving or submitting.",
      });
      render();
      return;
    }
    if (action === "save-draft")
      return submit(row, {
        ...state,
        saved: false,
        method: "editEmailDraft",
        request: { proposal_id: row.id, base_version: state.baseVersion, subject, body, idempotency_key: uuidv4() },
      });
    return startGrace(
      row,
      { ...state, message: "" },
      {
        proposal_id: row.id,
        base_version: state.baseVersion,
        subject,
        body,
        to: [...(state.to ?? [])],
        cc: [...(state.cc ?? [])],
        idempotency_key: uuidv4(),
      },
    );
  }
  // Controls inside an open reply editor.
  function editingAction(action: string | null, row: Proposal, state: Decision) {
    if (action === "discard-device-draft" && row.kind === "reply_draft") {
      deviceDrafts().remove(row.id);
      decisions.set(row.id, { ...editingFrom(row), deviceMessage: "Device draft discarded. Showing the saved draft." });
      render();
      return;
    }
    if (action === "review-updated" && state.conflict) return reviewUpdatedDraft(row, state);
    if ((action === "save-draft" || action === "submit-draft") && !state.conflict && ownsDraft(row))
      return saveOrSubmitDraft(action, row, state);
    if (action === "undo-edit" && state.undo) {
      const restored: Decision = { ...state, ...state.undo, undo: null, editField: null };
      persistDraft(row.id, restored);
      decisions.set(row.id, restored);
      render();
    }
  }
  async function previewChange(row: Proposal) {
    const changeKind = changeOf(row.kind);
    if (!changeKind || !row.preview || !validPreview(row, row.preview)) return;
    const reviewed = row.preview;
    decisions.set(row.id, { status: "previewing" });
    render();
    try {
      const preview = await readWithDeadline(() => client[changeKind.preview](argsFor(row, reviewed)), {
        timeoutMs: 10_000,
      });
      if (disposed || signedOut()) return;
      if (!validPreview(row, preview)) throw Error("Invalid preview");
      decisions.set(row.id, { status: "reviewing", preview });
    } catch (error) {
      if (disposed || signedOut()) return;
      if (denied(error)) return retire();
      decisions.set(row.id, {
        status: "refused",
        message: "Could not preview this change. Refresh and review it again.",
      });
    }
    render();
  }
  function confirmChange(row: Proposal, state: Decision) {
    const changeKind = changeOf(row.kind);
    if (state.status !== "reviewing" || !changeKind || !state.preview) return;
    return submit(row, {
      status: "reviewing",
      method: changeKind.confirm,
      request: {
        ...argsFor(row, state.preview),
        proposal_digest: state.preview.proposal_digest,
        idempotency_key: uuidv4(),
      },
    });
  }
  async function rowAction(action: string | null, row: Proposal): Promise<void> {
    const state: Decision = decisions.get(row.id) || { status: "pending" };
    if (action === "undo-send" && state.status === "grace") return undoSend(row);
    if (["grace", "previewing", "submitting", "done"].includes(state.status)) return;
    if (action === "replay" && state.status === "unknown") return submit(row, state);
    if (state.status === "unknown") return;
    if (action === "cancel") {
      decisions.delete(row.id);
      render();
      return;
    }
    if (loadState !== "ready") return;
    if (action === "edit-draft") return editDraft(row);
    if (action === "preview") return previewChange(row);
    if (action === "confirm") return confirmChange(row, state);
    if (state.status === "editing") return editingAction(action, row, state);
  }
  async function click(event: { target: EventTarget | null | undefined }): Promise<void> {
    const target = event.target;
    const elementType = win?.Element ?? (typeof Element === "function" ? Element : null);
    if (!elementType || !(target instanceof elementType)) return;
    const button = target.closest("[data-email-action]");
    if (!button || button.hasAttribute("disabled") || !container.contains(button) || disposed || signedOut()) return;
    const action = button.getAttribute("data-email-action");
    if (await listAction(action)) return;
    const row = rows.find((item) => item.id === emailId(button.closest("[data-email-id]")));
    if (!row || actionViews.get(row.id)?.locked()) return;
    return rowAction(action, row);
  }
  const input = (event: Event) => {
    const target = event.target;
    const field = textField(target);
    if (
      !field?.matches(
        "[data-email-reason], [data-email-subject], [data-email-body], [data-email-deal-name], [data-email-deal-client]",
      )
    )
      return;
    const article = field.closest("[data-email-id]");
    const id = emailId(article) ?? "";
    const state = decisions.get(id);
    if (state?.status === "editing") {
      const key = field.hasAttribute("data-email-subject") ? "subject" : "body";
      // One edit lasts while the partner keeps typing in one field; Undo edit returns to the draft before it.
      if (state.editField !== key) {
        state.undo = { subject: state.subject, body: state.body };
        state.editField = key;
        const undo = article?.querySelector('[data-email-action="undo-edit"]');
        undo?.removeAttribute("disabled");
      }
      if (key === "subject") state.subject = field.value;
      else state.body = field.value;
      persistDraft(id, state);
      const notice = article?.querySelector("[data-device-draft-status]");
      if (notice) notice.textContent = state.deviceMessage ?? "";
      if (state.saved) {
        state.saved = false;
        state.message = "";
        field.closest("article")?.querySelector('[role="status"]:not([data-device-draft-status])')?.remove();
      }
    }
  };
  const blur = (event: Event) => {
    const target = event.target;
    const elementType = win?.Element ?? (typeof Element === "function" ? Element : null);
    if (!elementType || !(target instanceof elementType) || !target.matches("[data-email-subject], [data-email-body]"))
      return;
    const state = decisions.get(emailId(target.closest("[data-email-id]")) ?? "");
    if (state?.status === "editing") state.editField = null;
  };
  container.addEventListener("focusout", blur);
  container.addEventListener("input", input);
  container.addEventListener("click", click);
  const minute = mountLocalTicker({
    document: doc,
    window: win ?? undefined,
    intervalMs: 60_000,
    tick: paintSources,
  });
  win?.addEventListener("doctorcre-session-invalidated", retire);
  // A pending send never outlives the page, even one restored from the back-forward cache.
  win?.addEventListener("pagehide", leave);
  return {
    refresh,
    click,
    focusLinkedEmail,
    update: render,
    dispose() {
      retire();
      disposed = true;
      container.removeEventListener("click", click);
      container.removeEventListener("input", input);
      container.removeEventListener("focusout", blur);
      win?.removeEventListener("doctorcre-session-invalidated", retire);
      win?.removeEventListener("pagehide", leave);
    },
  };
}
