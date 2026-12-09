import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { expect } from "@playwright/test";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.mjs";
import { startWorkerFixture } from "../scripts/fixture-http.mjs";
import worker from "../src/worker.js";
import { chromium } from "./browser-harness.mjs";

const shots = "out/test-artifacts/deal-command-center";
await mkdir(shots, { recursive: true });
const today = "2026-12-07";
const session = { actor: { slug: "joe" }, csrf_token: "synthetic-csrf" };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const siteDeal = id(0xd400);
const diligenceDeal = id(0xd401);
const bareDeal = id(0xd402);
const todoDeal = id(0xd403);
const workflowDeal = id(0xd404);
const stepId = id(0xa400);

const todo = (key: string, phase: string, label: string, state: "finished" | "current" | "expected", n: number) =>
  state === "finished"
    ? { kind: "todo", id: key, phase, label, typical_days: 3, state, from_on: `2026-11-0${n}`, to_on: `2026-11-1${n}` }
    : state === "current"
      ? {
          kind: "todo",
          id: key,
          phase,
          label,
          typical_days: 3,
          state,
          from_on: "2026-12-01",
          expected_to_on: "2026-12-09",
          day: 7,
        }
      : {
          kind: "todo",
          id: key,
          phase,
          label,
          typical_days: 3,
          state,
          expected_from_on: "2026-12-10",
          expected_to_on: `2026-12-1${n}`,
        };

/** A phase's to-dos: the first `done` finished, the next one current, the rest expected. */
const phaseTodos = (phase: string, labels: string[], done: number) =>
  labels.map((label, n) =>
    todo(`${phase}_${n}`, phase, label, n < done ? "finished" : n === done ? "current" : "expected", n),
  );

const siteLabels = [
  "Example requirements review",
  "Example market survey",
  "Example tour route",
  "Example tour day",
  "Example shortlist",
  "Example floor plan review",
  "Example parking count",
  "Example signage check",
];
const diligenceLabels = [
  "Example title review",
  "Example survey order",
  "Example zoning letter",
  "Example environmental report",
  "Example inspection",
  "Example estoppel",
  "Example insurance quote",
  "Example lender package",
  "Example utility check",
  "Example final walk",
];

function detail(dealId: string, phase: "site_selection" | "due_diligence") {
  const dense = phase === "site_selection" ? phaseTodos(phase, siteLabels, 3) : phaseTodos(phase, diligenceLabels, 6);
  return {
    id: dealId,
    deal_id: dealId,
    name: phase === "site_selection" ? "Example Cedar Dental Relocation" : "Example Maple Practice Purchase",
    client_name: "Example Cedar Dental",
    client_id: id(0xc400),
    phase,
    owner: "joe",
    seen: 4,
    kind: "lease",
    market: "Example City",
    client_portal_url: null,
    next_deal_saves: true,
    next_actions: [
      {
        id: stepId,
        owner: "joe",
        description: "Call the example landlord about the counter",
        display_title: "Review the example landlord counter",
        display_instruction: "Hold the example rent and trade a free month for more build-out.",
        due_on: "2026-12-09",
        status: "open",
        change_id: 3,
        set_by: "Joe",
        set_at: "2026-11-20T15:00:00Z",
      },
    ],
    plan: {
      phases: [
        { phase: "research", from_on: "2026-10-01", to_on: "2026-10-20", expected_from_on: null, expected_to_on: null },
        {
          phase: "site_selection",
          from_on: "2026-10-20",
          to_on: phase === "site_selection" ? null : "2026-11-10",
          expected_from_on: null,
          expected_to_on: null,
        },
      ],
      rows: [
        ...phaseTodos("research", ["Example kickoff call", "Example budget"], 2),
        ...dense,
        ...(phase === "due_diligence" ? phaseTodos("negotiation", ["Example LOI", "Example counter"], 2) : []),
        ...phaseTodos("closing", ["Example keys", "Example move-in"], 0).map((row) => ({ ...row, state: "expected" })),
        {
          kind: "step",
          id: `step:${stepId}`,
          phase,
          owner: "joe",
          from_on: "2026-12-01",
          to_on: "2026-12-09",
          state: "open",
          done_on: null,
        },
        {
          kind: "critical_date",
          id: "critical:a",
          phase,
          label: "Example LOI expiry",
          on: "2026-12-10",
          status: "open",
          at_risk: false,
        },
        {
          kind: "critical_date",
          id: "critical:b",
          phase: null,
          label: "Example lease end",
          on: "2030-06-30",
          status: "open",
          at_risk: false,
        },
      ],
      arrows: [],
      expected_signing_on: "2027-02-15",
      stale: null,
    },
    critical_dates: [],
    vendors: [],
    email_follow_ups: [],
    proposal_ball_holders: [{ display_name: "Example Landlord" }],
    participants: [
      {
        role: "client_contact",
        name: "Example Pat Doctor",
        party_id: id(0xe401),
        phone: "555-0101",
        email: "pat@example.com",
      },
      {
        role: "landlord_rep",
        name: "Sample Avery Agent",
        party_id: id(0xe402),
        phone: "555-0102",
        email: "avery@example.com",
      },
      { role: "lender", name: "Sample Community Bank", party_id: id(0xe403), phone: "555-0103" },
      { role: "contractor", name: "Sample Builders", party_id: id(0xe404), email: "build@example.com" },
      { role: "attorney", name: "Sample Counsel", party_id: id(0xe405) },
      { role: "architect", name: "Sample Design Studio", party_id: id(0xe406) },
    ],
    correspondence: [
      {
        kind: "email",
        activity_id: id(0xe501),
        happened_at: "2026-12-04T15:00:00Z",
        sender: "avery@example.com",
        sender_name: "Sample Avery Agent",
        subject: "Example suite counter",
        summary: "The example landlord will hold rent if the build-out allowance comes down.",
      },
      { kind: "meeting", activity_id: id(0xe502), happened_at: "2026-12-02T18:00:00Z", title: "Example tour debrief" },
    ],
    thread: [
      {
        id: id(0xe503),
        kind: "note",
        text: "Example client wants six rooms.",
        actor: "joe",
        created_at: "2026-11-30T17:00:00Z",
      },
    ],
    properties: [
      { id: id(0xf401), name: "Example Plaza", address: "100 Example Way" },
      { id: id(0xf402), name: "Sample Commons", address: "200 Sample Road" },
      { id: id(0xf403), name: null, address: "300 Example Court" },
      { id: id(0xf404), name: "Sample Tower", address: "400 Sample Street" },
    ],
    offers: [
      {
        id: id(0xf501),
        property_id: id(0xf401),
        round: 2,
        status: "open",
        offered_at: "2026-12-01T15:00:00Z",
        rent_per_sf_yr: 34,
        term_months: 120,
        ti_per_sf: 55,
        free_rent_months: 3,
      },
      {
        id: id(0xf502),
        property_id: id(0xf402),
        round: 1,
        status: "countered",
        offered_at: "2026-11-25T15:00:00Z",
        rent_per_sf_yr: 31.75,
        term_months: 84,
        ti_per_sf: 45,
        free_rent_months: 2,
      },
      {
        id: id(0xf503),
        property_id: id(0xf403),
        round: 1,
        status: "rejected",
        offered_at: "2026-11-20T15:00:00Z",
        rent_per_sf_yr: 29.5,
        term_months: 120,
        ti_per_sf: 35,
        free_rent_months: 0,
      },
    ],
    documents: [],
  };
}

/** A deal led by a workflow to-do, with no partner step; `workflow` makes that to-do's card openable. */
function todoLed(dealId: string, workflow: boolean) {
  const read = detail(dealId, "due_diligence");
  return {
    ...read,
    next_actions: [],
    plan: { ...read.plan, rows: read.plan.rows.filter((row) => row.kind !== "step") },
    ...(workflow && {
      checklist: {
        schema_version: "deal-checklist.v1",
        template_state: "current",
        workflow: { state: "current" },
        phases: [
          { phase: "due_diligence", items: [{ id: "due_diligence_6", label: diligenceLabels[6], position: 1 }] },
        ],
      },
    }),
  };
}

/** A read with none of the optional fields: no plan, people, contact details, offers or summaries. */
const bare = () => ({
  id: bareDeal,
  deal_id: bareDeal,
  name: "Example Bare Deal",
  phase: "research",
  owner: "dell",
  seen: 1,
  next_deal_saves: true,
  next_actions: [],
  critical_dates: [],
  vendors: [],
  email_follow_ups: [],
  correspondence: [],
  thread: [],
  documents: [],
});

type Fixture = { page: Page; errors: string[]; writes: [string, unknown][] };
type Browser = Awaited<ReturnType<typeof chromium.launch>>;
type Screen = { width: number; height: number; theme?: "light" | "dark"; touch?: boolean };

async function openDeal(
  t: TestContext,
  browser: Browser,
  dealId: string,
  { width, height, theme = "dark", touch = false }: Screen,
): Promise<Fixture> {
  const writes: [string, unknown][] = [];
  const reads = new Map<string, () => unknown>([
    [siteDeal, () => detail(siteDeal, "site_selection")],
    [diligenceDeal, () => detail(diligenceDeal, "due_diligence")],
    [bareDeal, bare],
    [todoDeal, () => todoLed(todoDeal, false)],
    [workflowDeal, () => todoLed(workflowDeal, true)],
  ]);
  const env = {
    GIT_SHA: "0".repeat(40),
    APP_ENV: "fixture",
    ENGINE_ROUTING: { get: async () => "on" },
    PARTNER_APP: {
      async fetch(request: Request) {
        const path = new URL(request.url).pathname;
        if (path === "/auth/session") return Response.json(session);
        if (request.method === "POST") {
          const body = await request.json().catch(() => null);
          writes.push([path, body]);
          if (path === `/api/engine/next-steps/${stepId}/end`)
            return Response.json({ next_step_id: stepId, status: "done", change_id: 4 });
          return Response.json({ error: "unavailable" }, { status: 503 });
        }
        if (path === "/api/engine/doc/conversations") return Response.json({ conversations: [], next_before: null });
        if (path === `/api/engine/deals/${siteDeal}/tours`)
          return Response.json({
            tours: [],
            past_tours: [
              {
                id: id(0xf601),
                happened_at: "2026-12-03T22:30:00Z",
                properties: [{ name: "Example Plaza", address: "100 Example Way" }],
              },
            ],
          });
        if (path.endsWith("/tours")) return Response.json({ tours: [], past_tours: [] });
        if (path.endsWith("/held-invoices")) return Response.json({ invoices: [], payments: [] });
        const visits = /^\/api\/engine\/records\/deal\/([^/]+)\/visits$/.exec(path);
        if (visits)
          return Response.json({
            record_kind: "deal",
            record_id: visits[1],
            baseline: false,
            last_seen_change_id: "1",
            last_seen_at: `${today}T17:00:00Z`,
            baseline_established_at: `${today}T17:00:00Z`,
            snapshot_change_id: "1",
            snapshot_receipt: "synthetic-visit",
            unseen_count: 0,
            has_more: false,
            changed_fields: [],
            changes: [],
          });
        const read = reads.get(path.replace("/api/engine/deals/", ""));
        if (read) return Response.json(read());
        if (path === "/api/engine/deals")
          return Response.json({
            schema_version: "local-deals-board.v2",
            actor: "joe",
            deals: [...reads.values()].map((read) => read()),
          });
        return Response.json({ error: "not_found" }, { status: 404 });
      },
    },
  };
  const server = await startWorkerFixture({ assets: await appAssetSnapshot(), env });
  t.after(() => server.close());
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: theme,
    ...(touch && { isMobile: true, hasTouch: true }),
  });
  t.after(() => context.close());
  await context.addInitScript((theme) => {
    localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme }));
  }, theme);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !/Failed to load resource/.test(message.text())) errors.push(message.text());
  });
  await page.clock.setFixedTime(new Date(`${today}T17:00:00Z`));
  await page.route(/\/(mcp|api\/engine\/.*)$/, async (route) => {
    const request = route.request();
    const body = request.postData();
    const reply = await worker.fetch(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        ...(body === null ? {} : { body }),
      }),
      env,
    );
    await route.fulfill({
      status: reply.status,
      headers: Object.fromEntries(reply.headers),
      body: Buffer.from(await reply.arrayBuffer()),
    });
  });
  await page.goto(`${server.origin}/deals?mode=live&deal=${dealId}`);
  await page.getByRole("region", { name: "Deal plan" }).waitFor();
  await page.waitForLoadState("networkidle");
  return { page, errors, writes };
}

/** Scroll the page or Command Center would need: page, main pane and each column, in px.
 *  A laptop shorter than 1440x900 may scroll a column inside itself, never the page. */
const overflow = (page: Page, { columns: withColumns = true } = {}) =>
  page.evaluate((withColumns) => {
    const main = document.querySelector(".app-layout-main");
    const root = document.documentElement;
    const columns = withColumns ? [...document.querySelectorAll(".dcc-col")] : [];
    return {
      vertical: Math.max(
        root.scrollHeight - root.clientHeight,
        main ? main.scrollHeight - main.clientHeight : 0,
        ...columns.map((column) => column.scrollHeight - column.clientHeight),
      ),
      horizontal: Math.max(
        root.scrollWidth - root.clientWidth,
        main ? main.scrollWidth - main.clientWidth : 0,
        ...columns.map((column) => column.scrollWidth - column.clientWidth),
      ),
    };
  }, withColumns);

test("the Command Center fits a computer screen with no scroll on every phase", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
  ] as const)
    for (const theme of ["dark", "light"] as const)
      for (const [dealId, name] of [
        [siteDeal, "site"],
        [diligenceDeal, "diligence"],
      ] as const)
        await t.test(`${width}x${height} ${theme} ${name}`, async (t) => {
          const { page, errors } = await openDeal(t, browser, dealId, { width, height, theme });
          assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
          await page.screenshot({ path: `${shots}/${name}-${width}-${theme}.png` });
          const tabs = page.getByRole("tablist", { name: "Phases" }).getByRole("tab");
          assert.equal(await tabs.count(), 6);
          for (let n = 0; n < 6; n += 1) {
            await tabs.nth(n).click();
            assert.deepEqual(
              await overflow(page, { columns: height >= 900 }),
              { vertical: 0, horizontal: 0 },
              `phase ${n + 1} fits`,
            );
          }
          assert.deepEqual(errors, []);
        });
});

test("the deal header's tabs, facts and signing date never overlap, with all six tabs or empty Tours and Documents folded", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
  ] as const)
    for (const [dealId, name] of [
      [siteDeal, "site"],
      [bareDeal, "bare"],
    ] as const)
      await t.test(`${width}x${height} ${name}`, async (t) => {
        const { page } = await openDeal(t, browser, dealId, { width, height });
        const tabs = page.getByRole("tablist", { name: "Deal workspace tabs" }).getByRole("tab");
        if (dealId === siteDeal) {
          await expect(page.getByRole("tab", { name: "Tours", exact: true })).toBeVisible();
          await expect(tabs).toHaveText(["Overview", "Plan", "Activity", "Tours", "Documents", "Client portal"]);
        } else {
          await expect(page.getByRole("tab", { name: "Tours", exact: true })).toBeHidden();
          await expect(page.getByRole("button", { name: "Plan a tour" })).toBeVisible();
        }
        const overlap = await page.evaluate(() => {
          const boxes = [
            ...document.querySelectorAll(
              "#workspaceTabs > :not([hidden]), .workspace-facts > div, #workspaceSigning > *",
            ),
          ].map((node) => ({ text: node.textContent?.trim().slice(0, 24), box: node.getBoundingClientRect() }));
          const pairs: string[] = [];
          for (const [index, a] of boxes.entries())
            for (const b of boxes.slice(index + 1)) {
              const across = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
              const down = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
              if (across > 0 && down > 0) pairs.push(`${a.text} × ${b.text}: ${Math.round(Math.min(across, down))}px`);
            }
          return pairs;
        });
        assert.deepEqual(overlap, []);
        assert.deepEqual(await overflow(page, { columns: height >= 900 }), { vertical: 0, horizontal: 0 });
      });
});

test("on a phone the Command Center stacks in one column with no sideways scroll", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const theme of ["dark", "light"] as const)
    await t.test(theme, async (t) => {
      const { page, errors } = await openDeal(t, browser, diligenceDeal, {
        width: 390,
        height: 844,
        theme,
        touch: true,
      });
      const [plan, rail] = await Promise.all([
        page.getByRole("region", { name: "Deal plan" }).boundingBox(),
        page.getByRole("complementary", { name: "Deal context" }).boundingBox(),
      ]);
      assert.ok(plan && rail);
      assert.ok(rail.y >= plan.y + plan.height - 1, "the context follows the plan");
      assert.equal((await overflow(page)).horizontal, 0);
      await page.screenshot({ path: `${shots}/phone-${theme}.png`, fullPage: true });
      assert.deepEqual(errors, []);
    });
});

test("a read without plan, people or offers still shows a calm Command Center", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, errors } = await openDeal(t, browser, bareDeal, { width: 1280, height: 800 });
  await expect(page.getByText("No contacts recorded on this deal.")).toBeVisible();
  await expect(page.getByText("No properties on this deal yet.")).toBeVisible();
  await expect(page.getByText("No emails, calls or notes yet.")).toBeVisible();
  assert.deepEqual(await overflow(page), { vertical: 0, horizontal: 0 });
  assert.deepEqual(errors, []);
});

test("the Command Center's actions reach the deal's real handlers", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, writes, errors } = await openDeal(t, browser, siteDeal, { width: 1440, height: 900 });
  const plan = page.getByRole("region", { name: "Deal plan" });

  await t.test("Mark done ends the open step and reads the deal again", async () => {
    await plan.getByRole("button", { name: "Mark done" }).click();
    await expect(page.locator("#detailStepStatus")).toHaveText("Step marked done.");
    assert.deepEqual(writes.at(-1)?.[0], `/api/engine/next-steps/${stepId}/end`);
    assert.partialDeepStrictEqual(writes.at(-1)?.[1], { resolution: "done", base_version: 3 });
  });

  await t.test("Edit opens the deal's details with its critical dates", async () => {
    await page.getByRole("button", { name: "Edit details" }).click();
    const dialog = page.getByRole("dialog", { name: "Deal details" });
    await expect(dialog.getByRole("region", { name: "Critical dates" })).toBeVisible();
    await expect(dialog.getByLabel("Owner")).toHaveValue("joe");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toBeHidden();
  });

  await t.test("Log update and Add note open the note box", async () => {
    for (const name of ["Log update", "Add note"]) {
      await page.getByRole("button", { name, exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Log update" });
      await expect(dialog.getByRole("textbox", { name: "Deal note" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
  });

  await t.test("Park deal opens the park dialog", async () => {
    await page.getByRole("button", { name: "Park deal" }).click();
    const dialog = page.getByRole("dialog", { name: "Park deal" });
    await expect(dialog.getByLabel("Park reason")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
  });

  await t.test("Review calls opens the full-screen call review", async () => {
    await page.getByRole("button", { name: "Review calls" }).click();
    await expect(page.locator("#callReviewDialog")).toHaveJSProperty("open", true);
    await page.locator("#callReviewClose").click();
  });

  await t.test("All activity and Compare LOIs open their tabs", async () => {
    await page.getByRole("button", { name: "All activity" }).click();
    await expect(page.getByRole("tab", { name: "Activity" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Overview" }).click();
    await plan.getByRole("button", { name: "Compare LOIs" }).click();
    await expect(page.getByRole("tab", { name: "Documents" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Overview" }).click();
  });

  await t.test("an Ask Doc chip types its request under the deal and sends nothing", async () => {
    const posts = writes.length;
    await page.getByRole("button", { name: "Call prep" }).click();
    await page.waitForURL(`**/doc-chats?deal=${siteDeal}*`);
    await expect(page.getByLabel("Question for Doc")).toHaveValue("Prep me for my next call on this deal.");
    assert.equal(writes.length, posts, "nothing is sent until Enter");
  });
  assert.deepEqual(errors, []);
});

test("Mark done on a workflow to-do opens its card, or Plan when the workflow is not current", async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await t.test("workflow to-do", async (t) => {
    const { page, writes } = await openDeal(t, browser, workflowDeal, { width: 1440, height: 900 });
    const posts = writes.length;
    await page.getByRole("region", { name: "Deal plan" }).getByRole("button", { name: "Mark done" }).click();
    await expect(page.locator("dialog.workflow-card")).toHaveJSProperty("open", true);
    assert.equal(writes.length, posts, "the card asks before anything saves");
  });
  await t.test("no current workflow", async (t) => {
    const { page } = await openDeal(t, browser, todoDeal, { width: 1440, height: 900 });
    await page.getByRole("region", { name: "Deal plan" }).getByRole("button", { name: "Mark done" }).click();
    await expect(page.getByRole("tab", { name: "Plan" })).toHaveAttribute("aria-selected", "true");
  });
});
