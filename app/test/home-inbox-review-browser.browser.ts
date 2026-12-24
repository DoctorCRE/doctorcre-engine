import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import test, { describe } from "node:test";
import { expect } from "@playwright/test";
import axe from "axe-core";
import type { Locator, Page, Response, Route } from "playwright";
import worker from "../src/worker.ts";
import { animationsSettled } from "./browser-harness.ts";
import { scenario } from "./browser-scenario.ts";
import { controlFloor } from "./control-floor.ts";
import { docSocket } from "./doc-chat-fixture.ts";
import { answerMoveQuestion } from "./home-columns-fixture.ts";
import {
  dashboardOf,
  draftCard,
  dashboard as fixtureDashboard,
  id,
  mailCard,
  outDir,
  refreshOnReturn,
  step,
  useHomeSectionsArtifact,
} from "./home-sections-fixture.ts";
import { moduleExports, required } from "./test-values.ts";

const {
  dealChoice,
  mailSource,
  mailSuggestions,
  mailThread,
  NOW,
  now,
  snoozedToast,
  vendorChoice,
}: {
  dealChoice: { kind: string; label: string };
  mailSource: { kind: string; id: string; sender: string; subject: string; body: string; happened_at: string };
  mailSuggestions: { id: string; kind: string; activity_kind: string; activity_id: string; routing_revision: string }[];
  mailThread: { activity_id: string; sender_name: string; happened_at: string; body: string }[];
  NOW: Date;
  now: Date;
  snoozedToast: (title: string) => RegExp;
  vendorChoice: { kind: string; label: string };
} = moduleExports<{
  dealChoice: { kind: string; label: string };
  mailSource: { kind: string; id: string; sender: string; subject: string; body: string; happened_at: string };
  mailSuggestions: { id: string; kind: string; activity_kind: string; activity_id: string; routing_revision: string }[];
  mailThread: { activity_id: string; sender_name: string; happened_at: string; body: string }[];
  NOW: Date;
  now: Date;
  snoozedToast: (title: string) => RegExp;
  vendorChoice: { kind: string; label: string };
}>(await import("./home-sections-fixture.ts"), {
  dealChoice: "object",
  mailSource: "object",
  mailSuggestions: "object",
  mailThread: "object",
  NOW: "object",
  now: "object",
  snoozedToast: "function",
  vendorChoice: "object",
});

async function dashboard(...args: Parameters<typeof fixtureDashboard>) {
  const fixture = await fixtureDashboard(...args);
  await fixture.page.route("**/api/engine/doc/deal-decisions", (route) =>
    route.fulfill({ json: { decisions: [], withdrawn: [], handled: [] } }),
  );
  return { ...fixture, state: fixtureState(fixture.state) };
}

type Loose = Record<string, unknown>;
type DraftRef = { id?: string; turn_id?: string; version?: number };
function draftOf(effect: object | undefined): DraftRef {
  const found = required(effect);
  if (!("draft" in found) || typeof found.draft !== "object" || found.draft === null)
    throw new Error("Expected a draft effect");
  return found.draft;
}
function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("Expected text in the test fixture");
  return value;
}
type Write = [string, Loose, ...unknown[]];
type ReviewItem = {
  source_activity?: Loose;
  item_id: string;
  title: string;
  source_id?: string;
  source_type?: string;
  action_id?: string | null;
  action_version?: number | null;
  due_on?: string | null;
  base_version: string;
  snoozed_until?: string | null;
  hold_until?: string | null;
  card_id?: string;
  suggestions?: Loose[];
  completion_review?: Loose;
  reply_draft_id?: string;
  reply_draft_status?: string;
  fallback_reply_draft?: Loose & { id: string };
  disposition?: string | null;
  state?: string;
  effect?: Loose;
};
function pushItems(state: { items: unknown[] }, ...items: object[]): void {
  state.items.push(...items);
}
function setItems(state: { items: unknown[] }, items: object[]): void {
  state.items = items;
}
type FixtureState = {
  items: ReviewItem[];
  proposals: Record<string, Loose>;
  draft: Loose & { draft_id: string; version: number; body: string };
  draftWrites: Loose[];
  cardDrops: Loose[];
  dashboardReads: number;
  draftSource: unknown;
  draftThread: unknown;
  failFirstFilingCheck?: boolean;
  filingChecks: Loose[];
  filingChoices: unknown;
  filingConflict: unknown;
  filingDeals: unknown;
  filingWrites: Loose[];
  filingReasonHint: unknown;
  filingReasonRequired: unknown;
  linkedDisposition: unknown;
  otherDraft: unknown;
  proposalEvidence: unknown;
  proposalInstruction: unknown;
  readFilingOptions: unknown;
  thread: (Loose & { body: string })[];
  unanswered: unknown;
  unavailable: boolean;
  waitForFilingCheck: unknown;
};
function fixtureState<S extends object>(state: S): FixtureState {
  // The fixture value carries fields the declared type leaves out.
  return state as S & FixtureState;
}

async function renderedText(locator: Locator): Promise<string> {
  await locator.waitFor({ state: "attached" });
  const texts = await locator.allInnerTexts();
  const [text] = texts;
  if (texts.length !== 1 || text === undefined) throw Error("Expected one element for rendered text");
  return text;
}

describe("test/home-inbox-review-browser.browser.ts", () => {
  useHomeSectionsArtifact();

  const handledPath = "/api/engine/doc/handled";
  // The value is narrowed to the type this call or fixture expects.
  const emptyNotes = { cleared: [] as unknown[], directions: [] };
  const partnerSession = {
    headers: { "x-doctorcre-partner-sign-in": "engine" },
    json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
  };
  const homeNotice = (turn: string, text: string, state = "question") => {
    const itemId = `doc_note:${turn}`;
    return step(901, "Doc needs your attention", {
      card_id: itemId,
      item_id: itemId,
      source_id: turn,
      source_type: "notification",
      kind: "doc_note",
      action_id: null,
      action_version: null,
      deal_id: null,
      kind_label: "Update",
      primary_action: "Open",
      open_url: `/doc-chats?chat=${id(900)}&turn=${turn}`,
      doc_note: {
        conversation_id: id(900),
        turn_id: turn,
        state,
        text,
        note: "Wait for the revised test fit before sending the note. ".repeat(10),
        source_href: `/deals?deal=${id(99)}`,
      },
    });
  };

  test("Home replies to two successive questions and opens the same chat with unsent text", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const ordinary: { question?: string }[] = [];
    await answerMoveQuestion(page, id(900), ordinary);
    await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
    const first = id(901);
    const second = id(902);
    const third = id(903);
    setItems(state, [homeNotice(first, "When should I remind you?"), step(904, "Check the outside survey")]);
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        json: {
          // The fixture value carries fields the declared type leaves out.
          ...dashboardOf(state.items as ReviewItem[] & Parameters<typeof dashboardOf>[0]),
          doc_notes: emptyNotes,
        },
      }),
    );
    await page.route(`**/api/engine/doc/conversations/${id(900)}*`, (route) =>
      route.fulfill({
        json: {
          conversation: { id: id(900), title: "Sample Home note", created_at: now.toISOString() },
          turns: [
            {
              id: third,
              position: 3,
              created_at: now.toISOString(),
              idempotency_key: id(909),
              home_note: true,
              question: "After the survey.",
              context: null,
              draft_review: null,
              confirmation: null,
              waiting_reason: null,
              state: "answered",
              answer: { kind: "clarification", text: "Should I hold it too?", sources: [], proposal: null },
            },
          ],
        },
      }),
    );
    const replies: Loose[] = [];
    await page.route("**/api/engine/doc/home-notes", (route) => {
      const body = route.request().postDataJSON();
      replies.push(body);
      const next = body.turn_id === first ? second : third;
      state.items[0] = homeNotice(next, next === second ? "In Central time?" : "Should I hold it too?");
      return route.fulfill({ status: 202, json: { conversation_id: id(900), turn_id: next } });
    });
    await open("/?mode=live");
    const selected = page.getByRole("region", { name: "Selected move" });
    const questionRow = page.locator(".home-move-row").filter({ hasText: "Doc has a question" });
    const reply = selected.getByRole("textbox", { name: "Reply to Doc" });
    await questionRow.click();
    await expect(selected.getByRole("button", { name: "Reply & clear" })).toBeDisabled();
    await expect(selected.getByRole("button", { name: /Snooze|Drop|Skip/ })).toHaveCount(0);
    await selected.getByRole("button", { name: "Show more" }).click();
    await expect(selected.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
    await reply.fill("Friday at ten.");
    await reply.press("Enter");
    await expect(selected.getByText("Check the outside survey", { exact: true })).toBeVisible();
    await questionRow.click();
    await expect(selected.getByText("In Central time?")).toBeVisible();
    await reply.fill("Yes, Central time.");
    await selected.getByRole("button", { name: "Reply & clear" }).click();
    await expect(selected.getByText("Check the outside survey", { exact: true })).toBeVisible();
    await questionRow.click();
    await reply.fill("Leave this as an unsent draft.");
    const homeUrl = page.url();
    await selected.getByRole("button", { name: "Open in Ask Doc" }).click();
    const dock = page.locator("#docCompanion");
    await expect(dock.getByText("Sample Home note", { exact: true }).first()).toBeVisible();
    const dockQuestion = dock.locator("textarea");
    await expect(dockQuestion).toHaveValue("Leave this as an unsent draft.");
    await expect(reply).toBeHidden();
    await dockQuestion.fill("Earlier unsent chat wording.");
    await page.keyboard.press("Escape");
    await expect(reply).toBeFocused();
    await reply.fill("New unsent Home wording.");
    await selected.getByRole("button", { name: "Open in Ask Doc" }).click();
    await expect(dockQuestion).toHaveValue("New unsent Home wording.");
    await dock.getByRole("button", { name: "Restore previous chat draft" }).click();
    await expect(dockQuestion).toHaveValue("Earlier unsent chat wording.");
    await page.keyboard.press("Escape");
    await expect(reply).toBeFocused();
    assert.equal(page.url(), homeUrl);
    assert.deepEqual(ordinary, []);
    assert.deepEqual(
      replies.map(({ action, conversation_id, turn_id, question }) => [action, conversation_id, turn_id, question]),
      [
        ["reply", id(900), first, "Friday at ten."],
        ["reply", id(900), second, "Yes, Central time."],
      ],
    );
  });

  test("The Home and dock retries target the same failed note and let the Engine settle the race", async (t) => {
    const left = await dashboard(t, 1440, "light");
    const right = await dashboard(t, 1440, "light");
    const first = id(940);
    const latest = id(941);
    const report: Loose[] = [];
    const both = Promise.withResolvers<void>();
    t.after(() => both.resolve());
    let accepted = false;
    for (const { page, open } of [left, right]) {
      await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
      const ordinary: { question?: string }[] = [];
      await answerMoveQuestion(page, id(900), ordinary);
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
        route.fulfill({
          json: {
            ...dashboardOf([
              step(942, "Check the other card"),
              ...(!accepted ? [homeNotice(first, "The Mac disconnected.", "failed")] : []),
            ]),
            doc_notes: emptyNotes,
          },
        }),
      );
      await page.route(`**/api/engine/doc/conversations/${id(900)}*`, (route) => {
        const prior = {
          id: first,
          position: 1,
          created_at: now.toISOString(),
          idempotency_key: id(943),
          home_note: true,
          question: "Hold the plan.",
          state: "failed",
          answer: null,
          context: null,
          draft_review: null,
          confirmation: null,
          waiting_reason: null,
        };
        return route.fulfill({
          json: {
            conversation: { id: id(900), title: "Sample failed Home note", created_at: now.toISOString() },
            turns: accepted ? [prior, { ...prior, id: latest, position: 2, state: "queued" }] : [prior],
          },
        });
      });
      await page.route("**/api/engine/doc/home-notes", async (route) => {
        const order = report.push(route.request().postDataJSON());
        if (order === 2) both.resolve();
        await both.promise;
        if (order === 1) {
          accepted = true;
          return route.fulfill({ status: 202, json: { conversation_id: id(900), turn_id: latest } });
        }
        return route.fulfill({ status: 409, json: { error: "turn_superseded" } });
      });
      await open("/?mode=live");
      await page.locator(".home-move-row").filter({ hasText: "Doc couldn't act on your note" }).click();
      t.after(() => assert.deepEqual(ordinary, []));
    }
    await right.page.locator(".home-focus-host").getByRole("button", { name: "Open in Ask Doc" }).click();
    const dock = right.page.locator("#docCompanion");
    await expect(dock.getByText("Hold the plan.")).toBeVisible();
    await Promise.all([
      left.page.locator(".home-focus-host").getByRole("button", { name: "Retry", exact: true }).click(),
      dock.getByRole("button", { name: "Retry", exact: true }).click(),
    ]);
    await expect.poll(() => report.length).toBe(2);
    assert.ok(
      report.every(
        ({ action, conversation_id, turn_id }) =>
          action === "retry" && conversation_id === id(900) && turn_id === first,
      ),
    );
    assert.notEqual(required(report[0]).idempotency_key, required(report[1]).idempotency_key);
    await expect
      .poll(async () => {
        const statuses = await Promise.all([left.page.locator(".home-status").ariaSnapshot(), dock.ariaSnapshot()]);
        return statuses.filter((text) => text.includes("Note left for Doc")).length;
      })
      .toBe(1);
    await expect(
      left.page.locator(".home-focus-host").getByRole("heading", { name: "Check the other card" }),
    ).toBeVisible();
  });

  test("Home handled counts an additive note once, sorts it by time, and offers its exact links", async (t) => {
    const { page, open } = await handledHome(t);
    const commercial = filing(70);
    const note = {
      conversation_id: id(900),
      turn_id: id(901),
      time: "2026-11-03T16:35:00Z",
      text: "Moved the sample follow-up to Friday.",
      source_href: `/deals?deal=${id(99)}`,
    };
    await page.route(
      (url) => url.pathname === handledPath,
      (route) =>
        route.fulfill({ json: { day: "2026-11-03", count: 1, items: [commercial], home_notes: [note, note] } }),
    );
    await open();
    await page.getByRole("button", { name: "Doc handled 2 updates today" }).click();
    const list = page.getByRole("list", { name: "Handled updates" });
    const row = list.getByRole("listitem").first();
    await expect(row).toContainText(note.text);
    await expect(row.getByRole("link", { name: "Open in Ask Doc" })).toHaveAttribute(
      "href",
      `/doc-chats?chat=${id(900)}&turn=${id(901)}`,
    );
    await expect(row.getByRole("link", { name: "Open record" })).toHaveAttribute("href", note.source_href);
    await expect(row.getByRole("button", { name: "Undo" })).toHaveCount(0);
    await expect(list.getByRole("listitem")).toHaveCount(2);
  });

  test("A late Doc notice leaves the selected card and its draft alone", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
    const live = await docSocket(page);
    setItems(state, [step(945, "Review the open estimate")]);
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        json: {
          // The fixture value carries fields the declared type leaves out.
          ...dashboardOf(state.items as ReviewItem[] & Parameters<typeof dashboardOf>[0]),
          doc_notes: emptyNotes,
        },
      }),
    );
    await open("/?mode=live");
    const host = page.locator(".home-focus-host");
    const draft = host.getByRole("textbox", { name: "Ask Doc", exact: true });
    await draft.fill("What changed in the estimate?");
    pushItems(
      state,
      homeNotice(id(946), "The plan was replaced.", "changed"),
      homeNotice(id(947), "Waiting for a linked Mac.", "waiting"),
      homeNotice(id(948), "This instruction needs approval.", "refused"),
    );
    await live.notice(id(946));
    const changed = page.locator(".home-move-row").filter({ hasText: "This changed before Doc could act" });
    await expect(changed).toBeVisible();
    await expect(draft).toHaveValue("What changed in the estimate?");
    await expect(draft).toBeFocused();
    await expect(page.locator("#docCompanion[open]")).toHaveCount(0);
    await changed.click();
    await expect(host.getByRole("link", { name: "Review current card" })).toHaveAttribute(
      "href",
      `/deals?deal=${id(99)}`,
    );
    for (const title of ["Doc is still waiting", "Doc couldn't act on your note"]) {
      await page.locator(".home-move-row").filter({ hasText: title }).click();
      await expect(host.getByRole("button", { name: "Open in Ask Doc" })).toBeVisible();
      await expect(host.getByRole("button", { name: /Retry|Snooze|Drop/ })).toHaveCount(0);
    }
  });

  async function watchForNote(page: Page) {
    const choice = {
      kind: "thread",
      key: `thread:${id(916)}`,
      title: "Sample test fit watch",
      source: "Example Studio",
      scope: [id(916)],
      href: `/doc-chats?email=${id(916)}`,
    };
    const item = {
      choice,
      id: id(915),
      version: 2,
      state: "ready",
      summary: "The drawing arrived.",
      draft: "Thanks for the drawing.",
      note: null,
      stale: false,
      checked: null,
      snoozed: null,
      docOnly: false,
      history: [],
    };
    await page.route("**/api/engine/doc/watches*", (route) =>
      route.fulfill({ json: { choices: [choice], items: [item] } }),
    );
    return item;
  }

  test("A standalone watch closes its protected editor before Home takes the note", async (t) => {
    const { page, open, state } = await dashboard(t, 390, "light");
    await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
    const item = await watchForNote(page);
    // The value is narrowed to the type this call or fixture expects.
    const doc_notes = { cleared: [] as unknown[], directions: [] };
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        // The fixture value carries fields the declared type leaves out.
        json: { ...dashboardOf(state.items as ReviewItem[] & Parameters<typeof dashboardOf>[0]), doc_notes },
      }),
    );
    const sent: Loose[] = [];
    await page.route("**/api/engine/doc/home-notes", (route) => {
      const body = route.request().postDataJSON();
      sent.push(body);
      doc_notes.cleared.push(body.target);
      return route.fulfill({ status: 202, json: { conversation_id: id(917), turn_id: id(918) } });
    });
    await open("/?mode=live");
    const highlight = page.locator(".home-ribbon-watch .watch-launch");
    await highlight.click();
    const dialog = page.getByRole("dialog", { name: "Doc watches" });
    await dialog.getByRole("button", { name: "Review draft" }).click();
    await dialog.getByLabel("Private draft").fill("Keep this draft.");
    page.once("dialog", (confirm) => confirm.dismiss());
    await dialog.getByRole("button", { name: "Leave note", exact: true }).click();
    await expect(dialog.getByLabel("Private draft")).toHaveValue("Keep this draft.");
    page.once("dialog", (confirm) => confirm.accept());
    await dialog.getByRole("button", { name: "Leave note", exact: true }).click();
    await expect(dialog).toBeHidden();
    const input = page.getByRole("textbox", { name: "Ask Doc" });
    await expect(input).toBeFocused();
    await input.fill("Pause this watch.");
    await page.getByRole("button", { name: "Leave note & clear" }).click();
    await expect(page.getByText("Note left for Doc", { exact: true })).toBeVisible();
    await expect(highlight).toHaveCount(0);
    assert.deepEqual(
      sent.map(({ target }) => target),
      [{ kind: "watch", id: item.id, version: 2 }],
    );
  });

  test("Home shows the exact private direction on a standalone watch", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
    const watch = await watchForNote(page);
    const text = "Wait for the stamped drawing before following up.";
    const doc_notes = {
      // The value is narrowed to the type this call or fixture expects.
      cleared: [] as unknown[],
      directions: [
        {
          target: { kind: "watch", id: watch.id, version: 1 },
          text: "Obsolete watch direction.",
          conversation_id: id(919),
        },
        { target: { kind: "watch", id: watch.id, version: 2 }, text, conversation_id: id(920) },
      ],
    };
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        // The fixture value carries fields the declared type leaves out.
        json: { ...dashboardOf(state.items as ReviewItem[] & Parameters<typeof dashboardOf>[0]), doc_notes },
      }),
    );
    await open("/?mode=live");
    await page.locator(".home-ribbon-watch .watch-launch").click();
    await page
      .getByRole("dialog", { name: "Doc watches" })
      .getByRole("button", { name: "Leave note", exact: true })
      .click();
    const host = page.locator(".home-focus-host");
    await expect(host.getByText(text, { exact: false })).toBeVisible();
    await expect(host.getByText("Obsolete watch direction.", { exact: false })).toHaveCount(0);
  });

  test("A refused watch note keeps its text and resubmits only against the reviewed revision", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
    const watch = await watchForNote(page);
    // The value is narrowed to the type this call or fixture expects.
    const doc_notes = { cleared: [] as unknown[], directions: [] };
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        // The fixture value carries fields the declared type leaves out.
        json: { ...dashboardOf(state.items as ReviewItem[] & Parameters<typeof dashboardOf>[0]), doc_notes },
      }),
    );
    const sent: Loose[] = [];
    await page.route("**/api/engine/doc/home-notes", (route) => {
      const body = route.request().postDataJSON();
      sent.push(body);
      if (body.target.version !== watch.version)
        return route.fulfill({ status: 409, json: { error: "version_conflict" } });
      doc_notes.cleared.push(body.target);
      return route.fulfill({ status: 202, json: { conversation_id: id(917), turn_id: id(918) } });
    });
    await open("/?mode=live");
    await page.locator(".home-ribbon-watch .watch-launch").click();
    await page
      .getByRole("dialog", { name: "Doc watches" })
      .getByRole("button", { name: "Leave note", exact: true })
      .click();
    const host = page.locator(".home-focus-host");
    await expect(host.getByText(watch.summary, { exact: true })).toBeVisible();
    const input = host.getByRole("textbox", { name: "Ask Doc" });
    const leave = host.getByRole("button", { name: "Leave note & clear" });
    const text = "Pause this watch until Friday.";
    await input.fill(text);
    watch.version = 3;
    watch.summary = "The stamped drawing arrived.";
    await leave.click();
    await expect(page.getByText("This card changed. Your note was kept.", { exact: true })).toBeVisible();
    await expect(host.getByText(watch.summary, { exact: true })).toBeVisible();
    await expect(input).toHaveValue(text);
    assert.equal(sent.length, 1);
    await leave.click();
    await expect(page.getByText("Note left for Doc", { exact: true })).toBeVisible();
    assert.deepEqual(
      sent.map(({ target, question }) => [target, question]),
      [
        [{ kind: "watch", id: watch.id, version: 2 }, text],
        [{ kind: "watch", id: watch.id, version: 3 }, text],
      ],
    );
    assert.notEqual(required(sent[0]).idempotency_key, required(sent[1]).idempotency_key);
  });

  for (const member of ["draft", "filing"]) {
    test(`Home shows the exact private direction on the selected ${member}`, async (t) => {
      const { page, open, state } = await dashboard(t, 1440, "light");
      await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
      const first = {
        proposal_id: id(921),
        activity_id: id(923),
        subject: "First test-fit message",
        activity_kind: "email",
        kind: "file_to_deal",
        display_group: "both",
        routing_revision: "first-r1",
        filing_choices: [dealChoice],
      };
      const second = {
        ...first,
        proposal_id: id(922),
        activity_id: id(924),
        subject: "Second test-fit message",
        routing_revision: "second-r1",
      };
      const item = { ...draftCard(), filing_members: [first, second] };
      setItems(state, [item]);
      state.proposals = Object.fromEntries(
        [first, second].map((row) => [
          row.proposal_id,
          {
            kind: row.kind,
            filing_choices: row.filing_choices,
            routing_revision: row.routing_revision,
            source_activity: {
              kind: "email",
              id: row.activity_id,
              subject: row.subject,
              happened_at: now.toISOString(),
            },
          },
        ]),
      );
      const anchor = { item_id: item.item_id, base_version: item.base_version };
      const draft = { kind: "reply_draft", ...anchor, id: state.draft.draft_id, version: state.draft.version };
      const filing = {
        kind: "proposal",
        ...anchor,
        proposal_id: second.proposal_id,
        activity_id: second.activity_id,
        routing_revision: second.routing_revision,
      };
      const text = "Keep the revised test fit private.";
      const doc_notes = {
        // The value is narrowed to the type this call or fixture expects.
        cleared: [] as unknown[],
        directions: [{ target: member === "draft" ? draft : filing, text, conversation_id: id(925) }],
      };
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
        route.fulfill({
          // The fixture value carries fields the declared type leaves out.
          json: { ...dashboardOf(state.items as ReviewItem[] & Parameters<typeof dashboardOf>[0]), doc_notes },
        }),
      );
      await open("/?mode=live");
      const host = page.locator(".home-focus-host");
      const picker = host.getByRole("combobox", { name: "Decision", exact: true });
      await picker.selectOption(member === "draft" ? draft.id : second.proposal_id);
      await expect(host.getByText(text, { exact: false })).toBeVisible();
      await picker.selectOption(first.proposal_id);
      await expect(host.getByText(text, { exact: false })).toHaveCount(0);
    });
  }

  test("Leaving a note on the second filing preserves its sibling and saved reply", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
    const first = {
      proposal_id: id(921),
      activity_id: id(923),
      subject: "First test-fit message",
      activity_kind: "email",
      kind: "file_to_deal",
      display_group: "both",
      routing_revision: "first-r1",
      filing_choices: [dealChoice],
    };
    const second = {
      ...first,
      proposal_id: id(922),
      activity_id: id(924),
      subject: "Second test-fit message",
      routing_revision: "second-r1",
    };
    const item = { ...draftCard(), filing_members: [first, second] };
    setItems(state, [item]);
    state.proposals = Object.fromEntries(
      [first, second].map((row) => [
        row.proposal_id,
        {
          kind: row.kind,
          filing_choices: row.filing_choices,
          routing_revision: row.routing_revision,
          source_activity: { kind: "email", id: row.activity_id, subject: row.subject, happened_at: now.toISOString() },
        },
      ]),
    );
    // The value is narrowed to the type this call or fixture expects.
    const doc_notes = { cleared: [] as unknown[], directions: [] };
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        // The fixture value carries fields the declared type leaves out.
        json: { ...dashboardOf(state.items as ReviewItem[] & Parameters<typeof dashboardOf>[0]), doc_notes },
      }),
    );
    const sent: Loose[] = [];
    await page.route("**/api/engine/doc/home-notes", (route) => {
      const body = route.request().postDataJSON();
      sent.push(body);
      doc_notes.cleared.push(body.target);
      return route.fulfill({ status: 202, json: { conversation_id: id(925), turn_id: id(926) } });
    });
    await open("/?mode=live");
    const host = page.locator(".home-focus-host");
    const picker = host.getByRole("combobox", { name: "Decision", exact: true });
    await picker.selectOption(second.proposal_id);
    await host.getByRole("textbox", { name: "Ask Doc" }).fill("Hold this second email for the revised floor plan.");
    await host.getByRole("button", { name: "Leave note & clear" }).click();
    await expect(page.getByText("Note left for Doc", { exact: true })).toBeVisible();
    await expect(picker.locator("option", { hasText: second.subject })).toHaveCount(0);
    await expect(picker.locator("option", { hasText: first.subject })).toHaveCount(1);
    await picker.selectOption(state.draft.draft_id);
    await expect(host.getByText(state.draft.body, { exact: true })).toBeVisible();
    assert.deepEqual(
      sent.map(({ target }) => target),
      [
        {
          kind: "proposal",
          item_id: item.item_id,
          base_version: item.base_version,
          proposal_id: second.proposal_id,
          activity_id: second.activity_id,
          routing_revision: second.routing_revision,
        },
      ],
    );
  });

  test("A note on a dirty reply binds the saved revision and keeps the draft when the card returns", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "dark");
    await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
    const item = draftCard();
    setItems(state, [item]);
    // The value is narrowed to the type this call or fixture expects.
    const doc_notes = { cleared: [] as unknown[], directions: [] };
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        // The fixture value carries fields the declared type leaves out.
        json: { ...dashboardOf(state.items as ReviewItem[] & Parameters<typeof dashboardOf>[0]), doc_notes },
      }),
    );
    const sent: Loose[] = [];
    await page.route("**/api/engine/doc/home-notes", (route) => {
      const body = route.request().postDataJSON();
      sent.push(body);
      doc_notes.cleared.push(body.target);
      return route.fulfill({ status: 202, json: { conversation_id: id(927), turn_id: id(928) } });
    });
    await open("/?mode=live");
    const host = page.locator(".home-focus-host");
    await host.getByRole("button", { name: "Edit", exact: true }).first().click();
    await host.getByRole("textbox", { name: "Subject", exact: true }).fill("Unsaved wording stays here");
    await host.getByRole("button", { name: "Leave note", exact: true }).click();
    await host.getByRole("textbox", { name: "Leave note", exact: true }).fill("Hold this reply for the signed plan.");
    await host.getByRole("button", { name: "Leave note & clear" }).click();
    await expect(page.getByText("Note left for Doc", { exact: true })).toBeVisible();
    doc_notes.cleared.length = 0;
    await page.reload();
    await expect(host.getByRole("textbox", { name: "Subject", exact: true })).toHaveValue("Unsaved wording stays here");
    assert.deepEqual(
      sent.map(({ target }) => target),
      [
        {
          kind: "reply_draft",
          item_id: item.item_id,
          base_version: item.base_version,
          id: state.draft.draft_id,
          version: state.draft.version,
        },
      ],
    );
    assert.deepEqual(state.draftWrites, []);
  });

  test("A private deal decision and a quiet vendor clear independently", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "dark");
    await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
    const decision = {
      kind: "inbound",
      key: "sample-deal-decision",
      digest: "a".repeat(64),
      deal_id: id(99),
      deal_name: "Example Dental",
      reason: "Review the revised size",
      source: { kind: "email", activity_id: id(932) },
      basis_hash: null,
      comparisons: [],
      covered: [],
      effects: [],
      evidence: [],
      questions: [],
    };
    const quiet = {
      subject_type: "vendor",
      subject_id: id(933),
      party_id: id(934),
      name: "Example Surveyors",
      owner: "joe",
      last_contact_on: null,
      last_contact_kind: null,
      last_contact_summary: null,
      days_overdue: 3,
      due_on: "2026-11-02",
      open_url: `/vendors?record=${id(933)}`,
    };
    // The value is narrowed to the type this call or fixture expects.
    const doc_notes = { cleared: [] as unknown[], directions: [] };
    setItems(state, []);
    await page.route("**/api/engine/doc/deal-decisions", (route) =>
      route.fulfill({ json: { decisions: [decision], handled: [], withdrawn: [] } }),
    );
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        json: {
          // The fixture value carries fields the declared type leaves out.
          ...dashboardOf(state.items as ReviewItem[] & Parameters<typeof dashboardOf>[0]),
          quiet_follow_ups: [quiet],
          doc_notes,
        },
      }),
    );
    const sent: Loose[] = [];
    await page.route("**/api/engine/doc/home-notes", (route) => {
      const body = route.request().postDataJSON();
      sent.push(body);
      doc_notes.cleared.push(body.target);
      return route.fulfill({ status: 202, json: { conversation_id: id(935), turn_id: id(936) } });
    });
    await open("/?mode=live");
    const queue = page.getByRole("region", { name: "Your Moves" });
    const host = page.locator(".home-focus-host");
    await queue.getByRole("button", { name: /Review the revised size/ }).click();
    await expect(host.getByText(/Doc can save an explicit note to Example Dental/)).toBeVisible();
    await host.getByRole("textbox", { name: "Ask Doc", exact: true }).fill("Wait for the final area measurement.");
    await host.getByRole("button", { name: "Leave note & clear" }).click();
    await expect(queue.getByRole("button", { name: /Review the revised size/ })).toHaveCount(0);
    await expect(host.getByRole("heading", { name: "Example Surveyors", exact: true })).toBeVisible();
    const leave = host.getByRole("button", { name: "Leave note & clear" });
    await expect(leave).toBeDisabled();
    await host.getByRole("textbox", { name: "Ask Doc", exact: true }).fill("Check back next month.");
    await leave.click();
    await expect(queue.getByRole("button", { name: /Example Surveyors/ })).toHaveCount(0);
    assert.deepEqual(
      sent.map(({ target }) => target),
      [
        { kind: "decision", key: decision.key, digest: decision.digest },
        {
          kind: "quiet",
          subject_type: "vendor",
          subject_id: quiet.subject_id,
          party_id: quiet.party_id,
          due_on: quiet.due_on,
          last_contact_on: null,
        },
      ],
    );
  });

  test("Home shows the partner’s direction and prefills Edit without saving the suggestion", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
    const proposal = { ...mailSuggestions[1], routing_revision: "current-r2" };
    const item = {
      ...mailCard,
      suggestions: [proposal],
      merged_source_ids: [proposal.id],
      item_id: `suggestion:${proposal.id}`,
      source_id: proposal.id,
    };
    setItems(state, [item]);
    const text = "Request a revised drawing with doors marked.";
    const doc_notes = {
      // The value is narrowed to the type this call or fixture expects.
      cleared: [] as unknown[],
      directions: [
        {
          target: {
            kind: "proposal",
            item_id: item.item_id,
            base_version: item.base_version,
            proposal_id: proposal.id,
            activity_id: proposal.activity_id ?? null,
            routing_revision: proposal.routing_revision,
          },
          conversation_id: id(937),
          text,
        },
      ],
    };
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      route.fulfill({
        // The fixture value carries fields the declared type leaves out.
        json: { ...dashboardOf(state.items as ReviewItem[] & Parameters<typeof dashboardOf>[0]), doc_notes },
      }),
    );
    const writes: string[] = [];
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        (request.url().endsWith("/decision") ||
          (request.url().endsWith("/mcp") && request.postDataJSON()?.params?.name === "decide-engine-home-proposal"))
      )
        writes.push(request.url());
    });
    await open("/?mode=live");
    const host = page.locator(".home-focus-host");
    await expect(host.getByText("Your direction", { exact: true })).toBeVisible();
    await host.getByRole("button", { name: "Edit suggestion" }).click();
    await expect(host.getByRole("textbox", { name: "Next step" })).toHaveValue(text);
    assert.deepEqual(writes, []);
  });

  // The tuple or lookup type is narrower than inference gives here.
  for (const [width, height] of ([] as [number, number][]).concat([
    [1280, 640],
    [1440, 900],
    [390, 844],
  ])) {
    for (const theme of ["light", "dark", "assist"]) {
      test(`Home note footer stays reachable at ${width}×${height} in ${theme}`, async (t) => {
        const { page, open, state } = await dashboard(t, width, theme === "dark" ? "dark" : "light");
        await page.setViewportSize({ width, height });
        await page.route("**/auth/session", (route) => route.fulfill(partnerSession));
        if (theme === "assist") await page.addInitScript(() => localStorage.setItem("dealroom-color-assist", "on"));
        setItems(state, [
          step(920, "Confirm the test fit", {
            why: "Check the doors and access before reviewing the plan. ".repeat(30),
          }),
        ]);
        let doc_notes: { cleared: unknown[]; directions: unknown[] };
        await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
          route.fulfill({
            // The fixture value carries fields the declared type leaves out.
            json: { ...dashboardOf(state.items as ReviewItem[] & Parameters<typeof dashboardOf>[0]), doc_notes },
          }),
        );
        const showMove = async () => {
          await open("/?mode=live");
          if (width === 390) await page.locator(".home-move-row").filter({ hasText: "Confirm the test fit" }).click();
        };
        const host = page.locator(".home-focus-host");
        const screenshots = process.env.HOME_NOTE_SCREENSHOTS;
        if (screenshots) {
          await showMove();
          await expect(host.getByRole("button", { name: "Ask", exact: true })).toBeVisible();
          await page.screenshot({ path: join(screenshots, `before-${width}-${theme}.png`), animations: "disabled" });
        }
        doc_notes = emptyNotes;
        await showMove();
        const field = host.getByRole("textbox", { name: "Ask Doc" });
        const leave = host.getByRole("button", { name: "Leave note & clear" });
        const primary = host.getByRole("button", { name: "Mark done", exact: true });
        await expect(leave).toBeDisabled();
        await field.fill("Hold until the revised plans arrive.");
        await expect(leave).toBeEnabled();
        await page.evaluate(() => document.fonts.ready.then(() => null));
        await animationsSettled(page);
        if (width === 390) {
          await page.evaluate(() => {
            const viewport = window.visualViewport;
            if (viewport === null) throw new Error("Expected a visual viewport");
            Object.defineProperty(viewport, "height", { configurable: true, value: innerHeight - 290 });
            viewport.dispatchEvent(new Event("resize"));
          });
          assert.ok(required(await leave.boundingBox()).height >= 44);
          assert.ok(required(await field.boundingBox()).height >= 44);
          await expect
            .poll(async () => {
              const rect = required(await leave.boundingBox());
              return Math.round(rect.y + rect.height);
            })
            .toBeLessThanOrEqual(height - 290);
        }
        await expect(primary).toBeInViewport();
        const viewport = host.locator(".v2-pane-body");
        const before = await leave.boundingBox();
        await viewport.evaluate((node) => node.scrollTo(0, node.scrollHeight));
        assert.deepEqual(await leave.boundingBox(), before);
        assert.equal(
          await host.evaluate(
            (node) =>
              [...node.querySelectorAll(".v2-pane, .v2-sheet, .v2-pane-body")].filter(
                (child) =>
                  /auto|scroll/.test(getComputedStyle(child).overflowY) && child.scrollHeight > child.clientHeight,
              ).length,
          ),
          1,
        );
        if (screenshots)
          await page.screenshot({ path: join(screenshots, `after-${width}-${theme}.png`), animations: "disabled" });
      });
    }
  }
  type Filing = Loose & {
    effect: { kind: string; change_id: string; effect_key?: string };
    subject: string;
    state: string;
    time: string;
    destination: { deal_id: string; name: string };
    source: { activity_id: string; href: string };
  };
  const filing = (number: number, fields: Loose = {}): Filing => ({
    effect: { kind: "mail_link", change_id: String(number) },
    time: "2026-11-03T15:35:00Z",
    subject: "Revised floor plan",
    destination: { deal_id: id(99), name: "Example Dental" },
    reason: "conversation",
    source: { activity_id: id(number), href: `/doc-chats?email=${id(number)}` },
    state: "applied",
    ...fields,
  });

  async function handledHome(
    t: TestContext,
    {
      width = 1440,
      previous = [],
      week = [],
      items = [],
      unavailable = false,
      readOnly = false,
      olderEngine = false,
      pause,
    }: {
      width?: number;
      olderEngine?: boolean;
      previous?: Filing[];
      week?: Filing[];
      items?: Filing[];
      unavailable?: boolean;
      readOnly?: boolean;
      pause?: PromiseWithResolvers<void>;
    } = {},
  ) {
    const { page, open, state } = await dashboard(t, width, "dark", "Pacific/Honolulu");
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    if (readOnly)
      await page.route("**/auth/session", (route) =>
        route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic", read_only: true } }),
      );
    const reads: unknown[] = [];
    await page.route(
      (url) => url.pathname === handledPath,
      async (route) => {
        const params = new URL(route.request().url()).searchParams;
        const day = params.get("day");
        const weekAsked = params.get("days") === "7";
        const lastWeek = weekAsked && !olderEngine;
        reads.push(weekAsked ? "week" : day);
        await pause?.promise;
        if (unavailable) return route.fulfill({ status: 503, json: { error: "database_unavailable" } });
        if (day) assert.equal(day, "2026-11-02");
        const rows = day ? previous : lastWeek ? [...items, ...week] : items;
        return route.fulfill({
          json: {
            day: day ?? "2026-11-03",
            ...(lastWeek && { since: "2026-10-28" }),
            count: rows.filter((row) => row.state === "applied").length,
            items: rows,
          },
        });
      },
    );
    return { page, open: () => open("/?mode=live"), reads, state };
  }

  test("Home handled filings load independently and Undo refreshes the selected workspace", async (t) => {
    const first = filing(70);
    const second = filing(71, { subject: "Lease comments", reason: "compound" });
    const pause = Promise.withResolvers<void>();
    const saving = Promise.withResolvers<void>();
    t.after(() => {
      pause.resolve();
      saving.resolve();
    });
    const { page, open, reads, state } = await handledHome(t, { items: [first, second], pause });
    const writes: Loose[] = [];
    let dealReads = 0;
    await page.route("**/api/engine/deals/home-context", (route) => {
      dealReads++;
      return route.fulfill({ json: { deals: [] } });
    });
    await page.route(`**${handledPath}/undo`, async (route) => {
      assert.equal(route.request().method(), "POST");
      writes.push(route.request().postDataJSON());
      await saving.promise;
      first.state = "undone";
      pushItems(state, step(73, "Review the restored filing"));
      return route.fulfill({ json: { effect: first.effect, state: "undone" } });
    });

    await open();
    const move = page.locator(".home-move-row").filter({ hasText: "Ask the surveyor for pricing" });
    await move.click();
    const selected = page.getByRole("region", { name: "Selected move" });
    await expect(selected).toContainText("Ask the surveyor for pricing");
    await expect.poll(() => reads.length).toBe(1);
    const before = await page.title();
    assert.match(text(before), /^\(\d+\)/);
    await expect.poll(() => dealReads).toBeGreaterThan(0);
    const dashboardBefore = fixtureState(state).dashboardReads;
    const dealsBefore = dealReads;
    pause.resolve();

    const trigger = page.getByRole("button", { name: "Doc handled 2 updates today" });
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText(first.subject, { exact: true })).toHaveCount(0);
    await trigger.click();
    await expect(page.getByRole("dialog", { name: "Doc’s handled updates" })).toHaveCount(0);
    const row = page.getByRole("listitem").filter({ hasText: first.subject });
    await expect(row.getByRole("link", { name: first.destination.name })).toHaveAttribute(
      "href",
      `/deals?deal=${id(99)}`,
    );
    await expect(row.getByText("Same thread", { exact: false })).toBeVisible();
    await expect(row.getByText("9:35 AM CT")).toBeVisible();
    await expect(row.getByRole("link", { name: "Open email" })).toHaveAttribute("href", first.source.href);
    await expect(page.getByText("Matched deal", { exact: false })).toBeVisible();

    await row.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(row.getByRole("button", { name: "Undoing…" })).toBeDisabled();
    await expect.poll(() => writes.length).toBe(1);
    assert.deepEqual(required(writes[0]).effect, first.effect);
    assert.match(
      text(required(writes[0]).idempotency_key),
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i,
    );
    saving.resolve();
    await expect(row.getByText("Undone", { exact: true })).toBeVisible();
    assert.ok(reads.length > 1);
    await expect(page.locator(".home-move-row").filter({ hasText: "Review the restored filing" })).toBeVisible();
    assert.ok(fixtureState(state).dashboardReads > dashboardBefore);
    await expect.poll(() => dealReads).toBeGreaterThan(dealsBefore);
    await expect(page).toHaveTitle(before.replace(/^\((\d+)\)/, (_, count) => `(${Number(count) + 1})`));
    const updated = page.getByRole("button", { name: "Doc handled 1 update today" });
    await updated.click();
    await expect(updated).toBeFocused();
    await expect(selected).toContainText("Ask the surveyor for pricing");
  });

  for (const width of [1440, 390]) {
    test(`Home opens and undoes verified facts and call notes at ${width}px`, async (t) => {
      const vendor = filing(70, {
        effect: { kind: "vendor_facts", source_activity_id: id(70) },
        destinations: [{ vendor_id: id(97), name: "Example Vendor" }],
        reason: "vendor_facts",
      });
      const first = filing(71, {
        effect: { kind: "call_effect", source_session_id: id(96), effect_key: "log:1" },
        subject: "The surveyor confirmed the site visit",
        source: { activity_id: id(71), href: `/deals?deal=${id(99)}&tab=activity&activity=${id(71)}` },
        reason: "log_call",
      });
      const second = {
        ...first,
        effect: { ...first.effect, effect_key: "log:2" },
        subject: "The landlord will send the floor plan",
      };
      const items = [vendor, first, second];
      const { page, open, reads } = await handledHome(t, { width, items });
      const writes: Loose[] = [];
      await page.route(`**${handledPath}/undo`, (route) => {
        const request = route.request().postDataJSON();
        writes.push(request);
        const item = required(
          items.find(
            ({ effect }) => effect.kind === request.effect.kind && effect.effect_key === request.effect.effect_key,
          ),
        );
        assert.deepEqual(request.effect, item.effect);
        item.state = "undone";
        return route.fulfill({ json: { effect: item.effect, state: "undone" } });
      });
      await open();
      await page.getByRole("button", { name: "Doc handled 3 updates today" }).click();
      const list = page.getByRole("list", { name: "Handled updates" });
      const vendorRow = list.getByRole("listitem").filter({ hasText: "Verified vendor facts" });
      await expect(vendorRow.getByRole("link", { name: "Example Vendor" })).toHaveAttribute(
        "href",
        `/vendors?record=${id(97)}`,
      );
      await expect(list.getByText(second.subject, { exact: true })).toBeVisible();
      if (process.env.HOME_CARD_SCREENSHOTS) {
        await animationsSettled(page);
        await page.screenshot({ path: join(process.env.HOME_CARD_SCREENSHOTS, `handled-call-notes-${width}.png`) });
      }
      for (const note of [second, first]) {
        const row = list.getByRole("listitem").filter({ hasText: note.subject });
        await expect(row.getByText(note.subject, { exact: true })).toBeVisible();
        await expect(row.getByRole("link", { name: "Open call" })).toHaveAttribute("href", note.source.href);
        const button = row.getByRole("button", { name: "Undo" });
        await expect(button).toHaveAccessibleDescription(note.subject);
        await button.click();
        await expect(row.getByText("Undone", { exact: true })).toBeVisible();
      }
      await vendorRow.getByRole("button", { name: "Undo" }).click();
      await expect(vendorRow.getByText("Undone", { exact: true })).toBeVisible();
      assert.deepEqual(
        writes.map(({ effect }) => effect),
        [second.effect, first.effect, vendor.effect],
      );
      const keys = writes.map(({ idempotency_key }) => idempotency_key);
      for (const key of keys) assert.match(text(key), /^[a-f0-9-]{36}$/);
      assert.equal(new Set(keys).size, 3);
      assert.ok(reads.length >= 4);
    });
  }

  test("Home opens a handled call report without a summary", async (t) => {
    const call = filing(71, {
      effect: { kind: "call_effect", source_session_id: id(96), effect_key: "step:1" },
      subject: "Call follow-up",
      source: { activity_id: id(71), href: `/deals?deal=${id(99)}&tab=activity&activity=${id(71)}` },
      reason: "next_step",
    });
    const { page, open } = await handledHome(t, { items: [call] });
    const deal = { id: id(99), deal_id: id(99), name: "Example Dental", phase: "research", owner: "joe" };
    await page.route(
      (url) => url.pathname === "/deals" && !url.searchParams.has("mode"),
      (route) => {
        const url = new URL(route.request().url());
        url.searchParams.set("mode", "live");
        return route.fulfill({ status: 302, headers: { location: url.href } });
      },
    );
    await page.route("**/mcp", (route) => {
      const request = route.request().postDataJSON();
      if (request.params?.name !== "get-deal-room") return route.fallback();
      assert.equal(request.params.arguments.deal, deal.id);
      const detail = {
        ...deal,
        correspondence: [],
        email_follow_ups: [],
        thread: [],
        activities: [{ id: id(71), kind: "call", summary: null, actor: "joe", occurred_at: call.time }],
      };
      return route.fulfill({
        json: {
          jsonrpc: "2.0",
          id: request.id,
          result: { content: [{ type: "text", text: JSON.stringify(detail) }] },
        },
      });
    });
    await open();
    await page.getByRole("button", { name: "Doc handled 1 update today" }).click();
    await page.getByRole("link", { name: "Open call" }).click();
    const report = page.getByRole("region", { name: "Call", exact: true });
    await expect(report).toBeVisible();
    await expect(report.locator("time")).toHaveAttribute("datetime", call.time);
    await expect(page.getByText("No emails.", { exact: true })).toBeHidden();
  });

  test("Home handled Undo retries the same intent and reports a changed filing", async (t) => {
    const first = filing(70);
    const second = filing(71, { subject: "Lease comments" });
    const { page, open } = await handledHome(t, { items: [first, second] });
    const writes: Loose[] = [];
    await page.route(`**${handledPath}/undo`, (route) => {
      const input = route.request().postDataJSON();
      writes.push(input);
      if (writes.length === 1) return route.fulfill({ status: 503, json: { error: "database_unavailable" } });
      if (input.effect.change_id === second.effect.change_id) {
        second.state = "changed";
        return route.fulfill({ status: 409, json: { error: "version_conflict" } });
      }
      first.state = "undone";
      return route.fulfill({ json: { effect: first.effect, state: "undone", replayed: true } });
    });
    await open();
    await page.getByRole("button", { name: "Doc handled 2 updates today" }).click();
    const row = page.getByRole("listitem").filter({ hasText: first.subject });
    await row.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(row.getByRole("alert")).toContainText("Could not confirm");
    await row.getByRole("button", { name: "Retry Undo" }).click();
    await expect(row.getByText("Undone", { exact: true })).toBeVisible();
    const other = page.getByRole("listitem").filter({ hasText: second.subject });
    await other.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(other.getByRole("alert")).toContainText("This filing changed");
    await expect(other.getByRole("link", { name: "Open email" })).toBeVisible();
    await expect(other.getByText("Undone", { exact: true })).toHaveCount(0);
    assert.equal(writes.length, 3);
    assert.deepEqual(writes[1], writes[0]);
    assert.deepEqual(required(writes[2]).effect, second.effect);
    assert.notEqual(required(writes[2]).idempotency_key, required(writes[0]).idempotency_key);
  });

  test("Home handled Undo refreshes the feed and count when a filing is no longer available", async (t) => {
    const first = filing(70);
    const items = [first, filing(71, { subject: "Lease comments" })];
    const { page, open, reads, state } = await handledHome(t, { items });
    let writes = 0;
    await page.route(`**${handledPath}/undo`, (route) => {
      if (++writes === 1) return route.fulfill({ status: 503, json: { error: "database_unavailable" } });
      items.shift();
      return route.fulfill({ status: 404, json: { error: "not_found" } });
    });

    await open();
    await page.getByRole("button", { name: "Doc handled 2 updates today" }).click();
    const row = page.getByRole("listitem").filter({ hasText: first.subject });
    const dashboardBefore = fixtureState(state).dashboardReads;
    const refresh = Promise.withResolvers<void>();
    t.after(() => refresh.resolve());
    await page.route(
      (url) => url.pathname === handledPath,
      async (route) => {
        await refresh.promise;
        await route.fallback();
      },
    );
    await row.getByRole("button", { name: "Undo", exact: true }).click();
    await row.getByRole("button", { name: "Retry Undo" }).click();
    await expect(page.getByRole("alert")).toHaveText("This filing is no longer available.");
    await expect(page.getByRole("button", { name: "Doc handled 1 update today" })).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toHaveCount(1);
    required(items[0]).subject = "Revised lease comments";
    refresh.resolve();
    await expect(page.getByText(required(items[0]).subject, { exact: true })).toBeVisible();
    assert.equal(reads.length, 2);
    await expect.poll(() => fixtureState(state).dashboardReads).toBeGreaterThan(dashboardBefore);
    assert.equal(writes, 2);
  });

  test("Home handled filings show unavailable instead of a false zero", async (t) => {
    const { page, open, reads } = await handledHome(t, { unavailable: true });
    await open();
    await expect(page.getByText("Doc's handled updates are unavailable right now.")).toBeVisible();
    await expect(page.getByRole("button", { name: /Doc handled \d+ updates?/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect.poll(() => reads.length).toBe(2);
  });

  test("Home handled filings open a phone sheet and leave the first move in place", async (t) => {
    const items = [filing(70), filing(71, { subject: "Lease comments" }), filing(72, { subject: "Site plan" })];
    const { page, open } = await handledHome(t, { width: 390, items });
    await open();
    const trigger = page.getByRole("button", { name: "Doc handled 3 updates today" });
    const move = page.locator(".home-move-row").first();
    await expect(move).toBeInViewport({ ratio: 1 });
    const before = await move.boundingBox();
    await trigger.press("Enter");

    const sheet = page.getByRole("dialog", { name: "Doc’s handled updates" });
    const close = sheet.getByRole("button", { name: "Close", exact: true });
    await expect(sheet).toBeVisible();
    await expect(close).toBeFocused();
    assert.equal(required(await move.boundingBox()).y, required(before).y);
    await expect(move).toBeInViewport({ ratio: 1 });

    const dismissals = [() => page.keyboard.press("Escape"), () => close.click(), () => page.mouse.click(4, 4)];
    for (const dismiss of dismissals) {
      await dismiss();
      await expect(sheet).toBeHidden();
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      await expect(trigger).toBeFocused();
      if (dismiss !== dismissals.at(-1)) await trigger.press("Space");
    }
  });

  test("Home handled filing links and controls meet the phone touch target", async (t) => {
    const item = filing(70);
    const width = 390;
    const { page, open } = await handledHome(t, { width, items: [item] });
    await open();
    await page.getByRole("button", { name: "Doc handled 1 update today" }).click();
    const controls = [
      page.getByRole("link", { name: item.destination.name, exact: true }),
      page.getByRole("link", { name: "Open email" }),
      page.getByRole("button", { name: "Undo", exact: true }),
      page.getByRole("button", { name: "Today", exact: true }),
      page.getByRole("button", { name: "Yesterday", exact: true }),
      page.getByRole("button", { name: "This week", exact: true }),
      page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }),
    ];
    for (const control of controls) {
      assert.ok(
        required((await control.boundingBox())?.height) >= controlFloor(width),
        `${await control.textContent()} touch target`,
      );
    }
  });

  test("Home handled filings fall back to the week from an empty Central day on a phone and return keyboard focus", async (t) => {
    const earlier = filing(70, {
      time: "2026-11-02T06:15:00Z",
      subject: `${"An unbroken subject ".repeat(15)}ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMNOPQRSTUVWXYZ`,
      state: "changed",
    });
    const { page, open, reads } = await handledHome(t, { width: 390, week: [earlier] });
    await open();
    const trigger = page.getByRole("button", { name: "Doc’s handled updates from this week" });
    await trigger.focus();
    await trigger.press("Enter");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("Changed", { exact: true })).toBeVisible();
    await expect(page.getByText("Mon 12:15 AM CT")).toBeVisible();
    assert.deepEqual(reads, [null, "week"]);
    assert.ok(await page.locator(".home-queue").evaluate((queue) => queue.scrollWidth === queue.clientWidth));
    const today = page.getByRole("button", { name: "Today", exact: true });
    await today.click();
    await expect(page.getByText("No handled updates today.")).toBeVisible();
    await today.press("Escape");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(trigger).toBeFocused();
    await trigger.press("Space");
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  test("Home handled filings keep the week's updates and their Undo when today is quiet", async (t) => {
    const earlier = filing(70, { time: "2026-10-30T15:00:00Z" });
    const { page, open, reads } = await handledHome(t, { week: [earlier], previous: [] });
    const writes: Loose[] = [];
    await page.route(`**${handledPath}/undo`, (route) => {
      writes.push(route.request().postDataJSON());
      earlier.state = "undone";
      return route.fulfill({ json: { effect: earlier.effect, state: "undone" } });
    });
    await open();
    await page.getByRole("button", { name: "Doc handled 1 update this week" }).click();
    await expect(page.getByRole("button", { name: "This week", exact: true })).toHaveAttribute("aria-pressed", "true");
    const row = page.getByRole("listitem").filter({ hasText: earlier.subject });
    await expect(row.getByText("Fri 10:00 AM CT")).toBeVisible();
    await row.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(row.getByText("Undone", { exact: true })).toBeVisible();
    assert.deepEqual(required(writes[0]).effect, earlier.effect);
    await page.getByRole("button", { name: "Yesterday", exact: true }).click();
    await expect(page.getByText("No handled updates yesterday.")).toBeVisible();
    assert.deepEqual(reads.slice(0, 2), [null, "week"]);
    assert.ok(reads.includes("2026-11-02"));
  });

  test("Home handled filings keep Yesterday and its Undo on an Engine that cannot read a week", async (t) => {
    const earlier = filing(70);
    const { page, open } = await handledHome(t, { olderEngine: true, previous: [earlier] });
    await page.route(`**${handledPath}/undo`, (route) => {
      earlier.state = "undone";
      return route.fulfill({ json: { effect: earlier.effect, state: "undone" } });
    });
    await open();
    await page.getByRole("button", { name: "Doc handled 1 update yesterday" }).click();
    await expect(page.getByRole("button", { name: "Yesterday", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "This week", exact: true })).toHaveCount(0);
    const row = page.getByRole("listitem").filter({ hasText: earlier.subject });
    await row.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(row.getByText("Undone", { exact: true })).toBeVisible();
  });

  test("Home handled filings show Yesterday when an Engine with updates today cannot read a week", async (t) => {
    const earlier = filing(70);
    const { page, open } = await handledHome(t, { olderEngine: true, items: [filing(71)], previous: [earlier] });
    await open();
    await page.getByRole("button", { name: "Doc handled 1 update today" }).click();
    await page.getByRole("button", { name: "This week", exact: true }).click();
    await expect(page.getByRole("button", { name: "Yesterday", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("listitem").filter({ hasText: earlier.subject })).toBeVisible();
  });

  test("Home handled filings respect read-only sessions", async (t) => {
    const { page, open, reads } = await handledHome(t, { readOnly: true, week: [filing(70)] });
    await open();
    const trigger = page.getByRole("button", { name: "Doc handled 1 update this week" });
    await trigger.click();
    assert.deepEqual(reads, [null, "week"]);
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
    await expect(page.getByText("Read-only session")).toBeVisible();
  });

  test("Home handled filings leave the Docs read and queue adjacent when the whole week is empty", async (t) => {
    const { page, open, reads } = await handledHome(t);
    await open();
    await expect.poll(() => reads.length).toBe(2);
    await expect(page.locator(".home-docs-read + .home-band")).toHaveCount(1);
  });

  // The card moves before the mocked save is recorded, so a test that reads `writes` waits for the save's response first.
  const snoozeSaved = (page: Page, click: () => Promise<void>) =>
    Promise.all([
      page.waitForResponse(
        (response: Response) =>
          response.url().endsWith("/mcp") &&
          JSON.parse(required(response.request().postData())).params?.arguments?.action === "snooze",
      ),
      click(),
    ]);

  async function assertBefore(first: Locator, second: Locator, message: string) {
    const next = await second.elementHandle();
    assert.ok(
      await first.evaluate(
        (node: Node, next: Node) => Boolean(node.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING),
        next,
      ),
      message,
    );
  }

  for (const width of [1440, 390])
    test(`Home opens inbox cards with plain wording and source excerpts at ${width}px`, async (t) => {
      const { page, open } = await scenario(t, {
        root: join(outDir, "site"),
        now: NOW,
        page: { viewport: { width, height: 900 } },
      });
      page.setDefaultTimeout(5000);
      await page.addInitScript(() =>
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
      );
      await page.route("**/auth/session", (route) =>
        route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
      );

      await page.route("**/api/engine/doc/deal-decisions", (route) =>
        route.fulfill({ json: { decisions: [], withdrawn: [], handled: [] } }),
      );

      const dealId = "00000000-0000-0000-0000-000000000001";
      const callDealId = "00000000-0000-0000-0000-000000000004";
      const updateDealId = "00000000-0000-0000-0000-000000000005";
      const callId = "00000000-0000-0000-0000-000000000002";
      const partyId = "00000000-0000-0000-0000-000000000003";
      const tasks = [
        {
          title: "Read the sample lease",
          label: "Example Dental",
          path: `/deals?deal=${dealId}&focus=next-step&step=00000000-0000-0000-0000-000000000010`,
          dealId,
        },
        {
          title: "Send the sample floor plan",
          label: "Call summary",
          path: `/calls?session=${callId}`,
          dealId: callDealId,
          call: true,
        },
        {
          title: "Check in about the sample site",
          label: "Example Contact",
          path: `/relationships?node=party:${partyId}`,
        },
      ];
      const records = (): Loose & { items: ReviewItem[] } =>
        // The value is narrowed to the type this call or fixture expects.
        ({
          ok: true,
          schema_version: "home-inbox.v5",
          truncated: false,
          limit: 1000,
          working_collapsed: true,
          home_proposal_drop: true,
          home_mark_drop: true,
          items: tasks.map((task, index) => {
            const id = `00000000-0000-0000-0000-00000000001${index}`;
            const source = required(task).call ? "capture_post_call_action" : "next_action";
            return {
              item_id: `${source}:${id}`,
              source_type: source,
              source_id: id,
              source_version: "2147483648",
              source_state: "needs_attention",
              base_version: "2147483648:0:inbox",
              title: required(task).title,
              activity_at: "2026-11-02T12:00:00.000Z",
              completed_at: null,
              due_on: "2026-11-03",
              hold_until: null,
              snoozed_until: null,
              disposition: "inbox",
              section: "inbox",
              unseen: false,
              context_label: required(task).call ? "Example Dental" : required(task).label,
              open_url: required(task).path,
              kind_label: required(task).call ? "Call follow-up" : "Task",
              action_id: id,
              action_version: 2147483648,
              deal_id: required(task).dealId ?? null,
              merged_source_ids: [id],
              waiting_version: 0,
              waiting_on: null,
              source_activity: required(task).call
                ? {
                    kind: "call",
                    id: callId,
                    happened_at: "2026-11-03T02:00:00.000Z",
                    contact: "Example Contact",
                    summary: "Discussed plans &amp; schedules.",
                    quote: "Send the plan <today> to R&D.",
                  }
                : null,
            };
          }),
          // The fixture value carries fields the declared type leaves out.
        }) as Loose & { items: ReviewItem[] };
      const state = records();
      pushItems(state, {
        ...state.items[0],
        item_id: `notification:${partyId}`,
        source_type: "notification",
        source_id: partyId,
        deal_id: updateDealId,
        open_url: `/deals?deal=${updateDealId}`,
        action_id: null,
        action_version: null,
        due_on: null,
        kind_label: "Update",
        title: "The sample deal moved ahead",
      });
      {
        const id = "00000000-0000-0000-0000-000000000013";
        pushItems(state, {
          ...state.items[0],
          item_id: `next_action:${id}`,
          source_id: id,
          action_id: id,
          merged_source_ids: [id],
          title: "Wait for sample terms",
          section: "held",
          hold_until: "2026-11-05T06:00:00Z",
          due_on: null,
        });
      }
      const details = new Map();
      const proposalRefusals = new Map();
      const snapshot = (reader: string) => ({
        ...state,
        items: state.items.map((item) => ({
          card_id: item.card_id ?? (item.item_id.startsWith("suggestion:") ? `email:${item.source_id}` : item.item_id),

          ...item,
          title: `${item.title} (${reader})`,
          ...(item.suggestions && {
            suggestions: item.suggestions.map((row) => ({
              routing_revision: "0",
              kind: details.get(row.id)?.kind,
              activity_kind: details.get(row.id)?.source_activity?.kind,
              activity_id: details.get(row.id)?.source_activity?.id ?? null,
              ...row,
            })),
          }),
          ...(item.completion_review &&
            item.disposition === "inbox" && {
              title: "Did this happen? Review the sample site",
              source_type: "notification",
              action_id: null,
            }),
        })),
      });
      const reads: unknown[] = [];
      const writes: Write[] = [];
      let conflict = false;
      function mark({ item_id, action, until }: { item_id: string; action: string; until?: string }, reader: string) {
        const item = required(state.items.find((item) => item.item_id === item_id));
        const previous = {
          disposition: item.disposition === "inbox" ? null : item.disposition,
          snoozed_until: item.snoozed_until,
        };
        const disposition = action === "snooze" ? "snoozed" : action === "settle" ? "settled" : "inbox";
        const base_version = `2147483648:${writes.length}:${disposition}`;
        Object.assign(item, { disposition, section: disposition, base_version, snoozed_until: until ?? null });
        return {
          ok: true,
          item_id,
          base_version,
          previous,
          item: snapshot(reader).items.find((item) => item.item_id === item_id),
        };
      }
      const env = {
        APP_ENV: "production",
        PARTNER_APP: {
          fetch: async (request: Request) => {
            const path = new URL(request.url).pathname;
            if (path === "/api/engine/home/inbox") {
              reads.push("GET /api/engine/home/inbox");
              return Response.json(snapshot("new inbox"));
            }
            const [, , , collection, id, action] = path.split("/");
            if (request.method === "GET") return Response.json(details.get(id));
            if (collection !== "home") {
              const args = await request.json();
              writes.push([path, args]);
              const item = state.items.find(
                (row) =>
                  [
                    row.action_id,
                    row.reply_draft_id,
                    row.fallback_reply_draft?.id,
                    row.completion_review?.proposal_id,
                  ].includes(id) || row.suggestions?.some((suggestion) => suggestion.id === id),
              );
              assert.ok(item);
              if (collection === "next-steps") {
                assert.equal(args.base_version, item.action_version);
                const done = action === "end";
                if (done) assert.equal(args.resolution, "done");
                item.action_version = Number(required(item.action_version)) + 1;
                const change_id = item.action_version;
                Object.assign(item, {
                  source_state: done ? "done" : "needs_attention",
                  completed_at: done ? NOW.toISOString() : null,
                  ...(item === state.items[0] && { undo_completion: done }),
                  section: done ? "done" : "inbox",
                  disposition: done ? "settled" : "inbox",
                  base_version: `${change_id}:0:${done ? "settled" : "inbox"}`,
                });
                return Response.json({ next_step_id: id, status: done ? "done" : "open", ...(done && { change_id }) });
              }
              if (collection === "proposals") {
                if (args.decision === "accept" && proposalRefusals.has(id)) {
                  const [error, status] = proposalRefusals.get(id);
                  proposalRefusals.delete(id);
                  return Response.json({ error }, { status });
                }
                if (item.completion_review) delete item.completion_review;
                else {
                  item.suggestions = required(item.suggestions).filter((row) => row.id !== id);
                  if (item.reply_draft_id)
                    item.due_on =
                      item.suggestions
                        .map((row) => details.get(row.id)?.due_on)
                        .filter(Boolean)
                        .sort()[0] ?? null;
                  if (!item.suggestions.length && !item.reply_draft_id)
                    state.items.splice(state.items.indexOf(item), 1);
                }
                return Response.json({
                  proposal_id: id,
                  status: args.decision === "accept" ? "accepted" : "dismissed",
                });
              }
              const draft = details.get(id);
              assert.equal(args.version, draft.version);
              draft.version++;
              draft.subject = args.subject ?? draft.subject;
              draft.body = args.body ?? draft.body;
              draft.status = action === "submission" ? "approved" : action === "dismissal" ? "dismissed" : "pending";
              const receipt = { draft_id: id, version: draft.version, status: draft.status };
              if (item.fallback_reply_draft) {
                item.fallback_reply_draft = {
                  id: required(id),
                  version: String(draft.version),
                  status: draft.status,
                  failure_reason: null,
                };
                return Response.json(receipt);
              }
              if (draft.status !== "pending" && item.suggestions?.length) {
                const first = required(required(item.suggestions)[0]);
                const { reply_draft_id, reply_draft_status, ...remaining } = item;
                // The value is narrowed to the type this call or fixture expects.
                state.items.splice(state.items.indexOf(item), 1, {
                  ...remaining,
                  item_id: `suggestion:${first.id}`,
                  source_id: text(first.id),
                  kind_label: "Suggestion",
                  title: "Remaining email suggestion",
                  source_version: "43",
                  ...(draft.status === "approved" && {
                    fallback_reply_draft: {
                      id,
                      version: String(draft.version),
                      status: "approved",
                      failure_reason: null,
                    },
                  }),
                  // The fixture value carries fields the declared type leaves out.
                } as ReviewItem);
                return Response.json(receipt);
              }
              if (draft.status === "dismissed") state.items.splice(state.items.indexOf(item), 1);
              Object.assign(item, {
                source_version: String(draft.version),
                reply_draft_status: draft.status,
                source_state: action === "submission" ? "working" : "needs_attention",
                section: action === "submission" ? "working" : "inbox",
              });
              return Response.json(receipt);
            }
            if (path === "/api/engine/home/cards/drop") {
              const args = await request.json();
              writes.push([path, args]);
              state.items = state.items.filter((item) => item.item_id !== args.item_id);
              return Response.json({
                ok: true,
                card_id: args.card_id,
                item_id: args.item_id,
                dropped: {
                  draft_id: args.draft?.id ?? null,
                  // The fixture value carries fields the declared type leaves out.
                  proposal_ids: (args.proposals as { id: string }[]).map(({ id }) => id),
                },
              });
            }
            assert.equal(path, "/api/engine/home/marks");
            const args = await request.json();
            writes.push([path, args]);
            assert.equal(args.base_version, state.items.find((item) => item.item_id === args.item_id)?.base_version);
            if (args.action === "drop") {
              assert.ok(args.reason.trim());
              state.items.splice(
                state.items.findIndex((item) => item.item_id === args.item_id),
                1,
              );
              return Response.json({ ok: true, item_id: args.item_id });
            }
            if (conflict) {
              conflict = false;
              const item = required(state.items.find((item) => item.item_id === args.item_id));
              item.title = "Read the revised sample lease";
              item.base_version = "2147483649:0:inbox";
              return Response.json({ error: "version_conflict", current_version: item.base_version }, { status: 409 });
            }
            return Response.json(mark(args, "new inbox"));
          },
        },
      };
      const routeWorker = async (route: Route) => {
        const request = route.request();
        const response = await worker.fetch(
          new Request(request.url(), {
            method: request.method(),
            headers: request.headers(),
            body: request.postData(),
          }),
          env,
        );
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        });
      };
      await page.route("**/mcp", routeWorker);
      await page.route("**/api/engine/home/cards/drop", routeWorker);

      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) => {
        reads.push("dashboard");
        return route.fulfill({
          json: dashboardOf(
            // The fixture value carries fields the declared type leaves out.
            snapshot("new inbox").items.map((item): Loose => ({ why: null, ...item })) as Parameters<
              typeof dashboardOf
            >[0],
          ),
        });
      });
      await page.route(/\/\?mode=live$/, async (route) => {
        const response = await route.fetch();
        const html = (await response.text()).replace("<html ", "<html data-home-today-from-engine ");
        await route.fulfill({ response, body: html });
      });
      await page.clock.install({ time: NOW });
      await open("/?mode=live#homeEmailFollowups");
      const reader = "new inbox";
      const phone = width < 760;
      const inbox = page.getByRole("region", { name: "Inbox cards", exact: true });
      const today = inbox.getByRole("region", { name: "Your Moves", exact: true });
      // Each card is one row in Your Moves; selecting it shows the card in the focus pane, or in a sheet on a phone.
      const detail = page.locator(".home-focus-host");
      const actions = () => detail.locator(".v2-pane-actions button:not(.drop-chip)");
      const rowFor = (name: string | RegExp) =>
        today
          .locator("[data-inbox-row]")
          .filter({ has: page.locator(".home-move-row .v2-row-title", { hasText: name }) });
      const activeRow = (name: string | RegExp) =>
        today
          .locator(".home-move-group [data-inbox-row]")
          .filter({ has: page.locator(".home-move-row .v2-row-title", { hasText: name }) });
      const closeSheet = async () => {
        const sheet = page.locator("dialog.v2-sheet[open]");
        if (phone && (await sheet.count())) {
          // The sheet ignores Escape while a save settles, so press again until it closes.
          for (let attempt = 0; attempt < 10 && (await sheet.count()); attempt++) {
            await page.keyboard.press("Escape");
            await sheet.waitFor({ state: "detached", timeout: 1000 }).catch(() => {});
          }
          // The dialog closes at once; Home lets it go on the close event that follows.
          await detail.waitFor({ state: "detached" });
        }
      };
      const select = async (row: Locator) => {
        await closeSheet();
        // On a phone a confirmation toast sits above the sheet's action bar until it fades; one offering Undo is used first.
        if (phone)
          await page.waitForFunction(
            () => !document.querySelector("#toast[data-transient]:not(:has(button))")?.matches(":popover-open"),
            null,
            { timeout: 10_000 },
          );
        await row.locator(".home-move-row").click();
      };
      const confirmDrop = async (reason: string) => {
        await detail.getByRole("button", { name: "Other…", exact: true }).click();
        await detail.getByRole("textbox", { name: "Reason for dropping" }).fill(reason);
        await detail.getByRole("button", { name: "Drop card", exact: true }).click();
      };
      const first = rowFor(required(tasks[0]).title);
      await first.waitFor();
      assert.equal(await inbox.getByText("Partner inbox", { exact: true }).count(), 0);
      assert.equal(await inbox.getByText(/Completed today in Chicago/).count(), 0);
      assert.equal(await page.locator("#appWorkingList").count(), 0);
      assert.equal(
        await required(first).locator(".v2-row-title").textContent(),
        `${required(tasks[0]).title} (${reader})`,
      );
      assert.equal(new URL(page.url()).pathname, "/");
      assert.equal(new URL(page.url()).hash, "");
      assert.equal(await inbox.getByRole("navigation", { name: "Review workflows" }).count(), 0);
      // Held and snoozed cards stay off Home until they return.
      assert.equal(
        await inbox.locator('[data-inbox-row]:not([data-inbox-row^="weekly-opportunities:"])').count(),
        state.items.filter((item) => !item.hold_until && !item.snoozed_until).length,
      );
      assert.equal(await inbox.getByText("needs attention", { exact: true }).count(), 0);
      assert.equal(await inbox.getByText(/Ready for your attention/).count(), 0);
      for (const task of tasks) {
        const title = `${required(task).title} (${reader})`;
        const row = rowFor(title);
        assert.equal(await row.count(), 1);
        assert.equal(await row.getByText("Today", { exact: true }).count(), 0);
        assert.equal(await row.locator(".home-move-due").count(), 0);
        await select(row);
        await detail.getByRole("heading", { name: title, exact: true }).waitFor();
        assert.deepEqual(await actions().allTextContents(), ["Mark done", "Snooze", "Drop card"]);
        assert.ok(await detail.getByRole("button", { name: "Mark done" }).isEnabled());
        assert.ok(
          (
            await detail.locator("a[href]").evaluateAll((links) => links.map((link) => link.getAttribute("href")))
          ).includes(required(task).path),
          required(task).title,
        );
        if (required(task).call) {
          assert.equal(await detail.getByText(/Discussed plans/).textContent(), "Discussed plans & schedules.");
          assert.equal(await detail.locator("blockquote").textContent(), "Send the plan <today> to R&D.");
        }
      }
      await closeSheet();
      // Opening cards reads only the Home dashboard, never the legacy inbox.
      assert.deepEqual([...new Set(reads)], ["dashboard"]);
      assert.equal(await rowFor("Wait for sample terms").count(), 0);
      assert.equal(await today.locator("details").count(), 0);
      const undo = page.getByRole("button", { name: "Undo", exact: true });
      const clickSnooze = async () => {
        await select(activeRow(/Read the (revised )?sample lease/));
        await detail.getByRole("button", { name: "Snooze", exact: true }).click();
        await page
          .getByRole("dialog", { name: "Snooze cards" })
          .getByRole("button", { name: /^Tomorrow/ })
          .click();
      };
      const original = required(state.items[0]).base_version;
      const id = required(state.items[0]).item_id;
      await clickSnooze();
      await activeRow(/^Read the sample lease/).waitFor({ state: "detached" });
      assert.equal(writes.length, 1);
      const [door, applied] = required(writes[0]);
      assert.deepEqual(applied, {
        item_id: id,
        base_version: original,
        action: "snooze",
        until: applied.until,
        idempotency_key: applied.idempotency_key,
      });
      assert.equal(door, "/api/engine/home/marks");
      assert.equal(await rowFor(/^Read the sample lease/).count(), 0);
      const snoozedVersion = required(state.items[0]).base_version;
      await undo.click();
      await activeRow(/^Read the sample lease/).waitFor();
      assert.equal(writes.length, 2);
      assert.notEqual(required(required(writes[1])[1]).idempotency_key, applied.idempotency_key);
      assert.deepEqual(required(writes[1])[1], {
        item_id: id,
        base_version: snoozedVersion,
        action: "unsnooze",
        idempotency_key: required(required(writes[1])[1]).idempotency_key,
      });
      assert.equal(await today.getByRole("checkbox").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Snooze selected", exact: true }).count(), 0);
      conflict = true;
      await clickSnooze();
      await page
        .getByText("This card changed. Refreshing your inbox. Your change was not saved.", { exact: true })
        .waitFor();
      await activeRow(/Read the revised sample lease/).waitFor();
      assert.equal(writes.length, 3);
      const notice = { ...state.items[3] };
      const update = rowFor(/The sample deal moved ahead/);
      await select(update);
      await confirmDrop("Already reviewed.");
      await update.waitFor({ state: "detached" });
      assert.equal(required(required(writes[3])[1]).action, "drop");
      assert.equal(required(required(writes[3])[1]).item_id, `notification:${partyId}`);
      assert.equal(required(required(writes[3])[1]).reason, "Already reviewed.");
      assert.equal(await undo.count(), 0);

      const revised = activeRow(/Read the revised sample lease/);
      await select(revised);
      await detail.getByRole("button", { name: "Mark done", exact: true }).click();
      await revised.waitFor({ state: "detached" });
      const completed = required(writes.at(-1));
      assert.match(text(completed[0]), /\/next-steps\/.+\/end$/);
      assert.equal(completed[1].base_version, 2147483648);
      await closeSheet();
      await undo.click();
      await revised.waitFor();
      assert.match(text(required(writes.at(-1))[0]), /\/reopen$/);
      assert.equal(required(required(writes.at(-1))[1]).base_version, 2147483649);

      const prospect = rowFor(/Check in about the sample site/);
      await select(prospect);
      await detail.getByRole("button", { name: "Mark done", exact: true }).click();
      await prospect.waitFor({ state: "detached" });
      assert.equal(required(writes.at(-1))[0], "/api/engine/next-steps/00000000-0000-0000-0000-000000000012/end");
      await closeSheet();
      await undo.click();
      await prospect.waitFor();
      const proposal = "00000000-0000-0000-0000-000000000020";
      const log = "00000000-0000-0000-0000-000000000021";
      const draft = "00000000-0000-0000-0000-000000000022";
      const next = "00000000-0000-0000-0000-000000000023";
      const decline = "00000000-0000-0000-0000-000000000024";
      const leading = "00000000-0000-0000-0000-000000000025";
      const phase = "00000000-0000-0000-0000-000000000026";
      const nested = "00000000-0000-0000-0000-000000000027";
      const remaining = "00000000-0000-0000-0000-000000000028";
      const dismissNested = "00000000-0000-0000-0000-000000000029";
      const otherEmail = "00000000-0000-0000-0000-000000000031";
      const evidence = {
        evidence: "Discussed next steps.",
        source_activity: { kind: "call", summary: "The sample call summary.", happened_at: NOW.toISOString() },
      };
      required(state.items[2]).completion_review = { proposal_id: proposal, can_resolve: false };
      details.set(proposal, { ...evidence, proposal_id: proposal, kind: "next_step_done" });
      pushItems(
        state,
        {
          ...notice,
          title: "Call suggestions",
          item_id: `suggestion:${log}`,
          source_id: log,
          source_type: "capture_session",
          deal_id: null,
          kind_label: "Call",
          suggestions: [{ id: log }, { id: phase }],
        },
        {
          ...notice,
          title: "Sample Sender · Floor plan",
          item_id: `suggestion:${otherEmail}`,
          source_id: otherEmail,
          source_type: "email_proposal",
          deal_id: null,
          kind_label: "Suggestion",
          suggestions: [{ id: otherEmail }],
          source_activity: { kind: "email", id: otherEmail, happened_at: "2026-11-03T03:30:00Z" },
        },
        {
          ...notice,
          title: "Sample Sender · Floor plan",
          item_id: `suggestion:${leading}`,
          source_id: leading,
          source_type: "email_proposal",
          deal_id: null,
          kind_label: "Suggestion",
          due_on: "2026-11-01",
          suggestions: [{ id: leading }, { id: next }],
          source_activity: { kind: "email", id: log, happened_at: "2026-11-01T16:00:00Z" },
        },
        {
          ...notice,
          title: "Reply to the sample email",
          item_id: `reply_draft:${draft}`,
          source_id: draft,
          source_type: "email_proposal",
          deal_id: null,
          due_on: "2026-11-01",
          kind_label: "Reply draft",
          source_version: "1",
          reply_draft_id: draft,
          reply_draft_status: "pending",
          suggestions: [{ id: nested }, { id: dismissNested }, { id: remaining }],
        },
      );
      details.set(log, {
        ...evidence,
        proposal_id: log,
        kind: "log_call",
        target_name: "Example Dental",
        what: "Log the sample call",
      });
      details.set(next, {
        ...evidence,
        proposal_id: next,
        kind: "next_step",
        what: "Share the plan",
        due_on: "2026-11-04",
      });
      details.set(phase, { ...evidence, proposal_id: phase, kind: "phase_move", to_phase: "legal" });
      details.set(leading, {
        ...evidence,
        proposal_id: leading,
        kind: "possible_new_deal",
        source_activity: { kind: "email", id: leading },
        thread: [
          {
            activity_id: leading,
            happened_at: NOW.toISOString(),
            sender_name: null,
            body: "&amp;lt; is a literal reference. Our R&D team said &lt;strong&gt;Ready&#33;&lt;/strong&gt;",
          },
        ],
      });
      details.set(nested, {
        ...evidence,
        proposal_id: nested,
        kind: "next_step",
        what: "Share the sample plan",
        due_on: "2026-11-04",
      });
      details.set(remaining, { ...evidence, proposal_id: remaining, kind: "possible_new_deal" });
      details.set(dismissNested, {
        ...evidence,
        proposal_id: dismissNested,
        kind: "file_to_deal",
        filing_choices: [dealChoice],
        source_activity: { kind: "email", id: dismissNested, subject: "File the sample plan" },
      });
      details.set(draft, {
        draft_id: draft,
        version: 1,
        status: "pending",
        subject: "Sample reply",
        body: "First draft.",
        to: "sender@example.test",
        cc: "partner@example.test",
        attachments: [{ document_id: dealId, name: "Sample plan" }],
        source_activity: { kind: "email", subject: "Sample email" },
        thread: [
          {
            activity_id: draft,
            sender_name: "Pat Example",
            happened_at: NOW.toISOString(),
            body: "&#65279;Tom &amp; Pat&#39;s &lt;sample&gt;&nbsp;plan.",
          },
        ],
      });
      const lead = "00000000-0000-0000-0000-000000000030";
      pushItems(state, {
        ...notice,
        title: "New Example · Possible lead",
        item_id: `suggestion:${lead}`,
        source_id: lead,
        source_type: "email_proposal",
        deal_id: null,
        open_url: null,
        source_activity: null,
        suggestions: [{ id: lead, kind: "email_lead", candidate_id: partyId, activity_id: null }],
      });
      details.set(lead, {
        proposal_id: lead,
        kind: "email_lead",
        target_name: "New Example",
        evidence: "Asked about leasing a suite.",
        evidence_quote: "I am looking to lease a suite.",
        source_activity: {
          kind: "email",
          id: null,
          sender: "new@example.test",
          sender_name: "New Example",
          happened_at: "2026-01-08T12:00:00Z",
          subject: null,
          body: null,
          summary: null,
        },
      });
      await refreshOnReturn(page);
      // Every card, email or not, opens from Your Moves into the one focus pane.
      // The open review keeps what it loaded, so choosing its row again first moves to another row and back.
      const openModalRow = async (row: Locator) => {
        if (!phone && (await row.locator('.home-move-row[aria-pressed="true"]').count()))
          await today.locator('.home-move-row[aria-pressed="false"]').first().click();
        await select(row);
      };
      const closeModalReview = closeSheet;
      const ensureModalOpen = async () => {};
      const cardFor = (name: string | RegExp) => activeRow(name);
      const leadCard = today.locator(`[data-inbox-row="suggestion:${lead}"]`);
      await openModalRow(leadCard);
      await detail.getByRole("heading", { name: "Possible lead · New Example" }).waitFor();
      await detail.getByText("Asked about leasing a suite.", { exact: true }).waitFor();
      assert.equal(await detail.getByText("I am looking to lease a suite.", { exact: true }).count(), 0);
      await detail.getByText(/new@example.test/).waitFor();
      await detail.getByText(/Jan 8, 2026/).waitFor();
      const leadReview = detail.getByRole("region", { name: /Details for New Example/ });
      assert.equal(await leadReview.getByRole("button", { name: "Accept", exact: true }).count(), 1);
      assert.equal(await detail.getByRole("button", { name: "Drop card", exact: true }).count(), 1);
      await leadReview.getByRole("button", { name: "Accept", exact: true }).click();
      await leadCard.waitFor({ state: "detached" });
      await closeModalReview();
      assert.equal(required(required(writes.at(-1))[1]).decision, "accept");
      const review = cardFor(/Did this happen\? Review the sample site/);
      await openModalRow(review);
      await detail.getByRole("button", { name: "Snooze", exact: true }).click();
      await page
        .getByRole("dialog", { name: "Snooze cards" })
        .getByRole("button", { name: /^Tomorrow/ })
        .click();
      await review.waitFor({ state: "detached" });
      await closeModalReview();
      assert.equal(required(required(writes.at(-1))[1]).item_id, required(state.items[2]).item_id);
      await undo.click();
      await page.getByText("Undone.", { exact: true }).waitFor();
      await review.waitFor();
      await openModalRow(review);
      await detail.getByText("Discussed next steps.", { exact: true }).waitFor();
      await detail.getByText(/From your call on/).waitFor();
      await detail.getByText("Words that prompted this suggestion", { exact: true }).waitFor();
      await detail.getByText(/This step changed after the suggestion/).waitFor();
      assert.equal(await detail.getByRole("button", { name: "Yes, it’s done" }).isDisabled(), true);
      await detail.getByRole("button", { name: "Keep open", exact: true }).click();
      await review.waitFor({ state: "detached" });
      await closeModalReview();
      assert.equal(required(required(writes.at(-1))[1]).decision, "dismiss");
      const suggestions = cardFor(/Call suggestions/);
      const reply = cardFor(/Reply to the sample email/);
      // The tuple or lookup type is narrower than inference gives here.
      for (const [row, id] of ([] as [Locator, string][]).concat([
        [suggestions, `suggestion:${log}`],
        [reply, `reply_draft:${draft}`],
      ])) {
        const base_version = required(state.items.find((card) => card.item_id === id)).base_version;
        await openModalRow(required(row));
        await detail.getByRole("button", { name: "Snooze", exact: true }).click();
        await snoozeSaved(page, () =>
          page
            .getByRole("dialog", { name: "Snooze cards" })
            .getByRole("button", { name: /^Tomorrow/ })
            .click(),
        );
        // A snoozed card leaves Home until it returns; Undo brings it back.
        const shown = today.locator(`[data-inbox-row="${id}"]`);
        await shown.waitFor({ state: "detached" });
        await closeModalReview();
        assert.equal(required(required(writes.at(-1))[1]).item_id, id);
        assert.equal(required(required(writes.at(-1))[1]).base_version, base_version);
        await undo.click();
        await page.getByText("Undone.", { exact: true }).waitFor();
        await shown.waitFor({ state: "attached" });
      }
      const writesBeforeReview = writes.length;
      await openModalRow(suggestions);
      await detail.getByRole("heading", { name: "Log a call · Example Dental" }).waitFor();
      await openModalRow(reply);
      await detail.getByRole("region", { name: "Email thread", exact: true }).waitFor();
      await detail.getByRole("button", { name: "Edit", exact: true }).click();
      assert.equal(await detail.getByRole("region", { name: /Details for Call suggestions/ }).count(), 0);
      await detail.getByRole("textbox", { name: "Subject", exact: true }).fill("Revised sample reply");
      await detail.getByRole("textbox", { name: "Message", exact: true }).fill("Edited reply.");
      await openModalRow(suggestions);
      await detail.getByRole("heading", { name: "Log a call · Example Dental" }).waitFor();
      await openModalRow(reply);
      assert.equal(
        await detail.getByRole("textbox", { name: "Subject", exact: true }).inputValue(),
        "Revised sample reply",
      );
      assert.equal(await detail.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "Edited reply.");
      assert.equal(writes.length, writesBeforeReview);
      await openModalRow(suggestions);
      await detail.getByRole("heading", { name: "Log a call · Example Dental" }).waitFor();
      await detail.getByRole("button", { name: "Accept", exact: true }).first().click();
      // The card stays open on the decision left.
      await detail.getByRole("button", { name: "Accept", exact: true }).nth(1).waitFor({ state: "detached" });
      assert.equal(required(required(writes.at(-1))[1]).decision, "accept");
      proposalRefusals.set(phase, ["version_conflict", 409]);
      await detail.getByRole("button", { name: "Accept", exact: true }).click();
      await detail
        .getByRole("alert")
        .filter({ hasText: /This deal has moved since the suggestion/ })
        .waitFor();
      assert.equal(await detail.getByRole("button", { name: "Review updated card" }).count(), 0);
      await confirmDrop("The deal already moved.");
      await suggestions.waitFor({ state: "detached" });
      await closeModalReview();
      assert.match(text(required(writes.at(-1))[0]), /home\/cards\/drop$/);
      const email = today.locator(`[data-inbox-row="suggestion:${leading}"]`);
      const sameSubject = today.locator(`[data-inbox-row="suggestion:${otherEmail}"]`);
      // Two emails with one subject stay separate rows.
      assert.equal(await today.locator(".home-move-row", { hasText: /Sample Sender · Floor plan/ }).count(), 2);
      assert.equal(await sameSubject.count(), 1);
      await openModalRow(reply);
      await detail.getByRole("textbox", { name: "Subject", exact: true }).waitFor();
      await select(email);
      await detail
        .getByRole("region", { name: /Details for Reply to the sample email/ })
        .waitFor({ state: "detached" });
      assert.equal(await email.getByText("Suggestion", { exact: true }).count(), 0);
      assert.equal(await email.getByText(/days late/).count(), 0);
      assert.equal(await email.getByRole("button", { name: "Mark done", exact: true }).count(), 0);
      const possibleDeal = detail.getByRole("region", { name: "Possible new deal", exact: true });
      await possibleDeal.getByRole("button", { name: "Accept", exact: true }).waitFor();
      const suggestionExcerpt = detail.locator(".home-filing-excerpt").filter({ hasText: "is a literal reference" });
      assert.equal(
        await suggestionExcerpt.textContent(),
        "&lt; is a literal reference. Our R&D team said <strong>Ready!</strong>",
      );
      assert.equal(await suggestionExcerpt.locator("strong").count(), 0);
      await detail.getByRole("combobox", { name: "Decision", exact: true }).selectOption(next);
      const step = detail.getByRole("region", { name: "Next step", exact: true });
      // The tuple or lookup type is narrower than inference gives here.
      for (const [error, status, message] of ([] as [string, number, RegExp][]).concat([
        ["open_step_exists", 409, /You already have an open step for this client or deal/],
        ["invalid_field_value", 422, /This suggestion could not be saved/],
      ])) {
        proposalRefusals.set(next, [error, status]);
        await step.getByRole("button", { name: "Accept", exact: true }).click();
        await detail.getByRole("alert").filter({ hasText: message }).waitFor();
        assert.equal(await detail.getByRole("button", { name: "Retry same review request" }).count(), 0);
        await closeSheet();
        // Reopening the card starts a fresh review.
        if (!phone) await openModalRow(sameSubject);
        await openModalRow(email);
      }
      await step.getByRole("button", { name: "Edit suggestion", exact: true }).click();
      await step.getByRole("textbox", { name: "Next step", exact: true }).fill("Share the revised plan");
      await step.getByRole("button", { name: "Accept", exact: true }).click();
      await detail.getByRole("textbox", { name: "Next step", exact: true }).waitFor({ state: "detached" });
      assert.ok(required(required(writes.at(-1))[0]).includes(next));
      assert.deepEqual(required(required(writes.at(-1))[1]).edits, {
        what: "Share the revised plan",
        due_on: "2026-11-04",
      });
      assert.equal(await reply.getByText(/days late/).count(), 0);
      await openModalRow(reply);
      const replyExcerpt = detail.getByRole("region", { name: "Email thread", exact: true }).getByText(/Tom & Pat/);
      await replyExcerpt.waitFor();
      assert.equal(await replyExcerpt.textContent(), "Tom & Pat's <sample>\u00a0plan.");
      await detail.getByRole("link", { name: "Sample plan", exact: true }).waitFor();
      assert.equal(await cardFor(/Remaining email suggestion/).count(), 0);
      assert.equal(await detail.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "Edited reply.");
      await detail.getByRole("button", { name: "Save draft", exact: true }).click();
      await detail.getByText("Saved as a draft. Nothing was sent.", { exact: true }).waitFor();
      assert.deepEqual(required(writes.at(-1))[1], {
        idempotency_key: required(required(writes.at(-1))[1]).idempotency_key,
        version: 1,
        subject: "Revised sample reply",
        body: "Edited reply.",
        rewrite_id: null,
      });
      await detail.getByRole("combobox", { name: "Decision", exact: true }).selectOption(nested);
      await detail.getByRole("button", { name: "Accept", exact: true }).click();
      await detail.getByRole("combobox", { name: "Decision", exact: true }).selectOption(dismissNested);
      await detail.getByRole("button", { name: "Not a deal / Don’t file", exact: true }).click();
      await expect(detail.getByRole("combobox", { name: "Decision", exact: true }).getByRole("option")).toHaveCount(2);
      await detail.getByRole("button", { name: "Send reply", exact: true }).waitFor();
      assert.match(text(required(writes.at(-1))[0]), new RegExp(`/proposals/${dismissNested}/decision$`));
      assert.equal(required(required(writes.at(-1))[1]).decision, "dismiss");
      const draftCard = state.items.find((row) => row.reply_draft_id === draft);
      const draftRecord = details.get(draft);
      await closeModalReview();
      Object.assign(draftRecord, { version: 3, body: "Saved again from another tab." });
      Object.assign(required(draftCard), { source_version: "3", title: "Reply to the sample email (updated)" });
      await refreshOnReturn(page);
      await ensureModalOpen();
      await reply.locator(".v2-row-title", { hasText: `Reply to the sample email (updated) (${reader})` }).waitFor();
      // The open review keeps the draft it loaded; choosing the row again loads the saved version.
      await openModalRow(email);
      await openModalRow(reply);
      const message = detail.getByRole("textbox", { name: "Message", exact: true });
      await detail.getByText("Saved again from another tab.", { exact: true }).waitFor();
      await detail.getByRole("button", { name: "Edit", exact: true }).click();
      await message.fill("Final edited reply.");
      await openModalRow(email);
      await openModalRow(reply);
      await detail.getByRole("button", { name: "Send reply", exact: true }).click();
      await reply.waitFor({ state: "detached" });
      await closeModalReview();
      await ensureModalOpen();
      const fallback = cardFor(/Remaining email suggestion/);
      const deliveryView = async () => {
        await openModalRow(fallback);
        await detail.getByRole("combobox", { name: "Decision", exact: true }).selectOption(draft);
      };
      await select(fallback);
      assert.equal(await detail.getByRole("button", { name: "Accept", exact: true }).isEnabled(), true);
      await deliveryView();
      await detail
        .getByText(/(^| · )Sending( · |$)/)
        .first()
        .waitFor();
      assert.deepEqual(required(writes.at(-1))[1], {
        idempotency_key: required(required(writes.at(-1))[1]).idempotency_key,
        version: 3,
        subject: "Revised sample reply",
        rewrite_id: null,
        body: "Final edited reply.",
        to: "sender@example.test",
        cc: "partner@example.test",
        document_ids: [dealId],
      });
      await deliveryView();
      await detail.getByRole("status").filter({ hasText: "Sending" }).waitFor();
      assert.equal(await detail.getByRole("button", { name: "Accept", exact: true }).count(), 0);
      assert.equal(await detail.getByRole("button", { name: "Send reply", exact: true }).count(), 0);
      await closeModalReview();
      const fallbackCard = state.items.find((row) => row.item_id === `suggestion:${remaining}`);
      Object.assign(draftRecord, { status: "failed", failure_reason: "submission_recipients_invalid" });
      Object.assign(required(required(fallbackCard).fallback_reply_draft), {
        status: "failed",
        failure_reason: draftRecord.failure_reason,
      });
      await refreshOnReturn(page);
      await ensureModalOpen();
      await select(fallback);
      await detail
        .getByText(/Didn't send/)
        .first()
        .waitFor();
      await deliveryView();
      await detail
        .getByRole("status")
        .filter({ hasText: /^Didn't send/ })
        .waitFor();
      await detail
        .getByRole("status")
        .filter({ hasText: /Correct them and send again/ })
        .waitFor();
      assert.equal(await detail.getByRole("textbox", { name: "Reason for declining" }).count(), 0);
      const to = detail.getByRole("textbox", { name: "To", exact: true });
      assert.equal(await detail.getByRole("button", { name: "Accept", exact: true }).count(), 0);
      await detail.getByRole("button", { name: "Send reply", exact: true }).waitFor();
      assert.equal(await to.inputValue(), "sender@example.test");
      await to.fill("not an address");
      await detail.getByRole("button", { name: "Send reply", exact: true }).click();
      assert.equal(required(required(writes.at(-1))[1]).version, 3);
      await to.fill("sender@example.org");
      const cc = detail.getByRole("textbox", { name: "CC", exact: true });
      await cc.fill("");
      await detail.getByRole("button", { name: "Send reply", exact: true }).click();
      assert.equal(required(required(writes.at(-1))[1]).version, 3);
      await cc.fill("partner@example.org");
      await detail.getByRole("button", { name: "Send reply", exact: true }).click();
      await detail.getByRole("status").filter({ hasText: "Sending" }).waitFor();
      assert.deepEqual(required(writes.at(-1))[1], {
        idempotency_key: required(required(writes.at(-1))[1]).idempotency_key,
        version: 4,
        subject: "Revised sample reply",
        body: "Final edited reply.",
        to: "sender@example.org",
        cc: "partner@example.org",
        document_ids: [dealId],
      });
      await closeModalReview();
      Object.assign(draftRecord, { status: "failed", failure_reason: "mailbox_rejected" });
      Object.assign(required(required(fallbackCard).fallback_reply_draft), {
        status: "failed",
        failure_reason: draftRecord.failure_reason,
      });
      await refreshOnReturn(page);
      await ensureModalOpen();
      await select(fallback);
      await detail
        .getByText(/Didn't send/)
        .first()
        .waitFor();
      await deliveryView();
      await detail
        .getByRole("status")
        .filter({ hasText: /Reply from Outlook/ })
        .waitFor();
      assert.equal(await detail.getByRole("button", { name: "Send reply", exact: true }).count(), 0);
      assert.equal(await detail.getByRole("textbox", { name: /^(To|CC)$/ }).count(), 0);
      await closeModalReview();
      Object.assign(draftRecord, { status: "failed", failure_reason: "aborted_before_dispatch" });
      Object.assign(required(required(fallbackCard).fallback_reply_draft), {
        status: "failed",
        failure_reason: draftRecord.failure_reason,
      });
      await refreshOnReturn(page);
      await ensureModalOpen();
      await select(fallback);
      await detail
        .getByText(/Sending stopped before delivery/)
        .first()
        .waitFor();
      await openModalRow(fallback);
      await detail.getByRole("button", { name: "Send reply", exact: true }).click();
      // The card keeps its suggestion, so it stays open.
      await detail.getByRole("status").filter({ hasText: "Sending" }).waitFor();
      await closeModalReview();
      await ensureModalOpen();
      await select(fallback);
      await detail
        .getByText(/(^| · )Sending( · |$)/)
        .first()
        .waitFor();
      assert.equal(required(required(writes.at(-1))[1]).version, 5);
      details.set(decline, { ...details.get(draft), draft_id: decline, version: 1, status: "pending" });
      pushItems(state, {
        ...notice,
        title: "Another sample draft",
        item_id: `reply_draft:${decline}`,
        source_id: decline,
        source_type: "email_proposal",
        deal_id: null,
        kind_label: "Reply draft",
        source_version: "1",
        reply_draft_id: decline,
        reply_draft_status: "pending",
      });
      await refreshOnReturn(page);
      const declined = cardFor(/Another sample draft/);
      await openModalRow(declined);
      await detail.getByRole("button", { name: "Edit", exact: true }).click();
      const declinedMessage = detail.getByRole("textbox", { name: "Message", exact: true });
      assert.equal(await declinedMessage.inputValue(), "Final edited reply.");
      await declinedMessage.fill("Unsaved text to drop.");
      const draftReview = detail.getByRole("region", { name: /Details for Another sample draft/ });
      const draftDrop = detail.getByRole("button", { name: "Drop card", exact: true });
      assert.equal(await draftDrop.isDisabled(), true);
      await draftReview.getByRole("button", { name: "Discard", exact: true }).click();
      await confirmDrop("Already answered.");
      await declined.waitFor({ state: "detached" });
      await closeModalReview();
      // The fixture value carries fields the declared type leaves out.
      assert.equal((required(required(writes.at(-1))[1]).draft as Loose).id, decline);
      assert.equal(required(required(writes.at(-1))[1]).reason, "Already answered.");
      const lease = /Read the revised sample lease/;
      await select(activeRow(lease));
      await detail.getByRole("button", { name: "Snooze", exact: true }).click();
      await snoozeSaved(page, () =>
        page
          .getByRole("dialog", { name: "Snooze cards" })
          .getByRole("button", { name: /^Tomorrow/ })
          .click(),
      );
      await activeRow(lease).waitFor({ state: "detached" });
      const version = required(state.items[0]).base_version;
      const key = required(required(writes.at(-1))[1]).idempotency_key;
      await undo.click();
      await activeRow(lease).waitFor();
      const restored = required(writes.at(-1))[1];
      assert.deepEqual(restored, {
        item_id: id,
        base_version: version,
        action: "unsnooze",
        idempotency_key: restored.idempotency_key,
      });
      assert.notEqual(restored.idempotency_key, key);
      await select(activeRow(lease));
      assert.equal(await detail.getByRole("button", { name: "Hide from inbox", exact: true }).count(), 0);
      await detail.getByRole("link", { name: "Open deal", exact: true }).click();
      await page.waitForURL(
        (url) => url.pathname === "/deals" && url.searchParams.get("step") === required(state.items[0]).action_id,
      );
    });

  // The tuple or lookup type is narrower than inference gives here.
  for (const [width, theme, planner] of ([] as [number, string, boolean?][]).concat([
    [390, "light"],
    [390, "dark"],
    [1440, "light"],
    [1440, "dark"],
    [390, "dark", true],
  ]))
    test(`engine card copy and actions ${width} ${theme}${planner ? " with tour planning on" : ""}`, async (t) => {
      const { page, open } = await scenario(t, {
        root: join(outDir, "site"),
        now: NOW,
        page: { viewport: { width, height: 900 } },
      });
      page.setDefaultTimeout(5000);
      await page.addInitScript(
        (theme) =>
          localStorage.setItem(
            "doctorcre.visual-preferences",
            JSON.stringify({ theme, walkthroughSeen: { joe: true } }),
          ),
        theme,
      );
      await page.route("**/auth/session", (route) =>
        route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
      );

      await page.route(
        (url) => url.pathname === "/deals" && !url.searchParams.has("mode"),
        (route) => {
          const url = new URL(route.request().url());
          url.searchParams.set("mode", "live");
          return route.fulfill({ status: 302, headers: { location: url.href } });
        },
      );

      if (planner)
        await page.route(
          (url) => url.pathname === "/deals" && url.searchParams.has("mode"),
          async (route) => {
            const response = await route.fetch();
            await route.fulfill({
              response,
              body: (await response.text()).replace("<html", "<html data-deal-tours-from-engine"),
            });
          },
        );
      const tourRequests: unknown[] = [];
      await page.route("**/api/engine/deals/*/tours", (route) => {
        tourRequests.push(route.request().url());
        return route.fulfill({ json: { tours: [] } });
      });

      const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
      const deal = id(1),
        step = id(2),
        checklist = id(3),
        otherStep = id(4),
        reviewStep = id(5),
        property = id(14);
      const carrPropertyRequests: unknown[] = [];
      await page.route("**/api/tours/property-evidence/v1?*", (route) => {
        const selected = new URL(route.request().url()).searchParams.get("property_id");
        carrPropertyRequests.push(selected);
        return route.fulfill({
          json: {
            data: {
              schema: "tour-property-evidence.v1",
              property_id: selected,
              facts: {
                site_address: {
                  status: "reviewed",
                  value: selected === property ? "100 Cedar Suite" : "200 Other Suite",
                },
              },
            },
          },
        });
      });
      const dealUrl = `/deals?deal=${deal}`;
      const stepUrl = (id: string) => `${dealUrl}&focus=next-step&step=${id}`;
      const row = (
        number: number,
        source_type: string,
        title: string,
        why: string | undefined,
        primary_action: string | undefined,
        fields: Loose = {},
      ) => ({
        item_id: `${source_type}:${id(number)}`,
        source_type,
        source_id: id(number),
        source_version: "1",
        source_state: "needs_attention",
        base_version: "1:0:inbox",
        title,
        why,
        primary_action,
        activity_at: NOW.toISOString(),
        completed_at: null,
        due_on: null,
        hold_until: null,
        snoozed_until: null,
        disposition: "inbox",
        section: "inbox",
        unseen: false,
        context_label: "Example Dental",
        open_url: dealUrl,
        kind_label: "Task",
        action_id: null,
        action_version: null,
        deal_id: deal,
        merged_source_ids: [id(number)],
        waiting_version: 0,
        waiting_on: null,
        ...fields,
      });
      const completed = { source_state: "done", section: "done", completed_at: NOW.toISOString() };
      const task = row(
        2,
        "next_action",
        "Follow-up due for Example Dental — send the lease",
        "Pat requested the lease at the tour.",
        "Mark done",
        { action_id: step, action_version: 1, open_url: stepUrl(step), due_on: "2026-11-02", days_late: 1 },
      );
      const followUp = row(
        19,
        "capture_post_call_action",
        "Call with Pat Example left a follow-up — call Pat back",
        "Pat asked for a callback.",
        "Mark done",
        {
          kind_label: "Call follow-up",
          action_id: id(19),
          action_version: 1,
          open_url: `/calls?session=${id(12)}`,
          source_activity: { kind: "call", happened_at: NOW.toISOString(), contact: "Pat Example" },
        },
      );
      const completion = row(
        5,
        "notification",
        "A call may confirm a step for Example Dental — check whether the plan was sent",
        "The call mentions that the plan was sent.",
        "Review completion",
        {
          open_url: stepUrl(reviewStep),
          completion_review: { proposal_id: id(8), next_step_id: reviewStep, can_resolve: true },
        },
      );
      const activity = {
        kind: "meeting",
        id: id(9),
        happened_at: "2026-11-03T02:00:00Z",
        summary: "The practice asked for a floor plan.",
      };
      const meeting = row(
        6,
        "notification",
        "Meeting about Example Dental left a decision — review suggestions",
        "The practice asked for a floor plan.",
        "Review suggestions",
        {
          item_id: `suggestion:${id(6)}`,
          kind_label: "Suggestion",
          deal_id: null,
          suggestions: [{ id: id(10) }],
          source_activity: activity,
        },
      );
      const call = row(
        11,
        "capture_session",
        "Call with Pat Example left a decision — review suggestions",
        "Pat asked for a callback.",
        "Review suggestions",
        {
          item_id: `suggestion:${id(11)}`,
          kind_label: "Call",
          deal_id: null,
          open_url: `/calls?session=${id(12)}`,
          suggestions: [{ id: id(13) }],
          source_activity: { ...activity, kind: "call", id: id(12) },
        },
      );
      const reminder = row(
        3,
        "notification",
        "Checklist item due for Example Dental — review lease clauses",
        "The lease checklist is due today.",
        "Open checklist item",
        { kind_label: "Update", checklist_item_ref: `deal-item:${checklist}` },
      );
      const requirement = row(
        18,
        "notification",
        "Checklist item due for Example Dental — read attorney comments",
        "The attorney comments are ready.",
        "Open checklist item",
        { kind_label: "Update", checklist_item_ref: "attorney_comments" },
      );
      const feedback = row(
        7,
        "notification",
        "Tour feedback on Cedar Suite — review feedback",
        "The exam rooms are bright. Recorded Nov 3, 2026.",
        "Review feedback",
        {
          kind: "tour_feedback",
          kind_label: "Tour feedback",
          open_url: `${dealUrl}&property=${property}${planner ? "&mode=live" : ""}`,
        },
      );
      const ownDone = row(
        15,
        "next_action",
        "Follow-up completed for Example Dental — send the brochure",
        "Pat had asked for a brochure.",
        "Open",
        { ...completed, action_id: id(15), action_version: 1, undo_completion: true, open_url: stepUrl(id(15)) },
      );
      const otherDone = row(
        4,
        "next_action",
        "Follow-up completed for Example Dental — send the brochure cover",
        undefined,
        "Open",
        {
          ...completed,
          action_id: otherStep,
          action_version: 1,
          undo_completion: false,
          open_url: `${dealUrl}&focus=next-step`,
        },
      );
      const legacy = row(16, "email_proposal", "Pat Example · Sample lease", undefined, undefined, {
        item_id: `suggestion:${id(16)}`,
        kind_label: "Suggestion",
        deal_id: null,
        suggestions: [{ id: id(17) }],
      });
      let items: ReviewItem[] = [
        task,
        followUp,
        reminder,
        requirement,
        completion,
        meeting,
        call,
        feedback,
        legacy,
        ownDone,
        otherDone,
      ];
      let shown: string | boolean;
      let savedStepDescription = "Send the signed lease";
      const writes: Write[] = [];
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
        route.fulfill({
          json: dashboardOf(
            // The fixture value carries fields the declared type leaves out.
            (shown ? items.filter((item) => item.item_id === shown) : items) as Parameters<typeof dashboardOf>[0],
          ),
        }),
      );
      await page.route("**/mcp", (route) => {
        const { name, arguments: args } = route.request().postDataJSON().params;
        let result: Loose = { ok: true, items: [], deals: [] };
        if (name === "read-home-inbox-v5")
          result = {
            ...result,
            schema_version: "home-inbox.v5",
            engine_marks: true,
            home_mark_drop: true,
            home_proposal_drop: true,
            truncated: false,
            limit: 1000,
            working_collapsed: true,
            items,
          };
        if (name === "get-deal-room")
          result = {
            deal_id: args.deal,
            name: "Example Dental",
            email_follow_ups: [],
            next_actions: [
              {
                id: step,
                description: savedStepDescription,
                owner: "joe",
                status: "done",
                ...(width === 1440 && { title: "Signed lease" }),
              },
            ],
            items: [{ id: checklist, title: "Review lease clauses", status: "open", bullets: [] }],
            checklist: {
              schema_version: "deal-checklist.v1",
              template_state: "current",
              due_items: [],
              phases: [
                {
                  id: "legal",
                  label: "Legal",
                  items: [
                    {
                      id: "attorney_comments",
                      label: "Read attorney comments",
                      status: "due",
                      evidence_ref: "Example attorney memo",
                      source: { record_verb: "add-deal-note" },
                    },
                  ],
                },
              ],
            },
          };
        if (name === "read-engine-home-proposal")
          result = {
            proposal_id: args.id,
            kind: args.id === id(8) ? "next_step_done" : "next_step",
            what: "Send the floor plan",
            evidence: "Discussed the plan.",
            source_activity: { ...activity, kind: args.id === id(13) ? "call" : "meeting" },
          };
        if (name === "decide-engine-home-proposal") {
          writes.push([name, args.id, args.decision]);
          items = items.filter(
            (item) =>
              item.completion_review?.proposal_id !== args.id &&
              !item.suggestions?.some((entry) => entry.id === args.id),
          );
          result = { proposal_id: args.id, status: "accepted" };
        }
        if (name === "end-engine-home-step") {
          writes.push([name, args.id, args.resolution]);
          items = items.map((item) =>
            item === task
              ? { ...item, ...completed, primary_action: "Open", action_version: 2, undo_completion: true }
              : item,
          );
          result = { next_step_id: args.id, status: "done", change_id: 2 };
        }
        if (name === "reopen-engine-home-step") {
          writes.push([name, args.id]);
          items = items.map((item) =>
            item === ownDone
              ? {
                  ...item,
                  source_state: "needs_attention",
                  section: "inbox",
                  completed_at: null,
                  primary_action: "Mark done",
                  undo_completion: false,
                }
              : item,
          );
          result = { next_step_id: args.id, status: "open" };
        }
        if (name === "save-engine-home-mark") {
          writes.push([name, args.item_id, args.action]);
          items = items.filter((item) => item.item_id !== args.item_id);
          result = {
            ok: true,
            item_id: args.item_id,
            base_version: "1:1:inbox",
            previous: { disposition: null, snoozed_until: null },
          };
        }
        return route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(result) }] } } });
      });
      await open("/?mode=live");
      const phone = width < 760;
      const card = (item: { item_id: string; title?: string; why?: string | undefined }) =>
        page.locator(`[data-inbox-row="${item.item_id}"]`);
      const moveRow = (item: { item_id: string; title?: string; why?: string | undefined }) =>
        card(item).locator(".home-move-row");
      // Selecting a move shows it in the focus pane, or in a sheet on a phone.
      const detail = page.locator(".home-focus-host");
      const review = detail.getByRole("region", { name: /Details for/ });
      const paneActions = () => detail.locator(".v2-pane-actions button:not(.drop-chip)").allTextContents();
      const closeSheet = async () => {
        const sheet = page.locator("dialog.v2-sheet[open]");
        if (phone && (await sheet.count())) {
          await page.keyboard.press("Escape");
          await detail.waitFor({ state: "detached" });
        }
      };
      const select = async (item: { item_id: string; title?: string; why?: string | undefined }) => {
        await closeSheet();
        await moveRow(item).click();
        await detail.getByRole("heading", { name: required(item.title), exact: true }).waitFor();
      };
      await card(task).waitFor();
      const gone = (item: { item_id: string; title?: string; why?: string | undefined }) =>
        page.waitForFunction(
          (id) =>
            ![...document.querySelectorAll("[data-inbox-row]")].some(
              // The fixture value carries fields the declared type leaves out.
              (row) => (row as HTMLElement).dataset.inboxRow === id,
            ),
          item.item_id,
        );
      const show = async (item: { item_id: string; title?: string; why?: string | undefined }) => {
        shown = item.item_id;
        await open("/?mode=live");
        await card(item).waitFor();
      };
      if (process.env.HOME_CARD_SCREENSHOTS) {
        await mkdir(process.env.HOME_CARD_SCREENSHOTS, { recursive: true });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({
          path: join(process.env.HOME_CARD_SCREENSHOTS, `home-${width}-${theme}.png`),
          fullPage: true,
        });
      }

      for (const item of [task, followUp, reminder, requirement, completion, meeting, call, feedback]) {
        await show(item);
        assert.equal(await moveRow(item).locator(".v2-row-title").textContent(), item.title);
        const box = await moveRow(item).boundingBox();
        assert.ok(
          required(box?.width) >= controlFloor(width) && required(box?.height) >= controlFloor(width),
          `${item.title} touch target`,
        );
        await select(item);
        assert.ok((await renderedText(detail)).includes(text(item.why)), `${item.title} shows why`);
        const actions = await paneActions();
        if (item.action_id !== null) assert.deepEqual(actions, ["Mark done", "Snooze", "Drop card"]);
        else
          assert.ok(
            actions.includes("Snooze") && !actions.includes("Review"),
            `${item.title} snoozes from its pane: ${actions}`,
          );
      }
      await closeSheet();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (width === 390) {
        await page.addScriptTag({ content: axe.source });
        const violations = await page
          .getByRole("region", { name: "Inbox cards", exact: true })
          .evaluate(async (root) => {
            // The axe script tag adds its runner to the page window.
            const runner = (Object(window) as { axe: typeof axe }).axe;
            return (
              await runner.run(root, {
                runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
              })
            ).violations;
          });
        assert.deepEqual(violations, []);
      }
      await show(task);
      await card(task).getByText("1 day late", { exact: false }).waitFor();
      assert.equal(await card(ownDone).count(), 0);
      assert.equal(await card(otherDone).count(), 0);
      await show(legacy);
      await select(legacy);
      assert.deepEqual(await paneActions(), ["Snooze"]);

      await show(meeting);
      await select(meeting);
      await detail.getByText(/From this meeting.*Nov 2/).waitFor();
      await show(call);
      await select(call);
      await detail.getByText(/From your call.*Nov 2/).waitFor();
      await review.getByRole("button", { name: "Accept", exact: true }).click();
      await gone(call);
      assert.deepEqual(writes.at(-1), ["decide-engine-home-proposal", id(13), "accept"]);
      await show(completion);
      await select(completion);
      await review.getByText("Discussed the plan.", { exact: true }).waitFor();
      assert.equal(
        await detail.getByRole("link", { name: "Open deal", exact: true }).getAttribute("href"),
        stepUrl(reviewStep),
      );
      await review.getByRole("button", { name: "Yes, it’s done", exact: true }).click();
      await gone(completion);
      assert.deepEqual(writes.at(-1), ["decide-engine-home-proposal", id(8), "accept"]);
      await show(feedback);
      await select(feedback);
      // Tour feedback has nothing to decide in the pane; its record link opens the property on the deal.
      assert.ok((await renderedText(detail.locator(".v2-pane-facts"))).includes(text(feedback.why)));
      await detail.getByRole("link", { name: "Open deal", exact: true }).click();
      if (planner) await page.locator("html[data-deal-tours-from-engine]").waitFor({ state: "attached" });
      const propertyView = page.getByRole("dialog", { name: "Property", exact: true });
      await propertyView.getByText("100 Cedar Suite", { exact: true }).waitFor();
      assert.deepEqual(carrPropertyRequests, [property]);
      assert.equal(await propertyView.getByText("200 Other Suite", { exact: true }).count(), 0);
      assert.deepEqual(tourRequests, [], "opening the property leaves Client portal closed");
      await show(feedback);
      await select(feedback);
      await detail.locator(".v2-pane-actions").getByRole("button", { name: "Mark done", exact: true }).click();
      await gone(feedback);
      assert.deepEqual(writes.at(-1), ["save-engine-home-mark", feedback.item_id, "done"]);
      await show(task);
      await select(task);
      await detail.locator(".v2-pane-actions").getByRole("button", { name: "Mark done", exact: true }).click();
      await gone(task);
      assert.deepEqual(writes.at(-1), ["end-engine-home-step", step, "done"]);
      // A checklist item's record link opens the item on the deal page.
      await show(reminder);
      await select(reminder);
      await detail.getByRole("link", { name: "Open deal", exact: true }).click();
      await page.getByRole("dialog", { name: "Review lease clauses", exact: true }).waitFor();
      await show(requirement);
      await select(requirement);
      await detail.getByRole("link", { name: "Open deal", exact: true }).click();
      await page.getByText("Example attorney memo", { exact: true }).waitFor();
      await open(`${stepUrl(step)}&mode=live`);
      const completedStep = page.getByRole("region", { name: "Completed step", exact: true });
      await completedStep.getByText("Send the signed lease", { exact: true }).waitFor();
      await page.waitForFunction(
        (id) => document.activeElement?.getAttribute("data-detail-focus") === `next-step-${id}`,
        step,
      );
      savedStepDescription = "Send the updated signed lease";
      // Refresh waits in Edit details; this deal read starts from it without leaving Overview.
      await page.locator('[data-refresh-detail][aria-label="Refresh deal"]').dispatchEvent("click");
      await completedStep.getByText(savedStepDescription, { exact: true }).waitFor();
    });

  for (const width of [390, 1440])
    test(`Follow-up destinations retain exact steps and their origin at ${width}px`, async (t) => {
      const { page, open } = await scenario(t, {
        root: join(outDir, "site"),
        now: NOW,
        page: { viewport: { width, height: 900 } },
      });
      page.setDefaultTimeout(5000);
      const prospect = "00000000-0000-4000-8000-000000000031";
      const person = "00000000-0000-4000-8000-000000000032";
      const prospectStep = "00000000-0000-4000-8000-000000000033";
      const relationshipStep = "00000000-0000-4000-8000-000000000034";
      const otherStep = "00000000-0000-4000-8000-000000000035";
      const completedStep = "00000000-0000-4000-8000-000000000036";
      const tasks: string[][] = [
        [
          prospectStep,
          "Ask about the site",
          `/deals?prospect=${prospect}&focus=follow-up&step=${prospectStep}&mode=live`,
        ],
        [
          relationshipStep,
          "Send the floor plan",
          `/relationships?node=party:${person}&step=${relationshipStep}&mode=live`,
        ],
        [
          completedStep,
          "Confirm the tour",
          `/deals?prospect=${prospect}&focus=follow-up&step=${completedStep}&mode=live`,
        ],
      ];
      const at = NOW.toISOString();
      const inbox = {
        ok: true,
        schema_version: "home-inbox.v5",
        truncated: false,
        limit: 1000,
        engine_marks: true,
        working_collapsed: true,
        home_mark_drop: true,
        items: tasks.map(([id, title, open_url]) => ({
          item_id: `next_action:${id}`,
          source_id: id,
          source_type: "next_action",
          source_version: "3",
          source_state: id === completedStep ? "done" : "needs_attention",
          activity_at: at,
          completed_at: id === completedStep ? at : null,
          due_on: "2026-11-03",
          hold_until: null,
          unseen: false,
          disposition: "inbox",
          snoozed_until: null,
          section: id === completedStep ? "done" : "inbox",
          base_version: "3:0:inbox",
          waiting_version: 0,
          waiting_on: null,
          context_label: "Example contact",
          title,
          open_url,
          kind_label: "Task",
          merged_source_ids: [id],
          action_id: id,
          action_version: 3,
          deal_id: null,
        })),
      };
      const origin = { set_by: "Example Partner", set_at: at };
      const prospectRow = {
        party_id: prospect,
        name: "Example Practice",
        how_found: "referral",
        owner: "joe",
        needs_attention: false,
        latest_note: null,
        change_id: 1,
        notes: [],
        follow_ups: [
          {
            next_step_id: otherStep,
            owner: "dell",
            what: "Older step with no recorded origin",
            due_on: "2026-11-01",
            change_id: 2,
            set_at: at,
            set_by: null,
            set_from: null,
          },
          {
            next_step_id: prospectStep,
            owner: "joe",
            what: required(required(tasks[0])[1]),
            due_on: "2026-11-03",
            change_id: 3,
            ...origin,
            set_from: "email",
          },
        ],
      };
      await page.addInitScript(() =>
        localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ walkthroughSeen: { joe: true } })),
      );
      await page.route("**/auth/session", (route) =>
        route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
      );
      await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
        // The fixture value carries fields the declared type leaves out.
        route.fulfill({ json: dashboardOf(inbox.items as Parameters<typeof dashboardOf>[0]) }),
      );
      await page.route("**/mcp", (route) => {
        const { id, params } = route.request().postDataJSON();
        const board = {
          schema_version: "local-deals-board.v2",
          actor: "joe",
          deals: [],
          board_from_engine: true,
          engine_prospects: true,
          next_deal_saves: true,
        };
        const value =
          params.name === "read-home-inbox-v5" ? inbox : params.name === "deal-room-board" ? board : { items: [] };
        return route.fulfill({
          json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(value) }] } },
        });
      });
      await page.route("**/api/engine/prospects**", (route) => {
        const url = new URL(route.request().url());
        if (!url.pathname.endsWith(prospect)) return route.fulfill({ json: { prospects: [prospectRow], count: 1 } });
        const completed = url.searchParams.get("step") === completedStep;
        return route.fulfill({
          json: {
            ...prospectRow,
            ...(completed && {
              completed_follow_up: {
                next_step_id: completedStep,
                owner: "joe",
                what: required(required(tasks[2])[1]),
                due_on: "2026-11-03",
                change_id: 4,
                ...origin,
                set_from: "email",
              },
            }),
          },
        });
      });
      let olderEngine = false;
      await page.route("**/api/v1/business/relationships?*", (route) => {
        const step = new URL(route.request().url()).searchParams.get("step");
        if (olderEngine && step) return route.fulfill({ status: 400, json: { error: "QUERY_INVALID" } });
        return route.fulfill({
          json: {
            schema: "carr-relationship-network.v1",
            observed_at: at,
            valid_until: new Date(NOW.getTime() + 120_000).toISOString(),
            nodes: [{ id: `party:${person}`, kind: "contact", name: "Example Contact", verticals: [] }],
            referrals: [],
            edges: [],
            suggestions: [],
            ...(step === relationshipStep && {
              focused_step: {
                id: step,
                party_id: person,
                what: required(required(tasks[1])[1]),
                status: "open",
                ...origin,
                set_from: "meeting",
              },
            }),
          },
        });
      });

      // A contact opens beside the map, or in a sheet on a phone.
      const contactView = () => page.getByRole(width < 760 ? "dialog" : "complementary", { name: "Example Contact" });
      for (const [id, title] of tasks) {
        const isProspect = id !== relationshipStep;
        await open("/?mode=live");
        const moves = page.getByRole("region", { name: "Your Moves", exact: true });
        const move = moves.getByRole("button", { name: required(title) });
        if (id === completedStep) {
          await moves.locator(".home-move-row").first().waitFor();
          assert.equal(await move.count(), 0);
          await open(required(required(tasks.find(([stepId]) => stepId === id))[2]));
        } else {
          await move.click();
          await page
            .locator(".home-focus-host")
            .getByRole("link", { name: /^Open (deal|record)$/ })
            .click();
        }
        const dialog = isProspect ? page.getByRole("dialog", { name: "Example Practice" }) : contactView();
        const step = dialog.locator(":focus");
        await step.getByText(/Set by Example Partner · Nov 3.*10:00 AM · From an? (email|meeting)/).waitFor();
        assert.match(await renderedText(step), new RegExp(required(title)));
        assert.match(await renderedText(step), isProspect ? /From an email/ : /From a meeting/);
        if (id === completedStep) assert.match(await renderedText(step), /Done/);
        await animationsSettled(page);
        const box = await step.boundingBox();
        assert.ok(box && box.y >= 0 && box.y + box.height <= 900);
        if (isProspect) {
          const unknown = dialog.getByRole("listitem").filter({ hasText: "Older step with no recorded origin" });
          assert.doesNotMatch(await renderedText(unknown), /Set |From /);
        }
      }
      olderEngine = true;
      await open(required(required(tasks[1])[2]));
      const contact = contactView();
      await contact.waitFor();
      assert.equal(await contact.getByText(required(required(tasks[1])[1]), { exact: true }).count(), 0);
      assert.equal(await page.getByText("Connections temporarily unavailable").isVisible(), false);
    });

  for (const fragment of [
    "homeCallTasks",
    "homeEmailFollowups",
    "homeOverdueReviews",
    "homeBrief",
    "homeReplyOutcomes",
  ])
    test(`legacy Home bookmark ${fragment}`, async (t) => {
      const run = await scenario(t, { root: join(outDir, "site"), now: NOW, page: {} });
      const { page } = run;
      await run.open(`/?review=2#${fragment}`);
      await page.waitForURL((url) => url.pathname === "/" && url.search === "?review=2" && !url.hash, {
        timeout: 5000,
      });
      await page.locator("#homeRoot[data-home-ready]").waitFor();
    });

  test("late automatic Home walkthrough preserves an open account menu", async (t) => {
    const run = await scenario(t, { root: join(outDir, "site"), now: NOW, page: {} });
    const { page } = run;
    await page.route("**/auth/session", (route) =>
      route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
    );
    await page.route("**/mcp", (route) =>
      route.fulfill({ json: { result: { content: [{ type: "text", text: "{}" }] } } }),
    );
    const gate = await run.hold("**/js/ui-app-walkthrough.generated.js{,?v=*}");
    await run.open(`/?mode=live`, { waitUntil: "domcontentloaded" });
    const account = page.getByRole("button", { name: "Joe: account and settings", exact: true });
    await account.click();
    assert.equal(await page.locator("#accountMenu").isVisible(), true);
    await gate.requested;
    gate.release();
    await page.evaluate(() => import(String("/js/ui-app-walkthrough.generated.js")).then(() => true));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator("#accountMenu").isVisible(), true);
    assert.equal(await page.locator("[data-walkthrough]").count(), 0);
  });

  test("Home keeps the Deal tag when the chosen filter shows steps alone", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    setItems(state, [step(1, "Send the example plan"), mailCard]);
    await open("/?mode=live");
    const moves = page.getByRole("region", { name: "Your Moves", exact: true });
    const row = moves.locator(".home-move-row", { hasText: "Send the example plan" });
    const category = row.getByText("Deal", { exact: true });
    await category.waitFor();
    await moves.getByRole("button", { name: /^Tasks\b/ }).click();
    await category.waitFor();
    assert.equal(await row.isVisible(), true);
    await moves.getByRole("button", { name: /^All\b/ }).click();
    await category.waitFor();
  });

  test("Home uses reported lateness", async (t) => {
    const { page, open, state } = await dashboard(t, 390, "light", "UTC");
    await page.clock.setSystemTime(new Date("2026-11-04T02:00:00Z"));
    setItems(state, [
      step(1, "Send the signed lease", { card_id: "lease", due_on: "2026-10-31", days_late: 3 }),
      step(3, "Check in with the surveyor", {
        card_id: "vendor",
        due_on: "2026-11-01",
        days_late: 2,
        deal_id: null,
        open_url: `/relationships?node=party:${id(90)}&step=${id(3)}`,
      }),
      step(4, "Review the completed site visit", {
        card_id: "completion",
        due_on: "2026-11-02",
        days_late: 1,
        source_type: "notification",
        source_id: id(44),
        merged_source_ids: [id(44)],
        action_id: null,
        why: "A meeting note says the visit happened.",
        primary_action: "Review completion",
        completion_review: { proposal_id: id(44), next_step_id: id(4), can_resolve: true },
      }),
      {
        ...mailCard,
        title: "Review where to file the email",
        primary_action: "Choose vendor",
        filing_choices: [vendorChoice],
      },
      step(2, "Ask the surveyor for pricing", { card_id: "pricing", due_on: "2026-11-02" }),
    ]);
    await open("/?mode=live");
    const moves = page.getByRole("region", { name: "Your Moves", exact: true });
    const titles = (rows: Locator) =>
      rows.locator('[data-inbox-row]:not([data-inbox-row^="weekly-opportunities:"]) .v2-row-title').allTextContents();
    await moves.locator(".home-move-row", { hasText: "Review where to file the email" }).waitFor();
    assert.equal(await page.getByRole("link", { name: "All reasons", exact: true }).count(), 0);
    // Only reminders are late, by the days the engine reports: the completion review, the email and an unreported due date are not.
    const late = moves.locator(".home-move-group").filter({ has: page.getByRole("heading", { name: /^Overdue/ }) });
    assert.deepEqual(await titles(late), ["Send the signed lease", "Check in with the surveyor"]);
    for (const label of ["3 days late", "2 days late"])
      assert.ok(await late.getByText(label, { exact: true }).isVisible(), await renderedText(moves));
    assert.equal(
      await moves
        .locator(".home-move-group")
        .filter({ hasNot: page.getByRole("heading", { name: /^Overdue/ }) })
        .getByText(/days? late/)
        .count(),
      0,
    );
    assert.deepEqual((await titles(moves)).sort(), [
      "Ask the surveyor for pricing",
      "Check in with the surveyor",
      "Review the completed site visit",
      "Review where to file the email",
      "Send the signed lease",
    ]);
  });

  for (const width of [390, 1440])
    test(`Home review shows the whole next-step instruction at ${width}px`, async (t) => {
      const { page, open, state } = await dashboard(t, width, "light");
      setItems(state, [mailCard]);
      fixtureState(state).proposalInstruction =
        "Check the dimensions and send the revised floor plan to the practice manager. ".repeat(8).trim();
      await open("/?mode=live");
      await page.getByRole("button", { name: mailCard.title }).click();
      await page.getByRole("combobox", { name: "Decision", exact: true }).selectOption(id(42));
      await page.getByRole("button", { name: "Edit suggestion", exact: true }).click();
      const field = page.getByRole("textbox", { name: "Next step", exact: true });
      await field.waitFor();
      assert.equal(await field.inputValue(), fixtureState(state).proposalInstruction);
      assert.deepEqual(
        await field.evaluate((node) => [
          node.scrollWidth <= node.clientWidth,
          node.scrollHeight <= node.clientHeight,
          node.clientHeight > 44,
        ]),
        [true, true, true],
      );
    });

  test("Home shows suggestion validation below the form and in view at 390×844", async (t) => {
    const { page, open, state } = await dashboard(t, 390, "light");
    await page.setViewportSize({ width: 390, height: 844 });
    setItems(state, [mailCard]);
    await open("/?mode=live");
    await page.getByRole("button", { name: mailCard.title }).click();
    await page.getByRole("combobox", { name: "Decision", exact: true }).selectOption(id(42));
    await page.getByRole("button", { name: "Edit suggestion", exact: true }).click();
    const review = page.getByRole("region", { name: `Details for ${mailCard.title}` });
    const nextStep = review.getByRole("region", { name: "Next step" });
    await nextStep.getByRole("textbox", { name: "Next step", exact: true }).fill("");
    const accept = nextStep.getByRole("button", { name: "Accept", exact: true });
    await accept.click();

    const validation = review.getByRole("status").filter({ hasText: "Enter a next step before accepting." });
    const form = review.locator("form");
    const thread = review.getByRole("region", { name: "Email thread" });
    await assertBefore(thread, form, "the suggestion form follows the email thread");
    assert.deepEqual(
      await validation.evaluate(
        (node, form) => {
          const { left, top, width, height } = node.getBoundingClientRect();
          return {
            belowForm: form.compareDocumentPosition(node) === Node.DOCUMENT_POSITION_FOLLOWING,
            inView: node.contains(document.elementFromPoint(left + width / 2, top + height / 2)),
          };
        },
        await form.elementHandle(),
      ),
      { belowForm: true, inView: true },
    );

    await page.route("**/mcp", (route) =>
      route.request().postDataJSON().params.name === "decide-engine-home-proposal"
        ? route.abort("connectionreset")
        : route.fallback(),
    );
    await nextStep.getByRole("textbox", { name: "Next step", exact: true }).fill("Send the floor plan");
    await accept.click();
    const uncertain = review.getByRole("alert").filter({ hasText: "The result is uncertain." });
    await assertBefore(form, uncertain, "the uncertain result follows the suggestion form");
    await assertBefore(
      uncertain,
      review.getByRole("button", { name: "Check outcome" }),
      "the retry follows the uncertain result",
    );
  });

  test("Home suggestion instructions submit on Enter and add a line on Shift+Enter", async (t) => {
    const { page, open, state } = await dashboard(t, 390, "light");
    setItems(state, [mailCard]);
    fixtureState(state).filingWrites = [];
    await open("/?mode=live");
    await page.getByRole("button", { name: mailCard.title }).click();
    await page.getByRole("combobox", { name: "Decision", exact: true }).selectOption(id(42));
    await page.getByRole("button", { name: "Edit suggestion", exact: true }).click();
    const field = page.getByRole("textbox", { name: "Next step", exact: true });
    await field.fill("Check the floor plan");
    await field.press("Shift+Enter");
    assert.equal(await field.inputValue(), "Check the floor plan\n");
    assert.deepEqual(fixtureState(state).filingWrites, []);
    await field.press("S");
    await field.press("Enter");
    await field.waitFor({ state: "hidden" });
    assert.deepEqual(
      fixtureState(state).filingWrites.map(({ decision, edits }) => ({ decision, edits })),
      [{ decision: "accept", edits: { what: "Check the floor plan\nS", due_on: null } }],
    );
  });

  for (const scenario of ["after refreshing a conflict", "without a current step", "after changing its owner"])
    test(`Home accepts a call suggestion ${scenario}`, async (t) => {
      const { page, open, state } = await dashboard(t, 390, "light");
      const changeOwner = scenario === "after changing its owner";
      const staleStep = scenario === "after refreshing a conflict";
      const proposalId = id(42);
      const joe = id(45);
      const dell = id(46);
      await page.route("**/api/engine/deals/step-owners", (route) =>
        route.fulfill({
          json: [
            { slug: "joe", owner_party_id: joe, label: "Joe" },
            { slug: "dell", owner_party_id: dell, label: "Dell" },
          ],
        }),
      );
      const card = {
        ...mailCard,
        title: "Review a call about the floor plan",
        source_type: "capture_session",
        kind_label: "Call",
        suggestions: [{ id: proposalId }],
      };
      const currentStep = { next_step_id: id(43), change_id: 41, what: "Share the sample plan", due_on: "2026-11-08" };
      const proposal = {
        deal_id: id(90),
        what: currentStep.what,
        due_on: "2026-11-10",
        thread: undefined,
        evidence: "Discussed next steps.",
        source_activity: { kind: "call", id: id(44), happened_at: NOW.toISOString() },
        owner_party_id: joe,
        current_step: staleStep || changeOwner ? currentStep : null,
      };
      setItems(state, [card]);
      state.proposals = { [proposalId]: proposal };
      const writes: Loose[] = [];
      await page.route("**/mcp", async (route) => {
        const request = route.request();
        if (request.postDataJSON().params.name !== "decide-engine-home-proposal") return route.fallback();
        const response = await worker.fetch(
          new Request(request.url(), {
            method: request.method(),
            headers: request.headers(),
            body: request.postData(),
          }),
          {
            APP_ENV: "production",
            PARTNER_APP: {
              fetch: async (engineRequest) => {
                assert.equal(new URL(engineRequest.url).pathname, `/api/engine/proposals/${proposalId}/decision`);
                const body = await engineRequest.json();
                writes.push(body);
                if (body.edits?.owner_party_id === dell && body.seen_current_step != null) {
                  return Response.json({ error: "version_conflict", current_version: null }, { status: 409 });
                }
                if (staleStep && writes.length === 1) {
                  proposal.current_step = { ...currentStep, change_id: 42, due_on: "2026-11-09" };
                  return Response.json({ error: "version_conflict", current_version: 42 }, { status: 409 });
                }
                setItems(state, []);
                return Response.json({ proposal_id: proposalId, status: "accepted" });
              },
            },
          },
        );
        await route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        });
      });
      await open("/?mode=live");
      const row = page.getByRole("button", { name: card.title });
      await row.click();
      const review = page.getByRole("region", { name: `Details for ${card.title}` });
      const draftStep = review.getByRole("textbox", { name: "Next step", exact: true });
      const draftDate = review.getByLabel("Due date", { exact: true });
      const owner = review.getByRole("combobox", { name: "Owner", exact: true });
      await review.getByRole("button", { name: "Edit suggestion", exact: true }).click();
      const accept = review.getByRole("button", { name: "Accept", exact: true });
      assert.equal(await owner.inputValue(), joe);
      if (changeOwner) await owner.selectOption({ label: "Dell" });
      await draftStep.fill("  SHARE the sample plan  ");
      await draftDate.fill("2026-11-12");
      const decision = page.waitForResponse(
        (response: Response) =>
          new URL(response.url()).pathname === "/mcp" &&
          response.request().postDataJSON()?.params?.name === "decide-engine-home-proposal",
      );
      await accept.click();
      assert.equal((await decision).status(), staleStep ? 409 : 200);
      if (staleStep) {
        await review.getByRole("alert").filter({ hasText: "The deal’s next step changed before you saved." }).waitFor();
        assert.deepEqual(required(writes[0]).seen_current_step, {
          next_step_id: currentStep.next_step_id,
          change_id: 41,
        });
        assert.equal(await accept.isDisabled(), true);
        await review.getByRole("button", { name: "Refresh current next step" }).click();
        await review.getByText(/Current next step.*Nov 9, 2026/).waitFor();
        await review.getByText("Discussed next steps.", { exact: true }).waitFor();
        assert.equal(await draftStep.inputValue(), "  SHARE the sample plan  ");
        assert.equal(await draftDate.inputValue(), "2026-11-12");
        assert.equal(writes.length, 1);
        await accept.click();
      }
      await row.waitFor({ state: "detached" });
      const saved = required(writes.at(-1));
      if (changeOwner) assert.equal(Object.hasOwn(saved, "seen_current_step"), false);
      else
        assert.deepEqual(
          saved.seen_current_step,
          staleStep ? { next_step_id: currentStep.next_step_id, change_id: 42 } : null,
        );
      assert.deepEqual(saved.edits, {
        what: "  SHARE the sample plan  ",
        due_on: "2026-11-12",
        ...(changeOwner && { owner_party_id: dell }),
      });
      if (staleStep) assert.notEqual(required(writes[0]).idempotency_key, saved.idempotency_key);
    });

  for (const available of [true, false])
    test(`Home email suggestions ${available ? "share one thread" : "hide a missing mailbox source"}`, async (t) => {
      const { page, open, state } = await dashboard(t, 390, "light", "UTC");
      const why = "The practice manager asked for the floor plan.";
      setItems(state, [{ ...mailCard, why, primary_action: "Review suggestions" }]);
      if (!available) fixtureState(state).thread = [];
      await open("/?mode=live");
      const queue = page.getByRole("region", { name: /^(Email|Your Moves)$/ });
      const row = queue.locator("[data-inbox-row]").filter({ has: page.getByRole("button", { name: mailCard.title }) });
      await row.getByRole("button", { name: mailCard.title }).click();
      const review = page.getByRole("region", { name: `Details for ${mailCard.title}` });
      await review.getByRole("combobox", { name: "Decision", exact: true }).selectOption(id(42));
      await page.locator(".home-focus-host .v2-pane-facts").getByText(why).waitFor();
      if (available) {
        const thread = review.getByRole("region", { name: "Email thread" });
        await thread.waitFor();
        assert.deepEqual(await thread.locator("li time").allTextContents(), ["Nov 2"]);
        await thread.getByRole("button", { name: /Show earlier emails/ }).click();
        assert.deepEqual(await thread.locator("time").allTextContents(), ["Nov 3", "Nov 2"]);
        assert.match(await renderedText(thread), /From Pat · Nov 3[\s\S]+From Maya · Nov 2/);
        await thread.getByText(mailSource.subject, { exact: true }).waitFor();
        for (const message of mailThread)
          assert.equal(await review.getByText(message.body, { exact: true }).count(), 1);
      } else {
        await review.getByText("The original email is unavailable.", { exact: true }).waitFor();
        assert.equal(await review.getByText(mailSource.subject, { exact: true }).count(), 0);
      }
      await review.getByText("The manager needs the floor plan.", { exact: true }).waitFor();
      assert.equal(await review.getByText(mailSource.body, { exact: true }).count(), 0);
      assert.equal(await review.getByRole("button", { name: "Accept", exact: true }).count(), 1);
      await review.getByRole("combobox", { name: "Decision", exact: true }).selectOption(id(41));
      await review.getByText("The email names the suite.", { exact: true }).waitFor();
    });

  const dealChoiceEmail = (
    number: number,
    name: string,
    sender: string,
    subject: string,
    why: string,
    happened_at: string,
  ) => {
    const item_id = `suggestion:${id(number)}`;
    return {
      ...mailCard,
      item_id,
      card_id: item_id,
      source_id: id(number),
      title: `Choose the deal for ${name}'s email`,
      why,
      primary_action: "Choose deal",
      source_activity: { kind: "email", id: id(number + 100), sender, sender_name: name, subject, happened_at },
      suggestions: [
        {
          id: id(number),
          kind: "possible_new_deal",
          activity_kind: "email",
          activity_id: id(number + 100),
          routing_revision: "0",
        },
      ],
      filing_choices: [dealChoice],
    };
  };
  const fridayEmail = dealChoiceEmail(
    71,
    "Maya Example",
    "maya@example.test",
    "Friday tour",
    "Friday morning works.",
    "2026-11-03T15:00:00Z",
  );
  const parkingEmail = dealChoiceEmail(
    72,
    "Maya Example",
    "MAYA@example.test",
    "Parking plan",
    "Use the west entrance.",
    "2026-11-02T20:00:00Z",
  );

  test("Home opens the full filing directory and files the focused deal in one tap", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    setItems(state, [fridayEmail]);
    state.proposals = {
      [id(71)]: {
        kind: "possible_new_deal",
        filing_choices: [dealChoice],
        source_activity: fridayEmail.source_activity,
      },
    };
    fixtureState(state).filingDeals = [
      { id: id(61), name: "Sample clinic", client: "Maple Dental", parked: true },
      { id: id(62), name: "West suite", client: "Pear Dental", stage: "closed", fileable: false },
      { id: id(63), name: "Last office", stage: "pending" },
    ];
    fixtureState(state).filingChecks = [];
    fixtureState(state).filingWrites = [];
    await open("/?mode=live");
    const directory = page.getByRole("region", { name: "Filing directory" });
    const search = directory.getByRole("searchbox");
    await expect(directory.getByRole("button", { name: /Sample clinic/ })).toBeVisible();
    await expect(directory.getByRole("button", { name: /West suite/ })).toBeDisabled();
    await search.focus();
    await search.press("ArrowDown");
    await expect(directory.getByRole("button", { name: /Sample clinic/ })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(directory.getByRole("button", { name: /Last office/ })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect
      .poll(() => fixtureState(state).filingWrites)
      .toEqual([
        {
          id: id(71),
          activity_id: fridayEmail.source_activity.id,
          decision: "accept",
          deal_id: id(63),
          idempotency_key: expect.any(String),
        },
      ]);
    assert.deepEqual(fixtureState(state).filingChecks, [{ id: id(71), deal_id: id(63) }]);
  });

  test("Home keeps remote filing results bound to the selected email and search", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const slow = Promise.withResolvers<void>();
    t.after(() => slow.resolve());
    const first = fridayEmail;
    const second = parkingEmail;
    setItems(state, [first, second]);
    const read = (email: Loose, proposalId: string) => ({
      kind: "possible_new_deal",
      filing_choices: [dealChoice, vendorChoice],
      routing_revision: "r1",
      source_activity: email.source_activity,
      target_name: proposalId,
    });
    state.proposals = {
      [first.source_id]: read(first, first.source_id),
      [second.source_id]: read(second, second.source_id),
    };
    const queries: Loose[] = [];
    let unavailable = true;
    fixtureState(state).readFilingOptions = async (params: URLSearchParams) => {
      queries.push(Object.fromEntries(params));
      const selected = params.get("proposal_id");
      const query = params.get("q");
      if (selected === first.source_id && !query && unavailable) {
        unavailable = false;
        return null;
      }
      if (selected === first.source_id && query === "delayed") await slow.promise;
      const initial = !query && !params.has("kind") && !params.has("after");
      const matches =
        selected === first.source_id && query === "delayed"
          ? [{ kind: "vendor", id: id(81), name: "Stale search name", context: "Tulsa" }]
          : query
            ? [
                { kind: "client", id: id(82), name: "Oak Clinic", context: "Dallas" },
                { kind: "lead", id: id(83), name: "Oak Clinic", context: "Austin" },
              ].filter(({ kind }) => !params.has("kind") || params.get("kind") === kind)
            : params.has("after")
              ? [{ kind: "vendor", id: id(84), name: "Page two survey", context: "Houston" }]
              : [{ kind: "vendor", id: id(85), name: "Page one survey", context: "Austin" }];
      return {
        proposal_id: selected,
        activity_id: params.get("activity_id"),
        routing_revision: "r1",
        allowed: ["deal", "vendor", "client", "lead"],
        suggested: [],
        filed_deals: [],
        directory: initial
          ? [
              {
                id: id(61),
                name: "Orchard suite",
                client: "Oak Clinic",
                stage: "pending",
                parked: false,
                fileable: true,
              },
            ]
          : [],
        matches,
        next: initial ? "second-page" : null,
      };
    };
    await open("/?mode=live");
    const directory = page.getByRole("region", { name: "Filing directory" });
    await expect(directory.getByText(/Filing directory unavailable/)).toBeVisible();
    await expect(directory.getByText("No matching records.")).toHaveCount(0);
    await directory.getByRole("button", { name: "Retry" }).click();
    await expect(directory.getByRole("button", { name: /Page two survey/ })).toBeVisible();
    const search = directory.getByRole("searchbox");
    await search.fill("oak");
    await expect(directory.getByRole("button", { name: /Orchard suite/ })).toBeVisible();
    await expect(directory.getByRole("button", { name: /Client · Oak Clinic · Dallas/ })).toBeVisible();
    await expect(directory.getByRole("button", { name: /Lead · Oak Clinic · Austin/ })).toBeVisible();
    await directory.getByRole("button", { name: "Leads", exact: true }).click();
    await expect(directory.getByRole("button", { name: /Lead · Oak Clinic · Austin/ })).toBeVisible();
    await expect(directory.getByRole("button", { name: /Client · Oak Clinic/ })).toHaveCount(0);
    await search.fill("delayed");
    await expect.poll(() => queries.some(({ q }) => q === "delayed")).toBe(true);
    await page.locator(`[data-inbox-row="${second.item_id}"] .home-move-row`).click();
    await expect(search).toHaveValue("");
    slow.resolve();
    await expect(directory.getByRole("button", { name: /Page two survey/ })).toBeVisible();
    await expect(directory.getByText("Stale search name")).toHaveCount(0);
    assert.ok(
      queries.some(
        ({ proposal_id, activity_id, after }) =>
          proposal_id === second.source_id && activity_id === second.source_activity.id && after === "second-page",
      ),
    );
  });

  for (const entry of ["Edit", "Decision"])
    test(`Home Ask Doc follows the related step selected through ${entry}`, async (t) => {
      const { page, open, state } = await dashboard(t, 1440, "light");
      const task = mailSuggestions[1];
      const draft = { ...draftCard(), suggestions: [task] };
      setItems(state, [draft]);
      const calls: Loose[] = [];
      await answerMoveQuestion(page, id(90), calls);
      await page.route("**/auth/session", (route) =>
        route.fulfill({
          headers: { "x-doctorcre-partner-sign-in": "engine" },
          json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
        }),
      );
      await open("/?mode=live");
      const pane = page.locator(".home-focus-host");
      const composer = pane.getByRole("form", { name: "Ask Doc" });
      const input = composer.getByRole("textbox", { name: "Ask Doc" });
      const question = "What should I do next?";
      await input.fill(question);
      await input.press("Enter");
      const dock = page.locator("#docCompanion");
      await expect(dock).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dock).toBeHidden();
      const decision = pane.getByRole("combobox", { name: "Decision" });
      if (entry === "Edit") await pane.getByRole("button", { name: "Edit suggestion" }).click();
      else await decision.selectOption(required(task).id);
      await expect(decision).toHaveValue(required(task).id);
      await expect(composer.getByText("Linked source · Send the floor plan", { exact: true })).toBeVisible();
      await expect(input).toHaveValue("");
      await input.fill(question);
      await input.press("Enter");
      await expect(dock).toBeVisible();
      await expect.poll(() => calls.length).toBe(2);
      assert.deepEqual(
        calls.map(({ context }) => context),
        [
          // The fixture value carries fields the declared type leaves out.
          { kind: "reply_draft", id: (draft as typeof draft & { reply_draft_id: string }).reply_draft_id, version: 1 },
          { kind: "email", id: required(task).activity_id },
        ],
      );
      assert.notEqual(required(calls[0]).idempotency_key, required(calls[1]).idempotency_key);
    });

  test("Home displays a grouped email copy and keeps the original filing pair", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const proposal = { ...mailSuggestions[0], filing_choices: [dealChoice] };
    const copyId = id(80);
    setItems(state, [{ ...mailCard, suggestions: [proposal], source_activity: { ...mailSource, id: copyId } }]);
    state.proposals = {
      [required(proposal.id)]: {
        filing_choices: proposal.filing_choices,
        source_activity: { ...mailSource, id: copyId },
        thread: [{ ...mailThread[0], activity_id: copyId }, mailThread[1]],
      },
    };
    fixtureState(state).filingWrites = [];
    const calls: Loose[] = [];
    await answerMoveQuestion(page, id(90), calls);
    await page.route("**/auth/session", (route) =>
      route.fulfill({
        headers: { "x-doctorcre-partner-sign-in": "engine" },
        json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
      }),
    );
    await open("/?mode=live");
    const pane = page.locator(".home-focus-host");
    const readEmail = pane.getByRole("button", { name: "Read email", exact: true });
    await expect(readEmail).toBeVisible();
    await readEmail.click();
    await expect(pane.getByRole("button", { name: "Show excerpt", exact: true })).toBeVisible();
    await expect(pane.getByText(required(mailThread[0]).body, { exact: true })).toBeVisible();
    await expect(pane.getByText(required(mailThread[1]).body, { exact: true })).toHaveCount(0);
    const question = pane.getByRole("textbox", { name: "Ask Doc" });
    await question.fill("Where does this belong?");
    await question.press("Enter");
    const dock = page.locator("#docCompanion");
    await expect(dock.getByText("Check the sample lease.")).toBeVisible();
    assert.deepEqual(
      calls.map(({ context }) => context),
      [
        {
          kind: "email",
          id: proposal.activity_id,
          workflow: "email_filing",
          proposal_id: proposal.id,
        },
      ],
    );
    await page.keyboard.press("Escape");
    await pane.getByRole("button", { name: /Deal · Sample clinic/ }).click();
    await expect
      .poll(() => fixtureState(state).filingWrites)
      .toEqual([
        {
          id: proposal.id,
          activity_id: proposal.activity_id,
          decision: "accept",
          deal_id: id(61),
          idempotency_key: expect.any(String),
        },
      ]);
  });

  for (const { width, failDock, late, readOnly } of [
    { width: 1440 },
    { width: 390, failDock: true },
    { width: 1440, late: true },
    { width: 390, readOnly: true },
  ])
    test(`Home Ask Doc keeps its exact filing source on ${width}px${failDock ? " during dock recovery" : late ? " after switching" : readOnly ? " read-only" : ""}`, async (t) => {
      const { page, open, state } = await dashboard(t, width, "light");
      const member = (subject: string, num: number) => ({
        proposal_id: id(num),
        activity_id: id(num + 10),
        subject,
        activity_kind: "email",
        kind: "file_to_deal",
        display_group: "both",
        routing_revision: "r1",
        filing_choices: [dealChoice],
      });
      const first = member("First sample source", 71);
      const second = member("Second sample source with the full instructions for the example clinic suite", 72);
      setItems(state, [{ ...draftCard(), filing_members: [first, second] }]);
      state.proposals = Object.fromEntries(
        [first, second].map((row) => [
          row.proposal_id,
          {
            kind: row.kind,
            filing_choices: row.filing_choices,
            routing_revision: row.routing_revision,
            source_activity: {
              kind: "email",
              id: row.activity_id,
              subject: row.subject,
              happened_at: now.toISOString(),
            },
          },
        ]),
      );
      fixtureState(state).filingWrites = [];
      const calls: Loose[] = [];
      const chatId = id(90);
      await answerMoveQuestion(page, chatId, calls);
      await page.route("**/auth/session", (route) =>
        route.fulfill({
          headers: { "x-doctorcre-partner-sign-in": "engine" },
          json: { actor: { slug: "joe" }, csrf_token: "synthetic", read_only: Boolean(readOnly) },
        }),
      );
      const pause = Promise.withResolvers<void>();
      if (late) {
        t.after(() => pause.resolve());
        await page.route("**/api/engine/doc/turns", async (route) => {
          await pause.promise;
          return route.fallback();
        });
      }
      const style = "**/css/doc-chats.css{,?v=*}";
      if (failDock) {
        await page.route(style, (route) => route.abort());
        await open("/deals?mode=live");
      }
      await open("/?mode=live");
      if (width === 390) await page.getByRole("button", { name: required(state.items[0]).title }).click();
      const picker = page.getByRole("combobox", { name: "Decision", exact: true });
      await picker.selectOption(second.proposal_id);
      const pane = page.locator(".home-focus-host");
      const composer = pane.getByRole("form", { name: "Ask Doc" });
      const input = composer.getByRole("textbox", { name: "Ask Doc" });
      await expect(composer.getByText(/Linked source · Second sample source/)).toBeVisible();
      assert.equal(calls.length, 0);
      if (readOnly) {
        await expect(input).toBeDisabled();
        await expect(composer.getByRole("button", { name: "Ask", exact: true })).toBeDisabled();
        return;
      }
      const question = "Which record matches this note?";
      const home = page.url();
      await input.fill(question);
      assert.equal(calls.length, 0);
      if (late) {
        const sent = page.waitForRequest("**/api/engine/doc/turns");
        await input.press("Enter");
        await sent;
        await picker.selectOption(first.proposal_id);
        const received = page.waitForResponse("**/api/engine/doc/turns");
        pause.resolve();
        await received;
        await expect(input).toHaveValue("");
        await expect(page.locator("#docCompanion[open]")).toHaveCount(0);
      } else {
        await input.press("Enter");
        const dock = page.locator("#docCompanion");
        if (failDock) {
          await expect(composer.getByRole("alert")).toContainText("Resume the conversation");
          await expect(input).toHaveValue(question);
          assert.equal(page.url(), home);
          await page.unroute(style);
          await composer.getByRole("button", { name: "Resume conversation" }).click();
        }
        await expect(dock.getByText("Check the sample lease.")).toBeVisible();
        if (width === 390) await page.goBack();
        else await page.keyboard.press("Escape");
        await expect(dock).toBeHidden();
        assert.equal(page.url(), home);
        await expect(input).toHaveValue(question);
        await expect(input).toBeFocused();
        await expect(picker).toHaveValue(second.proposal_id);
        if (width === 390) {
          await page.goForward();
          await expect(dock.getByText("Check the sample lease.")).toBeVisible();
          await dock.getByRole("button", { name: "Close", exact: true }).click();
          await expect(dock).toBeHidden();
          await expect(input).toBeFocused();
        }
      }
      assert.equal(page.url(), home);
      assert.equal(calls.length, 1);
      assert.deepEqual(required(calls[0]).context, {
        kind: "email",
        id: second.activity_id,
        workflow: "email_filing",
        proposal_id: second.proposal_id,
      });
      assert.ok(String(required(calls[0]).question).includes(second.subject));
      assert.ok(!String(required(calls[0]).question).includes(first.subject));
      assert.deepEqual(fixtureState(state).filingWrites, []);
      if (width === 390) {
        await page.goBack();
        await expect(page).toHaveURL(/\/deals\?mode=live$/);
      }
    });

  test("Home retries a saved draft question with the same key and keeps the draft", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const draft = { ...draftCard(), source_version: "4" };
    setItems(state, [draft]);
    state.draft.version = 4;
    const calls: Loose[] = [];
    await answerMoveQuestion(page, id(90), calls);
    await page.route("**/auth/session", (route) =>
      route.fulfill({
        headers: { "x-doctorcre-partner-sign-in": "engine" },
        json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
      }),
    );
    let attempted: Loose | undefined;
    await page.route("**/api/engine/doc/turns", (route) => {
      if (attempted) return route.fallback();
      attempted = route.request().postDataJSON();
      return route.fulfill({ status: 503 });
    });
    await open("/?mode=live");
    const composer = page.locator(".home-focus-host").getByRole("form", { name: "Ask Doc" });
    const input = composer.getByRole("textbox", { name: "Ask Doc" });
    await input.fill("Is this draft ready to send?");
    await composer.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(composer.getByRole("alert")).toContainText("Could not confirm the question");
    await expect(input).toHaveValue("Is this draft ready to send?");
    const conversationRead = page.waitForRequest(
      (request) => new URL(request.url()).pathname === `/api/engine/doc/conversations/${id(90)}`,
    );
    await input.press("Enter");
    await conversationRead;
    await expect(page.locator("#docCompanion")).toBeVisible();
    assert.deepEqual(calls, [attempted]);
    assert.deepEqual(required(calls[0]).context, {
      kind: "reply_draft",
      // The fixture value carries fields the declared type leaves out.
      id: (draft as typeof draft & { reply_draft_id: string }).reply_draft_id,
      version: 4,
    });
    assert.deepEqual(state.draftWrites, []);
  });

  test("A Doc question on a partner ask goes to its lead, while the partner reply stays open", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const askId = id(75);
    const target = { kind: "lead", id: id(76) };
    const source = { kind: "note", activity_id: id(77) };
    const ask = step(75, "Ask about the expansion", {
      item_id: `partner_ask:${askId}`,
      kind: "partner_ask",
      kind_label: "Update",
      source_type: "notification",
      action_id: null,
      action_version: null,
      open_url: `/leads?lead=${target.id}`,
      partner_ask: {
        id: askId,
        author_id: id(79),
        recipient_id: id(80),
        first_read_at: now.toISOString(),
        target,
        source,
        resolution: null,
        destination: { ...source, target, open_url: `/leads?lead=${target.id}&activity=${source.activity_id}` },
      },
    });
    setItems(state, [ask]);
    await page.route("**/auth/session", (route) =>
      route.fulfill({
        headers: { "x-doctorcre-partner-sign-in": "engine" },
        json: { actor: { slug: "joe" }, csrf_token: "synthetic" },
      }),
    );
    await page.route(
      (url) =>
        url.pathname.startsWith("/api/engine/home/cards/") && decodeURIComponent(url.pathname).endsWith(ask.item_id),
      // The fixture value carries fields the declared type leaves out.
      (route) => route.fulfill({ json: (dashboardOf([ask]) as { inbox: { items: unknown[] } }).inbox.items[0] }),
    );
    await page.route(
      (url) => url.pathname === "/api/engine/home/inbox" && url.searchParams.get("cover") === "other",
      (route) => route.fulfill({ json: { ...dashboardOf([]), cover: { user_id: id(79), name: "Dell Example" } } }),
    );
    const calls: Loose[] = [];
    await answerMoveQuestion(page, id(90), calls);
    await open("/?mode=live");
    await page.getByRole("button", { name: /Ask about the expansion/ }).click();
    const pane = page.locator(".home-focus-host");
    await expect(pane.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
    const input = pane.getByRole("textbox", { name: "Ask Doc" });
    await input.fill("What context should I consider?");
    await input.press("Enter");
    await expect(page.locator("#docCompanion").getByText("Check the sample lease.")).toBeVisible();
    assert.deepEqual(
      calls.map(({ context }) => context),
      [target],
    );
    await page.keyboard.press("Escape");
    await expect(pane.getByRole("button", { name: "Reply", exact: true })).toBeVisible();
  });

  for (const width of [390, 1440])
    test(`Home lists each deal-choice email as its own row and keeps each actionable at ${width}px`, async (t) => {
      const { page, open, state } = await dashboard(t, width, "light", "America/Chicago");
      const first = fridayEmail;
      const second = parkingEmail;
      const single = dealChoiceEmail(
        73,
        "Pat Example",
        "pat@example.test",
        "Suite photos",
        "The photos are ready.",
        "2026-11-02T17:00:00Z",
      );
      setItems(state, [first, single, second]);
      fixtureState(state).filingChecks = [];
      fixtureState(state).filingWrites = [];
      state.proposals = Object.fromEntries(
        state.items.map(({ source_id, source_activity }) => [
          source_id,
          {
            kind: "possible_new_deal",
            filing_choices: [dealChoice],
            source_activity,
            thread: [
              {
                activity_id: required(source_activity).id,
                happened_at: required(source_activity).happened_at,
                sender_name: required(source_activity).sender_name,
                body: `More about ${required(source_activity).subject}.`,
              },
            ],
          },
        ]),
      );
      await open("/?mode=live");
      const queue = page.getByRole("region", { name: "Your Moves", exact: true });
      await queue.getByRole("button", { name: single.title }).waitFor();
      assert.equal(await queue.locator("details, summary").count(), 0, "Email rows are flat");
      assert.equal(
        await queue.getByRole("button", { name: first.title }).count(),
        2,
        "each of one sender's emails keeps its own row",
      );
      // Rows name the sender; each email keeps its own row, told apart in the pane by its message.
      const row = (email: { item_id: string }) => queue.locator(`[data-inbox-row="${email.item_id}"]`);
      const friday = row(first).getByRole("button", { name: first.title });
      // The chosen email opens in the focus pane, or in a sheet on a phone.
      const detail = page.locator(".home-focus-host");
      const filing = detail.getByRole("region", { name: "File this email", exact: true });
      await friday.focus();
      await page.keyboard.press("Enter");
      await detail.getByText("More about Friday tour.", { exact: true }).waitFor();
      assert.equal(await detail.getByText("More about Friday tour.", { exact: true }).count(), 1);
      if (width < 760) {
        const search = filing.getByRole("searchbox");
        await search.fill("Looking for a deal");
        await search.press("Escape");
        await expect(search).toHaveValue("");
        await expect(page.locator("dialog.v2-sheet[open]")).toBeVisible();
        await page.keyboard.press("Escape");
        // The dialog closes at once; Home lets it go on the close event that follows.
        await detail.waitFor({ state: "detached" });
        assert.equal(await friday.evaluate((link) => link === document.activeElement), true);
        await page.keyboard.press("Enter");
        await detail.getByText("More about Friday tour.", { exact: true }).waitFor();
      }
      await filing.getByRole("button", { name: /Deal · Sample clinic/ }).click();
      await detail.getByText("More about Suite photos.", { exact: true }).waitFor();
      assert.deepEqual(
        fixtureState(state).filingWrites.map(({ id, decision, deal_id }) => [id, decision, deal_id]),
        [[id(71), "accept", id(61)]],
      );
      await detail.getByRole("button", { name: "Other…", exact: true }).click();
      await detail.getByRole("textbox", { name: "Reason for dropping" }).fill("A copy was already filed.");
      await detail.getByRole("button", { name: "Drop card", exact: true }).click();
      await detail.locator(".home-filing-excerpt").getByText("More about Parking plan.", { exact: true }).waitFor();
      assert.deepEqual(
        fixtureState(state).filingWrites.map(({ id, decision }) => [id, decision]),
        [[id(71), "accept"]],
      );
      assert.deepEqual(
        // The fixture value carries fields the declared type leaves out.
        (required(fixtureState(state).cardDrops[0]).proposals as { id: string }[]).map(({ id }) => id),
        [id(73)],
      );
      if (width < 760) {
        await expect(detail.getByRole("button", { name: "Drop card", exact: true })).toBeEnabled();
        await page.keyboard.press("Escape");
        await page.locator("dialog.v2-sheet[open]").waitFor({ state: "hidden" });
      }
      await row(second).getByRole("button", { name: second.title }).click();
      await detail.getByText("More about Parking plan.", { exact: true }).waitFor();
      assert.equal(await detail.getByText("More about Parking plan.", { exact: true }).count(), 1);
    });

  for (const width of [390, 1440])
    test(`Home refresh keeps focus on a surviving email row at ${width}px`, async (t) => {
      const { page, open, state } = await dashboard(t, width, "light");
      setItems(state, [fridayEmail, parkingEmail]);
      await page.clock.install({ time: now });
      await open("/?mode=live");
      const queue = page.getByRole("region", { name: "Your Moves", exact: true });
      const link = queue.locator(`[data-inbox-row="${fridayEmail.item_id}"] .home-move-row`);
      await link.focus();
      const title = "Choose the deal for Maya Example's Friday email";
      setItems(state, [{ ...fridayEmail, title }, parkingEmail]);
      await refreshOnReturn(page);
      await link.getByText(title, { exact: true }).waitFor();
      assert.equal(
        await link.evaluate((node) => node === document.activeElement),
        true,
        "focus stays on the same email",
      );
    });

  for (const { name, choices, kind, dismiss, reasonRefused, reasonRequired, retryCheck, viaSuggestion } of [
    {
      name: "a suggested deal files in one tap",
      choices: [dealChoice, vendorChoice],
      kind: "deal",
      viaSuggestion: true,
    },
    { name: "a suggested vendor files in one tap", choices: [vendorChoice], kind: "vendor", viaSuggestion: true },
    { name: "a suggested lead files in one tap", choices: [dealChoice], kind: "lead", viaSuggestion: true },
    { name: "a required reason blocks the first save", choices: [dealChoice], kind: "deal", reasonRequired: true },
    {
      name: "an unavailable check keeps the chosen deal and allows retry",
      choices: [dealChoice],
      kind: "deal",
      retryCheck: true,
    },
    {
      name: "a changed reason requirement keeps the same deal",
      choices: [dealChoice],
      kind: "deal",
      reasonRefused: true,
    },
    { name: "vendor-only choices file to a vendor", choices: [vendorChoice], kind: "vendor" },
    { name: "a client needs no related deal", choices: [dealChoice], kind: "client" },
    { name: "a lead needs no related deal", choices: [dealChoice], kind: "lead" },
    { name: "only the selected filing is dismissed", choices: [dealChoice], dismiss: true },
    { name: "a vendor-only filing can be dismissed", choices: [vendorChoice], dismiss: true },
  ])
    test(`Home filing: ${name}`, async (t) => {
      const { page, open, state } = await dashboard(t, 390, "light");
      const proposal = { ...mailSuggestions[0], filing_choices: choices };
      setItems(state, [{ ...mailCard, suggestions: [proposal], filing_choices: choices }]);
      fixtureState(state).filingChoices = choices;
      fixtureState(state).filingReasonRequired = reasonRequired || reasonRefused;
      fixtureState(state).failFirstFilingCheck = retryCheck ?? false;
      fixtureState(state).filingWrites = [];
      if (reasonRequired) fixtureState(state).filingReasonHint = "Explain why you are moving this email.";
      const vendorOnly = choices[0] === vendorChoice;
      const targetId =
        // The fixture value carries fields the declared type leaves out.
        ({ deal: id(61), vendor: id(62), client: id(63), lead: id(64) } as Record<string, string | undefined>)[
          kind ?? ""
        ];
      const nameByKind = {
        deal: "Sample clinic",
        vendor: "Sample surveyors",
        client: "Sample Dental",
        lead: "Sample Therapy",
      };
      fixtureState(state).readFilingOptions = (params: URLSearchParams) => {
        const initial = !params.has("q") && !params.has("kind") && !params.has("after");
        const allowed = vendorOnly
          ? ["vendor"]
          : choices.includes(vendorChoice)
            ? ["deal", "vendor", "client", "lead"]
            : ["deal", "client", "lead"];
        return {
          proposal_id: proposal.id,
          activity_id: proposal.activity_id,
          routing_revision: proposal.routing_revision,
          allowed,
          filed_deals: initial
            ? [
                { id: id(71), name: "Existing suite" },
                { id: id(72), name: "Other suite" },
              ]
            : [],
          directory:
            initial && !vendorOnly
              ? [
                  {
                    id: id(61),
                    name: "Sample clinic",
                    client: "Orchard Dental",
                    stage: "pending",
                    parked: false,
                    fileable: true,
                  },
                ]
              : [],
          suggested:
            initial && viaSuggestion
              ? [
                  {
                    id: targetId,
                    kind,
                    // The fixture value carries fields the declared type leaves out.
                    name: (nameByKind as Record<string, string | undefined>)[kind ?? ""],
                    why: "Matches the sender",
                  },
                ]
              : [],
          matches: ["vendor", "client", "lead"].flatMap((kind, index) =>
            allowed.includes(kind) && (!params.has("kind") || params.get("kind") === kind)
              ? [
                  {
                    kind,
                    id: id(62 + index),
                    // The fixture value carries fields the declared type leaves out.
                    name: (nameByKind as Record<string, string | undefined>)[kind ?? ""],
                    context: "Austin",
                  },
                ]
              : [],
          ),
          next: null,
        };
      };
      await open("/?mode=live");
      const card = page.getByRole("button", { name: mailCard.title });
      await card.click();
      const pane = page.locator(".home-focus-host");
      const filing = pane.getByRole("region", { name: "Filing directory" });
      await expect(filing.getByText(/Existing suite, Other suite/)).toBeVisible();
      const exact = { id: proposal.id, activity_id: proposal.activity_id, idempotency_key: expect.any(String) };
      if (dismiss) {
        await pane
          .getByRole("button", { name: vendorOnly ? "Don’t file" : "Not a deal / Don’t file", exact: true })
          .click();
        await expect
          .poll(() => fixtureState(state).filingWrites)
          .toEqual([{ ...exact, decision: "dismiss", reason: "Not a deal / Personal" }]);
      } else {
        const expected: Loose = { ...exact, decision: "accept", [`${kind}_id`]: targetId };
        const row = filing.getByRole("button", {
          // The tuple or lookup type is narrower than inference gives here.
          name: new RegExp(` · ${(nameByKind as Record<string, string | undefined>)[kind ?? ""]}`),
        });
        const suggested = filing.getByRole("button", {
          // The tuple or lookup type is narrower than inference gives here.
          name: `File to ${(nameByKind as Record<string, string | undefined>)[kind ?? ""]}`,
          exact: true,
        });
        if (kind === "lead" && !viaSuggestion) {
          await filing.getByRole("searchbox").fill("sample");
          await filing.getByRole("button", { name: "Leads", exact: true }).click();
        }
        await (viaSuggestion ? suggested : row).click();
        if (retryCheck) {
          await expect(filing.getByText(/Could not check this deal/)).toBeVisible();
          assert.deepEqual(fixtureState(state).filingWrites, []);
          await filing.getByRole("button", { name: "Retry" }).click();
        }
        if (reasonRefused) {
          await expect(filing.getByRole("alert")).toContainText("This email isn't linked");
          await expect.poll(() => fixtureState(state).filingWrites).toEqual([expected]);
        }
        if (reasonRequired || reasonRefused) {
          const reason = filing.getByRole("textbox", { name: "Reason for filing" });
          const submit = filing.getByRole("button", { name: "File email" });
          await expect(submit).toBeDisabled();
          expected.reason = "The sender confirmed the clinic.";
          await reason.fill(text(expected.reason));
          if (reasonRequired) {
            fixtureState(state).filingReasonHint = null;
            let refused = false;
            await page.route("**/mcp", async (route) => {
              if (route.request().postDataJSON().params.name !== "decide-engine-home-proposal" || refused)
                return route.fallback();
              refused = true;
              return route.fulfill({
                status: 422,
                json: { error: "database_refused_the_statement", rule: "proposal_filing_reason" },
              });
            });
            await submit.click();
            await expect(filing.getByRole("alert")).toContainText("This email isn't linked");
            await expect(reason).toHaveValue(text(expected.reason));
          }
          await submit.click();
        }
        await expect.poll(() => fixtureState(state).filingWrites.at(-1)).toEqual(expected);
        assert.deepEqual(
          fixtureState(state).filingChecks,
          kind === "deal"
            ? Array.from({ length: retryCheck ? 2 : 1 }, () => ({ id: proposal.id, deal_id: targetId }))
            : [],
        );
      }
      await card.waitFor({ state: "hidden" });
      assert.deepEqual(fixtureState(state).cardDrops, []);
    });

  for (const width of [390, 1440])
    test(`Home preserves authored lines and empty message disclosures at ${width}px`, async (t) => {
      const { page, open, state } = await dashboard(t, width, "light");
      setItems(state, [{ ...mailCard, suggestions: [mailSuggestions[1]] }]);
      fixtureState(state).thread = [
        { ...mailThread[0], body: "First line\nSecond line\n\nA postscript.", folded: null },
        { ...mailThread[1], body: "", folded: "" },
        { ...mailThread[1], activity_id: id(43), body: "", folded: "Earlier conversation." },
      ];
      await open("/?mode=live");
      await page.getByRole("button", { name: mailCard.title }).click();
      const thread = page.getByRole("region", { name: "Email thread" });
      await thread.waitFor();
      await thread.getByRole("button", { name: /Show earlier emails/ }).click();
      const articles = thread.getByRole("article");
      assert.equal(await articles.count(), 3);
      const body = articles.last().getByText("First line", { exact: false });
      assert.equal(await renderedText(body), required(fixtureState(state).thread[0]).body);
      assert.equal(await body.evaluate((node) => getComputedStyle(node).whiteSpace), "pre-wrap");
      assert.equal(await articles.last().getByRole("button").count(), 0);
      assert.match(await renderedText(articles.nth(1)), /From Pat · Nov 3/);
      const toggle = articles.nth(1).getByRole("button", { name: "Show earlier text" });
      assert.equal(await toggle.isVisible(), true);
      await toggle.click();
      assert.equal(
        await articles.nth(1).getByRole("button", { name: "Hide earlier text" }).getAttribute("aria-expanded"),
        "true",
      );
      const earlier = articles.first();
      await earlier.getByRole("button", { name: "Show earlier text" }).click();
      assert.equal(await earlier.getByText("Earlier conversation.").isVisible(), true);
    });

  test("Home collapses earlier emails when switching moves", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const draft = draftCard();
    setItems(state, [{ ...mailCard, suggestions: [mailSuggestions[1]] }, draft]);
    await open("/?mode=live");
    await page.getByRole("button", { name: mailCard.title }).click();
    await page.getByRole("button", { name: /Show earlier emails/ }).click();
    await page.getByRole("button", { name: draft.title }).click();
    const review = page.getByRole("region", { name: `Details for ${draft.title}` });
    await review.getByRole("button", { name: /Show earlier emails/ }).waitFor();
    assert.equal(await review.getByRole("article").count(), 1);
  });

  test("Home reveals earlier text only for the selected email message", async (t) => {
    const { page, open, state } = await dashboard(t, 390, "light");
    const earlier = ["Can we use the east entrance?\n\nPat Example", "The sample suite is open."];
    setItems(state, [{ ...mailCard, suggestions: [mailSuggestions[1]] }]);
    fixtureState(state).thread = [
      ...mailThread.map((message, index) => ({ ...message, folded: earlier[index] })),
      { ...mailThread[1], activity_id: id(43), body: "This message has nothing folded.", folded: null },
      { ...mailThread[1], activity_id: id(44), body: "This message uses the old response." },
    ];
    await open("/?mode=live");
    await page.getByRole("button", { name: mailCard.title }).click();

    const thread = page.getByRole("region", { name: "Email thread" });
    await thread.waitFor();
    await thread.getByRole("button", { name: /Show earlier emails/ }).click();
    const [legacy, noFold, second, first] = await thread.getByRole("article").all();
    for (const [index, article] of [first, second, noFold, legacy].entries()) {
      assert.equal(
        await required(article)
          .getByText(required(fixtureState(state).thread[index]).body, { exact: true })
          .isVisible(),
        true,
      );
    }
    assert.deepEqual(await required(legacy).getByRole("paragraph").allTextContents(), [
      required(fixtureState(state).thread[3]).body,
    ]);
    assert.equal(await required(noFold).getByRole("button").count(), 0);
    assert.equal(await required(legacy).getByRole("button").count(), 0);

    const firstToggle = required(first).getByRole("button", { name: /earlier text/ });
    const secondToggle = required(second).getByRole("button", { name: /earlier text/ });
    assert.equal(await thread.getByRole("button", { name: "Show earlier text", exact: true }).count(), 2);
    const firstText = required(first).getByText("Can we use the east entrance?", { exact: false });
    const secondText = required(second).getByText(required(earlier[1]), { exact: true });
    assert.equal(await firstText.isVisible(), false);
    assert.equal(await firstToggle.getAttribute("aria-expanded"), "false");

    await firstToggle.focus();
    await page.keyboard.press("Enter");
    assert.equal(await firstToggle.getAttribute("aria-expanded"), "true");
    assert.equal(
      await required(first).getByRole("button", { name: "Hide earlier text", exact: true }).isVisible(),
      true,
    );
    assert.equal(await renderedText(firstText), earlier[0]);
    assert.equal(await firstText.evaluate((node) => getComputedStyle(node).whiteSpace), "pre-wrap");
    assert.equal(await secondToggle.getAttribute("aria-expanded"), "false");
    assert.equal(await secondText.isVisible(), false);

    await secondToggle.click();
    assert.equal(await secondText.isVisible(), true);
    assert.equal(await firstText.isVisible(), true);
    await firstToggle.focus();
    await page.keyboard.press("Space");
    assert.equal(await firstToggle.getAttribute("aria-expanded"), "false");
    assert.equal(
      await required(first).getByRole("button", { name: "Show earlier text", exact: true }).isVisible(),
      true,
    );
    assert.equal(await firstText.isVisible(), false);
    assert.equal(await secondText.isVisible(), true);
  });

  for (const width of [390, 1280, 1440])
    test(`Home names the person the reply answers above the draft at ${width}px`, async (t) => {
      const { page, open, state } = await dashboard(t, width, "light");
      const draft = { ...draftCard(), title: "Review the reply to Pat Example" };
      setItems(state, [draft]);
      fixtureState(state).draftSource = { ...mailSource, id: required(mailThread[1]).activity_id };
      await open("/?mode=live");
      await page.getByRole("button", { name: draft.title }).click();
      const review = page.getByRole("region", { name: `Details for ${draft.title}` });
      await review.getByRole("button", { name: "Edit", exact: true }).waitFor();
      const thread = review.getByRole("region", { name: "Email thread" });
      assert.deepEqual(await thread.getByRole("heading", { level: 5 }).allTextContents(), ["From Pat · Nov 3"]);
      assert.equal(await review.getByText("Your reply to Pat", { exact: true }).isVisible(), true);
      if (process.env.HOME_THREAD_SCREENSHOTS) {
        await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
        await page.screenshot({
          path: join(process.env.HOME_THREAD_SCREENSHOTS, `reply-to-${width}.png`),
          fullPage: true,
        });
      }
    });

  // The tuple or lookup type is narrower than inference gives here.
  for (const [width, height] of ([] as [number, number][]).concat([
    [1440, 900],
    [390, 844],
  ]))
    test(`Home shows Your reply before the email thread at ${width}×${height}`, async (t) => {
      const { page, open, state } = await dashboard(t, width, "dark");
      await page.setViewportSize({ width, height });
      const draft = { ...draftCard(), suggestions: mailSuggestions, open_url: `/calls?session=${id(90)}` };
      setItems(state, [draft]);
      fixtureState(state).draftSource = { ...mailSource, id: required(mailThread[0]).activity_id };
      await open("/?mode=live");
      await page.getByRole("button", { name: draft.title }).click();

      const review = page.getByRole("region", { name: `Details for ${draft.title}` });
      const edit = review.getByRole("button", { name: "Edit", exact: true });
      await edit.waitFor();
      const thread = review.getByRole("region", { name: "Email thread" });
      const label = review.getByText("Your reply to Maya", { exact: true });
      assert.equal(await label.isVisible(), true);
      assert.equal(await thread.getByText(state.draft.body, { exact: true }).count(), 0);
      assert.equal(await review.getByText(state.draft.body, { exact: true }).isVisible(), true);
      const send = review.getByRole("button", { name: "Send reply", exact: true });
      const suggestion = review.getByRole("heading", { name: "File this email · Example Dental" });
      await assertBefore(label, thread, "the draft starts before the thread");
      assert.equal(await suggestion.count(), 0, "filing is a separate decision");
      await assertBefore(
        send,
        review.getByRole("link", { name: "Call summary" }),
        "draft actions come before card details",
      );
      assert.equal(await review.getByRole("button", { name: "Open item", exact: true }).count(), 0);
      const sendBox = await send.boundingBox();
      assert.ok(required(sendBox).y + required(sendBox).height <= required(await thread.boundingBox()).y);
      assert.equal(await label.evaluate((node) => getComputedStyle(node).borderTopWidth), "1px");
      if (process.env.HOME_THREAD_SCREENSHOTS) {
        await page.screenshot({ path: join(process.env.HOME_THREAD_SCREENSHOTS, `draft-first-${width}.png`) });
      }
      await edit.click();
      await assertBefore(
        review.getByRole("textbox", { name: "Subject", exact: true }),
        thread,
        "Subject comes before the thread",
      );
      await assertBefore(
        review.getByRole("textbox", { name: "Message", exact: true }),
        thread,
        "Message comes before the thread",
      );

      await review.getByRole("link", { name: "Jump to the source email" }).click();
      assert.equal(
        await thread
          .getByRole("heading", { name: /From Maya/ })
          .and(page.locator(":focus"))
          .count(),
        1,
      );
    });

  for (const draftHasMail of [false, true])
    test(`Home combines a draft with its proposal threads when draft mail is ${draftHasMail ? "partial" : "missing"}`, async (t) => {
      const { page, open, state } = await dashboard(t, 390, "light");
      const draft = { ...draftCard(), suggestions: mailSuggestions };
      const extra = {
        ...mailThread[0],
        activity_id: id(43),
        happened_at: "2026-11-02T16:00:00Z",
        body: "The draft source.",
      };
      setItems(state, [draft]);
      fixtureState(state).draftThread = draftHasMail ? [mailThread[1], extra] : [];
      await open("/?mode=live");
      await page.getByRole("button", { name: draft.title }).click();
      const review = page.getByRole("region", { name: `Details for ${draft.title}` });
      await review.getByRole("button", { name: "Edit", exact: true }).waitFor();
      const thread = review.getByRole("region", { name: "Email thread" });
      assert.equal(await thread.count(), 1);
      await thread.getByRole("button", { name: /Show earlier emails/ }).click();
      const expected = draftHasMail ? [mailThread[1], mailThread[0], extra] : mailThread.toReversed();
      assert.deepEqual(await thread.getByRole("paragraph").allTextContents(), [
        mailSource.subject,
        ...expected.map((row) => required(row).body),
      ]);
      assert.equal(await review.getByText("The original email is unavailable.", { exact: true }).count(), 0);
    });

  test("Home shows the exact filing source and keeps each suggestion rationale in its own view", async (t) => {
    const { page, open, state } = await dashboard(t, 390, "light");
    setItems(state, [mailCard]);
    fixtureState(state).proposalEvidence = `From: maya@example.test\n${required(mailThread[0]).body}`;
    await open("/?mode=live");
    await page.getByRole("button", { name: mailCard.title }).click();
    const review = page.getByRole("region", { name: `Details for ${mailCard.title}` });
    const picker = review.getByRole("combobox", { name: "Decision", exact: true });
    await review.getByRole("button", { name: "Read email", exact: true }).click();
    assert.equal(await review.getByText(required(mailThread[0]).body).count(), 1);
    assert.equal(await review.getByText(required(mailThread[1]).body, { exact: true }).count(), 0);
    await review.getByText("The email names the suite.", { exact: true }).waitFor();
    assert.equal(await review.getByText("The manager needs the floor plan.", { exact: true }).count(), 0);
    await picker.selectOption(id(42));
    await review.getByText("The manager needs the floor plan.", { exact: true }).waitFor();
    assert.equal(await review.getByText("The email names the suite.", { exact: true }).count(), 0);
  });

  async function reviewShot(page: Page, name: string) {
    if (!process.env.HOME_THREAD_SCREENSHOTS) return;
    await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
    await page.setViewportSize({ width: required(page.viewportSize()).width, height: 1400 });
    await page.screenshot({ path: join(process.env.HOME_THREAD_SCREENSHOTS, `${name}.png`), fullPage: true });
  }

  // The tuple or lookup type is narrower than inference gives here.
  for (const [width, theme] of ([] as [number, "light" | "dark"][]).concat([
    [390, "light"],
    [390, "dark"],
    [1280, "light"],
    [1280, "dark"],
  ]))
    test(`Home shows each email's text as the engine stored it at ${width}px in ${theme}`, async (t) => {
      // The value is narrowed to the type this call or fixture expects.
      const { page, open, state } = await dashboard(t, width, theme as "light" | "dark");
      await page.setViewportSize({ width, height: width === 1280 ? 640 : 844 });
      const written =
        "The east suite also works.\n\nThanks,\nPat Example\nExample Realty Group\nP: (555) 010-0100 | F: 555.010.0101\npat@example.test";
      const unsplit =
        "What is the story on this building?\n\nFrom: Sam Example <sam@example.test>\nSent: Monday, November 23, 2026 3:23 PM\nSubject: Building";
      const earlier = "On Nov 2, Maya Example wrote:\nCan you send the plan?";
      setItems(state, [{ ...mailCard, suggestions: [mailSuggestions[1]] }]);
      fixtureState(state).thread = [
        { ...mailThread[0], body: unsplit, folded: null },
        { ...mailThread[1], body: written, folded: earlier },
      ];
      await open("/?mode=live");
      await page.getByRole("button", { name: mailCard.title }).click();
      const thread = page.getByRole("region", { name: "Email thread" });
      await thread.waitFor();
      await thread.getByRole("button", { name: /Show earlier emails/ }).click();
      const [second, first] = await thread.getByRole("article").all();
      assert.equal(await renderedText(required(first).getByRole("heading", { level: 5 })), "From Maya · Nov 2");
      assert.equal(
        await renderedText(required(first).locator("p").first()),
        unsplit,
        "a body with no stored split shows whole",
      );
      assert.equal(await required(first).getByRole("button").count(), 0);
      assert.equal(await renderedText(required(second).getByRole("heading", { level: 5 })), "From Pat · Nov 3");
      assert.equal(
        await renderedText(required(second).locator("p").first()),
        written,
        "the stored message shows verbatim, signature included",
      );
      assert.equal(
        await required(second)
          .getByText(/Maya Example wrote/)
          .isVisible(),
        false,
      );
      if (process.env.HOME_THREAD_SCREENSHOTS) {
        await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
        await page.screenshot({ path: join(process.env.HOME_THREAD_SCREENSHOTS, `dn-u5-${width}-${theme}.png`) });
      }
      await required(second).getByRole("button", { name: "Show earlier text", exact: true }).click();
      assert.equal(await renderedText(required(second).locator(".home-email-earlier-text")), earlier);
    });

  test("Home shows who and why for a possible new deal from an email", async (t) => {
    const { page, open, state } = await dashboard(t, 390, "light");
    setItems(state, [mailCard]);
    fixtureState(state).thread = [{ ...required(mailThread[0]), sender_name: "Pat Example" }, required(mailThread[1])];
    state.proposals = {
      [id(41)]: {
        kind: "possible_new_deal",
        target_name: null,
        reason: null,
        evidence:
          "From: pat@example.test\nOn Nov 2, 2026, Maya Example wrote:\n> Hi Joe,\n> Pat is opening a second clinic in the spring.",
        source_activity: { ...mailSource, sender_name: "Pat Example" },
      },
    };
    await open("/?mode=live");
    await page.getByRole("button", { name: mailCard.title }).click();
    const suggestion = page.getByRole("region", { name: "Possible new deal" });
    await page.getByRole("heading", { name: "Where should I file this email?", exact: true }).waitFor();
    await suggestion.getByText(/Pat · .*Nov 2/).waitFor();
    await suggestion.getByText("Pat is opening a second clinic in the spring.", { exact: true }).waitFor();
    await reviewShot(page, "possible-new-deal");
  });

  test("Home shows every next step and settles only the one the partner decides", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const draft = { ...draftCard(), suggestions: [mailSuggestions[1], { ...mailSuggestions[1], id: id(43) }] };
    setItems(state, [draft]);
    fixtureState(state).filingWrites = [];
    state.proposals = {
      [id(42)]: { what: "Send the LOI", due_on: "2026-11-01" },
      [id(43)]: { what: "Book the tour", due_on: "2026-10-20" },
    };
    await open("/?mode=live");
    await page.getByRole("button", { name: draft.title }).click();
    const review = page.getByRole("region", { name: `Details for ${draft.title}` });
    await review.getByRole("button", { name: "Edit", exact: true }).waitFor();
    const steps = review.getByRole("region", { name: "Next step" });
    assert.equal(await steps.count(), 2);
    await steps
      .nth(0)
      .getByText(/Still awaiting approval · Due Nov 1/)
      .waitFor();
    await steps
      .nth(1)
      .getByText(/Still awaiting approval · Due Oct 20/)
      .waitFor();
    await steps.nth(0).getByRole("button", { name: "Edit suggestion", exact: true }).click();
    assert.equal(await steps.count(), 1);
    await steps.getByLabel("Due date").fill("2026-11-02");
    await steps.getByText("Already late. Due Nov 2.", { exact: true }).waitFor();
    await reviewShot(page, "next-step-edit-and-doc-status");
    await steps.getByRole("button", { name: "Accept", exact: true }).click();
    await review.getByText("Suggestion accepted.", { exact: true }).waitFor();
    assert.deepEqual(
      fixtureState(state).filingWrites.map(({ id, decision, edits }) => [
        id,
        decision,
        // The fixture value carries fields the declared type leaves out.
        (edits as Loose | undefined)?.due_on,
      ]),
      [[id(42), "accept", "2026-11-02"]],
    );
  });

  test("Home shows no Doc setup note under a reply it cannot talk to Doc about", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "dark");
    const draft = draftCard();
    setItems(state, [draft]);
    await open("/?mode=live");
    await page.getByRole("button", { name: draft.title }).click();
    const review = page.getByRole("region", { name: `Details for ${draft.title}` });
    await review.getByRole("button", { name: "Send reply", exact: true }).waitFor();
    assert.equal(await review.getByText(/Talk to Doc|Claude Code|Sign in with DoctorCRE/).count(), 0);
  });

  for (const width of [390, 1440])
    for (const theme of ["light", "dark"])
      test(`Home draft Edit saves once at ${width}px in ${theme}`, async (t) => {
        // The value is narrowed to the type this call or fixture expects.
        const { page, open, state } = await dashboard(t, width, theme as "light" | "dark");
        const draft = { ...draftCard(), suggestions: mailSuggestions };
        setItems(state, [draft]);
        await open("/?mode=live");
        const background = (locator: Locator) => locator.evaluate((node) => getComputedStyle(node).backgroundColor);
        const opener = page.getByRole("button", { name: "Snooze", exact: true });
        const accent = await page.evaluate(() => {
          const probe = document.body.appendChild(document.createElement("i"));
          probe.style.background = "var(--accent)";
          const color = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return color;
        });
        await page.getByRole("button", { name: draft.title }).click();
        assert.notEqual(await background(opener), accent, "Snooze is a quiet button");
        const review = page.getByRole("region", { name: `Details for ${draft.title}` });
        const edit = review.getByRole("button", { name: "Edit", exact: true });
        await edit.waitFor();
        await page.mouse.move(0, 0);
        await animationsSettled(page);
        assert.equal(
          await background(review.getByRole("button", { name: "Send reply", exact: true })),
          accent,
          "Send reply is the primary button",
        );
        const primaries = await page
          .getByRole("button")
          .evaluateAll(
            (nodes, accent) =>
              nodes.filter((node) => getComputedStyle(node).backgroundColor === accent).map((node) => node.textContent),
            accent,
          );
        assert.deepEqual(primaries, ["Send reply"], "one primary button in view");
        assert.equal(await review.getByRole("textbox", { name: "Message" }).count(), 0);
        assert.equal(await review.getByText("First draft.", { exact: true }).count(), 1);
        assert.equal(await review.getByText("Current saved reply").count(), 0);
        await review.getByRole("button", { name: /Show earlier emails/ }).click();
        for (const message of mailThread)
          assert.equal(await review.getByText(message.body, { exact: true }).count(), 1);
        assert.equal(await review.getByText(mailSource.body, { exact: true }).count(), 0);
        if (process.env.HOME_THREAD_SCREENSHOTS) {
          await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
          await page.setViewportSize({ width, height: 1100 });
          await page.screenshot({
            path: join(process.env.HOME_THREAD_SCREENSHOTS, `reply-${width}-${theme}.png`),
            fullPage: true,
          });
        }
        await edit.click();
        const subject = review.getByRole("textbox", { name: "Subject", exact: true });
        assert.equal(await subject.evaluate((node) => node === document.activeElement), true);
        await subject.fill("Updated sample subject");
        await review.getByRole("textbox", { name: "Message" }).fill("Edited sample draft.");
        await review.getByRole("button", { name: "Save draft" }).click();
        await review.getByText("Saved as a draft. Nothing was sent.", { exact: true }).waitFor();
        assert.equal(await review.getByText("Edited sample draft.", { exact: true }).count(), 1);
        assert.equal(await review.getByRole("textbox", { name: "Message" }).count(), 0);
        assert.equal(state.draftWrites.length, 1);
        assert.equal(required(state.draftWrites[0]).version, 1);
        assert.equal(state.draft.subject, "Updated sample subject");
        assert.equal(state.draft.body, "Edited sample draft.");
      });

  test("Home shows cues for saved and edited replies and still sends flagged wording", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const draft = { ...draftCard(), suggestions: mailSuggestions };
    state.draft = { ...state.draft, body: "Unlock new opportunities." };
    setItems(state, [draft]);
    const sent: unknown[] = [];
    await page.route("**/mcp", async (route) => {
      const request = route.request().postDataJSON();
      if (request.params.name !== "submit-engine-home-draft") return route.fallback();
      sent.push(request.params.arguments.body);
      setItems(state, []);
      const result = { draft_id: state.draft.draft_id, version: state.draft.version + 1, status: "approved" };
      return route.fulfill({
        json: { jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
      });
    });
    await open("/?mode=live");
    await page.getByRole("button", { name: draft.title }).click();
    const review = page.getByRole("region", { name: `Details for ${draft.title}` });
    const cues = review.getByRole("complementary", { name: "Wording suggestions" });
    await cues.getByText(/Message.*Unlock new opportunities/).waitFor();
    await review.getByRole("button", { name: "Edit", exact: true }).click();
    const body = review.getByRole("textbox", { name: "Message" });
    await body.fill("Can we meet Friday?\n\n> Unlock new opportunities.");
    await cues.waitFor({ state: "detached" });
    await body.fill("Unlock new opportunities for the practice.");
    await cues.getByText(/Message.*Unlock new opportunities/).waitFor();
    if (process.env.VOICE_SCREENSHOTS)
      await page.screenshot({ path: join(process.env.VOICE_SCREENSHOTS, "home-reply.png") });
    const send = review.getByRole("button", { name: "Send reply", exact: true });
    assert.equal(await send.isEnabled(), true);
    await send.click();
    await expect.poll(() => sent).toEqual(["Unlock new opportunities for the practice."]);
  });

  test("Home keeps other moves reachable while a review is open", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const draft = draftCard();
    const other = {
      ...step(30, "Call the practice manager", { card_id: "other" }),
      tile: "inbox",
      action_id: null,
      action_version: null,
      deal_id: null,
      open_url: null,
      source_type: "email_proposal",
      kind_label: "Suggestion",
      item_id: `suggestion:${id(30)}`,
    };
    setItems(state, [draft, other]);
    await open("/?mode=live");
    const moves = page.getByRole("region", { name: "Your Moves", exact: true });
    const detail = page.locator(".home-focus-host");
    await moves.getByRole("button", { name: draft.title }).click();
    const review = detail.getByRole("region", { name: `Details for ${draft.title}` });
    await review.getByRole("button", { name: "Send reply", exact: true }).waitFor();
    if (process.env.HOME_THREAD_SCREENSHOTS) {
      await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
      await page.screenshot({
        path: join(process.env.HOME_THREAD_SCREENSHOTS, "review-open-1440.png"),
        fullPage: true,
      });
    }
    const otherRow = moves.getByRole("button", { name: other.title });
    assert.equal(await otherRow.getAttribute("aria-disabled"), null);
    await otherRow.click();
    await detail.getByRole("heading", { name: other.title, exact: true }).waitFor();
    await detail.locator(".v2-pane-actions").getByRole("button", { name: "Snooze", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Snooze cards" })
      .getByRole("button", { name: /^Tomorrow/ })
      .click();
    await page
      .getByRole("status")
      .filter({ hasText: snoozedToast(other.title) })
      .waitFor();
    await moves.getByRole("button", { name: draft.title }).click();
    await review.getByRole("button", { name: "Send reply", exact: true }).waitFor();
  });

  // The tuple or lookup type is narrower than inference gives here.
  for (const [width, height] of ([] as [number, number][]).concat([
    [1280, 800],
    [1440, 900],
  ]))
    test(`Home holds the open review while it saves at ${width}px`, async (t) => {
      const { page, open, state } = await dashboard(t, width, "light");
      await page.setViewportSize({ width, height });
      const draft = { ...draftCard(), suggestions: [mailSuggestions[1]] };
      const other = {
        ...step(32, "Send the sample floor plan", { card_id: "other" }),
        tile: "inbox",
        action_id: null,
        action_version: null,
        deal_id: null,
        open_url: null,
        source_type: "email_proposal",
        kind_label: "Suggestion",
        item_id: `suggestion:${id(32)}`,
        suggestions: [{ id: id(132) }],
      };
      setItems(state, [draft, other]);
      fixtureState(state).filingWrites = [];
      let decide: ((value?: unknown) => void) | undefined;
      const decided = new Promise((resolve) => {
        decide = resolve;
      });
      await page.route("**/mcp", async (route) => {
        if (route.request().postDataJSON().params.name === "decide-engine-home-proposal") await decided;
        await route.fallback();
      });
      await open("/?mode=live");
      const moves = page.getByRole("region", { name: "Your Moves", exact: true });
      const detail = page.locator(".home-focus-host");
      await moves.getByRole("button", { name: draft.title }).click();
      const review = detail.getByRole("region", { name: `Details for ${draft.title}` });
      await review.getByRole("button", { name: "Send reply", exact: true }).waitFor();
      assert.equal(await review.locator(".inbox-guidance").count(), 0, "no explainer under the review");

      await review
        .getByRole("region", { name: "Next step" })
        .getByRole("button", { name: "Accept", exact: true })
        .click();
      const waiting = review.getByText("Waiting for server confirmation…", { exact: true });
      await assertBefore(
        waiting,
        review.getByRole("region", { name: "Email thread" }),
        "the reply status precedes the email thread",
      );
      const otherRow = moves.getByRole("button", { name: other.title });
      assert.equal(await otherRow.getAttribute("aria-disabled"), "true", "no other move replaces this review mid-save");
      await otherRow.click({ force: true });
      assert.equal(await review.isVisible(), true, "the saving review stays open");

      required(decide)();
      await review.getByText("Suggestion accepted.", { exact: true }).waitFor();
      assert.equal(
        await review.getByRole("button", { name: "Send reply", exact: true }).isVisible(),
        true,
        "the review stays open",
      );
      assert.equal(await otherRow.getAttribute("aria-disabled"), null);
      assert.deepEqual(
        fixtureState(state).filingWrites.map(({ id: proposal, decision }) => [proposal, decision]),
        [[id(42), "accept"]],
      );
    });

  test("Home refreshes on return around a review save and stays quiet during the save", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const draft = { ...draftCard(), suggestions: [mailSuggestions[1]] };
    setItems(state, [draft, step(30, "Call the practice manager", { card_id: "other" })]);
    fixtureState(state).filingWrites = [];
    await page.clock.install({ time: now });
    let decide: ((value?: unknown) => void) | undefined;
    let decides = 0;
    const decided = new Promise((resolve) => {
      decide = resolve;
    });
    await page.route("**/mcp", async (route) => {
      if (route.request().postDataJSON().params.name !== "decide-engine-home-proposal") return route.fallback();
      if (++decides === 1) return route.abort("connectionreset");
      await decided;
      await route.fallback();
    });
    await open("/?mode=live");
    await page.getByRole("button", { name: draft.title }).click();
    const review = page.getByRole("region", { name: `Details for ${draft.title}` });
    await review
      .getByRole("region", { name: "Next step" })
      .getByRole("button", { name: "Accept", exact: true })
      .click();
    const retry = review.getByRole("button", { name: "Check outcome", exact: true });
    await retry.waitFor();
    const uncertain = review.getByRole("alert").filter({ hasText: "The result is uncertain." });
    await assertBefore(
      uncertain,
      review.getByRole("region", { name: "Email thread" }),
      "uncertainty is visible before the email thread",
    );

    const reads = fixtureState(state).dashboardReads;
    // The counting route runs after the request event, so wait for the answer.
    const dashboardRead = () => page.waitForResponse("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6");
    const read = dashboardRead();
    await refreshOnReturn(page);
    await read;
    assert.equal(fixtureState(state).dashboardReads, reads + 1, "returning still reads after an uncertain review");

    await retry.click();
    await review.getByText("Waiting for server confirmation…", { exact: true }).waitFor();
    await refreshOnReturn(page);
    assert.equal(
      fixtureState(state).dashboardReads,
      reads + 1,
      "returning during a save does not start a competing read",
    );
    const ownRead = dashboardRead();
    required(decide)();
    await ownRead;
    await review.getByText("Waiting for server confirmation…", { exact: true }).waitFor({ state: "detached" });
    assert.equal(await retry.count(), 0, "the retry confirmed");
    assert.deepEqual(
      fixtureState(state).filingWrites.map(({ decision }) => decision),
      ["accept"],
      "the retry saved",
    );
    assert.equal(
      fixtureState(state).dashboardReads,
      reads + 2,
      "only the save's own read lands while the review saves",
    );
    const resumed = dashboardRead();
    await refreshOnReturn(page);
    await resumed;
    assert.equal(fixtureState(state).dashboardReads, reads + 3, "returning after the save reads again");
  });

  test("Home keeps a local edit bound to its draft when a different draft has the same version", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const draft = draftCard();
    setItems(state, [draft]);
    await open("/?mode=live");
    const review = page.getByRole("region", { name: `Details for ${draft.title}` });
    const edit = review.getByRole("button", { name: "Edit", exact: true });
    const subject = review.getByRole("textbox", { name: "Subject", exact: true });
    const body = review.getByRole("textbox", { name: "Message", exact: true });
    await edit.click();
    await subject.fill("First draft edits");
    await body.fill("Keep this with the first draft.");

    const replacement = id(21);
    state.draft = { ...state.draft, draft_id: replacement, subject: "Replacement draft", body: "Second draft text." };
    setItems(state, [
      {
        ...draft,
        item_id: `reply_draft:${replacement}`,
        source_id: replacement,
        reply_draft_id: replacement,
      },
    ]);
    const loaded = page.waitForResponse(
      (response: Response) =>
        response.request().postDataJSON()?.params?.name === "read-engine-home-draft" &&
        response.request().postDataJSON().params.arguments.id === replacement,
    );
    await refreshOnReturn(page);
    await loaded;
    await edit.click();
    await expect(subject).toHaveValue("Replacement draft");
    await expect(body).toHaveValue("Second draft text.");
    await body.fill("Edit the replacement.");
    await review.getByRole("button", { name: "Save draft" }).click();
    await expect
      .poll(() => state.draftWrites.map(({ id, version, subject, body }) => [id, version, subject, body]))
      .toEqual([[replacement, 1, "Replacement draft", "Edit the replacement."]]);
  });

  for (const typed of [false, true])
    test(`Home unlocks the queue when the suggestion being edited disappears on return (typed: ${typed})`, async (t) => {
      const { page, open, state } = await dashboard(t, 1440, "light");
      const draft = draftCard();
      const other = step(30, "Call the practice manager");
      setItems(state, [{ ...draft, suggestions: [mailSuggestions[1]] }, other]);
      await open("/?mode=live");
      await page.getByRole("button", { name: draft.title }).click();
      const review = page.getByRole("region", { name: `Details for ${draft.title}` });
      await review.getByRole("button", { name: "Edit suggestion", exact: true }).click();
      await expect(page.getByRole("button", { name: "Drop card" })).toBeDisabled();
      const otherRow = page.getByRole("button", { name: other.title });
      await expect(otherRow).toBeDisabled();
      if (typed) await review.getByRole("textbox", { name: "Next step" }).fill("Local suggestion edit");
      setItems(state, [draft, other]);
      await refreshOnReturn(page);
      await expect(review.getByRole("button", { name: "Send reply", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Drop card" })).toBeEnabled();
      await expect(otherRow).toBeEnabled();
    });

  test("Home restores review focus after accepting the only suggestion on a draft", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const draft = { ...draftCard(), suggestions: [mailSuggestions[1]] };
    setItems(state, [draft]);
    fixtureState(state).filingWrites = [];
    await open("/?mode=live");
    const review = page.getByRole("region", { name: `Details for ${draft.title}` });
    await review.getByRole("button", { name: "Accept", exact: true }).press("Enter");
    await expect(review.getByText("Suggestion accepted.", { exact: true })).toBeVisible();
    await expect(review.getByRole("button", { name: "Send reply", exact: true })).toBeEnabled();
    await expect(review).toBeFocused();
  });

  test("Home keeps corrected fallback recipients through a change in suggestions", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    await page.clock.install({ time: now });
    const failed = { status: "failed", failure_reason: "submission_recipients_invalid" };
    const draft = {
      ...mailCard,
      suggestions: [mailSuggestions[1]],
      fallback_reply_draft: { id: id(20), version: "1", ...failed },
    };
    Object.assign(state.draft, failed);
    setItems(state, [draft]);
    await open("/?mode=live");
    const review = page.getByRole("region", { name: `Details for ${draft.title}` });
    const picker = review.getByRole("combobox", { name: "Decision" });
    await picker.selectOption(id(20));
    const to = review.getByRole("textbox", { name: "To", exact: true });
    const cc = review.getByRole("textbox", { name: "CC", exact: true });
    await to.fill("new-sender@example.test");
    await cc.fill("new-partner@example.test");

    const another = { ...mailSuggestions[1], id: id(43) };
    setItems(state, [{ ...draft, suggestions: [...draft.suggestions, another] }]);
    state.proposals = { [another.id]: { what: "Check the new floor plan" } };
    await refreshOnReturn(page);
    await expect(picker.getByRole("option", { name: "Check the new floor plan" })).toHaveCount(1);
    const cancel = review.getByRole("button", { name: "Cancel recipient changes" });
    await expect(cancel).toBeVisible();
    await expect(to).toHaveValue("new-sender@example.test");
    await expect(cc).toHaveValue("new-partner@example.test");
    await cancel.click();
    await expect(to).toHaveValue("sender@example.test");
    await expect(cc).toHaveValue("partner@example.test");
    await expect(cancel).toHaveCount(0);

    await to.fill("old-correction@example.test");
    state.draft = { ...state.draft, draft_id: id(21), subject: "Replacement draft" };
    setItems(state, [{ ...state.items[0], fallback_reply_draft: { ...draft.fallback_reply_draft, id: id(21) } }]);
    await refreshOnReturn(page);
    await picker.selectOption(id(21));
    await expect(
      review.getByRole("group", { name: /Your reply/ }).getByText("Replacement draft", { exact: true }),
    ).toBeVisible();
    await expect(to).toHaveValue("sender@example.test");
    await expect(cc).toHaveValue("partner@example.test");
    await expect(cancel).toHaveCount(0);
  });

  test("Inbox keeps Undo on another finished card usable while a review is open", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light");
    const draft = draftCard();
    const finished = step(32, "Send the sample brochure", {
      section: "done",
      source_state: "done",
      completed_at: now.toISOString(),
      undo_completion: true,
    });
    setItems(state, [draft, finished]);
    await open("/inbox?mode=live");
    await page.getByRole("button", { name: "Review reply", exact: true }).click();
    const review = page.getByRole("region", { name: `Details for ${draft.title}` });
    await review.getByRole("button", { name: "Send reply", exact: true }).waitFor();
    await page.locator("summary").filter({ hasText: "Done" }).click();
    const undo = page
      .locator(`[data-inbox-row="${finished.item_id}"]`)
      .getByRole("button", { name: "Undo", exact: true });
    assert.equal(await undo.isDisabled(), false, "Undo stays usable on another card");
    await undo.click();
    await page.locator(".toast").getByText("Undone.", { exact: true }).waitFor();
    await page.locator(`section[aria-label="Inbox"] [data-inbox-row="${finished.item_id}"]`).waitFor();
    assert.equal(
      await review.getByRole("button", { name: "Send reply", exact: true }).isVisible(),
      true,
      "the review stays open",
    );
  });

  for (const width of [390, 1440])
    for (const theme of ["light", "dark"])
      test(`Home shows a stale edit alongside the saved draft at ${width}px in ${theme}`, async (t) => {
        // The value is narrowed to the type this call or fixture expects.
        const { page, open, state } = await dashboard(t, width, theme as "light" | "dark");
        const draft = draftCard();
        const other = step(30, "Call the practice manager", { card_id: "other" });
        setItems(state, [draft, other]);
        await open("/?mode=live");
        const moves = page.getByRole("region", { name: "Your Moves", exact: true });
        const title = moves.getByRole("button", { name: draft.title });
        await title.click();
        const review = page.locator(".home-focus-host").getByRole("region", { name: `Details for ${draft.title}` });
        // Leaving the reply and choosing it again reloads it: a phone closes its sheet, a desktop picks another move first.
        const reopen = async () => {
          if (width < 760) {
            await page.keyboard.press("Escape");
            await page.locator(".home-focus-host").waitFor({ state: "detached" });
          } else await moves.getByRole("button", { name: other.title }).click();
          await title.click();
        };
        const edit = review.getByRole("button", { name: "Edit", exact: true });
        const send = review.getByRole("button", { name: "Send reply", exact: true });
        await edit.click();
        const message = review.getByRole("textbox", { name: "Message" });
        const subject = review.getByRole("textbox", { name: "Subject" });
        await subject.fill("My sample subject");
        await message.fill("Keep this local edit.");
        Object.assign(state.draft, { version: 2, subject: "New saved subject", body: "Saved somewhere else." });
        setItems(state, [{ ...draft, source_version: "2" }, other]);
        const save = review.getByRole("button", { name: "Save draft" });
        if (width === 390) {
          await save.click();
          await review.getByRole("alert").filter({ hasText: "Your edits are kept." }).waitFor();
          assert.equal(await message.inputValue(), "Keep this local edit.");
          assert.equal(await save.isDisabled(), true);
          await review.getByRole("button", { name: "Review updated card" }).click();
          await review.getByText(/Updated evidence loaded/).waitFor();
        } else {
          await reopen();
          await send.waitFor();
        }

        assert.equal(await send.isDisabled(), true);
        assert.equal(await save.isDisabled(), true);
        await review.getByText("New saved subject", { exact: true }).waitFor();
        await review.getByText("Saved somewhere else.", { exact: true }).waitFor();
        const unsaved = review.getByRole("region", { name: "Your unsaved edit" });
        await unsaved.getByText("My sample subject", { exact: true }).waitFor();
        await unsaved.getByText("Keep this local edit.", { exact: true }).waitFor();
        assert.equal(await message.count(), 0);
        const attemptedVersions = width === 390 ? [1] : [];
        assert.deepEqual(
          state.draftWrites.map((write) => write.version),
          attemptedVersions,
        );

        if (process.env.HOME_THREAD_SCREENSHOTS) {
          await mkdir(process.env.HOME_THREAD_SCREENSHOTS, { recursive: true });
          if (width === 390) await unsaved.scrollIntoViewIfNeeded();
          await page.screenshot({
            path: join(process.env.HOME_THREAD_SCREENSHOTS, `stale-reply-${width}-${theme}.png`),
            fullPage: width !== 390,
          });
        }

        if (theme === "dark") {
          await unsaved.getByRole("button", { name: "Discard" }).click();
          await edit.waitFor();
          assert.equal(await send.isEnabled(), true);
          assert.equal(await unsaved.count(), 0);
          await reopen();
          await edit.click();
          assert.equal(await subject.inputValue(), "New saved subject");
          assert.equal(await message.inputValue(), "Saved somewhere else.");
          assert.deepEqual(
            state.draftWrites.map((write) => write.version),
            attemptedVersions,
          );
          return;
        }

        await unsaved.getByRole("button", { name: "Use my edits" }).click();
        assert.equal(await subject.inputValue(), "My sample subject");
        assert.equal(await message.inputValue(), "Keep this local edit.");
        assert.equal(await send.isEnabled(), true);
        await reopen();
        assert.equal(await message.inputValue(), "Keep this local edit.");
        await save.click();
        await review.getByText("Saved as a draft. Nothing was sent.", { exact: true }).waitFor();
        assert.deepEqual(
          state.draftWrites.map((write) => write.version),
          [...attemptedVersions, 2],
        );
        assert.equal(state.draft.body, "Keep this local edit.");
      });
});

describe("Home deal decisions", () => {
  useHomeSectionsArtifact();

  test("Home dismisses a collapsed meeting review and checks a lost answer without logging it", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light", "America/Chicago");
    setItems(state, []);
    const review = {
      key: "abcdef0123456789",
      title: "Example planning call",
      state: "needs_review",
      start: "2026-11-03T13:00:00Z",
      end: "2026-11-03T14:00:00Z",
    };
    const writes: Loose[] = [];
    await page.route("**/api/engine/home/today", (route) =>
      route.fulfill({
        json: {
          ok: true,
          schema_version: "home-today.v1",
          today: "2026-11-03",
          viewer: "joe",
          meetings: { state: "ready", items: [], follow_up_reviews: [review] },
        },
      }),
    );
    await page.route(`**/api/engine/calendar/reviews/${review.key}/dismissal`, (route) => {
      writes.push(route.request().postDataJSON());
      if (writes.length === 1) return route.abort();
      return route.fulfill({ json: { key: review.key, dismissed_at: NOW.toISOString(), replayed: true } });
    });
    await open("/?mode=live");
    const card = page.locator(`[data-review="${review.key}"]`);
    await expect(card.getByRole("button", { name: "Confirm Example planning call" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await expect(card).toContainText("Meeting Scheduled for Nov 3");
    await card.getByRole("button", { name: "Dismiss", exact: true }).click();
    await card.getByRole("button", { name: "Check dismissal" }).click();
    await expect(card).toHaveCount(0);
    assert.match(text(required(writes[0]).idempotency_key), /^[\da-f-]{36}$/);
    assert.deepEqual(writes, [writes[0], writes[0]]);
  });

  for (const { action, refused } of [
    { action: "park" },
    { action: "park", refused: true },
    { action: "snooze" },
    { action: "end" },
  ]) {
    const title = refused
      ? "unlocks the parking form only after a refused retry"
      : `shows the last event and clears after ${action}`;
    test(`Home stalled deal ${title}`, async (t) => {
      const { page, open, state } = await dashboard(t, action === "snooze" ? 390 : 1440, "dark", "America/Chicago");
      setItems(state, []);
      const target = `stalled:${id(81)}`;
      const watch = action === "end" ? { id: id(82), version: 3 } : null;
      const stalled = {
        kind: "nudge",
        key: target,
        target,
        deal_id: id(81),
        deal_name: "Sample expansion",
        digest: "b".repeat(64),
        reason: "Stalled",
        due_on: "2026-10-27",
        summary: "Call on Oct 13, 2026 · 21 days quiet",
        source: { kind: "stalled", last_day: "2026-10-13", event: "Call" },
        evidence: ["Sample expansion", "Call on Oct 13, 2026 · 21 days quiet"].map((label) => ({
          label,
          href: `/deals?deal=${id(81)}`,
        })),
        questions: [],
        effects: watch ? [{ kind: "watch", ...watch }] : [],
        covered: [],
      };
      const reads = { decisions: [stalled], withdrawn: [], handled: [] };
      const path = "/api/engine/doc/deal-decisions";
      const bodies: unknown[] = [];
      await page.route(`**${path}`, (route) => route.fulfill({ json: reads }));
      let dealReads = 0;
      await page.route(`**/api/engine/deals/${stalled.deal_id}`, (route) => {
        if (++dealReads === 1) return route.fulfill({ status: 503, json: {} });
        return route.fulfill({ json: { deal_id: stalled.deal_id, operating_state: "active", seen: 37 } });
      });
      await page.route(
        action === "park" ? `**/api/engine/deals/${stalled.deal_id}/changes` : `**${path}/watch`,
        (route) => {
          bodies.push(route.request().postData());
          if (action === "park" && bodies.length === 1) return route.abort();
          if (refused) return route.fulfill({ status: 409, json: {} });
          reads.decisions = [];
          return route.fulfill({
            json: action === "park" ? { deal_id: stalled.deal_id, change_id: 38 } : { ok: true },
          });
        },
      );
      await open("/?mode=live");
      const row = page.getByRole("button", { name: /Stalled/ });
      await row.click();
      const card = page.getByRole("region", { name: "Deal follow-up" });
      await expect(card.getByRole("heading", { name: stalled.deal_name })).toBeVisible();
      await expect(card.getByText(stalled.summary, { exact: true })).toBeVisible();
      await expect(card.getByRole("link", { name: "Get back on track" })).toHaveAttribute(
        "href",
        `/deals?deal=${id(81)}`,
      );
      const button = (name: string) => card.getByRole("button", { name, exact: true });
      if (action === "snooze") {
        await animationsSettled(page);
        for (const control of await card.getByRole("button").all()) {
          const lines = await control.evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return range.getClientRects().length;
          });
          assert.equal(lines, 1, await renderedText(control));
        }
      }
      if (action === "park") {
        await button("Park deal").click();
        await button("Retry opening deal").click();
        await expect(button("Confirm parking")).toBeDisabled();
        const reason = card.getByRole("combobox", { name: "Parking reason" });
        await reason.selectOption("client_paused");
        await button("Confirm parking").click();
        const unconfirmed = card.getByText("Save outcome unconfirmed.");
        await expect(unconfirmed).toBeVisible();
        await reason.press("o");
        await expect(reason).toHaveValue("client_paused");
        await button("Cancel").click({ force: true });
        await expect(unconfirmed).toBeVisible();
        await expect(reason).toBeDisabled();
        await expect(button("Cancel")).toBeDisabled();
        await button("Retry Confirm parking").click();
        if (refused) {
          await expect(card.getByText(/The decision could not be saved/)).toBeVisible();
          await expect(reason).toBeEnabled();
          await button("Cancel").click();
          await expect(button("Park deal")).toBeVisible();
        }
      } else await button(action === "end" ? "Drop" : "Snooze 1 hour").click();
      if (!refused) await expect(row).toHaveCount(0);
      const writes = bodies.map((body) => JSON.parse(text(body)));
      const { idempotency_key } = writes[0];
      assert.match(text(idempotency_key), /^[\da-f-]{36}$/);
      if (action === "park") {
        assert.deepEqual(writes[0], {
          idempotency_key,
          seen_change_id: 37,
          fields: { parking_reason: "client_paused", parking_note: null },
        });
        assert.deepEqual(bodies, [bodies[0], bodies[0]]);
      } else {
        assert.equal(dealReads, 0);
        assert.deepEqual(writes, [{ target, basis: stalled.digest, watch, action, idempotency_key }]);
      }
    });
  }

  for (const width of [1440, 390]) {
    test(`Home groups deal evidence, broker and client drafts, and a timely nudge at ${width}px`, async (t) => {
      const { D2, B1 } = await import("../../shared/doc-deal-decisions.ts");
      const { page, open, state } = await dashboard(t, width, "dark", "America/Chicago");
      const path = "/api/engine/doc/deal-decisions";
      const draft = draftOf(D2.effects.find((e) => e.kind === "draft" && e.audience === "client"));
      const broker = draftOf(D2.effects.find((e) => e.kind === "draft" && e.audience === "broker"));
      const note = D2.effects.find((e) => e.kind === "note");
      const inbound = structuredClone(D2);
      const reads = {
        decisions: [inbound, B1],
        withdrawn: [],
        handled: [{ deal_id: D2.deal_id, activity_id: D2.source.activity_id, effect: note }],
      };
      state.draft = { ...state.draft, draft_id: required(broker.id), subject: "Broker wording" };
      setItems(state, [
        { ...draftCard(), item_id: `reply_draft:${broker.id}`, source_id: broker.id, reply_draft_id: broker.id },
      ]);
      const writes: Loose[] = [];
      const watches: Loose[] = [];
      await page.route(`**${path}/watch`, (route) => {
        watches.push(route.request().postDataJSON());
        return route.fulfill({ json: { ok: true } });
      });
      await page.route(
        (url) => url.pathname === path,
        (route) => route.fulfill({ json: reads }),
      );
      await page.route(`**/api/engine/doc/email-drafts/${draft.turn_id}`, (route) =>
        route.fulfill({
          json: {
            id: draft.turn_id,
            version: draft.version,
            conversation_id: id(165),
            target_kind: "deal",
            target_id: D2.deal_id,
            subject: "Client wording",
            body: "A separate draft for the client.",
          },
        }),
      );
      await page.route(`**${path}/${D2.source.activity_id}/undo-note`, (route) => {
        writes.push(route.request().postDataJSON());
        if (writes.length === 1) return route.abort();
        inbound.effects = inbound.effects.filter((effect) => effect.kind !== "note");
        reads.handled = [];
        return route.fulfill({
          json: {
            status: "undone",
            activity_id: D2.source.activity_id,
            deal_id: D2.deal_id,
            change_id: required(note).change_id,
          },
        });
      });
      await open("/?mode=live");
      const moves = page.getByRole("region", { name: "Your Moves" });
      const inboundRow = moves.getByRole("button", { name: /Proposed rent changed/ });
      await expect(inboundRow).toBeVisible();
      await expect(moves.getByRole("button", { name: "All 1" })).toBeVisible();
      await expect(moves.getByRole("button", { name: "Email 1" })).toBeVisible();
      await expect(moves.getByRole("button", { name: "Tasks 1" })).toBeVisible();
      await expect(moves.getByText(/1 move\./)).toBeVisible();
      await expect(page).toHaveTitle(/^\(1\)/);
      await inboundRow.click();
      const workbench = page.getByRole("region", { name: "Deal decision" });
      await expect(workbench).toContainText("30 → 32 $/sf/year");
      await expect(workbench).toContainText("Page 2");
      await expect(workbench).toContainText("We propose $32 per square foot per year.");
      await expect(workbench.getByRole("link", { name: "Update client" })).toHaveAttribute(
        "href",
        `/doc-chats?chat=${id(165)}&turn=${draft.turn_id}`,
      );
      await workbench.getByRole("button", { name: "Reply to broker" }).click();
      await expect(workbench.getByText("Broker wording", { exact: true })).toBeVisible();
      await workbench.getByRole("button", { name: "Undo timeline note" }).click();
      await workbench.getByRole("button", { name: "Retry Undo timeline note" }).click();
      await expect.poll(() => writes.length).toBe(2);
      assert.deepEqual(writes[1], writes[0]);
      assert.match(text(required(writes[0]).idempotency_key), /^[\da-f-]{36}$/);
      await expect(workbench.getByRole("button", { name: "Undo timeline note" })).toHaveCount(0);
      await expect(moves.getByText("Reversible timeline notes (1)")).toHaveCount(0);
      await page
        .locator(".home-group-switcher")
        .getByRole("button", { name: /Awaiting broker/ })
        .click();
      const followUp = page.getByRole("region", { name: "Deal follow-up" });
      await expect(followUp).toContainText("Please confirm availability.");
      await followUp.getByRole("button", { name: "Watch this" }).click();
      await expect.poll(() => watches.length).toBe(1);
      assert.deepEqual(watches[0], {
        target: B1.target,
        basis: B1.digest,
        watch: null,
        action: "create",
        idempotency_key: required(watches[0]).idempotency_key,
      });
      assert.match(text(required(watches[0]).idempotency_key), /^[\da-f-]{36}$/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    });
  }

  test("D3 keeps local broker text, re-reviews separate messages, and recovers text when a card disappears", async (t) => {
    const { D2 } = await import("../../shared/doc-deal-decisions.ts");
    const { page, open, state } = await dashboard(t, 1440, "dark", "America/Chicago");
    const path = "/api/engine/doc/deal-decisions";
    const inbound = structuredClone(D2);
    const reply = draftOf(inbound.effects.find((e) => e.kind === "draft" && e.audience === "broker"));
    const client = draftOf(inbound.effects.find((e) => e.kind === "draft" && e.audience === "client"));
    state.draft = { ...state.draft, draft_id: required(reply.id), subject: "Broker draft" };
    setItems(state, [
      { ...draftCard(), item_id: `reply_draft:${reply.id}`, source_id: reply.id, reply_draft_id: reply.id },
    ]);
    // The value is narrowed to the type this call or fixture expects.
    const reads = { decisions: [inbound], withdrawn: [] as unknown[], handled: [] };
    const writes: Loose[] = [];
    const acknowledge = Promise.withResolvers<void>();
    t.after(() => acknowledge.resolve());
    await page.route(
      (url) => url.pathname === path,
      (route) => route.fulfill({ json: reads }),
    );
    await page.route(`**${path}/${inbound.source.activity_id}/review`, async (route) => {
      writes.push(route.request().postDataJSON());
      if (writes.length < 3) return route.abort();
      await acknowledge.promise;
      return route.fulfill({
        json: { status: "reviewed", deal_id: inbound.deal_id, activity_id: inbound.source.activity_id },
      });
    });
    const pending = Promise.withResolvers<void>();
    t.after(() => pending.resolve());
    const rewrite: Loose[] = [];
    await page.route("**/api/engine/doc/draft-rewrites", async (route) => {
      const request = route.request().postDataJSON();
      rewrite.push(request);
      await pending.promise;
      return route.fulfill({ json: { id: request.idempotency_key } });
    });
    await page.route("**/api/engine/doc/draft-rewrites/*", (route) =>
      route.fulfill({ json: { state: "answered", subject: "Older rewrite", body: "Old broker response." } }),
    );

    await open("/?mode=live");
    const workbench = page.getByRole("region", { name: "Deal decision" });
    await workbench.getByRole("button", { name: "Reply to broker" }).click();
    await workbench.getByRole("button", { name: "Edit", exact: true }).click();
    const message = workbench.getByRole("textbox", { name: "Message" });
    await message.fill("My local broker reply.");
    await workbench.getByRole("textbox", { name: "Ask Doc to rewrite" }).fill("Make it shorter.");
    await workbench.getByRole("button", { name: "Rewrite", exact: true }).click();
    await expect.poll(() => rewrite.length).toBe(1);
    assert.deepEqual(required(rewrite[0]).target, { kind: "reply", draft_id: required(reply.id), version: 1 });
    assert.equal(required(rewrite[0]).body, "My local broker reply.");
    await message.fill("Keep this broker text.");
    pending.resolve();

    inbound.digest = "b".repeat(64);
    inbound.comparisons[0] = {
      ...required(inbound.comparisons[0]),
      previous: "32",
      proposed: "33",
      quote: "Revised to 33.",
    };
    inbound.questions = [{ text: "Which reading applies?", href: "/deals" }];
    inbound.effects = inbound.effects.map((effect) =>
      effect.kind === "draft" ? { ...effect, state: "changed" } : effect,
    );
    await refreshOnReturn(page);
    await expect(workbench).toContainText("32 → 33");
    await expect(workbench.getByRole("link", { name: "Which reading applies?" })).toBeVisible();
    await expect(workbench.getByRole("button", { name: "Reply to broker" })).toHaveCount(0);
    await workbench.getByText("Your broker reply", { exact: true }).click();
    await expect(message).toHaveValue("Keep this broker text.");

    inbound.questions = [];
    await workbench.getByRole("button", { name: "Refresh evidence" }).click();
    await workbench.getByRole("button", { name: "Review revised messages" }).click();
    const editor = workbench.getByRole("region", { name: "Re-review messages" });
    await editor.getByRole("button", { name: "Use this wording" }).click();
    const clientEditor = editor.getByRole("group", { name: "Client update" });
    await clientEditor.getByRole("textbox", { name: "Subject" }).fill("Client subject");
    await clientEditor.getByRole("textbox", { name: "Message" }).fill("Only for the client.");
    await editor.getByRole("button", { name: "Save reviewed messages" }).click();
    await editor.getByRole("button", { name: "Retry Save reviewed messages" }).click();
    await expect.poll(() => writes.length).toBe(2);
    assert.deepEqual(writes[0], writes[1]);
    assert.deepEqual(
      // The fixture value carries fields the declared type leaves out.
      (required(writes[0]).drafts as Loose[]).map(({ draft, body }) => ({ draft, body })),
      [
        { draft: reply, body: "Keep this broker text." },
        { draft: client, body: "Only for the client." },
      ],
    );
    assert.equal(required(writes[0]).previous_hash, D2.digest);
    assert.equal(required(writes[0]).current_hash, inbound.digest);
    await clientEditor.getByRole("textbox", { name: "Message" }).fill("Updated client intent.");
    await editor.getByRole("button", { name: "Save reviewed messages" }).click();
    await expect.poll(() => writes.length).toBe(3);
    assert.notEqual(required(writes[1]).idempotency_key, required(writes[2]).idempotency_key);
    // The fixture value carries fields the declared type leaves out.
    assert.equal(required((required(writes[2]).drafts as Loose[])[1]).body, "Updated client intent.");

    await clientEditor.getByRole("textbox", { name: "Message" }).fill("Local text typed before the save returned.");
    reads.decisions = [];
    reads.withdrawn = [reply, client];
    acknowledge.resolve();
    await expect(workbench).toHaveCount(0);
    const recovery = page.getByRole("region", { name: "Unsaved deal messages" });
    await recovery.getByText("Recover unsaved email update").click();
    await expect(recovery.getByRole("textbox", { name: "Message" })).toHaveValue(
      "Local text typed before the save returned.",
    );
  });

  test("Home keeps approved messages read-only and preserves edits on a refused re-review", async (t) => {
    const { D2 } = await import("../../shared/doc-deal-decisions.ts");
    const { page, open } = await dashboard(t, 1440, "dark", "America/Chicago");
    const path = "/api/engine/doc/deal-decisions";
    const inbound = structuredClone(D2);
    inbound.digest = "b".repeat(64);
    for (const effect of inbound.effects)
      if (effect.kind === "draft") effect.state = effect.audience === "broker" ? "changed" : "approved";
    const writes: Loose[] = [];
    await page.route(
      (url) => url.pathname === path,
      (route) => route.fulfill({ json: { decisions: [inbound], withdrawn: [], handled: [] } }),
    );
    await page.route(`**${path}/${inbound.source.activity_id}/review`, (route) => {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ status: 409, json: { error: "draft_changed" } });
    });
    await open("/?mode=live");
    await page.getByRole("button", { name: /Proposed rent changed/ }).click();
    const card = page.getByRole("region", { name: "Deal decision" });
    await expect(card).toContainText("Client update was approved.");
    await card.getByRole("button", { name: "Review revised messages" }).click();
    const editor = card.getByRole("region", { name: "Re-review messages" });
    await expect(editor.getByRole("group", { name: "Client update" })).toHaveCount(0);
    await editor.getByLabel("Subject").fill("Revised subject");
    const message = editor.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("Keep my wording.");
    await editor.getByRole("button", { name: "Save reviewed messages" }).click();
    await expect(editor).toContainText("The decision could not be saved.");
    assert.deepEqual(
      // The fixture value carries fields the declared type leaves out.
      (required(writes[0]).drafts as Loose[]).map((line) => line.audience),
      ["broker"],
    );
    await expect(message).toHaveValue("Keep my wording.");
  });

  test("Home keeps legacy work when deal reads disagree or fail, and Cover skips the private read", async (t) => {
    const { D2 } = await import("../../shared/doc-deal-decisions.ts");
    const { page, open, state } = await dashboard(t, 1440, "dark", "America/Chicago");
    const path = "/api/engine/doc/deal-decisions";
    const reply = draftOf(D2.effects.find((e) => e.kind === "draft" && e.audience === "broker"));
    setItems(state, [
      {
        ...draftCard(),
        item_id: `reply_draft:${reply.id}`,
        source_id: reply.id,
        reply_draft_id: required(reply.id),
        source_version: "2",
      },
    ]);
    let status = 200;
    let reads = 0;
    await page.route(
      (url) => url.pathname === path,
      (route) => {
        reads++;
        return status === 200
          ? route.fulfill({ json: { decisions: [D2], withdrawn: [], handled: [] } })
          : route.fulfill({ status, json: { error: status === 404 ? "not_found" : "database_unavailable" } });
      },
    );
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6&cover=other", (route) =>
      route.fulfill({ json: { ...dashboardOf([]), cover: { user_id: id(94), name: "Dell" } } }),
    );
    await open("/?mode=live");
    const moves = page.getByRole("region", { name: "Your Moves" });
    const row = moves.getByRole("button", { name: /Reply to the practice manager/ });
    await expect(row).toBeVisible();
    await expect(moves.getByText("Some deal decisions changed.")).toBeVisible();
    await expect(page).toHaveTitle(/^\(1\)/);
    status = 503;
    await moves.getByRole("button", { name: "Refresh deal decisions" }).click();
    await expect(moves.getByText("Deal decisions unavailable.")).toBeVisible();
    await expect(row).toBeVisible();
    status = 404;
    await moves.getByRole("button", { name: "Refresh deal decisions" }).click();
    await expect(moves.getByText("Deal decisions unavailable.")).toHaveCount(0);
    await expect(row).toBeVisible();
    const privateReads = reads;
    await page.goto(new URL("/?mode=live&cover=other", page.url()).href);
    await expect(page.getByRole("heading", { name: "Covering Dell’s shared work" })).toBeVisible();
    assert.equal(reads, privateReads);
  });
});
