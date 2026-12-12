import type { Browser } from "@e2e-dev/web";
import { expect as browserExpect, chromium, type Locator, type Page } from "@playwright/test";
import { expect, type JsonValue } from "e2e";
import { CHROMIUM_SAFETY_ARGS } from "../../scripts/chromium-safety-args.mjs";
import { FIXTURE_NOW, freezeClock } from "../../scripts/fixture-clock.ts";
import { examplePlaybook } from "../../test/fixtures/deal-playbook.synthetic.ts";
import {
  fullPortalId,
  fullPortalRoom,
  fullRequests,
  fullSharing,
  fullThread,
  fullTours,
} from "../fixtures/deal-client-portal-spatial.ts";
import { richDocumentsId, richDocumentsRoom } from "../fixtures/deal-documents-spatial.ts";
import { populatedTours as auditPopulatedTours } from "../fixtures/deal-tours-spatial.ts";
import {
  activePlanId,
  activePlanRoom,
  anniversaries,
  calendarMeetings,
  chat,
  chatTurns,
  fullActivityId,
  fullActivityRoom,
  fullActivityThread,
  fullDealId,
  fullDealRoom,
  fullPlanId,
  fullPlanRoom,
  homeCriticalDates,
  homeDashboard,
  homeHeavyDashboard,
  homeHeavyMeetings,
  homeMeetings,
  knowledgeRevisions,
  populatedDealId,
  populatedDealRoom,
  populatedTours,
  sparseActivityId,
  sparseActivityRoom,
  withBusyBoard,
  withFullBoard,
  withManyAccounts,
  withManySteps,
  withSparseBoard,
} from "../fixtures/spatial-records.ts";
import {
  focusRingContrast,
  isPhone,
  type Layout,
  measure,
  reverseTabCovers,
  seed,
  settled,
  spatialTest,
  stubJson,
} from "./spatial.ts";
import { textContrast } from "./support.mjs";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };

test.beforeEach(async ({ browser }) => {
  await browser.addInitScript(() => {
    const fixedTime = Date.parse("2026-12-03T18:00:00Z");
    globalThis.Date = new Proxy(Date, {
      construct: (target, args) => Reflect.construct(target, args.length ? args : [fixedTime]),
      apply: (target) => new target(fixedTime).toString(),
      get: (target, property, receiver) =>
        property === "now" ? () => fixedTime : Reflect.get(target, property, receiver),
    });
  });
});

/**
 * Budgets from flows B. `first` is the main view's first row, card or message;
 * `records` are the record rows, cards or messages whose area makes the data share.
 * A screen without a data budget only logs its share.
 */
type Budget = {
  id: string;
  path: string;
  first: string;
  records: string;
  firstRecord: number;
  data?: number;
  phoneChrome: number;
  prepare?: (app: App, browser: Browser) => Promise<void>;
};

// v2 chrome (master spec 1.3): the sheet's 8px inset, the 48px header and the 40px band put content at 96px.
const contentTop = 96;
// One heading row at the pointer's 44px reach: a list's group heading, a lane label or a weekday row.
const headingRow = 44;
// Flows B3's 200px for a deal tab's first record, below the sheet's 8px top margin (master spec 3.1).
const dealTop = 200 + 8;

const budgets: Budget[] = [
  {
    id: "B1 Home",
    path: "/",
    first: ".home-move-row",
    // Today's Schedule rows are data too, and so is the selected move's record in the focus column (master spec 3.2).
    records: ".home-workspace :is([data-inbox-row], .home-today-row, .home-tour, .home-focus .v2-pane-body)",
    firstRecord: contentTop + headingRow,
    data: 35,
    phoneChrome: 25,
    prepare: stubHome,
  },
  {
    id: "B2 Deals board",
    path: "/deals",
    first: ".kanban-card",
    records: ".kanban-card",
    // The board well's 12px padding, then each lane's label and count (master spec 3.3).
    firstRecord: contentTop + 12 + headingRow,
    data: 25,
    // Keep the 266px chrome budget on an 844px screen with a scrolling phase strip.
    phoneChrome: 31.6,
    prepare: busyBoard,
  },
  {
    id: "B3 Deal Overview",
    path: "/deals?deal=d14",
    first: "#workspace-overview :is(.critical-date, .deal-path-tile)",
    records: "#workspace-overview :is(.critical-date, .deal-path-tile, .deal-next-steps li)",
    firstRecord: dealTop,
    phoneChrome: 30,
  },
  {
    id: "B3 Deal Activity",
    path: "/deals?deal=d14&tab=activity",
    first: "#workspace-activity :is(.workspace-events > li, .activity-row:not([hidden]))",
    records: "#workspace-activity :is(.workspace-events > li, .activity-row:not([hidden]))",
    firstRecord: dealTop,
    data: 30,
    phoneChrome: 30,
  },
  dealTab(
    "Overview",
    "overview",
    "#workspace-overview :is(.dcc-phase, .dcc-step)",
    30,
    "#workspace-overview :is(.dcc-track, .dcc-panel)",
  ),
  dealTab(
    "Plan",
    "plan",
    "#workspace-plan :is(.timeline-row:has(.timeline-name):not(.timeline-group), .deal-plan-item)",
  ),
  dealTab("Activity", "activity", "#workspace-activity :is(.activity-row:not([hidden]), .workspace-events > li)", 30),
  dealTab("Tours", "tours", "#workspace-tours :is(.tour-plan, .past-tour)"),
  dealTab("Documents", "documents", "#workspace-documents :is(.deal-document-list li, [data-document-id])"),
  dealTab("Client portal", "client-portal", "#workspace-client-portal .deal-client-portal-preview"),
  {
    id: "B4 Ask Doc",
    path: `/doc-chats?mode=live&id=${chat.id}`,
    first: ".doc-chat__turns > li",
    records: ".doc-chat__turns > li",
    firstRecord: 160,
    data: 30,
    phoneChrome: 30,
    prepare: stubChat,
  },
  {
    id: "B5 Knowledge shelves",
    path: "/knowledge",
    // The library opens on a handful of shelf tiles that lead to the list, so their share is logged, not floored.
    first: ".knowledge-tiles li",
    records: ".knowledge-tiles li",
    firstRecord: contentTop + headingRow,
    phoneChrome: 25,
    prepare: seedKnowledge,
  },
  {
    id: "B5 Knowledge Playbook",
    path: "/knowledge?tab=playbook&mode=live",
    first: ".playbook-step",
    records: ".playbook-step",
    firstRecord: contentTop + headingRow,
    // A step is one 52px line in a lane, so the same playbook covers less of the screen, as B2's cards do.
    data: 30,
    phoneChrome: 25,
    prepare: stubPlaybook,
  },
  {
    id: "B6 Closing anniversaries",
    path: "/leases",
    first: "[aria-label='Closing anniversaries'] tbody tr",
    records: "[aria-label='Closing anniversaries'] tbody tr",
    firstRecord: contentTop + headingRow,
    data: 30,
    phoneChrome: 25,
    prepare: stubAnniversaries,
  },
  {
    id: "B7 National Accounts",
    path: "/deals?view=national&mode=live",
    first: "#accountGrid [data-account]",
    records: "#accountGrid [data-account]",
    firstRecord: contentTop + headingRow,
    // Four whole 280px tiles fill the row beside v2's 232px sidebar (master spec 3.1); the row scrolls to the rest.
    data: 18,
    phoneChrome: 25,
    prepare: stubAccounts,
  },
  {
    id: "B8 Calendar",
    path: "/calendar?mode=live",
    // A week with days, never the weekday label row; the phone opens on the agenda.
    first: '#calGrid:not([hidden])[aria-busy="false"] .cal-week:has(.cal-day), #calAgenda:not([hidden]) li',
    records: "#calGrid:not([hidden]) .cal-week:has(.cal-day), #calAgenda:not([hidden]) li",
    firstRecord: contentTop + headingRow,
    phoneChrome: 25,
    prepare: stubCalendar,
  },
  {
    id: "B9 Invoices",
    path: "/invoices",
    first: ".invoice-row",
    // The selected invoice's record in the pane beside the table is data too (master spec 3.5).
    records: ".invoice-row, #invoicePaneHost .v2-pane-body",
    // The 96px aging strip and the 32px table heading sit above the rows (master spec 1.3).
    firstRecord: contentTop + 96 + 32,
    data: 30,
    // Owner and count on row 1; full-width Search and Filter on row 2, putting the first invoice near 391px on an 844px screen.
    phoneChrome: 47,
  },
];

/** One tab of a deal with every tab populated; a tab with `data` also holds the desktop share floor. */
function dealTab(name: string, tab: string, records: string, data?: number, share = records): Budget {
  return {
    id: `B3 populated deal ${name}`,
    path: `/deals?deal=${populatedDealId}&tab=${tab}&mode=live`,
    first: records,
    records: share,
    firstRecord: dealTop,
    ...(data === undefined ? {} : { data }),
    // The pinned tabs leave 8px before the content on an 844px screen.
    phoneChrome: 31,
    prepare: stubDealRoom,
  };
}

/** A JSON-RPC reply to one App tool call, as the App Worker's /mcp answers it. */
async function stubTool(
  browser: Browser,
  tool: string,
  answer: (args: Record<string, JsonValue>) => JsonValue | undefined,
) {
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    const result = call.params?.name === tool ? answer(call.params.arguments ?? {}) : undefined;
    if (result === undefined) return route.fallback();
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
}
async function stubDealRoom(app: App, browser: Browser) {
  await stubRoom(app, browser, populatedDealId, populatedDealRoom, populatedTours);
}
async function stubFullDeal(app: App, browser: Browser) {
  await stubRoom(app, browser, fullDealId, fullDealRoom, { tours: [], past_tours: [] });
}
async function stubRoom(app: App, browser: Browser, id: string, room: JsonValue, tours: JsonValue) {
  await stubTool(browser, "get-deal-room", (args) => (args.deal === id ? room : undefined));
  await stubJson(app, browser, new RegExp(`/api/engine/deals/${id}/tours(\\?.*)?$`), tours);
  // The Worker marks the page when tours come from the Engine; the fixture server serves the page unmarked.
  await browser.addInitScript(() => {
    const mark = () => document.documentElement?.setAttribute("data-deal-tours-from-engine", "");
    mark();
    new MutationObserver(mark).observe(document, { childList: true });
  });
}
async function stubAccounts(_app: App, browser: Browser) {
  await stubTool(browser, "deal-room-board", () =>
    withManyAccounts({
      schema_version: "local-deals-board.v2",
      actor: "joe",
      as_of: new Date().toISOString(),
      deals: [],
      lost_deals: [],
      closed_deals: [],
      accounts: [],
    }),
  );
}

async function stubHome(app: App, browser: Browser, dashboard = homeDashboard, meetings = homeMeetings) {
  await seed(app, browser, "large");
  await stubJson(app, browser, /\/api\/engine\/home\/inbox\?view=dashboard/, dashboard);
  await stubJson(app, browser, "/api/engine/home/today", {
    ok: true,
    schema_version: "home-today.v1",
    today: "2026-12-03",
    viewer: "joe",
    meetings: { state: "ready", items: meetings },
    reminders: { state: "empty", late: [], upcoming: [] },
  });
}
/** Every Home tile over-full: more rows than any tile's frame holds. */
async function stubHeavyHome(app: App, browser: Browser) {
  await stubHome(app, browser, homeHeavyDashboard, homeHeavyMeetings);
  await stubJson(app, browser, /\/api\/engine\/calendar\/critical-dates/, homeCriticalDates);
}
async function busyBoard(app: App, browser: Browser) {
  await stubBoard(app, browser, withBusyBoard);
}
async function stubChat(app: App, browser: Browser) {
  await stubJson(app, browser, /\/api\/engine\/doc\/conversations(\?.*)?$/, {
    conversations: [chat],
    next_before: null,
  });
  await stubJson(app, browser, new RegExp(`/api/engine/doc/conversations/${chat.id}(\\?.*)?$`), {
    conversation: chat,
    turns: chatTurns,
  });
}
async function seedKnowledge(_app: App, browser: Browser) {
  await browser.addInitScript(
    (rows) => sessionStorage.setItem("doctorcre.fixture.knowledge", JSON.stringify({ revisions: rows })),
    knowledgeRevisions,
  );
}
async function stubCalendar(app: App, browser: Browser) {
  await seed(app, browser, "large");
  await stubJson(app, browser, /\/api\/engine\/calendar\/meetings\?/, calendarMeetings);
}
async function stubPlaybook(app: App, browser: Browser) {
  // A JSON round trip turns the typed playbook into the plain JSON the route serves.
  const playbook: JsonValue = withManySteps(JSON.parse(JSON.stringify(examplePlaybook())));
  await stubJson(app, browser, /\/api\/engine\/knowledge\/workflow-playbook/, playbook);
}
async function stubAnniversaries(app: App, browser: Browser) {
  await stubJson(app, browser, "/api/engine/closing-anniversaries", anniversaries);
}

for (const budget of budgets) {
  test(`${budget.id} meets its density budget`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    await budget.prepare?.(app, browser);
    await app.open(budget.path);
    await expect(browser.locator(budget.first).first()).toBeVisible();
    await settled(browser);
    const phone = await isPhone(browser);
    const first: Layout = await measure(browser, budget.first);
    const data: Layout = await measure(browser, budget.records);
    const round = (value: number | null) => (value === null ? "none" : value.toFixed(1));
    const report = `${budget.id} ${phone ? "phone" : "desktop"}: first ${round(first.firstRecord)}px, data ${round(data.dataShare)}%, chrome ${round(first.chrome)}%, page ${first.pageHeight}/${first.fold.height}px, overflow ${first.overflow}px`;
    expect(first.overflow, report).toBe(0);
    if (phone) {
      // The 68px deal title bar has 16px more room than the 52px shell title bar.
      const headerAllowance = budget.path.startsWith("/deals?deal=") ? 16 : 0;
      expect(first.firstRecord ?? Number.POSITIVE_INFINITY, report).toBeLessThanOrEqual(
        (first.fold.height * budget.phoneChrome) / 100 + headerAllowance,
      );
      return;
    }
    expect(first.firstRecord ?? Number.POSITIVE_INFINITY, report).toBeLessThanOrEqual(budget.firstRecord);
    expect(first.pageHeight, report).toBeLessThanOrEqual(first.fold.height);
    if (budget.data !== undefined) expect(data.dataShare, report).toBeGreaterThanOrEqual(budget.data);
  });
}

// The owner's rule for Home (2026-12-04): on a computer it never scrolls, however much it holds;
// its columns meet flush, keep their frames and scroll their own rows.
for (const [state, prepare] of [
  ["sparse", undefined],
  ["populated", stubHome],
  ["heavy", stubHeavyHome],
] as const)
  test(`B1 Home fills a computer screen without scrolling when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await prepare?.(app, browser);
    for (const viewport of [
      { width: 1280, height: 720 },
      { width: 1440, height: 900 },
      { width: 1920, height: 1080 },
    ]) {
      await browser.setViewport(viewport);
      await app.open("/");
      await expect(browser.locator(".home-move-row").first()).toBeVisible();
      await settled(browser);
      const fit = await homeFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectHomeFits(fit, report);
      // The columns reach the main region's padded edges: a wide screen leaves no empty gutter beside them.
      expect(fit.gutter, report).toBeLessThanOrEqual(1);
    }
  });

/** A sheet narrower than the day rail's room tucks Today's Schedule behind a header button. */
async function showSchedule(browser: Browser) {
  await expect(browser.locator(".home-move-row").first()).toBeVisible();
  const toggle = browser.locator('.home-schedule-toggle[aria-expanded="false"]');
  const tucked = await browser.evaluate(() => {
    const button = document.querySelector<HTMLElement>('.home-schedule-toggle[aria-expanded="false"]');
    return Boolean(button?.getClientRects().length);
  });
  if (tucked) await toggle.click();
}

type HomeFit = Awaited<ReturnType<typeof homeFit>>;
function homeFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const gridElement = document.querySelector(".home-workspace");
    const grid = gridElement?.getBoundingClientRect();
    const gaps = gridElement && getComputedStyle(gridElement);
    const halfRow = gaps ? (Number.parseFloat(gaps.rowGap) || 0) / 2 : 0;
    const halfColumn = gaps ? (Number.parseFloat(gaps.columnGap) || 0) / 2 : 0;
    const tiles = [...document.querySelectorAll(".home-workspace > *")]
      .filter((column) => getComputedStyle(column).position !== "absolute")
      .map((column) => column.getBoundingClientRect());
    // Each column owns half of the gap around it, so separated columns still tile the workspace without holes.
    const footprint = (tile: DOMRect) =>
      grid
        ? Math.max(0, Math.min(tile.right + halfColumn, grid.right) - Math.max(tile.left - halfColumn, grid.left)) *
          Math.max(0, Math.min(tile.bottom + halfRow, grid.bottom) - Math.max(tile.top - halfRow, grid.top))
        : 0;
    const box = slot?.getBoundingClientRect();
    const style = slot && getComputedStyle(slot);
    const left = box && style ? box.left + Number.parseFloat(style.paddingLeft) : 0;
    const right = box && style ? box.left + slot.clientWidth - Number.parseFloat(style.paddingRight) : 0;
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      gridBottom: grid ? grid.bottom - innerHeight : Number.POSITIVE_INFINITY,
      gridHeight: grid?.height ?? 0,
      gutter: grid ? Math.max(grid.left - left, right - grid.right) : Number.POSITIVE_INFINITY,
      spill: Math.max(0, ...tiles.map((tile) => tile.bottom - (grid?.bottom ?? 0))),
      // Columns and their shared gaps cover the workspace: an omitted column leaves a hole.
      cover: grid ? tiles.reduce((sum, tile) => sum + footprint(tile), 0) / (grid.width * grid.height) : 0,
    };
  });
}
function expectHomeFits(fit: HomeFit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(1);
  expect(fit.region, report).toBeLessThanOrEqual(1);
  expect(fit.gridBottom, report).toBeLessThanOrEqual(0);
  expect(fit.spill, report).toBeLessThanOrEqual(1);
  expect(fit.cover, report).toBeGreaterThanOrEqual(0.97);
}

test("B3 a phase tile's height follows its own content", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await app.open("/deals?deal=d14");
  await expect(browser.locator(".deal-path")).toBeVisible();
  const heights = await browser.evaluate(() => {
    // The path starts at the phase before the current one; earlier phases stay folded away.
    const tiles = [...document.querySelectorAll(".deal-path-tile")].filter((tile) => tile.checkVisibility());
    const longer = document.createElement("p");
    longer.textContent = "Example first to-do\nExample second to-do\nExample third to-do";
    longer.style.whiteSpace = "pre-line";
    tiles[0]?.append(longer);
    return tiles.map((tile) => tile.getBoundingClientRect().height);
  });
  const [longest, ...rest] = heights;
  expect(rest.length, "the deal shows more than one phase tile").toBeGreaterThan(0);
  for (const height of rest) expect(height, JSON.stringify(heights)).toBeLessThan(longest ?? 0);
});

test("B3 Deal tab strip ends within 200px at 1280×640", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await browser.setViewport({ width: 1280, height: 640 });
  await app.open("/deals?deal=d14");
  await expect(browser.locator(".workspace-tab").first()).toBeVisible();
  const bottom = await browser.evaluate(
    () => document.getElementById("workspaceTabs")?.getBoundingClientRect().bottom ?? Number.POSITIVE_INFINITY,
  );
  expect(bottom).toBeLessThanOrEqual(200);
});

// The owner's rule for Deal Overview (2026-12-04): on a computer the page never scrolls, however full the deal.
// The dates band, the path and the work panes form one flush surface from edge to edge; each pane scrolls itself.
const fullDealPath = `/deals?deal=${fullDealId}&tab=overview&mode=live`;
// An Engine deal opens on the Command Center; a deal read without it keeps the Overview grid.
const overviewPanes = ":is(.deal-overview-grid, .dcc-body)";
const fullDealReady = '.dcc-phase[aria-selected="true"]';
for (const [state, path, prepare] of [
  ["sparse", "/deals?deal=d14", undefined],
  ["full", fullDealPath, stubFullDeal],
] as const)
  test(`B3 Deal Overview fills a computer screen without scrolling when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await prepare?.(app, browser);
    for (const viewport of [
      { width: 1024, height: 768 },
      { width: 1280, height: 720 },
      { width: 1440, height: 900 },
      { width: 1920, height: 1080 },
    ]) {
      await browser.setViewport(viewport);
      await app.open(path);
      await expect(browser.locator(`${overviewPanes} > :last-child`)).toBeVisible();
      if (state === "full") await expect(browser.locator(fullDealReady)).toBeVisible();
      await settled(browser);
      const fit = await overviewFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectOverviewFits(fit, report);
      // The surface reaches the main region's padded edges: a wide screen leaves no empty gutter.
      expect(fit.gutter, report).toBeLessThanOrEqual(1);
    }
  });

// Opening a form or a list grows its own pane's scroll, never the page or a neighbouring pane.
// The Command Center keeps its forms in dialogs; Edit details opens the deal's dates and path over it.
for (const [state, path, prepare, disclosures] of [
  ["full", fullDealPath, stubFullDeal, [[".dcc-stand-head .dcc-link", "#dealDetailsDialog[open]"]]],
  ["sparse", "/deals?deal=d14", undefined, [["#detailNextStepEditor > summary", "#detailNextStepEditor[open]"]]],
] as const)
  test(`B3 Deal Overview keeps open disclosures inside their panes when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await prepare?.(app, browser);
    await browser.setViewport({ width: 1280, height: 720 });
    await app.open(path);
    await expect(browser.locator(`${overviewPanes} > :last-child`)).toBeVisible();
    await settled(browser);
    const before = await overviewFit(browser);
    for (const [opener, opened] of disclosures) {
      await browser.locator(opener).click();
      await expect(browser.locator(opened)).toBeAttached();
    }
    await settled(browser);
    const fit = await overviewFit(browser);
    const report = `${state} open disclosures 1280x720: ${JSON.stringify(fit)}`;
    expectOverviewFits(fit, report);
    expect(fit.panes, report).toEqual(before.panes);
    // An opened form scrolls inside its own pane, never the page.
    expect(fit.scrolling, report).toBeGreaterThanOrEqual(before.scrolling);
  });

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`B3 Deal Overview holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    await stubFullDeal(app, browser);
    if (!(await isPhone(browser))) await browser.setViewport({ width: 1440, height: 900 });
    await app.open(fullDealPath);
    await expect(browser.locator(fullDealReady)).toBeVisible();
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    await settled(browser);
    // Edit details holds the deal's dates and path; the Add critical date panel's fields are Overview fields too.
    await browser.locator(".dcc-stand-head .dcc-link").click();
    await expect(
      browser.locator(`#dealDetailsDialog .deal-path-tile[data-place="current"] [data-todo]`).first(),
    ).toBeVisible();
    await browser.locator('#workspace-overview [popovertarget="addDatePanel"]').first().click();
    await expect(browser.locator("#addDatePanel #criticalDateKind")).toBeVisible();
    await browser.evaluate(async () => {
      const panel = document.getElementById("addDatePanel");
      await Promise.all((panel?.getAnimations({ subtree: true }) ?? []).map((run) => run.finished.catch(() => null)));
      return null;
    });
    const { text, marks } = await overviewContrast(browser);
    expect(text, "text under 4.5:1").toEqual([]);
    expect(marks, "controls, checkboxes, fields and fold cues under 3:1").toEqual([]);
  });

test("B3 Deal Overview reads top to bottom on a phone", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubFullDeal(app, browser);
  await app.open(fullDealPath);
  await expect(browser.locator(fullDealReady)).toBeVisible();
  await settled(browser);
  const phone = await browser.evaluate(() => {
    const rows = (selector: string) =>
      new Set([...document.querySelectorAll(selector)].map((node) => Math.round(node.getBoundingClientRect().top)))
        .size;
    // The design's phone order: the phases, the work, then the deal's context.
    const tops = [".dcc-track", ".dcc-playbook", '.dcc-col[aria-label="Deal context"]'].map(
      (selector) => document.querySelector(selector)?.getBoundingClientRect().top ?? 0,
    );
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      tabRows: rows("#workspaceTabs > .workspace-tab:not([hidden])"),
      factRows: rows("#workspaceFacts dd"),
      standGap:
        (document.querySelector(".dcc-stand h2")?.getBoundingClientRect().top ?? 0) -
        Math.max(...[...document.querySelectorAll(".dcc-phase")].map((node) => node.getBoundingClientRect().bottom)),
      ordered: tops.every((top, index) => index === 0 || top > (tops[index - 1] ?? 0)),
      adds: [...document.querySelectorAll("button, a")].filter(
        (node) => node.checkVisibility() && /^(\+|Add|Quick add)$/.test(node.getAttribute("aria-label") ?? ""),
      ).length,
    };
  });
  const report = JSON.stringify(phone);
  expect(phone.sideways, report).toBeLessThanOrEqual(0);
  // Tabs keep one line and scroll sideways; the six facts wrap into at most three lines of two, so none is cut off.
  expect(phone.tabRows, report).toBe(1);
  expect(phone.factRows, report).toBeLessThanOrEqual(3);
  expect(phone.standGap, report).toBeGreaterThanOrEqual(20);
  expect(phone.standGap, report).toBeLessThanOrEqual(24);
  expect(phone.ordered, report).toBe(true);
  expect(phone.adds, report).toBeLessThanOrEqual(1);
});

test("B3 Deal Overview keeps reverse-tabbed controls below the pinned deal header on a phone", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubFullDeal(app, browser);
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 320, height: 568 },
    { width: 700, height: 900 },
    { width: 740, height: 390 },
  ]) {
    await browser.setViewport(viewport);
    await app.open(fullDealPath);
    await expect(browser.locator(fullDealReady)).toBeVisible();
    await settled(browser);
    const walk = await reverseTabCovers(browser, "#workspace-overview");
    const report = `${viewport.width}x${viewport.height}`;
    expect(walk.visited, report).toBeGreaterThan(10);
    expect(walk.covered, report).toEqual([]);
  }
});

test("B3 Deal Overview keeps reverse-tabbed controls below each pane's heading on a computer", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubFullDeal(app, browser);
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
  ]) {
    await browser.setViewport(viewport);
    await app.open(fullDealPath);
    await expect(browser.locator(fullDealReady)).toBeVisible();
    await settled(browser);
    const walk = await reverseTabCovers(browser, "#workspace-overview");
    const report = `${viewport.width}x${viewport.height}`;
    expect(walk.visited, report).toBeGreaterThan(10);
    expect(walk.covered, report).toEqual([]);
  }
});

type OverviewFit = Awaited<ReturnType<typeof overviewFit>>;
function overviewFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const surface = document.getElementById("workspace-overview")?.getBoundingClientRect();
    const grid = document.querySelector(".deal-overview-grid, .dcc-body")?.getBoundingClientRect();
    const panes = [...document.querySelectorAll(":is(.deal-overview-grid, .dcc-body) > *")];
    const boxes = panes.map((pane) => pane.getBoundingClientRect());
    const box = slot?.getBoundingClientRect();
    const style = slot && getComputedStyle(slot);
    const left = box && style ? box.left + Number.parseFloat(style.paddingLeft) : 0;
    const right = box && style ? box.left + slot.clientWidth - Number.parseFloat(style.paddingRight) : 0;
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      surfaceBottom: surface ? surface.bottom - innerHeight : Number.POSITIVE_INFINITY,
      gutter: surface ? Math.max(surface.left - left, right - surface.right) : Number.POSITIVE_INFINITY,
      spill: Math.max(0, ...boxes.map((pane) => pane.bottom - (grid?.bottom ?? 0))),
      // Panes cover the grid but for their hairline seams: a missing pane leaves no hole.
      cover: grid ? boxes.reduce((sum, pane) => sum + pane.width * pane.height, 0) / (grid.width * grid.height) : 0,
      paneHeight: Math.min(...boxes.map((pane) => pane.height)),
      panes: boxes.map((pane) => [pane.x, pane.y, pane.width, pane.height].map(Math.round)),
      scrolling: panes.filter((pane) => pane.scrollHeight > pane.clientHeight).length,
      clipped: [
        ...document.querySelectorAll(
          "#workspace-overview :is(:is(.deal-overview-grid, .dcc-body) :is(h2, h3), .critical-date > h3 > *)",
        ),
      ]
        .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent),
    };
  });
}
function expectOverviewFits(fit: OverviewFit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(1);
  expect(fit.region, report).toBeLessThanOrEqual(1);
  expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
  expect(fit.spill, report).toBeLessThanOrEqual(1);
  expect(fit.cover, report).toBeGreaterThanOrEqual(0.97);
  expect(fit.paneHeight, report).toBeGreaterThanOrEqual(150);
  expect(fit.clipped, report).toEqual([]);
}

/** Text against its backdrop, and the edges of controls, fields, checkboxes and fold cues against their pane. */
function overviewContrast(browser: Browser) {
  return browser.evaluate(() => {
    const channels = (color: string) => {
      const probe = document.createElement("canvas").getContext("2d");
      if (!probe) return [0, 0, 0, 0];
      probe.fillStyle = "#000";
      probe.fillStyle = color;
      probe.clearRect(0, 0, 1, 1);
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data].map((value, index) => (index === 3 ? value / 255 : value));
    };
    const over = ([r, g, b, a]: number[], [br, bg, bb]: number[]) => [
      (r ?? 0) * (a ?? 1) + (br ?? 0) * (1 - (a ?? 1)),
      (g ?? 0) * (a ?? 1) + (bg ?? 0) * (1 - (a ?? 1)),
      (b ?? 0) * (a ?? 1) + (bb ?? 0) * (1 - (a ?? 1)),
      1,
    ];
    const backdrop = (node: Element | null): number[] => {
      if (!node) return channels(getComputedStyle(document.body).backgroundColor);
      const own = channels(getComputedStyle(node).backgroundColor);
      return (own[3] ?? 0) >= 1 ? own : over(own, backdrop(node.parentElement));
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.slice(0, 3).map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const ratio = (front: number[], back: number[]) => {
      const [high, low] = [luminance(over(front, back)), luminance(back)].sort((a, b) => b - a);
      return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
    };
    const root = document.getElementById("workspace-overview");
    const text = [...(root?.querySelectorAll("*") ?? [])]
      .filter(
        (node) =>
          node.checkVisibility() &&
          !node.closest(".sr-only, [aria-hidden='true'], :disabled") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const edge = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
    const marks = [
      ...[...document.querySelectorAll(".deal-overview-grid > *")].map(
        (pane) =>
          ["fold cue", edge(pane.firstElementChild ?? pane, getComputedStyle(pane, "::after").borderTopColor)] as const,
      ),
      ...[...(root?.querySelectorAll("[data-todo] summary") ?? [])].map(
        (box) => ["to-do mark", edge(box, getComputedStyle(box, "::before").borderTopColor)] as const,
      ),
      ...[
        ...(root?.querySelectorAll(
          ":is(.deal-overview-grid, #addDatePanel) :is(textarea, select, input:not([type='hidden']))",
        ) ?? []),
      ]
        .filter((field) => field.checkVisibility())
        .map((field) => [`${field.tagName} edge`, edge(field, getComputedStyle(field).borderTopColor)] as const),
      [
        "focus ring",
        edge(
          root?.querySelector(".deal-overview-grid, .dcc-body") ?? document.body,
          getComputedStyle(document.documentElement).getPropertyValue("--focus-ring"),
        ),
      ] as const,
    ]
      .filter(([, value]) => value < 3)
      .map(([name, value]) => `${name} ${value.toFixed(2)}`);
    return { text, marks };
  });
}

test("B8 Calendar shows the whole month on a computer and opens on the agenda on a phone", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await app.open("/calendar");
  await expect(browser.locator("#calGrid, #calAgenda").first()).toBeAttached();
  if (await isPhone(browser)) {
    await expect(browser.locator("#calAgenda")).toBeVisible();
    return;
  }
  await expect(browser.locator(".cal-day-open").first()).toBeVisible();
  const lastWeek = await browser.evaluate(() =>
    Math.round(
      Math.max(...[...document.querySelectorAll(".cal-day-open")].map((day) => day.getBoundingClientRect().bottom)),
    ),
  );
  expect(lastWeek).toBeLessThanOrEqual(900);
});

test("B7 National Accounts fits account tiles and the add tile on one scrolling row", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await app.open("/deals?view=national");
  await expect(browser.locator("#accountGrid [data-account]").first()).toBeVisible();
  await expect(
    browser.locator("#accountGrid").getByRole("button", { name: "Add national account", exact: true }),
  ).toBeVisible();
  const layout = await browser.evaluate(() => {
    const grid = document.querySelector("#accountGrid");
    const tiles = Array.from(grid?.children ?? []);
    return {
      rows: new Set(tiles.map((tile) => Math.round(tile.getBoundingClientRect().top))).size,
      widths: tiles
        .filter((tile) => tile.hasAttribute("data-account"))
        .map((tile) => tile.getBoundingClientRect().width),
      gridWidth: grid?.clientWidth ?? 0,
      addLast: tiles.at(-1)?.hasAttribute("data-add-account") ?? false,
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  expect(layout.rows).toBe(1);
  expect(layout.addLast).toBe(true);
  expect(layout.overflow).toBe(0);
  expect(layout.widths.every((width) => width > 0 && width < layout.gridWidth)).toBe(true);
});

// The owner's rule for the Deals board (2026-12-04): on a computer the page never scrolls, however many deals it holds.
// Phase columns meet flush from edge to edge, run down to the Parked dock and scroll their own cards.
for (const [state, board] of [
  ["sparse", withSparseBoard],
  ["populated", undefined],
  ["heavy", withBusyBoard],
] as const)
  test(`B2 Deals board fills a computer screen without scrolling when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    if (board) await stubBoard(app, browser, board);
    for (const viewport of [
      { width: 1280, height: 720 },
      { width: 1440, height: 900 },
      { width: 1920, height: 1080 },
    ]) {
      await browser.setViewport(viewport);
      await app.open("/deals");
      await expect(browser.locator("#addDealOpen")).toBeVisible();
      await expect(browser.locator("#kanban .kanban-column .kanban-card").first()).toBeVisible();
      await settled(browser);
      // The sparse board must hold two local deals, or it measures an empty board.
      if (state === "sparse") expect(await browser.locator("#kanban .kanban-column .kanban-card").count()).toBe(2);
      const fit = await boardFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectBoardFits(fit, report);
      await expect(browser.locator("#kanban [data-add-to]")).toHaveCount(0);
      expect(fit.emptyWithoutHeading, report).toBe(0);
    }
  });

test("B2 Deals board keeps an open Closed and Parked inside a computer screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubBoard(app, browser, withFullBoard);
  const viewport = { width: 1280, height: 720 };
  await browser.setViewport(viewport);
  await app.open("/deals");
  await expect(browser.locator(".kanban-column .kanban-card").first()).toBeVisible();
  // Display options shows the Parked and Closed lanes beside the phases.
  await browser.locator("#dealDisplayOpen").click();
  // The Lanes choices are Parked, then Closed.
  const lanes = browser.locator('#dealDisplay .deals-checkbox-field [role="checkbox"]');
  await lanes.nth(0).click();
  await lanes.nth(1).click();
  await browser.keyboard.press("Escape");
  await expect(browser.locator('[data-column="closed"] .kanban-card').first()).toBeVisible();
  await expect(browser.locator('[data-column="parked"] .kanban-card').first()).toBeVisible();
  await settled(browser);
  const fit = await boardFit(browser);
  const report = `open Closed and Parked ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
  expectBoardFits(fit, report);
  expect(fit.columnHeight, report).toBeGreaterThanOrEqual(viewport.height * 0.4);
});

async function stubBoard(app: App, browser: Browser, board: (seed: Parameters<typeof withBusyBoard>[0]) => JsonValue) {
  const seedUrl = new URL("/data/board-seed.json", app.baseUrl);
  const reshaped = board(await (await fetch(seedUrl)).json());
  await browser.route(seedUrl.href, (route) => route.fulfill({ json: reshaped }));
}

type BoardFit = Awaited<ReturnType<typeof boardFit>>;
function boardFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const well = document.getElementById("kanban");
    const board = well?.getBoundingClientRect();
    const pad = well && getComputedStyle(well);
    const inner = (side: "Left" | "Right") => (pad ? Number.parseFloat(pad[`padding${side}`]) : 0);
    const columns = [...document.querySelectorAll("#kanban > :is(.kanban-column, .closed-column)")].map((column) =>
      column.getBoundingClientRect(),
    );
    const dock = document.querySelector("#kanban > .parked-lane")?.getBoundingClientRect();
    const box = slot?.getBoundingClientRect();
    const style = slot && getComputedStyle(slot);
    const left = box && style ? box.left + Number.parseFloat(style.paddingLeft) : 0;
    const right = box && style ? box.left + slot.clientWidth - Number.parseFloat(style.paddingRight) : 0;
    const top = Math.min(...columns.map((column) => column.top));
    const bottom = dock?.top ?? board?.bottom ?? 0;
    const heights = columns.map((column) => column.height);
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      boardBottom: board ? board.bottom - innerHeight : Number.POSITIVE_INFINITY,
      // The board is a well set 12px in from the sheet's edge (master spec 3.3).
      gutter: board ? Math.max(board.left - left, right - board.right) - 12 : Number.POSITIVE_INFINITY,
      // Every column runs the full height, down to the seam above the Parked dock.
      ragged: Math.max(...heights) - Math.min(...heights),
      dockGap: bottom - Math.max(...columns.map((column) => column.bottom)),
      // Columns and their 8px gaps cover the well inside its padding, with no empty space beside them.
      cover: board
        ? columns.reduce((sum, column) => sum + column.width * column.height, 0) /
          ((board.width - inner("Left") - inner("Right") - 8 * Math.max(0, columns.length - 1)) *
            Math.max(1, bottom - top))
        : 0,
      columnHeight: Math.min(...heights),
      parkedHeight: dock?.height ?? 0,
      emptyWithoutHeading: [...document.querySelectorAll("#kanban > .kanban-column")].filter(
        (column) => !column.querySelector(".kanban-card") && !column.querySelector("h3")?.checkVisibility(),
      ).length,
    };
  });
}
function expectBoardFits(fit: BoardFit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(1);
  expect(fit.region, report).toBeLessThanOrEqual(1);
  expect(fit.boardBottom, report).toBeLessThanOrEqual(0);
  expect(fit.gutter, report).toBeLessThanOrEqual(1);
  expect(fit.ragged, report).toBeLessThanOrEqual(1);
  expect(fit.dockGap, report).toBeLessThanOrEqual(1);
  expect(fit.cover, report).toBeGreaterThanOrEqual(0.97);
}

// The owner's rule for a deal's Plan (2026-12-04): on a computer the page never scrolls, however full the plan.
// Milestones, the chart and its toolbar form one flush surface; the chart opens on the deal's work and scrolls inside.
const planPath = (id: string) => `/deals?deal=${id}&tab=plan&mode=live`;
const planStates = [
  ["populated", planPath(populatedDealId), stubDealRoom],
  ["full", planPath(fullPlanId), stubFullPlan],
  ["active", planPath(activePlanId), stubActivePlan],
] as const;
for (const [state, path, prepare] of planStates)
  test(`B3 Deal Plan fills a computer screen without scrolling when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await prepare(app, browser);
    for (const viewport of [
      { width: 1024, height: 768 },
      { width: 1280, height: 720 },
      { width: 1280, height: 800 },
      { width: 1440, height: 900 },
      { width: 1920, height: 1080 },
    ]) {
      await browser.setViewport(viewport);
      await app.open(path);
      await expect(browser.locator("#workspace-plan .timeline-row").first()).toBeVisible();
      await settled(browser);
      // The chart opens on the deal's work, not on an empty stretch around today.
      const opening = await planFit(browser);
      // The chart starts right under the tabs, however many phases came before; at 1024px the deal header wraps.
      if (viewport.width >= 1280)
        expect(opening.firstRow, `${state} ${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(dealTop);
      await expandPlan(browser);
      const fit = await planFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify({ opening, fit })}`;
      expectPlanFits(fit, report);
      expect(opening.framed, report).toBeGreaterThanOrEqual(0.5);
      expect(fit.gutter, report).toBeLessThanOrEqual(1);
    }
  });

test("B3 Deal Plan keeps the real plan's shape crisp", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubFullPlan(app, browser);
  await browser.setViewport({ width: 1440, height: 900 });
  await app.open(planPath(fullPlanId));
  await expect(browser.locator("#workspace-plan .timeline-row").first()).toBeVisible();
  await expandPlan(browser);
  const shape = await browser.evaluate(() => {
    const scroller = document.querySelector("#workspace-plan .timeline-scroll");
    const dayWidth = Number(document.querySelector("#workspace-plan .timeline")?.getAttribute("data-day-width"));
    const row = (id: string) => document.querySelector(`#workspace-plan [data-row$="${id}"]`);
    return {
      // Lease dates years out stay off the scale, so the chart is not stretched across empty years.
      days: scroller ? scroller.scrollWidth / dayWidth : Number.POSITIVE_INFINITY,
      farRow: Boolean(row("000000009857")),
      farMark: Boolean(row("000000009857")?.querySelector(".timeline-date-mark")),
      // A recorded to-do that finished after the one it leads to draws no loop back in time.
      backLink: document.querySelectorAll(
        '#workspace-plan .timeline-link[data-from="demo_closing_1"][data-to="demo_closed_0"]',
      ).length,
      links: document.querySelectorAll("#workspace-plan .timeline-link").length,
      rows: document.querySelectorAll("#workspace-plan .timeline-row[data-row]").length,
    };
  });
  const report = JSON.stringify(shape);
  expect(shape.days, report).toBeLessThanOrEqual(420);
  expect(shape.farRow, report).toBe(true);
  expect(shape.farMark, report).toBe(false);
  expect(shape.backLink, report).toBe(0);
  expect(shape.links, report).toBeGreaterThanOrEqual(10);
  expect(shape.rows, report).toBe(59);
});

// An opened item, Typical lengths and a forecast gap stay inside the surface; the page still holds still.
for (const viewport of [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
])
  test(`B3 Deal Plan keeps its panels inside a ${viewport.width}x${viewport.height} screen`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubActivePlan(app, browser);
    await stubTypicalLengths(app, browser, 24);
    await browser.setViewport(viewport);
    await app.open(planPath(activePlanId));
    await expect(browser.locator("#workspace-plan .deal-plan-gap")).toBeVisible();
    await expandPlan(browser);
    const panels: Record<string, PlanFit> = { gap: await planFit(browser) };
    await browser.locator("#workspace-plan .timeline-row[data-row] .timeline-name").first().click();
    await expect(browser.locator("#workspace-plan .deal-plan-details")).toBeVisible();
    panels.item = await planFit(browser);
    await browser.locator('#workspace-plan [aria-label="Close item"]').click();
    await browser.locator("#workspace-plan .deal-plan-typical").click();
    await expect(browser.locator("#workspace-plan .deal-plan-lengths .deal-plan-length").first()).toBeVisible();
    panels.lengths = await planFit(browser);
    await browser.locator('#workspace-plan [aria-label="Close typical lengths"]').click();
    for (const [name, fit] of Object.entries(panels)) {
      const report = `${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectPlanFits(fit, report);
      expect(fit.panelSpill, report).toBeLessThanOrEqual(1);
    }
    expect(panels.lengths?.panelScrolls, JSON.stringify(panels.lengths)).toBe(true);
  });

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`B3 Deal Plan holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubFullPlan(app, browser);
    await stubActivePlan(app, browser);
    await stubTypicalLengths(app, browser, 3);
    await browser.setViewport({ width: 1440, height: 900 });
    for (const id of [fullPlanId, activePlanId]) {
      await app.open(planPath(id));
      await expect(browser.locator("#workspace-plan .timeline-row").first()).toBeVisible();
      await expandPlan(browser);
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      await settled(browser);
      const { text, marks } = await planContrast(browser);
      expect(text, `${id} text under 4.5:1`).toEqual([]);
      expect(marks, `${id} bars, dates, links, fields and fold cues under 3:1`).toEqual([]);
    }
    await browser.locator("#workspace-plan .deal-plan-typical").click();
    await expect(browser.locator("#workspace-plan .deal-plan-lengths input").first()).toBeVisible();
    const { lengths } = await planContrast(browser);
    expect(lengths.length, "Typical lengths shows its fields").toBe(3);
    expect(
      lengths.filter((value) => value < 3).map((value) => value.toFixed(2)),
      "Typical lengths field edges under 3:1",
    ).toEqual([]);
  });

test("B3 Deal Plan reads top to bottom on a phone and a small touch screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubFullPlan(app, browser);
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 320, height: 568 },
    { width: 740, height: 390 },
    { width: 844, height: 390 },
    { width: 700, height: 900 },
  ]) {
    await browser.setViewport(viewport);
    await app.open(planPath(fullPlanId));
    await expect(browser.locator('#workspace-plan [aria-label="Plan items"]')).toBeVisible();
    await settled(browser);
    const phone = await browser.evaluate(() => {
      const plan = document.getElementById("workspace-plan");
      const filters = [...(plan?.querySelectorAll(".timeline-filters > *, .timeline-filters fieldset > *") ?? [])];
      const items = [...(plan?.querySelectorAll(".deal-plan-item > button") ?? [])];
      return {
        sideways: document.documentElement.scrollWidth - innerWidth,
        filterRows: new Set(filters.map((node) => Math.round(node.getBoundingClientRect().top))).size,
        items: items.length,
        // Items read in order, each name whole on its own lines.
        ordered: items.every(
          (node, index) =>
            index === 0 || node.getBoundingClientRect().top > (items[index - 1]?.getBoundingClientRect().top ?? 0),
        ),
        clipped: items.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.textContent),
        chart: plan?.querySelectorAll(".timeline").length ?? -1,
        // Filters are quiet chips, never the browser's framed buttons, and each item shows its state's mark.
        framed: [...(plan?.querySelectorAll(".timeline-filters button") ?? [])].filter(
          (node) => Number.parseFloat(getComputedStyle(node).borderTopWidth) > 0,
        ).length,
        unmarked: items.filter((node) => !node.querySelector(".timeline-glyph")).length,
        small: matchMedia("(pointer: coarse)").matches
          ? [...(plan?.querySelectorAll("button") ?? [])].filter((node) => node.getBoundingClientRect().height < 44)
              .length
          : 0,
      };
    });
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(phone)}`;
    expect(phone.sideways, report).toBeLessThanOrEqual(0);
    expect(phone.filterRows, report).toBe(1);
    expect(phone.items, report).toBe(59);
    expect(phone.ordered, report).toBe(true);
    expect(phone.clipped, report).toEqual([]);
    expect(phone.chart, report).toBe(0);
    expect(phone.framed, report).toBe(0);
    expect(phone.unmarked, report).toBe(0);
    expect(phone.small, report).toBe(0);
  }
});

async function stubFullPlan(app: App, browser: Browser) {
  await stubRoom(app, browser, fullPlanId, fullPlanRoom, { tours: [], past_tours: [] });
}
async function stubActivePlan(app: App, browser: Browser) {
  await stubRoom(app, browser, activePlanId, activePlanRoom, { tours: [], past_tours: [] });
}
function stubTypicalLengths(app: App, browser: Browser, count: number) {
  return stubJson(app, browser, /\/api\/engine\/typical-lengths/, {
    items: Array.from({ length: count }, (_, index) => ({
      phase: "legal",
      todo: `demo_length_${index}`,
      label: `Demo length ${index + 1}`,
      days: 7,
      base_version: 1,
      measured_days: null,
      measured_count: 0,
    })),
  });
}
/** Opens every phase of the Plan chart, one at a time so each fold saves on its own. */
function expandPlan(browser: Browser) {
  return browser.evaluate(async () => {
    for (let pass = 0; pass < 12; pass++) {
      const folded = document.querySelector<HTMLElement>(
        '#workspace-plan .timeline-group .timeline-label[aria-expanded="false"]',
      );
      if (!folded) break;
      folded.click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return null;
  });
}

type PlanFit = Awaited<ReturnType<typeof planFit>>;
function planFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const surface = document.querySelector("#workspace-plan > .deal-plan")?.getBoundingClientRect();
    const scroller = document.querySelector("#workspace-plan .timeline-scroll");
    const corner = document.querySelector("#workspace-plan .timeline-corner")?.getBoundingClientRect();
    const view = scroller?.getBoundingClientRect();
    const box = slot?.getBoundingClientRect();
    const style = slot && getComputedStyle(slot);
    const left = box && style ? box.left + Number.parseFloat(style.paddingLeft) : 0;
    const right = box && style ? box.left + slot.clientWidth - Number.parseFloat(style.paddingRight) : 0;
    const track = { left: corner?.right ?? 0, right: view?.right ?? 0 };
    const bars = [...document.querySelectorAll("#workspace-plan .timeline-group .timeline-phase-bar")].map((bar) =>
      bar.getBoundingClientRect(),
    );
    const rows = [...document.querySelectorAll("#workspace-plan .timeline-row")];
    const panel = document.querySelector("#workspace-plan > .deal-plan > .deal-plan-details");
    const panelBox = panel?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      surfaceBottom: surface ? surface.bottom - innerHeight : Number.POSITIVE_INFINITY,
      gutter: surface ? Math.max(surface.left - left, right - surface.right) : Number.POSITIVE_INFINITY,
      chartHeight: view?.height ?? 0,
      firstRow: rows[0]?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY,
      // The share of phase bars that show in the chart's visible track.
      framed: bars.length
        ? bars.filter((bar) => bar.right > track.left && bar.left < track.right).length / bars.length
        : 0,
      // Every mark sits in its own row, level with its name in the list column.
      misaligned: rows
        .filter((row) => {
          const own = row.getBoundingClientRect();
          const label = row.querySelector(".timeline-label")?.getBoundingClientRect();
          const mark = row
            .querySelector(".timeline-bar, .timeline-date-mark, .timeline-phase-bar")
            ?.getBoundingClientRect();
          return (
            (label && Math.abs(label.top - own.top) > 1) ||
            (mark && (mark.top < own.top - 1 || mark.bottom > own.bottom + 1))
          );
        })
        .map((row) => row.getAttribute("data-row") ?? row.getAttribute("data-group")),
      // A bar's name never starts under the list column while its bar is in view.
      covered: [
        ...document.querySelectorAll('#workspace-plan .timeline-bar[data-label-pos="inside"] .timeline-bar-name'),
      ]
        .filter((name) => {
          const own = name.getBoundingClientRect();
          return own.right > track.left + 24 && own.left < track.right && own.left < track.left - 1;
        })
        .map((name) => name.textContent),
      panelSpill:
        panelBox && surface ? Math.max(0, panelBox.bottom - surface.bottom, panelBox.right - surface.right) : 0,
      panelScrolls: panel ? panel.scrollHeight > panel.clientHeight : false,
    };
  });
}
function expectPlanFits(fit: PlanFit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(1);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(1);
  expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
  expect(fit.chartHeight, report).toBeGreaterThanOrEqual(240);
  expect(fit.misaligned, report).toEqual([]);
  expect(fit.covered, report).toEqual([]);
}

/** Text against what is behind it, and every bar, date, link, field edge and fold cue against the chart. */
function planContrast(browser: Browser) {
  return browser.evaluate(() => {
    const channels = (color: string) => {
      const probe = document.createElement("canvas").getContext("2d");
      if (!probe) return [0, 0, 0, 0];
      probe.fillStyle = "#000";
      probe.fillStyle = color;
      probe.clearRect(0, 0, 1, 1);
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data].map((value, index) => (index === 3 ? value / 255 : value));
    };
    const over = ([r, g, b, a]: number[], [br, bg, bb]: number[]) => [
      (r ?? 0) * (a ?? 1) + (br ?? 0) * (1 - (a ?? 1)),
      (g ?? 0) * (a ?? 1) + (bg ?? 0) * (1 - (a ?? 1)),
      (b ?? 0) * (a ?? 1) + (bb ?? 0) * (1 - (a ?? 1)),
      1,
    ];
    const backdrop = (node: Element | null): number[] => {
      if (!node) return channels(getComputedStyle(document.body).backgroundColor);
      const own = channels(getComputedStyle(node).backgroundColor);
      return (own[3] ?? 0) >= 1 ? own : over(own, backdrop(node.parentElement));
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.slice(0, 3).map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const ratio = (front: number[], back: number[]) => {
      const [high, low] = [luminance(over(front, back)), luminance(back)].sort((a, b) => b - a);
      return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
    };
    const firstColor = (value: string) => value.match(/(?:rgba?|oklab|oklch|color)\([^)]*\)/)?.[0] ?? "transparent";
    const root = document.getElementById("workspace-plan");
    // A name beside its bar sits on the chart, not on the bar.
    const behind = (node: Element) =>
      node.closest('.timeline-bar[data-label-pos="beside"]') ? node.closest(".timeline-track") : node;
    const text = [...(root?.querySelectorAll("*") ?? [])]
      .filter(
        (node) =>
          node.checkVisibility({ visibilityProperty: true }) &&
          !node.closest(".timeline-sr, [aria-hidden='true'], :disabled") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(behind(node))) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const chart = backdrop(root?.querySelector(".timeline-track") ?? null);
    const mark = (name: string, color: string) => [name, ratio(channels(color), chart)] as const;
    const all = (selector: string) => [...(root?.querySelectorAll(selector) ?? [])];
    const marks = [
      ...all(".timeline-bar:not(.timeline-probe)").map((bar) => {
        const style = getComputedStyle(bar);
        return mark(
          `${bar.getAttribute("data-mark")} edge`,
          style.outlineStyle === "none" ? firstColor(style.boxShadow) : style.outlineColor,
        );
      }),
      ...all(".timeline-phase-bar").map((bar) => mark("expected phase", getComputedStyle(bar).borderTopColor)),
      ...all(".timeline-phase-spent").map((bar) => mark("recorded phase", getComputedStyle(bar).backgroundColor)),
      ...all('.timeline-diamond[data-state="confirmed"]').map((date) =>
        mark("date", getComputedStyle(date).backgroundColor),
      ),
      ...all(".timeline-link").map((link) => mark("link", getComputedStyle(link).stroke)),
      ...all("input").map((field) => mark("field edge", getComputedStyle(field).borderTopColor)),
      ...all(".timeline-scroll").map((pane) => mark("fold cue", getComputedStyle(pane, "::after").borderTopColor)),
      mark("focus ring", getComputedStyle(document.documentElement).getPropertyValue("--focus-ring")),
    ]
      .filter(([, value]) => value < 3)
      .map(([name, value]) => `${name} ${value.toFixed(2)}`);
    // A Typical lengths field sits on its pane, not on the chart.
    const lengths = all(".deal-plan-lengths input").map((field) =>
      ratio(channels(getComputedStyle(field).borderTopColor), backdrop(field.parentElement)),
    );
    return { text: [...new Set(text)], marks: [...new Set(marks)], lengths };
  });
}

// The owner's rule for a deal's Activity (2026-12-04): on a computer the page never scrolls, however full the deal
// and whatever is open. One bar holds the heading, filters, note box, Find and the time and never moves; the list and
// an opened item scroll themselves beside each other inside one flush surface.
const activityPath = (id: string) => `/deals?deal=${id}&tab=activity&mode=live`;
const activityStates = [
  ["sparse", activityPath(sparseActivityId), stubSparseActivity],
  ["populated", activityPath(populatedDealId), stubDealRoom],
  ["full", activityPath(fullActivityId), stubFullActivity],
] as const;
const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
for (const [state, path, prepare] of activityStates)
  test(`B3 Deal Activity fills a computer screen without scrolling when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await prepare(app, browser);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await app.open(path);
      if (state !== "full") await browser.locator('#workspace-activity [data-activity-filter="notes"]').click();
      await expect(browser.locator("#workspace-activity .activity-row:not([hidden])").first()).toBeVisible();
      await settled(browser);
      const list = await activityFit(browser);
      await browser.locator("#workspace-activity .activity-row:not([hidden]) .activity-open").first().click();
      await expect(browser.locator("#workspace-activity .activity-pane")).toBeVisible();
      await settled(browser);
      const open = await activityFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify({ list, open })}`;
      expectActivityFits(list, report);
      expectActivityFits(open, report);
      expect(list.gutter, report).toBeLessThanOrEqual(1);
      // The bar never moves or wraps when an item opens.
      expect(open.bar, report).toEqual(list.bar);
      expect(list.barRows, report).toBe(1);
      // The update time sits under the list, not in the bar.
      expect((list.foot?.[1] ?? 0) >= (list.list?.[1] ?? 0) + (list.list?.[3] ?? 0), report).toBe(true);
      // The list starts where it did, and the opened item takes a fair share beside it.
      expect(open.list?.[1], report).toBe(list.list?.[1]);
      expect(open.list?.[2] ?? 0, report).toBeGreaterThanOrEqual(320);
      expect(open.paneShare, report).toBeGreaterThanOrEqual(0.45);
      expect(open.selected, report).toBe(1);
    }
  });

test("B3 Deal Activity keeps every opened item inside a computer screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubFullActivity(app, browser);
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
  ]) {
    await browser.setViewport(viewport);
    await app.open(activityPath(fullActivityId));
    await expect(browser.locator("#workspace-activity .activity-row:not([hidden])").first()).toBeVisible();
    const fits: Record<string, ActivityFit> = {};
    const open = async (kind: string, name: string, row: "first" | "last" = "first") => {
      await browser.locator(`#workspace-activity [data-activity-filter="${kind}"]`).click();
      await browser.locator(`#workspace-activity [data-activity-kind="${kind}"] .activity-open`)[row]().click();
      await expect(browser.locator("#workspace-activity .activity-pane")).toBeVisible();
      await settled(browser);
      fits[name] = await activityFit(browser);
    };
    await open("notes", "long note");
    await open("calls", "long call", "last");
    await browser.locator("#workspace-activity .activity-pane [data-attribution-id]").click();
    await expect(
      browser.locator('#workspace-activity .activity-pane [aria-label="Activity deal attribution"]'),
    ).toBeVisible();
    fits.attribution = await activityFit(browser);
    await open("emails", "conversation");
    await expect(browser.locator("#workspace-activity .activity-message").first()).toBeVisible();
    await browser.locator("#workspace-activity [data-activity-full]").click();
    await expect(browser.locator("#workspace-activity .activity-earlier").first()).toBeVisible();
    fits["full conversation"] = await activityFit(browser);
    await selectQuote(browser);
    await expect(browser.locator("#workspace-activity .activity-quote-toolbar")).toBeVisible();
    fits.quote = await activityFit(browser);
    // A long note being typed grows the bar a few lines at most, never the page.
    await browser
      .locator("#activityNote")
      .fill(Array.from({ length: 30 }, (_, line) => `Demo line ${line}`).join("\n"));
    fits.typing = await activityFit(browser);
    for (const [name, fit] of Object.entries(fits)) {
      const report = `${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectActivityFits(fit, report);
      if (name !== "typing") expect(fit.bar, report).toEqual(fits["long note"]?.bar);
    }
    // The long items outgrow the pane, so the pane scrolls inside while the list keeps its place.
    for (const name of ["long call", "full conversation"]) expect(fits[name]?.paneScrolls, name).toBe(true);
    expect(fits.typing?.noteHeight ?? 0, JSON.stringify(fits.typing)).toBeLessThanOrEqual(200);
    await browser.locator("#activityNote").fill("");
    await browser.keyboard.press("Escape");
    await expect(browser.locator("#workspace-activity .activity-pane")).toHaveCount(0);
  }
});

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`B3 Deal Activity holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    await stubFullActivity(app, browser);
    const phone = await isPhone(browser);
    if (!phone) await browser.setViewport({ width: 1440, height: 900 });
    await app.open(activityPath(fullActivityId));
    await expect(browser.locator("#workspace-activity .activity-row:not([hidden])").first()).toBeVisible();
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    await settled(browser);
    // A phone shows the list or the opened item, so each is measured as it shows.
    const list = await activityContrast(browser);
    await browser.locator('#workspace-activity [data-activity-filter="calls"]').click();
    await browser.locator('#workspace-activity [data-activity-kind="calls"] .activity-open').last().click();
    await browser.locator("#workspace-activity .activity-pane [data-attribution-id]").click();
    await expect(
      browser.locator('#workspace-activity .activity-pane [aria-label="Activity deal attribution"] .btn').first(),
    ).toBeVisible();
    await settled(browser);
    const attribution = await activityContrast(browser);
    if (phone) {
      await browser.locator("#workspace-activity [data-activity-close]").click();
      await expect(browser.locator("#workspace-activity .activity-list")).toBeVisible();
    }
    await browser.locator('#workspace-activity [data-activity-filter="emails"]').click();
    await browser.locator('#workspace-activity [data-activity-kind="emails"] .activity-open').first().click();
    await expect(browser.locator("#workspace-activity .activity-message").first()).toBeVisible();
    await selectQuote(browser);
    await expect(browser.locator("#workspace-activity .activity-quote-toolbar")).toBeVisible();
    await settled(browser);
    const opened = await activityContrast(browser);
    for (const [state, { text, marks }] of Object.entries({ list, attribution, opened })) {
      expect(text, `text under 4.5:1 in the ${state}`).toEqual([]);
      expect(marks, `fields, buttons, chosen filter and row, quote and fold cues under 3:1 in the ${state}`).toEqual(
        [],
      );
    }
    expect(attribution.measured, "the attribution's buttons were measured").toContain("Close attribution edge");
    expect(opened.measured, "the quote's buttons were measured").toContain("Clear edge");
    expect([...list.measured, ...opened.measured], "the open controls were measured").toEqual(
      // A phone's opened item replaces the list, so only a computer shows the chosen row.
      expect.arrayContaining([
        "note edge",
        "chosen filter",
        "quote edge",
        "focus ring",
        ...(phone ? [] : ["chosen row"]),
      ]),
    );
    await browser.locator("#workspace-activity [data-activity-find]").click();
    await expect(browser.locator(".activity-find input")).toBeVisible();
    await settled(browser);
    const find = await activityContrast(browser);
    expect(find.text, "Find text under 4.5:1").toEqual([]);
    expect(find.marks, "Find field and buttons under 3:1").toEqual([]);
    expect(find.measured).toEqual(expect.arrayContaining(["find edge", "Find edge"]));
  });

test("B3 Deal Activity reads top to bottom on a phone and a small touch screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubFullActivity(app, browser);
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 320, height: 568 },
    { width: 700, height: 900 },
    { width: 740, height: 390 },
    { width: 844, height: 390 },
  ]) {
    await browser.setViewport(viewport);
    await app.open(activityPath(fullActivityId));
    await expect(browser.locator("#workspace-activity .activity-row:not([hidden])").first()).toBeVisible();
    await settled(browser);
    const phone = await activityPhone(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(phone)}`;
    expect(phone.sideways, report).toBeLessThanOrEqual(0);
    expect(phone.chipRows, report).toBe(1);
    expect(phone.clipped, report).toEqual([]);
    expect(phone.small, report).toEqual([]);
    // The last row clears a docked note box and the bottom menu.
    expect(phone.lastCovered, report).toBe(false);
    // The oldest call sits far down the list, so opening it moves the page.
    await browser.locator('#workspace-activity [data-activity-filter="calls"]').click();
    const row = browser.locator('#workspace-activity [data-activity-kind="calls"] .activity-open').last();
    await row.click();
    await expect(browser.locator("#workspace-activity .activity-pane")).toBeVisible();
    const opened = await activityPhone(browser);
    expect(opened.listShown, `${report} opened`).toBe(false);
    expect(opened.sideways, `${report} opened`).toBeLessThanOrEqual(0);
    expect(opened.clipped, `${report} opened`).toEqual([]);
    expect(opened.paneBelowHeader, `${report} opened`).toBe(true);
    const noteKey = await browser.evaluate(
      () =>
        document
          .querySelector('#workspace-activity .activity-open[aria-current="true"]')
          ?.getAttribute("data-activity-open") ?? "",
    );
    await browser.locator("#workspace-activity [data-activity-close]").click();
    await expect(browser.locator("#workspace-activity .activity-list")).toBeVisible();
    await expect(browser.locator(`#workspace-activity [data-activity-open="${noteKey}"]`)).toBeFocused();
    expect((await activityPhone(browser)).focusedInView, `${report} back`).toBe(true);
  }
});

test("B3 Deal Activity keeps the chosen filter in view when an item opens and closes", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  const phone = await isPhone(browser);
  await stubFullActivity(app, browser);
  await browser.setViewport(phone ? { width: 390, height: 844 } : { width: 1024, height: 768 });
  await app.open(activityPath(fullActivityId));
  await expect(browser.locator("#workspace-activity .activity-row:not([hidden])").first()).toBeVisible();
  const chip = browser.locator('#workspace-activity .chip-bar [data-activity-filter="changes"]');
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await browser.locator("#workspace-activity .activity-row:not([hidden]) .activity-open").first().click();
  await expect(browser.locator("#workspace-activity .activity-pane")).toBeVisible();
  if (phone) {
    await browser.locator("#workspace-activity [data-activity-close]").click();
    await expect(browser.locator("#workspace-activity .activity-list")).toBeVisible();
  }
  const shown = await browser.evaluate(() => {
    const bar = document.querySelector("#workspace-activity .chip-bar")?.getBoundingClientRect();
    const chosen = document.querySelector('#workspace-activity .chip[aria-pressed="true"]');
    const box = chosen?.getBoundingClientRect();
    return {
      chosen: chosen?.firstChild?.textContent?.trim() ?? null,
      inside: Boolean(bar && box && box.left >= bar.left - 1 && box.right <= bar.right + 1),
    };
  });
  expect(shown).toEqual({ chosen: "Changes", inside: true });
});

test("B3 Deal Activity returns focus to a row in clear view", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  const phone = await isPhone(browser);
  await stubFullActivity(app, browser);
  await browser.setViewport(phone ? { width: 320, height: 568 } : { width: 1280, height: 720 });
  await app.open(activityPath(fullActivityId));
  await expect(browser.locator("#workspace-activity .activity-row:not([hidden])").first()).toBeVisible();
  await browser.locator('#workspace-activity [data-activity-filter="notes"]').click();
  const row = browser.locator('#workspace-activity [data-activity-kind="notes"] .activity-open').nth(phone ? 3 : 0);
  await row.click();
  await expect(browser.locator("#workspace-activity .activity-pane")).toBeVisible();
  if (phone) await browser.locator("#workspace-activity [data-activity-close]").click();
  else {
    await browser.evaluate(() => {
      const list = document.querySelector("#workspace-activity .activity-list");
      if (list) list.scrollTop = list.scrollHeight;
      return null;
    });
    await browser.keyboard.press("Escape");
  }
  await expect(browser.locator("#workspace-activity .activity-pane")).toHaveCount(0);
  await expect(row).toBeFocused();
  const view = await browser.evaluate(() => {
    const focused = document.activeElement;
    const box = focused?.getBoundingClientRect();
    const list = document.querySelector("#workspace-activity .activity-list")?.getBoundingClientRect();
    const note = document.querySelector("#workspace-activity .activity-note");
    const docked = note && getComputedStyle(note).position === "fixed" ? note.getBoundingClientRect().top : innerHeight;
    if (!focused || !box || !list) return { report: "nothing focused" };
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return {
      report: JSON.stringify({ row: [box.top, box.bottom], list: [list.top, list.bottom], docked }),
      hitsRow: Boolean(hit && focused.contains(hit)),
      insideList: box.top >= list.top - 1 && box.bottom <= list.bottom + 1,
      aboveNote: box.bottom <= docked,
    };
  });
  expect(view, view.report).toEqual({ report: view.report, hitsRow: true, insideList: true, aboveNote: true });
});

async function stubFullActivity(app: App, browser: Browser) {
  await stubRoom(app, browser, fullActivityId, fullActivityRoom, { tours: [], past_tours: [] });
  await stubJson(app, browser, new RegExp(`/api/engine/deals/${fullActivityId}/emails/[^/]+$`), fullActivityThread);
}
async function stubSparseActivity(app: App, browser: Browser) {
  await stubRoom(app, browser, sparseActivityId, sparseActivityRoom, { tours: [], past_tours: [] });
}
/** Selects a phrase of the open email, as a partner does to quote it to Doc. */
function selectQuote(browser: Browser) {
  return browser.evaluate(() => {
    const body = document.querySelector("#workspace-activity .activity-message-body");
    const text = body?.querySelector("p")?.firstChild;
    if (!body || !text?.textContent) throw new Error("No email text to quote");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, Math.min(5, text.textContent.length));
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return null;
  });
}

type ActivityFit = Awaited<ReturnType<typeof activityFit>>;
function activityFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const root = document.getElementById("workspace-activity");
    const surface = root?.getBoundingClientRect();
    const rect = (node: Element | null | undefined) => {
      const box = node?.getBoundingClientRect();
      return box ? [box.x, box.y, box.width, box.height].map(Math.round) : null;
    };
    // The update time rests at the foot, so the bar is the filters, the note box and Find.
    const bar = [".chip-bar", ".activity-note", "[data-activity-find]"].map(
      (selector) => root?.querySelector(selector) ?? null,
    );
    const foot = root?.querySelector(".deal-freshness");
    const list = root?.querySelector(".activity-list");
    const pane = root?.querySelector(".activity-pane");
    const box = slot?.getBoundingClientRect();
    const style = slot && getComputedStyle(slot);
    const left = box && style ? box.left + Number.parseFloat(style.paddingLeft) : 0;
    const right = box && style ? box.left + slot.clientWidth - Number.parseFloat(style.paddingRight) : 0;
    const scrolls = (node: Element | null | undefined) => (node ? node.scrollHeight > node.clientHeight : false);
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      surfaceBottom: surface ? surface.bottom - innerHeight : Number.POSITIVE_INFINITY,
      gutter: surface ? Math.max(surface.left - left, right - surface.right) : Number.POSITIVE_INFINITY,
      bar: bar.map(rect),
      // One row: every piece of the bar shares its centre line.
      barRows: new Set(
        bar.map((node) => {
          const own = node?.getBoundingClientRect();
          return own ? Math.round((own.top + own.bottom) / 2) : -1;
        }),
      ).size,
      list: rect(list),
      foot: rect(foot),
      pane: rect(pane),
      paneShare: pane && surface ? pane.getBoundingClientRect().width / surface.width : 0,
      // Panes stay inside the surface's frame and scroll on their own.
      spill: Math.max(
        0,
        ...[list, pane].map((node) => (node && surface ? node.getBoundingClientRect().bottom - surface.bottom : 0)),
      ),
      contained: [list, pane].every((node) => !node || getComputedStyle(node).overscrollBehaviorY === "contain"),
      paneScrolls: scrolls(pane),
      listHeight: list?.getBoundingClientRect().height ?? 0,
      noteHeight: root?.querySelector(".activity-note")?.getBoundingClientRect().height ?? 0,
      selected: root?.querySelectorAll('.activity-open[aria-current="true"]').length ?? 0,
      clipped: [...(root?.querySelectorAll(".chip, button, h2, .activity-pane h3") ?? [])]
        .filter(
          (node) =>
            node.checkVisibility() &&
            node.clientWidth > 1 &&
            !node.closest(".chip-bar") &&
            node.scrollWidth > node.clientWidth + 1,
        )
        .map((node) => node.textContent?.trim()),
    };
  });
}
function expectActivityFits(fit: ActivityFit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(1);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(1);
  expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
  expect(fit.spill, report).toBeLessThanOrEqual(1);
  expect(fit.contained, report).toBe(true);
  expect(fit.listHeight, report).toBeGreaterThanOrEqual(240);
  expect(fit.clipped, report).toEqual([]);
}

function activityPhone(browser: Browser) {
  return browser.evaluate(() => {
    const root = document.getElementById("workspace-activity");
    const visible = (node: Element) => node.checkVisibility();
    const chips = [...(root?.querySelectorAll(".chip-bar > .chip") ?? [])];
    // The lowest edge of the pinned top bar and deal header, read before anything scrolls.
    const floor = Math.max(
      0,
      ...[document.getElementById("appTopbar"), document.querySelector("#recordPanel > .workspace-header")]
        .filter((bar) => bar && ["sticky", "fixed"].includes(getComputedStyle(bar).position))
        .map((bar) => bar?.getBoundingClientRect().bottom ?? 0),
    );
    const pane = root?.querySelector(".activity-pane")?.getBoundingClientRect();
    const focused = document.activeElement?.getBoundingClientRect();
    const rows = [...(root?.querySelectorAll(".activity-row:not([hidden])") ?? [])];
    const last = rows.at(-1);
    last?.scrollIntoView({ block: "end" });
    const lastBox = last?.getBoundingClientRect();
    const covers = [
      root?.querySelector(".activity-note"),
      document.querySelector(".app-layout-bottom, nav[aria-label]"),
    ]
      .filter((node): node is Element => node instanceof Element && getComputedStyle(node).position === "fixed")
      .map((node) => node.getBoundingClientRect().top);
    const coarse = matchMedia("(pointer: coarse)").matches;
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      chipRows: new Set(chips.map((node) => Math.round(node.getBoundingClientRect().top))).size,
      listShown: Boolean(root?.querySelector(".activity-list")?.checkVisibility()),
      // An opened item starts below the pinned bars, and the row Back returns to shows below them.
      paneBelowHeader: Boolean(pane && pane.top >= floor - 1 && pane.top < innerHeight),
      focusedInView: Boolean(focused && focused.top >= floor - 1 && focused.bottom <= innerHeight + 1),
      lastCovered: Boolean(lastBox && covers.some((top) => lastBox.bottom > top + 1)),
      clipped: [...(root?.querySelectorAll(".chip, button, h2, .activity-pane h3, time") ?? [])]
        // Text kept only for screen readers is a 1px box, not a clipped label.
        .filter((node) => visible(node) && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      small: coarse
        ? [...(root?.querySelectorAll("button, a, input, textarea, .chip") ?? [])]
            .filter((node) => visible(node) && node.getBoundingClientRect().height < 44)
            .map((node) => node.textContent?.trim() || node.getAttribute("aria-label"))
        : [],
    };
  });
}

/** Text against what is behind it; fields, the chosen filter and row, the quote and fold cues against their pane. */
function activityContrast(browser: Browser) {
  return browser.evaluate(() => {
    const channels = (color: string) => {
      const probe = document.createElement("canvas").getContext("2d");
      if (!probe) return [0, 0, 0, 0];
      probe.fillStyle = "#000";
      probe.fillStyle = color;
      probe.clearRect(0, 0, 1, 1);
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data].map((value, index) => (index === 3 ? value / 255 : value));
    };
    const over = ([r, g, b, a]: number[], [br, bg, bb]: number[]) => [
      (r ?? 0) * (a ?? 1) + (br ?? 0) * (1 - (a ?? 1)),
      (g ?? 0) * (a ?? 1) + (bg ?? 0) * (1 - (a ?? 1)),
      (b ?? 0) * (a ?? 1) + (bb ?? 0) * (1 - (a ?? 1)),
      1,
    ];
    const backdrop = (node: Element | null): number[] => {
      if (!node) return channels(getComputedStyle(document.body).backgroundColor);
      const own = channels(getComputedStyle(node).backgroundColor);
      return (own[3] ?? 0) >= 1 ? own : over(own, backdrop(node.parentElement));
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.slice(0, 3).map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const ratio = (front: number[], back: number[]) => {
      const [high, low] = [luminance(over(front, back)), luminance(back)].sort((a, b) => b - a);
      return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
    };
    const dialog = document.querySelector("dialog.activity-find[open]");
    const root = dialog ?? document.getElementById("workspace-activity");
    const text = [...(root?.querySelectorAll("*") ?? [])]
      .filter(
        (node) =>
          node.checkVisibility() &&
          !node.closest(".sr-only, [aria-hidden='true'], :disabled") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const edge = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
    const pick = (selector: string) =>
      [...(root?.querySelectorAll(selector) ?? [])].filter((node) => node.checkVisibility());
    // A bordered button's edge against what is behind it; a borderless quiet button and a filled one carry none.
    const buttons = pick(".btn:not(:disabled)")
      .filter((button) => {
        const style = getComputedStyle(button);
        return (
          Number.parseFloat(style.borderTopWidth) > 0 &&
          (channels(style.borderTopColor)[3] ?? 0) > 0 &&
          style.borderTopColor !== style.backgroundColor
        );
      })
      .map(
        (button) =>
          [`${button.textContent?.trim()} edge`, edge(button, getComputedStyle(button).borderTopColor)] as const,
      );
    const marks: (readonly [string, number])[] = dialog
      ? [
          ...pick("input").map((field) => ["find edge", edge(field, getComputedStyle(field).borderTopColor)] as const),
          ...buttons,
        ]
      : [
          ...buttons,
          ...pick("textarea").map(
            (field) => ["note edge", edge(field, getComputedStyle(field).borderTopColor)] as const,
          ),
          ...pick('.chip[aria-pressed="true"]').map(
            (chip) =>
              [
                "chosen filter",
                edge(chip, getComputedStyle(chip).boxShadow.match(/^(rgb|oklab|color)[^)]*\)/)?.[0] ?? "transparent"),
              ] as const,
          ),
          ...pick('.activity-open[aria-current="true"]').map(
            (row) =>
              [
                "chosen row",
                ratio(
                  channels(getComputedStyle(row).boxShadow.match(/^(rgb|oklab|color)[^)]*\)/)?.[0] ?? "transparent"),
                  backdrop(row),
                ),
              ] as const,
          ),
          ...pick(".activity-quote-toolbar").map(
            (quote) => ["quote edge", edge(quote, getComputedStyle(quote).borderTopColor)] as const,
          ),
          ...pick(".activity-list, .activity-pane, .chip-bar").map(
            (pane) =>
              [
                `${pane.className} fold cue`,
                edge(pane.firstElementChild ?? pane, getComputedStyle(pane, "::after").borderTopColor),
              ] as const,
          ),
          [
            "focus ring",
            edge(
              root?.querySelector(".activity-list") ?? document.body,
              getComputedStyle(document.documentElement).getPropertyValue("--focus-ring"),
            ),
          ] as const,
        ];
    return {
      text: [...new Set(text)],
      marks: marks.filter(([, value]) => value < 3).map(([name, value]) => `${name} ${value.toFixed(2)}`),
      measured: [...new Set(marks.map(([name]) => name))],
    };
  });
}

test("B4 a new Ask Doc chat asks its question right above the composer at the bottom", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await stubJson(app, browser, /\/api\/engine\/doc\/conversations(\?.*)?$/, { conversations: [], next_before: null });
  await app.open("/doc-chats?mode=live");
  await expect(browser.locator(".doc-chat__empty")).toBeVisible();
  const place = await browser.evaluate(() => ({
    line: Math.round(document.querySelector(".doc-chat__empty")?.getBoundingClientRect().bottom ?? 9999),
    composerTop: Math.round(document.querySelector(".doc-chat__composer")?.getBoundingClientRect().top ?? 0),
    // The composer is the field with its tools row (Send, attach) beneath it.
    composer: Math.round(document.querySelector(".doc-chat__composer")?.getBoundingClientRect().bottom ?? 0),
    fold: innerHeight,
  }));
  expect(place.line, JSON.stringify(place)).toBeLessThanOrEqual(place.composerTop);
  expect(place.composerTop - place.line, JSON.stringify(place)).toBeLessThanOrEqual(24);
  expect(place.composer, JSON.stringify(place)).toBeGreaterThanOrEqual(place.fold - 120);
});

const keyboardSpec = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 };
const narrowPhone = { width: 320, height: 568 };
const turnedPhone = { width: 740, height: 390 };
const touchSizes = [narrowPhone, { width: 390, height: 844 }, turnedPhone, { width: 844, height: 390 }];
const desktop = { width: 1440, height: 900 };
const rooms = new Map([
  [fullPlanId, fullPlanRoom],
  [richDocumentsId, richDocumentsRoom],
  [populatedDealId, populatedDealRoom],
  [fullActivityId, fullActivityRoom],
  [fullPortalId, fullPortalRoom],
]);
const portal = `/api/engine/deals/${fullPortalId}/client-portal`;
const reads = new Map<string, unknown>([
  [`/api/engine/deals/${populatedDealId}/tours`, auditPopulatedTours],
  [`${portal}/sharing/state`, fullSharing],
  [`${portal}/messages/thread`, fullThread],
  [`${portal}/requests/list`, fullRequests],
  [`${portal}/tours/list`, fullTours],
]);

const dealsTest = test.extend<{
  openDeals(options: {
    viewport: { width: number; height: number };
    touch?: boolean;
    tab?: string;
    id?: string;
  }): Promise<Page>;
}>({
  openDeals: async ({ app, browser }, use) => {
    const origin = app.baseUrl;
    if (!origin) throw new Error("Deals need the fixture server.");
    const { cookie } = await seed(app, browser, "realistic");
    const board = withBusyBoard(await (await fetch(new URL("/data/board-seed.json", origin))).json());
    await browser.route("**/*", (route) =>
      new URL(route.request.url).origin === new URL(origin).origin ? route.continue() : route.abort(),
    );
    await app.open("/robots.txt");
    const dark = await browser.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches);
    const chromiumBrowser = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
    try {
      await use(async ({ viewport, touch = false, tab, id = populatedDealId }) => {
        const page = await chromiumBrowser.newPage({
          viewport,
          hasTouch: touch,
          isMobile: touch,
          serviceWorkers: "block",
          reducedMotion: "reduce",
          colorScheme: dark ? "dark" : "light",
        });
        await page.context().addCookies([cookie]);
        await page.addInitScript(`(${freezeClock})(${JSON.stringify(FIXTURE_NOW)})`);
        await page.addInitScript(() => {
          localStorage.setItem(
            "doctorcre.visual-preferences",
            JSON.stringify({ theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" }),
          );
          const mark = () => document.documentElement?.setAttribute("data-deal-tours-from-engine", "");
          mark();
          new MutationObserver(mark).observe(document, { childList: true });
        });
        await page.route("**/*", async (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== new URL(origin).origin) return route.abort();
          if (url.pathname === "/data/board-seed.json") return route.fulfill({ json: board });
          if (url.pathname === "/mcp") {
            const call = route.request().postDataJSON();
            const room = call.params?.name === "get-deal-room" && rooms.get(call.params.arguments.deal);
            if (room)
              return route.fulfill({
                json: {
                  jsonrpc: "2.0",
                  id: call.id,
                  result: { content: [{ type: "text", text: JSON.stringify(room) }] },
                },
              });
          }
          const read = reads.get(url.pathname);
          return read === undefined ? route.continue() : route.fulfill({ json: read });
        });
        await page.goto(new URL(tab ? `/deals?deal=${id}&tab=${tab}&mode=live` : "/deals", origin).href);
        return page;
      });
    } finally {
      await chromiumBrowser.close();
    }
  },
});

async function reverseTabFromUnderHeader(page: Page, target: Locator, headers: string, scroller?: string) {
  await target.focus();
  await page.keyboard.press("Tab");
  await target.evaluate(
    (node, { headers, scroller }) => {
      const owner = scroller ? node.closest(scroller) : document.scrollingElement;
      if (!owner) throw new Error("The focus target needs a scroll owner.");
      const top = scroller ? owner.getBoundingClientRect().top : 0;
      const sticky = [...document.querySelectorAll(headers)].filter(
        (header) => getComputedStyle(header).position === "sticky",
      );
      const covered = Math.max(top, ...sticky.map((header) => header.getBoundingClientRect().bottom));
      owner.scrollBy({ top: node.getBoundingClientRect().top - covered + 8, behavior: "instant" });
    },
    { headers, scroller },
  );
  await page.keyboard.press("Shift+Tab");
  await browserExpect(target).toBeFocused();
}

async function expectClearOfHeaders(target: Locator, selectors: string) {
  const { top, edges, viewport } = await target.evaluate((node, query) => {
    const headers = [...document.querySelectorAll(query)].filter(
      (header) => getComputedStyle(header).position === "sticky",
    );
    return {
      top: node.getBoundingClientRect().top,
      edges: headers.map((header) => header.getBoundingClientRect().bottom),
      viewport: `${innerWidth}×${innerHeight}`,
    };
  }, selectors);
  browserExpect(edges, viewport).not.toHaveLength(0);
  browserExpect(top, `focused target clears sticky chrome at ${viewport}`).toBeGreaterThanOrEqual(
    Math.max(...edges) - 1,
  );
}

dealsTest(
  "Deals keyboard audit: Deals keeps Closing cards clear of the sticky phase heading",
  keyboardSpec,
  async ({ browser, openDeals }) => {
    if (await isPhone(browser)) return;
    for (const viewport of [turnedPhone, desktop]) {
      const touch = viewport.width < 1024;
      const page = await openDeals({ viewport, touch });
      const lane = '#kanban > [data-column="closing"]';
      const card = page.locator(`${lane} .card-open`).nth(2);
      await browserExpect(card).toBeVisible();
      await reverseTabFromUnderHeader(page, card, `${lane} > h3`, touch ? undefined : lane);
      await expectClearOfHeaders(card, `${lane} > h3`);
      if (!touch) browserExpect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
      await page.close();
    }
  },
);

dealsTest(
  "Deals keyboard audit: Deal Overview date shortcuts have a full touch target",
  keyboardSpec,
  async ({ browser, openDeals }) => {
    if (!(await isPhone(browser))) return;
    const page = await openDeals({ viewport: narrowPhone, touch: true, tab: "overview" });
    // The Command Center keeps the date shortcuts with the deal's dates in Edit details.
    await page.getByRole("button", { name: "Edit details" }).click();
    const shortcuts = page.locator("#workspace-overview .critical-date h3 > button");
    await browserExpect(shortcuts.first()).toBeVisible();
    for (const shortcut of await shortcuts.all())
      browserExpect(await shortcut.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  },
);

for (const [tab, id, selector, index, label = tab] of [
  ["plan", fullPlanId, "#workspace-plan .deal-plan-item > button", 20],
  ["documents", richDocumentsId, "#deal-document-upload select", 0],
  ["tours", populatedDealId, "#dealToursContent .tour-plan > summary", 8],
  ["client-portal", fullPortalId, '#workspace-client-portal input[name="suite"]', 3],
  [
    "client-portal",
    fullPortalId,
    "#workspace-client-portal deal-client-portal-sharing button[data-stop]",
    2,
    "client-portal sharing",
  ],
] as const) {
  dealsTest(
    `Deals keyboard audit: Deal ${label} reveals focused controls below sticky headers on touch`,
    keyboardSpec,
    async ({ browser, openDeals }) => {
      if (!(await isPhone(browser))) return;
      for (const viewport of touchSizes) {
        const page = await openDeals({ viewport, touch: true, tab, id });
        const target = page.locator(selector).nth(index);
        await browserExpect(target).toBeVisible();
        const headers = "#appTopbar, #recordPanel > .workspace-header";
        await reverseTabFromUnderHeader(page, target, headers);
        await expectClearOfHeaders(target, headers);
        await page.close();
      }
    },
  );
}

async function focusRing(target: Locator) {
  return target.evaluate((node) => {
    const style = getComputedStyle(node);
    return [node.matches(":focus-visible"), style.outlineWidth, style.outlineOffset];
  });
}

async function edgeContrast(target: Locator, edge: "borderTopColor" | "outlineColor") {
  return target.evaluate((node, property) => {
    const style = getComputedStyle(node);
    const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!canvas) throw new Error("A canvas is needed to resolve computed colors to sRGB.");
    const luminance = (color: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = canvas.getImageData(0, 0, 1, 1).data;
      const linear = (value: number) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    };
    const colors = [luminance(style[property]), luminance(style.backgroundColor)];
    return (Math.max(...colors) + 0.05) / (Math.min(...colors) + 0.05);
  }, edge);
}

dealsTest(
  "Deals keyboard audit: Deal Activity draws keyboard focus inside a clipped activity row",
  keyboardSpec,
  async ({ browser, openDeals }) => {
    if (await isPhone(browser)) return;
    const page = await openDeals({ viewport: desktop, tab: "activity", id: fullActivityId });
    const row = page.locator("#workspace-activity .activity-row:not([hidden]) .activity-open").nth(1);
    await browserExpect(row).toBeVisible();
    await row.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await browserExpect(row).toBeFocused();
    browserExpect(await focusRing(row)).toEqual([true, "2px", "-2px"]);
  },
);

dealsTest(
  "Deals keyboard audit: Deal Documents keeps offer focus inside the row and the upload edge visible",
  keyboardSpec,
  async ({ browser, openDeals }) => {
    const touch = await isPhone(browser);
    const page = await openDeals({
      viewport: touch ? narrowPhone : desktop,
      touch,
      tab: "documents",
      id: richDocumentsId,
    });
    const tryTerms = page.locator("#dealOfferRounds .offer-try-btn").first();
    await browserExpect(tryTerms).toBeVisible();
    await tryTerms.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await browserExpect(tryTerms).toBeFocused();
    const drop = page.locator("#deal-document-upload .deal-file-drop");
    for (const assist of ["off", "on"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.colorAssist = value;
      }, assist);
      browserExpect(await edgeContrast(drop, "borderTopColor")).toBeGreaterThanOrEqual(3);
    }
    browserExpect(await focusRing(tryTerms)).toEqual([true, "2px", "-2px"]);
  },
);

dealsTest(
  "Deals keyboard audit: Deal Tours shows a 3:1 inset focus ring around the past tours scrollport",
  keyboardSpec,
  async ({ browser, openDeals }) => {
    if (await isPhone(browser)) return;
    const page = await openDeals({ viewport: desktop, tab: "tours" });
    const past = page.locator("#dealToursContent .deal-past-tours");
    await browserExpect(past).toBeVisible();
    browserExpect(await past.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0);
    await past.focus();
    for (const assist of ["off", "on"]) {
      await page.evaluate((value) => {
        document.documentElement.dataset.colorAssist = value;
      }, assist);
      browserExpect(await edgeContrast(past, "outlineColor"), `Color Assist ${assist}`).toBeGreaterThanOrEqual(3);
    }
    browserExpect(await focusRing(past)).toEqual([true, "2px", "-2px"]);
  },
);

test("ended Home appointments remain readable in every theme", {
  tags: ["regression"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await stubJson(app, browser, "/api/engine/home/today", {
    ok: true,
    schema_version: "home-today.v1",
    today: "2026-12-03",
    viewer: "joe",
    meetings: {
      state: "ready",
      items: homeMeetings.map((meeting) => ({ ...meeting, context_label: "Example practice" })),
    },
    reminders: { state: "empty", late: [], upcoming: [] },
  });
  // A phone shows only the next meeting, in its Next strip (master spec 3.2), so ended appointments are a computer's.
  if (await isPhone(browser)) return;
  await app.open("/");
  const row = ".home-day-rail .home-today-row[data-ended]";
  await showSchedule(browser);
  await expect(browser.locator(`${row} .v2-row-title`).first()).toBeVisible();
  await settled(browser);
  const point = await browser.evaluate((selector) => {
    const summary = document.querySelector(`${selector} summary`);
    if (!summary) throw Error("Ended appointment missing");
    summary.scrollIntoView({ block: "center" });
    const box = summary.getBoundingClientRect();
    return { x: box.x + 10, y: box.y + box.height / 2 };
  }, row);

  for (const theme of ["light", "dark"]) {
    for (const assist of [false, true]) {
      await browser.evaluate(
        ({ theme, assist }) => {
          document.documentElement.setAttribute("data-theme", theme);
          if (assist) document.documentElement.setAttribute("data-color-assist", "on");
          else document.documentElement.removeAttribute("data-color-assist");
          return null;
        },
        { theme, assist },
      );
      for (const state of ["default", "hover", "active"]) {
        await browser.mouse.move(state === "default" ? 0 : point.x, state === "default" ? 0 : point.y);
        if (state === "active") await browser.mouse.down();
        await settled(browser);
        const label = `${theme} assist=${assist} ${state}`;
        const matched = await browser.evaluate(
          ({ selector, state }) =>
            state === "default" || Boolean(document.querySelector(`${selector} summary:${state}`)),
          { selector: row, state },
        );
        expect(matched, label).toBe(true);
        const opacity = await browser.evaluate((selector) => {
          const element = document.querySelector(selector);
          if (!element) throw Error("Ended appointment missing");
          return getComputedStyle(element).opacity;
        }, row);
        expect(opacity, label).toBe("1");
        for (const part of [".home-today-time", ".v2-row-title", ".home-event-record"]) {
          const contrast = await textContrast(browser, `${row} ${part}`);
          expect(contrast.ratio, `${label} ${part} ${JSON.stringify(contrast)}`).toBeGreaterThanOrEqual(4.5);
        }
        if (state === "active") await browser.mouse.up();
      }
    }
  }
});

test("Home appointment summaries draw a 3:1 focus ring in every theme", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubJson(app, browser, "/api/engine/home/today", {
    ok: true,
    schema_version: "home-today.v1",
    today: "2026-12-03",
    viewer: "joe",
    meetings: {
      state: "ready",
      items: homeMeetings.map((meeting) => ({ ...meeting, context_label: "Example practice" })),
    },
    reminders: { state: "empty", late: [], upcoming: [] },
  });
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
  ]) {
    await browser.setViewport(viewport);
    await app.open("/");
    await showSchedule(browser);
    const summaries = browser.locator(".home-day-rail .home-today-row > summary");
    await expect(summaries.first()).toBeVisible();
    await settled(browser);
    for (const [theme, assist] of [
      ["dark", "off"],
      ["light", "off"],
      ["dark", "on"],
      ["light", "on"],
    ] as const) {
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      for (let index = 0; index < (await summaries.count()); index++) {
        await browser.evaluate((index) => {
          document.querySelectorAll<HTMLElement>(".home-day-rail .home-today-row > summary")[index]?.focus();
          return null;
        }, index);
        await browser.keyboard.press("Shift+Tab");
        await browser.keyboard.press("Tab");
        await settled(browser);
        const ring = await focusRingContrast(browser);
        const label = `${viewport.width}x${viewport.height} ${theme} assist ${assist} row ${index}: ${JSON.stringify(ring)}`;
        expect(ring?.visible, label).toBe(true);
        expect(ring?.ratio, label).toBeGreaterThanOrEqual(3);
      }
    }
  }
});
