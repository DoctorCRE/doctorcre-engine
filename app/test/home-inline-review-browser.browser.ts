import assert from "node:assert/strict";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { TestContext } from "node:test";
import nodeTest, { after, before } from "node:test";
import { expect } from "@playwright/test";
import axe from "axe-core";
import type { Route } from "playwright";
import { buildArtifact } from "../scripts/artifact.mjs";
import { temporaryDirectory } from "../scripts/temp-directory.mjs";
import { chromium } from "./browser-harness.mjs";
import { ownedFixtureServer as fixtureServer } from "./fixture-probe.ts";
import {
  dashboard,
  draftCard,
  mailCard,
  refreshOnReturn,
  id as uid,
  useHomeSectionsArtifact,
} from "./home-sections-fixture.mjs";
import { required } from "./test-values.ts";

declare const window: Window & typeof globalThis & { axe: typeof axe };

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
type ReviewReference = {
  kind: string;
  item_id: string;
  source_version: string;
  operations: string[];
};
type ReviewRow = {
  waiting_version: number;
  waiting_on: {
    identity: { kind: string; id: string; available: boolean; display_name: string };
    reason: string;
    evidence: string[];
    version: number;
  } | null;
  item_id: string;
  source_type: string;
  source_id: string;
  source_version: string;
  source_state: string;
  title: string;
  activity_at: string;
  hold_until: string | null;
  unseen: boolean;
  disposition: string;
  snoozed_until: string | null;
  explicit_unsettle: boolean;
  section: string;
  base_version: string;
  context_label: string | null;
  due_on: string | null;
  open_url: string | null;
  kind_label: string;
  merged_source_ids: string[];
  action_id: string | null;
  action_version: number | null;
  deal_id: string | null;
  auto_settled: boolean;
  completed_at: string | null;
  review_reference?: ReviewReference | null;
};
type ReviewCall = {
  name: string;
  args: {
    source_version?: string;
    subject?: string;
    body?: string;
    idempotency_key?: string;
    to?: unknown;
    cc?: unknown;
    reason?: string;
    base_version?: number;
    completion_event_id?: string;
  };
};
type Suggestion = {
  id: string;
  kind?: string;
  activity_kind?: string;
  activity_id?: string;
  routing_revision?: string;
  what?: string;
};
type FilingMember = {
  subject: string;
  proposal_id: string;
  activity_id: string;
  kind: string;
  activity_kind: string;
  routing_revision: string;
  display_group: string;
  deal_id?: string;
};
type HomeCard = {
  item_id: string;
  title: string;
  source_version: string;
  base_version: string;
  snoozed_until: string | null;
  open_url: string | null;
  card_id?: string;
  source_id?: string;
  suggestions?: Suggestion[];
  filing_members?: FilingMember[];
  reply_draft_id?: string;
};
type FilingWrite = { id: string; activity_id: string; decision: string };
type CardDrop = {
  card_id: string;
  item_id: string;
  proposals: { id: string; activity_id: string; routing_revision: string }[];
};
type OpenedDashboard = Awaited<ReturnType<typeof dashboard>>;
type DashboardBundle = Omit<OpenedDashboard, "state"> & {
  state: Omit<OpenedDashboard["state"], "items" | "proposals"> & {
    items: HomeCard[];
    proposals?: Record<string, { kind?: string; what?: string | null; target_name?: string }>;
    filingWrites: FilingWrite[];
    cardDrops: CardDrop[];
  };
};

function cardFields(card: typeof mailCard): HomeCard {
  // Fixture Card omits suggestion, draft, and card id fields present at runtime.
  return card as HomeCard;
}

function filingDashboard(value: OpenedDashboard): DashboardBundle {
  // Fixture state omits filing writes and card drops this file assigns.
  return value as DashboardBundle;
}

// Below three columns an opened item covers the list and its close button reads Back.
const closeReview = /^(Close review|Back)$/;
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
const eventId = "00000000-0000-0000-0000-000000000002";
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
  const row: ReviewRow = {
    waiting_version: 0,
    waiting_on: null,
    item_id: "one",
    source_type: kind === "action" ? "next_action" : kind === "reply_draft" ? "email_proposal" : "fact_review",
    source_id: kind === "fact_review" ? JSON.stringify([id, "term_months"]) : id,
    source_version: "v1",
    source_state: "needs_attention",
    title: "Synthetic review",
    activity_at: "2026-11-03T12:00:00Z",
    hold_until: null,
    unseen: false,
    disposition: "inbox",
    snoozed_until: null,
    explicit_unsettle: false,
    section: "inbox",
    base_version: "opaque:1",
    context_label: null,
    due_on: null,
    open_url: null,
    kind_label: kind === "action" ? "Task" : kind === "reply_draft" ? "Reply draft" : "Fact review",
    merged_source_ids: [],
    action_id: kind === "action" ? id : null,
    action_version: kind === "action" ? 1 : null,
    deal_id: null,
    auto_settled: false,
    completed_at: null,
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
  if (reference)
    row.review_reference = {
      kind,
      item_id: row.item_id,
      source_version: row.source_version,
      operations:
        kind === "action"
          ? ["complete-one-action"]
          : kind === "reply_draft"
            ? ["edit-email-draft", "dismiss-email-proposal", "submit-email-draft"]
            : ["resolve-fact-review"],
    };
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
      review_reference: null,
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
  const calls: ReviewCall[] = [];
  await page.route("**/mcp", async (route) => {
    const { name, arguments: args } = route.request().postDataJSON().params;
    calls.push({ name, args });
    let payload: unknown = { items: [] };
    if (name === "read-home-inbox-v5")
      payload = {
        ok: true,
        schema_version: "home-inbox.v5",
        auto_settle_enabled: true,
        working_collapsed: true,
        truncated: false,
        limit: 1000,
        items: [row],
      };
    if (name === "read-home-review") {
      if (fail && fail !== "version_conflict" && fail !== "uncertain" && fail !== "after_save_change")
        payload = { error: fail };
      else if (args.source_version !== row.source_version) payload = { error: "home_review_stale" };
      else {
        const bound = { proposal_id: id, base_version: version };
        const draft = {
          subject,
          body,
          ...(missingRecipients ? {} : { to: ["demo@example.test"], cc: ["copy@example.test"] }),
        };
        payload = {
          ok: true,
          schema_version: "home-review.v1",
          reference: row.review_reference,
          detail:
            kind === "action"
              ? { title: row.title }
              : kind === "reply_draft"
                ? {
                    reply_draft: draft,
                    source: {
                      sender: "Demo sender",
                      subject: "Synthetic incoming email",
                      occurred_at: "2026-11-03T02:00:00Z",
                      evidence_quote: "Can you confirm the tour time?",
                    },
                    ...(missingRecipients
                      ? { confirm_verb: null, preview_error: "email_draft_copy_address_missing" }
                      : {}),
                  }
                : {
                    canonical_fact: null,
                    observations: [
                      {
                        id: eventId,
                        value: "60",
                        unit: "months",
                        source: {
                          document_ref: id,
                          page_start: 1,
                          page_end: 1,
                          cited_text: "Synthetic signed term is 60 months.",
                        },
                      },
                    ],
                  },
          operations:
            kind === "action"
              ? [{ verb: "complete-one-action", args: { action_id: id, base_version: version } }]
              : kind === "reply_draft"
                ? [
                    { verb: "edit-email-draft", args: bound },
                    { verb: "dismiss-email-proposal", args: bound },
                    ...(missingRecipients ? [] : [{ verb: "submit-email-draft", args: { ...bound, ...draft } }]),
                  ]
                : [
                    {
                      verb: "resolve-fact-review",
                      args: { entity_ref: id, fact_key: "term_months", base_version: 0, review_version: "r1" },
                      decisions: ["approve", "correct", "reject"],
                    },
                  ],
        };
      }
    }
    if (
      [
        "edit-email-draft",
        "dismiss-email-proposal",
        "submit-email-draft",
        "complete-one-action",
        "resolve-fact-review",
        "reopen-one-action",
      ].includes(name)
    ) {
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
        row.source_version = "v2";
        required(row.review_reference).source_version = "v2";
        payload = { error: "version_conflict" };
      } else {
        version++;
        row.source_version = `v${version}`;
        required(row.review_reference).source_version = row.source_version;
        if (name === "edit-email-draft") {
          subject = args.subject;
          body = args.body;
        } else if (name === "reopen-one-action")
          Object.assign(row, {
            completed_at: null,
            action_version: version,
            source_state: "needs_attention",
            disposition: "inbox",
            section: "inbox",
            auto_settled: false,
          });
        else
          Object.assign(row, {
            completed_at: new Date().toISOString(),
            waiting_on: null,
            waiting_version: row.waiting_version + 1,
            action_version: kind === "action" ? version : null,
            source_state: "done",
            disposition: "settled",
            section: "settled",
            auto_settled: true,
          });
        payload =
          kind === "action"
            ? {
                ok: true,
                action_id: id,
                status: name === "reopen-one-action" ? "open" : "done",
                version,
                completion_event_id: eventId,
              }
            : kind === "fact_review"
              ? {
                  ok: true,
                  schema_version: "fact-review.v1",
                  review_receipt: { entity_ref: id, fact_key: "term_months" },
                }
              : { ok: true, proposal_id: id, version };
        if (fail === "after_save_change" && name === "edit-email-draft") {
          version++;
          row.source_version = `v${version}`;
          required(row.review_reference).source_version = row.source_version;
          subject = "Updated elsewhere";
          fail = null;
        }
      }
    }
    await route.fulfill({ json: { result: { content: [{ type: "text", text: JSON.stringify(payload) }] } } });
  });
  page.setDefaultTimeout(5000);
  await page.goto(`${server.origin}${surface}?mode=live`);
  await page.locator('[data-inbox-row="one"]').waitFor();
  return {
    page,
    calls,
    row,
    panel: page.getByRole("region", { name: "Details for Synthetic review", exact: true }),
    reviseDraft(nextBody: string) {
      body = nextBody;
      row.source_version = `v${++version}`;
      required(row.review_reference).source_version = row.source_version;
    },
  };
}
const openCases: [string, SetupOptions, string?, string?][] = [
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
];
for (const [name, options, expectedLink, expectedName] of openCases)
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
      if (options.dueOn) assert.equal(await panel.getByText("Oct 1, 2026", { exact: true }).count(), 1);
    } else {
      assert.equal(await panel.getByRole("button", { name: closeItem }).count(), 1);
      assert.equal(await panel.getByText("No linked record.", { exact: true }).count(), 1);
      assert.equal(await panel.getByRole("link").count(), 0);
      assert.equal(await panel.getByText("Synthetic review", { exact: true }).count(), 1);
    }
    assert.equal(
      calls.some((call) => /^(complete|settle|snooze|edit|submit)-/.test(call.name)),
      false,
    );
    await page.keyboard.press("Escape");
    assert.equal(await panel.count(), 0);
    assert.equal(await opener.evaluate((link) => link === document.activeElement), true);
  });
test("legacy Home reload opens the newest saved reply without applying an earlier edit", async (t) => {
  const { page, panel, calls, reviseDraft } = await setup(t);
  const openReview = page.locator("[data-inbox-row] h3 a");
  const message = panel.getByRole("textbox", { name: "Message", exact: true });
  await openReview.click();
  await message.fill("Unsent legacy edit.");
  await page.keyboard.press("Escape");
  await openReview.click();
  assert.equal(await message.inputValue(), "Unsent legacy edit.");
  reviseDraft("New saved legacy reply.");
  await page.reload();
  await openReview.click();
  assert.equal(await message.inputValue(), "New saved legacy reply.");
  assert.equal(
    calls.some((call) => /^(edit|submit)-email-draft$/.test(call.name)),
    false,
  );
});

for (const width of [390, 1440])
  for (const theme of ["light", "dark"])
    test(`inline reply edits, saves and explicitly submits ${width} ${theme}`, async (t) => {
      const { page, panel, calls } = await setup(t, { width, theme });
      await page.locator("[data-inbox-row] h3 a").click();
      await panel.getByLabel("Subject", { exact: true }).waitFor();
      assert.match(
        required(await panel.textContent()),
        /Review this card.*Exact reply for review.*Their email.*Demo sender.*Nov 2.*Synthetic incoming email.*Can you confirm the tour time\?/s,
      );
      assert.equal(await panel.getByLabel("Message", { exact: true }).inputValue(), "Synthetic body");
      assert.equal(await panel.getByRole("button", { name: "Mark done", exact: true }).count(), 0);
      assert.equal(calls.filter((c) => ["edit-email-draft", "submit-email-draft"].includes(c.name)).length, 0);
      await panel.getByLabel("Subject", { exact: true }).fill("Reviewed exact subject");
      await panel.getByLabel("Message", { exact: true }).fill("Reviewed exact body");
      await panel.getByRole("button", { name: "Save draft", exact: true }).click();
      await panel.getByText("Saved as a draft. Nothing was sent.", { exact: true }).waitFor();
      assert.equal(calls.filter((c) => c.name === "submit-email-draft").length, 0);
      assert.equal(calls.filter((c) => c.name === "edit-email-draft").length, 1);
      await page.addScriptTag({ content: axe.source });
      assert.deepEqual(await panel.evaluate(async (node) => (await window.axe.run(node)).violations), []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: `test-artifacts/inline-review/reply-${width}-${theme}.png`, fullPage: true });
      await panel.getByRole("button", { name: "Submit reply for sending", exact: true }).click();
      await panel
        .getByText("Reply submitted to the existing sender. Delivery is not yet confirmed.", { exact: true })
        .waitFor();
      const writes = calls.filter((c) => c.name === "submit-email-draft");
      assert.equal(writes.length, 1);
      assert.deepEqual(required(writes[0]).args.to, ["demo@example.test"]);
      assert.deepEqual(required(writes[0]).args.cc, ["copy@example.test"]);
      assert.equal(required(writes[0]).args.subject, "Reviewed exact subject");
      assert.equal(required(writes[0]).args.body, "Reviewed exact body");
      assert.equal(page.url().includes("/inbox"), false);
      await panel.getByRole("button", { name: closeReview }).click();
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Inbox cards");
    });
test("conflict keeps text and reload binds a fresh version before another deliberate save", async (t) => {
  const { page, panel, calls } = await setup(t, { refusal: "version_conflict" });
  await page.locator("[data-inbox-row] h3 a").click();
  await panel.getByLabel("Message", { exact: true }).fill("Keep my local edits");
  await panel.getByRole("button", { name: "Save draft", exact: true }).click();
  await panel.getByRole("button", { name: "Review updated card", exact: true }).click();
  await panel
    .getByText(
      "Updated evidence loaded. Your edits are kept. Review the evidence and recipients before submitting again.",
      { exact: true },
    )
    .waitFor();
  assert.equal(await panel.getByLabel("Message", { exact: true }).inputValue(), "Keep my local edits");
  assert.equal(calls.filter((c) => c.name === "edit-email-draft").length, 1);
  await panel.getByRole("button", { name: "Save draft", exact: true }).click();
  await panel.getByText("Saved as a draft. Nothing was sent.", { exact: true }).waitFor();
  const writes = calls.filter((c) => c.name === "edit-email-draft");
  assert.equal(required(writes[1]).args.base_version, 2);
  assert.notEqual(required(writes[0]).args.idempotency_key, required(writes[1]).args.idempotency_key);
});
test("uncertain write retries only the identical frozen request", async (t) => {
  const { page, panel, calls } = await setup(t, { refusal: "uncertain" });
  await page.locator("[data-inbox-row] h3 a").click();
  await panel.getByRole("button", { name: "Save draft", exact: true }).click();
  await panel.getByRole("button", { name: "Retry same review request", exact: true }).click();
  await panel.getByText("Saved as a draft. Nothing was sent.", { exact: true }).waitFor();
  const writes = calls.filter((c) => c.name === "edit-email-draft");
  assert.equal(writes.length, 2);
  assert.deepEqual(required(writes[0]), required(writes[1]));
});
for (const refusal of [
  "home_review_stale",
  "home_review_resolved",
  "home_review_unsupported",
  "human_only_verb_requires_verified_partner",
])
  test(`review safely refuses ${refusal}`, async (t) => {
    const { page, panel, calls } = await setup(t, { refusal });
    await page.locator("[data-inbox-row] h3 a").click();
    await panel
      .getByText(
        refusal === "home_review_stale"
          ? "This card changed. Your edits are kept. Review the updated card before submitting again."
          : refusal === "home_review_resolved"
            ? "This card is already resolved. Refresh the inbox to see its current state."
            : refusal === "human_only_verb_requires_verified_partner"
              ? "Sign in as the owning verified partner to review this card."
              : "This card cannot be reviewed here. Open its source record.",
        { exact: true },
      )
      .waitFor();
    assert.equal(await panel.getByRole("button", { name: "Save draft", exact: true }).count(), 0);
    await page.keyboard.press("Escape");
    assert.equal(await panel.count(), 0);
    assert.equal(calls.filter((c) => c.name === "submit-email-draft").length, 0);
  });
test("task review completes one canonical action and retains Undo receipt", async (t) => {
  const { page, panel, calls } = await setup(t, { kind: "action" });
  await page.locator("[data-inbox-row] h3 a").click();
  await panel.getByRole("button", { name: "Mark done", exact: true }).click();
  await panel.getByText("This card is confirmed. Its current state is shown in your inbox.", { exact: true }).waitFor();
  await panel.getByRole("button", { name: closeItem }).click();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByText("Undone.", { exact: false }).waitFor();
  assert.equal(calls.filter((c) => c.name === "complete-one-action").length, 1);
  assert.equal(required(calls.find((c) => c.name === "reopen-one-action")).args.completion_event_id, eventId);
});
for (const dealId of [null, id])
  test(`a fact review card ${dealId ? "with" : "without"} a deal offers no inline review, whose old save is gone`, async (t) => {
    const { page, panel, calls } = await setup(t, { kind: "fact_review", dealId });
    await page.locator("[data-inbox-row] h3 a").click();
    await panel.getByRole("button", { name: closeItem }).waitFor();
    if (dealId) assert.equal(await panel.locator(`a[href="/deals?deal=${id}"]`).count(), 1);
    assert.equal(await panel.getByText("No linked record.", { exact: true }).count(), dealId ? 0 : 1);
    assert.equal(await panel.getByText("Review this card", { exact: true }).count(), 0);
    assert.equal(await panel.getByRole("button", { name: "Save review", exact: true }).count(), 0);
    assert.equal(calls.filter((c) => ["read-home-review", "resolve-fact-review"].includes(c.name)).length, 0);
  });
test("older producer without references keeps a navigable card", async (t) => {
  const { page, calls } = await setup(t, { reference: false });
  await page.locator("[data-inbox-row] h3 a").click();
  await page.getByText("The email and draft are unavailable for this card.", { exact: true }).waitFor();
  assert.ok(await page.getByRole("link", { name: "Synthetic review", exact: true }).getAttribute("href"));
  assert.equal(calls.filter((c) => c.name === "read-home-review").length, 0);
});
test("keyboard review and rapid repeated activation make one deliberate write", async (t) => {
  const { page, panel, calls } = await setup(t);
  const opener = page.locator("[data-inbox-row] h3 a");
  await opener.focus();
  await page.keyboard.press("Enter");
  const save = panel.getByRole("button", { name: "Save draft", exact: true });
  await save.evaluate((button) => {
    if (!(button instanceof HTMLElement)) throw Error("Expected an HTML element for review save");
    button.click();
    button.click();
  });
  await panel.getByText("Saved as a draft. Nothing was sent.", { exact: true }).waitFor();
  assert.equal(calls.filter((c) => c.name === "edit-email-draft").length, 1);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.matches("[data-inbox-row] h3 a"));
});
test("closing a loading review rejects late detail and sends no domain command", async (t) => {
  const { page, panel, calls } = await setup(t);
  let held: Route | undefined;
  await page.route("**/mcp", (route) => {
    if (route.request().postDataJSON().params.name === "read-home-review") {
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
    calls.filter((c) => ["edit-email-draft", "dismiss-email-proposal", "submit-email-draft"].includes(c.name)).length,
    0,
  );
});

test("a newer draft after the save receipt requires explicit review and preserves local text", async (t) => {
  const { page, panel, calls } = await setup(t, { refusal: "after_save_change" });
  await page.locator("[data-inbox-row] h3 a").click();
  await panel.getByLabel("Message", { exact: true }).fill("Keep the reviewed local body");
  await panel.getByRole("button", { name: "Save draft", exact: true }).click();
  await panel.getByRole("button", { name: "Review updated card", exact: true }).click();
  await panel
    .getByText(
      "Updated evidence loaded. Your edits are kept. Review the evidence and recipients before submitting again.",
      { exact: true },
    )
    .waitFor();
  await panel.getByText("Current saved reply", { exact: true }).click();
  await panel.getByText("Updated elsewhere", { exact: true }).waitFor();
  assert.equal(await panel.getByLabel("Message", { exact: true }).inputValue(), "Keep the reviewed local body");
  assert.equal(calls.filter((c) => c.name === "edit-email-draft").length, 1);
});

for (const initialBody of ["Synthetic body", ""])
  test(`decline ignores invalid content with initial body ${initialBody ? "present" : "empty"}`, async (t) => {
    const { page, panel, calls } = await setup(t, { width: 390, initialBody });
    await page.locator("[data-inbox-row] h3 a").click();
    await panel.getByLabel("Message", { exact: true }).fill("");
    await panel.getByLabel("Subject", { exact: true }).fill("");
    await panel.getByLabel("Reason for declining", { exact: true }).fill("Decline this synthetic draft");
    await panel.getByRole("button", { name: "Decline draft", exact: true }).click();
    await panel
      .getByText("This card is confirmed. Its current state is shown in your inbox.", { exact: true })
      .waitFor();
    const writes = calls.filter((c) => c.name === "dismiss-email-proposal");
    assert.equal(writes.length, 1);
    assert.equal(required(writes[0]).args.reason, "Decline this synthetic draft");
    assert.equal(calls.filter((c) => ["edit-email-draft", "submit-email-draft"].includes(c.name)).length, 0);
  });
for (const action of ["Save draft", "Decline draft"])
  test(`unavailable send recipients preserve ${action}`, async (t) => {
    const { page, panel, calls } = await setup(t, { width: 390, missingRecipients: true });
    await page.locator("[data-inbox-row] h3 a").click();
    await panel.getByText("Sending unavailable: email_draft_copy_address_missing", { exact: true }).waitFor();
    assert.equal(await panel.getByRole("button", { name: "Submit reply for sending", exact: true }).count(), 0);
    assert.equal(await panel.getByRole("button", { name: "Save draft", exact: true }).count(), 1);
    assert.equal(await panel.getByRole("button", { name: "Decline draft", exact: true }).count(), 1);
    await panel.getByLabel("Message", { exact: true }).fill("Reviewed without recipients");
    await panel.getByLabel("Reason for declining", { exact: true }).fill("No reply needed");
    await panel.getByRole("button", { name: action, exact: true }).click();
    await panel
      .getByText(
        action === "Save draft"
          ? "Saved as a draft. Nothing was sent."
          : "This card is confirmed. Its current state is shown in your inbox.",
        { exact: true },
      )
      .waitFor();
    const writes = calls.filter((c) =>
      ["edit-email-draft", "dismiss-email-proposal", "submit-email-draft"].includes(c.name),
    );
    assert.equal(writes.length, 1);
    assert.equal(required(writes[0]).name, action === "Save draft" ? "edit-email-draft" : "dismiss-email-proposal");
    assert.equal("to" in required(writes[0]).args || "cc" in required(writes[0]).args, false);
  });
for (const writeRefusal of ["human_only_verb_requires_verified_partner", "home_review_resolved"])
  test(`submitted review refuses ${writeRefusal}`, async (t) => {
    const { page, panel, calls } = await setup(t, { writeRefusal });
    await page.locator("[data-inbox-row] h3 a").click();
    await panel.getByRole("button", { name: "Save draft", exact: true }).click();
    await panel
      .getByText(
        writeRefusal === "home_review_resolved"
          ? "This card is already resolved. Refresh the inbox to see its current state."
          : "Sign in as the owning verified partner to review this card.",
        { exact: true },
      )
      .waitFor();
    assert.equal(calls.filter((c) => c.name === "edit-email-draft").length, 1);
    assert.equal(await panel.getByRole("button", { name: "Save draft", exact: true }).count(), 0);
  });
test("Escape closes unsaved edits without a write and returns focus", async (t) => {
  const { page, panel, calls } = await setup(t);
  await page.locator("[data-inbox-row] h3 a").click();
  await panel.getByLabel("Message", { exact: true }).fill("Unsaved local changes");
  await page.keyboard.press("Escape");
  assert.equal(await panel.count(), 0);
  await page.waitForFunction(() => document.activeElement?.matches("[data-inbox-row] h3 a"));
  assert.equal(
    calls.filter((c) => ["edit-email-draft", "dismiss-email-proposal", "submit-email-draft"].includes(c.name)).length,
    0,
  );
});
test("save and send still require valid reply content", async (t) => {
  const { page, panel, calls } = await setup(t);
  await page.locator("[data-inbox-row] h3 a").click();
  for (const field of ["Message", "Subject"]) {
    await panel.getByLabel(field, { exact: true }).fill("");
    for (const name of ["Save draft", "Submit reply for sending"])
      await panel.getByRole("button", { name, exact: true }).click();
    assert.equal(calls.filter((c) => ["edit-email-draft", "submit-email-draft"].includes(c.name)).length, 0);
    await panel.getByLabel(field, { exact: true }).fill("Reviewed content");
  }
});

test("decline requires a nonblank reason even when content is empty", async (t) => {
  const { page, panel, calls } = await setup(t, { initialBody: "" });
  await page.locator("[data-inbox-row] h3 a").click();
  await panel.getByLabel("Reason for declining", { exact: true }).fill("   ");
  await panel.getByRole("button", { name: "Decline draft", exact: true }).click();
  await panel.getByText("Give a reason before declining this draft.", { exact: true }).waitFor();
  assert.equal(calls.filter((c) => c.name === "dismiss-email-proposal").length, 0);
});

for (const width of [390, 1440])
  for (const surface of ["/", "/inbox", "/inbox/card/one"]) {
    const finishCases: [string, string | null, string, string | null][] = [
      ["action", null, "needs_attention", null],
      ["action", "capture_post_call_action", "needs_attention", null],
      ["reply_draft", null, "needs_attention", null],
      ["reply_draft", "email_proposal", "failed", null],
      ["action", "notification", "needs_attention", "/notifications?watch=synthetic"],
      ["action", "notification", "needs_attention", "/deals?deal=synthetic"],
      ["action", "notification", "needs_attention", null],
      ["action", "capture_session", "needs_attention", "/deals?deal=synthetic"],
      ["action", "capture_session", "needs_attention", null],
      ["action", "capture_session", "working", null],
      ["fact_review", null, "needs_attention", null],
    ];
    for (const [kind, sourceType, sourceState, sourceUrl] of finishCases)
      test(`card finish control ${width} ${surface} ${sourceType || kind} ${sourceState} ${sourceUrl || "unlinked"}`, async (t) => {
        const { page, panel, row } = await setup(t, {
          width,
          surface,
          kind,
          sourceType,
          sourceState,
          sourceUrl,
          waitingPerson: true,
        });
        const card = page.locator('[data-inbox-row="one"]');
        const home = surface === "/";
        const opener = home ? card.locator("h3 a") : card.getByRole("button", { name: "Open", exact: true });
        const finish = row.action_id && sourceState === "needs_attention" ? "Mark done" : home ? null : "Open";
        if (home)
          assert.equal(
            await card.getByRole("button", { name: finish ?? "Review", exact: true }).count(),
            finish ? 1 : 0,
          );
        else
          assert.match(
            required(await card.getByRole("button", { name: required(finish), exact: true }).getAttribute("class")),
            /\binbox-primary\b/,
          );
        assert.equal(await opener.count(), 1);
        assert.equal(
          await card.getByRole("button", { name: "Hide from inbox", exact: true }).count(),
          sourceState === "working" || surface === "/" ? 0 : 1,
        );
        if (sourceState === "failed") {
          assert.equal(
            await card
              .getByText(
                home
                  ? /Didn't go through/
                  : "This reply didn't send. Send it from your email, then press Hide from inbox.",
                { exact: !home },
              )
              .count(),
            1,
          );
        }
        assert.equal(
          await card
            .getByText(/Work is in progress|Review card|Waiting on|Set waiting person|Correct waiting person/)
            .count(),
          0,
        );
        await page.screenshot({
          path: `test-artifacts/inline-review/finish-${width}-${surface === "/" ? "home" : surface === "/inbox" ? "inbox" : "opened"}-${sourceType || kind}-${sourceState}${sourceUrl ? `-linked-${sourceUrl.split(/[/?]/)[1]}` : ""}.png`,
          fullPage: true,
        });
        await card.screenshot({
          path: `test-artifacts/inline-review/card-finish-${width}-${surface === "/" ? "home" : surface === "/inbox" ? "inbox" : "opened"}-${sourceType || kind}-${sourceState}${sourceUrl ? `-linked-${sourceUrl.split(/[/?]/)[1]}` : ""}.png`,
        });
        if (kind === "reply_draft" && sourceState === "needs_attention") {
          await opener.click();
          await panel.getByRole("button", { name: "Submit reply for sending", exact: true }).waitFor();
          assert.equal(await panel.getByRole("button", { name: "Decline draft", exact: true }).count(), 1);
        }
      });
  }

for (const sourceUrl of ["/deals?deal=synthetic", "https://invalid.example.test/record"])
  test(`opened completable card source ${sourceUrl}`, async (t) => {
    const { page } = await setup(t, { kind: "action", surface: "/inbox/card/one", sourceUrl });
    const card = page.locator('[data-inbox-row="one"]');
    assert.equal(await card.getByRole("button", { name: "Mark done", exact: true }).count(), 1);
    if (sourceUrl.startsWith("/deals")) {
      assert.equal(await card.getByRole("link", { name: "Open deal", exact: true }).getAttribute("href"), sourceUrl);
      assert.equal(await card.getByRole("link", { name: /^Open / }).count(), 1);
    } else {
      assert.equal(await card.getByText("This link can't be opened here.", { exact: true }).count(), 1);
      assert.equal(await card.getByRole("link", { name: /^Open / }).count(), 0);
    }
  });

nodeTest.describe("Thread filing", () => {
  useHomeSectionsArtifact();
  for (const mixed of [false, true])
    test(`each subject keeps its decision with pending reply ${mixed}`, async (t) => {
      const { page, open, state } = await filingDashboard(await dashboard(t, 1440, "light", "America/Chicago"));
      const members: FilingMember[] = ["Newer plan", "Older plan"].map((subject, index) => ({
        subject,
        proposal_id: uid(41 + index),
        activity_id: uid(41 - index),
        kind: "file_to_deal",
        activity_kind: "email",
        routing_revision: "0",
        display_group: "same-thread-and-deal",
      }));
      const firstMember = required(members[0]);
      const card = {
        ...(mixed ? cardFields(draftCard()) : { ...cardFields(mailCard), item_id: `suggestion:${uid(41)}` }),
        filing_members: members,
        suggestions: [{ ...firstMember, id: firstMember.proposal_id }],
      };
      state.items = [card];
      state.proposals = { [uid(42)]: { kind: "file_to_deal", what: null } };
      state.filingWrites = [];
      await open("/?mode=live");
      await page.locator(`[data-inbox-row="${card.item_id}"] .home-move-row`).click();
      assert.equal(await page.locator(".home-move-row").count(), 2);
      assert.match(await page.title(), mixed ? /^\(3\)/ : /^\(2\)/);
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
        state.filingWrites.map(({ id, activity_id }): [string, string] => [id, activity_id]),
        [[uid(42), uid(40)]],
      );
      assert.equal(required(state.filingWrites[0]).decision, mixed ? "dismiss" : "accept");
      await page.reload();
      if (mixed) await page.getByRole("combobox", { name: "Decision", exact: true }).selectOption(uid(41));
      await page.getByRole("region", { name: "Newer plan", exact: true }).waitFor();
      assert.equal(await older.count(), 0);
    });

  async function threeFilingMoves(t: TestContext) {
    const { page, open, state } = await filingDashboard(await dashboard(t, 1440, "light", "America/Chicago"));
    const members: FilingMember[] = ["West plan", "North plan", "South plan"].map((subject, index) => ({
      subject,
      proposal_id: uid(51 + index),
      activity_id: uid(61 + index),
      kind: "file_to_deal",
      activity_kind: "email",
      routing_revision: "0",
      display_group: `deal-${index}`,
      deal_id: uid(71 + index),
    }));
    const lead = required(members[0]);
    const card = {
      ...cardFields(mailCard),
      card_id: `email:${uid(40)}`,
      item_id: `suggestion:${lead.proposal_id}`,
      source_id: lead.proposal_id,
      title: lead.subject,
      filing_members: members,
      suggestions: members.map((row) => ({ ...row, id: row.proposal_id })),
    };
    state.items = [card];
    state.proposals = Object.fromEntries(
      members.map((row) => [row.proposal_id, { kind: "file_to_deal", target_name: row.subject }]),
    );
    state.filingWrites = [];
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
      state.cardDrops.map(({ card_id, item_id, proposals }) => ({ card_id, item_id, proposals })),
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
      const west = required(members[0]);
      const north = required(members[1]);
      const south = required(members[2]);
      const filing = (member: FilingMember) => page.getByRole("region", { name: member.subject, exact: true });
      const select = (member: FilingMember) => rows.filter({ hasText: member.subject }).click();
      if (start === "Home link") {
        await open(`/?mode=live&card=${encodeURIComponent(`suggestion:${north.proposal_id}`)}`);
      } else {
        await open("/?mode=live");
        await select(west);
        await page.getByRole("combobox", { name: "Decision" }).selectOption(north.proposal_id);
      }
      await expect(filing(north)).toBeVisible();
      await select(south);
      if (start === "decision picker") await select(west);
      const chosen = start === "Home link" ? south : west;
      await page.getByRole("button", { name: "Accept", exact: true }).click();
      await expect
        .poll(() => state.filingWrites.map(({ id, activity_id }) => [id, activity_id]))
        .toEqual([[chosen.proposal_id, chosen.activity_id]]);
    });

  for (const label of ["Skip suggestion", "Not a deal / Don’t file"])
    test(`keyboard ${label} focuses and reads the surviving review once`, async (t) => {
      const { page, open, state, members, rows } = await threeFilingMoves(t);
      const west = required(members[0]);
      const north = required(members[1]);
      const south = required(members[2]);
      await open("/?mode=live");
      await rows.filter({ hasText: south.subject }).click();
      const skip = page.getByRole("button", { name: label, exact: true });
      await expect(skip).toBeEnabled();
      const reads: string[] = [];
      page.on("request", (request) => {
        const { name, arguments: args } = request.postDataJSON()?.params ?? {};
        if (name === "read-engine-home-proposal") reads.push(args.id);
      });
      await skip.press("Enter");
      await expect(rows.filter({ hasText: south.subject })).toHaveCount(0);
      const review = page.getByRole("region", { name: /^Details for / });
      await expect(review.getByRole("button", { name: "Accept", exact: true })).toBeEnabled();
      assert.deepEqual(
        state.filingWrites.map(({ id, decision }) => [id, decision]),
        [[south.proposal_id, "dismiss"]],
      );
      assert.deepEqual(
        {
          reads: reads.sort(),
          focused: await review.evaluate((node) => node === document.activeElement),
        },
        { reads: [west.proposal_id, north.proposal_id], focused: true },
      );
    });

  test("a confirmed filing skip stays saved when the dashboard is unavailable", async (t) => {
    const { page, open, state } = await filingDashboard(await dashboard(t, 1440, "light", "America/Chicago"));
    state.items = [
      {
        ...cardFields(draftCard()),
        suggestions: [
          { id: uid(41), kind: "file_to_deal", activity_kind: "email", activity_id: uid(42), routing_revision: "0" },
        ],
      },
    ];
    state.filingWrites = [];
    await page.route("**/api/engine/home/inbox?view=dashboard&contract=home-inbox.v6", (route) =>
      state.filingWrites.length ? route.fulfill({ status: 503, json: { error: "unavailable" } }) : route.fallback(),
    );
    await page.route("**/mcp", (route) =>
      state.filingWrites.length && route.request().postDataJSON().params.name === "read-home-inbox-v5"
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
      state.filingWrites.map(({ id, decision }) => [id, decision]),
      [[uid(41), "dismiss"]],
    );
  });

  test("Home reads the next bundle again after dropping a card and keeps edits on tab return", async (t) => {
    const { page, open, state } = await filingDashboard(await dashboard(t, 1440, "light", "America/Chicago"));
    const filedMail = cardFields(mailCard);
    const filedSuggestions = required(filedMail.suggestions);
    const first = { ...filedMail, suggestions: [required(filedSuggestions[0])] };
    const original = { ...required(filedSuggestions[1]) };
    const added = { ...original, id: uid(46), what: "Check the opening date" };
    const draft = { ...cardFields(draftCard()), suggestions: [original] };
    state.items = [first, draft];
    state.proposals = { [added.id]: { kind: "next_step", what: added.what } };
    state.filingWrites = [];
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
    assert.match(await page.title(), /^\(3\)/);
    await picker.selectOption(added.id);
    const section = page.getByRole("region", { name: `Details for ${draft.title}` });
    await section
      .getByRole("region", { name: "Next step", exact: true })
      .getByText(added.what, { exact: true })
      .waitFor();
    await section.getByRole("button", { name: "Skip suggestion", exact: true }).press("Enter");
    await page.getByText("1 draft + 1 suggestion", { exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.matches(".home-embedded-review"));

    await picker.selectOption(required(draft.reply_draft_id));
    await section.getByRole("button", { name: "Edit", exact: true }).click();
    await section.getByRole("textbox", { name: "Message", exact: true }).fill("Keep this unsaved reply.");
    state.items = [{ ...draft, suggestions: [] }];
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
