import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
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

for (const [action, change] of [
  ["Undo rewrite"],
  ["Discard"],
  ["Use my edits"],
  ["Use my edits", "subject"],
  ["Use my edits", "body"],
] as const)
  test(`Home reply attribution after ${action}${change ? ` and a ${change} edit` : ""}`, async (t) => {
    const { page, state, open } = await dashboard(t, 1440, "light");
    const card = draftCard();
    state.items = [card];
    const ids: string[] = [];
    await page.route("**/api/engine/doc/draft-rewrites", (route) => {
      const key = route.request().postDataJSON().idempotency_key;
      ids.push(key);
      return route.fulfill({ status: 202, json: { id: key } });
    });
    await page.route("**/api/engine/doc/draft-rewrites/*", (route) =>
      route.fulfill({ json: { state: "answered", subject: "Plan", body: `Short version ${ids.length}` } }),
    );
    await open("/?mode=live");
    await page.getByRole("button", { name: card.title }).click();
    const pane = page.getByRole("region", { name: `Details for ${card.title}` });
    const click = (name: string) => pane.getByRole("button", { name, exact: true }).click();
    await click("Edit");
    const message = pane.getByRole("textbox", { name: "Message", exact: true });
    await pane.getByLabel("Ask Doc to rewrite").fill("Shorter");
    for (const n of [1, 2]) {
      await click("Rewrite");
      await expect(message).toHaveValue(`Short version ${n}`);
    }
    if (action === "Use my edits") {
      Object.assign(state.draft, { version: 2, subject: "Updated plan", body: newerBody });
      state.items = [{ ...card, source_version: "2" }];
      await page.reload();
      await page.getByRole("button", { name: card.title }).click();
      await click(action);
      await expect(message).toHaveValue("Short version 2");
      const subject = change === "subject" ? "Thursday plan" : "Plan";
      const body = change === "body" ? "My revised plan." : "Short version 2";
      if (change === "subject") await pane.getByLabel("Subject", { exact: true }).fill(subject);
      if (change === "body") await message.fill(body);
      await click("Save draft");
      await expect.poll(() => state.draftWrites.length).toBe(1);
      const save = state.draftWrites[0];
      assert.partialDeepStrictEqual(save, { subject, body, version: 2 });
      if (change === "body") assert.partialDeepStrictEqual(save, { rewrite_id: null });
      else assert.ok(save && !("rewrite_id" in save));
      return;
    }
    await click(action);
    if (action === "Discard") await click("Edit");
    else await expect(message).toHaveValue("Short version 1");
    await message.fill("Short version 1 revised");
    await click("Save draft");
    await expect.poll(() => state.draftWrites.length).toBe(1);
    assert.partialDeepStrictEqual(state.draftWrites[0], {
      rewrite_id: action === "Discard" ? null : ids[0],
      body: "Short version 1 revised",
    });
  });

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

const chatEdits = ["none", "subject", "recipients", "body"] as const;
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
  const wording = { subject: "Plan", body: "See you Thursday." };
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
  const instruction = card.getByLabel("Ask Doc to rewrite");
  await instruction.fill("Make it shorter");
  await instruction.press("Enter");
  const body = card.getByLabel("Body", { exact: true });
  await expect(body).toHaveValue(wording.body);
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
  assert.partialDeepStrictEqual(saves[0], { ...wording, version: 1, rewrite_id: rewriteId });
  assert.partialDeepStrictEqual(saves[1], { subject, body: message, version: 2 });
  if (change === "recipients") assert.deepEqual(saves[1]?.recipients, recipients);
  if (change === "body") assert.partialDeepStrictEqual(saves[1], { rewrite_id: null });
  else assert.ok(saves[1] && !("rewrite_id" in saves[1]));
}
