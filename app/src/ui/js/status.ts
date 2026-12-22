import {
  type AssuranceLayer,
  type AssuranceScope,
  assuranceHealthRequest,
  assuranceHealthState,
  loadAssuranceHealth,
} from "./assurance-health-model.ts";
import { fetchRead, mountAutoRefresh } from "./auto-refresh.ts";
import { resolveDealroomBoot } from "./boot-mode.ts";
import { createLiveClient } from "./live-client.ts";
import { domChildren as childNodes, domElements, paintChangedChildren } from "./navigation.ts";
import { privateSession } from "./private-session.ts";
import { mountPrefs } from "./shell.ts";
import {
  APP_READ_ID,
  appCheckText,
  docScoreboardRows,
  INTEGRATION_GAPS,
  PROVIDER_LINKS,
  REFUSAL_SENTENCE,
  readSnapshot,
  snapshotFromReads,
  statusHeadline,
  systemJobRows,
  writeSnapshot,
} from "./status-model.ts";
import { mountLocalTicker } from "./visibility-poll.ts";

type ReleasePayload = {
  source_commit?: unknown;
  environment?: unknown;
};

type ReleaseRead =
  | { state: "pending" }
  | { state: "read"; payload: ReleasePayload | null; observed_at: string }
  | { state: "unknown"; reason: string };

type StatusSnapshot = ReturnType<typeof readSnapshot>;
type PrivateRead<Rows> = { state: "hidden" } | { state: "unavailable" } | { state: "read"; rows: Rows };
type SystemJobsRead = PrivateRead<NonNullable<ReturnType<typeof systemJobRows>>>;
type DocScoreboardRead = PrivateRead<NonNullable<ReturnType<typeof docScoreboardRows>>>;
type AssuranceClient = { readAssuranceHealth(args: unknown): Promise<unknown> };

type StatusView = {
  sequence: number;
  outage: string | null;
  release: ReleaseRead;
  snapshot: StatusSnapshot;
  assuranceScope: AssuranceScope | null;
  assurance: Awaited<ReturnType<typeof loadAssuranceHealth>> | null;
  assuranceSequence: number;
  assurancePending: boolean;
  assuranceError: string | null;
  systemJobs: SystemJobsRead;
  docScoreboard: DocScoreboardRead;
};

const { el } = domElements();

function requireElement(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing status element #${id}`);
  return node;
}

function requireInput(id: string): HTMLInputElement {
  const node = document.getElementById(id);
  if (!(node instanceof HTMLInputElement)) throw new Error(`Missing status input #${id}`);
  return node;
}

const errorName = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "name" in error && typeof error.name === "string"
    ? error.name
    : undefined;

const view: StatusView = {
  sequence: 0,
  outage: null,
  release: { state: "pending" },
  snapshot: null,
  assuranceScope: null,
  assurance: null,
  assuranceSequence: 0,
  assurancePending: false,
  assuranceError: null,
  systemJobs: { state: "hidden" },
  docScoreboard: { state: "hidden" },
};

let client: AssuranceClient | null = null;

function storage(): Storage | null {
  try {
    return globalThis.localStorage || null;
  } catch (error) {
    const name = errorName(error);
    if (name !== "SecurityError" && name !== "QuotaExceededError") {
      console.warn("Could not access status storage", { name });
    }
    return null;
  }
}

/* -------------------------------------------------------------------- painting */

function renderHeadline() {
  const model = statusHeadline({ release: view.release, snapshot: view.snapshot });
  requireElement("statusHeadline").textContent = model.headline;
  const action = requireElement("statusAction");
  action.textContent = model.action;
  action.hidden = !model.action;
  requireElement("statusOrb").setAttribute(
    "data-state",
    model.scenario === 0 ? "refreshing" : model.scenario === 1 ? "healthy" : "urgent",
  );
  requireElement("statusLive").textContent = model.headline;
  return model;
}

function renderLastKnown(model: ReturnType<typeof statusHeadline>): void {
  requireElement("lastKnownBlock").hidden = !model.lastKnown;
  if (!model.lastKnown || !view.snapshot) return;
  requireElement("lastKnownAsOf").textContent = model.lastKnownAsOf ?? "";
  requireElement("lastKnownChips").replaceChildren(
    ...view.snapshot.reads.map((row) => el("p", null, appCheckText(row))),
  );
}

function renderIdentity(): void {
  const payload = view.release.state === "read" ? view.release.payload : null;
  const commit = typeof payload?.source_commit === "string" ? payload.source_commit.slice(0, 7) : null;
  const env = typeof payload?.environment === "string" ? payload.environment : null;
  requireElement("statusIdentity").textContent = commit && env ? `App build ${commit} · ${env}` : "App build unknown";
}

function renderStatic(): void {
  requireElement("providerLinks").replaceChildren(
    ...childNodes(
      PROVIDER_LINKS.map((link) =>
        el(
          "li",
          null,
          el(
            "a",
            { class: "v2-btn v2-btn--secondary", href: link.href ?? "", target: "_blank", rel: "noopener" },
            String(link.label ?? ""),
          ),
        ),
      ),
    ),
  );
}

function render(): void {
  const model = renderHeadline();
  requireElement("statusChips").textContent = appCheckText(view.release);
  renderLastKnown(model);
  renderIdentity();
  renderAssurance();
  renderSystemJobs();
  renderDocScoreboard();
}

function renderSystemJobs(): void {
  const jobs = view.systemJobs;
  requireElement("systemJobsBlock").hidden = jobs.state === "hidden";
  if (jobs.state === "hidden") return;
  const rows =
    jobs.state === "unavailable"
      ? [el("li", null, "Job status unavailable")]
      : jobs.rows.length
        ? jobs.rows.map((row) =>
            el(
              "li",
              { "data-job": row.key, "data-status": row.status },
              el(
                "h3",
                null,
                el("span", { class: "orb", "data-state": row.orb, "aria-hidden": "true" }),
                " ",
                row.title,
                el("span", { class: "system-job-source" }, row.source),
              ),
              el("p", null, el("span", { class: "gap-word" }, row.detail), " · ", row.lastRun),
              row.commit ? el("p", null, row.commit) : "",
            ),
          )
        : [el("li", null, "No job runs recorded yet")];
  paintChangedChildren(requireElement("systemJobs"), rows);
}

const renderScoreboardEntry = ({ label, text }: { label: string; text: string }) =>
  el("p", null, el("strong", null, label), " · ", text);

function renderDocScoreboard(): void {
  const scoreboard = view.docScoreboard;
  requireElement("docScoreboardBlock").hidden = scoreboard.state === "hidden";
  const rows =
    scoreboard.state === "hidden"
      ? []
      : scoreboard.state === "unavailable"
        ? [el("li", null, "Doc scoreboard unavailable")]
        : scoreboard.rows.partners.map((row) =>
            el("li", null, el("h3", null, row.title), ...row.entries.map(renderScoreboardEntry)),
          );
  paintChangedChildren(requireElement("docScoreboard"), rows);
  const combined = scoreboard.state === "read" ? scoreboard.rows.combined : [];
  requireElement("docScoreboardCombined").hidden = combined.length === 0;
  paintChangedChildren(requireElement("docScoreboardTotals"), combined.map(renderScoreboardEntry));
}

const LAYER_LABEL: Readonly<Record<AssuranceLayer, string>> = {
  artifact_assessment: "Artifact assessment",
  execution_assessment: "Execution assessment",
  controller_assessment: "Controller assessment",
  candidate_outcome_oracle: "Candidate outcome oracle",
  activation_readback: "Activation readback",
  actual_business_outcome: "Business outcome",
};

function assuranceOrbState(covered: boolean, green: boolean, state: string): string {
  if (covered && green) return "healthy";
  if (state === "failed") return "urgent";
  if (state === "degraded") return "attention";
  return "still";
}

function renderGapBlock(gap: (typeof INTEGRATION_GAPS)[number], model: ReturnType<typeof assuranceHealthState>) {
  const covered = gap.id === "v5-a01";
  const state = covered ? model.state : "unknown";
  const orb = assuranceOrbState(covered, model.green, state);
  const scope =
    covered && model.scope
      ? el(
          "p",
          { class: "assurance-context" },
          String(model.scope.workflow_key ?? ""),
          " · v",
          model.scope.workflow_version,
          model.scope.work_request_id ? [" · ", String(model.scope.work_request_id ?? "")] : "",
          " · this scope only",
        )
      : "";
  const layers =
    covered && model.evidence.length
      ? el(
          "ul",
          { class: "assurance-evidence" },
          model.evidence.map((row) =>
            el(
              "li",
              { "data-layer": row.layer },
              el("span", null, LAYER_LABEL[row.layer]),
              el("span", null, String(row.state ?? ""), " · ", String(row.age ?? ""), row.expired ? " · expired" : ""),
            ),
          ),
        )
      : "";
  return el(
    "div",
    { class: "state-block", "data-state": state, "data-gap": gap.id },
    "\n      ",
    el(
      "h3",
      null,
      el("span", { class: "orb", "data-state": orb, "aria-hidden": "true" }),
      " ",
      String(gap.title ?? ""),
    ),
    "\n      ",
    scope,
    el("p", null, el("span", { class: "gap-word" }, state), " · ", String((covered ? model.reason : gap.reason) ?? "")),
    layers,
    "\n    ",
  );
}

function renderAssurance(): void {
  const model = assuranceHealthState(view.assurance, view.assuranceScope);
  if (view.assuranceError) model.reason = view.assuranceError;
  else if (view.assurancePending) model.reason = "Updating…";
  const gaps = INTEGRATION_GAPS.map((gap) => renderGapBlock(gap, model));
  paintChangedChildren(requireElement("integrationGaps"), gaps);
  const subject = model.scope
    ? ` for ${model.scope.workflow_key} v${model.scope.workflow_version}${model.scope.work_request_id ? `, ${model.scope.work_request_id}` : ""}`
    : "";
  const announcement = `Workflow health${subject}: ${model.state}.${model.state === "unknown" ? ` ${model.reason}` : ""}`;
  // The persistent live region changes only with the scoped result, never its ticking ages.
  const live = requireElement("assuranceLive");
  if (live.textContent !== announcement) live.textContent = announcement;
}

function scopeFromInputs(): AssuranceScope {
  const workRequest = requireInput("assuranceWorkRequest").value;
  const scope: { workflow_key: string; workflow_version: number; work_request_id?: string } = {
    workflow_key: requireInput("assuranceWorkflow").value,
    workflow_version: Number(requireInput("assuranceVersion").value),
    ...(workRequest ? { work_request_id: workRequest } : {}),
  };
  return assuranceHealthRequest({ scope }).scope;
}

async function takeAssurance({ quiet = false }: { quiet?: boolean } = {}): Promise<void> {
  const sequence = ++view.assuranceSequence;
  const scope = view.assuranceScope;
  if (!quiet) {
    view.assurance = null;
    view.assurancePending = Boolean(scope);
  }
  renderAssurance();
  const answer = await loadAssuranceHealth(client ?? allDownClient(), scope);
  if (sequence !== view.assuranceSequence) return;
  view.assurance = answer;
  view.assurancePending = false;
  renderAssurance();
}

function readSelectedScope(): Promise<void> | undefined {
  view.assuranceError = null;
  try {
    view.assuranceScope = scopeFromInputs();
  } catch {
    view.assuranceSequence += 1;
    view.assuranceScope = null;
    view.assurance = null;
    view.assurancePending = false;
    view.assuranceError = "Enter a workflow, a positive whole version, and an optional WR-number work request.";
    renderAssurance();
    return;
  }
  return takeAssurance();
}

/* --------------------------------------------------------------------- reading */

async function appRelease(): Promise<ReleasePayload | null> {
  // In fixture mode the switch rides along as a query param, because the
  // fixture server answers /app-release and this page's own client cannot.
  const query = view.outage ? `?outage=${encodeURIComponent(view.outage)}` : "";
  const response = await fetchRead(`/app-release${query}`, {
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`app-release -> ${response.status}`);
  const parsed: unknown = await response.json();
  if (typeof parsed !== "object" || parsed === null) return null;
  return {
    source_commit: Reflect.get(parsed, "source_commit"),
    environment: Reflect.get(parsed, "environment"),
  };
}

// A signed-out visitor never asks: no verified partner session, no request.
async function readPrivatePanel<Rows>(
  panel: "system" | "doc-scoreboard",
  parse: (payload: unknown) => Rows | null,
): Promise<PrivateRead<Rows>> {
  const boundary = privateSession();
  if (!boundary) return { state: "hidden" };
  try {
    await boundary.verify();
  } catch {
    return { state: "hidden" };
  }
  try {
    const response = await boundary.fetch(`/api/engine/job-runs/${panel}`, {}, { boundRead: true });
    const rows = response.ok ? parse(await response.json()) : null;
    return rows ? { state: "read", rows } : { state: "unavailable" };
  } catch {
    return { state: "unavailable" };
  }
}

async function takeSystemJobs(sequence: number): Promise<void> {
  const jobs = await readPrivatePanel("system", systemJobRows);
  if (view.sequence !== sequence) return;
  view.systemJobs = jobs;
  renderSystemJobs();
}

async function takeDocScoreboard(sequence: number): Promise<void> {
  const scoreboard = await readPrivatePanel("doc-scoreboard", docScoreboardRows);
  if (view.sequence !== sequence) return;
  view.docScoreboard = scoreboard;
  renderDocScoreboard();
}

async function load({ quiet = false }: { quiet?: boolean } = {}): Promise<void> {
  const sequence = ++view.sequence;
  if (!quiet) view.release = { state: "pending" };
  render();
  const assurance = takeAssurance({ quiet });
  const systemJobs = takeSystemJobs(sequence);
  const docScoreboard = takeDocScoreboard(sequence);
  const [result] = await Promise.allSettled([appRelease()]);
  if (view.sequence !== sequence) return;
  view.release =
    result.status === "fulfilled"
      ? { state: "read", payload: result.value, observed_at: new Date().toISOString() }
      : { state: "unknown", reason: REFUSAL_SENTENCE };
  render();
  if (view.release.state === "read") {
    view.snapshot = snapshotFromReads({ [APP_READ_ID]: view.release }, Date.now());
    writeSnapshot(storage(), view.snapshot);
  }
  await Promise.all([assurance, systemJobs, docScoreboard]);
}

/* ------------------------------------------------------------------------ boot */

/** `?outage=all` refuses everything at once; the named values refuse one read. */
function allDownClient(): AssuranceClient {
  const refuse = (): Promise<never> => {
    throw new Error("fixture outage: every read is unreachable");
  };
  return { readAssuranceHealth: refuse };
}

async function boot(): Promise<void> {
  mountPrefs();
  renderStatic();
  view.snapshot = readSnapshot(storage());
  document.getElementById("retryRead")?.addEventListener("click", () => {
    void load();
  });
  const location = globalThis.location || { hostname: "", search: "" };
  const resolved = resolveDealroomBoot(location);
  const outage = new URLSearchParams(location.search || "").get("outage");
  view.outage = resolved.mode === "live" ? null : outage;
  if (resolved.mode === "live") {
    client = createLiveClient();
  } else if (view.outage === "all") {
    client = allDownClient();
  } else {
    client = await (await import("./fixture-client.ts")).createFixtureClient({
      ...resolved.options,
      ...(view.outage ? { outage: view.outage } : {}),
    });
  }
  const params = new URLSearchParams(location.search || "");
  for (const [key, id] of [
    ["workflow_key", "assuranceWorkflow"],
    ["workflow_version", "assuranceVersion"],
    ["work_request_id", "assuranceWorkRequest"],
  ] as const) {
    const input = requireInput(id);
    input.value = params.get(key) || "";
    input.addEventListener("input", () => {
      view.assuranceSequence += 1;
      view.assuranceScope = null;
      view.assurance = null;
      view.assurancePending = false;
      view.assuranceError = null;
      renderAssurance();
    });
  }
  requireElement("readAssurance").addEventListener("click", () => {
    void readSelectedScope();
  });
  if (params.has("workflow_key") || params.has("workflow_version") || params.has("work_request_id")) {
    try {
      view.assuranceScope = scopeFromInputs();
    } catch {
      view.assuranceError = "The supplied workflow scope is invalid.";
    }
  }
  // Evidence ages and expiry are reevaluated while the page stays open and on return.
  mountLocalTicker({ tick: renderAssurance, intervalMs: 1000 });
  // eslint-disable-next-line no-restricted-syntax -- Visibility events only rerender loaded assurance ages; they perform no HTTP reads.
  document.addEventListener("visibilitychange", renderAssurance);
  await load();
  mountAutoRefresh({ document, window: globalThis.window, refresh: () => load({ quiet: true }) });
}

void boot();

export { view };
