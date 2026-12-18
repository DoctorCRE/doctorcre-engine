import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error("Expected a value");
  return value;
}
type WorkCardModule = {
  workCard: (options: {
    title: string;
    meta: string;
    body: string;
    variant?: string;
    status?: string;
    actions?: string;
  }) => string;
};
function isWorkCardModule(value: unknown): value is WorkCardModule {
  return typeof value === "object" && value !== null && "workCard" in value && typeof value.workCard === "function";
}
const workCardModule: unknown = await import(import.meta.resolve("../src/ui/js/work-card.ts"));
if (!isWorkCardModule(workCardModule)) throw new Error("Missing expected exports from ../js/work-card.js");
const { workCard } = workCardModule;

test("a card without additional state or content omits the chip and empty body", () => {
  const dom = new JSDOM(workCard({ title: "Demo clinic", meta: "Joe", body: "   " }));
  assert.equal(dom.window.document.querySelector(".work-card-status"), null);
  assert.equal(dom.window.document.querySelector(".work-card-body"), null);
  dom.window.close();
});

test("layout variants preserve the shared slots and escape state text", () => {
  for (const variant of ["tile", "row", "stack"]) {
    const dom = new JSDOM(
      workCard({
        variant,
        title: "Demo clinic",
        meta: "Joe",
        status: "<waiting>",
        body: "Next step",
        actions: "<button>Open</button>",
      }),
    );
    const card = required(dom.window.document.querySelector("article"));
    assert.ok(card.classList.contains(`work-card--${variant}`));
    assert.equal(required(card.querySelector(".work-card-status")).textContent, "<waiting>");
    assert.equal(card.querySelectorAll("button").length, 1);
    dom.window.close();
  }
});
