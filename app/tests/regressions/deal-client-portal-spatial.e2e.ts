import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import {
  clientCopyPreview,
  fullPortalId,
  fullPortalRoom,
  fullRequests,
  fullSharing,
  fullThread,
  fullTours,
  fullWebsiteDraft,
  sparsePortalId,
  sparsePortalRoom,
  sparseRequests,
  sparseSharing,
  sparseThread,
  sparseTours,
} from "../fixtures/deal-client-portal-spatial.ts";
import { isPhone, settled, spatialTest, stubJson } from "./spatial.ts";

const test = spatialTest();
const spec = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 };
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
type Portal = {
  id: string;
  room: JsonValue;
  reads: { sharing: JsonValue; thread: JsonValue; requests: JsonValue; tours: JsonValue } | null;
  ready: string;
};

const full: Portal = {
  id: fullPortalId,
  room: fullPortalRoom,
  reads: { sharing: fullSharing, thread: fullThread, requests: fullRequests, tours: fullTours },
  ready: "Demo message 14",
};
const sparse: Portal = {
  id: sparsePortalId,
  room: sparsePortalRoom,
  reads: { sharing: sparseSharing, thread: sparseThread, requests: sparseRequests, tours: sparseTours },
  ready: "No client messages yet.",
};
// Every portal read fails, so each section shows its own error line.
const unavailable: Portal = { ...full, reads: null, ready: "Couldn’t load client messages" };
const states = { sparse, full, unavailable };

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

async function stubPortal(app: App, browser: Browser, { id, room, reads }: Portal) {
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    if (call.params?.name !== "get-deal-room" || call.params.arguments?.deal !== id) return route.fallback();
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(room) }] } },
    });
  });
  await stubJson(app, browser, new RegExp(`/api/engine/deals/${id}/tours(\\?.*)?$`), { tours: [], past_tours: [] });
  const base = `/api/engine/deals/${id}/client-portal`;
  // Saves fail, so a partner's action shows its error line in place.
  await browser.route(new RegExp(`${base}/.+`), (route) =>
    route.request.method === "GET" && reads
      ? route.fallback()
      : route.fulfill({ status: 500, json: { error: "unavailable" } }),
  );
  if (!reads) return;
  await stubJson(app, browser, `${base}/sharing/state`, reads.sharing);
  await stubJson(app, browser, `${base}/messages/thread`, reads.thread);
  await stubJson(app, browser, `${base}/requests/list`, reads.requests);
  await stubJson(app, browser, `${base}/tours/list`, reads.tours);
  await stubJson(app, browser, `${base}/websites/2`, fullWebsiteDraft);
  await browser.route(new RegExp(`/api/engine/deals/${id}/playbook-snapshots$`), (route) =>
    route.fulfill({ json: clientCopyPreview }),
  );
}

async function openPortal(app: App, browser: Browser, portal: Portal) {
  await app.open(`/deals?deal=${portal.id}&tab=client-portal&mode=live`);
  await expect(browser.locator("#workspace-client-portal deal-client-portal-messages")).toContainText(portal.ready);
  if (portal.reads === full.reads)
    await expect(browser.locator("#workspace-client-portal partner-portal-tours article").first()).toBeVisible();
  await settled(browser);
  // Scroll-state queries, which draw each pane's fold, catch up with the last section's layout a frame later.
  await browser.evaluate(
    () => new Promise<null>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))),
  );
}

/** Opens the confirmation, disclosures, client copy preview and two failed saves, as a partner sees them. */
async function openEverything(browser: Browser) {
  const tab = "#workspace-client-portal";
  await browser.locator(`${tab} [data-stop]`).first().click();
  await expect(browser.locator(`${tab} [data-confirm-stop]`)).toBeVisible();
  await browser.evaluate(() => {
    for (const details of document.querySelectorAll<HTMLDetailsElement>("#workspace-client-portal details"))
      details.open = true;
    return null;
  });
  await browser.locator(`${tab} [data-enroll] button`).first().click();
  await expect(browser.locator(`${tab} deal-client-portal-sharing [role="status"]`)).toContainText("Try again");
  await browser.locator(`${tab} [data-prepare]`).click();
  await expect(browser.locator(`${tab} #deal-client-copy pre`)).toContainText("Demo client copy line 40");
  await browser.locator(`${tab} [data-client-message] textarea`).fill("Demo reply");
  await browser.locator(`${tab} [data-client-message] button`).click();
  await expect(browser.locator(`${tab} deal-client-portal-messages [role="status"]`)).toContainText("Try again");
  await settled(browser);
}

type Fit = Awaited<ReturnType<typeof portalFit>>;
function portalFit(browser: Browser) {
  return browser.evaluate(() => {
    const slot = document.getElementById("appMainSlot");
    const root = document.getElementById("workspace-client-portal");
    const surface = root?.getBoundingClientRect();
    const panes = [...(root?.querySelectorAll(".deal-client-portal-pane") ?? [])];
    const [left, right] = panes.map((pane) => pane.getBoundingClientRect());
    const bar = root?.querySelector("deal-client-portal-access");
    const line = bar?.querySelector(".deal-client-portal-line");
    const fresh = document.querySelector("#panelBody > .deal-freshness")?.getBoundingClientRect();
    const box = slot?.getBoundingClientRect();
    const style = slot && getComputedStyle(slot);
    const inner = box && style ? box.left + Number.parseFloat(style.paddingLeft) : 0;
    const outer = box && style ? box.left + slot.clientWidth - Number.parseFloat(style.paddingRight) : 0;
    const centre = (node: Element) => {
      const own = node.getBoundingClientRect();
      return Math.round((own.top + own.bottom) / 2);
    };
    const barControls = [...(bar?.querySelectorAll("h2, button, p") ?? [])].filter((node) => node.checkVisibility());
    const folds = [...panes, ...(line ? [line] : [])].map((node) => getComputedStyle(node, "::after"));
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : Number.POSITIVE_INFINITY,
      surfaceBottom: surface ? surface.bottom - innerHeight : Number.POSITIVE_INFINITY,
      gutter: surface
        ? Math.max(Math.abs(surface.left - inner), Math.abs(outer - surface.right))
        : Number.POSITIVE_INFINITY,
      surfaceEdge: root ? getComputedStyle(root).borderTopWidth : null,
      panes: panes.length,
      // The panes share one top under the bar and meet at a hairline seam; each takes a fair half.
      seam: left && right ? Math.abs(left.right - right.left) : Number.POSITIVE_INFINITY,
      seamEdge: panes[1] ? getComputedStyle(panes[1]).borderInlineStartWidth : null,
      sameTop: Boolean(left && right && Math.abs(left.top - right.top) <= 1),
      // The site line leads the publishing pane, one inset below its top.
      siteGap: left
        ? (root?.querySelector(".deal-client-portal-preview")?.getBoundingClientRect().top ?? left.top) - left.top
        : 0,
      share: left && surface ? left.width / surface.width : 0,
      spill: Math.max(0, ...panes.map((pane) => (surface ? pane.getBoundingClientRect().bottom - surface.bottom : 0))),
      contained: panes.every((pane) => {
        const own = getComputedStyle(pane);
        return own.overflowY === "auto" && own.overscrollBehaviorY === "contain";
      }),
      scrolls: panes.map((pane) => pane.scrollHeight > pane.clientHeight + 1),
      // A solid hairline fold shows on each pane holding more below; nothing paints a gradient.
      foldShown: panes.map((pane) => getComputedStyle(pane, "::after").display !== "none"),
      foldSolid: folds.every((fold) => fold.backgroundImage === "none"),
      // One row: every piece of the bar shares its centre line.
      barSpread: barControls.length ? Math.max(...barControls.map(centre)) - Math.min(...barControls.map(centre)) : 0,
      barControls: barControls.length,
      freshClear: Boolean(!fresh || !line || line.getBoundingClientRect().right <= fresh.left + 1),
      freshCentred: Boolean(!fresh || !bar || Math.abs(centre(bar) - (fresh.top + fresh.bottom) / 2) <= 2),
      clipped: [...(root?.querySelectorAll("button, h2, h3, legend, label, summary") ?? [])]
        .filter(
          (node) =>
            node.checkVisibility() &&
            !node.closest(".deal-client-portal-line") &&
            node.clientWidth > 1 &&
            node.scrollWidth > node.clientWidth + 1,
        )
        .map((node) => node.textContent?.trim()),
    };
  });
}
function expectFits(fit: Fit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(0);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
  expect(fit.gutter, report).toBeLessThanOrEqual(1);
  expect(fit.surfaceEdge, report).toBe("1px");
  expect(fit.panes, report).toBe(2);
  expect(fit.seam, report).toBeLessThanOrEqual(1);
  expect(fit.seamEdge, report).toBe("1px");
  expect(fit.sameTop, report).toBe(true);
  expect(fit.siteGap, report).toBeLessThanOrEqual(13);
  expect(fit.share, report).toBeGreaterThanOrEqual(0.45);
  expect(fit.share, report).toBeLessThanOrEqual(0.55);
  expect(fit.spill, report).toBeLessThanOrEqual(0);
  expect(fit.contained, report).toBe(true);
  expect(fit.foldShown, report).toEqual(fit.scrolls);
  expect(fit.foldSolid, report).toBe(true);
  expect(fit.barControls, report).toBeGreaterThan(0);
  expect(fit.barSpread, report).toBeLessThanOrEqual(2);
  expect(fit.freshClear, report).toBe(true);
  expect(fit.freshCentred, report).toBe(true);
  expect(fit.clipped, report).toEqual([]);
}

for (const [state, portal] of Object.entries(states))
  test(`B3 Client portal fills a computer screen without scrolling when ${state}`, spec, async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubPortal(app, browser, portal);
    for (const viewport of computerSizes) {
      await browser.setViewport(viewport);
      await openPortal(app, browser, portal);
      const fit = await portalFit(browser);
      const report = `${state} ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`;
      expectFits(fit, report);
      // A full portal outgrows both panes, so each scrolls inside while the page holds still.
      if (state === "full") expect(fit.scrolls, report).toEqual([true, true]);
    }
  });

test(
  "B3 Client portal keeps every partner control and open state inside a computer screen",
  spec,
  async ({ app, browser }) => {
    if (await isPhone(browser)) return;
    await stubPortal(app, browser, full);
    for (const viewport of computerSizes.slice(0, 2)) {
      await browser.setViewport(viewport);
      await openPortal(app, browser, full);
      const missing = await browser.evaluate(() =>
        [
          "[data-copy-client-link]",
          "[data-view-as]",
          "[data-open-client-website]",
          "[data-website-matches]",
          "[data-unenroll]",
          "[data-enroll] button",
          "[data-share-kind]",
          "[data-share-property] button",
          "[data-stop]",
          "[data-create] button",
          "[data-review] button",
          "[data-plan] button",
          "[data-client-message] button",
          "[data-prepare]",
        ].filter((selector) => !document.querySelector(`#workspace-client-portal ${selector}`)?.checkVisibility()),
      );
      expect(missing, "every partner control is on the tab").toEqual([]);
      await openEverything(browser);
      const fit = await portalFit(browser);
      expectFits(fit, `open ${viewport.width}x${viewport.height}: ${JSON.stringify(fit)}`);
    }
  },
);

test("B3 Client portal reads a prepared client copy inside the client's pane", spec, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubPortal(app, browser, full);
  for (const viewport of computerSizes) {
    await browser.setViewport(viewport);
    await openPortal(app, browser, full);
    await browser.locator("#workspace-client-portal [data-prepare]").click();
    await expect(browser.locator("#workspace-client-portal #deal-client-copy pre")).toContainText(
      "Demo client copy line 40",
    );
    await settled(browser);
    const report = `${viewport.width}x${viewport.height}`;
    const fit = await portalFit(browser);
    expectFits(fit, `prepared ${report}: ${JSON.stringify(fit)}`);
    const copy = await browser.evaluate(async () => {
      const root = document.getElementById("workspace-client-portal");
      const pane = root?.querySelectorAll<HTMLElement>(".deal-client-portal-pane")[1];
      const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const fold = () => (pane ? getComputedStyle(pane, "::after").display !== "none" : false);
      // Every box on the tab that scrolls by itself; only the two panes may.
      const scrollers = [...(root?.querySelectorAll("*") ?? [])]
        .filter((node) => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight)
        .map((node) => node.id || node.className || node.tagName.toLowerCase());
      if (!pane)
        return { scrollers, inPane: false, foldAtTop: false, foldAtBottom: true, lastLine: false, approve: false };
      pane.scrollTop = 0;
      await frames();
      const foldAtTop = fold();
      pane.scrollTop = pane.scrollHeight;
      await frames();
      const frame = pane.getBoundingClientRect();
      const inside = (node: Element | null | undefined) => {
        const box = node?.getBoundingClientRect();
        return Boolean(box && box.height > 0 && box.top >= frame.top - 0.5 && box.bottom <= frame.bottom + 0.5);
      };
      const pre = pane.querySelector("#deal-client-copy pre");
      const approve = pane.querySelector("[data-approve]");
      const box = approve?.getBoundingClientRect();
      const hit = box && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return {
        scrollers,
        inPane: Boolean(pane.querySelector("#deal-client-copy pre")),
        foldAtTop,
        foldAtBottom: fold(),
        // The preview outgrows the pane, so its final line shows at the pane's foot.
        lastLine: Boolean(
          pre &&
            pre.getBoundingClientRect().bottom <= frame.bottom + 0.5 &&
            pre.getBoundingClientRect().bottom - Number.parseFloat(getComputedStyle(pre).lineHeight) >= frame.top,
        ),
        approve: inside(approve) && Boolean(hit && approve?.contains(hit)),
      };
    });
    expect(copy.scrollers, `${report}: ${JSON.stringify(copy)}`).toEqual([
      "deal-client-portal-pane",
      "deal-client-portal-pane",
    ]);
    expect(copy, report).toEqual({
      scrollers: copy.scrollers,
      inPane: true,
      foldAtTop: true,
      foldAtBottom: false,
      lastLine: true,
      approve: true,
    });
  }
});

test("B3 Client portal styles stay on their own tab", spec, async ({ app, browser }) => {
  if (await isPhone(browser)) return;
  await stubPortal(app, browser, full);
  await openPortal(app, browser, full);
  const leaks = await browser.evaluate(() => {
    const sheet = [...document.styleSheets].find((own) => own.href?.includes("deal-client-portal"));
    if (!sheet) return ["no deal-client-portal stylesheet"];
    const own =
      /#workspace-client-portal|\.deal-client-portal|deal-client-portal-[a-z-]+|#deal-client-copy|#dealPortalWebsiteSkill/;
    // A selector list split at its top-level commas only.
    const topLevel = (list: string) => {
      const parts = [""];
      let depth = 0;
      for (const character of list) {
        depth += character === "(" ? 1 : character === ")" ? -1 : 0;
        if (character === "," && depth === 0) parts.push("");
        else parts[parts.length - 1] += character;
      }
      return parts;
    };
    const selectors: string[] = [];
    const walk = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSStyleRule) selectors.push(...topLevel(rule.selectorText));
        else if (rule instanceof CSSGroupingRule) walk(rule.cssRules);
      }
    };
    walk(sheet.cssRules);
    return selectors.map((selector) => selector.trim()).filter((selector) => !own.test(selector));
  });
  expect(leaks, "every rule names the Client portal tab or its own parts").toEqual([]);
  // Leaving the tab hands the deal page back to each sibling tab's own layout, as if the portal never opened.
  for (const sibling of ["overview", "documents"]) {
    await app.open(`/deals?deal=${full.id}&tab=${sibling}&mode=live`);
    await expect(browser.locator(`#workspace-${sibling}`)).toBeVisible();
    await settled(browser);
    const direct = await shellStyles(browser, sibling);
    await openPortal(app, browser, full);
    await browser.locator(`#tab-${sibling}`).click();
    await expect(browser.locator(`#workspace-${sibling}`)).toBeVisible();
    await settled(browser);
    expect(await shellStyles(browser, sibling), `${sibling} after the Client portal tab`).toEqual(direct);
  }
});

/** The deal page's frame and the open tab's box, which a leaked portal rule would change. */
function shellStyles(browser: Browser, tab: string) {
  return browser.evaluate((tab) => {
    const frame = [".app-layout-main", "#recordPanel", "#panelBody", `#workspace-${tab}`, ".deal-freshness"];
    return frame.map((selector) => {
      const node = document.querySelector(selector);
      if (!node) return `${selector} missing`;
      const style = getComputedStyle(node);
      const box = node.getBoundingClientRect();
      return [selector, style.display, style.position, style.padding, style.border, box.width, box.height].join(" ");
    });
  }, tab);
}

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(
    `B3 Client portal holds WCAG AA contrast in ${theme} with Color Assist ${assist}`,
    spec,
    async ({ app, browser }) => {
      const phone = await isPhone(browser);
      const paint = () =>
        browser.evaluate(
          ([theme, assist]) => {
            document.documentElement.dataset.theme = theme;
            document.documentElement.dataset.colorAssist = assist;
            return null;
          },
          [theme, assist] as const,
        );
      if (!phone) await browser.setViewport({ width: 1024, height: 768 });
      await stubPortal(app, browser, full);
      await openPortal(app, browser, full);
      await paint();
      await settled(browser);
      const closed = await portalContrast(browser);
      const rings = await focusRings(browser);
      await openEverything(browser);
      const opened = await portalContrast(browser);
      for (const [state, result] of Object.entries({ closed, opened })) {
        expect(result.text, `text under 4.5:1 when ${state}`).toEqual([]);
        expect(result.placeholders, `placeholders under 4.5:1 when ${state}`).toEqual([]);
        expect(result.edges, `fields, toggles and buttons without a 3:1 painted edge when ${state}`).toEqual([]);
      }
      expect(opened.measured, "the open controls were measured").toEqual(
        expect.arrayContaining(["input", "select", "textarea", "checkbox", "button", "primary button", "placeholder"]),
      );
      expect(opened.measuredText, "the error lines were measured").toEqual(
        expect.arrayContaining([
          "Couldn’t save that. Try again.",
          "Couldn’t send. Your message is still here. Try again.",
        ]),
      );
      expect(rings.failures, "focus rings missing, faint, clipped or covered").toEqual([]);
      expect(rings.visited, "keyboard focus reached the tab's controls").toBeGreaterThanOrEqual(20);

      // A portal whose every read fails shows each section's error line at the same contrast.
      await stubPortal(app, browser, unavailable);
      await openPortal(app, browser, unavailable);
      await paint();
      await settled(browser);
      const failed = await portalContrast(browser);
      expect(failed.text, "error text under 4.5:1").toEqual([]);
      expect(failed.measuredText).toEqual(
        expect.arrayContaining([
          "Couldn’t load the client portal. Refresh the deal to try again.",
          "Document requests unavailable.",
        ]),
      );
    },
  );

test("B3 Client portal reads top to bottom on a phone and a small touch screen", spec, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubPortal(app, browser, full);
  for (const viewport of touchSizes) {
    await browser.setViewport(viewport);
    await openPortal(app, browser, full);
    await openEverything(browser);
    const switched = await activateCoarsePointer(browser);
    await settled(browser);
    const phone = await portalPhone(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(phone)}`;
    expect(switched, `coarse-pointer rules switched on at ${report}`).toBeGreaterThan(0);
    expect(phone.sideways, report).toBeLessThanOrEqual(0);
    expect(phone.paneSideways, report).toEqual([]);
    expect(phone.clipped, report).toEqual([]);
    expect(phone.unreachable, report).toEqual([]);
    expect(phone.measured, `touch targets were measured at ${report}`).toBeGreaterThanOrEqual(30);
    expect(phone.small, report).toEqual([]);
  }
});

/**
 * Switches on the page's own coarse-pointer rules, as a touch screen would, by rewriting each pointer and hover
 * condition in place; the width conditions around them still apply. Returns how many coarse rules it switched on.
 */
function activateCoarsePointer(browser: Browser) {
  return browser.evaluate(() => {
    let switched = 0;
    const rewrite = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule) {
          const before = rule.media.mediaText;
          const after = before
            .replace(/\((?:any-)?pointer:\s*coarse\)|\((?:any-)?hover:\s*none\)/g, "(min-width: 0px)")
            .replace(/\((?:any-)?pointer:\s*fine\)|\((?:any-)?hover:\s*hover\)/g, "(max-width: 0px)");
          if (after !== before) {
            rule.media.mediaText = after;
            if (/coarse/.test(before)) switched += 1;
          }
        }
        if (rule instanceof CSSGroupingRule) rewrite(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        rewrite(sheet.cssRules);
      } catch {
        // Cross-origin font sheets refuse cssRules.
      }
    }
    return switched;
  });
}

function portalPhone(browser: Browser) {
  return browser.evaluate(() => {
    const root = document.getElementById("workspace-client-portal");
    const visible = (node: Element) => node.checkVisibility() && node.getBoundingClientRect().width > 1;
    const name = (node: Element) =>
      `${node.tagName.toLowerCase()} ${(node.textContent?.trim() || node.getAttribute("name") || "").slice(0, 40)}`;
    // Every control and every link that is not part of a line of text.
    const controls = [
      ...(root?.querySelectorAll("button, select, input:not([type='hidden']), textarea, summary, a") ?? []),
    ].filter((node) => visible(node) && !(node.matches("a") && node.closest("p")));
    const unreachable = controls.filter((node) => {
      node.scrollIntoView({ block: "center", inline: "nearest" });
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return !hit || !(node === hit || node.contains(hit) || hit.contains(node));
    });
    const sections = [...(root?.querySelectorAll(".deal-client-portal-pane, .deal-client-portal-pane section") ?? [])];
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      paneSideways: sections
        .filter((node) => visible(node) && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.className || node.getAttribute("aria-label")),
      clipped: [...(root?.querySelectorAll("button, h2, h3, legend, label, summary") ?? [])]
        .filter(
          (node) =>
            visible(node) && !node.closest(".deal-client-portal-line") && node.scrollWidth > node.clientWidth + 1,
        )
        .map(name),
      unreachable: unreachable.map(name),
      measured: controls.length,
      small: controls
        .map((node) => ({ node, box: node.getBoundingClientRect() }))
        .filter(({ box }) => box.width < 44 || box.height < 44)
        .map(({ node, box }) => `${name(node)} ${Math.round(box.width)}x${Math.round(box.height)}`),
    };
  });
}

/**
 * Text against what is behind it at 4.5:1, placeholders against their field, and every field, toggle and bordered
 * button's painted edge against the pane at 3:1.
 */
function portalContrast(browser: Browser) {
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
    const root = document.getElementById("workspace-client-portal");
    const shown = (node: Element) => node.checkVisibility() && !node.closest(".sr-only, [aria-hidden='true']");
    const texts = [...(root?.querySelectorAll("*") ?? [])].filter(
      (node) =>
        shown(node) &&
        !node.closest(":disabled") &&
        [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
    );
    const text = texts
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const fields = [
      ...(root?.querySelectorAll("input:not([type='hidden']), select, textarea, .btn:not(.btn-quiet)") ?? []),
    ].filter((node) => shown(node) && !node.matches(":disabled"));
    const kind = (node: Element) =>
      node.matches("input[type='checkbox']")
        ? "checkbox"
        : node.matches(".btn-primary")
          ? "primary button"
          : node.matches(".btn")
            ? "button"
            : node.tagName.toLowerCase();
    const label = (node: Element) => (node.textContent?.trim() || node.getAttribute("name") || "").slice(0, 30);
    const edges = fields
      .map((node) => {
        const style = getComputedStyle(node);
        const weakest = Math.min(
          ...["top", "right", "bottom", "left"].map((side) =>
            Number.parseFloat(style.getPropertyValue(`border-${side}-width`)) > 0 &&
            style.getPropertyValue(`border-${side}-style`) !== "none"
              ? ratio(channels(style.getPropertyValue(`border-${side}-color`)), backdrop(node.parentElement))
              : 0,
          ),
        );
        return { node, weakest };
      })
      .filter(({ weakest }) => weakest < 3)
      .map(({ node, weakest }) => `${kind(node)} "${label(node)}" ${weakest.toFixed(2)}`);
    const typed = fields.filter((node) => node.matches("input:not([type='checkbox'], [type='date']), textarea"));
    const placeholders = typed
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node, "::placeholder").color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.getAttribute("name")} ${value.toFixed(2)}`);
    return {
      text: [...new Set(text)],
      placeholders,
      edges,
      measured: [...new Set([...fields.map(kind), ...(typed.length ? ["placeholder"] : [])])],
      measuredText: [...new Set(texts.map((node) => node.textContent?.trim() ?? ""))],
    };
  });
}

/**
 * Tabs through the tab's controls from the bar's heading and checks each focus ring: shown for the keyboard, drawn,
 * 3:1 against the fill beside it, never a chosen state's outline, inside every scrolling ancestor and not under a
 * sticky heading.
 */
async function focusRings(browser: Browser) {
  // The selected tab is where a keyboard user starts; Tab then walks into the panel.
  await browser.evaluate(() => {
    document.getElementById("tab-client-portal")?.focus();
    return null;
  });
  const failures: string[] = [];
  const seen = new Set<string>();
  for (let step = 0; step < 60; step += 1) {
    await browser.keyboard.press("Tab");
    const ring = await browser.evaluate(() => {
      const node = document.activeElement;
      const root = document.getElementById("workspace-client-portal");
      if (!node || !root?.contains(node)) return null;
      const channels = (color: string) => {
        const probe = document.createElement("canvas").getContext("2d");
        if (!probe) return [0, 0, 0, 0];
        probe.fillStyle = "#000";
        probe.fillStyle = color;
        probe.clearRect(0, 0, 1, 1);
        probe.fillRect(0, 0, 1, 1);
        return [...probe.getImageData(0, 0, 1, 1).data].map((value, index) => (index === 3 ? value / 255 : value));
      };
      const backdrop = (from: Element | null): number[] => {
        for (let at = from; at; at = at.parentElement) {
          const own = channels(getComputedStyle(at).backgroundColor);
          if ((own[3] ?? 0) >= 1) return own;
        }
        return channels(getComputedStyle(document.body).backgroundColor);
      };
      const luminance = (rgb: number[]) => {
        const [r, g, b] = rgb.slice(0, 3).map((value) => {
          const c = value / 255;
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
      };
      const style = getComputedStyle(node);
      const width = Number.parseFloat(style.outlineWidth);
      const reach = width + Math.max(0, Number.parseFloat(style.outlineOffset));
      const box = node.getBoundingClientRect();
      const [high = 0, low = 0] = [
        luminance(channels(style.outlineColor)),
        luminance(backdrop(node.parentElement)),
      ].sort((a, b) => b - a);
      const clippedBy: string[] = [];
      for (let at = node.parentElement; at && at !== document.body; at = at.parentElement) {
        const own = getComputedStyle(at);
        if (own.overflowX === "visible" && own.overflowY === "visible") continue;
        const edge = at.getBoundingClientRect();
        if (
          box.left - reach < edge.left - 0.5 ||
          box.right + reach > edge.right + 0.5 ||
          box.top - reach < edge.top - 0.5 ||
          box.bottom + reach > edge.bottom + 0.5
        )
          clippedBy.push(at.id || at.className || at.tagName.toLowerCase());
      }
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return {
        name: `${node.tagName.toLowerCase()} ${(node.textContent?.trim() || node.getAttribute("name") || "").slice(0, 30)}`,
        // A date field focuses a part inside it, so the field itself only matches :focus-within.
        visible: node.matches(":focus-visible") || node.matches("input[type='date']:focus-within"),
        drawn: style.outlineStyle !== "none" && width >= 2,
        ratio: (high + 0.05) / (low + 0.05),
        pressedOutline: node.matches('[aria-pressed="true"]') && style.boxShadow === "none",
        clippedBy,
        covered: !hit || !(node === hit || node.contains(hit) || hit.contains(node)),
      };
    });
    if (!ring) continue;
    seen.add(ring.name);
    const problems = [
      ring.visible ? null : "not :focus-visible",
      ring.drawn ? null : "no ring",
      ring.ratio >= 3 ? null : `ring ${ring.ratio.toFixed(2)}`,
      ring.pressedOutline ? "chosen state has no inset edge" : null,
      ring.clippedBy.length ? `clipped by ${ring.clippedBy.join(", ")}` : null,
      ring.covered ? "covered" : null,
    ].filter(Boolean);
    if (problems.length) failures.push(`${ring.name}: ${problems.join("; ")}`);
  }
  return { failures: [...new Set(failures)], visited: seen.size };
}
