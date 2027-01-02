import {
  type DOC_SCOREBOARD_REJECTION_REASONS,
  type DOC_SCOREBOARD_SUGGESTION_KINDS,
  type DocScoreboardPartner,
  parseDocScoreboard,
} from "../../../../shared/doc-scoreboard.ts";
import type { SystemJob, SystemJobStatus } from "../../../../shared/system-jobs.ts";
import { BUSINESS_TIME_ZONE, isoTimestamp, meetingTime, parseTimestamp } from "./business-date.ts";

/** The one sentence any refusal becomes, whatever the server said. */
export const REFUSAL_SENTENCE = "Temporarily unavailable";

export const APP_READ_ID = "app";
const APP_REFUSAL_SENTENCE = "the app did not answer";

export const SNAPSHOT_KEY = "doctorcre.status-snapshot.v1";
const SNAPSHOT_SCHEMA = "doctorcre-status-snapshot.v1";

/** The only keys a stored read may carry. Anything else is a payload leak. */
export const SNAPSHOT_READ_KEYS = Object.freeze(["id", "state", "observed_at", "reason", "coverage_word"] as const);

const ACTION_RETRY = "Refresh in a moment to try again.";

type StatusRead = { state?: unknown; observed_at?: unknown } | null | undefined;
type StatusSnapshot = { saved_at?: string | null } | null | undefined;

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
const answered = (read: unknown) => field(read, "state") === "read";
const statusClock = (value: unknown) =>
  typeof value === "string" && Number.isFinite(parseTimestamp(value)) ? meetingTime(value, BUSINESS_TIME_ZONE) : null;

export function appCheckText(release: StatusRead): string {
  if (release?.state === "pending") return "";
  const clock = answered(release) ? statusClock(release?.observed_at) : null;
  return clock ? `Checked ${clock}` : "Check time unavailable";
}

export function statusHeadline({
  release,
  snapshot = null,
  jobsNeedingAttention = 0,
}: {
  release: StatusRead;
  snapshot?: StatusSnapshot;
  jobsNeedingAttention?: number;
}) {
  if (release?.state === "pending") {
    return { scenario: 0, orb: "refreshing", headline: "Updating…", action: "", lastKnown: false };
  }
  if (answered(release)) {
    if (jobsNeedingAttention > 0) {
      return {
        scenario: 2,
        orb: "attention",
        headline:
          jobsNeedingAttention === 1
            ? "1 system job needs attention."
            : `${jobsNeedingAttention} system jobs need attention.`,
        action: "",
        lastKnown: false,
      };
    }
    return { scenario: 1, orb: "healthy", headline: "DoctorCRE is available.", action: "", lastKnown: false };
  }
  const savedAt = snapshot?.saved_at;
  return {
    scenario: savedAt ? 3 : 4,
    orb: "urgent",
    headline: "The DoctorCRE app itself did not answer.",
    action: ACTION_RETRY,
    lastKnown: Boolean(savedAt),
    lastKnownAsOf: savedAt ? `as of ${statusClock(savedAt)}` : null,
  };
}

/**
 * The stored picture: which reads answered and when, and nothing else. No
 * titles, no refs, no counts of operational items — a device cache of business
 * rows is exactly the stale-looks-live failure the service worker already
 * refuses for /api/, and this file will not reintroduce it.
 */
export function snapshotFromReads(reads: unknown, nowMs: number) {
  const ids = field(reads, APP_READ_ID) ? [APP_READ_ID] : [];
  return {
    schema: SNAPSHOT_SCHEMA,
    saved_at: isoTimestamp(nowMs),
    reads: ids.map((id) => {
      const read = field(reads, id) || {};
      const ok = answered(read);
      const observedAt = field(read, "observed_at");
      return {
        id,
        state: ok ? "read" : "unknown",
        observed_at: ok && typeof observedAt === "string" ? observedAt : null,
        reason: ok ? null : id === APP_READ_ID ? APP_REFUSAL_SENTENCE : REFUSAL_SENTENCE,
        coverage_word: ok ? "read" : "unknown",
      };
    }),
  };
}

const errorName = (error: unknown) => field(error, "name");

function parsedSnapshot(raw: string) {
  const parsed: unknown = JSON.parse(raw);
  if (field(parsed, "schema") !== SNAPSHOT_SCHEMA) return null;
  const savedAt = field(parsed, "saved_at");
  if (typeof savedAt !== "string" || !Number.isFinite(parseTimestamp(savedAt))) return null;
  const rows = field(parsed, "reads");
  if (!Array.isArray(rows)) return null;
  const reads = rows
    .filter((row: unknown) => field(row, "id") === APP_READ_ID)
    .map((row: unknown) => Object.fromEntries(SNAPSHOT_READ_KEYS.map((key) => [key, field(row, key) ?? null])));
  return { schema: SNAPSHOT_SCHEMA, saved_at: savedAt, reads };
}

/** Never throws, never returns a half-read shape: a bad store is simply absent. */
export function readSnapshot(storage: Pick<Storage, "getItem"> | null | undefined) {
  try {
    const raw = storage?.getItem?.(SNAPSHOT_KEY);
    if (typeof raw !== "string" || raw.length === 0) return null;
    return parsedSnapshot(raw);
  } catch (error) {
    if (
      !(error instanceof SyntaxError) &&
      errorName(error) !== "SecurityError" &&
      errorName(error) !== "QuotaExceededError"
    )
      console.warn("Could not read the saved status snapshot", { name: errorName(error) });
    return null;
  }
}

/** Returns whether the write landed; a refusing store is not an error here. */
export function writeSnapshot(storage: Pick<Storage, "setItem"> | null | undefined, snapshot: unknown): boolean {
  if (!storage) return false;
  try {
    storage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot));
    return true;
  } catch (error) {
    if (errorName(error) !== "SecurityError" && errorName(error) !== "QuotaExceededError")
      console.warn("Could not save the status snapshot", { name: errorName(error) });
    return false;
  }
}

const SYSTEM_JOB_STATUSES: readonly SystemJobStatus[] = ["healthy", "failing", "overdue"];
const optionalText = (value: unknown) => value === null || typeof value === "string";

function isSystemJob(value: unknown): value is SystemJob {
  const status = field(value, "status");
  const source = field(value, "source");
  return (
    typeof field(value, "job_name") === "string" &&
    typeof field(value, "label") === "string" &&
    (source === "engine_cron" || source === "mac_job") &&
    SYSTEM_JOB_STATUSES.some((known) => known === status) &&
    optionalText(field(value, "owner_slug")) &&
    typeof field(value, "last_run_at") === "string" &&
    optionalText(field(value, "last_ok_at")) &&
    optionalText(field(value, "last_failure_kind")) &&
    optionalText(field(value, "commit_sha")) &&
    typeof field(value, "consecutive_failures") === "number"
  );
}

const centralDateTime = (value: string | null) =>
  value && Number.isFinite(parseTimestamp(value)) ? meetingTime(value, BUSINESS_TIME_ZONE, { date: true }) : null;

const FAILURE_KIND_LABELS: Readonly<Record<string, string>> = Object.freeze({
  waiting_over_2_hours: "Waiting more than 2 hours",
  waiting_over_24_hours: "Waiting more than 24 hours",
  intake_failed: "Mail intake did not finish",
  routing_failed: "Mail routing did not finish",
  intake_and_routing_failed: "Mail intake and routing did not finish",
  judgment_failed: "Mail judgment failed",
  job_list_unavailable: "Couldn't load waiting mail work",
  linkedin_failed: "LinkedIn check failed",
  sunbiz_sftp_refused: "Florida Sunbiz refused the connection",
  sunbiz_login_failed: "Florida Sunbiz sign-in failed",
  sunbiz_host_key_mismatch: "Florida Sunbiz server key changed",
  sunbiz_credentials_missing: "Florida Sunbiz sign-in isn't set up",
  chrome_timeout: "LinkedIn timed out",
  chrome_unavailable: "LinkedIn browser wasn't available",
  chrome_js_disabled: "LinkedIn browser needs JavaScript enabled",
  needs_sign_in: "Sign in to LinkedIn on the office Mac",
  page_changed: "LinkedIn page layout changed",
  disk_unavailable: "Office Mac disk wasn't available",
  incomplete: "Run did not finish",
  timeout: "Timed out",
  ECONNRESET: "Connection reset",
  ECONNREFUSED: "Connection refused",
  ETIMEDOUT: "Timed out",
  TimeoutError: "Timed out",
  "57P01": "Database connection interrupted",
  unknown: "Unexpected error",
});

function failureReason(kind: string): string {
  if (Object.hasOwn(FAILURE_KIND_LABELS, kind)) return FAILURE_KIND_LABELS[kind] ?? "Unexpected error";
  if (/^exit_\d+$/.test(kind)) return "Job stopped with an error";
  if (/^HTTP_\d+$/i.test(kind)) return "Service returned an error";
  if (/^[0-9A-Z]{5}$/.test(kind)) return "Database error";
  return "Unexpected error";
}

function systemJobDetail(job: SystemJob): string {
  if (job.status === "failing") {
    const reason = job.last_failure_kind ? ` · ${failureReason(job.last_failure_kind)}` : "";
    const runs = job.consecutive_failures === 1 ? "last run failed" : `${job.consecutive_failures} runs in a row`;
    return `Failing · ${runs}${reason}`;
  }
  if (job.status === "overdue") {
    const lastGood = centralDateTime(job.last_ok_at);
    return lastGood ? `Overdue · last good run ${lastGood}` : "Overdue · no good run yet";
  }
  return "Healthy";
}

/** Each job in plain words, red only when it is failing or overdue; null when the answer is unreadable. */
export function systemJobRows(payload: unknown) {
  const jobs = field(payload, "jobs");
  if (!Array.isArray(jobs) || !jobs.every(isSystemJob)) return null;
  const ordered = [...jobs].sort(
    (a, b) => Number(a.status === "healthy") - Number(b.status === "healthy") || a.label.localeCompare(b.label),
  );
  return ordered.map((job) => {
    const owner = job.owner_slug ? ` for ${job.owner_slug.charAt(0).toUpperCase()}${job.owner_slug.slice(1)}` : "";
    const lastRun = centralDateTime(job.last_run_at);
    return {
      key: `${job.job_name}:${job.owner_slug ?? ""}`,
      title: `${job.label}${owner}`,
      source: job.source === "mac_job" ? "Mac" : "Engine",
      status: job.status,
      orb: job.status === "healthy" ? "healthy" : "urgent",
      detail: systemJobDetail(job),
      lastRun:
        job.status === "overdue" && lastRun && lastRun === centralDateTime(job.last_ok_at)
          ? null
          : lastRun
            ? `Last run ${lastRun}`
            : "Last run time unavailable",
    };
  });
}

const PARTNER_NAMES = { joe: "Joe", dell: "Dell" } satisfies Record<DocScoreboardPartner["partner"], string>;

const SUGGESTION_LABELS: Record<(typeof DOC_SCOREBOARD_SUGGESTION_KINDS)[number], string> = {
  next_step: "Next step",
  next_step_done: "Completed next step",
  phase_move: "Deal phase change",
  new_lead: "New lead",
  lead_stage_move: "Lead stage change",
  file_to_deal: "File to a deal",
  possible_new_deal: "Possible new deal",
  email_lead: "Lead from email",
  log_call: "Log a call",
  workflow_step: "Playbook step",
};

const REJECTION_LABELS: Record<(typeof DOC_SCOREBOARD_REJECTION_REASONS)[number], string> = {
  draft_dropped: "Draft dropped",
  draft_too_short: "Draft too short",
  suggestion_dismissed: "Suggestion dismissed",
  already_handled: "Already handled",
  not_needed: "Not needed",
  wrong_record: "Wrong record",
  too_early: "Too early",
  other: "Other",
};

function scoreboardEntries(
  partners: readonly DocScoreboardPartner[],
  byKind: DocScoreboardPartner["suggestions"]["by_kind"] = [],
) {
  const sum = (pick: (partner: DocScoreboardPartner) => number) =>
    partners.reduce((total, partner) => total + pick(partner), 0);
  const drafts = [
    `${sum((p) => p.drafts.sent_unchanged)} sent unchanged`,
    `${sum((p) => p.drafts.sent_edited)} sent with edits`,
    `${sum((p) => p.drafts.dropped)} dropped`,
    `${sum((p) => p.drafts.waiting)} waiting now`,
  ];
  const suggestions = [
    `${sum((p) => p.suggestions.accepted)} of ${sum((p) => p.suggestions.decided)} accepted`,
    ...byKind.map(({ kind, accepted, decided }) => `${SUGGESTION_LABELS[kind]} ${accepted} of ${decided}`),
  ];
  return [
    { label: "Drafts", text: drafts.join(" · ") },
    { label: "Suggestions", text: suggestions.join(" · ") },
    {
      label: "Handled automatically",
      text: `${sum((p) => p.handled_automatically.undone)} of ${sum((p) => p.handled_automatically.total)} undone`,
    },
  ];
}

export function docScoreboardRows(payload: unknown) {
  const scoreboard = parseDocScoreboard(payload);
  if (!scoreboard) return null;
  const { partners } = scoreboard;
  return {
    partners: partners.map((row) => {
      const reasons = row.rejection_reasons.map(({ reason, count }) => `${REJECTION_LABELS[reason]} (${count})`);
      return {
        title: PARTNER_NAMES[row.partner],
        entries: [
          ...scoreboardEntries([row], row.suggestions.by_kind),
          { label: "Top rejection reasons", text: reasons.join(" · ") || "None recorded" },
        ],
      };
    }),
    combined: partners.length > 1 ? scoreboardEntries(partners) : [],
  };
}
