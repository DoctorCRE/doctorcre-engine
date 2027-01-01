import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import type { LeadProfileV2 } from "../../shared/lead-management-wire.ts";
import { type Decision, recordViews, type Subject } from "../../shared/relationships-core-wire.ts";
import type { Origin } from "../../shared/relationships-origin-wire.ts";
import type { ContactEvidence, RecordBody } from "../../shared/relationships-record-wire.ts";
import type { SeatRow } from "../../shared/relationships-team-wire.ts";
import worker from "../src/worker.ts";
import { animationsSettled, chromium } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";
import { dealOriginCommand } from "./fixtures/relationships-commands.ts";
import { directoryFixture } from "./fixtures/vendor-directory.synthetic.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const party = { id: id(1), name: "Example Practice" };
const source = { id: id(2), name: "Example Lending" };
const deal = { id: id(3), name: "Example Practice Lease" };
const version = (n: number) => String(n).repeat(64);
const fact = {
  id: `contact:${id(4)}`,
  text: "Dell received a reply on December 1.",
  on: "2026-12-01",
  precision: "day",
  trust: "observed",
  partner: "dell",
} as const;
const contact: ContactEvidence = {
  id: fact.id,
  on: "2026-12-01",
  partner: "dell",
  kind: "email",
  count: 3,
  direction: "from_them",
};
const citation = id(5);
const unanswered: Origin = {
  deal,
  client: party,
  kind: "unanswered",
  source: null,
  introduction_id: null,
  suggestions: [
    {
      source,
      introduction_id: citation,
      fact: { ...fact, id: `introduction:${citation}`, text: "Example Lending introduced the client." },
    },
  ],
  has_earlier_deal: true,
  version: version(1),
};
const seat: SeatRow = {
  service: "lender",
  deal,
  client: party,
  owner: "joe",
  market: null,
  state: "open",
  due_on: "2026-12-30",
  steps: 2,
  provider: null,
};
const lead: LeadProfileV2 = {
  schema_version: "lead-profile.v2",
  id: party.id,
  party_id: party.id,
  candidate_id: null,
  name: party.name,
  practice_name: null,
  play_category: "lease_renewal",
  vertical: "dental",
  county: null,
  city: null,
  state: null,
  license: null,
  npi: null,
  specialty: null,
  estimated_lease_on: null,
  lease_estimate_source: null,
  action_channel: "walk_in",
  emails: [],
  phones: [],
  address: null,
  do_not_contact: false,
  provenance: { source: null, first_seen_at: null, promotion: null, signals: [] },
  territory_radar: [],
  timeline: [],
  enrolled_by: null,
};
const detail = {
  ...deal,
  deal_id: deal.id,
  client_id: party.id,
  client_name: party.name,
  owner: "joe",
  phase: "site_selection",
  kind: "lease",
  seen: 1,
  next_deal_saves: true,
  next_actions: [],
  email_follow_ups: [],
  participants: [],
  properties: [],
  thread: [],
  plan: { phases: [], rows: [] },
};
const paths: Record<RecordBody["context"], string> = {
  client: `/clients?all=true&record=${party.id}&mode=live`,
  vendor: `/vendors?all=true&record=${party.id}&mode=live`,
  lead: `/leads/${party.id}?mode=live`,
  deal: `/deals?deal=${deal.id}&mode=live`,
};
const bodies = {
  client: {
    context: "client",
    how_found: "Referred",
    referred_by: source,
    origin: unanswered,
    seat,
    earlier_choices: [],
    contact,
  },
  vendor: { context: "vendor", level: 2, owner: "dell", credit: { credited: 0, to_confirm: 3 }, contact },
  lead: { context: "lead", holder: "dell", route: null, contact },
} satisfies Partial<Record<RecordBody["context"], RecordBody>>;

function decision(context: RecordBody["context"], origin = unanswered): Decision<RecordBody> {
  const subject: Subject =
    context === "deal" ? { kind: "deal", id: deal.id } : { kind: "party", id: party.id, context };
  return {
    view: recordViews[context],
    subject,
    headline: context === "vendor" ? "No referrals yet" : `Example ${context} relationship`,
    reason: "There is a conversation on file.",
    limit: null,
    facts: [fact],
    actions: [{ label: "Review the next move", command: "deal-origin", blocked: null }],
    body: context === "deal" ? { context, origin, seat, seats: [seat], roster: [] } : bodies[context],
    version: version(9),
  };
}

async function fixture(t: TestContext) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const server = await ownedServer();
  cleanup.defer(() => server.stop());
  const browser = await chromium.launch();
  cleanup.defer(() => browser.close());
  return { browser, origin: server.url };
}

async function pageFor(
  t: TestContext,
  browser: Awaited<ReturnType<typeof fixture>>["browser"],
  {
    width = 390,
    theme = "light",
    readOnly = false,
    expectedStatuses = [],
  }: { width?: number; theme?: string; readOnly?: boolean; expectedStatuses?: readonly number[] } = {},
) {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    colorScheme: theme === "dark" ? "dark" : "light",
    hasTouch: width === 390,
  });
  t.after(() => page.close());
  await page.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
  }, theme);
  const errors: string[] = [];
  const external: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const responseStatus = /^Failed to load resource: the server responded with a status of (\d+)/.exec(message.text());
    if (!expectedStatuses.includes(Number(responseStatus?.[1]))) errors.push(message.text());
  });
  await page.route("https://**", (r) => {
    external.push(r.request().url());
    return r.abort();
  });
  await page.route("**/auth/session", (r) =>
    r.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic", read_only: readOnly } }),
  );
  await page.route("**/api/v1/business/**", (r) => r.fulfill({ json: directoryFixture(r.request().url()) }));
  await page.route("**/mcp", async (r) => {
    const request = r.request();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        body: request.postData(),
      }),
      {
        APP_ENV: "fixture",
        ENGINE_ROUTING: { get: async () => "on" },
        PARTNER_APP: {
          async fetch(input: Request) {
            const { pathname } = new URL(input.url);
            if (pathname === `/api/engine/deals/${deal.id}`) return Response.json(detail);
            if (pathname === "/api/engine/deals") {
              return Response.json({ schema_version: "local-deals-board.v2", actor: "joe", deals: [detail] });
            }
            return Response.json({ deals: [] });
          },
        },
      },
    );
    return r.fulfill({ status: reply.status, headers: Object.fromEntries(reply.headers), body: await reply.text() });
  });
  await page.route("**/api/engine/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    const json =
      path === "/api/engine/deals"
        ? { schema_version: "local-deals-board.v2", actor: "joe", deals: [detail] }
        : path === `/api/engine/deals/${deal.id}`
          ? detail
          : path === `/api/engine/lead-management/profile/${party.id}`
            ? lead
            : path === "/api/engine/parties/search"
              ? { parties: [{ id: source.id, display_name: source.name, kind: "company" }] }
              : path.endsWith("/relationships")
                ? {
                    relationship_partner: null,
                    counts: { sent_us: 0, we_sent_them: 0, chosen: 0, knows: 0 },
                    sent_us: [],
                    we_sent_them: [],
                    worked_with: [],
                    knows: [],
                    can_introduce: [],
                  }
                : { deals: [] };
    return r.fulfill({ json });
  });
  return { page, errors, external };
}

/** Beside the plan the deal's record shows its headline until opened. */
const openRecord = (page: Page) =>
  summary(page).getByRole("button", { name: "Relationships", exact: true }).click({ timeout: 5_000 });
const summary = (page: Page) => page.getByRole("region", { name: "Relationships", exact: true });

test("all four record answers fit three widths in both themes", async (t) => {
  const app = await fixture(t);
  for (const width of [1440, 728, 390]) {
    for (const theme of ["light", "dark"]) {
      await t.test(`${width}px in ${theme}`, async (t) => {
        const { page, errors, external } = await pageFor(t, app.browser, { width, theme });
        for (const context of ["client", "vendor", "lead", "deal"] as const) {
          const data = decision(context);
          await page.route("**/api/engine/relationships/decision?*", (r) => {
            const { searchParams } = new URL(r.request().url());
            assert.equal(searchParams.get("form"), "record");
            assert.equal(searchParams.get("context"), context);
            return r.fulfill({ json: data });
          });
          await page.goto(app.origin + paths[context]);
          const panel = summary(page);
          await expect(panel.getByText(data.headline, { exact: true })).toBeVisible({ timeout: 5_000 });
          if (context === "deal" && width === 1440) await openRecord(page);
          await expect(panel.getByText(data.reason, { exact: true })).toBeVisible();
          await expect(panel.getByText(fact.text, { exact: true })).toBeVisible();
          await expect(panel.getByText("Review the next move", { exact: true })).toBeVisible();
          const map = panel.getByRole("link", { name: "Open full map" });
          await expect(map).toHaveAttribute(
            "href",
            `/relationships?node=${data.subject.kind}:${data.subject.id}&view=${data.view}&context=${context}`,
          );
          await page.keyboard.press("Tab");
          await map.focus();
          assert.equal(await map.evaluate((link) => link.matches(":focus-visible")), true);
          if (context === "vendor") {
            await expect(panel.getByText("No referrals yet", { exact: true })).toHaveCount(1);
            await expect(panel.getByText("0 confirmed referrals")).toHaveCount(0);
          }
          if (context === "deal") {
            await expect(page.locator('[aria-labelledby="dcc-contacts-heading"] + .dcc-panel')).toHaveAttribute(
              "aria-label",
              "Relationships",
            );
            await expect(panel.getByRole("link", { name: /lender/i })).toHaveAttribute(
              "href",
              new RegExp(`deal=${deal.id}&service=lender$`),
            );
          }
          if (context === "client" || context === "deal") {
            await expect(panel.getByRole("radiogroup", { name: `How did ${deal.name} come in?` })).toBeVisible();
          }
          if (context === "lead") {
            await expect(panel.getByText(/Dell holds/)).toBeVisible();
            await expect(panel.getByText(/3 contacts/)).toBeVisible();
          }
          assert.equal(
            await panel.evaluate((node) => {
              const panes = [node, document.documentElement, node.closest("#recordScroll"), node.closest(".dcc-col")];
              return panes.every((pane) => !pane || pane.scrollWidth <= pane.clientWidth);
            }),
            true,
            `${context} fits`,
          );
          if (width === 390) {
            await animationsSettled(page);
            const small = await panel.locator("a, button, input, select").evaluateAll((controls) =>
              controls.flatMap((control) => {
                const { width, height } = (control.closest("label") ?? control).getBoundingClientRect();
                return width >= 44 && height >= 44 ? [] : [`${control.textContent}: ${width} × ${height}`];
              }),
            );
            assert.deepEqual(small, [], `${context} targets have room for touch`);
          }
          await page.unroute("**/api/engine/relationships/decision?*");
        }
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
      });
    }
  }
});

test("old Engine 404 leaves the client open and Retry reads the record again", async (t) => {
  const app = await fixture(t);
  const { page, errors } = await pageFor(t, app.browser, { expectedStatuses: [404] });
  let reads = 0;
  await page.route("**/api/engine/relationships/decision?*", (r) => {
    reads++;
    return reads === 1 ? r.fulfill({ status: 404, body: "Not found" }) : r.fulfill({ json: decision("client") });
  });
  await page.goto(app.origin + paths.client);
  const panel = summary(page);
  await expect(panel.getByText("Relationships is updating", { exact: true })).toBeVisible({ timeout: 5_000 });
  await expect(page.getByText("Demo Practice 01", { exact: true }).first()).toBeVisible();
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel.getByText(decision("client").headline)).toBeVisible();
  assert.equal(reads, 2);
  assert.deepEqual(errors, []);
});

test("a deal origin keeps its draft through conflict and validation and reuses the key on retry", async (t) => {
  const app = await fixture(t);
  const { page, errors } = await pageFor(t, app.browser, { expectedStatuses: [409, 422, 503] });
  let origin = unanswered;
  let failRefresh = false;
  await page.route("**/api/engine/relationships/decision?*", (r) => {
    if (failRefresh) {
      failRefresh = false;
      return r.fulfill({ status: 503, json: { error: "unavailable" } });
    }
    return r.fulfill({ json: decision("deal", origin) });
  });
  const writes: ReturnType<typeof dealOriginCommand.parse>[] = [];
  await page.route("**/api/engine/relationships/deal-origin", (r) => {
    const body = dealOriginCommand.parse(r.request().postDataJSON());
    writes.push(body);
    if (writes.length === 1) {
      origin = { ...origin, kind: "direct", version: version(2) };
      failRefresh = true;
      return r.fulfill({ status: 409, json: { error: "version_conflict", current_version: origin.version } });
    }
    if (body.kind === "returning") return r.fulfill({ status: 422, json: { error: "returning_needs_earlier_deal" } });
    if (body.kind === "referred" && body.introduction_id)
      return r.fulfill({ status: 422, json: { error: "invalid_introduction_citation" } });
    if (writes.length === 4) return r.fulfill({ status: 503, json: { error: "unavailable" } });
    origin = { ...origin, kind: body.kind, source: body.kind === "referred" ? source : null, version: version(3) };
    return r.fulfill({ json: { version: origin.version } });
  });
  await page.goto(app.origin + paths.deal);
  const panel = summary(page);
  const outcome = (name: string) => panel.getByRole("radio", { name, exact: true });
  const save = panel.getByRole("button", { name: "Save origin" });
  await outcome("Referred").check({ timeout: 5_000 });
  const search = panel.getByRole("searchbox", { name: "Who referred them?" });
  await search.fill("Example Lending");
  await panel.getByRole("button", { name: source.name, exact: true }).click();
  await panel.getByLabel("Cite an introduction").selectOption(citation);
  await save.click();
  await expect(panel.getByText(/Showing the last loaded relationships/)).toBeVisible();
  await expect(panel.getByText("Current origin: Unanswered")).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(outcome("Referred")).toBeChecked();
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel.getByText("Current origin: Found us directly")).toBeVisible();
  await expect(outcome("Referred")).toBeChecked();
  await expect(panel.getByText(source.name, { exact: true })).toBeVisible();
  await expect(panel.getByLabel("Cite an introduction")).toHaveValue(citation);
  await save.click();
  await expect(panel.getByText(/not a confirmed match/)).toBeVisible();
  assert.equal(writes[1]?.version, version(2));
  await outcome("Returning client").check();
  await save.click();
  await expect(panel.getByText(/no earlier deal/)).toBeVisible();
  await outcome("Unknown").check();
  await save.click();
  await expect(panel.getByText(/unavailable right now/)).toBeVisible();
  await save.click();
  await expect(panel.getByText("Current origin: Unknown", { exact: true })).toBeVisible();
  assert.deepEqual(writes[3], writes[4]);
  await outcome("Unanswered").check();
  await save.click();
  await expect(panel.getByText("Current origin: Unanswered", { exact: true })).toBeVisible();
  assert.deepEqual(errors, []);
});

test("a client's answer never moves to the next deal when the other partner answers first", async (t) => {
  const app = await fixture(t);
  const { page, errors } = await pageFor(t, app.browser, { expectedStatuses: [409] });
  const nextDeal = { id: id(6), name: "Example Second Lease" };
  let origin = unanswered;
  await page.route("**/api/engine/relationships/decision?*", (r) => {
    const answer = decision("client");
    return r.fulfill({ json: { ...answer, body: { ...answer.body, origin } } });
  });
  await page.route("**/api/engine/relationships/deal-origin", (r) => {
    origin = { ...unanswered, deal: nextDeal, version: version(2) };
    return r.fulfill({ status: 409, json: { error: "version_conflict", current_version: version(3) } });
  });
  await page.goto(app.origin + paths.client);
  const panel = summary(page);
  await panel.getByRole("radio", { name: "Found us directly" }).check({ timeout: 5_000 });
  await panel.getByRole("button", { name: "Save origin" }).click();
  const next = panel.getByRole("radiogroup", { name: `How did ${nextDeal.name} come in?` });
  await expect(next.getByRole("radio", { name: "Unanswered" })).toBeChecked();
  assert.deepEqual(errors, []);
});

test("a read-only deal shows the saved fact and disables origin writes", async (t) => {
  const app = await fixture(t);
  const { page, errors } = await pageFor(t, app.browser, { readOnly: true });
  let posts = 0;
  await page.route("**/api/engine/relationships/**", (r) => {
    if (r.request().method() === "POST") posts++;
    return r.fulfill({ json: decision("deal", { ...unanswered, kind: "disputed" }) });
  });
  await page.goto(app.origin + paths.deal);
  const panel = summary(page);
  await expect(panel.getByText("Current origin: Disputed")).toBeVisible({ timeout: 5_000 });
  await expect(panel.getByText("Changes are not saved in read-only view.")).toBeVisible();
  await expect(panel.getByRole("radio", { name: "Disputed" })).toBeDisabled();
  await expect(panel.getByRole("button", { name: "Save origin" })).toBeDisabled();
  assert.equal(posts, 0);
  assert.deepEqual(errors, []);
});

for (const readOnly of [true, false]) {
  test(`${readOnly ? "a read-only" : "a writable"} session ${readOnly ? "turns off" : "offers"} shared notes on vendors and deals`, async (t) => {
    const app = await fixture(t);
    const { page, errors } = await pageFor(t, app.browser, { width: 1440, readOnly });
    await page.goto(app.origin + paths.vendor);
    const activity = page.locator(".record-section", { hasText: "Shared activity" });
    await expect(activity).toBeVisible({ timeout: 5_000 });
    const vendorForm = page.locator("#recordPanel form.activity-note");
    const footer = page.locator("#recordFooter");
    for (const name of ["Log a call", "Add note"])
      await expect(footer.getByRole("button", { name, exact: true })).toBeEnabled({ enabled: !readOnly });
    if (readOnly) {
      await expect(activity.getByText("Changes are not saved in read-only view.")).toBeVisible();
      await expect(footer.getByRole("button", { name: "Add note" })).toHaveAttribute(
        "title",
        "Changes are not saved in read-only view.",
      );
      await expect(vendorForm).toHaveCount(0);
    } else {
      await expect(vendorForm.getByRole("button", { name: "Add note" })).toBeEnabled();
      await footer.getByRole("button", { name: "Log a call" }).click();
      await expect(vendorForm.getByRole("button", { name: "Log a call" })).toBeEnabled();
      await expect(vendorForm.getByRole("textbox")).toBeFocused();
    }

    await page.goto(app.origin + paths.deal);
    await expect(summary(page)).toBeVisible({ timeout: 5_000 });
    await expect(page.locator("#overviewNote")).toBeEnabled({ enabled: !readOnly });
    await expect(page.locator("#activityNote")).toBeEnabled({ enabled: !readOnly });
    await expect(page.locator("#activityNoteForm button[type=submit]")).toBeEnabled({ enabled: !readOnly });
    await expect(page.locator("#activityNoteStatus")).toHaveText(
      readOnly ? "Changes are not saved in read-only view." : "",
    );
    const editDetails = page.getByRole("button", { name: "Edit details", exact: true });
    await expect(editDetails).toBeEnabled({ enabled: !readOnly });
    if (readOnly) {
      await expect(editDetails).toHaveAttribute("title", "Changes are not saved in read-only view.");
      await expect(page.locator(".dcc-stand-head")).toContainText("Changes are not saved in read-only view.");
    } else {
      await editDetails.click();
      const detailsDialog = page.getByRole("dialog", { name: "Deal details" });
      await expect(detailsDialog).toBeVisible();
      await detailsDialog.getByRole("button", { name: "Close", exact: true }).click();
    }

    await page.goto(app.origin + paths.lead);
    await expect(summary(page)).toBeVisible({ timeout: 5_000 });
    const addLeadNote = page.getByRole("button", { name: "Add note", exact: true });
    await expect(addLeadNote).toBeEnabled({ enabled: !readOnly });
    if (readOnly) {
      await expect(addLeadNote).toHaveAttribute("title", "Changes are not saved in read-only view.");
      await expect(page.locator("header.lead-management-form")).toContainText(
        "Changes are not saved in read-only view.",
      );
      await expect(page.locator('textarea[name="note"]')).toHaveCount(0);
    } else {
      await addLeadNote.click();
      await expect(page.locator('textarea[name="note"]')).toBeVisible();
    }
    assert.deepEqual(errors, []);
  });
}
