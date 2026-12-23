import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { BoardLead } from "../src/ui/js/leads-board-views.ts";
import type { DetailLead } from "../src/ui/js/leads-detail-views.ts";
import {
  createLeadsWriteActions,
  type LeadsWriteActionsState,
  type Pending,
  type ReviewDraft,
  reviewComplete,
  type StageReview,
} from "../src/ui/js/leads-write-actions.ts";
import {
  createEngagementWriter,
  type EngagementRequest,
  type EngagementWriter,
} from "../src/ui/js/prospect-engagement.ts";
import { id, lead } from "./leads-workspace-fixture.ts";

const html = readFileSync(new URL("../leads.html", import.meta.url), "utf8");

type TestLead = BoardLead & { new_from_email?: boolean | null };

function isDetailLead(value: unknown): value is DetailLead {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "correspondence" in value &&
    Array.isArray(value.correspondence) &&
    "stage_history" in value &&
    Array.isArray(value.stage_history)
  );
}

function boardLead(n: number, fields: Partial<TestLead> = {}): TestLead {
  return {
    ...lead(n),
    ...fields,
  };
}

function detailLead(n: number, fields: Partial<DetailLead> = {}): DetailLead {
  return {
    ...lead(n),
    revision: `rev-${n}`,
    correspondence: [],
    stage_history: [],
    ...fields,
  };
}

function patchDialog(dialog: HTMLDialogElement) {
  let open = false;
  let modal = false;
  Object.defineProperty(dialog, "open", {
    configurable: true,
    get: () => open,
    set: (value: boolean) => {
      open = Boolean(value);
      if (open) dialog.setAttribute("open", "");
      else dialog.removeAttribute("open");
    },
  });
  dialog.show = () => {
    open = true;
    modal = false;
    dialog.setAttribute("open", "");
  };
  dialog.showModal = () => {
    open = true;
    modal = true;
    dialog.setAttribute("open", "");
  };
  dialog.close = () => {
    open = false;
    modal = false;
    dialog.removeAttribute("open");
  };
  return { isModal: () => modal };
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
  };
}

function createHarness(
  options: {
    leads?: TestLead[];
    state?: Partial<LeadsWriteActionsState<TestLead, DetailLead>>;
    canEdit?: (lead: TestLead | DetailLead | null | undefined) => boolean;
    getActor?: () => Promise<string | null>;
    getLeadDetail?: (lead: { id: string }) => Promise<unknown>;
    linkClient?: (lead: TestLead, clientId: string, key: string, actor: string) => Promise<unknown>;
    claimLead?: (lead: TestLead, key: string, actor: string) => Promise<unknown>;
    recordStage?: (lead: TestLead, stage: string, review: unknown, key: string, actor: string) => Promise<unknown>;
    setProspectEngagementStatus?: (request: Readonly<EngagementRequest>) => Promise<unknown>;
    engagement?: EngagementWriter;
    refresh?: () => Promise<boolean | undefined>;
    authorizationFailure?: (error: unknown) => boolean;
    withActivationForm?: boolean;
  } = {},
) {
  const domWindow = new JSDOM(html, { url: "https://example.test/leads" }).window;
  const doc = domWindow.document;

  if (typeof domWindow.crypto?.randomUUID !== "function") {
    let counter = 0;
    Object.defineProperty(domWindow, "crypto", {
      configurable: true,
      value: {
        randomUUID: () => `40000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
      },
    });
  }

  function find<E extends HTMLElement = HTMLElement>(selector: string): E {
    const found = doc.querySelector<E>(selector);
    assert.ok(found, selector);
    return found;
  }

  const stageDialog = find<HTMLDialogElement>("#stageDialog");
  const detailDialog = find<HTMLDialogElement>("#leadDetail");
  const stageDialogState = patchDialog(stageDialog);
  patchDialog(detailDialog);

  let activationForm: HTMLFormElement | null = null;
  let activationInput: HTMLInputElement | null = null;
  if (options.withActivationForm) {
    activationForm = doc.createElement("form");
    activationInput = doc.createElement("input");
    activationInput.name = "reason";
    activationForm.append(activationInput);
    find("#detailBody").append(activationForm);
  }

  const boardLeads = options.leads ?? [boardLead(1), boardLead(2)];
  type MutableWriteState = {
    -readonly [K in keyof LeadsWriteActionsState<TestLead, DetailLead>]: LeadsWriteActionsState<
      TestLead,
      DetailLead
    >[K];
  };
  const state: MutableWriteState = {
    board: { leads: boardLeads },
    actor: "joe",
    epoch: 1,
    detailEpoch: 0,
    reviewEpoch: 0,
    detail: null,
    commandFeedback: null,
    proposal: null,
    reviewTarget: null,
    pending: null,
    writing: false,
    identityReady: true,
    trigger: null,
    ...options.state,
  };

  const calls: string[] = [];
  const detailCalls: { id: string }[] = [];
  const linkCalls: { lead: TestLead; clientId: string; key: string; actor: string }[] = [];
  const claimCalls: { lead: TestLead; key: string; actor: string }[] = [];
  const stageCalls: { lead: TestLead; stage: string; review: unknown; key: string; actor: string }[] = [];
  const engagementCalls: Readonly<EngagementRequest>[] = [];
  const clearedEmailBadges: string[] = [];
  const authFailures: unknown[] = [];
  const docSelections: { kind: string | null; id: string | null }[] = [];

  const engagementStorage = createMemoryStorage();
  const engagement =
    options.engagement ??
    createEngagementWriter(
      async (request) => {
        engagementCalls.push(request);
        if (options.setProspectEngagementStatus) return options.setProspectEngagementStatus(request);
        return { ok: true };
      },
      { storage: engagementStorage, uuid: () => "50000000-0000-4000-8000-000000000001" },
    );

  const actions = createLeadsWriteActions<TestLead, DetailLead>({
    doc,
    state,
    client: {
      getActor: async () => (options.getActor ? options.getActor() : state.actor),
      getLeadDetail: async (target) => {
        detailCalls.push({ id: target.id });
        if (options.getLeadDetail) return options.getLeadDetail(target);
        return { detail: detailLead(1, { id: target.id }) };
      },
      linkClient: async (target, clientId, key, actor) => {
        linkCalls.push({ lead: target, clientId, key, actor });
        if (options.linkClient) return options.linkClient(target, clientId, key, actor);
        return { ok: true };
      },
      claimLead: async (target, key, actor) => {
        claimCalls.push({ lead: target, key, actor });
        if (options.claimLead) return options.claimLead(target, key, actor);
        return { ok: true, lead_id: target.id };
      },
      recordStage: async (target, stage, review, key, actor) => {
        stageCalls.push({ lead: target, stage, review, key, actor });
        if (options.recordStage) return options.recordStage(target, stage, review, key, actor);
        return { ok: true };
      },
    },
    engagement,
    leadById: (leadId) => state.board?.leads.find((row) => row.id === leadId),
    canEditLead: (target) => Boolean(target) && (options.canEdit ? options.canEdit(target) : true),
    validateLeadDetail: (value, expectedId) => {
      assert.ok(isDetailLead(value));
      assert.equal(value.id, expectedId);
      return value;
    },
    closeDetailSilently: () => {
      detailDialog.close();
      calls.push("closeDetailSilently");
    },
    clearPrivateView: () => {
      calls.push("clearPrivateView");
    },
    clearEmailBadge: (leadId) => {
      clearedEmailBadges.push(leadId);
      calls.push(`clearEmailBadge:${leadId}`);
    },
    activationNode: () => activationForm,
    activationReason: (form) => {
      const input = form.querySelector<HTMLInputElement>('input[name="reason"]');
      assert.ok(input);
      return input;
    },
    paintWriteControls: () => {
      calls.push("paintWriteControls");
    },
    paintCommandFeedback: () => {
      calls.push("paintCommandFeedback");
    },
    refresh: async () => {
      calls.push("refresh");
      return options.refresh ? options.refresh() : true;
    },
    authorizationFailure: (error) => {
      authFailures.push(error);
      return options.authorizationFailure ? options.authorizationFailure(error) : false;
    },
    selectDocRecord: (kind, recordId) => {
      docSelections.push({ kind, id: recordId });
    },
  });

  return {
    domWindow,
    doc,
    find,
    stageDialog,
    stageDialogState,
    detailDialog,
    activationInput,
    state,
    engagement,
    actions,
    calls,
    detailCalls,
    linkCalls,
    claimCalls,
    stageCalls,
    engagementCalls,
    clearedEmailBadges,
    authFailures,
    docSelections,
  };
}

test("paintStageReview renders transition, evidence, persisted answer draft, and button labels", () => {
  const { actions, domWindow, find, state } = createHarness();
  const detail = detailLead(1, { stage: "new" });
  const draft: ReviewDraft = {
    id: detail.id,
    target: "engaged",
    undoEventId: null,
    actor: "joe",
    question: null,
    answer: "",
  };

  actions.reviewAnswer("joe", detail.id, "engaged", null).write("Confirmed call on Tuesday.");

  const reviewWithQuestion: StageReview = {
    evidence: [],
    question: "What contact has taken place?",
    reason: null,
  };
  actions.paintStageReview(draft, detail, reviewWithQuestion, null, false, null);

  assert.equal(draft.question, "What contact has taken place?");
  assert.equal(draft.answer, "Confirmed call on Tuesday.");
  assert.equal(state.proposal?.target, "engaged");
  assert.equal(state.proposal?.lead, detail);
  assert.equal(find("#stageContext .stage-proposal").textContent, "New → Engaged");
  assert.equal(find("#stageContext .stage-evidence li").textContent, "No supporting mail or calendar entry");
  const textarea = find<HTMLTextAreaElement>("#stageQuestions textarea");
  assert.equal(textarea.value, "Confirmed call on Tuesday.");
  assert.equal(textarea.disabled, false);
  assert.equal(domWindow.document.activeElement, textarea);
  assert.equal(find<HTMLButtonElement>("#saveStage").disabled, false);
  assert.equal(find<HTMLButtonElement>("#saveStage").textContent, "Confirm Engaged");

  // captureReviewDraft keeps the live textarea value on state.reviewTarget.
  state.reviewTarget = draft;
  textarea.value = "Updated note in dialog";
  assert.equal(actions.captureReviewDraft()?.answer, "Updated note in dialog");

  // Updating with the same question keeps the existing textarea element intact.
  actions.paintStageReview(draft, detail, reviewWithQuestion, null, true, reviewWithQuestion.question);
  assert.equal(find<HTMLTextAreaElement>("#stageQuestions textarea"), textarea);
  assert.equal(textarea.value, "Updated note in dialog");

  // Updating with a changed question clears answer without re-reading storage.
  const archiveReview: StageReview = {
    evidence: [
      { id: id(600), kind: "email_in", occurred_at: "2026-10-01T10:00:00Z", summary: "Not looking now.\n\nDetails" },
    ],
    question: "Why has this lead ended?",
    reason: null,
  };
  const archiveDraft: ReviewDraft = { ...draft, target: "archived" };
  actions.paintStageReview(archiveDraft, detail, archiveReview, null, true, reviewWithQuestion.question);
  assert.equal(archiveDraft.answer, "");
  assert.equal(find<HTMLTextAreaElement>("#stageQuestions textarea").value, "");
  assert.match(find("#stageContext .stage-evidence li").textContent ?? "", /Not looking now\./);
  assert.equal(find<HTMLButtonElement>("#saveStage").textContent, "Archive lead");

  // Undo review switches CTA to "Restore stage" and handles evidence-only review with no question.
  const evidenceOnly: StageReview = {
    evidence: [{ id: id(601), kind: "meeting", occurred_at: "2026-10-01T12:00:00Z", summary: "Site tour held" }],
    question: null,
    reason: "Meeting held",
  };
  actions.paintStageReview(draft, detail, evidenceOnly, { stage: "outreach_active" }, false, "old");
  assert.equal(find("#stageQuestions").querySelector("textarea"), null);
  assert.equal(find<HTMLButtonElement>("#saveStage").textContent, "Restore stage");

  // clearReviewAnswer clears persisted stage draft but leaves claim pending alone.
  actions.clearReviewAnswer({ kind: "claim", lead: boardLead(1), key: "k1", actor: "joe" });
  assert.equal(actions.reviewAnswer("joe", detail.id, "engaged", null).read(), "Confirmed call on Tuesday.");
  actions.clearReviewAnswer({
    kind: "stage",
    lead: boardLead(1),
    stage: "engaged",
    review: { reason: "Call" },
    key: "k2",
    actor: "joe",
  });
  assert.equal(actions.reviewAnswer("joe", detail.id, "engaged", null).read(), "");
});

test("validateReviewLead and openReview enforce eligibility, undo checks, loading state, and stale guards", async () => {
  assert.equal(reviewComplete(boardLead(1, { stage: "closed_lost" }), "nurture_drip", null), true);
  assert.equal(reviewComplete(boardLead(1, { stage: "closed_lost" }), "nurture_drip", id(500)), false);
  assert.equal(reviewComplete(boardLead(1, { stage: "closed_lost" }), "closed_lost", id(500)), true);

  const autoMovedLead = boardLead(10, {
    stage: "engaged",
    last_stage_move: {
      event_id: id(500),
      from: "outreach_active",
      to: "engaged",
      automatic: true,
    },
  });
  const autoMovedDetail = detailLead(10, {
    stage: "engaged",
    last_stage_move: {
      event_id: id(500),
      from: "outreach_active",
      to: "engaged",
      automatic: true,
    },
  });

  let detailResponse: () => Promise<unknown> = async () => ({
    detail: detailLead(1, {
      correspondence: [
        { id: id(600), kind: "email_in", occurred_at: "2026-10-01T10:00:00Z", summary: "Replied to schedule tour" },
      ],
    }),
  });
  let denyAuth = false;
  const {
    actions,
    find,
    stageDialog,
    stageDialogState,
    detailDialog,
    state,
    calls,
    detailCalls,
    docSelections,
    authFailures,
  } = createHarness({
    leads: [boardLead(1), autoMovedLead],
    getLeadDetail: () => detailResponse(),
    authorizationFailure: () => denyAuth,
  });

  // validateReviewLead closes stageDialog when ineligible, mismatched id, or already at target.
  stageDialog.showModal();
  state.proposal = {
    lead: detailLead(1),
    target: "engaged",
    review: { evidence: [], question: null, reason: null },
    actor: "joe",
    undoEventId: null,
  };
  assert.equal(actions.validateReviewLead(detailLead(1, { suppressed: true }), id(1), "engaged", null), undefined);
  assert.equal(stageDialog.open, false);
  assert.equal(state.proposal, null);

  stageDialog.showModal();
  assert.equal(actions.validateReviewLead(detailLead(2), id(1), "engaged", null), undefined);
  assert.equal(stageDialog.open, false);

  stageDialog.showModal();
  assert.equal(actions.validateReviewLead(autoMovedDetail, id(10), "outreach_active", id(999)), undefined);
  assert.equal(stageDialog.open, false);

  stageDialog.showModal();
  const validUndo = actions.validateReviewLead(autoMovedDetail, id(10), "outreach_active", id(500));
  assert.equal(validUndo?.undo?.stage_review.undo_event_id, id(500));

  // openReview exits early on invalid targets or busy state.
  await actions.openReview(id(1), "unknown_stage");
  assert.equal(detailCalls.length, 0);
  await actions.openReview(id(1), "new");
  assert.equal(detailCalls.length, 0);
  state.writing = true;
  await actions.openReview(id(1), "engaged");
  assert.equal(detailCalls.length, 0);
  state.writing = false;

  // Fresh openReview closes detail silently, opens stage dialog modal, and renders correspondence evidence.
  const proposal = () => state.proposal;
  detailDialog.show();
  const detailEpochBefore = state.detailEpoch;
  await actions.openReview(id(1), "engaged");
  assert.equal(detailDialog.open, false);
  assert.ok(calls.includes("closeDetailSilently"));
  assert.equal(state.detailEpoch, detailEpochBefore + 1);
  assert.equal(stageDialog.open, true);
  assert.equal(stageDialogState.isModal(), true);
  assert.deepEqual(docSelections.at(-1), { kind: "lead", id: id(1) });
  assert.equal(find("#stageTitle").textContent, "Doc · Dr. Example 1");
  assert.equal(proposal()?.review.reason, "Reply received");
  assert.equal(find<HTMLButtonElement>("#saveStage").textContent, "Confirm Engaged");

  // Undo openReview renders undo question and Restore stage button.
  detailResponse = async () => ({ detail: autoMovedDetail });
  await actions.openReview(id(10), "outreach_active", { undoEventId: id(500) });
  assert.equal(proposal()?.undoEventId, id(500));
  assert.equal(find<HTMLButtonElement>("#saveStage").textContent, "Restore stage");
  assert.match(find("#stageQuestions").textContent ?? "", /Why undo this automatic stage move\?/);

  // Stale epoch during fetch ignores response without overwriting state.proposal.
  detailResponse = async () => {
    state.reviewEpoch += 1;
    return { detail: detailLead(1) };
  };
  await actions.openReview(id(1), "qualified");
  assert.equal(proposal(), null);

  // Transient error displays correspondence unavailable; authorizationFailure suppresses it.
  detailResponse = async () => {
    throw Object.assign(new Error("offline"), { code: "network_error" });
  };
  await actions.openReview(id(1), "qualified");
  assert.equal(find("#stageError").hidden, false);
  assert.equal(find("#stageError").textContent, "Correspondence unavailable · reconnecting…");

  denyAuth = true;
  detailResponse = async () => {
    throw Object.assign(new Error("denied"), { status: 401, code: "not_authenticated" });
  };
  await actions.openReview(id(1), "qualified");
  assert.equal(authFailures.length, 2);
  assert.equal(find("#stageError").hidden, true);
});

test("command enforces readiness, editability, busy guards, and dispatches pending vs engagement writes", async () => {
  const prospect = boardLead(3, {
    prospect_client_id: id(800),
    prospect_client_version: 4,
    prospect_engagement_status: "inactive",
  });
  const prospectDetail = detailLead(3, {
    prospect_client_id: id(800),
    prospect_client_version: 4,
    prospect_engagement_status: "inactive",
  });
  let editable = true;
  const { actions, state, claimCalls, engagementCalls } = createHarness({
    leads: [boardLead(1), prospect],
    canEdit: () => editable,
    getLeadDetail: async (target) => ({
      detail: target.id === prospect.id ? prospectDetail : detailLead(1, { id: target.id }),
    }),
  });

  state.identityReady = false;
  await actions.command({ kind: "claim", lead: boardLead(1) });
  assert.equal(claimCalls.length, 0);

  state.identityReady = true;
  editable = false;
  await actions.command({ kind: "claim", lead: boardLead(1) });
  assert.equal(claimCalls.length, 0);

  editable = true;
  state.pending = { kind: "claim", lead: boardLead(1), key: "busy-key", actor: "joe" };
  await actions.command({ kind: "claim", lead: boardLead(1) });
  assert.equal(claimCalls.length, 0);

  // Engagement intent dispatches even while another non-engagement pending write exists.
  await actions.command({ kind: "engagement", lead: prospect, reason: "Ready to tour" });
  assert.equal(engagementCalls.length, 1);
  assert.equal(engagementCalls[0]?.client_id, id(800));
  assert.equal(engagementCalls[0]?.base_version, 4);
  assert.equal(engagementCalls[0]?.status, "active");
  assert.equal(engagementCalls[0]?.reason, "Ready to tour");
  assert.equal(engagementCalls[0]?.human_quote, "Ready to tour");
  assert.equal(engagementCalls[0]?.expected_actor, "joe");

  // Pending write dispatches with a generated UUID key once idle.
  state.pending = null;
  await actions.command({ kind: "claim", lead: boardLead(1) });
  assert.equal(claimCalls.length, 1);
  assert.match(claimCalls[0]?.key ?? "", /^[0-9a-f-]{36}$/);
  assert.equal(claimCalls[0]?.actor, "joe");
});

test("executeEngagement and sendEngagement handle verification, conflicts, account change, and failure recovery", async () => {
  const prospect = boardLead(4, {
    prospect_client_id: id(804),
    prospect_client_version: 2,
    prospect_engagement_status: "inactive",
  });
  let fetchedDetail = detailLead(4, {
    prospect_client_id: id(804),
    prospect_client_version: 2,
    prospect_engagement_status: "inactive",
  });
  let actorValue: string | null = "joe";
  let sendBehavior: (request: Readonly<EngagementRequest>) => Promise<unknown> = async () => ({ ok: true });
  let detailShouldFail: Error | null = null;
  let refreshResult: boolean | undefined = true;

  const { actions, find, state, activationInput, calls, engagementCalls } = createHarness({
    leads: [prospect],
    withActivationForm: true,
    state: {
      detail: fetchedDetail,
    },
    getActor: async () => actorValue,
    getLeadDetail: async () => {
      if (detailShouldFail) throw detailShouldFail;
      return { detail: fetchedDetail };
    },
    setProspectEngagementStatus: (request) => sendBehavior(request),
    refresh: async () => refreshResult,
  });

  const args: EngagementRequest = {
    client_id: id(804),
    base_version: 2,
    status: "active",
    reason: "Signed buyer rep",
    human_quote: "Signed buyer rep",
    expected_actor: "joe",
  };

  assert.equal(actions.canChangeEngagement(fetchedDetail, args), true);
  assert.equal(actions.canChangeEngagement({ ...fetchedDetail, prospect_client_version: 3 }, args), false);

  // Version drift before send refreshes and restores kept reason on the activation form.
  fetchedDetail = { ...fetchedDetail, prospect_client_version: 3 };
  await actions.executeEngagement(args);
  assert.equal(engagementCalls.length, 0);
  assert.equal(activationInput?.value, "Signed buyer rep");
  assert.equal(
    state.commandFeedback,
    "This prospect changed. Review the current record and your kept reason before confirming again.",
  );

  // Verification read failure reports inability to verify.
  fetchedDetail = { ...fetchedDetail, prospect_client_version: 2 };
  detailShouldFail = new Error("timeout");
  await actions.executeEngagement(args);
  assert.equal(state.commandFeedback, "Change not sent. The current prospect could not be verified.");
  detailShouldFail = null;

  // Successful activation announces return to deal board and refreshes.
  await actions.executeEngagement(args);
  assert.equal(engagementCalls.length, 1);
  assert.equal(find("#moveAnnouncement").textContent, "Prospect returned to the deal board");

  // Inactive return announces return to Leads.
  await actions.executeEngagement({ ...args, status: "inactive" });
  assert.equal(find("#moveAnnouncement").textContent, "Prospect returned to Leads");

  // Confirmed version_conflict sets "Lead updated" after engagement clears entry.
  sendBehavior = async () => {
    throw Object.assign(new Error("conflict"), { code: "version_conflict" });
  };
  await actions.executeEngagement(args);
  assert.equal(state.commandFeedback, "Lead updated");

  // Other confirmed refusal sets "Change unavailable".
  sendBehavior = async () => {
    throw Object.assign(new Error("protected"), { code: "prospect_lead_protected" });
  };
  await actions.executeEngagement(args);
  assert.equal(state.commandFeedback, "Change unavailable");

  // Account change during beforeSend clears private view and updates actor without setting error feedback.
  actorValue = "dell";
  calls.length = 0;
  state.commandFeedback = null;
  sendBehavior = async () => ({ ok: true });
  await actions.executeEngagement(args);
  assert.ok(calls.includes("clearPrivateView"));
  assert.equal(state.actor, "dell");
  assert.equal(state.commandFeedback, null);

  // Unknown outcome keeps the engagement entry pending without overwriting commandFeedback.
  actorValue = "dell";
  refreshResult = false;
  sendBehavior = async () => {
    throw Object.assign(new Error("dropped"), { code: "network_error" });
  };
  await actions.executeEngagement({ ...args, expected_actor: "dell" });
  assert.equal(state.commandFeedback, null);
});

test("executePending handles link/claim/stage confirmation, version conflicts, account changes, and retryable recovery", async () => {
  const emailLead = boardLead(1, { new_from_email: true, base_version: 2 });
  let actorValue: string | null = "joe";
  let fetchedDetail = detailLead(1, { base_version: 2, new_from_email: true });
  let stageError: unknown = null;
  let linkError: unknown = null;

  const {
    actions,
    find,
    stageDialog,
    state,
    calls,
    detailCalls,
    linkCalls,
    claimCalls,
    stageCalls,
    clearedEmailBadges,
    authFailures,
  } = createHarness({
    leads: [emailLead],
    getActor: async () => actorValue,
    getLeadDetail: async () => ({ detail: fetchedDetail }),
    linkClient: async () => {
      if (linkError) throw linkError;
      return { ok: true };
    },
    recordStage: async () => {
      if (stageError) throw stageError;
      return { ok: true };
    },
  });

  // Claim success clears email badge, clears pending, closes stageDialog, and announces "Lead claimed".
  stageDialog.showModal();
  state.pending = { kind: "claim", lead: emailLead, key: "claim-1", actor: "joe" };
  await actions.executePending();
  assert.equal(claimCalls.length, 1);
  assert.deepEqual(clearedEmailBadges, [emailLead.id]);
  assert.equal(state.pending, null);
  assert.equal(state.writing, false);
  assert.equal(stageDialog.open, false);
  assert.equal(find("#moveAnnouncement").textContent, "Lead claimed");

  // Link success announces "Client linked".
  state.pending = { kind: "link", lead: emailLead, clientId: id(901), key: "link-1", actor: "joe" };
  await actions.executePending();
  assert.equal(linkCalls.length, 1);
  assert.equal(linkCalls[0]?.clientId, id(901));
  assert.equal(find("#moveAnnouncement").textContent, "Client linked");

  // Stage undo success clears saved answer draft and announces "Stage restored".
  actions.reviewAnswer("joe", emailLead.id, "outreach_active", id(500)).write("Accidental auto move");
  state.pending = {
    kind: "stage",
    lead: emailLead,
    stage: "outreach_active",
    review: { reason: "Undo automatic stage move", undo_event_id: id(500), human_quote: "Accidental auto move" },
    key: "undo-1",
    actor: "joe",
  };
  await actions.executePending();
  assert.equal(stageCalls.length, 1);
  assert.equal(actions.reviewAnswer("joe", emailLead.id, "outreach_active", id(500)).read(), "");
  assert.equal(find("#moveAnnouncement").textContent, "Stage restored");

  // Normal stage move announces "Moved to Qualified".
  state.pending = {
    kind: "stage",
    lead: emailLead,
    stage: "qualified",
    review: { reason: "Needs 2,000 sq ft" },
    key: "stage-1",
    actor: "joe",
  };
  await actions.executePending();
  assert.equal(find("#moveAnnouncement").textContent, "Moved to Qualified");

  // Pre-flight base_version mismatch aborts write and calls showChangedPendingLead.
  fetchedDetail = detailLead(1, { base_version: 5 });
  state.pending = { kind: "claim", lead: emailLead, key: "stale-ver", actor: "joe" };
  await actions.executePending();
  assert.equal(claimCalls.length, 1);
  assert.equal(state.pending, null);
  assert.equal(state.commandFeedback, "This lead changed. Review the current record before confirming again.");
  assert.equal(find("#stageError").textContent, state.commandFeedback);
  assert.equal(find("#stageError").hidden, false);

  // Unknown outcome keeps state.pending and pending.attempted = true; retry skips pre-flight detail read.
  fetchedDetail = detailLead(1, { base_version: 2 });
  stageError = Object.assign(new Error("unknown"), { code: "unknown_outcome" });
  const retryablePending: Pending<TestLead> = {
    kind: "stage",
    lead: emailLead,
    stage: "engaged",
    review: { reason: "Call completed" },
    key: "retry-key",
    actor: "joe",
  };
  state.pending = retryablePending;
  const detailsBeforeFirst = detailCalls.length;
  await actions.executePending();
  assert.equal(detailCalls.length, detailsBeforeFirst + 1);
  assert.equal(state.pending, retryablePending);
  assert.equal(retryablePending.attempted, true);
  assert.equal(state.commandFeedback, "Confirmation pending · checking current stage…");

  // Retry sends same key without re-reading detail.
  stageError = null;
  await actions.executePending();
  assert.equal(detailCalls.length, detailsBeforeFirst + 1);
  assert.equal(stageCalls.at(-1)?.key, "retry-key");
  assert.equal(state.pending, null);

  // Confirmed refusal after mutationAttempted clears state.pending and maps refusal code.
  linkError = Object.assign(new Error("not suggested"), { code: "client_not_suggested" });
  state.pending = { kind: "link", lead: emailLead, clientId: id(902), key: "refuse-1", actor: "joe" };
  await actions.executePending();
  assert.equal(state.pending, null);
  assert.equal(
    state.commandFeedback,
    "That client isn't one of this lead's matches. Reload and pick one of the suggested clients.",
  );
  linkError = null;

  // Version conflict error maps to "Lead updated".
  stageError = Object.assign(new Error("conflict"), { code: "version_conflict" });
  state.pending = {
    kind: "stage",
    lead: emailLead,
    stage: "engaged",
    review: { reason: "Call" },
    key: "conflict-1",
    actor: "joe",
  };
  await actions.executePending();
  assert.equal(state.pending, null);
  assert.equal(state.commandFeedback, "Lead updated");
  stageError = null;

  // Account changed to another partner calls clearPrivateView, updates state.actor, and refreshes.
  actorValue = "dell";
  calls.length = 0;
  state.pending = { kind: "claim", lead: emailLead, key: "acct-1", actor: "joe" };
  await actions.executePending();
  assert.ok(calls.includes("clearPrivateView"));
  assert.equal(state.actor, "dell");
  assert.ok(calls.includes("refresh"));

  // Account signed out (actor === null) delegates to authorizationFailure({ code: "unauthorized" }).
  actorValue = null;
  const authBefore = authFailures.length;
  state.pending = { kind: "claim", lead: emailLead, key: "acct-2", actor: "dell" };
  await actions.executePending();
  assert.equal(authFailures.length, authBefore + 1);
  assert.deepEqual(authFailures.at(-1), { code: "unauthorized" });
});
