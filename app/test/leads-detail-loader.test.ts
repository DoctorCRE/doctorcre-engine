import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { BoardLead, FocusIdentity } from "../src/ui/js/leads-board-views.ts";
import {
  createLeadsDetailLoader,
  detailRead,
  historyKinds,
  historyTail,
  type LeadsDetailLoaderState,
  type LinkedStepRead,
} from "../src/ui/js/leads-detail-loader.ts";
import type { DetailIntent, DetailLead } from "../src/ui/js/leads-detail-views.ts";
import { id, lead } from "./leads-workspace-fixture.ts";

const html = readFileSync(new URL("../leads.html", import.meta.url), "utf8");

if (typeof globalThis.CSS === "undefined") {
  Object.defineProperty(globalThis, "CSS", {
    configurable: true,
    value: {
      escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "\\$&"),
    },
  });
}

function isDetailLead(value: unknown): value is DetailLead {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "correspondence" in value &&
    Array.isArray(value.correspondence) &&
    "stage_history" in value &&
    Array.isArray(value.stage_history)
  );
}

function detailLead(n: number, fields: Partial<DetailLead> = {}): DetailLead {
  return {
    ...lead(n),
    revision: `rev-${n}`,
    correspondence: [],
    stage_history: [],
    ...fields,
  };
}

function createHarness(
  options: {
    leads?: BoardLead[];
    state?: Partial<LeadsDetailLoaderState<DetailLead>>;
    detailMode?: string | null;
    linkedLeadId?: string | null;
    stepId?: string | null;
    listView?: boolean;
    readOnly?: boolean;
    hasResearchView?: boolean;
    canEdit?: (lead: DetailLead | null | undefined) => boolean;
    getLeadDetail?: (
      lead: { id: string },
      cursors?: { correspondence_cursor?: unknown; stage_history_cursor?: unknown },
    ) => Promise<unknown>;
    acknowledgeLeadEmail?: (lead: { id: string }, key: string, actor: string) => Promise<Record<string, unknown>>;
    loadLinkedStep?: (step: string) => Promise<LinkedStepRead>;
    createBudget?: () => () => number;
    paintDetailHook?: (detail: DetailLead, intent?: DetailIntent | null) => void;
    authorizationFailure?: (error: unknown) => boolean;
  } = {},
) {
  const domWindow = new JSDOM(html, { url: "https://example.test/leads" }).window;
  const doc = domWindow.document;

  function find<E extends HTMLElement = HTMLElement>(selector: string): E {
    const found = doc.querySelector<E>(selector);
    assert.ok(found, selector);
    return found;
  }

  const dialog = find<HTMLDialogElement>("#leadDetail");
  // JSDOM does not implement HTMLDialogElement.prototype.show/close; provide faithful open-attribute behavior.
  let dialogOpen = false;
  Object.defineProperty(dialog, "open", {
    configurable: true,
    get: () => dialogOpen,
    set: (value: boolean) => {
      dialogOpen = Boolean(value);
      if (dialogOpen) dialog.setAttribute("open", "");
      else dialog.removeAttribute("open");
    },
  });
  dialog.show = () => {
    dialogOpen = true;
    dialog.setAttribute("open", "");
  };
  dialog.showModal = () => {
    dialogOpen = true;
    dialog.setAttribute("open", "");
  };
  dialog.close = () => {
    dialogOpen = false;
    dialog.removeAttribute("open");
  };

  find("#detailTitle").tabIndex = -1;

  const boardLeads = options.leads ?? [lead(1), lead(2)];
  const emailAcknowledgements = new Map<string, symbol | "cleared">();
  type MutableLoaderState = {
    -readonly [K in keyof LeadsDetailLoaderState<DetailLead>]: LeadsDetailLoaderState<DetailLead>[K];
  };
  const state: MutableLoaderState = {
    identityReady: true,
    actor: "joe",
    drag: null,
    detailEpoch: 0,
    historyRequest: null,
    historyError: null,
    selectedId: null,
    detail: null,
    detailId: null,
    resumeDetail: null,
    trigger: null,
    ...options.state,
  };

  let detailMode: string | null = options.detailMode ?? null;
  let linkedLeadId: string | null = options.linkedLeadId ?? null;
  let listViewFlag = options.listView ?? false;
  let readOnlyFlag = options.readOnly ?? false;
  let researchViewFlag = options.hasResearchView ?? false;

  const calls: string[] = [];
  const detailCalls: { lead: { id: string }; cursors?: Record<string, unknown> }[] = [];
  const ackCalls: { id: string; key: string; actor: string }[] = [];
  const paintDetailCalls: { detail: DetailLead; intent: DetailIntent | null | undefined }[] = [];
  const urlCalls: { id: string | null; mode: string | null; options?: { replace?: boolean } }[] = [];
  const failures: { operation: string; error: unknown }[] = [];
  const authFailures: unknown[] = [];
  const docReads: { method: string; payload: unknown; args: unknown[] }[] = [];
  const docSelections: { kind: string | null; id: string | null }[] = [];

  const loader = createLeadsDetailLoader<BoardLead, DetailLead>({
    doc,
    state,
    client: {
      getLeadDetail: async (target, cursors) => {
        detailCalls.push({ lead: target, ...(cursors ? { cursors } : {}) });
        if (options.getLeadDetail) return options.getLeadDetail(target, cursors);
        return { detail: detailLead(1, { id: target.id }) };
      },
      acknowledgeLeadEmail: async (target, key, actor) => {
        ackCalls.push({ id: target.id, key, actor });
        if (options.acknowledgeLeadEmail) return options.acknowledgeLeadEmail(target, key, actor);
        return { lead_id: target.id };
      },
    },
    emailAcknowledgements,
    getDetailMode: () => detailMode,
    getLinkedLeadId: () => linkedLeadId,
    stepId: options.stepId ?? null,
    leadById: (leadId) => boardLeads.find((row) => row.id === leadId),
    canEditLead: (target): target is DetailLead =>
      Boolean(target) && (options.canEdit ? options.canEdit(target) : true),
    validateLeadDetail: (value, expectedId) => {
      assert.ok(isDetailLead(value));
      assert.equal(value.id, expectedId);
      return value;
    },
    render: () => calls.push("render"),
    paintDetail: (detail, intent) => {
      paintDetailCalls.push({ detail, intent });
      options.paintDetailHook?.(detail, intent);
    },
    paintDetailFollowUp: () => calls.push("paintDetailFollowUp"),
    paintPaneActions: (detail) => calls.push(`paintPaneActions:${detail?.id ?? "null"}`),
    paintPaneDoc: (detail) => calls.push(`paintPaneDoc:${detail?.id ?? "null"}`),
    clearGuidance: () => calls.push("clearGuidance"),
    hasResearchView: () => researchViewFlag,
    closeInquiries: () => calls.push("closeInquiries"),
    setLeadUrl: (leadId, mode, opts) => {
      urlCalls.push({ id: leadId, mode, ...(opts ? { options: opts } : {}) });
    },
    openDetailDialog: (mode) => {
      detailMode = mode;
      dialog.show();
      calls.push(`openDetailDialog:${mode}`);
    },
    closeDetailSilently: () => {
      dialog.close();
      calls.push("closeDetailSilently");
    },
    listView: () => listViewFlag,
    refreshReopenLastRecord: () => calls.push("refreshReopenLastRecord"),
    authorizationFailure: (error) => {
      authFailures.push(error);
      return options.authorizationFailure ? options.authorizationFailure(error) : false;
    },
    reportLeadFailure: (operation, error) => {
      failures.push({ operation, error });
    },
    isReadOnly: () => readOnlyFlag,
    ...(options.loadLinkedStep ? { loadLinkedStep: options.loadLinkedStep } : {}),
    ...(options.createBudget ? { createBudget: options.createBudget } : {}),
    publishDocRead: (method, payload, args = []) => {
      docReads.push({ method, payload, args });
      return true;
    },
    selectDocRecord: (kind, recordId) => {
      docSelections.push({ kind, id: recordId });
    },
  });

  return {
    domWindow,
    doc,
    find,
    dialog,
    state,
    emailAcknowledgements,
    loader,
    calls,
    detailCalls,
    ackCalls,
    paintDetailCalls,
    urlCalls,
    failures,
    authFailures,
    docReads,
    docSelections,
    setDetailMode: (next: string | null) => {
      detailMode = next;
    },
    setLinkedLeadId: (next: string | null) => {
      linkedLeadId = next;
    },
    setListView: (next: boolean) => {
      listViewFlag = next;
    },
    setReadOnly: (next: boolean) => {
      readOnlyFlag = next;
    },
    setHasResearchView: (next: boolean) => {
      researchViewFlag = next;
    },
  };
}

test("appendHistory deduplicates correspondence and stage_history rows and enforces cursor advancement", () => {
  const { loader } = createHarness();
  const base = detailLead(1, {
    correspondence: [
      { id: id(600), kind: "email_in", occurred_at: "2026-10-02T10:00:00Z", summary: "First" },
      { id: id(601), kind: "email_in", occurred_at: "2026-10-01T10:00:00Z", summary: "Second" },
    ],
    correspondence_page: { has_more: true, next_cursor: "c1" },
    stage_history: [{ event_id: id(500), occurred_at: "2026-10-02T10:00:00Z", stage: "engaged" }],
    stage_history_page: { has_more: true, next_cursor: "s1" },
  });

  const mergedCorr = loader.appendHistory(
    base,
    detailLead(1, {
      correspondence: [
        { id: id(601), kind: "email_in", occurred_at: "2026-10-01T10:00:00Z", summary: "Second updated" },
        { id: id(602), kind: "meeting", occurred_at: "2026-09-30T10:00:00Z", summary: "Third" },
      ],
      correspondence_page: { has_more: true, next_cursor: "c2" },
    }),
    "correspondence",
  );
  assert.deepEqual(
    mergedCorr.correspondence.map((entry) => [entry.id, entry.summary]),
    [
      [id(600), "First"],
      [id(601), "Second updated"],
      [id(602), "Third"],
    ],
  );
  assert.deepEqual(mergedCorr.correspondence_page, { has_more: true, next_cursor: "c2" });

  const mergedStage = loader.appendHistory(
    base,
    detailLead(1, {
      stage_history: [
        { event_id: id(500), occurred_at: "2026-10-02T10:00:00Z", stage: "engaged", reason: "Updated" },
        { event_id: id(501), occurred_at: "2026-09-29T10:00:00Z", stage: "new" },
      ],
      stage_history_page: { has_more: false, next_cursor: null },
    }),
    "stage_history",
  );
  assert.deepEqual(
    mergedStage.stage_history.map((entry) => [entry.event_id, entry.reason ?? null]),
    [
      [id(500), "Updated"],
      [id(501), null],
    ],
  );
  assert.deepEqual(mergedStage.stage_history_page, { has_more: false, next_cursor: null });

  assert.throws(() => loader.appendHistory(base, detailLead(1), "correspondence"), /History did not advance/);
  assert.throws(
    () =>
      loader.appendHistory(
        base,
        detailLead(1, {
          correspondence: [{ id: id(603), kind: "email_in", occurred_at: "2026-09-28T10:00:00Z" }],
          correspondence_page: { has_more: true, next_cursor: "c1" },
        }),
        "correspondence",
      ),
    /History did not advance/,
  );
  assert.throws(
    () =>
      loader.appendHistory(
        base,
        detailLead(1, {
          correspondence: [{ id: id(601), kind: "email_in", occurred_at: "2026-10-01T10:00:00Z" }],
          correspondence_page: { has_more: true, next_cursor: "c2" },
        }),
        "correspondence",
      ),
    /History did not advance/,
  );

  // When has_more is false, receiving only existing rows closes pagination cleanly.
  const finished = loader.appendHistory(
    base,
    detailLead(1, {
      correspondence: [{ id: id(601), kind: "email_in", occurred_at: "2026-10-01T10:00:00Z" }],
      correspondence_page: { has_more: false },
    }),
    "correspondence",
  );
  assert.equal(finished.correspondence.length, 2);
  assert.deepEqual(finished.correspondence_page, { has_more: false });
});

test("readHistoryPage appends pages, ignores stale epochs, records errors, and handles authorization failures", async () => {
  const initial = detailLead(1, {
    correspondence: [{ id: id(600), kind: "email_in", occurred_at: "2026-10-02T10:00:00Z", summary: "First" }],
    correspondence_page: { has_more: true, next_cursor: "c1" },
  });
  let nextResponse: () => Promise<unknown> = async () => ({
    detail: detailLead(1, {
      correspondence: [{ id: id(601), kind: "email_in", occurred_at: "2026-10-01T10:00:00Z", summary: "Older" }],
      correspondence_page: { has_more: false },
    }),
  });
  let denyAuth = false;
  const { loader, state, dialog, detailCalls, paintDetailCalls, authFailures } = createHarness({
    state: { detailEpoch: 2, detailId: id(1), detail: initial },
    getLeadDetail: () => nextResponse(),
    authorizationFailure: () => denyAuth,
  });
  dialog.show();

  loader.loadHistory("unknown");
  assert.equal(state.historyRequest, null);

  const waitHistory = async () => {
    const request = state.historyRequest;
    assert.ok(request?.done);
    await request.done;
  };

  loader.loadHistory("correspondence");
  await waitHistory();
  assert.equal(state.historyRequest, null);
  assert.equal(state.historyError, null);
  assert.equal(state.detail?.correspondence.length, 2);
  assert.deepEqual(detailCalls[0]?.cursors, { correspondence_cursor: "c1" });
  assert.equal(paintDetailCalls.length, 2);

  // Stale epoch is ignored without updating state.detail.
  const second = detailLead(1, {
    correspondence: [{ id: id(600), kind: "email_in", occurred_at: "2026-10-02T10:00:00Z" }],
    correspondence_page: { has_more: true, next_cursor: "c2" },
  });
  state.detail = second;
  nextResponse = async () => {
    state.detailEpoch += 1;
    return {
      detail: detailLead(1, {
        correspondence: [{ id: id(609), kind: "email_in", occurred_at: "2026-09-25T10:00:00Z" }],
        correspondence_page: { has_more: false },
      }),
    };
  };
  loader.loadHistory("correspondence");
  await waitHistory();
  assert.equal(state.detail, second);
  assert.equal(state.historyRequest, null);

  // Non-auth error sets state.historyError for the failed kind.
  nextResponse = async () => {
    throw Object.assign(new Error("boom"), { code: "network_error" });
  };
  loader.loadHistory("correspondence");
  await waitHistory();
  assert.deepEqual(state.historyError, { kind: "correspondence" });

  // Authorization failure suppresses state.historyError.
  state.historyError = null;
  denyAuth = true;
  nextResponse = async () => {
    throw Object.assign(new Error("Sign-in required"), { status: 401, code: "not_authenticated" });
  };
  loader.loadHistory("correspondence");
  await waitHistory();
  assert.equal(authFailures.length, 2);
  assert.equal(state.historyError, null);

  // Missing or ineligible detail closes the dialog and clears state.detail.
  denyAuth = false;
  nextResponse = async () => ({ detail: detailLead(1, { suppressed: true }) });
  loader.loadHistory("correspondence");
  await waitHistory();
  assert.equal(state.detail, null);
  assert.equal(dialog.open, false);
});

test("acknowledgeDrawerEmail honors editability, flag, readOnly, duplicate guard, and restores on failure", async () => {
  let editable = true;
  let shouldThrow = false;
  let responseId = id(1);
  const { loader, state, emailAcknowledgements, ackCalls, calls, failures, setReadOnly } = createHarness({
    canEdit: () => editable,
    acknowledgeLeadEmail: async () => {
      if (shouldThrow) throw new Error("write failed");
      return { lead_id: responseId };
    },
  });
  const mailLead = detailLead(1, { new_from_email: true });

  // Guards: not editable, no new_from_email, readOnly, already acknowledged.
  editable = false;
  await loader.acknowledgeDrawerEmail(mailLead, "joe");
  assert.equal(ackCalls.length, 0);

  editable = true;
  await loader.acknowledgeDrawerEmail(detailLead(1, { new_from_email: false }), "joe");
  assert.equal(ackCalls.length, 0);

  setReadOnly(true);
  await loader.acknowledgeDrawerEmail(mailLead, "joe");
  assert.equal(ackCalls.length, 0);
  setReadOnly(false);

  emailAcknowledgements.set(mailLead.id, "cleared");
  await loader.acknowledgeDrawerEmail(mailLead, "joe");
  assert.equal(ackCalls.length, 0);
  emailAcknowledgements.clear();

  // Failure restores emailAcknowledgements and reports failure; drawerEmailAttempted prevents retry until next open.
  shouldThrow = true;
  await loader.acknowledgeDrawerEmail(mailLead, "joe");
  assert.equal(ackCalls.length, 1);
  assert.equal(emailAcknowledgements.has(mailLead.id), false);
  assert.equal(failures.length, 1);
  assert.equal(failures[0]?.operation, "acknowledge email");

  shouldThrow = false;
  await loader.acknowledgeDrawerEmail(mailLead, "joe");
  assert.equal(ackCalls.length, 1);

  // Opening a fresh lead resets drawerEmailAttempted so acknowledgement can run and clear the badge.
  const fresh = createHarness({
    acknowledgeLeadEmail: async () => ({ lead_id: responseId }),
  });
  responseId = id(99);
  await fresh.loader.acknowledgeDrawerEmail(mailLead, "joe");
  assert.equal(fresh.emailAcknowledgements.has(mailLead.id), false);
  assert.equal(fresh.calls.includes("render"), false);

  // Successful acknowledgement marks cleared and renders unless dragging.
  const ok = createHarness();
  await ok.loader.acknowledgeDrawerEmail(mailLead, "joe");
  assert.equal(ok.emailAcknowledgements.get(mailLead.id), "cleared");
  assert.deepEqual(ok.calls, ["render"]);

  // clearEmailBadge skips render while dragging.
  state.drag = id(2);
  calls.length = 0;
  loader.clearEmailBadge(id(2));
  assert.equal(emailAcknowledgements.get(id(2)), "cleared");
  assert.deepEqual(calls, []);
});

test("missingLeadHistory and clearResolvedHistoryError evaluate history tails, linked email, and resolved errors", () => {
  const { loader, state } = createHarness();
  assert.deepEqual(historyKinds, ["correspondence", "stage_history"]);

  const existing = detailLead(1, {
    correspondence: [
      { id: id(600), kind: "email_in", occurred_at: "2026-10-02T10:00:00Z" },
      { id: id(601), kind: "email_in", occurred_at: "2026-10-01T10:00:00Z" },
    ],
    stage_history: [{ event_id: id(500), occurred_at: "2026-10-01T10:00:00Z", stage: "engaged" }],
  });
  assert.equal(historyTail(existing, "correspondence"), id(601));
  assert.equal(historyTail(existing, "stage_history"), id(500));
  state.detail = existing;

  const partial = detailLead(1, {
    correspondence: [{ id: id(600), kind: "email_in", occurred_at: "2026-10-02T10:00:00Z" }],
    correspondence_page: { has_more: true, next_cursor: "c1" },
    stage_history: [],
    stage_history_page: { has_more: true, next_cursor: "s1" },
  });

  // In-place refresh (open: false) restores the previous state.detail tail.
  assert.equal(
    loader.missingLeadHistory(partial, { open: false, intent: null, searchOlderEmail: false, email: null }),
    "correspondence",
  );
  // Fresh open (open: true) ignores prior state.detail tail unless intent or searchOlderEmail asks for it.
  assert.equal(
    loader.missingLeadHistory(partial, { open: true, intent: null, searchOlderEmail: false, email: null }),
    undefined,
  );
  assert.equal(
    loader.missingLeadHistory(partial, {
      open: true,
      intent: { actor: "joe", id: id(1), scroll: 0, expanded: [], historyTails: { stage_history: id(500) } },
      searchOlderEmail: false,
      email: null,
    }),
    "stage_history",
  );
  assert.equal(
    loader.missingLeadHistory(partial, { open: true, intent: null, searchOlderEmail: true, email: id(699) }),
    "correspondence",
  );

  state.historyError = { kind: "correspondence" };
  loader.clearResolvedHistoryError(partial);
  assert.deepEqual(state.historyError, { kind: "correspondence" });

  loader.clearResolvedHistoryError(detailLead(1, { correspondence_page: { has_more: false } }));
  assert.equal(state.historyError, null);
});

test("readDetail handles loading state, resolvedDetail shortcut, linked step merge, and focus restoration", async () => {
  const stepUuid = id(777);
  const emailUuid = id(605);
  const resolved = detailLead(1, {
    party_id: id(101),
    new_from_email: true,
    correspondence: [{ id: emailUuid, kind: "email_in", occurred_at: "2026-10-01T10:00:00Z", summary: "Linked" }],
  });

  let scrolledIntoView: unknown = null;
  let linkedFocused = false;
  let emailSummaryFocused = false;

  const {
    doc,
    find,
    state,
    loader,
    calls,
    detailCalls,
    ackCalls,
    urlCalls,
    paintDetailCalls,
    docReads,
    docSelections,
    setLinkedLeadId,
    setHasResearchView,
  } = createHarness({
    stepId: stepUuid,
    loadLinkedStep: async (step) => {
      assert.equal(step, stepUuid);
      return { focused_step: { id: stepUuid, party_id: id(101), what: "Call Dr. Example 1" } };
    },
    paintDetailHook: (detail) => {
      const body = find("#detailBody");
      body.innerHTML = `<div data-linked-entry tabindex="-1"></div><div class="correspondence"><details data-entry-key="${emailUuid}"><summary tabindex="0">Mail</summary></details></div><select id="detailStage"></select>`;
      const linked = body.querySelector<HTMLElement>("[data-linked-entry]");
      assert.ok(linked);
      linked.scrollIntoView = (opts) => {
        scrolledIntoView = opts;
      };
      const origFocus = linked.focus.bind(linked);
      linked.focus = (...args) => {
        linkedFocused = true;
        origFocus(...args);
      };
      const summaryEl = body.querySelector<HTMLElement>("summary");
      assert.ok(summaryEl);
      const origSummaryFocus = summaryEl.focus.bind(summaryEl);
      summaryEl.focus = (...args) => {
        emailSummaryFocused = true;
        origSummaryFocus(...args);
      };
      assert.equal(detail.focused_step?.what, "Call Dr. Example 1");
    },
  });

  // Add a matching board card to verify beside-mode scrollIntoView.
  const card = doc.createElement("article");
  card.dataset.leadId = id(1);
  let cardScrolled: unknown = null;
  card.scrollIntoView = (opts) => {
    cardScrolled = opts;
  };
  find("#leadBoard").append(card);

  setLinkedLeadId(id(1));
  const savedTrigger: FocusIdentity = { container: "leadBoard", attr: "data-open", value: id(1) };

  await loader.readDetail(id(1), {
    resolvedDetail: resolved,
    linkedEmail: emailUuid.toUpperCase(),
    viewMode: "beside",
    updateUrl: true,
    savedTrigger,
  });

  assert.equal(detailCalls.length, 0);
  assert.equal(docReads.length, 1);
  assert.equal(docReads[0]?.method, "getLeadDetail");
  assert.deepEqual(docSelections, [
    { kind: "lead", id: id(1) },
    { kind: "lead", id: id(1) },
  ]);
  assert.deepEqual(urlCalls, [{ id: id(1), mode: "beside", options: { replace: false } }]);
  assert.equal(state.selectedId, id(1));
  assert.equal(state.detailId, id(1));
  assert.deepEqual(state.trigger, savedTrigger);
  assert.equal(state.resumeDetail, null);
  assert.equal(find("#leadPaneToggle").getAttribute("aria-pressed"), "true");
  assert.equal(find<HTMLAnchorElement>("#openLeadPage").hidden, false);
  assert.deepEqual(cardScrolled, { block: "nearest", inline: "nearest" });
  assert.equal(linkedFocused, true);
  assert.deepEqual(scrolledIntoView, { block: "center" });
  assert.equal(emailSummaryFocused, true);
  assert.equal(find<HTMLDetailsElement>(`details[data-entry-key="${emailUuid}"]`).open, true);
  assert.equal(ackCalls.length, 1);
  assert.ok(calls.includes("closeInquiries"));
  assert.ok(calls.includes("refreshReopenLastRecord"));

  // Replacing an open beside drawer replaces URL history instead of pushing.
  await loader.readDetail(id(1), {
    resolvedDetail: resolved,
    viewMode: "beside",
    updateUrl: true,
  });
  assert.deepEqual(urlCalls.at(-1), { id: id(1), mode: "beside", options: { replace: true } });

  // Unchanged detail with active research view skips redundant paintDetail.
  setHasResearchView(true);
  const paintsBefore = paintDetailCalls.length;
  await loader.readDetail(id(1), { open: false, resolvedDetail: resolved });
  assert.equal(paintDetailCalls.length, paintsBefore);

  // Page view hides #openLeadPage and focusStage focuses #detailStage.
  let stageFocused = false;
  setHasResearchView(false);
  await loader.readDetail(id(1), {
    resolvedDetail: resolved,
    viewMode: "page",
    updateUrl: true,
    focusStage: true,
  });
  assert.equal(find<HTMLAnchorElement>("#openLeadPage").hidden, true);
  const stageEl = find("#detailStage");
  assert.equal(doc.activeElement, stageEl);
  stageFocused = doc.activeElement === stageEl;
  assert.equal(stageFocused, true);
});

test("readDetail handles unavailable records, retryable failures keeping resumeDetail, and stale epochs", async () => {
  const intent: DetailIntent = { actor: "joe", id: id(1), scroll: 40, expanded: [], historyTails: {} };
  let detailImpl: () => Promise<unknown> = async () => ({ detail: null });

  const { find, dialog, state, loader, calls, authFailures } = createHarness({
    getLeadDetail: () => detailImpl(),
    authorizationFailure: (error) =>
      typeof error === "object" && error !== null && "status" in error && error.status === 401,
  });

  // Missing lead in native mode closes silently and clears resumeDetail.
  await loader.readDetail(id(1), { viewMode: "native", intent });
  assert.equal(dialog.open, false);
  assert.equal(state.detail, null);
  assert.equal(state.resumeDetail, null);
  assert.ok(calls.includes("closeDetailSilently"));

  // Missing lead in beside mode renders Record unavailable alert.
  await loader.readDetail(id(1), { viewMode: "beside", intent });
  assert.equal(find("#detailTitle").textContent, "Record unavailable");
  assert.equal(find("#detailBody [role=alert]").textContent, "Record unavailable.");
  assert.equal(state.resumeDetail, null);

  // Retryable network error preserves state.resumeDetail and shows reconnecting message.
  detailImpl = async () => {
    throw Object.assign(new Error("offline"), { code: "network_error" });
  };
  await loader.readDetail(id(1), { viewMode: "beside", intent });
  assert.equal(state.resumeDetail, intent);
  assert.equal(find("#detailBody [role=alert]").textContent, "Connection interrupted · reconnecting…");

  // Non-network refusal also preserves state.resumeDetail.
  detailImpl = async () => {
    throw Object.assign(new Error("refused"), { code: "tool_error" });
  };
  await loader.readDetail(id(1), { viewMode: "beside", intent });
  assert.equal(state.resumeDetail, intent);
  assert.equal(find("#detailBody [role=alert]").textContent, "Lead details were refused.");

  // 404 clears resumeDetail and shows Record unavailable.
  detailImpl = async () => {
    throw Object.assign(new Error("missing"), { status: 404 });
  };
  await loader.readDetail(id(1), { viewMode: "beside", intent });
  assert.equal(state.resumeDetail, null);
  assert.equal(find("#detailTitle").textContent, "Record unavailable");

  // 401 delegates to authorizationFailure without replacing body with refused alert.
  const authBefore = authFailures.length;
  find("#detailBody").textContent = "keep";
  detailImpl = async () => {
    throw Object.assign(new Error("unauthorized"), { status: 401 });
  };
  await loader.readDetail(id(1), { open: false });
  assert.equal(authFailures.length, authBefore + 1);
  assert.equal(find("#detailBody").textContent, "keep");

  // Stale epoch is ignored on both success and failure.
  detailImpl = async () => {
    state.detailEpoch += 1;
    return { detail: detailLead(1) };
  };
  state.detail = null;
  await loader.readDetail(id(1), { viewMode: "beside" });
  assert.equal(state.detail, null);

  // Guard: unready identity or missing board lead without allowMissing exits immediately.
  state.identityReady = false;
  dialog.close();
  await loader.readDetail(id(1));
  assert.equal(dialog.open, false);

  state.identityReady = true;
  await loader.readDetail(id(999), { allowMissing: false });
  assert.equal(dialog.open, false);

  // Pure helpers: detailRead, withFocusedLeadStep, leadLink.
  assert.deepEqual(detailRead("not-a-record"), {});
  assert.equal(detailRead({ detail: detailLead(1) }).detail?.id, id(1));
  assert.equal(loader.leadLink("lead/1"), "https://example.test/leads?lead=lead%2F1");
  const base = detailLead(1, { party_id: id(101) });
  assert.equal(loader.withFocusedLeadStep(base, { id: id(777), party_id: id(101), what: "Step" }), base);
  const stepHarness = createHarness({ stepId: id(777) });
  assert.equal(
    stepHarness.loader.withFocusedLeadStep(base, { id: id(777), party_id: id(999), what: "Wrong party" }),
    base,
  );
  assert.equal(stepHarness.loader.withFocusedLeadStep(base, { id: id(777), party_id: id(101), what: 123 }), base);
  assert.equal(
    stepHarness.loader.withFocusedLeadStep(base, { id: id(777), party_id: id(101), what: "Follow up" }).focused_step
      ?.what,
    "Follow up",
  );
});

test("readDetail restores older correspondence pages for linked emails and reports linked step errors", async () => {
  const emailUuid = id(608);
  const stepUuid = id(778);
  const page1 = detailLead(1, {
    correspondence: [{ id: id(600), kind: "email_in", occurred_at: "2026-10-02T10:00:00Z", summary: "Newest" }],
    correspondence_page: { has_more: true, next_cursor: "c1" },
  });
  const page2 = detailLead(1, {
    correspondence: [{ id: emailUuid, kind: "email_in", occurred_at: "2026-09-20T10:00:00Z", summary: "Target" }],
    correspondence_page: { has_more: false },
  });
  let budgetCalls = 0;

  const { loader, state, detailCalls, failures, setLinkedLeadId } = createHarness({
    stepId: stepUuid,
    loadLinkedStep: async () => {
      throw new Error("step unavailable");
    },
    createBudget: () => () => {
      budgetCalls += 1;
      return 10 - budgetCalls;
    },
    getLeadDetail: async (_target, cursors) => ({
      detail: cursors?.correspondence_cursor === "c1" ? page2 : page1,
    }),
  });

  setLinkedLeadId(id(1));
  await loader.readDetail(id(1), { linkedEmail: emailUuid, viewMode: "beside" });

  assert.equal(detailCalls.length, 2);
  assert.deepEqual(detailCalls[1]?.cursors, { correspondence_cursor: "c1" });
  assert.equal(budgetCalls, 1);
  assert.deepEqual(
    state.detail?.correspondence.map((entry) => entry.id),
    [id(600), emailUuid],
  );
  assert.equal(state.detail?.focused_step, undefined);
  assert.equal(failures.length, 1);
  assert.equal(failures[0]?.operation, "read linked step");
});
