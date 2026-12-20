import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { meetingPrep } from "./fixtures/home-meeting-prep.ts";
import {
  busyReplyRead,
  card,
  dashboard,
  group,
  id,
  openHome,
  prepareHomeColumnsArtifact,
  reply,
} from "./home-columns-fixture.ts";

prepareHomeColumnsArtifact();

test("Home opens in Desk with no view switch, even on a device that saved Memo", async (t) => {
  const page = await openHome(t, 1280, 640, [], [], undefined, {
    configure: async (page) => {
      await page.addInitScript(() => localStorage.setItem("doctorcre.home.view", "memo"));
    },
  });
  await expect(page.getByRole("region", { name: "Selected move" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Filter Your Moves" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Day Ribbon" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Ask Doc/ })).toBeVisible();
  await expect(page.getByRole("group", { name: "Home view" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Memo", exact: true })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Memo", exact: true })).toHaveCount(0);
  await expect(page.locator(".home-workspace[data-view]")).toHaveCount(0);
});

const today = "2026-12-14";
const morning = `${today}T14:05:00Z`;
const meetings = [
  { title: "Expansion call", start: `${today}T16:30:00Z`, end: `${today}T17:15:00Z` },
  { title: "Lease review", start: `${today}T19:30:00Z`, end: `${today}T20:00:00Z` },
];
const harborview = card(301, "Send the revised floor plan", {
  context_label: "Harborview Family Dental",
  deal_id: id(311),
  estimated_fee: 18_400,
  due_on: today,
});
const brightwater = {
  ...reply(302, "Re: Suite 300 counter"),
  item_id: `reply_draft:${id(302)}`,
  card_id: `reply_draft:${id(302)}`,
  reply_draft_id: id(302),
  reply_draft_status: "pending",
  context_label: "Brightwater Pediatrics",
  display_deal: { id: id(312), name: "Brightwater Pediatrics" },
  estimated_fee: 54_200,
  kind_label: "Reply draft",
  primary_action: "Open",
  due_on: today,
};
const cypress = {
  ...reply(303, "Confirmation to landlord"),
  item_id: `reply_draft:${id(303)}`,
  card_id: `reply_draft:${id(303)}`,
  reply_draft_id: id(303),
  reply_draft_status: "approved",
  context_label: "Cypress Ridge Dermatology",
  display_deal: { id: id(313), name: "Cypress Ridge Dermatology" },
  estimated_fee: 62_400,
  kind_label: "Reply draft",
  section: "working",
  source_state: "working",
  tile: "waiting",
  due_on: today,
};
const quiet = {
  subject_type: "vendor",
  subject_id: id(304),
  party_id: id(314),
  name: "Elena Vance",
  owner: "joe",
  last_contact_on: null,
  last_contact_summary: null,
  days_overdue: 1,
  due_on: today,
  open_url: `/vendors?vendor=${id(304)}`,
  contact: {
    name: "Elena Vance",
    kind: "person",
    company: "Coastal Build-Out",
    vertical: "Medical GC",
    location: "Tampa",
    email: null,
  },
};
const prep = {
  ...meetingPrep,
  meeting_id: "december-expansion",
  subject: meetings[0]?.title,
  start_at: meetings[0]?.start,
  end_at: meetings[0]?.end,
  day_label: "Today",
  deal_id: id(313),
  deal_name: "Cypress Ridge Dermatology",
  estimated_fee: 62_400,
};
const scenario = {
  ...dashboard,
  reminders: group([harborview]),
  inbox: group([brightwater]),
  waiting: group([cypress]),
  quiet_follow_ups: [quiet],
};
const readBrightwater = { ...busyReplyRead, draft_id: id(302), subject: brightwater.title };
const scenarioReads = new Map([[id(302), readBrightwater]]);
const fixture = { now: morning, meetings, reviewReads: scenarioReads };
const dashboardPath = "**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6";
const briefing = (page: Page) => page.locator(".home-docs-read p");
const workbench = (page: Page) => page.getByRole("region", { name: "Selected move" });
const widths = (page: Page) =>
  page.locator("#appMainSlot").evaluate((main) => ({
    horizontal: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    vertical: main.scrollHeight - main.clientHeight,
  }));

const inboxRead = (items: unknown[]) => ({
  ok: true,
  schema_version: "home-inbox.v5",
  truncated: false,
  limit: 1000,
  working_collapsed: true,
  engine_marks: true,
  items,
});

const rpcResult = (id: string, value: unknown) => ({
  jsonrpc: "2.0",
  id,
  result: { content: [{ type: "text", text: JSON.stringify(value) }] },
});

test("S01–S02 open Desk on the fee lead, and show the schedule and filter counts", async (t) => {
  const page = await openHome(t, 1280, 640, [], [], scenario, fixture);
  const ribbon = page.getByRole("region", { name: "Day Ribbon" });
  await expect(ribbon.locator(".home-schedule-chip")).toHaveText(["Next10:30 AMExpansion call", "1:30 PMLease review"]);
  await expect(ribbon.locator("[data-next]")).toContainText("Expansion call");
  await expect(ribbon.getByRole("region", { name: "Doc watch" })).toHaveCount(0);
  await expect(workbench(page).getByRole("heading", { name: brightwater.title })).toBeVisible();
  const queue = page.getByRole("region", { name: "Your Moves" });
  await expect(queue.getByRole("button", { name: /Suite 300 counter/ })).toHaveAttribute("aria-pressed", "true");
  await expect(briefing(page)).toHaveText(
    "4 moves. Start with Brightwater Pediatrics: largest fee today. Next meeting 10:30 AM.",
  );
  await expect(queue.getByRole("group", { name: "Filter Your Moves" }).getByRole("button")).toHaveText([
    "All 4",
    "Email 2",
    "Tasks 2",
    "Leads 0",
  ]);
  await expect(page.locator(".home-day-rail")).toHaveCount(0);
  assert.deepEqual(await widths(page), { horizontal: 0, vertical: 0 });
  await queue.getByRole("button", { name: "Tasks 2" }).click();
  await expect(workbench(page).getByRole("heading", { name: harborview.title })).toBeVisible();
  await expect(briefing(page)).toContainText("Brightwater Pediatrics");
  await queue.getByRole("button", { name: "Email 2" }).click();
  await expect(workbench(page).getByRole("heading", { name: brightwater.title })).toBeVisible();
});

test("S03 a timed prep outranks fee, and an explicit move stays open on readback", async (t) => {
  const writes: string[] = [];
  let withPrep = true;
  const page = await openHome(t, 1280, 640, [], [], scenario, {
    ...fixture,
    configure: async (page) => {
      await page.route(dashboardPath, (route) =>
        route.fulfill({ json: { ...scenario, meeting_preps: withPrep ? [prep] : [] } }),
      );
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (
          url.pathname === "/mcp" &&
          !request.postDataJSON()?.params?.name?.match(/^(?:read|get|list|deal-room-board)/)
        ) {
          writes.push(request.postDataJSON()?.params?.name ?? request.method());
        }
      });
    },
  });
  await expect(workbench(page).getByRole("heading", { name: "Prep for Expansion call" })).toBeVisible();
  await expect(briefing(page)).toHaveText("5 moves. Start with Cypress Ridge Dermatology: 10:30 AM prep.");
  await page
    .getByRole("region", { name: "Your Moves" })
    .getByRole("button", { name: /Confirmation to landlord/ })
    .click();
  withPrep = false;
  await page.getByRole("button", { name: "Refresh Home" }).click();
  await expect(briefing(page)).toContainText("Start with Brightwater Pediatrics");
  await expect(workbench(page).getByRole("heading", { name: cypress.title })).toBeVisible();
  assert.deepEqual(writes, []);
});

test("S05 refreshes the fee lead, briefing, and counts after a Snooze command", async (t) => {
  const write = Promise.withResolvers<Record<string, unknown>>();
  const confirmed = Promise.withResolvers<void>();
  let snoozed: Record<string, unknown> | undefined;
  const page = await openHome(t, 1280, 640, [], [], scenario, {
    ...fixture,
    configure: async (page) => {
      await page.route(dashboardPath, (route) =>
        route.fulfill({
          json: snoozed ? { ...scenario, inbox: group([]), waiting: group([cypress, snoozed]) } : scenario,
        }),
      );
      await page.route("**/mcp", async (route) => {
        const rpc = route.request().postDataJSON();
        if (rpc.params.name === "read-home-inbox-v5") {
          return route.fulfill({
            json: rpcResult(rpc.id, inboxRead([harborview, snoozed ?? brightwater, cypress])),
          });
        }
        if (rpc.params.name !== "save-engine-home-mark") return route.fallback();
        write.resolve(rpc.params.arguments);
        await confirmed.promise;
        snoozed = {
          ...brightwater,
          section: "snoozed",
          tile: "waiting",
          disposition: "snoozed",
          base_version: "1:1:snoozed",
          snoozed_until: rpc.params.arguments.until,
        };
        return route.fulfill({
          json: rpcResult(rpc.id, {
            ok: true,
            item_id: brightwater.item_id,
            base_version: "1:1:snoozed",
            previous: { disposition: null, snoozed_until: null },
          }),
        });
      });
    },
  });
  const card = page.getByRole("complementary", { name: brightwater.title });
  await card.getByRole("button", { name: "Snooze", exact: true }).click();
  await page.getByRole("button", { name: /^Tomorrow/ }).click();
  try {
    await expect(
      page.getByRole("group", { name: "Filter Your Moves" }).getByRole("button", { name: /^All/ }),
    ).toHaveAttribute("aria-disabled", "true");
    await expect(card).toBeVisible();
    const { idempotency_key, ...command } = await write.promise;
    assert.match(String(idempotency_key), /^[0-9a-f-]{36}$/);
    assert.deepEqual(command, {
      action: "snooze",
      item_id: brightwater.item_id,
      base_version: brightwater.base_version,
      until: "2026-12-15T14:00:00.000Z",
    });
  } finally {
    confirmed.resolve();
  }
  await expect(page.getByRole("complementary", { name: harborview.title })).toBeVisible();
  await expect(briefing(page)).toHaveText(
    "3 moves. Start with Harborview Family Dental: largest fee today. Next meeting 10:30 AM.",
  );
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Filter Your Moves" }).getByRole("button")).toHaveText([
    "All 3",
    "Email 1",
    "Tasks 2",
    "Leads 0",
  ]);
});

test("A failed meetings read leaves the queue usable and omits the meeting from Doc's read", async (t) => {
  const page = await openHome(t, 1280, 640, [], [], scenario, {
    ...fixture,
    configure: async (page) => {
      await page.route("**/api/engine/home/today", (route) => route.fulfill({ status: 503 }));
    },
  });
  await expect(page.getByRole("region", { name: "Today's Schedule" }).getByRole("status")).toHaveText(
    "Meetings unavailable.",
  );
  await expect(page.getByRole("region", { name: "Your Moves" }).getByRole("status")).toHaveText(
    "Meeting reviews unavailable.",
  );
  await expect(briefing(page)).toHaveText("4 moves. Start with Brightwater Pediatrics: largest fee today.");
  await expect(workbench(page).getByRole("heading", { name: brightwater.title })).toBeVisible();
});

test("The ribbon follows tomorrow's agenda date and marks its first meeting", async (t) => {
  const tomorrow = "2026-12-15";
  const page = await openHome(t, 1280, 640, [], [], scenario, {
    ...fixture,
    meetings: [{ title: "Tomorrow walkthrough", start: `${tomorrow}T16:00:00Z`, end: `${tomorrow}T16:30:00Z` }],
    agenda: { agenda_day: "tomorrow", agenda_date: tomorrow },
  });
  const schedule = page.getByRole("region", { name: "Tomorrow's Schedule" });
  await expect(schedule.getByRole("link", { name: "Open Calendar" })).toHaveAttribute(
    "href",
    `/calendar?view=day&d=${tomorrow}`,
  );
  await expect(schedule.locator("[data-next]")).toContainText("Tomorrow walkthrough");
  await expect(briefing(page)).toContainText("Next meeting tomorrow at 10:00 AM.");
});

for (const [now, week, label] of [
  ["2026-12-14T05:30:00Z", "2026-12-07", "Week of Dec 7"],
  ["2026-12-14T06:10:00Z", "2026-12-14", "Week of Dec 14"],
] as const)
  test(`Home links the Territory Radar edition of the Central week holding ${now}`, async (t) => {
    const page = await openHome(t, 1280, 640, [], [], scenario, { ...fixture, now });
    const link = page.locator("#appTopbar").getByRole("link", { name: /^Territory Radar/ });
    await expect(link).toHaveAttribute("href", `/territory-radar?week=${week}`);
    await expect(link).toContainText(label);
  });

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");

async function installAxe(page: Page) {
  const app = new URL(page.url()).origin;
  await page.route("**/__axe.js{,?v=*}", (route) => route.fulfill({ path: axePath, contentType: "text/javascript" }));
  await page.addScriptTag({ url: `${app}/__axe.js` });
}

async function expectAccessible(page: Page) {
  const violations = await page.evaluate(async () => {
    const axe: unknown = Reflect.get(window, "axe");
    if (!axe || typeof axe !== "object" || !("run" in axe) || typeof axe.run !== "function") throw Error("Missing axe");
    const result: { violations: { id: string; nodes: { target: string[] }[] }[] } = await axe.run("#appSheet");
    return result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }));
  });
  assert.deepEqual(violations, []);
}

async function expectTouchTargets(page: Page, scope: string) {
  const small = await page
    .locator(scope)
    .locator("button:visible, a:visible, input:visible, select:visible, textarea:visible, summary:visible")
    .evaluateAll((controls) =>
      controls.flatMap((control) => {
        const { width, height } = control.getBoundingClientRect();
        return width < 43.99 || height < 43.99
          ? [{ control: control.getAttribute("aria-label") ?? control.textContent, width, height }]
          : [];
      }),
    );
  assert.deepEqual(small, []);
}

for (const theme of ["light", "dark"] as const) {
  test(`S06 fits Desk beside Doc at 1280 × 640 in ${theme}`, async (t) => {
    const page = await openHome(t, 1280, 640, [], [], scenario, { ...fixture, theme });
    await installAxe(page);
    await expectAccessible(page);
    const queue = page.getByRole("region", { name: "Your Moves" });
    const card = page.locator(".home-focus-host > .v2-pane");
    const doc = page.locator("#docCompanion");
    const measure = async () => (await card.boundingBox())?.width ?? 0;
    assert.equal(await measure(), 680);
    await page.keyboard.press("Alt+j");
    await expect(doc).toBeVisible();
    await expect(doc.getByRole("link", { name: "Open full Ask Doc" })).toHaveAttribute(
      "href",
      `/doc-chats?deal=${id(312)}&mode=live`,
    );
    const narrowed = await measure();
    const queueWidth = (await queue.boundingBox())?.width ?? 0;
    assert.ok(narrowed > 0 && narrowed < 680);
    assert.ok(queueWidth >= 300 && queueWidth <= 380);
    assert.deepEqual(await widths(page), { horizontal: 0, vertical: 0 });
    await page.keyboard.press("Escape");
    await expect(doc).toBeHidden();
    assert.equal(await measure(), 680);
    await page.locator("html").evaluate((node) => node.setAttribute("data-sidebar-mode", "expanded"));
    await expectAccessible(page);
    assert.deepEqual(await widths(page), { horizontal: 0, vertical: 0 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await expectAccessible(page);
    assert.deepEqual(await widths(page), { horizontal: 0, vertical: 0 });
  });

  test(`S07 fits Desk on a 390 × 844 touch screen in ${theme}`, async (t) => {
    const page = await openHome(t, 390, 844, [], [], scenario, { ...fixture, theme });
    await installAxe(page);
    await expectAccessible(page);
    await expectTouchTargets(page, "#homeRoot, .home-topbar-slot");
    assert.equal((await widths(page)).horizontal, 0);
    const positions = await page.evaluate(() =>
      [".home-next-meeting", ".home-docs-read", ".home-band", ".home-move-list"].map(
        (selector) => document.querySelector(selector)?.getBoundingClientRect().top ?? -1,
      ),
    );
    assert.ok(positions.every((top, index) => (index === 0 ? top >= 0 : top > (positions[index - 1] ?? -1))));
    const move = page.getByRole("button", { name: /Send the revised floor plan/ });
    await move.tap();
    const sheet = page.getByRole("dialog", { name: harborview.title });
    const action = sheet.getByRole("button", { name: "Mark done", exact: true });
    await expect(action).toBeInViewport();
    await expectAccessible(page);
    await expectTouchTargets(page, ".home-focus-host dialog");
    assert.equal(await sheet.evaluate((node) => node.scrollWidth - node.clientWidth), 0);
    await sheet.getByRole("button", { name: "Close", exact: true }).tap();
    await expect(move).toBeFocused();
    const reply = page.getByRole("button", { name: /Suite 300 counter/ });
    await reply.tap();
    const draft = page.getByRole("dialog", { name: brightwater.title });
    await expect(draft.getByRole("button", { name: "Send reply", exact: true })).toBeVisible();
    await expectAccessible(page);
    await expectTouchTargets(page, ".home-focus-host dialog");
    await draft.getByRole("button", { name: "Close", exact: true }).tap();
    await expect(reply).toBeFocused();
  });
}

test("Desk marks a step done, selects the next lead, and offers Undo", async (t) => {
  let completed = false;
  const calls: unknown[] = [];
  const done = {
    ...harborview,
    action_version: 2,
    section: "done",
    source_state: "done",
    completed_at: morning,
  };
  const page = await openHome(t, 1280, 640, [], [], scenario, {
    ...fixture,
    configure: async (page) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.route(dashboardPath, (route) =>
        route.fulfill({ json: { ...scenario, reminders: group(completed ? [] : [harborview]) } }),
      );
      await page.route("**/mcp", (route) => {
        const rpc = route.request().postDataJSON();
        const name = rpc.params.name;
        if (name === "read-home-inbox-v5") {
          return route.fulfill({
            json: rpcResult(rpc.id, inboxRead([completed ? done : harborview, brightwater, cypress])),
          });
        }
        if (name !== "end-engine-home-step" && name !== "reopen-engine-home-step") return route.fallback();
        const { idempotency_key, ...command } = rpc.params.arguments;
        assert.match(String(idempotency_key), /^[0-9a-f-]{36}$/);
        calls.push(command);
        completed = name === "end-engine-home-step";
        return route.fulfill({
          json: rpcResult(rpc.id, {
            next_step_id: harborview.action_id,
            status: completed ? "done" : "open",
            change_id: completed ? 2 : 3,
          }),
        });
      });
    },
  });
  await page.getByRole("button", { name: /Send the revised floor plan/ }).click();
  const step = page.getByRole("complementary", { name: harborview.title });
  await step.getByRole("button", { name: "Mark done", exact: true }).click();
  await expect(page.getByRole("complementary", { name: brightwater.title })).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("button", { name: /Send the revised floor plan/ })).toBeVisible();
  assert.deepEqual(calls, [
    { id: harborview.action_id, base_version: 1, resolution: "done" },
    { id: harborview.action_id, base_version: 2 },
  ]);
});

test("Drop and Send reply give way to the next lead", async (t) => {
  const draftId = id(302);
  const reason = "The floor plan is out of date.";
  for (const action of ["Drop", "Send reply"] as const) {
    const sending = action === "Send reply";
    await t.test(action, async (t) => {
      let saved = false;
      const submitted = {
        ...brightwater,
        source_version: "2",
        reply_draft_status: "approved",
        section: "working",
        source_state: "working",
        tile: "waiting",
      };
      const waiting = () => (saved && sending ? [cypress, submitted] : [cypress]);
      const inbox = () => (saved ? [] : [brightwater]);
      const calls: unknown[] = [];
      const name = "submit-engine-home-draft";
      const page = await openHome(t, 1280, 640, [], [], scenario, {
        ...fixture,
        configure: async (page) => {
          await page.route(dashboardPath, (route) =>
            route.fulfill({ json: { ...scenario, inbox: group(inbox()), waiting: group(waiting()) } }),
          );
          if (!sending)
            await page.route("**/api/engine/home/cards/drop", (route) => {
              const { idempotency_key, ...command } = route.request().postDataJSON();
              assert.match(String(idempotency_key), /^[0-9a-f-]{36}$/);
              calls.push(command);
              saved = true;
              return route.fulfill({
                json: {
                  ok: true,
                  item_id: command.item_id,
                  card_id: command.card_id,
                  dropped: { draft_id: draftId, proposal_ids: [] },
                },
              });
            });
          await page.route("**/mcp", (route) => {
            const rpc = route.request().postDataJSON();
            if (rpc.params.name === "read-home-inbox-v5") {
              return route.fulfill({ json: rpcResult(rpc.id, inboxRead([harborview, ...inbox(), ...waiting()])) });
            }
            if (rpc.params.name !== name) return route.fallback();
            const { idempotency_key, ...command } = rpc.params.arguments;
            assert.match(String(idempotency_key), /^[0-9a-f-]{36}$/);
            calls.push(command);
            saved = true;
            const receipt = { draft_id: draftId, status: sending ? "approved" : "dismissed", version: 2 };
            return route.fulfill({ json: rpcResult(rpc.id, receipt) });
          });
        },
      });
      page.setDefaultTimeout(5_000);
      const draft = page.getByRole("complementary", { name: brightwater.title });
      if (sending) {
        await draft.getByRole("button", { name: action, exact: true }).click();
      } else {
        await draft.getByRole("button", { name: "Other…", exact: true }).click();
        await draft.getByLabel("Reason for dropping").fill(reason);
        await draft.getByRole("button", { name: "Drop card", exact: true }).click();
      }
      await expect(page.getByRole("complementary", { name: harborview.title })).toBeVisible();
      assert.deepEqual(calls, [
        sending
          ? {
              id: draftId,
              version: 1,
              to: readBrightwater.to,
              cc: readBrightwater.cc,
              subject: readBrightwater.subject,
              body: readBrightwater.body,
              document_ids: [],
              delivery_contract: "managed",
            }
          : {
              item_id: brightwater.item_id,
              card_id: brightwater.card_id,
              base_version: brightwater.base_version,
              draft: { id: draftId, version: 1 },
              proposals: [],
              reason,
            },
      ]);
    });
  }
});

test("A failed dashboard read leaves the schedule available without a briefing", async (t) => {
  const page = await openHome(t, 1280, 640, [], [], scenario, {
    ...fixture,
    configure: async (page) => {
      await page.route(dashboardPath, (route) => route.fulfill({ status: 503 }));
    },
  });
  await expect(page.getByRole("alert")).toContainText("Reminders and Inbox unavailable");
  await expect(page.getByRole("region", { name: "Today's Schedule" }).locator("[data-next]")).toContainText(
    "Expansion call",
  );
  await expect(briefing(page)).toHaveCount(0);
  await expect(page.getByText("No open moves", { exact: true })).toHaveCount(0);
});
