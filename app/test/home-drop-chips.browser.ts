import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after, before, type TestContext } from "node:test";
import { buildArtifact } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer } from "./fixture-probe.ts";

let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
before(async () => {
  const outDir = temporaryDirectory("home-drop-chips-");
  await buildArtifact({ root: process.cwd(), outDir });
  server = await ownedFixtureServer({ root: join(outDir, "site") });
});
after(() => server?.close());

const today = "2026-11-26";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const stepCard = (n: number, title: string) => {
  const dealId = n === 1 ? id(99) : id(9000 + n);
  return {
    item_id: `next_action:${id(n)}`,
    card_id: `next_action:${id(n)}`,
    source_type: "next_action",
    source_id: id(n),
    source_version: "1",
    base_version: "1:0:inbox",
    source_state: "needs_attention",
    title,
    why: "Sample practice asked for an update",
    primary_action: "Mark done",
    activity_at: "2026-11-25T15:00:00.000Z",
    completed_at: null,
    due_on: today,
    hold_until: null,
    snoozed_until: null,
    disposition: "inbox",
    section: "inbox",
    unseen: false,
    context_label: "Example Dental",
    open_url: `/deals?deal=${dealId}&focus=next-step&step=${id(n)}`,
    deal_id: dealId,
    kind_label: "Task",
    action_id: id(n),
    action_version: 1,
    merged_source_ids: [id(n)],
    waiting_version: 0,
    waiting_on: null,
    source_activity: null,
    undo_completion: false,
    returns_at: null,
    waiting_reason: null,
    days_late: null,
    late_label: null,
    tile: "reminders",
  };
};

const filingCard = (n: number, title: string, suggestionKind = "file_to_deal") => ({
  item_id: `suggestion:${id(n)}`,
  card_id: `email:${id(n)}`,
  source_type: "email_proposal",
  source_id: id(n),
  source_version: "1",
  base_version: "1:0:inbox",
  source_state: "needs_attention",
  title,
  why: "Mentions the sample lease renewal",
  primary_action: "Review filing",
  activity_at: "2026-11-25T15:30:00.000Z",
  completed_at: null,
  due_on: null,
  hold_until: null,
  snoozed_until: null,
  disposition: "inbox",
  section: "inbox",
  unseen: false,
  context_label: "Maya Example",
  open_url: null,
  deal_id: null,
  kind_label: "Suggestion",
  action_id: null,
  action_version: null,
  merged_source_ids: [id(n)],
  suggestions: [
    { id: id(n), kind: suggestionKind, activity_kind: "email", activity_id: id(90), routing_revision: "0" },
  ],
  waiting_version: 0,
  waiting_on: null,
  source_activity: null,
  undo_completion: false,
  returns_at: null,
  waiting_reason: null,
  days_late: null,
  late_label: null,
  tile: "inbox",
});

const draftCard = (draftId: number, proposalId: number, title: string) => ({
  item_id: `reply_draft:${id(draftId)}`,
  card_id: `reply_draft:${id(draftId)}`,
  source_type: "email_proposal",
  source_id: id(draftId),
  source_version: "3",
  base_version: "3:0:inbox",
  source_state: "needs_attention",
  title,
  why: "Reply ready to review",
  primary_action: "Open",
  activity_at: "2026-11-25T16:00:00.000Z",
  completed_at: null,
  due_on: null,
  hold_until: null,
  snoozed_until: null,
  disposition: "inbox",
  section: "inbox",
  unseen: false,
  context_label: "Sam Example",
  open_url: null,
  deal_id: null,
  kind_label: "Reply draft",
  action_id: null,
  action_version: null,
  merged_source_ids: [id(draftId), id(proposalId)],
  reply_draft_id: id(draftId),
  reply_draft_status: "pending",
  suggestions: [
    { id: id(proposalId), kind: "phase_move", activity_kind: "email", activity_id: id(91), routing_revision: "0" },
  ],
  waiting_version: 0,
  waiting_on: null,
  source_activity: null,
  undo_completion: false,
  returns_at: null,
  waiting_reason: null,
  days_late: null,
  late_label: null,
  tile: "inbox",
});

const group = (items: unknown[]) => ({ count: items.length, items });

async function openDropHome(
  t: TestContext,
  options: {
    width?: number;
    height?: number;
    reasonsByCategory?: Record<string, string[] | "fail">;
    holdCategories?: readonly string[];
    extraInbox?: readonly (Omit<ReturnType<typeof filingCard>, "source_activity"> & {
      source_activity: object | null;
      display_deal?: object;
    })[];
    dropOutcome?: "lost" | "stale" | "refresh unavailable";
    threadBody?: string;
    reviewSender?: string;
    holdReview?: boolean;
  } = {},
) {
  const {
    width = 1440,
    height = 900,
    reasonsByCategory = {
      next_step: [
        "Client paused",
        "Already handled",
        "Not needed",
        "Duplicate",
        "Not ours to do",
        "Sixth reason hidden",
      ],
      filing: ["Not about a deal", "Not business", "Spam", "Already filed"],
      reply_draft: ["Already replied", "No reply needed", "Replying myself"],
      phase_move: ["Phase is right", "Too early", "Already moved"],
    },
    holdCategories = [],
    extraInbox = [],
    dropOutcome,
    threadBody = "Can you share the updated plan?",
    reviewSender,
    holdReview = false,
  } = options;
  const sender = reviewSender ? { sender: reviewSender } : {};
  const held = new Map<string, { promise: Promise<void>; release(): void }>();
  for (const category of holdReview ? [...holdCategories, "review"] : holdCategories) {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    held.set(category, { promise, release });
  }
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height }, timezoneId: "America/Chicago" });
  await page.clock.setFixedTime(new Date("2026-11-26T16:00:00Z"));
  await page.addInitScript(() =>
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  await page.route(
    (url) => url.pathname === "/" && url.searchParams.get("mode") === "live",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace("<html ", "<html data-home-today-from-engine ");
      await route.fulfill({ response, body });
    },
  );

  const reminders = [stepCard(1, "Call the sample landlord"), stepCard(2, "Send the sample floor plan")];
  const inbox = [
    filingCard(11, "Choose the deal for Maya's email"),
    draftCard(12, 13, "Send your reply to Sam Example"),
    ...extraInbox,
  ];
  const requests: Record<string, unknown>[] = [];
  let saved = false;
  await page.route("**/api/engine/home/cards/drop", async (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    if (dropOutcome === "stale" && requests.length === 1)
      return route.fulfill({ status: 409, json: { error: "version_conflict" } });
    const index = inbox.findIndex((row) => row.item_id === body.item_id);
    if (index >= 0) inbox.splice(index, 1);
    saved = true;
    if (dropOutcome === "lost" && requests.length === 1) return route.abort("connectionreset");
    return route.fulfill({
      json: {
        ok: true,
        card_id: body.card_id,
        item_id: body.item_id,
        dropped: { draft_id: body.draft?.id ?? null, proposal_ids: body.proposals.map(({ id }: { id: string }) => id) },
      },
    });
  });
  const reasonReads: string[] = [];
  const writes: Array<{ name: string; args: Record<string, unknown> }> = [];

  await page.route("**/api/engine/home/drop-reasons*", async (route) => {
    const category = new URL(route.request().url()).searchParams.get("category") ?? "";
    reasonReads.push(category);
    const gate = held.get(category);
    if (gate) await gate.promise;
    const configured = reasonsByCategory[category];
    if (configured === "fail") return route.fulfill({ status: 500, json: { error: "unavailable" } });
    return route.fulfill({ json: { category, reasons: configured ?? [] } });
  });
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
    saved && dropOutcome === "refresh unavailable"
      ? route.fulfill({ status: 503, json: { error: "unavailable" } })
      : route.fulfill({
          json: {
            ok: true,
            schema_version: "home-inbox.v6",
            home_mark_drop: true,
            home_proposal_drop: true,
            reminders: group(reminders),
            inbox: group(inbox),
            waiting: group([]),
          },
        }),
  );
  await page.route("**/api/engine/home/today", (route) =>
    route.fulfill({
      json: { ok: true, schema_version: "home-today.v1", today, viewer: null, meetings: { state: "empty", items: [] } },
    }),
  );
  await page.route("**/api/engine/weekly-reviews?*", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({ json: { schema_version: "calendar-critical-dates.v1", critical_dates: [] } }),
  );
  await page.route("**/mcp", async (route) => {
    const call = route.request().postDataJSON();
    const { name, arguments: args } = call.params;
    let payload: unknown = {};
    if (name === "read-home-inbox-v5") {
      payload = {
        ok: true,
        schema_version: "home-inbox.v5",
        engine_marks: true,
        home_mark_drop: true,
        home_proposal_drop: true,
        truncated: false,
        limit: 1000,
        working_collapsed: true,
        items: [...reminders, ...inbox],
      };
    } else if (name === "end-engine-home-step") {
      writes.push({ name, args });
      const index = reminders.findIndex((row) => row.action_id === args.id);
      if (index >= 0) reminders.splice(index, 1);
      payload = { next_step_id: args.id, status: "cancelled", change_id: 2 };
    } else if (name === "decide-engine-home-proposal") {
      writes.push({ name, args });
      const index = inbox.findIndex((row) => row.source_id === args.id);
      if (index >= 0) inbox.splice(index, 1);
      for (const row of inbox) {
        if ("suggestions" in row && Array.isArray(row.suggestions)) {
          row.suggestions = row.suggestions.filter((entry) => entry.id !== args.id);
        }
      }
      payload = { proposal_id: args.id, status: "dismissed" };
    } else if (name === "read-engine-home-draft") {
      payload = {
        managed_sender: { state: "ready", sender: "reply@example.test" },
        draft_id: id(12),
        subject: "Re: Sample tour",
        body: "Thanks, we will send the updated plan.",
        version: 3,
        status: "pending",
        to: "sam@example.test",
        cc: "partner@example.test",
        attachments: [],
        source_activity: { id: id(91), subject: "Sample tour", ...sender },
        thread: [
          {
            activity_id: id(91),
            happened_at: "2026-11-25T15:00:00Z",
            sender_name: "Sam Example",
            body: threadBody,
            folded: null,
          },
        ],
      };
    } else if (name === "read-engine-home-proposal") {
      await held.get("review")?.promise;
      payload = {
        proposal_id: args.id,
        kind: args.id === id(13) ? "phase_move" : args.id === id(14) ? "next_step_done" : "file_to_deal",
        target_name: "Example Dental",
        to_phase: "Legal",
        evidence: "Landlord sent the lease draft.",
        source_activity: { kind: "email", id: id(91), subject: "Sample tour", ...sender },
        thread: [],
      };
    } else if (name === "dismiss-engine-home-draft") {
      writes.push({ name, args });
      const index = inbox.findIndex((row) => row.source_id === args.id);
      if (index >= 0) inbox.splice(index, 1);
      payload = { draft_id: args.id, status: "dismissed", version: 4 };
    } else if (name === "deal-room-board") {
      payload = { board_from_engine: true, deals: [] };
    } else if (name === "lead-board") {
      payload = { schema_version: "lead-workspace.v1", generated_at: "2026-11-26T15:00:00Z", leads: [] };
    } else {
      payload = { schema_version: "quiet-follow-ups.v1", proposals: [], sent: false, tasks_created: false };
    }
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });

  await page.goto(`${server.origin}/?mode=live`);
  await page.getByRole("region", { name: "Your Moves", exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector(".home-placeholder"));
  return {
    page,
    reasonReads,
    writes,
    requests,
    release: (category: string) => held.get(category)?.release(),
  };
}

test("Home combines stable presets with distinct learned reasons and saves a typed step from a chip", async (t) => {
  const { page, reasonReads, writes } = await openDropHome(t);
  const queue = page.getByRole("region", { name: "Your Moves", exact: true });
  const pane = page.getByRole("region", { name: "Selected move" });
  const first = queue.getByRole("button", { name: "Call the sample landlord" });
  await first.click();
  const chips = pane.getByRole("group", { name: "Drop reasons" });
  await chips.getByRole("button", { name: "Client paused", exact: true }).waitFor();
  assert.deepEqual(await chips.getByRole("button").allTextContents(), [
    "Already handled",
    "Not needed",
    "Client paused",
    "Duplicate",
    "Not ours to do",
    "Other…",
  ]);
  const bounds = await chips.getByRole("button").first().boundingBox();
  assert.ok(bounds && bounds.height >= 28);
  await chips.getByRole("button", { name: "Client paused", exact: true }).click();
  await first.waitFor({ state: "detached" });
  assert.equal(writes[0]?.name, "end-engine-home-step");
  assert.equal(writes[0]?.args.reason, "Client paused");

  const second = queue.getByRole("button", { name: "Send the sample floor plan" });
  await second.click();
  await chips.getByRole("button", { name: "Other…", exact: true }).click();
  const input = pane.getByRole("textbox", { name: "Reason for dropping" });
  await input.fill("Site was leased");
  await pane.getByRole("button", { name: "Drop card", exact: true }).click();
  await second.waitFor({ state: "detached" });
  assert.equal(writes[1]?.args.reason, "Site was leased");
  assert.equal(reasonReads.filter((category) => category === "next_step").length, 1);
});

test("Custom reasons stay inline, cancel with Escape and retain text after a stale drop", async (t) => {
  const { page, requests } = await openDropHome(t, {
    reasonsByCategory: { filing: "fail" },
    dropOutcome: "stale",
  });
  const row = page.locator(`[data-inbox-row="suggestion:${id(11)}"] .home-move-row`);
  await row.click();
  const pane = page.getByRole("region", { name: "Selected move" });
  const other = pane.getByRole("button", { name: "Other…", exact: true });
  const field = pane.getByRole("textbox", { name: "Reason for dropping" });
  await pane.getByRole("button", { name: "Not a deal / Don’t file", exact: true }).waitFor();
  await other.click();
  await field.fill("Wrong draft");
  await field.press("Escape");
  await field.waitFor({ state: "detached" });
  assert.equal(await other.evaluate((button) => button === document.activeElement), true);
  await other.click();
  assert.equal(await field.inputValue(), "");
  assert.equal(await field.getAttribute("maxlength"), "500");
  await field.fill("Client already filed the original.");
  const refused = page.waitForResponse((response) => response.url().endsWith("/cards/drop"));
  await pane.getByRole("button", { name: "Drop card", exact: true }).click();
  assert.equal((await refused).status(), 409);
  await row.waitFor();
  assert.equal(await field.inputValue(), "Client already filed the original.");
  await pane.getByRole("button", { name: "Drop card", exact: true }).click();
  await row.waitFor({ state: "detached" });
  assert.equal(requests.length, 2);
  assert.equal(requests[1]?.reason, "Client already filed the original.");
  assert.notEqual(requests[0]?.idempotency_key, requests[1]?.idempotency_key);
  assert.equal(await page.getByRole("dialog", { name: "Drop with a reason" }).count(), 0);
});

test("An unknown drop checks the original intent and stays in the active Email filter", async (t) => {
  const { page, requests } = await openDropHome(t, { dropOutcome: "lost" });
  await page.getByRole("button", { name: /^Email \d+$/ }).click();
  const row = page.locator(`[data-inbox-row="suggestion:${id(11)}"] .home-move-row`);
  await row.click();
  const pane = page.getByRole("region", { name: "Selected move" });
  await pane.getByRole("button", { name: "Already handled", exact: true }).click();
  await page.getByRole("button", { name: "Check outcome", exact: true }).click();
  await row.waitFor({ state: "detached" });
  assert.deepEqual(requests[1], requests[0]);
  await pane.getByRole("button", { name: "Send reply", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: /^Email \d+$/ }).getAttribute("aria-pressed"), "true");
});

test("A confirmed drop retires the row even when its dashboard refresh fails", async (t) => {
  const { page, requests } = await openDropHome(t, { dropOutcome: "refresh unavailable" });
  const row = page.locator(`[data-inbox-row="suggestion:${id(11)}"] .home-move-row`);
  await row.click();
  await page
    .getByRole("region", { name: "Selected move" })
    .getByRole("button", { name: "Drop card", exact: true })
    .click();
  await row.waitFor({ state: "detached" });
  await page.getByText("Saved. Refresh unavailable.", { exact: true }).waitFor();
  assert.equal(requests.length, 1);
});

test("a reply bundle has one reasonless Drop card even when learned reasons are unavailable", async (t) => {
  const { page } = await openDropHome(t, { reasonsByCategory: { reply_draft: "fail" } });
  const writes: unknown[] = [];
  const saved = Promise.withResolvers<void>();
  const observed = Promise.withResolvers<void>();
  await page.route("**/api/engine/home/cards/drop", async (route) => {
    const request = route.request().postDataJSON();
    writes.push(request);
    observed.resolve();
    await saved.promise;
    await route.fulfill({
      json: {
        ok: true,
        card_id: request.card_id,
        item_id: request.item_id,
        dropped: { draft_id: id(12), proposal_ids: [id(13)] },
      },
    });
  });
  t.after(() => saved.resolve());
  await page.getByRole("button", { name: "Send your reply to Sam Example" }).click();
  const pane = page.getByRole("region", { name: "Selected move" });
  await pane.getByRole("button", { name: "Send reply", exact: true }).waitFor();
  assert.equal(await pane.getByRole("button", { name: "Drop card", exact: true }).count(), 1);
  assert.equal(await pane.getByRole("button", { name: "Drop", exact: true }).count(), 0);
  assert.equal(await pane.getByRole("button", { name: "Open item", exact: true }).count(), 0);
  await pane.getByRole("button", { name: "Already handled", exact: true }).waitFor();
  const request = page.waitForRequest("**/api/engine/home/cards/drop");
  await pane.getByRole("button", { name: "Drop card", exact: true }).dblclick();
  assert.equal("reason" in (await request).postDataJSON(), false);
  await observed.promise;
  assert.equal(writes.length, 1);
  assert.equal(await pane.getByRole("button", { name: "Send reply", exact: true }).isDisabled(), true);
  assert.equal(await page.getByRole("dialog", { name: "Drop with a reason" }).count(), 0);
  saved.resolve();
});

const vendorMail = {
  ...filingCard(21, "Choose the deal for the vendor's email"),
  source_activity: { kind: "email", id: id(92), sender: "casey@vendor.example.test", subject: "Sample quote" },
  display_deal: { id: id(98), name: "Example Dental" },
};

test("Not mine drops the card and saves the chosen rule in one tap", async (t) => {
  const { page, requests } = await openDropHome(t, { extraInbox: [vendorMail] });
  const pane = page.getByRole("region", { name: "Selected move" });
  const notMine = pane.getByRole("button", { name: "Not mine, remember this" });
  await page.locator(`[data-inbox-row="suggestion:${id(11)}"] .home-move-row`).click();
  await pane.getByRole("button", { name: "Drop card", exact: true }).waitFor();
  assert.equal(await notMine.count(), 0, "a card without a sender or deal offers nothing to remember");

  const row = page.locator(`[data-inbox-row="suggestion:${id(21)}"] .home-move-row`);
  await row.click();
  const scope = pane.getByRole("combobox", { name: "Remember" });
  assert.deepEqual(await scope.locator("option").allTextContents(), [
    "Mail from casey@vendor.example.test",
    "Anyone at vendor.example.test",
    "Deal: Example Dental",
  ]);
  await scope.selectOption({ label: "Anyone at vendor.example.test" });
  assert.equal(requests.length, 0, "choosing what to remember saves nothing");
  await notMine.click();
  await row.waitFor({ state: "detached" });
  assert.deepEqual(requests.at(-1)?.remember, { scope: "sender_domain", match_value: "vendor.example.test" });
  assert.equal(requests.at(-1)?.reason, "Not mine");
});

test("Not mine offers the sender from the opened review when the dashboard row has none", async (t) => {
  const { page, requests } = await openDropHome(t, { reviewSender: "Casey@Vendor.example.test" });
  const pane = page.getByRole("region", { name: "Selected move" });
  const notMine = pane.getByRole("button", { name: "Not mine, remember this" });
  const scope = pane.getByRole("combobox", { name: "Remember" });
  const senderChoices = ["Mail from casey@vendor.example.test", "Anyone at vendor.example.test"];

  await page.locator(`[data-inbox-row="reply_draft:${id(12)}"] .home-move-row`).click();
  await scope.waitFor();
  assert.deepEqual(await scope.locator("option").allTextContents(), senderChoices);

  const filing = page.locator(`[data-inbox-row="suggestion:${id(11)}"] .home-move-row`);
  await filing.click();
  await scope.waitFor();
  assert.deepEqual(await scope.locator("option").allTextContents(), senderChoices);
  await notMine.click();
  await filing.waitFor({ state: "detached" });
  assert.deepEqual(requests.at(-1)?.remember, { scope: "sender_email", match_value: "casey@vendor.example.test" });
});

test("Not mine keeps the shown deal when the opened review adds the sender later", async (t) => {
  const dealMail = { ...filingCard(22, "Choose the deal for the dental email"), display_deal: vendorMail.display_deal };
  const { page, requests, release } = await openDropHome(t, {
    extraInbox: [dealMail],
    reviewSender: "casey@vendor.example.test",
    holdReview: true,
  });
  const pane = page.getByRole("region", { name: "Selected move" });
  const scope = pane.getByRole("combobox", { name: "Remember" });
  const filing = page.locator(`[data-inbox-row="suggestion:${id(22)}"] .home-move-row`);
  await filing.click();
  await pane.getByText("Deal: Example Dental", { exact: true }).waitFor();
  assert.equal(await scope.count(), 0, "the deal is the only choice before the review arrives");

  release("review");
  await scope.waitFor();
  assert.equal(await scope.locator("option:checked").textContent(), "Deal: Example Dental");
  await pane.getByRole("button", { name: "Not mine, remember this" }).click();
  await filing.waitFor({ state: "detached" });
  assert.deepEqual(requests.at(-1)?.remember, { scope: "deal", match_value: id(98), label: "Example Dental" });
});

test("Not mine is one tap on a member of a grouped deal row", async (t) => {
  const dental = vendorMail.display_deal;
  const members = [
    { ...filingCard(23, "Choose the deal for the lease email"), display_deal: dental },
    { ...filingCard(24, "Choose the deal for the plan email"), display_deal: dental },
  ];
  const { page, requests } = await openDropHome(t, { extraInbox: members });
  const group = page.locator(`[data-move-group="deal:${dental.id}"]`);
  assert.equal(await group.getAttribute("data-group-count"), "2");
  await group.locator(".home-move-row").click();
  const pane = page.getByRole("region", { name: "Selected move" });
  await pane.getByText("Deal: Example Dental", { exact: true }).waitFor();
  await pane.getByRole("button", { name: "Not mine, remember this" }).click();
  await group.waitFor({ state: "detached" });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0]?.remember, { scope: "deal", match_value: dental.id, label: "Example Dental" });
});

test("Not mine drops a filing card with its rule instead of only declining the filing", async (t) => {
  const { page, requests, writes } = await openDropHome(t, { extraInbox: [vendorMail] });
  const pane = page.getByRole("region", { name: "Selected move" });
  const filing = page.locator(`[data-inbox-row="suggestion:${id(21)}"] .home-move-row`);
  await filing.click();
  await pane.getByRole("button", { name: "Not mine, remember this" }).click();
  await filing.waitFor({ state: "detached" });
  assert.deepEqual(
    writes.map(({ name }) => name),
    [],
    "the filing is not declined separately",
  );
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0]?.remember, { scope: "sender_email", match_value: "casey@vendor.example.test" });
  assert.equal(requests[0]?.reason, "Not mine");
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`a long email scrolls clear of the pinned reply actions at ${width}px`, async (t) => {
    const threadBody = Array.from({ length: 14 }, (_, n) => `Sample paragraph ${n} about the floor plan.`).join("\n\n");
    const { page } = await openDropHome(t, { width, height, threadBody });
    await page.getByRole("button", { name: "Send your reply to Sam Example" }).click();
    const pane = page.getByRole("region", { name: "Selected move" });
    await pane.getByRole("group", { name: "Drop reasons" }).waitFor();
    await pane.getByText("Sample paragraph 13 about the floor plan.").waitFor();
    const gap = await page.evaluate((phone) => {
      const host = document.querySelector<HTMLElement>(phone ? "dialog[open]" : ".home-focus");
      const scroller = phone ? host?.querySelector<HTMLElement>(".v2-pane-body") : host;
      const bar = host?.querySelector(".v2-pane-actions");
      if (!host || !scroller || !bar) return null;
      scroller.scrollTo(0, 400);
      const edge = phone
        ? host.getBoundingClientRect().bottom - host.clientTop
        : scroller.getBoundingClientRect().top + scroller.clientTop + scroller.clientHeight;
      const textEnd = scroller.getBoundingClientRect().top + scroller.clientTop + scroller.clientHeight;
      return {
        underBar: edge - bar.getBoundingClientRect().bottom,
        overlap: textEnd - bar.getBoundingClientRect().top,
        phone,
      };
    }, width < 600);
    assert.ok(gap, "the reply pane scrolls with its actions pinned");
    assert.ok(
      Math.abs(gap.underBar) <= 1,
      `actions meet the bottom edge, leaving ${gap.underBar}px of email under them`,
    );
    if (gap.phone) assert.ok(gap.overlap <= 0, "the phone email ends above the pinned Ask Doc and actions");
  });
