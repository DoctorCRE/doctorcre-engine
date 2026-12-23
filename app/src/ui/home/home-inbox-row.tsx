import type { ComponentProps, ReactNode, RefObject } from "react";
import { Link } from "react-router";
import type { DraftText } from "../../../../shared/doc.ts";
import type { DocExclusionTarget } from "../../../../shared/doc-exclusion-rules.ts";
import type { HomeDocNoteTarget } from "../../../../shared/home-doc-note.ts";
import type { DocLinkRequest } from "../doc-link.ts";
import type { RecordDetail } from "../primitives/pane.ts";
import { SendOutcomeBadge } from "../send-outcome-badge.tsx";
import { type CardObjective, cardNoteTarget, decisionCount } from "./card-triage.ts";
import type { DraftEdits } from "./draft-edits.ts";
import { HomeDropActions } from "./drop-reason.tsx";
import { dropCategoryForItem } from "./drop-reasons.ts";
import { markTarget } from "./engine-marks.ts";
import {
  draftCardStatus,
  draftDelivery,
  draftReference,
  draftRequiresReview,
  hasEngineReview,
  proposalIds,
} from "./engine-review.ts";
import { keepWordsWhole } from "./home-covered-review.tsx";
import {
  callDate,
  canSnooze,
  coveredNames,
  coveredSummary,
  focusedInRow,
  homeCardCue,
  isDoneStep,
  isEngineStep,
  isWaitingCard,
  quickOpener,
} from "./home-inbox-helpers.ts";
import { cardDate, holdLabel, snoozeDate, snoozeLabel, thisYearDate } from "./home-move-facts.ts";
import { PartnerAskCard } from "./home-move-panes.tsx";
import { dropTarget, homeDropTarget, type InboxItem, object, rememberChoices } from "./inbox.tsx";
import { ReviewCard } from "./review-card.tsx";
import { recordPages, recordRoutes } from "./routes.tsx";
import { cardKey, completionLabel, day, lateDays, StepChecklist, tileOf } from "./sections.tsx";
import { sourceExcerptText } from "./source-excerpt.ts";

type TaskButtonPorts = {
  redesigned: boolean;
  openingLocked: boolean;
  online: boolean;
  busy: boolean;
  editingReview: boolean;
  snoozeOpener: RefObject<HTMLElement | null>;
  openSnooze(items: readonly InboxItem[]): void;
  submitDrop(
    item: InboxItem,
    reason: string,
    target?: ReturnType<typeof homeDropTarget>,
    remember?: DocExclusionTarget,
  ): void;
  setDropping(drop: { item: InboxItem; opener: HTMLButtonElement }): void;
};

type ReviewProps = ComponentProps<typeof ReviewCard<InboxItem>>;
type ReviewTriage = NonNullable<ReviewProps["triage"]>;
type ReviewPorts = Required<Pick<ReviewProps, "client" | "blockSwitching" | "busy" | "confirmed">> & {
  revision: number;
  decisionCoverage: boolean;
  covering: boolean;
  sender: string | null;
  canDeclineFiling: boolean;
  objectivesFor(item: InboxItem): Pick<ReviewTriage, "objectives" | "selected" | "delivery">;
  triage: Pick<
    ReviewTriage,
    "canSave" | "filingReady" | "sender" | "filed" | "refresh" | "openDraft" | "readback" | "display"
  > & {
    filingDismiss: RefObject<(() => void) | null>;
  };
  directionFor(target: HomeDocNoteTarget | undefined): string | undefined;
  unsavedDraft(id: string): DraftText | undefined;
  select(item: InboxItem, id: string): void;
  position(item: InboxItem): ReviewProps["position"];
  close(): void;
  clear(): void;
  finished(item: InboxItem): InboxItem | null;
  askUpdated(remove: boolean): void;
};

export type InboxRowPorts = TaskButtonPorts & {
  home: boolean;
  reviewing: InboxItem | null;
  items: readonly InboxItem[];
  itemId: string | undefined;
  today: string;
  pending: boolean;
  hasActor: boolean;
  readOnly: boolean;
  finishedElsewhere: boolean;
  savingReview: boolean;
  gesture: RefObject<{ x: number; y: number } | null>;
  docLinkRequest: DocLinkRequest | undefined;
  drafts: DraftEdits;
  review: ReviewPorts;
  act(action: "unsnooze" | "done" | "reopen", items: readonly InboxItem[], until?: undefined, undoing?: true): void;
  finish(item: InboxItem, action: "done" | "complete"): void;
  changeStepItem(item: InboxItem, id: string, completed: boolean): Promise<void>;
  openCard(item: InboxItem, opener: HTMLElement): void;
  openEvidence(item: InboxItem, opener: HTMLButtonElement): void;
  undoAutomatic(item: InboxItem): Promise<void>;
  checkingAutomaticUndo(itemId: string): boolean;
};

type InboxRowOptions = { renderReviewOnly?: boolean; actionsOnly?: boolean; detailFacts?: RecordDetail["facts"] };

export function taskButtons(
  item: InboxItem,
  {
    redesigned,
    openingLocked,
    online,
    busy,
    editingReview,
    snoozeOpener,
    openSnooze,
    submitDrop,
    setDropping,
  }: TaskButtonPorts,
) {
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
      disabled={openingLocked || !online || (redesigned && editingReview)}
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
export function renderInboxRow(item: InboxItem, ports: InboxRowPorts, options: InboxRowOptions = {}) {
  const {
    home,
    redesigned,
    reviewing,
    items,
    itemId,
    today,
    busy,
    online,
    pending,
    hasActor,
    openingLocked,
    editingReview,
    readOnly,
    finishedElsewhere,
    savingReview,
    gesture,
    docLinkRequest,
    drafts,
    review,
    snoozeOpener,
    openSnooze,
    submitDrop,
    act,
    finish,
    changeStepItem,
    openCard,
    openEvidence,
    undoAutomatic,
    checkingAutomaticUndo,
  } = ports;
  const { renderReviewOnly = false, actionsOnly = false } = options;
  item = displayedRow(item);
  const covered = item.covers && coveredNames(item.covers);
  const { snoozable, waitingCard, wakeable, tourDone, completable, reopenable, reviewLabel } = availability();
  const { snoozeButton, dropButton } = taskButtons(item, ports);
  const presentation = item.presentation;
  const namedAction = presentation?.primaryAction;
  const feedbackReview = namedAction === "Review feedback";
  const open = reviewing?.item_id === item.item_id;
  const decisionClass = `inbox-primary v2-btn ${itemId === item.item_id ? "v2-btn--primary" : "v2-btn--secondary"}`;
  const checklist = renderChecklist();
  const reviewClient = reviewing && hasEngineReview(reviewing) ? review.client : undefined;
  const { activity, activityAt, callAt, callContact, emailAt } = rowActivity();
  const { deal, source, sourcePage, directUrl, canOpen } = rowRoutes();
  const { due, daysLate, dueCaption } = dueDetails();
  const { delivery, reviewCue, cue, deliveryMark } = deliveryDetails();
  const detail = statusDescription();
  const { waitingOn, returns } = waitingDetails();
  const hold = holdLabel(item);
  const linkedRecord = renderRecordLink();
  const compactCall = redesigned && !reviewClient && activity?.kind === "call";
  const tile = home ? tileOf(item) : null;
  const paneDone = renderPaneDone();
  const { previewReason, openedReason } = rowReasons();
  const titleId = `home-title-${item.item_id}`;
  const reasonId = `home-reason-${item.item_id}`;

  if (actionsOnly) return renderPaneActions();
  const needsReviewElement = Boolean(reviewing && (renderReviewOnly || (!redesigned && open)));
  const reviewElement = needsReviewElement && reviewing && renderReview(reviewing);
  if (renderReviewOnly)
    return (
      <>
        {reviewClient && <h3 className="sr-only">Evidence and decisions</h3>}
        {reviewElement}
      </>
    );
  return renderArticle(reviewElement);

  function displayedRow(item: InboxItem) {
    if (home && reviewing && cardKey(reviewing) === cardKey(item))
      return reviewing.checklist
        ? (items.find((current) => cardKey(current) === cardKey(reviewing)) ?? reviewing)
        : reviewing;
    return item;
  }

  function availability() {
    const snoozable = canSnooze(item);
    const waitingCard = isWaitingCard(item);
    const wakeable =
      (!home || item.disposition === "snoozed") && item.section === "snoozed" && markTarget(item.item_id);
    const tourDone = item.home_mark_drop && item.kind_label === "Tour feedback" && snoozable;
    const completable = item.action_id !== null && item.source_state === "needs_attention" && item.section === "inbox";
    const reopenable = item.section === "done" && item.undo_completion && item.action_id;
    const reviewLabel =
      item.section === "inbox" && hasEngineReview(item)
        ? item.kind_label === "Reply draft"
          ? "Review reply"
          : item.kind_label === "Call" || item.kind_label === "Suggestion"
            ? "Review suggestions"
            : null
        : null;
    return { snoozable, waitingCard, wakeable, tourDone, completable, reopenable, reviewLabel };
  }

  function rowActivity() {
    const activity = "source_activity" in item && object(item.source_activity) ? item.source_activity : null;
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
    return { activity, activityAt, callAt, callContact, emailAt };
  }

  function rowRoutes() {
    const deal = item.deal_id ? `/deals?deal=${encodeURIComponent(item.deal_id)}` : null;
    const recordedSource = recordRoutes.source(item);
    const checklistUrl = namedAction === "Open checklist item" ? recordRoutes.checklist(item) : null;
    const directUrl =
      item.knowledgeReviewUrl ??
      (home ? null : (checklistUrl ?? (isEngineStep(item) && !isDoneStep(item) ? recordedSource : null)));
    const canOpen = home || Boolean(presentation) || isDoneStep(item) || !isEngineStep(item) || directUrl !== null;
    const recordedUrl = recordedSource ? new URL(recordedSource, "https://doctorcre.invalid") : null;
    const opensEditor = recordedUrl?.searchParams.get("focus") === "next-step" && !recordedUrl.searchParams.get("step");
    const source =
      checklistUrl ?? (isDoneStep(item) && isEngineStep(item) && opensEditor ? null : recordedSource) ?? deal;
    const sourcePage = source ? recordPages.get(new URL(source, "https://doctorcre.invalid").pathname) : null;
    return { deal, source, sourcePage, directUrl, canOpen };
  }

  function dueDetails() {
    const due = item.due_on && <time dateTime={item.due_on}>{cardDate.format(new Date(item.due_on))}</time>;
    const daysLate = home
      ? (item.days_late ?? 0)
      : item.section === "inbox" && item.action_id
        ? (item.days_late ?? lateDays(item.due_on, today))
        : 0;
    const dueCaption = daysLate ? `${daysLate} day${daysLate === 1 ? "" : "s"} late` : due && <>Due {due}</>;
    return { due, daysLate, dueCaption };
  }

  function deliveryDetails() {
    const delivery = draftDelivery(item);
    const reviewCue = draftRequiresReview(item) ? "Review reply again" : null;
    const cue = home && !delivery && !reviewCue ? homeCardCue(item) : null;
    const deliveryMark = delivery && <SendOutcomeBadge outcome={delivery.outcome} />;
    return { delivery, reviewCue, cue, deliveryMark };
  }

  function statusDescription() {
    return (
      snoozeLabel(item) ||
      reviewCue ||
      draftCardStatus(item) ||
      (item.section === "done" || item.source_state === "done"
        ? completionLabel(item)
        : item.source_state === "working"
          ? (home || item.section !== "working") && "Dr. CRE is working."
          : item.source_state === "failed" && home && !presentation && "Open the card to review the failed action.")
    );
  }

  function waitingDetails() {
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
    return { waitingOn, returns };
  }

  function rowReasons() {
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
    const previewReason = (
      delivery?.failure_reason
        ? [delivery.failure_reason, ...line.filter((entry) => entry !== delivery.failure_reason)]
        : line
    )
      .filter(Boolean)
      .join(" · ");
    const openedReason =
      tile === "reminders" || feedbackReview || isDoneStep(item) ? presentation?.why || previewReason : previewReason;
    return { previewReason, openedReason };
  }

  function renderRecordLink() {
    const namedRecord = sourcePage === "deal" || sourcePage === "client" || sourcePage === "contact";
    const propertyFeedback =
      feedbackReview &&
      source &&
      sourcePage === "deal" &&
      new URL(source, "https://doctorcre.invalid").searchParams.has("property");
    return (
      source && (
        <a className="inbox-source" href={source}>
          {propertyFeedback
            ? "Open property"
            : sourcePage === "call"
              ? "Call summary"
              : (namedRecord && item.context_label) || `Open ${sourcePage}`}
        </a>
      )
    );
  }

  function renderTitle() {
    if (!canOpen) return home ? keepWordsWhole(item.title) : item.title;
    return (
      <Link
        data-shortcut-open={home ? "" : undefined}
        aria-current={itemId === item.item_id ? "true" : undefined}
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
    );
  }

  function renderChecklist() {
    return (
      item.checklist && (
        <StepChecklist
          checklist={item.checklist}
          disabled={waitingCard || busy || pending || !online || item.source_state !== "needs_attention" || !hasActor}
          change={(id, completed) => void changeStepItem(item, id, completed)}
        />
      )
    );
  }

  function renderPaneDone() {
    // The pane's Mark done is the same save as the row's circle; a loaded review offers its own.
    return (
      (redesigned || tile === "reminders") &&
      completable &&
      !tourDone &&
      !reviewClient && (
        <button
          type="button"
          className="inbox-primary v2-btn v2-btn--primary"
          data-pane-primary=""
          disabled={openingLocked}
          onClick={() => finish(item, "complete")}
        >
          Mark done
        </button>
      )
    );
  }

  function renderPaneActions() {
    if (readOnly || finishedElsewhere) return null;
    if (waitingCard)
      return (
        wakeable && (
          <button
            type="button"
            className="v2-btn v2-btn--secondary"
            disabled={openingLocked}
            onClick={() => act("unsnooze", [item])}
          >
            Wake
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
        {renderPaneDrop()}
      </>
    );
  }

  function renderPaneDrop() {
    if (!homeDropTarget(item)) return null;
    const { objectives, selected } = review.objectivesFor(item);
    return (
      <HomeDropActions
        key={item.item_id}
        category={selected?.category ?? dropCategoryForItem(item)}
        draft={drafts.dropReason(item.item_id)}
        disabled={openingLocked || editingReview || !online}
        count={decisionCount(objectives)}
        drop={(reason, remember) => submitDrop(item, reason, undefined, remember)}
        remember={homeDropTarget(item)?.kind === "card" ? rememberChoices(item, review.sender) : []}
        {...(selected?.kind === "filing" &&
          selected.emailId && {
            skipFiling: () => review.triage.filingDismiss.current?.(),
            vendorOnly: selected.vendorOnly,
            filingReady: review.canDeclineFiling,
          })}
      />
    );
  }

  function reviewKey(reviewing: InboxItem) {
    return redesigned
      ? `${cardKey(reviewing)}:${draftReference(reviewing)?.id ?? ""}:${review.revision}`
      : review.decisionCoverage
        ? [cardKey(reviewing), draftReference(reviewing)?.id, ...proposalIds(reviewing)].join(":")
        : cardKey(reviewing);
  }

  function reviewTriage(reviewing: InboxItem): ReviewTriage {
    return {
      ...review.objectivesFor(reviewing),
      today: day(new Date()),
      disabled: pending || busy || !online,
      direction: (objective: CardObjective) => {
        if (objective.kind === "suggestion") return review.directionFor(cardNoteTarget(reviewing, objective));
      },
      ...review.triage,
      unsaved: review.unsavedDraft(draftReference(reviewing)?.id ?? ""),
      select: (id: string) => review.select(reviewing, id),
    };
  }

  function renderReview(reviewing: InboxItem) {
    return (
      <ReviewCard
        key={reviewKey(reviewing)}
        item={reviewing.checklist ? item : reviewing}
        liveVersion={items.find((current) => cardKey(current) === cardKey(reviewing))?.base_version}
        docLinkRequest={docLinkRequest}
        readOnly={readOnly || waitingCard || finishedElsewhere}
        allowScheduleActions={!readOnly && !finishedElsewhere}
        client={reviewClient}
        drafts={drafts}
        blockSwitching={review.blockSwitching}
        closeLabel={review.covering ? "Back" : undefined}
        close={review.close}
        finished={() => review.finished(reviewing)}
        embedded={redesigned}
        {...(redesigned && { triage: reviewTriage(reviewing) })}
        position={home && !redesigned ? review.position(reviewing) : undefined}
        busy={review.busy}
        confirmed={review.confirmed}
      >
        {item.partnerAsk ? renderPartnerAsk() : renderReviewDetails()}
      </ReviewCard>
    );
  }

  function renderPartnerAsk() {
    return (
      <PartnerAskCard
        itemId={item.item_id}
        openRecord={redesigned ? (opener) => openEvidence(item, opener) : undefined}
        save={(busy) => {
          review.blockSwitching(busy);
          review.busy(busy);
        }}
        updated={review.askUpdated}
      />
    );
  }

  function renderReviewDetails() {
    return (
      <>
        {finishedElsewhere && <p role="status">This card was finished elsewhere.</p>}

        {renderLegacyReviewActions()}
        {home && !redesigned && waitingCard && wakeable && (
          <div className="inbox-actions">
            <button type="button" disabled={busy} onClick={() => act("unsnooze", [item])}>
              Wake
            </button>
          </div>
        )}
        {renderReviewReason()}
        {home && item.covers && <p>{coveredSummary(item.covers)}</p>}
        {item.repeatMark && <p>{item.repeatMark}</p>}
        {!finishedElsewhere && checklist}
        {renderAutomaticUndo()}
        {isDoneStep(item) && <p>{completionLabel(item)}</p>}
        {(!redesigned || (sourcePage === "call" && !compactCall)) && linkedRecord}
        {renderTourDone()}
        {renderCallEvidence()}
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
    );
  }

  function renderLegacyReviewActions() {
    return (
      home &&
      !redesigned &&
      !waitingCard &&
      !finishedElsewhere &&
      (paneDone || snoozeButton || dropButton) && (
        <div className="inbox-actions">
          {paneDone}
          {snoozeButton}
          {/* A loaded review offers its own Drop for each decision. */}
          {!reviewClient && dropButton}
        </div>
      )
    );
  }

  function renderReviewReason() {
    return home
      ? !redesigned && openedReason && <p>{openedReason}</p>
      : presentation && (feedbackReview || isDoneStep(item)) && <p>{presentation.why}</p>;
  }

  function renderAutomaticUndo() {
    return (
      !finishedElsewhere &&
      item.automaticResolution && (
        <div className="inbox-actions">
          <button type="button" disabled={savingReview || !online} onClick={() => void undoAutomatic(item)}>
            {savingReview ? "Saving…" : checkingAutomaticUndo(item.item_id) ? "Check outcome" : "Undo"}
          </button>
        </div>
      )
    );
  }

  function renderTourDone() {
    return (
      !redesigned &&
      !finishedElsewhere &&
      tourDone && (
        <div className="inbox-actions">
          <button
            type="button"
            className="inbox-primary"
            disabled={openingLocked}
            onClick={() => {
              review.clear();
              act("done", [item]);
            }}
          >
            Done
          </button>
        </div>
      )
    );
  }

  function renderCallEvidence() {
    if (!activity || reviewClient) return null;
    const quote = typeof activity?.quote === "string" ? sourceExcerptText(activity.quote) : null;
    const repeatedQuote =
      compactCall && quote && options.detailFacts?.some(({ value, clamp }) => !clamp && value.includes(quote));
    const contact = typeof activity?.contact === "string" ? `Call with ${activity.contact}` : null;
    const sourceTime = activityAt && <time dateTime={activityAt}>{snoozeDate.format(new Date(activityAt))}</time>;
    const callDeal = deal && sourcePage === "call" && <a href={deal}>{item.context_label || "Open deal"}</a>;
    return (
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
    );
  }

  function openDetails(opener: HTMLElement) {
    if (directUrl) location.assign(directUrl);
    else openCard(item, opener);
  }

  function renderDeepLink() {
    return (
      itemId === item.item_id &&
      !open && (
        <>
          {!directUrl && linkedRecord}
          {item.open_url && !source && <p role="status">This link can't be opened here.</p>}
        </>
      )
    );
  }

  function renderArticle(reviewElement: ReactNode) {
    return (
      <article
        key={cardKey(item)}
        className={presentation || isDoneStep(item) ? "inbox-row inbox-row-explained" : "inbox-row"}
        data-inbox-row={item.item_id}
        aria-labelledby={home ? `${titleId} ${reasonId}` : undefined}
        data-shortcut-card={home ? "" : undefined}
        data-current={itemId === item.item_id || undefined}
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
          if (touch.clientX > start.x && wakeable) act("unsnooze", [item]);
          else if (touch.clientX < start.x && snoozable) {
            snoozeOpener.current = event.currentTarget.querySelector("h3 a");
            openSnooze([item]);
          }
        }}
      >
        {home ? renderHomeRow() : renderInboxRowContents()}
        {!redesigned && open && reviewElement}
      </article>
    );
  }

  function renderHomeRow() {
    const edge =
      tile === "reminders" &&
      (daysLate
        ? `${daysLate} day${daysLate === 1 ? "" : "s"} late`
        : item.due_on === today
          ? "Today"
          : item.due_on &&
            (item.due_on.slice(0, 4) === today.slice(0, 4) ? thisYearDate : cardDate).format(new Date(item.due_on)));
    return (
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
            {renderTitle()}
          </h3>

          <p id={reasonId} className="inbox-why">
            {deliveryMark}
            {previewReason}
          </p>
          {item.knowledgeReviewUrl && due && <p className="inbox-context">Due {due}</p>}
          {renderDeepLink()}
          {!redesigned && !open && checklist}
        </div>
        {edge && <span className={daysLate ? "home-edge home-late" : "home-edge"}>{edge}</span>}
        {renderHomeActions()}
      </>
    );
  }

  function renderHomeActions() {
    return (
      (!open || tile === "waiting") && (
        <div className="inbox-actions">
          {tile !== "waiting" && snoozeButton}
          {tile !== "waiting" && dropButton}
          {tile === "waiting" && wakeable && (
            <button type="button" disabled={busy} onClick={() => act("unsnooze", [item])}>
              Wake
            </button>
          )}
        </div>
      )
    );
  }

  function renderInboxRowContents() {
    return (
      <>
        {renderInboxCopy()}
        {renderInboxActions()}
      </>
    );
  }

  function renderInboxCopy() {
    const statusMark = deliveryMark;
    const statusDetail = [
      delivery?.failure_reason,
      waitingOn,
      detail,
      returns,
      hold || (item.section === "held" && "On hold"),
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <div className="inbox-copy">
        <h3 tabIndex={canOpen ? undefined : -1}>{renderTitle()}</h3>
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
        {renderDeepLink()}
      </div>
    );
  }

  function renderInboxActions() {
    return (
      (!waitingCard || wakeable) && (
        <div className="inbox-actions">
          {renderNamedAction()}
          {renderInboxOpen()}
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
            <button type="button" disabled={busy || pending} onClick={() => act("reopen", [item], undefined, true)}>
              Undo
            </button>
          )}
          {renderInboxCompletion()}
          {wakeable && !open && (
            <button type="button" disabled={busy} onClick={() => act("unsnooze", [item])}>
              Wake
            </button>
          )}
          {!open && snoozeButton}
          {!open && dropButton}
        </div>
      )
    );
  }

  function renderNamedAction() {
    return (
      !waitingCard &&
      presentation &&
      !(open && namedAction === "Mark done") && (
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
      )
    );
  }

  function renderInboxOpen() {
    return (
      !presentation &&
      !waitingCard &&
      canOpen && (
        <button
          type="button"
          className={completable || tourDone || reviewLabel ? undefined : decisionClass}
          aria-expanded={directUrl ? undefined : open}
          disabled={openingLocked}
          onClick={(event) => openDetails(event.currentTarget)}
        >
          Open
        </button>
      )
    );
  }

  function renderInboxCompletion() {
    return (
      !presentation &&
      (completable || tourDone) &&
      !open && (
        <button
          type="button"
          className={decisionClass}
          disabled={busy || open}
          onClick={() => finish(item, tourDone ? "done" : "complete")}
        >
          {tourDone ? "Done" : "Mark done"}
        </button>
      )
    );
  }
}
