import { newestFirst } from "./change-receipts.ts";

export type MeetingEvidenceItem = {
  id: string;
  kind: "meeting";
  title: string;
  when: string;
  source: string;
};

export type MeetingEvidenceResult =
  | { state: "unavailable"; count: null; items: [] }
  | { state: "ready"; count: number; items: MeetingEvidenceItem[] };

type ValidMeetingRow = {
  id: string;
  kind: "meeting";
  source: string;
  summary: string;
  occurred_at: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

const instant = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));

const isValidMeeting = (row: Record<string, unknown>): row is ValidMeetingRow =>
  row.kind === "meeting" && text(row.id) && text(row.source) && text(row.summary) && instant(row.occurred_at);

export function unavailableEvidence(): { state: "unavailable"; count: null; items: [] } {
  return { state: "unavailable", count: null, items: [] };
}

export function meetingEvidence(activities: unknown): MeetingEvidenceResult {
  if (!Array.isArray(activities)) return unavailableEvidence();
  const meetings = activities.filter((row): row is Record<string, unknown> => isRecord(row) && row.kind === "meeting");
  const valid: ValidMeetingRow[] = [];
  for (const row of meetings) {
    if (!isValidMeeting(row)) return unavailableEvidence();
    valid.push(row);
  }
  return {
    state: "ready",
    count: valid.length,
    items: newestFirst(
      valid.map((row) => ({
        id: row.id,
        kind: "meeting" as const,
        title: row.summary,
        when: row.occurred_at,
        source: `${row.source} · CARR deal activity`,
      })),
      (item) => item.when,
    ),
  };
}
