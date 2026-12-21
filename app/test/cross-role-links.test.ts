import assert from "node:assert/strict";
import test from "node:test";
import { crossRoleLink, recordRequestUrl, validRecordPayload } from "../src/ui/js/workspace-business-model.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";

const id = "00000000-0000-4000-8000-000000000001";
const canonicalId = "00000000-0000-4000-8000-000000000099";

test("recordRequestUrl appends cross_roles=true only when opted in", () => {
  const clientDefault = new URL(recordRequestUrl("clients", id), "https://example.test");
  assert.equal(clientDefault.searchParams.get("contract"), "vendor-directory.v2");
  assert.equal(clientDefault.searchParams.get("cross_roles"), null);

  const clientOptIn = new URL(recordRequestUrl("clients", id, { crossRoles: true }), "https://example.test");
  assert.equal(clientOptIn.searchParams.get("contract"), "vendor-directory.v2");
  assert.equal(clientOptIn.searchParams.get("cross_roles"), "true");

  const vendorOptIn = new URL(
    recordRequestUrl("vendors", id, { clientNeeds: true, crossRoles: true }),
    "https://example.test",
  );
  assert.equal(vendorOptIn.searchParams.get("contract"), "vendor-directory.v3");
  assert.equal(vendorOptIn.searchParams.get("cross_roles"), "true");
});

test("validRecordPayload accepts optional cross-role booleans and rejects wrong types or datasets", () => {
  const clientPayload = directoryFixture(`https://example.test/api/v1/business/clients/${id}`);
  assert.ok(clientPayload.record && typeof clientPayload.record === "object");
  const clientRecord = clientPayload.record;
  const withClientField = (patch: Record<string, unknown>) => ({
    ...clientPayload,
    record: { ...clientRecord, ...patch },
  });
  assert.equal(validRecordPayload(clientPayload, "clients"), true);
  assert.equal(validRecordPayload(withClientField({ also_vendor: true }), "clients"), true);
  assert.equal(validRecordPayload(withClientField({ also_vendor: false }), "clients"), true);
  for (const bad of ["true", 1, null, {}]) {
    assert.equal(validRecordPayload(withClientField({ also_vendor: bad }), "clients"), false);
  }
  assert.equal(validRecordPayload(withClientField({ also_client: true }), "clients"), false);

  const vendorPayload = directoryFixture(`https://example.test/api/v1/business/vendors/${id}`);
  assert.ok(vendorPayload.record && typeof vendorPayload.record === "object");
  const vendorRecord = vendorPayload.record;
  const withVendorField = (patch: Record<string, unknown>) => ({
    ...vendorPayload,
    record: { ...vendorRecord, ...patch },
  });
  assert.equal(validRecordPayload(vendorPayload, "vendors"), true);
  assert.equal(validRecordPayload(withVendorField({ also_client: true }), "vendors"), true);
  assert.equal(validRecordPayload(withVendorField({ also_client: false }), "vendors"), true);
  for (const bad of ["true", 1, null, {}]) {
    assert.equal(validRecordPayload(withVendorField({ also_client: bad }), "vendors"), false);
  }
  assert.equal(validRecordPayload(withVendorField({ also_vendor: true }), "vendors"), false);
});

test("crossRoleLink targets the canonical party_id in the other directory only when true", () => {
  assert.deepEqual(crossRoleLink("clients", { id, party_id: canonicalId, also_vendor: true }), {
    label: "Also a vendor · open",
    href: `/vendors?record=${canonicalId}`,
  });
  assert.deepEqual(crossRoleLink("clients", { id, also_vendor: true }), {
    label: "Also a vendor · open",
    href: `/vendors?record=${id}`,
  });
  assert.equal(crossRoleLink("clients", { id, also_vendor: false }), null);
  assert.equal(crossRoleLink("clients", { id }), null);

  assert.deepEqual(crossRoleLink("vendors", { id, party_id: canonicalId, also_client: true }), {
    label: "Also a client · open",
    href: `/clients?record=${canonicalId}`,
  });
  assert.deepEqual(crossRoleLink("vendors", { id, also_client: true }), {
    label: "Also a client · open",
    href: `/clients?record=${id}`,
  });
  assert.equal(crossRoleLink("vendors", { id, also_client: false }), null);
  assert.equal(crossRoleLink("vendors", { id }), null);
});
