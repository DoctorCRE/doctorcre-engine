export function visibleLeads<T extends { id: string }>(leads: T[], filters?: Record<string, string>): T[];
export function marketCounts<T extends { id: string }, Place extends { id: string }>(
  leads: T[],
  filters?: Record<string, string>,
  locate?: (lead: T) => Place | null,
  followUp?: (lead: T) => { days_overdue: number } | null | undefined,
): {
  key: string;
  count: number;
  actionCount: number;
  unlocatedIds: string[];
  locations: { place: Place; leadIds: string[]; actionCount: number }[];
}[];

export function leadTitle(lead: object): string;
