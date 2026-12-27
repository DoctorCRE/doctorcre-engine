import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import { COPY_LINK_DONE } from "../src/ui/js/workspace-business-controls.ts";
import { type DirectoryDataset, defaultQuery } from "../src/ui/js/workspace-business-model.ts";
import {
  chooseRelationship,
  clientNote,
  closePanelMenu,
  copyRecordLink,
  disposeSinceLastVisit,
  fitClientNote,
  loadActivity,
  loadRole,
  mountRecordNote,
  openNoteForm,
  paintActivity,
  paintPanelHead,
  paintRecordBody,
  placeRecordStep,
  type RecordPanelContext,
  type RecordPanelPorts,
  recordActionsHtml,
  relationshipControlHtml,
  renderRecordPanel,
  showRulingQuestion,
  syncSinceLastVisit,
} from "../src/ui/js/workspace-business-panel.ts";
import type { VendorRole } from "../src/ui/vendor-relationship.ts";
import { required } from "./test-values.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const ROLE: VendorRole = {
  relationship_level: 2,
  disposition: null,
  disposition_reason: null,
  is_target: true,
};
const RELATIONSHIP = { key: "parked", word: "Parked", wantToMeet: true };

function setup(t: TestContext, dataset: DirectoryDataset = "clients") {
  const { window } = new JSDOM("", { url: `https://example.test/${dataset}` });
  t.after(() => window.close());
  const { document } = window;
  const markup = dom(document);
  const { el } = markup;
  const nodes = {
    panel: el("aside", null),
    panelTitle: el("h2", null),
    panelMeta: el("div", null),
    panelActions: el("div", null),
    panelRelationship: el("div", { tabindex: "-1" }),
    panelStatus: el("div", { role: "status" }),
    panelSinceLastVisit: el("div", { hidden: "" }),
    panelBody: el("div", null),
    panelOpen: el("a", null),
    panelDoc: el("div", null),
    panelFooter: el("div", null),
  };
  const { panel, ...content } = nodes;
  panel.append(...Object.values(content));
  document.body.append(panel);
  const record = { id: ID, name: "Sample Practice", ref: "TEST-101", notes: "A synthetic note." };
  const payload = { record, viewer: "joe", source: { observed_at: "2026-12-01T12:00:00Z" } };
  const timers = new Map<number, { callback: () => void; delay: number }>();
  let nextTimer = 0;
  const copy = t.mock.fn(async (_url: string) => {});
  const workspace: RecordPanelContext = {
    ...markup,
    document,
    dom: nodes,
    window: {
      Date: window.Date,
      HTMLElement: window.HTMLElement,
      HTMLDetailsElement: window.HTMLDetailsElement,
      location: window.location,
      navigator: { clipboard: { writeText: copy } },
      setTimeout(callback: () => void, delay = 0) {
        timers.set(++nextTimer, { callback, delay });
        return nextTimer;
      },
      clearTimeout(id?: number) {
        if (id !== undefined) timers.delete(id);
      },
    },
    view: {
      dataset,
      signedOut: false,
      recordId: ID,
      record: { sequence: 1, status: "ready", payload, code: null },
      saveNotice: { id: null, text: "" },
      role: { id: null, value: null },
      activity: { id: null, sequence: 0, result: null },
    },
    vendorLiveQuery: false,
    openingOutreach: null,
    partyEditor: null,
    copyLinkTimer: null,
    vendorSharedNote: null,
    panelSinceLastVisit: null,
    panelSinceLastVisitGen: 0,
  };
  const events: string[] = [];
  const ports = {
    presentDataset: () => required(workspace.view.dataset),
    presentQuery: () => defaultQuery(required(workspace.view.dataset)),
    currentHref: () => window.location.pathname + window.location.search,
    focusWithoutScrolling: (element) => {
      if (element instanceof window.HTMLElement) element.focus({ preventScroll: true });
    },
    capturePanelState: () => events.push("capture"),
    restorePanelState: () => events.push("restore"),
    applyPanelModality: () => {
      panel.hidden = !workspace.view.recordId;
    },
    clearCardSection: () => events.push("clear card"),
    clearPrefetchedDeals: () => events.push("clear prefetch"),
    cardSectionHost: () => el("section", { id: "testCard" }, "Synthetic card content"),
    partySavesOn: () => false,
    vendorOutreachOn: () => false,
    reportDirectoryFailure: (operation) => events.push(operation),
    dealroomClient: async () => ({ findAndCatchUp: async () => ({ state: "not_found", candidates: [] }) }),
    privateSession: () => null,
    loadSinceLastVisit: async () => {
      throw new Error("Unexpected visit mount");
    },
    createSharedNote: () => {
      throw new Error("Unexpected shared note");
    },
    mountPartyStep: (host, id) => {
      host.dataset.partyStep = id;
    },
  } satisfies RecordPanelPorts;
  const editor = {
    actionsHtml: t.mock.fn(() => "<button data-party-edit>Edit</button>"),
    vendorRole: t.mock.fn(async (): Promise<VendorRole | null> => ROLE),
    setRelationship: t.mock.fn(
      async (
        _role: VendorRole,
        _choice: Parameters<NonNullable<RecordPanelContext["partyEditor"]>["setRelationship"]>[1],
      ) => "Try the save again.",
    ),
  };
  const select = <E extends Element = HTMLElement>(selector: string) => required(document.querySelector<E>(selector));
  return { window, document, el, nodes, workspace, record, payload, timers, copy, events, ports, editor, select };
}

test("client notes strip file markers, render linked names, and disclose overflow", (t) => {
  const { workspace, nodes, select } = setup(t);
  assert.equal(clientNote(workspace, {}), "");
  assert.equal(clientNote(workspace, { notes: " (source/file.txt) " }), "");
  nodes.panelBody.append(
    clientNote(workspace, {
      notes: "Ask Sample Contact. (source/file.txt)",
      record_links: [{ text: "Sample Contact", url: `/relationships?person=${OTHER_ID}` }],
    }),
  );
  assert.equal(select(".client-note > h3").textContent, "Notes");
  assert.equal(select(".client-note > p").textContent, "Ask Sample Contact.");
  assert.equal(select(".client-note a").getAttribute("href"), `/relationships?person=${OTHER_ID}`);
  assert.deepEqual(
    [...select("details[data-details-key=notes] summary").children].map((node) => node.textContent),
    ["More", "Less"],
  );
});

test("record actions keep Copy link and show the editor's opening state", (t) => {
  const { workspace, nodes, editor, select } = setup(t);
  const paint = () => nodes.panelActions.replaceChildren(recordActionsHtml(workspace));
  paint();
  assert.equal(nodes.panelActions.textContent, "Copy link");
  assert.equal(select("[data-copy-record-link]").getAttribute("type"), "button");
  workspace.partyEditor = editor;
  paint();
  assert.equal(select<HTMLButtonElement>("[data-party-edit]").disabled, false);
  assert.equal(select("[data-party-link]").textContent, "Link to someone");
  editor.actionsHtml.mock.mockImplementation(() => "<button data-party-edit disabled>Opening…</button>");
  paint();
  assert.equal(select<HTMLButtonElement>("[data-party-edit]").disabled, true);
  assert.equal(select("[data-party-edit]").textContent, "Opening…");
});

test("copy link encodes the record, clears after two seconds, and cancels its timer on redraw", async (t) => {
  const { workspace, nodes, copy, timers } = setup(t);
  workspace.view.recordId = "synthetic /?";
  await copyRecordLink(workspace);
  assert.deepEqual(copy.mock.calls[0]?.arguments, ["https://example.test/clients?record=synthetic%20%2F%3F"]);
  assert.equal(nodes.panelStatus.textContent, COPY_LINK_DONE);
  const timer = required(timers.get(required(workspace.copyLinkTimer)));
  assert.equal(timer.delay, 2000);
  timer.callback();
  assert.equal(nodes.panelStatus.textContent, "");
  assert.equal(workspace.copyLinkTimer, null);
  await copyRecordLink(workspace);
  workspace.view.recordId = OTHER_ID;
  paintPanelHead(workspace);
  assert.equal(nodes.panelStatus.textContent, "");
  assert.equal(timers.size, 0);
  assert.equal(workspace.copyLinkTimer, null);
});

test("clipboard failures report only for the currently displayed record and dataset", async (t) => {
  const { workspace, nodes, copy, timers } = setup(t);
  copy.mock.mockImplementation(async () => {
    throw new Error("Clipboard unavailable");
  });
  await copyRecordLink(workspace);
  assert.equal(nodes.panelStatus.textContent, "Could not copy link. Copy the address from your browser.");
  assert.equal(timers.size, 0);
  const failed = Promise.withResolvers<void>();
  copy.mock.mockImplementation(() => failed.promise);
  const copyingOld = copyRecordLink(workspace);
  workspace.view.recordId = OTHER_ID;
  failed.reject(new Error("Old clipboard failure"));
  await copyingOld;
  assert.equal(nodes.panelStatus.textContent, "");
  const done = Promise.withResolvers<void>();
  copy.mock.mockImplementation(() => done.promise);
  const copyingOther = copyRecordLink(workspace);
  workspace.view.dataset = "vendors";
  done.resolve();
  await copyingOther;
  assert.equal(nodes.panelStatus.textContent, "");
  assert.equal(timers.size, 0);
  workspace.view.recordId = null;
  await copyRecordLink(workspace);
  assert.equal(copy.mock.callCount(), 3);
});

test("the header resets title attributes, preserves the current save notice, and closes an open popover", (t) => {
  const { workspace, nodes, el } = setup(t);
  nodes.panelTitle.title = "Old title";
  nodes.panelTitle.dataset.relationship = "avoid";
  workspace.view.saveNotice = { id: ID, text: "Save unavailable" };
  paintPanelHead(workspace, el("span", null, "Owner"), "Actions", "Parked");
  assert.equal(nodes.panelMeta.innerHTML, "<span>Owner</span>");
  assert.equal(nodes.panelActions.textContent, "Actions");
  assert.equal(nodes.panelRelationship.textContent, "Parked");
  assert.equal(nodes.panelRelationship.hidden, false);
  assert.equal(nodes.panelStatus.textContent, "Save unavailable");
  assert.equal(nodes.panelTitle.hasAttribute("title"), false);
  assert.equal(nodes.panelTitle.hasAttribute("data-relationship"), false);
  const hide = t.mock.fn();
  const popover = el("div", { popover: "" });
  Object.defineProperty(popover, "hidePopover", { value: hide });
  t.mock.method(nodes.panel, "querySelector", (selector: string) => {
    assert.equal(selector, ":popover-open");
    return popover;
  });
  closePanelMenu(workspace);
  assert.equal(hide.mock.callCount(), 1);
  workspace.view.recordId = OTHER_ID;
  paintPanelHead(workspace);
  assert.equal(nodes.panelRelationship.hidden, true);
  assert.equal(nodes.panelStatus.textContent, "");
});

test("relationship controls show read-only, retry, pending, current, and ruling states", (t) => {
  const { workspace, nodes, editor, select, ports } = setup(t, "vendors");
  const paint = (relationship = RELATIONSHIP) =>
    nodes.panelRelationship.replaceChildren(workspace.fragment(relationshipControlHtml(workspace, relationship)));
  paint();
  assert.equal(select(".rel-word").getAttribute("data-relationship"), "parked");
  assert.equal(nodes.panelRelationship.querySelector(".rel-menu"), null);
  workspace.partyEditor = editor;
  paint();
  assert.equal(select<HTMLButtonElement>(".rel-button").disabled, true);
  workspace.view.role = { id: ID, value: null };
  paint();
  assert.equal(select("[role=alert]").textContent, "Could not load the relationship.");
  assert.equal(select("[data-retry=relationship]").textContent, "Try again");
  workspace.view.role.value = { ...ROLE, disposition: "parked", disposition_reason: "Later this year" };
  paint();
  assert.equal(select<HTMLButtonElement>(".rel-button").disabled, false);
  assert.equal(select(".rel-button").getAttribute("popovertarget"), "relationshipMenu");
  assert.equal(select("[aria-current=true]").getAttribute("data-rel-ruling"), "parked");
  assert.deepEqual(
    [...nodes.panelRelationship.querySelectorAll("[data-rel-level]")].map((node) =>
      node.getAttribute("data-rel-level"),
    ),
    ["3", "2", "1", "0", "null"],
  );
  assert.equal(select("[data-rel-target]").getAttribute("aria-pressed"), "true");
  assert.equal(select(".rel-reason").textContent, "Later this year");
  showRulingQuestion(workspace, "avoid", ports);
  const form = select<HTMLFormElement>(".rel-reason-form");
  const field = select<HTMLTextAreaElement>("#relReason");
  assert.equal(form.hidden, false);
  assert.equal(form.dataset.relReason, "avoid");
  assert.equal(select(".rel-choices").hidden, true);
  assert.equal(select("label[for=relReason]").textContent, "Why avoid Sample Practice?");
  assert.equal(select(".rel-reason-form [type=submit]").textContent, "Avoid");
  assert.equal(field.maxLength, 500);
  assert.equal(field.required, true);
  assert.equal(workspace.document.activeElement, field);
  field.value = "Changed";
  showRulingQuestion(workspace, null, ports);
  assert.equal(form.hidden, true);
  assert.equal(select(".rel-choices").hidden, false);
  assert.equal(field.value, "");
  paint({ key: "avoid", word: "Avoid", wantToMeet: false });
  assert.equal(nodes.panelRelationship.querySelector("[data-rel-target]"), null);
});

test("choosing a relationship restores focus and shows the save outcome", async (t) => {
  const { workspace, nodes, editor, ports, select } = setup(t, "vendors");
  t.mock.method(nodes.panel, "querySelector", () => null);
  workspace.partyEditor = editor;
  workspace.view.role = { id: ID, value: ROLE };
  nodes.panelRelationship.replaceChildren(workspace.fragment(relationshipControlHtml(workspace, RELATIONSHIP)));
  const choice = { ruling: "parked", reason: "Later" } as const;
  const save = chooseRelationship(workspace, choice, ports);
  assert.equal(workspace.document.activeElement, select(".rel-button"));
  assert.equal(nodes.panelStatus.textContent, "Saving…");
  await save;
  assert.deepEqual(editor.setRelationship.mock.calls[0]?.arguments, [ROLE, choice]);
  assert.deepEqual(workspace.view.saveNotice, { id: ID, text: "Try the save again." });
  assert.equal(nodes.panelStatus.textContent, "Try the save again.");
  workspace.view.role.id = OTHER_ID;
  await chooseRelationship(workspace, choice, ports);
  assert.equal(editor.setRelationship.mock.callCount(), 1);
});

test("vendor role reads redraw on retry, open a requested ruling, and discard stale answers", async (t) => {
  const { workspace, editor, ports, select } = setup(t, "vendors");
  workspace.partyEditor = editor;
  workspace.view.role = { id: ID, value: null };
  const answer = Promise.withResolvers<VendorRole | null>();
  editor.vendorRole.mock.mockImplementation(() => answer.promise);
  const loading = loadRole(workspace, ID, "parked", ports);
  assert.equal(select<HTMLButtonElement>(".rel-button").disabled, true);
  answer.resolve(ROLE);
  await loading;
  assert.deepEqual(workspace.view.role, { id: ID, value: ROLE });
  assert.equal(select(".rel-reason-form").hidden, false);
  assert.equal(select(".rel-reason-form label").textContent, "Why park Sample Practice?");
  const late = Promise.withResolvers<VendorRole | null>();
  editor.vendorRole.mock.mockImplementation(() => late.promise);
  const old = loadRole(workspace, ID, null, ports);
  workspace.view.record.sequence++;
  late.resolve(null);
  await old;
  assert.equal(workspace.view.role.value, ROLE);
  workspace.view.dataset = "clients";
  await loadRole(workspace, ID, null, ports);
  assert.equal(editor.vendorRole.mock.callCount(), 2);
});

test("visit history mounts read-only, reuses its handle, and clears when the panel closes", async (t) => {
  const { workspace, nodes, ports } = setup(t, "vendors");
  const update = t.mock.fn();
  const dispose = t.mock.fn();
  const visit = t.mock.fn(
    (
      _host: HTMLElement,
      _options: Parameters<Awaited<ReturnType<RecordPanelPorts["loadSinceLastVisit"]>>["mountSinceLastVisit"]>[1],
    ) => ({ update, dispose }),
  );
  const session = {
    engineSignIn: true,
    revoked: false,
    readOnly: true,
    async verify() {
      return { actor: { slug: "joe" }, csrf_token: "synthetic" };
    },
  };
  const loadSinceLastVisit = t.mock.fn(async () => ({ mountSinceLastVisit: visit }));
  const live = { ...ports, privateSession: () => session, loadSinceLastVisit };
  syncSinceLastVisit(workspace, ID, live);
  await Promise.resolve();
  assert.equal(nodes.panelSinceLastVisit.hidden, false);
  const [host, options] = required(visit.mock.calls[0]).arguments;
  assert.equal(host, nodes.panelSinceLastVisit);
  assert.deepEqual(
    { ...options, request: typeof options.request },
    { recordKind: "vendor", recordId: ID, mode: "beside", visible: true, readOnly: true, request: "function" },
  );
  workspace.view.recordView = "page";
  syncSinceLastVisit(workspace, ID, live);
  assert.deepEqual(update.mock.calls[0]?.arguments, [{ mode: "overview", visible: true, readOnly: true }]);
  assert.equal(loadSinceLastVisit.mock.callCount(), 1);
  nodes.panelSinceLastVisit.textContent = "Previous changes";
  disposeSinceLastVisit(workspace);
  assert.equal(dispose.mock.callCount(), 1);
  assert.equal(nodes.panelSinceLastVisit.hidden, true);
  assert.equal(nodes.panelSinceLastVisit.textContent, "");
  assert.equal(workspace.panelSinceLastVisit, null);
  syncSinceLastVisit(workspace, "not-a-uuid", live);
  assert.equal(loadSinceLastVisit.mock.callCount(), 1);
});

test("a visit import resolved after disposal cannot mount", async (t) => {
  const { workspace, nodes, ports } = setup(t);
  const mount = t.mock.fn(() => ({ update() {}, dispose() {} }));
  const pending = Promise.withResolvers<{ mountSinceLastVisit: typeof mount }>();
  syncSinceLastVisit(workspace, ID, {
    ...ports,
    privateSession: () => ({
      engineSignIn: true,
      revoked: false,
      readOnly: true,
      async verify() {
        return { actor: { slug: "joe" }, csrf_token: "synthetic" };
      },
    }),
    loadSinceLastVisit: () => pending.promise,
  });
  disposeSinceLastVisit(workspace);
  pending.resolve({ mountSinceLastVisit: mount });
  await pending.promise;
  assert.equal(mount.mock.callCount(), 0);
  assert.equal(nodes.panelSinceLastVisit.hidden, true);
});

test("the step slot reuses only the current record's step and note fitting respects open disclosures", (t) => {
  const { workspace, el, nodes, ports, select } = setup(t);
  const old = el("section", { "data-party-step": ID }, "Retained step");
  const slot = () => el("section", { "data-step-slot": "" });
  nodes.panelBody.replaceChildren(slot());
  placeRecordStep(workspace, old, ID, ports);
  assert.equal(nodes.panelBody.firstChild, old);
  nodes.panelBody.replaceChildren(slot());
  placeRecordStep(workspace, old, OTHER_ID, ports);
  assert.equal(select("[data-step-slot]").dataset.partyStep, OTHER_ID);
  assert.equal(old.isConnected, false);
  nodes.panelBody.replaceChildren(workspace.fragment(clientNote(workspace, { notes: "Note" })));
  const note = select(".client-note > p");
  const more = select<HTMLDetailsElement>(".client-note > details");
  Object.defineProperty(note, "clientHeight", { value: 30 });
  const height = Object.defineProperty(note, "scrollHeight", { value: 30, configurable: true });
  fitClientNote(workspace);
  assert.equal(more.hidden, true);
  Object.defineProperty(height, "scrollHeight", { value: 60, configurable: true });
  fitClientNote(workspace);
  assert.equal(more.hidden, false);
  more.open = true;
  Object.defineProperty(height, "scrollHeight", { value: 30 });
  fitClientNote(workspace);
  assert.equal(more.hidden, false);
});

test("shared notes remain hidden until verified, preserve the draft, and focus the opened field", async (t) => {
  const { workspace, ports, record, nodes, el } = setup(t, "vendors");
  const field = el("textarea", { name: "text" });
  const form = el("form", { class: "activity-note" }, field);
  const open = t.mock.fn();
  const mount = t.mock.fn();
  const scroll = t.mock.fn();
  Object.defineProperty(form, "scrollIntoView", { value: scroll });
  nodes.panelBody.append(form);
  const session = Promise.withResolvers<{ actor: { slug: string }; csrf_token: string }>();
  const notePorts = {
    ...ports,
    privateSession: () => ({ engineSignIn: true, readOnly: false, revoked: false, verify: () => session.promise }),
    createSharedNote: t.mock.fn(() => ({ mount, open, preserve: () => null, unmount() {} })),
  };
  mountRecordNote(workspace, null, record, notePorts);
  assert.equal(form.hidden, true);
  openNoteForm(workspace, "call");
  assert.equal(open.mock.callCount(), 0);
  session.resolve({ actor: { slug: "joe" }, csrf_token: "synthetic" });
  await session.promise;
  assert.equal(form.hidden, false);
  assert.deepEqual(mount.mock.calls[0]?.arguments, [form]);
  openNoteForm(workspace, "call");
  assert.deepEqual(open.mock.calls[0]?.arguments, [form, "call"]);
  assert.deepEqual(scroll.mock.calls[0]?.arguments, [{ block: "nearest" }]);
  assert.equal(workspace.document.activeElement, field);
  const restore = t.mock.fn();
  mountRecordNote(workspace, restore, record, notePorts);
  assert.deepEqual(restore.mock.calls[0]?.arguments, [form]);
  assert.equal(notePorts.createSharedNote.mock.callCount(), 1);
});

test("the record body restores a step and note form around the new card content", (t) => {
  const { workspace, ports, payload, nodes, el, select, events } = setup(t, "vendors");
  workspace.document.documentElement.setAttribute("data-home-today-from-engine", "");
  workspace.document.documentElement.setAttribute("data-deals-saves-from-engine", "");
  const step = el("section", { "data-party-step": ID }, "Original step");
  const priorForm = el("form", { class: "activity-note" }, el("textarea", { name: "text" }, "Original draft"));
  nodes.panelBody.replaceChildren(step, priorForm);
  nodes.panelBody.dataset.recordId = ID;
  workspace.vendorSharedNote = {
    id: ID,
    actor: "joe",
    mount() {},
    open() {},
    unmount() {},
    preserve: () => (slot) => slot.replaceWith(priorForm),
  };
  paintRecordBody(workspace, "vendors", payload, [], { ...ports, partySavesOn: () => true });
  assert.equal(select("#testCard").textContent, "Synthetic card content");
  assert.equal(select("[data-party-step]"), step);
  assert.equal(select("form.activity-note"), priorForm);
  assert.deepEqual(events, ["restore"]);
});

test("client record panel omits internal reference codes from the body", (t) => {
  const { workspace, ports, nodes } = setup(t, "clients");
  workspace.view.record = {
    sequence: 1,
    status: "ready",
    code: null,
    payload: {
      viewer: "joe",
      record: { id: ID, party_id: ID, name: "Example Clinic", ref: "C-042" },
      source: { observed_at: "2026-10-05T12:00:00Z" },
    },
  };
  renderRecordPanel(workspace, ports);
  assert.equal(nodes.panelBody.querySelector('details[data-details-key="reference"]'), null);
  assert.equal(nodes.panelBody.textContent?.includes("Internal reference"), false);
  assert.equal(nodes.panelBody.textContent?.includes("C-042"), false);
});

test("a read-only vendor says why notes are off and a writable one offers them", (t) => {
  const { workspace, ports, nodes } = setup(t, "vendors");
  workspace.document.documentElement.setAttribute("data-home-today-from-engine", "");
  workspace.document.documentElement.setAttribute("data-deals-saves-from-engine", "");
  const reason = "Changes are not saved in read-only view.";
  const show = (readOnly: boolean) => {
    renderRecordPanel(workspace, {
      ...ports,
      partySavesOn: () => true,
      privateSession: () => ({
        engineSignIn: false,
        revoked: false,
        readOnly,
        verify: () => new Promise(() => {}),
      }),
    });
    const activity = [...nodes.panelBody.querySelectorAll(".record-section")].find(
      (section) => section.querySelector("h3")?.textContent === "Shared activity",
    );
    return {
      form: Boolean(activity?.querySelector("form")),
      text: activity?.querySelector("p")?.textContent,
      actions: [...nodes.panelFooter.querySelectorAll<HTMLButtonElement>("button")]
        .filter((button) => button.textContent !== "Email")
        .map(({ textContent, disabled, title }) => [textContent, disabled, title]),
    };
  };
  assert.deepEqual(show(true), {
    form: false,
    text: reason,
    actions: [
      ["Log a call", true, reason],
      ["Add note", true, reason],
    ],
  });
  assert.deepEqual(show(false), {
    form: true,
    text: "",
    actions: [
      ["Log a call", false, ""],
      ["Add note", false, ""],
    ],
  });
});

test("rendering follows panel states, retains action focus, and clears record-owned content on close", (t) => {
  const { workspace, ports, nodes, select, events } = setup(t);
  workspace.view.record.status = "loading";
  renderRecordPanel(workspace, ports);
  assert.equal(nodes.panelTitle.textContent, "Opening…");
  workspace.view.record.status = "error";
  workspace.view.record.code = "DEPENDENCY_UNAVAILABLE";
  renderRecordPanel(workspace, ports);
  assert.ok(select("[data-retry=record]"));
  workspace.view.record.status = "ready";
  renderRecordPanel(workspace, ports);
  assert.equal(nodes.panelTitle.textContent, "Sample Practice");
  assert.equal(select(".client-note p").textContent, "A synthetic note.");
  assert.match(nodes.panelOpen.getAttribute("href") ?? "", /record-view=page/);
  const copy = select("[data-copy-record-link]");
  copy.focus();
  renderRecordPanel(workspace, ports);
  assert.equal(workspace.document.activeElement, select("[data-copy-record-link]"));
  assert.equal(copy.isConnected, false);
  workspace.view.signedOut = true;
  renderRecordPanel(workspace, ports);
  assert.equal(nodes.panelTitle.textContent, "Your session has ended");
  assert.equal(nodes.panelBody.querySelector(".client-note"), null);
  assert.equal(select("a[href^='/auth/login']").textContent, "Sign in");
  workspace.view.recordId = null;
  t.mock.method(nodes.panel, "querySelector", () => null);
  renderRecordPanel(workspace, ports);
  assert.equal(nodes.panel.hidden, true);
  assert.deepEqual(events.slice(-2), ["clear prefetch", "clear card"]);
});

test("activity redraw replaces just its section and focuses retry after a failed read", async (t) => {
  const { workspace, ports, record, nodes, el, select, events } = setup(t);
  const note = el("p", null, "Preserved note");
  nodes.panelBody.append(note, el("section", { id: "recordActivity", tabindex: "-1" }));
  const initial = select("#recordActivity");
  initial.focus();
  const client = t.mock.fn(async (_request: { query: string; ref: string; limit: number }) => {
    throw new Error("Read unavailable");
  });
  await loadActivity(workspace, ID, record, { ...ports, dealroomClient: async () => ({ findAndCatchUp: client }) });
  assert.deepEqual(client.mock.calls[0]?.arguments, [{ query: record.name, ref: record.ref, limit: 50 }]);
  assert.equal(workspace.view.activity.result?.state, "unavailable");
  assert.equal(initial.isConnected, false);
  assert.equal(note.isConnected, true);
  assert.equal(select("#recordActivity").getAttribute("aria-live"), "polite");
  assert.equal(workspace.document.activeElement, select("[data-retry=activity]"));
  assert.deepEqual(events, ["capture", "restore"]);
  workspace.view.activity.result = { state: "not_found" };
  paintActivity(workspace, ID, ports);
  assert.equal(select("#recordActivity [data-state]").dataset.state, "not_found");
  assert.equal(note.isConnected, true);
});

test("activity discards superseded reads and answers for a record that has closed", async (t) => {
  const { workspace, ports, record, nodes, el, select } = setup(t);
  nodes.panelBody.append(el("section", { id: "recordActivity" }));
  const late = Promise.withResolvers<unknown>();
  const old = loadActivity(workspace, ID, record, {
    ...ports,
    dealroomClient: async () => ({ findAndCatchUp: () => late.promise }),
  });
  await loadActivity(workspace, ID, { ...record, ref: "" }, ports);
  late.resolve({ state: "not_found", candidates: [] });
  await old;
  assert.equal(workspace.view.activity.result?.state, "no_ref");
  const shown = select("#recordActivity");
  const closed = Promise.withResolvers<unknown>();
  const loading = loadActivity(workspace, ID, record, {
    ...ports,
    dealroomClient: async () => ({ findAndCatchUp: () => closed.promise }),
  });
  workspace.view.recordId = OTHER_ID;
  closed.resolve({ state: "not_found", candidates: [] });
  await loading;
  assert.equal(workspace.view.activity.result, null);
  assert.equal(select("#recordActivity"), shown);
});

test("matched vendor activity paints rows and keeps focus in the replaced section", async (t) => {
  const { workspace, ports, record, nodes, el, select } = setup(t, "vendors");
  const initial = el("section", { id: "recordActivity", tabindex: "-1" });
  nodes.panelBody.append(initial);
  initial.focus();
  const client = t.mock.fn(async (_request: { query: string; ref: string; limit: number }) => ({
    state: "completed",
    match: { target: record.ref },
    catch_up: {
      subject: { type: "vendor", id: ID },
      timeline: [{ summary: "Reviewed a synthetic introduction", entry_kind: "event" }],
    },
  }));
  await loadActivity(workspace, ID, record, { ...ports, dealroomClient: async () => ({ findAndCatchUp: client }) });
  assert.deepEqual(client.mock.calls[0]?.arguments, [{ query: record.name, ref: ID, limit: 10 }]);
  assert.equal(workspace.view.activity.result?.state, "ready");
  assert.equal(select("[data-kind=event] .activity-what").textContent, "Reviewed a synthetic introduction");
  assert.equal(workspace.document.activeElement, select("#recordActivity"));
});
