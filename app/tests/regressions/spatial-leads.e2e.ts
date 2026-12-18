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

/** Opens Leads at its first lead: a lane card on a computer, a list row on a phone. */
async function openBoard(app: App, browser: Browser, path = "/leads") {
  await app.open(path);
  await expect(browser.locator("#leadBoard .lead-open").first()).toBeVisible();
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
/** Chooses a stage in the Filter popover, then closes it. */
async function chooseStage(browser: Browser, stage: string) {
  await browser.locator("#leadFilter").click();
  await browser.locator("#stageFilter").selectOption({ value: stage });
  await browser.keyboard.press("Escape");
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

// The Nurture list opens from the footer. Its last row must clear the sticky phone header.
for (const assist of ["off", "on"] as const)
  test(`Leads keeps the last Nurture row clear of the pinned header with Color Assist ${assist}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    await browser.setViewport({ width: 700, height: 900 });
    await stubLeads(browser, populatedLeadBoard);
    await openBoard(app, browser);
    await browser.evaluate((assist) => {
      document.documentElement.dataset.colorAssist = assist;
      return null;
    }, assist);
    await openTerritory(browser);
    const group = '#leadBoard .lead-group[data-stage="nurture_drip"]';
    await expect(browser.locator(group)).toHaveCount(0);
    await browser.locator("#showNurture").click();
    await expect(browser.locator(group)).toBeVisible();
    await browser.evaluate((group) => {
      document.querySelector(`${group} .lead-row:last-child`)?.scrollIntoView({ block: "start", behavior: "instant" });
      return null;
    }, group);
    await settled(browser);
    const clear = () =>
      browser.evaluate((group) => {
        const header = document.getElementById("appTopbar")?.getBoundingClientRect();
        const button = document.querySelector(`${group} .lead-row:last-child .lead-open`);
        const name = button?.querySelector("[data-lead-name]")?.getBoundingClientRect();
        const action = button?.getBoundingClientRect();
        const hit = name && document.elementFromPoint((name.left + name.right) / 2, (name.top + name.bottom) / 2);
        return Boolean(
          header &&
            name &&
            action &&
            name.top >= header.bottom &&
            action.top >= header.bottom &&
            hit?.closest(".lead-open") === button,
        );
      }, group);
    expect(await clear(), "the last row's name and action clear the pinned header").toBe(true);
    await browser.locator(`${group} .lead-row:last-child .lead-open`).focus();
    for (let step = 0; step < 3; step++) await browser.keyboard.press("Shift+Tab");
    await settled(browser);
    const focusClear = await browser.evaluate((group) => {
      const focused = document.activeElement;
      const header = document.getElementById("appTopbar")?.getBoundingClientRect();
      return Boolean(
        focused?.closest(group) &&
          focused.matches(":focus-visible") &&
          header &&
          focused.getBoundingClientRect().top >= header.bottom,
      );
    }, group);
    expect(focusClear, "the reverse-Tab target is visible below the pinned header").toBe(true);
  });

test("Leads keeps page tabs in the title row and every owner whole", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubLeads(browser, populatedLeadBoard);
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1280, height: 640 },
    { width: 1440, height: 900 },
  ]) {
    await browser.setViewport(viewport);
    await openBoard(app, browser);
    const result = await browser.evaluate(() => {
      const topbar = document.getElementById("appTopbar");
      const tabsHost = document.getElementById("leadManagementTabs");
      const tabsSlot = document.getElementById("appTabsSlot");
      const ownerScope = document.getElementById("ownerScope");
      const toolsSlot = document.getElementById("appToolsSlot");
      const scopeBox = ownerScope?.getBoundingClientRect();
      const toolsBox = toolsSlot?.getBoundingClientRect();
      const row1Current = [...document.querySelectorAll('#appTopbar [aria-current="page"]')].map(
        (node) => node.textContent?.trim() ?? "",
      );
      const row2Pressed = [...document.querySelectorAll('.app-layout-tabbar [aria-pressed="true"]')].map(
        (node) => node.textContent?.trim() ?? "",
      );
      const owners = [...document.querySelectorAll("#ownerScope .v2-segment")].map((node) => {
        const box = node.getBoundingClientRect();
        return {
          text: node.textContent?.trim() ?? "",
          textWhole: node.scrollWidth <= node.clientWidth,
          insideScope: Boolean(scopeBox && box.left >= scopeBox.left - 0.5 && box.right <= scopeBox.right + 0.5),
          insideTools: Boolean(toolsBox && box.left >= toolsBox.left - 0.5 && box.right <= toolsBox.right + 0.5),
        };
      });
      return {
        tabsInTopbar: Boolean(topbar && tabsHost && topbar.contains(tabsHost)),
        tabsSlotVisible: Boolean(tabsSlot?.checkVisibility()),
        currentTab: tabsHost?.querySelector('[aria-current="page"]')?.textContent?.trim() ?? null,
        pressedView: document.querySelector('#leadView [aria-pressed="true"]')?.textContent?.trim() ?? null,
        sharedLabels: row1Current.filter((label) => row2Pressed.includes(label)),
        ownerScopeScroll: ownerScope ? ownerScope.scrollWidth - ownerScope.clientWidth : 999,
        owners,
        sideways: document.documentElement.scrollWidth - innerWidth,
      };
    });
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(result)}`;
    expect(result.tabsInTopbar, report).toBe(true);
    expect(result.tabsSlotVisible, report).toBe(false);
    expect(result.currentTab, report).toBe("Pipeline");
    expect(result.pressedView, report).toBe("Board");
    expect(result.sharedLabels, report).toEqual([]);
    expect(result.ownerScopeScroll, report).toBeLessThanOrEqual(1);
    expect(result.owners.length, report).toBeGreaterThanOrEqual(4);
    for (const owner of result.owners) {
      expect(owner.textWhole, report).toBe(true);
      expect(owner.insideScope, report).toBe(true);
      expect(owner.insideTools, report).toBe(true);
    }
    expect(result.sideways, report).toBe(0);
  }
});

test("Leads keeps owner focus paint inside the owner control", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await browser.setViewport({ width: 1024, height: 768 });
  await stubLeads(browser, populatedLeadBoard);
  await openBoard(app, browser);
  await browser.locator('#ownerScope [data-owner=""]').focus();
  const ring = await browser.evaluate(() => {
    const focused = document.activeElement;
    // On a computer the owners show whole; they scroll only on a phone or under 1024px.
    const strip = focused?.closest("#ownerScope")?.getBoundingClientRect();
    if (!focused || !strip) return null;
    const box = focused.getBoundingClientRect();
    const style = getComputedStyle(focused);
    const width = Number.parseFloat(style.outlineWidth);
    const out = Math.max(0, width + Number.parseFloat(style.outlineOffset));
    return {
      visible: focused.matches(":focus-visible") && style.outlineStyle !== "none" && width > 0,
      clear:
        box.top - out >= strip.top &&
        box.bottom + out <= strip.bottom &&
        box.left - out >= strip.left &&
        box.right + out <= strip.right,
    };
  });
  expect(ring).toEqual({ visible: true, clear: true });
});

// The owner's rule for every board (2026-11-24, 2026-12-04): on a computer the page never scrolls, whatever is open.
// Five lanes in one well run down to the docked Territory and scroll their own cards.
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
      await browser.locator('#ownerScope [data-owner="joe"]').click();
      await browser.locator("#leadSearch").fill("Demo");
      await settled(browser);
      fits.filtered = await leadsFit(browser);
      await browser.locator("#leadSearch").fill("");
      await browser.locator('#ownerScope [data-owner=""]').click();
      await browser.locator("#quietFilter").click();
      await openTerritory(browser);
      fits.territory = await leadsFit(browser);
      // A chosen stage shows one list in the lanes' place, which scrolls inside itself.
      await chooseStage(browser, "archived");
      fits.archived = await leadsFit(browser);
      for (const [name, fit] of Object.entries(fits)) {
        const report = `${state} ${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
        expectLeadsFit(fit, report);
        // An open map and every market keep under half the screen; the lanes keep the rest.
        expect(fit.dock, report).toBeLessThanOrEqual(viewport.height * 0.5);
        expect(fit.laneHeight, report).toBeGreaterThanOrEqual(
          name === "territory" || name === "archived" ? 180 : viewport.height * 0.45,
        );
      }
      expect(fits.filtered?.quiet, "Needs attention stays pressed while filtering").toBe(true);
      expect(fits.territory?.map, "the map shows").toBe(true);
      expect(fits.archived?.list, "a chosen stage shows its list").toBe(true);
      if (state === "heavy" && viewport.height <= 800)
        expect(fits.archived?.listScrolls, "a long list scrolls inside itself").toBe(true);
      await chooseStage(browser, "");
    }
  });

test("B5 Leads keeps the last control clear on a short computer screen", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await browser.setViewport({ width: 1280, height: 640 });
  await openBoard(app, browser);
  const lane = await browser.evaluate(() => {
    const first = document.querySelector("#leadBoard .stage-column.v2-lane");
    const more = first?.querySelector("[data-expand-stage]");
    if (!first || !more) throw Error("Missing the first lane's Show all");
    return {
      scroll: first.scrollHeight - first.clientHeight,
      cue: getComputedStyle(first, "::after").display,
      clearance: first.getBoundingClientRect().bottom - more.getBoundingClientRect().bottom,
    };
  });
  expect(lane.scroll).toBeLessThanOrEqual(0);
  expect(lane.cue).toBe("none");
  expect(lane.clearance).toBeGreaterThanOrEqual(4);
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
    // The lead docks beside the board: inside the screen, clear of the lanes, and its body scrolls itself.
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
    const main = document.querySelector(".lead-main")?.getBoundingClientRect();
    const dock = document.getElementById("leadTerritory")?.getBoundingClientRect();
    const well = document.querySelector("#leadBoard .stage-columns")?.getBoundingClientRect();
    const list = document.querySelector("#leadBoard > :is(.lead-list, .filtered-empty)");
    // The lanes on screen inside the well; it slides sideways when they outgrow it.
    const lanes = [...document.querySelectorAll("#leadBoard .stage-column")]
      .map((lane) => lane.getBoundingClientRect())
      .filter((lane) => lane.width && well && lane.right > well.left + 1 && lane.left < well.right - 1);
    // A list fills the board; a filter that matches nothing leaves the board's own frame.
    const frame =
      well ?? (list?.matches(".lead-list") ? list : document.getElementById("leadBoard"))?.getBoundingClientRect();
    const heights = lanes.map((lane) => lane.height);
    const band = [...document.querySelectorAll(".leads-band :is(input, select, button)")].filter((node) =>
      node.checkVisibility(),
    );
    const drawer = document.querySelector("#leadDetail[open]");
    const drawerBox = drawer?.getBoundingClientRect();
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      surfaceBottom: surface ? surface.bottom - innerHeight : innerHeight,
      // One band row: every visible control shares its centre line.
      toolbarRows: new Set(
        band.map((node) => {
          const box = node.getBoundingClientRect();
          return Math.round((box.top + box.bottom) / 2);
        }),
      ).size,
      // Lanes all run to the well's foot, and the well or the list ends at most one gutter above the dock.
      ragged: heights.length ? Math.max(...heights) - Math.min(...heights) : 0,
      laneFloor: well && lanes.length ? well.bottom - Math.max(...lanes.map((lane) => lane.bottom)) : 0,
      dockGap: dock && frame ? dock.top - frame.bottom : innerHeight,
      seams: lanes.slice(1).map((lane, index) => Math.round(lane.left - (lanes[index]?.right ?? 0))),
      laneHeight: heights.length ? Math.min(...heights) : (frame?.height ?? 0),
      dock: dock?.height ?? innerHeight,
      // Every lane scrolls its own cards without moving the page; the list scrolls itself.
      contained:
        [...document.querySelectorAll("#leadBoard .stage-column")].every((lane) => {
          const style = getComputedStyle(lane);
          return style.overflowY === "auto" && style.overscrollBehaviorY === "contain";
        }) &&
        (!list?.matches(".lead-list") || getComputedStyle(list).overflowY === "auto"),
      list: Boolean(list?.checkVisibility()),
      listScrolls: list ? list.scrollHeight - list.clientHeight > 1 : false,
      clipped: [
        ...document.querySelectorAll(
          ".leads-band button, .leads-workspace :is(button, .v2-lane-heading, .v2-card-meta, h2):not(.market-marker), #leadDetail[open] .v2-pane-band > *",
        ),
      ]
        .filter((node) => node.checkVisibility() && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim().slice(0, 40)),
      hiddenOwners: (() => {
        const scope = document.getElementById("ownerScope");
        const tools = document.getElementById("appToolsSlot");
        if (!scope?.checkVisibility()) return [];
        const scopeBox = scope.getBoundingClientRect();
        const toolsBox = tools?.getBoundingClientRect();
        return [...scope.querySelectorAll(".v2-segment")]
          .filter((node) => {
            const box = node.getBoundingClientRect();
            return (
              !node.checkVisibility() ||
              node.scrollWidth > node.clientWidth + 0.5 ||
              box.left < scopeBox.left - 0.5 ||
              box.right > scopeBox.right + 0.5 ||
              (toolsBox ? box.left < toolsBox.left - 0.5 || box.right > toolsBox.right + 0.5 : false)
            );
          })
          .map((node) => node.textContent?.trim() ?? "");
      })(),
      quiet: document.getElementById("quietFilter")?.getAttribute("aria-pressed") === "true",
      map: Boolean(document.querySelector("#territoryMap canvas")?.checkVisibility()),
      drawer:
        drawer && drawerBox && main
          ? {
              inside: drawerBox.top >= 0 && drawerBox.bottom <= innerHeight && drawerBox.right <= innerWidth,
              clear: drawerBox.left >= main.right,
              scrolls: getComputedStyle(drawer.querySelector(".v2-pane-body") ?? drawer).overflowY,
            }
          : null,
    };
  });
}
function expectLeadsFit(fit: LeadsFit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(0);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(0);
  expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
  expect(fit.toolbarRows, report).toBe(1);
  expect(fit.ragged, report).toBeLessThanOrEqual(1);
  expect(Math.abs(fit.laneFloor), report).toBeLessThanOrEqual(1);
  expect(fit.dockGap, report).toBeGreaterThanOrEqual(0);
  expect(fit.dockGap, report).toBeLessThanOrEqual(8);
  // Neighbouring lanes sit the same gutter apart.
  expect(new Set(fit.seams).size, report).toBeLessThanOrEqual(1);
  expect(fit.contained, report).toBe(true);
  expect(fit.clipped, report).toEqual([]);
  expect(fit.hiddenOwners, report).toEqual([]);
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
    // On a computer the chosen lead stays open beside the board, so its card's ring shows.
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
    // The keyboard walks from search across the band and into the leads; every ring it paints is measured, and so are
    // the rings of the band's other controls and of a lead, focused from the keyboard.
    await browser.locator("#leadSearch").click();
    const rings = [await leadsContrast(browser, true)];
    for (let step = 0; step < 16; step++) {
      await browser.keyboard.press("Tab");
      rings.push(await leadsContrast(browser, true));
    }
    for (const target of ["#quietFilter", "#refreshBoard", "#leadBoard .lead-open"]) {
      await browser.keyboard.press("Shift");
      await browser.locator(target).first().focus();
      rings.push(await leadsContrast(browser, true));
    }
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
    const focus = {
      text: rings.flatMap((ring) => ring.text),
      marks: rings.flatMap((ring) => ring.marks),
      measured: rings.flatMap((ring) => ring.measured),
    };
    for (const [state, { text, marks }] of Object.entries({ board, focus, filters, detail, stage })) {
      expect(text, `text under 4.5:1 on the ${state}`).toEqual([]);
      expect(marks, `fields, buttons, chosen filters, the chosen lead and rings under 3:1 on the ${state}`).toEqual([]);
    }
    expect([...board.measured, ...filters.measured], "the open board's controls were measured").toEqual(
      expect.arrayContaining([
        "Search leads edge",
        "Search leads placeholder",
        "Quiet leads pressed",
        "chosen market",
        ...(phone ? [] : ["chosen lead"]),
      ]),
    );
    expect(focus.measured, "the keyboard's rings were measured on real controls").toEqual(
      expect.arrayContaining([
        "Search leads focus ring",
        "Needs attention, 5 focus ring",
        "Refresh leads focus ring",
        "lead focus ring",
      ]),
    );
    expect(detail.measured, "the open lead's controls were measured").toEqual(
      expect.arrayContaining(["detailStage edge"]),
    );
    expect(stage.measured.length, `the stage review's controls were measured: ${stage.measured}`).toBeGreaterThan(0);
  });

/** Text against what is behind it; every bordered field and button, pressed filter and the chosen lead against its own ground. */
function leadsContrast(browser: Browser, focusOnly = false) {
  return browser.evaluate((focusOnly) => {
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
    const scopes = dialog ? [dialog] : [...document.querySelectorAll(".leads-band, .leads-workspace")];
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
    // A painted line: a width, a style and a colour; anything less is no edge at all.
    const painted = (style: CSSStyleDeclaration, side: "borderTop" | "outline") =>
      Number.parseFloat(style[`${side}Width`]) > 0 &&
      style[`${side}Style`] !== "none" &&
      (channels(style[`${side}Color`])[3] ?? 0) > 0;
    // A v2 control marks its chosen state with an inset ring drawn as a box shadow.
    const shadow = (node: Element) =>
      getComputedStyle(node).boxShadow.match(/(rgba?|oklab|oklch|color)\([^)]*\)/)?.[0] ?? "transparent";
    const mark = (node: Element) => {
      const style = getComputedStyle(node);
      return painted(style, "borderTop")
        ? edge(node, style.borderTopColor)
        : ratio(channels(shadow(node)), backdrop(node));
    };
    // The ring the keyboard paints: the focused control's outline, or the lead card's inset ring when it is a lead.
    const focused = document.activeElement;
    const focusMarks: (readonly [string, number])[] =
      focused?.matches(":focus-visible") &&
      focused.closest(".leads-band, .leads-workspace, #appStatusLine, dialog[open]")
        ? [focused].map((node) => {
            const own = getComputedStyle(node);
            const card = node.closest(".lead-card");
            const value = painted(own, "outline")
              ? Number.parseFloat(own.outlineOffset) < 0
                ? ratio(channels(own.outlineColor), backdrop(node))
                : edge(node, own.outlineColor)
              : card
                ? ratio(channels(shadow(card)), backdrop(card))
                : 0;
            return [`${node.matches(".lead-open") ? "lead" : name(node)} focus ring`, value] as const;
          })
        : [];
    const noText: string[] = [];
    if (focusOnly)
      return {
        text: noText,
        marks: focusMarks.filter(([, value]) => value < 3).map(([label, value]) => `${label} ${value.toFixed(2)}`),
        measured: focusMarks.map(([label]) => label),
      };
    // Placeholder text is text: it holds 4.5:1 against its field.
    const placeholders = all("input[placeholder], textarea[placeholder]")
      .filter((node) => (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) && !node.value)
      .map(
        (node) =>
          [
            `${node.matches("#leadSearch") ? "Search leads" : name(node)} placeholder`,
            ratio(channels(getComputedStyle(node, "::placeholder").color), backdrop(node)),
          ] as const,
      );
    // A bordered control's edge against what is behind it; a v2 button is told apart by its fill and its label,
    // whose contrast the text check above already reads.
    const bordered = all("button:not(:disabled), input, select, textarea").filter(
      (node) => !node.matches(".market-marker, .sr-only") && painted(getComputedStyle(node), "borderTop"),
    );
    const marks: (readonly [string, number])[] = [
      ...bordered.map(
        (node) =>
          [
            `${node.matches("input#leadSearch") ? "Search leads" : name(node)} edge`,
            edge(node, getComputedStyle(node).borderTopColor),
          ] as const,
      ),
      ...all('#quietFilter[aria-pressed="true"]').map((node) => ["Quiet leads pressed", mark(node)] as const),
      ...all('#marketCounts [aria-pressed="true"]').map((node) => ["chosen market", mark(node)] as const),
      ...all(".lead-card.is-selected").map((card) => ["chosen lead", mark(card)] as const),
      ...focusMarks,
    ];
    return {
      text: [
        ...new Set([
          ...text,
          ...placeholders.filter(([, value]) => value < 4.5).map(([label, value]) => `${label} ${value.toFixed(2)}`),
        ]),
      ],
      marks: marks.filter(([, value]) => value < 3).map(([label, value]) => `${label} ${value.toFixed(2)}`),
      measured: [...new Set([...marks, ...placeholders].map(([label]) => label))],
    };
  }, focusOnly);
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
    // At 844x390 only a coarse pointer, which this engine cannot emulate, brings the phone list; a mouse gets the
    // computer board. test/leads-touch-browser.browser.ts proves that size with real touch.
    { width: 740, height: 390 },
  ]) {
    await browser.setViewport(viewport);
    await openBoard(app, browser);
    if (viewport.width === 390) {
      const firstBadge = await browser.evaluate(() => {
        const badge = document.querySelector(".lead-row .lead-badge");
        const name = badge?.closest(".lead-row")?.querySelector("[data-lead-name]");
        if (!badge || !name) throw Error("Missing lead status or name");
        return badge.getBoundingClientRect().bottom <= name.getBoundingClientRect().top;
      });
      expect(firstBadge, "The attention tag comes before the name").toBe(true);
      const add = await browser.evaluate(() => {
        const action = document.querySelector("#addLead");
        if (!action) throw Error("Missing Add lead");
        const { backgroundColor, color } = getComputedStyle(action);
        const { left, width, height } = action.getBoundingClientRect();
        return { backgroundColor, color, left, width, height };
      });
      await app.open("/");
      const shell = await browser.evaluate(() => {
        const action = document.querySelector(".quick-add-trigger");
        if (!action) throw Error("Missing Quick add");
        const { backgroundColor, color } = getComputedStyle(action);
        const { left, width, height } = action.getBoundingClientRect();
        return { backgroundColor, color, left, width, height };
      });
      expect(add).toEqual(shell);
      await openBoard(app, browser);
    }
    const first = await leadsPhone(browser, true);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(first)}`;
    // A lead's name and its owner line show on the first screen, above the bottom menu.
    expect(first.firstLeadShown, report).toBe(true);
    expect(first.target, report).toBe(first.coarse ? 44 : 28);
    // A short screen pins nothing of the page's own, so the pinned bars never fill it.
    if (viewport.height <= 500) expect(first.pagePinned, report).toEqual([]);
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
    const row = document.querySelector("#leadBoard .lead-row");
    const owner = row?.querySelector(".v2-row-meta")?.getBoundingClientRect();
    const name = row?.querySelector(".v2-row-title")?.getBoundingClientRect();
    const box = dialog?.getBoundingClientRect();
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      firstLeadShown: Boolean(name && owner && name.top >= 0 && owner.bottom <= Math.min(bottomBar, innerHeight)),
      pagePinned: [...document.querySelectorAll(".leads-band, .leads-workspace *")]
        .filter((node) => ["sticky", "fixed"].includes(getComputedStyle(node).position) && node.checkVisibility())
        .map((node) => node.id || node.className),
      dialogInside: Boolean(box && box.left >= 0 && box.right <= innerWidth),
      dialog: box ? [dialog?.id ?? "", box.left, box.right, innerWidth] : null,
      // A list row ends a long name in an ellipsis by design; the lead's sheet shows it whole.
      clipped: [...(scope?.querySelectorAll("button:not(.v2-row), h2, h3, .lead-group-heading, a, summary") ?? [])]
        .filter((node) => visible(node) && !node.closest(".sr-only") && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim().slice(0, 40)),
      // The page's own target size: 44px under a coarse pointer, 28px with a mouse. A coarse pointer's 44px is also
      // proven with real touch in test/leads-touch-browser.browser.ts, since this engine cannot emulate one.
      coarse: matchMedia("(pointer: coarse)").matches,
      target: Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--touch")),
      // Every control a finger can reach is a whole target in both directions, links and disclosures included; with a
      // mouse, a link inside a line of text keeps the line's height (WCAG 2.5.8's inline exception).
      small: [
        ...(scope?.querySelectorAll(
          matchMedia("(pointer: coarse)").matches
            ? "button, a[href], input, select, textarea, summary, [data-drag-handle]"
            : "button, input, select, textarea, summary, [data-drag-handle]",
        ) ?? []),
      ]
        .filter((node) => visible(node) && !node.closest(".sr-only, .maplibregl-ctrl"))
        .filter((node) => {
          const rect = node.getBoundingClientRect();
          const target = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--touch"));
          return rect.height < target || rect.width < target;
        })
        .map(
          (node) =>
            `${node.textContent?.trim().slice(0, 30) || node.getAttribute("aria-label") || node.id} ${Math.round(node.getBoundingClientRect().width)}x${Math.round(node.getBoundingClientRect().height)}`,
        ),
    };
  }, top);
}
