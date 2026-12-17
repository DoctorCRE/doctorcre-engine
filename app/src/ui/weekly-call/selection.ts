import { type PartnerSlug, partnerLabel, type WeeklyCallNote, type WeeklyCallRosterDeal } from "./client.ts";

export type CallField = "row" | "note" | "next_step";

export type WeeklyCallPeer = {
  readonly partner: PartnerSlug;
  readonly dealId: string | null;
  readonly field: CallField | null;
};

export type RosterFilters = {
  readonly stage: string | null;
  readonly owner: PartnerSlug | "all";
  readonly scope: "all" | "local" | "national_account";
  readonly search: string;
};

export type NoteDraftEntry = {
  readonly dealId: string;
  readonly localText: string;
  readonly baseRevision: number;
  readonly baseNoteId: string | null;
  readonly remoteNote: WeeklyCallNote | null;
  readonly conflict: boolean;
};

export type NoteDraftMap = ReadonlyMap<string, NoteDraftEntry>;

export type DraftStore = {
  read(callId: string, dealId: string): string;
  write(callId: string, dealId: string, text: string): void;
};

export type PeerFocusDescription = {
  readonly partner: PartnerSlug;
  readonly partnerLabel: string;
  readonly dealId: string;
  readonly dealName: string;
  readonly field: CallField | null;
  readonly isFilteredOut: boolean;
};

export type FocusSignal = {
  readonly dealId: string | null;
  readonly field: CallField | null;
};

export type WorkspaceKeyAction =
  | { readonly type: "select"; readonly dealId: string; readonly field: "row" }
  | { readonly type: "open_note"; readonly dealId: string; readonly field: "note" }
  | { readonly type: "exit_field"; readonly dealId: string | null; readonly field: "row" }
  | { readonly type: "show_peer" };

export function mondayRowId(dealId: string): string {
  return `deal-${dealId}`;
}

export function defaultFilters(): RosterFilters {
  return {
    stage: null,
    owner: "all",
    scope: "all",
    search: "",
  };
}

export function filterRosterDeals(
  deals: readonly WeeklyCallRosterDeal[],
  filters: RosterFilters,
): readonly WeeklyCallRosterDeal[] {
  const query = filters.search.trim().toLowerCase();
  return deals.filter((deal) => {
    if (filters.stage && deal.phase !== filters.stage) return false;
    if (filters.owner !== "all" && deal.owner !== filters.owner) return false;
    if (filters.scope !== "all" && deal.scope !== filters.scope) return false;
    if (query) {
      const haystack = `${deal.name} ${deal.account_name ?? ""} ${deal.next_step ?? ""}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

export function moveSelection(
  visibleIds: readonly string[],
  currentId: string | null,
  direction: "next" | "prev" | "first" | "last",
): string | null {
  if (visibleIds.length === 0) return null;
  if (direction === "first") return visibleIds[0] ?? null;
  if (direction === "last") return visibleIds[visibleIds.length - 1] ?? null;
  const index = currentId ? visibleIds.indexOf(currentId) : -1;
  if (index === -1) return visibleIds[0] ?? null;
  if (direction === "next") return visibleIds[Math.min(visibleIds.length - 1, index + 1)] ?? null;
  return visibleIds[Math.max(0, index - 1)] ?? null;
}

export function nextFocusFromKey({
  key,
  isEditableTarget,
  visibleIds,
  selectedDealId,
  activeField,
}: {
  key: string;
  isEditableTarget: boolean;
  visibleIds: readonly string[];
  selectedDealId: string | null;
  activeField: CallField | null;
}): WorkspaceKeyAction | null {
  if (key === "Escape") {
    if (isEditableTarget || (activeField && activeField !== "row")) {
      return { type: "exit_field", dealId: selectedDealId, field: "row" };
    }
    return null;
  }
  if (isEditableTarget) return null;
  if (key === "ArrowDown" || key === "j") {
    const dealId = moveSelection(visibleIds, selectedDealId, "next");
    return dealId ? { type: "select", dealId, field: "row" } : null;
  }
  if (key === "ArrowUp" || key === "k") {
    const dealId = moveSelection(visibleIds, selectedDealId, "prev");
    return dealId ? { type: "select", dealId, field: "row" } : null;
  }
  if (key === "Home") {
    const dealId = moveSelection(visibleIds, selectedDealId, "first");
    return dealId ? { type: "select", dealId, field: "row" } : null;
  }
  if (key === "End") {
    const dealId = moveSelection(visibleIds, selectedDealId, "last");
    return dealId ? { type: "select", dealId, field: "row" } : null;
  }
  if (key === "Enter" && selectedDealId) {
    return { type: "open_note", dealId: selectedDealId, field: "note" };
  }
  if (key === "g") {
    return { type: "show_peer" };
  }
  return null;
}

export function describePeerFocus(
  peer: WeeklyCallPeer | null | undefined,
  visibleDeals: readonly WeeklyCallRosterDeal[],
  allDeals: readonly WeeklyCallRosterDeal[],
): PeerFocusDescription | null {
  if (!peer?.dealId) return null;
  const deal = allDeals.find((row) => row.id === peer.dealId);
  if (!deal) return null;
  const isVisible = visibleDeals.some((row) => row.id === peer.dealId);
  return {
    partner: peer.partner,
    partnerLabel: partnerLabel(peer.partner),
    dealId: deal.id,
    dealName: deal.name,
    field: peer.field,
    isFilteredOut: !isVisible,
  };
}

export function revealPeerRow(filters: RosterFilters, deal: WeeklyCallRosterDeal): RosterFilters {
  const query = filters.search.trim().toLowerCase();
  const haystack = `${deal.name} ${deal.account_name ?? ""} ${deal.next_step ?? ""}`.toLowerCase();
  return {
    stage: filters.stage && filters.stage !== deal.phase ? null : filters.stage,
    owner: filters.owner !== "all" && filters.owner !== deal.owner ? "all" : filters.owner,
    scope: filters.scope !== "all" && filters.scope !== deal.scope ? "all" : filters.scope,
    search: query && !haystack.includes(query) ? "" : filters.search,
  };
}

// Strict presence payload: only dealId and field ever cross the channel, never unsaved note text.
export function buildFocusSignal(dealId: string | null, field: CallField | null): FocusSignal {
  if (!dealId) return { dealId: null, field: null };
  return { dealId, field: field ?? "row" };
}

export function createMemoryDraftStore(): DraftStore {
  const entries = new Map<string, string>();
  const keyFor = (callId: string, dealId: string) => `${callId}:${dealId}`;
  return {
    read(callId, dealId) {
      return entries.get(keyFor(callId, dealId)) ?? "";
    },
    write(callId, dealId, text) {
      const key = keyFor(callId, dealId);
      if (text) entries.set(key, text);
      else entries.delete(key);
    },
  };
}

export function restoreDrafts(callId: string, deals: readonly WeeklyCallRosterDeal[], store: DraftStore): NoteDraftMap {
  const next = new Map<string, NoteDraftEntry>();
  for (const deal of deals) {
    const saved = store.read(callId, deal.id);
    if (!saved.trim()) continue;
    next.set(deal.id, {
      dealId: deal.id,
      localText: saved,
      baseRevision: deal.evidence_revision,
      baseNoteId: deal.latest_note?.id ?? null,
      remoteNote: null,
      conflict: false,
    });
  }
  return next;
}

export function updateNoteDraft(
  drafts: NoteDraftMap,
  {
    callId,
    dealId,
    localText,
    baseRevision,
    baseNoteId,
    store,
  }: {
    callId: string;
    dealId: string;
    localText: string;
    baseRevision: number;
    baseNoteId: string | null;
    store: DraftStore;
  },
): NoteDraftMap {
  const next = new Map(drafts);
  store.write(callId, dealId, localText);
  if (!localText) {
    next.delete(dealId);
    return next;
  }
  const existing = next.get(dealId);
  next.set(dealId, {
    dealId,
    localText,
    baseRevision: existing?.baseRevision ?? baseRevision,
    baseNoteId: existing ? existing.baseNoteId : baseNoteId,
    remoteNote: existing?.remoteNote ?? null,
    conflict: existing?.conflict ?? false,
  });
  return next;
}

export function reconcileRemoteNotes(
  drafts: NoteDraftMap,
  incomingDeals: readonly WeeklyCallRosterDeal[],
  callRevision: number,
): NoteDraftMap {
  if (drafts.size === 0) return drafts;
  const byId = new Map(incomingDeals.map((deal) => [deal.id, deal]));
  const next = new Map(drafts);
  for (const [dealId, draft] of drafts) {
    if (!draft.localText.trim()) {
      next.delete(dealId);
      continue;
    }
    const deal = byId.get(dealId);
    if (!deal) continue;
    const latestNote = deal.latest_note;
    const noteChanged = latestNote !== null && latestNote.id !== draft.baseNoteId;
    const revisionAdvanced = deal.evidence_revision > draft.baseRevision || callRevision > draft.baseRevision;
    if (noteChanged || (revisionAdvanced && latestNote !== null && latestNote.text !== draft.localText.trim())) {
      next.set(dealId, {
        ...draft,
        remoteNote: latestNote,
        conflict: true,
      });
    }
  }
  return next;
}

export function keepLocalAfterConflict(
  drafts: NoteDraftMap,
  dealId: string,
  latestRevision: number,
  latestNoteId: string | null,
  callId: string,
  store: DraftStore,
): NoteDraftMap {
  const existing = drafts.get(dealId);
  if (!existing) return drafts;
  const next = new Map(drafts);
  store.write(callId, dealId, existing.localText);
  next.set(dealId, {
    ...existing,
    baseRevision: latestRevision,
    baseNoteId: latestNoteId,
    remoteNote: null,
    conflict: false,
  });
  return next;
}

export function combineNotesAfterConflict(
  drafts: NoteDraftMap,
  dealId: string,
  latestRevision: number,
  latestNoteId: string | null,
  callId: string,
  store: DraftStore,
): NoteDraftMap {
  const existing = drafts.get(dealId);
  if (!existing) return drafts;
  const remoteText = existing.remoteNote?.text.trim() ?? "";
  const localText = existing.localText.trim();
  const merged = remoteText && localText ? `${remoteText}\n\n${localText}` : localText || remoteText;
  const next = new Map(drafts);
  store.write(callId, dealId, merged);
  next.set(dealId, {
    dealId,
    localText: merged,
    baseRevision: latestRevision,
    baseNoteId: latestNoteId,
    remoteNote: null,
    conflict: false,
  });
  return next;
}

export function acceptRemoteNote(
  drafts: NoteDraftMap,
  dealId: string,
  callId: string,
  store: DraftStore,
): NoteDraftMap {
  const next = new Map(drafts);
  store.write(callId, dealId, "");
  next.delete(dealId);
  return next;
}
