import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import { buildArtifact } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer } from "./fixture-probe.ts";

let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
before(async () => {
  const outDir = temporaryDirectory("home-reminders-title-");
  await buildArtifact({ root: process.cwd(), outDir });
  server = await ownedFixtureServer({ root: join(outDir, "site") });
});
after(() => server?.close());

const today = "2026-11-25";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const title = "Ask the sample landlord to confirm terms and the parking options before Friday";

const reminderAt = (n: number) => {
  const dealId = n === 1 ? id(99) : id(9000 + n);
  return {
    item_id: `next_action:${id(n)}`,
    card_id: `next_action:${id(n)}`,
    source_type: "next_action",
    source_id: id(n),
    source_version: "1",
    base_version: "1:0:inbox",
    source_state: "needs_attention",
    title: n === 1 ? title : `${title}, item ${n}`,
    why: "The sample practice asked for it",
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
  };
};
const reminder = reminderAt(1);

const inboxItem = {
  ...reminder,
  item_id: `suggestion:${id(2)}`,
  card_id: `suggestion:${id(2)}`,
  source_type: "email_proposal",
  source_id: id(2),
  title: "Send your reply to the sample practice",
  action_id: null,
  action_version: null,
  deal_id: null,
  open_url: null,
  kind_label: "Suggestion",
  primary_action: "Review suggestions",
  tile: "inbox",
  merged_source_ids: [id(2)],
};

const dashboardWith = (reminders: (typeof reminder)[]) => ({
  ok: true,
  schema_version: "home-inbox.v6",
  home_mark_drop: true,
  home_proposal_drop: true,
  reminders: { count: reminders.length, items: reminders },
  inbox: { count: 1, items: [inboxItem] },
  waiting: { count: 0, items: [] },
});

async function openHome(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  { reminders = 1, hasTouch = false, width = 1024, timezoneId = "America/Chicago", time = "2026-11-25T16:00:00Z" } = {},
) {
  const items = Array.from({ length: reminders }, (_, n) => reminderAt(n + 1));
  const context = await browser.newContext({
    viewport: { width, height: 768 },
    timezoneId,
    hasTouch,
  });
  const page = await context.newPage();
  await page.clock.setFixedTime(new Date(time));
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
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
    route.fulfill({ json: dashboardWith(items) }),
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
          items: [{ title: "Sample site visit", start: "2026-11-25T20:00:00Z", end: "2026-11-25T21:00:00Z" }],
        },
      },
    }),
  );
  await page.route("**/api/engine/weekly-reviews?week_of=2026-11-23", (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [] } }),
  );
  await page.route("**/mcp", async (route) => {
    const call = route.request().postDataJSON();
    const payload =
      call.params.name === "deal-room-board"
        ? { board_from_engine: true, deals: [] }
        : call.params.name === "lead-board"
          ? { schema_version: "lead-workspace.v1", generated_at: "2026-11-25T15:00:00Z", leads: [] }
          : {
              schema_version: "quiet-follow-ups.v1",
              cadence: { lead_days: 45, vendor_days: 90 },
              proposals: [],
              sent: false,
              tasks_created: false,
            };
    await route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: call.id,
        result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
      },
    });
  });
  await page.goto(`${server.origin}/?mode=live`);
  const region = page.getByRole("region", { name: "Your Moves", exact: true });
  await region.waitFor();
  await page.waitForFunction(() => !document.querySelector(".home-placeholder"));
  return { page, region };
}

test("Long move titles fit the queue and keep their full text in Details", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, region } = await openHome(browser, { width: 1024 });
  const row = region.locator(".home-move-row").first();
  const title = (await row.locator(".v2-row-title").textContent())?.trim();
  assert.ok(title);
  assert.equal(await row.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
  await row.click();
  await page.getByRole("heading", { name: title, exact: true }).waitFor();
  assert.equal(await row.getByRole("button", { name: "Drop", exact: true }).count(), 0);
  await page.locator(".v2-pane-actions").getByRole("button", { name: "Drop card", exact: true }).waitFor();
});

async function verifyTypedSnooze(t: TestContext, width: number) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, region } = await openHome(browser, {
    width,
    timezoneId: "Asia/Tokyo",
    time: "2027-03-14T05:59:59Z",
  });
  const writes: unknown[] = [];
  const until = "2027-03-14T13:00:00.000Z";
  const item = {
    ...reminder,
    snoozed_until: until,
    disposition: "snoozed",
    section: "snoozed",
    tile: "waiting",
    base_version: "1:1:snoozed",
  };
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    writes.length
      ? route.fulfill({ json: { ...dashboardWith([]), waiting: { count: 1, items: [item] } } })
      : route.fallback(),
  );
  await page.route("**/mcp", (route) => {
    const call = route.request().postDataJSON();
    let payload: unknown;
    if (call.params.name === "save-engine-home-mark") {
      writes.push(call.params.arguments);
      payload = {
        ok: true,
        item_id: item.item_id,
        base_version: item.base_version,
        previous: { disposition: null, snoozed_until: null },
      };
    } else if (call.params.name === "read-home-inbox-v5" && writes.length) {
      payload = {
        ok: true,
        schema_version: "home-inbox.v5",
        truncated: false,
        limit: 1000,
        working_collapsed: true,
        engine_marks: true,
        items: [item],
      };
    } else return route.fallback();
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: call.id,
        result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
      },
    });
  });
  await region.locator(".home-move-row").first().click();
  const snooze = page.locator(".home-focus-host .v2-pane-actions").getByRole("button", { name: "Snooze", exact: true });
  await snooze.click();
  const dialog = page.getByRole("dialog", { name: "Snooze cards" });
  await dialog.getByText("Pick a time", { exact: true }).click({ timeout: 10_000 });
  const input = dialog.getByRole("textbox", { name: "Type a date" });
  const save = dialog.getByRole("button", { name: "Snooze until this day" });

  await input.fill("fri");
  assert.equal(await dialog.getByRole("status").textContent(), "Choose or type a specific date.");
  assert.equal(await save.isDisabled(), true);
  await input.fill("mar 14");
  assert.equal(await dialog.getByRole("status").textContent(), "Sunday, March 14, 2027");
  assert.equal(writes.length, 0);

  await save.click();
  await page
    .getByRole("button", { name: "Undo", exact: true })
    .waitFor({ timeout: 10_000 })
    .catch(async () => {
      assert.fail(
        `Snooze did not complete. Writes: ${writes.length}. ${await page.getByRole("alert").allTextContents()}`,
      );
    });
  assert.equal(writes.length, 1);
  const [write] = writes;
  assert.ok(write && typeof write === "object" && "until" in write && "action" in write && "item_id" in write);
  assert.equal(write.until, until);
  assert.equal(write.action, "snooze");
  assert.equal(write.item_id, reminder.item_id);
}

for (const width of [390, 1440]) {
  test(`Home previews a typed Snooze day and saves its 8 AM return at ${width}px`, { timeout: 90_000 }, (t) =>
    verifyTypedSnooze(t, width),
  );
}
