/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test, { type TestContext } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import { act, Children, type ComponentProps, createElement, isValidElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { homeReminder } from "../../../test/fixtures/home-reminder.ts";
import type { DeskRow } from "./dashboard-read.ts";
import type { RankedRow, ReadyDocWork } from "./doc-work-client.ts";
import { createDraftEdits } from "./draft-edits.ts";
import type { MoveFocusPorts } from "./home-move-focus-views.tsx";
import type { HomeMove } from "./move-queue.ts";

const ui = new URL("../", import.meta.url).href;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.startsWith(ui) || !url.endsWith(".tsx")) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code;
    return { format: "module", source, shortCircuit: true };
  },
});
const { HomeWorkspaceView } = await import("./home-workspace-view.tsx");
const { DocWorkCard } = await import("./doc-work-card.tsx");
const { createInboxClient, parseEngineDashboardCard } = await import("./inbox.tsx");
test.after(() => hook.deregister());

type Props = ComponentProps<typeof HomeWorkspaceView>;
const noop = () => {};
const asyncNoop = async () => undefined;
const noNetwork = async () => assert.fail("Unexpected network request");
const today = "2026-12-22";
const chosenMove = {
  id: "date:sample",
  title: "Review notice deadline",
  record: "Example Practice",
  category: "Deal",
  status: undefined,
  filter: "tasks",
  group: "Today",
  due: today,
  kind: "date",
  date: { id: "date-1", dealId: "example-deal", dealName: "Example Practice", kind: "Notice", day: today },
} satisfies HomeMove;
const watch = {
  id: "watch-1",
  version: 1,
  title: "Sample watch",
  summary: "Check the revised date.",
  href: "/calendar",
  refresh: async () => null,
};
const outreachDraft = {
  enrollment_id: "sample-enrollment",
  profile_id: "sample-lead",
  name: "Example Associate",
  vertical: "dental",
  city: null,
  sequence_name: "Sample introduction",
  reason: "Opening a practice",
  touches: [{ step_order: 1, delay_days: 0, subject: "Sample introduction", body: "Welcome to town." }],
} satisfies Props["outreach"]["drafts"][number];
const work = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "deal_quiet",
  title: "Review Doc’s follow-up",
  why_now: "Reply due",
  version: "first",
  drafts: [],
  proposals: [],
} satisfies ReadyDocWork;
const rank = {
  kind: "doc_work",
  record: { ref: { id: work.id }, label: "Example practice", href: "/" },
  rank_reason: "Reply due",
} satisfies RankedRow;
const chosenDesk = { id: "doc-work:sample", kind: "doc_work", work, rank } satisfies DeskRow;

function moveFocus(overrides: Partial<MoveFocusPorts> = {}): MoveFocusPorts {
  return {
    active: false,
    actor: "joe",
    writable: null,
    phone: false,
    readOnly: true,
    online: true,
    openingLocked: false,
    noticeBanner: null,
    docLinkRequest: undefined,
    activeGroupSwitcher: null,
    closeSheet: noop,
    directionFor: () => undefined,
    docNotes: undefined,
    watchNote: null,
    noteAttempt: undefined,
    refusedNotes: new Map(),
    inFlight: { current: new Map() },
    saving: new Map(),
    outreach: { busy: false },
    noteSelection: { current: "" },
    saveNote: asyncNoop,
    emailEdits: new Map(),
    edits: { current: {} },
    renderRow: () => null,
    meetings: undefined,
    finishMeeting: noop,
    savingCard: noop,
    quickDisabled: false,
    linkedReview: createInboxClient(noNetwork).linkedReview,
    drafts: createDraftEdits(),
    refreshDocWork: asyncNoop,
    decisionSave: { disabled: false, saving: noop, canSave: () => true },
    refreshDecisions: asyncNoop,
    focus: {
      visit: undefined,
      startable: false,
      review: undefined,
      setReview: noop,
      choose: noop,
      retire: noop,
      saving: false,
      uncertain: undefined,
      exit: noop,
      load: asyncNoop,
      error: "",
      checkOutcome: null,
      pendingChoice: undefined,
      minutes: null,
      toggleTimer: noop,
    },
    dealContext: undefined,
    reviewing: null,
    moveId: null,
    objectivesFor: () => ({ objectives: [], selected: undefined }),
    reviewDisplay: null,
    today,
    briefingMoves: [],
    meetingDay: today,
    selectWeeklyFollowUp: noop,
    ...overrides,
  };
}

function workspace(overrides: Partial<Props> = {}): Props {
  return {
    workspace: { current: null },
    reopenEvidence: { current: null },
    sheetOpener: { current: null },
    cache: new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } }),
    deskKey: ["sample-ranked-desk"],
    settled: true,
    ownDesk: false,
    scheduleRows: [],
    scheduleDay: today,
    scheduleTomorrow: false,
    todayTours: { data: undefined, isError: false, isPending: false },
    meetings: { isError: false, isPending: false, data: undefined },
    comingUpDates: { isError: false },
    desk: { data: undefined },
    incomplete: undefined,
    queueKnown: true,
    rankedVisible: undefined,
    inboxFailed: false,
    inquiryCount: undefined,
    projection: undefined,
    urgent: 0,
    sheetBand: null,
    stripData: undefined,
    docWorkNotice: null,
    setDocWorkNotice: noop,
    refreshDocWork: asyncNoop,
    decisionRead: undefined,
    workbench: { stale: false, decisions: [] },
    coveredWatchIds: new Set(),
    refusedNoteDetails: [],
    rankLead: undefined,
    filter: "all",
    filterCount: () => 0,
    clearLastGroup: noop,
    setFilter: noop,
    setStaleWork: noop,
    setMoveId: noop,
    setWatchNote: noop,
    setSheetOpen: noop,
    setReviewing: noop,
    outreach: {
      drafts: [],
      confirmed: null,
      picked: null,
      pick: noop,
      skip: () => undefined,
      approve: () => undefined,
      edit: null,
      setEdit: noop,
      save: () => undefined,
      busy: false,
      error: "",
      fingerprint: undefined,
    },
    leadsOnly: false,
    showOutreach: true,
    callList: [],
    groupedDesk: null,
    groupedMoves: null,
    renderVendorMove: () => null,
    renderRankedRow: () => null,
    renderMoveGroup: () => null,
    moveFocus: moveFocus(),
    paneShown: true,
    chosenMove: undefined,
    chosenDesk: null,
    chosenWork: undefined,
    activeDeskGroup: undefined,
    inboxError: null,
    readStatus: null,
    ...overrides,
  };
}

function mount(t: TestContext, cache: QueryClient) {
  const { window } = new JSDOM("", { url: "https://app.example.test/" });
  const host = window.document.body;
  window.HTMLElement.prototype.scrollTo = noop;
  const globals = {
    window,
    document: window.document,
    location: window.location,
    HTMLDialogElement: window.HTMLDialogElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const fetch = t.mock.method(globalThis, "fetch", noNetwork);
  cache.setQueryData(["home-first-time-senders"], { count: 0, items: [] });
  cache.setQueryData(["home-doc-handled", "today", today], { day: today, count: 0, items: [] });
  cache.setQueryData(["home-doc-handled", "yesterday", "2026-12-21"], { day: "2026-12-21", count: 0, items: [] });
  const root = createRoot(host);
  t.after(async () => {
    await act(async () => root.unmount());
    cache.clear();
    window.close();
    for (const key of Object.keys(globals)) Reflect.deleteProperty(globalThis, key);
    assert.equal(fetch.mock.callCount(), 0);
  });
  const show = async (props: Props) => {
    await act(async () =>
      root.render(createElement(QueryClientProvider, { client: cache }, createElement(HomeWorkspaceView, props))),
    );
  };
  function get<E extends Element = HTMLElement>(selector: string) {
    const element = host.querySelector<E>(selector);
    assert.ok(element, selector);
    return element;
  }
  return { host, show, get };
}

test("filters protect a locked or active selection and reset the workspace when changing filters", async (t) => {
  const events: unknown[] = [];
  const base = workspace({
    filterCount: (filter) => (filter === "all" ? 2 : 0),
    clearLastGroup: () => events.push("group cleared"),
    setFilter: (filter) => events.push(["filter", filter]),
    setStaleWork: (work) => events.push(["stale work", work]),
    setMoveId: (id) => events.push(["move", id]),
    setWatchNote: (watch) => events.push(["watch", watch]),
    setSheetOpen: (open) => events.push(["sheet", open]),
    setReviewing: (item) => events.push(["review", item]),
  });
  base.outreach.pick = (id) => events.push(["outreach", id]);
  const view = mount(t, base.cache);
  const active = () => view.get<HTMLButtonElement>(".v2-segment[aria-pressed=true]");
  const email = () => view.get<HTMLButtonElement>(".v2-segment:nth-of-type(2)");
  await view.show({ ...base, moveFocus: moveFocus({ openingLocked: true }) });
  assert.equal(email().getAttribute("aria-disabled"), "true");
  await act(async () => email().click());
  assert.deepEqual(events, []);

  await view.show(base);
  assert.equal(active().textContent, "All 2");
  assert.equal(active().getAttribute("data-shortcut-filter"), "");
  assert.equal(email().getAttribute("aria-pressed"), "false");
  assert.equal(email().getAttribute("aria-disabled"), null);
  assert.equal(email().getAttribute("data-empty"), "true");
  await act(async () => active().click());
  assert.deepEqual(events, []);

  await act(async () => email().click());
  const reset = [
    ["stale work", null],
    ["move", null],
    ["watch", null],
  ];
  const close = [
    ["sheet", false],
    ["review", null],
  ];
  assert.deepEqual(events.splice(0), ["group cleared", ["filter", "email"], ...reset, ["outreach", null], ...close]);

  await view.show({ ...base, filter: "email" });
  assert.equal(active(), email());
  assert.equal(email().getAttribute("data-shortcut-filter"), "");
  await act(async () => view.get<HTMLButtonElement>(".v2-segment:nth-of-type(4)").click());
  assert.deepEqual(events, ["group cleared", ["filter", "leads"], ...reset, ...close]);
});

test("the ribbon and evidence refs mount while the move queue and focus wait for the dashboard", async (t) => {
  const base = workspace({ chosenMove });
  const { host, show, get } = mount(t, base.cache);
  await show({ ...base, settled: false });
  assert.ok(get(".home-day-ribbon"));
  assert.equal(base.workspace.current, get(".home-workspace"));
  assert.equal(base.reopenEvidence.current, get("button[hidden]"));
  assert.equal(get(".home-workspace").getAttribute("data-settling"), "true");
  assert.equal(host.querySelectorAll(".home-band").length, 0);
  assert.equal(host.querySelectorAll(".home-move-list").length, 0);
  assert.equal(host.querySelectorAll(".home-focus .v2-pane-title").length, 0);

  await show(base);
  assert.equal(get(".home-workspace").getAttribute("data-settling"), null);
  assert.ok(get(".home-band"));
  assert.ok(get(".home-move-list"));
  assert.equal(get(".home-focus .v2-pane-title").textContent, chosenMove.title);
});

test("the move list names failed reads, deduplicates ranked sources, and waits to declare an empty queue", async (t) => {
  const base = workspace();
  const { show, get } = mount(t, base.cache);
  const messages = () =>
    Array.from(get(".home-move-list").querySelectorAll("p"), (node) => [
      node.textContent,
      node.getAttribute("role"),
      node.getAttribute("aria-live"),
    ]);
  const desk = {
    data: {
      supported: true,
      ready: [],
      older: [],
      ranked: [],
      unavailable: ["Home ranking", "Home ranking", "Doc work"],
    },
  };
  const incomplete = { actor: null, items: [], reviews: [], agenda: undefined, incomplete: true };
  await show({
    ...base,
    queueKnown: false,
    comingUpDates: { isError: true },
    meetings: { isError: true, isPending: false, data: incomplete },
    incomplete: ["Reminders"],
    desk,
  });
  assert.deepEqual(messages(), [
    ["Critical dates unavailable.", "status", null],
    ["Meeting reviews unavailable.", "status", null],
    ["Reminders unavailable.", null, "polite"],
    ["Home ranking unavailable.", null, "polite"],
    ["Doc work unavailable.", null, "polite"],
  ]);
  await show({ ...base, queueKnown: false, meetings: { isError: false, isPending: false, data: incomplete } });
  assert.deepEqual(messages(), [["Check Outlook for missing meetings.", "status", null]]);

  async function expectEmpty(filter: Props["filter"], text: string) {
    await show({ ...base, filter, leadsOnly: filter === "leads" });
    assert.deepEqual(messages(), [[text, null, null]]);
  }
  await expectEmpty("all", "No open moves");
  await expectEmpty("email", "No open email moves");
  await expectEmpty("tasks", "No open tasks");
  await expectEmpty("leads", "No outreach drafts ready.");
});

test("focus prefers a watch, then picked outreach, then Doc work, then the chosen move", async (t) => {
  const base = workspace({ chosenMove, chosenDesk, chosenWork: work });
  const { show, get } = mount(t, base.cache);
  const title = () => get(".home-focus .v2-pane-title").textContent;
  const outreach = { ...base.outreach, drafts: [outreachDraft], picked: outreachDraft };
  await show({ ...base, outreach, moveFocus: moveFocus({ watchNote: watch }) });
  assert.equal(title(), watch.title);
  await show({ ...base, outreach });
  assert.equal(title(), outreachDraft.name);
  await show({ ...base, outreach, showOutreach: false });
  assert.equal(title(), work.title);
  await show({ ...base, chosenWork: undefined });
  assert.equal(
    get(".home-focus [role=status]").textContent?.trim(),
    "Doc work details are unavailable. Refresh Home to try again.",
  );
  await show({ ...base, chosenDesk: null });
  assert.equal(title(), chosenMove.title);
  await show({ ...base, paneShown: false });
  assert.equal(get(".home-focus .home-move-detail").textContent, "");
});

function docWorkCard(node: ReactNode): ComponentProps<typeof DocWorkCard> | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode }>(child)) continue;
    if (child.type === DocWorkCard && isValidElement<ComponentProps<typeof DocWorkCard>>(child)) return child.props;
    const match = docWorkCard(child.props.children);
    if (match) return match;
  }
}

test("Doc work refreshes changed work and advances within its group before closing the sheet", async (t) => {
  const item = parseEngineDashboardCard(homeReminder, {});
  const sibling = { id: "step:sample", kind: "move", move: { ...chosenMove, kind: "item", item } } satisfies DeskRow;
  const other = { ...work, id: "00000000-0000-4000-8000-000000000002" };
  const otherRank = { ...rank, record: { ...rank.record, ref: { id: other.id } } };
  const updated = { ...work, version: "second" };
  const events: unknown[] = [];
  const base = workspace({
    chosenDesk,
    chosenWork: work,
    activeDeskGroup: {
      key: "deal:sample",
      label: "Example practice",
      kind: "deal",
      group: "Today",
      primary: chosenDesk,
      rows: [chosenDesk, sibling],
    },
    setMoveId: (id) => events.push(["move", id]),
    setReviewing: (item) => events.push(["review", item]),
    setDocWorkNotice: (notice) => events.push(["notice", notice]),
    setStaleWork: (work) => events.push(["stale", work]),
    moveFocus: moveFocus({ closeSheet: () => events.push("sheet closed"), readOnly: false, writable: "joe" }),
    refreshDocWork: async () => {
      events.push("refreshed");
      return { supported: true, ready: [other, updated], ranked: [], older: [], unavailable: [] };
    },
  });
  t.after(() => base.cache.clear());
  base.cache.setQueryData(base.deskKey, {
    supported: true,
    ranked: [rank, otherRank],
    ready: [work, other],
    older: [],
    unavailable: [],
  });
  const card = docWorkCard(HomeWorkspaceView(base));
  assert.ok(card);
  let current: ReadyDocWork | undefined;
  await act(async () => {
    current = await card.changed(work);
  });
  assert.deepEqual(current, updated);
  assert.deepEqual(events.splice(0), [["stale", chosenDesk], "refreshed"]);
  const notice = { message: "Doc work approved.", undo: [] };
  await act(async () => card.decided(work, notice.message, notice.undo));
  assert.deepEqual(events.splice(0), [
    ["notice", notice],
    ["stale", null],
    ["move", sibling.id],
    ["review", item],
    "refreshed",
  ]);
  assert.deepEqual(base.cache.getQueryData(base.deskKey), {
    supported: true,
    ranked: [otherRank],
    ready: [other],
    older: [],
    unavailable: [],
  });

  const lone = docWorkCard(HomeWorkspaceView({ ...base, activeDeskGroup: undefined }));
  assert.ok(lone);
  await act(async () => lone.decided(work, notice.message, notice.undo));
  assert.deepEqual(events, [["notice", notice], ["stale", null], ["move", null], "sheet closed", "refreshed"]);
});

test("desktop renders the status band with all three notices and phone omits it", async (t) => {
  const base = workspace({
    inboxError: "Sample Inbox error",
    readStatus: "Sample read status",
    moveFocus: moveFocus({ noticeBanner: "Sample notice" }),
  });
  const { host, show, get } = mount(t, base.cache);
  await show(base);
  assert.equal(get(".home-workspace > .home-status").textContent, "Sample noticeSample Inbox errorSample read status");
  await show({ ...base, moveFocus: { ...base.moveFocus, phone: true } });
  assert.equal(host.querySelectorAll(".home-status").length, 0);
  await show({ ...base, moveFocus: moveFocus(), inboxError: null, readStatus: null });
  assert.equal(host.querySelectorAll(".home-status").length, 0);
});

test("All renders the call list in ranked and unranked fallback modes without declaring an empty queue", async (t) => {
  const callList: Props["callList"] = [
    {
      lead_id: "00000000-0000-4000-8000-000000000081",
      party_id: "00000000-0000-4000-8000-000000000080",
      name: "Example Call Target",
      practice_name: "Example Practice",
      stage: "qualified",
      market_name: "Example Market",
      specialty: "Dentistry",
      city: "Harbor City",
      state: null,
      phone: "+12025550100",
      email: "sample@example.test",
      reason_summary: "Next step due today",
      radar_signal: null,
      href: "/leads?view=calls&lead=00000000-0000-4000-8000-000000000081",
    },
  ];
  const base = workspace({ callList });
  const { host, show, get } = mount(t, base.cache);

  await show(base);
  assert.equal(get('section[aria-label="Today"] > h3.home-group-heading').textContent?.trim(), "Today 1");
  assert.equal(host.querySelectorAll(".home-move-list .home-call-row").length, 1);
  assert.equal(host.textContent?.includes("No open moves"), false);

  await show({ ...base, groupedDesk: [] });
  assert.equal(host.querySelectorAll(".home-move-list .home-call-row").length, 1);
  assert.equal(host.textContent?.includes("No open moves"), false);

  await show({ ...base, filter: "email", showOutreach: false, groupedDesk: [] });
  assert.equal(host.querySelectorAll(".home-move-list .home-call-row").length, 0);
  assert.equal(host.textContent?.includes("No open email moves"), true);

  await show({ ...base, filter: "tasks", showOutreach: false, groupedDesk: [] });
  assert.equal(host.querySelectorAll(".home-move-list .home-call-row").length, 0);
  assert.equal(host.textContent?.includes("No open tasks"), true);
});
