import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { mountDealTourPlans } from "../src/ui/deal-tour-plans.ts";

test("past tours show named feedback, questions and a reversible next round draft", async (t) => {
  const dom = new JSDOM("<main></main>");
  const host = dom.window.document.body;
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
  const dealId = crypto.randomUUID();
  const id = crypto.randomUUID();
  const property_id = crypto.randomUUID();
  const path = `/api/engine/deals/${dealId}/tours`;
  const property = { property_id, name: "Example Center", address: "81 Example Row" };
  const past = { id, happened_at: "2026-12-02T17:00:00Z", properties: [property] };
  const endpoint = `${path}/${id}/debrief`;
  let unavailable = true;
  const panel = mountDealTourPlans(host, {
    dealId,
    counted() {},
    tourSaved() {
      assert.fail("A draft must not save anything");
    },
    async request(url, init) {
      assert.equal(init?.method ?? "GET", "GET");
      if (url === path) return Response.json({ tours: [], past_tours: [past] });
      if (unavailable) return Response.json({}, { status: 503 });
      const dropped = url === `${endpoint}?drop=${property_id}`;
      if (!dropped) assert.equal(url, endpoint);
      return Response.json({
        packet_notes: "Bring floor plans",
        stops: [
          {
            ...property,
            fit: "Mixed feedback",
            next_round: dropped ? "drop" : "shortlist",
            follow_up: "Compare priorities.",
            broker_question: "Is parking reserved?",
            notes: [{ respondent: "Alex Example", note: "Measure entry" }],
            reactions: [
              { respondent: "Alex Example", reaction: "love", note: "Great light", tags: [] },
              { respondent: "Blair Example", reaction: "pass", note: "Few spaces", tags: ["Parking"] },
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
  async function click(label: string) {
    const control = Array.from(host.querySelectorAll("button")).find((button) => button.textContent === label);
    assert.ok(control, label);
    control.click();
    await setImmediate();
  }
  await setImmediate();
  await click("Tour debrief");
  assert.match(host.textContent, /Could not load/);
  unavailable = false;
  await click("Reload debrief");
  assert.match(host.textContent, /Proposed shortlist.*Example Center.*RFP candidates.*None/s);
  assert.match(
    host.textContent,
    /Mixed feedback.*Alex Example.*Love.*Great light.*Blair Example.*Pass.*Few spaces.*Parking/s,
  );
  assert.match(host.textContent, /Bring floor plans.*Measure entry/s);
  assert.match(host.textContent, /Is parking reserved\?/);
  assert.match(host.textContent, /Compare priorities/);
  await click("Drop from draft");
  assert.match(host.textContent, /Proposed shortlist.*None/);
  assert.match(host.textContent, /Alex Example.*Love/);
  await click("Restore to draft");
  assert.match(host.textContent, /Proposed shortlist.*Example Center/);
});
