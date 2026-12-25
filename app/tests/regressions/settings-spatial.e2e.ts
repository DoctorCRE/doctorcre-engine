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
  { width: 1280, height: 640 },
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
  ["/api/engine/doc/link", fixture.docLink],
  ["/api/engine/doc/standing-jobs", fixture.standingJobs],
  ["/api/engine/doc/conversations", fixture.docConversations],
  ["/api/engine/doc/action-preferences", fixture.actionPreferences],
  ["/api/engine/doc/preferences", fixture.docPreferences],
  ["/api/engine/doc/grants", fixture.docGrants],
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
  test(`Settings reads as one 720px column under its band when ${state}`, options, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubSettings(app, browser, [...failing]);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await app.open(settingsPath);
      await expect(browser.locator("#docLink .v2-btn").first()).toBeVisible();
      await expect(browser.locator(state === "failing" ? "#retryPreference" : "#quietStart")).toBeVisible();
      await settled(browser);
      const fit = await settingsFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      // The page itself never scrolls; the sheet's content region scrolls the column.
      expect(fit.page, report).toBeLessThanOrEqual(0);
      expect(fit.sideways, report).toBeLessThanOrEqual(0);
      expect(fit.column.width, report).toBeLessThanOrEqual(720);
      expect(fit.column.width, report).toBeGreaterThanOrEqual(Math.min(720, fit.region.width - 48));
      expect(Math.abs(fit.titleLeft - fit.region.left - 24), report).toBeLessThanOrEqual(2);
      expect(Math.abs(fit.column.left - fit.titleLeft), report).toBeLessThanOrEqual(2);
      expect(fit.bandLinks, report).toBeGreaterThanOrEqual(state === "failing" ? 8 : 13);
      expect(fit.hairlines, report).toEqual([]);
      expect(fit.clipped, report).toEqual([]);
      expect(fit.overflowing, report).toEqual([]);
    }
  });

test("All Settings section links fit in the desktop header", options, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubSettings(app, browser);
  for (const width of [1440, 1280]) {
    await browser.setViewport({ width, height: 900 });
    await openSettings(app, browser);
    const nav = await browser.evaluate(() => {
      const element = document.querySelector(".settings-nav");
      return {
        links: [...(element?.querySelectorAll("a") ?? [])].filter((link) => link.checkVisibility()).length,
        overflow: (element?.scrollWidth ?? 0) - (element?.clientWidth ?? 0),
      };
    });
    expect(nav.links).toBe(13);
    expect(nav.overflow, `${width}x900 Settings section links`).toBeLessThanOrEqual(0);
  }
});

test("Settings band links jump to every section in the column", options, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubSettings(app, browser);
  await browser.setViewport({ width: 1280, height: 720 });
  await openSettings(app, browser);
  const links = await browser.evaluate(() =>
    [...document.querySelectorAll<HTMLAnchorElement>(".settings-nav a")]
      .filter((link) => link.checkVisibility())
      .map((link) => link.getAttribute("href") ?? ""),
  );
  expect(links.length, links.join(" ")).toBe(13);
  for (const href of [...links].reverse()) {
    await browser.locator(`.settings-nav a[href="${href}"]`).click();
    await settled(browser);
    const jump = await browser.evaluate((target) => {
      const box = document.querySelector(target)?.getBoundingClientRect();
      const slot = document.getElementById("appMainSlot")?.getBoundingClientRect();
      return {
        inView: Boolean(box && slot && box.top >= slot.top - 1 && box.top < slot.bottom - 40),
        page: document.documentElement.scrollTop,
      };
    }, href);
    expect(jump, href).toEqual({ inView: true, page: 0 });
  }
});

test(
  "Settings turns a section's Save orange only while that section has changes",
  options,
  async ({ app, browser }) => {
    await stubSettings(app, browser);
    await openSettings(app, browser);
    const save = browser.locator("#prefSave");
    const warnings = browser.locator("#dateReminderSettings button").filter({ hasText: /^Save warning settings$/ });
    await expect.poll(() => save.getAttribute("class")).toMatch(/v2-btn--secondary/);
    await expect.poll(() => warnings.getAttribute("class")).toMatch(/v2-btn--secondary/);
    const start = await browser.locator("#quietStart").inputValue();
    await browser.locator("#quietStart").fill("10:00 PM");
    await expect.poll(() => save.getAttribute("class")).toMatch(/v2-btn--primary/);
    await expect.poll(() => warnings.getAttribute("class")).toMatch(/v2-btn--secondary/);
    await browser.locator("#quietStart").fill(start);
    await expect.poll(() => save.getAttribute("class")).toMatch(/v2-btn--secondary/);
    const leadDays = browser.locator("#dateReminderSettings .date-reminder-settings__input").first();
    const confirmedDays = await leadDays.inputValue();
    await leadDays.fill("12");
    await expect.poll(() => warnings.getAttribute("class")).toMatch(/v2-btn--primary/);
    await expect.poll(() => save.getAttribute("class")).toMatch(/v2-btn--secondary/);
    // At most one orange button per changed section, never on a section at rest.
    expect(await browser.locator(".settings .v2-btn--primary").count()).toBe(1);
    await leadDays.fill(confirmedDays);
    await expect.poll(() => warnings.getAttribute("class")).toMatch(/v2-btn--secondary/);
  },
);

for (const [theme, assist] of themes)
  test(`Settings holds WCAG AA contrast in ${theme} with Color Assist ${assist}`, options, async ({ app, browser }) => {
    await stubSettings(app, browser);
    const phone = await isPhone(browser);
    await openSettings(app, browser);
    await setTheme(browser, theme, assist);
    await browser.locator("#themeSettings input:checked").focus();
    await browser.keyboard.press("Tab");
    await browser.keyboard.press("Shift+Tab");
    await scrollSettled(browser);
    expect(await browser.locator("#themeSettings input:checked:focus-visible").count()).toBe(1);
    const ring = await focusRing(browser);
    expect(ring).toMatchObject({ visible: true, clipped: false, inView: true });
    expect(ring?.width ?? 0).toBeGreaterThanOrEqual(2);
    expect(ring?.ratio ?? 0).toBeGreaterThanOrEqual(3);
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
        "checked switch track",
        "checked switch thumb",
        "error field edge",
        "focus ring",
      ]),
    );
    await browser.locator("#openOn .setting-switch").click();
    await settled(browser);
    const unchecked = await settingsContrast(browser);
    expect(unchecked.edges, report("unchecked edges", unchecked.edges)).toEqual([]);
    expect(unchecked.measured, report("unchecked measured", unchecked.measured)).toEqual(
      expect.arrayContaining(["switch track", "switch thumb"]),
    );
    await browser.locator("#openOn .setting-switch").click();
    await settled(browser);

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
      await scrollSettled(browser);
      const seen: string[] = [];
      const faults: string[] = [];
      for (let step = 0; step < 220; step++) {
        const ring = await focusRing(browser);
        if (!ring) break;
        seen.push(ring.name);
        if (!ring.visible || ring.width < 2 || ring.ratio < 3 || ring.clipped || !ring.inView)
          faults.push(JSON.stringify(ring));
        await browser.keyboard.press("Tab");
        await scrollSettled(browser);
      }
      const report = `${viewport.width}x${viewport.height}: ${seen.length} controls`;
      expect(faults, report).toEqual([]);
      // The walk reached the index, the reminders, the Doc groups and the last group's controls.
      expect(seen.length, report).toBeGreaterThanOrEqual(40);
      expect(seen, report).toEqual(
        expect.arrayContaining([
          "appStatusRefresh",
          "openingPage",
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
      expect(touch.controls.length, report).toBeGreaterThanOrEqual(45);
      expect(touch.controls, report).toEqual(
        expect.arrayContaining([
          "quietStart",
          "openingPage",
          "prefSave",
          "Warm Graphite",
          "Midnight Slate",
          "Daylight Light",
          "Matte Paper",
          "date-warning-delivery-time",
          "Save job",
          "Sign out everywhere else",
        ]),
      );
      expect(touch.small, report).toEqual([]);
      expect(touch.tracks, report).toEqual(["38x22"]);
      expect(touch.unreachable, report).toEqual([]);
    }
  },
);

test(
  "Settings Release details keeps full 44px hit coverage when expanded on a phone",
  options,
  async ({ app, browser }) => {
    if (!(await isPhone(browser))) return;
    await stubSettings(app, browser);
    await stubJson(app, browser, "/app-release", {
      service: "doctorcre-app",
      environment: "production",
      source_commit: "0123456789abcdef0123456789abcdef01234567",
      provider_version_tag: "v2031",
      provider_version_created_at: "2026-12-03T11:45:00Z",
      route_contract: { schema: "app-routes", version: 1 },
    });
    await browser.setViewport({ width: 390, height: 844 });
    await openSettings(app, browser);
    await emulateCoarsePointer(browser);
    await settled(browser);
    const summary = browser.locator("#app-status .app-release > summary");
    await summary.click();
    await expect(browser.locator("#app-status .app-release > p").first()).toBeVisible();
    await settled(browser);
    const coverage = await browser.evaluate(() => {
      const node = document.querySelector("#app-status .app-release > summary");
      if (!node) return null;
      const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const offsets = [4, Math.floor(box.height / 2), Math.floor(box.height - 4)];
      return {
        height: box.height,
        hits: offsets.map((dy) => {
          const hit = document.elementFromPoint(x, box.top + dy);
          return Boolean(hit && (hit === node || node.contains(hit)));
        }),
      };
    });
    expect(coverage?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(coverage?.hits).toEqual([true, true, true]);
  },
);

test(
  "Settings holds layout steady when Engine preferences settle after sibling sections",
  options,
  async ({ app, browser }) => {
    const phone = await isPhone(browser);
    const sizes = phone
      ? [{ width: 390, height: 844 }]
      : [
          { width: 1440, height: 900 },
          { width: 1280, height: 640 },
        ];
    for (const viewport of sizes) {
      if (!viewport) continue;
      await stubSettings(app, browser);
      const release = Promise.withResolvers<void>();
      const origin = new URL(app.baseUrl ?? "").origin;
      await browser.route(`${origin}/api/engine/preferences`, async (route) => {
        await release.promise;
        await route.fulfill({ json: fixture.notificationPreferences });
      });
      await browser.setViewport(viewport);
      await app.open(settingsPath);
      await expect(browser.locator("#dateReminderSettings .date-reminder-settings__input").first()).toBeVisible();
      await expect(browser.locator("#signIns .setting-row").first()).toBeVisible();
      await expect(browser.locator('#prefState[data-state="loading"]')).toBeVisible();
      if (phone) await emulateCoarsePointer(browser);
      await settled(browser);
      const before = await browser.evaluate(() => {
        const shifts: number[] = [];
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const hadRecentInput = Reflect.get(entry, "hadRecentInput");
            const value = Reflect.get(entry, "value");
            if (!hadRecentInput && typeof value === "number") shifts.push(value);
          }
        });
        observer.observe({ type: "layout-shift", buffered: false });
        Reflect.set(window, "__settingsClsObserver", observer);
        Reflect.set(window, "__settingsClsShifts", shifts);
        return document.getElementById("dateReminderSettings")?.getBoundingClientRect().top ?? 0;
      });
      release.resolve();
      await expect(browser.locator("#quietStart")).toBeVisible();
      await settled(browser);
      const after = await browser.evaluate(() => {
        const observer = Reflect.get(window, "__settingsClsObserver");
        if (observer instanceof PerformanceObserver) observer.disconnect();
        const raw = Reflect.get(window, "__settingsClsShifts");
        const shifts = Array.isArray(raw) ? raw.filter((v): v is number => typeof v === "number") : [];
        const cls = shifts.reduce((sum, value) => sum + value, 0);
        return {
          top: document.getElementById("dateReminderSettings")?.getBoundingClientRect().top ?? 0,
          cls,
        };
      });
      const deltaY = Math.abs(after.top - before);
      const report = `${viewport.width}x${viewport.height}: deltaY=${deltaY.toFixed(1)} cls=${after.cls.toFixed(6)}`;
      expect(deltaY, report).toBeLessThanOrEqual(2);
      expect(after.cls, report).toBe(0);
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
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const surface = document.querySelector(".settings");
    const column = document.querySelector(".settings-panes")?.getBoundingClientRect() ?? new DOMRect();
    const region = slot?.getBoundingClientRect() ?? new DOMRect();
    const title =
      document.querySelector(".app-layout-topbar h1, header h1")?.getBoundingClientRect() ??
      new DOMRect(region.left + 24, 0, 0, 0);
    const shown = (selector: string) =>
      [...(surface?.querySelectorAll(selector) ?? [])].filter((node) => node.checkVisibility());
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: { width: slot?.clientWidth ?? 0, left: region.left, centre: region.left + (slot?.clientWidth ?? 0) / 2 },
      titleLeft: title.left,
      column: { width: column.width, left: column.left, centre: column.left + column.width / 2 },
      bandLinks: [...document.querySelectorAll(".settings-nav a")].filter((node) => node.checkVisibility()).length,
      // Sections are divided by full-width 1px hairlines, never a heavier or coloured edge.
      hairlines: shown(".settings-group, .card").flatMap((node) => {
        const style = getComputedStyle(node);
        const top = node.id === "app-status" ? "0px" : "1px";
        return style.borderTopWidth === top && style.borderBottomWidth === "0px" && style.borderLeftWidth === "0px"
          ? []
          : [node.id || node.className];
      }),
      clipped: shown("button, h2, h3, a, .setting-name")
        .filter((node) => node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      // Controls stay inside the column.
      overflowing: shown("button, input, select, textarea")
        .filter((node) => {
          const own = node.getBoundingClientRect();
          return own.left < column.left - 0.5 || own.right > column.right + 0.5;
        })
        .map((node) => node.id || node.textContent?.trim()),
    };
  });
}

/** Contrast of text, placeholders, painted field and switch edges and the focus ring, in the open dialog when there is one. */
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
      .flatMap((node): [string, number, string][] => {
        const id = node.id || node.textContent?.trim() || node.className;
        if (node.matches(".setting-switch")) {
          const track = getComputedStyle(node, "::before");
          const thumb = getComputedStyle(node, "::after");
          return [
            [`${kind(node)} track`, ratio(track.backgroundColor, backdrop(node.parentElement)), id],
            [`${kind(node)} thumb`, ratio(thumb.backgroundColor, channels(track.backgroundColor)), id],
          ];
        }
        const style = getComputedStyle(node);
        const painted = Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== "none";
        const value = painted ? ratio(style.borderTopColor, backdrop(node.parentElement)) : 0;
        return [[`${kind(node)} edge`, value, id]];
      });
    const surface = document.querySelector(".settings-pane") ?? document.body;
    const marks: [string, number][] = dialog
      ? []
      : [
          [
            "focus ring",
            ratio(getComputedStyle(document.documentElement).getPropertyValue("--focus-ring"), backdrop(surface)),
          ],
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
/** The page scrolls smoothly to a newly focused control; wait until no scroll position moves for a few frames. */
function scrollSettled(browser: Browser) {
  return browser.evaluate(async () => {
    const positions = () =>
      [document.scrollingElement, ...document.querySelectorAll("#appMainSlot, .app-layout-tabs")]
        .map((node) => `${node?.scrollTop}:${node?.scrollLeft}`)
        .join();
    let last = "";
    for (let still = 0, frame = 0; still < 3 && frame < 90; frame++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = positions();
      still = now === last ? still + 1 : 0;
      last = now;
    }
    return null;
  });
}

function focusRing(browser: Browser) {
  return browser.evaluate(() => {
    const node = document.activeElement;
    if (!node?.closest(".settings, .settings-nav")) return null;
    // A switch rings its drawn track, inside the wider tap target the control itself spans.
    const style = getComputedStyle(node, node.matches(".setting-switch") ? "::before" : null);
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
      ...document.querySelectorAll(".settings-nav a[href]"),
      ...(surface?.querySelectorAll(
        'button, a[href], input:not([type="checkbox"], [type="radio"], [type="hidden"]), .setting-switch, select, textarea, label:has(> input:is([type="checkbox"]:not(.setting-switch), [type="radio"]))',
      ) ?? []),
    ].filter((node) => node.checkVisibility() && !node.closest(".sr-only"));
    const name = (node: Element) =>
      node.id || node.textContent?.trim().slice(0, 30) || node.getAttribute("aria-label") || node.tagName;
    // The phone tab bar along the bottom is the floor; the shell header is display: contents there.
    const tabs = document.querySelector(".app-phone-navigation");
    const bar = tabs?.checkVisibility() ? tabs.getBoundingClientRect().top : innerHeight;
    const unreachable = controls.filter((node) => {
      node.scrollIntoView({ behavior: "instant", block: "center", inline: "nearest" });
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
      // The drawn track keeps a switch's proportions; only the tap target around it grows to 44px.
      tracks: [
        ...new Set(
          controls
            .filter((node) => node.matches(".setting-switch"))
            .map((node) => {
              const track = getComputedStyle(node, "::before");
              return `${Math.round(Number.parseFloat(track.width))}x${Math.round(Number.parseFloat(track.height))}`;
            }),
        ),
      ],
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
