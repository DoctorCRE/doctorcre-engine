import type { DealFilter, DealViewMode } from "../deals-board-controls.tsx";
import { updatedLabel } from "./auto-refresh.ts";
import { type BoardStatus, HEALTH, type ReadHealth, SYNC_STATES } from "./board-sync.ts";
import { type ItemDeal, missingNextStep } from "./deal-items.ts";
import { attentionReason, type DealReviewRow, localDeals } from "./deal-review-model.ts";
import { boardHeadline, groupByColumn } from "./pipeline-model.ts";

type BoardStatusDeal = ItemDeal &
  DealReviewRow & {
    card_attention?: { label?: string | null | undefined } | null | undefined;
  };

type BoardDealScope<TDeal extends BoardStatusDeal = BoardStatusDeal> = {
  deals: ReadonlyMap<string, TDeal>;
  filter: string;
  personalScope: boolean;
  selfActor: string | null;
  filters: ReadonlySet<DealFilter>;
  attention: boolean;
};

type BoardStatusState<TDeal extends BoardStatusDeal = BoardStatusDeal> = BoardDealScope<TDeal> & {
  view: DealViewMode;
  timelineLoaded: boolean;
  boardRead: boolean;
  openDealCount: number | null | undefined;
  boardStatus: string;
};

type BoardStatusPorts<TDeal extends BoardStatusDeal = BoardStatusDeal> = {
  document: Document;
  state: BoardStatusState<TDeal>;
  say: (text: string) => void;
  renderBoard?: (() => void) | undefined;
  renderHistoryStatus?: ((status: BoardStatus) => void) | undefined;
  renderTimelineLoading?: ((status: BoardStatus) => void) | undefined;
};

type TimeElement = HTMLElement & { dateTime: string };

const dealFilterTests: Readonly<Record<DealFilter, (deal: BoardStatusDeal) => boolean>> = {
  "no-next-step": (deal) => missingNextStep(deal),
  date: (deal) => /^Date /.test(deal.card_attention?.label ?? ""),
  reply: (deal) => deal.card_attention?.label === "Reply due",
};

function isTimeElement(element: HTMLElement): element is TimeElement {
  return "dateTime" in element && typeof element.dateTime === "string";
}

function ownerScope(scope: Pick<BoardDealScope, "personalScope" | "selfActor" | "filter">): string | null {
  return scope.personalScope ? scope.selfActor : scope.filter;
}

export function boardReadFailed(health: ReadHealth): boolean {
  return health === HEALTH.FAILED || health === HEALTH.RENDER_FAILED;
}

export function filteredBoardDeals<TDeal extends BoardStatusDeal>(
  scope: Pick<BoardDealScope<TDeal>, "deals" | "filter" | "personalScope" | "selfActor" | "filters">,
): TDeal[] {
  const filters = [...scope.filters];
  return localDeals([...scope.deals.values()], ownerScope(scope)).filter((deal) =>
    filters.every((filter) => dealFilterTests[filter](deal)),
  );
}

export function visibleBoardDeals<TDeal extends BoardStatusDeal>(scope: BoardDealScope<TDeal>): TDeal[] {
  return filteredBoardDeals(scope).filter((deal) => !scope.attention || attentionReason(deal) !== null);
}

export function boardStatusMessage<TDeal extends BoardStatusDeal>(
  state: Pick<
    BoardStatusState<TDeal>,
    "deals" | "filter" | "personalScope" | "selfActor" | "filters" | "attention" | "boardRead" | "openDealCount"
  >,
  status: Pick<BoardStatus, "online" | "board_health"> | null | undefined,
): string {
  if (status && (!status.online || boardReadFailed(status.board_health))) {
    return "The board is unavailable. Refresh to try again.";
  }
  if (!state.boardRead) return "Updating…";
  const unfiltered = !state.personalScope && state.filter === "all" && !state.attention && !state.filters.size;
  return boardHeadline(groupByColumn(visibleBoardDeals(state)), unfiltered ? state.openDealCount : undefined);
}

function syncLabel(sync: BoardStatus["state"]): string {
  if (sync === SYNC_STATES.OFFLINE) return "Offline";
  if (sync === SYNC_STATES.ERROR) return "Board view error";
  if (sync === SYNC_STATES.RECONNECTING) return "Reconnecting";
  return sync === SYNC_STATES.READY ? "Current" : "Updating…";
}

function syncOrbState(sync: BoardStatus["state"]): "healthy" | "urgent" | "attention" | "refreshing" {
  if (sync === SYNC_STATES.READY) return "healthy";
  if (sync === SYNC_STATES.ERROR || sync === SYNC_STATES.OFFLINE) return "urgent";
  return sync === SYNC_STATES.RECONNECTING ? "attention" : "refreshing";
}

function renderViewStatus<TDeal extends BoardStatusDeal>(
  status: BoardStatus,
  { document, state, renderBoard, renderHistoryStatus, renderTimelineLoading }: BoardStatusPorts<TDeal>,
): void {
  if (state.view === "closed" || state.view === "lost") {
    // A failed first read must reveal the history view so Retry is visible.
    if (status.board_error_code === "engine_unavailable" && document.getElementById("closedDealsView")?.hidden) {
      renderBoard?.();
    } else {
      renderHistoryStatus?.(status);
    }
  }
  if (state.view === "timeline" && !state.timelineLoaded) renderTimelineLoading?.(status);
}

function renderSyncBadge(document: Document, sync: BoardStatus["state"]): void {
  const label = syncLabel(sync);
  const orbState = syncOrbState(sync);
  const badge = document.getElementById("boardStatus");
  if (badge) {
    badge.dataset.state = orbState;
    badge.hidden = orbState !== "urgent" && orbState !== "attention";
  }
  const text = document.getElementById("boardStatusLabel");
  if (text && text.textContent !== label) text.textContent = label;
}

function renderBoardFreshness(document: Document, status: BoardStatus): void {
  const asOf = document.getElementById("boardAsOf");
  if (!asOf) return;
  const unavailable = !status.online || boardReadFailed(status.board_health);
  asOf.hidden = !unavailable && !status.last_read_at;
  asOf.textContent = unavailable ? "Unavailable" : status.last_read_at ? updatedLabel(status.last_read_at) : "";
  if (status.last_read_at && isTimeElement(asOf)) asOf.dateTime = new Date(status.last_read_at).toISOString();
}

export function renderBoardStatus<TDeal extends BoardStatusDeal>(
  status: BoardStatus,
  ports: BoardStatusPorts<TDeal>,
): void {
  renderViewStatus(status, ports);
  ports.say(boardStatusMessage(ports.state, status));
  ports.state.boardStatus = status.state;
  renderSyncBadge(ports.document, status.state);
  renderBoardFreshness(ports.document, status);
}
