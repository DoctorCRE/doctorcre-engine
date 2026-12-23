import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import { type CommandState, performCommand } from "../src/ui/js/command-feedback.ts";
import { createDealWorkspaceActions } from "../src/ui/js/deal-workspace-actions.ts";
import { required } from "./test-values.ts";

type Ports = Parameters<typeof createDealWorkspaceActions>[0];
const step = { id: "step-1", change_id: 4, title: "Review offer" };
const successor = { id: "step-2", change_id: 8, status: "open" };
const dealId = "deal-1";

function fixture(t: TestContext, overrides: Partial<Ports> = {}) {
  const jsdom = new JSDOM(
    `<button id="opener">Overview</button><main id="panelBody">
      <div id="detailStepStatus"></div><div id="detailReadStatus"></div>
      <div data-detail-read="step-undo"></div>
      <button data-detail-focus="next-step-step-1">Mark done</button>
      <dialog id="dealActivityDialog"><details id="panelEvidenceSection"></details></dialog>
      <form id="activityNoteForm"></form><form id="overviewNoteForm"></form>
      <div popover><form id="dateForm">
        <input name="due_on" type="date"><input name="source" value="Initial source">
        <input name="note"><input name="kind" value="lease_end"><p role="status"></p>
      </form></div>
    </main>`,
    { url: "https://app.example.test/deals?deal=deal-1&tab=timeline&tour=tour-1&activity=email-1" },
  );
  t.after(() => jsdom.window.close());
  const { document, location, history, HTMLDialogElement, Event, MutationObserver, FormData } = jsdom.window;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
  const { el } = dom(document);
  const $: Ports["$"] = <T extends HTMLElement = HTMLElement>(id: string) =>
    // The fixture declares the element type for each id, as the page does.
    document.getElementById(id) as T;
  const detail: NonNullable<Ports["state"]["panelDetail"]> = {
    deal: { id: dealId },
    next_deal_saves: true,
    next_actions: [step],
  };
  const state: Ports["state"] = { selfActor: "joe", panelDeal: dealId, panelDetail: detail };
  const historyWrites: string[] = [];
  const boardRefreshes: string[] = [];
  const panelRefreshes: unknown[] = [];
  let commandState: CommandState = {};
  let key = 0;
  const ports: Ports = {
    document,
    location,
    $,
    requiredChild: (root, selector) => required(root.querySelector(selector)),
    requiredClosest: (node, selector) => required(node.closest(selector)),
    field: (value, name) => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined),
    state,
    closeActivityFind: () => {},
    getWorkspaceTab: () => "overview",
    selectWorkspaceTab: () => {},
    placeFreshness: () => {},
    focusedOpener: () => $("opener"),
    overviewDialogHtml: (id, title, ...body) =>
      el("dialog", { id }, el("h2", null, title), el("div", { class: "dialog-body" }, body)),
    openOverviewDialog: () => {},
    dealProposalHolders: () => new Map(),
    writePropertyHistory: (url) => {
      historyWrites.push(url.search);
      history.replaceState(null, "", url);
    },
    engineSignIn: () => true,
    dealToursFromEngine: () => true,
    get dealAskLoaded() {
      return true;
    },
    loadDealAsk: async () => {},
    mountDealPropertySheet: undefined,
    bindPropertyBackdrop: () => {},
    emailConversation: () => [],
    mountDealReplySteering: () => ({ update() {}, dispose() {} }),
    sessionFetch: async () => Response.json({}, { status: 404 }),
    getCommandState: () => commandState,
    setCommandState: (next) => {
      commandState = next;
    },
    newKey: () => `key-${++key}`,
    performCommand,
    completeStep: async () => ({ ok: true, change_id: 7 }),
    sendStepCommand: async () => ({ ok: true }),
    refreshBoard: (reason) => boardRefreshes.push(reason),
    refreshPanel: async (options) => {
      panelRefreshes.push(options);
      return true;
    },
    escapeSelector: (value) => value,
    sharedNotesOn: () => false,
    bindDraftActor: () => {},
    clearNoteDraft: () => {},
    createSharedNote: () => {
      throw new Error("Unexpected note creation");
    },
    resolvedDealDate: (input) => input.value,
    setDealDate: (input, value) => {
      input.value = value;
    },
    runFollowUp: async () => ({ status: "ok" }),
    showToast: () => {},
    ...overrides,
  };
  const actions = createDealWorkspaceActions(ports);
  const undoRow = required(document.querySelector('[data-detail-read="step-undo"]'));
  function renderUndo(panel = detail) {
    undoRow.replaceChildren(el("div", null, actions.stepUndoHtml(panel)));
    return undoRow.querySelector<HTMLButtonElement>("[data-undo-step]");
  }
  return {
    $,
    actions,
    detail,
    document,
    state,
    historyWrites,
    boardRefreshes,
    panelRefreshes,
    renderUndo,
    MutationObserver,
    FormData,
  };
}

test("activity restores freshness, tab and focus when its dialog closes", (t) => {
  const calls: string[] = [];
  const { actions, $, document } = fixture(t, {
    closeActivityFind: () => calls.push("close find"),
    placeFreshness: (tab) => calls.push(`freshness ${tab}`),
    selectWorkspaceTab: (tab) => calls.push(`tab ${tab}`),
  });
  actions.openDealActivity();
  actions.openDealActivity();
  assert.equal($<HTMLDetailsElement>("panelEvidenceSection").open, true);
  $<HTMLDialogElement>("dealActivityDialog").close();
  assert.deepEqual(calls, ["freshness activity", "close find", "tab overview", "freshness overview"]);
  assert.equal(document.activeElement, $("opener"));
});

test("proposal and step overlays keep the exact selected record and restore focus", (t) => {
  const dialogs: string[] = [];
  const { actions, $, detail, document } = fixture(t, {
    openOverviewDialog: (id) => dialogs.push(id),
    dealProposalHolders: () => new Map([["routed", { display_name: "Sample Partner" }]]),
  });
  const suggestion = document.createElement("button");
  suggestion.id = "suggestion-present";
  $("panelBody").append(suggestion);
  actions.openOverviewProposal("present");
  assert.deepEqual(dialogs, ["dealSuggestionsDialog"]);
  assert.equal(document.activeElement, suggestion);
  actions.openOverviewProposal("unknown");
  assert.equal(document.querySelector("#dealRoutedProposal"), null);
  detail.deal.proposal_titles = { routed: "Review the revised terms" };
  actions.openOverviewProposal("routed");
  const proposal = $<HTMLDialogElement>("dealRoutedProposal");
  assert.equal(proposal.querySelector("h2")?.textContent, "Review the revised terms");
  assert.equal(proposal.querySelector("p")?.textContent, "Waiting on Sample Partner");
  proposal.close();
  assert.equal(proposal.isConnected, false);
  assert.equal(document.activeElement, $("opener"));
  detail.next_actions = [
    { ...step, display_title: "Review the amendment", display_instruction: "Read Section 3", due_on: "2030-06-30" },
    { ...successor, status: "done" },
  ];
  actions.openOverviewStep(step.id);
  const overlay = $<HTMLDialogElement>("dealOverviewStep");
  assert.equal(overlay.querySelector("h2")?.textContent, "Review the amendment");
  assert.deepEqual(
    [...overlay.querySelectorAll("p")].map((p) => p.textContent),
    ["Read Section 3", "Due Sun, Jun 30, 2030"],
  );
  overlay.close();
  actions.openOverviewStep(successor.id);
  assert.equal(document.querySelector("#dealOverviewStep"), null);
});

test("property opens the matching sheet with newest offers and removes only its own history entry", (t) => {
  const mounted: Parameters<NonNullable<Ports["mountDealPropertySheet"]>>[1][] = [];
  let disposed = 0;
  const { actions, detail, $, document, historyWrites } = fixture(t, {
    mountDealPropertySheet: (_host, props) => {
      mounted.push(props);
      return { update() {}, dispose: () => disposed++ };
    },
  });
  detail.properties = [{ id: "property-1", name: "Sample Plaza", address: "100 Example Way", has_photo: true }];
  detail.offers = [
    { id: "first", property_id: "property-1", round: 1, status: null },
    { id: "other", property_id: "property-2", round: 1, status: null },
    { id: "second", property_id: "property-1", round: 2, status: null },
  ];
  actions.openOverviewProperty("PROPERTY-1");
  actions.openOverviewProperty("property-2");
  assert.equal(mounted.length, 1);
  const props = required(mounted[0]);
  assert.equal(props.property.id, "property-1");
  assert.deepEqual(
    props.offers.map((offer) => offer.id),
    ["second", "first"],
  );
  assert.equal(props.photoUrl, "/api/engine/deals/deal-1/client-website/photos/property-1");
  assert.deepEqual(historyWrites, ["?deal=deal-1&tab=overview&activity=email-1&property=PROPERTY-1"]);
  props.onClose();
  assert.equal(document.activeElement, $("opener"));
  assert.equal(disposed, 1);
  assert.equal(historyWrites.at(-1), "?deal=deal-1&tab=overview&activity=email-1");
});

test("an old property link shows only reviewed legacy facts", { timeout: 2000 }, async (t) => {
  let read = "";
  const { actions, $, document, MutationObserver } = fixture(t, {
    engineSignIn: () => false,
    sessionFetch: async (path) => {
      read = path;
      return Response.json({
        data: {
          schema: "tour-property-evidence.v1",
          property_id: "property-1",
          facts: {
            building: { status: "reviewed", value: "Sample Plaza" },
            site_address: { status: "unknown", value: "100 Example Way" },
          },
        },
      });
    },
  });
  const rendered = new Promise<void>((resolve) => {
    const observer = new MutationObserver(() => {
      if (document.querySelector("#dealPropertyDialog .dialog-body p")?.textContent === "Loading property…") return;
      observer.disconnect();
      resolve();
    });
    observer.observe($("panelBody"), { childList: true, subtree: true, characterData: true });
    t.after(() => observer.disconnect());
  });
  actions.openOverviewProperty("property-1");
  await rendered;
  assert.match(read, /^\/api\/tours\/property-evidence\/v1\?property_id=property-1&as_of=/);
  assert.deepEqual(
    [...document.querySelectorAll(".deal-property-facts dd")].map((dd) => dd.textContent),
    ["Sample Plaza"],
  );
});

test("the unanswered email overlay uses the open deal and the selected activity", async (t) => {
  const paths: string[] = [];
  const { actions, detail, state, document } = fixture(t, {
    emailConversation: (read) =>
      read === null ? [] : [{ id: "activity-1", paragraphs: ["Can you confirm the suite size?"] }],
    sessionFetch: async (path) => {
      paths.push(path);
      return Response.json({}, { status: paths.length === 1 ? 403 : 200 });
    },
  });
  state.panelDeal = null;
  await actions.openUnansweredEmail("activity-1", null);
  assert.equal(paths.length, 0);
  state.panelDeal = dealId;
  await actions.openUnansweredEmail("activity-1", null);
  assert.deepEqual(paths, ["/api/engine/deals/deal-1/emails/activity-1"]);
  assert.equal(document.querySelector("#dealUnansweredDialog h2")?.textContent, "Email unanswered");
  assert.match(document.querySelector("#dealUnansweredDialog [role=status]")?.textContent ?? "", /could not be opened/);
  document.querySelector<HTMLDialogElement>("#dealUnansweredDialog")?.close();
  detail.correspondence = [{ kind: "email", activity_id: "activity-1", subject: "Example suite" }];
  await actions.openUnansweredEmail("activity-1", "draft-1");
  assert.deepEqual(paths.slice(1), ["/api/engine/deals/deal-1/emails/activity-1", "/api/engine/reply-drafts/draft-1"]);
  assert.equal(document.querySelector("#dealUnansweredDialog h3")?.textContent, "Example suite");
});

test("step completion checks the original request, renders its receipt and reopens that version", async (t) => {
  const completes: unknown[] = [];
  const reopens: unknown[] = [];
  const { actions, $, detail, document, boardRefreshes, panelRefreshes, renderUndo } = fixture(t, {
    completeStep: async (request) => {
      completes.push(request);
      return completes.length === 1 ? null : { ok: true, change_id: 7 };
    },
    sendStepCommand: async (request) => {
      reopens.push(request);
      return reopens.length === 1 ? null : { ok: true };
    },
  });
  const notice = $("detailStepStatus");
  await actions.completeDealStep(step.id);
  assert.match(notice.textContent, /Could not confirm.*Mark done again/);
  detail.next_actions = [{ ...step, change_id: 6 }];
  await actions.completeDealStep(step.id);
  assert.deepEqual(completes, Array(2).fill({ next_step_id: step.id, base_version: 4, idempotency_key: "key-1" }));
  assert.equal(notice.textContent, "Step marked done.");
  detail.next_actions = [];
  const undo = required(renderUndo());
  const opening = actions.undoDealStep(undo);
  assert.equal(undo.disabled, true);
  assert.equal(required(renderUndo()).disabled, true);
  await opening;
  assert.equal(notice.textContent, "Could not confirm Undo. Check outcome.");
  const check = required(renderUndo());
  assert.equal(check.textContent, "Check outcome");
  assert.equal(check.disabled, false);
  await actions.undoDealStep(check);
  assert.deepEqual(
    reopens,
    Array(2).fill({ id: step.id, action: "reopen", base_version: 7, idempotency_key: "key-2" }),
  );
  assert.deepEqual(boardRefreshes, ["after-write", "after-write"]);
  assert.deepEqual(panelRefreshes, [{ changed: true }, { fresh: true }]);
  assert.equal(notice.textContent, "Step reopened.");
  assert.equal(document.activeElement, document.querySelector("[data-detail-focus]"));
  assert.equal(renderUndo(), null);
});

test("repeat Undo belongs to the actor and disappears when its successor changes", async (t) => {
  const { actions, $, detail, state, renderUndo } = fixture(t, {
    completeStep: async () => {
      detail.next_actions = [successor];
      return { ok: true, change_id: 7, successor: { next_step_id: successor.id } };
    },
  });
  detail.next_actions = [{ ...step, repeat_cadence: "weekly" }];
  $("detailReadStatus").textContent = "Latest read unavailable";
  await actions.completeDealStep(step.id);
  assert.equal($("detailStepStatus").textContent, "Step marked done. Refresh to update this deal.");
  assert.match(required(renderUndo()).parentElement?.textContent ?? "", /Repeating step marked done/);
  state.selfActor = "dell";
  assert.equal(renderUndo(), null);
  state.selfActor = "joe";
  assert.ok(renderUndo());
  detail.next_actions = [{ ...successor, change_id: 9 }];
  assert.equal(renderUndo(), null);
  detail.next_actions = [successor];
  assert.equal(renderUndo(), null);
});

test("step completion refreshes on a version conflict and rejects an unavailable row", async (t) => {
  const { actions, $, detail, boardRefreshes, panelRefreshes } = fixture(t, {
    completeStep: async () => {
      throw Object.assign(new Error("Earlier version"), { payload: { error: "version_conflict" }, status: 409 });
    },
  });
  await actions.completeDealStep(step.id);
  assert.equal($("detailStepStatus").textContent, "This step changed. Review the latest version.");
  assert.deepEqual(panelRefreshes, [{ changed: true }]);
  assert.deepEqual(boardRefreshes, []);
  detail.next_actions = [{ ...step, status: "done" }];
  await actions.completeDealStep(step.id);
  assert.match($("detailStepStatus").textContent, /can no longer be marked done/);
});

test("a duplicate completion sends once and a receipt from a previous actor leaves no Undo", async (t) => {
  let calls = 0;
  const saved = Promise.withResolvers<unknown>();
  const { actions, state, boardRefreshes, renderUndo } = fixture(t, {
    completeStep: () => {
      calls++;
      return saved.promise;
    },
  });
  const first = actions.completeDealStep(step.id);
  await actions.completeDealStep(step.id);
  state.selfActor = "dell";
  saved.resolve({ ok: true, change_id: 7 });
  await first;
  assert.equal(calls, 1);
  assert.deepEqual(boardRefreshes, []);
  assert.equal(renderUndo({ deal: { id: dealId }, next_actions: [] }), null);
});

test("a shared note is reused across both forms and refreshes only while current", (t) => {
  const saved: (() => void)[] = [];
  const mounts: string[] = [];
  const drafts: string[] = [];
  const actors: (string | null)[] = [];
  const { actions, detail, state, boardRefreshes, panelRefreshes } = fixture(t, {
    sharedNotesOn: () => true,
    bindDraftActor: (actor) => actors.push(actor),
    clearNoteDraft: (id) => drafts.push(id),
    createSharedNote: (target, actor, onSaved) => {
      assert.deepEqual(target, { kind: "deal", id: dealId });
      assert.equal(actor, "joe");
      saved.push(onSaved);
      return {
        mount: (form) => mounts.push(form?.id ?? ""),
        unmount() {},
      };
    },
  });
  actions.mountDealSharedNote(detail);
  actions.mountDealSharedNote(detail);
  assert.deepEqual(actors, ["joe", "joe"]);
  assert.deepEqual(mounts, ["activityNoteForm", "overviewNoteForm", "activityNoteForm", "overviewNoteForm"]);
  assert.equal(saved.length, 1);
  const notify = required(saved[0]);
  notify();
  state.panelDeal = "deal-2";
  notify();
  actions.clearSharedNotes();
  notify();
  assert.deepEqual(drafts, [dealId, dealId]);
  assert.deepEqual(boardRefreshes, ["deal-update", "deal-update"]);
  assert.deepEqual(panelRefreshes, [{ changed: true }]);
});

test("critical date validates inputs, preserves refused edits and clears a saved date", async (t) => {
  const requests: unknown[] = [];
  const toasts: string[] = [];
  const outcomes = [
    { status: "refused", message: "Save was refused." },
    { status: "conflict", hint: "Review the newer date.", message: "Conflict" },
    { status: "ok" },
  ];
  const { actions, $, document, FormData } = fixture(t, {
    runFollowUp: (operation, request) => {
      requests.push([operation, request]);
      return Promise.resolve(required(outcomes.shift()));
    },
    showToast: (message) => toasts.push(message),
  });
  const form = $<HTMLFormElement>("dateForm");
  const due = required(form.querySelector<HTMLInputElement>('[name="due_on"]'));
  const source = required(form.querySelector<HTMLInputElement>('[name="source"]'));
  const status = required(form.querySelector('[role="status"]'));
  const formData = () => new FormData(form);
  let reported = 0;
  let hidden = 0;
  due.reportValidity = () => {
    reported++;
    return false;
  };
  required(form.parentElement).hidePopover = () => hidden++;
  await actions.addCriticalDate(dealId, form, formData());
  assert.equal(reported, 1);
  due.value = "2030-06-30";
  source.value = "   ";
  await actions.addCriticalDate(dealId, form, formData());
  assert.equal(status.textContent, "Enter where the date came from.");
  assert.equal(document.activeElement, source);
  assert.deepEqual(requests, []);
  source.value = "  Sample lease  ";
  const save = actions.addCriticalDate(dealId, form, formData());
  assert.equal(due.disabled, true);
  await save;
  assert.equal(due.disabled, false);
  assert.equal(status.textContent, "Save was refused.");
  await actions.addCriticalDate(dealId, form, formData());
  assert.equal(status.textContent, "Review the newer date.");
  assert.equal(source.value, "  Sample lease  ");
  assert.equal(hidden, 0);
  await actions.addCriticalDate(dealId, form, formData());
  assert.deepEqual(
    requests,
    Array(3).fill([
      "add-critical-date:deal-1",
      {
        verb: "add-critical-date",
        args: { deal: dealId, kind: "lease_end", due_on: "2030-06-30", source: "Sample lease", note: undefined },
        summary: "Add critical date",
      },
    ]),
  );
  assert.equal(status.textContent, "");
  assert.equal(due.value, "");
  assert.equal(source.value, "Initial source");
  assert.equal(hidden, 1);
  assert.deepEqual(toasts, ["Critical date added"]);
});
