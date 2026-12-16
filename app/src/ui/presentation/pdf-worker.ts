import * as pdfjs from "pdfjs-dist";
// Sets globalThis.pdfjsWorker, so PDF.js parses inside this worker instead of starting a second one.
import "pdfjs-dist/build/pdf.worker.mjs";
import type { Box, SourcePage } from "./listing.ts";
import { openListingPdf, type ReadFailure, readListingPages } from "./pdf-source.ts";

export type ReadResult = { pages: SourcePage[] } | { failure: ReadFailure };
export type RenderedImage = {
  bytes: Uint8Array;
  contentType: "image/png" | "image/jpeg";
  pixelWidth: number;
  pixelHeight: number;
};
export type ListingRequest = { id: number } & (
  | { type: "read"; bytes: Uint8Array }
  | { type: "render"; page: number; box: Box | null }
);
export type ListingReply = { id: number } & (
  | { type: "read"; result: ReadResult }
  | { type: "render"; image: RenderedImage }
  | { type: "error" }
);

const maxSide = 4096;
const maxBytes = 8 * 1024 * 1024;

type CanvasAndContext = { canvas: OffscreenCanvas | null; context: OffscreenCanvasRenderingContext2D | null };
class OffscreenCanvasFactory {
  create(width: number, height: number): CanvasAndContext {
    const canvas = new OffscreenCanvas(width, height);
    return { canvas, context: canvas.getContext("2d") };
  }
  reset({ canvas }: CanvasAndContext, width: number, height: number) {
    if (!canvas) return;
    canvas.width = width;
    canvas.height = height;
  }
  destroy(target: CanvasAndContext) {
    if (target.canvas) target.canvas.width = target.canvas.height = 0;
    target.canvas = null;
    target.context = null;
  }
  getNoAlphaContext(canvas: OffscreenCanvas) {
    return canvas.getContext("2d", { alpha: false });
  }
}

// The default filter factory builds SVG filters in a document, which a worker does not have.
class NoFilterFactory {
  addFilter = () => "none";
  addHCMFilter = () => "none";
  addAlphaFilter = () => "none";
  addLuminosityFilter = () => "none";
  addKnockoutFilter = () => "none";
  addHighlightHCMFilter = () => "none";
  addSelectionHCMFilter = () => "none";
  addSelectionFilter = () => "none";
  createSelectionStyle = () => null;
  destroy() {}
}

let opened: Awaited<ReturnType<typeof openListingPdf>> | undefined;

async function read(bytes: Uint8Array): Promise<ReadResult> {
  if (opened && "close" in opened) await opened.close();
  opened = await openListingPdf(pdfjs, bytes, {
    CanvasFactory: OffscreenCanvasFactory,
    FilterFactory: NoFilterFactory,
  });
  return "pdf" in opened ? readListingPages(pdfjs, opened.pdf) : opened;
}

async function render(number: number, box: Box | null): Promise<RenderedImage> {
  if (!opened || !("pdf" in opened)) throw new Error("No PDF is open");
  const page = await opened.pdf.getPage(number);
  const whole = page.getViewport({ scale: 1 });
  const region = box ?? { x: 0, y: 0, width: whole.width, height: whole.height };
  const scale = Math.min(2, maxSide / region.width, maxSide / region.height);
  const pixelWidth = Math.max(1, Math.floor(region.width * scale));
  const pixelHeight = Math.max(1, Math.floor(region.height * scale));
  const canvas = new OffscreenCanvas(pixelWidth, pixelHeight);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No canvas");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, pixelWidth, pixelHeight);
  await page.render({
    canvas: null,
    // PDF.js draws through the shared 2D context API, which an OffscreenCanvas context implements.
    canvasContext: context as unknown as CanvasRenderingContext2D,
    viewport: page.getViewport({ scale, offsetX: -region.x * scale, offsetY: -region.y * scale }),
    annotationMode: pdfjs.AnnotationMode.DISABLE,
  }).promise;
  page.cleanup();
  let blob = await canvas.convertToBlob({ type: "image/png" });
  if (blob.size > maxBytes) blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
  if (blob.size > maxBytes) throw new Error("Crop is too large");
  const contentType = blob.type === "image/jpeg" ? "image/jpeg" : "image/png";
  return { bytes: new Uint8Array(await blob.arrayBuffer()), contentType, pixelWidth, pixelHeight };
}

globalThis.addEventListener("message", async ({ data }: MessageEvent<ListingRequest>) => {
  let reply: ListingReply;
  try {
    reply =
      data.type === "read"
        ? { id: data.id, type: "read", result: await read(data.bytes) }
        : { id: data.id, type: "render", image: await render(data.page, data.box) };
  } catch {
    reply = { id: data.id, type: "error" };
  }
  globalThis.postMessage(reply, { transfer: reply.type === "render" ? [reply.image.bytes.buffer] : [] });
});
