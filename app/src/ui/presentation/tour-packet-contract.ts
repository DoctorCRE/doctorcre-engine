import { z } from "zod";
import type { TourPlanningOptions, TourRouteFetchOutcome } from "../../../../shared/tours.ts";
import { readAppResponseJson } from "../failure-report.ts";

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const tourPacketReceiptSchema = z.strictObject({
  schemaVersion: z.literal(1),
  templateVersion: z.literal(1),
  draftRevision: z.int().min(0),
  contentDigest: digestSchema,
  pdfSha256: digestSchema,
  byteLength: z
    .int()
    .positive()
    .max(25 * 1024 * 1024),
  pageCount: z.int().positive().max(1000),
  filename: z.string().regex(/^[A-Za-z0-9._-]{1,120}\.pdf$/),
  previewPath: z.string().min(1).max(400),
  downloadPath: z.string().min(1).max(400),
  routeStatus: z.enum(["road", "manual", "provider_unavailable", "missing_coordinates", "reordered", "none"]),
  stopCount: z.int().positive().max(100),
  missingPhotoStopPositions: z.array(z.int().positive()).max(100),
  generatedDate: z.iso.date(),
});

export type TourPacketReceipt = z.infer<typeof tourPacketReceiptSchema>;

export type TourPacketRequest = {
  baseRevision?: number | undefined;
  title?: string | undefined;
  generatedDate?: string | undefined;
  planningOptions?: TourPlanningOptions | undefined;
  routeOutcome?: TourRouteFetchOutcome | undefined;
  basemapDataUrl?: string | undefined;
};

export type TourPacketClient = {
  generate(request: TourPacketRequest, signal?: AbortSignal): Promise<TourPacketReceipt>;
  fetchPdf(path: string, signal?: AbortSignal): Promise<Uint8Array>;
};

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const hashBuffer = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(hashBuffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sessionPacketFetch(path: string, options?: RequestInit): Promise<Response> {
  const { sessionFetch }: { sessionFetch: typeof fetch } = await import(
    new URL("./ui-private-session.generated.js", import.meta.url).href
  );
  return sessionFetch(path, options);
}

export function createTourPacketClient(
  deal: string,
  fetchImpl: typeof sessionPacketFetch = sessionPacketFetch,
): TourPacketClient {
  const endpoint = `/api/engine/deals/${encodeURIComponent(deal)}/presentation/tour-packet`;
  return {
    async generate(request, signal) {
      const timeout = AbortSignal.timeout(45_000);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        signal: combined,
      });
      if (!response.ok) {
        throw new Error(`Tour packet generation failed (${response.status}).`);
      }
      const raw = await readAppResponseJson(response, "Could not read tour packet receipt.");
      return tourPacketReceiptSchema.parse(raw);
    },
    async fetchPdf(path, signal) {
      const timeout = AbortSignal.timeout(30_000);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const response = await fetchImpl(path, { method: "GET", signal: combined });
      if (!response.ok) {
        throw new Error(`Could not load tour packet PDF (${response.status}).`);
      }
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
