// Made-up Knowledge revisions shaped like a full library: long names, many kinds, stale checks and a long workflow.
import type { JsonValue } from "e2e";

type Json = { [key: string]: JsonValue };
const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const kinds = ["procedure", "company_rule", "rubric", "doctrine", "playbook", "lesson", "lender_term", "rule_of_thumb"];
const topics = [
  "Example tenant improvement allowance, sample renewal timing and made-up landlord notice periods",
  "Sample referral disclosures",
  "Example clinic layout ratios, operatory counts and illustrative parking guidance for a made-up suite",
  "Made-up lease abstract checklist",
];

function revision(index: number, fields: Json = {}): Json {
  const kind = kinds[index % kinds.length] ?? "procedure";
  return {
    item_id: uuid(9000 + index),
    version: 1,
    kind,
    title: `Example ${kind.replaceAll("_", " ")} ${String(index + 1).padStart(2, "0")}: ${topics[index % topics.length]}`,
    notes: null,
    status: kind === "lesson" ? "reference" : "approved",
    current: kind !== "lesson",
    private: false,
    vendor_party_id: null,
    loan_program: null,
    measure: null,
    unit: null,
    amount: null,
    upper_amount: null,
    denominator: null,
    denominator_unit: null,
    age_band: null,
    effective_on: "2026-11-19",
    last_checked_on: kind === "lesson" ? null : "2026-11-19",
    expires_on: null,
    approved_by: kind === "lesson" ? null : "joe",
    approved_at: kind === "lesson" ? null : "2026-11-19T15:00:00Z",
    changed_by: "dell",
    changed_by_job: null,
    changed_at: "2026-11-19T15:00:00Z",
    due_on: null,
    stale_reasons: [],
    sources: [
      {
        id: uuid(9200 + index),
        locator: "Example source notes",
        observed_on: "2026-11-19",
        document_id: null,
        activity_id: null,
        deal_id: null,
      },
    ],
    topics: [{ topic: "deal_workflow" }],
    steps: [],
    scopes: [],
    ...fields,
  };
}

const phases = ["pending", "research", "site_selection", "negotiation", "legal", "due_diligence", "closing", "closed"];
const workflowSteps: Json[] = Array.from({ length: 40 }, (_, index) => ({
  todo_key: `example_step_${index + 1}`,
  phase: phases[Math.floor(index / 5)] ?? "closed",
  position: (index % 5) + 1,
  label: `Example step ${index + 1} for the made-up practice`,
  common: index % 3 !== 0,
  notes: index % 4 ? null : "An illustrative note about the sample step and what the made-up client brings.",
  owner_role: index % 2 ? "partner" : "client",
  track: index % 7 ? "main" : "alongside",
  subtasks: [`Example subtask A for step ${index + 1}`, `Example subtask B for step ${index + 1}`],
  coaching: [`Example coaching note for step ${index + 1}`],
}));

/** The proposed workflow a partner reviews; its to-dos run far past one screen. */
export const knowledgeWorkflowId = uuid(9100);
/** A proposed lender term: it offers Approve, Decline and Retire with dates. */
export const knowledgeTermId = uuid(9101);
/** A current revision whose check is due. */
export const knowledgeStaleId = uuid(9002);

export const knowledgeLibrary: Json[] = [
  ...Array.from({ length: 44 }, (_, index) =>
    revision(
      index,
      index % 11 === 2
        ? {
            status: "approved",
            current: true,
            last_checked_on: "2025-11-19",
            due_on: "2026-11-19",
            stale_reasons: index % 2 ? ["expired"] : ["check_due", "geography_changed"],
          }
        : {},
    ),
  ),
  revision(100, {
    item_id: knowledgeWorkflowId,
    kind: "workflow",
    title: "Example standard purchase workflow for a made-up dental practice relocation",
    status: "proposed",
    current: false,
    approved_by: null,
    approved_at: null,
    notes: Array.from(
      { length: 6 },
      (_, line) => `Example paragraph ${line + 1} explaining the sample workflow change and its made-up evidence.`,
    ).join("\n"),
    steps: workflowSteps,
    playbook_gates: [
      {
        key: "example_gate",
        target_phase: "negotiation",
        label: "Example advisory before negotiating",
        all_of: [{ label: "Example signed representation", todo_keys: ["example_step_6"] }],
        any_of: [],
      },
    ],
  }),
  revision(101, {
    item_id: knowledgeTermId,
    kind: "lender_term",
    title: "Example equipment loan rate for a made-up lender program",
    status: "proposed",
    current: false,
    approved_by: null,
    approved_at: null,
    measure: "interest_rate",
    unit: "fraction",
    amount: "0.065",
  }),
];
