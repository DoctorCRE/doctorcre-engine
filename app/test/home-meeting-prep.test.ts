import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { transformSync } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { askDocSuggestion } from "../src/ui/home/ask-doc.ts";
import { coveredByMeeting, coveredReminder, meetingPrep } from "./fixtures/home-meeting-prep.ts";
import { homeReminderDashboard } from "./fixtures/home-reminder.ts";

const uiSource = new URL("../src/ui/", import.meta.url).href;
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
const { readDashboard } = await import("../src/ui/home/dashboard-read.ts");
const { parseEngineDashboardCard } = await import("../src/ui/home/inbox.tsx");
const { queueMoves } = await import("../src/ui/home/move-queue.ts");
const { MeetingPrepDetails } = await import("../src/ui/home/meeting-prep.tsx");
test.after(() => hook.deregister());

test("meeting prep shows the recorded outcome, confirmed deadline and calendar limitations without booking", () => {
  const prep = {
    ...meetingPrep,
    meeting_outcomes: [{ activity_id: "meeting-1", at: "2026-11-26T01:00:00Z", text: "Chose the corner suite." }],
    deadlines: [{ id: "date-1", label: "LOI expiry", due_on: "2026-11-28" }],
    checks: ["Check availability in Outlook."],
  };
  const html = renderToStaticMarkup(createElement(MeetingPrepDetails, { prep }));
  assert.match(html, /Chose the corner suite/);
  assert.match(html, /Nov 25/);
  assert.match(html, /LOI expiry/);
  assert.match(html, /critical_date=date-1/);
  assert.match(html, /Due Nov 28/);
  assert.match(html, /Check availability/);
  assert.doesNotMatch(html, /<button|mailto:|outlook\.office/);
});

test("dashboard cards recognize a covering meeting, including an unkeyed meeting", () => {
  for (const key of [coveredByMeeting.key, null]) {
    const covered_by_meeting = { ...coveredByMeeting, key };
    assert.deepEqual(
      parseEngineDashboardCard({ ...coveredReminder, covered_by_meeting }, {}).covered_by_meeting,
      covered_by_meeting,
    );
  }
});

test("dashboard cards keep the reminder when the covering meeting is absent or malformed", () => {
  for (const covered_by_meeting of [
    undefined,
    [],
    { ...coveredByMeeting, key: undefined },
    { ...coveredByMeeting, key: 3 },
    { ...coveredByMeeting, title: "" },
    { ...coveredByMeeting, start: " " },
    { ...coveredByMeeting, end: false },
  ]) {
    const item = parseEngineDashboardCard({ ...coveredReminder, covered_by_meeting }, {});
    assert.equal(item.title, coveredReminder.title);
    assert.equal(item.covered_by_meeting, undefined);
  }
});

test("a dashboard read keeps valid briefs and cards when optional briefs are malformed or absent", async (t) => {
  const invalid = {
    meeting_id: "",
    subject: " ",
    start_at: "not a timestamp",
    end_at: null,
    location: 2,
    day_label: "",
    attendees: [{ ...meetingPrep.attendees[0], role: "guest" }],
    deal_id: undefined,
    deal_name: true,
    phase: false,
    client_name: [],
    summary: "",
    recent_events: [{ ...meetingPrep.recent_events[0], at: "yesterday" }],
    recent_emails: [{ ...meetingPrep.recent_emails[0], summary: 2 }],
    recent_notes: [{ ...meetingPrep.recent_notes[0], kind: "email" }],
    properties: [{ ...meetingPrep.properties[0], address: null }],
    talking_points: [{ ...meetingPrep.talking_points[0], due_on: "Friday" }],
  } satisfies Record<keyof typeof meetingPrep, unknown>;
  const sparse = {
    ...meetingPrep,
    meeting_id: "sample-call",
    location: null,
    phase: null,
    client_name: null,
    attendees: [],
    recent_events: [],
    recent_emails: [],
    recent_notes: [],
    properties: [],
    talking_points: [],
  };
  let payload: object = homeReminderDashboard;
  t.mock.method(globalThis, "fetch", async (path: string) => {
    if (path === "/api/engine/home/held-steps") return Response.json({ automatic_resolutions: [] });
    assert.equal(path, "/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6");
    return Response.json(payload);
  });
  for (const fields of [
    {},
    { meeting_preps: { ...meetingPrep } },
    {
      meeting_preps: [
        { ...meetingPrep, checks: [null] },
        { ...meetingPrep, deadlines: [{ due_on: "soon" }] },
        { ...meetingPrep, meeting_outcomes: [false] },
      ],
    },
    { meeting_preps: [null, ...Object.entries(invalid).map(([key, value]) => ({ ...meetingPrep, [key]: value }))] },
    { meeting_preps: [meetingPrep, { ...meetingPrep, attendees: [null] }, sparse] },
  ]) {
    payload = { ...homeReminderDashboard, ...fields };
    const read = await readDashboard(new AbortController().signal);
    assert.equal(read.items.length, 1);
    assert.deepEqual(
      read.meeting_preps,
      Array.isArray(fields.meeting_preps) && fields.meeting_preps.some((prep) => prep === meetingPrep)
        ? [meetingPrep, sparse]
        : [],
    );
  }
});

test("Your Moves replaces only covered reminders and prioritizes prep in its Central calendar group", () => {
  const inbox = { ...parseEngineDashboardCard(coveredReminder, {}), dashboard_tile: "inbox" as const };
  const waiting = { ...parseEngineDashboardCard(coveredReminder, {}), dashboard_tile: "waiting" as const };
  const reminder = parseEngineDashboardCard(
    { ...coveredReminder, title: "Send the sample lease", covered_by_meeting: undefined },
    {},
  );
  const current = {
    ...meetingPrep,
    meeting_id: "sample-evening-call",
    subject: "Prep: evening call",
    day_label: "Wednesday",
    start_at: "2026-11-26T01:30:00Z",
    end_at: "2026-11-26T02:00:00Z",
  };
  const moves = queueMoves(
    { reminders: [parseEngineDashboardCard(coveredReminder, {}), reminder], inbox: [inbox], waiting: [waiting] },
    [],
    [
      {
        key: "sample-finished-meeting",
        title: "Sample morning call",
        start: "2026-11-25T14:00:00Z",
        end: "2026-11-25T15:00:00Z",
      },
    ],
    [],
    "2026-11-25",
    "Sample partner",
    [meetingPrep, current],
  );
  assert.deepEqual(
    moves.map((move) => [move.title, move.group, move.due]),
    [
      [reminder.title, "Overdue", "2 days late"],
      [current.subject, "Today", "Wednesday · 7:30 PM"],
      ["Review Sample morning call", "Today", "Today"],
      [inbox.title, "Today", "Mon"],
      [waiting.title, "Today", "Mon"],
      [`Prep for ${meetingPrep.subject}`, "This week", "Tomorrow · 10:30 AM"],
    ],
  );
  const move = moves.find((move) => move.id === `prep:${meetingPrep.meeting_id}:${meetingPrep.deal_id}`);
  assert.ok(move?.kind === "prep");
  assert.deepEqual(move.prep, meetingPrep);
  assert.equal(move.record, meetingPrep.deal_name);
  assert.equal(move.category, "Deal · Prep");
  assert.equal(move.status, "info");
  assert.equal(move.filter, "tasks");
  assert.equal(askDocSuggestion(move), "Help me prepare for this meeting and list key questions.");
});

test("a Today label also files a prep in Today", () => {
  const [move] = queueMoves({ reminders: [], inbox: [], waiting: [] }, [], [], [], "2026-11-25", "Sample partner", [
    { ...meetingPrep, day_label: "Today" },
  ]);
  assert.equal(move?.group, "Today");
  assert.equal(move?.due, "Today · 10:30 AM");
});

test("a cancelled, changed or missing prep restores the original action, including on replay", async (t) => {
  let payload: object;
  t.mock.method(globalThis, "fetch", async (path: string) =>
    Response.json(path.endsWith("held-steps") ? { automatic_resolutions: [] } : payload),
  );
  for (const [preps, expected] of [
    [[meetingPrep], 0],
    [[], 1],
    [[], 1],
    [[{ ...meetingPrep, talking_points: [] }], 1],
    [[{ ...meetingPrep, start_at: "2026-11-26T15:00:00Z" }], 1],
    [[{ ...meetingPrep, deal_id: "different-deal" }], 1],
    [[{ ...meetingPrep, subject: null }], 1],
  ] as const) {
    payload = {
      ...homeReminderDashboard,
      reminders: { count: 1, items: [coveredReminder] },
      meeting_preps: preps,
    };
    const dashboard = await readDashboard(new AbortController().signal);
    assert.equal(dashboard.items.filter((item) => !item.covered_by_meeting).length, expected);
    assert.equal(dashboard.items[0]?.action_id, coveredReminder.action_id);
  }
});

test("replayed prep and critical dates appear once, with the nearest date before later prep", () => {
  const date = { id: "test-date", dealId: "test-deal", dealName: "Example deal", kind: "Expiry", day: "2026-11-26" };
  const later = {
    ...meetingPrep,
    day_label: "Friday",
    start_at: "2026-11-27T16:00:00Z",
    end_at: "2026-11-27T17:00:00Z",
  };
  const moves = queueMoves({ reminders: [], inbox: [], waiting: [] }, [date, date], [], [], "2026-11-25", "Partner", [
    later,
    later,
  ]);
  assert.deepEqual(
    moves.map((move) => move.kind),
    ["date", "prep"],
  );
});

test("a malformed completion or follow-up keeps other moves and marks the affected input incomplete", async (t) => {
  t.mock.method(globalThis, "fetch", async (path: string) =>
    Response.json(
      path.endsWith("held-steps")
        ? { automatic_resolutions: [null] }
        : { ...homeReminderDashboard, quiet_follow_ups: [null] },
    ),
  );
  const dashboard = await readDashboard(new AbortController().signal);
  assert.equal(dashboard.items.length, 1);
  assert.deepEqual(dashboard.incomplete, ["Automatic completions", "Follow-ups"]);
});

test("a Central evening prep precedes tomorrow's commitment across midnight UTC", () => {
  const date = { id: "test-date", dealId: "test-deal", dealName: "Example deal", kind: "Expiry", day: "2026-11-27" };
  const evening = { ...meetingPrep, start_at: "2026-11-27T01:00:00Z", end_at: "2026-11-27T01:30:00Z" };
  const moves = queueMoves({ reminders: [], inbox: [], waiting: [] }, [date], [], [], "2026-11-25", "Partner", [
    evening,
  ]);
  assert.deepEqual(
    moves.map((move) => move.kind),
    ["prep", "date"],
  );
});
