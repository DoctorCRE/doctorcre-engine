export type MovesFilter = "all" | "late" | "today" | "no_date";
type QueueTagTone = "reply" | "partner" | "file" | "doc" | "danger" | "step" | "call" | "waiting";
export type QueueTag = Readonly<{ label: string; tone: QueueTagTone }>;

export interface BentoInboxItem {
  readonly item_id: string;
  readonly title: string;
  readonly source_state: string;
  readonly source_version?: unknown;
  readonly kind_label: string;
  readonly source_type?: string;
  readonly due_on: string | null;
  readonly days_late?: number | null | undefined;
  readonly partnerAsk?: unknown;
  readonly reply_draft_id?: unknown;
  readonly fallback_reply_draft?: unknown;
  readonly send_outcome?: unknown;
  readonly filingEmail?: true;
  readonly suggestions?: unknown;
  readonly filing_choices?: unknown;
}

const fullCentralDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "long",
  month: "short",
  day: "numeric",
});

const centralWeekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" });
export function formatFullCentralDate(today: string, format = fullCentralDate): string {
  const parsed = Date.parse(today);
  return Number.isFinite(parsed) ? format.format(new Date(parsed)) : today;
}
export const formatCentralWeekday = (today: string) => formatFullCentralDate(today, centralWeekday);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fallbackReplyDraft(item: BentoInboxItem): Record<string, unknown> | null {
  const fallback = item.fallback_reply_draft;
  if (
    isRecord(fallback) &&
    typeof fallback.id === "string" &&
    typeof fallback.version === "string" &&
    ["approved", "failed", "sent"].includes(String(fallback.status))
  ) {
    return fallback;
  }
  return null;
}

function hasFailedOutcome(item: BentoInboxItem): boolean {
  if (isRecord(item.send_outcome) && item.send_outcome.outcome === "failed") return true;
  const fallback = fallbackReplyDraft(item);
  if (!fallback) return false;
  if (fallback.status === "failed") return true;
  return isRecord(fallback.send_outcome) && fallback.send_outcome.outcome === "failed";
}

/** A card is a reply only when it carries its own draft; an older draft beside a suggestion reports delivery, not the action. */
export function isReplyQueueItem(item: BentoInboxItem): boolean {
  if (item.partnerAsk) return false;
  if (item.kind_label === "Reply draft") return true;
  return typeof item.reply_draft_id === "string" && item.reply_draft_id.trim() !== "" && item.source_version !== "";
}

/** The kind of the decision a review card leads with. */
export function leadSuggestionKind(item: object): string | null {
  const suggestions = "suggestions" in item ? item.suggestions : null;
  const [first]: unknown[] = Array.isArray(suggestions) ? suggestions : [];
  return isRecord(first) && typeof first.kind === "string" ? first.kind : null;
}

export function queueTagForItem(item: BentoInboxItem, partner: string): QueueTag {
  if (item.partnerAsk) {
    return { label: `From ${partner}`, tone: "partner" };
  }
  const failed = item.source_state === "failed" || hasFailedOutcome(item);
  if (isReplyQueueItem(item)) {
    return failed ? { label: "Reply", tone: "danger" } : { label: "Draft ready", tone: "reply" };
  }
  if (isFilingItem(item)) {
    return { label: "File email", tone: failed ? "danger" : "file" };
  }
  return { label: "Review", tone: failed ? "danger" : "doc" };
}

const filingKinds: readonly (string | null)[] = ["file_to_deal", "possible_new_deal"];
const isFilingItem = (item: BentoInboxItem) =>
  Boolean(item.filingEmail) ||
  (Array.isArray(item.filing_choices) && item.filing_choices.length > 0) ||
  filingKinds.includes(leadSuggestionKind(item));

/** Home's first column holds replies, emails to file and Doc's proposals from an email; every other item belongs to the second. */
export function isEmailItem(item: BentoInboxItem): boolean {
  return !item.partnerAsk && (item.source_type === "email_proposal" || isReplyQueueItem(item) || isFilingItem(item));
}

/** The category tag on a non-email Home row, by the list it came from. */
export function workTagForItem(
  item: BentoInboxItem,
  partner: string,
  tile: "inbox" | "reminders" | "waiting",
): QueueTag {
  if (tile === "inbox") return queueTagForItem(item, partner);
  if (tile === "waiting") return { label: "Waiting", tone: "waiting" };
  if ((item.days_late ?? 0) > 0) return { label: "Overdue", tone: "danger" };
  if (/\bcall\b/i.test(item.kind_label)) return { label: "Call", tone: "call" };
  return { label: "Next step", tone: "step" };
}

export type ReminderBucket = "late" | "today" | "no_date" | "folded";

function reminderBucket(item: BentoInboxItem): ReminderBucket {
  const late = item.days_late ?? 0;
  if (late >= 15) return "folded";
  if (late > 0) return "late";
  return item.due_on ? "today" : "no_date";
}

export function movesSummary(items: readonly BentoInboxItem[]) {
  let late = 0;
  let today = 0;
  let undated = 0;
  let folded = 0;
  for (const item of items) {
    const bucket = reminderBucket(item);
    if (bucket === "folded") folded++;
    else if (bucket === "late") late++;
    else if (bucket === "today") today++;
    else undated++;
  }
  return { total: items.length, late, today, undated, folded };
}

export function filterMoves<T extends BentoInboxItem>(
  items: readonly T[],
  filter: MovesFilter,
  showFolded: boolean,
): T[] {
  return items.filter((item) => {
    const bucket = reminderBucket(item);
    if (bucket === "folded") return showFolded && (filter === "all" || filter === "late");
    if (filter === "all") return true;
    return bucket === filter;
  });
}
