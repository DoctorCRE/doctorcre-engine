import { failedForGood } from "./engine-review.ts";
import type { InboxItem } from "./inbox.tsx";

type Target = Pick<InboxItem, "item_id" | "base_version">;
export type MarkSelection =
  | { action: "snooze"; until: string }
  | { action: "unsnooze" | "done" | "undo_done"; until?: never };
export type MarkUndo = Target & { completion?: true } & (
    | { disposition: "snoozed"; snoozed_until: string }
    | { disposition: "settled" | null; snoozed_until: null }
  );
export const markTarget = (item_id: string) =>
  /^(next_action|capture_post_call_action|notification|suggestion|reply_draft|tour_feedback|knowledge_revision|town_confirmation):/.test(
    item_id,
  );
export const markDropTarget = (item: InboxItem) =>
  /^(capture_post_call_action|notification|knowledge_revision|town_confirmation):/.test(item.item_id) ||
  (item.item_id.startsWith("reply_draft:") && failedForGood(item));
export function restoreMark(previous: MarkUndo): MarkSelection {
  if (previous.completion) return { action: "undo_done" };
  if (previous.disposition === "snoozed" && Date.parse(previous.snoozed_until) > Date.now())
    return { action: "snooze", until: previous.snoozed_until };
  return { action: "unsnooze" };
}

export function markArgs(target: Target, selection: MarkSelection, key: string, index: number) {
  return {
    item_id: target.item_id,
    base_version: target.base_version,
    idempotency_key: cardKey(key, index),
    ...selection,
  };
}
export function cardKey(key: string, index: number): string {
  // A retry fans out the same batch key to the same distinct per-card keys.
  return key.slice(0, -4) + (Number.parseInt(key.slice(-4), 16) ^ index).toString(16).padStart(4, "0");
}
