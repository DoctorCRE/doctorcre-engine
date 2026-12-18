const ASSURANCE_CONTRACT = {
  schema_version: "assurance-health.v1",
  required_keys: [
    "schema_version",
    "scope",
    "state",
    "green",
    "state_reason",
    "capability_stage",
    "capability_stage_attributable_to_findings",
    "workflow_truth",
    "owner",
    "evidence",
    "failing_layers",
    "indeterminate_layers",
    "missing_layers",
    "unbindable_layers",
    "reasons",
    "impact",
    "recovery",
  ],
  states: ["healthy", "degraded", "failed", "unknown", "disabled", "not-yet-operational"],
  capability_stages: ["act", "draft", "read", "unavailable"],
  owner_keys: ["kind", "ref"],
  workflow_truth: {
    unavailable_keys: ["available", "source", "reason"],
    available_keys: ["available", "source", "state", "enabled", "admissible_modes"],
    states: [
      "unknown",
      "conflict",
      "undeclared",
      "unregistered",
      "declared_disabled",
      "enabled_shadow_only",
      "enabled_canary_eligible",
      "enabled_live_eligible",
      "operational",
    ],
  },
  evidence_states: [
    "unreadable",
    "missing",
    "mismatched",
    "unbindable",
    "conflicting",
    "refused_substitute",
    "failed",
    "error",
    "skipped",
    "untested",
    "self_attested",
    "indistinct",
    "stale",
    "passing",
  ],
  evidence_statuses: ["pass", "fail", "skipped", "untested", "error", "conflicting"],
  absent_evidence_keys: ["layer", "state", "present", "scope"],
  present_evidence_keys: [
    "layer",
    "state",
    "present",
    "status",
    "basis",
    "scope",
    "subject_ref",
    "evaluator_ref",
    "evidence_ref",
    "evidence_digest",
    "observed_at",
    "expires_at",
    "incident_refs",
    "recovery_refs",
  ],
  layer_details: {
    artifact_assessment: ["repository_commit_sha", "repository_tree_sha", "reviewer_fact_id"],
    execution_assessment: ["attempt_id", "envelope_digest", "plan_hash"],
    controller_assessment: ["controller_state", "readback_source", "readback_at"],
    candidate_outcome_oracle: [
      "governed_data_ref",
      "environment",
      "expected_result_ref",
      "equivalence_comparator",
      "component_versions",
    ],
    activation_readback: ["activation_id", "readback_source", "readback_at"],
    actual_business_outcome: ["outcome_feedback_ref", "outcome_feedback_hash", "acceptance_receipt_id"],
  },
  layer_bases: {
    artifact_assessment: "independent_artifact_review",
    execution_assessment: "attempt_receipt_execution_evidence",
    controller_assessment: "controller_readback",
    candidate_outcome_oracle: "candidate_outcome_oracle_receipt",
    activation_readback: "activation_readback",
    actual_business_outcome: "accepted_sourced_outcome_feedback_receipt",
  },
  impact_keys: ["scope_limited_to", "withdrawn_stages"],
  recovery_keys: ["required_evidence"],
} as const;

export type AssuranceLayer = keyof typeof ASSURANCE_CONTRACT.layer_details;

export type AssuranceScope = {
  workflow_key: string;
  workflow_version: number;
  work_request_id?: string | undefined;
};

export type AssuranceEvidenceSummary = {
  layer: AssuranceLayer;
  state: string;
  age: string;
  expired: boolean;
  fresh: boolean;
};

export type AssuranceHealthView = {
  state: string;
  green: boolean;
  scope: AssuranceScope | null;
  reason: string;
  capability_stage?: string | undefined;
  evidence: AssuranceEvidenceSummary[];
};

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

const exact = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

const includes = (allowed: readonly string[], value: unknown): value is string =>
  typeof value === "string" && allowed.includes(value);

function validScope(scope: unknown): scope is AssuranceScope {
  const hasRequestId = isRecord(scope) && Object.hasOwn(scope, "work_request_id");
  const keys = hasRequestId
    ? ["workflow_key", "workflow_version", "work_request_id"]
    : ["workflow_key", "workflow_version"];
  if (!exact(scope, keys)) return false;
  if (typeof scope.workflow_key !== "string" || scope.workflow_key.length < 1 || scope.workflow_key.length > 255) {
    return false;
  }
  if (
    typeof scope.workflow_version !== "number" ||
    !Number.isSafeInteger(scope.workflow_version) ||
    scope.workflow_version < 1
  ) {
    return false;
  }
  if (hasRequestId && (typeof scope.work_request_id !== "string" || !/^WR-[0-9]{1,12}$/.test(scope.work_request_id))) {
    return false;
  }
  return true;
}

export function assuranceHealthRequest(args: unknown): { scope: AssuranceScope } {
  const scope = isRecord(args) ? args.scope : undefined;
  if (!exact(args, ["scope"]) || !validScope(scope)) {
    throw new TypeError("read-assurance-health requires an exact workflow scope");
  }
  return { scope: { ...scope } };
}

export const ASSURANCE_LAYERS: readonly AssuranceLayer[] = Object.freeze([
  "artifact_assessment",
  "execution_assessment",
  "controller_assessment",
  "candidate_outcome_oracle",
  "activation_readback",
  "actual_business_outcome",
]);

const text = (v: unknown): v is string => typeof v === "string" && v.length > 0;

function instant(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(v);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = Number(match[7] ?? 0);
  const offsetMinute = Number(match[8] ?? 0);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const monthDays = days[month - 1];
  return (
    year > 0 &&
    monthDays !== undefined &&
    day >= 1 &&
    day <= monthDays &&
    hour < 24 &&
    minute < 60 &&
    second < 60 &&
    offsetHour < 24 &&
    offsetMinute < 60 &&
    Number.isFinite(Date.parse(v))
  );
}

const digest = (v: unknown): v is string => typeof v === "string" && /^sha256:[a-f0-9]{64}$/.test(v);

const list = (v: unknown, allowed: readonly string[]): v is string[] =>
  Array.isArray(v) && v.every((item) => includes(allowed, item)) && new Set(v).size === v.length;

const refs = (v: unknown): v is string[] => Array.isArray(v) && v.every(text);

function sameScope(a: unknown, b: unknown): boolean {
  return (
    validScope(a) &&
    validScope(b) &&
    a.workflow_key === b.workflow_key &&
    a.workflow_version === b.workflow_version &&
    a.work_request_id === b.work_request_id
  );
}

function validProjectionHeader(answer: Record<string, unknown>, scope: AssuranceScope): boolean {
  const c = ASSURANCE_CONTRACT;
  if (
    !exact(answer, c.required_keys) ||
    answer.schema_version !== c.schema_version ||
    !sameScope(answer.scope, scope) ||
    !includes(c.states, answer.state) ||
    typeof answer.green !== "boolean" ||
    answer.green !== (answer.state === "healthy")
  ) {
    return false;
  }
  return (
    text(answer.state_reason) &&
    includes(c.capability_stages, answer.capability_stage) &&
    includes(c.capability_stages, answer.capability_stage_attributable_to_findings) &&
    exact(answer.owner, c.owner_keys) &&
    answer.owner.kind === "record_layer" &&
    answer.owner.ref === "ops.assurance_health_evidence"
  );
}

function validWorkflowTruth(answer: Record<string, unknown>): Record<string, unknown> | null {
  const c = ASSURANCE_CONTRACT;
  const truth = answer.workflow_truth;
  if (!isRecord(truth) || truth.source !== "V5-F09 workflow census") return null;
  if (truth.available === false) {
    const validUnavailable =
      exact(truth, c.workflow_truth.unavailable_keys) &&
      text(truth.reason) &&
      answer.state === "unknown" &&
      answer.capability_stage === "unavailable";
    return validUnavailable ? truth : null;
  }
  if (truth.available === true) {
    const validAvailable =
      exact(truth, c.workflow_truth.available_keys) &&
      includes(c.workflow_truth.states, truth.state) &&
      typeof truth.enabled === "boolean" &&
      list(truth.admissible_modes, ["shadow", "canary", "live"]) &&
      (!["unknown", "conflict", "undeclared"].includes(truth.state) || answer.state === "unknown") &&
      (answer.state === "disabled") === (truth.state === "declared_disabled");
    return validAvailable ? truth : null;
  }
  return null;
}

function validPresentEvidence(row: Record<string, unknown>, layer: AssuranceLayer): boolean {
  const c = ASSURANCE_CONTRACT;
  const details = c.layer_details[layer];
  if (
    !exact(row, [...c.present_evidence_keys, ...details]) ||
    !includes(c.evidence_statuses, row.status) ||
    row.basis !== c.layer_bases[layer] ||
    !text(row.subject_ref) ||
    !text(row.evaluator_ref) ||
    !text(row.evidence_ref) ||
    !digest(row.evidence_digest)
  ) {
    return false;
  }
  if (
    !instant(row.observed_at) ||
    !instant(row.expires_at) ||
    Date.parse(row.expires_at) <= Date.parse(row.observed_at) ||
    !refs(row.incident_refs) ||
    !refs(row.recovery_refs)
  ) {
    return false;
  }
  const validDetails = details.every((key) => (key === "component_versions" ? isRecord(row[key]) : text(row[key])));
  return validDetails && (!Object.hasOwn(row, "readback_at") || instant(row.readback_at));
}

function validEvidenceLayers(
  evidence: unknown,
  scope: AssuranceScope,
): { evidence: Record<string, Record<string, unknown>>; passingCount: number } | null {
  const c = ASSURANCE_CONTRACT;
  if (!exact(evidence, ASSURANCE_LAYERS)) return null;
  const identities = new Set<string>();
  const digests = new Set<string>();
  const rows: Record<string, Record<string, unknown>> = {};
  for (const layer of ASSURANCE_LAYERS) {
    const row = evidence[layer];
    if (
      !isRecord(row) ||
      typeof row.present !== "boolean" ||
      row.layer !== layer ||
      !sameScope(row.scope, scope) ||
      !includes(c.evidence_states, row.state)
    ) {
      return null;
    }
    if (!row.present) {
      if (!exact(row, c.absent_evidence_keys) || !["missing", "unbindable"].includes(row.state)) return null;
    } else if (!validPresentEvidence(row, layer)) {
      return null;
    }
    if (row.state === "passing") {
      if (
        !row.present ||
        row.status !== "pass" ||
        row.subject_ref === row.evaluator_ref ||
        (layer === "actual_business_outcome" && !scope.work_request_id) ||
        !text(row.evidence_ref) ||
        !digest(row.evidence_digest) ||
        identities.has(row.evidence_ref) ||
        digests.has(row.evidence_digest)
      ) {
        return null;
      }
      identities.add(row.evidence_ref);
      digests.add(row.evidence_digest);
    }
    rows[layer] = row;
  }
  return { evidence: rows, passingCount: identities.size };
}

const LAYER_LIST_KEYS = ["failing_layers", "indeterminate_layers", "missing_layers", "unbindable_layers"] as const;

function validSummaryAndRecovery(
  answer: Record<string, unknown>,
  evidence: Record<string, Record<string, unknown>>,
  scope: AssuranceScope,
): boolean {
  const c = ASSURANCE_CONTRACT;
  if (
    !LAYER_LIST_KEYS.every((key) => list(answer[key], ASSURANCE_LAYERS)) ||
    !refs(answer.reasons) ||
    !exact(answer.impact, c.impact_keys) ||
    !sameScope(answer.impact.scope_limited_to, scope) ||
    !list(answer.impact.withdrawn_stages, ["act", "draft", "read"]) ||
    !exact(answer.recovery, c.recovery_keys) ||
    !list(answer.recovery.required_evidence, ASSURANCE_LAYERS)
  ) {
    return false;
  }
  const required = answer.recovery.required_evidence;
  return !ASSURANCE_LAYERS.some((layer) => evidence[layer]?.state !== "passing" && !required.includes(layer));
}

function validGreenClaim(
  answer: Record<string, unknown>,
  truth: Record<string, unknown>,
  passingCount: number,
): boolean {
  if (!answer.green && answer.capability_stage !== "act") return true;
  if (
    passingCount !== ASSURANCE_LAYERS.length ||
    truth.available !== true ||
    !truth.enabled ||
    !Array.isArray(truth.admissible_modes) ||
    !truth.admissible_modes.includes("live") ||
    answer.state !== "healthy" ||
    answer.capability_stage !== "act" ||
    answer.capability_stage_attributable_to_findings !== "act"
  ) {
    return false;
  }
  const impact = isRecord(answer.impact) ? answer.impact : null;
  const recovery = isRecord(answer.recovery) ? answer.recovery : null;
  if (
    !Array.isArray(impact?.withdrawn_stages) ||
    impact.withdrawn_stages.length > 0 ||
    !Array.isArray(recovery?.required_evidence) ||
    recovery.required_evidence.length > 0
  ) {
    return false;
  }
  return !LAYER_LIST_KEYS.some((key) => Array.isArray(answer[key]) && answer[key].length > 0);
}

type ValidProjection = {
  state: string;
  green: boolean;
  state_reason: string;
  capability_stage: string;
  evidence: Record<string, Record<string, unknown>>;
};

function parseValidProjection(answer: unknown, scope: AssuranceScope): ValidProjection | null {
  if (!isRecord(answer) || !validProjectionHeader(answer, scope)) return null;
  const truth = validWorkflowTruth(answer);
  if (!truth) return null;
  const layers = validEvidenceLayers(answer.evidence, scope);
  if (!layers) return null;
  if (!validSummaryAndRecovery(answer, layers.evidence, scope)) return null;
  if (!validGreenClaim(answer, truth, layers.passingCount)) return null;
  return {
    state: String(answer.state),
    green: Boolean(answer.green),
    state_reason: String(answer.state_reason),
    capability_stage: String(answer.capability_stage),
    evidence: layers.evidence,
  };
}

export function evidenceAge(observedAt: unknown, now = Date.now()): string {
  if (!instant(observedAt) || Date.parse(observedAt) > now) return "age unknown";
  const seconds = Math.floor((now - Date.parse(observedAt)) / 1000);
  if (seconds < 60) return `${seconds}s old`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m old`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h old`;
  return `${Math.floor(seconds / 86400)}d old`;
}

/** Presentation guard only: never computes an upgraded CARR capability/state. */
export function assuranceHealthState(
  answer: unknown,
  scope: AssuranceScope | null | undefined,
  now = Date.now(),
): AssuranceHealthView {
  const unknown = (reason: string): AssuranceHealthView => ({
    state: "unknown",
    green: false,
    scope: scope ?? null,
    reason,
    evidence: [],
  });
  if (!scope) return unknown("Choose a workflow and version");
  if (!answer || answer instanceof Error) return unknown("The scoped assurance read refused, failed or timed out.");
  const valid = parseValidProjection(answer, scope);
  if (!valid) return unknown("The scoped assurance response was invalid.");
  const evidence: AssuranceEvidenceSummary[] = ASSURANCE_LAYERS.map((layer) => {
    const row = valid.evidence[layer] ?? {};
    const present = row.present === true;
    const observedAt = typeof row.observed_at === "string" ? row.observed_at : "";
    const expiresAt = typeof row.expires_at === "string" ? row.expires_at : "";
    const readbackAt = typeof row.readback_at === "string" ? row.readback_at : null;
    return {
      layer,
      state: String(row.state ?? ""),
      age: evidenceAge(row.observed_at, now),
      expired: present && now > Date.parse(expiresAt),
      fresh:
        present &&
        Date.parse(observedAt) <= now &&
        now <= Date.parse(expiresAt) &&
        (!Object.hasOwn(row, "readback_at") || (readbackAt !== null && Date.parse(readbackAt) <= now)),
    };
  });
  const expiredClaim = evidence.some((row) => row.state === "passing" && !row.fresh);
  const guarded = expiredClaim && (valid.green || valid.capability_stage === "act");
  return {
    state: guarded ? "unknown" : valid.state,
    green: !guarded && valid.green,
    scope: { ...scope },
    reason: guarded
      ? "Passing evidence expired or carries a future timestamp; fresh evidence is required."
      : valid.state_reason,
    capability_stage: guarded ? "unavailable" : valid.capability_stage,
    evidence,
  };
}

/** Bounded read only. A hung health producer cannot hold the independent page. */
export async function loadAssuranceHealth(
  client: { readAssuranceHealth(request: { scope: AssuranceScope }): Promise<unknown> },
  scope: AssuranceScope | null | undefined,
  { timeoutMs = 8000 }: { timeoutMs?: number | undefined } = {},
): Promise<unknown> {
  if (!scope) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => client.readAssuranceHealth(assuranceHealthRequest({ scope }))),
      new Promise<never>((_, reject) => {
        // eslint-disable-next-line no-restricted-syntax -- A single timeoutMs deadline per assurance-health read; the timer is cleared in finally and failure returns null without retry.
        timer = setTimeout(() => reject(new Error("assurance read timeout")), timeoutMs);
      }),
    ]);
  } catch (error) {
    const name = isRecord(error) && typeof error.name === "string" ? error.name : undefined;
    const status = isRecord(error) && typeof error.status === "number" ? error.status : undefined;
    if (name !== "AbortError" && status !== 401 && status !== 403) {
      console.warn("Could not read assurance health", { name });
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}
