import assert from "node:assert/strict";
import test from "node:test";
import {
  type BentoInboxItem,
  filterMoves,
  formatCentralWeekday,
  formatFullCentralDate,
  isEmailItem,
  isReplyQueueItem,
  movesSummary,
  queueTagForItem,
  workTagForItem,
} from "../src/ui/home/bento.ts";

const baseItem = (overrides: Partial<BentoInboxItem> = {}): BentoInboxItem => ({
  item_id: "next_action:1",
  source_state: "needs_attention",
  title: "Call Dr. Lane",
  due_on: null,
  kind_label: "Task",
  ...overrides,
});

test("formatFullCentralDate formats YYYY-MM-DD as full weekday with short month and day", () => {
  assert.equal(formatFullCentralDate("2026-11-30"), "Monday, Nov 30");
  assert.equal(formatFullCentralDate("2026-11-25"), "Wednesday, Nov 25");
});

test("formatCentralWeekday names only the weekday, since the calendar page beside it shows the month and day", () => {
  assert.equal(formatCentralWeekday("2026-11-25"), "Wednesday");
  assert.equal(formatCentralWeekday("2026-11-30"), "Monday");
  assert.equal(formatCentralWeekday("not a day"), "not a day");
});

test("Home splits email items from every other item and tags each row by its kind", () => {
  const reply = baseItem({ item_id: "reply_draft:1", kind_label: "Reply draft", title: "Send reply to Maya" });
  const filing = { ...baseItem({ item_id: "suggestion:1", title: "Pick the deal" }), filingEmail: true as const };
  const doc = baseItem({ item_id: "suggestion:2", kind_label: "Suggestion", title: "Update the lease term" });
  assert.equal(isEmailItem(reply), true);
  assert.equal(isEmailItem(filing), true);
  assert.equal(isEmailItem(doc), false);
  assert.equal(isEmailItem({ ...doc, source_type: "email_proposal" }), true);
  assert.deepEqual(queueTagForItem(filing, "Dell"), { label: "File email", tone: "file" });
  // "file" inside a word is no filing.
  const notice = baseItem({
    item_id: "notification:1",
    kind_label: "Knowledge",
    title: "Recheck the town for Sample profile",
  });
  assert.equal(isEmailItem(notice), false);
  assert.deepEqual(queueTagForItem(notice, "Dell"), { label: "Review", tone: "doc" });
  // A title word is no filing; the decision's own kind is.
  assert.equal(isEmailItem(baseItem({ item_id: "suggestion:3", title: "File the sample lease" })), false);
  assert.equal(
    isEmailItem(baseItem({ item_id: "suggestion:3", title: "Sample lease", suggestions: [{ kind: "file_to_deal" }] })),
    true,
  );

  assert.deepEqual(workTagForItem(doc, "Dell", "inbox"), { label: "Review", tone: "doc" });
  assert.deepEqual(workTagForItem(baseItem({ days_late: 2 }), "Dell", "reminders"), {
    label: "Overdue",
    tone: "danger",
  });
  assert.deepEqual(workTagForItem(baseItem({ kind_label: "Call follow-up" }), "Dell", "reminders"), {
    label: "Call",
    tone: "call",
  });
  assert.deepEqual(workTagForItem(baseItem(), "Dell", "reminders"), { label: "Next step", tone: "step" });
  assert.deepEqual(workTagForItem(baseItem(), "Dell", "waiting"), { label: "Waiting", tone: "waiting" });
});

test("queueTagForItem classifies replies, partner asks, failed deliveries, filing, and Doc items", () => {
  assert.deepEqual(queueTagForItem(baseItem({ kind_label: "Reply draft", title: "Send reply to Maya" }), "Dell"), {
    label: "Draft ready",
    tone: "reply",
  });
  assert.deepEqual(
    queueTagForItem(
      baseItem({
        kind_label: "Update",
        partnerAsk: {
          id: "p1",
          author_id: "a1",
          recipient_id: "r1",
          target: { kind: "deal", id: "d1" },
          source: { kind: "note", activity_id: "act1" },
          first_read_at: null,
          resolution: null,
          destination: { target: { kind: "deal", id: "d1" }, open_url: "/deals?deal=d1" },
        },
      }),
      "Dell",
    ),
    { label: "From Dell", tone: "partner" },
  );
  assert.deepEqual(queueTagForItem(baseItem({ source_state: "failed", kind_label: "Reply draft" }), "Dell"), {
    label: "Reply",
    tone: "danger",
  });
  // An older draft beside a decision reports its delivery; it never turns the decision into a reply.
  assert.deepEqual(
    queueTagForItem(
      baseItem({
        kind_label: "Update",
        fallback_reply_draft: { id: "d1", version: "1", status: "approved" },
      }),
      "Dell",
    ),
    { label: "Review", tone: "doc" },
  );
  assert.equal(
    isReplyQueueItem(
      baseItem({ kind_label: "Update", fallback_reply_draft: { id: "d1", version: "1", status: "failed" } }),
    ),
    false,
  );
  assert.deepEqual(
    queueTagForItem(
      baseItem({
        kind_label: "Suggestion",
        title: "Where to file Pat Example's email",
        suggestions: [{ kind: "possible_new_deal" }],
        fallback_reply_draft: { id: "d1", version: "1", status: "failed" },
      }),
      "Dell",
    ),
    { label: "File email", tone: "danger" },
  );
  assert.deepEqual(
    queueTagForItem(
      baseItem({
        source_state: "failed",
        kind_label: "Update",
        partnerAsk: { id: "p2" },
      }),
      "Dell",
    ),
    { label: "From Dell", tone: "partner" },
  );
  assert.deepEqual(
    queueTagForItem(
      baseItem({ kind_label: "Suggestion", title: "Maya's email", filing_choices: [{ kind: "deal" }] }),
      "Dell",
    ),
    { label: "File email", tone: "file" },
  );
  assert.deepEqual(
    queueTagForItem(baseItem({ kind_label: "Suggestion", title: "Confirm deal for Maya's email" }), "Dell"),
    { label: "Review", tone: "doc" },
  );
});

test("movesSummary and filterMoves separate late, today, no date, and >14d folded items", () => {
  const items = [
    baseItem({ item_id: "a", days_late: 3, due_on: "2026-11-27" }),
    baseItem({ item_id: "b", days_late: 14, due_on: "2026-11-16" }),
    baseItem({ item_id: "c", days_late: 15, due_on: "2026-11-15" }),
    baseItem({ item_id: "d", due_on: "2026-11-30" }),
    baseItem({ item_id: "e", due_on: null }),
  ];
  const summary = movesSummary(items);
  assert.deepEqual(summary, { total: 5, late: 2, today: 1, undated: 1, folded: 1 });
  assert.deepEqual(
    filterMoves(items, "all", false).map((item) => item.item_id),
    ["a", "b", "d", "e"],
  );
  assert.deepEqual(
    filterMoves(items, "all", true).map((item) => item.item_id),
    ["a", "b", "c", "d", "e"],
  );
  assert.deepEqual(
    filterMoves(items, "late", false).map((item) => item.item_id),
    ["a", "b"],
  );
  assert.deepEqual(
    filterMoves(items, "today", false).map((item) => item.item_id),
    ["d"],
  );
  assert.deepEqual(
    filterMoves(items, "no_date", false).map((item) => item.item_id),
    ["e"],
  );
});
