import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import { fullAnniversaries, nextAnniversary, sparseAnniversaries } from "../fixtures/lease-anniversaries-spatial.ts";
import { isPhone, settled, spatialTest } from "./spatial.ts";

const test = spatialTest();
type App = Parameters<Parameters<typeof test>[2]>[0]["app"];
type Fill = "full" | "sparse" | "empty" | "error";

const panel = '#clientAnniversaries > [aria-label="Closing anniversaries"]';
const desktops = [
  { width: 1024, height: 768 },
  { width: 1280, height: 640 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const phones = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 700, height: 900 },
  { width: 740, height: 390 },
  { width: 844, height: 390 },
];
const themes = [
  { theme: "dark", assist: false },
  { theme: "light", assist: false },
  { theme: "dark", assist: true },
  { theme: "light", assist: true },
] as const;

const listRoute = /\/api\/engine\/closing-anniversaries$/;
const nextRoute = /\/api\/engine\/closing-anniversaries\/next$/;
const careRoute = /\/api\/engine\/closing-anniversaries\/care$/;

async function stubFill(browser: Browser, fill: Fill) {
  const rows: Record<Exclude<Fill, "error">, JsonValue> = {
    full: fullAnniversaries,
    sparse: sparseAnniversaries,
    empty: [],
  };
  await browser.unroute(listRoute);
  await browser.unroute(nextRoute);
  await browser.unroute(careRoute);
  await browser.route(nextRoute, (route) => route.fulfill({ json: nextAnniversary }));
  await browser.route(careRoute, (route) => route.fulfill({ json: [] }));
  await browser.route(listRoute, (route) =>
    route.fulfill(fill === "error" ? { status: 503, json: { error: "unavailable" } } : { json: rows[fill] }),
  );
}

/** The old address opens the Clients tab, which reads the anniversaries itself. */
async function open(app: App, browser: Browser) {
  await app.open("/leases");
  await expect(browser.locator('#directoryTabs [data-tab-anniversaries][aria-pressed="true"]')).toBeVisible();
  await expect(browser.locator(`${panel} [aria-busy="false"]`)).toBeVisible();
  await settled(browser);
}

/** Paints one of the four themes on the open page; the tokens follow the attributes at once. */
function paint(browser: Browser, theme: (typeof themes)[number]) {
  return browser.evaluate(({ theme, assist }) => {
    const root = document.documentElement;
    root.setAttribute("data-theme", theme);
    if (assist) root.setAttribute("data-color-assist", "on");
    else root.removeAttribute("data-color-assist");
    return getComputedStyle(root).getPropertyValue("--surface-1");
  }, theme);
}

/**
 * Turns on the page's touch-screen rules: every pointer and hover query in the App's own sheets now reads as a
 * finger. Returns how many queries changed and the control height the tokens then give.
 */
function touchRules(browser: Browser) {
  return browser.evaluate(() => {
    const always = "(min-width: 0px)";
    const never = "(min-width: 100000px)";
    let changed = 0;
    const skipped: string[] = [];
    // A rule is put back whole: Chrome keeps a media rule's old answer when only its condition text changes.
    const walk = (owner: CSSStyleSheet | CSSGroupingRule) => {
      for (let index = 0; index < owner.cssRules.length; index++) {
        const rule = owner.cssRules[index];
        if (rule instanceof CSSMediaRule) {
          const condition = rule.conditionText;
          const next = condition
            .replace(/\((?:any-)?pointer:\s*coarse\)|\((?:any-)?hover:\s*none\)/g, always)
            .replace(/\((?:any-)?pointer:\s*fine\)|\((?:any-)?hover:\s*hover\)/g, never);
          if (next !== condition) {
            const body = rule.cssText.slice(rule.cssText.indexOf("{"));
            owner.deleteRule(index);
            owner.insertRule(`@media ${next} ${body}`, index);
            changed++;
          }
        }
        const current = owner.cssRules[index];
        if (current instanceof CSSGroupingRule) walk(current);
        // The shell's sheet imports the tokens, so the control height rule sits one sheet down.
        if (current instanceof CSSImportRule && current.styleSheet) walk(current.styleSheet);
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        walk(sheet);
      } catch (error) {
        // Cross-origin font sheets refuse cssRules.
        skipped.push(`${sheet.href}: ${error}`);
      }
    }
    return { changed, skipped, touch: getComputedStyle(document.documentElement).getPropertyValue("--touch").trim() };
  });
}

/** Page and pane geometry for the computer layout: scroll, the sheet's 24px edge, and the sticky header. */
function desktopShape(browser: Browser) {
  return browser.evaluate(async (selector) => {
    // Sticky positions settle on the next frame, so each scroll waits two before reading.
    const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const slot = document.getElementById("appMainSlot");
    const sheet = document.getElementById("appSheet");
    const section = document.querySelector(selector);
    const scroller = section?.querySelector(".anniversary-scroll");
    const head = section?.querySelector("thead th");
    if (!slot || !sheet || !section) throw Error("No anniversaries panel");
    const page = document.scrollingElement ?? document.documentElement;
    const edge = section.querySelector("thead th, .anniversary-empty, .anniversary-state > p") ?? section;
    const shape = {
      pageDown: page.scrollHeight - innerHeight,
      pageSideways: page.scrollWidth - innerWidth,
      slotDown: slot.scrollHeight - slot.clientHeight,
      slotSideways: slot.scrollWidth - slot.clientWidth,
      edge: Math.round(
        edge.getBoundingClientRect().left +
          Number.parseFloat(getComputedStyle(edge).paddingLeft) -
          sheet.getBoundingClientRect().left,
      ),
      panelSideways: (scroller ?? section).scrollWidth - (scroller ?? section).clientWidth,
      overflows: scroller ? scroller.scrollHeight > scroller.clientHeight + 1 : false,
      headSticky: head ? getComputedStyle(head).position : null,
    };
    let headPinned: number | null = null;
    let lastReachable = true;
    if (scroller && head) {
      scroller.scrollTop = 120;
      await frames();
      headPinned = Math.round(head.getBoundingClientRect().top - scroller.getBoundingClientRect().top);
      scroller.scrollTop = scroller.scrollHeight;
      await frames();
      const last = [...scroller.querySelectorAll("tbody tr:last-child a")].at(-1)?.getBoundingClientRect();
      const frame = scroller.getBoundingClientRect();
      lastReachable = Boolean(last && last.top >= frame.top && last.bottom <= frame.bottom + 1);
      scroller.scrollTop = 0;
      await frames();
    }
    return { ...shape, headPinned, lastReachable };
  }, panel);
}

/**
 * Contrast inside the panel: text at 4.5:1 on what is behind it and painted control borders at 3:1;
 * placeholders measured as rendered. Returns every failure and the controls it checked.
 */
function contrast(browser: Browser) {
  return browser.evaluate((selector) => {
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
    const root = document.querySelector(selector);
    if (!root) throw Error("No anniversaries panel");
    const failures: string[] = [];
    let texts = 0;
    for (const node of root.querySelectorAll("*")) {
      const own = [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim());
      if (!own || !node.checkVisibility()) continue;
      texts++;
      const value = ratio(over(rgba(getComputedStyle(node).color), ground(node)), ground(node));
      if (value < 4.5) failures.push(`text ${node.tagName} "${node.textContent?.trim().slice(0, 24)}" ${value}`);
    }
    const controls = [...root.querySelectorAll("button, input, select, textarea, [aria-pressed]")].filter((node) =>
      node.checkVisibility(),
    );
    for (const node of controls) {
      const style = getComputedStyle(node);
      const painted = Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== "none";
      const behind = ground(node.parentElement);
      const edge = ratio(over(rgba(style.borderTopColor), behind), behind);
      // A v2 button is told apart by its fill and its label, whose contrast the text check above already reads.
      if (!painted && !node.matches(".v2-btn")) failures.push(`unpainted border ${node.textContent?.trim()}`);
      else if (painted && edge < 3) failures.push(`border ${node.textContent?.trim()} ${edge}`);
      if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
        const hint = getComputedStyle(node, "::placeholder");
        const shown = ratio(over(rgba(hint.color), ground(node)), ground(node)) * (Number(hint.opacity) >= 1 ? 1 : 0);
        if (shown < 4.5) failures.push(`placeholder ${node.name} ${shown}`);
      }
    }
    return { failures, texts, controls: controls.map((node) => node.textContent?.trim() ?? node.tagName) };
  }, panel);
}

/** Tabs from the top of the page to the next control in the panel and reads its focus ring as drawn. */
async function focusRing(browser: Browser, target: string) {
  await browser.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    return null;
  });
  for (let press = 0; press < 60; press++) {
    await browser.keyboard.press("Tab");
    const reached = await browser.evaluate((target) => document.activeElement?.matches(target) ?? false, target);
    if (reached) break;
  }
  return browser.evaluate((target) => {
    const node = document.activeElement;
    if (!node?.matches(target)) return null;
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!probe) throw Error("No 2D canvas");
    const rgb = (value: string) => {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = value;
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const luminance = (c: number[]) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
        const s = (c[index] ?? 0) / 255;
        return sum + weight * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
      }, 0);
    let fill = "rgb(255, 255, 255)";
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      const colour = getComputedStyle(parent).backgroundColor;
      if (rgb(colour).length && !/rgba\(.*,\s*0\)$|transparent/.test(colour)) {
        fill = colour;
        break;
      }
    }
    const style = getComputedStyle(node);
    const [hi = 0, lo = 0] = [luminance(rgb(style.outlineColor)), luminance(rgb(fill))].sort((a, b) => b - a);
    const reach = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth);
    const box = node.getBoundingClientRect();
    const ring = { top: box.top - reach, right: box.right + reach, bottom: box.bottom + reach, left: box.left - reach };
    const clippedBy: string[] = [];
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      const parentStyle = getComputedStyle(parent);
      if (parentStyle.overflowX === "visible" && parentStyle.overflowY === "visible") continue;
      const edge = parent.getBoundingClientRect();
      if (
        ring.top < edge.top - 0.5 ||
        ring.bottom > edge.bottom + 0.5 ||
        ring.left < edge.left - 0.5 ||
        ring.right > edge.right + 0.5
      )
        clippedBy.push(parent.id || parent.className || parent.tagName);
    }
    return {
      visible: node.matches(":focus-visible"),
      style: style.outlineStyle,
      width: Number.parseFloat(style.outlineWidth),
      ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100,
      clippedBy,
    };
  }, target);
}

/** Every visible control and link in the screen, with its box, and where the page and panel spill sideways. */
function touchShape(browser: Browser) {
  return browser.evaluate((selector) => {
    const section = document.querySelector(selector);
    const controls = [...(section?.querySelectorAll("a, button, input, select, textarea, [role=button]") ?? [])]
      .filter((node) => node.checkVisibility())
      .map((node) => {
        const box = node.getBoundingClientRect();
        return { name: node.textContent?.trim().slice(0, 30) ?? node.tagName, width: box.width, height: box.height };
      });
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      panelSideways: section ? section.scrollWidth - section.clientWidth : -1,
      controls,
    };
  }, panel);
}

function touchRowProblems(browser: Browser) {
  return browser.evaluate((selector) => {
    const range = document.createRange();
    return [...document.querySelectorAll<HTMLTableRowElement>(`${selector} tbody tr`)].flatMap((row) => {
      const [client, deal] = row.querySelectorAll("a");
      const date = row.cells[2];
      const countdown = row.cells[3];
      const time = date?.querySelector("time");
      if (!client || !deal || !date || !countdown || !time) return ["missing anniversary detail"];
      const a = client.getBoundingClientRect();
      const b = deal.getBoundingClientRect();
      const overlap =
        a.right > b.left + 0.5 && b.right > a.left + 0.5 && a.bottom > b.top + 0.5 && b.bottom > a.top + 0.5;
      range.selectNodeContents(time);
      const dateClipped =
        date.scrollWidth > date.clientWidth ||
        range.getBoundingClientRect().right > time.getBoundingClientRect().right + 0.5;
      return [
        overlap ? `overlapping links for ${client.textContent}` : null,
        dateClipped ? `clipped date ${date.textContent}` : null,
        countdown.scrollWidth > countdown.clientWidth ? `clipped countdown ${countdown.textContent}` : null,
      ].filter((problem) => problem !== null);
    });
  }, panel);
}

/** Scrolls each row's last link into view and names any a fixed bar or the screen's edge still covers. */
function unreachableRows(browser: Browser) {
  return browser.evaluate((selector) => {
    const rows = [...document.querySelectorAll(`${selector} tbody tr`)];
    return rows
      .map((row) => {
        const link = [...row.querySelectorAll("a")].at(-1);
        if (!link) return "no link";
        link.scrollIntoView({ block: "center", behavior: "instant" });
        // A wrapped link is two line boxes with a gap between; its first line is where a finger lands.
        const box = link.getClientRects()[0];
        if (!box) return `${link.textContent?.trim().slice(0, 24)} has no box`;
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return hit && link.contains(hit) ? null : `${link.textContent?.trim().slice(0, 24)} under ${hit?.tagName}`;
      })
      .filter(Boolean);
  }, panel);
}

for (const fill of ["full", "sparse", "empty", "error"] as const)
  test(`Closing anniversaries holds still on a computer screen when ${fill}`, {
    tags: ["regression", "spatial"],
    requires: ["browser"],
    retries: 0,
  }, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubFill(browser, fill);
    for (const viewport of desktops) {
      await browser.setViewport(viewport);
      await open(app, browser);
      const shape = await desktopShape(browser);
      const report = `${fill} ${viewport.width}x${viewport.height}: ${JSON.stringify(shape)}`;
      expect(shape.pageDown, report).toBeLessThanOrEqual(0);
      expect(shape.pageSideways, report).toBeLessThanOrEqual(0);
      expect(shape.slotDown, report).toBeLessThanOrEqual(0);
      expect(shape.slotSideways, report).toBeLessThanOrEqual(0);
      expect(shape.panelSideways, report).toBeLessThanOrEqual(0);
      // The tab's table starts on the sheet's 24px edge.
      expect(shape.edge, report).toBe(24);
      if (fill === "full" || fill === "sparse") {
        expect(shape.headSticky, report).toBe("sticky");
        expect(shape.lastReachable, report).toBe(true);
        if (shape.overflows) expect(shape.headPinned, report).toBe(0);
      }
      if (fill === "full" && viewport.height <= 800) expect(shape.overflows, report).toBe(true);
      if (fill === "sparse" || viewport.width === 1440) expect(shape.overflows, report).toBe(false);
    }
  });

test("Closing anniversaries stays at the bottom when Today finishes loading", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  const today = Promise.withResolvers<void>();
  await browser.route(/\/api\/engine\/home\/today$/, async (route) => {
    await today.promise;
    return route.fulfill({
      json: {
        ok: true,
        schema_version: "home-today.v1",
        today: "2026-12-03",
        viewer: "joe",
        meetings: { state: "empty", items: [] },
        reminders: { state: "empty", late: [], upcoming: [] },
      },
    });
  });
  try {
    await stubFill(browser, "full");
    await browser.setViewport({ width: 1280, height: 800 });
    await open(app, browser);
    const selector = `${panel} .anniversary-scroll`;
    const initialHeight = await browser.evaluate((selector) => {
      const scroller = document.querySelector(selector);
      if (!scroller) throw Error("No anniversaries scroller");
      scroller.scrollTop = scroller.scrollHeight;
      return scroller.clientHeight;
    }, selector);
    today.resolve();
    const final = await browser.evaluate(async (selector) => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const scroller = document.querySelector(selector);
      if (!scroller) throw Error("No anniversaries scroller");
      return { height: scroller.clientHeight };
    }, selector);
    expect(final).toEqual({ height: initialHeight });
  } finally {
    today.resolve();
  }
});

/** Where the focused link's ring sits against the sticky header's bottom edge, or null once focus leaves the rows. */
function focusUnderHead(browser: Browser) {
  return browser.evaluate((selector) => {
    const node = document.activeElement;
    const head = document.querySelector(`${selector} thead th`);
    if (!(node instanceof HTMLAnchorElement) || !node.closest(`${selector} tbody`) || !head) return null;
    const style = getComputedStyle(node);
    const reach = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth);
    return {
      link: node.textContent?.trim().slice(0, 24) ?? "",
      ringTop: node.getBoundingClientRect().top - reach,
      headBottom: head.getBoundingClientRect().bottom,
    };
  }, panel);
}

test("Closing anniversaries keeps every link clear of the header when tabbing backwards", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubFill(browser, "full");
  for (const viewport of desktops) {
    await browser.setViewport(viewport);
    await open(app, browser);
    if (viewport.height <= 800)
      expect((await desktopShape(browser)).overflows, `${viewport.width}x${viewport.height}`).toBe(true);
    await browser.evaluate((selector) => {
      const links = document.querySelectorAll<HTMLAnchorElement>(`${selector} tbody a`);
      links[links.length - 1]?.focus();
      return links.length;
    }, panel);
    let visited = 0;
    for (let press = 0; press < 60; press++) {
      await browser.keyboard.press("Shift+Tab");
      const spot = await focusUnderHead(browser);
      if (!spot) break;
      visited++;
      expect(spot.ringTop, `${viewport.width}x${viewport.height}: ${JSON.stringify(spot)}`).toBeGreaterThanOrEqual(
        spot.headBottom - 0.5,
      );
    }
    expect(visited, `${viewport.width}x${viewport.height}`).toBe(39);
  }
});

test("Closing anniversaries reads at AA contrast with a clear focus ring in all four themes", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  for (const fill of ["full", "error"] as const) {
    await stubFill(browser, fill);
    await open(app, browser);
    for (const theme of themes) {
      await paint(browser, theme);
      // A v2 control eases its colours into the new theme; read them once it lands.
      await settled(browser);
      const report = `${fill} ${theme.theme}${theme.assist ? " assist" : ""}`;
      const found = await contrast(browser);
      expect(found.failures, `${report}: ${JSON.stringify(found)}`).toEqual([]);
      expect(found.texts, report).toBeGreaterThan(fill === "full" ? 80 : 1);
      if (fill === "full") {
        // Sustained press on both a Today pill row and a later muted-countdown row must hold AA contrast.
        for (const rowIndex of [0, 8]) {
          const point = await browser.evaluate(
            ({ selector, index }) => {
              const row = document.querySelectorAll<HTMLTableRowElement>(`${selector} tbody tr`)[index];
              const cell = row?.cells[2];
              if (!row || !cell) return null;
              row.scrollIntoView({ block: "center", behavior: "instant" });
              const box = cell.getBoundingClientRect();
              return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
            },
            { selector: panel, index: rowIndex },
          );
          if (!point) throw Error(`Missing anniversary row ${rowIndex} in ${report}`);
          await browser.mouse.move(point.x, point.y);
          await browser.mouse.down();
          try {
            await settled(browser);
            const active = await browser.evaluate(
              ({ selector, index }) =>
                document.querySelectorAll(`${selector} tbody tr`)[index]?.matches(":active") ?? false,
              { selector: panel, index: rowIndex },
            );
            expect(active, `${report} row ${rowIndex} active`).toBe(true);
            const pressed = await contrast(browser);
            expect(pressed.failures, `${report} pressed row ${rowIndex}: ${JSON.stringify(pressed)}`).toEqual([]);
          } finally {
            await browser.mouse.move(0, 0);
            await browser.mouse.up();
            await settled(browser);
          }
        }
      }
      if (fill === "error") expect(found.controls, report).toEqual(["Retry closing anniversaries"]);
      const ring = await focusRing(browser, fill === "full" ? `${panel} a` : `${panel} button`);
      expect(ring, report).not.toBeNull();
      expect(ring?.visible, `${report}: ${JSON.stringify(ring)}`).toBe(true);
      expect(ring?.style, report).toBe("solid");
      expect(ring?.width, report).toBeGreaterThanOrEqual(2);
      expect(ring?.ratio, `${report}: ${JSON.stringify(ring)}`).toBeGreaterThanOrEqual(3);
      expect(ring?.clippedBy, report).toEqual([]);
    }
  }
});

test("Closing anniversaries fits phones and touch screens with 44px targets", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  for (const fill of ["full", "error"] as const) {
    await stubFill(browser, fill);
    for (const viewport of [...phones, { width: 1024, height: 768 }]) {
      await browser.setViewport(viewport);
      await open(app, browser);
      const report = `${fill} ${viewport.width}x${viewport.height}`;
      const before = await touchShape(browser);
      expect(before.sideways, `${report}: ${JSON.stringify(before)}`).toBeLessThanOrEqual(0);
      expect(before.panelSideways, report).toBeLessThanOrEqual(0);
      if (fill === "full") expect(await unreachableRows(browser), report).toEqual([]);
      const rules = await touchRules(browser);
      expect(rules.changed, report).toBeGreaterThan(0);
      expect(rules.touch, `${report}: ${JSON.stringify(rules)}`).toBe("44px");
      await settled(browser);
      const touch = await touchShape(browser);
      expect(touch.controls.length, report).toBe(fill === "full" ? 40 : 1);
      const small = touch.controls.filter((control) => control.width < 44 || control.height < 44);
      expect(small, `${report}: ${JSON.stringify(touch)}`).toEqual([]);
      expect(touch.sideways, report).toBeLessThanOrEqual(0);
      expect(touch.panelSideways, report).toBeLessThanOrEqual(0);
      if (fill === "full") {
        expect(await touchRowProblems(browser), report).toEqual([]);
        expect(await unreachableRows(browser), report).toEqual([]);
      }
    }
  }
});

test("A phone anniversary gives the deal and date their own full lines", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await browser.setViewport({ width: 390, height: 844 });
  await browser.route(listRoute, (route) =>
    route.fulfill({ json: [{ ...fullAnniversaries[0], client_name: "Example Dental", deal_name: "Example lease" }] }),
  );
  await open(app, browser);
  await touchRules(browser);
  await settled(browser);
  const { client, deal, date, when } = await browser.evaluate((selector) => {
    const bounds = (column: number) => {
      const cell = document.querySelector(`${selector} tbody tr:first-child td:nth-child(${column})`);
      if (!cell) throw Error(`Missing anniversary column ${column}`);
      const { left, right, top, bottom } = cell.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    return { client: bounds(1), deal: bounds(2), date: bounds(3), when: bounds(4) };
  }, panel);
  expect(deal.left).toBe(client.left);
  expect(deal.right).toBe(when.right);
  expect(date.left).toBe(deal.left);
  expect(date.top).toBeGreaterThanOrEqual(deal.bottom);
});
