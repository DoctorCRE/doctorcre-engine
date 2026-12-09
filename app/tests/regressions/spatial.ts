import { randomUUID } from "node:crypto";
import { type Browser, test as base } from "@e2e-dev/web";
import type { JsonValue } from "e2e";
import { z } from "zod";

type AppLike = { baseUrl?: string | undefined };
type Variant = "empty" | "realistic" | "large";
export type Layout = {
  records: number;
  firstRecord: number | null;
  dataShare: number;
  chrome: number | null;
  overflow: number;
  pageHeight: number;
  fold: { width: number; height: number };
};
export type SurfaceFinding = {
  kind: "literal-radius" | "status-edge" | "duplicate-rule";
  sheet: string;
  selector: string;
  value: string;
};

const seededSession = z.object({
  cookie: z.object({ name: z.string(), value: z.string(), url: z.string() }),
});

// Budgets are drawn at 1440×900; the suite's desktop target is 960 tall.
const DESKTOP = { width: 1440, height: 900 };

const baseUrl = (app: AppLike) => {
  if (!app.baseUrl) throw Error("The spatial suite needs the fixture app's address");
  return app.baseUrl;
};

export function spatialTest({ variant = "realistic" }: { variant?: Variant } = {}) {
  base.beforeEach(async ({ app, browser }) => {
    const origin = new URL(baseUrl(app)).origin;
    await browser.route("**/*", async (route) => {
      const url = new URL(route.request.url);
      if (url.origin === origin) return route.continue();
      if (url.href === "http://127.0.0.1:4682/api/state" && route.request.method === "GET")
        return route.fulfill({ json: { state: "idle" } });
      await route.abort();
    });
    await seed(app, browser, variant);
    if (!(await isPhone(browser))) await browser.setViewport(DESKTOP);
  });
  base.afterEach(async ({ app }) => {
    await app.screenshot("verification-state");
  });
  return base;
}

export async function seed(app: AppLike, browser: Browser, variant: Variant) {
  const response = await fetch(new URL("/api/test/seed", baseUrl(app)), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ namespace: `spatial-${randomUUID()}`, viewer: "joe", variant }),
  });
  if (!response.ok) throw new Error(`Fixture seed failed: ${response.status}`);
  const { cookie } = seededSession.parse(await response.json());
  await browser.setCookies([cookie]);
  return { cookie };
}

export const isPhone = (browser: Browser) => browser.evaluate(() => innerWidth < 600);

export async function stubJson(app: AppLike, browser: Browser, path: string | RegExp, body: JsonValue) {
  const origin = new URL(baseUrl(app)).origin;
  await browser.route(typeof path === "string" ? `${origin}${path}` : path, (route) => route.fulfill({ json: body }));
}

/** Resolves once every running animation on the page has finished, so geometry is read at rest. */
export function settled(browser: Browser) {
  return browser.evaluate(async () => {
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => null)));
    return null;
  });
}

/**
 * Fold geometry for one screen: first record, page fit, horizontal overflow and data share, unrounded.
 * Each record is clipped to the scrolling regions around it, so a turn scrolled out of the conversation does not count.
 */
export function measure(browser: Browser, records: string) {
  return browser.evaluate((selector): Layout => {
    const fold = { width: innerWidth, height: innerHeight };
    const clipped = (node: Element) => {
      const box = node.getBoundingClientRect();
      let { top, bottom, left, right } = box;
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const edge = parent.getBoundingClientRect();
        top = Math.max(top, edge.top);
        bottom = Math.min(bottom, edge.bottom);
        left = Math.max(left, edge.left);
        right = Math.min(right, edge.right);
      }
      return {
        top: Math.max(top, 0),
        bottom: Math.min(bottom, fold.height),
        left: Math.max(left, 0),
        right: Math.min(right, fold.width),
      };
    };
    const visible = [...document.querySelectorAll(selector)]
      .filter((node) => getComputedStyle(node).visibility !== "hidden")
      .map((node) => ({ node, box: clipped(node) }))
      .filter(({ box }) => box.bottom > box.top && box.right > box.left);
    const outer = visible.filter(
      ({ node }) => !visible.some((other) => other.node !== node && other.node.contains(node)),
    );
    const covered = outer.reduce((sum, { box }) => sum + (box.right - box.left) * (box.bottom - box.top), 0);
    const first = outer.length ? Math.min(...outer.map(({ box }) => box.top)) : null;
    return {
      records: outer.length,
      firstRecord: first,
      dataShare: (covered / (fold.width * fold.height)) * 100,
      chrome: first === null ? null : (first / fold.height) * 100,
      overflow: document.documentElement.scrollWidth - fold.width,
      pageHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
      fold,
    };
  }, records);
}

/** Every stylesheet rule on the page that breaks the surface rules in flows A1 to A3. */
export function surfaceFindings(browser: Browser) {
  return browser.evaluate((): SurfaceFinding[] => {
    const findings: SurfaceFinding[] = [];
    const sheetName = (sheet: CSSStyleSheet) =>
      sheet.href
        ? new URL(sheet.href).pathname
        : sheet.ownerNode instanceof Element
          ? `inline:${sheet.ownerNode.id || "style"}`
          : "adopted";
    // `conditional` marks a drawn input or motion variant, such as the coarse-pointer chip height.
    // A width query is not one: a base rule inside it is still a second rule.
    const variant = /\((?:any-)?(?:pointer|hover)\s*:|prefers-reduced-motion/;
    const rules: { rule: CSSStyleRule; sheet: string; conditional: boolean }[] = [];
    const walk = (list: CSSRuleList, sheet: CSSStyleSheet, conditional = false) => {
      for (const rule of list) {
        if (rule instanceof CSSStyleRule) rules.push({ rule, sheet: sheetName(sheet), conditional });
        else if (rule instanceof CSSGroupingRule)
          walk(rule.cssRules, sheet, conditional || (rule instanceof CSSMediaRule && variant.test(rule.conditionText)));
      }
    };
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      try {
        walk(sheet.cssRules, sheet);
      } catch {
        // Cross-origin font sheets refuse cssRules.
      }
    }

    const radiusToken = /^(?:0|0px|inherit|initial|unset|revert|var\(--(?:radius-(?:1|2|3|4|round)|panel-radius)\))$/;
    const radii = [
      "border-radius",
      "border-top-left-radius",
      "border-top-right-radius",
      "border-bottom-right-radius",
      "border-bottom-left-radius",
      "border-start-start-radius",
      "border-start-end-radius",
      "border-end-start-radius",
      "border-end-end-radius",
    ];
    for (const { rule, sheet } of rules) {
      if (sheet.endsWith("/tokens.css")) continue;
      for (const property of rule.style.getPropertyValue("border-radius") ? ["border-radius"] : radii) {
        const value = rule.style.getPropertyValue(property).trim();
        if (value && !value.split(/\s+(?![^(]*\))/).every((part) => radiusToken.test(part)))
          findings.push({ kind: "literal-radius", sheet, selector: rule.selectorText, value: `${property}: ${value}` });
      }
    }

    const sandbox = document.createElement("div");
    sandbox.style.cssText = "position:absolute;left:-10000px;top:0;width:400px;visibility:hidden";
    document.body.append(sandbox);
    const build = (selector: string) => {
      let parent: Element = sandbox;
      let leaf: Element | null = null;
      for (const part of selector
        .replace(/::?[a-z-]+(\([^)]*\))?/gi, "")
        .split(/\s*[>+~]\s*|\s+/)
        .filter(Boolean)) {
        const node = document.createElement(part.match(/^[a-z][a-z0-9-]*/i)?.[0] || "div");
        for (const [, name = ""] of part.matchAll(/\.([\w-]+)/g)) node.classList.add(name);
        const id = part.match(/#([\w-]+)/)?.[1];
        if (id) node.id = id;
        for (const [, name = "", , value] of part.matchAll(/\[([\w-]+)(?:([~|^$*]?=)"?([^"\]]*)"?)?\]/g))
          node.setAttribute(name, value ?? "");
        parent.append(node);
        parent = leaf = node;
      }
      return leaf;
    };
    const edged = (node: Element) => {
      const style = getComputedStyle(node);
      const corners = ["top-left", "top-right", "bottom-right", "bottom-left"];
      if (!corners.some((corner) => parseFloat(style.getPropertyValue(`border-${corner}-radius`)) > 0)) return null;
      const sides = ["top", "right", "bottom", "left"].map((side) =>
        style.getPropertyValue(`border-${side}-style`) === "none"
          ? 0
          : parseFloat(style.getPropertyValue(`border-${side}-width`)),
      );
      if (Math.max(...sides) >= 2 && Math.min(...sides) < Math.max(...sides)) return `border ${sides.join("/")}`;
      const inset = style.boxShadow.split(/,(?![^(]*\))/).find((shadow) => {
        if (!shadow.includes("inset")) return false;
        const [x = 0, y = 0, blur = 0, spread = 0] = (
          shadow.replace(/rgba?\([^)]*\)|color\([^)]*\)|oklch\([^)]*\)/g, "").match(/-?[\d.]+px/g) ?? []
        ).map(parseFloat);
        return blur === 0 && spread <= 0 && (x === 0) !== (y === 0) && Math.max(Math.abs(x), Math.abs(y)) >= 2;
      });
      return inset ? `inset ${inset.trim()}` : null;
    };
    const edgeDeclared = (style: CSSStyleDeclaration) =>
      [...style].some(
        (property) => /^border-(?:top|right|bottom|left|inline|block)/.test(property) && !property.endsWith("radius"),
      ) || /inset/.test(style.getPropertyValue("box-shadow"));
    for (const { rule, sheet } of rules) {
      if (!edgeDeclared(rule.style) || /data-color-assist/.test(rule.selectorText)) continue;
      for (const selector of rule.selectorText.split(/,(?![^(]*\))/).map((s) => s.trim())) {
        if (/::/.test(selector)) continue;
        let nodes: Element[] = [];
        try {
          nodes = [
            ...document.querySelectorAll(selector.replace(/:(?:hover|focus|focus-visible|focus-within|active)/g, "")),
          ]
            .filter((node) => !sandbox.contains(node))
            .slice(0, 3);
        } catch {
          // The page's own selector may use syntax querySelectorAll refuses.
        }
        if (!nodes.length) {
          sandbox.replaceChildren();
          try {
            const leaf = build(selector);
            if (leaf) nodes = [leaf];
          } catch {
            // A selector the sandbox cannot build is skipped.
          }
        }
        for (const node of nodes) {
          const edge = edged(node);
          if (edge) {
            findings.push({ kind: "status-edge", sheet, selector, value: edge });
            break;
          }
        }
      }
    }
    sandbox.remove();

    // Each shared element has exactly one unconditional base rule, in system.css, that sizes, borders
    // or fills it. Any other base rule setting those, even a background alone, is a second rule;
    // a scoped rule may recolor the element but never size or border it again.
    const defining = /^(?:height|min-height|border-(?:top|right|bottom|left)-width|background-color|background-image)$/;
    const sizing = /^(?:height|min-height|border-(?:top|right|bottom|left)-width)$/;
    for (const name of ["glass", "chip", "nav-badge", "receipt-badge"]) {
      const base = new RegExp(`^\\.${name}(?::not\\(\\[hidden\\]\\))?$`);
      const scoped = new RegExp(`(?:\\s|>)\\.${name}(?::not\\(\\[hidden\\]\\))?$`);
      const selectors = (rule: CSSStyleRule) => rule.selectorText.split(/,(?![^(]*\))/).map((s) => s.trim());
      const owners = rules.filter(
        ({ rule, conditional }) =>
          !conditional && selectors(rule).some((s) => base.test(s)) && [...rule.style].some((p) => defining.test(p)),
      );
      const redefinitions = rules.filter(
        ({ rule }) => selectors(rule).some((s) => scoped.test(s)) && [...rule.style].some((p) => sizing.test(p)),
      );
      const mentioned = new RegExp(`\\.${name}(?![\\w-])`);
      const unused =
        !owners.length &&
        !document.querySelector(`.${name}`) &&
        !rules.some(({ rule }) => mentioned.test(rule.selectorText));
      if (unused) continue;
      if (owners.length !== 1 || !owners[0]?.sheet.endsWith("/system.css") || redefinitions.length)
        findings.push({
          kind: "duplicate-rule",
          sheet: [...owners, ...redefinitions].map((o) => o.sheet).join(" ") || "none",
          selector: `.${name}`,
          value: [...owners, ...redefinitions].map((o) => o.rule.selectorText).join(" | ") || "no base rule",
        });
    }
    return findings;
  });
}

/** Contrast of each visible status word or badge against the surface it sits on. */
export function statusContrast(browser: Browser, selector: string) {
  return browser.evaluate((selector): { name: string; ratio: number }[] => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw Error("No 2D canvas to resolve colours");
    const rgba = (value: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: number[], ground: number[]) => {
      const alpha = top[3] ?? 1;
      return ground.map((v, i) => (top[i] ?? 0) * alpha + v * (1 - alpha));
    };
    const weights = [0.2126, 0.7152, 0.0722];
    const luminance = (c: number[]) =>
      c
        .map((v) => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        })
        .reduce((n, v, i) => n + v * (weights[i] ?? 0), 0);
    const rows: { name: string; ratio: number }[] = [];
    for (const node of document.querySelectorAll(selector)) {
      const text = [...node.childNodes]
        .filter((child) => child.nodeType === Node.TEXT_NODE)
        .map((child) => child.textContent)
        .join("")
        .trim();
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      if (!text || !box.width || !box.height || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
      const chain: Element[] = [];
      for (let p: Element | null = node; p; p = p.parentElement) chain.unshift(p);
      const ground = chain.reduce(
        (under, p) => over(rgba(getComputedStyle(p).backgroundColor), under),
        [255, 255, 255],
      );
      const [hi = 0, lo = 0] = [luminance(over(rgba(style.color), ground)), luminance(ground)].sort((a, b) => b - a);
      rows.push({
        name: `${node.className} "${text.slice(0, 30)}"`,
        ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100,
      });
    }
    return rows;
  }, selector);
}

/** How far a sticky or fixed bar painted over the focused control covers its top, or null once focus leaves `root`. */
function focusCover(browser: Browser, root: string) {
  return browser.evaluate((root): { control: string; bar: string; px: number } | null => {
    const control = document.activeElement;
    if (!(control instanceof HTMLElement) || !document.querySelector(root)?.contains(control)) return null;
    const box = control.getBoundingClientRect();
    const name = (node: Element) =>
      node.id
        ? `#${node.id}`
        : `${node.localName}.${[...node.classList].join(".")} "${node.textContent?.trim().slice(0, 30)}"`;
    let cover = { control: name(control), bar: "", px: 0 };
    for (const bar of document.querySelectorAll("*")) {
      const { position } = getComputedStyle(bar);
      if ((position !== "sticky" && position !== "fixed") || bar.contains(control) || control.contains(bar)) continue;
      const edge = bar.getBoundingClientRect();
      if (edge.top > box.top || edge.bottom <= box.top || edge.right <= box.left || edge.left >= box.right) continue;
      const bottom = Math.min(edge.bottom, box.bottom);
      const stack = document.elementsFromPoint(
        (Math.max(edge.left, box.left) + Math.min(edge.right, box.right)) / 2,
        (box.top + bottom) / 2,
      );
      const above = stack.findIndex((node) => bar.contains(node));
      const below = stack.findIndex((node) => control.contains(node));
      if (above < 0 || (below >= 0 && below < above)) continue;
      if (bottom - box.top > cover.px) cover = { control: cover.control, bar: name(bar), px: bottom - box.top };
    }
    return cover;
  }, root);
}

/**
 * Reverse-tabs from the last control in `root` until focus leaves it, as a keyboard user walks back up a screen, and
 * returns every control a sticky bar still covered once focus landed on it. A native date or time field takes one
 * press per segment while focus stays on it, so the walk counts presses, not controls, and ends only when focus leaves.
 */
export async function reverseTabCovers(browser: Browser, root: string) {
  const controls = await browser.evaluate((root) => {
    const all = [
      ...document.querySelectorAll<HTMLElement>(
        `${root} :is(a[href], button:not(:disabled), summary, input:not(:disabled), select, textarea, [tabindex])`,
      ),
    ].filter((node) => node.tabIndex >= 0 && node.checkVisibility());
    all.at(-1)?.focus();
    return all.length;
  }, root);
  const covered = new Map<string, string>();
  let visited = 0;
  let previous = "";
  // Each control takes at most a handful of presses; the bound only stops a walk that focus never leaves.
  for (let presses = 0, cover = await focusCover(browser, root); cover; cover = await focusCover(browser, root)) {
    if (cover.control !== previous) visited++;
    previous = cover.control;
    if (cover.px > 0.5) covered.set(cover.control, `${cover.control} under ${cover.bar} by ${cover.px.toFixed(2)}px`);
    if (++presses > controls * 8) throw Error(`Reverse Tab never left ${root}`);
    await browser.keyboard.press("Shift+Tab");
  }
  return { visited, covered: [...covered.values()] };
}

/**
 * The focused control's ring and its contrast against the surface it is drawn on: the control's own surface when the
 * ring sits inside it, else the surface around it. A translucent ring is first laid over that surface.
 */
export function focusRingContrast(browser: Browser) {
  return browser.evaluate(() => {
    const control = document.activeElement;
    if (!(control instanceof HTMLElement)) return null;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw Error("No 2D canvas to resolve colours");
    const rgba = (value: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top: number[], ground: number[]) => {
      const alpha = top[3] ?? 1;
      return ground.map((v, i) => (top[i] ?? 0) * alpha + v * (1 - alpha));
    };
    const weights = [0.2126, 0.7152, 0.0722];
    const luminance = (c: number[]) =>
      c
        .map((v) => {
          const s = v / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        })
        .reduce((n, v, i) => n + v * (weights[i] ?? 0), 0);
    const style = getComputedStyle(control);
    const width = Number.parseFloat(style.outlineWidth);
    const offset = Number.parseFloat(style.outlineOffset);
    const chain: Element[] = [];
    for (let p = width + offset <= 0 ? control : control.parentElement; p; p = p.parentElement) chain.unshift(p);
    const ground = chain.reduce((under, p) => over(rgba(getComputedStyle(p).backgroundColor), under), [255, 255, 255]);
    const [hi = 0, lo = 0] = [luminance(over(rgba(style.outlineColor), ground)), luminance(ground)].sort(
      (a, b) => b - a,
    );
    return {
      visible: control.matches(":focus-visible") && style.outlineStyle === "solid",
      width,
      ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100,
    };
  });
}
