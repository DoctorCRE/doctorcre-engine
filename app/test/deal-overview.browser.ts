import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { startWorkerFixture } from "../scripts/fixture-http.ts";
import { invoiceTrackerFixture } from "../src/ui/js/invoice-tracker-fixture.ts";
import worker from "../src/worker.ts";
import { chromium } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";

const shots = "out/test-artifacts/deal-overview";
await mkdir(shots, { recursive: true });
const laptops = [
  [1280, 720],
  [1440, 779],
] as const;
const dealId = "00000000-0000-4000-8000-00000000d150";
const otherDealId = "00000000-0000-4000-8000-00000000d151";
const proposedId = "00000000-0000-4000-8000-00000000da01";
const confirmedId = "00000000-0000-4000-8000-00000000da02";
const lateId = "00000000-0000-4000-8000-00000000da03";
const soonId = "00000000-0000-4000-8000-00000000da04";
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
const instruction =
  "Ask the listing agent for the revised floor plan, the parking count and the signage rules. ".repeat(3);

const step = (n: number, owner: string, description: string, due_on: string, extra = {}) => ({
  id: `00000000-0000-4000-8000-00000000a00${n}`,
  owner,
  description,
  due_on,
  status: "open",
  change_id: 3,
  set_by: owner === "joe" ? "Joe" : "Dell",
  set_at: "2026-11-20T15:00:00Z",
  ...extra,
});

const pastTour = {
  id: "00000000-0000-4000-8000-00000000c001",
  activity_id: "00000000-0000-4000-8000-00000000c002",
  happened_at: "2026-11-21T02:30:00Z",
  properties: [
    { property_id: "00000000-0000-4000-8000-00000000c003", address: "100 Example Way", name: "Example Plaza" },
    { property_id: "00000000-0000-4000-8000-00000000c004", address: "200 Sample Road", name: null },
  ],
};

type CriticalDate = { id: string; kind: string; due_on: string; status: string; note?: string; source?: string };
const fourDates = (): CriticalDate[] => [
  { id: proposedId, kind: "other", due_on: "2029-03-31", status: "proposed", note: "Read from the example lease" },
  { id: confirmedId, kind: "lease_end", due_on: "2030-06-30", status: "open", source: "Example lease, page 2" },
  { id: soonId, kind: "due_diligence", due_on: "2026-11-30", status: "open" },
  { id: lateId, kind: "loi_expiry", due_on: "2026-11-23", status: "open" },
];
const kinds = [
  "loi_expiry",
  "due_diligence",
  "lease_end",
  "rent_start",
  "option_notice",
  "phase_effective_date",
  "other",
];
const days = ["2026-11-23", "2026-11-25", "2026-11-28", "2026-12-04", "2027-01-15", "2027-06-30", "2028-02-29"];
const twelveDates = (): CriticalDate[] =>
  kinds
    .flatMap((kind, n) => days.slice(n, n + 2).map((due_on) => ({ kind, due_on })))
    .slice(0, 12)
    .map((date, n) => ({
      ...date,
      id: `00000000-0000-4000-8000-00000000db${String(n).padStart(2, "0")}`,
      status: n % 3 ? "open" : "proposed",
    }));

async function openDeal(
  t: TestContext,
  width: number,
  height: number,
  planned: { id: string; planned_on: string }[] = [],
  dates = fourDates(),
  extra: {
    thread?: Record<string, unknown>[];
    rejectNote?: () => Promise<Response | undefined>;
    [fact: string]: unknown;
  } = {},
  { theme, touch = false }: { theme?: "light" | "dark"; touch?: boolean } = {},
  tourFixture?: { actor(): string; respond(request: Request): Promise<Response | undefined> },
) {
  const server = await startWorkerFixture({
    assets: await appAssetSnapshot(),
    env: {
      PARTNER_APP: { fetch: partnerFetch },
      ENGINE_ROUTING: { get: async () => "on" },
    },
  });
  t.after(() => server.close());
  const browser = await chromium.launch();
  // A touch phone reports no hover and a coarse pointer, which the shell's phone layout keys on.
  const page = await browser.newPage({ viewport: { width, height }, ...(touch && { isMobile: true, hasTouch: true }) });
  t.after(async () => {
    try {
      await page.unrouteAll({ behavior: "ignoreErrors" });
    } finally {
      await browser.close();
    }
  });
  if (theme) {
    await page.addInitScript((theme) => {
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
    }, theme);
  }
  await page.clock.setFixedTime(new Date("2026-11-25T17:00:00Z"));
  const writes: [string, unknown][] = [];
  const noteTargets: unknown[] = [];
  const { thread = [], rejectNote, ...facts } = extra;
  const notes = [...thread];
  let ownStep = {
    ...step(1, "joe", "Tour the three shortlisted suites", "2026-11-27"),
    display_title: "Tour the shortlisted suites",
    display_instruction: instruction,
    repeat_cadence: null,
  };
  const deal = () => ({
    id: dealId,
    deal_id: dealId,
    name: "Example Cedar Dental Relocation",
    client_name: "Example Cedar Dental",
    client_id: "00000000-0000-4000-8000-00000000c150",
    phase: "site_selection",
    owner: "joe",
    seen: 4 + writes.length,
    kind: "lease",
    reason: "relocation",
    market: "Example City",
    client_portal_url: "https://example.com/portal/cedar",
    next_deal_saves: true,
    next_actions: [
      ownStep,
      step(2, "dell", "Send the client the market survey", "2026-11-30", { display_instruction: instruction }),
      step(3, "dell", "Call the landlord about the second floor", "2026-12-02"),
    ],
    critical_dates: dates,
    vendors: [],
    email_follow_ups: [],
    correspondence: [
      {
        kind: "email",
        activity_id: "00000000-0000-4000-8000-00000000e001",
        subject: "Example suite floor plan",
        sender_name: "Example Broker",
        happened_at: "2026-11-24T15:00:00Z",
      },
    ],
    documents: [{ id: "00000000-0000-4000-8000-00000000f001", name: "Example lease.pdf", version: 1 }],
    thread: notes,
    ...facts,
  });
  const otherDeal = () => ({
    ...deal(),
    id: otherDealId,
    deal_id: otherDealId,
    name: "Example Maple Practice",
    thread: [],
    correspondence: [],
  });
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        if (path === "/auth/session") return Response.json(session);
        const decided = /^\/api\/engine\/critical-dates\/([^/]+)\/(confirm|resolve)$/.exec(path);
        if (request.method === "POST" && decided) {
          const { idempotency_key: _key, ...body } = await request.json();
          writes.push([path, body]);
          const date = dates.find(({ id }) => id === decided[1]);
          assert.ok(date);
          date.status = body.resolution ?? "open";
          return Response.json({ critical_date_id: date.id, status: date.status });
        }
        if (request.method === "POST" && path === `/api/engine/next-steps/${ownStep.id}/changes`) {
          const { idempotency_key: _key, ...body } = await request.json();
          writes.push([path, body]);
          ownStep = {
            ...ownStep,
            description: body.what,
            display_title: body.what,
            display_instruction: body.what,
            due_on: body.due_on,
            repeat_cadence: body.repeat_cadence,
            change_id: ownStep.change_id + 1,
          };
          return Response.json({ next_step_id: ownStep.id, change_id: ownStep.change_id });
        }
        if (request.method === "POST" && path === `/api/engine/deals/${dealId}/critical-dates`) {
          const body = await request.json();
          writes.push([path, { kind: body.kind, source: body.source }]);
          return Response.json({ critical_date_id: lateId, status: "open" }, { status: 201 });
        }
        if (request.method === "POST" && path === "/api/engine/activities") {
          const body = await request.json();
          writes.push([path, body.summary]);
          noteTargets.push(body.target);
          const refusal = await rejectNote?.();
          if (refusal) return refusal;
          const id = `00000000-0000-4000-8000-0000000ee${String(notes.length).padStart(3, "0")}`;
          notes.push({ id, kind: "note", text: body.summary, actor: "joe", created_at: "2026-11-25T17:00:00Z" });
          return Response.json({ activity_id: id }, { status: 201 });
        }
        if (path === `/api/engine/records/deal/${dealId}/visits`) {
          return Response.json({
            record_kind: "deal",
            record_id: dealId,
            baseline: false,
            last_seen_change_id: "1",
            last_seen_at: "2026-11-25T17:00:00Z",
            baseline_established_at: "2026-11-25T17:00:00Z",
            snapshot_change_id: "1",
            snapshot_receipt: "synthetic-visit",
            unseen_count: 0,
            has_more: false,
            changed_fields: [],
            changes: [],
          });
        }
        if (path === `/api/engine/deals/${dealId}`) return Response.json(deal());
        if (rejectNote && path === `/api/engine/deals/${otherDealId}`) return Response.json(otherDeal());
        if (path === `/api/engine/deals/${dealId}/tours`)
          return Response.json({ tours: planned, past_tours: [pastTour] });
        if (path === "/api/engine/deals")
          return Response.json({
            schema_version: "local-deals-board.v2",
            actor: "joe",
            deals: rejectNote ? [deal(), otherDeal()] : [deal()],
          });
        if (request.method === "GET" && /\/client-portal\/(requests|tours)\/list$/.test(path))
          return new Response(null, { status: 404 });
        if (path === `/api/engine/deals/${dealId}/client-portal/sharing/state`)
          return Response.json({
            portal_url: `https://client.example.test/deals/${dealId}`,
            contacts: [],
            releases: [],
            shareable: [],
          });
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  async function partnerFetch(request: Request) {
    const slug = tourFixture?.actor() ?? session.actor.slug;
    if (new URL(request.url).pathname === "/auth/session") {
      return Response.json({ actor: { slug }, csrf_token: `synthetic-csrf${slug === "joe" ? "" : "-dell"}` });
    }
    return (await tourFixture?.respond(request)) ?? env.PARTNER_APP.fetch(request);
  }
  const requestEnv = { ...env, PARTNER_APP: { fetch: partnerFetch } };
  await page.route(/\/(mcp|api\/engine\/.*)$/, async (route) => {
    const request = route.request();
    const body = request.postData();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(body === null ? {} : { body }),
      }),
      requestEnv,
    );
    await route.fulfill({
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      body: Buffer.from(await reply.arrayBuffer()),
    });
  });
  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
  await page.getByRole("region", { name: "Deal plan" }).waitFor();
  await page.waitForLoadState("networkidle");
  return { page, writes, noteTargets, origin: server.origin };
}

for (const width of [390, 1440]) {
  test(`a failed note save restores only its original deal draft at ${width}`, async (t) => {
    let refuseSave = true;
    const requestStarted = Promise.withResolvers<void>();
    const finishSave = Promise.withResolvers<void>();
    t.after(() => finishSave.resolve());
    const { page, writes } = await openDeal(t, width, 820, [], [], {
      async rejectNote() {
        if (!refuseSave) return;
        requestStarted.resolve();
        await finishSave.promise;
        return Response.json({ error: "unavailable" }, { status: 503 });
      },
    });
    const note = page.getByRole("textbox", { name: "Deal note", exact: true });
    await openNoteBox(page);
    await note.fill("Unsent cedar note");
    await note.press("Enter");
    await requestStarted.promise;
    await closeNoteBox(page);
    await page.locator("#panelClose").click();
    await page.getByRole("button", { name: "Example Maple Practice", exact: true }).click();
    await page.getByRole("heading", { name: "Example Maple Practice", exact: true }).waitFor();
    await openNoteBox(page);
    await note.fill("New maple draft");
    const refused = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/engine/activities" && response.status() === 503,
    );
    finishSave.resolve();
    await refused;
    assert.deepEqual(writes, [["/api/engine/activities", "Unsent cedar note"]]);
    assert.equal(await note.inputValue(), "New maple draft");
    await closeNoteBox(page);
    await page.locator("#panelClose").click();
    await page.getByRole("button", { name: "Example Cedar Dental Relocation", exact: true }).click();
    await openNoteBox(page);
    await expect(note).toHaveValue("Unsent cedar note");
    await expect(note.locator("xpath=ancestor::form").getByRole("status")).toHaveText(
      "Note couldn’t be confirmed. Retry to check the save.",
    );

    await t.test("Activity resubmits the restored note as edited in Overview", async () => {
      const revised = "Revised cedar note";
      refuseSave = false;
      await note.fill(revised);
      await closeNoteBox(page);
      await page.getByRole("button", { name: "All activity" }).click();
      const activity = page.getByRole("dialog", { name: "Activity" });
      const activityNote = activity.getByRole("textbox", { name: "Note", exact: true });
      const displayed = await activityNote.inputValue();
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/engine/activities" && response.request().method() === "POST",
      );
      await activity.getByRole("button", { name: "Add note", exact: true }).click();
      await saved;
      assert.deepEqual(writes.at(-1), ["/api/engine/activities", revised]);
      assert.equal(displayed, revised);
      await page.getByRole("button", { name: "Notes", exact: true }).click();
      await page.getByRole("button", { name: new RegExp(revised) }).waitFor();
      assert.equal(await activityNote.inputValue(), "");
      await activity.getByRole("button", { name: "Close", exact: true }).click();
    });
    await page.locator("#panelClose").click();
    await page.getByRole("button", { name: "Example Maple Practice", exact: true }).click();
    await openNoteBox(page);
    await expect(note).toHaveValue("New maple draft");
    await page.evaluate(`import("/js/ui-pipeline.generated.js").then(async ({ state }) => {
      const read = state.client.getBoard;
      state.client.getBoard = async (...args) => ({ ...(await read(...args)), actor: "dell" });
      await state.boardSync.refreshBoard({ reason: "synthetic-account-change" });
    })`);
    await expect(page.getByRole("dialog", { name: "Log update" })).toBeHidden();
    await openNoteBox(page);
    await expect(note).toHaveValue("");
  });
}

/** Log update and Add note open the Overview's note box in a dialog. */
async function openNoteBox(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Log update" });
  if (!(await dialog.isVisible())) await page.getByRole("button", { name: "Add note", exact: true }).click();
  await dialog.waitFor();
}
async function closeNoteBox(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Log update" });
  if (await dialog.isVisible()) await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
}
/** Edit details opens the deal's critical dates, owner and invoice. */
async function openDetails(page: Page) {
  await page.getByRole("button", { name: "Edit details" }).click();
  return page.getByRole("dialog", { name: "Deal details" });
}

const box = async (locator: Locator) => {
  const bounds = await locator.boundingBox();
  assert.ok(bounds, "shown");
  return bounds;
};

for (const [width, height] of laptops) {
  test(`the overview's first screen shows the deal's facts and next step at ${width}`, async (t) => {
    const { page } = await openDeal(t, width, height);
    await page.screenshot({ path: `${shots}/overview-${width}.png` });
    const firstStep = await box(page.locator('.dcc-step[data-state="active"]'));
    assert.ok(firstStep.y + firstStep.height <= height, "the deal owner's next step is on the first screen");
    const facts = page.locator("#workspaceFacts");
    assert.deepEqual(
      await facts.locator("dd").allTextContents(),
      ["Site Selection", "Joe", "Lease", "Relocation", "Example City"],
      "a deal named for its client says the client's name once, in its title",
    );
    assert.equal(
      await page
        .getByRole("region", { name: "Contacts" })
        .getByRole("link", { name: "Example Cedar Dental", exact: true })
        .getAttribute("href"),
      "/clients?record=00000000-0000-4000-8000-00000000c150",
      "the client's name in Contacts opens the client",
    );
    assert.equal(await page.locator(".deal-snapshot-facts dt").getByText("Market").count(), 0, "facts show once");
  });

  test(`critical dates are one row of tiles, soonest first, at the top of Overview at ${width}`, async (t) => {
    const { page, writes } = await openDeal(t, width, height);
    const row = (await openDetails(page)).getByRole("region", { name: "Critical dates" });
    await page.screenshot({ path: `${shots}/critical-dates-${width}.png` });
    const tiles = row.locator(".critical-date");
    assert.deepEqual(
      (await tiles.allInnerTexts()).map((text) => text.replace(/\s+/g, " ").trim()),
      [
        "LOI expiry Mon, Nov 23 2 days ago",
        "Due diligence Mon, Nov 30 in 5 days",
        "Key date proposed Mar 31, 2029 in 28 months Confirm",
        "Lease expiration Jun 30, 2030 in 43 months",
      ],
      "each tile has its name, the date in words and how far off it is",
    );
    assert.deepEqual(await tiles.evaluateAll((all) => all.map((tile) => tile.getAttribute("data-state"))), [
      "past",
      "soon",
      "upcoming",
      "upcoming",
    ]);
    const tops = await tiles.evaluateAll((all) => all.map((tile) => Math.round(tile.getBoundingClientRect().top)));
    assert.equal(new Set(tops).size, 1, "the tiles never wrap");
    const add = row.getByRole("button", { name: "Add date" });
    assert.equal(Math.round((await box(add)).y), tops[0], "the add tile ends the row");

    await row.getByRole("button", { name: "Lease expiration" }).click();
    const panel = page.getByRole("dialog", { name: "Lease expiration" });
    assert.match((await panel.textContent()) ?? "", /Jun 30, 2030 · Confirmed\s*Example lease, page 2/);
    assert.deepEqual(await panel.getByRole("button").allTextContents(), ["Drop"], "a confirmed date passes on its own");
    await page.keyboard.press("Escape");

    await tiles.nth(2).getByRole("button", { name: "Confirm" }).click();
    await row.locator(`[data-date-id="${proposedId}"] .date-confirm`).waitFor({ state: "detached" });
    assert.deepEqual(writes, [[`/api/engine/critical-dates/${proposedId}/confirm`, {}]], "Confirm on the tile saves");

    await row.getByRole("button", { name: "LOI expiry" }).click();
    const late = page.getByRole("dialog", { name: "LOI expiry" });
    assert.match((await late.textContent()) ?? "", /Nov 23, 2026 · Passed/);
    await late.getByRole("button", { name: "Drop", exact: true }).click();
    const reason = late.getByLabel("Reason");
    assert.equal(await reason.evaluate((input) => input === document.activeElement), true, "Drop asks its reason");
    await reason.fill("The example LOI was withdrawn");
    await page.getByRole("button", { name: "Refresh deal" }).evaluate((button: HTMLElement) => button.click());
    await page.waitForLoadState("networkidle");
    assert.equal(await reason.inputValue(), "The example LOI was withdrawn", "the open date survives a refresh");
    await page.screenshot({ path: `${shots}/critical-date-drop-${width}.png` });
    await reason.press("Enter");
    await row.locator(`[data-date-id="${lateId}"]`).waitFor({ state: "detached" });
    assert.deepEqual(writes.at(-1), [
      `/api/engine/critical-dates/${lateId}/resolve`,
      { resolution: "dropped", reason: "The example LOI was withdrawn" },
    ]);

    await add.click();
    await page.getByRole("dialog", { name: "Add critical date" }).getByLabel("Kind").waitFor();
  });

  test(`a full row of critical dates scrolls sideways and never clips a tile's text at ${width}`, async (t) => {
    const { page } = await openDeal(t, width, height, [], twelveDates());
    const row = (await openDetails(page)).getByRole("region", { name: "Critical dates" });
    await page.screenshot({ path: `${shots}/critical-dates-full-${width}.png` });
    assert.equal(await row.locator(".critical-date").count(), 12);
    assert.ok(await row.evaluate((node) => node.scrollWidth > node.clientWidth), "the row scrolls");
    const clipped = await row.locator(".critical-date").evaluateAll((tiles) =>
      tiles.flatMap((tile) => {
        const edge = tile.getBoundingClientRect().right;
        return [...tile.querySelectorAll(":scope > h3 > *, :scope > p > *, :scope > p > span > *")]
          .filter((part) => part.scrollWidth > part.clientWidth || part.getBoundingClientRect().right > edge)
          .map((part) => `${tile.querySelector(".date-open")?.textContent}: ${part.textContent}`);
      }),
    );
    assert.deepEqual(clipped, [], "every tile fits its text");
  });

  test(`a deal with no critical dates says so on one line with Add date at ${width}`, async (t) => {
    const { page } = await openDeal(t, width, height, [], []);
    const row = (await openDetails(page)).getByRole("region", { name: "Critical dates" });
    assert.equal(await row.textContent(), "No critical dates+ Add date");
    assert.ok((await box(row)).height <= 48, "one line");
    await row.getByRole("button", { name: "+ Add date" }).click();
    await page.getByRole("dialog", { name: "Add critical date" }).getByLabel("Kind").waitFor();
  });
}

for (const [width, height] of laptops)
  test(`the vendor drawer leaves out office research and target lines at ${width}`, async (t) => {
    const server = await ownedServer();
    t.after(() => server.stop());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height } });
    await page.route("https://**", (route) => route.abort());
    await page.route("**/api/v1/business/**", (route) => {
      const url = route.request().url();
      const json = directoryFixture(url);
      if (json.record) Object.assign(json.record, { is_target: false });
      return route.fulfill({ json });
    });
    await page.goto(`${server.url}/vendors?all=true`);
    await page.locator(".record-row").first().click();
    const contacts = page.getByRole("region", { name: "Vendor contacts" });
    await contacts.getByText("Demo Contact Alpha", { exact: true }).waitFor();
    await page.screenshot({ path: `${shots}/vendor-drawer-${width}.png` });
    const drawer = page.locator("#recordPanel");
    for (const line of ["Office research", "Not researched", "Needs review", "Office verified", "Target"])
      assert.equal(await drawer.getByText(line, { exact: true }).count(), 0, `no "${line}" line`);
    await contacts.getByText("1 Demo Plaza", { exact: false }).waitFor();
  });

for (const [width, height] of laptops)
  test(`Tours lists past tours beside the planned ones at ${width}`, async (t) => {
    const planned = [{ id: "00000000-0000-4000-8000-00000000c005", planned_on: "2026-12-03" }];
    for (const plans of [[], planned]) {
      const { page } = await openDeal(t, width, height, plans);
      await page.getByRole("tab", { name: "Client portal", exact: true }).click();
      const past = page.getByRole("region", { name: "Past tours" });
      await past.getByRole("heading", { name: "November 20, 2026", exact: true }).waitFor();
      await page.screenshot({ path: `${shots}/tours-${plans.length}-planned-${width}.png` });
      assert.deepEqual(await past.locator("ol").getByRole("listitem").allTextContents(), [
        "Example Plaza, 100 Example Way",
        "200 Sample Road",
      ]);
      const buttons = past.getByRole("button");
      const debrief = /^Tour debrief$/;
      assert.equal(await buttons.filter({ hasText: debrief }).count(), 1);
      assert.equal(await buttons.filter({ hasNotText: debrief }).count(), 0, "past tours are read-only");
      // The planned pane names its own emptiness beside the past tours.
      assert.equal(await page.getByText("No planned tours.").count(), plans.length ? 0 : 1);
      const plan = await box(page.getByRole("button", { name: "Plan tour" }));
      const heading = await box(past.getByRole("heading", { name: "Past tours" }));
      const bar = await box(page.locator("#dealToursContent .deal-tours-bar"));
      assert.ok(plan.y >= bar.y && plan.y + plan.height <= bar.y + bar.height, "Plan tour sits in the bar");
      assert.ok(heading.y >= bar.y + bar.height, "Past tours starts below the bar");
      if (plans.length) {
        const plannedRow = await box(page.getByText("December 3, 2026", { exact: true }));
        assert.ok(plannedRow.x + plannedRow.width <= (await box(past)).x, "past tours sit beside the planned ones");
      }
    }
  });

test("a saved tour link opens only the matching Engine tour", async (t) => {
  const otherTour = { id: "00000000-0000-4000-8000-00000000c005", planned_on: "2026-12-03" };
  const linkedTour = { id: "00000000-0000-4000-8000-00000000c006", planned_on: "2026-12-04" };
  const { page, origin } = await openDeal(
    t,
    1440,
    779,
    [otherTour, linkedTour],
    [],
    {},
    {},
    {
      actor: () => "joe",
      async respond(request) {
        if (new URL(request.url).pathname !== `/api/engine/deals/${dealId}/tours/${linkedTour.id}`) return;
        return Response.json({
          ...linkedTour,
          revision: 1,
          stops: [{ property_id: "00000000-0000-4000-8000-00000000c007", name: null, address: "3 Example Way" }],
          notes: null,
          completed_activity_id: null,
          cancelled_at: null,
        });
      },
    },
  );
  const toursUrl = `${origin}/deals?mode=live&deal=${dealId}&tab=tours`;
  const tours = page.getByRole("tabpanel", { name: "Client portal" });
  const linkedRow = tours.locator("details").filter({ hasText: "December 4, 2026" });
  const otherRow = tours.locator("details").filter({ hasText: "December 3, 2026" });

  await page.goto(`${toursUrl}&tour=${linkedTour.id}`);
  await expect(page.getByRole("tab", { name: "Client portal", selected: true })).toBeVisible();
  await expect(linkedRow).toHaveJSProperty("open", true);
  await expect(linkedRow.getByText("3 Example Way", { exact: true })).toBeVisible();
  await expect(otherRow).toHaveJSProperty("open", false);

  await page.goto(`${toursUrl}&tour=${pastTour.id}`);
  await expect(linkedRow).toHaveJSProperty("open", false);
  await expect(otherRow).toHaveJSProperty("open", false);
});

for (const [width, height] of laptops)
  test(`the deal page's header, headings and rows stay compact at ${width}`, async (t) => {
    const { page } = await openDeal(t, width, height);
    const header = await box(page.locator(".workspace-header"));
    const tabs = await box(page.locator("#workspaceTabs"));
    assert.ok(
      Math.abs(tabs.y + tabs.height / 2 - (header.y + header.height / 2)) <= 1,
      "the tabs fill the header's one row, the deal's name being in the top bar",
    );
    const factTops = await page
      .locator(".workspace-facts dd")
      .evaluateAll((all) => all.map((fact) => Math.round(fact.getBoundingClientRect().top)));
    assert.equal(new Set(factTops).size, 1, "the header's facts share one line");

    const active = page.locator('.dcc-step[data-state="active"]');
    const [step, done] = [
      await box(active.locator(".dcc-strong")),
      await box(active.getByRole("button", { name: "Mark done" })),
    ];
    assert.ok(done.y >= step.y + step.height, "Mark done sits under the step with its other moves");

    const body = await page.locator("body").evaluate((body) => getComputedStyle(body).fontSize);
    const refresh = page.getByRole("button", { name: "Refresh deal" });
    await page.getByRole("tab", { name: "Documents" }).click();
    const documentsTitle = page
      .getByRole("tabpanel", { name: "Documents" })
      .getByRole("heading", { name: "Documents" });
    assert.equal(
      await documentsTitle.evaluate((node) => getComputedStyle(node).fontSize),
      body,
      "Documents is body size",
    );
    const [headingBox, refreshBox] = [await box(documentsTitle), await box(refresh)];
    assert.ok(
      headingBox.y <= refreshBox.y + refreshBox.height / 2 &&
        headingBox.y + headingBox.height >= refreshBox.y + refreshBox.height / 2,
    );
    await expect(page.getByRole("region", { name: "Critical dates" })).toBeHidden();
    await page.screenshot({ path: `${shots}/documents-${width}.png` });
    await page.getByRole("group", { name: "Show documents as" }).getByRole("button", { name: "List" }).click();
    const file = await box(page.getByRole("link", { name: "Example lease.pdf, Version 1" }));
    const open = await box(page.getByRole("button", { name: "Open text for Example lease.pdf, Version 1" }));
    assert.ok(open.y < file.y + file.height && open.x > file.x + file.width, "Open text sits on the file's row");

    await page.getByRole("tab", { name: "Overview" }).click();
    await page.getByRole("button", { name: "All activity" }).click();
    const email = page
      .getByRole("dialog", { name: "Activity" })
      .locator(".activity-row")
      .filter({ hasText: "Example suite floor plan" });
    const [title, meta] = [await box(email.locator(".activity-title")), await box(email.locator(".activity-meta"))];
    assert.ok(meta.y >= title.y + title.height - 1, "the sender and time sit on the row's second line");
    assert.equal(await email.locator(".activity-meta").textContent(), "Example Broker yesterday");

    const event = await box(email);
    assert.ok(event.height <= 64 && event.height >= 34, `a two-line activity row is 34 to 64px, not ${event.height}`);
  });

for (const [width, height] of [
  [390, 844],
  [1440, 900],
] as const)
  for (const theme of ["light", "dark"] as const)
    test(`Deal Activity marks the exact outgoing message at ${width}x${height} in ${theme}`, async (t) => {
      const neighbor = {
        activity_id: "00000000-0000-4000-8000-00000000e010",
        sender_name: "Example Broker",
        happened_at: "2026-11-24T15:00:00Z",
        body: "Can we tour the larger suite?",
        folded: null,
      };
      const outgoingId = "00000000-0000-4000-8000-00000000e011";
      const outgoing = {
        activity_id: outgoingId,
        sender_name: "Joe",
        happened_at: "2026-11-24T15:30:00Z",
        body: "The tour is confirmed.",
        folded: null,
        send_outcome: {
          outcome: "confirmed_sent",
          draft_id: "00000000-0000-4000-8000-00000000e012",
          version: 3,
          attempt_id: "00000000-0000-4000-8000-00000000e013",
          email_activity_id: outgoingId,
          failure_reason: null,
          retry_eligible: false,
        },
      };
      const correspondence = [
        { ...neighbor, kind: "email", subject: "Suite tour request" },
        { ...outgoing, kind: "email", subject: "Suite tour reply", direction: "outbound" },
      ];
      const { page } = await openDeal(t, width, height, [], fourDates(), { correspondence }, { theme });
      assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
      for (const { activity_id } of correspondence) {
        await page.route(`**/api/engine/deals/${dealId}/emails/${activity_id}`, (route) =>
          route.fulfill({ json: { thread: [neighbor, outgoing] } }),
        );
      }
      await page.getByRole("button", { name: "All activity" }).click();
      const activity = page.getByRole("dialog", { name: "Activity" });
      for (const { subject } of correspondence) {
        await activity.getByRole("button", { name: new RegExp(`^${subject}`) }).click();
        const pane = activity.getByRole("region", { name: subject });
        await pane.getByText(outgoing.body, { exact: true }).waitFor();
        const messages = pane.getByRole("article");
        const confirmed = messages.filter({ hasText: outgoing.body });
        const unmarked = messages.filter({ hasText: neighbor.body });
        const mark = confirmed.getByText("Confirmed sent", { exact: true });
        assert.equal(await messages.count(), 2);
        assert.equal(await mark.count(), 1, "the outgoing message has exactly one confirmation mark");
        assert.ok(await mark.isVisible());
        assert.match(await confirmed.ariaSnapshot(), /text: Confirmed sent/);
        assert.equal(await unmarked.getByText(/^(Confirmed sent|Pending|Failed)$/).count(), 0);
        await pane.getByRole("button", { name: /^(Close|Back)$/ }).click();
      }
    });

const noteAt = (n: number) => ({
  id: `00000000-0000-4000-8000-0000000e10${String(n).padStart(2, "0")}`,
  kind: "note",
  text: `Example note ${n}`,
  actor: n % 2 ? "dell" : "joe",
  created_at: `2026-11-${String(10 + n).padStart(2, "0")}T15:00:00Z`,
});
const sideFacts = {
  participants: [
    { role: "referring_agent", name: "Rae Example", party_id: "00000000-0000-4000-8000-00000000b003" },
    { role: "landlord_rep", name: "Avery Sample", party_id: "00000000-0000-4000-8000-00000000b001" },
    { role: "attorney", name: "Example Law", party_id: "00000000-0000-4000-8000-00000000b002" },
    { role: "client_contact", name: "Dr. Example", party_id: "00000000-0000-4000-8000-00000000b004" },
  ],
  invoice: {
    trigger: "lease_signed",
    triggered_on: "2026-11-20",
    payments: [{ id: "p1", sent_on: "2026-11-23", paid_on: null }],
  },
};

for (const [width, height] of laptops)
  test(`Overview's Command Center shows contacts, touchpoints and the note box with no watch or context controls at ${width}`, async (t) => {
    const thread = Array.from({ length: 10 }, (_, n) => noteAt(n));
    const { page, writes } = await openDeal(t, width, height, [], fourDates(), { ...sideFacts, thread });
    await page.screenshot({ path: `${shots}/overview-side-${width}.png` });
    const overview = page.getByRole("tabpanel", { name: "Overview" });
    for (const gone of ["Deal watch settings", "Client & vendor context", "Updates"])
      assert.equal(await page.locator("#recordPanel").getByText(gone, { exact: true }).count(), 0, `no "${gone}"`);

    const touches = overview.getByRole("region", { name: "Touchpoints" }).locator(".dcc-touch-text");
    assert.deepEqual(
      await touches.allTextContents(),
      ["Example suite floor plan", "Example note 8", "Example note 7"],
      "the newest three entries after the note shown in Where we stand",
    );
    const people = overview.getByRole("region", { name: "Contacts" });
    assert.deepEqual(await people.locator(".dcc-who").filter({ visible: true }).allInnerTexts(), [
      "Example Cedar Dental\nClient",
      "Dr. Example\nClient contact",
      "Avery Sample\nLandlord's broker",
      "Example Law\nAttorney",
      "Rae Example\nReferring agent",
    ]);
    await people.getByRole("link", { name: "Rae Example" }).waitFor();
    assert.equal(
      await people.getByRole("link", { name: "Avery Sample" }).getAttribute("href"),
      "/vendors?record=00000000-0000-4000-8000-00000000b001",
    );
    for (const [name, id] of [
      ["Dr. Example", "b004"],
      ["Rae Example", "b003"],
    ] as const)
      assert.equal(
        await people.getByRole("link", { name }).getAttribute("href"),
        `/relationships?node=party:00000000-0000-4000-8000-00000000${id}`,
      );
    await page.keyboard.press("Escape");

    const details = await openDetails(page);
    assert.deepEqual(await details.getByRole("region", { name: "Invoice" }).locator("dl > div").allInnerTexts(), [
      "Triggered\nNov 20, 2026",
      "Sent\nNov 23, 2026",
      "Paid\nNot yet",
    ]);
    await details.getByRole("button", { name: "Close", exact: true }).click();

    await openNoteBox(page);
    const note = page.getByRole("textbox", { name: "Deal note", exact: true });
    await note.fill("Example landlord called back");
    await note.press("Enter");
    await expect.poll(() => writes.at(-1)).toEqual(["/api/engine/activities", "Example landlord called back"]);
    await closeNoteBox(page);
    await expect(overview.locator(".dcc-lines")).toContainText("Example landlord called back");
    assert.equal(await touches.filter({ hasText: "Example landlord called back" }).count(), 0);

    await overview.getByRole("button", { name: "All activity" }).click();
    assert.equal(await page.getByRole("dialog", { name: "Activity" }).isVisible(), true, "All activity opens Activity");
  });

// Eight to-dos in the current phase, as on a real deal well into site selection.
const longChecklist = {
  schema_version: "deal-checklist.v1",
  template_state: "current",
  due_items: [],
  phases: [
    {
      id: "site_selection",
      label: "Site selection",
      items: Array.from({ length: 8 }, (_, n) => ({
        id: `site_todo_${n}`,
        label: [
          "Market survey",
          "Representation agreement",
          "Terms comparison",
          "Agreed business terms",
          "Lease draft to attorney",
          "Executed lease",
          "Invoice",
          "Commission received",
        ][n],
        status: n < 2 ? "complete" : n === 2 ? "overdue" : "not_recorded",
        due_on: n === 2 ? "2026-11-24" : null,
      })),
    },
  ],
};

const signingPlan = {
  phases: [{ phase: "site_selection", from_on: "2026-11-23", expected_to_on: "2026-12-05" }],
  rows: Array.from({ length: 25 }, (_, i) => ({
    id: `date-${i}`,
    kind: "critical_date",
    phase: "site_selection",
    label: `Example date ${i}`,
    status: "open",
    on: "2026-12-05",
  })),
  arrows: [],
  expected_signing_on: "2026-12-05",
  stale: null,
};
test("the Plan header uses the singular for one step", async (t) => {
  const { page } = await openDeal(t, 1440, 900, [], [], {
    plan: {
      ...signingPlan,
      rows: [
        { id: "todo-example", kind: "todo", phase: "site_selection", label: "Confirm the shortlist", state: "undated" },
        {
          id: "step:example",
          kind: "step",
          phase: "site_selection",
          label: "Call the broker",
          state: "open",
          owner: "joe",
          from_on: "2026-11-24",
          to_on: "2026-11-27",
        },
      ],
    },
  });
  await page.getByRole("tab", { name: "Plan" }).click();
  const plan = page.getByRole("tabpanel", { name: "Plan" });
  await plan.getByText("Call the broker", { exact: true }).first().waitFor();
  assert.equal(await plan.getByText("1 to-do · 1 step", { exact: true }).isVisible(), true);
});

for (const width of [390, 1440]) {
  test(`Overview opens both same-name, same-role Contacts at ${width}px`, async (t) => {
    const parties = ["b011", "b012"].map((suffix) => ({
      role: "client_contact",
      name: "Sample Contact",
      party_id: `00000000-0000-4000-8000-00000000${suffix}`,
    }));
    const { page } = await openDeal(t, width, 900, [], fourDates(), { participants: parties });
    const dealUrl = page.url();
    await page.route(/\/relationships\?node=party:/, (route) => route.fulfill({ body: "Sample relationship" }));
    const people = page.getByRole("tabpanel", { name: "Overview" }).getByRole("region", { name: "Contacts" });
    const links = people.getByRole("link", { name: /Sample Contact/ });
    await links.first().waitFor();
    assert.equal(await links.count(), 2);
    for (const [index, party] of parties.entries()) {
      const target = `/relationships?node=party:${party.party_id}`;
      await links.nth(index).click();
      await page.waitForURL((url) => url.pathname + url.search === target);
      await page.goto(dealUrl);
      await links.first().waitFor();
    }
  });
}

test("Overview Contacts omits website setup when the deal has no site", async (t) => {
  const { page } = await openDeal(t, 1440, 900, [], [], { client_portal_url: null });
  const overview = page.getByRole("tabpanel", { name: "Overview" });
  await overview.getByRole("heading", { name: "Contacts", exact: true }).waitFor();
  assert.equal(await overview.getByText("Set up client website", { exact: true }).count(), 0);
});

const automaticMove = {
  source: "call_capture",
  automatic: true,
  event_id: "00000000-0000-4000-8000-00000000e160",
  evidence_date: "2026-11-23",
  undoable: true,
  prior_phase: "research",
  phase: "site_selection",
  call: { happened_at: "2026-11-23T18:00:00Z" },
};

test("at 320x568 an automatic move leaves the deal header and the forecast has its own tap target", async (t) => {
  const { page } = await openDeal(t, 320, 568, [], [], { plan: signingPlan, phase_change: automaticMove });
  const status = page.locator("#workspaceStatus");
  await status.getByRole("button", { name: "Signing expected Dec 5" }).tap();
  assert.equal(await page.locator("#workspacePhaseMove, #workspaceStatus summary").count(), 0);
  assert.equal(await page.getByRole("tabpanel", { name: "Plan" }).isVisible(), true);
});

test("at 320x568 the Plan list keeps the owner controls in reach", async (t) => {
  const { page } = await openDeal(t, 320, 568, [], [], { plan: signingPlan });
  await page.getByRole("tab", { name: "Plan" }).tap();
  const plan = page.getByRole("tabpanel", { name: "Plan" });
  await plan.getByRole("list", { name: "Plan items" }).waitFor();
  for (const name of ["Both", "Dell", "Joe"]) {
    const owner = plan.getByRole("button", { name, exact: true });
    await owner.tap();
    assert.equal(await owner.getAttribute("aria-pressed"), "true");
  }
  assert.equal(await plan.getByRole("group", { name: "Zoom" }).count(), 0);
  assert.equal(await plan.getByRole("button", { name: "Today", exact: true }).count(), 0);
});

for (const [width, height] of [
  [390, 844],
  [1024, 768],
  [1280, 599],
  [1280, 640],
  [1440, 900],
] as const)
  test(`at ${width}x${height} deal header and Plan toolbar items fit without overlap`, async (t) => {
    const { page } = await openDeal(t, width, height, [], fourDates(), {
      ...sideFacts,
      plan: { ...signingPlan, own_dates: { review: "2026-12-05" }, base_version: 1 },
      phase_change: automaticMove,
    });
    await page.getByRole("tab", { name: "Plan" }).click();
    const item = page
      .locator("#workspace-plan :is(.timeline-name, .deal-plan-item > button)")
      .filter({ hasText: "Example date 0" });
    await item.waitFor();
    const geometryProblems = (state: "top" | "item" | "reset") =>
      page.evaluate((state) => {
        const checkRequired = state === "top";
        const scope = ":is(#appTopbar, #recordPanel)";
        const buttons = "button, a[href], summary, input, select, textarea, [role=button]";
        const viewport = new DOMRect(0, 0, innerWidth, innerHeight);
        const visible = (node: Element) =>
          node.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true });
        const clientBounds = (node: Element) => {
          const { left, top } = node.getBoundingClientRect();
          return new DOMRect(left + node.clientLeft, top + node.clientTop, node.clientWidth, node.clientHeight);
        };
        const overlap = (a: DOMRect, b: DOMRect) =>
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
        const inside = (a: DOMRect, b: DOMRect) =>
          a.left >= b.left - 1 && a.top >= b.top - 1 && a.right <= b.right + 1 && a.bottom <= b.bottom + 1;
        const controlName = (node: Element) =>
          node.getAttribute("aria-label") ?? node.textContent?.trim() ?? node.tagName;
        const issues: string[] = [];
        const scrollers = [
          ...document.querySelectorAll(`${scope} :is(.timeline-scroll, .deal-plan-list, .deal-plan-details)`),
        ].filter((node) => visible(node) && /auto|scroll/.test(getComputedStyle(node).overflowY));
        for (const node of scrollers)
          if (node.clientHeight < 160) issues.push(`${node.className} scroller is ${node.clientHeight}px tall`);
        const listLayout = matchMedia("(width < 1024px)").matches;
        const required = "#appTopbar, .workspace-header, .timeline-filters, .timeline-tools";
        const beyondInline = (rect: DOMRect) => rect.left < -1 || rect.right > innerWidth + 1;
        const chartPane = (node: Element) =>
          node.closest(".timeline-scroll, .deal-plan-list, .timeline-filters, #workspaceTabs, .workspace-facts");
        const clipAncestor = (node: Element, rect: DOMRect) => {
          for (let ancestor: Element | null = node; ancestor; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor);
            if (style.clipPath !== "none") return ancestor;
            const clip = clientBounds(ancestor);
            if (/hidden|clip/.test(style.overflowX) && (rect.left < clip.left - 1 || rect.right > clip.right + 1))
              return ancestor;
            if (/hidden|clip/.test(style.overflowY) && (rect.top < clip.top - 1 || rect.bottom > clip.bottom + 1))
              return ancestor;
          }
          return null;
        };
        const topbarBottom = document.getElementById("appTopbar")?.getBoundingClientRect().bottom ?? 0;
        const controls = [...document.querySelectorAll(`${scope} :is(${buttons})`)]
          .filter(visible)
          .map((node) => ({ node, rect: node.getBoundingClientRect() }))
          .filter(({ node, rect }) => {
            const pane = chartPane(node);
            if (
              !pane &&
              (beyondInline(rect) ||
                (checkRequired && (!listLayout || node.closest(required)) && !overlap(rect, viewport)))
            ) {
              issues.push(`${controlName(node)} is outside the viewport`);
              return false;
            }
            if (!overlap(rect, viewport)) return false;
            // Rows at the edges of a scrolling page move into view as the partner scrolls.
            if (
              listLayout &&
              !node.closest("#appTopbar") &&
              (rect.top < topbarBottom - 1 || rect.bottom > innerHeight + 1)
            )
              return false;
            return pane ? inside(rect, clientBounds(pane)) : true;
          });
        for (const [index, { node, rect }] of controls.entries()) {
          const name = controlName(node);
          if (!inside(rect, viewport)) issues.push(`${name} is outside the viewport`);
          const clip = clipAncestor(node, rect);
          if (clip) issues.push(`${name} control is clipped by ${clip.id || clip.className || clip.tagName}`);
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          const layer = hit?.closest(".deal-plan-details, [popover]:popover-open");
          if (layer && !layer.contains(node)) issues.push(`${name} is covered by the opened item`);
          for (const { node: other, rect: otherRect } of controls.slice(index + 1)) {
            if (!overlap(rect, otherRect) || node.contains(other) || other.contains(node)) continue;
            const track = node.closest(".timeline-track");
            if (track && track === other.closest(".timeline-track")) continue;
            if (node.closest(".timeline-scroll") || other.closest(".timeline-scroll")) continue;
            issues.push(`${name} overlaps ${controlName(other)}`);
          }
        }
        const range = document.createRange();
        for (const root of document.querySelectorAll("#appTopbar, #recordPanel")) {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            const value = text.textContent?.trim();
            const node = text.parentElement;
            if (!node || !value || !visible(node) || node.closest("style, script, .sr-only, .timeline-sr, dt"))
              continue;
            if (node.closest("details:not([open])") && !node.closest("summary")) continue;
            range.selectNodeContents(text);
            const rect = range.getBoundingClientRect();
            if (!rect.width || !rect.height) continue;
            const pane = chartPane(node);
            if (
              !pane &&
              (beyondInline(rect) ||
                (checkRequired && (!listLayout || node.closest(required)) && !overlap(rect, viewport)))
            ) {
              issues.push(`${value} text is outside the viewport`);
              continue;
            }
            if (!overlap(rect, viewport) || (pane && !inside(rect, clientBounds(pane)))) continue;
            const style = getComputedStyle(node);
            if (style.whiteSpace === "nowrap" && node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1)
              issues.push(`${value} overflows its line`);
            const clip = clipAncestor(node, rect);
            if (clip) issues.push(`${value} text is clipped by ${clip.id || clip.className || clip.tagName}`);
          }
        }
        if (state === "reset") {
          const confirm = document.querySelector("#workspacePlanStatus [data-plan-confirm]");
          if (!confirm || !inside(confirm.getBoundingClientRect(), viewport))
            issues.push("Reset confirmation is outside the viewport");
        }
        return issues;
      }, state);
    const closed = await geometryProblems("top");
    await item.click();
    const itemOpen = await geometryProblems("item");
    const reset = page.getByRole("button", { name: "Reset to typical", exact: true });
    let confirming: string[] = [];
    if (width >= 1280 && (await reset.isVisible())) {
      await reset.click();
      confirming = await geometryProblems("reset");
    }
    assert.deepEqual({ closed, itemOpen, confirming }, { closed: [], itemOpen: [], confirming: [] });
  });

for (const height of [599, 640])
  test(`at 1280x${height} the deal status and all four tabs fit, and Plan fits`, async (t) => {
    const { page } = await openDeal(t, 1280, height, [], fourDates(), {
      ...sideFacts,
      checklist: longChecklist,
      plan: signingPlan,
      phase_change: automaticMove,
    });
    const tabs = page.getByRole("tablist", { name: "Deal workspace tabs" });
    assert.deepEqual(await tabs.getByRole("tab").allTextContents(), [
      "Overview",
      "Plan",
      "Documents",
      "Client portal",
      "Deal Analysis",
    ]);
    const outer = page.locator("#appMainSlot");
    const fits = () => outer.evaluate((node) => node.scrollHeight <= node.clientHeight && node.scrollTop === 0);
    const signing = page.getByRole("button", { name: "Signing expected Dec 5" });
    await signing.waitFor();
    const controlHeight = await signing.evaluate((node) => node.getBoundingClientRect().height);
    assert.ok(
      controlHeight >= 28 && controlHeight <= 32,
      `the forecast button is ${controlHeight}px high with a mouse`,
    );
    assert.equal(await fits(), true, "the forecast and all four tabs fit with Overview");
    assert.equal(await page.locator("#workspaceStatus summary").count(), 0, "automatic moves stay off the deal page");
    await signing.click();
    await page.getByRole("button", { name: "Example date 0", exact: true }).first().waitFor();
    assert.equal(await fits(), true, "the outer page does not scroll on Plan");
    for (const selector of [".timeline-scroll"]) {
      const column = page.locator(`#workspace-plan ${selector}`);
      assert.ok(
        await column.evaluate((node) => node.scrollHeight > node.clientHeight),
        `${selector} scrolls inside Plan`,
      );
    }
  });

test("an expanded sidebar keeps the deal header on a single row at 1440px", async (t) => {
  const { page } = await openDeal(
    t,
    1440,
    900,
    [{ id: pastTour.id, planned_on: "2026-12-03" }],
    fourDates(),
    {
      client_name: "Example Maple Grove Specialist Center",
      market: "Example Northwest Central Market",
      plan: signingPlan,
    },
    { theme: "light" },
  );
  const tabs = page.getByRole("tablist", { name: "Deal workspace tabs" });
  await expect(tabs.getByRole("tab")).toHaveCount(5);
  const fill = await tabs.evaluate((node) => {
    const probe = document.createElement("span");
    probe.style.backgroundColor = "var(--bg-raised)";
    node.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  await expect(tabs.getByRole("tab", { selected: true })).toHaveCSS("background-color", fill);
  const signing = page.getByRole("button", { name: "Signing expected Dec 5" });
  await expect(signing).toBeVisible();
  assert.equal(
    await page.locator("html").evaluate((node) => getComputedStyle(node).getPropertyValue("--layout-rail").trim()),
    "232px",
  );
  const headerRows = await page.locator(".deal-detail > .workspace-header").evaluate((node) => {
    const rects = [...node.children]
      .filter((child) => getComputedStyle(child).display !== "none")
      .map((child) => Math.round(child.getBoundingClientRect().top));
    return Math.max(...rects) - Math.min(...rects);
  });
  assert.ok(headerRows <= 6, `deal header stays on one row at 1440px (top spread ${headerRows}px)`);
  const plainFacts = await page
    .locator("#workspaceFacts .workspace-facts > div:not([data-fact-tag], .workspace-client)")
    .evaluateAll((facts) =>
      facts.map((fact) => {
        const value = fact.querySelector("dd");
        if (!value) throw Error("Expected a plain fact value");
        return {
          separator: getComputedStyle(fact, "::before").content,
          fits: value.scrollWidth <= value.clientWidth || getComputedStyle(value).textOverflow === "ellipsis",
        };
      }),
    );
  assert.equal(plainFacts.length, 3);
  assert.equal(plainFacts[0]?.separator, "none");
  assert.ok(
    plainFacts.slice(1).every(({ separator }) => /^"·"(?: \/ "")?$/.test(separator)),
    JSON.stringify(plainFacts),
  );
  assert.ok(
    plainFacts.every(({ fits }) => fits),
    JSON.stringify(plainFacts),
  );
});

test("a short laptop screen keeps the Command Center on one screen, its columns scrolling inside", async (t) => {
  const { page } = await openDeal(t, 1280, 599, [], fourDates(), { ...sideFacts, checklist: longChecklist });
  await page.screenshot({ path: `${shots}/command-center-1280x599.png` });
  const scroller = page.locator("#appMainSlot");
  assert.equal(await scroller.evaluate((n) => n.scrollHeight <= n.clientHeight), true, "the page does not scroll");
  const plan = page.getByRole("region", { name: "Deal plan" });
  assert.equal(await plan.evaluate((n) => getComputedStyle(n).overflowY), "auto", "a short column scrolls itself");
  await plan.getByRole("region", { name: "Properties and offers" }).scrollIntoViewIfNeeded();
  assert.equal(await plan.getByRole("region", { name: "Properties and offers" }).isVisible(), true);
});

test("on a phone Overview is one column in the design's order with 16px text", async (t) => {
  const { page } = await openDeal(t, 390, 844, [], fourDates(), sideFacts);
  const order = await page
    .locator(
      ".dcc :is(#dcc-stand-heading, #dcc-playbook-heading, #dcc-properties-heading, .dcc-quick, #dcc-contacts-heading, #dcc-touch-heading)",
    )
    .evaluateAll((all) =>
      all.map((node) => ({
        name: node.classList.contains("dcc-quick") ? "Quick actions" : node.textContent,
        left: Math.round(node.getBoundingClientRect().left),
        top: Math.round(node.getBoundingClientRect().top),
      })),
    );
  assert.deepEqual(
    order.map(({ name }) => name),
    ["Where we stand", "Site Selection playbook", "Properties and offers", "Quick actions", "Contacts", "Touchpoints"],
  );
  for (let index = 1; index < order.length; index++) {
    const current = order[index];
    const previous = order[index - 1];
    assert.ok(current && previous && current.top > previous.top, `${current?.name} follows ${previous?.name}`);
  }
  assert.equal(
    await page
      .locator(".dcc-touch-text")
      .first()
      .evaluate((n) => getComputedStyle(n).fontSize),
    "16px",
  );
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Quick add saves a step and note on the open Deal at ${width}px in ${theme}`, async (t) => {
      const { page, writes, noteTargets } = await openDeal(t, width, height, [], fourDates(), {}, { theme });
      await page.locator(`html[data-theme=${theme}]`).waitFor();
      const plus = page.getByRole("button", { name: "Quick add" });
      const picker = page.getByRole("dialog", { name: "Add a record" });
      const choose = async (name: string) => {
        await plus.click();
        await picker.getByRole("button", { name, exact: true }).click();
        await picker.waitFor({ state: "detached" });
      };

      await choose("Step");
      const step = page.locator("#dealUpdateStep");
      assert.equal(await step.evaluate((el) => el === document.activeElement), true);
      await step.fill("Send the example survey");
      await page.getByLabel("Repeat", { exact: true }).selectOption("every_week");
      await page.getByRole("button", { name: "Save next step" }).click();
      await page.locator(".dcc-step[data-state=active]", { hasText: "Send the example survey" }).waitFor();
      await page
        .getByRole("dialog", { name: "Log update" })
        .getByRole("button", { name: "Close", exact: true })
        .click();
      assert.deepEqual(writes[0], [
        "/api/engine/next-steps/00000000-0000-4000-8000-00000000a001/changes",
        {
          seen_change_id: 3,
          strict_version: true,
          due_on: "2026-11-27",
          repeat_cadence: "every_week",
          what: "Send the example survey",
        },
      ]);

      await choose("Note");
      const note = page.getByRole("textbox", { name: "Deal note", exact: true });
      assert.equal(await note.evaluate((el) => el === document.activeElement), true);
      await note.fill("Copied from the example file");
      await note.press("Enter");
      await expect(page.locator(".dcc-lines")).toContainText("Copied from the example file");
      assert.deepEqual(noteTargets, [{ kind: "deal", id: dealId }]);
    });
  }
}

test("Quick add saves a critical date on the open Deal", async (t) => {
  const { page, writes } = await openDeal(t, 1440, 900);
  await page.getByRole("button", { name: "Quick add" }).click();
  await page.getByRole("dialog", { name: "Add a record" }).getByRole("button", { name: "Critical date" }).click();
  const date = page.getByRole("dialog", { name: "Add critical date" });
  await date.getByLabel("Kind", { exact: true }).selectOption("other");
  await date.locator('input[name="due_on"]').fill("2027-05-17");
  await date.getByLabel("Where did this date come from?").fill("Example letter");
  await date.getByRole("button", { name: "Save critical date" }).click();
  await date.waitFor({ state: "hidden" });
  assert.deepEqual(writes.at(-1), [
    `/api/engine/deals/${dealId}/critical-dates`,
    { kind: "other", source: "Example letter" },
  ]);
});

// Each skill: its button, the request it types into Ask Doc, its chat's title and its chat.
const docSkillFixtures = [
  [
    "client_website",
    "Build client portal",
    "Build the client portal website for this deal.",
    "Build client website",
    "00000000-0000-4000-8000-000000000081",
  ],
  [
    "compare_lois",
    "Compare LOIs",
    "Compare the LOIs on this deal.",
    "Compare LOIs",
    "00000000-0000-4000-8000-000000000082",
  ],
  [
    "requirement_email",
    "Draft email",
    "Draft a requirement email for this deal.",
    "Draft requirement email",
    "00000000-0000-4000-8000-000000000083",
  ],
] as const;

async function openDealWithDocSkills(
  t: TestContext,
  skills: readonly (typeof docSkillFixtures)[number][],
  clientPortalUrl: string | null = null,
) {
  const launches: string[] = [];
  const turns: unknown[] = [];
  const states = new Map<string, "working" | "waiting_on_you" | "done">();
  const created_at = "2026-11-25T17:00:00Z";
  const { page, origin } = await openDeal(
    t,
    1440,
    900,
    [],
    [],
    { client_portal_url: clientPortalUrl },
    {},
    {
      actor: () => "joe",
      async respond(request) {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/engine/doc/conversations")
          return Response.json({ conversations: [], next_before: null });
        if (pathname === "/api/engine/doc/turns" && request.method === "POST") {
          turns.push(await request.json());
          return Response.json({ error: "unavailable" }, { status: 503 });
        }
        for (const [skill, , , title, chat] of skills) {
          if (pathname === `/api/engine/doc/conversations/${chat}`)
            return Response.json({
              conversation: { id: chat, title, created_at },
              turns: [
                {
                  id: proposedId,
                  position: 1,
                  created_at,
                  question: title,
                  idempotency_key: confirmedId,
                  context: { kind: "deal", id: dealId, skill },
                  draft_review: null,
                  state: "answered",
                  answer: { kind: "answer", text: `Exact ${title} chat`, sources: [], proposal: null },
                  confirmation: null,
                  waiting_reason: null,
                },
              ],
            });
          if (pathname !== `/api/engine/doc/skill-sessions/deal/${dealId}/${skill}`) continue;
          if (request.method === "POST") {
            assert.equal(request.headers.get("x-carr-csrf"), "synthetic-csrf");
            assert.match((await request.json()).idempotency_key, /^[\da-f-]{36}$/);
            launches.push(skill);
            states.set(skill, "working");
          }
          const state = states.get(skill);
          return Response.json({
            skill,
            title,
            record: { ref: { kind: "deal", id: dealId }, label: "Example Cedar Dental Relocation" },
            conversation_id: state ? chat : null,
            state: state ?? "not_started",
            completed_at: state === "done" ? created_at : null,
          });
        }
      },
    },
  );
  return { page, origin, launches, states, turns };
}

test("Deal Overview opens every Doc request beside the deal and waits for Enter", async (t) => {
  const { page, origin, launches, turns } = await openDealWithDocSkills(t, docSkillFixtures);
  const dealPage = `${origin}/deals?mode=live&deal=${dealId}`;
  const actions = page.getByRole("region", { name: "Quick actions" });
  const panel = page.locator("#docCompanion");
  for (const [chip, prompt] of [
    ["Next move", "What should I do next on this deal?"],
    ["Call prep", "Prep me for my next call on this deal."],
    ["Update portal", "Draft a client portal update for this deal."],
  ] as const) {
    await actions.getByRole("button", { name: chip, exact: true }).click();
    await expect(panel.getByLabel("Question for Doc")).toHaveValue(prompt);
    await expect(page).toHaveURL(dealPage);
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(panel).toBeHidden();
  }
  const question = panel.getByLabel("Question for Doc");
  const draft = "Who else needs to review this offer?";
  await actions.getByRole("button", { name: "Next move", exact: true }).click();
  await question.fill(draft);
  await panel.getByRole("button", { name: "Close", exact: true }).click();
  await actions.getByRole("button", { name: "Call prep", exact: true }).click();
  await expect(question).toHaveValue(draft);
  await panel.getByRole("button", { name: "Replace draft with suggested question" }).click();
  await expect(question).toHaveValue("Prep me for my next call on this deal.");
  assert.deepEqual(launches, [], "no chip starts a skill without Enter");
  assert.deepEqual(turns, [], "no chip asks Doc without Enter");
});

test("Enter in Ask Doc starts the Doc skill the partner chose on the deal", async (t) => {
  const { page, turns } = await openDealWithDocSkills(t, docSkillFixtures);
  const linkStatus = Promise.withResolvers<void>();
  await page.route("**/api/engine/doc/link", async (route) => {
    await linkStatus.promise;
    await route.fulfill({ json: { status: "ready" } });
  });
  const [skill, prompt] = ["client_website", "Draft a client portal update for this deal."];
  const panel = page.locator("#docCompanion");
  const question = panel.getByLabel("Question for Doc");
  const send = panel.getByRole("button", { name: "Send", exact: true });
  try {
    await page
      .getByRole("region", { name: "Quick actions" })
      .getByRole("button", { name: "Update portal", exact: true })
      .click({ timeout: 5000 });
    await expect(question).toHaveValue(prompt);
    await expect(question).toBeFocused();
    await expect(send).toBeDisabled();
  } finally {
    linkStatus.resolve();
  }
  await expect(send).toBeEnabled();
  await question.press("Enter");
  await expect.poll(() => turns.length).toBe(1);
  assert.partialDeepStrictEqual(turns[0], { question: prompt, context: { kind: "deal", id: dealId, skill } });
});

test("Client portal types the request into Ask Doc and reopens its chat", async (t) => {
  const website = docSkillFixtures[0];
  const name = "Client portal";
  const [skill, action, prompt, title, chat] = website;
  const { page, origin, launches, states } = await openDealWithDocSkills(t, [website]);
  const panel = page.getByRole("tabpanel", { name });
  await page.getByRole("tab", { name, exact: true }).click();
  await panel.getByRole("link", { name: action, exact: true }).click({ timeout: 5000 });
  const doc = page.locator("#docCompanion");
  await expect(doc.getByLabel("Question for Doc")).toHaveValue(prompt);
  await expect(panel).toBeVisible();
  for (const [state, label] of [
    ["working", "Started"],
    ["waiting_on_you", "Needs your input"],
    ["done", "Built Nov 25"],
  ] as const) {
    states.set(skill, state);
    await page.goto(`${origin}/deals?mode=live&deal=${dealId}&tab=client-portal`);
    await panel.getByRole("link", { name: `${action} · ${label}`, exact: true }).click({ timeout: 5000 });
    await expect(doc.getByText(`Exact ${title} chat`)).toBeVisible();
    await expect(doc.getByRole("link", { name: "Open full Ask Doc" })).toHaveAttribute(
      "href",
      new RegExp(`chat=${chat}`),
    );
    await expect(panel).toBeVisible();
  }
  await page.goto(`${origin}/deals?mode=live&deal=${dealId}`);
  states.set(skill, "waiting_on_you");
  await page.getByRole("tab", { name, exact: true }).click();
  await expect(panel.getByRole("link", { name: `${action} · Needs your input`, exact: true })).toBeVisible();
  assert.deepEqual(launches, []);
});

test("a deal with a published website offers the update only in Overview", async (t) => {
  const { page } = await openDealWithDocSkills(t, [docSkillFixtures[0]], "https://example.com/portal/cedar");
  await expect(
    page.getByRole("region", { name: "Quick actions" }).getByRole("button", { name: "Update portal" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Client portal", exact: true }).click();
  const panel = page.getByRole("tabpanel", { name: "Client portal" });
  await expect(panel.getByRole("button", { name: "Copy client link" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Plan tour" })).toBeVisible();
  await expect(panel.getByRole("link", { name: /^(Build|Update) client portal/ })).toHaveCount(0);
});

for (const [width, height] of [
  [390, 844],
  [320, 568],
] as const)
  test(`a phone opened on Client portal at ${width}x${height} shows that tab in the strip`, async (t) => {
    const { page, origin } = await openDeal(t, width, height, [], fourDates(), { ...sideFacts, plan: signingPlan });
    await page.goto(`${origin}/deals?mode=live&deal=${dealId}&tab=client-portal`);
    await page.waitForLoadState("networkidle");
    const strip = page.locator("#workspaceTabs");
    const tab = strip.getByRole("tab", { name: "Client portal", exact: true });
    await expect(tab).toHaveAttribute("aria-selected", "true");
    assert.deepEqual(
      await strip.getByRole("tab").allTextContents(),
      ["Overview", "Plan", "Documents", "Client portal", "Deal Analysis"],
      "all five tabs are offered",
    );
    const [tabBox, stripBox] = [await tab.boundingBox(), await strip.boundingBox()];
    assert.ok(tabBox && stripBox);
    assert.ok(
      tabBox.x >= stripBox.x - 1 && tabBox.x + tabBox.width <= stripBox.x + stripBox.width + 1,
      `the open tab shows whole without scrolling the strip: ${JSON.stringify({ tabBox, stripBox })}`,
    );
    for (const end of [false, true]) {
      await strip.evaluate((node, end) => {
        node.scrollLeft = end ? node.scrollWidth : 0;
      }, end);
      const cue = () =>
        strip.evaluate((node, end) => {
          const max = node.scrollWidth - node.clientWidth;
          return {
            selected: node.querySelector('[aria-selected="true"]')?.id,
            overflows: max > 0,
            atEndpoint: node.scrollLeft === (end ? max : 0),
            display: getComputedStyle(node, "::after").display,
          };
        }, end);
      await expect.poll(cue).toEqual({
        selected: "tab-client-portal",
        overflows: true,
        atEndpoint: true,
        display: end ? "none" : "grid",
      });
    }
  });

test("wrapped deal header facts have no leading separator or horizontal overflow at 390px", async (t) => {
  const { page } = await openDeal(
    t,
    390,
    844,
    [],
    fourDates(),
    {
      client_name: null,
      market: "Example Regional Marketplace in the Western District",
      kind: "purchase",
      reason: "renewal",
    },
    { touch: true },
  );
  const facts = page.locator("#workspaceFacts .workspace-facts");
  await expect(facts.getByText("Renewal", { exact: true })).toBeVisible();
  const wrapped = await facts.evaluate((node) => {
    const frame = node.closest("#workspaceFacts");
    if (!frame) throw Error("Missing facts frame");
    const left = frame.getBoundingClientRect().left;
    const clipMargin = parseFloat(getComputedStyle(frame).overflowClipMargin);
    return [...node.children].flatMap((fact) => {
      const start = fact.getBoundingClientRect().left;
      if (Math.abs(start - left) > 1) return [];
      const dot = getComputedStyle(fact, "::before");
      return [
        {
          text: fact.querySelector("dd")?.textContent,
          visibleDot: dot.content !== "none" && start > left - clipMargin + 0.5,
        },
      ];
    });
  });
  assert.ok(
    wrapped.some(({ text }) => text === "Example Regional Marketplace in the Western District"),
    JSON.stringify(wrapped),
  );
  assert.ok(
    wrapped.every(({ visibleDot }) => !visibleDot),
    JSON.stringify(wrapped),
  );
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

// A touch phone, upright or turned, wraps the deal facts into short lines; a long client name wraps inside its fact.
for (const [width, height] of [
  [390, 844],
  [700, 390],
  [740, 360],
  [844, 390],
] as const)
  test(`a touch screen at ${width}x${height} reaches a long client name and taps it`, async (t) => {
    const client = "Example Exceptionally Long Dental Practice and Medical Group of the Greater Example Valley";
    const { page } = await openDeal(t, width, height, [], fourDates(), { client_name: client }, { touch: true });
    const strip = page.locator("#workspaceFacts .workspace-facts");
    const name = strip.getByRole("link", { name: client });
    await name.waitFor();
    if (width === 390) {
      const [back, firstFact, title, topbar] = await Promise.all([
        box(page.locator("#panelClose")),
        box(strip.locator(":scope > div").first()),
        box(page.locator("#panelTitle")),
        box(page.locator(".app-layout-topbar")),
      ]);
      const top = title.y - topbar.y;
      const bottom = topbar.y + topbar.height - title.y - title.height;
      assert.ok(Math.abs(back.x - firstFact.x) <= 1, `back starts at ${back.x}px, facts at ${firstFact.x}px`);
      assert.ok(top >= 10 && bottom >= 10 && Math.abs(top - bottom) <= 2, `title gaps: ${top}px and ${bottom}px`);
      await expect(page.locator("#workspaceFacts")).toHaveCSS("overflow-x", "clip");
    }
    const rows = await strip.evaluate((node) => {
      const tops = [...node.children].map((fact) => Math.round(fact.getBoundingClientRect().top));
      return { rows: new Set(tops).size, overflow: getComputedStyle(node).overflowX };
    });
    assert.ok(rows.rows <= 3, `the facts wrap into at most three lines: ${JSON.stringify(rows)}`);
    assert.equal(rows.overflow, "visible", "no fact hides off to the side");
    const inside = await name.evaluate((node) => {
      const [box, strip] = [node.getBoundingClientRect(), node.closest(".workspace-facts")?.getBoundingClientRect()];
      return strip !== undefined && box.left >= strip.left - 1 && box.right <= strip.right + 1;
    });
    assert.equal(inside, true, "the long client name wraps inside the facts");
    const nameBox = await name.boundingBox();
    assert.ok(nameBox);
    assert.ok(nameBox.height >= 44, `the client link is a ${nameBox.height}px touch target`);
    const hit = await name.evaluate((node) => {
      const box = node.getBoundingClientRect();
      return [box.top + 2, box.bottom - 2].every((y) => {
        const top = document.elementFromPoint(box.left + box.width / 2, y);
        return top !== null && node.contains(top);
      });
    });
    assert.equal(hit, true, "taps across the link's full height reach it");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });

test("a long client name fits a 360px screen", async (t) => {
  const client = "Example Exceptionally Long Dental Practice and Medical Group";
  const { page } = await openDeal(t, 360, 780, [], fourDates(), { client_name: client });
  const name = page.locator("#workspaceFacts").getByRole("link", { name: client });
  await name.waitFor();
  assert.equal(
    await name.evaluate((element) => {
      const parent = element.parentElement;
      return parent !== null && parent.scrollWidth <= parent.clientWidth && parent.scrollHeight <= parent.clientHeight;
    }),
    true,
    "the entire client name is visible",
  );
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

for (const width of [360, 1280]) {
  test(`Activity brings its Find and Refresh controls into the dialog at ${width}px`, async (t) => {
    const { page } = await openDeal(t, width, 780);
    await page.getByRole("button", { name: "All activity" }).click();
    const activity = page.getByRole("dialog", { name: "Activity" });
    await expect(activity.getByRole("button", { name: "Find in Activity" })).toBeVisible();
    await expect(activity.getByRole("button", { name: "Refresh deal" })).toBeVisible();
    await expect(activity.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  });
}

for (const width of [390, 1280]) {
  test(`Activity owns the visible refresh at ${width}px`, async (t) => {
    const { page } = await openDeal(t, width, width === 390 ? 844 : 640, [], fourDates(), {}, { touch: width === 390 });
    await page.getByRole("button", { name: "All activity" }).click();
    const activity = page.getByRole("dialog", { name: "Activity" });
    const refresh = page.locator("[data-refresh-detail]:visible");
    await expect(page.locator("#appStatusLine")).toBeHidden();
    await expect(page.locator(".app-refresh-icon:visible")).toHaveCount(1);
    await expect(refresh).toHaveCount(1);
    const record = page.locator("#recordPanel");
    await expect(record).toHaveAttribute("data-updated", "2026-11-25T17:00:00.000Z");
    if (width === 1280) {
      const stamp = activity.locator("#detailUpdated");
      await expect(stamp).toBeVisible();
      await expect(stamp).toHaveText(/^Updated \d/);
      assert.equal(await stamp.evaluate((node) => getComputedStyle(node).clipPath), "none");
      await page.evaluate(() => document.fonts.ready);
      const chipRows = await activity
        .getByRole("group", { name: "Activity filter" })
        .getByRole("button")
        .evaluateAll((chips) => new Set(chips.map((chip) => chip.getBoundingClientRect().top)).size);
      assert.equal(chipRows, 1, "Activity filters fit on one row");
    }
    const refreshedAt = "2026-11-25T17:10:00.000Z";
    await page.clock.setFixedTime(new Date(refreshedAt));
    await refresh.click();
    await expect(record).toHaveAttribute("data-updated", refreshedAt);
  });
}

test("an invoice that starts while the deal is open offers Record installment on refresh", async (t) => {
  const invoice: { trigger: string; triggered_on: string | null; payments: never[] } = {
    trigger: "lease_signed",
    triggered_on: null,
    payments: [],
  };
  const { page } = await openDeal(
    t,
    1440,
    900,
    [],
    [],
    { invoice },
    {},
    { actor: () => "joe", respond: async () => undefined },
  );
  await expect(page.getByRole("heading", { name: "Contacts" })).toBeVisible();
  await openDetails(page);
  await expect(page.getByRole("heading", { name: "Invoice", exact: true })).toHaveCount(0);
  invoice.triggered_on = "2026-11-25";
  await page.evaluate((deal) => {
    document.dispatchEvent(new CustomEvent("doctorcre:deal-activity-saved", { detail: deal }));
  }, dealId);
  await expect(page.getByRole("heading", { name: "Invoice", exact: true })).toBeVisible();
  await expect(page.getByText("Record installment", { exact: true })).toBeVisible();
});

test("Overview saves gross, reloads the split and refreshes a competing edit", async (t) => {
  const commission = {
    gross: null,
    expected: "8000.00",
    closing_share: "0.75000",
    agent_share: "0.55000",
    base_version: 4,
  };
  const parts = [
    { kind: "closing_user", party_id: "a", name: "Joe Example", share: "0.4125", amount: "3300.00" },
    { kind: "partner", party_id: "b", name: "Dell Example", share: "0.25", amount: "2000.00" },
    { kind: "closing_brokerage", party_id: "c", name: "Example Realty", share: "0.3375", amount: "2700.00" },
  ];
  const attempts: Record<string, unknown>[] = [];
  const { page } = await openDeal(
    t,
    1280,
    800,
    [],
    [],
    { commission, commission_split: parts },
    {},
    {
      actor: () => "joe",
      async respond(request) {
        if (new URL(request.url).pathname !== `/api/engine/deals/${dealId}/commission` || request.method !== "POST")
          return;
        const body = await request.json();
        attempts.push(body);
        if (body.gross === "1") return Response.json({ rule: "commission_payments_within_gross" }, { status: 422 });
        if (attempts.length > 1) {
          Object.assign(commission, { gross: "8000.00", base_version: 6 });
          return Response.json({ error: "version_conflict" }, { status: 409 });
        }
        Object.assign(commission, { gross: body.gross, base_version: 5 });
        parts.forEach((part, index) => {
          part.amount = ["4125.00", "2500.00", "3375.00"][index] ?? "";
        });
        return Response.json({ ok: true, base_version: 5 });
      },
    },
  );
  const card = page.getByRole("region", { name: "Commission", exact: true });
  await expect(card).toContainText("$8,000.00 (estimate)");
  await card.getByRole("button", { name: "Edit" }).click();
  await card.getByLabel("Gross commission").fill("10000");
  await card.getByText("This deal only").click();
  await expect(card.getByLabel("Partner share")).toHaveValue("25");
  await expect(card.getByLabel("Brokerage share")).toHaveValue("45");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card).toContainText("$4,125.00");
  const { idempotency_key, ...saved } = attempts[0] ?? {};
  assert.match(String(idempotency_key), /^[a-f0-9-]{36}$/);
  assert.deepEqual(saved, { ...commission, gross: "10000", fee_rate: null, base_version: 4 });
  await page.reload();
  await expect(card).toContainText("$10,000.00 gross");
  await card.getByRole("button", { name: "Commission", exact: true }).click();
  await expect(card.getByRole("listitem")).toHaveText([
    "Joe41.25%$4,125.00",
    "Dell25%$2,500.00",
    "Example Realty33.75%$3,375.00",
  ]);
  await card.getByRole("button", { name: "Edit" }).click();
  await card.getByText("This deal only").click();
  await card.getByLabel("Gross commission").fill("1");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByRole("status")).toContainText("cover the recorded installments");
  await card.getByLabel("Gross commission").fill("9000");
  await card.getByLabel("Partner share").fill("");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card).toContainText("$8,000.00 gross");
  await expect(card.getByRole("status")).toContainText("changed");
  assert.equal(attempts[2]?.closing_share, null);
  assert.equal(attempts[2]?.base_version, 5);
  assert.equal(new Set(attempts.map((attempt) => attempt.idempotency_key)).size, 3);
});

test("Overview records a fee rate and edits outside shares", async (t) => {
  const party = {
    party_id: "00000000-0000-4000-8000-00000000c151",
    name: "Example Referral Team",
    role: "referring_agent",
  };
  const commission = {
    gross: null,
    expected: null,
    fee_rate: null,
    closing_share: null,
    agent_share: null,
    base_version: 4,
    shares: [],
  };
  const parts: { party_id: string; name: string; share: string; kind: string; amount: string }[] = [];
  const attempts: Record<string, unknown>[] = [];
  const { page } = await openDeal(
    t,
    1280,
    800,
    [],
    [],
    { commission, commission_split: parts, participants: [party] },
    {},
    {
      actor: () => "joe",
      async respond(request) {
        if (new URL(request.url).pathname !== `/api/engine/deals/${dealId}/commission` || request.method !== "POST")
          return;
        const body = await request.json();
        attempts.push(body);
        if (body.shares?.[0]?.share === "1.00000")
          return Response.json({ rule: "commission_shares_within_whole" }, { status: 422 });
        const shares = body.shares.map((share: { party_id: string; share: string; kind: string }) => ({
          ...share,
          id: "00000000-0000-4000-8000-00000000a151",
          name: party.name,
        }));
        const expected = body.expected ?? "8000.00";
        Object.assign(commission, { ...body, expected, shares, base_version: commission.base_version + 1 });
        parts.splice(
          0,
          parts.length,
          ...shares.map((share: (typeof parts)[number]) => ({
            ...share,
            amount: (Number(expected) * Number(share.share)).toFixed(2),
          })),
        );
        return Response.json({ ok: true, base_version: commission.base_version });
      },
    },
  );
  const card = page.getByRole("region", { name: "Commission", exact: true });
  const edit = () => card.getByRole("button", { name: "Edit commission" }).click();
  const save = () => card.getByRole("button", { name: "Save commission" }).click();
  const outside = card.getByRole("group", { name: "Outside shares" });
  await edit();
  await card.getByLabel("Fee rate").fill("4");
  await expect(card.getByLabel("Expected commission")).toHaveValue("");
  await outside.getByRole("button", { name: "Add outside share" }).click();
  await outside.getByLabel("Recipient").selectOption({ label: party.name });
  await outside.getByLabel("Share (% of gross)").fill("10");
  await save();
  await expect(card).toContainText("4% fee rate");
  await expect(card.getByRole("listitem")).toHaveText("Example Referral Team10%$800.00");
  assert.equal(attempts[0]?.expected, null);
  assert.deepEqual(attempts[0]?.shares, [{ party_id: party.party_id, kind: "referral", share: "0.10000" }]);

  await edit();
  await expect(outside.getByLabel("Recipient")).toHaveValue(party.party_id);
  await outside.getByLabel("Kind").selectOption("brokerage");
  await outside.getByLabel("Share (% of gross)").fill("100");
  await save();
  await expect(card.getByRole("status")).toHaveText("Outside shares cannot exceed 100% of gross.");
  await outside.getByLabel("Share (% of gross)").fill("5");
  await card.getByLabel("Expected commission").fill("6000");
  await save();
  await expect(card.getByRole("listitem")).toHaveText("Example Referral Team5%$300.00");
  assert.deepEqual(attempts[2]?.shares, [{ party_id: party.party_id, kind: "brokerage", share: "0.05000" }]);

  await edit();
  await outside.getByRole("button", { name: "Remove share" }).click();
  await save();
  await expect(card.getByRole("listitem")).toHaveCount(0);
  assert.deepEqual(attempts[3]?.shares, []);
});

test("Overview keeps the commission draft when a conflict reload fails until Refresh deal succeeds", async (t) => {
  const commission = { gross: "10000.00", expected: null, closing_share: null, agent_share: null, base_version: 4 };
  const versions: number[] = [];
  let unavailable = false;
  const { page } = await openDeal(
    t,
    1280,
    800,
    [],
    [],
    { commission },
    {},
    {
      actor: () => "joe",
      async respond(request) {
        const path = new URL(request.url).pathname;
        if (unavailable && path === `/api/engine/deals/${dealId}`) return new Response(null, { status: 503 });
        if (path !== `/api/engine/deals/${dealId}/commission` || request.method !== "POST") return;
        const body = await request.json();
        versions.push(body.base_version);
        if (versions.length === 1) {
          Object.assign(commission, { gross: "8000.00", base_version: 5 });
          unavailable = true;
          return Response.json({ error: "version_conflict" }, { status: 409 });
        }
        Object.assign(commission, { gross: body.gross, base_version: 6 });
        return Response.json({ ok: true, base_version: 6 });
      },
    },
  );
  const card = page.getByRole("region", { name: "Commission", exact: true });
  const gross = card.getByLabel("Gross commission");
  await card.getByRole("button", { name: "Edit" }).click();
  await gross.fill("9000");
  await card.getByText("This deal only").click();
  await card.getByLabel("Partner share").fill("22");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByRole("status")).toHaveText(
    "Commission changed. Reload failed. Open Edit details and select Refresh deal.",
  );
  await expect(gross).toHaveValue("9000");
  await expect(card.getByLabel("Partner share")).toHaveValue("22");
  unavailable = false;
  const details = await openDetails(page);
  await details.getByRole("button", { name: "Refresh deal" }).click();
  await details.getByRole("button", { name: "Close", exact: true }).click();
  await expect(card).toContainText("$8,000.00 gross");
  await expect(card.getByRole("status")).toContainText("Review the latest values");
  await expect(gross).toHaveCount(0);
  await card.getByRole("button", { name: "Edit" }).click();
  await expect(gross).toHaveValue("8000.00");
  await gross.fill("8500");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card).toContainText("$8,500.00 gross");
  assert.deepEqual(versions, [4, 5]);
});

test("Overview shows your take on a closed deal before its first installment", async (t) => {
  let take = "4125.00";
  const tracker = invoiceTrackerFixture("2026-11-25");
  const awaiting = tracker.entries.find((entry) => entry.commission_id === null);
  assert.ok(awaiting);
  const invoice = { trigger: "lease_signed", triggered_on: null, payments: [] };
  const { page } = await openDeal(
    t,
    1440,
    900,
    [],
    [],
    { phase: "closed", outcome: "won", closed_on: awaiting.closed_on, invoice },
    {},
    {
      actor: () => "joe",
      async respond(request) {
        if (new URL(request.url).pathname !== "/api/engine/invoices") return;
        return Response.json({
          ...tracker,
          entries: [{ ...awaiting, deal_id: dealId }],
          your_take_by_deal: { [dealId]: take },
        });
      },
    },
  );
  const details = await openDetails(page);
  await expect(details.getByText("Your take $4,125.00", { exact: true })).toBeVisible();
  take = "4300.00";
  await details.getByRole("button", { name: "Refresh deal" }).click();
  await expect(details.getByText("Your take $4,300.00", { exact: true })).toBeVisible();
  await details.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("tab", { name: "Plan" }).click();
  take = "4500.00";
  await page.getByRole("tab", { name: "Overview" }).click();
  await openDetails(page);
  await expect(details.getByText("Your take $4,500.00", { exact: true })).toBeVisible();
});

test("Overview records an installment and shows the Engine's pending split", async (t) => {
  const id = "00000000-0000-4000-8000-000000002141";
  let take: string | null = null;
  const payments: { id: string; sent_on: string; paid_on: null }[] = [];
  const invoice = { trigger: "lease_signed", triggered_on: "2026-11-25", payments };
  const attempts: Record<string, unknown>[] = [];
  const { page } = await openDeal(
    t,
    1440,
    779,
    [],
    [],
    { invoice },
    { theme: "dark" },
    {
      actor: () => "joe",
      async respond(request) {
        const path = new URL(request.url).pathname;
        if (path === `/api/engine/deals/${dealId}/commission-installments`) {
          attempts.push(await request.json());
          invoice.payments.push({ id, sent_on: "2026-11-25", paid_on: null });
          return Response.json({ ok: true, id, base_version: 21 });
        }
        if (path !== "/api/engine/invoices") return;
        return Response.json({
          schema_version: "invoice-tracker.v1",
          actor: "joe",
          observed_at: "2026-11-25T17:00:00Z",
          your_take_by_deal: { [dealId]: take },
          invoice_status_by_deal: invoice.payments.length
            ? {
                [dealId]: {
                  allocation: take ? "ready" : "pending",
                  allocation_label: take ? null : "split pending",
                  schedule: "unknown",
                  received: "none",
                  invoiced_on: "2026-11-25",
                },
              }
            : {},
          entries: invoice.payments.map(() => ({
            deal_id: dealId,
            commission_id: id,
            name: "Example Cedar Dental Relocation",
            owner: "joe",
            phase: "site_selection",
            lane: null,
            outcome: null,
            closed_on: null,
            invoiced_on: "2026-11-25",
            gross_amount: "1250",
            status: "invoiced",
            base_version: 21,
            commission_invoiced_on: "2026-11-25",
            received_on: null,
            due_on: null,
            as_of: "2026-11-25",
          })),
        });
      },
    },
  );
  await openDetails(page);
  await page.getByText("Record installment", { exact: true }).click({ timeout: 3000 });
  await page.getByLabel("Installment amount").fill("1250");
  await page.getByLabel("Invoice date (optional)").fill("2026-11-25");
  await page.getByRole("button", { name: "Save installment" }).click();
  await expect(page.getByText("Split pending", { exact: true })).toBeVisible();
  take = "4125.00";
  await page.reload();
  await openDetails(page);
  await expect(page.getByText("Your take $4,125.00", { exact: true })).toBeVisible();
  assert.equal(attempts.length, 1);
  const { idempotency_key, ...body } = attempts[0] ?? {};
  assert.match(String(idempotency_key), /^[a-f0-9-]{36}$/);
  assert.deepEqual(body, { amount: "1250", invoiced_on: "2026-11-25", due_on: null, base_version: null });
  assert.equal(await page.locator("html").evaluate((node) => node.scrollWidth - node.clientWidth), 0);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight),
    0,
  );
});

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
  [390, 844],
] as const) {
  test(`Deal reply rewrites in place and keeps the exact attachment at ${width}×${height}`, async (t) => {
    const activity_id = "00000000-0000-4000-8000-00000000e150";
    const draft_id = "00000000-0000-4000-8000-00000000e151";
    const document_id = "00000000-0000-4000-8000-00000000e152";
    const source = "Please confirm the timeline for the example suite.";
    const replyPath = `/api/engine/reply-drafts/${draft_id}`;
    const rewritePath = "/api/engine/doc/draft-rewrites";
    const attempts: { idempotency_key: string }[] = [];
    const writes: [string, unknown][] = [];
    let saved = { version: 7, subject: "Re: Example suite", body: "Original reply." };
    const lateResult = Promise.withResolvers<void>();
    const latePoll = Promise.withResolvers<void>();
    const { page } = await openDeal(
      t,
      width,
      height,
      [],
      fourDates(),
      {
        unanswered_email: { activity_id, draft_id, happened_at: "2026-11-21T02:30:00Z" },
        rejectNote: async () => undefined,
      },
      { touch: width === 390 },
      {
        actor: () => "joe",
        async respond(request) {
          const path = new URL(request.url).pathname;
          if (path === `/api/engine/deals/${dealId}/emails/${activity_id}`)
            return Response.json({ thread: [{ activity_id, subject: "Example suite", body: source }] });
          if (path === replyPath)
            return Response.json({
              draft_id,
              ...saved,
              status: "pending",
              to: "client@example.test",
              cc: "copy@example.test",
              source_activity: { activity_id, body: source },
              attachments: [{ document_id, name: "Example plan.pdf" }],
              managed_sender: { state: "ready" },
            });
          if (path === rewritePath) {
            const intent = await request.json();
            attempts.push(intent);
            return Response.json({ id: intent.idempotency_key }, { status: 202 });
          }
          if (path.startsWith(`${rewritePath}/`)) {
            if (attempts.length === 2) {
              latePoll.resolve();
              await lateResult.promise;
            }
            return Response.json({ state: "answered", subject: "Timeline", body: "Thursday works." });
          }
          if (path.startsWith(`${replyPath}/`)) {
            const payload = await request.json();
            writes.push([path, payload]);
            const editing = path.endsWith("/edit");
            if (editing) saved = { version: payload.version + 1, subject: payload.subject, body: payload.body };
            return Response.json({
              draft_id,
              version: editing ? saved.version : saved.version + 1,
              status: editing ? "pending" : "approved",
            });
          }
        },
      },
    );
    const open = () => page.getByRole("button", { name: "Review draft" }).click();
    await open();
    const dialog = page.getByRole("dialog", { name: "Email unanswered" });
    await expect(dialog.getByText(source)).toBeVisible();
    await expect(dialog.getByText(/Example plan.pdf/)).toBeVisible();
    await dialog.getByRole("button", { name: "Edit", exact: true }).click();
    await dialog.getByLabel("Subject", { exact: true }).fill("My unsaved subject");
    await dialog.getByLabel("Reply", { exact: true }).fill("My unsaved body");
    const instruction = dialog.getByLabel("Ask Doc to rewrite");
    await instruction.fill("Make this shorter");
    await instruction.press("Enter");
    await expect(dialog.getByLabel("Reply", { exact: true })).toHaveValue("Thursday works.");
    assert.partialDeepStrictEqual(attempts[0], {
      target: { kind: "reply", draft_id, version: 7 },
      subject: "My unsaved subject",
      body: "My unsaved body",
      instruction: "Make this shorter",
    });
    assert.equal(writes.length, 0);
    await page.screenshot({ path: `${shots}/reply-steering-${width}x${height}.png` });
    await dialog.getByRole("button", { name: "Save draft" }).click();
    await expect(dialog.getByText("Draft saved.")).toBeVisible();

    await instruction.fill("Try a warmer tone");
    await instruction.press("Enter");
    await latePoll.promise;
    const failed = page.waitForEvent("requestfailed", (request) => request.url().includes(`${rewritePath}/`));
    await page.evaluate((otherDeal) => {
      const url = new URL(location.href);
      url.searchParams.set("deal", otherDeal);
      history.pushState({ doctorcreDealWorkspace: true }, "", url);
      dispatchEvent(new PopStateEvent("popstate"));
    }, otherDealId);
    try {
      await expect(dialog).toHaveCount(0);
      await failed;
    } finally {
      lateResult.resolve();
    }
    assert.partialDeepStrictEqual(attempts[1], { target: { kind: "reply", draft_id, version: 8 } });
    assert.deepEqual(
      writes.map(([path]) => path),
      [`${replyPath}/edit`],
    );
    await page.goBack();
    await open();
    await expect(dialog.getByText("Thursday works.")).toBeVisible();
    await dialog.getByRole("button", { name: "Send", exact: true }).click();
    await expect(dialog.getByText("Reply submitted. Delivery is pending.")).toBeVisible();
    assert.partialDeepStrictEqual(writes[1], [
      `${replyPath}/submission`,
      {
        version: 8,
        body: "Thursday works.",
        cc: "copy@example.test",
        document_ids: [document_id],
      },
    ]);
  });
}

const samplePng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

for (const [width, height, theme] of [
  [1440, 900, "dark"],
  [1440, 900, "light"],
  [390, 844, "dark"],
] as const) {
  test(`Deal Overview opens full tour-packet property sheet and dismisses cleanly at ${width}x${height} (${theme})`, async (t) => {
    const plazaId = "00000000-0000-4000-8000-00000000f701";
    const bareId = "00000000-0000-4000-8000-00000000f702";
    const tourId = "00000000-0000-4000-8000-00000000f710";
    const { page } = await openDeal(
      t,
      width,
      height,
      [],
      fourDates(),
      {
        properties: [
          {
            id: plazaId,
            name: "Example Medical Plaza",
            address: "100 Example Parkway, Austin, TX",
            building_type: "Medical Office",
            building_class: "A",
            year_built: 2018,
            stories: 3,
            latitude: 30.267153,
            longitude: -97.743057,
            has_photo: true,
            toured: true,
            toured_at: "2026-11-20T16:30:00.000Z",
            last_tour_id: tourId,
            suites: [
              { label: "Suite 105", floor: 1, area_sf: 1800, area_basis: "usable", condition: "Shell" },
              { label: "Suite 210", floor: 2, area_sf: 2450.5, area_basis: "rentable", condition: "2nd gen dental" },
            ],
            contacts: [
              {
                party_id: "00000000-0000-4000-8000-00000000f720",
                name: "Example Listing Agent",
                kind: "listing_agent",
                source: "CoStar",
                email: "agent@example.test",
                phone: "+12025550110 x7",
              },
              {
                party_id: "00000000-0000-4000-8000-00000000f721",
                name: "Example Landlord Rep",
                kind: "landlord_rep",
                source: "CREXi",
                email: "rep@example.test",
                phone: null,
              },
            ],
            website_facts: { size_sf: 2450, rate: "$34/SF NNN" },
            tour_plan_notes: {
              tour_id: tourId,
              planned_on: "2026-11-20",
              planned_start_time: "10:30",
              notes: "Lockbox 4421 on east entry\nCheck Suite 210 plumbing",
            },
            tour_feedback: ["Easy surface parking near east entrance."],
            notes: ["Lobby needs wider entry doors."],
            lease_terms: {
              version: 1,
              executed_on: "2026-11-18",
              rent_per_sf_yr: 32,
              nnn_per_sf_yr: 11.5,
              term_months: 120,
              ti_per_sf: 50,
              free_rent_months: 3,
              escalation_pct: 3,
              expense_structure: "NNN",
              other_terms: "Two 5-year renewal options.",
            },
          },
          {
            id: bareId,
            name: null,
            address: "200 Example Lane, Austin, TX",
            has_photo: false,
            toured: false,
            toured_at: null,
            suites: [],
            contacts: [],
            website_facts: null,
            tour_plan_notes: null,
            tour_feedback: [],
            notes: [],
            lease_terms: null,
          },
        ],
        offers: [
          {
            id: "00000000-0000-4000-8000-00000000f730",
            property_id: plazaId,
            round: 2,
            status: "countered",
            from_party_name: "Example Listing Agent",
            from_role_label: "Listing agent",
            offered_at: "2026-11-22T15:00:00.000Z",
            rent_per_sf_yr: 34,
            nnn_per_sf_yr: 12,
            term_months: 120,
            ti_per_sf: 55,
            free_rent_months: 4,
            other_terms: "Dental exclusivity included.",
          },
        ],
      },
      { theme, touch: width === 390 },
      {
        actor: () => "joe",
        async respond(request) {
          const path = new URL(request.url).pathname;
          if (path === `/api/engine/deals/${dealId}/client-website/photos/${plazaId}`) {
            return new Response(samplePng, { headers: { "content-type": "image/png" } });
          }
          if (path === `/api/engine/deals/${dealId}/tours/${tourId}/debrief`) {
            return Response.json({
              stops: [
                {
                  property_id: plazaId,
                  notes: [{ note: "Strong corner visibility." }, { note: "Lobby needs wider entry doors." }],
                  reactions: [
                    {
                      respondent: "Dr. Example",
                      reaction: "love",
                      note: "Great patient drop-off",
                      tags: ["Parking", "Natural light"],
                    },
                  ],
                },
              ],
            });
          }
        },
      },
    );

    const plazaButton = page.getByRole("button", { name: /Example Medical Plaza/ });
    await plazaButton.scrollIntoViewIfNeeded();
    await plazaButton.click();

    const dialog = page.getByRole("dialog", { name: "Example Medical Plaza" });
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`property=${plazaId}`));

    const dialogBox = await box(dialog);
    if (width >= 1024) {
      assert.ok(dialogBox.width >= 960, `desktop property sheet expands near full width (${dialogBox.width}px)`);
      assert.ok(dialogBox.height >= 640, `desktop property sheet expands vertically (${dialogBox.height}px)`);
    } else {
      assert.ok(dialogBox.width >= width - 2 && dialogBox.height >= height - 2, "mobile property sheet fills viewport");
    }

    await expect(dialog.locator("img.dps-photo")).toHaveJSProperty("naturalWidth", 1);
    for (const expected of [
      "100 Example Parkway, Austin, TX",
      "Medical Office",
      "2,450 SF",
      "$34/SF NNN",
      "Example Listing Agent",
      "CoStar",
      "CREXi",
      "Suite 210",
      "2nd gen dental",
      "10:30 AM",
      "Lockbox 4421 on east entry",
      "Strong corner visibility.",
      "Dr. Example",
      "Great patient drop-off",
      "Current lease",
      "Dental exclusivity included.",
      "Lobby needs wider entry doors.",
    ]) {
      await expect(dialog.getByText(expected, { exact: false }).first()).toBeVisible();
    }
    await expect(dialog.locator('a[href="mailto:agent@example.test"]')).toBeVisible();
    await expect(dialog.locator('a[href="tel:+12025550110;ext=7"]')).toHaveText("(202) 555-0110 x7");
    await expect(dialog.getByRole("link", { name: "Open in Maps" })).toHaveAttribute(
      "href",
      "https://www.google.com/maps/search/?api=1&query=30.267153,-97.743057",
    );

    await expect(dialog.getByText("100 Example Parkway, Austin, TX", { exact: true })).toHaveCount(1);
    await expect(dialog.getByText("Toured Nov 20, 2026", { exact: true })).toHaveCount(1);
    await expect(dialog.getByText("Round 2 · Countered", { exact: true })).toHaveCount(1);
    assert.deepEqual(
      await dialog.locator(".dps-specs dt").allTextContents(),
      ["Building type", "Class", "Year built", "Stories", "Published size", "Asking rate", "Suites"],
      "key specifications do not duplicate toured date or offer status pills",
    );

    assert.equal(
      await dialog.locator(".dps-body").evaluate((node) => node.scrollWidth - node.clientWidth),
      0,
      "no horizontal overflow inside property sheet",
    );

    await page.screenshot({ path: `${shots}/property-sheet-${width}-${theme}.png` });

    // Dismiss via X Close button returns to Deal Overview with ?property= removed.
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL((url) => !url.searchParams.has("property"));

    // Re-open and dismiss via Escape.
    await plazaButton.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL((url) => !url.searchParams.has("property"));

    // Open bare property without photo/suites/contacts/offers to verify honest empty states.
    const bareButton = page.getByRole("button", { name: /200 Example Lane/ });
    await bareButton.scrollIntoViewIfNeeded();
    await bareButton.click();
    const bareDialog = page.getByRole("dialog", { name: "200 Example Lane, Austin, TX" });
    await expect(bareDialog).toBeVisible();
    await expect(bareDialog.locator("img")).toHaveCount(0);
    await expect(bareDialog.locator(".dps-hero")).toHaveAttribute("data-no-photo", "true");
    await expect(bareDialog.getByText("200 Example Lane, Austin, TX", { exact: true })).toHaveCount(1);
    await expect(bareDialog.getByText("Not toured yet", { exact: true })).toHaveCount(1);
    await expect(bareDialog.getByText("No offer yet", { exact: true })).toHaveCount(1);
    await expect(bareDialog.getByText("No published photo", { exact: true })).toBeVisible();
    await expect(bareDialog.getByText("No building specifications recorded.", { exact: true })).toBeVisible();
    await expect(bareDialog.getByText("No listing contacts recorded.", { exact: true })).toBeVisible();
    await page.screenshot({ path: `${shots}/property-sheet-no-photo-${width}-${theme}.png` });
    if (width >= 1024) {
      // Clicking the backdrop closes the dialog cleanly on desktop.
      await page.mouse.click(8, 8);
    } else {
      await bareDialog.getByRole("button", { name: "Close", exact: true }).click();
    }
    await expect(bareDialog).toBeHidden();
    await expect(page).toHaveURL((url) => !url.searchParams.has("property"));
  });
}
