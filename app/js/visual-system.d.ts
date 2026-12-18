export type FeedbackState = "idle" | "pending" | "confirmed" | "refused" | "unknown" | "checking" | "undone";
export declare const FEEDBACK_STATES: readonly FeedbackState[];
export function feedbackLabel(record: { state: string }): string;
export function withoutRecordCodes(text: string): string;
export function formatCalendarDate(value: Date | string | number | null): string | null;
export function formatClock(value: Date | string | number | null | undefined): string | null;
export function partnerName(value: unknown): string;
