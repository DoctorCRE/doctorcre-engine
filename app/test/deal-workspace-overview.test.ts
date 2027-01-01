import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { JSDOM } from "jsdom";
import { createDealWorkspaceOverview, workspaceFacts } from "../src/ui/js/deal-workspace-overview.ts";
import { workspaceTabs } from "../src/ui/page-placeholders.ts";
import { required } from "./test-values.ts";

type Ports = Parameters<typeof createDealWorkspaceOverview>[0];
type Detail = NonNullable<Ports["state"]["panelDetail"]>;
const deal: Detail["deal"] = { id: "deal-demo", name: "Example Clinic Expansion", phase: "Research" };
const detail: Detail = { deal, documents: [], email_follow_ups: [] };
const day = "2026-12-15";
const found = <T extends Element = HTMLElement>(root: ParentNode, selector: string) =>
  required(root.querySelector<T>(selector));

function fixture(t: TestContext, overrides: Partial<Ports> = {}) {
  const dom = new JSDOM(
    `<div id="workspaceFacts"></div><div id="workspaceSigning"></div>
    <div id="workspaceTabs">${workspaceTabs.map(({ id }) => `<button id="tab-${id}">${id}</button>`).join("")}</div>
    <main id="panelBody">
      <div class="deal-freshness"><button data-deal-playbook>Playbook</button></div>
      <div id="detailReadStatus" role="status"></div>
      <section id="workspace-overview">
        <div data-detail-read="add-critical-date"></div>
        <div id="dealCommandCenter" tabindex="-1"></div>
        <dialog id="dealSuggestionsDialog"><h3 id="suggestion-demo">Review sample offer</h3></dialog>
        <dialog id="dealUpdateDialog"><textarea id="overviewNote"></textarea></dialog>
        <div class="deal-path-section">
          <button data-path-phase="legal" aria-expanded="false">Legal</button>
        </div>
      </section>
      <section id="workspace-plan"><header class="workspace-tab-heading"></header></section>
      <section id="workspace-documents"><header class="workspace-tab-heading"></header></section>
      <section id="workspace-analysis"></section>
      <section id="workspace-client-portal">
        <header class="workspace-tab-heading"></header>
        <div data-detail-read="client-website"><template><p>Sample website</p></template></div>
      </section>
    </main>`,
    { url: "https://app.example.test/deals?deal=deal-demo&tab=overview" },
  );
  t.after(() => dom.window.close());
  const { document } = dom.window;
  const dialog = dom.window.HTMLDialogElement.prototype;
  dialog.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  dialog.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new dom.window.Event("close"));
  };
  const state: Ports["state"] = {
    panelDetail: detail,
    panelDeal: deal.id,
    panelStepId: "step-demo",
    selected: null,
    selfActor: "joe",
    nextDealSaves: false,
  };
  const tabs: Ports["tabs"] = { current: "overview", pending: null, timelineType: "" };
  const effects: string[] = [];
  const writes: { data: unknown; push: boolean }[] = [];
  const historyData = { workspace: "demo" };
  const ports: Ports = {
    document,
    window: dom.window,
    state,
    tabs,
    businessDay: () => day,
    escapeSelector: (value) => value,
    getWorkspaceHistory: () => historyData,
    writeWorkspaceHistory(data, url, push = false) {
      writes.push({ data, push });
      dom.window.history[push ? "pushState" : "replaceState"](data, "", url);
    },
    restoreDetailFocus(root, old) {
      if (old instanceof dom.window.HTMLElement)
        root.querySelector<HTMLElement>(`[data-detail-focus="${old.dataset.detailFocus}"]`)?.focus();
    },
    getPanels: () => ({
      getHeldInvoicePanel: () => ({ refresh: () => effects.push("invoices") }),
      getDealSkillsPanel: () => ({ refresh: () => effects.push("skills") }),
      getDocumentsPanel: () => ({
        load: () => effects.push("documents"),
        loadAnalysis: () => effects.push("analysis"),
      }),
      getToursPanel: () => ({ load: () => effects.push("tours") }),
      disposeOverviewSubPanels: () => effects.push("dispose subpanels"),
    }),
    requireClient: () => ({
      pendingCommissionInstallment: () => null,
      recordCommissionInstallment: async () => ({ ok: false }),
      saveDealCommission: async () => ({ ok: false, problem: { error: "unavailable" } }),
    }),
    signingCaption: () => "Signing forecast Dec 22",
    mountCommissionInstallment: () => {
      throw Error("Unexpected installment mount");
    },
    invoiceInstallmentVersion: () => null,
    projectInvoices: () => [],
    mountDealCommandCenter: () => {
      throw Error("Unexpected Command Center mount");
    },
    documentView: () => "grid",
    documentThumb: (doc) => doc.createElement("span"),
    loadDocumentViewer: async () => {
      throw Error("Unexpected document text viewer mount");
    },
    renderPlan: (value) => effects.push(`plan:${value?.deal.id}`),
    refreshPanel: async () => {
      effects.push("refresh deal");
      return true;
    },
    dealFetch: async () => new Response(null, { status: 404 }),
    dealRequest: async () => new Response(null, { status: 404 }),
    completeDealStep: (id) => effects.push(`complete:${id}`),
    isWorkflowTodo: () => false,
    showWorkflowTodo: () => {},
    openOverviewProperty: () => {},
    openUnansweredEmail: () => {},
    openOverviewProposal: () => {},
    openOverviewStep: () => {},
    openDealActivity: () => {},
    openPanelCallReview: () => {},
    showWorkflowAdvisories: () => {},
    runMove: async () => ({ ok: true, errors: [] }),
    forgetCommand: (key) => effects.push(`forget:${key}`),
    runFollowUp: async () => null,
    refreshBoardAfterNote: () => effects.push("refresh board"),
    ...overrides,
  };
  return { overview: createDealWorkspaceOverview(ports), window: dom.window, document, tabs, state, effects, writes };
}

test("workspace facts omit a client already in the title and label parked and lost deals", () => {
  const parked = workspaceFacts({
    ...detail,
    deal: { ...deal, client_name: "EXAMPLE Clinic", operating_state: "parked" },
  });
  assert.equal(
    parked.find(({ label }) => label === "Client"),
    undefined,
  );
  assert.equal(parked.find(({ label }) => label === "Phase")?.value, "Research · Parked");

  const lost = workspaceFacts({ ...detail, deal: { ...deal, operating_state: "parked", outcome: "lost" } });
  assert.equal(lost.find(({ label }) => label === "Phase")?.value, "Lost");

  const national = workspaceFacts({
    ...detail,
    deal: {
      ...deal,
      account_client_id: "demo-account",
      market: "Market unspecified in source",
      market_id: "region/north",
    },
  });
  assert.deepEqual(
    national.find(({ label }) => label === "Market"),
    {
      label: "Market",
      value: "No market recorded",
      href: "/api/engine/markets/region%2Fnorth/knowledge?deal_id=deal-demo",
    },
  );
});

test("facts keep equal nodes, restore focus to a replaced link and render the signing button", (t) => {
  const { overview, document } = fixture(t);
  const original = { ...detail, deal: { ...deal, client_name: "Sample Client", client_id: "client/demo" } };
  overview.renderWorkspaceFacts(original);
  const link = found(document, "#workspaceFacts a");
  assert.equal(link.getAttribute("href"), "/clients?record=client%2Fdemo");
  link.focus();
  overview.renderWorkspaceFacts(original);
  assert.equal(found(document, "#workspaceFacts a"), link);
  assert.equal(document.activeElement, link);

  overview.renderWorkspaceFacts({ ...original, deal: { ...original.deal, owner: "joe" } });
  const replacement = found(document, "#workspaceFacts a");
  assert.notEqual(replacement, link);
  assert.equal(document.activeElement, replacement);

  const signing = found<HTMLButtonElement>(document, "#workspaceSigning button");
  assert.equal(signing.type, "button");
  assert.equal(signing.textContent, "Signing forecast Dec 22");
  assert.ok(signing.hasAttribute("data-open-deal-plan"));
});

test("freshness moves after Overview dates and to the other headings, hidden on Plan", (t) => {
  const { overview, document } = fixture(t);
  const line = found(document, ".deal-freshness");
  const status = found(document, "#detailReadStatus");
  const playbook = found(line, "[data-deal-playbook]");
  overview.placeFreshness("overview");
  assert.equal(line.previousElementSibling?.getAttribute("data-detail-read"), "add-critical-date");
  assert.equal(found(document, "#workspace-overview").firstElementChild, status);
  assert.equal(playbook.hidden, false);

  overview.placeFreshness("plan");
  assert.equal(line.parentElement, found(document, "#workspace-plan header"));
  assert.equal(line.hidden, true);
  assert.equal(playbook.hidden, true);
  assert.equal(status.previousElementSibling, line.parentElement);

  overview.placeFreshness("documents");
  assert.equal(line.parentElement, found(document, "#workspace-documents header"));
  assert.equal(line.hidden, false);
  assert.equal(playbook.hidden, true);
});

test("tab selection updates history, roving focus and the selected tab's lazy reads", (t) => {
  const { overview, document, window, tabs, effects, writes } = fixture(t);
  window.history.replaceState({}, "", "?deal=deal-demo&tour=demo-tour&document=old&step=old&email=old");
  tabs.pending = "client-portal";
  overview.selectWorkspaceTab("client-portal");
  assert.equal(tabs.pending, null);
  assert.equal(tabs.current, "client-portal");
  assert.equal(window.location.search, "?deal=deal-demo&tour=demo-tour&tab=client-portal");
  assert.deepEqual(writes, [{ data: { workspace: "demo" }, push: false }]);
  for (const { id } of workspaceTabs) {
    const selected = id === "client-portal";
    assert.equal(found(document, `#tab-${id}`).getAttribute("aria-selected"), String(selected));
    assert.equal(found(document, `#tab-${id}`).tabIndex, selected ? 0 : -1);
    assert.equal(found(document, `#workspace-${id}`).hidden, !selected);
  }
  assert.equal(found(document, "#workspace-client-portal p").textContent, "Sample website");
  assert.equal(found(document, ".deal-freshness").parentElement, found(document, "#workspace-client-portal header"));
  assert.deepEqual(effects, ["skills", "tours"]);

  overview.selectWorkspaceTab("plan", { updateUrl: false });
  assert.equal(tabs.current, "plan");
  assert.equal(writes.length, 1);
  assert.equal(found(document, ".deal-freshness").hidden, true);
  assert.deepEqual(effects, ["skills", "tours", "plan:deal-demo"]);

  overview.selectWorkspaceTab("documents");
  overview.selectWorkspaceTab("analysis");
  found(document, "#tab-plan").hidden = true;
  overview.selectWorkspaceTab("plan");
  assert.equal(tabs.current, "overview");
  assert.equal(window.location.search, "?deal=deal-demo&tab=overview");
  assert.deepEqual(effects, ["skills", "tours", "plan:deal-demo", "documents", "analysis", "invoices", "skills"]);
});

test("dated events exclude the next checklist item and open due dates and reset obsolete filters", (t) => {
  const { overview, document, tabs } = fixture(t);
  const next = { id: "next", title: "Next checklist item", due_on: "2026-12-18" };
  const dated = {
    ...detail,
    items: [next, { id: "other", title: "Other checklist item", due_on: "2026-12-13" }],
    next_actions: [
      { id: "open", description: "Read new terms", status: "open", due_on: "2026-12-20", hold_until: "2026-12-16" },
      { id: "done", description: "Check old terms", status: "done", due_on: "2026-12-12" },
    ],
  };
  tabs.timelineType = "Next step";
  document.body.append(...overview.workspaceEventsHtml(dated, next));
  const rows = [...document.querySelectorAll<HTMLLIElement>(".workspace-events li")];
  assert.deepEqual(
    rows.map((row) => row.querySelector("p")?.textContent),
    ["Held until · Read new terms", "Other checklist item", "Due · Check old terms"],
  );
  assert.deepEqual(
    rows.map((row) => row.hidden),
    [false, true, false],
  );
  assert.equal(found<HTMLSelectElement>(document, "#timelineType").value, "Next step");

  overview.workspaceEventsHtml(detail, null);
  assert.equal(tabs.timelineType, "");
});

test("Command Center binds the current deal and disposes its mount once", (t) => {
  const inputs: Parameters<ReturnType<Ports["mountDealCommandCenter"]>["update"]>[0][] = [];
  let actions: Parameters<Ports["mountDealCommandCenter"]>[1] | undefined;
  let disposed = 0;
  const { overview, document, effects } = fixture(t, {
    mountDealCommandCenter(host, ports) {
      assert.equal(host.id, "dealCommandCenter");
      actions = ports;
      return { update: (input) => inputs.push(input), dispose: () => disposed++ };
    },
  });
  overview.mountCommandCenter({ ...detail, next_deal_saves: true, deal: { ...deal, seen: 7 } }, true);
  assert.deepEqual(
    inputs.map((input) => [input.today, input.deal.phase, input.can_save, input.focus_step]),
    [[day, "research", true, "step-demo"]],
  );
  assert.deepEqual(inputs[0]?.suggestions, [{ id: "demo", title: "Review sample offer" }]);
  const controls = required(actions);
  assert.ok(controls.reviewCalls);
  assert.ok(controls.mailReview);
  controls.addNote();
  assert.equal(found<HTMLDialogElement>(document, "#dealUpdateDialog").open, true);
  assert.equal(document.activeElement, found(document, "#overviewNote"));
  controls.markDone({ kind: "step", id: "demo" });
  assert.deepEqual(effects, ["complete:demo"]);
  overview.disposeOverviewPanels();
  overview.updateCommandCenter(detail);
  overview.disposeOverviewPanels();
  assert.equal(disposed, 1);
  assert.equal(inputs.length, 1);
  assert.deepEqual(effects, ["complete:demo", "dispose subpanels", "dispose subpanels"]);
});

test("path move toggles focus, shows an inline refusal, and refreshes after success", async (t) => {
  const moves: [string, unknown][] = [];
  let advisoryOpen: (() => boolean) | undefined;
  const { overview, document, effects, state } = fixture(t, {
    showWorkflowAdvisories(intent, host, stillOpen) {
      assert.equal(intent.to, "legal");
      assert.ok(host?.hasAttribute("data-path-advisories"));
      advisoryOpen = stillOpen;
    },
    async runMove(intent, form) {
      moves.push([intent.to, form.changeReason]);
      return moves.length === 1
        ? { ok: false, errors: ["Move refused."], inlineRefusal: "move:demo" }
        : { ok: true, errors: [] };
    },
  });
  const button = found(document, "[data-path-phase]");
  overview.askPathMove(button);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  const ask = found<HTMLFormElement>(document, ".deal-path-ask");
  const reason = found<HTMLInputElement>(ask, "[name=reason]");
  assert.equal(document.activeElement, reason);
  assert.equal(required(advisoryOpen)(), true);
  state.panelDeal = "other-deal";
  assert.equal(required(advisoryOpen)(), false);
  state.panelDeal = deal.id;
  overview.askPathMove(button);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, button);
  assert.equal(ask.isConnected, false);

  overview.askPathMove(button);
  const second = found<HTMLFormElement>(document, ".deal-path-ask");
  found<HTMLInputElement>(second, "[name=reason]").value = "Sample terms agreed";
  const submit = found<HTMLButtonElement>(second, '[type="submit"]');
  const saving = overview.movePathPhase(second);
  assert.equal(submit.disabled, true);
  await saving;
  assert.equal(found(second, "[data-path-status]").textContent, "Move refused.");
  assert.equal(submit.disabled, false);
  assert.deepEqual(effects, ["forget:move:demo"]);

  await overview.movePathPhase(second);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(second.isConnected, false);
  assert.deepEqual(moves, [
    ["legal", "Sample terms agreed"],
    ["legal", "Sample terms agreed"],
  ]);
  assert.deepEqual(effects, ["forget:move:demo", "refresh deal"]);

  overview.askPathMove(button);
  overview.closePathQuestion();
  assert.equal(document.activeElement, button);
  assert.equal(document.querySelector(".deal-path-ask"), null);
});

test("filed document wrappers render links, open the exact document and retire its pending read", (t) => {
  const { overview, window, document, state, tabs, writes } = fixture(t);
  const fetch = t.mock.method(globalThis, "fetch", () => Promise.resolve(new Response(null, { status: 404 })));
  const file = { id: "file-demo", name: "Sample lease.pdf", version: 2 };
  const list = overview.filedDocumentsHtml([file]);
  assert.equal(list.getAttribute("data-document-view"), "grid");
  assert.equal(found(list, "a").getAttribute("href"), "/api/engine/documents/file-demo");
  assert.equal(found(list, "button").dataset.openDocumentText, file.id);

  state.panelDetail = { deal, documents: [file] };
  overview.openFiledDocumentText(file.id);
  assert.equal(document.querySelector(".deal-document-text"), null);
  assert.equal(fetch.mock.callCount(), 0);

  state.panelDetail = { ...detail, documents: [file] };
  window.history.replaceState({}, "", "?deal=deal-demo&tab=documents&document=file-demo&extraction=sample&page=3");
  overview.openFiledDocumentText("FILE-DEMO", { fromUrl: true, initialExtractionId: "SAMPLE", initialPage: 3 });
  assert.equal(tabs.current, "documents");
  const dialog = found<HTMLDialogElement>(document, "#workspace-documents .deal-document-text");
  assert.equal(dialog.open, true);
  assert.match(dialog.textContent ?? "", /Sample lease\.pdf/);
  assert.deepEqual(writes, [{ data: { workspace: "demo" }, push: false }]);
  assert.equal(
    fetch.mock.calls[0]?.arguments[0],
    "/api/engine/deals/deal-demo/documents/file-demo/text?extraction_id=sample",
  );

  overview.closeFiledDocumentText();
  assert.equal(dialog.isConnected, false);
});
