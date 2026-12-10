import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<body></body>");
Object.assign(globalThis, { document: dom.window.document, HTMLElement: dom.window.HTMLElement });
const { pane } = await import("../src/ui/primitives/pane.ts");
const record = { eyebrow: "Deal", title: "Demo Relocation", facts: [], openHref: "/deals?deal=demo" };

test("a pane keeps its Details and Doc switch unless the caller mounts Ask Doc inline", () => {
  const tabbed = pane({ record, onClose() {} });
  assert.equal(tabbed.querySelectorAll(".v2-pane-band > .v2-segmented").length, 1);
  assert.equal(tabbed.querySelector(".v2-pane-band")?.classList.contains("v2-pane-band--controls"), false);

  const inline = pane({ record, docTab: false, tab: "doc", onClose() {} });
  const band = inline.querySelector(".v2-pane-band");
  assert.equal(band?.querySelector(".v2-segmented"), null);
  assert.equal(band?.classList.contains("v2-pane-band--controls"), true, "its controls sit at the trailing edge");
  assert.deepEqual(
    [...(band?.children ?? [])].map((child) => child.textContent || child.getAttribute("aria-label")),
    ["Open", "Close"],
  );
  assert.equal(
    inline.querySelector(".v2-pane-title")?.textContent,
    "Demo Relocation",
    "Details show, never an empty Doc",
  );
});
