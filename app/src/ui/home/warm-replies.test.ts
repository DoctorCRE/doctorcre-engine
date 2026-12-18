import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HomeWarmReply } from "../../../../shared/home.ts";
import { homeReminder, homeReminderDashboard } from "../../../test/fixtures/home-reminder.ts";

const uiSource = new URL("../", import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === `${uiSource}home/ui-private-session.generated.js`)
      return next("data:text/javascript,export const sessionFetch = (...args) => fetch(...args)", context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.startsWith(uiSource) || !url.endsWith(".tsx")) return next(url, context);
    return {
      format: "module",
      source: transformSync(readFileSync(new URL(url), "utf8"), { loader: "tsx", jsx: "automatic" }).code,
      shortCircuit: true,
    };
  },
});
const { readDashboard } = await import("./dashboard-read.ts");
const { parseEngineDashboardCard } = await import("./inbox.tsx");
const { moveMatches, queueMoves } = await import("./move-queue.ts");
const { OutreachDraft } = await import("./outreach-draft.tsx");
test.after(() => hook.deregister());

const reply: HomeWarmReply = {
  enrollment_id: "00000000-0000-4000-8000-000000000001",
  party_id: "00000000-0000-4000-8000-000000000002",
  name: "Example Doctor",
  practice_name: "Example Practice",
  replied_at: "2026-12-10T02:30:00Z",
  sequence_name: "Example associates",
  touch: 2,
  open_url: "/leads/00000000-0000-4000-8000-000000000002",
};

const contact = {
  name: "Example Landlord",
  kind: "company",
  email: "landlord@example.test",
  company: null,
  vertical: null,
  location: null,
} as const;

test("untyped tasks stay visible without a category or recipient inferred from a link", () => {
  for (const open_url of [null, homeReminder.open_url, "/leads/1", "/clients", "/relationships", "/marketing"]) {
    const title = "Update password";
    const item = parseEngineDashboardCard({ ...homeReminder, title, deal_id: null, open_url }, {});
    const reminders = [{ ...item, contact }];
    const moves = queueMoves({ reminders, inbox: [], waiting: [] }, [], [], [], "2026-11-05", "Example partner");
    assert.equal(moves.length, 1);
    assert.partialDeepStrictEqual(moves[0], { category: "Follow-up", title, contact: null, filter: "tasks" });
  }
});

test("typed vendor outreach keeps the same neutral draft when wording changes", () => {
  const item = parseEngineDashboardCard({ ...homeReminder, deal_id: null, open_url: null }, {});
  for (const [taskCategory, category] of [
    ["Vendor Nurture", "Vendor Nurture"],
    ["Vendor Hunt", "Vendor Outreach"],
  ] as const) {
    function draft(title: string, taskWhy: string) {
      const reminders = [{ ...item, taskCategory, contact, title, taskWhy }];
      const [move] = queueMoves({ reminders, inbox: [], waiting: [] }, [], [], [], "2026-11-05", "Example partner");
      assert.ok(move);
      assert.equal(move.category, category);
      assert.deepEqual(move.contact, contact);
      return renderToStaticMarkup(createElement(OutreachDraft, { move, actor: "joe" }));
    }
    const original = draft("Check in", "Follow up");
    assert.match(original, /Draft email/);
    assert.equal(draft("Do not schedule lunch", "No lease renewal"), original);
    assert.equal(draft("Check in", "Do not make a lender introduction"), original);
  }
});

test("deal work and other non-outreach tasks keep their action without a check-in draft", () => {
  const title = "Send parking study to landlord";
  const item = parseEngineDashboardCard({ ...homeReminder, party_id: reply.party_id, title }, {});
  for (const [taskCategory, deal_id, open_url, category] of [
    ["Deals", item.deal_id, item.open_url, "Deal"],
    ["Deals", null, null, "Deal"],
    ["Vendor Hunt", item.deal_id, null, "Deal"],
    ["Leads", null, item.open_url, "Lead"],
    ["Clients", null, null, "Client"],
    ["Marketing", null, null, "Marketing"],
    ["Knowledge", null, null, "Knowledge"],
  ] as const) {
    const reminders = [{ ...item, deal_id, open_url, taskCategory, contact }];
    const [move] = queueMoves({ reminders, inbox: [], waiting: [] }, [], [], [], "2026-11-05", "Example partner");
    assert.partialDeepStrictEqual(move, {
      category,
      title,
      record: homeReminder.context_label,
      contact: null,
    });
  }
});

test("Today projects warm replies from Home v6 without interrupting the other dashboard cards", async (t) => {
  let payload: object = {
    ...homeReminderDashboard,
    inquiry_count: 2,
    warm_replies: [
      { ...reply, open_url: "//example.test" },
      { ...reply, open_url: "/leads/someone-else" },
      { ...reply, replied_at: "yesterday" },
      { ...reply, touch: 1.5 },
      {
        ...reply,
        contact: {
          name: reply.name,
          kind: "person",
          email: "hello@example.test",
          company: null,
          vertical: null,
          location: "Tampa, FL",
        },
      },
      { ...reply, enrollment_id: "00000000-0000-4000-8000-000000000003", touch: null, practice_name: null },
    ],
  };
  t.mock.method(globalThis, "fetch", async (path: string) => {
    if (path === "/api/engine/home/held-steps") return Response.json({ automatic_resolutions: [] });
    assert.equal(path, "/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6");
    return Response.json(payload);
  });
  async function readMoves() {
    const dashboard = await readDashboard(new AbortController().signal);
    assert.equal(dashboard.items.length, 1);
    return queueMoves(
      { reminders: dashboard.items, inbox: [], waiting: [] },
      [],
      [],
      dashboard.quiet_follow_ups,
      "2026-12-11",
      "Example partner",
      dashboard.meeting_preps,
      dashboard.warm_replies,
    );
  }
  assert.equal((await readDashboard(new AbortController().signal)).inquiry_count, 2);
  const moves = await readMoves();
  const replies = moves.filter((move) => move.kind === "warm_reply");
  assert.equal(replies.length, 2);
  const [first, second] = replies;
  assert.ok(first && second);
  assert.equal(first.title, "Example Doctor · Example Practice · Tampa, FL");
  assert.equal(first.group, "Today");
  assert.equal(first.category, "Lead");
  assert.ok(moveMatches(first, "tasks"));
  assert.ok(!moveMatches(first, "email"));
  assert.equal(first.openHref, "/leads/00000000-0000-4000-8000-000000000002");
  assert.equal(first.contact?.email, "hello@example.test");
  assert.equal(first.facts[0]?.label, "Why reach out");
  assert.deepEqual(first.facts.slice(1), [
    { label: "Sequence", value: "Example associates" },
    { label: "Touch", value: "2" },
    { label: "Replied", value: "Dec 9, 2026, 8:30 PM CT" },
  ]);
  assert.equal(second.record, null);
  assert.deepEqual(second.facts[2], { label: "Touch", value: "Unknown" });

  async function expectOnlyReminder(fields: object) {
    payload = { ...homeReminderDashboard, ...fields };
    assert.deepEqual(
      (await readMoves()).map((move) => move.kind),
      ["item"],
    );
  }
  await expectOnlyReminder({});
  await expectOnlyReminder({ warm_replies: [] });
  await expectOnlyReminder({ warm_replies: { ...reply } });
});

test("a warm reply replaces only the same lead's older quiet reminder and replayed copy", () => {
  const quiet = {
    subject_type: "lead" as const,
    subject_id: "sample-lead",
    party_id: reply.party_id,
    name: reply.name,
    owner: "example",
    last_contact_on: "2026-11-30",
    last_contact_kind: "email" as const,
    last_contact_summary: "Example update",
    due_on: "2026-12-09",
    days_overdue: 2,
    open_url: reply.open_url,
  };
  const vendor = { ...quiet, subject_type: "vendor" as const };
  const newer = { ...quiet, subject_id: "later", last_contact_on: "2026-12-10" };
  const moves = queueMoves(
    { reminders: [], inbox: [], waiting: [] },
    [],
    [],
    [quiet, vendor, newer],
    "2026-12-11",
    "Partner",
    [],
    [reply, reply],
  );
  assert.deepEqual(
    moves.map(({ id, group }) => [id, group]),
    [
      [`warm-reply:${reply.enrollment_id}`, "Today"],
      ["quiet:vendor:sample-lead", "Today"],
      ["quiet:lead:later", "Today"],
    ],
  );
});

test("a review about a known contact keeps that contact's domain through the dashboard read", async (t) => {
  const review = {
    ...homeReminder,
    item_id: "suggestion:33333333-3333-4333-8333-333333333333",
    card_id: "email:vendor-review",
    source_type: "email_proposal",
    source_id: "33333333-3333-4333-8333-333333333333",
    kind_label: "Suggestion",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: null,
    due_on: null,
    primary_action: "Review follow-up",
    merged_source_ids: ["33333333-3333-4333-8333-333333333333"],
    suggestions: [{ id: "33333333-3333-4333-8333-333333333333", kind: "next_step" }],
    task_category: "Vendor Nurture",
    tile: "inbox",
  };
  t.mock.method(globalThis, "fetch", async (path: string) => {
    if (path === "/api/engine/home/held-steps") return Response.json({ automatic_resolutions: [] });
    return Response.json({ ...homeReminderDashboard, inbox: { count: 1, items: [review] } });
  });
  const dashboard = await readDashboard(new AbortController().signal);
  const inbox = dashboard.items.filter((item) => item.dashboard_tile === "inbox");
  const [move] = queueMoves({ reminders: [], inbox, waiting: [] }, [], [], [], "2026-11-05", "Example partner");
  assert.ok(move?.kind === "item");
  assert.equal(move.category, "Vendor Nurture · Review");
  assert.equal(move.item.title, review.title, "the review keeps its own wording");
  assert.equal(move.contact, null);
});

test("a reply draft keeps its email's deal or contact domain through the dashboard read", async (t) => {
  const draft = (n: number, fields: object) => {
    const draftId = `44444444-4444-4444-8444-${String(n).padStart(12, "0")}`;
    return {
      ...homeReminder,
      item_id: `reply_draft:${draftId}`,
      card_id: `email:draft-${n}`,
      source_type: "email_proposal",
      source_id: draftId,
      kind_label: "Reply draft",
      action_id: null,
      action_version: null,
      deal_id: null,
      open_url: null,
      due_on: null,
      reply_draft_id: draftId,
      reply_draft_status: "pending",
      primary_action: "Review reply",
      merged_source_ids: [draftId],
      tile: "inbox",
      ...fields,
    };
  };
  const items = [
    draft(1, { display_deal: { id: "22222222-2222-4222-8222-222222222222", name: "Example Client Lease" } }),
    draft(2, { task_category: "Vendor Nurture" }),
  ];
  t.mock.method(globalThis, "fetch", async (path: string) => {
    if (path === "/api/engine/home/held-steps") return Response.json({ automatic_resolutions: [] });
    return Response.json({ ...homeReminderDashboard, inbox: { count: items.length, items } });
  });
  const dashboard = await readDashboard(new AbortController().signal);
  const inbox = dashboard.items.filter((item) => item.dashboard_tile === "inbox");
  const moves = queueMoves({ reminders: [], inbox, waiting: [] }, [], [], [], "2026-11-05", "Example partner");
  assert.deepEqual(
    moves.map((move) => move.category),
    ["Deal · Draft ready", "Vendor Nurture · Draft ready"],
  );
  for (const move of moves) {
    assert.ok(move.kind === "item");
    assert.equal(move.item.deal_id, null, "the reply still saves against its own draft");
  }
});
