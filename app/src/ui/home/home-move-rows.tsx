import type { ComponentProps } from "react";
import { docWork, wholeDollars } from "./briefing.ts";
import type { DeskRow } from "./dashboard-read.ts";
import { DecisionSave, WatchActions } from "./deal-decision-workbench.tsx";
import { DocSpark } from "./doc-spark.tsx";
import { isWaitingCard } from "./home-inbox-helpers.ts";
import { taskButtons } from "./home-inbox-row.tsx";
import { renderMoveTitle } from "./home-move-panes.tsx";
import { type DeskRowGroup, type MoveGroup, moveDealFee, moveSummary, moveTone, type QueueMove } from "./move-queue.ts";
import { DisclosureChevron } from "./queue-icons.tsx";
import { tileOf } from "./sections.tsx";
import { weeklyAudienceLabel } from "./weekly-email.tsx";

type QuickActionPorts = {
  readOnly: boolean;
  quickDisabled: boolean;
  dropMeeting(key: string): Promise<void>;
  decisionSave: Required<NonNullable<ComponentProps<typeof DecisionSave>["value"]>>;
  rowNeighbours(id: string): string[];
  refreshDecisions(): Promise<unknown>;
  focusRow(preferred: string[]): void;
  inboxRow: Parameters<typeof taskButtons>[1];
};

type VendorMovePorts = {
  openingLocked: boolean;
  selectMove(move: QueueMove, opener: HTMLElement, keyboard: boolean): void;
};

type ActivateMoveRowPorts = {
  selectMove(move: QueueMove, opener: HTMLElement, keyboard: boolean): void;
  selectDeskRow(row: DeskRow, opener: HTMLElement, keyboard: boolean): void;
};

type DocWorkRowPorts = {
  paneShown: boolean;
  outreachPicked: boolean;
  chosenId: string | undefined;
  openingLocked: boolean;
  selectDeskRow(row: DeskRow, opener: HTMLElement, keyboard: boolean): void;
};

export type MoveRowPorts = QuickActionPorts &
  VendorMovePorts &
  ActivateMoveRowPorts &
  DocWorkRowPorts & {
    moveId: string | null;
  };

export type MoveGroupDisplay = {
  key: string;
  count: number;
  label: string | null;
  overdue: boolean;
  open: boolean;
  activeRowId: string | null;
  onClickMove?: QueueMove | undefined;
  onClickDeskRow?: DeskRow | undefined;
};

export function quickActions(move: QueueMove, ports: QuickActionPorts) {
  const { readOnly, quickDisabled, dropMeeting, decisionSave, rowNeighbours, refreshDecisions, focusRow, inboxRow } =
    ports;
  if (readOnly || move.filter !== "tasks") return null;
  if (move.kind === "meeting")
    return (
      <button
        type="button"
        className="v2-btn v2-btn--secondary"
        disabled={quickDisabled}
        onClick={(event) => {
          event.stopPropagation();
          void dropMeeting(move.meeting.key);
        }}
      >
        Drop
      </button>
    );
  if (move.kind === "decision" && move.work.decision.kind === "nudge")
    return (
      <DecisionSave value={decisionSave}>
        <WatchActions
          decision={move.work.decision}
          quick
          refresh={async (keyboard) => {
            const neighbours = keyboard && rowNeighbours(move.id);
            await refreshDecisions();
            if (neighbours && document.activeElement === document.body) focusRow(neighbours);
          }}
        />
      </DecisionSave>
    );
  if (move.kind !== "item" || move.item.doc_note || tileOf(move.item) === "waiting" || isWaitingCard(move.item))
    return null;
  const { snoozeButton, dropButton } = taskButtons(move.item, inboxRow);
  return (
    <>
      {snoozeButton}
      {dropButton}
    </>
  );
}

export function moveRowId(move: QueueMove) {
  return move.kind === "item" ? move.item.item_id : move.id;
}

export function deskRowDomId(row: DeskRow | undefined) {
  if (!row) return null;
  return row.kind === "move" ? moveRowId(row.move) : row.id;
}

export function renderVendorMove(move: QueueMove, open: boolean, { openingLocked, selectMove }: VendorMovePorts) {
  return (
    <div key={move.id} data-inbox-row={move.id} data-shortcut-card="">
      <button
        type="button"
        className="v2-row home-move-row vendor-row"
        data-shortcut-open=""
        aria-pressed={open}
        aria-disabled={openingLocked || undefined}
        onClick={(event) => selectMove(move, event.currentTarget, event.detail === 0)}
      >
        <span className="v2-row-title">{move.title}</span>
      </button>
    </div>
  );
}

export function renderMoveMeta(
  move: QueueMove,
  tone: string | undefined,
  recordLabel: string | null,
  groupCount: number | undefined,
  due: string | null,
) {
  const failedTask = move.kind === "item" && move.filter === "tasks" && move.item.source_state === "failed";
  return (
    <span className="v2-row-meta">
      <span className="v2-tag home-move-tag" data-tone={tone}>
        {move.category}
      </span>
      {failedTask && <span>Didn't go through</span>}
      {recordLabel && <span className="home-move-record">{recordLabel}</span>}
      {groupCount && <span className="home-group-count">{groupCount} waiting</span>}
      {docWork(move) && (
        <span className="home-move-doc">
          <DocSpark />
          <span className="sr-only">Doc prepared</span>
        </span>
      )}
      {due && <span className={move.group === "Overdue" ? "home-move-due urgent" : "home-move-due"}>{due}</span>}
    </span>
  );
}

export function activateMoveRow(
  move: QueueMove,
  groupDisplay: MoveGroupDisplay | undefined,
  opener: HTMLElement,
  keyboard: boolean,
  { selectDeskRow, selectMove }: ActivateMoveRowPorts,
) {
  if (groupDisplay?.onClickDeskRow) {
    selectDeskRow(groupDisplay.onClickDeskRow, opener, keyboard);
    return;
  }
  selectMove(groupDisplay?.onClickMove ?? move, opener, keyboard);
}

export function renderMove(move: QueueMove, ports: MoveRowPorts, rankReason?: string, groupDisplay?: MoveGroupDisplay) {
  const { paneShown, outreachPicked, chosenId, moveId, openingLocked, quickDisabled } = ports;
  const group = groupDisplay && groupDisplay.count > 1 ? groupDisplay : undefined;
  const open = group ? group.open : paneShown && !outreachPicked && chosenId === move.id;
  if (move.kind === "vendor" || move.kind === "vendor_notice") return renderVendorMove(move, open, ports);
  const due = move.group === "Today" ? move.due?.replace(/^Today(?: · )?/, "") || null : move.due;
  const fee = moveDealFee(move);
  const summary = moveSummary(move);
  const quick = group ? null : quickActions(move, ports);
  const tone = group?.overdue ? "danger" : moveTone(move);
  const recordLabel = group?.label ?? move.record;
  const rowId = group?.activeRowId ?? moveRowId(move);
  const pressed = open || (move.kind === "weekly_review" && move.id === moveId);
  return (
    <div
      key={group ? group.key : move.id}
      data-inbox-row={rowId}
      data-move-group={group?.key}
      data-group-count={group?.count}
      data-shortcut-card=""
    >
      <button
        className="v2-row home-move-row"
        type="button"
        data-shortcut-open=""
        aria-pressed={pressed}
        aria-disabled={openingLocked || undefined}
        onClick={(event) => activateMoveRow(move, group, event.currentTarget, event.detail === 0, ports)}
      >
        {renderMoveMeta(move, tone, recordLabel, group?.count, due)}
        <span className="v2-row-title">{renderMoveTitle(move.title)}</span>
        {summary && <span className="home-move-summary">{summary}</span>}
        {rankReason && <span className="home-rank-reason">{rankReason}</span>}
        {fee && <span className="home-move-fee">{wholeDollars.format(fee.estimatedFee)}</span>}
        <DisclosureChevron className="home-move-chevron" />
      </button>
      {quick && (
        <fieldset className="home-quick-actions" aria-label={move.title} disabled={quickDisabled}>
          {quick}
        </fieldset>
      )}
    </div>
  );
}

export function renderMoveGroup(group: MoveGroup, ports: MoveRowPorts) {
  if (group.moves.length === 1) return renderMove(group.primary, ports);
  const { paneShown, outreachPicked, chosenId } = ports;
  const activeMember = group.moves.find((move) => move.id === chosenId);
  return renderMove(group.primary, ports, undefined, {
    key: group.key,
    count: group.moves.length,
    label: group.label,
    overdue: group.moves.some((move) => moveTone(move) === "danger"),
    open: paneShown && !outreachPicked && Boolean(activeMember),
    activeRowId: activeMember ? moveRowId(activeMember) : null,
    onClickMove: activeMember ?? group.primary,
  });
}

export function renderDocWorkRow(
  row: Extract<DeskRow, { kind: "doc_work" }>,
  group: DeskRowGroup<DeskRow> | undefined,
  activeRow: DeskRow | undefined,
  { paneShown, outreachPicked, chosenId, openingLocked, selectDeskRow }: DocWorkRowPorts,
) {
  const { work, rank } = row;
  const open = paneShown && !outreachPicked && (group ? Boolean(activeRow) : chosenId === row.id);
  const tag =
    work?.kind === "weekly_update" && work.weekly_update
      ? weeklyAudienceLabel(work.weekly_update.audience, work.weekly_update.role)
      : "Doc work";
  return (
    <div
      key={group ? group.key : row.id}
      data-inbox-row={activeRow?.id ?? row.id}
      data-move-group={group?.key}
      data-group-count={group?.rows.length}
      data-shortcut-card=""
    >
      <button
        type="button"
        className="v2-row home-move-row"
        data-shortcut-open=""
        aria-pressed={open}
        aria-disabled={openingLocked || undefined}
        onClick={(event) => selectDeskRow(activeRow ?? row, event.currentTarget, event.detail === 0)}
      >
        <span className="v2-row-meta">
          <span className="v2-tag home-move-tag">{tag}</span>
          {group?.label && <span className="home-move-record">{group.label}</span>}
          {group && <span className="home-group-count">{group.rows.length} waiting</span>}
          <DocSpark />
        </span>
        <span className="v2-row-title">{work?.title ?? rank.record.label}</span>
        <span className="home-rank-reason">{rank.rank_reason}</span>
        <DisclosureChevron className="home-move-chevron" />
      </button>
    </div>
  );
}

export function renderRankedRow(row: DeskRow, ports: MoveRowPorts, group?: DeskRowGroup<DeskRow>) {
  const { paneShown, outreachPicked, chosenId } = ports;
  const multiGroup = group && group.rows.length > 1 ? group : undefined;
  const activeRow = multiGroup?.rows.find((entry) => entry.id === chosenId);
  if (row.kind !== "move") return renderDocWorkRow(row, multiGroup, activeRow, ports);
  if (!multiGroup) return renderMove(row.move, ports, row.rank?.rank_reason);
  return renderMove(row.move, ports, row.rank?.rank_reason, {
    key: multiGroup.key,
    count: multiGroup.rows.length,
    label: multiGroup.label,
    overdue: multiGroup.rows.some((entry) => entry.kind === "move" && moveTone(entry.move) === "danger"),
    open: paneShown && !outreachPicked && Boolean(activeRow),
    activeRowId: deskRowDomId(activeRow),
    onClickDeskRow: activeRow ?? row,
  });
}
