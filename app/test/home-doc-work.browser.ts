import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { docWorkWeeklyMediaType, type WeeklyWorkRef } from "../../shared/doc-work-wire.ts";
import { type Descriptor, startFixture } from "../scripts/fixture-http.ts";
import { createQaServer } from "../scripts/qa-fixture-server.ts";
import { chromium, quietLiveSocket } from "./browser-harness.ts";
import {
  dashboard,
  dashboardOf,
  id,
  mailCard,
  useHomeSectionsArtifact as prepareHome,
  step,
} from "./home-sections-fixture.ts";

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
  record_kind: "candidate",
  record_id: id(109),
  finished_at: "2026-11-03T16:00:00Z",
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
  failure: "runner_unavailable",
  finished_at: "2026-11-03T18:00:00Z",
  proposal_ids: [],
  draft_ids: [],
};
const tierOne = step(1, "Verify the deadline", { due_on: "2026-11-03" });
const overdue = step(2, "Return the call", { due_on: "2026-11-01", days_late: 2 });

async function open(t: TestContext, width: number, notes = [walkIn]) {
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
    items: [...(width > 1000 ? [followUp, reversible] : [followUp]), ...notes],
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

test("Same-day Field Notes with the same title group into one switchable row showing each office location", async (t) => {
  const firstOffice = {
    ...walkIn,
    id: id(120),
    record_id: id(124),
    why_now: "• Example Practice · Dental\n• 100 Oak Ave, Austin, TX 78701\n• Visit 1 · Ask about expansion",
  };
  const secondOffice = {
    ...walkIn,
    id: id(121),
    record_id: id(125),
    why_now:
      "• Example Practice · Dental\n• 200 Pine St, Austin, TX 78701\n• Visit 1 · Ask whether the office needs another exam room",
  };
  const otherPractice = {
    ...walkIn,
    id: id(122),
    record_id: id(126),
    title: "Field Notes · Harbor Dental",
    why_now: "• Harbor Dental · Dental\n• 300 Elm Rd, Austin, TX 78701\n• Visit 1 · Build rapport",
  };
  const { page } = await open(t, 1440, [walkIn, firstOffice, secondOffice, otherPractice]);
  const notes = page.locator(".home-move-row").filter({ hasText: walkIn.title });
  await expect(notes).toHaveCount(1);
  await expect(notes).toContainText("3 waiting");
  await expect(page.locator(".home-move-row").filter({ hasText: otherPractice.title })).toHaveCount(1);
  const countableCards = page.locator(".home-move-row").filter({ hasNotText: "Weekly opportunities" });
  await expect(countableCards).toHaveCount(6);
  const tabs = page.getByRole("group", { name: "Filter Your Moves" }).locator(".v2-segment");
  await expect(tabs.filter({ hasText: "All" }).locator(".v2-count")).toHaveText("6");
  await expect(tabs.filter({ hasText: "Email" }).locator(".v2-count")).toHaveText("0");
  await expect(tabs.filter({ hasText: "Tasks" }).locator(".v2-count")).toHaveText("6");
  await expect(tabs.filter({ hasText: "Leads" }).locator(".v2-count")).toHaveText("0");
  const [all, email, tasks, leads] = await tabs.locator(".v2-count").allTextContents();
  assert.equal(Number(all), Number(email) + Number(tasks) + Number(leads));
  await expect(page.locator("#navUnreadBadge")).toHaveText("6");
  await expect(page.locator(".home-docs-read p").first()).toContainText("6 moves.");
  assert.match(await page.title(), /^\(6\) /);
  await notes.click();
  const pane = page.getByRole("region", { name: walkIn.title, exact: true });
  await expect(pane.getByText("Meet the office manager", { exact: true })).toBeVisible();
  const switcher = pane.getByRole("region", { name: "3 waiting items" });
  await switcher.getByRole("button", { name: /100 Oak Ave, Austin, TX 78701/ }).click();
  await expect(pane.getByText("Visit 1 · Ask about expansion", { exact: true })).toBeVisible();
  await switcher.getByRole("button", { name: /200 Pine St, Austin, TX 78701/ }).click();
  await expect(
    pane.getByText("Visit 1 · Ask whether the office needs another exam room", { exact: true }),
  ).toBeVisible();
});

const bootSessionModules = [
  "ui-private-session.generated.js",
  "ui-boot-mode.generated.js",
  "ui-offline-tour-session.generated.js",
  "ui-request-budget.generated.js",
] as const;

const bootStreamPage = `<!doctype html><html data-home-boot><body><script type="module">
import { privateSession } from "/js/ui-private-session.generated.js";
window.bootStreamResult = (async () => {
  const session = privateSession();
  if (!session) throw new Error("Missing privateSession");
  const response = await session.fetch("/api/engine/home/boot", {
    headers: { Accept: "application/x-ndjson, application/json" },
  });
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing body reader");
  const decoder = new TextDecoder();
  const lines = [];
  let buffer = "";
  let released = false;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    const parts = (buffer + decoder.decode(value, { stream: true })).split("\\n");
    buffer = parts.pop() ?? "";
    lines.push(...parts.filter(Boolean));
    if (!released && lines.length > 0) {
      released = true;
      await window.releaseBootStream();
    }
  }
  reader.releaseLock();
  return lines.map((line) => JSON.parse(line).path);
})();
</script></body></html>`;

test("a held chunked NDJSON Home boot stream completes with requestfinished and no net::ERR_ABORTED", async (t) => {
  const routes = new Map<string, Descriptor>([
    ["/", { contentType: "text/html; charset=utf-8", body: bootStreamPage }],
    [
      "/auth/session",
      {
        contentType: "application/json",
        headers: { "x-doctorcre-partner-sign-in": "engine" },
        body: JSON.stringify({ actor: { slug: "joe" }, csrf_token: "synthetic" }),
      },
    ],
    [
      "/api/engine/home/boot",
      {
        contentType: "application/x-ndjson; charset=utf-8",
        body: `${JSON.stringify({ path: "/api/engine/home/today", body: { ok: true } })}\n`,
        partial: true,
        hold: "boot",
      },
    ],
  ]);
  for (const name of bootSessionModules) {
    routes.set(`/js/${name}`, {
      contentType: "text/javascript; charset=utf-8",
      body: await readFile(new URL(`../js/${name}`, import.meta.url)),
    });
  }
  const server = await startFixture({ routes });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  t.after(() => (page.isClosed() ? undefined : page.close()));

  let released = false;
  await page.exposeFunction("releaseBootStream", () => {
    released = true;
    server.release("boot");
  });
  const isBoot = (request: { url(): string }) => new URL(request.url()).pathname === "/api/engine/home/boot";
  const failures: (string | undefined)[] = [];
  const finished: string[] = [];
  page.on("requestfailed", (request) => {
    if (isBoot(request)) failures.push(request.failure()?.errorText);
  });
  page.on("requestfinished", (request) => {
    if (isBoot(request)) finished.push(request.url());
  });

  await page.goto(`${server.origin}/?mode=live`);
  const paths: unknown = await page.evaluate(() => Reflect.get(window, "bootStreamResult"));

  assert.equal(released, true);
  assert.deepEqual(paths, ["/api/engine/home/today"]);
  assert.deepEqual(failures, []);
  assert.equal(finished.length, 1);
});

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
  await expect(strip.getByRole("status").first()).toHaveText("Doc is working on 2 · Waiting for your Mac · 1");
  await expect(strip.getByRole("link", { name: "Waiting for your Mac · 1" })).toHaveAttribute("href", "/status");
  await expect(strip.getByText("Doc couldn’t finish 1")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry Prepare availability check" })).toBeHidden();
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
  await page.locator(".home-doc-strip summary").click();
  await expect(page.locator(".home-doc-strip details")).toContainText(
    "Prepare availability check · Mac wasn’t reachable",
  );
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
  await expect(page.locator(".home-move-list .home-rank-reason")).toHaveCount(0);
  const allCount = page.locator(".v2-segment", { hasText: "All" }).locator(".v2-count");
  await expect(allCount).toHaveText(/^\d+$/);
  const all = await allCount.textContent();
  await expect(page.locator("#navUnreadBadge")).toHaveText(all === "0" ? "" : (all ?? ""));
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

test("Home sends the weekly media type on all three work reads, reviews and skips weekly updates on desktop and phone, and hides them in Cover", async (t) => {
  const callId = id(401);
  const dealId = id(402);
  const contractorTurn = id(403);
  const contractorConv = id(404);
  const contractorUpdate = id(405);
  const clientTurn = id(406);
  const clientConv = id(407);
  const clientUpdate = id(408);
  const partnerCc = "dell@example.test";

  const contractorWork = {
    id: id(410),
    kind: "weekly_update",
    title: "Oak Plaza · Contractor update",
    why_now: "Site access confirmed for Thursday.",
    version: "weekly-v1",
    proposals: [],
    drafts: [],
    weekly_update: {
      call_id: callId,
      update_id: contractorUpdate,
      deal_id: dealId,
      deal_name: "Oak Plaza",
      conversation_id: contractorConv,
      turn_id: contractorTurn,
      draft_version: 1,
      audience: "vendor",
      role: "contractor",
      recipient_name: "Sam Builder",
      address: "contractor@example.test",
      revision: 1,
    } satisfies WeeklyWorkRef,
  };
  const clientWork = {
    id: id(412),
    kind: "weekly_update",
    title: "Oak Plaza · Client update",
    why_now: "Tour confirmed for Friday.",
    version: "weekly-v2",
    proposals: [],
    drafts: [],
    weekly_update: {
      call_id: callId,
      update_id: clientUpdate,
      deal_id: dealId,
      deal_name: "Oak Plaza",
      conversation_id: clientConv,
      turn_id: clientTurn,
      draft_version: 1,
      audience: "client",
      role: "client",
      recipient_name: "Dr. Avery",
      address: "client@example.test",
      revision: 1,
    } satisfies WeeklyWorkRef,
  };

  for (const width of [1440, 390] as const) {
    await t.test(`width ${width}`, async () => {
      const fixture = await dashboard(t, width, "light");
      const { page, state } = fixture;
      await quietLiveSocket(page);
      await page.route("**/auth/session", (route) =>
        route.fulfill({
          headers: { "x-doctorcre-partner-sign-in": "engine" },
          json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
        }),
      );
      state.items = [tierOne];
      const accepts = new Map<string, string | undefined>();
      let readyItems = [contractorWork, clientWork];
      type DraftFixture = {
        id: string;
        conversation_id: string;
        target_kind: string;
        target_id: string;
        recipients: string[];
        cc: string;
        subject: string;
        body: string;
        version: number;
        approved: boolean;
        copies: Record<string, unknown>[];
        attachments: unknown[];
      };
      const drafts = new Map<string, DraftFixture>([
        [
          contractorTurn,
          {
            id: contractorTurn,
            conversation_id: contractorConv,
            target_kind: "deal",
            target_id: dealId,
            recipients: ["contractor@example.test"],
            cc: partnerCc,
            subject: "Oak Plaza site access",
            body: "Site access is confirmed for Thursday at 2:00 PM.",
            version: 1,
            approved: false,
            copies: [],
            attachments: [],
          },
        ],
        [
          clientTurn,
          {
            id: clientTurn,
            conversation_id: clientConv,
            target_kind: "deal",
            target_id: dealId,
            recipients: ["client@example.test"],
            cc: partnerCc,
            subject: "Oak Plaza weekly update",
            body: "Your tour is confirmed for Friday morning.",
            version: 1,
            approved: false,
            copies: [],
            attachments: [],
          },
        ],
      ]);

      await page.route(workPath + "/ranked", (route) => {
        accepts.set("/ranked", route.request().headers().accept);
        return route.fulfill({
          json: {
            items: readyItems.map((item) => ({
              kind: "doc_work",
              record: { ref: { kind: "attention_item", id: item.id }, label: item.title, href: "/" },
              rank_reason: "Weekly call update",
            })),
            unavailable_sources: [],
          },
        });
      });
      await page.route(workPath + "/ready", (route) => {
        accepts.set("/ready", route.request().headers().accept);
        return route.fulfill({ json: { items: readyItems } });
      });
      await page.route(workPath, (route) => {
        accepts.set("", route.request().headers().accept);
        return route.fulfill({
          json: {
            items: [
              {
                id: id(415),
                event_id: id(416),
                kind: "weekly_call",
                record_kind: "weekly_call_input",
                record_id: id(417),
                source_version: "1",
                detected_at: "2026-11-02T18:00:00Z",
                expires_at: null,
                state: "working",
                created_at: "2026-11-02T18:00:00Z",
                attempts: 1,
                title: "Monday call extraction",
                why_now: null,
                failure: null,
                finished_at: null,
                proposal_ids: [],
                draft_ids: [],
              },
            ],
            strip: {
              working_count: 1,
              waiting_count: 0,
              waiting_since: null,
              failed_count: 0,
              failed_items: [],
            },
          },
        });
      });
      await page.route(workPath + "/pause-offers", (route) => route.fulfill({ json: { offers: [] } }));
      const genericDecisions: string[] = [];
      await page.route(`${workPath}/*/approve`, (route) => {
        genericDecisions.push(route.request().url());
        return route.fulfill({ status: 409, json: { error: "weekly_refused" } });
      });
      await page.route(`${workPath}/*/reject`, (route) => {
        genericDecisions.push(route.request().url());
        return route.fulfill({ status: 409, json: { error: "weekly_refused" } });
      });

      for (const [turnId, draft] of drafts) {
        await page.route(`**/api/engine/doc/conversations/${draft.conversation_id}`, (route) =>
          route.fulfill({
            json: {
              turns: [
                {
                  id: turnId,
                  state: "answered",
                  answer: {
                    kind: "answer",
                    proposal: {
                      kind: "new_email",
                      target: { ref: { kind: "deal", id: dealId } },
                      recipients: draft.recipients,
                      subject: draft.subject,
                      body: draft.body,
                    },
                  },
                },
              ],
            },
          }),
        );
        await page.route(`**/api/engine/doc/email-drafts/${turnId}`, (route) => route.fulfill({ json: draft }));
        await page.route(`**/api/engine/doc/email-drafts/${turnId}/edit`, (route) => {
          const input = route.request().postDataJSON();
          Object.assign(draft, { subject: input.subject, body: input.body, version: draft.version + 1 });
          return route.fulfill({ json: draft });
        });
        await page.route(`**/api/engine/doc/email-drafts/${turnId}/approval`, (route) => {
          const input = route.request().postDataJSON();
          assert.equal(input.version, draft.version);
          assert.equal(input.subject, draft.subject);
          assert.equal(input.body, draft.body);
          assert.deepEqual(input.recipients, draft.recipients);
          assert.equal(input.cc, partnerCc);
          Object.assign(draft, {
            approved: true,
            version: draft.version + 1,
            copies: [
              {
                draft_id: id(450),
                version: draft.version + 1,
                recipient: draft.recipients[0],
                attempt_id: id(451),
                outcome: "confirmed_sent",
                retry_eligible: false,
              },
            ],
          });
          return route.fulfill({ json: draft });
        });
      }
      const skipBodies: { idempotency_key?: string; version?: number }[] = [];
      await page.route(`**/api/engine/weekly-calls/${callId}/updates/${clientUpdate}/skip`, (route) => {
        skipBodies.push(route.request().postDataJSON());
        readyItems = readyItems.filter((item) => item.id !== clientWork.id);
        return route.fulfill({ json: { state: "skipped" } });
      });

      await fixture.open("/?mode=live");
      await expect(page.locator(".home-doc-strip")).toContainText("Monday call extraction");
      assert.equal(accepts.get("/ranked"), docWorkWeeklyMediaType);
      assert.equal(accepts.get("/ready"), docWorkWeeklyMediaType);
      assert.equal(accepts.get(""), docWorkWeeklyMediaType);

      const list = page.locator(".home-move-list");
      await list.getByRole("button", { name: /Oak Plaza · Contractor update/ }).click();
      const host =
        width < 760 ? page.getByRole("dialog", { name: contractorWork.title }) : page.locator(".home-doc-work-card");
      await expect(host).toBeVisible();
      await expect(host).toContainText("Vendor · Contractor");
      await expect(host.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
      await expect(host.getByRole("button", { name: "Reject", exact: true })).toHaveCount(0);
      await expect(host.getByLabel("Bcc")).toHaveCount(0);
      await expect(host.locator('input[type="file"]')).toHaveCount(0);
      await expect(host.getByLabel("To", { exact: true })).toHaveAttribute("readonly", "");
      await expect(host.getByLabel("To", { exact: true })).toHaveValue("contractor@example.test");
      await expect(host.getByLabel("Cc", { exact: true })).toHaveValue(partnerCc);

      await expect(host.getByText(/Review sources/)).toHaveCount(0);
      const screenshots = process.env.UI_SCREENSHOT_DIR;
      if (screenshots) {
        await page.screenshot({ path: `${screenshots}/home-weekly-${width}.png`, animations: "disabled" });
      }

      const body = host.getByLabel("Body", { exact: true });
      await body.fill("Site access is confirmed for Thursday at 2:00 PM with building management.");
      await expect(host.getByRole("button", { name: "Approve and send", exact: true })).toBeDisabled();
      await host.getByRole("button", { name: "Save draft", exact: true }).click();
      await expect(host.getByRole("button", { name: "Approve and send", exact: true })).toBeEnabled();
      await host.getByRole("button", { name: "Approve and send", exact: true }).click();
      await expect(host.getByText("Confirmed sent")).toBeVisible();
      await page
        .locator(".home-group-switcher")
        .getByRole("button", { name: /Oak Plaza · Client update/ })
        .click();
      const clientHost =
        width < 760 ? page.getByRole("dialog", { name: clientWork.title }) : page.locator(".home-doc-work-card");
      await expect(clientHost).toContainText("Client");
      // Skip refreshes Home's work reads; they must start before Cover's reads are counted.
      const refreshed = Promise.all(
        ["/ranked", "/ready", "", "/pause-offers"].map((read) =>
          page.waitForRequest(
            (request) => skipBodies.length === 1 && new URL(request.url()).pathname === `/api/engine/doc/work${read}`,
          ),
        ),
      );
      await clientHost.getByRole("button", { name: "Skip", exact: true }).click();
      await expect(page.locator(".home-doc-strip")).toContainText("Weekly update skipped.");
      await refreshed;
      assert.equal(skipBodies.length, 1);
      assert.equal(skipBodies[0]?.version, 1);
      assert.deepEqual(genericDecisions, []);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);

      // Cover view must never fetch private Doc work or expose weekly drafts.
      let coverReads = 0;
      page.on("request", (req) => {
        if (req.url().includes("/api/engine/doc/work")) coverReads++;
      });
      await fixture.open("/?mode=live&cover=dell");
      await expect(page.locator(".home-move-list")).toBeVisible();
      assert.equal(coverReads, 0);
      await expect(page.getByText("contractor@example.test")).toHaveCount(0);
    });
  }
});

const vendorStep = step(1, "Review the next action", {
  task_category: "Vendor Hunt",
  context_label: "Sample Lender",
  deal_id: null,
  open_url: `/relationships?node=party:${id(70)}&step=${id(1)}`,
  why: "First contact with the sample lending desk. They hear about new practices early.",
});
const suggestionHref = `/inbox/card/suggestion%3A${id(42)}?exact=1`;
const rankedRow = (fields: Record<string, unknown>) => ({ ...fields, rank_reason: "Waiting since 2026-11-02" });
const ranked = [
  rankedRow({
    kind: "follow_up",
    record: {
      ref: { kind: "attention_item", id: id(42) },
      label: "Prepare for the introduction",
      href: suggestionHref,
    },
    record_name: "Sample Dental Relocation",
    estimated_fee: 10000,
    due_on: null,
  }),
  rankedRow({
    kind: "deal",
    record: {
      ref: { kind: "attention_item", id: id(60) },
      label: "Sample Clinic Lease",
      href: `/deals?deal=${id(60)}`,
    },
    attention: { reason: "Email unanswered · 2d", since: "2026-11-02" },
    due_on: null,
  }),
  rankedRow({
    kind: "follow_up",
    record: { ref: { kind: "attention_item", id: id(1) }, label: vendorStep.title, href: "/" },
    record_name: "Sample Lender",
  }),
];

async function openRanked(t: TestContext, width: number, theme: "light" | "dark" = "dark") {
  const fixture = await dashboard(t, width, theme);
  const { page, state } = fixture;
  await quietLiveSocket(page);
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
    }),
  );
  state.items = [vendorStep, step(2, "Send the sample floor plan", { due_on: null })];
  Object.assign(state, { linkedDisposition: { ...mailCard, requested_item_id: `suggestion:${id(42)}` } });
  await page.route(workPath + "/ranked", (route) =>
    route.fulfill({ json: { items: ranked, unavailable_sources: [] } }),
  );
  await page.route(workPath + "/ready", (route) => route.fulfill({ json: { items: [] } }));
  await fixture.open("/?mode=live");
  return page;
}

test("every ranked Home card names its record and the work it asks for", async (t) => {
  const page = await openRanked(t, 1440);
  const rows = page.locator(".home-move-list .home-move-row");
  await expect(rows).toHaveCount(5);
  await expect(rows.nth(0)).toContainText("Deal · Suggestion");
  await expect(rows.nth(0).locator(".home-move-record")).toHaveText("Sample Dental Relocation");
  await expect(rows.nth(0).locator(".v2-row-title")).toHaveText("Prepare for the introduction");
  await expect(rows.nth(1).locator(".home-move-record")).toHaveText("Sample Clinic Lease");
  await expect(rows.nth(1).locator(".v2-row-title")).toHaveText("Answer the client or broker email");
  await expect(rows.nth(2).locator(".home-move-record")).toHaveText("Sample Lender");
  await expect(rows.nth(2).locator(".home-move-summary")).toHaveText("First contact with the sample lending desk.");
  assert.equal(await page.locator(".home-move-list a.home-move-row").count(), 0);
});

test("a ranked card opens in the Home pane with its review and a link out", async (t) => {
  const page = await openRanked(t, 1440);
  const pane = page.getByRole("region", { name: "Selected move" });
  await page.locator(".home-move-list .home-move-row").nth(1).click();
  assert.equal(new URL(page.url()).pathname, "/");
  await expect(pane.locator(".v2-pane-title")).toHaveText("Answer the client or broker email");
  await expect(pane.getByRole("link", { name: "Open deal" })).toHaveAttribute("href", `/deals?deal=${id(60)}`);

  await page.locator(".home-move-list .home-move-row").nth(0).click();
  assert.equal(new URL(page.url()).pathname, "/");
  await expect(pane.locator(".v2-pane-title")).toHaveText("Prepare for the introduction");
  await expect(pane.locator(".home-focus-context")).toHaveText("Sample Dental Relocation");
  await expect(pane.locator(".home-embedded-review, .inbox-detail").first()).toBeVisible();
  await expect(pane.getByRole("link", { name: "Open record" })).toHaveAttribute("href", suggestionHref);
});

test("the Home badge, Doc's read and All count the same moves, ranked or not", async (t) => {
  const page = await openRanked(t, 1440);
  const all = page.locator(".v2-segment", { hasText: "All" }).locator(".v2-count");
  await expect(all).toHaveText("4");
  await expect(page.locator("#navUnreadBadge")).toHaveText("4");
  await expect(page.locator(".home-docs-read p").first()).toContainText("4 moves.");
  assert.match(await page.title(), /^\(4\) /);
});

test("a phone opens a ranked card in the sheet", async (t) => {
  const page = await openRanked(t, 390);
  await page.locator(".home-move-list .home-move-row").nth(1).click();
  const sheet = page.locator("dialog[open]");
  await expect(sheet.locator(".v2-pane-title")).toHaveText("Answer the client or broker email");
  assert.equal(new URL(page.url()).pathname, "/");
});

test("Home counts each visible bundled row once and Inbox keeps the Home count on the badge", async (t) => {
  const fixture = await dashboard(t, 1440, "dark");
  const { page, state } = fixture;
  await quietLiveSocket(page);
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
    }),
  );
  const bundledEmail = {
    ...mailCard,
    card_id: `suggestion:${id(501)}`,
    item_id: `suggestion:${id(501)}`,
    source_id: id(501),
    proposal_id: id(501),
    title: "Review multi-suggestion email",
    suggestions: [
      { id: id(501), kind: "next_step", what: "Send survey" },
      { id: id(502), kind: "next_step", what: "Confirm tour" },
      { id: id(503), kind: "next_step", what: "Share floor plan" },
    ],
    merged_source_ids: [id(501), id(502), id(503)],
  };
  const singleStep = step(504, "Confirm site access", { due_on: null });
  state.items = [bundledEmail, singleStep];
  await page.route(workPath + "/ranked", (route) =>
    route.fulfill({
      json: {
        items: [
          rankedRow({
            kind: "email",
            record: { ref: { kind: "attention_item", id: id(501) }, label: bundledEmail.title, href: "/" },
          }),
          rankedRow({
            kind: "follow_up",
            record: { ref: { kind: "attention_item", id: id(504) }, label: singleStep.title, href: "/" },
          }),
        ],
        unavailable_sources: [],
      },
    }),
  );
  await page.route(workPath + "/ready", (route) => route.fulfill({ json: { items: [] } }));
  await fixture.open("/?mode=live");
  await expect(page.locator(".home-move-list .home-move-row")).toHaveCount(3);
  await expect(page.locator(".v2-segment", { hasText: "All" }).locator(".v2-count")).toHaveText("2");
  await expect(page.locator(".v2-segment", { hasText: "Email" }).locator(".v2-count")).toHaveText("1");
  await expect(page.locator(".v2-segment", { hasText: "Tasks" }).locator(".v2-count")).toHaveText("1");
  await expect(page.locator("#navUnreadBadge")).toHaveText("2");
  await expect(page.locator(".home-docs-read p").first()).toContainText("2 moves.");
  assert.match(await page.title(), /^\(2\) /);

  await page.route(workPath + "/ranked", (route) =>
    route.fulfill({
      json: {
        items: [
          rankedRow({
            kind: "email",
            record: { ref: { kind: "attention_item", id: id(501) }, label: bundledEmail.title, href: "/" },
          }),
          rankedRow({
            kind: "follow_up",
            record: { ref: { kind: "attention_item", id: id(504) }, label: singleStep.title, href: "/" },
          }),
          rankedRow({
            kind: "deal",
            record: { ref: { kind: "attention_item", id: id(505) }, label: "Sample Deal A", href: "/" },
          }),
          rankedRow({
            kind: "deal",
            record: { ref: { kind: "attention_item", id: id(506) }, label: "Sample Deal B", href: "/" },
          }),
          rankedRow({
            kind: "deal",
            record: { ref: { kind: "attention_item", id: id(507) }, label: "Sample Deal C", href: "/" },
          }),
        ],
        unavailable_sources: [],
      },
    }),
  );
  const shell = Promise.withResolvers<void>();
  await page.route("**/js/ui-app-shell.generated.js{,?v=*}", async (route) => {
    await shell.promise;
    await route.fallback();
  });
  await page.addInitScript(() => {
    document.addEventListener("doctorcre:home-count", (event) => {
      if (event instanceof CustomEvent) document.documentElement.dataset.inboxCount = String(event.detail);
    });
  });
  try {
    await fixture.open("/inbox?mode=live", { waitUntil: "commit" });
    await expect(page.locator("#inboxCommands h2")).toContainText("2");
    await expect(page.locator('section[aria-label="Inbox"] [data-inbox-row]')).toHaveCount(2);
    await expect(page.locator("html")).toHaveAttribute("data-inbox-count", "5");
    await expect(page.locator("#appShellNavigation")).toHaveCount(0);
  } finally {
    shell.resolve();
  }
  await expect(page.locator("#appShellNavigation")).toBeAttached();
  await expect(page.locator("#navUnreadBadge")).toHaveText("5");
  await fixture.open("/?mode=live");
  await expect(page.locator(".v2-segment", { hasText: "All" }).locator(".v2-count")).toHaveText("5");
  await expect(page.locator("#navUnreadBadge")).toHaveText("5");
});

test("Home asks a step once when ready Doc work already asks it, through its decision", async (t) => {
  const { page, state, open } = await dashboard(t, 1440, "light");
  await quietLiveSocket(page);
  const covered = followUp.proposals[0]?.id;
  const suggestion = (suggested: string, title: string, extra: string[] = []) => ({
    ...mailCard,
    card_id: `email:${suggested}`,
    item_id: `suggestion:${suggested}`,
    source_id: suggested,
    proposal_id: suggested,
    title,
    suggestions: [suggested, ...extra].map((each) => ({ id: each, kind: "next_step", routing_revision: "1" })),
    merged_source_ids: [suggested, ...extra],
  });
  assert.ok(covered);
  state.items = [suggestion(covered, "Check the plans"), suggestion(id(701), "Order the survey")];
  const phase = {
    ...followUp.proposals[0],
    id: id(702),
    kind: "phase_move",
    what: null,
    evidence: "They chose an area.",
    to_phase: "site_selection",
  };
  let ready = [{ ...followUp, proposals: [...followUp.proposals, phase] }];
  const reads = { hold: Promise.withResolvers<void>(), held: false, detailsDown: true };
  await page.route(`${workPath}/ranked`, (route) =>
    route.fulfill({
      json: {
        items: [
          ...ready.map((work) =>
            rankedRow({
              kind: "doc_work",
              record: { ref: { kind: "attention_item", id: work.id }, label: work.title, href: "/" },
              suggestion_ids: [covered],
            }),
          ),
          rankedRow({
            kind: "email",
            record: { ref: { kind: "attention_item", id: id(701) }, label: "Order the survey", href: "/" },
          }),
        ],
        unavailable_sources: [],
      },
    }),
  );
  await page.route(`${workPath}/ready`, (route) =>
    route.fulfill(reads.detailsDown ? { status: 503 } : { json: { items: ready } }),
  );
  await page.route(`${workPath}/${followUp.id}/approve`, (route) => {
    ready = [];
    reads.held = true;
    return route.fulfill({ json: { state: "approved", work_id: followUp.id, can_undo: false, undo: [] } });
  });
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", async (route) => {
    if (reads.held) await reads.hold.promise;
    await route.fallback();
  });
  // Until the work's details load, its step stays readable as its own card.
  await open("/?mode=live");
  await expect(page.locator("#navUnreadBadge")).toHaveText("3");
  // Inbox draws no Doc work, so its list keeps the suggestion while the badge stays at Home's two asks.
  reads.detailsDown = false;
  state.items.push(suggestion(id(703), "Call the surveyor"));
  await open("/inbox?mode=live");
  const inbox = page.locator('section[aria-label="Inbox"] [data-inbox-row]');
  await expect(inbox).toHaveCount(3);
  await expect(page.locator("#navUnreadBadge")).toHaveText("3");
  state.items.pop();
  await page.getByRole("button", { name: "Refresh inbox" }).click();
  await expect(inbox).toHaveCount(2);
  await expect(page.locator("#navUnreadBadge")).toHaveText("2");
  await open("/?mode=live");
  const rows = page.locator(".home-move-list .home-move-row").filter({ hasNotText: "Weekly opportunities" });
  const count = (tab: string) => page.locator(".v2-segment", { hasText: tab }).locator(".v2-count");
  const counts = async (all: string, email: string, tasks: string) => {
    await expect(rows).toHaveCount(Number(all));
    await expect(count("All")).toHaveText(all);
    await expect(count("Email")).toHaveText(email);
    await expect(count("Tasks")).toHaveText(tasks);
    await expect(page.locator("#navUnreadBadge")).toHaveText(all);
    await expect(page.locator(".home-docs-read p").first()).toContainText(`${all} move`);
    assert.ok((await page.title()).startsWith(`(${all}) `));
  };
  await counts("2", "1", "1");
  await rows.filter({ hasText: followUp.title }).click();
  const pane = page.getByRole("region", { name: followUp.title, exact: true });
  await expect(pane.getByText("A request for plans.", { exact: true })).toBeVisible();
  await expect(pane.getByRole("link", { name: "See where this came from" })).toHaveAttribute(
    "href",
    `/inbox/card/suggestion%3A${covered}?exact=1`,
  );
  await expect(pane.getByText("site selection", { exact: true })).toBeVisible();
  await pane.getByRole("button", { name: "Edit before approving" }).click();
  await expect(pane.getByRole("link", { name: "See where this came from" })).toHaveCount(0);
  await pane.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Approved. Drafts are waiting for review.")).toBeVisible();
  await counts("1", "1", "0");
  reads.hold.resolve();
});

test("A step settled with its Doc work stays gone when an earlier Engine ranks it separately and ranking fails", async (t) => {
  const { page, state, open } = await dashboard(t, 1440, "light");
  await quietLiveSocket(page);
  const [settled] = followUp.proposals;
  assert.ok(settled);
  const suggestion = (suggested: string, title: string) => ({
    ...mailCard,
    card_id: `email:${suggested}`,
    item_id: `suggestion:${suggested}`,
    source_id: suggested,
    proposal_id: suggested,
    title,
    suggestions: [{ id: suggested, kind: "next_step", routing_revision: "1" }],
    merged_source_ids: [suggested],
  });
  const distinct = suggestion(id(701), "Order the survey");
  state.items = [suggestion(settled.id, "Check the plans"), distinct];
  const refresh = { approved: false, ranking: Promise.withResolvers<void>() };
  const rank = (kind: string, ref: string, label: string) =>
    rankedRow({ kind, record: { ref: { kind: "attention_item", id: ref }, label, href: "/" } });
  await page.route(`${workPath}/ranked`, async (route) => {
    if (refresh.approved) {
      await refresh.ranking.promise;
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({
      json: {
        items: [
          rank("doc_work", followUp.id, followUp.title),
          rank("email", settled.id, "Check the plans"),
          rank("email", id(701), "Order the survey"),
        ],
        unavailable_sources: [],
      },
    });
  });
  await page.route(`${workPath}/ready`, (route) =>
    route.fulfill({ json: { items: refresh.approved ? [] : [followUp] } }),
  );
  await page.route(`${workPath}/${followUp.id}/approve`, (route) => {
    refresh.approved = true;
    state.items = [distinct];
    return route.fulfill({ json: { state: "approved", work_id: followUp.id, can_undo: false, undo: [] } });
  });
  await open("/?mode=live");
  const rows = page.locator(".home-move-list .home-move-row").filter({ hasNotText: "Weekly opportunities" });
  const allCount = page.locator(".v2-segment", { hasText: "All" }).locator(".v2-count");
  await expect(rows).toHaveCount(3);
  await expect(page.locator("#navUnreadBadge")).toHaveText("3");

  await rows.filter({ hasText: followUp.title }).click();
  await page
    .getByRole("region", { name: followUp.title, exact: true })
    .getByRole("button", { name: "Approve" })
    .click();
  await expect(page.getByText("Approved. Drafts are waiting for review.")).toBeVisible();
  const onlyDistinctRemains = async () => {
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Order the survey");
    await expect(allCount).toHaveText("1");
    await expect(page.locator("#navUnreadBadge")).toHaveText("1");
  };
  await onlyDistinctRemains();
  refresh.ranking.resolve();
  await expect(page.getByText(/Home ranking/)).toBeVisible();
  await onlyDistinctRemains();
});

test("Home filter tabs, badge, title, and Doc's read match rendered bundled rows across Email, Tasks, Field Notes, and Leads", async (t) => {
  const fixture = await dashboard(t, 1440, "dark");
  const { page, state } = fixture;
  await quietLiveSocket(page);
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      headers: { "x-doctorcre-partner-sign-in": "engine" },
      json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
    }),
  );

  const sharedDeal = id(600);
  const sharedTask = step(601, "Send revised floor plan", {
    deal_id: sharedDeal,
    context_label: "Harbor Dental",
    due_on: "2026-11-03",
  });
  const sharedEmail = {
    ...mailCard,
    card_id: `reply_draft:${id(602)}`,
    item_id: `reply_draft:${id(602)}`,
    source_id: id(602),
    reply_draft_id: id(602),
    reply_draft_status: "pending",
    kind_label: "Reply draft",
    deal_id: null,
    display_deal: { id: sharedDeal, name: "Harbor Dental" },
    context_label: "Harbor Dental",
    title: "Reply to broker on TI",
    suggestions: [],
    merged_source_ids: [id(602)],
  };
  const digest = (n: number) => ({
    ...mailCard,
    card_id: `suggestion:${id(n)}`,
    item_id: `suggestion:${id(n)}`,
    source_id: id(n),
    proposal_id: id(n),
    deal_id: null,
    open_url: null,
    title: "Example Daily Digest",
    source_activity: {
      kind: "email",
      id: id(n + 20),
      sender: "digest@example.test",
      subject: "Example Daily Digest",
      happened_at: "2026-11-03T15:00:00Z",
    },
    suggestions: [
      {
        id: id(n),
        proposal_id: id(n),
        activity_id: id(n + 20),
        kind: "file_to_deal",
        deal_id: id(n + 40),
        activity_kind: "email",
        subject: "Example Daily Digest",
        display_group: id(n),
      },
    ],
    filing_members: [
      {
        proposal_id: id(n),
        activity_id: id(n + 20),
        kind: "file_to_deal",
        deal_id: id(n + 40),
        activity_kind: "email",
        subject: "Example Daily Digest",
        display_group: id(n),
      },
    ],
    merged_source_ids: [id(n)],
  });
  const threadEmail = (n: number, subject: string) => ({
    ...mailCard,
    card_id: `suggestion:${id(n)}`,
    item_id: `suggestion:${id(n)}`,
    source_id: id(n),
    proposal_id: id(n),
    deal_id: null,
    title: subject,
    source_activity: {
      kind: "email",
      id: id(n + 20),
      sender: "broker@example.test",
      subject,
      happened_at: "2026-11-03T16:00:00Z",
    },
    suggestions: [{ id: id(n), kind: "possible_new_deal" }],
    merged_source_ids: [id(n)],
  });
  const noteA = {
    ...walkIn,
    id: id(610),
    record_id: id(620),
    why_now: "• Example Practice · Dental\n• 100 Oak Ave, Austin, TX 78701\n• Visit 1 · Ask about expansion",
  };
  const noteB = {
    ...walkIn,
    id: id(611),
    record_id: id(621),
    why_now: "• Example Practice · Dental\n• 200 Pine St, Austin, TX 78701\n• Visit 1 · Ask about lease renewal",
  };

  state.items = [
    sharedTask,
    sharedEmail,
    digest(603),
    digest(604),
    threadEmail(605, "Harbor Suite Inquiry"),
    threadEmail(606, "Re: Harbor Suite Inquiry"),
  ];

  const olderSuggestions: object[] = [];
  const ranking = {
    items: [
      rankedRow({
        kind: "follow_up",
        record: { ref: { kind: "attention_item", id: id(601) }, label: sharedTask.title, href: "/" },
      }),
      rankedRow({
        kind: "email",
        record: { ref: { kind: "attention_item", id: id(602) }, label: sharedEmail.title, href: "/" },
      }),
      rankedRow({
        kind: "email",
        record: { ref: { kind: "attention_item", id: id(603) }, label: "Example Daily Digest", href: "/" },
      }),
      rankedRow({
        kind: "email",
        record: { ref: { kind: "attention_item", id: id(604) }, label: "Example Daily Digest", href: "/" },
      }),
      rankedRow({
        kind: "email",
        record: { ref: { kind: "attention_item", id: id(605) }, label: "Harbor Suite Inquiry", href: "/" },
      }),
      rankedRow({
        kind: "email",
        record: { ref: { kind: "attention_item", id: id(606) }, label: "Re: Harbor Suite Inquiry", href: "/" },
      }),
      rankedRow({
        kind: "doc_work",
        record: { ref: { kind: "attention_item", id: noteA.id }, label: noteA.title, href: "/" },
      }),
      rankedRow({
        kind: "doc_work",
        record: { ref: { kind: "attention_item", id: noteB.id }, label: noteB.title, href: "/" },
      }),
    ],
    unavailable_sources: [],
    older_suggestions: olderSuggestions,
  };
  await page.route(workPath + "/ranked", (route) => route.fulfill({ json: ranking }));
  await page.route(workPath + "/ready", (route) => route.fulfill({ json: { items: [noteA, noteB] } }));
  await page.route("**/api/engine/lead-management/outreach/daily-batch", (route) =>
    route.fulfill({
      json: {
        schema_version: "lead-daily-outreach.v1",
        date: "2026-11-03",
        state: "ready",
        preview_fingerprint: "a".repeat(64),
        approved: 0,
        drafts: [
          {
            enrollment_id: id(630),
            profile_id: id(631),
            name: "Avery Example",
            vertical: "dental",
            city: "Harbor City",
            sequence_name: "Dental Associates",
            reason: "Planning a new office",
            touches: [
              {
                step_order: 1,
                delay_days: 0,
                subject: "Space near you",
                body: "Hello, a suite near you fits your plans.",
              },
            ],
          },
        ],
      },
    }),
  );
  await page.route("**/api/engine/leads/call-list", (route) =>
    route.fulfill({
      json: {
        schema_version: "lead-call-list.v1",
        items: [641, 642].map((n) => ({
          lead_id: id(n),
          party_id: id(n + 10),
          name: `Example Prospect ${n}`,
          practice_name: "Example Practice",
          stage: "qualified",
          market_name: "Example Market",
          specialty: "Dentistry",
          city: "Harbor City",
          state: null,
          owner_slug: "joe",
          phone: "+12025550100",
          email: "sample@example.test",
          reason_summary: "Follow-up due today",
          reason_kind: "overdue_next_step",
          radar_signal: null,
          href: `/leads?view=calls&lead=${id(n)}`,
        })),
      },
    }),
  );

  await fixture.open("/?mode=live");
  const tabs = page.getByRole("group", { name: "Filter Your Moves" }).locator(".v2-segment");
  const ordinaryRows = page
    .locator('.home-move-list [data-inbox-row]:not([data-inbox-row^="outreach:"]) .home-move-row')
    .filter({ hasNotText: "Weekly opportunities" });
  const outreachRows = page.locator('.home-move-list [data-inbox-row^="outreach:"] .home-move-row');
  const callRows = page.locator(".home-move-list .home-call-row");
  const expectRenderedParity = async (
    tabLabel: "All" | "Email" | "Tasks" | "Leads",
    expected: { ordinary: number; outreach: number; calls: number },
  ) => {
    const total = expected.ordinary + expected.outreach + expected.calls;
    await expect(tabs.filter({ hasText: new RegExp(`^${tabLabel}\\b`) }).locator(".v2-count")).toHaveText(
      String(total),
    );
    await expect(ordinaryRows).toHaveCount(expected.ordinary);
    await expect(outreachRows).toHaveCount(expected.outreach);
    await expect(callRows).toHaveCount(expected.calls);
    assert.equal((await ordinaryRows.count()) + (await outreachRows.count()) + (await callRows.count()), total);
  };

  // All: 4 bundled queue rows (1 mixed deal + 1 digest + 1 thread + 1 Field Notes) + 1 outreach draft + 2 call list = 7.
  await expect(tabs.filter({ hasText: /^Email\b/ }).locator(".v2-count")).toHaveText("3");
  await expect(tabs.filter({ hasText: /^Tasks\b/ }).locator(".v2-count")).toHaveText("2");
  await expect(tabs.filter({ hasText: /^Leads\b/ }).locator(".v2-count")).toHaveText("3");
  await expect(page.locator("#navUnreadBadge")).toHaveText("7");
  await expect(page.locator(".home-docs-read p").first()).toContainText("7 moves.");
  assert.match(await page.title(), /^\(7\) /);
  await expectRenderedParity("All", { ordinary: 4, outreach: 1, calls: 2 });

  await tabs.filter({ hasText: /^Email\b/ }).click();
  await expectRenderedParity("Email", { ordinary: 3, outreach: 0, calls: 0 });

  await tabs.filter({ hasText: /^Tasks\b/ }).click();
  await expectRenderedParity("Tasks", { ordinary: 2, outreach: 0, calls: 0 });

  await tabs.filter({ hasText: /^Leads\b/ }).click();
  await expectRenderedParity("Leads", { ordinary: 0, outreach: 1, calls: 2 });

  // Every other source of Home moves: one coming date and one started meeting join; the rest stay out.
  const cleared = step(608, "Check the example lease");
  state.items.push(threadEmail(607, "Earlier suite note"), cleared);
  olderSuggestions.push({
    id: id(607),
    title: "Earlier suite note",
    activity_id: null,
    routing_revision: "1",
    version: "shown",
  });
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    route.fulfill({
      json: {
        ...dashboardOf(state.items),
        doc_notes: {
          cleared: [{ kind: "step", item_id: cleared.item_id, base_version: cleared.base_version }],
          directions: [],
        },
      },
    }),
  );
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({
      json: {
        schema_version: "calendar-critical-dates.v1",
        critical_dates: [
          {
            id: id(650),
            deal_id: id(651),
            deal_name: "Sample Suite",
            kind: "Lease expires",
            due_on: "2026-11-05",
            done: false,
          },
        ],
      },
    }),
  );
  const review = (key: string, start: string, end: string) => ({
    key: key.repeat(16),
    title: `Sample visit ${key}`,
    start,
    end,
    state: "needs_review",
  });
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today: "2026-11-03",
        viewer: "joe",
        meetings: {
          state: "ready",
          items: [],
          follow_up_reviews: [
            review("a", "2026-11-03T14:00:00Z", "2026-11-03T15:00:00Z"),
            review("b", "2026-11-03T20:00:00Z", "2026-11-03T21:00:00Z"),
          ],
        },
      },
    }),
  );
  await fixture.open("/?mode=live");
  await expectRenderedParity("All", { ordinary: 6, outreach: 1, calls: 2 });
  await expect(page.locator("#navUnreadBadge")).toHaveText("9");
  await fixture.open("/inbox?mode=live");
  await expect(page.locator("#navUnreadBadge")).toHaveText("9");
});

test("390px phone Field Notes switcher keeps trailing metadata inside the switcher without clipping", async (t) => {
  const longNotes = [
    "5200 Example Boulevard, Harbor City, Harbor City",
    "5120 Example Boulevard, Harbor City, Harbor City",
    "5190 Example Boulevard, Harbor City, Harbor City",
  ].map((address, index) => ({
    ...walkIn,
    id: id(660 + index),
    record_id: id(670 + index),
    why_now: `• Example Practice · Dental\n• ${address}\n• Visit 1 · Build rapport`,
  }));
  const { page } = await open(t, 390, [walkIn, ...longNotes]);
  const notesRow = page.locator(".home-move-row").filter({ hasText: walkIn.title });
  await expect(notesRow).toHaveCount(1);
  await notesRow.click();
  const switcher = page.getByRole("dialog", { name: walkIn.title }).locator(".home-group-switcher");
  await expect(switcher).toBeVisible();
  const metrics = await switcher.evaluate((el) => {
    const switcherRect = el.getBoundingClientRect();
    const list = el.querySelector(".home-group-switcher-list");
    const items = Array.from(el.querySelectorAll(".home-group-switcher-item")).map((btn) => {
      const btnRect = btn.getBoundingClientRect();
      const metaRect = btn.querySelector(".home-group-switcher-meta")?.getBoundingClientRect();
      return {
        btnRightOverflow: btnRect.right - switcherRect.right,
        metaRightOverflow: metaRect ? metaRect.right - switcherRect.right : null,
        metaWidth: metaRect?.width ?? 0,
        btnHeight: btnRect.height,
      };
    });
    return {
      docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      listOverflowX: list ? list.scrollWidth - list.clientWidth : null,
      items,
    };
  });
  assert.equal(metrics.docOverflowX, 0);
  assert.equal(metrics.listOverflowX, 0);
  assert.equal(metrics.items.length, 4);
  for (const item of metrics.items) {
    assert.ok(item.btnRightOverflow <= 0.5, `button overflowed switcher: ${JSON.stringify(item)}`);
    assert.ok(
      item.metaRightOverflow !== null && item.metaRightOverflow <= 0.5 && item.metaWidth > 0,
      `meta clipped outside switcher: ${JSON.stringify(item)}`,
    );
    assert.ok(item.btnHeight >= 43.99, `touch target too short: ${JSON.stringify(item)}`);
  }
});

for (const [width, height] of [
  [390, 844],
  [430, 932],
  [820, 1180],
  [1440, 900],
] as const) {
  test(`long Field Notes keep all waiting items reachable at ${width}×${height}`, async (t) => {
    const notes = Array.from({ length: 10 }, (_, index) => ({
      ...walkIn,
      id: id(700 + index),
      record_id: id(710 + index),
      why_now: `${"• Ask about move timing and confirm who can review the proposed floor plan.\n".repeat(20)}• Office ${index + 1}`,
    }));
    const { page } = await open(t, width, notes);
    await page.setViewportSize({ width, height });
    const row = page.locator(".home-move-row").filter({ hasText: walkIn.title });
    await expect(row).toContainText("10 waiting");
    await row.click();
    const pane = page.getByRole(width < 768 ? "dialog" : "region", { name: walkIn.title, exact: true });
    const switcher = pane.getByRole("region", { name: "10 waiting items" });
    const items = switcher.getByRole("button");
    await expect(items).toHaveCount(notes.length);
    assert.equal(
      await switcher.evaluate((el) => el.scrollHeight - el.clientHeight),
      0,
      "the switcher must fit its header and scrollable list",
    );
    assert.equal(await page.locator("html").evaluate((el) => el.scrollWidth - el.clientWidth), 0);
    assert.equal(await pane.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
    const endOfNotes = pane.getByText("Office 1", { exact: true });
    await endOfNotes.scrollIntoViewIfNeeded();
    await expect(endOfNotes).toBeInViewport();
    for (const [index, item] of (await items.all()).entries()) {
      await item.scrollIntoViewIfNeeded();
      await expect(item).toBeInViewport({ ratio: 0.99 });
      await item.click();
      await expect(item).toHaveAttribute("aria-current", "true");
      await expect(pane.getByText(`Office ${index + 1}`, { exact: true })).toBeVisible();
    }
  });
}
