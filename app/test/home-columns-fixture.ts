import assert from "node:assert/strict";
import { join } from "node:path";
import { before, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import type { HomeDeal } from "../../shared/deals.ts";
import { buildArtifact } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium } from "./browser-harness.ts";
import { docCompanionReads } from "./doc-companion-fixture.ts";
import { ownedFixtureServer } from "./fixture-probe.ts";

let fixtureRoot: string;
export function prepareHomeColumnsArtifact() {
  before(async () => {
    const outDir = temporaryDirectory("home-columns-");
    await buildArtifact({ root: fileURLToPath(new URL("../", import.meta.url)), outDir });
    fixtureRoot = join(outDir, "site");
  });
}

const today = "2026-11-25";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const card = (n: number, title: string, fields: Record<string, unknown> = {}) => {
  const dealId = n === 1 ? id(99) : id(9000 + n);
  return {
    item_id: `next_action:${id(n)}`,
    card_id: `next_action:${id(n)}`,
    source_type: "next_action",
    source_id: id(n),
    source_version: "1",
    base_version: "1:0:inbox",
    source_state: "needs_attention",
    title,
    why: "The practice asked for it",
    primary_action: "Mark done",
    activity_at: "2026-11-24T15:00:00.000Z",
    completed_at: null,
    due_on: null,
    hold_until: null,
    snoozed_until: null,
    disposition: "inbox",
    section: "inbox",
    unseen: false,
    context_label: "Example Dental",
    open_url: `/deals?deal=${dealId}&focus=next-step&step=${id(n)}`,
    deal_id: dealId,
    kind_label: "Task",
    action_id: id(n),
    action_version: 1,
    merged_source_ids: [id(n)],
    waiting_version: 0,
    waiting_on: null,
    source_activity: null,
    undo_completion: false,
    returns_at: null,
    waiting_reason: null,
    days_late: null,
    late_label: null,
    tile: "reminders",
    ...fields,
  };
};
const late = (n: number, title: string, days: number) =>
  card(n, title, {
    due_on: new Date(Date.parse(today) - days * 86_400_000).toISOString().slice(0, 10),
    days_late: days,
  });
const reply = (n: number, title: string) =>
  card(n, title, {
    item_id: `suggestion:${id(n)}`,
    card_id: `suggestion:${id(n)}`,
    source_type: "email_proposal",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: null,
    kind_label: "Suggestion",
    primary_action: "Review suggestions",
    tile: "inbox",
  });
const group = (items: unknown[]) => ({ count: items.length, items });
// A partner's ask about a note on Example Deal 1.
const partnerAsk = (n: number, title: string) => {
  const target = { kind: "deal", id: id(101) };
  const activityId = id(n + 1);
  const openUrl = `/deals?deal=${id(101)}&activity=${activityId}`;
  return {
    ...reply(n, title),
    kind: "partner_ask",
    item_id: `partner_ask:${id(n)}`,
    card_id: `partner_ask:${id(n)}`,
    source_type: "notification",
    kind_label: "Update",
    open_url: openUrl,
    partner_ask: {
      id: id(n),
      author_id: id(2),
      recipient_id: id(1),
      target,
      source: { kind: "note", activity_id: activityId },
      first_read_at: null,
      resolution: null,
      destination: { target, activity_id: activityId, open_url: openUrl },
    },
  };
};
const longTitle = "Ask the sample contractor for an estimate on the second-floor buildout and the new parking…";
const longInstruction =
  "Ask the sample contractor for an estimate on the second-floor buildout and the new parking lot lighting before Friday, including separate line items for the lobby canopy, patient drop-off lane, and signage conduit. Follow-up set on Aug 13, 2026.";
const dashboard = {
  ok: true,
  schema_version: "home-inbox.v6",
  home_mark_drop: true,
  home_proposal_drop: true,
  reminders: group([
    late(1, "Call the sample practice", 3),
    late(2, "Send the sample lease comments", 14),
    late(3, "Follow up on the old sample", 15),
    card(4, "Send the sample floor plan", { due_on: today }),
    card(5, longTitle, {
      why: longInstruction,
    }),
  ]),
  inbox: group([reply(11, "Send your reply to the sample practice")]),
  waiting: group([
    card(21, "Send the sample parking study", {
      section: "snoozed",
      disposition: "snoozed",
      snoozed_until: "2026-12-01T15:00:00Z",
      returns_at: "2026-12-01T15:00:00Z",
      waiting_reason: "Snoozed",
      primary_action: null,
    }),
  ]),
};

const deal = (n: number, phase: string, fields: Record<string, unknown> = {}) => ({
  id: id(100 + n),
  name: `Example Deal ${n}`,
  phase,
  owner: "joe",
  attention: null,
  operating_state: "active",
  workspace_kind: "team",
  next_step_required: false,
  open_actions: [{ id: id(200 + n), owner: "joe", due_on: "2026-12-04", description: "Call the landlord" }],
  ...fields,
});
const deals = [
  deal(1, "Research", {
    attention: { reason: "A next step is late.", since: "2026-11-23" },
    last_touch: "2026-11-24",
    open_actions: [{ id: id(201), owner: "joe", due_on: "2026-11-22", description: "Call" }],
  }),
  deal(2, "Legal", {
    attention: { reason: "This deal has no next step and no suggestion.", since: "2026-11-02" },
    next_step_required: true,
    open_actions: [],
  }),
  deal(3, "Legal", { attention: true }),
  deal(4, "Research", { operating_state: "parked", attention: true }),
  deal(5, "Research", { workspace_kind: "national_account" }),
];
const homeDeals = deals.flatMap((row): HomeDeal[] => {
  if (row.operating_state !== "active") return [];
  const [step] = row.open_actions;
  const touched = "last_touch" in row && typeof row.last_touch === "string" ? row.last_touch : null;
  return [
    {
      id: row.id,
      name: row.name,
      owner: row.owner,
      phase: row.workspace_kind === "team" ? row.phase.toLowerCase() : null,
      next: step ? { text: step.description, due: step.due_on } : null,
      last: touched ? { text: null, day: touched } : null,
    },
  ];
});
const criticalDate = (n: number, due_on: string, dealId = id(101), dealName = "Example Deal 1") => ({
  id: id(300 + n),
  deal_id: dealId,
  deal_name: dealName,
  owner: "joe",
  kind: "Due diligence ends",
  due_on,
  done: false,
});
type DateRow = ReturnType<typeof criticalDate> & { status?: "proposed" | "confirmed" };
const comingUpDates = [
  criticalDate(1, "2026-11-27", id(101), "Example Deal 1"),
  criticalDate(2, today, id(102), "Example Deal 2"),
  criticalDate(3, "2026-12-10", id(103), "Example Deal 3"),
];
const sampleMeeting = { title: "Sample site visit", start: "2026-11-25T20:00:00Z", end: "2026-11-25T21:00:00Z" };

async function openHome(
  t: TestContext,
  width: number,
  height: number,
  tours: unknown[] = [],
  dates: DateRow[] = comingUpDates,
  home: typeof dashboard = dashboard,
  right: {
    deals?: typeof deals;
    meetings?: (typeof sampleMeeting & { context_label?: string })[];
    agenda?: { agenda_day: "today" | "tomorrow"; agenda_date: string };
    touch?: boolean;
    classicScrollbars?: boolean;
    theme?: "light" | "dark";
    actor?: "joe" | "dell";
    reviewReads?: ReadonlyMap<string, unknown>;
    failedRead?: "critical dates";
    now?: string;
    timezone?: string;
    configure?: (page: Page) => Promise<void>;
  } = {},
) {
  const server = await ownedFixtureServer({ root: fixtureRoot });
  t.after(() => server.close());
  const browser = await chromium.launch(right.classicScrollbars ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {});
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height },
    timezoneId: right.timezone ?? "America/Chicago",
    hasTouch: right.touch ?? width <= 760,
  });
  await page.clock.setFixedTime(new Date(right.now ?? "2026-11-25T16:00:00Z"));
  await page.addInitScript(
    ({ actor, theme }) =>
      localStorage.setItem(
        "doctorcre.visual-preferences",
        JSON.stringify({ walkthroughSeen: { [actor]: true }, theme }),
      ),
    { actor: right.actor ?? "joe", theme: right.theme },
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: right.actor ?? "joe" }, csrf_token: "synthetic" },
    }),
  );
  await page.route(
    (url) => url.pathname === "/" && url.searchParams.get("mode") === "live",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        "<html ",
        '<html data-home-today-from-engine data-partner-sign-in="engine" ',
      );
      await route.fulfill({ response, body });
    },
  );
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    route.fulfill({ json: home }),
  );
  await page.route("**/api/engine/home/held-steps", (route) => route.fulfill({ json: { automatic_resolutions: [] } }));
  await page.route("**/api/engine/deals/home-context", (route) => route.fulfill({ json: { deals: homeDeals } }));
  await page.route("**/api/engine/lead-management/outreach/partner-cc", (route) =>
    route.fulfill({ json: { cc: "partner+copy@example.test" } }),
  );
  await page.route(
    (url) => url.pathname === "/api/engine/doc/handled",
    (route) =>
      route.fulfill({
        json: { day: new URL(route.request().url()).searchParams.get("day") ?? today, count: 0, items: [] },
      }),
  );
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today,
        viewer: null,
        meetings: {
          state: "ready",
          items: right.meetings ?? [sampleMeeting],
          ...right.agenda,
        },
      },
    }),
  );
  await page.route("**/api/engine/calendar/meetings?*", (route) =>
    route.fulfill({
      json: {
        schema_version: "calendar-meetings.v1",
        meetings: [{ partner: "joe", name: "Joe", state: "empty", items: [] }],
        tours: { state: tours.length ? "ready" : "empty", reason: null, items: tours },
      },
    }),
  );
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill(
      right.failedRead === "critical dates"
        ? { status: 503 }
        : { json: { schema_version: "calendar-critical-dates.v1", critical_dates: dates } },
    ),
  );
  await page.route("**/mcp", async (route) => {
    const call = route.request().postDataJSON();
    await route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: call.id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                right.reviewReads?.get(call.params.arguments?.item_id ?? call.params.arguments?.id) ?? {
                  board_from_engine: true,
                  deals: right.deals ?? deals,
                },
              ),
            },
          ],
        },
      },
    });
  });
  await right.configure?.(page);
  const response = await page.goto(`${server.origin}/?mode=live`, { waitUntil: "domcontentloaded" });
  assert.equal(response?.status(), 200);
  await waitForHome(page);
  return page;
}

export async function answerMoveQuestion(page: Page, chatId: string, calls: { question?: string }[]) {
  const created_at = "2026-11-25T15:00:00Z";
  const conversation = { id: chatId, title: "Sample meeting", created_at };
  await page.route("**/api/engine/doc/turns", (route) => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { conversation_id: chatId } });
  });
  await docCompanionReads(page, [conversation]);
  await page.route(`**/api/engine/doc/conversations/${chatId}*`, (route) =>
    route.fulfill({
      json: {
        conversation,
        turns: [
          {
            id: id(88),
            position: 1,
            created_at,
            ...calls.at(-1),
            state: "answered",
            draft_review: null,
            waiting_reason: null,
            answer: { kind: "answer", text: "Check the sample lease.", sources: [], proposal: null },
            confirmation: null,
          },
        ],
      },
    }),
  );
  await page.route("**/api/engine/deals/*", (route) => route.fulfill({ json: { name: "Example Dental" } }));
}

async function waitForHome(page: Page) {
  await Promise.all([
    page.locator("#homeRoot[data-home-ready]").waitFor(),
    page.locator(".home-schedule").filter({ hasNotText: "Loading schedule…" }).waitFor({ state: "attached" }),
  ]);
}

const busyReplyTitle = "Send your reply about the sample suite";
const busyReplyId = id(700);
const busyReplySubject = "Sample suite tour";
const earlierText = "From: Maya Example\nPlease reserve time for the sample tour.";
const authoredParagraphs = [
  "Please bring the latest floor plan and a separate plan for the lobby. We want to trace the route from the entrance to the larger suite before we decide where to put reception, and it would help to see where staff can reach the back corridor.",
  "Could we start on the second floor? Please check whether the training room is available and whether we can enter the storage room during the same visit. If there is time afterward, we would like to walk through the drop-off area and see where the sign could go.",
  "Thanks for gathering everything for the visit. We will send our notes after the tour.\nSam",
].join("\n\n");
const answeredMessage = {
  activity_id: id(702),
  happened_at: "2026-11-25T14:00:00Z",
  sender_name: "Sam Example",
  body: authoredParagraphs,
  folded: earlierText,
};
const busyThread = [
  {
    activity_id: id(701),
    happened_at: "2026-11-25T13:00:00Z",
    sender_name: "Maya Example",
    body: authoredParagraphs,
    folded: null,
  },
  answeredMessage,
  {
    activity_id: id(703),
    happened_at: "2026-11-25T15:00:00Z",
    sender_name: "Sam Example",
    body: "One more note about the sample tour.",
    folded: null,
  },
];
const busySuggestions = ["Send the floor plan", "Reserve the training room", "Check the drop-off sign"].map(
  (what, index) => ({
    proposal_id: id(710 + index),
    kind: "next_step",
    target_name: `Sample practice ${index + 1}`,
    what,
    evidence: what,
    source_activity: { kind: "email", id: answeredMessage.activity_id },
  }),
);
const busyReply = card(700, busyReplyTitle, {
  item_id: `reply_draft:${busyReplyId}`,
  card_id: `reply_draft:${busyReplyId}`,
  source_type: "email_proposal",
  kind_label: "Reply draft",
  primary_action: "Open",
  reply_draft_id: busyReplyId,
  reply_draft_status: "pending",
  action_id: null,
  action_version: null,
  deal_id: null,
  open_url: null,
  source_activity: { kind: "email", id: answeredMessage.activity_id, happened_at: answeredMessage.happened_at },
  suggestions: busySuggestions.map(({ proposal_id: id }) => ({
    id,
    activity_kind: "email",
    activity_id: answeredMessage.activity_id,
  })),
  merged_source_ids: [busyReplyId, ...busySuggestions.map(({ proposal_id }) => proposal_id)],
  tile: "inbox",
});
const busyHome = {
  ...dashboard,
  reminders: group([
    ...dashboard.reminders.items,
    ...Array.from({ length: 15 }, (_, index) => late(740 + index, `Call sample practice ${index + 1}`, 3)),
  ]),
  inbox: group([
    busyReply,
    ...Array.from({ length: 29 }, (_, index) => reply(770 + index, `Review sample email ${index + 1}`)),
  ]),
};
const busyReplyRead = {
  managed_sender: { state: "ready", sender: "reply@example.test" },
  draft_id: busyReplyId,
  version: 1,
  status: "pending",
  subject: `Re: ${busyReplySubject}`,
  body: "We can bring the plans and start upstairs.",
  to: "sam@example.test",
  cc: "maya@example.test",
  attachments: [],
  source_activity: { id: answeredMessage.activity_id, subject: busyReplySubject },
  thread: busyThread,
};
const busyReviewReads = new Map<string, unknown>([
  [busyReplyId, busyReplyRead],
  ...busySuggestions.map(({ proposal_id, ...details }) => [proposal_id, { proposal_id, ...details }] as const),
]);

export type { DateRow };
export {
  answeredMessage,
  authoredParagraphs,
  busyHome,
  busyReply,
  busyReplyId,
  busyReplyRead,
  busyReplyTitle,
  busyReviewReads,
  busySuggestions,
  card,
  comingUpDates,
  criticalDate,
  dashboard,
  deal,
  earlierText,
  group,
  id,
  longInstruction,
  longTitle,
  openHome,
  partnerAsk,
  reply,
  sampleMeeting,
  today,
  waitForHome,
};
