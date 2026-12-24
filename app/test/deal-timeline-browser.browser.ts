import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import test from "node:test";
import { required } from "./test-values.ts";

const { dealHref }: { dealHref(id: string): string } = moduleExports<{ dealHref(id: string): string }>(
  await import(import.meta.resolve("../src/ui/js/home-dashboard-model.ts")),
  { dealHref: "function" },
);

import type { TestContext } from "node:test";
import type { Locator, Page } from "playwright";
import { decideDealDate } from "../src/engine-wire.ts";
import { chromium } from "./browser-harness.ts";
import { componentDocument } from "./component-document.ts";
import { moduleExports } from "./test-values.ts";

async function renderedText(locator: Locator): Promise<string> {
  await locator.waitFor({ state: "attached" });
  const texts = await locator.allInnerTexts();
  const [text] = texts;
  if (texts.length !== 1 || text === undefined) throw Error("Expected one element for rendered text");
  return text;
}

const {
  waitForAsync,
}: {
  waitForAsync<T>(page: Page, predicate: (arg: T) => boolean | Promise<boolean>, arg?: T): Promise<void>;
} = await import(new URL("./browser-harness.ts", import.meta.url).href);

function toneOf(tones: object, name: string): unknown {
  return Object.entries(tones).find(([key]) => key === name)?.[1];
}

type PlanRow = { id?: string; [key: string]: unknown };
type Plan = { rows: PlanRow[]; arrows: { to?: string; [key: string]: unknown }[]; [key: string]: unknown };

type Detail = {
  plan?: unknown;
  deal: Record<string, unknown>;
  critical_dates: { kind?: string; [key: string]: unknown }[];
  [key: string]: unknown;
};
type PipelineState = {
  deals: Map<string, unknown>;
  view: string;
  nextDealSaves: unknown;
  client: {
    getDeal: (...args: string[]) => Promise<Detail>;
    getBoard: (...args: unknown[]) => Promise<Record<string, unknown>>;
  };
};
declare const window: Window & {
  timelineProbe: {
    reads: number;
    fail: boolean;
    changed: boolean;
    step?: unknown;
    todoEnd?: unknown;
    moveInTarget?: unknown;
    parked?: unknown;
    hidePlan?: unknown;
    dateConfirmation?: unknown;
  };
};

const root = new URL("../", import.meta.url);
const longDealName = "Example active deal with a longer heading and the full additional name";
// A touch tablet: the iPad Mini portrait profile.
const ipad = { viewport: { width: 768, height: 1024 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
async function open(
  t: TestContext,
  {
    width = 1440,
    height = 960,
    touch,
    device,
    link = false,
    longName = false,
    reducedMotion = "no-preference",
    fixtureDelayMs = 0,
    noteOrder = false,
  }: {
    width?: number;
    height?: number;
    touch?: boolean;
    device?: boolean;
    link?: boolean;
    longName?: boolean;
    reducedMotion?: "no-preference" | "reduce";
    fixtureDelayMs?: number;
    noteOrder?: boolean;
  } = {},
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    ...(device
      ? ipad
      : { viewport: { width, height }, ...(touch === undefined ? {} : { hasTouch: touch, isMobile: touch }) }),
    reducedMotion,
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.install({ time: new Date("2026-10-04T17:00:00Z") });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://localhost") return route.abort();
    if (["/api/system-work/session", "/auth/session"].includes(url.pathname))
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ actor: { slug: "joe" }, csrf_token: "synthetic-only" }),
      });
    if (url.pathname.startsWith("/api/") || url.pathname === "/app-release")
      return route.fulfill({ contentType: "application/json", body: "{}" });
    if (url.pathname === "/data/board-seed.json" && fixtureDelayMs)
      await new Promise((resolve) => setTimeout(resolve, fixtureDelayMs));
    if (url.pathname === "/data/board-seed.json" && longName) {
      const seed = JSON.parse(await readFile(new URL("data/board-seed.json", root), "utf8"));
      const deals: unknown = seed.deals;
      if (!Array.isArray(deals)) throw new Error("seed deals missing");
      const named = required(
        deals.find((deal: unknown) => typeof deal === "object" && deal !== null && "id" in deal && deal.id === "d14"),
      );
      if (typeof named !== "object" || named === null) throw new Error("d14 missing");
      Object.assign(named, { name: longDealName });
      return route.fulfill({ json: seed });
    }
    const file = url.pathname === "/deals" ? "pipeline.html" : url.pathname.slice(1);
    try {
      return route.fulfill({
        body: await readFile(new URL(file, root)),
        contentType: /\.m?js$/.test(file)
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : file.endsWith(".json")
              ? "application/json"
              : "text/html",
      });
    } catch {
      return route.fulfill({ status: 404, body: "" });
    }
  });
  await page.goto("http://localhost/deals");
  await waitForAsync(page, async () => {
    const { state }: { state: PipelineState } = await import(String("/js/ui-pipeline.generated.js"));
    return state.deals.size > 0;
  });
  await page.evaluate(async (noteOrder) => {
    const { state }: { state: PipelineState } = await import(String("/js/ui-pipeline.generated.js"));
    const get = state.client.getDeal;
    window.timelineProbe = { reads: 0, fail: false, changed: false };
    state.client.getDeal = async (...args: string[]) => {
      window.timelineProbe.reads++;
      if (window.timelineProbe.fail) throw new Error("Synthetic unavailable");
      const detail = await get(...args);
      if (args[0] !== "d14") return detail;
      if (noteOrder)
        return {
          ...detail,
          activities: [],
          thread: [
            { id: "undated", kind: "note", actor: "joe", text: "Synthetic undated update" },
            {
              id: "earlier",
              kind: "note",
              actor: "dell",
              at: "2026-10-01T12:00:00.000001Z",
              text: "Synthetic earlier update",
            },
            {
              id: "latest",
              kind: "note",
              actor: "joe",
              at: "2026-10-01T07:00:00.000002-05:00",
              text: "Synthetic latest update. Landlord accepted the revised terms.",
            },
          ],
        };
      return {
        ...detail,
        deal: { ...detail.deal, phase: "Legal", phase_started_on: { research: "2026-09-20", legal: "2026-10-03" } },
        lease: {
          id: "demo-lease",
          status: "current",
          commencement_on: "2026-11-01",
          expiration_on: "2031-10-31",
          source: "Demo abstract",
          evidence_ref: "Demo clause 3",
        },
        history: [
          { id: "p1", field: "phase", new_value: "research", recorded_at: "2026-09-20T12:00:00Z" },
          { id: "p2", field: "phase", new_value: "legal", recorded_at: "2026-10-03T12:00:00Z" },
        ],
        critical_dates: [
          ...detail.critical_dates.filter((d) => d.kind),
          {
            id: "loi",
            kind: "loi_expiry",
            due_on: window.timelineProbe.changed ? "2026-10-09" : "2026-10-05",
            source: "Demo contract",
            note: "Demo LOI clause 2",
          },
        ],
        activities: [
          {
            id: "mail",
            kind: "email",
            summary: window.timelineProbe.changed
              ? "Demo updated allowance received"
              : "Demo revised allowance received",
            detail: `Original synthetic email. ${"Clause text. ".repeat(30)}`,
            occurred_at: "2026-10-02T12:00:00Z",
          },
          {
            id: "call",
            kind: "call",
            summary: "Demo lease terms discussed",
            detail: "Original synthetic call entry",
            occurred_at: "2026-10-01T12:00:00Z",
          },
          {
            id: "calendar",
            kind: "meeting",
            summary: "Demo premises appointment",
            detail: "Original synthetic calendar entry",
            source: "Demo calendar",
            occurred_at: "2026-10-03T12:00:00Z",
          },
          {
            id: "old",
            kind: "note",
            summary: "Demo historic entry",
            detail: "Original old entry",
            occurred_at: "2020-01-01T12:00:00Z",
          },
        ],
        documents: [
          {
            id: "doc",
            prepared_at: "2026-10-03T12:00:00Z",
            note: `Demo revised lease entry. ${"Original document entry. ".repeat(20)}`,
          },
        ],
      };
    };
  }, noteOrder);
  if (link) {
    // Follow the same exact href the Home flags and shared sidebar use.
    await page.evaluate((href) => {
      const a = document.createElement("a");
      a.href = href;
      a.id = "homeDealFlag";
      a.textContent = "Demo deal";
      document.body.append(a);
    }, dealHref("d14"));
    // Navigation is checked in a second page below; keep this instrumented client.
    assert.equal(await page.locator("#homeDealFlag").getAttribute("href"), "/deals?deal=d14");
  }
  await page.locator('.kanban-card[data-id="d14"] .card-open').click();
  await page.locator("#detailUpdateForm").waitFor();
  return { page, errors };
}

for (const width of [320, 390, 1280])
  for (const theme of ["light", "dark"])
    test(`unified phase timeline and full-width updates at ${width} ${theme}`, async (t) => {
      const { page, errors } = await open(t, { width, reducedMotion: "reduce" });
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
      assert.equal(await page.locator(".phase-rail").count(), 1);
      assert.equal(await page.locator(".timeline-chart").count(), 0);
      assert.equal(await required(page.locator(".phase-rail [aria-current] time").textContent()), "Oct 3, 2026");
      assert.equal(await page.locator('.deal-note[data-id="mail"]').count(), 1);
      await page.locator(".updates-history > summary").click();
      await page.locator('.deal-note[data-id="mail"] summary').click();
      assert.match(
        required(await page.locator('.deal-note[data-id="mail"] .note-original').textContent()),
        /Original synthetic email/,
      );
      assert.equal(await page.locator("#recordPanel").evaluate((e) => e.scrollWidth <= e.clientWidth), true);
      assert.deepEqual(errors, []);
    });
test("refresh preserves expanded updates, focus, dates and draft through an outage", async (t) => {
  const { page, errors } = await open(t);
  await page.locator(".updates-history > summary").click();
  const summary = page.locator('.deal-note[data-id="mail"] summary');
  await summary.click();
  await summary.focus();
  await page.evaluate(() => (window.timelineProbe.changed = true));
  await page.clock.fastForward(61_000);
  await page.waitForFunction(() =>
    ((value) => {
      if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
      return value;
    })(document.querySelector(".deal-updates")).textContent.includes("Demo updated allowance received"),
  );
  assert.equal(
    await page.locator('.deal-note[data-id="mail"] details').evaluate((e) => e instanceof HTMLDetailsElement && e.open),
    true,
  );
  assert.equal(await summary.evaluate((e) => document.activeElement === e), true);
  await page.locator("#dealUpdate").fill("Demo unsaved update");
  await page.evaluate(() => (window.timelineProbe.fail = true));
  await page.clock.fastForward(61_000);
  await page.getByText("Updates temporarily unavailable", { exact: true }).waitFor();
  assert.equal(await page.locator("#dealUpdate").inputValue(), "Demo unsaved update");
  await page.evaluate(() => (window.timelineProbe.fail = false));
  await page.clock.fastForward(61_000);
  await page.waitForFunction(
    () =>
      !((value) => {
        if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
        return value;
      })(document.querySelector("#detailReadStatus")).textContent,
  );
  assert.deepEqual(errors, []);
});

test("W9 board/list use the same addressable popup and Home href opens it directly", async (t) => {
  const { page, errors } = await open(t, { link: true });
  assert.equal(new URL(page.url()).searchParams.get("deal"), "d14");
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  assert.equal(new URL(page.url()).searchParams.has("deal"), false);
  await page.locator('#dealView [data-view="list"]').click();
  await page.locator('.deal-row[data-id="d14"] .card-open').click();
  assert.equal(await page.locator("#recordPanel").evaluate((e) => !(e instanceof HTMLElement && e.hidden)), true);
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  await page.locator("#homeDealFlag").click();
  await page.locator("#recordPanel:not([hidden]) #detailUpdateForm").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("deal"), "d14");
  assert.equal(await page.locator("#recordPanel:not([hidden])").count(), 1);
  assert.deepEqual(errors, []);
});

for (const theme of ["light", "dark"])
  test(`phone phase labels are legible along a dated rail in ${theme}`, async (t) => {
    const { page, errors } = await open(t, { width: 390, reducedMotion: "reduce" });
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
    await page.getByRole("button", { name: "All activity", exact: true }).click();
    const labels = await page.locator(".phase-rail li").evaluateAll((items) =>
      items.map((item) => {
        const labels = [...item.querySelectorAll("span,abbr")].filter((n) => {
          const r = n.getBoundingClientRect(),
            s = getComputedStyle(n);
          return (
            s.display !== "none" &&
            s.clipPath === "none" &&
            r.width >= 16 &&
            r.height >= 12 &&
            parseFloat(s.fontSize) >= 12
          );
        });
        return { top: item.getBoundingClientRect().top, labels: labels.map((n) => n.textContent) };
      }),
    );
    assert.equal(labels.length, 8);
    assert.ok(
      labels.every((p) => p.labels.length > 0),
      JSON.stringify(labels),
    );
    assert.equal(new Set(labels.map((p) => p.top)).size, 2, "dates stay visible in two rows");
    assert.equal(await page.locator("#recordPanel").evaluate((n) => n.scrollWidth <= n.clientWidth), true);
    assert.deepEqual(errors, []);
  });

for (const width of [1440, 390])
  for (const theme of ["light", "dark"])
    test(`newest update preview and recorded history at ${width} ${theme}`, async (t) => {
      const { page, errors } = await open(t, { width, noteOrder: true, reducedMotion: "reduce" });
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
      assert.match(
        required(await page.locator(".updates-history > summary").textContent()),
        /3 updates.*Oct 1, 2026.*Synthetic latest update/,
      );
      assert.equal(await page.locator(".updates-overview").count(), 0);
      assert.equal(
        await page.locator(".updates-history").evaluate((e) => e instanceof HTMLDetailsElement && e.open),
        false,
      );
      await mkdir("out/test-artifacts/newest-updates", { recursive: true });
      await page.locator(".deal-updates").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `out/test-artifacts/newest-updates/preview-${width}-${theme}.png` });
      await page.locator(".updates-history > summary").click();
      assert.deepEqual(await page.locator(".deal-note").evaluateAll((rows) => rows.map((row) => row.dataset.id)), [
        "latest",
        "earlier",
        "undated",
      ]);
      assert.equal(
        await required(page.locator(".deal-note").last().locator("time").textContent()),
        "Date not recorded",
      );
      assert.equal(await page.locator("#recordPanel").evaluate((node) => node.scrollWidth <= node.clientWidth), true);
      await page
        .locator(".deal-updates")
        .screenshot({ path: `out/test-artifacts/newest-updates/history-${width}-${theme}.png` });
      assert.deepEqual(errors, []);
    });

test("update form offers the current next action and date at phone width", async (t) => {
  const { page } = await open(t, { width: 390 });
  const deal = await page.evaluate(async () => {
    const { state }: { state: PipelineState } = await import(String("/js/ui-pipeline.generated.js"));
    return (await state.client.getDeal("d14")).deal;
  });
  const form = page.locator("#detailUpdateForm");
  const editor = form.getByText("Change next step", { exact: true });
  assert.equal(await form.getByLabel("Next step").isVisible(), false);
  await form.getByLabel("Update").focus();
  await page.keyboard.press("Tab");
  assert.equal(await editor.evaluate((e) => e === document.activeElement), true);
  await page.keyboard.press("Enter");
  assert.equal(
    await form.getByLabel("Next step").inputValue(),
    typeof deal.next_step === "object"
      ? (typeof deal.next_step === "object" && deal.next_step !== null && "text" in deal.next_step
          ? deal.next_step.text
          : "") || ""
      : deal.next_step || "",
  );
  assert.equal(await form.getByLabel("Next date").inputValue(), deal.next_date || "");
  for (const field of [
    form.getByLabel("Update"),
    editor,
    form.getByLabel("Next step"),
    form.getByLabel("Next date"),
    form.getByRole("button", { name: "Add update" }),
  ]) {
    assert.ok(required(await field.boundingBox()).height >= 44);
  }
  assert.equal(await page.locator("#recordPanel").evaluate((e) => e.scrollWidth <= e.clientWidth), true);
  const quickDates = form.getByRole("group", { name: "Quick dates", exact: true });
  const tabOrder = [
    form.getByLabel("Next step"),
    ...["Today", "Tomorrow", "Next Monday", "In 2 weeks", "End of month"].map((name) =>
      quickDates.getByRole("button", { name, exact: true }),
    ),
    form.getByLabel("Next date"),
    form.getByLabel("Choose a date", { exact: true }),
    form.getByRole("button", { name: "Add update", exact: true }),
  ];
  for (const control of tabOrder) {
    await page.keyboard.press("Tab");
    assert.equal(await control.evaluate((e) => e === document.activeElement), true);
  }
});

for (const timezoneId of ["UTC", "America/Chicago", "America/Los_Angeles", "Asia/Tokyo"])
  test(`Central deadline browser boundaries in ${timezoneId}`, async (t) => {
    const { ownedFixtureServer: fixtureServer } = await import("./fixture-probe.ts");
    const { exercise } = await import("../scripts/prove-deal-deadline-central-day.ts");
    const fixture = await fixtureServer();
    t.after(() => fixture.close());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ timezoneId });
    await page.clock.setFixedTime(new Date("2026-11-06T02:00:00Z"));
    await componentDocument(page, fixture.origin, { owner: "deadline date boundaries" });
    const assertions = await exercise(page, `${fixture.origin}/js/ui-deal-timeline.generated.js`);
    assert.equal(assertions.length, 83);
    assert.ok(assertions.every((result) => result.passed));
  });

const planPhase = {
  phase: "legal",
  from_on: "2026-10-03",
  to_on: null,
  expected_from_on: null,
  expected_to_on: "2026-11-05",
};
const planRows: PlanRow[] = [
  {
    id: "review",
    kind: "todo",
    phase: "legal",
    label: "Review the lease",
    state: "current",
    day: 2,
    typical_days: 7,
    from_on: "2026-10-03",
    expected_to_on: "2026-10-10",
  },
  {
    id: "sign",
    kind: "todo",
    phase: "legal",
    label: "Sign the lease",
    state: "expected",
    typical_days: 7,
    expected_from_on: "2026-10-10",
    expected_to_on: "2026-10-17",
  },
  {
    id: "step:sample",
    kind: "step",
    phase: "legal",
    owner: "dell",
    state: "open",
    from_on: "2026-10-04",
    to_on: "2026-10-07",
    done_on: null,
    label: "Call about the lease",
    change_id: 12,
  },
];
const plan = {
  phases: [planPhase],
  rows: planRows,
  arrows: [{ from: "review", to: "sign", at_risk: false }],
  expected_signing_on: "2026-10-17",
  stale: null,
  own_dates: {},
  base_version: 0,
};
async function providePlan(
  page: Page,
  plan: Plan,
  {
    canSave = false,
    dealFields = {},
  }: { canSave?: boolean; dealFields?: Record<string, unknown>; zoom?: "Day" | "Week" | "Month" } = {},
) {
  await page.evaluate(
    async ({ plan, canSave, dealFields }) => {
      const { state }: { state: PipelineState } = await import(String("/js/ui-pipeline.generated.js"));
      const get = state.client.getDeal.bind(state.client);
      state.nextDealSaves = canSave;
      state.client.getDeal = async (...args: string[]) => {
        const step = window.timelineProbe.step;
        const todoEnd = window.timelineProbe.todoEnd;
        const rows = plan.rows.map((row) =>
          row.id === "step:sample" && step
            ? {
                ...row,
                to_on: "due_on" in Object(step) ? Object(step).due_on : undefined,
                change_id: "change_id" in Object(step) ? Object(step).change_id : undefined,
              }
            : row.id === "sign" && todoEnd
              ? { ...row, expected_to_on: todoEnd }
              : row,
        );
        const arrows = plan.arrows.map((arrow) =>
          arrow.to === "deadline" && todoEnd ? { ...arrow, at_risk: false } : arrow,
        );
        const updated = todoEnd ? rows.map((row) => (row.id === "deadline" ? { ...row, at_risk: false } : row)) : rows;
        const detail = await get(...args);
        return {
          ...detail,
          deal: { ...detail.deal, ...dealFields },
          plan: { ...plan, rows: updated, arrows },
          next_actions: [
            {
              id: "sample",
              description: "Call about the lease",
              change_id: ("change_id" in Object(step) ? Object(step).change_id : undefined) ?? 12,
            },
          ],
        };
      };
    },
    { plan, canSave, dealFields },
  );
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  await page.locator('.kanban-card[data-id="d14"] .card-open').click();
}
// Date grips show at Day and Week; beside the sidebar the chart may open at Month.
async function showPlan(
  page: Page,
  options: { canSave?: boolean; dealFields?: Record<string, unknown>; zoom?: "Day" | "Week" | "Month" } = {},
) {
  await providePlan(page, plan, options);
  await page.getByRole("button", { name: "Signing expected Oct 17" }).click({ timeout: 3000 });
  const tab = page.getByRole("tabpanel", { name: "Plan" });
  if (options.zoom) {
    await tab.getByRole("button", { name: options.zoom, exact: true }).click();
    // The new scale re-centers the chart a frame later; measure after it lands.
    await tab.locator(`.timeline[data-day-width="${{ Day: 28, Week: 12, Month: 4 }[options.zoom]}"]`).waitFor();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }
  return tab;
}

for (const dealFields of [{ outcome: "lost" }, { closed_on: "2026-10-03" }, { invoiced_on: "2026-10-03" }]) {
  test(`the workspace keeps Move-in read-only when ${Object.keys(dealFields)[0]} ends a deal outside Closed`, async (t) => {
    const { page } = await open(t, { width: 390, height: 844 });
    const moveIn = {
      id: "move_in",
      kind: "todo",
      phase: "closing",
      label: "Move-in",
      state: "undated",
      typical_days: null,
    };
    const closing = { phase: "closing", from_on: null, to_on: null, expected_from_on: null, expected_to_on: null };
    await providePlan(
      page,
      {
        ...plan,
        rows: [moveIn],
        phases: [planPhase, closing],
        arrows: [],
        expected_signing_on: null,
        forecast_gap: null,
      },
      { canSave: true, dealFields },
    );
    await page.getByRole("tab", { name: "Plan", exact: true }).click();
    const tab = page.getByRole("tabpanel", { name: "Plan" });
    await tab.getByRole("button", { name: "Move-in", exact: true }).click();
    const detail = tab.getByRole("region", { name: "Move-in" });
    await detail.waitFor();
    assert.equal(await detail.getByRole("button", { name: "Set your own date" }).count(), 0);
  });
}

async function saveMoveInDate(t: TestContext) {
  const { page } = await open(t, { width: 390, height: 844 });
  const writes: Record<string, unknown>[] = [];
  const path = "**/api/engine/deals/d14/plan-dates";
  await page.route(path, async (route) => {
    const { todo, target_on, base_version } = route.request().postDataJSON();
    writes.push({ todo, target_on, base_version });
    await page.evaluate((target) => (window.timelineProbe.moveInTarget = target), target_on);
    await route.fulfill({ json: { base_version: writes.length + 1 } });
  });
  await providePlan(
    page,
    {
      ...plan,
      rows: [{ id: "move_in", kind: "todo", phase: "closing", label: "Move-in", state: "undated", typical_days: null }],
      phases: [{ phase: "closing", from_on: null, to_on: null, expected_from_on: null, expected_to_on: null }],
      arrows: [],
      expected_signing_on: null,
      forecast_gap: null,
      base_version: 1,
    },
    { canSave: true, dealFields: { kind: "lease", operating_state: "active" } },
  );
  await page.evaluate(async () => {
    const { state }: { state: PipelineState } = await import(String("/js/ui-pipeline.generated.js"));
    const get = state.client.getDeal;
    state.client.getDeal = async (...args: string[]) => {
      const detail = await get(...args);
      const { moveInTarget, parked } = window.timelineProbe;
      if (parked) detail.deal = { ...detail.deal, operating_state: "parked", parking_reason: "other" };
      if (window.timelineProbe.hidePlan) return { ...detail, plan: null };
      if (moveInTarget)
        detail.plan = {
          ...((detail): Plan => {
            const plan: unknown = detail.plan;
            const isPlan = (value: unknown): value is Plan =>
              typeof value === "object" && value !== null && "rows" in value && Array.isArray(value.rows);
            if (!isPlan(plan)) throw new Error("plan missing");
            return plan;
          })(detail),
          rows: ((detail): Plan => {
            const plan: unknown = detail.plan;
            const isPlan = (value: unknown): value is Plan =>
              typeof value === "object" && value !== null && "rows" in value && Array.isArray(value.rows);
            if (!isPlan(plan)) throw new Error("plan missing");
            return plan;
          })(detail).rows.map((row) => ({ ...row, state: "expected", expected_to_on: moveInTarget })),
          own_dates: { move_in: moveInTarget },
          base_version: 2,
        };
      return detail;
    };
  });
  await page.getByRole("tab", { name: "Plan", exact: true }).click();
  const tab = page.getByRole("tabpanel", { name: "Plan" });
  await tab.getByRole("button", { name: "Move-in", exact: true }).click();
  const detail = tab.getByRole("region", { name: "Move-in" });
  const edit = detail.getByRole("button", { name: "Set your own date", exact: true });
  const target = "2026-11-01";
  await edit.click();
  await detail.getByLabel("New date", { exact: true }).fill(target);
  await detail.getByRole("button", { name: "Save date", exact: true }).click();
  const status = page.locator("#workspacePlanStatus");
  const undo = status.getByRole("button", { name: "Undo", exact: true });
  const reset = status.getByRole("button", { name: "Reset to typical", exact: true });
  await undo.waitFor();
  await reset.waitFor();
  return { page, edit, undo, reset, writes, path, target };
}

for (const tabDuringRefresh of ["Plan", "Overview"])
  test(`parking and reactivating the lease clears Move-in Undo while on ${tabDuringRefresh}`, async (t) => {
    const { page, edit, undo, reset, writes, path, target } = await saveMoveInDate(t);
    const onOverview = tabDuringRefresh === "Overview";
    if (onOverview) await page.getByRole("tab", { name: "Overview", exact: true }).click();
    const refresh = page.locator('[data-refresh-detail][aria-label="Refresh deal"]');
    const parked = page.locator('[data-detail-read="parking"][data-parked="true"]');
    const refreshDeal = () => (onOverview ? refresh.click() : refresh.dispatchEvent("click"));
    await page.evaluate(() => (window.timelineProbe.parked = true));
    await refreshDeal();
    await parked.waitFor({ state: "attached" });
    if (!onOverview) {
      await edit.waitFor({ state: "hidden" });
      assert.equal(await reset.count(), 0);
      assert.equal(await undo.count(), 0, "a parked lease has no Move-in Undo");
    }

    await page.evaluate(() => (window.timelineProbe.parked = false));
    await refreshDeal();
    await parked.waitFor({ state: "detached" });
    if (onOverview) await page.getByRole("tab", { name: "Plan", exact: true }).click();
    await reset.first().waitFor();
    if (await undo.isVisible()) {
      const response = page.waitForResponse(path);
      await undo.click();
      await response;
    }
    assert.deepEqual(
      writes,
      [{ todo: "move_in", target_on: target, base_version: 1 }],
      "reactivating the lease cannot send an Undo write",
    );
    assert.equal(await undo.count(), 0, "reactivating the lease does not restore the old Undo");
  });

test("a missing Plan refresh clears Move-in Undo when Plan returns", async (t) => {
  const { page, undo, reset } = await saveMoveInDate(t);
  const refresh = page.locator('[data-refresh-detail][aria-label="Refresh deal"]');
  const planTab = page.locator("#tab-plan");
  const plan = page.getByRole("tabpanel", { name: "Plan" });
  await page.evaluate(() => (window.timelineProbe.hidePlan = true));
  await refresh.dispatchEvent("click");
  await plan.getByText("No plan has been recorded.", { exact: true }).waitFor();

  await page.evaluate(() => (window.timelineProbe.hidePlan = false));
  await page.getByRole("tab", { name: "Overview", exact: true }).click();
  await refresh.click();
  await planTab.click();
  await reset.waitFor();
  assert.equal(await undo.count(), 0);
});

for (const [width, height] of [
  [1280, 599],
  [1280, 640],
  [1440, 779],
  [1440, 900],
] as const) {
  test(`Plan keeps the chart on screen at ${width} × ${height}`, async (t) => {
    const { page, errors } = await open(t, { width, height });
    const tab = await showPlan(page);
    await tab.getByRole("button", { name: "Sign the lease", exact: true }).first().waitFor();
    await tab.getByRole("button", { name: "Recorded only" }).click();
    assert.equal(await tab.getByRole("button", { name: /Sign the lease/ }).count(), 0);
    assert.equal((await tab.getByRole("button", { name: /Review the lease/ }).count()) > 0, true);
    await tab.getByRole("button", { name: "Recorded only" }).click();
    await mkdir(new URL("out/test-artifacts/", root), { recursive: true });
    await page.screenshot({ path: new URL(`out/test-artifacts/deal-plan-${width}.png`, root).pathname });
    assert.equal(
      await tab.evaluate((node) => {
        const outer = ((value) => {
          if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
          return value;
        })(node.closest("#appMainSlot"));
        return outer.scrollHeight <= outer.clientHeight && document.documentElement.scrollHeight <= innerHeight;
      }),
      true,
      "Plan fits without an outer scroll region",
    );
    const box = required(await tab.locator(".timeline").boundingBox());
    assert.ok(box.y + box.height <= height);
    assert.deepEqual(errors, []);
  });
}

test("moving another partner’s step from Plan uses its change version and can be undone", async (t) => {
  const { page } = await open(t, { width: 1280, height: 640 });
  const saves: Record<string, unknown>[] = [];
  let crossed = false;
  await page.route("**/api/engine/next-steps/sample/changes", async (route) => {
    saves.push(route.request().postDataJSON());
    if (crossed) return route.fulfill({ status: 409, json: { error: "version_conflict" } });
    await route.fulfill({ json: { change_id: 12 + saves.length } });
  });
  const tab = await showPlan(page, { canSave: true, zoom: "Week" });
  const grip = tab.getByRole("button", { name: "Change date for Call about the lease" });
  await grip.focus();
  await grip.press("ArrowRight");
  await tab.getByText("Thu, Oct 8", { exact: true }).waitFor();
  await grip.press("Enter");
  await page.locator("#workspacePlanStatus").getByText("Call about the lease moved to Oct 8.").waitFor();
  await page.locator("#workspacePlanStatus").getByRole("button", { name: "Undo", exact: true }).click();
  await page.locator("#workspacePlanStatus").getByText("Call about the lease date restored.").waitFor();
  assert.deepEqual(
    saves.map(({ due_on, seen_change_id, strict_version }) => [due_on, seen_change_id, strict_version]),
    [
      ["2026-10-08", 12, undefined],
      ["2026-10-07", 13, true],
    ],
  );
  crossed = true;
  await grip.focus();
  await grip.press("ArrowRight");
  await grip.press("Enter");
  await page.locator("#workspacePlanStatus").getByText("This step changed. Review the latest version.").waitFor();
  assert.equal(
    await page.locator("#workspacePlanStatus").getByRole("button", { name: "Undo", exact: true }).count(),
    0,
  );
});

test("returning from Overview keeps Month zoom and a valid step Undo", async (t) => {
  const { page } = await open(t, { width: 1440, height: 900 });
  const saves: Record<string, unknown>[] = [];
  await page.route("**/api/engine/next-steps/sample/changes", async (route) => {
    const save = route.request().postDataJSON();
    saves.push(save);
    const step = { change_id: 12 + saves.length, due_on: save.due_on };
    await page.evaluate((step) => (window.timelineProbe.step = step), step);
    await route.fulfill({ json: { change_id: step.change_id } });
  });
  const tab = await showPlan(page, { canSave: true, dealFields: { kind: "lease", operating_state: "active" } });
  const month = tab.getByRole("button", { name: "Month", exact: true });
  await month.click();
  await tab.getByRole("button", { name: "Call about the lease", exact: true }).first().click();
  const detail = tab.getByRole("region", { name: "Call about the lease" });
  await detail.getByRole("button", { name: "Change date", exact: true }).click();
  await detail.getByLabel("New date", { exact: true }).fill("2026-10-08");
  await detail.getByRole("button", { name: "Save date", exact: true }).click();
  const status = page.locator("#workspacePlanStatus");
  const undo = status.getByRole("button", { name: "Undo", exact: true });
  await status.getByText("Call about the lease moved to Oct 8.").waitFor();
  await undo.waitFor();

  await page.getByRole("tab", { name: "Overview", exact: true }).click();
  await page.getByRole("tab", { name: "Plan", exact: true }).click();
  await month.waitFor();
  assert.deepEqual(
    { monthSelected: await month.getAttribute("aria-pressed"), undoVisible: await undo.isVisible() },
    { monthSelected: "true", undoVisible: true },
  );
  await undo.click();
  await status.getByText("Call about the lease date restored.").waitFor();
  assert.deepEqual(
    saves.map(({ due_on, seen_change_id, strict_version }) => [due_on, seen_change_id, strict_version]),
    [
      ["2026-10-08", 12, undefined],
      ["2026-10-07", 13, true],
    ],
  );
});

test("a keyboard edit to the exact start day retains focus and saves", async (t) => {
  const { page } = await open(t, { width: 1440, height: 900 });
  const saves: Record<string, unknown>[] = [];
  await page.route("**/api/engine/deals/d14/plan-dates", async (route) => {
    saves.push(route.request().postDataJSON());
    await route.fulfill({ json: { base_version: 1, previous_on: null } });
  });
  const tab = await showPlan(page, { canSave: true, zoom: "Week" });
  const grip = tab.getByRole("button", { name: "Change date for Sign the lease" });
  await grip.focus();
  await grip.press("Shift+ArrowLeft");
  await tab.getByText("Sat, Oct 10", { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() =>
      ((value) => {
        if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
        return value;
      })(document.activeElement).getAttribute("aria-label"),
    ),
    "Change date for Sign the lease",
  );
  await page.keyboard.press("Enter");
  await page
    .locator("#workspacePlanStatus")
    .getByText("Sign the lease expected by Oct 10. What follows moved with it.")
    .waitFor();
  assert.deepEqual(
    saves.map(({ target_on }) => target_on),
    ["2026-10-10"],
  );
});

test("live reflow includes filtered-out successors and moves the signing date and phase spans", async (t) => {
  const { page } = await open(t, { width: 1440, height: 900 });
  await providePlan(
    page,
    {
      ...plan,
      phases: [
        { ...planPhase, expected_to_on: "2026-10-24" },
        {
          phase: "due_diligence",
          from_on: null,
          to_on: null,
          expected_from_on: "2026-10-24",
          expected_to_on: "2026-10-24",
        },
        { phase: "closing", from_on: null, to_on: null, expected_from_on: "2026-10-24", expected_to_on: "2026-10-31" },
      ],
      rows: [
        required(planRows[0]),
        { ...planRows[1], id: "business_terms", label: "Lease terms" },
        {
          ...planRows[1],
          id: "attorney_comments",
          label: "Attorney comments",
          expected_from_on: "2026-10-17",
          expected_to_on: "2026-10-24",
        },
        {
          ...planRows[1],
          id: "executed_lease",
          label: "Lease signing",
          phase: "closing",
          expected_from_on: "2026-10-24",
          expected_to_on: "2026-10-31",
        },
      ],
      arrows: [
        { from: "review", to: "business_terms", at_risk: false },
        { from: "business_terms", to: "attorney_comments", at_risk: false },
        { from: "attorney_comments", to: "executed_lease", at_risk: false },
      ],
      expected_signing_on: "2026-10-31",
    },
    { canSave: true },
  );
  await page.getByRole("tab", { name: "Plan", exact: true }).click();
  const tab = page.getByRole("tabpanel", { name: "Plan" });
  await tab.getByRole("textbox", { name: "Filter steps" }).fill("Lease");
  assert.equal(await tab.getByRole("button", { name: "Attorney comments", exact: true }).count(), 0);
  const signing = tab.locator('[data-row="executed_lease"] .timeline-when');
  const milestone = tab.locator(".deal-plan-list").getByRole("button", { name: /Lease signing/ });
  const span = (phase: string) => tab.locator(`[data-group="${phase}"] .timeline-phase-bar`);
  const width = (phase: string) => span(phase).evaluate((node) => parseFloat(node.style.width));
  const left = (phase: string) => span(phase).evaluate((node) => parseFloat(node.style.left));
  const legal = await width("legal");
  const closing = await left("closing");
  const dayWidth = Number(await tab.locator(".timeline").getAttribute("data-day-width"));
  await tab.getByRole("button", { name: "Change date for Lease terms" }).press("ArrowLeft");
  assert.deepEqual(
    [
      await renderedText(signing),
      (await renderedText(milestone)).replace(/\s+/g, " "),
      await width("legal"),
      await left("closing"),
    ],
    ["Est. Oct 30", "Lease signing est. Oct 30", legal - dayWidth, closing - dayWidth],
  );
});

test("At risk counts and shows an overdue step beside its Overdue label", async (t) => {
  const { page } = await open(t, { width: 1440, height: 900 });
  const overdue = planRows.map((row) => (row.id === "step:sample" ? { ...row, to_on: "2026-10-02" } : row));
  await providePlan(page, { ...plan, rows: overdue });
  await page.getByRole("tab", { name: "Plan", exact: true }).click();
  const tab = page.getByRole("tabpanel", { name: "Plan" });
  const step = tab.locator('[data-row="step:sample"] .timeline-when');
  assert.match(await renderedText(step), /^Overdue · /);
  const filter = tab.getByRole("button", { name: /At risk/ });
  assert.equal(await filter.locator("small").textContent(), "1");
  await filter.click();
  assert.match(await renderedText(step), /^Overdue · /);
  assert.equal(await tab.locator('[data-row="review"]').count(), 0);
});

for (const view of ["Next two weeks", "At risk"])
  test(`a filtered date edit keeps its grip and then focuses the next row: ${view}`, async (t) => {
    const { page } = await open(t, { width: 1440, height: 900 });
    const atRisk = view === "At risk";
    const deadlines = atRisk
      ? [
          {
            id: "deadline",
            kind: "critical_date",
            phase: "legal",
            label: "Letter expires",
            at_risk: true,
            on: "2026-10-16",
            status: "open",
          },
          {
            id: "other-deadline",
            kind: "critical_date",
            phase: "legal",
            label: "Other deadline",
            at_risk: true,
            on: "2026-10-14",
            status: "open",
          },
        ]
      : [];
    const saves: Record<string, unknown>[] = [];
    let release: ((value?: unknown) => void) | undefined;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const day = atRisk ? "2026-10-16" : "2026-10-24";
    await page.route("**/api/engine/deals/d14/plan-dates", async (route) => {
      saves.push(route.request().postDataJSON());
      await gate;
      await page.evaluate((day) => {
        window.timelineProbe.todoEnd = day;
      }, day);
      await route.fulfill({ json: { base_version: 1, previous_on: null } });
    });
    await providePlan(
      page,
      {
        ...plan,
        rows: [...planRows, ...deadlines],
        arrows: atRisk ? [...plan.arrows, { from: "sign", to: "deadline", at_risk: true }] : plan.arrows,
      },
      { canSave: true },
    );
    await page.getByRole("tab", { name: "Plan", exact: true }).click();
    const tab = page.getByRole("tabpanel", { name: "Plan" });
    await tab.getByRole("button", { name: "Week", exact: true }).click();
    const filter = tab.getByRole("button", { name: new RegExp(view) });
    await filter.click();
    const grip = tab.getByRole("button", { name: "Change date for Sign the lease" });
    const focused = () => grip.evaluate((node) => node === document.activeElement);
    await grip.focus();
    await grip.press(atRisk ? "ArrowLeft" : "Shift+ArrowRight");
    assert.equal(await grip.count(), 1, "the filtered row stays mounted during preview");
    assert.equal(await focused(), true);
    await page.keyboard.press("Enter");
    await page.locator("#workspacePlanStatus").getByText("Saving…", { exact: true }).waitFor();
    assert.equal(await focused(), true, "the grip stays focused while the save is pending");
    required(release)();
    await page
      .locator("#workspacePlanStatus")
      .getByText(/Sign the lease expected by/)
      .waitFor();
    await grip.waitFor({ state: "detached" });
    const expectedFocus = atRisk ? "Other deadline" : "Change date for Call about the lease";
    assert.equal(
      await tab
        .getByRole("button", { name: expectedFocus, exact: true })
        .evaluate((node) => node === document.activeElement),
      true,
    );
    assert.equal(await filter.getAttribute("aria-pressed"), "true", "the selected filter stays on");
    assert.deepEqual(
      saves.map(({ target_on }) => target_on),
      [day],
    );
  });

for (const width of [320, 390, 1440])
  for (const theme of ["light", "dark"])
    test(`consecutive dates from a single open step panel use the last saved version at ${width} ${theme}`, async (t) => {
      const { page } = await open(t, {
        width,
        height: width === 320 ? 568 : width === 390 ? 844 : 900,
        touch: width < 1280,
      });
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
      const saves: Record<string, unknown>[] = [];
      await page.route("**/api/engine/next-steps/sample/changes", async (route) => {
        const body = route.request().postDataJSON();
        saves.push(body);
        if (body.seen_change_id !== 11 + saves.length)
          return route.fulfill({ status: 409, json: { error: "version_conflict" } });
        await route.fulfill({ json: { change_id: 12 + saves.length } });
      });
      const tab = await showPlan(page, { canSave: true });
      const items =
        width < 1024
          ? tab.getByRole("list", { name: "Plan items" })
          : tab.locator('[data-row="step:sample"] .timeline-label');
      await items.getByRole("button", { name: "Call about the lease", exact: true }).click();
      const detail = tab.getByRole("region", { name: "Call about the lease" });
      for (const day of ["08", "09"]) {
        await detail.getByRole("button", { name: "Change date", exact: true }).click();
        await detail.getByLabel("New date").fill(`2026-10-${day}`);
        if (width === 390) await page.evaluate(() => window.scrollTo(0, 100));
        await detail.getByRole("button", { name: "Save date", exact: true }).click();
        await detail.getByText(`Oct ${Number(day)}`, { exact: true }).waitFor({ timeout: 2500 });
        const receipt = page.locator("#workspacePlanStatus").getByRole("status");
        await receipt.getByText(`Call about the lease moved to Oct ${Number(day)}.`, { exact: true }).waitFor();
        assert.ok(
          await receipt.evaluate((node) => {
            const { top, bottom, left, right } = node.getBoundingClientRect();
            return (
              left >= 0 &&
              right <= innerWidth &&
              top >=
                ((value) => {
                  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                  return value;
                })(document.getElementById("appTopbar")).getBoundingClientRect().bottom -
                  1 &&
              bottom <= innerHeight
            );
          }),
          "save receipt stays in view",
        );
        assert.ok(
          await page.getByRole("tab", { name: "Overview" }).evaluate(
            (el) =>
              el.getBoundingClientRect().top >=
              ((value) => {
                if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                return value;
              })(document.getElementById("appTopbar")).getBoundingClientRect().bottom -
                1,
          ),
          "tabs stay in view",
        );
      }
      assert.deepEqual(
        saves.map(({ seen_change_id }) => seen_change_id),
        [12, 13],
      );
    });

for (const width of [390, 1440])
  test(`Plan step date saves the chosen Central day at ${width}px`, async (t) => {
    const { page } = await open(t, { width, height: 900, touch: width === 390 });
    const saves: Record<string, unknown>[] = [];
    await page.route("**/api/engine/next-steps/sample/changes", async (route) => {
      saves.push(route.request().postDataJSON());
      await route.fulfill({ json: { change_id: 13 } });
    });
    const tab = await showPlan(page, { canSave: true });
    const items =
      width < 1024
        ? tab.getByRole("list", { name: "Plan items" })
        : tab.locator('[data-row="step:sample"] .timeline-label');
    await items.getByRole("button", { name: "Call about the lease", exact: true }).click();
    const detail = tab.getByRole("region", { name: "Call about the lease" });
    await detail.getByRole("button", { name: "Change date", exact: true }).click();
    const date = detail.getByLabel("New date", { exact: true });
    assert.equal(await date.getAttribute("type"), "text", "Plan mounts the shared typed date");
    await detail.getByRole("button", { name: "Tomorrow", exact: true }).click();
    assert.equal(await date.inputValue(), "2026-10-05");
    await detail.getByRole("button", { name: "Save date", exact: true }).click();
    await page
      .locator("#workspacePlanStatus")
      .getByText(/Call about the lease moved to/)
      .waitFor();
    assert.deepEqual(
      saves.map(({ due_on }) => due_on),
      ["2026-10-05"],
    );
  });

for (const receipt of ["written", "crossed-again", "old-engine"])
  test(`a rebased step save guards Undo with the saved write version: ${receipt}`, async (t) => {
    const { page } = await open(t, { width: 1440, height: 900 });
    const saves: Record<string, unknown>[] = [];
    await page.route("**/api/engine/next-steps/sample/changes", async (route) => {
      saves.push(route.request().postDataJSON());
      if (saves.length === 1)
        return route.fulfill({
          json: {
            rebased: true,
            intervening_change_ids: [13],
            ...(receipt === "old-engine" ? {} : { write_change_id: 14 }),
          },
        });
      const { seen_change_id, strict_version } = required(saves[1]);
      if (receipt === "crossed-again" && strict_version && seen_change_id === 14)
        return route.fulfill({ status: 409, json: { error: "version_conflict", current_version: 16 } });
      await route.fulfill({ json: { change_id: 17 } });
    });
    const tab = await showPlan(page, { canSave: true, zoom: "Week" });
    const grip = tab.getByRole("button", { name: "Change date for Call about the lease" });
    await grip.focus();
    await grip.press("ArrowRight");
    await page.evaluate((receipt) => {
      window.timelineProbe.step = { change_id: receipt === "crossed-again" ? 16 : 14, due_on: "2026-10-08" };
    }, receipt);
    await grip.press("Enter");
    const undo = page.locator("#workspacePlanStatus").getByRole("button", { name: "Undo", exact: true });
    if (receipt === "old-engine") {
      await page
        .locator("#workspacePlanStatus")
        .getByText(/Undo is unavailable/)
        .waitFor({ timeout: 3000 });
      assert.equal(await undo.count(), 0);
    } else {
      await undo.click({ timeout: 3000 });
      const message =
        receipt === "crossed-again"
          ? "This step changed. Review the latest version."
          : "Call about the lease date restored.";
      await page.locator("#workspacePlanStatus").getByText(message, { exact: true }).waitFor({ timeout: 3000 });
      assert.equal(await undo.count(), 0);
      assert.deepEqual(
        saves.map(({ due_on, seen_change_id, strict_version }) => [due_on, seen_change_id, strict_version]),
        [
          ["2026-10-08", 12, undefined],
          ["2026-10-07", 14, true],
        ],
      );
    }
  });

test("confirming Drop sends the proposed status through both date save paths", async (t) => {
  const { page } = await open(t);
  const id = "00000000-0000-4000-8000-0000000000d2";
  const date = {
    id: `critical_date:${id}`,
    kind: "critical_date",
    phase: "legal",
    label: "Example deadline",
    status: "proposed",
    on: "2026-10-15",
  };
  await providePlan(page, { ...plan, rows: [...planRows, date] }, { canSave: true });
  await page.getByRole("button", { name: "Signing expected Oct 17", exact: true }).click();
  const tab = page.getByRole("tabpanel", { name: "Plan" });
  await tab.locator(".timeline-scroll").getByRole("button", { name: date.label, exact: true }).first().click();
  await tab.getByRole("region", { name: date.label }).getByRole("button", { name: "Drop", exact: true }).click();
  const status = page.locator("#workspacePlanStatus");
  const reason = "Replaced by signed terms";
  await status.getByRole("textbox", { name: "Reason" }).fill(reason);
  const path = `/api/engine/critical-dates/${id}/resolve`;
  const pending = page.waitForRequest(`**${path}`);
  await status.getByRole("button", { name: "Drop date", exact: true }).click();
  const body = (await pending).postDataJSON();
  assert.partialDeepStrictEqual(body, { resolution: "dropped", reason, expected_status: "proposed" });
  assert.deepEqual(decideDealDate(id, body.idempotency_key, false, body), { path, body });
});

for (const [width, height] of [
  [1280, 844],
  [390, 844],
] as const)
  test(`Plan date details show a saved note once, trimmed, at ${width}px`, async (t) => {
    const { page } = await open(t, { width, height, touch: width === 390 });
    const why = "Send the example notice by certified mail";
    const dates = [
      ["d5", "Example notice deadline", `  ${why}  `],
      ["d6", "Example walkthrough deadline", " Example walkthrough deadline "],
    ].map(([n, label, note]) => ({
      id: `critical_date:00000000-0000-4000-8000-0000000000${n}`,
      kind: "critical_date",
      phase: "legal",
      label,
      status: "open",
      on: "2026-10-15",
      note,
      at_risk: false,
    }));
    await providePlan(page, { ...plan, rows: [...planRows, ...dates] });
    await page.getByRole("button", { name: "Signing expected Oct 17", exact: true }).click();
    const tab = page.getByRole("tabpanel", { name: "Plan" });
    const choose = (label: string) =>
      (width === 390 ? tab : tab.locator(".timeline-scroll"))
        .getByRole("button", { name: label, exact: true })
        .first()
        .click();
    await choose("Example notice deadline");
    await tab.getByRole("region", { name: "Example notice deadline" }).getByText(why, { exact: true }).waitFor();
    await choose("Example walkthrough deadline");
    const walkthrough = tab.getByRole("region", { name: "Example walkthrough deadline" });
    await walkthrough.waitFor();
    assert.equal(
      await walkthrough.getByText("Example walkthrough deadline").count(),
      1,
      "a note that repeats the name is left out",
    );
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  });

const replacementDate = {
  id: "00000000-0000-4000-8000-0000000000d3",
  kind: "loi_expiry",
  status: "proposed",
  due_on: "2026-10-16",
  review_reason: "conflict",
  source_reference: "Example revised terms.pdf · Version 2",
};
const supersededDate = {
  ...replacementDate,
  id: "00000000-0000-4000-8000-0000000000d4",
  due_on: "2026-10-15",
  review_reason: "superseded",
  source_reference: "Example terms.pdf · Version 1",
};

test("Plan replaces a conflicting deadline in one save and blocks a superseded proposal", async (t) => {
  const { page } = await open(t);
  const revised = "Example revised deadline";
  const obsolete = "Example obsolete deadline";
  const dateRows = [
    [replacementDate, revised],
    [supersededDate, obsolete],
  ] as const;
  const rows = dateRows.map(([date, label]) => ({
    ...date,
    id: `critical_date:${date.id}`,
    kind: "critical_date",
    phase: "legal",
    label,
    on: date.due_on,
  }));
  await providePlan(page, { ...plan, rows: [...planRows, ...rows] }, { canSave: true });
  await page.getByRole("button", { name: "Signing expected Oct 17", exact: true }).click();
  const tab = page.getByRole("tabpanel", { name: "Plan" });
  const chart = tab.locator(".timeline-scroll");
  await chart.getByRole("button", { name: obsolete, exact: true }).first().click();
  const obsoletePanel = tab.getByRole("region", { name: obsolete });
  assert.equal(await obsoletePanel.getByRole("button", { name: "Confirm", exact: true }).isDisabled(), true);
  assert.equal(await obsoletePanel.getByRole("button", { name: "Replace old date", exact: true }).count(), 0);
  await chart.getByRole("button", { name: revised, exact: true }).first().click();
  const revisedPanel = tab.getByRole("region", { name: revised });
  const replace = revisedPanel.getByRole("button", { name: "Replace old date", exact: true });
  await replace.waitFor({ timeout: 3000 });
  if (process.env.DATE_REVIEW_SCREENSHOTS)
    await revisedPanel.screenshot({ path: `${process.env.DATE_REVIEW_SCREENSHOTS}/plan-conflict.png` });
  const request = page.waitForRequest(`**/api/engine/critical-dates/${replacementDate.id}/confirm`);
  await replace.click();
  assert.equal((await request).postDataJSON().replace_prior, true);
});

test("Timeline sends Replace old date as confirmation and blocks obsolete proposals", async (t) => {
  const { page } = await open(t);
  await page.evaluate(
    async (dates) => {
      const { state }: { state: PipelineState } = await import(String("/js/ui-pipeline.generated.js"));
      const get = state.client.getDeal.bind(state.client);
      state.client.getDeal = async (...args: string[]) => {
        const detail = await get(...args);
        return { ...detail, critical_dates: [...detail.critical_dates, ...dates] };
      };
      Object.assign(state.client, {
        confirmCriticalDate: async (args: unknown) => {
          window.timelineProbe.dateConfirmation = args;
          return { ok: true };
        },
      });
    },
    [replacementDate, supersededDate],
  );
  await providePlan(page, plan, { canSave: true, dealFields: { seen: 1 } });
  const obsolete = page.locator(`[data-date-id="${supersededDate.id}"]`);
  await obsolete.getByRole("button", { name: /expiry/i }).click();
  assert.equal(await obsolete.getByRole("button", { name: /^(Confirm|Replace old date)$/ }).count(), 0);
  const revised = page.locator(`[data-date-id="${replacementDate.id}"]`);
  await revised.getByRole("button", { name: /expiry/i }).click();
  const dialog = revised.getByRole("dialog");
  const replace = dialog.getByRole("button", { name: "Replace old date", exact: true });
  await replace.waitFor({ timeout: 3000 });
  if (process.env.DATE_REVIEW_SCREENSHOTS)
    await dialog.screenshot({ path: `${process.env.DATE_REVIEW_SCREENSHOTS}/timeline-conflict.png` });
  await replace.click();
  await page.waitForFunction(() => window.timelineProbe.dateConfirmation);
  assert.partialDeepStrictEqual(await page.evaluate(() => window.timelineProbe.dateConfirmation), {
    critical_date_id: replacementDate.id,
    replace_prior: true,
  });
});

for (const { width, height, dismiss } of [
  { width: 320, height: 568, dismiss: "Close item" },
  { width: 390, height: 844, dismiss: "Close item" },
  { width: 1280, height: 844, dismiss: "Close item" },
  { width: 1024, height: 768, dismiss: "Typical lengths" },
  { width: 1280, height: 599, dismiss: "Typical lengths" },
])
  for (const theme of ["light", "dark"])
    test(`${dismiss} cancels Drop and leaves Reset to typical working at ${width}x${height} ${theme}`, async (t) => {
      const { page } = await open(t, { width, height, touch: width === 320 || width === 390 });
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
      const writes: Record<string, unknown>[] = [];
      await page.route("**/api/engine/deals/d14/plan-dates", async (route) => {
        writes.push(route.request().postDataJSON());
        await route.fulfill({ json: { base_version: 2 } });
      });
      const deadline = {
        id: "critical_date:example",
        kind: "critical_date",
        phase: "legal",
        label: "Example deadline",
        status: "open",
        on: "2026-10-15",
      };
      await providePlan(
        page,
        { ...plan, rows: [...planRows, deadline], own_dates: { sign: "2026-10-17" }, base_version: 1 },
        { canSave: true },
      );
      await page.getByRole("button", { name: "Signing expected Oct 17", exact: true }).click();
      const tab = page.getByRole("tabpanel", { name: "Plan" });
      const status = page.locator("#workspacePlanStatus");
      const items = width < 1024 ? tab.getByRole("list", { name: "Plan items" }) : tab.locator(".timeline-scroll");
      await items.getByRole("button", { name: "Example deadline", exact: true }).first().click();
      const detail = tab.getByRole("region", { name: "Example deadline" });
      if (width === 390) await page.evaluate(() => window.scrollTo(0, 100));
      await detail.getByRole("button", { name: "Drop", exact: true }).click();
      await status.getByRole("button", { name: "Drop date", exact: true }).waitFor();
      const controls = page
        .locator("#appTopbar, .workspace-header")
        .locator("button:visible, a[href]:visible, input:visible, select:visible, summary:visible");
      assert.ok((await controls.count()) > 0);
      for (const node of await controls.all()) {
        assert.ok(
          await node.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const top = el.closest(".workspace-header")
              ? ((value) => {
                  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                  return value;
                })(document.getElementById("appTopbar")).getBoundingClientRect().bottom
              : 0;
            // A control in a row that scrolls sideways, such as the phone tab strip, is reached by scrolling that row.
            let sideways = false;
            for (let parent = el.parentElement; parent; parent = parent.parentElement)
              sideways ||= /auto|scroll/.test(getComputedStyle(parent).overflowX);
            if (!sideways && (r.left < 0 || r.right > innerWidth)) return false;
            if (r.top < top - 1 || r.bottom > innerHeight) return false;
            for (let parent = el.parentElement; parent; parent = parent.parentElement) {
              const b = parent.getBoundingClientRect(),
                css = getComputedStyle(parent);
              if (!sideways && css.overflowX !== "visible" && (r.left < b.left - 1 || r.right > b.right + 1))
                return false;
              if (css.overflowY !== "visible" && (r.top < b.top - 1 || r.bottom > b.bottom + 1)) return false;
            }
            return true;
          }),
          await node.evaluate((el) => el.outerHTML),
        );
      }
      if (dismiss === "Typical lengths") {
        await page.route("**/api/engine/typical-lengths?*", (route) => route.fulfill({ json: { items: [] } }));
        await tab.getByRole("button", { name: "Typical lengths", exact: true }).click({ timeout: 3000 });
        await tab.getByRole("button", { name: "Close typical lengths", exact: true }).click({ timeout: 3000 });
      } else {
        await detail.getByRole("button", { name: "Close item", exact: true }).click();
      }
      assert.equal(await detail.count(), 0);
      assert.equal(await status.getByRole("button", { name: "Drop date", exact: true }).count(), 0);
      const reset = status.getByRole("button", { name: "Reset to typical", exact: true });
      await reset.waitFor({ timeout: 2000 });
      await reset.click();
      await status
        .getByRole("region", { name: "Reset to typical" })
        .getByRole("button", { name: "Reset to typical", exact: true })
        .click();
      await status.getByText("Typical lengths restored.", { exact: true }).waitFor();
      assert.deepEqual(
        writes.map(({ base_version }) => base_version),
        [1],
      );
    });

for (const { width, height, filter } of [
  { width: 1024, height: 768, filter: "Filter steps" },
  { width: 1280, height: 599, filter: "Filter steps" },
  { width: 1024, height: 768, filter: "My steps" },
  { width: 1280, height: 599, filter: "Collapse Legal" },
])
  test(`${filter} cancels Drop without writing the hidden date at ${width}x${height}`, async (t) => {
    const { page } = await open(t, { width, height });
    const writes: Record<string, unknown>[] = [];
    await page.route("**/api/engine/critical-dates/example/resolve", async (route) => {
      writes.push(route.request().postDataJSON());
      await route.fulfill({ json: {} });
    });
    const deadline = {
      id: "critical_date:example",
      kind: "critical_date",
      phase: "legal",
      label: "Example deadline",
      status: "open",
      on: "2026-10-15",
    };
    await providePlan(
      page,
      { ...plan, rows: [...planRows, deadline], own_dates: { sign: "2026-10-17" }, base_version: 1 },
      { canSave: true },
    );
    await page.getByRole("button", { name: "Signing expected Oct 17", exact: true }).click();
    const tab = page.getByRole("tabpanel", { name: "Plan" });
    const status = page.locator("#workspacePlanStatus");
    const items = width < 1024 ? tab.getByRole("list", { name: "Plan items" }) : tab.locator(".timeline-scroll");
    const row = items.getByRole("button", { name: "Example deadline", exact: true }).first();
    await row.click();
    const detail = tab.getByRole("region", { name: "Example deadline" });
    await detail.getByRole("button", { name: "Drop", exact: true }).click();
    const submit = status.getByRole("button", { name: "Drop date", exact: true });
    await status.getByRole("textbox", { name: "Reason" }).fill("Example cancellation");
    const toggle =
      filter === "My steps"
        ? tab.getByRole("button", { name: /^My steps/ })
        : items.locator("[data-group=legal]").getByRole("button");
    if (filter === "Filter steps") await tab.getByRole("textbox", { name: filter }).fill("No matching item");
    else await toggle.click();
    await row.waitFor({ state: "hidden" });
    if (await submit.isVisible()) {
      const response = page.waitForResponse("**/api/engine/critical-dates/example/resolve");
      await submit.click();
      await response;
    }
    assert.deepEqual(writes, [], "a hidden item cannot send a Drop request");
    assert.equal(await detail.count(), 0);
    assert.equal(await submit.count(), 0);
    await status.getByRole("button", { name: "Reset to typical", exact: true }).waitFor({ timeout: 2000 });
    if (filter === "Filter steps") await tab.getByRole("textbox", { name: filter }).clear();
    else await toggle.click();
    await row.waitFor();
    assert.equal(await detail.count(), 0);
    assert.equal(await submit.count(), 0);
  });

test("Plan preserves visible filters and items across the chart boundary", async (t) => {
  const { page } = await open(t, { width: 1440, height: 900 });
  const tab = await showPlan(page);
  const recorded = tab.getByRole("button", { name: "Recorded only", exact: true });
  const dell = tab.getByRole("button", { name: "Dell", exact: true });
  await recorded.click();
  await dell.click();
  await tab.locator(".timeline-scroll").getByRole("button", { name: "Review the lease", exact: true }).first().click();
  const detail = tab.getByRole("region", { name: "Review the lease" });
  await detail.waitFor();
  await page.setViewportSize({ width: 1023, height: 800 });
  const list = tab.getByRole("list", { name: "Plan items" });
  await list.waitFor({ timeout: 3000 });
  await detail.waitFor();
  assert.equal(
    await list.getByRole("button", { name: "Review the lease", exact: true }).getAttribute("aria-expanded"),
    "true",
  );
  assert.equal(await recorded.getAttribute("aria-pressed"), "true");
  assert.equal(await dell.getAttribute("aria-pressed"), "true");
  assert.deepEqual((await list.locator(".deal-plan-item > button").allTextContents()).sort(), [
    "Call about the lease",
    "Review the lease",
  ]);
  await recorded.click();
  await list.getByRole("button", { name: "Sign the lease", exact: true }).waitFor();
  await page.setViewportSize({ width: 1024, height: 800 });
  await tab.locator(".timeline-scroll").waitFor();
  await detail.waitFor();
  assert.equal(await recorded.getAttribute("aria-pressed"), "false");
  assert.equal(await dell.getAttribute("aria-pressed"), "true");
  await page.setViewportSize({ width: 1023, height: 800 });
  await list.waitFor();
  assert.equal(
    await list.getByRole("button", { name: "Review the lease", exact: true }).getAttribute("aria-expanded"),
    "true",
  );
  await page.setViewportSize({ width: 1024, height: 800 });
  await tab.locator(".timeline-scroll").waitFor();
  await detail.getByRole("button", { name: "Close item", exact: true }).click();
  await tab.getByRole("heading", { name: "Milestones" }).waitFor();
  assert.equal(await recorded.getAttribute("aria-pressed"), "false");
  assert.equal(await dell.getAttribute("aria-pressed"), "true");
  await tab.getByRole("button", { name: "Sign the lease", exact: true }).first().waitFor();
});

test("Phone Plan lists items in date order and opens them inline", async (t) => {
  const { page, errors } = await open(t, { width: 390, height: 844, touch: true });
  const tab = await showPlan(page);
  const list = tab.getByRole("list", { name: "Plan items" });
  await list.getByRole("button", { name: "Sign the lease", exact: true }).waitFor();
  assert.deepEqual(await list.getByRole("button").allTextContents(), [
    "Call about the lease",
    "Review the lease",
    "Sign the lease",
  ]);
  const step = list.getByRole("listitem").first();
  assert.match(await renderedText(step), /Legal · Dell/);
  assert.match(await renderedText(step), /From Oct 4 · Oct 7/);
  await list.getByRole("button", { name: "Sign the lease", exact: true }).tap();
  const detail = list.getByRole("region", { name: "Sign the lease" });
  await detail.waitFor();
  assert.match(await renderedText(detail), /Est\. Oct 17/);
  assert.equal(await tab.locator(".timeline").count(), 0);
  assert.deepEqual(errors, []);
  await page.setViewportSize({ width: 1280, height: 844 });
  await tab.getByRole("group", { name: "Zoom" }).waitFor();
  assert.equal(await tab.getByRole("list", { name: "Plan items" }).count(), 0);
});

for (const [width, height] of [
  [390, 844],
  [320, 568],
  [740, 390],
  [844, 390],
  [700, 900],
] as const)
  test(`a touch screen at ${width}x${height} lists the Plan with 44px targets and no sideways page`, async (t) => {
    const { page, errors } = await open(t, { width, height, touch: true });
    const tab = await showPlan(page);
    await tab.getByRole("list", { name: "Plan items" }).waitFor();
    const layout = await tab.evaluate((node) => ({
      sideways: document.documentElement.scrollWidth - innerWidth,
      small: [...node.querySelectorAll("button")]
        .filter((button) => button.checkVisibility() && button.getBoundingClientRect().height < 44)
        .map((button) => button.textContent),
      filterRows: new Set(
        [...node.querySelectorAll(".timeline-filters > *, .timeline-filters fieldset > *")].map((item) =>
          Math.round(item.getBoundingClientRect().top),
        ),
      ).size,
    }));
    assert.deepEqual(layout, { sideways: 0, small: [], filterRows: 1 });
    assert.deepEqual(errors, []);
  });

test("Overview names the signing date as recorded after the signing to-do is finished", async (t) => {
  const { page } = await open(t, { width: 1440, height: 900 });
  const signed = {
    id: "executed_lease",
    kind: "todo",
    phase: "legal",
    label: "Sign the lease",
    state: "finished",
    from_on: "2026-10-17",
    to_on: "2026-10-17",
  };
  await providePlan(page, { ...plan, rows: [required(planRows[0]), signed, required(planRows[2])] });
  const signing = page.locator(".deal-plan-signing-link");
  await signing.waitFor();
  assert.equal(await renderedText(signing), "Lease signed Oct 17");
  await signing.click();
  await page
    .getByRole("tabpanel", { name: "Plan" })
    .getByRole("button", { name: "Sign the lease", exact: true })
    .first()
    .waitFor();
});

for (const [width, height, touch] of [
  [1280, 640, false],
  [1440, 900, false],
  [1920, 1080, false],
  [320, 844, true],
  [390, 844, true],
] as const)
  for (const theme of ["light", "dark"])
    test(`Deals Timeline expands one row per open deal at ${width} × ${height} in ${theme}`, async (t) => {
      const { page } = await open(t, { width, height, touch, longName: touch });
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme);
      const practiceNames = [
        "Brookside Family Practice Renewal",
        "Meadowbrook Family Practice Expansion",
        "Stonebridge Orthodontics Expansion",
      ];
      await page.evaluate(
        async ({ planPhase, planRows, longDealName, practiceNames }) => {
          const { state }: { state: PipelineState } = await import(String("/js/ui-pipeline.generated.js"));
          const get = state.client.getBoard.bind(state.client);
          const deadline = {
            kind: "critical_date",
            id: "loi",
            phase: null,
            label: "LOI response deadline",
            on: "2026-10-10",
            status: "open",
            at_risk: false,
          };
          const dates = [
            { ...deadline, id: "today", label: "Send", on: "2026-10-04" },
            deadline,
            { ...deadline, id: "week", label: "Review", on: "2026-10-11" },
            { ...deadline, id: "later", label: "Tour", on: "2026-10-12" },
            { ...deadline, id: "risk", label: "Confirm survey", on: "2026-10-09", at_risk: true },
            { ...deadline, id: "walk", label: "Walk", on: "2026-10-27" },
            { ...deadline, id: "edge", label: "Last look", on: "2027-01-08" },
            {
              ...deadline,
              id: "long",
              label: "Extremely long synthetic milestone ".repeat(12).trim(),
              on: "2026-10-27",
            },
          ];
          const research = {
            ...planPhase,
            phase: "research",
            from_on: "2026-09-24",
            to_on: "2026-10-02",
            expected_from_on: null,
            expected_to_on: null,
          };
          const timeline = {
            phase_spans: [research, planPhase],
            rows: [...planRows, ...dates],
            arrows: [],
            dates,
            at_risk_count: 0,
            expected_signing_on: "2026-10-22",
            stale: null,
          };
          state.client.getBoard = async (...args: unknown[]) => {
            const board = await get(...args);
            const rows = ((value): { id: unknown; [key: string]: unknown }[] => {
              if (!Array.isArray(value)) throw new Error("board deals missing");
              return value.filter(
                (row): row is { id: unknown; [key: string]: unknown } => typeof row === "object" && row !== null,
              );
            })(board.deals)
              .filter((row) => row.id === "d14")
              .map((row) => ({
                ...row,
                name: longDealName,
                short_name: null,
                owner: "dell",
                attention: { reason: "Client reply pending" },
                card_attention: { label: "Reply due" },
                timeline,
              }));
            const more = Array.from({ length: 23 }, (_, index) => ({
              ...rows[0],
              id: `sample-${index}`,
              name: practiceNames[index - 20] ?? `Example deal ${index + 1}`,
              short_name: null,
              owner: index % 2 ? "joe" : "dell",
              attention: null,
              card_attention: null,
              timeline: { ...timeline, rows: planRows, dates: [], expected_signing_on: null },
            }));
            return { ...board, board_from_engine: true, deals: [...rows, ...more] };
          };
        },
        { planPhase, planRows, longDealName, practiceNames },
      );
      await page.getByRole("button", { name: "Back to deals", exact: true }).click();
      const segmentSizes = () =>
        page
          .locator("#dealsBoardControls .v2-segment")
          .evaluateAll((nodes) => [...new Set(nodes.map((node) => getComputedStyle(node).fontSize))]);
      const boardSizes = touch ? [] : await segmentSizes();
      // A phone has no view switcher; a ?view=timeline link opens the Timeline there.
      if (touch)
        await page.evaluate(async () => {
          history.replaceState(history.state, "", "/deals?view=timeline");
          const { state }: { state: PipelineState } = await import(String("/js/ui-pipeline.generated.js"));
          state.view = "timeline";
        });
      await page.getByRole("button", { name: "Refresh", exact: true }).click();
      if (!touch) await page.locator('#dealView [data-view="timeline"]').click();
      const chart = page.locator("#boardTimeline");
      if (touch) {
        const group = chart.locator('[data-group="d14"]');
        assert.match(await renderedText(group), /Send\s*·\s*Oct 4/);
        assert.equal(await group.locator(".timeline-track").isVisible(), false);
        assert.equal(await chart.locator(".timeline-head").isVisible(), false);
        assert.equal(
          await group.evaluate((row) => {
            const center = (node: Element | null) =>
              ((value) => {
                if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                return value;
              })(node).getBoundingClientRect().top +
              ((value) => {
                if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                return value;
              })(node).getBoundingClientRect().height /
                2;
            return Math.abs(center(row) - center(row.querySelector(".timeline-owner"))) <= 1;
          }),
          true,
        );
        if (width === 390) {
          const sort = await page.locator("#boardTimelineTools select").boundingBox();
          const tabs = await page.locator("#appTabsSlot .deals-tabs").boundingBox();
          assert.ok(
            Math.abs(required(sort).y - required(tabs).y) <= 1 &&
              required(tabs).x + required(tabs).width <= required(sort).x,
            JSON.stringify({ tabs, sort }),
          );
        }
        const expand = chart.getByRole("button", { name: "Show rows for Example deal 20", exact: true });
        await expand.tap();
        await chart.locator(".timeline-scroll").evaluate((node) => {
          node.scrollTop = 0;
        });
      }
      assert.equal(await chart.locator('.deal-plan-legend [data-key="milestone"]').isVisible(), true);
      const expected = chart.locator(".deal-plan-legend").getByText("Expected", { exact: true });
      const keys = await chart.locator(".deal-plan-legend > span").allTextContents();
      assert.deepEqual(keys, ["Recorded", "Expected", "Milestone", "Due within 7 days", "At risk", "Needs attention"]);
      assert.deepEqual(
        await expected.evaluate((node) => {
          const diamond = node.querySelector("i");
          const text = document.createRange();
          text.selectNodeContents(
            ((value) => {
              if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
              return value;
            })(node.lastChild),
          );
          return {
            bar: getComputedStyle(node, "::before").borderTopStyle,
            diamond: getComputedStyle(
              ((value) => {
                if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                return value;
              })(diamond),
            ).outlineStyle,
            before:
              ((value) => {
                if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                return value;
              })(diamond).getBoundingClientRect().right < text.getBoundingClientRect().left,
            keyGap: getComputedStyle(
              ((value) => {
                if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                return value;
              })(node.parentElement),
            ).columnGap,
          };
        }),
        { bar: "dashed", diamond: "dashed", before: true, keyGap: "12px" },
      );
      const primary = chart.getByRole("link", { name: longDealName, exact: true });
      assert.equal(await primary.getAttribute("href"), "/deals?view=timeline&deal=d14");
      assert.equal(await primary.getAttribute("aria-description"), "Client reply pending");
      assert.equal(await chart.locator('[data-group="d14"] .timeline-group-meta svg circle').count(), 1);
      const tones = async (locator: Locator) =>
        Object.fromEntries(
          await locator.evaluateAll((nodes) =>
            nodes.map((node) => [
              node.getAttribute("title")?.split(" · ")[0] ??
                ((value) => {
                  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                  return value;
                })(
                  ((value) => {
                    if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                    return value;
                  })(node.querySelector("span")).firstChild,
                ).textContent,
              ((value) => {
                if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                return value;
              })(node.querySelector("i")).getAttribute("data-tone"),
            ]),
          ),
        );
      const dateTones = {
        Send: "soon",
        "LOI response deadline": "soon",
        Review: "soon",
        Tour: null,
        "Confirm survey": "late",
        Walk: null,
        "Last look": null,
      };
      const marks = chart.locator('[data-group="d14"] .timeline-group-date:not([title^="Extremely long"])');
      assert.deepEqual(await tones(marks), dateTones);
      if (!touch) {
        const factual = await tones(chart.locator(".deal-plan-list li button"));
        for (const name of ["Send", "LOI response deadline", "Review", "Tour", "Confirm survey"]) {
          assert.equal(toneOf(factual, name), toneOf(dateTones, name) ?? "default", name);
        }
        const attention = page.getByRole("button", { name: /Needs attention, 1/ });
        await attention.click();
        assert.equal(await chart.locator("[data-group]").count(), 1);
        await attention.click();
        await page.getByRole("button", { name: "Filter", exact: true }).click();
        await page.getByRole("checkbox", { name: /Reply/ }).click();
        assert.equal(await chart.locator("[data-group]").count(), 1);
        await page.getByRole("checkbox", { name: /Reply/ }).click();
        await page.keyboard.press("Escape");
      }
      const legendRadius = await chart
        .locator('.deal-plan-legend [data-key="milestone"]')
        .evaluate((node) => getComputedStyle(node, "::before").borderTopLeftRadius);
      const diamonds = await chart
        .locator(
          '.timeline-group-date > .timeline-glyph-diamond:not([data-tone]), .deal-plan-list li button > i:not([data-tone="soon"], [data-tone="late"])',
        )
        .filter({ visible: true })
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const { borderTopLeftRadius, transform } = getComputedStyle(node);
            return { borderTopLeftRadius, transform };
          }),
        );
      assert.ok(diamonds.length > 0, "the fixture includes ordinary milestone marks");
      for (const { borderTopLeftRadius, transform } of diamonds) {
        assert.equal(borderTopLeftRadius, legendRadius);
        assert.match(transform, /^matrix\(0\.7071\d*, 0\.7071\d*, -0\.7071\d*, 0\.7071\d*, 0, 0\)$/);
      }
      const scroller = chart.locator(".timeline-scroll");
      const scrollTo = (left: number) =>
        scroller.evaluate((node, left) => {
          const before = node.scrollLeft;
          node.scrollLeft = left;
          if (node.scrollLeft !== before) {
            return new Promise<void>((resolve) => node.addEventListener("scrollend", () => resolve(), { once: true }));
          }
        }, left);
      const captions = async () =>
        scroller.evaluate(async (node) => {
          await document.fonts.ready;
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const track = node.querySelector('[data-group="d14"] .timeline-track');
          const left =
            ((value) => {
              if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
              return value;
            })(node.querySelector(".timeline-corner")).getBoundingClientRect().right + 8;
          const right = node.getBoundingClientRect().left + node.clientWidth - 8;
          const today = ((value) => {
            if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
            return value;
          })(node.querySelector(".timeline-now")).getBoundingClientRect();
          const bars = [
            ...((value) => {
              if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
              return value;
            })(track).querySelectorAll(".timeline-phase-bar, .timeline-glyph-diamond"),
          ].map((mark) => mark.getBoundingClientRect());
          const labels = [
            ...((value) => {
              if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
              return value;
            })(track).querySelectorAll(
              ".timeline-group-date-label:not([data-covered]), .timeline-signing-date:not([data-covered])",
            ),
          ];
          const boxes = labels.map((label) => label.getBoundingClientRect());
          return {
            visible: labels.map((label) => label.textContent),
            phases: ((value) => {
              if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
              return value;
            })(track).querySelectorAll(".timeline-phase-bar").length,
            marksAboveCenter: bars.every(
              (mark) =>
                Math.abs(
                  (mark.top + mark.bottom) / 2 -
                    (((value) => {
                      if (value === null || value === undefined)
                        throw new Error("Expected a value in the test fixture");
                      return value;
                    })(track).getBoundingClientRect().top +
                      ((value) => {
                        if (value === null || value === undefined)
                          throw new Error("Expected a value in the test fixture");
                        return value;
                      })(track).getBoundingClientRect().height /
                        2 -
                      8),
                ) <= 0.5,
            ),
            leftNames: labels
              .filter(
                (label) =>
                  label.getBoundingClientRect().right <
                  ((value) => {
                    if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                    return value;
                  })(
                    ((value) => {
                      if (value === null || value === undefined)
                        throw new Error("Expected a value in the test fixture");
                      return value;
                    })(label.parentElement).querySelector("i"),
                  ).getBoundingClientRect().left,
              )
              .map((label) => label.textContent),
            problems: labels
              .filter((label, index) => {
                const box = boxes[index];
                const overlap = (other: DOMRect) =>
                  ((value) => {
                    if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                    return value;
                  })(box).left < other.right &&
                  ((value) => {
                    if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                    return value;
                  })(box).right > other.left &&
                  ((value) => {
                    if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                    return value;
                  })(box).top < other.bottom &&
                  ((value) => {
                    if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                    return value;
                  })(box).bottom > other.top;
                const style = getComputedStyle(label);
                return (
                  ((value) => {
                    if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                    return value;
                  })(box).left <
                    left - 0.5 ||
                  ((value) => {
                    if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                    return value;
                  })(box).right >
                    right + 0.5 ||
                  overlap(today) ||
                  bars.some(overlap) ||
                  boxes.some((other, i) => i !== index && overlap(other)) ||
                  style.backgroundColor !== "rgba(0, 0, 0, 0)" ||
                  style.boxShadow !== "none"
                );
              })
              .map((label) => label.textContent),
          };
        });
      const opening = await captions();
      assert.deepEqual(opening.problems, []);
      assert.equal(opening.phases, 2);
      assert.equal(opening.marksAboveCenter, true);
      const endScroll = await scroller.evaluate((node) => {
        const glyph = ((value) => {
          if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
          return value;
        })(node.querySelector('[title^="Last look"] i')).getBoundingClientRect();
        const edge = node.getBoundingClientRect().left + node.clientWidth;
        return node.scrollLeft + glyph.right - edge + 20;
      });
      await scrollTo(endScroll);
      const end = await captions();
      assert.deepEqual(end.problems, []);
      if (!touch) {
        assert.ok(end.visible.includes("Last look"), JSON.stringify(end));
        assert.ok(end.leftNames.includes("Last look"), JSON.stringify(end));
      }
      assert.ok(end.visible.every((name) => !name.startsWith("Extremely long")));
      await page.locator("#boardTimelineTools").getByRole("button", { name: "Today", exact: true }).click();
      const initialZoom = page
        .locator("#boardTimelineTools")
        .getByRole("button", { name: touch ? "Month" : "Week", exact: true });
      assert.equal(await initialZoom.getAttribute("aria-pressed"), "true");
      assert.equal(await chart.getByRole("link", { name: longDealName, exact: true }).count(), 1);
      const groups = chart.locator("[data-group]");
      assert.equal(await groups.count(), 24);
      const practiceLabels = groups.locator(".timeline-name").filter({
        hasText:
          /^(Brookside Family Practice Renewal|Meadowbrook Family Practice Expansion|Stonebridge Orthodontics Expansion)$/,
      });
      assert.equal(await practiceLabels.count(), 3);
      if (!touch) {
        assert.deepEqual(
          await practiceLabels.evaluateAll((nodes) =>
            nodes.filter((node) => node.scrollWidth > node.clientWidth).map((node) => node.textContent),
          ),
          [],
        );
        const milestones = chart.locator(".deal-plan-list li button > span");
        const deadline = milestones.filter({ hasText: "LOI response deadline" }).first();
        assert.equal(
          await deadline.evaluate((label) => {
            const deal = label.querySelector("small")?.getBoundingClientRect();
            const date = label.parentElement?.querySelector(":scope > small")?.getBoundingClientRect();
            return Boolean(deal && date && deal.top >= date.bottom && Math.abs(deal.right - date.right) <= 0.5);
          }),
          true,
          "the deal subtitle spans the title and date columns",
        );
        assert.equal(
          await chart.locator(".deal-plan-list").evaluate((rail) => getComputedStyle(rail).borderInlineEndWidth),
          "1px",
        );
        assert.equal(
          await chart
            .locator('.deal-plan-list li button:has-text("LOI response deadline") i')
            .first()
            .getAttribute("data-tone"),
          "soon",
        );
        assert.equal(await chart.locator(".deal-plan-legend").getByText("Due within 7 days").isVisible(), true);
        assert.match(await renderedText(chart.getByRole("button", { name: /^Next two weeks/ })), /Next two weeks\s+1/);
        const savedViews = chart.locator(".deal-plan-list > button");
        assert.deepEqual(
          await savedViews.evaluateAll((nodes) =>
            nodes.map((button) => Math.round(button.getBoundingClientRect().height)),
          ),
          [32, 32, 32, 32],
        );
        assert.deepEqual(await segmentSizes(), boardSizes);
        assert.deepEqual(boardSizes, ["14px"]);
        assert.equal(Math.round(required(await groups.first().boundingBox()).height), 40);
        assert.deepEqual(
          await milestones.evaluateAll((nodes) =>
            nodes.filter((node) => node.scrollWidth > node.clientWidth).map((node) => node.textContent),
          ),
          [],
        );
        const count = chart.locator(".deal-plan-count");
        assert.equal(await count.count(), 0);
        const mine = chart.getByRole("button", { name: /^My deals/ });
        await mine.click();
        const shown = await groups.count();
        assert.ok(shown > 0 && shown < 24);
        assert.equal(await renderedText(count), `${shown} of 24 open deals`);
        await mine.click();
        assert.equal(await groups.count(), 24);
      }
      {
        const dates = await chart.locator(".timeline-scroll").evaluate((node) => {
          const box = node.getBoundingClientRect();
          const corner = ((value) => {
            if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
            return value;
          })(node.querySelector(".timeline-corner")).getBoundingClientRect();
          const today = ((value) => {
            if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
            return value;
          })(node.querySelector(".timeline-today")).getBoundingClientRect();
          const visible = [...node.querySelectorAll(".timeline-date:not([data-covered])")]
            .map((tick) => ({ label: tick.textContent, rect: tick.getBoundingClientRect() }))
            .filter(
              ({ rect }) =>
                rect.left >= corner.right &&
                rect.right <= box.right &&
                rect.top >= box.top &&
                rect.bottom <= box.bottom,
            );
          const overlap = visible.some(
            ({ rect }) =>
              rect.left < today.right && rect.right > today.left && rect.top < today.bottom && rect.bottom > today.top,
          );
          return { labels: visible.map(({ label }) => label), overlap };
        });
        assert.ok(dates.labels.length >= (width === 320 ? 1 : 2), `Zoom shows ${dates.labels.length} full date labels`);
        assert.equal(dates.overlap, false, "Date labels clear Today");
        if (width !== 320)
          assert.ok(dates.labels.includes("5"), `Monday Oct 5 is visible after Sunday Oct 4: ${dates.labels}`);
      }
      if (touch) {
        assert.ok(await chart.locator(".deal-plan-footer").evaluate((node) => node.scrollHeight <= node.clientHeight));
        const footer = required(await chart.locator(".deal-plan-footer").boundingBox());
        const nav = required(await page.locator(".app-phone-navigation").boundingBox());
        assert.ok(
          footer.y + footer.height <= nav.y - 8,
          `legend ends ${footer.y + footer.height - nav.y}px below the menu top`,
        );
        assert.equal(Math.round(required(await groups.first().boundingBox()).height), 80);
        const tools = await page.locator("#boardTimelineTools :is(select,button)").evaluateAll((nodes) =>
          nodes.map((node) => {
            const { top, width, height } = node.getBoundingClientRect();
            return { top, width, height };
          }),
        );
        assert.ok(
          tools.every((tool) => tool.height >= 44 && tool.width >= 44),
          JSON.stringify(tools),
        );
        if (width === 390) {
          assert.equal(new Set(tools.map((tool) => tool.top)).size, 1, JSON.stringify(tools));
          const bottom = await scroller.evaluate((node) => node.getBoundingClientRect().bottom);
          const fifth = required(await groups.nth(4).boundingBox());
          assert.ok(fifth.y + fifth.height <= bottom + 0.5, JSON.stringify({ fifth, bottom }));
        }
        await t.test("Updated and its refresh target clear the bottom menu", async () => {
          const status = required(await page.locator("#appStatusLine").boundingBox());
          assert.ok(
            status.y + status.height <= nav.y,
            `Updated ends ${status.y + status.height - nav.y}px below the menu top`,
          );
          assert.ok(nav.y - status.y - status.height <= 1, "the status line sits flush above the bottom menu");
          const refresh = required(
            await page
              .locator("#appStatusLine :is(.app-status-refresh, #appSyncRefresh):not([hidden])")
              .first()
              .boundingBox(),
          );
          assert.ok(
            refresh.y + refresh.height <= nav.y,
            `Refresh target ends ${refresh.y + refresh.height - nav.y}px below the menu top`,
          );
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight),
            "the Timeline phone page rests without a sliced footer",
          );
        });
        await t.test("a scroll cue shows while later dates lie to the right", async () => {
          const cue = () =>
            chart.locator(".timeline-head").evaluate(async (node) => {
              await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              const style = getComputedStyle(node, "::after");
              return { display: style.display, image: style.backgroundImage, events: style.pointerEvents };
            });
          await scrollTo(0);
          const span = await scroller.evaluate((node) => node.scrollWidth);
          assert.deepEqual(
            await cue(),
            { display: "grid", image: "none", events: "none" },
            "a flat cue shows while dates lie to the right",
          );
          const under = await scroller.evaluate((node) => {
            const style = getComputedStyle(
              ((value) => {
                if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                return value;
              })(node.querySelector(".timeline-head")),
              "::after",
            );
            const right = node.getBoundingClientRect().left + node.clientWidth;
            const left = right - parseFloat(style.inlineSize);
            return [
              ...node.querySelectorAll(
                ".timeline-date:not([data-covered]), .timeline-month > span:not([data-covered])",
              ),
            ]
              .map((t) => t.getBoundingClientRect())
              .filter((t) => t.right > left + 0.5 && t.left < right).length;
          });
          assert.equal(under, 0, "no date label shows under the scroll cue");
          await scrollTo(span);
          await page.waitForFunction(
            () =>
              getComputedStyle(
                ((value) => {
                  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                  return value;
                })(document.querySelector(".timeline-head")),
                "::after",
              ).display === "none",
          );
          assert.equal(await scroller.evaluate((node) => node.scrollWidth), span, "the cue never widens the chart");
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
          await scrollTo(0);
        });
        assert.deepEqual(
          await practiceLabels
            .locator(".timeline-name-text")
            .evaluateAll((nodes) =>
              nodes.filter((node) => node.scrollHeight > node.clientHeight + 1).map((node) => node.textContent),
            ),
          [],
        );
        const name = primary.locator(".timeline-name-text");
        const textHeight = await name.evaluate((node) => {
          const line = parseFloat(getComputedStyle(node).lineHeight);
          return { height: node.getBoundingClientRect().height, line };
        });
        assert.ok(textHeight.height > textHeight.line && textHeight.height <= 2 * textHeight.line + 0.5);
        assert.ok(required(await primary.boundingBox()).height >= 44);
        for (const name of ["Example deal 1", "Example deal 10", ...practiceNames]) {
          const link = chart.getByRole("link", { name, exact: true });
          const layout = await link.evaluate((node) => {
            const row = ((value) => {
              if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
              return value;
            })(node.closest(".timeline-group"));
            const label = node.getBoundingClientRect();
            const nameText = ((value) => {
              if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
              return value;
            })(node.querySelector(".timeline-name-text")).getBoundingClientRect();
            const phase = ((value) => {
              if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
              return value;
            })(row.querySelector(".timeline-when")).getBoundingClientRect();
            const nextName = row.nextElementSibling?.querySelector(".timeline-name-text")?.getBoundingClientRect();
            const bounds = row.getBoundingClientRect();
            return {
              clipped: node.scrollWidth > node.clientWidth,
              labelTop: label.top,
              labelBottom: label.bottom,
              phaseTop: phase.top,
              phaseBottom: phase.bottom,
              top: bounds.top,
              bottom: bounds.bottom,
              nameGap: phase.top - nameText.bottom,
              nextNameGap: nextName ? nextName.top - phase.bottom : null,
              divider: getComputedStyle(
                ((value) => {
                  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                  return value;
                })(row.querySelector(".timeline-label")),
              ).boxShadow,
            };
          });
          assert.ok(
            !layout.clipped &&
              layout.top <= layout.labelTop + 0.5 &&
              layout.labelBottom <= layout.phaseTop + 0.5 &&
              layout.phaseBottom <= layout.bottom + 0.5,
            JSON.stringify(layout),
          );
          assert.ok(layout.nameGap <= 4, `${name} is ${layout.nameGap}px above its phase`);
          if (layout.nextNameGap !== null)
            assert.ok(layout.nextNameGap >= 8, `${name}'s phase is ${layout.nextNameGap}px from the next name`);
          assert.ok(layout.divider.includes("0px -1px 0px"), `${name}'s label has no bottom divider`);
        }
      } else {
        await page.locator("#boardTimelineTools").getByRole("button", { name: "Today", exact: true }).waitFor();
        // Reserve the space that a non-overlay scrollbar uses inside the chart box.
        await page.addStyleTag({
          content: "#boardTimeline .timeline-scroll { border-block-end: 12px solid transparent; }",
        });
        const bounds = await groups.evaluateAll(async (rows) => {
          await document.fonts.ready;
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const scroller = ((value) => {
            if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
            return value;
          })(
            ((value) => {
              if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
              return value;
            })(rows[0]).closest(".timeline-scroll"),
          );
          const scroll = scroller.getBoundingClientRect();
          const visibleTop = ((value) => {
            if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
            return value;
          })(scroller.querySelector(".timeline-head")).getBoundingClientRect().bottom;
          const visibleBottom = scroll.top + scroller.clientTop + scroller.clientHeight;
          const boxes = rows.map((row) => row.getBoundingClientRect());
          return {
            first: Math.round(
              ((value) => {
                if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
                return value;
              })(boxes[0]).top,
            ),
            fullyVisible: boxes.filter((row) => row.top >= visibleTop - 0.5 && row.bottom <= visibleBottom + 0.5)
              .length,
            borderBottom: scroll.bottom,
            visibleTop,
            visibleBottom,
            scrollTop: scroller.scrollTop,
          };
        });
        assert.ok(bounds.borderBottom - bounds.visibleBottom >= 11.5, JSON.stringify(bounds));
        assert.equal(bounds.first, 160, JSON.stringify(bounds));
        // The chart shares the fixed-height workspace with Add deal and the freshness footer.
        assert.equal(bounds.fullyVisible, { 1280: 10, 1440: 16, 1920: 21 }[width], JSON.stringify(bounds));
        assert.ok(bounds.borderBottom <= height, JSON.stringify(bounds));
        for (const region of [scroller, chart.locator(".deal-plan-list")]) {
          const reached = await region.evaluate((node) => {
            node.scrollTop = node.scrollHeight;
            const end = Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop) <= 1;
            node.scrollTop = 0;
            return end;
          });
          assert.equal(reached, true);
        }
      }
      assert.equal(
        await chart.locator(".timeline-scroll").evaluate((node) => node.scrollWidth > node.clientWidth),
        true,
      );
      if (touch) await chart.getByRole("button", { name: "Show rows for Example deal 20", exact: true }).tap();
      assert.equal(await chart.getByRole("button", { name: "Sign the lease", exact: true }).count(), 0);
      const disclosure = chart.getByRole("button", { name: /Show rows for Example active deal/ });
      assert.match(required(await disclosure.getAttribute("aria-describedby")), /-dates-d14$/);
      if (touch) {
        assert.ok(
          required(await disclosure.boundingBox()).width >= 44 && required(await disclosure.boundingBox()).height >= 44,
        );
        await disclosure.tap();
      } else {
        await disclosure.focus();
        await page.keyboard.press("Enter");
      }
      await chart.getByRole("button", { name: "Sign the lease", exact: true }).first().waitFor();
      const zoom = page.getByRole("button", { name: touch ? "Week" : "Month", exact: true });
      await zoom.click();
      assert.equal(await zoom.getAttribute("aria-pressed"), "true");
      await page.setViewportSize({ width: width - 8, height });
      assert.deepEqual((await captions()).problems, []);
      await page.setViewportSize({ width, height });
      await disclosure.click();
      await mkdir(new URL("out/test-artifacts/", root), { recursive: true });
      await page.screenshot({
        path: new URL(`out/test-artifacts/deals-timeline-${width}-${theme}.png`, root).pathname,
      });
      if (touch) {
        await chart.getByRole("link", { name: /Example active deal with a longer heading/ }).click();
        const title = page.getByRole("heading", { name: longDealName });
        await title.waitFor();
        const bounds = await title.evaluate((node) => ({
          height: node.clientHeight,
          contentHeight: node.scrollHeight,
          width: node.clientWidth,
          contentWidth: node.scrollWidth,
          lineHeight: getComputedStyle(node).lineHeight,
        }));
        if (width === 390)
          assert.ok(
            bounds.height === bounds.contentHeight && bounds.width === bounds.contentWidth,
            JSON.stringify(bounds),
          );
        assert.equal(new URL(page.url()).searchParams.get("deal"), "d14");
        await page.getByRole("button", { name: "Back to deals", exact: true }).click();
        await page.waitForURL((url) => url.searchParams.get("view") === "timeline" && !url.searchParams.has("deal"));
        await chart.waitFor();
      }
    });

test("Plan row and milestone clicks center dates, expanding a folded phase beyond the opening scale", async (t) => {
  const { page } = await open(t, { width: 1280, height: 760 });
  const far = {
    id: "rent",
    kind: "critical_date",
    phase: "research",
    label: "Rent start",
    status: "open",
    at_risk: false,
    on: "2030-04-01",
  };
  const phase = {
    phase: "research",
    from_on: "2026-09-01",
    to_on: "2026-10-02",
    expected_from_on: null,
    expected_to_on: null,
  };
  await providePlan(page, { ...plan, phases: [phase, planPhase], rows: [...planRows, far] });
  await page.getByRole("tab", { name: "Plan", exact: true }).click();
  const chart = page.locator("#workspace-plan .timeline");
  const centered = (selector: string) =>
    page.waitForFunction(
      (selector) => {
        const mark = document.querySelector(selector)?.getBoundingClientRect();
        const chart = document.querySelector("#workspace-plan .timeline-scroll")?.getBoundingClientRect();
        const corner = document.querySelector("#workspace-plan .timeline-corner")?.getBoundingClientRect();
        return (
          mark && chart && corner && Math.abs((mark.left + mark.right) / 2 - (corner.right + chart.right) / 2) < 35
        );
      },
      selector,
      { timeout: 3000 },
    );
  await page.getByRole("tabpanel", { name: "Plan" }).getByRole("button", { name: "Day", exact: true }).click();
  await chart.locator(".timeline-scroll").evaluate((node) => (node.scrollLeft = 0));
  await chart.locator('[data-row="step:sample"] .timeline-name').click();
  await page.getByRole("region", { name: "Call about the lease" }).waitFor();
  await centered('#workspace-plan [data-row="step:sample"] .timeline-bar');
  await page.getByRole("button", { name: "Close item", exact: true }).click();
  await chart.locator('[data-group="research"] button[aria-expanded="false"]').waitFor();
  await page.getByRole("tabpanel", { name: "Plan" }).getByRole("button", { name: "Month", exact: true }).click();
  await page
    .locator("#workspace-plan .deal-plan-list")
    .getByRole("button", { name: /Rent start/ })
    .click();
  await centered('#workspace-plan [data-row="rent"] .timeline-diamond');
  assert.equal(await chart.locator('[data-row="rent"]').getAttribute("data-highlighted"), "");
  assert.equal(
    await page
      .getByRole("tabpanel", { name: "Plan" })
      .getByRole("button", { name: "Week", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
});

test("Plan indents tour preparations and counts their implied completion, preserving recorded status", async (t) => {
  const { page } = await open(t);
  const phase = { ...planPhase, phase: "site_selection" };
  const todo = (id: string, label: string, state = "not_recorded", settlement?: unknown) => ({
    id,
    label,
    state,
    kind: "todo",
    phase: "site_selection",
    typical_days: null,
    settlement,
  });
  const rows: PlanRow[] = [
    todo("survey", "Market survey"),
    todo("pick", "Pick tour sites"),
    todo("access", "Confirm tour access", "skipped", {
      state: "partner_skipped",
      todo_key: "access",
      skip_reason: "Synthetic skip",
    }),
    todo("tour_notes", "Tours and tour notes", "finished"),
  ];
  required(rows[3]).to_on = null;
  required(rows[3]).from_on = null;
  await providePlan(page, { ...plan, phases: [phase], rows, arrows: [], expected_signing_on: null });
  await page.getByRole("tab", { name: "Plan", exact: true }).click();
  const chart = page.locator("#workspace-plan .timeline");
  await chart.locator('[data-group="site_selection"] button[aria-expanded="false"]').click({ timeout: 3000 });
  const prep = chart.locator('[data-row="pick"]');
  await prep.locator(".timeline-glyph-check").waitFor({ timeout: 3000 });
  const order = ["survey", "tour_notes", "pick", "access"];
  assert.deepEqual(await chart.locator("[data-row]").evaluateAll((rows) => rows.map((row) => row.dataset.row)), order);
  assert.match(await renderedText(prep), /Checked/);
  assert.ok(
    required(await prep.locator(".timeline-name").boundingBox()).x >
      required(await chart.locator('[data-row="tour_notes"] .timeline-name').boundingBox()).x,
  );
  assert.match(await renderedText(chart.locator('[data-row="access"]')), /Skipped/);
  assert.match(await renderedText(chart.locator('[data-row="survey"]')), /not recorded/);
  assert.match(await renderedText(chart.locator('[data-group="site_selection"]')), /2 of 4/);
  await page.setViewportSize({ width: 390, height: 844 });
  const items = page.getByRole("list", { name: "Plan items" }).locator("[data-plan-item]");
  await items.first().waitFor();
  assert.deepEqual(await items.evaluateAll((rows) => rows.map((row) => row.dataset.planItem)), order);
});

test("a pointer drag previews and saves an expected to-do date, and Typical lengths uses the measured days", async (t) => {
  const { page } = await open(t, { width: 1440, height: 900 });
  const own: Record<string, unknown>[] = [];
  const lengths: Record<string, unknown>[] = [];
  await page.route("**/api/engine/deals/d14/plan-dates", async (route) => {
    own.push(route.request().postDataJSON());
    await route.fulfill({ json: { base_version: 1, previous_on: null } });
  });
  await page.route("**/api/engine/typical-lengths*", async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: {
          items: [
            {
              phase: "legal",
              todo: "review",
              label: "Review the lease",
              days: 7,
              base_version: 5,
              measured_days: 9,
              measured_count: 5,
            },
          ],
        },
      });
    lengths.push(route.request().postDataJSON());
    await route.fulfill({ json: { days: 9, base_version: 6 } });
  });
  const tab = await showPlan(page, { canSave: true, zoom: "Week" });
  const grip = tab.getByRole("button", { name: "Change date for Sign the lease" });
  await grip.scrollIntoViewIfNeeded();
  const { x, y, width, height } = required(await grip.boundingBox());
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 + 24, y + height / 2);
  await tab.getByText("Mon, Oct 19", { exact: true }).waitFor();
  assert.equal(await tab.locator(".timeline-drag-original").count(), 1);
  assert.equal(own.length, 0);
  await page.mouse.up();
  await page
    .locator("#workspacePlanStatus")
    .getByText("Sign the lease expected by Oct 19. What follows moved with it.")
    .waitFor();
  assert.deepEqual(
    own.map(({ todo, target_on, base_version }) => [todo, target_on, base_version]),
    [["sign", "2026-10-19", 0]],
  );
  await page.setViewportSize({ width: 1024, height: 768 });
  const typical = tab.getByRole("button", { name: "Typical lengths", exact: true });
  await typical.click();
  const controls = await tab.locator(".timeline-tools").evaluate((node) =>
    [...node.querySelectorAll("button")].map((button) => {
      const { left, right } = button.getBoundingClientRect();
      return {
        label: button.textContent,
        visible:
          left >= node.getBoundingClientRect().left &&
          right <= node.getBoundingClientRect().right &&
          button.scrollWidth <= button.clientWidth,
      };
    }),
  );
  assert.ok(controls.find((control) => control.label === "Typical lengths")?.visible, JSON.stringify(controls));
  const pane = tab.getByRole("region", { name: "Typical lengths" });
  const header = pane.locator("header");
  assert.equal(await header.evaluate((node) => getComputedStyle(node).position), "sticky");
  const field = required(await pane.getByLabel("Review the lease days").boundingBox());
  const save = required(await pane.getByRole("button", { name: "Save", exact: true }).boundingBox());
  assert.ok(Math.abs(field.y + field.height / 2 - (save.y + save.height / 2)) < 2, JSON.stringify({ field, save }));
  await tab.getByRole("button", { name: "Use measured", exact: true }).click();
  await page.locator("#workspacePlanStatus").getByText("Review the lease saved.").waitFor();
  assert.deepEqual(
    lengths.map(({ days, base_version }) => [days, base_version]),
    [[9, 5]],
  );
});

for (const [width, height] of [
  [1280, 640],
  [1440, 900],
] as const) {
  test(`closing a Plan selection keeps Milestones and restores bar focus at ${width}x${height}`, async (t) => {
    const { page, errors } = await open(t, { width, height });
    const tab = await showPlan(page, { canSave: true, zoom: "Week" });
    const milestones = tab.locator(".deal-plan-list");
    await milestones.getByRole("heading", { name: "Milestones", exact: true }).waitFor();
    assert.equal(await milestones.isVisible(), true);
    const bar = tab.locator('[data-row="step:sample"] .timeline-bar');
    await bar.click();
    const detail = tab.getByRole("region", { name: "Call about the lease" });
    await detail.waitFor();
    assert.equal(await milestones.isVisible(), true, "Milestones stay above the chart beside an open item");
    await detail.getByRole("button", { name: "Close item", exact: true }).click();
    assert.equal(await detail.count(), 0);
    assert.equal(await milestones.isVisible(), true, "closing restores Milestones");
    assert.equal(
      await bar.evaluate((node) => node === document.activeElement),
      true,
      "closing restores focus to the bar",
    );
    await bar.click();
    await detail.waitFor();
    assert.equal(
      await bar.evaluate((node) => node === document.activeElement),
      true,
      "clicking a bar keeps focus on the bar",
    );
    await page.keyboard.press("Escape");
    assert.equal(await detail.count(), 0, "Escape from the focused bar closes the detail pane");
    assert.equal(await milestones.isVisible(), true, "Escape from the focused bar restores Milestones");
    assert.equal(
      await bar.evaluate((node) => node === document.activeElement),
      true,
      "Escape from the focused bar keeps focus on the bar",
    );
    await bar.click();
    await detail.waitFor();
    const grip = tab.getByRole("button", { name: "Change date for Sign the lease" });
    await grip.focus();
    await page.keyboard.press("ArrowRight");
    await tab.locator(".timeline-drag-original").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(
      await tab.locator(".timeline-drag-original").count(),
      0,
      "Escape cancels the active keyboard date edit",
    );
    assert.equal(await detail.count(), 1, "Escape cancels an active keyboard date edit before closing the detail pane");
    await detail.getByRole("button", { name: "Close item", exact: true }).focus();
    await page.keyboard.press("Escape");
    assert.equal(await detail.count(), 0);
    assert.equal(await milestones.isVisible(), true, "Escape restores Milestones");
    assert.equal(
      await bar.evaluate((node) => node === document.activeElement),
      true,
      "Escape restores focus to the bar",
    );
    assert.deepEqual(errors, []);
  });
}

const recordedPair = [
  {
    id: "early",
    kind: "todo",
    phase: "legal",
    label: "Order the survey",
    state: "finished",
    from_on: "2026-10-03",
    to_on: "2026-10-03",
  },
  {
    id: "late",
    kind: "todo",
    phase: "legal",
    label: "Review the survey",
    state: "finished",
    from_on: "2026-10-04",
    to_on: "2026-10-04",
  },
];
const pairArrows = [
  { from: "late", to: "early", at_risk: false },
  { from: "early", to: "late", at_risk: false },
];
const drawnLinks = (chart: Locator) =>
  chart
    .locator(".timeline-link")
    .evaluateAll((links) => links.map((link) => `${link.dataset.from}>${link.dataset.to}`).sort());

test("Plan opens a short deal at Day and never links a recorded item back to an earlier one, at any zoom", async (t) => {
  const { page, errors } = await open(t, { width: 1920, height: 1080 });
  await providePlan(page, {
    ...plan,
    phases: [{ ...planPhase, expected_to_on: null }],
    rows: recordedPair,
    arrows: pairArrows,
    expected_signing_on: null,
    forecast_gap: null,
  });
  await page.getByRole("tab", { name: "Plan", exact: true }).click();
  const tab = page.getByRole("tabpanel", { name: "Plan" });
  const chart = tab.locator(".timeline");
  await chart.locator(".timeline-link").first().waitFor();
  assert.equal(await chart.getAttribute("data-day-width"), "28", "a short deal opens at Day");
  for (const zoom of ["Day", "Week", "Month"]) {
    await tab.getByRole("group", { name: "Zoom" }).getByRole("button", { name: zoom, exact: true }).click();
    assert.deepEqual(await drawnLinks(chart), ["early>late"], zoom);
  }
  assert.deepEqual(errors, []);
});

test("Deals Timeline keeps every link between recorded items in an expanded deal", async (t) => {
  const { page, errors } = await open(t, { width: 1440, height: 900 });
  await page.evaluate(
    async ({ planPhase, recordedPair, pairArrows }) => {
      const { state }: { state: PipelineState } = await import(String("/js/ui-pipeline.generated.js"));
      const get = state.client.getBoard.bind(state.client);
      const timeline = {
        phase_spans: [planPhase],
        rows: recordedPair,
        arrows: pairArrows,
        dates: [],
        at_risk_count: 0,
        expected_signing_on: "2026-10-17",
        stale: null,
      };
      state.client.getBoard = async (...args: unknown[]) => {
        const board = await get(...args);
        return {
          ...board,
          board_from_engine: true,
          deals: ((value): { id: unknown; [key: string]: unknown }[] => {
            if (!Array.isArray(value)) throw new Error("board deals missing");
            return value.filter(
              (row): row is { id: unknown; [key: string]: unknown } => typeof row === "object" && row !== null,
            );
          })(board.deals)
            .filter((row) => row.id === "d14")
            .map((row) => ({ ...row, timeline })),
        };
      };
    },
    { planPhase, recordedPair, pairArrows },
  );
  await page.getByRole("button", { name: "Back to deals", exact: true }).click();
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.locator('#dealView [data-view="timeline"]').click();
  const chart = page.locator("#boardTimeline");
  await chart.getByRole("button", { name: /Show rows for/ }).click();
  await chart.locator(".timeline-link").first().waitFor();
  for (const zoom of ["Week", "Month"]) {
    await page.getByRole("button", { name: zoom, exact: true }).click();
    assert.deepEqual(await drawnLinks(chart), ["d14/early>d14/late", "d14/late>d14/early"], zoom);
  }
  assert.deepEqual(errors, []);
});
