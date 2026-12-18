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
export type FixtureClient = {
  getBoard(): Promise<Record<string, unknown>>;
  getDeal(dealId: unknown): Promise<{ deal: FixtureDeal; history: unknown; [field: string]: unknown }>;
  getChanges(cursor: string | null): Promise<{ events: Change[]; [field: string]: unknown }>;
  createDeal(input: Record<string, unknown>): Promise<{ deal: FixtureDeal }>;
  getFilingDeals(): Promise<unknown>;
};
export declare function createFixtureClient(options?: {
  seedUrl?: string;
  selfActor?: string;
  dealStore?: FixtureDealStore;
  emailReplyDrafts?: boolean;
  scheduleNow?: number;
  today?: () => string;
}): Promise<FixtureClient>;
