import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page } from "playwright";
import { PARTNERS } from "../../shared/directory.ts";
import { B1 } from "../../shared/doc-deal-decisions.ts";
import {
  answerMoveQuestion,
  busyHome,
  busyReplyRead,
  card,
  comingUpDates,
  criticalDate,
  type DateRow,
  dashboard,
  group,
  id,
  openHome,
  prepareHomeColumnsArtifact,
  reply,
  sampleMeeting,
  today,
  waitForHome,
} from "./home-columns-fixture.ts";

prepareHomeColumnsArtifact();

const overdue = card(11, "Confirm the signed lease", { due_on: "2026-11-23", days_late: 2 });
const step = card(12, "Send the revised floor plan");
const email = reply(13, "File the confirmation email");
const home = { ...dashboard, reminders: group([overdue, step]), inbox: group([email]), waiting: group([]) };

for (const [width, height, theme, assist] of [
  [1024, 768, "dark", false],
  [1280, 640, "light", false],
  [1280, 800, "dark", false],
  [1440, 900, "light", true],
  [1920, 1080, "dark", true],
] as const) {
  test(`Home frames the selected move at ${width} × ${height} in ${theme}${assist ? " with Color Assist" : ""}`, async (t) => {
    const page = await openHome(t, width, height, [], [], home, {
      theme,
      async configure(page) {
        if (assist) await page.addInitScript(() => localStorage.setItem("dealroom-color-assist", "on"));
      },
    });
    const well = page.getByRole("region", { name: "Selected move" });
    const pane = well.locator(".v2-pane");
    const actions = pane.locator(".v2-pane-actions");
    await expect(pane.getByRole("heading", { name: overdue.title })).toBeVisible();
    if (assist) await expect(page.locator("html")).toHaveAttribute("data-color-assist", "on");

    const tokens = await pane.evaluate((el) => {
      const probe = document.createElement("span");
      probe.style.cssText = "background-color: var(--bg-folio); color: var(--bg-well); box-shadow: var(--shadow-folio)";
      el.append(probe);
      const style = getComputedStyle(probe);
      const tokens = { folio: style.backgroundColor, well: style.color, shadow: style.boxShadow };
      probe.remove();
      return tokens;
    });
    await expect(well).toHaveCSS("background-color", tokens.well);
    await expect(pane).toHaveCSS("background-color", tokens.folio);
    await expect(pane).toHaveCSS("box-shadow", tokens.shadow);
    await expect(actions).toHaveCSS("background-color", tokens.folio);

    const [frame, surface] = await Promise.all([well.boundingBox(), pane.boundingBox()]);
    assert.ok(frame && surface && surface.x > frame.x && surface.x + surface.width < frame.x + frame.width);
    for (const region of [page.locator("html"), page.locator("#appMainSlot"), well, pane]) {
      assert.equal(await region.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
    }
    for (const region of [page.locator("html"), page.locator("#appMainSlot")]) {
      assert.equal(await region.evaluate((el) => el.scrollHeight - el.clientHeight), 0);
    }
  });
}

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
] as const) {
  test(`The full call follow-up workbench fits at ${width} × ${height}`, async (t) => {
    const quote =
      "Please ask for the drawing with measurements and mark where the ramp would meet the existing sidewalk. " +
      "We can review it with our architect before the next tour.";
    const call = {
      ...card(14, "Confirm the accessibility changes with the landlord", {
        why: `${quote} Call with Riley Example yesterday.`,
      }),
      source_type: "capture_post_call_action",
      item_id: `capture_post_call_action:${id(14)}`,
      card_id: `capture_post_call_action:${id(14)}`,
      kind_label: "Call follow-up",
      deal_id: id(101),
      due_on: today,
      estimated_fee: 12500,
      open_url: `/calls?session=${id(15)}`,
      source_activity: {
        kind: "call",
        id: id(15),
        happened_at: "2026-11-24T16:00:00Z",
        contact: "Riley Example",
        summary:
          "The practice wants to confirm access from the visitor parking area to reception before reviewing the lease. " +
          "The landlord can send a revised drawing with the layout of the ramp and the location of the door controls.",
        quote,
      },
      step_items: [
        { id: id(16), bullet: "Confirm who is drawing the revised entrance plan", completed_at: null },
        { id: id(17), bullet: "Get a date for the landlord’s response", completed_at: null },
      ],
    };
    const page = await openHome(
      t,
      width,
      height,
      [],
      [],
      {
        ...dashboard,
        reminders: group([call]),
        inbox: group([]),
        waiting: group([]),
      },
      { theme: "dark" },
    );

    const focus = page.getByRole("region", { name: "Selected move" });
    await expect(focus).toContainText("Doc's take:");
    for (const fact of ["Why now", "Due", "Stage", "Next step", "Last contact", "Est. fee"])
      await expect(focus).toContainText(fact);
    await expect(focus.getByText(`${quote} Call with Riley Example yesterday.`, { exact: true })).toBeVisible();
    for (const item of call.step_items) await expect(focus.getByRole("button", { name: item.bullet })).toBeVisible();
    await expect(focus.getByText(call.source_activity.summary)).toBeVisible();
    await expect(focus.getByRole("textbox", { name: "Ask Doc" })).toBeVisible();
    const ask = focus.locator(".home-ask-doc-host");
    const actions = focus.locator(".v2-pane-actions");
    for (const action of ["Mark done", "Snooze", "Drop card"])
      await expect(actions.getByRole("button", { name: action })).toBeVisible();
    await expect(actions.getByRole("link", { name: "Talk to Doc" })).toHaveCount(0);
    const askBox = await ask.boundingBox();
    const actionBox = await actions.boundingBox();
    assert.ok(askBox && actionBox);
    assert.equal(await focus.evaluate((el) => el.scrollHeight - el.clientHeight), 0);
    assert.ok(askBox.y >= 0 && askBox.y + askBox.height <= height, JSON.stringify(askBox));
    assert.ok(
      askBox.y + askBox.height <= actionBox.y && actionBox.y + actionBox.height <= height,
      JSON.stringify({ askBox, actionBox }),
    );
    await expect(focus.getByText(quote)).toHaveCount(1);
  });
}

test("Read-only Home stays open when today's outreach is unprepared", async (t) => {
  const api = "/api/engine/lead-management/outreach/daily-batch";
  const loaded = Promise.withResolvers<void>();
  const unprepared = {
    schema_version: "lead-daily-outreach.v1",
    date: today,
    state: "unprepared",
    preview_fingerprint: null,
    approved: 0,
    drafts: [],
  };
  let reads = 0;
  let prepares = 0;
  const page = await openHome(t, 1440, 900, [], comingUpDates, home, {
    async configure(page) {
      await page.route("**/auth/session", (route) =>
        route.fulfill({
          headers: { "x-doctorcre-partner-sign-in": "engine" },
          json: { actor: { slug: "joe" }, csrf_token: "synthetic", read_only: true },
        }),
      );
      await page.route(`**${api}`, async (route) => {
        reads++;
        await loaded.promise;
        await route.fulfill({ json: unprepared });
      });
      await page.route(`**${api}/prepare`, (route) => {
        prepares++;
        return route.fulfill({ status: 403, json: { error: "read_only_session" } });
      });
    },
  });

  const ended = page.waitForURL((url) => url.pathname === "/public-shell/session-ended.html");
  loaded.resolve();
  await Promise.race([
    ended,
    expect
      .poll(async () => {
        await page.getByRole("button", { name: "Refresh Home" }).click();
        return reads;
      })
      .toBeGreaterThan(1),
  ]);
  assert.deepEqual({ path: new URL(page.url()).pathname, prepares }, { path: "/", prepares: 0 });
  await expect(page.getByRole("heading", { name: "Your Moves" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Today’s outreach" })).toHaveCount(0);
  await expect(taskRow(page, step.title).locator("button")).toHaveCount(1);
});

const outreachApi = "/api/engine/lead-management/outreach/daily-batch";
const outreachDraft = (n: number, name: string, city: string) => ({
  enrollment_id: id(300 + n),
  profile_id: id(400 + n),
  name,
  vertical: "dental",
  city,
  sequence_name: "Dental and Optometry Associates",
  reason: "Associate planning a first office",
  touches: [1, 2, 3].map((step_order) => ({
    step_order,
    delay_days: (step_order - 1) * 7,
    subject: `Space near you ${step_order}`,
    body: "Hello,\n\nA suite near you fits your plans.",
  })),
});
const outreachBatch = {
  schema_version: "lead-daily-outreach.v1",
  date: today,
  state: "ready",
  preview_fingerprint: "a".repeat(64),
  approved: 0,
  drafts: [outreachDraft(1, "AVERY EXAMPLE", "EXAMPLE BEACH"), outreachDraft(2, "Blair Example", "Example City")],
};

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
] as const) {
  test(`Today starts with the visible priority move at ${width} × ${height}`, async (t) => {
    const call = {
      ...card(32, "Call about the lease terms", { due_on: today, estimated_fee: 12500 }),
      item_id: `capture_post_call_action:${id(32)}`,
      card_id: `capture_post_call_action:${id(32)}`,
      source_type: "capture_post_call_action",
      kind_label: "Call follow-up",
    };
    const newerReminders = Array.from({ length: 12 }, (_, index) =>
      card(20 + index, `Send floor plan ${index + 1}`, { due_on: today, activity_at: "2026-11-25T15:00:00Z" }),
    );
    const page = await openHome(
      t,
      width,
      height,
      [],
      [],
      { ...home, reminders: group([...newerReminders, call]), inbox: group([]) },
      {
        async configure(page) {
          await page.route(`**${outreachApi}`, (route) => route.fulfill({ json: outreachBatch }));
        },
      },
    );
    const queue = page.getByRole("region", { name: "Your Moves" });
    const todayGroup = queue.getByRole("region", { name: "Today", exact: true });
    await expect(todayGroup.getByRole("heading", { name: "Today 15" })).toBeVisible();
    const selected = todayGroup.getByRole("button", { pressed: true });
    await expect(selected).toContainText(call.title);
    await expect(selected).toContainText("$12,500");
    const row = await selected.boundingBox();
    const lane = await queue.boundingBox();
    assert.ok(row && lane);
    assert.ok(
      row.y >= lane.y && row.y >= 0 && row.y + row.height <= Math.min(lane.y + lane.height, height),
      JSON.stringify({ row, lane, height }),
    );
    await expect(todayGroup.getByRole("button").first()).toHaveAttribute("aria-pressed", "true");
  });
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`Populated Home keeps filters, moves, and status legible in dark mode at ${width} × ${height}`, async (t) => {
    const batch = {
      ...outreachBatch,
      drafts: [
        ...outreachBatch.drafts,
        outreachDraft(3, "Casey Example", "Sample Bay"),
        outreachDraft(4, "Drew Example", "Sample Point"),
        outreachDraft(5, "Emery Example", "Sample Springs"),
      ],
    };
    let radarReads = 0;
    const page = await openHome(t, width, height, [], comingUpDates, home, {
      theme: "dark",
      async configure(page) {
        await page.route(`**${outreachApi}`, (route) => route.fulfill({ json: batch }));
        await page.route("**/api/engine/territory-radar/**", (route) => {
          radarReads++;
          return route.fulfill({ status: 503 });
        });
      },
    });
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({ status: 503 }),
    );
    await page.getByRole("button", { name: "Refresh Home" }).click();
    const notice = page.locator(".home-read-status");
    await expect(notice).toContainText("Reminders and Inbox unavailable.");
    if (width === 390) await page.evaluate(() => window.scrollTo(0, 0));
    const queue = page.getByRole("region", { name: "Your Moves" });
    const filters = queue.getByRole("group", { name: "Filter Your Moves" });
    const tabs = filters.getByRole("button");
    const outreach = queue.getByRole("region", { name: "Today’s outreach" });
    const first = queue.getByRole("button", { name: overdue.title });
    const draft = queue.getByRole("button", { name: /Avery Example/ });
    await expect(page.getByRole("region", { name: /^(Deal|Lead) Board$/ })).toHaveCount(0);
    await expect(page.getByText("Stakes in play", { exact: true })).toHaveCount(0);
    await expect(outreach).toHaveCount(0);
    await expect(queue.getByRole("region", { name: "Today", exact: true }).getByText("Lead · Draft ready")).toHaveCount(
      5,
    );
    await expect(
      queue.getByRole("region", { name: "Today", exact: true }).getByRole("heading", { name: "Today 8" }),
    ).toBeVisible();
    await expect(first).toBeInViewport();
    if (width === 1440) {
      const [filter, lane, status, ribbon] = await Promise.all(
        [filters, queue, notice, page.locator(".home-day-ribbon")].map((el) => el.boundingBox()),
      );
      assert.ok(filter && lane && status && ribbon);
      assert.equal(lane.y, ribbon.y + ribbon.height);
      assert.ok(filter.y + filter.height < 320);
      assert.ok(status.x >= lane.x + lane.width && status.y >= lane.y, JSON.stringify({ lane, status }));
    }
    await expect(page.locator("#homeRoot").getByRole("region", { name: "Territory Radar" })).toHaveCount(0);
    assert.equal(radarReads, 0);
    await expect(tabs).toHaveText([/^All \d+$/, /^Email \d+$/, /^Tasks \d+$/, "Leads 5"]);
    const [all, email, tasks, leads] = await tabs.locator(".v2-count").allTextContents();
    assert.equal(Number(all), Number(email) + Number(tasks) + Number(leads));
    const expectNoHorizontalOverflow = async () => {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.equal(await filters.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
    };
    await expectNoHorizontalOverflow();
    const screenshots = width === 1440 && process.env.UI_SCREENSHOT_DIR;
    if (screenshots) await page.screenshot({ path: `${screenshots}/home-all-1440-dark.png`, animations: "disabled" });

    await filters.getByRole("button", { name: "Leads 5" }).click();
    await expect(outreach.getByRole("heading", { name: "Today’s outreach 5 ready" })).toBeVisible();
    await expect(outreach.getByRole("button")).toHaveCount(5);
    await expect(queue.locator(".home-move-group")).toHaveCount(1);
    if (width === 390) {
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await draft.click();
      const sheet = page.getByRole("dialog", { name: "Avery Example" });
      await expect(sheet).toBeVisible();
      await sheet.getByRole("button", { name: "Close" }).click();
    } else {
      await expect(page.locator(".home-focus").getByRole("heading", { name: "Avery Example" })).toBeVisible();
      if (screenshots)
        await page.screenshot({ path: `${screenshots}/home-leads-1440-dark.png`, animations: "disabled" });
    }
    await expectNoHorizontalOverflow();
    await filters.getByRole("button", { name: /^All / }).click();
    await expect(first).toBeVisible();
    await expect(draft).toHaveAttribute("aria-pressed", "false");
    if (width === 1440)
      await expect(page.locator(".home-focus").getByRole("heading", { name: overdue.title })).toBeVisible();
    for (const label of ["Email", "Tasks"]) {
      await filters.getByRole("button", { name: new RegExp(`^${label} `) }).click();
      await expect(outreach).toHaveCount(0);
      await expect(draft).toHaveCount(0);
    }
  });
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`Today's outreach opens each written draft from Today at ${width} × ${height}`, async (t) => {
    let current = outreachBatch;
    const writes: string[] = [];
    const page = await openHome(t, width, height, [], comingUpDates, home, {
      async configure(page) {
        await page.route(`**${outreachApi}**`, (route) => {
          const path = new URL(route.request().url()).pathname.slice(outreachApi.length);
          if (route.request().method() === "GET") return route.fulfill({ json: current });
          writes.push(path);
          if (path === "/skip") {
            current = { ...current, drafts: current.drafts.slice(1), preview_fingerprint: "b".repeat(64) };
            return route.fulfill({ json: current });
          }
          return route.fulfill({
            json: {
              batch_id: id(399),
              approved: 1,
              sends_queued: 3,
              first_scheduled_at: "2026-11-25T15:00:00Z",
              excluded: [],
            },
          });
        });
      },
    });
    const queue = page.getByRole("region", { name: "Your Moves" });
    const outreach = queue.getByRole("region", { name: "Today", exact: true });
    const avery = outreach.getByRole("button", { name: /Avery Example/ });
    await expect(queue.getByRole("region", { name: "Today’s outreach" })).toHaveCount(0);
    await expect(outreach.getByRole("heading", { name: "Today 5" })).toBeVisible();
    await expect(outreach.getByRole("button").first()).toHaveText(/Due diligence ends/);
    await expect(outreach.getByRole("button").last()).toHaveText(/Blair Example/);
    await expect(avery).toContainText("Dental · Example Beach · Dental and Optometry Associates");
    await expect(queue.locator("details")).toHaveCount(0);

    if (width === 390) {
      await avery.click();
      await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(avery).toBeFocused();
      await expect(avery).toHaveAttribute("aria-pressed", "false");
    }
    await avery.click();
    await expect(avery).toHaveAttribute("aria-pressed", "true");
    const detail = width === 390 ? page.getByRole("dialog") : page.locator(".home-focus");
    await expect(detail.getByRole("heading", { name: "Avery Example" })).toBeVisible();
    await expect(detail.getByText("Space near you 1")).toBeVisible();
    await expect(detail.getByText(/Hello,\s+A suite near you fits your plans\./)).toBeVisible();
    await expect(detail.getByRole("link", { name: "Open lead" })).toHaveAttribute("href", `/leads/${id(401)}`);
    await expect(queue.getByRole("button", { name: /Confirm the signed lease/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);

    await detail.getByRole("button", { name: "Skip this lead" }).click();
    await expect(detail.getByRole("heading", { name: "Blair Example" })).toBeVisible();
    await expect(outreach.getByRole("heading", { name: "Today 4" })).toBeVisible();
    await detail.getByRole("button", { name: "Approve all 1 & send" }).click();
    await expect(
      outreach.getByText("1 approved. Touch 1 starts today through Outlook; Touch 2 and 3 follow automatically."),
    ).toBeVisible();
    assert.deepEqual(writes, ["/skip", "/approve"]);
    if (width !== 390) {
      await expect(page.getByRole("heading", { name: overdue.title, exact: true })).toBeVisible();
      await expect(queue.getByRole("button", { name: /Confirm the signed lease/ })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  });

test("Picking a move after a draft returns the pane to that move", async (t) => {
  const page = await openHome(t, 1440, 900, [], comingUpDates, home, {
    async configure(page) {
      await page.route(`**${outreachApi}`, (route) => route.fulfill({ json: outreachBatch }));
    },
  });
  const queue = page.getByRole("region", { name: "Your Moves" });
  const blair = queue.getByRole("button", { name: /Blair Example/ });
  await blair.click();
  await expect(page.locator(".home-focus").getByRole("heading", { name: "Blair Example" })).toBeVisible();
  await page.locator(".home-focus").getByRole("button", { name: "Previous draft" }).click();
  await expect(page.locator(".home-focus").getByRole("heading", { name: "Avery Example" })).toBeVisible();
  const floorPlan = queue.getByRole("button", { name: new RegExp(step.title) });
  await floorPlan.click();
  await expect(page.getByRole("heading", { name: step.title, exact: true })).toBeVisible();
  await expect(floorPlan).toHaveAttribute("aria-pressed", "true");
  await expect(queue.locator('[data-inbox-row^="outreach:"] [aria-pressed=true]')).toHaveCount(0);

  await blair.click();
  await queue
    .getByRole("group", { name: "Filter Your Moves" })
    .getByRole("button", { name: /^Email/ })
    .click();
  await expect(page.getByRole("heading", { name: email.title, exact: true })).toBeVisible();
  await expect(blair).toHaveCount(0);
});

test("E on a picked draft leaves the outreach batch alone", async (t) => {
  const writes: string[] = [];
  const page = await openHome(t, 1440, 900, [], comingUpDates, home, {
    async configure(page) {
      await page.route(`**${outreachApi}**`, (route) => {
        const path = new URL(route.request().url()).pathname.slice(outreachApi.length);
        if (route.request().method() === "GET") return route.fulfill({ json: outreachBatch });
        writes.push(path);
        return route.fulfill({ json: { ...outreachBatch, drafts: outreachBatch.drafts.slice(1) } });
      });
    },
  });
  const outreach = page.getByRole("region", { name: "Today", exact: true });
  const avery = outreach.getByRole("button", { name: /Avery Example/ });
  await avery.click();
  await expect(avery).toBeFocused();
  await page.keyboard.press("e");
  // Skip posts after any approval E might have sent, so its answer proves no approval went first.
  await page.locator(".home-focus").getByRole("button", { name: "Skip this lead" }).click();
  await expect(outreach.getByRole("heading", { name: "Today 4" })).toBeVisible();
  assert.deepEqual(writes, ["/skip"]);
});

test("A draft waits while a move's save is in flight", async (t) => {
  const page = await openHome(t, 1440, 900, [], comingUpDates, home, {
    async configure(page) {
      await page.route(`**${outreachApi}`, (route) => route.fulfill({ json: outreachBatch }));
      await page.route("**/mcp", async (route) => {
        const request = route.request().postDataJSON();
        if (request.params.name !== "end-engine-home-step") return route.fallback();
        // The save never answers, so Home stays mid-save for the whole check.
        return new Promise<void>(() => {});
      });
    },
  });
  const queue = page.getByRole("region", { name: "Your Moves" });
  const avery = queue.getByRole("button", { name: /Avery Example/ });
  const leads = queue.getByRole("button", { name: "Leads 2" });
  await queue.getByRole("button", { name: overdue.title }).click();
  await expect(avery).not.toHaveAttribute("aria-disabled");
  await page.locator(".home-focus").getByRole("button", { name: "Mark done", exact: true }).click();
  await expect(avery).toHaveAttribute("aria-disabled", "true");
  await expect(leads).toHaveAttribute("aria-disabled", "true");
  await leads.click({ force: true });
  await expect(leads).toHaveAttribute("aria-pressed", "false");
  await avery.click({ force: true });
  await expect(avery).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("heading", { name: overdue.title, exact: true })).toBeVisible();
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`A late Skip answer updates the drafts without reopening one the partner left at ${width} × ${height}`, async (t) => {
    let answer = () => {};
    const page = await openHome(t, width, height, [], comingUpDates, home, {
      async configure(page) {
        await page.route(`**${outreachApi}**`, async (route) => {
          if (route.request().method() === "GET") return route.fulfill({ json: outreachBatch });
          await new Promise<void>((resolve) => {
            answer = resolve;
          });
          return route.fulfill({
            json: { ...outreachBatch, drafts: outreachBatch.drafts.slice(1), preview_fingerprint: "b".repeat(64) },
          });
        });
      },
    });
    const queue = page.getByRole("region", { name: "Your Moves" });
    const outreach = queue.getByRole("region", { name: "Today", exact: true });
    await outreach.getByRole("button", { name: /Avery Example/ }).click();
    const detail = width === 390 ? page.getByRole("dialog") : page.locator(".home-focus");
    const skip = detail.getByRole("button", { name: "Skip this lead" });
    await skip.click();
    await expect(skip).toBeDisabled();
    if (width === 390) {
      await detail.getByRole("button", { name: "Close" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    } else {
      await queue.getByRole("button", { name: new RegExp(step.title) }).click();
      await expect(page.getByRole("heading", { name: step.title, exact: true })).toBeVisible();
    }
    answer();
    await expect(outreach.getByRole("heading", { name: "Today 4" })).toBeVisible();
    await expect(outreach.locator('[data-inbox-row^="outreach:"] [aria-pressed=true]')).toHaveCount(0);
    if (width === 390) await expect(page.getByRole("dialog")).toHaveCount(0);
    else await expect(page.getByRole("heading", { name: step.title, exact: true })).toBeVisible();
  });

for (const [width, height, filter] of [
  [1440, 900, "All"],
  [390, 844, "All"],
  [1440, 900, "Leads"],
] as const)
  test(`The partner edits a draft in the pane under ${filter}, saves it, and approves the saved text at ${width} × ${height}`, async (t) => {
    let current = outreachBatch;
    const writes: { path: string; body: Record<string, unknown> }[] = [];
    const rewrites: Record<string, unknown>[] = [];
    const subject = "A suite near Example Beach";
    const body = "A *suite* just opened near you.\n\nBest regards,\nExample Partner";
    const page = await openHome(t, width, height, [], comingUpDates, home, {
      async configure(page) {
        await page.route("**/api/engine/doc/draft-rewrites", (route) => {
          const request = route.request().postDataJSON();
          rewrites.push(request);
          return route.fulfill({ status: 202, json: { id: request.idempotency_key } });
        });
        await page.route("**/api/engine/doc/draft-rewrites/*", (route) =>
          route.fulfill({ json: { state: "answered", subject, body } }),
        );
        await page.route(`**${outreachApi}**`, (route) => {
          const path = new URL(route.request().url()).pathname.slice(outreachApi.length);
          if (route.request().method() === "GET") return route.fulfill({ json: current });
          const saved = route.request().postDataJSON();
          writes.push({ path, body: saved });
          if (path === "/edit") {
            const [avery, ...rest] = current.drafts;
            assert.ok(avery);
            const touches = avery.touches.map((touch) =>
              touch.step_order === 1 ? { ...touch, subject: saved.subject, body: saved.body } : touch,
            );
            current = { ...current, drafts: [{ ...avery, touches }, ...rest], preview_fingerprint: "c".repeat(64) };
            return route.fulfill({ json: current });
          }
          return route.fulfill({
            json: { batch_id: id(399), approved: 2, sends_queued: 6, first_scheduled_at: null, excluded: [] },
          });
        });
      },
    });
    const queue = page.getByRole("region", { name: "Your Moves" });
    const outreach =
      filter === "Leads"
        ? queue.getByRole("region", { name: "Today’s outreach" })
        : queue.getByRole("region", { name: "Today", exact: true });
    if (filter === "Leads") await queue.getByRole("button", { name: "Leads 2" }).click();
    await outreach.getByRole("button", { name: /Avery Example/ }).click();
    const detail = width === 390 ? page.getByRole("dialog") : page.locator(".home-focus");
    await detail.getByRole("button", { name: "Edit", exact: true }).click();
    const subjectField = detail.getByRole("textbox", { name: "Subject" });
    const bodyField = detail.getByRole("textbox", { name: "Email" });
    await expect(subjectField).toHaveValue("Space near you 1");
    await expect(bodyField).toHaveValue("Hello,\n\nA suite near you fits your plans.");
    for (const name of ["Approve all 2 & send", "Skip this lead", "Previous draft", "Next draft"])
      await expect(detail.getByRole("button", { name })).toBeDisabled();

    const instruction = detail.getByRole("textbox", { name: "Ask Doc to rewrite" });
    await instruction.fill("Focus on location");
    await instruction.press("Enter");
    await expect(subjectField).toHaveValue(subject);
    await expect(bodyField).toHaveValue(body);
    assert.equal(writes.length, 0);
    assert.deepEqual(rewrites[0]?.target, {
      kind: "daily",
      enrollment_id: id(301),
      preview_fingerprint: outreachBatch.preview_fingerprint,
    });
    await detail.getByRole("button", { name: "Undo rewrite" }).click();
    await expect(subjectField).toHaveValue("Space near you 1");
    await detail.getByRole("button", { name: "Rewrite", exact: true }).click();
    await expect(subjectField).toHaveValue(subject);
    const save = detail.getByRole("button", { name: "Save draft" });
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeInViewport();
    const screenshots = process.env.UI_SCREENSHOT_DIR;
    if (screenshots && filter === "All") {
      await instruction.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${screenshots}/steer-daily-${width}.png`, animations: "disabled" });
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await save.click();
    await expect(subjectField).toHaveCount(0);
    const shown = detail.getByRole("article", { name: "Touch 1 draft" });
    await expect(shown.getByText(subject, { exact: true })).toBeVisible();
    assert.equal(await shown.locator(".home-daily-outreach-body").textContent(), body);

    await detail.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(bodyField).toHaveValue(body);
    await subjectField.fill("A second look at Example Beach");
    await save.click();
    await expect(subjectField).toHaveCount(0);
    await expect(shown.getByText("A second look at Example Beach", { exact: true })).toBeVisible();
    assert.equal(await shown.locator(".home-daily-outreach-body").textContent(), body);
    await detail.getByRole("button", { name: "Approve all 2 & send" }).click();
    await expect(outreach.getByText(/^2 approved\./)).toBeVisible();
    const [first, second] = writes;
    for (const write of [first, second]) assert.match(String(write?.body.idempotency_key), /^[0-9a-f-]{36}$/);
    assert.notEqual(first?.body.idempotency_key, second?.body.idempotency_key);
    assert.partialDeepStrictEqual(writes, [
      {
        path: "/edit",
        body: { enrollment_id: id(301), preview_fingerprint: outreachBatch.preview_fingerprint, subject, body },
      },
      {
        path: "/edit",
        body: {
          enrollment_id: id(301),
          preview_fingerprint: "c".repeat(64),
          subject: "A second look at Example Beach",
          body,
        },
      },
      { path: "/approve", body: { preview_fingerprint: "c".repeat(64) } },
    ]);
  });

function phoneLayout(page: Page) {
  return page.evaluate(() => {
    const next = document.querySelector(".home-next-meeting");
    const queue = document.querySelector(".home-queue");
    const heading = queue?.querySelector(".home-band h2")?.getBoundingClientRect();
    const filter = queue?.querySelector(".home-band .v2-segmented")?.getBoundingClientRect();
    const first = queue?.querySelector(".home-move-row")?.getBoundingClientRect();
    if (!next || !queue || !heading || !filter || !first) throw Error("Missing the phone strip or queue");
    return {
      first: first.top,
      filterBelowHeading: filter.top >= heading.bottom,
      nextFirst: Boolean(next.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING),
      order: getComputedStyle(next).order,
    };
  });
}

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Home queue, focus, and schedule at ${width} × ${height} in ${theme}`, async (t) => {
      const tours = width === 1440 ? [{ id: id(40), planned_on: today, deal_name: "Example tour", stop_count: 1 }] : [];
      const page = await openHome(t, width, height, tours, comingUpDates, home, {
        theme,
        meetings: [
          {
            title: "Morning call",
            start: "2026-11-25T14:00:00Z",
            end: "2026-11-25T15:00:00Z",
            context_label: "Example Family Practice Co",
          },
          { ...sampleMeeting, context_label: "sample site visit" },
        ],
      });
      page.setDefaultTimeout(5000);
      const queue = page.getByRole("region", { name: "Your Moves" });
      const first = queue.getByRole("button", { name: /Confirm the signed lease/ });
      const schedule = page.getByRole("region", { name: "Today's Schedule" });
      await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
      await expect(page.locator("#appTopbar time")).toHaveText("Wednesday, Nov 25");
      await t.test("The pressed move reflects whether its detail is visible", async () => {
        await expect(first).toHaveAttribute("aria-pressed", width === 390 ? "false" : "true");
      });
      await expect(first).toContainText("2 days late");
      await expect(queue.getByRole("checkbox")).toHaveCount(0);
      await expect(queue.getByRole("button", { name: "Mark done", exact: true })).toHaveCount(0);
      if (width === 390) {
        const next = page.getByRole("link", { name: /^Next 2:00 PM Sample site visit$/ });
        await expect(next).toBeVisible();
        await t.test("The Next link has a centered trailing chevron", async () => {
          const [arrow, strip] = await Promise.all([
            next.locator(".home-next-chevron").boundingBox({ timeout: 1_000 }),
            next.boundingBox(),
          ]);
          assert.ok(arrow && strip);
          // The framed strip sits on the 16px gutter and keeps its chevron 12px inside its 1px edge.
          assert.ok(Math.abs(arrow.x + arrow.width - (width - 16 - 13)) <= 0.5, JSON.stringify(arrow));
          assert.ok(Math.abs(arrow.y + arrow.height / 2 - (strip.y + strip.height / 2)) <= 0.5);
        });
        const layout = await phoneLayout(page);
        assert.ok(layout.first < height / 2, JSON.stringify(layout));
        assert.ok(layout.filterBelowHeading);
        assert.ok(layout.nextFirst);
        assert.equal(layout.order, "0");
        assert.ok(((await first.boundingBox())?.height ?? 0) >= 56);
        assert.equal(await first.locator(".v2-row-title").evaluate((el) => getComputedStyle(el).fontSize), "16px");
        assert.equal(await page.locator("#appTopbar").evaluate((el) => el.getBoundingClientRect().height), 52);
        await first.click();
        await expect(first).toHaveAttribute("aria-pressed", "true");
        const sheet = page.getByRole("dialog", { name: "Confirm the signed lease" });
        await expect(sheet).toBeVisible();
        await expect(sheet.locator(".home-focus-context")).toHaveText(overdue.context_label);
        await expect(sheet.locator(".v2-pane-facts").getByText("Deal", { exact: true })).toHaveCount(0);
        await expect(sheet.getByRole("button", { name: "Mark done", exact: true })).toBeVisible();
        await sheet.evaluate((el) =>
          Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => null))),
        );
        assert.ok(((await sheet.getByRole("button", { name: "Snooze" }).boundingBox())?.height ?? 0) >= 44);
        await sheet.getByRole("button", { name: "Close", exact: true }).click();
        await expect(first).toBeFocused();
        await expect(first).toHaveAttribute("aria-pressed", "false");
      } else {
        await expect(page.getByRole("heading", { name: overdue.title, exact: true })).toBeVisible();
        await expect(schedule.locator("[data-ended]")).toContainText("Morning call");
        await expect(schedule.locator("[data-next]")).toContainText("Sample site visit");
        const pane = page.locator(".home-focus-host > .v2-pane");
        await t.test("The pane combines the due date and timing", async () => {
          const facts = Object.fromEntries(
            await pane
              .locator(":is(.v2-pane-facts, .home-focus-meta) dt")
              .evaluateAll((terms) => terms.map((term) => [term.textContent, term.nextElementSibling?.textContent])),
          );
          assert.equal(facts.Date, undefined);
          assert.equal(facts.Deal, undefined);
          await expect(pane.locator(".home-focus-context")).toHaveText(overdue.context_label);
          assert.equal(facts.Due, "Nov 23 · 2 days late");
        });
        await t.test("The pane eyebrow shows just the category", async () => {
          const eyebrow = pane.locator(".v2-pane-eyebrow");
          assert.equal(await eyebrow.textContent(), await eyebrow.locator(".v2-tag").textContent());
        });
        const send = pane.getByRole("button", { name: "Ask", exact: true });
        await expect(send).toBeDisabled();
        const type = await pane.evaluate((el) => {
          const probe = document.createElement("span");
          probe.style.cssText = "font-size: var(--font-size-figure); color: var(--fg-2)";
          el.append(probe);
          const title = el.querySelector(".v2-pane-title");
          const row = document.querySelector(".home-move-row .v2-row-title");
          const send = el.querySelector(".home-ask-doc-box > .v2-btn");
          if (!title || !row || !send) throw Error("Missing the pane title, a row title, or Send");
          const result = {
            title: getComputedStyle(title).fontSize,
            row: getComputedStyle(row).fontSize,
            figure: getComputedStyle(probe).fontSize,
            send: getComputedStyle(send).color,
            secondary: getComputedStyle(probe).color,
          };
          probe.remove();
          return result;
        });
        await t.test("The pane title uses figure typography", () => {
          assert.equal(type.title, type.figure);
          assert.ok(parseFloat(type.title) > parseFloat(type.row));
        });
        await t.test("Disabled Send uses secondary ink", () => {
          assert.equal(type.send, type.secondary);
        });
        if (width === 1440) {
          await expect(schedule.getByRole("link", { name: /Example tour/ })).toBeVisible();
        }
        const sizes = await page.evaluate(() => {
          const bounds = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
          const main = document.getElementById("appMainSlot");
          if (!main) throw Error("Missing workspace");
          return {
            queue: bounds(".home-queue")?.width,
            ribbon: bounds(".home-day-ribbon")?.bottom,
            queueTop: bounds(".home-queue")?.top,
            focusTop: bounds(".home-focus")?.top,
            scroll: main.scrollHeight - main.clientHeight,
          };
        });
        assert.ok(sizes.queue && sizes.queue >= 360 && sizes.queue <= 380);
        assert.equal(sizes.scroll, 0);
        assert.equal(sizes.queueTop, sizes.ribbon);
        assert.equal(sizes.focusTop, sizes.ribbon);
        const edges = await page.evaluate(() => {
          const filter = document.querySelector(".home-queue .home-band .v2-segmented");
          const row = document.querySelector(".home-move-row");
          if (!filter || !row) throw Error("Missing moves filter or row");
          const [bar, move] = [filter.getBoundingClientRect(), row.getBoundingClientRect()];
          return { left: bar.left - move.left, right: bar.right - move.right };
        });
        // The filter spans the queue on the same edges as the move rows under it.
        assert.ok(Math.abs(edges.left) <= 0.5 && Math.abs(edges.right) <= 0.5, JSON.stringify(edges));
      }
      await queue.getByRole("button", { name: /Email 1/ }).click();
      await expect(queue.getByRole("button", { name: /File the confirmation email/ })).toBeVisible();
      await expect(first).toHaveCount(0);
      await queue.getByRole("button", { name: /^Tasks/ }).click();
      await expect(queue.getByText("Deal · Dates", { exact: true }).first()).toBeVisible();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    });
  }
}

test("Phone Home fits all four filters beneath Your Moves at 320", async (t) => {
  const page = await openHome(t, 320, 700, [], comingUpDates, home);
  const layout = await phoneLayout(page);
  assert.ok(layout.filterBelowHeading, JSON.stringify(layout));
  assert.ok(layout.first < 400, JSON.stringify(layout));
  const filter = page.locator(".home-queue .v2-segmented");
  const segments = await filter.getByRole("button").all();
  assert.equal(segments.length, 4);
  for (const segment of segments) {
    const box = await segment.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, JSON.stringify(box));
  }
  assert.ok(await filter.evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

const shortRailMeetings = [
  { title: "Example Medical Plaza site walk prep", start: "2026-11-25T14:00:00Z", end: "2026-11-25T14:45:00Z" },
  { title: "Example Family Practice LOI review", start: "2026-11-25T16:30:00Z", end: "2026-11-25T17:15:00Z" },
  { title: "Example Dental Group lease markup", start: "2026-11-25T20:00:00Z", end: "2026-11-25T21:00:00Z" },
  { title: "Example Dermatology buildout check-in", start: "2026-11-25T21:30:00Z", end: "2026-11-25T22:00:00Z" },
].map((meeting) => ({ ...meeting, context_label: "Example practice" }));

test("Home marks one upcoming schedule chip and lays out meetings in order", async (t) => {
  const page = await openHome(t, 1440, 900, [], comingUpDates, home, { meetings: shortRailMeetings });
  const schedule = page.getByRole("region", { name: "Today's Schedule" });
  const chips = schedule.locator("li.home-schedule-chip");
  await expect(chips).toHaveCount(4);
  await expect(chips.nth(0)).toHaveAttribute("data-ended", "true");
  await expect(chips.nth(1)).toHaveAttribute("data-next", "true");
  await expect(chips.nth(1)).toHaveText(/Next.*10:30 AM.*Example Family Practice LOI review/);
  await expect(schedule.locator("[data-next]")).toHaveCount(1);
  assert.equal(
    await chips.evaluateAll((nodes) => new Set(nodes.map((node) => node.getBoundingClientRect().top)).size),
    1,
  );
});

test("Home separates moves with hairlines and uses quiet styling for empty filters and Ask Doc", async (t) => {
  const reminders = group([
    card(41, "Confirm the lease", { due_on: today }),
    card(42, "Send the floor plan", { due_on: today }),
    card(43, "Share the agenda", { due_on: today }),
  ]);
  const page = await openHome(t, 1440, 900, [], [], { ...home, reminders, inbox: group([]) });
  const queue = page.getByRole("region", { name: "Your Moves" });
  const pressed = queue.locator('.home-move-row[aria-pressed="true"]');
  const empty = queue.getByRole("button", { name: "Email 0" });
  const rows = queue.locator("[data-inbox-row]");
  const suggestion = page.locator(".home-ask-doc-suggestion");
  const context = page.locator(".home-focus-context");
  const tokens = await page.locator(".home-queue").evaluate((queue) => {
    const probe = document.createElement("span");
    queue.append(probe);
    const style = getComputedStyle(probe);
    const transparent = style.backgroundColor;
    probe.style.cssText = "color: var(--fg-3); background-color: var(--line-1); border-color: var(--selected)";
    const result = { muted: style.color, divider: style.backgroundColor, selected: style.borderTopColor, transparent };
    probe.remove();
    return result;
  });
  const divider = (row: Locator) => row.evaluate((el) => getComputedStyle(el, "::before").backgroundColor);
  await t.test("Dividers disappear on both sides of the selected move", async () => {
    assert.equal(await divider(rows.nth(2)), tokens.divider);
    await rows.nth(1).getByRole("button").click();
    await expect(pressed).toContainText("Send the floor plan");
    assert.equal(await divider(rows.nth(1)), tokens.transparent);
    assert.equal(await divider(rows.nth(2)), tokens.transparent);
  });
  await t.test("Selection keeps its fill and uniform 1px selection ring", async () => {
    await expect(pressed).toHaveCSS("outline-width", "1px");
    await expect(pressed).toHaveCSS("background-color", tokens.selected);
  });
  await t.test("The Ask Doc suggestion has no rim and the record heading uses medium weight", async () => {
    await expect(suggestion).toHaveCSS("box-shadow", "none");
    await expect(context).toHaveCSS("font-weight", "500");
  });
  await t.test("An empty filter dims until selected", async () => {
    await expect(empty).toHaveCSS("color", tokens.muted);
    await empty.click();
    await expect(empty).toHaveAttribute("aria-pressed", "true");
    await expect(empty).not.toHaveCSS("color", tokens.muted);
  });
});

for (const theme of ["light", "dark"] as const) {
  test(`Schedule stays fixed as the queue scrolls at 1280 × 640 in ${theme}`, async (t) => {
    const page = await openHome(t, 1280, 640, [], comingUpDates, busyHome, {
      theme,
      meetings: shortRailMeetings,
    });
    const queue = page.getByRole("region", { name: "Your Moves" });
    const ribbon = page.getByRole("region", { name: "Day Ribbon" });
    await expect(ribbon).toBeInViewport();
    const before = await ribbon.boundingBox();
    await queue.locator(".home-move-row").last().scrollIntoViewIfNeeded();
    assert.ok(await queue.evaluate((el) => el.scrollTop > 0));
    assert.deepEqual(await ribbon.boundingBox(), before);
    assert.equal(await page.locator(".home-focus").evaluate((el) => el.scrollTop), 0);
    assert.equal(await page.locator("#appMainSlot").evaluate((el) => el.scrollHeight - el.clientHeight), 0);
  });
}

test("The Day Ribbon stays visible with the sidebar expanded at 1280 × 640", async (t) => {
  const page = await openHome(t, 1280, 640, [], comingUpDates, home);
  await page.locator("html").evaluate((node) => node.setAttribute("data-sidebar-mode", "expanded"));
  const schedule = page.getByRole("region", { name: "Today's Schedule" });
  await expect(schedule).toBeVisible();
  await expect(page.getByRole("button", { name: "Today's Schedule" })).toHaveCount(0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 1280);
});

test("Doc submits only on Enter and uses the selected deal", async (t) => {
  const calls: { question?: string }[] = [];
  const sourceSummary = "Ask the sample landlord whether the entrance can stay open during the afternoon tour.";
  const withContext = { ...home, reminders: group([overdue, { ...step, why: sourceSummary }]) };
  const page = await openHome(t, 1440, 900, [], comingUpDates, withContext, {
    configure: (page) => answerMoveQuestion(page, id(85), calls),
  });
  page.setDefaultTimeout(5000);
  const focus = page.getByRole("complementary", { name: overdue.title });
  await expect(focus.getByRole("group", { name: "Record view" })).toHaveCount(0);
  await expect(focus.getByRole("heading", { name: overdue.title, exact: true })).toBeVisible();
  const dock = page.locator("#docCompanion");
  await page.getByRole("button", { name: overdue.title }).click();
  await page.keyboard.press("Alt+j");
  const expand = dock.getByRole("link", { name: "Open full Ask Doc" });
  await expect(expand).toHaveAttribute("href", `/doc-chats?deal=${overdue.deal_id}&mode=live`);
  await page.getByRole("button", { name: step.title }).click();
  await expect(expand).toHaveAttribute("href", `/doc-chats?deal=${step.deal_id}&mode=live`);
  await dock.getByRole("button", { name: "Draft a follow-up" }).click();
  await expect(dock.getByLabel("Question for Doc")).toHaveValue(new RegExp(step.title));
  const suggestion = await dock.getByLabel("Question for Doc").inputValue();
  assert.ok(suggestion.includes(sourceSummary));
  assert.ok(suggestion.includes(step.item_id));
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: overdue.title }).click();
  const question = focus.getByRole("textbox", { name: "Ask Doc" });
  await question.fill("When does the lease expire?");
  assert.equal(calls.length, 0);
  const origin = page.url();
  await question.press("Enter");
  await expect(page.locator("#docCompanion").getByText("Check the sample lease.")).toBeVisible();
  assert.equal(page.url(), origin);
  await expect(page.getByRole("button", { name: "Resume conversation" })).toBeVisible();
  assert.equal(calls.length, 1);
  const sent = calls[0];
  assert.ok(sent && typeof sent === "object" && "context" in sent);
  assert.deepEqual(sent.context, { kind: "deal", id: overdue.deal_id });
});

test("Ask Doc sits under a move's details with a suggestion that fills the question", async (t) => {
  const calls: { question?: string }[] = [];
  const fullInstruction = "Confirm whether the sample landlord can add a second entrance before the suite tour.";
  const withContext = {
    ...home,
    reminders: group([{ ...overdue, why: fullInstruction }, step]),
  };
  const page = await openHome(t, 1440, 900, [], comingUpDates, withContext, {
    configure: (page) => answerMoveQuestion(page, id(86), calls),
  });
  page.setDefaultTimeout(5000);
  const focus = page.getByRole("complementary", { name: overdue.title });
  const ask = focus.getByRole("form", { name: "Ask Doc" });
  const details = await focus.locator(".v2-pane-body").boundingBox();
  const box = await ask.boundingBox();
  assert.ok(details && box && box.y >= details.y + details.height - 1, "Ask Doc sits under the details");
  const suggestion = ask.getByRole("button", { name: "Insert follow-up question" });
  await suggestion.click();
  const question = ask.getByRole("textbox", { name: "Ask Doc" });
  await expect(question).toHaveValue("Gather the details and draft the follow-up.");
  await expect(question).toBeFocused();
  await expect(suggestion).toHaveCount(0);
  await ask.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(focus.getByRole("button", { name: "Resume conversation" })).toBeVisible();
  assert.ok(calls[0]?.question?.includes(overdue.title));
  assert.ok(calls[0]?.question?.includes(fullInstruction));
  assert.ok(calls[0]?.question?.includes("Gather the details and draft the follow-up."));
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`Home rolls the schedule ribbon to tomorrow when the Engine says so at ${width} × ${height}`, async (t) => {
    const page = await openHome(t, width, height, [], comingUpDates, home, {
      now: "2026-11-26T00:30:00Z",
      meetings: [
        { title: "Morning call", start: "2026-11-25T14:00:00Z", end: "2026-11-25T15:00:00Z" },
        { title: "Tomorrow tour", start: "2026-11-26T15:00:00Z", end: "2026-11-26T16:00:00Z" },
      ],
      agenda: { agenda_day: "tomorrow", agenda_date: "2026-11-26" },
    });
    page.setDefaultTimeout(5000);
    if (width === 390) {
      await expect(page.getByRole("link", { name: /^Next Tomorrow · 9:00 AM Tomorrow tour$/ })).toBeVisible();
      return;
    }
    const schedule = page.getByRole("region", { name: "Tomorrow's Schedule" });
    await expect(schedule.getByRole("link", { name: "Open Calendar" })).toHaveAttribute(
      "href",
      "/calendar?view=day&d=2026-11-26",
    );
    await expect(schedule.getByText("Tomorrow tour", { exact: true })).toBeVisible();
    await expect(schedule.getByText("Morning call", { exact: true })).toHaveCount(0);
  });
}

test("Home keeps today's Schedule when the Engine sends no agenda day", async (t) => {
  const page = await openHome(t, 1440, 900, [], comingUpDates, home, {
    meetings: [{ title: "Tomorrow tour", start: "2026-11-26T15:00:00Z", end: "2026-11-26T16:00:00Z" }, sampleMeeting],
  });
  page.setDefaultTimeout(5000);
  const schedule = page.getByRole("region", { name: "Today's Schedule" });
  await expect(schedule.getByText("Sample site visit", { exact: true })).toBeVisible();
  await expect(schedule.getByText("Tomorrow tour", { exact: true })).toHaveCount(0);
});

test("Home restores a completed step with the toast's Undo", async (t) => {
  const stepId = overdue.action_id;
  let completed = false;
  const calls: { name: string; version: number }[] = [];
  const page = await openHome(t, 1440, 900, [], [], home, {
    configure: async (page) => {
      const current = () =>
        completed
          ? {
              ...overdue,
              action_version: 2,
              section: "done",
              source_state: "done",
              completed_at: "2026-11-25T16:00:00Z",
            }
          : { ...overdue, action_version: calls.length ? 3 : 1 };
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
        route.fulfill({ json: { ...home, reminders: group(completed ? [step] : [current(), step]) } }),
      );
      await page.route("**/mcp", async (route) => {
        const request = route.request().postDataJSON();
        const { name, arguments: args } = request.params;
        let payload: unknown;
        if (name === "read-home-inbox-v5") {
          payload = {
            ok: true,
            schema_version: "home-inbox.v5",
            truncated: false,
            limit: 1000,
            working_collapsed: true,
            engine_marks: true,
            items: [current(), step, email],
          };
        } else if (name === "end-engine-home-step" || name === "reopen-engine-home-step") {
          assert.equal(args.id, stepId);
          calls.push({ name, version: args.base_version });
          completed = name === "end-engine-home-step";
          payload = { next_step_id: stepId, status: completed ? "done" : "open", change_id: completed ? 2 : 3 };
        } else return route.fallback();
        return route.fulfill({
          json: {
            jsonrpc: "2.0",
            id: request.id,
            result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
          },
        });
      });
    },
  });
  const firstMove = page.getByRole("button", { name: overdue.title });
  const nextMove = page.getByRole("button", { name: step.title });
  await firstMove.focus();
  await page.keyboard.press("e");
  await expect(firstMove).toHaveCount(0);
  await expect(nextMove).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(firstMove).toBeVisible();
  assert.deepEqual(calls, [
    { name: "end-engine-home-step", version: 1 },
    { name: "reopen-engine-home-step", version: 2 },
  ]);
});

function homeShell(page: Page) {
  return page.locator("#appTopbar");
}

test("Home keeps Cover and opens Reports from the account menu", async (t) => {
  const page = await openHome(t, 1440, 900, [], [], home, {
    configure: async (page) => {
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6&cover=other", (route) =>
        route.fulfill({
          json: {
            ...home,
            cover: { user_id: id(16), name: "Dell" },
            reminders: group([]),
            inbox: group([]),
            waiting: group([]),
          },
        }),
      );
    },
  });
  await expect(homeShell(page).getByRole("button", { name: "Cover Dell" })).toHaveCount(0);
  await page.locator("#selfAvatar").click();
  await expect(page.locator("#accountWorkspaceControls").getByRole("button", { name: "Cover Dell" })).toBeVisible();
  await page.getByRole("button", { name: "Cover Dell" }).click();
  await expect(page).toHaveURL(/cover=other/);
  await page.locator("#selfAvatar").click();
  const reports = page.locator("#accountMenu").getByRole("link", { name: "Reports", exact: true });
  await expect(reports).toHaveAttribute("href", "/reports");
  await reports.click();
  await expect(page).toHaveURL(/view=charts/);
});

/** Tasks holds steps, meetings and dates together; a date row carries the Dates label. */
const dateRows = (moves: Locator) =>
  moves.locator("[data-inbox-row]").filter({ has: moves.page().getByText("Deal · Dates", { exact: true }) });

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
    const comingUp = page.getByRole("region", { name: "Your Moves" });
    await comingUp.getByRole("button", { name: /^Tasks/ }).click();
    await comingUp.getByRole("button", { name: /LOI expiry/ }).waitFor();
    assert.equal(await dateRows(comingUp).count(), 1);
    assert.equal(await comingUp.getByText("Option window").count(), 0);
    assert.equal(await comingUp.getByText("Earnout").count(), 0);
  });

  await t.test("Calendar marks the proposed date and its day pane links each date to its exact deal", async () => {
    await page.goto(`${new URL(page.url()).origin}/calendar?mode=live&view=month&d=${today}`);
    await page
      .locator("#calAsOf")
      .getByText(/Updated/)
      .waitFor();
    const grid = page.locator("#calGrid");
    for (const row of [proposed, confirmed]) {
      const chip = grid.locator(".cal-chip", { hasText: row.kind });
      assert.equal(await chip.getAttribute("data-proposed"), row.status === "proposed" ? "true" : null, row.kind);
    }
    assert.equal(await grid.getByText("Earnout").count(), 0);
    await grid.locator(`.cal-day-open[data-select-day="${today}"]`).click();
    const pane = page.locator("#dayPanel");
    for (const row of [proposed, confirmed]) {
      const entry = pane.locator(".cal-day-entry").filter({ has: page.getByRole("heading", { name: row.kind }) });
      assert.equal(
        await entry.locator(".v2-tag", { hasText: "Proposed" }).isVisible(),
        row.status === "proposed",
        row.kind,
      );
      assert.equal(
        await entry.getByRole("link", { name: row.deal_name }).getAttribute("href"),
        `/deals?deal=${row.deal_id}`,
      );
    }
    assert.equal(await pane.getByText("Earnout").count(), 0);
  });

  await t.test("Home still lists a legacy date with no status", async () => {
    await page.route("**/api/engine/calendar/critical-dates", (route) =>
      route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [legacy, resolved] } }),
    );
    await page.goto(`${new URL(page.url()).origin}/?mode=live`);
    await waitForHome(page);
    const comingUp = page.getByRole("region", { name: "Your Moves" });
    await comingUp.getByRole("button", { name: /^Tasks/ }).click();
    await comingUp.getByRole("button", { name: /Lease expiration/ }).waitFor();
    assert.equal(await dateRows(comingUp).count(), 1);
  });
});

test("The critical-date and schedule reads remain available when the move read fails", async (t) => {
  const page = await openHome(t, 1440, 900, [], comingUpDates, dashboard, {
    configure: async (page) => {
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
        route.fulfill({ status: 503, json: { error: "temporary_failure" } }),
      );
    },
  });
  await expect(
    page.getByRole("alert").getByRole("heading", { name: "Reminders and Inbox unavailable", exact: true }),
  ).toBeVisible();
  const moves = page.getByRole("region", { name: "Your Moves", exact: true });
  await moves.getByRole("button", { name: /^Tasks/ }).click();
  await expect(dateRows(moves)).toHaveCount(2);
  await expect(
    page.getByRole("region", { name: "Today's Schedule" }).getByText(sampleMeeting.title, { exact: true }),
  ).toBeVisible();
});

test("An empty queue shows one line and the next meeting", async (t) => {
  const page = await openHome(t, 1440, 900, [], [], { ...home, reminders: group([]), inbox: group([]) });
  const focus = page.getByRole("region", { name: "Selected move" });
  await expect(
    page.getByRole("region", { name: "Your Moves" }).getByText("No open moves", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Day Ribbon" }).locator("[data-next]")).toHaveText(
    /Next.*2:00 PM.*Sample site visit/,
  );
  await expect(focus.getByRole("button", { name: "Mark done" })).toHaveCount(0);
});

for (const width of [1440, 1280, 390]) {
  for (const theme of ["light", "dark"] as const) {
    test(`Category-first outreach and reviewable mail at ${width} in ${theme}`, async (t) => {
      const contact = {
        name: "Alex Rivera",
        kind: "person",
        email: "alex+demo@example.test",
        company: "Meridian Dental Advisors",
        vertical: "Practice Management",
        location: "Tampa, FL",
      };
      const identity = "Alex Rivera · Meridian Dental Advisors / Practice Management · Tampa, FL";
      const why = "These firms hear about expansions early. Ask about upcoming moves.";
      const vendor = {
        contact,
        context_label: contact.name,
        deal_id: null,
        open_url: `/relationships?node=party:${id(71)}`,
      };
      const reminders = group([
        card(71, "First contact", { ...vendor, task_category: "Vendor Hunt", why }),
        card(72, "Do not schedule lunch", {
          ...vendor,
          task_category: "Vendor Nurture",
          contact: { ...contact, email: null, company: contact.name, location: null },
          why: "No lender introduction or lease renewal.",
        }),
        { ...step, party_id: id(71), task_category: "Deals", contact },
      ]);
      const actor = theme === "light" ? PARTNERS[0] : PARTNERS[1];
      let cc: string | null = "partner+copy@example.test";
      let ccReads = 0;
      const rewriteRequests: Record<string, unknown>[] = [];
      const page = await openHome(
        t,
        width,
        844,
        [],
        [],
        { ...home, reminders, inbox: group([]) },
        {
          theme,
          actor,
          async configure(page) {
            await page.route("**/api/engine/lead-management/outreach/partner-cc", (route) => {
              ccReads++;
              return route.fulfill({ json: { cc } });
            });
            await page.route("**/api/engine/doc/email-rewrites", (route) => {
              const request = route.request().postDataJSON();
              rewriteRequests.push(request);
              return route.fulfill({ status: 202, json: { id: request.idempotency_key } });
            });
            await page.route("**/api/engine/doc/email-rewrites/*", (route) =>
              route.fulfill({
                json: { state: "answered", subject: "Hello & welcome", body: "Hello Alex,\n\nLunch #2?" },
              }),
            );
          },
        },
      );
      const rows = page.locator(".home-move-row");
      await expect(rows).toHaveCount(4);
      assert.deepEqual(await rows.locator(".v2-tag").allTextContents(), [
        "Vendor Outreach",
        "Vendor Nurture",
        "Deal",
        "Lead · Review",
      ]);
      assert.deepEqual(await rows.locator(".v2-row-title").allTextContents(), [
        identity,
        "Alex Rivera · Practice Management",
        step.title,
        "Weekly opportunities",
      ]);
      assert.ok(
        await rows.evaluateAll((nodes) =>
          nodes.every((node) => {
            const tag = node.querySelector(".v2-tag");
            const title = node.querySelector(".v2-row-title");
            return (
              tag &&
              title &&
              tag.getBoundingClientRect().top < title.getBoundingClientRect().top &&
              node.clientHeight >= 36 &&
              node.clientHeight <= 88 + (node.querySelector(".home-move-summary")?.clientHeight ?? 0) &&
              node.getBoundingClientRect().bottom - title.getBoundingClientRect().bottom >= 7.5 &&
              node.scrollWidth <= node.clientWidth &&
              title.scrollHeight <= title.clientHeight &&
              node.scrollHeight <= node.clientHeight
            );
          }),
        ),
      );
      await rows.first().click();
      const pane = page.locator(".home-focus-host");
      await expect(pane.locator(".v2-pane-eyebrow")).toHaveText("Vendor Outreach");
      await expect(pane.locator(".v2-pane-title")).toHaveText(identity);
      await expect(pane.getByText("Why reach out", { exact: true })).toBeVisible();
      await expect(pane.getByText(why, { exact: true })).toHaveCount(1);
      await expect(pane.getByText("Next step", { exact: true })).toBeVisible();
      const draft = pane.getByRole("region", { name: "Draft email" });
      await expect(draft).toContainText(contact.email);
      const subject = draft.getByLabel("Subject");
      const message = draft.getByLabel("Message");
      assert.ok(await subject.inputValue());
      const body = await message.inputValue();
      assert.match(body, /Hi Alex,/);
      assert.match(body, /Meridian Dental Advisors/);
      assert.match(body, /practice management/i);
      assert.match(body, /Tampa, FL/);
      assert.match(body, /Best,\n[A-Z][a-z]+$/);
      assert.equal(body.split("\n").at(-1)?.toLowerCase(), actor);
      assert.ok(!body.includes(why));
      await pane.getByRole("button", { name: "Email", exact: true }).click();
      const instruction = pane.getByRole("textbox", { name: "Email instructions" });
      await instruction.fill("Make it friendly");
      await pane.getByRole("button", { name: "Rewrite", exact: true }).click();
      await expect(subject).toHaveValue("Hello & welcome");
      await expect(message).toHaveValue("Hello Alex,\n\nLunch #2?");
      assert.deepEqual(Object.keys(rewriteRequests[0]?.target ?? {}).sort(), ["editor_id", "kind"]);
      assert.partialDeepStrictEqual(rewriteRequests[0], { target: { kind: "local" } });
      const link = new URL((await draft.getByRole("link", { name: "Open in Mail" }).getAttribute("href")) ?? "");
      assert.equal(link.protocol, "mailto:");
      assert.equal(decodeURIComponent(link.pathname), contact.email);
      assert.equal(link.searchParams.get("subject"), "Hello & welcome");
      assert.equal(link.searchParams.get("body"), "Hello Alex,\n\nLunch #2?");
      assert.equal(link.searchParams.get("cc"), cc);
      const screenshots = process.env.UI_SCREENSHOT_DIR;
      if (screenshots && theme === "light" && width !== 1280) {
        await instruction.scrollIntoViewIfNeeded();
        await page.screenshot({ path: `${screenshots}/steer-local-${width}.png`, animations: "disabled" });
      }
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await draft.getByRole("button", { name: "Copy draft" }).click();
      await expect(draft.getByText("Copied", { exact: true })).toBeVisible();
      assert.equal(
        await page.evaluate(() => navigator.clipboard.readText()),
        "Subject: Hello & welcome\n\nHello Alex,\n\nLunch #2?",
      );
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      if (width === 390) await pane.getByRole("button", { name: "Close", exact: true }).click();
      await rows.nth(1).click();
      await expect(draft).toContainText("Add email on record");
      await expect(draft.getByRole("link")).toHaveCount(0);
      await draft.getByRole("button", { name: "Copy draft" }).click();
      await expect(draft.getByText("Copied", { exact: true })).toBeVisible();
      assert.equal(ccReads, 1, "a draft without an address can still be copied");
      assert.doesNotMatch(
        [await subject.inputValue(), await message.inputValue()].join(" "),
        /lunch|introduction|lease|renewal/i,
      );
      if (width === 390) await pane.getByRole("button", { name: "Close", exact: true }).click();
      cc = null;
      await rows.first().click();
      await expect.poll(() => ccReads).toBe(2);
      await expect(draft.getByRole("link", { name: "Open in Mail" })).toHaveCount(0);
      if (width === 390) await pane.getByRole("button", { name: "Close", exact: true }).click();
      await rows.nth(2).click();
      await expect(draft).toHaveCount(0);
      await expect(pane.locator(".home-focus-context")).toHaveText(step.context_label);
      await expect(pane.getByText("Why now", { exact: true })).toBeVisible();
    });
  }
}

test("An incomplete decision list keeps the failure visible and never claims all clear", async (t) => {
  const empty = { ...home, reminders: group([]), inbox: group([]) };
  const page = await openHome(t, 1440, 900, [], [], empty, { failedRead: "critical dates" });
  await expect(page.getByText("Critical dates unavailable.", { exact: true })).toBeVisible();
  await expect(page.getByText("No open moves", { exact: true })).toHaveCount(0);
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [] } }),
  );
  await page.getByRole("button", { name: "Refresh Home" }).click();
  await expect(page.getByText("No open moves", { exact: true })).toBeVisible();
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today,
        viewer: null,
        meetings: { state: "partial", meetings_may_be_missing: true, items: [] },
      },
    }),
  );
  await page.route("**/api/engine/home/held-steps", (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await waitForHome(page);
  const outlookHint = page.getByText("Check Outlook for missing meetings.", { exact: true });
  await expect(outlookHint).toBeVisible();
  await expect(outlookHint).toHaveCSS("border-top-width", "1px");
  await expect(page.getByText(/Automatic completions unavailable/)).toBeVisible();
  await expect(page.getByText("No open moves", { exact: true })).toHaveCount(0);
});

test("Snoozed work stays off Home until it returns, with no Waiting section", async (t) => {
  const page = await openHome(t, 1440, 900, [], [], { ...dashboard, reminders: group([]), inbox: group([]) });
  await expect(page.getByText("No open moves", { exact: true })).toBeVisible();
  const queue = page.getByRole("region", { name: "Your Moves", exact: true });
  await expect(queue.locator("summary")).toHaveCount(0);
  await expect(queue.getByRole("button", { name: /Send the sample parking study/ })).toHaveCount(0);
});

for (const width of [390, 1440])
  test(`Doc watches a thread in place, holds stale edits, and drops private wording with access at ${width}px`, async (t) => {
    const page = await openHome(t, width, 900, [], comingUpDates, home, {
      configure: async (page) => {
        await answerMoveQuestion(page, id(85), []);
      },
    });
    page.setDefaultTimeout(4000);
    const choice = {
      kind: "thread",
      key: `thread:${id(40)}`,
      title: "Clinic plan",
      source: "Example Studio",
      scope: [id(40)],
      href: `/doc-chats?email=${id(40)}`,
    };
    const item: { choice: typeof choice | null; draft: string | null; note: string | null; [field: string]: unknown } =
      {
        choice,
        id: id(21),
        state: "ready",
        version: 1,
        summary: "No new message",
        draft: "Please send the fit.",
        note: "Saved private wording",
        stale: false,
        checked: "2026-12-14T15:00:00Z",
        snoozed: null,
        docOnly: false,
        history: [],
      };
    const writes: string[] = [];
    await page.route("**/api/engine/doc/watches*", (route) => {
      if (route.request().method() === "POST") {
        const command = route.request().postDataJSON();
        writes.push(command.action);
        assert.equal(command.key, choice.key);
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: { choices: [choice], items: writes.length ? [item] : [] } });
    });
    if (width === 390)
      await page
        .getByRole("region", { name: "Your Moves" })
        .getByRole("button", { name: new RegExp(overdue.title) })
        .click();
    await page.keyboard.press("Alt+j");
    const panel = page.locator("#docCompanion");
    const path = page.url();
    await panel.getByRole("button", { name: "Watch this" }).click();
    const dialog = page.getByRole("dialog", { name: "Doc watches" });
    await dialog.getByLabel("Waiting for").fill("the test fit");
    await dialog.getByLabel("Check after").fill("2026-12-14T09:00");
    await dialog.getByRole("button", { name: "Start watching" }).click();
    await dialog.getByRole("button", { name: "Review draft" }).click();
    await expect(dialog.getByLabel("Private draft")).toHaveValue("Saved private wording");
    await dialog.getByLabel("Private draft").fill("Keep my edits");
    item.version = 2;
    item.state = "withdrawn";
    item.summary = "New reply";
    await dialog.getByRole("button", { name: "Refresh" }).click();
    await expect(dialog.getByText("New reply")).toBeVisible();
    await expect(dialog.getByLabel("Private draft")).toHaveValue("Keep my edits");
    await expect(dialog.getByRole("button", { name: "Save private draft" })).toBeDisabled();
    for (const [n, state] of (["paused", "ended", "unavailable"] as const).entries()) {
      if (n) {
        Object.assign(item, { choice, draft: "Please send the fit.", note: "Saved private wording" });
        Object.assign(item, { version: 2 * n + 2, state: "ready", summary: "No new message" });
        await dialog.getByRole("button", { name: "Refresh" }).click();
        await dialog.getByRole("button", { name: "Review draft" }).click();
        await dialog.getByLabel("Private draft").fill("Keep my edits");
      }
      Object.assign(item, {
        choice: null,
        draft: null,
        note: null,
        version: 2 * n + 3,
        state,
        summary: "Gone " + state,
      });
      await dialog.getByRole("button", { name: "Refresh" }).click();
      await expect(dialog.getByText("Gone " + state)).toBeVisible();
      await expect(dialog.getByLabel("Private draft")).toHaveCount(0);
      await expect(dialog).not.toContainText(/Keep my edits|Saved private wording/);
    }
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.keyboard.press("Escape");
    await expect(panel).toBeVisible();
    assert.equal(page.url(), path);
    assert.deepEqual(writes, ["create"]);
  });

test("Home Watch this starts from the email or lease behind the move", async (t) => {
  const source = (kind: string, key: string, title: string, scope: string[]) => ({
    kind,
    key,
    title,
    source: "Example source",
    scope,
    href: `/deals?deal=${scope[0]}`,
  });
  const meeting = source("meeting", `meeting:a000000000000001:${id(63)}:none`, "Unrelated call", [id(63)]);
  const thread = source("thread", `thread:${id(60)}`, "Sample reply thread", [id(60)]);
  const lease = source("lease", `lease:${id(61)}:1:renewal`, "Example Plaza", [id(62), id(61), id(101)]);
  const watch = (n: number, choice: typeof meeting) => ({
    choice,
    id: id(n),
    state: "ready",
    version: 1,
    summary: "Ready",
    draft: null,
    note: null,
    stale: false,
    checked: null,
    snoozed: null,
    docOnly: false,
    history: [],
  });
  const emailMove = {
    ...reply(64, "Answer the sample reply"),
    source_activity: { kind: "email", id: id(60), happened_at: "2026-11-25T15:00:00Z" },
  };
  const homeData = { ...dashboard, reminders: group([]), inbox: group([emailMove]), waiting: group([]) };
  const page = await openHome(t, 1440, 900, [], [criticalDate(4, today)], homeData, {
    meetings: [],
    configure: async (page) => {
      await page.route("**/api/engine/doc/watches*", (route) =>
        route.fulfill({
          json: new URL(route.request().url()).searchParams.has("choose")
            ? { items: [], choices: [meeting, thread, lease] }
            : { items: [watch(65, meeting), watch(66, thread)], choices: [] },
        }),
      );
    },
  });
  page.setDefaultTimeout(4000);
  const queue = page.getByRole("region", { name: "Your Moves" });
  const rail = page.locator(".home-ribbon-watch .watch-launch");
  const dialog = page.getByRole("dialog", { name: "Doc watches" });
  const choose = async (move: RegExp, key: string) => {
    await queue.getByRole("button", { name: move }).click();
    await page.getByRole("button", { name: /^Watch this/ }).click();
    await expect(dialog.getByLabel("Watch this")).toHaveValue(key);
    await dialog.getByRole("button", { name: "Close" }).click();
  };
  await choose(/Answer the sample reply/, thread.key);
  await expect(rail).toContainText(thread.title);
  await choose(/Due diligence ends/, lease.key);
});

test("A typed step says who owes it and never claims an unstated due date", async (t) => {
  const owed = card(31, "Send the sample lease abstract", {
    purpose: "fulfill",
    deal_id: id(31),
    estimated_fee: 24_000,
  });
  const chase = card(32, "Check on the sample survey", {
    purpose: "follow_up",
    draft_intent: "chase",
    due_on: "2026-11-27",
  });
  const unpaired = card(33, "Review the sample estoppel", { purpose: "follow_up" });
  const forged = card(34, "Call the sample landlord", { purpose: "owed", stepDirection: { purpose: "fulfill" } });
  const page = await openHome(t, 1440, 900, [], [], {
    ...dashboard,
    reminders: group([owed, chase, unpaired, forged]),
    inbox: group([]),
    waiting: group([]),
  });
  page.setDefaultTimeout(5000);
  const queue = page.getByRole("region", { name: "Your Moves" });
  const pane = page.locator(".home-focus-host > .v2-pane");
  const facts = async (title: string) => {
    await queue.getByRole("button", { name: new RegExp(title) }).click();
    await expect(pane.getByRole("heading", { name: title, exact: true })).toBeVisible();
    return Object.fromEntries(
      await pane
        .locator(":is(.v2-pane-facts, .home-focus-meta) dt")
        .evaluateAll((terms) => terms.map((term) => [term.textContent, term.nextElementSibling?.textContent])),
    );
  };
  const todayGroup = queue.locator(".home-move-group").filter({ has: page.getByRole("heading", { name: /^Today/ }) });
  await expect(todayGroup.getByRole("button", { name: /Send the sample lease abstract/ })).toBeVisible();
  const owedFacts = await facts(owed.title);
  assert.equal(owedFacts.Purpose, "Action owed");
  assert.equal(owedFacts.Due, undefined);
  await expect(pane.locator(".home-focus-meta dd").first()).toHaveText("$24,000");
  const chaseFacts = await facts(chase.title);
  assert.equal(chaseFacts.Purpose, "Follow up");
  assert.match(chaseFacts.Due ?? "", /^Nov 27/);
  const unpairedFacts = await facts(unpaired.title);
  assert.equal(unpairedFacts.Purpose, undefined);
  assert.equal(unpairedFacts.Due, "Today");
  await expect(pane.getByRole("button", { name: "Mark done", exact: true })).toBeVisible();
  const forgedFacts = await facts(forged.title);
  assert.equal(forgedFacts.Purpose, undefined);
  assert.equal(forgedFacts.Due, "Today");
});

test("Home opens its lead before delayed critical dates land and keeps the open move as they and refreshes arrive", async (t) => {
  const heldDates = Promise.withResolvers<void>();
  t.after(() => heldDates.resolve());
  const todayDate = { ...criticalDate(9, today), kind: "Rent start" };
  const passedDate = { ...criticalDate(10, "2026-11-23"), kind: "Lease commencement" };
  const todayTask = card(55, "Send the sample renewal terms", { due_on: today });
  let includeReview = false;
  const page = await openHome(
    t,
    1440,
    900,
    [],
    [],
    { ...dashboard, reminders: group([todayTask]), inbox: group([]), waiting: group([]) },
    {
      configure: async (page) => {
        await page.route("**/api/engine/calendar/critical-dates", async (route) => {
          await heldDates.promise;
          await route.fulfill({
            json: { schema_version: "calendar-critical-dates.v1", critical_dates: [passedDate, todayDate] },
          });
        });
        await page.route("**/api/engine/home/today", (route) =>
          route.fulfill({
            json: {
              ok: true,
              schema_version: "home-today.v1",
              viewer: "joe",
              today,
              meetings: {
                state: "ready",
                items: [],
                follow_up_reviews: includeReview
                  ? [
                      {
                        key: "cccccccccccccccc",
                        title: "Late arriving tour review",
                        state: "needs_review",
                        start: "2026-11-25T13:00:00Z",
                        end: "2026-11-25T14:00:00Z",
                      },
                    ]
                  : [],
              },
            },
          }),
        );
      },
    },
  );
  page.setDefaultTimeout(5000);
  const queue = page.getByRole("region", { name: "Your Moves" });
  const pane = page.locator(".home-focus-host > .v2-pane");
  const lead = pane.getByRole("heading", { name: todayTask.title, exact: true });
  await expect(lead).toBeVisible();
  heldDates.resolve();
  await expect(queue.getByRole("button", { name: new RegExp(todayDate.kind) })).toBeVisible();
  await expect(lead).toBeVisible();
  await expect(queue.getByRole("button", { name: /Lease commencement/ })).toHaveCount(0);
  await expect(queue).not.toContainText("late");
  const ask = pane.getByRole("textbox", { name: "Ask Doc" });
  await ask.fill("Check deadline extension");
  includeReview = true;
  await page.getByRole("button", { name: "Refresh Home", exact: true }).click();
  await expect(queue.getByRole("button", { name: /Review Late arriving tour review/ })).toBeVisible();
  await expect(lead).toBeVisible();
  await expect(ask).toHaveValue("Check deadline extension");
});

const taskRow = (page: Page, title: string) => page.locator("[data-inbox-row]").filter({ hasText: title });
const stalled = {
  kind: "nudge",
  key: `stalled:${id(42)}`,
  target: `stalled:${id(42)}`,
  deal_id: id(42),
  deal_name: "Sample relocation",
  digest: "b".repeat(64),
  reason: "Stalled",
  due_on: today,
  source: { kind: "stalled", last_day: "2026-11-01", event: "Call", seen_change_id: 37 },
  summary: "Call on Nov 1, 2026 · 24 days quiet",
  evidence: [],
  questions: [],
  effects: [],
  covered: [],
};
const decisionsPath = "**/api/engine/doc/deal-decisions";

test("Stalled Home shows the deal, summary, one recovery link and the current parking version", async (t) => {
  const page = await openHome(t, 1280, 800, [], [], home, {
    async configure(page) {
      await page.route(decisionsPath, (route) =>
        route.fulfill({ json: { decisions: [stalled], handled: [], withdrawn: [] } }),
      );
    },
  });
  const row = taskRow(page, "Stalled");
  await expect(row).toContainText(stalled.deal_name);
  await row.locator(".home-move-row").click();
  const pane = page.locator(".home-focus-host");
  await expect(pane.getByRole("heading", { name: stalled.deal_name })).toBeVisible();
  await expect(pane.getByText(stalled.summary)).toBeVisible();
  await expect(pane.getByRole("link", { name: "Get back on track" })).toHaveAttribute("href", `/deals?deal=${id(42)}`);
  await expect(pane.getByRole("link", { name: "Open deal" })).toHaveCount(0);
  await expect(pane.locator(".home-focus-context:empty")).toHaveCount(0);
  const title = await pane.getByRole("heading", { name: "Stalled", exact: true }).boundingBox();
  const tag = await pane.getByText("Deal · Follow-up", { exact: true }).boundingBox();
  assert.ok(title && tag && title.y - tag.y - tag.height >= 8);
  await pane.getByRole("button", { name: "Park deal" }).click();
  await expect(pane.getByRole("button", { name: "Confirm parking" })).toBeVisible();
});

for (const action of ["Snooze", "Drop"]) {
  test(`Quick task ${action} targets the hovered or focused row, keeping the selected move open`, async (t) => {
    const page = await openHome(t, 1280, 800, [], [], home);
    const selected = taskRow(page, overdue.title).locator(".home-move-row");
    await selected.click();
    const row = taskRow(page, step.title);
    const button = row.getByRole("button", { name: action });
    const before = await row.boundingBox();
    await expect(button).toBeHidden();
    if (action === "Drop") await row.hover();
    else {
      await row.locator(".home-move-row").focus();
      await page.keyboard.press("Tab");
      await expect(button).toBeFocused();
    }
    assert.deepEqual(await row.boundingBox(), before);
    const dialog = page.getByRole("dialog");
    if (action === "Snooze") {
      await button.click();
      await expect(selected).toHaveAttribute("aria-pressed", "true");
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(row.locator(".home-move-row")).toBeFocused();
    }
    const method = action === "Drop" ? "end-engine-home-step" : "save-engine-home-mark";
    const writes: Record<string, unknown>[] = [];
    await page.route("**/mcp", async (route) => {
      const { params } = route.request().postDataJSON();
      if (params.name !== method) return route.fallback();
      writes.push(params.arguments);
      return new Promise<void>(() => {});
    });
    await button.click();
    if (action === "Snooze") await dialog.getByRole("button", { name: /Tomorrow/ }).click();
    else await expect(page.getByRole("dialog", { name: "Drop with a reason" })).toHaveCount(0);
    await expect.poll(() => writes.length).toBe(1);
    assert.ok(writes[0]);
    const { idempotency_key, ...body } = writes[0];
    assert.ok(idempotency_key);
    assert.deepEqual(
      body,
      action === "Drop"
        ? { id: id(12), base_version: 1, resolution: "cancelled", reason: "Dropped without a reason" }
        : { item_id: step.item_id, base_version: "1:0:inbox", action: "snooze", until: "2026-11-26T14:00:00.000Z" },
    );
    await row.hover();
    await expect(row.getByRole("button", { name: "Drop" })).toBeDisabled();
    await expect(selected).toHaveAttribute("aria-pressed", "true");
  });
}

test("Quick actions fit a 320px touch queue and skip email, waiting work and Weekly opportunities", async (t) => {
  const waiting = card(51, "Already in progress", { section: "working", source_state: "working", tile: "waiting" });
  const page = await openHome(t, 320, 780, [], [], { ...home, waiting: group([waiting]) });
  for (const title of [email.title, waiting.title, "Weekly opportunities"]) {
    await expect(taskRow(page, title).locator("button")).toHaveCount(1);
  }
  const row = taskRow(page, step.title);
  for (const name of ["Snooze", "Drop"]) {
    const box = await row.getByRole("button", { name }).boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44 && box.x + box.width <= 320);
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  await row.getByRole("button", { name: "Snooze" }).tap();
  await expect(page.getByRole("dialog", { name: "Snooze cards" })).toBeVisible();
  await expect(page.locator(".home-focus-host")).toHaveCount(0);
});

test("Quick Drop waits for the broker reply after Drop clears a stalled move", async (t) => {
  const draft = B1.effects.find((effect) => effect.kind === "draft")?.draft;
  assert.ok(draft?.kind === "reply");
  const decisions = [stalled, { ...B1, due_on: today }];
  const releaseDrop = Promise.withResolvers<void>();
  const releaseReply = Promise.withResolvers<void>();
  t.after(() => releaseDrop.resolve());
  t.after(() => releaseReply.resolve());
  const writes: string[] = [];
  const page = await openHome(t, 1280, 800, [], [], home, {
    reviewReads: new Map([[draft.id, { ...busyReplyRead, draft_id: draft.id }]]),
    async configure(page) {
      await page.route(decisionsPath, (route) => route.fulfill({ json: { decisions, handled: [], withdrawn: [] } }));
      await page.route(`${decisionsPath}/watch`, async (route) => {
        const { action, target } = route.request().postDataJSON();
        writes.push(`${action}:${target}`);
        if (target === stalled.target) {
          await releaseDrop.promise;
          decisions.shift();
        }
        return route.fulfill({ json: { ok: true } });
      });
      await page.route("**/mcp", async (route) => {
        const { id, params } = route.request().postDataJSON();
        if (params.name !== "submit-engine-home-draft") return route.fallback();
        writes.push(params.name);
        await releaseReply.promise;
        const text = JSON.stringify({ draft_id: draft.id, status: "approved", version: draft.revision + 1 });
        return route.fulfill({ json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } } });
      });
    },
  });
  const row = taskRow(page, "Awaiting broker");
  await row.locator(".home-move-row").click();
  await page.getByRole("button", { name: "Reply to broker" }).click();
  const stalledRow = taskRow(page, "Stalled");
  await stalledRow.hover();
  await stalledRow.getByRole("button", { name: "Drop" }).click();
  await expect.poll(() => writes).toEqual([`end:${stalled.target}`]);
  await page.getByRole("button", { name: "Send reply", exact: true }).click();
  const pending = [`end:${stalled.target}`, "submit-engine-home-draft"];
  await expect.poll(() => writes).toEqual(pending);
  releaseDrop.resolve();
  await expect(stalledRow).toHaveCount(0);
  await row.hover();
  const drop = row.getByRole("button", { name: "Drop" });
  await drop.click({ force: true });
  await expect(drop).toBeDisabled();
  assert.deepEqual(writes, pending);
  releaseReply.resolve();
  await expect(drop).toBeEnabled();
  await drop.click();
  await expect.poll(() => writes).toEqual([...pending, `end:${B1.target}`]);
});

test("Keyboard quick Drop on a stalled deal moves focus to the following row", async (t) => {
  const decisions = [stalled, { ...B1, due_on: today }];
  const page = await openHome(t, 1280, 800, [], [], home, {
    async configure(page) {
      await page.route(decisionsPath, (route) => route.fulfill({ json: { decisions, handled: [], withdrawn: [] } }));
      await page.route(`${decisionsPath}/watch`, (route) => {
        decisions.shift();
        return route.fulfill({ json: { ok: true } });
      });
    },
  });
  const row = taskRow(page, "Stalled");
  await row.locator(".home-move-row").focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(row.getByRole("button", { name: "Drop" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(row).toHaveCount(0);
  await expect(taskRow(page, "Awaiting broker").locator(".home-move-row")).toBeFocused();
});

test("Quick deal actions share the pane watch command and stay locked until confirmation", async (t) => {
  const watch = { id: id(48), version: 3 };
  const target = `thread:${id(43)}`;
  const thread = {
    ...stalled,
    deal_id: id(44),
    key: target,
    target,
    reason: "Awaiting broker",
    deal_name: "Sample lease",
    source: { kind: "thread", activity_id: id(43), request: "Any changes?" },
    effects: [{ kind: "watch", ...watch }],
  };
  const decisions = [stalled, thread];
  const writes: unknown[] = [];
  const release = Promise.withResolvers<void>();
  const page = await openHome(t, 1280, 800, [], [], home, {
    async configure(page) {
      await page.route(decisionsPath, (route) => route.fulfill({ json: { decisions, handled: [], withdrawn: [] } }));
      await page.route(`${decisionsPath}/watch`, async (route) => {
        const { idempotency_key, ...body } = route.request().postDataJSON();
        writes.push(body);
        await release.promise;
        decisions.shift();
        await route.fulfill({ json: { ok: true } });
      });
    },
  });
  const row = taskRow(page, "Stalled");
  await row.locator(".home-move-row").click();
  await row.getByRole("button", { name: /Snooze/ }).click();
  await expect(page.locator(".home-focus-host").getByRole("button", { name: "Drop" })).toBeDisabled();
  release.resolve();
  await expect(row).toHaveCount(0);
  const followUp = taskRow(page, "Awaiting broker");
  await followUp.hover();
  await followUp.getByRole("button", { name: "Drop" }).click();
  await expect(followUp).toHaveCount(0);
  assert.deepEqual(writes, [
    { target: stalled.target, basis: stalled.digest, watch: null, action: "snooze" },
    { target, basis: thread.digest, watch, action: "end" },
  ]);
});

test("Quick meeting Drop dismisses the matching review once without opening it", async (t) => {
  const review = {
    ...sampleMeeting,
    key: "abcde0123456789f",
    state: "needs_review",
    start: "2026-11-25T14:00:00Z",
    end: "2026-11-25T15:00:00Z",
  };
  const writes: unknown[] = [];
  const release = Promise.withResolvers<void>();
  const page = await openHome(t, 1280, 800, [], [], home, {
    async configure(page) {
      await page.route("**/api/engine/home/today", (route) =>
        route.fulfill({
          json: {
            ok: true,
            schema_version: "home-today.v1",
            today,
            viewer: "joe",
            meetings: { state: "ready", items: [], follow_up_reviews: [review] },
          },
        }),
      );
      await page.route(`**/api/engine/calendar/reviews/${review.key}/dismissal`, async (route) => {
        writes.push(route.request().postDataJSON());
        await release.promise;
        return route.fulfill({ json: { key: review.key, dismissed_at: "2026-11-25T16:00:00Z" } });
      });
    },
  });
  const row = taskRow(page, "Review Sample site visit");
  await row.hover();
  await expect(row.getByRole("button", { name: /Snooze/ })).toHaveCount(0);
  const drop = row.getByRole("button", { name: "Drop" });
  await drop.click();
  await expect(drop).toBeDisabled();
  await expect(page.locator(".home-focus-host").getByRole("button", { name: "Snooze" })).toBeDisabled();
  release.resolve();
  await expect(row).toHaveCount(0);
  await expect(taskRow(page, overdue.title).locator(".home-move-row")).toHaveAttribute("aria-pressed", "true");
  assert.equal(writes.length, 1);
});
