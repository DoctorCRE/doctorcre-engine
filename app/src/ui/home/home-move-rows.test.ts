/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, createElement, isValidElement, type ReactNode } from "react";
import { B1 } from "../../../../shared/doc-deal-decisions.ts";
import type { HomeDocNotice } from "../../../../shared/home.ts";
import { meetingPrep } from "../../../test/fixtures/home-meeting-prep.ts";
import { homeReminder } from "../../../test/fixtures/home-reminder.ts";
import type { DeskRow } from "./dashboard-read.ts";
import type { RankedRow, ReadyDocWork } from "./doc-work-client.ts";
import type { MoveGroupDisplay, MoveRowPorts } from "./home-move-rows.tsx";
import type { InboxItem } from "./inbox.tsx";
import type { DeskRowGroup, MoveGroup, QueueMove } from "./move-queue.ts";

const uiSource = new URL("../", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code;
    return { format: "module", source, shortCircuit: true };
  },
});
const {
  activateMoveRow,
  deskRowDomId,
  moveRowId,
  quickActions,
  renderDocWorkRow,
  renderMove,
  renderMoveGroup,
  renderMoveMeta,
  renderRankedRow,
  renderVendorMove,
} = await import("./home-move-rows.tsx");
const { DecisionSave, WatchActions } = await import("./deal-decision-workbench.tsx");
const { parseEngineDashboardCard } = await import("./inbox.tsx");
test.after(() => hook.deregister());

const dom = new JSDOM("<!doctype html><body></body>", { url: "https://app.example.invalid/" });
for (const key of ["window", "document", "navigator", "location", "HTMLElement", "MouseEvent"] as const) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const { createRoot } = await import("react-dom/client");
test.after(() => dom.window.close());

const baseItem = parseEngineDashboardCard(homeReminder, {});
const waitingItem = {
  ...baseItem,
  section: "snoozed",
  disposition: "snoozed",
  snoozed_until: "2026-11-06T15:00:00Z",
} satisfies InboxItem;
const notice = {
  conversation_id: "sample-chat",
  turn_id: "sample-turn",
  state: "question",
  note: "Confirm the timing.",
  text: "Which day works?",
  source_href: "/deals?deal=sample",
} satisfies HomeDocNotice;

const baseRow = {
  id: "move:sample",
  title: "Confirm the follow-up",
  record: "Example Practice",
  category: "Deal",
  status: undefined,
  filter: "tasks",
  group: "Today",
  due: null,
} satisfies Pick<QueueMove, "id" | "title" | "record" | "category" | "status" | "filter" | "group" | "due">;

const itemMove = {
  ...baseRow,
  id: "move:item-1",
  kind: "item",
  item: baseItem,
} satisfies QueueMove;

const meetingMove = {
  ...baseRow,
  id: "meeting:sample-1",
  title: "Review tour notes",
  category: "Meeting",
  kind: "meeting",
  meeting: {
    key: "meeting-key-1",
    title: "Review tour notes",
    start: meetingPrep.start_at,
    end: meetingPrep.end_at,
  },
} satisfies QueueMove;

const decisionMove = {
  ...baseRow,
  id: "decision:b1",
  title: "Follow up on broker reply",
  kind: "decision",
  work: { decision: B1, nudges: [], record: "Example Practice" },
} satisfies QueueMove;

const dateMove = {
  ...baseRow,
  id: "date:sample-1",
  title: "Notice deadline",
  kind: "date",
  date: {
    id: "date-1",
    dealId: baseItem.deal_id ?? "deal-1",
    dealName: "Example Practice",
    kind: "Notice",
    day: "2026-11-26",
  },
} satisfies QueueMove;

const prepMove = {
  ...baseRow,
  id: "prep:sample-1",
  title: "Prepare for site tour",
  category: "Prep",
  kind: "prep",
  prep: { ...meetingPrep, estimated_fee: 48500 },
} satisfies QueueMove;

const vendorMove = {
  ...baseRow,
  id: "vendor:sample-1",
  title: "Call Example Vendor",
  category: "Vendor",
  kind: "vendor",
  suggestion: {
    target: { kind: "vendor_meeting", vendor_id: "vendor-1", contact_id: "contact-1", version: "a".repeat(64) },
    source_links: [],
    people: [{ id: "vendor-1", name: "Example Vendor", contact_id: "contact-1", contact_name: "Sample Contact" }],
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

const vendorNoticeMove = {
  ...baseRow,
  id: "vendor-notice:sample-1",
  title: "Vendor note ready",
  category: "Vendor",
  kind: "vendor_notice",
  notice,
} satisfies QueueMove;

const weeklyReviewMove = {
  ...baseRow,
  id: "weekly_review:2026-11-23",
  title: "Weekly review",
  category: "Review",
  kind: "weekly_review",
} satisfies QueueMove;

const sampleRank = {
  kind: "doc_work",
  record: { ref: { id: "work-1" }, label: "Example Deal Fallback", href: "/deals?deal=sample" },
  rank_reason: "Highest priority today",
} satisfies RankedRow;

const genericDocWork = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "deal_update",
  title: "Review Doc summary",
  why_now: "New lease redlines arrived",
  version: "v1",
  proposals: [],
  drafts: [],
} satisfies ReadyDocWork;

const weeklyClientDocWork = {
  ...genericDocWork,
  id: "22222222-2222-4222-8222-222222222222",
  kind: "weekly_update",
  title: "Send weekly client update",
  weekly_update: {
    call_id: "33333333-3333-4333-8333-333333333333",
    update_id: "44444444-4444-4444-8444-444444444444",
    deal_id: "55555555-5555-4555-8555-555555555555",
    conversation_id: "66666666-6666-4666-8666-666666666666",
    turn_id: "77777777-7777-4777-8777-777777777777",
    audience: "client",
    role: "client",
    recipient_name: "Sample Doctor",
    address: "doctor@example.invalid",
    revision: 1,
    deal_name: "Example Practice",
    draft_version: 1,
  },
} satisfies ReadyDocWork;

const weeklyVendorDocWork = {
  ...weeklyClientDocWork,
  id: "88888888-8888-4888-8888-888888888888",
  title: "Send weekly attorney update",
  weekly_update: {
    ...weeklyClientDocWork.weekly_update,
    audience: "vendor",
    role: "attorney",
  },
} satisfies ReadyDocWork;

function ports(overrides: Partial<MoveRowPorts> = {}): MoveRowPorts {
  return {
    readOnly: false,
    quickDisabled: false,
    async dropMeeting() {},
    decisionSave: { disabled: false, saving() {}, canSave: () => true },
    rowNeighbours: () => [],
    async refreshDecisions() {},
    focusRow() {},
    inboxRow: {
      redesigned: true,
      openingLocked: false,
      online: true,
      busy: false,
      editingReview: false,
      snoozeOpener: { current: null },
      openSnooze() {},
      submitDrop() {},
      setDropping() {},
    },
    openingLocked: false,
    selectMove() {},
    selectDeskRow() {},
    paneShown: true,
    outreachPicked: false,
    chosenId: undefined,
    moveId: null,
    ...overrides,
  };
}

function mount(t: TestContext) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(() => {
    act(() => root.unmount());
    host.remove();
  });
  return {
    host,
    show(node: ReactNode) {
      act(() => root.render(node));
    },
    get<T extends HTMLElement>(selector: string) {
      const element = host.querySelector<T>(selector);
      assert.ok(element, selector);
      return element;
    },
    button(label: string) {
      const button = [...host.querySelectorAll("button")].find((element) => element.textContent?.trim() === label);
      assert.ok(button, label);
      return button;
    },
  };
}

function clickWithDetail(target: HTMLElement, detail: number) {
  act(() => {
    target.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true, detail }));
  });
}

test("moveRowId and deskRowDomId resolve item IDs, move IDs, and doc work IDs", () => {
  assert.equal(moveRowId(itemMove), baseItem.item_id);
  assert.equal(moveRowId(dateMove), dateMove.id);
  assert.equal(deskRowDomId(undefined), null);
  assert.equal(deskRowDomId({ id: "desk:item", kind: "move", move: itemMove }), baseItem.item_id);
  assert.equal(deskRowDomId({ id: "desk:date", kind: "move", move: dateMove }), dateMove.id);
  assert.equal(
    deskRowDomId({ id: "doc_work:1", kind: "doc_work", work: genericDocWork, rank: sampleRank }),
    "doc_work:1",
  );
});

test("renderVendorMove preserves vendor markup, aria state, and keyboard vs pointer selection", (t) => {
  const view = mount(t);
  const selectMove = t.mock.fn();
  const state = ports({ selectMove, openingLocked: true, chosenId: vendorMove.id });

  const element = renderVendorMove(vendorMove, true, state);
  assert.ok(isValidElement(element));
  assert.equal(element.key, vendorMove.id);
  view.show(element);

  const card = view.get("[data-inbox-row]");
  assert.equal(card.dataset.inboxRow, vendorMove.id);
  assert.equal(card.getAttribute("data-shortcut-card"), "");
  const button = view.get<HTMLButtonElement>("button.v2-row.home-move-row.vendor-row");
  assert.equal(button.getAttribute("data-shortcut-open"), "");
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.equal(button.getAttribute("aria-disabled"), "true");
  assert.equal(view.get(".v2-row-title").textContent, vendorMove.title);

  clickWithDetail(button, 1);
  clickWithDetail(button, 0);
  assert.deepEqual(selectMove.mock.calls[0]?.arguments, [vendorMove, button, false]);
  assert.deepEqual(selectMove.mock.calls[1]?.arguments, [vendorMove, button, true]);

  view.show(renderMove(vendorNoticeMove, ports({ chosenId: vendorNoticeMove.id, outreachPicked: true })));
  const noticeButton = view.get<HTMLButtonElement>("button.vendor-row");
  assert.equal(noticeButton.getAttribute("aria-pressed"), "false");
  assert.equal(noticeButton.getAttribute("aria-disabled"), null);
});

test("renderMoveMeta renders failed task notice, group count, DocSpark, and overdue styling", (t) => {
  const view = mount(t);
  const failedItemMove: QueueMove = {
    ...itemMove,
    group: "Overdue",
    item: { ...baseItem, source_state: "failed" },
  };
  view.show(renderMoveMeta(failedItemMove, "danger", "Example Dental", 3, "2 days late"));

  const meta = view.get(".v2-row-meta");
  const tag = view.get(".v2-tag.home-move-tag");
  assert.equal(tag.dataset.tone, "danger");
  assert.equal(tag.textContent, "Deal");
  assert.match(meta.textContent ?? "", /Didn't go through/);
  assert.equal(view.get(".home-move-record").textContent, "Example Dental");
  assert.equal(view.get(".home-group-count").textContent, "3 waiting");
  assert.equal(view.host.querySelector(".home-move-doc"), null);
  const due = view.get(".home-move-due");
  assert.equal(due.className, "home-move-due urgent");
  assert.equal(due.textContent, "2 days late");

  const emailFailedMove: QueueMove = { ...failedItemMove, filter: "email" };
  view.show(renderMoveMeta(emailFailedMove, undefined, null, undefined, null));
  assert.doesNotMatch(view.host.textContent ?? "", /Didn't go through/);
  assert.equal(view.host.querySelector(".home-move-record"), null);
  assert.equal(view.host.querySelector(".home-group-count"), null);
  assert.equal(view.host.querySelector(".home-move-due"), null);

  view.show(renderMoveMeta(prepMove, "prep", null, undefined, "2:00 PM"));
  assert.equal(view.get(".home-move-doc .sr-only").textContent, "Doc prepared");
  assert.equal(view.get(".home-move-due").className, "home-move-due");
});

test("renderMove strips Today due prefixes, formats fees, sets pressed states, and wires quick actions fieldset", (t) => {
  const view = mount(t);
  const selectMove = t.mock.fn();
  const submitDrop = t.mock.fn();
  const move: QueueMove = {
    ...prepMove,
    group: "Today",
    due: "Today · 2:00 PM",
  };
  view.show(renderMove(move, ports({ selectMove, chosenId: move.id }), "Top deal today"));
  const card = view.get("[data-inbox-row]");
  assert.equal(card.dataset.inboxRow, move.id);
  assert.equal(card.dataset.moveGroup, undefined);
  assert.equal(card.dataset.groupCount, undefined);
  assert.equal(view.get(".home-move-due").textContent, "2:00 PM");
  assert.equal(view.get(".home-rank-reason").textContent, "Top deal today");
  assert.equal(view.get(".home-move-fee").textContent, "$48,500");
  assert.ok(view.host.querySelector(".home-move-chevron"));
  assert.equal(view.get("button.home-move-row").getAttribute("aria-pressed"), "true");
  assert.equal(view.host.querySelector("fieldset.home-quick-actions"), null);

  const todayOnlyDue: QueueMove = { ...dateMove, group: "Today", due: "Today" };
  view.show(renderMove(todayOnlyDue, ports()));
  assert.equal(view.host.querySelector(".home-move-due"), null);

  const thisWeekDue: QueueMove = { ...dateMove, group: "This week", due: "Today · Thu" };
  view.show(renderMove(thisWeekDue, ports()));
  assert.equal(view.get(".home-move-due").textContent, "Today · Thu");

  const warmMove: QueueMove = {
    ...baseRow,
    id: "warm:1",
    kind: "warm_reply",
    header: "Warm reply",
    facts: [],
    openHref: "/leads",
  };
  view.show(renderMove(warmMove, ports()));
  assert.equal(view.get(".home-move-summary").textContent, "Follow up. They replied to your outreach.");

  view.show(renderMove(weeklyReviewMove, ports({ paneShown: false, moveId: weeklyReviewMove.id })));
  assert.equal(view.get("button.home-move-row").getAttribute("aria-pressed"), "true");

  const itemPorts = ports({
    quickDisabled: true,
    inboxRow: { ...ports().inboxRow, submitDrop },
  });
  view.show(renderMove(itemMove, itemPorts));
  const fieldset = view.get<HTMLFieldSetElement>("fieldset.home-quick-actions");
  assert.equal(fieldset.getAttribute("aria-label"), itemMove.title);
  assert.equal(fieldset.disabled, true);
  assert.equal(view.button("Snooze").textContent, "Snooze");
  assert.equal(view.button("Drop").textContent, "Drop");
});

test("quickActions gates readOnly/filter/waiting/doc_note and wires meeting, decision, and item actions", async (t) => {
  const view = mount(t);
  const dropMeeting = t.mock.fn(async () => {});
  const selectMove = t.mock.fn();
  const rowNeighbours = t.mock.fn(() => ["next-row"]);
  const refreshDecisions = t.mock.fn(async () => {});
  const focusRow = t.mock.fn();
  const base = ports({ dropMeeting, selectMove, rowNeighbours, refreshDecisions, focusRow });

  assert.equal(quickActions(meetingMove, { ...base, readOnly: true }), null);
  assert.equal(quickActions({ ...meetingMove, filter: "email" }, base), null);
  assert.equal(quickActions(dateMove, base), null);
  assert.equal(quickActions({ ...itemMove, item: waitingItem }, base), null);
  assert.equal(quickActions({ ...itemMove, item: { ...baseItem, doc_note: notice } }, base), null);

  const parentClick = t.mock.fn();
  view.show(createElement("div", { onClick: parentClick }, quickActions(meetingMove, base)));
  const dropButton = view.button("Drop");
  assert.equal(dropButton.className, "v2-btn v2-btn--secondary");
  assert.equal(dropButton.disabled, false);
  clickWithDetail(dropButton, 1);
  assert.deepEqual(dropMeeting.mock.calls[0]?.arguments, [meetingMove.meeting.key]);
  assert.equal(parentClick.mock.callCount(), 0);

  view.show(createElement("div", null, quickActions(meetingMove, { ...base, quickDisabled: true })));
  assert.equal(view.button("Drop").disabled, true);

  const decisionNode = quickActions(decisionMove, base);
  assert.ok(isValidElement<{ value: MoveRowPorts["decisionSave"]; children: ReactNode }>(decisionNode));
  assert.equal(decisionNode.type, DecisionSave);
  assert.equal(decisionNode.props.value, base.decisionSave);
  const watchActions = decisionNode.props.children;
  assert.ok(
    isValidElement<{ decision: typeof B1; quick: boolean; refresh: (keyboard?: boolean) => Promise<void> }>(
      watchActions,
    ),
  );
  assert.equal(watchActions.type, WatchActions);
  assert.equal(watchActions.props.decision, B1);
  assert.equal(watchActions.props.quick, true);

  await watchActions.props.refresh(true);
  assert.deepEqual(rowNeighbours.mock.calls[0]?.arguments, [decisionMove.id]);
  assert.equal(refreshDecisions.mock.callCount(), 1);
  assert.deepEqual(focusRow.mock.calls[0]?.arguments, [["next-row"]]);

  await watchActions.props.refresh(false);
  assert.equal(focusRow.mock.callCount(), 1);
});

test("activateMoveRow prefers onClickDeskRow, then onClickMove, then the row move", (t) => {
  const selectMove = t.mock.fn();
  const selectDeskRow = t.mock.fn();
  const opener = document.createElement("button");
  const deskRow: DeskRow = { id: "doc_work:1", kind: "doc_work", work: genericDocWork, rank: sampleRank };
  const state = ports({ selectMove, selectDeskRow });

  const deskGroup: MoveGroupDisplay = {
    key: "deal:1",
    count: 2,
    label: "Example Practice",
    overdue: false,
    open: false,
    activeRowId: null,
    onClickMove: dateMove,
    onClickDeskRow: deskRow,
  };
  activateMoveRow(itemMove, deskGroup, opener, true, state);
  assert.deepEqual(selectDeskRow.mock.calls[0]?.arguments, [deskRow, opener, true]);
  assert.equal(selectMove.mock.callCount(), 0);

  activateMoveRow(itemMove, { ...deskGroup, onClickDeskRow: undefined }, opener, false, state);
  assert.deepEqual(selectMove.mock.calls[0]?.arguments, [dateMove, opener, false]);

  activateMoveRow(itemMove, undefined, opener, true, state);
  assert.deepEqual(selectMove.mock.calls[1]?.arguments, [itemMove, opener, true]);
});

test("renderMoveGroup unwraps single moves and tracks overdue danger and activeMember for multi-move groups", (t) => {
  const view = mount(t);
  const selectMove = t.mock.fn();
  const singleGroup: MoveGroup = {
    key: "single:1",
    kind: "single",
    label: null,
    group: "Today",
    primary: itemMove,
    moves: [itemMove],
  };
  view.show(renderMoveGroup(singleGroup, ports({ selectMove })));
  assert.equal(view.get("[data-inbox-row]").dataset.moveGroup, undefined);
  assert.ok(view.host.querySelector("fieldset.home-quick-actions"));

  const overdueSecond: QueueMove = {
    ...dateMove,
    id: "date:overdue",
    group: "Overdue",
  };
  const multiGroup: MoveGroup = {
    key: "deal:sample",
    kind: "deal",
    label: "Example Practice",
    group: "Today",
    primary: itemMove,
    moves: [itemMove, overdueSecond],
  };

  const activeEl = renderMoveGroup(multiGroup, ports({ selectMove, chosenId: overdueSecond.id }));
  assert.ok(isValidElement(activeEl));
  assert.equal(activeEl.key, "deal:sample");
  view.show(activeEl);

  const card = view.get("[data-inbox-row]");
  assert.equal(card.dataset.inboxRow, overdueSecond.id);
  assert.equal(card.dataset.moveGroup, "deal:sample");
  assert.equal(card.dataset.groupCount, "2");
  assert.equal(view.get(".v2-tag.home-move-tag").dataset.tone, "danger");
  assert.equal(view.get(".home-move-record").textContent, "Example Practice");
  assert.equal(view.get(".home-group-count").textContent, "2 waiting");
  assert.equal(view.host.querySelector("fieldset.home-quick-actions"), null);
  const button = view.get<HTMLButtonElement>("button.home-move-row");
  assert.equal(button.getAttribute("aria-pressed"), "true");
  clickWithDetail(button, 1);
  assert.deepEqual(selectMove.mock.calls[0]?.arguments, [overdueSecond, button, false]);

  view.show(renderMoveGroup(multiGroup, ports({ selectMove, chosenId: "unrelated" })));
  assert.equal(view.get("[data-inbox-row]").dataset.inboxRow, baseItem.item_id);
  assert.equal(view.get("button.home-move-row").getAttribute("aria-pressed"), "false");
  const primaryButton = view.get<HTMLButtonElement>("button.home-move-row");
  clickWithDetail(primaryButton, 0);
  assert.deepEqual(selectMove.mock.calls[1]?.arguments, [itemMove, primaryButton, true]);
});

test("renderDocWorkRow formats weekly audience labels vs Doc work and preserves group metadata", (t) => {
  const view = mount(t);
  const selectDeskRow = t.mock.fn();
  const clientRow: Extract<DeskRow, { kind: "doc_work" }> = {
    id: "doc_work:client",
    kind: "doc_work",
    work: weeklyClientDocWork,
    rank: sampleRank,
  };
  const vendorRow: Extract<DeskRow, { kind: "doc_work" }> = {
    id: "doc_work:vendor",
    kind: "doc_work",
    work: weeklyVendorDocWork,
    rank: sampleRank,
  };
  const fallbackRow: Extract<DeskRow, { kind: "doc_work" }> = {
    id: "doc_work:fallback",
    kind: "doc_work",
    work: undefined,
    rank: sampleRank,
  };

  view.show(renderDocWorkRow(clientRow, undefined, undefined, ports({ selectDeskRow, chosenId: clientRow.id })));
  assert.equal(view.get("[data-inbox-row]").dataset.inboxRow, clientRow.id);
  assert.equal(view.get(".home-move-tag").textContent, "Client");
  assert.equal(view.get(".v2-row-title").textContent, weeklyClientDocWork.title);
  assert.equal(view.get(".home-rank-reason").textContent, sampleRank.rank_reason);
  assert.equal(view.get("button.home-move-row").getAttribute("aria-pressed"), "true");
  assert.ok(view.host.querySelector(".home-move-chevron"));

  view.show(renderDocWorkRow(vendorRow, undefined, undefined, ports({ selectDeskRow, openingLocked: true })));
  assert.equal(view.get(".home-move-tag").textContent, "Vendor · Attorney");
  assert.equal(view.get("button.home-move-row").getAttribute("aria-disabled"), "true");

  const group: DeskRowGroup<DeskRow> = {
    key: "deal:doc-group",
    kind: "deal",
    label: "Example Practice",
    group: "Today",
    primary: fallbackRow,
    rows: [fallbackRow, clientRow],
  };
  const groupedEl = renderDocWorkRow(fallbackRow, group, clientRow, ports({ selectDeskRow, chosenId: clientRow.id }));
  assert.ok(isValidElement(groupedEl));
  assert.equal(groupedEl.key, group.key);
  view.show(groupedEl);

  const card = view.get("[data-inbox-row]");
  assert.equal(card.dataset.inboxRow, clientRow.id);
  assert.equal(card.dataset.moveGroup, group.key);
  assert.equal(card.dataset.groupCount, "2");
  assert.equal(view.get(".home-move-tag").textContent, "Doc work");
  assert.equal(view.get(".home-move-record").textContent, "Example Practice");
  assert.equal(view.get(".home-group-count").textContent, "2 waiting");
  assert.equal(view.get(".v2-row-title").textContent, sampleRank.record.label);
  const button = view.get<HTMLButtonElement>("button.home-move-row");
  clickWithDetail(button, 1);
  assert.deepEqual(selectDeskRow.mock.calls[0]?.arguments, [clientRow, button, false]);
});

test("renderRankedRow routes doc_work, single moves, and multi-row groups with active desk row targeting", (t) => {
  const view = mount(t);
  const selectMove = t.mock.fn();
  const selectDeskRow = t.mock.fn();
  const moveDeskRow: Extract<DeskRow, { kind: "move" }> = {
    id: itemMove.id,
    kind: "move",
    move: itemMove,
    rank: sampleRank,
  };
  const docDeskRow: Extract<DeskRow, { kind: "doc_work" }> = {
    id: "doc_work:sibling",
    kind: "doc_work",
    work: genericDocWork,
    rank: sampleRank,
  };
  const overdueDeskRow: Extract<DeskRow, { kind: "move" }> = {
    id: "date:overdue",
    kind: "move",
    move: { ...dateMove, id: "date:overdue", group: "Overdue" },
  };

  view.show(renderRankedRow(docDeskRow, ports({ selectDeskRow })));
  assert.equal(view.get(".home-move-tag").textContent, "Doc work");

  const singleGroup: DeskRowGroup<DeskRow> = {
    key: "single:ranked",
    kind: "single",
    label: null,
    group: "Today",
    primary: moveDeskRow,
    rows: [moveDeskRow],
  };
  view.show(renderRankedRow(moveDeskRow, ports({ selectMove, selectDeskRow }), singleGroup));
  assert.equal(view.get("[data-inbox-row]").dataset.moveGroup, undefined);
  assert.equal(view.get(".home-rank-reason").textContent, sampleRank.rank_reason);
  const singleButton = view.get<HTMLButtonElement>("button.home-move-row");
  clickWithDetail(singleButton, 1);
  assert.deepEqual(selectMove.mock.calls[0]?.arguments, [itemMove, singleButton, false]);

  const multiGroup: DeskRowGroup<DeskRow> = {
    key: "deal:ranked-multi",
    kind: "deal",
    label: "Example Practice",
    group: "Today",
    primary: moveDeskRow,
    rows: [moveDeskRow, docDeskRow, overdueDeskRow],
  };
  view.show(renderRankedRow(moveDeskRow, ports({ selectMove, selectDeskRow, chosenId: docDeskRow.id }), multiGroup));
  const card = view.get("[data-inbox-row]");
  assert.equal(card.dataset.inboxRow, docDeskRow.id);
  assert.equal(card.dataset.moveGroup, multiGroup.key);
  assert.equal(card.dataset.groupCount, "3");
  assert.equal(view.get(".v2-tag.home-move-tag").dataset.tone, "danger");
  const multiButton = view.get<HTMLButtonElement>("button.home-move-row");
  assert.equal(multiButton.getAttribute("aria-pressed"), "true");
  clickWithDetail(multiButton, 0);
  assert.deepEqual(selectDeskRow.mock.calls[0]?.arguments, [docDeskRow, multiButton, true]);
  assert.equal(selectMove.mock.callCount(), 1);
});
