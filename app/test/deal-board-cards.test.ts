import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  type BoardCardDeal,
  boardPill,
  closedDate,
  createDealBoardCards,
  dealOwnerFirstSteps,
  isListColumn,
  parkingNoteText,
} from "../src/ui/js/deal-board-cards.ts";
import { cellKey } from "../src/ui/js/field-write-reconciliation.ts";
import type { DealActionRow } from "../src/ui/js/local-deals-model.ts";
import { required } from "./test-values.ts";

type Ports = Parameters<typeof createDealBoardCards<BoardCardDeal>>[0];
type State = Ports["state"];
type MutableState = {
  boardFromEngine: boolean;
  nextDealSaves: boolean;
  attention: boolean;
  paneOn: boolean;
  selected: string | null;
  lifted: string | null;
  fieldWrites: State["fieldWrites"];
  closedOpen: boolean;
  list: {
    groupBy: State["list"]["groupBy"];
    folds: Set<string>;
    columns: Set<Parameters<State["list"]["columns"]["has"]>[0]>;
    parkedOpen: boolean;
  };
};

const TODAY = "2026-06-15";

function makeDeal(overrides: Partial<BoardCardDeal> = {}): BoardCardDeal {
  return {
    id: "deal-1",
    name: "Example Practice — Northside",
    phase: "Searching",
    owner: "joe",
    operating_state: "active",
    ...overrides,
  };
}

function makeAction(overrides: Partial<DealActionRow> = {}): DealActionRow {
  return {
    id: "act-1",
    status: "open",
    owner: "joe",
    description: "Send site tour options",
    due_on: "2026-06-15",
    ...overrides,
  };
}

function fixture(
  stateOverrides: Partial<MutableState> = {},
  {
    today = TODAY,
    legacyToday = TODAY,
    closedCount = 4,
  }: { today?: string; legacyToday?: string; closedCount?: number } = {},
) {
  const { document } = new JSDOM("<!doctype html><html><body></body></html>").window;
  const state: MutableState = {
    boardFromEngine: true,
    nextDealSaves: true,
    attention: false,
    paneOn: false,
    selected: null,
    lifted: null,
    fieldWrites: {},
    closedOpen: false,
    list: {
      groupBy: "phase",
      folds: new Set(),
      columns: new Set(),
      parkedOpen: false,
    },
    ...stateOverrides,
  };
  const cards = createDealBoardCards<BoardCardDeal>({
    document,
    state,
    closedLaneCount: () => closedCount,
    businessDay: (now) => {
      if (now instanceof Date) return now.toISOString().slice(0, 10);
      if (typeof now === "number") return new Date(now).toISOString().slice(0, 10);
      return today;
    },
    todayIso: () => legacyToday,
  });
  return { document, state, cards };
}

test("isListColumn accepts only the four deal list column keys", () => {
  assert.equal(isListColumn("critical"), true);
  assert.equal(isListColumn("step-date"), true);
  assert.equal(isListColumn("market"), true);
  assert.equal(isListColumn("activity"), true);
  assert.equal(isListColumn("owner"), false);
  assert.equal(isListColumn(null), false);
});

test("parkingNoteText shortens the unverified import sentinel and preserves other notes", () => {
  assert.equal(
    parkingNoteText({ parking_note: "unverified import — 2026-10-01 records audit; revive if active" }),
    "Oct 1, unconfirmed",
  );
  assert.equal(parkingNoteText({ parking_note: "Waiting on Q3 buildout budget" }), "Waiting on Q3 buildout budget");
  assert.equal(parkingNoteText({ parking_note: null }), null);
});

test("parkingAttributionHtml renders automatic, known partner, and unknown parkers", () => {
  const { cards } = fixture();
  const auto = cards.parkingAttributionHtml(makeDeal({ parked_automatically: true, parked_by: "joe" }));
  assert.ok(auto instanceof Object);
  assert.equal(auto.tagName, "P");
  assert.equal(auto.textContent, "Parked automatically");

  const joe = cards.parkingAttributionHtml(makeDeal({ parked_by: "joe" }));
  assert.ok(joe instanceof Object);
  assert.equal(joe.textContent, "Parked by Joe");

  const dell = cards.parkingAttributionHtml(makeDeal({ parked_by: "dell" }));
  assert.ok(dell instanceof Object);
  assert.equal(dell.textContent, "Parked by Dell");

  assert.equal(cards.parkingAttributionHtml(makeDeal({ parked_by: "outsider" })), "");
  assert.equal(cards.parkingAttributionHtml(makeDeal({ parked_by: null })), "");
});

test("parkingDetailsHtml formats reason, note, valid date, and attribution", () => {
  const { cards, document } = fixture();
  const host = document.createElement("div");
  for (const node of cards.parkingDetailsHtml(
    makeDeal({
      parking_reason: "client_paused",
      parking_note: "unverified import — 2026-10-01 records audit; revive if active",
      parked_at: "2026-05-04T15:00:00Z",
      parked_by: "dell",
    }),
  )) {
    if (node) host.append(node);
  }
  const paragraphs = [...host.querySelectorAll("p")].map((p) => p.textContent);
  assert.deepEqual(paragraphs, ["Client paused", "Oct 1, unconfirmed", "Parked on Mon, May 4, 2026", "Parked by Dell"]);
  assert.equal(required(host.querySelector("p.note-original")).textContent, "Oct 1, unconfirmed");
  assert.equal(required(host.querySelector("time")).getAttribute("datetime"), "2026-05-04");

  const fallback = document.createElement("div");
  for (const node of cards.parkingDetailsHtml(makeDeal({ parking_reason: "unknown_code", parked_at: "not-a-date" }))) {
    if (node) fallback.append(node);
  }
  assert.deepEqual(
    [...fallback.querySelectorAll("p")].map((p) => p.textContent),
    ["Parked"],
  );
});

test("parkingSummaryHtml switches between next-deal details and legacy summary with engine attribution", () => {
  const deal = makeDeal({
    parking_reason: "waiting_on_lender",
    parking_note: null,
    parked_at: "2026-05-04T15:00:00Z",
    parked_by: "joe",
  });
  const next = fixture({ nextDealSaves: true, boardFromEngine: true });
  const nextHost = next.document.createElement("div");
  for (const node of next.cards.parkingSummaryHtml(deal)) {
    if (node) nextHost.append(node);
  }
  assert.equal(nextHost.querySelector("time")?.getAttribute("datetime"), "2026-05-04");

  const legacyEngine = fixture({ nextDealSaves: false, boardFromEngine: true });
  const legacyEngineHost = legacyEngine.document.createElement("div");
  for (const node of legacyEngine.cards.parkingSummaryHtml(deal)) {
    if (node) legacyEngineHost.append(node);
  }
  assert.deepEqual(
    [...legacyEngineHost.querySelectorAll("p")].map((p) => [p.className, p.textContent]),
    [
      ["next-line", "waiting on lender"],
      ["", "Parked by Joe"],
    ],
  );

  const legacyLocal = fixture({ nextDealSaves: false, boardFromEngine: false });
  const legacyLocalHost = legacyLocal.document.createElement("div");
  for (const node of legacyLocal.cards.parkingSummaryHtml(makeDeal({ parked_by: "joe" }))) {
    if (node) legacyLocalHost.append(node);
  }
  assert.deepEqual(
    [...legacyLocalHost.querySelectorAll("p")].map((p) => p.textContent),
    ["Parked"],
  );
});

test("parkFormHtml renders select/textarea for next saves, text input for legacy, and honors trigger", () => {
  const { cards } = fixture();
  const nextWithTrigger = cards.parkFormHtml(true);
  const trigger = required(nextWithTrigger.querySelector("button[data-open-park]"));
  assert.equal(trigger.getAttribute("aria-haspopup"), "dialog");
  assert.equal(trigger.getAttribute("aria-controls"), "detailParkDialog");
  const select = required(nextWithTrigger.querySelector<HTMLSelectElement>('select[name="reason"]'));
  assert.equal(select.hasAttribute("required"), true);
  assert.equal(select.options[0]?.value, "");
  assert.equal(select.options[0]?.textContent, "Choose a reason");
  assert.ok(select.options.length > 2);
  const note = required(nextWithTrigger.querySelector<HTMLTextAreaElement>('textarea[name="note"]'));
  assert.equal(note.getAttribute("maxlength"), "500");
  assert.equal(nextWithTrigger.querySelector("#detailParkDialog")?.getAttribute("aria-labelledby"), "detailParkTitle");

  const legacyNoTrigger = cards.parkFormHtml(false, { trigger: false });
  assert.equal(legacyNoTrigger.querySelector("button[data-open-park]"), null);
  assert.equal(legacyNoTrigger.querySelector("select"), null);
  const input = required(legacyNoTrigger.querySelector<HTMLInputElement>('input[name="reason"]'));
  assert.equal(input.getAttribute("maxlength"), "500");
  assert.equal(input.hasAttribute("required"), true);
});

test("dealOwnerFirstSteps places the deal owner's first ordinary open step first", () => {
  const dellStep = makeAction({ id: "a1", owner: "dell", description: "Review draft" });
  const joeStep = makeAction({ id: "a2", owner: "joe", description: "Call landlord" });
  const doneStep = makeAction({ id: "a3", owner: "joe", status: "done", description: "Already done" });
  const titledStep = makeAction({ id: "a5", owner: "joe", title: "Checklist item", description: "Ignored" });
  const secondJoe = makeAction({ id: "a4", owner: "joe", description: "Follow up" });

  const ordered = dealOwnerFirstSteps(makeDeal({ owner: "joe" }), [dellStep, doneStep, titledStep, joeStep, secondJoe]);
  assert.deepEqual(
    ordered.map((s) => s.id),
    ["a2", "a1", "a4"],
  );

  const unchanged = dealOwnerFirstSteps(makeDeal({ owner: "unknown" }), [dellStep, joeStep]);
  assert.deepEqual(
    unchanged.map((s) => s.id),
    ["a1", "a2"],
  );
  assert.deepEqual(dealOwnerFirstSteps(makeDeal(), null), []);
});

test("listNextStep reads owner-first engine actions or legacy text and date", () => {
  const engine = fixture({ boardFromEngine: true });
  const deal = makeDeal({
    owner: "dell",
    open_actions: [
      makeAction({ id: "1", owner: "joe", description: "Joe task", due_on: "2026-06-20" }),
      makeAction({ id: "2", owner: "dell", description: "Dell task", due_on: "2026-06-18T12:00:00Z" }),
    ],
    next_step: "Legacy note",
    next_date: "2026-06-01",
  });
  assert.deepEqual(engine.cards.listNextStep(deal), { text: "Dell task", day: "2026-06-18" });
  assert.deepEqual(engine.cards.listNextStep(makeDeal({ open_actions: [] })), { text: "", day: null });

  const legacy = fixture({ boardFromEngine: false });
  assert.deepEqual(legacy.cards.listNextStep(makeDeal({ next_step: "  Confirm LOI  ", next_date: "2026-06-19" })), {
    text: "Confirm LOI",
    day: "2026-06-19",
  });
  assert.deepEqual(legacy.cards.listNextStep(makeDeal({ next_step: "   ", next_date: "2026-06-19" })), {
    text: "",
    day: null,
  });
});

test("listNextStepHtml renders due/late/overdue states, hides caption with step-date column, and shows attention reason", () => {
  const engine = fixture({ boardFromEngine: true, attention: true });
  const deal = makeDeal({ attention: { reason: "Waiting on counterproposal" } });

  const lateNode = engine.cards.listNextStepHtml(deal, { text: "Send LOI", day: "2026-06-12" });
  const nextLine = required(lateNode.querySelector(".deal-list-next-step"));
  assert.equal(nextLine.textContent, "Send LOI");
  assert.equal(nextLine.getAttribute("title"), "Send LOI");
  const due = required(lateNode.querySelector(".deal-row-due"));
  assert.equal(due.getAttribute("data-tone"), "late");
  assert.equal(required(due.querySelector("time")).getAttribute("datetime"), "2026-06-12");
  assert.match(due.textContent ?? "", /Due Jun 12 · 3 days late/);
  assert.equal(required(lateNode.querySelector(".deal-attention-reason")).textContent, "Waiting on counterproposal");

  const todayNode = engine.cards.listNextStepHtml(deal, { text: "Call broker", day: TODAY });
  assert.equal(required(todayNode.querySelector("time")).getAttribute("data-tone"), "today");
  assert.equal(required(todayNode.querySelector("time")).textContent, "Due today");

  const noDateNode = engine.cards.listNextStepHtml(deal, { text: "Draft summary", day: null });
  assert.equal(required(noDateNode.querySelector(".deal-row-due")).textContent, "No due date");

  const emptyNode = engine.cards.listNextStepHtml(makeDeal(), { text: "", day: null });
  const emptyLine = required(emptyNode.querySelector(".deal-list-next-step"));
  assert.equal(emptyLine.textContent, "No next step");
  assert.equal(emptyLine.hasAttribute("title"), false);
  assert.equal(emptyNode.querySelector(".deal-row-due"), null);

  engine.state.list.columns.add("step-date");
  const hiddenCaption = engine.cards.listNextStepHtml(deal, { text: "Send LOI", day: "2026-06-12" });
  assert.equal(hiddenCaption.querySelector(".deal-row-due"), null);

  const legacy = fixture({ boardFromEngine: false });
  const overdueDeal = makeDeal({ overdue_since: "2026-06-10", next_step: "Chase review", next_date: "2026-06-10" });
  const legacyNode = legacy.cards.listNextStepHtml(overdueDeal, { text: "Chase review", day: "2026-06-10" });
  const flag = required(legacyNode.querySelector("button.attention-flag"));
  assert.equal(flag.getAttribute("data-open"), "deal-1");
  assert.equal(flag.textContent, "5 days overdue");
  assert.doesNotMatch(legacyNode.textContent ?? "", /5 days late/);
});

test("a late step fills the board pill only when an active deal has no other card pill", () => {
  const deal = makeDeal({ attention: { reason: "Late step" }, card_attention: null });
  assert.deepEqual(boardPill(deal), {
    label: "Late step",
    reason: "A next step is overdue.",
    status: "warn",
    icon: "clock",
  });
  assert.equal(
    boardPill({ ...deal, card_attention: { label: "Reply due", reason: "Unanswered email" } })?.label,
    "Reply due",
  );
  assert.equal(boardPill({ ...deal, operating_state: "parked" })?.label, "Parked");
  assert.equal(boardPill({ ...deal, phase: "Closed" }), null);
  assert.equal(boardPill({ ...deal, attention: { reason: "Invoice overdue" } }), null);
});

test("boardPill and cardHtml render active, parked, selected, lifted, and pending phase states", () => {
  assert.deepEqual(boardPill(makeDeal({ operating_state: "parked", parking_reason: "client_paused" })), {
    label: "Client paused",
    reason: "",
    status: null,
  });
  assert.deepEqual(boardPill(makeDeal({ operating_state: "parked", parking_reason: "other" })), {
    label: "Parked",
    reason: "",
    status: null,
  });
  assert.deepEqual(boardPill(makeDeal({ card_attention: { label: "Reply due", reason: "Email unanswered 2d" } })), {
    label: "Reply due",
    reason: "Email unanswered 2d",
    status: "warn",
    icon: "mail",
  });
  assert.equal(boardPill(makeDeal({ card_attention: null })), null);

  const phaseKey = cellKey("deal-1", "phase");
  const f = fixture({
    paneOn: true,
    selected: "deal-1",
    lifted: "deal-1",
    fieldWrites: {
      [phaseKey]: {
        operationKey: phaseKey,
        status: "pending",
        request: { idempotency_key: "k-1" },
        attempts: 1,
        since: 1,
        reason: null,
        code: null,
        hint: null,
        message: null,
      },
    },
  });
  const active = f.cards.cardHtml(
    makeDeal({
      id: "deal-1",
      name: "Example Clinic — Midtown",
      phase: "Touring",
      owner: "joe",
      card_attention: { label: "Reply due", reason: "Unanswered thread" },
    }),
  );
  assert.equal(active.classList.contains("is-selected"), true);
  assert.equal(active.getAttribute("aria-current"), "true");
  assert.equal(active.getAttribute("draggable"), "true");
  assert.equal(active.getAttribute("tabindex"), "0");
  assert.equal(active.getAttribute("data-phase"), "Touring");
  assert.equal(active.getAttribute("data-pending"), "true");
  assert.equal(active.getAttribute("data-lifted"), "true");
  assert.equal(active.getAttribute("aria-label"), "Example Clinic — Midtown, Touring");
  assert.equal(required(active.querySelector(".v2-avatar")).getAttribute("data-owner-tone"), "1");
  const badge = required(active.querySelector(".deal-board-badge"));
  assert.equal(badge.getAttribute("data-status"), "warn");
  assert.equal(badge.getAttribute("title"), "Unanswered thread");
  assert.ok(badge.querySelector("svg.v2-icon"));
  assert.equal(badge.textContent, "Reply due");

  f.state.paneOn = false;
  const parked = f.cards.cardHtml(
    makeDeal({
      id: "deal-1",
      owner: "dell",
      operating_state: "parked",
      parking_reason: "prospect_never_active",
    }),
  );
  assert.equal(parked.classList.contains("is-selected"), false);
  assert.equal(parked.hasAttribute("aria-current"), false);
  assert.equal(parked.getAttribute("tabindex"), "-1");
  assert.equal(parked.hasAttribute("draggable"), false);
  assert.equal(parked.hasAttribute("data-phase"), false);
  assert.equal(parked.hasAttribute("data-lifted"), false);
  assert.equal(parked.getAttribute("aria-label"), "Example Practice — Northside, Parked");
  assert.equal(required(parked.querySelector(".v2-avatar")).getAttribute("data-owner-tone"), "2");
  assert.equal(required(parked.querySelector(".deal-board-badge")).textContent, "Prospect never active");
});

test("closedDate and closedCardHtml handle invoiced vs closed across tile and row variants", () => {
  assert.equal(
    closedDate({ closed_on: "2026-05-10", invoiced_on: "2026-05-12", phase_at: "2026-05-01" }),
    "2026-05-10",
  );
  assert.equal(closedDate({ closed_on: null, invoiced_on: "2026-05-12", phase_at: "2026-05-01" }), "2026-05-12");
  assert.equal(closedDate({ closed_on: null, invoiced_on: null, phase_at: "2026-05-01" }), "2026-05-01");
  assert.equal(closedDate({}), "");

  const { cards } = fixture();
  const invoicedTile = cards.closedCardHtml(
    makeDeal({ id: "d-inv", name: "Example Dental", phase: "Closed", invoiced_on: "2026-05-12", owner: "dell" }),
    "tile",
  );
  assert.equal(invoicedTile.getAttribute("tabindex"), "-1");
  assert.equal(invoicedTile.hasAttribute("data-shortcut-card"), false);
  assert.equal(invoicedTile.getAttribute("aria-label"), "Example Dental, Invoiced");
  assert.equal(required(invoicedTile.querySelector(".deal-board-badge")).textContent, "Invoiced May 12, 2026");

  const undatedInvoiced = cards.closedCardHtml(
    makeDeal({ id: "d-inv2", name: "Example Lab", phase: "Invoiced", owner: "joe" }),
    "tile",
  );
  assert.equal(required(undatedInvoiced.querySelector(".deal-board-badge")).textContent, "Invoiced");

  const closedRow = cards.closedCardHtml(
    makeDeal({ id: "d-cls", name: "Example Vet", phase: "Closed", closed_on: "2026-04-02", owner: null }),
    "row",
  );
  assert.equal(closedRow.classList.contains("closed-card"), true);
  assert.equal(closedRow.classList.contains("deal-row"), true);
  assert.equal(closedRow.getAttribute("tabindex"), "0");
  assert.equal(closedRow.getAttribute("data-shortcut-card"), "");
  assert.equal(required(closedRow.querySelector(".deal-board-badge")).textContent, "Closed · Apr 2, 2026");
  assert.equal(required(closedRow.querySelector("time")).getAttribute("datetime"), "2026-04-02");
  assert.equal(required(closedRow.querySelector(".owner")).getAttribute("data-unassigned"), "true");
});

test("rowHtml renders parked controls, client portal link, attention label, and list facts", () => {
  const f = fixture({ boardFromEngine: true, nextDealSaves: true });
  f.state.list.columns.add("market");
  f.state.list.columns.add("activity");

  const parkedRow = f.cards.rowHtml(
    makeDeal({
      id: "d-park",
      name: "Example Ortho",
      phase: "Touring",
      owner: "joe",
      operating_state: "parked",
      parking_reason: "client_paused",
      parked_by: "joe",
      client_portal_url: "https://portal.example.test/deal",
      attention: { reason: "Needs check-in" },
      market: "Austin",
      last_touch: null,
    }),
  );
  assert.equal(parkedRow.classList.contains("parked-card"), false);
  assert.equal(parkedRow.getAttribute("data-attention"), "true");
  assert.equal(required(parkedRow.querySelector(".deal-attention-label")).textContent, "Needs attention");
  assert.equal(required(parkedRow.querySelector(".deal-stage")).textContent, "Touring");
  assert.equal(required(parkedRow.querySelector("button[data-revive]")).getAttribute("data-revive"), "d-park");
  const openWebsite = required(parkedRow.querySelector("button[data-open-client-website]"));
  assert.equal(openWebsite.getAttribute("data-open-client-website"), "d-park");
  assert.equal(openWebsite.getAttribute("data-open-client-website-url"), "https://portal.example.test/deal");
  assert.deepEqual(
    [...parkedRow.querySelectorAll(".deal-list-fact")].map((n) => n.textContent),
    ["Market: Austin", "Last activity: Not recorded"],
  );

  const legacy = fixture({ boardFromEngine: false, nextDealSaves: false });
  const legacyParked = legacy.cards.rowHtml(
    makeDeal({
      id: "d-leg",
      operating_state: "parked",
      client_portal_url: "https://portal.example.test/deal",
    }),
  );
  assert.equal(legacyParked.classList.contains("parked-card"), true);
  assert.equal(legacyParked.querySelector("[data-open-client-website]"), null);
});

test("dealListGroups, dealListHtml, and dealListFrame build grouped headers, folded sections, parked and closed groups", () => {
  const d1 = makeDeal({
    id: "d1",
    name: "Beta Clinic",
    owner: "dell",
    market: "Dallas",
    client_id: "c2",
    client_name: "Beta Co",
  });
  const d2 = makeDeal({
    id: "d2",
    name: "Alpha Clinic",
    owner: "joe",
    market: null,
    client_id: null,
    client_name: null,
  });
  const parkedDeal = makeDeal({ id: "d3", name: "Gamma Clinic", operating_state: "parked" });
  const closedDeal = makeDeal({ id: "d4", name: "Delta Clinic", phase: "Closed", closed_on: "2026-06-01" });

  const grouped = {
    columns: [
      { slug: "pending", label: "Pending", deals: [makeDeal({ id: "p1", name: "Pending Deal" })] },
      { slug: "searching", label: "Searching", deals: [d1] },
    ],
    unplaced: [d2],
    parked: [parkedDeal],
  };

  const f = fixture({ closedOpen: true }, { closedCount: 9 });
  f.state.list.columns.add("critical");
  f.state.list.columns.add("market");
  f.state.list.folds.add("searching");
  f.state.list.parkedOpen = true;

  const phaseFrame = f.cards.dealListHtml(grouped, [closedDeal]);
  assert.equal(phaseFrame.getAttribute("data-facts"), "2");
  assert.deepEqual(
    [...phaseFrame.querySelectorAll(".deal-list-head > span")].map((s) => s.textContent),
    ["Deal", "Next step", "Owner", "Next critical date", "Market"],
  );
  const sections = [...phaseFrame.querySelectorAll("section.deal-list-phase")];
  assert.deepEqual(
    sections.map((s) => s.getAttribute("data-column")),
    ["searching", "unplaced", "parked", "closed"],
  );
  assert.equal(required(sections[0]).querySelector("button")?.getAttribute("aria-expanded"), "false");
  assert.equal(required(sections[0]).querySelectorAll("article").length, 0);
  assert.equal(required(sections[1]).querySelector("button")?.getAttribute("aria-expanded"), "true");
  assert.equal(required(sections[1]).querySelectorAll("article").length, 1);
  assert.equal(required(sections[2]).getAttribute("aria-label"), "Parked · 1");
  assert.equal(required(sections[2]).querySelectorAll("article").length, 1);
  assert.equal(required(sections[3]).querySelector("small")?.textContent, "9");
  assert.equal(required(sections[3]).querySelectorAll("article.closed-card").length, 1);

  f.state.list.groupBy = "owner";
  assert.deepEqual(
    f.cards.dealListGroups(grouped).map((g) => [g.slug, g.label, g.deals.length]),
    [
      ["owner:dell", "Dell", 1],
      ["owner:joe", "Joe", 2],
    ],
  );

  f.state.list.groupBy = "market";
  assert.deepEqual(
    f.cards.dealListGroups(grouped).map((g) => [g.slug, g.label]),
    [
      ["market:Dallas", "Dallas"],
      ["market:", "Not recorded"],
    ],
  );

  f.state.list.groupBy = "client";
  assert.deepEqual(
    f.cards.dealListGroups(grouped).map((g) => [g.slug, g.label]),
    [
      ["client:c2", "Beta Co"],
      ["client:", "Not recorded"],
    ],
  );

  f.state.list.groupBy = "phase";
  assert.equal(f.cards.dealListHtml({ ...grouped, unplaced: [] }, null).querySelector('[data-column="closed"]'), null);
  assert.equal(
    f.cards.dealListHtml({ ...grouped, unplaced: [] }, null).querySelector('[data-column="unplaced"]'),
    null,
  );
});
