import { requireLeadProjection as projection, readLeadWorkspace, validateLeadRow } from "../record-contracts.ts";
import { readWithDeadline } from "./current-read.ts";
import { observeDocClient } from "./doc-context.ts";
import { leadTimestamp } from "./leads-model.ts";
import { createMcpRequests, unknownMcpOutcome } from "./mcp-requests.ts";
import { fetchPartnerIdentity, type SessionFetch, sessionFetch } from "./private-session.ts";
import { createEngagementWriter } from "./prospect-engagement.ts";

export type LeadBoardClientOptions = {
  fetchImpl?: SessionFetch | undefined;
  timeoutMs?: number | undefined;
  docContext?: boolean | undefined;
};

export type LeadRef = {
  id: string;
  registry_ref?: string | null | undefined;
  base_version?: unknown;
};

export type QuietProposal = {
  subject_type: string;
  subject_id: string;
  ref: string | null;
  name: string;
  basis: "created_at" | "last_contact";
  anchor_on: string;
  last_contact_on?: string | null;
  next_action_date?: string | null;
  due_on: string;
  days_overdue: number;
  owner?: string | null;
};

type LeadBoardError = Error & {
  code: string;
  payload: unknown;
  status?: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const optionalText = (value: unknown): value is string | null | undefined => value == null || typeof value === "string";

/** A deliberately small MCP client for Home reads and the versioned Leads workspace.
 * Authentication remains the host's
 * same-origin cookie; there is no client-side identity or alternate endpoint. */
export function createLeadBoardClient(options: LeadBoardClientOptions = {}) {
  const fetchImpl: SessionFetch = options.fetchImpl || ((path, init) => sessionFetch(path, init));
  const requestMcp = createMcpRequests({ fetchImpl, headers: { accept: "application/json" } });

  function typedError(
    payload: unknown,
    fallback = "The lead board request was refused.",
    status?: number,
  ): LeadBoardError {
    const record = isRecord(payload) ? payload : null;
    const message =
      (typeof record?.message === "string" && record.message) ||
      (typeof record?.hint === "string" && record.hint) ||
      fallback;
    const code =
      (typeof record?.error === "string" && record.error) ||
      (typeof record?.code === "string" && record.code) ||
      "tool_error";
    const error: LeadBoardError = Object.assign(new Error(message), {
      code,
      payload: payload || {},
      ...(status ? { status } : {}),
    });
    return error;
  }

  function unconfirmedError(
    outcome: { reason: string; status?: number; payload?: unknown; cause?: unknown },
    mutation: boolean,
    workspaceRead: boolean,
  ): never {
    if (mutation) throw unknownMcpOutcome(outcome.cause || outcome.payload);
    if (workspaceRead && ["envelope", "content", "missing", "payload"].includes(outcome.reason)) projection(false);
    switch (outcome.reason) {
      case "deadline":
        throw outcome.cause;
      case "network":
        throw Object.assign(new Error("The Lead Board could not reach the server."), {
          code: "network_error",
          cause: outcome.cause,
        });
      case "envelope":
        throw typedError(null, "The Lead Board returned an unreadable response.", outcome.status);
      case "http":
      case "rpc": {
        const httpPayload = isRecord(outcome.payload) ? outcome.payload.error || outcome.payload : outcome.payload;
        throw typedError(
          outcome.reason === "rpc" ? outcome.cause : httpPayload,
          `The Lead Board request failed (${outcome.status}).`,
          outcome.status,
        );
      }
      case "content":
        throw typedError(null, "The Lead Board returned malformed content.");
      case "missing":
        throw typedError(null, "The Lead Board returned an incomplete response.");
      case "payload":
        throw Object.assign(
          typedError(null, "The Lead Board returned an unreadable response. The result may be unknown."),
          { code: "unreadable_response" },
        );
      default:
        throw typedError(null, "The Lead Board returned an unreadable response.", outcome.status);
    }
  }

  async function rpc(
    name: string,
    args: Record<string, unknown> = {},
    mutation = false,
    { signal }: { signal?: AbortSignal | undefined } = {},
  ): Promise<Record<string, unknown>> {
    const workspaceRead = name === "lead-board" && args.workspace === "leads";
    const outcome = await requestMcp(name, args, { signal, timeoutMs: options.timeoutMs || 10_000 });
    if (outcome.kind === "authorization") {
      throw typedError(
        { error: outcome.status === 401 ? "not_authenticated" : "forbidden" },
        "Sign-in required",
        outcome.status,
      );
    }
    if (outcome.kind === "unconfirmed") unconfirmedError(outcome, mutation, workspaceRead);
    const { payload, isError } = outcome;
    if (!isRecord(payload)) {
      if (mutation) throw unknownMcpOutcome(payload);
      if (workspaceRead) projection(false);
      throw typedError(null, "The Lead Board returned an incomplete response.");
    }
    if (isError || payload.error || payload.ok === false) {
      if (payload.error === "carr_unavailable") throw unknownMcpOutcome(payload);
      throw typedError(payload);
    }
    if (mutation && payload.ok !== true) throw unknownMcpOutcome(payload);
    return payload;
  }

  async function writeLead(name: string, lead: LeadRef, args: Record<string, unknown>) {
    projection(hasLeadVersion(lead));
    return rpc(name, { ...args, base_version: lead.base_version }, true);
  }

  const observed = observeDocClient(
    {
      getActor: () =>
        readWithDeadline(
          async (signal) => {
            const response = await fetchPartnerIdentity(
              { signal, credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } },
              fetchImpl,
            );
            if (!response.ok) {
              throw typedError(
                {
                  error:
                    response.status === 401
                      ? "not_authenticated"
                      : response.status === 403
                        ? "forbidden"
                        : "session_unavailable",
                },
                "Sign-in required",
                response.status,
              );
            }
            const session: unknown = await response.json();
            const actor = isRecord(session) && isRecord(session.actor) ? session.actor.slug : undefined;
            return typeof actor === "string" && actor.trim() ? actor : null;
          },
          { timeoutMs: options.timeoutMs || 10_000 },
        ),
      getLeadBoard: (callOptions: { signal?: AbortSignal | undefined } = {}) =>
        rpc("lead-board", {}, false, callOptions),
      getIdealClientProfile: (
        filters: Record<string, unknown> = {},
        callOptions: { signal?: AbortSignal | undefined } = {},
      ) => rpc("ideal-client-profile", filters, false, callOptions),
      listPracticeOrigination: ({
        signal,
        ...args
      }: {
        signal?: AbortSignal | undefined;
        [key: string]: unknown;
      } = {}) => rpc("list-practice-origination", args, false, { signal }),
      getLeadDetail: async (
        lead: { id: string },
        {
          correspondence_cursor,
          stage_history_cursor,
        }: { correspondence_cursor?: unknown; stage_history_cursor?: unknown } = {},
      ) => {
        const payload = validateLeadWorkspace(
          await rpc("lead-board", {
            workspace: "leads",
            lead_id: lead.id,
            ...(correspondence_cursor ? { correspondence_cursor } : {}),
            ...(stage_history_cursor ? { stage_history_cursor } : {}),
          }),
        );
        const detail = "detail" in payload ? payload.detail : undefined;
        if (detail !== null) validateLeadDetail(detail, lead.id);
        return payload;
      },
      // The server owns the 45/90-day cadence and who counts as a lead. Send no interval.
      getQuietFollowUps: async () => validateQuietFollowUps(await rpc("quiet-follow-ups", {})),
      setProspectEngagementStatus: createEngagementWriter((args) => rpc("set-prospect-engagement-status", args, true)),
      acknowledgeLeadEmail(lead: LeadRef, key: string, actor: string) {
        return writeLead("acknowledge-lead-email", lead, {
          lead_id: lead.id,
          expected_actor: actor,
          idempotency_key: key,
        });
      },
      claimLead(lead: LeadRef, key: string, actor: string) {
        return writeLead("claim-lead", lead, {
          lead: lead.registry_ref || lead.id,
          lead_id: lead.id,
          expected_actor: actor,
          idempotency_key: key,
        });
      },
      recordStage(lead: LeadRef, stage: string, review: unknown, key: string, actor: string) {
        return writeLead("update-lead", lead, {
          lead: lead.registry_ref || lead.id,
          lead_id: lead.id,
          expected_actor: actor,
          fields: { stage },
          stage_review: review,
          idempotency_key: key,
        });
      },
      linkClient(lead: LeadRef, clientId: string, key: string, actor: string) {
        return writeLead("link-lead-client", lead, {
          lead: lead.registry_ref || lead.id,
          lead_id: lead.id,
          expected_actor: actor,
          client_id: clientId,
          confirmed: true,
          idempotency_key: key,
        });
      },
    },
    options.docContext === false ? null : undefined,
  );
  // Added after observation: the Leads page publishes this read itself, once the identity check agrees.
  return Object.assign(observed, {
    getWorkspace: async (group?: string) =>
      validateLeadWorkspace(await rpc("lead-board", { workspace: "leads", ...(group ? { group } : {}) })),
  });
}

export function hasLeadVersion(lead: unknown): lead is { base_version: number } {
  return (
    isRecord(lead) &&
    Number.isSafeInteger(lead.base_version) &&
    typeof lead.base_version === "number" &&
    lead.base_version > 0
  );
}

export function validateLeadWorkspace(payload: unknown, parseTiming?: (value: unknown) => unknown) {
  return readLeadWorkspace(payload, leadTimestamp, parseTiming);
}

const validCorrespondence = (entry: unknown): boolean =>
  isRecord(entry) &&
  isText(entry.id) &&
  isText(entry.kind) &&
  leadTimestamp(entry.occurred_at) !== null &&
  optionalText(entry.summary) &&
  optionalText(entry.detail);

export function validateLeadDetail<T>(detail: T, id: string, parseTiming?: (value: unknown) => unknown): T {
  validateLeadRow(detail, parseTiming);
  projection(isRecord(detail));
  projection(detail.id === id);
  for (const key of ["phone", "email", "notes", "plans", "est_lease_event"]) projection(optionalText(detail[key]));
  projection(Array.isArray(detail.correspondence) && detail.correspondence.every(validCorrespondence));
  projection(
    Array.isArray(detail.stage_history) &&
      detail.stage_history.every(
        (entry) =>
          isRecord(entry) &&
          isText(entry.event_id) &&
          leadTimestamp(entry.occurred_at) !== null &&
          optionalText(entry.prior_stage) &&
          optionalText(entry.stage) &&
          optionalText(entry.reason),
      ),
  );
  for (const kind of ["correspondence", "stage_history"] as const) {
    const page = detail[`${kind}_page`];
    if (page === undefined) continue;
    const rows = detail[kind];
    projection(
      Array.isArray(rows) &&
        isRecord(page) &&
        typeof page.total === "number" &&
        Number.isSafeInteger(page.total) &&
        page.total >= rows.length &&
        typeof page.has_more === "boolean",
    );
    if (!page.has_more) projection(page.next_cursor === null);
    else if (kind === "correspondence") {
      projection(
        isRecord(page.next_cursor) &&
          isText(page.next_cursor.id) &&
          leadTimestamp(page.next_cursor.occurred_at) !== null,
      );
    } else {
      projection(typeof page.next_cursor === "string" && /^[0-9]+$/.test(page.next_cursor));
    }
  }
  if (detail.research !== undefined) validateResearch(detail.research);
  if (detail.source_email != null && !validCorrespondence(detail.source_email))
    Reflect.set(detail, "source_email", null);
  return detail;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function validateResearch(research: unknown): void {
  projection(
    isRecord(research) &&
      typeof research.state === "string" &&
      ["needs_research", "needs_review", "verified"].includes(research.state) &&
      research.coverage === "recorded_findings_only" &&
      research.external_search_performed === false &&
      typeof research.next_step === "string" &&
      Array.isArray(research.evidence) &&
      research.evidence.length <= 500,
  );
  for (const item of research.evidence) {
    projection(
      isRecord(item) &&
        isText(item.flag_id) &&
        typeof item.kind === "string" &&
        typeof item.found === "boolean" &&
        typeof item.expired === "boolean" &&
        typeof item.proposes_correction === "boolean" &&
        typeof item.source === "string" &&
        typeof item.observed_at === "string" &&
        Number.isFinite(Date.parse(item.observed_at)) &&
        (item.expires_on == null || (typeof item.expires_on === "string" && DAY.test(item.expires_on))),
    );
  }
}

export function validateQuietFollowUps(payload: unknown): { proposals: QuietProposal[]; [key: string]: unknown } {
  projection(
    isRecord(payload) &&
      payload.schema_version === "quiet-follow-ups.v1" &&
      isRecord(payload.cadence) &&
      typeof payload.cadence.lead_days === "number" &&
      Number.isSafeInteger(payload.cadence.lead_days) &&
      payload.cadence.lead_days >= 1 &&
      typeof payload.cadence.vendor_days === "number" &&
      Number.isSafeInteger(payload.cadence.vendor_days) &&
      payload.cadence.vendor_days >= 1 &&
      Array.isArray(payload.proposals) &&
      payload.proposals.length <= 1000 &&
      payload.sent === false &&
      payload.tasks_created === false,
  );
  const proposals: QuietProposal[] = [];
  for (const row of payload.proposals) {
    projection(
      isRecord(row) &&
        isText(row.subject_type) &&
        isText(row.subject_id) &&
        (row.ref === null || isText(row.ref)) &&
        typeof row.name === "string" &&
        (row.basis === "created_at" || row.basis === "last_contact") &&
        typeof row.anchor_on === "string" &&
        DAY.test(row.anchor_on) &&
        typeof row.due_on === "string" &&
        DAY.test(row.due_on) &&
        typeof row.days_overdue === "number" &&
        Number.isSafeInteger(row.days_overdue) &&
        (row.owner == null || isText(row.owner)),
    );
    projection(
      (row.last_contact_on == null || (typeof row.last_contact_on === "string" && DAY.test(row.last_contact_on))) &&
        (row.next_action_date == null || (typeof row.next_action_date === "string" && DAY.test(row.next_action_date))),
    );
    proposals.push({
      subject_type: row.subject_type,
      subject_id: row.subject_id,
      ref: row.ref,
      name: row.name,
      basis: row.basis,
      anchor_on: row.anchor_on,
      ...(row.last_contact_on !== undefined ? { last_contact_on: row.last_contact_on } : {}),
      ...(row.next_action_date !== undefined ? { next_action_date: row.next_action_date } : {}),
      due_on: row.due_on,
      days_overdue: row.days_overdue,
      ...(row.owner !== undefined ? { owner: row.owner } : {}),
    });
  }
  return { ...payload, proposals };
}
