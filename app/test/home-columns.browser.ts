import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page } from "playwright";
import {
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

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Home queue, focus, and schedule at ${width} × ${height} in ${theme}`, async (t) => {
      const page = await openHome(t, width, height, [], comingUpDates, home, undefined, {
        theme,
        meetings: [
          { title: "Morning call", start: "2026-11-25T14:00:00Z", end: "2026-11-25T15:00:00Z" },
          sampleMeeting,
        ],
      });
      page.setDefaultTimeout(5000);
      const queue = page.getByRole("region", { name: "Your Moves" });
      const first = queue.getByRole("button", { name: /Confirm the signed lease/ });
      const schedule = page.getByRole("region", { name: "Today's Schedule" });
      await expect(page.getByRole("heading", { name: "Home", exact: true })).toBeVisible();
      await expect(page.locator("#appTopbar time")).toHaveText("Wednesday, Nov 25");
      await expect(first).toHaveAttribute("aria-pressed", "true");
      await expect(first).toContainText("2 days late");
      await expect(queue.getByRole("checkbox")).toHaveCount(0);
      await expect(queue.getByRole("button", { name: "Mark done", exact: true })).toHaveCount(0);
      if (width === 390) {
        await expect(page.getByRole("link", { name: /Next Sample site visit/ })).toBeVisible();
        assert.equal((await first.boundingBox())?.height, 72);
        await first.click();
        const sheet = page.getByRole("dialog", { name: "Confirm the signed lease" });
        await expect(sheet).toBeVisible();
        await expect(sheet.getByRole("button", { name: "Mark done", exact: true })).toBeVisible();
        await sheet.evaluate((el) =>
          Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => null))),
        );
        assert.ok(((await sheet.getByRole("button", { name: "Snooze" }).boundingBox())?.height ?? 0) >= 44);
        await sheet.getByRole("button", { name: "Close", exact: true }).click();
        await expect(first).toBeFocused();
      } else {
        await expect(page.getByRole("heading", { name: overdue.title, exact: true })).toBeVisible();
        await expect(schedule.getByText("Ended", { exact: true })).toBeVisible();
        await expect(schedule.getByText("Now 10:00 AM", { exact: true })).toBeVisible();
        const sizes = await page.evaluate(() => {
          const bounds = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
          const main = document.getElementById("appMainSlot");
          if (!main) throw Error("Missing workspace");
          return {
            queue: bounds(".home-queue")?.width,
            day: bounds(".home-day-rail")?.width,
            scroll: main.scrollHeight - main.clientHeight,
            bands: [".home-queue .home-band", ".home-focus-host .v2-pane-band", ".home-schedule .home-band"].map(
              (selector) => bounds(selector)?.bottom,
            ),
          };
        });
        assert.equal(sizes.queue, 400);
        assert.equal(sizes.day, 320);
        assert.equal(sizes.scroll, 0);
        assert.equal(new Set(sizes.bands).size, 1, JSON.stringify(sizes));
      }
      await queue.getByRole("button", { name: /Email 1/ }).click();
      await expect(queue.getByRole("button", { name: /File the confirmation email/ })).toBeVisible();
      await expect(first).toHaveCount(0);
      await queue.getByRole("button", { name: /^Tasks/ }).click();
      await expect(queue.getByText("Date", { exact: true }).first()).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Deal Board" }).getByRole("link", { name: /Site Selection/ }),
      ).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Lead Board" }).getByRole("link", { name: /Hot Leads/ }),
      ).toBeVisible();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    });
  }
}

test("The pinned sidebar tucks the day rail at 1280 × 640", async (t) => {
  const page = await openHome(t, 1280, 640, [], comingUpDates, home);
  await page.locator("html").evaluate((node) => node.setAttribute("data-sidebar-mode", "expanded"));
  const toggle = page.getByRole("button", { name: "Today's Schedule", exact: true });
  const schedule = page.getByRole("region", { name: "Today's Schedule" });
  await expect(schedule).toBeHidden();
  await toggle.click();
  await expect(schedule).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(schedule).toBeHidden();
});

test("Doc submits only on Enter and uses the selected deal", async (t) => {
  const calls: unknown[] = [];
  const page = await openHome(t, 1440, 900, [], comingUpDates, home, undefined, {
    configure: async (page) => {
      await page.route("**/api/engine/doc/turns", async (route) => {
        calls.push(route.request().postDataJSON());
        await route.fulfill({ json: { conversation_id: id(85) } });
      });
    },
  });
  page.setDefaultTimeout(5000);
  const focus = page.getByRole("complementary", { name: overdue.title });
  await expect(focus.getByRole("group", { name: "Record view" })).toHaveCount(0);
  await expect(focus.getByRole("heading", { name: overdue.title, exact: true })).toBeVisible();
  const question = focus.getByRole("textbox", { name: "Ask Doc" });
  await question.fill("When does the lease expire?");
  assert.equal(calls.length, 0);
  await question.press("Enter");
  await expect(page.getByRole("link", { name: "Open conversation" })).toHaveAttribute(
    "href",
    `/doc-chats?chat=${id(85)}`,
  );
  assert.equal(calls.length, 1);
  const sent = calls[0];
  assert.ok(sent && typeof sent === "object" && "context" in sent);
  assert.deepEqual(sent.context, { kind: "deal", id: id(99) });
});

test("Ask Doc sits under a move's details with a suggestion that fills the question", async (t) => {
  const calls: { question?: string }[] = [];
  const page = await openHome(t, 1440, 900, [], comingUpDates, home, undefined, {
    configure: async (page) => {
      await page.route("**/api/engine/doc/turns", async (route) => {
        calls.push(route.request().postDataJSON());
        await route.fulfill({ json: { conversation_id: id(86) } });
      });
    },
  });
  page.setDefaultTimeout(5000);
  const focus = page.getByRole("complementary", { name: overdue.title });
  const ask = focus.getByRole("form", { name: "Ask Doc" });
  const details = await focus.locator(".v2-pane-body").boundingBox();
  const box = await ask.boundingBox();
  assert.ok(details && box && box.y >= details.y + details.height - 1, "Ask Doc sits under the details");
  const suggestion = ask.getByRole("button", { name: "Gather the details and draft the follow-up." });
  await suggestion.click();
  const question = ask.getByRole("textbox", { name: "Ask Doc" });
  await expect(question).toHaveValue("Gather the details and draft the follow-up.");
  await expect(question).toBeFocused();
  await expect(suggestion).toHaveCount(0);
  await ask.getByRole("button", { name: "Send", exact: true }).click();
  await expect(focus.getByRole("link", { name: "Open conversation" })).toHaveAttribute(
    "href",
    `/doc-chats?chat=${id(86)}`,
  );
  assert.equal(calls[0]?.question, "Gather the details and draft the follow-up.");
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`Home rolls the meetings rail to tomorrow when the Engine says so at ${width} × ${height}`, async (t) => {
    const page = await openHome(t, width, height, [], comingUpDates, home, undefined, {
      now: "2026-11-26T00:30:00Z",
      meetings: [
        { title: "Morning call", start: "2026-11-25T14:00:00Z", end: "2026-11-25T15:00:00Z" },
        { title: "Tomorrow tour", start: "2026-11-26T15:00:00Z", end: "2026-11-26T16:00:00Z" },
      ],
      agenda: { agenda_day: "tomorrow", agenda_date: "2026-11-26" },
    });
    page.setDefaultTimeout(5000);
    if (width === 390) {
      await expect(page.getByRole("link", { name: /Next Tomorrow tour/ })).toBeVisible();
      return;
    }
    const schedule = page.getByRole("region", { name: "Tomorrow's Schedule" });
    await expect(schedule.getByRole("heading", { name: /Tomorrow's Schedule/ })).toBeVisible();
    await expect(schedule.locator(".v2-row-title", { hasText: "Tomorrow tour" })).toBeVisible();
    await expect(schedule.getByText("Morning call", { exact: true })).toHaveCount(0);
    await expect(schedule.locator(".home-now-line")).toHaveCount(0);
  });
}

test("Home keeps today's meetings rail when the Engine sends no agenda day", async (t) => {
  const page = await openHome(t, 1440, 900, [], comingUpDates, home, undefined, {
    meetings: [{ title: "Tomorrow tour", start: "2026-11-26T15:00:00Z", end: "2026-11-26T16:00:00Z" }, sampleMeeting],
  });
  page.setDefaultTimeout(5000);
  const schedule = page.getByRole("region", { name: "Today's Schedule" });
  await expect(schedule.locator(".v2-row-title", { hasText: "Sample site visit" })).toBeVisible();
  await expect(schedule.getByText("Tomorrow tour", { exact: true })).toHaveCount(0);
});

test("Home restores a completed step with the toast's Undo", async (t) => {
  const stepId = overdue.action_id;
  let completed = false;
  const calls: { name: string; version: number }[] = [];
  const page = await openHome(t, 1440, 900, [], [], home, undefined, {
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

test("Home keeps Cover in the account menu and opens Reports from the sidebar", async (t) => {
  const page = await openHome(t, 1440, 900, [], [], home, undefined, {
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
  const reports = page.getByRole("link", { name: "Reports", exact: true });
  await expect(reports).toHaveAttribute("href", "/reports");
  await reports.click();
  await expect(page).toHaveURL(/view=charts/);
});

/** Tasks holds steps, meetings and dates together; a date row carries the Date label. */
const dateRows = (moves: Locator) =>
  moves.locator("[data-inbox-row]").filter({ has: moves.page().getByText("Date", { exact: true }) });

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
  const page = await openHome(t, 1440, 900, [], comingUpDates, dashboard, undefined, {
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
    page.getByRole("region", { name: "Today's Schedule" }).locator("summary").getByText(sampleMeeting.title),
  ).toBeVisible();
});

test("An empty queue shows one line and the next meeting", async (t) => {
  const page = await openHome(t, 1440, 900, [], [], { ...home, reminders: group([]), inbox: group([]) });
  const focus = page.getByRole("region", { name: "Selected move" });
  await expect(focus.getByText("No open moves", { exact: true })).toHaveCount(1);
  await expect(focus.getByRole("link", { name: /Next Sample site visit/ })).toBeVisible();
  await expect(focus.getByRole("button", { name: "Mark done" })).toHaveCount(0);
});
