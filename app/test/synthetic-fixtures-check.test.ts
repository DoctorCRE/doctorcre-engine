import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

type FixtureGenerator = {
  generateFixtures: () => {
    "charts-synthetic.json": { deals: { id: string; name: string; client_ref: string; client_name: string }[] };
    "session-identity.json": { captures: { payload: { sessions: { display_name: string }[] } }[] };
    [file: string]: unknown;
  };
};
function isFixtureGenerator(value: unknown): value is FixtureGenerator {
  return (
    typeof value === "object" &&
    value !== null &&
    "generateFixtures" in value &&
    typeof value.generateFixtures === "function"
  );
}
const fixtureGenerator: unknown = await import(
  import.meta.resolve("../scripts/privacy/generate-synthetic-fixtures.mjs")
);
if (!isFixtureGenerator(fixtureGenerator))
  throw new Error("Missing expected exports from ../scripts/privacy/generate-synthetic-fixtures.mjs");
const { generateFixtures } = fixtureGenerator;

test("regenerating fixtures is deterministic and uses visibly synthetic identities", () => {
  for (const [file, payload] of Object.entries(generateFixtures())) {
    assert.deepEqual(JSON.parse(readFileSync(new URL(`../test/fixtures/${file}`, import.meta.url), "utf8")), payload);
  }
  const chart = generateFixtures()["charts-synthetic.json"];
  assert.equal(chart.deals.length, 74);
  for (const row of chart.deals) {
    assert.match(row.id, /^example-deal-/);
    assert.match(row.name, /^Example /);
    assert.match(row.client_ref, /^C-9\d{2}$/);
    assert.match(row.client_name, /^Example /);
  }
  const sessions = required(generateFixtures()["session-identity.json"].captures[0]).payload.sessions;
  assert.ok(sessions.every((row) => row.display_name.startsWith("Example ")));
});
