import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const compiled = await build({
  entryPoints: ["src/ui/answer-block-model.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
});
const answerModel: unknown = await import(
  `data:text/javascript;base64,${Buffer.from(required(compiled.outputFiles[0]).contents).toString("base64")}`
);
// The bundle is built from the typed answer block model in this checkout.
const { parseAnswerBlocks } = answerModel as typeof import("../src/ui/answer-block-model.ts");
const fact_id = "11111111-1111-4111-8111-111111111111";
const blocks = (source: { fact_id: string; version: number } | { record_id: string }) => [
  {
    type: "table.v1",
    id: "safe",
    columns: [{ key: "amount", label: "Amount", type: "number" }],
    rows: [{ amount: { value: 24, source } }],
  },
];
test("positive safe fact versions and record sources remain usable", () => {
  for (const version of [1, 2, Number.MAX_SAFE_INTEGER])
    assert.equal(parseAnswerBlocks(blocks({ fact_id, version })).kind, "valid");
  assert.equal(parseAnswerBlocks(blocks({ record_id: fact_id })).kind, "valid");
  assert.equal(parseAnswerBlocks(undefined).kind, "text");
  assert.equal(parseAnswerBlocks([]).kind, "text");
});
test("zero, negative, fractional, unsafe and nonfinite fact versions refuse the answer", () => {
  for (const version of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.MAX_VALUE, NaN, Infinity, -Infinity]) {
    assert.equal(parseAnswerBlocks(blocks({ fact_id, version })).kind, "invalid", String(version));
  }
});
test("distinct unsafe JSON literals round together and both refuse the answer", () => {
  const first: unknown = JSON.parse(
    JSON.stringify(blocks({ fact_id, version: 1 })).replace('"version":1', '"version":9007199254740992'),
  );
  const second: unknown = JSON.parse(
    JSON.stringify(blocks({ fact_id, version: 1 })).replace('"version":1', '"version":9007199254740993'),
  );
  assert.equal(sourceVersion(first), sourceVersion(second));
  for (const input of [first, second]) assert.equal(parseAnswerBlocks(input).kind, "invalid");
});

function sourceVersion(value: unknown): number {
  if (!Array.isArray(value)) throw new Error("Expected answer blocks");
  const table: unknown = value[0];
  if (typeof table !== "object" || table === null || !("rows" in table) || !Array.isArray(table.rows)) {
    throw new Error("Expected table rows");
  }
  const row: unknown = table.rows[0];
  if (typeof row !== "object" || row === null || !("amount" in row)) throw new Error("Expected amount cell");
  const amount = row.amount;
  if (typeof amount !== "object" || amount === null || !("source" in amount)) throw new Error("Expected amount source");
  const source = amount.source;
  if (typeof source !== "object" || source === null || !("version" in source) || typeof source.version !== "number") {
    throw new Error("Expected numeric source version");
  }
  return source.version;
}

function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}
