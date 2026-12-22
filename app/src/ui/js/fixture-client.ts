/**
 * Fixture client: full WO-1 contract against in-memory state seeded from
 * data/board-seed.json. Zero network. Live and fixture share one interface.
 */

import type { PartnerSplit, SplitSaveBody } from "../commission-split-model.ts";
import type { createDealDocumentsFixture } from "../fixtures/deal-documents.ts";
import type { practiceOriginationFixture } from "../fixtures/practice-origination.ts";
import { businessDay } from "./business-date.ts";
import { addDays, centralMinutes, localToday } from "./calendar-model.ts";
import { compareInstants } from "./change-receipts.ts";
import { PHASES } from "./client.ts";
import { isClosedDeal } from "./deal-review-model.ts";
import { observeDocClient } from "./doc-context.ts";
import type { createEmailProposalsFixture } from "./email-proposals-fixture.ts";
import { createInvoiceFixture, type InvoiceEntry } from "./invoice-tracker-fixture.ts";
import { type DealStepVersion, dealStepVersion, partnerDealStep } from "./local-deals-model.ts";
import { columnBySlug } from "./pipeline-model.ts";
import { relationshipNetworkFixture } from "./relationship-network-fixture.ts";
import { uuidv4 } from "./uuid.ts";

type FixtureError = Error & { status?: number; payload?: Record<string, unknown> };
type EmailProposalsFixture = ReturnType<typeof createEmailProposalsFixture>;
type DealDocumentsFixture = ReturnType<typeof createDealDocumentsFixture>;

function empty<T = unknown>(): T[] {
  return [];
}
function nullable<T>(value: T | null = null): T | null {
  return value;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function parseAfterCursor(cursor: string): { after?: string } | null {
  try {
    const parsed: unknown = JSON.parse(atob(cursor));
    if (!isRecord(parsed)) return null;
    return typeof parsed.after === "string" ? { after: parsed.after } : {};
  } catch {
    return null;
  }
}

type KnowledgeSource = {
  id: string;
  locator: string | null;
  observed_on: string | null;
  document_id: string | null;
  activity_id: string | null;
  deal_id: string | null;
};

type KnowledgeScope = {
  id: string;
  deal_kind: string | null;
  practice_type: string | null;
  practice_stage: string | null;
  market_id: string | null;
  market_city: string | null;
  client_party_id: string | null;
  deal_id: string | null;
  workflow_id: string | null;
  todo_key: string | null;
};

type KnowledgeStep = {
  todo_key: string;
  phase: string;
  position: number;
  label: string;
  common: boolean;
  notes: string | null;
};

type KnowledgeRevision = {
  item_id: string;
  version: number;
  kind: string;
  title: string;
  notes: string | null;
  status: string;
  current: boolean;
  private: boolean;
  vendor_party_id: string | null;
  loan_program: string | null;
  measure: string | null;
  unit: string | null;
  amount: string | null;
  upper_amount: string | null;
  denominator: string | null;
  denominator_unit: string | null;
  age_band: string | null;
  effective_on: string | null;
  last_checked_on: string | null;
  expires_on: string | null;
  approved_by: string | null;
  approved_at: string | null;
  changed_by: string;
  changed_by_job: string | null;
  changed_at: string;
  due_on: string | null;
  stale_reasons: string[];
  sources: KnowledgeSource[];
  topics: { topic: string }[];
  steps: KnowledgeStep[];
  scopes: KnowledgeScope[];
};

type KnowledgeOverride = {
  deal_id: string | null | undefined;
  client_party_id: string | null | undefined;
  amount: string;
  upper_amount: string | null;
  reason: string;
  target: "deal" | "client";
};

type TodoProgressEntry = {
  finished_on?: string;
  skip_reason?: string;
  result_summary?: unknown;
  result_detail?: unknown;
  result_by?: string;
  result_at?: string;
};

type TodoHistoryEntry = {
  todo_key: string;
  action: string;
  actor: string;
  changed_at: string;
  reason: string | null;
};

type ClientCopyRelease = {
  snapshot_id: string;
  released_at: string;
  released_by: string;
};

type ClientCopySnapshot = {
  content: string;
  version: number;
  deal: string;
  release: ClientCopyRelease | null;
};

type StoredKnowledge = {
  revisions?: KnowledgeRevision[];
  overrides?: KnowledgeOverride[];
  progress?: Record<string, TodoProgressEntry>;
  todoHistory?: Record<string, TodoHistoryEntry[]>;
  snapshots?: [string, ClientCopySnapshot][];
};

type ManifestUnit = {
  lesson_class: keyof typeof manifestKinds;
  unit: string;
  [key: string]: unknown;
};

type ManifestFile = {
  locator: string;
  access?: string;
  reason?: string;
  fingerprint: string;
  units: ManifestUnit[];
};

type KnowledgeManifest = {
  manifest_on: string;
  files: ManifestFile[];
};

type KnowledgeDecisionKey = "submit" | "reference" | "approve" | "decline" | "retire";

const EXAMPLE_LENDER = "00000000-0000-4000-8000-000000000001";
const EXAMPLE_RATE = "00000000-0000-4000-8000-00000000b001";
const exampleTerms = ["Example Equipment Loan", "Example Bridge Loan"] as const;
const exampleRate: KnowledgeRevision = {
  item_id: EXAMPLE_RATE,
  version: 1,
  kind: "lender_term",
  title: "Example equipment financing",
  notes: "Fixed equipment financing.",
  status: "proposed",
  current: false,
  private: false,
  vendor_party_id: EXAMPLE_LENDER,
  loan_program: exampleTerms[0],
  measure: "loan_amount",
  unit: "usd",
  amount: "100000",
  upper_amount: null,
  denominator: null,
  denominator_unit: null,
  age_band: null,
  effective_on: null,
  last_checked_on: null,
  expires_on: null,
  approved_by: null,
  approved_at: null,
  changed_by: "dell",
  changed_by_job: null,
  changed_at: "2026-11-19T15:00:00Z",
  due_on: null,
  stale_reasons: [],
  sources: [
    {
      id: "00000000-0000-4000-8000-00000000b002",
      locator: "Example program sheet",
      observed_on: "2026-11-19",
      document_id: null,
      activity_id: null,
      deal_id: null,
    },
    {
      id: "00000000-0000-4000-8000-00000000b004",
      locator: null,
      observed_on: "2026-11-19",
      document_id: "00000000-0000-4000-8000-00000000b005",
      activity_id: null,
      deal_id: null,
    },
  ],
  topics: [{ topic: "deal_workflow" }],
  steps: [],
  scopes: [
    {
      id: "00000000-0000-4000-8000-00000000b003",
      deal_kind: null,
      practice_type: "dental",
      practice_stage: null,
      market_id: null,
      market_city: null,
      client_party_id: null,
      deal_id: null,
      workflow_id: null,
      todo_key: null,
    },
  ],
};
const EXAMPLE_WORKFLOW = "00000000-0000-4000-8000-00000000b011";
const EXAMPLE_GUIDANCE = "00000000-0000-4000-8000-00000000b012";
const exampleId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const exampleDeals = [
  { id: exampleId(101), name: "Example first office", client_id: exampleId(1) },
  { id: exampleId(102), name: "Example second office", client_id: exampleId(1) },
  { id: exampleId(103), name: "Example third office", client_id: exampleId(2) },
  { id: exampleId(104), name: "Example fourth office", client_id: exampleId(3) },
  { id: exampleId(105), name: "Example deal without a workflow", client_id: exampleId(4) },
];
const exampleRateFirstSource: KnowledgeSource = exampleRate.sources[0] ?? {
  id: "00000000-0000-4000-8000-00000000b002",
  locator: "Example program sheet",
  observed_on: "2026-11-19",
  document_id: null,
  activity_id: null,
  deal_id: null,
};
const exampleWorkflow: KnowledgeRevision = {
  ...exampleRate,
  item_id: EXAMPLE_WORKFLOW,
  title: "Example lease workflow",
  kind: "workflow",
  status: "approved",
  current: true,
  effective_on: "2026-11-19",
  last_checked_on: "2026-11-19",
  amount: null,
  measure: null,
  unit: null,
  notes: null,
  vendor_party_id: null,
  loan_program: null,
  sources: [{ ...exampleRateFirstSource, locator: "Example workflow notes" }],
  scopes: [],
  steps: [
    {
      todo_key: "example_space_estimate",
      phase: "research",
      position: 1,
      label: "Example space estimate",
      common: true,
      notes: null,
    },
  ],
};
const exampleGuidance = {
  item_id: EXAMPLE_GUIDANCE,
  version: 1,
  kind: "rule_of_thumb",
  title: "Example estimate",
  measure: "space_per_operatory",
  unit: "square_feet_per_operatory",
  amount: "100",
  upper_amount: null,
  denominator: null,
  denominator_unit: null,
  ratio: null,
  notes: null,
  age_band: null,
  effective_on: "2026-11-19",
  last_checked_on: "2026-11-19",
  expires_on: null,
  observed_on: "2026-11-19",
  sources: [{ ...exampleRateFirstSource, locator: "Example space study" }],
  todo_key: "example_space_estimate",
  conditions: empty(),
  lender: null,
  freshness: { due_on: "2027-11-19", stale: false },
};
const demoPhaseLabels: Readonly<Record<string, string>> = {
  pending: "Prospective Client",
  research: "Research",
  site_selection: "Site Selection",
  negotiation: "Negotiating",
  legal: "Legal",
  due_diligence: "Due Diligence",
  closing: "Closing",
  closed: "Closed",
  invoice: "Invoice",
};
const fallbackTodos: Readonly<Record<string, readonly [string, string][]>> = {
  research: [
    ["representation", "Signed representation agreement"],
    ["requirements", "Completed intake and requirements"],
  ],
  site_selection: [["market_survey", "Market survey and alternatives"]],
  negotiation: [
    ["loi_submission", "RFP / LOI versions and submission"],
    ["loi_grid", "Live terms comparison and counters"],
    ["business_terms", "Agreed business terms"],
  ],
  legal: [
    ["contract_draft", "Lease / PSA draft to attorney"],
    ["attorney_comments", "Attorney review and comments"],
  ],
  closing: [["executed_comp", "Executed comp"]],
  closed: [
    ["invoice_recorded", "Invoice"],
    ["commission_received", "Commission received"],
  ],
};
const exampleTown = {
  item_id: `town_confirmation:${exampleId(901)}`,
  title: "Recheck the town for Example office park",
  why: "Last checked November 19, 2026 · Property geography changed",
  knowledge_review: {
    kind: "town_confirmation",
    property_id: exampleId(902),
    market_id: exampleId(903),
    city: "Example town",
    source_locator: "Example town map",
    last_checked_on: "2026-11-19",
    due_on: "2026-11-24",
    stale_reasons: ["geography_changed"],
  },
};
const exampleTodoHistory: TodoHistoryEntry[] = [
  {
    todo_key: "retired_sample_todo",
    action: "completed",
    actor: "dell",
    changed_at: "2026-11-21T15:00:00Z",
    reason: null,
  },
  {
    todo_key: "example_space_estimate",
    action: "reopened",
    actor: "dell",
    changed_at: "2026-11-21T03:30:00Z",
    reason: null,
  },
  {
    todo_key: "example_space_estimate",
    action: "completed",
    actor: "dell",
    changed_at: "2026-11-20T03:30:00Z",
    reason: null,
  },
];
const manifestKinds = {
  lesson: () => "lesson",
  preference: () => "rubric",
  rule: (unit: string) => (unit === "procedure" ? "procedure" : "company_rule"),
};
const usedFingerprints = new Set<string>();
function manifestPlan(manifest: KnowledgeManifest, commit: boolean) {
  const files = manifest.files.map((file) => {
    if (file.access === "blocked") {
      return { locator: file.locator, outcome: "blocked", reason: file.reason, units: [] };
    }
    const unchanged = usedFingerprints.has(file.fingerprint);
    if (commit) usedFingerprints.add(file.fingerprint);
    return {
      locator: file.locator,
      outcome: unchanged ? "unchanged" : "new",
      fingerprint: file.fingerprint,
      prior_fingerprints: [],
      units: unchanged
        ? []
        : file.units.map((unit) => ({
            ...unit,
            kind: manifestKinds[unit.lesson_class](unit.unit),
            notes: "",
            conflicts: [],
            draft: commit ? { item_id: uuidv4(), version: 1 } : null,
          })),
    };
  });
  return structuredClone({ manifest_on: manifest.manifest_on, committed: commit, files });
}
const exampleKnowledgeKey = "doctorcre.fixture.knowledge";
const fixtureConflict = (): FixtureError => Object.assign(new Error("Version conflict"), { status: 409 });

function fixtureKnowledge(actor: string) {
  const rawStored: unknown = JSON.parse(globalThis.sessionStorage?.getItem(exampleKnowledgeKey) ?? "null");
  // Persisted fixture state in sessionStorage comes from this module's save().
  const stored = (isRecord(rawStored) ? rawStored : null) as StoredKnowledge | null;
  let revisions: KnowledgeRevision[] = stored?.revisions ?? structuredClone([exampleRate, exampleWorkflow]);
  const overrides: KnowledgeOverride[] = stored?.overrides ?? [];
  const progress: Record<string, TodoProgressEntry> = stored?.progress ?? {};
  const todoHistory: Record<string, TodoHistoryEntry[]> = stored?.todoHistory ?? {
    [exampleId(101)]: exampleTodoHistory,
  };
  const snapshots = new Map<string, ClientCopySnapshot>(stored?.snapshots ?? []);
  const clientCopy = (deal: string) => {
    const detail = workflowDeal(deal);
    if (!detail?.checklist.workflow) return null;
    const lines = detail.checklist.phases.flatMap(({ items }) =>
      items.flatMap(({ label, guidance }) => [
        label,
        ...(guidance ?? [])
          .filter(({ freshness }) => !freshness.stale)
          .map(({ amount }) => `  Space per operatory: ${amount} sq ft per operatory`),
      ]),
    );
    return { content: `${lines.join("\n")}\n`, version: detail.checklist.workflow.version };
  };
  const snapshotFor = (deal: string, id: string) => {
    const snapshot = snapshots.get(id);
    if (snapshot?.deal !== deal) throw new Error("Client copy unavailable");
    return snapshot;
  };
  const save = () =>
    globalThis.sessionStorage?.setItem(
      exampleKnowledgeKey,
      JSON.stringify({
        revisions,
        overrides,
        progress,
        todoHistory,
        snapshots: [...snapshots].filter(([, snapshot]) => snapshot.release),
      }),
    );
  const visible = (row: KnowledgeRevision) => !row.private || row.changed_by === actor;
  const exact = (id: string, version: number) =>
    revisions.find((row) => row.item_id === id && row.version === version && visible(row));
  const latest = (id: string) => Math.max(...revisions.filter((row) => row.item_id === id).map((row) => row.version));
  const decisions: Record<KnowledgeDecisionKey, readonly [string, string]> = {
    submit: ["draft", "proposed"],
    reference: ["draft", "reference"],
    approve: ["proposed", "approved"],
    decline: ["proposed", "declined"],
    retire: ["proposed", "retired"],
  };
  function workflowDeal(dealId: string) {
    const deal = exampleDeals.find(({ id }) => id === dealId);
    if (!deal) return null;
    const latest_released =
      [...snapshots.values()].reverse().find((snapshot) => snapshot.deal === dealId && snapshot.release)?.release ??
      null;
    const fallback = dealId === exampleId(105);
    const workflow = revisions.find((row) => row.item_id === EXAMPLE_WORKFLOW && row.current);
    if (!workflow) return null;
    const progressOf = (key: string): TodoProgressEntry => progress[`${dealId}:${key}`] ?? {};
    const placement = workflow.steps.filter(
      (step) =>
        step.common ||
        workflow.scopes.some((scope) => scope.todo_key === step.todo_key && scope.client_party_id === deal.client_id),
    );
    const phases = Object.entries(demoPhaseLabels).map(([id, label]) => ({
      id,
      label,
      items: fallback
        ? (fallbackTodos[id] ?? []).map(([key, title]) => ({
            id: key,
            label: title,
            status: "not_recorded",
            due_on: null,
            evidence_ref: null,
            finished_on: nullable<string>(),
            skip_reason: nullable<string>(),
            owner: "joe",
            document_type: null,
            source: { record_verb: "record-deal-document" },
            guidance: empty<typeof exampleGuidance & { override: KnowledgeOverride | null }>(),
          }))
        : placement
            .filter(({ phase }) => phase === id)
            .map((step) => {
              const recorded = progressOf(step.todo_key);
              const guidance =
                step.todo_key === exampleGuidance.todo_key
                  ? [
                      {
                        ...exampleGuidance,
                        override:
                          overrides.find((row) => row.deal_id === dealId) ??
                          overrides.find((row) => row.client_party_id === deal.client_id) ??
                          null,
                      },
                    ]
                  : [];
              return {
                id: step.todo_key,
                label: step.label,
                due_on: null,
                status: recorded.finished_on ? "complete" : recorded.skip_reason ? "skipped" : "not_recorded",
                finished_on: recorded.finished_on ?? null,
                skip_reason: recorded.skip_reason ?? null,
                settled: Boolean(recorded.finished_on || recorded.skip_reason),
                evidence_ref: recorded.finished_on ? "Partner checked" : null,
                owner: "joe",
                document_type: null,
                evidence_items: empty(),
                result_summary: recorded.result_summary ?? null,
                result_detail: recorded.result_detail ?? null,
                result_by: recorded.result_by ?? null,
                result_at: recorded.result_at ?? null,
                source: { record_verb: "complete-deal-todo" },
                completion_mode: "partner_checked",
                position: step.position,
                notes: step.notes ?? null,
                guidance,
              };
            }),
    }));
    const head = { id: workflow.item_id, version: workflow.version, state: "current" };
    const rows = phases.flatMap((phase) =>
      phase.items.map((todo) => ({
        kind: "todo",
        id: todo.id,
        label: todo.label,
        phase: phase.id,
        typical_days: null,
        ...(todo.finished_on
          ? { state: "finished", from_on: null, to_on: todo.finished_on }
          : todo.skip_reason
            ? { state: "skipped", skip_reason: todo.skip_reason }
            : { state: "undated" }),
      })),
    );
    return {
      deal: {
        ...deal,
        client_name: "Example client",
        phase: "Research",
        owner: "joe",
        kind: "lease",
        type: "Lease",
        market: "Example market",
        operating_state: "active",
        seen: 1,
        next_step: nullable<string>(),
        next_date: nullable<string>(),
        version: 1,
      },
      client_copy: { latest_released },
      next_deal_saves: true,
      email_follow_ups: empty(),
      next_actions: empty(),
      critical_dates: empty(),
      thread: empty(),
      history: empty(),
      activities: empty(),
      documents: empty(),
      participants: empty(),
      premises: empty(),
      negotiation_rounds: empty(),
      checklist: {
        schema_version: "deal-checklist.v1",
        template_state: fallback ? "deal_type_unknown" : "current",
        deal_type: fallback ? null : "lease",
        sources: empty(),
        observed_on: businessDay(),
        phases,
        due_items: empty(),
        ...(fallback
          ? {}
          : {
              workflow: { ...head, selector: "standard", notes: workflow.notes, sources: workflow.sources },
              reference_guidance: empty(),
            }),
      },
      plan: {
        ...(fallback ? {} : { workflow: head }),
        phases: phases
          .filter((phase) => phase.id !== "invoice")
          .map(({ id }) => ({ phase: id, from_on: null, to_on: null, expected_from_on: null, expected_to_on: null })),
        todo_history: todoHistory[dealId] ?? [],
        rows,
        arrows: empty(),
        expected_signing_on: null,
        stale: null,
        own_dates: {},
        base_version: 1,
      },
    };
  }
  const client = {
    async prepareClientCopy(deal: string) {
      const copy = clientCopy(deal);
      if (!copy) throw fixtureConflict();
      const snapshot_id = uuidv4();
      snapshots.set(snapshot_id, { ...copy, deal, release: null });
      return { snapshot_id, content: copy.content };
    },
    async approveClientCopy(deal: string, snapshot_id: string) {
      const snapshot = snapshotFor(deal, snapshot_id);
      if (!snapshot.release) {
        const current = clientCopy(deal);
        if (current?.version !== snapshot.version || current.content !== snapshot.content) {
          throw Object.assign(fixtureConflict(), { payload: { error: "preview_changed" } });
        }
        snapshots.delete(snapshot_id);
        snapshots.set(snapshot_id, {
          ...snapshot,
          release: { snapshot_id, released_at: new Date().toISOString(), released_by: actor },
        });
        save();
      }
      return { snapshot_id };
    },
    async downloadClientCopy(deal: string, id: string) {
      const snapshot = snapshotFor(deal, id);
      if (!snapshot.release) throw new Error("Client copy unavailable");
      return new Blob([snapshot.content], { type: "text/plain; charset=utf-8" });
    },
    async getFixtureClientDeals(clientId: string) {
      return exampleDeals
        .filter(({ client_id }) => client_id === clientId)
        .map((deal) => ({
          ...deal,
          client_name: "Example client",
          phase: "research",
          phase_label: "Research",
          owner: "joe",
          open: true,
          closed_on: null,
          vendors: empty(),
          introductions: empty(),
        }));
    },
    async saveWorkflowTodo(
      deal: string,
      todo: string,
      action: string,
      args: { reason?: string; result_summary?: unknown; result_detail?: unknown } = {},
    ) {
      const key = `${deal}:${todo}`;
      let recorded = progress[key];
      if (!recorded) {
        recorded = {};
        progress[key] = recorded;
      }
      const wasCompletedOrSkipped = Boolean(recorded.finished_on || recorded.skip_reason);
      if (action === "reopen") {
        delete recorded.finished_on;
        delete recorded.skip_reason;
      } else if (action === "skip") {
        if (args.reason !== undefined) recorded.skip_reason = args.reason;
      } else if (action === "complete") {
        recorded.finished_on = businessDay();
      }
      if (action === "result" || action === "complete") {
        const resultFields = (["result_summary", "result_detail"] as const).filter((field) =>
          Object.hasOwn(args, field),
        );
        for (const field of resultFields) recorded[field] = args[field];
        if (resultFields.length) {
          recorded.result_by = actor;
          recorded.result_at = new Date().toISOString();
        }
      }
      const historyAction =
        action === "complete"
          ? "completed"
          : action === "reopen"
            ? "reopened"
            : action === "skip"
              ? "skipped"
              : undefined;
      if (historyAction && (action !== "reopen" || wasCompletedOrSkipped)) {
        todoHistory[deal] = [
          {
            todo_key: todo,
            action: historyAction,
            actor,
            changed_at: new Date().toISOString(),
            reason: action === "skip" ? (args.reason ?? null) : null,
          },
          ...(todoHistory[deal] ?? []),
        ];
      }
      save();
      return { deal_id: deal, todo_key: todo, ...(action === "complete" && { completion_id: uuidv4() }) };
    },
    async saveWorkflowOverride({
      deal_id,
      client_party_id,
      amount,
      upper_amount,
      reason,
    }: {
      deal_id?: string | null;
      client_party_id?: string | null;
      amount: string | number;
      upper_amount?: string | number | null;
      reason: string;
    }) {
      if (overrides.some((row) => (deal_id ? row.deal_id === deal_id : row.client_party_id === client_party_id))) {
        throw fixtureConflict();
      }
      overrides.push({
        deal_id,
        client_party_id,
        amount: String(amount),
        upper_amount: upper_amount == null ? null : String(upper_amount),
        reason,
        target: deal_id ? "deal" : "client",
      });
      save();
      return { override_id: uuidv4() };
    },
    async listKnowledge(
      filters: {
        topic?: string | null;
        source_id?: string | null;
        workflow_id?: string | null;
        deal_kind?: string | null;
        practice_type?: string | null;
        practice_stage?: string | null;
        kind?: string | null;
        status?: string | null;
      } = {},
    ) {
      const { topic, source_id, workflow_id, deal_kind, practice_type, practice_stage, kind, status } = filters;
      return {
        revisions: structuredClone(
          revisions
            .filter(
              (row) =>
                visible(row) &&
                (!kind || row.kind === kind) &&
                (!status || row.status === status) &&
                (!topic || row.topics.some((entry) => entry.topic === topic)) &&
                (!source_id || row.sources.some((source) => source.id === source_id)) &&
                (!(workflow_id || deal_kind || practice_type || practice_stage) ||
                  row.scopes.some(
                    (scope) =>
                      (!workflow_id || scope.workflow_id === workflow_id) &&
                      (!deal_kind || scope.deal_kind === deal_kind) &&
                      (!practice_type || scope.practice_type === practice_type) &&
                      (!practice_stage || scope.practice_stage === practice_stage),
                  )),
            )
            .sort(
              (a, b) => a.title.localeCompare(b.title) || a.item_id.localeCompare(b.item_id) || b.version - a.version,
            ),
        ),
      };
    },
    async getKnowledge(id: string, version: number) {
      const revision = exact(id, version);
      if (!revision) throw Object.assign(new Error("Revision unavailable"), { status: 404 });
      return { revision: structuredClone({ ...revision, latest_version: latest(id) }) };
    },
    async getKnowledgeCoverage() {
      const shared = revisions.filter((row) => !row.private && row.topics.some((tag) => tag.topic === "deal_workflow"));
      const workflow = shared.find((row) => row.kind === "workflow" && row.current);
      const missing = {
        version: nullable<number>(),
        steps: 0,
        gates: 0,
        no_instructions: empty<string>(),
        missing_templates: empty<string>(),
      };
      return {
        day: businessDay(),
        documents: 0,
        email_keys: 0,
        incomplete_email: empty(),
        topics: [
          {
            topic: "deal_workflow",
            label: "Deal workflow",
            live: shared.filter((row) => row.current).length,
            reference: 0,
            expired: 0,
            unreviewed: shared.filter((row) => ["draft", "proposed"].includes(row.status)).length,
          },
        ],
        branches: [
          {
            ...missing,
            deal_kind: "lease",
            selector: "standard",
            version: workflow?.version ?? null,
            steps: workflow?.steps.length ?? 0,
            no_instructions: workflow?.steps.map((step) => step.label) ?? [],
          },
          { ...missing, deal_kind: "lease", selector: "renewal" },
          { ...missing, deal_kind: "purchase", selector: "standard" },
          { ...missing, deal_kind: "other", selector: "fallback" },
        ],
      };
    },
    async rehearseKnowledgeManifest(manifest: KnowledgeManifest) {
      return manifestPlan(manifest, false);
    },
    async importKnowledgeManifest(manifest: KnowledgeManifest) {
      return manifestPlan(manifest, true);
    },
    async getStaleKnowledge() {
      return {
        revisions: structuredClone(revisions.filter((row) => visible(row) && row.current && row.stale_reasons.length)),
        town_confirmations: [structuredClone(exampleTown.knowledge_review)],
      };
    },
    async getTownConfirmation(id: string) {
      if (exampleTown.item_id !== `town_confirmation:${id}`) {
        throw Object.assign(new Error("Town confirmation unavailable"), { status: 404 });
      }
      return structuredClone(exampleTown);
    },
    async decideKnowledge(
      item: string,
      version: number,
      {
        decision,
        effective_on,
        last_checked_on,
      }: { decision: KnowledgeDecisionKey; effective_on?: string | null; last_checked_on?: string | null },
    ) {
      const row = exact(item, version);
      const [from, to] = decisions[decision];
      if (!row || row.version !== latest(item) || row.status !== from) throw fixtureConflict();
      if (
        (decision === "submit" && row.kind === "lesson") ||
        (decision === "reference" && row.kind !== "lesson") ||
        (decision === "retire" && row.kind === "workflow")
      ) {
        throw fixtureConflict();
      }
      row.status = to;
      if (to === "approved" || to === "retired") {
        revisions
          .filter((candidate) => candidate.item_id === item)
          .forEach((candidate) => {
            candidate.current = false;
          });
        Object.assign(row, {
          effective_on: effective_on ?? null,
          last_checked_on: last_checked_on ?? null,
          approved_by: actor,
          approved_at: "2026-11-21T15:00:00Z",
          current: to === "approved",
        });
      }
      save();
      return { item_id: item, version, status: to };
    },
    async saveKnowledgeDraft(
      item: string | null | undefined,
      {
        kind,
        version,
        revision,
        sources,
        scopes,
        topics,
        steps,
      }: {
        kind?: string;
        version?: number;
        revision: Partial<Omit<KnowledgeRevision, "amount" | "upper_amount" | "denominator">> & {
          amount?: string | number | null;
          upper_amount?: string | number | null;
          denominator?: string | number | null;
        };
        sources: Partial<KnowledgeSource>[];
        scopes: Partial<KnowledgeScope>[];
        topics: string[];
        steps?: KnowledgeStep[];
      },
    ) {
      const previous = item && version !== undefined ? exact(item, version) : undefined;
      if (item && (!previous || version !== latest(item) || previous.status === "proposed")) throw fixtureConflict();
      if (item && previous && (previous.kind === "workflow") !== Array.isArray(steps)) {
        throw Object.assign(new Error("Invalid steps"), { status: 400 });
      }
      const next: KnowledgeRevision = {
        ...exampleRate,
        notes: null,
        measure: null,
        unit: null,
        age_band: null,
        vendor_party_id: null,
        loan_program: null,
        expires_on: null,
        kind: previous ? previous.kind : (kind ?? exampleRate.kind),
        ...revision,
        item_id: item || uuidv4(),
        version: previous && version !== undefined ? version + 1 : 1,
        amount: revision.amount == null ? null : String(revision.amount),
        upper_amount: revision.upper_amount == null ? null : String(revision.upper_amount),
        denominator: revision.denominator == null ? null : String(revision.denominator),
        status: "draft",
        current: false,
        changed_by: actor,
        private: previous?.private ?? false,
        sources: sources.map((source) => ({
          id: uuidv4(),
          locator: null,
          observed_on: null,
          document_id: null,
          activity_id: null,
          deal_id: null,
          ...source,
        })),
        scopes: scopes.map((scope) => ({
          id: uuidv4(),
          deal_kind: null,
          practice_type: null,
          practice_stage: null,
          market_id: null,
          market_city: null,
          client_party_id: null,
          deal_id: null,
          workflow_id: null,
          todo_key: null,
          ...scope,
        })),
        topics: topics.map((topic) => ({ topic })),
        steps: steps ?? [],
      };
      revisions = [...revisions, next];
      save();
      return { item_id: next.item_id, version: next.version };
    },
    async getFixtureLoanPrograms(vendor: string) {
      if (vendor !== EXAMPLE_LENDER) return null;
      return {
        deals_chosen: 3,
        deals_closed: 2,
        programs: exampleTerms.map((loan_program) => ({
          loan_program,
          terms: revisions
            .filter((row) => row.current && row.vendor_party_id === vendor && row.loan_program === loan_program)
            .map(
              ({
                item_id,
                version,
                title,
                measure,
                unit,
                amount,
                upper_amount,
                effective_on,
                last_checked_on,
                expires_on,
                sources,
              }) => ({
                item_id,
                version,
                title,
                measure,
                unit,
                amount,
                upper_amount,
                effective_on,
                last_checked_on,
                expires_on,
                sources,
              }),
            ),
        })),
      };
    },
  };
  return { workflowDeal, client };
}

const IDEM_TTL_MS = 60 * 60 * 1000;
/** The cells patch-deal-field bases on; mirrors the record layer's DEAL_ROOM_FIELDS. */
const BASED_FIELDS: readonly string[] = ["phase", "owner", "next_date", "operating_state"];

export type FixtureEmailAction = {
  id: string;
  description: string;
  due_on: string | null;
  owner: string;
  status: string;
  hold_until: string | null;
  completed_at?: string;
  outcome?: string;
};

export type FixtureDealItemBullet = {
  date: string;
  kind: string;
  text: string;
};

export type FixtureDealItem = {
  id: string;
  title: string;
  due_on: string | null;
  status: string;
  bullets: FixtureDealItemBullet[];
  source_ref: string;
};

export type FixtureDeal = {
  id: string;
  name: string;
  phase: string;
  owner: string | null;
  next_step: string | null;
  next_date: string | null;
  version: number;
  operating_state?: string;
  parking_reason?: string | null;
  parking_note?: string | null;
  parked_at?: string | null;
  parked_by?: string | null;
  prospect_engagement_status?: string;
  client_version?: number;
  outcome?: string | null;
  closed_on?: string | null;
  invoiced_on?: string | null;
  won_value?: number | null;
  closed_value?: number | null;
  phase_started_on?: Record<string, string>;
  last_touch?: string | null;
  workspace_kind?: string;
  account_client_id?: string | null;
  account_client_ref?: string | null;
  account_name?: string | null;
  account_owner?: string | null;
  client_id?: string | null;
  client_kind?: FixtureLocation["kind"];
  client_ref?: string | null;
  client_name?: string | null;
  client_status?: string | null;
  market?: string | null;
  market_agent?: string | null;
  reason?: string;
  segment?: string | null;
  type?: string | null;
  attention?: unknown;
  client_portal_url?: string | null;
  items?: FixtureDealItem[];
  email_actions?: FixtureEmailAction[];
  [field: string]: unknown;
};

type FixtureAccount = { id: string; ref: string; name: string; owner: string; version: number };
type FixtureLocation = { id: string; name: string; kind: "company" | "person" };
type FixtureNextStep = {
  id: string;
  owner: string | null;
  description: string;
  due_on: string | null;
  status: "open";
  change_id: number;
};

export type FixtureEvent = {
  id: string;
  recorded_at: string;
  actor: string;
  verb: string;
  subject_type: string;
  subject_id: string;
  field: string | null;
  old_value: unknown;
  new_value: unknown;
  change_reason: string | null;
  automatic: boolean;
  evidence_date: string | null;
  [field: string]: unknown;
};

type ThreadEntry = {
  id: string;
  kind?: string;
  actor?: string;
  text?: string;
  at?: string;
  created_at?: string;
  recorded_at?: string;
  [field: string]: unknown;
};

type HistoryEntry = {
  id: string;
  actor: string;
  summary: string;
  kind?: string;
  recorded_at: string;
  [field: string]: unknown;
};

type LeaseEntry = {
  actor: string;
  deal_id: string;
  field: string;
  expires_at: string;
};

type IdemEntry = {
  at: number;
  result: unknown;
};

type ConflictSide = {
  actor: string;
  value: unknown;
  event_id: string | null;
};

type ConflictEntry = {
  conflict_id: string;
  deal: string;
  field: string;
  a: ConflictSide;
  b: ConflictSide;
  pending_value: unknown;
  pending_actor: string;
  verb?: string | undefined;
};

type CriticalDateEntry = {
  id: string;
  kind: string;
  label?: string;
  due_on: string;
  date?: string;
  source?: string;
  [field: string]: unknown;
};

export type FixtureSeed = {
  deals: Record<string, unknown>[];
  seed_events?: FixtureEvent[];
  threads?: Record<string, ThreadEntry[]>;
  history?: Record<string, HistoryEntry[]>;
  critical_dates?: Record<string, CriticalDateEntry[]>;
  actors?: { self?: string; partner?: string };
  last_call_at?: string;
  as_of?: string;
  notifications?: FixtureNotification[];
  notification_preference?: {
    exists?: boolean;
    device_opt_in?: boolean;
    quiet_hours_start?: string | null;
    quiet_hours_end?: string | null;
    timezone?: string;
    version?: number;
  };
  ranked_home?: { items?: unknown[] };
  calendar?: { state: string; [key: string]: unknown };
  [field: string]: unknown;
};

type FixtureNotificationDelivery = {
  state?: string;
  [field: string]: unknown;
};

type FixtureNotification = {
  id: string;
  created_at?: string;
  read_at?: string | null;
  delivery?: FixtureNotificationDelivery[];
  [field: string]: unknown;
};

export type FixtureDealStore = {
  deals: Map<string, FixtureDeal>;
  accounts: Map<string, FixtureAccount>;
  nextSteps: Map<string, FixtureNextStep[]>;
  threads: Map<string, ThreadEntry[]>;
  history: Map<string, HistoryEntry[]>;
  events: FixtureEvent[];
  leases: Map<string, LeaseEntry>;
  idem: Map<string, IdemEntry>;
  conflicts: Map<string, ConflictEntry>;
  criticalDates: Map<string, CriticalDateEntry[]>;
  lastFieldEvent: Map<string, string>;
  seq: number;
  conflictSeq: number;
  noteSeq: number;
  criticalDateSeq: number;
  histSeq: number;
};

export function createFixtureDealStore(seed: FixtureSeed): FixtureDealStore {
  const events: FixtureEvent[] = structuredClone(seed.seed_events || []).sort((a, b) =>
    a.recorded_at.localeCompare(b.recorded_at),
  );
  return {
    accounts: new Map(),
    nextSteps: new Map(),
    deals: new Map(
      seed.deals.map((raw) => {
        const cloned = structuredClone(raw);
        const deal: FixtureDeal = {
          id: String(cloned.id ?? ""),
          name: String(cloned.name ?? ""),
          phase: String(cloned.phase ?? "On Deck"),
          owner: typeof cloned.owner === "string" ? cloned.owner : null,
          next_step: typeof cloned.next_step === "string" ? cloned.next_step : null,
          next_date: typeof cloned.next_date === "string" ? cloned.next_date : null,
          operating_state: "active",
          parking_reason: null,
          parking_note: null,
          parked_at: null,
          parked_by: null,
          version: 1,
          prospect_engagement_status: "active",
          client_version: 1,
          outcome: null,
          closed_on: null,
          won_value: null,
          phase_started_on: {},
          ...cloned,
        };
        return [deal.id, deal];
      }),
    ),
    threads: new Map(Object.entries(structuredClone(seed.threads || {}))),
    history: new Map(Object.entries(structuredClone(seed.history || {}))),
    events,
    leases: new Map(),
    idem: new Map(),
    conflicts: new Map(),
    criticalDates: new Map(Object.entries(structuredClone(seed.critical_dates || {}))),
    lastFieldEvent: new Map(events.filter((e) => e.field).map((e) => [`${e.subject_id}|${e.field}`, e.id])),
    seq: events.length + 1,
    conflictSeq: 1,
    noteSeq: 1,
    criticalDateSeq: 1,
    histSeq: 1,
  };
}

const VERSION_CONFLICT = "version_conflict";

type CallOutcomeEntry = {
  session_id: string;
  reviewed?: boolean;
  applied: { candidate_id: string; undone_at?: string | null; [field: string]: unknown }[];
  [field: string]: unknown;
};

export type FixtureClientOptions = {
  seedUrl?: string | undefined;
  emailReplyDrafts?: boolean | undefined;
  emailFilingProposals?: boolean | undefined;
  emailNonDealProposals?: boolean | undefined;
  selfActor?: string | undefined;
  scheduleNow?: number | undefined;
  dealStore?: FixtureDealStore | undefined;
  today?: (() => string) | undefined;
  outage?: string | undefined;
  callOutcomes?: CallOutcomeEntry[] | undefined;
  invoiceEntries?: readonly InvoiceEntry[] | undefined;
  docContext?: boolean | undefined;
};

type FixtureLoop = {
  kind: string;
  domain: string;
  status: string;
  owner: string;
  marker: string;
  number: string;
  title: string;
  due_on: string | null;
  blocker_class: string | null;
  blocker_detail: string | null;
  joint_owner: boolean;
  version: number;
  since_text: string;
};

type ConfirmProposal = {
  id: string;
  label: string;
  deal_id: string;
  verb: string;
  args: Record<string, unknown>;
};

type ReviewSessionItem = {
  deal: string;
  disposition: string;
  note: string | null;
};

type ReviewSession = {
  session_id: string;
  workspace_kind: string;
  account_client_id: string | null;
  started_at: string;
  ended_at?: string;
  status: string;
  items: ReviewSessionItem[];
};

type DocGrant = {
  grantee_actor: string;
  granted_at: string;
  granted_by_actor: string;
  revoked_at: string | null;
};

type DocTurn = {
  sequence: number;
  role: string;
  body: string;
  msg_id: string;
  origin_channel: string;
  origin_actor: string;
  at: string;
  answer_blocks?: unknown[];
};

type DocConversationRow = {
  id: string;
  title: string;
  pinned_at: string | null;
  archived_at: string | null;
  version: number;
  created_by: string;
  visibility: "shared" | "private";
  turns: DocTurn[];
  grants: DocGrant[];
};

type CommissionShare = {
  id?: string;
  party_id: string;
  name?: string;
  kind: string;
  share: string | number;
};

type CommissionRecord = {
  base_version: number;
  fee_rate: string | number | null;
  expected: string | null;
  gross?: string | number | null;
  shares: CommissionShare[];
  [field: string]: unknown;
};

type OperatingStateValue = {
  state: string;
  reason?: string | null;
  note?: string | null;
};

function isOperatingStateValue(value: unknown): value is OperatingStateValue {
  return (
    typeof value === "object" && value !== null && "state" in value && typeof Reflect.get(value, "state") === "string"
  );
}

export async function createFixtureClient(opts: FixtureClientOptions = {}) {
  let dealDocuments: Promise<DealDocumentsFixture> | undefined;
  const dealDocumentsFixture = () =>
    (dealDocuments ||= import("../fixtures/deal-documents.ts").then((module) => module.createDealDocumentsFixture()));
  const seedUrl =
    opts.seedUrl ||
    new URL(
      import.meta.url.includes("/src/ui/js/") ? "../../../data/board-seed.json" : "../data/board-seed.json",
      import.meta.url,
    ).href;
  const seed = await fetch(seedUrl).then(async (r): Promise<FixtureSeed> => {
    if (!r.ok) throw new Error(`fixture seed failed: ${r.status}`);
    const body: unknown = await r.json();
    if (!isRecord(body) || !Array.isArray(body.deals)) throw new Error("fixture seed missing deals");
    // Seed JSON is validated above to hold a deals array matching FixtureSeed.
    return body as FixtureSeed;
  });

  const selfActor = opts.selfActor || seed.actors?.self || "joe";
  const partnerActor = seed.actors?.partner || "dell";

  const splitStorageKey = "doctorcre.fixture.commission-splits";
  const exampleBrokerage = { party_id: "00000000-0000-4000-8000-000000000011", name: "Example Grove Realty" };
  const rawSplits: unknown = JSON.parse(globalThis.sessionStorage?.getItem(splitStorageKey) ?? "null");
  // Persisted fixture splits in sessionStorage come from saveCommissionSplits().
  const storedSplits = (Array.isArray(rawSplits) ? rawSplits : null) as PartnerSplit[] | null;
  const splitPlans: PartnerSplit[] = storedSplits ?? [
    {
      user: "joe",
      partner_user: "dell",
      partner_share: "0.25",
      brokerage: exampleBrokerage,
      tiers: [
        { from_volume: "0", agent_share: "0.55" },
        { from_volume: null, agent_share: "0.65" },
      ],
      closed_volume: "1234.50",
      next_agent_share: "0.55",
      base_version: 1,
    },
    {
      user: "dell",
      partner_user: "joe",
      partner_share: "0.25",
      brokerage: exampleBrokerage,
      tiers: [{ from_volume: "0", agent_share: "0.65" }],
      closed_volume: "0.00",
      next_agent_share: "0.65",
      base_version: 1,
    },
  ];

  const dealStore = opts.dealStore || createFixtureDealStore(seed);
  const {
    deals,
    accounts,
    nextSteps,
    threads,
    history,
    events,
    leases,
    idem,
    conflicts,
    criticalDates,
    lastFieldEvent,
  } = dealStore;
  const fixtureAccountId = "demo-account-001";
  if (!accounts.has(fixtureAccountId)) {
    accounts.set(fixtureAccountId, {
      id: fixtureAccountId,
      ref: "DEMO-ACCOUNT-001",
      name: "Demo National Practice",
      owner: "dell",
      version: 1,
    });
  }
  const marketAgents = ["Alex Morgan", "Taylor Reed", "Jordan Lee"];
  if (!opts.dealStore) {
    // Demonstrate that Salesforce-shaped records are not automatically active
    // transactions. These are fixture-only examples; production is never
    // changed from a name match.
    for (const id of ["d06", "d07", "d08"]) {
      const deal = deals.get(id);
      if (deal) {
        Object.assign(deal, {
          operating_state: "parked",
          parking_reason: "other",
          parking_note: "No reason given yet",
          parked_at: "2026-08-10T12:00:00Z",
          parked_by: "joe",
        });
      }
    }
    // Keep the local demo representative of the production information model:
    // one national-account portfolio, many market deals, no duplicate deal rows.
    [...deals.values()].slice(0, 5).forEach((d, index) => {
      Object.assign(d, {
        workspace_kind: "national_account",
        account_client_id: fixtureAccountId,
        account_client_ref: "DEMO-ACCOUNT-001",
        account_name: "Demo National Practice",
        account_owner: "dell",
        client_id: d.client_id || `demo-location-${d.id}`,
        client_ref: `DEMO-CLIENT-${String(index + 1).padStart(3, "0")}`,
        client_name: d.name,
        market_agent: index < 3 ? (marketAgents[index] ?? null) : null,
      });
    });
    [...deals.values()].slice(5).forEach((d) => {
      Object.assign(d, {
        workspace_kind: "team",
        account_client_id: null,
        account_name: null,
        client_ref: d.client_ref || null,
        client_name: d.client_name || d.name,
      });
    });
  }

  const extraParticipants = new Map<string, { role: string; name: string; party_id: string }[]>([
    [
      "d01",
      [
        { role: "client_contact", name: "Dr. Dana Ortiz", party_id: "demo-party-101" },
        { role: "referring_agent", name: "Sam Rivera", party_id: "demo-party-102" },
        { role: "listing_side", name: "Casey Nguyen · Demo Realty", party_id: "demo-party-103" },
      ],
    ],
  ]);
  const people = new Map<string, string>([
    ...marketAgents.map((name, index): [string, string] => [`demo-agent-${index + 1}`, name]),
    ...[...extraParticipants.values()].flat().map(({ party_id, name }): [string, string] => [party_id, name]),
  ]);
  const marketNames = new Set([...deals.values()].flatMap(({ market }) => (market ? [market] : [])));
  const markets = new Map([...marketNames].map((name, index): [string, string] => [`demo-market-${index + 1}`, name]));
  function fixtureLocations(accountId?: string): Map<string, FixtureLocation> {
    const locations = new Map<string, FixtureLocation>();
    for (const deal of deals.values()) {
      if (deal.client_id && deal.client_name && (!accountId || deal.account_client_id === accountId)) {
        locations.set(deal.client_id, {
          id: deal.client_id,
          name: deal.client_name,
          kind: deal.client_kind ?? "company",
        });
      }
    }
    return locations;
  }

  const loop = (row: Partial<FixtureLoop> & { number: string; title: string }): FixtureLoop => ({
    kind: "open_loop",
    domain: "business",
    status: "open",
    owner: "joe",
    marker: "none",
    due_on: null,
    blocker_class: null,
    blocker_detail: null,
    joint_owner: false,
    version: 1,
    since_text: "open 3 days",
    ...row,
  });
  const loops: FixtureLoop[] = [
    loop({
      number: "201",
      title: "Demo Gulf Breeze Dental: send the LOI redline to landlord counsel",
      owner: "joe",
      blocker_class: "human_only",
      blocker_detail: "Joe does this personally: send the LOI redline to landlord counsel",
    }),
    loop({
      number: "202",
      title: "Demo Navarre Ortho: assemble the information request for the practice CPA",
      owner: "joe",
      marker: "dated",
      due_on: "2026-09-15",
      blocker_class: "human_only",
      blocker_detail: "Joe does this personally: assemble the information request",
    }),
    loop({
      number: "203",
      title: "Demo Milton Family Care: refresh the property search",
      owner: "dell",
      marker: "bell",
      blocker_class: "human_only",
      blocker_detail: "Dell does this personally: refresh the property search",
    }),
    loop({
      number: "204",
      title: "Demo Pace Pediatrics: confirm the survey window",
      owner: "dell",
      blocker_class: "counterparty",
      blocker_detail: "Demo Coastal Surveying has not offered a window since Monday",
    }),
    loop({
      number: "205",
      title: "Demo Crestview Derm: read the landlord counter when it lands",
      owner: "joe",
      blocker_class: "external_event",
      blocker_detail: "The landlord counter has not been delivered yet",
    }),
    loop({
      number: "206",
      title: "Demo tenant-rep packet: regenerate the market comparison",
      owner: "claude",
      blocker_class: "capability",
      blocker_detail: "The comparison rebuild is queued behind the market refresh",
    }),
    loop({
      kind: "team_loop",
      number: "207",
      title: "Demo Regional Health Summit: research the exhibitor list and pricing",
      owner: "dell",
    }),
    loop({
      kind: "team_loop",
      number: "201",
      title: "Demo Gulf Breeze Dental: agree the shared close checklist",
      owner: "joe",
    }),
    loop({
      kind: "team_loop",
      number: "208",
      title: "Demo partnership: reconcile the quarterly referral list",
      owner: "joe",
      joint_owner: true,
    }),
  ];

  const partnerLabel = (owner: string) => (owner === "joe" ? "Joe" : owner === "dell" ? "Dell" : String(owner));
  const boardRow = (row: FixtureLoop) => ({
    number: row.number,
    kind: row.kind,
    domain: row.domain,
    status: row.status,
    owner: row.owner,
    marker: row.marker,
    title: row.title,
    label: row.owner === "claude" ? "system" : partnerLabel(row.owner),
    joint_owner: row.joint_owner === true,
    blocker_class: row.blocker_class,
    blocker_detail: row.blocker_detail,
    since_text: row.since_text,
    due_on: row.due_on,
    version: row.version,
  });

  function guardVersion(row: { version: number }, baseVersion: unknown) {
    if (baseVersion === undefined || baseVersion === null) {
      const error: FixtureError = new Error("fixture update-loop refused: missing_base_version");
      error.payload = { error: "missing_base_version", hint: "Re-read the record and send the version it holds now." };
      throw error;
    }
    if (Number(baseVersion) !== Number(row.version)) {
      const error: FixtureError = new Error("fixture update-loop refused: version_conflict");
      error.payload = {
        error: VERSION_CONFLICT,
        hint: "The record changed since you read it. Re-open it and decide from what it holds now.",
      };
      throw error;
    }
  }

  let pendingConfirms: ConfirmProposal[] = [];
  const callOutcomes: CallOutcomeEntry[] = structuredClone(opts.callOutcomes || []);

  let lastCallAt = seed.last_call_at || "2026-08-07T16:00:00Z";
  const asOf = seed.as_of || "2026-08-08";
  let confirmSeq = 1;
  let reviewSeq = 1;
  const reviewSessions = new Map<string, ReviewSession>();

  function nowIso() {
    return new Date().toISOString();
  }

  function nextEventId() {
    return `e-${String(dealStore.seq++).padStart(4, "0")}`;
  }

  function actorLabel(a: string | null | undefined) {
    if (a === "joe") return "Joe";
    if (a === "dell") return "Dell";
    return a ?? "";
  }

  function ensureThread(dealId: string): ThreadEntry[] {
    let list = threads.get(dealId);
    if (!list) {
      list = [];
      threads.set(dealId, list);
    }
    return list;
  }

  function ensureHistory(dealId: string): HistoryEntry[] {
    let list = history.get(dealId);
    if (!list) {
      list = [];
      history.set(dealId, list);
    }
    return list;
  }

  function pushHistory(dealId: string, actor: string, summary: string, at?: string, kind = "note") {
    const h: HistoryEntry = {
      id: `h-${dealStore.histSeq++}`,
      actor,
      summary,
      kind,
      recorded_at: at || nowIso(),
    };
    ensureHistory(dealId).unshift(h);
    return h;
  }

  function pushEvent(partial: {
    actor?: string;
    verb: string;
    subject_type?: string;
    subject_id: string;
    field?: string | null;
    old_value?: unknown;
    new_value?: unknown;
    change_reason?: string | null;
    automatic?: boolean;
    evidence_date?: string | null;
  }): FixtureEvent {
    const e: FixtureEvent = {
      id: nextEventId(),
      recorded_at: nowIso(),
      actor: partial.actor || selfActor,
      verb: partial.verb,
      subject_type: partial.subject_type || "deal",
      subject_id: partial.subject_id,
      field: partial.field ?? null,
      old_value: partial.old_value ?? null,
      new_value: partial.new_value ?? null,
      change_reason: partial.change_reason ?? null,
      automatic: partial.automatic ?? false,
      evidence_date: partial.evidence_date ?? null,
    };
    events.push(e);
    if (e.field) lastFieldEvent.set(`${e.subject_id}|${e.field}`, e.id);
    return e;
  }

  function phaseChangeFor(id: string) {
    const e = [...events].reverse().find((ev) => ev.subject_id === id && ev.field === "phase");
    return e
      ? {
          event_id: e.id,
          prior_phase: e.old_value,
          phase: e.new_value,
          automatic: e.automatic === true && e.verb !== "revert-deal-field",
          reason: e.change_reason,
          evidence_date: e.evidence_date,
          recorded_at: e.recorded_at,
        }
      : null;
  }

  /**
   * The latest committed event for each editable cell of one deal, as the board
   * read returns it. Built from the same event log the conflict check consults,
   * so what a caller sends back as base_event_id is what this client will compare.
   */
  function fieldBaseFor(dealId: string) {
    const base: Record<string, { id: string; recorded_at: string }> = {};
    for (const e of events) {
      if (e.subject_type !== "deal" || e.subject_id !== dealId || !e.field) continue;
      if (!BASED_FIELDS.includes(e.field)) continue;
      base[e.field] = { id: e.id, recorded_at: e.recorded_at };
    }
    return base;
  }

  function cursorOf(list: FixtureEvent[]) {
    const last = list.at(-1);
    return last ? last.id : "0";
  }

  function eventsAfter(cursor: string | null | undefined) {
    if (!cursor || cursor === "0") return events.slice();
    const idx = events.findIndex((e) => e.id === cursor);
    if (idx < 0) return events.slice(); // unknown cursor: full replay (safe)
    return events.slice(idx + 1);
  }

  function pruneLeases() {
    const t = Date.now();
    for (const [k, v] of leases) {
      if (new Date(v.expires_at).getTime() <= t) leases.delete(k);
    }
  }

  function withIdem<T>(key: string | null | undefined, fn: () => T): T {
    if (!key) throw new Error("idempotency_key required");
    const hit = idem.get(key);
    // Cached results were stored by this exact withIdem call site for the same key.
    if (hit && Date.now() - hit.at < IDEM_TTL_MS) return structuredClone(hit.result) as T;
    const result = fn();
    idem.set(key, { at: Date.now(), result: structuredClone(result) });
    return result;
  }

  function getDealOrThrow(id: string): FixtureDeal {
    const d = deals.get(id);
    if (!d) throw new Error(`unknown deal ${id}`);
    return d;
  }

  const carriesSeen = (deal: FixtureDeal) => Boolean(deal.account_client_id);
  const dealSnapshot = (deal: FixtureDeal) => ({ ...deal, ...(carriesSeen(deal) && { seen: deal.version }) });

  function addDeal(
    {
      name,
      client: clientName,
      deal_type,
      phase,
      segment,
      market,
      lane,
      owner,
      notes,
      reason,
    }: {
      name?: string | null;
      client?: string | null;
      deal_type?: string | null;
      phase?: string | null;
      segment?: string | null;
      market?: string | null;
      lane?: string | null;
      owner?: string | null;
      notes?: string | null;
      reason?: string;
    },
    account?: FixtureAccount,
    location?: FixtureLocation,
    agent?: string,
  ) {
    const n = String(name || "").trim();
    if (!n) throw new Error("empty name");
    const initialPhase = phase || "On Deck";
    if (!PHASES.includes(initialPhase)) refuse("new-deal", "unknown_phase");
    const id = `d-new-${dealStore.seq++}`;
    const national = account ?? (lane === "national" ? accounts.get(fixtureAccountId) : undefined);
    const d: FixtureDeal = {
      id,
      version: 1,
      operating_state: "active",
      name: n,
      type: deal_type || "Other",
      phase: initialPhase,
      owner: owner || selfActor,
      attention: null,
      last_touch: nowIso().slice(0, 10),
      next_step: "",
      next_date: null,
      segment: segment || null,
      market: market || null,
      client_ref: location?.id ?? (clientName || "C-demo"),
      client_name: location?.name ?? (clientName || n),
      workspace_kind: national ? "national_account" : "team",
      account_client_id: national?.id ?? null,
      account_name: national?.name ?? null,
      ...(national && { account_owner: national.owner, account_client_ref: national.ref }),
      ...(location && { client_id: location.id, client_kind: location.kind, market_agent: agent ?? null }),
      ...(reason && { reason }),
    };
    deals.set(id, d);
    if (notes) {
      threads.set(id, [{ id: `note-${dealStore.seq++}`, kind: "note", actor: selfActor, text: notes, at: nowIso() }]);
    }
    const e = pushEvent({
      actor: selfActor,
      verb: "create-deal",
      subject_id: id,
      field: null,
      old_value: null,
      new_value: n,
    });
    pushHistory(id, selfActor, "created from the board", e.recorded_at);
    return { status: "ok", event: e, deal: dealSnapshot(d) };
  }

  function applyFieldWrite({
    deal,
    field,
    value,
    base_event_id,
    actor,
    verb,
    change_reason,
  }: {
    deal: string;
    field: string;
    value: unknown;
    base_event_id?: string | null | undefined;
    actor: string;
    verb?: string;
    change_reason?: string | null | undefined;
  }) {
    const d = getDealOrThrow(deal);
    const key = `${deal}|${field}`;
    const last = lastFieldEvent.get(key) || null;
    const base = base_event_id === undefined ? null : base_event_id;
    if (last !== base) {
      const conflict_id = `c-${dealStore.conflictSeq++}`;
      const payload = {
        conflict_id,
        deal,
        field,
        a: { actor: "server", value: d[field], event_id: last },
        b: { actor, value, event_id: null },
      };
      conflicts.set(conflict_id, { ...payload, pending_value: value, pending_actor: actor, verb });
      return { status: "conflict" as const, conflict: payload };
    }

    const old =
      field === "operating_state"
        ? { state: d.operating_state, reason: d.parking_reason, note: d.parking_note }
        : d[field];
    if (field === "owner") d.owner = typeof value === "string" && value ? value : null;
    else if (field === "phase") {
      if (typeof value !== "string" || !PHASES.includes(value)) throw new Error(`bad phase ${String(value)}`);
      d.phase = value;
    } else if (field === "next_date") d.next_date = typeof value === "string" && value ? value : null;
    else if (field === "next_step") d.next_step = typeof value === "string" ? value : "";
    else if (field === "operating_state") {
      if (!isOperatingStateValue(value) || !["active", "parked"].includes(value.state)) {
        throw new Error("bad operating state");
      }
      if (
        value.state === "parked" &&
        (!value.reason || !["prospect_never_active", "client_paused", "other"].includes(value.reason))
      ) {
        throw new Error("parking reason required");
      }
      d.operating_state = value.state;
      d.parking_reason = value.state === "parked" ? (value.reason ?? null) : null;
      d.parking_note = value.state === "parked" ? String(value.note || "").trim() || null : null;
      d.parked_at = value.state === "parked" ? nowIso() : null;
      d.parked_by = value.state === "parked" ? actor : null;
    } else throw new Error(`unknown field ${field}`);

    if (d.account_client_id || verb === "set-lead") d.version += 1;
    if (field !== "operating_state") d.last_touch = nowIso().slice(0, 10);
    const e = pushEvent({
      actor,
      verb: verb || "patch-deal-field",
      subject_id: deal,
      field,
      old_value: old ?? null,
      new_value: value ?? null,
      change_reason: change_reason ?? null,
    });
    pushHistory(
      deal,
      actor,
      `${field} ${String(old ?? "(empty)")} to ${String(value ?? "(empty)")}`,
      e.recorded_at,
      "field_edit",
    );
    return { status: "ok" as const, event: e, event_id: e.id, event_recorded_at: e.recorded_at };
  }

  /** `deal_outcome_check`, spelled the way the database spells it. */
  const DEAL_OUTCOMES: readonly string[] = ["won", "lost", "paused"];
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  function refuse(verb: string, code: string, extra: Record<string, unknown> = {}, status?: number): never {
    const error: FixtureError = new Error(`fixture ${verb} refused: ${code}`);
    if (status !== undefined) error.status = status;
    error.payload = { error: code, ...extra };
    throw error;
  }
  function guardSeen(verb: string, row: { version: number }, seen: number | undefined) {
    if (seen !== row.version) refuse(verb, VERSION_CONFLICT, { current_version: row.version }, 409);
  }
  function guardDealSeen(verb: string, deal: FixtureDeal, seen: number) {
    if (carriesSeen(deal)) guardSeen(verb, deal, seen);
  }

  const SESSION_WITH_DISPATCH = "55555555-5555-4555-8555-555555555555";

  const DISPATCH_WITH_EVENTS = {
    ok: true,
    session_id: "55555555-5555-4555-8555-555555555555",
    parent_session_id: "11111111-1111-4111-8111-111111111111",
    permission_filtered: false,
    total_seen: 4,
    total_returned: 4,
    more: true,
    next_cursor: "synthetic-cursor-2",
    received: "2026-09-18T12:02:00+00:00",
    acknowledged: "2026-09-18T12:03:00+00:00",
    stage_unavailable_reason: null,
    events: [
      {
        event_id: "ev-2",
        at: "2026-09-18T12:05:00+00:00",
        stage: "acted",
        stage_evidence: "a room turn recorded the seat acting on the dispatch",
        rationale: "the builder seat took the slice",
        from_seat: "orchestrator",
        to_seat: "builder",
        sponsor: "joe",
        room_id: "model-room",
        session_id: "55555555-5555-4555-8555-555555555555",
        parent_session_id: "11111111-1111-4111-8111-111111111111",
        attempt_ref: "WR-000117#3",
        superseded_by: null,
        work_request_ref: "WR-000117",
        link_source: null,
        dispatch_ref: null,
        stage_unavailable_reason: null,
      },
      {
        event_id: "ack-2",
        at: "2026-09-18T12:03:00+00:00",
        stage: "acknowledged",
        stage_evidence: "public.room_dispatch_ack id 12 for dispatch_ref 99999999-9999-4999-8999-999999999999",
        rationale: "the builder accepted the bounded assignment",
        from_seat: "orchestrator",
        to_seat: "builder",
        sponsor: "joe",
        room_id: "model-room",
        session_id: "55555555-5555-4555-8555-555555555555",
        parent_session_id: "11111111-1111-4111-8111-111111111111",
        attempt_ref: "WR-000117#3",
        superseded_by: null,
        work_request_ref: "WR-000117",
        link_source: "proved",
        dispatch_ref: "99999999-9999-4999-8999-999999999999",
        stage_unavailable_reason: null,
      },
      {
        event_id: "ack-1",
        at: "2026-09-18T12:02:00+00:00",
        stage: "received",
        stage_evidence: "public.room_dispatch_ack id 11 for dispatch_ref 99999999-9999-4999-8999-999999999999",
        rationale: "the builder desk received the assignment",
        from_seat: "orchestrator",
        to_seat: "builder",
        sponsor: "joe",
        room_id: "model-room",
        session_id: "55555555-5555-4555-8555-555555555555",
        parent_session_id: "11111111-1111-4111-8111-111111111111",
        attempt_ref: "WR-000117#3",
        superseded_by: null,
        work_request_ref: "WR-000117",
        link_source: "proved",
        dispatch_ref: "99999999-9999-4999-8999-999999999999",
        stage_unavailable_reason: null,
      },
      {
        event_id: "ev-1",
        at: "2026-09-18T12:00:00+00:00",
        stage: "sent",
        stage_evidence: "a room turn recorded the dispatch leaving the orchestrator",
        rationale: null,
        from_seat: "orchestrator",
        to_seat: null,
        sponsor: null,
        room_id: null,
        session_id: "55555555-5555-4555-8555-555555555555",
        parent_session_id: null,
        attempt_ref: null,
        superseded_by: "ev-2",
        work_request_ref: "WR-000117",
        link_source: "proved",
        dispatch_ref: "99999999-9999-4999-8999-999999999999",
        stage_unavailable_reason: null,
      },
    ],
  };

  /**
   * An empty answer. Production cannot distinguish an unknown id from a real
   * session with no visible dispatch events, so the UI never makes that claim.
   */
  const dispatchNoSpine = (sessionId: string) => ({
    ok: true,
    session_id: sessionId,
    parent_session_id: null,
    permission_filtered: false,
    total_seen: 0,
    total_returned: 0,
    more: false,
    next_cursor: null,
    received: null,
    acknowledged: null,
    stage_unavailable_reason: null,
    events: empty<(typeof DISPATCH_WITH_EVENTS.events)[number]>(),
  });

  const OUTCOME_CARD_ROWS = [
    {
      card_id: "card:doc-outcome:1",
      requested_outcome: "Confirm the LOI redline is ready for Joe's review",
      intent_kind: "recommendation",
      work_request_ref: "WR-000140",
      owner: "joe",
      controlled_phase: "in_progress",
      source_freshness: {
        state: "fresh",
        observed_at: "2026-09-23T15:00:00+00:00",
        source_ref: "work-request:WR-000140",
      },
      routing_state: "active",
      state_evidence: { observed_at: "2026-09-23T15:00:00+00:00", routing_source: "canonical_work_request" },
      job_id: { value: "job:1001", unavailable_reason: null },
      attempt_id: { value: "job-attempt:1001-1", unavailable_reason: null },
      canonical_session_id: { value: "66666666-6666-4666-8666-666666666666", unavailable_reason: null },
      native_task_id: { value: null, unavailable_reason: "no_authoritative_native_task_join" },
      next_check: { available: true, value: "2026-09-25T17:00:00+00:00", unavailable_reason: null },
      result: { available: false, value: null, unavailable_reason: "no_accepted_outcome" },
      session_entry: {
        available: false,
        target: null,
        capability: null,
        unavailable_reason: "host_available_but_native_task_unbound",
        fallback: { kind: "copy_session_id", value: "66666666-6666-4666-8666-666666666666" },
        auto_launch: false,
      },
    },
    {
      card_id: "card:doc-outcome:2",
      requested_outcome: "Submit the survey window follow-up",
      intent_kind: "submission",
      work_request_ref: "WR-000141",
      owner: "dell",
      controlled_phase: "claimed",
      source_freshness: {
        state: "fresh",
        observed_at: "2026-09-23T14:40:00+00:00",
        source_ref: "work-request:WR-000141",
      },
      routing_state: "queued",
      state_evidence: { observed_at: "2026-09-23T14:40:00+00:00", routing_source: "canonical_work_request" },
      job_id: { value: "job:1002", unavailable_reason: null },
      attempt_id: { value: null, unavailable_reason: "no_authoritative_attempt_join" },
      canonical_session_id: { value: null, unavailable_reason: null },
      native_task_id: { value: null, unavailable_reason: "no_authoritative_native_task_join" },
      next_check: { available: false, value: null, unavailable_reason: "no_proved_next_check" },
      result: { available: false, value: null, unavailable_reason: "no_accepted_outcome" },
      session_entry: {
        available: false,
        target: null,
        capability: null,
        unavailable_reason: "session_relation_unavailable",
        fallback: null,
        auto_launch: false,
      },
    },
    {
      card_id: "card:doc-outcome:3",
      requested_outcome: "Review the demo update",
      intent_kind: "submission",
      work_request_ref: "WR-000142",
      owner: "joe",
      controlled_phase: "confirmed_closed",
      source_freshness: {
        state: "stale",
        observed_at: "2026-09-20T09:00:00+00:00",
        source_ref: "work-request:WR-000142",
      },
      routing_state: "verified",
      state_evidence: { observed_at: "2026-09-20T09:00:00+00:00", routing_source: "canonical_work_request" },
      job_id: { value: "job:1003", unavailable_reason: null },
      attempt_id: { value: "job-attempt:1003-2", unavailable_reason: null },
      canonical_session_id: { value: "77777777-7777-4777-8777-777777777777", unavailable_reason: null },
      native_task_id: { value: null, unavailable_reason: "no_authoritative_native_task_join" },
      next_check: { available: false, value: null, unavailable_reason: "no_proved_next_check" },
      result: { available: true, value: "Receipt reconciled; migration record closed", unavailable_reason: null },
      session_entry: {
        available: false,
        target: null,
        capability: null,
        unavailable_reason: "host_unavailable",
        fallback: { kind: "copy_session_id", value: "77777777-7777-4777-8777-777777777777" },
        auto_launch: false,
      },
    },
    {
      card_id: "card:doc-outcome:4",
      requested_outcome: "Draft the vendor merge proposal",
      intent_kind: "recommendation",
      work_request_ref: "WR-000143",
      owner: null,
      controlled_phase: "blocked",
      source_freshness: {
        state: "stale",
        observed_at: "2026-09-18T09:00:00+00:00",
        source_ref: "work-request:WR-000143",
      },
      routing_state: "failed",
      state_evidence: { observed_at: "2026-09-18T09:00:00+00:00", routing_source: "canonical_work_request" },
      job_id: { value: "job:1004", unavailable_reason: null },
      attempt_id: { value: "job-attempt:1004-1", unavailable_reason: null },
      canonical_session_id: { value: null, unavailable_reason: null },
      native_task_id: { value: null, unavailable_reason: "no_authoritative_native_task_join" },
      next_check: { available: false, value: null, unavailable_reason: "no_proved_next_check" },
      result: { available: false, value: null, unavailable_reason: "no_accepted_outcome" },
      session_entry: {
        available: false,
        target: null,
        capability: null,
        unavailable_reason: "session_relation_unavailable",
        fallback: null,
        auto_launch: false,
      },
    },
  ];

  // C12 mirrors four queue events and five room turns, including null source_seq and JSON STATUS bodies.
  const QUEUE_EVENTS = [
    {
      v: 1,
      board: "carr-build",
      event_id: 1302,
      event: "created",
      task_id: "t_185f2c38",
      card: {
        title: "Fresh independent review of PR 832 exact corrected head",
        target: "deepseek",
        effective_model: "DeepSeek",
        status: "ready",
        priority: "P1",
        cap: "read",
        updated_at: "2026-09-01T04:08:15Z",
        source_seq: 9166,
      },
      summary: "Fresh independent review of PR 832 exact corrected head created.",
      projected_at: "2026-09-01T04:08:15Z",
    },
    {
      v: 1,
      board: "carr-build",
      event_id: 1301,
      event: "blocked",
      task_id: "t_4f0bead4",
      card: {
        title: "Repair cross-surface context handoff enforcement",
        target: "claude",
        effective_model: "claude",
        status: "blocked",
        priority: "P1",
        cap: "repo-write",
        updated_at: "2026-09-01T02:09:54Z",
        source_seq: 9001,
      },
      summary: "Repair cross-surface context handoff enforcement is blocked.",
      projected_at: "2026-09-01T02:09:54Z",
    },
    {
      v: 1,
      board: "carr-build",
      event_id: 1297,
      event: "review_requested",
      task_id: "t_a80efc8b",
      card: {
        title: "Fresh independent Opus 5 High review",
        target: "claude-desktop",
        effective_model: { id: "claude-opus-5-high", host: "desktop" },
        status: "review",
        priority: "P2",
        cap: "read",
        updated_at: "2026-08-31T22:41:10Z",
        source_seq: 8529,
      },
      summary: "Fresh independent Opus 5 High review is awaiting review.",
      projected_at: "2026-08-31T22:41:10Z",
    },
    {
      v: 1,
      board: "carr-build",
      event_id: 1290,
      event: "blocked",
      task_id: "t_3ca30a9e",
      card: {
        title: "Reconcile the production source of truth",
        target: "claude-desktop",
        effective_model: "Claude Opus 5 High (background to Desktop)",
        status: "blocked",
        priority: "P1",
        cap: "read",
        updated_at: "2026-08-30T18:02:00Z",
        source_seq: null,
      },
      summary: "Reconcile the production source of truth is blocked.",
      projected_at: "2026-08-30T18:02:00Z",
    },
  ];

  const ROOM_TURNS = [
    {
      seq: "6446",
      room_id: "model-room",
      at: "2026-08-28T13:48:34.449372+00:00",
      sponsor: "joe",
      seat: "sol",
      kind: "system",
      msg_id: "m-6446",
      origin_channel: "mcp",
      origin_actor: "codex",
      body: '{"event":"STATUS","task_id":"A01","exact_revision":"local-main:eb00add0"}',
    },
    {
      seq: "6461",
      room_id: "model-room",
      at: "2026-08-29T09:12:01.000000+00:00",
      sponsor: "joe",
      seat: "sol",
      kind: "system",
      msg_id: "m-6461",
      origin_channel: "mcp",
      origin_actor: "joe-local",
      body: "The reconciliation packet is registered and waiting on review.",
    },
    {
      seq: "6467",
      room_id: "model-room",
      at: "2026-08-30T11:40:22.000000+00:00",
      sponsor: "joe",
      seat: "hermes",
      kind: "turn",
      msg_id: "m-6467",
      origin_channel: "mcp",
      origin_actor: "joe-local",
      body: "Routing the review to the seat that already holds the branch.",
    },
    {
      seq: "6468",
      room_id: "model-room",
      at: "2026-08-30T11:55:09.000000+00:00",
      sponsor: "joe",
      seat: "sol",
      kind: "system",
      msg_id: "m-6468",
      origin_channel: "mcp",
      origin_actor: "joe-local",
      body: "Acknowledged in prose only; no acknowledgement column exists behind this.",
    },
    {
      seq: "6475",
      room_id: "model-room",
      at: "2026-09-01T04:08:19.914333+00:00",
      sponsor: "joe",
      seat: "sol",
      kind: "system",
      msg_id: "m-6475",
      origin_channel: "mcp",
      origin_actor: "joe-local",
      body: "The queue projection was last written here.",
    },
  ];

  const outage = opts.outage || null;
  const refuseIfOutage = (read: string, verb: string) => {
    if (outage !== read) return;
    const error: FixtureError = new Error(`fixture outage: ${verb} is unreachable`);
    error.status = 503;
    throw error;
  };
  // B12a mirrors producer severity, delivery and relative-link fields; acknowledgement changes only read_at.
  const notifications = (seed.notifications || []).map((row) => ({
    ...row,
    delivery: (row.delivery || []).map((entry) => ({ ...entry })),
  }));
  const clampLimit = (value: unknown) => {
    if (typeof value !== "number" || !Number.isInteger(value)) return 50;
    return Math.min(200, Math.max(1, value));
  };

  // 0527 defaults preserve the unsaved state. Quiet hours wrap midnight; unknown IANA zones are refused.
  const preference = {
    exists: seed.notification_preference?.exists === true,
    device_opt_in: seed.notification_preference?.device_opt_in === true,
    quiet_hours_start: seed.notification_preference?.quiet_hours_start ?? null,
    quiet_hours_end: seed.notification_preference?.quiet_hours_end ?? null,
    timezone: seed.notification_preference?.timezone || "UTC",
    version:
      typeof seed.notification_preference?.version === "number" &&
      Number.isInteger(seed.notification_preference.version)
        ? seed.notification_preference.version
        : 1,
  };
  const PREF_CLOCK = /^([01][0-9]|2[0-3]):([0-5][0-9])(?::[0-5][0-9])?$/;
  const knownTimezone = (name: unknown) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: String(name) });
      return true;
    } catch {
      return false;
    }
  };
  const localClock = (timezone: string) => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date());
    const hour = parts.find((part) => part.type === "hour")?.value || "00";
    const minute = parts.find((part) => part.type === "minute")?.value || "00";
    return `${hour === "24" ? "00" : hour}:${minute}`;
  };
  function quietNow() {
    if (!preference.quiet_hours_start || !preference.quiet_hours_end) return false;
    const start = String(preference.quiet_hours_start).slice(0, 5);
    const end = String(preference.quiet_hours_end).slice(0, 5);
    const now = localClock(knownTimezone(preference.timezone) ? preference.timezone : "UTC");
    return start <= end ? now >= start && now < end : now >= start || now < end;
  }
  const preferencePayload = () => ({
    ok: true,
    exists: preference.exists,
    device_opt_in: preference.device_opt_in === true,
    quiet_hours_start: preference.quiet_hours_start ?? null,
    quiet_hours_end: preference.quiet_hours_end ?? null,
    timezone: preference.timezone || "UTC",
    version: preference.version,
  });

  // V5-UX-B07 hides absent, invalid and unauthorized ids behind the same not-found answer.
  // Creator-only refusal stays distinct. Visibility counts actor-owned and unrevoked grants; titles are synthetic.
  const DOC_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const DOC_ACTORS = [seed.actors?.self || "joe", partnerActor];
  const docTurn = (sequence: number, role: string, body: string, at: string): DocTurn => ({
    sequence,
    role,
    body,
    msg_id: `demo-msg-${String(sequence).padStart(2, "0")}`,
    origin_channel: "app",
    origin_actor: role === "assistant" ? "doc" : "joe",
    at,
  });
  const docConversation = (row: {
    id: string;
    title: string;
    pinned_at?: string | null;
    archived_at?: string | null;
    version: number;
    created_by: string;
    visibility?: string;
    turns: DocTurn[];
    grants?: DocGrant[];
  }): DocConversationRow => ({
    id: row.id,
    title: row.title,
    pinned_at: row.pinned_at || null,
    archived_at: row.archived_at || null,
    version: row.version,
    created_by: row.created_by,
    // Visibility is stored independently of grants. Shared creation has zero grants (0523:75-78).
    visibility: row.visibility === "shared" ? "shared" : "private",
    turns: row.turns,
    grants: row.grants || [],
  });
  const DOC_PRIVATE = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
  const DOC_SHARED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02";
  const DOC_REVOKED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c03";
  const DOC_SHARED_NO_GRANT = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c04";
  const docPrivateTurn1Body = "Demo: the survey window and the demo tenant improvement allowance are both unresolved.";
  const docConversations = new Map<string, DocConversationRow>([
    [
      DOC_PRIVATE,
      docConversation({
        id: DOC_PRIVATE,
        title: "Demo — Gulf Breeze LOI and the survey window",
        version: 3,
        created_by: "joe",
        visibility: "private",
        turns: [
          docTurn(
            0,
            "human",
            "Demo: what is still open on the Gulf Breeze letter of intent?",
            "2026-09-10T13:05:00.000Z",
          ),
          {
            ...docTurn(1, "assistant", docPrivateTurn1Body, "2026-09-10T13:05:30.000Z"),
            answer_blocks: [
              {
                type: "table.v1",
                id: "comps",
                columns: [
                  { key: "deal", label: "Deal", type: "text" },
                  { key: "rent", label: "Proposed rent ($/SF/year)", type: "number" },
                ],
                rows: [
                  {
                    deal: { value: "Demo Gulf Breeze" },
                    rent: { value: 24, source: { record_id: "11111111-1111-4111-8111-111111111111" } },
                  },
                  {
                    deal: { value: "Demo Crestview" },
                    rent: { value: 0, source: { fact_id: "22222222-2222-4222-8222-222222222222", version: 1 } },
                  },
                ],
              },
            ],
          },
          docTurn(2, "human", "Demo: when does the survey window close?", "2026-09-10T13:07:00.000Z"),
          docTurn(
            3,
            "assistant",
            "Demo: the demo window closes thirty days after the demo effective date.",
            "2026-09-10T13:07:20.000Z",
          ),
          docTurn(
            4,
            "human",
            "Demo: the counterparty pasted <script>alert(1)</script> into the demo portal.",
            "2026-09-10T13:09:00.000Z",
          ),
          docTurn(
            5,
            "assistant",
            'Demo: recorded verbatim, including "><img onerror=alert(2) src=x>, and never executed.',
            "2026-09-10T13:09:40.000Z",
          ),
          docTurn(6, "human", "Demo: keep this one private for now.", "2026-09-10T13:12:00.000Z"),
        ],
        grants: [],
      }),
    ],
    [
      DOC_SHARED,
      docConversation({
        id: DOC_SHARED,
        title: "Demo — Crestview derm site search",
        version: 2,
        created_by: "joe",
        visibility: "shared",
        pinned_at: "2026-09-11T09:00:00.000Z",
        turns: [
          docTurn(
            0,
            "human",
            "Demo: which Crestview demo suites are still on the short list?",
            "2026-09-11T08:40:00.000Z",
          ),
          docTurn(
            1,
            "assistant",
            "Demo: three demo suites remain, and one demo landlord has not answered.",
            "2026-09-11T08:40:25.000Z",
          ),
          docTurn(2, "human", "Demo: share this one so the demo partner can read it.", "2026-09-11T08:45:00.000Z"),
          docTurn(
            3,
            "assistant",
            "Demo: sharing is a record-layer grant, and it is revocable.",
            "2026-09-11T08:45:30.000Z",
          ),
        ],
        grants: [
          {
            grantee_actor: partnerActor,
            granted_at: "2026-09-11T08:46:00.000Z",
            granted_by_actor: "joe",
            revoked_at: null,
          },
        ],
      }),
    ],
    [
      DOC_REVOKED,
      docConversation({
        id: DOC_REVOKED,
        title: "Demo — Coastal survey follow-up",
        version: 4,
        created_by: "joe",
        visibility: "private",
        archived_at: "2026-09-12T17:00:00.000Z",
        turns: [
          docTurn(0, "human", "Demo: has the demo surveyor answered yet?", "2026-09-12T15:10:00.000Z"),
          docTurn(1, "assistant", "Demo: no demo answer since Monday.", "2026-09-12T15:10:30.000Z"),
          docTurn(2, "human", "Demo: put it away, and take the demo partner back off it.", "2026-09-12T16:55:00.000Z"),
        ],
        grants: [
          {
            grantee_actor: partnerActor,
            granted_at: "2026-09-12T15:20:00.000Z",
            granted_by_actor: "joe",
            revoked_at: "2026-09-12T16:58:00.000Z",
          },
        ],
      }),
    ],
    // Shared creation inserts no grants; creator-or-unrevoked-grant still gates reads (0520:186-189).
    [
      DOC_SHARED_NO_GRANT,
      docConversation({
        id: DOC_SHARED_NO_GRANT,
        title: "Demo — Navarre imaging suite, shared at birth",
        version: 1,
        created_by: "joe",
        visibility: "shared",
        turns: [
          docTurn(
            0,
            "human",
            "Demo: start this one shared so I do not forget to share it.",
            "2026-09-13T10:00:00.000Z",
          ),
          docTurn(
            1,
            "assistant",
            "Demo: the header says shared; nobody holds a grant until you issue one.",
            "2026-09-13T10:00:20.000Z",
          ),
        ],
        grants: [],
      }),
    ],
  ]);
  /**
   * Written by every rename and read back by nothing, exactly as
   * `ops.doc_conversation_title_revision` is written and projected by no verb.
   * It exists here so a test can prove the page does NOT show it.
   */
  const docTitleRevisions: { conversation_id: string; title: string; version: number; recorded_at: string }[] = [];
  /** What each spent key was spent ON; a different payload is `key_reuse`. */
  const docIdemArgs = new Map<string, string>();

  const docLiveGrants = (row: DocConversationRow) => row.grants.filter((grant) => !grant.revoked_at);
  /** 0523:196-201: a revoke recomputes the column from what is LEFT unrevoked. */
  const docRecomputeVisibility = (row: DocConversationRow) => {
    row.visibility = docLiveGrants(row).length ? "shared" : "private";
    return row.visibility;
  };
  const docVisibleTo = (row: DocConversationRow | null | undefined, actor: string) =>
    Boolean(row) &&
    (row?.created_by === actor || (row ? docLiveGrants(row).some((grant) => grant.grantee_actor === actor) : false));
  const docVisibleCount = (actor: string) =>
    [...docConversations.values()].filter((row) => docVisibleTo(row, actor)).length;
  /**
   * The envelope's key check, which fires BEFORE the function: a key already
   * spent on different arguments is `key_reuse`, which is what the app actually
   * sees. (The store's own `doc_conversation_idempotency_key_reuse` is reachable
   * only when a conversation row exists with no matching tool_call row, and is
   * shadowed by this one everywhere the app can reach.)
   */
  function docGuardKey(verb: string, key: string | null | undefined, args: Record<string, unknown>) {
    if (!key) refuse(verb, "missing_idempotency_key");
    const signature = JSON.stringify({ verb, args, actor: selfActor });
    const seen = docIdemArgs.get(key);
    if (seen && seen !== signature) refuse(verb, "key_reuse", { idempotency_key: key });
    docIdemArgs.set(key, signature);
  }

  /* ------------------------------------------------ search fixtures (V5-UX-B05)
   * The synthetic twin of `find` and `find-and-catch-up`, reproducing the
   * PRODUCER'S semantics rather than a friendlier version of them:
   *
   *  - two predicates ORed, as in tools.js:2140-2144 — a case-insensitive
   *    substring (`display_name ilike '%q%'`) and a similarity stand-in;
   *  - `merged` first, then similarity descending (:2145) — the survivors-first
   *    repair from loop #132, which a fixture that sorted on similarity alone
   *    would silently undo;
   *  - the caps as numbers copied from the producer;
   *  - refusal codes exactly as captured from the live verbs.
   *
   * Every name starts with "Demo " so nothing here can be mistaken for a record.
   */
  const SEARCH_CAPS = {
    parties: 10,
    organizations: 5,
    deals: 5,
    connections: 12,
    retiredRefs: 10,
    links: 20,
    candidates: 25,
  };

  /**
   * A STAND-IN for `pg_trgm`, and named as one. It is a deterministic trigram
   * overlap ratio over lowercased names with a 0.3 floor. It is NOT similarity
   * as Postgres computes it, and this fixture does not claim to reproduce that
   * ranking — it claims only to rank deterministically so a test can assert the
   * order the page must not disturb.
   */
  function trigrams(value: unknown) {
    const padded = `  ${String(value).toLowerCase().trim()} `;
    const out = new Set<string>();
    // eslint-disable-next-line no-restricted-syntax -- Trigram construction advances 1 character and will stop at padded.length minus 2; 0 reads.
    for (let i = 0; i + 3 <= padded.length; i += 1) out.add(padded.slice(i, i + 3));
    return out;
  }
  function searchSimilarity(name: string, query: string) {
    const a = trigrams(name);
    const b = trigrams(query);
    if (a.size === 0 || b.size === 0) return 0;
    let shared = 0;
    for (const gram of b) if (a.has(gram)) shared += 1;
    return shared / (a.size + b.size - shared);
  }
  const SEARCH_SIMILARITY_FLOOR = 0.3;
  function searchMatches(name: string, query: string) {
    const needle = String(query).toLowerCase();
    return String(name).toLowerCase().includes(needle) || searchSimilarity(name, query) >= SEARCH_SIMILARITY_FLOOR;
  }

  /** `kindFromRef` (tools.js:2065-2071), copied prefix for prefix. */
  function searchKindFromRef(ref: unknown) {
    const value = String(ref || "");
    if (value.startsWith("C-")) return "client";
    if (value.startsWith("L-")) return "lead";
    if (value.startsWith("V-")) return "vendor";
    if (value.startsWith("P-")) return "party";
    return "record";
  }

  const searchParties = [
    {
      name: "Demo Pensacola Family Dentistry",
      city: "Pensacola",
      specialty: "General dentistry",
      org_name: "Demo Gulf Coast Dental Group",
      ref: "L-901",
      kind: "lead",
      merged: false,
    },
    {
      name: "Demo Pensacola Orthopedic Partners",
      city: null,
      specialty: null,
      org_name: null,
      ref: "C-900",
      kind: "client",
      merged: false,
    },
    {
      name: "Demo Pensacola Buildout Contractors",
      city: "Pensacola",
      specialty: null,
      org_name: null,
      ref: "V-903",
      kind: "vendor",
      merged: false,
    },
    {
      name: "Demo Pensacola Referring Physician",
      city: null,
      specialty: null,
      org_name: null,
      ref: null,
      kind: "party",
      merged: false,
    },
    {
      name: "Demo Pensacola Smiles (retired alias)",
      city: null,
      specialty: null,
      org_name: null,
      ref: "L-904",
      kind: "lead",
      merged: true,
    },
  ];

  const searchOrganizations: {
    name: string;
    live_rows: number;
    refs: (string | null)[];
    retired_aliases: number;
    retired_refs: string[];
    retired_refs_truncated: boolean;
    live_as_role: number;
    role_refs: string[];
    all_retired: boolean;
  }[] = [
    {
      name: "Demo Pensacola Imaging Partners",
      live_rows: 1,
      refs: [null],
      retired_aliases: 0,
      retired_refs: [],
      retired_refs_truncated: false,
      live_as_role: 0,
      role_refs: [],
      all_retired: false,
    },
    {
      name: "Demo Example Organization 093",
      live_rows: 1,
      refs: [null],
      retired_aliases: 0,
      retired_refs: [],
      retired_refs_truncated: false,
      live_as_role: 1,
      role_refs: ["C-901"],
      all_retired: false,
    },
    {
      name: "Demo Pensacola Surgical Suites",
      live_rows: 2,
      refs: ["P-906", "P-907"],
      retired_aliases: 0,
      retired_refs: [],
      retired_refs_truncated: false,
      live_as_role: 0,
      role_refs: [],
      all_retired: false,
    },
    {
      name: "Demo Pensacola Retired Holdings",
      live_rows: 0,
      refs: [],
      retired_aliases: 3,
      retired_refs: ["P-908", "P-909", "P-910"],
      retired_refs_truncated: false,
      live_as_role: 0,
      role_refs: [],
      all_retired: true,
    },
    {
      name: "Demo Pensacola Legacy Practices",
      live_rows: 1,
      refs: ["P-911"],
      retired_aliases: 12,
      retired_refs: ["P-912", "P-913", "P-914", "P-915", "P-916", "P-917", "P-918", "P-919", "P-920", "P-921"],
      retired_refs_truncated: true,
      live_as_role: 0,
      role_refs: [],
      all_retired: false,
    },
  ];

  const searchDeals = [
    {
      name: "Demo Pensacola distribution warehouse",
      phase: "pending",
      owner: null,
      client_ref: "C-900",
      invoiced_on: null,
      closed_on: null,
      lane: "local",
      outcome: null,
    },
    {
      name: "Demo Pensacola medical office building",
      phase: "research",
      owner: "joe",
      client_ref: null,
      invoiced_on: null,
      closed_on: null,
      lane: null,
      outcome: null,
    },
    {
      name: "Demo Pensacola medical office building",
      phase: "legal",
      owner: "dell",
      client_ref: "C-900",
      invoiced_on: "2026-10-17",
      closed_on: "2026-10-16",
      lane: "national",
      outcome: "won",
    },
  ];

  const searchConnections = [
    {
      from_ref: "P-906",
      from_name: "Demo Pensacola Surgical Suites",
      kind: "refers_to",
      to_ref: "L-901",
      to_name: "Demo Pensacola Family Dentistry",
      note: "introduced at a demo society meeting",
    },
    {
      from_ref: null,
      from_name: "Demo Pensacola Referring Physician",
      kind: "works_with",
      to_ref: "C-900",
      to_name: "Demo Pensacola Orthopedic Partners",
      note: null,
    },
  ];

  const searchLeadClientLinks = [
    {
      lead_ref: "L-901",
      lead_name: "Demo Pensacola Family Dentistry",
      client_ref: "C-900",
      client_name: "Demo Pensacola Orthopedic Partners",
      link_basis: "conversion",
    },
    {
      lead_ref: "C-901",
      lead_name: "Demo Example Organization 093",
      client_ref: "C-900",
      client_name: "Demo Pensacola Orthopedic Partners",
      link_basis: "same_party",
    },
    {
      lead_ref: "L-904",
      lead_name: "Demo Pensacola Smiles (retired alias)",
      client_ref: "C-900",
      client_name: "Demo Pensacola Orthopedic Partners",
      link_basis: "same_org",
    },
  ];
  const searchDealsViaLink = [
    {
      name: "Demo Pensacola distribution warehouse",
      phase: "pending",
      owner: null,
      client_ref: "C-900",
      invoiced_on: null,
      closed_on: null,
      lane: "local",
      outcome: null,
    },
  ];

  /**
   * The `note`, assembled from the producer's branches. The first sentence is
   * VERBATIM from a live capture; the other three are this fixture's honest
   * rendering of the same branches, and are marked as such here rather than
   * presented as captured text.
   */
  function searchNote(organizations: typeof searchOrganizations, parties: typeof searchParties) {
    const retiredOrganizations = organizations.filter((row) => row.retired_aliases > 0 || row.all_retired);
    const retiredParties = parties.filter((row) => row.merged === true);
    if (retiredOrganizations.length === 0 && retiredParties.length === 0) {
      return "No retired aliases among these matches — every ref listed is live.";
    }
    if (organizations.length > 0 && organizations.every((row) => row.all_retired)) {
      return "Every organization matched here is retired — no live ref remains behind these names.";
    }
    if (retiredOrganizations.some((row) => row.retired_refs_truncated)) {
      return "Some matches carry retired aliases, and the list of retired refs was truncated — the counts beside each name are the full ones.";
    }
    return "Some matches carry retired aliases — they are listed apart from the live refs and are never counted with them.";
  }

  /**
   * `findCatchUpCandidates` (tools.js:2079-2111), reimplemented exactly: live
   * parties only, every non-empty string in `refs` and `role_refs`, every named
   * deal with NO deduplication, ordered by `target.localeCompare`. A client that
   * guessed at a single candidate fails against this.
   */
  function searchCandidates(payload: ReturnType<typeof searchFind>) {
    const out: { kind: string; name: string; target: string }[] = [];
    const seen = new Set<string>();
    for (const row of payload.parties) {
      if (row.merged !== false) continue;
      const target = row.name;
      if (seen.has(`party|${target}`)) continue;
      seen.add(`party|${target}`);
      out.push({
        kind: typeof row.ref === "string" && row.ref !== "" ? searchKindFromRef(row.ref) : "record",
        name: row.name,
        target,
      });
    }
    for (const row of payload.organizations) {
      for (const ref of [...row.refs, ...row.role_refs]) {
        if (typeof ref !== "string" || ref === "") continue;
        if (seen.has(`org|${row.name}`)) continue;
        seen.add(`org|${row.name}`);
        out.push({ kind: searchKindFromRef(ref), name: row.name, target: row.name });
      }
    }
    for (const row of payload.deals) {
      if (typeof row.name !== "string" || row.name === "") continue;
      out.push({ kind: "deal", name: row.name, target: row.name });
    }
    return out.sort((a, b) => a.target.localeCompare(b.target));
  }

  function searchFind(query: string) {
    const parties = searchParties
      .filter((row) => searchMatches(row.name, query))
      .sort(
        (a, b) =>
          Number(a.merged) - Number(b.merged) || searchSimilarity(b.name, query) - searchSimilarity(a.name, query),
      )
      .slice(0, SEARCH_CAPS.parties)
      .map((row) => ({ ...row }));
    const organizations = searchOrganizations
      .filter((row) => searchMatches(row.name, query))
      .sort((a, b) => searchSimilarity(b.name, query) - searchSimilarity(a.name, query))
      .slice(0, SEARCH_CAPS.organizations)
      .map((row) => ({
        ...row,
        refs: [...row.refs],
        retired_refs: [...row.retired_refs].slice(0, SEARCH_CAPS.retiredRefs),
        role_refs: [...row.role_refs],
      }));
    const dealsFound = searchDeals
      .filter((row) => searchMatches(row.name, query))
      .slice(0, SEARCH_CAPS.deals)
      .map((row) => ({ ...row }));
    const names = new Set([
      ...parties.map((row) => row.name),
      ...organizations.map((row) => row.name),
      ...dealsFound.map((row) => row.name),
    ]);
    const connections = searchConnections
      .filter((row) => names.has(row.from_name) || names.has(row.to_name))
      .slice(0, SEARCH_CAPS.connections)
      .map((row) => ({ ...row }));
    const lead_client_links = searchLeadClientLinks
      .filter((row) => names.has(row.lead_name) || names.has(row.client_name))
      .slice(0, SEARCH_CAPS.links)
      .map((row) => ({ ...row }));
    const deals_via_link = (lead_client_links.length > 0 ? searchDealsViaLink : [])
      .slice(0, SEARCH_CAPS.links)
      .map((row) => ({ ...row }));
    return {
      parties,
      deals: dealsFound,
      connections,
      organizations,
      lead_client_links,
      deals_via_link,
      note: searchNote(organizations, parties),
    };
  }

  function briefTodayItems(limit = 50) {
    const today = businessDay(new Date(nowIso()));
    const horizon = new Date(Date.parse(`${today}T00:00:00Z`) + 14 * 86_400_000).toISOString().slice(0, 10);
    const items: {
      item_kind: string;
      id: string;
      subject_type: string;
      subject_id: string;
      owner: string | null;
      owner_partner: string | null;
      what: string;
      due_on: string;
      subject_name: string;
      subject_ref: null;
      business_days_overdue: null;
    }[] = [];
    for (const deal of deals.values()) {
      const day = typeof deal.next_date === "string" ? deal.next_date.slice(0, 10) : null;
      if (deal.next_step && day) {
        items.push({
          item_kind: "next_action",
          id: `a-${deal.id}`,
          subject_type: "deal",
          subject_id: deal.id,
          owner: deal.owner,
          owner_partner: deal.owner === "joe" || deal.owner === "dell" ? deal.owner : null,
          what: deal.next_step,
          due_on: day,
          subject_name: deal.name,
          subject_ref: null,
          business_days_overdue: null,
        });
      }
      for (const entry of criticalDates.get(deal.id) || []) {
        if (entry.due_on > horizon) continue;
        items.push({
          item_kind: "critical_date",
          id: entry.id,
          subject_type: "deal",
          subject_id: deal.id,
          owner: null,
          owner_partner: null,
          what: entry.kind,
          due_on: entry.due_on,
          subject_name: deal.name,
          subject_ref: null,
          business_days_overdue: null,
        });
      }
    }
    items.sort((a, b) => a.due_on.localeCompare(b.due_on));
    return items.slice(0, limit);
  }

  const commissions = new Map<string, CommissionRecord>();
  const invoices = createInvoiceFixture({ actor: selfActor, entries: opts.invoiceEntries, today: opts.today });
  function actionsFor(deal: FixtureDeal) {
    return [
      ...(deal.email_actions || []).map((action) => ({ ...action, change_id: deal.version })),
      ...ordinaryFixtureSteps(deal).map((step) => ({ ...step })),
    ];
  }

  function ordinaryFixtureSteps(deal: FixtureDeal): FixtureNextStep[] {
    return (
      nextSteps.get(deal.id) ??
      (deal.next_step
        ? [
            {
              id: `a-${deal.id}`,
              owner: deal.owner,
              description: deal.next_step,
              due_on: deal.next_date,
              status: "open",
              change_id: 1,
            },
          ]
        : [])
    );
  }

  function activitiesFor(dealId: string) {
    return (history.get(dealId) || [])
      .filter((h) => h.kind !== "field_edit")
      .map((h) => ({ id: h.id, actor: h.actor, occurred_at: h.recorded_at, kind: "note", summary: h.summary }))
      .sort((a, b) => compareInstants(a.occurred_at, b.occurred_at) || b.id.localeCompare(a.id));
  }

  function boardSteps(deal: FixtureDeal) {
    const open_actions = actionsFor(deal)
      .filter((action) => action.status === "open")
      .sort((a, b) => (a.due_on || "9999").localeCompare(b.due_on || "9999") || a.id.localeCompare(b.id))
      .slice(0, 3)
      .map(({ id, owner, description, due_on }) => ({ id, item_id: `next_action:${id}`, owner, description, due_on }));
    const completed = (deal.email_actions || [])
      .filter(
        (action): action is FixtureEmailAction & { completed_at: string } =>
          action.status === "done" && typeof action.completed_at === "string",
      )
      .map((action) => ({
        id: action.id,
        kind: "completed_action",
        summary: action.outcome || action.description,
        occurred_at: action.completed_at,
      }));
    const last = [...activitiesFor(deal.id), ...completed].sort(
      (a, b) => compareInstants(a.occurred_at, b.occurred_at) || b.id.localeCompare(a.id),
    )[0];
    return {
      open_actions,
      last_step: last ? { kind: last.kind, summary: last.summary, occurred_at: last.occurred_at } : null,
    };
  }

  const boardDeals = () =>
    [...deals.values()].filter(
      (d) => !d.invoiced_on && (d.client_status !== "prospect" || d.prospect_engagement_status === "active"),
    );
  const emailSeedDeals = [...deals.values()].map(({ id, name, phase }) => ({ id, name, phase }));
  const { workflowDeal, client: knowledge } = fixtureKnowledge(selfActor);
  let emailFixture: Promise<EmailProposalsFixture> | undefined;
  const emails = (): Promise<EmailProposalsFixture> =>
    (emailFixture ||= import("./email-proposals-fixture.ts").then(({ createEmailProposalsFixture }) =>
      createEmailProposalsFixture({
        // FixtureDeal satisfies email-proposals-fixture's narrower internal deal map shape.
        deals: deals as unknown as Parameters<typeof createEmailProposalsFixture>[0]["deals"],
        seedDeals: emailSeedDeals,
        actor: selfActor,
        client,
        pushEvent: (event) => {
          pushEvent({
            verb: String(event.verb ?? "email-proposal"),
            subject_id: String(event.subject_id ?? ""),
            ...event,
          });
        },
        replyDrafts: opts.emailReplyDrafts === true,
        filingProposals: opts.emailFilingProposals === true,
        nonDealProposals: opts.emailNonDealProposals === true,
      }),
    ));

  const client = {
    ...knowledge,
    ...invoices,
    async saveDealCommission(
      deal: string,
      body: {
        base_version: number | null;
        fee_rate?: string | number | null;
        expected?: string | null;
        gross?: string | number | null;
        shares?: CommissionShare[];
        [field: string]: unknown;
      },
    ) {
      const record = getDealOrThrow(deal);
      const prior = commissions.get(deal);
      const version = prior?.base_version ?? null;
      if (body.base_version !== version) return { ok: false as const, problem: { error: "version_conflict" } };
      const { fee_rate = prior?.fee_rate ?? null, shares, ...amounts } = body;
      const names = new Map(
        [...(prior?.shares ?? []), ...(extraParticipants.get(deal) ?? [])].map(({ party_id, name }) => [
          party_id,
          name ?? "",
        ]),
      );
      if (shares?.some(({ party_id }) => !names.has(party_id))) {
        return { ok: false as const, problem: { error: "invalid_field_value", fields: ["shares"] } };
      }
      if (shares && shares.reduce((sum, part) => sum + Math.round(Number(part.share) * 100000), 0) > 100000) {
        return { ok: false as const, problem: { rule: "commission_shares_within_whole" } };
      }
      const base_version = (version ?? 0) + 1;
      const closedValue = typeof record.closed_value === "number" ? record.closed_value : 0;
      const expected =
        amounts.expected ??
        (body.fee_rate && closedValue > 0 ? (closedValue * Number(body.fee_rate)).toFixed(2) : null);
      commissions.set(deal, {
        ...amounts,
        expected,
        fee_rate,
        base_version,
        shares:
          shares?.map((part) => ({ ...part, id: uuidv4(), name: names.get(part.party_id) ?? "" })) ??
          prior?.shares ??
          [],
      });
      return { ok: true as const, data: { ok: true as const, base_version } };
    },
    async getRelationshipNetwork({ step, activity }: { signal?: AbortSignal; step?: string; activity?: string } = {}) {
      return {
        ...relationshipNetworkFixture(),
        ...(step ? { focused_step: null } : activity ? { focused_activity: null } : {}),
      };
    },
    mode: "fixture" as const,
    selfActor,

    async setProspectEngagementStatus(args: {
      client_id: string;
      status: string;
      reason?: string | null | undefined;
      base_version: number;
      expected_actor?: string | null | undefined;
      idempotency_key: string;
    }) {
      return withIdem(args.idempotency_key, () => {
        const rows = [...deals.values()].filter((d) => d.client_id === args.client_id);
        if (!rows.length || rows.some((d) => d.client_status !== "prospect") || !rows.some((d) => !isClosedDeal(d))) {
          refuse("set-prospect-engagement-status", "not_a_prospect");
        }
        if (args.expected_actor && args.expected_actor !== selfActor) {
          refuse("set-prospect-engagement-status", "account_changed");
        }
        if (!["active", "inactive"].includes(args.status) || !args.reason?.trim()) {
          refuse("set-prospect-engagement-status", "invalid_engagement_status");
        }
        if (rows.some((d) => d.client_version !== args.base_version)) {
          refuse("set-prospect-engagement-status", VERSION_CONFLICT);
        }
        const client_version = args.base_version + 1;
        for (const d of rows) {
          Object.assign(d, { prospect_engagement_status: args.status, client_version });
        }
        return { ok: true, client_id: args.client_id, prospect_engagement_status: args.status, client_version };
      });
    },

    async getFilingDeals() {
      return { deals: boardDeals().map(({ id, name }) => ({ id, name })) };
    },

    async getBoard(
      options: { workspace?: string | null; account_client_id?: string | null; include?: string | null } = {},
    ) {
      const today = (opts.today || localToday)();
      const include = options.include ?? "all";
      const inWorkspace = (deal: FixtureDeal) => {
        if (options.workspace === "team") return !deal.account_client_id;
        if (options.workspace === "national_account") return Boolean(deal.account_client_id);
        return true;
      };
      const inAccount = (deal: FixtureDeal) =>
        !options.account_client_id || deal.account_client_id === options.account_client_id;
      const matchesScope = (deal: FixtureDeal) => inWorkspace(deal) && inAccount(deal);
      const lostRows = [...deals.values()].filter((d) => d.outcome === "lost" && matchesScope(d)).map(dealSnapshot);
      const closedRows = [...deals.values()]
        .filter((d) => (d.outcome === "won" || (!d.outcome && (d.closed_on || d.invoiced_on))) && matchesScope(d))
        .map(dealSnapshot);
      if (include === "closed" || include === "lost") {
        return {
          schema_version: "local-deals-board.v2",
          actor: selfActor,
          deals: empty<
            FixtureDeal &
              ReturnType<typeof boardSteps> & {
                phase_change: ReturnType<typeof phaseChangeFor>;
                field_base: ReturnType<typeof fieldBaseFor>;
              }
          >(),
          ...(include === "closed" ? { closed_deals: closedRows } : { lost_deals: lostRows }),
          accounts: empty<{
            account_client_id: string;
            account_client_ref: string;
            account_name: string;
            account_owner: string;
            base_version: number;
            client_version: number;
            open_deals: number;
            attention_deals: number;
            overdue_deals: number;
            stale_deals: number;
            parked_deals: number;
            last_review_at: string;
          }>(),
          open_session: nullable<ReviewSession>(),
          as_of: asOf,
          last_call_at: lastCallAt,
        };
      }
      const eligible = boardDeals();
      const byOwner: Record<string, number> = {};
      for (const row of closedRows) {
        if (row.owner) byOwner[row.owner] = (byOwner[row.owner] ?? 0) + 1;
      }
      return {
        schema_version: "local-deals-board.v2",
        actor: selfActor,
        deals: eligible.map((d) => ({
          ...dealSnapshot(d),
          ...boardSteps(d),
          phase_change: phaseChangeFor(d.id),
          field_base: fieldBaseFor(d.id),
        })),
        ...(include === "open"
          ? { closed_counts: { all: closedRows.length, by_owner: byOwner } }
          : { lost_deals: lostRows, closed_deals: closedRows }),
        accounts: [...accounts.values()].map(({ id, ref, name, owner, version }) => {
          const national = eligible.filter((d) => d.account_client_id === id);
          const activeNational = national.filter((d) => d.operating_state === "active");
          return {
            account_client_id: id,
            account_client_ref: ref,
            account_name: name,
            account_owner: owner,
            base_version: version,
            client_version: version,
            open_deals: activeNational.length,
            attention_deals: activeNational.filter((d) => d.attention).length,
            overdue_deals: activeNational.filter((d) => d.next_date && d.next_date < today).length,
            stale_deals: activeNational.filter((d) => !d.last_touch || d.last_touch <= addDays(today, -14)).length,
            parked_deals: national.length - activeNational.length,
            last_review_at: lastCallAt,
          };
        }),
        open_session: [...reviewSessions.values()].find((s) => s.status === "open") || null,
        as_of: asOf,
        last_call_at: lastCallAt,
      };
    },

    /** Sample meetings on today, in Central time, two of them overlapping. */
    async getCalendarMeetings({ from, to }: { from: string; to: string }) {
      const today = (opts.today || localToday)();
      const at = (minutes: number) => {
        const guess = Date.parse(`${today}T00:00:00Z`) + (minutes + 360) * 60_000;
        return new Date(guess + (minutes - centralMinutes(guess)) * 60_000).toISOString();
      };
      const meeting = (title: string, start: number, end: number) => ({
        title,
        start: at(start),
        end: at(end),
        open_url: null,
      });
      const items =
        today < from || today > to
          ? []
          : [
              meeting("Demo standup", 540, 570),
              meeting("Demo lease review", 630, 720),
              meeting("Demo lender call", 660, 690),
              meeting("Demo site walk", 840, 930),
            ];
      return {
        ok: true,
        schema_version: "calendar-meetings.v1",
        from,
        to,
        tours: { state: "empty", reason: null, items: [] },
        meetings: [
          {
            partner: selfActor,
            name: actorLabel(selfActor),
            state: items.length ? "ready" : "empty",
            reason: null,
            observed_at: new Date().toISOString(),
            window_end: at(14 * 1440),
            stale: false,
            notes: [],
            items,
          },
        ],
      };
    },

    async getPostCallFollowups() {
      return { schema_version: "post-call-followups.v1", candidates: [], send: false };
    },

    async listPracticeOrigination(args: Parameters<typeof practiceOriginationFixture>[0] = {}) {
      const { practiceOriginationFixture: runFixture } = await import("../fixtures/practice-origination.ts");
      return runFixture(args);
    },

    async getHomeAgenda() {
      const board = await this.getBoard();
      const missing = new Map<string | null, string[]>();
      for (const deal of board.deals.filter(
        (deal) => deal.phase !== "On Deck" && !actionsFor(deal).some((action) => action.status === "open"),
      )) {
        missing.set(deal.owner, [...(missing.get(deal.owner) || []), deal.id]);
      }
      return {
        ...board,
        schema_version: "home-agenda.v1",
        missing_next_action: [...missing]
          .map(([owner, deal_ids]) => ({ owner, deal_ids }))
          .sort((a, b) => (a.owner === null ? 1 : b.owner === null ? -1 : a.owner.localeCompare(b.owner))),
        deals: board.deals.map((deal) => ({
          ...deal,
          critical_dates: (criticalDates.get(deal.id) || []).map((row) => ({ ...row })),
          next_actions: actionsFor(deal),
        })),
      };
    },

    async listDealDocuments(args: { deal_id: string }) {
      return (await dealDocumentsFixture()).listDealDocuments(args);
    },

    async getDeal(dealId: string, _options?: { signal?: AbortSignal }) {
      const workflow = workflowDeal(dealId);
      if (workflow) return workflow;
      const deal = dealSnapshot(getDealOrThrow(dealId));
      const thread = (threads.get(dealId) || [])
        .slice()
        .sort((a, b) => compareInstants(a.at || a.created_at || a.recorded_at, b.at || b.created_at || b.recorded_at));
      const hist = (history.get(dealId) || []).slice().sort((a, b) => b.recorded_at.localeCompare(a.recorded_at));
      const critical_dates = (criticalDates.get(dealId) || []).map((row) => ({ ...row }));
      const commission = commissions.get(dealId) ?? null;
      const basis = commission?.gross ?? commission?.expected;
      let allocated = 0;
      const commission_split =
        commission?.shares.map(({ party_id, name, kind, share }) => {
          const before = Math.round(Number(basis) * allocated * 100);
          allocated += Number(share);
          const amount =
            basis == null ? null : ((Math.round(Number(basis) * allocated * 100) - before) / 100).toFixed(2);
          return { party_id, name, kind, share, amount };
        }) ?? [];
      return {
        items: structuredClone(deal.items || []),
        item_schema_version: "deal-items.v1",
        deal: { ...deal, phase_change: phaseChangeFor(dealId) },
        thread,
        critical_dates,
        history: hist,
        commission: structuredClone(commission),
        commission_split,
        next_actions: actionsFor(deal),
        activities: activitiesFor(dealId).slice(0, 4),
        participants: [
          { role: "lead", name: actorLabel(deal.owner), actor: deal.owner },
          ...(extraParticipants.get(dealId) || []),
        ],
        premises: empty(),
        negotiation_rounds: empty(),
        attachments: (await dealDocumentsFixture()).attachments(dealId),
        documents: empty(),
        lease: null,
        schema_version: "deal-timeline.v1",
      };
    },

    async readAssuranceHealth(args?: unknown) {
      const { assuranceHealthRequest, ASSURANCE_LAYERS } = await import("./assurance-health-model.ts");
      const { scope } = assuranceHealthRequest(args);
      refuseIfOutage("assurance", "read-assurance-health");
      const evidence = Object.fromEntries(
        ASSURANCE_LAYERS.map((layer) => [
          layer,
          {
            layer,
            state: layer === "actual_business_outcome" && !scope.work_request_id ? "unbindable" : "missing",
            present: false,
            scope: { ...scope },
          },
        ]),
      );
      return {
        schema_version: "assurance-health.v1",
        scope,
        state: "unknown",
        green: false,
        state_reason: "Demo fixture: authoritative workflow truth is unavailable.",
        capability_stage: "unavailable",
        capability_stage_attributable_to_findings: "unavailable",
        workflow_truth: {
          available: false,
          source: "V5-F09 workflow census",
          reason: "Demo workflow truth is unavailable.",
        },
        owner: { kind: "record_layer", ref: "ops.assurance_health_evidence" },
        evidence,
        failing_layers: empty<string>(),
        indeterminate_layers: empty<string>(),
        missing_layers: ASSURANCE_LAYERS.filter((layer) => evidence[layer]?.state === "missing"),
        unbindable_layers: ASSURANCE_LAYERS.filter((layer) => evidence[layer]?.state === "unbindable"),
        reasons: empty<string>(),
        impact: { scope_limited_to: { ...scope }, withdrawn_stages: ["act", "draft", "read"] },
        recovery: { required_evidence: [...ASSURANCE_LAYERS] },
      };
    },
    async getChanges(cursor: string | null = null, { since }: { since?: string } = {}) {
      pruneLeases();
      const fresh = eventsAfter(cursor).filter(
        (event) => cursor || !since || Date.parse(event.recorded_at) >= Date.parse(since),
      );
      return {
        events: fresh.map((e) => ({ ...e })),
        presence: [...leases.values()].map((p) => ({ ...p })),
        capture_sessions: empty(),
        cursor: cursorOf(events),
      };
    },

    async patchDealField({
      deal,
      field,
      value,
      base_event_id,
      seen_change_id,
      idempotency_key,
      change_reason,
    }: {
      deal: string;
      field: string;
      value: unknown;
      base_event_id?: string | null;
      seen_change_id?: number;
      idempotency_key: string;
      change_reason?: string | null;
    }) {
      return withIdem(idempotency_key, () => {
        if (seen_change_id !== undefined) guardDealSeen("patch-deal-field", getDealOrThrow(deal), seen_change_id);
        return applyFieldWrite({
          deal,
          field,
          value,
          base_event_id: base_event_id ?? null,
          actor: selfActor,
          verb: "patch-deal-field",
          change_reason,
        });
      });
    },

    /**
     * The deal-row write, guarded by the row's own version.
     *
     * It refuses exactly what the record layer refuses: a missing or wrong
     * `base_version`, and an outcome outside `deal_outcome_check`. A fixture
     * that took a fourth outcome, or took a stale base quietly, would let this
     * app ship a dialog the live verb bounces after the phase already moved.
     */
    async updateDeal({
      deal,
      base_version,
      fields,
      idempotency_key,
    }: {
      deal: string;
      base_version?: unknown;
      fields?: Record<string, unknown>;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const row = getDealOrThrow(deal);
        const patch = fields && typeof fields === "object" ? fields : {};
        if (!Number.isInteger(base_version)) {
          refuse("update-deal", "missing_base_version", {
            hint: "Re-read the deal and send the version it holds now.",
          });
        }
        if (Number(base_version) !== Number(row.version)) {
          refuse("update-deal", VERSION_CONFLICT, {
            deal,
            resolution: "re-read the deal and decide from what it holds now",
          });
        }
        if ("outcome" in patch) {
          if (typeof patch.outcome !== "string" || !DEAL_OUTCOMES.includes(patch.outcome)) {
            refuse("update-deal", "deal_outcome_check", { hint: "outcome is one of won, lost or paused" });
          }
          row.outcome = patch.outcome;
        }
        if ("closed_on" in patch) {
          const day = String(patch.closed_on || "").trim();
          if (!DAY.test(day)) refuse("update-deal", "invalid_closed_on", { hint: "closed_on is a calendar date" });
          row.closed_on = day;
        }
        if ("won_value" in patch) {
          const amount = Number(patch.won_value);
          if (!Number.isFinite(amount)) refuse("update-deal", "invalid_won_value", { hint: "won_value is a number" });
          row.won_value = amount;
        }
        row.version = Number(row.version) + 1;
        row.last_touch = nowIso().slice(0, 10);
        const e = pushEvent({
          actor: selfActor,
          verb: "update-deal",
          subject_id: deal,
          field: null,
          old_value: null,
          new_value: { ...patch },
        });
        pushHistory(deal, selfActor, "updated the deal record", e.recorded_at);
        return { ok: true, status: "ok", deal_id: deal, version: row.version, event: e };
      });
    },

    async setLead({
      deal,
      new_lead,
      base_version,
      idempotency_key,
    }: {
      deal: string;
      new_lead: string;
      base_version: number;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const row = getDealOrThrow(deal);
        guardVersion(row, base_version);
        if (!["joe", "dell"].includes(new_lead)) refuse("set-lead", "unknown_actor");
        const result = applyFieldWrite({
          deal,
          field: "owner",
          value: new_lead,
          base_event_id: lastFieldEvent.get(`${deal}|owner`) || null,
          actor: selfActor,
          verb: "set-lead",
        });
        return { ...result, ok: true, version: row.version };
      });
    },

    async resolveConflict({
      conflict_id,
      winner,
      idempotency_key,
    }: {
      conflict_id: string;
      winner: string;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const c = conflicts.get(conflict_id);
        if (!c) throw new Error(`unknown conflict ${conflict_id}`);
        const d = getDealOrThrow(c.deal);
        const chosen = winner === "a" ? c.a.value : c.pending_value;
        const actor = winner === "a" ? selfActor : c.pending_actor;
        const old =
          c.field === "operating_state"
            ? { state: d.operating_state, reason: d.parking_reason, note: d.parking_note }
            : d[c.field];
        if (c.field === "operating_state" && isOperatingStateValue(chosen)) {
          d.operating_state = chosen.state;
          d.parking_reason = chosen.state === "parked" ? (chosen.reason ?? null) : null;
          d.parking_note = chosen.state === "parked" ? chosen.note || null : null;
          d.parked_at = chosen.state === "parked" ? nowIso() : null;
          d.parked_by = chosen.state === "parked" ? actor : null;
        } else {
          d[c.field] = chosen;
        }
        if (d.account_client_id) d.version += 1;
        if (c.field !== "operating_state") d.last_touch = nowIso().slice(0, 10);
        const e = pushEvent({
          actor,
          verb: "resolve-conflict",
          subject_id: c.deal,
          field: c.field,
          old_value: old ?? null,
          new_value: chosen ?? null,
        });
        pushHistory(c.deal, actor, `resolved conflict on ${c.field}`, e.recorded_at);
        conflicts.delete(conflict_id);
        return { status: "ok", event: e };
      });
    },

    async recordDealItem({
      deal,
      title,
      due_on,
      bullets,
      source_ref,
      idempotency_key,
    }: {
      deal: string;
      title: string;
      due_on?: string | null;
      bullets: FixtureDealItemBullet[];
      source_ref?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const d = getDealOrThrow(deal);
        const source = source_ref || `app:deal-item:${idempotency_key}`;
        const existing = d.items?.find((item) => item.title === title && item.source_ref === source);
        const item: FixtureDealItem = existing || {
          id: uuidv4(),
          title,
          due_on: due_on || null,
          status: "open",
          bullets: structuredClone(bullets),
          source_ref: source,
        };
        if (!existing) {
          if (!d.items) d.items = [];
          d.items.push(item);
        }
        return { status: "ok", ok: true, item: structuredClone(item), rows_changed: existing ? 0 : 1 };
      });
    },
    async instructDealItem({
      deal,
      item_id,
      text,
      idempotency_key,
    }: {
      deal: string;
      item_id: string;
      text?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const item = getDealOrThrow(deal).items?.find((row) => row.id === item_id);
        if (!item || !text?.trim()) throw new Error("Item or instruction unavailable");
        item.bullets.push({ date: nowIso().slice(0, 10), kind: "status", text: text.trim() });
        return { ok: true, item: structuredClone(item) };
      });
    },
    async completeDealItem({
      deal,
      item_id,
      idempotency_key,
    }: {
      deal: string;
      item_id: string;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const item = getDealOrThrow(deal).items?.find((row) => row.id === item_id);
        if (!item) throw new Error("Item unavailable");
        item.status = "done";
        return { ok: true, item: structuredClone(item) };
      });
    },

    async answerBoardQuestion({
      board_id,
      question_id,
      base_version,
      answer_text,
      idempotency_key,
    }: {
      board_id: string;
      question_id: string;
      base_version: number;
      answer_text: string;
      idempotency_key: string;
    }) {
      if (
        board_id !== "calendar-agenda" ||
        !/^[0-9a-f]{16}$/.test(question_id) ||
        base_version !== 1 ||
        answer_text !== "Dismiss"
      ) {
        throw new Error("Invalid calendar answer");
      }
      return withIdem(idempotency_key, () => ({ ok: true, answer: { question_id, answer_text } }));
    },

    async logActivity({
      ref,
      kind,
      summary,
      occurred_at,
      idempotency_key,
    }: {
      ref: string;
      kind: string;
      summary?: string | null;
      occurred_at: string;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        getDealOrThrow(ref);
        if (kind !== "meeting" || !String(summary || "").trim() || !Number.isFinite(Date.parse(occurred_at))) {
          throw new Error("Invalid activity");
        }
        pushHistory(ref, selfActor, `logged meeting: ${String(summary).trim()}`, nowIso());
        return { ok: true, activity_id: `a-${dealStore.noteSeq++}`, subject: { type: "deal", id: ref } };
      });
    },

    async addDealNote({
      deal,
      text,
      idempotency_key,
    }: {
      deal: string;
      text?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        getDealOrThrow(deal);
        const t = String(text || "").trim();
        if (!t) throw new Error("empty note");
        const entry: ThreadEntry = {
          id: `n-${dealStore.noteSeq++}`,
          kind: "note",
          actor: selfActor,
          text: t,
          recorded_at: nowIso(),
        };
        ensureThread(deal).unshift(entry);
        const e = pushEvent({
          actor: selfActor,
          verb: "add-deal-note",
          subject_id: deal,
          field: null,
          old_value: null,
          new_value: t,
        });
        pushHistory(deal, selfActor, "added note", e.recorded_at);
        return { status: "ok", event: e };
      });
    },

    async addCriticalDate({
      deal,
      kind,
      due_on,
      source,
      idempotency_key,
    }: {
      deal: string;
      kind?: string | null;
      due_on?: string | null;
      source?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        getDealOrThrow(deal);
        const k = String(kind || "").trim();
        const day = String(due_on || "").trim();
        const from = String(source || "").trim();
        if (!k) throw new Error("critical date kind required");
        if (!day) throw new Error("critical date due_on required");
        if (!from) throw new Error("critical date source required");
        const entry: CriticalDateEntry = {
          id: `cd-${dealStore.criticalDateSeq++}`,
          kind: k,
          label: k,
          due_on: day,
          date: day,
          source: from,
        };
        criticalDates.set(deal, [...(criticalDates.get(deal) || []), entry]);
        const e = pushEvent({
          actor: selfActor,
          verb: "add-critical-date",
          subject_id: deal,
          field: null,
          old_value: null,
          new_value: day,
        });
        pushHistory(deal, selfActor, `added critical date ${k}`, e.recorded_at);
        return { status: "ok", event: e, critical_date: entry };
      });
    },

    async setNextStep({
      deal,
      text,
      next_date,
      base_version,
      seen_change_id,
      seen_current_step,
      idempotency_key,
    }: {
      deal: string;
      text?: string | null;
      next_date?: string | null | undefined;
      base_version?: unknown;
      seen_change_id?: number;
      seen_current_step?: DealStepVersion | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const d = getDealOrThrow(deal);
        const engine = seen_change_id !== undefined;
        const owner = engine ? selfActor : d.owner;
        const steps = ordinaryFixtureSteps(d);
        const current = owner ? partnerDealStep({ next_actions: engine ? actionsFor(d) : steps }, owner) : null;
        if (engine) {
          guardDealSeen("set-next-step", d, seen_change_id);
          const proof = dealStepVersion(current);
          if (
            seen_current_step === undefined ||
            proof === undefined ||
            seen_current_step?.next_step_id !== proof?.next_step_id ||
            seen_current_step?.change_id !== proof?.change_id
          ) {
            refuse("set-next-step", VERSION_CONFLICT, { current_version: d.version }, 409);
          }
        } else guardVersion(d, base_version);
        const t = String(text || "").trim();
        if (!t) throw new Error("empty next step");
        const old = engine ? current?.description : d.next_step;
        if (old?.trim()) {
          ensureThread(deal).unshift({
            id: `n-${dealStore.noteSeq++}`,
            kind: "archived_step",
            actor: selfActor,
            text: old,
            recorded_at: nowIso(),
          });
        }
        const due_on = next_date === undefined ? (current?.due_on ?? null) : next_date;
        if (owner === d.owner) {
          d.next_step = t;
          if (next_date !== undefined) d.next_date = next_date || null;
        }
        d.last_touch = nowIso().slice(0, 10);
        d.version += 1;
        if (engine || nextSteps.has(deal)) {
          if (engine && current && d.email_actions) {
            d.email_actions = d.email_actions.filter((action) => action.id !== current.id);
          }
          const otherSteps = steps.filter((step) => step.owner !== owner);
          nextSteps.set(deal, [
            { id: `a-${deal}-${owner}`, owner, description: t, due_on, status: "open", change_id: d.version },
            ...otherSteps,
          ]);
        }
        const e = pushEvent({
          actor: selfActor,
          verb: "set-next-step",
          subject_id: deal,
          field: "next_step",
          old_value: old ?? null,
          new_value: t,
        });
        if (next_date !== undefined) {
          pushEvent({
            actor: selfActor,
            verb: "patch-deal-field",
            subject_id: deal,
            field: "next_date",
            old_value: null,
            new_value: next_date,
          });
        }
        pushHistory(deal, selfActor, `set next step to "${t}"`, e.recorded_at);
        return { status: "ok", event: e };
      });
    },

    async createDeal({ idempotency_key, ...args }: Parameters<typeof addDeal>[0] & { idempotency_key: string }) {
      return withIdem(idempotency_key, () => addDeal(args));
    },

    async loopBoard({
      kind = "open_loop",
      status = "open",
      domain,
      blocker,
      owner,
      search,
      limit = 300,
    }: {
      kind?: string;
      status?: string | null;
      domain?: string | null;
      blocker?: string | null;
      owner?: string | null;
      search?: string | null;
      limit?: number;
    } = {}) {
      const rows = loops
        .filter(
          (row) =>
            row.kind === kind &&
            (!status || row.status === status) &&
            (!domain || row.domain === domain) &&
            (!blocker || row.blocker_class === blocker) &&
            (!owner || row.owner === owner) &&
            (!search || row.title.toLowerCase().includes(String(search).toLowerCase())),
        )
        .slice(0, Math.min(Number(limit) || 300, 300))
        .map(boardRow);
      return { count: rows.length, loops: rows };
    },

    async morningBrief() {
      function section<T>(items: T[]) {
        return { state: items.length ? "ready" : "empty", items };
      }
      const board = await this.getBoard();
      const sections: Record<
        string,
        { state: string; items?: unknown[]; accounts?: unknown[]; providers?: unknown[]; [key: string]: unknown }
      > = {
        ...(seed.calendar ? { calendar: seed.calendar } : {}),
        ...(selfActor === "joe" ? { needs_joe: section([]) } : {}),
        claim_card: section([]),
        renewals: section([]),
        assurance_cadence: section([]),
        costs: { ...section([]), providers: [] },
        today: section(briefTodayItems()),
        deals: {
          state: board.deals.length || board.accounts?.length ? "ready" : "empty",
          items: board.deals,
          accounts: board.accounts || [],
        },
        loops: section((await this.loopBoard()).loops),
      };
      return {
        state: "ready",
        sponsor: selfActor,
        sections,
        coverage: {
          schema: "morning-brief-coverage.v1",
          count_scope: "returned_rows_only",
          required_sections: Object.entries(sections).map(([key, value]) => ({
            key,
            path: `/sections/${key}`,
            state: value.state,
            counts: Object.fromEntries(
              (["items", "accounts", "providers"] as const).flatMap((name): [string, number][] => {
                const list = value[name];
                return Array.isArray(list) ? [[name, list.length]] : [];
              }),
            ),
            incomplete_sources: empty(),
          })),
        },
      };
    },

    // The authenticated caller selects the feed. unread_count covers all rows, not the limited page.
    ...(Array.isArray(seed.ranked_home?.items)
      ? {
          async rankedHomeCount() {
            return seed.ranked_home?.items?.length ?? 0;
          },
        }
      : {}),
    async updatesCount() {
      const feed = await this.notificationFeed({ limit: 1 });
      return { unread_count: feed.unread_count };
    },

    async notificationFeed({ after = null, limit = 50 }: { after?: string | null; limit?: number } = {}) {
      refuseIfOutage("notifications", "notification-feed");
      const capped = clampLimit(limit);
      const rows = notifications
        .filter((row) => (after ? String(row.created_at) > String(after) : true))
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, capped);
      // quiet_now and quiet_suppressed are output-only; suppression includes quiet hours OR a recorded push.
      const quiet = quietNow();
      return {
        ok: true,
        unread_count: notifications.filter((row) => !row.read_at).length,
        quiet_now: quiet,
        notifications: rows.map((row) => ({
          ...row,
          delivery: row.delivery.map((entry) => ({ ...entry })),
          quiet_suppressed: quiet || row.delivery.some((entry) => entry.state === "suppressed_quiet_hours"),
        })),
      };
    },

    // Scenario totals are independent of the page limit.
    async sessionIdentity({
      query = null,
      limit = null,
      include_closed = false,
    }: {
      query?: string | null;
      limit?: number | null;
      include_closed?: boolean;
    } = {}) {
      refuseIfOutage("sessions", "read-session-identity");
      const text = typeof query === "string" ? query.trim().toLowerCase() : "";
      // No fixture session is closed.
      void include_closed;
      const { EXAMPLE_SESSION_ROWS, BRANCH_SESSION_ROWS } = await import("./example-sessions.ts");
      const rows = [...EXAMPLE_SESSION_ROWS, ...BRANCH_SESSION_ROWS];
      const matched =
        text.length === 0
          ? rows
          : rows.filter(
              (row) =>
                String(row.display_name).toLowerCase().includes(text) ||
                String(row.canonical_session_id).toLowerCase().includes(text),
            );
      if (text === "reverent") {
        return {
          ok: true,
          permission_filtered: true,
          total_seen: 4,
          total_returned: 0,
          sessions: empty<(typeof rows)[number]>(),
        };
      }
      if (matched.length === 0) {
        return {
          ok: true,
          permission_filtered: false,
          total_seen: 0,
          total_returned: 0,
          sessions: empty<(typeof rows)[number]>(),
        };
      }
      const capped = typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= 50 ? limit : 25;
      const page = matched.slice(0, capped);
      const seen = text.length === 0 ? 603 : matched.length;
      const visible = text.length === 0 ? 124 : matched.length;
      return {
        ok: true,
        permission_filtered: text.length === 0,
        total_seen: seen,
        total_returned: visible,
        sessions: page.map((row) => ({ ...row })),
      };
    },

    async codexSessions() {
      refuseIfOutage("sessions", "list-my-codex-sessions");
      // Captured session-identity rows are not first-hand native checkpoints.
      return { ok: true, sessions: empty() };
    },

    async dispatchHistory({
      session_id,
      cursor = null,
      limit = null,
    }: {
      session_id?: string;
      cursor?: string | null;
      limit?: number | null;
    } = {}) {
      refuseIfOutage("sessions", "read-dispatch-history");
      void cursor;
      void limit;
      if (session_id === SESSION_WITH_DISPATCH) {
        return structuredClone(DISPATCH_WITH_EVENTS);
      }
      // Unknown IDs return the same no-spine state.
      return dispatchNoSpine(String(session_id));
    },

    // Preserve stale projected_at and live:false. model-room has no projection, matching the producer.
    async roomQueue({ room = "partner-line" }: { room?: string } = {}) {
      refuseIfOutage("model_room", "read-room-queue");
      if (room !== "partner-line") {
        // Null means never projected, not stale.
        return {
          ok: true,
          room: String(room),
          events: empty<(typeof QUEUE_EVENTS)[number]>(),
          projected_at: nullable<string>(),
          live: false,
        };
      }
      return {
        ok: true,
        room: "partner-line",
        events: structuredClone(QUEUE_EVENTS),
        projected_at: nullable<string>("2026-09-01T04:08:19.914333+00:00"),
        live: false,
      };
    },

    async roomTurns({
      room = "model-room",
      after_seq = null,
      limit = null,
    }: {
      room?: string;
      after_seq?: string | number | null;
      limit?: number | null;
    } = {}) {
      refuseIfOutage("model_room", "read-room");
      void after_seq;
      const capped = typeof limit === "number" && Number.isInteger(limit) && limit >= 1 && limit <= 200 ? limit : 50;
      const turns = ROOM_TURNS.slice(0, capped).map((turn) => ({ ...turn }));
      const lastTurn = turns.at(-1);
      return {
        ok: true,
        room: String(room),
        turns,
        // The producer serializes bigint sequences as strings.
        latest_seq: lastTurn ? String(lastTurn.seq) : "0",
        more: turns.length === capped,
      };
    },

    async notificationPreferences() {
      refuseIfOutage("notifications", "read-notification-preferences");
      return { ...preferencePayload(), quiet_now: quietNow() };
    },

    async commissionSplits() {
      return { partners: structuredClone(splitPlans) };
    },

    async saveCommissionSplits(user: string, body: SplitSaveBody) {
      return withIdem(body.idempotency_key, () => {
        const plan = splitPlans.find((candidate) => candidate.user === user);
        if (!plan) throw new Error("Unknown partner");
        if (body.base_version !== plan.base_version) {
          throw Object.assign(new Error("version_conflict"), { status: 409 });
        }
        const requested = body.brokerage;
        const brokerage =
          "name" in requested
            ? { party_id: uuidv4(), name: requested.name }
            : splitPlans.find((candidate) => candidate.brokerage?.party_id === requested.party_id)?.brokerage;
        if (!brokerage) throw new Error("Unknown brokerage");
        const { partner_user, partner_share, tiers } = body;
        const next = [...tiers]
          .reverse()
          .find((tier) => tier.from_volume !== null && Number(tier.from_volume) <= Number(plan.closed_volume));
        const base_version = (plan.base_version ?? 0) + 1;
        Object.assign(plan, {
          brokerage,
          partner_user,
          partner_share,
          tiers,
          next_agent_share: next?.agent_share ?? null,
          base_version,
        });
        globalThis.sessionStorage?.setItem(splitStorageKey, JSON.stringify(splitPlans));
        return { ok: true as const, base_version };
      });
    },

    // Apply 0527 refusals in order before mutation, then compare-and-swap with current_version on conflict.
    async setNotificationPreference({
      idempotency_key,
      base_version,
      device_opt_in,
      quiet_hours_start,
      quiet_hours_end,
      timezone,
      clear_quiet_hours,
    }: {
      idempotency_key?: unknown;
      base_version?: unknown;
      device_opt_in?: unknown;
      quiet_hours_start?: unknown;
      quiet_hours_end?: unknown;
      timezone?: unknown;
      clear_quiet_hours?: unknown;
    }) {
      refuseIfOutage("notifications", "set-notification-preference");
      const key = typeof idempotency_key === "string" ? idempotency_key : "";
      const startText = typeof quiet_hours_start === "string" ? quiet_hours_start : null;
      const endText = typeof quiet_hours_end === "string" ? quiet_hours_end : null;
      const zoneText = typeof timezone === "string" ? timezone : null;
      return withIdem(key, () => {
        const clear = clear_quiet_hours === true;
        if (clear && (quiet_hours_start != null || quiet_hours_end != null)) {
          refuse("set-notification-preference", "notification_preference_quiet_hours_conflicting_request");
        }
        for (const value of [quiet_hours_start, quiet_hours_end]) {
          if (value != null && !PREF_CLOCK.test(String(value))) {
            refuse("set-notification-preference", "notification_preference_quiet_hours_incomplete");
          }
        }
        if (!clear) {
          // The store coalesces each side over the row it already holds, so a
          // half pair is only incomplete when the OTHER side is still absent.
          const start = startText ?? preference.quiet_hours_start;
          const end = endText ?? preference.quiet_hours_end;
          if ((start == null) !== (end == null)) {
            refuse("set-notification-preference", "notification_preference_quiet_hours_incomplete");
          }
        }
        if (timezone != null && (zoneText === null || !knownTimezone(zoneText))) {
          refuse("set-notification-preference", "notification_preference_timezone_unknown", { timezone });
        }
        if (!Number.isInteger(base_version) || base_version !== preference.version) {
          refuse("set-notification-preference", VERSION_CONFLICT, { current_version: preference.version });
        }
        if (typeof device_opt_in === "boolean") preference.device_opt_in = device_opt_in;
        if (clear) {
          preference.quiet_hours_start = null;
          preference.quiet_hours_end = null;
        } else {
          if (quiet_hours_start != null) preference.quiet_hours_start = String(quiet_hours_start);
          if (quiet_hours_end != null) preference.quiet_hours_end = String(quiet_hours_end);
        }
        if (timezone != null) preference.timezone = String(timezone);
        preference.exists = true;
        preference.version += 1;
        return { ...preferencePayload(), deduplicated: false };
      });
    },

    // Malformed and foreign IDs both refuse notification_not_found. Repeated ack retains the first read_at.
    async acknowledgeNotification({
      idempotency_key,
      notification_id,
    }: {
      idempotency_key: string;
      notification_id?: string | null;
    }) {
      return withIdem(idempotency_key, () => {
        const id = String(notification_id || "");
        const row = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
          ? notifications.find((candidate) => candidate.id === id)
          : null;
        if (!row) refuse("acknowledge-notification", "notification_not_found", { notification_id });
        if (row.read_at) return { ok: true, notification_id: row.id, read_at: row.read_at, deduplicated: true };
        row.read_at = nowIso();
        return { ok: true, notification_id: row.id, read_at: row.read_at, deduplicated: false };
      });
    },

    // Read misses share one refusal. Rename checks creator before version. Create uses the idempotency key as ID.
    async readDocConversation(
      {
        conversation_id,
        after_sequence = null,
        limit = 50,
      }: { conversation_id?: string | null; after_sequence?: number | null; limit?: number | null } = {},
      _options?: { signal?: AbortSignal },
    ) {
      refuseIfOutage("conversations", "read-doc-conversation");
      const id = String(conversation_id || "");
      const row = DOC_UUID.test(id) ? docConversations.get(id) : null;
      if (!row || !docVisibleTo(row, selfActor)) refuse("read-doc-conversation", "doc_conversation_not_found");
      // Match 0520:181-198 clamps and inclusive sequence >= after_sequence paging.
      const capped = Math.min(200, Math.max(1, typeof limit === "number" && Number.isInteger(limit) ? limit : 200));
      const after = Math.max(
        0,
        typeof after_sequence === "number" && Number.isInteger(after_sequence) ? after_sequence : 0,
      );
      const eligible = row.turns.filter((turn) => turn.sequence >= after);
      const page = eligible.slice(0, capped);
      const lastTurn = row.turns.at(-1);
      return {
        ok: true,
        identity: {
          id: row.id,
          title: row.title,
          visibility: row.visibility,
          pinned_at: row.pinned_at,
          archived_at: row.archived_at,
          version: row.version,
          created_by: row.created_by,
        },
        turns: page.map((turn) => ({ ...turn })),
        latest_sequence: lastTurn ? lastTurn.sequence : -1,
        // 0520:202-204 verbatim: `exists sequence >= v_after + count(returned)`.
        more: row.turns.some((turn) => turn.sequence >= after + page.length),
        effective_grants: docLiveGrants(row).map((grant) => ({
          grantee_actor: grant.grantee_actor,
          granted_at: grant.granted_at,
          granted_by_actor: grant.granted_by_actor,
        })),
        visible_conversation_count: docVisibleCount(selfActor),
      };
    },

    /**
     * `list-doc-conversations` (WR-000115, registry v32). A READ that names no
     * actor: the acting actor is derived by the record layer, so this fixture
     * derives it from `selfActor` and accepts no actor argument at all — an
     * argument the verb's `additionalProperties:false` schema would reject.
     *
     * The order is the store's: PINNED FIRST, then most recently updated. It is
     * produced here rather than left to the caller precisely so a client that
     * re-sorted would be caught by a test.
     */
    async listDocConversations(
      {
        cursor = null,
        limit = null,
        include_archived = null,
      }: { cursor?: string | null; limit?: number | null; include_archived?: boolean | null } = {},
      _options?: { signal?: AbortSignal },
    ) {
      refuseIfOutage("conversations", "list-doc-conversations");
      const capped = Math.min(100, Math.max(1, typeof limit === "number" && Number.isInteger(limit) ? limit : 25));
      const visible = [...docConversations.values()].filter((row) => docVisibleTo(row, selfActor));
      const eligible = include_archived === true ? visible : visible.filter((row) => !row.archived_at);
      const updatedAt = (row: DocConversationRow) => row.turns.at(-1)?.at ?? "";
      const ordered = [...eligible].sort((a, b) => {
        if (Boolean(a.pinned_at) !== Boolean(b.pinned_at)) return a.pinned_at ? -1 : 1;
        const byClock = String(updatedAt(b)).localeCompare(String(updatedAt(a)));
        return byClock !== 0 ? byClock : String(a.id).localeCompare(String(b.id));
      });
      // The cursor is OPAQUE to the caller. Here it is the id of the row the
      // next page starts at, encoded, so a client that tried to read or build
      // one would be reading a shape it was never given.
      let offset = 0;
      if (cursor !== null && cursor !== undefined && cursor !== "") {
        const decoded = parseAfterCursor(String(cursor));
        const at = decoded ? ordered.findIndex((row) => row.id === decoded.after) : undefined;
        if (!decoded || at === undefined || at < 0) {
          refuse("list-doc-conversations", "doc_conversation_cursor_invalid", { cursor });
        }
        offset = at + 1;
      }
      const page = ordered.slice(offset, offset + capped);
      const more = offset + page.length < ordered.length;
      const lastPage = page.at(-1);
      return {
        ok: true,
        conversations: page.map((row) => {
          const last = row.turns.at(-1);
          return {
            id: row.id,
            title: row.title,
            visibility: row.visibility,
            pinned_at: row.pinned_at,
            archived_at: row.archived_at,
            version: row.version,
            created_by: row.created_by,
            latest_sequence: last ? last.sequence : -1,
            latest_turn_at: last ? last.at : null,
          };
        }),
        more,
        next_cursor: more && lastPage ? btoa(JSON.stringify({ after: lastPage.id })) : null,
        visible_conversation_count: docVisibleCount(selfActor),
      };
    },

    // Read-only, server-scoped cards. Outage returns 503; opaque cursors encode the next row ID.
    // session_entry.auto_launch always remains false.
    async docOutcomeCards({ cursor = null, limit = null }: { cursor?: string | null; limit?: number | null } = {}) {
      refuseIfOutage("doc_outcome_cards", "read-doc-outcome-cards");
      const capped = Math.min(50, Math.max(1, typeof limit === "number" && Number.isInteger(limit) ? limit : 25));
      let offset = 0;
      if (cursor !== null && cursor !== undefined && cursor !== "") {
        const decoded = parseAfterCursor(String(cursor));
        const at = decoded ? OUTCOME_CARD_ROWS.findIndex((row) => row.card_id === decoded.after) : undefined;
        if (!decoded || at === undefined || at < 0) {
          refuse("read-doc-outcome-cards", "doc_outcome_cursor_invalid", { cursor });
        }
        offset = at + 1;
      }
      const page = OUTCOME_CARD_ROWS.slice(offset, offset + capped);
      const more = offset + page.length < OUTCOME_CARD_ROWS.length;
      const lastCard = page.at(-1);
      return {
        ok: true,
        schema_version: "doc-outcome-cards.v2",
        as_of: nowIso(),
        correlation_version: "sha256:fixture-doc-outcome-cards",
        more,
        next_cursor: more && lastCard ? btoa(JSON.stringify({ after: lastCard.card_id })) : null,
        cards: page.map((row) => structuredClone(row)),
      };
    },

    // Match closed find/find-and-catch-up schemas. No matches return 200 with six empty arrays and a note.
    async find(args: Record<string, unknown> = {}, _options?: { signal?: AbortSignal; searchRecords?: boolean }) {
      refuseIfOutage("search", "find");
      const keys = Object.keys(args || {});
      const extra = keys.filter((key) => key !== "query");
      if (extra.length > 0) refuse("find", "unregistered_operation_fields", { operation: "find", fields: extra });
      if (!("query" in (args || {})) || args.query === undefined || args.query === null || args.query === "") {
        refuse("find", "missing_required", { missing: ["query"], hint: 'this verb requires "query"' });
      }
      return searchFind(String(args.query));
    },

    async findAndCatchUp(args: Record<string, unknown> = {}) {
      refuseIfOutage("search", "find-and-catch-up");
      const keys = Object.keys(args || {});
      const extra = keys.filter((key) => key !== "query" && key !== "limit" && key !== "ref");
      if (extra.length > 0) {
        refuse("find-and-catch-up", "unregistered_operation_fields", { operation: "find-and-catch-up", fields: extra });
      }
      const limit = args.limit === undefined ? 20 : args.limit;
      if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 50) {
        refuse("find-and-catch-up", "invalid_limit", { hint: "limit must be an integer from 1 to 50" });
      }
      const query = typeof args.query === "string" ? args.query : "";
      if (query.trim() === "" || query.length > 200) {
        refuse("find-and-catch-up", "invalid_query", {
          hint: "query must be a nonempty string of at most 200 characters",
        });
      }
      const payload = searchFind(query);
      const candidates = searchCandidates(payload);
      if (candidates.length === 0) {
        const retired =
          payload.parties.filter((row) => row.merged === true).length +
          payload.organizations.filter((row) => row.all_retired).length;
        return {
          state: "not_found",
          query,
          candidates: [],
          retired_matches: retired,
          hint: retired > 0 ? "Only previous names matched." : "No current match.",
        };
      }
      if (candidates.length === 1 || candidates.some((candidate) => candidate.target === args.ref)) {
        const match = candidates.find((candidate) => candidate.target === args.ref) ?? candidates[0];
        if (!match) throw new Error("Expected at least one candidate");
        return {
          state: "completed",
          query,
          match: { kind: match.kind, name: match.name, target: match.target },
          catch_up: {
            subject: { type: match.kind, id: `demo-${match.kind}-catch-up` },
            timeline: [
              {
                entry_kind: "event",
                occurred_at: "2026-08-19T12:51:04.522Z",
                actor: "hermes-pilot",
                verb: "record-finding",
                summary: "verified",
                detail: null,
                owed: null,
              },
            ],
          },
        };
      }
      const shown = candidates.slice(0, Math.min(limit, SEARCH_CAPS.candidates));
      return {
        state: "needs_disambiguation",
        query,
        candidate_count: candidates.length,
        candidates: shown.map((row) => ({ kind: row.kind, name: row.name, target: row.target })),
        candidates_truncated: shown.length < candidates.length,
        hint: "Choose one exact target and call catch-me-up; this verb never guesses.",
      };
    },

    async createDocConversation({
      idempotency_key,
      title,
      visibility = "private",
    }: {
      idempotency_key?: string;
      title?: string;
      visibility?: string;
    } = {}) {
      docGuardKey("create-doc-conversation", idempotency_key, { title, visibility });
      return withIdem(idempotency_key, () => {
        const key = String(idempotency_key || "");
        if (!DOC_UUID.test(key)) {
          refuse("create-doc-conversation", "doc_conversation_idempotency_key_invalid", { idempotency_key });
        }
        const name = String(title ?? "").trim();
        if (name.length < 1 || name.length > 200) {
          refuse("create-doc-conversation", "doc_conversation_title_invalid", { title });
        }
        if (visibility !== undefined && visibility !== "private" && visibility !== "shared") {
          refuse("create-doc-conversation", "doc_conversation_visibility_invalid", { visibility });
        }
        const shared = visibility === "shared";
        // Shared creation inserts only a header (0523:75-78), never a grant.
        // Reads still require creator-or-unrevoked-grant (0520:186-189). The idempotency key is the row ID.
        docConversations.set(
          key,
          docConversation({
            id: key,
            title: name,
            version: 1,
            created_by: selfActor,
            turns: [],
            visibility: shared ? "shared" : "private",
            grants: [],
          }),
        );
        return { ok: true, conversation_id: key, title: name, visibility: shared ? "shared" : "private", version: 1 };
      });
    },

    async shareDocConversation({
      idempotency_key,
      conversation_id,
      grantee_slug,
      granted,
    }: {
      idempotency_key?: string;
      conversation_id?: string;
      grantee_slug?: string;
      granted?: boolean;
    } = {}) {
      docGuardKey("share-doc-conversation", idempotency_key, { conversation_id, grantee_slug, granted });
      return withIdem(idempotency_key, () => {
        const verb = "share-doc-conversation";
        const id = String(conversation_id || "");
        if (!DOC_UUID.test(id)) refuse(verb, "doc_conversation_id_invalid", { conversation_id });
        const slug = String(grantee_slug ?? "").trim();
        if (!slug) refuse(verb, "doc_conversation_grantee_slug_invalid", { grantee_slug });
        const row = docConversations.get(id);
        if (!row || !docVisibleTo(row, selfActor)) refuse(verb, "doc_conversation_not_found");
        if (row.created_by !== selfActor) refuse(verb, "doc_conversation_creator_only", { conversation_id: id });
        if (!DOC_ACTORS.includes(slug)) refuse(verb, "doc_conversation_grantee_not_found", { grantee_slug: slug });
        if (slug === row.created_by) refuse(verb, "doc_conversation_grantee_is_creator", { grantee_slug: slug });
        const live = docLiveGrants(row).find((grant) => grant.grantee_actor === slug);
        // Granting twice and revoking twice are NOT refusals: the store answers
        // both with `already: true`, having written nothing the second time.
        if (granted === true) {
          if (live) {
            return {
              ok: true,
              conversation_id: id,
              grantee_slug: slug,
              already: true,
              granted: true,
              visibility: row.visibility,
            };
          }
          row.grants.push({ grantee_actor: slug, granted_at: nowIso(), granted_by_actor: selfActor, revoked_at: null });
          // 0523:181-183: a grant OVERWRITES the column to 'shared'. It is not
          // recomputed, and it does not bump the version.
          row.visibility = "shared";
          return {
            ok: true,
            conversation_id: id,
            grantee_slug: slug,
            already: false,
            granted: true,
            visibility: row.visibility,
          };
        }
        if (!live) {
          return {
            ok: true,
            conversation_id: id,
            grantee_slug: slug,
            already: true,
            granted: false,
            visibility: row.visibility,
          };
        }
        // Revoked, never deleted: the row stays and carries when it ended.
        live.revoked_at = nowIso();
        docRecomputeVisibility(row);
        return {
          ok: true,
          conversation_id: id,
          grantee_slug: slug,
          already: false,
          granted: false,
          visibility: row.visibility,
        };
      });
    },

    async renameDocConversation({
      idempotency_key,
      conversation_id,
      base_version,
      title,
      pinned,
      archived,
    }: {
      idempotency_key?: string;
      conversation_id?: string;
      base_version?: unknown;
      title?: string;
      pinned?: boolean;
      archived?: boolean;
    } = {}) {
      docGuardKey("rename-doc-conversation", idempotency_key, {
        conversation_id,
        base_version,
        title,
        pinned,
        archived,
      });
      return withIdem(idempotency_key, () => {
        const verb = "rename-doc-conversation";
        const id = String(conversation_id || "");
        if (!DOC_UUID.test(id)) refuse(verb, "doc_conversation_id_invalid", { conversation_id });
        let name: string | undefined;
        if (title !== undefined) {
          name = String(title ?? "").trim();
          if (name.length < 1 || name.length > 200) refuse(verb, "doc_conversation_title_invalid", { title });
        }
        const row = docConversations.get(id);
        if (!row || !docVisibleTo(row, selfActor)) refuse(verb, "doc_conversation_not_found");
        // BEFORE the comparison and before any write: a non-creator's rename
        // leaves the version exactly where it was.
        if (row.created_by !== selfActor) refuse(verb, "doc_conversation_creator_only", { conversation_id: id });
        if (name === undefined && pinned === undefined && archived === undefined) {
          refuse(verb, "doc_conversation_no_change_requested", { conversation_id: id });
        }
        if (!Number.isInteger(base_version) || base_version !== row.version) {
          refuse(verb, VERSION_CONFLICT, { conversation_id: id, current_version: row.version });
        }
        if (name !== undefined) {
          // The PRIOR title, appended to an immutable history no verb reads back.
          docTitleRevisions.push({
            conversation_id: id,
            title: row.title,
            version: row.version,
            recorded_at: nowIso(),
          });
          row.title = name;
        }
        if (pinned !== undefined) row.pinned_at = pinned === true ? nowIso() : null;
        if (archived !== undefined) row.archived_at = archived === true ? nowIso() : null;
        row.version += 1;
        return {
          ok: true,
          conversation_id: id,
          version: row.version,
          title: row.title,
          pinned_at: row.pinned_at,
          archived_at: row.archived_at,
        };
      });
    },

    async startReview({
      workspace_kind,
      account_client_id,
      idempotency_key,
    }: {
      workspace_kind: string;
      account_client_id?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const session: ReviewSession = {
          session_id: `review-${reviewSeq++}`,
          workspace_kind,
          account_client_id: account_client_id || null,
          started_at: nowIso(),
          status: "open",
          items: [],
        };
        reviewSessions.set(session.session_id, session);
        return { ok: true, ...session };
      });
    },

    async reviewDeal({
      session_id,
      deal,
      disposition,
      note,
      idempotency_key,
    }: {
      session_id: string;
      deal: string;
      disposition: string;
      note?: string | null;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const session = reviewSessions.get(session_id);
        if (session?.status !== "open") throw new Error("review session is not open");
        session.items = session.items.filter((i) => i.deal !== deal);
        session.items.push({ deal, disposition, note: note || null });
        return { ok: true, session_id, deal_id: deal, disposition };
      });
    },

    async endReview({
      session_id,
      status = "completed",
      idempotency_key,
    }: {
      session_id: string;
      status?: string;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const session = reviewSessions.get(session_id);
        if (!session) throw new Error(`unknown review session ${session_id}`);
        session.status = status;
        session.ended_at = nowIso();
        lastCallAt = session.ended_at;
        return {
          ok: true,
          session_id,
          status,
          reviewed: session.items.filter((i) => i.disposition === "reviewed").length,
          skipped: session.items.filter((i) => i.disposition === "skipped").length,
        };
      });
    },

    async getMarketDealChoices(accountId: string) {
      return {
        markets: [...markets],
        locations: [...fixtureLocations(accountId).values()].map(({ id, name }): [string, string] => [id, name]),
      };
    },

    async searchPeople(query: string, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const needle = query.trim().toLowerCase();
      return needle ? [...people].filter(([, name]) => name.toLowerCase().includes(needle)) : [];
    },

    async setMarketAgent(
      args: { deal: string; idempotency_key?: string } & (
        | { agent_party_id: string | null; seen_change_id: number }
        | { agent_name?: string | null; market?: string | null; base_version?: unknown }
      ),
    ) {
      return withIdem(args.idempotency_key ?? uuidv4(), () => {
        const d = getDealOrThrow(args.deal);
        if ("agent_party_id" in args) {
          guardDealSeen("set-market-agent", d, args.seen_change_id);
          const name = args.agent_party_id === null ? null : people.get(args.agent_party_id);
          if (name === undefined) refuse("set-market-agent", "not_found", {}, 404);
          d.market_agent = name;
        } else {
          guardVersion(d, args.base_version);
          d.market_agent = args.agent_name ?? null;
          if (args.market) d.market = args.market;
        }
        d.version += 1;
        return { ok: true, deal_id: d.id, market_agent: d.market_agent };
      });
    },

    async setNationalAccountOwner({
      account_client_id,
      owner,
      base_version,
      idempotency_key,
    }: {
      account_client_id: string;
      owner: string;
      base_version: number;
      idempotency_key?: string;
      next_deal_save?: boolean;
    }) {
      return withIdem(idempotency_key ?? uuidv4(), () => {
        const account = accounts.get(account_client_id);
        if (!account) refuse("set-national-account-owner", "not_found", {}, 404);
        guardSeen("set-national-account-owner", account, base_version);
        if (account.owner === owner) return { ok: true, account_client_id, owner };
        account.owner = owner;
        account.version += 1;
        for (const d of deals.values()) if (d.account_client_id === account_client_id) d.account_owner = owner;
        return { ok: true, account_client_id, owner };
      });
    },

    async createNationalAccount({
      name,
      owner,
      company_id,
      force_new,
      idempotency_key,
    }: {
      name: string;
      owner: string;
      company_id?: string;
      force_new?: boolean;
      idempotency_key?: string;
      next_deal_save?: boolean;
    }) {
      return withIdem(idempotency_key ?? uuidv4(), () => {
        const locations = fixtureLocations();
        const label = name.trim();
        if (company_id && accounts.has(company_id)) {
          refuse("create-national-account", "already_national_account", {}, 409);
        }
        const company = company_id ? locations.get(company_id) : undefined;
        if (company_id && company?.kind !== "company") refuse("create-national-account", "not_found", {}, 404);
        if (!company_id && !force_new) {
          const companies = new Map(
            [...locations.values()]
              .filter((location) => location.kind === "company")
              .map(({ id, name }) => [id, { id, name, is_national_account: false }]),
          );
          for (const { id, name } of accounts.values()) companies.set(id, { id, name, is_national_account: true });
          const candidates = [...companies.values()].filter(({ name }) => name.toLowerCase() === label.toLowerCase());
          if (candidates.length) return { needs_confirm: true, candidates };
        }
        const id = company?.id ?? `demo-account-${uuidv4()}`;
        const accountName = company?.name ?? label;
        accounts.set(id, { id, ref: id, name: accountName, owner, version: 1 });
        return { ok: true, account_client_id: id, account_client_ref: id, name: accountName, owner };
      });
    },

    async createNationalMarketDeal(
      args: { account_client_id?: string; phase?: string | null; idempotency_key?: string } & (
        | ({
            next_deal_save?: boolean;
            name: string;
            market_id: string;
            owner: string | null;
            reason?: string;
            market_agent_id?: string;
          } & ({ client_id: string } | { new_location: Omit<FixtureLocation, "id"> }))
        | {
            deal_name?: string | null;
            client_name?: string | null;
            deal_type?: string | null;
            segment?: string | null;
            market?: string | null;
          }
      ),
    ) {
      return withIdem(args.idempotency_key ?? uuidv4(), () => {
        const account = accounts.get(args.account_client_id ?? fixtureAccountId);
        if (!account) refuse("create-national-market-deal", "not_found", {}, 404);
        let result: ReturnType<typeof addDeal>;
        if ("market_id" in args) {
          const market = markets.get(args.market_id);
          const agent = args.market_agent_id ? people.get(args.market_agent_id) : undefined;
          const location =
            "client_id" in args
              ? fixtureLocations(account.id).get(args.client_id)
              : { ...args.new_location, id: `demo-location-${uuidv4()}`, name: args.new_location.name.trim() };
          if (!market || !location?.name || (args.market_agent_id && !agent)) {
            refuse("create-national-market-deal", "not_found", {}, 404);
          }
          result = addDeal(
            {
              name: args.name,
              phase: columnBySlug(args.phase)?.value ?? args.phase ?? null,
              owner: args.owner,
              deal_type: "Startup",
              market,
              ...(args.reason && { reason: args.reason }),
            },
            account,
            location,
            agent,
          );
        } else {
          result = addDeal(
            {
              name: args.deal_name ?? null,
              client: args.client_name ?? null,
              deal_type: args.deal_type || "Startup",
              phase: args.phase || "On Deck",
              segment: args.segment ?? null,
              market: args.market ?? null,
            },
            account,
          );
        }
        return { ok: true, deal_id: result.deal.id, client_ref: result.deal.client_ref, account_client_id: account.id };
      });
    },

    // Revert requires the latest event for a BASED_FIELDS cell; otherwise refuse event_not_revertible
    // or newer_change_exists. Append a correction event and advance lastFieldEvent, preserving history.
    async revertDealField({ event_id, idempotency_key }: { event_id: string; idempotency_key: string }) {
      return withIdem(idempotency_key, () => {
        const event = events.find((e) => e.id === event_id);
        if (event?.subject_type !== "deal" || !event.field || !BASED_FIELDS.includes(event.field)) {
          const error: FixtureError = new Error("fixture revert-deal-field refused: event_not_revertible");
          error.payload = { error: "event_not_revertible", hint: "The server does not undo this kind of change." };
          throw error;
        }
        const latestId = lastFieldEvent.get(`${event.subject_id}|${event.field}`) || null;
        if (latestId !== event.id) {
          const error: FixtureError = new Error("fixture revert-deal-field refused: newer_change_exists");
          error.payload = {
            error: "newer_change_exists",
            hint: "Open the deal and review the newer value before changing it.",
          };
          throw error;
        }
        const d = getDealOrThrow(event.subject_id);
        if (event.field === "operating_state" && isOperatingStateValue(event.old_value)) {
          const prior = event.old_value;
          d.operating_state = prior.state;
          d.parking_reason = prior.reason || null;
          d.parking_note = prior.note || null;
          d.parked_at = prior.state === "parked" ? nowIso() : null;
          d.parked_by = prior.state === "parked" ? selfActor : null;
        } else {
          d[event.field] = event.old_value;
        }
        if (d.account_client_id) d.version += 1;
        const applied = pushEvent({
          actor: selfActor,
          verb: "revert-deal-field",
          subject_id: d.id,
          field: event.field,
          old_value: event.new_value,
          new_value: event.old_value,
        });
        return {
          ok: true,
          deal_id: d.id,
          field: event.field,
          reverted_event_id: event.id,
          old_value: event.new_value,
          new_value: event.old_value,
          event_id: applied.id,
          event_recorded_at: applied.recorded_at,
        };
      });
    },

    async getPendingConfirms() {
      return { proposals: pendingConfirms.map((p) => ({ ...p })) };
    },

    async getCallContext({ deal_ids }: { deal_ids?: string[] }) {
      const wanted = new Set(deal_ids || []);
      return {
        deals: [...deals.values()]
          .filter((deal) => wanted.has(deal.id) && (deal.operating_state || "active") === "active")
          .map((deal) => ({
            id: deal.id,
            name: deal.name,
            owner: deal.owner || null,
            operating_state: "active",
            participants: empty(),
          })),
      };
    },

    async resolvePostCallCandidate({
      candidate_id,
      accept,
      idempotency_key,
    }: {
      candidate_id: string;
      accept: boolean;
      idempotency_key: string;
    }) {
      return client.resolveConfirm({ proposal_id: candidate_id, accept, idempotency_key });
    },

    async readCallOutcomes() {
      return {
        schema_version: "call-outcomes.v1",
        send: false,
        calls: callOutcomes.filter((call) => !call.reviewed).map((call) => structuredClone(call)),
      };
    },

    async undoCallChange({ candidate_id }: { candidate_id: string }) {
      const change = callOutcomes.flatMap((call) => call.applied).find((item) => item.candidate_id === candidate_id);
      if (!change) throw Object.assign(new Error("Unknown call change."), { payload: { error: "not_found" } });
      change.undone_at ||= new Date().toISOString();
      return { ok: true, candidate_id, undone: true };
    },

    async reviewCallOutcome({ session_id }: { session_id: string }) {
      const call = callOutcomes.find((item) => item.session_id === session_id);
      if (call) call.reviewed = true;
      return { ok: true, session_id, reviewed: true };
    },

    async resolveConfirm({
      proposal_id,
      accept,
      idempotency_key,
    }: {
      proposal_id: string;
      accept: boolean;
      idempotency_key: string;
    }) {
      return withIdem(idempotency_key, () => {
        const idx = pendingConfirms.findIndex((p) => p.id === proposal_id);
        if (idx < 0) return { status: "ok", event: null };
        const p = pendingConfirms[idx];
        if (!p) return { status: "ok", event: null };
        pendingConfirms.splice(idx, 1);
        if (!accept) {
          return {
            status: "ok",
            event: pushEvent({
              actor: selfActor,
              verb: "skip-confirm",
              subject_id: p.deal_id,
              field: null,
              old_value: null,
              new_value: p.id,
            }),
          };
        }
        if (p.verb === "patch-deal-field") {
          const deal = String(p.args.deal ?? "");
          const field = String(p.args.field ?? "");
          return applyFieldWrite({
            deal,
            field,
            value: p.args.value,
            base_event_id: lastFieldEvent.get(`${deal}|${field}`) || null,
            actor: selfActor,
            verb: "patch-deal-field",
          });
        }
        if (p.verb === "set-next-step") {
          const deal = String(p.args.deal ?? "");
          const text = String(p.args.text ?? "");
          const d = getDealOrThrow(deal);
          const old = d.next_step;
          if (old?.trim()) {
            ensureThread(deal).unshift({
              id: `n-${dealStore.noteSeq++}`,
              kind: "archived_step",
              actor: selfActor,
              text: old,
              recorded_at: nowIso(),
            });
          }
          d.next_step = text;
          d.last_touch = nowIso().slice(0, 10);
          const e = pushEvent({
            actor: selfActor,
            verb: "set-next-step",
            subject_id: deal,
            field: "next_step",
            old_value: old,
            new_value: text,
          });
          pushHistory(deal, selfActor, `set next step to "${text}"`, e.recorded_at);
          return { status: "ok", event: e };
        }
        if (p.verb === "create-deal") {
          return client.createDeal({
            name: String(p.args.name ?? ""),
            idempotency_key: uuidv4(),
          });
        }
        return { status: "ok", event: null };
      });
    },

    async simulatePartnerCall() {
      const steps: { at: number; run: () => void }[] = [];
      const closingDemo = getDealOrThrow("d05");
      const diligenceDemo = getDealOrThrow("d20");

      steps.push({
        at: 400,
        run: () => {
          const expires = new Date(Date.now() + 12000).toISOString();
          leases.set(`${partnerActor}|d05|next_step`, {
            actor: partnerActor,
            deal_id: "d05",
            field: "next_step",
            expires_at: expires,
          });
        },
      });

      steps.push({
        at: 1500,
        run: () => {
          const expires = new Date(Date.now() + 10000).toISOString();
          leases.set(`${partnerActor}|d05|next_step`, {
            actor: partnerActor,
            deal_id: "d05",
            field: "next_step",
            expires_at: expires,
          });
        },
      });

      steps.push({
        at: 3300,
        run: () => {
          const old = closingDemo.next_step;
          if (old?.trim()) {
            ensureThread("d05").unshift({
              id: `n-${dealStore.noteSeq++}`,
              kind: "archived_step",
              actor: partnerActor,
              text: old,
              recorded_at: nowIso(),
            });
          }
          closingDemo.next_step = "Synthetic signature received";
          closingDemo.next_date = "2026-02-01";
          closingDemo.last_touch = nowIso().slice(0, 10);
          pushEvent({
            actor: partnerActor,
            verb: "set-next-step",
            subject_id: "d05",
            field: "next_step",
            old_value: old,
            new_value: closingDemo.next_step,
          });
          pushEvent({
            actor: partnerActor,
            verb: "patch-deal-field",
            subject_id: "d05",
            field: "next_date",
            old_value: "2026-08-09",
            new_value: "2026-02-01",
          });
          pushHistory("d05", partnerActor, "set synthetic next step");
          leases.delete(`${partnerActor}|d05|next_step`);
        },
      });

      steps.push({
        at: 5000,
        run: () => {
          void diligenceDemo;
          const expires = new Date(Date.now() + 8000).toISOString();
          leases.set(`${partnerActor}|d20|next_step`, {
            actor: partnerActor,
            deal_id: "d20",
            field: "next_step",
            expires_at: expires,
          });
        },
      });

      // call ended: distill proposals (nothing writes without a tap)
      steps.push({
        at: 7200,
        run: () => {
          pendingConfirms = [
            {
              id: `p-${confirmSeq++}`,
              label: "Demo Family Clinic → phase Closed?",
              deal_id: "d05",
              verb: "patch-deal-field",
              args: { deal: "d05", field: "phase", value: "Closed" },
            },
            {
              id: `p-${confirmSeq++}`,
              label: 'Demo Specialty Clinic → next step "accept the sample term"?',
              deal_id: "d23",
              verb: "set-next-step",
              args: { deal: "d23", text: "accept the sample term" },
            },
            {
              id: `p-${confirmSeq++}`,
              label: 'New deal "Demo Wellness Practice" - create?',
              deal_id: "",
              verb: "create-deal",
              args: { name: "Demo Wellness Practice" },
            },
          ];
        },
      });

      steps.push({
        at: 12500,
        run: () => {
          for (const k of [...leases.keys()]) {
            if (k.startsWith(`${partnerActor}|`)) leases.delete(k);
          }
        },
      });

      return { steps };
    },

    async readDealUpdateReviews() {
      return { schema_version: "deal-update-reviews.v1", proposals: empty() };
    },
    async reviewDealUpdate() {
      throw Object.assign(new Error("Assessment not found"), { payload: { error: "assessment_not_found" } });
    },

    async listEmailProposals(args?: Parameters<EmailProposalsFixture["listEmailProposals"]>[0]) {
      return (await emails()).listEmailProposals(args);
    },
    async previewEmailNextStep(args: Parameters<EmailProposalsFixture["previewEmailNextStep"]>[0]) {
      return (await emails()).previewEmailNextStep(args);
    },
    async previewEmailDealProgress(args: Parameters<EmailProposalsFixture["previewEmailDealProgress"]>[0]) {
      return (await emails()).previewEmailDealProgress(args);
    },
    async previewEmailFiling(args: Parameters<EmailProposalsFixture["previewEmailFiling"]>[0]) {
      return (await emails()).previewEmailFiling(args);
    },
    async snoozeEmailProposal(args: Parameters<EmailProposalsFixture["snoozeEmailProposal"]>[0]) {
      return (await emails()).snoozeEmailProposal(args);
    },
    async handleEmailProposal(args: Parameters<EmailProposalsFixture["handleEmailProposal"]>[0]) {
      return (await emails()).handleEmailProposal(args);
    },
    async confirmEmailFiling(args: Parameters<EmailProposalsFixture["confirmEmailFiling"]>[0]) {
      return (await emails()).confirmEmailFiling(args);
    },
    async confirmEmailNextStep(args: Parameters<EmailProposalsFixture["confirmEmailNextStep"]>[0]) {
      return (await emails()).confirmEmailNextStep(args);
    },
    async confirmEmailDealProgress(args: Parameters<EmailProposalsFixture["confirmEmailDealProgress"]>[0]) {
      return (await emails()).confirmEmailDealProgress(args);
    },
    async dismissEmailProposal(args: Parameters<EmailProposalsFixture["dismissEmailProposal"]>[0]) {
      return (await emails()).dismissEmailProposal(args);
    },
    async editEmailDraft(args: Parameters<EmailProposalsFixture["editEmailDraft"]>[0]) {
      return (await emails()).editEmailDraft(args);
    },
    async submitEmailDraft(args: Parameters<EmailProposalsFixture["submitEmailDraft"]>[0]) {
      return (await emails()).submitEmailDraft(args);
    },
  };

  return opts.docContext === false ? client : observeDocClient(client);
}

export type FixtureClient = Awaited<ReturnType<typeof createFixtureClient>>;
