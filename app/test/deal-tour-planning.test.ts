import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { mountDealTourPlans } from "../src/ui/deal-tour-plans.ts";

test("the tour review shows exact conflicts and independent client replies beside the planned route", async (t) => {
  const dom = new JSDOM("<main></main>");
  const host = dom.window.document.body;
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
  const dealId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const path = `/api/engine/deals/${dealId}/tours`;
  const tour = { id, planned_on: "2030-01-01", planned_start_time: null };
  const propertyOwner = crypto.randomUUID();
  const place = { property_id: crypto.randomUUID(), address: "1 Example Way", name: null, position: 1 };
  const panel = mountDealTourPlans(host, {
    dealId,
    initialTourId: id,
    counted() {},
    tourSaved() {
      assert.fail("Opening the planning review must not save.");
    },
    async request(url, init) {
      assert.equal(init?.method ?? "GET", "GET");
      if (url === path) return Response.json({ tours: [tour], past_tours: [] });
      if (url === `${path}/${id}`)
        return Response.json({
          ...tour,
          revision: 5,
          completed_activity_id: null,
          cancelled_at: null,
          notes: "Private strategy",
          stops: [place],
          planning: {
            can_finalize: false,
            buffer_minutes: 10,
            suggested_order: [1],
            issues: [{ kind: "access", from: null, to: 1, message: "1 Example Way is outside its access window." }],
            stops: [{ position: 1, fingerprint: "sample" }],
            broker_drafts: [
              {
                party_id: propertyOwner,
                name: "Example broker",
                email: "broker@example.test",
                positions: [1],
                text: "Check access at 1 Example Way.",
              },
            ],
            map_sheet: "1 Example Way",
            client_itinerary: "1 Example Way",
          },
        });
      assert.equal(url, `/api/engine/deals/${dealId}/client-portal/tours/list`);
      return Response.json({
        tours: [
          {
            id,
            broker_responses: [{ party_id: propertyOwner, position: 1, status: "needs_reconfirmation" }],
            client_responses: [
              {
                name: "Alex Example",
                response: "confirmed",
                note: null,
                stops: [{ position: 1, status: "needs_reconfirmation" }],
              },
              {
                name: "Blair Example",
                response: "needs_reschedule",
                note: null,
                stops: [{ position: 1, status: "needs_reschedule" }],
              },
            ],
          },
        ],
      });
    },
  });
  t.after(() => {
    panel.dispose();
    dom.window.close();
    Reflect.deleteProperty(globalThis, "document");
  });
  await setImmediate();
  host.querySelector("details")?.dispatchEvent(new dom.window.Event("toggle"));
  await setImmediate();
  assert.match(host.textContent, /1 Example Way is outside its access window/);
  assert.match(host.textContent, /Publishing blocked/);

  const replies = [...host.querySelectorAll("summary")].find((node) => node.textContent === "Client responses");
  assert.ok(replies);
  const drawer = replies.parentElement;
  assert.ok(drawer instanceof dom.window.HTMLDetailsElement);
  drawer.open = true;
  drawer.dispatchEvent(new dom.window.Event("toggle"));
  await setImmediate();
  assert.match(host.textContent, /Broker needs to reconfirm/);
  assert.match(
    drawer.textContent,
    /Alex Example.*Confirmed.*Needs reconfirmation.*Blair Example.*Needs to reschedule/s,
  );
  assert.match(host.textContent, /No past tours/);
});
