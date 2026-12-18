import { domElements, domChildren as childNodes, paintChangedChildren } from "./ui-navigation.generated.js";
import { mountLocalTicker } from './ui-visibility-poll.generated.js';
import { fetchRead, mountAutoRefresh } from "./ui-auto-refresh.generated.js";
import {
  APP_READ_ID, INTEGRATION_GAPS, PROVIDER_LINKS, REFUSAL_SENTENCE,
  readSnapshot, snapshotFromReads, appCheckText, statusHeadline, writeSnapshot,
} from "./ui-status-model.generated.js";
import { assuranceHealthRequest, assuranceHealthState, loadAssuranceHealth } from "./ui-assurance-health-model.generated.js";
import { createLiveClient } from "./ui-live-client.generated.js";
import { resolveDealroomBoot } from "./ui-boot-mode.generated.js";
import { mountPrefs } from "./ui-shell.generated.js";

const { el } = domElements();
const $ = (id) => document.getElementById(id);


const view = {
  sequence: 0,
  outage: null,
  release: { state: "pending" },
  snapshot: null,
  assuranceScope: null,
  assurance: null,
  assuranceSequence: 0,
  assurancePending: false,
  assuranceError: null,
};

let client = null;

function storage() {
  try {
    return globalThis.localStorage || null;
  } catch (error) {
    if (error?.name !== "SecurityError" && error?.name !== "QuotaExceededError")
      console.warn("Could not access status storage", { name: error?.name });
    return null;
  }
}


/* -------------------------------------------------------------------- painting */

function renderHeadline() {
  const model = statusHeadline({ release: view.release, snapshot: view.snapshot });
  $("statusHeadline").textContent = model.headline;
  $("statusAction").textContent = model.action;
  $("statusAction").hidden = !model.action;
  $("statusOrb").setAttribute("data-state", model.scenario === 0 ? "refreshing" : model.scenario === 1 ? "healthy" : "urgent");
  $("statusLive").textContent = model.headline;
  return model;
}

function renderLastKnown(model) {
  $("lastKnownBlock").hidden = !model.lastKnown;
  if (!model.lastKnown) return;
  $("lastKnownAsOf").textContent = model.lastKnownAsOf;
  $("lastKnownChips").replaceChildren(
    ...view.snapshot.reads.map((row) => el("p", null, appCheckText(row))),
  );
}

function renderIdentity() {
  const payload = view.release.state === "read" ? view.release.payload : null;
  const commit = typeof payload?.source_commit === "string" ? payload.source_commit.slice(0, 7) : null;
  $("statusIdentity").textContent = commit && payload?.environment
    ? `App build ${commit} · ${payload.environment}`
    : "App build unknown";
}

function renderStatic() {
  $("providerLinks").replaceChildren(
    ...childNodes(
      PROVIDER_LINKS.map((link) =>
        el("li", null,
          el("a", { class: "v2-btn v2-btn--secondary", href: link.href ?? "", target: "_blank", rel: "noopener" },
            String(link.label ?? ""),
          ),
        ),
      ),
    ),
  );
}

function render() {
  const model = renderHeadline();
  $("statusChips").textContent = appCheckText(view.release);
  renderLastKnown(model);
  renderIdentity();
  renderAssurance();
}

const LAYER_LABEL = {
  artifact_assessment: "Artifact assessment", execution_assessment: "Execution assessment",
  controller_assessment: "Controller assessment", candidate_outcome_oracle: "Candidate outcome oracle",
  activation_readback: "Activation readback", actual_business_outcome: "Business outcome",
};
function renderAssurance() {
  const model = assuranceHealthState(view.assurance, view.assuranceScope);
  if (view.assuranceError) model.reason = view.assuranceError;
  else if (view.assurancePending) model.reason = "Updating…";
  const gaps = INTEGRATION_GAPS.map((gap) => {
    const covered = gap.id === "v5-a01";
    const state = covered ? model.state : "unknown";
    const orb =
      covered && model.green
        ? "healthy"
        : state === "failed"
          ? "urgent"
          : state === "degraded"
            ? "attention"
            : "still";
    const scope =
      covered && model.scope
        ? el("p", { class: "assurance-context" },
            String(model.scope.workflow_key ?? ""),
            " · v",
            model.scope.workflow_version,
            model.scope.work_request_id ? [" · ", String(model.scope.work_request_id ?? "")] : "",
            " · this scope only",
          )
        : "";
    const layers =
      covered && model.evidence.length
        ? el("ul", { class: "assurance-evidence" },
            model.evidence.map((row) =>
              el("li", { "data-layer": row.layer },
                el("span", null, LAYER_LABEL[row.layer]),
                el("span", null,
                  String(row.state ?? ""),
                  " · ",
                  String(row.age ?? ""),
                  row.expired ? " · expired" : "",
                ),
              ),
            ),
          )
        : "";
    return el("div", { class: "state-block", "data-state": state, "data-gap": gap.id },
      "\n      ", el("h3", null,
        el("span", { class: "orb", "data-state": orb, "aria-hidden": "true" }),
        " ",
        String(gap.title ?? ""),
      ),
      "\n      ",
      scope,
      el("p", null,
        el("span", { class: "gap-word" }, state),
        " · ",
        String((covered ? model.reason : gap.reason) ?? ""),
      ),
      layers,
      "\n    ",
    );
  });
  paintChangedChildren($("integrationGaps"), gaps);
  const subject = model.scope
    ? ` for ${model.scope.workflow_key} v${model.scope.workflow_version}${model.scope.work_request_id ? `, ${model.scope.work_request_id}` : ""}`
    : "";
  const announcement = `Assurance health${subject}: ${model.state}.${model.state === "unknown" ? ` ${model.reason}` : ""}`;
  // The persistent live region changes only with the scoped result, never its ticking ages.
  if ($("assuranceLive").textContent !== announcement) $("assuranceLive").textContent = announcement;
}
function scopeFromInputs() {
  const scope = { workflow_key: $("assuranceWorkflow").value, workflow_version: Number($("assuranceVersion").value) };
  const workRequest = $("assuranceWorkRequest").value;
  if (workRequest) scope.work_request_id = workRequest;
  return assuranceHealthRequest({ scope }).scope;
}
async function takeAssurance({ quiet = false } = {}) {
  const sequence = ++view.assuranceSequence;
  const scope = view.assuranceScope;
  if (!quiet) { view.assurance = null; view.assurancePending = Boolean(scope); }
  renderAssurance();
  const answer = await loadAssuranceHealth(client, scope);
  if (sequence !== view.assuranceSequence) return;
  view.assurance = answer; view.assurancePending = false;
  renderAssurance();
}
function readSelectedScope() {
  view.assuranceError = null;
  try { view.assuranceScope = scopeFromInputs(); }
  catch {
    view.assuranceSequence += 1; view.assuranceScope = null; view.assurance = null;
    view.assurancePending = false;
    view.assuranceError = "Enter a workflow, a positive whole version, and an optional WR-number work request.";
    renderAssurance(); return;
  }
  return takeAssurance();
}

/* --------------------------------------------------------------------- reading */

async function appRelease() {
  // In fixture mode the switch rides along as a query param, because the
  // fixture server answers /app-release and this page's own client cannot.
  const query = view.outage ? `?outage=${encodeURIComponent(view.outage)}` : "";
  const response = await fetchRead(`/app-release${query}`, { headers: { accept: "application/json" }, cache: "no-store" });
  if (!response.ok) throw new Error(`app-release -> ${response.status}`);
  return response.json();
}

async function load({ quiet = false } = {}) {
  const sequence = ++view.sequence;
  if (!quiet) view.release = { state: "pending" };
  render();
  const assurance = takeAssurance({ quiet });
  const [result] = await Promise.allSettled([appRelease()]);
  if (view.sequence !== sequence) return;
  view.release = result.status === "fulfilled"
    ? { state: "read", payload: result.value, observed_at: new Date().toISOString() }
    : { state: "unknown", reason: REFUSAL_SENTENCE };
  render();
  if (view.release.state === "read") {
    view.snapshot = snapshotFromReads({ [APP_READ_ID]: view.release }, Date.now());
    writeSnapshot(storage(), view.snapshot);
  }
  await assurance;
}

/* ------------------------------------------------------------------------ boot */

/** `?outage=all` refuses everything at once; the named values refuse one read. */
function allDownClient() {
  const refuse = () => { throw new Error("fixture outage: every read is unreachable"); };
  return { readAssuranceHealth: refuse };
}

async function boot() {
  mountPrefs();
  renderStatic();
  view.snapshot = readSnapshot(storage());
  $("retryRead")?.addEventListener("click", () => load());
  const location = globalThis.location || { hostname: "", search: "" };
  const resolved = resolveDealroomBoot(location);
  const outage = new URLSearchParams(location.search || "").get("outage");
  view.outage = resolved.mode === "live" ? null : outage;
  if (resolved.mode === "live") client = createLiveClient();
  else if (view.outage === "all") client = allDownClient();
  else client = await (await import("./fixture-client.js")).createFixtureClient({ ...resolved.options, ...(view.outage ? { outage: view.outage } : {}) });
  const params = new URLSearchParams(location.search || "");
  for (const [key, id] of [["workflow_key", "assuranceWorkflow"], ["workflow_version", "assuranceVersion"], ["work_request_id", "assuranceWorkRequest"]]) {
    $(id).value = params.get(key) || "";
    $(id).addEventListener("input", () => {
      view.assuranceSequence += 1; view.assuranceScope = null; view.assurance = null;
      view.assurancePending = false; view.assuranceError = null; renderAssurance();
    });
  }
  $("readAssurance").addEventListener("click", readSelectedScope);
  if (params.has("workflow_key") || params.has("workflow_version") || params.has("work_request_id")) {
    try { view.assuranceScope = scopeFromInputs(); }
    catch { view.assuranceError = "The supplied workflow scope is invalid."; }
  }
  // Evidence ages and expiry are reevaluated while the page stays open and on return.
  mountLocalTicker({ tick: renderAssurance, intervalMs: 1000 });
  // eslint-disable-next-line no-restricted-syntax -- Visibility events only rerender loaded assurance ages; they perform no HTTP reads.
  document.addEventListener("visibilitychange", renderAssurance);
  await load();
  mountAutoRefresh({ document, window: globalThis.window, refresh: () => load({ quiet: true }) });
}

boot();

export { view };
