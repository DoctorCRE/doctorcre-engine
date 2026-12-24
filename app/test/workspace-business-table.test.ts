import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import { defaultQuery } from "../src/ui/js/workspace-business-model.ts";
import {
  groupHtml,
  headHtml,
  inVendorMarket,
  renderTableFilters,
  renderVendorTerritories,
  rowHtml,
  showsVendorTerritories,
} from "../src/ui/js/workspace-business-table.ts";
import { icon } from "../src/ui/primitives/index.ts";
import { required } from "./test-values.ts";

function setup(dataset: "clients" | "vendors") {
  const { document } = new JSDOM("").window;
  const { el, fragment } = dom(document);
  const territories = el("div", null);
  const territoryPicker = el("button", null);
  const territoryList = el("div", null);
  const tableFilters = el("div", null);
  territories.append(territoryPicker, territoryList);
  document.body.append(territories, tableFilters);
  return {
    document,
    el,
    fragment,
    icon: (name: Parameters<typeof icon>[0]) => icon(name, 16, document),
    dom: { territories, territoryPicker, territoryList, tableFilters },
    view: { dataset, signedOut: false, accounts: { list: [] } },
  };
}

const contents = (node: ParentNode, selector: string) =>
  [...node.querySelectorAll(selector)].map((item) => item.textContent);
const client = { id: "client-1", name: "Example Clinic", vertical: "Dental", owner_label: "Dell Example" };
const count = (total: number) => ({ total, open_deal: 0, past_client: 0, no_deal_yet: total });

test("client rows show check-in dates, owner, and separate deal and quick-action controls", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-04T16:00:00Z") });
  const context = setup("clients");
  const query = defaultQuery("clients");
  const row = rowHtml(
    context,
    query,
    "clients",
    {
      ...client,
      last_touch: "2026-10-01",
      next_date: "2026-10-06",
      next_date_label: "Check in",
      active_deals: [
        { id: "deal / 1", name: "Example lease", other_owner: "joe" },
        { id: "deal / 2", name: "Example purchase", other_owner: null },
      ],
    },
    client.id,
  );

  const link = required(row.querySelector(".record-row"));
  assert.equal(link.getAttribute("aria-current"), "true");
  assert.match(link.getAttribute("href") ?? "", /[?&]record=client-1$/);
  assert.deepEqual(contents(link, ".row-owner, .contact-note, .client-next-date"), [
    "Client owner: Dell",
    "Last touch Oct 1, 2026 · 3 days",
    "Next date Oct 6, 2026 · Check in",
  ]);
  assert.equal(link.querySelector("a"), null);
  const deal = required(row.querySelector(":scope > .client-deals > a"));
  assert.equal(deal.getAttribute("href"), "/deals?deal=deal%20%2F%201");
  assert.deepEqual(contents(row, ":scope > .client-deals > a"), ["Example lease · Deal owner Joe", "Example purchase"]);
  assert.equal(row.querySelector(":scope > button[data-quick-menu]")?.getAttribute("aria-label"), "Quick actions");

  const unselected = rowHtml(context, query, "clients", client, null);
  assert.equal(unselected.querySelector(".record-row")?.hasAttribute("aria-current"), false);
  assert.deepEqual(contents(unselected, ".contact-note"), ["Last touch Not recorded"]);
});

test("vendor rows show the relationship mark, target, resolved category, and quiet contact days", () => {
  const context = setup("vendors");
  const query = defaultQuery("vendors");
  const vendor = {
    id: "vendor-1",
    name: "Example Lending (V-SUP-001)",
    relationship_level: 2,
    is_target: true,
    recorded_category: "lending",
    quiet: true,
    quiet_days: 1,
  };
  const row = rowHtml(
    context,
    query,
    "vendors",
    { ...vendor, recorded_category_label: "Lender", relationship: { last_contacted_at: "2026-10-04" } },
    null,
  );
  assert.equal(row.querySelector('[data-relationship="established"] .rel-shape')?.getAttribute("aria-hidden"), "true");
  assert.deepEqual(contents(row, ".row-name, .want-tag, .fact-value, .contact-note.quiet"), [
    "Example Lending",
    "Want to meet",
    "Lender",
    "Last contacted Oct 4, 2026 · 1 day",
    "Established",
  ]);
  const unresolved = rowHtml(context, query, "vendors", vendor, null);
  assert.deepEqual(contents(unresolved, '[data-fact="Type"] .fact-value, .contact-note.quiet'), [
    "",
    "Last contacted No contact yet",
  ]);
});

test("column headings offer supported sorts and practice tiles use plain headings", () => {
  const clients = setup("clients");
  const query = { ...defaultQuery("clients"), sort: "next_date" };
  const heading = headHtml(clients, query, "clients");
  assert.deepEqual(contents(heading, "button"), ["Name", "Type", "Owner", "Last contact", "Next date"]);
  assert.deepEqual(contents(heading, 'button[aria-pressed="true"]'), ["Next date"]);
  assert.equal(heading.querySelector('[data-column-sort="name"]')?.getAttribute("aria-pressed"), "false");
  assert.deepEqual(contents(heading, "span"), ["Open deals"]);

  const practice = headHtml(clients, { ...query, tile: "dental" }, "clients");
  assert.deepEqual(contents(practice, "button"), []);
  assert.deepEqual(contents(practice, "span"), ["Name", "Type", "Owner", "Last contact", "Next date", "Open deals"]);

  const vendors = setup("vendors");
  const vendorQuery = { ...defaultQuery("vendors"), sort: "relationship" };
  const vendorHeading = headHtml(vendors, vendorQuery, "vendors");
  assert.deepEqual(contents(vendorHeading, "button"), ["Name", "Relationship"]);
  assert.deepEqual(contents(vendorHeading, 'button[aria-pressed="true"]'), ["Relationship"]);
});

test("group headings show the label and number of rows", () => {
  const heading = groupHtml(setup("clients"), { label: "Dental", rows: [client, client] });
  assert.equal(heading.className, "group-heading");
  assert.deepEqual(contents(heading, "h2, .v2-count"), ["Dental 2", "2"]);
});

test("a group heading says how many of its whole count are listed until every row is read", () => {
  const context = setup("clients");
  const count = (total: number | undefined) =>
    contents(groupHtml(context, { label: "Dental", rows: [client, client], total }), ".v2-count");
  assert.deepEqual(count(9), ["2 of 9"]);
  assert.deepEqual(count(2), ["2"]);
  assert.deepEqual(count(1), ["2"], "a stale count never undercounts the rows on screen");
  assert.deepEqual(count(undefined), ["2"]);
});

test("territories require the vendor flag and team scope", () => {
  const context = setup("vendors");
  const query = defaultQuery("vendors");
  assert.equal(showsVendorTerritories(context, query), false);
  context.document.documentElement.setAttribute("data-vendor-territory-tiles", "");
  assert.equal(showsVendorTerritories(context, query), true);
  assert.equal(showsVendorTerritories(context, { ...query, scope: "mine" }), false);
  assert.equal(showsVendorTerritories(context, defaultQuery("clients")), false);
});

test("market matching distinguishes elsewhere, no territory, and named markets", () => {
  const rows = [{}, { territory: {}, markets: [] }, { territory: {}, markets: [{ id: "mobile" }] }];
  const matching = (market?: string) => rows.filter((row) => inVendorMarket(row, market));
  assert.deepEqual(matching(), rows);
  assert.deepEqual(matching("elsewhere"), [rows[1]]);
  assert.deepEqual(matching("no_territory"), [rows[0]]);
  assert.deepEqual(matching("mobile"), [rows[2]]);
  assert.deepEqual(matching("destin"), []);
});

test("territories show ordered market counts and restore focus when counts change", () => {
  const context = setup("vendors");
  const { document, dom } = context;
  const query = { ...defaultQuery("vendors"), all: "true", market: "elsewhere" };
  const all = {
    count: 9,
    markets: [
      { id: "destin", name: "Destin", count: 3 },
      { id: "mobile", name: "Mobile", count: 2 },
    ],
    elsewhere: 3,
    no_territory: 1,
  };
  const readSummary = () => ({ all, no_category: { count: 0 }, categories: [] });
  renderVendorTerritories(context, query, readSummary);
  assert.equal(dom.territories.hidden, true);

  document.documentElement.setAttribute("data-vendor-territory-tiles", "");
  renderVendorTerritories(context, query, readSummary);
  assert.equal(dom.territories.hidden, false);
  assert.equal(dom.territoryPicker.textContent, "TerritoriesElsewhere 3");
  assert.deepEqual(contents(dom.territoryList, "button"), [
    "All territories9",
    "Mobile2",
    "Destin3",
    "Elsewhere3",
    "No territory1",
  ]);
  assert.deepEqual(contents(dom.territoryList, 'button[aria-pressed="true"]'), ["Elsewhere3"]);

  const mobile = required(dom.territoryList.querySelector<HTMLButtonElement>('[data-market-filter="mobile"]'));
  mobile.focus();
  renderVendorTerritories(context, query, readSummary);
  assert.equal(document.activeElement, mobile);
  all.count = 10;
  renderVendorTerritories(context, query, readSummary);
  assert.equal(mobile.isConnected, false);
  assert.equal(document.activeElement?.getAttribute("data-market-filter"), "mobile");

  document.body.dataset.directoryView = "meetings";
  renderVendorTerritories(context, query, readSummary);
  assert.equal(dom.territories.hidden, true);
});

test("the vendor Filter menu counts quiet vendors in the selected market when the list is whole", () => {
  const context = setup("vendors");
  const query = { ...defaultQuery("vendors"), market: "mobile", quiet: "true" };
  const payload = {
    page_count: 1,
    total: 4,
    rows: [
      { quiet: true, markets: [{ id: "mobile" }] },
      { quiet: true, markets: [{ id: "mobile" }] },
      { quiet: true, markets: [{ id: "destin" }] },
      { quiet: false, markets: [{ id: "mobile" }] },
    ],
  };
  const { tableFilters } = context.dom;
  renderTableFilters(context, query, payload, () => null);
  assert.deepEqual(contents(tableFilters, "h3, button"), ["Contact", "Quiet2"]);
  assert.deepEqual(contents(tableFilters, 'button[aria-pressed="true"]'), ["Quiet2"]);

  renderTableFilters(context, { ...query, quiet: "" }, { ...payload, page_count: 2 }, () => null);
  assert.deepEqual(contents(tableFilters, 'button[aria-pressed="false"]'), ["Quiet"]);
  assert.deepEqual(contents(tableFilters, ".v2-count"), []);
});

test("the client Filter menu shows counts, active choices, and keeps focus after a repaint", () => {
  const context = setup("clients");
  const accounts = [{ id: "account-1", name: "Example Practices", counts: count(1) }];
  const query = {
    ...defaultQuery("clients"),
    status: "no_deal_yet",
    practice_type: "dental",
    not_set: "true",
    national_account: accounts[0]?.id,
  };
  const readCounts = () => ({
    all: count(6),
    practice_types: [{ ...count(2), practice_type: "Dental" }],
    not_set: count(0),
    national_accounts: count(1),
  });
  const { tableFilters } = context.dom;
  const activeContext = { ...context, view: { ...context.view, accounts: { list: accounts } } };
  renderTableFilters(activeContext, query, null, readCounts);
  assert.deepEqual(contents(tableFilters, "h3"), ["Stage", "Practice type", "National accounts"]);
  assert.deepEqual(contents(tableFilters, 'button[aria-pressed="true"]'), [
    "No deal yet6",
    "Dental2",
    "Not set0",
    "Example Practices1",
  ]);
  assert.deepEqual(contents(tableFilters, 'button[aria-pressed="false"]'), ["All locations1"]);

  const stage = required(tableFilters.querySelector<HTMLButtonElement>("[data-status-filter]"));
  stage.focus();
  renderTableFilters(activeContext, { ...query, status: "" }, null, readCounts);
  assert.equal(stage.isConnected, false);
  assert.equal(context.document.activeElement?.getAttribute("data-status-filter"), "no_deal_yet");
  assert.equal(context.document.activeElement?.getAttribute("aria-pressed"), "false");
});
