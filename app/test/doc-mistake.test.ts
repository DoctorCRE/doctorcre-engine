import assert from "node:assert/strict";
import { test } from "node:test";
import { mistakeReport, mistakes } from "../src/ui/doc-mistake.ts";

test("reports group repeat downloads without exposing the turn or chat", async () => {
  const turn = "00000000-0000-4000-8000-000000000012";
  const first = await mistakeReport(turn, "rent");
  assert.deepEqual(Object.keys(first).sort(), ["category", "event", "version"]);
  assert.equal(first.category, "rent");
  assert.equal(first.version, 1);
  assert.match(first.event, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(first).includes(turn));
  assert.deepEqual(await mistakeReport(turn, "rent"), first);
  assert.notEqual((await mistakeReport(turn, "date")).event, first.event);
  assert.notEqual((await mistakeReport(crypto.randomUUID(), "rent")).event, first.event);
});
test("the report uses a closed list, never arbitrary details", async () => {
  assert.equal(new Set(mistakes.map(([key]) => key)).size, mistakes.length);
  for (const category of ["", "constructor", "unknown contact", "rent\n"]) {
    await assert.rejects(mistakeReport("turn", category));
  }
  await assert.rejects(mistakeReport("", "rent"));
});
