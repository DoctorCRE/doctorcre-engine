export type CriticalDateEntry = {
  key: string;
  deal_id: string;
  deal_name: string;
  day: string | null;
  label: string;
  kind: string | null;
  kind_label: string;
  source: string | null;
  status: string | null;
  settled: boolean;
};

export declare function toDay(value: unknown): string | null;
export declare function isCalendarDay(value: unknown): value is string;
export declare function localToday(now?: Date | number): string;
export declare function addDays(day: string, count: number): string;
export declare function criticalDateEntries(
  deal: { id: string; name?: string | null | undefined },
  detail: { critical_dates?: readonly Record<string, unknown>[] } | null | undefined,
): { entries: CriticalDateEntry[]; undated: CriticalDateEntry[] };
