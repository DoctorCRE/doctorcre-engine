import assert from "node:assert/strict";
import test from "node:test";
import type { ClientDirectoryRecord, DirectoryRecord } from "../../shared/directory.ts";
import { validRecordPayload } from "../src/ui/js/workspace-business-model.ts";

const CLIENT_ID = "00000000-0000-4000-8000-000000000001";
const REFERRER_ID = "00000000-0000-4000-8000-000000000042";
const DEAL_ID = "00000000-0000-4000-8000-000000000099";

function fullClientRecord(overrides: Record<string, unknown> = {}): DirectoryRecord<ClientDirectoryRecord> {
  const base: ClientDirectoryRecord = {
    id: CLIENT_ID,
    party_id: CLIENT_ID,
    ref: "C-EXAMPLE-1",
    name: "Example Dental Practice",
    party_kind: "org",
    city: "Example City",
    state: null,
    county: null,
    title: null,
    specialty: "General Dentistry",
    npi: "1234567890",
    phone: "555-010-0001",
    cell: "555-010-0002",
    email: "office@example.test",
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
    referred_by_party_id: REFERRER_ID,
    referred_by_name: "Example Referrer",
    acquisition_detail: "Introduced by partner referral.",
    contact_label: null,
    deal_type: null,
    deal_type_label: null,
    last_deal_at: "2026-09-15T00:00:00Z",
    active_deals: [{ id: DEAL_ID, name: "Example Suite Lease" }],
    specialty_type_label: null,
    possible_duplicate_label: null,
    notes: "Synthetic client record note.",
    record_links: [{ text: "Example Suite Lease", url: `/deals/${DEAL_ID}` }],
    owner_label: "Joe",
    owned_by_viewer: true,
    also_vendor: false,
    is_national_account: false,
    client_tile_group: "dental",
    record_version: null,
    created_at: "2025-01-15T12:00:00Z",
    updated_at: "2026-10-01T12:00:00Z",
  };
  return {
    viewer: "joe",
    dataset: "clients",
    record: { ...base, ...overrides },
    partial: null,
    not_in_this_read: ["assignments", "negotiations", "deals", "email", "documents", "history"],
    recorded_field_note: "Reflects client deals and recorded status.",
    source: {
      source: "client",
      source_ref: "client+party+deal+deal_party+deal_phase_change+client_type",
      observed_at: "2026-10-01T12:00:00.000Z",
      valid_until: "2026-10-01T12:01:00.000Z",
      freshness: "fresh",
      correlation_id: "00000000-0000-4000-8000-000000000100",
      safe_explanation: "Live database read; valid 60s.",
    },
  };
}

test("client record payload accepts full engine read shape with UUID referred_by_party_id", () => {
  assert.equal(validRecordPayload(fullClientRecord(), "clients", CLIENT_ID), true);
});

test("client record payload accepts null or omitted referred_by_party_id", () => {
  assert.equal(
    validRecordPayload(fullClientRecord({ referred_by_party_id: null, referred_by_name: null }), "clients", CLIENT_ID),
    true,
  );
  const withoutReferrerId = fullClientRecord();
  delete withoutReferrerId.record.referred_by_party_id;
  assert.equal(validRecordPayload(withoutReferrerId, "clients", CLIENT_ID), true);
});

test("client record payload rejects malformed referred_by_party_id", () => {
  for (const invalidId of ["", "not-a-uuid", "C-EXAMPLE-2", 42, true, {}, []]) {
    assert.equal(
      validRecordPayload(fullClientRecord({ referred_by_party_id: invalidId }), "clients", CLIENT_ID),
      false,
      `expected rejection for referred_by_party_id=${JSON.stringify(invalidId)}`,
    );
  }
});

test("client record payload rejects non-string referred_by_name", () => {
  for (const invalidName of [42, true, {}, []]) {
    const payload = fullClientRecord({ referred_by_name: invalidName });
    delete payload.record.referred_by_party_id;
    assert.equal(
      validRecordPayload(payload, "clients", CLIENT_ID),
      false,
      `expected rejection for referred_by_name=${JSON.stringify(invalidName)}`,
    );
  }
});
