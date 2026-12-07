import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page, Request, WebSocketRoute } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium, returnToTab } from "./browser-harness.mjs";
import { ownedFixtureServer } from "./fixture-probe.ts";

let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
before(async () => {
  const outDir = temporaryDirectory("home-bento-");
  await buildArtifact({ root: process.cwd(), outDir });
  server = await ownedFixtureServer({ root: join(outDir, "site") });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const today = "2026-11-30";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type CardRecord = Record<string, unknown> & {
  item_id: string;
  action_id?: string | null;
  snoozed_until?: string | null;
};

const stepCard = (n: number, title: string, fields: Record<string, unknown> = {}): CardRecord => ({
  item_id: `next_action:${id(n)}`,
  card_id: `next_action:${id(n)}`,
  source_type: "next_action",
  source_id: id(n),
  source_version: "1",
  base_version: "1:0:inbox",
  source_state: "needs_attention",
  title,
  why: "Example Dental · Confirmed during the walkthrough",
  primary_action: "Mark done",
  activity_at: "2026-11-29T15:00:00.000Z",
  completed_at: null,
  due_on: null,
  hold_until: null,
  snoozed_until: null,
  disposition: "inbox",
  section: "inbox",
  unseen: false,
  context_label: "Example Dental",
  open_url: `/deals?deal=${id(99)}&focus=next-step&step=${id(n)}`,
  deal_id: id(99),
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
});

const replyDraftCard = (n: number, title: string) => ({
  ...stepCard(n, title, {
    item_id: `reply_draft:${id(n)}`,
    card_id: `reply_draft:${id(n)}`,
    source_type: "email_proposal",
    kind_label: "Reply draft",
    primary_action: "Open",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: null,
    reply_draft_id: id(n),
    reply_draft_status: "pending",
    why: "Draft confirms Thursday at 2:00 PM works",
    tile: "inbox",
  }),
});

const partnerAskCard = (n: number, title: string) => ({
  ...stepCard(n, title, {
    item_id: `partner_ask:${id(n)}`,
    card_id: `partner_ask:${id(n)}`,
    source_type: "notification",
    kind: "partner_ask",
    kind_label: "Update",
    primary_action: "Open",
    action_id: null,
    action_version: null,
    open_url: `/deals?deal=${id(101)}&activity=${id(500 + n)}`,
    deal_id: id(101),
    why: "Can we push for $65/sf on the counter?",
    tile: "inbox",
    partner_ask: {
      id: id(n),
      author_id: id(2),
      recipient_id: id(1),
      target: { kind: "deal", id: id(101) },
      source: { kind: "note", activity_id: id(500 + n) },
      first_read_at: null,
      resolution: null,
      destination: {
        target: { kind: "deal", id: id(101) },
        activity_id: id(500 + n),
        open_url: `/deals?deal=${id(101)}&activity=${id(500 + n)}`,
      },
    },
  }),
});

const docSuggestionCard = (n: number, title: string) => ({
  ...stepCard(n, title, {
    item_id: `suggestion:${id(n)}`,
    card_id: `suggestion:${id(n)}`,
    source_type: "email_proposal",
    kind_label: "Suggestion",
    primary_action: "Review suggestions",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: null,
    suggestions: [{ id: id(600 + n) }],
    why: "Suggested target: Example Dental",
    tile: "inbox",
  }),
});

const waitingSnoozed = (n: number, title: string, until = "2026-12-02T14:00:00Z") =>
  stepCard(n, title, {
    section: "snoozed",
    disposition: "snoozed",
    snoozed_until: until,
    returns_at: until,
    waiting_reason: "Snoozed",
    primary_action: null,
    tile: "waiting",
  });

const waitingSending = (n: number, title: string) =>
  stepCard(n, title, {
    item_id: `reply_draft:${id(n)}`,
    card_id: `reply_draft:${id(n)}`,
    source_type: "email_proposal",
    source_state: "working",
    kind_label: "Reply draft",
    section: "working",
    disposition: "inbox",
    action_id: null,
    action_version: null,
    deal_id: null,
    open_url: null,
    waiting_reason: "Checking Sent",
    primary_action: null,
    tile: "waiting",
  });

const makeDeal = (n: number, phase: string, fields: Record<string, unknown> = {}) => ({
  id: id(100 + n),
  name: `Example Deal ${n}`,
  phase,
  owner: "joe",
  attention: null,
  operating_state: "active",
  workspace_kind: "team",
  next_step_required: false,
  open_actions: [{ id: id(200 + n), owner: "joe", due_on: "2026-12-04", description: "Call landlord" }],
  ...fields,
});

const criticalDate = (n: number, due_on: string) => ({
  id: id(300 + n),
  deal_id: id(101),
  deal_name: `Example Deal ${n}`,
  owner: "joe",
  kind: "Due diligence ends",
  due_on,
  done: false,
});

const group = (items: unknown[]) => ({ count: items.length, items: [...items] });

type OpenOptions = {
  width: number;
  height: number;
  theme?: "light" | "dark";
  reminders?: CardRecord[];
  inbox?: CardRecord[];
  waiting?: CardRecord[];
  dates?: unknown[];
  deals?: unknown[];
  meetings?: unknown[];
  leadCounts?: unknown;
  onMark?: (body: Record<string, unknown>) => void;
  failMark?: (body: Record<string, unknown>) => number | null;
  beforeDashboardResponse?: () => Promise<void> | undefined;
  prepare?: (page: Page) => Promise<void>;
};

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value));
}

/** Home has settled once Your Moves, the schedule and both board snapshots have their reads. */
async function waitForColumns(page: Page) {
  await Promise.all([
    page
      .locator('section[aria-label="Your Moves"][aria-busy="false"]')
      .or(page.locator(".home-columns:not(:has(> .home-work-tile))"))
      .waitFor(),
    page.locator('section[aria-label="Today\'s Schedule"][aria-busy="false"]').waitFor(),
    page.locator(".home-deals-snapshot").filter({ hasNotText: "Loading deals…" }).waitFor(),
    page.locator(".home-leads-snapshot").filter({ hasNotText: "Loading leads…" }).waitFor(),
  ]);
}

async function openBentoHome(t: TestContext, options: OpenOptions): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: options.width, height: options.height },
    timezoneId: "America/Chicago",
    ...(options.width <= 420 ? { hasTouch: true, isMobile: true } : {}),
  });
  t.after(() => context.close());
  const page = await context.newPage();
  const theme = options.theme ?? "dark";
  await page.clock.install({ time: new Date("2026-11-30T16:55:00Z") });
  await page.addInitScript(
    ({ selectedTheme }) => {
      localStorage.setItem(
        "doctorcre.visual-preferences",
        JSON.stringify({ theme: selectedTheme, walkthroughSeen: { joe: true } }),
      );
    },
    { selectedTheme: theme },
  );

  const inboxState = options.inbox ?? [
    replyDraftCard(11, "Send reply to Maya Example on tour times"),
    partnerAskCard(12, "Dell asked about Example Vet TI allowance"),
    docSuggestionCard(13, "Confirm deal for Sam Example's intro email"),
    docSuggestionCard(14, "Step may be done: Send parking study"),
    replyDraftCard(15, "Send follow-up to Jordan Example on redlines"),
    docSuggestionCard(16, "Confirm deal for Elena Example's floor plan"),
  ];
  let waitingState = options.waiting ?? [
    waitingSending(31, "Reply to Maya Example is sending"),
    waitingSnoozed(32, "Send parking study to landlord"),
    waitingSnoozed(33, "Confirm insurance certificate wording"),
    waitingSnoozed(34, "Check sign criteria with city planner"),
  ];
  let remindersState = options.reminders ?? [
    stepCard(1, "Call Dr. Lane with second tour times", { due_on: today }),
    stepCard(2, "Send revised counter terms to landlord broker", { due_on: today }),
    stepCard(3, "Review architect test-fit for Suite 300", { due_on: "2026-11-28", days_late: 2 }),
    stepCard(4, "Confirm earnest money wire instructions", { due_on: "2026-11-26", days_late: 4 }),
    stepCard(5, "Call lender rep on appraisal timing"),
    stepCard(6, "Share updated comps deck with client team"),
    stepCard(7, "Follow up on older signage question", { due_on: "2026-11-10", days_late: 20 }),
  ];

  const dealRows = options.deals ?? [
    makeDeal(1, "Research", { attention: { reason: "A suggestion has waited 2 days." } }),
    makeDeal(2, "Legal", {
      attention: { reason: "No next step set." },
      next_step_required: true,
      open_actions: [],
    }),
    makeDeal(3, "Negotiation", { attention: { reason: "Counter step is overdue." } }),
    makeDeal(4, "Site Selection", {
      attention: { reason: "No next step set." },
      next_step_required: true,
      open_actions: [],
    }),
    makeDeal(5, "Due Diligence", { attention: { reason: "Quiet 7 days since last touch." } }),
    makeDeal(6, "Closing", { attention: { reason: "Lease fact review waiting." } }),
  ];

  const meetingRows = options.meetings ?? [
    {
      title: "Weekly Pipeline Strategy Call",
      start: "2026-11-30T16:00:00Z",
      end: "2026-11-30T16:45:00Z",
      attendees: [{ name: "Joe" }, { name: "Dell" }],
    },
    {
      title: "Example Dental Site Visit Prep",
      start: "2026-11-30T17:00:00Z",
      end: "2026-11-30T17:30:00Z",
      location: "Zoom",
      attendees: [{ name: "Maya Example" }],
    },
    {
      title: "Example Vet LOI Terms Call",
      start: "2026-11-30T19:30:00Z",
      end: "2026-11-30T20:00:00Z",
      attendees: [{ name: "Jordan Example" }],
    },
  ];

  const dates = options.dates ?? [];

  await page.route(
    (url) => url.pathname === "/" || url.pathname === "/workspace.html",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(
        "<html ",
        '<html data-home-today-from-engine data-partner-sign-in="engine" ',
      );
      await route.fulfill({ response, body });
    },
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
    }),
  );
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", async (route) => {
    const json = {
      ok: true,
      schema_version: "home-inbox.v6",
      home_mark_drop: true,
      home_proposal_drop: true,
      reminders: group(remindersState),
      inbox: group(inboxState),
      waiting: group(waitingState),
    };
    await options.beforeDashboardResponse?.();
    await route.fulfill({ json });
  });
  await page.route("**/api/engine/home/held-steps", (route) =>
    route.fulfill({ json: { proposals: [], automatic_resolutions: [] } }),
  );
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today,
        viewer: "joe",
        meetings: { state: "ready", observed_at: "2026-11-30T16:50:00Z", items: meetingRows, follow_up_reviews: [] },
      },
    }),
  );
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: dates } }),
  );
  await page.route("**/api/engine/calendar/meetings*", (route) =>
    route.fulfill({ json: { ok: true, schema_version: "calendar-meetings.v1", meetings: [], tours: [] } }),
  );
  await page.route("**/api/engine/leads/counts", (route) =>
    route.fulfill({
      json: options.leadCounts ?? {
        schema_version: "lead-counts.v1",
        new_from_email: 9,
        follow_ups_late: 3,
        outreach_active: 4,
      },
    }),
  );
  await page.route("**/api/engine/weekly-reviews*", (route) =>
    route.fulfill({
      json: {
        open_deals: { count: 37 },
        items: [
          {
            deal_id: id(101),
            state: "open",
            workspace_kind: "team",
            operating_state: "active",
            reviewed: { by: "joe" },
          },
          { deal_id: id(102), state: "open", workspace_kind: "team", operating_state: "parked", reviewed: null },
        ],
      },
    }),
  );
  await page.route("**/api/engine/home/marks", async (route) => {
    const body = asRecord(route.request().postDataJSON());
    options.onMark?.(body);
    const failStatus = options.failMark?.(body) ?? null;
    if (failStatus) {
      return route.fulfill({ status: failStatus, json: { error: "temporary_failure" } });
    }
    if (body.action === "unsnooze" && typeof body.item_id === "string") {
      const woken = waitingState.find((entry) => entry.item_id === body.item_id);
      waitingState = waitingState.filter((entry) => entry.item_id !== body.item_id);
      if (woken) {
        remindersState = [
          ...remindersState,
          { ...woken, section: "inbox", disposition: "inbox", snoozed_until: null, tile: "reminders" },
        ];
      }
      return route.fulfill({ json: { ok: true, item_id: body.item_id, base_version: "1:1:inbox" } });
    }
    return route.fulfill({ json: { ok: true, item_id: body.item_id, base_version: "1:1:inbox" } });
  });
  await page.route("**/api/engine/reply-drafts/*", (route) =>
    route.fulfill({
      json: {
        reply_draft: {
          id: id(11),
          version: 1,
          status: "pending",
          subject: "Re: Example Dental site visit",
          body: "Thursday at 2:00 PM works great.",
          to: ["maya@example.com"],
          cc: [],
        },
        thread: [
          {
            activity_id: id(91),
            happened_at: "2026-11-30T14:00:00Z",
            sender_name: "Maya Example",
            body: "Does Thursday at 2:00 PM work?",
            folded: null,
          },
        ],
        proposals: [],
      },
    }),
  );
  await page.route("**/api/engine/home/cards/*", (route) => {
    const raw = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop() ?? "");
    const match = [...inboxState, ...remindersState, ...waitingState].find((entry) => entry.item_id === raw);
    return route.fulfill(match ? { json: match } : { status: 404, json: { error: "not_found" } });
  });
  await page.route("**/api/engine/doc/link/status", (route) => route.fulfill({ json: { status: "ready" } }));
  await page.route("**/mcp", async (route) => {
    const call = route.request().postDataJSON();
    const name = call.params?.name;
    const args = asRecord(call.params?.arguments);
    let payload: unknown = { ok: true };
    if (name === "deal-room-board") payload = { board_from_engine: true, deals: dealRows };
    else if (name === "read-home-inbox-v5") {
      payload = {
        ok: true,
        schema_version: "home-inbox.v5",
        truncated: false,
        limit: 1000,
        working_collapsed: true,
        engine_marks: true,
        items: [...remindersState, ...inboxState, ...waitingState].map(({ card_id: _cardId, ...rest }) => rest),
      };
    } else if (name === "save-engine-home-mark") {
      options.onMark?.(args);
      const failStatus = options.failMark?.(args) ?? null;
      if (failStatus) {
        return route.fulfill({ status: failStatus, json: { error: "temporary_failure" } });
      }
      const woken = waitingState.find((entry) => entry.item_id === args.item_id);
      if (args.action === "unsnooze" && typeof args.item_id === "string") {
        waitingState = waitingState.filter((entry) => entry.item_id !== args.item_id);
        if (woken) {
          remindersState = [
            ...remindersState,
            {
              ...woken,
              section: "inbox",
              disposition: "inbox",
              snoozed_until: null,
              tile: "reminders",
            },
          ];
        }
      }
      payload = {
        ok: true,
        item_id: args.item_id,
        base_version: "1:1:inbox",
        previous: {
          disposition: "snoozed",
          snoozed_until: woken?.snoozed_until ?? null,
        },
      };
    } else if (name === "read-engine-home-card") {
      const match = [...inboxState, ...remindersState, ...waitingState].find((entry) => entry.item_id === args.item_id);
      payload = match ?? { error: "not_found" };
    } else if (name === "read-engine-home-draft") {
      payload = {
        draft_id: args.id ?? id(11),
        version: 1,
        status: "pending",
        subject: "Re: Example Dental site visit",
        body: "Thursday at 2:00 PM works great.",
        to: "maya@example.test",
        cc: "",
        attachments: [],
        source_activity: { id: id(91), subject: "Example Dental site visit" },
        thread: [
          {
            activity_id: id(91),
            happened_at: "2026-11-30T14:00:00Z",
            sender_name: "Maya Example",
            body: "Does Thursday at 2:00 PM work?",
            folded: null,
          },
        ],
      };
    } else if (name === "read-engine-home-proposal") {
      payload = {
        proposal_id: args.id ?? id(635),
        kind: "next_step",
        evidence: "Landlord asked for revised counter by Friday.",
        target_name: "Example Dental",
        what: "Send revised counter terms",
        due_on: "2026-12-04",
      };
    } else if (name === "end-engine-home-step") {
      const actionId = args.action_id;
      remindersState = remindersState.filter((entry) => entry.action_id !== actionId);
      payload = { ok: true, next_step_id: actionId, status: "done", change_id: 99 };
    }
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });

  await options.prepare?.(page);
  const response = await page.goto(`${server.origin}/?mode=live`, { waitUntil: "domcontentloaded" });
  assert.equal(response?.status(), 200);
  await page.locator("#homeRoot[data-home-ready]").waitFor();
  await waitForColumns(page);
  return page;
}

test("Home live notices refresh matching tiles and preserve an open draft until Home unmounts", async (t) => {
  const inbox = [replyDraftCard(11, "Send reply on tour times")];
  const steps = [stepCard(100, "Check the first tour plan")];
  const { promise: connected, resolve: connect } = Promise.withResolvers<WebSocketRoute>();
  const { promise: reconnected, resolve: reconnect } = Promise.withResolvers<WebSocketRoute>();
  const dashboard = "/api/engine/home/inbox";
  const meetings = "/api/engine/home/today";
  const tours = "/api/engine/calendar/meetings";
  const board = "deal-room-board";
  const review = "/api/engine/weekly-reviews";
  const leads = "/api/engine/leads/counts";
  const dates = "/api/engine/calendar/critical-dates";
  const tiles = [dashboard, meetings, tours, board, review, leads, dates];
  const reads: string[] = [];
  let inboxReads = 0;
  let connections = 0;
  const { promise: snapshotTaken, resolve: confirmSnapshot } = Promise.withResolvers<void>();
  const { promise: holdRead, resolve: releaseRead } = Promise.withResolvers<void>();
  let holdNextDashboard = false;
  const tileRead = (request: Request) => {
    const path = new URL(request.url()).pathname;
    return path === "/mcp" ? request.postDataJSON()?.params?.name : path;
  };
  const isInboxRead = (request: Request) => tileRead(request) === "read-home-inbox-v5";
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    inbox,
    reminders: steps,
    beforeDashboardResponse: () => {
      if (!holdNextDashboard) return;
      holdNextDashboard = false;
      confirmSnapshot();
      return holdRead;
    },
    prepare: async (page) => {
      await page.routeWebSocket(
        (url) => url.pathname === "/api/engine/live",
        (socket) => {
          socket.onMessage((message) => {
            if (message === "ping") socket.send("pong");
          });
          if (++connections === 1) connect(socket);
          else reconnect(socket);
        },
      );
      page.on("request", (request) => {
        const read = tileRead(request);
        if (tiles.includes(read)) reads.push(read);
        if (isInboxRead(request)) inboxReads++;
      });
    },
  });
  let socket = await connected;
  function readResponse(path: string) {
    return page.waitForResponse((response) => tileRead(response.request()) === path, { timeout: 5000 });
  }
  const rereads = tiles.map(readResponse);
  reads.length = 0;
  socket.send(JSON.stringify({ type: "hello", epoch: "test", seq: 0 }));
  await Promise.all(rereads);
  assert.deepEqual(reads.sort(), [...tiles].sort());

  const email = page.getByRole("region", { name: "Email", exact: true });
  await email.getByRole("link", { name: "Send reply on tour times" }).click();
  const dialog = page.getByRole("dialog", { name: "Action Queue" });
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = dialog.getByRole("textbox", { name: "Message", exact: true });
  await editor.fill("Unsaved reply");
  await expect(editor).toBeFocused();

  function sendNotice(seq: number, topic: string) {
    socket.send(JSON.stringify({ type: "notice", seq, topic, id: id(100), version: seq }));
  }
  holdNextDashboard = true;
  reads.length = 0;
  sendNotice(1, "reply_draft");
  try {
    await snapshotTaken;
    inbox.push(replyDraftCard(101, "Review revised availability"));
    const refreshedDealsAndDates = Promise.all([dates, board, review].map(readResponse));
    sendNotice(2, "reply_draft");
    sendNotice(3, "reply_draft");
    sendNotice(4, "critical_date");
    await refreshedDealsAndDates;
    assert.deepEqual(reads.toSorted(), [dashboard, dates, board, review].sort());
  } finally {
    releaseRead();
  }
  await dialog.getByRole("link", { name: "Review revised availability" }).waitFor({ timeout: 5000 });
  assert.deepEqual(reads.toSorted(), [dashboard, dates, board, review, dashboard].sort());
  await expect(editor).toHaveValue("Unsaved reply");
  await expect(editor).toBeFocused();

  for (const [seq, topic, expected] of [
    [5, "deal", [dashboard, meetings, board, review, dates, tours, leads]],
    [6, "calendar_agenda", [dashboard, meetings]],
    [7, "tour_plan", [tours]],
    [8, "lead", [dashboard, leads, board, review]],
    [9, "candidate", [leads]],
  ] as const) {
    reads.length = 0;
    const responses = expected.map(readResponse);
    sendNotice(seq, topic);
    await Promise.all((await Promise.all(responses)).map((response) => response.finished()));
    assert.deepEqual(reads.sort(), [...expected].sort(), topic);
  }
  await page.keyboard.press("Escape");
  steps.push(stepCard(102, "Send updated tour plan"));
  sendNotice(10, "next_step");
  await page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("link", { name: "Send updated tour plan" })
    .waitFor({ timeout: 5000 });

  reads.length = 0;
  await page.clock.runFor(61_000);
  assert.deepEqual(reads, [], "a quiet minute reads no Home tiles");

  for (const event of ["visibilitychange", "focus"]) {
    await page.clock.runFor(1000);
    const wakeReads = [dashboard, meetings, leads].map(readResponse);
    if (event === "visibilitychange") await returnToTab(page);
    else await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await Promise.all((await Promise.all(wakeReads)).map((response) => response.finished()));
  }

  await page.clock.runFor(1000);
  const onlineReads = [dashboard, meetings, leads].map(readResponse);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
    window.dispatchEvent(new Event("offline"));
    Reflect.deleteProperty(navigator, "onLine");
    window.dispatchEvent(new Event("online"));
  });
  await expect.poll(() => connections).toBe(2);
  socket = await reconnected;
  assert.equal(new URL(socket.url()).searchParams.get("after"), "test:10");
  await Promise.all(onlineReads);
  const replayReads = [board, review, dates, tours].map(readResponse);
  sendNotice(11, "deal");
  socket.send(JSON.stringify({ type: "hello", epoch: "test", seq: 11 }));
  await Promise.all(replayReads);

  await page.evaluate(() => {
    history.pushState(null, "", "/inbox?mode=live");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.locator(".inbox-footer").waitFor({ state: "attached" });
  const inboxResponse = page.waitForResponse((response) => isInboxRead(response.request()), { timeout: 5000 });
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await (await inboxResponse).finished();
  await page.locator("#homeRoot [data-inbox-row]").first().waitFor();
  const readsAfterUnmount = inboxReads;
  assert.ok(readsAfterUnmount > 0);
  sendNotice(12, "home_update");
  await page.clock.runFor(1000);
  assert.equal(inboxReads, readsAfterUnmount);
});

for (const [event, frame] of [
  ["day notice", { type: "notice", seq: 1, topic: "day", id: "2026-11-30", version: null }],
  ["reset", { type: "reset", epoch: "reset", seq: 1 }],
] as const) {
  test(`Home live ${event} reads the new Central day and review week`, async (t) => {
    const { promise: connected, resolve: connect } = Promise.withResolvers<WebSocketRoute>();
    const page = await openBentoHome(t, {
      width: 1440,
      height: 900,
      prepare: async (page) => {
        await page.clock.setSystemTime(new Date("2026-11-30T05:55:00Z"));
        await page.routeWebSocket("**/api/engine/live", connect);
      },
    });
    const socket = await connected;
    const read = (path: string) =>
      page.waitForRequest((request) => new URL(request.url()).pathname === path, { timeout: 5000 });
    const beforeMidnight = read("/api/engine/calendar/meetings");
    socket.send(JSON.stringify({ type: "hello", epoch: "test", seq: 0 }));
    const first = await beforeMidnight;
    assert.equal(new URL(first.url()).searchParams.get("from"), "2026-11-29");
    await (await first.response())?.finished();

    await page.clock.setSystemTime(new Date("2026-11-30T06:00:00Z"));
    const afterMidnight = Promise.all([read("/api/engine/calendar/meetings"), read("/api/engine/weekly-reviews")]);
    socket.send(JSON.stringify(frame));
    const [tours, deals] = await afterMidnight;
    const range = new URL(tours.url()).searchParams;
    assert.equal(range.get("from"), "2026-11-30");
    assert.equal(range.get("to"), "2026-11-30");
    assert.equal(new URL(deals.url()).searchParams.get("week_of"), "2026-11-30");
  });
}

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Home Bento tiles fill one unscrolled view with a clean top bar and no summary strip at ${width}x${height} in ${theme}`, async (t) => {
      const page = await openBentoHome(t, { width, height, theme });

      // 1. The top bar holds only the Central date and its calendar page, which opens Calendar.
      const utility = page.getByRole("region", { name: "Home actions" });
      assert.equal(await utility.getByRole("heading", { name: "Home", exact: true }).count(), 0);
      await utility.getByRole("heading", { name: /Monday, Nov 30/ }).waitFor();
      const calendar = utility.getByRole("link", { name: "Calendar, Nov 30", exact: true });
      assert.equal(await calendar.getAttribute("href"), "/calendar");
      assert.deepEqual(await calendar.locator("span").allTextContents(), ["Nov", "30"]);
      assert.deepEqual(await utility.getByRole("button").allTextContents(), []);
      assert.deepEqual(await utility.getByRole("link").allTextContents(), [await calendar.textContent()]);
      assert.equal(await page.getByText(/critical dates in next/i).count(), 0);
      assert.equal(await page.getByText(/new leads/i).count(), 0);
      assert.equal(await page.getByText(/Sweep/).count(), 0);
      assert.equal(await page.getByRole("link", { name: /Catch me up/ }).count(), 0);
      assert.equal(await page.getByRole("button", { name: "+ Add", exact: true }).count(), 0);
      // Covering the other partner moves from the top bar into the account menu's Workspace group.
      const menuCover = page
        .locator("#accountWorkspaceControls")
        .getByRole("button", { name: "Cover Dell", includeHidden: true });
      assert.equal(await menuCover.count(), 1);
      assert.equal(await utility.getByRole("button", { name: "Cover Dell" }).count(), 0);

      // 2. No summary strip: each tile's header carries its count.
      assert.equal(await page.getByRole("region", { name: "Home summary" }).count(), 0);

      // 3. The page never scrolls; the tiles meet flush inside the grid and none spills sideways.
      const fit = await page.evaluate(() => {
        const slot = document.getElementById("appMainSlot");
        const grid = document.querySelector(".home-bento-grid")?.getBoundingClientRect();
        const tiles = [...document.querySelectorAll(".home-bento-grid > .home-slice")].map((tile) => {
          const box = tile.getBoundingClientRect();
          return { label: tile.ariaLabel, bottom: box.bottom, widthFits: tile.scrollWidth <= tile.clientWidth + 1 };
        });
        return {
          page: document.documentElement.scrollHeight <= innerHeight + 1,
          slot: !slot || slot.scrollHeight <= slot.clientHeight + 1,
          gridBottom: grid?.bottom ?? Number.POSITIVE_INFINITY,
          tiles,
        };
      });
      assert.ok(fit.page && fit.slot, `Home scrolls: ${JSON.stringify(fit)}`);
      assert.ok(fit.gridBottom <= height, `the grid ends at ${fit.gridBottom}px, below the ${height}px view`);
      assert.deepEqual(
        fit.tiles.map((tile) => tile.label),
        ["Email", "Your Moves", "Today's Schedule", "Deal Board", "Lead Board"],
      );
      for (const tile of fit.tiles) {
        assert.ok(tile.widthFits, `${tile.label} has inner horizontal overflow`);
        assert.ok(tile.bottom <= fit.gridBottom + 1, `${tile.label} spills below the grid`);
      }

      // 4. Three equal columns; the schedule takes the top third of the last, above the two board snapshots.
      const box = async (name: string) =>
        (await page.getByRole("region", { name, exact: true }).boundingBox()) ?? assert.fail(`${name} is not drawn`);
      const [email, moves, schedule, deals, leads] = await Promise.all([
        box("Email"),
        box("Your Moves"),
        box("Today's Schedule"),
        box("Deal Board"),
        box("Lead Board"),
      ]);
      for (const column of [moves, schedule]) assert.ok(Math.abs(column.width - email.width) <= 2);
      assert.ok(Math.abs(moves.height - email.height) <= 1, "Email and Your Moves fill the full height");
      assert.ok(schedule.height <= email.height / 3 + 2, `schedule ${schedule.height} of ${email.height}`);
      assert.ok(deals.y >= schedule.y + schedule.height - 1 && leads.y >= deals.y + deals.height - 1);
      assert.equal(await page.getByRole("link", { name: /^Deal Board/ }).getAttribute("href"), "/deals");
      assert.equal(await page.getByRole("link", { name: /^Lead Board/ }).getAttribute("href"), "/leads");
      assert.equal(await page.getByRole("alert").count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });
  }
}

test("Critical dates join Your Moves as tagged rows that open their Calendar day", async (t) => {
  const emptyPage = await openBentoHome(t, { width: 1440, height: 900, dates: [] });
  assert.equal(await emptyPage.locator(".home-tag-date").count(), 0);
  assert.equal(await emptyPage.getByRole("button", { name: /critical dates/i }).count(), 0);

  const activePage = await openBentoHome(t, {
    width: 1440,
    height: 900,
    dates: [criticalDate(1, "2026-12-03"), criticalDate(2, "2026-12-09")],
  });
  const moves = activePage.getByRole("region", { name: "Your Moves", exact: true });
  const rows = moves.locator(".home-date-row");
  assert.equal(await rows.count(), 2);
  await expect(rows.first().locator(".home-tag")).toHaveText("Critical date");
  await rows
    .first()
    .getByText(/Example Deal 1/)
    .waitFor();
  assert.equal(await rows.first().getByRole("link").getAttribute("href"), "/calendar?day=2026-12-03");
  // The tag is part of the row, and a click anywhere on the row opens its day.
  await rows.nth(1).click({ position: { x: 12, y: 12 } });
  await activePage.waitForURL(/\/calendar\?day=2026-12-09/);
});

test("Waiting items sit in Your Moves with a Waiting tag and an inline Wake", async (t) => {
  const marks: Record<string, unknown>[] = [];
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    onMark: (body) => marks.push(body),
  });

  const moves = page.getByRole("region", { name: "Your Moves", exact: true });
  const rows = moves.locator("[data-inbox-row]").filter({ has: page.locator(".home-tag-waiting") });
  assert.equal(await rows.count(), 4);

  // Inline Wake button works immediately on a snoozed item without opening a modal.
  const snoozedRow = rows.filter({ hasText: "Send parking study to landlord" });
  await snoozedRow.getByRole("button", { name: "Wake", exact: true }).click();
  await snoozedRow.waitFor({ state: "detached" });
  assert.equal(marks.at(-1)?.action, "unsnooze");
  assert.equal(await rows.count(), 3);

  // Without waiting items no Waiting row is drawn.
  const emptyPage = await openBentoHome(t, { width: 1440, height: 900, waiting: [] });
  assert.equal(await emptyPage.locator(".home-tag-waiting").count(), 0);
});

test("Focus Modal opens with full scrollable list, filters, inline actions, live-refresh retention, and Escape close", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });

  // On a computer the Email column holds every email row and scrolls them itself; its header opens the Focus Modal.
  const emailTile = page.getByRole("region", { name: "Email", exact: true });
  assert.equal(await emailTile.locator("[data-inbox-row]").count(), 5);
  await emailTile.locator(".home-tile-title-btn").click();

  const dialog = page.getByRole("dialog", { name: "Action Queue" });
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute("aria-modal"), "true");
  // The window lists the column's emails; Dell's ask stays in Your Moves.
  assert.equal(await dialog.locator("[data-inbox-row]").count(), 5);

  // Section filter chips work inside the Focus Modal.
  await dialog.getByRole("button", { name: "Replies", exact: true }).click();
  assert.equal(await dialog.locator("[data-inbox-row]").count(), 2);
  await dialog.getByRole("button", { name: "Doc", exact: true }).click();
  assert.equal(await dialog.locator("[data-inbox-row]").count(), 3);
  await dialog.getByRole("button", { name: "All", exact: true }).click();
  assert.equal(await dialog.locator("[data-inbox-row]").count(), 5);

  // Returning to Home preserves the open draft.
  await dialog.getByRole("link", { name: "Send reply to Maya Example on tour times" }).click();
  await dialog.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = dialog.getByRole("textbox", { name: "Message", exact: true });
  await editor.fill("Unsaved edit survives refresh");
  await page.clock.fastForward(1000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await dialog.waitFor();
  assert.equal(await editor.inputValue(), "Unsaved edit survives refresh");

  // Escape closes Focus Modal.
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  // Your Moves Focus Modal has Late / Today / No date filters + folded >14d toggle.
  const movesTile = page.getByRole("region", { name: "Your Moves", exact: true });
  await movesTile.locator(".home-tile-title-btn").click();
  const movesDialog = page.getByRole("dialog", { name: "Your Moves" });
  await movesDialog.waitFor();
  await movesDialog.getByRole("button", { name: "Late", exact: true }).click();
  assert.equal(await movesDialog.locator("[data-inbox-row]").count(), 2);
  await movesDialog.getByRole("button", { name: "Today", exact: true }).click();
  assert.equal(await movesDialog.locator("[data-inbox-row]").count(), 2);
  await movesDialog.getByRole("button", { name: "No date", exact: true }).click();
  assert.equal(await movesDialog.locator("[data-inbox-row]").count(), 2);
  await movesDialog.getByRole("button", { name: "All", exact: true }).click();
  await movesDialog.getByRole("button", { name: /1 more than two weeks late/ }).click();
  await movesDialog.getByText("Follow up on older signage question").waitFor();
  await page.keyboard.press("Escape");
  await movesDialog.waitFor({ state: "hidden" });

  // Clicking a tile header title opens its Focus Modal, and clicking the backdrop closes it.
  await movesTile.getByRole("heading", { level: 2 }).getByRole("button").click();
  await movesDialog.waitFor();
  await page.mouse.click(5, 5);
  await movesDialog.waitFor({ state: "hidden" });
});

for (const theme of ["light", "dark"] as const) {
  test(`Mobile 390x844 in ${theme} stacks cleanly with 16px touch text, 44px targets, and zero horizontal overflow`, async (t) => {
    const page = await openBentoHome(t, { width: 390, height: 844, theme });
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    // Every column stacks into one reading column on mobile.
    const xs = await page
      .locator(".home-columns > .home-slice")
      .evaluateAll((nodes) => [...new Set(nodes.map((node) => Math.round(node.getBoundingClientRect().x)))]);
    assert.equal(xs.length, 1, `expected single column on mobile, got x positions: ${JSON.stringify(xs)}`);

    // Touch controls meet 44px touch targets: the calendar page, the shell's Quick add and both board snapshots.
    for (const control of [
      page.getByRole("region", { name: "Home actions" }).getByRole("link", { name: /^Calendar, / }),
      page.getByRole("button", { name: "Quick add", exact: true }),
      page.getByRole("link", { name: /^Deal Board/ }),
      page.getByRole("link", { name: /^Lead Board/ }),
    ]) {
      const box = await control.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44);
    }
  });
}

test("Your Moves rows carry category tags and a quiet Mark done, never a checkbox, on Home and in its Focus Modal", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });
  const movesTile = page.getByRole("region", { name: "Your Moves", exact: true });
  assert.equal(await page.locator(".home-columns").getByRole("checkbox").count(), 0);
  const tags = await movesTile.locator(".home-tag").allTextContents();
  assert.deepEqual([...new Set(tags)].sort(), ["From Dell", "Next step", "Overdue", "Waiting"]);
  const headingSize = (row: Locator) =>
    row.locator(".inbox-copy h3").evaluate((heading) => getComputedStyle(heading).fontSize);
  const tileRow = movesTile.locator("[data-inbox-row]", { hasText: "Call Dr. Lane with second tour times" });
  const tileHeading = await headingSize(tileRow);

  await movesTile.locator(".home-tile-title-btn").click();
  const dialog = page.getByRole("dialog", { name: "Your Moves" });
  await dialog.waitFor();
  assert.equal(await dialog.getByRole("checkbox").count(), 0);
  assert.equal(await headingSize(dialog.locator("[data-inbox-row]").first()), tileHeading);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  // A click on the row's tag opens the step, whose own Mark done saves the same completion.
  const other = movesTile.locator("[data-inbox-row]", { hasText: "Send revised counter terms to landlord broker" });
  await other.locator(".home-tag").click({ force: true });
  const detail = dialog.getByRole("region", { name: "Details for Send revised counter terms to landlord broker" });
  await detail.getByRole("button", { name: "Mark done", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  // Mark done is a quiet row action beside Snooze and Drop, and E on the row uses it.
  const ended = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === "/mcp" && request.postDataJSON()?.params?.name === "end-engine-home-step",
  );
  await tileRow.getByRole("link").focus();
  await page.keyboard.press("e");
  assert.equal((await ended).postDataJSON().params.arguments.resolution, "done");
});

test("Failed-save alerts and Retry/Dismiss stay visible and clickable inside an open Focus Modal", async (t) => {
  let failNext = true;
  let attempts = 0;
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    failMark: () => {
      attempts++;
      return failNext ? 500 : null;
    },
  });

  const emailTile = page.getByRole("region", { name: "Email", exact: true });
  await emailTile.locator(".home-tile-title-btn").click();
  const dialog = page.getByRole("dialog", { name: "Action Queue" });
  await dialog.waitFor();

  await dialog.locator(".home-focus-detail").getByRole("button", { name: "Snooze", exact: true }).click();
  const snoozeDialog = page.getByRole("dialog", { name: "Snooze cards" });
  await snoozeDialog.waitFor();
  await snoozeDialog.getByRole("button", { name: /^Tomorrow/ }).click();

  const alert = dialog.locator(".inbox-notice");
  await dialog.getByRole("alert").waitFor();
  const retry = alert.getByRole("button", { name: "Retry same request", exact: true });
  const dismiss = alert.getByRole("button", { name: "Dismiss and refresh", exact: true });
  await retry.waitFor();
  await dismiss.waitFor();

  const hitCheck = await retry.evaluate((button) => {
    const rect = button.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      insideNotice: Boolean(top?.closest(".inbox-notice")),
      topClass: top?.className ?? "",
      dismissDisabled:
        button.parentElement?.querySelector<HTMLButtonElement>("button:nth-of-type(2)")?.disabled ?? true,
    };
  });
  assert.equal(hitCheck.insideNotice, true, `Retry button covered by ${hitCheck.topClass}`);
  assert.equal(hitCheck.dismissDisabled, false, "Dismiss and refresh must be enabled inside Focus Modal");

  failNext = false;
  await retry.click();
  await retry.waitFor({ state: "detached" });
  assert.equal(await dialog.getByRole("alert").count(), 0);
  assert.equal(attempts, 2);

  failNext = true;
  await dialog.locator(".home-focus-detail").getByRole("button", { name: "Snooze", exact: true }).click();
  await snoozeDialog.waitFor();
  await snoozeDialog.getByRole("button", { name: /^Tomorrow/ }).click();
  await dialog.getByRole("alert").waitFor();
  await dismiss.click();
  await retry.waitFor({ state: "detached" });
  await alert.getByText(/Request dismissed/i).waitFor();
});

test("Clicking a Home preview item after filtering or unfolding keeps it visible in Focus Modal with Next", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });

  const queueTile = page.getByRole("region", { name: "Email", exact: true });
  await queueTile.locator(".home-tile-title-btn").click();
  const queueDialog = page.getByRole("dialog", { name: "Action Queue" });
  await queueDialog.waitFor();
  await queueDialog.getByRole("button", { name: "Replies", exact: true }).click();
  assert.equal(await queueDialog.locator("[data-inbox-row]").count(), 2);
  await page.keyboard.press("Escape");
  await queueDialog.waitFor({ state: "hidden" });

  await queueTile.getByRole("link", { name: "Confirm deal for Sam Example's intro email" }).click();
  await queueDialog.waitFor();
  const clickedRow = queueDialog.locator("[data-inbox-row]", {
    hasText: "Confirm deal for Sam Example's intro email",
  });
  await clickedRow.waitFor();
  assert.equal(await clickedRow.getAttribute("data-selected"), "true");
  const detail = queueDialog.getByRole("region", { name: "Details for Confirm deal for Sam Example's intro email" });
  await detail.waitFor();
  await detail.getByText(/^\d+ of 5$/).waitFor();
  await detail.getByRole("button", { name: "Next", exact: true }).click();
  await queueDialog.getByRole("region", { name: "Details for Step may be done: Send parking study" }).waitFor();
  await page.keyboard.press("Escape");
  await queueDialog.waitFor({ state: "hidden" });

  const movesTile = page.getByRole("region", { name: "Your Moves", exact: true });
  await movesTile.locator(".home-tile-title-btn").click();
  const movesDialog = page.getByRole("dialog", { name: "Your Moves" });
  await movesDialog.waitFor();
  await movesDialog.getByRole("button", { name: "Today", exact: true }).click();
  assert.equal(await movesDialog.locator("[data-inbox-row]").count(), 2);
  await page.keyboard.press("Escape");
  await movesDialog.waitFor({ state: "hidden" });

  await movesTile
    .getByRole("link", { name: "Review architect test-fit for Suite 300" })
    .click({ position: { x: 8, y: 8 } });
  await movesDialog.waitFor();
  const overdueRow = movesDialog.locator("[data-inbox-row]", {
    hasText: "Review architect test-fit for Suite 300",
  });
  await overdueRow.waitFor();
  assert.equal(await overdueRow.getAttribute("data-selected"), "true");
  await page.keyboard.press("Escape");
  await movesDialog.waitFor({ state: "hidden" });

  await movesTile.getByRole("button", { name: /1 more than two weeks late/ }).click();
  await movesTile
    .getByRole("link", { name: "Follow up on older signage question" })
    .click({ position: { x: 8, y: 8 } });
  await movesDialog.waitFor();
  const foldedRow = movesDialog.locator("[data-inbox-row]", {
    hasText: "Follow up on older signage question",
  });
  await foldedRow.waitFor();
  assert.equal(await foldedRow.getAttribute("data-selected"), "true");
  const foldedDetail = movesDialog.getByRole("region", { name: "Details for Follow up on older signage question" });
  await foldedDetail.waitFor();
  await foldedDetail.getByText(/^\d+ of 7$/).waitFor();
  await foldedDetail.getByRole("button", { name: "Next", exact: true }).waitFor();
});

test("Focus Modal traps Tab and Shift+Tab inside the dialog and restores focus on close", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });
  const trigger = page.getByRole("region", { name: "Your Moves", exact: true }).locator(".home-tile-title-btn");
  await trigger.click();

  const dialog = page.getByRole("dialog", { name: "Your Moves" });
  await dialog.waitFor();

  const closeButton = dialog.getByRole("button", { name: "Close focus window", exact: true });
  await closeButton.focus();
  await page.keyboard.press("Shift+Tab");
  const afterShiftTab = await page.evaluate(() => {
    const active = document.activeElement;
    const modal = document.querySelector(".home-focus-modal");
    return {
      insideModal: Boolean(active && modal?.contains(active)),
      tag: active?.tagName,
      text: active?.textContent?.trim(),
    };
  });
  assert.equal(afterShiftTab.insideModal, true, `Shift+Tab escaped modal to ${JSON.stringify(afterShiftTab)}`);

  await page.keyboard.press("Tab");
  const afterWrapTab = await page.evaluate(() => {
    const active = document.activeElement;
    const modal = document.querySelector(".home-focus-modal");
    return {
      insideModal: Boolean(active && modal?.contains(active)),
      ariaLabel: active?.getAttribute("aria-label"),
    };
  });
  assert.equal(afterWrapTab.insideModal, true, "Tab from last modal control must wrap inside modal");
  assert.equal(afterWrapTab.ariaLabel, "Close focus window");

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
});

test("Deal Board snapshot shows the board's real counts and the whole card opens Deals", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });
  const snapshot = page.getByRole("region", { name: "Deal Board", exact: true });
  assert.deepEqual(await snapshot.locator(".home-snapshot-count").allTextContents(), [
    "37 active",
    "4 need attention",
    "1 no next step",
    "1 parked",
  ]);
  // The full Deals Needing Attention list is no longer on Home.
  assert.equal(await page.getByRole("region", { name: "Deals Needing Attention" }).count(), 0);
  // The title link covers the card, so a click on a count opens Deals.
  const count = (await snapshot.locator(".home-snapshot-count").first().boundingBox()) ?? assert.fail("counts drawn");
  await page.mouse.click(count.x + 4, count.y + count.height / 2);
  await page.waitForURL((url) => url.pathname === "/deals");
});

test("Lead Board snapshot shows the Leads badges' counts and the whole card opens Leads", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });
  const snapshot = page.getByRole("region", { name: "Lead Board", exact: true });
  assert.deepEqual(await snapshot.locator(".home-snapshot-count").allTextContents(), [
    "9 new from email",
    "3 follow-ups late",
    "4 active outreach",
  ]);
  await snapshot.getByRole("heading", { name: "Lead Board" }).click();
  await page.waitForURL((url) => url.pathname === "/leads");
});

// The live channel's first hello rereads every Home tile.
async function rereadEveryTile(t: TestContext, prepare: (page: Page) => Promise<unknown>) {
  const { promise: connected, resolve: connect } = Promise.withResolvers<WebSocketRoute>();
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    prepare: async (page) => {
      await prepare(page);
      await page.routeWebSocket((url) => url.pathname === "/api/engine/live", connect);
    },
  });
  return { page, reread: async () => (await connected).send(JSON.stringify({ type: "hello", epoch: "test", seq: 0 })) };
}

test("A failed Lead Board refresh keeps the counts it had and says they may be out of date", async (t) => {
  let reads = 0;
  const { page, reread } = await rereadEveryTile(t, (page) =>
    page.route("**/api/engine/leads/counts", (route) =>
      ++reads === 1
        ? route.fulfill({
            json: { schema_version: "lead-counts.v1", new_from_email: 9, follow_ups_late: 3, outreach_active: 4 },
          })
        : route.fulfill({ status: 503, json: { error: "temporary_failure" } }),
    ),
  );
  const snapshot = page.getByRole("region", { name: "Lead Board", exact: true });
  const counts = snapshot.locator(".home-snapshot-count");
  await expect(counts).toHaveText(["9 new from email", "3 follow-ups late", "4 active outreach"]);
  await reread();
  await expect(snapshot.getByRole("status")).toHaveText("Counts may be out of date.");
  await expect(counts).toHaveText(["9 new from email", "3 follow-ups late", "4 active outreach"]);
});

test("A failed Deal Board refresh keeps its counts and says they may be out of date", async (t) => {
  let reads = 0;
  const { page, reread } = await rereadEveryTile(t, (page) =>
    page.route("**/mcp", (route) =>
      route.request().postDataJSON().params?.name === "deal-room-board" && ++reads > 1
        ? route.fulfill({ status: 503, json: { error: "temporary_failure" } })
        : route.fallback(),
    ),
  );
  const snapshot = page.getByRole("region", { name: "Deal Board", exact: true });
  const counts = snapshot.locator(".home-snapshot-count");
  await expect(counts).toHaveText(["37 active", "4 need attention", "1 no next step", "1 parked"]);
  await reread();
  await expect(snapshot.getByRole("status")).toHaveText("Counts may be out of date.");
  await expect(counts).toHaveText(["37 active", "4 need attention", "1 no next step", "1 parked"]);
});

test("A failed Monday review refresh keeps the Deal Board's active and parked counts", async (t) => {
  let reads = 0;
  const { page, reread } = await rereadEveryTile(t, (page) =>
    page.route("**/api/engine/weekly-reviews*", (route) =>
      ++reads === 1 ? route.fallback() : route.fulfill({ status: 503, json: { error: "temporary_failure" } }),
    ),
  );
  const snapshot = page.getByRole("region", { name: "Deal Board", exact: true });
  const counts = snapshot.locator(".home-snapshot-count");
  await expect(counts).toHaveText(["37 active", "4 need attention", "1 no next step", "1 parked"]);
  await reread();
  await expect(snapshot.getByRole("status")).toHaveText("Counts may be out of date.");
  await expect(counts).toHaveText(["37 active", "4 need attention", "1 no next step", "1 parked"]);
});

test("Lead Board snapshot says counts are unavailable rather than showing wrong numbers", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900, leadCounts: { schema_version: "lead-counts.v0" } });
  const snapshot = page.getByRole("region", { name: "Lead Board", exact: true });
  await expect(snapshot.locator(".home-tile-status")).toHaveText("Lead counts unavailable.");
  assert.equal(await snapshot.locator(".home-snapshot-count").count(), 0);
});

test("Home shows live deals while Monday review is pending and after it fails", async (t) => {
  const review = Promise.withResolvers<void>();
  t.after(() => review.resolve());
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    deals: [makeDeal(1, "Research", { next_step_required: true, open_actions: [] })],
    prepare: async (page) => {
      await page.route("**/api/engine/weekly-reviews*", async (route) => {
        await review.promise;
        await route.fulfill({ status: 500, json: { error: "temporary_failure" } });
      });
    },
  });
  const snapshot = page.getByRole("region", { name: "Deal Board", exact: true });
  const counts = snapshot.locator(".home-snapshot-count");
  await expect(counts).toHaveText(["1 need attention", "1 no next step"]);

  const response = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/engine/weekly-reviews",
  );
  review.resolve();
  assert.equal((await response).status(), 500);
  await expect(counts).toHaveText(["1 need attention", "1 no next step"]);
  await expect(snapshot.getByRole("status")).toHaveText("Active and parked counts unavailable.");
  await expect(page.getByText("Deals unavailable.", { exact: true })).toHaveCount(0);
});

test("Home reports deals unavailable when the board read fails", async (t) => {
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    prepare: async (page) => {
      await page.route("**/mcp", (route) =>
        route.request().postDataJSON().params?.name === "deal-room-board"
          ? route.fulfill({ status: 500, json: { error: "temporary_failure" } })
          : route.fallback(),
      );
    },
  });
  const snapshot = page.getByRole("region", { name: "Deal Board", exact: true });
  await expect(snapshot.locator(".home-tile-status")).toHaveText("Deals unavailable.");
});

test("Stacked 900px Focus Modal hides list while detail is open instead of rendering Back beside a split list", async (t) => {
  const page = await openBentoHome(t, { width: 900, height: 700 });
  const schedule = page.getByRole("region", { name: "Today's Schedule", exact: true });
  await schedule.locator(".home-tile-title-btn").click();
  const dialog = page.getByRole("dialog", { name: "Today's Schedule" });
  await dialog.waitFor();

  const meetingButton = dialog.getByRole("button", { name: /Weekly Pipeline Strategy Call/ });
  assert.equal(await meetingButton.isVisible(), true);
  await meetingButton.click();

  const back = dialog.getByRole("button", { name: "Back", exact: true });
  await back.waitFor();
  assert.equal(await dialog.locator(".home-focus-list").isVisible(), false);
  await back.click();
  assert.equal(await dialog.locator(".home-focus-list").isVisible(), true);
});

test("Schedule Focus Modal retains answered ended meetings after Outlook drops them, matching Schedule tile", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });
  let reads = 0;
  await page.route("**/api/engine/home/today", (route) => {
    reads++;
    const items =
      reads === 1
        ? [
            {
              key: "a1b2c3d4e5f60708",
              title: "Answered Morning Sync",
              start: "2026-11-30T15:00:00Z",
              end: "2026-11-30T15:30:00Z",
            },
            {
              key: "1122334455667788",
              title: "Afternoon Site Walk",
              start: "2026-11-30T18:00:00Z",
              end: "2026-11-30T18:30:00Z",
            },
          ]
        : [
            {
              key: "1122334455667788",
              title: "Afternoon Site Walk",
              start: "2026-11-30T18:00:00Z",
              end: "2026-11-30T18:30:00Z",
            },
          ];
    const follow_up_reviews =
      reads === 1
        ? [
            {
              key: "a1b2c3d4e5f60708",
              state: "needs_review",
              title: "Answered Morning Sync",
              start: "2026-11-30T15:00:00Z",
              end: "2026-11-30T15:30:00Z",
              prompt: "Did it happen?",
            },
          ]
        : [];
    return route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today,
        viewer: "joe",
        meetings: { state: "ready", observed_at: "2026-11-30T16:50:00Z", items, follow_up_reviews },
      },
    });
  });

  await page.clock.fastForward(1000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const scheduleTile = page.getByRole("region", { name: "Today's Schedule", exact: true });
  await scheduleTile.locator(".home-today-title", { hasText: "Answered Morning Sync" }).waitFor();
  await page.clock.fastForward(1000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await scheduleTile.locator(".home-today-title", { hasText: "Afternoon Site Walk" }).waitFor();
  await scheduleTile.locator(".home-today-title", { hasText: "Answered Morning Sync" }).waitFor();

  await scheduleTile.locator(".home-tile-title-btn").click();
  const dialog = page.getByRole("dialog", { name: "Today's Schedule" });
  await dialog.waitFor();
  await dialog.getByRole("button", { name: /Answered Morning Sync/ }).waitFor();
  await dialog.getByRole("button", { name: /Afternoon Site Walk/ }).waitFor();
});

test("Focus Modal traps Tab cleanly on read-only waiting cards with fieldset disabled controls", async (t) => {
  const snoozedSuggestion = {
    ...docSuggestionCard(35, "Send revised counter terms for Example Dental"),
    section: "snoozed",
    disposition: "snoozed",
    snoozed_until: "2026-12-02T14:00:00Z",
    returns_at: "2026-12-02T14:00:00Z",
    waiting_reason: "Snoozed",
    primary_action: null,
    tile: "waiting",
  };
  const page = await openBentoHome(t, { width: 1440, height: 900, waiting: [snoozedSuggestion] });

  // A snoozed email stays in the Email column and opens in its window.
  await page
    .getByRole("region", { name: "Email", exact: true })
    .getByRole("link", { name: "Send revised counter terms for Example Dental" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Action Queue" });
  await dialog.waitFor();

  const detail = dialog.locator(".home-focus-detail");
  await detail.locator("fieldset:disabled textarea").first().waitFor();
  await detail.locator("fieldset:disabled input").first().waitFor();
  const wakeButton = detail.getByRole("button", { name: "Wake", exact: true });
  await wakeButton.waitFor();

  const closeButton = dialog.getByRole("button", { name: "Close focus window", exact: true });
  await closeButton.focus();
  await page.keyboard.press("Shift+Tab");
  const afterShiftTab = await page.evaluate(() => {
    const active = document.activeElement;
    const modal = document.querySelector(".home-focus-modal");
    return {
      insideModal: Boolean(active && modal?.contains(active)),
      ariaLabel: active?.getAttribute("aria-label"),
      text: active?.textContent?.trim(),
      disabled: active instanceof HTMLElement ? active.matches(":disabled") : false,
    };
  });
  assert.equal(afterShiftTab.insideModal, true);
  assert.equal(afterShiftTab.disabled, false);
  assert.notEqual(
    afterShiftTab.ariaLabel,
    "Close focus window",
    "Shift+Tab from Close must land on the last enabled control rather than stalling on fieldset-disabled fields",
  );
  assert.equal(afterShiftTab.text, "Wake");

  await wakeButton.focus();
  await page.keyboard.press("Tab");
  const afterTab = await page.evaluate(() => {
    const active = document.activeElement;
    const modal = document.querySelector(".home-focus-modal");
    return {
      insideModal: Boolean(active && modal?.contains(active)),
      ariaLabel: active?.getAttribute("aria-label"),
      tag: active?.tagName,
    };
  });
  assert.equal(afterTab.insideModal, true, `Tab from Wake escaped modal to ${JSON.stringify(afterTab)}`);
  assert.equal(afterTab.ariaLabel, "Close focus window");
});

test("Focus Modal yields Tab to a nested modal dialog even when non-modal #homeDealRecord is open", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });

  const emailTile = page.getByRole("region", { name: "Email", exact: true });
  await emailTile.locator(".home-tile-title-btn").click();
  const dialog = page.getByRole("dialog", { name: "Action Queue" });
  await dialog.waitFor();

  const detail = dialog.locator(".home-focus-detail");
  await detail.getByRole("button", { name: "Open item", exact: true }).click();
  await page.locator("dialog#homeDealRecord[open]").waitFor();

  await detail.getByRole("button", { name: "Snooze", exact: true }).click();
  const snoozeDialog = page.getByRole("dialog", { name: "Snooze cards" });
  await snoozeDialog.waitFor();

  const dialogs = await page.evaluate(() =>
    Array.from(document.querySelectorAll("dialog[open]")).map((el) => ({
      id: el.id,
      modal: el.matches(":modal"),
    })),
  );
  assert.equal(dialogs.length, 2);
  assert.deepEqual(dialogs[0], { id: "homeDealRecord", modal: false });
  assert.equal(dialogs[1]?.modal, true);

  const beforeTab = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  assert.match(beforeTab, /^Tomorrow/);
  await page.keyboard.press("Tab");
  const afterTab = await page.evaluate(() => {
    const active = document.activeElement;
    const snooze = document.querySelector("dialog.inbox-snooze[open]");
    return {
      insideSnooze: Boolean(active && snooze?.contains(active)),
      text: active?.textContent?.trim() ?? "",
    };
  });
  assert.equal(afterTab.insideSnooze, true, "Tab must stay inside the nested Snooze modal dialog");
  assert.notEqual(afterTab.text, beforeTab, "Tab must advance inside Snooze instead of freezing on the first button");
});

test("Your Moves Focus Modal closes the open detail pane when filtering or folding hides it", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });

  const movesTile = page.getByRole("region", { name: "Your Moves", exact: true });
  await movesTile.locator(".home-tile-title-btn").click();
  const movesDialog = page.getByRole("dialog", { name: "Your Moves" });
  await movesDialog.waitFor();

  await movesDialog.getByRole("link", { name: "Review architect test-fit for Suite 300" }).click();
  const overdueDetail = movesDialog.getByRole("region", {
    name: "Details for Review architect test-fit for Suite 300",
  });
  await overdueDetail.waitFor();

  await movesDialog.getByRole("button", { name: "Late", exact: true }).click();
  await overdueDetail.waitFor();

  await movesDialog.getByRole("button", { name: "Today", exact: true }).click();
  assert.equal(await overdueDetail.count(), 0, "Switching MovesFilters must close a hidden open detail pane");

  await movesDialog.getByRole("button", { name: "All", exact: true }).click();
  await movesDialog.getByRole("button", { name: /1 more than two weeks late/ }).click();
  await movesDialog.getByRole("link", { name: "Follow up on older signage question" }).click();
  const foldedDetail = movesDialog.getByRole("region", {
    name: "Details for Follow up on older signage question",
  });
  await foldedDetail.waitFor();

  await movesDialog.getByRole("button", { name: "Hide >2w late", exact: true }).click();
  assert.equal(await foldedDetail.count(), 0, "Clicking Hide >2w late must close a hidden folded detail pane");
});
