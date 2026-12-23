import type { mountEngineCallReview } from "../call-review.tsx";
import { callChangeText } from "./call-change-words.ts";
import { compareInstants } from "./change-receipts.ts";

const POST_CALL_STATUS_WORDS: Record<string, string> = { ready_review: "review_ready", blocked: "failed" };

type AppliedEffect = NonNullable<Parameters<typeof mountEngineCallReview>[1]["applied"]>[number];

type ItemChecks = { unavailable?: boolean; flagged?: boolean; reasons?: unknown };
type ProposalItem = {
  candidate_id?: string | undefined;
  candidate_status?: string | undefined;
  status?: string | undefined;
  applied_automatically?: boolean | undefined;
  review_reason?: string | undefined;
  text?: string | undefined;
  next_date?: string | undefined;
  value?: string | undefined;
  started_on?: string | undefined;
};
export type ReportItem = ProposalItem & {
  deal_id?: string | undefined;
  deal_name?: string | undefined;
  action?: string | undefined;
  title?: string | undefined;
  summary?: string | undefined;
  update?: string | undefined;
  due_on?: string | undefined;
  checks?: ItemChecks | undefined;
  candidate_kind?: string | undefined;
  kind?: string | undefined;
  candidate_table?: string | undefined;
  next_step?: ProposalItem | null | undefined;
  phase_move?: ProposalItem | null | undefined;
  occurred_at?: unknown;
  at?: unknown;
  created_at?: unknown;
  recorded_at?: unknown;
};
export type DraftProposal = {
  draft_id: string;
  candidate_id?: string | undefined;
  candidate_status?: string | undefined;
  status?: string | undefined;
  idempotent?: boolean | undefined;
  deal_id?: string | undefined;
  deal_name?: string | undefined;
  recipient_name?: string | undefined;
  recipient_email?: string | undefined;
  subject?: string | undefined;
  body?: string | undefined;
  content_hash?: string | undefined;
  checks?: ItemChecks | undefined;
};
type QuestionOption = string | { label?: string | undefined; text?: string | undefined };
type QuestionItem =
  | string
  | {
      id?: string | undefined;
      question?: string | undefined;
      text?: string | undefined;
      summary?: string | undefined;
      options?: QuestionOption[] | undefined;
      resolved?: boolean | undefined;
      resolution?: string | undefined;
    };
export type EngineCallReceipt = {
  outcome?: string | undefined;
  activity_id?: unknown;
  about?: unknown;
  local_session?: unknown;
  source_session_id?: unknown;
};
export type PostCallEnvelope = {
  report?: { summary?: string | undefined; open_questions?: QuestionItem[] | undefined } | undefined;
  joe_tasks?: ReportItem[] | undefined;
  dell_tasks?: ReportItem[] | undefined;
  deal_updates?: ReportItem[] | undefined;
  deals?: ReportItem[] | undefined;
  review_questions?: QuestionItem[] | undefined;
  questions?: QuestionItem[] | undefined;
  draft_proposals?: DraftProposal[] | undefined;
  drafts?: DraftProposal[] | undefined;
  automatic?: { finished_at?: unknown; applied?: unknown; kept_for_review?: unknown } | undefined;
  engine_call?: EngineCallReceipt | undefined;
};
type CaptureEffect = AppliedEffect & { content_hash?: string | undefined };
export type CaptureReview = { activity_id: string; effects: CaptureEffect[]; source: string };
type QuestionEdit = { text: string; busy?: boolean; error?: string | null };
export type PostCallState = {
  status: string;
  session: string | null;
  weekly: boolean;
  report: PostCallEnvelope | null;
  error: string | null;
  contextReady: boolean;
  contextAttempted: boolean;
  draftErrors: Map<string, string>;
  questionEdits: Map<string, QuestionEdit>;
  errorAction?: "report" | "context";
  readyAt?: number | null;
  applyTimedOut?: boolean;
  engineFilingFinished?: boolean;
  captureReview?: CaptureReview | null;
};
export type PostCallReportState = {
  postCall: PostCallState;
  eligibility: "unknown" | "checking" | "available" | "unavailable";
  callGeneration?: number;
  statusSequence?: number;
  statusInFlight?: { session: string; sequence: number } | null;
  uncertainDrafts?: Map<string, { session: string | null; hash: string | undefined }>;
};

type CallModeReportPorts = {
  root: Document;
  state: PostCallReportState;
  engineSaves: boolean;
  engineSignIn: () => boolean;
  engineReportVisible: () => boolean;
  dealName: (id: string | undefined) => string | undefined;
  dateLabel: (value: string) => string;
  resolveQuestion: (session: string | null, id: string, resolution: string) => Promise<Record<string, unknown>>;
  refreshPostCall: () => Promise<void>;
};

type Child = Node | string | null | undefined;
// What the companion and Engine clients reject with: Errors, some carrying a status or outcome flag.
export type RecordError = Error & { status?: number; outcomeUnknown?: boolean; pendingRequest?: unknown };

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
export const isElement = (target: EventTarget | null | undefined): target is Element =>
  isRecord(target) && "closest" in target && typeof target.closest === "function";
const causeMessage = (error: Error): unknown => (isRecord(error.cause) ? error.cause.message : undefined);

function reportText(value: unknown) {
  return String(value || "")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu, "unmatched record")
    .replace(/\bP-\d+\b/giu, "unmatched participant");
}

function postCallItemStatus(item: ProposalItem | DraftProposal) {
  return item.candidate_status || item.status || (item.candidate_id ? "pending" : "needs_review");
}

export const automaticSettled = (report: PostCallEnvelope | null | undefined) =>
  !report || Boolean(report.automatic?.finished_at);

export function createCallModeElements(root: Document) {
  function element<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attributes: Record<string, unknown>,
    ...children: Child[]
  ): HTMLElementTagNameMap[K] {
    const node = root.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value ?? ""));
    node.append(...children.map((child) => (child == null ? "" : child)));
    return node;
  }
  const paragraph = (text: Child, attributes: Record<string, unknown> = {}) => element("p", attributes, text);
  function paint(target: Element, ...children: (Node | string)[]) {
    const fragment = root.createDocumentFragment();
    fragment.append(...children);
    fragment.normalize();
    target.replaceChildren(fragment);
  }
  const $ = <E extends Element = HTMLElement>(selector: string) => root.querySelector<E>(selector);
  function required<E extends Element = HTMLElement>(selector: string): E {
    const node = $<E>(selector);
    if (!node) throw new Error(`Missing Call Mode element ${selector}`);
    return node;
  }
  return { element, paragraph, paint, $, required };
}

export function createCallModeReport({
  root,
  state,
  engineSaves,
  engineSignIn,
  engineReportVisible,
  dealName,
  dateLabel,
  resolveQuestion: submitQuestion,
  refreshPostCall,
}: CallModeReportPorts) {
  const { element, paragraph, paint, $, required } = createCallModeElements(root);
  const button = (label: string, className: string, attributes: Record<string, unknown> = {}) =>
    element("button", { type: "button", class: className, ...attributes }, label);
  const postCallDealName = (item: ReportItem | DraftProposal) => item.deal_name || dealName(item.deal_id) || "Deal";

  /**
   * The visible signal from post_call_jev.py's RIGHT DEAL / RIGHT SPEAKER /
   * RIGHT DETAILS checks (decision 008d682a): a flagged item shows its
   * plain-English reasons, and an item the checks never reached shows a neutral
   * note. Never hides or removes the item either way -- Joe and Dell still
   * approve or reject every candidate by hand.
   */
  function checksNote(item: ReportItem | DraftProposal) {
    const checks = item?.checks;
    if (!checks) return "";
    if (checks.unavailable) {
      return element(
        "p",
        { class: "post-call-checks post-call-checks-unavailable" },
        "Automatic checks did not run for this item.",
      );
    }
    if (checks.flagged) {
      const reasons: readonly unknown[] = Array.isArray(checks.reasons) ? checks.reasons : [];
      return element(
        "div",
        { class: "post-call-checks post-call-checks-flagged", role: "alert" },
        element("b", {}, "⚠ Flagged for review"),
        reasons.length ? element("ul", {}, ...reasons.map((reason) => element("li", {}, reportText(reason)))) : "",
      );
    }
    return "";
  }

  const cardHead = (title: string | Node, status: string) =>
    element(
      "div",
      { class: "post-call-card-head" },
      typeof title === "string" ? element("b", {}, title) : title,
      element("span", { class: `post-call-badge ${status}` }, status.replaceAll("_", " ")),
    );
  const cardActions = (...buttons: Node[]) => element("div", { class: "post-call-card-actions" }, ...buttons);
  const confirmations = (id: string | undefined, resolver: string, confirm: string, skip = "Skip") =>
    cardActions(
      button(confirm, "primary", { "data-post-call-confirm": id, "data-candidate-resolver": resolver }),
      button(skip, "secondary", { "data-post-call-skip": id, "data-candidate-resolver": resolver }),
    );
  const candidateCard = (item: ReportItem, ...children: Child[]) =>
    element("article", { class: "post-call-card", "data-post-call-item": item.candidate_id || "" }, ...children);

  function taskCard(item: ReportItem, owner: string) {
    const status = postCallItemStatus(item);
    const text = item.action || item.title || item.text || item.summary || "Action needs review";
    return candidateCard(
      item,
      "\n    ",
      cardHead(postCallDealName(item), status),
      "\n    ",
      paragraph(reportText(text)),
      item.due_on ? element("small", {}, `Due ${dateLabel(item.due_on) ?? ""}`) : "",
      "\n    ",
      checksNote(item),
      "\n    ",
      status === "pending" ? confirmations(item.candidate_id, "post_call", `Confirm ${owner} task`) : "",
      "\n  ",
    );
  }

  // The companion appends each change to the summary as raw lines
  // ("Phase moved to: due_diligence (started 2026-10-20)", "Next date:
  // 2026-11-03"; carr-system post_call.report_for_deal_room). The card shows
  // those changes formatted in their own sections, so drop the raw copies.
  const RAW_CHANGE_LINE = /^(Phase moved to|Move phase to|Next step set to|Replace next step with|Next date):/u;
  function cardSummary(text: string) {
    return String(text)
      .split("\n")
      .filter((line) => !RAW_CHANGE_LINE.test(line.trim()))
      .join("\n")
      .trim();
  }

  function dealUpdateCard(item: ReportItem) {
    const status = postCallItemStatus(item);
    const pending = status === "pending";
    const summary =
      cardSummary(item.update || item.summary || item.text || item.action || "") || "Deal update needs review";
    const resolver =
      ["assigned_action", "email_draft"].includes(item.candidate_kind || item.kind || "") ||
      item.candidate_table === "capture_post_call_candidate"
        ? "post_call"
        : "legacy";
    const step = item.next_step?.applied_automatically ? null : item.next_step;
    const phase = item.phase_move?.applied_automatically ? null : item.phase_move;
    const phaseSection = phase
      ? proposalSection("Proposed phase", phase, "phase", [
          paragraph(callChangeText({ kind: "phase_move", payload: phase }).replace("Phase moved to", "Move to")),
        ])
      : "";
    const stepSection = step
      ? proposalSection("Proposed next step", step, "next step", [
          paragraph(reportText(step.text)),
          element(
            "small",
            {},
            step.next_date
              ? `Next date: ${dateLabel(step.next_date) ?? ""}`
              : "No next date. Confirming clears the current date.",
          ),
        ])
      : "";
    return candidateCard(
      item,
      "\n    ",
      cardHead(postCallDealName(item), status),
      "\n    ",
      paragraph(reportText(summary)),
      "\n    ",
      checksNote(item),
      "\n    ",
      pending ? confirmations(item.candidate_id, resolver, "Confirm update") : "",
      "\n    ",
      phaseSection,
      "\n    ",
      stepSection,
      "\n  ",
    );
  }

  function proposalSection(title: string, item: ProposalItem, noun: string, body: Node[]) {
    const status = postCallItemStatus(item);
    const pending = status === "pending";
    return element(
      "section",
      { "aria-label": title },
      "\n      ",
      cardHead(title, status),
      "\n      ",
      ...body,
      "\n      ",
      item.review_reason && pending ? paragraph(reportText(item.review_reason), { class: "post-call-checks" }) : "",
      "\n      ",
      pending && item.candidate_id ? confirmations(item.candidate_id, "legacy", `Confirm ${noun}`, `Skip ${noun}`) : "",
      "\n    ",
    );
  }

  function questionCard(item: QuestionItem) {
    const record = typeof item === "string" ? undefined : item;
    const question = record ? record.question || record.text || record.summary || "Needs review" : item;
    const options: readonly QuestionOption[] = Array.isArray(record?.options) ? record.options : [];
    const edit = state.postCall.questionEdits.get(record?.id ?? "");
    const card = element(
      "article",
      { class: "post-call-card question" },
      paragraph(reportText(question)),
      options.length
        ? element(
            "div",
            { class: "post-call-options", "aria-label": "Possible answers" },
            ...options.map((option) =>
              element("span", {}, reportText(typeof option === "string" ? option : option.label || option.text)),
            ),
          )
        : "",
      "\n      ",
      edit?.error ? paragraph(edit.error, { class: "post-call-inline-error", role: "alert" }) : "",
      "\n      ",
    );
    if (record?.resolved === true) {
      card.append(element("p", {}, element("b", {}, "Resolved"), ` · ${record.resolution || ""}`));
    } else if (record?.id) {
      const field = element(
        "textarea",
        { rows: "3", "data-question-resolution": record.id, ...(edit?.busy ? { disabled: "" } : {}) },
        (edit?.text || "").replace(/^\r?\n/, ""),
      );
      const disabled = !edit?.text?.trim() || edit?.busy;
      const resolve = button(edit?.busy ? "Resolving…" : "Resolve", "primary", {
        "data-resolve-question": record.id,
        ...(disabled ? { disabled: "" } : {}),
      });
      card.append(
        "\n      ",
        element("div", { class: "field" }, element("label", {}, "Resolution ", field)),
        "\n      ",
        cardActions(resolve),
        "\n      ",
      );
    }
    return card;
  }

  function questionInput(event: Event) {
    const target = event.target;
    if (!isElement(target)) return;
    const field = target.closest<HTMLTextAreaElement>("[data-question-resolution]");
    if (!field) return;
    const id = field.dataset.questionResolution ?? "";
    state.postCall.questionEdits.set(id, { text: field.value });
    const resolve = field.closest("article")?.querySelector<HTMLButtonElement>("[data-resolve-question]");
    if (resolve) resolve.disabled = !field.value.trim();
  }

  function questionResolutionError(error: RecordError) {
    return error.status === 404
      ? "This question could not be found. Refresh the report."
      : error.status === 400
        ? "Enter a resolution before trying again."
        : error.status === 409
          ? String(causeMessage(error) || error.message)
          : error.message;
  }

  async function resolveQuestion(id: string) {
    const edit = state.postCall.questionEdits.get(id);
    if (!edit?.text?.trim() || edit.busy) return;
    const session = state.postCall.session,
      generation = state.callGeneration;
    const current = () => state.postCall.session === session && state.callGeneration === generation;
    edit.busy = true;
    edit.error = null;
    state.statusSequence = (state.statusSequence || 0) + 1;
    state.statusInFlight = null;
    renderPostCall();
    try {
      const result = await submitQuestion(session, id, edit.text.trim());
      if (!current()) return;
      // A call report is read field by field, each optional, as the companion sends it.
      const report = (isRecord(result.report) ? result.report : undefined) as PostCallEnvelope | undefined;
      if (!Array.isArray(report?.review_questions))
        throw new Error("The updated questions could not be read. Refresh the report to check the resolution.");
      state.statusSequence = (state.statusSequence || 0) + 1;
      state.statusInFlight = null;
      state.postCall.report = report;
      const status = isRecord(result.status) ? result.status.state : result.status;
      state.postCall.status =
        POST_CALL_STATUS_WORDS[String(status)] || (status ? String(status) : "") || state.postCall.status;
      state.postCall.questionEdits.delete(id);
    } catch (caught) {
      if (!current()) return;
      // Companion and Engine clients reject with Errors that may carry status flags.
      const error = caught as RecordError;
      if (
        error.status === 409 &&
        (causeMessage(error) === "already_resolved" ||
          causeMessage(error) === "Call Mode could not verify the post-call review state")
      ) {
        edit.error = "Already resolved";
        await refreshPostCall();
      } else {
        edit.error = questionResolutionError(error);
      }
    } finally {
      if (current()) {
        edit.busy = false;
        renderPostCall();
      }
    }
  }

  function draftApprovalLabel(
    id: string,
    {
      created,
      skipped,
      needsAttention,
      awaitingReceipt,
      busyError,
    }: {
      created: boolean;
      skipped: boolean;
      needsAttention: boolean;
      awaitingReceipt: boolean;
      busyError: string | undefined;
    },
  ) {
    if (created) return "Created in Outlook";
    if (skipped) return "Skipped";
    if (needsAttention) return "Check Outlook for this draft";
    if (awaitingReceipt) return "Preparing draft…";
    if (state.uncertainDrafts?.has(id)) return "Check draft outcome";
    return busyError ? "Retry Outlook draft" : "Approve and create Outlook draft";
  }

  function draftCard(draft: DraftProposal, native: unknown = false) {
    const status = draft.status || draft.candidate_status || "pending";
    const created = ["created", "already_created", "draft_created"].includes(status) || draft.idempotent === true;
    const skipped = status === "skipped";
    const needsAttention = status === "needs_attention";
    const awaitingReceipt = !draft.candidate_id && !created;
    const busyError = state.postCall.draftErrors.get(draft.draft_id);
    const recipient = draft.recipient_name || "Recipient needs review";
    const approval = draftApprovalLabel(draft.draft_id, {
      created,
      skipped,
      needsAttention,
      awaitingReceipt,
      busyError,
    });
    const create = element(
      "button",
      {
        type: "button",
        class: "primary create-draft",
        "data-create-outlook-draft": draft.draft_id,
        "data-draft-candidate": draft.candidate_id || "",
        "data-draft-status": status,
        "data-content-hash": draft.content_hash || "",
        ...(created || skipped || awaitingReceipt || needsAttention ? { disabled: "" } : {}),
      },
      approval,
    );
    const skip =
      status === "pending" && draft.candidate_id
        ? [
            button(
              "Skip",
              "secondary",
              native
                ? { "data-dismiss-native-draft": draft.draft_id }
                : { "data-post-call-skip": draft.candidate_id, "data-candidate-resolver": "post_call" },
            ),
          ]
        : [];
    const identity = element(
      "div",
      {},
      element("b", {}, postCallDealName(draft)),
      element("small", {}, `${recipient}${draft.recipient_email ? ` · ${draft.recipient_email}` : ""}`),
    );
    return element(
      "article",
      { class: "post-call-card vendor-draft", "data-post-call-draft-card": draft.draft_id },
      "\n    ",
      cardHead(identity, status),
      "\n    ",
      element("h5", {}, reportText(draft.subject || "Deal update")),
      element("p", { class: "draft-body" }, reportText(draft.body || "")),
      "\n    ",
      checksNote(draft),
      "\n    ",
      busyError
        ? paragraph(`${busyError} Check the report before retrying.`, {
            class: "post-call-inline-error",
            role: "alert",
          })
        : "",
      "\n    ",
      cardActions(create, ...skip),
      "\n    ",
      element("small", { class: "human-gate" }, "Creates a draft only. Joe or Dell reviews and sends it in Outlook."),
      "\n  ",
    );
  }

  function reportSection<T>(title: string, items: readonly T[], renderItem: (item: T) => Node, empty: string) {
    return element(
      "section",
      { class: "post-call-group" },
      element("h4", {}, title),
      items.length
        ? element("div", { class: "post-call-cards" }, ...items.map(renderItem))
        : element("p", { class: "post-call-empty" }, empty),
    );
  }

  function reviewReadyLabel(post: PostCallState) {
    const automatic = post.report?.automatic;
    if (!automaticSettled(post.report)) {
      return post.applyTimedOut
        ? "Call processed, but the plainly stated changes have not been confirmed as applied yet. Press Refresh to check again."
        : "Call processed. Applying the changes stated plainly…";
    }
    const applied = Number(automatic?.applied) || 0;
    const held = Number(automatic?.kept_for_review) || 0;
    const appliedText = applied
      ? `${applied} change${applied === 1 ? "" : "s"} applied and listed with Undo`
      : "Nothing was applied automatically";
    return `Call processed. ${appliedText}${held ? `; ${held} held change${held === 1 ? " waits" : "s wait"} for Joe or Dell below` : ""}.`;
  }

  function nativeDrafts() {
    const review = state.postCall.captureReview;
    if (!engineReportVisible() || !review) return [];
    const effects = new Map(review.effects.map((effect) => [effect.effect_key, effect]));
    const drafts = state.postCall.report?.draft_proposals;
    return (Array.isArray(drafts) ? drafts : []).filter((draft) => {
      const effect = effects.get(draft.draft_id);
      return effect !== undefined && effect.deal_id === draft.deal_id && effect.content_hash === draft.content_hash;
    });
  }

  function renderEnginePostCall(post: PostCallState, reviewInEngine: boolean) {
    const summary = (!reviewInEngine || engineReportVisible()) && post.report?.report?.summary;
    const finished = reviewInEngine
      ? post.engineFilingFinished
      : ["filed", "review_ready", "awaiting_context", "failed"].includes(post.status);
    required("#postCallStatus").textContent =
      post.error || (summary ? "" : finished ? "No call summary is available." : "Preparing the call summary…");
    const drafts = nativeDrafts();
    paint(
      required("#postCallReport"),
      summary ? element("p", { class: "post-call-summary" }, reportText(summary)) : "",
      "\n        ",
      drafts.length ? reportSection("Outlook drafts", drafts, (item) => draftCard(item, true), "") : "",
    );
  }

  function renderPostCallProgress(post: PostCallState) {
    const labels: Record<string, string> = {
      context_loading: "Preparing the weekly deal context…",
      context_ready: "Deal context ready. Recording continues locally.",
      awaiting_context: "Preparing the weekly deal context…",
      waiting_for_transcript: "Recording stopped. Transcribing on this Mac…",
      distilling: "Pulling out the weekly updates and next actions…",
      review_ready: reviewReadyLabel(post),
      filed: "Post-call report filed. Outlook drafts still require a person to send them.",
      failed: "The post-call report needs attention.",
    };
    const retry =
      post.errorAction === "report"
        ? (["Retry report", "data-refresh-post-call"] as const)
        : (["Retry deal context", "data-retry-call-context"] as const);
    const status = required("#postCallStatus");
    paint(
      status,
      element("span", { class: "post-call-spinner", "aria-hidden": "true" }),
      element("b", {}, labels[post.status] || "Post-call workflow ready."),
      ...(post.error
        ? [element("small", { role: "alert" }, post.error), button(retry[0], "secondary", { [retry[1]]: "" })]
        : []),
    );
    status.classList.toggle("failed", Boolean(post.error) || post.status === "failed");
  }

  function reportItems<T>(value: readonly T[] | undefined): readonly T[] {
    return Array.isArray(value) ? value : [];
  }

  function renderPostCallReport(post: PostCallState) {
    const envelope = post.report || {};
    const core = envelope.report || {};
    const joe = reportItems(envelope.joe_tasks);
    const dell = reportItems(envelope.dell_tasks);
    const updates = [
      ...(Array.isArray(envelope.deal_updates) ? envelope.deal_updates : reportItems(envelope.deals)),
    ].sort((a, b) =>
      compareInstants(
        a.occurred_at || a.at || a.created_at || a.recorded_at,
        b.occurred_at || b.at || b.created_at || b.recorded_at,
      ),
    );
    const questions = [
      ...reportItems(envelope.review_questions),
      ...reportItems(core.open_questions),
      ...reportItems(envelope.questions),
    ];
    const drafts = Array.isArray(envelope.draft_proposals) ? envelope.draft_proposals : reportItems(envelope.drafts);
    const hasReport =
      post.status === "review_ready" ||
      post.status === "filed" ||
      joe.length ||
      dell.length ||
      updates.length ||
      questions.length ||
      drafts.length;
    const reportNode = required("#postCallReport");
    const focused = [...reportNode.querySelectorAll<HTMLTextAreaElement>("[data-question-resolution]")].find(
      (node) => node === root.activeElement,
    );
    const focusedId = focused?.dataset.questionResolution;
    const selection = focused
      ? ([focused.selectionStart, focused.selectionEnd, focused.selectionDirection] as const)
      : null;
    paint(
      reportNode,
      ...(hasReport
        ? [
            core.summary ? element("p", { class: "post-call-summary" }, reportText(core.summary)) : "",
            "\n    ",
            reportSection("Deal by deal", updates, dealUpdateCard, "No deal updates were identified."),
            "\n    ",
            reportSection("Joe this week", joe, (item) => taskCard(item, "Joe"), "No Joe tasks were identified."),
            "\n    ",
            reportSection("Dell this week", dell, (item) => taskCard(item, "Dell"), "No Dell tasks were identified."),
            "\n    ",
            reportSection("Questions to resolve", questions, questionCard, "No unresolved questions."),
            "\n    ",
            reportSection(
              "What clients and vendors need to know · email drafts",
              drafts,
              draftCard,
              "No client or vendor emails are needed from this call.",
            ),
          ]
        : []),
    );
    if (focusedId) {
      const field = [...reportNode.querySelectorAll<HTMLTextAreaElement>("[data-question-resolution]")].find(
        (node) => node.dataset.questionResolution === focusedId,
      );
      if (field && !field.disabled) {
        field.focus();
        if (selection) field.setSelectionRange(selection[0], selection[1], selection[2] ?? undefined);
      }
    }
  }

  function renderPostCall() {
    if (state.eligibility !== "available") {
      const hiddenPanel = $("#postCallPanel");
      if (hiddenPanel) hiddenPanel.hidden = true;
      return;
    }
    const panel = $("#postCallPanel");
    if (!panel) return;
    const post = state.postCall;
    panel.hidden = !post.session && post.status === "idle";
    if (panel.hidden) return;
    const reviewInEngine = engineSignIn();
    if (engineSaves || reviewInEngine) {
      renderEnginePostCall(post, reviewInEngine);
      return;
    }
    renderPostCallProgress(post);
    renderPostCallReport(post);
  }

  return {
    checksNote,
    taskCard,
    dealUpdateCard,
    questionInput,
    resolveQuestion,
    draftCard,
    nativeDrafts,
    renderPostCall,
  };
}
