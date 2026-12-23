/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import type { DocExclusionTarget } from "../../../../shared/doc-exclusion-rules.ts";
import type { HomeDocNoteTarget } from "../../../../shared/home-doc-note.ts";
import { homeReminder } from "../../../test/fixtures/home-reminder.ts";
import type { DocLinkRequest } from "../doc-link.ts";
import type { WatchForNote } from "../doc-watches.tsx";
import type { ReviewDisplay } from "./card-triage.ts";
import type { EmailMemory } from "./email-composer.tsx";
import type { Pending } from "./home-command-runner.ts";
import type { Undo } from "./home-inbox-helpers.ts";
import type { NoteAttempt, Save } from "./home-move-focus-views.tsx";
import type { HomeSaveActionsPorts, RefusedNote } from "./home-save-actions.ts";
import type { Action, Cover, DashboardSnapshot, InboxItem, InboxSnapshot, Snapshot, TaskReceipt } from "./inbox.tsx";
import type { QueueMove } from "./move-queue.ts";
import type { PaneEdits } from "./outreach-draft.tsx";

const uiSource = new URL("../", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code;
    return { format: "module", source, shortCircuit: true };
  },
});

const { createHomeSaveActions } = await import("./home-save-actions.ts");
const { createHomeReviewReconcile } = await import("./home-review-reconcile.ts");
const { createHomeSnapshotGate } = await import("./home-snapshot.ts");
const { queryKey } = await import("./home-inbox-helpers.ts");
const { homeDocChatHref, homeNoteBody } = await import("./home-doc-note.ts");
const { command, parseEngineDashboardCard } = await import("./inbox.tsx");
const { queueMoves } = await import("./move-queue.ts");
const { cardKey, dashboardCards } = await import("./sections.tsx");

const dom = new JSDOM("<!doctype html><body></body>", { url: "https://app.example.invalid/" });
let onlineState = true;
Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true, writable: true });
Object.defineProperty(globalThis, "HTMLElement", { value: dom.window.HTMLElement, configurable: true, writable: true });
Object.defineProperty(globalThis, "MutationObserver", {
  value: dom.window.MutationObserver,
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, "navigator", {
  value: {
    get onLine() {
      return onlineState;
    },
  },
  configurable: true,
  writable: true,
});

test.after(() => {
  hook.deregister();
  dom.window.close();
});

const today = "2026-11-10";
const uuid = (n: number): `${string}-${string}-${string}-${string}-${string}` =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const card = (fields: Record<string, unknown>, flags: Record<string, unknown> = {}) =>
  parseEngineDashboardCard({ ...homeReminder, ...fields }, flags);

const step = (n: number, fields: Record<string, unknown> = {}) =>
  card({
    item_id: `next_action:${uuid(n)}`,
    card_id: `next_action:${uuid(n)}`,
    source_id: uuid(n),
    action_id: uuid(n),
    action_version: 3,
    merged_source_ids: [uuid(n)],
    due_on: today,
    ...fields,
  });

const reviewCard = (
  n: number,
  proposals: readonly number[],
  fields: Record<string, unknown> = {},
  flags: Record<string, unknown> = {},
) =>
  card(
    {
      item_id: `suggestion:${uuid(n)}`,
      card_id: `email:${n}`,
      source_id: uuid(n),
      source_type: "email_proposal",
      kind_label: "Suggestion",
      action_id: null,
      action_version: null,
      deal_id: null,
      due_on: null,
      open_url: null,
      suggestions: proposals.map((id) => ({
        id: uuid(id),
        kind: "possible_new_deal",
        activity_id: uuid(500 + id),
        activity_kind: "email",
        routing_revision: "rev-1",
      })),
      tile: "inbox",
      ...fields,
    },
    flags,
  );

const dashboard = (items: InboxItem[], extra: Partial<DashboardSnapshot> = {}): DashboardSnapshot => ({
  grouped: true,
  engine_marks: true,
  items,
  quiet_follow_ups: [],
  warm_replies: [],
  meeting_preps: [],
  doc_notes: { cleared: [], directions: [] },
  ...extra,
});

const flat = (...items: InboxItem[]): Snapshot => ({
  ok: true,
  schema_version: "home-inbox.v5",
  engine_marks: true,
  items,
  truncated: false,
  limit: 1000,
  working_collapsed: true,
});

const movesFor = (...items: InboxItem[]) => queueMoves(dashboardCards(items, today), [], [], [], today, "Dell");

const makeNoteAttempt = (intent: NoteAttempt["intent"], overrides: Partial<NoteAttempt> = {}): NoteAttempt => ({
  intent,
  body: homeNoteBody(intent, uuid(999)),
  move: null,
  watch: null,
  draftKey: "draft-1",
  label: "Sample card",
  selection: "sel-1",
  objective: undefined,
  ...overrides,
});

type RefetchResult = { data: InboxSnapshot | undefined; isError: boolean };

function harness(data?: InboxSnapshot, overrides: Partial<HomeSaveActionsPorts> = {}) {
  const cache = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  if (data) cache.setQueryData(queryKey, data, { updatedAt: 100 });
  const snapshotGate = createHomeSnapshotGate();
  const writtenSnapshots: string[] = [];
  const snapshotStore = {
    read: () => "",
    write: (text: string) => {
      writtenSnapshots.push(text);
    },
  };
  const inFlight = { current: new Map<Save, number>() };
  const mounted = { current: true };
  const noteSelection = { current: "sel-1" };
  const emailEdits = new Map<string, PaneEdits & { email: EmailMemory }>();
  const edits: { current: PaneEdits } = { current: {} };
  const automaticUndoKeys = { current: new Map<string, string>() };
  const toast: { current: HTMLElement | null } = { current: null };
  const toastUndoCalls: Undo[] = [];
  const toastUndo = {
    current: (entry: Undo) => {
      toastUndoCalls.push(entry);
    },
  };
  const state: {
    saving: ReadonlyMap<Save, number>;
    moveId: string | null;
    notice: string;
    noticeAlert: boolean;
    noteAttempt: NoteAttempt | undefined;
    refusedNotes: Map<string, RefusedNote>;
    savedNote: string | undefined;
    watchNote: WatchForNote | null;
    reviewDisplay: ReviewDisplay | null;
    pickedObjective: { card: string; id: string } | null;
    switchingBlocked: boolean[];
    reviewing: InboxItem | null;
    undo: Undo[];
  } = {
    saving: new Map(),
    moveId: null,
    notice: "",
    noticeAlert: false,
    noteAttempt: undefined,
    refusedNotes: new Map(),
    savedNote: undefined,
    watchNote: null,
    reviewDisplay: { editing: null, suggestionEdit: null, proposalId: undefined, proposalLabel: null },
    pickedObjective: null,
    switchingBlocked: [],
    reviewing: null,
    undo: [],
  };
  const calls: {
    notices: { text: string; alert: boolean }[];
    setMoveId: (string | null)[];
    setReviewDisplay: (ReviewDisplay | null)[];
    pickObjective: ({ card: string; id: string } | null)[];
    selectAfterSave: { next: QueueMove | undefined; kept: QueueMove | undefined }[];
    retiredVendor: HomeDocNoteTarget[];
    refetchCount: number;
    run: Pending[];
    act: {
      action: Action | "complete" | "reopen";
      items: readonly InboxItem[];
      until?: string | undefined;
      undoing?: boolean | undefined;
      receipt?: TaskReceipt | undefined;
    }[];
    finishMeeting: { key: string; message: string }[];
    undoAutoArgs: { resolution: NonNullable<InboxItem["automaticResolution"]>; key: string }[];
    stepItemArgs: {
      actor: string;
      stepId: string;
      itemId: string;
      version: number;
      completed: boolean;
    }[];
    dismissMeetingArgs: { actor: string; key: string }[];
  } = {
    notices: [],
    setMoveId: [],
    setReviewDisplay: [],
    pickObjective: [],
    selectAfterSave: [],
    retiredVendor: [],
    refetchCount: 0,
    run: [],
    act: [],
    finishMeeting: [],
    undoAutoArgs: [],
    stepItemArgs: [],
    dismissMeetingArgs: [],
  };
  let refetchResult: RefetchResult = { data, isError: false };
  const refetch = async () => {
    calls.refetchCount++;
    return refetchResult;
  };
  const reconcile = createHomeReviewReconcile({
    cache,
    query: { data, dataUpdatedAt: 100, refetch },
    linkedReview: { read: async () => ({ state: "done", reason: null }) },
    home: true,
    redesigned: true,
    phone: false,
    filter: "all",
    partner: "Dell",
    meetingDay: today,
    dates: [],
    meetingOutcomes: [],
    visit: undefined,
    queue: [],
    chosenMove: undefined,
    openedDraftId: null,
    lastGroup: { current: null },
    focusSurvivingReview: { current: null },
    sheetOpener: { current: null },
    setMoveId: () => {},
    setReviewing: () => {},
    setOpenedDraftId: () => {},
    setSheetOpen: () => {},
    focusRow: () => {},
    showNotice: () => {},
  });

  const ports: HomeSaveActionsPorts = {
    cache,
    query: { refetch },
    snapshotStore,
    snapshotGate,
    inFlight,
    mounted,
    redesigned: true,
    chosenMove: undefined,
    docLinkRequest: undefined,
    readOnly: false,
    online: true,
    actor: "joe",
    meetingDay: today,
    visit: undefined,
    noteSelection,
    emailEdits,
    edits,
    focus: {
      retire: (target) => {
        calls.retiredVendor.push(target);
      },
    },
    automaticUndoKeys,
    pending: null,
    editingReview: undefined,
    meetingActor: "joe",
    toast,
    toastUndo,
    setSaving: (next) => {
      state.saving = next;
    },
    setMoveId: (id) => {
      state.moveId = id;
      calls.setMoveId.push(id);
    },
    setNotice: (value) => {
      state.notice = typeof value === "function" ? value(state.notice) : value;
    },
    showNotice: (text, alert = false) => {
      state.savedNote = undefined;
      state.noticeAlert = alert;
      state.notice = text;
      calls.notices.push({ text, alert });
    },
    setNoteAttempt: (attempt) => {
      state.noteAttempt = attempt;
    },
    setRefusedNotes: (value) => {
      state.refusedNotes = typeof value === "function" ? value(state.refusedNotes) : value;
    },
    setSavedNote: (href) => {
      state.savedNote = href;
    },
    setWatchNote: (value) => {
      state.watchNote = typeof value === "function" ? value(state.watchNote) : value;
    },
    setReviewDisplay: (display) => {
      state.reviewDisplay = display;
      calls.setReviewDisplay.push(display);
    },
    pickObjective: (selection) => {
      state.pickedObjective = selection;
      calls.pickObjective.push(selection);
    },
    movesFrom: reconcile.movesFrom,
    nextSiblingMove: reconcile.nextSiblingMove,
    selectAfterSave: (next, kept) => {
      calls.selectAfterSave.push({ next, kept });
    },
    blockSwitching: (blocked) => {
      state.switchingBlocked.push(blocked);
    },
    setReviewing: (value) => {
      state.reviewing = typeof value === "function" ? value(state.reviewing) : value;
    },
    setUndo: (value) => {
      state.undo = typeof value === "function" ? value(state.undo) : value;
    },
    finishMeeting: (key, message) => {
      calls.finishMeeting.push({ key, message });
    },
    run: async (operation) => {
      calls.run.push(operation);
    },
    act: (action, items, until, undoing, receipt) => {
      calls.act.push({ action, items, until, undoing, receipt });
    },
    undoAutomaticCompletion: async (resolution, key) => {
      calls.undoAutoArgs.push({ resolution, key });
      return "open";
    },
    saveStepItem: async (actor, stepId, itemId, version, completed) => {
      calls.stepItemArgs.push({ actor, stepId, itemId, version, completed });
      return { message: "", refresh: false };
    },
    dismissMeetingReview: async (actor, key) => {
      calls.dismissMeetingArgs.push({ actor, key });
      return "Meeting review dismissed.";
    },
    ...overrides,
  };
  const actions = createHomeSaveActions(ports);
  return {
    actions,
    cache,
    snapshotGate,
    writtenSnapshots,
    inFlight,
    mounted,
    noteSelection,
    emailEdits,
    edits,
    automaticUndoKeys,
    toast,
    toastUndo,
    toastUndoCalls,
    state,
    calls,
    setRefetchResult: (next: RefetchResult) => {
      refetchResult = next;
    },
  };
}

test("beginSave and endSave reference-count saves, gate snapshots, pin chosenMove on redesigned Home, and only cancel queries when alone", async () => {
  const item = step(1);
  const chosenMove = movesFor(item)[0];
  assert.ok(chosenMove);
  const h = harness(dashboard([item]), { chosenMove, redesigned: true });

  const cleanBefore = h.snapshotGate.beginRead();
  let firstSignal: AbortSignal | undefined;
  const firstFetch = h.cache.fetchQuery({
    queryKey,
    queryFn: ({ signal }) => {
      firstSignal = signal;
      return new Promise<InboxSnapshot>(() => {});
    },
  });
  await h.actions.beginSave("card");
  await firstFetch;
  assert.equal(firstSignal?.aborted, true, "first save cancels active inbox read");
  assert.equal(cleanBefore(), false, "snapshotGate marks read dirty once write starts");
  assert.deepEqual(h.writtenSnapshots, [""]);
  assert.deepEqual(h.calls.setMoveId, [chosenMove.id]);
  assert.equal(h.inFlight.current.get("card"), 1);
  assert.equal(h.state.saving.get("card"), 1);

  let secondSignal: AbortSignal | undefined;
  void h.cache.fetchQuery({
    queryKey,
    queryFn: ({ signal }) => {
      secondSignal = signal;
      return new Promise<InboxSnapshot>(() => {});
    },
  });
  await h.actions.beginSave("card");
  assert.equal(secondSignal?.aborted, false, "overlapping save does not cancel follow-up read");
  assert.equal(h.inFlight.current.get("card"), 2);
  assert.equal(h.state.saving.get("card"), 2);

  h.actions.endSave("card");
  assert.equal(h.inFlight.current.get("card"), 1);
  assert.equal(h.state.saving.get("card"), 1);
  assert.equal(h.snapshotGate.beginRead()(), false, "snapshotGate stays blocked while count > 0");

  h.actions.endSave("card");
  assert.equal(h.inFlight.current.has("card"), false);
  assert.equal(h.state.saving.size, 0);
  assert.equal(h.snapshotGate.beginRead()(), true, "snapshotGate clears once final write ends");

  const legacy = harness(dashboard([item]), { chosenMove, redesigned: false });
  await legacy.actions.beginSave("review");
  assert.deepEqual(legacy.calls.setMoveId, [], "non-redesigned Home does not pin moveId");
  legacy.actions.endSave("review");
  assert.equal(legacy.inFlight.current.size, 0);
});

test("saveNote respects guards, preserves noteAttempt on unknown, tracks refused/stale watch refreshes, and accepts notes", async () => {
  const item = step(1);
  const leaveIntent: NoteAttempt["intent"] = {
    action: "leave",
    target: { kind: "step", item_id: item.item_id, base_version: item.base_version },
    question: "Confirm lease timing",
  };
  const attempt = makeNoteAttempt(leaveIntent);
  let requestCalls = 0;
  const stubLink: DocLinkRequest = async () => {
    requestCalls++;
    return new Response(null, { status: 500 });
  };

  await Promise.all(
    [
      { docLinkRequest: undefined },
      { docLinkRequest: stubLink, readOnly: true },
      { docLinkRequest: stubLink, online: false },
      { docLinkRequest: stubLink, inFlight: { current: new Map<Save, number>([["card", 1]]) } },
    ].map(async (overrides) => {
      const guarded = harness(dashboard([item]), overrides);
      await guarded.actions.saveNote(attempt);
      assert.equal(requestCalls, 0);
      assert.equal(guarded.calls.notices.length, 0);
    }),
  );

  const unknownH = harness(dashboard([item]), {
    docLinkRequest: async () => {
      throw Error("network down");
    },
  });
  await unknownH.actions.saveNote(attempt);
  assert.equal(unknownH.state.noteAttempt, attempt);
  assert.deepEqual(unknownH.calls.notices.at(-1), {
    text: "Could not confirm the note. Check outcome before sending again.",
    alert: true,
  });
  assert.equal(unknownH.inFlight.current.size, 0);

  const refusedNonStale = harness(dashboard([item]), {
    docLinkRequest: async () => new Response(null, { status: 422 }),
  });
  refusedNonStale.state.noteAttempt = attempt;
  await refusedNonStale.actions.saveNote(attempt);
  assert.equal(refusedNonStale.state.noteAttempt, undefined);
  assert.deepEqual(refusedNonStale.state.refusedNotes.get(attempt.draftKey), {
    label: attempt.label,
    text: "Confirm lease timing",
  });
  assert.deepEqual(refusedNonStale.calls.notices.at(-1), {
    text: "Doc couldn't take the note. Your text was kept.",
    alert: true,
  });
  assert.equal(refusedNonStale.calls.refetchCount, 0);

  const retryAttempt = makeNoteAttempt({
    action: "retry",
    conversation_id: uuid(10),
    turn_id: uuid(11),
  });
  const refusedRetry = harness(dashboard([item]), {
    docLinkRequest: async () => new Response(null, { status: 400 }),
  });
  await refusedRetry.actions.saveNote(retryAttempt);
  assert.equal(refusedRetry.state.refusedNotes.size, 0, "retry refusal without question does not store refusedNotes");

  const staleNoWatch = harness(dashboard([item]), {
    docLinkRequest: async () => new Response(null, { status: 409 }),
  });
  await staleNoWatch.actions.saveNote(attempt);
  assert.deepEqual(staleNoWatch.calls.notices.at(-1), {
    text: "This card changed. Your note was kept.",
    alert: true,
  });
  assert.equal(staleNoWatch.calls.refetchCount, 1);

  const updatedWatch: WatchForNote = {
    id: uuid(30),
    version: 2,
    title: "Updated Watch",
    summary: "Fresh detail",
    href: "/deals?deal=1",
    refresh: async () => null,
  };
  const activeWatch: WatchForNote = {
    id: uuid(30),
    version: 1,
    title: "Watch",
    summary: "Detail",
    href: "/deals?deal=1",
    refresh: async () => updatedWatch,
  };
  const staleWatch = harness(dashboard([item]), {
    docLinkRequest: async () => new Response(null, { status: 404 }),
  });
  staleWatch.state.watchNote = activeWatch;
  await staleWatch.actions.saveNote(makeNoteAttempt(leaveIntent, { watch: activeWatch }));
  assert.equal(staleWatch.state.watchNote, updatedWatch);
  assert.equal(staleWatch.calls.refetchCount, 1);

  const otherWatch: WatchForNote = { ...activeWatch, id: uuid(31) };
  const staleDifferentWatch = harness(dashboard([item]), {
    docLinkRequest: async () => new Response(null, { status: 409 }),
  });
  staleDifferentWatch.state.watchNote = otherWatch;
  await staleDifferentWatch.actions.saveNote(makeNoteAttempt(leaveIntent, { watch: activeWatch }));
  assert.equal(staleDifferentWatch.state.watchNote, otherWatch, "does not overwrite a different selected watch");

  const receipt = { conversation_id: uuid(40), turn_id: uuid(41) };
  const accepted = harness(dashboard([item]), {
    docLinkRequest: async () =>
      new Response(JSON.stringify(receipt), { status: 202, headers: { "content-type": "application/json" } }),
  });
  accepted.state.refusedNotes.set(attempt.draftKey, { label: attempt.label, text: "old" });
  await accepted.actions.saveNote(attempt);
  assert.equal(accepted.state.refusedNotes.has(attempt.draftKey), false);
  assert.equal(accepted.state.savedNote, homeDocChatHref(receipt));
  assert.equal(accepted.state.notice, "Note left for Doc");
  assert.equal(accepted.inFlight.current.size, 0);

  const acceptedNoRefused = harness(dashboard([item]), {
    docLinkRequest: async () =>
      new Response(JSON.stringify(receipt), { status: 202, headers: { "content-type": "application/json" } }),
  });
  const originalMap = acceptedNoRefused.state.refusedNotes;
  await acceptedNoRefused.actions.saveNote(attempt);
  assert.equal(acceptedNoRefused.state.refusedNotes, originalMap, "preserves refusedNotes identity when key absent");
});

test("announceAcceptedNote clears edits, patches cache for leave/reply/vendor targets, respects selection/mount, and handles refetch failure", async () => {
  const item = step(1);
  const move = movesFor(item)[0];
  assert.ok(move);
  const leaveTarget: HomeDocNoteTarget = { kind: "step", item_id: item.item_id, base_version: item.base_version };
  const leaveAttempt = makeNoteAttempt(
    { action: "leave", target: leaveTarget, question: "Check renewal" },
    { move, objective: "obj-1", selection: "sel-1" },
  );
  const h = harness(dashboard([item]));
  const paneKey = JSON.stringify(["joe", move.id, "obj-1"]);
  const keptQuestion = { key: "k1", question: "keep me", typed: true };
  h.emailEdits.set(paneKey, {
    question: keptQuestion,
    email: { mode: "Leave note", note: "clear me" },
  });
  h.setRefetchResult({ data: undefined, isError: true });
  await h.actions.announceAcceptedNote(leaveAttempt, "/doc-chats?chat=a&turn=b");
  await Promise.resolve();
  assert.equal(h.emailEdits.get(paneKey)?.email.note, undefined);
  assert.deepEqual(h.emailEdits.get(paneKey)?.question, keptQuestion);
  const updated = h.cache.getQueryData<DashboardSnapshot>(queryKey);
  assert.deepEqual(updated?.doc_notes?.cleared, [leaveTarget]);
  assert.equal(h.state.savedNote, "/doc-chats?chat=a&turn=b");
  assert.equal(h.state.notice, "Saved. Refresh unavailable.");

  let resolveRefetch: ((value: RefetchResult) => void) | undefined;
  const fallbackEdits = harness(dashboard([item]), {
    query: {
      refetch: () =>
        new Promise<RefetchResult>((resolve) => {
          resolveRefetch = resolve;
        }),
    },
  });
  fallbackEdits.edits.current.question = { key: "k2", question: "clear fallback question", typed: true };
  await fallbackEdits.actions.announceAcceptedNote(leaveAttempt, "/doc-chats?chat=c&turn=d");
  assert.equal(fallbackEdits.state.notice, "Note left for Doc");
  fallbackEdits.state.notice = "Newer notice";
  assert.ok(resolveRefetch);
  resolveRefetch({ data: undefined, isError: true });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fallbackEdits.edits.current.question, undefined);
  assert.equal(fallbackEdits.state.notice, "Newer notice", "does not clobber a newer notice on refetch error");

  const selectionMoved = harness(dashboard([item]));
  const preservedQuestion = { key: "k3", question: "preserve me", typed: true };
  selectionMoved.noteSelection.current = "other-selection";
  selectionMoved.edits.current.question = preservedQuestion;
  await selectionMoved.actions.announceAcceptedNote(leaveAttempt, "/doc-chats?chat=e&turn=f");
  assert.deepEqual(selectionMoved.edits.current.question, preservedQuestion);
  assert.equal(selectionMoved.calls.selectAfterSave.length, 0);
  assert.equal(selectionMoved.state.notice, "Note left for Doc");

  const unmounted = harness(dashboard([item]));
  const unmountedQuestion = { key: "k4", question: "still here", typed: true };
  unmounted.mounted.current = false;
  unmounted.edits.current.question = unmountedQuestion;
  await unmounted.actions.announceAcceptedNote(leaveAttempt, "/doc-chats?chat=g&turn=h");
  assert.deepEqual(unmounted.edits.current.question, unmountedQuestion);
  assert.equal(unmounted.calls.notices.length, 0);
  assert.equal(unmounted.calls.refetchCount, 0);

  const vendorTarget: HomeDocNoteTarget = {
    kind: "vendor_meeting",
    vendor_id: uuid(60),
    contact_id: uuid(61),
    version: "1",
  };
  const vendorH = harness(dashboard([item]));
  await vendorH.actions.announceAcceptedNote(
    makeNoteAttempt({ action: "leave", target: vendorTarget, question: "Book vendor lunch" }),
    "/doc-chats?chat=v&turn=1",
  );
  assert.deepEqual(vendorH.calls.retiredVendor, [vendorTarget]);
  assert.deepEqual(vendorH.cache.getQueryData<DashboardSnapshot>(queryKey)?.doc_notes?.cleared, []);
  assert.equal(vendorH.calls.selectAfterSave.length, 0);

  const matchingNoteItem: InboxItem = {
    ...step(2),
    doc_note: {
      conversation_id: uuid(70),
      turn_id: uuid(71),
      state: "question",
      note: null,
      text: "Clarify?",
      source_href: null,
    },
  };
  const otherTurnItem: InboxItem = {
    ...step(3),
    doc_note: {
      conversation_id: uuid(70),
      turn_id: uuid(72),
      state: "question",
      note: null,
      text: "Other turn",
      source_href: null,
    },
  };
  const replyH = harness(dashboard([matchingNoteItem, otherTurnItem, item]));
  await replyH.actions.announceAcceptedNote(
    makeNoteAttempt({ action: "reply", conversation_id: uuid(70), turn_id: uuid(71), question: "Yes" }),
    "/doc-chats?chat=r&turn=1",
  );
  assert.deepEqual(
    replyH.cache.getQueryData<InboxSnapshot>(queryKey)?.items.map((row) => row.item_id),
    [otherTurnItem.item_id, item.item_id],
  );

  const flatH = harness(flat(item));
  await flatH.actions.announceAcceptedNote(leaveAttempt, "/doc-chats?chat=flat&turn=1");
  assert.deepEqual(flatH.cache.getQueryData<InboxSnapshot>(queryKey), flat(item));
});

test("advanceAcceptedNote cycles sibling objectives on surviving cards, clears reviewDisplay on move change, and falls back to sibling/nextMove", () => {
  const multi = reviewCard(1, [10, 20, 30]);
  const surviving = reviewCard(1, [10, 30]);
  const [multiMove] = movesFor(multi);
  assert.ok(multiMove);
  const h = harness(dashboard([surviving]));
  h.state.watchNote = {
    id: uuid(1),
    version: 1,
    title: "W",
    summary: "D",
    href: "/deals?deal=1",
    refresh: async () => null,
  };
  h.actions.advanceAcceptedNote(
    makeNoteAttempt(
      {
        action: "leave",
        target: {
          kind: "proposal",
          item_id: multi.item_id,
          base_version: multi.base_version,
          proposal_id: uuid(20),
          activity_id: uuid(520),
          routing_revision: "rev-1",
        },
        question: "Skip proposal 20",
      },
      { move: multiMove, objective: uuid(20) },
    ),
    dashboard([surviving]),
  );
  assert.equal(h.state.watchNote, null);
  assert.deepEqual(h.state.pickedObjective, { card: cardKey(surviving), id: uuid(30) });
  assert.deepEqual(h.calls.setReviewDisplay, [], "keeps reviewDisplay when kept.id matches move.id");
  assert.equal(h.calls.selectAfterSave[0]?.kept?.id, cardKey(surviving));

  const fallbackStep = step(2);
  const siblingMove = movesFor(step(3))[0];
  assert.ok(siblingMove);
  const removed = harness(dashboard([fallbackStep]), {
    nextSiblingMove: () => siblingMove,
  });
  removed.actions.advanceAcceptedNote(
    makeNoteAttempt(
      { action: "leave", target: { kind: "step", item_id: multi.item_id, base_version: "1" }, question: "Done" },
      { move: multiMove, objective: uuid(10) },
    ),
    dashboard([fallbackStep]),
  );
  assert.equal(removed.state.pickedObjective, null);
  assert.deepEqual(removed.calls.setReviewDisplay, [null], "clears reviewDisplay when move changes");
  assert.equal(removed.calls.selectAfterSave[0]?.next, siblingMove);
  assert.equal(removed.calls.selectAfterSave[0]?.kept, undefined);

  const nextLead = harness(dashboard([fallbackStep]), {
    nextSiblingMove: () => undefined,
  });
  nextLead.actions.advanceAcceptedNote(
    makeNoteAttempt({ action: "retry", conversation_id: uuid(80), turn_id: uuid(81) }, { move: multiMove }),
    dashboard([fallbackStep]),
  );
  assert.equal(nextLead.calls.selectAfterSave[0]?.next?.id, cardKey(fallbackStep));
});

test("undoAutomatic reuses idempotency key on error, deletes on success, and reports open vs changed", async () => {
  const resolution = { next_step_id: uuid(50), change_id: 7 };
  const autoItem: InboxItem = { ...step(50), automaticResolution: resolution };

  const guarded = harness(dashboard([step(50)]));
  await guarded.actions.undoAutomatic(step(50));
  assert.equal(guarded.calls.undoAutoArgs.length, 0);

  const busyH = harness(dashboard([autoItem]), {
    inFlight: { current: new Map<Save, number>([["card", 1]]) },
  });
  await busyH.actions.undoAutomatic(autoItem);
  assert.equal(busyH.calls.undoAutoArgs.length, 0);

  let shouldThrow = true;
  let outcome: "open" | "changed" = "open";
  const h = harness(dashboard([autoItem]), {
    undoAutomaticCompletion: async (res, key) => {
      h.calls.undoAutoArgs.push({ resolution: res, key });
      if (shouldThrow) throw Error("timeout");
      return outcome;
    },
  });
  h.state.reviewing = autoItem;
  await h.actions.undoAutomatic(autoItem);
  const firstKey = h.calls.undoAutoArgs[0]?.key;
  assert.ok(firstKey);
  assert.equal(h.automaticUndoKeys.current.get(autoItem.item_id), firstKey, "keeps key after error");
  assert.deepEqual(h.state.switchingBlocked, [true, false]);
  assert.equal(h.state.reviewing, autoItem);
  assert.deepEqual(h.calls.notices.at(-1), { text: "Could not confirm Undo. Check outcome.", alert: true });
  assert.equal(h.inFlight.current.size, 0);

  shouldThrow = false;
  outcome = "open";
  await h.actions.undoAutomatic(autoItem);
  assert.equal(h.calls.undoAutoArgs[1]?.key, firstKey, "reuses exact key on retry");
  assert.equal(h.automaticUndoKeys.current.has(autoItem.item_id), false, "deletes key on non-throw");
  assert.equal(h.state.reviewing, null);
  assert.equal(h.calls.setMoveId.at(-1), null);
  assert.equal(h.calls.refetchCount, 1);
  assert.deepEqual(h.calls.notices.at(-1), { text: "Step reopened.", alert: false });

  outcome = "changed";
  await h.actions.undoAutomatic(autoItem);
  assert.notEqual(h.calls.undoAutoArgs[2]?.key, firstKey, "generates fresh key after prior key deleted");
  assert.deepEqual(h.calls.notices.at(-1), {
    text: "This completion changed. Check the latest steps.",
    alert: true,
  });
});

test("saveCovers and finish respect pending guard, route covered vs ordinary cards, and report coverCommand errors", () => {
  const covers: readonly [Cover, Cover] = [
    { item_id: step(1).item_id, base_version: "1", action_id: uuid(1), action_version: 1, record_name: "Alpha" },
    { item_id: step(2).item_id, base_version: "1", action_id: uuid(2), action_version: 1, record_name: "Beta" },
  ];
  const covered = step(1, { covers });
  const plain = step(3);

  const pendingH = harness(dashboard([covered]), {
    pending: { request: command("done", [plain]), before: [plain] },
  });
  pendingH.actions.saveCovers(covered, { change: "complete" });
  assert.deepEqual(pendingH.calls.notices, [
    { text: "Resolve or dismiss the previous request before starting another.", alert: false },
  ]);
  assert.equal(pendingH.calls.run.length, 0);

  const h = harness(dashboard([covered, plain]));
  h.actions.finish(covered, "complete");
  assert.equal(h.calls.run.length, 1);
  assert.equal(h.calls.run[0]?.request.action, "cover");
  assert.equal(h.calls.act.length, 0);

  h.actions.finish(plain, "done");
  assert.equal(h.calls.act.length, 1);
  assert.deepEqual(h.calls.act[0], {
    action: "done",
    items: [plain],
    until: undefined,
    undoing: undefined,
    receipt: undefined,
  });

  h.actions.saveCovers(plain, { change: "complete" });
  assert.equal(h.calls.run.length, 1, "saveCovers without item.covers is a no-op");

  h.actions.saveCovers(covered, { change: "snooze", until: "2000-01-01T00:00:00Z" });
  assert.equal(h.calls.notices.at(-1)?.alert, true);
});

test("changeStepItem enforces guards, handles refresh failure notice, catches errors, and honors mounted ref", async () => {
  const item = step(1);
  const noAction = reviewCard(1, [10]);

  const stepGuards: readonly [InboxItem, Partial<HomeSaveActionsPorts>][] = [
    [item, { actor: null }],
    [noAction, {}],
    [item, { inFlight: { current: new Map<Save, number>([["card", 1]]) } }],
    [item, { pending: { request: command("done", [item]), before: [item] } }],
  ];
  await Promise.all(
    stepGuards.map(async ([target, overrides]) => {
      const guarded = harness(dashboard([item]), overrides);
      await guarded.actions.changeStepItem(target, "sub-1", true);
      assert.equal(guarded.calls.stepItemArgs.length, 0);
    }),
  );
  onlineState = false;
  try {
    const offlineGuard = harness(dashboard([item]));
    await offlineGuard.actions.changeStepItem(item, "sub-1", true);
    assert.equal(offlineGuard.calls.stepItemArgs.length, 0);
  } finally {
    onlineState = true;
  }

  const refreshErr = harness(dashboard([item]), {
    saveStepItem: async () => ({ message: "", refresh: true }),
  });
  refreshErr.setRefetchResult({ data: undefined, isError: true });
  await refreshErr.actions.changeStepItem(item, "sub-1", true);
  assert.deepEqual(refreshErr.calls.notices.at(-1), {
    text: "Could not refresh this step. Reload Home to see the latest progress.",
    alert: true,
  });
  assert.equal(refreshErr.inFlight.current.size, 0);

  const okWithMessage = harness(dashboard([item]), {
    saveStepItem: async () => ({ message: "Step changed.", refresh: false }),
  });
  await okWithMessage.actions.changeStepItem(item, "sub-2", false);
  assert.equal(okWithMessage.calls.refetchCount, 0);
  assert.deepEqual(okWithMessage.calls.notices.at(-1), { text: "Step changed.", alert: true });

  const threw = harness(dashboard([item]), {
    saveStepItem: async () => {
      throw Error("boom");
    },
  });
  await threw.actions.changeStepItem(item, "sub-3", true);
  assert.deepEqual(threw.calls.notices.at(-1), {
    text: "Could not confirm this item changed. Try again.",
    alert: true,
  });
  assert.equal(threw.inFlight.current.size, 0);

  const unmounted = harness(dashboard([item]), {
    saveStepItem: async () => {
      unmounted.mounted.current = false;
      throw Error("late");
    },
  });
  await unmounted.actions.changeStepItem(item, "sub-4", true);
  assert.deepEqual(unmounted.calls.notices, [{ text: "", alert: false }]);
});

test("confirmSave clears notice, mounts toast, and wires Undo click through toastUndo ref", () => {
  const item = step(1);
  const entry: Undo = { action: "reopen", items: [item] };
  const h = harness(dashboard([item]));
  h.state.notice = "Waiting...";
  h.actions.confirmSave("Marked done.", entry);
  assert.equal(h.state.notice, "");
  assert.ok(h.toast.current);
  const button = h.toast.current.querySelector<HTMLButtonElement>(".receipt-undo");
  assert.ok(button);
  button.click();
  assert.deepEqual(h.toastUndoCalls, [entry]);

  h.actions.confirmSave("Dropped.");
  assert.equal(h.toast.current?.querySelector(".receipt-undo"), null);
});

test("undoChange removes only the matching entry and dispatches mark restore or receipt reopen", () => {
  const first = step(1);
  const second = step(2);
  const receipt: TaskReceipt = { engine: true, action_id: uuid(1), version: 2, status: "done" };
  const reopenEntry: Undo = { action: "reopen", items: [first], receipt };
  const snoozeEntry: Undo = {
    items: [second],
    mark: {
      item_id: second.item_id,
      base_version: second.base_version,
      disposition: "snoozed",
      snoozed_until: "2099-01-01T14:00:00Z",
    },
  };
  const h = harness(dashboard([first, second]));
  h.state.undo = [reopenEntry, snoozeEntry];

  h.actions.undoChange(reopenEntry);
  assert.deepEqual(h.state.undo, [snoozeEntry]);
  assert.deepEqual(h.calls.act[0], {
    action: "reopen",
    items: [first],
    until: undefined,
    undoing: true,
    receipt,
  });

  h.actions.undoChange(snoozeEntry);
  assert.deepEqual(h.state.undo, []);
  assert.deepEqual(h.calls.act[1], {
    action: "snooze",
    items: [second],
    until: "2099-01-01T14:00:00Z",
    undoing: true,
    receipt: undefined,
  });
});

test("submitDrop honors guards, routes covers vs card with remember vs non-card targets", () => {
  const covers: readonly [Cover, Cover] = [
    { item_id: step(1).item_id, base_version: "1", action_id: uuid(1), action_version: 1, record_name: "Alpha" },
    { item_id: step(2).item_id, base_version: "1", action_id: uuid(2), action_version: 1, record_name: "Beta" },
  ];
  const covered = step(1, { covers });
  const cardItem = reviewCard(1, [10], {}, { home_proposal_drop: true });
  const stepItem = step(4);
  const remember: DocExclusionTarget = { scope: "sender_email", match_value: "news@example.invalid" };

  const blocked = harness(dashboard([stepItem]), { editingReview: "decision" });
  blocked.actions.submitDrop(stepItem, "");
  assert.equal(blocked.calls.run.length, 0);

  const h = harness(dashboard([covered, cardItem, stepItem]));
  h.actions.submitDrop(covered, "");
  assert.equal(h.calls.run[0]?.request.action, "cover");
  if (h.calls.run[0]?.request.action === "cover") {
    assert.equal(h.calls.run[0].request.change, "drop");
    assert.ok(h.calls.run[0].request.reason.length > 0);
  }

  h.actions.submitDrop(
    cardItem,
    "",
    {
      kind: "card",
      card_id: cardItem.card_id ?? cardItem.item_id,
      item_id: cardItem.item_id,
      base_version: cardItem.base_version,
      draft: null,
      proposals: [{ id: uuid(10), activity_id: uuid(510), routing_revision: "rev-1" }],
    },
    remember,
  );
  const cardReq = h.calls.run[1]?.request;
  assert.equal(cardReq?.action, "drop");
  if (cardReq?.action === "drop") {
    assert.equal(cardReq.reason, "", "card drop keeps blank reason rather than reasonlessDrop");
    assert.equal(cardReq.target.kind, "card");
    if (cardReq.target.kind === "card") assert.deepEqual(cardReq.target.remember, remember);
  }

  h.actions.submitDrop(stepItem, "", { kind: "step", id: uuid(4), version: 3 }, remember);
  const stepReq = h.calls.run[2]?.request;
  assert.equal(stepReq?.action, "drop");
  if (stepReq?.action === "drop") {
    assert.ok(stepReq.reason.length > 0, "non-card drop falls back to reasonlessDrop");
    assert.equal("remember" in stepReq.target, false);
  }

  h.actions.submitDrop(stepItem, "", null);
  assert.equal(h.calls.run.length, 3, "null target is a no-op");
});

test("dropMeeting enforces guards, dismisses with viewer, and reports failure while ending save", async () => {
  const dropGuards: Partial<HomeSaveActionsPorts>[] = [
    { meetingActor: null },
    { inFlight: { current: new Map<Save, number>([["card", 1]]) } },
    { editingReview: "draft" },
  ];
  await Promise.all(
    dropGuards.map(async (overrides) => {
      const guarded = harness(undefined, overrides);
      await guarded.actions.dropMeeting("mtg-1");
      assert.equal(guarded.calls.dismissMeetingArgs.length, 0);
    }),
  );

  const h = harness(undefined, { meetingActor: "dell" });
  await h.actions.dropMeeting("mtg-2");
  assert.deepEqual(h.calls.dismissMeetingArgs, [{ actor: "dell", key: "mtg-2" }]);
  assert.deepEqual(h.calls.finishMeeting, [{ key: "mtg-2", message: "Meeting review dismissed." }]);
  assert.equal(h.inFlight.current.size, 0);

  const failing = harness(undefined, {
    meetingActor: "dell",
    dismissMeetingReview: async () => {
      throw Error("503");
    },
  });
  await failing.actions.dropMeeting("mtg-3");
  assert.deepEqual(failing.calls.notices.at(-1), {
    text: "Dismissal not confirmed. Check the meeting review.",
    alert: true,
  });
  assert.equal(failing.inFlight.current.size, 0);
});
