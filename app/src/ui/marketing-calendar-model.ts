import { centralInstant, centralToday } from "./central-time.ts";
import type { QueuePost } from "./marketing.tsx";

export type QueueView = { mode: "calendar"; canonical: null } | { mode: "list"; canonical: "list" };
export type DiffRun = { kind: "same" | "added" | "removed"; text: string };
export type QueueFocus = "all" | "review" | "approved" | "published";
type QueueState = { status: string } & Partial<Pick<QueuePost, "paused_at" | "approved_latest" | "visual_revisions">>;

export const openRevisions = (post: QueueState) =>
  post.visual_revisions?.filter(({ status }) => status === "open") ?? [];

/** A paused post or one with an open image revision cannot go live until a partner acts on it. */
export const isHeld = (post: QueueState) => Boolean(openRevisions(post).length || post.paused_at);

/** Each live post falls in exactly one status: it needs approval, it is approved to go live, or it went live. */
export function postFocus(post: QueueState): Exclude<QueueFocus, "all"> | undefined {
  if (post.status === "published") return "published";
  if (post.status !== "drafted" && post.status !== "scheduled") return;
  return post.status === "scheduled" && post.approved_latest && !isHeld(post) ? "approved" : "review";
}

type Timed = Pick<QueuePost, "id" | "scheduled_at">;

export const byScheduledTime = (a: Timed, b: Timed) =>
  Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at) || a.id.localeCompare(b.id);

/** The earliest post its reader may approve now; a held post waits on its revision or resume first. */
export function firstWaiting<T extends QueueState & Timed & Pick<QueuePost, "can_review">>(posts: T[]): T | undefined {
  return posts
    .filter((post) => post.can_review && postFocus(post) === "review" && !isHeld(post))
    .sort(byScheduledTime)[0];
}

const monthDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "Dec 7 – 13", or "Nov 30 – Dec 6" when the week crosses a month. */
export function weekRange(week: string) {
  const start = new Date(`${week}T12:00:00Z`);
  const end = new Date(`${addDays(week, 6)}T12:00:00Z`);
  const [first, last] = [monthDay.format(start), monthDay.format(end)];
  return start.getUTCMonth() === end.getUTCMonth() ? `${first} – ${end.getUTCDate()}` : `${first} – ${last}`;
}

export function queueShortcut(event: KeyboardEvent): string | undefined {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !matchMedia("(min-width: 1024px) and (pointer: fine)").matches ||
    (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable], dialog"))
  )
    return;
  return event.key.toLowerCase();
}

export function resolveQueueView({ selection }: { selection: string | null }): QueueView {
  return selection === "list" ? { mode: "list", canonical: "list" } : { mode: "calendar", canonical: null };
}

const centralDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function addDays(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const centralDateTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Chicago",
  dateStyle: "short",
  timeStyle: "short",
});
export const scheduleInput = (instant: string) => centralDateTime.format(new Date(instant)).replace(" ", "T");

export function schedulePresets({ now, post, posts }: { now: Date; post: QueuePost; posts: QueuePost[] }) {
  const today = centralToday(now);
  const morning = (days: number) => `${addDays(today, days)}T08:30`;
  const occupied = new Set(
    posts
      .filter(
        (row) =>
          row.id !== post.id &&
          row.social_account_id === post.social_account_id &&
          row.status !== "cancelled" &&
          row.status !== "failed",
      )
      .map((row) => scheduleInput(row.scheduled_at)),
  );
  const scheduled = post.status === "scheduled";
  const minAt = now.getTime() + (scheduled ? 0 : 60 * 60_000);
  const nextOpenSlot = Array.from({ length: occupied.size + 2 }, (_, days) => morning(days)).find(
    (slot) => !occupied.has(slot) && Date.parse(centralInstant(slot)) > minAt,
  );
  return [
    scheduled
      ? { label: "Next run (+15 min)", at: new Date(now.getTime() + 15 * 60_000).toISOString() }
      : { label: "In 90 min", at: new Date(now.getTime() + 90 * 60_000).toISOString() },
    { label: "Tomorrow 8:30 AM", at: centralInstant(morning(1)) },
    ...(nextOpenSlot ? [{ label: "Next open slot", at: centralInstant(nextOpenSlot) }] : []),
  ];
}

export function calendarDays({
  week,
  posts,
}: {
  week: string;
  posts: { id: string; scheduled_at: string }[];
}): { day: string; post_ids: string[] }[] {
  const days = Array.from({ length: 7 }, (_, index): { day: string; post_ids: string[] } => ({
    day: addDays(week, index),
    post_ids: [],
  }));
  const byDay = new Map(days.map((entry) => [entry.day, entry.post_ids]));
  const ordered = posts
    .map((post) => ({ id: post.id, at: Date.parse(post.scheduled_at), scheduled_at: post.scheduled_at }))
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const post of ordered) byDay.get(centralDate.format(post.at))?.push(post.id);
  return days;
}

const tokens = (text: string) => text.match(/\s+|\S+/g) ?? [];

/** Word-level diff on the longest common token sequence; each changed stretch lists what was removed before what was added. */
export function captionDiff({ before, after }: { before: string; after: string }): DiffRun[] {
  const a = tokens(before);
  const b = tokens(after);
  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  // eslint-disable-next-line no-restricted-syntax -- Runs once per caption token pair with no reads; bounded by both caption lengths.
  for (let i = a.length - 1; i >= 0; i--)
    // eslint-disable-next-line no-restricted-syntax -- Runs once per token of the edited caption with no reads.
    for (let j = b.length - 1; j >= 0; j--)
      common[i * width + j] =
        a[i] === b[j]
          ? (common[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(common[(i + 1) * width + j] ?? 0, common[i * width + j + 1] ?? 0);

  const runs: DiffRun[] = [];
  const push = (kind: DiffRun["kind"], text: string) => {
    const last = runs.at(-1);
    if (last?.kind === kind) last.text += text;
    else runs.push({ kind, text });
  };
  let removed = "";
  let added = "";
  const flush = () => {
    if (removed) push("removed", removed);
    if (added) push("added", added);
    removed = "";
    added = "";
  };
  let i = 0;
  let j = 0;
  // eslint-disable-next-line no-restricted-syntax -- Each step consumes a caption token, so it stops after both caption lengths.
  while (i < a.length || j < b.length) {
    const left = a[i];
    const right = b[j];
    if (left !== undefined && left === right) {
      flush();
      push("same", left);
      i++;
      j++;
    } else if (
      left !== undefined &&
      (right === undefined || (common[(i + 1) * width + j] ?? 0) >= (common[i * width + j + 1] ?? 0))
    ) {
      removed += left;
      i++;
    } else {
      added += right ?? "";
      j++;
    }
  }
  flush();
  return runs;
}
