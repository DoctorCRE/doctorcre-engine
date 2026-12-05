import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import {
  demoLeadDetail,
  demoQuietFollowUps,
  heavyLeadBoard,
  type LeadBoard,
  populatedLeadBoard,
  sparseLeadBoard,
} from "../fixtures/spatial-records.ts";
import { isPhone, settled, spatialTest } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void> };

/** Answers the Leads reads as the App Worker's /mcp does; `outage.on` makes the next board read fail. */
async function stubLeads(browser: Browser, board: LeadBoard, outage = { on: false }) {
  // Reach out shows only for an Engine sign-in, as on the partners' App.
  await browser.addInitScript(() => document.documentElement.setAttribute("data-partner-sign-in", "engine"));
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    const args = call.params?.arguments ?? {};
    const row = board.leads.find((lead) => lead.id === args.lead_id);
    const answers: Record<string, () => JsonValue> = {
      "lead-board": () => ({ ...board, detail: row ? demoLeadDetail(row) : null }),
      "quiet-follow-ups": () => demoQuietFollowUps(board),
    };
    const answer = answers[call.params?.name];
    if (!answer) return route.fallback();
    if (outage.on && call.params?.name === "lead-board") return route.fulfill({ status: 503, json: { error: "busy" } });
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(answer()) }] } },
    });
  });
}

async function openBoard(app: App, browser: Browser, path = "/leads") {
  await app.open(path);
  await expect(browser.locator("#leadBoard .lead-card").first()).toBeVisible();
  await settled(browser);
}
async function openTerritory(browser: Browser) {
  await browser.locator("#showTerritory").click();
  await expect(browser.locator("#territoryMap")).toBeVisible();
  await expect(browser.locator("#territoryMap")).not.toHaveAttribute("aria-busy", "true");
  if (await browser.evaluate(() => Boolean(document.getElementById("moreMarkets")?.checkVisibility())))
    await browser.locator("#moreMarkets").click();
  await settled(browser);
}

const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const boards = [
  ["sparse", sparseLeadBoard],
  ["populated", populatedLeadBoard],
  ["heavy", heavyLeadBoard],
] as const;

// The owner's rule for every board (2026-11-24, 2026-12-04): on a computer the page never scrolls, whatever is open.
// Stage lanes meet flush at hairline seams, run down to the docked Territory and scroll their own cards.
for (const [state, board] of boards)
  test(`B5 Leads fills a computer screen without scrolling when ${state}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubLeads(browser, board);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await openBoard(app, browser);
      const fits: Record<string, LeadsFit> = { rest: await leadsFit(browser) };
      await browser.locator("#quietFilter").click();
      await browser.locator("#ownerFilter").selectOption({ value: "joe" });
      await browser.locator("#leadSearch").fill("Demo");
      await settled(browser);
      fits.filtered = await leadsFit(browser);
      await browser.locator("#leadSearch").fill("");
      await browser.locator("#ownerFilter").selectOption({ value: "" });
      await browser.locator("#quietFilter").click();
      await openTerritory(browser);
      fits.territory = await leadsFit(browser);
      for (const [name, fit] of Object.entries(fits)) {
        const report = `${state} ${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
        expectLeadsFit(fit, report);
        // An open map and every market keep under half the screen; the lanes keep the rest.
        expect(fit.dock, report).toBeLessThanOrEqual(viewport.height * 0.5);
        expect(fit.laneHeight, report).toBeGreaterThanOrEqual(name === "territory" ? 180 : viewport.height * 0.45);
      }
      expect(fits.filtered?.quiet, "the quiet status shows in the toolbar").toBe(true);
      expect(fits.territory?.map, "the map shows").toBe(true);
    }
  });

test("B5 Leads keeps an open lead beside the board and a connection warning inside a computer screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  const outage = { on: false };
  await stubLeads(browser, heavyLeadBoard, outage);
  const lead = heavyLeadBoard.leads.find((row) => row.stage === "outreach_active")?.id;
  for (const viewport of computerSizes) {
    await browser.setViewport(viewport);
    await openBoard(app, browser, `/leads?beside=lead:${lead}`);
    await expect(browser.locator("#leadDetail[open] #detailStage")).toBeVisible();
    await settled(browser);
    const beside = await leadsFit(browser);
    const report = `beside ${viewport.width}x${viewport.height}: ${JSON.stringify(beside)}`;
    expectLeadsFit(beside, report);
    // The lead sits beside the board on the same gutters: inside the screen and clear of the surface.
    expect(beside.drawer, report).toEqual({ inside: true, clear: true, scrolls: "auto" });
    outage.on = true;
    await browser.locator("#refreshBoard").click();
    await expect(browser.locator("#leadBoardError")).toBeVisible();
    await settled(browser);
    const warning = await leadsFit(browser);
    outage.on = false;
    expectLeadsFit(warning, `warning ${viewport.width}x${viewport.height}: ${JSON.stringify(warning)}`);
  }
});

type LeadsFit = Awaited<ReturnType<typeof leadsFit>>;
function leadsFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const surface = document.querySelector(".lead-surface")?.getBoundingClientRect();
    const board = document.getElementById("leadBoard")?.getBoundingClientRect();
    const dock = document.getElementById("leadTerritory")?.getBoundingClientRect();
    // A chosen stage, or filters that match nothing, show one list that fills the board in place of the lanes.
    const lanes = [
      ...document.querySelectorAll("#leadBoard .stage-column, #leadBoard > :is(.filtered-list, .filtered-empty)"),
    ]
      .map((lane) => lane.getBoundingClientRect())
      .filter((lane) => lane.width && board && lane.right > board.left + 1 && lane.left < board.right - 1);
    const heights = lanes.map((lane) => lane.height);
    const toolbar = [...document.querySelectorAll(".leads-toolbar :is(input, select, button)")].filter((node) =>
      node.checkVisibility(),
    );
    const drawer = document.querySelector("#leadDetail[open]");
    const drawerBox = drawer?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      surfaceBottom: surface ? surface.bottom - innerHeight : innerHeight,
      // One toolbar row: every visible control shares its centre line.
      toolbarRows: new Set(
        toolbar.map((node) => {
          const box = node.getBoundingClientRect();
          return Math.round((box.top + box.bottom) / 2);
        }),
      ).size,
      // Lanes run the board's full height down to the dock's seam, and neighbours meet at a 1px seam.
      ragged: heights.length ? Math.max(...heights) - Math.min(...heights) : innerHeight,
      dockGap: dock && lanes.length ? dock.top - Math.max(...lanes.map((lane) => lane.bottom)) : innerHeight,
      seams: lanes.slice(1).map((lane, index) => Math.round(lane.left - (lanes[index]?.right ?? 0))),
      cover: board
        ? lanes.reduce(
            (sum, lane) => sum + (Math.min(lane.right, board.right) - Math.max(lane.left, board.left)) * lane.height,
            0,
          ) /
          (board.width * board.height)
        : 0,
      laneHeight: heights.length ? Math.min(...heights) : 0,
      dock: dock?.height ?? innerHeight,
      // Every lane and the open market list scroll inside themselves without moving the page.
      contained: [...document.querySelectorAll("#leadBoard .lead-stack")].every((stack) => {
        const style = getComputedStyle(stack);
        return style.overflowY === "auto" && style.overscrollBehaviorY === "contain";
      }),
      clipped: [
        ...document.querySelectorAll(
          ".leads-workspace :is(button, .stage-head, .work-card-meta, h2):not(.market-marker), #leadDetail[open] .dialog-heading > *",
        ),
      ]
        .filter((node) => node.checkVisibility() && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim().slice(0, 40)),
      quiet: Boolean(document.getElementById("quietStatus")?.checkVisibility()),
      map: Boolean(document.querySelector("#territoryMap canvas")?.checkVisibility()),
      drawer:
        drawerBox && surface
          ? {
              inside: drawerBox.top >= 0 && drawerBox.bottom <= innerHeight && drawerBox.right <= innerWidth,
              clear: drawerBox.left >= surface.right,
              scrolls: drawer ? getComputedStyle(drawer).overflowY : "",
            }
          : null,
    };
  });
}
function expectLeadsFit(fit: LeadsFit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(1);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(1);
  expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
  expect(fit.toolbarRows, report).toBe(1);
  expect(fit.ragged, report).toBeLessThanOrEqual(1);
  expect(fit.dockGap, report).toBeLessThanOrEqual(1);
  expect(fit.dockGap, report).toBeGreaterThanOrEqual(0);
  for (const seam of fit.seams) expect(seam, report).toBe(1);
  expect(fit.cover, report).toBeGreaterThanOrEqual(0.97);
  expect(fit.contained, report).toBe(true);
  expect(fit.clipped, report).toEqual([]);
}

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(`B5 Leads holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    await stubLeads(browser, populatedLeadBoard);
    const phone = await isPhone(browser);
    if (!phone) await browser.setViewport({ width: 1280, height: 720 });
    // On a computer the chosen lead stays open beside the board, so its ring, the lanes' fold and the filters' fold all show.
    const lead = populatedLeadBoard.leads.find((row) => row.stage === "new")?.id;
    await openBoard(app, browser, phone ? "/leads" : `/leads?beside=lead:${lead}`);
    await browser.evaluate(
      ([theme, assist]) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.colorAssist = assist;
        return null;
      },
      [theme, assist] as const,
    );
    // The open map and every market are measured open, then the open lead and its stage review, then the pressed
    // filter and a chosen market.
    await openTerritory(browser);
    const board = await leadsContrast(browser);
    if (phone) await browser.locator("#leadBoard .lead-open").first().click();
    await expect(browser.locator("#leadDetail[open] #detailStage")).toBeVisible();
    await settled(browser);
    const detail = await leadsContrast(browser);
    await browser.locator("#detailStage").selectOption({ value: "qualified" });
    await expect(browser.locator("#stageDialog[open] .stage-proposal")).toBeVisible();
    await settled(browser);
    const stage = await leadsContrast(browser);
    await browser.locator("#closeStage").click();
    if (await browser.evaluate(() => Boolean(document.querySelector("#leadDetail:modal"))))
      await browser.locator("#closeDetail").click();
    await browser.locator("#quietFilter").click();
    await browser.locator("#marketCounts [data-market]").first().click();
    await settled(browser);
    const filters = await leadsContrast(browser);
    for (const [state, { text, marks }] of Object.entries({ board, filters, detail, stage })) {
      expect(text, `text under 4.5:1 on the ${state}`).toEqual([]);
      expect(marks, `fields, buttons, chosen filters, cues and rings under 3:1 on the ${state}`).toEqual([]);
    }
    expect([...board.measured, ...filters.measured], "the open board's controls were measured").toEqual(
      expect.arrayContaining([
        "Search leads edge",
        "Quiet leads pressed",
        "chosen market",
        "focus ring",
        ...(phone ? [] : ["chosen lead", "lane fold cue", "filter fold cue", "market fold cue"]),
      ]),
    );
    expect(detail.measured, "the open lead's controls were measured").toEqual(
      expect.arrayContaining(["copyLeadLink edge", "detailStage edge"]),
    );
    expect(stage.measured, "the stage review's controls were measured").toEqual(
      expect.arrayContaining(["Cancel stage change edge"]),
    );
  });

/** Text against what is behind it; every bordered field and button, pressed filter, chosen lead and fold cue against its own ground. */
function leadsContrast(browser: Browser) {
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
    const dialog = document.querySelector("dialog[open]:modal");
    const scopes = dialog ? [dialog] : [...document.querySelectorAll(".leads-workspace, #leadDetail[open]")];
    const all = (selector: string) =>
      scopes.flatMap((scope) => [...scope.querySelectorAll(selector)]).filter((node) => node.checkVisibility());
    const text = all("*")
      .filter(
        (node) =>
          !node.closest(".sr-only, [aria-hidden='true'], :disabled, .maplibregl-map") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const edge = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
    const name = (node: Element) =>
      node.getAttribute("aria-label") || node.id || node.textContent?.trim() || node.getAttribute("placeholder");
    // A bordered control's edge against what is behind it; a borderless quiet control and a filled one carry none.
    const bordered = all("button:not(:disabled), input, select, textarea, a.territory-entry, .lane-cue").filter(
      (node) => {
        const style = getComputedStyle(node);
        return (
          !node.matches(".market-marker, .sr-only") &&
          Number.parseFloat(style.borderTopWidth) > 0 &&
          (channels(style.borderTopColor)[3] ?? 0) > 0 &&
          style.borderTopColor !== style.backgroundColor
        );
      },
    );
    const pressed = (selector: string, label: string) =>
      all(selector).map((node) => [label, edge(node, getComputedStyle(node).borderTopColor)] as const);
    const marks: (readonly [string, number])[] = [
      ...bordered.map(
        (node) =>
          [
            `${node.matches("input#leadSearch") ? "Search leads" : name(node)} edge`,
            edge(node, getComputedStyle(node).borderTopColor),
          ] as const,
      ),
      ...pressed('#quietFilter[aria-pressed="true"]', "Quiet leads pressed"),
      ...pressed('#marketCounts [aria-pressed="true"]', "chosen market"),
      ...all('.lead-card[data-selected="true"]').map(
        (card) => ["chosen lead", edge(card, getComputedStyle(card).outlineColor)] as const,
      ),
      ...all(".lead-stack")
        .filter((stack) => getComputedStyle(stack, "::after").display !== "none")
        .map(
          (stack) =>
            [
              "lane fold cue",
              ratio(channels(getComputedStyle(stack, "::after").borderTopColor), backdrop(stack)),
            ] as const,
        ),
      ...all(".controls")
        .filter((row) => getComputedStyle(row, "::after").display !== "none")
        .map((row) => ["filter fold cue", edge(row, getComputedStyle(row, "::after").borderInlineEndColor)] as const),
      ...all("#marketCounts")
        .filter((list) => getComputedStyle(list, "::after").display !== "none")
        .map(
          (list) =>
            [
              "market fold cue",
              ratio(channels(getComputedStyle(list, "::after").borderTopColor), backdrop(list)),
            ] as const,
        ),
      [
        "focus ring",
        ratio(
          channels(getComputedStyle(document.documentElement).getPropertyValue("--focus-ring")),
          backdrop(document.querySelector("#leadBoard .lead-card")),
        ),
      ] as const,
    ];
    return {
      text: [...new Set(text)],
      marks: marks.filter(([, value]) => value < 3).map(([label, value]) => `${label} ${value.toFixed(2)}`),
      measured: [...new Set(marks.map(([label]) => label))],
    };
  });
}

test("B5 Leads reads top to bottom on a phone and a small touch screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubLeads(browser, heavyLeadBoard);
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 320, height: 568 },
    { width: 700, height: 900 },
    { width: 740, height: 390 },
    { width: 844, height: 390 },
  ]) {
    await browser.setViewport(viewport);
    await openBoard(app, browser);
    const first = await leadsPhone(browser, true);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(first)}`;
    // A lead's name and its owner line show on the first screen, above the bottom menu.
    expect(first.firstLeadShown, report).toBe(true);
    // A short screen pins nothing of the page's own, so the pinned bars never fill it.
    if (viewport.height <= 500) expect(first.stagePinned, report).toBe(false);
    await openTerritory(browser);
    const board = await leadsPhone(browser, false);
    expect(board.sideways, `${report} board`).toBeLessThanOrEqual(0);
    expect(board.clipped, `${report} board`).toEqual([]);
    expect(board.small, `${report} board`).toEqual([]);
    await browser.locator("#leadBoard .lead-open").first().click();
    await expect(browser.locator("#leadDetail[open] #detailStage")).toBeVisible();
    await settled(browser);
    const detail = await leadsPhone(browser, false);
    expect(detail.sideways, `${report} lead`).toBeLessThanOrEqual(0);
    expect(detail.clipped, `${report} lead`).toEqual([]);
    expect(detail.small, `${report} lead`).toEqual([]);
    expect(detail.dialogInside, `${report} lead`).toBe(true);
    await browser.locator("#detailStage").selectOption({ value: "qualified" });
    await expect(browser.locator("#stageDialog[open] .stage-proposal")).toBeVisible();
    await settled(browser);
    const stage = await leadsPhone(browser, false);
    expect(stage.clipped, `${report} stage`).toEqual([]);
    expect(stage.small, `${report} stage`).toEqual([]);
    expect(stage.dialogInside, `${report} stage`).toBe(true);
  }
});

function leadsPhone(browser: Browser, top: boolean) {
  return browser.evaluate((top) => {
    if (top) scrollTo(0, 0);
    const visible = (node: Element) => node.checkVisibility() && node.getBoundingClientRect().width > 1;
    const dialog = document.querySelector("dialog[open]");
    const scope = dialog ?? document.querySelector(".leads-workspace");
    // The pinned bottom menu, where the screen has one, ends the first screen.
    const bottomBar = Math.min(
      innerHeight,
      ...[...document.querySelectorAll("#appShell, .app-layout-bottom")]
        .filter((node) => getComputedStyle(node).position === "fixed")
        .map((node) => node.getBoundingClientRect().top)
        .filter((top) => top > innerHeight / 2),
    );
    const card = document.querySelector("#leadBoard .lead-card");
    const owner = card?.querySelector(".work-card-meta")?.getBoundingClientRect();
    const name = card?.querySelector(".work-card-title")?.getBoundingClientRect();
    const box = dialog?.getBoundingClientRect();
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      firstLeadShown: Boolean(name && owner && name.top >= 0 && owner.bottom <= Math.min(bottomBar, innerHeight)),
      stagePinned: ["sticky", "fixed"].includes(
        getComputedStyle(document.querySelector(".stage-nav") ?? document.body).position,
      ),
      dialogInside: Boolean(box && box.left >= 0 && box.right <= innerWidth),
      clipped: [...(scope?.querySelectorAll("button, h2, h3, .stage-head, .work-card-meta, a, summary") ?? [])]
        .filter((node) => visible(node) && !node.closest(".sr-only") && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim().slice(0, 40)),
      // Every control a finger can reach is a whole 44px target, links and disclosures included.
      small: !matchMedia("(pointer: coarse)").matches
        ? []
        : [...(scope?.querySelectorAll("button, a[href], input, select, textarea, summary, [data-drag-handle]") ?? [])]
            .filter((node) => visible(node) && !node.closest(".sr-only, .maplibregl-ctrl"))
            .filter((node) => {
              const rect = node.getBoundingClientRect();
              return rect.height < 44 || rect.width < 44;
            })
            .map(
              (node) =>
                `${node.textContent?.trim().slice(0, 30) || node.getAttribute("aria-label") || node.id} ${Math.round(node.getBoundingClientRect().width)}x${Math.round(node.getBoundingClientRect().height)}`,
            ),
    };
  }, top);
}
