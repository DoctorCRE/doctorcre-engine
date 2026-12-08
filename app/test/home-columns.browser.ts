import assert from "node:assert/strict";
import { join } from "node:path";
import test, { before, type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer } from "./fixture-probe.ts";
import {
  stepItemProgressFixture,
  verifyStepEnded,
  verifyStepItemLayout,
  verifyStepItemSaves,
} from "./step-item-progress-fixture.ts";

let fixtureRoot: string;
before(async () => {
  const outDir = temporaryDirectory("home-columns-");
  await buildArtifact({ root: process.cwd(), outDir });
  fixtureRoot = join(outDir, "site");
});

const today = "2026-11-25";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const card = (n: number, title: string, fields: Record<string, unknown> = {}) => ({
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
// Ten active Local Deals across the stages, plus a Prospect, a parked deal, a closed deal and a National Account.
const stagedDeals = [
  ...["Research", "Site selection", "Site selection", "Negotiation", "Negotiation", "Negotiation"],
  ...["Legal", "Diligence", "Closing", "Closing"],
  "On Deck",
].map((phase, n) => deal(10 + n, phase));
stagedDeals.push(
  deal(30, "Negotiation", { operating_state: "parked" }),
  deal(31, "Closed"),
  deal(32, "Legal", { workspace_kind: "national_account" }),
);
const criticalDate = (n: number, due_on: string) => ({
  id: id(300 + n),
  deal_id: id(101),
  deal_name: "Example Deal 1",
  owner: "joe",
  kind: "Due diligence ends",
  due_on,
  done: false,
});
type DateRow = ReturnType<typeof criticalDate> & { status?: "proposed" | "confirmed" };
const comingUpDates = [criticalDate(1, "2026-11-27"), criticalDate(2, today), criticalDate(3, "2026-12-10")];
const sampleMeeting = { title: "Sample site visit", start: "2026-11-25T20:00:00Z", end: "2026-11-25T21:00:00Z" };

// Names of any Leads board or Quiet list read Home makes.
const leadReads: string[] = [];

async function openHome(
  t: TestContext,
  width: number,
  height: number,
  tours: unknown[] = [],
  dates: DateRow[] = comingUpDates,
  home: typeof dashboard = dashboard,
  leadCounts: unknown = { schema_version: "lead-counts.v1", new_from_email: 2, follow_ups_late: 1, outreach_active: 1 },
  right: {
    deals?: typeof deals;
    meetings?: (typeof sampleMeeting)[];
    touch?: boolean;
    classicScrollbars?: boolean;
    theme?: "light" | "dark";
    actor?: "joe" | "dell";
    reviewReads?: ReadonlyMap<string, unknown>;
    failedRead?: "deals board" | "critical dates";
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
    route.fulfill({ json: { actor: { slug: right.actor ?? "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(
    (url) => url.pathname === "/" && url.searchParams.get("mode") === "live",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace("<html ", "<html data-home-today-from-engine ");
      await route.fulfill({ response, body });
    },
  );
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    route.fulfill({ json: home }),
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
  await page.route("**/api/engine/leads/counts", (route) => route.fulfill({ json: leadCounts }));
  await page.route("**/mcp", async (route) => {
    const call = route.request().postDataJSON();
    if (right.failedRead === "deals board" && call.params.name === "deal-room-board") {
      return route.fulfill({ status: 503 });
    }
    if (["lead-board", "quiet-follow-ups"].includes(call.params.name)) leadReads.push(call.params.name);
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

async function waitForHome(page: Page) {
  const schedule = page.getByRole("region", { name: "Today's Schedule", exact: true });
  await Promise.all([
    page
      .locator("#homeRoot[data-home-ready]")
      .filter({ hasNot: page.getByText("Loading your inbox…", { exact: true }) })
      .waitFor(),
    schedule
      .and(page.locator('[aria-busy="false"]'))
      .or(schedule.getByText("Meetings unavailable.", { exact: true }))
      .waitFor(),
    page
      .locator('section[aria-label="Your Moves"][aria-busy="false"]')
      .or(page.locator(".home-columns:not(:has(> .home-work-tile))"))
      .waitFor(),
    page.locator(".home-deals-snapshot").filter({ hasNotText: "Loading deals…" }).waitFor(),
    page.locator(".home-leads-snapshot").filter({ hasNotText: "Loading leads…" }).waitFor(),
  ]);
}

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
  [390, 844],
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`Home redesign at ${width}x${height} in ${theme}`, async (t) => {
      const ask = partnerAsk(51, "Check the sample lease clause");
      const proposal = busySuggestions[0] ?? assert.fail("A synthetic suggestion is required");
      const suggestionReason = "The practice asked for a copy before the sample tour.";
      const suggestion = {
        ...reply(710, "Review the sample floor-plan suggestion"),
        suggestions: [{ id: proposal.proposal_id }],
      };
      const home = { ...dashboard, inbox: group([busyReply, ask, suggestion]) };
      const page = await openHome(t, width, height, [], comingUpDates, home, undefined, {
        theme,
        timezone: "UTC",
        now: "2026-11-26T05:30:00Z",
        reviewReads: new Map([
          ...busyReviewReads,
          [busyReply.item_id, busyReply],
          [suggestion.item_id, suggestion],
          [proposal.proposal_id, { ...proposal, reason: suggestionReason }],
        ]),
      });
      page.setDefaultTimeout(5000);
      await page.route(`**/api/engine/home/cards/${encodeURIComponent(ask.item_id)}`, (route) =>
        route.fulfill({ json: ask }),
      );
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6&cover=other", (route) =>
        route.fulfill({
          json: {
            ...home,
            cover: { user_id: id(2), name: "Dell" },
            reminders: group([]),
            inbox: group([]),
            waiting: group([]),
          },
        }),
      );
      const utility = page.getByRole("region", { name: "Home actions" });
      assert.equal(await utility.getByRole("heading", { name: "Home", exact: true }).count(), 0);
      assert.equal(await utility.locator("time").getAttribute("datetime"), today);
      // The calendar page beside it shows the month and day, so the visible words name only the weekday.
      assert.equal(await utility.locator("time").textContent(), "Wednesday");
      await utility.getByRole("heading", { name: "Wednesday, Nov 25", exact: true }).waitFor();
      assert.doesNotMatch((await utility.textContent()) ?? "", /Good morning|Good afternoon|Good evening/);
      // The date row holds only the date and its calendar page; Cover, Catch me up and Home's own Add are gone.
      const calendar = utility.getByRole("link", { name: "Calendar, Nov 25", exact: true });
      assert.equal(await calendar.getAttribute("href"), "/calendar");
      for (const name of ["Cover Dell", "+ Add"])
        assert.equal(await utility.getByRole("button", { name, exact: true }).count(), 0);
      assert.equal(await page.getByRole("link", { name: /Catch me up/ }).count(), 0);
      const add = page.getByRole("button", { name: "Quick add", exact: true });
      for (const control of [calendar, add]) {
        const bounds = await control.boundingBox();
        assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
        if (width === 390) assert.ok(bounds.height >= 44 && bounds.width >= 44);
      }
      await add.click();
      const quickAdd = page.getByRole("dialog", { name: "Add a record" });
      await quickAdd.getByRole("button", { name: "Deal", exact: true }).waitFor({ timeout: 3000 });
      await quickAdd.getByRole("button", { name: "Cancel", exact: true }).click();
      assert.equal(await add.evaluate((button) => button === document.activeElement), true);

      await page
        .getByRole("region", { name: "Lead Board", exact: true })
        .getByText("2 new from email", { exact: true })
        .waitFor();
      await page
        .getByRole("region", { name: "Deal Board", exact: true })
        .getByText("3 Active", { exact: true })
        .waitFor();
      await page
        .getByRole("region", { name: "Today's Schedule" })
        .locator("summary")
        .filter({ hasText: "Sample site visit" })
        .waitFor();
      await page
        .getByRole("region", { name: "Your Moves" })
        .locator(".home-date-row")
        .getByText("Today", { exact: true })
        .waitFor();

      const queue = page.getByRole("region", { name: "Email" });
      await queue.locator(".home-tile-title-btn").click();
      const queueModal = page.getByRole("dialog", { name: "Action Queue" });
      await queueModal.waitFor();
      if (width === 390)
        await t.test("Home controls have readable touch labels", async () => {
          const filters = queueModal.getByRole("group", { name: "Filter Action Queue" }).getByRole("button");
          for (const control of await filters.all()) {
            assert.equal(await control.evaluate((node) => getComputedStyle(node).fontSize), "16px");
            const bounds = await control.boundingBox();
            assert.ok(bounds && bounds.width >= 44 && bounds.height >= 44);
          }
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        });
      // The Email window filters only email; Dell's ask lives in Your Moves and opens in its window.
      assert.deepEqual(
        await queueModal.getByRole("group", { name: "Filter Action Queue" }).getByRole("button").allTextContents(),
        ["All", "Replies", "Doc"],
      );
      const movesModal = page.getByRole("dialog", { name: "Your Moves" });
      for (const [filter, title, controls] of [
        ["Replies", busyReplyTitle, ["Send reply", "Edit"]],
        ["Doc", suggestion.title, ["Accept"]],
        ["From Dell", ask.title, ["Reply", "Make it my step"]],
      ] as const) {
        const window = filter === "From Dell" ? movesModal : queueModal;
        if (filter === "From Dell") {
          await page.keyboard.press("Escape");
          await queueModal.waitFor({ state: "hidden" });
          await page.getByRole("region", { name: "Your Moves" }).locator(".home-tile-title-btn").click();
          await movesModal.waitFor();
        } else {
          const chip = queueModal.getByRole("button", { name: filter, exact: true });
          await chip.click();
          assert.equal(await chip.getAttribute("aria-pressed"), "true");
          assert.deepEqual(await queueModal.locator("[data-inbox-row] > .inbox-copy > h3").allTextContents(), [title]);
        }
        await window.getByRole("link", { name: title, exact: true }).press("Enter");
        const preview = window.getByRole("region", { name: `Details for ${title}` });
        for (const control of controls)
          await preview.getByRole("button", { name: control, exact: true }).first().waitFor();
        await t.test(`${filter} opens exact evidence beside the inline decisions`, async () => {
          const open = preview.getByRole("button", { name: filter === "From Dell" ? "Open record" : "Open item" });
          assert.equal(await open.count(), 1);
          const editor =
            filter === "Replies"
              ? preview.getByRole("textbox", { name: "Message", exact: true })
              : filter === "Doc"
                ? preview.getByRole("textbox", { name: "Next step", exact: true })
                : null;
          if (filter === "Replies") await preview.getByRole("button", { name: "Edit", exact: true }).click();
          await editor?.fill("Unsaved sample words");
          await open.scrollIntoViewIfNeeded();
          const scrollPosition = () =>
            open.evaluate((node) => [
              scrollY,
              document.getElementById("appMainSlot")?.scrollTop,
              node.closest(".home-focus-detail")?.scrollTop,
              node.closest(".home-focus-list")?.scrollTop,
            ]);
          const scrollBefore = await scrollPosition();
          await open.click();
          const panel = page.getByRole("dialog", {
            name: filter === "From Dell" ? ask.context_label : title,
            exact: true,
          });
          try {
            await panel.waitFor();
            const selected = new URL(page.url()).searchParams.get("beside");
            const itemId =
              filter === "Replies" ? busyReply.item_id : filter === "From Dell" ? ask.item_id : suggestion.item_id;
            assert.equal(selected, `home_item:${itemId}`);
            assert.equal(await panel.evaluate((node) => node.matches(":modal")), width === 390);
            if (filter === "From Dell") {
              await panel.getByText(ask.title, { exact: true }).waitFor();
              assert.equal(
                await panel.getByRole("link", { name: "Open source note" }).getAttribute("href"),
                ask.open_url,
              );
            } else if (filter === "Replies") {
              const answered = panel
                .getByRole("article")
                .filter({ has: page.getByRole("button", { name: "Show earlier text" }) });
              await answered.getByText(answeredMessage.body, { exact: true }).waitFor();
            } else {
              await panel.getByText(suggestionReason, { exact: true }).waitFor();
            }
          } finally {
            const close = page
              .getByRole("dialog", {
                name: filter === "From Dell" ? ask.context_label : title,
                exact: true,
              })
              .getByRole("button", { name: "Close record" });
            if (await close.isVisible()) await close.click();
          }
          await panel.waitFor({ state: "hidden" });
          await open.and(page.locator(":focus")).waitFor();
          assert.deepEqual(await scrollPosition(), scrollBefore);
          if (editor) assert.equal(await editor.inputValue(), "Unsaved sample words");
          assert.equal(await preview.getByRole("button", { name: controls[0], exact: true }).first().isVisible(), true);
        });
        if (width === 390) await preview.getByRole("button", { name: "Back", exact: true }).click();
      }
      await page.keyboard.press("Escape");
      await movesModal.waitFor({ state: "hidden" });
      await queue.locator(".home-tile-title-btn").click();
      assert.equal(await queueModal.locator("[data-inbox-row]").count(), 2);
      await page.keyboard.press("Escape");
      await queueModal.waitFor({ state: "hidden" });
      // Email holds the reply and the email suggestion; Dell's ask joins Your Moves with the steps and waiting items.
      assert.equal(await queue.locator("[data-inbox-row]").count(), 2);
      const moves = page.getByRole("region", { name: "Your Moves" });
      await moves.locator("[data-inbox-row]").filter({ hasText: ask.title }).waitFor();
      assert.equal(
        await moves
          .locator("[data-inbox-row]")
          .filter({ has: page.locator(".home-tag-waiting") })
          .count(),
        1,
      );
      assert.ok((await moves.locator(".home-tag-danger").count()) > 0, "late steps carry the Overdue tag");
      assert.equal(await page.locator(".home-columns").getByRole("checkbox").count(), 0);
      assert.equal(await page.getByRole("region", { name: "Deals Needing Attention" }).count(), 0);

      // Cover Dell lives in the account menu.
      await page.locator("#selfAvatar").click();
      await page.locator("#accountMenu").getByRole("button", { name: "Cover Dell", exact: true }).click();
      await page.getByRole("heading", { name: "Covering Dell’s shared work" }).waitFor();
      assert.equal(await queue.count(), 0);
      await page.getByRole("button", { name: "Return to my Home" }).click();
      await queue.waitFor();
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });

test("E on a move uses the same completion command as its Mark done", async (t) => {
  const page = await openHome(t, 1440, 900);
  const opener = page.getByRole("link", { name: "Send the sample floor plan", exact: true });
  await opener.focus();
  const saved = page.waitForRequest((request) => request.method() === "POST" && !!request.postData()?.includes(id(4)));
  await page.keyboard.press("e");
  const request = await saved;
  assert.ok(request.postData()?.includes("done"));
});

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
] as const)
  test(`Home shows the date row above a flush cockpit that fills the view at ${width}x${height}`, async (t) => {
    const page = await openHome(t, width, height);
    const moves = page.getByRole("region", { name: "Your Moves", exact: true });
    const email = page.getByRole("region", { name: "Email", exact: true });
    const waiting = moves.getByRole("article").filter({ hasText: "Send the sample parking study" });
    assert.equal(await moves.getByRole("heading", { level: 2 }).textContent(), "Your Moves 8 · 2 late");
    // Flat rows, each led by its category tag: no group headings, no checkboxes.
    assert.equal(await moves.getByRole("region").count(), 0);
    assert.deepEqual(await moves.locator(".home-tag").allTextContents(), [
      "Critical date",
      "Critical date",
      "Overdue",
      "Overdue",
      "Next step",
      "Next step",
      "Waiting",
    ]);
    const reply = email.getByRole("article").filter({ hasText: "Send your reply to the sample practice" });
    assert.deepEqual(await reply.getByRole("button").allTextContents(), ["Snooze", "Drop"]);
    assert.deepEqual(await waiting.getByRole("button").allTextContents(), ["Wake"]);
    assert.equal(await page.locator(".home-columns").getByRole("checkbox").count(), 0);
    assert.equal(await moves.getByRole("button", { name: "Mark done", exact: true }).count(), 4);
    assert.equal(await page.getByRole("button", { name: "Snooze selected" }).count(), 0);
    const bounds = async (tile: Locator) => (await tile.boundingBox()) ?? assert.fail("tile is not drawn");
    const [utility, emailBox, movesBox, scheduleBox, dealsBox, leadsBox] = await Promise.all([
      bounds(page.getByRole("region", { name: "Home actions", exact: true })),
      bounds(email),
      bounds(moves),
      bounds(page.getByRole("region", { name: "Today's Schedule", exact: true })),
      bounds(page.getByRole("region", { name: "Deal Board", exact: true })),
      bounds(page.getByRole("region", { name: "Lead Board", exact: true })),
    ]);
    // Email, Your Moves and the snapshots stand side by side; the schedule tops the third column over both boards.
    assert.ok(emailBox.y >= utility.y + utility.height);
    assert.ok(emailBox.x + emailBox.width <= movesBox.x);
    assert.ok(movesBox.x + movesBox.width <= scheduleBox.x);
    assert.deepEqual([movesBox.y, scheduleBox.y], [emailBox.y, emailBox.y]);
    assert.deepEqual([dealsBox.x, leadsBox.x], [scheduleBox.x, scheduleBox.x]);
    assert.ok(dealsBox.y >= scheduleBox.y + scheduleBox.height && leadsBox.y >= dealsBox.y + dealsBox.height);
    assert.ok(Math.abs(movesBox.height - emailBox.height) <= 1);
    assert.ok(Math.abs(leadsBox.y + leadsBox.height - (emailBox.y + emailBox.height)) <= 1);
    assert.ok(
      await page.evaluate(() => {
        const slot = document.getElementById("appMainSlot");
        return (
          document.documentElement.scrollHeight <= innerHeight + 1 &&
          !!slot &&
          slot.scrollHeight <= slot.clientHeight + 1
        );
      }),
      "Home does not scroll",
    );
  });

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`Home repeat mark and automatic completion Undo at ${width}x${height} in ${theme}`, async (t) => {
      const title = "Call the sample office";
      const due = card(812, title, { due_on: today, repeat_cadence: "every_month" });
      const completed = {
        next_step_id: due.action_id,
        what: title,
        done_at: "2026-11-25T15:00:00Z",
        change_id: 54,
        changed_by_job: "sample-job",
        deal_id: due.deal_id,
        deal_name: "Example Dental",
      };
      const home = { ...dashboard, inbox: group([]), waiting: group([]) };
      let resolution: typeof completed | null = completed;
      let open: unknown[] = [];
      let heldReads = 0;
      let openReads = 0;
      const writes: unknown[] = [];
      const undoPath = `/api/engine/next-steps/${due.action_id}/undo-automatic-resolution`;
      let stale = false;
      const page = await openHome(t, width, height, [], [], home, undefined, {
        theme,
        async configure(page) {
          await page.route("**/api/engine/home/held-steps", (route) => {
            heldReads++;
            return route.fulfill({ json: { proposals: [], automatic_resolutions: resolution ? [resolution] : [] } });
          });
          await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) => {
            openReads++;
            return route.fulfill({ json: { ...home, reminders: group([...home.reminders.items, ...open]) } });
          });
          await page.route(`**${undoPath}`, (route) => {
            assert.equal(route.request().method(), "POST");
            const { idempotency_key: key, ...args } = route.request().postDataJSON();
            assert.match(key, /^[a-f0-9-]{36}$/i);
            writes.push([new URL(route.request().url()).pathname, args]);
            resolution = null;
            open = stale ? [] : [due];
            return route.fulfill(
              stale
                ? { status: 409, json: { error: "version_conflict", rule: "repeat_successor_changed" } }
                : { json: { next_step_id: due.action_id, status: "open" } },
            );
          });
        },
      });
      const reminders = page.getByRole("region", { name: "Your Moves", exact: true });
      const completion = (change: number) =>
        reminders.locator(`a[href="/?card=${encodeURIComponent(`automatic_completion:${due.action_id}:${change}`)}"]`);
      const review = completion(54);
      await review.waitFor();
      await review.click();
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await review.waitFor({ state: "hidden" });
      await reminders.getByText(/Every month/).waitFor();
      await reminders.getByRole("link", { name: title, exact: true }).click();
      await page.getByText("Repeats · Every month", { exact: true }).waitFor();
      assert.deepEqual(writes, [[undoPath, { change_id: 54 }]]);
      assert.ok(heldReads >= 2 && openReads >= 2);
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);

      stale = true;
      resolution = { ...completed, change_id: 62 };
      open = [];
      await page.goto(`${new URL(page.url()).origin}/?mode=live&test-repeat=stale`, { waitUntil: "domcontentloaded" });
      await waitForHome(page);
      await completion(62).click();
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await page.getByText("This completion changed. Check the latest steps.", { exact: true }).waitFor();
      await completion(62).waitFor({ state: "hidden" });
      assert.deepEqual(writes.at(-1), [undoPath, { change_id: 62 }]);
      assert.ok(heldReads >= 4 && openReads >= 4);
    });

test("Reminders 15 or more days late fold into one line that opens in place", async (t) => {
  const page = await openHome(t, 1440, 900);
  const reminders = page.getByRole("region", { name: "Your Moves", exact: true });
  const lateRows = reminders.getByRole("article").filter({ has: page.locator(".home-tag-danger") });
  assert.deepEqual(await lateRows.getByRole("link").allTextContents(), [
    "Send the sample lease comments",
    "Call the sample practice",
  ]);
  assert.equal(await reminders.getByText("Follow up on the old sample").count(), 0);
  await reminders.getByRole("button", { name: "1 more than two weeks late" }).click();
  await reminders
    .getByRole("article")
    .filter({ hasText: "Follow up on the old sample" })
    .locator(".home-tag-danger")
    .waitFor();
  assert.equal(await reminders.getByRole("heading", { level: 2 }).textContent(), "Your Moves 8 · 2 late");
});

for (const width of [390, 500, 999] as const)
  test(`At ${width}px the Bento tiles stack cleanly in reading order`, async (t) => {
    const page = await openHome(t, width, 844);
    const tiles = await page
      .locator(".home-executive .home-slice")
      .evaluateAll((nodes) => nodes.map((node) => ({ label: node.ariaLabel, top: node.getBoundingClientRect().top })));
    assert.deepEqual(
      tiles.map(({ label }) => label),
      ["Email", "Your Moves", "Today's Schedule", "Deal Board", "Lead Board"],
    );
    assert.deepEqual(
      [...tiles].sort((a, b) => a.top - b.top),
      tiles,
    );
  });

test("The Lead Board snapshot counts new, late and active-outreach leads and opens Leads", async (t) => {
  const page = await openHome(t, 1440, 900);
  const snapshot = page.getByRole("region", { name: "Lead Board", exact: true });
  assert.deepEqual(await snapshot.locator(".home-snapshot-count").allTextContents(), [
    "2 new from email",
    "1 follow-up late",
    "1 active outreach",
  ]);
  assert.equal(await snapshot.getByRole("link").getAttribute("href"), "/leads");
  assert.deepEqual(leadReads, [], "Home reads no Leads board or Quiet list");
});

for (const [fault, answer] of [
  [
    "a wrong schema version",
    { schema_version: "lead-counts.v0", new_from_email: 2, follow_ups_late: 1, outreach_active: 1 },
  ],
  ["a missing count", { schema_version: "lead-counts.v1", new_from_email: 2, follow_ups_late: 1 }],
] as const)
  test(`The Lead Board snapshot says counts are unavailable for ${fault}, never wrong numbers`, async (t) => {
    const page = await openHome(t, 1440, 900, [], comingUpDates, dashboard, answer);
    const snapshot = page.getByRole("region", { name: "Lead Board", exact: true });
    assert.equal(await snapshot.locator(".home-tile-status").textContent(), "Lead counts unavailable.");
    assert.equal(await snapshot.locator(".home-snapshot-count").count(), 0);
  });

test("The Your Moves window lists the column's critical dates when no step is due", async (t) => {
  const empty = { ...dashboard, reminders: group([]), inbox: group([]), waiting: group([]) };
  const page = await openHome(t, 1440, 900, [], comingUpDates, empty);
  const moves = page.getByRole("region", { name: "Your Moves", exact: true });
  await expect(moves.locator(".home-date-row")).toHaveCount(2);
  await moves.locator(".home-tile-title-btn").click();
  const window = page.getByRole("dialog", { name: "Your Moves" });
  await expect(window.locator(".home-date-row")).toHaveCount(2);
  assert.equal(await window.getByText("No steps in this view.").count(), 0);
});

test("A step whose title reads like filing opens in the Your Moves window", async (t) => {
  const step = card(6, "File the signed lease.", { due_on: today });
  const page = await openHome(t, 1440, 900, [], comingUpDates, { ...dashboard, reminders: group([step]) });
  await page.getByRole("region", { name: "Your Moves", exact: true }).locator(".home-tile-title-btn").click();
  const window = page.getByRole("dialog", { name: "Your Moves" });
  await window.getByRole("link", { name: step.title, exact: true }).click();
  await window.getByRole("region", { name: `Details for ${step.title}` }).waitFor();
});

test("The Email window opens on the first email and never lists a partner ask", async (t) => {
  const ask = partnerAsk(51, "Check the sample lease clause");
  const email = reply(11, "Send your reply to the sample practice");
  const page = await openHome(t, 1440, 900, [], comingUpDates, { ...dashboard, inbox: group([ask, email]) });
  await page.getByRole("region", { name: "Email", exact: true }).locator(".home-tile-title-btn").click();
  const window = page.getByRole("dialog", { name: "Action Queue" });
  await window.getByRole("region", { name: `Details for ${email.title}` }).waitFor();
  assert.deepEqual(await window.locator("[data-inbox-row] > .inbox-copy > h3").allTextContents(), [email.title]);
  await page.keyboard.press("Escape");
  await page.getByRole("region", { name: "Your Moves", exact: true }).getByRole("link", { name: ask.title }).click();
  await page
    .getByRole("dialog", { name: "Your Moves" })
    .getByRole("region", { name: `Details for ${ask.title}` })
    .waitFor();
});

test("When the steps read fails, Your Moves still shows the critical dates that loaded", async (t) => {
  const page = await openHome(t, 1440, 900, [], comingUpDates, dashboard, undefined, {
    configure: async (page) => {
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
        route.fulfill({ status: 503, json: { error: "temporary_failure" } }),
      );
    },
  });
  const moves = page.getByRole("region", { name: "Your Moves", exact: true });
  await moves.getByRole("status").filter({ hasText: "Steps unavailable." }).waitFor();
  await expect(moves.locator(".home-date-row")).toHaveCount(2);
  await expect(moves.locator(".home-count-pill")).toHaveText("2");
});

test("A snoozed email stays in the Email column and opens in the Email window", async (t) => {
  const snoozed = {
    ...reply(12, "Answer the sample landlord"),
    section: "snoozed",
    disposition: "snoozed",
    snoozed_until: "2026-12-01T15:00:00Z",
    returns_at: "2026-12-01T15:00:00Z",
    waiting_reason: "Snoozed",
    primary_action: null,
    tile: "waiting",
  };
  const home = { ...dashboard, waiting: group([...dashboard.waiting.items, snoozed]) };
  const page = await openHome(t, 1440, 900, [], comingUpDates, home);
  const email = page.getByRole("region", { name: "Email", exact: true });
  await email.getByRole("link", { name: snoozed.title, exact: true }).waitFor();
  const moves = page.getByRole("region", { name: "Your Moves", exact: true });
  assert.equal(await moves.getByText(snoozed.title).count(), 0);
  await email.getByRole("link", { name: snoozed.title, exact: true }).click();
  await page
    .getByRole("dialog", { name: "Action Queue" })
    .getByRole("region", { name: `Details for ${snoozed.title}` })
    .waitFor();
});

test("At 1440 a waiting row keeps its whole return date and gives the rest to the title", async (t) => {
  const page = await openHome(t, 1440, 900);
  const row = page.getByRole("article").filter({ hasText: "Send the sample parking study" });
  const fits = (selector: string) =>
    row.locator(selector).evaluate((node) => ({ text: node.textContent, fits: node.scrollWidth <= node.clientWidth }));
  assert.deepEqual(await fits(".inbox-why"), { text: "Snoozed until Dec 1, 2026, 9:00 AM", fits: true });
  assert.deepEqual(await fits("h3"), { text: "Send the sample parking study", fits: true });
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`At ${width} a tour row in Today's meetings shows Tour at the row start with its title and stop count`, async (t) => {
    const page = await openHome(t, width, height, [
      {
        id: "tour-1",
        deal_id: id(99),
        deal_name: "Example Dental",
        owner: "joe",
        planned_on: today,
        stop_count: 3,
        open_url: `/deals?deal=${id(99)}`,
      },
    ]);
    const row = page.getByRole("region", { name: "Today's Schedule", exact: true }).locator(".home-tour");
    const rowLeft = (await row.boundingBox())?.x ?? assert.fail("the tour row is not drawn");
    const markLeft = (await row.locator(".home-today-time").boundingBox())?.x ?? assert.fail("Tour is not drawn");
    const title = row.locator(".home-today-title");
    const drawn = {
      markOffset: markLeft - rowLeft,
      titlePadding: await title.evaluate((node) => getComputedStyle(node).paddingInlineStart),
      titleText: await title.textContent(),
      titleCut: await title.evaluate((node) => node.scrollWidth > node.clientWidth),
    };
    assert.ok(drawn.markOffset < 16, `Tour sits at the row start, not ${drawn.markOffset}px in`);
    assert.equal(drawn.titlePadding, "0px");
    assert.equal(drawn.titleText, "Example Dental");
    assert.ok(await row.getByText("· 3 stops", { exact: true }).isVisible());
    assert.equal(drawn.titleCut, false, "the title is not cut off");
  });

const dealCounts = (page: Page) =>
  page.getByRole("region", { name: "Deal Board", exact: true }).locator(".home-snapshot-count").allTextContents();
const dateRows = (page: Page) =>
  page.getByRole("region", { name: "Your Moves", exact: true }).locator(".home-date-row");

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`The Deal Board counts active Local Deals from Research onward by stage at ${width}px`, async (t) => {
    const page = await openHome(t, width, height, [], comingUpDates, dashboard, undefined, { deals: stagedDeals });
    // Active is the sum of the other three; the Prospect, parked, closed and National Account deals count nowhere.
    assert.deepEqual(await dealCounts(page), ["10 Active", "3 Negotiating", "3 Site Selection", "4 Closing Soon"]);
  });

test("The Deal Board opens Deals, and critical dates for the next 14 days open their Calendar day", async (t) => {
  const page = await openHome(t, 1440, 900);
  // Research and two Legal deals count; the parked deal and the National Account do not.
  assert.deepEqual(await dealCounts(page), ["3 Active", "0 Negotiating", "1 Site Selection", "2 Closing Soon"]);
  assert.equal(
    await page.getByRole("region", { name: "Deal Board", exact: true }).getByRole("link").getAttribute("href"),
    "/deals",
  );
  assert.deepEqual(await dateRows(page).evaluateAll((rows) => rows.map((row) => row.textContent)), [
    "Due diligence endsCritical dateExample Deal 1Today",
    "Due diligence endsCritical dateExample Deal 1Fri, Nov 27",
  ]);
  assert.deepEqual(
    await dateRows(page)
      .getByRole("link")
      .evaluateAll((links) => links.map((link) => link.getAttribute("href"))),
    [`/calendar?day=${today}`, "/calendar?day=2026-11-27"],
  );
});

for (const [width, height] of [
  [390, 844],
  [1440, 900],
] as const)
  test(`At ${width}x${height} critical dates order by day, title and deal and link each Calendar day`, async (t) => {
    const page = await openHome(
      t,
      width,
      height,
      [],
      [
        { ...criticalDate(4, "2026-11-26"), kind: "Confirm inspection", deal_name: "Sample Aspen" },
        { ...criticalDate(1, today), kind: "Review terms", deal_name: "Sample Aspen" },
        { ...criticalDate(2, today), kind: "Confirm inspection", deal_name: "Sample Willow" },
        { ...criticalDate(3, today), kind: "Confirm inspection", deal_name: "Sample Birch" },
        { ...criticalDate(5, today), kind: "Completed inspection", done: true },
        criticalDate(6, "2026-11-24"),
        criticalDate(7, "2026-12-09"),
        criticalDate(8, "2026-12-10"),
      ],
    );
    const rows = dateRows(page);
    const coordinates = await rows.evaluateAll((rows) =>
      rows.map((row) => {
        const tag = row.querySelector(".home-tag")?.getBoundingClientRect();
        const title = row.querySelector("h3")?.getBoundingClientRect();
        const deal = row.querySelector(".inbox-why")?.getBoundingClientRect();
        return { tag: tag?.toJSON(), title: title?.toJSON(), deal: deal?.toJSON() };
      }),
    );
    assert.ok(
      coordinates.every(
        // The tag leads the deal line under the title.
        ({ tag, title, deal }) =>
          tag && title && deal && title.bottom <= tag.top + 1 && tag.right <= deal.left && title.top < deal.top,
      ),
      JSON.stringify(coordinates[0]),
    );
    assert.deepEqual(
      await rows.evaluateAll((rows) =>
        rows.map((row) => [
          row.querySelector("time")?.getAttribute("datetime"),
          row.querySelector("h3")?.textContent,
          row.querySelector(".inbox-why")?.textContent,
          row.querySelector("a")?.getAttribute("href"),
        ]),
      ),
      [
        [today, "Confirm inspection", "Sample Birch", `/calendar?day=${today}`],
        [today, "Confirm inspection", "Sample Willow", `/calendar?day=${today}`],
        [today, "Review terms", "Sample Aspen", `/calendar?day=${today}`],
        ["2026-11-26", "Confirm inspection", "Sample Aspen", "/calendar?day=2026-11-26"],
        ["2026-12-09", "Due diligence ends", "Example Deal 1", "/calendar?day=2026-12-09"],
      ],
    );
  });

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
] as const)
  test(`At ${width}x${height} each Deal Board figure fits on one line inside its well`, async (t) => {
    const page = await openHome(t, width, height, [], comingUpDates, dashboard, undefined, {
      theme: "light",
      deals: stagedDeals,
    });
    assert.deepEqual(await dealCounts(page), ["10 Active", "3 Negotiating", "3 Site Selection", "4 Closing Soon"]);
    const snapshot = page.getByRole("region", { name: "Deal Board", exact: true });
    for (const count of await snapshot.locator(".home-snapshot-count").all())
      assert.ok(
        await count.evaluate((node) => {
          const figure = node.querySelector("strong");
          return (
            !!figure &&
            node.scrollWidth <= node.clientWidth &&
            figure.getBoundingClientRect().height < 1.5 * parseFloat(getComputedStyle(figure).lineHeight)
          );
        }),
        `${await count.textContent()} fits its well`,
      );
    assert.ok(await snapshot.evaluate((node) => node.scrollWidth <= node.clientWidth));
    const grid = await snapshot.locator(".home-snapshot-count").evaluateAll((wells) => ({
      rows: new Set(wells.map((well) => Math.round(well.getBoundingClientRect().top))).size,
      columns: new Set(wells.map((well) => Math.round(well.getBoundingClientRect().left))).size,
    }));
    assert.deepEqual(grid, { rows: 2, columns: 2 }, "the four wells form a 2×2 grid");
  });

for (const [width, height] of [
  [1280, 640],
  [1440, 900],
] as const)
  test(`At ${width}x${height} an Email title with a long hyphenated file name wraps inside its column`, async (t) => {
    const title =
      "Review sample-practice-second-floor-buildout-plan-revision-final-2026-11-30.pdf from the sample practice";
    const page = await openHome(t, width, height, [], comingUpDates, {
      ...dashboard,
      inbox: group([reply(11, title)]),
    });
    const heading = page
      .getByRole("region", { name: "Email", exact: true })
      .getByRole("article")
      .filter({ hasText: "sample-practice" })
      .getByRole("heading", { level: 3 });
    const fit = await heading.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const words = [...node.querySelectorAll(".home-whole-word")].map((word) => word.getBoundingClientRect());
      return {
        scroll: node.scrollWidth - node.clientWidth,
        spill: Math.max(0, ...words.map((word) => word.right - box.right)),
      };
    });
    assert.deepEqual(fit, { scroll: 0, spill: 0 }, `the file name stays inside its column: ${JSON.stringify(fit)}`);
    assert.equal(await heading.textContent(), title);
  });

for (const [width, height] of [
  [1280, 599],
  [390, 844],
] as const)
  test(`At ${width}x${height} long Calendar previews keep their context visible`, async (t) => {
    const title = "Confirm revised sample plans before the next site visit. ".repeat(20).trim();
    const label = "Sample Cedar Suite";
    const meetingFixture = { ...sampleMeeting, title, context_label: label };
    const page = await openHome(
      t,
      width,
      height,
      [],
      [{ ...criticalDate(1, today), kind: title, deal_name: label }],
      dashboard,
      undefined,
      { meetings: [meetingFixture] },
    );
    const meeting = page.getByRole("region", { name: "Today's Schedule" }).locator("summary");
    const dates = dateRows(page).filter({ hasText: label });
    for (const row of [meeting, dates]) {
      // A full title can make its row taller than the screen, so the context line itself scrolls into view.
      const context = row === dates ? row.getByText(label, { exact: true }) : row.getByText(label, { exact: false });
      await context.scrollIntoViewIfNeeded();
      assert.ok(
        await context.evaluate((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          // A date row's title link covers the row, so its deal sits under that link, still inside the row.
          const hit = document.elementFromPoint(x + width / 2, y + height / 2);
          return height > 0 && !!hit && (node.contains(hit) || hit.closest(".home-date-row")?.contains(node) === true);
        }),
        "the context takes a visible line of its own",
      );
    }
    const closed = (await meeting.boundingBox())?.height;
    await meeting.press("Enter");
    assert.equal((await meeting.boundingBox())?.height, closed, "opening leaves the disclosure control short");
    await meeting.locator("..").locator("p").filter({ hasText: title }).waitFor();
  });

test("At 1280x640 critical dates and both board snapshots are reachable and fit", async (t) => {
  const page = await openHome(t, 1280, 640);
  const date = page.getByRole("link", { name: "Due diligence ends" }).last();
  const deals = page.getByRole("region", { name: "Deal Board" }).getByRole("link");
  const leads = page.getByRole("region", { name: "Lead Board" }).getByRole("link");
  for (const control of [date, deals, leads]) await control.click({ trial: true });
  for (const snapshot of ["Deal Board", "Lead Board"])
    assert.ok(
      await page
        .getByRole("region", { name: snapshot })
        .evaluate((node) => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight + 1),
      `${snapshot} fits its frame`,
    );
});

const busyMeetings = Array.from({ length: 42 }, (_, index) => ({
  ...sampleMeeting,
  title: `Sample visit ${index + 1}`,
}));
const wrappedDeal = deal(1, "Research", {
  name: "Sample practice",
  attention: {
    reason:
      "The practice asked us to confirm the revised lease terms, parking instructions, the second-floor buildout scope, the updated tour schedule, and which documents are needed before the next site visit.",
  },
});

for (const [width, height, touch, classicScrollbars, startWidth = width] of [
  [1280, 640, false, false],
  [1280, 640, false, true],
  [1280, 640, true, false],
  [1280, 640, true, true],
  [1280, 640, false, true, 1600],
  [1280, 640, true, true, 1600],
  [1440, 900, false, false],
] as const)
  test(`At ${width}x${height} Home tiles keep their frames, the page never scrolls, and every heading fits${touch ? " with touch" : ""}${classicScrollbars ? " with 15px scrollbars" : ""}${startWidth !== width ? ` after resizing from ${startWidth}px` : ""}`, async (t) => {
    const short = height === 640;
    const dates = Array.from({ length: short ? 4 : 30 }, (_, index) => criticalDate(index + 1, today));
    dates[0] = {
      ...criticalDate(1, today),
      kind: "Confirm the revised due diligence terms before the end of the week",
    };
    const attention = Array.from({ length: short ? 5 : 30 }, (_, index) =>
      deal(index + 1, "Research", { attention: { reason: "A next step is late." } }),
    );
    attention[0] = { ...wrappedDeal, name: "Sample practice second-floor renovation and parking study" };
    const page = await openHome(
      t,
      startWidth,
      height,
      [],
      dates,
      {
        ...dashboard,
        reminders: group(Array.from({ length: 30 }, (_, index) => card(100 + index, `Sample task ${index + 1}`))),
        inbox: group(Array.from({ length: 30 }, (_, index) => reply(200 + index, `Sample reply ${index + 1}`))),
        waiting: group(
          Array.from({ length: 6 }, (_, index) =>
            card(300 + index, `Waiting sample ${index + 1}`, {
              section: "snoozed",
              disposition: "snoozed",
              snoozed_until: "2026-12-01T15:00:00Z",
            }),
          ),
        ),
      },
      undefined,
      {
        deals: attention,
        meetings: [sampleMeeting],
        touch,
        classicScrollbars,
      },
    );
    if (classicScrollbars) await page.addStyleTag({ content: ".home-slice::-webkit-scrollbar { width: 15px; }" });
    if (startWidth !== width) await page.setViewportSize({ width, height });
    // Thirty rows stay inside each tile's own frame: the tile scrolls, the grid keeps its edge and the page stays put.
    const grid = (await page.locator(".home-bento-grid").boundingBox()) ?? assert.fail("the grid is not drawn");
    const tiles = await page.locator(".home-executive .home-slice").evaluateAll((tiles) =>
      tiles.map((tile) => {
        const heading = tile.querySelector("h2")?.getBoundingClientRect();
        const bounds = tile.getBoundingClientRect();
        return {
          label: tile.ariaLabel,
          headingFits: !!heading && heading.top >= bounds.top && heading.bottom <= bounds.bottom,
          bottom: bounds.bottom,
          widthFits: tile.scrollWidth <= tile.clientWidth + 1,
        };
      }),
    );
    assert.equal(tiles.length, 5);
    assert.ok(
      tiles.every(
        ({ headingFits, widthFits, bottom }) => headingFits && widthFits && bottom <= grid.y + grid.height + 1,
      ),
      JSON.stringify(tiles),
    );
    assert.ok(grid.y + grid.height <= height, `the grid ends at ${grid.y + grid.height}px`);
    assert.ok(
      await page.evaluate(() => {
        const slot = document.getElementById("appMainSlot");
        return (
          document.documentElement.scrollHeight <= innerHeight + 1 &&
          !!slot &&
          slot.scrollHeight <= slot.clientHeight + 1
        );
      }),
      "Home does not scroll",
    );
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  });

test("At 1280x599 an offline notice renders clearly below the app bar without horizontal overflow", async (t) => {
  const page = await openHome(t, 1280, 599);
  await page.context().setOffline(true);
  const notice = page.getByText("Offline. Showing the last available update.", { exact: true });
  await notice.waitFor();
  const [bar, heading] = await Promise.all([
    page.locator("#appTopbar").boundingBox(),
    page.getByRole("heading", { name: /^Email/ }).boundingBox(),
  ]);
  assert.ok(bar && heading, "the bar and heading are drawn");
  assert.ok(heading.y >= bar.y + bar.height, "the app bar does not cover the heading");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});

test("At 1280x599 with touch both board snapshots are full touch targets", async (t) => {
  const page = await openHome(t, 1280, 599, [], comingUpDates, dashboard, undefined, {
    touch: true,
    meetings: [sampleMeeting],
  });
  // The title link covers its card, so the card's edges inside its hairline border are the link's edges.
  for (const name of ["Deal Board", "Lead Board"]) {
    const card = page.getByRole("region", { name, exact: true });
    const hit = await card.evaluate((card) => {
      const link = card.querySelector("a");
      const box = card.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const edge = card.clientTop + 1;
      return (
        box.height >= 44 &&
        [box.top + edge, box.bottom - edge].every((y) => Boolean(link?.contains(document.elementFromPoint(x, y))))
      );
    });
    assert.ok(hit, `Both edges of ${name} are tappable`);
  }
});

test("At 1280x599 wheel and touch scroll only the Focus Modal list while the page stays put", async (t) => {
  for (const touch of [false, true]) {
    await t.test(touch ? "touch swipe" : "mouse wheel", async (t) => {
      const page = await openHome(t, 1280, 599, [], comingUpDates, dashboard, undefined, {
        touch,
        deals: [wrappedDeal],
        meetings: busyMeetings,
      });
      const schedule = page.getByRole("region", { name: "Today's Schedule", exact: true });
      await schedule.locator(".home-tile-title-btn").click();
      const dialog = page.getByRole("dialog", { name: "Today's Schedule" });
      await dialog.waitFor();
      const list = dialog.locator(".home-focus-list");
      const box = (await list.boundingBox()) ?? assert.fail("Focus modal list is not drawn");
      const x = Math.round(box.x + box.width / 2);
      const y = Math.round(box.y + box.height - 24);
      assert.equal(await list.evaluate((node) => node.scrollTop), 0);
      if (touch) {
        const input = await page.context().newCDPSession(page);
        await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (const offset of [30, 75, 125])
          await input.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - offset }] });
        await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      } else {
        await page.mouse.move(x, y);
        await page.mouse.wheel(0, 600);
      }
      await page.waitForFunction(() => (document.querySelector(".home-focus-list")?.scrollTop ?? 0) > 0);
      assert.equal(await page.evaluate(() => scrollY), 0, "the page behind the modal stays put");
    });
  }
});

test("Home shows a 959-character title and reason in full on their row at 1280x599", async (t) => {
  const title = "Confirm the sample practice's next site visit and the revised lease terms. ".repeat(14).slice(0, 959);
  const reason = "The practice requested further estimates for parking and the second floor. ".repeat(14).trim();
  assert.equal(title.length, 959);
  for (const touch of [false, true]) {
    await t.test(touch ? "touch" : "pointer", async (t) => {
      const page = await openHome(
        t,
        1280,
        599,
        [],
        comingUpDates,
        {
          ...dashboard,
          inbox: group([
            reply(601, "Short Inbox title"),
            { ...reply(602, title), why: reason },
            reply(603, "Next short Inbox title"),
          ]),
        },
        undefined,
        { touch },
      );
      const inbox = page.getByRole("region", { name: "Email", exact: true });
      const row = inbox.getByRole("article").filter({ has: page.getByRole("link", { name: title, exact: true }) });
      const target = row.getByRole("link", { name: title, exact: true });
      await row.getByRole("heading", { name: title, exact: true }).waitFor();
      // An email reads without being opened: its whole title and reason wrap inside the row (owner, 2026-12-07).
      const preview = await row.evaluate((node) =>
        Array.from(node.querySelectorAll("h3 a, .inbox-why")).map((field) => ({
          lines: field.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(field).lineHeight),
          hidden: field.scrollHeight > field.clientHeight + 1 || field.scrollWidth > field.clientWidth + 1,
          clamp: getComputedStyle(field).webkitLineClamp,
        })),
      );
      assert.equal(preview.length, 2);
      for (const { lines, hidden, clamp } of preview) {
        assert.ok(lines > 2, `the field wraps over ${lines} lines`);
        assert.equal(hidden, false, "no words are cut off");
        assert.equal(clamp, "none");
      }
      assert.ok(await row.evaluate((node) => node.scrollWidth <= node.clientWidth), "the row does not overflow");
      assert.equal(await inbox.getByRole("article", { name: reason }).count(), 1);
      await target.click();
      const opened = page.getByRole("region", { name: `Details for ${title}` });
      await opened.getByText(title, { exact: true }).waitFor();
      await opened.getByText(reason).waitFor();
    });
  }
});

test("At 1280x599 failed-read notices are readable beside expanded lists", async (t) => {
  const dates = Array.from({ length: 42 }, (_, index) => criticalDate(index + 1, today));
  const attentionDeals = Array.from({ length: 42 }, (_, index) =>
    deal(index + 1, "Research", { attention: { reason: "A next step is late." } }),
  );
  for (const [failedRead, notice] of [
    ["deals board", "Deals unavailable."],
    ["critical dates", "Critical dates unavailable."],
  ] as const) {
    await t.test(notice, async (t) => {
      const page = await openHome(t, 1280, 599, [], dates, dashboard, undefined, {
        failedRead,
        meetings: busyMeetings,
        deals: attentionDeals,
      });
      const status = page.getByRole("status").filter({ hasText: notice }).first();
      await status.evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
      const { height, contentHeight, clippedByColumn } = await status.evaluate((node) => {
        const column = node.closest(".home-slice");
        if (!column) throw Error("Missing Home column");
        const { top, bottom } = node.getBoundingClientRect();
        const columnTop = column.getBoundingClientRect().top + column.clientTop;
        return {
          height: node.clientHeight,
          contentHeight: node.scrollHeight,
          clippedByColumn: Math.max(columnTop - top, bottom - (columnTop + column.clientHeight)),
        };
      });
      assert.ok(height >= contentHeight, `${notice} shows only ${height}px of ${contentHeight}px`);
      assert.ok(clippedByColumn <= 0.5, `${notice} fits inside the column`);
    });
  }
});

test("Shared critical dates show proposals on Calendar and confirmed dates on Home", async (t) => {
  const proposed = {
    ...criticalDate(1, today),
    deal_id: id(101),
    deal_name: "Sample renewal",
    kind: "Option window",
    status: "proposed",
  } satisfies DateRow;
  const confirmed = {
    ...criticalDate(2, today),
    deal_id: id(102),
    deal_name: "Sample lease",
    kind: "LOI expiry",
    status: "confirmed",
  } satisfies DateRow;
  const legacy = { ...criticalDate(3, "2026-11-27"), kind: "Lease expiration" };
  const resolved = { ...criticalDate(4, today), kind: "Earnout", done: true };
  // The switched engine excludes resolved rows before returning the shared read.
  const page = await openHome(
    t,
    1440,
    900,
    [],
    [proposed, confirmed, resolved].filter((row) => !row.done),
  );

  await t.test("Home lists only the confirmed date from that read", async () => {
    const comingUp = dateRows(page);
    await comingUp.getByRole("link", { name: /LOI expiry/ }).waitFor();
    assert.equal(await comingUp.getByRole("link").count(), 1);
    assert.equal(await comingUp.getByText("Option window").count(), 0);
    assert.equal(await comingUp.getByText("Earnout").count(), 0);
  });

  await t.test("Month and Day chips open the matching date and exact deal", async () => {
    await page.goto(`${new URL(page.url()).origin}/calendar?mode=live&view=month&d=${today}`);
    await page
      .locator("#calAsOf")
      .getByText(/Updated/)
      .waitFor();
    const grid = page.locator("#calGrid");
    const sheet = page.locator("#dayPanel");
    for (const view of ["Month", "Day"]) {
      if (view === "Day") await page.getByRole("button", { name: "Today", exact: true }).click();
      for (const row of [proposed, confirmed]) {
        const chip = grid.getByRole("button", { name: new RegExp(row.kind) });
        const isProposed = row.status === "proposed";
        assert.equal(await chip.getByText(/Proposed/).isVisible(), isProposed, view);
        await chip.click();
        const selected = sheet.locator('[data-focus="true"]');
        const heading = selected.getByRole("heading", { name: new RegExp(row.kind) });
        assert.ok(await heading.isVisible());
        assert.equal((await heading.textContent())?.includes("Proposed"), isProposed);
        assert.equal(
          await selected.getByRole("link", { name: row.deal_name }).getAttribute("href"),
          `/deals?deal=${row.deal_id}`,
        );
        await sheet.getByRole("button", { name: "Close day" }).click();
      }
      assert.equal(await grid.getByText("Earnout").count(), 0);
    }
  });

  await t.test("Home still lists a legacy date with no status", async () => {
    await page.route("**/api/engine/calendar/critical-dates", (route) =>
      route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [legacy, resolved] } }),
    );
    await page.goto(`${new URL(page.url()).origin}/?mode=live`);
    await waitForHome(page);
    const comingUp = dateRows(page);
    await comingUp.getByRole("link", { name: /Lease expiration/ }).waitFor();
    assert.equal(await comingUp.getByRole("link").count(), 1);
  });
});

for (const [width, height] of [
  [390, 844],
  [1280, 640],
  [1440, 900],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Busy Today controls fit at ${width}x${height} in ${theme}`, async (t) => {
      const page = await openHome(t, width, height, [], comingUpDates, dashboard, undefined, { theme });
      await page.emulateMedia({ reducedMotion: "reduce" });
      const touch = width === 390;
      const destination = `/deals?deal=${id(101)}`;
      const scheduled = [
        { title: "Site call", start: "2026-11-25T15:00:00Z", end: "2026-11-25T15:15:00Z", open_url: destination },
        { title: "Lease call", start: "2026-11-25T15:15:00Z", end: "2026-11-25T15:30:00Z" },
        ...busyMeetings,
      ];
      await page.route("**/api/engine/home/today", (route) =>
        route.fulfill({
          json: {
            ok: true,
            schema_version: "home-today.v1",
            today,
            viewer: "joe",
            meetings: { state: "ready", items: scheduled },
            partners: [
              { slug: "joe", name: "Joe" },
              { slug: "dell", name: "Dell" },
            ],
            reminders: {
              state: "ready",
              late: [],
              upcoming: [
                { kind: "step", owner: "dell", title: "Confirm the suite", due_on: today, open_url: destination },
              ],
            },
          },
        }),
      );
      await page.goto(`${new URL(page.url()).origin}/invoices?mode=live`);
      const rail = page.getByRole("complementary", { name: "Today", exact: true });
      const toggle = page.getByRole("button", { name: "Today sidebar" });
      if ((await toggle.getAttribute("aria-expanded")) === "false")
        await (touch ? toggle.tap() : toggle.press("Enter"));
      const meeting = rail.locator("summary").filter({ hasText: "Site call" });
      await meeting.waitFor();
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      const assertReachable = async (target: Locator) => {
        await target.scrollIntoViewIfNeeded();
        const fit = await target.evaluate((node) => {
          const { left, top, width, height } = node.getBoundingClientRect();
          return {
            width,
            height,
            reachable: node.contains(document.elementFromPoint(left + width / 2, top + height / 2)),
          };
        });
        const minimum = touch ? 44 : 32;
        assert.ok(fit.width >= minimum && fit.height >= minimum && fit.reachable, JSON.stringify(fit));
      };
      await assertReachable(meeting);
      await (touch ? meeting.tap() : meeting.press("Enter"));
      const deal = rail.getByRole("link", { name: "Open deal", exact: true });
      assert.equal(await deal.getAttribute("href"), destination);
      await assertReachable(deal);
      const dell = rail.getByRole("button", { name: "Dell", exact: true });
      await assertReachable(dell);
      await (touch ? dell.tap() : dell.press("Enter"));
      assert.equal(await dell.getAttribute("aria-pressed"), "true");
      await assertReachable(rail.getByRole("link", { name: /Confirm the suite/ }));
      assert.ok(await rail.evaluate((node) => node.scrollWidth <= node.clientWidth));
    });
  }
}

test("Critical dates outside the next 14 days, or done, draw no Your Moves row and no top-bar pill", async (t) => {
  const page = await openHome(
    t,
    1440,
    900,
    [],
    [criticalDate(4, "2026-12-10"), { ...criticalDate(5, today), done: true }],
  );
  assert.equal(await dateRows(page).count(), 0);
  assert.equal(await page.getByRole("button", { name: /critical dates/i }).count(), 0);
});

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
] as const)
  test(`At ${width}x${height} a long reminder shows its whole title and full instruction on the row`, async (t) => {
    const page = await openHome(t, width, height);
    const row = page
      .getByRole("region", { name: "Your Moves", exact: true })
      .getByRole("article")
      .filter({ hasText: longTitle });
    const title = row.getByRole("heading", { level: 3 });
    const caption = row.locator(".inbox-why");
    assert.equal(await title.textContent(), longTitle);
    // A cut title never hides the full instruction behind a click: the row shows it in full.
    assert.equal(await caption.textContent(), `Example Dental · ${longInstruction}`);
    assert.ok(
      await caption.evaluate((node) => node.scrollHeight <= node.clientHeight + 1),
      "the full instruction is not clipped",
    );
    assert.ok(
      await title
        .locator("a")
        .evaluate(
          (node) =>
            node.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(node).lineHeight) &&
            node.scrollHeight <= node.clientHeight + 1,
        ),
      "the title wraps in full rather than cut to one line",
    );
    await row.getByRole("link", { name: longTitle }).click({ position: { x: 8, y: 8 } });
    const details = page.getByRole("region", { name: `Details for ${longTitle}` });
    await details.waitFor();
    await details.getByText(longInstruction, { exact: true }).waitFor();
    assert.equal(await title.evaluate((node) => node.scrollLeft), 0, "opening the row does not scroll its heading");
    const close = details.getByRole("button", { name: /^Close/ });
    assert.ok(
      await close.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length === 1;
      }),
      "Close stays on one line",
    );
  });

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
] as const)
  test(`At ${width}x${height} three copies of a long reminder show once and open with every covered name`, async (t) => {
    const names = ["Maya Example", "Sam Example", "Lee Example"];
    const grouped = card(50, longTitle, {
      context_label: names[0],
      why: longInstruction,
      merged_source_ids: [id(50), id(51), id(52)],
      covers: names.map((record_name, index) => ({
        item_id: `next_action:${id(50 + index)}`,
        base_version: "1:0:inbox",
        action_id: id(50 + index),
        action_version: 1,
        record_name,
      })),
    });
    const page = await openHome(t, width, height, [], comingUpDates, {
      ...dashboard,
      reminders: group([...dashboard.reminders.items, grouped]),
    });
    await page.getByRole("region", { name: "Your Moves", exact: true }).locator(".home-tile-title-btn").click();
    const dialog = page.getByRole("dialog", { name: "Your Moves" });
    const noDate = dialog.getByRole("region", { name: "No date", exact: true });
    const row = noDate.getByRole("article").filter({ hasText: "Covers 3 reminders" });
    assert.equal(await row.count(), 1);
    const title = row.getByRole("heading", { level: 3 });
    const caption = row.locator(".inbox-why");
    assert.equal(await title.textContent(), longTitle);
    assert.equal(
      await caption.textContent(),
      `Covers 3 reminders · Maya Example, Sam Example and Lee Example · ${longInstruction}`,
    );
    await row.getByRole("link", { name: longTitle }).click();
    const details = dialog.getByRole("region", { name: `Details for ${longTitle}` });
    await details.waitFor();
    await details.getByText(longInstruction, { exact: true }).waitFor();
    await details.getByText("Covers 3 reminders · Maya Example, Sam Example, Lee Example", { exact: true }).waitFor();
  });

test("An opened queue item opens in the Focus Modal and closes cleanly back to Home", async (t) => {
  const page = await openHome(t, 1440, 900);
  const inbox = page.getByRole("region", { name: "Email", exact: true });
  await inbox.getByRole("link", { name: "Send your reply to the sample practice" }).click();
  const dialog = page.getByRole("dialog", { name: "Action Queue" });
  const details = dialog.getByRole("region", { name: "Details for Send your reply to the sample practice" });
  await details.waitFor();
  await details.getByRole("button", { name: /^Close/ }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await details.count(), 0);
});

for (const [kind, fields] of [
  [
    "a vendor check-in",
    {
      title: "Check in with Sample Signs",
      context_label: "Sample Signs",
      open_url: `/relationships?node=party:${id(600)}&focus=next-step`,
      deal_id: null,
      record: `/relationships?node=party:${id(600)}&focus=next-step`,
    },
  ],
  [
    "a deal's next step",
    { title: "Send the sample site plan", record: `/deals?deal=${id(99)}&focus=next-step&step=${id(30)}` },
  ],
  [
    "a checklist item",
    {
      title: "Order the sample survey",
      primary_action: "Open checklist item",
      checklist_item_ref: `deal-item:${id(601)}`,
      record: `/deals?deal=${id(99)}&item=${id(601)}`,
    },
  ],
] as const)
  test(`Clicking ${kind} in Reminders opens it in the Focus Modal with a link to its record, never another page`, async (t) => {
    const reminder = card(30, fields.title, fields);
    const page = await openHome(t, 1440, 900, [], comingUpDates, {
      ...dashboard,
      reminders: group([...dashboard.reminders.items, reminder]),
    });
    const home = page.url();
    await page.getByRole("region", { name: "Your Moves", exact: true }).locator(".home-tile-title-btn").click();
    const dialog = page.getByRole("dialog", { name: "Your Moves" });
    await dialog.getByRole("link", { name: fields.title }).click();
    const details = dialog.getByRole("region", { name: `Details for ${fields.title}` });
    await details.waitFor();
    assert.equal(new URL(page.url()).pathname, new URL(home).pathname, "Home stays on screen");
    const links = await details
      .locator("a.inbox-source")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href")));
    assert.ok(links.includes(fields.record), `the pane links to ${fields.record}, not ${links}`);
  });

test("An opened reminder has its own Mark done, which saves it as the row's Mark done does", async (t) => {
  const page = await openHome(t, 1440, 900);
  const reminders = page.getByRole("region", { name: "Your Moves", exact: true });
  assert.equal(
    await reminders.getByRole("button", { name: "Mark done", exact: true }).first().isEnabled(),
    true,
    "the row's Mark done works while closed",
  );
  await reminders.getByRole("link", { name: "Call the sample practice" }).click({ position: { x: 8, y: 8 } });
  const details = page.getByRole("region", { name: "Details for Call the sample practice" });
  const saved = page.waitForRequest((request) => request.method() === "POST" && !!request.postData()?.includes(id(1)));
  await details.getByRole("button", { name: "Mark done", exact: true }).click();
  await saved;
});

test("On a phone an opened item covers the screen, and Back returns to the list where it was", async (t) => {
  const page = await openHome(t, 390, 844);
  const title = page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("link", { name: "Call the sample practice" });
  await title.scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollBy(0, 120));
  const scrolled = await page.evaluate(() => scrollY);
  assert.ok(scrolled > 0, "the list is scrolled");
  await title.click();
  const dialog = page.getByRole("dialog", { name: "Your Moves" });
  const details = dialog.getByRole("region", { name: "Details for Call the sample practice" });
  await details.waitFor();
  const tabs = (await page.locator("#appShell").boundingBox()) ?? assert.fail("the tab bar is not drawn");
  const modalBox = (await dialog.boundingBox()) ?? assert.fail("the focus modal is drawn");
  assert.deepEqual(
    modalBox,
    { x: 0, y: 0, width: 390, height: tabs.y },
    "the focus modal covers the screen above the tab bar",
  );
  await details.getByRole("button", { name: "Back", exact: true }).click();
  assert.equal(await details.count(), 0);
  assert.equal(await page.evaluate(() => scrollY), scrolled, "the list is where it was");
});

test("Escape closes an opened Inbox item and focus returns to its row", async (t) => {
  const page = await openHome(t, 1440, 900);
  const inbox = page.getByRole("region", { name: "Email", exact: true });
  await inbox.getByRole("link", { name: "Send your reply to the sample practice" }).click();
  const details = page.getByRole("region", { name: "Details for Send your reply to the sample practice" });
  await details.waitFor();
  await page.mouse.click(5, 5);
  await page.keyboard.press("Escape");
  await inbox.waitFor();
  assert.equal(await details.count(), 0);
  const focused = await page.evaluate(() => {
    const active = document.activeElement;
    return { tag: active?.tagName, row: active?.closest("[data-inbox-row]")?.textContent ?? null };
  });
  assert.match(focused.row ?? "", /Send your reply to the sample practice/, "focus is back on its row");
});

test("In light mode at 1440x900 Home and an opened item draw light grounds with readable text", async (t) => {
  const page = await openHome(t, 1440, 900);
  await page.addInitScript(() =>
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ theme: "light", walkthroughSeen: { joe: true } }),
    ),
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitForHome(page);
  const inbox = page.getByRole("region", { name: "Email", exact: true });
  await inbox.getByRole("link", { name: "Send your reply to the sample practice" }).click();
  const details = page.getByRole("region", { name: "Details for Send your reply to the sample practice" });
  await details.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
  const drawn = await details.evaluate((node) => {
    const channels = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const luminance = (color: string) => {
      const [r = 0, g = 0, b = 0] = channels(color).map((value) => {
        const unit = value / 255;
        return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ground = getComputedStyle(document.body).backgroundColor;
    const heading = getComputedStyle(node.querySelector("h4") ?? node).color;
    const [light, dark] = [luminance(ground), luminance(heading)].sort((a, b) => b - a);
    return { ground: luminance(ground), contrast: ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05) };
  });
  assert.ok(drawn.ground > 0.5, `the page ground is light, not ${drawn.ground}`);
  assert.ok(drawn.contrast >= 4.5, `the item heading reads at ${drawn.contrast}:1`);
  await page.screenshot({ path: join(process.cwd(), "node_modules/.cache/home-light-1440.png") });
});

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

for (const { label, rowId, detailSource, hasJump } of [
  {
    label: "jumps to the displayed copy of the answered email",
    rowId: id(704),
    detailSource: { ...busyReplyRead.source_activity, kind: "email" },
    hasJump: true,
  },
  {
    label: "uses the Inbox source when the detail omits it",
    rowId: answeredMessage.activity_id,
    detailSource: undefined,
    hasJump: true,
  },
  {
    label: "hides the jump when the thread has no answered email",
    rowId: id(704),
    detailSource: { ...busyReplyRead.source_activity, kind: "email", id: id(705) },
    hasJump: false,
  },
]) {
  test(`Home reply ${label}`, async (t) => {
    const inbox = group([
      {
        ...busyReply,
        source_activity: { kind: "email", id: rowId, happened_at: answeredMessage.happened_at },
        suggestions: [],
        merged_source_ids: [busyReplyId],
      },
    ]);
    const reviewReads = new Map([[busyReplyId, { ...busyReplyRead, source_activity: detailSource }]]);
    const page = await openHome(t, 1440, 900, [], comingUpDates, { ...dashboard, inbox }, undefined, {
      reviewReads,
    });
    await page.getByRole("link", { name: busyReplyTitle, exact: true }).click();
    const review = page.getByRole("region", { name: `Details for ${busyReplyTitle}` });
    await review.getByRole("button", { name: "Send reply", exact: true }).waitFor();
    const jump = review.getByRole("link", { name: "Jump to the source email", exact: true });
    assert.equal(await jump.count(), hasJump ? 1 : 0, "the jump requires the answered message");
    if (hasJump) {
      const messages = review.getByRole("region", { name: "Email thread" }).getByRole("article");
      const heading = messages.nth(1).getByRole("heading");
      await jump.click();
      assert.equal(await heading.and(page.locator(":focus")).count(), 1, "the jump focuses the answered message");
    }
  });
}

async function reviewTargetInView(target: Locator) {
  return target.evaluate((node) => {
    const { left, top, width, height } = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(left + width / 2, top + Math.min(height / 2, 20)));
  });
}

async function tabToReviewControl(target: Locator, label: string, key: "Tab" | "Shift+Tab" = "Tab") {
  for (let count = 0; count < 40 && !(await target.and(target.page().locator(":focus")).count()); count++) {
    await target.page().keyboard.press(key);
  }
  assert.equal(await target.and(target.page().locator(":focus")).count(), 1, `${key} reaches ${label}`);
  assert.ok(await reviewTargetInView(target), `${key} scrolls ${label} into view`);
}

async function swipeReviewTo(review: Locator, target: Locator, label: string) {
  const page = review.page();
  const input = await page.context().newCDPSession(page);
  try {
    for (let count = 0; count < 12 && !(await reviewTargetInView(target)); count++) {
      const panel = (await review.boundingBox()) ?? assert.fail("The review is visible");
      const box = (await target.boundingBox()) ?? assert.fail(`${label} is drawn`);
      const down = box.y > panel.y + panel.height / 2;
      const x = Math.round(panel.x + panel.width - 24);
      const y = Math.round(panel.y + panel.height * (down ? 0.8 : 0.2));
      const distance = Math.round(panel.height * (down ? -0.55 : 0.55));
      const start = Date.now() / 1000;
      await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }], timestamp: start });
      for (const step of [1, 2, 3, 4]) {
        await input.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: y + Math.round((distance * step) / 4) }],
          timestamp: start + step * 0.05,
        });
      }
      // Lift after a stationary finger, so momentum cannot carry a reached control out of view.
      await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [], timestamp: start + 0.4 });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    assert.ok(await reviewTargetInView(target), `Swiping the review brings ${label} into view`);
  } finally {
    await input.detach();
  }
}

for (const [width, height] of [
  [390, 844],
  [1280, 640],
  [1440, 900],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    for (const input of ["keyboard", "touch"] as const) {
      test(`Busy Home keeps reply controls reachable at ${width}x${height} in ${theme} with ${input}`, async (t) => {
        const touch = input === "touch";
        const page = await openHome(t, width, height, [], comingUpDates, busyHome, undefined, {
          theme,
          touch: touch || width === 390,
          reviewReads: busyReviewReads,
        });
        assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
        const reminders = page.getByRole("region", { name: "Your Moves", exact: true });
        assert.equal(await reminders.getByRole("heading", { level: 2 }).textContent(), "Your Moves 23 · 17 late");
        const inbox = page.getByRole("region", { name: "Email", exact: true });
        // Stacked on a phone the queue previews four rows; on a computer its tile scrolls every row.
        assert.equal(await inbox.getByRole("article").count(), width === 390 ? 4 : 30);
        const assertHomeFits = async () => {
          assert.ok(
            await page.evaluate(() => {
              const page = document.documentElement;
              return page.scrollWidth <= page.clientWidth;
            }),
            "Home has no horizontal scroll",
          );
        };
        await assertHomeFits();

        const opener = inbox.getByRole("link", { name: busyReplyTitle, exact: true });
        await (touch ? opener.tap() : opener.press("Enter"));
        const dialog = page.getByRole("dialog", { name: "Action Queue" });
        const review = dialog.getByRole("region", { name: `Details for ${busyReplyTitle}` });
        const detailScroller = dialog.locator(".home-focus-detail");
        const send = review.getByRole("button", { name: "Send reply", exact: true });
        await send.waitFor();
        assert.equal(await page.locator("button.inbox-primary:visible").and(send).count(), 1);
        assert.equal(await page.locator("button.inbox-primary:visible").count(), 1);
        const email = review.getByRole("region", { name: "Email thread" });
        const messages = email.getByRole("article");
        assert.equal(await messages.count(), 3);
        const sourceMessage = messages.nth(1);
        assert.equal(await sourceMessage.locator("p").first().textContent(), authoredParagraphs);
        const history = sourceMessage.getByText(earlierText, { exact: true });
        assert.equal(await history.isVisible(), false);
        const disclosure = sourceMessage.getByRole("button", { name: "Show earlier text" });
        const reach = (target: Locator, label: string) =>
          touch ? swipeReviewTo(detailScroller, target, label) : tabToReviewControl(target, label);
        await reach(disclosure, "Show earlier text");
        await (touch ? disclosure.tap() : page.keyboard.press("Enter"));
        await history.waitFor();
        const to = review.getByText("To: sam@example.test", { exact: true });
        const cc = review.getByText("CC: maya@example.test", { exact: true });
        for (const recipient of [to, cc]) {
          if (touch) await swipeReviewTo(detailScroller, recipient, "recipient");
          else await recipient.scrollIntoViewIfNeeded();
          assert.ok(await reviewTargetInView(recipient), "the recipient is readable");
        }
        await reach(send, "Send reply");
        assert.ok(await send.isEnabled());
        assert.ok(await detailScroller.evaluate((node) => node.scrollTop > 0), "the review scrolled to Send reply");
        for (const target_name of busySuggestions.map(({ target_name }) => target_name)) {
          const suggestion = review
            .getByRole("region", { name: "Next step", exact: true })
            .filter({ hasText: target_name });
          await reach(suggestion.getByRole("button", { name: "Accept", exact: true }), target_name);
        }
        assert.ok(
          await detailScroller.evaluate((node) => node.scrollWidth <= node.clientWidth),
          "the review has no horizontal scroll",
        );
        await assertHomeFits();

        const sourceLink = review.getByRole("link", { name: "Jump to the source email", exact: true });
        assert.equal(await sourceLink.count(), 1, "the reply names an exact in-pane source");
        const fragment = (await sourceLink.getAttribute("href")) ?? "";
        assert.ok(fragment.startsWith("#"));
        const sourceHeading = sourceMessage.getByRole("heading");
        assert.equal(
          await sourceHeading.getAttribute("id"),
          fragment.slice(1),
          "the link targets the answered message",
        );
        if (touch) {
          const bounds = (await sourceLink.boundingBox()) ?? assert.fail("the source link is drawn");
          assert.ok(bounds.height >= 44, "the source link has a full touch target");
          await swipeReviewTo(detailScroller, sourceLink, "the source email link");
        } else await tabToReviewControl(sourceLink, "the source email link", "Shift+Tab");
        const homeUrl = page.url();
        await (touch ? sourceLink.tap() : page.keyboard.press("Enter"));
        assert.equal(page.url(), homeUrl, "the source jump stays inside the review");
        assert.equal(
          await sourceHeading.and(page.locator(":focus")).count(),
          1,
          "the jump focuses the answered message",
        );
        assert.ok(await reviewTargetInView(sourceHeading), "the source heading is in view after the jump");

        if (touch) {
          const close = review.getByRole("button", { name: /^(Close review|Back)$/ });
          await swipeReviewTo(detailScroller, close, "Close review");
          await close.tap();
        } else await page.keyboard.press("Escape");
        await review.waitFor({ state: "detached" });
        assert.equal(
          await opener.and(page.locator(":focus")).count(),
          1,
          "closing returns focus to the exact Inbox row",
        );
      });
    }
  }
}

test("On a phone the Email column previews its first rows and opens all items in the Focus Modal", async (t) => {
  const inboxRows = [1, 2, 3, 4, 5, 6].map((n) => reply(30 + n, `Send your reply to sample practice ${n}`));
  const page = await openHome(t, 390, 844, [], comingUpDates, { ...dashboard, inbox: group(inboxRows) });
  const inbox = page.getByRole("region", { name: "Email", exact: true });
  assert.equal(await inbox.getByRole("article").count(), 4);
  await inbox.locator(".home-tile-title-btn").click();
  const dialog = page.getByRole("dialog", { name: "Action Queue" });
  assert.equal(await dialog.getByRole("article").count(), 6);
});

for (const [width, height] of [
  [1024, 768],
  [1236, 772],
] as const)
  test(`At ${width}x${height} Home stacks while the walkthrough takes room beside the rail, then restores the Bento grid`, async (t) => {
    const inboxRows = [1, 2, 3, 4, 5, 6].map((n) => reply(30 + n, `Send your reply to sample practice ${n}`));
    const page = await openHome(t, width, height, [], comingUpDates, { ...dashboard, inbox: group(inboxRows) });
    await page.getByRole("region", { name: "Home actions", exact: true }).waitFor();
    const layout = () =>
      page.evaluate(() => {
        const tiles = [...document.querySelectorAll(".home-bento-grid .home-slice")];
        return {
          lefts: new Set(tiles.map((tile) => Math.round(tile.getBoundingClientRect().left))).size,
          overflowing: tiles.filter((tile) => tile.scrollWidth > tile.clientWidth + 1).map((tile) => tile.ariaLabel),
        };
      });
    const before = await layout();
    assert.ok(
      before.lefts >= 2 && before.overflowing.length === 0,
      `multi-column Bento before walkthrough: ${JSON.stringify(before)}`,
    );
    await page.locator("#selfAvatar").click();
    await page.getByRole("button", { name: "How DoctorCRE works", exact: true }).click();
    await page.waitForFunction(() => {
      const tiles = [...document.querySelectorAll(".home-bento-grid .home-slice")];
      return new Set(tiles.map((tile) => Math.round(tile.getBoundingClientRect().left))).size === 1;
    });
    assert.deepEqual(
      await layout(),
      { lefts: 1, overflowing: [] },
      "one column with no tile cut off beside the walkthrough",
    );
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => {
      const tiles = [...document.querySelectorAll(".home-bento-grid .home-slice")];
      return new Set(tiles.map((tile) => Math.round(tile.getBoundingClientRect().left))).size >= 2;
    });
    const after = await layout();
    assert.ok(
      after.lefts >= 2 && after.overflowing.length === 0,
      `multi-column Bento restored: ${JSON.stringify(after)}`,
    );
  });

const ownDashboardUrl = "**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6";
const coveredGroupTitle = "Follow up on the sample tour";
const coveredTarget = (n: number, version: number, name: string) => ({
  item_id: `next_action:${id(n)}`,
  action_id: id(n),
  action_version: version,
  base_version: `${version}:0:inbox`,
  record_name: name,
});
const coveredFirst = coveredTarget(801, 7, "Example Dental");
const coveredSecond = coveredTarget(802, 13, "Example Therapy");
const coveredHold = coveredTarget(803, 20, "Example Vision");
const ineligible = {
  ...coveredTarget(804, 30, "Example Podiatry"),
  item_id: `capture_post_call_action:${id(804)}`,
};
const coveredGroup = (version: number, taken: boolean) =>
  card(801, coveredGroupTitle, {
    ...coveredFirst,
    action_version: version,
    primary_action: "Take this",
    covers: [{ ...coveredFirst, action_version: version }, ...(taken ? [] : [coveredSecond]), ineligible],
  });
const coveredHoldCard = card(803, "Check the sample survey", {
  ...coveredHold,
  section: "held",
  hold_until: "2026-12-01T15:00:00Z",
  returns_at: "2026-12-01T15:00:00Z",
  waiting_reason: "On hold",
  primary_action: null,
  covers: [coveredHold],
});

async function expectHeldCoveredStep(home: Locator, width: number) {
  const waiting = home.getByRole("region", { name: "In motion and waiting" });
  const held = waiting.getByRole("article").filter({ hasText: coveredHoldCard.title });
  await held.getByText("On hold", { exact: true }).waitFor({ timeout: 3000 });
  const take = held.getByRole("button", { name: "Take this for Example Vision", exact: true });
  await take.click({ trial: true, timeout: 3000 });
  const box = (await take.boundingBox()) ?? assert.fail("The held step's Take this button is visible");
  assert.ok(box.x >= 0 && box.x + box.width <= width, "The button fits the viewport");
}

for (const [width, theme, actor] of [
  [390, "light", "joe"],
  [390, "dark", "dell"],
  [1440, "light", "dell"],
  [1440, "dark", "joe"],
] as const) {
  test(`Covered Home takes only exact shared steps at ${width}px in ${theme}`, async (t) => {
    const page = await openHome(t, width, 900, [], comingUpDates, busyHome, undefined, { theme, actor });
    const partner = actor === "joe" ? "Dell" : "Joe";
    const actorId = id(actor === "joe" ? 1 : 2);
    const coveredHome = page.getByRole("region", { name: "Covered Home" });
    let version = 7;
    let taken = false;
    let coveredReads = 0;
    let ownReads = 0;
    const forbidden: string[] = [];
    const requests: { path: string; method: string; csrf: string | undefined; body: unknown }[] = [];
    await page.route(`${ownDashboardUrl}&cover=other`, (route) => {
      coveredReads++;
      return route.fulfill({
        json: {
          ...dashboard,
          cover: { user_id: id(actor === "joe" ? 2 : 1), name: partner },
          reminders: group([coveredGroup(version, taken)]),
          inbox: group([]),
          waiting: group([coveredHoldCard]),
        },
      });
    });
    await page.route(ownDashboardUrl, (route) => {
      ownReads++;
      return route.fulfill({
        json: {
          ...busyHome,
          reminders: group(taken ? [card(802, "Follow up on the sample tour for Example Therapy")] : []),
        },
      });
    });
    await page.route("**/api/engine/next-steps/*/take", (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      requests.push({
        path,
        method: request.method(),
        csrf: request.headers()["x-carr-csrf"],
        body: request.postDataJSON(),
      });
      if (path.endsWith(`/${id(801)}/take`)) {
        version = 8;
        return route.fulfill({ status: 409, json: { error: "version_conflict", current_version: version } });
      }
      if (path.endsWith(`/${id(803)}/take`))
        return route.fulfill({ status: 409, json: { error: "open_step_exists", next_step_id: id(805) } });
      if (path.endsWith(`/${id(802)}/take`)) {
        if (!taken) {
          taken = true;
          return route.fulfill({ status: 503, json: { error: "response_unavailable" } });
        }
        return route.fulfill({
          json: { next_step_id: id(802), owner_party_id: actorId, change_id: 42, replayed: true },
        });
      }
      return route.fulfill({ status: 404, json: { error: "not_found" } });
    });
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        /^\/api\/engine\/(?:home\/marks|reply-drafts|proposals|doc\/)/.test(path) ||
        (path === "/mcp" && /save-engine-home-mark|read-engine-home-(?:card|draft)/.test(request.postData() ?? ""))
      )
        forbidden.push(path);
    });

    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    await page.locator("#selfAvatar").click();
    await page
      .locator("#accountMenu")
      .getByRole("button", { name: `Cover ${partner}` })
      .click({ timeout: 3000 });
    await coveredHome.getByRole("heading", { name: `Covering ${partner}’s shared work` }).waitFor();
    const returnHome = coveredHome.getByRole("button", { name: "Return to my Home" });
    assert.ok(await returnHome.isVisible());
    assert.equal(await page.getByRole("region", { name: "Email", exact: true }).count(), 0);
    assert.equal(await page.getByText(busyReplyTitle, { exact: true }).count(), 0);
    const markControls = coveredHome.getByRole("button", {
      name: /^(Flag|Snooze|Wake|Dismiss|Drop|Mark done|Send reply|Review reply|Talk to Doc)\b/,
    });
    assert.equal(await markControls.count(), 0);
    const shared = coveredHome.getByRole("region", { name: "Reminders", exact: true });
    const take = (record: string) => coveredHome.getByRole("button", { name: `Take this for ${record}`, exact: true });
    for (const name of ["Example Dental", "Example Therapy"]) {
      assert.ok(await shared.getByText(name, { exact: true }).isVisible());
      assert.ok(await take(name).isVisible());
    }
    assert.equal(await take("Example Podiatry").count(), 0);
    await expectHeldCoveredStep(coveredHome, width);

    const expectTake = (index: number, actionId: string, baseVersion: number) => {
      const request = requests[index];
      assert.equal(request?.path, `/api/engine/next-steps/${actionId}/take`);
      assert.equal(request.method, "POST");
      assert.equal(request.csrf, "synthetic");
      const body = request.body;
      assert.ok(body && typeof body === "object" && "base_version" in body);
      assert.match(JSON.stringify(body), /"idempotency_key":"[0-9a-f-]{36}"/);
      assert.deepEqual(Object.keys(body).sort(), ["base_version", "idempotency_key"]);
      assert.equal(body.base_version, baseVersion);
    };
    const firstRead = coveredReads;
    await take("Example Dental").click();
    await coveredHome
      .getByRole("alert")
      .filter({ hasText: /step changed/i })
      .waitFor({ timeout: 3000 });
    expectTake(0, id(801), 7);
    assert.ok(coveredReads > firstRead, "the stale step causes a covered read");
    assert.ok(await take("Example Dental").isVisible());
    assert.equal(ownReads, 0);

    const nextRead = coveredReads;
    await take("Example Vision").click();
    await coveredHome
      .getByRole("alert")
      .filter({ hasText: /already have an open step/i })
      .waitFor({ timeout: 3000 });
    expectTake(1, id(803), 20);
    assert.ok(coveredReads > nextRead, "an existing open step causes a covered read");
    assert.ok(await take("Example Vision").isVisible());
    assert.equal(taken, false);

    await take("Example Therapy").click();
    const retry = coveredHome.getByRole("button", { name: "Retry same request" });
    await retry.waitFor({ timeout: 3000 });
    expectTake(2, id(802), 13);
    assert.equal(requests.length, 3, "the browser waits for a partner to retry");
    await retry.click();
    await take("Example Therapy").waitFor({ state: "detached", timeout: 3000 });
    assert.deepEqual(requests[3], requests[2], "the retry uses the same step, version and idempotency key");
    assert.deepEqual(forbidden, []);
    assert.equal(requests.length, 4);
    await returnHome.click();
    await waitForHome(page);
    await page.getByText("Follow up on the sample tour for Example Therapy", { exact: true }).waitFor();
    assert.ok(ownReads > 0, "returning reads your Home without cover");
    assert.ok(await page.getByRole("region", { name: "Email", exact: true }).isVisible());
    assert.equal(await coveredHome.count(), 0);
  });

  test(`Covered Home opens a held exact card and keeps private links unavailable at ${width}px in ${theme}`, async (t) => {
    const page = await openHome(t, width, 900, [], comingUpDates, busyHome, undefined, { theme, actor });
    const coveredHome = page.getByRole("region", { name: "Covered Home" });
    const paths: string[] = [];
    const exactId = coveredHold.item_id;
    const privateId = `reply_draft:${busyReplyId}`;
    await page.route(`${ownDashboardUrl}&cover=other`, (route) =>
      route.fulfill({
        json: {
          ...dashboard,
          cover: actor === "joe" ? { user_id: id(2), name: "Dell" } : { user_id: id(1), name: "Joe" },
          reminders: group([]),
          inbox: group([]),
          waiting: group([]),
        },
      }),
    );
    await page.route("**/api/engine/home/cards/*", (route) => {
      const url = new URL(route.request().url());
      paths.push(decodeURIComponent(url.pathname) + url.search);
      return route.fulfill(
        decodeURIComponent(url.pathname).endsWith(exactId) && url.search === "?cover=other"
          ? { json: coveredHoldCard }
          : { status: 404, json: { error: "not_found" } },
      );
    });
    await page.goto(`${new URL(page.url()).origin}/?mode=live&cover=other&card=${exactId}`);
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    await expectHeldCoveredStep(coveredHome, width);
    assert.deepEqual(paths, [`/api/engine/home/cards/${exactId}?cover=other`]);

    await page.goto(`${new URL(page.url()).origin}/?mode=live&cover=other&card=${privateId}`);
    await coveredHome.getByText("This shared step is unavailable.").waitFor({ timeout: 3000 });
    assert.equal(await page.getByRole("region", { name: "Email", exact: true }).count(), 0);
    assert.equal(await coveredHome.getByRole("button", { name: /Take this|Review|Send/ }).count(), 0);
    assert.ok(paths.every((path) => path.endsWith("?cover=other")));
    await coveredHome.getByRole("button", { name: "Return to my Home" }).click();
    await waitForHome(page);
  });
}

for (const view of ["row", "detail"] as const)
  test(`Home shows snoozed checklist progress read-only in the Waiting ${view}`, async (t) => {
    const progress = stepItemProgressFixture(id(179));
    const title = "Prepare the sample packet";
    const home = {
      ...dashboard,
      waiting: group([
        card(179, title, {
          ...progress.read(),
          action_version: progress.version,
          section: "snoozed",
          disposition: "snoozed",
          snoozed_until: "2026-12-01T15:00:00Z",
          primary_action: null,
        }),
      ]),
    };
    const page = await openHome(t, 1440, 900, [], [], home, undefined, {
      configure: async (page) => {
        await page.route(`**${progress.path}*/progress`, async (route) => {
          const item = new URL(route.request().url()).pathname.split("/").at(-2) ?? "";
          const response = progress.save(item, route.request().postDataJSON());
          await route.fulfill({ status: response.status, json: await response.json() });
        });
      },
    });
    const waiting = page.getByRole("region", { name: "Your Moves" });
    const row = waiting.getByRole("article").filter({ hasText: title });
    if (view === "row") {
      // Home rows carry no checkboxes; the checklist opens with the step.
      await row.waitFor();
      assert.equal(await row.getByRole("checkbox").count(), 0);
      return;
    }
    await row.getByRole("link", { name: title, exact: true }).click();
    const scope = page.getByRole("region", { name: `Details for ${title}` });
    await scope.getByText("0 of 3 done", { exact: true }).waitFor();
    const item = scope.getByRole("checkbox", { name: "Send the sample plan", exact: true }).first();
    assert.equal(await item.isDisabled(), true, `The snoozed item is read-only in its ${view}`);
    await item.press("Space");
    assert.equal(await item.isChecked(), false);
    assert.deepEqual(progress.writes, []);
  });

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
  [390, 844],
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`Home step items fit at ${width}x${height} in ${theme}`, async (t) => {
      const stepId = id(179);
      const progress = stepItemProgressFixture(stepId);
      let done = false;
      const title = "Prepare the sample packet";
      const readStep = () =>
        card(179, title, {
          ...progress.read(),
          due_on: today,
          action_version: progress.version + Number(done),
          ...(done && { source_state: "done", section: "done", completed_at: "2026-11-25T18:00:00Z" }),
        });
      const page = await openHome(t, width, height, [], [], dashboard, undefined, {
        theme,
        configure: async (page) => {
          await page.route(ownDashboardUrl, (route) =>
            route.fulfill({
              json: { ...dashboard, reminders: group(done || progress.ended ? [] : [readStep()]), waiting: group([]) },
            }),
          );
          await page.route(`**${progress.path}*/progress`, async (route) => {
            const item = new URL(route.request().url()).pathname.split("/").at(-2) ?? "";
            const response = progress.save(item, route.request().postDataJSON());
            await route.fulfill({ status: response.status, json: await response.json() });
          });
          await page.route("**/mcp", async (route) => {
            const request = route.request().postDataJSON();
            const { name, arguments: args } = request.params;
            let payload: unknown;
            if (name === "end-engine-home-step") {
              assert.equal(args.id, stepId);
              assert.equal(args.base_version, progress.version);
              assert.equal(args.resolution, "done");
              done = true;
              payload = { next_step_id: stepId, status: "done", change_id: progress.version + 1 };
            } else if (name === "read-home-inbox-v5") {
              payload = {
                ok: true,
                schema_version: "home-inbox.v5",
                truncated: false,
                limit: 1000,
                working_collapsed: true,
                engine_marks: true,
                items: [readStep()],
              };
            } else return route.fallback();
            await route.fulfill({
              json: {
                jsonrpc: "2.0",
                id: request.id,
                result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
              },
            });
          });
        },
      });
      // The step's checklist lives in the opened step, never as checkboxes on the Home row.
      const row = page.getByRole("region", { name: "Your Moves" }).getByRole("article").filter({ hasText: title });
      assert.equal(await row.getByRole("checkbox").count(), 0);
      const open = () => row.getByRole("link", { name: title, exact: true }).click({ position: { x: 8, y: 8 } });
      await open();
      const detail = page.getByRole("region", { name: `Details for ${title}` });
      await verifyStepItemLayout(page, detail, width, theme);
      if (width === 1440 && theme === "light")
        await verifyStepItemSaves(
          page,
          detail,
          progress,
          async () => {
            assert.equal(done, false);
            await detail.getByRole("button", { name: "Mark done", exact: true }).click();
            await row.waitFor({ state: "hidden" });
            assert.equal(done, true);
          },
          open,
        );
      if (width === 1440 && theme === "dark")
        await verifyStepEnded(page, detail, progress, detail.locator(".step-checklist"));
    });

// Home's own + Add left its date row: the shell's Quick add is the one add control at every size.
for (const [width, height, touch] of [
  [390, 844, true],
  [740, 390, true],
  [844, 390, true],
  [700, 900, false],
  [1280, 720, false],
  [1440, 900, false],
] as const)
  test(`Home shows one Quick add control in its bar at ${width}x${height}`, async (t) => {
    const page = await openHome(t, width, height, [], comingUpDates, dashboard, undefined, { touch });
    const shown = await page.evaluate(() =>
      [...document.querySelectorAll("[data-quick-add-trigger]")]
        .filter((control) => {
          const box = control.getBoundingClientRect();
          return control.checkVisibility({ visibilityProperty: true }) && box.width > 0 && box.height > 0;
        })
        .map((control) => control.getAttribute("aria-label")),
    );
    assert.deepEqual(shown, ["Quick add"]);
  });

// WCAG 2.2 SC 1.4.3: every category tag's words hold 4.5:1 against the tag as drawn on its tile, in every theme.
for (const theme of ["dark", "light"] as const)
  for (const assist of [false, true])
    test(`Home category tags hold 4.5:1 in ${theme}${assist ? " with Color Assist" : ""}`, async (t) => {
      const call = card(52, "Send the sample call notes", { kind_label: "Call follow-up" });
      const page = await openHome(
        t,
        1440,
        900,
        [],
        comingUpDates,
        { ...dashboard, reminders: group([...dashboard.reminders.items, call]) },
        undefined,
        {
          theme,
          configure: async (page) => {
            await page.addInitScript((on) => localStorage.setItem("dealroom-color-assist", on ? "on" : "off"), assist);
          },
        },
      );
      const ratios = await page.locator(".home-columns .home-tag").evaluateAll((tags) => {
        const rgba = (color: string) => {
          const parts = (color.match(/[\d.]+/g) ?? []).map(Number);
          const scale = color.startsWith("color(") ? 1 : 255;
          const [r = 0, g = 0, b = 0] = parts.slice(0, 3).map((value) => value / scale);
          return { r, g, b, a: parts.length > 3 ? (parts[3] ?? 1) : 1 };
        };
        const luminance = ({ r, g, b }: { r: number; g: number; b: number }) =>
          [r, g, b]
            .map((unit) => (unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4))
            .reduce((sum, value, index) => sum + value * ([0.2126, 0.7152, 0.0722][index] ?? 0), 0);
        return tags.map((tag) => {
          const tile = rgba(getComputedStyle(tag.closest(".home-bento-tile") ?? tag).backgroundColor);
          const fill = rgba(getComputedStyle(tag).backgroundColor);
          const ground = {
            r: fill.r * fill.a + tile.r * (1 - fill.a),
            g: fill.g * fill.a + tile.g * (1 - fill.a),
            b: fill.b * fill.a + tile.b * (1 - fill.a),
          };
          const [light = 0, dark = 0] = [luminance(rgba(getComputedStyle(tag).color)), luminance(ground)].sort(
            (a, b) => b - a,
          );
          return { tag: tag.className, ratio: (light + 0.05) / (dark + 0.05) };
        });
      });
      const tones = new Set(ratios.map(({ tag }) => tag));
      for (const tone of ["home-tag-date", "home-tag-danger", "home-tag-step", "home-tag-call", "home-tag-waiting"])
        assert.ok(
          [...tones].some((tag) => tag.includes(tone)),
          `${tone} is drawn`,
        );
      for (const { tag, ratio } of ratios) assert.ok(ratio >= 4.5, `${tag} reads at ${ratio.toFixed(2)}:1`);
    });
