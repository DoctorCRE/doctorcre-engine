import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { homeReminder } from "../../../test/fixtures/home-reminder.ts";
import type { DashboardSnapshot, InboxItem, InboxSnapshot, LinkedReview, ReviewRequest, Snapshot } from "./inbox.tsx";

const uiSource = new URL("../", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code;
    return { format: "module", source, shortCircuit: true };
  },
});
const { createHomeReviewReconcile, nextMove } = await import("./home-review-reconcile.ts");
const { queryKey } = await import("./home-inbox-helpers.ts");
const { parseEngineDashboardCard } = await import("./inbox.tsx");
const { decisionQueue, queueMoves } = await import("./move-queue.ts");
const { cardKey, dashboardCards } = await import("./sections.tsx");
const dom = new JSDOM();
test.after(() => {
  dom.window.close();
  hook.deregister();
});

const today = "2026-11-10";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const card = (fields: Record<string, unknown>) => parseEngineDashboardCard({ ...homeReminder, ...fields }, {});
const step = (n: number, fields: Record<string, unknown> = {}) =>
  card({
    item_id: `next_action:${uuid(n)}`,
    card_id: `next_action:${uuid(n)}`,
    source_id: uuid(n),
    action_id: uuid(n),
    merged_source_ids: [uuid(n)],
    due_on: today,
    ...fields,
  });
const review = (n: number, proposals: readonly number[], fields: Record<string, unknown> = {}) =>
  card({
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
    suggestions: proposals.map((id) => ({ id: uuid(id), kind: "possible_new_deal" })),
    tile: "inbox",
    ...fields,
  });
const draftId = uuid(90);
const draft = (proposals: readonly number[] = [], fields: Record<string, unknown> = {}) =>
  review(90, proposals, {
    item_id: `reply_draft:${draftId}`,
    source_id: draftId,
    kind_label: "Reply draft",
    reply_draft_id: draftId,
    reply_draft_status: "pending",
    ...fields,
  });
const dashboard = (...items: InboxItem[]): DashboardSnapshot => ({
  grouped: true,
  engine_marks: true,
  items,
  quiet_follow_ups: [],
  warm_replies: [],
  meeting_preps: [],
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
const request = (verb: ReviewRequest["verb"], args: Record<string, unknown> = {}): ReviewRequest => ({
  verb,
  args: { idempotency_key: uuid(99), ...args },
});
const decide = (id: number, args: Record<string, unknown> = {}) =>
  request("decide-engine-home-proposal", { id: uuid(id), ...args });
const edit = request("edit-email-draft");
const schedule = request("submit-email-draft", { scheduled_for: "2026-11-11T15:00:00Z" });

type Ports = Parameters<typeof createHomeReviewReconcile>[0];
type Fresh = Awaited<ReturnType<Ports["query"]["refetch"]>>;

function harness(data?: InboxSnapshot, overrides: Partial<Ports> = {}) {
  const cache = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  cache.setQueryData(queryKey, data, { updatedAt: 100 });
  const state: { reviewing: InboxItem | null; moveId: string | null; draftId: string | null; sheetOpen: boolean } = {
    reviewing: null,
    moveId: null,
    draftId: overrides.openedDraftId ?? null,
    sheetOpen: true,
  };
  const focusSurvivingReview: Ports["focusSurvivingReview"] = { current: null };
  const opener = dom.window.document.createElement("button");
  const sheetOpener: Ports["sheetOpener"] = { current: opener };
  const focus: (string[] | "list")[] = [];
  const notices: [string, boolean][] = [];
  const links: string[] = [];
  const effects: string[] = [];
  let linked: LinkedReview = { state: "done", reason: null };
  let fresh: Fresh = { data, isError: false };
  const actions = createHomeReviewReconcile({
    home: true,
    redesigned: true,
    phone: false,
    filter: "all",
    partner: "Partner",
    meetingDay: today,
    visit: undefined,
    dates: [],
    meetingOutcomes: [],
    chosenMove: undefined,
    queue: [],
    lastGroup: { current: null },
    openedDraftId: null,
    query: {
      data,
      dataUpdatedAt: 100,
      async refetch() {
        effects.push("refetch");
        return fresh;
      },
    },
    cache,
    linkedReview: {
      async read(id) {
        links.push(id);
        return linked;
      },
    },
    focusSurvivingReview,
    sheetOpener,
    setSheetOpen: (open) => {
      state.sheetOpen = open;
    },
    setMoveId: (id) => {
      state.moveId = id;
      effects.push("select");
    },
    setOpenedDraftId: (id) => {
      state.draftId = id;
    },
    setReviewing: (value) => {
      state.reviewing = typeof value === "function" ? value(state.reviewing) : value;
    },
    focusRow: (target) => focus.push(target),
    showNotice: (message, alert) => notices.push([message, alert]),
    ...overrides,
  });
  return {
    actions,
    cache,
    cached: () => cache.getQueryData<InboxSnapshot>(queryKey),
    state,
    focusSurvivingReview,
    sheetOpener,
    opener,
    focus,
    notices,
    effects,
    links,
    fresh: (value: Fresh) => {
      fresh = value;
    },
    linked: (value: LinkedReview) => {
      linked = value;
    },
  };
}

const moves = (...items: InboxItem[]) => queueMoves(dashboardCards(items, today), [], [], [], today, "Partner");

test("a grouped save snapshot skips readback and a grouped cache otherwise refetches", async () => {
  const original = dashboard(step(1));
  const changed = dashboard(step(2));
  const h = harness(original);
  await h.actions.updateAfterSave(changed, changed.items);
  assert.deepEqual(h.cached(), original);
  assert.deepEqual(h.effects, []);
  await h.actions.updateAfterSave();
  assert.deepEqual(h.effects, ["refetch"]);
  assert.deepEqual(h.cached(), original);
});

test("an Inbox save replaces a supplied snapshot or patches matching rows without making the cache fresher", async () => {
  const first = step(1);
  const second = step(2);
  const changed = { ...first, title: "Updated sample step" };
  const h = harness(flat(first, second));
  const state = h.cache.getQueryState(queryKey);
  await h.actions.updateAfterSave();
  assert.equal(h.cache.getQueryState(queryKey), state);
  await h.actions.updateAfterSave(null, [changed, step(3)]);
  assert.deepEqual(h.cached(), flat(changed, second));
  assert.equal(h.cache.getQueryState(queryKey)?.dataUpdatedAt, 100);
  await h.actions.updateAfterSave(flat(second), [changed]);
  assert.deepEqual(h.cached(), flat(second));
  assert.equal(h.cache.getQueryState(queryKey)?.dataUpdatedAt, 100);
  assert.deepEqual(h.effects, []);
  const empty = harness();
  await empty.actions.updateAfterSave(null, [changed]);
  assert.equal(empty.cached(), undefined);
});

test("moving on from standalone Inbox clears the review", () => {
  const item = step(1);
  const h = harness(flat(item), { home: false, redesigned: false });
  h.state.reviewing = item;
  assert.equal(h.actions.moveOn(item), null);
  assert.equal(h.state.reviewing, null);
  assert.deepEqual(h.effects, []);
});

test("legacy Home keeps the saved card or follows the previous tile queue before using the first live card", () => {
  const before = step(1);
  const saved = step(2);
  const after = step(3);
  const first = step(4);
  const queue = [before, saved, after];
  for (const [live, expected, kept] of [
    [[first, saved], saved, saved],
    [[first, before, after], after, null],
    [[first, before, review(6, [6])], before, null],
    [[first], first, null],
    [[], null, null],
  ] as const) {
    const h = harness(flat(...live), { redesigned: false, queue });
    assert.deepEqual(h.actions.moveOn(saved), kept);
    assert.deepEqual(h.state.reviewing, expected);
    assert.deepEqual(h.effects, []);
  }
});

test("Desk keeps the chosen survivor by overlapping objective ahead of an earlier card-key match", () => {
  const saved = review(1, [10]);
  const sameCard = review(1, [11]);
  const overlap = review(2, [10]);
  const waiting = { ...review(3, [10], { section: "held" }), dashboard_tile: "inbox" } satisfies InboxItem;
  const wrongTile = { ...review(4, [10]), dashboard_tile: "reminders" } satisfies InboxItem;
  const live = dashboard(waiting, wrongTile, sameCard, overlap);
  const chosenMove = moves(overlap)[0];
  const h = harness(live, { chosenMove });
  assert.deepEqual(h.actions.moveOn(saved), overlap);
  assert.equal(h.state.moveId, cardKey(overlap));
  assert.equal(h.focusSurvivingReview.current, cardKey(overlap));
  assert.deepEqual(h.focus, []);
  const fallback = harness(live, { chosenMove: moves(waiting)[0] });
  assert.deepEqual(fallback.actions.moveOn(saved), sameCard);
});

test("a retired review steps forward in the old group, then backward, and ignores in-motion siblings", () => {
  const saved = step(1);
  const before = step(2);
  const after = step(3);
  const later = step(4);
  const working = step(5, { section: "working" });
  const waiting = { ...step(6), dashboard_tile: "waiting" } satisfies InboxItem;
  const unrelated = step(7, { deal_id: uuid(20), days_late: 10 });
  const chosenMove = moves(saved)[0];
  const lastGroup = {
    current: {
      key: `deal:${homeReminder.deal_id}`,
      ids: [cardKey(before), cardKey(saved), cardKey(working), cardKey(waiting), cardKey(after), cardKey(later)],
    },
  };
  const h = harness(undefined, { chosenMove, lastGroup });
  const live = dashboard(saved, later, waiting, working, before, after, unrelated);
  assert.equal(h.actions.advanceAfterReview(saved, live, true), null);
  assert.equal(h.state.moveId, cardKey(after));
  assert.equal(h.focusSurvivingReview.current, null);
  assert.deepEqual(h.focus, [[after.item_id]]);
  h.actions.advanceAfterReview(saved, dashboard(working, waiting, before, unrelated), true);
  assert.equal(h.state.moveId, cardKey(before));
  const noHistory = harness(undefined, { chosenMove, lastGroup: { current: { ...lastGroup.current, key: "other" } } });
  noHistory.actions.advanceAfterReview(saved, live, true);
  assert.equal(noHistory.state.moveId, cardKey(later));
  h.actions.advanceAfterReview(saved, dashboard(working, waiting, unrelated), true);
  assert.equal(h.state.moveId, cardKey(unrelated));
  assert.equal(h.actions.nextSiblingMove(undefined, moves(before)), undefined);
  assert.equal(h.actions.nextSiblingMove(moves(review(8, [8]))[0], moves(before)), undefined);
});

test("Desk removes cleared notes and respects the active filter, including leads", () => {
  const cleared = step(1);
  const task = step(2);
  const email = review(3, [30]);
  const snapshot: DashboardSnapshot = {
    ...dashboard(cleared, task, email),
    doc_notes: {
      cleared: [{ kind: "step", item_id: cleared.item_id, base_version: cleared.base_version }],
      directions: [],
    },
  };
  const work = decisionQueue(dashboardCards(snapshot.items, today), undefined);
  for (const [filter, ids] of [
    ["all", [cardKey(task), cardKey(email), "weekly-opportunities:2026-11-09"]],
    ["email", [cardKey(email)]],
    ["tasks", [cardKey(task), "weekly-opportunities:2026-11-09"]],
    ["leads", []],
  ] as const) {
    const h = harness(snapshot, { filter });
    assert.deepEqual(
      h.actions.movesFrom(snapshot, work, work.tiles).map(({ id }) => id),
      ids,
    );
  }
});

test("Tuesday projects the vendor queue across filters and selects its first row", () => {
  const routine = step(1);
  const vendor = { ...step(2, { deal_id: null }), taskCategory: "Vendor Hunt" } satisfies InboxItem;
  const overdue = step(3, { days_late: 3 });
  const snapshot = dashboard(routine, vendor, overdue);
  const visit: NonNullable<Ports["visit"]> = {
    depth: 1,
    read: {
      active: true,
      day: today,
      now: `${today}T15:00:00Z`,
      disposition: null,
      progress: { meetings: 0, intros: 0, follow_ups: 0 },
      meetings: { items: [], next: null },
      intros: { items: [], next: null },
      quiet_excluded: [],
      directions: [],
      notifications: { meetings: [], intros: [] },
    },
  };
  const h = harness(snapshot, { filter: "leads", visit });
  const work = decisionQueue(dashboardCards(snapshot.items, today), undefined);
  assert.deepEqual(
    h.actions.movesFrom(snapshot, work, work.tiles).map(({ id }) => id),
    [cardKey(vendor)],
  );
  const live = [...moves(routine), ...moves(overdue)];
  assert.equal(nextMove(live, true, today)?.id, cardKey(routine));
  assert.equal(nextMove(live, false, today)?.id, cardKey(overdue));
});

test("phone advancement keeps the sheet open until the queue is empty and returns focus to the list", () => {
  const h = harness(undefined, { phone: true });
  const item = step(1);
  h.actions.selectAfterSave(moves(item)[0]);
  assert.equal(h.state.moveId, cardKey(item));
  assert.equal(h.state.reviewing, item);
  assert.equal(h.state.sheetOpen, true);
  assert.equal(h.sheetOpener.current, h.opener);
  assert.deepEqual(h.focus, []);
  h.actions.selectAfterSave(undefined);
  assert.equal(h.state.moveId, null);
  assert.equal(h.state.reviewing, null);
  assert.equal(h.state.sheetOpen, false);
  assert.equal(h.sheetOpener.current, null);
  assert.deepEqual(h.focus, ["list"]);
});

test("a non-card desktop selection clears the review and focuses the move row", () => {
  const item = step(1);
  const snapshot = dashboard(item);
  const h = harness(snapshot);
  const work = decisionQueue(dashboardCards(snapshot.items, today), undefined);
  const weekly = h.actions.movesFrom(snapshot, work, work.tiles).find(({ kind }) => kind === "weekly_review");
  assert.ok(weekly);
  h.state.reviewing = item;
  h.actions.selectAfterSave(weekly);
  assert.equal(h.state.reviewing, null);
  assert.equal(h.state.moveId, weekly.id);
  assert.equal(h.state.sheetOpen, true);
  assert.deepEqual(h.focus, [[weekly.id]]);
});

test("retirement cancels a pending read before removing matching members at the saved base version", async () => {
  const saved = draft([11]);
  const newer = draft([11], { base_version: "2:0:inbox" });
  const unrelated = review(12, [11]);
  const h = harness(dashboard(saved, newer, unrelated));
  let signal: AbortSignal | undefined;
  const pending = h.cache.fetchQuery({
    queryKey,
    queryFn: (context) => {
      signal = context.signal;
      return new Promise<InboxSnapshot>(() => {});
    },
  });
  const result = await h.actions.retireReviewMembers(saved, draftId, new Set([uuid(11)]));
  assert.deepEqual(await pending, dashboard(saved, newer, unrelated));
  assert.equal(signal?.aborted, true);
  assert.deepEqual(result?.items, [newer, unrelated]);
  assert.deepEqual(h.cached()?.items, [newer, unrelated]);
  assert.equal(await harness().actions.retireReviewMembers(saved, draftId, new Set()), undefined);
});

test("an unresolved review refreshes and clones the still-open card except for draft edits", async () => {
  const item = review(1, [10]);
  const h = harness(dashboard(item), { openedDraftId: draftId });
  h.state.reviewing = item;
  assert.equal(await h.actions.reconcileReview(item, request("retry-engine-home-draft")), item);
  assert.deepEqual(h.state.reviewing, item);
  assert.notEqual(h.state.reviewing, item);
  assert.equal(h.state.draftId, null);
  const editing = harness(dashboard(item));
  editing.state.reviewing = item;
  assert.equal(await editing.actions.reconcileReview(item, edit), item);
  assert.equal(editing.state.reviewing, item);
  const missing = harness(dashboard(review(2, [20])));
  missing.state.reviewing = item;
  assert.equal(await missing.actions.reconcileReview(item, edit), null);
  assert.equal(missing.state.reviewing, item);
});

test("a successful refresh returns incomplete dashboard data with a notice and discards errored readback", async () => {
  const complete = dashboard(step(1));
  const h = harness(complete);
  assert.equal(await h.actions.refreshSavedReview(), complete);
  assert.deepEqual(h.notices, []);
  const incomplete = { ...complete, incomplete: ["inbox"] };
  h.fresh({ data: incomplete, isError: false });
  assert.equal(await h.actions.refreshSavedReview(), incomplete);
  h.fresh({ data: complete, isError: true });
  assert.equal(await h.actions.refreshSavedReview(), undefined);
  h.fresh({ data: undefined, isError: false });
  assert.equal(await h.actions.refreshSavedReview(), undefined);
  assert.deepEqual(
    h.notices,
    Array.from({ length: 3 }, () => ["Saved. Refresh unavailable.", true]),
  );
  assert.equal(await h.actions.reconcileReview(step(1), edit), null);
});

test("editing the opened draft refreshes its exact listed or held copy and preserves the link", async () => {
  const old = draft();
  const revised = draft([], { source_version: "2" });
  const h = harness(dashboard(revised), { openedDraftId: draftId });
  assert.deepEqual(await h.actions.refreshDraft(draftId), { item: revised, heldId: null });
  assert.equal(await h.actions.reconcileReview(old, edit), revised);
  assert.equal(h.state.reviewing, revised);
  assert.equal(h.state.draftId, draftId);
  assert.deepEqual(h.links, []);

  h.fresh({ data: dashboard(), isError: false });
  h.linked({ state: "active", item: revised });
  assert.deepEqual(await h.actions.refreshDraft(draftId), { item: revised, heldId: draftId });
  assert.equal(await h.actions.reconcileReview(old, edit), revised);
  h.linked({ state: "done", reason: null });
  await assert.rejects(h.actions.refreshDraft(draftId), { message: "Draft unavailable" });
  assert.deepEqual(
    h.links,
    Array.from({ length: 3 }, () => `reply_draft:${draftId}`),
  );
  assert.deepEqual(h.notices, []);
});

test("scheduling selects the waiting card when readback lists it, otherwise retires and advances", async () => {
  const saved = draft();
  const next = step(1);
  const waiting = draft([], { section: "working", reply_draft_status: "approved" });
  const h = harness(dashboard(saved, next));
  h.fresh({ data: dashboard(next, waiting), isError: false });
  assert.equal(await h.actions.reconcileReview(saved, schedule), waiting);
  assert.equal(h.state.moveId, cardKey(waiting));
  assert.equal(h.state.reviewing, waiting);
  assert.deepEqual(h.cached()?.items, [saved, next]);
  assert.deepEqual(h.focus, []);
  const fallback = harness(dashboard(saved, next));
  fallback.fresh({ data: dashboard(next), isError: false });
  assert.equal(await fallback.actions.reconcileReview(saved, schedule), null);
  assert.deepEqual(fallback.cached()?.items, [next]);
  assert.equal(fallback.state.moveId, cardKey(next));
  assert.deepEqual(fallback.effects, ["refetch", "select"]);
});

test("finishing a review locally advances before refetch, even if the refresh fails", async () => {
  const saved = review(1, [1]);
  const next = step(2);
  const h = harness(dashboard(saved, next));
  h.fresh({ data: dashboard(saved), isError: true });
  assert.equal(await h.actions.reconcileReview(saved, decide(1)), null);
  assert.deepEqual(h.cached()?.items, [next]);
  assert.equal(h.state.moveId, cardKey(next));
  assert.deepEqual(h.effects, ["select", "refetch"]);
  assert.deepEqual(h.notices, [["Saved. Refresh unavailable.", true]]);
});

test("a send without remaining decisions refetches before advancing past the finished draft", async () => {
  const saved = draft();
  const next = step(2);
  const h = harness(dashboard(saved, next));
  assert.equal(await h.actions.reconcileReview(saved, request("submit-email-draft")), null);
  assert.deepEqual(h.cached()?.items, [next]);
  assert.equal(h.state.moveId, cardKey(next));
  assert.deepEqual(h.effects, ["refetch", "select"]);
});

test("exact filing keeps the refreshed card alive and prefers fresh readback over the optimistic cache", async () => {
  const saved = review(1, [1]);
  const current = review(1, [2], { title: "Another sample filing decision" });
  const h = harness(dashboard(saved));
  h.fresh({ data: dashboard(current), isError: false });
  assert.deepEqual(await h.actions.reconcileReview(saved, decide(1, { activity_id: uuid(50) })), current);
  assert.deepEqual(h.cached()?.items, []);
  assert.deepEqual(h.state.reviewing, current);
  assert.deepEqual(h.effects, ["refetch", "select"]);
});

test("scheduling with a remaining proposal keeps it from the optimistic cache on refresh failure", async () => {
  const saved = draft([11]);
  const h = harness(dashboard(saved));
  h.fresh({ data: undefined, isError: true });
  const remainder = await h.actions.reconcileReview(saved, schedule);
  assert.equal(remainder?.item_id, `suggestion:${uuid(11)}`);
  assert.deepEqual(h.cached()?.items, [remainder]);
  assert.deepEqual(h.state.reviewing, remainder);
  assert.equal(h.focusSurvivingReview.current, cardKey(saved));
  assert.deepEqual(h.effects, ["refetch", "select"]);
  assert.deepEqual(h.focus, []);
});
