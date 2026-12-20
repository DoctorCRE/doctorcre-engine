import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CARE_LABELS, type Care, type CareHold, type CarePrompt, careDraft } from "../../../shared/client-care.ts";
import { dealCutover } from "./deal-cutover.ts";
import { createBoundedRoot } from "./error-boundary.tsx";
import { reportAppFailure } from "./failure-report.ts";

type Row = {
  client_id: string;
  client_name: string;
  deal_id: string;
  deal_name: string;
  closed_on: string;
  anniversary_on: string;
  days_until: number;
  years: number;
};
type Snapshot = {
  schema_version: "client-anniversary-read.v1";
  state: "ready" | "empty" | "unavailable" | "needs_input";
  as_of: string;
  timezone: "America/Chicago";
  rows: (Row & { evidence_ref: string })[];
  coverage: { scanned: number; skipped_invalid: number; complete: boolean };
  next_offset: number | null;
};
const sibling = (path: string) => import(new URL(path, import.meta.url).href);

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const integer = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const date = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(`${v}T00:00:00Z`)) &&
  new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const label = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
function isAnniversaryRow(v: unknown): v is Row & Record<string, unknown> {
  return (
    object(v) &&
    label(v.client_id) &&
    typeof v.client_name === "string" &&
    label(v.deal_id) &&
    typeof v.deal_name === "string" &&
    date(v.closed_on) &&
    date(v.anniversary_on) &&
    integer(v.days_until) &&
    v.days_until <= 30 &&
    integer(v.years) &&
    v.years >= 1
  );
}

function parseClientAnniversaries(v: unknown): Snapshot {
  if (
    !object(v) ||
    v.schema_version !== "client-anniversary-read.v1" ||
    v.timezone !== "America/Chicago" ||
    !date(v.as_of) ||
    !object(v.query) ||
    v.query.horizon_days !== 30 ||
    v.query.limit !== 20 ||
    v.query.offset !== 0 ||
    !Array.isArray(v.rows) ||
    v.rows.length > 20 ||
    !object(v.coverage)
  )
    throw Error("Anniversary response unavailable");
  const { scanned, skipped_invalid, complete } = v.coverage;
  const state = v.state;
  if (state !== "ready" && state !== "empty" && state !== "unavailable" && state !== "needs_input")
    throw Error("Anniversary state unavailable");
  if (
    !integer(scanned) ||
    scanned > 1001 ||
    !integer(skipped_invalid) ||
    skipped_invalid > scanned ||
    complete !== (state === "ready" || state === "empty") ||
    (state === "ready") !== v.rows.length > 0 ||
    !(v.next_offset === null || (v.next_offset === 20 && v.rows.length === 20))
  )
    throw Error("Anniversary coverage unavailable");
  const rows = v.rows.map((r: unknown) => {
    if (
      !isAnniversaryRow(r) ||
      !label(r.client_name) ||
      !label(r.deal_name) ||
      r.closed_on > String(v.as_of) ||
      !integer(r.deal_version) ||
      r.deal_version < 1 ||
      !integer(r.client_version) ||
      r.client_version < 1 ||
      !integer(r.party_version) ||
      r.party_version < 1 ||
      !["closed", "invoiced"].includes(String(r.phase)) ||
      r.outcome !== "won" ||
      r.evidence_ref !== `deal:${r.deal_id}@${r.deal_version}#closed_on`
    )
      throw Error("Anniversary row unavailable");
    return {
      client_id: r.client_id,
      client_name: r.client_name,
      deal_id: r.deal_id,
      deal_name: r.deal_name,
      closed_on: r.closed_on,
      anniversary_on: r.anniversary_on,
      days_until: r.days_until,
      years: r.years,
      evidence_ref: r.evidence_ref,
    };
  });
  const keys = rows.map((r) => `${r.anniversary_on}/${r.client_id}/${r.deal_id}/${r.closed_on}`);
  if (new Set(keys).size !== keys.length || keys.join() !== [...keys].sort().join())
    throw Error("Anniversary order unavailable");
  return {
    schema_version: v.schema_version,
    state,
    as_of: v.as_of,
    timezone: v.timezone,
    rows,
    coverage: { scanned, skipped_invalid, complete },
    next_offset: v.next_offset,
  };
}

async function fetchAnniversaries(path: string, signal?: AbortSignal, fetchImpl?: typeof fetch): Promise<Response> {
  const { fetchRead } = await sibling("./ui-current-read.generated.js");
  const request = fetchImpl ?? (await sibling("./ui-private-session.generated.js")).sessionFetch;
  return fetchRead(
    path,
    {
      credentials: "same-origin",
      cache: "no-store",
      ...(signal ? { signal } : {}),
      headers: { accept: "application/json" },
    },
    { fetchImpl: request },
  );
}

type CareRow = Care & {
  deal_id: string;
  deal_name: string;
  client_id: string;
  client_name: string;
  closed_on: string;
  partner: string | null;
};
type EngineRead = { rows: Row[]; nextOn: string | null; care: CareRow[] | null };

const prompts = new Set<unknown>(Object.keys(CARE_LABELS));
const isPrompt = (v: unknown): v is CarePrompt => prompts.has(v);
const dated = (v: unknown, bases: readonly string[]) => object(v) && bases.includes(String(v.basis)) && date(v.on);
function isHold(v: unknown): v is CareHold {
  return object(v) && (v.reason === "do_not_contact" || (v.reason === "quiet_period" && date(v.until_on)));
}
function isMoveIn(v: unknown): v is Care["move_in"] {
  if (v === null) return true;
  if (!object(v)) return false;
  return v.basis === "unknown" ? v.on === null : (v.basis === "recorded" || v.basis === "forecast") && date(v.on);
}
function isCareRow(v: unknown): v is CareRow {
  return (
    object(v) &&
    label(v.client_id) &&
    typeof v.client_name === "string" &&
    label(v.deal_id) &&
    typeof v.deal_name === "string" &&
    date(v.closed_on) &&
    (v.partner === null || label(v.partner)) &&
    isMoveIn(v.move_in) &&
    (v.check_in === null || dated(v.check_in, ["target", "from_move_in"])) &&
    (v.anniversary === null || (object(v.anniversary) && date(v.anniversary.on) && integer(v.anniversary.years))) &&
    (v.held === null || isHold(v.held)) &&
    Array.isArray(v.prompts) &&
    v.prompts.every(isPrompt) &&
    // A held client gets no outreach.
    (v.held === null || v.prompts.length === 0)
  );
}

async function readCare(signal: AbortSignal): Promise<CareRow[] | null> {
  try {
    const response = await fetchAnniversaries("/api/engine/closing-anniversaries/care", signal);
    if (!response.ok) throw response;
    const payload: unknown = await response.json();
    if (!Array.isArray(payload) || !payload.every(isCareRow)) throw Error("Client care response unavailable");
    return payload;
  } catch (error) {
    if (!signal.aborted) reportAppFailure("Could not read client care.", error);
    return null;
  }
}

async function readEngineAnniversaries(signal: AbortSignal): Promise<EngineRead> {
  const care = readCare(signal);
  const response = await fetchAnniversaries("/api/engine/closing-anniversaries", signal);
  if (!response.ok) throw Error("Closing anniversaries unavailable");
  const payload: unknown = await response.json();
  if (!Array.isArray(payload) || !payload.every(isAnniversaryRow)) throw Error("Anniversary response unavailable");
  // An empty window names the next date after it; a failed read leaves the plain empty line.
  const nextOn = payload.length
    ? null
    : await readNextAnniversary(signal).catch((error: unknown) => {
        if (!signal.aborted) reportAppFailure("Could not read the next closing anniversary.", error);
        return null;
      });
  return { rows: payload, nextOn, care: await care };
}

async function readNextAnniversary(signal: AbortSignal) {
  const response = await fetchAnniversaries("/api/engine/closing-anniversaries/next", signal);
  if (!response.ok) {
    if (!signal.aborted) reportAppFailure("Could not read the next closing anniversary.", response);
    return null;
  }
  const payload: unknown = await response.json();
  return object(payload) && date(payload.next_anniversary_on) ? payload.next_anniversary_on : null;
}

function careDates(row: CareRow) {
  const { move_in, check_in, anniversary } = row;
  return [
    move_in?.basis === "recorded" && `Moved in ${longDate(move_in.on)}`,
    // A forecast is the partners' target and never a date promised to the client.
    move_in?.basis === "forecast" && `Target move-in ${longDate(move_in.on)}, not confirmed`,
    move_in?.basis === "unknown" && "Move-in not recorded",
    check_in &&
      `${check_in.basis === "target" ? "90-day check-in" : "Suggested 90-day check-in"} ${longDate(check_in.on)}`,
    anniversary &&
      `Anniversary ${longDate(anniversary.on)} · ${anniversary.years} ${anniversary.years === 1 ? "year" : "years"}`,
  ]
    .filter((line) => typeof line === "string")
    .join(" · ");
}

const heldLine = (held: CareHold) =>
  held.reason === "quiet_period"
    ? `Quiet until ${longDate(held.until_on)}. No outreach until then.`
    : "Do not contact. No outreach.";

function CareDraft({ row, prompt }: { row: CareRow; prompt: CarePrompt }) {
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const text = careDraft(prompt, {
    deal_name: row.deal_name.trim() || "the new space",
    partner: row.partner,
    anniversary_years: row.anniversary?.years ?? null,
  });
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied("copied"),
      () => setCopied("failed"),
    );
  return (
    <details>
      <summary>{CARE_LABELS[prompt]}</summary>
      <div className="anniversary-state">
        {text
          .split("\n")
          .filter(Boolean)
          .map((line) => (
            <p key={line}>{line}</p>
          ))}
        <button type="button" className="v2-btn v2-btn--secondary" onClick={() => void copy()}>
          {copied === "copied"
            ? "Copied"
            : copied === "failed"
              ? "Copy failed"
              : `Copy ${CARE_LABELS[prompt].toLowerCase()}`}
        </button>
      </div>
    </details>
  );
}

function ClientCare({ care }: { care: CareRow[] }) {
  return (
    <section aria-label="Client care" className="client-care">
      <p className="anniversary-note">
        Client care <span className="v2-count">{care.length}</span> · Drafts to copy. Nothing is sent.
      </p>
      {care.map((row) => (
        <article key={row.deal_id} className="anniversary-state" aria-label={row.deal_name.trim() || "Unnamed deal"}>
          <p>
            <a href={`/clients?record=${encodeURIComponent(row.client_id)}`}>
              {row.client_name.trim() ? row.client_name : "Unnamed client"}
            </a>
            {" · "}
            <a href={`/deals?deal=${encodeURIComponent(row.deal_id)}`}>
              {row.deal_name.trim() ? row.deal_name : "Unnamed deal"}
            </a>
          </p>
          <p className="anniversary-note">{careDates(row)}</p>
          {row.held && <p className="anniversary-note">{heldLine(row.held)}</p>}
          {row.prompts.map((prompt) => (
            <CareDraft key={prompt} row={row} prompt={prompt} />
          ))}
        </article>
      ))}
    </section>
  );
}

const howFarOff = (days: number) => (days === 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days`);
const longDate = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

export { parseClientAnniversaries };
export function createClientAnniversariesClient({ fetchImpl }: { fetchImpl?: typeof fetch } = {}) {
  return {
    async read({ signal }: { signal?: AbortSignal } = {}): Promise<Snapshot> {
      const response = await fetchAnniversaries(
        "/api/v1/intelligence/client-anniversary-read?horizon_days=30&limit=20&offset=0",
        signal,
        fetchImpl,
      );
      if (!response.ok && response.status !== 503) throw Error("Closing anniversaries unavailable");
      const payload: unknown = await response.json();
      if (!response.ok && (!object(payload) || payload.state !== "unavailable"))
        throw Error("Closing anniversaries unavailable");
      parseClientAnniversaries(payload);
      // Keep the producer evidence fields after validating the snapshot.
      return payload as Snapshot;
    },
  };
}

type AnniversaryRead = Snapshot | EngineRead;

type State = { kind: "loading" } | { kind: "refusal"; message: string } | { kind: "loaded"; value: AnniversaryRead };
type PanelProps = {
  load: (signal: AbortSignal) => Promise<AnniversaryRead>;
  fromEngine: boolean;
  cutover: ReturnType<typeof dealCutover>;
  win: Window | null;
  dispose: () => void;
};

function Panel({ load, fromEngine, cutover, win, dispose }: PanelProps) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const pending = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
  }, []);
  const read = useCallback(async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setState({ kind: "loading" });
    try {
      const value = await load(controller.signal);
      if (pending.current === controller) setState({ kind: "loaded", value });
    } catch {
      if (pending.current === controller) setState({ kind: "refusal", message: "Closing anniversaries unavailable." });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, [load]);
  useEffect(() => {
    win?.addEventListener("pagehide", dispose);
    win?.addEventListener("doctorcre-session-invalidated", dispose);
    void read();
    return () => {
      win?.removeEventListener("pagehide", dispose);
      win?.removeEventListener("doctorcre-session-invalidated", dispose);
      cancel();
    };
  }, [win, dispose, read, cancel]);
  const result = state.kind === "loaded" ? state.value : null;
  const engine = result && "nextOn" in result ? result : null;
  const snapshot = result && "state" in result ? result : null;
  const rows = engine
    ? engine.rows.map((row) => ({ row, key: row.deal_id }))
    : snapshot?.rows.map((row) => ({ row, key: row.evidence_ref }));
  const empty = snapshot ? snapshot.state === "empty" : rows?.length === 0;
  const care = engine?.care?.length ? engine.care : null;
  return (
    <section aria-label="Closing anniversaries" className="anniversaries">
      {cutover && <p className="anniversary-note">Covers deals closed before {cutover.label}.</p>}
      <div className="anniversary-body" aria-live="polite" aria-busy={state.kind === "loading"}>
        {!fromEngine && !empty && (
          <p className="anniversary-note">{cutover ? "Next 30 days." : "Next 30 days · First 20 only."}</p>
        )}
        {state.kind === "loading" && (
          <div className="anniversary-skeleton" aria-hidden="true">
            {[0, 1, 2].map((row) => (
              <div key={row}>
                <span className="skeleton-line" />
                <span className="skeleton-line short" />
              </div>
            ))}
          </div>
        )}
        {state.kind === "refusal" && (
          <div className="anniversary-state">
            <p role="alert">{state.message}</p>
            <button type="button" className="v2-btn v2-btn--secondary" onClick={() => void read()}>
              Retry closing anniversaries
            </button>
          </div>
        )}
        {rows && (
          <>
            {empty && (
              <p className="anniversary-empty">
                {fromEngine || cutover ? "None in the next 30 days." : "None in the first 20."}
                {engine?.nextOn && ` The next one is ${longDate(engine.nextOn)}.`}
              </p>
            )}
            {(snapshot?.state === "unavailable" || snapshot?.state === "needs_input") && (
              <div className="anniversary-state">
                <p role="alert">
                  {snapshot.state === "unavailable"
                    ? "Closing anniversaries are unavailable."
                    : "Closing anniversaries need input."}
                </p>
                <button type="button" className="v2-btn v2-btn--secondary" onClick={() => void read()}>
                  Retry closing anniversaries
                </button>
              </div>
            )}
            {snapshot && !cutover && (
              <p className="anniversary-note">
                As of {snapshot.as_of}. Scanned {snapshot.coverage.scanned}. Skipped invalid{" "}
                {snapshot.coverage.skipped_invalid}.
              </p>
            )}
            {snapshot && snapshot.next_offset !== null && (
              <p className="anniversary-note">{cutover ? "Next 20 shown." : "First 20 shown."}</p>
            )}
            {engine?.care === null && <p className="anniversary-note">Client care could not be read.</p>}
            {rows.length === 0 && care && (
              <div className="anniversary-scroll">
                <ClientCare care={care} />
              </div>
            )}
            {rows.length > 0 && (
              <div className="anniversary-scroll">
                <table className="anniversary-table">
                  <thead>
                    <tr>
                      <th scope="col">
                        Client <span className="v2-count">{rows.length}</span>
                      </th>
                      <th scope="col">Deal</th>
                      <th scope="col">Anniversary</th>
                      <th scope="col">When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ row: r, key }) => (
                      <tr key={key}>
                        <td>
                          <a
                            href={`/clients?record=${encodeURIComponent(r.client_id)}`}
                            title={r.client_name.trim() || undefined}
                          >
                            {r.client_name.trim() ? r.client_name : "Unnamed client"}
                          </a>
                        </td>
                        <td>
                          <a
                            href={`/deals?deal=${encodeURIComponent(r.deal_id)}`}
                            title={r.deal_name.trim() || undefined}
                          >
                            {r.deal_name.trim() ? r.deal_name : "Unnamed deal"}
                          </a>
                        </td>
                        <td>
                          <time dateTime={r.anniversary_on}>{longDate(r.anniversary_on)}</time>
                          <span className="anniversary-years">
                            {" · "}
                            {r.years} {r.years === 1 ? "year" : "years"}
                          </span>
                        </td>
                        <td
                          data-soon={r.days_until === 0 ? "today" : r.days_until === 1 ? "tomorrow" : undefined}
                          data-near={r.days_until >= 2 && r.days_until <= 7 ? "" : undefined}
                        >
                          <span className="anniversary-when">{howFarOff(r.days_until)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {care && <ClientCare care={care} />}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

export function mountClientAnniversaries(host: HTMLElement, { load }: Partial<Pick<PanelProps, "load">> = {}) {
  const root = createBoundedRoot(host, "client-anniversaries");
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    flushSync(() => root.unmount());
  };
  const document = host.ownerDocument;
  const fromEngine = document.documentElement.getAttribute("data-partner-sign-in") === "engine";
  const cutover = fromEngine ? null : dealCutover(document);
  const read =
    load ?? (fromEngine ? readEngineAnniversaries : (signal) => createClientAnniversariesClient().read({ signal }));
  // A fresh key remounts the panel, so a refresh drops every open draft and copy note while it reads again.
  let generation = 0;
  const render = () =>
    flushSync(() =>
      root.render(
        <Panel
          key={generation++}
          load={read}
          fromEngine={fromEngine}
          cutover={cutover}
          win={document.defaultView}
          dispose={dispose}
        />,
      ),
    );
  render();
  return {
    dispose,
    refresh: () => {
      if (!disposed) render();
    },
  };
}

export { mountClientRenewals, renewalClient } from "./client-renewals.tsx";
