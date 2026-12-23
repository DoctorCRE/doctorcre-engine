import { businessDay } from "./business-date.ts";
import { uuidv4 } from "./uuid.ts";

type FixtureError = Error & { status?: number; payload?: Record<string, unknown> };

function empty<T = unknown>(): T[] {
  return [];
}
function nullable<T>(value: T | null = null): T | null {
  return value;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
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

function workflowTodoHistoryAction(action: string, wasCompletedOrSkipped: boolean) {
  switch (action) {
    case "complete":
      return "completed";
    case "reopen":
      return wasCompletedOrSkipped ? "reopened" : undefined;
    case "skip":
      return "skipped";
  }
}

export function fixtureKnowledge(actor: string) {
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
      const historyAction = workflowTodoHistoryAction(action, wasCompletedOrSkipped);
      if (historyAction) {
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
