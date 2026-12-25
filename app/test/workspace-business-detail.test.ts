import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { type Child, dom } from "../src/ui/dom.ts";
import type { ActivityRow, ActivityStateResult, ClientActivityRow } from "../src/ui/js/record-activity-model.ts";
import {
  activityHtml,
  clientActivity,
  clientActivityList,
  crossRoleLinkHtml,
  type DirectoryDetailRecord,
  docHref,
  paintPaneChrome,
  paintPanelLoading,
  paintPanelSignedOut,
  paintPanelUnavailable,
  paintRecordHead,
  paintRecordTitle,
  paneButton,
  recordAskDoc,
  recordBodyHtml,
  recordReference,
  recordSectionCards,
} from "../src/ui/js/workspace-business-detail.ts";
import { type DirectoryDataset, defaultQuery, type ViewState } from "../src/ui/js/workspace-business-model.ts";
import { required } from "./test-values.ts";

const clientId = "10000000-0000-4000-8000-000000000001";
const partyId = "10000000-0000-4000-8000-000000000002";
const vendorId = "20000000-0000-4000-8000-000000000001";
const dealId = "30000000-0000-4000-8000-000000000001";
const when = "2026-10-04T16:00:00Z";

function setup(
  t: TestContext,
  {
    dataset = "clients",
    url = `https://example.test/${dataset}`,
    recordId = clientId,
    recordView,
    activity = { id: null, result: null },
  }: {
    dataset?: DirectoryDataset | null;
    url?: string;
    recordId?: string | null;
    recordView?: ViewState["recordView"];
    activity?: { id: string | null; result: ActivityStateResult | null };
  } = {},
) {
  const { window } = new JSDOM("", { url });
  t.after(() => window.close());
  const { document } = window;
  const { el, fragment } = dom(document);
  const nodes = {
    panelTitle: el("h2", { id: "recordTitle" }),
    panelBody: el("div", { id: "recordBody" }),
    panelOpen: el("a", { id: "recordOpen" }),
    panelDoc: el("div", { id: "recordDoc" }),
    panelFooter: el("div", { id: "recordFooter" }),
  };
  document.body.append(...Object.values(nodes));
  let readOutreachAction: ((record: unknown) => { kind: "launch"; vendorId: string } | undefined) | undefined;
  const workspace = {
    window,
    document,
    el,
    fragment,
    dom: nodes,
    view: {
      dataset,
      recordId,
      recordView,
      activity,
      record: {},
    },
    vendorLiveQuery: false,
    openingOutreach: null,
    readOutreachAction,
  };
  const render = (child: Child) => el("div", null, child);
  const reloadButton = (area: string, label = "Refresh", className: string | null = "action secondary-action") =>
    el("button", { type: "button", class: className, "data-retry": area }, label);
  return { window, document, workspace, render, reloadButton };
}

const contents = (node: ParentNode, selector: string) =>
  [...node.querySelectorAll(selector)].map((item) => item.textContent);

test("panel signed-out, loading, and unavailable states dispose visit history and show matching copy", (t) => {
  const { workspace, reloadButton } = setup(t, { url: "https://example.test/clients?q=dental&record=client-1" });
  let disposed = 0;
  const disposeSinceLastVisit = () => {
    disposed++;
  };

  paintPanelSignedOut(workspace, {
    disposeSinceLastVisit,
    currentHref: () => "/clients?q=dental&record=client-1",
  });
  assert.equal(disposed, 1);
  assert.equal(workspace.dom.panelTitle.textContent, "Your session has ended");
  assert.equal(
    workspace.dom.panelBody.querySelector("a.primary-action")?.getAttribute("href"),
    "/auth/login?return_to=%2Fclients%3Fq%3Ddental%26record%3Dclient-1",
  );
  assert.equal(workspace.dom.panelBody.querySelector("a.primary-action")?.textContent, "Sign in");

  paintPanelLoading(workspace, { disposeSinceLastVisit });
  assert.equal(disposed, 2);
  assert.equal(workspace.dom.panelTitle.textContent, "Opening…");
  assert.equal(workspace.dom.panelBody.querySelector(".attention-copy")?.textContent, "Opening this record.");
  assert.equal(workspace.dom.panelBody.querySelectorAll(".skeleton-line").length, 2);
  assert.equal(workspace.dom.panelBody.querySelectorAll(".skeleton-line.short").length, 1);

  for (const [code, expectedTitle] of [
    ["RECORD_NOT_FOUND", "Not here"],
    ["AUTHORIZATION_REFUSED", "Record unavailable"],
    ["TENANT_SCOPE_REFUSED", "Record unavailable"],
    ["UNREACHABLE", "This did not load"],
    [null, "This did not load"],
  ] as const) {
    paintPanelUnavailable(workspace, code, { disposeSinceLastVisit, directoryReloadButton: reloadButton });
    assert.equal(workspace.dom.panelTitle.textContent, expectedTitle);
    assert.equal(workspace.dom.panelBody.querySelector('button[data-retry="record"]')?.textContent, "Refresh");
  }
  assert.equal(disposed, 7);
});

test("record head and title render vendor firm, category, owner, relationship mark, and strip vendor codes", (t) => {
  const { workspace, render } = setup(t, { dataset: "vendors", recordId: vendorId });
  const heads: { meta: Child; actions: Child; relationship: Child }[] = [];
  const vendor: DirectoryDetailRecord = {
    id: vendorId,
    name: "Sample Broker (V-SUP-001)",
    party_kind: "person",
    recorded_category: "lending",
    recorded_category_label: "Lender",
    owner_label: "Joe Example",
    relationship_level: 3,
    people: [{ company: { name: "Sample Capital (V-SUP-002)" }, contact: { id: "c1", name: "Sample Broker" } }],
  };

  const relationship = paintRecordHead(workspace, vendor, true, {
    paintPanelHead: (meta = "", actions = "", rel = "") => {
      heads.push({ meta, actions, relationship: rel });
    },
    recordActionsHtml: () => workspace.el("button", null, "Copy link"),
    relationshipControlHtml: (rel) => workspace.el("span", { class: "rel-stub" }, rel.word),
  });
  assert.equal(relationship?.key, "core");
  const head = required(heads.at(-1));
  assert.deepEqual(contents(render(head.meta), "span"), ["Sample Capital", "Lender", "Owner Joe", "Owner", "Joe"]);
  assert.equal(render(head.actions).textContent, "Copy link");
  assert.equal(render(head.relationship).textContent, "Core");

  paintRecordTitle(workspace, vendor, true, relationship);
  assert.equal(workspace.dom.panelTitle.title, "Sample Broker");
  assert.equal(workspace.dom.panelTitle.dataset.relationship, "core");
  assert.equal(workspace.dom.panelTitle.textContent, "Sample Broker");
  assert.equal(workspace.dom.panelTitle.querySelector(".rel-shape")?.getAttribute("aria-hidden"), "true");

  assert.throws(
    () => paintRecordTitle({ ...workspace, dom: { panelTitle: null } }, vendor, true, relationship),
    /Missing #recordTitle/,
  );

  const clientHead = paintRecordHead(workspace, { id: clientId, name: "Clinic (C-001)" }, false, {
    paintPanelHead: (meta = "", actions = "", rel = "") => {
      heads.push({ meta, actions, relationship: rel });
    },
    recordActionsHtml: () => workspace.el("button", null, "Copy link"),
    relationshipControlHtml: () => workspace.el("span", null, "unexpected"),
  });
  assert.equal(clientHead, null);
  assert.equal(render(required(heads.at(-1)).relationship).textContent, "");
  paintRecordTitle(workspace, { name: "Clinic (C-001)" }, false, null);
  assert.equal(workspace.dom.panelTitle.textContent, "Clinic (C-001)");
});

test("recordReference shows internal reference only for clients with a known ref", (t) => {
  const { workspace, render } = setup(t);
  const clientRef = render(recordReference(workspace, { ref: "CLI-042" }, false));
  assert.equal(clientRef.querySelector("details")?.dataset.detailsKey, "reference");
  assert.deepEqual(contents(clientRef, "summary, dt, dd"), ["Details", "Internal reference", "CLI-042"]);

  assert.equal(recordReference(workspace, { ref: "V-042" }, true), "");
  assert.equal(recordReference(workspace, { ref: null }, false), "");
  assert.equal(recordReference(workspace, { ref: "   " }, false), "");
});

test("recordSectionCards filters hidden fields, deduplicates person-vendor contacts and intro notes, and renders notes and unresolved flags", (t) => {
  const { workspace, render } = setup(t, { dataset: "vendors" });
  const personVendor: DirectoryDetailRecord = {
    id: vendorId,
    name: "Sample Adviser (V-SUP-001)",
    party_kind: "person",
    people: [{ contact: { id: "c1", name: "Sample Adviser", phone: "202-555-0101", email: "adv@example.test" } }],
    recorded_category: "unknown_cat",
    recorded_category_label: null,
    phone: "202-555-0101",
    cell: "202-555-0102",
    email: "adv@example.test",
    title: "Principal",
    ref: "V-SUP-001",
    record_version: 3,
    offers: "Loans",
    last_touch: "2026-10-01",
    seeking: "Dental practices",
    intro_notes: "Met at conference",
    relationship: {
      recent_entries: [{ id: "e1", kind: "note", summary: "Met at conference" }],
    },
  };
  const vendorNode = render(recordSectionCards(workspace, "vendors", personVendor, true));
  const vendorLabels = contents(vendorNode, "dt");
  assert.equal(vendorLabels.includes("Phone"), false);
  assert.equal(vendorLabels.includes("Mobile"), false);
  assert.equal(vendorLabels.includes("Email"), false);
  assert.equal(vendorLabels.includes("Category"), false);
  assert.equal(vendorLabels.includes("Version"), false);
  assert.equal(vendorLabels.includes("Vendor reference"), false);
  assert.equal(vendorLabels.includes("What they offer"), false);
  assert.equal(vendorLabels.includes("Last touch"), false);
  assert.equal(vendorLabels.includes("Intro notes"), false);
  assert.equal(vendorLabels.includes("Title"), true);
  assert.equal(vendorLabels.includes("What they are looking for"), true);

  const companyVendor: DirectoryDetailRecord = {
    ...personVendor,
    party_kind: "company",
    intro_notes: "Primary note line\nSecond line of notes",
    relationship: { recent_entries: [] },
  };
  const companyNode = render(recordSectionCards(workspace, "vendors", companyVendor, true));
  assert.equal(contents(companyNode, "dt").includes("Phone"), true);
  assert.equal(contents(companyNode, "dt").includes("Intro notes"), true);
  assert.equal(companyNode.querySelector(".contact-call")?.getAttribute("href"), "tel:2025550101");
  assert.equal(companyNode.querySelector(".contact-email")?.getAttribute("href"), "mailto:adv@example.test");
  assert.equal(companyNode.querySelector(".note-summary")?.textContent, "Primary note line");
  assert.equal(
    companyNode.querySelector('details[data-details-key="notes"] .entry-detail')?.textContent,
    "Primary note line\nSecond line of notes",
  );

  const clientRecord: DirectoryDetailRecord = {
    id: clientId,
    name: "Example Clinic",
    phone: "2025550199",
    email: "clinic@example.test",
    recorded_client_type: "mystery_code",
    recorded_client_type_label: null,
  };
  const clientNode = render(recordSectionCards(workspace, "clients", clientRecord, false));
  assert.equal(clientNode.querySelector(".contact-call")?.getAttribute("href"), "tel:2025550199");
  assert.equal(clientNode.querySelector(".contact-email")?.getAttribute("href"), "mailto:clinic@example.test");
  assert.equal(clientNode.querySelector(".record-field.unresolved .unresolved-flag")?.textContent, "Not recorded");
});

test("crossRoleLinkHtml, docHref, and recordAskDoc handle clients, vendors, and live mode", (t) => {
  const { workspace, render } = setup(t, {
    dataset: "clients",
    url: "https://example.test/clients?mode=live",
  });
  const clientLink = render(
    crossRoleLinkHtml(workspace, "clients", { id: clientId, party_id: partyId, also_vendor: true }),
  );
  assert.equal(clientLink.querySelector("[data-cross-role-link]")?.textContent, "Also a vendor · open");
  assert.match(
    clientLink.querySelector("a")?.getAttribute("href") ?? "",
    new RegExp(`^/vendors\\?.*record=${partyId}$`),
  );
  assert.equal(crossRoleLinkHtml(workspace, "clients", { id: clientId, also_vendor: false }), "");

  const vendorLink = render(crossRoleLinkHtml(workspace, "vendors", { id: vendorId, also_client: true }));
  assert.equal(vendorLink.querySelector("[data-cross-role-link]")?.textContent, "Also a client · open");
  assert.match(
    vendorLink.querySelector("a")?.getAttribute("href") ?? "",
    new RegExp(`^/clients\\?.*record=${vendorId}$`),
  );

  assert.equal(
    docHref(workspace, "Check status", { id: clientId, party_id: partyId }),
    `/doc-chats?client=${partyId}&mode=live#question=Check+status`,
  );
  const clientForm = render(recordAskDoc(workspace, "Example Clinic"));
  assert.equal(
    clientForm.querySelector("textarea")?.textContent,
    "What did we last promise Example Clinic? Check recent emails and notes.",
  );

  const vendorSetup = setup(t, { dataset: "vendors", url: "https://example.test/vendors" });
  assert.equal(
    docHref(vendorSetup.workspace, "Summarize history", { id: vendorId, party_id: partyId }),
    "/doc-chats#question=Summarize+history",
  );
  const vendorForm = vendorSetup.render(recordAskDoc(vendorSetup.workspace, "Sample Lending"));
  assert.equal(
    vendorForm.querySelector("textarea")?.textContent,
    "Catch me up on Sample Lending: recent deals, notes and outreach.",
  );
  assert.equal(
    paneButton(vendorSetup.workspace, "Email", { "data-launch-vendor-email": "" }).outerHTML,
    '<button type="button" class="v2-btn v2-btn--secondary" data-launch-vendor-email="">Email</button>',
  );
});

test("paintPaneChrome preserves typed Ask Doc question on matching docKey and updates email and note actions", (t) => {
  const { workspace } = setup(t, { dataset: "vendors", recordId: vendorId, recordView: "beside" });
  const ports = { presentQuery: () => defaultQuery("vendors"), readOnly: false };
  const record = { id: vendorId, party_id: partyId, name: "Sample Lending (V-SUP-001)", email: "desk@example.test" };

  paintPaneChrome(workspace, record, ports);
  assert.equal(workspace.dom.panelOpen.hidden, false);
  assert.match(workspace.dom.panelOpen.getAttribute("href") ?? "", /record-view=page/);
  const textarea = required(workspace.dom.panelDoc.querySelector<HTMLTextAreaElement>("textarea"));
  textarea.value = "Partner custom question";
  const initialEmailLink = workspace.dom.panelFooter.querySelector("a");
  assert.equal(initialEmailLink?.getAttribute("href"), "mailto:desk@example.test");
  assert.equal(workspace.dom.panelFooter.querySelectorAll("button[disabled]").length, 2);

  workspace.dom.panelBody.append(
    workspace.el("button", { "data-launch-vendor-email": "" }, "Draft email"),
    workspace.el("form", { class: "activity-note" }),
  );
  workspace.view.recordView = "page";
  paintPaneChrome(workspace, record, ports);
  assert.equal(workspace.dom.panelOpen.hidden, true);
  assert.equal(workspace.dom.panelDoc.querySelector<HTMLTextAreaElement>("textarea"), textarea);
  assert.equal(textarea.value, "Partner custom question");
  assert.equal(workspace.dom.panelFooter.querySelector("button[data-launch-vendor-email]")?.textContent, "Email");
  assert.equal(
    workspace.dom.panelFooter.querySelector('button[data-pane-note="call"]')?.hasAttribute("disabled"),
    false,
  );
  assert.equal(
    workspace.dom.panelFooter.querySelector('button[data-pane-note="note"]')?.hasAttribute("disabled"),
    false,
  );

  workspace.dom.panelBody.replaceChildren();
  paintPaneChrome(workspace, { id: "other-vendor", name: "No Mail Vendor", email: null }, ports);
  assert.notEqual(workspace.dom.panelDoc.querySelector("textarea"), textarea);
  const disabledButtons = [...workspace.dom.panelFooter.querySelectorAll<HTMLButtonElement>("button[disabled]")];
  assert.equal(disabledButtons.length, 3);
  assert.equal(disabledButtons[0]?.title, "No email recorded");
  assert.equal(disabledButtons[1]?.title, "Notes are not saved from this record yet");
});

test("recordBodyHtml assembles client and vendor body sections behind ports", (t) => {
  const clientSetup = setup(t, { dataset: "clients", recordId: clientId });
  clientSetup.document.documentElement.setAttribute("data-home-today-from-engine", "");
  const clientFrag = recordBodyHtml(
    clientSetup.workspace,
    "clients",
    {
      record: { id: clientId, party_id: partyId, name: "Example Clinic", also_vendor: true },
      source: { observed_at: when },
    },
    [clientSetup.workspace.el("section", { class: "record-section" }, "Details")],
    recordReference(clientSetup.workspace, { ref: "CLI-10" }, false),
    {
      partySavesOn: () => true,
      vendorOutreachOn: () => false,
      readOnly: false,
      clientNote: (rec) => clientSetup.workspace.el("section", { class: "client-note" }, rec.name),
      directoryReloadButton: clientSetup.reloadButton,
    },
  );
  const clientRoot = clientSetup.render(clientFrag);
  assert.ok(clientRoot.querySelector("[data-cross-role-link]"));
  assert.ok(clientRoot.querySelector("[data-step-slot]"));
  assert.ok(clientRoot.querySelector("#cardSectionSlot"));
  assert.equal(clientRoot.querySelector("client-relationships-record")?.getAttribute("data-party-id"), partyId);
  assert.equal(
    clientRoot.querySelector("client-relationships-record a")?.getAttribute("href"),
    `/relationships?node=party:${partyId}&view=team&context=client`,
  );
  assert.equal(clientRoot.querySelector(".client-note")?.textContent, "Example Clinic");
  assert.ok(clientRoot.querySelector('details[data-details-key="reference"]'));
  assert.ok(clientRoot.querySelector("#recordActivity"));
  assert.match(clientRoot.querySelector(".observed")?.textContent ?? "", /^Updated /);

  const vendorSetup = setup(t, { dataset: "vendors", recordId: vendorId });
  vendorSetup.document.documentElement.setAttribute("data-deals-saves-from-engine", "");
  vendorSetup.document.documentElement.setAttribute("data-home-today-from-engine", "");
  vendorSetup.workspace.readOutreachAction = () => ({ kind: "launch", vendorId });
  const vendorFrag = recordBodyHtml(
    vendorSetup.workspace,
    "vendors",
    { record: { id: vendorId, name: "Sample Lending" }, source: { observed_at: when } },
    [],
    "",
    {
      partySavesOn: () => true,
      vendorOutreachOn: () => true,
      readOnly: false,
      clientNote: () => vendorSetup.workspace.el("section", { class: "client-note" }, "Should not render"),
      directoryReloadButton: vendorSetup.reloadButton,
    },
  );
  const vendorRoot = vendorSetup.render(vendorFrag);
  assert.ok(vendorRoot.querySelector(".vendor-outreach [data-launch-vendor-email]"));
  assert.ok(vendorRoot.querySelector("form.activity-note"));
  assert.equal(vendorRoot.querySelector(".client-note"), null);
});

test("clientActivity previews three rows, puts overflow in Show all, and renders deal links and email disclosures", (t) => {
  const { workspace, render } = setup(t, { dataset: "clients", recordId: clientId });
  const rows: ClientActivityRow[] = [
    {
      when,
      actor: "Joe",
      stepOwner: "Dell’s step",
      filedOn: "on deal Example Lease",
      what: "Sent lease draft",
      dealId,
      email: { line: "Sent lease draft", subject: "Lease draft", header: "Email to Sample Contact", body: "Attached." },
    },
    {
      when: "2026-10-03T16:00:00Z",
      actor: null,
      stepOwner: null,
      filedOn: null,
      what: "Received email",
      dealId: null,
      email: { line: "Received email", subject: "Follow-up", header: null, body: "Looks good." },
    },
    { when: null, actor: null, stepOwner: null, filedOn: null, what: "Added note", dealId: null, email: null },
    { when: null, actor: null, stepOwner: null, filedOn: null, what: "Fourth activity", dealId: null, email: null },
  ];
  const node = render(clientActivity(workspace, rows));
  const lists = node.querySelectorAll("ol.client-activity");
  assert.equal(lists.length, 2);
  assert.equal(lists[0]?.querySelectorAll("li.activity-row").length, 3);
  assert.equal(lists[1]?.querySelectorAll("li.activity-row").length, 1);
  assert.equal(lists[0]?.querySelector("a")?.getAttribute("href"), `/deals?deal=${dealId}`);
  assert.equal(
    lists[0]?.querySelector(`details[data-details-key="email-${when}-0"] > summary`)?.textContent,
    "Read email",
  );
  assert.equal(lists[0]?.querySelector(".activity-filed")?.textContent, "· Dell’s step · on deal Example Lease");
  assert.match(lists[0]?.querySelector(".activity-when")?.textContent ?? "", /· Joe$/);
  assert.equal(
    lists[0]?.querySelector('details[data-details-key="email-2026-10-03T16:00:00Z-1"] > summary')?.textContent,
    "Received email",
  );
  assert.deepEqual(contents(node, 'details[data-details-key="more-activity"] > summary > span'), [
    "Show all",
    "Show less",
  ]);
  assert.equal(render(clientActivityList(workspace, rows.slice(0, 2))).querySelectorAll("li").length, 2);
  assert.equal(
    render(clientActivity(workspace, rows.slice(0, 3))).querySelector('[data-details-key="more-activity"]'),
    null,
  );
});

test("activityHtml renders vendor owed/actor/unknown time, client Retry on unavailable, and hides empty visibleRows", (t) => {
  const vendorRows: ActivityRow[] = [
    { when, actor: "Dell", what: "Called lender", kind: "activity", owed: "Send term sheet" },
    { when: null, actor: null, what: "Logged milestone", kind: "event", owed: null },
  ];
  const vendorSetup = setup(t, {
    dataset: "vendors",
    recordId: vendorId,
    activity: { id: vendorId, result: { state: "ready", rows: vendorRows } },
  });
  const readySection = activityHtml(vendorSetup.workspace, vendorId, {
    directoryReloadButton: vendorSetup.reloadButton,
  });
  assert.equal(readySection.hidden, false);
  const items = [...readySection.querySelectorAll("li.activity-row")];
  assert.equal(items.length, 2);
  assert.equal(items[0]?.getAttribute("data-kind"), "activity");
  assert.equal(items[0]?.querySelector(".activity-what b")?.textContent, "· owed: Send term sheet");
  assert.match(items[0]?.querySelector(".activity-when")?.textContent ?? "", /· Dell$/);
  assert.equal(items[1]?.getAttribute("data-kind"), "event");
  assert.equal(items[1]?.querySelector(".activity-when")?.textContent, "an unknown time");

  vendorSetup.workspace.view.activity.result = { state: "ready", rows: vendorRows, visibleRows: [] };
  const hiddenSection = activityHtml(vendorSetup.workspace, vendorId, {
    directoryReloadButton: vendorSetup.reloadButton,
  });
  assert.equal(hiddenSection.hidden, true);

  const loadingSection = activityHtml(vendorSetup.workspace, "other-vendor", {
    directoryReloadButton: vendorSetup.reloadButton,
  });
  assert.equal(loadingSection.querySelector('[data-state="loading"]')?.textContent, "Loading activity…");

  vendorSetup.workspace.view.activity.result = { state: "unavailable" };
  const vendorUnavailable = activityHtml(vendorSetup.workspace, vendorId, {
    directoryReloadButton: vendorSetup.reloadButton,
  });
  assert.equal(vendorUnavailable.querySelector('[data-retry="activity"]'), null);

  const clientSetup = setup(t, {
    dataset: "clients",
    recordId: clientId,
    activity: { id: clientId, result: { state: "unavailable" } },
  });
  const clientUnavailable = activityHtml(clientSetup.workspace, clientId, {
    directoryReloadButton: clientSetup.reloadButton,
  });
  assert.equal(clientUnavailable.querySelector('[data-retry="activity"]')?.textContent, "Retry");
});
