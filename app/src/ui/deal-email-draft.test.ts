/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import type { DealEmailDraftReceipt } from "../../../shared/deals.ts";
import { type DealEmailDraftFetch, dealEmailDraftSignature, saveDealEmailDraft } from "./deal-email-draft.ts";

const jsonObject = z.record(z.string(), z.unknown());

const deal = "00000000-0000-4000-8000-000000000201";
const draftId = "00000000-0000-4000-8000-000000000202";
const conversationId = "00000000-0000-4000-8000-000000000203";
const mailboxUserId = "00000000-0000-4000-8000-000000000204";

function receipt(overrides: Partial<DealEmailDraftReceipt> = {}): DealEmailDraftReceipt {
  return {
    draft_id: draftId,
    conversation_id: conversationId,
    turn_id: draftId,
    version: 1,
    state: "pending",
    approved: false,
    mailbox_user_id: mailboxUserId,
    target: { kind: "deal", id: deal },
    recipients: ["counsel@example.test"],
    subject: "Example subject",
    body: "Example body",
    review_href: `/api/engine/doc/email-drafts/${draftId}`,
    ...overrides,
  };
}

test("posts normalized payload, reuses stable idempotency_key on retry, and mints a fresh key when content changes", async () => {
  const calls: Array<{ path: string; method: string; contentType: string | null; body: Record<string, unknown> }> = [];
  let failOnce = true;
  const request: DealEmailDraftFetch = async (path, init) => {
    const raw = init?.body;
    assert.ok(typeof raw === "string");
    const body = jsonObject.parse(JSON.parse(raw));
    calls.push({
      path,
      method: init?.method ?? "GET",
      contentType: new Headers(init?.headers).get("content-type"),
      body,
    });
    if (failOnce) {
      failOnce = false;
      return Response.json({ error: "database_unavailable" }, { status: 503 });
    }
    return Response.json(receipt({ subject: String(body.subject), body: String(body.body) }), { status: 201 });
  };

  const base = {
    deal,
    request,
    source_kind: "closing_room" as const,
    label: "  Closing coordination packet  ",
    recipients: [" Counsel@Example.Test ", "counsel@example.test"],
    subject: "  Closing update  ",
    body: "Hello,\n\nHere is where closing stands.",
  };

  const first = await saveDealEmailDraft(base);
  assert.deepEqual(first, {
    ok: false,
    reason: "failed",
    message: "Couldn’t save the mailbox draft.",
  });

  const retry = await saveDealEmailDraft(base);
  assert.equal(retry.ok, true);
  if (retry.ok) {
    assert.equal(retry.message, "Draft saved to your mailbox.");
    assert.equal(retry.draft.draft_id, draftId);
  }

  const changedSubject = await saveDealEmailDraft({ ...base, subject: "Closing update v2" });
  assert.equal(changedSubject.ok, true);
  const changedBody = await saveDealEmailDraft({ ...base, body: "Updated body" });
  assert.equal(changedBody.ok, true);
  const changedRecipient = await saveDealEmailDraft({ ...base, recipients: ["title@example.test"] });
  assert.equal(changedRecipient.ok, true);

  assert.equal(calls.length, 5);
  assert.equal(calls[0]?.path, `/api/engine/deals/${deal}/email-draft`);
  assert.equal(calls[0]?.method, "POST");
  assert.equal(calls[0]?.contentType, "application/json");
  assert.deepEqual(calls[0]?.body.recipients, ["counsel@example.test"]);
  assert.equal(calls[0]?.body.label, "Closing coordination packet");
  assert.equal(calls[0]?.body.subject, "Closing update");
  assert.equal(calls[0]?.body.source_kind, "closing_room");

  const firstKey = String(calls[0]?.body.idempotency_key);
  assert.match(firstKey, /^[0-9a-f-]{36}$/);
  assert.equal(calls[1]?.body.idempotency_key, firstKey);
  assert.notEqual(calls[2]?.body.idempotency_key, firstKey);
  assert.notEqual(calls[3]?.body.idempotency_key, firstKey);
  assert.notEqual(calls[4]?.body.idempotency_key, firstKey);
  assert.equal(
    dealEmailDraftSignature({ ...base, recipients: ["counsel@example.test"] }),
    dealEmailDraftSignature(base),
  );
});

test("maps blocked recipient 409, read-only 403, network failure, and abort cleanly", async () => {
  const blockedRequest: DealEmailDraftFetch = async () =>
    Response.json(
      { error: "draft_changed", reason: "recipient_blocked", hold_reason: "Client asked not to email" },
      { status: 409 },
    );
  const blocked = await saveDealEmailDraft({
    deal,
    request: blockedRequest,
    source_kind: "contract_review",
    label: "Note to counsel",
    recipients: ["blocked@example.test"],
    subject: "Review draft",
    body: "Please review.",
  });
  assert.deepEqual(blocked, {
    ok: false,
    reason: "recipient_blocked",
    message: "Can’t save draft. A recipient is on a do-not-contact hold (Client asked not to email).",
  });

  const blockedNoReason = await saveDealEmailDraft({
    deal,
    request: async () => Response.json({ error: "draft_changed", reason: "recipient_blocked" }, { status: 409 }),
    source_kind: "contract_review",
    label: "Note to counsel",
    recipients: ["blocked@example.test"],
    subject: "Review draft",
    body: "Please review.",
  });
  assert.deepEqual(blockedNoReason, {
    ok: false,
    reason: "recipient_blocked",
    message: "Can’t save draft. A recipient is on a do-not-contact hold.",
  });

  const readOnly = await saveDealEmailDraft({
    deal,
    request: async () => Response.json({ error: "read_only_session" }, { status: 403 }),
    source_kind: "buildout",
    label: "Missing-bid request",
    recipients: ["builder@example.test"],
    subject: "Missing bid",
    body: "Please send pricing.",
  });
  assert.deepEqual(readOnly, {
    ok: false,
    reason: "read_only",
    message: "Can’t save drafts in read-only mode.",
  });

  const network = await saveDealEmailDraft({
    deal,
    request: async () => {
      throw new TypeError("Failed to fetch");
    },
    source_kind: "closing_room",
    label: "Closing coordination packet",
    recipients: ["counsel@example.test"],
    subject: "Closing update",
    body: "Attached.",
  });
  assert.deepEqual(network, {
    ok: false,
    reason: "failed",
    message: "Couldn’t save the mailbox draft. Check your connection and try again.",
  });

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    saveDealEmailDraft({
      deal,
      request: async () => {
        throw new DOMException("Aborted", "AbortError");
      },
      source_kind: "closing_room",
      label: "Closing coordination packet",
      recipients: ["counsel@example.test"],
      subject: "Closing update",
      body: "Attached.",
      signal: controller.signal,
    }),
  );
});
