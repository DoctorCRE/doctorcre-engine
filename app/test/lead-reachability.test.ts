import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { marketCounts, visibleLeads } from "../js/leads-model.js";
import { parseReachability, reachabilityText } from "../src/ui/lead-reachability.ts";

const recording = JSON.parse(
  readFileSync(new URL("./fixtures/lead-reachability/producer.json", import.meta.url), "utf8"),
);
test("an invalid leap-second time is refused", () => {
  const value = structuredClone(recording.cases.reachable.reachability);
  value.evaluated_at = "2026-11-11T12:00:60Z";
  assert.throws(() => parseReachability(value), { code: "invalid_projection" });
});

test("producer recordings retain the reachability label", () => {
  for (const row of Object.values(recording.cases)) {
    assert.ok(row && typeof row === "object" && "reachability" in row);
    const value = row.reachability;
    const label = parseReachability(value);
    assert.ok(label);
    assert.partialDeepStrictEqual(value, label);
  }
  assert.equal(parseReachability(undefined), null);
  assert.throws(() => parseReachability({ classification: "reachable" }), { code: "invalid_projection" });
});

test("view and composed filters keep exact map and unlocated membership", () => {
  const leads = Object.entries(recording.cases).map(([id, row]) => {
    assert.ok(row && typeof row === "object" && "reachability" in row);
    return {
      ...row,
      id,
      reachability: parseReachability(row.reachability),
      market: { id: "example-market", name: "Austin" },
      owner: "joe",
      specialty: "Dental",
    };
  });
  const reachable = leads.filter((row) => row.reachability?.classification === "reachable");
  assert.deepEqual(
    visibleLeads(leads, { reachability: "reachable" }).map((row) => row.id),
    reachable.map((row) => row.id),
  );
  for (const reachability of ["", "reachable", "research"]) {
    const filters = { reachability, market: "Austin", owner: "joe", specialty: "Dental", stage: "new" };
    const displayed = visibleLeads(leads, filters)
      .map((row) => row.id)
      .sort();
    const members = marketCounts(leads, filters, (row) => (row.id === "reachable" ? { id: "exact" } : null))
      .flatMap((group) => [...group.unlocatedIds, ...group.locations.flatMap((location) => location.leadIds)])
      .sort();
    assert.deepEqual(members, displayed);
  }
  const unknown = { ...leads[0], id: "legacy", reachability: undefined };
  assert.equal(visibleLeads([unknown], { reachability: "research" }).length, 1);
  assert.match(reachabilityText(undefined), /Unknown/);
});

test("reachability refuses malformed wire fields and conflicting reachable evidence", () => {
  const reachable = recording.cases.reachable.reachability;
  const research = recording.cases.unknown.reachability;
  const { schema_version: _version, ...withoutVersion } = reachable;
  for (const value of [
    withoutVersion,
    { ...reachable, schema_version: "lead-reachability.v1" },
    { ...reachable, source_revision: "invalid" },
    { ...reachable, future_field: true },
    { ...reachable, contact_eligible: false },
    { ...reachable, evidence_state: "conflicting" },
    { ...reachable, successful_contact: null },
    { ...reachable, usable_route: null },
    { ...reachable, missing_reasons: research.missing_reasons },
    { ...research, missing_reasons: ["future_reason"] },
    { ...research, missing_reasons: [...research.missing_reasons, research.missing_reasons[0]] },
    { ...research, evidence: Array.from({ length: 501 }, () => reachable.evidence[0]) },
    { ...reachable, evidence: [{ ...reachable.evidence[0], expires_on: "2026-02-30" }] },
    { ...reachable, source_inputs: { ...reachable.source_inputs, created_at: "2026-02-30T00:00:00Z" } },
    { ...reachable, successful_contact: { ...reachable.successful_contact, source: "" } },
  ]) {
    assert.throws(() => parseReachability(value), { code: "invalid_projection" });
  }
});

for (const [name, mutate] of Object.entries({
  route: (value: Record<string, unknown>) => {
    assert.ok(value.usable_route && typeof value.usable_route === "object");
    Reflect.set(value.usable_route, "kind", "telepathy");
  },
  contact: (value: Record<string, unknown>) => {
    value.successful_contact = {};
  },
  evidence: (value: Record<string, unknown>) => {
    value.evidence = [{}];
  },
  inputs: (value: Record<string, unknown>) => {
    delete value.source_inputs;
  },
}))
  test(`malformed reachable ${name} never produces verified Reachable copy`, () => {
    const value = structuredClone(recording.cases.reachable.reachability);
    mutate(value);
    assert.throws(() => reachabilityText(value), { code: "invalid_projection" });
  });
