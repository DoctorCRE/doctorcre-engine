import type { QueryClient } from "@tanstack/react-query";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { cardObjectives, removeCardDecisions, resolvedReview } from "./card-triage.ts";
import { dashboardWeek } from "./dashboard-read.ts";
import { draftReference } from "./engine-review.ts";
import {
  isWaitingCard,
  queryKey,
  snapshotNotes,
  snapshotPreps,
  snapshotQuiet,
  snapshotWarmReplies,
} from "./home-inbox-helpers.ts";
import type { InboxClient, InboxItem, InboxSnapshot, ReviewRequest, Snapshot } from "./inbox.tsx";
import {
  decisionQueue,
  leadMove,
  type MoveFilter,
  moveGroupIdentity,
  moveMatches,
  nextMemberInGroup,
  type QueueMove,
  queueMoves,
  subtractHomeNotes,
} from "./move-queue.ts";
import { cardKey, dashboardCards, tileOf } from "./sections.tsx";
import { tuesday } from "./vendor-focus.tsx";

type ReviewReconcilePorts = {
  cache: Pick<QueryClient, "cancelQueries" | "getQueryData" | "setQueryData">;
  query: {
    data: InboxSnapshot | undefined;
    dataUpdatedAt: number;
    refetch(): Promise<{ data: InboxSnapshot | undefined; isError: boolean }>;
  };
  linkedReview: Pick<InboxClient["linkedReview"], "read">;
  home: boolean;
  redesigned: boolean;
  phone: boolean;
  filter: MoveFilter | "leads";
  partner: string;
  meetingDay: string;
  dates: Parameters<typeof queueMoves>[1];
  meetingOutcomes: Parameters<typeof queueMoves>[2];
  visit: { read: Parameters<typeof tuesday.project>[1]; depth: number } | undefined;
  queue: readonly InboxItem[];
  chosenMove: QueueMove | undefined;
  openedDraftId: string | null;
  lastGroup: Readonly<{ current: { key: string; ids: readonly string[] } | null }>;
  focusSurvivingReview: RefObject<string | null>;
  sheetOpener: RefObject<HTMLElement | null>;
  setMoveId(id: string | null): void;
  setReviewing: Dispatch<SetStateAction<InboxItem | null>>;
  setOpenedDraftId(id: string | null): void;
  setSheetOpen(open: boolean): void;
  focusRow(target: string[] | "list"): void;
  showNotice(message: string, alert: boolean): void;
};

export function nextMove(live: QueueMove[], visit: boolean, meetingDay: string) {
  return visit ? live[0] : leadMove(live, meetingDay)?.move;
}

export function createHomeReviewReconcile({
  cache,
  query,
  linkedReview,
  home,
  redesigned,
  phone,
  filter,
  partner,
  meetingDay,
  dates,
  meetingOutcomes,
  visit,
  queue,
  chosenMove,
  openedDraftId,
  lastGroup,
  focusSurvivingReview,
  sheetOpener,
  setMoveId,
  setReviewing,
  setOpenedDraftId,
  setSheetOpen,
  focusRow,
  showNotice,
}: ReviewReconcilePorts) {
  async function updateAfterSave(snapshot?: InboxSnapshot | null, updates: readonly InboxItem[] = []) {
    if (snapshot && "grouped" in snapshot) return;
    if (query.data && "grouped" in query.data) {
      // A newer read replaces one that started before this save landed.
      await query.refetch();
      return;
    }
    if (!snapshot && !updates.length) return;
    cache.setQueryData<Snapshot>(
      queryKey,
      (current) =>
        snapshot ??
        (current && {
          ...current,
          items: current.items.map((item) => updates.find((next) => next.item_id === item.item_id) ?? item),
        }),
      { updatedAt: query.dataUpdatedAt },
    );
  }
  // A review with decisions left can stay open. A finished move gives way to the next lead.
  function moveOn(saved: InboxItem) {
    if (!home) {
      setReviewing(null);
      return null;
    }
    const snapshot = cache.getQueryData<InboxSnapshot>(queryKey);
    const rows = dashboardCards(snapshot?.items ?? [], meetingDay);
    if (redesigned) return advanceMove(saved, snapshot, rows);
    const live = rows[tileOf(saved)];
    const kept = live.find((item) => cardKey(item) === cardKey(saved));
    const at = queue.findIndex((item) => cardKey(item) === cardKey(saved));
    const following = [...queue.slice(at + 1), ...queue.slice(0, Math.max(at, 0)).reverse()];
    const next =
      kept ??
      following.map((row) => live.find((item) => cardKey(item) === cardKey(row))).find(Boolean) ??
      live[0] ??
      null;
    setReviewing(next);
    return kept ?? null;
  }
  function advanceMove(
    saved: InboxItem,
    snapshot: InboxSnapshot | undefined,
    rows: ReturnType<typeof dashboardCards>,
    retire = false,
  ) {
    const work = decisionQueue(rows, snapshot && "grouped" in snapshot ? snapshot.deal_decisions : undefined);
    const live = movesFrom(snapshot, work, work.tiles);
    const members = new Set(cardObjectives(saved).map(({ id }) => id));
    const survivors = retire
      ? []
      : live.filter(
          (move) =>
            move.kind === "item" &&
            tileOf(move.item) === tileOf(saved) &&
            (cardKey(move.item) === cardKey(saved) || cardObjectives(move.item).some(({ id }) => members.has(id))) &&
            !isWaitingCard(move.item),
        );
    const kept = survivors.find((move) => move.id === chosenMove?.id) ?? survivors[0];
    const sibling = !kept ? nextSiblingMove(chosenMove, live) : undefined;
    selectAfterSave(kept ?? sibling ?? nextMove(live, !!visit, meetingDay), kept);
    return kept?.kind === "item" ? kept.item : null;
  }
  function nextSiblingMove(resolved: QueueMove | undefined, live: readonly QueueMove[]) {
    if (!resolved) return undefined;
    const key = moveGroupIdentity(resolved)?.key;
    if (!key) return undefined;
    const sameGroup = live.filter(
      (move) =>
        move.id !== resolved.id &&
        moveGroupIdentity(move)?.key === key &&
        (move.kind !== "item" || (tileOf(move.item) !== "waiting" && !isWaitingCard(move.item))),
    );
    if (!sameGroup.length) return undefined;
    const previousIds = lastGroup.current?.key === key ? lastGroup.current.ids : [];
    return nextMemberInGroup(previousIds, resolved.id, sameGroup);
  }
  function movesFrom(
    snapshot: InboxSnapshot | undefined,
    work: ReturnType<typeof decisionQueue>,
    rows: ReturnType<typeof decisionQueue>["tiles"],
  ) {
    const cleared = snapshotNotes(snapshot)?.cleared;
    const all = queueMoves(
      subtractHomeNotes(rows, cleared),
      dates,
      meetingOutcomes,
      snapshotQuiet(snapshot),
      meetingDay,
      partner,
      snapshotPreps(snapshot),
      snapshotWarmReplies(snapshot),
      work.decisions,
      snapshot && dashboardWeek(meetingDay),
      cleared,
    );
    return visit
      ? tuesday.project(all, visit.read, visit.depth).rows
      : all.filter((move) => filter !== "leads" && moveMatches(move, filter));
  }
  function selectAfterSave(next: QueueMove | undefined, kept?: QueueMove) {
    focusSurvivingReview.current = kept?.id ?? null;
    setMoveId(next?.id ?? null);
    setReviewing(next?.kind === "item" ? next.item : null);
    if (!next) {
      sheetOpener.current = null;
      setSheetOpen(false);
      focusRow("list");
    } else if (!phone && !kept) {
      focusRow([next.kind === "item" ? next.item.item_id : next.id]);
    }
  }
  async function retireReviewMembers(item: InboxItem, draftId: string | null, proposals: ReadonlySet<string>) {
    await cache.cancelQueries({ queryKey });
    return cache.setQueryData<InboxSnapshot>(
      queryKey,
      (current) =>
        current && {
          ...current,
          items: current.items.flatMap((row) =>
            cardKey(row) === cardKey(item) && row.base_version === item.base_version
              ? (removeCardDecisions(row, draftId, proposals) ?? [])
              : row,
          ),
        },
    );
  }
  function advanceAfterReview(item: InboxItem, snapshot: InboxSnapshot | undefined, finished: boolean) {
    return advanceMove(item, snapshot, dashboardCards(snapshot?.items ?? [], meetingDay), finished);
  }
  function keepCurrentReview(item: InboxItem, snapshot: InboxSnapshot, request: ReviewRequest) {
    const { tiles } = decisionQueue(
      dashboardCards(snapshot.items, meetingDay),
      "grouped" in snapshot ? snapshot.deal_decisions : undefined,
    );
    const current = tiles[tileOf(item)].find((row) => cardKey(row) === cardKey(item));
    if (current)
      setReviewing((open) => (open === current && request.verb !== "edit-email-draft" ? { ...current } : current));
    return current ?? null;
  }
  async function refreshSavedReview() {
    const fresh = await query.refetch();
    if (!fresh.isError && fresh.data && (!("grouped" in fresh.data) || !fresh.data.incomplete?.length))
      return fresh.data;
    showNotice("Saved. Refresh unavailable.", true);
    return fresh.isError ? undefined : fresh.data;
  }
  async function refreshDraft(id: string) {
    const { data } = await query.refetch();
    const listed = data?.items.find((row) => draftReference(row)?.id === id);
    if (listed) return { item: listed, heldId: null };
    const review = await linkedReview.read(`reply_draft:${id}`);
    if (review.state !== "active") throw Error("Draft unavailable");
    return { item: review.item, heldId: id };
  }
  async function reconcileReview(item: InboxItem, request: ReviewRequest): Promise<InboxItem | null> {
    if (request.verb === "edit-email-draft" && openedDraftId) {
      const refreshed = await refreshDraft(openedDraftId);
      setReviewing(refreshed.item);
      return refreshed.item;
    }
    setOpenedDraftId(null);
    const resolved = resolvedReview(item, request);
    if (!resolved) {
      const fresh = await refreshSavedReview();
      return fresh ? keepCurrentReview(item, fresh, request) : null;
    }
    const { draftId, proposals, sending, scheduled } = resolved;
    const remainder = removeCardDecisions(item, draftId, proposals);
    if (scheduled && !remainder) {
      const fresh = await refreshSavedReview();
      const waiting = fresh?.items.find((row) => draftReference(row)?.id === draftId);
      if (waiting) {
        setMoveId(cardKey(waiting));
        setReviewing(waiting);
        return waiting;
      }
      const snapshot = await retireReviewMembers(item, draftId, proposals);
      return advanceAfterReview(item, snapshot, true);
    }
    const snapshot = await retireReviewMembers(item, draftId, proposals);
    const exactFiling = request.verb === "decide-engine-home-proposal" && typeof request.args.activity_id === "string";
    if (!remainder && !sending && !exactFiling) {
      advanceAfterReview(item, snapshot, true);
      await refreshSavedReview();
      return null;
    }
    const fresh = await refreshSavedReview();
    return advanceAfterReview(remainder ?? item, fresh ?? snapshot, !remainder && !exactFiling);
  }

  return {
    updateAfterSave,
    moveOn,
    advanceMove,
    nextSiblingMove,
    movesFrom,
    selectAfterSave,
    retireReviewMembers,
    advanceAfterReview,
    refreshSavedReview,
    refreshDraft,
    reconcileReview,
  };
}
