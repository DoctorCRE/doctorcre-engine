import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { parseOpportunityTiming, renderTiming } from "../src/ui/lead-opportunity-timing.ts";

import { supportedTiming, unknownTiming } from "./opportunity-timing-fixture.ts";

function timingMarkup(...args: Parameters<typeof renderTiming> extends [Document, ...infer Rest] ? Rest : never) {
  const window = new JSDOM().window;
  try {
    return renderTiming(window.document, ...args).outerHTML;
  } finally {
    window.close();
  }
}

test("Added and source day remain separate across timezones", () => {
  for (const zone of ["UTC", "Pacific/Honolulu", "Asia/Tokyo"]) {
    process.env.TZ = zone;
    const html = timingMarkup(parseOpportunityTiming(supportedTiming), true);
    assert.match(html, /Oct 31, 2026, 9:30 PM/);
    assert.match(html, /Oct 1, 2026/);
    assert.match(html, /enumeration/);
    assert.match(html, /synthetic-npi/);
    assert.match(html, /Revision 1/);
  }
});
test("Unknown never uses stage or updated dates", () => {
  const html = timingMarkup(
    parseOpportunityTiming({
      ...unknownTiming,
      updated_at: "2026-12-01",
      last_stage_move: { occurred_at: "2026-12-02" },
    }),
    true,
  );
  assert.match(html, /Opportunity timing unknown/);
  assert.doesNotMatch(html, /Dec|2026-12/);
  assert.match(timingMarkup(undefined), /Added unavailable/);
});
test("Corrupt timing refuses instead of inventing unknown", () => {
  for (const bad of [
    { ...unknownTiming, events: supportedTiming.events },
    { ...unknownTiming, contract: "lead-opportunity-timing.v2" },
    { ...unknownTiming, status: "future_status" },
    { ...supportedTiming, events: [] },
    { ...unknownTiming, record_added_at: "2026-02-30T00:00:00Z" },
    { ...supportedTiming, events: [{ ...supportedTiming.events[0], date: "2026-02-30" }] },
    { ...supportedTiming, events: [{ ...supportedTiming.events[0], source: "pecos", date_basis: "enumeration" }] },
  ])
    assert.throws(() => parseOpportunityTiming(bad));
});

test("the timing drawer retains each supported source event", () => {
  const first = supportedTiming.events[0];
  assert.ok(first);
  const payload = {
    ...supportedTiming,
    events: [
      first,
      {
        ...first,
        source: "pecos",
        record_key: "synthetic-pecos",
        date_basis: "publication",
        meaning: "Public PECOS enrollment observed",
        date: "2026-10-03",
      },
    ],
  };
  const html = timingMarkup(parseOpportunityTiming(payload), true);
  assert.match(html, /Oct 1, 2026/);
  assert.match(html, /Oct 3, 2026/);
  assert.match(html, /synthetic-pecos/);
  assert.match(html, /publication/);
});
