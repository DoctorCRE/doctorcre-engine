import assert from "node:assert/strict";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import nodeTest, { after, before } from "node:test";
import { expect } from "@playwright/test";
import axe from "axe-core";
import type { Route } from "playwright";

import { buildArtifact } from "../scripts/artifact.ts";
import { temporaryDirectory } from "../scripts/temp-directory.ts";
import { chromium } from "./browser-harness.ts";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import {
  dashboard,
  draftCard,
  mailCard,
  refreshOnReturn,
  id as uid,
  useHomeSectionsArtifact,
} from "./home-sections-fixture.ts";
import { required } from "./test-values.ts";

// Below three columns an opened item covers the list and its close button reads Back.
const closeItem = /^(Close|Back)$/;
const test = (name: string, run: (t: TestContext) => Promise<void>) =>
  nodeTest(name, async (t) => {
    try {
      await run(t);
    } catch (error) {
      console.error(error);
      throw error;
    }
  });
let outDir: string;
before(async () => {
  outDir = temporaryDirectory("inline-review-");
  await buildArtifact({ root: process.cwd(), outDir });
  await mkdir("test-artifacts/inline-review", { recursive: true });
});
after(async () => {
  await rm(outDir, { recursive: true, force: true });
});
const id = "00000000-0000-0000-0000-000000000001";
const activityId = "00000000-0000-0000-0000-000000000002";
type SetupOptions = {
  width?: number;
  theme?: string;
  kind?: string;
  refusal?: string | null;
  reference?: boolean;
  missingRecipients?: boolean;
  initialBody?: string;
  writeRefusal?: string | null;
  waitingPerson?: boolean;
  surface?: string;
  sourceType?: string | null;
  sourceState?: string;
  sourceUrl?: string | null;
  contextLabel?: string | null;
  dueOn?: string | null;
  dealId?: string | null;
};
async function setup(
  t: TestContext,
  {
    width = 1440,
    theme = "light",
    kind = "reply_draft",
    refusal = null,
    reference = true,
    missingRecipients = false,
    initialBody = "Synthetic body",
    writeRefusal = null,
    waitingPerson = false,
    surface = "/",
    sourceType = null,
    sourceState = "needs_attention",
    sourceUrl = null,
    contextLabel = null,
    dueOn = null,
    dealId = null,
  }: SetupOptions = {},
) {
  const server = await fixtureServer({ root: join(outDir, "site") });
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.addInitScript(
    (theme) =>
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } })),
    theme,
  );
  if (surface === "/") {
    const markup = await readFile(join(outDir, "site", "workspace.html"));
    await page.route(
      (url) => url.pathname === "/",
      (route) => route.fulfill({ contentType: "text/html", body: markup }),
    );
  }
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic" } }),
  );
  const itemPrefix =
    sourceType === "capture_post_call_action"
      ? "capture_post_call_action"
      : sourceType === "notification"
        ? "notification"
        : kind === "action"
          ? "next_action"
          : kind === "reply_draft"
            ? "reply_draft"
            : "notification";
  const itemId = `${itemPrefix}:${id}`;
  const row: Record<string, unknown> & {
    item_id: string;
    source_version: string;
    source_state: string;
    title: string;
    kind_label: string;
    open_url: string | null;
    context_label: string | null;
    due_on: string | null;
    deal_id: string | null;
    waiting_version: number;
    reply_draft_id?: string | null;
    reply_draft_status?: string | null;
  } = {
    waiting_version: 0,
    waiting_on: null,
    item_id: itemId,
    source_type: kind === "action" ? "next_action" : kind === "reply_draft" ? "email_proposal" : "fact_review",
    source_id: kind === "fact_review" ? JSON.stringify([id, "term_months"]) : id,
    source_version: "1",
    source_state: "needs_attention",
    title: "Synthetic review",
    activity_at: "2026-11-03T12:00:00Z",
    hold_until: null,
    unseen: false,
    disposition: "inbox",
    snoozed_until: null,
    section: sourceState === "done" ? "done" : "inbox",
    base_version: "opaque:1",
    context_label: null,
    due_on: null,
    open_url: null,
    kind_label: kind === "action" ? "Task" : kind === "reply_draft" ? "Reply draft" : "Fact review",
    merged_source_ids: [id],
    action_id: kind === "action" ? id : null,
    action_version: kind === "action" ? 1 : null,
    deal_id: null,
    completed_at: sourceState === "done" ? "2026-11-03T12:00:00Z" : null,
    ...(kind === "reply_draft" && reference ? { reply_draft_id: id, reply_draft_status: "pending" } : {}),
  };
  if (waitingPerson)
    Object.assign(row, {
      waiting_version: 1,
      waiting_on: {
        identity: { kind: "party", id, available: true, display_name: "Demo reviewer" },
        reason: "Review the lease terms",
        evidence: ["call:synthetic"],
        version: 1,
      },
    });
  if (sourceType)
    Object.assign(row, {
      source_type: sourceType,
      kind_label:
        sourceType === "capture_post_call_action"
          ? "Call follow-up"
          : sourceType === "notification"
            ? "Update"
            : row.kind_label,
      action_id: sourceType === "capture_post_call_action" ? id : null,
      action_version: sourceType === "capture_post_call_action" ? 1 : null,
      reply_draft_id: null,
      reply_draft_status: null,
    });
  row.source_state = sourceState;
  row.open_url = sourceUrl;
  row.context_label = contextLabel;
  row.due_on = dueOn;
  row.deal_id = dealId;
  let version = 1,
    subject = "Synthetic subject",
    body = initialBody,
    fail = refusal;
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  await page.route("**/mcp", async (route) => {
    const { name, arguments: args } = route.request().postDataJSON().params;
    calls.push({ name, args });
    let payload: Record<string, unknown> = { items: [] };
    if (name === "read-home-inbox-v5")
      payload = {
        ok: true,
        schema_version: "home-inbox.v5",
        engine_marks: true,
        working_collapsed: true,
        truncated: false,
        limit: 1000,
        items: [row],
      };
    if (name === "read-engine-home-draft") {
      if (fail && fail !== "version_conflict" && fail !== "uncertain" && fail !== "after_save_change")
        payload = { error: fail };
      else
        payload = {
          draft_id: id,
          subject,
          body,
          version,
          status: "pending",
          to: missingRecipients ? null : "demo@example.test",
          cc: missingRecipients ? null : "copy@example.test",
          attachments: [],
          managed_sender: { state: "ready", sender: "joe@example.test" },
          source_activity: {
            id: activityId,
            kind: "email",
            sender: "Demo sender",
            subject: "Synthetic incoming email",
            happened_at: "2026-11-03T02:00:00Z",
            body: "Can you confirm the tour time?",
          },
          thread: [
            {
              activity_id: activityId,
              sender: "Demo sender",
              subject: "Synthetic incoming email",
              happened_at: "2026-11-03T02:00:00Z",
              body: "Can you confirm the tour time?",
            },
          ],
        };
    }
    if (["edit-engine-home-draft", "dismiss-engine-home-draft", "submit-engine-home-draft"].includes(name)) {
      if (writeRefusal)
        return route.fulfill({
          json: { result: { content: [{ type: "text", text: JSON.stringify({ error: writeRefusal }) }] } },
        });
      if (fail === "uncertain") {
        fail = null;
        return route.abort();
      }
      if (fail === "version_conflict") {
        fail = null;
        version++;
        row.source_version = String(version);
        payload = { error: "version_conflict" };
      } else {
        version++;
        row.source_version = String(version);
        if (name === "edit-engine-home-draft") {
          subject = String(args.subject);
          body = String(args.body);
          payload = { draft_id: id, status: "pending", version };
        } else if (name === "dismiss-engine-home-draft") {
          Object.assign(row, {
            completed_at: new Date().toISOString(),
            source_state: "done",
            section: "done",
            reply_draft_status: "dismissed",
          });
          payload = { draft_id: id, status: "dismissed", version };
        } else {
          Object.assign(row, {
            completed_at: new Date().toISOString(),
            source_state: "done",
            section: "done",
            reply_draft_status: "approved",
          });
          payload = { draft_id: id, status: "approved", version };
        }
        if (fail === "after_save_change" && name === "edit-engine-home-draft") {
          version++;
          row.source_version = String(version);
          subject = "Updated elsewhere";
          fail = null;
        }
      }
    }
    await route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(payload) }] } } });
  });
  page.setDefaultTimeout(5000);
  await page.goto(`${server.origin}${surface}?mode=live`);
  if (sourceState === "done") await page.locator("details.inbox-shelf summary", { hasText: "Done" }).click();
  await page.locator(`[data-inbox-row="${itemId}"]`).waitFor();
  return {
    page,
    calls,
    row,
    panel: page.getByRole("region", { name: "Details for Synthetic review", exact: true }),
  };
}

for (const [name, options, expectedLink, expectedName] of [
  [
    "task with a deal",
    { kind: "action", contextLabel: "Demo practice", sourceUrl: "/deals?deal=synthetic", dueOn: "2026-10-01" },
    "/deals?deal=synthetic",
    "Demo practice",
  ],
  [
    "task with a client",
    { kind: "action", contextLabel: "Demo client", sourceUrl: `/clients?record=${id}` },
    `/clients?record=${id}`,
    "Demo client",
  ],
  [
    "task with a contact",
    { kind: "action", contextLabel: "Demo contact", sourceUrl: `/relationships?node=party%3A${id}` },
    `/relationships?node=party%3A${id}`,
    "Demo contact",
  ],
  [
    "call follow-up",
    {
      kind: "action",
      sourceType: "capture_post_call_action",
      sourceUrl: "/calls?session=synthetic",
      contextLabel: "Demo practice",
      dealId: id,
    },
    "/calls?session=synthetic",
    "Call summary",
  ],
  [
    "update",
    {
      kind: "action",
      sourceType: "notification",
      contextLabel: "Demo practice update",
      sourceUrl: "/updates",
      dealId: id,
    },
    `/deals?deal=${id}`,
    "Demo practice update",
  ],
  ["unlinked completed task", { kind: "action", reference: false, sourceState: "done", surface: "/inbox" }],
] satisfies [string, SetupOptions, string?, string?][])
  test(`Home Open shows the exact ${name}`, async (t) => {
    const { page, panel, calls } = await setup(t, { width: 390, ...options });
    const opener = page.locator("[data-inbox-row] h3 a");
    await opener.click();
    await panel.waitFor();
    if (expectedLink) {
      assert.equal(
        await panel.getByRole("link", { name: required(expectedName), exact: true }).getAttribute("href"),
        expectedLink,
      );
      if (name === "call follow-up")
        assert.equal(
          await panel.getByRole("link", { name: "Demo practice", exact: true }).getAttribute("href"),
          `/deals?deal=${id}`,
        );
    } else {
      assert.equal(await panel.getByRole("button", { name: closeItem }).count(), 1);
      assert.equal(await panel.getByText("No linked record.", { exact: true }).count(), 1);
      assert.equal(await panel.getByRole("link").count(), 0);
      assert.equal(await panel.getByText("Synthetic review", { exact: true }).count(), 1);
    }
    assert.equal(
      calls.some((call) => /^(end-engine|reopen-engine|save-engine|edit-engine|submit-engine)/.test(call.name)),
      false,
    );
    await page.keyboard.press("Escape");
    assert.equal(await panel.count(), 0);
    assert.equal(await opener.evaluate((link) => link === document.activeElement), true);
  });

for (const width of [390, 1440])
  for (const theme of ["light", "dark"])
    test(`inline Engine reply edits, saves and explicitly submits ${width} ${theme}`, async (t) => {
      const { page, panel, calls } = await setup(t, { width, theme });
      await page.locator("[data-inbox-row] h3 a").click();
      await panel.getByRole("button", { name: "Edit", exact: true }).click();
      await panel.getByLabel("Subject", { exact: true }).waitFor();
      assert.equal(await panel.getByLabel("Message", { exact: true }).inputValue(), "Synthetic body");
      assert.equal(await panel.getByRole("button", { name: "Mark done", exact: true }).count(), 0);
      assert.equal(
        calls.filter((c) => ["edit-engine-home-draft", "submit-engine-home-draft"].includes(c.name)).length,
        0,
      );
      await panel.getByLabel("Subject", { exact: true }).fill("Reviewed exact subject");
      await panel.getByLabel("Message", { exact: true }).fill("Reviewed exact body");
      await panel.getByRole("button", { name: "Save draft", exact: true }).click();
      await panel.getByText("Saved as a draft. Nothing was sent.", { exact: true }).waitFor();
      assert.equal(calls.filter((c) => c.name === "submit-engine-home-draft").length, 0);
      assert.equal(calls.filter((c) => c.name === "edit-engine-home-draft").length, 1);
      await page.addScriptTag({ content: axe.source });
      assert.deepEqual(
        await panel.evaluate(
          // The axe script tag adds its runner to the page window.
          async (node) => (await (Object(window) as { axe: typeof axe }).axe.run(node)).violations,
        ),
        [],
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: `test-artifacts/inline-review/reply-${width}-${theme}.png`, fullPage: true });
      await panel.getByRole("button", { name: "Send reply", exact: true }).click();
      await panel.waitFor({ state: "detached" });
      const writes = calls.filter((c) => c.name === "submit-engine-home-draft");
      assert.equal(writes.length, 1);
      assert.equal(required(writes[0]).args.to, "demo@example.test");
      assert.equal(required(writes[0]).args.cc, "copy@example.test");
      assert.equal(required(writes[0]).args.subject, "Reviewed exact subject");
      assert.equal(required(writes[0]).args.body, "Reviewed exact body");
      assert.equal(page.url().includes("/inbox"), false);
    });

test("conflict keeps text and reload binds a fresh version before another deliberate save", async (t) => {
  const { page, panel, calls } = await setup(t, { refusal: "version_conflict" });
  await page.locator("[data-inbox-row] h3 a").click();
  await panel.getByRole("button", { name: "Edit", exact: true }).click();
  await panel.getByLabel("Message", { exact: true }).fill("Keep my local edits");
  await panel.getByRole("button", { name: "Save draft", exact: true }).click();
  await panel.getByRole("button", { name: "Review updated card", exact: true }).click();
  await panel
    .getByText(
      "Updated evidence loaded. Your edits are kept. Review the evidence and recipients before submitting again.",
      { exact: true },
    )
    .waitFor();
  await panel
    .getByRole("region", { name: "Your unsaved edit", exact: true })
    .getByText("Keep my local edits", { exact: true })
    .waitFor();
  await panel.getByRole("button", { name: "Use my edits", exact: true }).click();
  assert.equal(await panel.getByLabel("Message", { exact: true }).inputValue(), "Keep my local edits");
  assert.equal(calls.filter((c) => c.name === "edit-engine-home-draft").length, 1);
  await panel.getByRole("button", { name: "Save draft", exact: true }).click();
  await panel.getByText("Saved as a draft. Nothing was sent.", { exact: true }).waitFor();
  const writes = calls.filter((c) => c.name === "edit-engine-home-draft");
  assert.equal(required(writes[1]).args.version, 2);
  assert.notEqual(required(writes[0]).args.idempotency_key, required(writes[1]).args.idempotency_key);
});

test("uncertain write retries only the identical frozen request", async (t) => {
  const { page, panel, calls } = await setup(t, { refusal: "uncertain" });
  await page.locator("[data-inbox-row] h3 a").click();
  await panel.getByRole("button", { name: "Edit", exact: true }).click();
  await panel.getByRole("button", { name: "Save draft", exact: true }).click();
  await panel.getByRole("button", { name: "Retry same review request", exact: true }).click();
  await panel.getByText("Saved as a draft. Nothing was sent.", { exact: true }).waitFor();
  const writes = calls.filter((c) => c.name === "edit-engine-home-draft");
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
});

for (const refusal of ["home_review_stale", "already_decided", "not_mailbox_owner"])
  test(`review safely refuses ${refusal}`, async (t) => {
    const { page, panel, calls } = await setup(t, { refusal });
    await page.locator("[data-inbox-row] h3 a").click();
    await panel
      .getByText(
        refusal === "home_review_stale"
          ? "This card changed. Your edits are kept. Review the updated card before submitting again."
          : refusal === "already_decided"
            ? "This card is already resolved. Refresh the inbox to see its current state."
            : "Sign in as the owning verified partner to review this card.",
        { exact: true },
      )
      .waitFor();
    assert.equal(await panel.getByRole("button", { name: "Edit", exact: true }).count(), 0);
    await page.keyboard.press("Escape");
    assert.equal(await panel.count(), 0);
    assert.equal(calls.filter((c) => c.name === "submit-engine-home-draft").length, 0);
  });

for (const dealId of [null, id])
  test(`a fact review card ${dealId ? "with" : "without"} a deal offers no inline review`, async (t) => {
    const { page, panel, calls } = await setup(t, { kind: "fact_review", dealId });
    await page.locator("[data-inbox-row] h3 a").click();
    await panel.getByRole("button", { name: closeItem }).waitFor();
    if (dealId) assert.equal(await panel.locator(`a[href="/deals?deal=${id}"]`).count(), 1);
    assert.equal(await panel.getByText("No linked record.", { exact: true }).count(), dealId ? 0 : 1);
    assert.equal(await panel.getByRole("button", { name: "Save review", exact: true }).count(), 0);
    assert.equal(calls.filter((c) => ["read-engine-home-draft", "resolve-fact-review"].includes(c.name)).length, 0);
  });

test("an email proposal card without Engine draft or suggestions shows unavailable fallback", async (t) => {
  const { page, calls } = await setup(t, { reference: false });
  await page.locator("[data-inbox-row] h3 a").click();
  await page.getByText("The email and draft are unavailable for this card.", { exact: true }).waitFor();
  assert.ok(await page.getByRole("link", { name: "Synthetic review", exact: true }).getAttribute("href"));
  assert.equal(calls.filter((c) => c.name === "read-engine-home-draft").length, 0);
});

test("closing a loading review rejects late detail and sends no domain command", async (t) => {
  const { page, panel, calls } = await setup(t);
  let held: Route | undefined;
  await page.route("**/mcp", (route) => {
    if (route.request().postDataJSON().params.name === "read-engine-home-draft") {
      held = route;
      return;
    }
    return route.fallback();
  });
  await page.locator("[data-inbox-row] h3 a").click();
  await panel.getByText("Loading current evidence…", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await held?.fulfill({ json: { error: "home_review_stale" } }).catch(() => {});
  assert.equal(await panel.count(), 0);
  assert.equal(
    calls.filter((c) =>
      ["edit-engine-home-draft", "dismiss-engine-home-draft", "submit-engine-home-draft"].includes(c.name),
    ).length,
    0,
  );
});

for (const writeRefusal of ["not_mailbox_owner", "already_decided"])
  test(`submitted review refuses ${writeRefusal}`, async (t) => {
    const { page, panel, calls } = await setup(t, { writeRefusal });
    await page.locator("[data-inbox-row] h3 a").click();
    await panel.getByRole("button", { name: "Edit", exact: true }).click();
    await panel.getByRole("button", { name: "Save draft", exact: true }).click();
    await panel
      .getByText(
        writeRefusal === "already_decided"
          ? "This card is already resolved. Refresh the inbox to see its current state."
          : "Sign in as the owning verified partner to review this card.",
        { exact: true },
      )
      .waitFor();
    assert.equal(calls.filter((c) => c.name === "edit-engine-home-draft").length, 1);
    assert.equal(await panel.getByRole("button", { name: "Save draft", exact: true }).count(), 0);
  });

for (const sourceUrl of ["/deals?deal=synthetic", "https://invalid.example.test/record"])
  test(`opened completable card source ${sourceUrl}`, async (t) => {
    const { page, row } = await setup(t, {
      kind: "action",
      surface: `/inbox/card/${encodeURIComponent(`next_action:${id}`)}`,
      sourceUrl,
    });
    const card = page.locator(`[data-inbox-row="${row.item_id}"]`);
    assert.equal(await card.getByRole("button", { name: "Mark done", exact: true }).count(), 1);
    if (sourceUrl.startsWith("/deals")) {
      assert.equal(await card.locator("h3 a").getAttribute("href"), sourceUrl);
    } else {
      assert.equal(await card.getByText("This link can't be opened here.", { exact: true }).count(), 1);
      assert.equal(await card.getByRole("link", { name: /^Open / }).count(), 0);
    }
  });

type FilingState = {
  filingWrites: Record<string, unknown>[];
  cardDrops: Record<string, unknown>[];
};
function filingState<S extends object>(state: S): S & FilingState {
  // The fixture value carries fields the declared type leaves out.
  return state as S & FilingState;
}
type Suggested = { suggestions: Record<string, unknown>[] };
type DraftExtras = Suggested & { reply_draft_id: string };
function setItems<S extends { items: unknown[] }>(state: S, items: object[]): void {
  state.items = items;
}

nodeTest.describe("Thread filing", () => {
  useHomeSectionsArtifact();
  for (const mixed of [false, true])
    test(`each subject keeps its decision with pending reply ${mixed}`, async (t) => {
      const { page, open, state } = await dashboard(t, 1440, "light", "America/Chicago");
      const members: Record<string, string>[] = ["Newer plan", "Older plan"].map((subject, index) => ({
        subject,
        proposal_id: uid(41 + index),
        activity_id: uid(41 - index),
        kind: "file_to_deal",
        activity_kind: "email",
        routing_revision: "0",
        display_group: "same-thread-and-deal",
      }));
      const card = {
        ...(mixed ? draftCard() : { ...mailCard, item_id: `suggestion:${uid(41)}` }),
        filing_members: members,
        suggestions: [{ ...members[0], id: required(members[0]).proposal_id }],
      };
      setItems(state, [card]);
      state.proposals = { [uid(42)]: { kind: "file_to_deal", what: null } };
      filingState(state).filingWrites = [];
      await open("/?mode=live");
      await page.locator(`[data-inbox-row="${card.item_id}"] .home-move-row`).click();
      assert.equal(await page.locator(".home-move-row").count(), 2);
      assert.match(await page.title(), /^\(1\)/);
      const older = page.getByRole("region", { name: "Older plan", exact: true });
      const picker = page.getByRole("combobox", { name: "Decision", exact: true });
      await picker.selectOption(uid(42));
      await older.waitFor();
      assert.equal(await page.getByRole("region", { name: "Newer plan", exact: true }).count(), 0);
      if (mixed) {
        await page.getByRole("button", { name: "Not a deal / Don’t file", exact: true }).click();
      } else await older.getByRole("button", { name: "Accept", exact: true }).click();
      if (mixed) {
        await page.getByRole("button", { name: "Send reply", exact: true }).waitFor();
        await picker.selectOption(uid(41));
      }
      await page.getByRole("region", { name: "Newer plan", exact: true }).waitFor();
      await page.waitForFunction(() => !document.querySelector('section[aria-label="Older plan"]'));
      assert.deepEqual(
        filingState(state).filingWrites.map(({ id, activity_id }) => [id, activity_id]),
        [[uid(42), uid(40)]],
      );
      assert.equal(required(filingState(state).filingWrites[0]).decision, mixed ? "dismiss" : "accept");
      await page.reload();
      if (mixed) await page.getByRole("combobox", { name: "Decision", exact: true }).selectOption(uid(41));
      await page.getByRole("region", { name: "Newer plan", exact: true }).waitFor();
      assert.equal(await older.count(), 0);
    });

  async function threeFilingMoves(t: TestContext) {
    const { page, open, state } = await dashboard(t, 1440, "light", "America/Chicago");
    const members = ["West plan", "North plan", "South plan"].map((subject, index) => ({
      subject,
      proposal_id: uid(51 + index),
      activity_id: uid(61 + index),
      kind: "file_to_deal",
      activity_kind: "email",
      routing_revision: "0",
      display_group: `deal-${index}`,
      deal_id: uid(71 + index),
    }));
    const card = {
      ...mailCard,
      card_id: `email:${uid(40)}`,
      item_id: `suggestion:${required(members[0]).proposal_id}`,
      source_id: required(members[0]).proposal_id,
      title: required(members[0]).subject,
      filing_members: members,
      suggestions: members.map((row) => ({ ...row, id: row.proposal_id })),
    };
    setItems(state, [card]);
    state.proposals = Object.fromEntries(
      members.map((row) => [row.proposal_id, { kind: "file_to_deal", target_name: row.subject }]),
    );
    filingState(state).filingWrites = [];
    const rows = page.locator(".home-move-row");
    return { page, open, state, card, members, rows };
  }

  test("one sender on three deals keeps three distinct filing moves", async (t) => {
    const { page, open, state, card, members, rows } = await threeFilingMoves(t);
    await open("/?mode=live");
    await rows.nth(2).waitFor();
    assert.equal(await rows.count(), 4);
    for (const { subject } of members) {
      await rows.filter({ hasText: subject }).click();
      await page.getByRole("region", { name: subject, exact: true }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Accept", exact: true }).count(), 1);
    }
    await page.getByRole("button", { name: "Drop card", exact: true }).click();
    await rows.filter({ hasText: "South plan" }).waitFor({ state: "detached" });
    assert.deepEqual(
      filingState(state).cardDrops.map(({ card_id, item_id, proposals }) => ({ card_id, item_id, proposals })),
      [
        {
          card_id: card.card_id,
          item_id: card.item_id,
          proposals: members.map((row) => ({
            id: row.proposal_id,
            activity_id: row.activity_id,
            routing_revision: "0",
          })),
        },
      ],
    );
  });

  for (const start of ["Home link", "decision picker"])
    test(`an explicit filing row overrides the ${start}`, async (t) => {
      const { page, open, state, members, rows } = await threeFilingMoves(t);
      const [west, north, south] = members.map((member) => member);
      const filing = (member: { subject: string }) => page.getByRole("region", { name: member.subject, exact: true });
      const select = (member: { subject: string }) => rows.filter({ hasText: member.subject }).click();
      if (start === "Home link") {
        await open(`/?mode=live&card=${encodeURIComponent(`suggestion:${required(north).proposal_id}`)}`);
      } else {
        await open("/?mode=live");
        await select(required(west));
        await page.getByRole("combobox", { name: "Decision" }).selectOption(required(north).proposal_id);
      }
      await expect(filing(required(north))).toBeVisible();
      await select(required(south));
      if (start === "decision picker") await select(required(west));
      const chosen = start === "Home link" ? south : west;
      await page.getByRole("button", { name: "Accept", exact: true }).click();
      await expect
        .poll(() => filingState(state).filingWrites.map(({ id, activity_id }) => [id, activity_id]))
        .toEqual([[required(chosen).proposal_id, required(chosen).activity_id]]);
    });

  for (const label of ["Skip suggestion", "Not a deal / Don’t file"])
    test(`keyboard ${label} focuses and reads the surviving review once`, async (t) => {
      const { page, open, state, members, rows } = await threeFilingMoves(t);
      const [west, north, south] = members.map((member) => member);
      await open("/?mode=live");
      await rows.filter({ hasText: required(south).subject }).click();
      const skip = page.getByRole("button", { name: label, exact: true });
      await expect(skip).toBeEnabled();
      const reads: unknown[] = [];
      page.on("request", (request) => {
        const { name, arguments: args } = request.postDataJSON()?.params ?? {};
        if (name === "read-engine-home-proposal") reads.push(args.id);
      });
      await skip.press("Enter");
      await expect(rows.filter({ hasText: required(south).subject })).toHaveCount(0);
      const review = page.getByRole("region", { name: /^Details for / });
      await expect(review.getByRole("button", { name: "Accept", exact: true })).toBeEnabled();
      assert.deepEqual(
        filingState(state).filingWrites.map(({ id, decision }) => [id, decision]),
        [[required(south).proposal_id, "dismiss"]],
      );
      assert.deepEqual(
        {
          reads: reads.sort(),
          focused: await review.evaluate((node) => node === document.activeElement),
        },
        { reads: [required(west).proposal_id, required(north).proposal_id], focused: true },
      );
    });

  test("a confirmed filing skip stays saved when the dashboard is unavailable", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light", "America/Chicago");
    setItems(state, [
      {
        ...draftCard(),
        suggestions: [
          { id: uid(41), kind: "file_to_deal", activity_kind: "email", activity_id: uid(42), routing_revision: "0" },
        ],
      },
    ]);
    filingState(state).filingWrites = [];
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      filingState(state).filingWrites.length
        ? route.fulfill({ status: 503, json: { error: "unavailable" } })
        : route.fallback(),
    );
    await page.route("**/mcp", (route) =>
      filingState(state).filingWrites.length && route.request().postDataJSON().params.name === "read-home-inbox-v5"
        ? route.fulfill({ status: 503, json: { error: "unavailable" } })
        : route.fallback(),
    );
    await open("/?mode=live");
    await page.getByRole("combobox", { name: "Decision" }).selectOption(uid(41));
    await page.getByRole("button", { name: "Not a deal / Don’t file", exact: true }).press("Enter");
    await page.getByText("Saved. Refresh unavailable.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Send reply", exact: true }).waitFor();
    assert.equal(await page.getByRole("combobox", { name: "Decision" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Check outcome", exact: true }).count(), 0);
    assert.deepEqual(
      filingState(state).filingWrites.map(({ id, decision }) => [id, decision]),
      [[uid(41), "dismiss"]],
    );
  });

  test("Home reads the next bundle again after dropping a card and keeps edits on tab return", async (t) => {
    const { page, open, state } = await dashboard(t, 1440, "light", "America/Chicago");
    // The fixture value carries fields the declared type leaves out.
    const suggestedMailCard = mailCard as typeof mailCard & Suggested;
    const first = { ...mailCard, suggestions: [required(suggestedMailCard.suggestions[0])] };
    const original = { ...required(suggestedMailCard.suggestions[1]) };
    const added = { ...original, id: uid(46), what: "Check the opening date" };
    // The fixture value carries fields the declared type leaves out.
    const draft = { ...draftCard(), suggestions: [original] } as ReturnType<typeof draftCard> & DraftExtras;
    setItems(state, [first, draft]);
    state.proposals = { [added.id]: { kind: "next_step", what: added.what } };
    filingState(state).filingWrites = [];
    await page.route("**/api/engine/home/cards/drop", (route) => {
      draft.suggestions = [original, added];
      return route.fallback();
    });
    await open("/?mode=live");
    await page.getByRole("button", { name: first.title }).click();
    await page.getByRole("button", { name: "Drop card", exact: true }).click();
    const picker = page.getByRole("combobox", { name: "Decision" });
    await picker.getByRole("option", { name: added.what }).waitFor({ state: "attached" });
    await page.getByText("1 draft + 2 suggestions", { exact: true }).waitFor();
    assert.match(await page.title(), /^\(1\)/);
    await picker.selectOption(added.id);
    const section = page.getByRole("region", { name: `Details for ${draft.title}` });
    await section
      .getByRole("region", { name: "Next step", exact: true })
      .getByText(added.what, { exact: true })
      .waitFor();
    await section.getByRole("button", { name: "Skip suggestion", exact: true }).press("Enter");
    await page.getByText("1 draft + 1 suggestion", { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.matches(".home-embedded-review"));

    await picker.selectOption(draft.reply_draft_id);
    await section.getByRole("button", { name: "Edit", exact: true }).click();
    await section.getByRole("textbox", { name: "Message", exact: true }).fill("Keep this unsaved reply.");
    setItems(state, [{ ...draft, suggestions: [] }]);
    await refreshOnReturn(page);
    await picker.waitFor({ state: "detached" });
    await page.getByText("1 draft", { exact: true }).waitFor();
    assert.equal(
      await section.getByRole("textbox", { name: "Message", exact: true }).inputValue(),
      "Keep this unsaved reply.",
    );
    assert.match(await page.title(), /^\(1\)/);
  });
});
