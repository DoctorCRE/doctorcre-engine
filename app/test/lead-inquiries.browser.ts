import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { expect } from "@playwright/test";
import { chromium, type Locator, type Page } from "playwright";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.mjs";
import { routeLeads } from "./leads-browser-fixture.ts";
import { detail, lead, workspace } from "./leads-workspace-fixture.ts";

const path = "/api/engine/marketing/inquiries";
const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const offerLabel = "Lease timeline audit";
const id = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const leadParty = { party_id: id(101), name: "Oak Dental" };
const submission = {
  name: "Dr. Example Prospect",
  offer: { slug: "lease_timeline_audit", label: offerLabel },
  source: { post_id: id(42), platform: "facebook", ad_id: null, ad_name: null, post_name: "Oak Dental lease planning" },
  email: "prospect@example.test",
  phone: "+12025550143",
  practice_name: "Oak Dental",
  city: "Harbor City",
  timing: "one_to_three_years",
  note: `Please review the renewal terms. ${"Example".repeat(30)}`,
};
const newLead = {
  ...submission,
  id: id(701),
  received_at: "2027-01-12T15:04:00Z",
  outcome: "new_lead",
  party: leadParty,
  practice_type: "medical",
  heard_about: "A colleague shared the link.",
  sms_opt_in: true,
  brief_opt_in: false,
};
const emailPlan = {
  revision: 1,
  owner: "Joe",
  actions: ["email"],
  next: "Email the prospect",
  zone: null,
  target_at: "2027-01-12T15:09:00Z",
  first_attempt_at: null,
  late: false,
  deliverable: "A first reply",
  draft: null,
  evidence: null,
  stage: "Claimed",
};
const knownContact = {
  ...submission,
  timing: "twelve_to_24_months",
  id: id(702),
  received_at: "2027-01-13T18:04:00Z",
  outcome: "known_contact",
  party: leadParty,
  source: { ...submission.source, ad_id: id(43), ad_name: "Harbor City dental suites" },
  practice_type: "physical_therapy",
  brief_opt_in: true,
  sms_opt_in: false,
};
const earlierContact = {
  ...knownContact,
  id: id(700),
  received_at: "2027-01-10T15:04:00Z",
  source: { ...submission.source, platform: "linkedin", post_name: null },
  email: "saved@example.test",
  seen: true,
  practice_type: null,
  heard_about: null,
  brief_opt_in: null,
  sms_opt_in: true,
  phone: null,
};
const matches = [
  { party_id: id(811), name: "Pine Family Dental", matched_on: "phone" },
  { party_id: id(812), name: "Cedar Smiles", matched_on: "email" },
  { party_id: id(811), name: "Pine Family Dental", matched_on: "email" },
];
const review = {
  ...submission,
  id: id(703),
  name: "Dr. Example Review",
  received_at: "2027-01-14T15:04:00Z",
  outcome: "needs_review",
  party: null,
  matches,
  sms_opt_in: true,
};

const incomplete = {
  ...review,
  id: id(704),
  name: "Dr. Example Older",
  email: null,
  phone: null,
  source: null,
  sms_opt_in: true,
  matches: [],
};

async function checkLayout(page: Page, root: Locator) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.equal(await root.evaluate((el) => el.scrollWidth > el.clientWidth), false);
  const violations = await root.evaluate(async (el) => {
    const axe: unknown = Reflect.get(window, "axe");
    if (!axe || typeof axe !== "object" || !("run" in axe) || typeof axe.run !== "function") {
      throw new Error("Missing axe");
    }
    const result: { violations: unknown[] } = await axe.run(el, { runOnly: ["color-contrast"] });
    return result.violations;
  });
  assert.deepEqual(violations, [], "Inquiry text meets 4.5:1 contrast");
}

for (const [width, theme] of [
  [390, "light"],
  [390, "dark"],
  [1440, "light"],
] as const)
  test(`Leads shows and marks inquiries seen at ${width}px in ${theme}`, async (t) => {
    const browser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width, height: 844 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(10_000);
    const writes: { id: string; key: string }[] = [];
    const seen = new Set<string>();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let refuse = true;
    await routeLeads(page, {
      engineSignIn: true,
      getBoard: () => ({
        ...workspace(),
        leads: [
          lead(1, {
            doctor_name: leadParty.name,
            party_id: leadParty.party_id,
            city: submission.city,
            inquiry: {
              id: knownContact.id,
              received_at: knownContact.received_at,
              offer_label: offerLabel,
              paid: true,
              seen: seen.has(knownContact.id),
            },
            new_inquiry: !seen.has(knownContact.id) || !seen.has(newLead.id),
          }),
        ],
      }),
      getDetail: (row) => ({
        ...detail(row),
        phone: "+1 (202) 555-0143",
        email: "saved@example.test",
        inquiries: [...[newLead, knownContact].map((row) => ({ ...row, seen: seen.has(row.id) })), earlierContact],
      }),
    });
    await page.route("**/__axe.js{,?v=*}", (route) => route.fulfill({ path: axePath, contentType: "text/javascript" }));
    await page.route(`**${path}**`, async (route) => {
      const request = route.request();
      if (request.method() === "GET")
        return route.fulfill({
          json: {
            inquiries: [{ ...newLead, response: emailPlan }, knownContact, review, incomplete].filter(
              (row) => !seen.has(row.id),
            ),
          },
        });
      const [, inquiry] = new URL(request.url()).pathname.slice(path.length).split("/");
      assert.ok(inquiry);
      const { idempotency_key } = request.postDataJSON();
      assert.match(idempotency_key, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
      assert.equal(request.headers()["x-carr-csrf"], "synthetic-test-token");
      writes.push({ id: inquiry, key: idempotency_key });
      if (inquiry === review.id && refuse) {
        refuse = false;
        return route.fulfill({ status: 503, json: { error: "database_unavailable" } });
      }
      seen.add(inquiry);
      return route.fulfill({ json: { inquiry_id: inquiry, seen_by: "partner_a", seen_at: "2027-01-14T16:00:00Z" } });
    });
    await page.goto("http://localhost/leads?mode=live");
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    await page.addScriptTag({ url: "http://localhost/__axe.js" });
    const toolbar = page.getByRole("button", { name: "Inquiries (4)", exact: true });
    // A phone lists leads as rows.
    const card = page.locator(width < 768 ? ".lead-row" : ".lead-card").first();
    await card.getByText("Lease timeline audit · Paid", { exact: true }).waitFor();
    await card.getByText("New inquiry", { exact: true }).waitFor();
    await toolbar.waitFor();
    await checkLayout(page, card);
    await checkLayout(page, page.locator(".leads-band"));
    const attention = page.locator("#quietFilter");
    await page.getByRole("button", { name: "Needs attention, 1", exact: true }).click();

    await toolbar.click();
    const pane = page.getByRole("dialog", { name: "Inquiries", exact: true });
    const reviewRow = pane.getByRole("listitem").filter({ has: page.getByRole("heading", { name: review.name }) });
    await reviewRow.getByText("Matches more than one record", { exact: true }).waitFor();
    await reviewRow.getByText(`Email: ${submission.email}`, { exact: true }).waitFor();
    await reviewRow.getByText(`Phone: ${submission.phone}`, { exact: true }).waitFor();
    assert.equal(await reviewRow.getByRole("link", { name: submission.email }).count(), 0, "unclaimed email is text");
    assert.equal(await reviewRow.getByRole("link", { name: submission.phone }).count(), 0, "unclaimed phone is text");
    for (const text of [
      `Practice: ${submission.practice_name}`,
      `City: ${submission.city}`,
      "Lease timing: 1–3 years",
      submission.note,
      "Organic · Oak Dental lease planning",
    ])
      await reviewRow.getByText(text, { exact: true }).waitFor();
    await reviewRow.getByText(`Text messages: Opted in · ${submission.phone}`, { exact: true }).waitFor();
    for (const match of matches) {
      const row = reviewRow.getByRole("listitem").filter({ hasText: `${match.name} · same ${match.matched_on}` });
      assert.equal(
        await row.getByRole("link", { name: "Open" }).getAttribute("href"),
        `/relationships?node=party%3A${match.party_id}`,
      );
    }
    await pane.getByText("Jan 12, 2027, 9:04 AM CST").waitFor();
    await pane.getByText("From Oak Dental, already in DoctorCRE", { exact: true }).waitFor();
    const newRow = pane
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: "Open lead", exact: true }) });
    const knownRow = pane
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: "Open record", exact: true }) });
    assert.equal(
      await newRow.getByRole("link", { name: submission.email }).getAttribute("href"),
      `mailto:${submission.email}`,
    );
    assert.equal(
      await newRow.getByRole("link", { name: submission.phone }).count(),
      0,
      "plan without call keeps phone text",
    );
    await newRow.getByText("Practice type: Medical / Physician", { exact: true }).waitFor();
    await newRow.getByText(`How they found us: ${newLead.heard_about}`, { exact: true }).waitFor();
    await newRow.getByText(`Text messages: Opted in · ${submission.phone}`, { exact: true }).waitFor();
    await knownRow.getByText("Practice type: Physical therapy", { exact: true }).waitFor();
    await knownRow.getByText("Quarterly brief: Opted in", { exact: true }).waitFor();
    assert.equal(await newRow.getByText("Quarterly brief:").count(), 0);
    assert.equal(await knownRow.getByText("Text messages:").count(), 0);
    assert.equal(await reviewRow.getByText(/Practice type:|How they found us:|Quarterly brief:/).count(), 0);
    await checkLayout(page, pane);

    const incompleteRow = pane
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: incomplete.name }) });
    await incompleteRow.getByText("No contact details submitted.", { exact: true }).waitFor();
    assert.equal(await incompleteRow.getByText(/Text messages:/).count(), 0);
    await incompleteRow.getByRole("button", { name: "Mark seen" }).click();
    await incompleteRow.waitFor({ state: "detached" });

    const markReview = reviewRow.getByRole("button", { name: "Mark seen" });
    await markReview.click();
    await reviewRow.getByText("Couldn’t mark seen. Try again.", { exact: true }).waitFor();
    await markReview.click();
    await reviewRow.waitFor({ state: "detached" });
    assert.equal(writes[1]?.key, writes[2]?.key, "retry reuses the save key");

    await pane.getByRole("link", { name: "Open lead", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: leadParty.name });
    const history = drawer.getByRole("region", { name: "Inquiries", exact: true });
    await history.getByText("Paid · Harbor City dental suites", { exact: true }).waitFor();
    const historyRows = history.getByRole("listitem");
    await historyRows.first().getByText("Jan 13, 2027, 12:04 PM CST", { exact: true }).waitFor();
    const organicRow = historyRows.filter({ hasText: "Organic · Oak Dental lease planning" });
    await organicRow.waitFor();
    await historyRows.last().getByText("Organic · LinkedIn", { exact: true }).waitFor();
    assert.equal(await historyRows.last().getByText("Text messages", { exact: true }).count(), 0);
    assert.equal(await historyRows.last().getByRole("button", { name: "Mark seen" }).count(), 0);
    await history.getByText("Harbor City", { exact: true }).first().waitFor();
    await historyRows.first().getByText("12–24 months", { exact: true }).waitFor();
    await organicRow.getByText("1–3 years", { exact: true }).waitFor();
    for (const [row, fields] of [
      [
        organicRow,
        [
          ["Practice type", "Medical / Physician"],
          ["How they found us", newLead.heard_about],
          ["Text messages", `Opted in · ${submission.phone}`],
        ],
      ],
      [
        historyRows.first(),
        [
          ["Practice type", "Physical therapy"],
          ["Quarterly brief", "Opted in"],
        ],
      ],
    ] as const) {
      for (const [label, value] of fields) {
        await row
          .getByText(label, { exact: true })
          .locator("xpath=following-sibling::dd[1]")
          .filter({ hasText: value })
          .waitFor();
      }
    }
    assert.equal(await organicRow.getByText("Quarterly brief", { exact: true }).count(), 0);
    assert.equal(await historyRows.first().getByText("Text messages", { exact: true }).count(), 0);
    assert.equal(
      await historyRows
        .last()
        .getByText(/Practice type|How they found us|Quarterly brief|Text messages/)
        .count(),
      0,
    );
    await history.getByText(submission.note, { exact: true }).first().waitFor();
    assert.equal(await history.getByText(submission.email, { exact: true }).count(), 1);
    assert.equal(await history.getByText(submission.phone, { exact: true }).count(), 0);
    await checkLayout(page, history);

    for (const [index, row] of [historyRows.first(), organicRow].entries()) {
      const mark = row.getByRole("button", { name: "Mark seen" });
      await mark.click();
      await mark.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.querySelector("#leadBoard")?.getAttribute("aria-busy") === "false");
      await expect(attention).toHaveAttribute("aria-label", `Needs attention, ${1 - index}`);
      await expect(drawer).toBeVisible();
    }
    await drawer.getByRole("button", { name: "Close lead details" }).click();
    await card.getByText("New inquiry", { exact: true }).waitFor({ state: "hidden" });
    const emptyToolbar = page.getByRole("button", { name: "Inquiries", exact: true });
    await emptyToolbar.click();
    await pane.getByText("No unseen inquiries.", { exact: true }).waitFor();
    await pane.getByRole("button", { name: "Close inquiries", exact: true }).click();
    assert.deepEqual(
      writes.map(({ id }) => id),
      [incomplete.id, review.id, review.id, knownContact.id, newLead.id],
    );
    assert.deepEqual(errors, []);
  });
