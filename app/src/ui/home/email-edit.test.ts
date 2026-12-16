import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import {
  composition,
  emailRequest,
  emailStatus,
  instructionFor,
  selectedPassage,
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
