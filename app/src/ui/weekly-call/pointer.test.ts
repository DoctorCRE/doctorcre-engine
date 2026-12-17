import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import { mountPeerPointers, placePointer, samplePointer } from "./pointer.ts";

const clinic = "00000000-0000-4000-8000-000000000011";
const dental = "00000000-0000-4000-8000-000000000012";
type Box = { left: number; top: number; width: number; height: number };

function list(t: TestContext, boxes: Record<string, Box>) {
  const { window } = new JSDOM(`<input id="search"><ol id="deals">
    <li data-call-deal="${clinic}"><span data-call-anchor="note">Note</span><span data-call-anchor="next_step">Step</span></li>
    <li data-call-deal="${dental}"><span data-call-anchor="note">Note</span></li>
  </ol>`);
  t.after(() => window.close());
  const { document } = window;
  const cell = (dealId: string, anchor = "note") => {
    const found = document.querySelector<HTMLElement>(`[data-call-deal="${dealId}"] [data-call-anchor="${anchor}"]`);
    assert.ok(found);
    return found;
  };
  for (const [key, box] of Object.entries(boxes)) {
    const [dealId = "", anchor] = key.split(" ");
    const element = cell(dealId, anchor);
    element.getBoundingClientRect = () => {
      const { left, top, width, height } = boxes[key] ?? box;
      return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} };
    };
  }
  document.elementFromPoint = (x: number, y: number) =>
    Object.keys(boxes)
      .map((key) => {
        const [dealId = "", anchor] = key.split(" ");
        return { element: cell(dealId, anchor), box: boxes[key] };
      })
      .find(
        ({ element, box }) =>
          box &&
          element.isConnected &&
          x >= box.left &&
          x < box.left + box.width &&
          y >= box.top &&
          y < box.top + box.height,
      )?.element ?? null;
  const deals = document.getElementById("deals");
  assert.ok(deals);
  return { window, document, deals, cell };
}

test("a pointer travels as a fraction of its named cell and lands at the same fraction elsewhere", (t) => {
  const wide = list(t, { [`${clinic} note`]: { left: 40, top: 100, width: 480, height: 40 } });
  const sample = samplePointer(wide.deals, { target: wide.cell(clinic).firstChild, clientX: 160, clientY: 120 });
  assert.deepEqual(sample, { dealId: clinic, anchor: "note", x: 0.25, y: 0.5 });
  assert.equal(
    samplePointer(wide.deals, { target: wide.deals, clientX: 160, clientY: 120 }),
    null,
    "outside a named cell",
  );
  assert.equal(
    samplePointer(wide.deals, { target: wide.cell(clinic), clientX: 600, clientY: 120 }),
    null,
    "outside the cell box",
  );

  const narrow = list(t, { [`${clinic} note`]: { left: 10, top: 300, width: 240, height: 20 } });
  assert.deepEqual(placePointer(narrow.deals, sample ?? assert.fail()), { left: 70, top: 310 });
  assert.equal(placePointer(narrow.deals, { dealId: dental, anchor: "note", x: 0.5, y: 0.5 }), null, "no box");
  assert.equal(placePointer(narrow.deals, { dealId: clinic, anchor: "next_step", x: 0.5, y: 0.5 }), null);
  narrow.cell(clinic).closest("li")?.remove();
  assert.equal(placePointer(narrow.deals, sample ?? assert.fail()), null, "a filtered row hides the pointer");
});

test("a covered, scrolled-away or collapsed cell hides the pointer", (t) => {
  const boxes = { [`${clinic} note`]: { left: 0, top: 0, width: 200, height: 20 } };
  const page = list(t, boxes);
  const sample = { dealId: clinic, anchor: "note" as const, x: 0.5, y: 0.5 };
  page.document.elementFromPoint = () => page.document.getElementById("search");
  assert.equal(placePointer(page.deals, sample), null, "clipped by its scroller");
  page.document.elementFromPoint = () => null;
  assert.equal(placePointer(page.deals, sample), null, "offscreen");
  page.document.elementFromPoint = () => page.cell(clinic);
  boxes[`${clinic} note`] = { left: 0, top: 0, width: 0, height: 0 };
  assert.equal(placePointer(page.deals, sample), null, "zero size");
});

test("the overlay repaints on reorder and filter, never takes focus and goes away on dispose", async (t) => {
  const boxes = {
    [`${clinic} note`]: { left: 0, top: 0, width: 200, height: 20 },
    [`${dental} note`]: { left: 0, top: 40, width: 200, height: 20 },
  };
  const page = list(t, boxes);
  const search = page.document.getElementById("search");
  search?.focus();
  const overlay = mountPeerPointers(page.deals);
  overlay.paint([{ partner: "dell", dealId: dental, anchor: "note", x: 0.5, y: 0.5 }]);
  const mark = page.document.querySelector<HTMLElement>("[data-call-pointer='dell']");
  assert.ok(mark);
  assert.equal(mark.textContent, "Dell");
  assert.equal(mark.hidden, false);
  assert.equal(mark.style.transform, "translate(100px, 50px)");
  assert.equal(mark.closest("[aria-hidden='true']")?.getAttribute("style")?.includes("pointer-events: none"), true);

  boxes[`${dental} note`] = { left: 0, top: 0, width: 200, height: 20 };
  boxes[`${clinic} note`] = { left: 0, top: 40, width: 200, height: 20 };
  page.deals.prepend(page.cell(dental).closest("li") ?? assert.fail());
  await Promise.resolve();
  assert.equal(mark.style.transform, "translate(100px, 10px)", "reordered");
  page.cell(dental).closest("li")?.setAttribute("hidden", "");
  boxes[`${dental} note`] = { left: 0, top: 0, width: 0, height: 0 };
  await Promise.resolve();
  assert.equal(mark.hidden, true, "filtered");
  overlay.paint([]);
  assert.equal(page.document.querySelector("[data-call-pointer]"), null);
  assert.equal(page.document.activeElement, search);
  overlay.dispose();
  assert.equal(page.document.querySelector("[aria-hidden='true']"), null);
});
