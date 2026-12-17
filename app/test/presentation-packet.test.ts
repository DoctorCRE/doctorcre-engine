import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { mountTourPacketControl } from "../src/ui/presentation/tour-packet.ts";
import {
  computeSha256Hex,
  type TourPacketReceipt,
  tourPacketReceiptSchema,
} from "../src/ui/presentation/tour-packet-contract.ts";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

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
