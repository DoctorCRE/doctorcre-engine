import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import type { LeadCallList } from "../../shared/leads.ts";
import { recordInsightExamples } from "../../shared/record-insight.ts";
import { animationsSettled, quietLiveSocket } from "./browser-harness.ts";
import {
  answerMoveQuestion,
  dashboard,
  group,
  id,
  openHome,
  prepareHomeColumnsArtifact,
} from "./home-columns-fixture.ts";

prepareHomeColumnsArtifact();

const emptyHome = { ...dashboard, reminders: group([]), inbox: group([]), waiting: group([]) };
const callList: LeadCallList = {
  schema_version: "lead-call-list.v1",
  items: [
    {
      lead_id: id(81),
      party_id: id(80),
      name: "Example Call Target",
      practice_name: "Example Practice",
      stage: "qualified",
      market_name: "Example Market",
      specialty: "Dentistry",
      city: "Harbor City",
      state: null,
      owner_slug: "joe",
      phone: "+12025550100",
      email: "sample@example.test",
      reason_summary: "Next step due today",
      reason_kind: "overdue_next_step",
      radar_signal: null,
      href: `/leads?view=calls&lead=${id(81)}`,
    },
    {
      lead_id: id(82),
      party_id: id(82),
      name: "Sample Call Target with a Long Practice Name for a Specialty Office",
      practice_name: null,
      stage: "new",
      market_name: "Example Market",
      specialty: null,
      city: null,
      state: null,
      owner_slug: null,
      phone: null,
      email: null,
      reason_summary: "A practice permit was filed nearby.",
      reason_kind: "territory_radar_signal",
      radar_signal: { title: "Sample permit", source_url: "https://records.example.test/permit" },
      href: `/leads?view=calls&lead=${id(82)}`,
    },
  ],
};

for (const width of [1440, 390]) {
  test(`Home's Leads tab shows ranked calls at ${width}px`, async (t) => {
    const readOnly = width === 390;
    const calls: { question?: string }[] = [];
    const page = await openHome(t, width, 900, [], [], emptyHome, {
      configure: async (page) => {
        if (readOnly) {
          await page.route("**/auth/session", (route) =>
            route.fulfill({
              headers: { "x-doctorcre-partner-sign-in": "engine" },
              json: { actor: { slug: "joe" }, csrf_token: "synthetic", read_only: true },
            }),
          );
        }
        await page.route("**/api/engine/leads/call-list", (route) => route.fulfill({ json: callList }));
        await answerMoveQuestion(page, id(88), calls);
      },
    });
    await expect(page.getByRole("button", { name: "All 2", exact: true })).toBeVisible();
    await expect(page.locator(".home-docs-read")).toContainText("2 moves.");
    await expect(page.locator("[data-home-count]").first()).toHaveText("2");
    await expect(page).toHaveTitle("(2) Home · DoctorCRE");
    await expect(
      page.getByRole("region", { name: "Today", exact: true }).locator(":scope > h3.home-group-heading"),
    ).toHaveText("Today 2");
    await expect(page.getByRole("region", { name: "Today’s call list" }).getByRole("listitem")).toHaveCount(2);
    await expect(page.getByText("No open moves")).toHaveCount(0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0);
    if (readOnly) {
      await page.evaluate(() => document.dispatchEvent(new CustomEvent("doctorcre:home-count", { detail: 124 })));
      const tab = page.getByRole("link", { name: "Home 124", exact: true });
      const [badge, mark] = await Promise.all([
        tab.locator("[data-home-count]").boundingBox(),
        tab.locator(".app-shell-nav-mark").boundingBox(),
      ]);
      assert.ok(badge && mark && badge.y >= mark.y + mark.height, "the count clears the active icon ring");
      const labelFits = await tab
        .locator(".app-shell-nav-label")
        .evaluate((label) => label.scrollWidth <= label.clientWidth);
      assert.ok(labelFits, "Home remains legible beside the count");
    }
    await page.getByRole("button", { name: "Leads 2", exact: true }).click();
    const list = page.getByRole("region", { name: "Today’s call list" });
    await expect(list.getByRole("listitem")).toHaveCount(2);
    await expect(list.getByRole("link", { name: "Example Call Target", exact: true })).toHaveAttribute(
      "href",
      `/leads?view=calls&lead=${id(81)}`,
    );
    await expect(list.getByRole("link", { name: "Open Call list" })).toHaveAttribute("href", "/leads?view=calls");
    await expect(page.getByText("No outreach drafts ready.")).toHaveCount(0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0);
    const opener = list.getByRole("button", { name: "Draft opener" }).first();
    if (readOnly) {
      await expect(opener).toBeDisabled();
      return;
    }
    const [request] = await Promise.all([
      page.waitForRequest(/\/api\/engine\/doc\/turns\?/, { timeout: 5_000 }),
      opener.click(),
    ]);
    const doc = page.getByRole("dialog", { name: "Ask Doc" });
    await expect(doc.getByRole("heading", { name: "Ask Doc" })).toContainText("Example Call Target");
    assert.equal(request.method(), "POST");
    assert.deepEqual(request.postDataJSON().context, { kind: "lead", id: id(80) });
    assert.match(request.postDataJSON().question, /Draft a brief call opener[\s\S]*Why now: Next step due today/);
  });
}

for (const failure of ["missing route", "network error"]) {
  test(`the Leads tab stays usable after a Call list ${failure}`, async (t) => {
    const read = Promise.withResolvers<void>();
    const errors: Error[] = [];
    const page = await openHome(t, 1440, 900, [], [], emptyHome, {
      configure: async (page) => {
        page.on("pageerror", (error) => errors.push(error));
        await page.route("**/api/engine/leads/call-list", async (route) => {
          if (failure === "missing route") await route.fulfill({ status: 404 });
          else await route.abort();
          read.resolve();
        });
      },
    });
    await read.promise;
    await page.getByRole("button", { name: "Leads 0", exact: true }).click();
    await expect(page.getByText("No outreach drafts ready.")).toBeVisible();
    await expect(page.getByRole("region", { name: "Today’s call list" })).toHaveCount(0);
    assert.deepEqual(errors, []);
  });
}

test("Home's All shows a quiet lead once while Leads keeps it on the Call list", async (t) => {
  const quietLead = {
    subject_type: "lead",
    subject_id: id(81),
    party_id: id(80),
    name: "Example Call Target",
    contact: null,
    owner: "joe",
    last_contact_on: "2026-09-14",
    last_contact_kind: "call",
    last_contact_summary: "Talked through a second location",
    days_overdue: 30,
    due_on: "2026-06-23",
    open_url: `/leads?lead=${id(81)}`,
  };
  const home = { ...emptyHome, quiet_follow_ups: [quietLead] };
  const page = await openHome(t, 1440, 900, [], [], home, {
    configure: async (page) => {
      await page.route("**/api/engine/leads/call-list", (route) => route.fulfill({ json: callList }));
    },
  });
  await expect(page.getByRole("button", { name: "All 2", exact: true })).toBeVisible();
  await expect(page.locator(".home-docs-read")).toContainText("2 moves.");
  await expect(page).toHaveTitle("(2) Home · DoctorCRE");
  const allList = page.getByRole("region", { name: "Today’s call list" });
  await expect(allList.getByRole("listitem")).toHaveCount(1);
  await expect(allList.getByRole("link", { name: "Example Call Target", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Leads 2", exact: true }).click();
  await expect(page.getByRole("region", { name: "Today’s call list" }).getByRole("listitem")).toHaveCount(2);
});

for (const width of [1440, 728, 390]) {
  for (const theme of ["light", "dark"] as const) {
    test(`S06 Home All counts the same warm reply party once at ${width}px ${theme}`, async (t) => {
      await using cleanup = new AsyncDisposableStack();
      const [lead, other] = callList.items;
      assert.ok(lead && other);
      const reply = recordInsightExamples.warm_reply;
      const home = {
        ...emptyHome,
        warm_replies: [
          {
            enrollment_id: reply.source_id,
            party_id: lead.party_id,
            name: lead.name,
            practice_name: lead.practice_name,
            replied_at: reply.event_date,
            sequence_name: reply.evidence.sequence_name,
            touch: reply.evidence.last_sent_step,
            open_url: `/leads/${lead.party_id}`,
          },
        ],
      };
      const items = [
        { ...lead, insight: reply },
        ...Array.from({ length: 11 }, (_, n) => ({
          ...other,
          name: `Example other lead ${n}`,
          lead_id: id(100 + n),
          party_id: id(200 + n),
          href: `/leads?view=calls&lead=${id(100 + n)}`,
        })),
      ];
      const page = await openHome(t, width, width === 390 ? 844 : 900, [], [], home, {
        now: "2026-12-28T18:00:00Z",
        theme,
        configure: async (page) => {
          cleanup.defer(() => page.close());
          await quietLiveSocket(page);
          await page.route("**/api/engine/leads/call-list", (route) => route.fulfill({ json: { ...callList, items } }));
        },
      });
      const calls = page.getByRole("region", { name: "Today’s call list" });
      const warm = page.locator(".home-move-row").filter({ hasText: lead.name });
      await expect(warm).toHaveCount(1);
      await expect(calls).toBeVisible();
      await animationsSettled(page);
      assert.equal(await calls.getByRole("link", { name: lead.name, exact: true }).count(), 0);
      await expect(calls.getByRole("listitem")).toHaveCount(9);
      await expect(page.getByRole("button", { name: "All 10", exact: true })).toBeVisible();
      await expect(page.locator("[data-home-count]").first()).toHaveText("10");
      await expect(page).toHaveTitle("(10) Home · DoctorCRE");
      await expect(page.locator(".home-docs-read")).toContainText("10 moves.");
      await page.getByRole("button", { name: "Leads 10", exact: true }).click();
      await expect(calls.getByRole("listitem")).toHaveCount(10);
      await expect(calls.getByRole("link", { name: lead.name, exact: true })).toHaveCount(1);
      await expect(calls).toContainText(reply.headline);
    });
  }
}
