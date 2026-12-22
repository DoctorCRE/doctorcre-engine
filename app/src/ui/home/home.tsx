import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type FormEvent,
  Fragment,
  type KeyboardEvent,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { BrowserRouter, Link, Route, Routes, useLocation, useNavigate, useParams } from "react-router";
import type { StepPurpose } from "../../../../shared/deals.ts";
import type { DraftText } from "../../../../shared/doc.ts";
import type { DocExclusionTarget } from "../../../../shared/doc-exclusion-rules.ts";
import type { HomeQuietFollowUp, HomeWarmReply, MeetingPrepBrief } from "../../../../shared/home.ts";
import { type HomeDocNoteTarget, isVendorFocusTarget } from "../../../../shared/home-doc-note.ts";
import { activityWhen, capitalize, emailTopic } from "../../../../shared/plain-activity.ts";
import { openDoc, openMountedDoc } from "../doc-companion.ts";
import type { DocLinkRequest } from "../doc-link";
import { DocWatches, type WatchForNote } from "../doc-watches.tsx";
import { createBoundedRoot } from "../error-boundary.tsx";
import { reportAppFailure } from "../failure-report.ts";
import { resolveDealroomBoot } from "../js/boot-mode.ts";
import { showToast } from "../js/toast.ts";
import { TOUCH_LAYOUT } from "../js/touch-layout.ts";
import { blocksShortcut } from "../keyboard-input.ts";
import { mountQuietLiveRefresh, nextLiveTick } from "../live-channel";
import { formatClock } from "../primitives/formatters.ts";
import { icon } from "../primitives/icons.ts";
import type { RecordDetail } from "../primitives/pane.ts";
import type { mountRecordPanel } from "../record-panel";
import { SendOutcomeBadge } from "../send-outcome-badge";
import { CoverMenuItem, HomeActions } from "./actions";
import { docActivity, docsRead, docsTake, docWork, wholeDollars } from "./briefing.ts";
import {
  type CardObjective,
  cardNoteTarget,
  cardObjectives,
  decisionCount,
  type ReviewDisplay,
  removeCardDecisions,
  resolvedReview,
  retireCardDrop,
  selectObjective,
} from "./card-triage.ts";
import { useComingUpDates } from "./coming-up-tile";
import { DailyOutreachDetail, DailyOutreachRows, useDailyOutreach } from "./daily-outreach-card.tsx";
import {
  type AskAction,
  dashboardWeek,
  deskRowMatches,
  queueCount,
  rankedDeskRows,
  readCoveredDashboard,
  readDailyCallList,
  readDashboard,
  readPartnerAskCard,
  saveHomeStepItem,
  savePartnerAsk,
  type TakeRequest,
  takeCoveredStep,
  undoAutomaticCompletion,
} from "./dashboard-read";
import { useHomeDealContext } from "./deal-context-read.ts";
import {
  DealDecisionWorkbench,
  DecisionSave,
  RecoveredDecisionDrafts,
  WatchActions,
} from "./deal-decision-workbench.tsx";
import type { DealGlance } from "./deal-tiles.ts";
import { DocHandled } from "./doc-handled.tsx";
import { DocSpark } from "./doc-spark.tsx";
import { DocStrip, type DocWorkNotice } from "./doc-strip.tsx";
import { DocWorkCard } from "./doc-work-card.tsx";
import { type RankedRow, readDocStrip, readHomeRanking, readRankedDesk } from "./doc-work-client.ts";
import { createDraftEdits, type DraftEdits, type TextDraft } from "./draft-edits.ts";
import { DropReason, HomeDropActions } from "./drop-reason.tsx";
import { dropCategoryForItem, reasonlessDrop } from "./drop-reasons.ts";
import { EmailHost, type EmailMemory, NewEmail, NewEmailAction, useComposer } from "./email-composer.tsx";
import { type MarkUndo, markTarget, restoreMark } from "./engine-marks.ts";
import {
  draftCardStatus,
  draftDelivery,
  draftReference,
  draftRequiresReview,
  hasEngineReview,
  openStepRefusal,
  proposalIds,
} from "./engine-review.ts";
import { HomeEvidencePanel } from "./evidence-panel.tsx";
import { FirstTimeSenders } from "./first-time-senders.tsx";
import {
  type HomeNoteIntent,
  homeDocChatHref,
  homeDocTargetKey,
  homeNoteBody,
  submitHomeNote,
} from "./home-doc-note.ts";
import { createHomeSnapshotGate, readHomeSnapshot, saveHomeSnapshot } from "./home-snapshot.ts";
import {
  type Action,
  askRecordUrl,
  askResultUrl,
  askStepUrl,
  type Command,
  type Cover,
  type CoveredCard,
  command,
  coverCommand,
  currentInboxItems,
  dropCommand,
  dropTarget,
  homeDropTarget,
  type InboxClient,
  type InboxItem,
  type InboxSnapshot,
  type ItemResult,
  object,
  type ReviewRequest,
  rememberChoices,
  type Snapshot,
  shelves,
  type TaskReceipt,
  taskCommand,
} from "./inbox";
import { MeetingPrepDetails } from "./meeting-prep.tsx";
import { dismissMeetingReview, MeetingReview, readMeetings, useMeetingOutcomes } from "./meetings";
import {
  emailRecord,
  type GroupSwitcherItem,
  MoveDoc,
  MoveFocus,
  MoveGroupSwitcher,
  type MoveNote,
  watchScope,
} from "./move-focus.tsx";
import {
  type DeskRowGroup,
  decisionQueue,
  groupDeskRows,
  groupQueueMoves,
  type HomeMove,
  leadMove,
  type MoveFilter,
  type MoveGroup,
  moveDealFee,
  moveGroupIdentity,
  moveGroups,
  moveMatches,
  moveNoteTarget,
  moveSummary,
  moveTone,
  nextMemberInGroup,
  paneHeader,
  type QueueMove,
  queueMoves,
  rankedDealId,
  rankedReview,
  subtractHomeNotes,
  urgentMailCount,
  type WarmReplyMove,
} from "./move-queue.ts";
import { EditContext, OutreachDraft, type PaneEdits } from "./outreach-draft.tsx";
import { PartnerActivity } from "./partner-activity.tsx";
import { DisclosureChevron } from "./queue-icons.tsx";
import { HomeDocNoticeBody, ReviewCard, ReviewEvidence, reviewDispositionLabel } from "./review-card";
import { recordPages, recordRoutes } from "./routes";
import {
  CardTile,
  cardKey,
  completionLabel,
  dashboardCards,
  day,
  HomeGrid,
  lateDays,
  PlaceholderTile,
  repeatsTitle,
  StepChecklist,
  tileOf,
  useStacked,
  useTileRows,
} from "./sections";
import { SnoozeMenu } from "./snooze-menu.tsx";
import { snoozeUntil } from "./snooze-times.ts";
import { sourceExcerptText } from "./source-excerpt.ts";
import { useHomeTabBadge } from "./tab-badge.ts";
import type { MeetingRow } from "./today-lines.ts";
import { DayRibbon, homeToursQueryKey, useMeetingRows, useScheduleClock, useTodayTours } from "./today-meetings.tsx";
import {
  AllHome,
  clearVendorSession,
  QuietReport,
  tuesday,
  useVendorFocus,
  VendorBand,
  VendorQueue,
} from "./vendor-focus.tsx";
import { weeklyAudienceLabel } from "./weekly-email.tsx";

type SnoozePreview = Readonly<{ items: readonly InboxItem[]; error: string }>;
type InboxRowOptions = { renderReviewOnly?: boolean; actionsOnly?: boolean; detailFacts?: RecordDetail["facts"] };
type Pending = { request: Command; before: readonly InboxItem[]; undoing?: true };
type Save = "card" | "review" | "note";
type NoteAttempt = {
  intent: HomeNoteIntent;
  body: string;
  move: QueueMove | null;
  watch: WatchForNote | null;
  draftKey: string;
  label: string;
  selection: string;
  objective: string | undefined;
};
type RefusedNote = { label: string; text: string };

function noteAuthority(target: HomeDocNoteTarget | null | undefined, move: QueueMove | null) {
  if (target && isVendorFocusTarget(target)) return;
  if (target?.kind === "step") return "Doc can update this step. Sending still needs approval.";
  if (!move || !target || target.kind === "watch" || (target.kind === "quiet" && target.subject_type !== "lead"))
    return;
  const affected =
    move.kind === "decision" ? (move.work.decision.deal_name ?? move.record) : (paneHeader(move) ?? move.contact?.name);
  if (affected) return `Doc can save an explicit note to ${affected}. Sending still needs approval.`;
}

type Undo = { items: readonly InboxItem[] } & (
  | { mark: MarkUndo }
  | { action: Action | "reopen"; until?: string; receipt?: TaskReceipt }
);
const DailyCallList = lazy(() => import("./daily-call-list.tsx"));
const queryKey = ["home-inbox"] as const;
const liveTileKeys = [
  [queryKey[0]],
  ["home-meetings"],
  ["home-tours", homeToursQueryKey],
  ["home-deals"],
  ["home-coming-up"],
  ["home-partner-activity"],
] as const;
const HOME_QUIET_MS = 2_000;
type LiveFilters = { queryKey: readonly unknown[]; exact: true; type: "active" };

// A notice is published after its commit, so a read that started after the notice was heard already shows it.
function liveReads(cache: QueryClient) {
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
const EMPTY_ITEMS: readonly InboxItem[] = [];
const EMPTY_QUIET: readonly HomeQuietFollowUp[] = [];
const snapshotQuiet = (snapshot: InboxSnapshot | undefined) =>
  snapshot && "quiet_follow_ups" in snapshot ? snapshot.quiet_follow_ups : EMPTY_QUIET;
const snapshotNotes = (snapshot: InboxSnapshot | undefined) =>
  snapshot && "grouped" in snapshot ? snapshot.doc_notes : undefined;
const EMPTY_WARM_REPLIES: readonly HomeWarmReply[] = [];
const snapshotWarmReplies = (snapshot: InboxSnapshot | undefined) =>
  snapshot && "warm_replies" in snapshot ? snapshot.warm_replies : EMPTY_WARM_REPLIES;
const EMPTY_PREPS: readonly MeetingPrepBrief[] = [];
const snapshotPreps = (snapshot: InboxSnapshot | undefined) =>
  snapshot && "meeting_preps" in snapshot ? snapshot.meeting_preps : EMPTY_PREPS;
const UNDO_MS = 5_000;
const cardDate = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "medium" });
const thisYearDate = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
const callDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
});
const snoozeDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  dateStyle: "medium",
  timeStyle: "short",
});
const isWaitingCard = (item: InboxItem) =>
  item.engine_marks === true &&
  (item.section === "held" || item.section === "snoozed" || (item.section === "working" && !draftRequiresReview(item)));

function quickOpener(button: HTMLButtonElement) {
  return button.closest(".home-quick-actions")?.parentElement?.querySelector<HTMLButtonElement>(".home-move-row");
}

// A click that did not come from focusing the button itself, such as the E/S
// shortcut, returns focus to what the partner had focused in the row.
function focusedInRow(button: HTMLElement): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== button && button.closest("[data-inbox-row]")?.contains(active)
    ? active
    : null;
}

function snoozeLabel(item: InboxItem) {
  return item.disposition === "snoozed" && item.snoozed_until
    ? `Snoozed until ${snoozeDate.format(new Date(item.snoozed_until))}`
    : null;
}

function holdLabel(item: InboxItem) {
  if (!item.hold_until) return null;
  const until = item.hold_until.length === 10 ? cardDate : snoozeDate;
  return `On hold until ${until.format(new Date(item.hold_until))}`;
}

const SAVED: Record<Exclude<Command["action"], "cover" | "snooze">, string> = {
  complete: "Marked done",
  done: "Marked done",
  reopen: "Reopened",
  undo_done: "Reopened",
  settle: "Hidden from inbox",
  unsettle: "Back in your inbox",
  unsnooze: "Back in your inbox",
  drop: "Dropped",
};
// A card covering one meeting's follow-ups for several people names up to three and counts the rest, unnamed ones too.
function coveredNames(covers: readonly Cover[]) {
  const names = [...new Set(covers.flatMap((entry) => (entry.record_name ? [entry.record_name] : [])))];
  const unnamed = covers.filter((entry) => !entry.record_name).length;
  if (!names.length || (names.length === 1 && !unnamed)) return null;
  if (!unnamed && names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const shown = names.slice(0, 2);
  return `${shown.join(", ")} and ${names.length + unnamed - shown.length} more`;
}
function coveredSummary(covers: readonly Cover[]) {
  const names = [...new Set(covers.flatMap((entry) => (entry.record_name ? [entry.record_name] : [])))];
  const unnamed = covers.filter((entry) => !entry.record_name).length;
  const list =
    names.length > 1 || (names.length === 1 && unnamed > 0)
      ? `${names.join(", ")}${unnamed ? ` and ${unnamed} more` : ""}`
      : null;
  return list ? `Covers ${covers.length} reminders · ${list}` : `Covers ${covers.length} reminders`;
}
// Names the people whose reminders did not save when the card lists people, else counts them.
function coverFailure(covers: readonly Cover[], results: readonly ItemResult[]) {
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
function savedLabel(request: Command) {
  if (request.action === "cover")
    return request.change === "snooze" ? snoozedLabel(request.until) : SAVED[request.change];
  return request.action === "snooze" ? snoozedLabel(request.args.until) : SAVED[request.action];
}
const savedMessage = (label: string, items: readonly InboxItem[]) =>
  `${label}: ${items.length === 1 ? items[0]?.title : `${items.length} cards`}.`;
// An Undo stays offered only while the card is still the version this save produced.
function undoable(entry: Undo, items: readonly InboxItem[]) {
  if (!("mark" in entry)) return true;
  const card = items.find((item) => item.item_id === entry.mark.item_id);
  return card
    ? card.base_version === entry.mark.base_version &&
        card.source_state !== "working" &&
        (card.source_state === "done") === Boolean(entry.mark.completion)
    : Boolean(entry.mark.completion);
}

const cardTitle = ":is(h3 a, h3[tabindex], .home-move-row)";
const rowControls = ":scope > button.home-done, :scope > .inbox-actions > button";
const visibleRow = (node: HTMLElement) =>
  !node.closest("details:not([open]), [inert]") && node.getClientRects().length > 0;

const isEngineStep = (item: InboxItem) => item.engine_marks && item.source_type === "next_action";
const isDoneStep = (item: InboxItem) =>
  item.engine_marks && item.section === "done" && item.source_state === "done" && item.action_id !== null;
const canSnooze = (item: InboxItem) =>
  !item.doc_note && (!item.engine_marks || (item.section === "inbox" && markTarget(item.item_id)));
function homeCardCue(item: InboxItem) {
  if (item.source_state === "failed") return "Didn't go through";
  if (item.source_state === "needs_attention" && item.kind_label === "Reply draft") return "Draft ready";
  return null;
}

/** A hyphenated word is one word, so a one-line cut never ends inside it. */
function keepWordsWhole(title: string): ReactNode {
  let at = 0;
  return title.split(/(\S+-\S+)/).map((part, index) => {
    const key = at;
    at += part.length;
    return index % 2 ? (
      <span key={key} className="home-whole-word">
        {part}
      </span>
    ) : (
      part
    );
  });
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
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Result uncertain. Retry the same request.";

export function markHomeReady(host: HTMLElement) {
  if (host.dataset.homeReady) return;
  host.dataset.homeReady = "true";
  host.dispatchEvent(new Event("doctorcre:home-ready"));
}
type InboxProps = {
  client: InboxClient;
  docLinkRequest: DocLinkRequest | undefined;
  drafts: DraftEdits;
  actor?: "joe" | "dell" | null | undefined;
  readOnly?: boolean;
  snapshotStore?: TextDraft | undefined;
};
// The Worker stamps each page with its release; a Home saved by another release may hold other shapes.
function pageRelease() {
  const page = performance.getEntriesByType("navigation")[0];
  return page instanceof PerformanceNavigationTiming
    ? (page.serverTiming.find(({ name }) => name === "version")?.description ?? "")
    : "";
}
function PartnerAskCard({
  itemId,
  save,
  updated,
  openRecord,
}: {
  itemId: string;
  save: (busy: boolean) => void;
  updated: (remove: boolean) => void;
  openRecord?: ((opener: HTMLButtonElement) => void) | undefined;
}) {
  const exact = useQuery({
    queryKey: ["partner-ask", itemId],
    queryFn: ({ signal }) => readPartnerAskCard(itemId, signal),
  });
  const [editing, edit] = useState<"reply" | "make-step" | null>(null);
  const [error, setError] = useState("");
  const [existingStep, setExistingStep] = useState<string | null>(null);
  const [answer, setAnswer] = useState<Awaited<ReturnType<typeof savePartnerAsk>> | null>(null);
  const [saving, setSaving] = useState(false);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const writing = useRef(false);
  if (exact.isPending) return <p role="status">Loading ask…</p>;
  if (exact.isError)
    return (
      <div className="inbox-actions">
        <p role="alert">{message(exact.error)}</p>
        <button type="button" onClick={() => void exact.refetch()}>
          Retry
        </button>
      </div>
    );
  const { item, ask, author } = exact.data;
  if ("proposalHref" in ask)
    return (
      <div className="home-partner-ask">
        <p>Proposal from {author}</p>
        <a className="inbox-source" href={ask.proposalHref}>
          Open proposal
        </a>
      </div>
    );
  const note = ask.source.kind === "note";
  const resolved = answer?.kind === "resolved" ? answer : null;
  const resolution = resolved?.receipt.resolution ?? ask.resolution;
  const hasRead = answer?.kind === "read" || ask.first_read_at !== null || resolution !== null;
  const record = askRecordUrl(ask.target);

  async function submit(action: AskAction) {
    if (writing.current || resolution || !navigator.onLine) return;
    writing.current = true;
    setSaving(true);
    save(true);
    setError("");
    setExistingStep(null);
    const fingerprint = JSON.stringify(action);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() };
    try {
      const result = await savePartnerAsk(ask, action, attempt.current.key);
      attempt.current = null;
      if (result.kind === "open-step") {
        setError("You already have an open step on this record.");
        setExistingStep(result.nextStepId);
        return;
      }
      setAnswer(result);
      if (result.kind === "resolved") edit(null);
      updated(result.kind === "read" && !note);
    } catch (error) {
      setError(message(error));
    } finally {
      writing.current = false;
      setSaving(false);
      save(false);
    }
  }

  function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const text = String(fields.get("text") ?? "").trim();
    if (!editing || !text) {
      setError("Enter the words you want to save.");
      return;
    }
    void submit(
      editing === "reply"
        ? { kind: "reply", summary: text }
        : { kind: "make-step", what: text, due_on: String(fields.get("due_on") ?? "") },
    );
  }

  return (
    <div className="home-partner-ask">
      <p>{note ? `Note from ${author}` : `Step assigned by ${author}`}</p>
      {openRecord && (
        <button
          id={`home-evidence-${itemId}`}
          type="button"
          aria-haspopup="dialog"
          disabled={saving}
          onClick={(event) => openRecord(event.currentTarget)}
        >
          Open record
        </button>
      )}
      <p>
        <a className="inbox-source" href={record}>
          {item.context_label ?? "Open record"}
        </a>
        {" · "}
        <a className="inbox-source" href={askResultUrl(ask.target, ask.source)}>
          {note ? "Open source note" : "Open assigned step"}
        </a>
      </p>
      {resolution ? (
        <p role="status">
          {resolved?.alreadyDecided
            ? resolution.kind === "reply"
              ? "A reply was already saved."
              : "A step was already saved."
            : resolution.kind === "reply"
              ? "Reply saved."
              : "Step saved."}{" "}
          <a className="inbox-source" href={askResultUrl(ask.target, resolution)}>
            {resolution.kind === "reply" ? "Open reply" : "Open step"}
          </a>
        </p>
      ) : (
        <div className="inbox-actions">
          {!hasRead && (
            <button type="button" disabled={saving} onClick={() => void submit({ kind: "read" })}>
              Mark read
            </button>
          )}
          {note && !editing && (
            <>
              <button type="button" disabled={saving} onClick={() => edit("reply")}>
                Reply
              </button>
              <button type="button" disabled={saving} onClick={() => edit("make-step")}>
                Make it my step
              </button>
            </>
          )}
        </div>
      )}
      {editing && (
        <form onSubmit={submitEdit}>
          <fieldset disabled={saving}>
            <label>
              {editing === "reply" ? "Reply" : "Step"}
              <textarea name="text" required maxLength={10_000} rows={3} />
            </label>
            {editing === "make-step" && (
              <label>
                Due date <input type="date" name="due_on" required />
              </label>
            )}
            <div className="inbox-actions">
              <button type="submit" className="inbox-primary">
                {editing === "reply" ? "Save reply" : "Save step"}
              </button>
              <button
                type="button"
                onClick={() => {
                  edit(null);
                  setError("");
                  setExistingStep(null);
                }}
              >
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {saving && <p role="status">Saving…</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          {existingStep && (
            <a className="inbox-source" href={askStepUrl(ask.target, existingStep)}>
              Open existing step
            </a>
          )}
        </p>
      )}
    </div>
  );
}

function lastContact(text: string | null, day: string | null, today: string, kind: string | null) {
  const summary = emailTopic(text, []);
  const when = activityWhen(day, today);
  const source = [kind, when].filter(Boolean).join(" ");
  if (!summary) return capitalize(source) || "None on record";
  return source ? `${summary} (${source})` : summary;
}

function quietRecord({ quiet, due, group }: Extract<HomeMove, { kind: "quiet" }>, today: string) {
  const last = lastContact(quiet.last_contact_summary, quiet.last_contact_on, today, quiet.last_contact_kind);
  const facts = [
    {
      label: "Why reach out",
      value: "The usual check-in date has passed. Ask what has changed since the last update.",
    },
    { label: "Last contact", value: last },
    { label: "Due", value: due, late: group === "Overdue" },
  ].flatMap(({ label, value, late }) => (value ? [{ label, value, ...(late && { tone: "danger" as const }) }] : []));
  return { facts, openHref: quiet.open_url };
}

function moveDay(date: string, today: string) {
  return (date.slice(0, 4) === today.slice(0, 4) ? thisYearDate : cardDate).format(new Date(date));
}

function prepRecord(prep: Extract<HomeMove, { kind: "prep" }>["prep"], headerRecord: string | null) {
  const start = formatClock(new Date(prep.start_at));
  const end = formatClock(new Date(prep.end_at));
  const attendees = prep.attendees
    .map(({ name, email, role }) => `${name ?? email}${role === "organizer" ? " (organizer)" : ""}`)
    .join(", ");
  const facts = [
    { label: "Meeting", value: `${prep.day_label} · ${start}–${end}` },
    { label: "Location", value: prep.location },
    { label: "Deal", value: prep.deal_name === headerRecord ? null : prep.deal_name },
    { label: "Client", value: prep.client_name },
    { label: "Phase", value: prep.phase },
    { label: "Attendees", value: attendees },
  ].flatMap(({ label, value }) => (value ? [{ label, value }] : []));
  return {
    facts,
    openHref: `/deals?deal=${encodeURIComponent(prep.deal_id)}`,
    docScope: { kind: "deal" as const, id: prep.deal_id },
  };
}

const STEP_DIRECTION_LABEL: Partial<Record<StepPurpose, string>> = { fulfill: "Action owed", follow_up: "Follow up" };

function moveFacts(
  move: Exclude<HomeMove, { kind: "quiet" | "prep" }>,
  today: string,
  headerRecord: string | null,
): RecordDetail["facts"][number][] {
  const item = move.kind === "item" ? move.item : null;
  const dates = move.kind === "date" ? move.date.day : item?.due_on;
  const when = dates ? moveDay(dates, today) : null;
  // A month-and-day due only repeats the date.
  const relative = move.due && !when?.startsWith(move.due) ? move.due : null;
  const why =
    item &&
    (snoozeLabel(item) || holdLabel(item) || item.waiting_reason || draftCardStatus(item) || item.presentation?.why);
  const facts: { label: string; value: string | null | undefined; late?: boolean }[] = [
    { label: move.contact ? "Why reach out" : "Why now", value: item?.taskWhy ?? (why === move.title ? null : why) },
    { label: "Next step", value: move.contact && item?.title !== move.title ? item?.title : null },
    { label: "Waiting", value: move.status === "hold" && item?.taskWhy && why !== item.taskWhy ? why : null },
    { label: "Purpose", value: item?.stepDirection && STEP_DIRECTION_LABEL[item.stepDirection.purpose] },
    ...recordFacts(move, headerRecord),
    {
      label: move.kind === "date" ? "Date" : "Due",
      // A typed step with no stated date stays in Today without claiming a due date.
      value: item?.stepDirection && !dates ? null : [when, relative].filter(Boolean).join(" · "),
      late: move.group === "Overdue",
    },
  ];
  return facts.flatMap(({ label, value, late }) =>
    value ? [{ label, value, ...(late && { tone: "danger" as const }) }] : [],
  );
}

function rankedFacts({ kind, rank_reason, due_on }: RankedRow, today: string): RecordDetail["facts"][number][] {
  const facts = [
    { label: "Why now", value: rank_reason },
    { label: kind === "critical_date" ? "Date" : "Due", value: due_on && moveDay(due_on, today) },
  ];
  return facts.flatMap(({ label, value }) => (value ? [{ label, value }] : []));
}

/** A move's record, read as its deal when it has one, and the resolved deal beside a contact's record. */
function recordFacts(move: Exclude<HomeMove, { kind: "quiet" | "prep" }>, headerRecord: string | null) {
  const item = move.kind === "item" ? move.item : null;
  if (item?.deal_id || move.kind === "date")
    return [{ label: "Deal", value: move.record === headerRecord ? null : move.record }];
  const deal = item?.display_deal?.name;
  return [
    { label: "Record", value: move.record === headerRecord ? null : move.record },
    { label: "Deal", value: deal === headerRecord ? null : deal },
  ];
}

function renderMoveTitle(title: string) {
  if (!title.includes(" · ")) return title;
  const parts = title.split(" · ");
  let cursor = 0;
  return parts.map((part, index) => {
    const start = cursor;
    cursor += part.length + 3;
    if (index === parts.length - 1) return <Fragment key={`${start}:${part}`}>{part}</Fragment>;
    const split = part.lastIndexOf(" ");
    const head = split >= 0 ? part.slice(0, split + 1) : "";
    const tail = split >= 0 ? part.slice(split + 1) : part;
    return (
      <Fragment key={`${start}:${part}`}>
        {head}
        <span className="home-middot">{tail} ·</span>{" "}
      </Fragment>
    );
  });
}

function moveDealId(move: HomeMove) {
  if (move.kind === "date") return move.date.dealId;
  if (move.kind === "ranked") return rankedDealId(move.rank);
  return move.kind === "item" ? (move.item.deal_id ?? move.item.display_deal?.id ?? null) : null;
}

function glanceFacts({ stage, next, last }: DealGlance, title: string, today: string) {
  const facts: RecordDetail["facts"][number][] = [{ label: "Stage", value: stage }];
  if (next && next.text.trim().toLowerCase() !== title.trim().toLowerCase()) {
    const value = [next.text, next.due && moveDay(next.due, today)].filter(Boolean).join(" · ");
    facts.push({ label: "Next step", value });
  }
  if (last) {
    const value = lastContact(last.text, last.day, today, last.text ? "recorded" : null);
    facts.push({ label: "Last contact", value, clamp: true });
  }
  return facts;
}

function moveRecord(move: HomeMove, today: string, headerRecord: string | null, glance?: DealGlance) {
  if (move.kind === "quiet") return quietRecord(move, today);
  if (move.kind === "prep") return prepRecord(move.prep, headerRecord);
  const item = move.kind === "item" ? move.item : null;
  const exact = item && (item.knowledgeReviewUrl ?? recordRoutes.checklist(item) ?? recordRoutes.source(item));
  const dealId = moveDealId(move);
  const ranked = move.kind === "ranked" ? move.rank : null;
  const openHref = exact ?? ranked?.record.href ?? (dealId ? `/deals?deal=${encodeURIComponent(dealId)}` : undefined);
  const facts = ranked ? rankedFacts(ranked, today) : moveFacts(move, today, headerRecord);
  if (glance) facts.push(...glanceFacts(glance, item?.title ?? move.title, today));
  return {
    facts,
    ...(openHref && { openHref }),
    ...(dealId && { docScope: { kind: "deal" as const, id: dealId } }),
  };
}

function focusedRecord(
  move: HomeMove,
  today: string,
  glance: DealGlance | undefined,
  objective: CardObjective | undefined,
) {
  const record: Parameters<typeof MoveFocus>[0]["record"] = moveRecord(move, today, move.record, glance);
  if (objective?.kind === "filing")
    return {
      facts: [],
      openHref: `/inbox/card/suggestion:${encodeURIComponent(objective.id)}?exact=1`,
    };
  if (move.kind === "item" && hasEngineReview(move.item)) {
    record.openHref ??= `/inbox/card/${encodeURIComponent(move.item.item_id)}`;
    if (objective?.kind === "draft") record.facts = [];
  }
  return record;
}

function WarmReplyFocus({
  move,
  actor,
  phone,
  close,
  notice,
  request,
  groupSwitcher,
}: {
  request: DocLinkRequest | undefined;
  move: WarmReplyMove;
  actor: InboxProps["actor"];
  phone: boolean;
  close: () => void;
  notice: ReactNode;
  groupSwitcher?: ReactNode;
}) {
  return (
    <ReviewMovePane
      move={move}
      header={paneHeader(move)}
      phone={phone}
      close={close}
      openHref={move.openHref}
      groupSwitcher={groupSwitcher}
      footer={
        move.contact && actor ? (
          <MoveDoc
            title={move.title}
            label={move.title}
            scope={undefined}
            request={request}
            readOnly={false}
            prompt={null}
          />
        ) : undefined
      }
      openLabel="Open"
    >
      {notice}
      <dl className="v2-pane-facts">
        {move.facts.map(({ label, value }) => (
          <div className="home-warm-reply-fact" key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <OutreachDraft move={move} actor={actor} />
    </ReviewMovePane>
  );
}

function ReviewMovePane({
  move,
  phone,
  close,
  openHref,
  openLabel,
  footer,
  title = move.title,
  header,
  locked = false,
  focusComposer = false,
  groupSwitcher,
  children,
}: {
  move: Pick<QueueMove, "title" | "category" | "status">;
  phone: boolean;
  close: () => void;
  openHref?: string;
  openLabel: string;
  footer?: ReactNode;
  title?: string;
  header?: string | null;
  locked?: boolean;
  focusComposer?: boolean;
  groupSwitcher?: ReactNode;
  children: ReactNode;
}) {
  const writing = useComposer()?.writing;
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (!phone) return;
    dialog.current?.showModal();
    if (focusComposer) dialog.current?.querySelector<HTMLInputElement>(".home-ask-doc input")?.focus();
  }, [phone, focusComposer]);
  const content = (
    <>
      <header className="v2-pane-band v2-pane-band--controls">
        <div className="v2-pane-eyebrow">
          <span className="v2-tag" data-status={move.status}>
            {move.status && <span className="v2-status-glyph" aria-hidden="true" />}
            {move.category}
          </span>
        </div>
        {header && <span className="home-focus-context">{header}</span>}
        {phone && (
          <button className="v2-btn v2-btn--quiet" type="button" disabled={locked} onClick={close} aria-label="Close">
            Close
          </button>
        )}
      </header>
      <div className="v2-pane-body">
        {groupSwitcher}
        <h2 className="v2-pane-title">{title}</h2>
        <NewEmailAction />
        {writing ? <NewEmail /> : children}
      </div>
      {!writing && footer && <div className="home-ask-doc-host">{footer}</div>}
      {openHref && (
        <footer className="v2-pane-actions">
          <a className="v2-btn v2-btn--primary" href={openHref}>
            {openLabel}
          </a>
        </footer>
      )}
    </>
  );
  return (
    <div className="home-focus-host">
      {phone ? (
        <dialog
          ref={dialog}
          className="v2-sheet"
          onClose={close}
          onCancel={(event) => {
            if (locked) event.preventDefault();
          }}
          aria-label={move.title}
        >
          {content}
        </dialog>
      ) : (
        <aside className="v2-pane" aria-label={move.title}>
          {content}
        </aside>
      )}
    </div>
  );
}

function moveShortcut(event: KeyboardEvent<HTMLElement>) {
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

function DocsRead({
  moves,
  today,
  meetings,
  lead,
  count,
  strip,
  children,
}: {
  moves: readonly QueueMove[] | undefined;
  lead: { label: string; rank_reason: string } | undefined;
  count: number;
  strip: ReactNode;
  today: string;
  meetings: readonly MeetingRow[];
  children: ReactNode;
}) {
  const now = useScheduleClock(meetings);
  const read = lead
    ? [
        `${count} move${count === 1 ? "" : "s"}.`,
        `Start with ${lead.label}. ${lead.rank_reason}.`,
        docsRead([], today, now, meetings),
      ]
        .filter(Boolean)
        .join(" ")
    : docsRead(moves, today, now, meetings, count);
  const activity = docActivity(moves);
  if (!read && !strip) return children;
  return (
    <div className="home-docs-read">
      <header>
        <strong>
          <DocSpark />
          Doc's read
        </strong>
        {children}
      </header>
      {read && <p>{read}</p>}
      {strip}
      {activity && <div className="home-docs-activity">{activity}</div>}
    </div>
  );
}

function AskDocLaunch() {
  const [slot, setSlot] = useState<Element | null>(null);
  useLayoutEffect(() => {
    setSlot(document.querySelector("#appTopbar .home-topbar-slot"));
  }, []);
  if (!slot) return null;
  return createPortal(
    <button
      type="button"
      className="v2-btn v2-btn--secondary home-ask-doc-launch"
      aria-keyshortcuts="Alt+J"
      title="Ask Doc (Alt+J)"
      onClick={() => openDoc("/doc-chats")}
    >
      <DocSpark />
      <span className="home-ask-doc-label">Ask Doc</span>
      <span className="home-ask-doc-key" aria-hidden="true">
        ⌥J
      </span>
    </button>,
    slot,
  );
}

function Inbox({
  client,
  docLinkRequest,
  drafts,
  coverPartner,
  actor,
  readOnly = false,
  snapshotStore,
}: InboxProps & { coverPartner?: (() => void) | undefined }) {
  const route = useLocation();
  const home = route.pathname === "/";
  const engineHome = document.documentElement.hasAttribute("data-home-today-from-engine");
  const redesigned = home && engineHome;
  const partner = actor === "joe" ? "Dell" : actor === "dell" ? "Joe" : "partner";
  const [filter, setFilter] = useState<MoveFilter | "leads">("all");
  const [homeId, setHomeId] = useState<string | null>(null);
  const [vendorId, setVendorId] = useState<string | null>(null);
  const savedScroll = useRef(0);
  const [phone, setPhone] = useState(() => matchMedia(TOUCH_LAYOUT).matches);
  const [sheetOpen, setSheetOpen] = useState(false);
  const outreach = useDailyOutreach({ enabled: redesigned, readOnly });
  const sheetOpener = useRef<HTMLElement | null>(null);
  const focusDetails = useRef(false);
  const focusSurvivingReview = useRef<string | null>(null);
  useEffect(() => {
    const layout = matchMedia(TOUCH_LAYOUT);
    const update = () => {
      setPhone(layout.matches);
      setSheetOpen(false);
    };
    layout.addEventListener("change", update);
    return () => layout.removeEventListener("change", update);
  }, []);
  const recordPanel = useRef<ReturnType<typeof mountRecordPanel>>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const reopenEvidence = useRef<HTMLButtonElement>(null);
  const readHomeEvidence = useCallback(
    async (itemId: string, signal: AbortSignal) => {
      if (itemId.startsWith("partner_ask:")) {
        const { item, ask, author } = await readPartnerAskCard(itemId, signal);
        if ("proposalHref" in ask) return { title: item.title, content: <a href={ask.proposalHref}>Open proposal</a> };
        const note = ask.source.kind === "note";
        return {
          title: item.context_label ?? item.title,
          content: (
            <>
              <p>{note ? `Note from ${author}` : `Step assigned by ${author}`}</p>
              <blockquote>{sourceExcerptText(item.title)}</blockquote>
              <a href={askResultUrl(ask.target, ask.source)}>{note ? "Open source note" : "Open assigned step"}</a>
              <a href={askRecordUrl(ask.target)}>Open record</a>
            </>
          ),
        };
      }
      const result = await client.linkedReview.read(itemId, signal);
      if (result.state !== "active") return null;
      const review = await client.linkedReview.client.load(result.item, signal);
      return { title: result.item.title, content: <ReviewEvidence review={review} /> };
    },
    [client],
  );
  const { item_id: inboxItemId } = useParams();
  const item_id = home ? new URLSearchParams(route.search).get("card") || undefined : inboxItemId;
  const cache = useQueryClient();
  const ownDesk = redesigned && !new URLSearchParams(route.search).has("cover");
  const callListRead = useQuery({
    queryKey: ["home-call-list", actor],
    queryFn: ({ signal }) => readDailyCallList(signal),
    enabled: ownDesk,
  });
  const callList = callListRead.isError ? [] : (callListRead.data ?? []);
  const [snapshot] = useState(() => {
    if (!ownDesk || !snapshotStore || !actor) return null;
    const viewer = { actor, release: pageRelease() };
    return { store: snapshotStore, viewer, saved: readHomeSnapshot(snapshotStore, viewer) };
  });
  const [snapshotGate] = useState(createHomeSnapshotGate);
  const deskKey = ["home-ranked-desk", actor] as const;
  const desk = useQuery({
    queryKey: deskKey,
    queryFn: async ({ signal }) => {
      const clean = snapshotGate.beginRead();
      const read = await readRankedDesk(
        signal,
        cache.getQueryData<Awaited<ReturnType<typeof readRankedDesk>>>(deskKey),
      );
      if (snapshot && clean()) saveHomeSnapshot(snapshot.store, snapshot.viewer, { desk: read });
      return read;
    },
    initialData: snapshot?.saved?.desk,
    initialDataUpdatedAt: 0,
    enabled: ownDesk,
    // eslint-disable-next-line no-restricted-syntax -- Query clears the minute clock on unmount. Ready work can arrive without a live notice.
    refetchInterval: (query) => (query.state.data?.supported ? 60_000 : false),
  });
  const strip = useQuery({
    queryKey: ["home-doc-strip", actor],
    queryFn: ({ signal }) => readDocStrip(signal),
    enabled: ownDesk,
    // eslint-disable-next-line no-restricted-syntax -- Query clears the minute clock on unmount. Mac work counts change without a live notice.
    refetchInterval: (query) => (query.state.data?.status ? 60_000 : false),
  });
  const [docWorkNotice, setDocWorkNotice] = useState<DocWorkNotice | null>(null);
  const [staleWork, setStaleWork] = useState<Extract<
    ReturnType<typeof rankedDeskRows>[number],
    { kind: "doc_work" }
  > | null>(null);

  // Saves in flight, read synchronously; `saving` mirrors it so the refresh schedule pauses and resumes with it.
  const inFlight = useRef(new Map<Save, number>());
  const [saving, setSaving] = useState<ReadonlyMap<Save, number>>(() => new Map());
  const mounted = useRef(true);
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      if (!(home && engineHome)) return client.read(signal);
      const clean = snapshotGate.beginRead();
      const dashboard = await readDashboard(signal, readOnly);
      if (snapshot && clean()) saveHomeSnapshot(snapshot.store, snapshot.viewer, { dashboard });
      return dashboard;
    },
    initialData: snapshot?.saved?.dashboard,
    initialDataUpdatedAt: 0,
    refetchOnWindowFocus: () => !inFlight.current.has("note"),
    // eslint-disable-next-line no-restricted-syntax -- The standalone Inbox has no live subscription. Query clears its minute clock on unmount.
    refetchInterval: () =>
      !redesigned && navigator.onLine && document.visibilityState === "visible" && !saving.size ? 60_000 : false,
  });
  const inboxRank = useQuery({
    queryKey: ["inbox-ranking", actor],
    queryFn: ({ signal }) => readHomeRanking(signal),
    // The ranking reads beside the list; it applies only once the list proves it carries Engine marks.
    enabled: !home && engineHome,
    // eslint-disable-next-line no-restricted-syntax -- Refresh the shelf once a minute alongside Inbox while no save is in flight.
    refetchInterval: (query) => (query.state.data && !saving.size ? 60_000 : false),
  });
  const inboxRanking = query.data?.engine_marks ? inboxRank.data : undefined;
  const older = home ? desk.data?.older : inboxRanking?.older_suggestions;
  const meetings = useQuery({
    queryKey: ["home-meetings"],
    queryFn: ({ signal }) => readMeetings(signal),
    enabled: home && engineHome,
  });
  const [, tickMinute] = useState(0);
  const [meetingDay, setMeetingDay] = useState(() => day(new Date()));
  const dealContext = useHomeDealContext(redesigned);
  const lastGroup = useRef<{ key: string; ids: string[]; activeId: string } | null>(null);
  const comingUpDates = useComingUpDates(redesigned, meetingDay, actor);
  // The ribbon follows the Engine's agenda day, which rolls to tomorrow once today's meetings are done.
  const agenda = meetings.data?.agenda;
  const scheduleDay = agenda?.day === "tomorrow" ? agenda.date : meetingDay;
  const scheduleTomorrow = scheduleDay !== meetingDay;
  // Tours wait for the agenda day, so an evening rollover reads one day, not today then tomorrow.
  const todayTours = useTodayTours(redesigned && !(meetings.isPending && meetings.isFetching), scheduleDay);
  const [handledMeetings, setHandledMeetings] = useState<ReadonlySet<string>>(() => new Set());
  const finishMeeting = useCallback((key: string, message: string) => {
    setHandledMeetings((handled) => new Set([...handled, key]));
    setNoticeAlert(false);
    setNotice(message);
  }, []);
  const meetingOutcomes = useMeetingOutcomes(meetings.data, meetingDay, handledMeetings);
  const quietFollowUps = snapshotQuiet(query.data);
  const meetingPreps = snapshotPreps(query.data);
  const incomplete = query.data && "grouped" in query.data ? query.data.incomplete : undefined;
  const queueKnown =
    query.isSuccess &&
    !query.isFetching &&
    !incomplete?.length &&
    meetings.isSuccess &&
    !meetings.isFetching &&
    !meetings.data.incomplete &&
    comingUpDates.loaded &&
    !comingUpDates.isError &&
    (!ownDesk || !desk.isPending);
  // Draw once the dashboard is known; later reads merge in place, and the latch keeps open reviews mounted.
  const settledOnce = useRef(false);
  if (!query.isPending) settledOnce.current = true;
  const settled = settledOnce.current;
  const scheduleRows = useMeetingRows(meetings.isError ? undefined : meetings.data, scheduleDay);
  useEffect(() => {
    if (!redesigned) return;
    const reads = liveReads(cache);
    const unmount = liveTileKeys.map(([key, keyForDay]) =>
      mountQuietLiveRefresh(
        document,
        key === queryKey[0] ? [key, "doc-turn"] : [key],
        HOME_QUIET_MS,
        async (notice, heardAt) => {
          const today = day(new Date());
          if (key === "home-tours" && (!notice || notice.topic === "day")) setMeetingDay(today);
          const filters = { queryKey: keyForDay?.(today) ?? [key], exact: true, type: "active" } as const;
          if (key === queryKey[0]) {
            if (!reads.shows(filters, heardAt)) snapshotGate.invalidate(snapshot?.store);
            if (inFlight.current.has("note")) return;
          }
          await reads.refresh(filters, heardAt);
        },
      ),
    );
    if (ownDesk)
      unmount.push(
        mountQuietLiveRefresh(document, ["home-inbox", "doc-turn"], HOME_QUIET_MS, async (_notice, heardAt) => {
          await Promise.all(
            [
              ["home-ranked-desk", actor],
              ["home-doc-strip", actor],
            ].map((key) => reads.refresh({ queryKey: key, exact: true, type: "active" }, heardAt)),
          );
        }),
      );
    return () => {
      for (const unsubscribe of unmount) unsubscribe();
      reads.stop();
    };
  }, [actor, cache, ownDesk, redesigned, snapshot, snapshotGate]);
  useEffect(() => {
    const host = document.getElementById("homeRoot");
    if (home && !query.isPending && host) markHomeReady(host);
  }, [home, query.isPending]);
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
  const [reviewing, setReviewing] = useState<InboxItem | null>(null);
  const [openedDraftId, setOpenedDraftId] = useState<string | null>(null);
  const filingDismiss = useRef<() => void>(null);
  const [canDeclineFiling, setCanDeclineFiling] = useState(false);
  const [reviewSender, setReviewSender] = useState<string | null>(null);
  type Selection = { card: string; id: string } | null;
  const ordinaryObjective = useState<Selection>(null);
  const focusObjective = useState<Selection>(null);
  const [reviewDisplay, setReviewDisplay] = useState<ReviewDisplay | null>(null);
  const editingReview = reviewDisplay?.editing;
  const [reviewRevision, setReviewRevision] = useState(0);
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
    selectAfterSave(kept ?? sibling ?? nextMove(live), kept);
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
      comingUpDates.rows,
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
  function nextMove(live: QueueMove[]) {
    return visit ? live[0] : leadMove(live, meetingDay)?.move;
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
    const review = await client.linkedReview.read(`reply_draft:${id}`);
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
  const reviewFocus = useRef<{
    opener: HTMLElement;
    tile: Element | null;
    preceding: Set<HTMLElement>;
    scrollY: number;
  }>(null);
  // Below three columns an opened item covers the screen, and Back returns to the list where it was.
  const stacked = useStacked();
  const covering = home && stacked;
  const [switchingBlocked, blockSwitching] = useState(false);
  const openedLink = useRef<string | null>(null);
  useLayoutEffect(() => {
    const focus = reviewFocus.current;
    if (redesigned || reviewing || !focus) return;
    const { opener, preceding } = focus;
    const tile = focus.tile?.isConnected ? focus.tile : null;
    const links = Array.from(tile?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) ?? []).filter(
      visibleRow,
    );
    const target = visibleRow(opener)
      ? opener
      : (links.find((link) => !preceding.has(link)) ??
        links.at(-1) ??
        Array.from(root.current?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) ?? []).find(
          visibleRow,
        ) ??
        tile?.querySelector<HTMLElement>("h2") ??
        root.current?.querySelector<HTMLElement>(".home-slice h2"));
    (target || root.current)?.focus({ preventScroll: true });
    if (covering) scrollTo({ top: focus.scrollY });
    reviewFocus.current = null;
  }, [reviewing, covering, redesigned]);
  const [selected, select] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState<Pending | null>(null);
  const busy = saving.has("card") || saving.has("note");
  function beginSave(save: Save) {
    const alone = !inFlight.current.size;
    inFlight.current.set(save, (inFlight.current.get(save) ?? 0) + 1);
    snapshotGate.writeStarted(snapshot?.store);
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
  const [notice, setNotice] = useState("");
  const [noticeAlert, setNoticeAlert] = useState(false);
  const [noteAttempt, setNoteAttempt] = useState<NoteAttempt>();
  const [refusedNotes, setRefusedNotes] = useState(() => new Map<string, RefusedNote>());
  const [savedNote, setSavedNote] = useState<string>();
  const [watchNote, setWatchNote] = useState<WatchForNote | null>(null);
  const showNotice = useCallback((text: string, alert = false) => {
    setSavedNote(undefined);
    setNoticeAlert(alert);
    setNotice(text);
  }, []);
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
    selectAfterSave(kept ?? sibling ?? nextMove(live), kept);
  }
  const [failures, setFailures] = useState<ItemResult[]>([]);
  const [undo, setUndo] = useState<Undo[]>([]);
  const automaticUndoKeys = useRef(new Map<string, string>());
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
  const [dropping, setDropping] = useState<{ item: InboxItem; opener: HTMLButtonElement } | null>(null);
  function saveCovers(item: InboxItem, change: Parameters<typeof coverCommand>[1]) {
    if (pending) return showNotice("Resolve or dismiss the previous request before starting another.");
    try {
      if (item.covers) void run({ request: coverCommand(item.covers, change), before: [item] });
    } catch (error) {
      showNotice(message(error), true);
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
      const result = await saveHomeStepItem(actor, item.action_id, id, item.action_version, completed);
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
  const [snooze, setSnooze] = useState<SnoozePreview | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const root = useRef<HTMLElement>(null);
  const gesture = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const host = root.current;
    if (!host || redesigned) return;
    let unbind: (() => void) | undefined;
    let gone = false;
    // The menu opens on a long press or right-click, never on first paint, so it loads after.
    void import("../card-quick-menu")
      .then(({ bindCardQuickMenu }) => {
        if (gone) return;
        unbind = bindCardQuickMenu(host, {
          card: "[data-inbox-row]",
          // An open review is for reading and copying.
          exclude: ".home-inline-review",
          // A row's title link covers the row, so a right-click there still opens the row's menu.
          rowLink: "[data-row-opens] > .inbox-copy > h3 > a",
          name: (row) => row.querySelector("h3")?.textContent ?? "",
          actions: (row) => {
            // Only the row's own buttons: an open review card has actions of its own.
            const buttons = Array.from(row.querySelectorAll<HTMLInputElement | HTMLButtonElement>(rowControls))
              .filter((button) => !button.disabled)
              .map((button) => ({
                label: button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
                control: button,
              }));
            const title = row.querySelector<HTMLElement>("h3 a");
            return buttons.length || !title ? buttons : [{ label: "Open", control: title }];
          },
          focusTarget: (row) =>
            row.querySelector<HTMLElement>("h3 a") ??
            Array.from(row.querySelectorAll<HTMLInputElement | HTMLButtonElement>(rowControls)).find(
              (button) => !button.disabled,
            ) ??
            null,
        });
      })
      .catch((error: unknown) => {
        if (!gone) reportAppFailure("Could not mount the Home quick menu.", error);
      });
    return () => {
      gone = true;
      unbind?.();
    };
  }, [redesigned]);
  useEffect(() => {
    mounted.current = true;
    let lastRefresh = -Infinity;
    const refresh = () => {
      if (home && engineHome) setMeetingDay(day(new Date()));
      if (
        !navigator.onLine ||
        document.visibilityState !== "visible" ||
        inFlight.current.size ||
        cache.getQueryState(queryKey)?.fetchStatus === "fetching" ||
        Date.now() - lastRefresh < 1000
      )
        return;
      lastRefresh = Date.now();
      void cache.invalidateQueries({ queryKey: ["home-marketing"] });
      void query.refetch({ cancelRefetch: false });
      if (redesigned) void meetings.refetch({ cancelRefetch: false });
    };
    const update = () => {
      setOnline(navigator.onLine);
      if (navigator.onLine) refresh();
    };
    // eslint-disable-next-line no-restricted-syntax -- At most one read per 1000ms only on focus; overlapping reads and writes suppress it.
    addEventListener("focus", refresh);
    // eslint-disable-next-line no-restricted-syntax -- At most one read per 1000ms only on visible return; hidden and offline views send none.
    document.addEventListener("visibilitychange", refresh);
    // eslint-disable-next-line no-restricted-syntax -- At most one read per 1000ms only on reconnect; never runs a mutation.
    addEventListener("online", update);
    addEventListener("offline", update);
    return () => {
      mounted.current = false;
      removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      removeEventListener("online", update);
      removeEventListener("offline", update);
    };
  }, [cache, engineHome, home, meetings.refetch, query.refetch, redesigned]);
  const undoNotice = useRef("");
  const toastUndo = useRef<(entry: Undo) => void>(() => {});
  const toast = useRef<HTMLElement | null>(null);
  function confirmSave(text: string, entry?: Undo) {
    setNotice("");
    toast.current = showToast(text, entry ? { onUndo: () => toastUndo.current(entry) } : {});
  }
  useEffect(() => {
    if (!undo.length) return;
    // eslint-disable-next-line no-restricted-syntax -- One Undo window, restarted by each save and cleared on unmount.
    const timer = window.setTimeout(() => {
      setUndo([]);
      setNotice((current) => (current === undoNotice.current ? "" : current));
    }, UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undo]);
  useEffect(() => {
    if (!home || !engineHome) return;
    let timer: number;
    function updateDay() {
      tickMinute((n) => n + 1);
      setMeetingDay(day(new Date()));
      // Central midnight falls on a UTC minute boundary, even across DST.
      // eslint-disable-next-line no-restricted-syntax -- One local clock timer, cleared on leaving Home.
      timer = window.setTimeout(updateDay, 60_000 - (Date.now() % 60_000));
    }
    updateDay();
    return () => window.clearTimeout(timer);
  }, [engineHome, home]);
  const snoozeOpener = useRef<HTMLElement | null>(null);
  const [snoozeCancelled, setSnoozeCancelled] = useState(0);
  function openSnooze(items: readonly InboxItem[]) {
    if (inFlight.current.size || pending) return;
    setSnooze({ items, error: "" });
  }
  function cancelSnooze() {
    setSnooze(null);
    setSnoozeCancelled((value) => value + 1);
  }
  useLayoutEffect(() => {
    if (snoozeCancelled) snoozeOpener.current?.focus();
  }, [snoozeCancelled]);
  const [focusTargets, setFocusTargets] = useState<{ preferred: string[] | "list" } | null>(null);
  function focusRow(preferred: string[] | "list" = []) {
    setFocusTargets({ preferred });
  }
  useLayoutEffect(() => {
    if (!focusTargets) return;
    const links = Array.from(root.current?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) || []).filter(
      visibleRow,
    );
    const { preferred } = focusTargets;
    const row =
      preferred === "list"
        ? undefined
        : (preferred
            .map((id) => links.find((node) => node.closest<HTMLElement>("[data-inbox-row]")?.dataset.inboxRow === id))
            .find(Boolean) ?? links[0]);
    const target =
      row ??
      root.current?.querySelector<HTMLElement>(".vendor-band h2, .home-queue h2, .home-slice h2") ??
      document.querySelector<HTMLElement>("#inboxCommands button") ??
      root.current;
    target?.focus();
    target?.scrollIntoView({ block: "center" });
  }, [focusTargets]);
  async function finishMotion(itemId: string | undefined) {
    const row = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-inbox-row]") ?? []).find(
      (node) => node.dataset.inboxRow === itemId,
    );
    const primary = root.current?.querySelector<HTMLElement>(".home-focus-host [data-pane-primary]");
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
        ?.animate(
          [{ strokeDashoffset: "24" }, { strokeDashoffset: "0", offset: 160 / 900 }, { strokeDashoffset: "0" }],
          { duration: 900, fill: "forwards" },
        ).finished;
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
  function rowNeighbours(id: string) {
    const visible = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-inbox-row]") || [])
      .filter(visibleRow)
      .map((node) => node.dataset.inboxRow || "");
    const index = visible.indexOf(id);
    return [...visible.slice(index + 1), ...visible.slice(0, index).reverse(), ...visible.slice(index, index + 1)];
  }
  async function confirmDrop(saved: InboxItem, target: Extract<Command, { action: "drop" }>["target"]) {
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
  async function run(operation: Pending) {
    if (inFlight.current.size) return;
    setPending(operation);
    if (!navigator.onLine) {
      showNotice("Offline. No change was sent. Reconnect and retry the same request.", true);
      return;
    }
    const neighbours = rowNeighbours(operation.before[0]?.item_id || "");
    const cancelled = beginSave("card");
    showNotice("Waiting for server confirmation…");
    try {
      await cancelled;
      if (!mounted.current) return;
      const target = operation.request.action === "drop" ? operation.request.target : null;
      const retireDrop = redesigned && target && ["card", "step", "mark", "suggestions"].includes(target.kind);
      const known = cache.getQueryData<InboxSnapshot>(queryKey);
      const readback =
        retireDrop && known
          ? async () => known
          : operation.before.some((item) => item.knowledgeReviewUrl)
            ? async () => {
                const { data } = await query.refetch({ throwOnError: true });
                if (!data) throw Error("Inbox unavailable. Refresh to check your change.");
                return data;
              }
            : undefined;
      const results = await client.run(operation.request, readback);
      if (!mounted.current) return;
      const savedDrop = retireDrop && target && operation.before[0];
      if (target && savedDrop && results.some((result) => result.ok)) {
        await confirmDrop(savedDrop, target);
        return;
      }
      if (operation.request.action === "cover") {
        const saved = results.filter((result) => result.ok).length;
        const snapshot = results.find((result) => result.snapshot)?.snapshot;
        if (snapshot) await updateAfterSave(snapshot);
        else await query.refetch();
        if (!mounted.current) return;
        setFailures([]);
        setUndo([]);
        if (saved === results.length) {
          if (reviewing && operation.before.some((item) => item.item_id === reviewing.item_id)) moveOn(reviewing);
          // No Undo: it could restore only some of the covered steps.
          confirmSave(savedMessage(savedLabel(operation.request), operation.before));
          setPending(null);
        } else showNotice(coverFailure(operation.request.covers, results), true);
        if (!redesigned || saved !== results.length) focusRow(neighbours);
        return;
      }
      const successes = results.filter((result) => result.ok);
      if (successes.length && operation.request.action === "drop")
        for (const item of operation.before) drafts.dropReason(item.item_id)?.write("");
      if (successes.length && operation.request.action === "drop" && operation.request.target.kind === "draft")
        drafts.engine.write(operation.request.target.id, null);
      const saved = successes.flatMap((result) => (result.item ? [result.item] : []));
      const changed = results.flatMap((result) => (!result.ok && result.current_item ? [result.current_item] : []));
      const updates = [...saved, ...changed];
      const failed = results.filter((result) => !result.ok && !result.current_item);
      if (
        redesigned &&
        successes.length &&
        (operation.request.action === "done" || operation.request.action === "complete")
      )
        await finishMotion(operation.before[0]?.item_id);
      await updateAfterSave(results.find((result) => result.snapshot)?.snapshot, updates);
      if (!mounted.current) return;
      if (reviewing && successes.some((result) => result.item_id === reviewing.item_id)) moveOn(reviewing);
      setFailures(failed);
      select(new Set(failed.map((result) => result.item_id)));
      const fresh = operation.undoing
        ? []
        : results.flatMap<Undo>((result) => {
            if (!result.ok) return [];
            const { item, undo } = result;
            const previous = operation.before.find((before) => before.item_id === result.item_id);
            if (undo && previous)
              return [{ mark: undo, items: [{ ...(item ?? previous), base_version: undo.base_version }] }];
            if (!item || operation.request.action === "drop") return [];
            if (operation.request.action === "complete")
              return result.receipt && (home || !item.undo_completion)
                ? [{ action: "reopen", items: [item], receipt: result.receipt }]
                : [];
            return previous
              ? [
                  {
                    action:
                      previous.disposition === "settled"
                        ? "settle"
                        : previous.disposition === "snoozed"
                          ? "snooze"
                          : "unsettle",
                    items: [item],
                    ...(previous.snoozed_until ? { until: previous.snoozed_until } : {}),
                  },
                ]
              : [];
          });
      const settled = successes.length > 0 && !failed.length && !changed.length;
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
      if ((successes.length || changed.length) && !operation.undoing) {
        setUndo((entries) => [
          ...entries.filter(
            (entry) =>
              !results.some((result) => result.ok && result.item_id === entry.items[0]?.item_id) &&
              !changed.some((item) => item.item_id === entry.items[0]?.item_id),
          ),
          ...fresh,
        ]);
      }
      const completion =
        operation.request.action === "complete" ? saved.map((item) => `Marked done: ${item.title}.`).join(" ") : "";
      const outcome =
        operation.request.action === "drop" && successes.length
          ? "Dropped."
          : `${completion} ${successes.length + changed.length} confirmed. ${changed.length ? `${changed.length} changed again after confirmation. Showing the latest state. Undo is unavailable for those cards. ` : ""}${failed.length ? `${failed.length} failed or uncertain. Kept for review.` : successes.length ? (operation.undoing ? "Undone." : "You can undo this change.") : ""}`;
      showNotice(outcome, failed.length > 0);
      if (outcome.endsWith("You can undo this change.")) undoNotice.current = outcome;
      if (!failed.length) setPending(null);
      focusRow(operation.undoing ? operation.before.map((item) => item.item_id) : neighbours);
    } catch (error) {
      if (!mounted.current) return;
      const code =
        error &&
        typeof error === "object" &&
        "payload" in error &&
        error.payload &&
        typeof error.payload === "object" &&
        "error" in error.payload
          ? error.payload.error
          : null;
      if (
        operation.request.action === "drop" &&
        operation.request.target.kind === "card" &&
        code === "version_conflict"
      ) {
        setPending(null);
        showNotice("This card changed. Refreshing your inbox.", true);
        const fresh = await query.refetch();
        const saved = operation.before[0];
        if (saved && fresh.data && chosenItem && cardKey(chosenItem) === cardKey(saved)) {
          const rows = dashboardCards(fresh.data.items, meetingDay);
          advanceMove(saved, fresh.data, rows);
          setReviewRevision((revision) => revision + 1);
        }
        return;
      }
      if (
        typeof code === "string" &&
        [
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
        ].includes(code)
      ) {
        setPending(null);
        if (code === "home_routing_changed") {
          showNotice("Home changed. Refreshing your inbox.", true);
        } else if (code === "open_step_exists") {
          showNotice(openStepRefusal, true);
        } else if (code === "invalid_field_value" && operation.request.action === "drop") {
          showNotice("This card can't be dropped. Nothing was saved.", true);
        } else if (
          ("engine_marks" in operation.request && operation.request.engine_marks) ||
          operation.request.action === "drop"
        ) {
          showNotice(
            code === "invalid_snooze_time"
              ? "That snooze time has passed. Choose a new time."
              : "This card changed. Refreshing your inbox. Your change was not saved.",
            true,
          );
        } else {
          showNotice(`This task changed. ${inboxRefusal(code)} Nothing was overwritten.`, true);
        }
        void query.refetch();
        focusRow(code === "invalid_field_value" ? [operation.before[0]?.item_id ?? ""] : neighbours);
      } else
        showNotice(
          operation.request.action === "drop" && operation.request.target.kind === "card"
            ? "Drop outcome unconfirmed."
            : `Result uncertain. ${typeof code === "string" ? inboxRefusal(code) : message(error)} Retry the same request.`,
          true,
        );
    } finally {
      endSave("card");
    }
  }
  function act(
    action: Action | "complete" | "reopen",
    items: readonly InboxItem[],
    until?: string,
    undoing = false,
    receipt?: TaskReceipt,
  ) {
    if (pending) {
      showNotice("Resolve or dismiss the previous request before starting another.");
      return;
    }
    const first = items[0];
    if (!first) return;
    try {
      void run({
        request:
          action === "complete" || action === "reopen"
            ? taskCommand(action, first, receipt)
            : command(action, items, until),
        before: items,
        ...(undoing ? { undoing: true as const } : {}),
      });
    } catch (error) {
      showNotice(message(error), true);
    }
  }
  const dashboardItems = useMemo(
    () => currentInboxItems(query.data?.items ?? EMPTY_ITEMS, new Set(older?.map((item) => item.id))),
    [query.data, older],
  );
  async function clearOlderSuggestions() {
    if (!older?.length || readOnly || !online || inFlight.current.size) return;
    await beginSave("card");
    try {
      const fresh = await inboxRank.refetch({ throwOnError: true });
      const versions = new Map(fresh.data?.older_suggestions.map((item) => [item.id, item.routing_revision]));
      const matching = older.filter((item) => versions.get(item.id) === item.routing_revision);
      const receipts = await Promise.allSettled(matching.map((item) => client.dismissSuggestion(item)));
      const cleared = receipts.filter((result) => result.status === "fulfilled").length;
      const remaining = older.length - cleared;
      await Promise.all([query.refetch({ throwOnError: true }), inboxRank.refetch({ throwOnError: true })]);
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
  // Until the next attention sweep the same conversation can still show only the incoming suggestion.
  const heldReply =
    openedDraftId &&
    reviewing &&
    draftReference(reviewing)?.id === openedDraftId &&
    !dashboardItems.some((row) => draftReference(row)?.id === openedDraftId)
      ? reviewing
      : null;
  if (openedDraftId && !heldReply) setOpenedDraftId(null);
  const items = useMemo(
    () =>
      heldReply ? [...dashboardItems.filter((row) => cardKey(row) !== cardKey(heldReply)), heldReply] : dashboardItems,
    [dashboardItems, heldReply],
  );
  const today = day(new Date(query.dataUpdatedAt || Date.now()));
  const pinnedTile = reviewing && tileOf(reviewing);
  const tiles = useMemo(() => {
    const placed = dashboardCards(items, today);
    for (const tile of ["reminders", "inbox", "waiting"] as const)
      if (!redesigned && reviewing && tile !== pinnedTile)
        placed[tile] = placed[tile].filter((item) => cardKey(item) !== cardKey(reviewing));
    return placed;
  }, [items, today, reviewing, pinnedTile, redesigned]);
  const decisionRead = query.data && "grouped" in query.data && !query.isError ? query.data.deal_decisions : null;
  const workbench = useMemo(
    () => decisionQueue(tiles, redesigned ? decisionRead : undefined),
    [tiles, decisionRead, redesigned],
  );
  const docNotes = snapshotNotes(query.data);
  const directionFor = (target: HomeDocNoteTarget | undefined) =>
    target &&
    docNotes?.directions.find((direction) => homeDocTargetKey(direction.target) === homeDocTargetKey(target))?.text;
  const workTiles = useMemo(() => subtractHomeNotes(workbench.tiles, docNotes?.cleared), [workbench.tiles, docNotes]);
  const decisionCoverage = workbench.decisions.length > 0 || !!decisionRead?.withdrawn.length;
  const pinnedReminder = !redesigned && pinnedTile === "reminders" && !reviewing?.covered_by_meeting ? reviewing : null;
  const drawn = {
    reminders: useTileRows(workTiles.reminders, pinnedReminder, true),
    inbox: useTileRows(workTiles.inbox, !redesigned && pinnedTile === "inbox" ? reviewing : null),
    waiting: useTileRows(workTiles.waiting, !redesigned && pinnedTile === "waiting" ? reviewing : null),
  };
  const homeLoaded = query.data != null;
  const moves = queueMoves(
    drawn,
    comingUpDates.rows,
    meetingOutcomes,
    quietFollowUps,
    meetingDay,
    partner,
    meetingPreps,
    snapshotWarmReplies(query.data),
    workbench.decisions,
    redesigned && homeLoaded ? dashboardWeek(meetingDay) : undefined,
    docNotes?.cleared,
  );
  const writable = redesigned && !readOnly && actor && !new URLSearchParams(route.search).has("cover") ? actor : null;
  const now = Date.now();
  const focus = useVendorFocus({
    actor: writable,
    now,
    updated: settled ? (cache.getQueryState(queryKey)?.dataUpdateCount ?? 0) : 0,
    blocked: !!(
      saving.size ||
      pending ||
      editingReview ||
      switchingBlocked ||
      dropping ||
      snooze ||
      outreach.busy ||
      outreach.edit ||
      noteAttempt ||
      sheetOpen ||
      watchNote
    ),
    direct: !!item_id,
    announce: showNotice,
    switchView() {
      const queue = workspace.current?.querySelector(".home-queue");
      if (!visit) savedScroll.current = queue?.scrollTop ?? 0;
      setSheetOpen(false);
      setWatchNote(null);
      setReviewing(null);
      sheetOpener.current = null;
      if (!outreach.edit) outreach.pick(null);
    },
  });
  const visit = focus.visit;
  const active = !!visit;
  const [pickedObjective, pickObjective] = active ? focusObjective : ordinaryObjective;
  const moveId = active ? vendorId : homeId;
  const setMoveId = active ? setVendorId : setHomeId;
  const projection = visit && tuesday.project(moves, visit.read, visit.depth);
  const urgent =
    query.isError || decisionRead === null || workbench.stale ? null : active ? urgentMailCount(tiles.inbox, moves) : 0;
  useLayoutEffect(() => {
    const queue = workspace.current?.querySelector(".home-queue");
    if (queue) queue.scrollTop = active ? 0 : savedScroll.current;
  }, [active]);
  const leadsOnly = !active && filter === "leads";
  const showOutreach = active || filter === "all" || leadsOnly;
  const visibleMoves =
    projection?.rows ?? (filter === "leads" ? [] : moves.filter((move) => moveMatches(move, filter)));
  const emptyText = {
    all: "No open moves",
    email: "No open email moves",
    tasks: "No open tasks",
    leads: "No outreach drafts ready.",
  }[filter];
  const deskRows =
    !active && desk.data?.ranked.length ? rankedDeskRows(moves, desk.data.ready, desk.data.ranked) : null;
  const rankedVisible = deskRows?.filter((row) => deskRowMatches(row, filter));
  const groupedDesk = useMemo(() => (rankedVisible ? groupDeskRows(rankedVisible) : null), [rankedVisible]);
  const groupedMoves = useMemo(() => {
    if (active || rankedVisible) return null;
    const ordered = moveGroups.flatMap((bucket) => {
      const rows = visibleMoves.filter((move) => move.group === bucket);
      const lead = bucket === "Today" ? leadMove(rows, meetingDay)?.move : undefined;
      return lead ? [lead, ...rows.filter((move) => move !== lead)] : rows;
    });
    return groupQueueMoves(ordered);
  }, [active, rankedVisible, visibleMoves, meetingDay]);
  const selectedDesk = rankedVisible?.find(({ id }) => id === moveId) ?? (staleWork?.id === moveId ? staleWork : null);
  const selectedMove = (active && focus.review?.move) || visibleMoves.find(({ id }) => id === moveId);
  const chosenDesk = selectedDesk ?? (!selectedMove && rankedVisible?.[0]?.rank ? rankedVisible[0] : null);
  const chosenWork =
    chosenDesk?.kind === "doc_work"
      ? (chosenDesk.work ?? (staleWork?.id === chosenDesk.id ? staleWork.work : undefined))
      : undefined;
  const chosenMove =
    chosenDesk?.kind === "move" ? chosenDesk.move : chosenDesk ? undefined : (selectedMove ?? nextMove(visibleMoves));
  const rankLead = deskRows?.[0]?.rank;
  const [recoverable] = useState(() => new Map<string, DraftText>());
  const [emailEdits] = useState(() => new Map<string, PaneEdits & { email: EmailMemory }>());
  const homeEdits = useRef<PaneEdits>({});
  const vendorEdits = useRef<PaneEdits>({});
  const edits = active ? vendorEdits : homeEdits;
  const noteSelection = useRef("");
  const selectedNoteSource = watchNote
    ? [watchNote.id, watchNote.version]
    : chosenMove?.kind === "item"
      ? [chosenMove.id, chosenMove.item.base_version, pickedObjective?.id, reviewDisplay?.suggestionEdit]
      : chosenMove && moveNoteTarget(chosenMove);
  const selection = JSON.stringify([selectedNoteSource, active, filter, sheetOpen]);
  noteSelection.current = selection;
  const briefingMoves =
    query.data && !query.isError
      ? moves.filter(
          (move) => !(meetings.isError && move.kind === "meeting") && !(comingUpDates.isError && move.kind === "date"),
        )
      : undefined;
  const queue = redesigned
    ? visibleMoves.flatMap((move) => (move.kind === "item" ? [move.item] : []))
    : reviewing
      ? drawn[tileOf(reviewing)]
      : [];
  const chosenItem = chosenMove?.kind === "item" ? chosenMove.item : null;
  const refreshDecisions = () => query.refetch();
  const coveredWatchIds = workbench.coveredWatchIds;
  const paneShown = !phone || sheetOpen;
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const host = workspace.current;
    if (!phone || !sheetOpen || !viewport || !host) return;
    const resize = () => {
      const inset = viewport.scale === 1 ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
      host.style.setProperty("--home-note-keyboard-inset", `${inset}px`);
    };
    resize();
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", resize);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", resize);
      host.style.removeProperty("--home-note-keyboard-inset");
    };
  }, [phone, sheetOpen]);
  useLayoutEffect(() => {
    const id = chosenDesk?.id ?? chosenMove?.id;
    if (redesigned && settled && paneShown && id && !moveId) setMoveId(id);
  }, [chosenDesk, chosenMove, moveId, paneShown, redesigned, settled, setMoveId]);
  useLayoutEffect(() => {
    if (!redesigned || (phone && !sheetOpen) || saving.size) return;
    const item = chosenItem;
    setReviewing((current) => {
      if (!item || !current || cardKey(current) !== cardKey(item)) return item;
      const basis = (row: InboxItem) =>
        JSON.stringify([row.item_id, row.base_version, draftReference(row), cardObjectives(row)]);
      return basis(item) === basis(current) ? current : item;
    });
  }, [chosenItem, phone, redesigned, saving, sheetOpen]);
  function position(open: InboxItem) {
    const at = queue.findIndex((item) => cardKey(item) === cardKey(open));
    if (at < 0) return undefined;
    const next = queue[at + 1] ?? (at > 0 ? queue[0] : undefined);
    return { at: at + 1, of: queue.length, next: next && !openingLocked ? () => setReviewing(next) : undefined };
  }
  const finishedElsewhere =
    home &&
    reviewing !== null &&
    !items.some(
      (item) =>
        (redesigned ? cardKey(item) === cardKey(reviewing) : item.item_id === reviewing.item_id) &&
        !["done", "settled"].includes(item.section),
    );
  const availableUndo = undo.filter((entry) => undoable(entry, items));
  function undoChange(previous: Undo) {
    setUndo((entries) => entries.filter((entry) => entry !== previous));
    const change = "mark" in previous ? restoreMark(previous.mark) : previous;
    act(change.action, previous.items, change.until, true, "receipt" in change ? change.receipt : undefined);
  }
  // Like the top-notice Undo, the toast's waits while another save is in flight or unresolved.
  const undoLocked = saving.size > 0 || !!pending;
  useEffect(() => {
    const button = toast.current?.querySelector<HTMLButtonElement>(".receipt-undo");
    if (button) button.disabled = undoLocked;
  });
  toastUndo.current = (entry) =>
    undoable(entry, items)
      ? undoChange(entry)
      : showNotice("This card changed after the save. Undo is unavailable; nothing was changed.", true);
  const exactLinked =
    redesigned && item_id?.startsWith("suggestion:")
      ? workTiles.inbox.find((item) => proposalIds(item).includes(item_id.slice("suggestion:".length)))
      : undefined;
  const placed = shelves(items, item_id);
  if (exactLinked) placed.current = exactLinked;
  const SHELF_LABELS = {
    working: "Dr. CRE is working",
    held: "Held",
    done: "Done",
    snoozed: "Snoozed",
    settled: "Settled",
  } as const;
  const visibleShelves = (["working", "held", "done", "snoozed", "settled"] as const).filter(
    (shelf) => shelf !== "settled" || !query.data?.engine_marks,
  );
  const picked = items.filter((item) => selected.has(item.item_id) && canSnooze(item));
  const openingLocked =
    (active && focus.saving) ||
    saving.size > 0 ||
    !!pending ||
    switchingBlocked ||
    !!dropping ||
    !!snooze ||
    editingReview === "decision";
  const { drafts: outreachDrafts, pick: pickOutreach, picked: pickedOutreach } = outreach;
  const outreachDraftCount = outreachDrafts.length;
  const queueRows = deskRows ?? moves.map((move) => ({ id: move.id, kind: "move" as const, move }));
  const filterCount = (value: MoveFilter | "leads") =>
    queueCount(queueRows, value, outreachDraftCount, callList.length);
  // Home's badge, tab title, Doc's read and All tab share one count of visible rows; standalone Inbox matches its visible list.
  const homeCount = home ? (settled ? filterCount("all") : undefined) : inboxRanking ? placed.inbox.length : undefined;
  useEffect(() => {
    if (homeCount !== undefined) document.dispatchEvent(new CustomEvent("doctorcre:home-count", { detail: homeCount }));
  }, [homeCount]);
  useHomeTabBadge(home, homeCount ?? null);
  const firstDraftId = outreachDrafts[0]?.enrollment_id;
  const hasOutreach = showOutreach && (outreachDraftCount > 0 || !!outreach.confirmed);
  const showEmpty =
    !hasOutreach &&
    (leadsOnly ? !callList.length : !chosenMove && !rankedVisible?.length && queueKnown && !desk.data?.ready.length);
  useLayoutEffect(() => {
    if (leadsOnly && !phone && !openingLocked && !pickedOutreach && firstDraftId) pickOutreach(firstDraftId);
  }, [firstDraftId, leadsOnly, openingLocked, phone, pickOutreach, pickedOutreach]);
  const clearReview = focus.setReview;
  const closeSheet = useCallback(() => {
    clearReview(undefined);
    setWatchNote(null);
    setSheetOpen(false);
    setReviewing(null);
  }, [clearReview]);
  if (redesigned && moveId && !selectedMove && !selectedDesk && !saving.size) {
    const prior = lastGroup.current;
    const nextInDesk =
      prior && groupedDesk
        ? (() => {
            const match = groupedDesk.find((group) => group.key === prior.key);
            return match ? nextMemberInGroup(prior.ids, prior.activeId, match.rows) : undefined;
          })()
        : undefined;
    const nextInMoves =
      prior && !groupedDesk && groupedMoves
        ? (() => {
            const match = groupedMoves.find((group) => group.key === prior.key);
            return match ? nextMemberInGroup(prior.ids, prior.activeId, match.moves) : undefined;
          })()
        : undefined;
    const nextGroupMember = nextInDesk ?? nextInMoves;
    if (nextGroupMember) {
      setMoveId(nextGroupMember.id);
      const nextItem =
        "kind" in nextGroupMember && nextGroupMember.kind === "move"
          ? nextGroupMember.move.kind === "item"
            ? nextGroupMember.move.item
            : null
          : "kind" in nextGroupMember && nextGroupMember.kind === "item"
            ? nextGroupMember.item
            : null;
      setReviewing(nextItem);
    } else {
      setMoveId(null);
      if (sheetOpen && !chosenMove && !watchNote && !(showOutreach && pickedOutreach)) {
        closeSheet();
        if (active) focusRow("list");
      }
    }
  }
  useLayoutEffect(() => {
    if (sheetOpen || !sheetOpener.current) return;
    const opener = sheetOpener.current;
    sheetOpener.current = null;
    if (opener.isConnected) opener.focus();
  }, [sheetOpen]);
  const openCard = useCallback(
    (item: InboxItem, opener: HTMLElement | null, moveKey = cardKey(item)) => {
      if (redesigned) {
        setMoveId(moveKey);
        if (phone) {
          sheetOpener.current = opener;
          setSheetOpen(true);
        }
      } else if (opener) {
        const tile = opener.closest(".home-slice");
        const links = Array.from(tile?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) ?? []);
        const index = links.findIndex(
          (link) => link.closest("[data-inbox-row]") === opener.closest("[data-inbox-row]"),
        );
        reviewFocus.current = { opener, tile, preceding: new Set(links.slice(0, Math.max(0, index))), scrollY };
      }
      setReviewing(item);
    },
    [phone, redesigned, setMoveId],
  );
  useLayoutEffect(() => {
    const item = placed.current;
    if (!home || !item?.engine_marks || openingLocked || openedLink.current === route.key) return;
    const opener = root.current?.querySelector<HTMLElement>(`[data-current="true"] ${cardTitle}`);
    if (!opener && !redesigned) return;
    openedLink.current = route.key;
    const filing = visibleMoves.find(
      (move) =>
        move.kind === "item" &&
        cardKey(move.item) === cardKey(item) &&
        `suggestion:${move.filingObjective}` === item_id,
    );
    const linkedObjective = item_id?.split(":")[1];
    pickObjective(linkedObjective ? { card: filing?.id ?? cardKey(item), id: linkedObjective } : null);
    openCard(item, opener ?? root.current, filing?.id);
  }, [home, item_id, openCard, openingLocked, placed.current, redesigned, route.key, visibleMoves, pickObjective]);
  function reviewClientFor(item: InboxItem | null) {
    return item && (hasEngineReview(item) || (item.review_reference && item.source_state === "needs_attention"))
      ? client.review
      : undefined;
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
  function objectivesFor(item: InboxItem) {
    const objectives = cardObjectives(item);
    const draft = draftReference(item);
    const anchor = item.item_id.startsWith("suggestion:") ? item.source_id : null;
    const delivery = draft && (draft.status !== "pending" || draft.delivery) ? draft.id : null;
    const move = chosenMove?.kind === "item" && cardKey(chosenMove.item) === cardKey(item) ? chosenMove : null;
    const choice =
      pickedObjective?.card === (move?.id ?? cardKey(item))
        ? pickedObjective.id
        : (move?.filingObjective ?? anchor ?? delivery);
    const selected = choice && choice === delivery ? undefined : selectObjective(objectives, choice, anchor);
    return { objectives, selected, delivery };
  }
  function taskButtons(item: InboxItem) {
    const target = redesigned ? homeDropTarget(item) : dropTarget(item);
    const snoozeButton = canSnooze(item) && (
      <button
        type="button"
        className={redesigned ? "v2-btn v2-btn--secondary" : undefined}
        data-home-snooze={redesigned ? "" : undefined}
        disabled={redesigned ? openingLocked || !online : busy}
        onClick={(event) => {
          event.stopPropagation();
          snoozeOpener.current =
            quickOpener(event.currentTarget) ?? focusedInRow(event.currentTarget) ?? event.currentTarget;
          openSnooze([item]);
        }}
      >
        Snooze
      </button>
    );
    const dropButton = target && (
      <button
        type="button"
        className={redesigned ? "v2-btn v2-btn--secondary" : undefined}
        disabled={openingLocked || !online || (redesigned && !!editingReview)}
        onClick={(event) => {
          event.stopPropagation();
          if (redesigned) submitDrop(item, "", target);
          else setDropping({ item, opener: quickOpener(event.currentTarget) ?? event.currentTarget });
        }}
      >
        Drop
      </button>
    );
    return { snoozeButton, dropButton };
  }
  function renderRow(item: InboxItem, options: InboxRowOptions = {}) {
    const { renderReviewOnly = false, actionsOnly = false } = options;
    if (home && reviewing && cardKey(reviewing) === cardKey(item))
      item = reviewing.checklist
        ? (items.find((current) => cardKey(current) === cardKey(reviewing)) ?? reviewing)
        : reviewing;
    const covered = item.covers && coveredNames(item.covers);
    const primary =
      item.disposition === "settled" ? "Show in inbox" : item.disposition === "snoozed" ? "Wake" : "Hide from inbox";
    const markAction = item.engine_marks ? "unsnooze" : item.disposition === "inbox" ? "settle" : "unsettle";
    const snoozable = canSnooze(item);
    const waitingCard = isWaitingCard(item);
    const wakeable =
      home && item.disposition !== "snoozed"
        ? false
        : item.engine_marks
          ? item.section === "snoozed" && markTarget(item.item_id)
          : item.source_state !== "working";
    const tourDone = item.engine_marks && item.home_mark_drop && item.kind_label === "Tour feedback" && snoozable;
    const completable =
      item.action_id !== null &&
      item.source_state === "needs_attention" &&
      (!item.engine_marks || item.section === "inbox");
    const { snoozeButton, dropButton } = taskButtons(item);
    const reopenable = item.engine_marks && item.section === "done" && item.undo_completion && item.action_id;
    const reviewLabel =
      item.engine_marks && item.section === "inbox" && hasEngineReview(item)
        ? item.kind_label === "Reply draft"
          ? "Review reply"
          : item.kind_label === "Call" || item.kind_label === "Suggestion"
            ? "Review suggestions"
            : null
        : null;
    const presentation = item.presentation;
    const namedAction = presentation?.primaryAction;
    const feedbackReview = namedAction === "Review feedback";
    const open = reviewing?.item_id === item.item_id;
    const decisionClass = `inbox-primary v2-btn ${item_id === item.item_id || selected.has(item.item_id) ? "v2-btn--primary" : "v2-btn--secondary"}`;
    const checklist = item.checklist && (
      <StepChecklist
        checklist={item.checklist}
        disabled={waitingCard || busy || !!pending || !online || item.source_state !== "needs_attention" || !actor}
        change={(id, completed) => void changeStepItem(item, id, completed)}
      />
    );
    const reviewClient = reviewClientFor(reviewing);
    const activity =
      item.engine_marks && "source_activity" in item && object(item.source_activity) ? item.source_activity : null;
    const activityAt =
      typeof activity?.happened_at === "string" && Number.isFinite(Date.parse(activity.happened_at))
        ? activity.happened_at
        : null;
    const callAt = item.source_type === "capture_post_call_action" && activity?.kind === "call" ? activityAt : null;
    const emailAt =
      item.source_type === "email_proposal" && item.section !== "done" && activity?.kind === "email"
        ? activityAt
        : null;
    const callContact = typeof activity?.contact === "string" ? activity.contact.trim() : "";
    const deal = item.deal_id ? `/deals?deal=${encodeURIComponent(item.deal_id)}` : null;
    const recordedSource = recordRoutes.source(item);
    const checklistUrl = namedAction === "Open checklist item" ? recordRoutes.checklist(item) : null;
    const directUrl =
      item.knowledgeReviewUrl ??
      (home ? null : (checklistUrl ?? (isEngineStep(item) && !isDoneStep(item) ? recordedSource : null)));
    const canOpen = home || Boolean(presentation) || isDoneStep(item) || !isEngineStep(item) || directUrl !== null;
    function openDetails(opener: HTMLElement) {
      if (directUrl) location.assign(directUrl);
      else openCard(item, opener);
    }
    const recordedUrl = recordedSource ? new URL(recordedSource, "https://doctorcre.invalid") : null;
    const opensEditor = recordedUrl?.searchParams.get("focus") === "next-step" && !recordedUrl.searchParams.get("step");
    const source =
      checklistUrl ?? (isDoneStep(item) && isEngineStep(item) && opensEditor ? null : recordedSource) ?? deal;
    const sourcePage = source ? recordPages.get(new URL(source, "https://doctorcre.invalid").pathname) : null;
    const namedRecord = sourcePage === "deal" || sourcePage === "client" || sourcePage === "contact";
    const due = item.due_on && <time dateTime={item.due_on}>{cardDate.format(new Date(item.due_on))}</time>;
    const daysLate = home
      ? (item.days_late ?? 0)
      : item.section === "inbox" && item.action_id && item.engine_marks
        ? (item.days_late ?? lateDays(item.due_on, today))
        : 0;
    const dueCaption = daysLate ? `${daysLate} day${daysLate === 1 ? "" : "s"} late` : due && <>Due {due}</>;
    const delivery = draftDelivery(item);
    const reviewCue = draftRequiresReview(item) ? "Review reply again" : null;
    const cue = home && !delivery && !reviewCue ? homeCardCue(item) : null;
    const deliveryMark = delivery && <SendOutcomeBadge outcome={delivery.outcome} />;
    const legacyFailedReply =
      !item.engine_marks && item.source_type === "email_proposal" && item.source_state === "failed";
    const detail =
      snoozeLabel(item) ||
      reviewCue ||
      draftCardStatus(item) ||
      (item.section === "done" || (!item.engine_marks && item.auto_settled)
        ? completionLabel(item)
        : item.disposition === "settled"
          ? "Hidden from inbox by you"
          : item.source_state === "working"
            ? (home || item.section !== "working") && "Dr. CRE is working."
            : item.source_state === "done"
              ? completionLabel(item)
              : item.source_state === "failed"
                ? home && !presentation && !legacyFailedReply && "Open the card to review the failed action."
                : home && !item.engine_marks && "Ready for your attention");
    const waitingOn =
      item.waiting_reason ??
      (item.waiting_on &&
        [
          item.waiting_on.identity.display_name && `Waiting for ${item.waiting_on.identity.display_name}`,
          item.waiting_on.reason,
        ]
          .filter(Boolean)
          .join(" · "));
    const returns =
      item.returns_at && !item.hold_until && !item.snoozed_until
        ? `Returns ${snoozeDate.format(new Date(item.returns_at))}`
        : null;
    const hold = holdLabel(item);
    const statusMark =
      deliveryMark ||
      (!item.engine_marks && item.source_state === "failed" && <span className="inbox-failed">Failed</span>);
    const statusDetail = [
      delivery?.failure_reason,
      waitingOn,
      detail,
      returns,
      hold || (item.section === "held" && "On hold"),
    ]
      .filter(Boolean)
      .join(" · ");
    const propertyFeedback =
      feedbackReview &&
      source &&
      sourcePage === "deal" &&
      new URL(source, "https://doctorcre.invalid").searchParams.has("property");
    const linkedRecord = source && (
      <a className="inbox-source" href={source}>
        {propertyFeedback
          ? "Open property"
          : sourcePage === "call"
            ? "Call summary"
            : (namedRecord && item.context_label) || `Open ${sourcePage}`}
      </a>
    );
    const compactCall = redesigned && !reviewClient && activity?.kind === "call";
    const quote = typeof activity?.quote === "string" ? sourceExcerptText(activity.quote) : null;
    const repeatedQuote =
      compactCall && quote && options.detailFacts?.some(({ value, clamp }) => !clamp && value.includes(quote));
    const contact = typeof activity?.contact === "string" ? `Call with ${activity.contact}` : null;
    const sourceTime = activityAt && <time dateTime={activityAt}>{snoozeDate.format(new Date(activityAt))}</time>;
    const callDeal = deal && sourcePage === "call" && <a href={deal}>{item.context_label || "Open deal"}</a>;
    const titleLink = canOpen ? (
      <Link
        data-shortcut-open={home ? "" : undefined}
        aria-current={item_id === item.item_id ? "true" : undefined}
        aria-expanded={directUrl ? undefined : open}
        aria-disabled={openingLocked}
        to={
          directUrl ??
          (item.partnerAsk || item.automaticResolution
            ? `/?card=${encodeURIComponent(item.item_id)}`
            : recordRoutes.card(item.item_id))
        }
        reloadDocument={Boolean(directUrl)}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          if (openingLocked || !directUrl) event.preventDefault();
          if (!openingLocked && !directUrl) openCard(item, event.currentTarget);
        }}
      >
        {home ? keepWordsWhole(item.title) : item.title}
      </Link>
    ) : home ? (
      keepWordsWhole(item.title)
    ) : (
      item.title
    );
    const tile = home ? tileOf(item) : null;
    const openEvidence = (opener: HTMLButtonElement) =>
      void recordPanel.current?.openBeside({ parent: { kind: "home_item", id: item.item_id } }, opener.id);
    // The pane's Mark done is the same save as the row's circle; a loaded review offers its own.
    const paneDone = (redesigned || tile === "reminders") && completable && !tourDone && !reviewClient && (
      <button
        type="button"
        className="inbox-primary v2-btn v2-btn--primary"
        data-pane-primary=""
        disabled={openingLocked}
        onClick={() => finish(item, "complete")}
      >
        Mark done
      </button>
    );
    const edge =
      tile === "reminders" &&
      (daysLate
        ? `${daysLate} day${daysLate === 1 ? "" : "s"} late`
        : item.due_on === today
          ? "Today"
          : item.due_on &&
            (item.due_on.slice(0, 4) === today.slice(0, 4) ? thisYearDate : cardDate).format(new Date(item.due_on)));
    const repeats = tile === "reminders" && presentation?.why === item.title;
    const line =
      tile === "waiting"
        ? [
            snoozeLabel(item) || hold || reviewCue || waitingOn || detail,
            returns,
            item.knowledgeReviewUrl && presentation?.why,
          ]
        : [
            item.repeatMark,
            covered ? null : item.context_label,
            cue,
            item.covers && `Covers ${item.covers.length} reminders`,
            covered,
            repeats || reviewCue ? detail : presentation?.why || detail,
            emailAt && `Received ${snoozeDate.format(new Date(emailAt))}`,
          ];
    const deepLinked = item_id === item.item_id && !open && (
      <>
        {!directUrl && linkedRecord}
        {item.open_url && !source && <p role="status">This link can't be opened here.</p>}
      </>
    );
    const idPrefix = "";
    const titleId = `${idPrefix}home-title-${item.item_id}`;
    const reasonId = `${idPrefix}home-reason-${item.item_id}`;
    const previewReason = (
      delivery?.failure_reason
        ? [delivery.failure_reason, ...line.filter((entry) => entry !== delivery.failure_reason)]
        : line
    )
      .filter(Boolean)
      .join(" · ");
    const openedReason =
      tile === "reminders" || feedbackReview || isDoneStep(item) ? presentation?.why || previewReason : previewReason;
    if (actionsOnly) {
      if (readOnly || finishedElsewhere) return null;
      if (waitingCard)
        return (
          wakeable && (
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={openingLocked}
              onClick={() => act(markAction, [item])}
            >
              {primary}
            </button>
          )
        );
      return (
        <>
          {tourDone ? (
            <button
              type="button"
              className="v2-btn v2-btn--primary"
              data-pane-primary=""
              disabled={openingLocked}
              onClick={() => act("done", [item])}
            >
              Mark done
            </button>
          ) : (
            paneDone
          )}
          {snoozeButton}
          {homeDropTarget(item) &&
            (() => {
              const { objectives, selected } = objectivesFor(item);
              return (
                <HomeDropActions
                  key={item.item_id}
                  category={selected?.category ?? dropCategoryForItem(item)}
                  draft={drafts.dropReason(item.item_id)}
                  disabled={openingLocked || !!editingReview || !online}
                  count={decisionCount(objectives)}
                  drop={(reason, remember) => submitDrop(item, reason, undefined, remember)}
                  remember={homeDropTarget(item)?.kind === "card" ? rememberChoices(item, reviewSender) : []}
                  {...(selected?.kind === "filing" &&
                    selected.emailId && {
                      skipFiling: () => filingDismiss.current?.(),
                      vendorOnly: selected.vendorOnly,
                      filingReady: canDeclineFiling,
                    })}
                />
              );
            })()}
        </>
      );
    }
    const needsReviewElement = Boolean(reviewing && (renderReviewOnly || (!redesigned && open)));
    const reviewElement = needsReviewElement && reviewing && (
      <ReviewCard
        key={
          redesigned
            ? `${cardKey(reviewing)}:${draftReference(reviewing)?.id ?? ""}:${reviewRevision}`
            : decisionCoverage
              ? [cardKey(reviewing), draftReference(reviewing)?.id, ...proposalIds(reviewing)].join(":")
              : cardKey(reviewing)
        }
        item={reviewing.checklist ? item : reviewing}
        liveVersion={items.find((current) => cardKey(current) === cardKey(reviewing))?.base_version}
        docLinkRequest={docLinkRequest}
        readOnly={readOnly || waitingCard || finishedElsewhere}
        allowScheduleActions={!readOnly && !finishedElsewhere}
        client={reviewClient}
        drafts={drafts}
        blockSwitching={blockSwitching}
        closeLabel={covering ? "Back" : undefined}
        close={() => {
          if (switchingBlocked) return;
          if (redesigned) closeSheet();
          else setReviewing(null);
        }}
        finished={() => moveOn(reviewing)}
        embedded={redesigned}
        {...(redesigned && {
          triage: {
            ...objectivesFor(reviewing),
            today: day(new Date()),
            disabled: !!pending || busy || !online,
            direction: (objective: CardObjective) => {
              if (objective.kind === "suggestion") return directionFor(cardNoteTarget(reviewing, objective));
            },
            canSave: () => !inFlight.current.size && !pending,
            filingDismiss,
            filingReady: setCanDeclineFiling,
            sender: setReviewSender,
            filed: (label: string) => showNotice(`Email filed to ${label}.`),
            refresh: () => void query.refetch(),
            unsaved: recoverable.get(draftReference(reviewing)?.id ?? ""),
            async openDraft(id, unsaved) {
              if (unsaved) recoverable.set(id, unsaved);
              const { item: current, heldId } = await refreshDraft(id);
              if (!mounted.current || selection !== noteSelection.current) return;
              const card = cardKey(current);
              setOpenedDraftId(heldId);
              pickObjective({ card, id });
              setMoveId(card);
              setReviewing(current);
            },
            readback: reconcileReview,
            select: (id: string) => pickObjective({ card: chosenMove?.id ?? cardKey(reviewing), id }),
            display: setReviewDisplay,
          },
        })}
        position={home && !redesigned ? position(reviewing) : undefined}
        busy={(value) => (value ? void beginSave("review") : endSave("review"))}
        confirmed={async (current, receipt, snapshot, keepOpen) => {
          await updateAfterSave(snapshot, current ? [current] : []);
          if (!mounted.current) return;
          if (!current) {
            // A confirmed inbox read moves on in finished.
            if (!snapshot) setReviewing(null);
            return;
          }
          if (keepOpen) {
            setReviewing((open) => (open && cardKey(open) === cardKey(current) ? current : open));
          }
          if (receipt)
            confirmSave(savedMessage(SAVED.complete, [current]), { action: "reopen", items: [current], receipt });
        }}
      >
        {item.partnerAsk ? (
          <PartnerAskCard
            itemId={item.item_id}
            openRecord={redesigned ? openEvidence : undefined}
            save={(busy) => {
              blockSwitching(busy);
              if (busy) void beginSave("review");
              else endSave("review");
            }}
            updated={(remove) => {
              if (remove) {
                setReviewing(null);
                if (redesigned) setMoveId(null);
              }
              void query.refetch();
            }}
          />
        ) : (
          <>
            {finishedElsewhere && <p role="status">This card was finished elsewhere.</p>}

            {home && !redesigned && !waitingCard && !finishedElsewhere && (paneDone || snoozeButton || dropButton) && (
              <div className="inbox-actions">
                {paneDone}
                {snoozeButton}
                {/* A loaded review offers its own Drop for each decision. */}
                {!reviewClient && dropButton}
              </div>
            )}
            {home && !redesigned && waitingCard && wakeable && (
              <div className="inbox-actions">
                <button type="button" disabled={busy} onClick={() => act(markAction, [item])}>
                  {primary}
                </button>
              </div>
            )}
            {!finishedElsewhere && !item.engine_marks && due && <p>Due {due}</p>}
            {home
              ? !redesigned && openedReason && <p>{openedReason}</p>
              : presentation && (feedbackReview || isDoneStep(item)) && <p>{presentation.why}</p>}
            {home && item.covers && <p>{coveredSummary(item.covers)}</p>}
            {item.repeatMark && <p>{item.repeatMark}</p>}
            {!finishedElsewhere && checklist}
            {!finishedElsewhere && item.automaticResolution && (
              <div className="inbox-actions">
                <button
                  type="button"
                  disabled={saving.has("review") || !online}
                  onClick={() => void undoAutomatic(item)}
                >
                  {saving.has("review")
                    ? "Saving…"
                    : automaticUndoKeys.current.has(item.item_id)
                      ? "Check outcome"
                      : "Undo"}
                </button>
              </div>
            )}
            {isDoneStep(item) && <p>{completionLabel(item)}</p>}
            {(!redesigned || (sourcePage === "call" && !compactCall)) && linkedRecord}
            {!redesigned && !finishedElsewhere && tourDone && (
              <div className="inbox-actions">
                <button
                  type="button"
                  className="inbox-primary"
                  disabled={openingLocked}
                  onClick={() => {
                    setReviewing(null);
                    act("done", [item]);
                  }}
                >
                  Done
                </button>
              </div>
            )}
            {activity && !reviewClient && (
              <div className={compactCall ? "home-call-summary" : undefined}>
                {compactCall ? (
                  <>
                    <h3>Call summary</h3>
                    {(contact || sourceTime || callDeal) && (
                      <p className="home-call-meta">
                        {contact && <span>{contact}</span>}
                        {sourceTime}
                        {callDeal}
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    {contact && <p>{contact}</p>}
                    {sourceTime && <p>{sourceTime}</p>}
                  </>
                )}
                {typeof activity.summary === "string" && <p>{sourceExcerptText(activity.summary)}</p>}
                {quote && !repeatedQuote && <blockquote>{quote}</blockquote>}
              </div>
            )}
            {deal && sourcePage !== "deal" && !(compactCall && sourcePage === "call") && (
              <p>
                <a className="inbox-source" href={deal}>
                  {sourcePage === "call" && item.context_label ? item.context_label : "Open deal"}
                </a>
              </p>
            )}
            {!redesigned && !source && item.source_type !== "email_proposal" && <p>No linked record.</p>}
            {item.source_type === "email_proposal" && !reviewClient && (
              <p>The email and draft are unavailable for this card.</p>
            )}
          </>
        )}
      </ReviewCard>
    );
    if (renderReviewOnly)
      return (
        <>
          {reviewClient && <h3 className="sr-only">Evidence and decisions</h3>}
          {reviewElement}
        </>
      );
    return (
      <article
        key={cardKey(item)}
        className={presentation || isDoneStep(item) ? "inbox-row inbox-row-explained" : "inbox-row"}
        data-inbox-row={item.item_id}
        aria-labelledby={home ? `${titleId} ${reasonId}` : undefined}
        data-shortcut-card={home ? "" : undefined}
        data-current={item_id === item.item_id || undefined}
        data-row-opens={(redesigned && canOpen) || undefined}
        onTouchStart={(event) => {
          const touch = event.touches[0];
          if (touch) gesture.current = { x: touch.clientX, y: touch.clientY };
        }}
        onTouchEnd={(event) => {
          const touch = event.changedTouches[0],
            start = gesture.current;
          gesture.current = null;
          if (
            !touch ||
            !start ||
            Math.abs(touch.clientY - start.y) > 45 ||
            Math.abs(touch.clientX - start.x) < 90 ||
            busy ||
            (!redesigned && open)
          )
            return;
          if (touch.clientX > start.x && wakeable) act(markAction, [item]);
          else if (touch.clientX < start.x && snoozable) {
            snoozeOpener.current = event.currentTarget.querySelector("h3 a");
            openSnooze([item]);
          }
        }}
      >
        {home ? (
          <>
            {!redesigned &&
              tile === "reminders" &&
              (completable || tourDone ? (
                <button
                  type="button"
                  className="home-done"
                  disabled={busy || open}
                  onClick={() => finish(item, tourDone ? "done" : "complete")}
                >
                  <span className="sr-only">Mark done</span>
                </button>
              ) : (
                <span className="home-done" />
              ))}
            <div className="inbox-copy">
              <h3 id={titleId} tabIndex={canOpen ? undefined : -1}>
                {titleLink}
              </h3>

              <p id={reasonId} className="inbox-why">
                {deliveryMark}
                {previewReason}
              </p>
              {item.knowledgeReviewUrl && due && <p className="inbox-context">Due {due}</p>}
              {deepLinked}
              {!redesigned && !open && checklist}
            </div>
            {edge && <span className={daysLate ? "home-edge home-late" : "home-edge"}>{edge}</span>}
            {(!open || tile === "waiting") && (
              <div className="inbox-actions">
                {tile !== "waiting" && snoozeButton}
                {tile !== "waiting" && dropButton}
                {tile === "waiting" && wakeable && (
                  <button type="button" disabled={busy} onClick={() => act(markAction, [item])}>
                    {primary}
                  </button>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <label className="inbox-select">
              <input
                type="checkbox"
                aria-label={`Select ${item.title}`}
                checked={selected.has(item.item_id)}
                disabled={busy || !!reviewing || !snoozable || item.source_state === "working" || !!item.covers}
                onChange={(event) =>
                  select((previous) => {
                    const next = new Set(previous);
                    if (event.target.checked) next.add(item.item_id);
                    else next.delete(item.item_id);
                    return next;
                  })
                }
              />
            </label>
            <div className="inbox-copy">
              <h3 tabIndex={canOpen ? undefined : -1}>{titleLink}</h3>
              {covered && <p className="inbox-detail">{covered}</p>}
              <p className="inbox-context">
                {item.kind_label}
                {item.context_label && item.context_label !== item.title && ` · ${item.context_label}`}
                {dueCaption && (
                  <>
                    {" "}
                    · <span className={daysLate ? "inbox-failed" : undefined}>{dueCaption}</span>
                  </>
                )}
                {item.covers && ` · Covers ${item.covers.length} reminders`}
              </p>
              {presentation && presentation.why !== item.title && <p className="inbox-why">{presentation.why}</p>}
              {callAt && !presentation && (
                <p className="inbox-detail">
                  From your call{callContact && ` with ${callContact}`} on{" "}
                  <time dateTime={callAt}>{callDate.format(new Date(callAt))}</time>
                </p>
              )}
              {emailAt && (
                <p className="inbox-detail">
                  Received <time dateTime={emailAt}>{snoozeDate.format(new Date(emailAt))}</time>
                </p>
              )}
              {(statusMark || statusDetail) && (
                <p className="inbox-detail">
                  {statusMark}
                  {statusMark && statusDetail && " · "}
                  {statusDetail}
                </p>
              )}
              {deepLinked}
            </div>
            {(!waitingCard || wakeable) && (
              <div className="inbox-actions">
                {!waitingCard && presentation && !(open && namedAction === "Mark done") && (
                  <button
                    type="button"
                    className={open ? undefined : decisionClass}
                    aria-expanded={directUrl || namedAction === "Mark done" ? undefined : open}
                    disabled={namedAction === "Mark done" ? busy || !completable : openingLocked}
                    onClick={(event) => {
                      if (namedAction === "Mark done") finish(item, "complete");
                      else openDetails(event.currentTarget);
                    }}
                  >
                    {namedAction}
                  </button>
                )}
                {!presentation && !waitingCard && canOpen && (
                  <button
                    type="button"
                    className={completable || tourDone || reviewLabel ? undefined : decisionClass}
                    aria-expanded={directUrl ? undefined : open}
                    disabled={openingLocked}
                    onClick={(event) => openDetails(event.currentTarget)}
                  >
                    Open
                  </button>
                )}
                {!presentation && reviewLabel && (
                  <button
                    type="button"
                    className={open ? undefined : decisionClass}
                    aria-expanded={open}
                    disabled={openingLocked}
                    onClick={(event) => openCard(item, event.currentTarget)}
                  >
                    {reviewLabel}
                  </button>
                )}
                {reopenable && !open && (
                  <button
                    type="button"
                    disabled={busy || !!pending}
                    onClick={() => act("reopen", [item], undefined, true)}
                  >
                    Undo
                  </button>
                )}
                {!presentation && (completable || tourDone) && !open && (
                  <button
                    type="button"
                    className={decisionClass}
                    disabled={busy || open}
                    onClick={() => finish(item, tourDone ? "done" : "complete")}
                  >
                    {tourDone ? "Done" : "Mark done"}
                  </button>
                )}
                {legacyFailedReply && (
                  <p className="inbox-detail inbox-guidance">
                    This reply didn't send. Send it from your email, then press Hide from inbox.
                  </p>
                )}
                {wakeable && !open && (
                  <button type="button" aria-label={primary} disabled={busy} onClick={() => act(markAction, [item])}>
                    {primary === "Hide from inbox" ? (
                      <>
                        Hide<span className="inbox-hide-suffix"> from inbox</span>
                      </>
                    ) : (
                      primary
                    )}
                  </button>
                )}
                {!open && snoozeButton}
                {!open && dropButton}
              </div>
            )}
          </>
        )}
        {!redesigned && open && reviewElement}
      </article>
    );
  }
  const row = (item: InboxItem) => renderRow(item);
  const refusedNoteDetails = Array.from(refusedNotes, ([key, { label, text }]) => (
    <details key={key} className="home-refused-note">
      <summary>Unsent note for {label}</summary>
      <p>{text}</p>
    </details>
  ));
  const noticeBanner =
    notice || noteAttempt || (phone && refusedNotes.size > 0) ? (
      <div className="inbox-notice" role={noticeAlert ? "alert" : "status"}>
        {notice && <p>{notice}</p>}
        {savedNote && (
          <button
            type="button"
            onClick={(event) => {
              const opener = event.currentTarget;
              void openMountedDoc(savedNote, {}, () => opener.isConnected, opener).then((opened) => {
                if (!opened && opener.isConnected) setNotice("Doc couldn’t open here. Try again.");
              });
            }}
          >
            Open in Ask Doc
          </button>
        )}
        {noteAttempt && (
          <button type="button" disabled={saving.size > 0 || !online} onClick={() => void saveNote(noteAttempt)}>
            Check outcome
          </button>
        )}
        {phone && refusedNoteDetails}
        {failures.map(
          (result) =>
            !result.ok && (
              <p key={result.item_id}>
                {items.find((item) => item.item_id === result.item_id)?.title || result.item_id} ·{" "}
                {inboxRefusal(result.error)}
              </p>
            ),
        )}
        {pending && (
          <>
            <button type="button" disabled={busy || !online} onClick={() => void run(pending)}>
              {pending.request.action === "cover"
                ? "Retry the rest"
                : pending.request.action === "drop" && pending.request.target.kind === "card"
                  ? "Check outcome"
                  : "Retry same request"}
            </button>
            <button
              type="button"
              disabled={busy || (redesigned ? switchingBlocked : !!reviewing)}
              onClick={() => {
                setPending(null);
                setFailures([]);
                showNotice("Request dismissed. Refresh to check canonical state before another action.");
                void query.refetch();
              }}
            >
              Dismiss and refresh
            </button>
          </>
        )}
        {!pending &&
          !savedNote &&
          !noteAttempt &&
          availableUndo.map((previous) => (
            <button
              type="button"
              key={previous.items[0]?.item_id}
              disabled={busy || (redesigned ? switchingBlocked : !!reviewing)}
              onClick={() => undoChange(previous)}
            >
              {availableUndo.length === 1 ? "Undo" : `Undo ${previous.items[0]?.title}`}
            </button>
          ))}
      </div>
    ) : null;

  function focusMoveTitle() {
    if (!focusDetails.current || phone) return;
    focusDetails.current = false;
    const heading = root.current?.querySelector<HTMLElement>(".home-focus-host .v2-pane-title");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }
  useLayoutEffect(focusMoveTitle);

  const chosenId = chosenDesk?.id ?? chosenMove?.id;
  const activeDeskGroup =
    groupedDesk && chosenId
      ? groupedDesk.find((group) => group.rows.length > 1 && group.rows.some((row) => row.id === chosenId))
      : undefined;
  const activeMoveGroup =
    !groupedDesk && groupedMoves && chosenId
      ? groupedMoves.find((group) => group.moves.length > 1 && group.moves.some((move) => move.id === chosenId))
      : undefined;
  if (activeDeskGroup && chosenId) {
    lastGroup.current = {
      key: activeDeskGroup.key,
      ids: activeDeskGroup.rows.map((row) => row.id),
      activeId: chosenId,
    };
  } else if (activeMoveGroup && chosenId) {
    lastGroup.current = {
      key: activeMoveGroup.key,
      ids: activeMoveGroup.moves.map((move) => move.id),
      activeId: chosenId,
    };
  } else if (!moveId || selectedMove || selectedDesk) {
    lastGroup.current = null;
  }
  const weeklyMoveId = visibleMoves.find((move) => move.kind === "weekly_review")?.id;

  useLayoutEffect(() => {
    if (!focusSurvivingReview.current || focusSurvivingReview.current !== chosenId) return;
    const review = root.current?.querySelector<HTMLElement>(".home-focus-host .home-embedded-review");
    if (!review) return;
    focusSurvivingReview.current = null;
    review.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    if (!redesigned || !settled || !weeklyMoveId) return;
    const { weeklyReview, ...entry } = history.state ?? {};
    if (weeklyReview?.id !== weeklyMoveId || weeklyReview.actor !== actor) return;
    history.replaceState(entry, "");
    setMoveId(weeklyMoveId);
    setSheetOpen(false);
    root.current
      ?.querySelector<HTMLElement>(`[data-inbox-row="${CSS.escape(weeklyMoveId)}"] .home-move-row`)
      ?.focus({ preventScroll: true });
  }, [actor, redesigned, settled, weeklyMoveId, setMoveId]);

  function openPhoneSheet(opener: HTMLElement, fromSwitcher: boolean) {
    if (!phone) return;
    if (!fromSwitcher) sheetOpener.current = opener;
    setSheetOpen(true);
  }
  function selectMove(move: QueueMove, opener: HTMLElement, keyboard: boolean, fromSwitcher = false) {
    if (openingLocked) return;
    setStaleWork(null);
    if (move.id !== chosenId) edits.current = {};
    if (active) focus.setReview(undefined);
    setWatchNote(null);
    if (move.kind === "item" && move.filingObjective) pickObjective(null);
    focusDetails.current = keyboard && !phone;
    // Reselecting the open move can leave React with no state change to commit.
    if (move.id === chosenId) focusMoveTitle();
    outreach.pick(null);
    if (move.kind === "item" && !redesigned) {
      openCard(move.item, opener, move.id);
      return;
    }
    setMoveId(move.id);
    setReviewing(move.kind === "item" ? move.item : null);
    openPhoneSheet(opener, fromSwitcher);
  }
  function selectDeskRow(
    row: ReturnType<typeof rankedDeskRows>[number],
    opener: HTMLElement,
    keyboard: boolean,
    fromSwitcher = false,
  ) {
    if (row.kind === "move") {
      selectMove(row.move, opener, keyboard, fromSwitcher);
      return;
    }
    if (openingLocked) return;
    if (row.id !== chosenId) setStaleWork(null);
    setMoveId(row.id);
    setWatchNote(null);
    setReviewing(null);
    outreach.pick(null);
    focusDetails.current = keyboard && !phone;
    if (phone) {
      if (!fromSwitcher) sheetOpener.current = opener;
      setSheetOpen(true);
    } else if (row.id === chosenId) focusMoveTitle();
  }
  function switcherItemForMove(move: QueueMove): GroupSwitcherItem {
    const due = move.group === "Today" ? move.due?.replace(/^Today(?: · )?/, "") || null : move.due;
    return {
      id: move.id,
      title: move.title,
      category: move.category,
      due,
      tone: moveTone(move),
      overdue: move.group === "Overdue",
    };
  }
  function switcherItemForDeskRow(row: ReturnType<typeof rankedDeskRows>[number]): GroupSwitcherItem {
    if (row.kind === "move") return switcherItemForMove(row.move);
    const category =
      row.work?.kind === "weekly_update" && row.work.weekly_update
        ? weeklyAudienceLabel(row.work.weekly_update.audience, row.work.weekly_update.role)
        : "Doc work";
    return {
      id: row.id,
      title: row.work?.title ?? row.rank.record.label,
      category,
      due: null,
      tone: "deal",
      overdue: false,
    };
  }
  const activeGroupSwitcher: ReactNode = activeDeskGroup ? (
    <MoveGroupSwitcher
      kind={activeDeskGroup.kind}
      label={activeDeskGroup.label}
      items={activeDeskGroup.rows.map(switcherItemForDeskRow)}
      activeId={chosenId}
      locked={openingLocked}
      onSelect={(id, opener, keyboard) => {
        const target = activeDeskGroup.rows.find((row) => row.id === id);
        if (target) selectDeskRow(target, opener, keyboard, true);
      }}
    />
  ) : activeMoveGroup ? (
    <MoveGroupSwitcher
      kind={activeMoveGroup.kind}
      label={activeMoveGroup.label}
      items={activeMoveGroup.moves.map(switcherItemForMove)}
      activeId={chosenId}
      locked={openingLocked}
      onSelect={(id, opener, keyboard) => {
        const target = activeMoveGroup.moves.find((move) => move.id === id);
        if (target) selectMove(target, opener, keyboard, true);
      }}
    />
  ) : null;
  function savingCard(value: boolean) {
    if (value) void beginSave("card");
    else endSave("card");
  }
  async function dropMeeting(key: string) {
    const viewer = meetings.data?.actor;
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
  const quickDisabled = openingLocked || saving.size > 0 || outreach.busy || !online;
  const decisionSave = { disabled: quickDisabled, saving: savingCard, canSave: () => !inFlight.current.size };
  function quickActions(move: QueueMove) {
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
    const { snoozeButton, dropButton } = taskButtons(move.item);
    return (
      <>
        {snoozeButton}
        {dropButton}
      </>
    );
  }
  type MoveGroupDisplay = {
    key: string;
    count: number;
    label: string | null;
    overdue: boolean;
    open: boolean;
    activeRowId: string | null;
    onClickMove?: QueueMove | undefined;
    onClickDeskRow?: ReturnType<typeof rankedDeskRows>[number] | undefined;
  };
  function moveRowId(move: QueueMove) {
    return move.kind === "item" ? move.item.item_id : move.id;
  }
  function deskRowDomId(row: ReturnType<typeof rankedDeskRows>[number] | undefined) {
    if (!row) return null;
    return row.kind === "move" ? moveRowId(row.move) : row.id;
  }
  function renderVendorMove(move: QueueMove, open: boolean) {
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
  function renderMoveMeta(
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
  function activateMoveRow(
    move: QueueMove,
    groupDisplay: MoveGroupDisplay | undefined,
    opener: HTMLElement,
    keyboard: boolean,
  ) {
    if (groupDisplay?.onClickDeskRow) {
      selectDeskRow(groupDisplay.onClickDeskRow, opener, keyboard);
      return;
    }
    selectMove(groupDisplay?.onClickMove ?? move, opener, keyboard);
  }
  function renderMove(move: QueueMove, rankReason?: string, groupDisplay?: MoveGroupDisplay) {
    const group = groupDisplay && groupDisplay.count > 1 ? groupDisplay : undefined;
    const open = group ? group.open : paneShown && !outreach.picked && chosenId === move.id;
    if (move.kind === "vendor" || move.kind === "vendor_notice") return renderVendorMove(move, open);
    const due = move.group === "Today" ? move.due?.replace(/^Today(?: · )?/, "") || null : move.due;
    const fee = moveDealFee(move);
    const summary = moveSummary(move);
    const quick = group ? null : quickActions(move);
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
          onClick={(event) => activateMoveRow(move, group, event.currentTarget, event.detail === 0)}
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
  function renderMoveGroup(group: MoveGroup) {
    if (group.moves.length === 1) return renderMove(group.primary);
    const activeMember = group.moves.find((move) => move.id === chosenId);
    return renderMove(group.primary, undefined, {
      key: group.key,
      count: group.moves.length,
      label: group.label,
      overdue: group.moves.some((move) => moveTone(move) === "danger"),
      open: paneShown && !outreach.picked && Boolean(activeMember),
      activeRowId: activeMember ? moveRowId(activeMember) : null,
      onClickMove: activeMember ?? group.primary,
    });
  }
  async function refreshDocWork() {
    const [ranked] = await Promise.all([desk.refetch(), strip.refetch(), query.refetch()]);
    return ranked.data;
  }
  function renderDocWorkRow(
    row: Extract<ReturnType<typeof rankedDeskRows>[number], { kind: "doc_work" }>,
    group: DeskRowGroup<ReturnType<typeof rankedDeskRows>[number]> | undefined,
    activeRow: ReturnType<typeof rankedDeskRows>[number] | undefined,
  ) {
    const { work, rank } = row;
    const open = paneShown && !outreach.picked && (group ? Boolean(activeRow) : chosenId === row.id);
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
  function renderRankedRow(
    row: ReturnType<typeof rankedDeskRows>[number],
    group?: DeskRowGroup<ReturnType<typeof rankedDeskRows>[number]>,
  ) {
    const multiGroup = group && group.rows.length > 1 ? group : undefined;
    const activeRow = multiGroup?.rows.find((entry) => entry.id === chosenId);
    if (row.kind !== "move") return renderDocWorkRow(row, multiGroup, activeRow);
    if (!multiGroup) return renderMove(row.move, row.rank?.rank_reason);
    return renderMove(row.move, row.rank?.rank_reason, {
      key: multiGroup.key,
      count: multiGroup.rows.length,
      label: multiGroup.label,
      overdue: multiGroup.rows.some((entry) => entry.kind === "move" && moveTone(entry.move) === "danger"),
      open: paneShown && !outreach.picked && Boolean(activeRow),
      activeRowId: deskRowDomId(activeRow),
      onClickDeskRow: activeRow ?? row,
    });
  }

  function selectWeeklyFollowUp(stepId: string) {
    const id = `next_action:${stepId}`;
    const followUp = visibleMoves.find((move) => move.id === id);
    if (!followUp) return;
    const groupKey = moveGroupIdentity(followUp)?.key;
    const opener =
      root.current?.querySelector<HTMLButtonElement>(`[data-inbox-row="${CSS.escape(id)}"] .home-move-row`) ??
      (groupKey
        ? root.current?.querySelector<HTMLButtonElement>(`[data-move-group="${CSS.escape(groupKey)}"] .home-move-row`)
        : null) ??
      root.current?.querySelector<HTMLElement>(".home-queue") ??
      root.current;
    if (opener) selectMove(followUp, opener, true);
  }

  function moveDetails(
    move: HomeMove,
    activeItem: InboxItem | null,
    facts: RecordDetail["facts"],
    objective: CardObjective | undefined,
  ) {
    const item = move.kind === "item" ? move.item : null;
    const review = move.kind === "ranked" ? rankedReview(move.rank) : null;
    const direction = objective?.kind !== "suggestion" && directionFor(moveNoteTarget(move, objective));
    return (
      <>
        {phone && noticeBanner}
        {direction && (
          <p>
            <strong>Your direction</strong> · {direction}
          </p>
        )}
        {item && draftDelivery(item)?.outcome === "pending" && (
          <p className="home-queue-delivery">
            <SendOutcomeBadge outcome="pending" />
          </p>
        )}
        {item?.surfaced_early && (
          <a className="v2-btn v2-btn--secondary" href={item.surfaced_early.href}>
            Open practice change
          </a>
        )}
        {activeItem && renderRow(activeItem, { renderReviewOnly: true, detailFacts: facts })}
        {objective?.kind !== "draft" && !readOnly && <OutreachDraft move={move} actor={actor} />}
        {move.kind === "meeting" && (
          <MeetingReview
            data={meetings.data}
            review={move.meeting}
            finish={finishMeeting}
            saving={savingCard}
            disabled={quickDisabled || readOnly}
          />
        )}
        {move.kind === "prep" && <MeetingPrepDetails prep={move.prep} />}
        {review && (
          <PaneReview
            key={review.itemId}
            {...review}
            client={client.linkedReview}
            docLinkRequest={docLinkRequest}
            drafts={drafts}
            readOnly={readOnly}
            finish={() => {
              closeSheet();
              void refreshDocWork();
            }}
          />
        )}
        {move.kind === "date" && (
          <p>
            <a className="v2-btn v2-btn--secondary" href={`/calendar?day=${move.date.day}`}>
              Open in Calendar
            </a>
          </p>
        )}
      </>
    );
  }

  function noteControls(move: QueueMove | null, objective?: CardObjective): MoveNote | undefined {
    if (readOnly || !docNotes) return;
    const notice =
      move?.kind === "vendor_notice" ? move.notice : move?.kind === "item" ? move.item.doc_note : undefined;
    const target = notice
      ? undefined
      : move
        ? moveNoteTarget(move, objective)
        : watchNote && {
            kind: "watch" as const,
            id: watchNote.id,
            version: watchNote.version,
          };
    if (!target && !notice) return;
    const draftKey = JSON.stringify([
      objective?.kind ?? move?.kind ?? "watch",
      objective?.id ?? move?.id ?? watchNote?.id,
    ]);
    const unresolved = noteAttempt?.draftKey === draftKey;
    const draft =
      unresolved && "question" in noteAttempt.intent ? noteAttempt.intent.question : refusedNotes.get(draftKey)?.text;
    return {
      target: target ?? undefined,
      notice,
      authority: noteAuthority(target, move),
      draft,
      unresolved,
      disabled: openingLocked || outreach.busy || !docLinkRequest || !online || !!noteAttempt,
      saving: saving.has("note"),
      submit(intent) {
        if (inFlight.current.size || openingLocked || noteAttempt || outreach.busy) return;
        void saveNote({
          intent,
          body: homeNoteBody(intent),
          move,
          watch: move ? null : watchNote,
          draftKey,
          label: objective?.label ?? move?.title ?? watchNote?.title ?? "Doc",
          objective: objective?.id,
          selection: noteSelection.current,
        });
      },
    };
  }

  function renderWatchNote(watch: WatchForNote) {
    const note = noteControls(null);
    const direction = directionFor(note?.target);
    return (
      <ReviewMovePane
        key={watch.id}
        move={{ title: watch.title, category: "Doc watch", status: "info" }}
        phone={phone}
        locked={openingLocked}
        focusComposer
        close={closeSheet}
        openHref={watch.href}
        openLabel="Open source"
        footer={
          <MoveDoc
            label={watch.title}
            scope={undefined}
            request={docLinkRequest}
            prompt="Ask Doc about this watch…"
            readOnly={readOnly}
            note={note}
            focus
          />
        }
      >
        {phone && noticeBanner}
        <p>{watch.summary}</p>
        {direction && (
          <p>
            <strong>Your direction</strong> · {direction}
          </p>
        )}
      </ReviewMovePane>
    );
  }

  function renderDecisionFocus(move: Extract<QueueMove, { kind: "decision" }>) {
    const { decision } = move.work;
    const direction = directionFor(moveNoteTarget(move));
    return (
      <ReviewMovePane
        key={move.id}
        move={move}
        header={paneHeader(move)}
        phone={phone}
        locked={openingLocked}
        close={closeSheet}
        groupSwitcher={activeGroupSwitcher}
        {...(decision.source.kind === "stalled"
          ? { title: decision.reason }
          : { openHref: `/deals?deal=${decision.deal_id}` })}
        openLabel="Open deal"
        footer={
          docNotes &&
          !readOnly && (
            <MoveDoc
              label={move.record ?? move.title}
              title={move.title}
              scope={{ kind: "deal", id: decision.deal_id }}
              request={docLinkRequest}
              prompt={null}
              readOnly={readOnly}
              note={noteControls(move)}
            />
          )
        }
      >
        {phone && noticeBanner}
        {direction && (
          <p>
            <strong>Your direction</strong> · {direction}
          </p>
        )}
        <DecisionSave value={decisionSave}>
          <DealDecisionWorkbench
            work={move.work}
            drafts={drafts}
            client={client.linkedReview.client}
            docLinkRequest={docLinkRequest}
            readOnly={readOnly}
            noteSave={{ disabled: saving.has("note"), canSave: () => !inFlight.current.has("note") }}
            refresh={refreshDecisions}
          />
        </DecisionSave>
      </ReviewMovePane>
    );
  }

  function emailPane(move: QueueMove, objective: CardObjective | undefined, record: ReturnType<typeof emailRecord>) {
    if (!writable || (!record && !move.contact && objective?.kind !== "draft" && !objective?.emailId)) return;
    const key = JSON.stringify([actor, move.id, objective?.id]);
    let pane = emailEdits.get(key);
    if (!pane) {
      pane = { email: {} };
      emailEdits.set(key, pane);
    }
    return pane;
  }
  function withEmail(move: QueueMove, objective: CardObjective | undefined, content: ReactNode) {
    const record = emailRecord(move);
    const pane = emailPane(move, objective, record);
    const bound =
      record && writable && docLinkRequest
        ? {
            actor: writable,
            record,
            request: docLinkRequest,
            key: JSON.stringify([writable, move.id, record.kind, record.id]),
          }
        : undefined;
    return (
      <EditContext value={pane ?? edits.current} key={JSON.stringify([actor, move.id])}>
        <EmailHost key={bound?.key} memory={pane?.email} bound={bound}>
          {content}
        </EmailHost>
      </EditContext>
    );
  }
  function renderMoveFocus(move: QueueMove) {
    if (move.kind === "warm_reply")
      return withEmail(
        move,
        undefined,
        <WarmReplyFocus
          request={docLinkRequest}
          key={move.id}
          actor={readOnly ? null : actor}
          move={move}
          phone={phone}
          close={closeSheet}
          notice={phone ? noticeBanner : null}
          groupSwitcher={activeGroupSwitcher}
        />,
      );
    if (move.kind === "decision") return withEmail(move, undefined, renderDecisionFocus(move));
    if (move.kind === "vendor")
      return withEmail(
        move,
        undefined,
        <tuesday.objective
          key={move.id}
          move={move}
          focus={focus}
          phone={phone}
          close={closeSheet}
          locked={openingLocked || !online}
          request={docLinkRequest}
          note={noteControls(move)}
          banner={phone && noticeBanner}
        />,
      );
    const notice = move.kind === "vendor_notice" ? move.notice : move.kind === "item" ? move.item.doc_note : undefined;
    if (notice) {
      return (
        <MoveFocus
          key={move.id}
          move={move}
          phone={phone}
          locked={openingLocked}
          close={closeSheet}
          record={{ facts: [], ...(notice.source_href && { openHref: notice.source_href }) }}
          note={noteControls(move)}
          readOnly={readOnly}
          groupSwitcher={activeGroupSwitcher}
        >
          {phone && noticeBanner}
          <HomeDocNoticeBody notice={notice} />
        </MoveFocus>
      );
    }
    return renderOrdinaryMoveFocus(move);
  }
  function renderOrdinaryMoveFocus(move: HomeMove) {
    const item = move.kind === "item" ? move.item : null;
    const dealId = moveDealId(move);
    const glance = dealId ? dealContext.data?.[dealId] : undefined;
    const activeItem =
      item && reviewing && cardKey(item) === cardKey(reviewing) && (!saving.size || move.id === moveId)
        ? reviewing
        : null;
    const review = activeItem ? objectivesFor(activeItem) : null;
    const objective = review?.selected;
    const docObjective = review?.objectives.find(({ id }) => id === reviewDisplay?.suggestionEdit) ?? objective;
    const docLabel = docObjective?.id === reviewDisplay?.proposalId ? reviewDisplay?.proposalLabel : null;
    const record = focusedRecord(move, today, glance, objective);
    const filing = objective?.kind === "filing";
    const reply = objective?.kind === "draft";
    return withEmail(
      move,
      objective,
      <MoveFocus
        key={move.id}
        move={move}
        phone={phone}
        locked={openingLocked}
        close={closeSheet}
        record={record}
        take={!filing && !reply && briefingMoves ? docsTake(move, briefingMoves, meetingDay, glance?.next?.text) : null}
        fee={filing || reply ? undefined : moveDealFee(move)?.estimatedFee}
        filing={filing}
        reply={reply}
        objective={docObjective && docLabel ? { ...docObjective, label: docLabel } : docObjective}
        readOnly={readOnly}
        note={noteControls(move, docObjective)}
        request={docLinkRequest}
        groupSwitcher={activeGroupSwitcher}
        {...(move.kind === "weekly_review" && {
          weeklyReview: {
            selectFollowUp: selectWeeklyFollowUp,
            rememberSelection: () =>
              history.replaceState({ ...history.state, weeklyReview: { id: move.id, actor } }, ""),
          },
        })}
        actions={
          active && move.kind === "quiet" ? (
            <QuietReport move={move} focus={focus} locked={openingLocked || !online} />
          ) : (
            activeItem && renderRow(activeItem, { actionsOnly: true })
          )
        }
      >
        {moveDetails(move, activeItem, record.facts, docObjective)}
      </MoveFocus>,
    );
  }
  const [sheetBand, setSheetBand] = useState<Element | null>(null);
  useLayoutEffect(() => {
    const band = active && phone ? workspace.current?.querySelector("dialog[open] .v2-pane-band") : null;
    const close = band?.querySelector('button[aria-label="Close"]');
    if (close) {
      close.textContent = "Back";
      close.setAttribute("aria-label", "Back");
    }
    setSheetBand(band ?? null);
  });
  const vendorError = focus.error && (
    <div role="status" className="vendor-error">
      {focus.error}
      <button
        type="button"
        className="v2-btn v2-btn--quiet"
        onClick={() => void focus.load(active ? "refresh" : "manual")}
      >
        Retry
      </button>
    </div>
  );
  const recovery = focus.checkOutcome && (
    <div className="vendor-error">
      Choice unconfirmed
      <button
        className="v2-btn v2-btn--secondary"
        type="button"
        disabled={focus.saving || !online}
        onClick={focus.checkOutcome}
      >
        Check outcome
      </button>
    </div>
  );
  const inboxError = query.isError && !query.data && (
    <div className="inbox-empty" role="alert">
      <h2>{home ? "Reminders and Inbox unavailable" : "Inbox unavailable"}</h2>
      <p>{message(query.error)}</p>
      {home ? (
        <button type="button" disabled={!online || query.isFetching} onClick={() => void query.refetch()}>
          Retry
        </button>
      ) : (
        <p>Refresh to try again.</p>
      )}
    </div>
  );
  const readStatus = home && ((query.isError && query.data) || !online) && (
    <p className="home-read-status" role="status">
      <span>{!online ? "Offline. Showing the last available update." : "Reminders and Inbox unavailable."}</span>
      {online && (
        <>
          {" "}
          <button type="button" disabled={query.isFetching} onClick={() => void query.refetch()}>
            Retry
          </button>
        </>
      )}
    </p>
  );
  const commandsSlot = !home && document.getElementById("inboxCommands");
  const freshnessSlot = !home && document.getElementById("inboxFreshness");
  return (
    <section
      aria-label="Inbox cards"
      className={redesigned ? "home-inbox home-v2" : home ? "home-inbox" : undefined}
      data-home-doc-notes={docNotes ? "" : undefined}
      data-home-visible-count={homeCount}
      ref={root}
      tabIndex={home ? -1 : undefined}
      onKeyDown={(event) => {
        if (redesigned && !openingLocked && moveShortcut(event)) return;
        if (
          !["ArrowDown", "ArrowUp"].includes(event.key) ||
          !(event.target instanceof HTMLElement) ||
          !event.target.matches(`[data-inbox-row] ${cardTitle}`)
        )
          return;
        const links = Array.from(
          root.current?.querySelectorAll<HTMLElement>(`[data-inbox-row] ${cardTitle}`) || [],
        ).filter(visibleRow);
        const index = links.indexOf(event.target);
        const next = links[index + (event.key === "ArrowDown" ? 1 : -1)];
        if (next) {
          event.preventDefault();
          next.focus();
        }
      }}
    >
      {redesigned && (
        <div className="home-surface">
          <HomeActions
            today={meetingDay}
            updatedAt={query.dataUpdatedAt}
            refreshing={query.isFetching}
            refresh={() => {
              if (inFlight.current.has("note")) return;
              void query.refetch();
              void meetings.refetch();
              if (ownDesk) {
                void desk.refetch();
                void strip.refetch();
              }
              void cache.refetchQueries({ queryKey: ["home-coming-up"], exact: true, type: "active" });
              void cache.refetchQueries({ queryKey: ["home-daily-outreach"], exact: true, type: "active" });
              void cache.refetchQueries({ queryKey: ["home-deals"], exact: true, type: "active" });
              void cache.refetchQueries({ queryKey: ["home-partner-activity"], exact: true, type: "active" });
            }}
          />
          <AskDocLaunch />
          {coverPartner && <CoverMenuItem partner={partner} disabled={openingLocked} cover={coverPartner} />}
        </div>
      )}
      {home && !redesigned && <h1 className="sr-only">Home</h1>}
      {commandsSlot &&
        createPortal(
          <>
            <h2>Needs your attention{query.data && <span> {placed.inbox.length}</span>}</h2>
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={query.isFetching || busy || !!pending || !online}
              onClick={() => {
                void query.refetch();
                if (query.data?.engine_marks) void inboxRank.refetch();
              }}
            >
              Refresh inbox
            </button>
          </>,
          commandsSlot,
        )}
      {freshnessSlot &&
        query.dataUpdatedAt > 0 &&
        createPortal(
          <time dateTime={new Date(query.dataUpdatedAt).toISOString()}>
            Updated {formatClock(new Date(query.dataUpdatedAt))}
          </time>,
          freshnessSlot,
        )}
      {!home && (
        <div className="inbox-health" role="status">
          {!online
            ? "Offline · Inbox changes unavailable. Nothing will replay automatically."
            : query.isFetching && query.data
              ? "Updating inbox…"
              : query.isError && query.data
                ? "Update unavailable"
                : query.isStale && query.data
                  ? "Snapshot may be stale · Refresh before acting."
                  : null}
        </div>
      )}
      {!home && query.data && !query.data.engine_marks && !query.data.auto_settle_enabled && (
        <p role="status">
          Automatic settlement unavailable. Showing the earlier inbox; completed items may still need review.
        </p>
      )}
      {(!redesigned || (phone && !sheetOpen)) && noticeBanner}
      {query.isPending ? (
        <p className={home ? "sr-only" : "inbox-empty"} role="status">
          Loading your inbox…
        </p>
      ) : query.isError && !query.data ? (
        (!redesigned || phone) && inboxError
      ) : (
        <>
          {item_id && !placed.current && <p role="status">This card is not in your current inbox snapshot.</p>}
          {query.data && "truncated" in query.data && query.data.truncated && (
            <p role="status">First 1,000 cards shown.</p>
          )}
          {!home && (
            <>
              <section className="inbox-section" aria-label="Inbox">
                {placed.inbox.length ? placed.inbox.map(row) : <p className="inbox-empty">You’re all caught up.</p>}
              </section>
              {older && older.length > 0 && (
                <details className="inbox-shelf">
                  <summary>
                    <span>Older suggestions</span>
                    <span>{older.length}</span>
                  </summary>
                  <div className="inbox-actions">
                    <p className="inbox-why">These suggestions have been open for at least 21 days.</p>
                    {!readOnly && (
                      <button
                        type="button"
                        className="v2-btn v2-btn--secondary"
                        disabled={!!saving.size || !online || !!pending}
                        onClick={() => void clearOlderSuggestions()}
                      >
                        Clear all
                      </button>
                    )}
                  </div>
                  {older.map(({ id, title }) => (
                    <article className="inbox-row" key={id}>
                      <div className="inbox-copy">
                        <h3>
                          <a href={`/inbox/card/suggestion%3A${id}?exact=1`}>{title}</a>
                        </h3>
                      </div>
                    </article>
                  ))}
                </details>
              )}
              {visibleShelves.map((shelf) => (
                <details className="inbox-shelf" key={shelf} open={placed.current?.section === shelf || undefined}>
                  <summary>
                    <span>{SHELF_LABELS[shelf]}</span>
                    <span>{placed[shelf].length}</span>
                  </summary>
                  {placed[shelf].length ? (
                    placed[shelf].map(row)
                  ) : (
                    <p className="inbox-shelf-empty">Nothing here right now.</p>
                  )}
                </details>
              ))}
            </>
          )}
        </>
      )}
      {redesigned && (
        <div
          className="home-workspace"
          data-vendor-focus={active || undefined}
          ref={workspace}
          data-settling={!settled || undefined}
        >
          <DayRibbon
            rows={scheduleRows}
            today={scheduleDay}
            tomorrow={scheduleTomorrow}
            tours={todayTours.isError ? [] : (todayTours.data ?? [])}
            pending={meetings.isPending || todayTours.isPending}
            failed={meetings.isError}
            toursError={todayTours.isError}
          >
            {docLinkRequest && (
              <section className="home-ribbon-watch" aria-label="Doc watch">
                <DocWatches
                  request={docLinkRequest}
                  home
                  scope={chosenMove?.kind === "decision" ? chosenMove.work.decision.deal_id : watchScope(chosenMove)}
                  {...{ coveredWatchIds }}
                  clearedNotes={docNotes?.cleared}
                  leaveNote={
                    !docNotes || readOnly || quickDisabled
                      ? undefined
                      : (watch, opener) => {
                          setWatchNote(watch);
                          setReviewing(null);
                          pickOutreach(null);
                          if (phone) {
                            sheetOpener.current = opener;
                            setSheetOpen(true);
                          }
                        }
                  }
                />
              </section>
            )}
          </DayRibbon>
          {active && <VendorBand focus={focus} urgent={urgent} />}
          {active && sheetBand && createPortal(<AllHome focus={focus} urgent={urgent} />, sheetBand)}
          <section className="home-queue" aria-label="Your Moves">
            {active && vendorError}
            {sheetBand && focus.uncertain ? createPortal(recovery, sheetBand) : recovery}
            {projection && writable ? (
              <VendorQueue
                actor={writable}
                focus={focus}
                {...projection}
                unavailable={query.isError}
                renderMove={renderMove}
                extra={
                  <>
                    {query.data && "inquiry_count" in query.data && !!query.data.inquiry_count && (
                      <a className="v2-row vendor-link" href="/leads?inquiries=1">
                        Inquiries awaiting a response ({query.data.inquiry_count})
                      </a>
                    )}
                    <DailyOutreachRows outreach={outreach} locked={openingLocked} />
                  </>
                }
              />
            ) : (
              <>
                {/* The queue draws once every read that adds moves has answered, so nothing drawn early shifts. */}
                {settled && (
                  <DocsRead
                    moves={briefingMoves}
                    today={meetingDay}
                    meetings={scheduleRows}
                    lead={rankLead && { label: rankLead.record.label, rank_reason: rankLead.rank_reason }}
                    count={filterCount("all")}
                    strip={
                      strip.data?.status ||
                      strip.data?.extractions.length ||
                      strip.data?.offers.length ||
                      strip.data?.unavailable ||
                      docWorkNotice ? (
                        <DocStrip
                          data={strip.data}
                          notice={docWorkNotice}
                          announce={setDocWorkNotice}
                          refresh={refreshDocWork}
                          disabled={quickDisabled}
                          readOnly={readOnly}
                        />
                      ) : null
                    }
                  >
                    {focus.startable &&
                      (vendorError ||
                        (writable && !active && (
                          <button
                            className="v2-btn v2-btn--secondary vendor-start"
                            type="button"
                            disabled={
                              openingLocked || outreach.busy || !!outreach.edit || focus.saving || !!focus.pendingChoice
                            }
                            onClick={() => void focus.load("manual")}
                          >
                            Start {tuesday.title}
                          </button>
                        )))}
                  </DocsRead>
                )}
                {settled && !readStatus && (decisionRead === null || workbench.stale) && (
                  <p className="home-read-status" role="status">
                    {workbench.stale ? "Some deal decisions changed." : "Deal decisions unavailable."}{" "}
                    <button className="v2-btn v2-btn--quiet" type="button" onClick={() => void refreshDecisions()}>
                      Refresh deal decisions
                    </button>
                  </p>
                )}
                {settled && (
                  <RecoveredDecisionDrafts
                    drafts={drafts}
                    decisions={workbench.decisions}
                    withdrawn={decisionRead?.withdrawn}
                  />
                )}
                {!phone && refusedNotes.size > 0 && (
                  <section className="home-handled" aria-label="Unsent notes for Doc">
                    {refusedNoteDetails}
                  </section>
                )}
                <DocHandled
                  notes={decisionRead?.handled}
                  day={meetingDay}
                  show={settled}
                  phone={phone}
                  readOnly={readOnly}
                  refreshHome={() =>
                    Promise.all([
                      cache.invalidateQueries({ queryKey, exact: true }),
                      cache.invalidateQueries({ queryKey: ["home-deals"], exact: true }),
                    ])
                  }
                />
                <FirstTimeSenders show={settled} phone={phone} readOnly={readOnly} />
                <PartnerActivity show={settled && ownDesk} />
                {settled && (
                  <header className="home-band">
                    <h2 tabIndex={-1}>Your Moves</h2>
                    <fieldset className="v2-segmented" aria-label="Filter Your Moves">
                      {(
                        [
                          ["all", "All"],
                          ["email", "Email"],
                          ["tasks", "Tasks"],
                          ["leads", "Leads"],
                        ] as const
                      ).map(([value, label]) => {
                        const count = filterCount(value);
                        return (
                          <button
                            key={value}
                            type="button"
                            className="v2-segment"
                            aria-pressed={filter === value}
                            aria-disabled={openingLocked || undefined}
                            data-empty={count === 0 || undefined}
                            data-shortcut-filter={value === filter ? "" : undefined}
                            onClick={() => {
                              if (openingLocked || value === filter) return;
                              lastGroup.current = null;
                              setFilter(value);
                              setStaleWork(null);
                              setMoveId(null);
                              setWatchNote(null);
                              if (value !== "leads") pickOutreach(null);
                              setSheetOpen(false);
                              setReviewing(null);
                            }}
                          >
                            {label} <span className="v2-count">{count}</span>
                          </button>
                        );
                      })}
                    </fieldset>
                  </header>
                )}
                <button type="button" hidden ref={reopenEvidence} className="v2-btn v2-btn--quiet">
                  Reopen record
                </button>
                {settled && (
                  <div className="home-move-list">
                    {query.data && "inquiry_count" in query.data && query.data.inquiry_count && showOutreach && (
                      <a className="v2-btn v2-btn--secondary" href="/leads?inquiries=1">
                        Inquiries awaiting a response ({query.data.inquiry_count})
                      </a>
                    )}
                    {leadsOnly && (outreachDraftCount > 0 || outreach.confirmed) && (
                      <section className="home-move-group" aria-label="Today’s outreach">
                        <h3 className="home-group-heading">
                          Today’s outreach{" "}
                          {outreachDraftCount > 0 && <span className="v2-count">{outreachDraftCount} ready</span>}
                        </h3>
                        <DailyOutreachRows outreach={outreach} locked={openingLocked} />
                      </section>
                    )}
                    {leadsOnly && callList.length > 0 && (
                      <Suspense fallback={null}>
                        <DailyCallList
                          items={callList}
                          readOnly={readOnly}
                          live={resolveDealroomBoot(location).mode === "live"}
                        />
                      </Suspense>
                    )}
                    {groupedDesk ? (
                      <>
                        {groupedDesk.map((group) => renderRankedRow(group.primary, group))}
                        {filter === "all" && <DailyOutreachRows outreach={outreach} locked={openingLocked} />}
                      </>
                    ) : (
                      moveGroups.map((bucket) => {
                        const groupsInBucket = (groupedMoves ?? []).filter((group) => group.group === bucket);
                        const todayOutreach = filter === "all" && bucket === "Today";
                        const count =
                          groupsInBucket.reduce(
                            (sum, group) => sum + group.moves.filter((move) => move.kind !== "weekly_review").length,
                            0,
                          ) + (todayOutreach ? outreachDraftCount : 0);
                        if (!groupsInBucket.length && !count && !(todayOutreach && outreach.confirmed)) return null;
                        return (
                          <section key={bucket} aria-label={bucket} className="home-move-group">
                            <h3 className="home-group-heading">
                              {bucket} {count > 0 && <span className="v2-count">{count}</span>}
                            </h3>
                            {groupsInBucket.map(renderMoveGroup)}
                            {todayOutreach && <DailyOutreachRows outreach={outreach} locked={openingLocked} />}
                          </section>
                        );
                      })
                    )}
                    {comingUpDates.isError && (
                      <p className="home-read-message" role="status">
                        Critical dates unavailable.
                      </p>
                    )}
                    {meetings.isError && (
                      <p className="home-read-message" role="status">
                        Meeting reviews unavailable.
                      </p>
                    )}
                    {!meetings.isError && meetings.data?.incomplete && (
                      <p className="home-read-message" role="status">
                        Check Outlook for missing meetings.
                      </p>
                    )}
                    {incomplete?.map((label) => (
                      <p key={label} className="home-read-message" aria-live="polite">
                        {label} unavailable.
                      </p>
                    ))}
                    {[...new Set(desk.data?.unavailable)].map((label) => (
                      <p key={label} className="home-read-message" aria-live="polite">
                        {label} unavailable.
                      </p>
                    ))}
                    {showEmpty && <p className="home-read-message">{emptyText}</p>}
                  </div>
                )}
              </>
            )}
          </section>
          <section className="home-focus" aria-label="Selected move">
            <div>
              <div className="home-move-detail">
                <EditContext value={edits.current} key={active ? "vendor" : "all"}>
                  {settled && watchNote && paneShown ? (
                    renderWatchNote(watchNote)
                  ) : settled && showOutreach && pickedOutreach ? (
                    <DailyOutreachDetail outreach={outreach} phone={phone} />
                  ) : settled && chosenDesk?.kind === "doc_work" && paneShown && chosenWork ? (
                    <DocWorkCard
                      key={chosenWork.id}
                      work={chosenWork}
                      rankReason={chosenDesk.rank.rank_reason}
                      phone={phone}
                      close={closeSheet}
                      disabled={quickDisabled}
                      readOnly={readOnly}
                      actor={writable}
                      docLinkRequest={docLinkRequest}
                      groupSwitcher={activeGroupSwitcher}
                      saving={savingCard}
                      changed={async (work) => {
                        setStaleWork({ ...chosenDesk, work });
                        const current = await refreshDocWork();
                        return current?.ready.find(({ id }) => id === work.id);
                      }}
                      decided={(work, message, undo) => {
                        setDocWorkNotice({ message, undo });
                        setStaleWork(null);
                        const remaining = activeDeskGroup
                          ? activeDeskGroup.rows.filter((row) => row.id !== chosenDesk.id)
                          : [];
                        const nextInGroup = activeDeskGroup
                          ? nextMemberInGroup(
                              activeDeskGroup.rows.map((row) => row.id),
                              chosenDesk.id,
                              remaining,
                            )
                          : undefined;
                        if (nextInGroup) {
                          setMoveId(nextInGroup.id);
                          setReviewing(
                            nextInGroup.kind === "move" && nextInGroup.move.kind === "item"
                              ? nextInGroup.move.item
                              : null,
                          );
                        } else {
                          setMoveId(null);
                          closeSheet();
                        }
                        cache.setQueryData<Awaited<ReturnType<typeof readRankedDesk>>>(
                          deskKey,
                          (value) =>
                            value && {
                              ...value,
                              ranked: value.ranked.filter(
                                (rank) => rank.kind !== "doc_work" || rank.record.ref.id !== work.id,
                              ),
                              ready: value.ready.filter(({ id }) => id !== work.id),
                            },
                        );
                        void refreshDocWork();
                      }}
                    />
                  ) : settled && chosenDesk?.kind === "doc_work" && paneShown ? (
                    <p className="home-read-message" role="status">
                      Doc work details are unavailable. Refresh Home to try again.
                    </p>
                  ) : settled && chosenMove && paneShown ? (
                    renderMoveFocus(chosenMove)
                  ) : null}
                </EditContext>
              </div>
            </div>
          </section>
          {!phone && (noticeBanner || inboxError || readStatus) && (
            <div className="home-status">
              {noticeBanner}
              {inboxError}
              {readStatus}
            </div>
          )}
        </div>
      )}
      {redesigned && (
        <HomeEvidencePanel
          hostRef={workspace}
          reopenRef={reopenEvidence}
          controller={recordPanel}
          partner={actor ?? null}
          readItem={readHomeEvidence}
        />
      )}
      {home && !redesigned && (
        <HomeGrid snapshot={query.data}>
          <div className="home-column">
            {query.isPending && <PlaceholderTile />}
            <CardTile
              title="Reminders"
              grouped
              rows={drawn.reminders}
              count={tiles.reminders.length}
              pinned={pinnedReminder}
              current={reviewing?.item_id || item_id}
              row={row}
            />
          </div>
          <div className="home-column">
            {query.isPending && <PlaceholderTile />}
            <CardTile
              title="Inbox"
              rows={drawn.inbox}
              count={tiles.inbox.length}
              pinned={pinnedTile === "inbox" ? reviewing : null}
              current={reviewing?.item_id || item_id}
              row={row}
            />
            <CardTile
              title="In motion and waiting"
              rows={drawn.waiting}
              count={tiles.waiting.length}
              pinned={pinnedTile === "waiting" ? reviewing : null}
              current={reviewing?.item_id || item_id}
              row={row}
            />
          </div>
        </HomeGrid>
      )}
      {(!redesigned || phone) && readStatus}
      {!home && !query.data?.engine_marks && picked.length > 0 && (
        <div role="toolbar" className="inbox-bulk" aria-label="Selected cards">
          <strong>{picked.length} selected</strong>
          <button
            type="button"
            disabled={busy || !!reviewing || picked.length > 100}
            onClick={() => act("settle", picked)}
          >
            Hide selected
          </button>
          <button
            type="button"
            disabled={busy || !!reviewing || picked.length > 100}
            onClick={() => act("unsettle", picked)}
          >
            Show selected
          </button>
          <button
            type="button"
            disabled={busy || !!reviewing || picked.length > 100}
            onClick={(event) => {
              snoozeOpener.current = event.currentTarget;
              openSnooze(picked);
            }}
          >
            Snooze selected
          </button>
          <button type="button" onClick={() => select(new Set())}>
            Clear
          </button>
        </div>
      )}
      {dropping && (
        <DropReason
          title={dropping.item.title}
          draft={drafts.dropReason(dropping.item.item_id)}
          category={dropCategoryForItem(dropping.item)}
          cancel={() => {
            flushSync(() => setDropping(null));
            dropping.opener.focus();
          }}
          confirm={(reason) => {
            const item = dropping.item;
            setDropping(null);
            if (item.covers) saveCovers(item, { change: "drop", reason });
            else void run({ request: dropCommand(item, reason), before: [item] });
          }}
        />
      )}
      {snooze && (
        <SnoozeMenu
          count={snooze.items.length}
          error={snooze.error}
          cancel={cancelSnooze}
          choose={(day) => {
            const until = snoozeUntil(day);
            if (Date.parse(until) <= Date.now()) {
              setSnooze({ ...snooze, error: "That day's 8:00 AM has passed. Choose a later day." });
              return;
            }
            const rows = snooze.items;
            setSnooze(null);
            const [only] = rows;
            if (rows.length === 1 && only?.covers) saveCovers(only, { change: "snooze", until });
            else act("snooze", rows, until);
          }}
        />
      )}
      {!home && (
        <footer className="inbox-footer">
          Use ↑ ↓ to move between cards. On your phone, swipe right to{" "}
          {(query.data?.engine_marks ?? engineHome) ? "wake a snoozed card" : "hide or wake"}, left to snooze.
        </footer>
      )}
    </section>
  );
}
function CoveredHome({
  search,
  itemId,
  returnHome,
}: {
  search: string;
  itemId: string | null;
  returnHome: () => void;
}) {
  const cache = useQueryClient();
  const covered = useQuery({
    queryKey: ["covered-home", itemId],
    queryFn: ({ signal }) => readCoveredDashboard(signal, itemId),
    gcTime: 0,
    staleTime: 0,
  });
  const inFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<TakeRequest | null>(null);
  const [notice, setNotice] = useState<{ text: string; conflict?: true } | null>(null);
  const ready = !covered.isPending;
  useEffect(() => {
    const host = document.getElementById("homeRoot");
    if (ready && host) markHomeReady(host);
  }, [ready]);

  async function take(request: TakeRequest) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setNotice(null);
    try {
      const refusal = await takeCoveredStep(request);
      setPending(null);
      if (!refusal) void cache.invalidateQueries({ queryKey });
      await covered.refetch();
      setNotice(refusal ? { text: refusal, conflict: true } : { text: "Step moved to your Home." });
    } catch (error) {
      setPending(request);
      setNotice({ text: message(error), conflict: true });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function row(card: CoveredCard) {
    const exact = new URLSearchParams(search);
    exact.set("card", card.item_id);
    return (
      <article className="inbox-row" key={cardKey(card)}>
        <div className="inbox-copy">
          <h3>
            {itemId ? (
              card.title
            ) : (
              <Link to={`?${exact}`} replace>
                {card.title}
              </Link>
            )}
          </h3>
          {card.waiting_reason && <p className="inbox-why">{card.waiting_reason}</p>}
          {!repeatsTitle(card.title, card.presentation?.why) && <p className="inbox-why">{card.presentation?.why}</p>}
          {card.takeable.map((step) => {
            const record = step.record_name ?? (step.action_id === card.action_id ? card.context_label : null);
            return (
              <div className="home-covered-step" key={step.action_id}>
                {record && <span>{record}</span>}
                <button
                  type="button"
                  aria-label={record ? `Take this for ${record}` : undefined}
                  disabled={saving || !!pending || covered.isError || covered.isFetching}
                  onClick={() => void take({ step, idempotencyKey: crypto.randomUUID() })}
                >
                  Take this
                </button>
              </div>
            );
          })}
        </div>
      </article>
    );
  }

  const data = covered.data;
  const all = new URLSearchParams(search);
  all.delete("card");
  return (
    <section className="home-inbox home-covered" aria-label="Covered Home">
      <HomeActions today={day(new Date())} />
      <header className="home-cover-toolbar">
        <h2>{data ? `Covering ${data.partner}’s shared work` : "Covered Home"}</h2>
        <button type="button" disabled={saving} onClick={returnHome}>
          Return to my Home
        </button>
      </header>
      {itemId && (
        <Link to={`?${all}`} replace>
          Back to shared work
        </Link>
      )}
      {notice && (
        <div role={notice.conflict ? "alert" : "status"} className="home-cover-notice">
          <p>{notice.text}</p>
          {pending && (
            <button type="button" disabled={saving} onClick={() => void take(pending)}>
              Retry same request
            </button>
          )}
        </div>
      )}
      {covered.isPending && <p role="status">Loading shared work…</p>}
      {covered.isError && (
        <p role="alert">
          Shared work could not be loaded.{" "}
          <button type="button" disabled={covered.isFetching || saving} onClick={() => void covered.refetch()}>
            Retry
          </button>
        </p>
      )}
      {data?.missing && <p role="status">This shared step is unavailable.</p>}
      {data && !data.missing && !data.reminders.length && !data.waiting.length && (
        <p role="status">No shared steps to cover.</p>
      )}
      {data && (
        <HomeGrid snapshot={data}>
          <div className="home-column">
            <CardTile
              title="Reminders"
              rows={data.reminders}
              count={data.reminders.length}
              current={itemId ?? undefined}
              grouped
              row={row}
            />
          </div>
          <div className="home-column">
            <CardTile
              title="In motion and waiting"
              rows={data.waiting}
              count={data.waiting.length}
              current={itemId ?? undefined}
              row={row}
            />
          </div>
        </HomeGrid>
      )}
    </section>
  );
}

function Home(props: InboxProps) {
  const { search } = useLocation();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const query = new URLSearchParams(search);
  const covering = query.get("cover") === "other";
  const engineHome = document.documentElement.hasAttribute("data-home-today-from-engine");
  function switchHome(cover: boolean) {
    const next = new URLSearchParams(search);
    next.delete("card");
    if (cover) {
      void cache.invalidateQueries({ queryKey, refetchType: "none" });
      next.set("cover", "other");
    } else next.delete("cover");
    void navigate({ search: next.toString() }, { replace: !cover });
  }
  useLayoutEffect(() => {
    if (covering || props.readOnly) {
      clearVendorSession();
      cache.removeQueries({ queryKey: ["home-marketing"] });
    }
  }, [covering, props.readOnly, cache]);
  if (covering && engineHome) {
    const itemId = query.get("card");
    return <CoveredHome key={itemId} search={search} itemId={itemId} returnHome={() => switchHome(false)} />;
  }
  return <Inbox key={props.actor} {...props} coverPartner={engineHome ? () => switchHome(true) : undefined} />;
}

/** The review a ranked row links to, opened in the Home pane with its own decisions. */
function PaneReview({
  itemId,
  exact,
  client,
  docLinkRequest,
  drafts,
  readOnly,
  finish,
}: {
  itemId: string;
  exact: boolean;
  client: InboxClient["linkedReview"];
  docLinkRequest: DocLinkRequest | undefined;
  drafts: DraftEdits;
  readOnly: boolean;
  finish: () => void;
}) {
  const { data, isPending, refetch } = useQuery({
    queryKey: ["home-linked-review", itemId, exact],
    queryFn: ({ signal }) => client.read(itemId, signal, exact),
  });
  if (!data) return <p role="status">{isPending ? "Loading review…" : "This review is unavailable."}</p>;
  if (data.state === "deal")
    return (
      <a className="v2-btn v2-btn--secondary" href={data.href}>
        Open proposal in Deals
      </a>
    );
  if (data.state !== "active")
    return <p role="status">{reviewDispositionLabel(data.state, itemId.startsWith("reply_draft:"))}</p>;
  return (
    <ReviewCard
      key={draftReference(data.item)?.id ?? data.item.item_id}
      item={data.item}
      embedded
      docLinkRequest={docLinkRequest}
      readOnly={readOnly || isWaitingCard(data.item)}
      allowScheduleActions={true}
      client={client.client}
      drafts={drafts}
      confirmed={() => void refetch()}
      close={finish}
    />
  );
}

function LinkedReview({
  itemId,
  client,
  docLinkRequest,
  drafts,
  exact,
}: {
  itemId: string;
  client: InboxClient["linkedReview"];
  exact: boolean;
  docLinkRequest: DocLinkRequest | undefined;
  drafts: DraftEdits;
}) {
  const { data, isPending, refetch } = useQuery({
    queryKey: ["home-linked-review", itemId, exact],
    queryFn: ({ signal }) => client.read(itemId, signal, exact),
  });

  useEffect(() => {
    if (data?.state === "deal") location.replace(data.href);
    else if (data && data.state !== "active" && itemId.startsWith("reply_draft:")) {
      const id = itemId.slice("reply_draft:".length).toLowerCase();
      if (!drafts.decisionReplies.has(id)) drafts.engine.write(id, null);
    }
  }, [data, drafts, itemId]);

  if (!data)
    return (
      <>
        <p role="status">{isPending ? "Loading review…" : "This review is unavailable."}</p>
        <a href="/">Back to Home</a>
      </>
    );

  if (data.state === "deal") return <a href={data.href}>Open proposal in Deals</a>;

  if (data.state !== "active")
    return (
      <>
        <p role="status">{reviewDispositionLabel(data.state, itemId.startsWith("reply_draft:"))}</p>
        {data.reason && <p>{data.reason}</p>}
        <a href="/">Back to Home</a>
      </>
    );

  const waiting = isWaitingCard(data.item);
  return (
    <>
      <h1>{data.item.title}</h1>
      {waiting && (
        <>
          <p role="status">{snoozeLabel(data.item) ?? data.item.waiting_reason}</p>
          <a href="/">Back to Home</a>
        </>
      )}
      <ReviewCard
        key={draftReference(data.item)?.id ?? data.item.item_id}
        item={data.item}
        docLinkRequest={docLinkRequest}
        readOnly={waiting}
        allowScheduleActions={true}
        client={client.client}
        drafts={drafts}
        confirmed={() => void refetch()}
        close={() => location.assign("/")}
      />
    </>
  );
}

function InboxCard({ client, docLinkRequest, drafts }: InboxProps) {
  const { item_id } = useParams();
  const exact = new URLSearchParams(useLocation().search).get("exact") === "1";
  if (item_id?.startsWith("suggestion:") || item_id?.startsWith("reply_draft:"))
    return (
      <LinkedReview
        key={item_id}
        itemId={item_id}
        exact={exact}
        client={client.linkedReview}
        docLinkRequest={docLinkRequest}
        drafts={drafts}
      />
    );
  return <Inbox client={client} docLinkRequest={docLinkRequest} drafts={drafts} />;
}

export function mountInbox(
  host: HTMLElement,
  client: InboxClient,
  docLinkRequest?: DocLinkRequest,
  drafts = createDraftEdits(),
  actor?: InboxProps["actor"],
  readOnly = false,
) {
  const query = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 60_000,
        gcTime: 0,
        // eslint-disable-next-line no-restricted-syntax -- Single refresh lifecycle owns automatic reads; Query retries and built-in focus/reconnect reads are disabled.
        retry: false,
        refetchOnWindowFocus: false,
        // eslint-disable-next-line no-restricted-syntax -- Single refresh lifecycle owns automatic reads; Query retries and built-in focus/reconnect reads are disabled.
        refetchOnReconnect: false,
        networkMode: "always",
      },
      // eslint-disable-next-line no-restricted-syntax -- Single refresh lifecycle owns automatic reads; Query retries and built-in focus/reconnect reads are disabled.
      mutations: { retry: false, networkMode: "always" },
    },
  });
  const root = createBoundedRoot(host, "home");
  let retired = false;
  addEventListener(
    "doctorcre-session-invalidated",
    () => {
      retired = true;
      query.clear();
      root.unmount();
    },
    { once: true },
  );
  void homeSnapshotStore(readOnly).then((snapshotStore) => {
    if (retired) return;
    const props = { client, docLinkRequest, drafts, actor, readOnly, snapshotStore };
    const inbox: ReactNode = <Inbox {...props} />;
    root.render(
      <QueryClientProvider client={query}>
        <BrowserRouter>
          <Routes>
            <Route path="/" element={<Home {...props} />} />
            <Route path="/inbox" element={inbox} />
            <Route path="/inbox.html" element={inbox} />
            <Route path="/inbox/card/:item_id" element={<InboxCard {...props} />} />
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>,
    );
  });
}

// Boot has already loaded and verified the session, so this resolves before the first render needs it.
async function homeSnapshotStore(readOnly: boolean): Promise<TextDraft | undefined> {
  if (readOnly) return undefined;
  try {
    const { privateSession } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
    return privateSession()?.deviceTextDraft("home-snapshot");
  } catch (error) {
    reportAppFailure("Could not open the saved Home.", error);
  }
}
