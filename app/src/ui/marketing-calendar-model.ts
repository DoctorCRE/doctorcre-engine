export type QueueView = { mode: "calendar"; canonical: null } | { mode: "list"; canonical: "list" };
export type DiffRun = { kind: "same" | "added" | "removed"; text: string };

export function resolveQueueView({ selection }: { selection: string | null }): QueueView {
  return selection === "list" ? { mode: "list", canonical: "list" } : { mode: "calendar", canonical: null };
}

const centralDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function addDays(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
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
