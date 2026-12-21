import type { ActionLinkTarget } from "../../shared/action-links.ts";
import {
  type CriticalDateAddRequest,
  type CriticalDateConfirmRequest,
  type CriticalDateResolveRequest,
  DEAL_BOARD_VERSION,
  type DealBoard,
  type DealPartyRequest,
  type DealPhaseUndoRequest,
  type DealSaveRequest,
} from "../../shared/deals.ts";
import type { LeadChangeRequest } from "../../shared/leads.ts";

type Unvalidated<T> = { [Field in keyof T]: unknown };

type BoardRow = DealBoard["deals"][number];
const boardText = [
  "id",
  "name",
  "owner",
  "phase",
  "type",
  "next_step",
  "market",
  "city",
] as const satisfies (keyof BoardRow)[];
const boardVersions = ["version", "base_version"] as const satisfies (keyof BoardRow)[];
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export const isEngineDealDetail = (detail: unknown): detail is Record<string, unknown> =>
  record(detail) && Array.isArray(detail.email_follow_ups);

function boardRows(value: unknown): value is Partial<BoardRow>[] {
  return (
    Array.isArray(value) &&
    value.every(
      (row) =>
        record(row) &&
        boardText.every((field) => row[field] == null || typeof row[field] === "string") &&
        boardVersions.every((field) => row[field] == null || typeof row[field] === "number"),
    )
  );
}

function closedCounts(value: unknown): value is NonNullable<DealBoard["closed_counts"]> {
  return (
    record(value) &&
    typeof value.all === "number" &&
    Number.isSafeInteger(value.all) &&
    value.all >= 0 &&
    record(value.by_owner) &&
    Object.values(value.by_owner).every(
      (count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
    )
  );
}

export function readEngineBoard(value: unknown) {
  if (!record(value) || value.schema_version !== DEAL_BOARD_VERSION) return undefined;
  const { schema_version, actor, deals, closed_deals, lost_deals, closed_counts } = value;
  if (
    !boardRows(deals) ||
    (actor !== undefined && typeof actor !== "string") ||
    (closed_deals !== undefined && !boardRows(closed_deals)) ||
    (lost_deals !== undefined && !boardRows(lost_deals)) ||
    (closed_counts !== undefined && !closedCounts(closed_counts))
  )
    return null;
  return {
    ...value,
    schema_version,
    deals,
    ...(actor !== undefined && { actor }),
    ...(closed_deals !== undefined && { closed_deals }),
    ...(lost_deals !== undefined && { lost_deals }),
    ...(closed_counts !== undefined && { closed_counts }),
  } satisfies Pick<DealBoard, "schema_version"> & {
    deals: Partial<DealBoard["deals"][number]>[];
    closed_deals?: Partial<NonNullable<DealBoard["closed_deals"]>[number]>[];
    lost_deals?: Partial<NonNullable<DealBoard["lost_deals"]>[number]>[];
    closed_counts?: DealBoard["closed_counts"];
  } & Partial<Pick<DealBoard, "actor">>;
}

function dealSave<Body extends Unvalidated<DealSaveRequest>>(path: string, body: Body) {
  return { path: "/api/engine" + path, body };
}

export function phaseUndo(deal: string, idempotency_key: string, event_id: string, base_version: unknown) {
  const body = { idempotency_key, event_id, base_version } satisfies Unvalidated<DealPhaseUndoRequest>;
  return dealSave(`/deals/${deal}/phase/undo`, body);
}

export function dealParty(deal: string, idempotency_key: string, party_id: string, role: unknown, remove: boolean) {
  const body = { idempotency_key, party_id, role } satisfies Unvalidated<DealPartyRequest>;
  return dealSave(`/deals/${deal}/parties${remove ? "/remove" : ""}`, body);
}

export function addDealDate(deal: string, idempotency_key: string, args: Record<string, unknown>) {
  const { kind, due_on, source, note } = args;
  const body = { idempotency_key, kind, due_on, source, note } satisfies Unvalidated<CriticalDateAddRequest>;
  return dealSave(`/deals/${deal}/critical-dates`, body);
}

export function decideDealDate(id: string, idempotency_key: string, confirm: boolean, args: Record<string, unknown>) {
  if (confirm) {
    const { replace_prior } = args;
    const body = {
      idempotency_key,
      ...(replace_prior !== undefined && { replace_prior }),
    } satisfies Unvalidated<CriticalDateConfirmRequest>;
    return dealSave(`/critical-dates/${id}/confirm`, body);
  }
  const { resolution, reason } = args;
  const body = {
    idempotency_key,
    resolution,
    reason,
    ...(args.expected_status !== undefined && { expected_status: args.expected_status }),
  } satisfies Unvalidated<CriticalDateResolveRequest>;
  return dealSave(`/critical-dates/${id}/resolve`, body);
}

export function leadSaveBody(action: LeadChangeRequest["action"], args: Record<string, unknown>) {
  const { base_version, expected_actor, idempotency_key, fields, stage_review, client_id, confirmed } = args;
  const body: Unvalidated<LeadChangeRequest> = { action, base_version, expected_actor, idempotency_key };
  if (action === "stage") {
    if (
      !fields ||
      typeof fields !== "object" ||
      Array.isArray(fields) ||
      Object.keys(fields).length !== 1 ||
      !("stage" in fields) ||
      typeof fields.stage !== "string" ||
      (stage_review &&
        typeof stage_review === "object" &&
        "undo_event_id" in stage_review &&
        stage_review.undo_event_id !== undefined)
    )
      return null;
    body.stage = fields.stage;
    if (fields.stage === "archived")
      body.reason =
        stage_review && typeof stage_review === "object" && "reason" in stage_review ? stage_review.reason : undefined;
  }
  if (action === "link")
    Object.assign(body, { client_id, confirmed } satisfies Unvalidated<
      Pick<LeadChangeRequest, "client_id" | "confirmed">
    >);
  return body;
}

export function readActionLinkTarget(value: unknown): ActionLinkTarget | null {
  if (!value || typeof value !== "object" || !("kind" in value) || !("path" in value) || typeof value.path !== "string")
    return null;
  const { kind, path } = value;
  return kind === "reply_draft" || kind === "doc_skill" || kind === "lead" ? { kind, path } : null;
}
