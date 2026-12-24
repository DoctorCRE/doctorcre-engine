import { emailActivity, isEmailActivity } from "../plain-activity.ts";
import { compareInstants } from "./change-receipts.ts";
import { knownAuthor } from "./client.ts";
import { partnerName } from "./visual-system.ts";
import {
  clientNoteText,
  type VendorConversationEntry,
  vendorConversationContains,
} from "./workspace-business-model.ts";

export const ACTIVITY_LIMIT = 10;
const QUERY_MAX = 200;

export type ActivityRecordInput = {
  id?: string | null | undefined;
  party_id?: string | null | undefined;
  name?: string | null | undefined;
  ref?: string | null | undefined;
  email?: string | null | undefined;
  people?: readonly { office?: { street_address?: string | null | undefined } | null | undefined }[] | null | undefined;
  relationship?: { recent_entries?: readonly VendorConversationEntry[] } | null | undefined;
};

export type ActivityRow = {
  when: string | null;
  actor: string | null;
  what: string;
  kind: "event" | "activity";
  owed: string | null;
};

export type ClientEmailSummary = {
  line: string;
  subject: string | undefined;
  header: string | null;
  body: string | null;
};

export type ClientActivityRow = {
  when: string | null;
  actor: string | null;
  stepOwner: string | null;
  filedOn: string | null;
  what: string;
  dealId: string | null;
  email: ClientEmailSummary | null;
};

export type ActivityStateResult =
  | { state: "no_ref" | "unavailable" | "not_found" | "mismatch" }
  | { state: "ambiguous"; count: number }
  | { state: "empty"; rows: [] }
  | {
      state: "ready";
      rows: (ActivityRow | ClientActivityRow)[];
      visibleRows?: (ActivityRow | ClientActivityRow)[];
    };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const activityId = (value: unknown) => (typeof value === "string" && uuid.test(value) ? value.toLowerCase() : null);
const vendorPartyId = (record: ActivityRecordInput | null | undefined, dataset: string | undefined) =>
  dataset === "vendors" ? (activityId(record?.party_id) ?? activityId(record?.id)) : null;
const recordRef = (record: ActivityRecordInput | null | undefined) =>
  typeof record?.ref === "string" ? record.ref.trim() : "";

/** The one request, or null when the answer could never be verified. */
export function activityRequest(
  record: ActivityRecordInput | null | undefined,
  dataset?: string,
): { query: string; limit: number; ref: string } | null {
  const name = typeof record?.name === "string" ? record.name.trim() : "";
  const ref = vendorPartyId(record, dataset) ?? recordRef(record);
  if (!name || !ref || name.length > QUERY_MAX) return null;
  return { query: name, limit: dataset === "clients" ? 50 : ACTIVITY_LIMIT, ref };
}

function words(slug: unknown): string {
  const text = String(slug || "")
    .replace(/[_-]+/g, " ")
    .trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "Recorded change";
}

/** Only the fields a person reads; the raw `detail` object never leaves here. */
function timelineRow(row: unknown): ActivityRow {
  const item = isRecord(row) ? row : {};
  return {
    when: typeof item.occurred_at === "string" ? item.occurred_at : null,
    actor: knownAuthor(item.actor) ?? null,
    what: typeof item.summary === "string" && item.summary.trim() ? item.summary.trim() : words(item.verb),
    kind: item.entry_kind === "event" ? "event" : "activity",
    owed: typeof item.owed === "string" && item.owed ? item.owed : null,
  };
}

const FILED_KINDS = new Set(["deal", "company", "person"]);

export function vendorActivity(record: ActivityRecordInput, summary: string | null | undefined): string {
  return emailActivity({
    summary: summary ?? null,
    contacts: [{ name: record.name ?? null, email: record.email ?? null, role: "vendor" }],
    properties: (record.people ?? []).flatMap(({ office }) =>
      office ? [{ name: null, address: office.street_address ?? "" }] : [],
    ),
  });
}

function clientEmail(source: Record<string, unknown>, record: ActivityRecordInput): ClientEmailSummary | null {
  if (typeof source.verb !== "string" || !isEmailActivity(source.verb)) return null;
  const summary = typeof source.summary === "string" ? source.summary : null;
  const subject = typeof source.email_subject === "string" ? source.email_subject : null;
  const header = /^(Email (?:from|to)) ([^:\n]+):\s*/i.exec(summary ?? "");
  const name = header?.[2]
    ?.split(/\s+/)
    .filter((part) => !part.includes("@"))
    .join(" ")
    .trim();
  const line =
    typeof source.email_line === "string" && source.email_line
      ? source.email_line
      : emailActivity({
          summary,
          subject,
          contacts: [{ name: record.name ?? null, email: record.email ?? null, role: "client" }],
        });
  return {
    line,
    subject: subject ?? summary?.slice(header?.[0].length ?? 0),
    header: header && name ? `${header[1]} ${name}` : null,
    body: typeof source.detail === "string" ? source.detail : null,
  };
}

function clientTimelineRow(rawSource: unknown, record: ActivityRecordInput): ClientActivityRow {
  const source = isRecord(rawSource) ? rawSource : {};
  const row = timelineRow(source);
  const email = clientEmail(source, record);
  const what = clientNoteText(email?.line ?? row.what);
  const dealId =
    typeof source.deal_id === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(source.deal_id)
      ? source.deal_id
      : null;
  const filed = isRecord(source.filed_on) ? source.filed_on : null;
  const filedKind = typeof filed?.kind === "string" ? filed.kind : "";
  const filedOn =
    filed && FILED_KINDS.has(filedKind) && typeof filed.name === "string" && filed.name.trim()
      ? `on ${filedKind === "deal" ? "deal " : ""}${filed.name.trim()}`
      : null;
  const owner = typeof source.step_owner === "string" ? partnerName(source.step_owner.trim()) : "";
  return {
    when: row.when,
    actor: row.actor,
    stepOwner: owner ? `${owner}’s step` : null,
    filedOn,
    what:
      what
        .replace(/[^\s<>@,;]+@[^\s<>@,;]+/g, "")
        .replace(/\s+/g, " ")
        .trim() || "Recorded activity",
    dealId,
    email,
  };
}

function mapTimelineRow(
  source: unknown,
  record: ActivityRecordInput,
  dataset: string | undefined,
): ActivityRow | ClientActivityRow {
  if (dataset === "clients") return clientTimelineRow(source, record);
  const row = timelineRow(source);
  const verb = isRecord(source) ? source.verb : undefined;
  const emailLine = isRecord(source) && typeof source.email_line === "string" ? source.email_line : "";
  if (dataset === "vendors" && typeof verb === "string" && isEmailActivity(verb)) {
    row.what = vendorActivity(record, emailLine || row.what);
  }
  return row;
}

function timelineState(
  record: ActivityRecordInput,
  timeline: readonly unknown[],
  dataset?: string,
): ActivityStateResult {
  if (!timeline.length) return { state: "empty", rows: [] };
  const items = timeline
    .map((source) => ({ source, row: mapTimelineRow(source, record, dataset) }))
    .sort((a, b) => compareInstants(a.row.when, b.row.when));
  const rows = items.map(({ row }) => row);
  const entries = dataset === "vendors" ? record.relationship?.recent_entries : undefined;
  if (!entries?.length) return { state: "ready", rows };
  const visibleRows = items
    .filter(
      ({ source }) =>
        !isRecord(source) ||
        source.entry_kind === "event" ||
        !vendorConversationContains(entries, {
          id: source.id,
          kind: source.verb,
          summary: source.summary,
          detail: source.detail,
          when: source.occurred_at,
        }),
    )
    .map(({ row }) => row);
  return visibleRows.length === rows.length ? { state: "ready", rows } : { state: "ready", rows, visibleRows };
}

function matchesActivity(match: unknown, subject: unknown, ref: string, party: string | null): boolean {
  if (party && isRecord(subject)) {
    const id = activityId(subject.id);
    if (id) return party === id && subject.type !== "deal";
  }
  if (!isRecord(match) || typeof match.target !== "string") return false;
  const target = match.target.trim().toLowerCase();
  return Boolean(target && (target === ref || target === party));
}

/** What a find-and-catch-up answer means for THIS record. */
export function activityState(
  record: ActivityRecordInput | null | undefined,
  answer: unknown,
  dataset?: string,
): ActivityStateResult {
  const ref = recordRef(record).toLowerCase();
  const party = vendorPartyId(record, dataset);
  if ((!party && !ref) || !record) return { state: "no_ref" };
  if (!isRecord(answer)) return { state: "unavailable" };
  if (answer.state === "not_found") return { state: "not_found" };
  if (answer.state === "needs_disambiguation") {
    const count =
      typeof answer.candidate_count === "number" && Number.isInteger(answer.candidate_count)
        ? answer.candidate_count
        : Array.isArray(answer.candidates)
          ? answer.candidates.length
          : 0;
    return { state: "ambiguous", count };
  }
  if (answer.state !== "completed") return { state: "unavailable" };
  const catchUp = isRecord(answer.catch_up) ? answer.catch_up : null;
  if (!matchesActivity(answer.match, catchUp?.subject, ref, party)) return { state: "mismatch" };
  const timeline = catchUp?.timeline;
  return Array.isArray(timeline) ? timelineState(record, timeline, dataset) : { state: "unavailable" };
}

/** Plain copy for every state that is not a list of rows. */
export function activityCopy({
  state,
  count = 0,
}: {
  state?: string | undefined;
  count?: number | undefined;
} = {}): string {
  switch (state) {
    case "loading":
      return "Loading activity…";
    case "empty":
      return "No recent activity";
    case "not_found":
      return "Activity unavailable";
    case "ambiguous":
      return `${count} matching records. Activity unavailable.`;
    case "mismatch":
      return "Activity belongs to a different record.";
    case "no_ref":
      return "Activity unavailable";
    default:
      return "Activity temporarily unavailable";
  }
}
