import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { WritingChanged } from "../draft-steering.ts";
import {
  checkWeeklyLocalCopy,
  composition,
  emailRequest,
  emailStatus,
  instructionFor,
  parseUnsafeCopyRefusal,
  requestEmail,
  selectedPassage,
  skipWeeklyUpdate,
  UnconfirmedWeeklySkip,
  WeeklySkipRefusal,
  withinPassage,
} from "./email-edit.ts";

// App CI installs dependencies only under app/, including the parser's Zod dependency.
const zod = import.meta.resolve("zod");
const hook = registerHooks({
  resolve(name, context, next) {
    return next(name === "zod" ? zod : name, context);
  },
});
const parser = new URL("../../../../engine/doc-rewrite-prompt.ts", import.meta.url);
const { outboundEdits }: { outboundEdits(instruction: string): { ask: string } } = await import(parser.href);
hook.deregister();

for (const brief of ["Warmer", "Use a friendly tone"])
  test(`the writer parses a selected passage for ${brief}`, () => {
    const copy = { subject: "Visit", body: "Hi 😀. We can meet. Thanks." };
    const instruction = instructionFor(brief, selectedPassage(copy, 7, 19));
    const { ask } = outboundEdits(instruction);
    assert.ok(ask.startsWith(brief));
    assert.match(ask, /only.*UTF-16.*7.*19.*end excluded/i);
  });

test("a selected rewrite can change only the UTF-16 range, even with repeated text and emoji", () => {
  const copy = { subject: "Visit", body: "😀 go go today" };
  const selection = selectedPassage(copy, 6, 8);
  assert.ok(selection);
  assert.match(instructionFor("Warmer", selection), /only.*6.*8/i);
  assert.equal(withinPassage({ ...copy, body: "😀 go please go today" }, selection), true);
  for (const body of ["😀 please go go today", "😀 go go tomorrow", "go today"])
    assert.equal(withinPassage({ ...copy, body }, selection), false);
  assert.equal(withinPassage({ ...copy, subject: "Other" }, selection), false);
  assert.equal(instructionFor("Shorter", selectedPassage(copy, 2, 2)), "Shorter");
  assert.equal(
    withinPassage({ subject: "Test", body: "aaa" }, selectedPassage({ subject: "Test", body: "aaaaa" }, 2, 3)),
    false,
  );
});

test("accepts one known question or complete copy and rejects malformed responses", () => {
  assert.ok(emailStatus.safeParse({ state: "clarify", need: "recipient" }).success);
  const copy = { state: "answered", subject: "Visit", body: "Tomorrow?" };
  assert.ok(emailStatus.safeParse(copy).success);
  for (const data of [
    { state: "clarify", need: "other" },
    { ...copy, body: "  " },
    { ...copy, subject: "a\nb" },
    { ...copy, to: "elsewhere" },
    { state: "expired" },
  ])
    assert.equal(emailStatus.safeParse(data).success, false);
});

test("the email request accepts 4,000 code points and only eligible targets", () => {
  const id = crypto.randomUUID();
  const input = {
    subject: "Visit",
    body: "Thursday?",
    instruction: "😀".repeat(4000),
    idempotency_key: id,
    target: { kind: "local", editor_id: id },
  };
  assert.ok(emailRequest.safeParse(input).success);
  const reply = { kind: "reply", draft_id: id, version: 1 };
  assert.ok(emailRequest.safeParse({ ...input, target: reply }).success);
  for (const change of [
    { instruction: input.instruction + "!" },
    { target: { ...reply, version: 0 } },
    { target: { kind: "daily" } },
    { body: " " },
    { subject: "test\nheader" },
  ])
    assert.equal(emailRequest.safeParse({ ...input, ...change }).success, false);
});

test("polish names the unconfirmed turn explicitly", () => {
  const id = crypto.randomUUID();
  const value = {
    subject: "Plan",
    body: "When?",
    instruction: "Shorter",
    idempotency_key: id,
    target: { kind: "proposal", turn_id: id },
  };
  assert.ok(emailRequest.safeParse(value).success);
  assert.ok(!emailRequest.safeParse({ ...value, target: { ...value.target, editor_id: id } }).success);
});

test("a new email requires one explicit record and address, polish uses the saved draft version", () => {
  const id = crypto.randomUUID();
  const base = { idempotency_key: id, instruction: "Ask about Thursday" };
  for (const kind of ["deal", "lead", "vendor"]) {
    const target = { kind, id, recipient: "reader@example.test" };
    assert.ok(composition.safeParse({ ...base, target }).success);
    for (const change of [{ recipient: undefined }, { recipient: "" }, { editor_id: id }, { workflow: "email_reply" }])
      assert.ok(!composition.safeParse({ ...base, target: { ...target, ...change } }).success);
  }
  const request = {
    ...base,
    subject: "Plan",
    body: "Thursday?",
    target: { kind: "doc_email", draft_id: id, version: 1 },
  };
  assert.ok(emailRequest.safeParse(request).success);
  assert.ok(!emailRequest.safeParse({ ...request, recipients: ["other@example.test"] }).success);
});

test("weekly local copy check flags invisible characters, markup and links with the offending sentence", () => {
  assert.equal(
    checkWeeklyLocalCopy({
      subject: "Weekly update · Oak Plaza",
      body: "Tour is confirmed for Thursday at 2:00 PM. Please let us know if that still works.",
    }),
    null,
  );
  const hidden = checkWeeklyLocalCopy({
    subject: "Weekly update",
    body: "Tour is confirmed for Thursday. Call us at\u200Bnoon for access.",
  });
  assert.equal(hidden?.reason, "invisible_character");
  assert.equal(hidden?.field, "body");
  assert.match(hidden?.sentence ?? "", /Call us at/);

  const markup = checkWeeklyLocalCopy({
    subject: "Weekly update",
    body: "Confirmed schedule. <b>Private fee</b> stays internal.",
  });
  assert.equal(markup?.reason, "markup");
  assert.match(markup?.sentence ?? "", /Private fee/);

  const link = checkWeeklyLocalCopy({
    subject: "Weekly update",
    body: "See https://example.test/private for notes.",
  });
  assert.equal(link?.reason, "link");
  assert.match(link?.sentence ?? "", /https:\/\/example\.test\/private/);
});

test("parseUnsafeCopyRefusal explains the Engine's own unsafe weekly copy refusal", () => {
  assert.equal(parseUnsafeCopyRefusal({ error: "version_conflict" }), null);
  assert.equal(parseUnsafeCopyRefusal({ error: "draft_changed", reason: "weekly_basis_changed", version: 2 }), null);
  assert.deepEqual(
    parseUnsafeCopyRefusal({
      error: "draft_changed",
      reason: "unsafe_weekly_copy",
      copy_reason: "unsupported_sentence",
      sentence: "We reduced the fee to 2%.",
      version: 2,
    }),
    {
      sentence: "We reduced the fee to 2%.",
      explanation: "No confirmed fact supports this sentence. Remove it or restore the last safe copy.",
    },
  );
  assert.deepEqual(parseUnsafeCopyRefusal({ error: "draft_changed", reason: "unsafe_weekly_copy", version: 2 }), {
    sentence: undefined,
    explanation: "Review facts before saving this wording.",
  });
});

test("skipWeeklyUpdate sends versioned skip, handles conflicts, refusals and uncertain drops", async () => {
  const callId = crypto.randomUUID();
  const updateId = crypto.randomUUID();
  const key = crypto.randomUUID();
  const seen: { path: string; method: string | undefined; body: unknown }[] = [];
  const ok = await skipWeeklyUpdate(
    async (path, init) => {
      seen.push({ path, method: init.method, body: JSON.parse(String(init.body)) });
      return Response.json({ state: "skipped" });
    },
    callId,
    updateId,
    { idempotency_key: key, version: 2 },
    new AbortController().signal,
  );
  assert.equal(ok.state, "skipped");
  assert.deepEqual(seen, [
    {
      path: `/api/engine/weekly-calls/${callId}/updates/${updateId}/skip`,
      method: "POST",
      body: { idempotency_key: key, version: 2 },
    },
  ]);

  await assert.rejects(
    () =>
      skipWeeklyUpdate(
        async () => Response.json({ error: "version_conflict" }, { status: 409 }),
        callId,
        updateId,
        { idempotency_key: key, version: 2 },
        new AbortController().signal,
      ),
    WritingChanged,
  );

  await assert.rejects(
    () =>
      skipWeeklyUpdate(
        async () => Response.json({ error: "not_owner" }, { status: 403 }),
        callId,
        updateId,
        { idempotency_key: key, version: 2 },
        new AbortController().signal,
      ),
    WeeklySkipRefusal,
  );

  await assert.rejects(
    () =>
      skipWeeklyUpdate(
        async () => {
          throw new TypeError("network down");
        },
        callId,
        updateId,
        { idempotency_key: key, version: 2 },
        new AbortController().signal,
      ),
    UnconfirmedWeeklySkip,
  );
});

test("requestEmail supports an injected fetch client and aborts cleanly on copy switch", async () => {
  const id = crypto.randomUUID();
  const draftId = crypto.randomUUID();
  const statuses: string[] = [];
  const controller = new AbortController();
  let polls = 0;
  const result = await requestEmail(
    {
      idempotency_key: id,
      target: { kind: "doc_email", draft_id: draftId, version: 1 },
      subject: "Weekly update",
      body: "Site access is set for Thursday.",
      instruction: "Shorter",
    },
    controller.signal,
    (state) => statuses.push(state),
    async (path, init) => {
      if (init.method === "POST") {
        assert.equal(path, "/api/engine/doc/email-rewrites");
        return Response.json({ id }, { status: 202 });
      }
      assert.equal(path, `/api/engine/doc/email-rewrites/${id}`);
      polls++;
      return Response.json({ state: "answered", subject: "Weekly update", body: "Site access is Thursday." });
    },
  );
  assert.equal(polls, 1);
  assert.deepEqual(statuses, ["queued"]);
  assert.deepEqual(result, {
    state: "answered",
    subject: "Weekly update",
    body: "Site access is Thursday.",
    rewrite_id: id,
  });
});
