import assert from "node:assert/strict";
import { join } from "node:path";
import test, { afterEach, before, beforeEach, type TestContext } from "node:test";
import type { Page } from "playwright";
import type { HomeDocNotes, HomeWarmReply } from "../../shared/home.ts";
import { buildArtifact } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium, returnToTab } from "./browser-harness.ts";
import { ownedFixtureServer } from "./fixture-probe.ts";

let site: string;
let server: Awaited<ReturnType<typeof ownedFixtureServer>>;
before(async () => {
  const outDir = temporaryDirectory("home-inbox-advance-");
  await buildArtifact({ root: process.cwd(), outDir });
  site = join(outDir, "site");
});
// One server per test: its request budget would otherwise be shared by every page this file opens.
beforeEach(async () => {
  server = await ownedFixtureServer({ root: site });
});
afterEach(() => server?.close());

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Card = Record<string, unknown> & { item_id: string; suggestions?: { id: string }[] };
const step = (n: number, title: string): Card => {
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
    why: "The practice asked for it",
    primary_action: "Mark done",
    activity_at: "2026-11-24T15:00:00.000Z",
    completed_at: null,
    due_on: null,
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
const suggestion = (n: number, title: string, decisions = 1): Card => ({
  ...step(n, title),
  item_id: `suggestion:${id(n)}`,
  card_id: `suggestion:${id(n)}`,
  source_type: "email_proposal",
  kind_label: "Suggestion",
  primary_action: "Review suggestions",
  action_id: null,
  action_version: null,
  deal_id: null,
  open_url: null,
  suggestions: Array.from({ length: decisions }, (_, index) => ({ id: id(n * 10 + index) })),
  tile: "inbox",
});

const replyTitle = "Send your reply about the sample tour";
const tourSubject = "Sample tour";
const thread = [
  {
    activity_id: id(91),
    happened_at: "2026-11-25T14:00:00Z",
    sender_name: "Maya Example",
    body: "Please confirm the tour.",
    folded: null,
  },
  {
    activity_id: id(92),
    happened_at: "2026-11-25T15:00:00Z",
    sender_name: "Sam Example",
    body: "Could we visit the larger suite?",
    folded: "Earlier tour details.",
  },
];
const replyId = id(40);
const replyDecisions = [
  { id: id(401), kind: "file_to_deal", activity_kind: "email", activity_id: id(91) },
  { id: id(402), kind: "phase_move", activity_kind: "email", activity_id: id(92) },
];
const draftCard = (version: number): Card => ({
  ...suggestion(40, replyTitle),
  card_id: `reply_draft:${replyId}`,
  item_id: `reply_draft:${replyId}`,
  source_type: "email_proposal",
  source_version: String(version),
  base_version: `${version}:0:inbox`,
  kind_label: "Reply draft",
  primary_action: "Open",
  reply_draft_id: replyId,
  reply_draft_status: "pending",
  suggestions: replyDecisions,
  merged_source_ids: [replyId, ...replyDecisions.map(({ id }) => id)],
});
type HomeFixture = {
  cards: Card[];
  /** Critical dates also land under Tasks; a steps-only test passes none. */
  dates?: unknown[];
  stepOwner?: string;
  proposalDetails?: Record<string, Record<string, unknown>>;
  clock?: string;
  decide?: (args: Record<string, unknown>) => void;
  thread?: typeof thread;
  draft?: { version: number; subject: string; body: string } & Record<string, unknown>;
  submit?: (args: Record<string, unknown>) => unknown;
  retry?: (args: Record<string, unknown>) => unknown;
  docNotes?: HomeDocNotes;
  warmReplies?: HomeWarmReply[];
  leaveNote?: (body: string) => Promise<{ status: number; json: unknown } | null>;
  beforeDashboard?: () => Promise<void>;
};

async function openHome(
  t: TestContext,
  initial: Card[],
  remote: HomeFixture = { cards: initial },
  viewport = { width: 1440, height: 900 },
  theme: "light" | "dark" = "light",
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, colorScheme: theme, timezoneId: "America/Chicago" });
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date(remote.clock ?? "2026-11-25T16:00:00Z"));
  await page.addInitScript(
    (theme) =>
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } })),
    theme,
  );
  await page.route("**/auth/session", (route) =>
    route.fulfill({
      ...(remote.docNotes && { headers: { "x-doctorcre-partner-sign-in": "engine" } }),
      json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
    }),
  );
  await page.route("**/api/engine/deals/step-owners", (route) =>
    route.fulfill({
      json: [
        { owner_party_id: id(1), slug: "joe", label: "Joe" },
        { owner_party_id: id(2), slug: "dell", label: "Dell" },
      ],
    }),
  );
  await page.route(
    (url) => url.pathname === "/" && url.searchParams.get("mode") === "live",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace("<html ", "<html data-home-today-from-engine ");
      await route.fulfill({ response, body });
    },
  );
  const group = (tile: string) => {
    const items = remote.cards.filter((card) => card.tile === tile && card.section !== "done");
    return { count: items.length, items };
  };
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", async (route) => {
    await remote.beforeDashboard?.();
    return route.fulfill({
      json: {
        ok: true,
        schema_version: "home-inbox.v6",
        home_mark_drop: true,
        home_proposal_drop: true,
        reminders: group("reminders"),
        inbox: group("inbox"),
        waiting: group("waiting"),
        doc_notes: remote.docNotes,
        warm_replies: remote.warmReplies,
      },
    });
  });
  await page.route("**/api/engine/doc/home-notes", async (route) => {
    const answer = await remote.leaveNote?.(route.request().postData() ?? "");
    if (answer) await route.fulfill(answer);
    else await route.abort("timedout");
  });
  await page.route("**/api/engine/home/cards/partner_ask*", (route) => {
    const item = decodeURIComponent(new URL(route.request().url()).pathname.split("/").at(-1) ?? "");
    return route.fulfill({ json: remote.cards.find((card) => card.item_id === item) ?? null });
  });
  await page.route("**/api/engine/calendar/critical-dates", (route) =>
    route.fulfill({
      json: {
        schema_version: "calendar-critical-dates.v1",
        critical_dates: remote.dates ?? [
          {
            id: id(70),
            deal_id: id(99),
            deal_name: "Example Dental",
            kind: "Lease signed",
            due_on: "2026-11-30",
            done: false,
          },
        ],
      },
    }),
  );
  await page.route("**/mcp", async (route) => {
    const call = route.request().postDataJSON();
    const { name, arguments: args } = call.params;
    let result: unknown = { ok: true, items: [], deals: [], leads: [], proposals: [] };
    if (name === "read-home-inbox-v5")
      result = {
        ok: true,
        schema_version: "home-inbox.v5",
        truncated: false,
        limit: 1000,
        working_collapsed: true,
        engine_marks: true,
        items: remote.cards.map(({ card_id, ...card }) => card),
      };
    if (name === "end-engine-home-step") {
      remote.cards = remote.cards.map((card) =>
        card.action_id === args.id
          ? { ...card, section: "done", source_state: "done", completed_at: "2026-11-25T16:00:00Z", action_version: 2 }
          : card,
      );
      result = { next_step_id: args.id, status: "done", change_id: 2 };
    }
    if (name === "read-engine-home-card") {
      const grouped = remote.cards.find((card) =>
        card.suggestions?.some(({ id }) => `suggestion:${id}` === args.item_id),
      );
      result =
        remote.cards.find((card) => card.item_id === args.item_id) ??
        (grouped ? { ...grouped, requested_item_id: args.item_id } : { state: "done", item_id: args.item_id });
    }
    if (name === "read-engine-home-draft" && args.id === replyId && remote.draft)
      result = {
        managed_sender: { state: "ready", sender: "reply@example.test" },
        draft_id: replyId,
        status: "pending",
        to: "sam@example.test",
        cc: "partner@example.test",
        attachments: [],
        source_activity: { id: id(92), subject: tourSubject },
        thread: remote.thread ?? thread,
        ...remote.draft,
      };
    if (name === "submit-engine-home-draft" && remote.submit) result = remote.submit(args);
    if (name === "retry-engine-home-draft" && remote.retry) result = remote.retry(args);
    const decision = replyDecisions.find(({ id }) => id === args.id);
    if (name === "read-engine-home-proposal" && decision)
      result = {
        proposal_id: decision.id,
        kind: decision.kind,
        target_name: "Example Dental",
        to_phase: "Legal",
        evidence: "The tour moved to the larger suite.",
        reason: "The tour moved to the larger suite.",
        source_activity: { kind: "email", id: decision.activity_id, subject: tourSubject },
        thread: remote.thread ?? thread,
      };
    else if (name === "read-engine-home-proposal")
      result = {
        proposal_id: args.id,
        kind: "next_step",
        target_name: "Example Dental",
        what: "Send the floor plan",
        reason: "The manager asked.",
        evidence: "Can you send the plan?",
        due_on: "2026-11-28",
        owner_party_id: remote.stepOwner ?? null,
        ...remote.proposalDetails?.[args.id],
      };
    if (name === "decide-engine-home-proposal") {
      remote.decide?.(args);
      remote.cards = remote.cards.flatMap((card) => {
        const suggestions = card.suggestions?.filter((row) => row.id !== args.id);
        return suggestions?.length === 0 ? [] : [suggestions ? { ...card, suggestions } : card];
      });
      result = { proposal_id: args.id, status: args.decision === "accept" ? "accepted" : "dismissed" };
    }
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  await page.goto(`${server.origin}/?mode=live`);
  await page.locator("[data-inbox-row]").first().waitFor();
  await page.waitForFunction(() => !document.querySelector(".home-placeholder"));
  return page;
}

const queue = (page: Page) => page.getByRole("region", { name: "Your Moves", exact: true });
const move = (page: Page, title: string) =>
  queue(page)
    .locator(".home-move-row")
    .filter({ has: page.locator(".v2-row-title").getByText(title, { exact: true }) });
const pane = (page: Page, title: string) =>
  page
    .locator(".home-focus-host :is(.v2-pane, .v2-sheet[open])")
    .filter({ has: page.getByRole("heading", { name: title, exact: true }) })
    .or(
      page
        .locator(".home-inline-review:not(.home-embedded-review)")
        .and(page.getByRole("region", { name: `Details for ${title}`, exact: true })),
    );
const rowTitles = (page: Page) => queue(page).locator(".home-move-row .v2-row-title").allTextContents();

for (const width of [1280, 390]) {
  test(`Home notes advance the active filter after a receipt and survive reload at ${width}px`, async (t) => {
    const first = step(301, "Confirm the test fit");
    const next = step(302, "Check the survey");
    const remote: HomeFixture = { cards: [first, next], dates: [], docNotes: { cleared: [], directions: [] } };
    const sends: string[] = [];
    const received = Promise.withResolvers<void>();
    const accept = Promise.withResolvers<void>();
    const refresh = Promise.withResolvers<void>();
    t.after(() => {
      accept.resolve();
      refresh.resolve();
    });
    remote.leaveNote = async (body) => {
      sends.push(body);
      received.resolve();
      await accept.promise;
      remote.beforeDashboard = () => refresh.promise;
      remote.docNotes?.cleared.push({
        kind: "step",
        item_id: first.item_id,
        base_version: "1:0:inbox",
      });
      return { status: 202, json: { conversation_id: id(303), turn_id: id(304) } };
    };
    const page = await openHome(t, remote.cards, remote, { width, height: width === 390 ? 844 : 640 });
    await page.getByRole("button", { name: /^Tasks/ }).click();
    if (width === 390) await move(page, "Confirm the test fit").click();
    const field = pane(page, "Confirm the test fit").getByRole("textbox", { name: "Ask Doc" });
    await field.fill("Hold this step until Friday.");
    await page.getByRole("button", { name: "Leave note & clear" }).click();
    await received.promise;
    try {
      assert.equal(await move(page, "Confirm the test fit").count(), 1);
      assert.equal(await move(page, "Check the survey").getAttribute("aria-disabled"), "true");
    } finally {
      accept.resolve();
    }
    await pane(page, "Check the survey").waitFor();
    await page.getByText("Note left for Doc", { exact: true }).waitFor();
    assert.equal(await page.locator("#docCompanion[open]").count(), 0);
    assert.equal(sends.length, 1);
    const [sent] = sends;
    assert.ok(sent);
    assert.deepEqual(JSON.parse(sent).target, {
      kind: "step",
      item_id: first.item_id,
      base_version: "1:0:inbox",
    });
    refresh.resolve();
    await page.reload();
    await move(page, "Check the survey").waitFor();
    assert.equal(await move(page, "Confirm the test fit").count(), 0);
  });
}

for (const removed of [false, true]) {
  test(`Home recovers a refused note after switching cards (source removed: ${removed})`, async (t) => {
    const first = step(305, "Check the test fit");
    const second = step(306, "Review the later plan");
    const text = "Hold for the architect.";
    const sends: string[] = [];
    const remote: HomeFixture = {
      cards: [first, second],
      dates: [],
      docNotes: { cleared: [], directions: [] },
      leaveNote: async (body) => {
        sends.push(body);
        if (sends.length === 1) return null;
        remote.cards = removed
          ? [second]
          : [{ ...first, title: "Check the revised test fit", base_version: "2:0:inbox", action_version: 2 }, second];
        return { status: 409, json: { error: "version_conflict" } };
      },
    };
    const page = await openHome(t, remote.cards, remote);
    const field = page.getByRole("textbox", { name: "Ask Doc" });
    await field.fill(text);
    await page.getByRole("button", { name: "Leave note & clear" }).click();
    const check = page.getByRole("button", { name: "Check outcome" });
    await check.waitFor();
    await move(page, "Review the later plan").click();
    await field.fill("Hold for the surveyor.");
    await check.click();
    await page.getByText("This card changed. Your note was kept.", { exact: true }).waitFor();
    await pane(page, "Review the later plan").waitFor();
    assert.equal(await field.inputValue(), "Hold for the surveyor.");
    if (removed) {
      await move(page, "Check the test fit").waitFor({ state: "detached" });
      await page.getByText("Unsent note for Check the test fit", { exact: true }).click();
      await page.getByText(text, { exact: true }).waitFor();
    } else {
      await move(page, "Check the revised test fit").click();
      assert.equal(await field.inputValue(), text);
    }
    assert.equal(sends.length, 2);
    assert.equal(sends[0], sends[1]);
  });
}

test("Leaving the last phone card closes the sheet and focuses Your Moves", async (t) => {
  const row = step(311, "Confirm the final drawing");
  const docNotes: HomeDocNotes = { cleared: [], directions: [] };
  const page = await openHome(
    t,
    [row],
    {
      cards: [row],
      dates: [],
      docNotes,
      leaveNote: async () => {
        docNotes.cleared.push({ kind: "step", item_id: row.item_id, base_version: "1:0:inbox" });
        return { status: 202, json: { conversation_id: id(312), turn_id: id(313) } };
      },
    },
    { width: 390, height: 844 },
  );
  await move(page, "Confirm the final drawing").click();
  await page.getByRole("textbox", { name: "Ask Doc" }).fill("Wait for Friday.");
  await page.getByRole("button", { name: "Leave note & clear" }).click();
  await page.getByText("Note left for Doc", { exact: true }).waitFor();
  assert.equal(await page.locator(".home-focus-host dialog[open]").count(), 0);
  assert.equal(
    await queue(page)
      .getByRole("heading", { name: "Your Moves" })
      .evaluate((heading) => heading === document.activeElement),
    true,
  );
});

for (const filter of ["All", "Tasks"]) {
  for (const replay of [false, true]) {
    for (const withMail of [false, true]) {
      test(`Home recovers a refused note for the last phone task in ${filter} (${replay ? "Check outcome" : "direct"} 409, mail: ${withMail})`, async (t) => {
        const title = "Confirm the final drawing";
        const text = "Wait for Friday.";
        const mail = withMail ? [draftCard(1)] : [];
        let loseResponse = replay;
        const remote: HomeFixture = {
          cards: [step(311, title), ...mail],
          dates: [],
          docNotes: { cleared: [], directions: [] },
          leaveNote: async () => {
            if (loseResponse) {
              loseResponse = false;
              return null;
            }
            remote.cards = mail;
            return { status: 409, json: { error: "version_conflict" } };
          },
        };
        const page = await openHome(t, remote.cards, remote, { width: 390, height: 844 });
        const activeFilter = queue(page).getByRole("button", { name: new RegExp(`^${filter} `) });
        if (filter === "Tasks") await activeFilter.click();
        const task = move(page, title);
        await task.click();
        await page.getByRole("textbox", { name: "Ask Doc" }).fill(text);
        await page.getByRole("button", { name: "Leave note & clear" }).click();
        if (replay) await page.getByRole("button", { name: "Check outcome" }).click();

        await task.waitFor({ state: "detached" });
        const sheet = page.locator(".home-focus-host dialog[open]");
        const nextInSheet = withMail && filter === "All";
        const refusedNote = nextInSheet
          ? sheet.locator(".home-refused-note")
          : page.locator(".home-refused-note:not(dialog *)");
        await refusedNote.getByText(`Unsent note for ${title}`, { exact: true }).click();
        await refusedNote.getByText(text, { exact: true }).waitFor({ state: "visible" });
        if (nextInSheet) {
          await sheet.getByRole("heading", { name: replyTitle, exact: true }).waitFor({ state: "visible" });
          await sheet.getByRole("button", { name: "Close", exact: true }).click();
          await move(page, replyTitle).waitFor({ state: "visible" });
        }
        assert.equal(await activeFilter.getAttribute("aria-pressed"), "true");
        await sheet.waitFor({ state: "detached" });
      });
    }
  }
}

test("Home shows a refused task note in the next warm reply phone sheet", async (t) => {
  const title = "Confirm the final drawing";
  const text = "Wait for Friday.";
  const lead = "Example Doctor";
  const remote: HomeFixture = {
    cards: [step(311, title)],
    dates: [],
    docNotes: { cleared: [], directions: [] },
    warmReplies: [
      {
        enrollment_id: id(314),
        party_id: id(315),
        name: lead,
        practice_name: null,
        replied_at: "2026-11-25T15:00:00Z",
        sequence_name: "Example associates",
        touch: 2,
        open_url: `/leads/${id(315)}`,
      },
    ],
    leaveNote: async () => {
      remote.cards = [];
      return { status: 409, json: { error: "version_conflict" } };
    },
  };
  const page = await openHome(t, remote.cards, remote, { width: 390, height: 844 });
  await queue(page)
    .getByRole("button", { name: /^Tasks / })
    .click();
  const task = move(page, title);
  await task.click();
  await page.getByRole("textbox", { name: "Ask Doc" }).fill(text);
  await page.getByRole("button", { name: "Leave note & clear" }).click();

  await task.waitFor({ state: "detached" });
  const sheet = page.getByRole("dialog", { name: lead, exact: true });
  await sheet.getByRole("heading", { name: lead, exact: true }).waitFor({ state: "visible" });
  const refusedNote = sheet.locator(".home-refused-note");
  await refusedNote.getByText(`Unsent note for ${title}`, { exact: true }).click();
  await refusedNote.getByText(text, { exact: true }).waitFor({ state: "visible" });
  await sheet.getByText("This card changed. Your note was kept.", { exact: true }).waitFor({ state: "visible" });
});

test("Checking a late receipt leaves the newer selection open even if Ask Doc cannot dock", async (t) => {
  const first = step(321, "Confirm the earlier plan");
  const second = step(322, "Review the later plan");
  const docNotes: HomeDocNotes = { cleared: [], directions: [] };
  const sends: string[] = [];
  const page = await openHome(t, [first, second], {
    cards: [first, second],
    dates: [],
    docNotes,
    leaveNote: async (body) => {
      sends.push(body);
      if (sends.length === 1) return null;
      docNotes.cleared.push({ kind: "step", item_id: first.item_id, base_version: "1:0:inbox" });
      return { status: 202, json: { conversation_id: id(323), turn_id: id(324) } };
    },
  });
  await page.route("**/css/doc-chats.css{,?v=*}", (route) => route.abort());
  const earlier = pane(page, "Confirm the earlier plan").getByRole("textbox", { name: "Ask Doc" });
  await earlier.fill("Wait for revised plans on Friday.");
  await page.getByRole("button", { name: "Leave note & clear" }).click();
  const check = page.getByRole("button", { name: "Check outcome" });
  await check.waitFor();
  await earlier.press("ControlOrMeta+A");
  await earlier.press("M");
  assert.equal(await earlier.inputValue(), "Wait for revised plans on Friday.");
  await move(page, "Review the later plan").click();
  const newer = pane(page, "Review the later plan").getByRole("textbox", { name: "Ask Doc" });
  await newer.fill("Should we ask for dimensions?");
  await check.click();
  await page.getByText("Note left for Doc", { exact: true }).waitFor();
  const origin = page.url();
  await page.getByRole("button", { name: "Open in Ask Doc" }).click();
  await page.getByText("Doc couldn’t open here. Try again.", { exact: true }).waitFor();
  assert.equal(page.url(), origin);
  assert.equal(await newer.inputValue(), "Should we ask for dimensions?");
  assert.equal(await move(page, "Confirm the earlier plan").count(), 0);
  assert.equal(sends.length, 2);
  assert.equal(sends[0], sends[1]);
});

test("Accepting an Inbox item keeps it open while decisions are left, then removes its row and opens the next one, and the last one closes the pane", async (t) => {
  const page = await openHome(t, [
    suggestion(11, "Choose the deal for Maya's email", 2),
    suggestion(12, "Send the plan to Pat"),
  ]);
  await queue(page)
    .getByRole("button", { name: /^Email \d+$/ })
    .click();
  await page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("button", { name: "Choose the deal for Maya's email" })
    .click();
  const first = pane(page, "Choose the deal for Maya's email");
  const accept = first.getByRole("button", { name: "Accept", exact: true });
  const switcher = first.getByRole("combobox", { name: "Decision", exact: true });
  await switcher.waitFor();
  assert.equal(await switcher.getByRole("option").count(), 2);
  await accept.click();
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll(".home-inline-review button")).filter(
        (button) => button.textContent === "Accept",
      ).length === 1,
  );
  assert.deepEqual(await rowTitles(page), ["Choose the deal for Maya's email", "Send the plan to Pat"]);
  await accept.click();
  const second = pane(page, "Send the plan to Pat");
  await second.getByRole("button", { name: "Accept", exact: true }).waitFor();
  assert.equal(await first.count(), 0);
  assert.deepEqual(await rowTitles(page), ["Send the plan to Pat"]);
  await second.getByRole("button", { name: "Accept", exact: true }).click();
  await second.waitFor({ state: "detached" });
  assert.deepEqual(await rowTitles(page), []);
});

test("Mark done in an opened reminder removes its row and opens the next reminder, and the last one closes the pane", async (t) => {
  const cards = [step(1, "Call the sample practice"), step(2, "Send the sample floor plan")];
  const page = await openHome(t, cards, { cards, dates: [] });
  await queue(page)
    .getByRole("button", { name: /^Tasks / })
    .click();
  await page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("button", { name: "Call the sample practice" })
    .click();
  const first = pane(page, "Call the sample practice");
  await first.getByRole("button", { name: "Mark done", exact: true }).click();
  const second = pane(page, "Send the sample floor plan");
  await second.waitFor();
  assert.equal(await first.count(), 0);
  assert.deepEqual(await rowTitles(page), ["Send the sample floor plan", "Weekly opportunities"]);
  await second.getByRole("button", { name: "Mark done", exact: true }).click();
  await second.waitFor({ state: "detached" });
  assert.deepEqual(await rowTitles(page), ["Weekly opportunities"]);
});

test("Keyboard selection follows the drawn order and a refresh advances past a finished move", async (t) => {
  const remote = {
    cards: [
      step(1, "Call the sample practice"),
      { ...step(2, "Send the sample floor plan"), due_on: "2026-11-20", days_late: 5 },
      { ...step(3, "Book the sample tour"), due_on: "2026-11-23", days_late: 2 },
    ],
    dates: [],
  };
  const page = await openHome(t, remote.cards, remote);
  await queue(page)
    .getByRole("button", { name: /^Tasks / })
    .click();
  assert.deepEqual(await rowTitles(page), [
    "Send the sample floor plan",
    "Book the sample tour",
    "Call the sample practice",
    "Weekly opportunities",
  ]);
  await page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("button", { name: "Send the sample floor plan" })
    .click();
  await move(page, "Send the sample floor plan").focus();
  await page.keyboard.press("j");
  await page.keyboard.press("Enter");
  const second = pane(page, "Book the sample tour");
  await second.waitFor();
  remote.cards = remote.cards.filter((card) => card.action_id !== id(3));
  await page.clock.fastForward(1000);
  await returnToTab(page);
  await second.waitFor({ state: "detached" });
  await pane(page, "Send the sample floor plan").waitFor();
});

test("Accepting one decision keeps the card open with the text typed into another decision", async (t) => {
  const page = await openHome(t, [
    suggestion(11, "Choose the deal for Maya's email", 2),
    suggestion(12, "Send the plan to Pat"),
  ]);
  await page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("button", { name: "Choose the deal for Maya's email" })
    .click();
  const open = pane(page, "Choose the deal for Maya's email");
  const switcher = open.getByRole("combobox", { name: "Decision", exact: true });
  const edit = open.getByRole("button", { name: "Edit suggestion", exact: true });
  await switcher.selectOption(id(111));
  await edit.click();
  const words = open.locator("textarea.home-suggestion-instruction");
  await words.fill("Send the revised floor plan");
  await switcher.selectOption(id(110));
  await open.getByRole("button", { name: "Accept", exact: true }).click();
  await switcher.waitFor({ state: "detached" });
  await open.getByText("Send the revised floor plan", { exact: true }).waitFor();
  await edit.click();
  assert.equal(await words.inputValue(), "Send the revised floor plan");
});

test("Finishing the last item on Home closes the pane and focuses Your Moves", async (t) => {
  const page = await openHome(t, [suggestion(12, "Send the plan to Pat")]);
  await queue(page)
    .getByRole("button", { name: /^Email \d+$/ })
    .click();
  await page
    .getByRole("region", { name: "Your Moves", exact: true })
    .getByRole("button", { name: "Send the plan to Pat" })
    .click();
  const open = pane(page, "Send the plan to Pat");
  await open.getByRole("button", { name: "Accept", exact: true }).click();
  await open.waitFor({ state: "detached" });
  assert.match(
    await page.evaluate(() => `${document.activeElement?.tagName} ${document.activeElement?.textContent}`),
    /^H2 Your Moves$/,
  );
});

test("Home accepts a suggested next step for the selected partner", async (t) => {
  const title = "Send the sample floor plan";
  const cards = [suggestion(12, title)];
  const writes: Record<string, unknown>[] = [];
  const page = await openHome(t, cards, { cards, stepOwner: id(1), decide: (args) => writes.push(args) });
  await page.getByRole("button", { name: title }).click();
  const open = pane(page, title);
  const owner = open.getByRole("combobox", { name: "Owner", exact: true });
  await open.getByRole("button", { name: "Edit suggestion", exact: true }).click();
  assert.equal(await owner.inputValue(), id(1));
  await owner.selectOption({ label: "Dell" });
  assert.equal(writes.length, 0);
  await open.getByRole("button", { name: "Accept", exact: true }).click();
  await open.waitFor({ state: "detached" });
  assert.equal(writes.length, 1);
  assert.equal(writes[0]?.decision, "accept");
  assert.deepEqual(writes[0]?.edits, {
    what: "Send the floor plan",
    due_on: "2026-11-28",
    owner_party_id: id(2),
  });
});

test("Home keeps the second suggestion's owner edit when the partner list returns 503 after the first acceptance", async (t) => {
  const title = "Review sample follow-ups";
  const cards = [suggestion(11, title, 2)];
  const writes: Record<string, unknown>[] = [];
  const page = await openHome(t, cards, { cards, stepOwner: id(1), decide: (args) => writes.push(args) });
  await page.getByRole("button", { name: title }).click();
  const open = pane(page, title);
  const owners = open.getByRole("combobox", { name: "Owner", exact: true });
  const accept = open.getByRole("button", { name: "Accept", exact: true });
  const edit = open.getByRole("button", { name: "Edit suggestion", exact: true });
  const switcher = open.getByRole("combobox", { name: "Decision", exact: true });
  await switcher.selectOption(id(111));
  await edit.click();
  await owners.selectOption({ label: "Dell" });
  await switcher.selectOption(id(110));
  await page.route("**/api/engine/deals/step-owners", (route) =>
    route.fulfill({ status: 503, json: { error: "unavailable" } }),
  );
  const failedRead = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/engine/deals/step-owners" && response.status() === 503,
  );
  await accept.click();
  await failedRead;
  await switcher.waitFor({ state: "detached" });
  await edit.click();
  assert.deepEqual(await owners.getByRole("option").allTextContents(), ["Joe", "Dell"]);
  assert.equal(await owners.inputValue(), id(2));
  await accept.click();
  await open.waitFor({ state: "detached" });
  assert.equal(writes.length, 2);
  assert.equal(writes[1]?.id, id(111));
  assert.deepEqual(writes[1]?.edits, {
    what: "Send the floor plan",
    due_on: "2026-11-28",
    owner_party_id: id(2),
  });
});

test("Collapsed next steps save the displayed null date or today at the Central midnight boundary", async (t) => {
  const title = "Review two sample follow-ups";
  const cards = [suggestion(11, title, 2)];
  const writes: Record<string, unknown>[] = [];
  const page = await openHome(t, cards, {
    cards,
    clock: "2026-11-26T05:59:59Z",
    proposalDetails: {
      [id(110)]: {
        due_on: "2026-11-24",
        source_activity: { kind: "call", happened_at: "2026-11-24T02:00:00Z" },
      },
      [id(111)]: { due_on: null },
    },
    decide: (args) => writes.push(args),
  });
  const open = pane(page, title);
  await page.getByRole("button", { name: title }).click();
  const acceptToday = open.getByRole("button", { name: "Accept for today", exact: true });
  await acceptToday.waitFor();
  assert.equal(await open.locator("textarea.home-suggestion-instruction").count(), 0);
  assert.match(
    (await open.locator(".home-suggestion-date").textContent()) ?? "",
    /From Nov 23 · Still awaiting approval · Due Nov 24/,
  );
  await acceptToday.click();
  await open.getByRole("button", { name: "Accept", exact: true }).click();
  await open.waitFor({ state: "detached" });
  assert.deepEqual(
    writes.map(({ edits }) => edits),
    [
      { what: "Send the floor plan", due_on: "2026-11-25" },
      { what: "Send the floor plan", due_on: null },
    ],
  );
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
])
  test(`At ${viewport.width}px an exact reply link keeps both sources and its revision's edit`, async (t) => {
    const others = Array.from({ length: 5 }, (_, n) => suggestion(31 + n, `Review sample plan ${n + 1}`));
    const remote = {
      cards: [...others, draftCard(3)],
      draft: { version: 3, subject: `Re: ${tourSubject}`, body: "Here is the larger suite plan." },
    };
    const page = await openHome(t, remote.cards, remote, viewport);
    await move(page, replyTitle).waitFor();
    const exact = `/inbox/card/${encodeURIComponent(draftCard(3).item_id)}?mode=live`;
    await page.goto(new URL(exact, server.origin).href);
    const reply = pane(page, replyTitle);
    const send = reply.getByRole("button", { name: "Send reply", exact: true });
    await send.waitFor();
    assert.equal(await send.count(), 1);
    assert.equal(await reply.getByText("Your reply to Sam", { exact: true }).count(), 1);
    assert.equal(await reply.getByRole("region", { name: "File this email", exact: true }).count(), 1);
    assert.equal(await reply.getByRole("region", { name: "Deal progress", exact: true }).count(), 1);
    const evidence = reply.getByRole("region", { name: "Email thread" });
    const messages = evidence.getByRole("article");
    assert.deepEqual(await messages.locator("h5").allTextContents(), ["From Sam · Nov 25"]);
    assert.equal(await evidence.getByText("Earlier tour details.", { exact: true }).isVisible(), false);
    await messages.first().getByRole("button", { name: "Show earlier text" }).click();
    assert.equal(await evidence.getByText("Earlier tour details.", { exact: true }).isVisible(), true);

    await reply.getByRole("button", { name: "Edit", exact: true }).click();
    const subject = reply.getByRole("textbox", { name: "Subject", exact: true });
    const body = reply.getByRole("textbox", { name: "Message", exact: true });
    await subject.fill("Unsaved sample subject");
    await body.fill("Unsaved sample reply.");
    await reply.getByRole("button", { name: /^(Close review|Back)$/ }).click();
    await reply.waitFor({ state: "detached" });
    await page.goto(new URL(exact, server.origin).href);
    await subject.waitFor();
    assert.equal(await subject.inputValue(), "Unsaved sample subject");
    await page.reload();
    await body.waitFor();
    assert.equal(await body.inputValue(), "Unsaved sample reply.");

    remote.draft = { version: 4, subject: "Revised saved subject", body: "Here is the revised suite plan." };
    remote.cards = [...others, draftCard(4)];
    await page.reload();
    const recovered = reply.getByRole("region", { name: "Your unsaved edit" });
    await recovered.getByText("Unsaved sample reply.", { exact: true }).waitFor();
    assert.equal(await recovered.getByText("Unsaved sample subject", { exact: true }).count(), 1);
    assert.equal(await reply.getByText(remote.draft.body, { exact: true }).count(), 1);
    assert.equal(await body.count(), 0);
  });

const outcome = (state: string, retry = false) => ({
  outcome: state,
  draft_id: replyId,
  version: 3,
  attempt_id: id(78),
  email_activity_id: state === "confirmed_sent" ? id(79) : null,
  failure_reason: state === "failed" ? "Outlook refused the submission." : null,
  retry_eligible: retry,
});

for (const [width, height] of [
  [1440, 900],
  [1280, 640],
  [390, 844],
] as const)
  for (const theme of ["light", "dark"] as const) {
    test(`Home keeps snoozed work off and sent work in the one feed at ${width}x${height} in ${theme}`, async (t) => {
      const waitingTitle = "Send the sample parking study";
      const snoozed = {
        ...step(5, waitingTitle),
        tile: "waiting",
        section: "snoozed",
        disposition: "snoozed",
        snoozed_until: "2026-12-01T15:00:00Z",
      };
      const queueCards = Array.from({ length: 5 }, (_, n) => suggestion(50 + n, `Review sample plan ${n + 1}`));
      const remote: HomeFixture = {
        cards: [draftCard(3), ...queueCards, snoozed],
        draft: { version: 3, subject: tourSubject, body: "Here are the sample plans." },
        submit: () => {
          remote.cards = [
            ...queueCards,
            {
              ...draftCard(4),
              tile: "waiting",
              section: "working",
              source_state: "working",
              reply_draft_status: "approved",
              send_outcome: { ...outcome("pending"), version: 4 },
            },
            snoozed,
          ];
          return { draft_id: replyId, status: "approved", version: 4 };
        },
      };
      const page = await openHome(t, remote.cards, remote, { width, height }, theme);
      await move(page, replyTitle).waitFor();
      assert.equal(await move(page, waitingTitle).count(), 0);
      assert.equal(await queue(page).locator("details").count(), 0);
      await move(page, replyTitle).click();
      await pane(page, replyTitle).getByRole("button", { name: "Send reply", exact: true }).click();
      const next = pane(page, "Review sample plan 1");
      await next.waitFor();
      if (width === 390) {
        // The sheet grows as the proposal loads, moving Close between pointer down and up.
        await next.getByRole("button", { name: "Accept", exact: true }).waitFor();
        await next.getByRole("button", { name: "Close", exact: true }).click();
        await next.waitFor({ state: "detached" });
      }
      await move(page, replyTitle).click();
      await pane(page, replyTitle).getByText("Pending", { exact: true }).first().waitFor();
      assert.equal(await move(page, waitingTitle).count(), 0);
    });

    test(`Home keeps failed delivery in the Email filter at ${width}x${height} in ${theme}`, async (t) => {
      const failed = {
        ...draftCard(3),
        tile: "reminders",
        source_state: "failed",
        primary_action: "Review delivery",
        reply_draft_status: "failed",
        send_outcome: outcome("failed", true),
      };
      const cards = [failed, step(5, "Check the sample lease")];
      const draft = {
        version: 3,
        subject: tourSubject,
        body: "Here are the sample plans.",
        status: "failed",
        send_outcome: failed.send_outcome,
      };
      const page = await openHome(t, cards, { cards, draft }, { width, height }, theme);
      await queue(page)
        .getByRole("button", { name: /^Email \d+$/ })
        .click();
      await move(page, "Check the sample lease").waitFor({ state: "detached" });
      await move(page, replyTitle).click();
      await pane(page, replyTitle).getByRole("button", { name: "Send again", exact: true }).waitFor();
    });
  }

for (const width of [390, 1440])
  for (const theme of ["light", "dark"] as const)
    test(`Home marks only the confirmed outgoing message in a mixed thread at ${width}px in ${theme}`, async (t) => {
      const title = "Review the tour email";
      const cards = [{ ...suggestion(50, title), suggestions: replyDecisions.slice(1) }];
      const outgoing = {
        activity_id: id(79),
        happened_at: "2026-11-25T15:30:00Z",
        sender_name: "Joe",
        body: "The tour is confirmed.",
        folded: null,
        send_outcome: outcome("confirmed_sent"),
      };
      const neighbor = {
        activity_id: id(92),
        happened_at: "2026-11-25T15:00:00Z",
        sender_name: "Sam Example",
        body: "Could we visit the larger suite?",
        folded: null,
      };
      const page = await openHome(t, cards, { cards, thread: [neighbor, outgoing] }, { width, height: 900 }, theme);
      await page.getByRole("button", { name: title }).click();
      const evidence = pane(page, title).getByRole("region", { name: "Email thread" });
      const messages = evidence.getByRole("article");
      await evidence.getByText(outgoing.body, { exact: true }).waitFor();

      await evidence.getByRole("button", { name: /Show earlier emails/ }).click();
      const confirmed = messages.filter({ hasText: outgoing.body });
      const unmarked = messages.filter({ hasText: neighbor.body });
      assert.equal(await messages.count(), 2);
      assert.ok(
        await confirmed.getByText("Confirmed sent", { exact: true }).isVisible(),
        "Outgoing message has no confirmation badge",
      );
      assert.match(await confirmed.ariaSnapshot(), /text: Confirmed sent/);
      assert.doesNotMatch(await unmarked.ariaSnapshot(), /Confirmed sent|Pending|Failed/);
    });

for (const width of [390, 1440])
  for (const theme of ["light", "dark"] as const)
    test(`Home shows exact reply recovery and preserves reapproval evidence at ${width}px in ${theme}`, async (t) => {
      const fallbackTitle = "Review another message";
      const fallback = {
        ...suggestion(50, fallbackTitle),
        suggestions: replyDecisions,
        fallback_reply_draft: {
          id: replyId,
          version: "3",
          status: "sent",
          source_activity_id: id(92),
          send_outcome: outcome("pending"),
        },
      };
      const failed = {
        ...draftCard(3),
        source_state: "failed",
        reply_draft_status: "failed",
        send_outcome: outcome("failed"),
      };
      const draft = { version: 3, subject: tourSubject, body: "Saved sample reply." };
      const submissions: Record<string, unknown>[] = [];
      const remote: HomeFixture = {
        cards: [fallback],
        draft: { ...draft, status: "sent", send_outcome: outcome("pending") },
        submit: (args) => {
          submissions.push(args);
          return { draft_id: replyId, status: "approved", version: 4 };
        },
      };
      const page = await openHome(t, remote.cards, remote, { width, height: 900 }, theme);
      const row = page.locator("[data-inbox-row]", { hasText: fallbackTitle });
      await row.getByRole("button", { name: fallbackTitle }).click();
      const mixed = pane(page, fallbackTitle);
      await page.getByRole("combobox", { name: "Decision", exact: true }).selectOption(replyId);
      await mixed.getByText("Pending", { exact: true }).first().waitFor();
      await mixed.getByText("Your reply to Sam", { exact: true }).waitFor();

      remote.cards = [failed];
      remote.draft = { ...draft, status: "failed", send_outcome: outcome("failed") };
      await page.goto(new URL("/?mode=live", server.origin).href);
      const failedRow = page.locator("[data-inbox-row]", { hasText: replyTitle });
      await failedRow.getByRole("button", { name: replyTitle }).click();
      const review = pane(page, replyTitle);
      await review.getByText("Outlook refused the submission.", { exact: true }).first().waitFor();
      assert.equal(await review.getByRole("button", { name: "Send again", exact: true }).count(), 0);

      remote.cards = [{ ...failed, send_outcome: outcome("failed", true) }];
      remote.draft = { ...draft, status: "failed", send_outcome: outcome("failed", true) };
      const retries: unknown[] = [];
      remote.retry = ({ id: draftId, ...args }) => {
        assert.equal(draftId, replyId);
        retries.push(args);
        remote.cards = [
          { ...draftCard(4), source_state: "working", send_outcome: { ...outcome("pending"), version: 4 } },
        ];
        return { draft_id: replyId, status: "approved", version: 4, attempt_id: args.attempt_id };
      };
      await page.reload();
      await failedRow.getByRole("button", { name: replyTitle }).click();
      const retry = review.getByRole("button", { name: "Send again", exact: true });
      await retry.evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
      if (!(await review.count())) {
        const submitted = move(page, replyTitle);
        if (!(await review.count())) await submitted.click();
      }
      await review.getByText("Pending", { exact: true }).first().waitFor();
      assert.equal(retries.length, 1);
      assert.deepEqual(retries[0], {
        version: 3,
        previous_attempt_id: id(78),
        attempt_id: assertUuid(retries[0], "attempt_id"),
        idempotency_key: assertUuid(retries[0], "idempotency_key"),
      });

      remote.cards = [
        {
          ...draftCard(3),
          review_required: true,
          suggestions: [...replyDecisions, { id: id(403) }],
        },
      ];
      remote.draft = {
        ...draft,
        status: "approved",
        review_required: true,
        review_activity_id: id(93),
        review_block: {
          reason: "newer_partner_reply",
          review_activity_id: id(93),
          review_body: "I have already answered the tour question.",
          review_happened_at: "2026-11-25T15:30:00Z",
        },
      };
      await page.goto(new URL("/?mode=live", server.origin).href);
      await page.getByRole("button", { name: replyTitle }).click();
      await review.getByText("I have already answered the tour question.", { exact: true }).waitFor();
      await review.getByRole("button", { name: "Edit", exact: true }).click();
      const body = review.getByRole("textbox", { name: "Message", exact: true });
      await body.fill("Updated after seeing the other reply.");
      await review.getByRole("button", { name: "See it", exact: true }).click();
      assert.equal(await body.inputValue(), "Updated after seeing the other reply.");
      await review.getByLabel("Decision", { exact: true }).waitFor();
      assert.equal(await review.getByLabel("Decision", { exact: true }).isDisabled(), true);
      assert.equal(await review.getByLabel("Due date", { exact: true }).count(), 0);
      assert.equal(await body.inputValue(), "Updated after seeing the other reply.");
      assert.equal(submissions.length, 0);
      await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().endsWith("/mcp") &&
            response.request().postData()?.includes("submit-engine-home-draft") === true,
        ),
        review.getByRole("button", { name: "Send reply", exact: true }).click(),
      ]);
      assert.equal(submissions[0]?.review_activity_id, id(93));
      assert.equal(submissions[0]?.body, "Updated after seeing the other reply.");
      assert.equal(submissions[0]?.delivery_contract, "managed");
    });

function assertUuid(request: unknown, key: string) {
  assert.ok(request && typeof request === "object");
  const value = Object.getOwnPropertyDescriptor(request, key)?.value;
  assert.match(String(value), /^[a-f0-9-]{36}$/);
  return String(value);
}

test("Home keeps private delivery details out of Cover and shows confirmation on the exact review", async (t) => {
  const confirmed = {
    ...draftCard(3),
    source_state: "done",
    section: "done",
    reply_draft_status: "sent",
    send_outcome: outcome("confirmed_sent"),
  };
  const draft = {
    version: 3,
    subject: tourSubject,
    body: "Private sample delivery.",
    status: "sent",
    send_outcome: outcome("confirmed_sent"),
  };
  const cards = [step(5, "Check a shared sample"), confirmed];
  const page = await openHome(t, cards, { cards, draft });
  const grouped = (items: Card[]) => ({ count: items.length, items });
  await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6&cover=other", (route) =>
    route.fulfill({
      json: {
        ok: true,
        schema_version: "home-inbox.v6",
        cover: { user_id: id(10), name: "Dell" },
        reminders: grouped([]),
        inbox: grouped([confirmed]),
        waiting: grouped([]),
      },
    }),
  );
  let exactCoverReads = 0;
  await page.route("**/api/engine/home/cards/*?cover=other", (route) => {
    exactCoverReads += 1;
    return route.fulfill({ json: confirmed });
  });
  await page.locator("#selfAvatar").click();
  await page.locator("#accountMenu").getByRole("button", { name: "Cover Dell" }).click();
  const cover = page.getByRole("region", { name: "Covered Home" });
  await cover.getByText("No shared steps to cover.").waitFor();
  assert.equal(await cover.getByText("Confirmed sent", { exact: true }).count(), 0);
  await page.goto(new URL(`/?mode=live&cover=other&card=${encodeURIComponent(confirmed.item_id)}`, server.origin).href);
  await cover.getByText("This shared step is unavailable.").waitFor();
  assert.equal(exactCoverReads, 0);
  assert.equal(await cover.getByText(draft.body, { exact: true }).count(), 0);

  await page.goto(new URL(`/inbox/card/${encodeURIComponent(confirmed.item_id)}?mode=live`, server.origin).href);
  const exact = pane(page, replyTitle);
  await exact.getByText("Confirmed sent", { exact: true }).waitFor();
  await exact.getByText(draft.body, { exact: true }).waitFor();
  assert.equal(await exact.getByRole("button", { name: "Send again", exact: true }).count(), 0);
});

test("A live stale-reply refusal keeps the local edit and cannot approve unseen evidence", async (t) => {
  const submissions: Record<string, unknown>[] = [];
  const cards = [draftCard(3)];
  const remote: HomeFixture = {
    cards,
    draft: { version: 3, subject: tourSubject, body: "Saved sample reply." },
    submit: (args) => {
      submissions.push(args);
      return {
        error: "draft_changed",
        version: 3,
        reason: "newer_partner_reply",
        review_activity_id: id(93),
        review_happened_at: "2026-11-25T15:30:00Z",
      };
    },
  };
  const page = await openHome(t, cards, remote);
  await page.getByRole("button", { name: replyTitle }).click();
  const review = pane(page, replyTitle);
  await review.getByRole("button", { name: "Edit", exact: true }).click();
  const body = review.getByRole("textbox", { name: "Message", exact: true });
  await body.fill("Unsaved sample reply.");
  const send = review.getByRole("button", { name: "Send reply", exact: true });
  await send.click();
  await review.getByText("The evidence needed to send this reply is unavailable.").waitFor();
  assert.equal(await body.inputValue(), "Unsaved sample reply.");
  assert.equal(await review.getByRole("button", { name: "See it", exact: true }).count(), 0);
  assert.equal(await send.isDisabled(), true);
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0]?.review_activity_id, undefined);
});

test("A card link to one proposal of a grouped card opens only that proposal", async (t) => {
  const first = suggestion(51, "First sample proposal");
  const second = suggestion(52, "Second sample proposal");
  const cards = [{ ...first, suggestions: [{ id: id(51) }, { id: id(52) }], merged_source_ids: [id(51), id(52)] }];
  const page = await openHome(t, cards, { cards });
  const reads: string[] = [];
  page.on("request", (request) => {
    if (!request.url().endsWith("/mcp")) return;
    const { params } = request.postDataJSON();
    if (params.name === "read-engine-home-proposal") reads.push(params.arguments.id);
  });
  const destination = new URL(`/inbox/card/${encodeURIComponent(second.item_id)}`, server.origin);
  await page.route(destination.href, async (route) => {
    destination.searchParams.set("mode", "live");
    await route.fulfill({ status: 302, headers: { location: destination.href } });
  });
  await page.goto(destination.href);
  await page.getByRole("button", { name: "Accept", exact: true }).waitFor();
  assert.deepEqual(reads, [id(52)]);
});

test("Home opens the decisions for a deal-targeted call handoff alongside ordinary work", async (t) => {
  const proposal = id(83);
  const target = { kind: "deal", id: id(99) };
  const open_url = `/api/engine/proposals/${proposal}`;
  const ask = {
    ...suggestion(82, "Sample proposal handoff"),
    item_id: `partner_ask:${id(82)}`,
    card_id: `partner_ask:${id(82)}`,
    kind: "partner_ask",
    source_type: "notification",
    kind_label: "Update",
    open_url,
    partner_ask: {
      id: id(82),
      author_id: id(6),
      recipient_id: id(7),
      target,
      source: { kind: "proposal", proposal_id: proposal },
      first_read_at: null,
      resolution: null,
      destination: { target, proposal_id: proposal, open_url },
    },
  };
  const page = await openHome(t, [ask, step(81, "Ordinary sample reminder")]);
  await move(page, "Ordinary sample reminder").waitFor();
  await page.getByRole("button", { name: "Sample proposal handoff" }).click();
  const exactCard = {
    ...suggestion(83, "Sample call proposal"),
    source_type: "capture_session",
    kind_label: "Call",
    suggestions: [{ id: proposal, kind: "log_call" }],
  };
  await page.route("**/mcp", (route) => {
    const call = route.request().postDataJSON();
    let result: unknown;
    if (call.params.name === "read-engine-home-card" && call.params.arguments.item_id === exactCard.item_id)
      result = exactCard;
    else if (call.params.name === "read-engine-home-proposal" && call.params.arguments.id === proposal)
      result = { proposal_id: proposal, kind: "log_call", deal_id: target.id, evidence: "Sample call notes." };
    else return route.fallback();
    return route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  const link = page.getByRole("link", { name: "Open proposal" });
  const exact = `/inbox/card/${encodeURIComponent(exactCard.item_id)}?exact=1`;
  assert.equal(await link.getAttribute("href"), exact);
  const destination = new URL(exact, server.origin);
  await page.route(destination.href, async (route) => {
    destination.searchParams.set("mode", "live");
    await route.fulfill({ status: 302, headers: { location: destination.href } });
  });
  await link.click();
  const call = page.getByRole("region", { name: "Log a call", exact: true });
  await call.getByRole("button", { name: "Accept", exact: true }).waitFor();
  await call.getByRole("button", { name: "Drop", exact: true }).waitFor();
});
