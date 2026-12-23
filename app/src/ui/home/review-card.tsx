import {
  Fragment,
  type ReactNode,
  type Ref,
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { DraftText } from "../../../../shared/doc.ts";
import { CurrentCallStep, callStepConflict, seenCallStep } from "../call-suggestion-step.tsx";
import type { DocLinkRequest } from "../doc-link.ts";
import { DraftSteering } from "../draft-steering.tsx";
import { submitOnEnter } from "../keyboard-input.ts";
import { SendOutcomeBadge } from "../send-outcome-badge.tsx";
import type { CardObjective, ReviewDisplay } from "./card-triage.ts";
import {
  type DraftEdit,
  type DraftEdits,
  editDraftBody,
  manualDraft,
  readDraftProvenance,
  rebaseDraftProvenance,
  serializeDraftProvenance,
  unchangedDraft,
} from "./draft-edits.ts";
import { DropReason } from "./drop-reason.tsx";
import { type DropCategory, dropCategoryForKey, reasonlessDrop } from "./drop-reasons.ts";
import { FirstReply, useComposer, useEmailEditor } from "./email-composer.tsx";
import { type EmailQuoteSelection, formatReplyQuote } from "./email-quote.ts";
import {
  draftReference,
  type FilingReasonRefusal,
  filingReasonRefusal,
  proposalRefusal,
  type ReplyEvidence,
  refusedReplyEvidence,
  type Suggestion,
} from "./engine-review.ts";
import { FilingControls, type FilingDestination, filingDeclineReason, renderFilingGroups } from "./filing-controls.tsx";
import {
  object,
  type ReviewClient,
  type ReviewItem,
  type ReviewRequest,
  type Snapshot,
  type TaskReceipt,
} from "./inbox.tsx";
import { attachmentUnavailableMessage, postScheduleAction, replySender, scheduleErrorText } from "./reply-schedule.ts";
import { ScheduledSendStatus, SendLaterPicker } from "./reply-schedule-panel.tsx";
import { type Operation, reviewError } from "./review.ts";
import {
  ActiveProposalSource,
  DraftReplyWithDoc,
  DueDate,
  emailDate,
  type JumpToEmail,
  keepSuggestionOwners,
  type Review,
  ReviewSource,
  recipientFields,
  reviewDealId,
  reviewDispositionLabel,
  SuggestionDates,
  type SuggestionEdit,
  SuggestionHeading,
  suggestionActionLabel,
  TalkToDoc,
} from "./review-card-source.tsx";
import { sourceExcerptText } from "./source-excerpt.ts";

export { HomeDocNoticeBody, ReviewEvidence, reviewDispositionLabel } from "./review-card-source.tsx";

async function scheduleRequest(path: string, init?: RequestInit): Promise<Response> {
  const { sessionFetch } = await import(new URL("./ui-private-session.generated.js", import.meta.url).href);
  return sessionFetch(
    path,
    {
      ...init,
      signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(init?.signal ? [init.signal] : [])]),
    },
    { recheckForbidden: true },
  );
}

type State =
  | { phase: "loading" }
  | { phase: "ready" | "editing"; review: Review }
  | { phase: "submitting" | "uncertain"; review: Review; request: ReviewRequest; filingLabel?: string | undefined }
  | { phase: "conflict"; review: Review; message: string }
  | { phase: "step-conflict"; review: Review; id: string }
  | { phase: "proposal-refused"; review: Review; message: string; id: string; filing: FilingReasonRefusal | null }
  | { phase: "refused"; message: string; review?: Review }
  | { phase: "done"; message: string };
const stepConflictMessage = (proposal: Suggestion) =>
  proposal.leadStep
    ? "The lead’s next step changed before you saved. Review the current next step before accepting again."
    : callStepConflict;

const labels: Record<Operation["verb"], string> = {
  "complete-one-action": "Mark done",
  "edit-email-draft": "Save draft",
  "dismiss-email-proposal": "Decline draft",
  "submit-email-draft": "Submit reply for sending",
};
const replyActionOrder: Record<Operation["verb"], number> = {
  "submit-email-draft": 0,
  "edit-email-draft": 1,
  "dismiss-email-proposal": 2,
  "complete-one-action": 0,
};
const writesDraftText = (verb: Operation["verb"]) => verb === "edit-email-draft" || verb === "submit-email-draft";

type Props<Item extends ReviewItem> = {
  item: Item;
  liveVersion?: string | undefined;
  decisionBasis?: string | undefined;
  readOnly?: boolean;
  saveLock?: { disabled: boolean; canSave?: () => boolean } | null;
  allowScheduleActions?: boolean;
  docLinkRequest: DocLinkRequest | undefined;
  client: ReviewClient<Item> | undefined;
  drafts: DraftEdits;
  children?: ReactNode;
  embedded?: boolean;
  triage?: {
    objectives: readonly CardObjective[];
    selected: CardObjective | undefined;
    delivery: string | null;
    today: string;
    disabled: boolean;
    canSave(): boolean;
    direction?(objective: CardObjective): string | undefined;
    filingDismiss: Ref<() => void>;
    filingReady(ready: boolean): void;
    sender(address: string | null): void;
    filed(label: string): void;
    refresh(): void;
    openDraft(id: string, unsaved?: DraftText): Promise<void>;
    unsaved: DraftText | undefined;
    readback(item: Item, request: ReviewRequest): Promise<Item | null>;
    select(id: string): void;
    display(value: ReviewDisplay | null): void;
  };
  openItem?: (opener: HTMLButtonElement) => void;
  /** The close button's name when the pane covers the list, as on a phone. */
  closeLabel?: string | undefined;
  close(): void;
  /** After a save the inbox read confirmed: returns the item when it stays open with decisions left. Closes unless given. */
  finished?(): Item | null;
  /** Where the item sits in its tile, with Next when another item follows. */
  position?: { at: number; of: number; next: (() => void) | undefined } | undefined;
  blockSwitching?(value: boolean): void;
  busy?(value: boolean): void;
  confirmed?(item: Item | null, receipt?: TaskReceipt, snapshot?: Snapshot, keepOpen?: boolean): void | Promise<void>;
};

export function ReviewCard<Item extends ReviewItem>({
  item,
  liveVersion,
  decisionBasis,
  embedded = false,
  triage,
  readOnly = false,
  saveLock,
  allowScheduleActions = true,
  docLinkRequest,
  client,
  drafts,
  closeLabel,
  close,
  finished = () => {
    close();
    return null;
  },
  position,
  blockSwitching,
  busy,
  confirmed,
  children,
  openItem,
}: Props<Item>) {
  const engineDraftId = item.engine_marks ? draftReference(item)?.id : undefined;
  const legacyDraftId =
    item.review_reference?.kind === "reply_draft" && "source_id" in item && typeof item.source_id === "string"
      ? item.source_id
      : null;
  const draftId = engineDraftId ?? legacyDraftId;
  const edits = item.engine_marks ? drafts.engine : drafts.legacy;
  const [draftEdits, setDraftEdits] = useState(() => (draftId ? edits.read(draftId) : undefined));
  const composer = useComposer();
  const memory = decisionBasis ? undefined : composer?.memory;
  const [previous, setPrevious] = useState<DraftEdit | undefined>(memory?.previous);
  function updateDraftEdits(edit: DraftEdit | null, undo?: DraftEdit) {
    if (memory) {
      memory.previous = undo;
      if (staleEdit) {
        delete memory.source;
        delete memory.stale;
      }
    }
    setPrevious(undo);
    if (!draftId) return;
    if (decisionBasis && edit) drafts.decisionReplies.add(draftId);
    edits.write(draftId, edit);
    setDraftEdits(edit ?? undefined);
  }

  const [state, setState] = useState<State>({ phase: "loading" });
  const previousReview = useEffectEvent(() => ("review" in state ? state.review : null));
  const [refusedEvidence, setRefusedEvidence] = useState<{ version: unknown; evidence: ReplyEvidence } | null>(null);
  const newerReply = useRef<HTMLQuoteElement>(null);
  const [reason, setReason] = useState("");
  const [recipientChanges, setRecipientChanges] = useState<Partial<Record<"to" | "cc", string>>>({});
  const recipientsEdited = recipientChanges.to !== undefined || recipientChanges.cc !== undefined;
  function changeRecipient(field: "to" | "cc", value: string) {
    setRecipientChanges((current) => ({ ...current, [field]: value }));
  }
  const [drop, setDrop] = useState<{
    id: string;
    title: string;
    heading?: string;
    category: DropCategory | null;
    opener: HTMLButtonElement;
    confirm(reason: string): void;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [replyQuote, setReplyQuote] = useState<EmailQuoteSelection | null>(null);
  const [more, setMore] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleZone, setScheduleZone] = useState<string | undefined>(undefined);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const lock = useRef(false);
  const alive = useRef(true);
  const host = useRef<HTMLElement>(null);
  const jumpToEmail = useRef<JumpToEmail>(null);
  const sourceHeadingId = useId();
  const form = useRef<HTMLFormElement>(null);
  const draftSubject = useRef<HTMLInputElement>(null);
  const draftBody = useRef<HTMLTextAreaElement>(null);
  const focusDraftSubject = useRef(false);
  const focusDraftBody = useRef(false);
  const anchor = useRef(item);
  const dashboardItem = triage ? item : null;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!embedded) host.current?.focus();
    const changed = dashboardItem && dashboardItem !== anchor.current;
    if (!client || (lock.current && !changed)) return;
    const controller = new AbortController();
    const prior = changed ? previousReview() : null;
    if (changed) {
      anchor.current = dashboardItem;
      setState({ phase: "loading" });
    }
    void client
      .load(anchor.current, controller.signal)
      .catch(async (error: unknown) => {
        const draft = draftReference(anchor.current);
        if (controller.signal.aborted || decisionBasis || !draft || reviewError(error).kind !== "conflict") throw error;
        const current = await client.current(anchor.current);
        if (draftReference(current)?.id !== draft.id) throw error;
        const review = await client.load(current, controller.signal);
        if (!controller.signal.aborted) anchor.current = current;
        return review;
      })
      .then((review) => {
        if (controller.signal.aborted) return;
        setState({ phase: "ready", review: prior ? keepSuggestionOwners(prior, review) : review });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setState({
            phase: "refused",
            message:
              reviewError(error).kind === "uncertain"
                ? "Could not load this review. Close and try again."
                : reviewError(error).message,
          });
      });
    return () => controller.abort();
  }, [client, dashboardItem, decisionBasis, embedded]);
  const waiting = state.phase === "submitting" || lock.current;
  // Opening another review would replace this one while its save is unresolved.
  const holding = waiting || state.phase === "uncertain";
  useEffect(() => {
    if (embedded || drop || holding) return;
    // Anywhere on the page, so Escape still closes the item when focus has left the pane.
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [close, drop, embedded, holding]);
  useLayoutEffect(() => {
    if (!holding) return;
    blockSwitching?.(true);
    return () => blockSwitching?.(false);
  }, [holding, blockSwitching]);
  const review = "review" in state ? state.review : null;
  const thread = review && "thread" in review ? review.thread : undefined;
  const proposals = review && "proposals" in review ? (review.proposals ?? []) : [];
  const proposalLed = item.item_id.startsWith("suggestion:");
  const selectedProposal = triage && proposals.find(({ id }) => id === triage.selected?.id);
  const showReply = !triage?.selected || triage.selected.kind === "draft";
  const filing = triage?.selected?.kind === "filing";
  const [suggestionEdit, setSuggestionEdit] = useState<string | null>(null);
  const [showMore, setShowMore] = useState(false);
  const suggestionEdits = useRef(new Map<string, SuggestionEdit>());
  const savedDraft = review?.kind === "reply_draft" ? review : null;
  const delivery = savedDraft?.sendOutcome;
  const evidence =
    refusedEvidence && String(refusedEvidence.version) === savedDraft?.reference.source_version
      ? refusedEvidence.evidence
      : savedDraft?.reviewEvidence;
  const operations = readOnly
    ? []
    : review?.operations.filter((operation) => !evidence || operation.verb !== "edit-email-draft");
  const replyActions =
    triage && showReply ? operations?.sort((a, b) => replyActionOrder[a.verb] - replyActionOrder[b.verb]) : operations;
  const engineReply = Boolean(item.engine_marks && savedDraft);
  const reviewedItem = anchor.current;
  const sourceActivity = "source_activity" in reviewedItem ? reviewedItem.source_activity : null;
  const rowSourceId = object(sourceActivity) && sourceActivity.kind === "email" ? sourceActivity.id : null;
  const draftSourceId = savedDraft && "sourceActivityId" in savedDraft ? savedDraft.sourceActivityId : null;
  const answeredId =
    engineReply && (embedded || reviewedItem.item_id.startsWith("reply_draft:"))
      ? (draftSourceId ?? rowSourceId)
      : null;
  const answeredMessage = thread?.messages.find(({ id }) => id === answeredId);
  const editOperation = savedDraft?.operations.find((op) => op.verb === "edit-email-draft");
  const canSaveDraft = Boolean(editOperation && !evidence);
  const canEditDraft = canSaveDraft || Boolean(evidence && delivery?.outcome !== "failed");
  const staleEdit =
    item.engine_marks &&
    canEditDraft &&
    draftEdits &&
    savedDraft &&
    draftEdits.baseVersion !== savedDraft.reference.source_version
      ? draftEdits
      : null;
  useEffect(() => {
    if (savedDraft && engineDraftId && !canEditDraft && !evidence && !decisionBasis) {
      drafts.engine.write(engineDraftId, null);
      setDraftEdits(undefined);
    }
  }, [savedDraft, engineDraftId, canEditDraft, evidence, drafts, decisionBasis]);
  const editingDraft = Boolean(item.engine_marks && canEditDraft && draftEdits && !staleEdit);
  const draft = (!item.engine_marks || editingDraft ? draftEdits : null) ?? savedDraft;
  const editingReply = editingDraft || Boolean(staleEdit) || scheduleOpen || recipientsEdited;
  const objectives = triage?.objectives;
  useLayoutEffect(() => {
    if (!objectives) return;
    const remaining = new Set(objectives.map(({ id }) => id));
    for (const id of suggestionEdits.current.keys()) {
      if (!remaining.has(id)) suggestionEdits.current.delete(id);
    }
    if (suggestionEdit && !remaining.has(suggestionEdit)) setSuggestionEdit(null);
  }, [objectives, suggestionEdit]);
  const editingSuggestion = objectives
    ? objectives.some(({ id }) => id === suggestionEdit || suggestionEdits.current.has(id))
    : suggestionEdit !== null || suggestionEdits.current.size > 0;
  const editingDecision = editingSuggestion || scheduleOpen || recipientsEdited;
  const editing = editingDecision || editingReply;
  const editingProposal = proposals.find(({ id }) => id === suggestionEdit);
  const displayedProposal = editingProposal ?? selectedProposal;
  const proposalId = displayedProposal?.id;
  const proposalLabel = displayedProposal?.member?.subject ?? displayedProposal?.what ?? displayedProposal?.label;
  const openedSender = savedDraft?.senderAddress ?? displayedProposal?.senderAddress ?? null;
  const reportSender = triage?.sender;
  useLayoutEffect(() => {
    reportSender?.(openedSender);
    return () => reportSender?.(null);
  }, [openedSender, reportSender]);
  const reportDisplay = triage?.display;
  useLayoutEffect(() => {
    reportDisplay?.({
      editing: editingDecision ? "decision" : editingReply ? "draft" : null,
      suggestionEdit,
      proposalId,
      proposalLabel,
    });
    return () => reportDisplay?.(null);
  }, [editingDecision, editingReply, suggestionEdit, proposalId, proposalLabel, reportDisplay]);
  const relatedSteps = proposals.filter(
    (proposal) => proposal.editable && answeredId && proposal.emailId === answeredId,
  );
  const shownProposals = !triage
    ? proposals
    : editingProposal
      ? [editingProposal]
      : selectedProposal
        ? [selectedProposal]
        : showReply && savedDraft
          ? showMore
            ? relatedSteps
            : relatedSteps.slice(0, 2)
          : [];

  function editDraft({ subject, body }: Pick<DraftEdit, "subject" | "body">) {
    if (!savedDraft) return;
    let provenance = draftEdits ? (draftEdits.provenance ?? unchangedDraft) : manualDraft;
    if (!item.engine_marks) provenance = unchangedDraft;
    else if (staleEdit) provenance = rebaseDraftProvenance(provenance);
    else if (body !== draftEdits?.body) provenance = editDraftBody(provenance);
    updateDraftEdits({ subject, body, baseVersion: savedDraft.reference.source_version, provenance });
  }
  function beginDraftEdit(draft: Pick<DraftEdit, "subject" | "body">) {
    focusDraftSubject.current = true;
    editDraft(draft);
  }
  useLayoutEffect(() => {
    if (!editingDraft) return;
    if (focusDraftBody.current) {
      focusDraftBody.current = false;
      draftBody.current?.focus();
      return;
    }
    if (!focusDraftSubject.current) return;
    focusDraftSubject.current = false;
    draftSubject.current?.focus();
  }, [editingDraft]);
  function quoteInReply(selection: EmailQuoteSelection) {
    if (!draft || !canEditDraft || readOnly) return;
    focusDraftBody.current = true;
    setReplyQuote(selection);
    editDraft({ subject: draft.subject, body: formatReplyQuote(selection, draft.body) });
    if (draftBody.current) draftBody.current.focus();
  }
  const canDeclineDraft = operations?.some((op) => op.verb === "dismiss-email-proposal");
  const editable =
    !readOnly &&
    !saveLock?.disabled &&
    !triage?.disabled &&
    (state.phase === "ready" ||
      state.phase === "editing" ||
      state.phase === "proposal-refused" ||
      state.phase === "step-conflict");
  const firstEmail =
    memory &&
    triage?.selected &&
    triage.selected.kind !== "draft" &&
    !editingProposal &&
    !readOnly &&
    selectedProposal?.emailId === triage.selected.emailId &&
    selectedProposal?.emailId;
  const composing = firstEmail && composer?.available && composer.mode === "Email";
  const writing = useEmailEditor(
    memory &&
      showReply &&
      !editingProposal &&
      !readOnly &&
      canSaveDraft &&
      savedDraft &&
      engineDraftId &&
      draft &&
      !staleEdit &&
      savedDraft.draftVersion !== undefined
      ? {
          target: { kind: "reply", draft_id: engineDraftId, version: savedDraft.draftVersion },
          text: draft,
          basis: JSON.stringify([
            liveVersion,
            savedDraft.reference.source_version,
            answeredId,
            savedDraft.recipients,
            savedDraft.addresses,
            recipientChanges,
            savedDraft.attachments,
            thread,
          ]),
          disabled: !editable,
          apply: ({ subject, body, rewrite_id }) =>
            updateDraftEdits(
              {
                subject,
                body,
                baseVersion: savedDraft.reference.source_version,
                provenance: readDraftProvenance(rewrite_id),
              },
              draftEdits ?? {
                subject: draft.subject,
                body: draft.body,
                baseVersion: savedDraft.reference.source_version,
                provenance: unchangedDraft,
              },
            ),
          undo:
            previous && previous.baseVersion === savedDraft.reference.source_version
              ? () => updateDraftEdits(previous)
              : undefined,
          async refresh(signal) {
            if (!client) return;
            try {
              const current = await client.load(anchor.current, signal);
              if (!signal.aborted) setState({ phase: "ready", review: current });
            } catch (error) {
              if (!signal.aborted) triage?.refresh();
              throw error;
            }
          },
        }
      : null,
  );
  async function refreshCallStep() {
    if (!client || lock.current || (triage && !triage.canSave())) return;
    lock.current = true;
    busy?.(true);
    setMessage("Refreshing the current next step…");
    try {
      const refreshed = await client.load(anchor.current);
      if (!alive.current) return;
      setState({ phase: "ready", review: refreshed });
      if (triage && state.phase === "step-conflict") setSuggestionEdit(state.id);
      setMessage("Your edits are kept. Review the current next step before accepting again.");
    } catch {
      if (alive.current) setMessage("Could not refresh the current next step. Try again.");
    } finally {
      lock.current = false;
      busy?.(false);
    }
  }
  async function reload() {
    if (!client || lock.current || (triage && !triage.canSave())) return;
    lock.current = true;
    busy?.(true);
    setMessage("Loading the updated card. Your edits are kept.");
    try {
      const current = await client.current(anchor.current);
      if (engineDraftId && draftReference(current)?.id !== engineDraftId)
        throw Object.assign(Error("The draft changed."), { payload: { error: "version_conflict" } });
      const updated = await client.load(current);
      if (!alive.current) return;
      anchor.current = current;
      if (updated.kind === "reply_draft" && updated.reviewEvidence) setRefusedEvidence(null);
      await confirmed?.(current);
      if (!alive.current) return;
      setState({ phase: "ready", review: updated });
      setMessage(
        "Updated evidence loaded. Your edits are kept. Review the evidence and recipients before submitting again.",
      );
    } catch (error) {
      if (alive.current) setMessage(reviewError(error).message);
    } finally {
      lock.current = false;
      busy?.(false);
    }
  }
  async function run(request: ReviewRequest, detail: Review, filingLabel?: string) {
    if (!client || lock.current || (triage && !triage.canSave()) || saveLock?.canSave?.() === false) return;
    lock.current = true;
    busy?.(true);
    setState({ phase: "submitting", review: detail, request });
    setMessage("Waiting for server confirmation…");
    try {
      const homeRead =
        triage && item.engine_marks && (engineDraftId || proposals.length)
          ? (outcome: number | "already_decided" | undefined) => {
              if (filingLabel && outcome !== "already_decided") triage.filed(filingLabel);
              return triage.readback(anchor.current, request);
            }
          : undefined;
      const result = await client.run(anchor.current, request, homeRead);
      if (!alive.current) return;
      if (request.verb === "submit-email-draft" || request.verb === "dismiss-email-proposal") {
        updateDraftEdits(null);
        setReplyQuote(null);
        setRecipientChanges({});
      }
      if (request.verb === "submit-email-draft" || request.verb === "retry-engine-home-draft") setRefusedEvidence(null);
      const scheduledSubmit = request.verb === "submit-email-draft" && typeof request.args.scheduled_for === "string";
      if (!homeRead) await confirmed?.(result.item, result.receipt, result.snapshot, scheduledSubmit);
      if (request.verb === "decide-engine-home-proposal" && typeof request.args.id === "string") {
        suggestionEdits.current.delete(request.args.id);
        setSuggestionEdit(null);
      }
      if (!alive.current) return;
      if (homeRead && request.verb !== "edit-email-draft") {
        if (result.item) {
          setScheduleOpen(false);
          setMessage(
            request.verb === "decide-engine-home-proposal" && !result.alreadyResolved
              ? reviewDispositionLabel(request.args.decision === "accept" ? "done" : "dropped", false)
              : "",
          );
        } else {
          setMessage("");
          setState({ phase: "done", message: "" });
        }
        return;
      }
      if (homeRead && !result.item) {
        setMessage("");
        setState({ phase: "done", message: "Saved. Refresh unavailable." });
        return;
      }
      if (
        request.verb === "decide-engine-home-proposal" &&
        result.item &&
        (detail.kind === "reply_draft" || !result.snapshot)
      ) {
        if (detail.kind === "reply_draft") {
          const before = draftReference(anchor.current);
          const after = draftReference(result.item);
          if (!before || after?.id !== before.id || after.version !== before.version)
            throw Object.assign(Error("The draft changed."), { payload: { error: "version_conflict" } });
        }
        const refreshed = await client.load(result.item);
        if (!alive.current) return;
        anchor.current = result.item;
        setState({ phase: "ready", review: keepSuggestionOwners(detail, refreshed) });
        if (request.args.decision === "dismiss") host.current?.focus();
        setMessage(
          result.alreadyResolved
            ? ""
            : reviewDispositionLabel(request.args.decision === "accept" ? "done" : "dropped", false),
        );
        return;
      }
      if (scheduledSubmit) {
        const nextItem: Item =
          result.item ??
          Object.assign({}, anchor.current, {
            source_version: String(result.saved_version ?? anchor.current.source_version ?? ""),
          });
        const refreshed = await client.load(nextItem);
        if (!alive.current) return;
        anchor.current = nextItem;
        setScheduleOpen(false);
        setReplyQuote(null);
        setState({ phase: "ready", review: refreshed });
        setMessage("");
        return;
      }
      if (result.snapshot && request.verb !== "edit-email-draft") {
        const stays = finished();
        if (!stays) return;
        // The same card stays open, so reload its remaining decisions in place and keep unsaved text.
        const refreshed = await client.load(stays);
        if (!alive.current) return;
        anchor.current = stays;
        setState({ phase: "ready", review: keepSuggestionOwners(detail, refreshed) });
        setMessage(
          request.verb !== "decide-engine-home-proposal" || result.alreadyResolved
            ? ""
            : reviewDispositionLabel(request.args.decision === "accept" ? "done" : "dropped", false),
        );
        return;
      }
      if (request.verb === "edit-email-draft") {
        if (!result.item || (result.snapshot && result.item.source_version !== String(result.saved_version)))
          throw Object.assign(Error("The saved draft changed."), { payload: { error: "version_conflict" } });
        anchor.current = result.item;
        const next = await client.load(result.item);
        if (!alive.current) return;
        if (
          next.kind !== "reply_draft" ||
          next.operations.some((op) => op.args.base_version !== result.saved_version) ||
          next.subject !== request.args.subject ||
          next.body !== request.args.body
        )
          throw Object.assign(Error("The saved draft changed again."), { payload: { error: "version_conflict" } });
        if (memory) delete memory.source;
        updateDraftEdits(
          null,
          previous && { ...previous, provenance: manualDraft, baseVersion: next.reference.source_version },
        );
        setReplyQuote(null);
        setState({ phase: "ready", review: next });
        if (item.engine_marks) host.current?.focus();
        setMessage("Saved as a draft. Nothing was sent.");
      } else {
        setState({
          phase: "done",
          message:
            request.verb === "retry-engine-home-draft"
              ? "Pending"
              : request.verb === "submit-email-draft"
                ? item.engine_marks
                  ? "Pending"
                  : "Reply submitted to the existing sender. Delivery is not yet confirmed."
                : request.verb === "decide-engine-home-proposal"
                  ? result.alreadyResolved
                    ? "This review is finished."
                    : reviewDispositionLabel(request.args.decision === "accept" ? "done" : "dropped", false)
                  : request.verb === "dismiss-email-proposal" && item.engine_marks
                    ? reviewDispositionLabel("dropped", true)
                    : "This card is confirmed. Its current state is shown in your inbox.",
        });
        setMessage("");
      }
    } catch (error) {
      if (!alive.current) return;
      const payload = object(error) && object(error.payload) ? error.payload : null;
      if (
        request.verb === "decide-engine-home-proposal" &&
        typeof request.args.id === "string" &&
        payload?.http_status === 409 &&
        (("seen_current_step" in request.args && payload.error === "version_conflict") ||
          (payload.error === "open_step_exists" && object(payload.current_step)))
      ) {
        setState({ phase: "step-conflict", review: detail, id: request.args.id });
        setMessage("");
        host.current?.focus();
        return;
      }
      const refusal = request.verb === "decide-engine-home-proposal" ? proposalRefusal(error) : null;
      if (refusal) {
        const { id, decision, deal_id } = request.args;
        const filing = typeof deal_id === "string" ? filingReasonRefusal(error, deal_id) : null;
        setMessage("");
        setState(
          typeof id === "string" && (decision === "accept" || typeof request.args.activity_id === "string")
            ? { phase: "proposal-refused", review: detail, message: refusal, id, filing }
            : { phase: "refused", message: refusal },
        );
        if (!filing) {
          if (typeof request.args.activity_id === "string" && payload?.http_status === 409) triage?.refresh();
          host.current?.focus();
        }
        return;
      }
      if (request.verb === "submit-email-draft" || request.verb === "retry-engine-home-draft") {
        if (
          detail.kind === "reply_draft" &&
          object(error) &&
          object(error.payload) &&
          error.payload.error === "managed_transport_unavailable"
        ) {
          const managedSender = replySender({ state: error.payload.reason });
          setState({
            phase: "ready",
            review: {
              ...detail,
              managedSender,
              operations: detail.operations.filter(
                (op) => op.verb !== "submit-email-draft" || !("delivery_contract" in op.args),
              ),
            },
          });
          setMessage("Delivery is unavailable. Your reply is still open for review.");
          setScheduleOpen(false);
          return;
        }
        const version = request.args.base_version;
        const evidence = refusedReplyEvidence(error, version);
        if (evidence) {
          setRefusedEvidence({ version, evidence });
          setState({ phase: "ready", review: detail });
          setMessage("");
          return;
        }
        const attachmentRefusal =
          object(error) && object(error.payload)
            ? attachmentUnavailableMessage(
                error.payload,
                detail.kind === "reply_draft" ? detail.attachments : undefined,
              )
            : null;
        if (attachmentRefusal) {
          setState({ phase: "refused", message: attachmentRefusal });
          setMessage("");
          return;
        }
        if (object(error) && object(error.payload) && error.payload.error === "pick_another_send_time") {
          setScheduleOpen(true);
          setState({ phase: "ready", review: detail });
          setMessage("That time isn’t available in your time zone. Pick another send time.");
          return;
        }
        if (object(error) && object(error.payload) && error.payload.error === "draft_changed") {
          setState({
            phase: "conflict",
            review: detail,
            message: "This reply changed. Review the current draft before sending.",
          });
          setMessage("");
          return;
        }
      }
      const failure = reviewError(error);
      setMessage("");
      if (failure.kind === "uncertain") setState({ phase: "uncertain", review: detail, request, filingLabel });
      else if (failure.kind === "conflict") setState({ phase: "conflict", review: detail, message: failure.message });
      else
        setState({
          phase: "refused",
          message: failure.message,
          ...(writing.bound && request.verb === "edit-email-draft" && { review: detail }),
        });
    } finally {
      lock.current = false;
      busy?.(false);
    }
  }
  const draftBlocked = Boolean(staleEdit) || writing.blocked;
  const missingEvidence = Boolean(evidence && !evidence.activityId);
  function choose(op: Operation, dropReason?: string, scheduledFor?: string) {
    if (!review || !editable || lock.current || !form.current) return;
    if (writesDraftText(op.verb) && draftBlocked) return;
    if (op.verb === "submit-email-draft" && missingEvidence) return;
    if (op.verb !== "dismiss-email-proposal" && !form.current.reportValidity()) return;
    let input: Record<string, unknown> = {};
    if (writesDraftText(op.verb) && draft)
      input = {
        subject: draft.subject,
        body: draft.body,
        ...(editingDraft && draftEdits && serializeDraftProvenance(draftEdits.provenance)),
        ...(op.verb === "submit-email-draft" &&
          review.kind === "reply_draft" && {
            ...(review.attachments && { document_ids: review.attachments.map((row) => row.id) }),
            ...(review.correctRecipients && recipientFields(form.current)),
            ...(evidence?.activityId && { review_activity_id: evidence.activityId }),
            ...(scheduledFor && { delivery_contract: "managed", scheduled_for: scheduledFor }),
          }),
      };
    if (op.verb === "dismiss-email-proposal") {
      const explanation = dropReason ?? reason.trim();
      if (!explanation) {
        setMessage("Give a reason before declining this draft.");
        return;
      }
      input = { reason: explanation };
    }
    void run({ verb: op.verb, args: { ...op.args, ...input, idempotency_key: crypto.randomUUID() } }, review);
  }
  async function runScheduleAction(action: "send-now" | "cancel") {
    if (
      !client ||
      !savedDraft?.draftId ||
      savedDraft.draftVersion === undefined ||
      lock.current ||
      (triage && !triage.canSave()) ||
      saveLock?.canSave?.() === false ||
      !allowScheduleActions
    )
      return;
    lock.current = true;
    setScheduleBusy(true);
    busy?.(true);
    setMessage("Waiting for server confirmation…");
    try {
      const receipt = await postScheduleAction(scheduleRequest, savedDraft.draftId, action, {
        idempotency_key: crypto.randomUUID(),
        version: savedDraft.draftVersion,
      });
      if (!alive.current) return;
      const nextItem: Item = await client
        .current(anchor.current)
        .catch(() => Object.assign({}, anchor.current, { source_version: String(receipt.version) }));
      if (!alive.current) return;
      const refreshed = await client.load(nextItem);
      if (!alive.current) return;
      anchor.current = nextItem;
      await confirmed?.(nextItem, undefined, undefined, true);
      if (!alive.current) return;
      setState({ phase: "ready", review: refreshed });
      if (receipt.state === "cancelled") {
        setMessage("Scheduled send cancelled. You can edit this reply again.");
      } else if (receipt.state === "ready") {
        setMessage("Sending now. Delivery is pending.");
      } else if (receipt.state === "started") {
        setMessage(
          action === "cancel" ? "Sending already started, so it couldn’t be cancelled." : "Sending already started.",
        );
      } else if (receipt.state === "confirmed_sent") {
        setMessage("This reply was already sent.");
      } else {
        setMessage("This reply failed to send.");
      }
    } catch (error: unknown) {
      if (!alive.current) return;
      const hm12 = refusedReplyEvidence(error, savedDraft.draftVersion);
      if (hm12) {
        try {
          const nextItem: Item = await client.current(anchor.current).catch(() => anchor.current);
          if (!alive.current) return;
          const refreshed = await client.load(nextItem);
          if (!alive.current) return;
          anchor.current = nextItem;
          const nextVersion =
            refreshed.kind === "reply_draft" ? refreshed.reference.source_version : savedDraft.reference.source_version;
          setRefusedEvidence(
            refreshed.kind === "reply_draft" && refreshed.reviewEvidence
              ? null
              : { version: nextVersion, evidence: hm12 },
          );
          await confirmed?.(nextItem, undefined, undefined, true);
          if (!alive.current) return;
          setState({ phase: "ready", review: refreshed });
          setMessage("");
        } catch {
          if (!alive.current) return;
          setRefusedEvidence({ version: savedDraft.draftVersion, evidence: hm12 });
          setState({ phase: "ready", review: savedDraft });
          setMessage("A newer partner reply was recorded. Review it before sending.");
        }
        return;
      }
      const status = object(error) && typeof error.status === "number" ? error.status : 0;
      const payload = object(error) ? error.payload : null;
      if (object(payload) && payload.error === "managed_transport_unavailable") {
        setState({ phase: "ready", review: { ...savedDraft, managedSender: replySender({ state: payload.reason }) } });
        setMessage("");
        return;
      }
      const classified = scheduleErrorText(status, payload, savedDraft.attachments);
      if (classified.kind === "conflict") {
        setState({ phase: "conflict", review: savedDraft, message: classified.message });
        setMessage("");
      } else {
        setMessage(classified.message);
      }
    } finally {
      lock.current = false;
      setScheduleBusy(false);
      busy?.(false);
    }
  }
  function sendAgain() {
    if (!savedDraft || !delivery?.retry_eligible || !delivery.attempt_id || !editable || readOnly || lock.current)
      return;
    if (evidence && !evidence.activityId) return;
    void run(
      {
        verb: "retry-engine-home-draft",
        args: {
          proposal_id: delivery.draft_id,
          base_version: delivery.version,
          previous_attempt_id: delivery.attempt_id,
          attempt_id: crypto.randomUUID(),
          idempotency_key: crypto.randomUUID(),
          ...(evidence?.activityId && { review_activity_id: evidence.activityId }),
        },
      },
      savedDraft,
    );
  }
  function decideSuggestion(
    proposal: Suggestion,
    decision: "accept" | "dismiss",
    reason?: string,
    destination?: FilingDestination,
    dueToday?: string,
    filingLabel?: string,
  ) {
    if (!review || !form.current || !editable) return;
    const fields = new FormData(form.current);
    const saved = suggestionEdits.current.get(proposal.id);
    const what = fields.get(`${proposal.id}-what`) ?? saved?.what ?? proposal.what;
    const dueOn = dueToday ?? fields.get(`${proposal.id}-date`) ?? saved?.dueOn ?? proposal.dueOn;
    const owner = fields.get(`${proposal.id}-owner`) ?? saved?.owner ?? proposal.owner?.defaultId;
    const ownerEdit = proposal.owner?.options.find(({ id }) => id === owner && id !== proposal.owner?.defaultId);
    const activityId = proposal.filingEmailId ?? (filing && decision === "dismiss" ? proposal.emailId : null);
    const edits = decision === "accept" && proposal.editable;
    if (edits && (typeof what !== "string" || !what.trim())) {
      setMessage("Enter a next step before accepting.");
      return;
    }
    void run(
      {
        verb: "decide-engine-home-proposal",
        args: {
          id: proposal.id,
          decision,
          ...(activityId && { activity_id: activityId }),
          ...(reason && { reason }),
          ...destination,
          idempotency_key: crypto.randomUUID(),
          ...(edits && {
            edits: {
              what,
              due_on: dueOn || null,
              ...(ownerEdit && { owner_party_id: ownerEdit.id }),
            },
          }),
          ...(decision === "accept" &&
            !ownerEdit &&
            typeof what === "string" &&
            proposal.currentStep !== undefined && {
              seen_current_step: proposal.leadStep
                ? proposal.currentStep && {
                    next_step_id: proposal.currentStep.next_step_id,
                    change_id: proposal.currentStep.change_id,
                  }
                : seenCallStep(proposal.currentStep, what),
            }),
        },
      },
      review,
      filingLabel,
    );
  }
  useImperativeHandle(triage?.filingDismiss, () => () => {
    if (filing && selectedProposal?.emailId) decideSuggestion(selectedProposal, "dismiss", filingDeclineReason);
  });
  const filingReady = triage?.filingReady;
  const canDecline = Boolean(filing && selectedProposal?.emailId && editable);
  useLayoutEffect(() => {
    filingReady?.(canDecline);
    return () => filingReady?.(false);
  }, [canDecline, filingReady]);
  function canAcceptSuggestion(proposal: Suggestion) {
    return (
      proposal.canAccept &&
      !((state.phase === "proposal-refused" || state.phase === "step-conflict") && state.id === proposal.id)
    );
  }
  function suggestionDecisions(proposal: Suggestion): readonly ("accept" | "dismiss")[] {
    if (readOnly || proposal.filingChoices) return [];
    return !item.engine_marks ||
      proposal.completion ||
      (item.home_proposal_drop && (!triage || triage.objectives.length > 1))
      ? ["accept", "dismiss"]
      : ["accept"];
  }
  function renderSuggestionActions(
    proposal: Suggestion,
    collapsed: boolean,
    compact: boolean,
    dueToday: string | undefined,
  ) {
    return (
      <div className="inbox-actions">
        {!embedded && editable && docLinkRequest && review?.kind === "suggestions" && (
          <DraftReplyWithDoc item={item} proposal={proposal.id} />
        )}
        {suggestionDecisions(proposal).map((decision) => (
          <button
            key={decision}
            type="button"
            className={
              embedded
                ? decision === "dismiss"
                  ? "v2-btn v2-btn--quiet"
                  : compact
                    ? "v2-btn v2-btn--secondary"
                    : "v2-btn v2-btn--primary"
                : undefined
            }
            disabled={decision === "accept" && !canAcceptSuggestion(proposal)}
            onClick={(event) => submitSuggestion(proposal, decision, event.currentTarget, dueToday)}
          >
            {decision === "dismiss" && !item.engine_marks
              ? "Dismiss"
              : suggestionActionLabel(decision, proposal, embedded, Boolean(dueToday))}
          </button>
        ))}
        {triage && !readOnly && proposal.editable && (
          <button
            type="button"
            className="v2-btn v2-btn--quiet"
            aria-label={collapsed ? "Edit suggestion" : "Cancel suggestion edit"}
            onClick={() => {
              if (!collapsed) suggestionEdits.current.delete(proposal.id);
              setSuggestionEdit(collapsed ? proposal.id : null);
            }}
          >
            {collapsed ? "Edit" : "Cancel"}
          </button>
        )}
      </div>
    );
  }
  function submitSuggestion(
    proposal: Suggestion,
    decision: "accept" | "dismiss",
    opener: HTMLButtonElement,
    dueToday?: string,
  ) {
    if (embedded || !item.engine_marks || decision === "accept" || proposal.completion) {
      decideSuggestion(proposal, decision, undefined, undefined, decision === "accept" ? dueToday : undefined);
      return;
    }
    setDrop({
      id: proposal.id,
      title: proposal.label.toLowerCase(),
      category: dropCategoryForKey(proposal.kind),
      opener,
      confirm: (reason) => decideSuggestion(proposal, decision, reason),
    });
  }
  function renderSuggestionEditor(proposal: Suggestion, saved: SuggestionEdit | undefined, direction?: string) {
    return (
      <>
        <label>
          Next step
          <textarea
            className="home-suggestion-instruction"
            name={`${proposal.id}-what`}
            defaultValue={saved?.what ?? direction ?? proposal.what ?? ""}
            onKeyDown={(event) => {
              if (editable && !proposal.filingChoices && canAcceptSuggestion(proposal))
                submitOnEnter(event.nativeEvent, () => decideSuggestion(proposal, "accept"));
            }}
          />
        </label>
        <DueDate name={`${proposal.id}-date`} suggested={saved?.dueOn ?? proposal.dueOn ?? ""} />
        {proposal.owner && (
          <label>
            Owner
            <select name={`${proposal.id}-owner`} defaultValue={saved?.owner ?? proposal.owner.defaultId}>
              {!proposal.owner.defaultId && <option value="">Suggested owner</option>}
              {proposal.owner.options.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
      </>
    );
  }
  function renderFilingControls(proposal: Suggestion) {
    if (!proposal.filingChoices?.length || !client) return null;
    if (!proposal.filingEmailId) return <p role="status">Filing directory unavailable for this email.</p>;
    const pair = { proposal_id: proposal.id, activity_id: proposal.filingEmailId };
    return (
      <>
        <FilingControls
          key={`${proposal.id}:${proposal.filingEmailId}:${proposal.routingRevision ?? ""}`}
          pair={pair}
          revision={proposal.routingRevision}
          reasonDraft={(dealId) => drafts.filingReason(proposal.id, dealId)}
          refusal={state.phase === "proposal-refused" && state.id === proposal.id ? state : null}
          disabled={!editable}
          file={(destination, label, reason) =>
            decideSuggestion(proposal, "accept", reason, destination, undefined, label)
          }
          dismiss={
            !embedded && !readOnly ? () => decideSuggestion(proposal, "dismiss", filingDeclineReason) : undefined
          }
          refresh={triage?.refresh}
        />
        {!embedded && editable && docLinkRequest && (
          <a
            className="btn"
            href={`/doc-chats?${new URLSearchParams({
              email: pair.activity_id,
              proposal: pair.proposal_id,
              workflow: "email_filing",
            })}#${new URLSearchParams({ question: "Where should I file this email?" })}`}
          >
            Ask Doc
          </a>
        )}
      </>
    );
  }
  function renderStepComparison(proposal: Suggestion) {
    return (
      <>
        {proposal.currentStep !== undefined && (
          <CurrentCallStep
            step={proposal.currentStep}
            stale={state.phase === "step-conflict" && state.id === proposal.id}
          />
        )}
        {state.phase === "step-conflict" && state.id === proposal.id && (
          <>
            <p role="alert">{stepConflictMessage(proposal)}</p>
            <button type="button" disabled={waiting} onClick={() => void refreshCallStep()}>
              Refresh current next step
            </button>
          </>
        )}
      </>
    );
  }
  const suggestionFields = (
    <>
      {!triage && review?.kind === "reply_draft" && proposals.length > 0 && <h4>Suggestions</h4>}
      {renderFilingGroups(shownProposals, (proposal) => {
        const collapsed = Boolean(triage && proposal.editable && suggestionEdit !== proposal.id);
        const compact = collapsed && showReply && !!savedDraft;
        const savedEdit = suggestionEdits.current.get(proposal.id);
        const objective = triage?.objectives.find(({ id }) => id === proposal.id);
        const direction = objective && triage?.direction?.(objective);
        const due = savedEdit?.dueOn ?? proposal.dueOn;
        const overdue = Boolean(triage && due && due < triage.today);
        return (
          <section
            key={proposal.id}
            className={compact ? "home-compact-suggestion" : undefined}
            aria-label={proposal.member?.subject ?? proposal.label}
          >
            {!filing && (
              <SuggestionHeading
                proposal={proposal}
                compact={compact}
                collapsed={collapsed}
                edited={savedEdit}
                overdue={overdue}
              />
            )}
            <ActiveProposalSource compact={compact} filing={filing} proposal={proposal} />
            {overdue && due && triage && (
              <SuggestionDates instant={proposal.sourceDate} due={proposal.dueOn ?? due} today={triage.today} />
            )}
            {renderStepComparison(proposal)}
            {direction && (
              <p>
                <strong>Your direction</strong> · {direction}
              </p>
            )}
            {proposal.editable && !collapsed
              ? renderSuggestionEditor(proposal, savedEdit, direction)
              : !compact && (savedEdit?.what ?? proposal.what) && <p>{savedEdit?.what ?? proposal.what}</p>}
            {!readOnly && !proposal.canAccept && (
              <p>
                This step changed after the suggestion. Mark it done from the step, or choose{" "}
                {embedded ? "Keep open" : "Not yet"}.
              </p>
            )}
            {renderFilingControls(proposal)}
            {renderSuggestionActions(proposal, collapsed, compact, collapsed && overdue ? triage?.today : undefined)}
          </section>
        );
      })}
      {triage && showReply && savedDraft && !editingProposal && relatedSteps.length > 2 && (
        <button type="button" className="v2-btn v2-btn--quiet" onClick={() => setShowMore(!showMore)}>
          {showMore ? "Show fewer" : `Show ${relatedSteps.length - 2} more`}
        </button>
      )}
    </>
  );
  const evidenceProposal = editingProposal ?? selectedProposal;
  const supportReview: Review | null =
    evidenceProposal && triage
      ? evidenceProposal.thread && {
          kind: "suggestions" as const,
          operations: [],
          proposals: [evidenceProposal],
          thread: {
            ...evidenceProposal.thread,
            messages: evidenceProposal.thread.messages,
          },
        }
      : review;
  const supportingDetails = !filing && (
    <Fragment key="supporting-details">
      {!embedded && openItem && review && (
        <div className="inbox-actions">
          <button
            id={`home-evidence-${item.item_id}`}
            type="button"
            aria-haspopup="dialog"
            disabled={holding}
            onClick={(event) => openItem(event.currentTarget)}
          >
            Open item
          </button>
        </div>
      )}
      {children}
      <ReviewSource
        review={supportReview ?? null}
        key={`${item.item_id}:${thread?.messages[0]?.id}`}
        jumpToEmail={jumpToEmail}
        answeredHeading={(id) => (id === answeredId ? { id: sourceHeadingId, tabIndex: -1 } : {})}
        dealId={reviewDealId(reviewedItem)}
        reviewHref={
          reviewedItem.item_id.startsWith("reply_draft:") || reviewedItem.item_id.startsWith("suggestion:")
            ? `/inbox/card/${encodeURIComponent(reviewedItem.item_id)}`
            : null
        }
        allowQuoteActions={Boolean(item.engine_marks && !readOnly)}
        canQuoteInReply={Boolean(showReply && engineReply && canEditDraft && !readOnly)}
        onQuoteInReply={quoteInReply}
      />
    </Fragment>
  );
  const reviewAlerts = (
    <>
      {state.phase === "conflict" && (
        <>
          <p role="alert">{state.message}</p>
          <button type="button" onClick={() => void reload()}>
            Review updated card
          </button>
        </>
      )}
      {state.phase === "uncertain" && (
        <>
          <p role="alert">The result is uncertain. Your exact request is kept.</p>
          <button type="button" onClick={() => void run(state.request, state.review, state.filingLabel)}>
            {embedded ? "Check outcome" : "Retry same review request"}
          </button>
        </>
      )}
    </>
  );
  const reviewStatus = message && <p role="status">{message}</p>;
  return (
    <section
      className={embedded ? "home-inline-review home-embedded-review" : "home-inline-review"}
      ref={host}
      tabIndex={-1}
      aria-label={`Details for ${item.title}`}
      onTouchStart={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
    >
      {!embedded && (
        <header>
          <h4>{client ? "Review this card" : item.title}</h4>
          {position && (
            <span className="home-review-position">
              {position.at} of {position.of}
            </span>
          )}
          {position && position.of > 1 && (
            <button type="button" disabled={holding || !position.next} onClick={position.next}>
              Next
            </button>
          )}
          <button type="button" disabled={holding} onClick={close}>
            {closeLabel ?? (client && item.review_reference?.kind !== "action" ? "Close review" : "Close")}
          </button>
        </header>
      )}
      {triage && (triage.objectives.length > 1 || (triage.delivery && triage.objectives.length > 0)) && (
        <label className="home-objective-picker">
          <span>
            {suggestionEdit || triage.selected
              ? `${triage.objectives.findIndex(({ id }) => id === (suggestionEdit ?? triage.selected?.id)) + 1} of ${triage.objectives.length} decisions`
              : "Delivery status"}
          </span>
          <select
            aria-label="Decision"
            value={suggestionEdit ?? triage.selected?.id ?? triage.delivery ?? ""}
            disabled={triage.disabled || holding || editingReply}
            onChange={(event) => {
              setSuggestionEdit(null);
              triage.select(event.currentTarget.value);
            }}
          >
            {triage.delivery && <option value={triage.delivery}>Sending status</option>}
            {triage.objectives.map(({ id, label, kind }) => {
              const proposal = proposals.find((proposal) => proposal.id === id);
              return (
                <option value={id} key={id}>
                  {kind === "draft"
                    ? (savedDraft?.subject ?? label)
                    : (label ?? proposal?.what ?? proposal?.label ?? "Suggestion")}
                </option>
              );
            })}
          </select>
        </label>
      )}
      {client && state.phase === "loading" && <p role="status">Loading current evidence…</p>}
      {(state.phase === "refused" || state.phase === "done") && <p role="status">{state.message}</p>}
      {state.phase === "proposal-refused" && !state.filing && <p role="alert">{state.message}</p>}
      {firstEmail && triage && docLinkRequest && (
        <FirstReply
          key={firstEmail}
          email={firstEmail}
          request={docLinkRequest}
          disabled={!editable}
          openDraft={triage.openDraft}
        />
      )}
      {showReply && savedDraft && triage?.unsaved && (
        <section className="home-first-reply">
          <strong>Another draft already exists. Your edits weren’t saved.</strong>
          <label>
            Unsaved subject
            <input readOnly value={triage.unsaved.subject} />
          </label>
          <label>
            Unsaved message
            <textarea readOnly value={triage.unsaved.body} />
          </label>
        </section>
      )}
      {writing.composer}
      {savedDraft && reviewAlerts}
      {savedDraft && reviewStatus}
      {!savedDraft && !composing && supportingDetails}
      {review && !composing && (
        <form
          ref={form}
          onSubmit={(event) => event.preventDefault()}
          onChange={(event) => {
            if (suggestionEdit) {
              const fields = new FormData(event.currentTarget);
              suggestionEdits.current.set(suggestionEdit, {
                what: String(fields.get(`${suggestionEdit}-what`) ?? ""),
                dueOn: String(fields.get(`${suggestionEdit}-date`) ?? ""),
                owner: String(fields.get(`${suggestionEdit}-owner`) ?? ""),
              });
            }
            if (state.phase === "ready") setState({ phase: "editing", review });
            setMessage("");
          }}
        >
          {filing && suggestionFields}
          <fieldset disabled={!editable}>
            {(!triage || (showReply && !editingProposal && savedDraft)) && (
              <legend className={engineReply ? "home-reply-label" : undefined}>
                {review.kind === "reply_draft"
                  ? engineReply
                    ? review.replyTo
                      ? `Your reply to ${review.replyTo}`
                      : "Your reply"
                    : proposalLed
                      ? "Suggestions and reply draft"
                      : "Exact reply for review"
                  : review.kind === "suggestions"
                    ? "Suggestions"
                    : "Task"}
              </legend>
            )}
            {review.kind === "action" && <p>{review.title}</p>}
            {triage
              ? !filing && (!showReply || editingProposal) && suggestionFields
              : proposalLed && !savedDraft && suggestionFields}
            {review.kind === "reply_draft" && draft && showReply && !editingProposal && (
              <>
                {answeredMessage && (
                  <a
                    className="home-source-jump"
                    href={`#${sourceHeadingId}`}
                    onClick={(event) => {
                      event.preventDefault();
                      jumpToEmail.current?.(answeredMessage.id, sourceHeadingId);
                    }}
                  >
                    Jump to the source email
                  </a>
                )}
                {review.correctRecipients && review.recipients ? (
                  <>
                    <label>
                      To
                      <input
                        name="to"
                        type="email"
                        value={recipientChanges.to ?? review.recipients.to[0] ?? ""}
                        onChange={(event) => changeRecipient("to", event.currentTarget.value)}
                        maxLength={320}
                        required
                      />
                    </label>
                    <label>
                      CC
                      <input
                        name="cc"
                        type="email"
                        value={recipientChanges.cc ?? review.recipients.cc[0] ?? ""}
                        onChange={(event) => changeRecipient("cc", event.currentTarget.value)}
                        maxLength={320}
                        required
                      />
                    </label>
                  </>
                ) : review.addresses && !embedded ? (
                  <>
                    <p>To: {review.addresses.to || "Unavailable"}</p>
                    <p>CC: {review.addresses.cc || "Unavailable"}</p>
                  </>
                ) : review.addresses ? (
                  <p className="home-recipients">
                    <span>To: {review.addresses.to || "Unavailable"}</span>
                    <span>CC: {review.addresses.cc || "Unavailable"}</span>
                  </p>
                ) : review.recipients ? (
                  <p className="home-recipients">
                    <span>To: {review.recipients.to.join(", ")}</span>
                    <span>CC: {review.recipients.cc.join(", ")}</span>
                  </p>
                ) : (
                  <p>Send recipients are unavailable.</p>
                )}
                {embedded && recipientsEdited && (
                  <button type="button" onClick={() => setRecipientChanges({})}>
                    Cancel recipient changes
                  </button>
                )}
                {delivery && (
                  <p role="status">
                    <SendOutcomeBadge outcome={delivery.outcome} />
                    {delivery.failure_reason && <span>{delivery.failure_reason}</span>}
                  </p>
                )}
                {evidence && (
                  <section aria-label="Reply review required">
                    <h4>Review reply again</h4>
                    {evidence.reason === "newer_partner_reply" && (
                      <p>
                        A newer partner reply was recorded
                        {evidence.happenedAt && Number.isFinite(Date.parse(evidence.happenedAt))
                          ? ` on ${emailDate.format(new Date(evidence.happenedAt))}`
                          : ""}
                        .
                      </p>
                    )}
                    {evidence.body !== null && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            newerReply.current?.scrollIntoView({ block: "nearest" });
                            newerReply.current?.focus({ preventScroll: true });
                          }}
                        >
                          See it
                        </button>
                        <blockquote ref={newerReply} tabIndex={-1}>
                          {sourceExcerptText(evidence.body)}
                        </blockquote>
                      </>
                    )}
                    {!evidence.activityId && <p>The evidence needed to send this reply is unavailable.</p>}
                  </section>
                )}
                {review.managedSender &&
                  (canEditDraft ||
                    evidence ||
                    delivery?.retry_eligible ||
                    review.schedule?.kind === "waiting" ||
                    review.schedule?.kind === "releasing") && (
                    <p role="status">
                      {review.managedSender.message}
                      {!review.managedSender.ready &&
                        canEditDraft &&
                        (review.operations.some((op) => op.verb === "submit-email-draft")
                          ? " Send reply uses the existing mailbox outbox."
                          : " Your draft is saved. You can still edit it.")}
                    </p>
                  )}
                {review.statusMessage && !evidence ? (
                  <p role="status">{review.statusMessage}</p>
                ) : (
                  !delivery &&
                  !evidence &&
                  (!review.schedule || review.schedule.kind === "none") &&
                  (!review.recipients || review.managedSender?.ready !== false) &&
                  !review.operations.some((op) => op.verb === "submit-email-draft") && (
                    <p>
                      Sending unavailable:{" "}
                      {review.sendUnavailableReason || "The source record does not allow sending this draft."}
                    </p>
                  )
                )}
                {review.attachments?.map((attachment) => (
                  <p key={attachment.id}>
                    <a href={`/api/engine/documents/${encodeURIComponent(attachment.id)}`}>{attachment.name}</a>
                  </p>
                ))}
                {!item.engine_marks && (
                  <details>
                    <summary>Current saved reply</summary>
                    <p>{review.subject}</p>
                    <p>{review.body}</p>
                  </details>
                )}
                {!item.engine_marks || editingDraft ? (
                  <>
                    <label>
                      Subject
                      <input
                        ref={draftSubject}
                        value={draft.subject}
                        disabled={item.engine_marks ? !canEditDraft : !review.operations.length}
                        onChange={(event) => editDraft({ subject: event.target.value, body: draft.body })}
                        maxLength={998}
                        required
                      />
                    </label>
                    {replyQuote && (
                      <div className="home-reply-quote-chip">
                        <button type="button" className="btn" onClick={() => jumpToEmail.current?.(replyQuote.emailId)}>
                          Jump to quoted email{replyQuote.sender ? ` (${replyQuote.sender})` : ""}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          aria-label="Remove quote reference"
                          onClick={() => setReplyQuote(null)}
                        >
                          Remove
                        </button>
                      </div>
                    )}
                    <label>
                      Message
                      <textarea
                        ref={draftBody}
                        onSelect={(event) => writing.select(event.currentTarget)}
                        aria-label="Message"
                        value={draft.body}
                        disabled={item.engine_marks ? !canEditDraft : !review.operations.length}
                        onChange={(event) => editDraft({ subject: draft.subject, body: event.target.value })}
                        rows={8}
                        maxLength={20000}
                        required
                      />
                    </label>
                    {editingDraft &&
                      !writing.bound &&
                      editable &&
                      canSaveDraft &&
                      engineDraftId &&
                      draftEdits &&
                      review.draftVersion !== undefined && (
                        <DraftSteering
                          key={decisionBasis}
                          liveVersion={liveVersion}
                          owner={edits}
                          text={draftEdits}
                          target={{ kind: "reply", draft_id: engineDraftId, version: review.draftVersion }}
                          apply={({ subject, body, rewrite_id }) =>
                            updateDraftEdits(
                              {
                                subject,
                                body,
                                baseVersion: draftEdits.baseVersion,
                                provenance: readDraftProvenance(rewrite_id),
                              },
                              draftEdits,
                            )
                          }
                          undo={previous && (() => updateDraftEdits(previous))}
                        />
                      )}
                    {editingDraft && (
                      <div className={writing.active ? "home-email-unsaved" : undefined}>
                        <p role="status">Unsaved edits</p>
                        <button
                          type="button"
                          onClick={() => {
                            updateDraftEdits(null);
                            setReplyQuote(null);
                            host.current?.focus();
                          }}
                        >
                          Discard
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <div className={staleEdit ? "home-draft-comparison" : undefined}>
                    <div>
                      {staleEdit && <h4>Saved draft</h4>}
                      <p>
                        <strong>{draft.subject}</strong>
                      </p>
                      <p>{draft.body}</p>
                    </div>
                    {staleEdit && (
                      <section aria-label="Your unsaved edit">
                        <h4>Your unsaved edit</h4>
                        <p>
                          <strong>{staleEdit.subject}</strong>
                        </p>
                        <p>{staleEdit.body}</p>
                        <div className="inbox-actions">
                          {canEditDraft && (
                            <button type="button" onClick={() => beginDraftEdit(staleEdit)}>
                              Use my edits
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              updateDraftEdits(null);
                              setReplyQuote(null);
                              host.current?.focus();
                            }}
                          >
                            Discard
                          </button>
                        </div>
                      </section>
                    )}
                  </div>
                )}
                {engineReply &&
                  !writing.bound &&
                  editable &&
                  !draftEdits &&
                  canSaveDraft &&
                  previous &&
                  previous.baseVersion === review.reference.source_version && (
                    <button type="button" onClick={() => beginDraftEdit(previous)}>
                      Undo rewrite
                    </button>
                  )}
                {!embedded && engineReply && editable && !draftEdits && canSaveDraft && editOperation && (
                  <TalkToDoc
                    request={docLinkRequest}
                    href={`/doc-chats?${new URLSearchParams({
                      draft: String(editOperation.args.proposal_id),
                      version: String(editOperation.args.base_version),
                    })}`}
                  />
                )}
                {!item.engine_marks && canSaveDraft && (
                  <p>
                    Save draft sends nothing. Submit reply authorizes the existing sender to send this exact content to
                    these recipients.
                  </p>
                )}
                {canDeclineDraft && !item.engine_marks && (
                  <label>
                    Reason for declining
                    <input value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
                  </label>
                )}
              </>
            )}
          </fieldset>
          {writing.actions(
            <div className="inbox-actions">
              {!readOnly && evidence && canEditDraft && !editingDraft && !staleEdit && draft && (
                <button type="button" disabled={!editable} onClick={() => beginDraftEdit(draft)}>
                  Edit
                </button>
              )}
              {!readOnly &&
                delivery?.outcome === "failed" &&
                delivery.retry_eligible &&
                delivery.attempt_id &&
                savedDraft?.managedSender?.ready && (
                  <button
                    type="button"
                    disabled={!editable || Boolean(evidence && !evidence.activityId)}
                    onClick={sendAgain}
                  >
                    Send again
                  </button>
                )}
              {(!triage || (showReply && !editingProposal)) &&
                replyActions?.map((op) => {
                  if (triage && op.verb === "dismiss-email-proposal" && (triage.objectives.length < 2 || editing))
                    return null;
                  const startDraftEdit =
                    item.engine_marks && op.verb === "edit-email-draft" && !editingDraft && !staleEdit;
                  return (
                    <button
                      type="button"
                      key={op.verb}
                      className={op.verb === "submit-email-draft" ? "inbox-primary v2-btn v2-btn--primary" : undefined}
                      disabled={
                        !editable ||
                        (draftBlocked && !startDraftEdit && writesDraftText(op.verb)) ||
                        (op.verb === "submit-email-draft" && missingEvidence)
                      }
                      onClick={(event) => {
                        if (startDraftEdit && draft) beginDraftEdit(draft);
                        else if (embedded && op.verb === "dismiss-email-proposal") choose(op, reasonlessDrop);
                        else if (item.engine_marks && op.verb === "dismiss-email-proposal")
                          setDrop({
                            id: item.item_id,
                            title: "draft",
                            category: dropCategoryForKey("reply_draft"),
                            opener: event.currentTarget,
                            confirm: (reason) => choose(op, reason),
                          });
                        else choose(op);
                      }}
                    >
                      {startDraftEdit
                        ? "Edit"
                        : item.engine_marks && op.verb === "dismiss-email-proposal"
                          ? embedded
                            ? "Skip draft"
                            : "Drop"
                          : item.engine_marks && op.verb === "submit-email-draft"
                            ? "Send reply"
                            : labels[op.verb]}
                    </button>
                  );
                })}
              {showReply &&
                !editingProposal &&
                engineReply &&
                !readOnly &&
                savedDraft?.draftId &&
                savedDraft.managedSender?.ready &&
                (!savedDraft.schedule || savedDraft.schedule.kind === "none") &&
                operations?.some((op) => op.verb === "submit-email-draft") && (
                  <div className="home-send-later">
                    {writing.bound && (
                      <button
                        className="v2-btn v2-btn--quiet"
                        type="button"
                        aria-expanded={more}
                        onClick={() => setMore(!more)}
                      >
                        More
                      </button>
                    )}
                    <button
                      type="button"
                      aria-expanded={scheduleOpen}
                      disabled={!editable || draftBlocked || missingEvidence}
                      onClick={() => {
                        setMore(false);
                        setScheduleOpen((open) => !open);
                      }}
                    >
                      Send later
                    </button>
                  </div>
                )}
            </div>,
          )}
          {showReply &&
            !editingProposal &&
            scheduleOpen &&
            engineReply &&
            !readOnly &&
            savedDraft?.draftId &&
            savedDraft.managedSender?.ready &&
            operations?.find((op) => op.verb === "submit-email-draft") && (
              <SendLaterPicker
                draftId={savedDraft.draftId}
                disabled={!editable || waiting || draftBlocked || missingEvidence}
                request={scheduleRequest}
                primaryApprove={false}
                onClose={() => setScheduleOpen(false)}
                onApprove={(preview) => {
                  const submitOp = operations.find((op) => op.verb === "submit-email-draft");
                  if (!submitOp) return;
                  setScheduleZone(preview.time_zone);
                  setScheduleOpen(false);
                  choose(submitOp, undefined, preview.scheduled_for);
                }}
              />
            )}
          {showReply && !editingProposal && savedDraft?.schedule && savedDraft.schedule.kind !== "none" && (
            <ScheduledSendStatus
              schedule={savedDraft.schedule}
              senderReady={Boolean(savedDraft.managedSender?.ready)}
              timeZone={scheduleZone}
              busy={waiting || scheduleBusy}
              canControl={
                !triage?.disabled && allowScheduleActions && state.phase !== "conflict" && state.phase !== "uncertain"
              }
              onSendNow={() => void runScheduleAction("send-now")}
              onCancel={() => void runScheduleAction("cancel")}
            />
          )}
          {(triage ? showReply && !editingReply && !editingProposal && savedDraft : savedDraft || !proposalLed) &&
            shownProposals.length > 0 && <fieldset disabled={!editable}>{suggestionFields}</fieldset>}
        </form>
      )}
      {savedDraft && supportingDetails}
      {!savedDraft && reviewAlerts}
      {drop && (
        <DropReason
          title={drop.title}
          draft={drafts.dropReason(drop.id)}
          category={drop.category}
          {...(drop.heading && { heading: drop.heading })}
          cancel={() => {
            flushSync(() => setDrop(null));
            drop.opener.focus();
          }}
          confirm={(reason) => {
            setDrop(null);
            drop.confirm(reason);
          }}
        />
      )}
      {!savedDraft && reviewStatus}
    </section>
  );
}
