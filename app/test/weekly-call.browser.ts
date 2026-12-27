import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { expect } from "@playwright/test";
import type { Page, Route, WebSocketRoute } from "playwright";
import { buildArtifact } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { scenario } from "./browser-scenario.ts";

const week = "2026-12-14";
const callId = "11111111-1111-4111-8111-111111111101";
const deal = "22222222-2222-4222-8222-222222222201";
const quietDeal = "22222222-2222-4222-8222-222222222202";
const parkedDeal = "22222222-2222-4222-8222-222222222203";
const endedDeal = "22222222-2222-4222-8222-222222222204";
const prospect = "33333333-3333-4333-8333-333333333301";
const reviewId = "44444444-4444-4444-8444-444444444401";
const inputId = "55555555-5555-4555-8555-555555555501";

let outDir = "";
before(async () => {
  outDir = temporaryDirectory("weekly-call-");
  await buildArtifact({ root: process.cwd(), outDir });
});
after(() => rm(outDir, { recursive: true, force: true }));

type Note = { id: string; by: "joe" | "dell"; at: string; text: string };
type Post = { path: string; body: Record<string, unknown>; csrf: string | null };

// A stand-in for the Engine's weekly routes and Monday marks, holding what each save changed.
function engine(
  extraReviewItems: Record<string, unknown>[] = [],
  activeDealFields: Record<string, unknown> = {},
  extraRoster: Record<string, unknown>[] = [],
) {
  let started = false;
  const markedIds = new Set<string>();
  let reads = 0;
  const notes: Note[] = [];
  const inputs: Record<string, unknown>[] = [];
  const posts: Post[] = [];
  const snapshot = () => ({
    viewer: "joe",
    call: {
      id: callId,
      week_of: week,
      opened_by: "joe",
      started_at: "2026-12-14T16:00:00.000Z",
      ended_at: null,
      window_start: null,
      revision: 1,
      prepared_revision: null,
    },
    roster: [
      {
        id: deal,
        name: "Example Northside Clinic",
        owner: "joe",
        phase: "negotiation",
        scope: "local",
        account_name: null,
        active: true,
        next_step: "Confirm counter terms",
        due_on: "2026-12-18",
        notes,
        evidence_revision: 1 + notes.length,
      },
      ...extraRoster,
    ],
    inputs,
    excerpts: [],
    coverage: [
      { deal_id: deal, status: "pending", discussed: notes.length > 0, preparation: null },
      ...extraRoster.map((entry) => ({
        deal_id: entry.id,
        status: entry.active === false ? "unavailable" : "pending",
        discussed: Array.isArray(entry.notes) && entry.notes.length > 0,
        preparation: null,
      })),
    ],
  });
  const stampReviewed = (item: Record<string, unknown>) => {
    const id =
      typeof item.deal_id === "string" ? item.deal_id : typeof item.party_id === "string" ? item.party_id : null;
    return id && markedIds.has(id)
      ? { ...item, seen_change_id: 2, reviewed: { by: "joe", at: "2026-12-14T16:05:00Z", review_id: reviewId } }
      : item;
  };
  const review = () => ({
    items: [
      ...extraReviewItems.map(stampReviewed),
      stampReviewed({
        deal_id: deal,
        name: "Example Northside Clinic",
        owner: "joe",
        phase: "negotiation",
        next_step: "Confirm counter terms",
        seen: 1,
        seen_change_id: 1,
        reviewed: null,
        since_review: { status: "changed", highlights: ["1 offer changed"] },
        ...activeDealFields,
      }),
      stampReviewed({
        party_id: prospect,
        name: "Example Bayside Pediatrics",
        seen_change_id: 1,
        reviewed: null,
        state: "open",
      }),
    ],
  });
  async function weekly(route: Route) {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (request.method() === "GET") {
      reads += 1;
      return started
        ? route.fulfill({ json: snapshot() })
        : searchParams.get("allow_empty") === "1"
          ? route.fulfill({ body: "null", contentType: "application/json" })
          : route.fulfill({ status: 404, json: { error: "not_found" } });
    }
    const body = request.postDataJSON();
    posts.push({ path: pathname, body, csrf: request.headers()["x-carr-csrf"] ?? null });
    if (pathname === "/api/engine/weekly-calls") {
      started = true;
      return route.fulfill({ status: 201, json: snapshot().call });
    }
    if (pathname.endsWith("/notes")) {
      notes.push({ id: crypto.randomUUID(), by: "joe", at: "2026-12-14T16:10:00.000Z", text: body.text });
      return route.fulfill({ status: 201, json: { deal_id: deal, revision: 1 + notes.length } });
    }
    if (pathname.endsWith("/inputs")) {
      inputs.push({
        id: inputId,
        source_kind: "text",
        status: "sealed",
        progress: "waiting_for_mac",
        consented_by: "joe",
        expires_at: "2026-12-21T16:00:00.000Z",
        failure: null,
      });
      return route.fulfill({ status: 201, json: { input_id: inputId, status: "sealed", extraction_work_id: null } });
    }
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  }
  async function marks(route: Route) {
    const request = route.request();
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      posts.push({ path: new URL(request.url()).pathname, body, csrf: null });
      const targetId =
        typeof body.deal_id === "string" ? body.deal_id : typeof body.party_id === "string" ? body.party_id : null;
      if (targetId) markedIds.add(targetId);
      return route.fulfill({ json: { review_id: reviewId } });
    }
    return route.fulfill({ json: review(), headers: { "x-doctorcre-deal-saves": "on" } });
  }
  return { weekly, marks, review, posts, notes, reads: () => reads };
}

// The hub: one socket per tab, Dell present on the same deal, and every frame the tab sent.
function hub() {
  const sockets: WebSocketRoute[] = [];
  const sent: Record<string, unknown>[] = [];
  const closed = new Set<WebSocketRoute>();
  const handle = (socket: WebSocketRoute) => {
    sockets.push(socket);
    socket.onClose(() => closed.add(socket));
    socket.send(JSON.stringify({ type: "hello", epoch: "fixture", seq: 0 }));
    socket.onMessage((data) => {
      if (data === "ping") return socket.send("pong");
      const message = JSON.parse(String(data));
      sent.push(message);
      if (message.type === "call_join")
        socket.send(
          JSON.stringify({
            type: "call_presence",
            sessionId: message.sessionId,
            peers: [{ partner: "dell", dealId: deal, field: "note" }],
          }),
        );
    });
  };
  return {
    handle,
    sockets,
    sent,
    closed: () => closed.size,
    joins: () => sent.filter(({ type }) => type === "call_join"),
  };
}

async function openMonday(page: Page, fake: ReturnType<typeof engine>, live: ReturnType<typeof hub>) {
  const html = (await readFile(join(outDir, "site", "monday-review.html"), "utf8")).replace(
    '<html lang="en" data-first-paint>',
    '<html lang="en" data-first-paint data-partner-sign-in="engine">',
  );
  await page.route(/\/deals\?view=review&mode=live(?:&|$)/, (route) =>
    route.fulfill({ body: html, contentType: "text/html", headers: { "x-doctorcre-partner-sign-in": "engine" } }),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/engine/weekly-reviews**", fake.marks);
  await page.route("**/api/engine/weekly-calls**", fake.weekly);
  // A reconnect carries its cursor in the query.
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, live.handle);
}

test("Monday review opens unstarted weeks without failed reads or console errors", async (t) => {
  const { page, open } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-14T16:00:00Z" });
  await openMonday(page, engine(), hub());
  const statuses: number[] = [];
  const errors: string[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/engine/weekly-calls") statuses.push(response.status());
  });
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await open("/deals?view=review&mode=live");
  await expect(page.getByRole("button", { name: "Start weekly call" })).toBeVisible();
  await page.getByRole("button", { name: "Previous week" }).click();
  await expect(page.getByRole("button", { name: "This week" })).toBeVisible();
  await expect.poll(() => statuses).toEqual([200, 200]);
  await expect(page.getByText("Could not load the weekly call.")).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("Monday review prioritizes changed deals and reveals quiet deals on demand", { timeout: 120_000 }, async (t) => {
  const { page, open } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-14T16:00:00Z" });
  const fake = engine([
    {
      deal_id: quietDeal,
      name: "Example Quiet Deal",
      phase: "research",
      seen_change_id: 1,
      since_review: { status: "quiet", highlights: [] },
    },
  ]);
  await openMonday(page, fake, hub());
  await open("/deals?view=review&mode=live");

  const main = page.locator("#mondayReview");
  const changed = main.getByRole("link", { name: "Example Northside Clinic" });
  const quiet = main.getByRole("link", { name: "Example Quiet Deal" });
  const disclosure = main.getByText("Quiet deals (1)", { exact: true });
  await expect(main.getByRole("link").nth(1)).toHaveText("Example Northside Clinic");
  await expect(main.getByText("Changed: 1 offer changed")).toBeVisible();
  await expect(quiet).toBeHidden();
  await disclosure.click();
  await expect(quiet).toBeVisible();
  const quietRow = main.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Example Quiet Deal" }) });
  await expect(quietRow.getByRole("button", { name: "Reviewed" })).toBeVisible();
  await expect(quietRow.locator("summary").getByText("Add note", { exact: true })).toBeVisible();
  await disclosure.click();
  await expect(quiet).toBeHidden();
  const search = main.getByRole("searchbox", { name: "Search review items" });
  await search.fill("Quiet Deal");
  await expect(quiet).toBeVisible();
  await expect(changed).toBeHidden();
  await search.clear();
  await main.getByRole("button", { name: "Research", exact: true }).click();
  await expect(quiet).toBeVisible();
  await open(`/deals?view=review&mode=live&item=deal-${quietDeal}`);
  await expect(quiet).toBeVisible();
  await expect(disclosure).toHaveCount(0);
});

for (const width of [1440, 1024, 390]) {
  test(`Monday review runs the weekly call at ${width}px on the tab's one socket`, { timeout: 120_000 }, async (t) => {
    const { page, open } = await scenario(t, {
      root: join(outDir, "site"),
      now: "2026-12-14T16:00:00Z",
      page: { viewport: { width, height: 900 } },
    });
    const fake = engine();
    const live = hub();
    await openMonday(page, fake, live);
    await open("/deals?view=review&mode=live");

    const main = page.locator("#mondayReview");
    await expect(main.getByRole("link", { name: "Example Bayside Pediatrics" })).toBeVisible();
    await expect(main.getByRole("link", { name: "Example Northside Clinic" })).toBeVisible();
    await main.getByRole("button", { name: "Start weekly call" }).click();

    // The call holds the deal row; the prospect stays in Monday review; no row is drawn twice.
    const row = main.locator(`[data-call-deal="${deal}"]`);
    await expect(row).toBeVisible();
    await expect(main.locator(`#deal-${deal}`)).toHaveCount(1);
    await expect(main.getByRole("link", { name: "Example Bayside Pediatrics" })).toBeVisible();
    await expect.poll(() => live.joins().length).toBe(1);
    assert.deepEqual(live.joins()[0], { type: "call_join", sessionId: callId });
    assert.equal(live.sockets.length, 1, "presence rides the shell's socket");
    await expect(main.getByText("Dell here")).toBeVisible();

    // Dell's pointer lands on Joe's copy of the row.
    await row.scrollIntoViewIfNeeded();
    live.sockets[0]?.send(
      JSON.stringify({
        type: "call_pointer",
        sessionId: callId,
        partner: "dell",
        dealId: deal,
        anchor: "row",
        x: 0.5,
        y: 0.5,
      }),
    );
    await expect(page.locator("[data-call-pointer='dell']")).toBeVisible();

    // A note saved in the call persists, and a hub notice rereads the call.
    await row.getByLabel(/Add note for Example Northside Clinic/).fill("Landlord sent the redline.");
    await row.getByRole("button", { name: "Save note" }).click();
    await expect(row.locator(`[data-latest-note="${deal}"]`)).toContainText("Landlord sent the redline.");
    assert.deepEqual(
      fake.posts.find(({ path }) => path.endsWith("/notes"))?.body.revision,
      1,
      "the note names the deal's evidence revision",
    );
    const before = fake.reads();
    live.sockets[0]?.send(JSON.stringify({ type: "notice", topic: "weekly_call", id: callId, version: null, seq: 1 }));
    await expect.poll(() => fake.reads()).toBeGreaterThan(before);

    // Monday marks keep working from the call row.
    await row.getByRole("button", { name: "Reviewed" }).click();
    await expect(row.getByText("Reviewed by Joe")).toBeVisible();
    assert.equal(fake.posts.find(({ path }) => path === "/api/engine/weekly-reviews")?.body.deal_id, deal);

    // Pasted transcript text goes up with the partner's own CSRF token.
    await main.getByLabel("Everyone on this call agreed to record or import it").check();
    await main.getByLabel("Paste transcript text").fill("Joe: Northside wants the redline by Friday.");
    await main.getByRole("button", { name: "Import pasted text" }).click();
    await expect(main.getByText("Transcript uploaded for excerpt review.")).toBeVisible();
    const imported = fake.posts.find(({ path }) => path.endsWith("/inputs"));
    assert.equal(imported?.body.source_kind, "text");
    assert.equal(imported?.csrf, "synthetic");

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `${width}px layout overflows by ${overflow}px`);

    // A dropped socket reconnects and rejoins; leaving the page closes it, which ends presence at the hub.
    await live.sockets[0]?.close();
    // The scenario's fixed clock holds the retry timer until it is advanced.
    await page.clock.fastForward(2_000);
    await expect.poll(() => live.joins().length).toBe(2);
    assert.equal(live.sockets.length, 2);
    await open("/?mode=live");
    await expect.poll(() => live.closed()).toBe(2);
  });
}

const partnerSnapshot = {
  week_of: week,
  observed_at: "2026-12-14T16:00:00.000Z",
  deals: [
    {
      deal_id: deal,
      name: "Example Northside Clinic",
      owner: "joe",
      phase: "negotiation",
      latest_event: { kind: "phase", phase: "negotiation", on: "2026-12-11" },
      quiet: false,
      next_step: { what: "Confirm counter terms", due_on: "2026-12-18" },
    },
    {
      deal_id: quietDeal,
      name: "Example Quiet Deal",
      owner: "dell",
      phase: "research",
      latest_event: null,
      quiet: true,
      next_step: null,
    },
    {
      deal_id: parkedDeal,
      name: "Example Unplaced Deal",
      owner: null,
      phase: null,
      latest_event: null,
      quiet: false,
      next_step: { what: "Choose a market", due_on: null },
    },
  ],
  critical_dates: [
    {
      id: reviewId,
      deal_id: deal,
      deal_name: "Example Northside Clinic",
      label: "LOI expiry",
      due_on: "2026-12-16",
    },
  ],
  fees: [
    {
      id: inputId,
      deal_id: endedDeal,
      deal_name: "Example Riverview Ortho",
      status: "overdue",
      amount: "12500.50",
      due_on: "2026-12-10",
    },
  ],
};

for (const width of [1440, 390]) {
  test(`Partner snapshot shows and copies the week at ${width}px in a read-only session`, {
    timeout: 120_000,
  }, async (t) => {
    const { page, open, origin } = await scenario(t, {
      root: join(outDir, "site"),
      now: "2026-12-14T16:00:00Z",
      page: { viewport: { width, height: 900 } },
    });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await openMonday(page, engine(), hub());
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic", read_only: true } }),
    );
    let reads = 0;
    await page.route(/\/api\/engine\/weekly-calls\/partner-snapshot(?:\?|$)/, (route) => {
      reads += 1;
      return route.fulfill({
        json: new URL(route.request().url()).searchParams.has("include_unpaid")
          ? {
              ...partnerSnapshot,
              unpaid_invoices: [
                { id: quietDeal, deal_id: quietDeal, deal_name: "Example Quiet Deal", days_open: 87, amount: null },
              ],
            }
          : partnerSnapshot,
      });
    });
    await open("/deals?view=review&mode=live");

    const main = page.locator("#mondayReview");
    const summary = main.getByText("Partner snapshot", { exact: true });
    await expect(main.getByText("Weekly call", { exact: true })).toBeVisible();
    const [snapshotBox, callBox] = await Promise.all([
      summary.boundingBox(),
      main.getByText("Weekly call", { exact: true }).boundingBox(),
    ]);
    assert.ok(snapshotBox && callBox && snapshotBox.y < callBox.y, "the snapshot sits above the call");
    assert.equal(reads, 0, "nothing is read until the section opens");
    await summary.click();

    const deals = main.getByRole("region", { name: "Active deals (3)" });
    await expect(deals.getByRole("listitem")).toHaveText([
      "Example Northside ClinicNegotiating · JoeLatest: Moved to Negotiating · Fri, Dec 11, 2026Next step: Confirm counter terms · Due Fri, Dec 18, 2026",
      "Example Quiet DealResearch · DellQuiet for 14 daysNo next step",
      "Example Unplaced DealNo stage · UnassignedNo recorded activity in the last 7 daysNext step: Choose a market",
    ]);
    await expect(deals.getByRole("link", { name: "Example Northside Clinic" })).toHaveAttribute(
      "href",
      `/deals?deal=${deal}&mode=live`,
    );
    const dates = main.getByRole("region", { name: "Upcoming critical dates" });
    await expect(dates.getByRole("listitem")).toHaveText(["Example Northside ClinicLOI expiry · Wed, Dec 16, 2026"]);
    await expect(dates.getByRole("link")).toHaveAttribute("href", `/deals?deal=${deal}&mode=live`);
    const fees = main.getByRole("region", { name: "Fee milestones" });
    await expect(fees.getByRole("listitem")).toHaveText([
      "Example Riverview OrthoOverdue · $12,500.50 · Thu, Dec 10, 2026",
      "Example Quiet DealUnpaid 87 days · Amount not recorded",
    ]);
    await expect(main.getByText("Week of Dec 14", { exact: true })).toBeVisible();
    await expect(fees.getByRole("link", { name: "Example Riverview Ortho" })).toHaveAttribute(
      "href",
      `/deals?deal=${endedDeal}&mode=live`,
    );
    await expect(deals.getByText("1 active deal quiet for 14 days or more.")).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `${width}px layout overflows by ${overflow}px`);

    await main.getByRole("button", { name: "Copy for email" }).click();
    await expect(main.getByText("Copied", { exact: true })).toBeVisible();
    const link = (id: string) => `${origin}/deals?deal=${id}&mode=live`;
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      `Partner snapshot
Week of Dec 14

Upcoming critical dates

Example Northside Clinic
LOI expiry · Wed, Dec 16, 2026
${link(deal)}

Fee milestones

Example Riverview Ortho
Overdue · $12,500.50 · Thu, Dec 10, 2026
${link(endedDeal)}

Example Quiet Deal
Unpaid 87 days · Amount not recorded
${link(quietDeal)}

Active deals (3)

1 active deal quiet for 14 days or more.

Example Northside Clinic
Negotiating · Joe
Latest: Moved to Negotiating · Fri, Dec 11, 2026
Next step: Confirm counter terms · Due Fri, Dec 18, 2026
${link(deal)}

Example Quiet Deal
Research · Dell
Quiet for 14 days
No next step
${link(quietDeal)}

Example Unplaced Deal
No stage · Unassigned
No recorded activity in the last 7 days
Next step: Choose a market
${link(parkedDeal)}`,
    );

    await summary.click();
    await expect(deals).toHaveCount(0);
    await summary.click();
    await expect(deals).toBeVisible();
    assert.equal(reads, 2, "each opening reads once");
  });
}

test("Partner snapshot failures and an older Engine leave the review and call working", {
  timeout: 120_000,
}, async (t) => {
  const { page, open, origin } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-14T16:00:00Z" });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const fake = engine();
  await openMonday(page, fake, hub());
  const answers: { status?: number; json: unknown }[] = [
    { status: 503, json: partnerSnapshot },
    { json: { ...partnerSnapshot, fees: [{ ...partnerSnapshot.fees[0], amount: null }] } },
    { json: { ...partnerSnapshot, deals: [], critical_dates: [], fees: [] } },
    { status: 404, json: { error: "not_found" } },
  ];
  await page.route(/\/api\/engine\/weekly-calls\/partner-snapshot(?:\?|$)/, (route) =>
    route.fulfill(answers.shift() ?? { status: 500, json: {} }),
  );
  await open("/deals?view=review&mode=live");

  const main = page.locator("#mondayReview");
  const summary = main.getByText("Partner snapshot", { exact: true });
  const failed = main.getByText("Could not load the partner snapshot.");
  await summary.click();
  await expect(failed).toBeVisible();
  await main.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => answers.length).toBe(2);
  await expect(failed).toBeVisible();

  const row = main
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: "Example Bayside Pediatrics" }) });
  await row.getByRole("button", { name: "Reviewed" }).click();
  await expect(row.getByText(/Reviewed by Joe/)).toBeVisible();
  await main.getByRole("button", { name: "Start weekly call" }).click();
  await expect(main.locator(`[data-call-deal="${deal}"]`)).toBeVisible();

  await main.getByRole("button", { name: "Retry" }).click();
  await expect(main.getByText("No active deals.")).toBeVisible();
  await expect(main.getByText("No confirmed dates in the next 7 days.")).toBeVisible();
  await expect(main.getByText("No scheduled fees due in the next 7 days or overdue.")).toBeVisible();
  await main.getByRole("button", { name: "Copy for email" }).click();
  await expect(main.getByText("Copied", { exact: true })).toBeVisible();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    `Partner snapshot
Week of Dec 14

Upcoming critical dates

No confirmed dates in the next 7 days.

Fee milestones

No scheduled fees due in the next 7 days or overdue.

Active deals (0)

No active deals.`,
  );

  await summary.click();
  await summary.click();
  await expect(main.getByText("Partner snapshot isn’t available yet.")).toBeVisible();
  await expect(main.getByRole("button", { name: "Retry" })).toHaveCount(0);

  await open(`/deals?view=review&mode=live&week=2026-12-07`);
  await expect(main.getByRole("button", { name: "This week" })).toBeVisible();
  await expect(summary).toHaveCount(0);
});

test("Partner snapshot says so when the browser refuses the copy", { timeout: 120_000 }, async (t) => {
  const { page, open } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-14T16:00:00Z" });
  await page.addInitScript(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException("blocked", "NotAllowedError"));
  });
  await openMonday(page, engine(), hub());
  await page.route(/\/api\/engine\/weekly-calls\/partner-snapshot(?:\?|$)/, (route) =>
    route.fulfill({ json: partnerSnapshot }),
  );
  await open("/deals?view=review&mode=live");
  const main = page.locator("#mondayReview");
  await main.getByText("Partner snapshot", { exact: true }).click();
  await main.getByRole("button", { name: "Copy for email" }).click();
  await expect(main.getByText("Couldn’t copy. Select the text and copy it manually.")).toBeVisible();
});

test("Weekly call keeps parked and ended deals in Monday review and shows deal facts in call rows", {
  timeout: 120_000,
}, async (t) => {
  const { page, open } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-14T16:00:00Z" });
  const fake = engine(
    [
      {
        deal_id: parkedDeal,
        name: "Example Oakridge Dental",
        owner: "joe",
        phase: "negotiation",
        operating_state: "parked",
        next_step: "Check back in Q2",
        seen: 1,
        seen_change_id: 1,
        reviewed: null,
        since_review: { status: "changed", highlights: ["Deal parked"] },
        ball: "joe",
        blocker: { kind: "parked", reason: "client_paused" },
        next_decision: { kind: "workflow_step", ball: "joe" },
      },
      {
        deal_id: endedDeal,
        name: "Example Riverview Ortho",
        owner: "dell",
        phase: "closing",
        state: "closed",
        next_step: null,
        seen: 1,
        seen_change_id: 1,
        reviewed: null,
      },
    ],
    {
      next_date: "2026-12-18",
      ball: "dell",
      blocker: { kind: "held", until: "2026-12-22" },
      next_decision: { kind: "file_to_deal", ball: "dell" },
    },
  );
  await openMonday(page, fake, hub());
  await open("/deals?view=review&mode=live");

  const main = page.locator("#mondayReview");
  const reviewItems = main.locator("[data-review-items]");
  await expect(reviewItems.getByRole("link", { name: "Example Northside Clinic" })).toBeVisible();
  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toBeVisible();
  await expect(reviewItems.getByRole("link", { name: "Example Riverview Ortho" })).toBeVisible();
  await expect(reviewItems.getByRole("link", { name: "Example Bayside Pediatrics" })).toBeVisible();

  await main.getByRole("button", { name: "Start weekly call" }).click();

  const callRow = main.locator(`[data-call-deal="${deal}"]`);
  await expect(callRow).toBeVisible();
  await expect(main.locator(`#deal-${deal}`)).toHaveCount(1);
  await expect(reviewItems.getByRole("link", { name: "Example Northside Clinic" })).toHaveCount(0);
  await expect(callRow.getByText(/Confirm counter terms/)).toHaveCount(1);
  await expect(callRow.getByText("Changed: 1 offer changed", { exact: true })).toBeVisible();
  await expect(callRow.getByText("Waiting on Dell", { exact: true })).toBeVisible();
  await expect(callRow.getByText(/Blocker: Held until/)).toBeVisible();
  await expect(callRow.getByText("Dell's call: file an email", { exact: true })).toBeVisible();

  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toBeVisible();
  await expect(reviewItems.getByRole("link", { name: "Example Riverview Ortho" })).toBeVisible();
  await expect(reviewItems.getByRole("link", { name: "Example Bayside Pediatrics" })).toBeVisible();
  await expect(main.locator(`#deal-${parkedDeal}`)).toHaveCount(1);
  await expect(main.locator(`#deal-${endedDeal}`)).toHaveCount(1);
  await expect(main.locator(`[data-call-deal="${parkedDeal}"]`)).toHaveCount(0);
  await expect(main.locator(`[data-call-deal="${endedDeal}"]`)).toHaveCount(0);

  await main.getByRole("button", { name: "Parked", exact: true }).click();
  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toBeVisible();
  await expect(reviewItems.getByRole("link", { name: "Example Riverview Ortho" })).toHaveCount(0);
  await main.getByRole("button", { name: "All stages", exact: true }).click();
  await expect(reviewItems.getByRole("link", { name: "Example Riverview Ortho" })).toBeVisible();

  const parkedRow = reviewItems
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: "Example Oakridge Dental" }) });
  await expect(parkedRow.getByText("Waiting on Joe", { exact: true })).toBeVisible();
  await expect(parkedRow.getByText("Joe's call: playbook step", { exact: true })).toBeVisible();
  await parkedRow.getByRole("button", { name: "Reviewed" }).click();
  await expect(parkedRow.getByText(/Reviewed by Joe/)).toBeVisible();

  const endedRow = reviewItems
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: "Example Riverview Ortho" }) });
  await endedRow.getByRole("button", { name: "Reviewed" }).click();
  await expect(endedRow.getByText(/Reviewed by Joe/)).toBeVisible();
});

test("Weekly call returns a rostered deal parked mid-call to Monday review while keeping call history and active deduplication", {
  timeout: 120_000,
}, async (t) => {
  const { page, open } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-14T16:00:00Z" });
  const parkedReviewItem: Record<string, unknown> = {
    deal_id: parkedDeal,
    name: "Example Oakridge Dental",
    owner: "joe",
    phase: "negotiation",
    next_step: "Check back in Q2",
    seen: 1,
    seen_change_id: 1,
    reviewed: null,
  };
  const parkedRosterEntry: Record<string, unknown> = {
    id: parkedDeal,
    name: "Example Oakridge Dental",
    owner: "joe",
    phase: "negotiation",
    scope: "local",
    account_name: null,
    active: true,
    next_step: "Check back in Q2",
    due_on: "2026-12-18",
    notes: [
      {
        id: "66666666-6666-4666-8666-666666666601",
        by: "joe",
        at: "2026-12-14T16:02:00.000Z",
        text: "Client asked to pause until Q2.",
      },
    ],
    evidence_revision: 2,
  };
  const fake = engine([parkedReviewItem], {}, [parkedRosterEntry]);
  const live = hub();
  await openMonday(page, fake, live);
  await open("/deals?view=review&mode=live");

  const main = page.locator("#mondayReview");
  const reviewItems = main.locator("[data-review-items]");
  await main.getByRole("button", { name: "Start weekly call" }).click();

  await expect(main.locator(`[data-call-deal="${deal}"]`)).toBeVisible();
  await expect(main.locator(`[data-call-deal="${parkedDeal}"]`)).toBeVisible();
  await expect(reviewItems.getByRole("link", { name: "Example Northside Clinic" })).toHaveCount(0);
  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toHaveCount(0);

  parkedRosterEntry.active = false;
  parkedReviewItem.operating_state = "parked";
  parkedReviewItem.since_review = { status: "changed", highlights: ["Deal parked"] };
  parkedReviewItem.blocker = { kind: "parked", reason: "client_paused" };
  live.sockets[0]?.send(JSON.stringify({ type: "notice", topic: "deal", id: parkedDeal, version: 2, seq: 1 }));

  const historyRow = main.locator(`[data-call-deal="${parkedDeal}"]`);
  await expect(historyRow).toHaveAttribute("data-unavailable", "true");
  await expect(historyRow.locator(`[data-latest-note="${parkedDeal}"]`)).toContainText(
    "Client asked to pause until Q2.",
  );
  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toBeVisible();
  await expect(reviewItems.getByRole("link", { name: "Example Northside Clinic" })).toHaveCount(0);
  await expect(main.locator(`#deal-${deal}`)).toHaveCount(1);
  await main.getByRole("button", { name: "Parked", exact: true }).click();
  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toBeVisible();
  await expect(reviewItems.getByRole("link", { name: "Example Northside Clinic" })).toHaveCount(0);
  await main.getByRole("button", { name: "All stages", exact: true }).click();
  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toBeVisible();

  await open("/deals?view=review&mode=live");
  await expect(main.locator(`[data-call-deal="${parkedDeal}"]`)).toHaveAttribute("data-unavailable", "true");
  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toBeVisible();
  await main.getByRole("button", { name: "Parked", exact: true }).click();
  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toBeVisible();
  await expect(reviewItems.getByRole("link", { name: "Example Northside Clinic" })).toHaveCount(0);

  const parkedRow = reviewItems
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: "Example Oakridge Dental" }) });
  await parkedRow.getByRole("button", { name: "Reviewed" }).click();
  await expect(parkedRow.getByText(/Reviewed by Joe/)).toBeVisible();
});

test("Weekly call ignores a delayed pre-park Monday review poll after a live deal notice", {
  timeout: 120_000,
}, async (t) => {
  const { page, open } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-14T16:00:00Z" });
  const parkedReviewItem: Record<string, unknown> = {
    deal_id: parkedDeal,
    name: "Example Oakridge Dental",
    owner: "joe",
    phase: "negotiation",
    next_step: "Check back in Q2",
    seen: 1,
    seen_change_id: 1,
    reviewed: null,
  };
  const parkedRosterEntry: Record<string, unknown> = {
    id: parkedDeal,
    name: "Example Oakridge Dental",
    owner: "joe",
    phase: "negotiation",
    scope: "local",
    account_name: null,
    active: true,
    next_step: "Check back in Q2",
    due_on: "2026-12-18",
    notes: [],
    evidence_revision: 1,
  };
  const fake = engine([parkedReviewItem], {}, [parkedRosterEntry]);
  const live = hub();
  await openMonday(page, fake, live);
  await open("/deals?view=review&mode=live");

  const main = page.locator("#mondayReview");
  const reviewItems = main.locator("[data-review-items]");
  await main.getByRole("button", { name: "Start weekly call" }).click();
  await expect(main.locator(`[data-call-deal="${parkedDeal}"]`)).toBeVisible();
  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toHaveCount(0);

  const pollStarted = Promise.withResolvers<void>();
  const releasePoll = Promise.withResolvers<void>();
  t.after(() => releasePoll.resolve());
  await page.route(
    "**/api/engine/weekly-reviews**",
    async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const staleReview = structuredClone(fake.review());
      pollStarted.resolve();
      await releasePoll.promise;
      await route.fulfill({ json: staleReview, headers: { "x-doctorcre-deal-saves": "on" } });
    },
    { times: 1 },
  );

  await page.clock.fastForward(5_000);
  await pollStarted.promise;

  parkedRosterEntry.active = false;
  parkedReviewItem.operating_state = "parked";
  parkedReviewItem.since_review = { status: "changed", highlights: ["Deal parked"] };
  parkedReviewItem.blocker = { kind: "parked", reason: "client_paused" };
  live.sockets[0]?.send(JSON.stringify({ type: "notice", topic: "deal", id: parkedDeal, version: 2, seq: 1 }));

  await expect(main.locator(`[data-call-deal="${parkedDeal}"]`)).toHaveAttribute("data-unavailable", "true");
  await main.getByRole("button", { name: "Parked", exact: true }).click();
  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toBeVisible();

  const stalePoll = page.waitForResponse(
    (response) => response.url().includes("/api/engine/weekly-reviews") && response.request().method() === "GET",
  );
  releasePoll.resolve();
  await (await stalePoll).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(null);
      }),
  );
  await expect(reviewItems.getByRole("link", { name: "Example Oakridge Dental" })).toBeVisible();
});

test("Weekly call renders Exclude only for actor's unfinished inputs (hidden in read-only) and calls /exclude", {
  timeout: 120_000,
}, async (t) => {
  const joeFailedId = "55555555-5555-4555-8555-555555555511";
  const joeReadyId = "55555555-5555-4555-8555-555555555512";
  const dellFailedId = "55555555-5555-4555-8555-555555555513";

  for (const readOnly of [false, true]) {
    const { page, open } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-14T16:00:00Z" });
    let excluded = false;
    const excludePosts: Post[] = [];
    const html = (await readFile(join(outDir, "site", "monday-review.html"), "utf8")).replace(
      '<html lang="en" data-first-paint>',
      '<html lang="en" data-first-paint data-partner-sign-in="engine">',
    );
    await page.route(/\/deals\?view=review&mode=live(?:&|$)/, (route) =>
      route.fulfill({ body: html, contentType: "text/html", headers: { "x-doctorcre-partner-sign-in": "engine" } }),
    );
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic", read_only: readOnly } }),
    );
    await page.route("**/api/engine/weekly-reviews**", (route) =>
      route.fulfill({ json: { items: [] }, headers: { "x-doctorcre-deal-saves": "on" } }),
    );
    await page.route("**/api/engine/weekly-calls**", async (route) => {
      const req = route.request();
      const { pathname } = new URL(req.url());
      if (req.method() === "GET") {
        return route.fulfill({
          json: {
            viewer: "joe",
            call: {
              id: callId,
              week_of: week,
              opened_by: "joe",
              started_at: "2026-12-14T16:00:00.000Z",
              ended_at: "2026-12-14T17:00:00.000Z",
              window_start: "2026-12-07T17:00:00.000Z",
              revision: 2,
              prepared_revision: null,
            },
            roster: [],
            inputs: [
              {
                id: joeFailedId,
                source_kind: "recording",
                status: excluded ? "excluded" : "incomplete",
                progress: excluded ? "excluded" : "incomplete",
                consented_by: "joe",
                expires_at: "2026-12-21T16:00:00.000Z",
                failure: "Upload interrupted",
              },
              {
                id: joeReadyId,
                source_kind: "text",
                status: "sealed",
                progress: "ready",
                consented_by: "joe",
                expires_at: "2026-12-21T16:00:00.000Z",
                failure: null,
              },
              {
                id: dellFailedId,
                source_kind: "recording",
                status: "incomplete",
                progress: "incomplete",
                consented_by: "dell",
                expires_at: "2026-12-21T16:00:00.000Z",
                failure: "Upload interrupted",
              },
            ],
            excerpts: [],
            coverage: [],
          },
        });
      }
      if (req.method() === "POST" && pathname === `/api/engine/weekly-calls/${callId}/inputs/${joeFailedId}/exclude`) {
        excludePosts.push({
          path: pathname,
          body: req.postDataJSON(),
          csrf: req.headers()["x-carr-csrf"] ?? null,
        });
        excluded = true;
        return route.fulfill({ status: 200, json: { ok: true, input_id: joeFailedId, status: "excluded" } });
      }
      return route.fulfill({ status: 404, json: { error: "not_found" } });
    });
    await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, hub().handle);

    await open("/deals?view=review&mode=live");
    const main = page.locator("#mondayReview");
    await expect(main.locator(`[data-input-id="${joeFailedId}"]`)).toBeVisible();
    await expect(main.locator(`[data-input-id="${joeReadyId}"]`)).toBeVisible();
    await expect(main.locator(`[data-input-id="${dellFailedId}"]`)).toBeVisible();

    if (readOnly) {
      await expect(main.locator("[data-exclude-input]")).toHaveCount(0);
    } else {
      await expect(main.locator(`[data-exclude-input="${joeFailedId}"]`)).toBeVisible();
      await expect(main.locator(`[data-exclude-input="${joeReadyId}"]`)).toHaveCount(0);
      await expect(main.locator(`[data-exclude-input="${dellFailedId}"]`)).toHaveCount(0);
      await main.locator(`[data-exclude-input="${joeFailedId}"]`).click();
      await expect(main.locator(`[data-exclude-input="${joeFailedId}"]`)).toHaveCount(0);
      await expect(main.locator(`[data-input-id="${joeFailedId}"]`)).toHaveAttribute("data-input-status", "excluded");
      assert.equal(excludePosts.length, 1);
      assert.equal(excludePosts[0]?.csrf, "synthetic");
    }
  }
});

test("Monday review supports ?week=YYYY-MM-DD and Previous week / This week navigation", {
  timeout: 120_000,
}, async (t) => {
  const { page, open } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-21T08:00:00Z" });
  const requestedCallWeeks: string[] = [];
  const requestedReviewWeeks: string[] = [];
  const html = (await readFile(join(outDir, "site", "monday-review.html"), "utf8")).replace(
    '<html lang="en" data-first-paint>',
    '<html lang="en" data-first-paint data-partner-sign-in="engine">',
  );
  await page.route(/\/deals\?view=review&mode=live(?:&|$)/, (route) =>
    route.fulfill({ body: html, contentType: "text/html", headers: { "x-doctorcre-partner-sign-in": "engine" } }),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/engine/weekly-reviews**", (route) => {
    const weekOf = new URL(route.request().url()).searchParams.get("week_of");
    if (weekOf) requestedReviewWeeks.push(weekOf);
    return route.fulfill({ json: { items: [] }, headers: { "x-doctorcre-deal-saves": "on" } });
  });
  await page.route("**/api/engine/weekly-calls**", (route) => {
    const weekOf = new URL(route.request().url()).searchParams.get("week_of") ?? "";
    requestedCallWeeks.push(weekOf);
    if (weekOf === "2026-12-14") {
      return route.fulfill({
        json: {
          viewer: "joe",
          call: {
            id: callId,
            week_of: "2026-12-14",
            opened_by: "joe",
            started_at: "2026-12-14T16:00:00.000Z",
            ended_at: "2026-12-14T17:00:00.000Z",
            window_start: "2026-12-07T17:00:00.000Z",
            revision: 2,
            prepared_revision: null,
          },
          roster: [],
          inputs: [],
          excerpts: [],
          coverage: [],
        },
      });
    }
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  });
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, hub().handle);

  // On Monday 2026-12-21, default loads current week (2026-12-21) and shows Previous week button.
  await open("/deals?view=review&mode=live");
  const main = page.locator("#mondayReview");
  await expect(main.getByText("Week of Dec 21, 2026")).toBeVisible();
  await expect(main.getByRole("button", { name: "Previous week" })).toBeVisible();
  await expect(main.getByRole("button", { name: "This week" })).toHaveCount(0);

  // Clicking Previous week opens last week's call (2026-12-14) and shows This week button.
  await main.getByRole("button", { name: "Previous week" }).click();
  await expect(main.getByText("Week of Dec 14, 2026")).toBeVisible();
  await expect(main.getByText("Reviewing call")).toBeVisible();
  await expect(main.getByRole("button", { name: "This week" })).toBeVisible();
  assert.ok(requestedCallWeeks.includes("2026-12-14"));
  assert.ok(requestedReviewWeeks.includes("2026-12-14"));

  // Clicking This week returns to 2026-12-21.
  await main.getByRole("button", { name: "This week" }).click();
  await expect(main.getByText("Week of Dec 21, 2026")).toBeVisible();
  await expect(main.getByRole("button", { name: "This week" })).toHaveCount(0);

  // Invalid ?week (Tuesday) falls back cleanly to current Monday (2026-12-21).
  await open("/deals?view=review&mode=live&week=2026-12-15");
  await expect(main.getByText("Week of Dec 21, 2026")).toBeVisible();
});

test("Previous week and This week buttons are disabled during active live capture and re-enable once recording stops", {
  timeout: 120_000,
}, async (t) => {
  const { page, open } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-21T08:00:00Z" });
  const html = (await readFile(join(outDir, "site", "monday-review.html"), "utf8")).replace(
    '<html lang="en" data-first-paint>',
    '<html lang="en" data-first-paint data-partner-sign-in="engine">',
  );
  await page.route(/\/deals\?view=review&mode=live(?:&|$)/, (route) =>
    route.fulfill({ body: html, contentType: "text/html", headers: { "x-doctorcre-partner-sign-in": "engine" } }),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/engine/weekly-reviews**", (route) =>
    route.fulfill({ json: { items: [] }, headers: { "x-doctorcre-deal-saves": "on" } }),
  );
  await page.route("**/api/engine/weekly-calls**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "GET") {
      const weekOf = url.searchParams.get("week_of");
      if (weekOf === "2026-12-14") {
        return route.fulfill({
          json: {
            viewer: "joe",
            call: {
              id: callId,
              week_of: "2026-12-14",
              opened_by: "joe",
              started_at: "2026-12-14T16:00:00.000Z",
              ended_at: null,
              window_start: null,
              revision: 1,
              prepared_revision: null,
            },
            roster: [],
            inputs: [],
            excerpts: [],
            coverage: [],
          },
        });
      }
      return route.fulfill({ status: 404, json: { error: "not_found" } });
    }
    if (req.method() === "POST" && /\/inputs$/.test(url.pathname)) {
      return route.fulfill({
        status: 201,
        json: {
          input_id: inputId,
          status: "open",
          expires_at: "2026-12-28T00:00:00.000Z",
          recorder_until: "2026-12-28T00:00:00.000Z",
        },
      });
    }
    if (req.method() === "POST" && /\/recording$/.test(url.pathname)) {
      return route.fulfill({
        status: 200,
        json: {
          input_id: inputId,
          status: "open",
          recorder_until: "2026-12-28T00:00:00.000Z",
          stop_requested: false,
        },
      });
    }
    if (req.method() === "POST" && /\/parts\/\d+$/.test(url.pathname)) {
      return route.fulfill({ status: 201, json: { input_id: inputId, number: 1, etag: '"etag-1"' } });
    }
    if (req.method() === "POST" && /\/complete$/.test(url.pathname)) {
      return route.fulfill({
        status: 200,
        json: { input_id: inputId, status: "sealed", extraction_work_id: null },
      });
    }
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  });
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, hub().handle);

  // Open previous week (2026-12-14) with a live call so both Previous week and This week buttons render.
  await open("/deals?view=review&mode=live&week=2026-12-14");
  const main = page.locator("#mondayReview");
  const previousBtn = main.getByRole("button", { name: "Previous week" });
  const thisWeekBtn = main.getByRole("button", { name: "This week" });
  await expect(previousBtn).toBeEnabled();
  await expect(thisWeekBtn).toBeEnabled();

  // Provide synthetic screen + audio tracks and keep a handle on the display video track.
  await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx2d = canvas.getContext("2d");
    let frame = 0;
    const drawFrame = () => {
      if (ctx2d) {
        ctx2d.fillStyle = frame % 2 === 0 ? "#224466" : "#446688";
        ctx2d.fillRect(0, 0, 64, 64);
        ctx2d.fillStyle = "#ffffff";
        ctx2d.fillRect((frame * 6) % 48, 16, 12, 24);
      }
      frame += 1;
    };
    drawFrame();
    Reflect.set(window, "__drawFrame", drawFrame);
    const audioCtx = new AudioContext();
    const makeTone = (freq: number) => {
      const osc = audioCtx.createOscillator();
      osc.frequency.value = freq;
      const gain = audioCtx.createGain();
      gain.gain.value = 0.25;
      const dest = audioCtx.createMediaStreamDestination();
      osc.connect(gain);
      gain.connect(dest);
      osc.start();
      return dest.stream;
    };
    const displayTrack = canvas.captureStream(15).getVideoTracks()[0];
    const remoteTrack = makeTone(880).getAudioTracks()[0];
    const micTrack = makeTone(440).getAudioTracks()[0];
    if (!displayTrack || !remoteTrack || !micTrack) throw new Error("Missing synthetic tracks");
    Reflect.set(window, "__displayTrack", displayTrack);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getDisplayMedia: async () => new MediaStream([displayTrack, remoteTrack]),
        getUserMedia: async () => new MediaStream([micTrack]),
      },
    });
  });

  await main.getByLabel("Everyone on this call agreed to record or import it").check();
  await main.getByTestId("reserve-recorder-btn").click();
  await main.getByTestId("record-screen-audio-btn").waitFor({ state: "visible" });
  await main.getByTestId("record-screen-audio-btn").click();
  await page.waitForFunction(
    () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "recording",
  );

  // Produce a few canvas frames so MediaRecorder emits non-empty chunks before stop.
  await page.evaluate(async () => {
    const draw: unknown = Reflect.get(window, "__drawFrame");
    for (let i = 0; i < 6; i += 1) {
      if (typeof draw === "function") draw();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });

  // While live capture is active, both week-switching buttons are disabled with an accessible hint.
  await expect(previousBtn).toBeDisabled();
  await expect(thisWeekBtn).toBeDisabled();
  await expect(previousBtn).toHaveAttribute("title", "Stop recording before switching weeks");
  await expect(thisWeekBtn).toHaveAttribute("title", "Stop recording before switching weeks");

  // Clicking Previous week while disabled must not navigate or stop the live display track.
  await previousBtn.click({ force: true });
  assert.equal(new URL(page.url()).searchParams.get("week"), "2026-12-14");
  assert.equal(
    await page.evaluate(() => {
      const track: unknown = Reflect.get(window, "__displayTrack");
      return track instanceof MediaStreamTrack ? track.readyState : null;
    }),
    "live",
  );

  // Stopping recording finishes upload and re-enables both week-switching buttons.
  await main.getByTestId("stop-recording-btn").click();
  await expect(main.locator("[data-capture-status]")).toHaveAttribute("data-capture-status", "sealed");
  await expect(previousBtn).toBeEnabled();
  await expect(thisWeekBtn).toBeEnabled();

  await thisWeekBtn.click();
  await expect(main.getByText("Week of Dec 21, 2026")).toBeVisible();
});

test("Importing pasted text during active live capture keeps week switching disabled and live display track active", {
  timeout: 120_000,
}, async (t) => {
  const textInputId = "55555555-5555-4555-8555-555555555502";
  const inputs: Record<string, unknown>[] = [];
  const { page, open } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-21T08:00:00Z" });
  const html = (await readFile(join(outDir, "site", "monday-review.html"), "utf8")).replace(
    '<html lang="en" data-first-paint>',
    '<html lang="en" data-first-paint data-partner-sign-in="engine">',
  );
  await page.route(/\/deals\?view=review&mode=live(?:&|$)/, (route) =>
    route.fulfill({ body: html, contentType: "text/html", headers: { "x-doctorcre-partner-sign-in": "engine" } }),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/engine/weekly-reviews**", (route) =>
    route.fulfill({ json: { items: [] }, headers: { "x-doctorcre-deal-saves": "on" } }),
  );
  await page.route("**/api/engine/weekly-calls**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "GET") {
      if (url.searchParams.get("week_of") === "2026-12-14") {
        return route.fulfill({
          json: {
            viewer: "joe",
            call: {
              id: callId,
              week_of: "2026-12-14",
              opened_by: "joe",
              started_at: "2026-12-14T16:00:00.000Z",
              ended_at: null,
              window_start: null,
              revision: 1,
              prepared_revision: null,
            },
            roster: [],
            inputs,
            excerpts: [],
            coverage: [],
          },
        });
      }
      return route.fulfill({ status: 404, json: { error: "not_found" } });
    }
    if (req.method() === "POST" && /\/inputs$/.test(url.pathname)) {
      const body: unknown = req.postDataJSON();
      if (typeof body === "object" && body !== null && Reflect.get(body, "source_kind") === "text") {
        inputs.push({
          id: textInputId,
          source_kind: "text",
          status: "sealed",
          progress: "waiting_for_mac",
          consented_by: "joe",
          expires_at: "2026-12-28T00:00:00.000Z",
          failure: null,
        });
        return route.fulfill({
          status: 201,
          json: { input_id: textInputId, status: "sealed", extraction_work_id: null },
        });
      }
      return route.fulfill({
        status: 201,
        json: {
          input_id: inputId,
          status: "open",
          expires_at: "2026-12-28T00:00:00.000Z",
          recorder_until: "2026-12-28T00:00:00.000Z",
        },
      });
    }
    if (req.method() === "POST" && /\/recording$/.test(url.pathname)) {
      return route.fulfill({
        status: 200,
        json: {
          input_id: inputId,
          status: "open",
          recorder_until: "2026-12-28T00:00:00.000Z",
          stop_requested: false,
        },
      });
    }
    if (req.method() === "POST" && /\/parts\/\d+$/.test(url.pathname)) {
      return route.fulfill({ status: 201, json: { input_id: inputId, number: 1, etag: '"etag-1"' } });
    }
    if (req.method() === "POST" && /\/complete$/.test(url.pathname)) {
      return route.fulfill({
        status: 200,
        json: { input_id: inputId, status: "sealed", extraction_work_id: null },
      });
    }
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  });
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, hub().handle);

  await open("/deals?view=review&mode=live&week=2026-12-14");
  const main = page.locator("#mondayReview");
  const previousBtn = main.getByRole("button", { name: "Previous week" });
  const thisWeekBtn = main.getByRole("button", { name: "This week" });
  await expect(previousBtn).toBeEnabled();
  await expect(thisWeekBtn).toBeEnabled();

  await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx2d = canvas.getContext("2d");
    let frame = 0;
    const drawFrame = () => {
      if (ctx2d) {
        ctx2d.fillStyle = frame % 2 === 0 ? "#224466" : "#446688";
        ctx2d.fillRect(0, 0, 64, 64);
        ctx2d.fillStyle = "#ffffff";
        ctx2d.fillRect((frame * 6) % 48, 16, 12, 24);
      }
      frame += 1;
    };
    drawFrame();
    Reflect.set(window, "__drawFrame", drawFrame);
    const audioCtx = new AudioContext();
    const makeTone = (freq: number) => {
      const osc = audioCtx.createOscillator();
      osc.frequency.value = freq;
      const gain = audioCtx.createGain();
      gain.gain.value = 0.25;
      const dest = audioCtx.createMediaStreamDestination();
      osc.connect(gain);
      gain.connect(dest);
      osc.start();
      return dest.stream;
    };
    const displayTrack = canvas.captureStream(15).getVideoTracks()[0];
    const remoteTrack = makeTone(880).getAudioTracks()[0];
    const micTrack = makeTone(440).getAudioTracks()[0];
    if (!displayTrack || !remoteTrack || !micTrack) throw new Error("Missing synthetic tracks");
    Reflect.set(window, "__displayTrack", displayTrack);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getDisplayMedia: async () => new MediaStream([displayTrack, remoteTrack]),
        getUserMedia: async () => new MediaStream([micTrack]),
      },
    });
  });

  await main.getByLabel("Everyone on this call agreed to record or import it").check();
  await main.getByTestId("reserve-recorder-btn").click();
  await main.getByTestId("record-screen-audio-btn").waitFor({ state: "visible" });
  await main.getByTestId("record-screen-audio-btn").click();
  await page.waitForFunction(
    () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "recording",
  );
  await page.evaluate(async () => {
    const draw: unknown = Reflect.get(window, "__drawFrame");
    for (let i = 0; i < 6; i += 1) {
      if (typeof draw === "function") draw();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });

  await expect(previousBtn).toBeDisabled();
  await expect(thisWeekBtn).toBeDisabled();

  // Watch both week-switch buttons so even a transient unlock before the next 150ms meter tick fails the test.
  await page.evaluate(() => {
    const unlocked: string[] = [];
    const observer = new MutationObserver(() => {
      for (const label of ["Previous week", "This week"]) {
        const btn = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === label);
        if (btn && !btn.disabled) unlocked.push(label);
      }
    });
    const header = document.querySelector("#mondayReview header");
    if (!header) throw new Error("Missing Monday review header");
    observer.observe(header, { attributes: true, subtree: true, attributeFilter: ["disabled"] });
    Reflect.set(window, "__weekUnlockObserver", observer);
    Reflect.set(window, "__weekUnlocks", unlocked);
  });

  // Importing pasted text until it seals must NOT unlock week switching or drop the live recording.
  await main.getByTestId("paste-transcript-input").fill("Joe: Confirm Northside counter terms by Friday.");
  await main.getByTestId("submit-paste-btn").click();
  await expect(main.getByText("Transcript uploaded for excerpt review.")).toBeVisible();
  await expect(main.locator(`[data-input-id="${textInputId}"]`)).toHaveAttribute("data-input-status", "sealed");

  const unlockedDuringImport = await page.evaluate(() => {
    const observer: unknown = Reflect.get(window, "__weekUnlockObserver");
    if (observer instanceof MutationObserver) observer.disconnect();
    const list: unknown = Reflect.get(window, "__weekUnlocks");
    return Array.isArray(list) ? list : [];
  });
  assert.deepEqual(
    unlockedDuringImport,
    [],
    `week switching must stay locked during pasted text import, saw unlocks: ${JSON.stringify(unlockedDuringImport)}`,
  );

  await expect(previousBtn).toBeDisabled();
  await expect(thisWeekBtn).toBeDisabled();
  await previousBtn.click({ force: true });
  assert.equal(new URL(page.url()).searchParams.get("week"), "2026-12-14");
  assert.equal(
    await page.evaluate(() => {
      const track: unknown = Reflect.get(window, "__displayTrack");
      return track instanceof MediaStreamTrack ? track.readyState : null;
    }),
    "live",
  );

  // Live capture remains controllable and unlocks week switching only once recording stops.
  await main.getByTestId("stop-recording-btn").click();
  await expect(main.locator("[data-capture-status]")).toHaveAttribute("data-capture-status", "sealed");
  await expect(previousBtn).toBeEnabled();
  await expect(thisWeekBtn).toBeEnabled();
});

test("Media file import is blocked during active live capture so Stop recording seals and unlocks week switching", {
  timeout: 120_000,
}, async (t) => {
  const mediaInputId = "55555555-5555-4555-8555-555555555503";
  let mediaInputPosts = 0;
  const recordingCommands: { inputId: string; action: string }[] = [];
  const completedInputIds: string[] = [];

  const { page, open } = await scenario(t, { root: join(outDir, "site"), now: "2026-12-21T08:00:00Z" });
  const html = (await readFile(join(outDir, "site", "monday-review.html"), "utf8")).replace(
    '<html lang="en" data-first-paint>',
    '<html lang="en" data-first-paint data-partner-sign-in="engine">',
  );
  await page.route(/\/deals\?view=review&mode=live(?:&|$)/, (route) =>
    route.fulfill({ body: html, contentType: "text/html", headers: { "x-doctorcre-partner-sign-in": "engine" } }),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route("**/api/engine/weekly-reviews**", (route) =>
    route.fulfill({ json: { items: [] }, headers: { "x-doctorcre-deal-saves": "on" } }),
  );
  await page.route("**/api/engine/weekly-calls**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "GET" && /\/parts$/.test(url.pathname)) {
      const matchedId = url.pathname.includes(mediaInputId) ? mediaInputId : inputId;
      return route.fulfill({ status: 200, json: { input_id: matchedId, status: "open", parts: [] } });
    }
    if (req.method() === "GET") {
      if (url.searchParams.get("week_of") === "2026-12-14") {
        return route.fulfill({
          json: {
            viewer: "joe",
            call: {
              id: callId,
              week_of: "2026-12-14",
              opened_by: "joe",
              started_at: "2026-12-14T16:00:00.000Z",
              ended_at: null,
              window_start: null,
              revision: 1,
              prepared_revision: null,
            },
            roster: [],
            inputs: [],
            excerpts: [],
            coverage: [],
          },
        });
      }
      return route.fulfill({ status: 404, json: { error: "not_found" } });
    }
    if (req.method() === "POST" && /\/inputs$/.test(url.pathname)) {
      const body: unknown = req.postDataJSON();
      if (typeof body === "object" && body !== null && Reflect.get(body, "source_kind") === "media") {
        mediaInputPosts += 1;
        return route.fulfill({
          status: 201,
          json: {
            input_id: mediaInputId,
            status: "open",
            expires_at: "2026-12-28T00:00:00.000Z",
          },
        });
      }
      return route.fulfill({
        status: 201,
        json: {
          input_id: inputId,
          status: "open",
          expires_at: "2026-12-28T00:00:00.000Z",
          recorder_until: "2026-12-28T00:00:00.000Z",
        },
      });
    }
    if (req.method() === "POST" && /\/recording$/.test(url.pathname)) {
      const body: unknown = req.postDataJSON();
      const action =
        typeof body === "object" && body !== null && typeof Reflect.get(body, "action") === "string"
          ? String(Reflect.get(body, "action"))
          : "";
      const matchedId = url.pathname.includes(mediaInputId) ? mediaInputId : inputId;
      recordingCommands.push({ inputId: matchedId, action });
      return route.fulfill({
        status: 200,
        json: {
          input_id: matchedId,
          status: "open",
          recorder_until: "2026-12-28T00:00:00.000Z",
          stop_requested: false,
        },
      });
    }
    if (req.method() === "POST" && /\/parts\/\d+$/.test(url.pathname)) {
      const matchedId = url.pathname.includes(mediaInputId) ? mediaInputId : inputId;
      return route.fulfill({ status: 201, json: { input_id: matchedId, number: 1, etag: '"etag-1"' } });
    }
    if (req.method() === "POST" && /\/complete$/.test(url.pathname)) {
      const matchedId = url.pathname.includes(mediaInputId) ? mediaInputId : inputId;
      completedInputIds.push(matchedId);
      return route.fulfill({
        status: 200,
        json: { input_id: matchedId, status: "sealed", extraction_work_id: null },
      });
    }
    return route.fulfill({ status: 404, json: { error: "not_found" } });
  });
  await page.routeWebSocket(/\/api\/engine\/live(?:\?|$)/, hub().handle);

  await open("/deals?view=review&mode=live&week=2026-12-14");
  const main = page.locator("#mondayReview");
  const previousBtn = main.getByRole("button", { name: "Previous week" });
  const thisWeekBtn = main.getByRole("button", { name: "This week" });
  const pickFileBtn = main.getByTestId("pick-file-btn");
  const fileInput = main.locator('[data-testid="import-dropzone"] input[type="file"]');

  await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx2d = canvas.getContext("2d");
    let frame = 0;
    const drawFrame = () => {
      if (ctx2d) {
        ctx2d.fillStyle = frame % 2 === 0 ? "#224466" : "#446688";
        ctx2d.fillRect(0, 0, 64, 64);
        ctx2d.fillStyle = "#ffffff";
        ctx2d.fillRect((frame * 6) % 48, 16, 12, 24);
      }
      frame += 1;
    };
    drawFrame();
    Reflect.set(window, "__drawFrame", drawFrame);
    const audioCtx = new AudioContext();
    const makeTone = (freq: number) => {
      const osc = audioCtx.createOscillator();
      osc.frequency.value = freq;
      const gain = audioCtx.createGain();
      gain.gain.value = 0.25;
      const dest = audioCtx.createMediaStreamDestination();
      osc.connect(gain);
      gain.connect(dest);
      osc.start();
      return dest.stream;
    };
    const displayTrack = canvas.captureStream(15).getVideoTracks()[0];
    const remoteTrack = makeTone(880).getAudioTracks()[0];
    const micTrack = makeTone(440).getAudioTracks()[0];
    if (!displayTrack || !remoteTrack || !micTrack) throw new Error("Missing synthetic tracks");
    Reflect.set(window, "__displayTrack", displayTrack);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getDisplayMedia: async () => new MediaStream([displayTrack, remoteTrack]),
        getUserMedia: async () => new MediaStream([micTrack]),
      },
    });
  });

  await main.getByLabel("Everyone on this call agreed to record or import it").check();
  await main.getByTestId("reserve-recorder-btn").click();
  await main.getByTestId("record-screen-audio-btn").waitFor({ state: "visible" });
  await main.getByTestId("record-screen-audio-btn").click();
  await page.waitForFunction(
    () => document.querySelector("[data-capture-status]")?.getAttribute("data-capture-status") === "recording",
  );
  await page.evaluate(async () => {
    const draw: unknown = Reflect.get(window, "__drawFrame");
    for (let i = 0; i < 6; i += 1) {
      if (typeof draw === "function") draw();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });

  await expect(previousBtn).toBeDisabled();
  await expect(thisWeekBtn).toBeDisabled();
  await expect(pickFileBtn).toBeDisabled();
  await expect(fileInput).toBeDisabled();

  // Dropping a valid WAV during live capture must be refused without hijacking the uploader or activeInputId.
  await page.evaluate(() => {
    const dropzone = document.querySelector('[data-testid="import-dropzone"]');
    if (!dropzone) throw new Error("Missing import dropzone");
    const dataLen = 32;
    const buf = new ArrayBuffer(44 + dataLen);
    const bytes = new Uint8Array(buf);
    const view = new DataView(buf);
    const encoder = new TextEncoder();
    bytes.set(encoder.encode("RIFF"), 0);
    view.setUint32(4, 36 + dataLen, true);
    bytes.set(encoder.encode("WAVE"), 8);
    bytes.set(encoder.encode("fmt "), 12);
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 8_000, true);
    view.setUint32(28, 16_000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    bytes.set(encoder.encode("data"), 36);
    view.setUint32(40, dataLen, true);
    const dt = new DataTransfer();
    dt.items.add(new File([buf], "concurrent-call.wav", { type: "audio/wav" }));
    dropzone.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  });

  await expect(main.getByTestId("capture-message")).toHaveText("Stop recording before importing a file.");
  assert.equal(mediaInputPosts, 0, "dropping a WAV during live capture must not start a media upload");
  await expect(main.locator("[data-capture-status]")).toHaveAttribute("data-capture-status", "recording");
  await expect(previousBtn).toBeDisabled();
  await expect(thisWeekBtn).toBeDisabled();
  assert.equal(
    await page.evaluate(() => {
      const track: unknown = Reflect.get(window, "__displayTrack");
      return track instanceof MediaStreamTrack ? track.readyState : null;
    }),
    "live",
  );

  // Stop recording still stops and seals the original recording input, ends the display track, and unlocks week buttons.
  await main.getByTestId("stop-recording-btn").click();
  await expect(main.locator("[data-capture-status]")).toHaveAttribute("data-capture-status", "sealed");
  assert.ok(
    recordingCommands.some((entry) => entry.inputId === inputId && entry.action === "stop"),
    `expected stop command for ${inputId}, got ${JSON.stringify(recordingCommands)}`,
  );
  assert.deepEqual(completedInputIds, [inputId]);
  assert.equal(
    await page.evaluate(() => {
      const track: unknown = Reflect.get(window, "__displayTrack");
      return track instanceof MediaStreamTrack ? track.readyState : null;
    }),
    "ended",
  );
  await expect(previousBtn).toBeEnabled();
  await expect(thisWeekBtn).toBeEnabled();
  await expect(pickFileBtn).toBeEnabled();
  await expect(fileInput).toBeEnabled();
});
