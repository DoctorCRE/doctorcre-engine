import type { QueryClient } from "@tanstack/react-query";
import type { RefObject } from "react";
import { reportAppFailure } from "../failure-report.ts";
import { icon } from "../primitives/icons.ts";
import { removeCardDecisions, retireCardDrop } from "./card-triage.ts";
import type { OlderSuggestion } from "./doc-work-client.ts";
import type { DraftEdits } from "./draft-edits.ts";
import { openStepRefusal } from "./engine-review.ts";
import {
  coverFailure,
  errorMessage,
  inboxRefusal,
  queryKey,
  SAVED,
  savedLabel,
  savedMessage,
  type Undo,
  visibleRow,
} from "./home-inbox-helpers.ts";
import type { Save } from "./home-move-focus-views.tsx";
import {
  type Action,
  type Command,
  command,
  type InboxClient,
  type InboxItem,
  type InboxSnapshot,
  type ItemResult,
  type TaskReceipt,
  taskCommand,
} from "./inbox.tsx";
import { cardKey, dashboardCards } from "./sections.tsx";

export type Pending = { request: Command; before: readonly InboxItem[]; undoing?: true };
export type DropTarget = Extract<Command, { action: "drop" }>["target"];

type CachePorts = Pick<QueryClient, "cancelQueries" | "getQueryData" | "setQueryData">;
type RefetchInbox = (options?: { throwOnError?: boolean }) => Promise<{ data?: InboxSnapshot | undefined }>;
type RefetchRanking = (options?: {
  throwOnError?: boolean;
}) => Promise<{ data?: { older_suggestions: readonly OlderSuggestion[] } | null | undefined }>;

export type ConfirmDropPorts = {
  cache: CachePorts;
  mounted: RefObject<boolean>;
  drafts: DraftEdits;
  chosenItem: InboxItem | null;
  advanceAfterReview(item: InboxItem, snapshot: InboxSnapshot | undefined, finished: boolean): unknown;
  setPending(value: Pending | null): void;
  setUndo(value: Undo[] | ((entries: Undo[]) => Undo[])): void;
  setFailures(value: ItemResult[]): void;
  confirmSave(text: string, entry?: Undo): void;
  refreshSavedReview(): Promise<unknown>;
};

export type RunCommandPorts = ConfirmDropPorts & {
  root: RefObject<HTMLElement | null>;
  inFlight: RefObject<ReadonlyMap<Save, number>>;
  redesigned: boolean;
  home: boolean;
  client: Pick<InboxClient, "run">;
  reviewing: InboxItem | null;
  undo: readonly Undo[];
  undoNotice: RefObject<string>;
  meetingDay: string;
  beginSave(save: Save): Promise<void>;
  endSave(save: Save): void;
  showNotice(text: string, alert?: boolean): void;
  refetchQuery: RefetchInbox;
  updateAfterSave(snapshot?: InboxSnapshot | null, updates?: readonly InboxItem[]): Promise<void>;
  moveOn(saved: InboxItem): unknown;
  advanceMove(
    saved: InboxItem,
    snapshot: InboxSnapshot | undefined,
    rows: ReturnType<typeof dashboardCards>,
    retire?: boolean,
  ): unknown;
  setReviewRevision(update: (revision: number) => number): void;
  focusRow(preferred?: string[] | "list"): void;
};

export type ActCommandPorts = RunCommandPorts & {
  pending: Pending | null;
};

export type ClearOlderSuggestionsPorts = {
  older: readonly OlderSuggestion[] | undefined;
  readOnly: boolean;
  online: boolean;
  inFlight: RefObject<ReadonlyMap<Save, number>>;
  client: Pick<InboxClient, "dismissSuggestion">;
  beginSave(save: Save): Promise<void>;
  endSave(save: Save): void;
  refetchQuery: RefetchInbox;
  refetchRanking: RefetchRanking;
  showNotice(text: string, alert?: boolean): void;
};

export type HomeCommandRunnerPorts = ActCommandPorts & ClearOlderSuggestionsPorts;

const REFUSAL_CODES = new Set([
  "version_conflict",
  "invalid_completion",
  "action_not_open",
  "action_not_found",
  "home_item_not_found",
  "invalid_snooze_time",
  "home_routing_changed",
  "step_ended",
  "step_open",
  "open_step_exists",
  "invalid_field_value",
  "already_decided",
  "draft_changed",
  "not_found",
]);

function errorPayloadCode(error: unknown) {
  return error &&
    typeof error === "object" &&
    "payload" in error &&
    error.payload &&
    typeof error.payload === "object" &&
    "error" in error.payload
    ? error.payload.error
    : null;
}

function commandReadback(operation: Pending, retireDrop: boolean, { cache, refetchQuery }: RunCommandPorts) {
  const known = cache.getQueryData<InboxSnapshot>(queryKey);
  if (retireDrop && known) return async () => known;
  if (!operation.before.some((item) => item.knowledgeReviewUrl)) return undefined;
  return async () => {
    const { data } = await refetchQuery({ throwOnError: true });
    if (!data) throw Error("Inbox unavailable. Refresh to check your change.");
    return data;
  };
}

function buildUndoEntries(operation: Pending, results: readonly ItemResult[], home: boolean): Undo[] {
  if (operation.undoing) return [];
  return results.flatMap<Undo>((result) => {
    if (!result.ok) return [];
    const { item, undo } = result;
    const previous = operation.before.find((before) => before.item_id === result.item_id);
    if (undo && previous) return [{ mark: undo, items: [{ ...(item ?? previous), base_version: undo.base_version }] }];
    if (!item || operation.request.action === "drop") return [];
    if (operation.request.action === "complete")
      return result.receipt && (home || !item.undo_completion)
        ? [{ action: "reopen", items: [item], receipt: result.receipt }]
        : [];
    return [];
  });
}

function formatOutcomeNotice(
  operation: Pending,
  saved: readonly InboxItem[],
  successes: number,
  changed: number,
  failed: number,
) {
  if (operation.request.action === "drop" && successes) return "Dropped.";
  const completion =
    operation.request.action === "complete" ? saved.map((item) => `Marked done: ${item.title}.`).join(" ") : "";
  const changedText = changed
    ? `${changed} changed again after confirmation. Showing the latest state. Undo is unavailable for those cards. `
    : "";
  const tail = failed
    ? `${failed} failed or uncertain. Kept for review.`
    : successes
      ? operation.undoing
        ? "Undone."
        : "You can undo this change."
      : "";
  return `${completion} ${successes + changed} confirmed. ${changedText}${tail}`;
}

function refusalMessage(code: string, action: Command["action"]) {
  if (code === "home_routing_changed") return "Home changed. Refreshing your inbox.";
  if (code === "open_step_exists") return openStepRefusal;
  if (code === "invalid_field_value" && action === "drop") return "This card can't be dropped. Nothing was saved.";
  if (code === "invalid_snooze_time") return "That snooze time has passed. Choose a new time.";
  return "This card changed. Refreshing your inbox. Your change was not saved.";
}

async function finishCoverCommand(
  request: Extract<Command, { action: "cover" }>,
  before: readonly InboxItem[],
  results: readonly ItemResult[],
  neighbours: string[],
  ports: RunCommandPorts,
) {
  const {
    mounted,
    redesigned,
    reviewing,
    refetchQuery,
    updateAfterSave,
    setFailures,
    setUndo,
    moveOn,
    confirmSave,
    setPending,
    showNotice,
    focusRow,
  } = ports;
  const saved = results.filter((result) => result.ok).length;
  const snapshot = results.find((result) => result.snapshot)?.snapshot;
  if (snapshot) await updateAfterSave(snapshot);
  else await refetchQuery();
  if (!mounted.current) return;
  setFailures([]);
  setUndo([]);
  if (saved === results.length) {
    if (reviewing && before.some((item) => item.item_id === reviewing.item_id)) moveOn(reviewing);
    // No Undo: it could restore only some of the covered steps.
    confirmSave(savedMessage(savedLabel(request), before));
    setPending(null);
  } else showNotice(coverFailure(request.covers, results), true);
  if (!redesigned || saved !== results.length) focusRow(neighbours);
}

function clearDropDrafts(operation: Pending, drafts: DraftEdits) {
  if (operation.request.action !== "drop") return;
  for (const item of operation.before) drafts.dropReason(item.item_id)?.write("");
  if (operation.request.target.kind === "draft") drafts.engine.write(operation.request.target.id, null);
}

function reportOrdinaryOutcome(
  operation: Pending,
  results: readonly ItemResult[],
  saved: readonly InboxItem[],
  changed: readonly InboxItem[],
  failed: readonly ItemResult[],
  successes: number,
  neighbours: string[],
  ports: RunCommandPorts,
) {
  const { home, undo, confirmSave, setUndo, setPending, focusRow, redesigned, showNotice, undoNotice } = ports;
  const fresh = buildUndoEntries(operation, results, home);
  const settled = successes > 0 && !failed.length && !changed.length;
  const otherUndo = operation.undoing && undo.some((entry) => entry.items !== operation.before);
  // One card's save is confirmed at the bottom; a multi-card save keeps an Undo per card here.
  if (settled && fresh.length <= 1 && !otherUndo) {
    confirmSave(
      operation.undoing ? "Undone." : savedMessage(savedLabel(operation.request), operation.before),
      fresh[0],
    );
    if (!operation.undoing) setUndo([]);
    setPending(null);
    if (operation.undoing) focusRow(operation.before.map((item) => item.item_id));
    else if (!redesigned) focusRow(neighbours);
    return;
  }
  if ((successes || changed.length) && !operation.undoing) {
    setUndo((entries) => [
      ...entries.filter(
        (entry) =>
          !results.some((result) => result.ok && result.item_id === entry.items[0]?.item_id) &&
          !changed.some((item) => item.item_id === entry.items[0]?.item_id),
      ),
      ...fresh,
    ]);
  }
  const outcome = formatOutcomeNotice(operation, saved, successes, changed.length, failed.length);
  showNotice(outcome, failed.length > 0);
  if (outcome.endsWith("You can undo this change.")) undoNotice.current = outcome;
  if (!failed.length) setPending(null);
  focusRow(operation.undoing ? operation.before.map((item) => item.item_id) : neighbours);
}

async function finishOrdinaryCommand(
  operation: Pending,
  results: readonly ItemResult[],
  neighbours: string[],
  ports: RunCommandPorts,
) {
  const { drafts, redesigned, root, updateAfterSave, mounted, reviewing, moveOn, setFailures } = ports;
  const successes = results.filter((result) => result.ok);
  if (successes.length) clearDropDrafts(operation, drafts);
  const saved = successes.flatMap((result) => (result.item ? [result.item] : []));
  const changed = results.flatMap((result) => (!result.ok && result.current_item ? [result.current_item] : []));
  const failed = results.filter((result) => !result.ok && !result.current_item);
  if (
    redesigned &&
    successes.length &&
    (operation.request.action === "done" || operation.request.action === "complete")
  )
    await finishMotion(operation.before[0]?.item_id, root.current);
  await updateAfterSave(results.find((result) => result.snapshot)?.snapshot, [...saved, ...changed]);
  if (!mounted.current) return;
  if (reviewing && successes.some((result) => result.item_id === reviewing.item_id)) moveOn(reviewing);
  setFailures(failed);
  reportOrdinaryOutcome(operation, results, saved, changed, failed, successes.length, neighbours, ports);
}

async function handleRunError(error: unknown, operation: Pending, neighbours: string[], ports: RunCommandPorts) {
  const {
    mounted,
    setPending,
    showNotice,
    refetchQuery,
    chosenItem,
    meetingDay,
    advanceMove,
    setReviewRevision,
    focusRow,
  } = ports;
  if (!mounted.current) return;
  const code = errorPayloadCode(error);
  if (operation.request.action === "drop" && operation.request.target.kind === "card" && code === "version_conflict") {
    setPending(null);
    showNotice("This card changed. Refreshing your inbox.", true);
    const fresh = await refetchQuery();
    const saved = operation.before[0];
    if (saved && fresh.data && chosenItem && cardKey(chosenItem) === cardKey(saved)) {
      const rows = dashboardCards(fresh.data.items, meetingDay);
      advanceMove(saved, fresh.data, rows);
      setReviewRevision((revision) => revision + 1);
    }
    return;
  }
  if (typeof code === "string" && REFUSAL_CODES.has(code)) {
    setPending(null);
    showNotice(refusalMessage(code, operation.request.action), true);
    void refetchQuery();
    focusRow(code === "invalid_field_value" ? [operation.before[0]?.item_id ?? ""] : neighbours);
  } else
    showNotice(
      operation.request.action === "drop" && operation.request.target.kind === "card"
        ? "Drop outcome unconfirmed."
        : `Result uncertain. ${typeof code === "string" ? inboxRefusal(code) : errorMessage(error)} Retry the same request.`,
      true,
    );
}

export async function finishMotion(itemId: string | undefined, root: HTMLElement | null) {
  const row = Array.from(root?.querySelectorAll<HTMLElement>("[data-inbox-row]") ?? []).find(
    (node) => node.dataset.inboxRow === itemId,
  );
  const primary = root?.querySelector<HTMLElement>(".home-focus-host [data-pane-primary]");
  if (
    !row?.querySelector('[aria-pressed="true"]') ||
    !primary ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    return;
  const check = icon("check");
  check.classList.add("home-done-check");
  primary.append(check);
  primary.dataset.done = "";
  try {
    await check
      .querySelector("path")
      ?.animate([{ strokeDashoffset: "24" }, { strokeDashoffset: "0", offset: 160 / 900 }, { strokeDashoffset: "0" }], {
        duration: 900,
        fill: "forwards",
      }).finished;
    if (Number(row.dataset.groupCount ?? 0) > 1) return;
    await row.animate(
      [
        { height: `${row.offsetHeight}px`, opacity: 1 },
        { height: "0px", opacity: 0 },
      ],
      { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" },
    ).finished;
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError"))
      reportAppFailure("Could not animate the confirmed Home completion.", error);
  }
}

export function rowNeighbours(id: string, root: HTMLElement | null) {
  const visible = Array.from(root?.querySelectorAll<HTMLElement>("[data-inbox-row]") || [])
    .filter(visibleRow)
    .map((node) => node.dataset.inboxRow || "");
  const index = visible.indexOf(id);
  return [...visible.slice(index + 1), ...visible.slice(0, index).reverse(), ...visible.slice(index, index + 1)];
}

export async function confirmDrop(saved: InboxItem, target: DropTarget, ports: ConfirmDropPorts) {
  const {
    cache,
    mounted,
    drafts,
    chosenItem,
    advanceAfterReview,
    setPending,
    setUndo,
    setFailures,
    confirmSave,
    refreshSavedReview,
  } = ports;
  await cache.cancelQueries({ queryKey });
  if (!mounted.current) return;
  const proposals = target.kind === "suggestions" ? new Set(target.ids) : null;
  const snapshot = cache.setQueryData<InboxSnapshot>(
    queryKey,
    (current) =>
      current && {
        ...current,
        items: current.items.flatMap((item) => {
          if (target.kind === "card") return retireCardDrop(item, target) ?? [];
          if (proposals)
            return cardKey(item) === cardKey(saved) && item.base_version === saved.base_version
              ? (removeCardDecisions(item, null, proposals) ?? [])
              : item;
          return item.item_id === saved.item_id && item.base_version === saved.base_version ? [] : item;
        }),
      },
  );
  if (target.kind === "card" && target.draft) drafts.engine.write(target.draft.id, null);
  drafts.dropReason(saved.item_id)?.write("");
  if (chosenItem && cardKey(chosenItem) === cardKey(saved)) {
    const remainder = proposals ? removeCardDecisions(saved, null, proposals) : null;
    advanceAfterReview(remainder ?? saved, snapshot, !remainder);
  }
  setPending(null);
  setUndo([]);
  setFailures([]);
  confirmSave(proposals ? "Suggestion dropped." : savedMessage(SAVED.drop, [saved]));
  await refreshSavedReview();
}

export async function run(operation: Pending, ports: RunCommandPorts) {
  const { inFlight, setPending, showNotice, root, beginSave, endSave, mounted, redesigned, client } = ports;
  if (inFlight.current.size) return;
  setPending(operation);
  if (!navigator.onLine) {
    showNotice("Offline. No change was sent. Reconnect and retry the same request.", true);
    return;
  }
  const neighbours = rowNeighbours(operation.before[0]?.item_id || "", root.current);
  const cancelled = beginSave("card");
  showNotice("Waiting for server confirmation…");
  try {
    await cancelled;
    if (!mounted.current) return;
    const target = operation.request.action === "drop" ? operation.request.target : null;
    const retireDrop = Boolean(redesigned && target && ["card", "step", "mark", "suggestions"].includes(target.kind));
    const results = await client.run(operation.request, commandReadback(operation, retireDrop, ports));
    if (!mounted.current) return;
    const savedDrop = retireDrop && target && operation.before[0];
    if (target && savedDrop && results.some((result) => result.ok)) {
      await confirmDrop(savedDrop, target, ports);
      return;
    }
    if (operation.request.action === "cover") {
      await finishCoverCommand(operation.request, operation.before, results, neighbours, ports);
      return;
    }
    await finishOrdinaryCommand(operation, results, neighbours, ports);
  } catch (error) {
    await handleRunError(error, operation, neighbours, ports);
  } finally {
    endSave("card");
  }
}

export function act(
  ports: ActCommandPorts,
  action: Action | "complete" | "reopen",
  items: readonly InboxItem[],
  until?: string,
  undoing = false,
  receipt?: TaskReceipt,
) {
  if (ports.pending) {
    ports.showNotice("Resolve or dismiss the previous request before starting another.");
    return;
  }
  const first = items[0];
  if (!first) return;
  try {
    void run(
      {
        request:
          action === "complete" || action === "reopen"
            ? taskCommand(action, first, receipt)
            : command(action, items, until),
        before: items,
        ...(undoing ? { undoing: true as const } : {}),
      },
      ports,
    );
  } catch (error) {
    ports.showNotice(errorMessage(error), true);
  }
}

export async function clearOlderSuggestions(ports: ClearOlderSuggestionsPorts) {
  const { older, readOnly, online, inFlight, beginSave, endSave, refetchRanking, refetchQuery, client, showNotice } =
    ports;
  if (!older?.length || readOnly || !online || inFlight.current.size) return;
  await beginSave("card");
  try {
    const fresh = await refetchRanking({ throwOnError: true });
    const versions = new Map(fresh.data?.older_suggestions.map((item) => [item.id, item.routing_revision]));
    const matching = older.filter((item) => versions.get(item.id) === item.routing_revision);
    const receipts = await Promise.allSettled(matching.map((item) => client.dismissSuggestion(item)));
    const cleared = receipts.filter((result) => result.status === "fulfilled").length;
    const remaining = older.length - cleared;
    await Promise.all([refetchQuery({ throwOnError: true }), refetchRanking({ throwOnError: true })]);
    showNotice(
      remaining
        ? `Cleared ${cleared}. ${remaining} changed or could not be confirmed. Review the latest suggestions.`
        : "Older suggestions cleared.",
      remaining > 0,
    );
  } catch {
    showNotice("Couldn’t refresh older suggestions. Refresh Inbox to check what remains.", true);
  } finally {
    endSave("card");
  }
}
