import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseExactCard } from "../src/ui/exact-action-card.ts";

const reply: { ref: string; schema_version: string; card: { kind: string; id: string; source_version: number } } =
  JSON.parse(await readFile("test/fixtures/action-link-reply.v2.json", "utf8"));

test("reply lifecycle cards retain exact identity and suppress unavailable operations", () => {
  const { kind, id, source_version } = reply.card;
  const { ref, schema_version } = reply;
  for (const state of ["stale", "resolved", "retired"]) {
    const card = {
      kind,
      id,
      source_version,
      state,
      actions: [],
      ...(state === "stale" ? { subject: "Synthetic subject", body: "Synthetic reply", to: [], cc: [] } : {}),
    };
    const value = { schema_version, ref, card };
    assert.equal(parseExactCard(value, ref)?.state, state);
    assert.equal(parseExactCard(value, `${ref}A`), null);
    assert.equal(parseExactCard({ ...value, card: { ...card, id: `${id.slice(0, -1)}f` } }, ref), null);
    assert.equal(parseExactCard({ ...value, card: { ...card, actions: [{ action: "approve" }] } }, ref), null);
  }
});
