import assert from "node:assert/strict";
import test from "node:test";
import type { LeadTargetSuggestion } from "../../shared/leads.ts";
import { callOpenerQuestion, projectCallList } from "../src/ui/js/leads-call-list.ts";
import { lead } from "./leads-workspace-fixture.ts";

function suggestion(row: ReturnType<typeof lead>, reason_summary = "Next step due 2026-12-10"): LeadTargetSuggestion {
  return {
    lead_id: row.id,
    party_id: row.party_id,
    name: row.doctor_name,
    practice_name: null,
    specialty: row.specialty,
    city: row.city,
    market: null,
    stage: row.stage,
    stage_label: "New",
    owner: row.owner,
    reason_kind: "overdue_next_step",
    reason_summary,
    radar_signal: null,
  };
}

test("the Call list filters live lead fields before taking ten in Engine rank order", () => {
  const unclaimed = Array.from({ length: 12 }, (_, n) => lead(n + 1));
  const joe = lead(20, { practice_name: "Example Dental", owner: "joe" });
  const dell = lead(21, { owner: "dell", specialty: "Medical", city: "Mobile", state: "AL", stage: "engaged" });
  const held = lead(22, { do_not_contact: true });
  const ranked = [
    suggestion(held),
    suggestion(lead(99)),
    ...unclaimed.map((row) => suggestion(row)),
    suggestion(joe),
    suggestion(dell),
  ];
  const leads = new Map([...unclaimed, joe, dell, held].reverse().map((row) => [row.id, row]));
  const ids = (filters = {}, needsAttention?: (row: ReturnType<typeof lead>) => boolean) =>
    projectCallList(ranked, leads, filters, needsAttention).map(({ lead: row }) => row.id);

  assert.deepEqual(
    ids(),
    unclaimed.slice(0, 10).map(({ id }) => id),
  );
  assert.deepEqual(ids({ owner: "joe", search: " example dental " }), [joe.id]);
  assert.deepEqual(ids({ market: "Mobile, AL", specialty: "Medical", stage: "engaged" }), [dell.id]);
  assert.deepEqual(ids({ owner: "dell", specialty: "Dental" }), []);
  assert.deepEqual(ids({ stage: "do_not_contact" }), []);
  assert.deepEqual(
    ids({ owner: "unclaimed" }, (row) => row.id === unclaimed[11]?.id),
    [unclaimed[11]?.id],
  );
  assert.deepEqual(projectCallList(undefined, leads, {}), []);
});

test("the Doc question keeps the exact reason, lead context and Radar evidence", () => {
  const row = lead(20, { practice_name: "Example Dental", stage: "qualified" });
  const target: LeadTargetSuggestion = {
    ...suggestion(row, "Territory Radar: Example permit"),
    stage_label: "Qualified",
    radar_signal: {
      item_id: "example-signal",
      title: "Example permit for a clinic addition",
      category: "medical",
      corridor: "Example corridor",
      source_url: "https://example.test/permit",
      published_at: null,
    },
  };
  const question = callOpenerQuestion({ lead: row, target });
  for (const context of [
    "Example Dental",
    "Qualified",
    "Dental",
    "Pensacola",
    target.reason_summary,
    "Example permit for a clinic addition",
    "https://example.test/permit",
    "call opener",
    "short first email",
  ])
    assert.ok(question.includes(context), context);
});
