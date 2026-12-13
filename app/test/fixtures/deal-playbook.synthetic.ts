import type { DealPlaybook, PlaybookPlacement, PlaybookStatus } from "../../../shared/deal-playbook.ts";

const phases: DealPlaybook["phases"] = [
  { id: "pending", label: "Prospective Client" },
  { id: "research", label: "Research" },
  { id: "site_selection", label: "Site Selection" },
  { id: "negotiation", label: "Negotiating" },
  { id: "legal", label: "Legal" },
  { id: "due_diligence", label: "Due Diligence" },
  { id: "closing", label: "Closing" },
  { id: "closed", label: "Closed" },
];

export const workflowDealId = "00000000-0000-4000-8000-000000001868";
export const exampleWorkflowId = "00000000-0000-4000-8000-000000002868";

const placement = (overrides: Partial<PlaybookPlacement> = {}): PlaybookPlacement => ({
  kind: "lease",
  phase: "research",
  position: 1,
  label: "Count the example keys",
  owner_role: "client",
  track: "main",
  subtasks: ["Find the spare"],
  coaching: ["Label both copies"],
  resources: [{ title: "Example key log", guidance: "Write the date on each line", template_key: "example_log" }],
  notes: null,
  ...overrides,
});
const keyHandoff = placement({ phase: "pending" });
const checklistNext = placement({
  phase: "pending",
  position: 2,
  label: "Example site brief",
  owner_role: "partner",
  subtasks: [],
  coaching: [],
  resources: [],
});
const invoice = placement({ phase: "pending", label: "Example invoice", owner_role: "accounting" });

export function examplePlaybook(
  live = false,
  status: PlaybookStatus = "open",
  phase: "pending" | "research" | "legal" = "pending",
): DealPlaybook {
  const proof = { label: "Keys counted", todo_keys: ["example_keys"] };
  return {
    schema_version: "deal-workflow-playbook.v1",
    phases,
    steps: [
      { todo_key: "example_keys", completion_mode: "partner_checked", placements: [keyHandoff] },
      { todo_key: "example_site_brief", completion_mode: "partner_checked", placements: [checklistNext] },
      { todo_key: "example_invoice", completion_mode: "evidence", placements: [invoice] },
      {
        todo_key: "example_inspection",
        completion_mode: "partner_checked",
        placements: [
          placement({ kind: "purchase", phase: "legal", label: "Example inspection", owner_role: "vendor" }),
        ],
      },
      {
        todo_key: "example_call",
        completion_mode: "partner_checked",
        placements: [placement({ phase: "closed", label: "Example follow-up call", track: "after_close" })],
      },
    ],
    gates: [
      {
        key: "key_count",
        kind: "lease",
        target_phase: "research",
        label: "Check the key count",
        all_of: [proof],
        any_of: [],
      },
    ],
    deal: live
      ? {
          id: workflowDealId,
          name: "Example pottery studio",
          kind: "lease",
          deal_kind: "lease",
          owner: "joe",
          phase,
          workflow: { id: exampleWorkflowId, version: 3 },
          next_todo_key: phase === "pending" ? (status === "open" ? "example_keys" : "example_site_brief") : null,
          representation: { agreement: { status: "none" }, skip_reason: null, outreach: "unconfirmed" },
          progress: {
            example_site_brief: {
              placement: checklistNext,
              status: "open",
              finished_on: null,
              evidence: null,
              skip_reason: null,
            },
            example_keys: {
              placement: keyHandoff,
              status,
              finished_on: null,
              evidence: null,
              skip_reason: status === "skipped" ? "Example pickup moved" : null,
            },
            example_invoice: {
              placement: invoice,
              status: "evidence",
              finished_on: "2026-11-24",
              evidence: "Example invoice filed",
              skip_reason: null,
            },
          },
          move: { from: phase, today: "2026-11-25", seen_change_id: 7 },
          advisories:
            phase === "pending" && status !== "partner_checked"
              ? [{ gate_key: "key_count", target_phase: "research", missing: [proof] }]
              : [],
        }
      : null,
  };
}
