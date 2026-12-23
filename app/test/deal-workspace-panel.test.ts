import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import type { CommandState } from "../src/ui/js/command-feedback.ts";
import {
  createDealWorkspacePanel,
  emptyOfferRounds,
  keepsDetailRead,
  retryButton,
  type WorkspacePanelDetail,
  type WorkspaceUpdateDraft,
} from "../src/ui/js/deal-workspace-panel.ts";
import { nextStepKey } from "../src/ui/js/local-deals-model.ts";
import { required } from "./test-values.ts";

type Ports = Parameters<typeof createDealWorkspacePanel<WorkspacePanelDetail, WorkspaceUpdateDraft>>[0];

const dealUuid = "00000000-0000-4000-8000-000000000042";
const baseDeal = { id: dealUuid, name: "Example Clinic", owner: "joe", seen: 9 };

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDetail(patch: Partial<WorkspacePanelDetail> = {}): WorkspacePanelDetail {
  return {
    deal: { ...baseDeal, ...patch.deal },
    documents: [],
    email_follow_ups: [],
    next_deal_saves: true,
    ...patch,
  };
}

function fixture(
  t: TestContext,
  options: {
    html?: string;
    url?: string;
    ports?: Partial<Ports>;
    panelDeal?: string | null;
    panelDetail?: WorkspacePanelDetail | null;
    selfActor?: string | null;
  } = {},
) {
  const html =
    options.html ??
    `<!doctype html>
    <div id="recordPanel">
      <button id="tab-overview" type="button"></button>
      <button id="tab-documents" type="button"></button>
      <button id="tab-client-portal" type="button" hidden></button>
      <button id="tab-plan" type="button" hidden></button>
      <button id="tab-analysis" type="button" hidden></button>
      <main id="panelBody">
        <p id="detailReadStatus"></p>
        <time id="detailUpdated"></time>
        <div class="deal-freshness"><button type="button" data-refresh-detail>Refresh</button></div>
      </main>
    </div>`;
  const jsdom = new JSDOM(html, { url: options.url ?? "https://app.example.test/deals" });
  t.after(() => jsdom.window.close());
  const { window } = jsdom;
  const { document } = window;
  const { el } = dom(document);

  // JSDOM lacks Popover API methods and :popover-open pseudo-class support.
  const openPopovers = new Set<Element>();
  const shownPopovers: string[] = [];
  const originalMatches = window.Element.prototype.matches;
  Object.defineProperty(window.Element.prototype, "matches", {
    configurable: true,
    value(this: Element, selector: string) {
      if (selector === ":popover-open") return openPopovers.has(this);
      return originalMatches.call(this, selector);
    },
  });
  window.HTMLElement.prototype.showPopover = function showPopover() {
    openPopovers.add(this);
    shownPopovers.push(this.id);
  };

  const state: { selfActor: string | null; panelDeal: string | null; panelDetail: WorkspacePanelDetail | null } = {
    selfActor: options.selfActor === undefined ? "joe" : options.selfActor,
    panelDeal: options.panelDeal === undefined ? dealUuid : options.panelDeal,
    panelDetail: options.panelDetail === undefined ? null : options.panelDetail,
  };
  const calls: [string, ...unknown[]][] = [];
  let workspaceTab = "overview";
  let pendingWorkspaceTab: string | null = null;
  let pendingActivityFocus = false;
  let updateDraft: WorkspaceUpdateDraft | null = null;
  let commandState: CommandState = {};

  // Client stub provides every method required by the intersected client ports in unit tests.
  const client = {
    getDeal: async () => ({}),
    getDealDocuments: async () => ({ documents: [] }),
    uploadDealDocument: async () => ({}),
    deleteDealDocument: async () => ({}),
    savePartnerRecord: async () => ({ ok: true, id: "record-1" }),
    getHeldInvoices: async () => ({ invoices: [] }),
    applyHeldInvoice: async () => ({ ok: true }),
    getClientCopy: async () => ({ snapshots: [] }),
    prepareClientCopy: async () => ({ ok: true }),
    releaseClientCopy: async () => ({ ok: true }),
  } as unknown as ReturnType<Ports["requireClient"]>;

  const boardSync = {
    requestRefresh(reason: string) {
      calls.push(["boardSync.requestRefresh", reason]);
    },
  };

  const ports: Ports = {
    document,
    window,
    state,
    escapeSelector: (value) => value.replace(/["\\]/g, "\\$&"),
    readPanelDetail: async (id) => makeDetail({ deal: { ...baseDeal, id } }),
    loadDealPane: async () => {
      calls.push(["loadDealPane"]);
    },
    refusePanelDetail: () => false,
    recordDocContext: (id, detail) => calls.push(["recordDocContext", id, detail.deal.id]),
    workspaceHtml: (detail) => [
      el("div", { id: "dealCommandCenter" }),
      el("p", { id: "detailReadStatus" }),
      el("time", { id: "detailUpdated" }),
      el("div", { "data-detail-read": "snapshot" }, el("p", null, detail.deal.name)),
      el("div", { id: "dealHeldInvoices" }),
      el("div", { id: "dealPortalWebsiteSkill" }),
      el("div", { id: "deal-client-copy" }),
      el("div", { id: "dealToursContent" }),
      el("div", { id: "deal-document-upload" }),
      el("div", { id: "dealRfpLoi" }),
      el("div", { id: "dealOfferRounds" }),
    ],
    showPanelTitle: (name) => calls.push(["showPanelTitle", name]),
    renderWorkspaceFacts: (detail) => calls.push(["renderWorkspaceFacts", detail.deal.id]),
    syncUpdateForm: () => calls.push(["syncUpdateForm"]),
    getUpdateDraft: () => updateDraft,
    updateStepChanged: () => false,
    resolvedDealDate: (input) => input.value || null,
    getCommandState: () => commandState,
    discardUpdate: (id) => calls.push(["discardUpdate", id]),
    enhanceDealDate: (input, label, changed) => calls.push(["enhanceDealDate", input?.name ?? null, label, changed]),
    mountDealSharedNote: (detail) => calls.push(["mountDealSharedNote", detail.deal.id]),
    mountClientCopy: (host, cfg) => {
      calls.push(["mountClientCopy", host.id, cfg]);
      host.append(el("span", null, "Client copy mounted"));
      return { dispose: () => {} };
    },
    mountCommandCenter: (detail, engineMode) => calls.push(["mountCommandCenter", detail.deal.id, engineMode]),
    updateCommandCenter: (detail) => calls.push(["updateCommandCenter", detail.deal.id]),
    getWorkspaceTab: () => workspaceTab,
    getPendingWorkspaceTab: () => pendingWorkspaceTab,
    selectWorkspaceTab: (id, opts) => {
      workspaceTab = id;
      pendingWorkspaceTab = null;
      calls.push(["selectWorkspaceTab", id, opts]);
    },
    renderPlan: (detail) => calls.push(["renderPlan", detail.deal.id]),
    disposeDealPlan: () => calls.push(["disposeDealPlan"]),
    disposeOverviewPanels: () => {
      calls.push(["disposeOverviewPanels"]);
      panel.disposeOverviewSubPanels();
    },
    disposePanelCallReview: () => calls.push(["disposePanelCallReview"]),
    disposeActivityAttribution: () => calls.push(["disposeActivityAttribution"]),
    mountPanelActivityAttribution: () => calls.push(["mountPanelActivityAttribution"]),
    disposePanelEmailFollowups: () => calls.push(["disposePanelEmailFollowups"]),
    mountPanelEmailFollowups: async (dealId) => {
      calls.push(["mountPanelEmailFollowups", dealId]);
    },
    disposeActivityPane: () => calls.push(["disposeActivityPane"]),
    mountActivityPane: (detail) => calls.push(["mountActivityPane", detail.deal.id]),
    focusOpenActivityItem: () => calls.push(["focusOpenActivityItem"]),
    openDealActivity: () => calls.push(["openDealActivity"]),
    consumePendingActivityFocus: () => {
      if (!pendingActivityFocus) return false;
      pendingActivityFocus = false;
      return true;
    },
    focusedChecklistItem: () => null,
    revealOverviewControl: (node) => calls.push(["revealOverviewControl", node?.tagName ?? null]),
    revealCurrentPhase: () => calls.push(["revealCurrentPhase"]),
    mountChecklist: (detail) => calls.push(["mountChecklist", detail.deal.id]),
    updateChecklist: (detail) => calls.push(["updateChecklist", detail.deal.id]),
    mountDealInstallment: (detail) => calls.push(["mountDealInstallment", detail.deal.id]),
    refreshDealInstallment: () => calls.push(["refreshDealInstallment"]),
    mountClientPortal: () => calls.push(["mountClientPortal"]),
    patchSuggestions: (current, fresh) =>
      calls.push(["patchSuggestions", current.dataset.detailRead, fresh.textContent]),
    loadSuggestionEmails: (detail) => calls.push(["loadSuggestionEmails", detail.deal.id]),
    readProposalAsks: (detail) => calls.push(["readProposalAsks", detail.deal.id]),
    mountHeldInvoices: (host, cfg) => {
      calls.push(["mountHeldInvoices", host.id, cfg]);
      return {
        refresh: async () => {
          calls.push(["heldInvoices.refresh"]);
        },
        dispose: () => calls.push(["heldInvoices.dispose"]),
      };
    },
    mountDealSkills: (hosts, dealId, hasPortal, request) => {
      calls.push(["mountDealSkills", hosts.map((h) => h.id), dealId, hasPortal, request]);
      return {
        refresh: async () => {
          calls.push(["dealSkills.refresh"]);
          return [];
        },
        dispose: () => {
          calls.push(["dealSkills.dispose"]);
        },
      };
    },
    getPrivateSession: () => ({
      engineSignIn: true,
      fetch: async (path, init) => {
        calls.push(["session.fetch", path, init]);
        return new Response("ok");
      },
      verify: async (opts) => {
        calls.push(["session.verify", opts]);
      },
    }),
    requireClient: () => client,
    requireBoardSync: () => boardSync,
    dealFetch: async (path, init) => {
      calls.push(["dealFetch", path, init]);
      return new Response("{}");
    },
    planTours: () => true,
    dealsSaveToEngine: () => true,
    writeWorkspaceHistory: (data, url, push) => calls.push(["writeWorkspaceHistory", data, String(url), push]),
    runFollowUp: async (key, step) => {
      calls.push(["runFollowUp", key, step]);
      return { status: "ok" };
    },
    openFiledDocumentText: (docId) => calls.push(["openFiledDocumentText", docId]),
    now: () => new Date("2026-12-23T12:00:00.000Z"),
    loadTourPlans: async () => ({
      mountDealTourPlans: () => ({
        hasUnsavedChanges: () => false,
        confirmLeave: () => true,
        dispose: () => {},
      }),
    }),
    loadTours: async () => [
      {
        mountDealTours: () => ({
          hasUnsavedChanges: () => false,
          confirmLeave: () => true,
          dispose: () => {},
        }),
      },
      { createPlannerClient: () => ({}) },
    ],
    loadDocuments: async () => ({
      mountDealDocumentUpload: () => ({
        update: () => {},
        hasUnsavedChanges: () => false,
        confirmLeave: () => true,
        dispose: () => {},
      }),
      mountDealDocuments: () => ({
        refresh: async () => {},
        dispose: () => {},
      }),
      mountDealOfferRounds: () => ({
        update: () => {},
        dispose: () => {},
      }),
      mountDealRfpLoi: () => ({
        refresh: () => {},
        dispose: () => {},
      }),
    }),
    ...options.ports,
  };

  const panel = createDealWorkspacePanel(ports);
  return {
    document,
    window,
    el,
    state,
    calls,
    panel,
    openPopovers,
    shownPopovers,
    setWorkspaceTab(tab: string) {
      workspaceTab = tab;
    },
    setPendingWorkspaceTab(tab: string | null) {
      pendingWorkspaceTab = tab;
    },
    setPendingActivityFocus(value: boolean) {
      pendingActivityFocus = value;
    },
    setUpdateDraft(draft: WorkspaceUpdateDraft | null) {
      updateDraft = draft;
    },
    setCommandState(next: CommandState) {
      commandState = next;
    },
  };
}

test("restoreDetailFocus preserves contained focus, matches detailFocus keys, falls back to refresh, and matches id", (t) => {
  const { document, panel } = fixture(t);
  const root = document.createElement("section");
  const inside = document.createElement("button");
  inside.textContent = "Inside";
  const matched = document.createElement("button");
  matched.dataset.detailFocus = "step:1";
  const byIdBtn = document.createElement("button");
  byIdBtn.id = "focusById";
  root.append(inside, matched, byIdBtn);
  document.body.append(root);

  panel.restoreDetailFocus(root, null);
  assert.notEqual(document.activeElement, inside);

  panel.restoreDetailFocus(root, inside);
  assert.equal(document.activeElement, inside);

  const detachedKey = document.createElement("button");
  detachedKey.dataset.detailFocus = "step:1";
  panel.restoreDetailFocus(root, detachedKey);
  assert.equal(document.activeElement, matched);

  const missingKey = document.createElement("button");
  missingKey.dataset.detailFocus = "gone-key";
  panel.restoreDetailFocus(root, missingKey);
  assert.equal(
    document.activeElement,
    required(document.querySelector(".deal-freshness [data-refresh-detail]")),
    "falls back to refresh control when detailFocus key disappeared",
  );

  const detachedId = document.createElement("button");
  detachedId.id = "focusById";
  panel.restoreDetailFocus(root, detachedId);
  assert.equal(document.activeElement, byIdBtn);
});

test("replaceActivityRead replaces wholesale unless #activityNote is focused and enabled in fresh markup", (t) => {
  const { document, panel } = fixture(t);
  const host = required(document.getElementById("panelBody"));

  const current = document.createElement("div");
  current.dataset.detailRead = "activity";
  current.innerHTML =
    '<div class="activity-wrap"><p class="old-banner">Old</p><form id="noteForm"><textarea id="activityNote"></textarea></form></div><div class="activity-pane">Old pane</div>';
  host.append(current);

  const freshWholesale = document.createElement("div");
  freshWholesale.dataset.detailRead = "activity";
  freshWholesale.innerHTML = '<div class="activity-pane">Replaced pane</div>';
  const replaced = panel.replaceActivityRead(current, freshWholesale, null);
  assert.equal(replaced, freshWholesale);
  assert.equal(host.querySelector(".activity-pane")?.textContent, "Replaced pane");

  // Re-create with focused textarea so native undo history stays attached.
  const live = document.createElement("div");
  live.dataset.detailRead = "activity";
  live.innerHTML =
    '<div class="activity-wrap"><p class="stale-before">Stale</p><form id="noteForm"><textarea id="activityNote">Draft</textarea></form><p class="stale-after">Old after</p></div><div class="activity-pane">Old pane</div>';
  host.replaceChildren(live);
  const textarea = required(live.querySelector<HTMLTextAreaElement>("#activityNote"));
  const form = required(textarea.form);
  textarea.focus();

  const freshInPlace = document.createElement("div");
  freshInPlace.dataset.detailRead = "activity";
  freshInPlace.setAttribute("data-open", "");
  freshInPlace.innerHTML =
    '<div class="activity-wrap"><form id="noteForm"><textarea id="activityNote"></textarea></form><p class="new-after">Updated count</p></div><div class="activity-pane">New pane</div>';

  const kept = panel.replaceActivityRead(live, freshInPlace, textarea);
  assert.equal(kept, live);
  assert.equal(live.querySelector("#activityNote"), textarea, "keeps exact textarea instance");
  assert.equal(live.querySelector("#noteForm"), form, "keeps exact form instance");
  assert.equal(live.querySelector(".stale-before"), null);
  assert.equal(live.querySelector(".stale-after"), null);
  assert.equal(live.querySelector(".new-after")?.textContent, "Updated count");
  assert.equal(live.querySelector(".activity-pane")?.textContent, "New pane");
  assert.equal(live.hasAttribute("data-open"), true);
});

test("detailReadView and restoreDetailReadView preserve open disclosures, scroll offsets, popovers, and date asks", (t) => {
  const { document, panel, openPopovers, shownPopovers } = fixture(t);
  const host = required(document.getElementById("panelBody"));

  const buildSection = (noteOpen: boolean, historyOpen: boolean, meetingOpen: boolean, todoOpen: boolean) => {
    const section = document.createElement("div");
    section.innerHTML = `
      <div class="deal-path"></div>
      <div class="activity-list"></div>
      <details class="updates-history" ${historyOpen ? "open" : ""}></details>
      <div class="deal-note" data-id="note-1"><details ${noteOpen ? "open" : ""}><summary>Note</summary></details></div>
      <details data-meeting-id="meet-1" ${meetingOpen ? "open" : ""}><summary>Meeting 1</summary></details>
      <details data-meeting-id="meet-2" open><summary>Meeting 2</summary></details>
      <div data-todo="todo-1"><details ${todoOpen ? "open" : ""}><summary>Todo</summary></details></div>
      <div class="date-panel" id="datePop"></div>
      <form data-date-decision="date-1">
        <button type="button" data-date-ask="dropped">Drop</button>
        <div class="date-reason" ${noteOpen ? "" : "hidden"}>
          <input name="reason" value="Pending lender review" />
          <button type="submit" value="dropped">Save</button>
        </div>
      </form>
      <button id="insideBtn" type="button">Action</button>
    `;
    return section;
  };

  const current = buildSection(true, true, true, true);
  current.scrollLeft = 42;
  required(current.querySelector(".deal-path")).scrollLeft = 115;
  required(current.querySelector(".activity-list")).scrollTop = 88;
  openPopovers.add(required(current.querySelector("#datePop")));
  host.append(current);
  required(current.querySelector<HTMLButtonElement>("#insideBtn")).focus();

  const view = panel.detailReadView(current);
  assert.equal(view.focused, current.querySelector("#insideBtn"));
  assert.equal(view.oldScroll, 42);
  assert.equal(view.pathScroll, 115);
  assert.equal(view.activityScroll, 88);
  assert.equal(view.openDate, "datePop");
  assert.deepEqual([...view.expanded], ["note-1"]);
  assert.deepEqual([...view.openMeetings], ["meet-1", "meet-2"]);
  assert.deepEqual([...view.openTodos], ["todo-1"]);
  assert.deepEqual(view.dateAsks, [["date-1", "dropped", "Pending lender review"]]);

  // Simulate meeting-2 having been closed in current before capture.
  required(current.querySelector<HTMLDetailsElement>('details[data-meeting-id="meet-2"]')).open = false;
  const viewClosedMeet2 = panel.detailReadView(current);

  const fresh = buildSection(false, false, false, false);
  host.replaceChildren(fresh);
  panel.restoreDetailReadView(fresh, viewClosedMeet2);

  assert.equal(fresh.scrollLeft, 42);
  assert.equal(required(fresh.querySelector(".deal-path")).scrollLeft, 115);
  assert.equal(required(fresh.querySelector(".activity-list")).scrollTop, 88);
  assert.equal(required(fresh.querySelector<HTMLDetailsElement>(".updates-history")).open, true);
  assert.equal(required(fresh.querySelector<HTMLDetailsElement>(".deal-note details")).open, true);
  assert.equal(required(fresh.querySelector<HTMLDetailsElement>('details[data-meeting-id="meet-1"]')).open, true);
  assert.equal(required(fresh.querySelector<HTMLDetailsElement>('details[data-meeting-id="meet-2"]')).open, false);
  assert.equal(required(fresh.querySelector<HTMLDetailsElement>("[data-todo] > details")).open, true);
  assert.deepEqual(shownPopovers, ["datePop"]);
  const restoredForm = required(fresh.querySelector<HTMLFormElement>('[data-date-decision="date-1"]'));
  assert.equal(required(restoredForm.querySelector<HTMLElement>(".date-reason")).hidden, false);
  assert.equal(
    required(restoredForm.querySelector<HTMLInputElement>('[name="reason"]')).value,
    "Pending lender review",
  );
});

test("keepsDetailRead preserves active controls when availability and parking flags are unchanged", (t) => {
  const { document } = fixture(t);
  const make = (read: string, attrs: Record<string, string> = {}, html = "") => {
    const node = document.createElement("div");
    node.dataset.detailRead = read;
    for (const [k, v] of Object.entries(attrs)) node.dataset[k] = v;
    node.innerHTML = html;
    return node;
  };

  assert.equal(
    keepsDetailRead(make("path", {}, '<form class="deal-path-ask"></form>'), make("path")),
    true,
    "path with open ask stays",
  );
  assert.equal(keepsDetailRead(make("path"), make("path")), false);
  assert.equal(
    keepsDetailRead(make("board-controls", { available: "true" }), make("board-controls", { available: "true" })),
    true,
  );
  assert.equal(
    keepsDetailRead(make("board-controls", { available: "true" }), make("board-controls", { available: "false" })),
    false,
  );
  assert.equal(
    keepsDetailRead(make("add-critical-date", { available: "true" }), make("add-critical-date", { available: "true" })),
    true,
  );
  assert.equal(
    keepsDetailRead(make("overview-note", { canNote: "true" }), make("overview-note", { canNote: "true" })),
    true,
  );
  assert.equal(
    keepsDetailRead(make("overview-note", { canNote: "true" }), make("overview-note", { canNote: "false" })),
    false,
  );
  assert.equal(
    keepsDetailRead(
      make("parking", { parked: "false", nextParking: "true", available: "true" }),
      make("parking", { parked: "false", nextParking: "true", available: "true" }),
    ),
    true,
  );
  assert.equal(
    keepsDetailRead(
      make("parking", { parked: "false", nextParking: "true", available: "true" }),
      make("parking", { parked: "true", nextParking: "true", available: "true" }),
    ),
    false,
  );
  assert.equal(keepsDetailRead(make("snapshot"), make("snapshot")), false);
});

test("patchDetailRead and replaceDetailRead dispatch checklist, suggestions, invoice summary, and read-specific hooks", (t) => {
  const { document, panel, calls, setWorkspaceTab } = fixture(t);
  const host = required(document.getElementById("panelBody"));
  const detail = makeDetail();

  host.innerHTML = `
    <div data-detail-read="checklist"></div>
    <div data-detail-read="suggested">Old</div>
    <div data-detail-read="invoice"><div data-invoice-summary><span>$100</span></div><div id="dealInstallment">Keep me</div></div>
    <div data-detail-read="updates"><p>Old update</p></div>
    <div data-detail-read="client-website"><template><p>Old</p></template></div>
    <div data-detail-read="add-critical-date" data-available="false"></div>
    <div data-detail-read="activity"><div class="activity-pane">Old</div></div>
  `;

  const fresh = (read: string, html: string, attrs: Record<string, string> = {}) => {
    const node = document.createElement("div");
    node.dataset.detailRead = read;
    for (const [k, v] of Object.entries(attrs)) node.dataset[k] = v;
    node.innerHTML = html;
    return node;
  };

  panel.patchDetailRead(fresh("checklist", "<p>New</p>"), detail);
  assert.deepEqual(calls.at(-1), ["updateChecklist", dealUuid]);

  panel.patchDetailRead(fresh("suggested", "<p>New</p>"), detail);
  assert.deepEqual(calls.at(-1), ["patchSuggestions", "suggested", "New"]);

  const installment = required(host.querySelector("#dealInstallment"));
  panel.patchDetailRead(fresh("invoice", "<div data-invoice-summary><span>$250</span></div>"), detail);
  assert.equal(host.querySelector("#dealInstallment"), installment, "keeps mounted installment widget");
  assert.equal(host.querySelector("[data-invoice-summary]")?.textContent, "$250");

  // When fresh invoice removes summary, full replacement runs and remounts installment.
  panel.patchDetailRead(fresh("invoice", "<p>Cleared</p>"), detail);
  assert.ok(calls.some(([name]) => name === "mountDealInstallment"));

  panel.patchDetailRead(fresh("updates", "<p>Fresh update</p>"), detail);
  assert.ok(calls.some(([name]) => name === "disposeActivityAttribution"));
  assert.ok(calls.some(([name]) => name === "mountPanelActivityAttribution"));

  setWorkspaceTab("client-portal");
  panel.patchDetailRead(fresh("client-website", "<template><p>New portal</p></template>"), detail);
  assert.ok(calls.some(([name]) => name === "mountClientPortal"));

  panel.patchDetailRead(
    fresh("add-critical-date", '<form id="detailAddDateForm"><input name="due_on" /></form>', { available: "true" }),
    detail,
  );
  assert.ok(calls.some(([name, field, label]) => name === "enhanceDealDate" && field === "due_on" && label === "Date"));

  panel.patchDetailRead(fresh("activity", '<div class="activity-pane">New</div>'), detail);
  assert.ok(calls.some(([name]) => name === "disposeActivityPane"));
  assert.ok(calls.some(([name]) => name === "mountActivityPane"));
});

test("discardStaleStepDraft discards only an untouched step draft whose remote step changed", (t) => {
  const { document, panel, calls, setUpdateDraft, setCommandState } = fixture(t);
  const host = required(document.getElementById("panelBody"));
  host.innerHTML =
    '<form id="detailUpdateForm"><select name="cadence"></select><input name="date" value="2026-12-30" /></form>';

  const currentStep = { id: "step-1", change_id: 4, owner: "joe", description: "Call client", status: "open" };
  setUpdateDraft({ id: dealUuid, text: "", date: "2026-12-30", reviewed: { currentStep } });

  // Unchanged remote step keeps draft.
  panel.discardStaleStepDraft(makeDetail({ next_actions: [currentStep] }), dealUuid);
  assert.equal(calls.length, 0);

  // Pending next-step command keeps draft even if remote changed.
  setCommandState({
    [nextStepKey(dealUuid)]: {
      operationKey: nextStepKey(dealUuid),
      request: { deal: dealUuid, idempotency_key: "cmd-1" },
      status: "pending",
      attempts: 1,
      since: 0,
      reason: null,
      code: null,
      hint: null,
      message: null,
    },
  });
  panel.discardStaleStepDraft(makeDetail({ next_actions: [{ ...currentStep, change_id: 5 }] }), dealUuid);
  assert.equal(calls.length, 0);

  // Dirty note text keeps draft.
  setCommandState({});
  setUpdateDraft({ id: dealUuid, text: "Draft note", date: "2026-12-30", reviewed: { currentStep } });
  panel.discardStaleStepDraft(makeDetail({ next_actions: [{ ...currentStep, change_id: 5 }] }), dealUuid);
  assert.equal(calls.length, 0);

  // Untouched draft with changed remote change_id discards draft.
  setUpdateDraft({ id: dealUuid, text: "", date: "2026-12-30", reviewed: { currentStep } });
  panel.discardStaleStepDraft(makeDetail({ next_actions: [{ ...currentStep, change_id: 5 }] }), dealUuid);
  assert.deepEqual(calls, [["discardUpdate", dealUuid]]);
});

test("updateDetailTimestamp stamps #recordPanel and #detailUpdated deterministically", (t) => {
  const { document, window, panel } = fixture(t);
  panel.updateDetailTimestamp();
  const iso = "2026-12-23T12:00:00.000Z";
  assert.equal(required(document.getElementById("recordPanel")).dataset.updated, iso);
  const time = document.getElementById("detailUpdated");
  assert.ok(time instanceof window.HTMLTimeElement);
  assert.equal(time.dateTime, iso);
  assert.match(time.textContent ?? "", /Updated/);
});

test("refreshEvidence ignores stale sequences and closed sections, and preserves expanded summaries", async (t) => {
  const evidenceDeferred = deferred<Awaited<ReturnType<NonNullable<Ports["loadEvidence"]>>>>();
  let evidenceCount = 0;
  const { document, panel } = fixture(t, {
    ports: {
      loadEvidence: async () => {
        evidenceCount += 1;
        if (evidenceCount === 1) return evidenceDeferred.promise;
        return {
          threads: { state: "ready", count: 1, items: [{ title: "Lease review", when: "2026-12-20T10:00:00Z" }] },
          meetings: { state: "ready", count: 0, items: [] },
        };
      },
    },
  });
  const host = required(document.getElementById("panelBody"));
  host.innerHTML =
    '<details id="panelEvidenceSection" open><summary>Evidence</summary><div id="panelEvidence"><details open><summary><span>Lease review</span><time datetime="2026-12-20T10:00:00Z">Old</time></summary></details></div></details>';

  const detail = makeDetail();
  const seq = panel.readSequence();
  const stalePromise = panel.refreshEvidence(detail, dealUuid, seq);
  panel.invalidateReads();
  evidenceDeferred.resolve({
    threads: { state: "ready", count: 1, items: [{ title: "Stale thread", when: "2026-12-19T10:00:00Z" }] },
    meetings: { state: "ready", count: 0, items: [] },
  });
  await stalePromise;
  assert.equal(host.querySelector("#panelEvidence")?.textContent?.includes("Stale thread"), false);

  // Active sequence renders fresh evidence and keeps expanded details open when summary text matches.
  await panel.refreshEvidence(detail, dealUuid, panel.readSequence());
  const firstSummary = required(host.querySelector("#panelEvidence details summary")).textContent;
  assert.match(firstSummary ?? "", /Lease review/);
  required(host.querySelector<HTMLDetailsElement>("#panelEvidence details")).open = true;

  // Trigger a second distinct render keeping the open state on the same summary text.
  const second = fixture(t, {
    ports: {
      loadEvidence: async () => ({
        threads: {
          state: "ready",
          count: 2,
          items: [
            { title: "Lease review", when: "2026-12-20T10:00:00Z" },
            { title: "Floor plan", when: "2026-12-21T10:00:00Z" },
          ],
        },
        meetings: { state: "ready", count: 0, items: [] },
      }),
    },
  });
  required(second.document.getElementById("panelBody")).innerHTML =
    `<details id="panelEvidenceSection" open><div id="panelEvidence"><details open><summary>${firstSummary}</summary></details></div></details>`;
  await second.panel.refreshEvidence(detail, dealUuid, second.panel.readSequence());
  const details = [...second.document.querySelectorAll<HTMLDetailsElement>("#panelEvidence details")];
  assert.equal(details.length, 2);
  assert.equal(details[0]?.open, true, "keeps expanded summary open");
  assert.equal(details[1]?.open, false);

  // Closed evidence section does not update DOM.
  const closedSection = second.document.getElementById("panelEvidenceSection");
  assert.ok(closedSection instanceof second.window.HTMLDetailsElement);
  closedSection.open = false;
  required(second.document.getElementById("panelEvidence")).textContent = "Closed";
  await second.panel.refreshEvidence(detail, dealUuid, second.panel.readSequence());
  assert.equal(required(second.document.getElementById("panelEvidence")).textContent, "Closed");
});

test("patchPanel applies DOM patches and tab-gated refreshes", async (t) => {
  const { document, window, panel, calls, setWorkspaceTab } = fixture(t);
  const host = required(document.getElementById("panelBody"));
  host.innerHTML = `
    <p id="detailReadStatus">Old error</p>
    <select id="detailOwner"><option value="joe">Joe</option><option value="dell">Dell</option></select>
    <div data-detail-read="snapshot"><p>Old Name</p></div>
  `;
  const detail = makeDetail({ deal: { ...baseDeal, name: "Updated Clinic", owner: "dell" } });

  await panel.patchPanel(detail, dealUuid, panel.readSequence());
  assert.equal(required(document.getElementById("detailReadStatus")).textContent, "");
  const ownerSelect = document.getElementById("detailOwner");
  assert.ok(ownerSelect instanceof window.HTMLSelectElement);
  assert.equal(ownerSelect.value, "dell");
  assert.equal(host.querySelector('[data-detail-read="snapshot"]')?.textContent, "Updated Clinic");
  assert.ok(calls.some(([name, title]) => name === "showPanelTitle" && title === "Updated Clinic"));
  assert.ok(calls.some(([name]) => name === "refreshDealInstallment"));

  // Hidden active tab falls back to overview, and non-overview tab skips installment refresh.
  calls.length = 0;
  setWorkspaceTab("plan");
  required(document.getElementById("tab-plan")).hidden = true;
  await panel.patchPanel(detail, dealUuid, panel.readSequence());
  assert.ok(calls.some(([name, tab]) => name === "selectWorkspaceTab" && tab === "overview"));
  assert.equal(
    calls.some(([name]) => name === "refreshDealInstallment"),
    false,
  );
});

test("refreshPanel drops a stale Deal A read after navigating to Deal B", async (t) => {
  const dealA = dealUuid;
  const dealB = "00000000-0000-4000-8000-000000000099";
  const readA = deferred<WorkspacePanelDetail>();
  const readB = deferred<WorkspacePanelDetail>();
  const { state, panel, calls } = fixture(t, {
    panelDeal: dealA,
    ports: {
      readPanelDetail: async (id) => (id === dealA ? readA.promise : readB.promise),
    },
  });

  const pendingA = panel.refreshPanel();
  const currentDetail = () => state.panelDetail;

  // Navigate to Deal B as openWorkspace does: invalidate in-flight reads and switch panelDeal.
  panel.invalidateReads();
  state.panelDeal = dealB;
  state.panelDetail = null;
  const pendingB = panel.refreshPanel();
  readB.resolve(makeDetail({ deal: { ...baseDeal, id: dealB, name: "Deal B Clinic" } }));
  assert.equal(await pendingB, true);
  assert.equal(currentDetail()?.deal.id, dealB);

  // Deal A's slower read lands afterward and must not overwrite Deal B's detail or Doc context.
  readA.resolve(makeDetail({ deal: { ...baseDeal, id: dealA, name: "Deal A Clinic" } }));
  assert.equal(await pendingA, false);
  assert.equal(currentDetail()?.deal.id, dealB);
  assert.equal(currentDetail()?.deal.name, "Deal B Clinic");
  const docContextCalls = calls.filter(([name]) => name === "recordDocContext");
  assert.deepEqual(docContextCalls, [["recordDocContext", dealB, dealB]]);
});

test("refreshPanel deduplicates in-flight reads, queues changed follow-ups, handles fresh override, and shows fallback error UI", async (t) => {
  const firstRead = deferred<WorkspacePanelDetail>();
  const secondRead = deferred<WorkspacePanelDetail>();
  let reads = 0;
  const { document, state, panel, calls } = fixture(t, {
    ports: {
      readPanelDetail: async () => {
        reads += 1;
        if (reads === 1) return firstRead.promise;
        if (reads === 2) return secondRead.promise;
        throw new Error("Network down");
      },
    },
  });

  // Returns false when no deal is open.
  state.panelDeal = null;
  assert.equal(await panel.refreshPanel(), false);
  state.panelDeal = dealUuid;

  // Concurrent refresh with changed:true coalesces and schedules one follow-up read.
  const p1 = panel.refreshPanel();
  const p2 = panel.refreshPanel({ changed: true });
  assert.equal(p1, p2);
  assert.equal(reads, 1);

  firstRead.resolve(makeDetail({ deal: { ...baseDeal, name: "First Snapshot" } }));
  secondRead.resolve(makeDetail({ deal: { ...baseDeal, name: "Second Snapshot" } }));
  assert.equal(await p1, true);
  assert.equal(reads, 2);
  assert.equal(state.panelDetail?.deal.name, "Second Snapshot");
  assert.equal(required(document.getElementById("tab-client-portal")).hidden, false);
  assert.ok(calls.some(([name, title]) => name === "showPanelTitle" && title === "First Snapshot"));
  assert.ok(calls.some(([name, title]) => name === "showPanelTitle" && title === "Second Snapshot"));

  // Error with #detailReadStatus present updates status in place.
  assert.equal(await panel.refreshPanel({ fresh: true }), false);
  assert.equal(required(document.getElementById("detailReadStatus")).textContent, "Updates temporarily unavailable");

  // Error without #detailReadStatus replaces #panelBody with status + Retry button.
  required(document.getElementById("panelBody")).replaceChildren();
  assert.equal(await panel.refreshPanel({ fresh: true }), false);
  assert.match(required(document.getElementById("panelBody")).textContent ?? "", /Updates temporarily unavailable/);
  assert.ok(document.querySelector('#panelBody button[data-refresh-detail=""]'));
});

test("paintPanel runs all mounting hooks, focuses deep-linked todo or activity, and wires date/held-invoice/skills callbacks", async (t) => {
  let heldApplied: (() => void) | undefined;
  let skillsRequest: ((path: string, init: RequestInit) => Promise<Response>) | undefined;
  let skillsHasPortal: (() => boolean) | undefined;
  let dateChanged: ((raw: string) => void) | undefined;

  const { document, window, state, panel, calls, setPendingWorkspaceTab, setPendingActivityFocus, setUpdateDraft } =
    fixture(t, {
      ports: {
        focusedChecklistItem: () => "todo-9",
        workspaceHtml: (detail, engineMode) => {
          const { el } = dom(document);
          return [
            el("div", { id: "dealCommandCenter", "data-engine": String(engineMode) }),
            el("p", { id: "detailReadStatus" }),
            el("time", { id: "detailUpdated" }),
            el(
              "div",
              { class: "deal-path" },
              el("details", { "data-focused": "" }, el("summary", null, "Focused step")),
            ),
            el(
              "details",
              { id: "detailNoteEditor" },
              el("summary", null, "Note"),
              el(
                "form",
                { id: "detailUpdateForm" },
                el("input", { name: "date", value: "2026-12-25" }),
                el("button", { type: "button", "data-discard-update": "" }, "Discard"),
              ),
            ),
            el("details", { id: "detailNextStepEditor" }, el("summary", null, "Step")),
            el("form", { id: "detailAddDateForm" }, el("input", { name: "due_on" })),
            el("div", { id: "deal-client-copy" }),
            el("div", { id: "dealHeldInvoices" }),
            el("div", { id: "dealPortalWebsiteSkill" }),
            el("div", { id: "dealToursContent" }),
            el("div", { id: "deal-document-upload" }),
            el("div", { id: "dealRfpLoi" }),
            el("div", { id: "dealOfferRounds" }),
            el("p", null, detail.deal.name),
          ];
        },
        enhanceDealDate: (input, label, changed) => {
          calls.push(["enhanceDealDate", input?.name ?? null, label]);
          if (changed) dateChanged = changed;
        },
        mountHeldInvoices: (host, cfg) => {
          calls.push(["mountHeldInvoices", host.id]);
          heldApplied = cfg.onApplied;
          return { refresh: async () => {}, dispose: () => calls.push(["heldInvoices.dispose"]) };
        },
        mountDealSkills: (hosts, dealId, hasPortal, request) => {
          calls.push(["mountDealSkills", hosts.map((h) => h.id), dealId]);
          skillsHasPortal = hasPortal;
          skillsRequest = request;
          return {
            refresh: async () => [],
            dispose: () => {
              calls.push(["dealSkills.dispose"]);
            },
          };
        },
      },
    });

  const detail = makeDetail({
    deal: { ...baseDeal, client_portal_url: "https://portal.example.test/deal" },
    checklist: { workflow: { state: "current" } },
  });
  state.panelDetail = detail;
  const draft: WorkspaceUpdateDraft = {
    id: dealUuid,
    text: "Pending note",
    date: "2026-12-25",
    reviewed: {},
  };
  setUpdateDraft(draft);
  setPendingWorkspaceTab("documents");
  setPendingActivityFocus(true);

  panel.paintPanel(detail);

  assert.equal(document.activeElement, document.querySelector(".deal-path [data-focused] > summary"));
  const noteEditor = document.getElementById("detailNoteEditor");
  const stepEditor = document.getElementById("detailNextStepEditor");
  assert.ok(noteEditor instanceof window.HTMLDetailsElement);
  assert.ok(stepEditor instanceof window.HTMLDetailsElement);
  assert.equal(noteEditor.open, true);
  assert.equal(stepEditor.open, true);
  assert.ok(calls.some(([name]) => name === "mountClientCopy"));
  assert.ok(calls.some(([name]) => name === "mountHeldInvoices"));
  assert.ok(calls.some(([name]) => name === "mountDealSkills"));
  assert.ok(calls.some(([name, tab]) => name === "selectWorkspaceTab" && tab === "documents"));
  assert.ok(calls.some(([name]) => name === "openDealActivity"));
  assert.ok(calls.some(([name]) => name === "focusOpenActivityItem"));
  assert.ok(panel.getToursPanel());
  assert.ok(panel.getDocumentsPanel());

  // Date editor callback mutates draft and syncs form.
  required(dateChanged)("2026-12-29");
  assert.equal(draft.date, "2026-12-29");

  // Skills callback fetches and verifies session fresh, and reads current portal url.
  assert.equal(required(skillsHasPortal)(), true);
  await required(skillsRequest)("/api/doc", { method: "POST" });
  assert.ok(calls.some(([name, path]) => name === "session.fetch" && path === "/api/doc"));
  assert.ok(calls.some(([name]) => name === "session.verify"));

  // Held invoice onApplied refreshes board sync.
  required(heldApplied)();
  assert.ok(calls.some(([name, reason]) => name === "boardSync.requestRefresh" && reason === "deal-update"));
});

test("createDealToursPanel handles unavailable mode, lazy plan/legacy loads, error retry, and disposal", async (t) => {
  // Engine mode without planTours shows unavailable without loading modules.
  const unavailable = fixture(t, {
    html: '<div id="dealToursContent"></div>',
    ports: { planTours: () => false },
  });
  const unavailablePanel = unavailable.panel.createDealToursPanel(makeDetail(), true);
  await unavailablePanel.load();
  assert.equal(
    required(unavailable.document.getElementById("dealToursContent")).textContent,
    "Tour planning is unavailable.",
  );

  // Engine planTours: fails once, retries via retryButton, mounts cleanly, delegates lifecycle methods.
  let attempts = 0;
  let disposed = false;
  let refreshed = 0;
  const planFx = fixture(t, {
    html: '<div id="dealToursContent"></div>',
    url: "https://app.example.test/deals?tour=tour-7",
    ports: {
      planTours: () => true,
      loadTourPlans: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("chunk failed");
        return {
          mountDealTourPlans: (host, opts) => {
            host.textContent = `Mounted ${opts.dealId} ${opts.initialTourId}`;
            return {
              refresh: async () => {
                refreshed += 1;
              },
              hasUnsavedChanges: () => true,
              confirmLeave: () => false,
              dispose: () => {
                disposed = true;
              },
            };
          },
        };
      },
    },
  });
  const tours = planFx.panel.createDealToursPanel(makeDetail(), true);
  await tours.load();
  const root = required(planFx.document.getElementById("dealToursContent"));
  assert.match(root.textContent ?? "", /Tours unavailable\./);
  const retry = required(root.querySelector<HTMLButtonElement>("button"));
  assert.equal(retry.textContent, "Retry tours");
  retry.click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(root.textContent, `Mounted ${dealUuid} tour-7`);
  assert.equal(tours.hasUnsavedChanges(), true);
  assert.equal(await tours.confirmLeave(), false);
  await tours.refresh();
  assert.equal(refreshed, 1);
  tours.dispose();
  assert.equal(disposed, true);

  // Legacy tours branch wires readOnly + navigate pushing doctorcreTourWorkspace.
  let legacyNavigate: ((url: URL, push: boolean) => void) | undefined;
  let legacyReadOnly: boolean | undefined;
  const legacyMountFx = fixture(t, {
    html: '<div id="dealToursContent"></div>',
    url: "https://app.example.test/deals?tour=tour-legacy",
    ports: {
      planTours: () => false,
      dealsSaveToEngine: () => true,
      loadTours: async () => [
        {
          mountDealTours: (host, opts) => {
            legacyReadOnly = opts.readOnly;
            legacyNavigate = opts.navigate;
            host.textContent = `Legacy ${opts.initialTourId}`;
            return {
              hasUnsavedChanges: () => false,
              confirmLeave: () => Promise.resolve(true),
              dispose: () => {},
            };
          },
        },
        {
          createPlannerClient: () => ({}),
        },
      ],
    },
  });
  const legacyTours = legacyMountFx.panel.createDealToursPanel(makeDetail({ next_deal_saves: false }), false);
  await legacyTours.load();
  assert.equal(legacyReadOnly, true);
  assert.equal(required(legacyMountFx.document.getElementById("dealToursContent")).textContent, "Legacy tour-legacy");
  required(legacyNavigate)(new URL("https://app.example.test/deals?tour=2"), true);
  assert.ok(
    legacyMountFx.calls.some(
      ([name, data, url, push]) =>
        name === "writeWorkspaceHistory" &&
        typeof data === "object" &&
        data !== null &&
        Reflect.get(data, "doctorcreTourWorkspace") === dealUuid &&
        url === "https://app.example.test/deals?tour=2" &&
        push === true,
    ),
  );

  // Disposal during pending load suppresses error retry UI.
  const pendingLoad = deferred<readonly [never, never]>();
  const legacyFx = fixture(t, {
    html: '<div id="dealToursContent"></div>',
    ports: {
      planTours: () => false,
      dealsSaveToEngine: () => false,
      loadTours: () => pendingLoad.promise,
    },
  });
  const disposedTours = legacyFx.panel.createDealToursPanel(makeDetail({ next_deal_saves: false }), false);
  const loading = disposedTours.load();
  disposedTours.dispose();
  pendingLoad.reject(new Error("aborted"));
  await loading;
  assert.equal(
    required(legacyFx.document.getElementById("dealToursContent")).querySelector("button"),
    null,
    "disposed tours panel does not render retry UI",
  );
});

test("emptyOfferRounds and retryButton render expected markup and click handler", (t) => {
  const { document } = fixture(t);
  const empty = emptyOfferRounds(document);
  assert.equal(empty.getAttribute("aria-label"), "Filed offer rounds");
  assert.match(empty.textContent ?? "", /No offer rounds filed for this deal\./);

  let clicked = 0;
  const button = retryButton(document, "Retry now", () => {
    clicked += 1;
  });
  assert.equal(button.type, "button");
  assert.equal(button.className, "btn");
  assert.equal(button.textContent, "Retry now");
  button.click();
  assert.equal(clicked, 1);
});

test("createDealDocumentsPanel mounts uploads, packages, offer rounds, handles retry and non-UUID deals, and disposes", async (t) => {
  let docLoadAttempts = 0;
  let uploadDisposed = false;
  let rfpDisposed = false;
  let offersDisposed = false;
  let updatedDocs: unknown;
  let refreshedRevision: unknown;
  let savedNoteCallback: ((payload: { text: string }) => void | Promise<void>) | undefined;
  let openDocCallback: ((id: string, version: number) => void) | undefined;

  const fx = fixture(t, {
    html: '<main id="panelBody"><div id="dealCommandCenter"></div><p id="detailReadStatus"></p><div id="deal-document-upload"></div><div id="dealRfpLoi"></div><div id="dealOfferRounds"></div></main>',
    ports: {
      loadDocuments: async () => {
        docLoadAttempts += 1;
        if (docLoadAttempts === 1) throw new Error("chunk failed");
        return {
          mountDealDocumentUpload: (host, props) => {
            host.textContent = `Upload ${props.dealId}`;
            return {
              update: (docs) => {
                updatedDocs = docs;
              },
              hasUnsavedChanges: () => true,
              confirmLeave: () => false,
              dispose: () => {
                uploadDisposed = true;
              },
            };
          },
          mountDealDocuments: () => {
            throw new Error("unexpected local mount");
          },
          mountDealRfpLoi: (host, props) => {
            host.textContent = `RFP ${props.revision}`;
            return {
              refresh: (rev) => {
                refreshedRevision = rev;
              },
              dispose: () => {
                rfpDisposed = true;
              },
            };
          },
          mountDealOfferRounds: (host, opts) => {
            host.textContent = `Offers ${opts.dealName}`;
            savedNoteCallback = opts.onSaveDealNote;
            openDocCallback = opts.onOpenDocument;
            return {
              update: (offers) => {
                host.setAttribute("data-offer-count", String(offers.length));
              },
              dispose: () => {
                offersDisposed = true;
              },
            };
          },
        };
      },
    },
  });

  const detail = makeDetail({
    documents: [{ id: "doc-1", name: "Lease.pdf", kind: "lease", version: 1 }],
    offers: [],
  });
  fx.state.panelDetail = detail;
  const docsPanel = fx.panel.createDealDocumentsPanel(detail);

  // First load fails and renders retry button; clicking retry mounts upload and RFP/LOI.
  await docsPanel.load();
  const uploadHost = required(fx.document.getElementById("deal-document-upload"));
  assert.match(uploadHost.textContent ?? "", /Upload form unavailable\./);
  required(uploadHost.querySelector<HTMLButtonElement>("button")).click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(uploadHost.textContent, `Upload ${dealUuid}`);
  assert.equal(required(fx.document.getElementById("dealRfpLoi")).textContent, "RFP 9");
  assert.equal(docsPanel.hasUnsavedChanges(), true);
  assert.equal(docsPanel.confirmLeave(), false);

  // loadAnalysis mounts offer rounds and wires counteroffer note & document viewer callbacks.
  await docsPanel.loadAnalysis();
  assert.equal(required(fx.document.getElementById("dealOfferRounds")).textContent, "Offers Example Clinic");
  await required(savedNoteCallback)({ text: "Counteroffer sent" });
  assert.ok(fx.calls.some(([name, key]) => name === "runFollowUp" && key === `offer-note:${dealUuid}`));
  required(openDocCallback)("doc-1", 1);
  assert.ok(fx.calls.some(([name, docId]) => name === "openFiledDocumentText" && docId === "doc-1"));

  // refresh updates upload docs, RFP revision, and mounted offer rounds.
  fx.state.panelDetail = makeDetail({
    deal: { ...baseDeal, seen: 10 },
    documents: [{ id: "doc-2", name: "LOI.pdf", kind: "loi", version: 1 }],
    offers: [],
  });
  docsPanel.refresh();
  assert.deepEqual(updatedDocs, fx.state.panelDetail.documents);
  assert.equal(refreshedRevision, 10);
  assert.equal(required(fx.document.getElementById("dealOfferRounds")).getAttribute("data-offer-count"), "0");

  docsPanel.dispose();
  assert.equal(uploadDisposed, true);
  assert.equal(rfpDisposed, true);
  assert.equal(offersDisposed, true);

  // Local deal mounts document list, retries on loadAnalysis failure, and renders emptyOfferRounds for non-UUID deals.
  let localAttempts = 0;
  let listRefreshed = 0;
  const localFx = fixture(t, {
    html: '<div id="workspace-documents"></div><div id="dealOfferRounds"></div>',
    ports: {
      loadDocuments: async () => {
        localAttempts += 1;
        if (localAttempts === 1) throw new Error("analysis chunk failed");
        return {
          mountDealDocumentUpload: () => {
            throw new Error("unexpected");
          },
          mountDealDocuments: (host, opts) => {
            host.textContent = `Local docs ${opts.dealId}`;
            return {
              refresh: async () => {
                listRefreshed += 1;
              },
              dispose: () => {},
            };
          },
          mountDealRfpLoi: () => {
            throw new Error("unexpected");
          },
          mountDealOfferRounds: () => {
            throw new Error("unexpected");
          },
        };
      },
    },
  });
  const localDetail = makeDetail({ deal: { id: "local-demo-1", name: "Local Deal" }, email_follow_ups: undefined });
  localFx.state.panelDetail = localDetail;
  const localPanel = localFx.panel.createDealDocumentsPanel(localDetail);
  await localPanel.loadAnalysis();
  const offersRoot = required(localFx.document.getElementById("dealOfferRounds"));
  assert.match(offersRoot.textContent ?? "", /Deal analysis unavailable\./);
  required(offersRoot.querySelector<HTMLButtonElement>("button")).click();
  await Promise.resolve();
  await Promise.resolve();
  assert.ok(offersRoot.querySelector('section.offer-rounds[aria-label="Filed offer rounds"]'));

  await localPanel.load();
  assert.equal(required(localFx.document.getElementById("workspace-documents")).textContent, "Local docs local-demo-1");
  await localPanel.refresh();
  assert.equal(listRefreshed, 1);
});
