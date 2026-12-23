import { fetchRead, mountAutoRefresh } from "./auto-refresh.ts";
import { resolveDealroomBoot } from "./boot-mode.ts";
import { domChildren as childNodes, domElements, paintChangedChildren } from "./navigation.ts";
import { privateSession } from "./private-session.ts";
import { mountPrefs } from "./shell.ts";
import {
  APP_READ_ID,
  appCheckText,
  docScoreboardRows,
  PROVIDER_LINKS,
  REFUSAL_SENTENCE,
  readSnapshot,
  snapshotFromReads,
  statusHeadline,
  systemJobRows,
  writeSnapshot,
} from "./status-model.ts";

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

type StatusView = {
  sequence: number;
  outage: string | null;
  release: ReleaseRead;
  snapshot: StatusSnapshot;
  systemJobs: SystemJobsRead;
  docScoreboard: DocScoreboardRead;
};

const { el } = domElements();

function requireElement(id: string): HTMLElement {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing status element #${id}`);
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
  systemJobs: { state: "hidden" },
  docScoreboard: { state: "hidden" },
};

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
  const jobs = view.systemJobs.state === "read" ? view.systemJobs.rows : [];
  const jobsNeedingAttention = jobs.filter(({ status }) => status !== "healthy").length;
  const model = statusHeadline({ release: view.release, snapshot: view.snapshot, jobsNeedingAttention });
  requireElement("statusHeadline").textContent = model.headline;
  const action = requireElement("statusAction");
  action.textContent = model.action;
  action.hidden = !model.action;
  requireElement("statusOrb").setAttribute("data-state", model.orb);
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
              el("p", null, el("span", { class: "gap-word" }, row.detail), row.lastRun ? ` · ${row.lastRun}` : ""),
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
  renderHeadline();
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
  await Promise.all([systemJobs, docScoreboard]);
}

/* ------------------------------------------------------------------------ boot */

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
  await load();
  mountAutoRefresh({ document, window: globalThis.window, refresh: () => load({ quiet: true }) });
}

void boot();

export { view };
