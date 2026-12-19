import { toDay } from "./calendar-model.ts";

export type DealReviewItem = {
  status?: string | null | undefined;
  due_on?: string | null | undefined;
};

type DealClosedDates = {
  closed_on?: string | null | undefined;
  invoiced_on?: string | null | undefined;
};

type DealPlacementInfo = {
  phase?: string | null | undefined;
  operating_state?: string | null | undefined;
  workspace_kind?: string | null | undefined;
  account_client_id?: string | null | undefined;
};

export type DealReviewRow = DealPlacementInfo &
  DealClosedDates & {
    id: string;
    name?: string | null | undefined;
    owner?: string | null | undefined;
    outcome?: string | null | undefined;
    in_market?: boolean | null | undefined;
    client_status?: string | null | undefined;
    prospect_engagement_status?: string | null | undefined;
    attention?: { reason?: unknown } | null | undefined;
    items?: readonly DealReviewItem[] | null | undefined;
    next_step?: string | null | undefined;
    next_date?: string | null | undefined;
    [key: string]: unknown;
  };

export type DealBoardPayload = {
  actor?: string | null | undefined;
  deals: DealReviewRow[];
  [key: string]: unknown;
};

export type ReviewReceipt = {
  ok: true;
  session_id: string;
  [key: string]: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const OPTIONAL_DEAL_STRINGS = [
  "name",
  "owner",
  "phase",
  "operating_state",
  "workspace_kind",
  "account_client_id",
] as const;

export function validDealBoard(board: unknown): board is DealBoardPayload {
  if (!isRecord(board) || !Array.isArray(board.deals)) return false;
  return board.deals.every(
    (deal) =>
      isRecord(deal) &&
      typeof deal.id === "string" &&
      deal.id.trim().length > 0 &&
      OPTIONAL_DEAL_STRINGS.every((key) => deal[key] == null || typeof deal[key] === "string") &&
      (deal.in_market == null || typeof deal.in_market === "boolean"),
  );
}

/** The engine's sentence for why a deal needs attention, or null. A partner's stored flag is never attention. */
export function attentionReason(deal: { attention?: { reason?: unknown } | null | undefined }): string | null {
  const reason = deal.attention?.reason;
  return typeof reason === "string" && reason.trim() ? reason.trim() : null;
}

export function scopedDeals(board: unknown, scope: string): DealReviewRow[] | null {
  if (!validDealBoard(board) || (scope === "mine" && !board.actor)) return null;
  return board.deals.filter(
    (deal) =>
      !isClosedDeal(deal) &&
      (deal.operating_state || "active") === "active" &&
      (scope !== "mine" || deal.owner === board.actor),
  );
}

export function localDeals<TDeal extends DealReviewRow>(
  rows: readonly TDeal[] | null | undefined,
  owner: string | null = "all",
): TDeal[] {
  return (rows ?? []).filter(
    (deal) =>
      deal.workspace_kind !== "national_account" &&
      !deal.account_client_id &&
      !(deal.client_status === "prospect" && deal.prospect_engagement_status !== "active") &&
      !isClosedDeal(deal) &&
      (owner === "all" || deal.owner === owner),
  );
}

export function isClosedDeal(deal: {
  phase?: unknown;
  outcome?: unknown;
  closed_on?: unknown;
  invoiced_on?: unknown;
}): boolean {
  return (
    ["closed", "invoiced", "dead"].includes(String(deal.phase).toLowerCase()) ||
    Boolean(deal.outcome || deal.closed_on || deal.invoiced_on)
  );
}

/** The oldest due day before `today` among the deal's open actions, or null. */
export function overdueSince(deal: DealReviewRow, today: string): string | null {
  if (isClosedDeal(deal) || (deal.operating_state || "active") !== "active") return null;
  const dues = Array.isArray(deal.items)
    ? deal.items.filter((item) => item.status === "open").map((item) => toDay(item.due_on))
    : typeof deal.next_step === "string" && deal.next_step.trim()
      ? [toDay(deal.next_date)]
      : [];
  return dues.filter((due): due is string => Boolean(due && due < today)).sort()[0] ?? null;
}

/** "N days overdue" between two calendar days, or '' when `since` is not before `today`. */
export function overdueLabel(since: string | null | undefined, today: string | null | undefined): string {
  const days = since && today ? Math.round((Date.parse(today) - Date.parse(since)) / 864e5) : 0;
  return days > 0 ? `${days} day${days === 1 ? "" : "s"} overdue` : "";
}

export function requireReviewReceipt(receipt: unknown): ReviewReceipt {
  if (
    !isRecord(receipt) ||
    receipt.ok !== true ||
    typeof receipt.session_id !== "string" ||
    !receipt.session_id.trim()
  ) {
    throw Object.assign(new Error("Agenda receipt is incomplete. Check outcome to recover the original session."), {
      code: "unknown_outcome",
    });
  }
  return { ...receipt, ok: true, session_id: receipt.session_id };
}
