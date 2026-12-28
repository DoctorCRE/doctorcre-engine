import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { expect } from "@playwright/test";
import type { Locator, Page, Route } from "playwright";
import type { OpportunityOutcomes, OpportunityPractice, OpportunityWeek } from "../../shared/opportunities.ts";
import worker from "../src/worker.ts";
import { animationsSettled, quietLiveSocket } from "./browser-harness.ts";
import { docCompanionReads } from "./doc-companion-fixture.ts";
import { dashboard, id, mailCard, outDir, step, useHomeSectionsArtifact } from "./home-sections-fixture.ts";
import { emptyQuietFollowUps, workspace } from "./leads-workspace-fixture.ts";

const reviewAt = "2026-12-15T15:00:00Z";
const week = "2026-12-14";
const checkIns = [
  {
    id: id(151),
    name: "Example Pediatrics",
    href: `/clients?record=${id(151)}`,
    reason: "Past client, no contact in 104 days",
    last_contact_on: "2026-09-02",
  },
  {
    id: id(152),
    name: "Example Advisors",
    href: `/vendors?record=${id(152)}`,
    reason: "Referral source, no contact in 95 days",
    last_contact_on: "2026-09-11",
  },
];
const harborStep = id(31);
const bayouStep = id(33);
const followUpId = (stepId: string) => `next_action:${stepId}`;
const early = {
  label: "Surfaced early: Navarre location added Dec 9",
  href: "https://public.example.test/announcement",
  on: "2026-12-09",
};
const practice = (
  number: number,
  name: string,
  timing: OpportunityPractice["timing"]["band"],
  contact: OpportunityPractice["contact"],
): OpportunityPractice => ({
  id: id(number),
  name,
  href: `/leads/${id(number)}`,
  city: null,
  county: null,
  specialty: "Dental",
  timing: { band: timing, window: null, evidence: [] },
  contact,
  changes: [],
  review: { id: null, reviewer: null, own: false, version: 0 },
  suggestion: null,
  research: ["Decision window"],
});
const harbor = {
  ...practice(11, "Harbor Light Pediatric Dentistry", "confirmed", "reachable"),
  city: "Gulf Breeze",
  suggestion: { deliverable: "Second-location comparison" as const, reason: "Compare the two recorded locations." },
};
const bayou = { ...practice(12, "Bayou Family Eye Care", "possible", "do_not_contact"), city: "Crestview" };
const coastal = practice(13, "Coastal Kids Dental", "unknown", "research");
const harborReminder = step(31, "Follow up", {
  deal_id: null,
  context_label: harbor.name,
  task_category: "Leads",
  due_on: "2027-03-01",
  open_url: `${harbor.href}?step=${harborStep}`,
  why: `${early.label}. Review our space plans.`,
  surfaced_early: early,
});
const bayouReminder = step(33, "Follow up", {
  deal_id: null,
  context_label: bayou.name,
  task_category: "Leads",
  due_on: "2027-01-11",
  open_url: `${bayou.href}?step=${bayouStep}`,
  why: "Do not contact · Research only. Review earlier enrollment evidence.",
  research_only: true,
});
const repeat = id(42);
const proposalCard = {
  ...mailCard,
  title: "Review the Dec 3 follow-up",
  suggestions: [{ id: repeat }],
  context_label: harbor.name,
};
const reviewMark = { id: id(81), reviewer: "Avery", own: true, version: 27 };
const deliverable = harbor.suggestion.deliverable;
const docHref = `/api/engine/documents/${id(82)}`;
const lessonHref = `/knowledge?draft=${id(83)}`;
const listed = ({ id, name, href }: OpportunityPractice) => ({ id, name, href });
const bank = {
  id: id(91),
  on: "2026-03-20",
  href: "/relationships?node=party:fixture",
  label: "Recorded referral",
  introducer: "Sound Bank",
  channel: "email",
  offer: "Lease timeline audit",
  timing: "confirmed",
} as const;
const outcome = (number: number, name: string, origins: OpportunityOutcomes["items"][number]["origins"]) => ({
  id: id(number),
  name,
  href: `/deals?deal=${id(number)}`,
  on: week,
  kind: "won" as const,
  cents: 0,
  origins,
  recorded_sources: [],
});
const outcomes: OpportunityOutcomes = {
  from: "2026-01-01",
  through: "2026-12-15",
  counts: { response: 6, qualified: 4, signed: 2, won: 2, lost: 1, collected: 1 },
  received_cents: 1_840_000,
  items: [
    outcome(51, "Sound Harbor Orthodontics", [bank]),
    outcome(52, "Pine Bluff Pediatrics", []),
    outcome(53, "Seaside Smiles", [bank, { ...bank, id: id(92), introducer: null, label: "Recorded response" }]),
  ],
  trial: { deliverable: { delivered: 2, replies: 2 }, consultation: { delivered: 2, replies: 1 }, unknown_replies: 2 },
};

async function useOpportunityPages(page: Page) {
  // The local App selects live entry points by query string.
  for (const path of ["/leads"]) {
    await page.route(
      (url) => url.pathname === path || url.pathname.startsWith(`${path}/`),
      (route) => {
        const url = new URL(route.request().url());
        if (!route.request().isNavigationRequest() || url.searchParams.has("mode")) return route.fallback();
        url.searchParams.set("mode", "live");
        return route.fulfill({ status: 302, headers: { location: url.href } });
      },
    );
  }
  await page.route("**/deals?view=review&mode=live", (route) =>
    route.fulfill({ path: join(outDir, "site", "monday-review.html") }),
  );
  // Coverage remains usable when the territory map cannot load, including on a headless device.
  await page.route("**/data/leads-territory.geojson", (route) => route.fulfill({ status: 503 }));

  await page.route("**/api/engine/quiet-follow-ups", (route) => route.fulfill({ json: emptyQuietFollowUps() }));
  await page.route("**/api/engine/lead-management/campaigns/scorecard?*", (route) =>
    route.fulfill({
      json: {
        schema_version: "lead-campaign-scorecard.v1",
        generated_at: reviewAt,
        sequences: [],
        by_play: [],
        by_vertical: [],
        by_county: [],
      },
    }),
  );
  await page.route("**/api/engine/lead-management/profile/*", (route) => {
    const row = new URL(route.request().url()).pathname.endsWith(harbor.id) ? harbor : bayou;
    const held = row === bayou;
    return route.fulfill({
      json: {
        schema_version: "lead-profile.v1",
        id: row.id,
        candidate_id: null,
        party_id: row.id,
        name: row.name,
        practice_name: row.name,
        play_category: "lease_renewal",
        vertical: "dental",
        county: null,
        city: row.city,
        state: "FL",
        license: null,
        npi: null,
        specialty: row.specialty,
        estimated_lease_on: null,
        lease_estimate_source: null,
        action_channel: held ? "research" : "email",
        emails: [],
        phones: [],
        address: null,
        do_not_contact: held,
        provenance: { source: null, first_seen_at: null, promotion: null, signals: [] },
        territory_radar: [],
        timeline: [],
      },
    });
  });
}

async function boxAtLeast(control: Locator, size: number) {
  const box = await control.boundingBox();
  assert.ok(
    box && box.height >= size && box.width >= size,
    `Touch target ${await control.textContent()}: ${JSON.stringify(box)}`,
  );
}

describe("test/home-weekly-review.browser.ts", () => {
  useHomeSectionsArtifact();
  for (const width of [1440, 390])
    for (const theme of ["light", "dark"] as const) {
      test(`S01–S12 Weekly opportunities at ${width}px in ${theme}`, async (t) => {
        const phone = width === 390;
        const { page, open, state } = await dashboard(t, width, theme, "Pacific/Honolulu");
        await page.setViewportSize({ width, height: phone ? 844 : 900 });
        await page.clock.setFixedTime(new Date(reviewAt));
        await useOpportunityPages(page);

        let actor = "joe";
        let marked = false;
        let empty = false;
        let practicesUnavailable = false;
        let at = reviewAt;
        let draft: { subject: string; body: string } | null = null;
        let files = 0;
        let lessons = 0;
        async function signInAs(slug: string) {
          await open("/public-shell/session-ended.html");
          await page.evaluate(() => localStorage.removeItem("doctorcre-session-binding-v1"));
          actor = slug;
        }
        const interim = "2026-12-21T14:00:00.000Z";
        state.items = [harborReminder, proposalCard];
        state.proposals = {
          [repeat]: {
            party_id: harbor.id,
            target_name: harbor.name,
            what: "Review our space plans",
            due_on: "2027-03-15",
            evidence: "Review our space plans in spring.",
            current_step: {
              next_step_id: harborStep,
              change_id: 1,
              what: "Review our space plans",
              due_on: "2027-03-01",
            },
          },
        };
        await page.route("**/auth/session", (route) =>
          route.fulfill({ json: { actor: { slug: actor }, csrf_token: "synthetic" } }),
        );
        await page.route("**/mcp", async (route) => {
          const { id: callId, params } = route.request().postDataJSON();
          if (params.name === "lead-board" || params.name === "quiet-follow-ups") {
            const payload = params.name === "lead-board" ? workspace() : emptyQuietFollowUps();
            return route.fulfill({
              json: {
                jsonrpc: "2.0",
                id: callId,
                result: {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify(payload),
                    },
                  ],
                },
              },
            });
          }
          if (params.name !== "decide-engine-home-proposal") return route.fallback();
          assert.equal(params.arguments.id, repeat);
          assert.deepEqual(params.arguments.seen_current_step, { next_step_id: harborStep, change_id: 1 });
          state.items = state.items.filter(({ item_id }: { item_id: string }) => item_id !== proposalCard.item_id);
          return route.fulfill({
            json: {
              jsonrpc: "2.0",
              id: callId,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({ proposal_id: repeat, status: "accepted" }),
                  },
                ],
              },
            },
          });
        });
        await page.route("**/api/engine/weekly-reviews**", (route) => {
          const url = new URL(route.request().url());
          if (route.request().method() === "POST") {
            const args = route.request().postDataJSON();
            if (url.pathname.endsWith("/remove")) {
              assert.equal(args.seen_change_id, reviewMark.version);
              marked = false;
            } else {
              assert.equal(args.week_of, week);
              assert.equal(args.party_id, harbor.id);
              marked = true;
            }
            return route.fulfill({ json: { review_id: reviewMark.id } });
          }
          assert.equal(url.searchParams.get("week_of"), week);
          return route.fulfill({
            json: {
              items: [
                {
                  party_id: harbor.id,
                  name: harbor.name,
                  seen_change_id: marked ? reviewMark.version : 0,
                  reviewed: marked ? { by: "joe", at: reviewAt, review_id: null } : null,
                },
              ],
            },
          });
        });
        async function opportunityRoute(route: Route) {
          const request = route.request();
          const { pathname, searchParams } = new URL(request.url());
          const write = request.method() === "POST";
          const reply = (json: unknown, status = 200) => route.fulfill({ json, status });
          if (pathname.endsWith("/week")) {
            const follow =
              actor === "joe"
                ? state.items.some(
                    (item: { item_id: string; snoozed_until: string | null }) =>
                      item.item_id === harborReminder.item_id && !item.snoozed_until,
                  )
                  ? [
                      {
                        step_id: harborStep,
                        party_id: harbor.id,
                        name: harbor.name,
                        due_on: "2027-03-01",
                        early,
                        research_only: false,
                      },
                    ]
                  : []
                : at >= "2027-01-11"
                  ? [
                      {
                        step_id: bayouStep,
                        party_id: bayou.id,
                        name: bayou.name,
                        due_on: "2027-01-11",
                        early: null,
                        research_only: true,
                      },
                    ]
                  : [];
            const answer: OpportunityWeek = {
              contract: "opportunity-week.v1",
              week_of: week,
              practices:
                empty || practicesUnavailable
                  ? []
                  : [
                      { ...harbor, review: marked ? { ...reviewMark, own: actor === "joe" } : harbor.review },
                      bayou,
                      coastal,
                    ],
              check_ins: empty ? [] : checkIns,
              follow_ups: empty ? [] : follow,
              prepared: empty
                ? []
                : [
                    { id: id(153), name: coastal.name, href: coastal.href },
                    { id: id(154), name: "Oak Bay", href: `/leads/${id(154)}` },
                    { id: id(155), name: "(via referral)", href: `/leads/${id(155)}` },
                  ],
              replies: [],
              unavailable: practicesUnavailable ? ["practices"] : [],
            };
            return reply(answer);
          }
          if (pathname.endsWith("/coverage")) {
            if (!searchParams.get("market") && !searchParams.get("specialty"))
              return reply({ known: [], upcoming: [], gaps: [] });
            assert.equal(searchParams.get("market"), "Santa Rosa");
            assert.equal(searchParams.get("specialty"), "Dental");
            return reply({
              known: [listed(harbor), listed(coastal)],
              upcoming: [listed(harbor)],
              gaps: [{ practice: listed(coastal), missing: ["Decision window"] }],
            });
          }
          if (pathname.endsWith("/outcomes")) return reply(outcomes);
          if (pathname.endsWith("/lesson")) {
            assert.ok(pathname.includes(id(51)));
            if (write) {
              lessons++;
              return reply({ href: lessonHref });
            }
            return reply({
              revision: {
                title: "Sound Harbor case note",
                notes: "The record credits Sound Bank.\n\nOne case does not establish which offer works better.",
              },
            });
          }
          if (pathname.endsWith("/comparison")) {
            if (pathname.includes(bayou.id)) return reply({ error: "lead_not_linkable" }, 422);
            if (write) {
              const { subject, body, seen_revision } = request.postDataJSON();
              assert.equal(seen_revision, null);
              draft = { subject, body };
              return reply({ revision: 7 });
            }
            assert.equal(searchParams.get("deliverable"), deliverable);
            return reply({
              draft,
              revision: draft ? 7 : null,
              sha256: "a".repeat(64),
              consultation: { subject: "Consultation", body: "Could we set up a short consultation?" },
              offer: { subject: "Compare locations", body: "Compare Gulf Breeze and Navarre." },
              preview: {
                name: deliverable,
                calculation: null,
                rows: [
                  { label: "Locations", value: "Gulf Breeze and Navarre", source: early },
                  { label: "Costs", value: "Needed from the practice", source: null },
                ],
              },
            });
          }
          if (pathname.endsWith("/deliverable")) {
            files++;
            assert.equal(request.postDataJSON().sha256, "a".repeat(64));
            return reply({ href: docHref });
          }
          const row = pathname.endsWith(harbor.id) ? harbor : bayou;
          return reply({
            practice: {
              ...row,
              timing: {
                ...row.timing,
                evidence:
                  row === harbor
                    ? [
                        {
                          id: id(21),
                          kind: "conversation",
                          on: "2026-11-20",
                          text: "Our lease ends next fall.",
                          label: "Filed call",
                          href: `${harbor.href}?activity=${id(21)}`,
                        },
                        {
                          id: "estimate",
                          kind: "estimate",
                          on: "2026-11-20",
                          text: "Estimate",
                          label: "Lead lease estimate",
                          href: harbor.href,
                        },
                      ]
                    : [
                        {
                          id: "pecos",
                          kind: "registry",
                          on: "2026-12-03",
                          text: "Enrollment",
                          label: "PECOS",
                          href: "https://public.example.test/registry",
                        },
                      ],
              },
            },
            warm_paths:
              row === harbor
                ? [
                    {
                      id: id(95),
                      name: "Pine Lantern Dental Supply",
                      state: "unconfirmed",
                      href: "/relationships?node=party:fixture",
                    },
                  ]
                : [],
            referral_gaps: [],
            brief: { name: row.name, why_now: early.label, support: [], unknowns: [], next_step: "Review timing" },
          });
        }
        await page.route("**/api/engine/opportunities/**", opportunityRoute);

        const weeklyRow = page.locator(".home-move-row").filter({ hasText: "Weekly opportunities" });
        const harborRow = page.locator(`[data-inbox-row="${followUpId(harborStep)}"] .home-move-row`);
        const bayouRow = page.locator(`[data-inbox-row="${followUpId(bayouStep)}"] .home-move-row`);
        const selected = page.getByRole("region", { name: "Selected move" });
        const pane = (title: string) => (phone ? page.getByRole("dialog", { name: title, exact: true }) : selected);
        const weekly = pane("Weekly opportunities");
        const close = async (panel: Locator) => {
          if (phone && (await panel.isVisible()))
            await panel.getByRole("button", { name: "Close", exact: true }).click();
        };
        const openWeekly = async () => {
          await weeklyRow.press("Enter");
          await expect(weekly.getByRole("heading", { name: "Practices to review" })).toBeVisible();
        };

        await open("/?mode=live");
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await expect(weeklyRow).toHaveCount(1);
        await expect(harborRow).toHaveCount(1);
        await openWeekly();
        const ranked = weekly.locator(".home-weekly-list > li");
        await expect(ranked.nth(0)).toContainText(`${harbor.name}Confirmed timing · Reachable`);
        await expect(ranked.nth(1)).toContainText(`${bayou.name}Possible timing · Do not contact`);
        await expect(ranked.nth(2)).toContainText(coastal.name);
        await expect(weekly.getByRole("heading", { name: "Check-ins due" })).toBeVisible();
        for (const row of checkIns) {
          const link = weekly.getByRole("link", { name: row.name });
          await expect(link).toHaveAttribute("href", row.href);
          await boxAtLeast(link, 44);
          await expect(weekly.getByText(row.reason)).toBeVisible();
          await expect(
            weekly.getByText(`Last contact ${row.last_contact_on === "2026-09-02" ? "Sep 2" : "Sep 11"}`),
          ).toBeVisible();
        }
        await expect(weekly.getByRole("link", { name: `${coastal.name} · Review draft` })).toHaveAttribute(
          "href",
          coastal.href,
        );
        if (phone) {
          await animationsSettled(page);
          for (const control of await weekly.locator("a, button").all()) await boxAtLeast(control, 44);
          const offers = weekly.getByRole("link", { name: /Review draft$/ });
          await expect(offers).toHaveCount(3);
          const boxes = await offers.evaluateAll((links) =>
            links.map((link) => {
              const { left, right, top, bottom } = link.getBoundingClientRect();
              return { left, right, top, bottom };
            }),
          );
          for (const [index, box] of boxes.entries()) {
            assert.ok(box.left >= 0 && box.right <= width);
            const previous = boxes[index - 1];
            if (previous)
              assert.ok(box.top > previous.bottom || box.left > previous.right, "Offer links must have a gap");
          }
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
          await close(weekly);
          await expect(weeklyRow).toBeFocused();
          await openWeekly();
          await expect(weeklyRow).toHaveAttribute("aria-pressed", "true");
        }
        await weekly.getByRole("button", { name: `${harbor.name} · Follow up` }).click();
        const followUp = pane("Follow up");
        await expect(followUp).toContainText(early.label);
        await expect(followUp.getByRole("link", { name: "Open practice change" })).toHaveAttribute("href", early.href);
        await expect(followUp.getByRole("link", { name: "Open record" })).toHaveAttribute(
          "href",
          harborReminder.open_url,
        );
        await close(followUp);

        const suggestion = page.getByRole("button", { name: proposalCard.title });
        await suggestion.click();
        const details = page.getByRole("region", { name: `Details for ${proposalCard.title}` });
        await expect(details.getByText(/Current next step.*Mar 1, 2027/)).toBeVisible();
        assert.equal(state.items.length, 2);
        await details.getByRole("button", { name: "Accept", exact: true }).click();
        await expect(suggestion).toHaveCount(0);
        await close(pane(proposalCard.title));
        await open("/?mode=live");
        await expect(harborRow).toHaveCount(1);
        await harborRow.click();
        await expect(followUp).toContainText(early.label);
        await followUp.getByRole("button", { name: "Snooze", exact: true }).click();
        await page
          .getByRole("dialog", { name: "Snooze cards" })
          .getByRole("button", { name: /^Next week/ })
          .click();
        await expect(harborRow).toHaveCount(0);
        assert.equal(state.items[0]?.snoozed_until, interim);
        at = interim;
        await page.clock.setFixedTime(new Date(at));
        state.items = [harborReminder];
        await open("/?mode=live");
        await expect(harborRow).toHaveCount(1);

        at = reviewAt;
        await page.clock.setFixedTime(new Date(at));
        await open("/?mode=live");
        await openWeekly();
        await ranked.first().getByRole("button", { name: "Mark reviewed" }).click();
        await expect(ranked.first()).toContainText("Reviewed by Avery");
        await signInAs("dell");
        await open("/deals?view=review&mode=live");
        await expect(page.getByText(/Reviewed by Joe/i)).toBeVisible();
        await signInAs("joe");
        await open("/?mode=live");
        await openWeekly();
        await ranked.first().getByRole("button", { name: "Undo", exact: true }).click();
        await expect(ranked.first().getByRole("button", { name: "Mark reviewed" })).toBeVisible();
        await expect(weeklyRow).toHaveCount(1);
        await weekly.getByRole("link", { name: harbor.name }).click();

        const opportunity = page.locator(".lead-opportunity");
        await opportunity.getByText("Opportunity", { exact: true }).click();
        const profileTargets = async (names: RegExp[]) => {
          if (!phone) return;
          for (const name of names) await boxAtLeast(opportunity.getByRole("link", { name }), 44);
        };
        const returnToWeekly = async () => {
          await page.goBack();
          await expect(weeklyRow).toHaveAttribute("aria-pressed", "true");
          await expect(weekly.getByRole("heading", { name: "Practices to review" })).toBeVisible();
          await close(weekly);
          await expect(weeklyRow).toBeFocused();
          if (phone) await openWeekly();
        };
        await expect(opportunity).toContainText("Willingness unconfirmed");
        await profileTargets([/Filed call/, /Lead lease estimate/, /Pine Lantern Dental Supply/]);
        await expect(opportunity.getByRole("link", { name: "Review introduction" })).toHaveCount(0);
        await opportunity.getByRole("button", { name: "Compare outreach" }).click();
        await expect(opportunity.getByRole("heading", { name: "Consultation" })).toBeVisible();
        const offer = opportunity.locator("form").filter({ has: page.getByRole("heading", { name: deliverable }) });
        await expect(offer.getByRole("textbox", { name: "Message" })).toHaveValue("Compare Gulf Breeze and Navarre.");
        await opportunity.getByText("Prepare deliverable", { exact: true }).click();
        await expect(opportunity.getByText("Needed from the practice")).toBeVisible();
        await opportunity.getByRole("button", { name: "File to lead" }).click();
        await expect(opportunity.getByRole("link", { name: "Open filed deliverable" })).toHaveAttribute(
          "href",
          docHref,
        );
        assert.equal(files, 1);
        await offer.getByRole("button", { name: "Save draft" }).click();
        await expect(opportunity.getByText("Saved human-send draft")).toBeVisible();
        assert.deepEqual(draft, { subject: "Compare locations", body: "Compare Gulf Breeze and Navarre." });

        await returnToWeekly();
        await weekly.getByRole("link", { name: "See what paid off" }).click();
        await page.getByText("What paid off", { exact: true }).click();
        const results = page.locator(".lead-opportunity").filter({ hasText: "What paid off" });
        for (const [label, count] of [
          ["Responses", "6"],
          ["Qualified", "4"],
          ["Signed representation", "2"],
          ["Won", "2"],
          ["Lost", "1"],
        ] as const) {
          const metric = results.locator("dl > div").filter({ has: page.getByText(label, { exact: true }) });
          await expect(metric.getByRole("definition")).toHaveText(count);
        }
        for (const value of ["$18,400.00", "2 delivered · 2 replies", "2 delivered · 1 replies"])
          await expect(results.getByText(value, { exact: true })).toBeVisible();
        await expect(results.getByRole("listitem").filter({ hasText: "Sound Harbor" }).first()).toContainText(
          "Sound Bank · confirmed · Lease timeline audit · email",
        );
        await expect(results.getByText(/^Missing data/)).toHaveCount(0);
        await expect(results.getByRole("listitem").filter({ hasText: "Pine Bluff Pediatrics" })).toContainText(
          "Source unknown",
        );
        await expect(results.getByRole("listitem").filter({ hasText: "Seaside Smiles" })).toContainText(
          "Competing origins",
        );
        await results.getByRole("button", { name: "Draft a lesson" }).click();
        await expect(results.getByText("One case does not establish which offer works better.")).toBeVisible();
        await results.getByRole("button", { name: "Save Knowledge draft" }).click();
        await expect(results.getByRole("link", { name: "Open Knowledge draft" })).toHaveAttribute("href", lessonHref);
        assert.equal(lessons, 1);

        await open("/?mode=live");
        await openWeekly();
        await weekly.getByRole("link", { name: "Open territory map" }).click();
        const coverage = page.locator(".territory-coverage");
        await expect(coverage.getByText("Coverage", { exact: true })).toBeVisible();
        if (!(await coverage.evaluate((node) => node instanceof HTMLDetailsElement && node.open)))
          await coverage.getByText("Coverage", { exact: true }).click();
        await coverage.getByLabel("Market or county").fill("Santa Rosa");
        await coverage.getByLabel("Specialty").fill("Dental");
        await coverage.getByRole("button", { name: "Show coverage" }).click();
        for (const value of ["Known practices · 2", "Upcoming decisions · 1", "Research gaps · 1"])
          await expect(coverage.getByText(value, { exact: true })).toBeVisible();
        await coverage.getByText("Research gaps · 1", { exact: true }).click();
        await expect(coverage.getByRole("link", { name: coastal.name })).toHaveAttribute("href", coastal.href);
        await expect(coverage.getByText(/Decision window/)).toBeVisible();
        await docCompanionReads(page);
        await coverage.getByRole("link", { name: "Ask Doc about coverage" }).click();
        const doc = page.locator("#docCompanion");
        await expect(doc.getByLabel("Question for Doc")).toHaveValue(/Santa Rosa and Dental.*Research gaps: 1/);
        await page.keyboard.press("Escape");
        await expect(doc).toBeHidden();

        await signInAs("dell");
        state.items = [];
        await open("/?mode=live");
        await openWeekly();
        await expect(bayouRow).toHaveCount(0);
        await expect(weekly.getByText("Reviewed by Avery")).toHaveCount(0);
        await weekly.getByRole("link", { name: bayou.name }).click();
        await opportunity.getByText("Opportunity", { exact: true }).click();
        await expect(opportunity.getByText("Do not contact yet.", { exact: true })).toBeVisible();
        await expect(opportunity.getByText("Do not contact", { exact: true })).toBeVisible();
        await expect(opportunity.getByRole("button", { name: "Refresh research" })).toBeVisible();
        await expect(opportunity.getByRole("button", { name: /Compare|send|enroll|call|introduction/i })).toHaveCount(
          0,
        );
        const refused = await page.evaluate(async (path) => {
          const response = await fetch(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          });
          return response.status;
        }, `/api/engine/opportunities/profile/${bayou.id}/comparison`);
        assert.equal(refused, 422);
        await profileTargets([/PECOS/]);
        await returnToWeekly();

        at = "2027-01-11T15:00:00Z";
        await page.clock.setFixedTime(new Date(at));
        state.items = [bayouReminder];
        await open("/?mode=live");
        await expect(bayouRow).toHaveCount(1);
        await openWeekly();
        await weekly.getByRole("button", { name: `${bayou.name} · Follow up` }).click();
        await expect(followUp).toContainText("Do not contact · Research only");
        await expect(followUp.getByRole("button", { name: "Insert research question" })).toBeVisible();
        await close(followUp);
        practicesUnavailable = true;
        await open("/?mode=live");
        await openWeekly();
        await expect(weekly.getByRole("alert")).toHaveText("Ranked practices are unavailable.");
        await expect(weekly.getByRole("button", { name: `${bayou.name} · Follow up` })).toBeVisible();
        practicesUnavailable = false;
        empty = true;
        state.items = [];
        await open("/?mode=live");
        await openWeekly();
        await expect(weekly.getByText("No practices to review this week.")).toBeVisible();
        await expect(weekly.getByRole("heading", { name: "Check-ins due" })).toHaveCount(0);
        await expect(weekly.getByText("No follow-ups to review.")).toBeVisible();
        await close(weekly);
        const filters = page.getByRole("group", { name: "Filter Your Moves" });
        await filters.getByRole("button", { name: /^Tasks/ }).click();
        await expect(weeklyRow).toHaveCount(1);
        await filters.getByRole("button", { name: /^Leads/ }).click();
        await expect(weeklyRow).toHaveCount(0);
      });
    }
  for (const width of [1440, 820, 390])
    test(`Back from a practice restores the Weekly opportunities place at ${width}px`, async (t) => {
      const phone = width === 390;
      const { page, open, state } = await dashboard(t, width, "light", "America/Chicago");
      await page.setViewportSize({ width, height: phone ? 844 : 900 });
      state.items = [];
      await useOpportunityPages(page);
      const practices = Array.from({ length: 40 }, (_, n) =>
        practice(200 + n, `Example Practice ${n + 1}`, "possible", "reachable"),
      );
      const answer: OpportunityWeek = {
        contract: "opportunity-week.v1",
        week_of: week,
        practices,
        check_ins: [],
        follow_ups: [],
        prepared: [],
        replies: [],
        unavailable: [],
      };
      let leaving = false;
      await page.route("**/api/engine/opportunities/**", (route) =>
        leaving ? undefined : route.fulfill({ json: answer }),
      );
      const weeklyRow = page.locator(".home-move-row").filter({ hasText: "Weekly opportunities" });
      const sheet = page.getByRole("dialog", { name: "Weekly opportunities", exact: true });
      const link = page.getByRole("link", { name: "Example Practice 30", exact: true });
      const top = () => link.evaluate((node) => Math.round(node.getBoundingClientRect().top));

      await open("/?mode=live");
      await weeklyRow.press("Enter");
      await link.scrollIntoViewIfNeeded();
      await animationsSettled(page);
      const place = await top();
      // A tablet can report a layout change while the page it is leaving is still open.
      leaving = true;
      await page.evaluate(() => addEventListener("click", (event) => event.preventDefault(), { once: true }));
      await link.click();
      for (const next of [phone ? 1440 : 390, width]) {
        await page.setViewportSize({ width: next, height: phone ? 844 : 900 });
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      }
      await page.evaluate((href) => location.assign(href), `/leads/${id(229)}`);
      await expect(page).toHaveURL(new RegExp(`/leads/${id(229)}`));
      leaving = false;
      await page.goBack();
      await expect(weeklyRow).toHaveAttribute("aria-pressed", "true");
      await expect(sheet).toHaveCount(phone ? 1 : 0);
      await expect(link).toBeInViewport();
      await expect.poll(top).toBe(place);

      if (!phone) return;
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await expect(weeklyRow).toBeFocused();
      await weeklyRow.press("Enter");
      await expect(link).toBeVisible();
      await animationsSettled(page);
      await expect(link).not.toBeInViewport();
    });
  for (const refusal of ["version_conflict", "open_step_exists"]) {
    test(`Home reviews and replaces a different lead action after ${refusal}`, async (t) => {
      const { page, open, state } = await dashboard(t, 1440, "light", "America/Chicago");
      const replacement = "Ask for the second location’s lease terms";
      const current = {
        next_step_id: harborStep,
        change_id: 9,
        what: "Review our space plans",
        due_on: "2027-03-01",
      };
      const card = { ...proposalCard, title: "Review the proposed change to the lead step" };
      const proposal: {
        party_id: string;
        target_name: string;
        what: string;
        due_on: string;
        current_step: typeof current | null;
      } = {
        party_id: harbor.id,
        target_name: harbor.name,
        what: replacement,
        due_on: "2027-03-05",
        current_step: null,
      };
      state.items = [card, harborReminder];
      state.proposals = { [repeat]: proposal };
      const writes: { seen_current_step?: unknown; edits: { what: string; due_on: string } }[] = [];
      await page.route("**/mcp", async (route) => {
        const request = route.request();
        if (request.postDataJSON().params.name !== "decide-engine-home-proposal") return route.fallback();
        const response = await worker.fetch(
          new Request(request.url(), {
            method: request.method(),
            headers: request.headers(),
            body: request.postData(),
          }),
          {
            APP_ENV: "production",
            PARTNER_APP: {
              fetch: async (engineRequest: Request) => {
                assert.equal(new URL(engineRequest.url).pathname, `/api/engine/proposals/${repeat}/decision`);
                const body = await engineRequest.json();
                writes.push(body);
                if (writes.length === 1) {
                  proposal.current_step = current;
                  return Response.json(
                    {
                      error: refusal,
                      current_version: 9,
                      ...(refusal === "open_step_exists" && { current_step: current }),
                    },
                    { status: 409 },
                  );
                }
                state.items = [
                  step(42, "Follow up", {
                    ...harborReminder,
                    item_id: followUpId(repeat),
                    action_id: repeat,
                    source_id: repeat,
                    due_on: body.edits.due_on,
                    why: body.edits.what,
                  }),
                ];
                return Response.json({ proposal_id: repeat, status: "accepted" });
              },
            },
          },
        );
        return route.fulfill({
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        });
      });
      await open("/?mode=live");
      const suggestion = page.getByRole("button", { name: card.title });
      await suggestion.click();
      const details = page.getByRole("region", { name: `Details for ${card.title}` });
      const accept = details.getByRole("button", { name: "Accept", exact: true });
      await expect(details.getByText("Current next step: None")).toBeVisible();
      await accept.click();
      await expect(details.getByRole("alert")).toContainText("The lead’s next step changed before you saved.");
      assert.equal(writes[0]?.seen_current_step, null);
      await expect(accept).toBeDisabled();
      await details.getByRole("button", { name: "Refresh current next step" }).click();
      await expect(details.getByText(/Current next step: Review our space plans/)).toBeVisible();
      await expect(details.getByRole("textbox", { name: "Next step", exact: true })).toHaveValue(replacement);
      await accept.click();
      await expect(suggestion).toHaveCount(0);
      assert.deepEqual(writes[1]?.seen_current_step, { next_step_id: harborStep, change_id: 9 });
      assert.deepEqual(writes[1]?.edits, { what: replacement, due_on: "2027-03-05" });
      await expect(page.locator(`[data-inbox-row="${followUpId(harborStep)}"]`)).toHaveCount(0);
      await expect(page.locator(`[data-inbox-row="${followUpId(repeat)}"]`)).toHaveCount(1);
    });
  }

  test("Weekly opportunities stacks its replies on a phone", async (t) => {
    const { page, open, state } = await dashboard(t, 390, "light", "America/Chicago");
    await page.setViewportSize({ width: 390, height: 844 });
    state.items = [];
    const names = ["Harbor Light", "Bayou Eye", "Example Center for Pediatric and Adolescent Dentistry"];
    await page.route("**/api/engine/opportunities/week*", (route) =>
      route.fulfill({
        json: {
          contract: "opportunity-week.v1",
          week_of: week,
          practices: [],
          check_ins: [],
          follow_ups: [],
          prepared: [],
          replies: names.map((name, n) => ({ id: id(161 + n), name, href: `/leads/${id(161 + n)}`, on: "2026-12-14" })),
          unavailable: [],
        } satisfies OpportunityWeek,
      }),
    );
    await open("/?mode=live");
    await page.locator(".home-move-row").filter({ hasText: "Weekly opportunities" }).click();
    const weekly = page.getByRole("dialog", { name: "Weekly opportunities", exact: true });
    const replies = weekly.getByRole("link", { name: / · 2026-12-14$/ });
    await expect(replies).toHaveCount(names.length);
    await animationsSettled(page);
    const boxes = await replies.evaluateAll((links) =>
      links.map((link) => {
        const { top, bottom, left, right } = link.getBoundingClientRect();
        return { top, bottom, left, right };
      }),
    );
    for (const [n, box] of boxes.entries()) {
      assert.ok(box.left >= 0 && box.right <= 390, `reply ${n + 1} stays on the screen`);
      const above = boxes[n - 1];
      if (above)
        assert.ok(box.top - above.bottom >= 8, `replies ${n} and ${n + 1} are ${box.top - above.bottom}px apart`);
    }
  });

  test("Weekly opportunities Follow up opens a non-primary group member on desktop and phone", async (t) => {
    for (const width of [1440, 390] as const) {
      const phone = width < 760;
      await t.test(`${width}px`, async (t) => {
        const { page, open, state } = await dashboard(t, width, "light", "America/Chicago");
        await quietLiveSocket(page);
        await page.clock.setFixedTime(new Date(reviewAt));
        const dealId = id(299);
        const primaryStep = step(30, "Send counteroffer", {
          deal_id: dealId,
          context_label: harbor.name,
          due_on: "2026-12-01",
          days_late: 6,
        });
        const groupedFollowUp = step(31, "Follow up", {
          deal_id: dealId,
          context_label: harbor.name,
          task_category: "Leads",
          due_on: "2027-03-01",
          open_url: `${harbor.href}?step=${harborStep}`,
          why: `${early.label}. Review our space plans.`,
          surfaced_early: early,
        });
        state.items = [primaryStep, groupedFollowUp];
        await page.route("**/api/engine/opportunities/week*", (route) =>
          route.fulfill({
            json: {
              contract: "opportunity-week.v1",
              week_of: week,
              practices: [harbor],
              follow_ups: [
                {
                  step_id: harborStep,
                  party_id: harbor.id,
                  name: harbor.name,
                  due_on: "2027-03-01",
                  early,
                  research_only: false,
                },
              ],
              check_ins: [],
              prepared: [],
              replies: [],
              unavailable: [],
            } satisfies OpportunityWeek,
          }),
        );
        await open("/?mode=live");
        const queue = page.getByRole("region", { name: "Your Moves" });
        const groupRow = queue.locator(`[data-move-group="deal:${dealId}"] .home-move-row`);
        await expect(groupRow).toHaveCount(1);
        await expect(groupRow).toContainText("2 waiting");

        const weeklyRow = queue.locator(".home-move-row").filter({ hasText: "Weekly opportunities" });
        await weeklyRow.click();
        const weekly = phone
          ? page.getByRole("dialog", { name: "Weekly opportunities", exact: true })
          : page.getByRole("region", { name: "Selected move" });
        await expect(weekly.getByRole("heading", { name: "Practices to review" })).toBeVisible();
        await expect(weekly.getByRole("heading", { name: "Offers ready" })).toHaveCount(0);
        await expect(page.locator(`[data-inbox-row="${followUpId(harborStep)}"]`)).toHaveCount(0);

        await weekly.getByRole("button", { name: `${harbor.name} · Follow up` }).click();
        const followUpPane = phone
          ? page.getByRole("dialog", { name: "Follow up", exact: true })
          : page.getByRole("region", { name: "Selected move" });
        await expect(followUpPane.getByRole("heading", { name: "Follow up", exact: true })).toBeVisible();
        await expect(followUpPane).toContainText(early.label);
        const switcher = followUpPane.locator(".home-group-switcher");
        await expect(switcher).toContainText(`2 waiting on ${harbor.name}`);
        await expect(switcher.getByRole("button", { name: /^Follow up\b/ })).toHaveAttribute("aria-current", "true");
        if (phone) {
          await followUpPane.getByRole("button", { name: "Close", exact: true }).click();
          await expect(groupRow).toBeFocused();
        }
      });
    }
  });
});
