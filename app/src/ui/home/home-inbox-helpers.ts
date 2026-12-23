import type { QueryClient } from "@tanstack/react-query";
import type { KeyboardEvent } from "react";
import type { HomeQuietFollowUp, HomeWarmReply, MeetingPrepBrief } from "../../../../shared/home.ts";
import { type HomeDocNoteTarget, isVendorFocusTarget } from "../../../../shared/home-doc-note.ts";
import { blocksShortcut } from "../keyboard-input.ts";
import { nextLiveTick } from "../live-channel.ts";
import { type MarkUndo, markTarget } from "./engine-marks.ts";
import { draftRequiresReview } from "./engine-review.ts";
import type { Action, Command, Cover, InboxItem, InboxSnapshot, ItemResult, TaskReceipt } from "./inbox.tsx";
import { paneHeader, type QueueMove } from "./move-queue.ts";
import { homeToursQueryKey } from "./today-meetings.tsx";

export function noteAuthority(target: HomeDocNoteTarget | null | undefined, move: QueueMove | null) {
  if (target && isVendorFocusTarget(target)) return;
  if (target?.kind === "step") return "Doc can update this step. Sending still needs approval.";
  if (!move || !target || target.kind === "watch" || (target.kind === "quiet" && target.subject_type !== "lead"))
    return;
  const affected =
    move.kind === "decision" ? (move.work.decision.deal_name ?? move.record) : (paneHeader(move) ?? move.contact?.name);
  if (affected) return `Doc can save an explicit note to ${affected}. Sending still needs approval.`;
}

export type Undo = { items: readonly InboxItem[] } & (
  | { mark: MarkUndo }
  | { action: Action | "reopen"; until?: string; receipt?: TaskReceipt }
);
export const queryKey = ["home-inbox"] as const;
export const liveTileKeys = [
  [queryKey[0]],
  ["home-meetings"],
  ["home-tours", homeToursQueryKey],
  ["home-deals"],
  ["home-coming-up"],
  ["home-partner-activity"],
] as const;
export const HOME_QUIET_MS = 2_000;
type LiveFilters = { queryKey: readonly unknown[]; exact: true; type: "active" };

// A notice is published after its commit, so a read that started after the notice was heard already shows it.
export function liveReads(cache: QueryClient) {
  const queries = cache.getQueryCache();
  // A read already in flight, such as a tile's first, started before any notice this view hears.
  const started = new Map(
    queries
      .getAll()
      .filter(({ state }) => state.fetchStatus === "fetching")
      .map(({ queryHash }) => [queryHash, nextLiveTick()]),
  );
  const shown = new Map<string, number>();
  const stop = queries.subscribe((event) => {
    if (event.type !== "updated") return;
    const { queryHash } = event.query;
    if (event.action.type === "fetch") started.set(queryHash, nextLiveTick());
    else if (event.action.type === "success" && !event.action.manual) shown.set(queryHash, started.get(queryHash) ?? 0);
  });
  const shownAt = (hash: string) => shown.get(hash) ?? 0;
  const shows = (hash: string, heardAt: number) => shownAt(hash) > heardAt;
  return {
    stop,
    shows(filters: LiveFilters, heardAt: number) {
      const query = queries.find(filters);
      return !!query && shows(query.queryHash, heardAt);
    },
    // Query runs one read per query; a notice heard during that read earns one more.
    async refresh(filters: LiveFilters, heardAt: number) {
      const hash = queries.find(filters)?.queryHash;
      if (!hash) return;
      // eslint-disable-next-line no-restricted-syntax -- Stops once a pass finds no newer successful read, so only a new notice earns another.
      for (let last = shownAt(hash); !shows(hash, heardAt); last = shownAt(hash)) {
        await cache.invalidateQueries(filters, { cancelRefetch: false });
        // The read failed, was cancelled by a save, or nothing shows this query any more.
        if (shownAt(hash) === last) return;
      }
    },
  };
}
export const EMPTY_ITEMS: readonly InboxItem[] = [];
const EMPTY_QUIET: readonly HomeQuietFollowUp[] = [];
export const snapshotQuiet = (snapshot: InboxSnapshot | undefined) =>
  snapshot && "quiet_follow_ups" in snapshot ? snapshot.quiet_follow_ups : EMPTY_QUIET;
export const snapshotNotes = (snapshot: InboxSnapshot | undefined) =>
  snapshot && "grouped" in snapshot ? snapshot.doc_notes : undefined;
const EMPTY_WARM_REPLIES: readonly HomeWarmReply[] = [];
export const snapshotWarmReplies = (snapshot: InboxSnapshot | undefined) =>
  snapshot && "warm_replies" in snapshot ? snapshot.warm_replies : EMPTY_WARM_REPLIES;
const EMPTY_PREPS: readonly MeetingPrepBrief[] = [];
export const snapshotPreps = (snapshot: InboxSnapshot | undefined) =>
  snapshot && "meeting_preps" in snapshot ? snapshot.meeting_preps : EMPTY_PREPS;
export const UNDO_MS = 5_000;
export const callDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
});
export const isWaitingCard = (item: InboxItem) =>
  item.section === "held" || item.section === "snoozed" || (item.section === "working" && !draftRequiresReview(item));

export function quickOpener(button: HTMLButtonElement) {
  return button.closest(".home-quick-actions")?.parentElement?.querySelector<HTMLButtonElement>(".home-move-row");
}

// A click that did not come from focusing the button itself, such as the E/S
// shortcut, returns focus to what the partner had focused in the row.
export function focusedInRow(button: HTMLElement): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== button && button.closest("[data-inbox-row]")?.contains(active)
    ? active
    : null;
}

export const SAVED: Record<Exclude<Command["action"], "cover" | "snooze">, string> = {
  complete: "Marked done",
  done: "Marked done",
  reopen: "Reopened",
  undo_done: "Reopened",
  unsnooze: "Back in your inbox",
  drop: "Dropped",
};
// A card covering one meeting's follow-ups for several people names up to three and counts the rest, unnamed ones too.
export function coveredNames(covers: readonly Cover[]) {
  const names = [...new Set(covers.flatMap((entry) => (entry.record_name ? [entry.record_name] : [])))];
  const unnamed = covers.filter((entry) => !entry.record_name).length;
  if (!names.length || (names.length === 1 && !unnamed)) return null;
  if (!unnamed && names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const shown = names.slice(0, 2);
  return `${shown.join(", ")} and ${names.length + unnamed - shown.length} more`;
}
export function coveredSummary(covers: readonly Cover[]) {
  const names = [...new Set(covers.flatMap((entry) => (entry.record_name ? [entry.record_name] : [])))];
  const unnamed = covers.filter((entry) => !entry.record_name).length;
  const list =
    names.length > 1 || (names.length === 1 && unnamed > 0)
      ? `${names.join(", ")}${unnamed ? ` and ${unnamed} more` : ""}`
      : null;
  return list ? `Covers ${covers.length} reminders · ${list}` : `Covers ${covers.length} reminders`;
}
// Names the people whose reminders did not save when the card lists people, else counts them.
export function coverFailure(covers: readonly Cover[], results: readonly ItemResult[]) {
  const failed = covers.filter((_, index) => !results[index]?.ok);
  const saved = covers.length - failed.length;
  const names = coveredNames(covers) ? failed.flatMap((entry) => (entry.record_name ? [entry.record_name] : [])) : [];
  const rest =
    names.length === failed.length
      ? `Not saved: ${names.join(", ")}.`
      : `${failed.length} ${failed.length === 1 ? "wasn't" : "weren't"} saved.`;
  return saved ? `Saved ${saved} of ${covers.length}. ${rest}` : `None of the ${covers.length} reminders were saved.`;
}
const snoozedLabel = (until: string) => `Snoozed until ${callDate.format(new Date(until))}`;
export function savedLabel(request: Command) {
  if (request.action === "cover")
    return request.change === "snooze" ? snoozedLabel(request.until) : SAVED[request.change];
  return request.action === "snooze" ? snoozedLabel(request.args.until) : SAVED[request.action];
}
export const savedMessage = (label: string, items: readonly InboxItem[]) =>
  `${label}: ${items.length === 1 ? items[0]?.title : `${items.length} cards`}.`;
// An Undo stays offered only while the card is still the version this save produced.
export function undoable(entry: Undo, items: readonly InboxItem[]) {
  if (!("mark" in entry)) return true;
  const card = items.find((item) => item.item_id === entry.mark.item_id);
  return card
    ? card.base_version === entry.mark.base_version &&
        card.source_state !== "working" &&
        (card.source_state === "done") === Boolean(entry.mark.completion)
    : Boolean(entry.mark.completion);
}

export const cardTitle = ":is(h3 a, h3[tabindex], .home-move-row)";
export const rowControls = ":scope > button.home-done, :scope > .inbox-actions > button";
export const visibleRow = (node: HTMLElement) =>
  !node.closest("details:not([open]), [inert]") && node.getClientRects().length > 0;

export const isEngineStep = (item: InboxItem) => item.source_type === "next_action";
export const isDoneStep = (item: InboxItem) =>
  item.section === "done" && item.source_state === "done" && item.action_id !== null;
export const canSnooze = (item: InboxItem) => !item.doc_note && item.section === "inbox" && markTarget(item.item_id);
export function homeCardCue(item: InboxItem) {
  if (item.source_state === "failed") return "Didn't go through";
  if (item.source_state === "needs_attention" && item.kind_label === "Reply draft") return "Draft ready";
  return null;
}

export function inboxRefusal(code: unknown): string {
  switch (code) {
    case "version_conflict":
      return "This card changed on the server. Dismiss and refresh before another action.";
    case "invalid_completion":
      return "This completion can no longer be undone. Refresh to review the task.";
    case "action_not_found":
      return "This task is no longer available. Refresh to review current work.";
    case "action_not_open":
      return "This task is no longer open. Refresh to review its current state.";
    case "partner_required":
    case "human_only_verb_requires_verified_partner":
    case "unattended_runner_authority_not_admitted":
      return "Sign in as a verified partner before changing this task.";
    case "invalid_action_id":
    case "invalid_base_version":
      return "This task could not be identified safely. Refresh before another action.";
    case "key_reuse":
      return "This request does not match its original attempt. Dismiss and refresh before another action.";
    default:
      return "The server did not confirm this change. Retry the same request or dismiss and refresh.";
  }
}
export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "Result uncertain. Retry the same request.";

export function markHomeReady(host: HTMLElement) {
  if (host.dataset.homeReady) return;
  host.dataset.homeReady = "true";
  host.dispatchEvent(new Event("doctorcre:home-ready"));
}
// The Worker stamps each page with its release; a Home saved by another release may hold other shapes.
export function pageRelease() {
  const page = performance.getEntriesByType("navigation")[0];
  return page instanceof PerformanceNavigationTiming
    ? (page.serverTiming.find(({ name }) => name === "version")?.description ?? "")
    : "";
}

export function moveShortcut(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || blocksShortcut(event.nativeEvent)) return false;
  const key = event.key.toLowerCase();
  const host = event.currentTarget;
  if (key === "f") {
    const filter = host.querySelector<HTMLElement>("[data-shortcut-filter]");
    if (!filter) return false;
    filter.focus();
    event.preventDefault();
    return true;
  }
  if (
    !(event.target instanceof Element) ||
    !event.target.closest('.home-move-row[aria-pressed="true"], .home-focus-host')
  )
    return false;
  const action = key === "e" ? "[data-pane-primary]" : key === "s" ? "[data-home-snooze]" : null;
  if (!action) return false;
  const button = host.querySelector<HTMLButtonElement>(`.home-focus-host ${action}`);
  if (!button || !visibleRow(button) || button.disabled) return false;
  event.preventDefault();
  button.click();
  return true;
}
