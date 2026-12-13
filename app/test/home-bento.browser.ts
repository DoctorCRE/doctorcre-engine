import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page, Request, WebSocketRoute } from "playwright";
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
const leadCounts = {
  schema_version: "lead-counts.v1",
  new_from_email: 9,
  follow_ups_late: 3,
  outreach_active: 4,
  hot_leads: 7,
  engaged: 5,
  etl_sent: 2,
};
const leadSnapshot = ["7 Hot Leads", "5 Engaged", "2 ETL Sent"];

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
    page.getByRole("region", { name: "Your Moves", exact: true }).waitFor(),
    page.locator(".home-schedule").filter({ hasNotText: "Loading schedule…" }).waitFor({ state: "attached" }),
    page
      .locator('.home-snapshot[aria-label="Deal Board"]')
      .filter({ hasNotText: "Loading deals…" })
      .waitFor({ state: "attached" }),
    page
      .locator('.home-snapshot[aria-label="Lead Board"]')
      .filter({ hasNotText: "Loading leads…" })
      .waitFor({ state: "attached" }),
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
  page.setDefaultTimeout(5000);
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
      attention: { reason: "No next step" },
      next_step_required: true,
      open_actions: [],
    }),
    makeDeal(3, "Negotiation", { attention: { reason: "Counter step is overdue." } }),
    makeDeal(4, "Site Selection", {
      attention: { reason: "No next step" },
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
      json: options.leadCounts ?? leadCounts,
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
          disposition: woken?.snoozed_until ? "snoozed" : null,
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
  const leads = "/api/engine/leads/counts";
  const dates = "/api/engine/calendar/critical-dates";
  const tiles = [dashboard, meetings, tours, board, leads, dates];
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

  const email = page.getByRole("region", { name: "Your Moves", exact: true });
  await email.getByRole("button", { name: "Send reply on tour times" }).click();
  const dialog = page.locator(".home-focus-host .v2-pane");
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
    const refreshedDealsAndDates = Promise.all([dates, board].map(readResponse));
    sendNotice(2, "reply_draft");
    sendNotice(3, "reply_draft");
    sendNotice(4, "critical_date");
    await refreshedDealsAndDates;
    assert.deepEqual(reads.toSorted(), [dashboard, dates, board].sort());
  } finally {
    releaseRead();
  }
  await email.getByRole("button", { name: "Review revised availability" }).waitFor({ timeout: 5000 });
  assert.deepEqual(reads.toSorted(), [dashboard, dates, board, dashboard].sort());
  await expect(editor).toHaveValue("Unsaved reply");
  await expect(editor).toBeFocused();

  for (const [seq, topic, expected] of [
    [5, "deal", [dashboard, meetings, board, dates, tours, leads]],
    [6, "calendar_agenda", [dashboard, meetings]],
    [7, "tour_plan", [tours]],
    [8, "lead", [dashboard, leads, board]],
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
    .getByRole("button", { name: "Send updated tour plan" })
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
  const replayReads = [board, dates, tours].map(readResponse);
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
  test(`Home live ${event} reads the new Central day`, async (t) => {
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
    const afterMidnight = read("/api/engine/calendar/meetings");
    socket.send(JSON.stringify(frame));
    const range = new URL((await afterMidnight).url()).searchParams;
    assert.equal(range.get("from"), "2026-11-30");
    assert.equal(range.get("to"), "2026-11-30");
  });
}

test("Waiting expands only on request and wakes the exact selected move", async (t) => {
  const marks: Record<string, unknown>[] = [];
  const page = await openBentoHome(t, { width: 1440, height: 900, onMark: (body) => marks.push(body) });
  const moves = page.getByRole("region", { name: "Your Moves", exact: true });
  const waiting = moves.locator("details");
  const item = waiting.getByRole("button", { name: /^Deals .*Send parking study to landlord/ });
  await expect(item).toBeHidden();
  await waiting.locator("summary").click();
  await item.click();
  await page.locator(".home-focus-host").getByRole("button", { name: "Wake", exact: true }).click();
  await expect(item).toHaveCount(0);
  await expect(moves.getByRole("button", { name: /^Deals .*Send parking study to landlord/ })).toBeVisible();
  assert.equal(marks.at(-1)?.action, "unsnooze");
});

test("Failed-save alerts and Retry/Dismiss stay visible and clickable inside the phone sheet", async (t) => {
  let failNext = true;
  let attempts = 0;
  const page = await openBentoHome(t, {
    width: 390,
    height: 844,
    failMark: () => {
      attempts++;
      return failNext ? 500 : null;
    },
  });

  const title = "Send reply to Maya Example on tour times";
  await page.getByRole("button", { name: title }).click();
  const dialog = page.getByRole("dialog", { name: title, exact: true });
  await dialog.getByRole("button", { name: "Snooze", exact: true }).click();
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
  assert.equal(hitCheck.dismissDisabled, false, "Dismiss and refresh must be enabled inside the sheet");

  failNext = false;
  await retry.click();
  await retry.waitFor({ state: "detached" });
  assert.equal(await page.locator(".home-focus-host [role=alert]").count(), 0);
  assert.equal(attempts, 2);

  failNext = true;
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: title }).click();
  await dialog.getByRole("button", { name: "Snooze", exact: true }).click();
  await snoozeDialog.waitFor();
  await snoozeDialog.getByRole("button", { name: /^Tomorrow/ }).click();
  await dialog.getByRole("alert").waitFor();
  await dismiss.click();
  await retry.waitFor({ state: "detached" });
  await alert.getByText(/Request dismissed/i).waitFor();
});

test("Selected deal moves show stage, a distinct next step, and a clamped last contact", async (t) => {
  const firstTitle = "Review the tour plan";
  const nextTitle = "Call landlord";
  const last = "The landlord sent a revised floor plan and confirmed the second tour.";
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    reminders: [
      stepCard(1, firstTitle, { due_on: today, deal_id: id(101) }),
      stepCard(2, nextTitle, { due_on: "2026-12-01", deal_id: id(101) }),
    ],
    inbox: [],
    waiting: [],
    deals: [
      makeDeal(1, "Negotiation", {
        open_actions: [{ description: "  CALL LANDLORD  ", due_on: "2026-12-04" }],
        last_step: { summary: `Re: Fwd: ${last}`, occurred_at: "2026-11-27T02:00:00Z" },
      }),
    ],
    dates: [
      {
        id: id(301),
        deal_id: id(101),
        deal_name: "Example Deal 1",
        kind: "Due diligence ends",
        due_on: "2026-12-02",
        done: false,
      },
    ],
  });
  const pane = page.locator(".home-focus-host");
  const facts = pane.locator(".v2-pane-facts");
  const value = (label: string) => facts.getByText(label, { exact: true }).locator("+ dd");
  await expect(pane.getByRole("heading", { name: firstTitle })).toBeVisible();
  await expect(facts.locator("dt")).toHaveText(["Why now", "Due", "Stage", "Next step", "Last contact"]);
  await expect(value("Stage")).toHaveText("Negotiating");
  await expect(value("Next step")).toHaveText("CALL LANDLORD · Dec 4");
  await expect(value("Last contact")).toContainText(last);
  await expect(value("Last contact")).toHaveText(`${last} (recorded on Thursday)`);
  await expect(value("Last contact")).toHaveAttribute("data-clamp", "");
  await expect(value("Last contact")).toHaveCSS("-webkit-line-clamp", "2");

  const queue = page.getByRole("region", { name: "Your Moves" });
  await queue.getByRole("button", { name: /^Deals .*Call landlord/ }).click();
  await expect(value("Stage")).toHaveText("Negotiating");
  await expect(value("Next step")).toHaveCount(0);
  await expect(value("Last contact")).toContainText(last);

  await queue.getByRole("button", { name: /^Dates .*Due diligence ends/ }).click();
  await expect(value("Stage")).toHaveText("Negotiating");
  await expect(value("Next step")).toHaveText("CALL LANDLORD · Dec 4");
  await expect(value("Last contact")).toHaveAttribute("data-clamp", "");
  assert.equal(await page.locator("#appMainSlot").evaluate((el) => el.scrollHeight - el.clientHeight), 0);
});

const dealSnapshot = ["1 Negotiating", "1 Site Selection", "2 Closing Soon"];

test("Deal Board snapshot shows the board's real counts and each count links to Deals", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });
  const snapshot = page.getByRole("region", { name: "Deal Board", exact: true });
  // Research, Negotiation, Legal and Closing count; Prospects, parked deals and National Accounts do not.
  await expect(snapshot.locator("h2 .v2-count")).toHaveText("4");
  await expect(snapshot.locator(".home-snapshot-count")).toHaveText(dealSnapshot);
  // The full Deals Needing Attention list is no longer on Home.
  assert.equal(await page.getByRole("region", { name: "Deals Needing Attention" }).count(), 0);
  // A count is independently clickable.
  const count = (await snapshot.locator(".home-snapshot-count").first().boundingBox()) ?? assert.fail("counts drawn");
  await page.mouse.click(count.x + 4, count.y + count.height / 2);
  await page.waitForURL((url) => url.pathname === "/deals");
});

test("Lead Board snapshot shows funnel counts and clicking a metric opens Leads", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });
  const snapshot = page.getByRole("region", { name: "Lead Board", exact: true });
  const counts = snapshot.locator(".home-snapshot-count");
  await expect(counts).toHaveText(leadSnapshot);
  const count = (await counts.first().boundingBox()) ?? assert.fail("counts drawn");
  await page.mouse.click(count.x + 4, count.y + count.height / 2);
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
        ? route.fulfill({ json: leadCounts })
        : route.fulfill({ status: 503, json: { error: "temporary_failure" } }),
    ),
  );
  const snapshot = page.getByRole("region", { name: "Lead Board", exact: true });
  const counts = snapshot.locator(".home-snapshot-count");
  await expect(counts).toHaveText(leadSnapshot);
  await reread();
  await expect(snapshot.getByRole("status")).toHaveText("Counts may be out of date.");
  await expect(counts).toHaveText(leadSnapshot);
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
  await expect(snapshot.locator("h2 .v2-count")).toHaveText("4");
  await expect(counts).toHaveText(dealSnapshot);
  await reread();
  await expect(snapshot.getByRole("status")).toHaveText("Counts may be out of date.");
  await expect(snapshot.locator("h2 .v2-count")).toHaveText("4");
  await expect(counts).toHaveText(dealSnapshot);
});

test("Lead Board snapshot says counts are unavailable rather than showing wrong numbers", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900, leadCounts: { schema_version: "lead-counts.v0" } });
  const snapshot = page.getByRole("region", { name: "Lead Board", exact: true });
  await expect(snapshot.getByRole("status")).toHaveText("Lead counts unavailable.");
  assert.equal(await snapshot.locator(".home-snapshot-count").count(), 0);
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
  await expect(snapshot.getByRole("status")).toHaveText("Deals unavailable.");
});

test("Today’s Schedule retains answered ended meetings after Outlook drops them", async (t) => {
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
  await scheduleTile.locator(".v2-row-title", { hasText: "Answered Morning Sync" }).waitFor();
  await page.clock.fastForward(1000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await scheduleTile.locator(".v2-row-title", { hasText: "Afternoon Site Walk" }).waitFor();
  await scheduleTile.locator(".v2-row-title", { hasText: "Answered Morning Sync" }).waitFor();

  const answered = scheduleTile.locator("details").filter({ hasText: "Answered Morning Sync" });
  await expect(answered).toContainText("Ended");
  await expect(answered).toHaveAttribute("data-ended", "true");
});
