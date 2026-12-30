import assert from "node:assert/strict";
import { once } from "node:events";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { createDealWorkspaceNavigationController } from "../src/ui/js/deal-workspace-navigation-controller.ts";

type Detail = {
  deal: { id: string; name: string; seen: number };
  next_deal_saves: boolean;
  email_follow_ups?: [];
};
type Ports = Parameters<typeof createDealWorkspaceNavigationController<Detail, object>>[0];

const deal = { id: "deal-1", name: "Example Clinic", seen: 7 };

function fixture(t: TestContext, path = "/deals", overrides: Partial<Ports> = {}) {
  const jsdom = new JSDOM(
    `<!doctype html><main id="main">
      <button class="kanban-card" data-id="deal-1">Example Clinic</button>
      <section id="prospectsLane">
        <button data-collapse-stage aria-expanded="false">Prospects</button>
        <button aria-label="Add prospect">Add prospect</button>
      </section>
      <div id="prospectRecords"></div>
    </main>
    <section id="recordPanel" hidden>
      <h1 id="panelTitle" tabindex="-1"></h1>
      <div id="workspaceFacts"></div><div id="workspaceSigning"></div><div id="workspaceTabs"></div>
      <div id="panelBody"></div>
    </section>
    <dialog id="callReviewDialog"><div id="callReviewBody"></div></dialog>
    <dialog id="dealUnansweredDialog"></dialog>`,
    { url: new URL(path, "https://example.test").href },
  );
  t.after(() => jsdom.window.close());
  const { window } = jsdom;
  const { document, history } = window;
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => {
    const node = document.querySelector<T>(`#${id}`);
    assert.ok(node);
    return node;
  };
  const calls: unknown[][] = [];
  const record =
    (operation: string) =>
    (...args: unknown[]) => {
      calls.push([operation, ...args]);
    };
  const scroller = document.documentElement;
  scroller.scrollTop = 85;
  scroller.scrollTo = record("scroll");
  const dialog = byId<HTMLDialogElement>("callReviewDialog");
  dialog.showModal = () => {
    dialog.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new window.Event("close"));
  };
  window.HTMLElement.prototype.scrollIntoView = function (options) {
    record("scroll into view")(this.id, options);
  };
  Object.defineProperties(document, {
    fonts: { value: { ready: Promise.resolve() } },
    readyState: { value: "complete" },
  });
  Object.defineProperties(window, {
    localStorage: {
      get() {
        throw new window.DOMException("Storage is denied", "SecurityError");
      },
    },
    sessionStorage: {
      get() {
        throw new window.DOMException("Storage is denied", "SecurityError");
      },
    },
  });
  const navigationWindow = Object.assign(window, {
    CSS: { escape: (value: string) => value },
    ResizeObserver: class {
      observe = record("observe");
      unobserve = record("unobserve");
      disconnect = record("disconnect");
    },
  });

  const state: Ports["state"] = {
    deals: new Map([[deal.id, deal]]),
    boardRead: true,
    nextDealSaves: true,
    selfActor: "joe",
    view: "board",
    pickedForDoc: null,
    panelDeal: null,
    panelDetail: null,
    panelStepId: null,
    panelReturnTo: null,
  };
  const tabs = { current: "overview", pending: null, timelineType: "" };
  const refreshPanel: Ports["refreshPanel"] = async () => {
    state.panelDetail = { deal, next_deal_saves: true };
    byId("panelBody").innerHTML = `
      <div class="deal-updates"><button data-attribution-id="event-1">Author</button></div>
      <div id="workspace-overview">
        <button popovertarget="addDatePanel">Add date</button><select id="criticalDateKind"></select>
        <details id="detailNextStepEditor"><textarea id="dealUpdateStep"></textarea></details>
        <details id="detailNoteEditor"><textarea id="overviewNote"></textarea></details>
        <button id="linked-step" data-detail-focus="next-step-step-1">Next step</button>
        <button id="suggestion-proposal-1">Suggestion</button>
      </div>
      <div id="panelEmailFollowups"></div>
      <button id="website" data-open-client-website="deal-1" data-open-client-website-url="https://portal.example.test/w/site">Client website</button>
      <details class="deal-path-more" open><summary>Phases</summary><button data-path-less>Less</button></details>
      <div class="deal-path-ask">Move question</div>`;
    return true;
  };
  const ports: Ports = {
    window: navigationWindow,
    $: byId,
    incomingScope: new URLSearchParams(window.location.search),
    state,
    tabs,
    requiredChild: <T extends Element>(root: ParentNode, selector: string) => {
      const child = root.querySelector<T>(selector);
      assert.ok(child);
      return child;
    },
    requireClient: () => ({}),
    getSession: () => ({ engineSignIn: true, revoked: false }),
    showToast: record("toast"),
    getPanel: () => ({
      getDocumentsPanel: () => ({
        confirmLeave() {
          record("confirm documents")();
          return true;
        },
      }),
      getToursPanel: () => ({
        async confirmLeave() {
          record("confirm tours")();
          return true;
        },
      }),
      disposeSubPanels: record("dispose subpanels"),
      invalidateReads: record("invalidate reads"),
    }),
    activity: {
      closeFind: record("close find"),
      reset: record("reset activity"),
      showActivityFind: record("show find"),
      chooseFilter: record("filter activity"),
      showActivityItem: record("show item"),
      loadActivityThread: async (detail) => record("retry activity")(detail.deal.id),
      toggleFullEmails: record("toggle full email"),
    },
    suggestions: {
      suggestionChanged: () => false,
      handoffProposal: async () => {},
      suggestionOwnerEdit: (owner) => owner?.value,
      setSuggestionEdit: record("edit suggestion"),
      closeSuggestionEdit: record("close suggestion"),
    },
    disposeDealPlan: record("dispose plan"),
    disposeOverviewPanels: record("dispose overview"),
    closeWorkflowTodo: record("close workflow"),
    closeFiledDocumentText: record("close document"),
    openFiledDocumentText: record("open document"),
    openOverviewProperty: record("open property"),
    unmountDealSharedNote: record("unmount shared note"),
    selectDocRecord: record("select record"),
    releaseDealRead: record("release deal read"),
    showPanelTitle: (name) => {
      byId("panelTitle").textContent = name;
    },
    fitPanelTitle: () => {},
    revealOverviewControl: (node) => node,
    selectWorkspaceTab: record("select tab"),
    closePathQuestion: record("close question"),
    resetUpdateDraft: record("reset draft"),
    resolvedDealDate: () => "2026-12-26",
    canEditOwnDealStep: (detail) => detail !== null,
    openAddDeal: async () => {
      record("add deal")();
    },
    runFollowUp: async (...args) => {
      record("follow up")(...args);
      return { status: "ok" };
    },
    refusePanelDetail: record("refuse detail"),
    refreshPanel,
    openEngineClientWebsite: async (...args) => {
      record("open website")(...args);
      return "Client website is unavailable.";
    },
    mountActivityAttribution: (root, options) => {
      record("mount attribution")(root.className, options?.engineSignIn);
      return { dispose: record("dispose attribution") };
    },
    loadCallReview: async () => ({
      mountEngineCallReview: (_root, options) => {
        record("mount call review")(options.dealIds);
        return { refresh: async () => {}, dispose: record("dispose call review") };
      },
    }),
    loadEmailFollowups: async () => ({
      mountEmailFollowups: ({ deal }) => {
        record("mount followups")(deal);
        return { refresh: async () => record("refresh followups")(), dispose: record("dispose followups") };
      },
    }),
    ...overrides,
  };
  const navigation = createDealWorkspaceNavigationController(ports);
  return { navigation, ports, state, calls, byId, document, window, history };
}

test("opening from a card records the board scroll and Back restores card focus", async (t) => {
  const { navigation, document, window, byId, history, calls } = fixture(t, "/deals?owner=me&filter=urgent&mode=live");
  const card = document.querySelector(".kanban-card");
  const replace = t.mock.method(history, "replaceState");
  const push = t.mock.method(history, "pushState");
  await navigation.openWorkspace(deal.id, card);
  assert.deepEqual(replace.mock.calls[0]?.arguments[0], { doctorcreWorkspaceIndex: 0, boardScroll: 85 });
  assert.deepEqual(history.state, { doctorcreDealWorkspace: true, doctorcreWorkspaceIndex: 1 });
  assert.equal(push.mock.callCount(), 1);
  assert.equal(window.location.search, "?owner=me&mode=live&deal=deal-1");
  assert.equal(document.activeElement, byId("panelTitle"));
  assert.equal(byId("main").hidden, true);
  assert.deepEqual(
    calls.slice(0, 6).map(([operation]) => operation),
    ["close workflow", "confirm documents", "confirm tours", "dispose plan", "dispose overview", "dispose subpanels"],
  );

  const back = t.mock.method(history, "back", () => {});
  await navigation.closeWorkspace();
  assert.equal(back.mock.callCount(), 1);
  assert.equal(byId("recordPanel").hidden, false);
  history.replaceState({ boardScroll: 85 }, "", "/deals?owner=me&filter=urgent&mode=live");
  calls.length = 0;
  await navigation.closeWorkspace({ fromHistory: true });
  assert.equal(push.mock.callCount(), 1);
  assert.equal(byId("recordPanel").hidden, true);
  assert.equal(document.activeElement, card);
  assert.deepEqual(calls.slice(0, 3), [["dispose plan"], ["dispose overview"], ["dispose subpanels"]]);
  assert.deepEqual(calls.at(-1), ["scroll", 0, 85]);
});

test("handling Forward opens a linked step, consumes focus parameters, and skips leave confirmation", async (t) => {
  const { navigation, window, document, byId, history, calls } = fixture(t);
  const push = t.mock.method(history, "pushState");
  history.replaceState({}, "", "/deals?deal=deal-1&tab=not-a-tab&focus=next-step&step=step-1&proposal=proposal-1");
  await navigation.openWorkspace(deal.id, null, { fromHistory: true });
  assert.equal(push.mock.callCount(), 0);
  assert.equal(window.location.search, "?deal=deal-1&tab=overview&proposal=proposal-1");
  assert.equal(document.activeElement, byId("linked-step"));
  assert.ok(calls.some(([operation, id]) => operation === "scroll into view" && id === "linked-step"));
  assert.deepEqual(calls.slice(0, 4), [
    ["close workflow"],
    ["dispose plan"],
    ["dispose overview"],
    ["dispose subpanels"],
  ]);
});

test("workspace links pick activity, property, or document with its extraction and page", async (t) => {
  const { navigation, history, calls } = fixture(t);
  history.replaceState({}, "", "/deals?deal=deal-1&tab=correspondence&email=email-1");
  await navigation.openWorkspace(deal.id, null, { fromHistory: true });
  assert.ok(calls.some(([operation, key]) => operation === "reset activity" && key === "emails:email-1"));
  assert.equal(navigation.consumePendingActivityFocus(), true);
  assert.equal(navigation.consumePendingActivityFocus(), false);

  history.replaceState(
    {},
    "",
    "/deals?deal=deal-1&property=property-1&tab=activity&email=email-1&document=doc-1&extraction=extract-1&page=3",
  );
  await navigation.openWorkspace(deal.id, null, { fromHistory: true });
  assert.equal(navigation.consumePendingActivityFocus(), false);
  assert.deepEqual(
    calls.filter(([operation]) => operation === "open property"),
    [["open property", "property-1"]],
  );
  assert.deepEqual(
    calls.filter(([operation]) => operation === "open document"),
    [["open document", "doc-1", { fromUrl: true, initialExtractionId: "extract-1", initialPage: 3 }]],
  );
});

test("panel add-ons dispose on close and a pending email mount cannot reopen a disposed panel", async (t) => {
  const { navigation, calls, byId, state } = fixture(t);
  await navigation.openWorkspace(deal.id, null, { fromHistory: true });

  navigation.mountPanelActivityAttribution();
  navigation.mountPanelActivityAttribution();
  assert.deepEqual(
    calls.filter(([operation]) => String(operation).includes("attribution")),
    [["mount attribution", "deal-updates", true], ["dispose attribution"], ["mount attribution", "deal-updates", true]],
  );
  const website = byId("website");
  await navigation.openPanelCallReview(website);
  await navigation.openPanelCallReview(website);
  assert.deepEqual(
    calls.filter(([operation]) => operation === "mount call review"),
    [["mount call review", [deal.id]]],
  );
  byId<HTMLDialogElement>("callReviewDialog").close();
  assert.equal(website.ownerDocument.activeElement, website);

  const stale = navigation.mountPanelEmailFollowups(deal.id);
  navigation.disposePanelEmailFollowups();
  await stale;
  assert.ok(!calls.some(([operation]) => operation === "mount followups"));
  await navigation.mountPanelEmailFollowups(deal.id);
  assert.ok(calls.some(([operation]) => operation === "mount followups"));
  navigation.refreshPanelEmailFollowups();
  assert.equal(calls.filter(([operation]) => operation === "refresh followups").length, 2);
  if (state.panelDetail) state.panelDetail.email_follow_ups = [];
  await navigation.mountPanelEmailFollowups(deal.id);
  assert.equal(calls.filter(([operation]) => operation === "mount followups").length, 1);
  await navigation.closeWorkspace({ fromHistory: true });
  assert.deepEqual(calls.filter(([operation]) => String(operation).startsWith("dispose ")).slice(-5), [
    ["dispose plan"],
    ["dispose overview"],
    ["dispose subpanels"],
    ["dispose attribution"],
    ["dispose followups"],
  ]);
});

test("closing call review before its module resolves skips the mount", async (t) => {
  const { navigation, calls, byId } = fixture(t);
  await navigation.openWorkspace(deal.id, null, { fromHistory: true });
  const pending = navigation.openPanelCallReview(byId("website"));
  byId<HTMLDialogElement>("callReviewDialog").close();
  await pending;
  assert.ok(!calls.some(([operation]) => operation === "mount call review"));
});

test("a path dismissal restores focus and a stale website read suppresses the error", async (t) => {
  const { navigation, window, document, calls, byId, state } = fixture(t);
  await navigation.openWorkspace(deal.id, null, { fromHistory: true });
  const more = document.querySelector("details.deal-path-more");
  const less = more?.querySelector("button");
  assert.ok(less);
  less.addEventListener("click", navigation.dismissPathPopovers);
  less.click();
  assert.equal(more?.hasAttribute("open"), false);
  assert.equal(document.activeElement, more?.querySelector("summary"));
  assert.deepEqual(calls.at(-1), ["close question", { focus: false }]);

  const website = byId<HTMLButtonElement>("website");
  const pending = navigation.openClientWebsiteFrom(website);
  assert.equal(website.disabled, true);
  assert.deepEqual(calls.at(-1), ["open website", "deal-1", "https://portal.example.test/w/site"]);
  state.panelDeal = "another-deal";
  await pending;
  assert.equal(website.disabled, false);
  assert.ok(!calls.some(([operation]) => operation === "toast"));
  state.panelDeal = deal.id;
  await navigation.openClientWebsiteFrom(website);
  assert.deepEqual(calls.at(-1), ["toast", "Client website is unavailable.", { error: true }]);
  assert.equal(window.location.pathname, "/deals");
});

test("suggestion decisions validate edits and close the still-current editor after acceptance", async (t) => {
  const { navigation, document, window, calls } = fixture(t);
  const suggestion = document.createElement("form");
  suggestion.innerHTML = `
    <select name="owner_party_id"><option value="party-1">Joe</option></select>
    <input name="what" value="  ">
    <input name="due_on" value="2026-12-26">`;
  document.body.append(suggestion);
  await navigation.decideSuggestion(suggestion, new window.FormData(suggestion), deal.id, "proposal-1", "accept");
  assert.deepEqual(calls.at(-2), ["toast", "Enter a next step before accepting.", { error: true }]);
  assert.deepEqual(calls.at(-1), ["edit suggestion", suggestion, true]);

  const what = suggestion.querySelector<HTMLInputElement>("input[name=what]");
  assert.ok(what);
  what.value = "  Call the broker  ";
  await navigation.decideSuggestion(suggestion, new window.FormData(suggestion), deal.id, "proposal-1", "accept");
  assert.deepEqual(calls.slice(-2), [
    [
      "follow up",
      "deal-email:deal-1:proposal-1",
      {
        verb: "decide-engine-deal-email",
        args: {
          deal: deal.id,
          proposal_id: "proposal-1",
          decision: "accept",
          edits: { what: "Call the broker", due_on: "2026-12-26", owner_party_id: "party-1" },
        },
        summary: "Deal suggestion",
      },
    ],
    ["close suggestion", suggestion, false],
  ]);
});

test("Activity clicks route filters, reads, and closing to the current activity pane", async (t) => {
  const { navigation, calls, byId } = fixture(t);
  await navigation.openWorkspace(deal.id, null, { fromHistory: true });
  const panel = byId("panelBody");
  panel.innerHTML = `
    <div id="workspace-activity">
      <button data-activity-find>Find</button>
      <button data-activity-filter="notes">Notes</button>
      <button data-activity-open="notes:note-1">Open note</button>
      <button data-activity-retry>Retry</button>
      <button data-activity-close>Back</button>
    </div>`;
  panel.addEventListener("click", navigation.activityClick);
  for (const button of panel.querySelectorAll("button")) button.click();
  assert.deepEqual(calls.slice(-5), [
    ["show find"],
    ["filter activity", byId("workspace-activity"), "notes"],
    ["show item", "notes:note-1"],
    ["retry activity", deal.id],
    ["show item", null],
  ]);
});

test("Quick Add routes to the deal dialog, the prospects lane, and the selected deal editors", async (t) => {
  const { navigation, ports, state, document, byId, calls } = fixture(t);
  state.boardRead = false;
  assert.equal(navigation.quickAddDisabledReason("deal"), "Deal creation is unavailable. Wait for Deals to load.");
  assert.equal(navigation.openQuickAddForm({ kind: "deal" }), false);
  state.boardRead = true;
  assert.equal(navigation.openQuickAddForm({ kind: "deal" }), true);
  assert.deepEqual(calls.at(-1), ["add deal"]);
  const prospect = document.querySelector<HTMLButtonElement>('[aria-label="Add prospect"]');
  assert.ok(prospect);
  const onProspect = t.mock.fn();
  prospect.addEventListener("click", onProspect);
  assert.equal(navigation.openQuickAddForm({ kind: "prospect" }), true);
  assert.equal(onProspect.mock.callCount(), 1);
  byId("prospectRecords").hidden = true;
  assert.equal(navigation.quickAddDisabledReason("prospect"), "Prospect creation is unavailable.");

  state.nextDealSaves = false;
  assert.equal(navigation.quickAddDisabledReason("critical-date"), "Critical date saves are unavailable.");
  await navigation.openWorkspace(deal.id, null, { fromHistory: true });
  assert.equal(navigation.quickAddDisabledReason("critical-date"), null);
  assert.equal(navigation.openQuickAddForm({ kind: "step", deal: deal.id }), true);
  assert.equal(document.activeElement, byId("dealUpdateStep"));
  assert.equal(byId<HTMLDetailsElement>("detailNextStepEditor").open, true);
  assert.equal(navigation.openQuickAddForm({ kind: "note", deal: deal.id }), true);
  assert.equal(document.activeElement, byId("overviewNote"));
  assert.equal(navigation.openQuickAddForm({ kind: "critical-date", deal: deal.id }), true);
  assert.equal(document.activeElement, byId("criticalDateKind"));
  state.selfActor = null;
  assert.equal(navigation.quickAddDisabledReason("note"), "Sign in to add to a record.");
  assert.equal(navigation.openQuickAddForm({ kind: "note", deal: deal.id }), false);
  assert.equal(ports.tabs.current, "overview");
});

test("Quick Add opens the target deal before focusing its note editor", async (t) => {
  const { navigation, window, document, byId, state } = fixture(t);
  const focused = once(byId("panelBody"), "focusin");
  assert.equal(navigation.openQuickAddForm({ kind: "note", deal: deal.id }), true);
  await focused;
  assert.equal(state.panelDeal, deal.id);
  assert.equal(new URL(window.location.href).searchParams.get("deal"), deal.id);
  assert.equal(document.activeElement, byId("overviewNote"));
});
