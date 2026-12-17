import type { Browser } from "@e2e-dev/web";
import { expect, type JsonValue } from "e2e";
import {
  documentComments,
  documentText,
  richDocumentsId,
  richDocumentsRoom,
  searchableDocumentsId,
  searchableDocumentsPage,
  searchableDocumentsRoom,
  searchableDocumentText,
  sparseDocumentsId,
  sparseDocumentsRoom,
} from "../fixtures/deal-documents-spatial.ts";
import { populatedDealId, populatedDealRoom } from "../fixtures/spatial-records.ts";
import { isPhone, settled, spatialTest, stubJson } from "./spatial.ts";

const test = spatialTest();
type App = { open(path: string): Promise<void>; baseUrl?: string | undefined };
const options = { tags: ["regression", "spatial"], requires: ["browser"], retries: 0 } as const;

// The owner's rule for a deal's Documents (2026-12-05, #2158): on a computer the page never scrolls, whatever is
// filed or open. Files scroll above the drop zone, offer rounds scroll beside them, and a file's text splits evenly
// between its pages and its comments inside one screen-tall view.
const documentsPath = (id: string) => `/deals?deal=${id}&tab=documents&mode=live`;
const analysisPath = (id: string) => `/deals?deal=${id}&tab=analysis&mode=live`;
const states = [
  ["sparse", sparseDocumentsId, sparseDocumentsRoom],
  ["populated", populatedDealId, populatedDealRoom],
  ["rich", richDocumentsId, richDocumentsRoom],
] as const;
const searchablePath = `/deals?deal=${searchableDocumentsId}&tab=documents&mode=live`;
const computerSizes = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];

for (const [state, id, room] of states)
  test(
    `B3 Deal Documents fills a computer screen without scrolling when ${state}`,
    options,
    async ({ app, browser }) => {
      if (await isPhone(browser)) return;
      await stubDocuments(app, browser, id, room);
      for (const viewport of computerSizes) {
        await browser.setViewport(viewport);
        await app.open(documentsPath(id));
        await expect(browser.locator("#workspace-documents .deal-document-list li").first()).toBeVisible();
        await expect(browser.locator("#workspace-documents .deal-file-drop")).toBeVisible();
        await expect(browser.locator("#workspace-documents .offer-rounds")).toHaveCount(0);
        await settled(browser);
        const list = await documentsFit(browser);
        const report = `${state} ${viewport.width}x${viewport.height}`;
        expectDocumentsFit(list, `${report} list: ${JSON.stringify(list)}`);
        expect(list.firstRecord, report).toBeLessThanOrEqual(viewport.width >= 1280 ? 200 : 220);
        // Filed files precede the drop zone, which stays in view at the foot of the full-width pane.
        expect(list.dropBelowFiles, report).toBe(true);
        if (state !== "rich") continue;

        // A long upload queue scrolls inside its tray; the drop zone stays in view.
        await dropRefusedFiles(browser, 8);
        await expect(browser.locator("#workspace-documents .deal-upload-queue li")).toHaveCount(8);
        await settled(browser);
        const queued = await documentsFit(browser);
        expectDocumentsFit(queued, `${report} queue: ${JSON.stringify(queued)}`);
        expect(queued.upload, `${report} queue`).toEqual({ overlap: [], hit: true });
        expect(queued.dropBelowFiles, `${report} queue`).toBe(true);
        expect(queued.queueScrolls, `${report} queue`).toBe(true);
        await browser
          .locator("#workspace-documents .deal-upload-queue")
          .getByRole("button", { name: "Clear finished" })
          .click();

        await browser.locator("#workspace-documents [data-open-document-text]").first().click();
        await expect(browser.locator(".deal-document-text[open] .clause-page-surface")).toBeVisible();
        await settled(browser);
        const text = await documentsFit(browser);
        expectDocumentsFit(text, `${report} text: ${JSON.stringify(text)}`);
        expect(text.viewer, report).toMatchObject({ scrolls: false, inside: true, pageScrolls: true, contained: true });
        // The pages and the comments share the view evenly.
        expect(Math.abs((text.viewer?.split ?? 0) - 0.5), report).toBeLessThanOrEqual(0.05);
        await browser.keyboard.press("Escape");
        await expect(browser.locator(".deal-document-text[open]")).toHaveCount(0);

        // Deal Analysis hosts offer rounds full-width in its own tab.
        await browser.locator("#tab-analysis").click();
        await expect(browser.locator("#workspace-analysis .offer-rounds")).toBeVisible();
        await settled(browser);
        const analysis = await documentsFit(browser, "workspace-analysis");
        expectDocumentsFit(analysis, `${report} analysis: ${JSON.stringify(analysis)}`);
        expect(analysis.offersShare, report).toBeGreaterThanOrEqual(0.9);
        await browser.locator("#workspace-analysis .offer-try-btn").first().click();
        await expect(browser.locator("#workspace-analysis .offer-counter-modeler")).toBeVisible();
        await settled(browser);
        const trying = await documentsFit(browser, "workspace-analysis");
        expectDocumentsFit(trying, `${report} trying: ${JSON.stringify(trying)}`);
        // Opening the working copy brings it into the rounds' pane.
        expect(trying.modelerInView, report).toBe(true);
      }
    },
  );

test(
  "B3 Deal Documents keeps searchable files and their quoted lines inside the screen",
  options,
  async ({ app, browser }) => {
    await stubSearchable(app, browser);
    const phone = await isPhone(browser);
    const sizes = phone
      ? [
          { width: 390, height: 844 },
          { width: 320, height: 568 },
        ]
      : computerSizes;
    for (const viewport of sizes) {
      await browser.setViewport(viewport);
      await app.open(searchablePath);
      const report = `${viewport.width}x${viewport.height}`;
      await expect(browser.locator("#workspace-documents .deal-documents .deal-document-list li")).toHaveCount(18);
      await browser.locator("#workspace-documents .deal-documents .deal-document-list li button").first().click();
      await expect(browser.locator("#workspace-documents .document-text-viewer [data-text-line]")).toHaveCount(60);
      await settled(browser);
      const fit = await documentsFit(browser);
      if (phone) expect(fit.sideways, `${report}: ${JSON.stringify(fit)}`).toBeLessThanOrEqual(0);
      else expectDocumentsFit(fit, `${report}: ${JSON.stringify(fit)}`);
    }
  },
);

test("B3 Deal Documents reads top to bottom on a phone and a small touch screen", options, async ({ app, browser }) => {
  if (!(await isPhone(browser))) return;
  await stubDocuments(app, browser, richDocumentsId, richDocumentsRoom);
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 320, height: 568 },
    { width: 700, height: 900 },
    { width: 740, height: 390 },
    { width: 844, height: 390 },
  ]) {
    await browser.setViewport(viewport);
    await app.open(documentsPath(richDocumentsId));
    await expect(browser.locator("#workspace-documents .deal-document-list li").first()).toBeVisible();
    await expect(browser.locator("#workspace-documents .deal-file-drop")).toBeVisible();
    await expect(browser.locator("#workspace-documents .offer-rounds")).toHaveCount(0);
    await expectTouch(browser);
    await settled(browser);
    const phone = await documentsPhone(browser);
    const report = `${viewport.width}x${viewport.height}: ${JSON.stringify(phone)}`;
    expect(phone.sideways, report).toBeLessThanOrEqual(0);
    expect(phone.clipped, report).toEqual([]);
    expect(phone.small, report).toEqual([]);
    // The drop zone scrolls clear of the pinned bars, even on a turned phone.
    expect(phone.uploadReachable, report).toBe(true);
    // A queued file's controls are full touch targets.
    await dropRefusedFiles(browser, 2);
    await expect(browser.locator("#workspace-documents .deal-upload-queue li")).toHaveCount(2);
    await settled(browser);
    const queued = await documentsPhone(browser);
    expect(queued.small, `${report} queue: ${JSON.stringify(queued)}`).toEqual([]);
    expect(queued.sideways, `${report} queue`).toBeLessThanOrEqual(0);
    expect(queued.clipped, `${report} queue`).toEqual([]);
    await browser
      .locator("#workspace-documents .deal-upload-queue")
      .getByRole("button", { name: "Clear finished" })
      .click();
    await browser.locator("#workspace-documents [data-open-document-text]").first().click();
    await expect(browser.locator(".deal-document-text[open] .clause-page-surface")).toBeVisible();
    await expect(browser.locator(".deal-document-text[open] .clause-quote-open")).toBeVisible();
    await expectTouch(browser);
    const text = await documentsPhone(browser);
    expect(text.sideways, `${report} text`).toBeLessThanOrEqual(0);
    expect(text.clipped, `${report} text`).toEqual([]);
    expect(text.small, `${report} text`).toEqual([]);
    expect(text.closeInView, `${report} text`).toBe(true);
    await browser.keyboard.press("Escape");
    await expect(browser.locator(".deal-document-text[open]")).toHaveCount(0);
  }
});

for (const [theme, assist] of [
  ["dark", "off"],
  ["light", "off"],
  ["dark", "on"],
  ["light", "on"],
] as const)
  test(
    `B3 Deal Documents holds WCAG AA contrast in ${theme} with Color Assist ${assist}`,
    options,
    async ({ app, browser }) => {
      await stubDocuments(app, browser, richDocumentsId, richDocumentsRoom);
      if (!(await isPhone(browser))) await browser.setViewport({ width: 1440, height: 900 });
      await app.open(documentsPath(richDocumentsId));
      await expect(browser.locator("#workspace-documents .deal-document-list li").first()).toBeVisible();
      await expect(browser.locator("#workspace-documents .deal-file-drop")).toBeVisible();
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      await settled(browser);
      const filed = await documentsContrast(browser, "workspace-documents");
      await browser.locator("#workspace-documents [data-open-document-text]").first().click();
      await expect(browser.locator(".deal-document-text[open] .clause-page-surface")).toBeVisible();
      await settled(browser);
      const text = await documentsContrast(browser, "workspace-documents");
      await browser.keyboard.press("Escape");
      await expect(browser.locator(".deal-document-text[open]")).toHaveCount(0);
      await app.open(analysisPath(richDocumentsId));
      await expect(browser.locator("#workspace-analysis .offer-rounds")).toBeVisible();
      await browser.evaluate(
        ([theme, assist]) => {
          document.documentElement.dataset.theme = theme;
          document.documentElement.dataset.colorAssist = assist;
          return null;
        },
        [theme, assist] as const,
      );
      await browser.locator("#workspace-analysis .offer-try-btn").first().click();
      await expect(browser.locator("#workspace-analysis .offer-counter-modeler input").first()).toBeVisible();
      await settled(browser);
      const analysis = await documentsContrast(browser, "workspace-analysis");
      for (const [state, { text: words, marks }] of Object.entries({ filed, text, analysis })) {
        expect(words, `text under 4.5:1 in the ${state}`).toEqual([]);
        expect(marks, `fields, buttons, pills, marks and fold cues under 3:1 in the ${state}`).toEqual([]);
      }
      expect([...filed.measured, ...analysis.measured], "the open controls were measured").toEqual(
        expect.arrayContaining([
          "Open text edge",
          "drop zone edge",
          "type edge",
          "pill edge",
          "changed term mark",
          "chosen round mark",
          "counter field edge",
          "focus ring",
        ]),
      );
      expect(analysis.measured, "the unstated term's placeholder was measured").toEqual(
        expect.arrayContaining(["Not stated placeholder"]),
      );
      expect(text.measured, "the text view's controls were measured").toEqual(
        expect.arrayContaining(["Go to page edge", "viewer field edge", "Open clause edge"]),
      );
    },
  );

/** A JSON-RPC reply to one App tool call, as the App Worker's /mcp answers it. */
async function stubDocuments(app: App, browser: Browser, id: string, room: JsonValue) {
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    if (call.params?.name !== "get-deal-room" || call.params.arguments?.deal !== id) return route.fallback();
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(room) }] } },
    });
  });
  await stubJson(app, browser, new RegExp(`/api/engine/deals/${id}/tours(\\?.*)?$`), { tours: [], past_tours: [] });
  await browser.route(new RegExp(`/api/engine/deals/${id}/documents/([^/]+)/(text|comments)`), (route) => {
    const [, document = "", kind] = route.request.url.match(/documents\/([^/]+)\/(text|comments)/) ?? [];
    return route.fulfill({ json: kind === "text" ? documentText(document) : documentComments(id, document) });
  });
  // The Worker marks the page when tours come from the Engine; the fixture server serves the page unmarked.
  await browser.addInitScript(() => {
    const mark = () => document.documentElement?.setAttribute("data-deal-tours-from-engine", "");
    mark();
    new MutationObserver(mark).observe(document, { childList: true });
  });
}

/** A deal room without the Engine's marks, with its searchable files and their retained text. */
async function stubSearchable(app: App, browser: Browser) {
  const id = searchableDocumentsId;
  await browser.route(/\/mcp$/, async (route) => {
    const call = JSON.parse(route.request.postData ?? "{}");
    const args = call.params?.arguments ?? {};
    const name = call.params?.name;
    const result =
      name === "get-deal-room" && args.deal === id
        ? searchableDocumentsRoom
        : name === "list-deal-documents" && args.deal_id === id
          ? searchableDocumentsPage
          : name === "read-deal-document-text" && args.deal_id === id
            ? searchableDocumentText(id, args.attachment_id)
            : undefined;
    if (!result) return route.fallback();
    await route.fulfill({
      json: { jsonrpc: "2.0", id: call.id, result: { content: [{ type: "text", text: JSON.stringify(result) }] } },
    });
  });
  await stubJson(app, browser, new RegExp(`/api/engine/deals/${id}/tours(\\?.*)?$`), { tours: [], past_tours: [] });
}

/**
 * The runner cannot emulate a touch screen, so the page's own touch-screen rules are switched on in place: every
 * pointer and hover query in its stylesheets now reads as a coarse pointer without hover. Run after each load, since
 * opening a file's text can load more rules.
 */
async function expectTouch(browser: Browser) {
  const touch = await browser.evaluate(() => {
    const walk = (list: CSSRuleList) => {
      for (const rule of list) {
        if (rule instanceof CSSMediaRule)
          rule.media.mediaText = rule.media.mediaText
            .replace(/\((?:any-)?pointer:\s*coarse\)|\((?:any-)?hover:\s*none\)/g, "(min-width: 0px)")
            .replace(/\((?:any-)?pointer:\s*fine\)|\((?:any-)?hover:\s*hover\)/g, "(max-width: 0px)");
        if (rule instanceof CSSGroupingRule) walk(rule.cssRules);
        if (rule instanceof CSSImportRule && rule.styleSheet) walk(rule.styleSheet.cssRules);
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        walk(sheet.cssRules);
      } catch {
        // Cross-origin font sheets refuse cssRules.
      }
    }
    return getComputedStyle(document.documentElement).getPropertyValue("--touch").trim();
  });
  // The shared control height now reads as a touch screen's, as it does on a real one.
  expect(touch, "touch-screen rules apply").toBe("44px");
}

/** Files the queue refuses before any request, so the tray fills without touching the engine. */
function dropRefusedFiles(browser: Browser, count: number) {
  return browser.evaluate((count) => {
    const files = new DataTransfer();
    for (let index = 1; index <= count; index++)
      files.items.add(new File(["synthetic"], `Example note ${index}.txt`, { type: "text/plain" }));
    const pane = document.getElementById("workspace-documents");
    for (const type of ["dragenter", "dragover", "drop"])
      pane?.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: files }));
    return null;
  }, count);
}

type DocumentsFit = Awaited<ReturnType<typeof documentsFit>>;
function documentsFit(browser: Browser, rootId = "workspace-documents") {
  return browser.evaluate((id) => {
    const slot = document.getElementById("appMainSlot");
    const root = document.getElementById(id);
    const surface = root?.getBoundingClientRect();
    const files = root?.querySelector('[data-detail-read="filed-documents"]');
    const offers = root?.querySelector("#dealOfferRounds:not(:empty)");
    const searchable = root?.querySelector(":scope > .deal-documents");
    const form = root?.querySelector(".deal-document-upload");
    const formBox = form?.getBoundingClientRect();
    const fields = [...(form?.children ?? [])].filter((node) => node.checkVisibility() && node.clientHeight > 0);
    const dropZone = root?.querySelector(".deal-file-drop");
    const drop = dropZone?.getBoundingClientRect();
    const queueList = root?.querySelector(".deal-upload-queue ul");
    const modeler = root?.querySelector(".offer-counter-modeler")?.getBoundingClientRect();
    const offersBox = offers?.getBoundingClientRect();
    const dialog = document.querySelector(".deal-document-text[open]");
    const pane = (selector: string) => dialog?.querySelector(selector);
    const page = pane(".clause-page-surface");
    const comments = pane(".clause-comments-pane");
    const textPane = pane(".clause-text-pane")?.getBoundingClientRect();
    const dialogBox = dialog?.getBoundingClientRect();
    const contain = (node: Element | null | undefined) =>
      !node || getComputedStyle(node).overscrollBehaviorY === "contain";
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      sideways: document.documentElement.scrollWidth - innerWidth,
      region: slot ? slot.scrollHeight - slot.clientHeight : 0,
      surfaceBottom: surface ? surface.bottom - innerHeight : Number.POSITIVE_INFINITY,
      firstRecord: root?.querySelector(".deal-document-list li")?.getBoundingClientRect().top ?? 0,
      spill: Math.max(
        0,
        ...[files, offers, searchable].map((node) =>
          node && surface ? node.getBoundingClientRect().bottom - surface.bottom : 0,
        ),
      ),
      contained: [files, offers, searchable].every(contain),
      // Every part of the upload line stays inside its column, clear of the rounds, and the drop zone takes its own clicks.
      upload: {
        overlap: fields
          .filter((node) => {
            const box = node.getBoundingClientRect();
            return (
              !formBox ||
              box.left < formBox.left - 1 ||
              box.right > formBox.right + 1 ||
              Boolean(
                offersBox && box.right > offersBox.left && box.bottom > offersBox.top && box.top < offersBox.bottom,
              )
            );
          })
          .map((node) => node.textContent?.trim().slice(0, 40)),
        hit: Boolean(drop && dropZone?.contains(document.elementFromPoint(drop.left + 8, drop.top + drop.height / 2))),
      },
      queueScrolls: Boolean(queueList && queueList.scrollHeight > queueList.clientHeight),
      dropBelowFiles: Boolean(
        drop && files && drop.top >= files.getBoundingClientRect().bottom - 1 && drop.bottom <= innerHeight,
      ),
      offersShare: offersBox && surface ? offersBox.width / surface.width : 0,
      modelerInView: Boolean(
        modeler && offersBox && modeler.top >= offersBox.top - 1 && modeler.top < offersBox.bottom - 40,
      ),
      viewer: dialog
        ? {
            scrolls: dialog.scrollHeight > dialog.clientHeight + 1,
            inside: Boolean(dialogBox && dialogBox.top >= 0 && dialogBox.bottom <= innerHeight),
            pageScrolls: Boolean(page && page.scrollHeight > page.clientHeight),
            contained: contain(page) && contain(comments),
            split: textPane && dialogBox ? textPane.width / dialogBox.width : 0,
          }
        : null,
      clipped: [...(root?.querySelectorAll("button, h2, label, .offer-status-pill") ?? [])]
        .filter((node) => node.checkVisibility() && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
    };
  }, rootId);
}
function expectDocumentsFit(fit: DocumentsFit, report: string) {
  expect(fit.page, report).toBeLessThanOrEqual(0);
  expect(fit.sideways, report).toBeLessThanOrEqual(0);
  expect(fit.region, report).toBeLessThanOrEqual(0);
  expect(fit.surfaceBottom, report).toBeLessThanOrEqual(0);
  expect(fit.spill, report).toBeLessThanOrEqual(1);
  expect(fit.contained, report).toBe(true);
  expect(fit.clipped, report).toEqual([]);
}

function documentsPhone(browser: Browser) {
  return browser.evaluate(() => {
    const dialog = document.querySelector(".deal-document-text[open]");
    const root = dialog ?? document.getElementById("workspace-documents");
    const visible = (node: Element) => node.checkVisibility();
    const floor = Math.max(
      0,
      ...[document.getElementById("appTopbar"), document.querySelector("#recordPanel > .workspace-header")]
        .filter((bar) => bar && ["sticky", "fixed"].includes(getComputedStyle(bar).position))
        .map((bar) => bar?.getBoundingClientRect().bottom ?? 0),
    );
    const upload = document.querySelector("#workspace-documents .deal-file-drop");
    upload?.scrollIntoView({ block: "center" });
    const uploadBox = upload?.getBoundingClientRect();
    const drop = document.querySelector("#workspace-documents .deal-file-drop");
    const bottoms = [...document.querySelectorAll(".app-layout-bottom, nav[aria-label]")]
      .filter((node) => getComputedStyle(node).position === "fixed")
      .map((node) => node.getBoundingClientRect().top);
    const hit = uploadBox && document.elementFromPoint(uploadBox.left + 4, uploadBox.top + uploadBox.height / 2);
    const close = dialog?.querySelector("header button")?.getBoundingClientRect();
    const tabs = dialog
      ? []
      : [
          ...(document.getElementById("tab-documents")?.closest('[role="tablist"]')?.querySelectorAll('[role="tab"]') ??
            []),
        ];
    return {
      sideways: document.documentElement.scrollWidth - innerWidth,
      uploadReachable: Boolean(
        dialog ||
          (uploadBox &&
            drop &&
            uploadBox.top >= floor - 1 &&
            bottoms.every((top) => uploadBox.bottom <= top + 1) &&
            hit &&
            upload?.contains(hit)),
      ),
      closeInView: Boolean(close && close.top >= 0 && close.bottom <= innerHeight),
      clipped: [...(root?.querySelectorAll("button, h2, label, .offer-status-pill") ?? [])]
        // Text kept only for screen readers is a 1px box, not a clipped label.
        .filter((node) => visible(node) && node.clientWidth > 1 && node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent?.trim()),
      small: [...(root?.querySelectorAll("button, a, input:not(.sr-only), select, textarea, summary") ?? []), ...tabs]
        .filter((node) => {
          const box = node.getBoundingClientRect();
          return visible(node) && (box.height < 44 || box.width < 44);
        })
        .map((node) => {
          const box = node.getBoundingClientRect();
          return `${node.textContent?.trim().slice(0, 40) || node.getAttribute("aria-label")} ${box.width.toFixed(0)}x${box.height.toFixed(0)}`;
        }),
    };
  });
}

/** Text against what is behind it; fields, buttons, pills, the changed and chosen marks and fold cues against their pane. */
function documentsContrast(browser: Browser, rootId = "workspace-documents") {
  return browser.evaluate((id) => {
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
    const dialog = document.querySelector(".deal-document-text[open]");
    const root = dialog ?? document.getElementById(id);
    const text = [...(root?.querySelectorAll("*") ?? [])]
      .filter(
        (node) =>
          node.checkVisibility() &&
          !node.closest(".sr-only, [aria-hidden='true'], :disabled") &&
          [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim()),
      )
      .map((node) => ({ node, value: ratio(channels(getComputedStyle(node).color), backdrop(node)) }))
      .filter(({ value }) => value < 4.5)
      .map(({ node, value }) => `${node.textContent?.trim().slice(0, 40)} ${value.toFixed(2)}`);
    const edge = (node: Element, color: string) => ratio(channels(color), backdrop(node.parentElement));
    const shadow = (node: Element) => getComputedStyle(node).boxShadow.match(/^(rgb|oklab|color)[^)]*\)/)?.[0] ?? "";
    const pick = (selector: string) =>
      [...(root?.querySelectorAll(selector) ?? [])].filter((node) => node.checkVisibility());
    // A control's visible boundary is its edge when one is painted, else its fill; a control with neither has none.
    const boundary = (node: Element) => {
      const style = getComputedStyle(node);
      if (Number.parseFloat(style.borderTopWidth) > 0 && (channels(style.borderTopColor)[3] ?? 0) > 0)
        return style.borderTopColor;
      return (channels(style.backgroundColor)[3] ?? 0) > 0 ? style.backgroundColor : null;
    };
    const named = (name: string, selector: string) =>
      pick(selector).flatMap((node) => {
        const color = boundary(node);
        return color ? [[name, edge(node, color)] as const] : [];
      });
    // A pane's fold is a top hairline; the rounds' sideways fold is an end hairline.
    const foldColor = (cue: CSSStyleDeclaration) =>
      Number.parseFloat(cue.borderTopWidth) > 0 ? cue.borderTopColor : cue.borderRightColor;
    const fold = (selector: string) =>
      pick(selector).map(
        (pane) =>
          [
            `${pane.className || pane.id} fold cue`,
            edge(pane.firstElementChild ?? pane, foldColor(getComputedStyle(pane, "::after"))),
          ] as const,
      );
    const marks: (readonly [string, number])[] = [
      ...pick(".btn:not(:disabled), .clause-btn:not(:disabled), .clause-quote-open").flatMap((button) => {
        const color = boundary(button);
        const name = button.matches(".clause-quote-open") ? "Open clause" : button.textContent?.trim();
        return color ? [[`${name} edge`, edge(button, color)] as const] : [];
      }),
      ...named("drop zone edge", ".deal-file-drop"),
      ...named("type edge", ".deal-document-upload select"),
      ...named("pill edge", ".offer-status-pill, .offer-change-badge"),
      ...named("counter field edge", ".offer-counter-field input"),
      ...named("viewer field edge", ".clause-page-controls input, .clause-field input, .clause-field textarea"),
      ...pick('.offer-term-row[data-term-changed="true"]').map(
        (row) => ["changed term mark", ratio(channels(shadow(row)), backdrop(row))] as const,
      ),
      ...pick('.offer-round-column[data-selected="true"]').map(
        (column) => ["chosen round mark", ratio(channels(shadow(column)), backdrop(column))] as const,
      ),
      ...fold(
        dialog
          ? ".clause-page-surface, .clause-comments-pane"
          : '[data-detail-read="filed-documents"], #dealOfferRounds, .offer-rounds-scroll',
      ),
      [
        "focus ring",
        edge(
          root?.firstElementChild ?? document.body,
          getComputedStyle(document.documentElement).getPropertyValue("--focus-ring"),
        ),
      ] as const,
    ];
    // A shown placeholder, such as an unstated term's "Not stated", is text against its field.
    const placeholders = pick("input[placeholder]:placeholder-shown, textarea[placeholder]:placeholder-shown").map(
      (field) =>
        [
          `${field.getAttribute("placeholder")} placeholder`,
          ratio(channels(getComputedStyle(field, "::placeholder").color), backdrop(field)),
        ] as const,
    );
    return {
      text: [
        ...new Set([
          ...text,
          ...placeholders.filter(([, value]) => value < 4.5).map(([name, value]) => `${name} ${value.toFixed(2)}`),
        ]),
      ],
      marks: marks.filter(([, value]) => value < 3).map(([name, value]) => `${name} ${value.toFixed(2)}`),
      measured: [...new Set([...marks, ...placeholders].map(([name]) => name))],
    };
  }, rootId);
}
