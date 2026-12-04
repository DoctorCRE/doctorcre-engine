import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { filterTemplates, templateApproval, templateFormat } from "../src/ui/marketing-templates-model.ts";

const { templates } = JSON.parse(
  readFileSync(new URL("../../docs/marketing-ui-v2/replay-starting-state.json", import.meta.url), "utf8"),
);
const id = (sequence: number) => `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;

test("format and approval narrow the gallery in Engine order", () => {
  assert.deepEqual(filterTemplates({ templates, format: "document", approval: "needs_first_approval" }), [id(502)]);
  assert.deepEqual(filterTemplates({ templates, format: "document", approval: "all" }), [id(501), id(502)]);
  assert.deepEqual(filterTemplates({ templates, format: "photo_set", approval: "approved" }), [id(503)]);
  assert.deepEqual(filterTemplates({ templates, format: "photo", approval: "approved" }), []);
  assert.deepEqual(
    filterTemplates({ templates, format: "all", approval: "all" }),
    templates.map(({ id }: { id: string }) => id),
  );
});

test("an invalid format or approval acts as all", () => {
  assert.deepEqual(filterTemplates({ templates, format: "carousel", approval: "approved" }), [
    id(501),
    id(503),
    id(505),
  ]);
  assert.deepEqual(
    filterTemplates({ templates, format: null, approval: "maybe" }),
    templates.map(({ id }: { id: string }) => id),
  );
  assert.equal(templateFormat("video"), "all");
  assert.equal(templateApproval("needs_first_approval"), "needs_first_approval");
  assert.equal(templateApproval(null), "all");
});
