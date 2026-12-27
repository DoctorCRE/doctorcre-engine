import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { renderOverviewNoteForm } from "../src/ui/deal-activity.ts";
import { clientPortalNodes, documentViewToggle } from "../src/ui/deal-client-portal.ts";
import { dom } from "../src/ui/dom.ts";
import { createDealBoardCards } from "../src/ui/js/deal-board-cards.ts";
import { createDealWorkspaceViews, type WorkspaceDetail } from "../src/ui/js/deal-workspace-views.ts";
import { repeatOptionNodes } from "../src/ui/step-repeat.ts";

const today = "2026-12-15";
const dealId = "demo-deal";
const deal: WorkspaceDetail["deal"] = { id: dealId, name: "Demo Clinic", phase: "Research", owner: "joe" };

function render(
  patch: Partial<WorkspaceDetail> = {},
  options: {
    engineMode?: boolean;
    ownStep?: boolean;
    canAddDate?: boolean;
    nextDealSaves?: boolean;
    onBoard?: boolean;
    engineSaves?: boolean;
    prospect?: boolean;
    pendingReason?: string;
    readOnly?: boolean;
  } = {},
) {
  const { document } = new JSDOM().window;
  const { el, fragment } = dom(document);
  const detail = { deal, documents: [], ...patch };
  const state = {
    nextDealSaves: options.nextDealSaves ?? false,
    deals:
      options.onBoard === false
        ? new Map()
        : new Map([
            [
              dealId,
              {
                ...deal,
                client_id: "demo-client",
                ...(options.prospect ? { client_status: "prospect" } : {}),
              },
            ],
          ]),
    selfActor: "joe",
  };
  const parking = createDealBoardCards({
    document,
    state: {
      ...state,
      boardFromEngine: false,
      attention: false,
      paneOn: false,
      selected: null,
      lifted: null,
      fieldWrites: {},
      closedOpen: false,
      list: { groupBy: "phase", folds: new Set(), columns: new Set(), parkedOpen: false },
    },
    closedLaneCount: () => 0,
    businessDay: () => today,
    todayIso: () => today,
  });
  const views = createDealWorkspaceViews({
    document,
    state,
    engineSignIn: () => options.engineMode,
    isReadOnly: () => options.readOnly ?? false,
    planTours: () => true,
    canEditOwnDealStep: () => options.ownStep ?? false,
    canAddDealDate: () => options.canAddDate ?? false,
    businessDay: () => today,
    todayIso: () => today,
    parking,
    focusedChecklistItem: () => null,
    dealsSaveToEngine: () => options.engineSaves ?? false,
    getPendingProspect: () =>
      options.pendingReason === undefined ? undefined : { request: { reason: options.pendingReason } },
    getNoteDraft: () => "Demo unsaved note",
    stepUndoHtml: () => "",
    invoiceStarted: () => false,
    dealInvoiceSection: () => el("p", null, "Demo invoice"),
    canTrackInvoice: () => false,
    renderOverviewNoteForm,
    dealSuggestionsHtml: () => "",
    documentViewToggle,
    filedDocumentsHtml: (documents) => documents.map((row) => el("p", null, row.name)),
    clientPortalNodes,
    activityPanel: (_, planTours) =>
      el("p", { id: "demo-activity" }, planTours ? "Client tours active" : "Client tours off"),
    workspaceEventsHtml: () => el("p", null, "Dated events"),
    repeatOptionNodes,
  });
  document.body.append(fragment(views.workspaceHtml(detail)));
  return document;
}

function required<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  assert.ok(element, selector);
  return element;
}

const read = (root: ParentNode, key: string) => required(root, `[data-detail-read="${key}"]`);
const text = (element: Element) => element.textContent?.replace(/\s+/g, " ").trim();

test("Engine workspace preserves its tab, dialog, and delegated control hooks", () => {
  const page = render(
    { email_follow_ups: [], next_deal_saves: true, documents: [{ id: "demo-doc", name: "Demo brochure.pdf" }] },
    { engineMode: true, ownStep: true },
  );
  for (const [panel, tab] of [
    ["overview", "overview"],
    ["documents", "documents"],
    ["client-portal", "client-portal"],
    ["analysis", "analysis"],
    ["plan", "plan"],
  ]) {
    const section = required(page, `#workspace-${panel}[role="tabpanel"][aria-labelledby="tab-${tab}"]`);
    assert.equal(section.hasAttribute("hidden"), panel !== "overview");
  }
  required(page, "#workspace-overview #dealCommandCenter");
  required(page, "#workspace-overview #dealHeldInvoices");
  required(page, "#workspace-analysis #dealOfferRounds");
  assert.equal(page.querySelector("#workspace-documents #dealOfferRounds"), null);
  const documents = required(page, "#workspace-documents");
  assert.equal(text(required(documents, "h2")), "Documents");
  assert.equal(text(read(documents, "filed-documents")), "Demo brochure.pdf");
  required(documents, "#deal-document-upload");
  assert.equal(required(documents, "#dealRfpLoi").style.gridRow, "-1");
  const portal = required(page, "#workspace-client-portal");
  const website = required<HTMLTemplateElement>(read(portal, "client-website"), "template");
  required(website.content, 'deal-client-portal-access[data-deal="demo-deal"]');
  required(portal, "#dealPortalWebsiteSkill");
  required(portal, "#deal-client-copy");
  required(portal, "#workspace-tours #dealToursContent");
  const activity = required(page, 'dialog#dealActivityDialog[aria-labelledby="dealActivityDialogTitle"]');
  assert.equal(text(required(activity, "#dealActivityDialogTitle")), "Activity");
  required(activity, "button[data-close-overview-dialog]");
  required(activity, '#workspace-activity button[data-activity-find][aria-label="Find in Activity"]');
  assert.equal(text(required(activity, "#demo-activity")), "Client tours active");
  required(page, "#dealDetailsDialog [data-detail-read='path']");
  required(page, "#dealSuggestionsDialog [data-detail-read='suggested']");
  assert.equal(text(required(page, "#dealUpdateDialog textarea")), "Demo unsaved note");
  assert.equal(text(required(page, "#detailNextStepEditor > summary")), "Add step");
  required(page, "#dealStepRepeatLabel[for='dealStepRepeat']");
  required(page, "select#dealStepRepeat[name='cadence']");
});

test("local workspace renders the overview and activity fallbacks", () => {
  const page = render({}, { engineMode: true, ownStep: true });
  const overview = required(page, "#workspace-overview");
  assert.equal(overview.querySelector("#dealCommandCenter"), null);
  assert.equal(text(required(overview, "[data-open-deal-activity]")), "All activity");
  assert.equal(text(read(overview, "step-overview")), "No next step or key date set.");
  assert.equal(text(required(overview, "#detailNextStepEditor > summary")), "Add next step");
  const calls = required(
    overview,
    'button[data-open-call-review][aria-haspopup="dialog"][aria-controls="callReviewDialog"]',
  );
  assert.equal(text(calls), "Review calls");
  assert.equal(required(page, "#workspace-documents").childElementCount, 0);
  assert.equal(required(page, "#workspace-client-portal").childElementCount, 1);
  assert.equal(text(read(page, "events")), "Dated events");
  assert.equal(text(read(page, "notes")), "Deal notesNo notes recorded.");
  required(page, "#dealActivityDialog #workspace-activity #panelEvidenceSection #panelEvidence");
  read(page, "timeline");
});

const actions = [
  { id: "first", description: " Tour the suite ", due_on: "2026-12-12", owner: "joe" },
  { id: "second", description: " Check zoning ", due_on: "2026-12-13", owner: "dell" },
  { id: "third", description: "Read plans", due_on: "2026-12-19", owner: "joe", status: "done" },
];
const linkedItem = { id: "visit", title: "Tour the suite", status: "open" };
const otherItem = { id: "layout", title: "Confirm layout", status: "open" };

test("local steps mark overdue actions and keep the primary item out of the snapshot", () => {
  const page = render({ next_actions: actions, deal: { ...deal, items: [linkedItem, otherItem] } });
  const current = required(page, ".deal-current-action[data-overdue]");
  assert.match(text(current) ?? "", /^Overdue action: Tour the suite/);
  assert.equal(text(required(current, 'button[data-deal-item="visit"][data-item-deal="demo-deal"]')), "Tour the suite");
  required(current, 'time[datetime="2026-12-12"]');
  assert.equal(text(required(page, ".deal-items-label")), "Also open:");
  const other = required(page, 'ul[aria-label="Other open steps"]');
  assert.equal(other.children.length, 1);
  assert.match(text(other) ?? "", /^Check zoning · Dell · Due .* · 2 days late$/);
  const snapshot = read(page, "snapshot");
  assert.equal(snapshot.querySelector("[data-deal-item='visit']"), null);
  required(snapshot, "[data-deal-item='layout']");
});

test("an upcoming action without a linked item is plain text and local facts and path remain available", () => {
  const page = render({
    deal: {
      ...deal,
      type: "Lease",
      workspace_kind: "national_account",
      market_agent: "Demo agent",
      client_portal_url: "not a URL",
      phase_change: {
        automatic: true,
        event_id: "demo-move",
        phase: "Research",
        prior_phase: "Prospects",
        evidence_date: "2026-12-12",
      },
    },
    next_actions: [{ ...actions[0], id: "first", due_on: "2026-12-19" }],
  });
  const current = required(page, ".deal-current-action");
  assert.equal(current.hasAttribute("data-overdue"), false);
  assert.equal(current.querySelector("button"), null);
  assert.match(text(current) ?? "", /^Next action: Tour the suite/);
  assert.equal(page.querySelector("[data-open-call-review]"), null);
  const automaticMove = required(page, '[data-phase-move][aria-live="polite"]');
  assert.match(text(automaticMove) ?? "", /^Moved automatically:/);
  const snapshot = read(page, "snapshot");
  assert.match(text(snapshot) ?? "", /Market agentDemo agentTypeLease/);
  assert.match(text(snapshot) ?? "", /Client portal link is invalid\./);
  const path = read(page, "path");
  assert.equal(text(required(path, '[aria-current="step"]')), "Research");
  required(path, "button[data-path-phase]");
  const owner = required<HTMLSelectElement>(read(page, "board-controls"), "#detailOwner");
  assert.equal(owner.value, "joe");
  assert.deepEqual(
    [...owner.options].map((option) => option.value),
    ["", "joe", "dell"],
  );
});

test("closed deals preserve historical steps without overdue or move controls", () => {
  const page = render({
    deal: { ...deal, phase: "Closed", operating_state: "parked", outcome: "won", closed_value: 15000 },
    next_actions: actions,
  });
  assert.equal(text(required(page, "#ended-deal-steps")), "Open before this deal ended");
  const current = required(page, ".deal-current-action");
  assert.match(text(current) ?? "", /^Next action: Tour the suite/);
  assert.equal(current.hasAttribute("data-overdue"), false);
  assert.equal(page.querySelector(".deal-items-label"), null);
  assert.doesNotMatch(text(required(page, 'ul[aria-label="Other open steps"]')) ?? "", /days late/);
  assert.equal(page.querySelector("[data-revive], #detailOwner, [data-phase-move]"), null);
  assert.equal(read(page, "board-controls").getAttribute("data-available"), "false");
  assert.match(text(read(page, "snapshot")) ?? "", /OutcomeWon.*Closed value\$15,000\.00/);
});

test("parking shows the note and attribution before cutover and the reason after cutover", () => {
  const parked = {
    ...deal,
    operating_state: "parked",
    parking_note: "Demo hold",
    parking_reason: "client_paused",
    parked_by: "dell",
  };
  const legacy = render({ deal: parked, email_follow_ups: [] });
  assert.match(text(read(legacy, "parked")) ?? "", /Demo hold.*Dell/);
  required(read(legacy, "parked"), 'button[data-revive="demo-deal"]');
  assert.equal(read(legacy, "parking").getAttribute("data-next-parking"), "false");
  const migrated = render({ deal: parked, email_follow_ups: [], next_deal_saves: true });
  assert.match(text(read(migrated, "parked")) ?? "", /Client paused.*Demo hold/);
  assert.equal(read(migrated, "parking").getAttribute("data-next-parking"), "true");
  assert.equal(read(migrated, "path").querySelector("button[data-path-phase]"), null);
  const local = render({ deal: { ...parked, parking_note: "" } });
  assert.equal(text(read(local, "parking")), "ParkedRevive");
});

test("an Engine deal outside the board needs a write version for phase and owner controls", () => {
  const detail = { deal, email_follow_ups: [] };
  const withoutVersion = render(detail, { nextDealSaves: true, onBoard: false });
  assert.equal(read(withoutVersion, "board-controls").getAttribute("data-available"), "false");
  assert.equal(withoutVersion.querySelector("#detailOwner, button[data-path-phase]"), null);

  const withVersion = render({ ...detail, deal: { ...deal, seen: 0 } }, { nextDealSaves: true, onBoard: false });
  const owner = required<HTMLSelectElement>(read(withVersion, "board-controls"), "#detailOwner");
  assert.equal(owner.value, "joe");
  assert.deepEqual(
    [...owner.options].map((option) => option.value),
    ["joe", "dell"],
  );
  required(read(withVersion, "path"), "button[data-path-phase]");
});

test("a closed Engine deal keeps invoice and loss facts and attributes its checklist items", () => {
  const page = render({
    deal: {
      ...deal,
      phase: "Closed",
      outcome: "lost",
      lost_reason: "Client chose another suite",
      closed_on: "2026-12-14",
      operating_state: "parked",
      items: [{ ...otherItem, due_on: "2026-12-13" }],
    },
    next_actions: [{ id: otherItem.id, description: otherItem.title, owner: "dell" }],
    email_follow_ups: [],
  });
  const snapshot = read(page, "snapshot");
  assert.match(text(snapshot) ?? "", /OutcomeLostReason for lossClient chose another suiteClose date/);
  assert.match(text(required(snapshot, "li")) ?? "", /Confirm layout · Dell ·/);
  assert.equal(text(read(page, "invoice")), "Demo invoice");
  assert.equal(text(read(page, "parked")), "");
  assert.equal(page.querySelector("#detailOwner, [data-revive], .deal-current-action"), null);
});

test("a won Engine deal shows its saved close date and never a loss reason", () => {
  const facts = (closed_on: string | null) =>
    text(
      required(
        read(
          render({ deal: { ...deal, phase: "Closed", outcome: "won", closed_on }, email_follow_ups: [] }),
          "snapshot",
        ),
        ".deal-snapshot-facts",
      ),
    );
  assert.equal(facts("2026-12-14"), "OutcomeWonClose dateMon, Dec 14, 2026");
  assert.equal(facts(null), "OutcomeWon");
});

test("critical date controls respect availability and preserve the popover form contract", () => {
  const disabled = render({ email_follow_ups: [] });
  assert.equal(read(disabled, "add-critical-date").getAttribute("data-available"), "false");
  assert.equal(disabled.querySelector("#addDatePanel, [popovertarget='addDatePanel']"), null);
  assert.equal(disabled.querySelector("#deal-document-upload"), null);
  assert.equal(disabled.querySelector("#dealPortalWebsiteSkill"), null);
  const enabled = render({ email_follow_ups: [] }, { canAddDate: true });
  assert.equal(read(enabled, "add-critical-date").getAttribute("data-available"), "true");
  required(read(enabled, "dates"), '[popovertarget="addDatePanel"][data-detail-focus="add-date"]');
  const form = required(
    enabled,
    '#addDatePanel[popover][role="dialog"][aria-labelledby="addDateTitle"] #detailAddDateForm',
  );
  required(form, '#criticalDateKind[name="kind"][required] [value="loi_expiry"]');
  required(form, 'input[name="due_on"][type="date"][required]');
  required(form, 'input[name="source"][maxlength="1000"][required]');
  assert.equal(required(form, 'input[name="note"]').hasAttribute("required"), false);
  assert.equal(text(required(form, 'button[type="submit"]')), "Save critical date");
  required(enabled, 'a[data-deal-playbook][href="/knowledge?tab=playbook&deal=demo-deal"]');
  required(enabled, '#detailUpdated[title="Last updated"]');
  required(enabled, '[data-refresh-detail][aria-label="Refresh deal"]');
});

test("legacy prospect controls reflect pending outcomes and Engine saves", () => {
  const local = render({}, { prospect: true });
  const form = required(read(local, "prospect"), "#detailInactiveForm");
  assert.equal(text(required(form, 'button[type="submit"]')), "Mark inactive");
  required(form, 'input[name="reason"][required]');
  const pending = render({}, { prospect: true, pendingReason: "Demo reason" });
  assert.equal(text(required(pending, "#detailInactiveForm button")), "Check outcome");
  assert.equal(required<HTMLInputElement>(pending, "#detailInactiveForm input[readonly]").value, "Demo reason");
  assert.match(text(required(pending, "[data-prospect-status]")) ?? "", /Not confirmed yet/);
  assert.equal(render({}, { prospect: true, engineSaves: true }).querySelector("#detailInactiveForm"), null);
});

test("update and local step forms keep their separate labels, fields, and draft controls", () => {
  const update = required(render(), "form#detailUpdateForm[novalidate]");
  assert.equal(text(required(update, 'label[for="dealUpdate"]')), "Update");
  required(update, "textarea#dealUpdate[name='text'][required]");
  const disclosure = required(update, "#detailNextStepEditor");
  assert.equal(text(required(disclosure, "summary")), "Change next step");
  assert.equal(text(required(disclosure, 'label[for="dealUpdateStep"]')), "Next step");
  assert.equal(text(required(update, 'button[type="submit"]')), "Add update");
  required(update, "button[data-review-update-step][hidden]");
  required(update, "button[data-discard-update][hidden]");
  required(update, '#detailUpdateStatus[role="status"]');

  const step = required(render({}, { ownStep: true }), "#detailNextStepEditor form#detailUpdateForm");
  assert.equal(text(required(step, 'label[for="dealUpdateStep"]')), "Your next step");
  assert.equal(text(required(step, "#detailNoteEditor summary")), "Add a note");
  assert.equal(required(step, "textarea#dealUpdate").hasAttribute("required"), false);
  required(step, `input#dealUpdateDate[type="date"][min="${today}"]`);
  required(step, "#detailUpdateDateHint[hidden]");
  assert.equal(step.querySelector("#dealStepRepeat"), null);
  assert.equal(text(required(step, 'button[type="submit"]')), "Save next step");
});

test("a read-only session keeps the deal note but turns the box off and says why", () => {
  const note = (readOnly: boolean) => {
    const form = required(render({ email_follow_ups: [], next_deal_saves: true }, { readOnly }), "#overviewNoteForm");
    const box = required<HTMLTextAreaElement>(form, "#overviewNote");
    return [box.value, box.disabled, required(form, "#overviewNoteStatus").textContent];
  };
  assert.deepEqual(note(false), ["Demo unsaved note", false, ""]);
  assert.deepEqual(note(true), ["Demo unsaved note", true, "Changes are not saved in read-only view."]);
});
