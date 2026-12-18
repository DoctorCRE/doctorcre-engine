import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

type EntryDetailsModule = {
  entryDetailsHtml: (input: string) => string;
};
function isEntryDetailsModule(value: unknown): value is EntryDetailsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "entryDetailsHtml" in value &&
    typeof value.entryDetailsHtml === "function"
  );
}
const entryDetailsModule: unknown = await import(import.meta.resolve("../src/ui/js/entry-details.ts"));
if (!isEntryDetailsModule(entryDetailsModule))
  throw new Error("Missing expected exports from ../src/ui/js/entry-details.ts");
const { entryDetailsHtml } = entryDetailsModule;

test("notes preview one sentence and expand the escaped, complete original entry", () => {
  const original = "Synthetic note. Full original <script>unsafe()</script>\ncontinues here.";
  const doc = new JSDOM(entryDetailsHtml(original)).window.document;
  assert.equal(required(doc.querySelector("p")).textContent, "Synthetic note.");
  assert.equal(required(doc.querySelector("summary")).textContent, "Details");
  assert.equal(required(doc.querySelector(".entry-original")).textContent, original);
  assert.equal(doc.querySelector("script"), null);
  assert.equal(
    required(required(new JSDOM(entryDetailsHtml("a".repeat(220))).window.document.querySelector("p")).textContent)
      .length,
    180,
  );
});

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
