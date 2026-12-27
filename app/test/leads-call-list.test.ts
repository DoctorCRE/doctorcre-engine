import assert from "node:assert/strict";
import test from "node:test";
import type { LeadTargetSuggestion } from "../../shared/leads.ts";
import { recordInsightExamples } from "../../shared/record-insight.ts";
import { callOpenerLaunch, projectCallList, recordInsightProofLine } from "../src/ui/js/leads-call-list.ts";
import { lead } from "./leads-workspace-fixture.ts";

test("call proof shows the dated fact without its wire prefix", () => {
  assert.match(recordInsightProofLine(recordInsightExamples.local_context), /^Dental permit filed · /);
});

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
  assert.deepEqual(
    projectCallList(
      [
        { ...suggestion(joe), reason_summary: false },
        { ...suggestion(lead(1)), radar_signal: { title: "Example permit", source_url: 123 } },
        suggestion(dell),
      ],
      leads,
      {},
    ).map(({ lead: row }) => row.id),
    [dell.id],
  );
});

test("the Doc opener sends the exact reason and Radar evidence with the lead label and live mode", () => {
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
  const { href, label, question, send } = callOpenerLaunch({ lead: row, target }, true);
  assert.equal(href, "/doc-chats?lead=30000000-0000-0000-0000-000000000120&mode=live");
  assert.equal(label, "Dr. Example 20");
  assert.equal(send, true);
  assert.equal(
    callOpenerLaunch({ lead: row, target }, false).href,
    "/doc-chats?lead=30000000-0000-0000-0000-000000000120",
  );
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

test("the Doc opener preserves the call reason, omits secondary Radar, and keeps source_label out of Doc", () => {
  const row = lead(20, { practice_name: "Example Dental", stage: "qualified" });
  const { local_context: local, inquiry, warm_reply: reply } = recordInsightExamples;

  const dueWithSecondaryRadar = callOpenerLaunch(
    {
      lead: row,
      target: {
        ...suggestion(row, "Next step due 2026-12-28"),
        reason_kind: "overdue_next_step",
        radar_signal: null,
        insight: local,
      },
    },
    true,
  );
  assert.ok(
    dueWithSecondaryRadar.question.includes("Why now: Next step due 2026-12-28\n"),
    dueWithSecondaryRadar.question,
  );
  assert.doesNotMatch(
    dueWithSecondaryRadar.question,
    /Local context|00000000-0000-4000-8000-000000000005|permits\.example\.test|Would this area fit|Example permit registry/i,
  );

  const radarTitle = "Dental permit filed https://go.example.test/go/abc1234";
  const radarInsight = { ...local, evidence: { ...local.evidence, radar_item_title: radarTitle } };
  const radarLed = callOpenerLaunch(
    {
      lead: row,
      target: {
        ...suggestion(row, `Territory Radar (medical): ${radarTitle}`),
        reason_kind: "territory_radar_signal",
        radar_signal: null,
        insight: radarInsight,
      },
    },
    true,
  );
  for (const expected of [
    `Why now: ${local.headline} · ${local.event_date}\n`,
    local.headline,
    local.event_date,
    local.source_id,
    local.link_reason,
    local.opener_prompt,
    local.evidence.source_url,
  ])
    assert.ok(radarLed.question.includes(expected), `${expected}\n---\n${radarLed.question}`);
  assert.doesNotMatch(
    radarLed.question,
    /abc1234|go\.example\.test|\/go\/|Territory Radar \(medical\)/i,
    radarLed.question,
  );
  assert.ok(!radarLed.question.includes(radarTitle), radarLed.question);
  assert.ok(!radarLed.question.includes(local.evidence.source_label), radarLed.question);

  const { opener_prompt: _omitted, ...radarWithoutOpener } = radarInsight;
  const ineligibleRadar = callOpenerLaunch(
    {
      lead: row,
      target: {
        ...suggestion(row, `Territory Radar (medical): ${radarTitle}`),
        reason_kind: "territory_radar_signal",
        radar_signal: null,
        insight: radarWithoutOpener,
      },
    },
    true,
  );
  assert.doesNotMatch(
    ineligibleRadar.question,
    /abc1234|go\.example\.test|\/go\/|Territory Radar \(medical\)|Local context/i,
    ineligibleRadar.question,
  );

  const rejectedRadar = callOpenerLaunch(
    {
      lead: row,
      target: {
        ...suggestion(row, `Territory Radar (medical): ${radarTitle}`),
        reason_kind: "territory_radar_signal",
        radar_signal: null,
        insight: undefined,
      },
    },
    true,
  );
  assert.doesNotMatch(
    rejectedRadar.question,
    /abc1234|go\.example\.test|\/go\/|Territory Radar \(medical\)|Local context/i,
    rejectedRadar.question,
  );

  const inquiryLed = callOpenerLaunch(
    {
      lead: row,
      target: {
        ...suggestion(row, "Unseen inquiry: Lease timeline audit"),
        reason_kind: "new_inquiry",
        radar_signal: {
          title: "Secondary Radar",
          source_url: "https://permits.example.test/secondary",
        },
        insight: inquiry,
      },
    },
    true,
  );
  for (const expected of [
    "Why now: Unseen inquiry: Lease timeline audit\n",
    inquiry.headline,
    inquiry.event_date,
    inquiry.source_id,
    inquiry.opener_prompt,
  ])
    assert.ok(inquiryLed.question.includes(expected), `${expected}\n---\n${inquiryLed.question}`);
  assert.doesNotMatch(inquiryLed.question, /Secondary Radar|permits\.example\.test/i);

  const warmReply = callOpenerLaunch(
    {
      lead: row,
      target: {
        ...suggestion(row, "No recorded touch in 20 days"),
        reason_kind: "quiet_active_lead",
        radar_signal: null,
        insight: reply,
      },
    },
    true,
  );
  assert.ok(warmReply.question.includes("Why now: No recorded touch in 20 days\n"), warmReply.question);
});
