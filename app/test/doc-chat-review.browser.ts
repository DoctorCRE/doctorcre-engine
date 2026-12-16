import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { zipSync } from "fflate";
import {
  answeredTurn,
  confirmationPath,
  conversation,
  created_at,
  deal,
  detailPath,
  docChatFixture,
  docSocket,
  editedTurnId,
  id,
  savedId,
} from "./doc-chat-fixture.ts";

test("Ask Doc retries a failed Home note with the original command when the receipt is lost", async (t) => {
  const note = {
    ...answeredTurn,
    idempotency_key: savedId,
    home_note: true,
    state: "failed",
    answer: null,
    question: "Hold the sample step.",
    failure_reason: "Doc could not reach the linked Mac.",
  };
  const paths: string[] = [];
  const bodies: string[] = [];
  let released = false;
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === detailPath)
      return Response.json({
        conversation,
        turns: released ? [note, { ...note, id: editedTurnId, position: 2, state: "queued" }] : [note],
      });
    if (path === "/api/engine/doc/home-notes" || path === "/api/engine/doc/turns") {
      paths.push(path);
      bodies.push(await request.text());
      if (bodies.length === 1) return new Response(null, { status: 503 });
      released = true;
      return Response.json({ conversation_id: id, turn_id: editedTurnId }, { status: 202 });
    }
    return new Response(null, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?chat=${id}&mode=live`);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("button", { name: "Check outcome", exact: true })).toBeVisible();
  const reply = page.waitForResponse((response) => response.url().endsWith("/api/engine/doc/home-notes"));
  await page.getByRole("button", { name: "Check outcome", exact: true }).click();
  const accepted = await reply;
  assert.equal(accepted.status(), 202, await accepted.text());
  await expect.poll(() => paths).toEqual(["/api/engine/doc/home-notes", "/api/engine/doc/home-notes"]);
  await expect(page.getByText("Note left for Doc")).toBeVisible();
  assert.deepEqual(paths, ["/api/engine/doc/home-notes", "/api/engine/doc/home-notes"]);
  const [body, replayed] = bodies;
  assert.ok(body);
  assert.equal(body, replayed);
  assert.deepEqual(JSON.parse(body), {
    action: "retry",
    conversation_id: id,
    turn_id: note.id,
    idempotency_key: JSON.parse(body).idempotency_key,
  });
});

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
    const url = new URL(request.url);
    switch (url.pathname) {
      case "/api/engine/home/filing-options":
        return Response.json({
          proposal_id: url.searchParams.get("proposal_id"),
          activity_id: url.searchParams.get("activity_id"),
          routing_revision: "1",
          allowed: legacy ? ["deal", "client", "lead"] : ["deal", "vendor", "client", "lead"],
          filed_deals: [],
          suggested: [],
          matches: [],
          next: null,
          directory: [{ ...deal, client: null, stage: "pending", parked: false, fileable: true }],
        });
      case `/api/engine/proposals/${proposalId}`:
        previews.push({ id: proposalId, deal_id: url.searchParams.get("deal_id") });
        return Response.json({ reason_required: true, hint });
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
          ...(grouped
            ? [{ id: siblingId, activity_id: displayId, activity_kind: "email", kind: "possible_new_deal" }]
            : []),
          {
            id: proposalId,
            activity_id: activityId,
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
        source_activity: { kind: "email", id: activityId, subject: "Suite plans" },
        thread: [
          { activity_id: id, happened_at: created_at, body: "The first message." },
          { activity_id: activityId, happened_at: "2026-01-02T00:00:00Z", body: "The message under review." },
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
  const thread = page.getByRole("region", { name: "Email thread" });
  const emails = thread.getByRole("article");
  const earlier = ["The message under review.", "The first message."];
  await expect(emails).toHaveCount(1);
  await expect(emails).toContainText("The newest message.");
  await expect(thread.getByRole("listitem")).toContainText(earlier);
  await thread.getByRole("button", { name: "Show earlier emails (2)" }).click();
  await expect(emails).toHaveCount(3);
  await expect(emails).toContainText(["The newest message.", ...earlier]);
  await expect(askDoc).toHaveCount(1);
  await askDoc.click();
  await expect(page.getByLabel("Question for Doc")).toHaveValue("Where should I file this email?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(advice)).toBeVisible();
  assert.deepEqual(asks, [{ ...context, workflow: "email_filing", proposal_id: proposalId }]);
  assert.deepEqual(writes, []);
  await openReview();
  await expect(filing.getByRole("button", { name: /Deal · Example Clinic/ })).toBeVisible();
  await expect(filing.getByRole("button", { name: "Not a deal / Don’t file", exact: true })).toBeVisible();
  await expect(filing.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
});

test("A linked filing hidden in a grouped Home row opens the requested proposal", async (t) => {
  const { filing, reads, proposalId, decisions } = await filingReviewFixture(t, true);
  await expect(filing.getByRole("button", { name: /Deal · Example Clinic/ })).toBeVisible();
  assert.deepEqual(reads, [proposalId]);
  await filing.getByRole("button", { name: "Not a deal / Don’t file", exact: true }).click();
  await expect
    .poll(() => decisions)
    .toEqual([
      {
        id: proposalId,
        decision: "dismiss",
        reason: "Not a deal / Personal",
        activity_id: "00000000-0000-4000-8000-000000000012",
        idempotency_key: expect.any(String),
      },
    ]);
});

test("An exact legacy filing in Home requires a reason before accepting", async (t) => {
  const { filing, previews, decisions, deal, hint, proposalId } = await filingReviewFixture(t, false, true);
  await filing.getByRole("button", { name: /Deal · Example Clinic/ }).click();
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

for (const [width, height] of [
  [1440, 900],
  [1280, 800],
  [390, 844],
] as const) {
  test(`Doc review keeps the displayed Cc across a lost approval at ${width}×${height}`, async (t) => {
    const cc = "reviewed-copy@example.test";
    const changed = "new-copy@example.test";
    const rewritePath = "/api/engine/doc/draft-rewrites";
    const emailPath = `/api/engine/doc/email-drafts/${answeredTurn.id}`;
    const card = {
      id: answeredTurn.id,
      conversation_id: id,
      target_kind: "deal",
      target_id: deal.ref.id,
      approved: false,
      version: 7,
      cc,
      recipients: ["original@example.test"],
      subject: "Initial subject",
      body: "Initial body",
      copies: [],
    };
    const approvals: unknown[] = [];
    const rewrites: unknown[] = [];
    let displayedCc = cc;
    const { page, origin } = await docChatFixture(
      t,
      async (request) => {
        const path = new URL(request.url).pathname;
        if (path === "/api/engine/doc/conversations")
          return Response.json({ conversations: [conversation], next_before: null });
        if (path === detailPath)
          return Response.json({
            conversation,
            turns: [{ ...answeredTurn, idempotency_key: id, email_draft: { ...card, cc: displayedCc } }],
          });
        if (path === rewritePath) {
          const intent = await request.json();
          rewrites.push(intent);
          return Response.json({ id: intent.idempotency_key }, { status: 202 });
        }
        if (path.startsWith(`${rewritePath}/`))
          return Response.json({ state: "answered", subject: "Short subject", body: "Short body." });
        if (path === `${emailPath}/approval`) {
          approvals.push(await request.json());
          if (approvals.length === 1) {
            displayedCc = changed;
            return Response.json({ error: "example_response_lost" }, { status: 503 });
          }
        }
        if (path === emailPath || path === `${emailPath}/approval`)
          return Response.json({
            ...card,
            cc: null,
            approved: true,
            version: 8,
            copies: [
              {
                recipient: "edited@example.test",
                draft_id: savedId,
                version: 8,
                attempt_id: null,
                outcome: "pending",
                retry_eligible: false,
                review_required_at: created_at,
              },
            ],
          });
        return new Response(null, { status: 404 });
      },
      undefined,
      { viewport: { width, height } },
    );
    await page.goto(`${origin}/doc-chats?id=${id}&mode=live`);
    const draft = page.getByRole("region", { name: "Email draft" });
    const copy = draft.getByRole("textbox", { name: "Cc", exact: true });
    await expect(copy).toHaveValue(cc);
    await expect(copy).toHaveAttribute("readonly", "");
    await draft.getByLabel("To", { exact: true }).fill("edited@example.test");
    await draft.getByLabel("Body", { exact: true }).fill("Unsaved body text");
    const instruction = draft.getByLabel("Ask Doc to rewrite");
    await instruction.fill("Shorten this");
    await instruction.press("Enter");
    await expect(draft.getByLabel("Subject", { exact: true })).toHaveValue("Short subject");
    assert.partialDeepStrictEqual(rewrites[0], {
      target: { kind: "doc_email", draft_id: answeredTurn.id, version: 7 },
      subject: "Initial subject",
      body: "Unsaved body text",
    });
    assert.equal(approvals.length, 0);
    await mkdir("out/test-artifacts/doc-email", { recursive: true });
    await draft.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `out/test-artifacts/doc-email/review-${width}x${height}.png` });
    await draft.getByRole("button", { name: "Approve and send" }).click();
    await expect(draft.getByRole("button", { name: "Check approval" })).toBeVisible();
    await page.reload();
    await expect(copy).toHaveValue(cc);
    await draft.getByRole("button", { name: "Check approval" }).click();
    await expect(draft.getByText("Needs review")).toBeVisible();
    await expect(draft.getByRole("button", { name: "Retry" })).toHaveCount(0);
    assert.deepEqual(approvals[1], approvals[0]);
    assert.partialDeepStrictEqual(approvals[1], {
      cc,
      recipients: ["edited@example.test"],
      version: 7,
      subject: "Short subject",
      body: "Short body.",
    });
  });
}

test("Doc rewrites an unsaved reply proposal and confirms only the reviewed local wording", async (t) => {
  const proposal = {
    kind: "reply_draft",
    target: { ref: { kind: "email", id: savedId }, label: "Example mailbox message", href: "/" },
    subject: "Original proposal",
    body: "Original reply.",
  };
  const turn = {
    ...answeredTurn,
    idempotency_key: id,
    answer: { ...answeredTurn.answer, proposal },
  };
  const rewritePath = "/api/engine/doc/draft-rewrites";
  const rewrites: unknown[] = [],
    confirmations: unknown[] = [];
  const { page, origin } = await docChatFixture(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (path === detailPath) return Response.json({ conversation, turns: [turn] });
    if (path === rewritePath) {
      const intent = await request.json();
      rewrites.push(intent);
      return Response.json({ id: intent.idempotency_key }, { status: 202 });
    }
    if (path.startsWith(`${rewritePath}/`))
      return Response.json({ state: "answered", subject: "Reviewed subject", body: "Reviewed reply." });
    if (path === confirmationPath) {
      confirmations.push(await request.json());
      return Response.json({ result: { kind: "reply_draft", id: savedId, existing: true, href: "/" } });
    }
    return new Response(null, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?id=${id}&mode=live`);
  const instruction = page.getByLabel("Ask Doc to rewrite");
  const reply = page.getByLabel("Reply", { exact: true });
  await reply.fill("My edit before asking");
  await instruction.fill("Make it shorter");
  await instruction.press("Enter");
  await expect(reply).toHaveValue("Reviewed reply.");
  assert.partialDeepStrictEqual(rewrites[0], {
    target: { kind: "local" },
    subject: proposal.subject,
    body: "My edit before asking",
  });
  assert.equal(confirmations.length, 0);
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.poll(() => confirmations.length).toBe(1);
  assert.partialDeepStrictEqual(confirmations[0], { edits: { subject: "Reviewed subject", body: "Reviewed reply." } });
});
