/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { homeReminder } from "../../../test/fixtures/home-reminder.ts";
import type { OlderSuggestion } from "./doc-work-client.ts";
import { createDraftEdits, type ReviewDraftStore } from "./draft-edits.ts";
import type { HomeCommandRunnerPorts, Pending } from "./home-command-runner.ts";
import type { Undo } from "./home-inbox-helpers.ts";
import type { Save } from "./home-move-focus-views.tsx";
import type { Cover, DashboardSnapshot, InboxItem, InboxSnapshot, ItemResult, TaskReceipt } from "./inbox.tsx";

const uiSource = new URL("../", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code;
    return { format: "module", source, shortCircuit: true };
  },
});

const { openStepRefusal } = await import("./engine-review.ts");
const { inboxRefusal, queryKey } = await import("./home-inbox-helpers.ts");
const { act, clearOlderSuggestions, confirmDrop, finishMotion, rowNeighbours, run } = await import(
  "./home-command-runner.ts"
);
const { command, coverCommand, dropCommand, parseEngineDashboardCard, taskCommand } = await import("./inbox.tsx");

const dom = new JSDOM("<!doctype html><body></body>", { url: "https://app.example.invalid/" });
let onlineState = true;
let reducedMotion = false;
Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true, writable: true });
Object.defineProperty(globalThis, "HTMLElement", { value: dom.window.HTMLElement, configurable: true, writable: true });
Object.defineProperty(globalThis, "navigator", {
  value: {
    get onLine() {
      return onlineState;
    },
  },
  configurable: true,
  writable: true,
});
Object.defineProperty(globalThis, "matchMedia", {
  value: (query: string) => ({ matches: query.includes("prefers-reduced-motion") && reducedMotion }),
  configurable: true,
  writable: true,
});

test.after(() => {
  hook.deregister();
  dom.window.close();
});

const baseItem = parseEngineDashboardCard(homeReminder, {});
const secondStepId = "33333333-3333-4333-8333-333333333333";
const secondItem = parseEngineDashboardCard(
  {
    ...homeReminder,
    card_id: `next_action:${secondStepId}`,
    item_id: `next_action:${secondStepId}`,
    source_id: secondStepId,
    action_id: secondStepId,
    title: "Send the lease rider",
  },
  {},
);
const draftId = "44444444-4444-4444-8444-444444444444";
const proposalA = "55555555-5555-4555-8555-555555555555";
const proposalB = "66666666-6666-4666-8666-666666666666";
const activityId = "77777777-7777-4777-8777-777777777777";

function makeProposalItem(suggestions: { id: string; what: string; kind: string }[], withDraft = false): InboxItem {
  return parseEngineDashboardCard(
    {
      ...homeReminder,
      card_id: withDraft ? `reply_draft:${draftId}` : `suggestion:${suggestions[0]?.id ?? proposalA}`,
      item_id: withDraft ? `reply_draft:${draftId}` : `suggestion:${suggestions[0]?.id ?? proposalA}`,
      source_type: "email_proposal",
      source_id: withDraft ? draftId : (suggestions[0]?.id ?? proposalA),
      source_version: "2",
      base_version: "2:0:inbox",
      kind_label: withDraft ? "Reply draft" : "Suggestion",
      deal_id: null,
      action_id: null,
      action_version: null,
      reply_draft_id: withDraft ? draftId : null,
      reply_draft_status: withDraft ? "pending" : null,
      suggestions: suggestions.map((entry) => ({
        ...entry,
        activity_id: activityId,
        activity_kind: "email",
        routing_revision: "rev-1",
      })),
      tile: "inbox",
    },
    { home_proposal_drop: true },
  );
}

function makeMemoryDrafts() {
  const values = new Map<string, string>();
  const store: ReviewDraftStore = {
    deviceTextDraft(kind, ...scope) {
      const key = `${kind}:${scope.join(":")}`;
      return {
        read: () => values.get(key) ?? "",
        write: (text) => {
          values.set(key, text);
        },
      };
    },
    clearDeviceTextDrafts(kind, ...scope) {
      const prefix = `${kind}:${scope.join(":")}`;
      for (const key of [...values.keys()]) if (key.startsWith(prefix)) values.delete(key);
    },
  };
  return { drafts: createDraftEdits(store), values };
}

function makeDashboard(items: InboxItem[]): DashboardSnapshot {
  return {
    grouped: true,
    engine_marks: true,
    items,
    quiet_follow_ups: [],
    warm_replies: [],
    meeting_preps: [],
  };
}

function buildRowsHost(ids: { id: string; visible?: boolean; inClosedDetails?: boolean; inert?: boolean }[]) {
  const root = dom.window.document.createElement("section");
  for (const spec of ids) {
    const row = dom.window.document.createElement("div");
    row.dataset.inboxRow = spec.id;
    Object.defineProperty(row, "getClientRects", {
      value: () => (spec.visible === false ? [] : [{ width: 100, height: 40 }]),
    });
    if (spec.inert) row.setAttribute("inert", "");
    if (spec.inClosedDetails) {
      const details = dom.window.document.createElement("details");
      details.append(row);
      root.append(details);
    } else {
      root.append(row);
    }
  }
  return root;
}

type TestHarness = {
  ports: HomeCommandRunnerPorts;
  cache: QueryClient;
  draftValues: Map<string, string>;
  calls: {
    beginSave: Save[];
    endSave: Save[];
    notices: { text: string; alert: boolean }[];
    confirmSaves: { text: string; entry?: Undo }[];
    pending: (Pending | null)[];
    undoUpdates: Undo[][];
    failures: ItemResult[][];
    focusRows: (string[] | "list" | undefined)[];
    moveOn: InboxItem[];
    advanceMove: { saved: InboxItem; snapshot: InboxSnapshot | undefined; retire?: boolean }[];
    advanceAfterReview: { item: InboxItem; snapshot: InboxSnapshot | undefined; finished: boolean }[];
    refetchQuery: ({ throwOnError?: boolean } | undefined)[];
    refetchRanking: ({ throwOnError?: boolean } | undefined)[];
    refreshSavedReview: number;
    updateAfterSave: { snapshot?: InboxSnapshot | null | undefined; updates?: readonly InboxItem[] | undefined }[];
    clientRun: { request: Pending["request"]; readback: Parameters<HomeCommandRunnerPorts["client"]["run"]>[1] }[];
    dismissed: OlderSuggestion[];
    reviewRevision: number;
  };
};

function createHarness(overrides: Partial<HomeCommandRunnerPorts> = {}): TestHarness {
  const cache = new QueryClient();
  const { drafts, values: draftValues } = makeMemoryDrafts();
  let currentUndo: Undo[] = overrides.undo ? [...overrides.undo] : [];
  let reviewRevision = 0;
  const calls: TestHarness["calls"] = {
    beginSave: [],
    endSave: [],
    notices: [],
    confirmSaves: [],
    pending: [],
    undoUpdates: [],
    failures: [],
    focusRows: [],
    moveOn: [],
    advanceMove: [],
    advanceAfterReview: [],
    refetchQuery: [],
    refetchRanking: [],
    refreshSavedReview: 0,
    updateAfterSave: [],
    clientRun: [],
    dismissed: [],
    reviewRevision: 0,
  };
  const ports: HomeCommandRunnerPorts = {
    root: { current: null },
    cache,
    mounted: { current: true },
    inFlight: { current: new Map() },
    drafts,
    chosenItem: null,
    redesigned: true,
    home: true,
    client: {
      run: async (request, readback) => {
        calls.clientRun.push({ request, readback });
        return [];
      },
      dismissSuggestion: async (suggestion) => {
        calls.dismissed.push(suggestion);
      },
    },
    reviewing: null,
    undo: currentUndo,
    undoNotice: { current: "" },
    meetingDay: "2026-11-05",
    pending: null,
    older: [],
    readOnly: false,
    online: true,
    beginSave: async (save) => {
      calls.beginSave.push(save);
    },
    endSave: (save) => {
      calls.endSave.push(save);
    },
    showNotice: (text, alert = false) => {
      calls.notices.push({ text, alert });
    },
    confirmSave: (text, entry) => {
      calls.confirmSaves.push(entry ? { text, entry } : { text });
    },
    setPending: (value) => {
      calls.pending.push(value);
    },
    setUndo: (value) => {
      currentUndo = typeof value === "function" ? value(currentUndo) : value;
      calls.undoUpdates.push(currentUndo);
    },
    setFailures: (value) => {
      calls.failures.push(value);
    },
    setReviewRevision: (update) => {
      reviewRevision = update(reviewRevision);
      calls.reviewRevision = reviewRevision;
    },
    focusRow: (preferred) => {
      calls.focusRows.push(preferred);
    },
    moveOn: (saved) => {
      calls.moveOn.push(saved);
      return null;
    },
    advanceMove: (saved, snapshot, _rows, retire) => {
      calls.advanceMove.push({ saved, snapshot, ...(retire !== undefined && { retire }) });
      return null;
    },
    advanceAfterReview: (item, snapshot, finished) => {
      calls.advanceAfterReview.push({ item, snapshot, finished });
      return null;
    },
    refreshSavedReview: async () => {
      calls.refreshSavedReview++;
      return undefined;
    },
    updateAfterSave: async (snapshot, updates) => {
      calls.updateAfterSave.push({ snapshot, updates });
    },
    refetchQuery: async (options) => {
      calls.refetchQuery.push(options);
      return { data: makeDashboard([]) };
    },
    refetchRanking: async (options) => {
      calls.refetchRanking.push(options);
      return { data: { older_suggestions: [] } };
    },
    ...overrides,
  };
  return { ports, cache, draftValues, calls };
}

test("rowNeighbours orders following visible rows, reversed preceding rows, then self and skips hidden rows", () => {
  const root = buildRowsHost([
    { id: "row-1" },
    { id: "row-hidden-rect", visible: false },
    { id: "row-2" },
    { id: "row-closed", inClosedDetails: true },
    { id: "row-3" },
    { id: "row-inert", inert: true },
    { id: "row-4" },
  ]);

  assert.deepEqual(rowNeighbours("row-2", root), ["row-3", "row-4", "row-1", "row-2"]);
  assert.deepEqual(rowNeighbours("row-1", root), ["row-2", "row-3", "row-4", "row-1"]);
  assert.deepEqual(rowNeighbours("row-4", root), ["row-3", "row-2", "row-1", "row-4"]);
  assert.deepEqual(rowNeighbours("missing", root), ["row-1", "row-2", "row-3", "row-4", "row-3", "row-2", "row-1"]);
  assert.deepEqual(rowNeighbours("row-1", null), []);
});

test("finishMotion appends check icon, animates path and row collapse, and honors group and reduced-motion guards", async () => {
  reducedMotion = false;
  const host = dom.window.document.createElement("section");
  const row = dom.window.document.createElement("div");
  row.dataset.inboxRow = baseItem.item_id;
  const button = dom.window.document.createElement("button");
  button.setAttribute("aria-pressed", "true");
  row.append(button);
  const focusHost = dom.window.document.createElement("div");
  focusHost.className = "home-focus-host";
  const primary = dom.window.document.createElement("button");
  primary.setAttribute("data-pane-primary", "");
  focusHost.append(primary);
  host.append(row, focusHost);

  const animated: { target: string; frames: unknown; options: unknown }[] = [];
  Object.defineProperty(row, "offsetHeight", { value: 64, configurable: true });
  Object.defineProperty(row, "animate", {
    configurable: true,
    value(frames: unknown, options: unknown) {
      animated.push({ target: "row", frames, options });
      return { finished: Promise.resolve() };
    },
  });
  const origProto = dom.window.SVGElement.prototype;
  const hadAnimate = "animate" in origProto;
  Object.defineProperty(origProto, "animate", {
    configurable: true,
    value(frames: unknown, options: unknown) {
      animated.push({ target: "path", frames, options });
      return { finished: Promise.resolve() };
    },
  });
  try {
    await finishMotion(baseItem.item_id, host);
    assert.equal(primary.dataset.done, "");
    assert.ok(primary.querySelector("svg.home-done-check"));
    assert.deepEqual(
      animated.map((entry) => entry.target),
      ["path", "row"],
    );

    animated.length = 0;
    primary.innerHTML = "";
    delete primary.dataset.done;
    row.dataset.groupCount = "3";
    await finishMotion(baseItem.item_id, host);
    assert.deepEqual(
      animated.map((entry) => entry.target),
      ["path"],
    );

    animated.length = 0;
    primary.innerHTML = "";
    delete primary.dataset.done;
    reducedMotion = true;
    await finishMotion(baseItem.item_id, host);
    assert.equal(primary.querySelector("svg.home-done-check"), null);
    assert.equal(animated.length, 0);

    reducedMotion = false;
    delete row.dataset.groupCount;
    Object.defineProperty(row, "animate", {
      configurable: true,
      value() {
        return { finished: Promise.reject(new DOMException("aborted", "AbortError")) };
      },
    });
    await assert.doesNotReject(() => finishMotion(baseItem.item_id, host));
  } finally {
    reducedMotion = false;
    if (!hadAnimate) Reflect.deleteProperty(origProto, "animate");
  }
});

test("act enforces pending and empty guards, routes complete/reopen vs ordinary commands, and reports validation errors", async () => {
  onlineState = true;
  const pendingHarness = createHarness({
    pending: { request: command("done", [baseItem]), before: [baseItem] },
  });
  act(pendingHarness.ports, "done", [baseItem]);
  assert.deepEqual(pendingHarness.calls.notices, [
    { text: "Resolve or dismiss the previous request before starting another.", alert: false },
  ]);
  assert.equal(pendingHarness.calls.clientRun.length, 0);

  const emptyHarness = createHarness();
  act(emptyHarness.ports, "done", []);
  assert.equal(emptyHarness.calls.notices.length, 0);
  assert.equal(emptyHarness.calls.clientRun.length, 0);

  const completeHarness = createHarness({
    client: {
      dismissSuggestion: async () => {},
      run: async (request) => {
        completeHarness.calls.clientRun.push({ request, readback: undefined });
        return [{ item_id: baseItem.item_id, ok: true, item: { ...baseItem, source_state: "done" } }];
      },
    },
  });
  act(completeHarness.ports, "complete", [baseItem]);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(completeHarness.calls.clientRun[0]?.request.action, "complete");

  const receipt: TaskReceipt = { engine: true, action_id: homeReminder.action_id, version: 2, status: "done" };
  const reopenHarness = createHarness({
    client: {
      dismissSuggestion: async () => {},
      run: async (request) => {
        reopenHarness.calls.clientRun.push({ request, readback: undefined });
        return [{ item_id: baseItem.item_id, ok: true, item: baseItem }];
      },
    },
  });
  act(reopenHarness.ports, "reopen", [baseItem], undefined, true, receipt);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(reopenHarness.calls.clientRun[0]?.request.action, "reopen");
  assert.equal(reopenHarness.calls.pending[0]?.undoing, true);

  const snoozeHarness = createHarness({
    client: {
      dismissSuggestion: async () => {},
      run: async (request) => {
        snoozeHarness.calls.clientRun.push({ request, readback: undefined });
        return [{ item_id: baseItem.item_id, ok: true, item: baseItem }];
      },
    },
  });
  const futureUntil = "2099-01-02T14:00:00Z";
  act(snoozeHarness.ports, "snooze", [baseItem], futureUntil);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(snoozeHarness.calls.clientRun[0]?.request.action, "snooze");

  const badHarness = createHarness();
  act(badHarness.ports, "snooze", [baseItem], "2000-01-01T00:00:00Z");
  assert.equal(badHarness.calls.notices.length, 1);
  assert.equal(badHarness.calls.notices[0]?.alert, true);
  assert.equal(badHarness.calls.clientRun.length, 0);
});

test("run honors inFlight guard and offline refusal without calling beginSave or client.run", async () => {
  const inFlightHarness = createHarness({ inFlight: { current: new Map([["card", 1]]) } });
  await run({ request: command("done", [baseItem]), before: [baseItem] }, inFlightHarness.ports);
  assert.equal(inFlightHarness.calls.pending.length, 0);
  assert.equal(inFlightHarness.calls.beginSave.length, 0);
  assert.equal(inFlightHarness.calls.endSave.length, 0);

  onlineState = false;
  try {
    const offlineHarness = createHarness();
    const operation: Pending = { request: command("done", [baseItem]), before: [baseItem] };
    await run(operation, offlineHarness.ports);
    assert.deepEqual(offlineHarness.calls.pending, [operation]);
    assert.deepEqual(offlineHarness.calls.notices, [
      { text: "Offline. No change was sent. Reconnect and retry the same request.", alert: true },
    ]);
    assert.equal(offlineHarness.calls.beginSave.length, 0);
    assert.equal(offlineHarness.calls.endSave.length, 0);
    assert.equal(offlineHarness.calls.clientRun.length, 0);
  } finally {
    onlineState = true;
  }
});

test("run retires redesigned card, suggestion, and step drops via confirmDrop with readback and draft cleanup", async () => {
  onlineState = true;

  const cardItem = makeProposalItem([{ id: proposalA, what: "Send follow-up", kind: "next_step" }], true);
  const cardTarget = {
    kind: "card" as const,
    card_id: cardItem.card_id ?? cardItem.item_id,
    item_id: cardItem.item_id,
    base_version: cardItem.base_version,
    draft: { id: draftId, version: 2 },
    proposals: [{ id: proposalA, activity_id: activityId, routing_revision: "rev-1" }],
  };
  const cardHarness = createHarness({
    chosenItem: cardItem,
    client: {
      dismissSuggestion: async () => {},
      run: async (request, readback) => {
        cardHarness.calls.clientRun.push({ request, readback });
        return [{ item_id: cardItem.item_id, ok: true, item: null }];
      },
    },
  });
  const initialCardSnapshot = makeDashboard([cardItem, baseItem]);
  cardHarness.cache.setQueryData(queryKey, initialCardSnapshot);
  cardHarness.ports.drafts.engine.write(draftId, { subject: "Draft", body: "Text", baseVersion: "2" });
  cardHarness.ports.drafts.dropReason(cardItem.item_id)?.write("Not needed");

  await run({ request: dropCommand(cardItem, "", cardTarget), before: [cardItem] }, cardHarness.ports);
  const cardReadback = cardHarness.calls.clientRun[0]?.readback;
  assert.ok(cardReadback, "card retireDrop passes known snapshot readback");
  assert.equal(await cardReadback(), initialCardSnapshot);
  assert.equal((await cardReadback()).items.length, 2);
  assert.equal(cardHarness.ports.drafts.engine.read(draftId), undefined);
  assert.equal(cardHarness.ports.drafts.dropReason(cardItem.item_id)?.read(), "");
  assert.equal(cardHarness.cache.getQueryData<InboxSnapshot>(queryKey)?.items.length, 1);
  assert.equal(cardHarness.calls.advanceAfterReview.length, 1);
  assert.equal(cardHarness.calls.advanceAfterReview[0]?.finished, true);
  assert.deepEqual(cardHarness.calls.confirmSaves, [{ text: `Dropped: ${cardItem.title}.` }]);
  assert.equal(cardHarness.calls.refreshSavedReview, 1);
  assert.deepEqual(cardHarness.calls.endSave, ["card"]);

  const twoProposalItem = makeProposalItem([
    { id: proposalA, what: "First suggestion", kind: "next_step" },
    { id: proposalB, what: "Second suggestion", kind: "next_step" },
  ]);
  const suggHarness = createHarness({
    chosenItem: twoProposalItem,
    client: {
      dismissSuggestion: async () => {},
      run: async () => [{ item_id: twoProposalItem.item_id, ok: true, item: null }],
    },
  });
  suggHarness.cache.setQueryData(queryKey, makeDashboard([twoProposalItem]));
  await run(
    {
      request: dropCommand(twoProposalItem, "Duplicate", { kind: "suggestions", ids: [proposalA] }),
      before: [twoProposalItem],
    },
    suggHarness.ports,
  );
  assert.equal(suggHarness.calls.advanceAfterReview.length, 1);
  assert.equal(suggHarness.calls.advanceAfterReview[0]?.finished, false);
  assert.deepEqual(suggHarness.calls.confirmSaves, [{ text: "Suggestion dropped." }]);

  const stepHarness = createHarness({
    client: {
      dismissSuggestion: async () => {},
      run: async () => [{ item_id: baseItem.item_id, ok: true, item: null }],
    },
  });
  const newerVersion = { ...baseItem, base_version: "99:0:inbox" };
  stepHarness.cache.setQueryData(queryKey, makeDashboard([baseItem, secondItem]));
  await confirmDrop(baseItem, { kind: "step", id: homeReminder.action_id, version: 1 }, stepHarness.ports);
  assert.deepEqual(
    stepHarness.cache.getQueryData<InboxSnapshot>(queryKey)?.items.map((row) => row.item_id),
    [secondItem.item_id],
  );
  stepHarness.cache.setQueryData(queryKey, makeDashboard([newerVersion]));
  await confirmDrop(baseItem, { kind: "step", id: homeReminder.action_id, version: 1 }, stepHarness.ports);
  assert.equal(stepHarness.cache.getQueryData<InboxSnapshot>(queryKey)?.items.length, 1);
});

test("run supplies refetch readback for knowledgeReviewUrl items and throws when refetch has no data", async () => {
  onlineState = true;
  const knowledgeItem: InboxItem = { ...baseItem, knowledgeReviewUrl: "/knowledge?review=1" };
  const expected = makeDashboard([knowledgeItem]);
  const harness = createHarness({
    refetchQuery: async (options) => {
      harness.calls.refetchQuery.push(options);
      return { data: expected };
    },
    client: {
      dismissSuggestion: async () => {},
      run: async (request, readback) => {
        harness.calls.clientRun.push({ request, readback });
        return [{ item_id: knowledgeItem.item_id, ok: true, item: knowledgeItem }];
      },
    },
  });
  await run({ request: command("done", [knowledgeItem]), before: [knowledgeItem] }, harness.ports);
  const knowledgeReadback = harness.calls.clientRun[0]?.readback;
  assert.ok(knowledgeReadback);
  const snap = await knowledgeReadback();
  assert.equal(snap, expected);
  assert.deepEqual(snap.items, [knowledgeItem]);
  assert.deepEqual(harness.calls.refetchQuery, [{ throwOnError: true }]);

  const missingDataHarness = createHarness({
    refetchQuery: async () => ({ data: undefined }),
    client: {
      dismissSuggestion: async () => {},
      run: async (request, readback) => {
        missingDataHarness.calls.clientRun.push({ request, readback });
        return [];
      },
    },
  });
  await run({ request: command("done", [knowledgeItem]), before: [knowledgeItem] }, missingDataHarness.ports);
  const missingReadback = missingDataHarness.calls.clientRun[0]?.readback;
  assert.ok(missingReadback);
  await assert.rejects(() => missingReadback(), /Inbox unavailable\. Refresh to check your change\./);
});

test("run handles cover commands on full success vs partial failure", async () => {
  onlineState = true;
  const covers: readonly [Cover, Cover] = [
    {
      item_id: baseItem.item_id,
      base_version: "1",
      action_id: homeReminder.action_id,
      action_version: 1,
      record_name: "Alpha",
    },
    { item_id: secondItem.item_id, base_version: "1", action_id: secondStepId, action_version: 1, record_name: "Beta" },
  ];
  const coveredItem = parseEngineDashboardCard({ ...homeReminder, covers }, {});
  const snapshot = makeDashboard([]);

  const fullHarness = createHarness({
    redesigned: false,
    reviewing: coveredItem,
    root: { current: buildRowsHost([{ id: coveredItem.item_id }, { id: "next-row" }]) },
    client: {
      dismissSuggestion: async () => {},
      run: async () => [
        { item_id: covers[0].item_id, ok: true, item: null, snapshot },
        { item_id: covers[1].item_id, ok: true, item: null, snapshot },
      ],
    },
  });
  await run({ request: coverCommand(covers, { change: "complete" }), before: [coveredItem] }, fullHarness.ports);
  assert.equal(fullHarness.calls.updateAfterSave.length, 1);
  assert.equal(fullHarness.calls.refetchQuery.length, 0);
  assert.deepEqual(fullHarness.calls.moveOn, [coveredItem]);
  assert.deepEqual(fullHarness.calls.confirmSaves, [{ text: `Marked done: ${coveredItem.title}.` }]);
  assert.equal(fullHarness.calls.pending.at(-1), null);
  assert.deepEqual(fullHarness.calls.focusRows, [["next-row", coveredItem.item_id]]);

  const partialHarness = createHarness({
    redesigned: true,
    root: { current: buildRowsHost([{ id: coveredItem.item_id }, { id: "next-row" }]) },
    client: {
      dismissSuggestion: async () => {},
      run: async () => [
        { item_id: covers[0].item_id, ok: true, item: null },
        { item_id: covers[1].item_id, ok: false, error: "version_conflict" },
      ],
    },
  });
  await run({ request: coverCommand(covers, { change: "complete" }), before: [coveredItem] }, partialHarness.ports);
  assert.equal(partialHarness.calls.refetchQuery.length, 1);
  assert.deepEqual(partialHarness.calls.notices.at(-1), { text: "Saved 1 of 2. Not saved: Beta.", alert: true });
  assert.notEqual(partialHarness.calls.pending.at(-1), null);
  assert.deepEqual(partialHarness.calls.focusRows, [["next-row", coveredItem.item_id]]);
});

test("run handles ordinary single-card confirmSave with Undo, multi-card/changed/failed notices, non-retire draft drop, and undoing focus", async () => {
  onlineState = true;

  const receipt: TaskReceipt = { engine: true, action_id: homeReminder.action_id, version: 2, status: "done" };
  const doneItem: InboxItem = { ...baseItem, source_state: "done", action_version: 2 };
  const singleHarness = createHarness({
    redesigned: false,
    home: true,
    reviewing: baseItem,
    root: { current: buildRowsHost([{ id: baseItem.item_id }, { id: secondItem.item_id }]) },
    client: {
      dismissSuggestion: async () => {},
      run: async () => [{ item_id: baseItem.item_id, ok: true, item: doneItem, receipt }],
    },
  });
  await run({ request: taskCommand("complete", baseItem), before: [baseItem] }, singleHarness.ports);
  assert.deepEqual(singleHarness.calls.moveOn, [baseItem]);
  assert.equal(singleHarness.calls.confirmSaves.length, 1);
  assert.equal(singleHarness.calls.confirmSaves[0]?.text, `Marked done: ${baseItem.title}.`);
  assert.deepEqual(singleHarness.calls.confirmSaves[0]?.entry, {
    action: "reopen",
    items: [doneItem],
    receipt,
  });
  assert.deepEqual(singleHarness.calls.focusRows, [[secondItem.item_id, baseItem.item_id]]);
  assert.deepEqual(singleHarness.calls.endSave, ["card"]);

  const draftItem = makeProposalItem([], true);
  const draftHarness = createHarness({
    redesigned: false,
    client: {
      dismissSuggestion: async () => {},
      run: async () => [{ item_id: draftItem.item_id, ok: true, item: null }],
    },
  });
  draftHarness.ports.drafts.dropReason(draftItem.item_id)?.write("Old reason");
  draftHarness.ports.drafts.engine.write(draftId, { subject: "Subj", body: "Body", baseVersion: "2" });
  await run(
    { request: dropCommand(draftItem, "Not needed", { kind: "draft", id: draftId, version: 2 }), before: [draftItem] },
    draftHarness.ports,
  );
  assert.equal(draftHarness.ports.drafts.dropReason(draftItem.item_id)?.read(), "");
  assert.equal(draftHarness.ports.drafts.engine.read(draftId), undefined);

  const staleUndo: Undo = {
    items: [baseItem],
    mark: { item_id: baseItem.item_id, base_version: "old", disposition: null, snoozed_until: null },
  };
  const thirdUndoItem: InboxItem = { ...secondItem, item_id: "next_action:99999999-9999-4999-8999-999999999999" };
  const keptUndo: Undo = {
    items: [thirdUndoItem],
    mark: { item_id: thirdUndoItem.item_id, base_version: "keep", disposition: null, snoozed_until: null },
  };
  const markUndo = {
    item_id: baseItem.item_id,
    base_version: "2:0:inbox",
    disposition: null,
    snoozed_until: null,
    completion: true as const,
  };
  const multiHarness = createHarness({
    undo: [staleUndo, keptUndo],
    client: {
      dismissSuggestion: async () => {},
      run: async () => [
        { item_id: baseItem.item_id, ok: true, item: doneItem, undo: markUndo },
        { item_id: secondItem.item_id, ok: false, error: "intervening_change", current_item: secondItem },
      ],
    },
  });
  await run({ request: command("done", [baseItem, secondItem]), before: [baseItem, secondItem] }, multiHarness.ports);
  const finalUndo = multiHarness.calls.undoUpdates.at(-1);
  assert.equal(finalUndo?.length, 2);
  assert.equal(finalUndo?.[0], keptUndo);
  assert.equal(multiHarness.calls.notices.at(-1)?.alert, false);
  assert.match(multiHarness.calls.notices.at(-1)?.text ?? "", /2 confirmed\. 1 changed again after confirmation\./);
  assert.match(multiHarness.calls.notices.at(-1)?.text ?? "", /You can undo this change\.$/);
  assert.equal(multiHarness.ports.undoNotice.current, multiHarness.calls.notices.at(-1)?.text);
  assert.equal(multiHarness.calls.pending.at(-1), null);

  const failHarness = createHarness({
    client: {
      dismissSuggestion: async () => {},
      run: async () => [{ item_id: baseItem.item_id, ok: false, error: "server_error" }],
    },
  });
  await run({ request: command("done", [baseItem]), before: [baseItem] }, failHarness.ports);
  assert.equal(failHarness.calls.notices.at(-1)?.alert, true);
  assert.match(failHarness.calls.notices.at(-1)?.text ?? "", /1 failed or uncertain\. Kept for review\./);
  assert.equal(failHarness.ports.undoNotice.current, "");
  assert.notEqual(failHarness.calls.pending.at(-1), null);

  const undoHarness = createHarness({
    redesigned: true,
    client: {
      dismissSuggestion: async () => {},
      run: async () => [{ item_id: baseItem.item_id, ok: true, item: baseItem }],
    },
  });
  await run({ request: command("undo_done", [baseItem]), before: [baseItem], undoing: true }, undoHarness.ports);
  assert.deepEqual(undoHarness.calls.confirmSaves, [{ text: "Undone." }]);
  assert.equal(undoHarness.calls.undoUpdates.length, 0);
  assert.deepEqual(undoHarness.calls.focusRows, [[baseItem.item_id]]);
});

test("run handles card-drop version_conflict refresh + reviewRevision bump, all 14 refusal codes, and uncertain errors", async () => {
  onlineState = true;

  const cardItem = makeProposalItem([{ id: proposalA, what: "Send follow-up", kind: "next_step" }], true);
  const cardTarget = {
    kind: "card" as const,
    card_id: cardItem.card_id ?? cardItem.item_id,
    item_id: cardItem.item_id,
    base_version: cardItem.base_version,
    draft: { id: draftId, version: 2 },
    proposals: [{ id: proposalA, activity_id: activityId, routing_revision: "rev-1" }],
  };
  const refreshedSnapshot = makeDashboard([cardItem]);
  const conflictHarness = createHarness({
    chosenItem: cardItem,
    refetchQuery: async (options) => {
      conflictHarness.calls.refetchQuery.push(options);
      return { data: refreshedSnapshot };
    },
    client: {
      dismissSuggestion: async () => {},
      run: async () => {
        throw Object.assign(Error("Conflict"), { payload: { error: "version_conflict" } });
      },
    },
  });
  await run({ request: dropCommand(cardItem, "", cardTarget), before: [cardItem] }, conflictHarness.ports);
  assert.equal(conflictHarness.calls.pending.at(-1), null);
  assert.deepEqual(conflictHarness.calls.notices.at(-1), {
    text: "This card changed. Refreshing your inbox.",
    alert: true,
  });
  assert.equal(conflictHarness.calls.advanceMove.length, 1);
  assert.equal(conflictHarness.calls.reviewRevision, 1);
  assert.deepEqual(conflictHarness.calls.endSave, ["card"]);

  const refusalExpectations: { code: string; action: "done" | "drop"; notice: string; focusSelf?: boolean }[] = [
    {
      code: "home_routing_changed",
      action: "done",
      notice: "Home changed. Refreshing your inbox.",
    },
    {
      code: "open_step_exists",
      action: "done",
      notice: openStepRefusal,
    },
    {
      code: "invalid_field_value",
      action: "drop",
      notice: "This card can't be dropped. Nothing was saved.",
      focusSelf: true,
    },
    {
      code: "invalid_field_value",
      action: "done",
      notice: "This card changed. Refreshing your inbox. Your change was not saved.",
      focusSelf: true,
    },
    {
      code: "invalid_snooze_time",
      action: "done",
      notice: "That snooze time has passed. Choose a new time.",
    },
    ...[
      "version_conflict",
      "invalid_completion",
      "action_not_open",
      "action_not_found",
      "home_item_not_found",
      "step_ended",
      "step_open",
      "already_decided",
      "draft_changed",
      "not_found",
    ].map((code) => ({
      code,
      action: "done" as const,
      notice: "This card changed. Refreshing your inbox. Your change was not saved.",
    })),
  ];

  await Promise.all(
    refusalExpectations.map(async (spec) => {
      const harness = createHarness({
        root: { current: buildRowsHost([{ id: baseItem.item_id }, { id: secondItem.item_id }]) },
        client: {
          dismissSuggestion: async () => {},
          run: async () => {
            throw Object.assign(Error(spec.code), { payload: { error: spec.code } });
          },
        },
      });
      const req =
        spec.action === "drop"
          ? dropCommand(baseItem, "Not needed", { kind: "step", id: homeReminder.action_id, version: 1 })
          : command("done", [baseItem]);
      await run({ request: req, before: [baseItem] }, harness.ports);
      assert.equal(harness.calls.pending.at(-1), null, spec.code);
      assert.deepEqual(harness.calls.notices.at(-1), { text: spec.notice, alert: true }, spec.code);
      assert.equal(harness.calls.refetchQuery.length, 1, spec.code);
      assert.deepEqual(
        harness.calls.focusRows,
        [spec.focusSelf ? [baseItem.item_id] : [secondItem.item_id, baseItem.item_id]],
        spec.code,
      );
      assert.deepEqual(harness.calls.endSave, ["card"], spec.code);
    }),
  );

  const dropUncertain = createHarness({
    client: {
      dismissSuggestion: async () => {},
      run: async () => {
        throw Error("socket reset");
      },
    },
  });
  await run({ request: dropCommand(cardItem, "", cardTarget), before: [cardItem] }, dropUncertain.ports);
  assert.deepEqual(dropUncertain.calls.notices.at(-1), { text: "Drop outcome unconfirmed.", alert: true });
  assert.notEqual(dropUncertain.calls.pending.at(-1), null);
  assert.deepEqual(dropUncertain.calls.endSave, ["card"]);

  const codedUncertain = createHarness({
    client: {
      dismissSuggestion: async () => {},
      run: async () => {
        throw Object.assign(Error("bad key"), { payload: { error: "key_reuse" } });
      },
    },
  });
  await run({ request: command("done", [baseItem]), before: [baseItem] }, codedUncertain.ports);
  assert.deepEqual(codedUncertain.calls.notices.at(-1), {
    text: `Result uncertain. ${inboxRefusal("key_reuse")} Retry the same request.`,
    alert: true,
  });
  assert.notEqual(codedUncertain.calls.pending.at(-1), null);

  const plainUncertain = createHarness({
    client: {
      dismissSuggestion: async () => {},
      run: async () => {
        throw Error("Network timeout");
      },
    },
  });
  await run({ request: command("done", [baseItem]), before: [baseItem] }, plainUncertain.ports);
  assert.deepEqual(plainUncertain.calls.notices.at(-1), {
    text: "Result uncertain. Network timeout Retry the same request.",
    alert: true,
  });
  assert.deepEqual(plainUncertain.calls.endSave, ["card"]);
});

test("clearOlderSuggestions enforces guards, matches routing revisions, accounts partial failures, and handles refetch errors", async () => {
  const suggestion1: OlderSuggestion = {
    id: proposalA,
    title: "First stale suggestion",
    version: "1",
    activity_id: activityId,
    routing_revision: "rev-a",
  };
  const suggestion2: OlderSuggestion = {
    id: proposalB,
    title: "Second stale suggestion",
    version: "1",
    activity_id: null,
    routing_revision: "rev-b",
  };

  await Promise.all(
    [
      { older: [] },
      { older: [suggestion1], readOnly: true },
      { older: [suggestion1], online: false },
      { older: [suggestion1], inFlight: { current: new Map<Save, number>([["card", 1]]) } },
    ].map(async (overrides) => {
      const guarded = createHarness(overrides);
      await clearOlderSuggestions(guarded.ports);
      assert.equal(guarded.calls.beginSave.length, 0);
      assert.equal(guarded.calls.endSave.length, 0);
      assert.equal(guarded.calls.refetchRanking.length, 0);
    }),
  );

  const full = createHarness({
    older: [suggestion1, suggestion2],
    refetchRanking: async (options) => {
      full.calls.refetchRanking.push(options);
      return { data: { older_suggestions: [suggestion1, suggestion2] } };
    },
  });
  await clearOlderSuggestions(full.ports);
  assert.deepEqual(full.calls.dismissed, [suggestion1, suggestion2]);
  assert.deepEqual(full.calls.refetchQuery, [{ throwOnError: true }]);
  assert.deepEqual(full.calls.refetchRanking, [{ throwOnError: true }, { throwOnError: true }]);
  assert.deepEqual(full.calls.notices, [{ text: "Older suggestions cleared.", alert: false }]);
  assert.deepEqual(full.calls.endSave, ["card"]);

  const mismatch = createHarness({
    older: [suggestion1, suggestion2],
    refetchRanking: async (options) => {
      mismatch.calls.refetchRanking.push(options);
      return {
        data: {
          older_suggestions: [suggestion1, { ...suggestion2, routing_revision: "rev-b-changed" }],
        },
      };
    },
  });
  await clearOlderSuggestions(mismatch.ports);
  assert.deepEqual(mismatch.calls.dismissed, [suggestion1]);
  assert.deepEqual(mismatch.calls.notices, [
    {
      text: "Cleared 1. 1 changed or could not be confirmed. Review the latest suggestions.",
      alert: true,
    },
  ]);

  const partialReject = createHarness({
    older: [suggestion1, suggestion2],
    refetchRanking: async () => ({ data: { older_suggestions: [suggestion1, suggestion2] } }),
    client: {
      run: async () => [],
      dismissSuggestion: async (item) => {
        if (item.id === proposalB) throw Error("refused");
      },
    },
  });
  await clearOlderSuggestions(partialReject.ports);
  assert.deepEqual(partialReject.calls.notices, [
    {
      text: "Cleared 1. 1 changed or could not be confirmed. Review the latest suggestions.",
      alert: true,
    },
  ]);
  assert.deepEqual(partialReject.calls.endSave, ["card"]);

  const refetchFail = createHarness({
    older: [suggestion1],
    refetchRanking: async () => {
      throw Error("ranking unavailable");
    },
  });
  await clearOlderSuggestions(refetchFail.ports);
  assert.deepEqual(refetchFail.calls.notices, [
    { text: "Couldn’t refresh older suggestions. Refresh Inbox to check what remains.", alert: true },
  ]);
  assert.deepEqual(refetchFail.calls.endSave, ["card"]);
});
