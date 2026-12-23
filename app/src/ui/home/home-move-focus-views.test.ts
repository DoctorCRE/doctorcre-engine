/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { Children, type ComponentType, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { B1 } from "../../../../shared/doc-deal-decisions.ts";
import type { HomeDocNotice } from "../../../../shared/home.ts";
import type { HomeDocNoteTarget } from "../../../../shared/home-doc-note.ts";
import { meetingPrep } from "../../../test/fixtures/home-meeting-prep.ts";
import { homeReminder } from "../../../test/fixtures/home-reminder.ts";
import type { CardObjective } from "./card-triage.ts";
import { createDraftEdits } from "./draft-edits.ts";
import type { MoveFocusPorts, NoteAttempt } from "./home-move-focus-views.tsx";
import type { HomeMove, QueueMove } from "./move-queue.ts";

const uiSource = new URL("../", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code;
    return { format: "module", source, shortCircuit: true };
  },
});
const {
  emailPane,
  moveDetails,
  noteControls,
  renderDecisionFocus,
  renderMoveFocus,
  renderOrdinaryMoveFocus,
  renderWatchNote,
  withEmail,
} = await import("./home-move-focus-views.tsx");
const { createInboxClient, parseEngineDashboardCard } = await import("./inbox.tsx");
const { EmailHost } = await import("./email-composer.tsx");
const { EditContext, OutreachDraft } = await import("./outreach-draft.tsx");
const { DecisionSave, DealDecisionWorkbench } = await import("./deal-decision-workbench.tsx");
const { MoveFocus, MoveDoc } = await import("./move-focus.tsx");
const { ReviewMovePane, WarmReplyFocus } = await import("./home-move-panes.tsx");
const { PaneReview } = await import("./home-covered-review.tsx");
const { MeetingPrepDetails } = await import("./meeting-prep.tsx");
const { MeetingReview } = await import("./meetings.tsx");
const { HomeDocNoticeBody } = await import("./review-card.tsx");
const { tuesday } = await import("./vendor-focus.tsx");

const { window } = new JSDOM("", { url: "https://app.example.test/" });
for (const key of ["location", "history"] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
test.after(() => {
  hook.deregister();
  window.close();
  Reflect.deleteProperty(globalThis, "location");
  Reflect.deleteProperty(globalThis, "history");
});

const today = "2026-11-26";
const item = parseEngineDashboardCard(homeReminder, {});
const noNetwork = async () => {
  assert.fail("Unexpected network request");
};
const { linkedReview } = createInboxClient(noNetwork);
const row = {
  id: "sample-move",
  title: "Confirm the follow-up",
  record: "Example Practice",
  category: "Deal",
  status: undefined,
  filter: "tasks",
  group: "Today",
  due: null,
} satisfies Pick<QueueMove, "id" | "title" | "record" | "category" | "status" | "filter" | "group" | "due">;
const date = { id: "sample-date", dealId: homeReminder.deal_id, dealName: row.record, kind: "Notice", day: today };
const dateMove = { ...row, kind: "date", date } satisfies HomeMove;
const itemMove = { ...row, kind: "item", item } satisfies HomeMove;
const target = { kind: "date", id: date.id, deal_id: date.dealId, due_on: today } satisfies HomeDocNoteTarget;
const notice = {
  conversation_id: "sample-chat",
  turn_id: "sample-turn",
  state: "question",
  note: "Confirm the timing.",
  text: "Which day works?",
  source_href: "/deals?deal=sample",
} satisfies HomeDocNotice;
const draft = {
  kind: "draft",
  id: "sample-draft",
  label: "Review reply",
  version: 1,
  category: "reply_draft",
} satisfies CardObjective;
const suggestion = {
  kind: "suggestion",
  id: "sample-proposal",
  label: "Proposed follow-up",
  category: "next_step",
  emailId: "sample-email",
  vendorOnly: false,
  activityId: "sample-email",
  revision: null,
} satisfies CardObjective;
const watch = {
  id: "sample-watch",
  version: 4,
  title: "Deadline watch",
  summary: "Confirm the revised date.",
  href: "/calendar?day=2026-11-26",
  refresh: async () => null,
};
const decisionMove = {
  ...row,
  kind: "decision",
  work: { decision: B1, nudges: [], record: row.record },
} satisfies QueueMove;

function ports(overrides: Partial<MoveFocusPorts> = {}): MoveFocusPorts {
  return {
    actor: "joe",
    writable: "joe",
    phone: false,
    readOnly: false,
    online: true,
    openingLocked: false,
    noticeBanner: "Sample banner",
    docLinkRequest: noNetwork,
    activeGroupSwitcher: "Sample group",
    closeSheet() {},
    directionFor: () => "Confirm the date first.",
    docNotes: { cleared: [], directions: [] },
    watchNote: null,
    noteAttempt: undefined,
    refusedNotes: new Map(),
    inFlight: { current: new Map() },
    saving: new Map(),
    outreach: { busy: false },
    noteSelection: { current: "sample-selection" },
    async saveNote() {},
    emailEdits: new Map(),
    edits: { current: {} },
    renderRow: () => null,
    meetings: undefined,
    finishMeeting() {},
    savingCard() {},
    quickDisabled: false,
    linkedReview,
    drafts: createDraftEdits(),
    async refreshDocWork() {},
    decisionSave: { disabled: false, saving() {}, canSave: () => true },
    async refreshDecisions() {},
    focus: {
      visit: undefined,
      startable: false,
      review: undefined,
      setReview() {},
      choose() {},
      retire() {},
      saving: false,
      uncertain: undefined,
      exit() {},
      async load() {},
      error: "",
      checkOutcome: null,
      pendingChoice: undefined,
      minutes: null,
      toggleTimer() {},
    },
    active: false,
    dealContext: undefined,
    reviewing: null,
    moveId: null,
    objectivesFor: () => ({ objectives: [], selected: undefined }),
    reviewDisplay: null,
    today,
    briefingMoves: undefined,
    meetingDay: today,
    selectWeeklyFollowUp() {},
    ...overrides,
  };
}

function element<P>(node: ReactNode, type: ComponentType<P>) {
  assert.ok(isValidElement<P>(node));
  assert.equal(node.type, type);
  return node;
}

function emailHost(node: ReactNode) {
  assert.ok(isValidElement<{ children: ReactNode }>(node));
  assert.equal(node.type, EditContext);
  return element(node.props.children, EmailHost);
}

test("note controls require write authority and keep saved notices separate from new targets", () => {
  assert.equal(noteControls(dateMove, undefined, ports({ readOnly: true })), undefined);
  assert.equal(noteControls(dateMove, undefined, ports({ docNotes: undefined })), undefined);
  assert.equal(noteControls(null, undefined, ports()), undefined);
  assert.deepEqual(noteControls(dateMove, undefined, ports())?.target, target);
  assert.deepEqual(noteControls(null, undefined, ports({ watchNote: watch }))?.target, {
    kind: "watch",
    id: watch.id,
    version: watch.version,
  });

  const itemNotice = { ...itemMove, item: { ...item, doc_note: notice } };
  for (const move of [itemNotice, { ...row, kind: "vendor_notice", notice }] satisfies QueueMove[]) {
    const note = noteControls(move, undefined, ports());
    assert.equal(note?.notice, notice);
    assert.equal(note?.target, undefined);
  }
});

test("note controls restore a refused draft or the unresolved question for the selected objective", () => {
  const draftKey = '["draft","sample-draft"]';
  const intent = { action: "leave", question: "Check the new date.", target } as const;
  const attempt = {
    intent,
    body: "encoded",
    move: dateMove,
    watch: null,
    draftKey,
    label: "Sample",
    selection: "",
    objective: draft.id,
  } satisfies NoteAttempt;
  const state = ports({
    refusedNotes: new Map([
      [draftKey, { text: "Previous wording" }],
      ['["date","sample-move"]', { text: "Move wording" }],
    ]),
    noteAttempt: attempt,
    saving: new Map([["note", 1]]),
  });
  const unresolved = noteControls(dateMove, draft, state);
  assert.equal(unresolved?.draft, intent.question);
  assert.equal(unresolved?.unresolved, true);
  assert.equal(unresolved?.disabled, true);
  assert.equal(unresolved?.saving, true);
  const other = noteControls(dateMove, undefined, state);
  assert.equal(other?.draft, "Move wording");
  assert.equal(other?.unresolved, false);
  assert.equal(other?.disabled, true);
  const retry = { action: "retry", conversation_id: "chat", turn_id: "turn" } as const;
  assert.equal(
    noteControls(dateMove, draft, { ...state, noteAttempt: { ...attempt, intent: retry } })?.draft,
    "Previous wording",
  );
  assert.equal(noteControls(dateMove, draft, { ...state, noteAttempt: undefined })?.draft, "Previous wording");
});

test("note submission reads the current save and selection refs", (t) => {
  const saveNote = t.mock.fn(async (_attempt: NoteAttempt) => {});
  const state = ports({ saveNote, watchNote: watch });
  const intent = { action: "leave", question: "Check the new date.", target } as const;
  const note = noteControls(dateMove, draft, state);
  assert.ok(note);
  assert.equal(note.disabled, false);
  state.inFlight.current = new Map([["card", 1]]);
  note.submit(intent);
  state.inFlight.current = new Map();
  const openingLocked = noteControls(dateMove, draft, { ...state, openingLocked: true });
  const outreachBusy = noteControls(dateMove, draft, { ...state, outreach: { busy: true } });
  assert.equal(openingLocked?.disabled, true);
  assert.equal(outreachBusy?.disabled, true);
  openingLocked?.submit(intent);
  outreachBusy?.submit(intent);
  assert.equal(saveNote.mock.callCount(), 0);
  assert.equal(noteControls(dateMove, draft, { ...state, online: false })?.disabled, true);
  assert.equal(noteControls(dateMove, draft, { ...state, docLinkRequest: undefined })?.disabled, true);

  state.noteSelection.current = "changed selection";
  note.submit(intent);
  assert.equal(saveNote.mock.callCount(), 1);
  const attempt = saveNote.mock.calls[0]?.arguments[0];
  assert.ok(attempt);
  const { body, ...submitted } = attempt;
  assert.deepEqual(submitted, {
    intent,
    move: dateMove,
    watch: null,
    draftKey: '["draft","sample-draft"]',
    label: draft.label,
    selection: "changed selection",
    objective: draft.id,
  });
  const expected = { ...intent, idempotency_key: JSON.parse(body).idempotency_key };
  assert.match(expected.idempotency_key, /^[0-9a-f-]{36}$/);
  assert.deepEqual(JSON.parse(body), expected);
  const unknown = noteControls(dateMove, draft, { ...state, noteAttempt: attempt });
  unknown?.submit(intent);
  assert.equal(saveNote.mock.callCount(), 1);
});

test("email edits isolate actor, move and objective while the bound host follows the record", () => {
  const state = ports();
  const record = { kind: "deal", id: date.dealId } as const;
  const pane = emailPane(dateMove, draft, record, state);
  assert.ok(pane);
  assert.equal(state.emailEdits.get('["joe","sample-move","sample-draft"]'), pane);
  assert.equal(emailPane(dateMove, draft, record, state), pane);
  assert.notEqual(emailPane(dateMove, suggestion, record, state), pane);
  assert.notEqual(emailPane({ ...dateMove, id: "another-move" }, draft, record, state), pane);
  assert.notEqual(emailPane(dateMove, draft, record, { ...state, actor: "dell" }), pane);

  const editable = withEmail(dateMove, draft, "Sample content", state);
  assert.equal(editable.key, '["joe","sample-move"]');
  assert.equal(editable.props.value, pane);
  const host = emailHost(editable);
  const hostKey = JSON.stringify(["joe", dateMove.id, record.kind, record.id]);
  assert.equal(host.key, hostKey);
  assert.equal(host.props.memory, pane.email);
  assert.deepEqual(host.props.bound, { actor: "joe", record, request: noNetwork, key: hostKey });
  assert.equal(host.props.children, "Sample content");
  assert.equal(emailHost(withEmail(dateMove, suggestion, null, state)).key, hostKey);
  assert.notEqual(
    emailHost(withEmail({ ...dateMove, date: { ...date, dealId: "other-deal" } }, draft, null, state)).key,
    hostKey,
  );

  const fallback = withEmail(dateMove, draft, null, { ...state, writable: null });
  assert.equal(fallback.props.value, state.edits.current);
  assert.equal(emailHost(fallback).key, null);
  assert.equal(emailHost(fallback).props.memory, undefined);
  assert.equal(
    emailHost(withEmail(dateMove, draft, null, { ...state, docLinkRequest: undefined })).props.bound,
    undefined,
  );
  const unlinked = { ...row, kind: "weekly_review" } satisfies QueueMove;
  assert.equal(emailPane(unlinked, undefined, undefined, state), undefined);
  assert.ok(emailPane(unlinked, draft, undefined, state));
  assert.ok(emailPane(unlinked, suggestion, undefined, state));
  const contact = {
    name: "Sample Contact",
    kind: "person",
    company: null,
    vertical: null,
    location: null,
    email: null,
  } as const;
  assert.ok(emailPane({ ...unlinked, contact }, undefined, undefined, state));
});

test("watch focus keys the pane and keeps the selected watch note, source and phone banner", () => {
  const view = element(renderWatchNote(watch, ports({ phone: true, watchNote: watch })), ReviewMovePane);
  assert.equal(view.key, watch.id);
  assert.equal(view.props.openHref, watch.href);
  assert.equal(view.props.openLabel, "Open source");
  assert.equal(view.props.focusComposer, true);
  const footer = element(view.props.footer, MoveDoc);
  assert.equal(footer.props.focus, true);
  assert.equal(footer.props.prompt, "Ask Doc about this watch…");
  assert.equal(footer.props.note?.target?.kind, "watch");
  assert.equal(
    renderToStaticMarkup(view.props.children),
    "Sample banner<p>Confirm the revised date.</p><p><strong>Your direction</strong> · Confirm the date first.</p>",
  );
  const desktop = renderWatchNote(watch, ports({ readOnly: true, watchNote: watch }));
  assert.doesNotMatch(renderToStaticMarkup(desktop.props.children), /Sample banner/);
  assert.equal(element(desktop.props.footer, MoveDoc).props.note, undefined);
});

test("decision focus links ordinary decisions, titles stalled decisions, and gates the note footer", () => {
  const state = ports();
  const view = element(renderDecisionFocus(decisionMove, state), ReviewMovePane);
  assert.equal(view.key, decisionMove.id);
  assert.equal(view.props.openHref, `/deals?deal=${B1.deal_id}`);
  const footer = element(view.props.footer, MoveDoc);
  assert.deepEqual(footer.props.note?.target, { kind: "decision", key: B1.key, digest: B1.digest });
  const save = Children.toArray(view.props.children).find(
    (child) => isValidElement(child) && child.type === DecisionSave,
  );
  assert.ok(isValidElement<{ children: ReactNode }>(save));
  const workbench = element(save.props.children, DealDecisionWorkbench);
  assert.equal(workbench.props.noteSave.canSave(), true);
  state.inFlight.current = new Map([["note", 1]]);
  assert.equal(workbench.props.noteSave.canSave(), false);

  const stalled = { ...B1, source: { kind: "stalled", event: "Call", last_day: today } } as const;
  const stalledView = renderDecisionFocus(
    { ...decisionMove, work: { ...decisionMove.work, decision: stalled } },
    { ...state, readOnly: true },
  );
  assert.equal(stalledView.props.title, B1.reason);
  assert.equal(stalledView.props.openHref, undefined);
  assert.equal(stalledView.props.footer, false);
});

test("move focus keeps branch keys and opens saved notices directly", () => {
  const state = ports({ phone: true });
  const warm = { ...row, kind: "warm_reply", header: "Warm reply", facts: [], openHref: "/leads" } satisfies QueueMove;
  const readOnly = { ...state, writable: null, readOnly: true };
  const warmView = element(emailHost(renderMoveFocus(warm, readOnly)).props.children, WarmReplyFocus);
  assert.equal(warmView.key, warm.id);
  assert.equal(warmView.props.actor, null);
  assert.equal(warmView.props.notice, state.noticeBanner);
  assert.equal(
    element(emailHost(renderMoveFocus(decisionMove, state)).props.children, ReviewMovePane).key,
    decisionMove.id,
  );

  const vendor = {
    ...row,
    kind: "vendor",
    suggestion: {
      target: { kind: "vendor_meeting", vendor_id: date.dealId, contact_id: date.dealId, version: "a".repeat(64) },
      source_links: [],
      people: [
        { id: "sample-vendor", name: "Example Vendor", contact_id: "sample-contact", contact_name: "Sample Contact" },
      ],
      why: {
        want_to_meet: true,
        opportunity: false,
        relationship_level: null,
        reason: "want_to_meet",
        last_contact: null,
      },
      slot: null,
      other: null,
    },
  } satisfies QueueMove;
  const vendorView = element(
    emailHost(renderMoveFocus(vendor, { ...state, online: false })).props.children,
    tuesday.objective,
  );
  assert.equal(vendorView.key, vendor.id);
  assert.equal(vendorView.props.locked, true);
  assert.equal(vendorView.props.note?.target, vendor.suggestion.target);
  for (const move of [
    { ...row, kind: "vendor_notice", notice },
    { ...itemMove, item: { ...item, doc_note: notice } },
  ] satisfies QueueMove[]) {
    const saved = element(renderMoveFocus(move, state), MoveFocus);
    assert.equal(saved.key, move.id);
    assert.deepEqual(saved.props.record, { facts: [], openHref: notice.source_href });
    assert.equal(saved.props.note?.notice, notice);
    assert.equal(element(Children.toArray(saved.props.children)[1], HomeDocNoticeBody).props.notice, notice);
  }
  assert.equal(element(emailHost(renderMoveFocus(dateMove, state)).props.children, MoveFocus).key, dateMove.id);
});

test("ordinary focus separates the selected email objective from the edited Doc objective", (t) => {
  const renderRow = t.mock.fn<MoveFocusPorts["renderRow"]>(() => "Inbox row");
  const reviewing = { ...item, title: "Current review" };
  const state = ports({
    reviewing,
    renderRow,
    moveId: itemMove.id,
    saving: new Map([["card", 1]]),
    objectivesFor: () => ({ objectives: [draft, suggestion], selected: draft }),
    reviewDisplay: {
      editing: "decision",
      proposalId: suggestion.id,
      suggestionEdit: suggestion.id,
      proposalLabel: "New label",
    },
  });
  const view = renderOrdinaryMoveFocus(itemMove, state);
  const focus = element(emailHost(view).props.children, MoveFocus);
  assert.equal(focus.key, itemMove.id);
  assert.equal(focus.props.reply, true);
  assert.equal(focus.props.fee, undefined);
  assert.deepEqual(focus.props.objective, { ...suggestion, label: "New label" });
  assert.equal(view.props.value, state.emailEdits.get('["joe","sample-move","sample-draft"]'));
  assert.deepEqual(
    renderRow.mock.calls.map(({ arguments: args }) => args),
    [
      [reviewing, { actionsOnly: true }],
      [reviewing, { renderReviewOnly: true, detailFacts: focus.props.record.facts }],
    ],
  );
  const inactive = emailHost(renderOrdinaryMoveFocus(itemMove, { ...state, moveId: "other" }));
  assert.equal(element(inactive.props.children, MoveFocus).props.reply, false);
  assert.equal(renderRow.mock.callCount(), 2);
});

test("weekly review selection keeps existing history state", (t) => {
  history.replaceState({ existing: "value" }, "");
  const selectWeeklyFollowUp = t.mock.fn();
  const move = { ...row, kind: "weekly_review" } satisfies HomeMove;
  const focus = element(
    emailHost(renderOrdinaryMoveFocus(move, ports({ selectWeeklyFollowUp }))).props.children,
    MoveFocus,
  );
  assert.ok(focus.props.weeklyReview);
  focus.props.weeklyReview.selectFollowUp("sample-step");
  assert.ok(focus.props.weeklyReview.rememberSelection);
  focus.props.weeklyReview.rememberSelection();
  assert.deepEqual(selectWeeklyFollowUp.mock.calls[0]?.arguments, ["sample-step"]);
  assert.deepEqual(history.state, { existing: "value", weeklyReview: { id: move.id, actor: "joe" } });
});

test("move details preserve the item, meeting, prep, ranked and date content", (t) => {
  const closeSheet = t.mock.fn();
  const refreshDocWork = t.mock.fn(async () => {});
  const state = ports({ closeSheet, refreshDocWork, phone: true });
  const details = (move: HomeMove, overrides: Partial<MoveFocusPorts> = {}, objective?: CardObjective) =>
    Children.toArray(moveDetails(move, null, [], objective, { ...state, ...overrides }).props.children);
  assert.equal(details(itemMove)[0], "Sample banner");
  assert.equal(element(details(itemMove).at(-1), OutreachDraft).props.move, itemMove);
  assert.equal(details(itemMove, {}, draft).length, 2);
  assert.equal(details(itemMove, { readOnly: true }).length, 2);
  assert.doesNotMatch(renderToStaticMarkup(details(itemMove, { readOnly: true }, suggestion)), /Your direction/);

  const surfaced = {
    ...itemMove,
    item: { ...item, surfaced_early: { label: "Practice moved", href: "/leads?lead=sample", on: today } },
  } satisfies HomeMove;
  const itemHtml = renderToStaticMarkup(details(surfaced, { readOnly: true }));
  assert.match(itemHtml, /href="\/leads\?lead=sample">Open practice change<\/a>/);

  const meeting = {
    key: "sample-review",
    title: "Review the tour",
    start: meetingPrep.start_at,
    end: meetingPrep.end_at,
  };
  const review = element(details({ ...row, kind: "meeting", meeting }, { quickDisabled: true }).at(-1), MeetingReview);
  assert.equal(review.props.review, meeting);
  assert.equal(review.props.disabled, true);
  assert.equal(review.props.saving, state.savingCard);

  const prep = element(details({ ...row, kind: "prep", prep: meetingPrep }).at(-1), MeetingPrepDetails);
  assert.equal(prep.props.prep, meetingPrep);

  const itemId = "suggestion:sample";
  const rank = {
    kind: "email",
    rank_reason: "Review the email",
    record: { ref: { id: "sample" }, label: "Email", href: `/inbox/card/${itemId}?exact=1` },
  } as const;
  const ranked = moveDetails({ ...row, kind: "ranked", rank }, null, [], undefined, state);
  const children: ReactNode[] = ranked.props.children;
  const pane = element(
    children.find((child) => isValidElement(child) && child.type === PaneReview),
    PaneReview,
  );
  assert.equal(pane.key, itemId);
  assert.equal(pane.props.itemId, itemId);
  assert.equal(pane.props.exact, true);
  pane.props.finish();
  assert.equal(closeSheet.mock.callCount(), 1);
  assert.equal(refreshDocWork.mock.callCount(), 1);
  assert.equal(
    renderToStaticMarkup(details(dateMove, { phone: false, readOnly: true, directionFor: () => undefined })),
    `<p><a class="v2-btn v2-btn--secondary" href="/calendar?day=${today}">Open in Calendar</a></p>`,
  );
});
