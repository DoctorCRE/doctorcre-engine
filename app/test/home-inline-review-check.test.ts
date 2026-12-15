import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import type { ReactElement } from "react";
import type { InboxItem, ReviewClient, ReviewRequest } from "../src/ui/home/inbox.tsx";
import type { ReviewReference } from "../src/ui/home/review.ts";
import { buildModule, loadInbox, moduleExports, type RpcCall, required } from "./home-check-support.ts";

const { parseReview } = moduleExports<Pick<typeof import("../src/ui/home/review.ts"), "parseReview">>(
  await buildModule("src/ui/home/review.ts"),
  { parseReview: "function" },
);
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
  item_id: "one",
  source_id: bound.proposal_id,
  source_type: "email_proposal",
  source_version: "v1",
  source_state: "needs_attention",
  title: "Synthetic reply",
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
  kind_label: "Reply draft",
  merged_source_ids: [],
  action_id: null,
  action_version: null,
  deal_id: null,
  auto_settled: false,
  completed_at: null,
  review_reference: ref("reply_draft"),
};
const snapshot = (items: unknown[]) => ({
  ok: true,
  schema_version: "home-inbox.v5",
  auto_settle_enabled: true,
  working_collapsed: true,
  limit: 1000,
  truncated: false,
  items,
});
test("a receipt refreshes exactly its card without returning unrelated canonical rows", async () => {
  const calls: RpcCall[] = [];
  const current = { ...row, source_version: "v2", review_reference: { ...ref("reply_draft"), source_version: "v2" } };
  const client = createInboxClient(async (name, args) => {
    calls.push({ name, args });
    return name === "read-home-inbox-v5"
      ? snapshot([{ ...row, item_id: "unrelated", review_reference: null }, current])
      : { ok: true, proposal_id: bound.proposal_id, version: 2 };
  });
  const request: ReviewRequest = {
    verb: "edit-email-draft",
    args: { ...bound, subject: "Exact subject", body: "Exact body", idempotency_key: crypto.randomUUID() },
  };
  const result = await required(client.review).run(parseItem(row, "engine"), request);
  assert.equal(required(result.item).item_id, "one");
  assert.equal(required(result.item).source_version, "v2");
  assert.deepEqual(
    calls.map((c) => c.name),
    ["edit-email-draft", "read-home-inbox-v5"],
  );
  assert.deepEqual(required(calls[0]).args, request.args);
});
test("wrong-identity receipts and missing readback never confirm another card", async () => {
  for (const receipt of [
    { ok: true, proposal_id: "wrong", version: 2 },
    { ok: true, proposal_id: bound.proposal_id, version: 2 },
  ]) {
    const client = createInboxClient(async (name) => (name === "read-home-inbox-v5" ? snapshot([]) : receipt));
    await assert.rejects(
      required(client.review).run(parseItem(row, "engine"), {
        verb: "dismiss-email-proposal",
        args: { ...bound, reason: "Reviewed", idempotency_key: crypto.randomUUID() },
      }),
    );
  }
});
test("inline controls require a supported reference matching the card and version", () => {
  assert.deepEqual(parseItem(row, "engine").review_reference, ref("reply_draft"));
  assert.equal(parseItem({ ...row, review_reference: undefined }, "engine").review_reference, undefined);
  for (const review_reference of [
    null,
    { ...ref("reply_draft"), item_id: "other" },
    { ...ref("reply_draft"), source_version: "v2" },
    { ...ref("reply_draft"), operations: ["delete-deal"] },
  ]) {
    assert.equal(parseItem({ ...row, review_reference }, "engine").review_reference, null);
  }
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

test("a suggestion review with the Home switch off dismisses without a Drop dialog", async () => {
  const { JSDOM } = await import("jsdom");
  const reviewBundle = await build({
    stdin: {
      contents: `
      export { ReviewCard } from './src/ui/home/review-card.tsx';
      export { createDraftEdits } from './src/ui/home/draft-edits.ts';
    `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    jsx: "automatic",
    plugins: [
      {
        name: "react-runtime",
        setup(builder) {
          builder.onResolve({ filter: /^react(-dom|\/jsx-runtime)?$/ }, ({ path }) => ({
            path: import.meta.resolve(path),
            external: true,
          }));
        },
      },
    ],
  });
  type DraftEdits = { engine: object; legacy: object };
  type SuggestionReview = {
    kind: "suggestions";
    operations: [];
    proposals: {
      id: string;
      label: string;
      evidence: string;
      canAccept: boolean;
    }[];
  };
  const { ReviewCard, createDraftEdits } = moduleExports<{
    ReviewCard(props: {
      item: InboxItem;
      drafts: DraftEdits;
      client: Pick<ReviewClient<InboxItem>, "run"> & {
        load(): Promise<SuggestionReview>;
      };
      close(): void;
      busy(): void;
      confirmed(): void;
    }): ReactElement;
    createDraftEdits(): DraftEdits;
  }>(
    await import(
      `data:text/javascript;base64,${Buffer.from(required(reviewBundle.outputFiles[0]).text).toString("base64")}`
    ),
    { ReviewCard: "function", createDraftEdits: "function" },
  );
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { window } = new JSDOM("<main></main>");
  const globals = { window, document: window.document, FormData: window.FormData, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  const root = createRoot(required(window.document.querySelector("main")));
  const suggestion = {
    ...row,
    item_id: `suggestion:${bound.proposal_id}`,
    title: "Synthetic suggestion",
    kind_label: "Task",
    review_reference: null,
  };
  const client = createInboxClient(async () => snapshot([suggestion]));
  const item = required((await client.read()).items[0]);
  assert.equal(item.engine_marks, undefined);
  const requests: ReviewRequest[] = [];
  try {
    await act(async () =>
      root.render(
        createElement(ReviewCard, {
          item,
          drafts: createDraftEdits(),
          client: {
            load: async (): Promise<SuggestionReview> => ({
              kind: "suggestions",
              operations: [],
              proposals: [
                {
                  id: bound.proposal_id,
                  label: "Next step",
                  evidence: "Synthetic note",
                  canAccept: true,
                },
              ],
            }),
            run: async (_item, request) => {
              requests.push(request);
              return { item: null };
            },
          },
          close() {},
          busy() {},
          confirmed() {},
        }),
      ),
    );
    const dismiss = [...window.document.querySelectorAll("button")].find((button) => button.textContent === "Dismiss");
    assert.ok(dismiss, "Legacy suggestion has a Dismiss button");
    await act(async () => dismiss.click());
    assert.equal(window.document.querySelector("dialog"), null);
    assert.equal(requests.length, 1);
    assert.equal(required(requests[0]).args.decision, "dismiss");
    assert.equal("reason" in required(requests[0]).args, false);
  } finally {
    await act(async () => root.unmount());
    window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
