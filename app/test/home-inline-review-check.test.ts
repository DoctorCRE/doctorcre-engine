import assert from "node:assert/strict";
import test from "node:test";
import type { ReviewRequest } from "../src/ui/home/inbox.tsx";
import { parseReview, type ReviewReference } from "../src/ui/home/review.ts";
import { loadInbox, type RpcCall, required } from "./home-check-support.ts";

const ref = (kind: ReviewReference["kind"]): ReviewReference => ({
  kind,
  item_id: "one",
  source_version: "v1",
  operations:
    kind === "action" ? ["complete-one-action"] : ["edit-email-draft", "dismiss-email-proposal", "submit-email-draft"],
});
const reply = {
  reply_draft: {
    subject: "Synthetic subject",
    body: "Synthetic body",
    to: ["demo@example.test"],
    cc: ["copy@example.test"],
  },
};
const bound = { proposal_id: "00000000-0000-0000-0000-000000000001", base_version: 1 };

test("inline_review_shows_only_supported_operations", () => {
  const reference = ref("reply_draft");
  const result = parseReview(
    {
      ok: true,
      schema_version: "home-review.v1",
      reference,
      detail: reply,
      operations: [
        { verb: "edit-email-draft", args: bound },
        { verb: "dismiss-email-proposal", args: bound },
      ],
    },
    reference,
  );
  assert.deepEqual(
    result.operations.map((choice) => choice.verb),
    ["edit-email-draft", "dismiss-email-proposal"],
  );
  assert.throws(
    () =>
      parseReview(
        {
          ok: true,
          schema_version: "home-review.v1",
          reference,
          detail: reply,
          operations: [{ verb: "delete-deal", args: bound }],
        },
        reference,
      ),
    /supported/,
  );
});

test("detail refuses a different card or version", () => {
  const reference = ref("reply_draft");
  for (const changed of [{ item_id: "other" }, { source_version: "v2" }, { kind: "action" }])
    assert.throws(() =>
      parseReview(
        {
          ok: true,
          schema_version: "home-review.v1",
          reference: { ...reference, ...changed },
          detail: reply,
          operations: [],
        },
        reference,
      ),
    );
});

const { createInboxClient, parseItem } = await loadInbox();
const row = {
  waiting_version: 0,
  waiting_on: null,
  item_id: `reply_draft:${bound.proposal_id}`,
  source_id: bound.proposal_id,
  source_type: "email_proposal",
  source_version: "1",
  source_state: "needs_attention",
  title: "Synthetic reply",
  activity_at: "2026-11-03T12:00:00Z",
  hold_until: null,
  unseen: false,
  disposition: "inbox",
  snoozed_until: null,
  section: "inbox",
  base_version: "opaque:1",
  context_label: null,
  due_on: null,
  open_url: null,
  kind_label: "Reply draft",
  merged_source_ids: [bound.proposal_id],
  action_id: null,
  action_version: null,
  deal_id: null,
  completed_at: null,
  reply_draft_id: bound.proposal_id,
  reply_draft_status: "pending",
};
const snapshot = (items: unknown[]) => ({
  ok: true,
  schema_version: "home-inbox.v5",
  engine_marks: true,
  working_collapsed: true,
  limit: 1000,
  truncated: false,
  items,
});

test("an Engine draft edit receipt refreshes exactly its card without returning unrelated rows", async () => {
  const calls: RpcCall[] = [];
  const current = { ...row, source_version: "2", base_version: "opaque:2" };
  const client = createInboxClient(async (name, args) => {
    calls.push({ name, args });
    return name === "read-home-inbox-v5"
      ? snapshot([
          { ...row, item_id: "notification:unrelated", source_type: "notification", reply_draft_id: null },
          current,
        ])
      : { draft_id: bound.proposal_id, status: "pending", version: 2 };
  });
  const key = crypto.randomUUID();
  const request: ReviewRequest = {
    verb: "edit-email-draft",
    args: { ...bound, subject: "Exact subject", body: "Exact body", idempotency_key: key },
  };
  const result = await required(client.review).run(parseItem(row), request);
  assert.equal(required(result.item).item_id, row.item_id);
  assert.equal(required(result.item).source_version, "2");
  assert.equal(result.saved_version, 2);
  assert.deepEqual(
    calls.map((c) => c.name),
    ["edit-engine-home-draft", "read-home-inbox-v5"],
  );
  assert.deepEqual(required(calls[0]).args, {
    id: bound.proposal_id,
    idempotency_key: key,
    version: 1,
    subject: "Exact subject",
    body: "Exact body",
  });
});

test("wrong-identity Engine draft receipts refuse confirmation and cards without Engine reviews reject review calls", async () => {
  const client = createInboxClient(async (name) =>
    name === "read-home-inbox-v5" ? snapshot([]) : { draft_id: "wrong", status: "dismissed", version: 2 },
  );
  await assert.rejects(
    required(client.review).run(parseItem(row), {
      verb: "dismiss-email-proposal",
      args: { ...bound, reason: "Reviewed", idempotency_key: crypto.randomUUID() },
    }),
  );
  const nonReview = parseItem({ ...row, reply_draft_id: null, reply_draft_status: null });
  await assert.rejects(required(client.review).load(nonReview), /no inline review/);
});

test("producer can offer save and decline without recipients while send requires exact recipients", () => {
  const reference = ref("reply_draft");
  const detail = {
    reply_draft: { subject: "Synthetic subject", body: "", owner: "joe" },
    preview_error: "email_draft_copy_address_missing",
    confirm_verb: null,
  };
  const operations = ["edit-email-draft", "dismiss-email-proposal"].map((verb) => ({ verb, args: bound }));
  const response = { ok: true, schema_version: "home-review.v1", reference, detail, operations };
  const parsed = parseReview(response, reference);
  assert.deepEqual(
    parsed.operations.map((o) => o.verb),
    ["edit-email-draft", "dismiss-email-proposal"],
  );
  if (parsed.kind !== "reply_draft") throw new Error("Expected reply draft review");
  assert.equal(parsed.recipients, null);
  assert.equal(parsed.sendUnavailableReason, "email_draft_copy_address_missing");
  const blank = parseReview(
    { ...response, detail: { ...detail, reply_draft: { ...detail.reply_draft, subject: "" } } },
    reference,
  );
  if (blank.kind !== "reply_draft") throw new Error("Expected reply draft review");
  assert.equal(blank.subject, "");
  const submit = { verb: "submit-email-draft", args: { ...bound, ...reply.reply_draft } };
  assert.throws(() => parseReview({ ...response, operations: [...operations, submit] }, reference), /supported/);
  for (const recipients of [
    { to: [] },
    { to: ["demo@example.test"] },
    { to: ["demo@example.test"], cc: [] },
    { to: ["other@example.test"], cc: ["copy@example.test"] },
  ]) {
    assert.throws(
      () =>
        parseReview(
          { ...response, detail: { reply_draft: { ...detail.reply_draft, ...recipients } }, operations: [submit] },
          reference,
        ),
      /supported/,
    );
  }
});
