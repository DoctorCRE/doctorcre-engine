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
const LIST = "/clients?all=true";
const CARD = `${LIST}&record=${richClientId}`;

/** How the stubbed engine answers one Clients request in a state; a loading read is held until the test lets it go. */
function answer(url: string, state: Read) {
  const reply = (body: string, status = 200) => ({ status, body, contentType: "application/json" });
  if (/\/api\/engine\/clients\/[^/]+\/deals/.test(url))
    return reply(JSON.stringify({ deals: url.includes(richClientId) ? richDeals : [] }));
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
  heavy: "#directoryTiles a.directory-tile, #recordList .record-row",
  typical: "#directoryTiles a.directory-tile, #recordList .record-row",
  sparse: "#directoryTiles a.directory-tile, #recordList .record-row",
  empty: "#directoryTiles a.directory-tile, #recordList .record-empty",
  failed: '#directoryTiles [role="alert"], #noticeRegion [role="alert"], #recordList .record-empty, .record-empty',
  loading: '#directoryTiles[aria-busy="true"], #listRegion[aria-busy="true"]',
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

test("#2206 a direct client link keeps keyboard focus in the drawer", tags, async ({ app, browser }) => {
  const stub = await stubClients(app, browser);
  await browser.setViewport({ width: 844, height: 390 });
  await open(app, browser, stub, "heavy", `/clients?record=${richClientId}`);
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let i = 0; i < 30; i++) {
      await browser.keyboard.press(key);
      expect(
        await browser.evaluate(() => Boolean(document.getElementById("recordPanel")?.contains(document.activeElement))),
      ).toBe(true);
    }
  }
  expect(await browser.locator("#recordPanel").getAttribute("aria-modal")).toBe("true");
  await browser.locator("#recordBack").click();
  await expect(browser.locator("#recordPanel")).toBeHidden();
  await browser.locator("#searchInput").focus();
  expect(await browser.evaluate(() => document.activeElement?.id ?? null)).toBe("searchInput");
});

type Fit = Awaited<ReturnType<typeof clientsFit>>;
function clientsFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const frame = document.querySelector(".business-shell")?.getBoundingClientRect();
    const tiles = document.getElementById("directoryTiles");
    const list = document.getElementById("listRegion");
    const pane = tiles && !tiles.hidden ? tiles : list;
    const card = document.getElementById("recordPanel");
    const cardBox = card && !card.hidden ? card.getBoundingClientRect() : null;
    const panes = [pane, cardBox ? card : null].filter((node): node is HTMLElement => Boolean(node));
    const bar = [
      document.getElementById("searchInput"),
      ...document.querySelectorAll<HTMLElement>("#tableFilters:not([hidden]) > button"),
    ].filter((node) => node?.checkVisibility());
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      frameBottom: frame ? frame.bottom - innerHeight : Number.POSITIVE_INFINITY,
      // The surface starts 12px under the top bar, like Home, the Deals board and a Vendors category.
      inset: frame && slot ? Math.round(frame.top - slot.getBoundingClientRect().top) : null,
      pane: pane?.id ?? null,
      paneHeight: Math.round(pane?.getBoundingClientRect().height ?? 0),
      contained: panes.every((node) => getComputedStyle(node).overscrollBehaviorY === "contain"),
      // A pane's fold shows exactly while it holds more below what it shows.
      folds: panes
        .filter(
          (node) =>
            (getComputedStyle(node, "::after").visibility === "visible") !==
            node.scrollHeight - node.clientHeight - node.scrollTop > 1,
        )
        .map((node) => node.id),
      barRows: new Set(bar.map((node) => Math.round((node?.getBoundingClientRect().top ?? 0) / 4))).size,
      tallRows: [...document.querySelectorAll("#recordList .record-row")]
        .filter((row) => row.getBoundingClientRect().height > 40)
        .map((row) => row.textContent?.trim().slice(0, 30)),
      selected: document.querySelectorAll("#recordList .record-row.selected").length,
      cardInside: Boolean(
        frame &&
          cardBox &&
          cardBox.top >= frame.top - 1 &&
          cardBox.bottom <= frame.bottom + 1 &&
          cardBox.right <= frame.right + 1 &&
          cardBox.left >= frame.left,
      ),
      cardWidth: cardBox ? Math.round(cardBox.width) : 0,
      cardShare: frame && cardBox ? cardBox.width / frame.width : 0,
      listWidth: Math.round(list?.getBoundingClientRect().width ?? 0),
      cardScrolls: card && cardBox ? card.scrollHeight > card.clientHeight : false,
      cardHeadSticky:
        getComputedStyle(card?.querySelector(".record-panel-head") ?? document.body).position === "sticky",
      clipped: [...document.querySelectorAll(".tile-name, .tile-mix li, #tableFilters > button, .list-head button")]
        .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
    };
  });
}

function expectFlush(fit: Fit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(0);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.inset, report).toBe(12);
  expect(fit.frameBottom, report).toBeLessThanOrEqual(0);
  expect(fit.paneHeight, report).toBeGreaterThanOrEqual(300);
  expect(fit.contained, report).toBe(true);
  expect(fit.folds, report).toEqual([]);
  expect(fit.barRows, report).toBe(1);
  expect(fit.tallRows, report).toEqual([]);
  expect(fit.clipped, report).toEqual([]);
}

/** A pane that holds more marks its fold, which clears once its last row, tile or section shows. */
async function foldClears(browser: Browser, pane: string, size: string) {
  // Scrolling to the end can read the next page, so each look scrolls to the end again.
  const fold = (toEnd: boolean) =>
    browser.evaluate(
      ([selector, toEnd]) => {
        const node = document.querySelector(selector);
        if (!node || node.scrollHeight <= node.clientHeight + 1) return "fits";
        if (toEnd) node.scrollTo({ top: node.scrollHeight, behavior: "instant" });
        return getComputedStyle(node, "::after").visibility;
      },
      [pane, toEnd] as const,
    );
  if ((await fold(false)) === "fits") return;
  await expect.poll(() => fold(false)).toBe("visible");
  await expect.poll(() => fold(true)).toBe("hidden");
  const fit = await fitted(browser);
  expect(fit.page, `${pane} ${size}`).toBeLessThanOrEqual(0);
  expect(fit.region, `${pane} ${size}`).toBeLessThanOrEqual(0);
}

/** The fit once every pane's fold agrees with its scroll, which scroll-state queries settle a frame or two late. */
async function fitted(browser: Browser) {
  await expect.poll(async () => (await clientsFit(browser)).folds).toEqual([]);
  return clientsFit(browser);
}

for (const where of ["tiles", "list"] as const)
  test(
    `#2206 Clients ${where} fill a computer screen without scrolling in every state`,
    tags,
    async ({ app, browser }) => {
      if (await isPhone(browser)) return;
      const stub = await stubClients(app, browser);
      for (const viewport of computerSizes) {
        await browser.setViewport(viewport);
        for (const state of states) {
          await open(app, browser, stub, state, where === "tiles" ? "/clients" : LIST);
          const fit = await fitted(browser);
          const report = `${where} ${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
          expectFlush(fit, report);
          expect(fit.pane, report).toBe(where === "tiles" ? "directoryTiles" : "listRegion");
          if (state === "heavy") await foldClears(browser, `#${fit.pane}`, `${viewport.width}x${viewport.height}`);
        }
      }
      stub.release();
    },
  );

test("#2206 a client's card docks beside the table and each pane scrolls itself", tags, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  const stub = await stubClients(app, browser);
  for (const viewport of computerSizes) {
    await browser.setViewport(viewport);
    await open(app, browser, stub, "heavy", CARD);
    const list = await fitted(browser);
    // A status count narrows the table beside the open card; the bar and the card stay put.
    await browser.locator('#tableFilters [data-status-filter="active_deal"]').click();
    await expect(browser.locator('#tableFilters [aria-pressed="true"]')).toBeVisible();
    await settled(browser);
    const filtered = await fitted(browser);
    for (const [name, fit] of Object.entries({ list, filtered })) {
      const report = `${name} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectFlush(fit, report);
      expect(fit.cardInside, report).toBe(true);
      expect(fit.cardWidth, report).toBeGreaterThanOrEqual(340);
      expect(fit.cardWidth, report).toBeLessThanOrEqual(420);
      expect(fit.cardShare, report).toBeLessThanOrEqual(0.4);
      expect(fit.listWidth, report).toBeGreaterThanOrEqual(560);
      expect(fit.cardHeadSticky, report).toBe(true);
      expect(fit.selected, report).toBe(1);
    }
    for (const pane of ["#listRegion", "#recordPanel"])
      await foldClears(browser, pane, `${viewport.width}x${viewport.height}`);
  }
  // The rich card outgrows its pane on a short screen, so it scrolls itself.
  await browser.setViewport({ width: 1024, height: 768 });
  await open(app, browser, stub, "heavy", CARD);
  expect((await clientsFit(browser)).cardScrolls).toBe(true);
});

test(
  "#2206 Shift+Tab never leaves focus under the table's or the card's pinned head",
  tags,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    const stub = await stubClients(app, browser);
    await browser.setViewport({ width: 1024, height: 768 });
    await open(app, browser, stub, "heavy", CARD);
    for (const [scroller, head, controls] of [
      ["#listRegion", ".list-head", "#recordList :is(a, button)"],
      ["#recordPanel", ".record-panel-head", "#recordPanel .record-panel-body :is(a[href], button, summary)"],
    ] as const) {
      // Focus a control well down the pane, with the one before it scrolled under the pane's pinned head.
      await browser.evaluate(
        ([scroller, head, controls]) => {
          const pane = document.querySelector<HTMLElement>(scroller);
          const pinned = pane?.querySelector(head)?.getBoundingClientRect();
          const stops = [...document.querySelectorAll<HTMLElement>(controls)].filter((node) => node.checkVisibility());
          const target = stops[Math.min(8, stops.length - 1)];
          if (!pane || !pinned || !target) return null;
          target.focus({ preventScroll: true });
          pane.scrollTop += target.getBoundingClientRect().top - pinned.bottom - 2;
          return null;
        },
        [scroller, head, controls] as const,
      );
      await browser.keyboard.press("Shift+Tab");
      await settled(browser);
      const placed = await browser.evaluate(
        ([scroller, head]) => {
          const focused = document.activeElement;
          const pinned = document.querySelector(scroller)?.querySelector(head)?.getBoundingClientRect();
          const box = focused?.getBoundingClientRect();
          return {
            inside: Boolean(focused && document.querySelector(scroller)?.contains(focused)),
            ring: focused?.matches(":focus-visible") ?? false,
            clear: box && pinned ? Math.round(box.top - pinned.bottom) : null,
          };
        },
        [scroller, head] as const,
      );
      expect(placed.inside, `${scroller} ${JSON.stringify(placed)}`).toBe(true);
      expect(placed.ring, `${scroller} ${JSON.stringify(placed)}`).toBe(true);
      expect(placed.clear, `${scroller} ${JSON.stringify(placed)}`).toBeGreaterThanOrEqual(0);
    }
  },
);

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
      const phone = await isPhone(browser);
      const stub = await stubClients(app, browser);
      const paint = async () => {
        await browser.evaluate(
          ([theme, assist]) => {
            document.documentElement.dataset.theme = theme;
            document.documentElement.dataset.colorAssist = assist;
            return null;
          },
          [theme, assist] as const,
        );
        await settled(browser);
      };
      const measured: Record<string, Awaited<ReturnType<typeof clientsContrast>>> = {};
      for (const [name, state, path] of [
        ["tiles", "heavy", "/clients"],
        ["failed tiles", "failed", "/clients"],
        ["list", "heavy", LIST],
      ] as const) {
        if (!phone) await browser.setViewport({ width: 1024, height: 768 });
        await open(app, browser, stub, state, path);
        await paint();
        measured[name] = await clientsContrast(browser);
      }
      await browser.locator('#tableFilters [data-status-filter="active_deal"]').click();
      await expect(browser.locator('#tableFilters [aria-pressed="true"]')).toBeVisible();
      await settled(browser);
      // A chosen count with keyboard focus draws the focus ring beside its chosen ring, never instead of it.
      await browser.keyboard.press("Shift+Tab");
      await browser.keyboard.press("Tab");
      measured.chosen = await clientsContrast(browser);
      await browser.locator(`#row-${richClientId} .row-name`).click();
      await expect(browser.locator("#recordPanel .client-deal").first()).toBeVisible();
      await settled(browser);
      measured.card = await clientsContrast(browser);
      if (!phone) {
        for (const selector of ["#scopeSwitch button", "#tableFilters > button"]) {
          await browser.locator(selector).first().focus();
          await browser.keyboard.press("Tab");
          await browser.keyboard.press("Shift+Tab");
          const focus = await browser.evaluate((selector) => {
            const target = document.activeElement;
            if (!(target instanceof HTMLElement)) return null;
            const style = getComputedStyle(target);
            return {
              visible: target.matches(`${selector}:focus-visible`),
              offset: style.outlineOffset,
              width: style.outlineWidth,
            };
          }, selector);
          expect(focus, selector).toEqual({ visible: true, offset: "-2px", width: "2px" });
        }
      }
      for (const [state, { text, marks }] of Object.entries(measured)) {
        expect(text, `text under 4.5:1 in the ${state}`).toEqual([]);
        expect(marks, `edges, fields, chosen marks and fold cues under 3:1 in the ${state}`).toEqual([]);
      }
      expect(measured.chosen?.focus, JSON.stringify(measured.chosen?.focus)).toMatchObject({
        chosen: true,
        ring: true,
        outlineOnlyWhenFocused: true,
      });
      expect([...Object.values(measured).flatMap(({ names }) => names)]).toEqual(
        expect.arrayContaining([
          "tile seam",
          "search edge",
          "search placeholder",
          "filter edge",
          "chosen filter",
          "Refresh edge",
          "focus ring",
          ...(phone ? [] : ["chosen row", "directoryTiles fold cue", "listRegion fold cue", "recordPanel fold cue"]),
        ]),
      );
      // A failed read says so in its own words beside a warning edge; it is never a zero count.
      expect(measured["failed tiles"]?.failure, JSON.stringify(measured["failed tiles"])).toMatchObject({
        alert: "This did not load",
        summary: "Nothing loaded",
        warned: true,
      });
    },
  );

/** Text against what is behind it; edges, the chosen count and row, the placeholder and fold cues against their surface. */
function clientsContrast(browser: Browser) {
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
    const card = document.getElementById("recordPanel");
    const modal = Boolean(card && !card.hidden && card.getAttribute("aria-modal") === "true");
    const roots = [modal ? null : document.getElementById("main"), card && !card.hidden ? card : null].filter(
      (root): root is HTMLElement => Boolean(root),
    );
    const pick = (selector: string) =>
      roots.flatMap((root) => [...root.querySelectorAll(selector)]).filter((node) => node.checkVisibility());
    const text = pick("*")
      .filter(
        (node) =>
          !node.closest(".visually-hidden, [aria-hidden='true'], :disabled") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const edge = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
    const ring = (node: Element) =>
      ratio(
        channels(getComputedStyle(node).boxShadow.match(/(rgb|oklab|color)[^)]*\)/)?.[0] ?? "transparent"),
        backdrop(node),
      );
    // Only a painted edge counts: no width or no style reads as no edge at all.
    const border = (node: Element) => {
      const style = getComputedStyle(node);
      return Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== "none"
        ? style.borderTopColor
        : "transparent";
    };
    const search = document.getElementById("searchInput");
    const placeholder = (field: Element) =>
      ratio(channels(getComputedStyle(field, "::placeholder").color), backdrop(field));
    // Placeholder text is text, so it holds 4.5:1.
    if (search?.checkVisibility() && !modal && placeholder(search) < 4.5)
      text.push(`placeholder ${placeholder(search).toFixed(2)}`);
    const focused = document.activeElement;
    const chosen = pick('#tableFilters > button[aria-pressed="true"]');
    const marks: (readonly [string, number])[] = [
      ...pick("#directoryTiles a.directory-tile").map(
        (tile) =>
          [
            "tile seam",
            ratio(
              channels(getComputedStyle(tile).boxShadow.match(/(rgb|oklab|color)[^)]*\)/)?.[0] ?? ""),
              backdrop(tile.parentElement),
            ),
          ] as const,
      ),
      ...[search]
        .filter((field): field is HTMLElement => Boolean(field?.checkVisibility()) && !modal)
        .flatMap((field) => [
          ["search edge", edge(field, border(field))] as const,
          ["search placeholder", placeholder(field)] as const,
        ]),
      ...pick("#tableFilters > button").map((chip) => ["filter edge", edge(chip, border(chip))] as const),
      ...chosen.map((chip) => ["chosen filter", ring(chip)] as const),
      ...pick(".record-row.selected").map((row) => ["chosen row", ring(row)] as const),
      ...pick("[data-retry], #recordPanel button.action").map(
        (button) =>
          [
            `${button.getAttribute("aria-label") ?? button.textContent?.trim()} edge`,
            edge(button, border(button)),
          ] as const,
      ),
      ...pick("#directoryTiles, #listRegion")
        .concat(card && !card.hidden && !modal ? [card] : [])
        .filter((pane) => getComputedStyle(pane, "::after").visibility === "visible")
        .map(
          (pane) =>
            [
              `${pane.id} fold cue`,
              edge(pane.firstElementChild ?? pane, getComputedStyle(pane, "::after").borderTopColor),
            ] as const,
        ),
      [
        "focus ring",
        ratio(
          channels(getComputedStyle(document.documentElement).getPropertyValue("--focus-ring")),
          backdrop(roots[0] ?? null),
        ),
      ] as const,
    ];
    const alert = document.querySelector<HTMLElement>('#directoryTiles [role="alert"]');
    const alertStyle = alert ? getComputedStyle(alert) : null;
    const warned = alertStyle
      ? Number.parseFloat(alertStyle.borderTopWidth) >= 1 &&
        alertStyle.borderInlineStartWidth === alertStyle.borderTopWidth &&
        alertStyle.borderTopStyle !== "none"
      : false;
    return {
      text: [...new Set(text)],
      marks: [...new Set(marks.filter(([, value]) => value < 3).map(([name, value]) => `${name} ${value.toFixed(2)}`))],
      names: [...new Set(marks.map(([name]) => name))],
      failure: {
        alert: alert?.querySelector(".empty-title")?.textContent ?? null,
        summary: document.getElementById("resultSummary")?.textContent ?? null,
        warned,
      },
      // The chosen count's ring is a shadow, so the focus outline shows only while it has keyboard focus.
      focus: chosen[0]
        ? {
            chosen: ring(chosen[0]) >= 3,
            ring: focused === chosen[0] && getComputedStyle(chosen[0]).outlineStyle !== "none",
            outlineOnlyWhenFocused: chosen
              .filter((chip) => chip !== focused)
              .every((chip) => getComputedStyle(chip).outlineStyle === "none"),
          }
        : null,
    };
  });
}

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
  const context = await engine.newContext({ hasTouch: true, isMobile: true });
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
    (node) => node.checkVisibility() && !node.closest("[inert], .visually-hidden"),
  );
  const scroller = document.scrollingElement ?? document.documentElement;
  const start = scroller.scrollTop;
  const small = controls
    .map((node) => [node, node.getBoundingClientRect()] as const)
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
      return !hit || !node.contains(hit);
    })
    .map((node) => node.textContent?.trim().slice(0, 24) || node.getAttribute("aria-label"));
  scroller.scrollTop = start;
  return { sideways: document.documentElement.scrollWidth - innerWidth, measured: controls.length, small, covered };
}

const ON_PAGE = "#main :is(a[href], button, input, summary), .app-layout-tabs :is(a[href], button)";
const IN_CARD = "#recordPanel :is(a[href], button, input, summary, select, textarea)";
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
        await page.goto(`${origin}/clients`);
        await page.locator("#directoryTiles a.directory-tile").first().waitFor();
        const tiles = await page.evaluate(reach, ON_PAGE);
        await page.goto(`${origin}${LIST}`);
        await page.locator("#recordList .record-row").first().waitFor();
        const list = await page.evaluate(reach, ON_PAGE);
        for (const [name, fit] of Object.entries({ tiles, list })) {
          const report = `${name} ${size}: ${JSON.stringify(fit)}`;
          expect(fit.sideways, report).toBeLessThanOrEqual(0);
          expect(fit.measured, report).toBeGreaterThan(5);
          expect(fit.small, report).toEqual([]);
          expect(fit.covered, report).toEqual([]);
        }
        // The card opens as a dialog over the list, every control in reach, and Back returns to the same row and scope.
        const row = page.locator(`#row-${richClientId}`);
        await row.locator(".row-name").tap();
        await page.locator("#recordPanel .client-deal").first().waitFor();
        const card = await page.evaluate(reach, IN_CARD);
        const dialog = await page.evaluate(() => {
          const panel = document.getElementById("recordPanel");
          const box = panel?.getBoundingClientRect();
          return {
            modal: panel?.getAttribute("aria-modal") === "true",
            back: Boolean(document.getElementById("recordBack")?.checkVisibility()),
            insideScreen: Boolean(box && box.left >= 0 && box.right <= innerWidth + 1 && box.top >= 0),
          };
        });
        const report = `card ${size}: ${JSON.stringify({ card, dialog })}`;
        expect(card.sideways, report).toBeLessThanOrEqual(0);
        expect(card.small, report).toEqual([]);
        expect(card.covered, report).toEqual([]);
        expect(dialog, report).toEqual({ modal: true, back: true, insideScreen: true });
        await page.locator("#recordBack").tap();
        await page.locator("#recordPanel").waitFor({ state: "hidden" });
        const back = await page.evaluate(() => ({
          scope: new URL(location.href).searchParams.get("all"),
          record: new URL(location.href).searchParams.get("record"),
          focused: document.activeElement?.closest(".record-row")?.id ?? null,
          sideways: document.documentElement.scrollWidth - innerWidth,
        }));
        expect(back, `back ${size}`).toEqual({
          scope: "true",
          record: null,
          focused: `row-${richClientId}`,
          sideways: 0,
        });
      }
    } finally {
      await close();
    }
  },
);
