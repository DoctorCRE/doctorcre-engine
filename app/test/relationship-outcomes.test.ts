import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import { renderLens } from "../src/ui/relationship-views.ts";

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
