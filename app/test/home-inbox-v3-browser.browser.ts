import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import test, { after, before } from "node:test";
import { expect } from "@playwright/test";
import type { Route } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium, quietLiveSocket, returnToTab } from "./browser-harness.mjs";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import { homeReminder } from "./fixtures/home-reminder.ts";
import { required } from "./test-values.ts";

let outDir: string;
before(async () => {
  outDir = temporaryDirectory("inbox-v3-");
  await buildArtifact({ root: process.cwd(), outDir });
  await mkdir("test-artifacts/inbox-v3", { recursive: true });
});
after(async () => {
  await rm(outDir, { recursive: true, force: true });
});
for (const refusal of ["unknown_tool", "partner_required", "malformed"])
  test(`Home reports v3 ${refusal} truthfully`, async (t) => {
    const server = await fixtureServer({ root: join(outDir, "site") });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    const calls: string[] = [];
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    await page.route("**/mcp", (route) => {
      const { name } = route.request().postDataJSON().params;
      if (["read-home-inbox-v5", "read-home-inbox-v4"].includes(name))
        return route.fulfill({
          json: { result: { content: [{ type: "text", text: JSON.stringify({ error: "unknown_tool" }) }] } },
        });
      calls.push(name);
      const payload =
        name === "read-home-inbox-v3"
          ? { error: refusal }
          : name === "read-home-inbox-v2"
            ? {
                ok: true,
                schema_version: "home-inbox.v2",
                auto_settle_enabled: false,
                working_collapsed: true,
                truncated: false,
                limit: 1000,
                items: [],
              }
            : name === "deal-room-board"
              ? { actor: "joe", deals: [] }
              : { items: [] };
      return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(payload) }] } } });
    });
    await page.goto(`${server.origin}/inbox?mode=live`);
    if (refusal === "unknown_tool") {
      await page
        .getByText(
          "Automatic settlement unavailable. Showing the earlier inbox; completed items may still need review.",
          { exact: true },
        )
        .waitFor();
      assert.ok(calls.includes("read-home-inbox-v2"));
    } else {
      await page.getByRole("heading", { name: "Inbox unavailable", exact: true }).waitFor();
      assert.equal(calls.includes("read-home-inbox-v2"), false);
    }
    assert.equal(await page.locator("[data-inbox-row]").count(), 0);
  });

for (const width of [390, 1440])
  test(`Engine Home shows late work, removes Hide, and drops work with a reason at ${width}`, async (t) => {
    const server = await fixtureServer({ root: join(outDir, "site") });
    t.after(() => server.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: "America/Chicago" });
    await quietLiveSocket(page);
    page.setDefaultTimeout(7000);
    await page.clock.setFixedTime(new Date("2026-11-19T18:00:00Z"));
    await page.addInitScript(() =>
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
    );
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    const id = "00000000-0000-0000-0000-000000000001";
    const step = {
      ...homeReminder,
      item_id: `next_action:${id}`,
      card_id: `next_action:${id}`,
      source_id: id,
      action_id: id,
      source_version: "7",
      action_version: 7,
      merged_source_ids: [id],
      title: "Send sample terms",
      due_on: "2026-11-16",
      days_late: 3,
      late_label: "3 days late",
      base_version: "7:0:inbox",
    };
    const feedbackId = "00000000-0000-4000-8000-000000000002";
    const feedback = {
      ...step,
      item_id: `notification:${feedbackId}`,
      card_id: `notification:${feedbackId}`,
      source_id: feedbackId,
      merged_source_ids: [feedbackId],
      source_type: "notification",
      kind: "tour_feedback",
      kind_label: "Tour feedback",
      title: "Example Dental commented on a tour",
      due_on: null,
      days_late: null,
      late_label: null,
      deal_id: null,
      action_id: null,
      action_version: null,
      base_version: "1:0:inbox",
      open_url: null,
      primary_action: "Open",
    };
    await page.addInitScript(() => {
      const url = new URL(location.href);
      if (!url.searchParams.has("card")) return;
      url.searchParams.set("mode", "live");
      history.replaceState(null, "", url);
    });
    await page.route("**/api/engine/home/today", (route) =>
      route.fulfill({
        json: {
          ok: true,
          schema_version: "home-today.v1",
          viewer: "joe",
          today: "2026-11-19",
          meetings: { state: "empty", items: [] },
        },
      }),
    );
    let stepOpen = true;
    const attendeeSteps: Record<string, unknown>[] = [];
    const writes: { name: string; args: Record<string, unknown> }[] = [];
    const dropReadback = Promise.withResolvers<void>();
    t.after(() => dropReadback.resolve());
    await page.route("**/mcp", (route) => {
      const { name, arguments: args } = route.request().postDataJSON().params;
      let payload: Record<string, unknown> = { items: [] };
      if (name === "read-home-inbox-v5")
        payload = {
          ok: true,
          schema_version: "home-inbox.v5",
          engine_marks: true,
          working_collapsed: true,
          truncated: false,
          limit: 1000,
          items: [...(stepOpen ? [step] : []), feedback, ...attendeeSteps],
        };
      if (name === "end-engine-home-step") {
        writes.push({ name, args });
        stepOpen = false;
        payload = { next_step_id: id, status: "cancelled", change_id: 8 };
      }
      return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(payload) }] } } });
    });
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", async (route) => {
      const reminders = [...(stepOpen ? [step] : []), ...attendeeSteps];
      if (!stepOpen) await dropReadback.promise;
      return route.fulfill({
        json: {
          ok: true,
          schema_version: "home-inbox.v6",
          home_mark_drop: true,
          reminders: { count: reminders.length, items: reminders },
          inbox: { count: 1, items: [feedback] },
          waiting: { count: 0, items: [] },
        },
      });
    });
    await page.clock.install({ time: new Date("2026-11-19T16:00:00Z") });
    await page.goto(`${server.origin}/?mode=live`);
    const late = page.getByRole("region", { name: "Your Moves", exact: true });
    const lateStep = late.locator("[data-inbox-row]").filter({ hasText: step.title });
    await lateStep.getByText("3 days late", { exact: false }).waitFor();
    assert.equal(await page.getByRole("region", { name: "Hidden from inbox", exact: true }).count(), 0);
    assert.equal(await lateStep.getByRole("button", { name: step.title }).count(), 1);
    const phone = width < 760;
    const select = async (title: string) => {
      await late.locator(".home-move-row", { hasText: title }).click();
      return phone
        ? page.getByRole("dialog", { name: title, exact: true })
        : page.getByRole("region", { name: "Selected move", exact: true });
    };
    const tour = await select(feedback.title);
    assert.equal(await tour.getByRole("button", { name: "Drop card", exact: true }).count(), 0);
    assert.equal(await tour.getByRole("button", { name: "Done", exact: true }).count(), 0);
    if (phone) await page.keyboard.press("Escape");
    const pane = await select(step.title);
    assert.equal(await page.getByRole("button", { name: "Hide from inbox", exact: true }).count(), 0);
    assert.equal(await pane.getByRole("button", { name: "Mark done", exact: true }).count(), 1);
    assert.equal(await page.getByRole("checkbox").count(), 0);
    const drop = pane.getByRole("button", { name: "Drop card", exact: true });
    const other = pane.getByRole("button", { name: "Other…", exact: true });
    const reason = pane.getByLabel("Reason for dropping");
    await other.click();
    await reason.press("Escape");
    await reason.waitFor({ state: "detached" });
    assert.equal(await other.evaluate((button) => button === document.activeElement), true);
    assert.equal(await page.getByRole("dialog", { name: "Drop with a reason" }).count(), 0);
    assert.deepEqual(writes, []);
    await other.click();
    await reason.fill("  Work moved to a different site.  ");
    await page.screenshot({ path: `test-artifacts/inbox-v3/engine-drop-${width}.png` });
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/mcp" &&
        response.request().postDataJSON()?.params?.name === "end-engine-home-step",
      { timeout: 7000 },
    );
    await drop.click();
    await saved;
    await lateStep.waitFor({ state: "detached" });
    // The fixture value carries fields the declared type leaves out.
    assert.equal((writes as readonly { args: Record<string, unknown> }[])[0]?.args.resolution, "cancelled");
    assert.equal(
      // The fixture value carries fields the declared type leaves out.
      (writes as readonly { args: Record<string, unknown> }[])[0]?.args.reason,
      "Work moved to a different site.",
    );
    assert.equal(await page.getByRole("button", { name: "Undo", exact: true }).count(), 0);
    const otherMove = late.getByRole("button", { name: feedback.title });
    await expect(otherMove).toBeDisabled();
    dropReadback.resolve();
    await expect(otherMove).toBeEnabled();

    const names = ["Dana Example", "Lee Example", "Morgan Example", "Taylor Example"];
    attendeeSteps.push(
      ...names.map((name, index) => {
        const id = `00000000-0000-4000-8000-00000000001${index}`;
        return {
          ...step,
          item_id: `next_action:${id}`,
          card_id: `next_action:${id}`,
          source_id: id,
          action_id: id,
          merged_source_ids: [id],
          title: "Review the site plan",
          context_label: name,
          section: "inbox",
          disposition: "inbox",
          deal_id: null,
          due_on: null,
          days_late: null,
          late_label: null,
          open_url: `/relationships?node=party:${id}`,
        };
      }),
    );
    await page.clock.fastForward(1000);
    await returnToTab(page);
    for (const name of names) {
      const card = late.locator("[data-inbox-row]").filter({ hasText: name });
      await card.locator(".v2-row-title", { hasText: "Review the site plan" }).waitFor();
      await card.getByText(name, { exact: false }).waitFor();
    }
    assert.equal(await late.getByRole("region", { name: "Late", exact: true }).count(), 0);
  });

// Meeting outcome reviews are Home moves: selecting one opens its decision in the focus pane.
async function meetingAnswerFixture(t: TestContext) {
  const server = await fixtureServer({ root: join(outDir, "site") });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  const deal = { id: "00000000-0000-4000-8000-000000000001", name: "Example Dental", owner: "joe" };
  const reviews = ["aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"].map((key, index) => ({
    key,
    title: `Example meeting ${index + 1}`,
    state: "needs_review",
    prompt: "Confirm whether this meeting happened.",
    start: "2026-11-19T13:00:00Z",
    end: "2026-11-19T14:00:00Z",
  }));
  const data: { board: { deals: (typeof deal)[] | null }; loseLog: boolean } = {
    board: { deals: [deal] },
    loseLog: false,
  };
  const receipts = new Map<
      unknown,
      { action: string; args: Record<string, unknown>; receipt: Record<string, unknown> }
    >(),
    attempts: { action: string; key: string | undefined; args: Record<string, unknown> }[] = [];
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        viewer: "joe",
        today: "2026-11-19",
        meetings: {
          state: "empty",
          reason: null,
          observed_at: "2026-11-19T15:00:00Z",
          notes: [],
          items: [],
          follow_up_reviews: reviews,
        },
        reminders: { state: "empty", reason: null, late: [], upcoming: [] },
      },
    }),
  );
  await page.route("**/mcp", (route) => {
    const { name } = route.request().postDataJSON().params;
    const body = name === "deal-room-board" ? data.board : { items: [] };
    return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(body) }] } } });
  });
  // The rolled-over agenda has neither review even while the stale Today view has both.
  await page.route("**/api/engine/calendar/agenda", (route) =>
    route.fulfill({ json: { confirmed: [], dismissed: [] } }),
  );
  async function save(route: Route, action: string, key: string | undefined) {
    const args = route.request().postDataJSON();
    attempts.push({ action, key, args });
    const prior = receipts.get(args.idempotency_key);
    const status = action === "log" ? 201 : 200;
    if (prior)
      return prior.action === action && JSON.stringify(prior.args) === JSON.stringify(args)
        ? route.fulfill({ status, json: { ...prior.receipt, replayed: true } })
        : route.fulfill({ status: 409, json: { error: "key_reuse" } });
    const receipt =
      action === "log"
        ? { activity_id: deal.id, existing: false, about: args.about }
        : { key, dismissed_at: "2026-11-19T15:00:00Z" };
    receipts.set(args.idempotency_key, { action, args, receipt });
    if (action === "log" && data.loseLog) return route.abort();
    return route.fulfill({ status, json: receipt });
  }
  await page.route("**/api/engine/activities", (route) =>
    save(route, "log", route.request().postDataJSON().calendar_review_key),
  );
  await page.route("**/api/engine/calendar/reviews/*/dismissal", (route) =>
    save(route, "dismiss", new URL(route.request().url()).pathname.split("/").at(-2) ?? ""),
  );
  await page.goto(`${server.origin}/?mode=live`);
  await page.locator("#homeRoot[data-home-ready]").waitFor();
  const moves = page.getByRole("region", { name: "Your Moves", exact: true });
  const notice = page.locator(".inbox-notice");
  const question = (index: number) =>
    page
      .getByRole("region", { name: "Selected move", exact: true })
      .locator(`[data-review="${required(reviews[index]).key}"]`);
  const openReview = async (index: number) => {
    await moves.locator(".home-move-row", { hasText: `Review ${required(reviews[index]).title}` }).click();
    const review = question(index).locator("[data-review-open]");
    if ((await review.getAttribute("aria-expanded")) !== "true") await review.click();
  };
  const log = async (index: number) => {
    await openReview(index);
    await question(index).getByLabel("Deal").selectOption(deal.id);
    await question(index).getByRole("button", { name: "It happened" }).click();
  };
  const dismiss = async (index: number) => {
    await openReview(index);
    await question(index).getByRole("button", { name: "Dismiss", exact: true }).click();
  };
  return {
    page,
    data,
    reviews,
    receipts,
    attempts,
    notice,
    question,
    openReview,
    log,
    dismiss,
    refresh: () => page.getByRole("button", { name: "Refresh Home", exact: true }).click(),
  };
}

test("stale meeting answers show the stored decision after the agenda rolls over", async (t) => {
  const { page, notice, log, dismiss, receipts } = await meetingAnswerFixture(t);
  await log(0);
  await notice.getByText("Meeting logged on Example Dental.", { exact: true }).waitFor();
  await dismiss(1);
  await notice.getByText("Meeting dismissed.", { exact: true }).waitFor();
  await page.reload();
  await dismiss(0);
  await notice.getByText("Meeting already logged.", { exact: true }).waitFor();
  await log(1);
  await notice.getByText("Meeting already dismissed.", { exact: true }).waitFor();
  assert.deepEqual(
    [...receipts.values()].map((row) => row.action),
    ["log", "dismiss"],
  );
});

test("an unconfirmed meeting log replays the original request after the title and deal list change", async (t) => {
  const { data, reviews, attempts, question, notice, log, refresh } = await meetingAnswerFixture(t);
  data.loseLog = true;
  await log(0);
  const check = question(0).getByRole("button", { name: "Check meeting log" });
  await check.waitFor();
  required(reviews[0]).title = "Rescheduled example meeting";
  data.board = { deals: [] };
  await refresh();
  await question(0)
    .getByRole("button", { name: `Confirm ${required(reviews[0]).title}`, exact: true })
    .waitFor();
  assert.equal(await question(0).getByLabel("Deal").count(), 0);
  await check.click();
  await notice.getByText("Meeting already logged.", { exact: true }).waitFor();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
});

test("malformed meeting deal results report a load failure and Refresh Home recovers", async (t) => {
  const { data, question, openReview, refresh } = await meetingAnswerFixture(t);
  await openReview(0);
  await question(0).getByLabel("Deal").waitFor();
  data.board = { deals: null };
  await refresh();
  await question(0).getByText("Couldn’t load deals.", { exact: true }).waitFor();
  assert.equal(await question(0).getByText("No open deals", { exact: false }).count(), 0);
  data.board = { deals: [] };
  await refresh();
  await question(0).getByText("No open deals to log this meeting on.", { exact: true }).waitFor();
});
