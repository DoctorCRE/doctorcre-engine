import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";

const deal = "00000000-0000-4000-8000-0000000000d1";

test("the portal's tour list leaves the empty state to the tour planner beside it", async (t) => {
  const { window } = new JSDOM("", { url: "https://app.example.test/deals" });
  t.after(() => window.close());
  for (const [key, value] of Object.entries({
    document: window.document,
    customElements: window.customElements,
    HTMLElement: window.HTMLElement,
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  t.mock.method(globalThis, "fetch", async () => Response.json({ contacts: [], reactions: [], tours: [] }));
  await import("../src/ui/client-portal/tours.ts");
  const list = (host: HTMLElement) => {
    const tours = window.document.createElement("partner-portal-tours");
    tours.dataset.deal = deal;
    host.append(tours);
    return tours;
  };
  const section = window.document.createElement("section");
  section.innerHTML = '<h2>Client tours</h2><div id="workspace-tours"><p>No planned tours.</p></div>';
  window.document.body.append(section);
  const besidePlanner = list(section);
  const unavailable = window.document.createElement("section");
  unavailable.innerHTML =
    '<h2>Client tours</h2><div id="workspace-tours" data-tours-planner="unavailable">Tour planning is unavailable.</div>';
  window.document.body.append(unavailable);
  const besideUnavailable = list(unavailable);
  const alone = list(window.document.body.appendChild(window.document.createElement("section")));
  await setImmediate();
  await setImmediate();
  assert.equal(section.textContent?.match(/No planned tours\./g)?.length, 1);
  assert.doesNotMatch(besidePlanner.textContent ?? "", /No planned tours/);
  assert.match(besideUnavailable.textContent ?? "", /No planned tours\./);
  assert.match(alone.textContent ?? "", /No planned tours\./);
});
