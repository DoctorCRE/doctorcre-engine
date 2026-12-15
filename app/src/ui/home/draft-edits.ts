import { reportAppFailure } from "../failure-report.ts";
import { isRecord } from "./record.ts";

type DraftVersion = { subject: string; body: string; baseVersion: string };
export type DraftProvenance = { kind: "unchanged" } | { kind: "manual" } | { kind: "rewrite"; rewriteId: string };
export type ReviewDraftEdit = DraftVersion & { provenance: DraftProvenance };
export type DraftEdit = DraftVersion | ReviewDraftEdit;

export const unchangedDraft = { kind: "unchanged" } as const;
export const manualDraft = { kind: "manual" } as const;

export function readDraftProvenance(rewriteId: unknown): DraftProvenance {
  if (typeof rewriteId === "string") return { kind: "rewrite", rewriteId };
  return rewriteId === null ? manualDraft : unchangedDraft;
}

export function serializeDraftProvenance(provenance: DraftProvenance) {
  switch (provenance.kind) {
    case "unchanged":
      return {};
    case "manual":
      return { rewrite_id: null };
    case "rewrite":
      return { rewrite_id: provenance.rewriteId };
  }
}

export function rebaseDraftProvenance(provenance: DraftProvenance) {
  return provenance.kind === "manual" ? provenance : unchangedDraft;
}

export function editDraftBody(provenance: DraftProvenance) {
  return provenance.kind === "unchanged" ? manualDraft : provenance;
}

export type TextDraft = {
  read(): string;
  write(text: string, options?: { evictOnFailure: boolean }): void;
};
export type ReviewDraftStore = {
  deviceTextDraft(kind: string, ...scope: string[]): TextDraft;
  clearDeviceTextDrafts(kind: string, ...scope: string[]): void;
};
const filingReasonKind = "home-filing-reason";

function draftEdits(privateDraft?: (id: string) => TextDraft) {
  const edits = new Map<string, ReviewDraftEdit>();
  return {
    entries: () => edits.entries(),
    read(id: string): ReviewDraftEdit | undefined {
      const current = edits.get(id);
      if (current) return current;
      const stored = privateDraft?.(id).read();
      if (!stored) return;
      try {
        const value: unknown = JSON.parse(stored);
        if (!isRecord(value)) return;
        const { subject, body, baseVersion, rewrite_id } = value;
        if (typeof subject === "string" && typeof body === "string" && typeof baseVersion === "string")
          return { subject, body, baseVersion, provenance: readDraftProvenance(rewrite_id) };
      } catch (error) {
        if (!(error instanceof SyntaxError)) reportAppFailure("Could not read a Home draft edit.", error);
      }
    },
    write(id: string, edit: DraftEdit | null) {
      const storage = privateDraft?.(id);
      if (edit) {
        const current = "provenance" in edit ? edit : { ...edit, provenance: unchangedDraft };
        const { provenance, ...text } = current;
        edits.set(id, current);
        storage?.write(JSON.stringify({ ...text, ...serializeDraftProvenance(provenance) }), { evictOnFailure: true });
      } else {
        edits.delete(id);
        storage?.write("", { evictOnFailure: true });
      }
    },
  };
}

export function createDraftEdits(store?: ReviewDraftStore) {
  return {
    decisionReplies: new Set<string>(),
    engine: draftEdits(store && ((id) => store.deviceTextDraft("home-reply", id))),
    legacy: draftEdits(),
    decisionEmails: draftEdits(),
    dropReason: (id: string) => store?.deviceTextDraft("home-drop-reason", id),
    filingReason: (proposalId: string, dealId: string) => store?.deviceTextDraft(filingReasonKind, proposalId, dealId),
    clearFilingReasons: (proposalId: string) => store?.clearDeviceTextDrafts(filingReasonKind, proposalId),
  };
}

export type DraftEdits = ReturnType<typeof createDraftEdits>;
