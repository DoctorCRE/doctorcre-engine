import assert from "node:assert/strict";
import test from "node:test";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";

type VendorPerson = {
  company: { id: string; name: string };
  contact: { id: string; name: string; email: string | null; phone: string | null; cell: string | null };
  office: {
    street_address: string;
    city: string;
    state: string;
    finding_id: string;
    source: string;
    observed_at: string;
    expires_on: string | null;
  } | null;
  research: { status: string; finding_id: string | null; observed_at: string | null; expires_on: string | null };
};
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type BusinessModel = {
  defaultQuery: (dataset: string) => unknown;
  listRequestUrl: (query: unknown) => string;
  recordRequestUrl: (dataset: string, id: string, options?: { people?: boolean; clientNeeds?: boolean }) => string;
  validRecordPayload: (payload: unknown, dataset: string, id: string, options?: { people?: boolean }) => boolean;
};
function isBusinessModel(value: unknown): value is BusinessModel {
  return (
    typeof value === "object" &&
    value !== null &&
    "defaultQuery" in value &&
    typeof value.defaultQuery === "function" &&
    "listRequestUrl" in value &&
    typeof value.listRequestUrl === "function" &&
    "recordRequestUrl" in value &&
    typeof value.recordRequestUrl === "function" &&
    "validRecordPayload" in value &&
    typeof value.validRecordPayload === "function"
  );
}
const businessModel: unknown = await import(import.meta.resolve("../src/ui/js/workspace-business-model.ts"));
if (!isBusinessModel(businessModel))
  throw new Error("Missing expected exports from ../src/ui/js/workspace-business-model.ts");
const { defaultQuery, listRequestUrl, recordRequestUrl, validRecordPayload } = businessModel;

const id = "00000000-0000-4000-8000-000000000001";
const person: VendorPerson = {
  company: { id, name: "Demo Partner Company" },
  contact: {
    id: "00000000-0000-4000-8000-000000000101",
    name: "Demo Contact Alpha",
    email: null,
    phone: null,
    cell: null,
  },
  office: null,
  research: { status: "not_researched", finding_id: null, observed_at: null, expires_on: null },
};
const detail = () => {
  const payload = directoryFixture(`https://example.test/api/v1/business/vendors/${id}`);
  if (typeof payload.record !== "object" || payload.record === null) throw new Error("Expected vendor record");
  const record: { people?: VendorPerson[] } = Object.assign(payload.record, { people: [structuredClone(person)] });
  return { ...payload, record };
};

test("People reads explicitly negotiate v2 while callers without people retain v1", () => {
  assert.equal(
    new URL(recordRequestUrl("vendors", id, { people: true }), "https://example.test").searchParams.get("contract"),
    "vendor-directory.v2",
  );
  assert.equal(
    new URL(recordRequestUrl("vendors", id), "https://example.test").searchParams.get("contract"),
    "vendor-directory.v1",
  );
  assert.equal(
    new URL(recordRequestUrl("clients", id, { people: true }), "https://example.test").searchParams.get("contract"),
    "vendor-directory.v2",
  );
  assert.equal(
    new URL(listRequestUrl(defaultQuery("vendors")), "https://example.test").searchParams.get("contract"),
    "vendor-directory.v1",
  );
});

test("the vendor drawer negotiates a contract that includes approved client needs", () => {
  const url = recordRequestUrl("vendors", id, { clientNeeds: true });
  assert.equal(new URL(url, "https://example.test").searchParams.get("contract"), "vendor-directory.v3");
});

test("Negotiated people retain named contacts with unknown channels and office without changing v1 validation", () => {
  const payload = detail();
  assert.equal(validRecordPayload(payload, "vendors", id, { people: true }), true);
  assert.equal(validRecordPayload(payload, "vendors", id), false);
  assert.equal(
    validRecordPayload({ ...payload, record: { ...payload.record, people: [] } }, "vendors", id, { people: true }),
    true,
  );
  delete payload.record.people;
  assert.equal(validRecordPayload(payload, "vendors", id, { people: true }), false);
  assert.equal(validRecordPayload(payload, "vendors", id), true);
});

test("Malformed identities, office evidence and research never reach the contact view", () => {
  const office = {
    street_address: "1 Demo Plaza",
    city: "Demo City",
    state: "FL",
    finding_id: id,
    source: "Synthetic source",
    observed_at: "2026-10-01T12:00:00Z",
    expires_on: null,
  };
  const payload = detail();
  required(required(payload.record.people)[0]).office = office;
  required(required(payload.record.people)[0]).research = {
    status: "office_verified",
    finding_id: id,
    observed_at: office.observed_at,
    expires_on: null,
  };
  assert.equal(validRecordPayload(payload, "vendors", id, { people: true }), true);
  for (const patch of [
    { contact: { ...person.contact, id: "not-an-id" } },
    { contact: { ...person.contact, name: "" } },
    { company: { id, name: 12 } },
    { office: { ...office, source: "" } },
    { office: { ...office, street_address: null } },
    { office: { ...office, extra: true } },
    { research: { ...person.research, status: "enriching" } },
    { research: person.research },
    { office: null },
  ]) {
    const candidate = structuredClone(payload);
    Object.assign(required(required(candidate.record.people)[0]), patch);
    assert.equal(validRecordPayload(candidate, "vendors", id, { people: true }), false, JSON.stringify(patch));
  }
});

test("A recorded company with a blank name does not hide its named contact", () => {
  const payload = detail();
  required(required(payload.record.people)[0]).company.name = "";
  assert.equal(validRecordPayload(payload, "vendors", id, { people: true }), true);
});
