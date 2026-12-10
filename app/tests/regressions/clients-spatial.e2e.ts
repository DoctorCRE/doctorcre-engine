import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { chromium, type Page } from "playwright";
import { z } from "zod";
import { CHROMIUM_SAFETY_ARGS } from "../../scripts/chromium-safety-args.mjs";
import { FIXTURE_NOW, freezeClock } from "../../scripts/fixture-clock.ts";
import { type ClientsState, clientsRead, richClientId, richDeals } from "../fixtures/clients-spatial.ts";
import { isPhone, settled, spatialTest } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
type Read = ClientsState | "failed" | "loading";
const tags = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 } as const;
const TILES = "/clients";
const LIST = "/clients?all=true";
const CARD = `/clients?record=${richClientId}`;

/** How the stubbed engine answers one Clients request in a state; a loading read is held until the test lets it go. */
function answer(url: string, state: Read) {
  const reply = (body: string, status = 200) => ({ status, body, contentType: "application/json" });
  if (/\/api\/engine\/clients\/[^/]+\/deals/.test(url))
    return reply(JSON.stringify({ deals: url.includes(richClientId) ? richDeals : [] }));
  // Filter's national accounts read their counts beside the list; other engine reads stay out of these tests.
  if (/\/api\/engine\/clients\/account-counts/.test(url)) return reply(JSON.stringify({ accounts: [] }));
  if (/\/api\/engine\/clients\//.test(url)) return reply("{}", 404);
  if (state === "failed") return reply("{}", 503);
  return reply(clientsRead(url, state === "loading" ? "typical" : state));
}
const clientsReads = (origin: string) => new RegExp(`^${origin}/api/(v1/business|engine)/clients`);

/** Clients reads answer the made-up directory in `stub.state`, which a test changes between page opens. */
async function stubClients(app: App, browser: Browser) {
  const origin = new URL(app.baseUrl ?? "").origin;
  const held: (() => void)[] = [];
  const stub: { state: Read; release(): void } = {
    state: "typical",
    release: () => {
      for (const go of held.splice(0)) go();
    },
  };
  await browser.route(clientsReads(origin), async (route) => {
    const state = stub.state;
    if (state === "loading" && !route.request.url.includes("/deals")) await new Promise<void>((go) => held.push(go));
    await route.fulfill(answer(route.request.url, state)).catch(() => null);
  });
  return stub;
}

const ready: Record<Read, string> = {
  heavy: "#recordList .record-row",
  typical: "#recordList .record-row",
  sparse: "#recordList .record-row",
  empty: "#recordList .record-empty",
  failed: "#recordList .record-empty",
  loading: '#listRegion[aria-busy="true"]',
};

async function open(app: App, browser: Browser, stub: { state: Read; release(): void }, state: Read, path: string) {
  stub.release();
  stub.state = state;
  await app.open(path);
  await expect(browser.locator(ready[state]).first()).toBeVisible();
  if (path.includes("record=")) await expect(browser.locator("#recordPanel .client-deal").first()).toBeVisible();
  await settled(browser);
}

const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1680, height: 1050 },
  { width: 1920, height: 1080 },
];
const states: Read[] = ["loading", "failed", "empty", "sparse", "typical", "heavy"];

/** How the grouped table and the docked pane sit on a computer screen. */
function clientsFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const sheet = document.getElementById("appSheet")?.getBoundingClientRect();
    const list = document.getElementById("listRegion");
    const pane = document.getElementById("recordPanel");
    const paneBox = pane && !pane.hidden ? pane.getBoundingClientRect() : null;
    const scroller = pane?.querySelector(".v2-pane-body");
    const band = [
      ...document.querySelectorAll<HTMLElement>("#scopeSwitch, #searchInput, #filterButton, #groupBy, #resultSummary"),
    ].filter((node) => node.checkVisibility());
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      listSideways: list ? list.scrollWidth - list.clientWidth : 0,
      listHeight: Math.round(list?.getBoundingClientRect().height ?? 0),
      bandRows: new Set(
        band.map((node) =>
          Math.round((node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2) / 8),
        ),
      ).size,
      rowHeights: [
        ...new Set(
          [...document.querySelectorAll("#recordList .record-item")].map((row) =>
            Math.round(row.getBoundingClientRect().height),
          ),
        ),
      ],
      selected: document.querySelectorAll("#recordList .record-item.is-selected").length,
      paneWidth: paneBox ? Math.round(paneBox.width) : 0,
      paneAtEdge: Boolean(
        sheet && paneBox && Math.abs(sheet.right - paneBox.right) <= 1 && paneBox.bottom <= sheet.bottom + 1,
      ),
      listWidth: Math.round(list?.getBoundingClientRect().width ?? 0),
      paneScrolls: scroller ? scroller.scrollHeight > scroller.clientHeight : false,
      clipped: [...document.querySelectorAll(".list-head > *, #directoryTabs .v2-tab, .group-heading h2")]
        .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
    };
  });
}

test(
  "#2206 Clients fill a computer screen without the page scrolling in every state",
  tags,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    const stub = await stubClients(app, browser);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      for (const state of states) {
        await open(app, browser, stub, state, LIST);
        const fit = await clientsFit(browser);
        const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
        expect(fit.page, report).toBeLessThanOrEqual(0);
        expect(fit.region, report).toBeLessThanOrEqual(0);
        expect(fit.sideways, report).toBeLessThanOrEqual(0);
        expect(fit.listSideways, report).toBeLessThanOrEqual(0);
        expect(fit.listHeight, report).toBeGreaterThanOrEqual(300);
        expect(fit.bandRows, report).toBe(1);
        expect(fit.clipped, report).toEqual([]);
        if (state === "heavy" || state === "typical") expect(fit.rowHeights, report).toEqual([36]);
      }
    }
    stub.release();
  },
);

const tilesReady: Record<Read, string> = {
  heavy: "#vendorTiles a[data-tile]",
  typical: "#vendorTiles a[data-tile]",
  sparse: "#vendorTiles a[data-tile]",
  empty: "#vendorTiles a[data-tile]",
  failed: '#vendorTiles [role="alert"]',
  loading: '#vendorTiles [aria-busy="true"]',
};

/** How the category tiles sit on the sheet: no page or sideways scroll, each tile whole and apart from the next. */
function tilesFit(browser: Browser) {
  return browser.evaluate(() => {
    const sheet = document.getElementById("appSheet")?.getBoundingClientRect();
    const slot = document.getElementById("appMainSlot");
    const boxes = [...document.querySelectorAll("#vendorTiles a[data-tile]")].map((tile) =>
      tile.getBoundingClientRect(),
    );
    const apart = boxes.every((box, n) =>
      boxes
        .slice(n + 1)
        .every(
          (next) =>
            box.right <= next.left || next.right <= box.left || box.bottom <= next.top || next.bottom <= box.top,
        ),
    );
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      outside: boxes.filter((box) => !sheet || box.left < sheet.left || box.right > sheet.right).length,
      apart,
      clipped: [...document.querySelectorAll("#vendorTiles .vendor-tile-name, #directoryTabs .v2-tab")]
        .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      alert: document.querySelector('#vendorTiles [role="alert"] .empty-title')?.textContent ?? null,
    };
  });
}

test(
  "#2633 Clients opens on category tiles that fit a computer screen in every state",
  tags,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    const stub = await stubClients(app, browser);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      for (const state of states) {
        stub.release();
        stub.state = state;
        await app.open(TILES);
        await expect(browser.locator(tilesReady[state]).first()).toBeVisible();
        await settled(browser);
        const fit = await tilesFit(browser);
        const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
        expect(fit.page, report).toBeLessThanOrEqual(0);
        expect(fit.region, report).toBeLessThanOrEqual(0);
        expect(fit.sideways, report).toBeLessThanOrEqual(0);
        expect(fit.outside, report).toBe(0);
        expect(fit.apart, report).toBe(true);
        expect(fit.clipped, report).toEqual([]);
        if (state === "failed") expect(fit.alert, report).toBe("This did not load");
      }
    }
    stub.release();
  },
);

test(
  "#2633 a tile opens its list under a scope bar, and the bar leads back to the tiles",
  tags,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    const stub = await stubClients(app, browser);
    await browser.setViewport({ width: 1280, height: 800 });
    stub.state = "heavy";
    await app.open(TILES);
    await browser.locator('#vendorTiles a[data-tile="national"]').click();
    await expect(browser.locator("#recordList .record-row").first()).toBeVisible();
    expect(await browser.evaluate(() => new URL(location.href).searchParams.get("tile"))).toBe("national");
    expect(await browser.locator("#vendorScopeTitle").textContent()).toMatch(/^National accounts\s*\d+$/);
    const fit = await clientsFit(browser);
    expect(fit.page, JSON.stringify(fit)).toBeLessThanOrEqual(0);
    expect(fit.sideways, JSON.stringify(fit)).toBeLessThanOrEqual(0);
    await browser.locator("#vendorScope [data-tiles-back]").click();
    await expect(browser.locator('#vendorTiles a[data-tile="national"]')).toBeVisible();
    expect(
      await browser.evaluate(() =>
        document.activeElement instanceof HTMLElement ? (document.activeElement.dataset.tile ?? null) : null,
      ),
    ).toBe("national");
  },
);

test("#2206 a client's record docks beside the table and each scrolls itself", tags, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  const stub = await stubClients(app, browser);
  for (const viewport of computerSizes) {
    await browser.setViewport(viewport);
    await open(app, browser, stub, "heavy", CARD);
    const fit = await clientsFit(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
    expect(fit.page, report).toBeLessThanOrEqual(0);
    expect(fit.sideways, report).toBeLessThanOrEqual(0);
    expect(fit.paneWidth, report).toBe(400);
    expect(fit.paneAtEdge, report).toBe(true);
    expect(fit.listWidth, report).toBeGreaterThanOrEqual(480);
    expect(fit.selected, report).toBe(1);
  }
  // The rich record outgrows its pane on a short screen, so the pane's body scrolls under its fixed band.
  await browser.setViewport({ width: 1024, height: 768 });
  await open(app, browser, stub, "heavy", CARD);
  expect((await clientsFit(browser)).paneScrolls).toBe(true);
});

test(
  "#2206 a direct client link opens in the pane and Escape returns focus to the table",
  tags,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    const stub = await stubClients(app, browser);
    await browser.setViewport({ width: 1280, height: 800 });
    await open(app, browser, stub, "heavy", CARD);
    expect(await browser.locator("#recordPanel").getAttribute("aria-modal")).toBe(null);
    await browser.keyboard.press("Escape");
    await expect(browser.locator("#recordPanel")).toBeHidden();
    expect(await browser.evaluate(() => new URL(location.href).searchParams.has("record"))).toBe(false);
    expect(
      await browser.evaluate(() =>
        Boolean(document.activeElement?.closest("#listRegion, .directory-band, #resultSummary")),
      ),
    ).toBe(true);
  },
);

test("#2206 Shift+Tab never leaves focus under the table's sticky headings", tags, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  const stub = await stubClients(app, browser);
  await browser.setViewport({ width: 1024, height: 768 });
  await open(app, browser, stub, "heavy", LIST);
  // Focus a row well down the table, with the one before it scrolled under the pinned headings.
  await browser.evaluate(() => {
    const pane = document.getElementById("listRegion");
    const rows = [...document.querySelectorAll<HTMLElement>("#recordList .record-row")];
    const target = rows[14];
    if (!pane || !target) return null;
    target.focus({ preventScroll: true });
    pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 40;
    return null;
  });
  await browser.keyboard.press("Shift+Tab");
  await browser.keyboard.press("Shift+Tab");
  await settled(browser);
  const placed = await browser.evaluate(() => {
    const focused = document.activeElement;
    const box = (focused?.closest(".record-item") ?? focused)?.getBoundingClientRect();
    const pinned = [...document.querySelectorAll(".list-head, .group-heading")]
      .map((node) => node.getBoundingClientRect())
      .filter((head) => box && head.top <= box.top && head.bottom > box.top);
    return {
      inside: Boolean(focused?.closest("#listRegion")),
      ring: focused?.matches(":focus-visible") ?? false,
      covered: pinned.length,
    };
  });
  expect(placed, JSON.stringify(placed)).toEqual({ inside: true, ring: true, covered: 0 });
});

/** Text against what is behind it inside the table and the pane, at 4.5:1. */
function textContrast(browser: Browser) {
  return browser.evaluate(() => {
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!probe) throw Error("No 2D canvas");
    const rgba = (value: string) => {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = "#000";
      probe.fillStyle = value;
      probe.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: number[], under: number[]) => {
      const alpha = top[3] ?? 1;
      return under.map((value, index) => (index === 3 ? 1 : (top[index] ?? 0) * alpha + value * (1 - alpha)));
    };
    const luminance = (c: number[]) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
        const s = (c[index] ?? 0) / 255;
        return sum + weight * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
      }, 0);
    const ratio = (a: number[], b: number[]) => {
      const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
    };
    const ground = (node: Element | null) => {
      const chain: Element[] = [];
      for (let parent = node; parent; parent = parent.parentElement) chain.unshift(parent);
      return chain.reduce(
        (under, parent) => over(rgba(getComputedStyle(parent).backgroundColor), under),
        [255, 255, 255, 1],
      );
    };
    const failures: string[] = [];
    let texts = 0;
    for (const node of document.querySelectorAll("#appActionsSlot *, #appToolsSlot *, #listRegion *, #recordPanel *")) {
      const own = [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim());
      if (!own || !node.checkVisibility({ visibilityProperty: true }) || node.closest(":disabled, .fact-label"))
        continue;
      texts++;
      const value = ratio(over(rgba(getComputedStyle(node).color), ground(node)), ground(node));
      if (value < 4.5) failures.push(`${node.tagName} "${node.textContent?.trim().slice(0, 24)}" ${value}`);
    }
    return { failures, texts };
  });
}

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(
    `#2206 Clients holds WCAG AA contrast in ${theme} with Color Assist ${assist}`,
    tags,
    async ({ app, browser }) => {
      const stub = await stubClients(app, browser);
      if (!(await isPhone(browser))) await browser.setViewport({ width: 1280, height: 800 });
      await open(app, browser, stub, "heavy", (await isPhone(browser)) ? LIST : CARD);
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      await settled(browser);
      const found = await textContrast(browser);
      expect(found.failures, JSON.stringify(found)).toEqual([]);
      expect(found.texts).toBeGreaterThan(40);
      await browser.locator("#scopeSwitch button").first().focus();
      await browser.keyboard.press("Tab");
      await browser.keyboard.press("Shift+Tab");
      const ring = await browser.evaluate(() => {
        const target = document.activeElement;
        if (!(target instanceof HTMLElement)) return null;
        const style = getComputedStyle(target);
        return { visible: target.matches(":focus-visible"), style: style.outlineStyle, width: style.outlineWidth };
      });
      expect(ring).toEqual({ visible: true, style: "solid", width: "2px" });
    },
  );

const seededSession = z.object({ cookie: z.object({ name: z.string(), value: z.string(), url: z.string() }) });

/** The suite's engine has no touch emulation, so a touch screen is its own Chromium with the same session and stubs. */
async function touchScreen(app: App) {
  if (!app.baseUrl) throw Error("The touch screen needs the fixture app's address");
  const origin = new URL(app.baseUrl).origin;
  const response = await fetch(new URL("/api/test/seed", origin), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ namespace: `spatial-touch-${crypto.randomUUID()}`, viewer: "joe", variant: "realistic" }),
  });
  if (!response.ok) throw Error(`Fixture seed failed: ${response.status}`);
  const { cookie } = seededSession.parse(await response.json());
  const engine = await chromium.launch({ args: [...CHROMIUM_SAFETY_ARGS] });
  const context = await engine.newContext({ hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  await context.addCookies([cookie]);
  await context.addInitScript(`(${freezeClock})(${JSON.stringify(FIXTURE_NOW)})`);
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (new URL(url).origin !== origin) return route.abort();
    if (clientsReads(origin).test(url)) return route.fulfill(answer(url, "heavy"));
    return route.continue();
  });
  const page: Page = await context.newPage();
  return { page, origin, close: () => engine.close() };
}

/** Every control on screen is at least 44px each way, and a tap at its middle, once scrolled to, lands on it. */
function reach(roots: string) {
  const controls = [...document.querySelectorAll<HTMLElement>(roots)].filter(
    (node) => node.checkVisibility({ visibilityProperty: true }) && !node.closest("[inert], .visually-hidden"),
  );
  const scroller = document.scrollingElement ?? document.documentElement;
  const start = scroller.scrollTop;
  // A phone row's link lays out as its row, so the row is the box a finger meets.
  const boxOf = (node: HTMLElement) => (node.matches(".record-row") ? (node.closest(".record-item") ?? node) : node);
  const small = controls
    .map((node) => [node, boxOf(node).getBoundingClientRect()] as const)
    .filter(([, box]) => box.width < 43.5 || box.height < 43.5)
    .map(
      ([node, box]) =>
        `${node.textContent?.trim().slice(0, 24) || node.getAttribute("aria-label")} ${Math.round(box.width)}x${Math.round(box.height)}`,
    );
  const covered = controls
    .filter((node) => {
      node.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return !hit || !boxOf(node).contains(hit);
    })
    .map((node) => node.textContent?.trim().slice(0, 24) || node.getAttribute("aria-label"));
  scroller.scrollTop = start;
  return { sideways: document.documentElement.scrollWidth - innerWidth, measured: controls.length, small, covered };
}

const ON_PAGE = "#listRegion :is(a[href], button), #appToolsSlot :is(button, input), #directoryPhoneTabs button";
const ON_TILES = "#vendorTiles a[data-tile], #appToolsSlot :is(button, input), #directoryPhoneTabs button";
const IN_SHEET = "#recordSheet :is(a[href], button, input, summary, select, textarea)";
const touchSizes = [
  { width: 320, height: 568 },
  { width: 390, height: 700 },
  { width: 390, height: 844 },
  { width: 420, height: 800 },
  { width: 740, height: 390 },
  { width: 844, height: 390 },
];

test(
  "#2206 Clients reads cleanly and every control takes a tap on a phone or touch screen",
  tags,
  async ({ app, browser }) => {
    if (!(await isPhone(browser))) return;
    const { page, origin, close } = await touchScreen(app);
    try {
      for (const viewport of touchSizes) {
        const size = `${viewport.width}x${viewport.height}`;
        await page.setViewportSize(viewport);
        await page.goto(`${origin}${LIST}`);
        await page.locator("#recordList .record-row").first().waitFor();
        const list = await page.evaluate(reach, ON_PAGE);
        const report = `list ${size}: ${JSON.stringify(list)}`;
        expect(list.sideways, report).toBeLessThanOrEqual(0);
        expect(list.measured, report).toBeGreaterThan(5);
        expect(list.small, report).toEqual([]);
        expect(list.covered, report).toEqual([]);
        // The record opens as a bottom sheet over the list, every control in reach, and Close returns to the same row.
        await page.locator(`#row-${richClientId}`).tap();
        await page.locator("#recordSheet[open] .client-deal").first().waitFor();
        const sheet = await page.evaluate(reach, IN_SHEET);
        const box = await page.evaluate(() => {
          const node = document.querySelector("#recordSheet[open]")?.getBoundingClientRect();
          return node
            ? {
                width: Math.round(node.width),
                bottom: Math.round(node.bottom),
                modal: document.querySelector("#recordSheet:modal") !== null,
              }
            : null;
        });
        const sheetReport = `sheet ${size}: ${JSON.stringify({ sheet, box })}`;
        expect(sheet.sideways, sheetReport).toBeLessThanOrEqual(0);
        expect(sheet.small, sheetReport).toEqual([]);
        expect(sheet.covered, sheetReport).toEqual([]);
        expect(box, sheetReport).toEqual({ width: viewport.width, bottom: viewport.height, modal: true });
        await page.locator("#recordClose").tap();
        await page.locator("#recordSheet[open]").waitFor({ state: "detached" });
        const back = await page.evaluate(() => ({
          record: new URL(location.href).searchParams.get("record"),
          focused: document.activeElement?.closest(".record-row")?.id ?? null,
          sideways: document.documentElement.scrollWidth - innerWidth,
        }));
        expect(back, `back ${size}`).toEqual({ record: null, focused: `row-${richClientId}`, sideways: 0 });
      }
    } finally {
      await close();
    }
  },
);

test(
  "#2633 Client tiles stack on a phone or touch screen and every tile takes a tap",
  tags,
  async ({ app, browser }) => {
    if (!(await isPhone(browser))) return;
    const { page, origin, close } = await touchScreen(app);
    try {
      for (const viewport of touchSizes) {
        const size = `${viewport.width}x${viewport.height}`;
        await page.setViewportSize(viewport);
        await page.goto(`${origin}${TILES}`);
        await page.locator("#vendorTiles a[data-tile]").first().waitFor();
        const tiles = await page.evaluate(reach, ON_TILES);
        const report = `tiles ${size}: ${JSON.stringify(tiles)}`;
        expect(tiles.sideways, report).toBeLessThanOrEqual(0);
        expect(tiles.measured, report).toBeGreaterThan(8);
        expect(tiles.small, report).toEqual([]);
        expect(tiles.covered, report).toEqual([]);
        await page.locator('#vendorTiles a[data-tile="all"]').tap();
        await page.locator("#recordList .record-row").first().waitFor();
        const back = page.locator("#vendorScope [data-tiles-back]");
        const box = await back.boundingBox();
        expect(box && box.height >= 44, `back ${size}: ${JSON.stringify(box)}`).toBe(true);
        await back.tap();
        await page.locator("#vendorTiles a[data-tile]").first().waitFor();
      }
    } finally {
      await close();
    }
  },
);
