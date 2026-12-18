type SaveResult =
  | { ok: true; data: Record<string, unknown>; sent: Record<string, unknown> }
  | { ok: false; problem: Record<string, unknown>; pending: boolean };

export type ProspectClient = {
  prospectRequest: (path: string, init?: RequestInit) => Promise<Response>;
  saveProspect: (path: string, operation: string, receipt: string, args?: object) => Promise<SaveResult>;
};

export type DealStep = { id: string; change_id?: number | null; description: string; due_on: string | null };
type DealEdit =
  | { kind: "note"; text: string }
  | { kind: "step"; text: string; due: string | null; current: DealStep | null };
type ReviewMarkTarget = {
  id: string;
  kind: "deal" | "prospect";
  reviewed: { id: string | null } | null;
  reviewVersion: number | null;
};
export type ReviewEdits = {
  actor: string;
  today: string;
  prospect: ProspectClient;
  mark: (row: ReviewMarkTarget, confirm: boolean) => Promise<SaveResult>;
  step: (id: string) => Promise<DealStep | null>;
  deal: (
    row: { id: string; seen: number | null },
    edit: DealEdit,
  ) => Promise<{
    status: string;
    hint?: string;
    message?: string;
  } | null>;
};
export type ReviewNote = { id: string; summary: string; by: string | null; at: string | null };
export type ReviewData = {
  read: (signal?: AbortSignal) => Promise<{ review: unknown; canEdit: boolean }>;
  edits: () => Promise<ReviewEdits>;
  dealNotes: (id: string, signal: AbortSignal) => Promise<ReviewNote[]>;
  phaseLabel: (phase: string) => string | undefined;
  dateLabel: (date: string) => string | null;
  timeLabel: (time: string | null) => string;
  authorLabel: (author: string | null) => string;
};

export declare function createWeeklyReviewClient(week: string): ReviewData;
export declare function authorLabel(slug: string | null | undefined): string;
export declare function fetchRead(path: string, init?: RequestInit): Promise<Response>;
export type CurrentRead = {
  run<T, R>(
    operation: (leg: { signal: AbortSignal; read<V>(promise: Promise<V>): Promise<V> }) => Promise<T>,
    handlers: { success: (value: T) => R; failure: (error: unknown) => R },
  ): Promise<R | undefined>;
};
export declare function createCurrentRead(): CurrentRead;
export declare function createLiveClient(options?: Record<string, unknown>): {
  getBoard(options: { workspace: string }): Promise<unknown>;
};
