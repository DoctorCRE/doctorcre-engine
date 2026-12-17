import assert from "node:assert/strict";
import test from "node:test";
import type { WeeklyCallRosterDeal } from "./client.ts";
import {
  acceptRemoteNote,
  buildFocusSignal,
  combineNotesAfterConflict,
  createMemoryDraftStore,
  defaultFilters,
  describePeerFocus,
  filterRosterDeals,
  keepLocalAfterConflict,
  mondayRowId,
  moveSelection,
  type NoteDraftMap,
  nextFocusFromKey,
  reconcileRemoteNotes,
  restoreDrafts,
  revealPeerRow,
  updateNoteDraft,
  type WeeklyCallPeer,
} from "./selection.ts";

const DEAL_1 = "22222222-2222-4222-8222-222222222201";
const DEAL_2 = "22222222-2222-4222-8222-222222222202";
const DEAL_3 = "22222222-2222-4222-8222-222222222203";
const NOTE_1 = "55555555-5555-4555-8555-555555555501";
const NOTE_2 = "55555555-5555-4555-8555-555555555502";

const deals: readonly WeeklyCallRosterDeal[] = [
  {
    id: DEAL_1,
    name: "Demo Northside Clinic",
    owner: "joe",
    phase: "negotiation",
    scope: "local",
    account_name: null,
    active: true,
    unavailable_reason: null,
    next_step: "Send counter",
    due_on: "2026-12-18",
    latest_note: { id: NOTE_1, by: "joe", at: "2026-12-14T15:05:00Z", text: "Initial note." },
    notes: [{ id: NOTE_1, by: "joe", at: "2026-12-14T15:05:00Z", text: "Initial note." }],
    evidence_revision: 1,
  },
  {
    id: DEAL_2,
    name: "Demo Oakridge Dental",
    owner: "dell",
    phase: "due_diligence",
    scope: "national_account",
    account_name: "Demo Heartland Group",
    active: true,
    unavailable_reason: null,
    next_step: "Check site access",
    due_on: "2026-12-19",
    latest_note: null,
    notes: [],
    evidence_revision: 1,
  },
  {
    id: DEAL_3,
    name: "Demo Riverbend Ortho",
    owner: "joe",
    phase: "closing",
    scope: "local",
    account_name: null,
    active: false,
    unavailable_reason: "Parked",
    next_step: null,
    due_on: null,
    latest_note: null,
    notes: [],
    evidence_revision: 1,
  },
];

test("mondayRowId reuses Monday review deal row IDs", () => {
  assert.equal(mondayRowId(DEAL_1), `deal-${DEAL_1}`);
});

test("filterRosterDeals filters independently by owner, stage, scope, and search", () => {
  assert.equal(filterRosterDeals(deals, defaultFilters()).length, 3);
  assert.deepEqual(
    filterRosterDeals(deals, { ...defaultFilters(), owner: "dell" }).map((row) => row.id),
    [DEAL_2],
  );
  assert.deepEqual(
    filterRosterDeals(deals, { ...defaultFilters(), stage: "negotiation" }).map((row) => row.id),
    [DEAL_1],
  );
  assert.deepEqual(
    filterRosterDeals(deals, { ...defaultFilters(), scope: "national_account" }).map((row) => row.id),
    [DEAL_2],
  );
  assert.deepEqual(
    filterRosterDeals(deals, { ...defaultFilters(), search: "heartland" }).map((row) => row.id),
    [DEAL_2],
  );
});

test("moveSelection and nextFocusFromKey navigate keyboard-only without changing review marks", () => {
  const ids = [DEAL_1, DEAL_2, DEAL_3];
  assert.equal(moveSelection(ids, null, "next"), DEAL_1);
  assert.equal(moveSelection(ids, DEAL_1, "next"), DEAL_2);
  assert.equal(moveSelection(ids, DEAL_3, "next"), DEAL_3);
  assert.equal(moveSelection(ids, DEAL_2, "prev"), DEAL_1);
  assert.equal(moveSelection(ids, DEAL_1, "prev"), DEAL_1);
  assert.equal(moveSelection(ids, DEAL_2, "first"), DEAL_1);
  assert.equal(moveSelection(ids, DEAL_1, "last"), DEAL_3);

  const down = nextFocusFromKey({
    key: "ArrowDown",
    isEditableTarget: false,
    visibleIds: ids,
    selectedDealId: DEAL_1,
    activeField: "row",
  });
  assert.deepEqual(down, { type: "select", dealId: DEAL_2, field: "row" });

  const enter = nextFocusFromKey({
    key: "Enter",
    isEditableTarget: false,
    visibleIds: ids,
    selectedDealId: DEAL_2,
    activeField: "row",
  });
  assert.deepEqual(enter, { type: "open_note", dealId: DEAL_2, field: "note" });

  const typingIgnored = nextFocusFromKey({
    key: "j",
    isEditableTarget: true,
    visibleIds: ids,
    selectedDealId: DEAL_1,
    activeField: "note",
  });
  assert.equal(typingIgnored, null);

  const escapeEditable = nextFocusFromKey({
    key: "Escape",
    isEditableTarget: true,
    visibleIds: ids,
    selectedDealId: DEAL_1,
    activeField: "note",
  });
  assert.deepEqual(escapeEditable, { type: "exit_field", dealId: DEAL_1, field: "row" });

  const jumpPeer = nextFocusFromKey({
    key: "g",
    isEditableTarget: false,
    visibleIds: ids,
    selectedDealId: DEAL_1,
    activeField: "row",
  });
  assert.deepEqual(jumpPeer, { type: "show_peer" });
});

test("describePeerFocus detects filtered-out peer row and revealPeerRow clears blocking filters", () => {
  const peer: WeeklyCallPeer = { partner: "dell", dealId: DEAL_2, field: "note" };
  const filters = { ...defaultFilters(), owner: "joe" as const, stage: "negotiation" };
  const visible = filterRosterDeals(deals, filters);
  const status = describePeerFocus(peer, visible, deals);
  assert.ok(status);
  assert.equal(status.partnerLabel, "Dell");
  assert.equal(status.dealName, "Demo Oakridge Dental");
  assert.equal(status.isFilteredOut, true);

  const secondDeal = deals[1];
  assert.ok(secondDeal);
  const revealed = revealPeerRow(filters, secondDeal);
  assert.equal(revealed.owner, "all");
  assert.equal(revealed.stage, null);
  assert.equal(
    filterRosterDeals(deals, revealed).some((row) => row.id === DEAL_2),
    true,
  );
});

test("buildFocusSignal never includes raw unsaved text", () => {
  const signal = buildFocusSignal(DEAL_1, "note");
  assert.deepEqual(signal, { dealId: DEAL_1, field: "note" });
  assert.deepEqual(Object.keys(signal).sort(), ["dealId", "field"]);
  assert.deepEqual(buildFocusSignal(null, "note"), { dealId: null, field: null });
});

test("unsaved note conflict preserves local text on live save and supports recovery and store round-trip", () => {
  const store = createMemoryDraftStore();
  const callId = "11111111-1111-4111-8111-111111111101";
  let drafts: NoteDraftMap = new Map();

  drafts = updateNoteDraft(drafts, {
    callId,
    dealId: DEAL_1,
    localText: "Joe local unsaved draft about parking ratio",
    baseRevision: 1,
    baseNoteId: NOTE_1,
    store,
  });
  assert.equal(drafts.get(DEAL_1)?.conflict, false);

  // Navigate away and restore from store.
  const restored = restoreDrafts(callId, deals, store);
  assert.equal(restored.get(DEAL_1)?.localText, "Joe local unsaved draft about parking ratio");

  // Live save arrives from Dell on DEAL_1 mid-edit.
  const firstDeal = deals[0];
  assert.ok(firstDeal);
  const incomingDeals: readonly WeeklyCallRosterDeal[] = [
    {
      ...firstDeal,
      evidence_revision: 2,
      latest_note: {
        id: NOTE_2,
        by: "dell",
        at: "2026-12-14T15:12:00Z",
        text: "Dell confirmed parking variance with landlord.",
      },
    },
    ...deals.slice(1),
  ];
  const conflicted = reconcileRemoteNotes(restored, incomingDeals, 2);
  const entry = conflicted.get(DEAL_1);
  assert.ok(entry);
  assert.equal(entry.conflict, true);
  assert.equal(entry.localText, "Joe local unsaved draft about parking ratio");
  assert.equal(entry.remoteNote?.text, "Dell confirmed parking variance with landlord.");

  // Recovery option 1: keep local rebased to revision 2.
  const kept = keepLocalAfterConflict(conflicted, DEAL_1, 2, NOTE_2, callId, store);
  assert.equal(kept.get(DEAL_1)?.conflict, false);
  assert.equal(kept.get(DEAL_1)?.localText, "Joe local unsaved draft about parking ratio");
  assert.equal(kept.get(DEAL_1)?.baseRevision, 2);

  // Recovery option 2: combine remote + local.
  const combined = combineNotesAfterConflict(conflicted, DEAL_1, 2, NOTE_2, callId, store);
  assert.equal(combined.get(DEAL_1)?.conflict, false);
  assert.match(combined.get(DEAL_1)?.localText ?? "", /Dell confirmed parking variance/);
  assert.match(combined.get(DEAL_1)?.localText ?? "", /Joe local unsaved draft/);

  // Recovery option 3: accept remote discards local draft.
  const accepted = acceptRemoteNote(conflicted, DEAL_1, callId, store);
  assert.equal(accepted.has(DEAL_1), false);
  assert.equal(store.read(callId, DEAL_1), "");
});
