export declare const BUSINESS_TIME_ZONE: string;
export declare const meetingTime: (value: string, timeZone: string, options?: { date?: boolean }) => string;
export declare function parseTimestamp(value: string): number;
export declare function isoTimestamp(nowMs: number): string;
export declare function businessDay(now?: Date | number): string;
export declare function businessDateChoices(now?: Date): ReadonlyArray<{ label: string; day: string }>;
export type BusinessDateResult =
  | { status: "ready"; day: string }
  | { status: "empty" | "invalid" }
  | { status: "ambiguous"; needs: "date" | "year" };
export declare function parseBusinessDate(text: string, now?: Date): BusinessDateResult;
