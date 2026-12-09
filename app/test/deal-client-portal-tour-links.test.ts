import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";

const deal = "00000000-0000-4000-8000-0000000000d1";
const property = "00000000-0000-4000-8000-0000000000b1";
const tourList = {
  contacts: [],
  reactions: [],
  tours: [
    {
      id: "00000000-0000-4000-8000-0000000000c1",
      planned_on: "2026-12-18",
      stops: [
        {
          property_id: property,
          position: 1,
          address: "200 Demo Road",
          planned_start_time: "10:00",
          suite_label: null,
        },
      ],
      revisions: [
        {
          id: "00000000-0000-4000-8000-0000000000c2",
          plan_revision: 1,
          release_id: "00000000-0000-4000-8000-0000000000c3",
          itinerary: {
            time_zone: "America/Chicago",
            stops: [{ property_id: property, address: "200 Demo Road", suite: "Suite 4", note: null }],
          },
          responses: [],
        },
      ],
    },
  ],
};

test("Portal view gives each published tour stop the client's map links", async (t) => {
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
  t.mock.method(globalThis, "fetch", async (path: string) => {
    assert.equal(path, `/api/engine/deals/${deal}/client-portal/tours/list`);
    return Response.json(tourList);
  });
  await import("../src/ui/client-portal/tours.ts");
  const tours = window.document.createElement("partner-portal-tours");
  tours.dataset.deal = deal;
  window.document.body.append(tours);
  await setImmediate();
  await setImmediate();
  const stop = tours.querySelector(".deal-client-portal-stops li");
  assert.match(stop?.textContent ?? "", /200 Demo Road · Suite 4/);
  assert.deepEqual(
    [...(stop?.querySelectorAll("a") ?? [])].map((link) => link.getAttribute("href")),
    [
      "https://www.google.com/maps/dir/?api=1&destination=200%20Demo%20Road",
      "https://maps.apple.com/?daddr=200%20Demo%20Road",
    ],
  );
});
