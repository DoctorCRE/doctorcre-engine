import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import type { HomeWarmReply } from "../../../../shared/home.ts";
import { homeReminder, homeReminderDashboard } from "../../../test/fixtures/home-reminder.ts";

const uiSource = new URL("../", import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === `${uiSource}home/private-session.js`)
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

test("deal work and other non-outreach tasks keep their action without a check-in draft", () => {
  const title = "Send parking study to landlord";
  const item = parseEngineDashboardCard({ ...homeReminder, party_id: reply.party_id, title }, {});
  const contact = {
    name: "Example Landlord",
    kind: "company",
    email: "landlord@example.test",
    company: null,
    vertical: null,
    location: null,
  } as const;
  for (const [taskCategory, deal_id, open_url] of [
    ["Deals", item.deal_id, item.open_url],
    ["Deals", null, null],
    ["Vendor Hunt", item.deal_id, null],
    ["Vendor Hunt", null, item.open_url],
    ["Marketing", null, null],
    ["Knowledge", null, null],
  ] as const) {
    const reminders = [{ ...item, deal_id, open_url, taskCategory, contact }];
    const [move] = queueMoves({ reminders, inbox: [], waiting: [] }, [], [], [], "2026-11-05", "Example partner");
    assert.partialDeepStrictEqual(move, {
      category: taskCategory,
      title,
      record: homeReminder.context_label,
      contact: null,
    });
  }
});

test("Today projects warm replies from Home v6 without interrupting the other dashboard cards", async (t) => {
  let payload: object = {
    ...homeReminderDashboard,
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
  const moves = await readMoves();
  const replies = moves.filter((move) => move.kind === "warm_reply");
  assert.equal(replies.length, 2);
  const [first, second] = replies;
  assert.ok(first && second);
  assert.equal(first.title, "Example Doctor · Example Practice · Tampa, FL");
  assert.equal(first.group, "Today");
  assert.equal(first.category, "Leads");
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
