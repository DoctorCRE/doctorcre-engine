import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import { renderLens } from "../src/ui/relationship-views.ts";
import { renderRelationshipOutcomes } from "../src/ui/relationship-views-outcomes.ts";

test("Network keeps relationship outcomes folded below warm paths and shows unknown measures explicitly", () => {
  const { document } = new JSDOM().window;
  const rendered = renderLens(dom(document), {
    lens: {
      centre: {
        id: "party:example",
        name: "Example contact",
        kind: "contact",
      },
      inbound: [],
      outbound: [],
      offers: 0,
    },
    deals: 0,
    paths: [],
    trail: [],
    focus: null,
    expanded: { in: false, out: false },
    nodeMeta: () => "Contact",
    ownerName: () => "Joe",
    outcomes: {
      gaps: [{ market: "Example East", vertical: "Dental", missing: ["lender", "counsel"] }],
      referrals: [
        { direction: "inbound", introductions: 3, meetings: 3, engagements: 3, wins: 3, collected_receipts: 300 },
        {
          direction: "outbound",
          introductions: 3,
          meetings: "unknown",
          engagements: "unknown",
          wins: "unknown",
          collected_receipts: "unknown",
        },
      ],
      conversations: [{ with: "Example lender", about: "Example practice" }],
    },
  });
  const details = rendered.querySelector("details");
  assert.ok(details);
  assert.equal(details.open, false);
  assert.equal(details.previousElementSibling?.textContent, "No warm paths beyond direct connections");
  assert.match(details.textContent, /Dental · Example East · Missing lender and counsel/);
  assert.match(details.textContent, /Help received.*Collected deal receipts \$300\.00/s);
  assert.match(details.textContent, /Help given.*Meetings unknown.*Linked deal wins unknown/s);
  assert.match(details.textContent, /Ask Example lender about an introduction to Example practice/);
});

test("one contributor shows its exact numbers, and only missing evidence reads unknown", () => {
  const { document } = new JSDOM().window;
  const referral = { direction: "inbound", introductions: 1, meetings: 1, engagements: 0, wins: "unknown" } as const;
  const report = { gaps: [], referrals: [{ ...referral, collected_receipts: 50 }], conversations: [] };
  const rendered = renderRelationshipOutcomes(dom(document), report);
  assert.ok(rendered);
  assert.match(
    rendered.textContent,
    /Help received · 1 introduction · Meetings 1 · Engagements 0 · Linked deal wins unknown · Collected deal receipts \$50\.00/,
  );
  assert.match(rendered.textContent, /No coverage gaps\./);
  assert.doesNotMatch(rendered.textContent, /private|small groups|reportable/i);
  const masked = { ...report, referrals: [{ ...referral, collected_receipts: "private" }] };
  assert.equal(renderRelationshipOutcomes(dom(document), masked), null, "a masked count is not a report");
  const none = renderRelationshipOutcomes(dom(document), { ...report, referrals: [] });
  assert.match(none?.textContent ?? "", /No confirmed referrals\./);
});
