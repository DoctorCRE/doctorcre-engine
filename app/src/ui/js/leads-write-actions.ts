import { dom } from "../dom.ts";
import { selectDocRecord as defaultSelectDocRecord } from "./doc-context.ts";
import { type BoardLead, type FocusIdentity, focusIdentity } from "./leads-board-views.ts";
import { hasLeadVersion, type LeadRef } from "./leads-client.ts";
import { detailRead } from "./leads-detail-loader.ts";
import { type CorrespondenceEntry, type DetailLead, shortDate, summary } from "./leads-detail-views.ts";
import {
  eligibleLead,
  FILTER_STAGES,
  leadTitle,
  normalizedStage,
  stageLabel,
  stageReview,
  undoReview,
} from "./leads-model.ts";
import { privateTextDraft } from "./private-session.ts";
import type { EngagementRequest, EngagementWriter } from "./prospect-engagement.ts";

export type ReviewDraft = {
  id: string;
  target: string;
  undoEventId: string | null;
  actor: string | null;
  question: string | null | undefined;
  answer: string;
};

export type StageReview = {
  evidence: CorrespondenceEntry[];
  question: string | null | undefined;
  reason: string | null | undefined;
};

type StageReviewRequest = {
  reason?: string | null | undefined;
  evidence_ids?: unknown[];
  undo_event_id?: string;
  human_quote?: string;
};

export type StageProposal<Detail extends DetailLead = DetailLead> = {
  lead: Detail;
  target: string;
  review: StageReview;
  actor: string | null;
  undoEventId: string | null;
};

type PendingIntent<Lead extends BoardLead = BoardLead> =
  | { kind: "link"; lead: Lead; clientId: string | undefined }
  | { kind: "claim"; lead: Lead }
  | { kind: "stage"; lead: Lead; stage: string; review: StageReviewRequest };

export type Pending<Lead extends BoardLead = BoardLead> = PendingIntent<Lead> & {
  key: string;
  actor: string | null;
  attempted?: boolean;
};

type EngagementIntent<Lead extends BoardLead = BoardLead> = {
  kind: "engagement";
  lead: Lead;
  reason: string;
};

export type LeadsWriteActionsState<
  Lead extends BoardLead & { new_from_email?: boolean | null } = BoardLead & { new_from_email?: boolean | null },
  Detail extends DetailLead = DetailLead,
> = {
  readonly board: { readonly leads: readonly Lead[] } | null;
  actor: string | null;
  readonly epoch: number;
  detailEpoch: number;
  reviewEpoch: number;
  readonly detail: Detail | null;
  commandFeedback: string | null;
  proposal: StageProposal<Detail> | null;
  reviewTarget: ReviewDraft | null;
  pending: Pending<Lead> | null;
  writing: boolean;
  readonly identityReady: boolean;
  trigger: FocusIdentity | null;
};

type LeadsWriteActionsClient<Lead extends LeadRef> = {
  getActor: () => Promise<string | null>;
  getLeadDetail: (lead: { id: string }) => Promise<unknown>;
  linkClient: (lead: Lead, clientId: string, key: string, actor: string) => Promise<unknown>;
  claimLead: (lead: Lead, key: string, actor: string) => Promise<unknown>;
  recordStage: (lead: Lead, stage: string, review: StageReviewRequest, key: string, actor: string) => Promise<unknown>;
};

type LeadsWriteActionsPorts<Lead extends BoardLead & { new_from_email?: boolean | null }, Detail extends DetailLead> = {
  readonly doc: Document;
  readonly state: LeadsWriteActionsState<Lead, Detail>;
  readonly client: LeadsWriteActionsClient<Lead>;
  readonly engagement: EngagementWriter;
  readonly leadById: (id: string | null | undefined) => Lead | undefined;
  readonly canEditLead: (lead: Lead | Detail | null | undefined) => boolean;
  readonly validateLeadDetail: (value: unknown, id: string) => Detail;
  readonly closeDetailSilently: () => void;
  readonly clearPrivateView: () => void;
  readonly clearEmailBadge: (id: string) => void;
  readonly activationNode: () => HTMLFormElement | null;
  readonly activationReason: (form: HTMLFormElement) => HTMLInputElement;
  readonly paintWriteControls: () => void;
  readonly paintCommandFeedback: () => void;
  readonly refresh: () => Promise<boolean | undefined>;
  readonly authorizationFailure: (caught: unknown) => boolean;
  readonly selectDocRecord?: typeof defaultSelectDocRecord;
};

type LeadError = { code?: unknown; status?: unknown; name?: unknown };
type EngagementArgs = EngagementRequest;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const leadError = (error: unknown): LeadError => (isRecord(error) ? error : {});

export const reviewComplete = (
  lead: Pick<BoardLead, "stage" | "do_not_contact">,
  target: string,
  undoEventId: string | null | undefined,
): boolean => (undoEventId ? lead.stage : normalizedStage(lead)) === target;

export function createLeadsWriteActions<
  Lead extends BoardLead & { new_from_email?: boolean | null },
  Detail extends DetailLead,
>({
  doc,
  state,
  client,
  engagement,
  leadById,
  canEditLead,
  validateLeadDetail,
  closeDetailSilently,
  clearPrivateView,
  clearEmailBadge,
  activationNode,
  activationReason,
  paintWriteControls,
  paintCommandFeedback,
  refresh,
  authorizationFailure,
  selectDocRecord = defaultSelectDocRecord,
}: LeadsWriteActionsPorts<Lead, Detail>) {
  const { el, fragment } = dom(doc);
  const win = doc.defaultView || globalThis.window;
  const engagementChecks = new Set<string>();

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
  const buttonNode = (id: string) => nodeAs(id, win.HTMLButtonElement);

  const reviewAnswer = (actor: string | null, id: string, target: string, undoEventId: string | null | undefined) =>
    privateTextDraft(win, actor, "lead-review", id, target, undoEventId);

  function clearReviewAnswer(pending: Pending<Lead>) {
    if (pending.kind === "stage")
      reviewAnswer(pending.actor, pending.lead.id, pending.stage, pending.review.undo_event_id ?? null).write("");
  }

  function captureReviewDraft() {
    const draft = state.reviewTarget,
      input = node("stageQuestions").querySelector("textarea");
    if (draft && input) draft.answer = input.value;
    return draft;
  }

  function paintStageReview(
    draft: ReviewDraft,
    detail: Detail,
    review: StageReview,
    undo: unknown,
    updating: boolean,
    priorQuestion: string | null | undefined,
  ) {
    const { actor, id, target, undoEventId } = draft;
    if (review.question !== priorQuestion) {
      draft.answer = !updating && review.question ? reviewAnswer(actor, id, target, undoEventId).read() : "";
    }
    draft.question = review.question;
    state.proposal = { lead: detail, target, review, actor, undoEventId };
    node("stageContext").replaceChildren(
      fragment([
        el(
          "div",
          { class: "stage-proposal" },
          stageLabel(String(normalizedStage(detail))),
          " ",
          el("span", null, "→"),
          " ",
          stageLabel(target),
        ),
        el(
          "ul",
          { class: "stage-evidence" },
          review.evidence.length
            ? review.evidence.map((entry) =>
                el("li", null, el("b", null, summary(entry.summary)), " · ", shortDate(entry.occurred_at)),
              )
            : el("li", null, "No supporting mail or calendar entry"),
        ),
      ]),
    );
    if (!updating || review.question !== priorQuestion) {
      node("stageQuestions").replaceChildren(
        fragment(
          review.question
            ? el(
                "label",
                null,
                review.question,
                el("textarea", { name: "answer", required: "", maxlength: "1000", autofocus: "" }),
              )
            : "",
        ),
      );
      const input = node("stageQuestions").querySelector("textarea");
      if (input) input.value = draft.answer;
    }
    for (const input of node("stageQuestions").querySelectorAll("textarea")) input.disabled = false;
    const save = buttonNode("saveStage");
    save.disabled = false;
    save.textContent = undo
      ? "Restore stage"
      : target === "archived"
        ? "Archive lead"
        : `Confirm ${stageLabel(target)}`;
    if (!updating || review.question !== priorQuestion) node("stageQuestions").querySelector("textarea")?.focus();
  }

  function validateReviewLead(
    detail: Detail | null | undefined,
    id: string,
    target: string,
    undoEventId: string | null,
  ) {
    if (
      !detail ||
      !canEditLead(detail) ||
      detail.id !== id ||
      !eligibleLead(detail) ||
      reviewComplete(detail, target, undoEventId)
    ) {
      state.proposal = null;
      dialogNode("stageDialog").close();
      return;
    }
    validateLeadDetail(detail, id);
    const undo = undoEventId ? undoReview(detail) : null;
    if (undoEventId && (undo?.stage_review.undo_event_id !== undoEventId || undo.stage !== target)) {
      dialogNode("stageDialog").close();
      return;
    }
    return { detail, undo };
  }

  async function openReview(
    id: string | undefined,
    target: string | undefined,
    {
      updating = false,
      undoEventId = null,
      draft = null,
    }: { updating?: boolean; undoEventId?: string | null; draft?: ReviewDraft | null } = {},
  ) {
    const lead = leadById(id);
    if (
      !id ||
      target === undefined ||
      !lead ||
      !hasLeadVersion(lead) ||
      !state.identityReady ||
      state.writing ||
      state.pending ||
      reviewComplete(lead, target, undoEventId) ||
      (!undoEventId && !FILTER_STAGES.some(([key]) => key === target))
    )
      return;
    if (updating) draft = captureReviewDraft();
    if (
      !draft ||
      draft.actor !== state.actor ||
      draft.id !== id ||
      draft.target !== target ||
      draft.undoEventId !== undoEventId
    ) {
      draft = { id, target, undoEventId, actor: state.actor, question: null, answer: "" };
    }
    const priorQuestion = draft.question;
    state.proposal = null;
    if (!updating) {
      if (!dialogNode("leadDetail").open) state.trigger = focusIdentity(doc.activeElement);
      ++state.detailEpoch;
      closeDetailSilently();
    }
    selectDocRecord("lead", id);
    state.reviewTarget = draft;
    const epoch = ++state.reviewEpoch,
      actor = state.actor;
    node("stageTitle").textContent = `Doc · ${leadTitle(lead)}`;
    if (!updating) {
      node("stageContext").replaceChildren(fragment(el("p", { class: "empty" }, "Checking correspondence…")));
      node("stageQuestions").replaceChildren();
      dialogNode("stageDialog").showModal();
    }
    buttonNode("saveStage").disabled = true;
    node("stageError").hidden = true;
    try {
      const response = detailRead<Detail>(await client.getLeadDetail(lead));
      if (
        epoch !== state.reviewEpoch ||
        actor !== state.actor ||
        state.reviewTarget !== draft ||
        !dialogNode("stageDialog").open
      )
        return;
      const checked = validateReviewLead(response.detail, id, target, undoEventId);
      if (!checked) return;
      const { detail, undo } = checked;
      const review: StageReview = undo
        ? { evidence: [], question: undo.question, reason: undo.stage_review.reason }
        : stageReview(detail, target);
      paintStageReview(draft, detail, review, undo, updating, priorQuestion);
    } catch (error) {
      if (epoch !== state.reviewEpoch || authorizationFailure(error)) return;
      node("stageError").textContent = "Correspondence unavailable · reconnecting…";
      node("stageError").hidden = false;
    }
  }

  async function command(intent: PendingIntent<Lead> | EngagementIntent<Lead>) {
    if (!state.identityReady || !canEditLead(intent.lead)) return;
    if (intent.kind === "engagement") {
      const clientId = intent.lead.prospect_client_id;
      return executeEngagement({
        client_id: String(clientId),
        base_version: Number(intent.lead.prospect_client_version),
        status: "active",
        reason: intent.reason,
        human_quote: intent.reason,
        expected_actor: state.actor,
      });
    }
    if (state.writing || state.pending) return;
    state.commandFeedback = null;
    state.pending = { ...intent, key: win.crypto.randomUUID(), actor: state.actor };
    return executePending();
  }

  function canChangeEngagement(current: Detail, args: EngagementArgs) {
    return (
      canEditLead(current) &&
      current.prospect_client_id === args.client_id &&
      current.prospect_client_version === args.base_version
    );
  }

  function showChangedEngagementLead(args: EngagementArgs) {
    const form = activationNode();
    if (form && state.detail?.prospect_client_id === args.client_id) activationReason(form).value = String(args.reason);
    state.commandFeedback =
      "This prospect changed. Review the current record and your kept reason before confirming again.";
    paintCommandFeedback();
  }

  async function executeEngagement(args: EngagementArgs | undefined) {
    if (!args || engagement.get(args.client_id, state.actor)?.sending || engagementChecks.has(args.client_id)) return;
    if (!engagement.get(args.client_id, state.actor)) {
      engagementChecks.add(args.client_id);
      try {
        const lead = state.board?.leads.find((row) => row.prospect_client_id === args.client_id);
        if (!lead) throw new Error("Prospect unavailable");
        const current = validateLeadDetail(detailRead<Detail>(await client.getLeadDetail(lead)).detail, lead.id);
        if (state.actor !== args.expected_actor) return;
        if (!canChangeEngagement(current, args)) {
          await refresh();
          showChangedEngagementLead(args);
          return;
        }
      } catch (error) {
        if (authorizationFailure(error)) return;
        state.commandFeedback = "Change not sent. The current prospect could not be verified.";
        paintCommandFeedback();
        return;
      } finally {
        engagementChecks.delete(args.client_id);
      }
    }
    return sendEngagement(args);
  }

  async function sendEngagement(args: EngagementArgs) {
    const status = engagement.get(args.client_id, state.actor)?.request.status || args.status;
    state.commandFeedback = null;
    const operation = engagement(args, {
      readBack: async () => {
        if ((await refresh()) !== true) return null;
        const lead = state.board?.leads.find((row) => row.prospect_client_id === args.client_id);
        return {
          client_id: lead?.prospect_client_id ?? undefined,
          status: lead?.prospect_engagement_status ?? undefined,
          version: lead?.prospect_client_version,
        };
      },
      beforeSend: async (request) => {
        const actor = await client.getActor();
        if (actor !== request.expected_actor) {
          clearPrivateView();
          state.actor = actor;
          await refresh();
          throw Object.assign(new Error("Account changed"), { code: "account_changed" });
        }
      },
    });
    paintCommandFeedback();
    try {
      await operation;
      if (state.actor !== args.expected_actor) return;
      node("moveAnnouncement").textContent =
        status === "active" ? "Prospect returned to the deal board" : "Prospect returned to Leads";
      await refresh();
    } catch (error) {
      if (state.actor !== args.expected_actor || authorizationFailure(error)) return;
      if (!engagement.get(args.client_id, state.actor))
        state.commandFeedback = leadError(error).code === "version_conflict" ? "Lead updated" : "Change unavailable";
      await refresh();
    } finally {
      paintCommandFeedback();
    }
  }

  function showChangedPendingLead() {
    const message = "This lead changed. Review the current record before confirming again.";
    state.commandFeedback = message;
    node("stageError").textContent = message;
    node("stageError").hidden = false;
    paintCommandFeedback();
  }

  function confirmPendingLead(pending: Pending<Lead>, claim: unknown) {
    clearReviewAnswer(pending);
    if (isRecord(claim) && claim.lead_id === pending.lead.id && leadById(pending.lead.id)?.new_from_email)
      clearEmailBadge(pending.lead.id);
    state.pending = null;
    state.commandFeedback = null;
    dialogNode("stageDialog").close();
    node("moveAnnouncement").textContent =
      pending.kind === "link"
        ? "Client linked"
        : pending.kind === "claim"
          ? "Lead claimed"
          : pending.review.undo_event_id
            ? "Stage restored"
            : `Moved to ${stageLabel(pending.stage)}`;
  }

  function showLeadWriteFailure(caught: unknown) {
    const refusals: Record<string, string> = {
      lead_not_claimable: "This lead is no longer available to claim. Reload to see its current status.",
      lead_not_linkable: "This lead cannot be linked to a client now. Reload to see its current status.",
      client_not_found: "That client could not be found. Reload and choose an existing client.",
      client_not_suggested:
        "That client isn't one of this lead's matches. Reload and pick one of the suggested clients.",
      account_changed: "Your account changed. Reload Leads before saving again.",
    };
    const code = String(leadError(caught).code);
    const message =
      code === "unknown_outcome"
        ? "Confirmation pending · checking current stage…"
        : ["version_conflict", "undo_changed"].includes(code)
          ? "Lead updated"
          : refusals[code] || "Change unavailable";
    state.commandFeedback = message;
    node("stageError").textContent = message;
    node("stageError").hidden = false;
    paintCommandFeedback();
  }

  function canSendPendingLead(actor: string | null, pending: Pending<Lead>): actor is string {
    return Boolean(actor) && actor === pending.actor;
  }

  function currentPendingLead(pending: Pending<Lead>, epoch: number) {
    return epoch === state.epoch && state.pending === pending;
  }

  function pendingLeadAccountChanged(actor: string | null) {
    if (!actor) {
      authorizationFailure({ code: "unauthorized" });
      return;
    }
    clearPrivateView();
    state.actor = actor;
    return refresh();
  }

  function recoverLeadWrite(error: unknown, mutationAttempted: boolean) {
    const code = leadError(error).code;
    if (mutationAttempted && code !== "unknown_outcome") state.pending = null;
    showLeadWriteFailure(error);
    if (code !== "unknown_outcome") state.writing = false;
  }

  async function executePending() {
    if (state.writing || !state.pending) return;
    state.writing = true;
    paintWriteControls();
    buttonNode("saveStage").disabled = true;
    const pending = state.pending,
      epoch = state.epoch;
    let mutationAttempted = false;
    try {
      const actor = await client.getActor();
      if (epoch !== state.epoch) return;
      if (!canSendPendingLead(actor, pending)) {
        const refreshAccount = pendingLeadAccountChanged(actor);
        if (refreshAccount) await refreshAccount;
        return;
      }
      // A review can remain open while a partner edits. Check the exact lead
      // once before sending; an unanswered write keeps its reviewed request.
      if (!pending.attempted) {
        const current = detailRead<Detail>(await client.getLeadDetail(pending.lead)).detail;
        if (!currentPendingLead(pending, epoch)) return;
        const checked = validateLeadDetail(current, pending.lead.id);
        if (checked.base_version !== pending.lead.base_version) {
          state.pending = null;
          state.writing = false;
          await refresh();
          showChangedPendingLead();
          return;
        }
        pending.attempted = true;
      }
      mutationAttempted = true;
      let claim: unknown;
      if (pending.kind === "link") await client.linkClient(pending.lead, String(pending.clientId), pending.key, actor);
      else if (pending.kind === "claim") claim = await client.claimLead(pending.lead, pending.key, actor);
      else await client.recordStage(pending.lead, pending.stage, pending.review, pending.key, actor);
      if (state.pending !== pending || state.actor !== actor) return;
      confirmPendingLead(pending, claim);
      await refresh();
    } catch (error) {
      if (state.pending !== pending) return;
      if (authorizationFailure(error)) return;
      recoverLeadWrite(error, mutationAttempted);
      await refresh(); // Read only. An unknown write is never sent again automatically.
      paintCommandFeedback();
    } finally {
      state.writing = false;
      paintCommandFeedback();
    }
  }

  return {
    reviewAnswer,
    clearReviewAnswer,
    captureReviewDraft,
    paintStageReview,
    validateReviewLead,
    openReview,
    command,
    canChangeEngagement,
    showChangedEngagementLead,
    executeEngagement,
    sendEngagement,
    showChangedPendingLead,
    confirmPendingLead,
    showLeadWriteFailure,
    canSendPendingLead,
    currentPendingLead,
    pendingLeadAccountChanged,
    recoverLeadWrite,
    executePending,
  };
}
