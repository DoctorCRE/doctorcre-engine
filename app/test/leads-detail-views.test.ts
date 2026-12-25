import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import type { FocusIdentity } from "../src/ui/js/leads-board-views.ts";
import {
  createLeadsDetailViews,
  type DetailIntent,
  type DetailLead,
  type HistoryKind,
  type LeadAttentionReason,
  type ResearchAttention,
  shortDate,
  stamp,
  summary,
} from "../src/ui/js/leads-detail-views.ts";
import type { mountLeadGuidance } from "../src/ui/lead-guidance.tsx";
import type { mountLeadResearch } from "../src/ui/lead-research.tsx";
import type { mountSinceLastVisit, SinceLastVisitHandle, SinceLastVisitOptions } from "../src/ui/since-last-visit.tsx";
import { id, lead } from "./leads-workspace-fixture.ts";

type MutableDetailState = {
  actor: string | null;
  detail: DetailLead | null;
  detailId: string | null;
  historyRequest: { readonly kind: HistoryKind } | null;
  historyError: { readonly kind: HistoryKind } | null;
};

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
    state?: Partial<MutableDetailState>;
    detailMode?: string | null;
    linkedLeadId?: string | null;
    activityId?: string | null;
    dialogOpen?: boolean;
    partnerSignIn?: string;
    dealsSaveToEngine?: boolean;
    homeTodayFromEngine?: boolean;
    readOnly?: boolean;
    reason?: LeadAttentionReason;
    locationReject?: boolean;
    loadSinceLastVisit?: () => Promise<{ mountSinceLastVisit: typeof mountSinceLastVisit }>;
  } = {},
) {
  const domWindow = new JSDOM(
    `<!doctype html><html${options.partnerSignIn ? ` data-partner-sign-in="${options.partnerSignIn}"` : ""}${options.dealsSaveToEngine ? ' data-deals-saves-from-engine="1"' : ""}${options.homeTodayFromEngine ? ' data-home-today-from-engine="1"' : ""}><body>
      <dialog id="leadDetail"${options.dialogOpen ? " open" : ""}>
        <h2 id="detailTitle"></h2>
        <span id="detailEyebrow"></span>
        <div id="leadSinceLastVisit" hidden></div>
        <div id="leadPaneActions"></div>
        <div id="leadPaneDoc"></div>
        <div class="v2-pane-body">
          <div id="detailBody"></div>
        </div>
      </dialog>
    </body></html>`,
    { url: "https://example.test/leads" },
  ).window;
  const doc = domWindow.document;
  const state: MutableDetailState = {
    actor: "joe",
    detail: null,
    detailId: null,
    historyRequest: null,
    historyError: null,
    ...options.state,
  };

  let detailMode: string | null = options.detailMode ?? "beside";
  let linkedLeadId: string | null = options.linkedLeadId ?? null;
  let readOnly = options.readOnly ?? false;
  let reason: LeadAttentionReason = options.reason ?? {
    kind: "unknown",
    confidence: "unknown",
  };

  const restoredFocus: (FocusIdentity | null)[] = [];
  const locationCalls: { body: HTMLElement; id: string }[] = [];
  const guidanceCalls: { host: HTMLElement; detail: unknown; disposed: boolean }[] = [];
  const researchCalls: {
    host: HTMLElement;
    research: unknown;
    kind: string;
    attention: ResearchAttention | undefined;
    setKind: ((kind: string) => void) | undefined;
    onAttention: ((attention: ResearchAttention) => void) | undefined;
    disposed: boolean;
  }[] = [];
  const readDetailCalls: { id: string; options: { open: boolean } }[] = [];
  const loadHistoryCalls: (string | undefined)[] = [];
  const openReviewCalls: { id: string; target: string }[] = [];
  const activateCalls: { id: string; reason: string }[] = [];
  const failureCalls: { operation: string; error: unknown }[] = [];
  const mountStepCalls: { slot: HTMLElement; partyId: string }[] = [];
  const createdNotes: {
    target: { kind: string; id: unknown };
    actor: string | null;
    onSaved: () => void;
    mountedForms: HTMLFormElement[];
  }[] = [];
  const visitMounts: {
    host: HTMLElement;
    options: SinceLastVisitOptions;
    updates: Partial<SinceLastVisitOptions>[];
    disposed: boolean;
  }[] = [];
  let commandFeedbackCount = 0;

  const defaultVisitLoader = async () => ({
    mountSinceLastVisit(host: HTMLElement, opts: SinceLastVisitOptions): SinceLastVisitHandle {
      const updates: Partial<SinceLastVisitOptions>[] = [];
      const record = { host, options: opts, updates, disposed: false };
      visitMounts.push(record);
      return {
        update(next) {
          record.updates.push(next);
        },
        setVisible() {},
        refresh() {},
        clear() {},
        dispose() {
          record.disposed = true;
        },
      };
    },
  });

  const mountGuidanceStub: typeof mountLeadGuidance = (host, detail) => {
    const entry = { host, detail, disposed: false };
    guidanceCalls.push(entry);
    return {
      dispose() {
        entry.disposed = true;
      },
    };
  };

  const mountResearchStub: typeof mountLeadResearch = (host, research, kind = "", onKind, opts = {}) => {
    const entry = {
      host,
      research,
      kind,
      attention: opts.attention,
      setKind: onKind,
      onAttention: opts.onAttention,
      disposed: false,
    };
    researchCalls.push(entry);
    return {
      dispose() {
        entry.disposed = true;
      },
    };
  };

  const views = createLeadsDetailViews<DetailLead>({
    doc,
    state,
    getDetailMode: () => detailMode,
    getLinkedLeadId: () => linkedLeadId,
    activityId: options.activityId ?? null,
    attentionFor: () => ({ reason }),
    reachOutButton: (row) => dom(doc).el("button", { type: "button", "data-reach-out": row.id }, "Reach out"),
    inquiryDetail: (row) =>
      row.inquiry ? dom(doc).el("section", { class: "detail-panel lead-inquiry" }, String(row.inquiry)) : "",
    restoreFocus: (identity) => {
      restoredFocus.push(identity);
    },
    locationFactory: async (body, row) => {
      locationCalls.push({ body, id: row.id });
      if (options.locationReject) throw new Error("map failed");
      body.textContent = `Map for ${row.id}`;
    },
    mountGuidance: mountGuidanceStub,
    mountResearch: mountResearchStub,
    loadSinceLastVisit: options.loadSinceLastVisit ?? defaultVisitLoader,
    readDetail: (leadId, opts) => {
      readDetailCalls.push({ id: leadId, options: opts });
    },
    loadHistory: (kind) => {
      loadHistoryCalls.push(kind);
    },
    openReview: (leadId, target) => {
      openReviewCalls.push({ id: leadId, target });
    },
    activateProspect: (row, activationReasonText) => {
      activateCalls.push({ id: row.id, reason: activationReasonText });
    },
    paintCommandFeedback: () => {
      commandFeedbackCount += 1;
    },
    reportLeadFailure: (operation, error) => {
      failureCalls.push({ operation, error });
    },
    mountStep: (slot, partyId) => {
      mountStepCalls.push({ slot, partyId });
      slot.dataset.partyStep = partyId;
    },
    createNote: (target, actor, onSaved) => {
      const mountedForms: HTMLFormElement[] = [];
      const record = { target, actor, onSaved, mountedForms };
      createdNotes.push(record);
      return {
        mount(form) {
          if (form) record.mountedForms.push(form);
        },
        open() {},
        preserve: () => null,
        unmount() {},
      };
    },
    isReadOnly: () => readOnly,
    visitRequest: async () => new Response(null, { status: 200 }),
  });

  return {
    domWindow,
    doc,
    state,
    views,
    restoredFocus,
    locationCalls,
    guidanceCalls,
    researchCalls,
    readDetailCalls,
    loadHistoryCalls,
    openReviewCalls,
    activateCalls,
    failureCalls,
    mountStepCalls,
    createdNotes,
    visitMounts,
    getCommandFeedbackCount: () => commandFeedbackCount,
    setDetailMode: (next: string | null) => {
      detailMode = next;
    },
    setLinkedLeadId: (next: string | null) => {
      linkedLeadId = next;
    },
    setReadOnly: (next: boolean) => {
      readOnly = next;
    },
    setReason: (next: LeadAttentionReason) => {
      reason = next;
    },
  };
}

function renderFragment(doc: Document, child: Parameters<ReturnType<typeof dom>["fragment"]>[0]) {
  const host = doc.createElement("div");
  host.replaceChildren(dom(doc).fragment(child));
  return host;
}

test("shortDate, stamp, and summary format valid dates, missing values, and first paragraphs", () => {
  assert.equal(shortDate("not-a-date"), "Date pending");
  assert.match(shortDate("2025-04-15", true), /Apr 15/);
  assert.equal(stamp("not-a-date"), "—");
  assert.match(stamp("2025-04-15T18:30:00Z"), /Apr 15, 2025/);
  assert.equal(summary("First paragraph\n\nSecond paragraph"), "First paragraph");
  assert.equal(summary("a".repeat(300))?.length, 230);
});

test("historySummary covers missing page, complete page, pagination button, loading state, and error status", () => {
  const harness = createHarness();
  const base = detailLead(1, {
    correspondence: [{ id: id(501), kind: "email", occurred_at: "2026-10-01T15:00:00Z", summary: "Hello" }],
    stage_history: [{ event_id: id(601), occurred_at: "2026-10-01T14:00:00Z", prior_stage: "new", stage: "engaged" }],
  });

  const missingHost = renderFragment(harness.doc, harness.views.historySummary(base, "correspondence"));
  assert.equal(missingHost.textContent, "History counts unavailable");

  const completeLead = detailLead(1, {
    ...base,
    correspondence_page: { total: 1, has_more: false },
    stage_history_page: { total: 3, has_more: true },
  });
  const completeHost = renderFragment(harness.doc, harness.views.historySummary(completeLead, "correspondence"));
  assert.equal(completeHost.textContent, "Showing 1 of 1 captured entries.");
  assert.equal(completeHost.querySelector("button"), null);

  const moreStageHost = renderFragment(harness.doc, harness.views.historySummary(completeLead, "stage_history"));
  assert.equal(moreStageHost.querySelector("p")?.textContent, "Showing 1 of 3 stage changes. Newest entries first.");
  const stageButton = moreStageHost.querySelector<HTMLButtonElement>("#load-stage_history");
  assert.ok(stageButton);
  assert.equal(stageButton.getAttribute("data-load-history"), "stage_history");
  assert.equal(stageButton.textContent, "Load older stage changes");
  assert.equal(stageButton.disabled, false);

  harness.state.historyError = { kind: "correspondence" };
  harness.state.historyRequest = { kind: "correspondence" };
  const busyLead = detailLead(1, {
    ...base,
    correspondence_page: { total: 5, has_more: true },
    stage_history_page: { total: 5, has_more: true },
  });
  const busyMailHost = renderFragment(harness.doc, harness.views.historySummary(busyLead, "correspondence"));
  assert.equal(busyMailHost.querySelector("[role='status']")?.textContent, "Older entries unavailable. Try again.");
  const mailButton = busyMailHost.querySelector<HTMLButtonElement>("#load-correspondence");
  assert.ok(mailButton);
  assert.equal(mailButton.textContent, "Loading…");
  assert.equal(mailButton.disabled, true);

  const waitingStageHost = renderFragment(harness.doc, harness.views.historySummary(busyLead, "stage_history"));
  assert.equal(waitingStageHost.querySelector("[role='status']"), null);
  const waitingButton = waitingStageHost.querySelector<HTMLButtonElement>("#load-stage_history");
  assert.ok(waitingButton);
  assert.equal(waitingButton.textContent, "Load older stage changes");
  assert.equal(waitingButton.disabled, true);
});

test("docResults filters malformed entries and renders valid child job links", () => {
  const harness = createHarness();
  const validJob = id(701);
  assert.equal(harness.views.docResults(null), "");
  assert.equal(
    harness.views.docResults([
      { text: "Bad id", job_id: "short", href: "/api/engine/doc/child-jobs/short" },
      { text: "Wrong href", job_id: validJob, href: `/api/engine/doc/child-jobs/${id(702)}` },
    ]),
    "",
  );
  const rendered = harness.views.docResults([
    { text: "Summary ready", job_id: validJob, href: `/api/engine/doc/child-jobs/${validJob}` },
    null,
  ]);
  const host = renderFragment(harness.doc, rendered);
  assert.equal(host.querySelector("section.lead-doc")?.getAttribute("aria-label"), "Doc results");
  assert.equal(host.querySelectorAll(".lead-doc-results li").length, 1);
  assert.equal(host.querySelector(".lead-doc-results p")?.textContent, "Summary ready");
  assert.equal(host.querySelector(".lead-doc-results a")?.getAttribute("href"), `/doc-chats?job=${validJob}`);
});

test("leadContactPanel and leadReasonPanel render present fields and omit unknown reasons", () => {
  const harness = createHarness();
  const row = detailLead(1, {
    owner_label: "joe",
    phone: "8505550199",
    email: "doctor@example.test",
    city: "Pensacola",
    state: "FL",
    specialty: "",
    vertical: "Medical",
  });
  const contact = harness.views.leadContactPanel(row);
  assert.equal(contact.querySelector("h3")?.textContent, "Contact");
  assert.deepEqual(
    [...contact.querySelectorAll("dt")].map((node) => node.textContent),
    ["Owner", "Phone", "Email", "Market", "Vertical"],
  );
  assert.equal(contact.querySelector("a[href='tel:8505550199']")?.textContent, "(850) 555-0199");
  assert.equal(contact.querySelector("a[href='mailto:doctor@example.test']")?.textContent, "doctor@example.test");
  assert.equal(contact.querySelectorAll("dd")[4]?.textContent, "Medical");

  assert.equal(harness.views.leadReasonPanel({ kind: "unknown", confidence: "unknown" }), "");

  const segmentPanel = harness.views.leadReasonPanel({
    kind: "startup",
    label: "Startup fit",
    confidence: "possible",
    evidence: { kind: "segment", value: "Startup practice" },
  });
  assert.ok(typeof segmentPanel !== "string");
  assert.equal(segmentPanel.querySelector("h3")?.textContent, "Startup fit");
  assert.equal(segmentPanel.querySelector("dl")?.className, "");
  assert.deepEqual(
    [...segmentPanel.querySelectorAll("dt, dd")].map((node) => node.textContent),
    ["Recorded segment", "Startup practice"],
  );

  const leasePanel = harness.views.leadReasonPanel({
    kind: "lease_renewal",
    label: "Lease window",
    confidence: "possible",
    evidence: { kind: "lease_estimate", date: "2027-06-15", confidence: "medium" },
  });
  assert.ok(typeof leasePanel !== "string");
  assert.equal(leasePanel.querySelector("dl")?.className, "plan-window");
  assert.equal(leasePanel.querySelector("time")?.getAttribute("datetime"), "2027-06-15");
  assert.deepEqual(
    [...leasePanel.querySelectorAll("dt")].map((node) => node.textContent),
    ["Estimated lease date", "Estimate confidence"],
  );
  assert.equal(leasePanel.querySelectorAll("dd")[1]?.textContent, "medium");
});

test("leadContactPanel renders primary mobile and secondary work numbers without duplicating identical numbers", () => {
  const harness = createHarness();
  const mobilePrimary = detailLead(2, {
    owner_label: "dell",
    phone: "+18505550111",
    phones: [
      { number: "+18505550111", label: "mobile", is_primary: true },
      { number: "(850) 555-0111", label: "mobile", is_primary: false },
      { number: "+18505550112 x88", label: "work", is_primary: false },
    ],
    email: "lead@example.test",
  });
  const contact = harness.views.leadContactPanel(mobilePrimary);
  assert.deepEqual(
    [...contact.querySelectorAll("dt")].map((node) => node.textContent),
    ["Owner", "Mobile", "Work", "Email", "Market", "Vertical"],
  );
  assert.deepEqual(
    [...contact.querySelectorAll<HTMLAnchorElement>('a[href^="tel:"]')].map((link) => ({
      href: link.getAttribute("href"),
      text: link.textContent,
    })),
    [
      { href: "tel:+18505550111", text: "(850) 555-0111" },
      { href: "tel:+18505550112;ext=88", text: "(850) 555-0112 x88" },
    ],
  );

  const twoWorkAndHome = detailLead(3, {
    owner_label: "joe",
    phone: "+18505550101",
    phones: [
      { number: "+18505550101", label: "work", is_primary: true },
      { number: "+18505550102", label: "work", is_primary: false },
      { number: "+18505550103", label: "home", is_primary: false },
    ],
  });
  const multiContact = harness.views.leadContactPanel(twoWorkAndHome);
  assert.deepEqual(
    [...multiContact.querySelectorAll("dt")].map((node) => node.textContent),
    ["Owner", "Phone", "Work (alt)", "Home", "Market", "Vertical"],
  );
  assert.deepEqual(
    [...multiContact.querySelectorAll<HTMLAnchorElement>('a[href^="tel:"]')].map((link) => link.textContent),
    ["(850) 555-0101", "(850) 555-0102", "(850) 555-0103"],
  );

  const nonPrimaryOnly = detailLead(4, {
    owner_label: "joe",
    phone: null,
    phones: [{ number: "+18505550109", label: "work", is_primary: false }],
  });
  const fallbackContact = harness.views.leadContactPanel(nonPrimaryOnly);
  assert.equal(fallbackContact.querySelector('a[href="tel:+18505550109"]')?.textContent, "(850) 555-0109");
});

test("leadNotes, linkedLeadStep, leadPlansPanel, and leadSourceEmail handle plans, linked notes, steps, and excerpts", () => {
  const noteId = id(801);
  const leadId = id(2);
  const harness = createHarness({ linkedLeadId: leadId, activityId: noteId });

  const planOnly = detailLead(1, {
    plans: "Expand clinic T12 open.\n\nSecond paragraph details",
    note_entries: [],
  });
  const parsedPlanOnly = harness.views.leadNotes(planOnly);
  assert.equal(parsedPlanOnly.plan, "Expand clinic");
  assert.deepEqual(parsedPlanOnly.planDetails, ["Second paragraph details"]);
  assert.equal(parsedPlanOnly.noteHistory, "");

  const plansPanel = harness.views.leadPlansPanel(
    planOnly,
    parsedPlanOnly.plan,
    parsedPlanOnly.planDetails,
    "2027-03-10",
  );
  assert.ok(typeof plansPanel !== "string");
  assert.equal(plansPanel.querySelector("h3")?.textContent, "Plans");
  assert.equal(plansPanel.querySelector("p")?.textContent, "Expand clinic");
  assert.equal(
    plansPanel.querySelector("details[data-entry-key='plans'] summary")?.textContent,
    "More about these plans",
  );
  assert.equal(plansPanel.querySelector("details .original-entry")?.textContent, "Second paragraph details");
  assert.equal(plansPanel.querySelector("dl.plan-window time")?.getAttribute("datetime"), "2027-03-10");
  assert.equal(harness.views.leadPlansPanel(planOnly, undefined, [], null), "");

  const withNotes = detailLead(2, {
    id: leadId,
    plans: "Cleaned summary from plans",
    note_entries: [
      { id: noteId, summary: "Raw latest note", occurred_at: "2026-10-02T15:00:00Z", author_name: "Joe" },
      { id: id(802), summary: "Older note", occurred_at: "2026-10-01T15:00:00Z" },
    ],
  });
  const parsedNotes = harness.views.leadNotes(withNotes);
  assert.equal(parsedNotes.plan, undefined);
  assert.ok(typeof parsedNotes.noteHistory !== "string");
  const items = parsedNotes.noteHistory.querySelectorAll("li");
  assert.equal(items.length, 2);
  assert.equal(items[0]?.id, `lead-note-${noteId}`);
  assert.equal(items[0]?.hasAttribute("data-linked-entry"), true);
  assert.equal(items[0]?.getAttribute("tabindex"), "-1");
  assert.equal(items[0]?.querySelector("small")?.textContent, " · Joe");
  assert.equal(items[0]?.querySelector(".original-entry")?.textContent, "Cleaned summary from plans");
  assert.equal(items[1]?.querySelector(".original-entry")?.textContent, "Older note");

  const nextStep = harness.views.linkedLeadStep(
    detailLead(3, {
      focused_step: {
        what: "Call office manager",
        status: "open",
        set_at: "2026-10-01T15:00:00Z",
        set_from: "call",
        repeat_cadence: "weekly",
      },
    }),
  );
  assert.ok(typeof nextStep !== "string");
  assert.equal(nextStep.querySelector("h3")?.textContent, "Next step");
  const stepText = nextStep.querySelector("#lead-linked-step");
  assert.ok(stepText);
  assert.equal(stepText.getAttribute("data-linked-entry"), "");
  assert.match(stepText.textContent ?? "", /Call office manager/);
  assert.match(stepText.textContent ?? "", /From a call/);

  const doneStep = harness.views.linkedLeadStep(
    detailLead(3, { focused_step: { what: "Send floorplan", status: "done" } }),
  );
  assert.ok(typeof doneStep !== "string");
  assert.equal(doneStep.querySelector("h3")?.textContent, "Completed step");
  assert.equal(harness.views.linkedLeadStep(detailLead(3)), "");

  const sourceEmail = harness.views.leadSourceEmail(
    detailLead(4, {
      source_email: {
        occurred_at: "2026-10-01T14:00:00Z",
        summary: "   ",
        detail: "Opening line\n\nBody paragraph",
      },
    }),
  );
  assert.ok(typeof sourceEmail !== "string");
  assert.equal(sourceEmail.querySelector("h3")?.textContent, "Source email");
  assert.equal(sourceEmail.querySelector("p")?.textContent, "Opening line");
  assert.equal(
    sourceEmail.querySelector("details[data-entry-key='source-email'] .original-entry")?.textContent,
    "Opening line\n\nBody paragraph",
  );
  assert.equal(harness.views.leadSourceEmail(detailLead(4)), "");
});

test("correspondenceRow and leadHistoryPanels render email/non-email rows, send outcomes, and empty states", () => {
  const harness = createHarness();
  const emptyHistory = harness.views.leadHistoryPanels(detailLead(1));
  assert.equal(emptyHistory.querySelector(".correspondence .empty")?.textContent, "No captured correspondence");
  assert.equal(emptyHistory.querySelector(".history .empty")?.textContent, "No stage changes");

  const populated = detailLead(1, {
    doctor_name: "Dr. Example 1",
    email: "dr1@example.test",
    correspondence_page: { total: 2, has_more: false },
    stage_history_page: { total: 1, has_more: false },
    correspondence: [
      {
        id: id(901),
        kind: "email",
        occurred_at: "2026-10-02T15:00:00Z",
        summary: "Sent intro to Dr. Example 1",
        detail: "Full email message body",
        send_outcome: { status: "delivered", at: "2026-10-02T15:01:00Z" },
      },
      {
        id: id(902),
        kind: "call",
        occurred_at: "2026-10-01T15:00:00Z",
        summary: "Left voicemail",
      },
    ],
    stage_history: [
      {
        event_id: id(951),
        occurred_at: "2026-10-02T16:00:00Z",
        prior_stage: "new",
        stage: "engaged",
        reason: "Replied to intro\n\nSecond line",
      },
    ],
  });

  const [mailEntry, callEntry] = populated.correspondence;
  assert.ok(mailEntry && callEntry);
  const mailItem = harness.views.correspondenceRow(mailEntry, populated);
  assert.equal(mailItem.querySelector("details")?.getAttribute("data-entry-key"), id(901));
  assert.equal(mailItem.querySelector("details p")?.textContent, "Sent intro to Dr. Example 1");
  assert.equal(mailItem.querySelector("details .original-entry")?.textContent, "Full email message body");

  const callItem = harness.views.correspondenceRow(callEntry, populated);
  assert.match(callItem.querySelector("p")?.textContent ?? "", /^Left voicemail /);
  assert.equal(callItem.querySelector("details p"), null);
  assert.equal(callItem.querySelector("details .original-entry")?.textContent, "Left voicemail");

  const panels = harness.views.leadHistoryPanels(populated);
  assert.equal(panels.querySelectorAll(".correspondence > li").length, 2);
  const stageItem = panels.querySelector(".history > li");
  assert.ok(stageItem);
  assert.match(stageItem.textContent ?? "", /New → Engaged/);
  assert.equal(stageItem.querySelector("small")?.textContent, "Replied to intro");
});

test("leadCommandBar, leadDetailActions, paintPaneActions, paintPaneDoc, and prospectActivation render exact controls", () => {
  const harness = createHarness();
  const row = detailLead(1, {
    stage: "qualified",
    score: 84.6,
    owner: null,
    last_stage_move: {
      event_id: id(510),
      from: "new",
      to: "qualified",
      automatic: true,
      reason: "reply received",
      evidence_date: "2026-10-01",
    },
    possible_clients: [{ client_id: id(910), name: "Example Dental Group" }],
    prospect_client_id: id(920),
    prospect_engagement_status: "inactive",
    doc_results: [{ text: "Draft notes", job_id: id(930), href: `/api/engine/doc/child-jobs/${id(930)}` }],
  });

  const bar = harness.views.leadCommandBar(row, true, true);
  const select = bar.querySelector<HTMLSelectElement>("#detailStage");
  assert.ok(select);
  assert.equal(select.value, "qualified");
  assert.equal(select.querySelector("option[value='do_not_contact']"), null);
  assert.equal(bar.querySelector(".detail-score")?.textContent, "85/ 100");
  assert.match(bar.querySelector(".auto-move")?.textContent ?? "", /Moved automatically: reply received/);
  assert.equal(bar.querySelector("[data-undo]")?.getAttribute("data-undo"), row.id);
  const linkButton = bar.querySelector<HTMLButtonElement>("[data-link]");
  assert.ok(linkButton);
  assert.equal(linkButton.getAttribute("data-client-id"), id(910));
  assert.equal(linkButton.textContent, "Link to client Example Dental Group");

  const noScoreBar = harness.views.leadCommandBar(detailLead(2, { score: undefined }), false, false);
  assert.equal(noScoreBar.querySelector(".detail-score-box"), null);
  assert.equal(noScoreBar.querySelector(".auto-move"), null);

  harness.views.paintPaneActions(row);
  const actions = harness.doc.getElementById("leadPaneActions");
  assert.ok(actions);
  assert.ok(actions.querySelector(`[data-reach-out='${row.id}']`));
  assert.ok(actions.querySelector(`[data-claim='${row.id}']`));
  assert.equal(
    actions.querySelector("a.v2-btn")?.getAttribute("href"),
    `/deals?prospect=${encodeURIComponent(row.party_id ?? "")}&convert=1`,
  );
  assert.equal(actions.querySelector("[data-not-fit]")?.textContent, "Not a fit");

  harness.views.paintPaneActions(detailLead(3, { stage: "archived", owner: "joe" }));
  assert.equal(actions.querySelector("[data-not-fit]"), null);
  assert.equal(actions.querySelector("[data-claim]"), null);
  assert.equal(actions.querySelector("a.v2-btn"), null);

  harness.views.paintPaneActions(null);
  assert.equal(actions.children.length, 0);

  harness.views.paintPaneDoc(row);
  const paneDoc = harness.doc.getElementById("leadPaneDoc");
  assert.ok(paneDoc);
  assert.equal(paneDoc.querySelectorAll(".lead-doc-results li").length, 1);
  assert.equal(
    paneDoc.querySelector("a.v2-btn")?.getAttribute("href"),
    `/doc-chats?lead=${encodeURIComponent(row.party_id ?? "")}`,
  );
  harness.views.paintPaneDoc(null);
  assert.equal(paneDoc.children.length, 0);

  const activationForm = harness.views.prospectActivation(row);
  assert.ok(typeof activationForm !== "string");
  assert.equal(activationForm.id, "activateProspect");
  assert.equal(activationForm.querySelector("button[type='submit']")?.textContent, "Mark active");

  const engineHarness = createHarness({ dealsSaveToEngine: true });
  assert.equal(engineHarness.views.prospectActivation(row), "");
});

test("paintDetail wires controls, mounts notes/guidance/location, restores focus/scroll, and manages since-last-visit", async () => {
  const harness = createHarness({
    dialogOpen: true,
    partnerSignIn: "engine",
    homeTodayFromEngine: true,
    dealsSaveToEngine: true,
    reason: {
      kind: "lease_renewal",
      label: "Lease estimate",
      confidence: "possible",
      evidence: { kind: "lease_estimate", date: "2027-05-01", confidence: "high" },
    },
  });
  const row = detailLead(5, {
    stage: "archived",
    owner: "joe",
    est_lease_event: "2027-05-01",
    plans: "Opening second office",
    inquiry: "Web inquiry card",
    correspondence_page: { total: 4, has_more: true },
    correspondence: [{ id: id(940), kind: "call", occurred_at: "2026-10-01T15:00:00Z", summary: "Spoke with staff" }],
    stage_history: [
      {
        event_id: id(941),
        occurred_at: "2026-10-02T12:00:00Z",
        prior_stage: "engaged",
        stage: "archived",
        reason: "became a deal in the old system",
      },
    ],
    research: {
      state: "verified",
      next_step: "Confirm renewal date",
      evidence: [
        {
          flag_id: id(942),
          kind: "lease",
          found: true,
          expired: false,
          proposes_correction: false,
          source: "Example Source",
          observed_at: "2026-10-01T12:00:00Z",
          value: "2027",
        },
      ],
    },
  });
  harness.state.detail = row;
  harness.state.detailId = row.id;

  const intent: DetailIntent = {
    historyTails: {},
    actor: "joe",
    id: row.id,
    scroll: 145,
    expanded: [id(940)],
  };
  harness.views.paintDetail(row, intent);
  await Promise.resolve();

  assert.equal(harness.doc.getElementById("detailTitle")?.textContent, "Dr. Example 5");
  assert.equal(harness.doc.getElementById("detailEyebrow")?.textContent, "Archived");
  assert.equal(harness.doc.querySelector(".detail-archive-reason")?.textContent, "Became a deal.");
  assert.equal(harness.doc.querySelector("#detailBody .lead-inquiry")?.textContent, "Web inquiry card");
  // Lease estimate already appears in reason panel so plans panel omits duplicate lease date.
  assert.equal(harness.doc.querySelectorAll(".detail-overview dl.plan-window").length, 1);
  assert.equal(harness.doc.querySelector<HTMLDetailsElement>(`details[data-entry-key='${id(940)}']`)?.open, true);
  assert.equal(harness.doc.querySelector<HTMLElement>(".v2-pane-body")?.scrollTop, 145);
  assert.equal(harness.getCommandFeedbackCount(), 1);
  assert.equal(harness.guidanceCalls.length, 0);
  assert.equal(harness.researchCalls.length, 1);
  assert.equal(harness.views.hasResearchView(), true);
  assert.equal(harness.locationCalls.length, 1);
  assert.equal(harness.mountStepCalls.length, 1);
  assert.equal(harness.createdNotes.length, 1);
  assert.equal(harness.visitMounts.length, 1);
  assert.equal(harness.visitMounts[0]?.options.mode, "beside");
  assert.equal(harness.visitMounts[0]?.options.recordId, row.party_id);
  assert.equal(harness.doc.getElementById("leadSinceLastVisit")?.hidden, false);

  // Triggering onSaved callback refreshes open matching detail.
  harness.createdNotes[0]?.onSaved();
  assert.deepEqual(harness.readDetailCalls, [{ id: row.id, options: { open: false } }]);

  // Controls bound by bindDetailControls fire callbacks.
  harness.doc.getElementById("load-correspondence")?.click();
  assert.deepEqual(harness.loadHistoryCalls, ["correspondence"]);
  const stageSelect = harness.doc.getElementById("detailStage");
  assert.ok(stageSelect instanceof harness.domWindow.HTMLSelectElement);
  stageSelect.value = "engaged";
  stageSelect.dispatchEvent(new harness.domWindow.Event("change"));
  assert.deepEqual(harness.openReviewCalls, [{ id: row.id, target: "engaged" }]);

  // Preserves research filter kind/attention, stepHost, sharedNote, location cache, and updates since-last-visit on repaint.
  harness.researchCalls[0]?.setKind?.("lease");
  harness.researchCalls[0]?.onAttention?.("expired");
  harness.setDetailMode("page");
  harness.setReadOnly(true);

  const summaryEl = harness.doc.querySelector<HTMLElement>(`details[data-entry-key='${id(940)}'] summary`);
  assert.ok(summaryEl);
  summaryEl.focus();
  assert.equal(harness.views.detailView(null).focusedEntry, id(940));

  harness.views.paintDetail(row);
  assert.equal(harness.researchCalls[0]?.disposed, true);
  assert.equal(harness.researchCalls[1]?.kind, "lease");
  assert.equal(harness.researchCalls[1]?.attention, "expired");
  assert.equal(harness.locationCalls.length, 1);
  assert.equal(harness.mountStepCalls.length, 1);
  assert.equal(harness.createdNotes.length, 1);
  assert.equal(harness.createdNotes[0]?.mountedForms.length, 1);
  const notes = [...harness.doc.querySelectorAll("#detailBody .detail-panel")].find((panel) =>
    panel.querySelector("h3")?.textContent?.startsWith("Shared note"),
  );
  assert.equal(notes?.querySelector("form"), null);
  assert.equal(notes?.querySelector("p")?.textContent, "Changes are not saved in read-only view.");
  assert.deepEqual(harness.visitMounts[0]?.updates, [{ mode: "overview", visible: true, readOnly: true }]);
  assert.equal(harness.doc.activeElement, harness.doc.querySelector(`details[data-entry-key='${id(940)}'] summary`));

  // Focus restoration via restoreFocus when active element carries a tracked action attribute in detailBody.
  const linkLead = detailLead(6, {
    possible_clients: [{ client_id: id(960), name: "Match One" }],
    prospect_client_id: id(961),
    prospect_engagement_status: "inactive",
  });
  const legacyHarness = createHarness({ dialogOpen: true, dealsSaveToEngine: false });
  legacyHarness.state.detail = linkLead;
  legacyHarness.views.paintDetail(linkLead);
  const linkBtn = legacyHarness.doc.querySelector<HTMLButtonElement>("[data-link]");
  assert.ok(linkBtn);
  linkBtn.focus();
  legacyHarness.views.paintDetail(linkLead);
  assert.deepEqual(legacyHarness.restoredFocus, [
    { container: "detailBody", attr: "data-link", value: linkLead.id, client: id(960) },
  ]);

  const form = legacyHarness.views.activationNode();
  assert.ok(form);
  legacyHarness.views.activationReason(form).value = "   ";
  form.dispatchEvent(new legacyHarness.domWindow.Event("submit", { cancelable: true }));
  assert.equal(legacyHarness.activateCalls.length, 0);
  legacyHarness.views.activationReason(form).value = " Ready to tour ";
  form.dispatchEvent(new legacyHarness.domWindow.Event("submit", { cancelable: true }));
  assert.deepEqual(legacyHarness.activateCalls, [{ id: linkLead.id, reason: "Ready to tour" }]);

  // Dispose cleans up since-last-visit and hides host.
  harness.views.disposeLeadSinceLastVisit();
  assert.equal(harness.visitMounts[0]?.disposed, true);
  assert.equal(harness.doc.getElementById("leadSinceLastVisit")?.hidden, true);
  harness.views.clearSharedNote();
  harness.views.clearGuidance();
  assert.equal(harness.views.hasResearchView(), false);
});

test("syncLeadSinceLastVisit handles loader failures and stale resolutions, and mountLeadLocation handles failures", async () => {
  const error = new Error("visit boom");
  const harness = createHarness({
    dialogOpen: true,
    partnerSignIn: "engine",
    locationReject: true,
    loadSinceLastVisit: async () => {
      throw error;
    },
  });
  const row = detailLead(7);
  harness.state.detail = row;
  harness.views.paintDetail(row);
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(harness.doc.getElementById("leadSinceLastVisit")?.hidden, true);
  assert.deepEqual(harness.failureCalls, [{ operation: "open visit history", error }]);
  assert.equal(harness.doc.querySelector(".lead-location-body .empty")?.textContent, "Map unavailable");
  assert.equal(harness.views.leadDialog(), harness.doc.getElementById("leadDetail"));
  assert.equal(harness.guidanceCalls.length, 1);

  let resolveVisit: ((value: { mountSinceLastVisit: typeof mountSinceLastVisit }) => void) | undefined;
  let staleMounts = 0;
  const staleHarness = createHarness({
    dialogOpen: true,
    partnerSignIn: "engine",
    loadSinceLastVisit: () =>
      new Promise((resolve) => {
        resolveVisit = resolve;
      }),
  });
  const staleRow = detailLead(8);
  staleHarness.state.detail = staleRow;
  staleHarness.views.syncLeadSinceLastVisit(staleRow);
  staleHarness.views.disposeLeadSinceLastVisit();
  resolveVisit?.({
    mountSinceLastVisit() {
      staleMounts += 1;
      return { update() {}, setVisible() {}, refresh() {}, clear() {}, dispose() {} };
    },
  });
  await Promise.resolve();
  assert.equal(staleMounts, 0);
  assert.equal(staleHarness.doc.getElementById("leadSinceLastVisit")?.hidden, true);
});

test("restoreDetailView restores focus by focusedId and mountDetailGuidance honors suppressed archive leads", () => {
  const harness = createHarness({ dialogOpen: true });
  const row = detailLead(9, {
    stage: "archived",
    suppressed: true,
    stage_history: [
      {
        event_id: id(970),
        occurred_at: "2026-10-02T12:00:00Z",
        prior_stage: "engaged",
        stage: "archived",
        reason: "became a deal in the old system",
      },
    ],
  });
  harness.views.paintDetail(row);
  assert.equal(harness.guidanceCalls.length, 1);
  const stage = harness.doc.getElementById("detailStage");
  assert.ok(stage);
  stage.focus();
  const captured = harness.views.detailView(null);
  assert.equal(captured.focusedId, "detailStage");
  harness.views.paintDetail(row);
  assert.equal(harness.doc.activeElement, harness.doc.getElementById("detailStage"));
});
