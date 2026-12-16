import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { chromium } from "playwright";
import { renderTourPacket } from "../../engine/deals/presentation/packet/render.ts";
import { renderTourPacketHtml } from "../../engine/deals/presentation/packet/template.ts";
import { CHROMIUM_SAFETY_ARGS } from "../scripts/chromium-safety-args.mjs";
import { mountTourPacketControl } from "../src/ui/presentation/tour-packet.ts";
import {
  computeSha256Hex,
  type TourPacketReceipt,
  tourPacketReceiptSchema,
} from "../src/ui/presentation/tour-packet-contract.ts";
import {
  buildMultiPageUnavailableRouteFixture,
  buildRichTourPacketFixture,
} from "./fixtures/presentation-packet/fixtures.ts";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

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
  const browser = await chromium.launch({ headless: true, args: [...CHROMIUM_SAFETY_ARGS] });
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
  const { html, pageCount } = renderTourPacketHtml(projection);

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
  assert.match(parsed.rawLatin1, /Inter/);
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
  assert.equal(html.includes("https://fonts.googleapis.com"), false);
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

test("partner tour-packet UI control opens and downloads exact matching SHA-256 bytes and handles stale/error states", async () => {
  const { window } = new JSDOM("<!doctype html><body></body>", {
    url: "https://app.example.test/",
  });
  const blobStore = new Map<string, Blob>();
  let blobSeq = 0;
  const createObjectURL = (blob: Blob) => {
    const url = `blob:https://app.example.test/${++blobSeq}`;
    blobStore.set(url, blob);
    return url;
  };
  const revokeObjectURL = (url: string) => {
    blobStore.delete(url);
  };
  window.URL.createObjectURL = createObjectURL;
  window.URL.revokeObjectURL = revokeObjectURL;

  const deal = "77777777-7777-4777-8777-777777777777";
  const samplePdfBytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n");
  const expectedDigest = sha256(samplePdfBytes);
  assert.equal(await computeSha256Hex(samplePdfBytes), expectedDigest);

  const receipt: TourPacketReceipt = tourPacketReceiptSchema.parse({
    schemaVersion: 1,
    templateVersion: 1,
    draftRevision: 3,
    contentDigest: "b".repeat(64),
    pdfSha256: expectedDigest,
    byteLength: samplePdfBytes.byteLength,
    pageCount: 6,
    filename: "tour-packet-2030-05-01.pdf",
    previewPath: `/api/engine/deals/${deal}/presentation/tour-packet/${expectedDigest}?disposition=inline`,
    downloadPath: `/api/engine/deals/${deal}/presentation/tour-packet/${expectedDigest}?disposition=attachment`,
    routeStatus: "road",
    stopCount: 3,
    missingPhotoStopPositions: [2],
    generatedDate: "2030-05-01",
  });

  let shouldFail = false;
  const downloaded: { url: string; filename: string }[] = [];
  const host = window.document.createElement("div");
  window.document.body.append(host);

  const control = mountTourPacketControl(host, {
    deal,
    getDraft: () => ({ revision: 3, hasTourStops: true, title: "Example Tour" }),
    client: {
      async generate() {
        if (shouldFail) throw new Error("Renderer unavailable");
        return receipt;
      },
      async fetchPdf(path) {
        assert.equal(path, receipt.previewPath);
        return samplePdfBytes;
      },
    },
    triggerDownload(url, filename) {
      downloaded.push({ url, filename });
    },
  });

  const previewButton = host.querySelector<HTMLButtonElement>("[data-packet-preview]");
  assert.ok(previewButton);
  previewButton.click();
  await control.whenIdle();

  const iframe = host.querySelector<HTMLIFrameElement>("iframe.ptour-packet-frame");
  assert.ok(iframe);
  assert.match(iframe.src, /^blob:/);
  assert.equal(host.querySelector("[data-packet-digest]")?.getAttribute("data-packet-digest"), expectedDigest);
  assert.match(host.textContent ?? "", /6 pages/);
  assert.match(host.textContent ?? "", /Stop 2/);

  const downloadButton = host.querySelector<HTMLButtonElement>("[data-packet-download]");
  assert.ok(downloadButton);
  downloadButton.click();
  assert.equal(downloaded.length, 1);
  assert.equal(downloaded[0]?.filename, "tour-packet-2030-05-01.pdf");
  assert.equal(downloaded[0]?.url, iframe.src);

  const blob = blobStore.get(iframe.src);
  assert.ok(blob);
  const blobBytes = new Uint8Array(await blob.arrayBuffer());
  assert.equal(sha256(blobBytes), expectedDigest);

  control.notifyDraftRevision(4);
  assert.match(host.textContent ?? "", /Tour changed/);

  shouldFail = true;
  previewButton.click();
  await control.whenIdle();
  const alertEl = host.querySelector('[role="alert"]');
  assert.ok(alertEl);
  assert.match(alertEl.textContent ?? "", /draft is unchanged/i);

  control.dispose();
  assert.equal(blobStore.size, 0);
});
