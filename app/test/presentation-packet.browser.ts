import assert from "node:assert/strict";
import { test } from "node:test";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { renderTourPacket } from "../../engine/deals/presentation/packet/render.ts";
import { renderTourPacketHtml } from "../../engine/deals/presentation/packet/template.ts";
import { chromium } from "./browser-harness.mjs";
import {
  buildMultiPageUnavailableRouteFixture,
  buildRichTourPacketFixture,
} from "./fixtures/presentation-packet/fixtures.ts";

async function inspectPdfWithPdfjs(bytes: Uint8Array) {
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    useWasm: false,
    useSystemFonts: false,
    disableFontFace: true,
    useWorkerFetch: false,
    disableWorkerRendering: true,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const pages: { pageNumber: number; width: number; height: number; text: string }[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      pages.push({
        pageNumber,
        width: Math.round(viewport.width),
        height: Math.round(viewport.height),
        text,
      });
    }
    const rawLatin1 = Buffer.from(bytes).toString("latin1");
    return { numPages: doc.numPages, pages, fullText: pages.map((p) => p.text).join("\n"), rawLatin1 };
  } finally {
    await task.destroy();
  }
}

async function printWithHermeticPlaywright(html: string) {
  const browser = await chromium.launch();
  const blockedExternalUrls: string[] = [];
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith("data:") || url === "about:blank") {
        return route.continue();
      }
      blockedExternalUrls.push(url);
      return route.abort("blockedbyclient");
    });
    await page.setContent(html, { waitUntil: "load" });
    const inspection = await page.evaluate(async () => {
      await document.fonts.ready;
      const loadedFonts = [...document.fonts].map((font) => ({
        family: font.family,
        status: font.status,
        weight: font.weight,
      }));
      const images = [...document.querySelectorAll("img")].map((img) => ({
        alt: img.alt,
        complete: img.complete,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        srcPrefix: img.src.slice(0, 22),
      }));
      const pages = [...document.querySelectorAll<HTMLElement>(".packet-page")].map((sheet, index) => ({
        index: index + 1,
        kind: sheet.dataset.pageKind ?? "",
        clientHeight: sheet.clientHeight,
        scrollHeight: sheet.scrollHeight,
        clientWidth: sheet.clientWidth,
        scrollWidth: sheet.scrollWidth,
      }));
      return { loadedFonts, images, pages };
    });
    const pdfBytes = new Uint8Array(
      await page.pdf({
        format: "Letter",
        preferCSSPageSize: true,
        printBackground: true,
        displayHeaderFooter: false,
        margin: { top: "0", right: "0", bottom: "0", left: "0" },
      }),
    );
    return { pdfBytes, blockedExternalUrls, inspection };
  } finally {
    await browser.close();
  }
}

test("hermetic Playwright renders Letter tour packet with pinned Inter font, verified images, zero external loads, and exact pagination", async () => {
  const projection = await buildRichTourPacketFixture();
  const { pageCount } = renderTourPacketHtml(projection);

  let capturedInspection: Awaited<ReturnType<typeof printWithHermeticPlaywright>>["inspection"] | undefined;
  let blockedUrls: string[] = [];

  const rendered = await renderTourPacket(projection, async ({ html: doc }) => {
    const result = await printWithHermeticPlaywright(doc);
    capturedInspection = result.inspection;
    blockedUrls = result.blockedExternalUrls;
    return result.pdfBytes;
  });

  assert.equal(blockedUrls.length, 0, `unexpected external requests: ${blockedUrls.join(", ")}`);
  assert.ok(capturedInspection);
  assert.equal(capturedInspection.pages.length, pageCount);
  assert.equal(rendered.pageCount, pageCount);

  assert.ok(
    capturedInspection.loadedFonts.some((font) => font.family.includes("Inter") && font.status === "loaded"),
    "pinned Inter font must load",
  );
  assert.ok(capturedInspection.images.length >= 3, "logo, photo, floor plan must render");
  for (const image of capturedInspection.images) {
    assert.equal(image.complete, true, `image ${image.alt} incomplete`);
    assert.ok(image.naturalWidth > 0, `image ${image.alt} has 0 width`);
    assert.match(image.srcPrefix, /^data:image\//);
  }
  for (const sheet of capturedInspection.pages) {
    assert.ok(
      sheet.scrollHeight <= sheet.clientHeight + 2,
      `page ${sheet.index} overflows vertically (${sheet.scrollHeight} > ${sheet.clientHeight})`,
    );
    assert.ok(
      sheet.scrollWidth <= sheet.clientWidth + 2,
      `page ${sheet.index} overflows horizontally (${sheet.scrollWidth} > ${sheet.clientWidth})`,
    );
  }

  const parsed = await inspectPdfWithPdfjs(rendered.pdfBytes);
  assert.equal(parsed.numPages, pageCount);
  for (const page of parsed.pages) {
    assert.equal(page.width, 612, `page ${page.pageNumber} must be US Letter width`);
    assert.equal(page.height, 792, `page ${page.pageNumber} must be US Letter height`);
    assert.match(page.text, new RegExp(`Page ${page.pageNumber} of ${pageCount}`));
  }
  assert.match(
    parsed.rawLatin1,
    /\/(?:BaseFont|FontName)\s*\/[A-Z]{6}\+Inter/,
    "rendered PDF font dictionary must embed subsetted Inter font",
  );
  assert.match(parsed.fullText, /Example Practice Advisors/);
  assert.match(parsed.fullText, /Tour Day at a Glance/);
  assert.match(parsed.fullText, /12 min driving/);
  assert.match(parsed.fullText, /Travel time unavailable/);
  assert.match(parsed.fullText, /100 Example Medical Pavilion/);
  assert.match(parsed.fullText, /200 Sample Care Plaza/);
  assert.match(parsed.fullText, /Photo unavailable/);
  assert.match(parsed.fullText, /Tour Notes/);
  assert.match(parsed.fullText, /Floor Plan/);
  assert.match(parsed.fullText, /Sources differ/);
});

test("multi-page schedule and unavailable route fallback paginate cleanly without overflow", async () => {
  const projection = await buildMultiPageUnavailableRouteFixture();
  const rendered = await renderTourPacket(projection, async ({ html }) => {
    const { pdfBytes, blockedExternalUrls, inspection } = await printWithHermeticPlaywright(html);
    assert.equal(blockedExternalUrls.length, 0);
    for (const sheet of inspection.pages) {
      assert.ok(
        sheet.scrollHeight <= sheet.clientHeight + 2,
        `multi-page sheet ${sheet.index} overflows vertically (${sheet.scrollHeight} > ${sheet.clientHeight})`,
      );
    }
    return pdfBytes;
  });

  assert.ok(rendered.pageCount >= 11, `expected >= 11 pages, got ${rendered.pageCount}`);
  const parsed = await inspectPdfWithPdfjs(rendered.pdfBytes);
  assert.equal(parsed.numPages, rendered.pageCount);
  assert.match(parsed.fullText, /Tour Day at a Glance \(continued\)/);
  assert.match(parsed.fullText, /Road route unavailable/);
  assert.match(parsed.fullText, /Map unavailable/);
});

test("many-sources tour packet paginates citations across continuation pages without clipping attribution or disclosure", async () => {
  const base = await buildRichTourPacketFixture();
  const manySources = Array.from(
    { length: 48 },
    (_, index) => `Example Survey Report ${String(index + 1).padStart(2, "0")} · Apr 15, 2030 · Page ${index + 1}`,
  );
  const projection = { ...base, sources: manySources };

  let capturedInspection: Awaited<ReturnType<typeof printWithHermeticPlaywright>>["inspection"] | undefined;
  const rendered = await renderTourPacket(projection, async ({ html }) => {
    const result = await printWithHermeticPlaywright(html);
    assert.equal(result.blockedExternalUrls.length, 0);
    capturedInspection = result.inspection;
    return result.pdfBytes;
  });

  assert.ok(capturedInspection);
  const sourcesSheets = capturedInspection.pages.filter((sheet) => sheet.kind === "sources");
  assert.ok(sourcesSheets.length >= 2, `expected >= 2 sources pages, got ${sourcesSheets.length}`);
  for (const sheet of capturedInspection.pages) {
    assert.ok(
      sheet.scrollHeight <= sheet.clientHeight + 2,
      `many-sources page ${sheet.index} (${sheet.kind}) overflows vertically (${sheet.scrollHeight} > ${sheet.clientHeight})`,
    );
    assert.ok(
      sheet.scrollWidth <= sheet.clientWidth + 2,
      `many-sources page ${sheet.index} (${sheet.kind}) overflows horizontally (${sheet.scrollWidth} > ${sheet.clientWidth})`,
    );
  }

  const parsed = await inspectPdfWithPdfjs(rendered.pdfBytes);
  assert.equal(parsed.numPages, rendered.pageCount);
  assert.match(parsed.fullText, /Sources & Disclosures \(continued\)/);
  assert.match(parsed.fullText, /Routing & Map Attribution/);
  assert.match(parsed.fullText, /Brokerage Disclosure/);
  assert.match(parsed.fullText, /Prepared exclusively for the named client tour/);
  for (const label of manySources) {
    assert.ok(parsed.fullText.includes(label), `missing citation in rendered PDF: ${label}`);
  }
  for (const page of parsed.pages) {
    assert.match(page.text, new RegExp(`Page ${page.pageNumber} of ${rendered.pageCount}`));
  }
});
