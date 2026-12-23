import type { ComponentProps, ReactNode, RefObject } from "react";
import type { HomeDocNotes } from "../../../../shared/home.ts";
import type { HomeDocNoteTarget } from "../../../../shared/home-doc-note.ts";
import type { DocLinkRequest } from "../doc-link.ts";
import type { WatchForNote } from "../doc-watches.tsx";
import type { RecordDetail } from "../primitives/pane.ts";
import { SendOutcomeBadge } from "../send-outcome-badge.tsx";
import { docSourceContext } from "./ask-doc.ts";
import { docsTake } from "./briefing.ts";
import type { CardObjective, ReviewDisplay } from "./card-triage.ts";
import { DealDecisionWorkbench, DecisionSave } from "./deal-decision-workbench.tsx";
import type { DealGlance } from "./deal-tiles.ts";
import type { DraftEdits } from "./draft-edits.ts";
import { EmailHost, type EmailMemory } from "./email-composer.tsx";
import { draftDelivery } from "./engine-review.ts";
import { PaneReview } from "./home-covered-review.tsx";
import { type HomeNoteIntent, homeNoteBody } from "./home-doc-note.ts";
import { noteAuthority } from "./home-inbox-helpers.ts";
import type { renderInboxRow } from "./home-inbox-row.tsx";
import { focusedRecord, moveDealId } from "./home-move-facts.ts";
import { ReviewMovePane, WarmReplyFocus } from "./home-move-panes.tsx";
import type { InboxClient, InboxItem } from "./inbox.tsx";
import { MeetingPrepDetails } from "./meeting-prep.tsx";
import { type MeetingRead, MeetingReview } from "./meetings.tsx";
import { emailRecord, MoveDoc, MoveFocus, type MoveNote, scopeFrom } from "./move-focus.tsx";
import { type HomeMove, moveDealFee, moveNoteTarget, paneHeader, type QueueMove, rankedReview } from "./move-queue.ts";
import { EditContext, OutreachDraft, type PaneEdits } from "./outreach-draft.tsx";
import { HomeDocNoticeBody } from "./review-card.tsx";
import { recordRoutes } from "./routes.tsx";
import { cardKey } from "./sections.tsx";
import { QuietReport, tuesday, type useVendorFocus } from "./vendor-focus.tsx";

export type Save = "card" | "review" | "note";
export type NoteAttempt = {
  intent: HomeNoteIntent;
  body: string;
  move: QueueMove | null;
  watch: WatchForNote | null;
  draftKey: string;
  label: string;
  selection: string;
  objective: string | undefined;
};

type NotePorts = {
  readOnly: boolean;
  docNotes: HomeDocNotes | undefined;
  watchNote: WatchForNote | null;
  noteAttempt: NoteAttempt | undefined;
  refusedNotes: ReadonlyMap<string, { text: string }>;
  openingLocked: boolean;
  outreach: { busy: boolean };
  docLinkRequest: DocLinkRequest | undefined;
  online: boolean;
  saving: ReadonlyMap<Save, number>;
  inFlight: RefObject<ReadonlyMap<Save, number>>;
  noteSelection: RefObject<string>;
  saveNote(attempt: NoteAttempt): Promise<void>;
};

type PanePorts = Pick<NotePorts, "readOnly" | "openingLocked" | "docLinkRequest"> & {
  phone: boolean;
  noticeBanner: ReactNode;
  directionFor(target: HomeDocNoteTarget | undefined): string | undefined;
  closeSheet(): void;
};

type EmailPorts = Pick<NotePorts, "docLinkRequest"> & {
  actor: "joe" | "dell" | null | undefined;
  writable: "joe" | "dell" | null;
  emailEdits: Map<string, PaneEdits & { email: EmailMemory }>;
  edits: RefObject<PaneEdits>;
};

type DetailPorts = PanePorts &
  Pick<EmailPorts, "actor"> & {
    renderRow(item: InboxItem, options: NonNullable<Parameters<typeof renderInboxRow>[2]>): ReactNode;
    meetings: MeetingRead | undefined;
    finishMeeting(key: string, message: string): void;
    savingCard(busy: boolean): void;
    quickDisabled: boolean;
    linkedReview: InboxClient["linkedReview"];
    drafts: DraftEdits;
    refreshDocWork(): Promise<unknown>;
  };

type DecisionPorts = PanePorts &
  NotePorts &
  Pick<DetailPorts, "drafts" | "linkedReview"> & {
    activeGroupSwitcher: ReactNode;
    decisionSave: Required<NonNullable<ComponentProps<typeof DecisionSave>["value"]>>;
    refreshDecisions(): Promise<unknown>;
  };

export type MoveFocusPorts = DetailPorts &
  DecisionPorts &
  EmailPorts & {
    focus: ReturnType<typeof useVendorFocus>;
    active: boolean;
    dealContext: Readonly<Record<string, DealGlance>> | undefined;
    reviewing: InboxItem | null;
    moveId: string | null;
    objectivesFor(item: InboxItem): { objectives: readonly CardObjective[]; selected: CardObjective | undefined };
    reviewDisplay: ReviewDisplay | null;
    today: string;
    briefingMoves: readonly QueueMove[] | undefined;
    meetingDay: string;
    selectWeeklyFollowUp(stepId: string): void;
  };

export function moveDetails(
  move: HomeMove,
  activeItem: InboxItem | null,
  facts: RecordDetail["facts"],
  objective: CardObjective | undefined,
  {
    phone,
    noticeBanner,
    directionFor,
    renderRow,
    readOnly,
    actor,
    meetings,
    finishMeeting,
    savingCard,
    quickDisabled,
    linkedReview,
    docLinkRequest,
    drafts,
    closeSheet,
    refreshDocWork,
  }: DetailPorts,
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
          data={meetings}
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
          client={linkedReview}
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

export function noteControls(
  move: QueueMove | null,
  objective: CardObjective | undefined,
  {
    readOnly,
    docNotes,
    watchNote,
    noteAttempt,
    refusedNotes,
    openingLocked,
    outreach,
    docLinkRequest,
    online,
    saving,
    inFlight,
    saveNote,
    noteSelection,
  }: NotePorts,
): MoveNote | undefined {
  if (readOnly || !docNotes) return;
  const notice = move?.kind === "vendor_notice" ? move.notice : move?.kind === "item" ? move.item.doc_note : undefined;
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

export function renderWatchNote(watch: WatchForNote, ports: PanePorts & NotePorts) {
  const { directionFor, phone, openingLocked, closeSheet, docLinkRequest, readOnly, noticeBanner } = ports;
  const note = noteControls(null, undefined, ports);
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
          scope={scopeFrom(watch.href)}
          sourceContext={docSourceContext(watch.title, watch.summary, `Watch: ${watch.id}`)}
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

export function renderDecisionFocus(move: Extract<QueueMove, { kind: "decision" }>, ports: DecisionPorts) {
  const {
    directionFor,
    phone,
    openingLocked,
    closeSheet,
    activeGroupSwitcher,
    docNotes,
    readOnly,
    docLinkRequest,
    noticeBanner,
    decisionSave,
    drafts,
    linkedReview,
    saving,
    inFlight,
    refreshDecisions,
  } = ports;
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
            sourceContext={docSourceContext(move.title, decision.reason, `Deal: ${decision.deal_id}`)}
            request={docLinkRequest}
            prompt={null}
            readOnly={readOnly}
            note={noteControls(move, undefined, ports)}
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
          client={linkedReview.client}
          docLinkRequest={docLinkRequest}
          readOnly={readOnly}
          noteSave={{ disabled: saving.has("note"), canSave: () => !inFlight.current.has("note") }}
          refresh={refreshDecisions}
        />
      </DecisionSave>
    </ReviewMovePane>
  );
}

export function emailPane(
  move: QueueMove,
  objective: CardObjective | undefined,
  record: ReturnType<typeof emailRecord>,
  { writable, actor, emailEdits }: Pick<EmailPorts, "writable" | "actor" | "emailEdits">,
) {
  if (!writable || (!record && !move.contact && objective?.kind !== "draft" && !objective?.emailId)) return;
  const key = JSON.stringify([actor, move.id, objective?.id]);
  let pane = emailEdits.get(key);
  if (!pane) {
    pane = { email: {} };
    emailEdits.set(key, pane);
  }
  return pane;
}
export function withEmail(
  move: QueueMove,
  objective: CardObjective | undefined,
  content: ReactNode,
  ports: EmailPorts,
) {
  const { writable, actor, docLinkRequest, edits } = ports;
  const record = emailRecord(move);
  const pane = emailPane(move, objective, record, ports);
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
export function renderMoveFocus(move: QueueMove, ports: MoveFocusPorts) {
  const {
    docLinkRequest,
    readOnly,
    actor,
    phone,
    closeSheet,
    noticeBanner,
    activeGroupSwitcher,
    focus,
    openingLocked,
    online,
  } = ports;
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
      ports,
    );
  if (move.kind === "decision") return withEmail(move, undefined, renderDecisionFocus(move, ports), ports);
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
        note={noteControls(move, undefined, ports)}
        banner={phone && noticeBanner}
      />,
      ports,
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
        note={noteControls(move, undefined, ports)}
        readOnly={readOnly}
        groupSwitcher={activeGroupSwitcher}
      >
        {phone && noticeBanner}
        <HomeDocNoticeBody notice={notice} />
      </MoveFocus>
    );
  }
  return renderOrdinaryMoveFocus(move, ports);
}
export function renderOrdinaryMoveFocus(move: HomeMove, ports: MoveFocusPorts) {
  const {
    dealContext,
    reviewing,
    saving,
    moveId,
    objectivesFor,
    reviewDisplay,
    today,
    phone,
    openingLocked,
    closeSheet,
    briefingMoves,
    meetingDay,
    readOnly,
    docLinkRequest,
    activeGroupSwitcher,
    selectWeeklyFollowUp,
    actor,
    active,
    focus,
    online,
    renderRow,
  } = ports;
  const item = move.kind === "item" ? move.item : null;
  const dealId = moveDealId(move);
  const glance = dealId ? dealContext?.[dealId] : undefined;
  const activeItem =
    item && reviewing && cardKey(item) === cardKey(reviewing) && (!saving.size || move.id === moveId)
      ? reviewing
      : null;
  const review = activeItem ? objectivesFor(activeItem) : null;
  const objective = review?.selected;
  const docObjective = review?.objectives.find(({ id }) => id === reviewDisplay?.suggestionEdit) ?? objective;
  const docLabel = docObjective?.id === reviewDisplay?.proposalId ? reviewDisplay?.proposalLabel : null;
  const record = focusedRecord(move, today, glance, objective, recordRoutes);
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
      note={noteControls(move, docObjective, ports)}
      request={docLinkRequest}
      groupSwitcher={activeGroupSwitcher}
      {...(move.kind === "weekly_review" && {
        weeklyReview: {
          selectFollowUp: selectWeeklyFollowUp,
          rememberSelection: () => history.replaceState({ ...history.state, weeklyReview: { id: move.id, actor } }, ""),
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
      {moveDetails(move, activeItem, record.facts, docObjective, ports)}
    </MoveFocus>,
    ports,
  );
}
