import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page } from "playwright";
import {
  answeredMessage,
  busyReply,
  busyReplyTitle,
  busyReviewReads,
  busySuggestions,
  card,
  comingUpDates,
  criticalDate,
  type DateRow,
  dashboard,
  deal,
  group,
  id,
  leadReads,
  longInstruction,
  longTitle,
  openHome,
  partnerAsk,
  prepareHomeColumnsArtifact,
  reply,
  sampleMeeting,
  stagedDeals,
  today,
  waitForHome,
} from "./home-columns-fixture.ts";

prepareHomeColumnsArtifact();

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
