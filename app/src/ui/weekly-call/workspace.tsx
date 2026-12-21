import {
  type Dispatch,
  type KeyboardEvent,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Root } from "react-dom/client";
import { createBoundedRoot } from "../error-boundary.tsx";
import {
  type ConfirmedFactSelection,
  callPhase,
  canPrepareUpdates,
  otherPartner,
  type PartnerSlug,
  partnerLabel,
  type WeeklyCallClient,
  type WeeklyCallInputProcessing,
  type WeeklyCallPhase,
  type WeeklyCallRosterDeal,
  type WeeklyCallSnapshot,
  type WeeklyExcerptCommand,
} from "./client.ts";
import { WeeklyCoverage, type WeeklyEmailSlot } from "./coverage.tsx";
import { WeeklyExcerpts } from "./excerpts.tsx";
import {
  acceptRemoteNote,
  buildFocusSignal,
  type CallField,
  combineNotesAfterConflict,
  createMemoryDraftStore,
  type DraftStore,
  defaultFilters,
  describePeerFocus,
  filterRosterDeals,
  keepLocalAfterConflict,
  mondayRowId,
  moveSelection,
  type NoteDraftMap,
  nextFocusFromKey,
  type PeerFocusDescription,
  type RosterFilters,
  reconcileRemoteNotes,
  restoreDrafts,
  revealPeerRow,
  updateNoteDraft,
  type WeeklyCallPeer,
} from "./selection.ts";
import { recordingTone } from "./tone.ts";

type WeeklyPresenceOverlayContext = {
  readonly container: HTMLElement | null;
  readonly peers: readonly WeeklyCallPeer[];
  readonly rowIdForDeal: (dealId: string) => string;
};

export type WeeklyPresenceSlot = {
  readonly peers: readonly WeeklyCallPeer[];
  readonly connected: boolean;
  readonly onFocusChange?: (dealId: string | null, field: CallField | null) => void;
  readonly renderOverlay?: (context: WeeklyPresenceOverlayContext) => ReactNode;
};

type WeeklyRecordingSlotContext = {
  readonly callId: string | null;
  readonly phase: WeeklyCallPhase;
  readonly disabled: boolean;
  readonly onInputChanged: () => void;
};

export type WeeklyRecordingSlot = {
  readonly state: WeeklyCallInputProcessing;
  readonly recordedBy?: PartnerSlug | null;
  readonly renderControls: (context: WeeklyRecordingSlotContext) => ReactNode;
};

export type WeeklyMondayReviewMark = {
  readonly by: PartnerSlug;
  readonly at: string;
};

export type WeeklyMondayBridge = {
  readonly reviewedMarks?: ReadonlyMap<string, WeeklyMondayReviewMark>;
  readonly dealHref?: (dealId: string) => string;
  readonly onOpenDeal?: (dealId: string) => void;
  readonly renderRowFacts?: (deal: WeeklyCallRosterDeal) => ReactNode;
  readonly renderRowActions?: (deal: WeeklyCallRosterDeal) => ReactNode;
};

export type WeeklyCallWorkspaceProps = {
  readonly weekOf: string;
  readonly viewer: PartnerSlug;
  readonly readOnly?: boolean | undefined;
  readonly client: WeeklyCallClient;
  readonly initialSnapshot?: WeeklyCallSnapshot | null;
  readonly presenceSlot?: WeeklyPresenceSlot | undefined;
  readonly recordingSlot?: WeeklyRecordingSlot | undefined;
  readonly emailSlot?: WeeklyEmailSlot | undefined;
  readonly mondayBridge?: WeeklyMondayBridge | undefined;
  readonly draftStore?: DraftStore | undefined;
  readonly liveVersion?: number | undefined;
  readonly onSnapshotChange?: (snapshot: WeeklyCallSnapshot | null) => void;
};

type WorkspaceTab = "deals" | "excerpts" | "updates";

const phaseLabels: Record<WeeklyCallPhase, string> = {
  available: "Ready to start",
  together: "Live call",
  review: "Reviewing call",
  prepared: "Updates prepared",
};

const stageLabels: Record<string, string> = {
  research: "Research",
  site_selection: "Site selection",
  negotiation: "Negotiation",
  legal: "Legal",
  due_diligence: "Due diligence",
  closing: "Closing",
  other: "Other deals",
};

const recordingLabels: Record<WeeklyCallInputProcessing, string> = {
  idle: "Not recording",
  checking: "Checking audio",
  recording: "Recording",
  mic_missing: "Mic missing",
  call_audio_missing: "Call audio missing",
  uploading: "Uploading",
  incomplete: "Incomplete",
  waiting_for_mac: "Waiting for Mac",
  transcribing: "Transcribing",
  attributing: "Matching excerpts",
  ready: "Transcript ready",
  needs_help: "Needs help",
  excluded: "Excluded",
  discarded: "Discarded",
};

const fieldLabels: Record<CallField, string> = {
  row: "Row",
  note: "Note",
  next_step: "Next step",
};

function formatWeekLabel(weekOf: string): string {
  const parsed = Date.parse(`${weekOf}T12:00:00Z`);
  if (!Number.isFinite(parsed)) return weekOf;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(parsed));
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function latestRecordingState(
  slot: WeeklyRecordingSlot | undefined,
  snapshot: WeeklyCallSnapshot | null,
): WeeklyCallInputProcessing {
  if (slot && slot.state !== "idle") return slot.state;
  const active = snapshot?.inputs.find((input) => input.status !== "discarded" && input.status !== "excluded");
  return active?.processing_state ?? "idle";
}

function WorkspaceHeader({
  weekOf,
  phase,
  activeCount,
  viewer: effectiveViewer,
  partner,
  peer,
  peerFocus,
  recordingState,
  recordedBy,
  unresolvedExcerptCount,
  tab,
  loading,
  busy,
  onShowPeer,
  onStart,
  onEndCall,
  onTab,
}: {
  readonly weekOf: string;
  readonly phase: WeeklyCallPhase;
  readonly activeCount: number | null;
  readonly viewer: PartnerSlug;
  readonly partner: PartnerSlug;
  readonly peer: WeeklyCallPeer | null;
  readonly peerFocus: PeerFocusDescription | null;
  readonly recordingState: WeeklyCallInputProcessing;
  readonly recordedBy: PartnerSlug | null;
  readonly unresolvedExcerptCount: number;
  readonly tab: WorkspaceTab;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly onShowPeer: () => void;
  readonly onStart: (mode: "live" | "retrospective") => Promise<void>;
  readonly onEndCall: () => Promise<void>;
  readonly onTab: (tab: WorkspaceTab) => void;
}) {
  return (
    <header className="wc-header">
      <div className="wc-header-main">
        <div className="wc-title-row">
          <h1 className="wc-title">Weekly call</h1>
          <span className="wc-meta">Week of {formatWeekLabel(weekOf)}</span>
          <span className="wc-pill wc-pill--phase">{phaseLabels[phase]}</span>
          {activeCount !== null && <span className="wc-count">{activeCount} active deals</span>}
        </div>

        <section className="wc-presence-bar" aria-label="Session status">
          <span className="wc-pill wc-pill--self">{partnerLabel(effectiveViewer)} (you)</span>
          <span className={`wc-pill ${peer ? "wc-pill--peer" : "wc-pill--neutral"}`}>
            {partnerLabel(partner)} {peer ? "here" : "away"}
          </span>
          <span
            className="wc-pill wc-pill--recording"
            data-tone={recordingTone[recordingState]}
            data-recording-state={recordingState}
          >
            {recordingLabels[recordingState]}
            {recordedBy ? ` · ${partnerLabel(recordedBy)}` : ""}
          </span>

          {peerFocus && (
            <div className="wc-peer-banner" data-peer-filtered={peerFocus.isFilteredOut ? "true" : "false"}>
              <span className="wc-meta">
                {peerFocus.partnerLabel} on <strong>{peerFocus.dealName}</strong>
                {peerFocus.field ? ` (${fieldLabels[peerFocus.field]})` : ""}
                {peerFocus.isFilteredOut ? " · Filtered out" : ""}
              </span>
              <button type="button" className="v2-btn v2-btn--secondary" onClick={onShowPeer}>
                {peerFocus.isFilteredOut ? "Show row" : `Show ${peerFocus.partnerLabel}'s deal`}
              </button>
            </div>
          )}
        </section>
      </div>

      <div className="wc-header-actions">
        {phase === "available" && (
          <>
            <button
              type="button"
              className="v2-btn v2-btn--primary"
              disabled={loading || busy}
              onClick={() => void onStart("live")}
            >
              Start weekly call
            </button>
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              disabled={loading || busy}
              onClick={() => void onStart("retrospective")}
            >
              Import a past call
            </button>
          </>
        )}

        {phase === "together" && (
          <button type="button" className="v2-btn v2-btn--primary" disabled={busy} onClick={() => void onEndCall()}>
            End call
          </button>
        )}

        {(phase === "review" || phase === "prepared") && unresolvedExcerptCount > 0 && tab !== "excerpts" && (
          <button type="button" className="v2-btn v2-btn--primary" onClick={() => onTab("excerpts")}>
            Review excerpts ({unresolvedExcerptCount})
          </button>
        )}

        {(phase === "review" || phase === "prepared") && unresolvedExcerptCount === 0 && tab !== "updates" && (
          <button type="button" className="v2-btn v2-btn--primary" onClick={() => onTab("updates")}>
            Open updates
          </button>
        )}
      </div>
    </header>
  );
}

function DealRow({
  deal,
  isSelected,
  peer,
  reviewedMark,
  href,
  renderRowFacts,
  renderRowActions,
  onOpenDeal,
  onSelect,
  children,
}: {
  readonly deal: WeeklyCallRosterDeal;
  readonly isSelected: boolean;
  readonly peer: WeeklyCallPeer | null;
  readonly reviewedMark: WeeklyMondayReviewMark | undefined;
  readonly href: string;
  readonly renderRowFacts: WeeklyMondayBridge["renderRowFacts"];
  readonly renderRowActions: WeeklyMondayBridge["renderRowActions"];
  readonly onOpenDeal: WeeklyMondayBridge["onOpenDeal"];
  readonly onSelect: (dealId: string, field?: CallField, focusRow?: boolean) => void;
  readonly children: ReactNode;
}) {
  const rowId = mondayRowId(deal.id);
  const isPeerHere = peer?.dealId === deal.id;
  const rowFacts = renderRowFacts?.(deal);
  return (
    <li
      id={rowId}
      tabIndex={isSelected ? 0 : -1}
      className="wc-deal-row"
      data-deal-id={deal.id}
      data-call-deal={deal.id}
      data-selected={isSelected ? "true" : "false"}
      data-peer-focus={isPeerHere ? peer.partner : undefined}
      data-unavailable={deal.active ? "false" : "true"}
      aria-current={isSelected ? "true" : undefined}
      onFocus={(event) => {
        if (event.target === event.currentTarget) {
          onSelect(deal.id, "row");
        }
      }}
    >
      <div className="wc-deal-top">
        <div className="wc-deal-identity">
          <a
            className="wc-deal-link"
            href={href}
            onClick={(event) => {
              if (onOpenDeal) {
                event.preventDefault();
                onOpenDeal(deal.id);
              }
            }}
          >
            {deal.name}
          </a>
          <span className="wc-pill wc-pill--neutral">{stageLabels[deal.phase] ?? deal.phase}</span>
          <span className="wc-pill wc-pill--neutral">{partnerLabel(deal.owner)}</span>
          {deal.scope === "national_account" && (
            <span className="wc-pill wc-pill--neutral">{deal.account_name ?? "National account"}</span>
          )}
          {!deal.active && (
            <span className="wc-pill wc-pill--held">Unavailable · {deal.unavailable_reason ?? "Removed"}</span>
          )}
        </div>

        <div className="wc-deal-markers">
          {isPeerHere && (
            <span className="wc-pill wc-pill--peer" data-peer-badge={peer.partner}>
              {partnerLabel(peer.partner)}
              {peer.field ? ` · ${fieldLabels[peer.field]}` : ""}
            </span>
          )}
          {reviewedMark && (
            <span className="wc-meta" data-reviewed-mark={deal.id}>
              Reviewed by {partnerLabel(reviewedMark.by)}
            </span>
          )}
          {!isSelected && (
            <button type="button" className="v2-btn v2-btn--secondary" onClick={() => onSelect(deal.id, "row", true)}>
              Select deal
            </button>
          )}
        </div>
      </div>

      {rowFacts ?? (
        <p className="wc-deal-step" data-call-anchor="next_step">
          {deal.next_step ? `${deal.next_step}${deal.due_on ? ` · Due ${deal.due_on}` : ""}` : "No next step"}
        </p>
      )}

      {deal.latest_note && (
        <p className="wc-deal-note-preview" data-latest-note={deal.id} data-call-anchor="note">
          <strong>{partnerLabel(deal.latest_note.by)}:</strong> {deal.latest_note.text}
        </p>
      )}

      {renderRowActions && <div className="wc-monday-actions">{renderRowActions(deal)}</div>}

      {children}
    </li>
  );
}

function NoteEditor({
  deal,
  draft,
  partner,
  busy,
  callId,
  store,
  setDrafts,
  onFocusNote,
  onSave,
}: {
  readonly deal: WeeklyCallRosterDeal;
  readonly draft: ReturnType<NoteDraftMap["get"]>;
  readonly partner: PartnerSlug;
  readonly busy: boolean;
  readonly callId: string;
  readonly store: DraftStore;
  readonly setDrafts: Dispatch<SetStateAction<NoteDraftMap>>;
  readonly onFocusNote: () => void;
  readonly onSave: () => void;
}) {
  return (
    <div className="wc-note-editor">
      {draft?.conflict && (
        <section className="wc-conflict-box" aria-label={`Note conflict on ${deal.name}`}>
          <p className="wc-conflict-title">Shared note changed while you were typing. Your unsaved draft was kept.</p>
          <div className="wc-conflict-grid">
            <div>
              <span className="wc-field-label">Your unsaved note</span>
              <p className="wc-conflict-text">{draft.localText}</p>
            </div>
            <div>
              <span className="wc-field-label">Saved by {partnerLabel(draft.remoteNote?.by ?? partner)}</span>
              <p className="wc-conflict-text">
                {draft.remoteNote?.text ?? deal.latest_note?.text ?? "Updated on server."}
              </p>
            </div>
          </div>
          <div className="wc-action-row">
            <button
              type="button"
              className="v2-btn v2-btn--primary"
              onClick={() =>
                setDrafts((previous) =>
                  keepLocalAfterConflict(
                    previous,
                    deal.id,
                    deal.evidence_revision,
                    deal.latest_note?.id ?? null,
                    callId,
                    store,
                  ),
                )
              }
            >
              Keep yours
            </button>
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              onClick={() =>
                setDrafts((previous) =>
                  combineNotesAfterConflict(
                    previous,
                    deal.id,
                    deal.evidence_revision,
                    deal.latest_note?.id ?? null,
                    callId,
                    store,
                  ),
                )
              }
            >
              Combine both
            </button>
            <button
              type="button"
              className="v2-btn v2-btn--secondary"
              onClick={() => setDrafts((previous) => acceptRemoteNote(previous, deal.id, callId, store))}
            >
              Use saved note
            </button>
          </div>
        </section>
      )}

      <label className="wc-note-field">
        <span className="wc-field-label">Add note for {deal.name}</span>
        <textarea
          className="wc-textarea"
          rows={3}
          data-note-input={deal.id}
          placeholder="Add a shared call note…"
          value={draft?.localText ?? ""}
          disabled={busy}
          onFocus={onFocusNote}
          onChange={(event) => {
            const localText = event.currentTarget.value;
            setDrafts((previous) =>
              updateNoteDraft(previous, {
                callId: callId,
                dealId: deal.id,
                localText,
                baseRevision: deal.evidence_revision,
                baseNoteId: deal.latest_note?.id ?? null,
                store,
              }),
            );
          }}
        />
      </label>
      <div className="wc-action-row">
        <button
          type="button"
          className="v2-btn v2-btn--primary"
          disabled={busy || Boolean(draft?.conflict) || !draft?.localText.trim()}
          onClick={onSave}
        >
          Save note
        </button>
      </div>
    </div>
  );
}

function RosterFilterBar({
  filters,
  stages,
  onFilters,
}: {
  readonly filters: RosterFilters;
  readonly stages: readonly string[];
  readonly onFilters: Dispatch<SetStateAction<RosterFilters>>;
}) {
  return (
    <section className="wc-filters" aria-label="Filter deals">
      <fieldset className="v2-segmented wc-fieldset" aria-label="Filter by owner">
        {(
          [
            ["all", "All owners"],
            ["joe", "Joe"],
            ["dell", "Dell"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className="v2-segment"
            aria-pressed={filters.owner === value}
            onClick={() => onFilters((current) => ({ ...current, owner: value }))}
          >
            {label}
          </button>
        ))}
      </fieldset>

      <fieldset className="v2-segmented wc-fieldset" aria-label="Filter by scope">
        {(
          [
            ["all", "All deals"],
            ["local", "Local"],
            ["national_account", "National"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className="v2-segment"
            aria-pressed={filters.scope === value}
            onClick={() => onFilters((current) => ({ ...current, scope: value }))}
          >
            {label}
          </button>
        ))}
      </fieldset>

      <label className="wc-search-field">
        <span className="wc-sr-only">Filter deals by name</span>
        <input
          type="search"
          className="wc-input"
          placeholder="Find a deal…"
          value={filters.search}
          onChange={(event) => {
            const nextSearch = event.currentTarget.value;
            onFilters((current) => ({ ...current, search: nextSearch }));
          }}
        />
      </label>

      {stages.length > 1 && (
        <fieldset className="wc-chip-row wc-fieldset" aria-label="Filter by stage">
          <button
            type="button"
            className="v2-btn v2-btn--secondary wc-chip-btn"
            aria-pressed={filters.stage === null}
            onClick={() => onFilters((current) => ({ ...current, stage: null }))}
          >
            All stages
          </button>
          {stages.map((stage) => (
            <button
              key={stage}
              type="button"
              className="v2-btn v2-btn--secondary wc-chip-btn"
              aria-pressed={filters.stage === stage}
              onClick={() => onFilters((current) => ({ ...current, stage }))}
            >
              {stageLabels[stage] ?? stage}
            </button>
          ))}
        </fieldset>
      )}
    </section>
  );
}

function DealWalk({
  visibleIds,
  selectedDealId,
  onSelect,
}: {
  readonly visibleIds: readonly string[];
  readonly selectedDealId: string | null;
  readonly onSelect: (dealId: string, field: CallField, focusRow: boolean) => void;
}) {
  const currentIndex = selectedDealId ? visibleIds.indexOf(selectedDealId) : -1;
  return (
    <fieldset className="wc-walk-controls wc-fieldset" aria-label="Walk active deals">
      <button
        type="button"
        className="v2-btn v2-btn--secondary"
        disabled={currentIndex <= 0}
        onClick={() => {
          const prev = moveSelection(visibleIds, selectedDealId, "prev");
          if (prev) onSelect(prev, "row", true);
        }}
      >
        Previous deal
      </button>
      <button
        type="button"
        className="v2-btn v2-btn--secondary"
        disabled={visibleIds.length === 0 || currentIndex === visibleIds.length - 1}
        onClick={() => {
          const next = moveSelection(visibleIds, selectedDealId, "next");
          if (next) onSelect(next, "row", true);
        }}
      >
        Next deal
      </button>
    </fieldset>
  );
}

function WeeklyCallWorkspace({
  weekOf,
  viewer,
  readOnly = false,
  client,
  initialSnapshot,
  presenceSlot,
  recordingSlot,
  emailSlot,
  mondayBridge,
  draftStore,
  liveVersion = 0,
  onSnapshotChange,
}: WeeklyCallWorkspaceProps) {
  const store = useMemo(() => draftStore ?? createMemoryDraftStore(), [draftStore]);
  const [snapshot, setSnapshot] = useState<WeeklyCallSnapshot | null>(initialSnapshot ?? null);
  const [loading, setLoading] = useState(initialSnapshot === undefined);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [tab, setTab] = useState<WorkspaceTab>("deals");
  const [filters, setFilters] = useState<RosterFilters>(() => defaultFilters());
  const [selectedDealId, setSelectedDealId] = useState<string | null>(initialSnapshot?.roster[0]?.id ?? null);
  const [activeField, setActiveField] = useState<CallField | null>(initialSnapshot?.roster[0] ? "row" : null);
  const [drafts, setDrafts] = useState<NoteDraftMap>(() =>
    initialSnapshot ? restoreDrafts(initialSnapshot.call.id, initialSnapshot.roster, store) : new Map(),
  );
  const [focusAnnouncement, setFocusAnnouncement] = useState("");
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const lastPeerFocusRef = useRef<string>("");
  const restoredCallRef = useRef<string | null>(initialSnapshot?.call.id ?? null);
  const requestSeqRef = useRef(0);
  const [pendingFocus, setPendingFocus] = useState<{ dealId: string; field: CallField } | null>(null);

  const applySnapshot = useCallback(
    (next: WeeklyCallSnapshot | null) => {
      setSnapshot(next);
      onSnapshotChange?.(next);
      if (!next) {
        setSelectedDealId(null);
        setActiveField(null);
        return;
      }
      if (restoredCallRef.current !== next.call.id) {
        restoredCallRef.current = next.call.id;
        setDrafts(restoreDrafts(next.call.id, next.roster, store));
      } else {
        setDrafts((previous) => reconcileRemoteNotes(previous, next.roster));
      }
      setSelectedDealId((previous) =>
        previous && next.roster.some((row) => row.id === previous) ? previous : (next.roster[0]?.id ?? null),
      );
    },
    [onSnapshotChange, store],
  );

  const reload = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      const fresh = await client.readCall(weekOf);
      if (seq !== requestSeqRef.current) return;
      setErrorMessage("");
      applySnapshot(fresh);
    } catch {
      if (seq === requestSeqRef.current) setErrorMessage("Could not load this week's call.");
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [applySnapshot, client, weekOf]);

  useEffect(() => {
    if (initialSnapshot === undefined) {
      void reload();
    }
  }, [initialSnapshot, reload]);

  useEffect(() => {
    if (liveVersion > 0) {
      void reload();
    }
  }, [liveVersion, reload]);

  const phase = callPhase(snapshot);
  const effectiveViewer = snapshot?.viewer ?? viewer;
  const partner = otherPartner(effectiveViewer);
  const roster = snapshot?.roster ?? [];
  const activeCount = useMemo(() => roster.filter((deal) => deal.active).length, [roster]);
  const visibleDeals = useMemo(() => filterRosterDeals(roster, filters), [roster, filters]);
  const visibleIds = useMemo(() => visibleDeals.map((deal) => deal.id), [visibleDeals]);
  const stages = useMemo(() => [...new Set(roster.map((deal) => deal.phase))], [roster]);

  const peer = useMemo(
    () => presenceSlot?.peers.find((entry) => entry.partner !== effectiveViewer) ?? null,
    [presenceSlot?.peers, effectiveViewer],
  );
  const peerFocus = useMemo(() => describePeerFocus(peer, visibleDeals, roster), [peer, visibleDeals, roster]);

  // Announce peer focus changes only (never pointer coordinates or unsaved text).
  useEffect(() => {
    const signature = peerFocus ? `${peerFocus.partner}:${peerFocus.dealId}:${peerFocus.field ?? "row"}` : "";
    if (signature === lastPeerFocusRef.current) return;
    lastPeerFocusRef.current = signature;
    if (peerFocus) {
      const fieldText = peerFocus.field ? ` (${fieldLabels[peerFocus.field]})` : "";
      setFocusAnnouncement(`${peerFocus.partnerLabel} moved to ${peerFocus.dealName}${fieldText}`);
    } else {
      setFocusAnnouncement("");
    }
  }, [peerFocus]);

  const emitFocus = useCallback(
    (dealId: string | null, field: CallField | null) => {
      const signal = buildFocusSignal(dealId, field);
      presenceSlot?.onFocusChange?.(signal.dealId, signal.field);
    },
    [presenceSlot],
  );

  function selectDeal(dealId: string | null, field: CallField = "row", shouldFocusRow = false) {
    setSelectedDealId(dealId);
    setActiveField(dealId ? field : null);
    emitFocus(dealId, dealId ? field : null);
    if (shouldFocusRow && dealId) {
      const row = document.getElementById(mondayRowId(dealId));
      if (row) {
        setPendingFocus(null);
        row.scrollIntoView({ block: "nearest" });
        if (field === "row") row.focus({ preventScroll: true });
      } else {
        setPendingFocus({ dealId, field });
      }
    }
  }

  useEffect(() => {
    if (!pendingFocus || tab !== "deals") return;
    if (!visibleIds.includes(pendingFocus.dealId)) return;
    const row = document.getElementById(mondayRowId(pendingFocus.dealId));
    if (!row) return;
    setPendingFocus(null);
    row.scrollIntoView({ block: "nearest" });
    if (pendingFocus.field === "row") row.focus({ preventScroll: true });
  }, [pendingFocus, tab, visibleIds]);

  function showPeerDeal() {
    if (!peerFocus) return;
    const target = roster.find((deal) => deal.id === peerFocus.dealId);
    if (!target) return;
    setTab("deals");
    if (peerFocus.isFilteredOut) {
      setFilters((current) => revealPeerRow(current, target));
    }
    selectDeal(target.id, "row", true);
    setStatusMessage(`Showing ${peerFocus.partnerLabel}'s deal: ${target.name}.`);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (tab !== "deals") return;
    const action = nextFocusFromKey({
      key: event.key,
      isEditableTarget: isEditableElement(event.target),
      visibleIds,
      selectedDealId,
      activeField,
    });
    if (!action) return;
    event.preventDefault();
    if (action.type === "select") {
      selectDeal(action.dealId, "row", true);
    } else if (action.type === "open_note") {
      selectDeal(action.dealId, "note", false);
      const textarea = document.querySelector<HTMLTextAreaElement>(`[data-note-input="${action.dealId}"]`);
      textarea?.focus();
    } else if (action.type === "exit_field") {
      selectDeal(action.dealId, "row", true);
    } else if (action.type === "show_peer") {
      showPeerDeal();
    }
  }

  async function handleStart(mode: "live" | "retrospective") {
    if (busy) return;
    setBusy(true);
    setErrorMessage("");
    try {
      const next = await client.startCall(
        mode === "live"
          ? { week_of: weekOf, mode: "live", idempotency_key: crypto.randomUUID() }
          : {
              week_of: weekOf,
              mode: "retrospective",
              ended_at: new Date().toISOString(),
              idempotency_key: crypto.randomUUID(),
            },
      );
      applySnapshot(next);
      setStatusMessage(mode === "live" ? "Weekly call started." : "Past call opened for import.");
    } catch {
      setErrorMessage("Could not open this week's call.");
    } finally {
      setBusy(false);
    }
  }

  async function handleEndCall() {
    if (!snapshot || busy) return;
    setBusy(true);
    setErrorMessage("");
    try {
      const result = await client.endCall(snapshot.call.id, {
        revision: snapshot.call.revision,
        idempotency_key: crypto.randomUUID(),
      });
      if (result.status === "conflict") {
        if (result.current) applySnapshot(result.current);
        else await reload();
        setStatusMessage("Call state changed by the other partner. Reloaded.");
      } else {
        applySnapshot(result.snapshot);
        setStatusMessage("Call ended. Cutoff frozen; imports stay open.");
      }
    } catch {
      setErrorMessage("Could not end the call.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveNote(deal: WeeklyCallRosterDeal) {
    if (!snapshot || busy) return;
    const entry = drafts.get(deal.id);
    const text = entry?.localText.trim() ?? "";
    if (!text) {
      setErrorMessage("Write a note before saving.");
      return;
    }
    setBusy(true);
    setErrorMessage("");
    try {
      const result = await client.saveNote(snapshot.call.id, {
        deal_id: deal.id,
        text,
        revision: entry?.baseRevision ?? deal.evidence_revision,
        idempotency_key: crypto.randomUUID(),
      });
      if (result.status === "conflict") {
        const fresh = result.current;
        if (fresh) {
          setSnapshot(fresh);
          onSnapshotChange?.(fresh);
          setDrafts((previous) => {
            const reconciled = reconcileRemoteNotes(previous, fresh.roster);
            const currentEntry = reconciled.get(deal.id);
            if (!currentEntry) return reconciled;
            const latestDeal = fresh.roster.find((row) => row.id === deal.id);
            const next = new Map(reconciled);
            next.set(deal.id, {
              ...currentEntry,
              remoteNote: latestDeal?.latest_note ?? currentEntry.remoteNote,
              conflict: true,
            });
            return next;
          });
        }
        setStatusMessage(`Another note was saved on ${deal.name}. Compare and choose how to keep your text.`);
      } else {
        setDrafts((previous) => acceptRemoteNote(previous, deal.id, snapshot.call.id, store));
        applySnapshot(result.snapshot);
        setStatusMessage(`Shared note saved on ${deal.name}.`);
      }
    } catch {
      setErrorMessage("Could not save the shared note. Your text is still here.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDecideExcerpt(excerptId: string, command: WeeklyExcerptCommand) {
    if (!snapshot || busy) return;
    setBusy(true);
    setErrorMessage("");
    try {
      const result = await client.decideExcerpt(snapshot.call.id, excerptId, command);
      if (result.status === "conflict") {
        if (result.current) applySnapshot(result.current);
        else await reload();
        setStatusMessage("Excerpt changed before your decision. Reloaded.");
      } else {
        applySnapshot(result.snapshot);
        const messageByDecision: Record<WeeklyExcerptCommand["decision"], string> = {
          confirm: "Excerpt confirmed and filed as a shared deal note.",
          correct: "Excerpt moved to the corrected deal.",
          split: "Excerpt split into separate segments.",
          exclude: "Excerpt excluded.",
        };
        setStatusMessage(messageByDecision[command.decision]);
      }
    } catch {
      setErrorMessage("Could not save the excerpt decision.");
    } finally {
      setBusy(false);
    }
  }

  async function handleExcludeInput(inputId: string) {
    if (!snapshot || busy || readOnly) return;
    setBusy(true);
    setErrorMessage("");
    try {
      const result = await client.excludeInput(snapshot.call.id, inputId);
      if (result.status === "conflict") {
        if (result.current) applySnapshot(result.current);
        else await reload();
        setStatusMessage("Call source changed before it could be excluded. Reloaded.");
      } else {
        applySnapshot(result.snapshot);
        setStatusMessage("Call source excluded.");
      }
    } catch {
      setErrorMessage("Could not exclude the call source.");
    } finally {
      setBusy(false);
    }
  }

  async function handlePrepare(confirmedFacts: readonly ConfirmedFactSelection[]) {
    if (!snapshot || busy) return;
    setBusy(true);
    setErrorMessage("");
    try {
      const result = await client.prepareUpdates(snapshot.call.id, {
        revision: snapshot.call.revision,
        idempotency_key: crypto.randomUUID(),
        confirmed_facts: confirmedFacts,
      });
      if (result.status === "conflict") {
        if (result.current) applySnapshot(result.current);
        else await reload();
        setStatusMessage("Call state changed before preparing updates. Reloaded.");
      } else {
        applySnapshot(result.snapshot);
        setStatusMessage(
          result.unstarted
            ? `Weekly updates prepared. Doc couldn’t start ${result.unstarted === 1 ? "1 draft" : `${result.unstarted} drafts`}. Prepare updates again to retry.`
            : "Weekly updates prepared.",
        );
      }
    } catch {
      setErrorMessage("Could not prepare weekly updates.");
    } finally {
      setBusy(false);
    }
  }

  const prepareGate = useMemo(() => canPrepareUpdates(snapshot), [snapshot]);
  const unresolvedExcerptCount = useMemo(
    () =>
      snapshot?.excerpts.filter((excerpt) => excerpt.status === "proposed" || excerpt.status === "unassigned").length ??
      0,
    [snapshot],
  );
  const recordingState = latestRecordingState(recordingSlot, snapshot);

  return (
    <section
      className="wc-workspace"
      aria-label="Weekly call workspace"
      data-phase={phase}
      data-viewer={effectiveViewer}
      onKeyDown={handleKeyDown}
    >
      <WorkspaceHeader
        weekOf={weekOf}
        phase={phase}
        activeCount={snapshot ? activeCount : null}
        viewer={effectiveViewer}
        partner={partner}
        peer={peer}
        peerFocus={peerFocus}
        recordingState={recordingState}
        recordedBy={recordingSlot?.recordedBy ?? null}
        unresolvedExcerptCount={unresolvedExcerptCount}
        tab={tab}
        loading={loading}
        busy={busy}
        onShowPeer={showPeerDeal}
        onStart={handleStart}
        onEndCall={handleEndCall}
        onTab={setTab}
      />

      <div className="wc-sr-only" role="status" aria-live="polite" data-focus-live>
        {focusAnnouncement}
      </div>

      {statusMessage && (
        <p className="wc-status" role="status">
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p className="wc-error" role="alert">
          {errorMessage}
        </p>
      )}

      {loading && <p className="wc-meta">Loading weekly call…</p>}

      {!loading && snapshot && (
        <>
          {recordingSlot && (
            <div className="wc-recording-band" data-recording-slot>
              {recordingSlot.renderControls({
                callId: snapshot.call.id,
                phase,
                disabled: busy,
                onInputChanged: () => {
                  void reload();
                },
              })}
              {snapshot.inputs.length > 0 && (
                <ul className="wc-input-list" aria-label="Call sources">
                  {snapshot.inputs.map((input) => {
                    const canExclude =
                      !readOnly &&
                      input.consented_by === effectiveViewer &&
                      input.status !== "excluded" &&
                      input.status !== "discarded" &&
                      input.processing_state !== "ready";
                    return (
                      <li
                        key={input.id}
                        className="wc-input-item"
                        data-input-id={input.id}
                        data-input-status={input.status}
                      >
                        <span>{input.label}</span>
                        <span className="wc-meta">
                          {recordingLabels[input.processing_state]} · Added by {partnerLabel(input.consented_by)}
                        </span>
                        {canExclude && (
                          <button
                            type="button"
                            className="v2-btn v2-btn--secondary"
                            disabled={busy}
                            data-exclude-input={input.id}
                            onClick={() => void handleExcludeInput(input.id)}
                          >
                            Exclude
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          <div className="wc-nav-band">
            <div className="v2-segmented" role="tablist" aria-label="Weekly call sections">
              <button
                type="button"
                role="tab"
                className="v2-segment"
                aria-selected={tab === "deals"}
                onClick={() => setTab("deals")}
              >
                Deals ({activeCount})
              </button>
              <button
                type="button"
                role="tab"
                className="v2-segment"
                aria-selected={tab === "excerpts"}
                onClick={() => setTab("excerpts")}
              >
                Review excerpts ({unresolvedExcerptCount})
              </button>
              <button
                type="button"
                role="tab"
                className="v2-segment"
                aria-selected={tab === "updates"}
                onClick={() => setTab("updates")}
              >
                Prepare updates
              </button>
            </div>

            {tab === "deals" && (
              <DealWalk visibleIds={visibleIds} selectedDealId={selectedDealId} onSelect={selectDeal} />
            )}
          </div>

          {tab === "deals" && (
            <div className="wc-deals-section" ref={listContainerRef}>
              <RosterFilterBar filters={filters} stages={stages} onFilters={setFilters} />

              {visibleDeals.length === 0 ? (
                <p className="wc-empty">No deals match your current filters.</p>
              ) : (
                <ol className="wc-deal-list" aria-label="Active call deals">
                  {visibleDeals.map((deal) => {
                    const isSelected = selectedDealId === deal.id;
                    const draft = drafts.get(deal.id);
                    return (
                      <DealRow
                        key={deal.id}
                        deal={deal}
                        isSelected={isSelected}
                        peer={peer}
                        reviewedMark={mondayBridge?.reviewedMarks?.get(deal.id)}
                        href={mondayBridge?.dealHref?.(deal.id) ?? `/deals?deal=${deal.id}`}
                        renderRowFacts={mondayBridge?.renderRowFacts}
                        renderRowActions={mondayBridge?.renderRowActions}
                        onOpenDeal={mondayBridge?.onOpenDeal}
                        onSelect={selectDeal}
                      >
                        {isSelected && deal.active && (
                          <NoteEditor
                            deal={deal}
                            draft={draft}
                            partner={partner}
                            busy={busy}
                            callId={snapshot.call.id}
                            store={store}
                            setDrafts={setDrafts}
                            onFocusNote={() => {
                              setActiveField("note");
                              emitFocus(deal.id, "note");
                            }}
                            onSave={() => void handleSaveNote(deal)}
                          />
                        )}
                      </DealRow>
                    );
                  })}
                </ol>
              )}

              {presenceSlot?.renderOverlay && (
                <div className="wc-presence-overlay" aria-hidden="true">
                  {presenceSlot.renderOverlay({
                    container: listContainerRef.current,
                    peers: presenceSlot.peers,
                    rowIdForDeal: mondayRowId,
                  })}
                </div>
              )}
            </div>
          )}

          {tab === "excerpts" && (
            <WeeklyExcerpts
              excerpts={snapshot.excerpts}
              roster={snapshot.roster}
              busy={busy}
              onDecide={handleDecideExcerpt}
            />
          )}

          {tab === "updates" && (
            <WeeklyCoverage
              callId={snapshot.call.id}
              viewer={effectiveViewer}
              roster={snapshot.roster}
              coverage={snapshot.coverage}
              canPrepare={prepareGate}
              preparing={busy}
              onPrepare={handlePrepare}
              emailSlot={emailSlot}
              onRefresh={() => {
                void reload();
              }}
            />
          )}
        </>
      )}
    </section>
  );
}

export type MountedWeeklyCallWorkspace = {
  update(next: Partial<WeeklyCallWorkspaceProps>): void;
  notifyLive(notice: { topic: string; id?: string }): void;
  unmount(): void;
};

export function mountWeeklyCallWorkspace(
  host: HTMLElement,
  initialProps: WeeklyCallWorkspaceProps,
): MountedWeeklyCallWorkspace {
  let props: WeeklyCallWorkspaceProps = initialProps;
  let liveVersion = initialProps.liveVersion ?? 0;
  let root: Root | null = createBoundedRoot(host, "weekly-call-workspace");

  function render() {
    root?.render(<WeeklyCallWorkspace {...props} liveVersion={liveVersion} />);
  }

  render();

  return {
    update(next) {
      props = { ...props, ...next };
      render();
    },
    notifyLive(notice) {
      if (notice.topic === "weekly_call" || notice.topic === "weekly_update" || notice.topic === "deal") {
        liveVersion += 1;
        render();
      }
    },
    unmount() {
      root?.unmount();
      root = null;
    },
  };
}
