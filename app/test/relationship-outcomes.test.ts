import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { dom } from "../src/ui/dom.ts";
import { renderRelationshipOutcomes } from "../src/ui/relationship-views-outcomes.ts";

test("coverage groups markets with the same gaps and names the roles partners need", () => {
  const details = renderRelationshipOutcomes(dom(new JSDOM().window.document), {
    gaps: [
      { market: "Example East", vertical: "Dental", missing: ["lender", "counsel", "contractor"] },
      { market: "Example North", vertical: "Dental", missing: ["counsel"] },
      { market: "Example West", vertical: "Dental", missing: ["contractor", "lender", "counsel"] },
      { market: "Example East", vertical: "Veterinary", missing: ["lender", "counsel", "contractor"] },
    ],
    referrals: [
      { direction: "inbound", introductions: 3, meetings: 3, engagements: 3, wins: 3, collected_receipts: 300 },
      {
        direction: "outbound",
        introductions: 1,
        meetings: "unknown",
        engagements: "unknown",
        wins: "unknown",
        collected_receipts: "unknown",
      },
    ],
    conversations: [{ with: "Example lender", about: "Example practice" }],
  });
  assert.ok(details);
  assert.equal(details.hasAttribute("open"), false);
  assert.deepEqual(
    Array.from(details.querySelectorAll("section:first-child li"), (row) => row.textContent),
    ["No lender, attorney or contractor yet: Example East, Example West", "No attorney yet: Example North"],
  );
  assert.match(details.textContent, /Help received.*Collected deal receipts \$300\.00/s);
  assert.equal(details.querySelector("section:nth-child(2) li:last-child")?.textContent, "Help given · 1 introduction");
  assert.match(details.textContent, /Ask Example lender about an introduction to Example practice/);
});

test("confirmed referrals print known values, including zero, and skip missing evidence", () => {
  const { document } = new JSDOM().window;
  const referral = { direction: "inbound", introductions: 1, meetings: 1, engagements: 0, wins: "unknown" } as const;
  const report = { gaps: [], referrals: [{ ...referral, collected_receipts: 50 }], conversations: [] };
  const rendered = renderRelationshipOutcomes(dom(document), report);
  assert.ok(rendered);
  assert.match(
    rendered.textContent,
    /Help received · 1 introduction · Meetings 1 · Engagements 0 · Collected deal receipts \$50\.00/,
  );
  assert.match(rendered.textContent, /No coverage gaps\./);
  assert.doesNotMatch(rendered.textContent, /private|small groups|reportable/i);
  const masked = { ...report, referrals: [{ ...referral, collected_receipts: "private" }] };
  assert.equal(renderRelationshipOutcomes(dom(document), masked), null, "a masked count is not a report");
  const none = renderRelationshipOutcomes(dom(document), { ...report, referrals: [] });
  assert.match(none?.textContent ?? "", /No confirmed referrals\./);
});
