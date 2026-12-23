import type { QueryClient } from "@tanstack/react-query";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { DocExclusionTarget } from "../../../../shared/doc-exclusion-rules.ts";
import { isVendorFocusTarget } from "../../../../shared/home-doc-note.ts";
import type { DocLinkRequest } from "../doc-link.ts";
import type { WatchForNote } from "../doc-watches.tsx";
import { showToast } from "../js/toast.ts";
import { cardObjectives, type ReviewDisplay } from "./card-triage.ts";
import {
  saveHomeStepItem as defaultSaveHomeStepItem,
  undoAutomaticCompletion as defaultUndoAutomaticCompletion,
} from "./dashboard-read.ts";
import { reasonlessDrop } from "./drop-reasons.ts";
import type { EmailMemory } from "./email-composer.tsx";
import { restoreMark } from "./engine-marks.ts";
import type { Pending } from "./home-command-runner.ts";
import { homeDocChatHref, submitHomeNote } from "./home-doc-note.ts";
import { errorMessage, queryKey, type Undo } from "./home-inbox-helpers.ts";
import type { NoteAttempt, Save } from "./home-move-focus-views.tsx";
import { nextMove } from "./home-review-reconcile.ts";
import type { createHomeSnapshotGate } from "./home-snapshot.ts";
import {
  type Action,
  coverCommand,
  dropCommand,
  homeDropTarget,
  type InboxItem,
  type InboxSnapshot,
  type TaskReceipt,
} from "./inbox.tsx";
import { dismissMeetingReview as defaultDismissMeetingReview } from "./meetings.tsx";
import { decisionQueue, type HomeMove, type QueueMove } from "./move-queue.ts";
import type { PaneEdits } from "./outreach-draft.tsx";
import { cardKey, dashboardCards } from "./sections.tsx";
import type { useVendorFocus } from "./vendor-focus.tsx";

export type RefusedNote = { label: string; text: string };
export type ObjectiveSelection = { card: string; id: string } | null;

type SnapshotGate = ReturnType<typeof createHomeSnapshotGate>;

export type HomeSaveActionsPorts = {
  cache: Pick<QueryClient, "cancelQueries" | "setQueryData">;
  query: {
    refetch(): Promise<{ data: InboxSnapshot | undefined; isError: boolean }>;
  };
  snapshotStore: Parameters<SnapshotGate["writeStarted"]>[0];
  snapshotGate: Pick<SnapshotGate, "writeStarted" | "writeFinished">;
  inFlight: RefObject<Map<Save, number>>;
  mounted: RefObject<boolean>;
  redesigned: boolean;
  chosenMove: QueueMove | undefined;
  docLinkRequest: DocLinkRequest | undefined;
  readOnly: boolean;
  online: boolean;
  actor: "joe" | "dell" | null | undefined;
  meetingDay: string;
  visit: unknown;
  noteSelection: RefObject<string>;
  emailEdits: Map<string, PaneEdits & { email: EmailMemory }>;
  edits: RefObject<PaneEdits>;
  focus: Pick<ReturnType<typeof useVendorFocus>, "retire">;
  automaticUndoKeys: RefObject<Map<string, string>>;
  pending: Pending | null;
  editingReview: ReviewDisplay["editing"] | undefined;
  meetingActor: string | null | undefined;
  toast: RefObject<HTMLElement | null>;
  toastUndo: RefObject<(entry: Undo) => void>;
  setSaving(saving: ReadonlyMap<Save, number>): void;
  setMoveId(id: string | null): void;
  setNotice: Dispatch<SetStateAction<string>>;
  showNotice(text: string, alert?: boolean): void;
  setNoteAttempt(attempt: NoteAttempt | undefined): void;
  setRefusedNotes: Dispatch<SetStateAction<Map<string, RefusedNote>>>;
  setSavedNote(href: string | undefined): void;
  setWatchNote: Dispatch<SetStateAction<WatchForNote | null>>;
  setReviewDisplay(display: ReviewDisplay | null): void;
  pickObjective(selection: ObjectiveSelection): void;
  movesFrom(
    snapshot: InboxSnapshot | undefined,
    work: ReturnType<typeof decisionQueue>,
    rows: ReturnType<typeof decisionQueue>["tiles"],
  ): QueueMove[];
  nextSiblingMove(resolved: QueueMove | undefined, live: readonly QueueMove[]): QueueMove | undefined;
  selectAfterSave(next: QueueMove | undefined, kept?: QueueMove): void;
  blockSwitching(blocked: boolean): void;
  setReviewing: Dispatch<SetStateAction<InboxItem | null>>;
  setUndo: Dispatch<SetStateAction<Undo[]>>;
  finishMeeting(key: string, message: string): void;
  run(operation: Pending): Promise<void>;
  act(
    action: Action | "complete" | "reopen",
    items: readonly InboxItem[],
    until?: string,
    undoing?: boolean,
    receipt?: TaskReceipt,
  ): void;
  undoAutomaticCompletion?: typeof defaultUndoAutomaticCompletion;
  saveStepItem?: typeof defaultSaveHomeStepItem;
  dismissMeetingReview?: typeof defaultDismissMeetingReview;
};

export function createHomeSaveActions({
  cache,
  query,
  snapshotStore,
  snapshotGate,
  inFlight,
  mounted,
  redesigned,
  chosenMove,
  docLinkRequest,
  readOnly,
  online,
  actor,
  meetingDay,
  visit,
  noteSelection,
  emailEdits,
  edits,
  focus,
  automaticUndoKeys,
  pending,
  editingReview,
  meetingActor,
  toast,
  toastUndo,
  setSaving,
  setMoveId,
  setNotice,
  showNotice,
  setNoteAttempt,
  setRefusedNotes,
  setSavedNote,
  setWatchNote,
  setReviewDisplay,
  pickObjective,
  movesFrom,
  nextSiblingMove,
  selectAfterSave,
  blockSwitching,
  setReviewing,
  setUndo,
  finishMeeting,
  run,
  act,
  undoAutomaticCompletion = defaultUndoAutomaticCompletion,
  saveStepItem = defaultSaveHomeStepItem,
  dismissMeetingReview = defaultDismissMeetingReview,
}: HomeSaveActionsPorts) {
  function beginSave(save: Save) {
    const alone = !inFlight.current.size;
    inFlight.current.set(save, (inFlight.current.get(save) ?? 0) + 1);
    snapshotGate.writeStarted(snapshotStore);
    if (redesigned && chosenMove) setMoveId(chosenMove.id);
    setSaving(new Map(inFlight.current));
    // A read running during another save is that save's own follow-up; cancelling it would strand its result.
    return alone ? cache.cancelQueries({ queryKey }) : Promise.resolve();
  }

  function endSave(save: Save) {
    const count = inFlight.current.get(save) ?? 0;
    if (count > 1) inFlight.current.set(save, count - 1);
    else inFlight.current.delete(save);
    snapshotGate.writeFinished();
    setSaving(new Map(inFlight.current));
  }

  function advanceAcceptedNote(
    { move, intent, objective: submitted }: NoteAttempt,
    snapshot: InboxSnapshot | undefined,
  ) {
    setWatchNote(null);
    const rows = dashboardCards(snapshot?.items ?? [], meetingDay);
    const work = decisionQueue(rows, snapshot && "grouped" in snapshot ? snapshot.deal_decisions : undefined);
    const live = movesFrom(snapshot, work, work.tiles);
    const members = move?.kind === "item" && intent.action === "leave" ? cardObjectives(move.item) : [];
    const at = members.findIndex(({ id }) => id === submitted);
    const siblings = at < 0 ? members : [...members.slice(at + 1), ...members.slice(0, at)];
    const surviving =
      move?.kind === "item" && intent.action === "leave"
        ? live.filter(
            (next): next is Extract<HomeMove, { kind: "item" }> =>
              next.kind === "item" && cardKey(next.item) === cardKey(move.item),
          )
        : [];
    const objective = siblings.find((member) =>
      surviving.some((next) => cardObjectives(next.item).some(({ id }) => id === member.id)),
    );
    const kept =
      surviving.find((next) => objective && next.filingObjective === objective.id) ??
      surviving.find(({ id }) => id === move?.id) ??
      surviving[0];
    pickObjective(objective && kept ? { card: kept.id, id: objective.id } : null);
    if (kept?.id !== move?.id) setReviewDisplay(null);
    const sibling = !kept && move ? nextSiblingMove(move, live) : undefined;
    selectAfterSave(kept ?? sibling ?? nextMove(live, !!visit, meetingDay), kept);
  }

  async function announceAcceptedNote(attempt: NoteAttempt, href: string) {
    await cache.cancelQueries({ queryKey });
    const { intent } = attempt;
    const advance = mounted.current && noteSelection.current === attempt.selection;
    if (advance) {
      const pane = emailEdits.get(JSON.stringify([actor, attempt.move?.id, attempt.objective]));
      if (pane?.email.mode === "Leave note") delete pane.email.note;
      else delete (pane ?? edits.current).question;
    }
    const snapshot = cache.setQueryData<InboxSnapshot>(queryKey, (current) => {
      if (!current || !("grouped" in current) || !current.doc_notes) return current;
      if (intent.action === "leave") {
        if (isVendorFocusTarget(intent.target)) return current;
        const notes = current.doc_notes;
        return { ...current, doc_notes: { ...notes, cleared: [...notes.cleared, intent.target] } };
      }
      return {
        ...current,
        items: current.items.filter(
          ({ doc_note }) => doc_note?.turn_id !== intent.turn_id || doc_note.conversation_id !== intent.conversation_id,
        ),
      };
    });
    if (intent.action === "leave" && isVendorFocusTarget(intent.target)) {
      if (advance) focus.retire(intent.target);
    } else if (advance) advanceAcceptedNote(attempt, snapshot);
    if (!mounted.current) return;
    showNotice("Note left for Doc");
    setSavedNote(href);
    void query.refetch().then((result) => {
      if (mounted.current && result.isError) {
        setNotice((current) => (current === "Note left for Doc" ? "Saved. Refresh unavailable." : current));
      }
    });
  }

  async function saveNote(attempt: NoteAttempt) {
    if (!docLinkRequest || readOnly || inFlight.current.size || !online) return;
    await beginSave("note");
    showNotice("");
    try {
      const result = await submitHomeNote(docLinkRequest, attempt.body);
      if (result.state === "unknown") {
        setNoteAttempt(attempt);
        showNotice("Could not confirm the note. Check outcome before sending again.", true);
        return;
      }
      setNoteAttempt(undefined);
      if (result.state === "refused") {
        if ("question" in attempt.intent) {
          const draft = { label: attempt.label, text: attempt.intent.question };
          setRefusedNotes((notes) => new Map(notes).set(attempt.draftKey, draft));
        }
        showNotice(
          result.stale ? "This card changed. Your note was kept." : "Doc couldn't take the note. Your text was kept.",
          true,
        );
        if (result.stale) {
          const watch = attempt.watch;
          if (watch) {
            const [, fresh] = await Promise.all([query.refetch(), watch.refresh()]);
            setWatchNote((selected) => (selected?.id === watch.id ? fresh : selected));
          } else {
            await query.refetch();
          }
        }
        return;
      }
      setRefusedNotes((notes) => {
        if (!notes.has(attempt.draftKey)) return notes;
        const remaining = new Map(notes);
        remaining.delete(attempt.draftKey);
        return remaining;
      });
      await announceAcceptedNote(attempt, homeDocChatHref(result.receipt));
    } finally {
      endSave("note");
    }
  }

  async function undoAutomatic(item: InboxItem) {
    if (!item.automaticResolution || inFlight.current.size) return;
    const key = automaticUndoKeys.current.get(item.item_id) ?? crypto.randomUUID();
    automaticUndoKeys.current.set(item.item_id, key);
    blockSwitching(true);
    await beginSave("review");
    try {
      const result = await undoAutomaticCompletion(item.automaticResolution, key);
      automaticUndoKeys.current.delete(item.item_id);
      setReviewing(null);
      if (redesigned) setMoveId(null);
      await query.refetch();
      showNotice(
        result === "open" ? "Step reopened." : "This completion changed. Check the latest steps.",
        result === "changed",
      );
    } catch {
      showNotice("Could not confirm Undo. Check outcome.", true);
    } finally {
      endSave("review");
      blockSwitching(false);
    }
  }

  function saveCovers(item: InboxItem, change: Parameters<typeof coverCommand>[1]) {
    if (pending) return showNotice("Resolve or dismiss the previous request before starting another.");
    try {
      if (item.covers) void run({ request: coverCommand(item.covers, change), before: [item] });
    } catch (error) {
      showNotice(errorMessage(error), true);
    }
  }

  function finish(item: InboxItem, action: "done" | "complete") {
    if (item.covers) saveCovers(item, { change: "complete" });
    else act(action, [item]);
  }

  async function changeStepItem(item: InboxItem, id: string, completed: boolean) {
    if (!actor || !item.action_id || inFlight.current.size || pending || !navigator.onLine) return;
    await beginSave("card");
    showNotice("");
    try {
      const result = await saveStepItem(actor, item.action_id, id, item.action_version, completed);
      let message = result.message;
      if (result.refresh) {
        const fresh = await query.refetch();
        if (fresh.isError) message = "Could not refresh this step. Reload Home to see the latest progress.";
      }
      if (mounted.current) showNotice(message, Boolean(message));
    } catch {
      if (mounted.current) showNotice("Could not confirm this item changed. Try again.", true);
    } finally {
      endSave("card");
    }
  }

  function confirmSave(text: string, entry?: Undo) {
    setNotice("");
    toast.current = showToast(text, entry ? { onUndo: () => toastUndo.current(entry) } : {});
  }

  function undoChange(previous: Undo) {
    setUndo((entries) => entries.filter((entry) => entry !== previous));
    const change = "mark" in previous ? restoreMark(previous.mark) : previous;
    act(change.action, previous.items, change.until, true, "receipt" in change ? change.receipt : undefined);
  }

  function submitDrop(item: InboxItem, reason: string, target = homeDropTarget(item), remember?: DocExclusionTarget) {
    if (inFlight.current.size || pending || editingReview) return;
    if (item.covers) saveCovers(item, { change: "drop", reason: reason || reasonlessDrop });
    else if (target)
      void run({
        request: dropCommand(
          item,
          reason || (target.kind === "card" ? "" : reasonlessDrop),
          target.kind === "card" && remember ? { ...target, remember } : target,
        ),
        before: [item],
      });
  }

  async function dropMeeting(key: string) {
    const viewer = meetingActor;
    if (!viewer || inFlight.current.size || pending || editingReview) return;
    await beginSave("card");
    try {
      finishMeeting(key, await dismissMeetingReview(viewer, key));
    } catch {
      showNotice("Dismissal not confirmed. Check the meeting review.", true);
    } finally {
      endSave("card");
    }
  }

  return {
    beginSave,
    endSave,
    saveNote,
    announceAcceptedNote,
    advanceAcceptedNote,
    undoAutomatic,
    saveCovers,
    finish,
    changeStepItem,
    confirmSave,
    undoChange,
    submitDrop,
    dropMeeting,
  };
}
