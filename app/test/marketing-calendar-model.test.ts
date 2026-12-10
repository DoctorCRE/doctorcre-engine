import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { QueuePost } from "../src/ui/marketing.tsx";
import {
  calendarDays,
  captionDiff,
  firstWaiting,
  postFocus,
  resolveQueueView,
  weekRange,
} from "../src/ui/marketing-calendar-model.ts";

const state = JSON.parse(
  readFileSync(new URL("../../docs/marketing-ui-v2/replay-starting-state.json", import.meta.url), "utf8"),
);
const id = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
const rebuild = (runs: ReturnType<typeof captionDiff>, skip: "added" | "removed") =>
  runs
    .filter(({ kind }) => kind !== skip)
    .map(({ text }) => text)
    .join("");

test("Queue opens as Calendar unless List is asked for", () => {
  for (const selection of [null, "", "calendar", "grid", "List"])
    assert.deepEqual(resolveQueueView({ selection }), { mode: "calendar", canonical: null }, String(selection));
  assert.deepEqual(resolveQueueView({ selection: "list" }), { mode: "list", canonical: "list" });
});

test("the calendar lays the week on seven Central days and drops the next Monday", () => {
  assert.deepEqual(calendarDays({ week: state.week, posts: state.calendar_posts }), [
    { day: "2026-11-30", post_ids: [] },
    { day: "2026-12-01", post_ids: [id(204)] },
    { day: "2026-12-02", post_ids: [id(206)] },
    { day: "2026-12-03", post_ids: [id(201), id(203)] },
    { day: "2026-12-04", post_ids: [id(202)] },
    { day: "2026-12-05", post_ids: [id(205)] },
    { day: "2026-12-06", post_ids: [id(207)] },
  ]);
});

test("posts at one instant order by id and summer weeks follow daylight time", () => {
  const at = "2026-07-07T04:30:00Z";
  const days = calendarDays({
    week: "2026-07-06",
    posts: [
      { id: "b", scheduled_at: at },
      { id: "a", scheduled_at: at },
      { id: "early", scheduled_at: "2026-07-06T04:59:00Z" },
      { id: "monday", scheduled_at: "2026-07-06T05:00:00Z" },
    ],
  });
  assert.deepEqual(
    days.slice(0, 2).map(({ post_ids }) => post_ids),
    [["monday", "a", "b"], []],
  );
  assert.equal(days.length, 7);
  assert.equal(days[6]?.day, "2026-07-12");
});

test("the caption diff matches the drawn replacement", () => {
  assert.deepEqual(captionDiff(state.edit), [
    { kind: "removed", text: "Three" },
    { kind: "added", text: "Four" },
    { kind: "same", text: " new leases closed this " },
    { kind: "removed", text: "month." },
    { kind: "added", text: "quarter." },
  ]);
});

const pairs: [string, string][] = [
  ["", ""],
  ["", "A new caption."],
  ["An old caption.", ""],
  ["Same text.", "Same text."],
  ["one two three", "zero one three four"],
  ["a b c d", "d c b a"],
  ["Line one\n\nLine two", "Line one\nLine two and more"],
  ["  padded  ", "padded"],
];
for (const [before, after] of pairs) {
  test(`the caption diff rebuilds both texts and merges runs for ${JSON.stringify([before, after])}`, () => {
    const runs = captionDiff({ before, after });
    assert.equal(rebuild(runs, "added"), before);
    assert.equal(rebuild(runs, "removed"), after);
    for (const [index, run] of runs.entries()) {
      assert.ok(run.text.length > 0);
      assert.notEqual(run.kind, runs[index + 1]?.kind, "adjacent runs differ");
      if (run.kind === "added") assert.notEqual(runs[index + 1]?.kind, "removed", "removed comes before added");
    }
  });
}

test("an unchanged caption is one same run", () => {
  assert.deepEqual(captionDiff({ before: "Same text.", after: "Same text." }), [{ kind: "same", text: "Same text." }]);
});

test("the week stepper names the week's first and last day, with both months when it crosses one", () => {
  assert.equal(weekRange("2026-12-07"), "Dec 7 – 13");
  assert.equal(weekRange("2026-11-30"), "Nov 30 – Dec 6");
  assert.equal(weekRange("2026-12-28"), "Dec 28 – Jan 3");
});

test("each live post has exactly one of three statuses, and a scheduled post without approval still needs it", () => {
  const paused = "2026-12-08T08:00:00Z";
  const cases: [Parameters<typeof postFocus>[0], ReturnType<typeof postFocus>][] = [
    [{ status: "drafted" }, "review"],
    [{ status: "scheduled", approved_latest: false }, "review"],
    [{ status: "scheduled", approved_latest: true, paused_at: paused }, "review"],
    [{ status: "scheduled", approved_latest: true }, "approved"],
    [{ status: "published", approved_latest: true }, "published"],
    [{ status: "cancelled", paused_at: paused }, undefined],
    [{ status: "failed" }, undefined],
  ];
  for (const [post, focus] of cases) assert.equal(postFocus(post), focus, JSON.stringify(post));
});

test("arrival selects the earliest drafted post the reader may approve, never a held or read-only one", () => {
  const at = (hour: number) => `2026-12-08T${String(hour).padStart(2, "0")}:00:00Z`;
  type Extra = Partial<Pick<QueuePost, "status" | "can_review" | "paused_at" | "approved_latest" | "visual_revisions">>;
  const revision = {
    id: id(60),
    position: 1,
    document_id: id(61),
    status: "open" as const,
    note: null,
    annotations: [],
    replaced_document_id: null,
    requested_at: at(7),
    resolved_at: null,
  };
  const post = (sequence: number, hour: number, extra: Extra = {}) => ({
    id: id(sequence),
    scheduled_at: at(hour),
    status: "drafted",
    can_review: true,
    ...extra,
  });
  const posts = [
    post(1, 9, { can_review: false }),
    post(2, 10, { paused_at: at(8) }),
    post(3, 11, { status: "scheduled", approved_latest: true }),
    post(5, 14),
    post(4, 14),
    post(6, 12, { visual_revisions: [revision] }),
  ];
  assert.equal(firstWaiting(posts)?.id, id(4));
  assert.equal(firstWaiting(posts.slice(0, 3)), undefined);
});
