import type { SplitClient } from "../src/ui/commission-split-model.ts";

export type FixtureDeal = {
  id: string;
  owner: string | null;
  next_step: string | null;
  next_date: string | null;
  version: number;
  [field: string]: unknown;
};
export type FixtureDealStore = { deals: Map<string, FixtureDeal>; criticalDates: Map<string, unknown[]> };
export declare function createFixtureDealStore(seed: { deals: Record<string, unknown>[] }): FixtureDealStore;

type Change = { subject_id: string; [field: string]: unknown };
export type FixtureClient = SplitClient & {
  mode: "fixture";
  selfActor: string;
  getBoard(args?: Record<string, unknown>): Promise<Record<string, unknown>>;
  getDeal(
    dealId: unknown,
    options?: { signal?: AbortSignal },
  ): Promise<{ deal: FixtureDeal; history: unknown; [field: string]: unknown }>;
  getChanges(cursor: string | null): Promise<{ events: Change[]; [field: string]: unknown }>;
  createDeal(input: Record<string, unknown>): Promise<{ deal: FixtureDeal }>;
  getFilingDeals(): Promise<unknown>;
  readAssuranceHealth(args: unknown): Promise<unknown>;
  notificationPreferences(): Promise<unknown>;
  setNotificationPreference(request: unknown): Promise<unknown>;
  readDocConversation(
    args?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<Record<string, unknown>>;
  listDocConversations(
    args?: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ): Promise<Record<string, unknown>>;
  createDocConversation(request?: Record<string, unknown>): Promise<Record<string, unknown>>;
  renameDocConversation(request?: Record<string, unknown>): Promise<Record<string, unknown>>;
  shareDocConversation(request?: Record<string, unknown>): Promise<Record<string, unknown>>;
  getInvoiceTracker(options?: { signal?: AbortSignal }): Promise<unknown>;
  markInvoicePaid(args: unknown): Promise<unknown>;
  find(args?: Record<string, unknown>, options?: { signal?: AbortSignal; searchRecords?: boolean }): Promise<unknown>;
  getRelationshipNetwork(args?: { signal?: AbortSignal; step?: string; activity?: string }): Promise<unknown>;
  getCalendarMeetings(range: { from: string; to: string }): Promise<unknown>;
};
export declare function createFixtureClient(options?: {
  seedUrl?: string;
  selfActor?: string;
  dealStore?: FixtureDealStore;
  emailReplyDrafts?: boolean;
  scheduleNow?: number;
  today?: () => string;
  outage?: string;
}): Promise<FixtureClient>;
