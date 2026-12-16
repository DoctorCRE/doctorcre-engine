import type * as PdfJs from "pdfjs-dist";
import type { Box, SourcePage } from "./listing.ts";

type Matrix = number[];
type PdfModule = Pick<typeof PdfJs, "getDocument" | "OPS">;
export type ReadFailure = "corrupt" | "encrypted" | "too_large";
export const listingLimits = { bytes: 25 * 1024 * 1024, pages: 200, spans: 40_000 };

const multiply = (a: Matrix, b: Matrix): Matrix => [
  (a[0] ?? 0) * (b[0] ?? 0) + (a[2] ?? 0) * (b[1] ?? 0),
  (a[1] ?? 0) * (b[0] ?? 0) + (a[3] ?? 0) * (b[1] ?? 0),
  (a[0] ?? 0) * (b[2] ?? 0) + (a[2] ?? 0) * (b[3] ?? 0),
  (a[1] ?? 0) * (b[2] ?? 0) + (a[3] ?? 0) * (b[3] ?? 0),
  (a[0] ?? 0) * (b[4] ?? 0) + (a[2] ?? 0) * (b[5] ?? 0) + (a[4] ?? 0),
  (a[1] ?? 0) * (b[4] ?? 0) + (a[3] ?? 0) * (b[5] ?? 0) + (a[5] ?? 0),
];

function boxOf([x0, y0, x1, y1]: number[], m: Matrix): Box {
  const corners = [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ].map(([x = 0, y = 0]) => [
    (m[0] ?? 0) * x + (m[2] ?? 0) * y + (m[4] ?? 0),
    (m[1] ?? 0) * x + (m[3] ?? 0) * y + (m[5] ?? 0),
  ]);
  const xs = corners.map(([x = 0]) => x);
  const ys = corners.map(([, y = 0]) => y);
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
  };
}

function union(a: Box | null, b: Box): Box {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

const isMatrix = (value: unknown): value is Matrix =>
  Array.isArray(value) && value.length === 6 && value.every((item) => typeof item === "number");
const numbers = (value: unknown) =>
  value && typeof value === "object" ? Object.values(value).filter((item) => typeof item === "number") : [];

/** Image and path positions from the operator list, in the same top-left coordinates as the text. */
async function figures(pdfjs: PdfModule, page: PdfJs.PDFPageProxy, viewport: Matrix) {
  const { OPS } = pdfjs;
  const images = new Set<number>([
    OPS.paintImageXObject,
    OPS.paintInlineImageXObject,
    OPS.paintImageMaskXObject,
    OPS.paintImageXObjectRepeat,
  ]);
  const { fnArray, argsArray } = await page.getOperatorList();
  const stack: Matrix[] = [];
  let current = viewport;
  const found: { images: Box[]; drawing: Box | null } = { images: [], drawing: null };
  fnArray.forEach((operation, index) => {
    const args: unknown = argsArray[index];
    const list = Array.isArray(args) ? args : [];
    if (operation === OPS.save) stack.push(current);
    else if (operation === OPS.restore || operation === OPS.paintFormXObjectEnd) current = stack.pop() ?? viewport;
    else if (operation === OPS.transform && isMatrix(list)) current = multiply(current, list);
    else if (operation === OPS.paintFormXObjectBegin) {
      stack.push(current);
      if (isMatrix(list[0])) current = multiply(current, list[0]);
    } else if (images.has(operation)) found.images.push(boxOf([0, 0, 1, 1], current));
    else if (operation === OPS.constructPath) {
      const bounds = numbers(list[2]);
      if (bounds.length === 4) found.drawing = union(found.drawing, boxOf(bounds, current));
    }
  });
  return found;
}

export async function openListingPdf(
  pdfjs: PdfModule,
  bytes: Uint8Array,
  factories?: { CanvasFactory: object; FilterFactory: object },
): Promise<{ pdf: PdfJs.PDFDocumentProxy; close: () => Promise<void> } | { failure: ReadFailure }> {
  const task = pdfjs.getDocument({
    ...factories,
    data: bytes,
    enableXfa: false,
    useWasm: false,
    useSystemFonts: false,
    disableFontFace: true,
    useWorkerFetch: false,
    disableWorkerRendering: true,
    verbosity: 0,
  });
  try {
    return { pdf: await task.promise, close: () => task.destroy() };
  } catch (error) {
    await task.destroy();
    return { failure: error instanceof Error && error.name === "PasswordException" ? "encrypted" : "corrupt" };
  }
}

/**
 * Reads page text and figure positions without running PDF scripts, opening links or attachments, or fetching
 * fonts and images from the network.
 */
export async function readListingPages(
  pdfjs: PdfModule,
  pdf: PdfJs.PDFDocumentProxy,
  limits = listingLimits,
): Promise<{ pages: SourcePage[] } | { failure: ReadFailure }> {
  if (pdf.numPages > limits.pages) return { failure: "too_large" };
  const pages: SourcePage[] = [];
  let spanCount = 0;
  try {
    // eslint-disable-next-line no-restricted-syntax -- Reads each page once, at most the page limit checked above.
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const viewport = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      const spans = items.flatMap((item) => {
        if (!("str" in item) || !item.str.trim()) return [];
        const m = multiply(viewport.transform, item.transform);
        const height = Math.hypot(m[2] ?? 0, m[3] ?? 0);
        return [{ text: item.str, box: { x: m[4] ?? 0, y: (m[5] ?? 0) - height, width: item.width, height } }];
      });
      spanCount += spans.length;
      if (spanCount > limits.spans) return { failure: "too_large" };
      pages.push({
        page: number,
        width: viewport.width,
        height: viewport.height,
        spans,
        ...(await figures(pdfjs, page, viewport.transform)),
      });
      page.cleanup();
    }
  } catch {
    return { failure: "corrupt" };
  }
  return { pages };
}
