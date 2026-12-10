import assert from "node:assert/strict";
import test from "node:test";
import {
  type Ad,
  type AdVersion,
  adBadge,
  adFilters,
  approvalLines,
  capMeter,
  centsFromDollars,
  clickRate,
  costPer,
  dollars,
  matchesAdFilter,
  metaDailyBudget,
  reasonWords,
  recentMonths,
  summarizePaidDashboard,
} from "../src/ui/marketing-ads-model.ts";

const version: AdVersion = {
  headline: "Dental suites near Harbor City",
  call_to_action: "LEARN_MORE",
  special_ad_category: "none",
  audience: {
    places: [{ kind: "city", key: "2400001", name: "Harbor City", radius_miles: 25 }],
    age_min: 30,
    age_max: 65,
    interests: [{ id: "6003000000001", name: "Dentistry" }],
  },
  placements: ["facebook", "instagram"],
  starts_at: "2027-01-11T14:00:00Z",
  ends_at: "2027-01-25T14:00:00Z",
  daily_cap_cents: 5000,
  lifetime_cap_cents: 50000,
  meta_daily_budget_cents: 2857,
};
const now = new Date("2027-01-08T15:00:00Z");

test("paid ads money parses, formats, and scales whole cents up to the wire limit", () => {
  assert.equal(dollars(123456), "$1,234.56");
  assert.equal(dollars(-1), "$0.00");
  assert.equal(dollars(1), "$0.01");
  assert.equal(centsFromDollars("50"), 5000);
  assert.equal(centsFromDollars("1,250.00"), 125000);
  assert.equal(centsFromDollars("$1,250.07"), 125007);
  for (const invalid of ["12.5", "1e3", "1,25.00", "12.", "-1", " 12", "$90,071,992,547,409.92"]) {
    assert.equal(centsFromDollars(invalid), null, invalid);
  }
  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(dollars(max), "$90,071,992,547,409.91");
  assert.equal(centsFromDollars(dollars(max)), max);
  assert.equal(metaDailyBudget(5000), 2857);
  assert.equal(metaDailyBudget(max - 3), 5146971002709136);
  assert.deepEqual(capMeter({ spent_cents: 4210, cap_cents: 50000 }), { percent: 8, label: "$42.10 of $500.00" });
  assert.equal(capMeter({ spent_cents: max - 1, cap_cents: max }).percent, 99);
  assert.equal(capMeter({ spent_cents: 101, cap_cents: 100 }).percent, 100);
});

test("approval restates the audience, placements, Central flight and hard caps", () => {
  assert.deepEqual(approvalLines({ version, now }), [
    "People aged 30–65+ within 25 miles of Harbor City, interested in Dentistry",
    "Facebook and Instagram feeds",
    "Mon Jan 11, 8:00 AM to Mon Jan 25, 8:00 AM Central, 14 days",
    "At most $50.00 a day and $500.00 in total",
    "Meta's daily budget is set to $28.57, so even its busiest day stays under $50.00",
  ]);
  const housing: AdVersion = {
    ...version,
    special_ad_category: "housing",
    audience: { ...version.audience, age_min: 18, interests: [] },
    placements: ["facebook"],
    starts_at: "2027-07-12T13:00:00Z",
    ends_at: "2027-07-12T19:00:00Z",
  };
  assert.deepEqual(approvalLines({ version: housing, now }).slice(0, 4), [
    "People aged 18–65+ within 25 miles of Harbor City",
    "Housing special ad category",
    "Facebook feeds",
    "Mon Jul 12, 8:00 AM to Mon Jul 12, 2:00 PM Central, 6 hours",
  ]);
});

test("paid ad badges and reasons describe recorded and pending states", () => {
  assert.equal(adBadge({ status: "draft", pending_control: null }).label, "Draft");
  assert.equal(adBadge({ status: "approved", pending_control: null }).label, "Building at Meta");
  assert.equal(adBadge({ status: "launching", pending_control: null }).label, "Building at Meta");
  assert.equal(adBadge({ status: "live", pending_control: null }).label, "Running");
  assert.equal(adBadge({ status: "paused", pending_control: null }).label, "Paused");
  assert.equal(adBadge({ status: "stopped", pending_control: null }).label, "Stopped");
  assert.equal(adBadge({ status: "ended", pending_control: null }).label, "Ended");
  assert.equal(adBadge({ status: "failed", pending_control: null }).label, "Did not launch");
  assert.deepEqual(adBadge({ status: "paused", pending_control: { action: "pause" } }), {
    tone: "warn",
    label: "Pause asked, waiting for Meta to confirm",
  });
  assert.deepEqual(adBadge({ status: "stopped", pending_control: { action: "stop" } }), {
    tone: "warn",
    label: "Stop asked, waiting for Meta to confirm",
  });
  assert.deepEqual(
    [
      "partner_stop",
      "partner_stop_all",
      "lifetime_cap",
      "monthly_ceiling",
      "meta_disapproved",
      "flight_passed",
      "launch_unconfirmed",
      "meta_mismatch",
      "meta_refused_400",
      "needs_ads_token",
      "unknown_reason",
      null,
    ].map(reasonWords),
    [
      "Stopped by a partner",
      "Stopped with every ad",
      "Reached its total cap",
      "The month's ceiling was reached",
      "Meta did not approve the ad",
      "Its end time passed before it launched",
      "Meta did not finish building it within an hour, so nothing ran",
      "Meta's copy did not match what was approved, so nothing ran",
      "Meta refused it",
      "The ads connection needs attention",
      "Unknown reason",
      "",
    ],
  );
});

test("the paid dashboard summary formats the month's funnel without dividing by zero", () => {
  assert.deepEqual(
    summarizePaidDashboard({
      spend_cents: 15000,
      impressions: 18200,
      link_clicks: 240,
      leads: 4,
      page_views: 135,
      qualified_conversations: 2,
      cost_per_qualified_conversation_cents: 7500,
    }).map(({ label, value }) => `${label} ${value}`),
    [
      "Spend $150.00",
      "Impressions 18,200",
      "Link clicks 240",
      "CTR 1.32%",
      "Leads 4",
      "Cost per lead $37.50",
      "Page views 135",
      "Qualified conversations 2",
      "Cost per qualified conversation $75.00",
    ],
  );
  assert.deepEqual(
    summarizePaidDashboard({ spend_cents: 0, impressions: 0, link_clicks: 0, leads: 0 }).map(({ value }) => value),
    ["$0.00", "0", "0", "—", "0", "—", "—", "—", "—"],
  );
  assert.deepEqual(
    summarizePaidDashboard(null).map(({ value }) => value),
    ["—", "—", "—", "—", "—", "—", "—", "—", "—"],
  );
  assert.equal(clickRate(7, 0), "—");
  assert.equal(clickRate(1, 3), "33.33%");
  assert.equal(costPer(1000, 0), "—");
  assert.equal(costPer(1000, 3), "$3.33");
  assert.deepEqual(capMeter({ spent_cents: 0, cap_cents: 0 }), { percent: 0, label: "$0.00 of $0.00" });
  assert.equal(capMeter({ spent_cents: 1, cap_cents: 0 }).percent, 100);
});

test("the status filter groups ads the way the dashboard names them", () => {
  const statuses: Ad["status"][] = [
    "draft",
    "approved",
    "launching",
    "live",
    "paused",
    "stopped",
    "ended",
    "failed",
    "discarded",
  ];
  const shown = (filter: (typeof adFilters)[number]["value"], canApprove: boolean) =>
    statuses.filter((status) => matchesAdFilter({ status }, filter, canApprove));
  assert.deepEqual(
    adFilters.map(({ label }) => label),
    ["All", "Live", "Needs approval", "Draft", "Paused / Stopped"],
  );
  assert.deepEqual(shown("all", true), statuses);
  assert.deepEqual(shown("live", true), ["approved", "launching", "live"]);
  assert.deepEqual(shown("approval", true), ["draft"]);
  assert.deepEqual(shown("approval", false), [], "only a partner who can approve has drafts waiting on approval");
  assert.deepEqual(shown("draft", false), ["draft"]);
  assert.deepEqual(shown("halted", true), ["paused", "stopped", "ended", "failed", "discarded"]);
});

test("the month picker lists the current month first and crosses year ends", () => {
  assert.deepEqual(recentMonths("2027-02", 4), ["2027-02", "2027-01", "2026-12", "2026-11"]);
  assert.equal(recentMonths("2026-12").length, 12);
  assert.equal(recentMonths("2026-12").at(-1), "2026-01");
});
