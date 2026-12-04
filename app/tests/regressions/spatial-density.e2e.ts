import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import { examplePlaybook } from "../../test/fixtures/deal-playbook.synthetic.ts";
import {
  anniversaries,
  calendarList,
  calendarMeetings,
  chat,
  chatTurns,
  homeCriticalDates,
  homeDashboard,
  homeHeavyDashboard,
  homeHeavyMeetings,
  homeMeetings,
  homeSweepDashboard,
  knowledgeRevisions,
  populatedDealId,
  populatedDealRoom,
  populatedTours,
  withBusyBoard,
  withFullBoard,
  withManyAccounts,
  withManySteps,
  withSparseBoard,
} from "../fixtures/spatial-records.ts";
import { isPhone, type Layout, measure, seed, settled, spatialTest, stubJson } from "./spatial.ts";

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

const budgets: Budget[] = [
  {
    id: "B1 Home",
    path: "/",
    first: ".home-bento-tile [data-inbox-row]",
    records: ".home-bento-tile :is([data-inbox-row], .kanban-card, li, .home-today-row)",
    firstRecord: 112,
    data: 35,
    phoneChrome: 25,
    prepare: stubHome,
  },
  {
    id: "B2 Deals board",
    path: "/deals",
    first: ".kanban-card",
    records: ".kanban-card",
    firstRecord: 112,
    data: 25,
    phoneChrome: 25,
    prepare: busyBoard,
  },
  {
    id: "B3 Deal Overview",
    path: "/deals?deal=d14",
    first: "#workspace-overview :is(.critical-date, .deal-path-tile)",
    records: "#workspace-overview :is(.critical-date, .deal-path-tile, .deal-next-steps li)",
    firstRecord: 200,
    phoneChrome: 30,
  },
  {
    id: "B3 Deal Activity",
    path: "/deals?deal=d14&tab=activity",
    first: "#workspace-activity :is(.workspace-events > li, .activity-row)",
    records: "#workspace-activity :is(.workspace-events > li, .activity-row)",
    firstRecord: 200,
    data: 30,
    phoneChrome: 30,
  },
  dealTab(
    "Overview",
    "overview",
    "#workspace-overview :is(.critical-date, .deal-path-tile)",
    30,
    "#workspace-overview :is(.critical-date, .deal-path-tile:has(.deal-path-fold), .deal-next-steps li:not(:empty), .deal-overview-side .activity-row)",
  ),
  dealTab(
    "Plan",
    "plan",
    "#workspace-plan :is(.timeline-row:has(.timeline-name):not(.timeline-group), .deal-plan-item)",
  ),
  dealTab("Activity", "activity", "#workspace-activity :is(.activity-row, .workspace-events > li)", 30),
  dealTab("Tours", "tours", "#workspace-tours :is(.tour-plan, .past-tour)"),
  dealTab("Documents", "documents", "#workspace-documents :is(.deal-document-list li, [data-document-id])"),
  dealTab("Client website", "client-portal", "#workspace-client-portal .deal-client-portal-preview"),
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
    id: "B5 Knowledge revisions",
    path: "/knowledge",
    first: ".knowledge-list li",
    records: ".knowledge-list li",
    firstRecord: 112,
    data: 35,
    phoneChrome: 25,
    prepare: seedKnowledge,
  },
  {
    id: "B5 Knowledge Playbook",
    path: "/knowledge?tab=playbook&mode=live",
    first: ".playbook-step",
    records: ".playbook-step",
    firstRecord: 112,
    data: 35,
    phoneChrome: 25,
    prepare: stubPlaybook,
  },
  {
    id: "B6 Closing anniversaries",
    path: "/leases",
    first: "[aria-label='Closing anniversaries'] tbody tr",
    records: "[aria-label='Closing anniversaries'] tbody tr",
    firstRecord: 112,
    data: 30,
    phoneChrome: 25,
    prepare: stubAnniversaries,
  },
  {
    id: "B7 National Accounts",
    path: "/deals?view=national&mode=live",
    first: ".account-grid > *",
    records: ".account-grid > *",
    firstRecord: 112,
    data: 30,
    phoneChrome: 25,
    prepare: stubAccounts,
  },
  {
    id: "B8 Calendar",
    path: "/calendar?mode=live",
    // A week with days, never the weekday label row; the phone opens on the agenda.
    first: "#calGrid:not([hidden]) .cal-week:has(.cal-day), #calListLayout:not([hidden]) li",
    records: "#calGrid:not([hidden]) .cal-week:has(.cal-day), #calListLayout:not([hidden]) li",
    firstRecord: 112,
    phoneChrome: 25,
    prepare: stubCalendarList,
  },
  {
    id: "B9 Invoices",
    path: "/invoices",
    first: ".invoice-row",
    records: ".invoice-row",
    firstRecord: 112,
    data: 30,
    phoneChrome: 30,
  },
];

/** One tab of a deal with every tab populated; a tab with `data` also holds the desktop share floor. */
function dealTab(name: string, tab: string, records: string, data?: number, share = records): Budget {
  return {
    id: `B3 populated deal ${name}`,
    path: `/deals?deal=${populatedDealId}&tab=${tab}&mode=live`,
    first: records,
    records: share,
    firstRecord: 200,
    ...(data === undefined ? {} : { data }),
    phoneChrome: 30,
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
  await stubTool(browser, "get-deal-room", (args) => (args.deal === populatedDealId ? populatedDealRoom : undefined));
  await stubJson(app, browser, new RegExp(`/api/engine/deals/${populatedDealId}/tours(\\?.*)?$`), populatedTours);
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
  await stubJson(app, browser, /\/api\/engine\/weekly-reviews\?/, {
    items: [],
    open_deals: { count: 160, parked_count: 0, unit: "deals", revision: 1 },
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
async function stubCalendarList(app: App, browser: Browser) {
  await seed(app, browser, "large");
  await stubJson(app, browser, /\/api\/engine\/calendar\/list\?/, calendarList);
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
      expect(first.firstRecord ?? Number.POSITIVE_INFINITY, report).toBeLessThanOrEqual(
        (first.fold.height * budget.phoneChrome) / 100,
      );
      return;
    }
    expect(first.firstRecord ?? Number.POSITIVE_INFINITY, report).toBeLessThanOrEqual(budget.firstRecord);
    expect(first.pageHeight, report).toBeLessThanOrEqual(first.fold.height);
    if (budget.data !== undefined) expect(data.dataShare, report).toBeGreaterThanOrEqual(budget.data);
  });
}

// The owner's rule for Home (2026-12-04): on a computer it never scrolls, however much it holds;
// its tiles meet flush, keep their frames and scroll their own rows.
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
      await expect(browser.locator('#homeRoot[data-home-ready="true"] .home-deals-attention')).toBeVisible();
      await settled(browser);
      const fit = await homeFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectHomeFits(fit, report);
      // The tiles reach the main region's padded edges: a wide screen leaves no empty gutter beside them.
      expect(fit.gutter, report).toBeLessThanOrEqual(1);
    }
  });

test("B1 Home keeps an open long attention sweep inside a computer screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubHome(app, browser, homeSweepDashboard);
  await browser.setViewport({ width: 1280, height: 720 });
  await app.open("/");
  await expect(browser.locator('#homeRoot[data-home-ready="true"] .home-deals-attention')).toBeVisible();
  await browser.locator("summary").filter({ hasText: "Sample sweep" }).click();
  await expect(browser.locator("details[open] li").nth(41)).toBeAttached();
  await settled(browser);
  const fit = await homeFit(browser);
  const report = `open sweep 1280x720: ${JSON.stringify(fit)}`;
  expectHomeFits(fit, report);
  // The tiles keep most of the screen; the sweep's list scrolls inside its own frame.
  expect(fit.gridHeight, report).toBeGreaterThanOrEqual(360);
});

type HomeFit = Awaited<ReturnType<typeof homeFit>>;
function homeFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const grid = document.querySelector(".home-bento-grid")?.getBoundingClientRect();
    const tiles = [...document.querySelectorAll(".home-bento-grid > *")].map((tile) => tile.getBoundingClientRect());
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
      // Tiles cover the grid but for its hairline seams: an omitted tile leaves no hole.
      cover: grid ? tiles.reduce((sum, tile) => sum + tile.width * tile.height, 0) / (grid.width * grid.height) : 0,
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
    const tiles = [...document.querySelectorAll(".deal-path-tile")];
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

test("B8 Calendar shows the whole month on a computer and opens on the agenda on a phone", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await app.open("/calendar");
  await expect(browser.locator("#calGrid, #calListLayout").first()).toBeAttached();
  if (await isPhone(browser)) {
    await expect(browser.locator("#calListLayout")).toBeVisible();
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

test("B7 National Accounts shows fewer than four accounts as rows", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await app.open("/deals?view=national");
  await expect(browser.locator(".account-grid > *").first()).toBeVisible();
  const accounts = await browser.evaluate(() =>
    [...document.querySelectorAll(".account-grid > *")].map((node) => Math.round(node.getBoundingClientRect().width)),
  );
  expect(accounts.length).toBeLessThan(4);
  const main = await browser.evaluate(() =>
    Math.round(document.querySelector(".account-grid")?.getBoundingClientRect().width ?? 0),
  );
  for (const width of accounts) expect(width, `account ${width}px of ${main}px`).toBeGreaterThanOrEqual(main - 2);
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
      await expect(browser.locator(".kanban-column .column-add").first()).toBeVisible();
      await settled(browser);
      // The sparse board must hold two local deals, or it measures an empty board.
      if (state === "sparse") expect(await browser.locator("#kanban .kanban-column .kanban-card").count()).toBe(2);
      const fit = await boardFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectBoardFits(fit, report);
      // An empty phase still offers its heading and Add deal.
      expect(fit.emptyWithoutAdd, report).toBe(0);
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
  await browser.locator('[data-collapse-stage="closed"]').click();
  await browser.locator("#parkedToggle").click();
  await expect(browser.locator('.closed-column[data-collapsed="false"] .kanban-card').first()).toBeVisible();
  await expect(browser.locator(".parked-lane[open] .kanban-card").first()).toBeVisible();
  await settled(browser);
  const fit = await boardFit(browser);
  const report = `open Closed and Parked ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
  expectBoardFits(fit, report);
  // Parked keeps at most a third of the screen and scrolls inside; the phase columns keep the rest.
  expect(fit.parkedHeight, report).toBeLessThanOrEqual(viewport.height * 0.35);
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
    const board = document.getElementById("kanban")?.getBoundingClientRect();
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
      gutter: board ? Math.max(board.left - left, right - board.right) : Number.POSITIVE_INFINITY,
      // Every column runs the full height, down to the seam above the Parked dock.
      ragged: Math.max(...heights) - Math.min(...heights),
      dockGap: bottom - Math.max(...columns.map((column) => column.bottom)),
      // Columns and their 1px seams cover the board above the dock, with no empty space beside them.
      cover: board
        ? columns.reduce((sum, column) => sum + column.width * column.height, 0) /
          ((board.width - 2) * Math.max(1, bottom - top - 1))
        : 0,
      columnHeight: Math.min(...heights),
      parkedHeight: dock?.height ?? 0,
      emptyWithoutAdd: [...document.querySelectorAll("#kanban > .kanban-column")].filter(
        (column) => !column.querySelector(".kanban-card") && !column.querySelector(".column-add")?.checkVisibility(),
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

test("B4 a new Ask Doc chat shows one line under the top bar and the composer at the bottom", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await stubJson(app, browser, /\/api\/engine\/doc\/conversations(\?.*)?$/, { conversations: [], next_before: null });
  await app.open("/doc-chats?mode=live");
  await expect(browser.locator(".doc-chat__empty")).toBeVisible();
  const place = await browser.evaluate(() => ({
    line: Math.round(document.querySelector(".doc-chat__empty")?.getBoundingClientRect().top ?? 9999),
    composer: Math.round(document.querySelector("#docQuestion")?.getBoundingClientRect().bottom ?? 0),
    fold: innerHeight,
  }));
  expect(place.line, JSON.stringify(place)).toBeLessThanOrEqual(160);
  expect(place.composer, JSON.stringify(place)).toBeGreaterThanOrEqual(place.fold - 120);
});
