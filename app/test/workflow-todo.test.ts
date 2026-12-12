import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const compiled = await build({
  entryPoints: ["src/ui/workflow-todo.tsx"],
  bundle: true,
  write: false,
  platform: "browser",
  format: "esm",
  jsx: "automatic",
});
const output = compiled.outputFiles[0];
assert.ok(output);
const { resultChanges }: typeof import("../src/ui/workflow-todo.tsx") = await import(
  `data:text/javascript;base64,${Buffer.from(output.contents).toString("base64")}`
);

test("unchanged result fields are omitted", () => {
  assert.deepEqual(
    resultChanges(
      { result_summary: "Example layout", result_detail: "Four rooms" },
      {
        summary: " Example layout ",
        detail: "Four rooms",
      },
    ),
    {},
  );
});

test("clearing a saved summary sends null", () => {
  assert.deepEqual(
    resultChanges({ result_summary: "Example layout", result_detail: null }, { summary: " ", detail: "" }),
    { result_summary: null },
  );
});

test("a new detail keeps its inner line breaks", () => {
  assert.deepEqual(resultChanges({}, { summary: "", detail: "  Four rooms\nOne entry\n " }), {
    result_detail: "Four rooms\nOne entry",
  });
});

test("blank fields on an empty to-do are omitted", () => {
  assert.deepEqual(resultChanges({}, { summary: " ", detail: "\n" }), {});
});
