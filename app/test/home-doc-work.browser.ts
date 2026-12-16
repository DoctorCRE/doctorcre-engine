import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { createQaServer } from "../scripts/qa-fixture-server.mjs";
import { chromium, quietLiveSocket } from "./browser-harness.mjs";
import { dashboard, id, mailCard, useHomeSectionsArtifact as prepareHome, step } from "./home-sections-fixture.mjs";

prepareHome();
const workPath = "**/api/engine/doc/work";
const followUp = {
  id: id(101),
  kind: "deal_quiet",
  title: "Prepare lease follow-up",
  why_now: "The lead asked for plans.\nCheck the timing before sending.",
  version: "first",
  proposals: [
    {
      id: id(102),
      kind: "next_step",
      what: "Check the plans",
      due_on: null,
      evidence: "A request for plans.",
      to_phase: null,
      to_stage: null,
    },
  ],
  drafts: [{ id: id(103), subject: "Plans for review", body: "Here are the plans." }],
};
const walkIn = {
  id: id(104),
  kind: "weekly_practice_list",
  title: "Field Notes · Example Practice",
  why_now: "• Meet the office manager\n• Ask about move timing",
  version: "weekly",
  proposals: [],
  drafts: [],
};
const reversible = {
  ...followUp,
  id: id(108),
  title: "Confirm availability",
  proposals: followUp.proposals.map((proposal) => ({ ...proposal, id: id(110), what: "Check availability" })),
  drafts: [],
};
const failed = {
  id: id(105),
  event_id: id(106),
  kind: "deal_quiet",
  record_kind: "deal",
  record_id: id(107),
  source_version: "1",
  detected_at: "2026-11-02T18:00:00Z",
  expires_at: null,
  state: "failed",
  created_at: "2026-11-02T18:00:00Z",
  attempts: 3,
  title: "Prepare availability check",
  why_now: null,
  failure: "Example failure",
  finished_at: "2026-11-03T18:00:00Z",
  proposal_ids: [],
  draft_ids: [],
};
const tierOne = step(1, "Verify the deadline", { due_on: "2026-11-03" });
const overdue = step(2, "Return the call", { due_on: "2026-11-01", days_late: 2 });

async function open(t: TestContext, width: number) {
  const fixture = await dashboard(t, width, "light");
  const { page, state } = fixture;
  await quietLiveSocket(page);
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
    }),
  );
  state.items = [overdue, tierOne];
  const result = {
    items: width > 1000 ? [followUp, reversible, walkIn] : [followUp, walkIn],
    failed: true,
    offer: false,
  };
  const rank = (kind: string, ref: string, label: string, rank_reason: string) => ({
    kind,
    record: { ref: { kind: "attention_item", id: ref }, label, href: "/" },
    rank_reason,
  });
  await page.route(workPath + "/ranked", (route) =>
    route.fulfill({
      json: {
        items: [
          rank("follow_up", id(1), tierOne.title, "Partner ask"),
          rank("follow_up", id(2), overdue.title, "2 days overdue"),
          ...result.items.map((item) => rank("doc_work", item.id, item.title, "Waiting since 2026-11-02")),
        ],
        unavailable_sources: [],
      },
    }),
  );
  await page.route(workPath + "/ready", (route) => route.fulfill({ json: { items: result.items } }));
  await page.route(workPath, (route) =>
    route.fulfill({
      json: {
        items: result.failed ? [failed] : [],
        strip: {
          working_count: 2,
          waiting_count: 1,
          waiting_since: "2026-11-02T18:00:00Z",
          failed_count: Number(result.failed),
          failed_items: result.failed ? [failed] : [],
        },
      },
    }),
  );
  await page.route(workPath + "/pause-offers", (route) =>
    route.fulfill({
      json: { offers: result.offer ? [{ job_kind: "weekly_practice_list" }] : [] },
    }),
  );
  await fixture.open("/?mode=live");
  return { page, result };
}

test("ranked Home edits one prepared reply, approves it for review, and can undo saved steps", async (t) => {
  const { page, result } = await open(t, 1440);
  await expect(page.locator("#navUnreadBadge")).toHaveText("5");
  const list = page.locator(".home-move-list");
  await expect(list.locator(".v2-row-title")).toHaveText([
    tierOne.title,
    overdue.title,
    followUp.title,
    reversible.title,
    walkIn.title,
    "Weekly opportunities",
  ]);
  await expect(page.locator(".home-docs-read")).toContainText("Start with Verify the deadline. Partner ask.");
  await expect(list.getByText("2 days overdue", { exact: true })).toBeVisible();
  const strip = page.locator(".home-doc-strip");
  await expect(strip).toContainText("Doc is working on 2 · Waiting for your Mac · 1 · Doc couldn’t finish 1");
  await expect(strip.getByRole("alert")).toHaveCount(0);

  await page.route(workPath + "/" + followUp.id + "/approve", (route) => {
    const { idempotency_key, ...command } = route.request().postDataJSON();
    assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
    assert.deepEqual(command, {
      version: followUp.version,
      step_edits: [{ proposal_id: followUp.proposals[0]?.id, what: "Confirm the site plans", due_on: "2026-11-06" }],
      draft_edits: [{ draft_id: followUp.drafts[0]?.id, body: "I’ll send the latest plans." }],
    });
    result.items = [reversible, walkIn];
    return route.fulfill({ json: { work_id: followUp.id, state: "approved", can_undo: false, undo: [] } });
  });
  await page.route(`${workPath}/${reversible.id}/approve`, (route) => {
    const { idempotency_key, ...command } = route.request().postDataJSON();
    assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
    assert.deepEqual(command, { version: reversible.version, step_edits: [], draft_edits: [] });
    result.items = [walkIn];
    return route.fulfill({
      json: {
        work_id: reversible.id,
        state: "approved",
        can_undo: true,
        undo: [{ next_step_id: id(109), change_id: 47 }],
      },
    });
  });
  await page.route("**/api/engine/next-steps/" + id(109) + "/end", (route) => {
    assert.equal(route.request().postDataJSON().base_version, 47);
    assert.equal(route.request().postDataJSON().resolution, "cancelled");
    return route.fulfill({ json: { next_step_id: id(109), status: "cancelled", change_id: 48 } });
  });
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /send|schedule|reply-drafts/.test(new URL(request.url()).pathname))
      sent.push(request.url());
  });
  await list.getByRole("button", { name: /Prepare lease follow-up/ }).click();
  const card = page.locator(".home-doc-work-card");
  await expect(card.getByText(followUp.why_now)).toHaveCSS("white-space", "pre-wrap");
  await card.getByRole("button", { name: "Edit before approving" }).click();
  await card.getByLabel("Step", { exact: true }).fill("Confirm the site plans");
  await card.getByLabel("Due date").fill("2026-11-06");
  await card.getByLabel("Message").fill("I’ll send the latest plans.");
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(strip).toContainText("Drafts are waiting for review");
  await expect(list.getByText(followUp.title)).toHaveCount(0);
  await expect(page.locator("#navUnreadBadge")).toHaveText("4");
  assert.deepEqual(sent, []);
  await expect(strip.getByRole("button", { name: "Undo" })).toHaveCount(0);
  await list.getByRole("button", { name: /Confirm availability/ }).click();
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(list.getByText(reversible.title)).toHaveCount(0);
  await strip.getByRole("button", { name: "Undo" }).click();
  await expect(strip).toContainText("Saved steps undone");
});

test("phone review keeps edits after a changed source, and shows Field Notes, reject reason and retry", async (t) => {
  const { page, result } = await open(t, 390);
  const list = page.locator(".home-move-list");
  const sheet = page.getByRole("dialog", { name: followUp.title });
  await page.route(workPath + "/" + followUp.id + "/approve", (route) => {
    result.items = [{ ...followUp, version: "refreshed", why_now: "The deal now has a different deadline." }, walkIn];
    return route.fulfill({ status: 409, json: { error: "changed" } });
  });
  await list.getByRole("button", { name: /Prepare lease follow-up/ }).click();
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Edit before approving" }).click();
  await sheet.getByLabel("Message").fill("My unsaved reply");
  await sheet.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(sheet.getByRole("status")).toContainText("The source record changed");
  await expect(sheet.getByText("The deal now has a different deadline.")).toBeVisible();
  await expect(sheet.getByLabel("Message")).toHaveValue("My unsaved reply");
  await sheet.getByRole("button", { name: "Back" }).click();

  await page.route(workPath + "/" + walkIn.id + "/reject", (route) => {
    const { idempotency_key, ...command } = route.request().postDataJSON();
    assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
    assert.deepEqual(command, { version: walkIn.version, reason: "not_needed", note: "This practice moved." });
    result.items = result.items.filter(({ id: item }) => item !== walkIn.id);
    result.offer = true;
    return route.fulfill({ json: { work_id: walkIn.id, state: "rejected" } });
  });
  await list.getByRole("button", { name: /Field Notes/ }).click();
  const fieldNotes = page.getByRole("dialog", { name: walkIn.title });
  await expect(fieldNotes.getByRole("listitem")).toHaveText(["Meet the office manager", "Ask about move timing"]);
  await fieldNotes.getByRole("button", { name: "Reject", exact: true }).click();
  await fieldNotes.getByLabel("Reason", { exact: true }).selectOption("not_needed");
  await fieldNotes.getByLabel("Note (optional)").fill("This practice moved.");
  await fieldNotes.getByRole("button", { name: "Reject work" }).click();
  await expect(page.locator(".home-doc-strip")).toContainText("Pause suggestion · weekly practice suggestions");
  await expect(page.getByRole("link", { name: "Doc preferences" })).toHaveAttribute("href", "/settings#docPreferences");

  await page.route(workPath + "/" + failed.id + "/retry", (route) => {
    assert.match(route.request().postDataJSON().idempotency_key, /^[0-9a-f-]{36}$/);
    result.failed = false;
    return route.fulfill({ json: { id: failed.id, state: "queued" } });
  });
  await page.getByRole("button", { name: "Retry Prepare availability check" }).click();
  await expect(page.getByText("Work queued for Doc.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry Prepare availability check" })).toHaveCount(0);
});

test("approval checks the version that was opened before a newer draft arrives", async (t) => {
  const { page, result } = await open(t, 1440);
  const card = page.locator(".home-doc-work-card");
  await page
    .locator(".home-move-list")
    .getByRole("button", { name: /Prepare lease follow-up/ })
    .click();
  await card.getByRole("button", { name: "Edit before approving" }).click();
  await card.getByLabel("Message").fill("My revision to the original reply.");

  const revised = {
    ...followUp,
    title: "Prepare revised lease follow-up",
    version: "newer",
    drafts: [{ id: id(103), subject: "Newer subject", body: "Another session revised this reply." }],
  };
  result.items = result.items.map((item) => (item.id === revised.id ? revised : item));
  await page.getByRole("button", { name: "Refresh Home" }).click();
  await expect(
    page.locator(".home-move-list").getByRole("button", { name: /Prepare revised lease follow-up/ }),
  ).toBeVisible();

  await page.route(`${workPath}/${followUp.id}/approve`, (route) =>
    route.request().postDataJSON().version === revised.version
      ? route.fulfill({ json: { work_id: followUp.id, state: "approved", can_undo: false, undo: [] } })
      : route.fulfill({ status: 409, json: { error: "changed" } }),
  );
  const approval = page.waitForRequest((request) => request.url().endsWith(`/work/${followUp.id}/approve`));
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  assert.equal((await approval).postDataJSON().version, followUp.version);
  await expect(card.getByRole("status")).toContainText("The source record changed");
  await expect(card.getByLabel("Subject")).toHaveValue(revised.drafts[0]?.subject ?? "");
  await expect(card.getByLabel("Message")).toHaveValue("My revision to the original reply.");
});

for (const unavailable of ["ready", "ranked", "ranked and ready"] as const) {
  test(`a failed ${unavailable} refresh keeps the open editor and recovers its read`, async (t) => {
    const { page, result } = await open(t, 1440);
    const card = page.locator(".home-doc-work-card");
    const list = page.locator(".home-move-list");
    const refresh = page.getByRole("button", { name: "Refresh Home" });
    await list.getByRole("button", { name: /Prepare lease follow-up/ }).click();
    await card.getByRole("button", { name: "Edit before approving" }).click();
    await card.getByLabel("Message").fill("Keep this unsaved reply.");

    const failures = [
      ...(unavailable === "ready" ? [] : [{ path: `${workPath}/ranked`, warning: "Home ranking unavailable." }]),
      ...(unavailable === "ranked" ? [] : [{ path: `${workPath}/ready`, warning: "Doc work unavailable." }]),
    ];
    let readsUnavailable = true;
    for (const { path } of failures) {
      await page.route(path, (route) =>
        readsUnavailable ? route.fulfill({ status: 503, json: { error: "database_unavailable" } }) : route.fallback(),
      );
    }
    await refresh.click();
    for (const { warning } of failures) await expect(page.getByText(warning, { exact: true })).toBeVisible();
    await expect(list.getByRole("button", { name: /Prepare lease follow-up/ })).toHaveAttribute("aria-pressed", "true");
    await expect(card.getByLabel("Message")).toHaveValue("Keep this unsaved reply.");

    readsUnavailable = false;
    const refreshed = { ...followUp, title: "Review current lease follow-up", version: "recovered" };
    result.items = result.items.map((item) => (item.id === refreshed.id ? refreshed : item));
    if (unavailable === "ranked and ready") await page.clock.fastForward(61_000);
    else await refresh.click();
    await expect(list.getByRole("button", { name: /Review current lease follow-up/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    for (const { warning } of failures) await expect(page.getByText(warning, { exact: true })).toHaveCount(0);
    await expect(card.getByLabel("Message")).toHaveValue("Keep this unsaved reply.");
  });
}

test("Inbox lets the partner review or clear only older suggestions and refreshes after a conflict", async (t) => {
  const { page, state, open } = await dashboard(t, 1280, "light");
  const suggestion = (n: number, title: string) => ({
    ...mailCard,
    item_id: `suggestion:${id(n)}`,
    source_id: id(n),
    title,
    suggestions: [{ id: id(n), kind: "next_step", routing_revision: "1" }],
    merged_source_ids: [id(n)],
  });
  const current = suggestion(301, "Current site plan");
  const old = suggestion(302, "Earlier site plan");
  const changed = suggestion(303, "Earlier survey");
  state.items = [current, old, changed];
  const writes: string[] = [];
  let conflict = true;
  await page.route(`${workPath}/ranked`, (route) =>
    route.fulfill({
      json: {
        items: [
          {
            kind: "email",
            record: { ref: { id: current.source_id }, label: current.title, href: "/" },
            rank_reason: "Due today",
          },
        ],
        older_suggestions: [old, changed]
          .filter((item) => state.items.includes(item))
          .map((item) => ({
            id: item.source_id,
            title: item.title,
            activity_id: null,
            routing_revision: "1",
            version: "shown",
          })),
        unavailable_sources: [],
      },
    }),
  );
  await page.route("**/mcp", (route) => {
    const { name, arguments: args } = route.request().postDataJSON().params;
    if (name !== "decide-engine-home-proposal") return route.fallback();
    assert.equal(args.decision, "dismiss");
    assert.equal(args.expected_version, "shown");
    writes.push(args.id);
    if (conflict && args.id === changed.source_id)
      return route.fulfill({ status: 409, json: { error: "already_decided" } });
    state.items = state.items.filter((item) => item.item_id !== `suggestion:${args.id}`);
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: JSON.stringify({ proposal_id: args.id, status: "dismissed" }) }] },
      },
    });
  });
  await open("/?mode=live");
  await expect(page.locator("#navUnreadBadge")).toHaveText("1");
  await expect(page.locator(`[data-inbox-row="${old.item_id}"]`)).toHaveCount(0);
  await open("/inbox?mode=live");
  const shelf = page.locator("details").filter({ hasText: "Older suggestions" });
  await expect(shelf.locator("summary")).toContainText("2");
  await shelf.locator("summary").click();
  await expect(shelf.getByRole("link", { name: old.title })).toHaveAttribute(
    "href",
    `/inbox/card/suggestion%3A${old.source_id}?exact=1`,
  );
  await expect(page.locator('section[aria-label="Inbox"] [data-inbox-row]')).toHaveCount(1);
  assert.deepEqual(writes, []);
  await shelf.getByRole("button", { name: "Clear all" }).click();
  await expect(shelf.locator("summary")).toContainText("1");
  await expect(page.getByRole("alert")).toContainText("1");
  assert.deepEqual(writes.sort(), [old.source_id, changed.source_id]);
  conflict = false;
  await shelf.getByRole("button", { name: "Clear all" }).click();
  await expect(shelf).toHaveCount(0);
  await expect(page.getByText("Older suggestions cleared.")).toBeVisible();
  await expect(page.getByText(current.title, { exact: true })).toBeVisible();
});

test("QA Home hides an empty ranking and Settings never requests it", async (t) => {
  const server = await (await createQaServer()).start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.request.post(`${server.origin}/api/test/seed`, {
    data: { namespace: "ranked-home", viewer: "joe", reset: true },
  });
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/engine/doc/work/ranked")) reads.push(request.url());
  });
  await page.goto(server.origin + "/");
  await expect(page.locator("#navUnreadBadge")).toHaveCount(1);
  await expect(page.locator("#navUnreadBadge")).toBeHidden();
  await page.goto(server.origin + "/settings");
  await expect(page.locator('[data-app-nav-item][href="/"]').first()).toBeAttached();
  assert.equal(reads.length, 1);
  assert.deepEqual(errors, []);
});

test("an approved weekly letter survives reload and Mark sent retries only the same mailing", async (t) => {
  const { page, result } = await open(t, 1440);
  const letter = {
    ...walkIn,
    title: "Mail a letter to Example Practice",
    why_now: "Box 4, Example City",
    state: "ready",
  };
  result.items = [letter];
  await page.reload();
  const row = page.locator(".home-move-list").getByRole("button", { name: /Mail a letter/ });
  const card = page.locator(".home-doc-work-card");
  const mark = card.getByRole("button", { name: "Mark sent" });
  const calls: string[] = [];
  await page.route(`${workPath}/${letter.id}/approve`, (route) => {
    letter.state = "approved";
    return route.fulfill({ json: { work_id: letter.id, state: "approved", can_undo: false, undo: [] } });
  });
  await page.route(`${workPath}/${letter.id}/mark-sent`, (route) => {
    assert.equal(route.request().method(), "POST");
    const { idempotency_key } = route.request().postDataJSON();
    assert.match(idempotency_key, /^[0-9a-f-]{36}$/);
    calls.push(idempotency_key);
    if (calls.length === 1) return route.abort();
    result.items = [];
    return route.fulfill({ json: { work_id: letter.id, state: "sent", activity_id: id(112) } });
  });
  await row.click();
  await expect(mark).toHaveCount(0);
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(mark).toBeVisible();
  assert.deepEqual(calls, []);
  await page.reload();
  await row.click();
  await mark.click();
  await expect(card.getByRole("status")).toContainText("Try again");
  await mark.click();
  await expect(page.locator(".home-doc-strip")).toContainText("Letter marked sent");
  await expect(row).toHaveCount(0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0], calls[1]);
});
