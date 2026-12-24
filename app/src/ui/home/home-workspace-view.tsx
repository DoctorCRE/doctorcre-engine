import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { lazy, type ReactNode, type RefObject, Suspense } from "react";
import { createPortal } from "react-dom";
import type { DealDecisions } from "../../../../shared/doc-deal-decisions.ts";
import { DocWatches, type WatchForNote } from "../doc-watches.tsx";
import { resolveDealroomBoot } from "../js/boot-mode.ts";
import { type DailyOutreach, DailyOutreachDetail, DailyOutreachRows } from "./daily-outreach-card.tsx";
import type { DailyCallTarget, DeskRow } from "./dashboard-read.ts";
import { RecoveredDecisionDrafts } from "./deal-decision-workbench.tsx";
import { DocHandled } from "./doc-handled.tsx";
import { DocStrip, type DocWorkNotice } from "./doc-strip.tsx";
import { DocWorkCard } from "./doc-work-card.tsx";
import type { RankedRow, ReadyDocWork, readDocStrip, readRankedDesk } from "./doc-work-client.ts";
import { FirstTimeSenders } from "./first-time-senders.tsx";
import { queryKey } from "./home-inbox-helpers.ts";
import { type MoveFocusPorts, renderMoveFocus, renderWatchNote } from "./home-move-focus-views.tsx";
import { DocsRead } from "./home-move-panes.tsx";
import { currentInboxItems, type InboxItem, type InboxSnapshot } from "./inbox.tsx";
import { watchScope } from "./move-focus.tsx";
import {
  type DecisionWork,
  type DeskRowGroup,
  type MoveFilter,
  type MoveGroup,
  moveGroups,
  nextMemberInGroup,
  type QueueMove,
} from "./move-queue.ts";
import { EditContext } from "./outreach-draft.tsx";
import { PartnerActivity } from "./partner-activity.tsx";
import type { MeetingRow } from "./today-lines.ts";
import { DayRibbon, type TodayTour } from "./today-meetings.tsx";
import { AllHome, tuesday, VendorBand, VendorQueue } from "./vendor-focus.tsx";

const DailyCallList = lazy(() => import("./daily-call-list.tsx"));

type RankedDesk = Awaited<ReturnType<typeof readRankedDesk>>;
type Filter = MoveFilter | "leads";
type DocWorkRow = Extract<DeskRow, { kind: "doc_work" }>;

type HomeWorkspaceProps = {
  workspace: RefObject<HTMLDivElement | null>;
  reopenEvidence: RefObject<HTMLButtonElement | null>;
  sheetOpener: RefObject<HTMLElement | null>;
  cache: QueryClient;
  deskKey: QueryKey;
  scheduleRows: readonly MeetingRow[];
  scheduleDay: string;
  scheduleTomorrow: boolean;
  todayTours: { data: readonly TodayTour[] | undefined; isError: boolean; isPending: boolean };
  meetings: { data: { incomplete: boolean } | undefined; isError: boolean; isPending: boolean };
  comingUpDates: { isError: boolean };
  desk: { data: Pick<RankedDesk, "ready" | "unavailable"> | undefined };
  incomplete: readonly string[] | undefined;
  queueKnown: boolean;
  rankedVisible: readonly DeskRow[] | undefined;
  settled: boolean;
  ownDesk: boolean;
  inboxFailed: boolean;
  inquiryCount: number | undefined;
  projection: ReturnType<typeof tuesday.project> | undefined;
  urgent: number | null;
  sheetBand: Element | null;
  stripData: Awaited<ReturnType<typeof readDocStrip>> | undefined;
  docWorkNotice: DocWorkNotice | null;
  setDocWorkNotice(notice: DocWorkNotice | null): void;
  refreshDocWork(): Promise<RankedDesk | undefined>;
  decisionRead: DealDecisions | null | undefined;
  workbench: { stale: boolean; decisions: readonly DecisionWork[] };
  coveredWatchIds: ReadonlySet<string>;
  refusedNoteDetails: ReactNode;
  rankLead: RankedRow | undefined;
  filter: Filter;
  filterCount(value: Filter): number;
  clearLastGroup(): void;
  setFilter(value: Filter): void;
  setStaleWork(work: DocWorkRow | null): void;
  setMoveId(id: string | null): void;
  setWatchNote(watch: WatchForNote | null): void;
  setSheetOpen(open: boolean): void;
  setReviewing(item: InboxItem | null): void;
  outreach: DailyOutreach;
  leadsOnly: boolean;
  showOutreach: boolean;
  callList: readonly DailyCallTarget[];
  groupedDesk: readonly DeskRowGroup<DeskRow>[] | null;
  groupedMoves: readonly MoveGroup[] | null;
  renderVendorMove(move: QueueMove): ReactNode;
  renderRankedRow(row: DeskRow, group: DeskRowGroup<DeskRow>): ReactNode;
  renderMoveGroup(group: MoveGroup): ReactNode;
  moveFocus: MoveFocusPorts;
  paneShown: boolean;
  chosenMove: QueueMove | undefined;
  chosenDesk: DeskRow | null;
  chosenWork: ReadyDocWork | undefined;
  activeDeskGroup: DeskRowGroup<DeskRow> | undefined;
  inboxError: ReactNode;
  readStatus: ReactNode;
};

export function HomeWorkspaceView({
  workspace,
  reopenEvidence,
  sheetOpener,
  cache,
  deskKey,
  scheduleRows,
  scheduleDay,
  scheduleTomorrow,
  todayTours,
  meetings,
  comingUpDates,
  desk,
  incomplete,
  queueKnown,
  rankedVisible,
  settled,
  ownDesk,
  inboxFailed,
  inquiryCount,
  projection,
  urgent,
  sheetBand,
  stripData,
  docWorkNotice,
  setDocWorkNotice,
  refreshDocWork,
  decisionRead,
  workbench,
  coveredWatchIds,
  refusedNoteDetails,
  rankLead,
  filter,
  filterCount,
  clearLastGroup,
  setFilter,
  setStaleWork,
  setMoveId,
  setWatchNote,
  setSheetOpen,
  setReviewing,
  outreach,
  leadsOnly,
  showOutreach,
  callList,
  groupedDesk,
  groupedMoves,
  renderVendorMove,
  renderRankedRow,
  renderMoveGroup,
  moveFocus,
  paneShown,
  chosenMove,
  chosenDesk,
  chosenWork,
  activeDeskGroup,
  inboxError,
  readStatus,
}: HomeWorkspaceProps) {
  const {
    active,
    activeGroupSwitcher,
    briefingMoves,
    closeSheet,
    docLinkRequest,
    docNotes,
    drafts,
    edits,
    focus,
    meetingDay,
    noticeBanner,
    online,
    openingLocked,
    phone,
    quickDisabled,
    readOnly,
    refreshDecisions,
    refusedNotes,
    savingCard,
    watchNote,
    writable,
  } = moveFocus;
  const { drafts: outreachDrafts, pick: pickOutreach, picked: pickedOutreach } = outreach;
  const outreachDraftCount = outreachDrafts.length;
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

  function renderReadMessages() {
    const emptyText = {
      all: "No open moves",
      email: "No open email moves",
      tasks: "No open tasks",
      leads: "No outreach drafts ready.",
    }[filter];
    const hasOutreach = showOutreach && (outreachDraftCount > 0 || !!outreach.confirmed);
    const hasCallList = (leadsOnly || filter === "all") && callList.length > 0;
    const showEmpty =
      !hasOutreach &&
      !hasCallList &&
      (leadsOnly || (!chosenMove && !rankedVisible?.length && queueKnown && !desk.data?.ready.length));
    return (
      <>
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
      </>
    );
  }

  function renderMoveList() {
    const callListSection = callList.length > 0 && (
      <Suspense fallback={null}>
        <DailyCallList items={callList} readOnly={readOnly} live={resolveDealroomBoot(location).mode === "live"} />
      </Suspense>
    );
    return (
      <div className="home-move-list">
        {inquiryCount && showOutreach && (
          <a className="v2-btn v2-btn--secondary" href="/leads?inquiries=1">
            Inquiries awaiting a response ({inquiryCount})
          </a>
        )}
        {leadsOnly && (outreachDraftCount > 0 || outreach.confirmed) && (
          <section className="home-move-group" aria-label="Today’s outreach">
            <h3 className="home-group-heading">
              Today’s outreach {outreachDraftCount > 0 && <span className="v2-count">{outreachDraftCount} ready</span>}
            </h3>
            <DailyOutreachRows outreach={outreach} locked={openingLocked} />
          </section>
        )}
        {leadsOnly && callListSection}
        {groupedDesk ? (
          <>
            {groupedDesk.map((group) => renderRankedRow(group.primary, group))}
            {filter === "all" && <DailyOutreachRows outreach={outreach} locked={openingLocked} />}
            {filter === "all" && callListSection}
          </>
        ) : (
          moveGroups.map((bucket) => {
            const groupsInBucket = (groupedMoves ?? []).filter((group) => group.group === bucket);
            const todayOutreach = filter === "all" && bucket === "Today";
            const count =
              groupsInBucket.filter((group) => group.primary.kind !== "weekly_review").length +
              (todayOutreach ? outreachDraftCount + callList.length : 0);
            if (!groupsInBucket.length && !count && !(todayOutreach && outreach.confirmed)) return null;
            return (
              <section key={bucket} aria-label={bucket} className="home-move-group">
                <h3 className="home-group-heading">
                  {bucket} {count > 0 && <span className="v2-count">{count}</span>}
                </h3>
                {groupsInBucket.map(renderMoveGroup)}
                {todayOutreach && <DailyOutreachRows outreach={outreach} locked={openingLocked} />}
                {todayOutreach && callListSection}
              </section>
            );
          })
        )}
        {renderReadMessages()}
      </div>
    );
  }

  function renderFilters() {
    return (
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
                  clearLastGroup();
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
    );
  }

  function renderBriefing() {
    return (
      <DocsRead
        moves={briefingMoves}
        today={meetingDay}
        meetings={scheduleRows}
        lead={rankLead && { label: rankLead.record.label, rank_reason: rankLead.rank_reason }}
        count={filterCount("all")}
        strip={
          stripData?.status ||
          stripData?.extractions.length ||
          stripData?.offers.length ||
          stripData?.unavailable ||
          docWorkNotice ? (
            <DocStrip
              data={stripData}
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
                disabled={openingLocked || outreach.busy || !!outreach.edit || focus.saving || !!focus.pendingChoice}
                onClick={() => void focus.load("manual")}
              >
                Start {tuesday.title}
              </button>
            )))}
      </DocsRead>
    );
  }

  function renderQueueSummary() {
    return (
      <>
        {settled && renderBriefing()}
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
      </>
    );
  }

  function renderSelectedMove() {
    if (!settled) return null;
    if (watchNote && paneShown) return renderWatchNote(watchNote, moveFocus);
    if (showOutreach && pickedOutreach) return <DailyOutreachDetail outreach={outreach} phone={phone} />;
    if (!paneShown) return null;
    if (chosenDesk?.kind !== "doc_work") return chosenMove ? renderMoveFocus(chosenMove, moveFocus) : null;
    if (!chosenWork) {
      return (
        <p className="home-read-message" role="status">
          Doc work details are unavailable. Refresh Home to try again.
        </p>
      );
    }
    return (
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
          const remaining = activeDeskGroup ? activeDeskGroup.rows.filter((row) => row.id !== chosenDesk.id) : [];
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
              nextInGroup.kind === "move" && nextInGroup.move.kind === "item" ? nextInGroup.move.item : null,
            );
          } else {
            setMoveId(null);
            closeSheet();
          }
          // The decision settled these steps too; without this they would show as cards until Home reads again.
          // An earlier Engine ranks each step apart from its work, so both caches drop them.
          const settled = new Set([work.id, ...work.proposals.map(({ id }) => id)]);
          cache.setQueryData<InboxSnapshot>(
            queryKey,
            (value) => value && { ...value, items: [...currentInboxItems(value.items, settled)] },
          );
          cache.setQueryData<RankedDesk>(
            deskKey,
            (value) =>
              value && {
                ...value,
                ranked: value.ranked.filter(({ record }) => !settled.has(record.ref.id)),
                ready: value.ready.filter(({ id }) => id !== work.id),
              },
          );
          void refreshDocWork();
        }}
      />
    );
  }

  function renderDayRibbon() {
    return (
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
    );
  }

  return (
    <div
      className="home-workspace"
      data-vendor-focus={active || undefined}
      ref={workspace}
      data-settling={!settled || undefined}
    >
      {renderDayRibbon()}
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
            unavailable={inboxFailed}
            renderMove={renderVendorMove}
            extra={
              <>
                {!!inquiryCount && (
                  <a className="v2-row vendor-link" href="/leads?inquiries=1">
                    Inquiries awaiting a response ({inquiryCount})
                  </a>
                )}
                <DailyOutreachRows outreach={outreach} locked={openingLocked} />
              </>
            }
          />
        ) : (
          <>
            {/* The queue draws once every read that adds moves has answered, so nothing drawn early shifts. */}
            {renderQueueSummary()}
            {settled && renderFilters()}
            <button type="button" hidden ref={reopenEvidence} className="v2-btn v2-btn--quiet">
              Reopen record
            </button>
            {settled && renderMoveList()}
          </>
        )}
      </section>
      <section className="home-focus" aria-label="Selected move">
        <div>
          <div className="home-move-detail">
            <EditContext value={edits.current} key={active ? "vendor" : "all"}>
              {renderSelectedMove()}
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
  );
}
