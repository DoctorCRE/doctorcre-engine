/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement, type ReactNode } from "react";
import type { Suggestion } from "./engine-review.ts";
import type { ReviewItem } from "./inbox.tsx";
import type { ReviewCardSuggestionsProps, SuggestionDropRequest } from "./review-card-suggestions.tsx";

const uiSource = new URL("../", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code;
    return { format: "module", source, shortCircuit: true };
  },
});
const { filingDeclineReason } = await import("./filing-controls.tsx");
const { buildSuggestionDecisionRequest, canAcceptSuggestion, ReviewCardSuggestions, suggestionDecisions } =
  await import("./review-card-suggestions.tsx");
test.after(() => hook.deregister());

const dom = new JSDOM("<!doctype html><body></body>", { url: "https://app.example.invalid/" });
for (const key of ["window", "document", "navigator", "location", "HTMLElement", "KeyboardEvent"] as const) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
test.after(() => dom.window.close());

const joeId = "11111111-1111-4111-8111-111111111111";
const dellId = "22222222-2222-4222-8222-222222222222";
const ownerOptions: NonNullable<Suggestion["owner"]> = {
  defaultId: joeId,
  options: [
    { id: joeId, label: "Joe" },
    { id: dellId, label: "Dell" },
  ],
};

const currentStep = {
  next_step_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  change_id: 7,
  what: "Send revised LOI",
  due_on: "2026-11-10",
};

function makeProposal(overrides: Partial<Suggestion> = {}): Suggestion {
  return {
    id: "prop-1",
    kind: "next_step",
    label: "Next step",
    target: "Sample Medical",
    reason: null,
    emailLead: false,
    senderAddress: null,
    source: null,
    what: "Send revised LOI",
    dueOn: "2026-11-12",
    editable: true,
    completion: false,
    canAccept: true,
    filingChoices: undefined,
    filingEmailId: null,
    emailId: "email-1",
    sourceDate: "2026-11-04T18:00:00Z",
    sourceEmail: undefined,
    thread: null,
    ...overrides,
  };
}

function makeItem(overrides: Partial<ReviewItem> & Record<string, unknown> = {}): ReviewItem {
  return {
    item_id: "suggestion:prop-1",
    title: "Sample Medical",
    engine_marks: true,
    ...overrides,
  };
}

function makeFields(entries: Record<string, string>): Pick<FormData, "get"> {
  const map = new Map<string, string>(Object.entries(entries));
  return { get: (name) => map.get(name) ?? null };
}

function makeProps(overrides: Partial<ReviewCardSuggestionsProps> = {}): ReviewCardSuggestionsProps {
  return {
    item: makeItem(),
    reviewKind: "suggestions",
    shownProposals: [makeProposal()],
    relatedStepCount: 0,
    showMore: false,
    showReply: false,
    hasSavedDraft: false,
    hasEditingProposal: false,
    filing: false,
    embedded: false,
    readOnly: false,
    editable: true,
    waiting: false,
    hasClient: true,
    docLinkRequest: undefined,
    problem: null,
    suggestionEdit: null,
    suggestionEdits: new Map(),
    triage: undefined,
    filingReasonDraft: () => undefined,
    onDecide() {},
    onOpenDrop() {},
    onRefreshStep() {},
    onToggleEdit() {},
    onToggleShowMore() {},
    ...overrides,
  };
}

function mount(t: TestContext) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const query = new QueryClient();
  t.after(() => {
    act(() => root.unmount());
    query.clear();
    host.remove();
  });
  return {
    host,
    query,
    show(node: ReactNode) {
      act(() => root.render(createElement(QueryClientProvider, { client: query }, node)));
    },
    button(label: string) {
      const match = [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === label);
      assert.ok(match, `missing button "${label}"`);
      return match;
    },
    buttons() {
      return [...host.querySelectorAll("button")].map((el) => el.textContent?.trim());
    },
  };
}

test("buildSuggestionDecisionRequest builds accept edits with form, saved, proposal, and dueToday precedence", () => {
  const proposal = makeProposal({ owner: ownerOptions, currentStep });
  const fromForm = buildSuggestionDecisionRequest({
    proposal,
    decision: "accept",
    fields: makeFields({
      "prop-1-what": "Confirm lease abstract",
      "prop-1-date": "2026-11-18",
      "prop-1-owner": ownerOptions.defaultId,
    }),
    saved: { what: "Saved text", dueOn: "2026-11-15", owner: dellId },
    filing: false,
    reason: "Confirmed by partner",
    destination: { deal_id: "deal-1" },
    idempotencyKey: "key-1",
  });
  assert.deepEqual(fromForm, {
    ok: true,
    request: {
      verb: "decide-engine-home-proposal",
      args: {
        id: "prop-1",
        decision: "accept",
        reason: "Confirmed by partner",
        deal_id: "deal-1",
        idempotency_key: "key-1",
        edits: {
          what: "Confirm lease abstract",
          due_on: "2026-11-18",
        },
        seen_current_step: null,
      },
    },
  });

  const fromSavedWithDueToday = buildSuggestionDecisionRequest({
    proposal,
    decision: "accept",
    fields: makeFields({}),
    saved: { what: "Send revised LOI", dueOn: "2026-11-15", owner: ownerOptions.defaultId },
    filing: false,
    dueToday: "2026-11-05",
    idempotencyKey: "key-2",
  });
  assert.deepEqual(fromSavedWithDueToday, {
    ok: true,
    request: {
      verb: "decide-engine-home-proposal",
      args: {
        id: "prop-1",
        decision: "accept",
        idempotency_key: "key-2",
        edits: {
          what: "Send revised LOI",
          due_on: "2026-11-05",
        },
        seen_current_step: {
          next_step_id: currentStep.next_step_id,
          change_id: currentStep.change_id,
        },
      },
    },
  });

  const emptyDate = buildSuggestionDecisionRequest({
    proposal: makeProposal({ dueOn: null }),
    decision: "accept",
    fields: makeFields({ "prop-1-date": "" }),
    filing: false,
    idempotencyKey: "key-3",
  });
  assert.ok(emptyDate.ok);
  assert.deepEqual(emptyDate.request.args.edits, { what: "Send revised LOI", due_on: null });
  assert.equal("seen_current_step" in emptyDate.request.args, false);

  const generatedKey = buildSuggestionDecisionRequest({
    proposal: makeProposal({ editable: false }),
    decision: "accept",
    fields: makeFields({}),
    filing: false,
  });
  assert.ok(generatedKey.ok);
  assert.match(generatedKey.request.args.idempotency_key, /^[0-9a-f-]{36}$/i);
  assert.equal("edits" in generatedKey.request.args, false);
});

test("buildSuggestionDecisionRequest refuses blank what on editable accept but allows dismiss", () => {
  const proposal = makeProposal({ what: "Send revised LOI" });
  const clearedInForm = buildSuggestionDecisionRequest({
    proposal,
    decision: "accept",
    fields: makeFields({ "prop-1-what": "   " }),
    saved: { what: "Saved text", dueOn: "", owner: "" },
    filing: false,
  });
  assert.deepEqual(clearedInForm, { ok: false, message: "Enter a next step before accepting." });

  const nullWhat = buildSuggestionDecisionRequest({
    proposal: makeProposal({ what: null }),
    decision: "accept",
    fields: makeFields({}),
    filing: false,
  });
  assert.deepEqual(nullWhat, { ok: false, message: "Enter a next step before accepting." });

  const dismissBlank = buildSuggestionDecisionRequest({
    proposal: makeProposal({ what: null }),
    decision: "dismiss",
    fields: makeFields({ "prop-1-what": "" }),
    filing: false,
    idempotencyKey: "key-dismiss",
  });
  assert.deepEqual(dismissBlank, {
    ok: true,
    request: {
      verb: "decide-engine-home-proposal",
      args: {
        id: "prop-1",
        decision: "dismiss",
        idempotency_key: "key-dismiss",
      },
    },
  });
});

test("buildSuggestionDecisionRequest omits seen_current_step on owner change and distinguishes leadStep vs seenCallStep", () => {
  const base = makeProposal({ owner: ownerOptions, currentStep });

  const ownerChanged = buildSuggestionDecisionRequest({
    proposal: base,
    decision: "accept",
    fields: makeFields({ "prop-1-owner": dellId }),
    filing: false,
    idempotencyKey: "key-owner",
  });
  assert.ok(ownerChanged.ok);
  assert.deepEqual(ownerChanged.request.args.edits, {
    what: "Send revised LOI",
    due_on: "2026-11-12",
    owner_party_id: dellId,
  });
  assert.equal("seen_current_step" in ownerChanged.request.args, false);

  const unknownOwner = buildSuggestionDecisionRequest({
    proposal: base,
    decision: "accept",
    fields: makeFields({ "prop-1-owner": "unknown-owner-id" }),
    filing: false,
    idempotencyKey: "key-unknown-owner",
  });
  assert.ok(unknownOwner.ok);
  assert.deepEqual(unknownOwner.request.args.edits, {
    what: "Send revised LOI",
    due_on: "2026-11-12",
  });
  assert.deepEqual(unknownOwner.request.args.seen_current_step, {
    next_step_id: currentStep.next_step_id,
    change_id: currentStep.change_id,
  });

  const leadChangedWording = buildSuggestionDecisionRequest({
    proposal: makeProposal({ leadStep: true, currentStep }),
    decision: "accept",
    fields: makeFields({ "prop-1-what": "Completely different lead wording" }),
    filing: false,
    idempotencyKey: "key-lead",
  });
  assert.ok(leadChangedWording.ok);
  assert.deepEqual(leadChangedWording.request.args.seen_current_step, {
    next_step_id: currentStep.next_step_id,
    change_id: currentStep.change_id,
  });

  const leadNullStep = buildSuggestionDecisionRequest({
    proposal: makeProposal({ leadStep: true, currentStep: null }),
    decision: "accept",
    fields: makeFields({}),
    filing: false,
    idempotencyKey: "key-lead-null",
  });
  assert.ok(leadNullStep.ok);
  assert.equal(leadNullStep.request.args.seen_current_step, null);

  const callSameNormalized = buildSuggestionDecisionRequest({
    proposal: makeProposal({ currentStep }),
    decision: "accept",
    fields: makeFields({ "prop-1-what": "  send   revised loi  " }),
    filing: false,
    idempotencyKey: "key-call-same",
  });
  assert.ok(callSameNormalized.ok);
  assert.deepEqual(callSameNormalized.request.args.seen_current_step, {
    next_step_id: currentStep.next_step_id,
    change_id: currentStep.change_id,
  });

  const callDifferent = buildSuggestionDecisionRequest({
    proposal: makeProposal({ currentStep }),
    decision: "accept",
    fields: makeFields({ "prop-1-what": "Call tenant instead" }),
    filing: false,
    idempotencyKey: "key-call-diff",
  });
  assert.ok(callDifferent.ok);
  assert.equal(callDifferent.request.args.seen_current_step, null);
});

test("buildSuggestionDecisionRequest resolves activity_id from filingEmailId or filing dismiss emailId", () => {
  const withFilingEmail = buildSuggestionDecisionRequest({
    proposal: makeProposal({ filingEmailId: "filing-email-1", emailId: "email-1", editable: false }),
    decision: "accept",
    fields: makeFields({}),
    filing: false,
    destination: { vendor_id: "vendor-1" },
    idempotencyKey: "key-f1",
  });
  assert.ok(withFilingEmail.ok);
  assert.equal(withFilingEmail.request.args.activity_id, "filing-email-1");
  assert.equal(withFilingEmail.request.args.vendor_id, "vendor-1");

  const filingDismissFallback = buildSuggestionDecisionRequest({
    proposal: makeProposal({ filingEmailId: null, emailId: "email-2", editable: false }),
    decision: "dismiss",
    fields: makeFields({}),
    filing: true,
    reason: filingDeclineReason,
    idempotencyKey: "key-f2",
  });
  assert.ok(filingDismissFallback.ok);
  assert.equal(filingDismissFallback.request.args.activity_id, "email-2");
  assert.equal(filingDismissFallback.request.args.reason, filingDeclineReason);

  const nonFilingDismiss = buildSuggestionDecisionRequest({
    proposal: makeProposal({ filingEmailId: null, emailId: "email-2", editable: false }),
    decision: "dismiss",
    fields: makeFields({}),
    filing: false,
    idempotencyKey: "key-f3",
  });
  assert.ok(nonFilingDismiss.ok);
  assert.equal("activity_id" in nonFilingDismiss.request.args, false);

  const filingAcceptNoFilingId = buildSuggestionDecisionRequest({
    proposal: makeProposal({ filingEmailId: null, emailId: "email-2", editable: false }),
    decision: "accept",
    fields: makeFields({}),
    filing: true,
    idempotencyKey: "key-f4",
  });
  assert.ok(filingAcceptNoFilingId.ok);
  assert.equal("activity_id" in filingAcceptNoFilingId.request.args, false);
});

test("canAcceptSuggestion blocks refused or conflicting proposal IDs only", () => {
  const proposal = makeProposal({ id: "prop-1", canAccept: true });
  assert.equal(canAcceptSuggestion(proposal, null), true);
  assert.equal(canAcceptSuggestion({ ...proposal, canAccept: false }, null), false);
  assert.equal(canAcceptSuggestion(proposal, { phase: "proposal-refused", id: "prop-1", filing: null }), false);
  assert.equal(canAcceptSuggestion(proposal, { phase: "step-conflict", id: "prop-1" }), false);
  assert.equal(canAcceptSuggestion(proposal, { phase: "proposal-refused", id: "prop-2", filing: null }), true);
  assert.equal(canAcceptSuggestion(proposal, { phase: "step-conflict", id: "prop-2" }), true);
});

test("suggestionDecisions honors readOnly, filingChoices, engine_marks, completion, and home_proposal_drop triage", () => {
  const base = makeProposal();
  assert.deepEqual(
    suggestionDecisions(base, {
      readOnly: true,
      engineMarks: false,
      homeProposalDrop: true,
      triageObjectiveCount: 2,
    }),
    [],
  );
  assert.deepEqual(
    suggestionDecisions(makeProposal({ filingChoices: [{ kind: "deal", label: "Deal" }] }), {
      readOnly: false,
      engineMarks: false,
      homeProposalDrop: true,
      triageObjectiveCount: 2,
    }),
    [],
  );
  assert.deepEqual(
    suggestionDecisions(base, {
      readOnly: false,
      engineMarks: false,
      homeProposalDrop: false,
      triageObjectiveCount: 1,
    }),
    ["accept", "dismiss"],
  );
  assert.deepEqual(
    suggestionDecisions(makeProposal({ completion: true }), {
      readOnly: false,
      engineMarks: true,
      homeProposalDrop: false,
      triageObjectiveCount: 1,
    }),
    ["accept", "dismiss"],
  );
  assert.deepEqual(
    suggestionDecisions(base, {
      readOnly: false,
      engineMarks: true,
      homeProposalDrop: true,
      triageObjectiveCount: undefined,
    }),
    ["accept", "dismiss"],
  );
  assert.deepEqual(
    suggestionDecisions(base, {
      readOnly: false,
      engineMarks: true,
      homeProposalDrop: true,
      triageObjectiveCount: 2,
    }),
    ["accept", "dismiss"],
  );
  assert.deepEqual(
    suggestionDecisions(base, {
      readOnly: false,
      engineMarks: true,
      homeProposalDrop: true,
      triageObjectiveCount: 1,
    }),
    ["accept"],
  );
  assert.deepEqual(
    suggestionDecisions(base, {
      readOnly: false,
      engineMarks: true,
      homeProposalDrop: false,
      triageObjectiveCount: 3,
    }),
    ["accept"],
  );
});

test("ReviewCardSuggestions renders heading suppression, compact overdue triage, direction, and show-more toggle", (t) => {
  const view = mount(t);
  const onDecide = t.mock.fn();
  const onToggleEdit = t.mock.fn();
  const onToggleShowMore = t.mock.fn();

  view.show(
    createElement(ReviewCardSuggestions, makeProps({ reviewKind: "reply_draft", shownProposals: [makeProposal()] })),
  );
  assert.equal(view.host.querySelector("h4")?.textContent, "Suggestions");

  const objective = {
    kind: "suggestion" as const,
    id: "prop-1",
    category: "next_step" as const,
    label: "Send revised LOI",
    emailId: "email-1",
    vendorOnly: false,
    activityId: "email-1",
    revision: null,
  };
  const overdueProposal = makeProposal({ dueOn: "2026-11-01", owner: ownerOptions });
  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        item: makeItem({ home_proposal_drop: true }),
        reviewKind: "reply_draft",
        shownProposals: [overdueProposal],
        relatedStepCount: 5,
        showMore: false,
        showReply: true,
        hasSavedDraft: true,
        embedded: true,
        triage: {
          objectives: [objective, { ...objective, id: "prop-2" }],
          today: "2026-11-05",
          direction: (obj) => (obj.id === "prop-1" ? "Ask for the updated suite number." : undefined),
          refresh() {},
        },
        onDecide,
        onToggleEdit,
        onToggleShowMore,
      }),
    ),
  );

  const headings = [...view.host.querySelectorAll("h4")].map((h) => h.textContent);
  assert.equal(headings.includes("Suggestions"), false);
  const section = view.host.querySelector("section");
  assert.equal(section?.className, "home-compact-suggestion");
  assert.equal(section?.getAttribute("aria-label"), "Next step");
  assert.match(view.host.textContent ?? "", /Still awaiting approval/);
  assert.match(view.host.textContent ?? "", /Your direction · Ask for the updated suite number\./);
  assert.equal(view.host.querySelector("textarea"), null);

  const acceptBtn = view.button("Accept for today");
  assert.equal(acceptBtn.className, "v2-btn v2-btn--secondary");
  acceptBtn.click();
  assert.deepEqual(onDecide.mock.calls[0]?.arguments, [overdueProposal, "accept", undefined, undefined, "2026-11-05"]);

  const skipBtn = view.button("Skip suggestion");
  assert.equal(skipBtn.className, "v2-btn v2-btn--quiet");

  const editBtn = view.button("Edit");
  assert.equal(editBtn.getAttribute("aria-label"), "Edit suggestion");
  editBtn.click();
  assert.deepEqual(onToggleEdit.mock.calls[0]?.arguments, ["prop-1", true]);

  const moreBtn = view.button("Show 3 more");
  moreBtn.click();
  assert.equal(onToggleShowMore.mock.callCount(), 1);

  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        reviewKind: "reply_draft",
        shownProposals: [overdueProposal],
        relatedStepCount: 5,
        showMore: true,
        showReply: true,
        hasSavedDraft: true,
        triage: { objectives: [objective], today: "2026-11-05", refresh() {} },
      }),
    ),
  );
  assert.ok(view.button("Show fewer"));

  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        reviewKind: "suggestions",
        shownProposals: [makeProposal({ dueOn: "2026-11-20" })],
        showReply: false,
        hasSavedDraft: false,
        embedded: true,
        suggestionEdits: new Map([["prop-1", { what: "Edited summary", dueOn: "2026-11-20", owner: "" }]]),
        triage: { objectives: [objective], today: "2026-11-05", refresh() {} },
      }),
    ),
  );
  assert.equal(view.button("Accept").className, "v2-btn v2-btn--primary");
  assert.match(view.host.textContent ?? "", /Edited summary/);
});

test("ReviewCardSuggestions renders editor fields, Enter submit, Cancel edit, DraftReplyWithDoc, and drop vs direct dismiss", (t) => {
  const view = mount(t);
  const onDecide = t.mock.fn();
  const onOpenDrop = t.mock.fn<(drop: SuggestionDropRequest) => void>();
  const onToggleEdit = t.mock.fn();

  const proposal = makeProposal({
    owner: { ...ownerOptions, defaultId: "" },
  });
  const objective = {
    kind: "suggestion" as const,
    id: "prop-1",
    category: "next_step" as const,
    label: "Send revised LOI",
    emailId: "email-1",
    vendorOnly: false,
    activityId: "email-1",
    revision: null,
  };
  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        item: makeItem({
          home_proposal_drop: true,
          suggestions: [{ id: "prop-1", activity_kind: "email", activity_id: "email-1" }],
        }),
        reviewKind: "suggestions",
        shownProposals: [proposal],
        docLinkRequest: async () => new Response(null, { status: 204 }),
        suggestionEdit: "prop-1",
        triage: {
          objectives: [objective, { ...objective, id: "prop-2" }],
          today: "2026-11-05",
          direction: () => "Direction default text",
          refresh() {},
        },
        onDecide,
        onOpenDrop,
        onToggleEdit,
      }),
    ),
  );

  const textarea = view.host.querySelector<HTMLTextAreaElement>('textarea[name="prop-1-what"]');
  assert.ok(textarea);
  assert.equal(textarea.className, "home-suggestion-instruction");
  assert.equal(textarea.value, "Direction default text");

  const dateInput = view.host.querySelector<HTMLInputElement>('input[type="date"][name="prop-1-date"]');
  assert.ok(dateInput);
  assert.equal(dateInput.value, "2026-11-12");

  const select = view.host.querySelector<HTMLSelectElement>('select[name="prop-1-owner"]');
  assert.ok(select);
  assert.deepEqual(
    [...select.options].map((o) => [o.value, o.textContent]),
    [
      ["", "Suggested owner"],
      [joeId, "Joe"],
      [dellId, "Dell"],
    ],
  );

  const docLink = view.host.querySelector<HTMLAnchorElement>("a");
  assert.equal(docLink?.textContent, "Draft a reply with Doc");

  act(() => {
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  assert.deepEqual(onDecide.mock.calls[0]?.arguments, [proposal, "accept"]);

  const cancelBtn = view.button("Cancel");
  assert.equal(cancelBtn.getAttribute("aria-label"), "Cancel suggestion edit");
  cancelBtn.click();
  assert.deepEqual(onToggleEdit.mock.calls[0]?.arguments, ["prop-1", false]);

  const dropBtn = view.button("Drop");
  dropBtn.click();
  assert.equal(onOpenDrop.mock.callCount(), 1);
  const dropArg = onOpenDrop.mock.calls[0]?.arguments[0];
  assert.ok(dropArg);
  assert.equal(dropArg.id, "prop-1");
  assert.equal(dropArg.title, "next step");
  assert.equal(dropArg.category, "next_step");
  assert.equal(dropArg.opener, dropBtn);
  dropArg.confirm("Already done");
  assert.deepEqual(onDecide.mock.calls[1]?.arguments, [proposal, "dismiss", "Already done"]);

  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        item: makeItem({ home_proposal_drop: true }),
        shownProposals: [proposal],
        embedded: true,
        onDecide,
        onOpenDrop,
      }),
    ),
  );
  view.button("Skip suggestion").click();
  assert.equal(onOpenDrop.mock.callCount(), 1);
  assert.deepEqual(onDecide.mock.calls[2]?.arguments, [proposal, "dismiss", undefined, undefined, undefined]);
});

test("ReviewCardSuggestions renders completion copy, cannot-accept notice, and step conflict comparison", (t) => {
  const view = mount(t);
  const onDecide = t.mock.fn();
  const onOpenDrop = t.mock.fn();
  const onRefreshStep = t.mock.fn();

  const completion = makeProposal({ completion: true, editable: false, canAccept: false });
  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        shownProposals: [completion],
        embedded: true,
        onDecide,
        onOpenDrop,
      }),
    ),
  );
  assert.match(
    view.host.textContent ?? "",
    /This step changed after the suggestion\. Mark it done from the step, or choose Keep open\./,
  );
  assert.equal(view.button("Yes, it’s done").disabled, true);
  view.button("Keep open").click();
  assert.equal(onOpenDrop.mock.callCount(), 0);
  assert.deepEqual(onDecide.mock.calls[0]?.arguments, [completion, "dismiss", undefined, undefined, undefined]);

  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        shownProposals: [completion],
        embedded: false,
      }),
    ),
  );
  assert.match(
    view.host.textContent ?? "",
    /This step changed after the suggestion\. Mark it done from the step, or choose Not yet\./,
  );
  assert.ok(view.button("Not yet"));

  const leadProposal = makeProposal({ leadStep: true, currentStep });
  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        shownProposals: [leadProposal],
        problem: { phase: "step-conflict", id: "prop-1" },
        waiting: false,
        onRefreshStep,
      }),
    ),
  );
  assert.match(view.host.textContent ?? "", /Previously reviewed next step: Send revised LOI/);
  assert.equal(
    view.host.querySelector('[role="alert"]')?.textContent,
    "The lead’s next step changed before you saved. Review the current next step before accepting again.",
  );
  assert.equal(view.button("Accept").disabled, true);
  const refreshBtn = view.button("Refresh current next step");
  assert.equal(refreshBtn.disabled, false);
  refreshBtn.click();
  assert.equal(onRefreshStep.mock.callCount(), 1);

  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        shownProposals: [makeProposal({ currentStep })],
        problem: { phase: "step-conflict", id: "prop-1" },
        waiting: true,
      }),
    ),
  );
  assert.equal(
    view.host.querySelector('[role="alert"]')?.textContent,
    "The deal’s next step changed before you saved. Review the current next step before accepting again.",
  );
  assert.equal(view.button("Refresh current next step").disabled, true);

  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        shownProposals: [makeProposal({ currentStep })],
        problem: { phase: "step-conflict", id: "prop-other" },
      }),
    ),
  );
  assert.match(view.host.textContent ?? "", /Current next step: Send revised LOI/);
  assert.equal(view.host.querySelector('[role="alert"]'), null);
});

test("ReviewCardSuggestions renders filing unavailable status, filing directory with Ask Doc, and grouped filing details", (t) => {
  const view = mount(t);
  const onDecide = t.mock.fn();

  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        shownProposals: [
          makeProposal({
            editable: false,
            filingChoices: [{ kind: "deal", label: "Deal" }],
            filingEmailId: null,
          }),
        ],
        hasClient: true,
      }),
    ),
  );
  assert.equal(view.host.querySelector('[role="status"]')?.textContent, "Filing directory unavailable for this email.");

  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        shownProposals: [
          makeProposal({
            editable: false,
            filingChoices: [{ kind: "deal", label: "Deal" }],
            filingEmailId: null,
          }),
        ],
        hasClient: false,
      }),
    ),
  );
  assert.equal(view.host.querySelector('[role="status"]'), null);

  const filingProposal = makeProposal({
    id: "55555555-5555-4555-8555-555555555555",
    kind: "file_to_deal",
    label: "File this email",
    editable: false,
    filingChoices: [{ kind: "deal", label: "Deal" }],
    filingEmailId: "66666666-6666-4666-8666-666666666666",
    routingRevision: "rev-1",
  });
  // Seed React Query so FilingControls renders without network I/O.
  view.query.setQueryData(["home-filing", filingProposal.id, filingProposal.filingEmailId, "rev-1", "all", ""], {
    pages: [
      {
        proposal_id: filingProposal.id,
        activity_id: filingProposal.filingEmailId,
        routing_revision: "rev-1",
        allowed: ["deal", "vendor"],
        filed_deals: [],
        suggested: [],
        directory: [
          {
            id: "77777777-7777-4777-8777-777777777777",
            name: "Example Office",
            client: null,
            stage: "pending",
            parked: false,
            fileable: true,
          },
        ],
        matches: [],
        next: null,
      },
    ],
    pageParams: [""],
  });
  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        shownProposals: [filingProposal],
        filing: true,
        embedded: false,
        readOnly: false,
        editable: true,
        hasClient: true,
        docLinkRequest: async () => new Response(null, { status: 204 }),
        onDecide,
      }),
    ),
  );
  assert.equal(view.host.querySelector("h4"), null);
  const directory = view.host.querySelector('section[aria-label="Filing directory"]');
  assert.ok(directory);
  assert.match(directory.textContent ?? "", /Prospects/);
  assert.doesNotMatch(directory.textContent ?? "", /Prospective Client|Filing shares/);
  const askDoc = view.host.querySelector<HTMLAnchorElement>("a.btn");
  assert.equal(askDoc?.textContent, "Ask Doc");
  assert.equal(
    askDoc?.getAttribute("href"),
    `/doc-chats?email=${filingProposal.filingEmailId}&proposal=${filingProposal.id}&workflow=email_filing#question=Where+should+I+file+this+email%3F`,
  );
  view.button("Not a deal / Don’t file").click();
  assert.deepEqual(onDecide.mock.calls[0]?.arguments, [filingProposal, "dismiss", filingDeclineReason]);

  const groupMember = (id: string, subject: string) =>
    makeProposal({
      id,
      editable: false,
      member: { raw: {}, id, emailId: `email-${id}`, subject, group: "thread-1" },
    });
  view.show(
    createElement(
      ReviewCardSuggestions,
      makeProps({
        shownProposals: [groupMember("m1", "First email"), groupMember("m2", "Second email")],
      }),
    ),
  );
  assert.equal(view.host.querySelector("details > summary")?.textContent, "2 emails to file");
  assert.deepEqual(
    [...view.host.querySelectorAll("details > section")].map((s) => s.getAttribute("aria-label")),
    ["First email", "Second email"],
  );
});
