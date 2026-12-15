import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { D2, type InboundDecision } from "../../shared/doc-deal-decisions.ts";
import {
  answeredTurn,
  confirmationPath,
  conversation,
  deal,
  detailPath,
  docChatFixture,
  id,
  savedId,
} from "./doc-chat-fixture.ts";
import { dashboard, draftCard, useHomeSectionsArtifact as prepareHome } from "./home-sections-fixture.mjs";

prepareHome();

const newerBody = "I saved a much longer message in another tab with the full plan for Thursday.";

function assertRewriteId(payload: Record<string, unknown> | undefined, expected: string | null | undefined) {
  assert.ok(payload, "Expected an outgoing draft write");
  assert.equal("rewrite_id" in payload, expected !== undefined);
  assert.equal(payload.rewrite_id, expected);
}

for (const [action, change] of [
  ["Undo rewrite"],
  ["Discard"],
  ["Use my edits"],
  ["Use my edits", "subject"],
  ["Use my edits", "recipients"],
  ["Use my edits", "body"],
  ["Use my edits", "manual"],
] as const) {
  const title =
    change === "recipients"
      ? "Home reply attribution after a conflict and recipient correction"
      : change === "manual"
        ? "Home rebase preserves attribution for a manual edit"
        : `Home reply attribution after ${action}${change ? ` and a ${change} edit` : ""}`;
  test(title, async (t) => {
    const { page, state, open } = await dashboard(t, 1440, "light");
    const card = draftCard();
    state.items = [card];
    const originalSubject = state.draft.subject;
    const ids: string[] = [];
    await page.route("**/api/engine/doc/draft-rewrites", (route) => {
      const key = route.request().postDataJSON().idempotency_key;
      ids.push(key);
      return route.fulfill({ status: 202, json: { id: key } });
    });
    await page.route("**/api/engine/doc/draft-rewrites/*", (route) =>
      route.fulfill({ json: { state: "answered", subject: "Plan", body: `Short version ${ids.length}` } }),
    );
    const submissions: Record<string, unknown>[] = [];
    await page.route("**/mcp", (route) => {
      const { id, params } = route.request().postDataJSON();
      if (params.name !== "submit-engine-home-draft") return route.fallback();
      submissions.push(params.arguments);
      const result = { draft_id: state.draft.draft_id, status: "approved", version: 3 };
      return route.fulfill({
        json: { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
      });
    });
    await open("/?mode=live");
    await page.getByRole("button", { name: card.title }).click();
    const pane = page.getByRole("region", { name: `Details for ${card.title}` });
    const click = (name: string) => pane.getByRole("button", { name, exact: true }).click();
    await click("Edit");
    const message = pane.getByRole("textbox", { name: "Message", exact: true });
    const retainedBody = change === "manual" ? "My original edit." : "Short version 2";
    if (change === "manual") await message.fill(retainedBody);
    else {
      await pane.getByLabel("Ask Doc to rewrite").fill("Shorter");
      for (const n of [1, 2]) {
        await click("Rewrite");
        await expect(message).toHaveValue(`Short version ${n}`);
      }
    }
    if (action === "Use my edits") {
      const status = change === "recipients" ? "failed" : "pending";
      Object.assign(state.draft, {
        version: 2,
        subject: "Updated plan",
        body: newerBody,
        status,
        ...(status === "failed" && { failure_reason: "submission_recipients_invalid" }),
      });
      const updatedCard = { ...card, source_version: "2", reply_draft_status: status };
      state.items = [updatedCard];
      await click("Save draft");
      await click("Review updated card");
      await expect.poll(() => state.draftWrites.length).toBe(1);
      const rewriteId = change === "manual" ? null : ids[1];
      assert.notEqual(rewriteId, undefined);
      assertRewriteId(state.draftWrites[0], rewriteId);
      if (change === "recipients") {
        const to = "another@example.test";
        await pane.getByLabel("To", { exact: true }).fill(to);
        await click("Send reply");
        await expect.poll(() => submissions.length).toBe(1);
        const submission = submissions[0];
        assert.ok(submission);
        assert.partialDeepStrictEqual(submission, { to, subject: "Updated plan", body: newerBody, version: 2 });
        assertRewriteId(submission, undefined);
        return;
      }
      await click(action);
      if (!change) {
        await page.reload();
        await page.getByRole("button", { name: card.title }).click();
      }
      await expect(message).toHaveValue(retainedBody);
      const subjectField = pane.getByLabel("Subject", { exact: true });
      const subject = change === "subject" ? "Thursday plan" : change === "manual" ? originalSubject : "Plan";
      const body = change === "body" ? "My revised plan." : retainedBody;
      if (change === "subject") await subjectField.fill(subject);
      if (change === "body") await message.fill(body);
      await click("Save draft");
      await expect.poll(() => state.draftWrites.length).toBe(2);
      const save = state.draftWrites[1];
      assert.partialDeepStrictEqual(save, { subject, body, version: 2 });
      assertRewriteId(save, change === "body" || change === "manual" ? null : undefined);
      return;
    }
    await click(action);
    if (action === "Discard") await click("Edit");
    else await expect(message).toHaveValue("Short version 1");
    await message.fill("Short version 1 revised");
    await click("Save draft");
    await expect.poll(() => state.draftWrites.length).toBe(1);
    const rewriteId = action === "Discard" ? null : ids[0];
    assert.notEqual(rewriteId, undefined);
    assert.partialDeepStrictEqual(state.draftWrites[0], { body: "Short version 1 revised" });
    assertRewriteId(state.draftWrites[0], rewriteId);
  });
}

for (const lateBody of [null, "Can we also discuss the renewal option?"]) {
  const title = lateBody
    ? "Home keeps broker wording typed during a revised message save"
    : "Home clears the broker edit after a clean revised message save";
  test(title, async (t) => {
    const { page, state, open } = await dashboard(t, 1440, "light");
    const card = draftCard();
    state.items = [card];
    const draftId = state.draft.draft_id;
    const digest = "b".repeat(64);
    const revisedDecision = (revision: number, basisHash: string): InboundDecision => ({
      ...D2,
      digest,
      basis_hash: basisHash,
      covered: [{ kind: "reply", id: draftId, version: revision }],
      effects: [
        {
          kind: "draft",
          audience: "broker",
          state: revision === 1 ? "changed" : "review",
          draft: { kind: "reply", id: draftId, revision },
        },
      ],
    });
    let decision = revisedDecision(1, D2.digest);
    const subject = "Revised rent";
    const body = "We can discuss the revised rent on Thursday.";
    const acknowledge = Promise.withResolvers<void>();
    t.after(() => acknowledge.resolve());
    const path = "/api/engine/doc/deal-decisions";
    const reviewPath = `**${path}/${D2.source.activity_id}/review`;
    await page.route(`**${path}`, (route) =>
      route.fulfill({ json: { decisions: [decision], withdrawn: [], handled: [] } }),
    );
    await page.route(reviewPath, async (route) => {
      await acknowledge.promise;
      decision = revisedDecision(2, digest);
      state.items = [{ ...card, source_version: "2" }];
      Object.assign(state.draft, { version: 2, subject, body });
      return route.fulfill({ json: { status: "reviewed", deal_id: D2.deal_id, activity_id: D2.source.activity_id } });
    });

    const row = page.getByRole("button", { name: new RegExp(D2.reason) });
    const workbench = page.getByRole("region", { name: "Deal decision" });
    const reply = workbench.getByRole("button", { name: "Reply to broker", exact: true });
    await open("/?mode=live");
    await row.click();
    await workbench.getByRole("button", { name: "Review revised messages" }).click();
    const editor = workbench.getByRole("region", { name: "Re-review messages" });
    await editor.getByRole("textbox", { name: "Subject" }).fill(subject);
    const message = editor.getByRole("textbox", { name: "Message" });
    await message.fill(body);
    const request = page.waitForRequest(reviewPath);
    await editor.getByRole("button", { name: "Save reviewed messages" }).click();
    assert.deepEqual((await request).postDataJSON().drafts, [
      { audience: "broker", draft: { kind: "reply", id: draftId, revision: 1 }, subject, body },
    ]);
    if (lateBody) await message.fill(lateBody);
    acknowledge.resolve();
    await expect(reply).toBeVisible();

    if (!lateBody) {
      await page.reload();
      await row.click();
    }
    await reply.click();
    await expect(workbench.getByText(body, { exact: true }).first()).toBeVisible();
    const unsaved = workbench.getByRole("region", { name: "Your unsaved edit", exact: true });
    const send = workbench.getByRole("button", { name: "Send reply", exact: true });
    if (lateBody) {
      await expect(unsaved).toContainText(lateBody);
      await expect(send).toBeDisabled();
      await unsaved.getByRole("button", { name: "Use my edits" }).click();
      await workbench.getByRole("button", { name: "Save draft", exact: true }).click();
      await expect.poll(() => state.draftWrites.length).toBe(1);
      assert.partialDeepStrictEqual(state.draftWrites[0], { subject, body: lateBody, version: 2 });
      assertRewriteId(state.draftWrites[0], undefined);
    } else {
      await expect(unsaved).toHaveCount(0);
      await expect(send).toBeEnabled();
    }
  });
}

test("a chat proposal keeps its turn's rewrite through a final edit", async (t) => {
  const proposal = {
    kind: "reply_draft",
    target: { ref: { kind: "email", id: savedId }, label: "Example mailbox message", href: "/" },
    subject: "Original proposal",
    body: "Original reply.",
  };
  const turn = { ...answeredTurn, idempotency_key: id, answer: { ...answeredTurn.answer, proposal } };
  const path = "/api/engine/doc/draft-rewrites";
  let rewrite: { target: unknown; idempotency_key: string } | undefined;
  const saves: unknown[] = [];
  const { page, origin } = await docChatFixture(t, async (request) => {
    const url = new URL(request.url).pathname;
    if (url === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (url === detailPath) return Response.json({ conversation, turns: [turn] });
    if (url === path) {
      rewrite = await request.json();
      return Response.json({ id: rewrite?.idempotency_key }, { status: 202 });
    }
    if (url.startsWith(`${path}/`))
      return Response.json({ state: "answered", subject: "Plan", body: "See you Thursday." });
    if (url === confirmationPath) {
      saves.push(await request.json());
      return Response.json({ result: { kind: "reply_draft", id: savedId, existing: false, href: "/" } });
    }
    return new Response(null, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?id=${id}&mode=live`);
  const instruction = page.getByLabel("Ask Doc to rewrite");
  await instruction.fill("Make it shorter");
  await instruction.press("Enter");
  const reply = page.getByLabel("Reply", { exact: true });
  await expect(reply).toHaveValue("See you Thursday.");
  assert.deepEqual(rewrite?.target, { kind: "local", editor_id: turn.id });
  await reply.fill("See you Thursday morning.");
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  assert.partialDeepStrictEqual(saves[0], {
    edits: { subject: "Plan", body: "See you Thursday morning.", rewrite_id: rewrite?.idempotency_key },
  });
});

const chatEdits = ["none", "subject", "recipients", "body", "manual"] as const;
for (const change of chatEdits)
  test(`Chat rewrite attribution after Load latest draft (changed field: ${change})`, (t) =>
    saveRebasedChat(t, change));

async function saveRebasedChat(t: TestContext, change: (typeof chatEdits)[number]) {
  const proposal = {
    kind: "new_email",
    target: deal,
    recipients: ["recipient@example.test"],
    subject: "Initial subject",
    body: "Initial body",
  };
  const draft = {
    id: answeredTurn.id,
    conversation_id: id,
    mailbox_user_id: id,
    target_kind: deal.ref.kind,
    target_id: deal.ref.id,
    recipients: proposal.recipients,
    cc: "partner@example.test",
    subject: proposal.subject,
    body: proposal.body,
    version: 1,
    approved: false,
    copies: [],
  };
  const turn = {
    ...answeredTurn,
    idempotency_key: id,
    context: { ...deal.ref, skill: "requirement_email" },
    email_draft: draft,
    answer: { ...answeredTurn.answer, proposal, sources: [deal] },
  };
  const path = `/api/engine/doc/email-drafts/${draft.id}`;
  const rewrites = "/api/engine/doc/draft-rewrites";
  const wording =
    change === "manual"
      ? { subject: draft.subject, body: "My original edit." }
      : { subject: "Plan", body: "See you Thursday." };
  const subject = change === "subject" ? "Thursday plan" : wording.subject;
  const message = change === "body" ? "My revised plan." : wording.body;
  const recipients = change === "recipients" ? ["another@example.test"] : draft.recipients;
  const saves: Record<string, unknown>[] = [];
  let rewriteId: string | undefined;
  const { page, origin } = await docChatFixture(t, async (request) => {
    const url = new URL(request.url).pathname;
    if (url === "/api/engine/doc/conversations")
      return Response.json({ conversations: [conversation], next_before: null });
    if (url === detailPath) return Response.json({ conversation, turns: [turn] });
    if (url === rewrites) {
      rewriteId = (await request.json()).idempotency_key;
      return Response.json({ id: rewriteId }, { status: 202 });
    }
    if (url === `${rewrites}/${rewriteId}`) return Response.json({ state: "answered", ...wording });
    if (url === path) return Response.json({ ...draft, version: 2, body: newerBody });
    if (url === `${path}/edit`) {
      saves.push(await request.json());
      if (saves.length === 1) return Response.json({ error: "version_conflict", version: 2 }, { status: 409 });
      return Response.json({ ...draft, subject, body: message, recipients, version: 3 });
    }
    return new Response(null, { status: 404 });
  });
  await page.goto(`${origin}/doc-chats?id=${id}&mode=live`);
  const card = page.getByRole("region", { name: "Email draft" });
  const body = card.getByLabel("Body", { exact: true });
  if (change === "manual") await body.fill(wording.body);
  else {
    const instruction = card.getByLabel("Ask Doc to rewrite");
    await instruction.fill("Make it shorter");
    await instruction.press("Enter");
    await expect(body).toHaveValue(wording.body);
  }
  const save = card.getByRole("button", { name: "Save draft", exact: true });
  await save.click();
  await card.getByRole("button", { name: "Load latest draft" }).click();
  await expect(card.getByRole("alert")).toContainText("Latest email draft loaded");
  await expect(body).toHaveValue(wording.body);
  if (change === "subject") await card.getByLabel("Subject", { exact: true }).fill(subject);
  if (change === "recipients") await card.getByLabel("To", { exact: true }).fill(recipients.join(", "));
  if (change === "body") await body.fill(message);
  await save.click();
  await expect(card.getByRole("alert")).toContainText("Draft saved");
  const [attempt, rebased] = saves;
  assert.ok(attempt && rebased);
  assert.partialDeepStrictEqual(attempt, {
    ...(change !== "manual" && { subject: wording.subject }),
    body: wording.body,
    version: 1,
  });
  const expectedRewriteId = change === "manual" ? null : rewriteId;
  assert.notEqual(expectedRewriteId, undefined);
  assertRewriteId(attempt, expectedRewriteId);
  assert.partialDeepStrictEqual(rebased, { ...(change !== "manual" && { subject }), body: message, version: 2 });
  if (change === "manual") assert.ok(!("subject" in rebased));
  if (change === "recipients") assert.deepEqual(rebased.recipients, recipients);
  assertRewriteId(rebased, change === "body" || change === "manual" ? null : undefined);
}
