import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect, type Locator } from "@playwright/test";
import { zipSync } from "fflate";
import { animationsSettled, pausedClock } from "./browser-harness.mjs";
import {
  answeredTurn,
  confirmationPath,
  conversation,
  created_at,
  deal,
  detailPath,
  docChatFixture,
  docSocket,
  editedChatId,
  editedTurnId,
  id,
  otherId,
  question,
  savedId,
} from "./doc-chat-fixture.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.mjs";
import { detail, emptyQuietFollowUps, lead, workspace } from "./leads-workspace-fixture.mjs";

async function filingReviewFixture(t: TestContext, grouped = false, legacy = false) {
  const proposalId = "00000000-0000-4000-8000-000000000011";
  const activityId = "00000000-0000-4000-8000-000000000012";
  const displayId = "00000000-0000-4000-8000-000000000013";
  const reviewKey = `suggestion:${proposalId}`;
  const siblingId = "00000000-0000-4000-8000-000000000014";
  const reads: string[] = [];
  const decisions: unknown[] = [];
  const previews: unknown[] = [];
  const deal = { id, name: "Example Clinic" };
  const hint = "This deal's client isn't linked to this email. Explain why it belongs on this deal.";
  const reviewPath = `/inbox/card/${encodeURIComponent(reviewKey)}`;
  const advice = "The east suite deal looks like the best match.";
  const context = { kind: "email", id: activityId };
  const asks: unknown[] = [];
  const writes: unknown[] = [];
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [], next_before: null });
      case "/api/engine/doc/turns": {
        const ask = await request.json();
        asks.push(ask.context);
        return Response.json({
          conversation_id: id,
          turn: {
            ...answeredTurn,
            question: ask.question,
            idempotency_key: ask.idempotency_key,
            context,
            answer: { kind: "answer", text: advice, sources: [], proposal: null },
          },
        });
      }
      default:
        if (request.method !== "GET") writes.push(request.url);
        return new Response(null, { status: 404 });
    }
  });
  const app = "https://app.doctorcre.com";
  await page.route(`${app}/**`, async (route) => {
    await route.fulfill({ response: await route.fetch({ url: route.request().url().replace(app, origin) }) });
  });
  await page.route("**/mcp", async (route) => {
    const {
      id: rpcId,
      params: { name, arguments: args },
    } = route.request().postDataJSON();
    let payload = {};
    if (name === "read-engine-home-card") {
      assert.equal(args.item_id, reviewKey);
      payload = {
        item_id: grouped ? `suggestion:${siblingId}` : reviewKey,
        ...(grouped && { requested_item_id: reviewKey }),
        source_type: "email_proposal",
        source_id: grouped ? siblingId : proposalId,
        source_version: "1",
        source_state: "needs_attention",
        title: "Review where to file this email",
        base_version: "1:0:inbox",
        activity_at: created_at,
        section: "inbox",
        disposition: "inbox",
        unseen: false,
        snoozed_until: null,
        hold_until: null,
        kind_label: "Suggestion",
        waiting_version: 0,
        waiting_on: null,
        merged_source_ids: [],
        suggestions: [
          {
            id: grouped ? siblingId : proposalId,
            activity_id: grouped ? displayId : activityId,
            activity_kind: "email",
            kind: legacy ? "file_to_deal" : "possible_new_deal",
          },
        ],
        context_label: null,
        due_on: null,
        open_url: null,
        deal_id: null,
        action_id: null,
        action_version: null,
        completed_at: null,
      };
    } else if (name === "deal-room-board") {
      payload = { deals: [deal] };
    } else if (name === "read-engine-home-proposal" && args.deal_id) {
      previews.push(args);
      payload = { reason_required: true, hint };
    } else if (name === "read-engine-home-proposal") {
      reads.push(args.id);
      assert.ok(args.id === proposalId || (grouped && args.id === siblingId));
      payload = {
        proposal_id: args.id,
        kind: legacy ? "file_to_deal" : "possible_new_deal",
        ...(legacy && { deal_id: deal.id, target_name: deal.name }),
        evidence: "Synthetic filing evidence",
        filing_choices: [
          { kind: "deal", label: "Choose deal" },
          ...(!legacy ? [{ kind: "vendor", label: "Choose vendor" }] : []),
        ],
        source_activity: { kind: "email", id: displayId, subject: "Suite plans" },
        thread: [
          { activity_id: id, happened_at: created_at, body: "The first message." },
          { activity_id: displayId, happened_at: "2026-01-02T00:00:00Z", body: "The message under review." },
          { activity_id: proposalId, happened_at: "2026-01-03T00:00:00Z", body: "The newest message." },
        ],
      };
    } else if (name === "decide-engine-home-proposal") {
      decisions.push(args);
      payload = { proposal_id: args.id, status: args.decision === "dismiss" ? "dismissed" : "accepted" };
    } else if (name.startsWith("decide-") || name.startsWith("set-")) writes.push(name);
    await route.fulfill({
      json: { jsonrpc: "2.0", id: rpcId, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
    });
  });
  const openReview = () => page.goto(app + reviewPath);
  await openReview();
  const filing = page.getByRole("region", { name: "File this email", exact: true });
  const askDoc = filing.getByRole("link", { name: "Ask Doc", exact: true });
  return {
    page,
    openReview,
    filing,
    askDoc,
    asks,
    writes,
    context,
    advice,
    reads,
    proposalId,
    decisions,
    previews,
    deal,
    hint,
  };
}

test("Home opens a new reply about the exact email under review", async (t) => {
  const { page, filing, asks, writes, context } = await filingReviewFixture(t);
  await filing.getByRole("link", { name: "Draft a reply with Doc" }).click({ timeout: 5000 });
  await expect(page.getByLabel("Question for Doc")).toHaveValue("Draft a reply to this email.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect.poll(() => asks).toEqual([{ ...context, workflow: "email_reply" }]);
  assert.deepEqual(writes, []);
});

test("Ask Doc advises on the filing's originating email without deciding the review", async (t) => {
  const { page, openReview, filing, askDoc, asks, writes, context, advice, proposalId } = await filingReviewFixture(t);
  await expect(page.getByRole("region", { name: "Email thread" }).locator("article")).toHaveCount(3);
  await expect(askDoc).toHaveCount(1);
  await askDoc.click();
  await expect(page.getByLabel("Question for Doc")).toHaveValue("Where should I file this email?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(advice)).toBeVisible();
  assert.deepEqual(asks, [{ ...context, workflow: "email_filing", proposal_id: proposalId }]);
  assert.deepEqual(writes, []);
  await openReview();
  await expect(filing.getByRole("button", { name: "Choose deal" })).toBeVisible();
  await expect(filing.getByRole("button", { name: "Drop", exact: true })).toBeVisible();
  await expect(filing.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
});

test("A linked filing hidden in a grouped Home row opens the requested proposal", async (t) => {
  const { page, filing, reads, proposalId, decisions } = await filingReviewFixture(t, true);
  await expect(filing.getByRole("button", { name: "Choose deal" })).toBeVisible();
  assert.deepEqual(reads, [proposalId]);
  await filing.getByRole("button", { name: "Drop", exact: true }).click();
  const prompt = page.getByRole("dialog", { name: "Drop with a reason" });
  await prompt.getByLabel("Reason for dropping").fill("Already filed with the plan.");
  await prompt.getByRole("button", { name: "Drop", exact: true }).click();
  await expect
    .poll(() => decisions)
    .toEqual([
      {
        id: proposalId,
        decision: "dismiss",
        reason: "Already filed with the plan.",
        idempotency_key: expect.any(String),
      },
    ]);
});

test("An exact legacy filing in Home requires a reason before accepting", async (t) => {
  const { filing, previews, decisions, deal, hint, proposalId } = await filingReviewFixture(t, false, true);
  await filing.getByRole("button", { name: "Choose deal" }).click();
  await filing.getByRole("combobox", { name: "Selected deal" }).selectOption({ label: deal.name });
  await expect(filing.getByText(hint)).toBeVisible();
  const file = filing.getByRole("button", { name: "File email" });
  await expect(file).toBeDisabled();
  assert.deepEqual(previews, [{ id: proposalId, deal_id: deal.id }]);
  assert.deepEqual(decisions, []);
  const reason = "The sender confirmed this is the right deal.";
  await filing.getByRole("textbox", { name: "Reason for filing" }).fill(reason);
  await file.click();
  await expect(filing).toHaveCount(0);
  assert.partialDeepStrictEqual(decisions, [{ id: proposalId, decision: "accept", deal_id: deal.id, reason }]);
});

test("An email without a pending filing shows the authorized source without inventing a link", async (t) => {
  const source = {
    ref: { kind: "email", id },
    label: "Sample update",
    href: "",
    happened_at: "2026-03-02T16:00:00Z",
    filing_state: "dismissed",
  };
  const { page, origin } = await docChatFixture(t, (request) =>
    new URL(request.url).pathname === "/api/engine/doc/conversations"
      ? Response.json({ conversations: [conversation], next_before: null })
      : Response.json({
          conversation,
          turns: [
            {
              ...answeredTurn,
              idempotency_key: id,
              answer: {
                kind: "answer",
                text: "This email has no filing to review.",
                sources: [source],
                proposal: null,
              },
            },
          ],
        }),
  );
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const sources = page.getByRole("list", { name: "Sources" });
  await expect(sources.getByText("Sample update · Mar 2, 2026 · Filing dismissed")).toBeVisible();
  await expect(sources.getByRole("link")).toHaveCount(0);
});

test("Reopening Ask Doc from a filing review keeps the unsent question", async (t) => {
  const { page, openReview, askDoc, asks } = await filingReviewFixture(t);
  const composer = page.getByLabel("Question for Doc");
  const unsent = "Could this belong to the example vendor instead?";
  await askDoc.click();
  await expect(composer).toHaveValue("Where should I file this email?");
  await composer.fill(unsent);
  await openReview();
  await askDoc.click();
  await expect(composer).toHaveValue(unsent);
  assert.deepEqual(asks, []);
});

const draftHref = `/inbox/card/${encodeURIComponent(`reply_draft:${savedId}`)}`;

const knowledgeHref = `/knowledge?item=${savedId}&version=2`;
const knowledgeProposal = {
  kind: "knowledge_draft",
  knowledge_kind: "company_rule",
  revision: { title: "Example guidance", notes: "Example notes", amount: 10 },
  scopes: [{ concept: "example_concept", deal_kind: "example_deal" }],
  topics: ["example_topic"],
  sources: [{ locator: "Synthetic source" }],
  gate_on: ["advisory"],
  concept_links: [],
  supersedes_item_ids: [id],
};

async function knowledgeDraftFixture(
  t: TestContext,
  {
    lesson = false,
    liveRefresh = false,
    refuse,
    settleOnRefusal = false,
  }: {
    lesson?: boolean;
    liveRefresh?: boolean;
    refuse?: () => Response | Promise<Response>;
    settleOnRefusal?: boolean;
  } = {},
) {
  const proposal = lesson
    ? { ...knowledgeProposal, knowledge_kind: "lesson", gate_on: [], supersedes_item_ids: [] }
    : knowledgeProposal;
  const turn = {
    ...answeredTurn,
    idempotency_key: answeredTurn.id,
    answer: { ...answeredTurn.answer, proposal },
  };
  const writes: { idempotency_key: string; action: string; edits?: unknown }[] = [];
  const requestBodies: string[] = [];
  let published = !liveRefresh;
  let receipt: object | null = null;
  const { page, origin } = await docChatFixture(t, async (request) => {
    const url = new URL(request.url);
    switch (url.pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({
          conversation,
          turns: [
            !published
              ? { ...turn, state: "queued", answer: null }
              : url.searchParams.get("knowledge_draft") === "1"
                ? { ...turn, confirmation: receipt }
                : { ...turn, answer: { ...turn.answer, proposal: null } },
          ],
        });
      case confirmationPath: {
        assert.equal(request.method, "POST");
        const raw = await request.text();
        requestBodies.push(raw);
        const body: (typeof writes)[number] = JSON.parse(raw);
        writes.push(body);
        const refusal = writes.length === 1 && refuse;
        if (refusal && !settleOnRefusal) return refusal();
        receipt ??= {
          kind: "knowledge_draft",
          action: body.action,
          status: body.action === "save_draft" ? "draft" : lesson ? "reference" : "approved",
          item_id: savedId,
          version: 2,
          href: knowledgeHref,
        };
        return refusal ? refusal() : Response.json({ result: receipt, ...(writes.length > 1 && { replayed: true }) });
      }
      default:
        return Response.json({}, { status: 404 });
    }
  });
  const live = liveRefresh ? await docSocket(page) : undefined;
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  return {
    page,
    writes,
    requestBodies,
    card: page.getByRole("region", { name: "Knowledge draft" }),
    async refreshDraft() {
      published = true;
      await live?.notice();
    },
  };
}

test("Doc live refresh reveals a Knowledge draft and reconciles its frozen save", async (t) => {
  const { page, card, writes, refreshDraft } = await knowledgeDraftFixture(t, {
    liveRefresh: true,
    refuse: () => new Response(null, { status: 504 }),
    settleOnRefusal: true,
  });
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  await refreshDraft();
  await card.getByRole("button", { name: "Save draft for review" }).click();
  await expect(card.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await expect(card.getByRole("textbox", { name: "Title" })).toBeDisabled();
  await refreshDraft();
  await expect(page.getByRole("link", { name: "Open Knowledge revision" })).toHaveAttribute("href", knowledgeHref);
  await expect(card).toHaveCount(0);
  assert.equal(writes.length, 1);
});

test("Doc saves only changed knowledge fields and reloads the exact revision receipt", async (t) => {
  const { page, card, writes } = await knowledgeDraftFixture(t);
  await expect(card.getByText("Company rule", { exact: true })).toBeVisible({ timeout: 5000 });
  await expect(card.getByText(/shared Knowledge/)).toBeVisible();
  await expect(card.getByRole("textbox", { name: "Source name or link" })).toHaveValue("Synthetic source");
  await expect(card.getByRole("textbox", { name: "Concept", exact: true })).toHaveValue("example_concept");
  await expect(card.getByRole("checkbox", { name: "Advisory" })).toBeChecked();
  await expect(card.getByRole("textbox", { name: /Predecessors/ })).toHaveValue(id);
  assert.equal(writes.length, 0);
  await card.getByRole("textbox", { name: "Title" }).fill("Edited example guidance");
  await card.getByRole("textbox", { name: "Notes" }).fill("");
  await card.getByRole("textbox", { name: /Topics/ }).fill("another_topic");
  await card.getByRole("textbox", { name: /Predecessors/ }).fill("");
  await card.getByRole("textbox", { name: "Source name or link" }).fill("Edited synthetic source");
  await page.reload();
  await expect(card.getByRole("textbox", { name: "Title" })).toHaveValue("Edited example guidance");
  await card.getByRole("button", { name: "Save draft for review" }).click();
  const receipt = page.getByRole("link", { name: "Open Knowledge revision" });
  await expect(receipt).toHaveAttribute("href", knowledgeHref);
  const [write] = writes;
  assert.ok(write);
  assert.match(write.idempotency_key, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.deepEqual(write, {
    idempotency_key: write.idempotency_key,
    action: "save_draft",
    edits: {
      revision: { title: "Edited example guidance", notes: null },
      topics: ["another_topic"],
      supersedes_item_ids: [],
      sources: [{ locator: "Edited synthetic source" }],
    },
  });
  await page.reload();
  await expect(page.getByText("Saved as draft", { exact: true })).toBeVisible();
  await expect(receipt).toHaveAttribute("href", knowledgeHref);
  await expect(card).toHaveCount(0);
  assert.equal(writes.length, 1);
});

for (const lesson of [false, true]) {
  test(`Doc approves a knowledge draft only on explicit selection (${lesson ? "lesson" : "company rule"})`, async (t) => {
    const { page, card, writes } = await knowledgeDraftFixture(t, { lesson });
    await expect(card.getByRole("button", { name: "Approve live now" })).toBeVisible();
    if (lesson) await expect(card.getByText(/historical reference/)).toBeVisible();
    assert.equal(writes.length, 0);
    await card.getByRole("button", { name: "Approve live now" }).click();
    await expect(
      page.getByText(lesson ? "Saved as historical reference" : "Approved live", { exact: true }),
    ).toBeVisible();
    assert.deepEqual(writes, [{ action: "approve_live", idempotency_key: writes[0]?.idempotency_key }]);
  });
}

test("Doc keeps the sign of a Knowledge amount typed one character at a time", async (t) => {
  const { page, card, writes } = await knowledgeDraftFixture(t);
  const amount = card.getByRole("textbox", { name: "Amount", exact: true });
  await amount.fill("");
  await amount.pressSequentially("-0.25");
  assert.equal(await amount.inputValue(), "-0.25");
  await card.getByRole("button", { name: "Approve live now" }).click();
  await expect(page.getByText("Approved live", { exact: true })).toBeVisible();
  assert.partialDeepStrictEqual(writes[0], { action: "approve_live", edits: { revision: { amount: -0.25 } } });
});

test("Doc keeps the Knowledge card editable and sends nothing when session storage is full", async (t) => {
  const { page, card, writes } = await knowledgeDraftFixture(t);
  let posts = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === confirmationPath) posts++;
  });
  await page.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === window.sessionStorage) throw new DOMException("Storage full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
  });
  const title = card.getByRole("textbox", { name: "Title" });
  const approve = card.getByRole("button", { name: "Approve live now" });
  await title.fill("Example edit with full storage");
  await approve.click();
  await expect(card.getByRole("alert")).toContainText(/session storage/i, { timeout: 5000 });
  await expect(title).toHaveValue("Example edit with full storage");
  await expect(title).toBeEnabled();
  await expect(approve).toBeEnabled();
  assert.equal(posts, 0);
  assert.equal(writes.length, 0);
});

test("Doc freezes the exact knowledge confirmation through a lost response and retry", async (t) => {
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<Response>();
  t.after(() => result.resolve(new Response(null, { status: 503 })));
  const { page, card, writes, requestBodies } = await knowledgeDraftFixture(t, {
    refuse: () => {
      started.resolve();
      return result.promise;
    },
  });
  await card.getByRole("textbox", { name: "Notes" }).fill("Updated synthetic notes");
  await card.getByRole("textbox", { name: /Topics/ }).fill("example_topic, retry_topic");
  await card.getByRole("button", { name: "Approve live now" }).click();
  await started.promise;
  const title = card.getByRole("textbox", { name: "Title" });
  await expect(title).toBeDisabled();
  await expect(card.getByRole("button", { name: "Save draft for review" })).toHaveCount(0);
  result.resolve(new Response(null, { status: 503 }));
  const reload = card.getByRole("button", { name: "Reload chat" });
  const retry = card.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeEnabled();
  await reload.click();
  await expect(title).toBeDisabled();
  await page.route(
    (url) => url.pathname === confirmationPath,
    (route) => route.abort(),
    { times: 1 },
  );
  await retry.click();
  await expect(retry).toBeEnabled();
  await expect(title).toBeDisabled();
  await retry.click();
  await expect(page.getByText("Approved live", { exact: true })).toBeVisible();
  assert.deepEqual(writes, [writes[0], writes[0]]);
  assert.equal(requestBodies[0], requestBodies[1]);
  assert.partialDeepStrictEqual(writes[0], {
    action: "approve_live",
    edits: { revision: { notes: "Updated synthetic notes" }, topics: ["example_topic", "retry_topic"] },
  });
});

test("Doc reloads a Knowledge receipt when the write committed before the response was lost", async (t) => {
  const { page, card, writes } = await knowledgeDraftFixture(t, {
    refuse: () => new Response(null, { status: 504 }),
    settleOnRefusal: true,
  });
  await card.getByRole("button", { name: "Save draft for review" }).click();
  await card.getByRole("button", { name: "Reload chat" }).click();
  await expect(page.getByText("Saved as draft", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Knowledge revision" })).toHaveAttribute("href", knowledgeHref);
  await expect(card).toHaveCount(0);
  assert.equal(writes.length, 1);
});

for (const status of [400, 422]) {
  test(`Doc keeps knowledge edits after a ${status} and uses a fresh key for the correction`, async (t) => {
    const invalidTitle = status === 400 ? "" : "Example title to correct";
    const { page, card, writes } = await knowledgeDraftFixture(t, {
      refuse: () =>
        Response.json(
          { error: "invalid_field_value", fields: [status === 400 ? "edits" : "revision.title"] },
          { status },
        ),
    });
    const title = card.getByRole("textbox", { name: "Title" });
    const save = card.getByRole("button", { name: "Save draft for review" });
    await title.fill(invalidTitle);
    await save.click();
    await expect(card.getByRole("alert")).toContainText("Title", { timeout: 5000 });
    await expect(title).toBeEnabled();
    await expect(title).toHaveAttribute("aria-invalid", "true");
    await expect(title).toHaveValue(invalidTitle);
    assert.partialDeepStrictEqual(writes[0], { edits: { revision: { title: invalidTitle } } });
    await title.fill("Corrected example");
    await save.click();
    await expect(page.getByText("Saved as draft", { exact: true })).toBeVisible();
    assert.equal(writes.length, 2);
    assert.notEqual(writes[0]?.idempotency_key, writes[1]?.idempotency_key);
    assert.partialDeepStrictEqual(writes[1], {
      action: "save_draft",
      edits: { revision: { title: "Corrected example" } },
    });
  });
}

for (const code of ["already_confirmed", "version_conflict", "no_proposal", "key_reuse"]) {
  test(`Doc reloads to reconcile a knowledge confirmation conflict (${code})`, async (t) => {
    const settled = code === "already_confirmed";
    const { page, card, writes } = await knowledgeDraftFixture(t, {
      refuse: () => Response.json({ error: code }, { status: 409 }),
      settleOnRefusal: settled,
    });
    const save = card.getByRole("button", { name: "Save draft for review" });
    await save.click();
    await expect(card.getByRole("alert")).toContainText(/Reload/);
    await expect(card.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
    await card.getByRole("button", { name: "Reload chat" }).click();
    if (settled)
      await expect(page.getByRole("link", { name: "Open Knowledge revision" })).toHaveAttribute("href", knowledgeHref);
    else await expect(save).toBeEnabled();
    assert.equal(writes.length, 1);
  });
}

for (const scenario of ["note", "next step", "reply", "unavailable"] as const) {
  test(`Doc confirms an edited proposal for ${scenario}`, async (t) => {
    const note = { kind: "note", target: deal, text: "A proposed note" };
    const proposal =
      scenario === "next step"
        ? { kind: "next_step", target: deal, what: "A proposed step", due_on: "2026-01-02" }
        : scenario === "reply"
          ? {
              kind: "reply_draft",
              target: { ref: { kind: "email", id }, label: "Example email", href: "/inbox" },
              subject: "A proposed subject",
              body: "A proposed reply",
            }
          : note;
    const askKey = "00000000-0000-4000-8000-000000000003";
    const turn = { ...answeredTurn, idempotency_key: askKey, answer: { ...answeredTurn.answer, proposal } };
    const attempts: { idempotency_key: string; edits: unknown }[] = [];
    let result: { kind: string; id: string; href: string; existing?: boolean } | null = null;
    let saves = 0;
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({ conversation, turns: [{ ...turn, confirmation: result }] });
        case confirmationPath: {
          assert.equal(request.method, "POST");
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          const command: unknown = await request.json();
          assert.ok(
            command &&
              typeof command === "object" &&
              "idempotency_key" in command &&
              typeof command.idempotency_key === "string" &&
              "edits" in command,
          );
          attempts.push({ idempotency_key: command.idempotency_key, edits: command.edits });
          if (scenario === "unavailable") return Response.json({ error: "not_found" }, { status: 404 });
          if (scenario === "next step")
            return Response.json(
              { error: "open_step_exists", next_step_id: savedId, href: deal.href },
              { status: 409 },
            );
          if (!result) {
            saves++;
            result =
              scenario === "reply"
                ? { kind: "reply_draft", id: savedId, href: draftHref, existing: false }
                : { kind: "note", id: savedId, href: deal.href };
          }
          return Response.json({ result });
        }
        default:
          return Response.json({}, { status: 404 });
      }
    });
    page.setDefaultTimeout(5000);
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const target = page.getByRole("link", { name: proposal.target.label, exact: true });
    await expect(target).toHaveAttribute("href", proposal.target.href);
    const targetBox = await target.boundingBox();
    assert.ok(targetBox && targetBox.height < 44, "an in-sentence link keeps its line height");
    const card = page.locator(".doc-chat__proposal");
    const what = { note: "Note on", "next step": "Next step on", reply: "Reply to", unavailable: "Note on" }[scenario];
    await expect(card.locator(".doc-chat__proposal-for")).toHaveText(`${what} ${proposal.target.label}`);
    const accent = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.background = "var(--accent)";
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    await expect(card.getByRole("button", { name: "Confirm" })).toHaveCSS("background-color", accent);
    assert.equal(attempts.length, 0);
    const save = (name: string) => page.getByRole("button", { name, exact: true }).click();

    if (scenario === "next step") {
      await expect(card.getByText("Yours", { exact: true })).toBeVisible();
      await page.getByLabel("Next step", { exact: true }).fill("An edited step");
      await page.getByLabel("Due date").fill("");
      await save("Confirm");
      await expect(page.getByRole("link", { name: "Open existing next step" })).toHaveAttribute("href", deal.href);
      await expect(page.getByLabel("Next step", { exact: true })).toHaveValue("An edited step");
      assert.deepEqual(
        attempts.map(({ edits }) => edits),
        [{ what: "An edited step", due_on: null }],
      );
      assert.equal(saves, 0);
      return;
    }

    if (scenario === "reply") {
      await page.getByLabel("Subject").fill("An edited subject");
      await page.getByLabel("Reply", { exact: true }).fill("An edited reply");
      await page.route(`${origin}${draftHref}`, (route) => route.fulfill({ body: "Example reply review" }));
      await save("Confirm");
      await expect(page).toHaveURL(`${origin}${draftHref}`);
      assert.deepEqual(
        attempts.map(({ edits }) => edits),
        [{ subject: "An edited subject", body: "An edited reply" }],
      );
      return;
    }

    const field = page.getByLabel("Note", { exact: true });
    await field.fill("An edited note");
    await page.reload();
    await expect(field).toHaveValue("An edited note");
    if (scenario === "unavailable") {
      await save("Confirm");
      await expect(page.getByRole("alert")).toHaveText("This record is no longer available.");
      await expect(field).toHaveValue("An edited note");
      assert.equal(saves, 0);
      return;
    }

    await page.route(
      `${origin}${confirmationPath}`,
      async (route) => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort();
      },
      { times: 1 },
    );
    await save("Confirm");
    await expect(page.getByRole("alert")).toHaveText("Doc couldn’t tell if this saved. Try again.");
    await expect(field).toHaveValue("An edited note");
    await expect(field).toBeDisabled();
    await expect(field).toHaveCSS(
      "color",
      await page.evaluate(() => {
        const probe = document.body.appendChild(document.createElement("i"));
        probe.style.color = "var(--fg-4)";
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      }),
    );
    assert.equal(saves, 1);
    await save("Retry save");
    const savedLine = page.locator(".doc-chat__saved");
    await expect(savedLine).toHaveText(`Saved note on ${deal.label}`);
    await expect(savedLine.locator("svg")).toBeVisible();
    await expect(card).toHaveCount(0);
    const saved = savedLine.getByRole("link", { name: deal.label, exact: true });
    await expect(saved).toHaveAttribute("href", deal.href);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[1], attempts[0]);
    assert.equal(saves, 1);
    const [command] = attempts;
    assert.ok(command);
    assert.notEqual(command.idempotency_key, askKey);
    assert.deepEqual(command.edits, { text: "An edited note" });
    await page.reload();
    await expect(saved).toHaveCount(1);
    await expect(field).toHaveCount(0);
  });
}

for (const existing of [true, false]) {
  test(`Doc confirms a reply and says whether it opened the saved draft (existing: ${existing})`, async (t) => {
    const proposal = {
      kind: "reply_draft",
      target: { ref: { kind: "email", id }, label: "Example email", href: "/inbox" },
      subject: "Subject",
      body: "Reply",
    };
    const turn = {
      ...answeredTurn,
      idempotency_key: "00000000-0000-4000-8000-000000000003",
      answer: { ...answeredTurn.answer, proposal },
    };
    const result = { kind: "reply_draft", id: savedId, href: draftHref, existing };
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({ conversation, turns: [turn] });
        case confirmationPath:
          return Response.json({ result });
        default:
          return Response.json({}, { status: 404 });
      }
    });
    page.setDefaultTimeout(5000);
    const chatUrl = `${origin}/doc-chats?mode=live&chat=${id}`;
    await page.route(`${origin}${draftHref}`, (route) => route.fulfill({ body: "Example reply review" }));
    await page.goto(chatUrl);
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    if (!existing) {
      await expect(page).toHaveURL(`${origin}${draftHref}`);
      return;
    }
    const saved = page.locator(".doc-chat__turns li").filter({ hasText: "Opened your saved draft." });
    await expect(saved.getByText("Opened your saved draft. Doc’s new wording wasn’t used.")).toBeVisible();
    await expect(saved.getByRole("link", { name: "Open reply review" })).toHaveAttribute("href", draftHref);
    await expect(saved.locator(".doc-chat__saved svg")).toHaveCount(0);
    await expect(page).toHaveURL(chatUrl);
  });
}

const planDealId = "00000000-0000-4000-8000-000000000021";
const planDealHref = `/deals?deal=${planDealId}`;
const planContact = {
  ref: { kind: "contact", id: "00000000-0000-4000-8000-000000000022" },
  label: "Sample Contact",
  href: "/relationships?node=party:00000000-0000-4000-8000-000000000022",
};
const committedContactLabel = "Sample Contact, Office Manager";
const planKey = "00000000-0000-4000-8000-000000000025";
const dateUndoKey = "00000000-0000-4000-8000-000000000026";
const contactUndoKey = "00000000-0000-4000-8000-000000000027";
const noticeUndoKey = "00000000-0000-4000-8000-000000000028";
const expirationUndoKey = "00000000-0000-4000-8000-000000000029";
const planLines = [
  {
    kind: "new_deal",
    line_id: "new-site",
    client: { ref: { kind: "client", id }, label: "Example Dental", href: `/clients?client=${id}` },
    fields: { name: "Example Dental East", owner: "joe", phase: "research", kind: "build_to_suit", reason: "start_up" },
  },
  {
    kind: "client_contact",
    line_id: "contact",
    target: { line_id: "new-site" },
    contact: planContact,
  },
  {
    kind: "critical_date",
    line_id: "inspection",
    target: { line_id: "new-site" },
    fields: { kind: "due_diligence", due_on: "2026-12-04", source: "Example notes" },
  },
  {
    kind: "critical_date",
    line_id: "rent",
    target: { line_id: "new-site" },
    fields: { kind: "rent_start", due_on: "2026-12-18", source: "Example notes" },
  },
  {
    kind: "critical_date",
    line_id: "notice",
    target: { line_id: "new-site" },
    fields: { kind: "option_notice", due_on: "2027-01-14", source: "Example notes" },
  },
  {
    kind: "critical_date",
    line_id: "expiration",
    target: { line_id: "new-site" },
    fields: { kind: "lease_end", due_on: "2027-01-28", source: "Example notes" },
  },
] as const;

function planReceipt(line_id: string, kind: string, id: string, undoKey?: string) {
  return {
    line_id,
    status: "applied",
    idempotency_key: planKey,
    result: { kind, id, deal_id: planDealId, href: planDealHref },
    ...(undoKey && { undo: { idempotency_key: undoKey } }),
  };
}

async function savePlanFixture(
  t: TestContext,
  {
    width,
    height,
    theme,
    partial = false,
    legacy = false,
  }: { width: number; height: number; theme: string; partial?: boolean; legacy?: boolean },
) {
  const writes: {
    idempotency_key: string;
    edits: { lines: { line_id: string; edits?: Record<string, string | null> }[] };
  }[] = [];
  const undos: { path: string; body: unknown }[] = [];
  const undone = new Set<string>();
  const lines = [
    planReceipt("new-site", "new_deal", planDealId),
    planReceipt("contact", "client_contact", planContact.ref.id, contactUndoKey),
    partial
      ? { line_id: "inspection", status: "failed", error: "target_changed" }
      : planReceipt("inspection", "critical_date", "00000000-0000-4000-8000-000000000024", dateUndoKey),
    { line_id: "rent", status: partial ? "blocked" : "skipped" },
    partial
      ? { line_id: "notice", status: "blocked" }
      : planReceipt("notice", "critical_date", "00000000-0000-4000-8000-000000000030", noticeUndoKey),
    partial
      ? { line_id: "expiration", status: "blocked" }
      : planReceipt("expiration", "critical_date", "00000000-0000-4000-8000-000000000031", expirationUndoKey),
  ];
  function result() {
    const edits = new Map(writes[0]?.edits.lines.map((line) => [line.line_id, line.edits]));
    return {
      kind: "save_plan",
      lines: lines.map((line) => {
        if (!("result" in line)) return line;
        const receipt = { ...line, ...(undone.has(line.line_id) && { undone: true }) };
        if (legacy) return receipt;
        const proposed = planLines.find((proposed) => proposed.line_id === line.line_id);
        assert.ok(proposed);
        const display =
          proposed.kind === "client_contact"
            ? { contact_label: committedContactLabel }
            : {
                fields: Object.fromEntries(
                  Object.entries({ ...proposed.fields, ...edits.get(line.line_id) }).filter(
                    ([, value]) => value !== null,
                  ),
                ),
              };
        return { ...receipt, result: { ...receipt.result, ...display } };
      }),
    };
  }
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: {
      kind: "answer",
      text: "Here are the proposed changes.",
      sources: [planContact],
      proposal: { kind: "save_plan", lines: planLines },
    },
  };
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      switch (path) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [{ ...turn, confirmation: legacy || writes.length ? result() : null }],
          });
        case confirmationPath:
          assert.equal(request.method, "POST");
          writes.push(await request.json());
          return partial && writes.length === 1
            ? Response.json({}, { status: 503 })
            : Response.json({ result: result(), ...(partial && { replayed: true }) });
        default: {
          const match = /^\/([^/]+)\/undo$/.exec(path.slice(confirmationPath.length));
          if (!path.startsWith(confirmationPath) || !match?.[1]) return Response.json({}, { status: 404 });
          const line_id = match[1];
          assert.equal(request.method, "POST");
          undos.push({ path, body: await request.json() });
          if (partial) return Response.json({ error: "version_conflict" }, { status: 409 });
          const receipt = lines.find((line) => line.line_id === line_id);
          assert.ok(receipt && "result" in receipt);
          undone.add(line_id);
          const { id, deal_id, href } = receipt.result;
          return Response.json({ result: { kind: "save_plan_undo", line_id, id, deal_id, href } });
        }
      }
    },
    undefined,
    { viewport: { width, height } },
  );
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  return { page, writes, undos };
}

for (const [width, height] of [
  [390, 844],
  [1280, 640],
  [1440, 900],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Doc save plan reloads committed labels at ${width}×${height} in ${theme}`, async (t) => {
      const { page, writes, undos } = await savePlanFixture(t, { width, height, theme });
      const editor = page.getByRole("form", { name: "Proposed changes" });
      await expect(editor).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(
        page.getByRole("list", { name: "Sources" }).getByRole("link", { name: planContact.label }),
      ).toHaveAttribute("href", planContact.href);
      await expect(editor.getByRole("link", { name: planContact.label })).toHaveAttribute("href", planContact.href);
      const lines = editor.getByRole("listitem");
      await expect(lines).toHaveCount(6);
      await expect(lines.nth(0).getByRole("checkbox", { name: "New deal" })).toBeChecked();
      await expect(lines.nth(1).getByRole("checkbox", { name: "Link client contact" })).toBeChecked();
      await expect(lines.nth(2).getByLabel("Date", { exact: true })).toHaveValue("2026-12-04");
      await expect(lines.nth(3).getByLabel("Date", { exact: true })).toHaveValue("2026-12-18");
      await expect(editor).not.toContainText(/new-site|client_contact|rent_start|00000000-/);
      assert.equal(writes.length, 0);
      assert.ok(await editor.evaluate((card) => card.scrollWidth <= card.clientWidth));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

      await editor.getByLabel("Deal name").fill("Example Dental West");
      await editor.getByLabel("Owner").selectOption({ label: "Dell" });
      await expect(editor.getByLabel("Deal type").locator("option:checked")).toHaveText("Build-to-suit");
      await expect(editor.getByLabel("Reason").locator("option:checked")).toHaveText("Start-up");
      await editor.getByLabel("Reason").selectOption({ label: "Not set" });
      await expect(lines.nth(1)).toContainText("Example Dental West");
      await lines.nth(2).getByLabel("Date type").selectOption({ label: "LOI expiry" });
      await lines.nth(2).getByLabel("Date", { exact: true }).fill("2026-12-07");
      await lines.nth(4).getByLabel("Date", { exact: true }).fill("2027-01-15");
      await lines.nth(3).getByRole("checkbox", { name: "Critical date" }).uncheck();
      await editor.getByRole("button", { name: "Confirm" }).click();

      const results = page.getByRole("list", { name: "Save results" });
      const receipts = results.getByRole("listitem");
      await expect(receipts).toHaveCount(6);
      assert.equal(writes.length, 1);
      const key = writes[0]?.idempotency_key;
      assert.match(key ?? "", /^[0-9a-f-]{36}$/);
      assert.notEqual(key, answeredTurn.id);
      assert.deepEqual(writes, [
        {
          idempotency_key: key,
          edits: {
            lines: [
              { line_id: "new-site", edits: { name: "Example Dental West", owner: "dell", reason: null } },
              { line_id: "contact" },
              { line_id: "inspection", edits: { kind: "loi_expiry", due_on: "2026-12-07" } },
              { line_id: "notice", edits: { due_on: "2027-01-15" } },
              { line_id: "expiration" },
            ],
          },
        },
      ]);
      const undoContact = results.getByRole("button", { name: `Undo ${committedContactLabel}`, exact: true });

      async function expectCommittedDates() {
        for (const [index, label] of [
          [2, "LOI expiry on Dec 7, 2026"],
          [4, "Option notice on Jan 15, 2027"],
          [5, "Lease expiration on Jan 28, 2027"],
        ] as const) {
          const receipt = receipts.nth(index);
          await expect(receipt).toContainText(`Critical date saved · ${label}`);
          const undoName = { name: `Undo ${label}`, exact: true };
          await expect(results.getByRole("button", undoName)).toHaveCount(1);
          await expect(receipt.getByRole("button", undoName)).toHaveText("Undo");
        }
        assert.ok(await results.evaluate((list) => list.scrollWidth <= list.clientWidth));
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      }

      await expectCommittedDates();
      await expect(receipts.nth(0)).toContainText("Deal saved · Example Dental West");
      for (const index of [0, 1, 2, 4, 5]) {
        await expect(receipts.nth(index).getByRole("link", { name: "Open deal" })).toHaveAttribute(
          "href",
          planDealHref,
        );
      }
      await expect(receipts.nth(0).getByRole("button", { name: "Undo" })).toHaveCount(0);
      await expect(receipts.nth(3)).toContainText("Skipped");
      await expect(editor).toHaveCount(0);

      await page.reload();
      await expectCommittedDates();
      await expect(receipts.nth(0)).toContainText("Deal saved · Example Dental West");
      await expect(receipts.nth(1)).toContainText(`Client contact linked · ${committedContactLabel}`);
      await expect(undoContact).toHaveText("Undo");
      if (width !== 390 || theme !== "light") return;

      await undoContact.click();
      await expect(receipts.nth(1)).toContainText(`Contact link undone · ${committedContactLabel}`);
      const undoNotice = results.getByRole("button", { name: "Undo Option notice on Jan 15, 2027", exact: true });
      await undoNotice.focus();
      await page.keyboard.press("Enter");
      await expect(receipts.nth(4)).toContainText("Critical date undone · Option notice on Jan 15, 2027");
      assert.deepEqual(undos, [
        { path: `${confirmationPath}/contact/undo`, body: { idempotency_key: contactUndoKey } },
        { path: `${confirmationPath}/notice/undo`, body: { idempotency_key: noticeUndoKey } },
      ]);
      await page.reload();
      await expect(receipts.nth(1)).toContainText(`Contact link undone · ${committedContactLabel}`);
      await expect(receipts.nth(4)).toContainText("Critical date undone · Option notice on Jan 15, 2027");
      await expect(undoContact).toHaveCount(0);
      await expect(undoNotice).toHaveCount(0);
      await expect(results.getByRole("button", { name: /^Undo / })).toHaveCount(2);
    });
  }
}

test("Doc save plan reloads older receipts using proposal labels", async (t) => {
  const { page } = await savePlanFixture(t, { width: 390, height: 844, theme: "light", legacy: true });
  const results = page.getByRole("list", { name: "Save results" });
  await expect(results).toBeVisible();
  await page.reload();
  await expect(results).toContainText("Deal saved · Example Dental East");
  await expect(results).toContainText("Client contact linked · Sample Contact");
  await expect(results).toContainText("Critical date saved · Due diligence on Dec 4, 2026");
  await expect(results.getByRole("button", { name: "Undo Sample Contact", exact: true })).toBeVisible();
  await expect(results.getByRole("button", { name: "Undo Due diligence on Dec 4, 2026", exact: true })).toBeVisible();
});

test("Doc save plan identifies otherwise identical saved dates by their change number", async (t) => {
  const { page } = await savePlanFixture(t, { width: 390, height: 844, theme: "light" });
  const editor = page.getByRole("form", { name: "Proposed changes" });
  const lines = editor.getByRole("listitem");
  await lines.nth(2).getByLabel("Date type").selectOption({ label: "Option notice" });
  await lines.nth(2).getByLabel("Date", { exact: true }).fill("2027-01-14");
  await lines.nth(3).getByRole("checkbox").uncheck();
  await editor.getByRole("button", { name: "Confirm" }).click();

  const results = page.getByRole("list", { name: "Save results" });
  for (const change of [3, 5]) {
    const label = `Option notice on Jan 14, 2027 (change ${change})`;
    await expect(results.getByRole("listitem").nth(change - 1)).toContainText(`Critical date saved · ${label}`);
    await expect(results.getByRole("button", { name: `Undo ${label}`, exact: true })).toBeVisible();
  }
});

test("Doc save plan retries the same approval and shows exactly what ran and what failed", async (t) => {
  const { page, writes, undos } = await savePlanFixture(t, { width: 390, height: 844, theme: "dark", partial: true });
  await expect(page.getByRole("form", { name: "Proposed changes" })).toBeVisible();
  await page.getByLabel("Deal name").fill("Example Dental West");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByLabel("Deal name")).toBeDisabled();
  await page.getByRole("button", { name: "Retry", exact: true }).click();

  const receipts = page.getByRole("list", { name: "Save results" }).getByRole("listitem");
  await expect(receipts).toHaveCount(6);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1], writes[0]);
  await expect(receipts.nth(0)).toContainText("Deal saved");
  await expect(receipts.nth(1)).toContainText("Client contact linked");
  await expect(receipts.nth(2)).toContainText("The record has changed.");
  await expect(receipts.nth(3)).toContainText("Didn’t run");
  await expect(receipts.nth(2)).not.toContainText("target_changed");
  await receipts
    .nth(1)
    .getByRole("button", { name: `Undo ${committedContactLabel}`, exact: true })
    .click();
  await expect(receipts.nth(1)).toContainText("The deal has changed. Open the deal to review it.");
  await expect(receipts.nth(1).getByRole("link", { name: "Open deal" })).toHaveAttribute("href", planDealHref);
  await expect(receipts.nth(1)).toContainText("Client contact linked");
  assert.deepEqual(undos, [{ path: `${confirmationPath}/contact/undo`, body: { idempotency_key: contactUndoKey } }]);
});

test("Doc shows a reply revision as a revision and confirms it with one saved line", async (t) => {
  const target = { ref: { kind: "reply_draft", id: savedId }, version: 7, href: draftHref, label: "Reply draft" };
  const proposal = { kind: "reply_revision", target, body: "A revised reply" };
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: { ...answeredTurn.answer, proposal },
  };
  const result = { kind: "reply_revision", id: savedId, href: draftHref, version: 8 };
  let saved = false;
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({ conversation, turns: [{ ...turn, confirmation: saved ? result : null }] });
      case confirmationPath:
        saved = true;
        return Response.json({ result });
      default:
        return Response.json({}, { status: 404 });
    }
  });
  page.setDefaultTimeout(5000);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const card = page.locator(".doc-chat__proposal");
  await expect(card.locator(".doc-chat__proposal-for")).toHaveText("Revision of Reply draft");
  const save = card.getByRole("button", { name: "Confirm", exact: true });
  const accent = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.background = "var(--accent)";
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  await expect(save).toHaveCSS("background-color", accent);
  await page.route(`${origin}${draftHref}`, (route) => route.fulfill({ body: "Example reply review" }));
  await save.click();
  await expect(page).toHaveURL(`${origin}${draftHref}`);
  await page.goBack();
  const savedLine = page.locator(".doc-chat__saved");
  await expect(savedLine).toHaveText("Saved revision of Reply draft");
  await expect(savedLine.locator("svg")).toBeVisible();
  await expect(savedLine.getByRole("link", { name: "Reply draft", exact: true })).toHaveAttribute("href", draftHref);
  await expect(card).toHaveCount(0);
});

test("Doc identifies refused reply fields and keeps edits", async (t) => {
  const proposal = {
    kind: "reply_draft",
    target: { ref: { kind: "email", id }, label: "Example email", href: "/inbox" },
    subject: "Subject",
    body: "Reply",
  };
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: { ...answeredTurn.answer, proposal },
  };
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({ conversation, turns: [turn] });
      case confirmationPath:
        return Response.json(
          {
            error: "invalid_field_value",
            fields: ["body"],
            hint: "Check the named fields against the tool’s documented input.",
          },
          { status: 400 },
        );
      default:
        return Response.json({}, { status: 404 });
    }
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const subject = page.getByLabel("Subject");
  await expect(subject).toHaveAttribute("maxlength", "998");
  await subject.fill("Edited subject");
  const reply = page.getByLabel("Reply", { exact: true });
  await reply.fill("Edited reply");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("alert")).toHaveText("Enter a reply.");
  await expect(page.getByText("Check the named fields against the tool’s documented input.")).toHaveCount(0);
  await expect(reply).toHaveValue("Edited reply");
  await expect(subject).toHaveValue("Edited subject");
});

test("Doc replaces an open reply editor with the server projection after access is refused", async (t) => {
  const target = { ref: { kind: "email", id }, label: "Example private target", href: "/inbox" };
  const turn = {
    ...answeredTurn,
    idempotency_key: id,
    answer: {
      ...answeredTurn.answer,
      text: "Example private answer.",
      sources: [target],
      proposal: { kind: "reply_draft", target, subject: "Example private subject", body: "Example private reply." },
    },
  };
  let refused = false;
  let projected = false;
  const { page, origin } = await docChatFixture(t, (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        projected ||= refused;
        return Response.json({
          conversation,
          turns: [
            refused
              ? {
                  ...turn,
                  answer: { ...turn.answer, text: null, sources: [], proposal: null },
                  evidence_unavailable: "source",
                }
              : turn,
          ],
        });
      case confirmationPath:
        refused = true;
        return Response.json({ error: "not_found" }, { status: 404 });
      default:
        return Response.json({}, { status: 404 });
    }
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText("Example private answer.")).toBeVisible();
  await page.getByLabel("Reply", { exact: true }).fill("Example edited reply.");
  const save = page.getByRole("button", { name: "Confirm" });
  await save.click();
  await expect(save).toHaveCount(0);
  await expect(page.getByLabel("Reply", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Example private answer.")).toHaveCount(0);
  await expect(page.getByText("Example private target")).toHaveCount(0);
  await expect.poll(() => projected).toBe(true);
});

for (const [width, theme, conflict, unavailable] of [
  [390, "light"],
  [390, "dark"],
  [1440, "light"],
  [1440, "dark"],
  [390, "light", "version_conflict"],
  [1440, "dark", "draft_changed"],
  [390, "light", undefined, ["not_set_up", "Doc isn't set up on your Mac yet."]],
  [390, "dark", undefined, ["mac_off", "Doc answers when your Mac is on."]],
  [
    1440,
    "light",
    undefined,
    ["signed_out", "On the Mac that runs Doc, sign in again to the AI app Doc was set up with."],
  ],
  [1440, "dark", undefined, ["plan_limited", "Doc is paused until your model's plan resets."]],
  [390, "dark", undefined, ["legacy", "Sign in with DoctorCRE to talk to Doc."]],
  [1440, "light", undefined, ["read_failed", "Couldn't check whether Doc is ready."]],
] as const) {
  const scenario = unavailable ? ` with Doc link ${unavailable[0]}` : conflict ? ` after ${conflict}` : "";
  test(`Home reviews a Doc draft revision at ${width}px in ${theme}${scenario}`, async (t) => {
    const version = 7;
    const emailId = "00000000-0000-4000-8000-000000000005";
    const reviewKey = `reply_draft:${savedId}`;
    const email = { kind: "email", subject: "Floor plan request", body: "Can you send the east suite plan?" };
    const draft = { draft_id: savedId, version, subject: "Re: Floor plan request", body: "I will send the plan." };
    const field = width === 1440 && !conflict ? "subject" : "body";
    const proposed = field === "subject" ? "East suite plan" : "I can send the plan tomorrow.";
    const edited = field === "subject" ? "East suite floor plan" : "I can send the plan by noon tomorrow.";
    const result = { kind: "reply_revision", id: savedId, href: draftHref, version: version + 1 };
    const context = { kind: "reply_draft", id: savedId, version };
    const target = { ref: { kind: "reply_draft", id: savedId }, version, href: draftHref, label: "Reply draft" };
    let linkReads = 0;
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/link":
          linkReads++;
          return unavailable?.[0] === "read_failed"
            ? new Response(null, { status: 503 })
            : Response.json({ status: unavailable?.[0] ?? "ready" });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [], next_before: null });
        case "/api/engine/doc/turns": {
          const ask = await request.json();
          assert.deepEqual(ask.context, context);
          assert.equal(ask.conversation_id, undefined);
          return Response.json({
            conversation_id: id,
            turn: {
              ...answeredTurn,
              question: ask.question,
              idempotency_key: ask.idempotency_key,
              context: { ...context, activity_id: emailId, mailbox_user_id: id },
              draft_review: { draft_id: savedId, version, current: "pending_same" },
              answer: {
                kind: "answer",
                text: "I made the timing more specific.",
                sources: [target],
                proposal: { kind: "reply_revision", target, [field]: proposed },
              },
            },
          });
        }
        case confirmationPath: {
          const command = await request.json();
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          assert.deepEqual(command.edits, { [field]: edited });
          if (conflict)
            return Response.json(
              { error: conflict, version: conflict === "draft_changed" ? version : version + 1 },
              { status: 409 },
            );
          Object.assign(draft, { [field]: edited, version: result.version });
          return Response.json({ result });
        }
        default:
          return new Response(null, { status: 404 });
      }
    });
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript((theme) => {
      localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
    }, theme);
    // Use the app's live hostname while keeping every request on the loopback fixture.
    const app = "https://app.doctorcre.com";
    await page.route(`${app}/**`, async (route) => {
      const response = await route.fetch({ url: route.request().url().replace(app, origin), maxRedirects: 0 });
      if (unavailable?.[0] === "legacy" && new URL(route.request().url()).pathname === "/auth/session") {
        const headers = response.headers();
        delete headers["x-doctorcre-partner-sign-in"];
        await route.fulfill({ response, headers });
      } else {
        await route.fulfill({ response });
      }
    });
    await page.route("**/mcp", async (route) => {
      const {
        id,
        params: { name, arguments: args },
      } = route.request().postDataJSON();
      if (!["read-engine-home-card", "read-engine-home-draft"].includes(name))
        return route.fulfill({ json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "{}" }] } } });
      const payload =
        name === "read-engine-home-card"
          ? {
              item_id: reviewKey,
              source_type: "email_proposal",
              source_id: savedId,
              reply_draft_id: savedId,
              reply_draft_status: "pending",
              source_version: String(draft.version),
              source_state: "needs_attention",
              title: "Reply about the floor plan",
              base_version: `${draft.version}:0:inbox`,
              activity_at: created_at,
              section: "inbox",
              disposition: "inbox",
              unseen: false,
              snoozed_until: null,
              hold_until: null,
              kind_label: "Reply draft",
              context_label: null,
              due_on: null,
              open_url: null,
              deal_id: null,
              action_id: null,
              action_version: null,
              completed_at: null,
              waiting_version: 0,
              waiting_on: null,
              merged_source_ids: [],
            }
          : {
              ...draft,
              status: "pending",
              to: "sender@example.test",
              cc: "partner@example.test",
              attachments: [],
              source_activity: email,
              thread: [{ ...email, activity_id: emailId, happened_at: created_at, sender_name: "Maya Example" }],
            };
      assert.equal(
        name === "read-engine-home-card" ? args.item_id : args.id,
        name === "read-engine-home-card" ? reviewKey : savedId,
      );
      await route.fulfill({
        json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } },
      });
    });
    const fits = async () => {
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    };
    await page.goto(app + draftHref);
    await expect(page.getByText(email.body, { exact: true })).toBeVisible();
    await expect(page.getByText(draft.body, { exact: true })).toBeVisible();
    await fits();
    const talk = page.getByRole("link", { name: "Talk to Doc about this draft", exact: true });
    if (unavailable) {
      await expect(talk).toHaveCount(0);
      await expect.poll(() => linkReads).toBe(unavailable[0] === "legacy" ? 0 : 1);
      await expect(page.getByText(unavailable[1], { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Talk to Doc about this draft" })).toHaveCount(0);
      await fits();
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Subject", exact: true })).toBeEditable();
      return;
    }
    await talk.click({ timeout: 3000 });
    await expect(page.getByRole("link", { name: "Open reply review" })).toHaveAttribute("href", draftHref);
    await page.getByLabel("Question for Doc").fill("Can you clarify when I'll send the floor plan?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const revision = page.getByRole("textbox", { name: field === "subject" ? "Subject" : "Reply", exact: true });
    await expect(revision).toHaveValue(proposed);
    await expect(page.locator("#docCompanion").getByRole("button", { name: "Send reply", exact: true })).toHaveCount(0);
    await fits();
    await revision.fill(edited);
    const save = page.getByRole("button", { name: "Confirm", exact: true });
    await save.click();
    if (conflict) {
      const alert = page.getByRole("alert");
      await expect(alert).toContainText(
        conflict === "version_conflict" ? "This draft has a newer revision." : "This draft is no longer pending.",
      );
      await expect(alert.getByRole("link", { name: "Open fresh review" })).toHaveAttribute("href", draftHref);
      await expect(revision).toHaveValue(edited);
      await expect(save).toBeDisabled();
      return;
    }
    await expect(page).toHaveURL(app + draftHref);
    await expect(page.getByText(edited, { exact: true })).toBeVisible();
    await expect(page.getByText(draft[field === "subject" ? "body" : "subject"], { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send reply", exact: true })).toBeVisible();
    await fits();
  });
}

for (const current of ["changed", "gone", "pending_same"] as const) {
  test(`A second Doc tab opens a failed draft turn with current status ${current}`, async (t) => {
    const version = 7;
    let draftStatus: "changed" | "gone" | "pending_same" = "pending_same";
    const { page, origin } = await docChatFixture(t, (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [
              {
                ...answeredTurn,
                idempotency_key: id,
                state: "failed",
                answer: null,
                context: { kind: "reply_draft", id: savedId, version, activity_id: id, mailbox_user_id: id },
                draft_review: { draft_id: savedId, version, current: draftStatus },
              },
            ],
          });
        default:
          return new Response(null, { status: 404 });
      }
    });
    const chatUrl = `${origin}/doc-chats?mode=live&chat=${id}`;
    await page.goto(chatUrl);
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();

    draftStatus = current;
    const secondTab = await page.context().newPage();
    await secondTab.goto(chatUrl);
    const chat = secondTab.getByRole("region", { name: "Conversation" });
    await expect(chat.getByText(question, { exact: true })).toBeVisible();
    const retry = chat.getByRole("button", { name: "Retry", exact: true });
    const freshReview = secondTab.getByRole("link", { name: "Open fresh review" });
    if (current === "pending_same") {
      await expect(retry).toBeVisible();
      await expect(freshReview).toHaveCount(0);
    } else {
      await expect(retry).toHaveCount(0);
      await expect(freshReview).toHaveAttribute("href", draftHref);
    }
  });
}

for (const [position, conflict, current, message] of [
  [1, "version_conflict", "changed", "This draft has a newer revision."],
  [2, "draft_changed", "gone", "This draft is no longer pending."],
] as const) {
  test(`Doc retries draft question ${position} with its original context and keeps a new unsent question`, async (t) => {
    const version = 7;
    const context = { kind: "reply_draft", id: savedId, version };
    let draftStatus: "pending_same" | typeof current = "pending_same";
    const turn = {
      ...answeredTurn,
      position,
      idempotency_key: "00000000-0000-4000-8000-000000000003",
      state: "failed",
      answer: null,
      context: { ...context, activity_id: id, mailbox_user_id: id },
    };
    const { page, origin } = await docChatFixture(t, async (request) => {
      const url = new URL(request.url);
      const path = url.pathname;
      if (path === "/api/engine/doc/conversations") {
        if (url.searchParams.has("before"))
          return Response.json({
            conversations: [{ ...conversation, id: turn.id, title: "An older example chat" }],
            next_before: null,
          });
        return Response.json({ conversations: [conversation], next_before: id });
      }
      if (path === detailPath)
        return Response.json({
          conversation,
          turns: [{ ...turn, draft_review: { draft_id: savedId, version, current: draftStatus } }],
        });
      assert.equal(path, "/api/engine/doc/turns");
      assert.deepEqual(await request.json(), {
        question,
        idempotency_key: turn.idempotency_key,
        ...(position === 1 ? { context } : { conversation_id: id }),
      });
      draftStatus = current;
      return Response.json(
        { error: conflict, version: current === "changed" ? version + 1 : version },
        { status: 409 },
      );
    });
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const composer = page.getByLabel("Question for Doc");
    await composer.fill("One more thing to ask");
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await retry.click();
    await expect(page.locator("#main").getByRole("status")).toHaveText(message);
    await expect(page.getByRole("link", { name: "Open fresh review" })).toHaveAttribute("href", draftHref);
    await expect(composer).toHaveValue("One more thing to ask");
    await expect(retry).toHaveCount(0);
    await page.getByRole("button", { name: "Recent chats", exact: true }).click();
    await page.getByRole("button", { name: "Older chats" }).click();
    await expect(page.getByRole("link", { name: "An older example chat" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("link", { name: "Open fresh review" })).toBeVisible({ timeout: 3000 });
    await expect(retry).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("link", { name: "Open fresh review" })).toHaveAttribute("href", draftHref);
    await expect(retry).toHaveCount(0);
    await expect(composer).toHaveValue("One more thing to ask");
  });
}

const opinionId = "00000000-0000-4000-8000-000000000071";
const firstModel = { provider: "claude", model: "example-first", effort: "medium" };
const secondModel = { provider: "codex", model: "example-second", effort: "high" };
const otherModel = { provider: "claude", model: "other-claude", effort: null };
const firstEvidence = {
  ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000072" },
  label: "First example deal",
  href: "/deals/00000000-0000-4000-8000-000000000072",
};
const secondEvidence = {
  ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000073" },
  label: "Second example deal",
  href: "/deals/00000000-0000-4000-8000-000000000073",
};

async function secondOpinionFixture(
  t: TestContext,
  {
    width = 390,
    height = 844,
    theme = "light",
    fails = false,
    scenario,
  }: {
    width?: number;
    height?: number;
    theme?: string;
    fails?: boolean;
    scenario?: "fork" | "reload" | "refusal";
  },
) {
  let alternativeReady = fails || scenario === "fork" || scenario === "reload";
  let key: string | undefined;
  let showSavedOpinion = scenario !== "reload";
  let outcome: "queued" | "failed" | "answered" = "queued";
  const requests: { idempotency_key: string; model: object }[] = [];
  const first = {
    ...answeredTurn,
    idempotency_key: id,
    answered_by: "claude",
    answered_model: firstModel,
    answer: { ...answeredTurn.answer, sources: [firstEvidence] },
  };
  const revised = {
    ...first,
    id: editedTurnId,
    idempotency_key: editedTurnId,
    position: 2,
    question: "Revised example question",
  };
  const fork = { ...conversation, id: editedChatId, title: revised.question };
  const opinionPath = `/api/engine/doc/turns/${first.id}/second-opinion`;
  function opinion() {
    return {
      ...answeredTurn,
      id: opinionId,
      position: 2,
      idempotency_key: key,
      second_opinion_of: first.id,
      state: outcome,
      failure_reason: outcome === "failed" ? "The second model could not finish." : null,
      answered_model: outcome === "answered" ? secondModel : null,
      answered_by: outcome === "answered" ? "codex" : null,
      answer:
        outcome === "answered"
          ? {
              ...answeredTurn.answer,
              text: "The second model found a different example deal.",
              sources: [secondEvidence],
              proposal: {
                kind: "preference",
                key: "draft_length",
                label: "Draft length",
                value: "brief",
                value_label: "Brief",
                scope: "personal",
              },
            }
          : null,
    };
  }
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: key && showSavedOpinion ? [first, opinion()] : [first],
          });
        case `/api/engine/doc/conversations/${editedChatId}`:
          return Response.json({
            conversation: fork,
            turns: [first, revised],
            forked_from: { conversation_id: id, turn_id: opinionId, revised_turn_id: revised.id },
          });
        case "/api/engine/doc/link":
          return Response.json({
            status: fails ? "signed_out" : "ready",
            choice: { first: fails ? { provider: "gemini", model: null, effort: null } : firstModel, second: null },
            providers: [
              {
                provider: "claude",
                readiness: "ready",
                models: [
                  { id: firstModel.model, label: "First example model", efforts: ["medium"] },
                  ...(alternativeReady ? [{ id: otherModel.model, label: "Other Claude model", efforts: [] }] : []),
                ],
              },
              {
                provider: "codex",
                readiness: alternativeReady ? "ready" : "signed_out",
                models: [{ id: secondModel.model, label: "Second example model", efforts: ["high"] }],
              },
              { provider: "grok", readiness: "ready", models: [] },
              { provider: "gemini", readiness: fails ? "signed_out" : "plan_limited", models: [] },
            ],
          });
        case opinionPath: {
          assert.equal(request.method, "POST");
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          const body = await request.json();
          requests.push(body);
          if (scenario === "reload" && outcome === "failed" && body.idempotency_key !== key) {
            key = body.idempotency_key;
            outcome = "queued";
          }
          key ??= body.idempotency_key;
          if (scenario === "refusal" || (scenario === "reload" && body.model.model === otherModel.model))
            return Response.json(
              {
                error: "invalid_field_value",
                fields: scenario === "refusal" && requests.length === 1 ? ["proposal"] : ["model"],
                hint: "Check the named fields against the tool's documented input.",
              },
              { status: 422 },
            );
          if (!scenario && !fails && requests.length === 1)
            return Response.json({ error: "unavailable" }, { status: 503 });
          showSavedOpinion ||= requests.length > 1;
          return Response.json({ conversation_id: id, turn: opinion() }, { status: 202 });
        }
        default:
          return new Response(null, { status: 404 });
      }
    },
    undefined,
    { viewport: { width, height } },
  );
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  if (scenario === "reload") {
    await page.route(`**${opinionPath}`, async (route) => {
      if (requests.length > 0) return route.continue();
      await route.fetch();
      await route.abort();
    });
  }
  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${scenario === "fork" ? fork.id : id}`);
  return {
    page,
    live,
    requests,
    first,
    revised,
    ready: () => {
      alternativeReady = true;
    },
    finish: () => {
      outcome = fails || scenario === "reload" ? "failed" : "answered";
    },
  };
}

async function chooseSecondOpinion(action: Locator, choice: typeof secondModel | typeof otherModel = secondModel) {
  await action.click();
  const picker = action.page().getByRole("dialog", { name: "Get a second opinion" });
  await picker.getByLabel("Provider", { exact: true }).selectOption(choice.provider);
  await picker.getByLabel("Model", { exact: true }).selectOption(choice.model);
  if (choice.effort) await picker.getByLabel("Effort", { exact: true }).selectOption(choice.effort);
  await picker.getByRole("button", { name: "Ask for a second opinion" }).click();
  return picker;
}

test("Doc second opinion stays within the active fork", async (t) => {
  const { page, first, revised, requests } = await secondOpinionFixture(t, { scenario: "fork" });
  const turn = (question: string) => page.locator(".doc-chat__turns > li").filter({ hasText: question });
  const action = { name: "Get a second opinion", exact: true };
  await expect(turn(revised.question).getByRole("button", action)).toBeEnabled();
  await expect(turn(first.question)).toBeVisible();
  await expect(turn(first.question).getByRole("button", action)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open previous version" })).toHaveAttribute("href", /chat=.*0001$/);
  assert.deepEqual(requests, []);
});

test("Doc second opinion reuses the exact key after a lost response and reload", async (t) => {
  const { page, requests, finish } = await secondOpinionFixture(t, { scenario: "reload" });
  const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
  const picker = await chooseSecondOpinion(action);
  await expect(picker.getByRole("alert")).toContainText("Try again");
  assert.equal(requests.length, 1);

  await page.reload();
  await chooseSecondOpinion(action);
  await expect(picker).toHaveCount(0);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);

  finish();
  await page.reload();
  await expect(page.getByText("The second model could not finish.")).toBeVisible();
  await chooseSecondOpinion(action);
  await expect(picker).toHaveCount(0);
  assert.equal(requests.length, 3);
  assert.notEqual(requests[2]?.idempotency_key, requests[0]?.idempotency_key);
});

test("Doc second opinion reuses the exact key after another model is refused across reloads", async (t) => {
  const { page, requests } = await secondOpinionFixture(t, { scenario: "reload" });
  const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
  const picker = await chooseSecondOpinion(action);
  await expect(picker.getByRole("alert")).toContainText("Try again");
  const [original] = requests;
  assert.ok(original);
  assert.deepEqual(original.model, secondModel);

  await page.reload();
  await chooseSecondOpinion(action, otherModel);
  await expect(picker.getByRole("alert")).toHaveText(
    "That model is no longer available for a second opinion. Choose another model.",
  );
  assert.deepEqual(requests[1]?.model, otherModel);

  await page.reload();
  await chooseSecondOpinion(action);
  await expect(picker).toHaveCount(0);
  assert.equal(requests.length, 3);
  assert.equal(requests[2]?.idempotency_key, original.idempotency_key);
});

test("Doc second opinion explains disabled choices and distinguishes 422 refusals", async (t) => {
  const { page, ready } = await secondOpinionFixture(t, { scenario: "refusal" });
  const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
  await expect(action).toBeDisabled();
  await expect(page.getByText("No other model is ready for a second opinion.", { exact: true })).toBeVisible();
  await expect(action).toHaveAccessibleDescription(/No other model is ready for a second opinion\./);

  ready();
  await page.reload();
  const picker = await chooseSecondOpinion(action);
  await expect(picker.getByRole("alert")).toHaveText("Second opinions can’t propose changes or take actions.");
  await picker.getByRole("button", { name: "Ask for a second opinion" }).click();
  await expect(picker.getByRole("alert")).toHaveText(
    "That model is no longer available for a second opinion. Choose another model.",
  );
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    for (const fails of [false, true]) {
      test(`Doc second opinion ${fails ? "failure" : "replay and sources"} at ${width}px in ${theme}`, async (t) => {
        const { page, live, requests, first, ready, finish } = await secondOpinionFixture(t, {
          width,
          height,
          theme,
          fails,
        });
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        const action = page.getByRole("button", { name: "Get a second opinion", exact: true });
        if (!fails) {
          await expect(page.getByRole("button", { name: "Choose Doc model" })).toHaveText("First example model");
          await expect(action).toBeDisabled();
          assert.deepEqual(requests, []);
          ready();
          await page.reload();
        }
        await expect(action).toBeEnabled();
        await action.click();
        const picker = page.getByRole("dialog", { name: "Get a second opinion" });
        const provider = picker.getByLabel("Provider", { exact: true });
        const send = picker.getByRole("button", { name: "Ask for a second opinion" });
        await expect(picker).toBeInViewport();
        if (width === 390) assert.ok(((await send.boundingBox())?.height ?? 0) >= 44);
        await expect(send).toBeDisabled();
        await expect(provider.locator("option")).toHaveText(["Choose a provider", "Claude Code", "Codex"]);
        await provider.selectOption("claude");
        const model = picker.getByLabel("Model", { exact: true });
        await expect(model.locator("option")).toHaveText(["Choose a model", "Other Claude model"]);
        await expect(send).toBeDisabled();
        await provider.selectOption("codex");
        await model.selectOption(secondModel.model);
        await picker.getByLabel("Effort", { exact: true }).selectOption(secondModel.effort);
        await send.click();
        if (!fails) {
          await expect(picker.getByRole("alert")).toContainText("Try again");
          await send.click();
        }
        await expect(picker).toHaveCount(0);
        const result = page.getByRole("link", { name: "Second opinion", exact: true });
        await expect(result).toHaveAttribute("href", `#doc-question-${first.id}`);
        assert.equal(requests.length, fails ? 1 : 2);
        const submitted = requests[0];
        assert.ok(submitted);
        assert.match(submitted.idempotency_key, /^[0-9a-f-]{36}$/);
        assert.deepEqual(submitted.model, secondModel);
        if (!fails) assert.deepEqual(requests[1], submitted);
        finish();
        await live.notice();
        const turns = page
          .getByRole("region", { name: "Conversation" })
          .getByRole("listitem")
          .filter({
            has: page.getByRole("link", { name: "Second opinion", exact: true }),
          });
        const firstAnswer = page.getByText(first.answer.text, { exact: true });
        const firstCredit = page.getByText("Answered by Claude Code · example-first", { exact: true });
        const firstLink = page.getByRole("link", { name: firstEvidence.label, exact: true });
        for (const reload of [false, true]) {
          if (reload) await page.reload();
          await expect(firstAnswer).toBeVisible();
          await expect(firstCredit).toBeVisible();
          await expect(firstLink).toHaveAttribute("href", firstEvidence.href);
          await expect(turns.getByRole("link", { name: firstEvidence.label, exact: true })).toHaveCount(0);
          if (fails) {
            await expect(turns.getByText("The second model could not finish.")).toBeVisible();
            await expect(turns.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
          } else {
            await expect(turns.getByText("The second model found a different example deal.")).toBeVisible();
            await expect(turns.getByText("Answered by Codex · example-second", { exact: true })).toBeVisible();
            await expect(turns.getByRole("link", { name: secondEvidence.label, exact: true })).toHaveAttribute(
              "href",
              secondEvidence.href,
            );
            await expect(turns.getByRole("button", { name: /save|allow|approve/i })).toHaveCount(0);
          }
          await expect(page.locator(".doc-chat__question").filter({ hasText: question })).toHaveCount(1);
        }
      });
    }
  }
}

test("Ask Doc shows the exact preference and scope before confirmation", async (t) => {
  const proposal = {
    kind: "preference",
    key: "draft_length",
    label: "Draft length",
    scope: "personal",
    value: "short",
    value_label: "Short",
  };
  const turn = {
    ...answeredTurn,
    idempotency_key: "00000000-0000-4000-8000-000000000003",
    answer: { kind: "answer", text: "Confirm to change your Doc preference.", sources: [], proposal },
  };
  const writes: { idempotency_key: string; edits: unknown }[] = [];
  const result = { kind: "preference" };
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case `/api/engine/doc/conversations/${id}`:
        return Response.json({ conversation, turns: [{ ...turn, confirmation: writes.length > 1 ? result : null }] });
      case confirmationPath:
        writes.push(await request.json());
        return writes.length === 1 ? Response.json({}, { status: 503 }) : Response.json({ result });
      default:
        return Response.json({}, { status: 404 });
    }
  });

  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText("Draft length · Short · Personal")).toBeVisible();
  assert.equal(writes.length, 0);
  await page.getByRole("button", { name: "Confirm" }).click();
  await page.getByRole("button", { name: "Retry save" }).click();
  await expect(page.getByText("Saved preference · Draft length · Short · Personal")).toBeVisible();
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.deepEqual(writes[0]?.edits, {});
  await page.reload();
  await expect(page.getByText("Saved preference · Draft length · Short · Personal")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm" })).toHaveCount(0);
});

test("Settings saves the shared format and resets it to the named default", async (t) => {
  const options = [
    { value: "side_by_side_table", label: "Side-by-side table" },
    { value: "one_section_per_deal", label: "One section per deal" },
  ];
  type Write = { key: string; value: string | null; idempotency_key: string };
  const writes: Write[] = [];
  let saved: string | null = null;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      if (new URL(request.url).pathname !== "/api/engine/doc/preferences") return Response.json({}, { status: 404 });
      if (request.method === "POST") {
        assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
        const body: Write = await request.json();
        writes.push(body);
        saved = body.value;
        if (writes.length === 1) return Response.json({}, { status: 503 });
        return Response.json({ ok: true });
      }
      return Response.json({
        preferences: [
          {
            key: "deal_comparison_format",
            label: "Deal comparison format",
            scope: "team",
            value: saved ?? "side_by_side_table",
            default_value: "side_by_side_table",
            options,
            saved: saved !== null,
          },
          {
            key: "draft_length",
            label: "Draft length",
            scope: "personal",
            value: "standard",
            default_value: "standard",
            saved: false,
            options: [
              { value: "standard", label: "Standard" },
              { value: "short", label: "Short" },
              { value: "detailed", label: "Detailed" },
            ],
          },
        ],
      });
    },
    undefined,
    { settings: true },
  );

  await page.goto(`${origin}/settings?mode=live`);
  const section = page.getByRole("region", { name: "Doc preferences" });
  const format = section.getByRole("combobox", { name: "Deal comparison format" });
  const length = section.getByRole("combobox", { name: "Draft length" });
  const save = section.getByRole("button", { name: "Save deal comparison format" });
  await expect(format).toHaveValue("side_by_side_table");
  await expect(length).toHaveValue("standard");
  await expect(length.locator("option")).toHaveText(["Standard", "Short", "Detailed"]);
  await format.selectOption("one_section_per_deal");
  assert.equal(writes.length, 0);
  await save.click();
  await expect(section.getByRole("status")).toHaveText("Couldn’t save the preference. Try again.");
  await save.click();
  await expect(section.getByRole("status")).toHaveText("Preference saved.");
  assert.deepEqual(writes[0], writes[1]);
  await page.reload();
  await expect(format).toHaveValue("one_section_per_deal");
  await section.getByRole("button", { name: "Reset deal comparison format" }).click();
  await expect(format).toHaveValue("side_by_side_table");
  await expect(section.getByRole("status")).toHaveText("Default restored.");
  await expect(length).toHaveValue("standard");
  assert.deepEqual(
    writes.map(({ key, value }) => [key, value]),
    [
      ["deal_comparison_format", "one_section_per_deal"],
      ["deal_comparison_format", "one_section_per_deal"],
      ["deal_comparison_format", null],
    ],
  );
});

const approval = {
  id: "00000000-0000-4000-8000-000000000013",
  capability: "file_write",
  target: "/fixture/marker.txt",
  limits: "Later writes may replace the contents of this exact file.",
  file_write: { byte_count: 12, sha256: "a".repeat(64), text: "DOC-TRACE-OK" },
};

test("Ask Doc offers an exact binary approval download and withholds approval without it", async (t) => {
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]);
  let exactPreview = true;
  const binaryApproval = {
    ...approval,
    target: "/fixture/marker.docx",
    file_write: {
      byte_count: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      base64: bytes.toString("base64"),
    },
  };
  const { page, origin } = await docChatFixture(t, (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({
          conversation,
          turns: [
            {
              ...answeredTurn,
              idempotency_key: answeredTurn.id,
              state: "working",
              answer: null,
              approval: exactPreview ? binaryApproval : { ...binaryApproval, file_write: undefined },
            },
          ],
        });
      default:
        return Response.json({}, { status: 404 });
    }
  });

  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const card = page.getByRole("region", { name: "Approve Doc action" });
  const downloadLink = card.getByRole("link", { name: "Download exact file" });
  const [download] = await Promise.all([page.waitForEvent("download"), downloadLink.click()]);
  assert.equal(download.suggestedFilename(), "marker.docx");
  assert.deepEqual(await readFile(await download.path()), bytes);
  await expect(card.getByRole("button", { name: "Approve" })).toBeEnabled();

  exactPreview = false;
  await page.reload();
  await expect(card.getByRole("button", { name: "Approve" })).toBeDisabled();
  await expect(card.getByRole("status")).toHaveText("The exact file preview is unavailable.");
  await expect(card.getByRole("button", { name: "Deny" })).toBeEnabled();
  await expect(downloadLink).toHaveCount(0);
});

test("Ask Doc shows a live action scope and keeps an approval decision over stale reads", async (t) => {
  const writes: unknown[] = [];
  let approvalRequested = false;
  let holdReads = false;
  let heldReads = 0;
  const staleRead = Promise.withResolvers<void>();
  const freshRead = Promise.withResolvers<void>();
  t.after(() => {
    staleRead.resolve();
    freshRead.resolve();
  });
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath: {
        const pendingApproval = approvalRequested && writes.length < 2 ? approval : null;
        if (holdReads) {
          heldReads++;
          await (heldReads === 1 ? staleRead.promise : freshRead.promise);
        }
        return Response.json({
          conversation,
          turns: [
            {
              ...answeredTurn,
              idempotency_key: "00000000-0000-4000-8000-000000000003",
              state: "working",
              answer: null,
              approval: pendingApproval,
            },
          ],
        });
      }
      case `/api/engine/doc/approvals/${approval.id}/decision`:
        assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
        writes.push(await request.json());
        return writes.length === 1
          ? Response.json({}, { status: 503 })
          : Response.json({ result: { id: approval.id, decision: "approve" } });
      default:
        return Response.json({}, { status: 404 });
    }
  });

  await pausedClock(page, new Date(created_at));
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  await expect(page.getByText(/^Doc is working · /)).toBeVisible();
  const card = page.getByRole("region", { name: "Approve Doc action" });
  await expect(card).toHaveCount(0);
  approvalRequested = true;
  await live.notice();
  await expect(card.getByText("File write")).toBeVisible();
  await expect(card.getByText(approval.target)).toBeVisible();
  await expect(card.getByText(approval.limits)).toBeVisible();
  await expect(card.getByText("Write 12 bytes now.")).toBeVisible();
  await expect(card.getByText("DOC-TRACE-OK", { exact: true })).toBeVisible();
  assert.equal(writes.length, 0);
  await card.getByRole("button", { name: "Approve" }).click();
  const retry = card.getByRole("button", { name: "Retry approval" });
  await expect(retry).toBeEnabled();
  holdReads = true;
  await live.notice();
  await expect.poll(() => heldReads).toBe(1);
  await retry.click();
  await expect(card).toHaveCount(0);
  staleRead.resolve();
  await expect.poll(() => heldReads).toBe(2);
  await expect(card).toHaveCount(0);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.match(JSON.stringify(writes[0]), /"decision":"approve"/);
});

test("Settings revokes the exact Doc grant", async (t) => {
  let revoked = false;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/grants":
          return Response.json({ grants: revoked ? [] : [approval] });
        case `/api/engine/doc/grants/${approval.id}/revoke`:
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          assert.equal(request.method, "POST");
          assert.match(JSON.stringify(await request.json()), /"idempotency_key":/);
          revoked = true;
          return Response.json({ result: { id: approval.id } });
        default:
          return Response.json({}, { status: 404 });
      }
    },
    undefined,
    { settings: true },
  );

  await page.goto(`${origin}/settings?mode=live`);
  const grants = page.getByRole("region", { name: "Doc approvals" });
  await expect(grants.getByText(approval.target)).toBeVisible();
  await expect(grants.getByText(approval.limits)).toBeVisible();
  await grants.getByRole("button", { name: "Revoke" }).click();
  await expect(grants.getByText("No active approvals.")).toBeVisible();
  assert.ok(revoked);
});

test("Settings shows the linked Mac's reported folder and refreshes after it is cleared", async (t) => {
  const canonical_root = "/fixture/Example Synced Folder";
  let localFolder: object | undefined = {
    link_id: id,
    canonical_root,
    status: "ready",
  };
  const { page, origin } = await docChatFixture(
    t,
    (request) =>
      new URL(request.url).pathname === "/api/engine/doc/link"
        ? Response.json({ status: "ready", local_folder: localFolder })
        : Response.json({}, { status: 404 }),
    undefined,
    { settings: true },
  );

  await page.goto(`${origin}/settings?mode=live`);
  const card = page.getByRole("region", { name: "Doc link", exact: true });
  await expect(card.getByText(canonical_root)).toBeVisible();
  await expect(card.getByText("Ready", { exact: true })).toBeVisible();
  localFolder = undefined;
  await card.getByRole("button", { name: "Refresh Doc status" }).click();
  await expect(card.getByText(/No synced folder reported/)).toBeVisible();
  await expect(card.getByText(canonical_root)).toHaveCount(0);
});

const shareId = "00000000-0000-4000-8000-000000000402";
const sharePartnerId = "00000000-0000-4000-8000-000000000403";
const continuedChatId = "00000000-0000-4000-8000-000000000404";
const shareDealHref = `/deals?deal=${id}`;
const shareKnowledgeId = "00000000-0000-4000-8000-000000000701";
const shareKnowledgeHref = `/api/engine/knowledge/${shareKnowledgeId}/3`;
const shareKnowledgeLink = `/knowledge?item=${shareKnowledgeId}&version=3`;
const sharedGuidance = {
  ref: { kind: "knowledge", id: shareKnowledgeId },
  version: 3,
  label: "Example tour guidance",
  href: shareKnowledgeHref,
};
const shareTurn = {
  id: answeredTurn.id,
  created_at,
  question: "What can we share about the example deal?",
  answer: {
    kind: "answer",
    text: "The example deal is open. See https://example.test/private-review for context.",
    sources: [
      { ref: { kind: "deal", id }, label: "Example Deal", href: shareDealHref },
      { ref: { kind: "email", id }, label: "Example email", href: "" },
    ],
    proposal: null,
  },
};
const laterShareTurn = {
  ...shareTurn,
  id: continuedChatId,
  question: "What about the later example?",
  answer: { ...shareTurn.answer, text: "Later approved details.", sources: [sharedGuidance] },
};
const oldShareToken = "a".repeat(64);
const currentShareToken = "b".repeat(64);
const sharedPath = `/api/engine/doc/shares/${shareId}`;
const ownerSharesPath = `/api/engine/doc/conversations/${id}/shares`;

function projectedCopy(review_token: string, turns = [shareTurn], withheld_turn_count = 1) {
  return Response.json({ read_only: true, turns, withheld_turn_count, review_token });
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`Doc share owner previews, reviews a stale update, and revokes at ${width} ${theme}`, async (t) => {
      let active = false;
      let previews = 0;
      const writes: Array<[string, unknown]> = [];
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          const { pathname } = new URL(request.url);
          if (request.method === "POST") {
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            writes.push([pathname, await request.json()]);
            if (pathname === `${ownerSharesPath}/preview`) {
              previews += 1;
              if (previews === 1) return projectedCopy(oldShareToken);
              if (previews === 2) return projectedCopy(currentShareToken, [shareTurn, laterShareTurn], 2);
              return projectedCopy(currentShareToken, [], 3);
            }
            if (pathname === ownerSharesPath) {
              if (writes.filter(([path]) => path === ownerSharesPath).length === 1) {
                return Response.json({ error: "version_conflict" }, { status: 409 });
              }
              active = true;
              return Response.json({ share_id: shareId }, { status: 201 });
            }
            if (pathname === `${sharedPath}/revoke`) {
              active = false;
              return Response.json({ share_id: shareId, revoked_at: created_at });
            }
          }
          switch (pathname) {
            case "/api/engine/doc/conversations":
              return Response.json({ conversations: [conversation], next_before: null });
            case `/api/engine/doc/conversations/${id}`:
              return Response.json({ conversation, turns: [{ ...answeredTurn, idempotency_key: id }] });
            case ownerSharesPath:
              return Response.json({
                recipients: [{ id: sharePartnerId, name: "Dell" }],
                shares: active ? [{ share_id: shareId, recipient_user_id: sharePartnerId, created_at }] : [],
              });
            case "/api/engine/doc/shares":
              return Response.json({ shares: [] });
            default:
              return Response.json({}, { status: 404 });
          }
        },
        () => "joe",
        { viewport: { width, height }, hasTouch: width === 390 },
      );
      await page.addInitScript((value) => {
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
        );
      }, theme);
      await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await page.getByRole("button", { name: "Share read-only copy" }).click({ timeout: 4000 });
      const dialog = page.getByRole("dialog", { name: "Share read-only copy" });
      const confirm = dialog.getByRole("button", { name: "Confirm share" });
      await dialog.getByRole("button", { name: "Preview for Dell" }).click();
      await expect(dialog.getByText(shareTurn.question, { exact: true })).toBeVisible();
      await expect(dialog.getByText(shareTurn.answer.text, { exact: true })).toBeVisible();
      await expect(dialog.getByText("1 turn withheld.")).toBeVisible();
      await expect(dialog.getByText(answeredTurn.question, { exact: true })).toHaveCount(0);
      await expect(dialog.getByRole("link", { name: "Example Deal" })).toHaveAttribute("href", shareDealHref);
      assert.deepEqual(writes, [[`${ownerSharesPath}/preview`, { recipient_user_id: sharePartnerId }]]);
      await confirm.click();
      await expect(dialog.getByText("The preview changed. Review it again before sharing.")).toBeVisible();
      await expect(dialog.getByText(laterShareTurn.answer.text)).toBeVisible();
      await expect(dialog.getByRole("link", { name: sharedGuidance.label })).toHaveAttribute(
        "href",
        shareKnowledgeLink,
      );
      await expect(dialog.getByText("2 turns withheld.")).toBeVisible();
      assert.deepEqual(writes.slice(1), [
        [ownerSharesPath, { recipient_user_id: sharePartnerId, review_token: oldShareToken }],
        [`${ownerSharesPath}/preview`, { recipient_user_id: sharePartnerId }],
      ]);
      await confirm.click();
      const revoke = dialog.getByRole("button", { name: "Revoke" });
      await expect(dialog.getByText("Shared with Dell", { exact: true })).toBeVisible();
      await revoke.click();
      await expect(revoke).toHaveCount(0);
      await expect(dialog.getByText("Copy revoked.")).toBeVisible();
      assert.deepEqual(writes.slice(3), [
        [ownerSharesPath, { recipient_user_id: sharePartnerId, review_token: currentShareToken }],
        [`${sharedPath}/revoke`, {}],
      ]);
      await dialog.getByRole("button", { name: "Preview for Dell" }).click();
      await expect(dialog.getByText("No turns are available in this copy.")).toBeVisible();
      await expect(confirm).toBeDisabled();
    });

    test(`Doc share recipient reads, reviews reduced access, and continues privately at ${width} ${theme}`, async (t) => {
      let access = "full";
      let continued = false;
      const writes: unknown[] = [];
      const privateChat = { ...conversation, id: continuedChatId, title: "My private continuation" };
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          switch (new URL(request.url).pathname) {
            case "/api/engine/doc/conversations":
              return Response.json({ conversations: continued ? [privateChat] : [], next_before: null });
            case `/api/engine/doc/conversations/${continuedChatId}`:
              return continued
                ? Response.json({
                    conversation: privateChat,
                    turns: [{ ...answeredTurn, ...shareTurn, idempotency_key: id }],
                  })
                : Response.json({}, { status: 404 });
            case "/api/engine/doc/shares":
              return Response.json({ shares: access === "revoked" ? [] : [{ share_id: shareId, created_at }] });
            case sharedPath:
              if (access === "revoked") return Response.json({ error: "not_found" }, { status: 404 });
              if (access === "empty") return projectedCopy(currentShareToken, [], 3);
              return access === "full"
                ? projectedCopy(oldShareToken, [shareTurn, laterShareTurn])
                : projectedCopy(currentShareToken, [shareTurn], 2);
            case `${sharedPath}/continue`:
              assert.equal(request.headers.get("x-carr-csrf"), "dell-test");
              writes.push(await request.json());
              if (access === "revoked") return Response.json({ error: "not_found" }, { status: 404 });
              if (writes.length === 1) access = "reduced";
              if (writes.length === 1 || access === "empty") {
                return Response.json({ error: "version_conflict" }, { status: 409 });
              }
              continued = true;
              return Response.json({ conversation_id: continuedChatId }, { status: 201 });
            default:
              return Response.json({}, { status: 404 });
          }
        },
        () => "dell",
        { viewport: { width, height }, hasTouch: width === 390 },
      );
      await page.addInitScript((value) => {
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { dell: true } }),
        );
      }, theme);
      await page.goto(`${origin}/doc-chats?mode=live`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      if (width === 390) await page.getByRole("button", { name: "Recent chats", exact: true }).click();
      const copy = page.getByRole("link", { name: /Read-only copy from Joe/ });
      await copy.click({ timeout: 4000 });
      const shareUrl = page.url();
      const readOnly = page.getByRole("region", { name: "Shared conversation" });
      await expect(readOnly.getByText(laterShareTurn.answer.text)).toBeVisible();
      await expect(readOnly.getByText("1 turn withheld.")).toBeVisible();
      await expect(readOnly.getByRole("link", { name: "Example Deal" })).toHaveAttribute("href", shareDealHref);
      await expect(readOnly.getByText("Example email", { exact: true })).toBeVisible();
      await expect(readOnly.getByRole("link", { name: sharedGuidance.label })).toHaveAttribute(
        "href",
        shareKnowledgeLink,
      );
      await expect(readOnly.getByRole("link")).toHaveCount(2);
      await expect(page.getByLabel("Question for Doc")).toHaveCount(0);
      const proceed = readOnly.getByRole("button", { name: "Continue in my own chat" });
      await expect(readOnly.getByRole("button")).toHaveCount(1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await proceed.click();
      await expect(readOnly.getByText("The copy changed. Review it again before continuing.")).toBeVisible();
      await expect(readOnly.getByText(laterShareTurn.answer.text)).toHaveCount(0);
      await expect(readOnly.getByRole("link", { name: sharedGuidance.label })).toHaveCount(0);
      await expect(readOnly.getByText("2 turns withheld.")).toBeVisible();
      assert.deepEqual(writes, [{ review_token: oldShareToken }]);
      await proceed.click();
      await expect(page).toHaveURL(`${origin}/doc-chats?mode=live&chat=${continuedChatId}`);
      await expect(page.getByLabel("Question for Doc")).toBeEnabled();
      await expect(page.getByText(shareTurn.question, { exact: true })).toBeVisible();
      await expect(page.getByText(laterShareTurn.answer.text)).toHaveCount(0);
      assert.deepEqual(writes, [{ review_token: oldShareToken }, { review_token: currentShareToken }]);

      await page.goto(shareUrl);
      await expect(proceed).toBeEnabled();
      access = "empty";
      await proceed.click();
      await expect(readOnly.getByText("No turns are available in this copy.")).toBeVisible();
      await expect(proceed).toBeDisabled();

      access = "reduced";
      await page.reload();
      await expect(proceed).toBeEnabled();
      access = "revoked";
      await proceed.click();
      await expect(readOnly.getByText("Shared conversation unavailable.")).toBeVisible();
      await expect(readOnly.getByText(shareTurn.question, { exact: true })).toHaveCount(0);
      await expect(proceed).toHaveCount(0);
      await page.reload();
      await expect(readOnly.getByText("Shared conversation unavailable.")).toBeVisible();
      await expect(page.getByLabel("Question for Doc")).toHaveCount(0);
    });
  }
}

const emailSkill = { kind: "deal", id: otherId, skill: "requirement_email" };
const approvedRecipients = ["broker-one@example.test", "broker-two@example.test", "broker-three@example.test"] as const;
const emailDraftPath = `/api/engine/doc/email-drafts/${answeredTurn.id}`;
const emailCopyIds = [
  "00000000-0000-4000-8000-000000000081",
  "00000000-0000-4000-8000-000000000082",
  "00000000-0000-4000-8000-000000000083",
];
const emailAttemptIds = [
  "00000000-0000-4000-8000-000000000084",
  "00000000-0000-4000-8000-000000000085",
  "00000000-0000-4000-8000-000000000086",
];
const filedEmailId = "00000000-0000-4000-8000-000000000087";
const emailRetryPath = `/api/engine/reply-drafts/${emailCopyIds[2]}/retry`;

function emailCopies(version: number) {
  return approvedRecipients.map((recipient, index) => ({
    recipient,
    draft_id: emailCopyIds[index],
    attempt_id: emailAttemptIds[index] ?? null,
    version,
    outcome: ["confirmed_sent", "pending", "failed"][index],
    // Eligibility alone must never turn a Pending result into a Retry.
    retry_eligible: index !== 0,
    email_activity_id: index === 0 ? filedEmailId : null,
    refusal_reason: null,
    failure_reason: index === 2 ? "Outlook was unavailable before submitting." : null,
  }));
}

function newEmailCard() {
  const copies: ReturnType<typeof emailCopies> = [];
  return {
    id: answeredTurn.id,
    conversation_id: id,
    mailbox_user_id: id,
    target_kind: "deal",
    target_id: otherId,
    recipients: ["initial@example.test"],
    subject: "Initial subject",
    body: "Initial body",
    version: 1,
    approved: false,
    copies,
  };
}

function emailTurn<T extends { recipients: string[]; subject: string; body: string }>(card: T) {
  return {
    ...answeredTurn,
    idempotency_key: id,
    context: emailSkill,
    email_draft: card,
    answer: {
      kind: "answer",
      text: "Review this draft.",
      sources: [{ ref: { kind: "deal", id: otherId }, label: "Example Deal", href: `/deals?deal=${otherId}` }],
      proposal: {
        kind: "new_email",
        recipients: card.recipients,
        subject: card.subject,
        body: card.body,
        target: { ref: { kind: "deal", id: otherId }, label: "Example Deal", href: `/deals?deal=${otherId}` },
      },
    },
  };
}

for (const width of [1440, 1280, 390]) {
  for (const theme of ["light", "dark"]) {
    test(`Reach out edits and files on the exact lead at ${width}px in ${theme}`, async (t) => {
      const name = "Dr. Example Outreach";
      const first = { ...lead(1, { doctor_name: name, owner: "joe" }), party_id: otherId };
      const second = { ...lead(2, { doctor_name: name, owner: "joe" }), party_id: editedChatId };
      const leads = [first, second];
      const chat = { ...conversation, title: "Reach out for this lead" };
      const skillTitle = `Reach out for ${name}`;
      const skill = { kind: "lead", id: first.party_id, skill: "lead_outreach" };
      const source = { ref: { kind: "lead", id: first.party_id }, label: name, href: `/leads?lead=${first.party_id}` };
      let draft = { ...newEmailCard(), target_kind: "lead", target_id: first.party_id };
      let filing: { leadId: string; subject: string; body: string } | undefined;
      const launchKeys: string[] = [];
      const checkRetry = width === 390 && theme === "dark";
      const successfulLaunches = () => launchKeys.length - (checkRetry ? 1 : 0);
      const edited = {
        recipients: [...approvedRecipients],
        subject: "Edited outreach subject",
        body: "Edited outreach body.",
      };
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          const { pathname, searchParams } = new URL(request.url);
          if (pathname === "/api/engine/marketing/inquiries") {
            return Response.json({ inquiries: [] });
          }
          if (pathname === "/api/engine/leads") {
            const result = { ...workspace(), leads };
            const requested = searchParams.get("lead_id");
            const exact = leads.find((row) => row.id === requested || row.party_id === requested);
            if (!exact) return Response.json(result);
            const filed =
              filing?.leadId === exact.party_id
                ? [
                    {
                      id: emailAttemptIds[0],
                      kind: "email_out",
                      occurred_at: created_at,
                      summary: filing.subject,
                      detail: "Another message with the same subject.",
                    },
                    {
                      id: filedEmailId,
                      kind: "email_out",
                      occurred_at: created_at,
                      summary: filing.subject,
                      detail: filing.body,
                    },
                  ]
                : [];
            return Response.json({ ...result, detail: { ...detail(exact), id: requested, correspondence: filed } });
          }
          if (pathname === "/api/engine/home/inbox") {
            const empty = { count: 0, items: [] };
            return Response.json({
              ok: true,
              schema_version: "home-inbox.v6",
              reminders: empty,
              inbox: empty,
              waiting: empty,
            });
          }
          if (pathname === "/api/engine/quiet-follow-ups") return Response.json(emptyQuietFollowUps());
          const leadVisitMatch = /^\/api\/engine\/records\/lead\/([^/]+)\/visits$/.exec(pathname);
          if (leadVisitMatch) {
            const recordId = leadVisitMatch[1];
            return Response.json(
              request.method === "GET"
                ? {
                    record_kind: "lead",
                    record_id: recordId,
                    baseline: false,
                    last_seen_change_id: "1",
                    last_seen_at: created_at,
                    baseline_established_at: created_at,
                    snapshot_change_id: "1",
                    snapshot_receipt: `receipt-lead-${recordId}`,
                    unseen_count: 0,
                    has_more: false,
                    changed_fields: [],
                    changes: [],
                  }
                : {
                    ok: true,
                    record_kind: "lead",
                    record_id: recordId,
                    baseline_established: false,
                    last_seen_change_id: "1",
                    last_seen_at: created_at,
                    baseline_established_at: created_at,
                    acknowledged_count: 0,
                  },
            );
          }
          if (pathname.includes("/skill-sessions/")) {
            assert.equal(pathname, `/api/engine/doc/skill-sessions/lead/${first.party_id}/lead_outreach`);
            if (request.method === "POST") {
              assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
              const { idempotency_key, ...rest } = await request.json();
              assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
              assert.deepEqual(rest, {});
              launchKeys.push(idempotency_key);
              if (checkRetry && launchKeys.length === 1) {
                return Response.json({
                  skill: skill.skill,
                  title: skillTitle,
                  record: { ...source, ref: { kind: "lead", id: second.party_id } },
                  conversation_id: chat.id,
                  state: "working",
                  completed_at: null,
                });
              }
            } else {
              assert.equal(request.method, "GET");
              assert.equal(successfulLaunches(), 1);
            }
            return Response.json({
              skill: skill.skill,
              title: skillTitle,
              record: source,
              conversation_id: chat.id,
              state: "working",
              completed_at: null,
            });
          }
          if (pathname === "/api/engine/doc/conversations")
            return Response.json({ conversations: successfulLaunches() > 0 ? [chat] : [], next_before: null });
          if (pathname === detailPath) {
            assert.equal(successfulLaunches(), 1);
            const turn = emailTurn(draft);
            return Response.json({
              conversation: chat,
              turns: [
                {
                  ...turn,
                  context: skill,
                  question: chat.title,
                  answer: { ...turn.answer, sources: [source], proposal: { ...turn.answer.proposal, target: source } },
                },
              ],
            });
          }
          if (pathname === emailDraftPath) return Response.json(draft);
          if (pathname === `${emailDraftPath}/approval`) {
            assert.equal(request.method, "POST");
            assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
            assert.equal(filing, undefined);
            const { idempotency_key, version, ...values } = await request.json();
            assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
            assert.equal(version, draft.version);
            assert.deepEqual(values, edited);
            filing = { leadId: draft.target_id, subject: edited.subject, body: edited.body };
            draft = { ...draft, ...edited, approved: true, version: 2, copies: emailCopies(2) };
            return Response.json(draft);
          }
          if (pathname === "/api/engine/doc/link") return Response.json({ status: "ready", backend: "codex" });
          if (pathname === "/api/engine/doc/shares") return Response.json({ shares: [] });
          if (pathname === "/api/engine/home/today")
            return Response.json({
              ok: true,
              schema_version: "home-today.v1",
              today: "2026-01-01",
              viewer: "joe",
              meetings: { state: "empty", items: [] },
            });
          return new Response(null, { status: 404 });
        },
        undefined,
        { viewport: { width, height: 900 }, hasTouch: width === 390 },
      );
      await page.route("https://fonts.googleapis.com/**", (route) =>
        route.fulfill({ contentType: "text/css", body: "" }),
      );
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(`${message.location().url}: ${message.text()}`);
      });
      page.on("response", (response) => {
        if (response.status() === 404) errors.push(response.url());
      });
      await page.addInitScript((value) => {
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
        );
      }, theme);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      await page.goto(`${origin}/leads?mode=live`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.getByRole("button", { name, exact: true })).toHaveCount(2);
      const firstCard = page.locator(`[data-lead-id="${first.id}"]`);
      const pick = firstCard.getByRole("button", { name, exact: true });
      if ((await pick.getAttribute("aria-pressed")) !== "true") await pick.click();
      await expect(page.locator("#openLeadPage")).toHaveAttribute("href", new RegExp(`lead=${first.id}`));
      const reach = page.locator("#leadDetail").getByRole("button", { name: "Reach out" });
      await expect(reach).toBeVisible({ timeout: 2500 });
      assert.ok(await fits());
      if (width === 390) {
        const box = await reach.boundingBox();
        assert.ok(box && box.height >= 44 && box.width >= 44);
      }
      await reach.click();
      if (checkRetry) {
        await expect(
          page.locator("#leadDetail").getByRole("status").filter({ hasText: "Couldn’t open Ask Doc" }),
        ).toBeVisible();
        assert.equal(new URL(page.url()).pathname, "/leads");
        await reach.click();
      }
      const companion = page.locator("#docCompanion");
      await expect(companion.getByRole("link", { name: "Open full Ask Doc" })).toHaveAttribute(
        "href",
        new RegExp(`chat=${chat.id}`),
      );
      assert.equal(new URL(page.url()).pathname, "/leads");
      await expect(companion).toContainText(skillTitle);
      await expect(page.getByRole("link", { name: `Started from ${name}` })).toHaveAttribute("href", source.href);
      if (checkRetry) assert.deepEqual(launchKeys, [launchKeys[0], launchKeys[0]]);
      const card = page.getByRole("region", { name: "Email draft" });
      const to = card.getByLabel("To", { exact: true });
      const subject = card.getByLabel("Subject", { exact: true });
      const body = card.getByLabel("Body", { exact: true });
      const approve = card.getByRole("button", { name: "Approve and send" });
      await to.fill(edited.recipients.join(", "));
      await subject.fill(edited.subject);
      await body.fill(edited.body);
      if (width === 390) {
        await animationsSettled(page);
        for (const control of [to, subject, body, approve]) {
          const box = await control.boundingBox();
          assert.ok(box && box.height >= 44 && box.width >= 44);
        }
      }
      await approve.click();
      const sent = card.getByRole("link", { name: "Confirmed sent" });
      await expect(sent).toHaveAttribute("href", `${source.href}&email=${filedEmailId}`);
      await expect(card.getByText("Pending", { exact: true })).toBeVisible();
      await expect(card.getByText("Failed", { exact: true })).toBeVisible();
      if (width === 390) {
        const box = await sent.boundingBox();
        assert.ok(box && box.height >= 44 && box.width >= 44);
      }
      assert.ok(await fits());
      await mkdir("out/test-artifacts/lead-outreach", { recursive: true });
      await page.screenshot({ path: `out/test-artifacts/lead-outreach/doc-${width}-${theme}.png` });

      await sent.click();
      const filedEntry = page.locator(`#leadDetail details[data-entry-key="${filedEmailId}"]`);
      await expect(filedEntry.getByText(edited.body)).toBeVisible();
      await expect(filedEntry.getByText("Details", { exact: true })).toBeFocused();
      await expect(page.getByText("Another message with the same subject.")).toBeHidden();
      assert.ok(await fits());
      await page.screenshot({ path: `out/test-artifacts/lead-outreach/filed-${width}-${theme}.png` });
      await page.getByRole("button", { name: "Close lead details" }).click();
      await page.locator(`[data-lead-id="${second.id}"]`).getByRole("button", { name, exact: true }).click();
      await expect(page.getByText("No captured correspondence", { exact: true })).toBeVisible();
      await expect(filedEntry).toHaveCount(0);
      assert.deepEqual(errors, []);
    });
  }
}

for (const width of [1440, 1280, 390]) {
  for (const theme of ["light", "dark"]) {
    test(`Vendor outreach reopens and files on the exact vendor at ${width}px in ${theme}`, async (t) => {
      const vendorId = "00000000-0000-4000-8000-000000000001";
      const canonicalId = "00000000-0000-4000-8000-000000000003";
      const name = "Example Equipment";
      const title = `Email to ${name}`;
      const vendorHref = `/vendors?record=${canonicalId}`;
      const detailHref = `/vendors?record=${vendorId}&mode=live`;
      const skill = { kind: "vendor", id: canonicalId, skill: "vendor_outreach" };
      const skillPath = `/api/engine/doc/skill-sessions/vendor/${canonicalId}/vendor_outreach`;
      const source = { ref: { kind: "vendor", id: canonicalId }, label: name, href: vendorHref };
      const contacts = [
        { contact_id: "00000000-0000-4000-8000-000000000061", name: "Example Ada", email: "ada@example.test" },
        { contact_id: "00000000-0000-4000-8000-000000000062", name: "Example Jo", email: "jo@example.test" },
      ] as const;
      const hold = "Example contact requested a pause.";
      let state = "idle";
      let readiness = "ready";
      let approvalHeld = false;
      let emailSaved = false;
      const newContact = width === 390 && theme === "dark";
      const chooseContact = width === 1280 && theme === "dark";
      const firstCopy = {
        draft_id: "00000000-0000-4000-8000-000000000081",
        attempt_id: "00000000-0000-4000-8000-000000000084",
        version: 2,
      };
      const outcomes = [
        {
          ...firstCopy,
          recipient: contacts[0].email,
          outcome: "failed",
          retry_eligible: true,
          email_activity_id: null,
          refusal_reason: "recipient_blocked",
          failure_reason: hold,
        },
        {
          ...firstCopy,
          draft_id: "00000000-0000-4000-8000-000000000082",
          attempt_id: "00000000-0000-4000-8000-000000000085",
          recipient: contacts[1].email,
          outcome: "confirmed_sent",
          retry_eligible: false,
          email_activity_id: filedEmailId,
          refusal_reason: null,
          failure_reason: null,
        },
      ];
      const copies: typeof outcomes = [];
      const recipients: string[] = [contacts[0].email];
      let draft = {
        ...newEmailCard(),
        copies,
        target_kind: "vendor",
        target_id: canonicalId,
        recipients,
      };
      let launches = 0;
      const sends: string[] = [];
      const commands: unknown[] = [];
      const outreach = () => ({
        state,
        readiness,
        conversation_id: launches ? id : null,
        completed_at: state === "done" ? "2026-10-01T16:30:00Z" : null,
        hold_reason: readiness === "blocked" ? hold : null,
        eligible_contacts: readiness === "ready" ? contacts : [],
      });
      const { page, origin } = await docChatFixture(
        t,
        async (request) => {
          const url = new URL(request.url);
          const path = url.pathname;
          if (path === `/api/engine/vendors/${canonicalId}/emails/${filedEmailId}`) {
            assert.deepEqual(sends, [contacts[1].email]);
            return Response.json({
              thread: [{ activity_id: filedEmailId, happened_at: created_at, body: draft.body, folded: "" }],
            });
          }
          if (path.startsWith("/api/engine/vendors")) {
            url.pathname = path.replace("/api/engine", "/api/v1/business");
            const payload = directoryFixture(url.href);
            if (path.endsWith(vendorId) || path.endsWith(canonicalId)) {
              assert.ok(payload.record && typeof payload.record === "object");
              const person = (id: string, name: string, email: string | null) => ({
                company: { id: canonicalId, name: source.label },
                contact: { id, name, email, phone: null, cell: null },
                office: null,
                research: { status: "not_researched", finding_id: null, observed_at: null, expires_on: null },
              });
              const people = [person(contacts[0].contact_id, contacts[0].name, emailSaved ? contacts[0].email : null)];
              if (chooseContact || readiness !== "no_email")
                people.push(
                  person(
                    "00000000-0000-4000-8000-000000000089",
                    "Example held contact",
                    readiness === "no_email" ? null : "held@example.test",
                  ),
                );
              Object.assign(payload.record, {
                name,
                party_id: canonicalId,
                outreach: outreach(),
                people: newContact && !emailSaved ? [] : people,
              });
            }
            return Response.json(payload);
          }
          if (path === "/api/engine/parties" && request.method === "POST") {
            assert.ok(newContact);
            const { idempotency_key, ...contact } = await request.json();
            assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
            assert.deepEqual(contact, {
              kind: "person",
              company_id: canonicalId,
              name: contacts[0].name,
              email: contacts[0].email,
            });
            emailSaved = true;
            readiness = "ready";
            return Response.json({ party_id: contacts[0].contact_id });
          }
          if (path === `/api/engine/parties/${contacts[0].contact_id}`) {
            if (request.method === "POST") {
              const { idempotency_key, email } = await request.json();
              assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
              assert.deepEqual(email, { from: null, to: contacts[0].email });
              emailSaved = true;
              readiness = "ready";
            }
            return Response.json({
              party_id: contacts[0].contact_id,
              name: contacts[0].name,
              email: emailSaved ? contacts[0].email : null,
            });
          }
          if (path === `/api/engine/parties/${canonicalId}`)
            return Response.json({ vendor: { relationship_level: 3, disposition: null } });
          if (path === skillPath) {
            if (request.method === "POST") {
              assert.equal(state, "idle");
              assert.equal(readiness, "ready");
              assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
              const { idempotency_key, ...rest } = await request.json();
              assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
              assert.deepEqual(rest, {});
              launches++;
              state = "working";
            }
            return Response.json({ skill: skill.skill, title, record: source, ...outreach() });
          }
          if (path === "/api/engine/doc/conversations")
            return Response.json({ conversations: [conversation], next_before: null });
          if (path === detailPath) {
            const turn = emailTurn(draft);
            return Response.json({
              conversation,
              turns: [
                {
                  ...turn,
                  context: skill,
                  question: title,
                  answer: { ...turn.answer, sources: [source], proposal: { ...turn.answer.proposal, target: source } },
                },
              ],
            });
          }
          if (path === emailDraftPath) return Response.json(draft);
          if (path === `${emailDraftPath}/approval`) {
            const { idempotency_key, version, recipients, subject, body } = await request.json();
            assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
            assert.equal(version, draft.version);
            commands.push({ recipients, subject, body });
            if (approvalHeld)
              return Response.json(
                { error: "draft_changed", reason: "recipient_blocked", hold_reason: hold },
                { status: 409 },
              );
            assert.deepEqual(recipients, [contacts[0].email, contacts[1].email]);
            sends.push(contacts[1].email);
            draft = {
              ...draft,
              recipients,
              subject,
              body,
              approved: true,
              version: version + 1,
              copies: outcomes,
            };
            return Response.json({
              ...draft,
              copies: draft.copies.map((copy) => ({
                ...copy,
                outcome: "pending",
                attempt_id: null,
                retry_eligible: false,
                email_activity_id: null,
                refusal_reason: null,
                failure_reason: null,
              })),
            });
          }
          return Response.json({});
        },
        undefined,
        { settings: true, viewport: { width, height: 900 }, hasTouch: width === 390 },
      );
      await page.route("https://fonts.googleapis.com/**", (route) =>
        route.fulfill({ contentType: "text/css", body: "" }),
      );
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() !== "error") return;
        if (message.location().url.endsWith(`${emailDraftPath}/approval`) && message.text().includes("409")) return;
        errors.push(message.text());
      });
      page.on("response", (response) => {
        if (response.status() === 404) errors.push(response.url());
      });
      await page.addInitScript((value) => {
        document.addEventListener("securitypolicyviolation", (event) => {
          if (event.blockedURI === "eval") console.error("Vendor outreach attempted to evaluate JavaScript");
        });
        localStorage.setItem(
          "doctorcre.visual-preferences",
          JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
        );
      }, theme);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      const vendor = page.locator("#recordPanel");
      const launch = vendor.getByRole("button", { name: "Draft email", exact: true });
      readiness = "no_email";
      await page.goto(origin + detailHref);
      await expect(vendor.getByText("No email on file")).toBeVisible({ timeout: 3000 });
      const addEmail = chooseContact
        ? vendor.getByText("Add email", { exact: true })
        : vendor.getByRole("button", { name: "Add email", exact: true });
      await expect(addEmail).toBeVisible();
      await expect(launch).toHaveCount(0);
      await addEmail.click();
      if (chooseContact) await vendor.getByRole("button", { name: contacts[0].name }).click();
      const editor = page.getByRole("dialog", {
        name: newContact ? "Add vendor contact" : "Add email for Example Ada",
      });
      if (newContact) await editor.getByRole("textbox", { name: "Name" }).fill(contacts[0].name);
      await editor.getByRole("textbox", { name: "Email" }).fill(contacts[0].email);
      await editor.getByRole("button", { name: newContact ? "Save contact" : "Save email" }).click();
      await expect(launch).toBeVisible();
      assert.ok(emailSaved);
      readiness = "blocked";
      await page.reload();
      await expect(vendor.getByText(hold)).toBeVisible();
      await expect(launch).toHaveCount(0);
      assert.equal(launches, 0);
      readiness = "ready";
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(launch).toBeVisible();
      if (width === 390)
        await expect.poll(async () => (await launch.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      assert.ok(await fits());
      const companion = page.locator("#docCompanion");
      const fullChat = companion.getByRole("link", { name: "Open full Ask Doc" });
      const ask = vendor.getByRole("form", { name: "Ask Doc" });
      await ask.getByRole("textbox").fill("What have we worked on together?");
      await ask.getByRole("button", { name: "Ask Doc" }).click();
      await expect(companion.locator("#docQuestion")).toHaveValue(`About "${name}": What have we worked on together?`);
      assert.equal(new URL(page.url()).pathname, "/vendors");
      assert.equal(launches, 0, "a question does not start email outreach");
      await page.keyboard.press("Escape");
      await expect(companion).toBeHidden();
      await expect(ask.getByRole("textbox")).toHaveValue("What have we worked on together?");
      await launch.click();
      await expect(fullChat).toHaveAttribute("href", new RegExp(`chat=${id}`));
      assert.equal(new URL(page.url()).pathname, "/vendors");
      for (const [active, label] of [
        ["working", /Working/],
        ["idle", /^Draft email$/],
        ["needs_input", /Needs input/],
        ["done", /Done.*Oct 1, 2026/],
      ] as const) {
        state = active;
        await page.goto(origin + detailHref);
        await page.reload();
        await vendor.getByRole("link", { name: label }).click();
        await expect(fullChat).toHaveAttribute("href", new RegExp(`chat=${id}`));
        assert.equal(new URL(page.url()).pathname, "/vendors");
      }
      assert.equal(launches, 1);
      await expect(companion).toContainText(title);
      const card = page.getByRole("region", { name: "Email draft" });
      const ada = card.getByText("Example Ada", { exact: true });
      const jo = card.getByText("Example Jo", { exact: true });
      await expect(ada).toBeVisible();
      await expect(jo).toBeVisible();
      await expect(card.getByRole("checkbox")).toHaveCount(2);
      await expect(card.getByRole("textbox", { name: "To", exact: true })).toHaveCount(0);
      if (width === 390) {
        const joLabel = card.locator("label").filter({ hasText: "Example Jo" });
        await expect.poll(async () => (await joLabel.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      await ada.click();
      await jo.click();
      await card.getByLabel("Subject").fill("Example edited outreach");
      await card.getByLabel("Body", { exact: true }).fill("Example vendor email filed on the exact card.");
      const approve = card.getByRole("button", { name: "Approve and send" });
      approvalHeld = true;
      await approve.click();
      await expect(card.getByRole("alert")).toHaveText(hold);
      assert.deepEqual(sends, []);
      approvalHeld = false;
      await ada.click();
      await approve.click();
      const sent = card.getByRole("link", { name: "Confirmed sent" });
      await expect(sent).toHaveAttribute("href", `${vendorHref}&email=${filedEmailId}`);
      await expect(card.getByRole("listitem").filter({ hasText: contacts[0].email }).getByText(hold)).toBeVisible();
      assert.deepEqual(commands, [
        { recipients: [contacts[1].email], subject: draft.subject, body: draft.body },
        { recipients: [contacts[0].email, contacts[1].email], subject: draft.subject, body: draft.body },
      ]);
      assert.ok(await fits());
      await sent.click();
      await expect(page).toHaveURL(new RegExp(`/vendors\\?record=${canonicalId}&email=${filedEmailId}`));
      await expect(vendor.getByRole("heading", { name: "Conversations" })).toBeVisible();
      await expect(vendor.locator(`[data-vendor-entry="${filedEmailId}"]`).getByText(draft.body)).toBeVisible();
      assert.ok(await fits());
      assert.deepEqual(errors, []);
    });
  }
}

for (const allHeld of [false, true]) {
  test(`Vendor outreach refreshes recipients after ${allHeld ? "a firm hold" : "a contact hold"} at 390px`, async (t) => {
    const skill = { kind: "vendor", id: otherId, skill: "vendor_outreach" };
    const source = {
      ref: { kind: skill.kind, id: skill.id },
      label: "Example Vendor",
      href: `/vendors?record=${skill.id}`,
    };
    const skillPath = `/api/engine/doc/skill-sessions/vendor/${skill.id}/vendor_outreach`;
    const first = { contact_id: id, name: "Example Ada", email: "ada@example.test" };
    const second = { contact_id: answeredTurn.id, name: "Example Jo", email: "jo@example.test" };
    const hold = allHeld ? "Example vendor asked us to pause." : "Example contact asked us to pause.";
    const editedSubject = "Example updated subject";
    let eligible = [first, second];
    let reads = 0;
    let refusals = 0;
    const sends: string[] = [];
    let draft = { ...newEmailCard(), target_kind: skill.kind, target_id: skill.id, recipients: [first.email] };
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath: {
          const turn = emailTurn(draft);
          return Response.json({
            conversation,
            turns: [
              {
                ...turn,
                context: skill,
                answer: { ...turn.answer, sources: [source], proposal: { ...turn.answer.proposal, target: source } },
              },
            ],
          });
        }
        case skillPath:
          assert.equal(request.method, "GET");
          reads++;
          return Response.json({
            skill: skill.skill,
            title: "Email to Example Vendor",
            record: source,
            state: "working",
            conversation_id: id,
            completed_at: null,
            readiness: eligible.length ? "ready" : "blocked",
            hold_reason: eligible.length ? null : hold,
            eligible_contacts: eligible,
          });
        case emailDraftPath:
          return Response.json(draft);
        case `${emailDraftPath}/approval`: {
          const { recipients, subject } = await request.json();
          if (recipients.includes(first.email) || allHeld) {
            refusals++;
            return Response.json(
              { error: "draft_changed", reason: "recipient_blocked", hold_reason: allHeld ? null : hold },
              { status: 409 },
            );
          }
          assert.equal(subject, editedSubject);
          sends.push(...recipients);
          draft = { ...draft, approved: true, recipients, subject };
          return Response.json(draft);
        }
        default:
          return Response.json({});
      }
    });
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const card = page.getByRole("region", { name: "Email draft" });
    const ada = card.getByRole("checkbox", { name: /Example Ada/ });
    const jo = card.getByRole("checkbox", { name: /Example Jo/ });
    const approve = card.getByRole("button", { name: "Approve and send" });
    await expect(ada).toBeChecked();
    await jo.check();
    await card.getByLabel("Subject").fill(editedSubject);
    assert.equal(reads, 1);

    eligible = allHeld ? [] : [second];
    await approve.click();
    await expect(card.getByRole("alert")).toBeVisible();
    assert.equal(refusals, 1);
    assert.deepEqual(sends, []);
    await expect(ada).toHaveCount(0);
    await expect.poll(() => reads).toBe(2);
    await expect(card.getByRole("alert")).toHaveText(hold);
    if (allHeld) {
      await expect(card.getByRole("checkbox")).toHaveCount(0);
      await expect(approve).toBeDisabled();
    } else {
      await expect(jo).toBeChecked();
      await approve.click();
      await expect(approve).toHaveCount(0);
      assert.deepEqual(sends, [second.email]);
    }
  });
}

async function planEmailFixture(
  t: TestContext,
  {
    width = 390,
    height = 844,
    theme = "light",
    outcome = "saved",
  }: { width?: number; height?: number; theme?: string; outcome?: "saved" | "existing" | "skipped" | "blocked" } = {},
) {
  const draft = newEmailCard();
  const existingDeal = { ref: { kind: "deal", id: planDealId }, href: planDealHref, label: "Example existing deal" };
  const emailLine = {
    kind: "requirement_email",
    line_id: "email",
    target: outcome === "existing" ? existingDeal : { line_id: "new-site" },
    fields: { recipients: draft.recipients, subject: draft.subject, body: draft.body },
  };
  const dateLine = { ...planLines[2], target: existingDeal };
  const turn = {
    ...answeredTurn,
    idempotency_key: planKey,
    answer: {
      ...answeredTurn.answer,
      proposal: {
        kind: "save_plan",
        lines:
          outcome === "existing"
            ? [emailLine]
            : [planLines[0], emailLine, ...(outcome === "skipped" ? [dateLine] : [])],
      },
    },
  };
  const requests: {
    confirmations: { idempotency_key: string; edits: unknown }[];
    approvals: unknown[];
    revisions: unknown[];
  } = {
    confirmations: [],
    approvals: [],
    revisions: [],
  };
  let card: typeof draft | null = null;
  let confirmation: object | null = null;
  let revision: object | null = null;
  let draftReadFailed = false;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      switch (path) {
        case "/api/engine/home/today":
          return Response.json({
            ok: true,
            schema_version: "home-today.v1",
            today: "2026-01-01",
            viewer: "joe",
            meetings: { state: "empty", items: [] },
          });
        case "/api/engine/doc/link":
          return Response.json({ status: "ready", backend: "codex" });
        case "/api/engine/doc/shares":
          return Response.json({ shares: [] });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [{ ...turn, confirmation, email_draft: card }, ...(revision ? [revision] : [])],
          });
        case confirmationPath: {
          const command = await request.json();
          requests.confirmations.push(command);
          if (outcome === "saved" && requests.confirmations.length === 1) return Response.json({}, { status: 503 });
          const deal = planReceipt("new-site", "new_deal", planDealId);
          const savedEmail = planReceipt("email", "requirement_email", turn.id);
          const email = { ...savedEmail, result: { ...savedEmail.result, href: emailDraftPath } };
          confirmation = {
            kind: "save_plan",
            lines:
              outcome === "saved"
                ? [
                    {
                      ...deal,
                      result: { ...deal.result, fields: { ...planLines[0].fields, name: "Example Dental West" } },
                    },
                    email,
                  ]
                : outcome === "existing"
                  ? [email]
                  : outcome === "skipped"
                    ? [
                        { line_id: "new-site", status: "skipped" },
                        { line_id: "email", status: "skipped" },
                        planReceipt("inspection", "critical_date", savedId),
                      ]
                    : [
                        { line_id: "new-site", status: "failed", error: "deal_name_exists" },
                        { line_id: "email", status: "blocked" },
                      ],
          };
          if (outcome === "saved" || outcome === "existing") {
            const changes = command.edits.lines.find((line: { line_id: string }) => line.line_id === "email")?.edits;
            card = { ...draft, ...changes, target_id: planDealId };
          }
          return Response.json({ result: confirmation });
        }
        case emailDraftPath:
          if (outcome === "existing" && !draftReadFailed) {
            draftReadFailed = true;
            return Response.json({}, { status: 503 });
          }
          return card ? Response.json(card) : Response.json({}, { status: 404 });
        case "/api/engine/doc/turns": {
          assert.ok(card);
          const command = await request.json();
          requests.revisions.push(command);
          card = { ...card, subject: "Revised plan subject", version: card.version + 1 };
          revision = {
            ...answeredTurn,
            id: continuedChatId,
            position: 2,
            question: command.question,
            idempotency_key: command.idempotency_key,
            context: command.context,
            answer: {
              ...answeredTurn.answer,
              text: "I revised the plan draft.",
              proposal: { kind: "new_email_revision", subject: card.subject },
            },
          };
          return Response.json(
            { conversation_id: id, turn: { ...revision, state: "queued", answer: null } },
            { status: 202 },
          );
        }
        case `${emailDraftPath}/approval`: {
          assert.ok(card);
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          const command = await request.json();
          requests.approvals.push(command);
          assert.equal(command.version, card.version);
          card = {
            ...card,
            body: command.body,
            version: 3,
            approved: true,
            copies: emailCopies(3),
          };
          return Response.json(card);
        }
        default:
          return Response.json({}, { status: 404 });
      }
    },
    undefined,
    { viewport: { width, height } },
  );
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const { url } = message.location();
    const error = message.text();
    if (
      url === origin + confirmationPath &&
      error.startsWith("Failed to load resource: the server responded with a status of 503")
    )
      return;
    consoleErrors.push(`${url} ${error}`);
  });
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme, walkthroughSeen: { joe: true } }));
  }, theme);
  page.setDefaultTimeout(5000);
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  return { page, live, requests, consoleErrors };
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Doc requirement email in a save plan stays separate from sending at ${width}×${height} in ${theme}`, async (t) => {
      const { page, live, requests, consoleErrors } = await planEmailFixture(t, { width, height, theme });
      const plan = page.getByRole("form", { name: "Proposed changes" });
      const row = plan
        .getByRole("listitem")
        .filter({ has: page.getByRole("checkbox", { name: "Requirement email draft" }) });
      const approvePlan = plan.getByRole("button", { name: "Confirm" });
      const recipients = approvedRecipients.join(", ");
      const subject = "Plan subject";
      const body = "Plan body\n\nSecond paragraph.";
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(plan).toBeVisible({ timeout: 2000 });
      await plan.getByLabel("Deal name").fill("Example Dental West");
      await expect(row).toContainText("Example Dental West");
      await expect(row.getByLabel("To", { exact: true })).toHaveValue("initial@example.test");
      await row.getByLabel("To", { exact: true }).fill(recipients);
      await row.getByLabel("Subject", { exact: true }).fill(subject);
      await row.getByRole("textbox", { name: "Body", exact: true }).fill(body);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.ok(await plan.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (width === 390) {
        for (const target of [
          row.locator("label").filter({ has: page.getByRole("checkbox", { name: "Requirement email draft" }) }),
          row.getByLabel("To", { exact: true }),
          row.getByLabel("Subject", { exact: true }),
          row.getByRole("textbox", { name: "Body", exact: true }),
          approvePlan,
        ]) {
          assert.ok(((await target.boundingBox())?.height ?? 0) >= 44);
        }
      }
      await approvePlan.click();
      await expect(plan.getByRole("button", { name: "Retry" })).toBeVisible();
      await page.reload();
      await expect(row.getByLabel("To", { exact: true })).toHaveValue(recipients);
      await plan.getByRole("button", { name: "Retry" }).click();

      const receipt = page.getByRole("list", { name: "Save results" }).getByRole("listitem").nth(1);
      await expect(receipt).toContainText("Requirement email draft saved");
      const openDeal = receipt.getByRole("link", { name: "Open deal" });
      await expect(openDeal).toHaveAttribute("href", planDealHref);
      if (width === 390) {
        const linkHeight = (await openDeal.boundingBox())?.height ?? 0;
        assert.ok(linkHeight >= 44, `Open deal target is ${linkHeight}px tall`);
      }
      assert.ok(await receipt.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await expect(receipt.getByRole("button", { name: "Undo" })).toHaveCount(0);
      assert.equal(requests.confirmations.length, 2);
      assert.deepEqual(requests.confirmations[0], requests.confirmations[1]);
      const confirmation = requests.confirmations[1];
      assert.ok(confirmation);
      assert.match(confirmation.idempotency_key, /^[a-f0-9-]{36}$/);
      assert.deepEqual(confirmation, {
        idempotency_key: confirmation.idempotency_key,
        edits: {
          lines: [
            { line_id: "new-site", edits: { name: "Example Dental West" } },
            { line_id: "email", edits: { recipients: [...approvedRecipients], subject, body } },
          ],
        },
      });
      assert.deepEqual(requests.approvals, []);
      const card = page.getByRole("region", { name: "Email draft" });
      const cardSubject = card.getByLabel("Subject", { exact: true });
      const cardBody = card.getByLabel("Body", { exact: true });
      await expect(cardSubject).toHaveValue(subject);
      await page.reload();
      await expect(cardSubject).toHaveValue(subject);
      await expect(cardBody).toHaveValue(body);
      await expect(card.getByLabel("To", { exact: true })).toHaveValue(recipients);
      await expect(card.getByRole("link", { name: "Example Dental West" })).toHaveAttribute("href", planDealHref);
      assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));

      await card.getByRole("button", { name: "Ask Doc to revise" }).click();
      await page.getByRole("checkbox", { name: "Subject" }).check();
      await page.getByLabel("Question for Doc").fill("Change only the subject.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText(/^Doc is working · /)).toBeVisible();
      await live.notice();
      await expect(cardSubject).toHaveValue("Revised plan subject");
      assert.partialDeepStrictEqual(requests.revisions[0], {
        conversation_id: id,
        context: {
          kind: "deal",
          id: planDealId,
          skill: "requirement_email",
          email_revision: { draft_id: answeredTurn.id, version: 1, fields: ["subject"] },
        },
      });
      assert.deepEqual(requests.approvals, []);
      await cardBody.fill("Partner-edited body");
      await card.getByRole("button", { name: "Approve and send" }).click();
      await expect(card.getByRole("list", { name: "Send outcomes" }).getByRole("listitem")).toHaveCount(3);
      assert.partialDeepStrictEqual(requests.approvals[0], {
        version: 2,
        recipients: [...approvedRecipients],
        subject: "Revised plan subject",
        body: "Partner-edited body",
      });
      assert.deepEqual(consoleErrors, []);
    });
  }
}

test("Doc requirement email in a save plan keeps the receipt when opening the draft needs a retry", async (t) => {
  const { page, requests } = await planEmailFixture(t, { outcome: "existing" });
  const plan = page.getByRole("form", { name: "Proposed changes" });
  await expect(plan.getByRole("link", { name: "Example existing deal" })).toHaveAttribute("href", planDealHref);
  await plan.getByRole("button", { name: "Confirm" }).click();

  const receipt = page.getByRole("list", { name: "Save results" });
  await expect(receipt).toContainText("Requirement email draft saved");
  await expect(receipt.getByRole("link", { name: "Open deal" })).toHaveAttribute("href", planDealHref);
  await page.getByRole("button", { name: "Retry loading email draft" }).click();
  const card = page.getByRole("region", { name: "Email draft" });
  await expect(card.getByRole("link", { name: "Example existing deal" })).toHaveAttribute("href", planDealHref);
  await expect(card.getByLabel("Subject", { exact: true })).toHaveValue("Initial subject");
  assert.equal(requests.confirmations.length, 1);
  assert.deepEqual(requests.approvals, []);
});

for (const outcome of ["skipped", "blocked"] as const) {
  test(`Doc requirement email in a save plan is ${outcome} when its deal is missing`, async (t) => {
    const { page, requests } = await planEmailFixture(t, { outcome });
    const plan = page.getByRole("form", { name: "Proposed changes" });
    await expect(plan).toBeVisible({ timeout: 2000 });
    if (outcome === "skipped") {
      await plan.getByRole("checkbox", { name: "New deal" }).uncheck();
      await expect(plan.getByRole("checkbox", { name: "Requirement email draft" })).not.toBeChecked();
    }
    await plan.getByRole("button", { name: "Confirm" }).click();
    const receipt = page.getByRole("list", { name: "Save results" }).getByRole("listitem").nth(1);
    await expect(receipt).toHaveText(`Requirement email draft · ${outcome === "blocked" ? "Didn’t run" : "Skipped"}`);
    await expect(page.getByRole("region", { name: "Email draft" })).toHaveCount(0);
    assert.deepEqual(requests.approvals, []);
    if (outcome === "skipped") {
      assert.partialDeepStrictEqual(requests.confirmations[0], { edits: { lines: [{ line_id: "inspection" }] } });
    }
  });
}

async function docEmailFixture(
  t: TestContext,
  width: number,
  height: number,
  theme: string,
  dropBeforeCommit?: "approval" | "retry",
) {
  let card = newEmailCard();
  if (dropBeforeCommit === "retry") card = { ...card, approved: true, version: 2, copies: emailCopies(2) };
  let approvalReceipt: typeof card | undefined;
  let revision: object | undefined;
  const requests: { edits: unknown[]; approvals: unknown[]; retries: unknown[] } = {
    edits: [],
    approvals: [],
    retries: [],
  };
  let submissions = 0;
  let successors = 0;
  const { page, origin } = await docChatFixture(
    t,
    async (request) => {
      const path = new URL(request.url).pathname;
      if (path === "/api/engine/doc/conversations")
        return Response.json({ conversations: [conversation], next_before: null });
      if (path === detailPath)
        return Response.json({ conversation, turns: [emailTurn(card), ...(revision ? [revision] : [])] });
      if (path === emailDraftPath && request.method === "GET") return Response.json(card);
      if (request.method !== "POST") return Response.json({}, { status: 404 });
      assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
      const { idempotency_key, version, ...body } = await request.json();
      assert.match(idempotency_key, /^[a-f0-9-]{36}$/);
      const conflict = () => Response.json({ error: "version_conflict", version: card.version }, { status: 409 });
      if (path === `${emailDraftPath}/edit` || path === `${emailDraftPath}/approval`) {
        const approving = path.endsWith("/approval");
        const writes = approving ? requests.approvals : requests.edits;
        const command = { idempotency_key, version, ...body };
        writes.push(command);
        if (approving && approvalReceipt) {
          assert.deepEqual(command, writes.at(-2));
          return Response.json(approvalReceipt);
        }
        if (version !== card.version) return conflict();
        assert.equal(card.approved, false);
        card = { ...card, ...body, version: version + 1 };
        if (approving) {
          submissions += card.recipients.length;
          card = { ...card, approved: true, copies: emailCopies(card.version) };
          approvalReceipt = {
            ...card,
            copies: card.copies.map((copy) => ({
              ...copy,
              outcome: "pending",
              attempt_id: null,
              retry_eligible: false,
              email_activity_id: null,
              failure_reason: null,
            })),
          };
          return Response.json(approvalReceipt);
        }
        return Response.json(card);
      }
      if (path === "/api/engine/doc/turns") {
        assert.equal(body.conversation_id, id);
        assert.equal(body.question, "Change only the subject.");
        assert.deepEqual(body.context, {
          ...emailSkill,
          email_revision: { draft_id: card.id, version: card.version, fields: ["subject"] },
        });
        assert.equal(card.approved, false);
        card = { ...card, subject: "Revised subject", version: card.version + 1 };
        revision = {
          ...answeredTurn,
          id: continuedChatId,
          position: 2,
          question: body.question,
          idempotency_key,
          context: body.context,
          answer: {
            kind: "answer",
            text: "I revised the subject.",
            sources: [],
            proposal: { kind: "new_email_revision", subject: card.subject },
          },
        };
        return Response.json(
          { conversation_id: id, turn: { ...revision, state: "queued", answer: null } },
          { status: 202 },
        );
      }
      assert.equal(path, emailRetryPath);
      assert.equal(body.previous_attempt_id, emailAttemptIds[2]);
      assert.match(body.attempt_id, /^[a-f0-9-]{36}$/);
      assert.notEqual(body.attempt_id, body.previous_attempt_id);
      const command = { idempotency_key, version, ...body };
      requests.retries.push(command);
      const last = card.copies.at(-1);
      assert.ok(last);
      if (last.outcome === "failed") {
        assert.equal(version, last.version);
        successors++;
        card = {
          ...card,
          copies: card.copies.map((copy) =>
            copy === last
              ? {
                  ...copy,
                  version: version + 1,
                  attempt_id: body.attempt_id,
                  outcome: "pending",
                  retry_eligible: false,
                }
              : copy,
          ),
        };
      } else {
        assert.deepEqual(command, requests.retries.at(-2));
      }
      return Response.json({
        draft_id: last.draft_id,
        version: version + 1,
        attempt_id: body.attempt_id,
        status: "approved",
        sha256: "a".repeat(64),
        manifest_sha256: "b".repeat(64),
      });
    },
    undefined,
    { viewport: { width, height }, hasTouch: width === 390 },
  );
  await page.addInitScript((value) => {
    localStorage.setItem(
      "doctorcre.visual-preferences",
      JSON.stringify({ theme: value, walkthroughSeen: { joe: true } }),
    );
  }, theme);
  await pausedClock(page, new Date("2026-01-02T00:00:00Z"));
  page.setDefaultTimeout(5000);
  for (const path of [`${emailDraftPath}/approval`, emailRetryPath]) {
    let loseResponse = true;
    await page.route(`**${path}`, async (route) => {
      if (loseResponse && route.request().method() === "POST") {
        loseResponse = false;
        if (dropBeforeCommit && path.endsWith(`/${dropBeforeCommit}`)) {
          const command: unknown = route.request().postDataJSON();
          (dropBeforeCommit === "approval" ? requests.approvals : requests.retries).push(command);
        } else {
          assert.ok((await route.fetch()).ok());
        }
        await route.abort();
      } else {
        await route.continue();
      }
    });
  }
  const live = await docSocket(page);
  await page.goto(`${origin}/doc-chats?id=${id}&mode=live`);
  return {
    page,
    live,
    requests,
    concurrentEdit() {
      card = { ...card, subject: "Subject saved in another tab", version: card.version + 1 };
    },
    counts: () => ({ submissions, successors }),
  };
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  for (const theme of ["light", "dark"]) {
    test(`Doc email edits, revises and sends exact copies at ${width}×${height} in ${theme}`, async (t) => {
      const { page, live, requests, concurrentEdit, counts } = await docEmailFixture(t, width, height, theme);
      const card = page.getByRole("region", { name: "Email draft" });
      const to = card.getByLabel("To", { exact: true });
      const subject = card.getByLabel("Subject", { exact: true });
      const body = card.getByLabel("Body", { exact: true });
      const approve = card.getByRole("button", { name: "Approve and send" });
      const revise = card.getByRole("button", { name: "Ask Doc to revise" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(to).toHaveValue("initial@example.test", { timeout: 3500 });
      await expect(card.getByRole("link", { name: "Example Deal" })).toHaveAttribute("href", `/deals?deal=${otherId}`);
      await to.fill(approvedRecipients.join(", "));
      await subject.fill("Partner subject");
      await body.fill("Partner body\n\nPlease keep this exact text.");
      concurrentEdit();
      await revise.click();
      await expect(card.getByRole("alert")).toContainText("draft changed");
      await expect(subject).toHaveValue("Partner subject");
      await expect(body).toHaveValue("Partner body\n\nPlease keep this exact text.");
      await expect(approve).toBeDisabled();
      assert.deepEqual(counts(), { submissions: 0, successors: 0 });
      await card.getByRole("button", { name: "Load latest draft" }).click();
      await expect(subject).toHaveValue("Partner subject");
      await revise.click();
      const composer = page.getByLabel("Question for Doc");
      await expect(composer).toBeFocused();
      await page.getByRole("checkbox", { name: "Subject" }).check();
      await composer.fill("Change only the subject.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText(/^Doc is working · /)).toBeVisible();
      await live.notice();
      await expect(subject).toHaveValue("Revised subject");
      await expect(to).toHaveValue(approvedRecipients.join(", "));
      await expect(body).toHaveValue("Partner body\n\nPlease keep this exact text.");
      assert.deepEqual(counts(), { submissions: 0, successors: 0 });
      assert.equal(requests.edits.length, 2);
      assert.deepEqual(requests.approvals, []);

      if (width === 390) {
        for (const control of [to, subject, body, approve, revise]) {
          assert.ok(((await control.boundingBox())?.height ?? 0) >= 44);
        }
      }
      await approve.click();
      await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
      await card.getByRole("button", { name: "Check approval" }).click();
      const confirmed = card.getByRole("listitem").filter({ hasText: approvedRecipients[0] });
      const pending = card.getByRole("listitem").filter({ hasText: approvedRecipients[1] });
      const failed = card.getByRole("listitem").filter({ hasText: approvedRecipients[2] });
      await expect(confirmed.getByRole("link", { name: "Confirmed sent" })).toHaveAttribute(
        "href",
        `/deals?deal=${otherId}&tab=activity&email=${filedEmailId}`,
      );
      await expect(pending.getByText("Pending", { exact: true })).toBeVisible();
      await expect(failed.getByText("Failed", { exact: true })).toBeVisible();
      await expect(failed.getByText("Outlook was unavailable before submitting.")).toBeVisible();
      for (const [row, color] of [
        [confirmed, "--status-ok-ink"],
        [pending, "--accent-ink"],
        [failed, "--status-danger-ink"],
      ] as const) {
        const mark = row.locator("svg");
        await expect(mark).toBeVisible();
        assert.equal(
          await mark.evaluate((el, token) => {
            const sample = document.createElement("span");
            sample.style.color = `var(${token})`;
            el.parentElement?.append(sample);
            const matches = getComputedStyle(el).color === getComputedStyle(sample).color;
            sample.remove();
            return matches;
          }, color),
          true,
        );
      }
      await expect(confirmed.getByRole("button", { name: "Retry" })).toHaveCount(0);
      await expect(pending.getByRole("button", { name: "Retry" })).toHaveCount(0);
      const retry = failed.getByRole("button", { name: "Retry", exact: true });
      if (width === 390) assert.ok(((await retry.boundingBox())?.height ?? 0) >= 44);
      assert.deepEqual(counts(), { submissions: 3, successors: 0 });
      assert.deepEqual(requests.approvals[0], requests.approvals[1]);
      assert.partialDeepStrictEqual(requests.approvals[0], {
        version: 4,
        recipients: approvedRecipients,
        subject: "Revised subject",
        body: "Partner body\n\nPlease keep this exact text.",
      });
      await retry.click();
      await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
      await failed.getByRole("button", { name: "Check retry" }).click();
      await expect(failed.getByText("Pending", { exact: true })).toBeVisible();
      await expect(failed.getByRole("button")).toHaveCount(0);
      await expect(confirmed.getByRole("link", { name: "Confirmed sent" })).toHaveAttribute(
        "href",
        `/deals?deal=${otherId}&tab=activity&email=${filedEmailId}`,
      );
      await expect(pending.getByText("Pending", { exact: true })).toBeVisible();
      assert.deepEqual(counts(), { submissions: 3, successors: 1 });
      assert.deepEqual(requests.retries[0], requests.retries[1]);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.equal(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
    });
  }
}

test("Doc email reload restores and replays an unconfirmed approval with the partner's edits", async (t) => {
  const { page, requests, counts } = await docEmailFixture(t, 1440, 900, "light", "approval");
  const card = page.getByRole("region", { name: "Email draft" });
  const to = card.getByLabel("To", { exact: true });
  const subject = card.getByLabel("Subject", { exact: true });
  const body = card.getByLabel("Body", { exact: true });
  await to.fill(approvedRecipients.join(", "));
  await subject.fill("Partner subject");
  await body.fill("Partner body\n\nPlease keep this exact text.");
  await card.getByRole("button", { name: "Approve and send" }).click();
  await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
  assert.deepEqual(counts(), { submissions: 0, successors: 0 });

  await page.reload();
  await expect(to).toHaveValue(approvedRecipients.join(", "));
  await expect(subject).toHaveValue("Partner subject");
  await expect(body).toHaveValue("Partner body\n\nPlease keep this exact text.");
  await card.getByRole("button", { name: "Check approval" }).click();
  await expect(card.getByRole("link", { name: "Confirmed sent" })).toBeVisible();
  assert.equal(requests.approvals.length, 2);
  assert.deepEqual(requests.approvals[1], requests.approvals[0]);
  assert.partialDeepStrictEqual(requests.approvals[1], {
    version: 1,
    recipients: approvedRecipients,
    subject: "Partner subject",
    body: "Partner body\n\nPlease keep this exact text.",
  });
  assert.deepEqual(counts(), { submissions: 3, successors: 0 });
});

test("Doc email clears a recovered approval after the engine refuses its revision", async (t) => {
  const { page, requests, concurrentEdit } = await docEmailFixture(t, 1440, 900, "light", "approval");
  const card = page.getByRole("region", { name: "Email draft" });
  const subject = card.getByLabel("Subject", { exact: true });
  await subject.fill("Partner subject");
  await card.getByRole("button", { name: "Approve and send" }).click();
  await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
  concurrentEdit();

  await page.reload();
  await card.getByRole("button", { name: "Check approval" }).click();
  await expect(card.getByRole("alert")).toContainText("draft changed");
  await expect(subject).toHaveValue("Partner subject");
  assert.deepEqual(requests.approvals[1], requests.approvals[0]);

  await page.reload();
  await expect(subject).toHaveValue("Subject saved in another tab");
  await expect(card.getByRole("button", { name: "Approve and send" })).toBeEnabled();
  await expect(card.getByRole("button", { name: "Check approval" })).toHaveCount(0);
});

test("Doc email reload replays the exact unconfirmed per-copy retry", async (t) => {
  const { page, requests, counts } = await docEmailFixture(t, 1440, 900, "light", "retry");
  const card = page.getByRole("region", { name: "Email draft" });
  const failed = card.getByRole("listitem").filter({ hasText: approvedRecipients[2] });
  await failed.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText("couldn’t confirm");
  assert.deepEqual(counts(), { submissions: 0, successors: 0 });

  await page.reload();
  await failed.getByRole("button", { name: /^(Check retry|Retry)$/ }).click();
  await expect(failed.getByText("Pending", { exact: true })).toBeVisible();
  assert.equal(requests.retries.length, 2);
  assert.deepEqual(requests.retries[1], requests.retries[0]);
  assert.deepEqual(counts(), { submissions: 0, successors: 1 });
});

test("A read-only shared Doc copy has no private email draft or send controls", async (t) => {
  const requestedDrafts: string[] = [];
  const sharedTurn = { ...shareTurn, email_draft: { ...newEmailCard(), approved: true, copies: emailCopies(2) } };
  const { page, origin } = await docChatFixture(
    t,
    (request) => {
      const { pathname } = new URL(request.url);
      if (pathname.startsWith(emailDraftPath) || pathname === emailRetryPath) requestedDrafts.push(pathname);
      if (pathname === "/api/engine/doc/conversations") return Response.json({ conversations: [], next_before: null });
      if (pathname === "/api/engine/doc/shares") return Response.json({ shares: [{ share_id: shareId, created_at }] });
      if (pathname === sharedPath) return projectedCopy(currentShareToken, [sharedTurn]);
      return Response.json({}, { status: 404 });
    },
    () => "dell",
  );
  await page.goto(`${origin}/doc-chats?mode=live&share=${shareId}`);
  const copy = page.getByRole("region", { name: "Shared conversation" });
  await expect(copy).toBeVisible();
  await expect(copy.getByText("Example email", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Email draft" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Approve and send|Ask Doc to revise|Retry/ })).toHaveCount(0);
  await expect(page.getByText(approvedRecipients[0], { exact: true })).toHaveCount(0);
  assert.deepEqual(requestedDrafts, []);
  await expect(page.getByRole("button", { name: "Attach files" })).toHaveCount(0);
});

function filledTemplateBytes(format: "docx" | "xlsx", mime: string) {
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const relationships = (type: string, target: string) =>
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${office}/${type}" Target="${target}"/></Relationships>`;
  const word = format === "docx";
  const main = word ? "word/document.xml" : "xl/workbook.xml";
  const sheet = "xl/worksheets/sheet1.xml";
  const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const parts = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/${main}" ContentType="${mime}.main+xml"/>
      ${word ? "" : `<Override PartName="/${sheet}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`}
    </Types>`,
    "_rels/.rels": relationships("officeDocument", main),
    ...(word
      ? {
          [main]:
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Example filled letter</w:t></w:r></w:p></w:body></w:document>',
        }
      : {
          [main]: `<workbook xmlns="${spreadsheet}" xmlns:r="${office}"><sheets><sheet name="Example" sheetId="1" r:id="rId1"/></sheets></workbook>`,
          "xl/_rels/workbook.xml.rels": relationships("worksheet", "worksheets/sheet1.xml"),
          [sheet]: `<worksheet xmlns="${spreadsheet}"><sheetData><row r="1"><c r="A1"><v>25</v></c></row></sheetData></worksheet>`,
        }),
  };
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, Buffer.from(xml)]))));
}

for (const [format, label, extensionMime, action] of [
  ["docx", "Word", "wordprocessingml.document", "file"],
  ["xlsx", "Excel", "spreadsheetml.sheet", "file"],
  ["docx", "Word", "wordprocessingml.document", "dismiss"],
] as const) {
  test(`Doc can review a filled ${label} template and ${action} it`, async (t) => {
    const mime = `application/vnd.openxmlformats-officedocument.${extensionMime}`;
    const bytes = filledTemplateBytes(format, mime);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const name = `Example filled template.${format}`;
    const preview_href = `/api/engine/doc/turns/${answeredTurn.id}/skill-artifact/${sha256}`;
    const document_id = "00000000-0000-4000-8000-000000000073";
    const documentSource = {
      ref: { kind: "document", id: document_id },
      label: "Example source document",
      href: `/deals?deal=${deal.ref.id}&document=${document_id}&extraction=${savedId}&page=2`,
    };
    const corporateSource = {
      ref: { kind: "corporate_vendor", id: savedId },
      label: "Example corporate vendor",
      href: `/vendors?corporate=${savedId}`,
    };
    const sources =
      format === "xlsx"
        ? [
            {
              ref: { kind: "knowledge", id: savedId },
              label: "Example knowledge revision",
              href: `/api/engine/knowledge/${savedId}/2`,
              version: 2,
            },
          ]
        : [
            documentSource,
            corporateSource,
            {
              ...documentSource,
              href: documentSource.href.replace(`document=${document_id}`, `document=${savedId}`),
              label: "Example mismatched document URL",
            },
            { ...corporateSource, href: `//example.test${corporateSource.href}`, label: "Example external vendor URL" },
          ];
    const proposal = {
      kind: "document_template",
      deal_id: deal.ref.id,
      ...(action === "file" && { deal_name: deal.label }),
      template_key: "example_template",
      format,
      sha256,
      preview_href,
      name,
      document_kind: format === "docx" ? "loi" : "other",
      unfilled_slots: format === "docx" ? [{ label: "Example suite number" }] : [],
    };
    const href = `/api/engine/documents/${document_id}`;
    const result = { kind: proposal.kind, deal_id: deal.ref.id, document_id, href };
    const session = { name: "__Host-doctorcre_session", value: "synthetic-template-session", secure: true };
    const writes: object[] = [];
    let downloadRequests = 0;
    let files = 0;
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [
              {
                ...answeredTurn,
                idempotency_key: id,
                answer: { ...answeredTurn.answer, sources, proposal },
                confirmation: files && writes.length > 1 ? result : null,
              },
            ],
          });
        case preview_href:
          assert.equal(request.method, "GET");
          assert.equal(request.headers.get("cookie"), `${session.name}=${session.value}`);
          downloadRequests++;
          return new Response(bytes, {
            headers: {
              "content-type": mime,
              "content-disposition": `attachment; filename="${name}"`,
              "cache-control": "private, no-store",
            },
          });
        case `/api/engine/deals/${deal.ref.id}`:
          return Response.json({ deal_id: deal.ref.id, name: deal.label });
        case confirmationPath: {
          assert.equal(request.method, "POST");
          assert.equal(request.headers.get("cookie"), `${session.name}=${session.value}`);
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          const command = await request.json();
          writes.push(command);
          assert.match(command.idempotency_key, /^[\da-f-]{36}$/);
          assert.deepEqual(command.edits, { kind: proposal.kind, deal_id: deal.ref.id, sha256 });
          assert.equal(downloadRequests, 1);
          if (action !== "file") return Response.json({ error: "predecessor_replaced" }, { status: 409 });
          if (writes.length === 1) {
            files++;
            return Response.json({}, { status: 503 });
          }
          assert.deepEqual(command, writes[0]);
          return Response.json({ result, replayed: true });
        }
        default:
          return Response.json({}, { status: 404 });
      }
    });
    await page.context().addCookies([{ ...session, url: origin.replace("http:", "https:") }]);
    const scriptErrors: string[] = [];
    page.on("pageerror", (error) => scriptErrors.push(error.message));
    page.on("console", (message) => {
      if (message.text() === "Doc chat attempted to evaluate JavaScript") scriptErrors.push(message.text());
    });
    await page.addInitScript(() => {
      document.addEventListener("securitypolicyviolation", (event) => {
        if (event.blockedURI === "eval") console.error("Doc chat attempted to evaluate JavaScript");
      });
    });
    const navigation = await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const csp = navigation?.headers()["content-security-policy"] ?? "";
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /'unsafe-eval'/);
    const card = page.locator(".doc-chat__proposal").filter({ hasText: name });
    const confirm = card.getByRole("button", { name: "Confirm & file", exact: true });
    await expect(card).toBeVisible();
    await expect(card).toContainText(label);
    await expect(card).toContainText("Deal Documents");
    await expect(card.getByRole("link", { name: deal.label })).toHaveAttribute("href", deal.href);
    const citations = page.getByRole("list", { name: "Sources" });
    if (format === "docx") {
      await expect(card.getByText("Example suite number")).toBeVisible();
      for (const { label, href } of [documentSource, corporateSource]) {
        await expect(citations.getByRole("link", { name: label })).toHaveAttribute("href", href);
      }
      await expect(citations.getByText("Example external vendor URL")).toBeVisible();
      await expect(citations.getByRole("link", { name: "Example external vendor URL" })).toHaveCount(0);
      await expect(citations.getByText("Example mismatched document URL")).toBeVisible();
      await expect(citations.getByRole("link", { name: "Example mismatched document URL" })).toHaveCount(0);
    } else {
      await expect(citations.getByRole("link", { name: "Example knowledge revision · Version 2" })).toHaveAttribute(
        "href",
        knowledgeHref,
      );
    }
    await expect(confirm).toBeDisabled();
    const [download, response] = await Promise.all([
      page.waitForEvent("download"),
      page.waitForResponse((response) => new URL(response.url()).pathname === preview_href),
      card.getByRole("button", { name: "Download preview" }).click(),
    ]);
    assert.match(response.headers()["cache-control"] ?? "", /no-store/);
    assert.equal(download.suggestedFilename(), name);
    assert.deepEqual(await readFile(await download.path()), bytes);
    assert.equal(writes.length, 0);
    assert.equal(files, 0);
    await confirm.click();
    await expect(card.getByRole("alert")).toBeVisible();
    if (action !== "file") {
      await expect(card.getByRole("button", { name: "Retry filing" })).toHaveCount(0);
      await page.reload();
      await card.getByRole("button", { name: "Decline", exact: true }).click();
      await expect(card).toContainText("Dismissed in this tab");
      await page.reload();
      await expect(card).toContainText("Dismissed in this tab");
      await expect(confirm).toHaveCount(0);
      assert.equal(writes.length, 1);
      assert.equal(files, 0);
    } else {
      await page.reload();
      await card.getByRole("button", { name: "Retry filing" }).click();
      const receipt = card.getByRole("link", { name: "Open filed document" });
      await expect(receipt).toHaveAttribute("href", href);
      await page.reload();
      await expect(receipt).toHaveAttribute("href", href);
      await expect(confirm).toHaveCount(0);
      assert.equal(writes.length, 2);
      assert.equal(files, 1);
    }
    assert.deepEqual(scriptErrors, []);
  });
}

for (const kind of ["website_preview", "website_publish", "loi_comparison"] as const) {
  test(`Doc skill result opens and confirms the exact ${kind} artifact`, async (t) => {
    const deal_id = "00000000-0000-4000-8000-000000000071";
    const document_id = "00000000-0000-4000-8000-000000000072";
    const html =
      '<!doctype html><style>h1{color:rgb(18,52,86)}</style><h1>Example private website</h1><img src="/preview-external-image">';
    const sha256 = createHash("sha256")
      .update(kind === "loi_comparison" ? "Example workbook" : html)
      .digest("hex");
    const preview_href = `/api/engine/doc/turns/${answeredTurn.id}/skill-artifact/${sha256}`;
    const href = `/api/engine/documents/${document_id}`;
    const slug = "example-dental";
    const portalHref = `https://client.example.test/w/${document_id}`;
    const name = "Example LOI comparison.xlsx";
    const artifact = {
      kind,
      deal_id,
      sha256,
      preview_href,
      ...(kind === "website_publish" && { slug }),
      ...(kind === "loi_comparison" && { name, document_kind: "loi_comparison" }),
    };
    const result =
      kind === "website_publish"
        ? { kind, deal_id, client_portal_url: portalHref }
        : { kind, deal_id, document_id, href };
    let saved = false;
    let viewed = false;
    const failedPreviews =
      kind === "website_publish"
        ? [
            new Response(html, { status: 500, headers: { "content-type": "text/html" } }),
            new Response("<h1>Preview unavailable</h1>", { headers: { "content-type": "text/html" } }),
            new Response(html, { headers: { "content-type": "text/plain" } }),
          ]
        : [];
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [
              {
                ...answeredTurn,
                idempotency_key: document_id,
                answer: {
                  ...answeredTurn.answer,
                  proposal: kind === "website_preview" ? null : artifact,
                  ...(kind === "website_preview" && { artifact }),
                },
                confirmation: saved ? result : null,
              },
            ],
          });
        case preview_href: {
          const failure = failedPreviews.shift();
          if (failure) return failure;
          viewed = true;
          return kind === "loi_comparison"
            ? new Response("Example workbook", {
                headers: { "content-disposition": `attachment; filename="${name}"` },
              })
            : new Response(html, {
                headers: {
                  "content-type": "text/html",
                  "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
                },
              });
        }
        case href:
          return new Response("Filed example workbook", {
            headers: { "content-disposition": `attachment; filename="${name}"` },
          });
        case confirmationPath: {
          assert.equal(request.headers.get("x-carr-csrf"), "joe-test");
          assert.equal(request.method, "POST");
          assert.ok(viewed);
          const command = await request.json();
          assert.match(command.idempotency_key, /^[\da-f-]{36}$/);
          assert.deepEqual(command.edits, {
            kind,
            deal_id,
            sha256,
            ...(kind === "website_publish" && { slug }),
          });
          saved = true;
          return Response.json({ result });
        }
        default:
          return Response.json({}, { status: 404 });
      }
    });
    await page.context().route(portalHref, (route) => route.fulfill({ body: "Published example website" }));
    let fetchedExternalImage = false;
    await page.route(`${origin}/preview-external-image`, (route) => {
      fetchedExternalImage = true;
      return route.fulfill({ status: 204 });
    });
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    const workbook = kind === "loi_comparison";
    const approve = page.getByRole("button", { name: workbook ? "File comparison" : "Publish", exact: true });
    if (workbook) {
      await expect(approve).toBeDisabled();
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.getByRole("button", { name: "Open comparison workbook" }).click(),
      ]);
      assert.equal(download.suggestedFilename(), name);
    } else {
      if (kind === "website_publish") {
        await expect(page.getByLabel("Website password")).toHaveCount(0);
        await expect(approve).toBeDisabled();
      }
      await page.getByRole("button", { name: "Open website preview" }).click({ timeout: 5000 });
      if (kind === "website_publish") {
        const retry = page.getByRole("button", { name: "Retry", exact: true });
        for (let attempt = 0; attempt < 3; attempt++) {
          await expect(page.getByRole("alert").filter({ hasText: "Could not open the website preview" })).toBeVisible();
          await expect(retry).toBeVisible();
          await expect(approve).toBeDisabled();
          await expect(page.getByTitle("Private website preview")).toHaveCount(0);
          const response = page.waitForResponse((response) => new URL(response.url()).pathname === preview_href);
          await retry.click();
          await response;
        }
      }
      await expect(page.getByTitle("Private website preview")).toHaveAttribute("sandbox", "");
      const heading = page.frameLocator('iframe[title="Private website preview"]').getByRole("heading", {
        name: "Example private website",
      });
      await expect(heading).toBeVisible();
      await expect(heading).toHaveCSS("color", "rgb(18, 52, 86)");
      assert.equal(fetchedExternalImage, false);
      if (kind === "website_preview") {
        await expect(approve).toHaveCount(0);
        return;
      }
      await expect(approve).toBeEnabled();
    }
    if (workbook) {
      const [filed] = await Promise.all([page.waitForEvent("download"), approve.click()]);
      assert.equal(filed.suggestedFilename(), name);
      const receipt = page.getByRole("link", { name: "Open filed comparison" });
      await expect(receipt).toHaveAttribute("href", href);
      await page.reload();
      await expect(receipt).toHaveAttribute("href", href);
    } else {
      await approve.click();
      const receipt = page.getByRole("link", { name: "Open published website" });
      await expect(receipt).toHaveAttribute("href", portalHref);
      await page.reload();
      const [popup] = await Promise.all([page.waitForEvent("popup"), receipt.click()]);
      await popup.getByText("Published example website").waitFor();
      await popup.close();
    }
    await expect(approve).toHaveCount(0);
  });
}

test("Why Doc acted reopens a saved reply and hides revoked sources and draft links", async (t) => {
  const email = "00000000-0000-4000-8000-000000000141";
  const draft = "00000000-0000-4000-8000-000000000151";
  const reviewHref = `/inbox/card/reply_draft%3A${draft}`;
  const target = {
    ref: { kind: "email", id: email },
    label: "Example review marker",
    href: "/inbox/card/suggestion%3Aexample",
  };
  const ontology = { release_key: "example-doc-1", kind: "relationship", key: "deal_client", version: 1 };
  const definitionHref = `/api/engine/doc/turns/${answeredTurn.id}/ontology/example-doc-1/relationship/deal_client/1`;
  const pin = {
    ref: { kind: "ontology", id: "example-doc-1/relationship/deal_client/1" },
    definition: ontology,
    label: "Deal client",
    href: definitionHref,
  };
  const reason = "The message asks for an example visit.";
  let hidden = false;
  const { page, origin } = await docChatFixture(t, (request) => {
    const path = new URL(request.url).pathname;
    if (path === definitionHref)
      return Response.json({
        definition: { ...ontology, label: "Deal client", definition: "The original published example definition." },
      });
    if (path.endsWith(`/doc/conversations/${id}`))
      return Response.json({
        conversation,
        turns: [
          {
            ...answeredTurn,
            idempotency_key: answeredTurn.id,
            answer: hidden
              ? { kind: "answer", text: null, sources: [], proposal: null }
              : { kind: "answer", text: reason, sources: [target, pin], proposal: null },
            confirmation: hidden ? null : { kind: "reply_draft", id: draft, href: reviewHref, existing: false },
            why_doc_acted: {
              target: hidden ? null : target,
              evidence: hidden ? [] : [target, pin],
              reason: hidden ? null : reason,
              actor_user_id: id,
              actor_name: "Example partner",
              confirmed_at: created_at,
              outcome: { kind: "saved", version: 1, ...(!hidden && { id: draft, href: reviewHref }) },
            },
            ...(hidden && { evidence_unavailable: "source" }),
          },
          { ...answeredTurn, id: draft, position: 2, idempotency_key: draft },
        ],
        child_jobs: [],
      });
    if (path.endsWith("/doc/conversations")) return Response.json({ conversations: [conversation], next_before: null });
    return Response.json({}, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
  const disclosure = page.getByText("Why Doc acted", { exact: true });
  await expect(disclosure).toHaveCount(1);
  await disclosure.focus();
  await page.keyboard.press("Enter");
  const card = page.locator("details").filter({ has: disclosure });
  await expect(card.getByText("Draft saved · Version 1")).toBeVisible();
  await expect(card.getByText("Example partner", { exact: false })).toBeVisible();
  await expect(card.getByRole("link", { name: "Open reply review" })).toHaveAttribute("href", reviewHref);
  await card.getByRole("link", { name: "Deal client · Version 1" }).click();
  await expect(card.getByText("The original published example definition.")).toBeVisible();

  hidden = true;
  await page.reload();
  await disclosure.click();
  await expect(card.getByText("Draft unavailable", { exact: false })).toBeVisible();
  await expect(page.getByText(reason)).toHaveCount(0);
  await expect(page.getByText(target.label)).toHaveCount(0);
  await expect(page.locator(`a[href="${reviewHref}"]`)).toHaveCount(0);
  await expect(page.locator(`a[href="${definitionHref}"]`)).toHaveCount(0);
});

for (const scenario of ["direct", "blocked", "expired"] as const) {
  const format = scenario === "direct" ? "docx" : "xlsx";
  const testName =
    scenario === "expired"
      ? "a blocked combined save gets a fresh review after approval expires"
      : `a filled ${format} template confirms both destinations and retries only the local save`;
  test(testName, async (t) => {
    const mime = `application/vnd.openxmlformats-officedocument.${format === "docx" ? "wordprocessingml.document" : "spreadsheetml.sheet"}`;
    const bytes = filledTemplateBytes(format, mime);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const name = `Example combination.${format}`;
    const preview_href = `/api/engine/doc/turns/${answeredTurn.id}/skill-artifact/${sha256}`;
    const proposal = {
      kind: "document_template",
      deal_id: deal.ref.id,
      deal_name: deal.label,
      template_key: "example_template",
      format,
      sha256,
      preview_href,
      name,
      document_kind: format === "docx" ? "loi" : "other",
      unfilled_slots: [],
    };
    const operation_id = "00000000-0000-4000-8000-000000000091";
    const initialApproval = "00000000-0000-4000-8000-000000000092";
    const freshApproval = "00000000-0000-4000-8000-000000000094";
    const document_id = "00000000-0000-4000-8000-000000000093";
    const root = "/fixture/Example Folder";
    const statusPath = `/api/engine/doc/local-filing/${operation_id}`;
    const download_href = `${statusPath}/download`;
    const receipt = {
      kind: proposal.kind,
      deal_id: deal.ref.id,
      document_id,
      href: `/api/engine/documents/${document_id}`,
      operation_id,
    };
    let starts = 0;
    let confirms = 0;
    let retries = 0;
    let blocked = false;
    let expired = false;
    let attempt: string | undefined;
    const status = () => ({
      operation_id,
      mode: "both",
      file: { name, format, sha256, byte_count: bytes.length },
      approval_id: starts > 1 ? freshApproval : initialApproval,
      folder: root,
      target: { relative_path: name, canonical_target: `${root}/${name}` },
      download_href,
      deal: confirms ? receipt : null,
      local: retries
        ? { state: "saved", receipt: { relative_path: name } }
        : confirms
          ? { state: "failed", reason: "write_failed" }
          : expired
            ? { state: "failed", reason: "claim_superseded" }
            : { state: blocked ? "blocked_by_deal" : "review" },
    });
    const { page, origin } = await docChatFixture(t, async (request) => {
      switch (new URL(request.url).pathname) {
        case "/api/engine/doc/link":
          return Response.json({
            status: "ready",
            local_folder: { link_id: id, canonical_root: root, status: "ready" },
          });
        case "/api/engine/doc/conversations":
          return Response.json({ conversations: [conversation], next_before: null });
        case detailPath:
          return Response.json({
            conversation,
            turns: [
              {
                ...answeredTurn,
                idempotency_key: id,
                answer: { ...answeredTurn.answer, proposal },
                confirmation: confirms ? receipt : null,
                ...(starts && { local_filing_id: operation_id }),
              },
            ],
          });
        case preview_href:
        case download_href:
          return new Response(bytes, {
            headers: { "content-type": mime, "content-disposition": `attachment; filename="${name}"` },
          });
        case `/api/engine/doc/turns/${answeredTurn.id}/local-filing`:
          assert.deepEqual(await request.json(), { mode: "both", path: name, sha256 });
          starts++;
          expired = false;
          blocked = false;
          return Response.json({ operation_id }, { status: 201 });
        case statusPath:
          return Response.json(status());
        case confirmationPath: {
          const input = await request.json();
          assert.deepEqual(input.edits, {
            kind: proposal.kind,
            deal_id: deal.ref.id,
            sha256,
            mode: "both",
            approval_id: starts > 1 ? freshApproval : initialApproval,
          });
          if (scenario !== "direct") {
            if (!attempt) {
              attempt = input.idempotency_key;
              blocked = true;
              return Response.json({ error: "database_unavailable" }, { status: 503 });
            }
            if (scenario === "expired") assert.notEqual(input.idempotency_key, attempt);
            else assert.equal(input.idempotency_key, attempt);
          }
          confirms++;
          return Response.json({ result: receipt });
        }
        case `${statusPath}/retry`:
          assert.deepEqual(await request.json(), {});
          retries++;
          return Response.json(status());
        default:
          return Response.json({}, { status: 404 });
      }
    });
    await page.context().addCookies([
      {
        name: "__Host-doctorcre_session",
        value: "synthetic-combination-session",
        secure: true,
        url: origin.replace("http:", "https:"),
      },
    ]);
    await page.goto(`${origin}/doc-chats?mode=live&chat=${id}`);
    await expect(page.getByRole("button", { name: "Save to Deal", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save to Local Folder", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Save to Deal + Local Synced Folder", exact: true }).click();
    await page.getByRole("button", { name: "Download preview", exact: true }).click();
    await page.getByRole("button", { name: "Review local target" }).click();
    await page.getByText("Full path", { exact: true }).click();
    await expect(page.getByText(`${root}/${name}`, { exact: false })).toBeVisible();
    await page.getByRole("button", { name: "Confirm Deal and local folder" }).click();
    if (scenario !== "direct") {
      await expect(page.getByText("Local save blocked because the Deal filing failed.")).toBeVisible();
      await page.reload();
      await expect(page.getByText("Local save blocked because the Deal filing failed.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Confirm Deal and local folder" })).toHaveCount(0);
      if (scenario === "expired") {
        expired = true;
        await page.reload();
        await expect(page.getByText("This local approval has ended.", { exact: false })).toBeVisible();
        await expect(page.getByRole("button", { name: "Retry Deal and local folder" })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Decline local save" })).toHaveCount(0);
        await page.getByRole("button", { name: "Review local folder again" }).click();
        await expect(page.getByRole("textbox", { name: "Local filename" })).toHaveValue(name);
        await expect(page.getByRole("button", { name: "Review local target" })).toBeDisabled();
        await page.getByRole("button", { name: "Download preview", exact: true }).click();
        await page.getByRole("button", { name: "Review local target" }).click();
        await page.getByRole("button", { name: "Confirm Deal and local folder" }).click();
        assert.equal(starts, 2);
      } else {
        await page.getByRole("button", { name: "Retry Deal and local folder" }).click();
      }
    }
    await expect(page.getByText("Local folder save failed.", { exact: false })).toBeVisible();
    const local = page.getByLabel("Local folder save");
    await expect(local.getByRole("link", { name: "Open filed document" })).toHaveAttribute("href", receipt.href);
    await expect(local.getByRole("link", { name: "Download", exact: true })).toHaveAttribute("href", download_href);
    await page.reload();
    await page.getByRole("button", { name: "Retry local save only" }).click();
    await expect(page.getByText(`Saved to local folder · ${name}`)).toBeVisible();
    assert.equal(confirms, 1);
    assert.equal(retries, 1);
  });
}

test("Ask Doc hides an offline folder and records a template's local decline", async (t) => {
  const mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const bytes = filledTemplateBytes("docx", mime);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const name = "Example local review.docx";
  const preview_href = `/api/engine/doc/turns/${answeredTurn.id}/skill-artifact/${sha256}`;
  const proposal = {
    kind: "document_template",
    deal_id: id,
    deal_name: "Example destination",
    template_key: "example_template",
    format: "docx",
    sha256,
    preview_href,
    name,
    document_kind: "loi",
    unfilled_slots: [],
  };
  const operation_id = "00000000-0000-4000-8000-000000000091";
  const approval_id = "00000000-0000-4000-8000-000000000092";
  const root = "/fixture/Example Folder";
  const statusPath = `/api/engine/doc/local-filing/${operation_id}`;
  let macOnline = false;
  let started = false;
  let denied = 0;
  const { page, origin } = await docChatFixture(t, async (request) => {
    switch (new URL(request.url).pathname) {
      case "/api/engine/doc/link":
        return Response.json({
          status: macOnline ? "ready" : "mac_off",
          connected: macOnline,
          local_folder: { link_id: id, canonical_root: root, status: "ready" },
        });
      case "/api/engine/doc/conversations":
        return Response.json({ conversations: [conversation], next_before: null });
      case detailPath:
        return Response.json({
          conversation,
          turns: [
            {
              ...answeredTurn,
              idempotency_key: id,
              answer: { ...answeredTurn.answer, proposal },
              ...(started && { local_filing_id: operation_id }),
            },
          ],
        });
      case preview_href:
        return new Response(bytes, { headers: { "content-type": mime } });
      case `/api/engine/doc/turns/${answeredTurn.id}/local-filing`:
        assert.deepEqual(await request.json(), { mode: "local_only", path: name, sha256 });
        started = true;
        return Response.json({ operation_id }, { status: 201 });
      case statusPath:
        return Response.json({
          operation_id,
          mode: "local_only",
          file: { name, format: "docx", sha256, byte_count: bytes.length },
          approval_id,
          folder: root,
          target: { relative_path: name, canonical_target: `${root}/${name}` },
          download_href: `${statusPath}/download`,
          deal: null,
          local: { state: denied ? "denied" : "review" },
        });
      case `/api/engine/doc/approvals/${approval_id}/decision`: {
        const input = await request.json();
        assert.equal(input.decision, "deny");
        assert.match(input.idempotency_key, /^[a-f0-9-]{36}$/);
        denied++;
        return Response.json({ result: { id: approval_id, decision: "deny" } });
      }
      case confirmationPath:
        throw Error("a local decline must not submit a Deal confirmation");
      default:
        return Response.json({}, { status: 404 });
    }
  });
  await page.context().addCookies([
    {
      name: "__Host-doctorcre_session",
      value: "synthetic-local-review-session",
      secure: true,
      url: origin.replace("http:", "https:"),
    },
  ]);
  const url = `${origin}/doc-chats?mode=live&chat=${id}`;
  await page.goto(url);
  await expect(page.getByText("Doc answers when your Mac is on.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm & file", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save to Local Folder", exact: true })).toHaveCount(0);
  macOnline = true;
  await page.reload();
  await page.getByRole("button", { name: "Save to Local Folder", exact: true }).click();
  await page.getByRole("button", { name: "Download preview", exact: true }).click();
  await page.getByRole("button", { name: "Review local target" }).click();
  await page.getByRole("button", { name: "Decline local save" }).click();
  await expect(page.getByText("Local save declined.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Local save declined.")).toBeVisible();
  assert.equal(denied, 1);
});
