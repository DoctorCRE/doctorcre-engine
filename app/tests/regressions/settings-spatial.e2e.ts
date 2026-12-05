import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import * as fixture from "../fixtures/settings-spatial.ts";
import { isPhone, settled, spatialTest, stubJson } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
const options = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 };
const settingsPath = "/settings?mode=live";

const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const touchSizes = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 700, height: 900 },
  { width: 740, height: 390 },
  { width: 844, height: 390 },
];
const themes = [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const;

const reads: [string, JsonValue][] = [
  ["/api/engine/preferences", fixture.notificationPreferences],
  ["/api/engine/preferences/contract-date-warnings", fixture.contractDateWarnings],
  ["/api/engine/preferences/morning-summary", fixture.morningSummary],
  ["/api/engine/doc/link", fixture.docLink],
  ["/api/engine/doc/standing-jobs", fixture.standingJobs],
  ["/api/engine/doc/conversations", fixture.docConversations],
  ["/api/engine/doc/action-preferences", fixture.actionPreferences],
  ["/api/engine/doc/preferences", fixture.docPreferences],
  ["/api/engine/doc/grants", fixture.docGrants],
  ["/api/engine/phone-push/config", fixture.phonePushConfig],
  ["/auth/sessions", fixture.signIns],
  ["/auth/claude-connections", fixture.claudeConnections],
];

/** Every Settings group filled, signed in through the Engine so the Doc and reminder groups mount. */
async function stubSettings(app: App, browser: Browser, failing: string[] = []) {
  for (const [path, body] of reads) await stubJson(app, browser, path, body);
  const origin = new URL(app.baseUrl ?? "").origin;
  await browser.route(`${origin}/auth/session`, (route) =>
    route.fulfill({
      json: { actor: { slug: "joe" }, csrf_token: "synthetic-qa-joe" },
      headers: { "x-doctorcre-partner-sign-in": "engine" },
    }),
  );
  for (const path of failing)
    await browser.route(`${origin}${path}`, (route) => route.fulfill({ status: 500, json: { error: "unavailable" } }));
}

async function openSettings(app: App, browser: Browser, hash = "") {
  await app.open(`${settingsPath}${hash}`);
  await expect(browser.locator("#standingJobs .setting-row").first()).toBeVisible();
  await expect(browser.locator("#dateReminderSettings .date-reminder-settings__input").first()).toBeVisible();
  await expect(browser.locator("#signIns .setting-row").first()).toBeVisible();
  await expect(browser.locator("#quietStart")).toBeVisible();
  await settled(browser);
}

for (const [state, failing] of [
  ["filled", []],
  ["failing", ["/api/engine/preferences", "/api/engine/doc/standing-jobs"]],
] as const)
  test(`Settings fills a computer screen without scrolling when ${state}`, options, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubSettings(app, browser, [...failing]);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await app.open(settingsPath);
      await expect(browser.locator("#docLink .btn").first()).toBeVisible();
      await expect(browser.locator(state === "failing" ? "#retryPreference" : "#quietStart")).toBeVisible();
      await settled(browser);
      const fit = await settingsFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expect(fit.page, report).toBeLessThanOrEqual(0);
      expect(fit.sideways, report).toBeLessThanOrEqual(0);
      expect(fit.region, report).toBeLessThanOrEqual(0);
      expect(fit.inset, report).toEqual([12, 12, 12, 12]);
      expect(fit.gutter, report).toBeLessThanOrEqual(1);
      expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
      expect(fit.seams, report).toEqual(expect.arrayContaining(["1px solid"]));
      expect(fit.clipped, report).toEqual([]);
      expect(fit.overflowing, report).toEqual([]);
      // The index and every pane scroll on their own, inside the surface, and never chain to the page.
      expect(fit.panes.length, report).toBe(viewport.width >= 1280 ? 3 : 2);
      for (const pane of fit.panes) {
        expect(pane.contained, report).toBe(true);
        expect(pane.bottom, report).toBeLessThanOrEqual(fit.surface.bottom + 0.5);
      }
      if (viewport.width >= 1280) {
        const [, account, doc] = fit.panes;
        expect(account?.top, report).toBe(doc?.top);
        expect(Math.min(account?.width ?? 0, doc?.width ?? 0), report).toBeGreaterThanOrEqual(360);
      }
      // A pane with more below shows a solid fold, never a gradient; scrolled to its end, the fold moves to its top.
      const scrolling = fit.panes.filter((pane) => pane.scrolls);
      expect(scrolling.length, report).toBeGreaterThanOrEqual(1);
      for (const pane of scrolling) expect(pane.folds, report).toEqual({ top: "none", bottom: "solid" });
      const ended = await browser.evaluate(() => {
        for (const node of document.querySelectorAll(".settings-nav, .settings-panes, .settings-pane"))
          node.scrollTop = node.scrollHeight;
        return null;
      });
      expect(ended).toBe(null);
      await settled(browser);
      const end = await settingsFit(browser);
      for (const pane of end.panes.filter((pane) => pane.scrolls))
        expect(pane.folds, `${report} at the end`).toEqual({ top: "solid", bottom: "none" });
      expect(end.page, report).toBeLessThanOrEqual(0);
      expect(end.region, report).toBeLessThanOrEqual(0);
    }
  });

test(
  "Settings index jumps to every group inside its pane and a deep link opens at App status",
  options,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubSettings(app, browser);
    for (const viewport of [computerSizes[0], computerSizes[1]]) {
      if (!viewport) continue;
      await browser.setViewport(viewport);
      await openSettings(app, browser);
      const links = await browser.evaluate(() =>
        [...document.querySelectorAll<HTMLAnchorElement>(".settings-nav a")]
          .filter((link) => link.checkVisibility())
          .map((link) => link.getAttribute("href") ?? ""),
      );
      expect(links.length, links.join(" ")).toBe(12);
      for (const href of [...links].reverse()) {
        await browser.locator(`.settings-nav a[href="${href}"]`).click();
        await settled(browser);
        const jump = await browser.evaluate((target) => {
          const node = document.querySelector(target);
          const pane = node?.closest(".settings-pane");
          const scroller = [pane, document.querySelector(".settings-panes")].find(
            (candidate) => candidate && candidate.scrollHeight > candidate.clientHeight,
          );
          const box = node?.getBoundingClientRect();
          const frame = (scroller ?? pane)?.getBoundingClientRect();
          const link = document.querySelector(`.settings-nav a[href="${target}"]`);
          const slot = document.getElementById("appMainSlot");
          return {
            inView: Boolean(box && frame && box.top >= frame.top - 1 && box.top < frame.bottom - 40),
            page: document.documentElement.scrollTop + (slot?.scrollTop ?? 0),
            chosen: link ? getComputedStyle(link).boxShadow.includes("inset") : false,
          };
        }, href);
        expect(jump, `${viewport.width}x${viewport.height} ${href}`).toEqual({ inView: true, page: 0, chosen: true });
      }
    }
    await browser.setViewport({ width: 1280, height: 720 });
    await openSettings(app, browser, "#app-status");
    const landed = await browser.evaluate(() => {
      const link = document.querySelector('.settings-nav a[href="#app-status"]');
      const heading = document.querySelector("#app-status h2")?.getBoundingClientRect();
      return {
        shown: Boolean(heading && heading.top >= 0 && heading.bottom <= innerHeight),
        chosen: link ? getComputedStyle(link).boxShadow.includes("inset") : false,
      };
    });
    expect(landed).toEqual({ shown: true, chosen: true });
  },
);

for (const [theme, assist] of themes)
  test(`Settings holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, options, async ({ app, browser }) => {
    await stubSettings(app, browser);
    const phone = await isPhone(browser);
    await openSettings(app, browser);
    await setTheme(browser, theme, assist);
    if (!phone) await browser.locator('.settings-nav a[href="#docLink"]').click();
    // Open the standing-job form, empty a field so its placeholder shows, and put a field in error.
    await browser
      .locator("#standingJobs button")
      .filter({ hasText: /^Add standing job$/ })
      .click();
    await expect(browser.locator("#standingJobs textarea")).toBeVisible();
    const option = browser.locator("#dateReminderSettings .date-reminder-settings__input").first();
    await option.fill("not a number");
    await browser
      .locator("#dateReminderSettings button")
      .filter({ hasText: /^Save warning settings$/ })
      .click();
    await expect(browser.locator('#dateReminderSettings [aria-invalid="true"]').first()).toBeVisible();
    await browser.locator("#dateReminderSettings .date-reminder-settings__input").last().fill("");
    await browser.locator("#quietStart").fill("");
    await settled(browser);
    const open = await settingsContrast(browser);
    const report = (state: string, value: unknown) => `${theme} assist ${assist} ${state}: ${JSON.stringify(value)}`;
    expect(open.text, report("text", open.text)).toEqual([]);
    expect(open.placeholders, report("placeholders", open.placeholders)).toEqual([]);
    expect(open.edges, report("edges", open.edges)).toEqual([]);
    expect(open.marks, report("marks", open.marks)).toEqual([]);
    expect(open.measured, report("measured", open.measured)).toEqual(
      expect.arrayContaining([
        "placeholder",
        "text field edge",
        "select edge",
        "textarea edge",
        "switch edge",
        "checked switch edge",
        "primary button edge",
        "button edge",
        "error field edge",
        "focus ring",
        ...(phone ? [] : ["fold cue", "chosen index link"]),
      ]),
    );

    // A sign-out confirmation opens over the page.
    await browser.locator('#signIns li:has-text("Example phone") button').click();
    await expect(browser.locator("dialog.sign-ins-confirm[open]")).toBeVisible();
    await settled(browser);
    const dialog = await settingsContrast(browser);
    expect(dialog.text, report("dialog text", dialog.text)).toEqual([]);
    expect(dialog.edges, report("dialog edges", dialog.edges)).toEqual([]);
    expect(dialog.measured).toEqual(expect.arrayContaining(["button edge", "danger button edge"]));
    await browser.keyboard.press("Escape");

    // Groups that fail to load show their retry buttons.
    await stubSettings(app, browser, ["/api/engine/preferences", "/api/engine/doc/standing-jobs"]);
    await app.open(settingsPath);
    await expect(browser.locator("#retryPreference")).toBeVisible();
    await expect(browser.locator("#standingJobs button").filter({ hasText: /^Retry standing jobs$/ })).toBeVisible();
    await setTheme(browser, theme, assist);
    await settled(browser);
    const failed = await settingsContrast(browser);
    expect(failed.text, report("failure text", failed.text)).toEqual([]);
    expect(failed.edges, report("failure edges", failed.edges)).toEqual([]);
    expect(failed.measured).toEqual(expect.arrayContaining(["retry button edge"]));
  });

test(
  "Settings keeps a clear, unclipped focus ring on every control reached by keyboard",
  options,
  async ({ app, browser }) => {
    const phone = await isPhone(browser);
    await stubSettings(app, browser);
    for (const viewport of phone ? [{ width: 390, height: 844 }] : [computerSizes[0], computerSizes[1]]) {
      if (!viewport) continue;
      await browser.setViewport(viewport);
      await openSettings(app, browser);
      // Focus lands on the first control by keyboard, then Tab walks every control until focus leaves Settings.
      await browser
        .locator(phone ? "#appStatusRefresh" : ".settings-nav a")
        .first()
        .focus();
      await browser.keyboard.press("Tab");
      await browser.keyboard.press("Shift+Tab");
      const seen: string[] = [];
      const faults: string[] = [];
      for (let step = 0; step < 220; step++) {
        const ring = await focusRing(browser);
        if (!ring) break;
        seen.push(ring.name);
        if (!ring.visible || ring.width < 2 || ring.ratio < 3 || ring.clipped || !ring.inView)
          faults.push(JSON.stringify(ring));
        await browser.keyboard.press("Tab");
      }
      const report = `${viewport.width}x${viewport.height}: ${seen.length} controls`;
      expect(faults, report).toEqual([]);
      // The walk reached the index, the reminders, the Doc groups and the last group's controls.
      expect(seen.length, report).toBeGreaterThanOrEqual(45);
      expect(seen, report).toEqual(
        expect.arrayContaining([
          "appStatusRefresh",
          "openingPage",
          "deviceOptIn",
          "quietStart",
          "Save warning settings",
          "Add standing job",
          ...(phone ? [] : ["App status"]),
        ]),
      );
    }
  },
);

test(
  "Settings reads top to bottom on a phone and a small touch screen with 44px targets",
  options,
  async ({ app, browser }) => {
    if (!(await isPhone(browser))) return;
    await stubSettings(app, browser);
    for (const viewport of touchSizes) {
      await browser.setViewport(viewport);
      await openSettings(app, browser);
      await browser
        .locator("#standingJobs button")
        .filter({ hasText: /^Add standing job$/ })
        .click();
      await expect(browser.locator("#standingJobs textarea")).toBeVisible();
      const flipped = await emulateCoarsePointer(browser);
      await settled(browser);
      const touch = await touchFit(browser);
      const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(touch)}`;
      expect(flipped, report).toBeGreaterThan(0);
      expect(touch.touchToken, report).toBe("44px");
      expect(touch.sideways, report).toBeLessThanOrEqual(0);
      expect(touch.paneOverflow, report).toEqual([]);
      expect(touch.clipped, report).toEqual([]);
      // Every visible control was measured, the switches, fields and open form among them, and each is at least 44 by 44.
      expect(touch.controls.length, report).toBeGreaterThanOrEqual(50);
      expect(touch.controls, report).toEqual(
        expect.arrayContaining([
          "deviceOptIn",
          "quietStart",
          "openingPage",
          "prefSave",
          "date-warning-delivery-time",
          "morning-summary-enabled",
          "Save job",
          "Sign out everywhere else",
        ]),
      );
      expect(touch.small, report).toEqual([]);
      expect(touch.unreachable, report).toEqual([]);
    }
  },
);

async function setTheme(browser: Browser, theme: string, assist: string) {
  await browser.evaluate(
    ([theme, assist]) => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.dataset.colorAssist = assist;
      return null;
    },
    [theme, assist] as const,
  );
}

function settingsFit(browser: Browser) {
  return browser.evaluate(async () => {
    // Scroll state, which draws the folds, is read once per frame.
    for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
    const slot = document.getElementById("appMainSlot");
    const surface = document.querySelector(".settings");
    const frame = surface?.getBoundingClientRect() ?? new DOMRect();
    const style = slot ? getComputedStyle(slot) : null;
    const box = slot?.getBoundingClientRect() ?? new DOMRect();
    const left = box.left + Number.parseFloat(style?.paddingLeft ?? "0");
    const right = box.left + (slot?.clientWidth ?? 0) - Number.parseFloat(style?.paddingRight ?? "0");
    const fold = (node: Element, side: "::before" | "::after") => {
      const pseudo = getComputedStyle(node, side);
      if (pseudo.display === "none" || pseudo.content === "none") return "none";
      const edge = side === "::before" ? pseudo.borderBottomStyle : pseudo.borderTopStyle;
      return pseudo.backgroundImage === "none" ? edge : `gradient ${pseudo.backgroundImage}`;
    };
    const scrollers = [...document.querySelectorAll(".settings-nav, .settings-panes, .settings-pane")].filter(
      (node) => node.checkVisibility() && ["auto", "scroll"].includes(getComputedStyle(node).overflowY),
    );
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : Number.POSITIVE_INFINITY,
      inset: ["Top", "Right", "Bottom", "Left"].map((side) =>
        Number.parseFloat(style?.getPropertyValue(`padding-${side.toLowerCase()}`) ?? "0"),
      ),
      gutter: Math.max(frame.left - left, right - frame.right),
      surface: { top: frame.top, bottom: frame.bottom },
      surfaceBottom: frame.bottom - innerHeight,
      seams: [...document.querySelectorAll(".settings-nav, .settings-pane + .settings-pane")].map((node) => {
        const own = getComputedStyle(node);
        const side = node.matches(".settings-nav") ? "Right" : "Left";
        return `${own.getPropertyValue(`border-${side.toLowerCase()}-width`)} ${own.getPropertyValue(`border-${side.toLowerCase()}-style`)}`;
      }),
      panes: scrollers.map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          name: node.className,
          top: Math.round(rect.top),
          bottom: rect.bottom,
          width: rect.width,
          contained: getComputedStyle(node).overscrollBehaviorY === "contain",
          scrolls: node.scrollHeight > node.clientHeight + 1,
          folds: { top: fold(node, "::before"), bottom: fold(node, "::after") },
        };
      }),
      clipped: [...(surface?.querySelectorAll("button, h2, h3, a, .setting-name") ?? [])]
        .filter((node) => node.checkVisibility() && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      // Controls stay inside their pane's width.
      overflowing: [...(surface?.querySelectorAll("button, input, select, textarea") ?? [])]
        .filter((node) => {
          if (!node.checkVisibility()) return false;
          const pane = node.closest(".settings-pane")?.getBoundingClientRect();
          const own = node.getBoundingClientRect();
          return pane ? own.left < pane.left - 0.5 || own.right > pane.right + 0.5 : false;
        })
        .map((node) => node.id || node.textContent?.trim()),
    };
  });
}

/** Contrast of text, placeholders, painted edges, the chosen index link, fold cues and the focus ring, in the open dialog when there is one. */
function settingsContrast(browser: Browser) {
  return browser.evaluate(() => {
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const channels = (color: string) => {
      if (!probe) return [0, 0, 0, 0];
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = "#000";
      probe.fillStyle = color;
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
      if ((own[3] ?? 0) >= 1) return own;
      return over(own, node instanceof HTMLDialogElement ? [0, 0, 0] : backdrop(node.parentElement));
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.slice(0, 3).map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const ratio = (front: string, back: number[]) => {
      const [high, low] = [luminance(over(channels(front), back)), luminance(back)].sort((a, b) => b - a);
      return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
    };
    const dialog = document.querySelector("dialog[open]");
    const root = dialog ?? document.querySelector(".settings");
    const pick = (selector: string) =>
      [...(root?.querySelectorAll(selector) ?? [])].filter((node) => node.checkVisibility());
    const text = pick("*")
      .filter(
        (node) =>
          !node.closest(".sr-only, [aria-hidden='true'], :disabled, option") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(getComputedStyle(node).color, backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const placeholders: [string, number][] = pick("input[placeholder], textarea[placeholder]")
      .filter(
        (field): field is HTMLInputElement | HTMLTextAreaElement =>
          field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement,
      )
      .filter((field) => field.value === "")
      .map((field): [string, number] => [
        "placeholder",
        ratio(getComputedStyle(field, "::placeholder").color, backdrop(field)),
      ]);
    // Every painted edge: a width above zero, a drawn style and 3:1 against what is behind the control.
    const kind = (node: Element) => {
      if (node.matches(".setting-switch")) return node.matches(":checked") ? "checked switch" : "switch";
      if (node.matches('[aria-invalid="true"]')) return "error field";
      if (node.matches("select")) return "select";
      if (node.matches("textarea")) return "textarea";
      if (node.matches("input")) return "text field";
      if (node.matches(".btn-primary")) return "primary button";
      if (node.matches(".btn-danger")) return "danger button";
      if (/^Retry/.test(node.textContent?.trim() ?? "")) return "retry button";
      return "button";
    };
    const edges: [string, number, string][] = pick(
      'input:not([type="checkbox"], [type="radio"], [type="hidden"]), .setting-switch, select, textarea, .btn',
    )
      .filter((node) => !node.matches(":disabled"))
      .map((node): [string, number, string] => {
        const style = getComputedStyle(node);
        const painted = Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== "none";
        const value = painted ? ratio(style.borderTopColor, backdrop(node.parentElement)) : 0;
        return [`${kind(node)} edge`, value, node.id || node.textContent?.trim() || node.className];
      });
    const surface = document.querySelector(".settings-pane") ?? document.body;
    const marks: [string, number][] = dialog
      ? []
      : [
          [
            "focus ring",
            ratio(getComputedStyle(document.documentElement).getPropertyValue("--focus-ring"), backdrop(surface)),
          ],
          ...pick(".settings-nav a")
            .filter((link) => getComputedStyle(link).boxShadow.includes("inset"))
            .map((link): [string, number] => [
              "chosen index link",
              ratio(
                getComputedStyle(link).boxShadow.match(/^(rgb|oklab|color)[^)]*\)/)?.[0] ?? "transparent",
                backdrop(link),
              ),
            ]),
          ...[...document.querySelectorAll(".settings-nav, .settings-panes, .settings-pane")].flatMap((node) =>
            (["::before", "::after"] as const)
              .map((side) => getComputedStyle(node, side))
              .filter((pseudo) => pseudo.display !== "none" && pseudo.content !== "none")
              .map((pseudo): [string, number] => [
                "fold cue",
                ratio(
                  pseudo.borderTopStyle === "none" ? pseudo.borderBottomColor : pseudo.borderTopColor,
                  backdrop(node),
                ),
              ]),
          ),
        ];
    const measured = [...placeholders, ...edges, ...marks].map(([name]) => name);
    return {
      text: [...new Set(text)],
      placeholders: placeholders
        .filter(([, value]) => value < 4.5)
        .map(([name, value]) => `${name} ${value.toFixed(2)}`),
      edges: edges.filter(([, value]) => value < 3).map(([name, value, id]) => `${name} ${id} ${value.toFixed(2)}`),
      marks: marks.filter(([, value]) => value < 3).map(([name, value]) => `${name} ${value.toFixed(2)}`),
      measured: [...new Set(measured)],
    };
  });
}

/** The focused Settings control's ring: drawn, 3:1 against what is behind it, and inside every clipping frame. */
function focusRing(browser: Browser) {
  return browser.evaluate(() => {
    const node = document.activeElement;
    if (!node?.closest(".settings")) return null;
    const style = getComputedStyle(node);
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const channels = (color: string) => {
      if (!probe) return [0, 0, 0, 0];
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = "#000";
      probe.fillStyle = color;
      probe.fillRect(0, 0, 1, 1);
      return [...probe.getImageData(0, 0, 1, 1).data].map((value, index) => (index === 3 ? value / 255 : value));
    };
    const backdrop = (element: Element | null): number[] => {
      if (!element) return channels(getComputedStyle(document.body).backgroundColor);
      const own = channels(getComputedStyle(element).backgroundColor);
      return (own[3] ?? 0) >= 1 ? own : backdrop(element.parentElement);
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.slice(0, 3).map((value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const [high, low] = [luminance(channels(style.outlineColor)), luminance(backdrop(node.parentElement))].sort(
      (a, b) => b - a,
    );
    const reach = Number.parseFloat(style.outlineWidth) + Math.max(0, Number.parseFloat(style.outlineOffset));
    const box = node.getBoundingClientRect();
    const ring = { top: box.top - reach, bottom: box.bottom + reach, left: box.left - reach, right: box.right + reach };
    let clipped = false;
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      const own = getComputedStyle(parent);
      if (own.overflowX === "visible" && own.overflowY === "visible") continue;
      const frame = parent.getBoundingClientRect();
      const inner = {
        top: frame.top + parent.clientTop,
        left: frame.left + parent.clientLeft,
        bottom: frame.top + parent.clientTop + parent.clientHeight,
        right: frame.left + parent.clientLeft + parent.clientWidth,
      };
      if (
        ring.top < inner.top - 0.5 ||
        ring.left < inner.left - 0.5 ||
        ring.bottom > inner.bottom + 0.5 ||
        ring.right > inner.right + 0.5
      )
        clipped = true;
    }
    return {
      name: node.id || node.textContent?.trim().slice(0, 40) || node.getAttribute("aria-label") || node.tagName,
      // A time field's picker button takes focus inside the field, so the field's own ring is what shows.
      visible: style.outlineStyle !== "none",
      width: Number.parseFloat(style.outlineWidth),
      ratio: Math.round((((high ?? 0) + 0.05) / ((low ?? 0) + 0.05)) * 100) / 100,
      clipped,
      inView: box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth,
    };
  });
}

/**
 * Applies the page's touch-screen rules as a coarse pointer without hover would: every pointer and hover media query
 * is turned to its opposite, so `(pointer: coarse)` rules apply and `(pointer: fine)` ones stop. Returns how many changed.
 */
function emulateCoarsePointer(browser: Browser) {
  return browser.evaluate(() => {
    let changed = 0;
    const flip = (text: string) =>
      text
        .replace(
          /((?:any-)?pointer)\s*:\s*(coarse|fine)/g,
          (_, feature, value) => `${feature}: ${value === "coarse" ? "fine" : "coarse"}`,
        )
        .replace(
          /((?:any-)?hover)\s*:\s*(none|hover)/g,
          (_, feature, value) => `${feature}: ${value === "none" ? "hover" : "none"}`,
        );
    // Chromium keeps a rule's old match when only its media text changes, so each rule is replaced whole.
    const walk = (parent: CSSStyleSheet | CSSGroupingRule) => {
      for (let index = 0; index < parent.cssRules.length; index++) {
        const rule = parent.cssRules[index];
        if (rule instanceof CSSImportRule && rule.styleSheet) walk(rule.styleSheet);
        if (rule instanceof CSSGroupingRule) walk(rule);
        if (rule instanceof CSSMediaRule && /pointer|hover/.test(rule.media.mediaText)) {
          const body = [...rule.cssRules].map((inner) => inner.cssText).join("\n");
          parent.deleteRule(index);
          parent.insertRule(`@media ${flip(rule.media.mediaText)} {\n${body}\n}`, index);
          changed++;
        }
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        walk(sheet);
      } catch {
        // Cross-origin font sheets refuse cssRules.
      }
    }
    return changed;
  });
}

function touchFit(browser: Browser) {
  return browser.evaluate(() => {
    const surface = document.querySelector(".settings");
    const controls = [
      ...(surface?.querySelectorAll(
        'button, a[href], input:not([type="checkbox"], [type="radio"], [type="hidden"]), .setting-switch, select, textarea, label:has(> input[type="checkbox"]:not(.setting-switch))',
      ) ?? []),
    ].filter((node) => node.checkVisibility() && !node.closest(".sr-only"));
    const name = (node: Element) =>
      node.id || node.textContent?.trim().slice(0, 30) || node.getAttribute("aria-label") || node.tagName;
    const bar = document.querySelector(".app-shell-header")?.getBoundingClientRect().top ?? innerHeight;
    const unreachable = controls.filter((node) => {
      node.scrollIntoView({ block: "center", inline: "nearest" });
      const box = node.getBoundingClientRect();
      const x = Math.min(Math.max(box.left + box.width / 2, 1), innerWidth - 1);
      const y = box.top + Math.min(box.height / 2, 20);
      const hit = document.elementFromPoint(x, y);
      return y > bar || !(hit && (hit === node || node.contains(hit) || hit.contains(node)));
    });
    scrollTo(0, 0);
    return {
      touchToken: getComputedStyle(document.documentElement).getPropertyValue("--touch").trim(),
      sideways: document.documentElement.scrollWidth - innerWidth,
      paneOverflow: [...document.querySelectorAll(".settings-pane, .settings-pane > *, .settings-group, .card")]
        .filter((node) => node.checkVisibility() && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.id || node.className),
      clipped: [...(surface?.querySelectorAll("button, h2, h3, .setting-name") ?? [])]
        .filter((node) => node.checkVisibility() && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      controls: controls.map(name),
      small: controls
        .filter((node) => {
          const box = node.getBoundingClientRect();
          return box.width < 44 || box.height < 44;
        })
        .map((node) => {
          const box = node.getBoundingClientRect();
          return `${name(node)} ${Math.round(box.width)}x${Math.round(box.height)}`;
        }),
      unreachable: unreachable.map(name),
    };
  });
}
