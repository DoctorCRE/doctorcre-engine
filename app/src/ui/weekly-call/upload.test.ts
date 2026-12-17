import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import {
  createWeeklyUploader,
  extractClipboardInput,
  IncrementalSha256,
  validateMediaHeader,
  validateSelectedFile,
  validateTextContent,
  WEEKLY_MEDIA_MAX_BYTES,
  WEEKLY_TEXT_MAX_BYTES,
} from "./upload.ts";

const nodeSha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

test("IncrementalSha256 matches Node crypto across empty, small, block-boundary, and multi-chunk inputs", () => {
  for (const sizes of [[], [1], [55], [56], [63], [64], [65], [3, 17, 64, 1024, 5, 19_999]]) {
    const chunks = sizes.map((size) => new Uint8Array(randomBytes(size)));
    const combined = Buffer.concat(chunks);
    const hasher = new IncrementalSha256();
    for (const chunk of chunks) hasher.update(chunk);
    assert.equal(hasher.digestHex(), nodeSha256(combined), `sizes=${sizes.join(",")}`);
  }
});

test("validates media headers, text transcripts, limits, and clipboard filtering", async () => {
  assert.equal(validateMediaHeader(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01])).ok, true);
  assert.equal(
    validateMediaHeader(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])).ok,
    true,
  );
  assert.equal(validateMediaHeader(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])).ok, false);

  const vtt = validateTextContent("WEBVTT\n\n00:00:00.000 --> 00:00:03.000\nTour confirmed.");
  assert.equal(vtt.ok, true);
  if (vtt.ok) assert.equal(vtt.format, "vtt");

  const srt = validateTextContent("1\n00:00:01,000 --> 00:00:04,000\nLease review pending.");
  assert.equal(srt.ok, true);
  if (srt.ok) assert.equal(srt.format, "srt");

  assert.equal(validateTextContent("   \n\t ").ok, false);
  assert.equal(validateTextContent("bad\0nul").ok, false);
  assert.equal(validateTextContent("a".repeat(WEEKLY_TEXT_MAX_BYTES + 1)).ok, false);

  // Clipboard ignores HTML, file paths, and remote URLs; accepts plain text and files.
  assert.equal(
    extractClipboardInput({ files: [], getData: (t) => (t === "text/html" ? "<p>hi</p>" : "") }).kind,
    "ignored",
  );
  assert.equal(
    extractClipboardInput({ files: [], getData: (t) => (t === "text/plain" ? "https://example.test/call.mp4" : "") })
      .kind,
    "ignored",
  );
  assert.equal(
    extractClipboardInput({ files: [], getData: (t) => (t === "text/plain" ? "/Users/example/call.mp4" : "") }).kind,
    "ignored",
  );
  assert.equal(
    extractClipboardInput({ files: [], getData: (t) => (t === "text/plain" ? "file:///Users/example/call.mp4" : "") })
      .kind,
    "ignored",
  );
  const plain = extractClipboardInput({
    files: [],
    getData: (t) => (t === "text/plain" ? "Joe: Client approved site B." : ""),
  });
  assert.equal(plain.kind, "text");

  // Duration and size limits stay enforced on file selection.
  const webmFile = new File([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81])], "call.webm", {
    type: "video/webm",
  });
  const tooLong = await validateSelectedFile(webmFile, { probeDuration: async () => 7_201 });
  assert.equal(tooLong.ok, false);
  const validMedia = await validateSelectedFile(webmFile, { probeDuration: async () => 600 });
  assert.equal(validMedia.ok, true);
  assert.equal(WEEKLY_MEDIA_MAX_BYTES, 2 * 1024 ** 3);
});

test("assembles irregular blobs into bounded fixed parts + final partial part with max 2 in flight and exact byte reconstruction", async () => {
  const partSize = 64 * 1024;
  const rawBlobs = [
    new Uint8Array(0),
    new Uint8Array(randomBytes(7)),
    new Uint8Array(randomBytes(20_000)),
    new Uint8Array(randomBytes(130_000)),
    new Uint8Array(randomBytes(41_234)),
    new Uint8Array(randomBytes(13)),
  ];
  const expected = Buffer.concat(rawBlobs);
  const callId = randomUUID();
  const inputId = randomUUID();
  const uploadedParts = new Map<number, { bytes: Uint8Array; sha256: string }>();
  let inFlight = 0;
  let peakInFlight = 0;
  const completedPayloads: Record<string, unknown>[] = [];

  const uploader = createWeeklyUploader({
    csrfToken: "csrf-test",
    partSize,
    maxInFlight: 2,
    maxQueuedBytes: 512 * 1024,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input), "https://app.example.test");
      assert.equal(new Headers(init?.headers).get("x-carr-csrf"), "csrf-test");
      if (url.pathname === `/api/engine/weekly-calls/${callId}/inputs`) {
        return Response.json(
          { input_id: inputId, status: "open", expires_at: "2026-12-21T00:00:00Z" },
          { status: 201 },
        );
      }
      const partMatch = /\/parts\/(\d+)$/.exec(url.pathname);
      if (partMatch) {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          const num = Number(partMatch[1]);
          const sha = url.searchParams.get("sha256") ?? "";
          const byteCount = Number(url.searchParams.get("byte_count"));
          const body = init?.body;
          const bytes =
            body instanceof Uint8Array ? new Uint8Array(body) : new Uint8Array(await new Response(body).arrayBuffer());
          assert.equal(bytes.byteLength, byteCount);
          assert.equal(nodeSha256(bytes), sha);
          await new Promise((resolve) => {
            // eslint-disable-next-line no-restricted-syntax -- Single ten-millisecond delay once in synthetic concurrency test.
            setTimeout(resolve, 10);
          });
          uploadedParts.set(num, { bytes, sha256: sha });
          return Response.json({ input_id: inputId, number: num, etag: `"e-${num}"` }, { status: 201 });
        } finally {
          inFlight -= 1;
        }
      }
      if (url.pathname.endsWith("/complete")) {
        const parsed: unknown = JSON.parse(String(init?.body));
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          // Synthetic test double asserts the exact JSON object sent to /complete.
          completedPayloads.push(parsed as Record<string, unknown>);
        }
        return Response.json({ input_id: inputId, status: "sealed", extraction_work_id: randomUUID() });
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    },
  });

  const reserved = await uploader.reserveInput({
    callId,
    attemptId: randomUUID(),
    sourceKind: "recording",
    consentConfirmed: true,
    contentType: "video/webm",
  });
  assert.equal(reserved.input_id, inputId);

  // eslint-disable-next-line no-restricted-syntax -- Feeds six synthetic recording blobs sequentially until list ends.
  for (const chunk of rawBlobs) {
    await uploader.appendBlob(new Blob([chunk]));
  }
  const finished = await uploader.flushAndComplete();
  assert.equal(finished.status, "sealed");
  assert.ok(peakInFlight <= 2, `peak in-flight was ${peakInFlight}`);
  assert.equal(uploadedParts.size, 3);
  assert.equal(uploadedParts.get(1)?.bytes.byteLength, partSize);
  assert.equal(uploadedParts.get(2)?.bytes.byteLength, partSize);
  assert.equal(uploadedParts.get(3)?.bytes.byteLength, expected.byteLength - 2 * partSize);

  const reconstructed = Buffer.concat([
    uploadedParts.get(1)?.bytes ?? new Uint8Array(),
    uploadedParts.get(2)?.bytes ?? new Uint8Array(),
    uploadedParts.get(3)?.bytes ?? new Uint8Array(),
  ]);
  assert.equal(Buffer.compare(reconstructed, expected), 0);
  const completedPayload = completedPayloads[0];
  assert.ok(completedPayload);
  assert.deepEqual(completedPayload, {
    idempotency_key: completedPayload.idempotency_key,
    content_sha256: nodeSha256(expected),
    byte_count: expected.byteLength,
    part_count: 3,
  });
});

test("resumes a reselected file only when confirmed prefix matches and halts visibly when queue fills", async () => {
  const partSize = 32 * 1024;
  const fullBytes = new Uint8Array(randomBytes(partSize + 5_000));
  const part1 = fullBytes.subarray(0, partSize);
  const part2 = fullBytes.subarray(partSize);
  const callId = randomUUID();
  const inputId = randomUUID();
  const sentNumbers: number[] = [];

  const uploader = createWeeklyUploader({
    csrfToken: "csrf-test",
    partSize,
    fetchImpl: async (input, init) => {
      const url = new URL(String(input), "https://app.example.test");
      if (init?.method === "GET" && url.pathname.endsWith("/parts")) {
        return Response.json({
          input_id: inputId,
          status: "incomplete",
          parts: [{ number: 1, sha256: nodeSha256(part1), byte_count: part1.byteLength, etag: '"e-1"' }],
        });
      }
      const match = /\/parts\/(\d+)$/.exec(url.pathname);
      if (match) {
        sentNumbers.push(Number(match[1]));
        return Response.json({ input_id: inputId, number: Number(match[1]), etag: `"e-${match[1]}"` }, { status: 201 });
      }
      if (url.pathname.endsWith("/complete")) {
        return Response.json({ input_id: inputId, status: "sealed", extraction_work_id: randomUUID() });
      }
      throw new Error(`Unexpected: ${url.pathname}`);
    },
  });

  // Wrong file with mismatched prefix is refused before sending any part.
  const wrongBytes = new Uint8Array(fullBytes);
  wrongBytes[0] = (wrongBytes[0] ?? 0) ^ 0xff;
  await assert.rejects(
    () => uploader.resumeFile(callId, inputId, new File([wrongBytes], "other.webm", { type: "video/webm" })),
    /prefix does not match/i,
  );
  assert.deepEqual(sentNumbers, []);

  // Exact same file skips part 1 and uploads only part 2, then seals.
  const resumed = await uploader.resumeFile(
    callId,
    inputId,
    new File([fullBytes], "same.webm", { type: "video/webm" }),
  );
  assert.equal(resumed.status, "sealed");
  assert.deepEqual(sentNumbers, [2]);
  assert.equal(part2.byteLength, 5_000);

  // Bounded queue overflow halts visibly.
  let releaseHold = () => {};
  const hold = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  const bounded = createWeeklyUploader({
    csrfToken: "csrf-test",
    partSize: 1024,
    maxInFlight: 1,
    maxQueuedBytes: 2048,
    fetchImpl: async (input) => {
      const url = new URL(String(input), "https://app.example.test");
      if (url.pathname.endsWith("/inputs")) {
        return Response.json(
          { input_id: inputId, status: "open", expires_at: "2026-12-21T00:00:00Z" },
          { status: 201 },
        );
      }
      await hold;
      return Response.json({ input_id: inputId, number: 1, etag: '"e-1"' }, { status: 201 });
    },
  });
  await bounded.reserveInput({
    callId,
    attemptId: randomUUID(),
    sourceKind: "recording",
    consentConfirmed: true,
  });
  await bounded.appendBlob(new Blob([new Uint8Array(1024)]));
  await bounded.appendBlob(new Blob([new Uint8Array(1024)]));
  await assert.rejects(() => bounded.appendBlob(new Blob([new Uint8Array(1024)])), /queue.*full/i);
  releaseHold();
});
