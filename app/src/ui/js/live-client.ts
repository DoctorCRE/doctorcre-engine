import { businessDay } from "./business-date.ts";
import { authorLabel, PHASE_BY_SLUG, TYPE_TO_UI } from "./client.ts";
import {
  type CommandRequest,
  type CommandState,
  classifyCommandOutcome,
  pendingCommand,
  performCommand,
} from "./command-feedback.ts";
import { fetchRead, readWithDeadline } from "./current-read.ts";
import { requireReviewReceipt } from "./deal-review-model.ts";
import { observeDocClient } from "./doc-context.ts";
import { type EmailActionRequest, requireEmailActionReceipt } from "./email-action-receipt.ts";
import { type EmailDraftRequest, validEmailDraftReceipt, validEmailDraftSaveReceipt } from "./email-draft.ts";
import { sourceTime } from "./email-source-line.ts";
import {
  type DealDetailInput,
  dealNoteArgs,
  dealUpdateKey,
  isEngineDealDetail,
  nextStepKey,
  partnerDealStep,
  prepareDealDetail,
  prepareNextStep,
} from "./local-deals-model.ts";
import { createMcpRequests, type McpOutcome, unknownMcpOutcome } from "./mcp-requests.ts";
import {
  parseChangesPage,
  parseEnginePreference,
  parseMarkedUpdates,
  parseUpdates,
  parseUpdatesCount,
} from "./notifications-model.ts";
import { columnBySlug, noteText } from "./pipeline-model.ts";
import { type SessionFetch, sessionFetch } from "./private-session.ts";
import { createEngagementWriter } from "./prospect-engagement.ts";
import { createRetainedCommands } from "./retained-commands.ts";
import { uuidv4 } from "./uuid.ts";
import { formatCalendarDate } from "./visual-system.ts";

/**
 * Live client: same interface as fixture, against the deployed Worker.
 * Verbs travel as MCP JSON-RPC tools/call over the cookie-authenticated /mcp
 * mount; the event cursor is plain GET /pipeline/changes. Both are same-origin
 * on each reviewed Deal Room host, so no baseUrl is needed in production or
 * staging; one may be passed directly for isolated client tests.
 */

type Payload = Record<string, unknown>;
type Headers = Record<string, string>;
type ReadOptions = { signal?: AbortSignal | undefined };
type Receipt = string | ((data: unknown) => boolean);

export type SaveResult = { ok: true; data: Payload; sent: Payload } | { ok: false; problem: Payload; pending: boolean };
type SaveOnceResult = { ok: true; data: Payload; sent: Payload } | { ok: false; problem: Payload; pending?: boolean };

export type ProspectClient = {
  prospectRequest: (path: string, init?: RequestInit) => Promise<Response>;
  saveProspect: (path: string, operation: string, receipt: string, args?: Payload) => Promise<SaveResult>;
};

export type DealStep = {
  id: string;
  change_id?: number | null | undefined;
  description?: string | null | undefined;
  due_on?: string | null | undefined;
};
type DealEdit =
  | { kind: "note"; text: string }
  | { kind: "step"; text: string; due: string | null; current: DealStep | null };
type ReviewMarkTarget = {
  id: string;
  kind: "deal" | "prospect";
  reviewed: { id: string | null } | null;
  reviewVersion: number | null;
};
export type ReviewEdits = {
  actor: string;
  today: string;
  prospect: ProspectClient;
  mark: (row: ReviewMarkTarget, confirm: boolean) => Promise<SaveResult>;
  step: (id: string) => Promise<DealStep | null>;
  deal: (
    row: { id: string; seen: number | null },
    edit: DealEdit,
  ) => Promise<{ status: string; hint?: string | null | undefined; message?: string | null | undefined } | null>;
};
export type ReviewNote = {
  id: string | undefined;
  summary: string;
  by: string | null | undefined;
  at: string | null | undefined;
};
export type ReviewData = {
  read: (signal?: AbortSignal) => Promise<{ review: unknown; canEdit: boolean }>;
  edits: () => Promise<ReviewEdits>;
  dealNotes: (id: string, signal: AbortSignal) => Promise<ReviewNote[]>;
  phaseLabel: (phase: string) => string | undefined;
  dateLabel: (date: string) => string | null;
  timeLabel: (time: string | null | undefined) => string;
  authorLabel: (author: string | null | undefined) => string;
};

export type LiveClientOptions = {
  baseUrl?: string | undefined;
  selfActor?: string | null | undefined;
  fetchImpl?: SessionFetch | undefined;
  online?: (() => boolean) | undefined;
  readTimeoutMs?: number | undefined;
  writeTimeoutMs?: number | undefined;
  docContext?: boolean | undefined;
};

type SharedRead = { controller: AbortController; waiters: number; read: Promise<unknown> };
type DealCreation = {
  request: Payload;
  intent: Payload;
  actor: unknown;
  result?: { status: "ok"; deal_id: string };
  inFlight?: Promise<{ status: "ok"; deal_id: string }> | null;
  receipt?: Payload & { deal_id: string };
  lead?: Payload;
  leadConfirmed?: boolean;
  note?: Payload;
  noteConfirmed?: boolean;
  creationUncertain?: boolean;
};

const isRecord = (value: unknown): value is Payload => typeof value === "object" && value !== null;
const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
// Payload fields read the way JavaScript reads them: an absent payload throws, and other values have no fields.
function payload(value: unknown): Payload {
  if (value === null || value === undefined) throw new TypeError("Payload unavailable");
  return isRecord(value) ? value : {};
}
function rows(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new TypeError("Payload list unavailable");
  return value;
}
const csrfOf = (binding: string | null) => (binding ?? "").slice((binding ?? "").indexOf(":") + 1);

const isEmailDraftRequest = (value: Readonly<Payload>): value is Readonly<Payload> & EmailDraftRequest =>
  typeof value.proposal_id === "string" &&
  typeof value.base_version === "number" &&
  typeof value.subject === "string" &&
  typeof value.body === "string";
const isEmailActionRequest = (value: Readonly<Payload>): value is Readonly<Payload> & EmailActionRequest =>
  typeof value.proposal_id === "string" && typeof value.base_version === "number";

// Verified pre-commit refusals from new-deal and its argument/subject checks
// in CARR producer 0cc6fe2538a81521bf8c25b0df58aa4063ed614b. Internal and
// unrecognized errors can follow a committed write; retain those for replay.
const CREATION_REFUSALS = new Set([
  "missing_required",
  "subject_not_found",
  "needs_disambiguation",
  "not_a_client",
  "deal_name_exists",
  "deal_save_unavailable",
  "salesforce_id_in_use",
  "unknown_deal_type",
  "unknown_phase",
  "unknown_lane",
  "reload_deals",
]);
const NEXT_CREATION_REFUSALS = new Set([
  "database_refused_the_statement",
  "invalid_field_value",
  "unknown_owner",
  "version_conflict",
  "not_a_prospect",
]);

const clientCopyPath = (deal: string) => `/api/engine/deals/${encodeURIComponent(deal)}/playbook-snapshots`;
const clientCopyFile = (deal: string, snapshot: string) => `${clientCopyPath(deal)}/${encodeURIComponent(snapshot)}`;
const installmentsPath = (deal: string) => `/api/engine/deals/${encodeURIComponent(deal)}/commission-installments`;
const installmentPath = (deal: string, payment: string) => `${installmentsPath(deal)}/${encodeURIComponent(payment)}`;
const installmentReceipt = (data: unknown) =>
  field(data, "ok") === true &&
  typeof field(data, "id") === "string" &&
  Number.isSafeInteger(field(data, "base_version")) &&
  Number(field(data, "base_version")) > 0;

export { dealTypeLabel } from "./client.ts";
export { createCurrentRead } from "./current-read.ts";
export { authorLabel, fetchRead };

// Concurrent identical page reads (Home's layout, Doc and the morning brief all ask
// for the same board) share one request. Nothing is cached once it settles.
const sharedReads = new WeakMap<object, Map<string, SharedRead>>();
let browserCallDecisions: ReturnType<typeof createRetainedCommands<string>> | undefined;
const SHARED_READ_VERBS = new Set(["deal-room-board", "morning-brief"]);

async function readResponseJson(response: Response, message: string): Promise<unknown> {
  if ([204, 205, 304].includes(response.status)) return null;
  try {
    return await response.json();
  } catch (error) {
    if (field(error, "name") !== "AbortError") console.warn(message, { status: response.status });
    return null;
  }
}

// The event log stores values wrapped as {field: value}; the app (and the fixture) speak bare values.
function unwrapEventValues(event: Payload): void {
  const name = event.field;
  for (const side of ["old_value", "new_value"]) {
    const value = event[side];
    if (isRecord(value) && typeof name === "string" && name && name in value) event[side] = value[name];
  }
}

// CARR phase slugs and board labels map one-to-one in both directions.
const PHASE_TO_UI: Readonly<Record<string, string | undefined>> = { ...PHASE_BY_SLUG, dead: "Lost" };
const UI_TO_PHASE: Readonly<Record<string, string | undefined>> = {
  "On Deck": "pending",
  Research: "research",
  "Site selection": "site_selection",
  Negotiation: "negotiation",
  Legal: "legal",
  Diligence: "due_diligence",
  Closing: "closing",
  Closed: "closed",
};
const uiPhase = (value: unknown): unknown => (typeof value === "string" ? PHASE_TO_UI[value] : undefined) || value;
const enginePhase = (value: unknown) => (typeof value === "string" ? UI_TO_PHASE[value] : undefined);
const KNOWLEDGE_STATUS: Readonly<Record<string, string | undefined>> = {
  submit: "proposed",
  approve: "approved",
  decline: "declined",
  retire: "retired",
  reference: "reference",
};

// Chip text, built from the candidate's own fields. A proposal must read as
// a question about a specific deal, and it must never look like something
// that already happened.
function confirmLabel(c: Payload): string {
  const who = c.deal_name || field(c.payload, "deal") || "this deal";
  const p = isRecord(c.payload) ? c.payload : {};
  if (c.kind === "phase_move") return `${who} → phase ${uiPhase(p.value)}?`;
  if (c.kind === "next_step") return `${who} → next step "${p.text || ""}"?`;
  if (c.kind === "new_deal") return `New deal "${p.name || "untitled"}" — create?`;
  if (c.kind === "meeting_record") return "File the meeting summary?";
  return `${who} — log ${p.kind || "activity"}?`;
}

const dealToUi = (d: Payload): Payload => ({
  ...d,
  phase: uiPhase(d.phase),
  type: (typeof d.type === "string" ? TYPE_TO_UI.get(d.type)?.[1] : undefined) ?? d.type,
  next_step: d.next_step || "",
  market: d.market ?? d.city ?? "",
  version: d.version ?? d.base_version,
});
const dealsToUi = (deals: unknown) => (Array.isArray(deals) ? deals.map((deal) => dealToUi(payload(deal))) : undefined);

function problemOf(error: unknown): Payload {
  const problem = field(error, "payload");
  return isRecord(problem) ? problem : { error: field(error, "code") };
}

// Older next_step rows become archived steps; the newest is the fallback current step.
function archiveSteps(thread: unknown) {
  let currentSeen = false;
  const uiThread: Payload[] = [];
  let currentStep: unknown = null;
  for (const row of rows(thread)) {
    const n = payload(row);
    if (n.kind === "next_step") {
      if (!currentSeen) {
        currentSeen = true;
        currentStep = n.text;
      }
      uiThread.push({ ...n, kind: "archived_step" });
    } else {
      uiThread.push(n);
    }
  }
  return { uiThread, currentStep };
}
const dealHistory = (events: unknown) =>
  rows(events).map((row) => {
    const e = payload(row);
    unwrapEventValues(e);
    const val = e.field === "phase" && typeof e.new_value === "string" ? uiPhase(e.new_value) : e.new_value;
    const verb = String(e.verb).replace(/-/g, " ");
    const summary = e.field ? `${verb} · ${e.field} → ${typeof val === "string" ? val : JSON.stringify(val)}` : verb;
    return { ...e, summary };
  });
const dealLists = (page: Payload) => ({
  next_actions: page.next_actions || [],
  items: page.items || [],
  item_schema_version: page.item_schema_version,
  activities: page.activities || [],
  participants: page.participants || [],
  premises: page.premises || [],
  negotiation_rounds: page.negotiation_rounds || [],
  documents: page.documents || [],
});
const engineDealSections = (page: Payload, sections: Payload) => ({
  email_follow_ups: page.email_follow_ups,
  next_deal_saves: page.next_deal_saves === true,
  imported_deal_history: sections.imported_deal_history,
  correspondence: sections.correspondence,
  properties: sections.properties,
  offers: Array.isArray(sections.offers) ? sections.offers : [],
  workflow_suggestions: sections.workflow_suggestions,
  commission: sections.commission,
  commission_split: sections.commission_split,
  invoice: page.invoice ?? null,
  ...(Array.isArray(sections.proposal_ball_holders) && { proposal_ball_holders: sections.proposal_ball_holders }),
  ...(sections.client_copy ? { client_copy: sections.client_copy } : {}),
});
const dealPlanFields = (page: Payload) => ({
  lease: page.lease ?? null,
  checklist: page.checklist ?? null,
  plan: page.plan ?? null,
  record_links: page.record_links ?? [],
  schema_version: page.schema_version,
});

function nextDealRequest(args: Payload, key: unknown, phase: unknown, owner: unknown): Payload {
  const legacyKind = args.deal_type === "purchase" || args.deal_type === "other" ? args.deal_type : undefined;
  const legacyReason = args.deal_type === "startup" ? "start_up" : args.deal_type || undefined;
  return {
    next_deal_save: true,
    idempotency_key: key,
    name: args.name,
    phase,
    owner,
    client_id: args.client_id,
    referred_by_party_id: args.referred_by_party_id,
    prospect_id: args.prospect_id,
    seen_prospect_change_id: args.seen_prospect_change_id,
    kind: args.kind ?? legacyKind,
    reason: args.reason ?? (legacyKind ? undefined : legacyReason),
    market_id: args.market_id,
    renews_lease_id: args.renews_lease_id,
    seen_lease_version_id: args.seen_lease_version_id,
  };
}
const legacyDealRequest = (args: Payload, key: unknown, phase: unknown): Payload => ({
  client: args.client,
  name: args.name,
  deal_type: args.deal_type || "other",
  phase,
  segment: args.segment || undefined,
  city: args.market || undefined,
  lane: args.lane || "territory",
  reason: "Created in the Deal Room",
  idempotency_key: key,
});

function uiChangeEvent(e: Payload) {
  if (e.field === "client_id") e.move_name = field(e.new_value, "client_name") || field(e.new_value, "name");
  unwrapEventValues(e);
  // BOTH sides, through the one table above. A change receipt states what
  // the value WAS as well as what it became, and a prior phase left as a
  // record-layer slug names a phase no surface has ever shown: the board
  // says "Diligence", never "due_diligence" — and never "Due diligence"
  // either, which is what a generic slug-humanizer would produce.
  if (e.field !== "phase") return;
  for (const side of ["old_value", "new_value"]) {
    const value = e[side];
    if (typeof value === "string") e[side] = uiPhase(value);
  }
}

// A call that produced no payload: refused access, an HTTP or RPC failure, or an unknown outcome.
function unansweredError(verb: string, outcome: Exclude<McpOutcome, { kind: "payload" }>): unknown {
  if (outcome.kind === "authorization")
    return Object.assign(new Error(`live ${verb} -> HTTP ${outcome.status}`), { status: outcome.status });
  if (outcome.reason === "http")
    return Object.assign(new Error(`live ${verb} -> HTTP ${outcome.status}`), {
      status: outcome.status,
      body: outcome.body,
    });
  if (outcome.reason === "rpc")
    return Object.assign(new Error(`live ${verb} rpc error: ${field(outcome.cause, "message")}`), {
      rpcCode: field(outcome.cause, "code"),
    });
  if (["network", "deadline", "envelope", "payload"].includes(outcome.reason)) return outcome.cause;
  return unknownMcpOutcome(outcome.cause);
}
function refusalError(verb: string, args: Readonly<Payload>, answer: unknown, refusal: unknown) {
  const err = Object.assign(new Error(`live ${verb} refused: ${refusal || "tool_error"}`), { payload: answer });
  if (verb === "new-deal") Object.assign(err, { creationStage: "new-deal" });
  const creationRefusal =
    verb === "new-deal" &&
    (CREATION_REFUSALS.has(text(refusal)) ||
      (args.next_deal_save === true && NEXT_CREATION_REFUSALS.has(text(refusal))));
  const candidateRefusal =
    ["resolve-candidate", "resolve-post-call-candidate"].includes(verb) &&
    ["refused", "conflict"].includes(classifyCommandOutcome({ error: err }).status);
  return Object.assign(err, { writeRefusal: creationRefusal || candidateRefusal });
}
function emailConfirmation(verb: string, args: Readonly<Payload>, answer: unknown) {
  const contract = verb === "confirm-email-next-step" ? "email-next-step.v1" : "email-deal-progress.v1";
  const receipt = isRecord(answer) ? answer : null;
  if (
    receipt?.contract !== contract ||
    receipt.status !== "confirmed" ||
    receipt.requires_confirmation !== false ||
    receipt.deal !== args.deal ||
    field(receipt.source, "activity_id") !== args.activity_id ||
    receipt.proposal_digest !== args.proposal_digest
  )
    throw unknownMcpOutcome(new Error("Email confirmation receipt unavailable"));
  return { ...receipt, ok: true };
}
function requireDraftReceipt(verb: string, args: Readonly<Payload>, answer: unknown) {
  if (verb === "edit-email-draft" && !(isEmailDraftRequest(args) && validEmailDraftSaveReceipt(answer, args)))
    throw unknownMcpOutcome(new Error("Draft save receipt unavailable"));
  if (verb === "submit-email-draft" && !(isEmailDraftRequest(args) && validEmailDraftReceipt(answer, args)))
    throw unknownMcpOutcome(new Error("Reply submission receipt unavailable"));
}

export function createLiveClient(opts: LiveClientOptions = {}) {
  const baseUrl = (opts.baseUrl || "").replace(/\/$/, "");
  let selfActor = opts.selfActor || null;
  const fetchImpl: SessionFetch = opts.fetchImpl || ((path, init) => sessionFetch(`${baseUrl}${path}`, init));
  const online = opts.online || (() => globalThis.navigator?.onLine !== false);
  const page = globalThis.document?.documentElement;
  let changeFeedRetired = false;
  const changeFeedEnabled = () => !changeFeedRetired && !page?.hasAttribute("data-deals-from-engine");
  const disableChangeFeed = () => {
    changeFeedRetired = true;
    page?.setAttribute("data-deals-from-engine", "");
  };
  const requestMcp = createMcpRequests({ fetchImpl, typedContent: false });
  const dealCreations = new Map<unknown, DealCreation>();
  const fetchReadImpl = (path: string, init?: RequestInit) =>
    fetchRead(path, init, { fetchImpl, timeoutMs: opts.readTimeoutMs || 10_000 });
  const writeTimeoutMs = opts.writeTimeoutMs || 10_000;
  const commands = createRetainedCommands({ scope: () => selfActor });
  const commandSession = async (): Promise<string> => {
    const response = await fetchReadImpl("/auth/session", {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
    });
    if (!response.ok)
      throw Object.assign(new Error("Sign in again before checking this write."), { status: response.status });
    const session: unknown = await response.json();
    const slug = field(field(session, "actor"), "slug");
    const csrf = field(session, "csrf_token");
    if (typeof slug !== "string" || typeof csrf !== "string" || !csrf)
      throw new Error("The current session could not be verified. No write was sent.");
    if (selfActor && selfActor !== slug)
      throw Object.assign(new Error("Session changed. Reopen the record before writing."), { code: "session_changed" });
    return `${slug}:${csrf}`;
  };
  // Browser call decisions survive this client, so a reopened page can still reconcile them.
  const callDecisionCommands = () => {
    if (!page || opts.fetchImpl) return sessionCommands;
    browserCallDecisions ??= createRetainedCommands({ scope: commandSession });
    return browserCallDecisions;
  };
  const postPartnerRecord = async (
    path: string,
    receipt: Receipt,
    body: Readonly<Payload>,
    binding: string | null,
    send: (path: string, init?: RequestInit) => Promise<Response> = fetchReadImpl,
  ): Promise<{ ok: true; data: Payload; sent: Payload }> => {
    const response = await send(path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-carr-csrf": csrfOf(binding) },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    if (!response.ok) throw Object.assign(Error("Save refused"), { status: response.status, payload: data });
    if (typeof receipt === "function" ? !receipt(data) : typeof field(data, receipt) !== "string")
      throw Error("Save receipt unavailable");
    if (!isRecord(data)) throw Error("Save receipt unavailable");
    return { ok: true, data, sent: body };
  };
  const sessionCommands = createRetainedCommands({ scope: commandSession });
  const sessionWrites = new Set([
    "link-parties",
    "set-next-step",
    "set-market-agent",
    "set-national-account-owner",
    "create-national-account",
    "create-national-market-deal",
    "start-deal-review",
    "review-deal",
    "end-deal-review",
    "resolve-candidate",
    "resolve-post-call-candidate",
    "undo-call-change",
    "review-call-outcome",
    "review-deal-update",
    "confirm-email-filing",
    "confirm-email-next-step",
    "confirm-email-deal-progress",
    "dismiss-email-proposal",
    "snooze-email-proposal",
    "handle-email-proposal",
    "edit-email-draft",
    "submit-email-draft",
    "register-client-portal",
    "decide-engine-deal-email",
  ]);

  const readTimeoutMs = opts.readTimeoutMs || 10_000;
  const rpc = (verb: string, args: Payload = {}, signal?: AbortSignal, headers?: Headers): Promise<unknown> => {
    if (!SHARED_READ_VERBS.has(verb)) return rawRpc(verb, args, signal, readTimeoutMs, headers);
    if (signal?.aborted) return readWithDeadline(async () => null, { signal, timeoutMs: readTimeoutMs });
    const transport = opts.fetchImpl || sessionFetch;
    let reads = sharedReads.get(transport);
    if (!reads) {
      reads = new Map();
      sharedReads.set(transport, reads);
    }
    const shared = reads;
    const key = JSON.stringify([baseUrl, selfActor, verb, args, readTimeoutMs]);
    let entry = shared.get(key);
    if (!entry) {
      const controller = new AbortController();
      const current: SharedRead = {
        controller,
        waiters: 0,
        read: rawRpc(verb, args, controller.signal, readTimeoutMs).finally(() => {
          if (shared.get(key) === current) shared.delete(key);
        }),
      };
      entry = current;
      shared.set(key, entry);
    }
    const sharedRead = entry;
    sharedRead.waiters++;
    const release = () => {
      signal?.removeEventListener("abort", release);
      if (--sharedRead.waiters === 0 && shared.get(key) === sharedRead) {
        shared.delete(key);
        sharedRead.controller.abort();
      }
    };
    signal?.addEventListener("abort", release, { once: true });
    return readWithDeadline(async () => structuredClone(await sharedRead.read), {
      signal,
      timeoutMs: readTimeoutMs,
    }).finally(() => {
      if (!signal?.aborted) release();
    });
  };

  // Engine answers keep their status and body so the page can read the refusal's code.
  const engineAnswer = async (response: Response): Promise<unknown> => {
    const body = await readResponseJson(response, "Could not read the Engine response.");
    if (!response.ok)
      throw Object.assign(new Error(`engine ${response.status}`), { status: response.status, payload: body });
    return body;
  };
  const engineRead = async (path: string, signal?: AbortSignal) =>
    engineAnswer(await fetchReadImpl(path, { ...(signal ? { signal } : {}), headers: { accept: "application/json" } }));
  const engineSave = (path: string, body: unknown, csrf?: string) =>
    readWithDeadline(
      async (signal) =>
        engineAnswer(
          await fetchImpl(path, {
            method: "POST",
            credentials: "same-origin",
            signal,
            headers: { "content-type": "application/json", ...(csrf ? { "x-carr-csrf": csrf } : {}) },
            body: JSON.stringify(body),
          }),
        ),
      { timeoutMs: writeTimeoutMs },
    );

  const knowledgeWrite = (path: string, args: Payload, accepts: (data: unknown) => boolean) =>
    sessionCommands
      .send(path, args, async (body, binding) => {
        const data = await engineSave(path, body, csrfOf(binding));
        if (!accepts(data)) throw new Error("Save receipt unavailable");
        return { ok: true, data };
      })
      .then((result) => payload(result).data);

  const revisionPath = (item: string, version: unknown) =>
    `/api/engine/knowledge/${encodeURIComponent(item)}/${version}`;

  async function rawRpc(
    verb: string,
    args: Readonly<Payload> = {},
    signal?: AbortSignal,
    timeoutMs?: number,
    headers?: Headers,
  ): Promise<unknown> {
    const outcome = await requestMcp(verb, args, { signal, timeoutMs, headers });
    if (outcome.kind !== "payload") throw unansweredError(verb, outcome);
    const { payload: answer, isError } = outcome;
    const refusal = field(answer, "error");
    if (isError || (refusal && field(answer, "ok") !== true)) throw refusalError(verb, args, answer, refusal);
    if (verb === "start-deal-review") requireReviewReceipt(answer);
    if (verb === "confirm-email-next-step" || verb === "confirm-email-deal-progress")
      return emailConfirmation(verb, args, answer);
    requireDraftReceipt(verb, args, answer);
    return answer;
  }

  function requireActive(signal?: AbortSignal) {
    if (signal?.aborted) throw Object.assign(new Error("Write cancelled before dispatch"), { code: "not_sent" });
  }

  async function write(verb: string, args: Readonly<Payload>, timeoutMs?: number, signal?: AbortSignal) {
    // A disconnected app may keep local drafts, but must never attempt a
    // canonical write. The caller retains the same request for reconciliation.
    if (!online()) {
      throw Object.assign(new Error("Offline. Reconnect and review before saving."), { payload: { error: "offline" } });
    }
    // Existing command/form callers already retain their reviewed request.
    // Keep those domain receipt contracts intact; cover the unretained paths
    // and the old fallback that minted a different key on every attempt.
    if (args.idempotency_key && !sessionWrites.has(verb)) return rawRpc(verb, args, undefined, timeoutMs);
    const target = [
      "assessment_id",
      "proposal_id",
      "activity_id",
      "deal",
      "candidate_id",
      "account_client_id",
      "event_id",
      "human_ref",
      "session_id",
      "section_id",
      "entity_ref",
      "fact_key",
      "loop_id",
      "conversation_id",
      "suggestion_id",
      "commission_id",
      "board_id",
      "client_id",
      "field",
      "projection_id",
    ]
      .filter((key) => args[key] !== undefined)
      .map((key) => [key, args[key]]);
    const operationKey = JSON.stringify([verb, target]);
    const retained = sessionWrites.has(verb) ? sessionCommands : commands;
    return retained.send(operationKey, args, (request, binding) => {
      requireActive(signal);
      return rawRpc(
        verb,
        request,
        signal,
        timeoutMs || writeTimeoutMs,
        sessionWrites.has(verb) ? { "x-carr-csrf": csrfOf(binding) } : undefined,
      );
    });
  }

  function replaceMarketAgent(args: Payload) {
    let removals: Map<unknown, Payload> | undefined;
    let added: unknown;
    return sessionCommands.send(
      JSON.stringify(["replace-market-agent", args.deal]),
      args,
      async (request, binding) => {
        if (!online())
          throw Object.assign(new Error("Offline. Reconnect before saving."), { payload: { error: "offline" } });
        const { deal, agent_party_id, seen_change_id } = request;
        const headers = { "x-carr-csrf": csrfOf(binding) };
        const save = async (verb: string, body: Readonly<Payload>, party: unknown) => {
          const receipt = await rawRpc(verb, body, undefined, writeTimeoutMs, headers);
          if (
            !isRecord(receipt) ||
            receipt.ok !== true ||
            receipt.deal_id !== deal ||
            receipt.party_id !== party ||
            receipt.role !== "market_agent"
          )
            throw unknownMcpOutcome(new Error("Market agent receipt unavailable"));
          return receipt;
        };
        if (!removals) {
          const detail = await rpc("get-deal-room", { deal, defer_sections: true }).catch((error: unknown) => {
            if (field(error, "name") !== "AbortError") console.warn("Could not read the current market agents.");
            return null;
          });
          if (
            !isRecord(detail) ||
            detail.deal_id !== deal ||
            !Number.isSafeInteger(detail.seen) ||
            !Array.isArray(detail.participants)
          )
            throw Object.assign(new Error("Could not read the current market agents. Reload the deal and try again."), {
              code: "not_sent",
            });
          removals = new Map();
          for (const participant of detail.participants) {
            const { party_id, role } = payload(participant);
            if (role !== "market_agent") continue;
            if (party_id === agent_party_id) added = { ok: true, deal_id: deal, party_id, role };
            else if (!removals.has(party_id))
              removals.set(party_id, { deal, party_id, role, seen_change_id, idempotency_key: uuidv4() });
          }
        }
        added ??= await save("set-market-agent", request, agent_party_id);
        // eslint-disable-next-line no-restricted-syntax -- Send a removal once per distinct prior agent in the retained snapshot for each click.
        for (const [party, removal] of removals) {
          await save("remove-deal-participant", removal, party);
          removals.delete(party);
        }
        return added;
      },
      "replace-market-agent",
    );
  }

  function emailAction(method: string, verb: string, args: Payload, context?: { activityId?: string }) {
    const activityId = context?.activityId;
    return sessionCommands.send(
      JSON.stringify(["email-action", args.proposal_id]),
      args,
      async (request, binding) => {
        if (!online())
          throw Object.assign(new Error("Offline. Reconnect before checking outcome."), {
            payload: { error: "offline" },
          });
        const receipt = await rawRpc(verb, request, undefined, writeTimeoutMs, { "x-carr-csrf": csrfOf(binding) });
        if (!isEmailActionRequest(request)) throw Error("Unconfirmed action receipt");
        requireEmailActionReceipt(method, request, receipt, activityId);
        return receipt;
      },
      method,
    );
  }

  async function savePartnerRecordOnce(path: string, receipt: Receipt, args: Payload): Promise<SaveOnceResult> {
    let binding: string;
    try {
      binding = await commandSession();
    } catch (error) {
      return { ok: false, problem: problemOf(error) };
    }
    try {
      return await postPartnerRecord(path, receipt, { ...args, idempotency_key: uuidv4() }, binding, fetchImpl);
    } catch (error) {
      return { ok: false, problem: problemOf(error), pending: classifyCommandOutcome({ error }).status === "unknown" };
    }
  }

  async function savePartnerRecord(
    path: string,
    key: string,
    receipt: Receipt,
    args?: Payload | null,
  ): Promise<SaveResult> {
    try {
      const request = args ?? sessionCommands.pending(key);
      if (!request) return { ok: false, problem: { error: undefined }, pending: false };
      const result = await sessionCommands.send(key, request, (body, binding) =>
        postPartnerRecord(path, receipt, body, binding),
      );
      const { data, sent } = payload(result);
      return { ok: true, data: payload(data), sent: payload(sent) };
    } catch (error) {
      return { ok: false, problem: problemOf(error), pending: Boolean(field(error, "pendingRequest")) };
    }
  }

  async function getDeal(dealId: string, { signal }: ReadOptions = {}) {
    const page = payload(await rpc("get-deal-room", { deal: dealId, defer_sections: true }, signal));
    const {
      thread = [],
      critical_dates = [],
      events = [],
      imported_deal_history,
      correspondence,
      email_threads,
      properties,
      offers,
      workflow_suggestions,
      proposal_ball_holders,
      client_copy,
      commission,
      commission_split,
      deal_id,
      ...fields
    } = page;
    // Canonical action fields win over historical notes. The newest note
    // is only a fallback for older producers without an action field.
    // Older next_step rows remain archived; notes pass through.
    const hasCanonicalStep = Object.hasOwn(fields, "next_step") || Object.hasOwn(fields, "next_action");
    const canonicalStep = fields.next_step ?? fields.next_action ?? "";
    const { uiThread, currentStep } = archiveSteps(thread);
    return {
      deal: dealToUi({ id: deal_id, ...fields, next_step: hasCanonicalStep ? canonicalStep : (currentStep ?? "") }),
      thread: uiThread,
      critical_dates: rows(critical_dates).map((row) => {
        const cd = payload(row);
        return { ...cd, label: cd.note || cd.kind, date: cd.due_on };
      }),
      history: dealHistory(events),
      ...dealLists(page),
      ...(isEngineDealDetail(page)
        ? engineDealSections(page, {
            imported_deal_history,
            correspondence,
            properties,
            offers,
            workflow_suggestions,
            commission,
            commission_split,
            proposal_ball_holders,
            client_copy,
          })
        : Object.hasOwn(page, "email_threads")
          ? { email_threads }
          : {}),
      ...dealPlanFields(page),
    };
  }

  async function createDeal(args: Payload) {
    const key = args.idempotency_key || uuidv4();
    const phase = enginePhase(args.phase) || args.phase || "pending";
    const owner = args.owner || selfActor;
    const request =
      args.next_deal_save || args.prospect_id !== undefined
        ? nextDealRequest(args, key, phase, owner)
        : legacyDealRequest(args, key, phase);
    const intent = { ...request, client: args.client, owner, notes: args.notes || "" };
    let operation = dealCreations.get(key);
    if (operation && JSON.stringify(operation.intent) !== JSON.stringify(intent))
      throw new Error("Reconcile the original deal creation before changing its fields.");
    if (!operation) {
      operation = { request, intent, actor: intent.owner };
      dealCreations.set(key, operation);
    }
    if (operation.result) return operation.result;
    if (operation.inFlight) return operation.inFlight;
    const creation = operation;
    creation.inFlight = (async () => {
      const res = await creationReceipt(creation, key);
      const dealId = res.deal_id;
      if (!request.next_deal_save) await assignCreatedLead(creation, dealId);
      if (intent.notes && !creation.noteConfirmed) {
        creation.note ||= {
          deal: dealId,
          text: intent.notes,
          idempotency_key: uuidv4(),
          ...(request.next_deal_save ? { seen_change_id: res.change_id, happened_at: new Date().toISOString() } : {}),
        };
        const noteRequest = creation.note;
        const note = await write("add-deal-note", noteRequest);
        if (field(note, "ok") !== true) throw new Error("Note receipt is unavailable. Reconcile the same request.");
        creation.noteConfirmed = true;
      }
      creation.result = { status: "ok", deal_id: dealId };
      return creation.result;
    })();
    try {
      return await creation.inFlight;
    } finally {
      creation.inFlight = null;
    }
  }

  async function sendCreation(creation: DealCreation, key: unknown) {
    try {
      return await write("new-deal", creation.request);
    } catch (error) {
      // Only a verified first creation refusal proves no deal was made.
      // A refusal after an uncertain attempt cannot retire that intent.
      if (field(error, "writeRefusal") && !creation.creationUncertain) {
        dealCreations.delete(key);
        if (isRecord(error)) error.creationRefused = true;
      } else creation.creationUncertain = true;
      throw error;
    }
  }

  async function creationReceipt(creation: DealCreation, key: unknown) {
    const res: unknown = creation.receipt ?? (await sendCreation(creation, key));
    const dealId = field(res, "deal_id");
    if (!isRecord(res) || typeof dealId !== "string" || !dealId.trim()) {
      creation.creationUncertain = true;
      throw new Error("Created deal receipt is unavailable. Reconcile the same request.");
    }
    creation.receipt = { ...res, deal_id: dealId };
    return creation.receipt;
  }

  async function assignCreatedLead(creation: DealCreation, dealId: string) {
    if (!creation.lead) {
      const fresh = await rpc("get-deal-room", { deal: dealId, defer_sections: true });
      const baseVersion = field(fresh, "base_version");
      if (!Number.isInteger(baseVersion))
        throw new Error("Created deal version is unavailable; lead was not assigned.");
      creation.lead = {
        deal: dealId,
        new_lead: creation.actor,
        base_version: baseVersion,
        idempotency_key: uuidv4(),
      };
    }
    if (!creation.leadConfirmed) {
      const lead = await write("set-lead", creation.lead ?? {});
      if (field(lead, "ok") !== true) throw new Error("Lead receipt is unavailable. Reconcile the same request.");
      creation.leadConfirmed = true;
    }
  }

  async function getChanges(
    cursor: string | null,
    { signal, since }: ReadOptions & { since?: string | number | Date | undefined } = {},
  ) {
    if (!changeFeedEnabled()) return null;
    let position = cursor;
    // Versioned pipeline keyset format. Starting at a clock cutoff avoids
    // replaying years of history; subsequent cursors remain server-issued.
    if (!position && since) {
      const timestamp = new Date(since).toISOString();
      position = btoa(JSON.stringify({ recorded_at: timestamp, id: "00000000-0000-0000-0000-000000000000" }))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
    }
    const q = position ? `?cursor=${encodeURIComponent(position)}` : "";
    const data = await readWithDeadline(
      async (currentSignal): Promise<unknown> => {
        const res = await fetchImpl(`/pipeline/changes${q}`, { credentials: "same-origin", signal: currentSignal });
        if (res.status === 204) {
          disableChangeFeed();
          return null;
        }
        // Refusal is decided by the headers. Its diagnostic body must not
        // turn a known authorization failure into a statusless read failure.
        if (!res.ok) throw Object.assign(new Error(`live changes -> ${res.status}`), { status: res.status });
        return res.json();
      },
      { signal, timeoutMs: readTimeoutMs },
    );
    if (!changeFeedEnabled()) return null;
    for (const row of rows(payload(data).events || [])) uiChangeEvent(payload(row));
    return data;
  }

  const client = {
    mode: "live" as const,
    get changeFeedEnabled() {
      return changeFeedEnabled();
    },
    get selfActor() {
      return selfActor;
    },
    async readAssuranceHealth(args: unknown) {
      const { assuranceHealthRequest } = await import("./assurance-health-model.ts");
      return rpc("read-assurance-health", assuranceHealthRequest(args));
    },
    async linkParties(args: Payload) {
      return write("link-parties", args);
    },
    async getRelationshipNetwork({
      signal,
      step,
      activity,
    }: ReadOptions & { step?: string | undefined; activity?: string | undefined } = {}) {
      const query = new URLSearchParams({ contract: "relationship-network.v1" });
      const focus = step ? { key: "step", id: step } : activity ? { key: "activity", id: activity } : null;
      if (focus) query.set(focus.key, focus.id);
      const read = () =>
        fetchReadImpl(`/api/v1/business/relationships?${query}`, {
          ...(signal ? { signal } : {}),
          credentials: "same-origin",
          cache: "no-store",
          headers: { accept: "application/json" },
        });
      let response = await read();
      if (
        focus &&
        response.status === 400 &&
        field(await readResponseJson(response, "Could not read the relationships refusal."), "error") ===
          "QUERY_INVALID"
      ) {
        query.delete(focus.key);
        response = await read();
      }
      if (!response.ok) throw Object.assign(new Error("Relationships unavailable"), { status: response.status });
      const network: unknown = await response.json();
      return network;
    },

    // Each deal carries `field_base` — the latest committed event id and time for
    // every editable cell, read in the same statement as the values it belongs
    // to. It passes through untouched: it is the record layer's own identity for
    // an event, in the record layer's own field vocabulary, and translating or
    // rebuilding it would be inventing one.
    async getHeldInvoices(deal: string, signal?: AbortSignal) {
      const path = `/api/engine/deals/${encodeURIComponent(deal)}/held-invoices`;
      return engineAnswer(
        await fetchReadImpl(path, { ...(signal ? { signal } : {}), headers: { accept: "application/json" } }),
      );
    },
    async applyHeldInvoice(deal: string, invoice: string, selection: Payload): Promise<SaveResult> {
      const path = `/api/engine/deals/${encodeURIComponent(deal)}/held-invoices/${encodeURIComponent(invoice)}/apply`;
      return this.savePartnerRecord(path, path, "invoice_id", selection);
    },
    async getInvoiceTracker({ signal }: ReadOptions = {}) {
      return rpc("read-invoice-tracker", {}, signal);
    },
    async markInvoicePaid(args: Payload) {
      return write("record-commission-receipt", args, writeTimeoutMs);
    },
    pendingCommissionInstallment(deal: string) {
      return sessionCommands.pending(installmentsPath(deal));
    },
    async recordCommissionInstallment(deal: string, args?: Payload | null): Promise<SaveResult> {
      const path = installmentsPath(deal);
      return this.savePartnerRecord(path, path, installmentReceipt, args);
    },
    async editCommissionInstallment(deal: string, payment: string, body: Payload): Promise<SaveOnceResult> {
      return savePartnerRecordOnce(installmentPath(deal, payment), installmentReceipt, body);
    },
    async removeCommissionInstallment(deal: string, payment: string, body: Payload): Promise<SaveOnceResult> {
      return savePartnerRecordOnce(
        `${installmentPath(deal, payment)}/remove`,
        (data) => field(data, "ok") === true && field(data, "id") === payment,
        body,
      );
    },
    async undoPaymentReceipt(receipt: string): Promise<SaveOnceResult> {
      return savePartnerRecordOnce(
        `/api/engine/payment-receipt-emails/${encodeURIComponent(receipt)}/undo`,
        (data) => field(data, "ok") === true && field(data, "receipt_id") === receipt,
        {},
      );
    },
    async saveDealCommission(deal: string, body: Payload): Promise<SaveOnceResult> {
      return this.savePartnerRecordOnce(
        `/api/engine/deals/${encodeURIComponent(deal)}/commission`,
        (data) => field(data, "ok") === true && Number.isSafeInteger(field(data, "base_version")),
        body,
      );
    },
    async undoAutomaticPhaseMove(args: Payload) {
      return write("undo-automatic-phase-move", args);
    },
    async undoInvoiceClose(args: Payload) {
      return write("undo-invoice-close", args);
    },
    async listPracticeOrigination({ signal, ...args }: ReadOptions & Payload = {}) {
      return rpc("list-practice-origination", args, signal);
    },
    async getHomeAgenda({ signal }: ReadOptions = {}) {
      const agenda = payload(await rpc("read-home-agenda", {}, signal));
      selfActor = text(agenda.actor) || selfActor;
      return { ...agenda, deals: Array.isArray(agenda.deals) ? dealsToUi(agenda.deals) : agenda.deals };
    },
    async getPostCallFollowups({ signal }: ReadOptions = {}) {
      return rpc("read-post-call-followups", {}, signal);
    },

    savePartnerRecordOnce,
    savePartnerRecord,

    async getCalendarItems() {
      const response = await fetchReadImpl("/api/engine/calendar/critical-dates");
      if (!response.ok)
        throw Object.assign(new Error("Calendar dates could not be read."), { status: response.status });
      const data: unknown = await response.json();
      if (
        !isRecord(data) ||
        data.schema_version !== "calendar-critical-dates.v1" ||
        !Array.isArray(data.critical_dates) ||
        (data.next_steps !== undefined && !Array.isArray(data.next_steps))
      )
        throw new Error("Calendar dates could not be read.");
      return data;
    },

    async getCalendarMeetings({ from, to }: { from: string; to: string }) {
      const response = await fetchReadImpl(`/api/engine/calendar/meetings?${new URLSearchParams({ from, to })}`);
      if (!response.ok) throw Object.assign(new Error("Meetings could not be read."), { status: response.status });
      const data: unknown = await response.json();
      if (!isRecord(data) || data.schema_version !== "calendar-meetings.v1" || !Array.isArray(data.meetings))
        throw new Error("Meetings could not be read.");
      return data;
    },

    getFilingDeals(signal?: AbortSignal) {
      return engineRead("/api/engine/deals/filing-options", signal);
    },

    async getBoard(
      options: ReadOptions & {
        workspace?: string;
        account_client_id?: string;
        include?: unknown;
        defer_timeline?: boolean;
      } = {},
    ): Promise<Payload> {
      const board = payload(
        await rpc(
          "deal-room-board",
          {
            workspace: options.workspace || "all",
            ...(options.account_client_id ? { account_client_id: options.account_client_id } : {}),
            ...(options.include ? { include: options.include } : {}),
            ...(options.defer_timeline ? { defer_timeline: true } : {}),
          },
          options.signal,
        ),
      );
      if (board.board_from_engine === true) disableChangeFeed();
      selfActor = text(board.actor) || selfActor;
      return {
        ...board,
        deals: Array.isArray(board.deals) ? dealsToUi(board.deals) : board.deals,
        lost_deals: dealsToUi(board.lost_deals),
        closed_deals: dealsToUi(board.closed_deals),
      };
    },

    async readDealDocumentText(args: Payload = {}, { signal }: ReadOptions = {}) {
      return rpc("read-deal-document-text", args, signal);
    },

    async listDealDocuments(args: Payload = {}, { signal }: ReadOptions = {}) {
      return rpc("list-deal-documents", args, signal);
    },

    getDeal,

    // The confirm strip, live: proposals distilled from a recorded call. The
    // label is built here from the candidate's own shape, never from a
    // server-supplied string, and every disposition goes through
    // resolve-candidate, which is the only thing that writes.
    async getPendingConfirms() {
      const { candidates = [] } = payload(await rpc("capture-queue", {}));
      return {
        proposals: rows(candidates).map((row) => {
          const c = payload(row);
          return { id: c.id, deal_id: field(c.payload, "deal") || null, label: confirmLabel(c) };
        }),
      };
    },

    async getCallContext({ deal_ids }: { deal_ids: unknown }) {
      return rpc("get-call-context", { deal_ids });
    },

    async resolveConfirm({ proposal_id, accept, idempotency_key }: Payload) {
      const res = await write("resolve-candidate", { candidate_id: proposal_id, accept, idempotency_key });
      return { status: "ok", event: null, ref: field(res, "ref") || null };
    },

    async resolvePostCallCandidate({ candidate_id, accept, idempotency_key }: Payload) {
      return write("resolve-post-call-candidate", { candidate_id, accept, idempotency_key });
    },

    async readDealUpdateReviews(args: Payload = {}) {
      return rpc("read-deal-update-reviews", args);
    },
    async reviewDealUpdate(args: Payload) {
      return write("review-deal-update", args);
    },
    async listEmailProposals(args: Payload = {}, signal?: AbortSignal) {
      return rpc("list-email-proposals", args, signal);
    },
    async decideDealEmail({ proposal_id, decision, idempotency_key, edits }: Payload) {
      return write("decide-engine-deal-email", { proposal_id, decision, idempotency_key, ...(edits ? { edits } : {}) });
    },
    async previewEmailNextStep(args: Payload) {
      return rpc("preview-email-next-step", args);
    },
    async previewEmailDealProgress(args: Payload) {
      return rpc("preview-email-deal-progress", args);
    },
    async previewEmailFiling(args: Payload) {
      return rpc("preview-email-filing", args);
    },
    getPendingEmailAction(proposalId: string) {
      return sessionCommands.details(JSON.stringify(["email-action", proposalId]));
    },
    async snoozeEmailProposal(args: Payload) {
      return emailAction("snoozeEmailProposal", "snooze-email-proposal", args);
    },
    async handleEmailProposal(args: Payload) {
      return emailAction("handleEmailProposal", "handle-email-proposal", args);
    },
    async confirmEmailFiling(args: Payload, context?: { activityId?: string }) {
      return emailAction("confirmEmailFiling", "confirm-email-filing", args, context);
    },
    async confirmEmailNextStep(args: Payload) {
      return write("confirm-email-next-step", args);
    },
    async confirmEmailDealProgress(args: Payload) {
      return write("confirm-email-deal-progress", args);
    },
    async editEmailDraft(args: Payload) {
      return write("edit-email-draft", args);
    },
    async submitEmailDraft(args: Payload) {
      return write("submit-email-draft", args);
    },
    async dismissEmailProposal(args: Payload) {
      return write("dismiss-email-proposal", args);
    },

    async listKnowledge(filters: Record<string, string> = {}) {
      const query = new URLSearchParams(filters).toString();
      return engineRead(`/api/engine/knowledge${query ? `?${query}` : ""}`);
    },
    async getKnowledge(item: string, version: unknown) {
      return engineRead(revisionPath(item, version));
    },
    async getKnowledgeCoverage() {
      return engineRead("/api/engine/knowledge/coverage");
    },
    async getPracticeDiagnostics(signal?: AbortSignal) {
      return engineAnswer(
        await fetchReadImpl("/api/engine/job-runs/practice-diagnostics", {
          ...(signal ? { signal } : {}),
          cache: "no-store",
          headers: { accept: "application/json" },
        }),
      );
    },
    async getStaleKnowledge() {
      return engineRead("/api/engine/knowledge/stale");
    },
    async rehearseKnowledgeManifest(manifest: unknown) {
      return engineSave("/api/engine/knowledge/manifest/rehearsal", manifest);
    },
    async importKnowledgeManifest(manifest: unknown) {
      return knowledgeWrite(
        "/api/engine/knowledge/manifest/drafts",
        { manifest },
        (data) => field(data, "committed") === true,
      );
    },
    async getTownConfirmation(id: string) {
      return engineRead(`/api/engine/home/cards/town_confirmation:${encodeURIComponent(id)}`);
    },
    async decideKnowledge(item: string, version: unknown, args: Payload) {
      return knowledgeWrite(
        `${revisionPath(item, version)}/decision`,
        args,
        (data) =>
          field(data, "item_id") === item &&
          field(data, "version") === version &&
          field(data, "status") === (typeof args.decision === "string" ? KNOWLEDGE_STATUS[args.decision] : undefined),
      );
    },
    async saveKnowledgeDraft(item: string | null | undefined, args: Payload) {
      const path = item
        ? `/api/engine/knowledge/${encodeURIComponent(item)}/revisions`
        : "/api/engine/knowledge/drafts";
      return knowledgeWrite(
        path,
        args,
        (data) =>
          typeof field(data, "item_id") === "string" &&
          (!item || field(data, "item_id") === item) &&
          Number.isInteger(field(data, "version")),
      );
    },
    async getDealPlaybook(deal?: string | null) {
      return engineRead(
        deal
          ? `/api/engine/deals/${encodeURIComponent(deal)}/workflow-playbook`
          : "/api/engine/knowledge/workflow-playbook",
      );
    },
    async movePlaybookDeal(deal: string, args: Payload) {
      return knowledgeWrite(
        `/api/engine/deals/${encodeURIComponent(deal)}/changes`,
        args,
        (data) => field(data, "deal_id") === deal && typeof field(data, "phase_changed_at") === "string",
      );
    },
    async saveWorkflowTodo(deal: string, todo: string, action: string, args: Payload = {}) {
      return knowledgeWrite(
        `/api/engine/deals/${encodeURIComponent(deal)}/workflow/todos/${encodeURIComponent(todo)}/${action}`,
        args,
        (data) => field(data, "deal_id") === deal && field(data, "todo_key") === todo,
      );
    },
    async saveWorkflowOverride(args: Payload) {
      return knowledgeWrite(
        "/api/engine/knowledge/workflow-overrides",
        args,
        (data) => typeof field(data, "override_id") === "string",
      );
    },
    async prepareClientCopy(deal: string) {
      return knowledgeWrite(
        clientCopyPath(deal),
        {},
        (data) => typeof field(data, "snapshot_id") === "string" && typeof field(data, "content") === "string",
      );
    },
    async approveClientCopy(deal: string, snapshot: string) {
      return knowledgeWrite(
        `${clientCopyFile(deal, snapshot)}/release`,
        {},
        (data) => field(data, "snapshot_id") === snapshot,
      );
    },
    async downloadClientCopy(deal: string, snapshot: string) {
      const response = await fetchReadImpl(clientCopyFile(deal, snapshot), { headers: { accept: "text/plain" } });
      if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "text/plain")
        throw new Error("Client copy unavailable");
      return response.blob();
    },

    async readDealCallOutcomes(dealId: string) {
      return engineRead(`/api/engine/deals/${encodeURIComponent(dealId)}/call-outcomes`);
    },

    async decideCallProposal({
      proposal_id,
      decision,
      seen_current_step,
    }: {
      proposal_id: string;
      decision?: string | null | undefined;
      seen_current_step?: unknown;
    }) {
      const retained = callDecisionCommands();
      const key = JSON.stringify(["call-decision", proposal_id]);
      const args = decision
        ? { decision, ...(seen_current_step !== undefined && { seen_current_step }) }
        : retained.pending(key);
      if (!args) return;
      return retained.send(key, args, async (request, binding) => {
        const receipt = await engineSave(
          `/api/engine/proposals/${encodeURIComponent(proposal_id)}/decision`,
          request,
          csrfOf(binding),
        );
        if (
          field(receipt, "proposal_id") !== proposal_id ||
          field(receipt, "status") !== (request.decision === "accept" ? "accepted" : "dismissed")
        )
          throw new Error("Call decision receipt unavailable");
        return { ok: true };
      });
    },

    async readCallOutcomes() {
      return rpc("read-call-outcomes", {});
    },

    async undoCallChange({ candidate_id, base_version }: Payload) {
      return write("undo-call-change", { candidate_id, base_version });
    },

    async reviewCallOutcome({ session_id, expected_source_version }: Payload) {
      return write("review-call-outcome", { session_id, expected_source_version });
    },

    getChanges,

    async patchDealField(input: Payload) {
      const phase = input.field === "phase" ? enginePhase(input.value) : undefined;
      const args = phase ? { ...input, value: phase } : input;
      // `change_reason` rides through untouched: the partner's
      // own words are sent to CARR verbatim, never composed or reshaped here.
      // `event_id` / `event_recorded_at` ride through on the ok answer: the
      // record's own identity for the event this write committed, which is what
      // lets the board advance that cell's base without waiting a poll for the
      // feed to say the same thing. Nothing is derived here.
      const res = await write("patch-deal-field", args);
      if (isRecord(res) && res.ok === false && res.conflict) {
        const c = payload(res.conflict);
        return {
          status: "conflict",
          conflict: {
            conflict_id: c.id,
            deal: c.deal_id,
            field: c.field,
            a: { actor: c.actor_a, value: c.value_a },
            b: { actor: c.actor_b, value: c.value_b },
          },
        };
      }
      return { status: "ok", ...(isRecord(res) ? res : {}) };
    },

    async resolveConflict(args: Payload) {
      return write("resolve-conflict", args);
    },

    // Keep the version the partner reviewed so a crossed edit cannot silently overwrite it.
    async updateDeal(args: Payload) {
      return write("update-deal", args);
    },
    async recordDealItem(args: Payload) {
      return write("record-deal-item", {
        ...args,
        source_ref: args.source_ref || `app:deal-item:${args.idempotency_key}`,
      });
    },
    async instructDealItem(args: Payload) {
      return write("instruct-deal-item", args);
    },
    async completeOneAction(args: Payload) {
      return write("complete-one-action", args, writeTimeoutMs);
    },
    async completeDealStep({
      next_step_id,
      base_version,
      idempotency_key,
    }: {
      next_step_id: string;
      base_version: number;
      idempotency_key: string;
    }) {
      if (!online())
        throw Object.assign(new Error("Offline. Reconnect before saving."), { payload: { error: "offline" } });
      return readWithDeadline(
        async (signal) => {
          const response = await fetchImpl(`/api/engine/next-steps/${encodeURIComponent(next_step_id)}/end`, {
            method: "POST",
            credentials: "same-origin",
            signal,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ resolution: "done", base_version, idempotency_key }),
          });
          const body = await readResponseJson(response, "Could not read the step completion response.");
          if (!response.ok)
            throw Object.assign(new Error("Step completion refused"), { status: response.status, payload: body });
          const changeId = field(body, "change_id");
          if (
            !isRecord(body) ||
            body.error ||
            body.next_step_id !== next_step_id ||
            body.status !== "done" ||
            typeof changeId !== "number" ||
            !Number.isSafeInteger(changeId) ||
            changeId <= base_version
          )
            throw new Error("Step completion receipt unavailable");
          return { ...body, ok: true };
        },
        { timeoutMs: writeTimeoutMs },
      );
    },
    async completeDealItem(args: Payload) {
      return write("complete-deal-item", args);
    },
    async addDealNote(args: Payload) {
      return write("add-deal-note", args);
    },

    async logActivity(args: Payload) {
      return write("log-activity", args);
    },

    async setNextStep(args: Payload) {
      return write("set-next-step", args);
    },

    // A date that matters to the record, with the place it came from. `source`
    // is not optional at the record layer and is not defaulted here: a date
    // whose provenance nobody stated is one this app will not invent one for.
    async addCriticalDate(args: Payload) {
      return write("add-critical-date", args);
    },
    async confirmCriticalDate(args: Payload) {
      return write("confirm-critical-date", args);
    },
    async resolveCriticalDate(args: Payload) {
      return write("resolve-critical-date", args);
    },

    createDeal,

    async morningBrief({ signal, fresh }: ReadOptions & { fresh?: boolean | undefined } = {}) {
      return fresh ? rawRpc("morning-brief", {}, signal, readTimeoutMs) : rpc("morning-brief", {}, signal);
    },

    async updates() {
      return parseUpdates(await engineRead("/api/engine/updates"));
    },
    ...(page?.hasAttribute("data-home-today-from-engine") && {
      async rankedHomeCount() {
        const ranked = field(await engineRead("/api/engine/doc/work/ranked"), "items");
        if (!Array.isArray(ranked)) throw Error("Invalid Home ranking.");
        return ranked.length;
      },
    }),
    async updatesCount() {
      return parseUpdatesCount(await engineRead("/api/engine/updates/count"));
    },
    async markUpdatesRead(args: Payload & { update_ids: readonly string[] }) {
      return parseMarkedUpdates(await engineSave("/api/engine/updates/read", args), args.update_ids);
    },
    async preferences() {
      return parseEnginePreference(await engineRead("/api/engine/preferences"));
    },
    async savePreferences(args: Payload) {
      const answer = await engineSave("/api/engine/preferences", args);
      if (field(answer, "ok") !== true) throw new Error("Invalid preferences receipt");
      return {
        ok: true,
        replayed: field(answer, "replayed") === true,
        preference: parseEnginePreference(answer),
      };
    },
    commissionSplits() {
      return engineRead("/api/engine/commission-splits");
    },
    async saveCommissionSplits(user: string, body: Payload) {
      const answer = await engineSave(`/api/engine/commission-splits/${encodeURIComponent(user)}`, body);
      if (field(answer, "ok") !== true) throw new Error("Invalid commission split receipt");
      return answer;
    },
    async updateChanges(before: string | null = null) {
      return parseChangesPage(
        await engineRead(`/api/engine/updates/changes${before ? `?before=${encodeURIComponent(before)}` : ""}`),
      );
    },

    async answerBoardQuestion(args: Payload) {
      return write("answer-board-question", args);
    },

    // -------------------------------------------- Doc conversations page (B07)
    // One read and three writes, passed through untouched. NONE of them names an
    // actor: the creator, the grantor and every timestamp are derived inside the
    // definer functions, and additionalProperties:false turns an attempt to name
    // one into a schema error. The read goes through `rpc` because it carries no
    // idempotency key; the three writes go through `write` because they do. Note
    // that create's key BECOMES the conversation id, so a second key is a second
    // conversation — the kernel's retained request is what keeps that honest.
    async readDocConversation(args: Payload = {}, { signal }: ReadOptions = {}) {
      return rpc("read-doc-conversation", args, signal);
    },
    async listDocConversations(args: Payload = {}, { signal }: ReadOptions = {}) {
      return rpc("list-doc-conversations", args, signal);
    },
    async askSession() {
      const response = await fetchReadImpl("/auth/session", { credentials: "same-origin", cache: "no-store" });
      const session: unknown = await response.json();
      const actor = field(field(session, "actor"), "slug");
      if (!response.ok || typeof actor !== "string" || !actor) throw Error("Sign in to continue.");
      return { actor };
    },
    async createDocConversation(args: Payload) {
      return write("create-doc-conversation", args);
    },
    async renameDocConversation(args: Payload) {
      return write("rename-doc-conversation", args);
    },
    async shareDocConversation(args: Payload) {
      return write("share-doc-conversation", args);
    },

    // ------------------------------------------------ global search (B05)
    // Two READS, passed through untouched. NEITHER names an actor, a tenant or
    // a kind: `find` declares one property and `find-and-catch-up` two, both
    // under additionalProperties:false, so a third argument is refused by the
    // gateway with `unregistered_operation_fields` before the handler runs.
    // They go through `rpc` because they carry no idempotency key.
    async find(
      args: Payload = {},
      { signal, searchRecords = false }: ReadOptions & { searchRecords?: boolean | undefined } = {},
    ) {
      return rpc("find", args, signal, searchRecords ? { "x-doctorcre-search": "search.v1" } : undefined);
    },
    async findAndCatchUp(args: Payload = {}, { signal }: ReadOptions = {}) {
      return rpc("find-and-catch-up", args, signal);
    },

    setProspectEngagementStatus: createEngagementWriter((args) =>
      write("set-prospect-engagement-status", args, writeTimeoutMs),
    ),
    async startReview(args: Payload) {
      return write("start-deal-review", args);
    },
    async reviewDeal(args: Payload) {
      return write("review-deal", args);
    },
    async endReview(args: Payload) {
      return write("end-deal-review", args);
    },
    async setMarketAgent(args: Payload) {
      return args.agent_party_id ? replaceMarketAgent(args) : write("set-market-agent", args);
    },
    async searchPeople(query: string, signal?: AbortSignal) {
      const result = await rpc("search-parties-v1", { query }, signal);
      const parties = field(result, "parties");
      if (field(result, "schema_version") !== "party-search.v1" || !Array.isArray(parties))
        throw new Error("People could not be loaded.");
      return parties
        .filter((row) => field(row, "kind") === "person")
        .map((row): [unknown, unknown] => [field(row, "id"), field(row, "display_name")]);
    },
    async setNationalAccountOwner(args: Payload) {
      return write("set-national-account-owner", args);
    },
    async createNationalAccount(args: Payload) {
      return write("create-national-account", args);
    },
    async getMarketDealChoices(accountId: string) {
      const read = async (path: string): Promise<unknown> => {
        const response = await fetchReadImpl(`/api/engine/${path}`);
        if (!response.ok) throw new Error("Market deal choices could not be loaded.");
        return response.json();
      };
      const [marketList, locationList] = await Promise.all([
        read("markets"),
        read(`national-accounts/${encodeURIComponent(accountId)}/locations`),
      ]);
      return {
        markets: rows(marketList).map((row): [unknown, unknown] => {
          const { market_id, name } = payload(row);
          return [market_id, name];
        }),
        locations: rows(locationList).map((row): [unknown, unknown] => {
          const { party_id, name } = payload(row);
          return [party_id, name];
        }),
      };
    },
    async createNationalMarketDeal(args: Payload) {
      return write("create-national-market-deal", args);
    },
    async revertDealField(args: Payload) {
      return write("revert-deal-field", args);
    },
  };
  return opts.docContext === false ? client : observeDocClient(client);
}

export type LiveClient = ReturnType<typeof createLiveClient>;
type DealReader = Pick<LiveClient, "getDeal">;

const DETAIL_SECTIONS = [
  "activities",
  "thread",
  "next_actions",
  "critical_dates",
  "participants",
  "premises",
  "negotiation_rounds",
  "documents",
  "history",
  "email_follow_ups",
  "workflow_suggestions",
  "correspondence",
];
function hasDetailSections(detail: Payload): detail is Payload & DealDetailInput {
  return DETAIL_SECTIONS.every((section) => {
    const value = detail[section];
    return value === undefined || (Array.isArray(value) && value.every((row) => row && typeof row === "object"));
  });
}
function validateDetail(detail: unknown, id: string) {
  const deal = field(detail, "deal");
  if (!isRecord(detail) || !isRecord(deal) || deal.id !== id || typeof deal.name !== "string")
    throw new Error("Invalid detail");
  if (!hasDetailSections(detail)) throw new Error("Invalid detail section");
  return prepareDealDetail(detail);
}
export function readDealDetail(client: DealReader, id: string, signal?: AbortSignal) {
  return readWithDeadline((current) => client.getDeal(id, { signal: current }), { signal }).then((detail) =>
    validateDetail(detail, id),
  );
}

export async function readCurrentStepDeal(client: DealReader, id: string) {
  try {
    return await client.getDeal(id);
  } catch (error) {
    if (field(error, "name") !== "AbortError") console.warn("Could not read the deal for the current step.");
    return null;
  }
}

export function prospectClient(client: Pick<LiveClient, "savePartnerRecord">): ProspectClient {
  return {
    prospectRequest: fetchRead,
    saveProspect: (path, operation, receipt, args) =>
      client.savePartnerRecord(path, `prospect:${operation}`, receipt, args),
  };
}

// prepareNextStep refuses any detail whose deal is not the one being edited.
const hasDealId = (detail: unknown): detail is DealDetailInput =>
  typeof field(field(detail, "deal"), "id") === "string";
const versionOf = (value: unknown) => (typeof value === "number" || value === null ? value : undefined);

export function createWeeklyReviewClient(week: string): ReviewData {
  const path = "/api/engine/weekly-reviews";
  let client = createLiveClient();
  let commands: CommandState = {};
  return {
    async read(signal) {
      const response = await fetchRead(`${path}?week_of=${week}`, signal ? { signal } : {});
      if (!response.ok) throw new Error("Review unavailable");
      const review: unknown = await response.json();
      return { review, canEdit: response.headers.get("x-doctorcre-deal-saves") === "on" };
    },
    async edits() {
      const { actor } = await client.askSession();
      client = createLiveClient({ selfActor: actor });
      return {
        actor,
        prospect: prospectClient(client),
        today: businessDay(),
        async step(id) {
          return partnerDealStep(await readDealDetail(client, id), actor);
        },
        mark(row, confirm) {
          const markId = row.reviewed?.id;
          const key = `weekly:${week}:${row.kind}:${row.id}:${markId ?? "mark"}`;
          const seen_change_id = row.reviewVersion;
          const fields = markId
            ? { seen_change_id }
            : { seen_change_id, week_of: week, [row.kind === "deal" ? "deal_id" : "party_id"]: row.id };
          return client.savePartnerRecord(
            markId ? `${path}/${encodeURIComponent(markId)}/remove` : path,
            key,
            "review_id",
            confirm ? undefined : fields,
          );
        },
        async deal(row, edit) {
          if (!Number.isSafeInteger(row.seen)) return { status: "failed" };
          const isNote = edit.kind === "note";
          const operationKey = isNote ? dealUpdateKey(actor, row.id) : nextStepKey(row.id);
          const pending = pendingCommand(commands, operationKey);
          const seen = pending ? pending.request.seen_change_id : row.seen;
          // A retained step replays its request; a new one is checked against the deal's current step.
          const stepArgs = async (args: Payload & { deal: string }, current: DealStep | null) => {
            if (pending) return { status: "ready" as const, args: { ...pending.request, ...args } };
            const detail = await readCurrentStepDeal(client, row.id);
            return prepareNextStep({
              detail: hasDealId(detail) ? detail : null,
              actor,
              args,
              reviewed: { currentStep: current },
            });
          };
          const base = { deal: row.id, text: edit.text };
          const happenedAt = pending?.request.happened_at;
          const prepared = isNote
            ? {
                status: "ready" as const,
                args: dealNoteArgs(
                  base,
                  versionOf(seen),
                  pending && { request: { happened_at: typeof happenedAt === "string" ? happenedAt : undefined } },
                  new Date().toISOString(),
                ),
              }
            : await stepArgs({ ...base, seen_change_id: seen, next_date: edit.due }, edit.current);
          if (prepared.status !== "ready") return prepared.status === "failed" ? null : prepared;
          const args: Payload = prepared.args;
          return performCommand({
            operationKey,
            args,
            newKey: uuidv4,
            getState: () => commands,
            setState: (next) => {
              commands = next;
            },
            call: (request: Readonly<CommandRequest>) =>
              isNote ? client.addDealNote(request) : client.setNextStep(request),
          });
        },
      };
    },
    async dealNotes(id, signal) {
      const detail = await readDealDetail(client, id, signal);
      return detail.thread
        .filter((note) => note.kind === "note")
        .slice(0, 3)
        .map((note) => ({
          id: note.id,
          summary: noteText(note.text),
          by: note.actor,
          at: note.at || note.created_at || note.recorded_at,
        }));
    },
    phaseLabel: (phase) => columnBySlug(phase)?.label,
    authorLabel,
    dateLabel: formatCalendarDate,
    timeLabel: sourceTime,
  };
}
