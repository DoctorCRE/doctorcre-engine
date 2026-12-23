import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { BoardLead } from "../src/ui/js/leads-board-views.ts";
import {
  createLeadsFilterControls,
  emptyFilters,
  type LeadsFilterControlState,
} from "../src/ui/js/leads-filter-controls.ts";
import type { EngagementEntry } from "../src/ui/js/prospect-engagement.ts";
import { id, lead } from "./leads-workspace-fixture.ts";

const generated = "2026-10-01T16:00:00Z";
const html = readFileSync(new URL("../leads.html", import.meta.url), "utf8");

function createHarness() {
  const { document: doc } = new JSDOM(html, { url: "https://example.test/leads?view=list" }).window;
  function find<ElementType extends HTMLElement = HTMLElement>(selector: string) {
    const found = doc.querySelector<ElementType>(selector);
    assert.ok(found, selector);
    return found;
  }
  const state: LeadsFilterControlState<BoardLead> = {
    board: null,
    readFailed: false,
    actor: "example-partner",
    view: "board",
    filters: emptyFilters(),
    selectedId: null,
    detail: null,
    detailId: null,
    pending: null,
    commandFeedback: null,
    connectionFeedback: null,
    writing: false,
    identityReady: true,
    map: null,
  };
  const quietFilter = find<HTMLButtonElement>("#quietFilter");
  const form = doc.createElement("form");
  const reason = doc.createElement("input");
  const activationButton = doc.createElement("button");
  form.append(reason, activationButton);
  const pendingEngagements = new Map<string, EngagementEntry>();
  const calls: string[] = [];
  let group: string | null = null;
  let phone = false;
  let readOnly = false;
  let detailEditable = true;
  const controls = createLeadsFilterControls({
    doc,
    state,
    quietFilter,
    groupLabels: new Map([["engaged", "Engaged"]]),
    getGroup: () => group,
    isPhone: () => phone,
    glyph: () => "",
    followUp: () => undefined,
    foldMarkets: () => calls.push("fold"),
    ownerMark: () => "Unclaimed",
    resetFilters: () => calls.push("reset"),
    showBoard: () => calls.push("board"),
    draftCall: (entry) => calls.push(`draft:${entry.lead.id}`),
    isReadOnly: () => readOnly,
    canEditLead: () => detailEditable,
    leadById: (leadId) => state.board?.leads.find((row) => row.id === leadId),
    activationNode: () => form,
    activationReason: () => reason,
    engagement: {
      get: (clientId) => pendingEngagements.get(clientId),
      values: () => [...pendingEngagements.values()],
    },
    refresh: () => calls.push("retry"),
    executePending: () => calls.push("pending"),
    executeEngagement: (request) => calls.push(`engagement:${request?.client_id}`),
  });
  return {
    doc,
    find,
    state,
    controls,
    quietFilter,
    reason,
    activationButton,
    pendingEngagements,
    calls,
    setGroup: (value: string | null) => {
      group = value;
    },
    setPhone: () => {
      phone = true;
    },
    setReadOnly: (value: boolean) => {
      readOnly = value;
    },
    setDetailEditable: (value: boolean) => {
      detailEditable = value;
    },
  };
}

test("filter options clear stale owner and market after load and retain the group's active filters", () => {
  const { controls, state, setGroup } = createHarness();
  const rows = [
    lead(1, { owner: "dell" }),
    lead(2, { owner: "joe", city: "Mobile", state: "AL", specialty: "Ortho" }),
    lead(3, { owner: "excluded", suppressed: true }),
  ];
  Object.assign(state.filters, { owner: "example-partner", market: "Old Market", specialty: "Other" });
  controls.filterOptions([]);
  assert.equal(state.filters.owner, "example-partner");
  assert.equal(state.filters.market, "Old Market");
  state.board = { generated_at: generated, leads: rows };
  assert.deepEqual(controls.filterOptions(rows), {
    owners: ["joe", "dell"],
    markets: ["Mobile, AL", "Pensacola, FL"],
    specialties: ["Dental", "Ortho", "Other"],
  });
  assert.equal(state.filters.owner, "");
  assert.equal(state.filters.market, "");
  setGroup("engaged");
  Object.assign(state.filters, { owner: "example-partner", market: "Old Market" });
  const { owners, markets } = controls.filterOptions(rows);
  assert.deepEqual(owners, ["joe", "dell", "example-partner"]);
  assert.deepEqual(markets, ["Mobile, AL", "Old Market", "Pensacola, FL"]);
  assert.equal(state.filters.owner, "example-partner");
  assert.equal(state.filters.market, "Old Market");
  state.filters.owner = "unclaimed";
  controls.filterOptions(rows);
  assert.equal(state.filters.owner, "unclaimed");
});

test("market and owner controls paint the selected options, counts and empty message", () => {
  const { find, state, controls, calls } = createHarness();
  const rows = [lead(1, { owner: "joe" }), lead(2, { owner: "dell" })];
  state.board = { generated_at: generated, leads: rows };
  Object.assign(state.filters, { owner: "joe", market: "Pensacola, FL", specialty: "Dental" });
  const { owners, markets, specialties } = controls.filterOptions(rows);
  controls.paintMarketFilters(rows, owners, markets, specialties);
  assert.equal(find("#ownerScope [data-owner=joe]").textContent, "Joe");
  assert.equal(find("#ownerScope [data-owner=joe]").getAttribute("aria-pressed"), "true");
  assert.equal(find("#ownerScope [data-owner=dell]").getAttribute("aria-pressed"), "false");
  assert.equal(find("#ownerScope [data-owner=unclaimed]").textContent, "Unclaimed");
  assert.equal(find<HTMLSelectElement>("#marketFilter").value, "Pensacola, FL");
  assert.equal(find<HTMLSelectElement>("#specialtyFilter").value, "Dental");
  assert.equal(find("#clearMarket").hidden, false);
  assert.equal(find("#marketCounts [data-market]").getAttribute("aria-pressed"), "true");
  assert.equal(find("#marketCounts .v2-count").textContent, "1");
  assert.deepEqual(calls, ["fold"]);
  state.filters.market = "";
  controls.paintMarketFilters([], owners, markets, specialties);
  assert.equal(find("#clearMarket").hidden, true);
  assert.equal(find("#marketCounts .empty").textContent, "No leads in these markets");
});

test("filter chips mark the trigger as pressed and label each removal button", () => {
  const { doc, find, state, controls, setGroup } = createHarness();
  controls.paintFilterChips();
  assert.equal(find("#leadFilter").getAttribute("aria-pressed"), "false");
  assert.equal(find("#leadChips").childElementCount, 0);
  setGroup("engaged");
  Object.assign(state.filters, {
    market: "Pensacola, FL",
    specialty: "Dental",
    stage: "qualified",
    reachability: "research",
  });
  controls.paintFilterChips();
  assert.equal(find("#leadFilter").getAttribute("aria-pressed"), "true");
  assert.deepEqual(
    [...doc.querySelectorAll("#leadChips .v2-chip button")].map((button) => [
      button.getAttribute("data-chip"),
      button.getAttribute("aria-label"),
    ]),
    [
      ["group", "Remove filter: Engaged"],
      ["market", "Remove filter: Pensacola, FL"],
      ["specialty", "Remove filter: Dental"],
      ["stage", "Remove filter: Qualified"],
      ["reachability", "Remove filter: Research"],
    ],
  );
  state.filters.reachability = "reachable";
  controls.paintFilterChips();
  assert.equal(find("[data-chip=reachability]").getAttribute("aria-label"), "Remove filter: Reachable");
});

test("freshness keeps the snapshot time through a failed refresh and shows search time separately", () => {
  const { find, state, controls } = createHarness();
  const updated = find<HTMLTimeElement>("#boardUpdated");
  const search = find("#searchUpdated");
  controls.paintBoardFreshness();
  assert.equal(updated.textContent, "Updating…");
  assert.equal(updated.dateTime, "");
  state.readFailed = true;
  controls.paintBoardFreshness();
  assert.equal(updated.textContent, "Unavailable");
  state.board = { generated_at: generated, last_search_at: "2026-10-01T14:00:00Z", leads: [] };
  controls.paintBoardFreshness();
  assert.match(updated.textContent, /^Updated 11:00\sAM$/);
  assert.equal(updated.dateTime, generated);
  assert.match(search.textContent, /^New-lead search Oct 1, (?:2026, )?9:00\sAM$/);
  delete state.board.last_search_at;
  controls.paintBoardFreshness();
  assert.equal(search.textContent, "");
});

test("Needs attention announces counts and can be cleared while its count is unavailable", () => {
  const { controls, state, quietFilter } = createHarness();
  controls.paintQuietFilter(null);
  assert.equal(quietFilter.disabled, true);
  assert.equal(quietFilter.getAttribute("aria-label"), "Needs attention");
  assert.equal(quietFilter.getAttribute("aria-pressed"), "false");
  state.filters.quiet = true;
  controls.paintQuietFilter(null);
  assert.equal(quietFilter.disabled, false);
  assert.equal(quietFilter.getAttribute("aria-pressed"), "true");
  controls.paintQuietFilter(0);
  assert.equal(quietFilter.getAttribute("aria-label"), "Needs attention, 0");
  assert.equal(quietFilter.querySelector(".v2-count")?.textContent, "0");
  assert.equal(quietFilter.querySelector("[data-status=warn]")?.getAttribute("aria-hidden"), "true");
});

test("reachability hides for a single classification unless a filter is selected", () => {
  const { find, state, controls } = createHarness();
  const reachable = lead(1, { owner: "joe", reachability: { classification: "reachable" } });
  const research = lead(2, { owner: "dell", reachability: { classification: "research" } });
  const select = find<HTMLSelectElement>("#reachabilityFilter");
  const field = select.parentElement;
  assert.ok(field);
  controls.paintReachabilityFilter([reachable]);
  assert.equal(field.hidden, true);
  controls.paintReachabilityFilter([research]);
  assert.equal(field.hidden, true);
  controls.paintReachabilityFilter([research, reachable]);
  assert.equal(field.hidden, false);
  state.filters.owner = "joe";
  controls.paintReachabilityFilter([research, reachable]);
  assert.equal(field.hidden, true);
  state.filters.reachability = "research";
  controls.paintReachabilityFilter([research, reachable]);
  assert.equal(field.hidden, false);
  assert.equal(select.value, "research");
});

test("stage options count results with the other filters applied once data is ready", () => {
  const { find, state, controls } = createHarness();
  Object.assign(state.filters, { stage: "qualified", owner: "joe" });
  const rows = [lead(1, { owner: "joe" }), lead(2, { owner: "joe", stage: "qualified" }), lead(3, { owner: "dell" })];
  controls.paintStageFilter(rows, false);
  assert.equal(find("#stageFilter option[value='']").textContent, "All stages");
  assert.equal(find("#stageFilter option[value=qualified]").textContent, "Qualified");
  controls.paintStageFilter(rows, true);
  assert.equal(find<HTMLSelectElement>("#stageFilter").value, "qualified");
  assert.equal(find("#stageFilter option[value='']").textContent, "All stages · 2");
  assert.equal(find("#stageFilter option[value=new]").textContent, "New · 1");
  assert.equal(find("#stageFilter option[value=qualified]").textContent, "Qualified · 1");
});

test("the view toggle presses List on phones, retains Call list and hides for a group", () => {
  const { find, state, controls, setPhone, setGroup } = createHarness();
  const pressed = () => find("#leadView [aria-pressed=true]").dataset.leadView;
  controls.paintViewToggle();
  assert.equal(pressed(), "board");
  assert.equal(find("#leadView").hidden, false);
  setPhone();
  controls.paintViewToggle();
  assert.equal(pressed(), "list");
  state.view = "calls";
  controls.paintViewToggle();
  assert.equal(pressed(), "calls");
  setGroup("engaged");
  controls.paintViewToggle();
  assert.equal(find("#leadView").hidden, true);
});

test("the call list keeps scroll and delegates its opener for the scoped suggestions", () => {
  const { find, state, controls, calls, setGroup } = createHarness();
  const rows = [lead(1), lead(2)];
  state.board = {
    generated_at: generated,
    leads: rows,
    suggested_targets: rows.map((row) => ({ lead_id: row.id, reason_summary: "Synthetic timing" })),
  };
  assert.equal(
    controls.scopedCalls(rows, () => true),
    null,
  );
  state.view = "calls";
  state.filters.quiet = true;
  const entries = controls.scopedCalls(rows, (row) => row.id === id(2));
  assert.ok(entries);
  assert.deepEqual(
    entries.map(({ lead: row }) => row.id),
    [id(2)],
  );
  controls.paintCalls(entries);
  const before = find(".lead-calls");
  before.scrollTop = 72;
  controls.paintCalls(entries);
  assert.equal(find("#leadBoard").dataset.view, "calls");
  assert.equal(find(".lead-calls").scrollTop, 72);
  find("[data-draft-opener]").click();
  assert.deepEqual(calls, [`draft:${id(2)}`]);
  setGroup("engaged");
  assert.equal(
    controls.scopedCalls(rows, () => true),
    null,
  );
});

test("write controls honor readiness, pending writes, read-only sessions and record versions", () => {
  const { find, state, controls, setReadOnly, setDetailEditable, reason, activationButton } = createHarness();
  const row = lead(1);
  state.board = { generated_at: generated, leads: [row] };
  find("#leadBoard").innerHTML =
    `<button data-claim="${row.id}"></button><button data-claim="missing"></button><button data-draft-opener></button>`;
  find("#detailBody").innerHTML = '<button id="detailStage"></button><p id="leadReadOnly"></p>';
  find("#leadPaneActions").innerHTML = "<button data-not-fit></button>";
  const disabled = (selector: string) => find<HTMLButtonElement>(selector).disabled;
  const writable = `#leadBoard [data-claim="${row.id}"]`;
  controls.paintWriteControls();
  assert.equal(disabled(writable), false);
  assert.equal(disabled("[data-claim=missing]"), true);
  assert.equal(disabled("#detailStage"), false);
  assert.equal(activationButton.disabled, false);
  for (const fields of [
    { identityReady: false },
    { writing: true },
    { pending: { kind: "claim", lead: row } },
  ] as const) {
    Object.assign(state, { identityReady: true, writing: false, pending: null }, fields);
    controls.paintWriteControls();
    assert.equal(disabled(writable), true);
    assert.equal(disabled("[data-draft-opener]"), true);
    assert.equal(disabled("#detailStage"), true);
    assert.equal(disabled("#checkDetailPending"), state.writing);
  }
  state.pending = null;
  setReadOnly(true);
  controls.paintWriteControls();
  assert.equal(disabled(writable), true);
  assert.equal(disabled("#detailStage"), true);
  setReadOnly(false);
  setDetailEditable(false);
  controls.paintWriteControls();
  assert.equal(disabled(writable), false);
  assert.equal(disabled("#detailStage"), true);
  assert.equal(disabled("[data-not-fit]"), true);
  assert.equal(find("#leadReadOnly").hidden, false);
  assert.equal(reason.disabled, true);
  assert.equal(activationButton.disabled, true);
});

test("command feedback shows pending actions, live callbacks, and skipped-lead counts", () => {
  const { find, state, controls, calls, reason, activationButton, pendingEngagements } = createHarness();
  const clientId = id(100);
  const row = lead(1, { prospect_client_id: clientId });
  state.board = { generated_at: generated, leads: [row], left_out: 1 };
  state.detail = row;
  state.detailId = row.id;
  state.pending = { kind: "claim", lead: row };
  const request = {
    client_id: clientId,
    idempotency_key: id(200),
    reason: "Synthetic reason",
    status: "active",
    base_version: 1,
  };
  pendingEngagements.set(clientId, { request, attempted: true, sending: false });
  pendingEngagements.set(id(101), { request: { ...request, client_id: id(101) }, attempted: true, sending: true });
  find("#leadDetail").setAttribute("open", "");
  const box = find("#leadBoardError");
  controls.paintCommandFeedback();
  assert.equal(box.hidden, false);
  assert.match(
    box.textContent,
    /Confirmation pending Check outcome · Dr\. Example 1: Confirmation pending Check outcome · Prospect:/,
  );
  assert.match(box.textContent, /1 lead couldn't be shown$/);
  assert.equal(find("#leadDetailRecovery").hidden, false);
  assert.equal(find<HTMLButtonElement>(`[data-check-engagement="${id(101)}"]`).disabled, true);
  find("#checkPending").click();
  find(`[data-check-engagement="${clientId}"]`).click();
  assert.deepEqual(calls, ["pending", `engagement:${clientId}`]);
  assert.equal(reason.readOnly, true);
  assert.equal(reason.value, "Synthetic reason");
  assert.equal(activationButton.textContent, "Check outcome");

  state.board.left_out = 2;
  state.pending = { kind: "stage", lead: row };
  state.writing = true;
  find("#stageDialog").setAttribute("open", "");
  find("#stageQuestions").append(find("#stageQuestions").ownerDocument.createElement("textarea"));
  controls.paintCommandFeedback();
  assert.match(box.textContent, /2 leads couldn't be shown$/);
  assert.equal(find("#leadDetailRecovery").hidden, true);
  assert.equal(find("#saveStage").textContent, "Check outcome");
  assert.equal(find<HTMLButtonElement>("#saveStage").disabled, true);
  assert.equal(find<HTMLTextAreaElement>("#stageQuestions textarea").disabled, true);
});

test("connection feedback preserves the sign-in return path and retries failed reads", () => {
  const { doc, find, state, controls, calls } = createHarness();
  const box = find("#leadBoardError");
  controls.paintCommandFeedback();
  assert.equal(box.hidden, true);
  state.actor = null;
  state.readFailed = true;
  state.connectionFeedback = "Sign-in required";
  controls.paintCommandFeedback();
  assert.equal(box.hidden, false);
  assert.equal(find("#leadBoardError a").getAttribute("href"), "/auth/login?return_to=%2Fleads%3Fview%3Dlist");
  assert.equal(doc.getElementById("retryLeadRead"), null);
  state.connectionFeedback = "Reconnecting";
  state.commandFeedback = "Could not save";
  controls.paintCommandFeedback();
  assert.match(box.textContent, /^Could not save · Reconnecting Retry$/);
  assert.equal(box.querySelector("a"), null);
  find("#retryLeadRead").click();
  assert.deepEqual(calls, ["retry"]);
});
