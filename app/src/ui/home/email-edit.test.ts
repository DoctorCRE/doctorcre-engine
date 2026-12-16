import assert from "node:assert/strict";
import test from "node:test";
import { emailRequest, emailStatus, instructionFor, selectedPassage, withinPassage } from "./email-edit.ts";

test("a selected rewrite can change only the UTF-16 range, even with repeated text and emoji", () => {
  const copy = { subject: "Visit", body: "😀 go go today" };
  const selection = selectedPassage(copy, 6, 8);
  assert.ok(selection);
  assert.match(instructionFor("Warmer", selection), /only.*6.*8.*go/i);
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
