import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  richRelationships,
  richVendorId,
  richVendorParty,
  vendorCategoryPath,
  vendorCategoryRead,
} from "../fixtures/vendors-category-spatial.ts";
import { isPhone, settled, spatialTest } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
const tags = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 } as const;

/**
 * Inside a category, from issue #2161: the Vendors reads answer the synthetic directory, with territory tiles on and
 * the engine's party saves, so a card's relationship menu and Edit form open (they need ?mode=live on a local host).
 */
async function stubVendors(app: App, browser: Browser) {
  const origin = new URL(app.baseUrl ?? "").origin;
  // The production switches mark the page before its scripts run, so the marks land as soon as the page has a root.
  await browser.addInitScript(() => {
    const mark = () => {
      document.documentElement?.setAttribute("data-vendor-territory-tiles", "");
      document.documentElement?.setAttribute("data-clients-vendors-from-engine", "");
    };
    if (document.documentElement) return mark();
    new MutationObserver((_, observer) => {
      if (!document.documentElement) return;
      mark();
      observer.disconnect();
    }).observe(document, { childList: true });
  });
  await browser.route(new RegExp(`^${origin}/api/v1/business/vendors`), (route) =>
    route.fulfill({ body: vendorCategoryRead(route.request.url), contentType: "application/json" }),
  );
  await browser.route(new RegExp(`^${origin}/api/engine/parties/${richVendorId}$`), (route) =>
    route.fulfill({ json: richVendorParty }),
  );
  await browser.route(new RegExp(`^${origin}/api/engine/vendors/[^/]+/relationships`), (route) =>
    route.fulfill({
      json: route.request.url.includes(richVendorId)
        ? richRelationships
        : { ...richRelationships, sent_us: [], we_sent_them: [], worked_with: [], knows: [], can_introduce: [] },
    }),
  );
}

async function openCategory(app: App, browser: Browser, path: string) {
  await app.open(path);
  await expect(browser.locator("#recordList .record-row").first()).toBeVisible();
  await expect(browser.locator("#vendorTerritories > button").first()).toBeVisible();
  await settled(browser);
}

async function openCard(browser: Browser, row: string) {
  await browser.locator(row).first().click();
  await expect(browser.locator("#recordPanel .record-panel-body .record-section").first()).toBeVisible();
  await settled(browser);
}

const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];

for (const state of ["heavy", "populated", "sparse"] as const)
  test(
    `#2161 a Vendors category fills a computer screen without scrolling when ${state}`,
    tags,
    async ({ app, browser }) => {
      if (await isPhone(browser)) return;
      await stubVendors(app, browser);
      const row = state === "heavy" ? `#row-${richVendorId}` : "#recordList .record-row";
      for (const viewport of computerSizes) {
        await browser.setViewport(viewport);
        await openCategory(app, browser, vendorCategoryPath(state));
        const fits: Record<string, CategoryFit> = { list: await categoryFit(browser) };
        const at = `${state} ${viewport.width}x${viewport.height}`;
        // A vendor opens as a full-screen focus view over the list, its head pinned while its sections scroll.
        await openCard(browser, row);
        const card = await categoryFit(browser);
        const cardReport = `${at} card: ${JSON.stringify(card)}`;
        expect([card.cardCovers, card.cardModal, card.cardHeadSticky, card.selected], cardReport).toEqual([
          true,
          true,
          true,
          1,
        ]);
        expect(card.page, cardReport).toBeLessThanOrEqual(0);
        expect(card.sideways, cardReport).toBeLessThanOrEqual(0);
        if (state === "heavy") expect(card.cardScrolls, cardReport).toBe(true);
        await browser.keyboard.press("Escape");
        await expect(browser.locator("#recordPanel")).toBeHidden();
        await browser.locator("#tableFilters [data-quiet-filter]").click();
        await expect(browser.locator('#tableFilters [data-quiet-filter][aria-pressed="true"]')).toBeVisible();
        await settled(browser);
        fits.quiet = await categoryFit(browser);
        // Territories opens its choices in a popover under the button, inside the screen.
        await browser.locator("#vendorTerritoryPicker").click();
        await expect(browser.locator("#vendorTerritoryList")).toBeVisible();
        await settled(browser);
        expect(await territoryPicker(browser), at).toEqual({ inside: true, below: true, clipped: [] });
        await browser.locator("#vendorTerritoryList [data-market-filter]").nth(1).click();
        await expect(browser.locator("#vendorTerritoryList")).toBeHidden();
        await expect(browser.locator("#vendorTerritoryPicker .territory-picker-pill")).toBeVisible();
        await settled(browser);
        fits.territory = await categoryFit(browser);
        await browser.locator("#searchInput").fill("Partner 0");
        await settled(browser);
        fits.search = await categoryFit(browser);
        for (const [name, fit] of Object.entries(fits)) {
          const report = `${at} ${name}: ${JSON.stringify(fit)}`;
          expect(fit.page, report).toBeLessThanOrEqual(0);
          expect(fit.region, report).toBeLessThanOrEqual(0);
          // The surface starts 12px under the top bar, like Home, the Deals board and a deal's tabs.
          expect(fit.inset, report).toBe(12);
          expect(fit.sideways, report).toBeLessThanOrEqual(0);
          expect(fit.frameBottom, report).toBeLessThanOrEqual(0);
          expect(fit.listHeight, report).toBeGreaterThanOrEqual(200);
          expect(fit.contained, report).toBe(true);
          expect(fit.stripRows, report).toEqual([1, 1]);
          expect(fit.tallRows, report).toEqual([]);
          expect(fit.clipped, report).toEqual([]);
          // Territories and the filters are the surface's bar: no filter, territory or search moves it up or down.
          expect(fit.barRows, report).toEqual(fits.list?.barRows);
        }
        await browser.keyboard.press("Escape");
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
    `#2161 a Vendors category holds WCAG AA contrast in ${theme} with Color Assist ${assist}`,
    tags,
    async ({ app, browser }) => {
      const phone = await isPhone(browser);
      await stubVendors(app, browser);
      if (!phone) await browser.setViewport({ width: 1280, height: 720 });
      await openCategory(app, browser, `${vendorCategoryPath("heavy")}&mode=live`);
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      await settled(browser);
      await browser.locator("#vendorTerritoryPicker").focus();
      await browser.keyboard.press("Tab");
      await browser.keyboard.press("Shift+Tab");
      const territoryFocus = await browser.evaluate(() => {
        const target = document.activeElement;
        if (!(target instanceof HTMLElement)) return null;
        const style = getComputedStyle(target);
        return {
          visible: target.matches("#vendorTerritoryPicker:focus-visible"),
          offset: style.outlineOffset,
          width: style.outlineWidth,
        };
      });
      expect(territoryFocus).toEqual({ visible: true, offset: "-2px", width: "2px" });
      const list = await categoryContrast(browser);
      expect(list.measured).toEqual(expect.arrayContaining(["focused control ring"]));
      await browser.keyboard.press("Enter");
      await expect(browser.locator("#vendorTerritoryList")).toBeVisible();
      await settled(browser);
      const picker = await categoryContrast(browser);
      await browser.keyboard.press("Escape");
      await expect(browser.locator("#vendorTerritoryList")).toBeHidden();
      await browser.locator("#tableFilters [data-quiet-filter]").click();
      await expect(browser.locator('#tableFilters [data-quiet-filter][aria-pressed="true"]')).toBeVisible();
      await settled(browser);
      const quiet = await categoryContrast(browser);
      await openCard(browser, `#row-${richVendorId}`);
      if (phone) {
        await browser.locator("#recordMore").click();
        await expect(browser.locator("#recordActions")).toBeVisible();
        await settled(browser);
      }
      const card = await categoryContrast(browser);
      if (phone) await browser.keyboard.press("Escape");
      // The open Park question, its reason field focused, and the Edit form with a field focused from the keyboard.
      await browser.locator("#recordPanel .rel-button").click();
      await browser.locator('#relationshipMenu [data-rel-ruling="parked"]').click();
      await expect(browser.locator("#relationshipMenu .rel-reason-form textarea")).toBeFocused();
      const park = await categoryContrast(browser);
      await browser.keyboard.press("Escape");
      // A phone keeps Edit in the card's actions menu.
      if (phone) await browser.locator("#recordMore").click();
      await browser.locator("#recordPanel [data-party-edit]").click();
      await expect(browser.locator("dialog.party-editor[open]")).toBeVisible();
      await browser.keyboard.press("Tab");
      const edit = await categoryContrast(browser);
      await browser.keyboard.press("Escape");
      for (const [state, { text, marks }] of Object.entries({ list, picker, quiet, card, park, edit })) {
        expect(text, `text under 4.5:1 in the ${state}`).toEqual([]);
        expect(marks, `tiles, chips, fields, shapes, selection and fold cues under 3:1 in the ${state}`).toEqual([]);
      }
      expect(park.measured).toEqual(expect.arrayContaining(["Park reason edge", "Park edge", "focused control ring"]));
      expect(edit.measured).toEqual(
        expect.arrayContaining(["Edit field edge", "Stage edge", "Save changes edge", "focused control ring"]),
      );
      expect(
        [...list.measured, ...picker.measured, ...quiet.measured, ...card.measured],
        "the open controls were measured",
      ).toEqual(
        expect.arrayContaining([
          "territory edge",
          "territory choices edge",
          "filter edge",
          "chosen territory",
          "chosen filter",
          "search edge",
          "relationship shape",
          // The vendor covers the list on every screen; only a computer's list shows its fold.
          ...(phone ? ["actions popover edge"] : ["listRegion fold cue"]),
        ]),
      );
    },
  );

for (const viewport of [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  { width: 700, height: 900 },
  { width: 740, height: 390 },
  { width: 844, height: 390 },
])
  test(
    `#2161 a Vendors category reads cleanly on a ${viewport.width}x${viewport.height} phone or touch screen`,
    tags,
    async ({ app, browser }) => {
      if (!(await isPhone(browser))) return;
      await stubVendors(app, browser);
      await browser.setViewport(viewport);
      await openCategory(app, browser, vendorCategoryPath("heavy"));
      const report = (fit: unknown) => `${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      const phone = await categoryPhone(browser);
      expect(phone.sideways, report(phone)).toBeLessThanOrEqual(0);
      expect(phone.stripRows, report(phone)).toEqual([1, 1]);
      expect(phone.clipped, report(phone)).toEqual([]);
      // Two lines on a phone (name and relationship, then territory and last contact); one table line wider.
      expect(phone.rowLines, report(phone)).toEqual([viewport.width < 768 ? 2 : 1]);
      // Every row can be scrolled into view and tapped: no pinned bar or menu covers it.
      expect(phone.covered, report(phone)).toEqual([]);
      const row = browser.locator(`#row-${richVendorId}`);
      await row.click();
      await expect(browser.locator("#recordPanel .record-panel-body .record-section").first()).toBeVisible();
      await settled(browser);
      const card = await categoryPhone(browser);
      expect(card.sideways, report(card)).toBeLessThanOrEqual(0);
      expect(card.cardClipped, report(card)).toEqual([]);
      // A phone's card covers the list with Back; from a small window up the vendor takes the screen and closes with x.
      const phoneCard = viewport.width < 768;
      expect(card.drawer, report(card)).toEqual({ modal: true, back: phoneCard, insideScreen: true });
      await browser.locator(phoneCard ? "#recordBack" : "#recordClose").click();
      await expect(browser.locator("#recordPanel")).toBeHidden();
      await expect(row).toBeVisible();
      expect((await categoryPhone(browser)).sideways).toBeLessThanOrEqual(0);
      // With the engine's saves on, the card's relationship menu opens.
      await openCategory(app, browser, `${vendorCategoryPath("heavy")}&mode=live`);
      await row.click();
      await expect(browser.locator("#recordPanel .rel-button")).toBeVisible();
      await settled(browser);
      // Every relationship choice, Park and below included, scrolls into reach inside the menu and takes a tap.
      await browser.locator("#recordPanel .rel-button").click();
      await expect(browser.locator("#relationshipMenu")).toBeVisible();
      const menu = await relationshipMenu(browser);
      expect(menu, report(menu)).toMatchObject({ insideScreen: true, unreachable: [] });
      await browser.locator('#relationshipMenu [data-rel-ruling="parked"]').click();
      await expect(browser.locator("#relationshipMenu .rel-reason-form textarea")).toBeFocused();
      await browser.keyboard.press("Escape");
      await expect(browser.locator("#relationshipMenu")).toBeHidden();
      // The vendor steps aside for the large relationships view, whose Back takes focus and a tap, then returns.
      if (viewport.width >= 768) {
        await browser.locator("#recordPanel .client-deal-open").click();
        await expect(browser.locator(".client-deal-opened .client-deal-control")).toBeFocused();
        const opened = await browser.evaluate(() => {
          const back = document.querySelector<HTMLElement>(".client-deal-opened .client-deal-control");
          const box = back?.getBoundingClientRect();
          return {
            inert: Boolean(back?.closest("[inert]")),
            hit: Boolean(
              box && back?.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
            ),
            modal: document.getElementById("recordPanel")?.getAttribute("aria-modal") ?? null,
          };
        });
        expect(opened, report(opened)).toEqual({ inert: false, hit: true, modal: null });
        await browser.locator(".client-deal-opened .client-deal-control").click();
        await expect(browser.locator("#recordPanel .client-deal-open")).toBeFocused();
        expect((await categoryPhone(browser)).drawer).toEqual({ modal: true, back: false, insideScreen: true });
      }
    },
  );

test("#2161 the large relationships view marks its sideways fold at 1024x768", tags, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubVendors(app, browser);
  await browser.setViewport({ width: 1024, height: 768 });
  await openCategory(app, browser, vendorCategoryPath("heavy"));
  await openCard(browser, `#row-${richVendorId}`);
  await browser.locator("#recordPanel .client-deal-open").click();
  await expect(browser.locator(".client-deal-opened .client-deal-control")).toBeFocused();
  await settled(browser);
  const fold = await browser.evaluate(() => {
    const pane = document.querySelector<HTMLElement>(".client-deal-opened");
    const head = pane?.querySelector(".client-deal-head");
    const cue = head ? getComputedStyle(head, "::after") : null;
    const box = pane?.getBoundingClientRect();
    const probe = document.createElement("i");
    probe.style.color = "var(--fg-quiet)";
    pane?.append(probe);
    const quiet = getComputedStyle(probe).color;
    probe.remove();
    return {
      overflows: Boolean(pane && pane.scrollWidth > pane.clientWidth),
      shown: cue?.display === "block",
      painted: Boolean(cue && Number.parseFloat(cue.borderRightWidth) > 0 && cue.borderRightStyle === "solid"),
      color: cue?.borderRightColor === quiet,
      fullHeight: Boolean(box && cue && Math.abs(Number.parseFloat(cue.height) - box.height) <= 1),
    };
  });
  expect(fold, JSON.stringify(fold)).toEqual({
    overflows: true,
    shown: true,
    painted: true,
    color: true,
    fullHeight: true,
  });
});

function relationshipMenu(browser: Browser) {
  return browser.evaluate(() => {
    const menu = document.getElementById("relationshipMenu");
    const box = menu?.getBoundingClientRect();
    const unreachable = [...(menu?.querySelectorAll<HTMLElement>(".rel-choice") ?? [])]
      .filter((choice) => {
        choice.scrollIntoView({ block: "nearest" });
        const spot = choice.getBoundingClientRect();
        const hit = document.elementFromPoint(spot.x + spot.width / 2, spot.y + spot.height / 2);
        return !hit || !choice.contains(hit);
      })
      .map((choice) => choice.textContent?.trim());
    menu?.scrollTo({ top: 0 });
    return {
      box: box ? [box.top, box.bottom, box.left, box.right].map(Math.round) : null,
      insideScreen: Boolean(
        box && box.top >= 0 && box.bottom <= innerHeight + 1 && box.left >= 0 && box.right <= innerWidth + 1,
      ),
      unreachable,
    };
  });
}

type CategoryFit = Awaited<ReturnType<typeof categoryFit>>;
function categoryFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const frame = document.querySelector(".business-shell")?.getBoundingClientRect();
    const list = document.getElementById("listRegion");
    const card = document.getElementById("recordPanel");
    const cardBox = card && !card.hidden ? card.getBoundingClientRect() : null;
    // Measured from the surface's corner, since the shell's top bar above it can wrap.
    const rect = (node: Element | null) => {
      const box = node?.getBoundingClientRect();
      return box && frame ? [box.x - frame.x, box.y - frame.y, box.width, box.height].map(Math.round) : null;
    };
    const strips = [document.getElementById("vendorTerritories"), document.getElementById("tableFilters")];
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      frameBottom: frame ? frame.bottom - innerHeight : Number.POSITIVE_INFINITY,
      inset: frame && slot ? Math.round(frame.top - slot.getBoundingClientRect().top) : null,
      barRows: strips.map((strip) => {
        const box = rect(strip);
        return box ? [box[1] ?? 0, box[3] ?? 0] : null;
      }),
      stripRows: strips.map(
        (strip) =>
          new Set(
            [...(strip?.children ?? [])]
              .filter((chip) => chip.checkVisibility())
              .map((chip) => Math.round(chip.getBoundingClientRect().top)),
          ).size,
      ),
      listHeight: list?.getBoundingClientRect().height ?? 0,
      contained: [list, cardBox && card]
        .filter((node): node is HTMLElement => Boolean(node))
        .every((node) => getComputedStyle(node).overscrollBehaviorY === "contain"),
      // Every row is one line on a computer, beside a card or not.
      tallRows: [...document.querySelectorAll("#recordList .record-row")]
        .filter((row) => row.getBoundingClientRect().height > 40)
        .map((row) => row.textContent?.trim().slice(0, 30)),
      selected: document.querySelectorAll("#recordList .record-row.selected").length,
      cardCovers: Boolean(
        cardBox &&
          cardBox.left <= 0 &&
          cardBox.top <= 0 &&
          cardBox.right >= innerWidth &&
          cardBox.bottom >= innerHeight,
      ),
      cardModal: card?.getAttribute("aria-modal") === "true",
      cardScrolls: card ? card.scrollHeight > card.clientHeight : false,
      cardHeadSticky: [card?.querySelector(".record-panel-head")].some(
        (head) => head && getComputedStyle(head).position === "sticky",
      ),
      clipped: [...document.querySelectorAll("#vendorTerritoryPicker, #tableFilters > button, .list-head button")]
        .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
    };
  });
}

/** The open Territories popover: inside the screen, under its button, every choice whole. */
function territoryPicker(browser: Browser) {
  return browser.evaluate(() => {
    const list = document.getElementById("vendorTerritoryList")?.getBoundingClientRect();
    const button = document.getElementById("vendorTerritoryPicker")?.getBoundingClientRect();
    return {
      inside: Boolean(
        list && list.left >= 0 && list.top >= 0 && list.right <= innerWidth && list.bottom <= innerHeight,
      ),
      below: Boolean(list && button && list.top >= button.bottom - 1),
      clipped: [...document.querySelectorAll("#vendorTerritoryList > button")]
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
    };
  });
}

function categoryPhone(browser: Browser) {
  return browser.evaluate(() => {
    const strips = [document.getElementById("vendorTerritories"), document.getElementById("tableFilters")];
    const rows = [...document.querySelectorAll<HTMLElement>("#recordList .record-row")].filter((row) =>
      row.checkVisibility(),
    );
    // Lines of text in a row: its pieces' text boxes, grouped where they sit more than half a line apart.
    const lineCount = (row: HTMLElement) =>
      [...row.querySelectorAll(".row-name, .fact-value, .contact-note")]
        .filter((node) => node.checkVisibility())
        .flatMap((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          // Text kept only for screen readers is a 1px box, not a line.
          return [...range.getClientRects()]
            .filter((box) => box.width > 1 && box.height > 1)
            .map((box) => box.top + box.height / 2);
        })
        .sort((a, b) => a - b)
        .filter((middle, index, middles) => index === 0 || middle - (middles[index - 1] ?? 0) > 8).length;
    const scroller = document.scrollingElement ?? document.documentElement;
    const start = scroller.scrollTop;
    const covered = [rows[0], rows[Math.floor(rows.length / 2)], rows.at(-1)]
      .filter((row): row is HTMLElement => Boolean(row))
      .filter((row) => {
        row.scrollIntoView({ block: "center" });
        const box = row.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return !hit || !row.contains(hit);
      })
      .map((row) => row.textContent?.trim().slice(0, 30));
    scroller.scrollTop = start;
    const card = document.getElementById("recordPanel");
    const cardBox = card && !card.hidden ? card.getBoundingClientRect() : null;
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      stripRows: strips.map(
        (strip) =>
          new Set(
            [...(strip?.children ?? [])]
              .filter((chip) => chip.checkVisibility())
              .map((chip) => Math.round(chip.getBoundingClientRect().top)),
          ).size,
      ),
      rowLines: [...new Set(rows.map(lineCount))],
      longRows: rows
        .filter((row) => lineCount(row) > 2)
        .map((row) => row.textContent?.trim().slice(0, 60))
        .slice(0, 3),
      covered,
      clipped: [...document.querySelectorAll("#vendorTerritoryPicker, #tableFilters > button, .app-layout-tabs button")]
        .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      cardClipped: [...(card?.querySelectorAll("button, h2, h3, h4, .panel-back") ?? [])]
        .filter((node) => node.checkVisibility() && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      drawer: cardBox
        ? {
            modal: card?.getAttribute("aria-modal") === "true",
            back: Boolean(document.getElementById("recordBack")?.checkVisibility()),
            insideScreen: cardBox.left >= 0 && cardBox.right <= innerWidth + 1 && cardBox.top >= 0,
          }
        : null,
    };
  });
}

/** Text against what is behind it; edges, the chosen tile, chip and row, shapes and fold cues against their surface. */
function categoryContrast(browser: Browser) {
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
    const editor = document.querySelector<HTMLElement>("dialog.party-editor[open]");
    const roots = [modal ? null : document.getElementById("main"), card && !card.hidden ? card : null, editor].filter(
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
    const focused = document.activeElement;
    const fold = (node: Element, side: "borderTopColor" | "borderRightColor") =>
      edge(node.firstElementChild ?? node, getComputedStyle(node, "::after")[side]);
    const marks: (readonly [string, number])[] = [
      ...pick("#vendorTerritoryPicker").map((tile) => ["territory edge", edge(tile, border(tile))] as const),
      ...pick("#vendorTerritoryList").map((list) => ["territory choices edge", edge(list, border(list))] as const),
      ...pick("#tableFilters > button").map((chip) => ["filter edge", edge(chip, border(chip))] as const),
      ...pick('#vendorTerritoryList > button[aria-pressed="true"]').map(
        (tile) => ["chosen territory", ring(tile)] as const,
      ),
      ...pick('#tableFilters > button[aria-pressed="true"]').map((chip) => ["chosen filter", ring(chip)] as const),
      ...[document.getElementById("searchInput")]
        .filter((field): field is HTMLElement => Boolean(field?.checkVisibility()) && !modal)
        .map((field) => ["search edge", edge(field, border(field))] as const),
      ...pick(".record-row.selected").map((row) => ["chosen row", ring(row)] as const),
      ...pick(".rel-shape").map(
        (shape) => ["relationship shape", ratio(channels(getComputedStyle(shape).color), backdrop(shape))] as const,
      ),
      ...pick("#recordPanel button.action, #recordPanel .rel-button, dialog.party-editor button").map(
        (button) => [`${button.textContent?.trim()} edge`, edge(button, border(button))] as const,
      ),
      ...pick(".rel-reason-form textarea").map((field) => ["Park reason edge", edge(field, border(field))] as const),
      ...pick("dialog.party-editor :is(input:not([type='checkbox'], [type='radio']), select, textarea)").map(
        (field) =>
          [`${field.matches("#party-stage") ? "Stage" : "Edit field"} edge`, edge(field, border(field))] as const,
      ),
      ...[document.getElementById("recordActions")]
        .filter((menu): menu is HTMLElement => Boolean(menu?.matches(":popover-open")))
        .map((menu) => ["actions popover edge", edge(menu, border(menu))] as const),
      ...pick("#tableFilters")
        .filter((strip) => getComputedStyle(strip, "::after").display !== "none")
        .map((strip) => [`${strip.id} fold cue`, fold(strip, "borderRightColor")] as const),
      ...pick("#listRegion")
        .concat(card && !card.hidden && !modal ? [card] : [])
        .filter((pane) => getComputedStyle(pane, "::after").display !== "none")
        .map((pane) => [`${pane.id} fold cue`, fold(pane, "borderTopColor")] as const),
      ...[focused]
        .filter((node): node is HTMLElement => node instanceof HTMLElement && node.matches(":focus-visible"))
        .map((node) => {
          const style = getComputedStyle(node);
          const painted = Number.parseFloat(style.outlineWidth) > 0 && style.outlineStyle !== "none";
          return ["focused control ring", painted ? edge(node, style.outlineColor) : 1] as const;
        }),
    ];
    return {
      text: [...new Set(text)],
      marks: marks.filter(([, value]) => value < 3).map(([name, value]) => `${name} ${value.toFixed(2)}`),
      measured: [...new Set(marks.map(([name]) => name))],
    };
  });
}
