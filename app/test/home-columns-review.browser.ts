import assert from "node:assert/strict";
import test from "node:test";
import type { Locator } from "playwright";
import {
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
  dashboard,
  earlierText,
  group,
  id,
  openHome,
  prepareHomeColumnsArtifact,
  reply,
  today,
  waitForHome,
} from "./home-columns-fixture.ts";
import {
  stepItemProgressFixture,
  verifyStepEnded,
  verifyStepItemLayout,
  verifyStepItemSaves,
} from "./step-item-progress-fixture.ts";

prepareHomeColumnsArtifact();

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
