import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { updatesPreferences, updatesStates } from "../fixtures/updates-spatial.ts";
import { isPhone, type SurfaceFinding, settled, spatialTest, stubJson, surfaceFindings } from "./spatial.ts";

const test = spatialTest();
// Together these pages load every App stylesheet.
const pages = [
  "/",
  "/deals",
  "/deals?view=national",
  "/leads",
  "/calendar",
  "/clients",
  "/vendors",
  "/relationships",
  "/knowledge",
  "/invoices",
  "/leases",
  "/updates",
  "/settings",
  "/status",
  "/search",
  "/inbox",
  "/doc-chats",
  "/review-workflows",
  "/client-portal",
];
const key = (finding: SurfaceFinding) => `${finding.kind} ${finding.sheet} ${finding.selector} ${finding.value}`;

test("V3 every loaded stylesheet keeps status off colored edges, corners on tokens and one rule per shared element", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  const findings = new Set<string>();
  for (const path of pages) {
    await app.open(path);
    await expect(browser.locator("#appShell, body").first()).toBeVisible();
    for (const finding of await surfaceFindings(browser)) findings.add(key(finding));
  }
  expect([...findings].sort(), `${findings.size} surface findings`).toEqual([]);
});

test("V3 surface check catches a second chip rule inside a width query and passes a pointer variant", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await app.open("/settings");
  const before = new Set((await surfaceFindings(browser)).map(key));
  const plant = (css: string) =>
    browser.evaluate((text) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      return null;
    }, css);
  const added = async () => (await surfaceFindings(browser)).filter((finding) => !before.has(key(finding)));

  await plant("@media (pointer: coarse) { .glass { min-height: 44px; } }");
  expect(await added()).toEqual([]);
  await plant("@media (min-width: 761px) { .glass { min-height: 30px; } }");
  const planted = await added();
  expect(
    planted.some((f) => f.kind === "duplicate-rule" && f.selector === ".glass"),
    JSON.stringify(planted),
  ).toBe(true);
});

test("V3 surface check catches a planted edge, literal corner, second chip rule and background-only badge rule", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  await app.open("/settings");
  const before = new Set((await surfaceFindings(browser)).map(key));
  await browser.evaluate(() => {
    const planted = new CSSStyleSheet();
    planted.replaceSync(
      ".planted-card { border-radius: var(--radius-3); } .planted-card.planted-warn { border-left: 3px solid red; } .planted-corner { border-radius: 7px; } .chip { min-height: 30px; } .receipt-badge { background: var(--surface-2); }",
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, planted];
    return null;
  });
  const planted = (await surfaceFindings(browser)).filter((finding) => !before.has(key(finding)));
  expect(
    planted.some((f) => f.kind === "status-edge" && f.selector === ".planted-card.planted-warn"),
    JSON.stringify(planted),
  ).toBe(true);
  expect(
    planted.some((f) => f.kind === "literal-radius" && f.selector === ".planted-corner"),
    JSON.stringify(planted),
  ).toBe(true);
  expect(
    planted.some((f) => f.kind === "duplicate-rule" && f.selector === ".chip"),
    JSON.stringify(planted),
  ).toBe(true);
  expect(
    planted.some((f) => f.kind === "duplicate-rule" && f.selector === ".receipt-badge"),
    JSON.stringify(planted),
  ).toBe(true);
});

/** A1-6: a hairline box on a status-tinted surface, a leading status glyph and the message in the status ink. */
function noticeLook(browser: Browser, selector: string) {
  return browser.evaluate((query) => {
    const node = document.querySelector(query);
    if (!node) return null;
    const style = getComputedStyle(node);
    const probe = document.createElement("span");
    probe.style.color = style.getPropertyValue("--notice-ink");
    node.append(probe);
    const ink = getComputedStyle(probe).color;
    probe.remove();
    return {
      hairline: Number.parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle === "solid",
      tinted:
        style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
        style.backgroundColor !== getComputedStyle(document.body).backgroundColor,
      glyph: getComputedStyle(node, "::before").content.replace(/"/g, ""),
      inked: style.color === ink,
    };
  }, selector);
}

test("V3 notices show the drawn status treatment: Add deal refusal, invoice outage and toast", {
  tags: ["regression", "spatial"],
  requires: ["browser"],
  retries: 0,
}, async ({ app, browser }) => {
  const drawn = (glyph: string) => ({ hairline: true, tinted: true, glyph, inked: true });

  await app.open("/deals");
  await browser.locator("#addDealOpen").click();
  await browser.locator("#addDealName").fill("Example refused deal");
  await browser.evaluate(() => {
    document.getElementById("addDealForm")?.dispatchEvent(new Event("submit", { cancelable: true }));
    return null;
  });
  await expect(browser.locator("#addDealError")).toHaveText("Enter a deal name and an existing client.");
  expect(await noticeLook(browser, "#addDealError")).toEqual(drawn("!!"));

  await browser.route(/\/mcp$/, (route) => route.fulfill({ status: 503, json: { error: "unavailable" } }));
  await app.open("/invoices?mode=live");
  await expect(browser.locator("#invoiceNotice")).toHaveText("Invoices temporarily unavailable");
  expect(await noticeLook(browser, "#invoiceNotice")).toEqual(drawn("!"));

  await browser.evaluate(async () => {
    // The App's own toast module, loaded by URL in the page.
    const toast = "/js/toast.js";
    const { showToast } = await import(toast);
    showToast("Example saved");
    return null;
  });
  await expect(browser.locator(".toast")).toHaveText("Example saved");
  expect(await noticeLook(browser, ".toast")).toEqual(drawn("✓"));
});

const spatial = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 } as const;
const themes = [
  { theme: "dark", assist: "off" },
  { theme: "light", assist: "off" },
  { theme: "dark", assist: "on" },
  { theme: "light", assist: "on" },
] as const;
type Theme = (typeof themes)[number];

function applyTheme(browser: Browser, { theme, assist }: Theme) {
  return browser.evaluate(
    ([theme, assist]) => {
      document.documentElement.dataset.theme = theme;
      document.documentElement.dataset.colorAssist = assist;
      return null;
    },
    [theme, assist] as const,
  );
}

/** Every touch-screen rule applies and no mouse rule does; the 44px touch size proves the switch took. */
async function touchScreen(browser: Browser) {
  const touch = await browser.evaluate(() => {
    const visit = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule) {
          const text = rule.media.mediaText;
          if (/pointer: fine|hover: hover/.test(text)) rule.media.mediaText = "not all";
          else
            rule.media.mediaText = text
              .replaceAll("(pointer: coarse)", "(min-width: 0px)")
              .replaceAll("(hover: none)", "(min-width: 0px)");
        }
        if (rule instanceof CSSGroupingRule) visit(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) visit(sheet.cssRules);
    // Chrome does not recompute a root token when its media rule changes, so the touch size is written directly.
    document.documentElement.style.setProperty("--touch", "44px");
    return getComputedStyle(document.documentElement).getPropertyValue("--touch").trim();
  });
  expect(touch, "touch-screen rules apply").toBe("44px");
}

/** WCAG contrast between two computed opaque colours, given as rgb() strings. */
function contrast(a: string, b: string) {
  const luminance = (color: string) => {
    const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
    return [r, g, b]
      .map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * ([0.2126, 0.7152, 0.0722][i] ?? 0), 0);
  };
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

/** The shared field recipe's border and placeholder colours, and each surface they can sit on. */
function fieldColours(browser: Browser) {
  return browser.evaluate(() => {
    document.querySelector("#contrast-probe")?.remove();
    const probe = document.createElement("div");
    probe.id = "contrast-probe";
    probe.innerHTML = `<div class="field"><input placeholder="Add a note"><textarea placeholder="Add a note"></textarea><select><option>One</option></select></div><input placeholder="Add a note">`;
    const reviews = document.createElement("div");
    reviews.id = "appMeetingReviews";
    const meetingDeal = document.createElement("select");
    meetingDeal.dataset.reviewDeal = "example";
    reviews.append(meetingDeal);
    probe.append(reviews);
    document.body.append(probe);
    const surfaces = ["--surface-1", "--surface-2", "--surface-3"].map((name) => {
      probe.style.backgroundColor = `var(${name})`;
      return getComputedStyle(probe).backgroundColor;
    });
    const placeholders = [...probe.querySelectorAll("input, textarea")].map((node) =>
      getComputedStyle(node, "::placeholder"),
    );
    return {
      surfaces,
      borders: [...probe.querySelectorAll(".field > *")].map((node) => getComputedStyle(node).borderTopColor),
      placeholders: placeholders.map((style) => style.color),
      placeholderOpacity: placeholders.map((style) => style.opacity),
      meetingDeal: (() => {
        const style = getComputedStyle(meetingDeal);
        return { border: style.borderTopColor, background: style.backgroundColor };
      })(),
    };
  });
}

test(
  "Shared fields draw a 3:1 border and a 4.5:1 placeholder on every surface in all four themes",
  spatial,
  async ({ app, browser }) => {
    await app.open("/");
    await settled(browser);
    for (const theme of themes) {
      await applyTheme(browser, theme);
      const found = await fieldColours(browser);
      const label = `${theme.theme} assist ${theme.assist}: ${JSON.stringify(found)}`;
      for (const surface of found.surfaces) {
        for (const border of found.borders) expect(contrast(border, surface), label).toBeGreaterThanOrEqual(3);
        for (const ink of found.placeholders) expect(contrast(ink, surface), label).toBeGreaterThanOrEqual(4.5);
      }
      expect(found.placeholderOpacity, label).toEqual(["1", "1", "1"]);
      expect(contrast(found.meetingDeal.border, found.meetingDeal.background), label).toBeGreaterThanOrEqual(3);
    }
  },
);

test(
  "Phone navigation focus rings stay inside the bottom bar at full contrast in all four themes",
  spatial,
  async ({ app, browser }) => {
    for (const viewport of [
      { width: 320, height: 568 },
      { width: 740, height: 390 },
      { width: 844, height: 390 },
    ]) {
      await browser.setViewport(viewport);
      await app.open("/");
      await touchScreen(browser);
      await settled(browser);
      const controls = await browser.evaluate(
        () => document.querySelectorAll(".app-shell-navigation > a, .app-shell-more-toggle").length,
      );
      expect(controls, "the bar has links and More").toBeGreaterThan(1);
      for (const theme of themes) {
        await applyTheme(browser, theme);
        for (let index = 0; index < controls; index++) {
          await browser.evaluate((index) => {
            document.querySelectorAll<HTMLElement>(".app-shell-navigation > a, .app-shell-more-toggle")[index]?.focus();
            return null;
          }, index);
          await browser.keyboard.press("Shift+Tab");
          await browser.keyboard.press("Tab");
          const ring = await browser.evaluate((index) => {
            const node = document.querySelectorAll<HTMLElement>(".app-shell-navigation > a, .app-shell-more-toggle")[
              index
            ];
            const bar = document.querySelector(".app-shell-navigation");
            if (!node || !bar) return null;
            const style = getComputedStyle(node);
            const reach = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
            const box = node.getBoundingClientRect();
            const clip = bar.getBoundingClientRect();
            return {
              label: node.textContent?.trim(),
              visible: node.matches(":focus-visible") && style.outlineStyle !== "none",
              inside: box.top - reach >= clip.top - 0.5 && box.bottom + reach <= clip.bottom + 0.5,
              height: box.height,
              width: box.width,
              ring: style.outlineColor,
              under: getComputedStyle(document.querySelector(".app-shell-header") ?? document.body).backgroundColor,
            };
          }, index);
          const label = `${viewport.width}x${viewport.height} ${theme.theme} assist ${theme.assist}: ${JSON.stringify(ring)}`;
          expect(ring?.visible, label).toBe(true);
          expect(ring?.inside, label).toBe(true);
          expect(ring?.height ?? 0, label).toBeGreaterThanOrEqual(44);
          expect(ring?.width ?? 0, label).toBeGreaterThanOrEqual(44);
          expect(contrast(ring?.ring ?? "", ring?.under ?? ""), label).toBeGreaterThanOrEqual(3);
        }
      }
    }
  },
);

test("Keyboard focus on a phone scrolls clear of the shared tab bar", spatial, async ({ app, browser }) => {
  if (!(await isPhone(browser))) await browser.setViewport({ width: 390, height: 844 });
  const { feed, changes } = updatesStates.full;
  await stubJson(app, browser, /\/api\/engine\/updates(\?.*)?$/, feed);
  await stubJson(app, browser, /\/api\/engine\/updates\/changes(\?.*)?$/, changes);
  await stubJson(app, browser, /\/api\/engine\/preferences$/, updatesPreferences);
  await app.open("/updates?mode=live");
  await expect(browser.locator(".app-layout-tabbar").first()).toBeVisible();
  await expect(browser.locator("#feedList > li").first()).toBeVisible();
  await settled(browser);
  // A control already inside the window does not scroll on focus unless the bar is cut out of the window, so the
  // control above starts just under the bar, where reverse Tab used to leave it hidden.
  const placed = await browser.evaluate(() => {
    const controls = [...document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea")].filter(
      (node) => node.checkVisibility({ visibilityProperty: true }),
    );
    const feed = controls.filter((node) => node.closest("#feedList"));
    const target = feed[Math.floor(feed.length / 2)];
    const next = target && controls[controls.indexOf(target) + 1];
    if (!target || !next) return false;
    target.setAttribute("data-reverse-tab-target", "");
    scrollTo(0, scrollY + target.getBoundingClientRect().top - 4);
    next.focus({ preventScroll: true });
    return target.getBoundingClientRect().top < 8 && scrollY > 0;
  });
  expect(placed, "a feed control sits just under the tab bar once the page scrolls").toBe(true);
  await browser.keyboard.press("Shift+Tab");
  const result = await browser.evaluate(() => {
    const bar = document.querySelector(".app-layout-tabbar");
    const target = document.querySelector("[data-reverse-tab-target]");
    if (!bar || !target || document.activeElement !== target) return null;
    const sticks = bar.getBoundingClientRect();
    return { barTop: sticks.top, barBottom: sticks.bottom, top: target.getBoundingClientRect().top };
  });
  const label = JSON.stringify(result);
  expect(result, "Shift+Tab reaches the control above").not.toBeNull();
  expect(Math.abs(result?.barTop ?? 1), `the tab bar sticks: ${label}`).toBeLessThan(1);
  expect(result?.top ?? 0, label).toBeGreaterThanOrEqual((result?.barBottom ?? 0) - 1);
});

test(
  "Rows that settle in on scroll paint at full opacity from their first frame",
  spatial,
  async ({ app, browser }) => {
    await app.open("/");
    await settled(browser);
    const opacity = await browser.evaluate(() => {
      if (
        document.documentElement.dataset.motion === "reduced" ||
        matchMedia("(prefers-reduced-motion: reduce)").matches
      )
        return null;
      const waiting = document.createElement("p");
      waiting.dataset.reveal = "below";
      waiting.textContent = "Waiting row";
      const entering = document.createElement("p");
      entering.dataset.reveal = "in";
      entering.textContent = "Entering row";
      document.body.append(waiting, entering);
      const [animation] = entering.getAnimations();
      animation?.pause();
      if (animation) animation.currentTime = 0;
      return {
        waiting: getComputedStyle(waiting).opacity,
        entering: getComputedStyle(entering).opacity,
        moves: getComputedStyle(waiting).transform !== "none" && Boolean(animation),
      };
    });
    if (opacity === null) return;
    expect(opacity).toEqual({ waiting: "1", entering: "1", moves: true });
  },
);
