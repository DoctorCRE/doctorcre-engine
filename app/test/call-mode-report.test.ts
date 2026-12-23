import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { JSDOM } from "jsdom";
import { createCallModeReport, type PostCallReportState } from "../src/ui/js/call-mode-report.ts";
import { required } from "./test-values.ts";

function fixture(
  t: TestContext,
  {
    engineSaves = false,
    engineSignIn = false,
    resolveQuestion = async (): Promise<Record<string, unknown>> => ({}),
    refreshPostCall = async () => {},
  }: {
    engineSaves?: boolean;
    engineSignIn?: boolean;
    resolveQuestion?: (session: string | null, id: string, resolution: string) => Promise<Record<string, unknown>>;
    refreshPostCall?: () => Promise<void>;
  } = {},
) {
  const dom = new JSDOM(
    '<section id="postCallPanel" hidden><p id="postCallStatus"></p><div id="postCallReport"></div></section>',
  );
  t.after(() => dom.window.close());
  const root = dom.window.document;
  const state: PostCallReportState = {
    eligibility: "available",
    postCall: {
      status: "review_ready",
      session: "fixture-session",
      weekly: true,
      report: null,
      error: null,
      contextReady: true,
      contextAttempted: true,
      questionEdits: new Map(),
      draftErrors: new Map(),
    },
  };
  let reviewVisible = false;
  const view = createCallModeReport({
    root,
    state,
    engineSaves,
    engineSignIn: () => engineSignIn,
    engineReportVisible: () => reviewVisible,
    dealName: (id) => (id === "fixture-deal" ? "Example lease" : undefined),
    dateLabel: (date) => `[${date}]`,
    resolveQuestion,
    refreshPostCall,
  });
  root.addEventListener("input", view.questionInput);
  return {
    ...view,
    state,
    post: state.postCall,
    panel: required(root.querySelector<HTMLElement>("#postCallPanel")),
    status: required(root.querySelector("#postCallStatus")),
    report: required(root.querySelector("#postCallReport")),
    showEngineReview: () => {
      reviewVisible = true;
    },
    enter(field: HTMLTextAreaElement, value: string) {
      field.value = value;
      field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    },
  };
}

const question = { id: "q1", question: "Which suite?", options: ["Suite A", { text: "Suite B" }] };
const draft = {
  draft_id: "d1",
  candidate_id: "c1",
  deal_id: "fixture-deal",
  content_hash: "fixture-hash",
  recipient_name: "Example Vendor",
  recipient_email: "vendor@example.test",
  subject: "Please confirm dates",
  body: "Could you confirm the delivery date?",
};

test("check notes prioritize unavailable checks and show readable flagged reasons", (t) => {
  const { checksNote } = fixture(t);
  const unavailable = checksNote({ checks: { unavailable: true, flagged: true, reasons: ["Ignore this"] } });
  assert.ok(unavailable);
  assert.equal(
    unavailable.outerHTML,
    '<p class="post-call-checks post-call-checks-unavailable">Automatic checks did not run for this item.</p>',
  );
  const flagged = checksNote({
    checks: { flagged: true, reasons: ["P-123 is missing", "Check 11111111-1111-4111-8111-111111111111"] },
  });
  assert.ok(flagged);
  assert.equal(flagged.getAttribute("role"), "alert");
  assert.deepEqual(
    [...flagged.querySelectorAll("li")].map((line) => line.textContent),
    ["unmatched participant is missing", "Check unmatched record"],
  );
  assert.equal(checksNote({}), "");
});

test("task cards keep due dates, status and partner-specific decisions visible", (t) => {
  const { taskCard } = fixture(t);
  const task = taskCard(
    {
      candidate_id: "task-1",
      deal_id: "fixture-deal",
      action: "Send the schedule",
      due_on: "2026-12-30",
      checks: { flagged: true },
    },
    "Dell",
  );
  assert.equal(task.dataset.postCallItem, "task-1");
  assert.equal(task.querySelector(".post-call-card-head b")?.textContent, "Example lease");
  assert.equal(task.querySelector("p")?.textContent, "Send the schedule");
  assert.equal(task.querySelector("small")?.textContent, "Due [2026-12-30]");
  assert.equal(task.querySelector('[role="alert"] b')?.textContent, "⚠ Flagged for review");
  const confirm = required(task.querySelector<HTMLButtonElement>("[data-post-call-confirm]"));
  assert.equal(confirm.textContent, "Confirm Dell task");
  assert.equal(confirm.dataset.candidateResolver, "post_call");
  assert.equal(task.querySelector('[data-post-call-skip="task-1"]')?.textContent, "Skip");
  assert.equal(taskCard({ candidate_status: "applied", candidate_id: "task-1" }, "Joe").querySelector("button"), null);
});

test("deal update cards remove raw change lines and retain reviewable proposals", (t) => {
  const { dealUpdateCard } = fixture(t);
  const update = dealUpdateCard({
    candidate_id: "update-1",
    deal_name: "Example deal",
    summary: "Lease discussed\nPhase moved to: legal\nNext date: 2026-12-30\nTour confirmed",
    phase_move: { candidate_id: "phase-1", value: "legal", applied_automatically: true },
    next_step: { candidate_id: "step-1", text: "Arrange tour", review_reason: "Confirm with the tenant" },
  });
  assert.equal(update.querySelector(":scope > p")?.textContent, "Lease discussed\nTour confirmed");
  assert.equal(
    update.querySelector('[data-post-call-confirm="update-1"]')?.getAttribute("data-candidate-resolver"),
    "legacy",
  );
  assert.equal(update.querySelector('[aria-label="Proposed phase"]'), null);
  const step = required(update.querySelector('section[aria-label="Proposed next step"]'));
  assert.equal(step.querySelector("p")?.textContent, "Arrange tour");
  assert.equal(step.querySelector("small")?.textContent, "No next date. Confirming clears the current date.");
  assert.equal(step.querySelector(".post-call-checks")?.textContent, "Confirm with the tenant");
  assert.equal(step.querySelector('[data-post-call-skip="step-1"]')?.textContent, "Skip next step");

  const captured = dealUpdateCard({
    candidate_id: "update-2",
    candidate_table: "capture_post_call_candidate",
    phase_move: { candidate_id: "phase-2", value: "legal" },
  });
  assert.equal(
    captured.querySelector('[data-post-call-confirm="update-2"]')?.getAttribute("data-candidate-resolver"),
    "post_call",
  );
  assert.match(captured.querySelector('[aria-label="Proposed phase"] p')?.textContent ?? "", /Move to Legal/);
});

test("question input and resolution preserve the draft, block duplicate submissions and render the receipt", async (t) => {
  const receipt = { review_questions: [{ ...question, resolved: true, resolution: "Suite B" }] };
  const response = Promise.withResolvers<Record<string, unknown>>();
  const resolve = t.mock.fn<
    (session: string | null, id: string, resolution: string) => Promise<Record<string, unknown>>
  >(() => response.promise);
  const view = fixture(t, { resolveQuestion: resolve });
  view.post.report = { review_questions: [question] };
  view.state.statusInFlight = { session: "fixture-session", sequence: 4 };
  view.state.statusSequence = 4;
  view.renderPostCall();
  const field = required(view.report.querySelector("textarea"));
  const button = required(view.report.querySelector<HTMLButtonElement>("[data-resolve-question]"));
  assert.equal(field.labels?.item(0)?.textContent, "Resolution ");
  assert.deepEqual(
    [...view.report.querySelectorAll('[aria-label="Possible answers"] span')].map((node) => node.textContent),
    ["Suite A", "Suite B"],
  );
  view.enter(field, "  ");
  assert.equal(button.disabled, true);
  await view.resolveQuestion("q1");
  assert.equal(resolve.mock.callCount(), 0);
  view.enter(field, " Suite B ");
  assert.equal(button.disabled, false);

  const saving = view.resolveQuestion("q1");
  assert.equal(view.report.querySelector("textarea")?.disabled, true);
  assert.equal(view.report.querySelector("[data-resolve-question]")?.textContent, "Resolving…");
  assert.equal(view.state.statusSequence, 5);
  assert.equal(view.state.statusInFlight, null);
  const duplicate = view.resolveQuestion("q1");
  assert.equal(resolve.mock.callCount(), 1);
  assert.deepEqual(resolve.mock.calls[0]?.arguments, ["fixture-session", "q1", "Suite B"]);
  response.resolve({ report: receipt, status: { state: "ready_review" } });
  await Promise.all([saving, duplicate]);
  assert.equal(view.state.statusSequence, 6);
  assert.equal(view.post.status, "review_ready");
  assert.equal(view.post.report, receipt);
  assert.equal(view.post.questionEdits.has("q1"), false);
  assert.equal(view.report.querySelector("textarea"), null);
  assert.equal(view.report.querySelector(".question p:last-child")?.textContent, "Resolved · Suite B");
});

const questionFailures = [
  {
    label: "missing question",
    error: Object.assign(new Error("Not found"), { status: 404 }),
    message: "This question could not be found. Refresh the report.",
  },
  {
    label: "rejected input",
    error: Object.assign(new Error("Bad request"), { status: 400 }),
    message: "Enter a resolution before trying again.",
  },
  {
    label: "conflict with a cause",
    error: Object.assign(new Error("Conflict", { cause: { message: "Report changed" } }), { status: 409 }),
    message: "Report changed",
  },
  {
    label: "outcome unknown",
    error: Object.assign(new Error("Check the resolution before retrying."), { outcomeUnknown: true }),
    message: "Check the resolution before retrying.",
  },
  {
    label: "already resolved",
    error: Object.assign(new Error("Conflict", { cause: { message: "already_resolved" } }), { status: 409 }),
    message: "Already resolved",
    refresh: true,
  },
  {
    label: "review state could not be verified",
    error: Object.assign(
      new Error("Conflict", { cause: { message: "Call Mode could not verify the post-call review state" } }),
      { status: 409 },
    ),
    message: "Already resolved",
    refresh: true,
  },
];

for (const { label, error, message, refresh } of questionFailures) {
  test(`question resolution keeps the typed answer after ${label}`, async (t) => {
    const refreshPostCall = t.mock.fn(async () => {});
    const view = fixture(t, {
      resolveQuestion: async () => {
        throw error;
      },
      refreshPostCall,
    });
    view.post.report = { review_questions: [question] };
    view.post.questionEdits.set("q1", { text: "Suite B" });
    await view.resolveQuestion("q1");
    assert.equal(view.report.querySelector('[role="alert"]')?.textContent, message);
    const field = required(view.report.querySelector("textarea"));
    assert.equal(field.value, "Suite B");
    assert.equal(field.disabled, false);
    assert.equal(refreshPostCall.mock.callCount(), refresh ? 1 : 0);
    view.enter(field, "Suite C");
    assert.deepEqual(view.post.questionEdits.get("q1"), { text: "Suite C" });
  });
}

test("an invalid question receipt produces a refresh message", async (t) => {
  const view = fixture(t, { resolveQuestion: async () => ({ report: {} }) });
  view.post.report = { review_questions: [question] };
  view.post.questionEdits.set("q1", { text: "Suite B" });
  await view.resolveQuestion("q1");
  assert.equal(
    view.report.querySelector('[role="alert"]')?.textContent,
    "The updated questions could not be read. Refresh the report to check the resolution.",
  );
  assert.equal(view.post.report.review_questions?.[0], question);
});

test("a question receipt from an earlier call cannot replace the current report", async (t) => {
  const response = Promise.withResolvers<Record<string, unknown>>();
  const view = fixture(t, { resolveQuestion: () => response.promise });
  view.post.report = { review_questions: [question] };
  view.post.questionEdits.set("q1", { text: "Suite B" });
  const pending = view.resolveQuestion("q1");
  view.state.callGeneration = 1;
  const nextReport = { review_questions: ["Which tenant?"] };
  view.post.report = nextReport;
  response.resolve({ report: { review_questions: [] } });
  await pending;
  assert.equal(view.post.report, nextReport);
});

test("draft cards retain the approval state, content hash and native or local skip action", (t) => {
  const view = fixture(t);
  const local = view.draftCard(draft);
  const native = view.draftCard(draft, true);
  assert.equal(local.querySelector("h5")?.textContent, draft.subject);
  assert.equal(local.querySelector(".draft-body")?.textContent, draft.body);
  assert.equal(local.querySelector('[data-post-call-skip="c1"]')?.getAttribute("data-candidate-resolver"), "post_call");
  assert.equal(native.querySelector('[data-dismiss-native-draft="d1"]')?.textContent, "Skip");
  assert.equal(native.querySelector("[data-post-call-skip]"), null);

  const cases = [
    { item: draft, label: "Approve and create Outlook draft", disabled: false },
    { item: { draft_id: "d1" }, label: "Preparing draft…", disabled: true },
    { item: { ...draft, status: "created" }, label: "Created in Outlook", disabled: true },
    { item: { ...draft, status: "already_created" }, label: "Created in Outlook", disabled: true },
    { item: { ...draft, status: "draft_created" }, label: "Created in Outlook", disabled: true },
    { item: { ...draft, idempotent: true }, label: "Created in Outlook", disabled: true },
    { item: { ...draft, status: "skipped" }, label: "Skipped", disabled: true },
    { item: { ...draft, status: "needs_attention" }, label: "Check Outlook for this draft", disabled: true },
  ];
  for (const { item, label, disabled } of cases) {
    const approve = required(view.draftCard(item).querySelector<HTMLButtonElement>(".create-draft"));
    assert.equal(approve.textContent, label);
    assert.equal(approve.disabled, disabled);
  }
  view.post.draftErrors.set("d1", "Outlook unavailable.");
  assert.equal(view.draftCard(draft).querySelector(".create-draft")?.textContent, "Retry Outlook draft");
  assert.equal(
    view.draftCard(draft).querySelector('[role="alert"]')?.textContent,
    "Outlook unavailable. Check the report before retrying.",
  );
  view.state.uncertainDrafts = new Map([["d1", { session: "fixture-session", hash: draft.content_hash }]]);
  const approve = required(view.draftCard(draft).querySelector<HTMLButtonElement>(".create-draft"));
  assert.equal(approve.textContent, "Check draft outcome");
  assert.equal(approve.dataset.contentHash, draft.content_hash);
  assert.equal(approve.disabled, false);
});

test("progress distinguishes pending automatic changes, timeout and settled counts", (t) => {
  const view = fixture(t);
  view.post.report = { automatic: { applied: 1, kept_for_review: 2 } };
  view.renderPostCall();
  assert.equal(view.status.querySelector("b")?.textContent, "Call processed. Applying the changes stated plainly…");
  assert.equal(view.status.querySelector(".post-call-spinner")?.getAttribute("aria-hidden"), "true");
  view.post.applyTimedOut = true;
  view.renderPostCall();
  assert.equal(
    view.status.querySelector("b")?.textContent,
    "Call processed, but the plainly stated changes have not been confirmed as applied yet. Press Refresh to check again.",
  );
  view.post.report.automatic = { finished_at: "2026-12-23T12:00:00Z", applied: 1, kept_for_review: 2 };
  view.renderPostCall();
  assert.equal(
    view.status.querySelector("b")?.textContent,
    "Call processed. 1 change applied and listed with Undo; 2 held changes wait for Joe or Dell below.",
  );
  view.post.status = "failed";
  view.post.error = "Review unavailable";
  view.post.errorAction = "report";
  view.renderPostCall();
  assert.equal(view.status.classList.contains("failed"), true);
  assert.equal(view.status.querySelector('[role="alert"]')?.textContent, "Review unavailable");
  assert.equal(view.status.querySelector("[data-refresh-post-call]")?.textContent, "Retry report");
  delete view.post.errorAction;
  view.renderPostCall();
  assert.equal(view.status.querySelector("[data-retry-call-context]")?.textContent, "Retry deal context");
});

test("local report renders groups in order, sorts updates and restores resolution selection", (t) => {
  const view = fixture(t);
  view.post.report = {
    report: { summary: "Discussed P-123", open_questions: ["Which broker?"] },
    deals: [
      { summary: "Earlier", occurred_at: "2026-12-23T12:00:00Z" },
      { summary: "Later", created_at: "2026-12-23T15:00:00Z" },
    ],
    joe_tasks: [{ action: "Confirm timing" }],
    review_questions: [question],
    questions: ["What date?"],
    drafts: [draft],
  };
  view.renderPostCall();
  assert.equal(view.panel.hidden, false);
  assert.equal(view.report.querySelector(".post-call-summary")?.textContent, "Discussed unmatched participant");
  const groups = [...view.report.querySelectorAll(".post-call-group")];
  assert.deepEqual(
    groups.map((group) => group.querySelector("h4")?.textContent),
    [
      "Deal by deal",
      "Joe this week",
      "Dell this week",
      "Questions to resolve",
      "What clients and vendors need to know · email drafts",
    ],
  );
  assert.deepEqual(
    [...required(groups[0]).querySelectorAll("article > p")].map((node) => node.textContent),
    ["Later", "Earlier"],
  );
  assert.equal(required(groups[2]).querySelector(".post-call-empty")?.textContent, "No Dell tasks were identified.");
  assert.deepEqual(
    [...required(groups[3]).querySelectorAll("article > p")].map((node) => node.textContent),
    ["Which suite?", "Which broker?", "What date?"],
  );
  assert.equal(required(groups[4]).querySelector("h5")?.textContent, draft.subject);

  const field = required(view.report.querySelector("textarea"));
  view.enter(field, "Suite B");
  field.focus();
  field.setSelectionRange(1, 4, "backward");
  view.renderPostCall();
  const restored = required(view.report.querySelector("textarea"));
  assert.equal(restored.ownerDocument.activeElement, restored);
  assert.deepEqual(
    [restored.value, restored.selectionStart, restored.selectionEnd, restored.selectionDirection],
    ["Suite B", 1, 4, "backward"],
  );
  view.state.eligibility = "unavailable";
  view.renderPostCall();
  assert.equal(view.panel.hidden, true);
  view.state.eligibility = "available";
  view.post.session = null;
  view.post.status = "idle";
  view.renderPostCall();
  assert.equal(view.panel.hidden, true);
});

test("Engine review exposes the summary and only drafts matching the captured deal and hash", (t) => {
  const view = fixture(t, { engineSignIn: true });
  const otherDeal = { ...draft, draft_id: "d2", deal_id: "different-deal" };
  const otherHash = { ...draft, draft_id: "d3", content_hash: "different-hash" };
  view.post.report = { report: { summary: "Call recap" }, draft_proposals: [draft, otherDeal, otherHash] };
  view.post.captureReview = {
    activity_id: "fixture-activity",
    source: "fixture-source",
    effects: [draft, otherDeal, otherHash].map(({ draft_id }) => ({
      effect_key: draft_id,
      deal_id: draft.deal_id,
      content_hash: draft.content_hash,
      undone: false,
      applied: { kind: "log_call", what: "Call recap" },
    })),
  };
  view.renderPostCall();
  assert.equal(view.status.textContent, "Preparing the call summary…");
  assert.equal(view.report.querySelector(".post-call-summary"), null);

  view.post.engineFilingFinished = true;
  view.renderPostCall();
  assert.equal(view.status.textContent, "No call summary is available.");
  view.showEngineReview();
  view.renderPostCall();
  assert.equal(view.status.textContent, "");
  assert.equal(view.report.querySelector(".post-call-summary")?.textContent, "Call recap");
  assert.deepEqual(
    [...view.report.querySelectorAll("[data-post-call-draft-card]")].map((card) =>
      card.getAttribute("data-post-call-draft-card"),
    ),
    ["d1"],
  );
  assert.equal(view.report.querySelector('[data-dismiss-native-draft="d1"]')?.textContent, "Skip");
  view.post.error = "Could not refresh the call";
  view.renderPostCall();
  assert.equal(view.status.textContent, view.post.error);
});

test("Engine saves without Engine review still show the companion summary", (t) => {
  const view = fixture(t, { engineSaves: true });
  view.post.report = { report: { summary: "Call recap" }, review_questions: [question] };
  view.renderPostCall();
  assert.equal(view.status.textContent, "");
  assert.equal(view.report.querySelector(".post-call-summary")?.textContent, "Call recap");
  assert.equal(view.report.querySelector(".question"), null);
});
