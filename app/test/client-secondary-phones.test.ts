import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import type { ClientDirectoryRecord, DirectoryRecord } from "../../shared/directory.ts";
import { type Child, dom } from "../src/ui/dom.ts";
import { type DirectoryDetailRecord, recordSectionCards } from "../src/ui/js/workspace-business-detail.ts";
import { recordRequestUrl, validRecordPayload } from "../src/ui/js/workspace-business-model.ts";

const CLIENT_ID = "00000000-0000-4000-8000-000000000011";

function setupWorkspace() {
  const { window } = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://example.test/clients" });
  const { document } = window;
  const { el, fragment } = dom(document);
  return {
    el,
    fragment,
    render(children: Child) {
      const host = document.createElement("div");
      host.append(fragment(children));
      return host;
    },
    close() {
      window.close();
    },
  };
}

function clientPayload(overrides: Partial<ClientDirectoryRecord> = {}): DirectoryRecord<ClientDirectoryRecord> {
  const record: ClientDirectoryRecord = {
    id: CLIENT_ID,
    party_id: CLIENT_ID,
    ref: "C-EXAMPLE-11",
    name: "Example Multi-Phone Clinic",
    party_kind: "org",
    city: "Example City",
    state: null,
    county: null,
    title: null,
    specialty: "General Dentistry",
    npi: null,
    phone: "+12025550151 x201",
    cell: "+12025550153",
    phones: [
      { number: "+12025550151 x201", label: "work", is_primary: true },
      { number: "+12025550152", label: "work", is_primary: false },
      { number: "+12025550153", label: "mobile", is_primary: false },
      { number: "+12025550154", label: "home", is_primary: false },
    ],
    email: "frontdesk@example.test",
    contact_state: null,
    contact_state_reason: null,
    contact_state_until: null,
    contact_state_cadence: null,
    recorded_status: "active_deal",
    recorded_status_label: "Active deal",
    recorded_status_active_pipeline: true,
    recorded_status_note: null,
    recorded_etl_status: null,
    recorded_client_type: "practice",
    recorded_client_type_label: "Practice",
    vertical: "Dental",
    subtype: null,
    practice_type: "dental",
    practice_stage: "startup",
    acquisition_source: "referral",
    referred_by_party_id: null,
    referred_by_name: null,
    acquisition_detail: null,
    contact_label: null,
    deal_type: null,
    deal_type_label: null,
    last_deal_at: null,
    active_deals: [],
    specialty_type_label: null,
    possible_duplicate_label: null,
    notes: null,
    record_links: [],
    owner_label: "Joe",
    owned_by_viewer: true,
    also_vendor: false,
    is_national_account: false,
    client_tile_group: "dental",
    record_version: null,
    created_at: "2026-01-15T12:00:00Z",
    updated_at: "2026-10-01T12:00:00Z",
    ...overrides,
  };
  return {
    viewer: "joe",
    dataset: "clients",
    record,
    partial: null,
    not_in_this_read: ["assignments", "negotiations", "deals", "email", "documents", "history"],
    recorded_field_note: "Reflects client deals and recorded status.",
    source: {
      source: "client",
      source_ref: "client+party+deal+deal_party+deal_phase_change+client_type",
      observed_at: "2026-10-01T12:00:00.000Z",
      valid_until: "2026-10-01T12:01:00.000Z",
      freshness: "fresh",
      correlation_id: "00000000-0000-4000-8000-000000000101",
      safe_explanation: "Live database read; valid 60s.",
    },
  };
}

test("client detail negotiates vendor-directory.v3 for phones while callers without phones retain v2", () => {
  const defaultUrl = new URL(recordRequestUrl("clients", CLIENT_ID, { crossRoles: true }), "https://example.test");
  assert.equal(defaultUrl.searchParams.get("contract"), "vendor-directory.v2");
  assert.equal(defaultUrl.searchParams.get("cross_roles"), "true");

  const phonesUrl = new URL(
    recordRequestUrl("clients", CLIENT_ID, { phones: true, crossRoles: true }),
    "https://example.test",
  );
  assert.equal(phonesUrl.searchParams.get("contract"), "vendor-directory.v3");
  assert.equal(phonesUrl.searchParams.get("cross_roles"), "true");
});

test("client record payload validates with phones present, empty, or omitted and rejects malformed phones", () => {
  assert.equal(validRecordPayload(clientPayload(), "clients", CLIENT_ID), true);
  assert.equal(validRecordPayload(clientPayload({ phones: [] }), "clients", CLIENT_ID), true);

  const withoutPhones = clientPayload();
  delete withoutPhones.record.phones;
  assert.equal(validRecordPayload(withoutPhones, "clients", CLIENT_ID), true);

  for (const badPhones of [
    null,
    "+12025550151",
    [{ number: "", label: "work", is_primary: true }],
    [{ number: "+12025550151", label: "work" }],
    [{ number: "+12025550151", label: "work", is_primary: "yes" }],
    [{ number: "+12025550151", label: "work", is_primary: true, extra: 1 }],
  ]) {
    assert.equal(
      validRecordPayload(
        { ...withoutPhones, record: { ...withoutPhones.record, phones: badPhones } },
        "clients",
        CLIENT_ID,
      ),
      false,
    );
  }
});

test("Client contact section falls back to phone and cell when phones is omitted", (t) => {
  const workspace = setupWorkspace();
  t.after(() => workspace.close());
  const record: DirectoryDetailRecord = {
    id: CLIENT_ID,
    name: "Example Preceding-Engine Client",
    phone: "+12025550151 x201",
    cell: "+12025550153",
    email: "frontdesk@example.test",
  };
  const host = workspace.render(recordSectionCards(workspace, "clients", record, false));
  assert.deepEqual(
    [...host.querySelectorAll("dt")].map((node) => node.textContent),
    ["Phone", "Mobile", "Email"],
  );
  assert.deepEqual(
    [...host.querySelectorAll<HTMLAnchorElement>("a.contact-call")].map((link) => ({
      href: link.getAttribute("href"),
      text: link.textContent,
    })),
    [
      { href: "tel:+12025550151;ext=201", text: "(202) 555-0151 x201" },
      { href: "tel:+12025550153", text: "(202) 555-0153" },
    ],
  );
});

test("Client contact section renders both work numbers and alternate labels without duplicating primary numbers", (t) => {
  const workspace = setupWorkspace();
  t.after(() => workspace.close());
  const record: DirectoryDetailRecord = {
    id: CLIENT_ID,
    name: "Example Multi-Phone Clinic",
    phone: "+12025550151 x201",
    cell: "+12025550153",
    phones: [
      { number: "+12025550151 x201", label: "work", is_primary: true },
      { number: "+12025550152", label: "work", is_primary: false },
      { number: "+12025550153", label: "mobile", is_primary: false },
      { number: "+12025550154", label: "home", is_primary: false },
    ],
    email: "frontdesk@example.test",
  };
  const host = workspace.render(recordSectionCards(workspace, "clients", record, false));
  const labels = [...host.querySelectorAll("dt")].map((node) => node.textContent);
  assert.deepEqual(labels, ["Phone", "Mobile", "Work (alt)", "Home", "Email"]);
  const callLinks = [...host.querySelectorAll<HTMLAnchorElement>("a.contact-call")].map((link) => ({
    href: link.getAttribute("href"),
    text: link.textContent,
  }));
  assert.deepEqual(callLinks, [
    { href: "tel:+12025550151;ext=201", text: "(202) 555-0151 x201" },
    { href: "tel:+12025550153", text: "(202) 555-0153" },
    { href: "tel:+12025550152", text: "(202) 555-0152" },
    { href: "tel:+12025550154", text: "(202) 555-0154" },
  ]);
});

test("Client contact section renders a home-only phone even when phone and cell are null", (t) => {
  const workspace = setupWorkspace();
  t.after(() => workspace.close());
  const record: DirectoryDetailRecord = {
    id: CLIENT_ID,
    name: "Example Home-Only Client",
    phone: null,
    cell: null,
    phones: [{ number: "+12025550154", label: "home", is_primary: true }],
  };
  const host = workspace.render(recordSectionCards(workspace, "clients", record, false));
  assert.equal(host.querySelector("h3")?.textContent, "Contact");
  assert.deepEqual(
    [...host.querySelectorAll("dt")].map((node) => node.textContent),
    ["Home"],
  );
  assert.equal(host.querySelector("a.contact-call")?.getAttribute("href"), "tel:+12025550154");
  assert.equal(host.querySelector("a.contact-call")?.textContent, "(202) 555-0154");
});
