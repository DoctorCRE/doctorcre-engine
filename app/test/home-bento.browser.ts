import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";
import type { Page, Request, WebSocketRoute } from "playwright";
import { buildArtifact } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium, quietLiveSocket, returnToTab } from "./browser-harness.ts";
import { ownedFixtureServer } from "./fixture-probe.ts";

let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
let browser: Awaited<ReturnType<typeof chromium.launch>>;
before(async () => {
  const outDir = temporaryDirectory("home-bento-");
  await buildArtifact({ root: fileURLToPath(new URL("../", import.meta.url)), outDir });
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

const makeDeal = (n: number, phase: string | null, fields: Record<string, unknown> = {}) => ({
  id: id(100 + n),
  name: `Example Deal ${n}`,
  owner: "joe",
  phase,
  next: { text: "Call landlord", due: "2026-12-04" },
  last: null,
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
  meetings?: { title: string; start: string; end: string }[];
  reviews?: { key: string; title: string; start: string; end: string; state: "needs_review" }[];
  onMark?: (body: Record<string, unknown>) => void;
  failMark?: (body: Record<string, unknown>) => number | null;
  beforeDashboardResponse?: () => Promise<void> | undefined;
  prepare?: (page: Page) => Promise<void>;
};

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value));
}

const dashboard = "/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6";
const meetings = "/api/engine/home/today";
const tours = "/api/engine/calendar/meetings";
const board = "/api/engine/deals/home-context";
const dates = "/api/engine/calendar/critical-dates";
const tiles = [dashboard, meetings, tours, board, dates];
const ranked = "/api/engine/doc/work/ranked";
const quietMs = 2_000;

function tileRead(request: Request): string {
  const url = new URL(request.url());
  if (url.pathname === "/mcp") return request.postDataJSON()?.params?.name;
  return url.pathname === tours ? tours : url.pathname + url.search;
}

async function readResponse(page: Page, operation: string) {
  const request = await page.waitForRequest((request) => tileRead(request) === operation);
  const response = await request.response();
  assert.ok(response, operation);
  assert.ok(response.ok(), operation);
  assert.equal(await response.finished(), null, operation);
  return new URL(request.url());
}

function readTiles(page: Page, operations: readonly string[]) {
  const reads = operations.map((operation) => readResponse(page, operation));
  if (operations.includes(dashboard)) reads.push(readResponse(page, "/api/engine/home/held-steps"));
  return Promise.all(reads);
}

async function openBentoHome(t: TestContext, options: OpenOptions): Promise<Page> {
  const { page, close } = await browser.newRoutedPage({
    viewport: { width: options.width, height: options.height },
    timezoneId: "America/Chicago",
    ...(options.width <= 420 ? { hasTouch: true, isMobile: true } : {}),
  });
  t.after(close);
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
    makeDeal(1, "research"),
    makeDeal(2, "legal", { next: null }),
    makeDeal(3, "negotiation"),
    makeDeal(4, "site_selection", { next: null }),
    makeDeal(5, "due_diligence"),
    makeDeal(6, "closing"),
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

  const criticalDates = options.dates ?? [];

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
  await page.route(`**${board}`, (route) => route.fulfill({ json: { deals: dealRows } }));
  await page.route(`**${dashboard}`, async (route) => {
    const json = {
      ok: true,
      schema_version: "home-inbox.v6",
      home_mark_drop: true,
      home_proposal_drop: true,
      reminders: group(remindersState.filter((entry) => entry.section !== "done")),
      inbox: group(inboxState),
      waiting: group(waitingState),
    };
    await options.beforeDashboardResponse?.();
    await route.fulfill({ json });
  });
  await page.route("**/api/engine/home/held-steps", (route) =>
    route.fulfill({ json: { proposals: [], automatic_resolutions: [] } }),
  );
  await page.route(`**${meetings}`, (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today,
        viewer: "joe",
        meetings: {
          state: "ready",
          observed_at: "2026-11-30T16:50:00Z",
          items: meetingRows,
          follow_up_reviews: options.reviews ?? [],
        },
      },
    }),
  );
  await page.route(`**${dates}`, (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: criticalDates } }),
  );
  await page.route(`**${tours}*`, (route) =>
    route.fulfill({ json: { ok: true, schema_version: "calendar-meetings.v1", meetings: [], tours: [] } }),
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
    if (name === "read-home-inbox-v5") {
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
      const actionId = args.id ?? args.action_id;
      remindersState = remindersState.map((entry) =>
        entry.action_id === actionId
          ? {
              ...entry,
              section: "done",
              source_state: "done",
              action_version: 99,
              completed_at: "2026-11-30T17:00:00.000Z",
            }
          : entry,
      );
      payload = { ok: true, next_step_id: actionId, status: "done", change_id: 99 };
    }
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });

  await (options.prepare ?? quietLiveSocket)(page);
  const startup = readTiles(page, tiles);
  const response = await page.goto(`${server.origin}/?mode=live`, { waitUntil: "domcontentloaded" });
  assert.equal(response?.status(), 200);
  await startup;
  await page.locator("#homeRoot[data-home-ready]").getByRole("region", { name: "Your Moves", exact: true }).waitFor();
  const [firstMeeting] = meetingRows;
  assert.ok(firstMeeting);
  await page.locator(".home-schedule").getByText(firstMeeting.title, { exact: true }).waitFor({ state: "attached" });
  return page;
}

test("Home live notices refresh matching tiles and preserve an open draft until Home unmounts", async (t) => {
  const inbox = [replyDraftCard(11, "Send reply on tour times")];
  const plan = stepCard(100, "Check the first tour plan");
  const steps = [plan];
  const meeting = {
    title: "Example Dental Site Visit Prep",
    start: "2026-11-30T17:00:00Z",
    end: "2026-11-30T17:30:00Z",
  };
  const { promise: connected, resolve: connect } = Promise.withResolvers<WebSocketRoute>();
  const { promise: reconnected, resolve: reconnect } = Promise.withResolvers<WebSocketRoute>();
  const reads: string[] = [];
  const readPaths = () => [...reads].sort();
  let inboxReads = 0;
  let connections = 0;
  const { promise: snapshotTaken, resolve: confirmSnapshot } = Promise.withResolvers<void>();
  const { promise: holdRead, resolve: releaseRead } = Promise.withResolvers<void>();
  const { promise: heartbeat, resolve: beat } = Promise.withResolvers<void>();
  let holdNextDashboard = false;
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    inbox,
    reminders: steps,
    meetings: [meeting],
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
            if (message !== "ping") return;
            beat();
            socket.send("pong");
          });
          if (++connections === 1) connect(socket);
          else reconnect(socket);
        },
      );
      page.on("request", (request) => {
        const read = tileRead(request);
        if (tiles.includes(read)) reads.push(read);
        if (read === "read-home-inbox-v5") inboxReads++;
      });
    },
  });
  let socket = await connected;
  assert.deepEqual(readPaths(), [...tiles].sort());
  reads.length = 0;
  // A clean first hello only records the cursor; its heartbeat proves the tab handled it without reading.
  socket.send(JSON.stringify({ type: "hello", epoch: "test", seq: 0 }));
  await page.clock.runFor(30_000);
  await heartbeat;
  assert.deepEqual(readPaths(), []);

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
  const held = readTiles(page, [dashboard]);
  let queued: Promise<URL[]>;
  sendNotice(1, "reply_draft");
  await page.clock.runFor(quietMs);
  try {
    await snapshotTaken;
    inbox.push(replyDraftCard(101, "Review revised availability"));
    const refreshedDealsAndDates = readTiles(page, [dates, board]);
    sendNotice(2, "reply_draft");
    sendNotice(3, "reply_draft");
    sendNotice(4, "critical_date");
    await page.clock.runFor(quietMs);
    await refreshedDealsAndDates;
    assert.deepEqual(readPaths(), [dashboard, dates, board].sort());
    queued = readTiles(page, [dashboard]);
  } finally {
    releaseRead();
  }
  await Promise.all([held, queued]);
  await email.getByRole("button", { name: "Review revised availability" }).waitFor();
  assert.deepEqual(readPaths(), [dashboard, dates, board, dashboard].sort());
  await expect(editor).toHaveValue("Unsaved reply");
  await expect(editor).toBeFocused();

  for (const [seq, topic, expected] of [
    [5, "deal", [dashboard, meetings, board, dates, tours]],
    [6, "calendar_agenda", [dashboard, meetings]],
    [7, "tour_plan", [tours]],
    [8, "lead", [dashboard, board]],
  ] as const) {
    reads.length = 0;
    const responses = readTiles(page, expected);
    sendNotice(seq, topic);
    await page.clock.runFor(quietMs);
    await responses;
    assert.deepEqual(readPaths(), [...expected].sort(), topic);
  }
  await page.keyboard.press("Escape");
  steps.push(stepCard(102, "Send updated tour plan", { deal_id: id(102), context_label: "Example Ortho" }));
  reads.length = 0;
  const stepReads = readTiles(page, [dashboard, board]);
  sendNotice(10, "next_step");
  await page.clock.runFor(quietMs);
  await stepReads;
  await page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("button", { name: "Send updated tour plan" })
    .waitFor();

  reads.length = 0;
  await page.clock.runFor(61_000);
  assert.deepEqual(readPaths(), [], "a quiet minute reads no Home tiles");

  async function wakeHome(label: string, wake: () => Promise<void>) {
    await page.clock.runFor(1000);
    reads.length = 0;
    const planTitle = `Review the ${label} tour plan`;
    plan.title = planTitle;
    meeting.title = `Example Dental ${label} meeting`;
    const wakeReads = readTiles(page, [dashboard, meetings]);
    await wake();
    await wakeReads;
    // Home waits for the dashboard's separate held-steps read before applying the snapshot.
    await Promise.all([
      email.getByRole("button", { name: planTitle }).waitFor(),
      page.getByRole("list", { name: "Meetings", exact: true }).getByText(meeting.title, { exact: true }).waitFor(),
    ]);
  }

  await wakeHome("tab return", () => returnToTab(page));
  await wakeHome("window focus", () => page.evaluate(() => void window.dispatchEvent(new Event("focus"))));
  await wakeHome("reconnect", () =>
    page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
      window.dispatchEvent(new Event("offline"));
      Reflect.deleteProperty(navigator, "onLine");
      window.dispatchEvent(new Event("online"));
    }),
  );
  await expect.poll(() => connections).toBe(2);
  socket = await reconnected;
  assert.equal(new URL(socket.url()).searchParams.get("after"), "test:10");
  reads.length = 0;
  const replayReads = readTiles(page, tiles);
  sendNotice(11, "deal");
  socket.send(JSON.stringify({ type: "hello", epoch: "test", seq: 11 }));
  await page.clock.runFor(quietMs);
  await replayReads;

  await page.evaluate(() => {
    history.pushState(null, "", "/inbox?mode=live");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await page.locator(".inbox-footer").waitFor({ state: "attached" });
  steps.push(stepCard(103, "Confirm the inbox refresh"));
  const inboxResponse = readResponse(page, "read-home-inbox-v5");
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await inboxResponse;
  await page.locator("#homeRoot [data-inbox-row]").filter({ hasText: "Confirm the inbox refresh" }).waitFor();
  const readsAfterUnmount = inboxReads;
  assert.ok(readsAfterUnmount > 0);
  sendNotice(12, "home_update");
  await page.clock.runFor(quietMs);
  assert.equal(inboxReads, readsAfterUnmount);
});

async function openLiveBento(t: TestContext, options: Partial<OpenOptions> = {}) {
  const { promise: connected, resolve: connect } = Promise.withResolvers<WebSocketRoute>();
  const reads: string[] = [];
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    ...options,
    prepare: async (page) => {
      await page.routeWebSocket(
        (url) => url.pathname === "/api/engine/live",
        (socket) => {
          socket.onMessage((message) => {
            if (message === "ping") socket.send("pong");
          });
          connect(socket);
        },
      );
      page.on("request", (request) => reads.push(tileRead(request)));
      await options.prepare?.(page);
    },
  });
  const socket = await connected;
  socket.send(JSON.stringify({ type: "hello", epoch: "test", seq: 0 }));
  await page.clock.runFor(quietMs);
  const notice = (seq: number, topic: string, record: string) =>
    socket.send(JSON.stringify({ type: "notice", seq, topic, id: record, version: seq }));
  const count = (read: string) => reads.filter((entry) => entry === read).length;
  return { page, reads, notice, count, moves: page.getByRole("region", { name: "Your Moves", exact: true }) };
}

test("Home gathers a burst of live notices into one read per tile and shows the new records", async (t) => {
  const inbox = [replyDraftCard(11, "Send reply on tour times")];
  const { page, reads, notice, count, moves } = await openLiveBento(t, { inbox });
  reads.length = 0;
  inbox.push(replyDraftCard(102, "Review the brand-new draft"));
  for (const [seq, topic, record] of [
    [1, "reply_draft", id(102)],
    [2, "proposal", id(103)],
    [3, "home_update", id(104)],
    [4, "activity", id(105)],
    [5, "next_step", id(106)],
  ] as const)
    notice(seq, topic, record);
  await page.clock.runFor(quietMs - 1);
  assert.equal(count(dashboard), 0, "the burst waits for its quiet window");
  const gathered = readTiles(page, [dashboard, board]);
  await page.clock.runFor(1);
  await gathered;
  await moves.getByRole("button", { name: "Review the brand-new draft" }).waitFor();
  await page.clock.runFor(quietMs);
  assert.equal(count(dashboard), 1, "five notices read the dashboard once");
  assert.equal(count(board), 1, "five notices read the deals once");
});

test("Home skips the echo of its own save but still reads a notice from the other partner", async (t) => {
  const inbox = [replyDraftCard(11, "Send reply on tour times")];
  const { promise: markSent, resolve: sendMark } = Promise.withResolvers<void>();
  const { promise: markHeld, resolve: releaseMark } = Promise.withResolvers<void>();
  const { page, reads, notice, count, moves } = await openLiveBento(t, {
    inbox,
    prepare: async (page) => {
      await page.route(
        (url) => url.pathname === "/api/engine/home/marks" || url.pathname === "/mcp",
        async (route) => {
          const request = route.request();
          if (request.url().endsWith("/mcp") && request.postDataJSON()?.params?.name !== "save-engine-home-mark")
            return route.fallback();
          sendMark();
          await markHeld;
          await route.fallback();
        },
      );
    },
  });
  const title = "Send reply on tour times";
  await moves.getByRole("button", { name: title }).click();
  await page.locator(".home-focus-host .v2-pane").getByRole("button", { name: "Snooze", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Snooze cards" })
    .getByRole("button", { name: /^Tomorrow/ })
    .click();
  await markSent;
  reads.length = 0;
  notice(1, "home_mark", `reply_draft:${id(11)}`);
  await page.clock.runFor(100);
  const ownReadback = readTiles(page, [dashboard]);
  releaseMark();
  await ownReadback;
  await page.clock.runFor(quietMs);
  assert.equal(count(dashboard), 1, "the save's own readback already shows its echo");

  inbox.push(replyDraftCard(107, "Dell's brand-new draft"));
  const remote = readTiles(page, [dashboard]);
  notice(2, "reply_draft", id(107));
  await page.clock.runFor(quietMs);
  await remote;
  await moves.getByRole("button", { name: "Dell's brand-new draft" }).waitFor();
  assert.equal(count(dashboard), 2);
});

test("a ranked desk read in flight earns one trailing read for the notices heard during it", async (t) => {
  let reason = "Ranked on open";
  let gate: Promise<void> | undefined;
  const { promise: heldStarted, resolve: startHeld } = Promise.withResolvers<void>();
  const { promise: held, resolve: releaseHeld } = Promise.withResolvers<void>();
  const { page, reads, notice, count, moves } = await openLiveBento(t, {
    prepare: async (page) => {
      await page.route("**/api/engine/doc/work/ready", (route) => route.fulfill({ json: { items: [] } }));
      await page.route(`**${ranked}`, async (route) => {
        const rank_reason = reason;
        const wait = gate;
        gate = undefined;
        if (wait) {
          startHeld();
          await wait;
        }
        await route.fulfill({
          json: {
            items: [
              {
                kind: "follow_up",
                record: { ref: { kind: "attention_item", id: id(1) }, label: "Call Dr. Lane", href: "/" },
                rank_reason,
              },
            ],
            unavailable_sources: [],
          },
        });
      });
    },
  });
  await moves.locator(".home-rank-reason", { hasText: "Ranked on open" }).first().waitFor();
  reads.length = 0;
  reason = "Ranked by the first read";
  gate = held;
  notice(1, "proposal", id(201));
  await page.clock.runFor(quietMs);
  await heldStarted;
  reason = "Ranked after every notice";
  notice(2, "proposal", id(202));
  notice(3, "reply_draft", id(203));
  notice(4, "home_mark", `proposal:${id(204)}`);
  await page.clock.runFor(quietMs);
  assert.equal(count(ranked), 1, "no second ranked read overlaps the one in flight");
  const trailing = readResponse(page, ranked);
  releaseHeld();
  await trailing;
  await moves.locator(".home-rank-reason", { hasText: "Ranked after every notice" }).first().waitFor();
  await page.clock.runFor(quietMs);
  assert.equal(count(ranked), 2, "three notices during the read earn exactly one more");
  await expect(moves.locator(".home-rank-reason", { hasText: "Ranked by the first read" })).toHaveCount(0);
});

test("a notice heard during Home's first dashboard read earns one trailing read", async (t) => {
  const { promise: connected, resolve: connect } = Promise.withResolvers<WebSocketRoute>();
  let opening: Page | undefined;
  let dashboardReads = 0;
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    prepare: async (page) => {
      opening = page;
      await page.routeWebSocket((url) => url.pathname === "/api/engine/live", connect);
    },
    beforeDashboardResponse: async () => {
      dashboardReads += 1;
      if (dashboardReads > 1) return;
      const socket = await connected;
      socket.send(JSON.stringify({ type: "hello", epoch: "test", seq: 0 }));
      socket.send(JSON.stringify({ type: "notice", seq: 1, topic: "home_update", id: id(301), version: 1 }));
      await opening?.clock.runFor(quietMs);
    },
  });
  await expect.poll(() => dashboardReads).toBe(2);
  await page.clock.runFor(quietMs);
  assert.equal(dashboardReads, 2, "one notice earns exactly one more read");
});

test("a new day reads every Home tile once", async (t) => {
  const { page, reads, notice, count } = await openLiveBento(t, {
    prepare: async (page) => {
      await page.route("**/api/engine/doc/work/ready", (route) => route.fulfill({ json: { items: [] } }));
      await page.route(`**${ranked}`, (route) => route.fulfill({ json: { items: [], unavailable_sources: [] } }));
    },
  });
  const everyTile = [...tiles, ranked];
  reads.length = 0;
  const responses = readTiles(page, everyTile);
  notice(1, "day", today);
  await responses;
  await page.clock.runFor(quietMs);
  for (const tile of everyTile) assert.equal(count(tile), 1, tile);
});

for (const [event, frame] of [
  ["day notice", { type: "notice", seq: 1, topic: "day", id: "2026-11-30", version: null }],
  ["reset", { type: "reset", epoch: "reset", seq: 1 }],
] as const) {
  test(`Home live ${event} reads the new Central day`, async (t) => {
    const { promise: connected, resolve: connect } = Promise.withResolvers<WebSocketRoute>();
    let first: URL | undefined;
    const page = await openBentoHome(t, {
      width: 1440,
      height: 900,
      meetings: [
        { title: "Evening call", start: "2026-11-30T05:00:00Z", end: "2026-11-30T05:30:00Z" },
        { title: "Weekly Pipeline Strategy Call", start: "2026-11-30T16:00:00Z", end: "2026-11-30T16:45:00Z" },
      ],
      prepare: async (page) => {
        await page.clock.setSystemTime(new Date("2026-11-30T05:55:00Z"));
        await page.routeWebSocket("**/api/engine/live", connect);
        page.on("request", (request) => {
          const url = new URL(request.url());
          if (url.pathname === tours) first ??= url;
        });
      },
    });
    const socket = await connected;
    socket.send(JSON.stringify({ type: "hello", epoch: "test", seq: 0 }));
    assert.equal(first?.searchParams.get("from"), "2026-11-29");

    await page.clock.setSystemTime(new Date("2026-11-30T06:00:00Z"));
    const afterMidnight = readResponse(page, tours);
    socket.send(JSON.stringify(frame));
    const range = (await afterMidnight).searchParams;
    await page
      .getByRole("list", { name: "Meetings", exact: true })
      .getByText("Weekly Pipeline Strategy Call")
      .waitFor();
    assert.equal(range.get("from"), "2026-11-30");
    assert.equal(range.get("to"), "2026-11-30");
  });
}

test("Snoozed moves stay off Your Moves with no Waiting dropdown", async (t) => {
  const page = await openBentoHome(t, { width: 1440, height: 900 });
  const moves = page.getByRole("region", { name: "Your Moves", exact: true });
  await moves.locator("[data-inbox-row]").first().waitFor();
  assert.equal(await moves.locator("details").count(), 0);
  await expect(moves.getByRole("button", { name: /Send parking study to landlord/ })).toHaveCount(0);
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
  await alert.getByText("Dismissed. Refresh before doing anything else.").waitFor();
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
      makeDeal(1, "negotiation", {
        next: { text: "CALL LANDLORD", due: "2026-12-04" },
        last: { text: `Re: Fwd: ${last}`, day: "2026-11-26" },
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
  const metadata = pane.locator(".home-focus-meta");
  const value = (label: string) =>
    (label === "Stage" ? metadata : facts).getByText(label, { exact: true }).locator("+ dd");
  await expect(pane.getByRole("heading", { name: firstTitle })).toBeVisible();
  await expect(facts.locator("dt")).toHaveText(["Why now", "Next step", "Last contact"]);
  await expect(value("Stage")).toHaveText("Negotiating");
  await expect(value("Next step")).toHaveText("CALL LANDLORD · Dec 4");
  await expect(value("Last contact")).toContainText(last);
  await expect(value("Last contact")).toHaveText(`${last} (recorded on Thursday)`);
  await expect(value("Last contact")).toHaveAttribute("data-clamp", "");
  await expect(value("Last contact")).toHaveCSS("-webkit-line-clamp", "2");

  const switcher = pane.locator(".home-group-switcher");
  await expect(switcher).toBeVisible();
  await switcher.getByRole("button", { name: /Call landlord/ }).click();
  await expect(value("Stage")).toHaveText("Negotiating");
  await expect(value("Next step")).toHaveCount(0);
  await expect(value("Last contact")).toContainText(last);

  await switcher.getByRole("button", { name: /Due diligence ends/ }).click();
  await expect(value("Stage")).toHaveText("Negotiating");
  await expect(value("Next step")).toHaveText("CALL LANDLORD · Dec 4");
  await expect(value("Last contact")).toHaveAttribute("data-clamp", "");
  assert.equal(await page.locator("#appMainSlot").evaluate((el) => el.scrollHeight - el.clientHeight), 0);
});

test("Move context and the meeting review deal choice share one small deals read", async (t) => {
  const review = {
    key: "0123456789abcdef",
    title: "Example Morning Sync",
    start: "2026-11-30T15:00:00Z",
    end: "2026-11-30T15:30:00Z",
    state: "needs_review" as const,
  };
  const reads: string[] = [];
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    reminders: [stepCard(1, "Review the tour plan", { due_on: today, deal_id: id(101) })],
    inbox: [],
    waiting: [],
    reviews: [review],
    deals: [
      makeDeal(1, "negotiation"),
      makeDeal(2, "research", { name: "Example Deal B", owner: "dell" }),
      makeDeal(3, null, { name: "Example National Deal" }),
    ],
    prepare: async (page) => {
      page.on("request", (request) => {
        const read = tileRead(request);
        if (read === board || read === "deal-room-board") reads.push(read);
      });
      await quietLiveSocket(page);
    },
  });
  const pane = page.locator(".home-focus-host");
  await expect(pane.locator(".home-focus-meta").getByText("Stage", { exact: true }).locator("+ dd")).toHaveText(
    "Negotiating",
  );
  await page
    .getByRole("region", { name: "Your Moves", exact: true })
    .locator(".home-move-row", { hasText: `Review ${review.title}` })
    .click();
  const question = page.locator(`[data-review="${review.key}"]`);
  const open = question.locator("[data-review-open]");
  if ((await open.getAttribute("aria-expanded")) !== "true") await open.click();
  await expect(question.getByLabel("Deal").locator("option")).toHaveText([
    "Choose a deal",
    "Example Deal 1",
    "Example National Deal",
    "Example Deal B",
  ]);
  assert.deepEqual(reads, [board]);
});

test("Today’s Schedule retains answered ended meetings after Outlook drops them", async (t) => {
  const plan = stepCard(1, "Review today’s schedule");
  const page = await openBentoHome(t, { width: 1440, height: 900, reminders: [plan] });
  const scheduleTile = page.getByRole("region", { name: "Today's Schedule", exact: true });
  const sync = {
    key: "a1b2c3d4e5f60708",
    title: "Answered Morning Sync",
    start: "2026-11-30T15:00:00Z",
    end: "2026-11-30T15:30:00Z",
  };
  const walk = {
    key: "1122334455667788",
    title: "Afternoon Site Walk",
    start: "2026-11-30T18:00:00Z",
    end: "2026-11-30T18:30:00Z",
  };
  const review = { ...sync, state: "needs_review", prompt: "Did it happen?" };

  async function refreshSchedule(title: string, items: (typeof walk)[], follow_up_reviews: (typeof review)[]) {
    await page.clock.fastForward(1000);
    plan.title = title;
    await page.route(
      `**${meetings}`,
      (route) =>
        route.fulfill({
          json: {
            ok: true,
            schema_version: "home-today.v1",
            today,
            viewer: "joe",
            meetings: { state: "ready", observed_at: "2026-11-30T16:50:00Z", items, follow_up_reviews },
          },
        }),
      { times: 1 },
    );
    const refreshed = readTiles(page, [dashboard, meetings]);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await refreshed;
    await page.getByRole("button", { name: title }).waitFor();
  }

  await refreshSchedule("Confirm the site walk", [sync, { ...walk, title: "Tentative Site Walk" }], [review]);
  await scheduleTile.getByText("Answered Morning Sync", { exact: true }).waitFor();
  await scheduleTile.getByText("Tentative Site Walk", { exact: true }).waitFor();
  await refreshSchedule("Prepare the site walk", [walk], []);
  await scheduleTile.getByText("Afternoon Site Walk", { exact: true }).waitFor();
  await scheduleTile.getByText("Answered Morning Sync", { exact: true }).waitFor();

  const answered = scheduleTile.locator(".home-schedule-chip").filter({ hasText: "Answered Morning Sync" });
  await expect(answered).toHaveAttribute("data-ended", "true");
});

test("Home groups repeated rows by deal and thread, switches in pane, and advances within the group", async (t) => {
  const dealA = id(201);
  const dealB = id(202);
  const reminders = [
    stepCard(210, "Send revised counter terms", {
      deal_id: dealA,
      context_label: "Oak Ridge Dental",
      due_on: "2026-11-28",
      days_late: 2,
    }),
    stepCard(211, "Confirm lease signage criteria", {
      deal_id: dealA,
      context_label: "Oak Ridge Dental",
      due_on: today,
    }),
    stepCard(212, "Call solo client", {
      deal_id: dealB,
      context_label: "Cedar Park Vet",
      due_on: today,
    }),
  ];
  const inbox = [
    {
      ...replyDraftCard(213, "Reply on Oak Ridge TI allowance"),
      display_deal: { id: dealA, name: "Oak Ridge Dental" },
      context_label: "Oak Ridge Dental",
    },
    {
      ...docSuggestionCard(214, "Review floor plan inquiry"),
      source_activity: {
        kind: "email",
        id: id(714),
        sender: "broker@example.test",
        subject: "Re: Harbor Suite Floor Plan",
      },
    },
    {
      ...docSuggestionCard(215, "Follow up on floor plan"),
      source_activity: {
        kind: "email",
        id: id(715),
        sender: "broker@example.test",
        subject: "Harbor Suite Floor Plan",
      },
    },
  ];
  const page = await openBentoHome(t, {
    width: 1440,
    height: 900,
    reminders,
    inbox,
    waiting: [],
    deals: [
      makeDeal(1, "negotiation", { id: dealA, name: "Oak Ridge Dental" }),
      makeDeal(2, "research", { id: dealB, name: "Cedar Park Vet" }),
    ],
  });

  const queue = page.getByRole("region", { name: "Your Moves", exact: true });
  const pane = page.locator(".home-focus-host");

  // Counts match rendered bundled rows per tab (All: 1 dealA + 1 dealB + 1 thread = 3; Email: 1 dealA + 1 thread = 2; Tasks: 1 dealA + 1 dealB = 2)
  const filters = queue.getByRole("group", { name: "Filter Your Moves" });
  await expect(filters.getByRole("button", { name: /^All\b/ })).toContainText("3");
  await expect(filters.getByRole("button", { name: /^Email\b/ })).toContainText("2");
  await expect(filters.getByRole("button", { name: /^Tasks\b/ })).toContainText("2");

  // 3 Oak Ridge rows collapse to 1 row in Overdue with count badge; 2 thread rows collapse to 1; solo deal has no count badge
  const oakRow = queue.locator("[data-move-group]").filter({ hasText: "Oak Ridge Dental" });
  await expect(oakRow).toHaveCount(1);
  await expect(oakRow.locator(".home-group-count")).toHaveText("3 waiting");
  const overdueSection = queue
    .locator(".home-move-group")
    .filter({ has: page.getByRole("heading", { name: /^Overdue/ }) });
  await expect(overdueSection.getByRole("heading", { name: "Overdue 1" })).toBeVisible();
  await expect(overdueSection.locator(".home-move-row")).toHaveCount(1);
  const todaySection = queue.locator(".home-move-group").filter({ has: page.getByRole("heading", { name: /^Today/ }) });
  await expect(todaySection.getByRole("heading", { name: "Today 2" })).toBeVisible();

  const threadRow = queue.locator("[data-move-group]").filter({ hasText: "Review floor plan inquiry" });
  await expect(threadRow).toHaveCount(1);
  await expect(threadRow.locator(".home-group-count")).toHaveText("2 waiting");

  const soloRow = queue.locator(".home-move-row", { hasText: "Call solo client" });
  await expect(soloRow).toHaveCount(1);
  await expect(soloRow.locator(".home-group-count")).toHaveCount(0);

  // Reading pane switcher shows all 3 waiting items on Oak Ridge Dental
  const switcher = pane.locator(".home-group-switcher");
  await expect(switcher).toBeVisible();
  await expect(switcher).toContainText("3 waiting on Oak Ridge Dental");
  await expect(switcher.locator(".home-group-switcher-item")).toHaveCount(3);
  await expect(pane.locator(".v2-pane-title")).toHaveText("Send revised counter terms");

  // Clicking second item in switcher changes detail pane in place and keeps Oak Ridge row selected
  await switcher.getByRole("button", { name: /Confirm lease signage criteria/ }).click();
  await expect(pane.locator(".v2-pane-title")).toHaveText("Confirm lease signage criteria");
  await expect(oakRow.locator(".home-move-row")).toHaveAttribute("aria-pressed", "true");
  await expect(switcher.getByRole("button", { name: /Confirm lease signage criteria/ })).toHaveAttribute(
    "aria-current",
    "true",
  );

  // Completing the active item advances to the next remaining item in the same group (not another deal)
  await pane.getByRole("button", { name: "Mark done", exact: true }).click();
  await expect(oakRow.locator(".home-group-count")).toHaveText("2 waiting");
  await expect(switcher).toContainText("2 waiting on Oak Ridge Dental");
  await expect(pane.locator(".v2-pane-title")).toHaveText("Reply on Oak Ridge TI allowance");

  // Filter tab scoping: Tasks shows only the 1 remaining Oak Ridge task (no count badge since singleton) + Cedar Park
  await filters.getByRole("button", { name: /^Tasks\b/ }).click();
  await expect(
    queue.locator(".home-move-row", { hasText: "Send revised counter terms" }).locator(".home-group-count"),
  ).toHaveCount(0);
  await expect(queue.locator(".home-move-row", { hasText: "Call solo client" })).toHaveCount(1);
});

test("Home error boundary catches a render error and renders recovery UI", async (t) => {
  const { page, close } = await browser.newRoutedPage({
    viewport: { width: 1440, height: 900 },
    timezoneId: "America/Chicago",
  });
  t.after(close);
  await quietLiveSocket(page);
  await page.addInitScript(() => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ theme: "dark", walkthroughSeen: { joe: true } }),
    );
    const descriptor = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, "format");
    if (descriptor?.get) {
      const originalGet = descriptor.get;
      Object.defineProperty(Intl.DateTimeFormat.prototype, "format", {
        configurable: true,
        get() {
          const fn = originalGet.call(this);
          return (date?: Date | number) => {
            if (document.getElementById("homeRoot") && new Error().stack?.includes("ui-inbox")) {
              throw new Error("Synthetic Home render crash");
            }
            return fn(date);
          };
        },
      });
    }
  });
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
  await page.route(`**${dashboard}`, (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-inbox.v6",
        home_mark_drop: true,
        home_proposal_drop: true,
        reminders: group([stepCard(220, "Trigger crash step", { due_on: today })]),
        inbox: group([]),
        waiting: group([]),
      },
    }),
  );
  await page.route("**/api/engine/home/held-steps", (route) =>
    route.fulfill({ json: { proposals: [], automatic_resolutions: [] } }),
  );
  await page.route(`**${meetings}`, (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today,
        viewer: "joe",
        meetings: { state: "ready", observed_at: "2026-11-30T16:50:00Z", items: [], follow_up_reviews: [] },
      },
    }),
  );
  await page.route(`**${dates}`, (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [] } }),
  );
  await page.route(`**${tours}*`, (route) =>
    route.fulfill({ json: { ok: true, schema_version: "calendar-meetings.v1", meetings: [], tours: [] } }),
  );
  await page.route(`**${board}`, (route) => route.fulfill({ json: { deals: [] } }));
  await page.goto(`${server.origin}/?mode=live`, { waitUntil: "domcontentloaded" });
  const alert = page.locator('#homeRoot [role="alert"]');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("Something went wrong loading this section.");
  await expect(alert.getByRole("button", { name: "Reload", exact: true })).toBeVisible();
});
