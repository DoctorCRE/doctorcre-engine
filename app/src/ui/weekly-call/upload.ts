export const WEEKLY_MEDIA_MAX_BYTES = 2 * 1024 ** 3;
export const WEEKLY_TEXT_MAX_BYTES = 2 * 1024 ** 2;
const WEEKLY_MAX_DURATION_SECONDS = 2 * 60 * 60;
const WEEKLY_PART_SIZE_BYTES = 8 * 1024 * 1024;
const WEEKLY_MAX_IN_FLIGHT = 2;
const WEEKLY_MAX_QUEUED_BYTES = 32 * 1024 * 1024;
export const WEEKLY_RETENTION_DAYS = 7;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

// Streaming FIPS 180-4 SHA-256 so 2 GiB uploads hash incrementally without buffering the whole stream.
export class IncrementalSha256 {
  private readonly h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private readonly block = new Uint8Array(64);
  private readonly w = new Uint32Array(64);
  private blockLen = 0;
  private totalBytes = 0;

  // Loads one big-endian 64-byte block and expands it to the sixty-four-word message schedule.
  private schedule(chunk: Uint8Array, offset: number): Uint32Array {
    const w = this.w;
    const block = new DataView(chunk.buffer, chunk.byteOffset + offset, 64);
    // eslint-disable-next-line no-restricted-syntax -- Fixed sixteen-word block load with cap at sixteen iterations.
    for (let i = 0; i < 16; i += 1) w[i] = block.getUint32(i * 4);
    // eslint-disable-next-line no-restricted-syntax -- Fixed message schedule expansion with cap at sixty-four words.
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }
    return w;
  }

  private compress(chunk: Uint8Array, offset: number): void {
    const w = this.schedule(chunk, offset);
    let [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = this.h;

    // eslint-disable-next-line no-restricted-syntax -- Fixed cryptographic compression rounds with cap at sixty-four steps.
    for (let i = 0; i < 64; i += 1) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    const rounds = [a, b, c, d, e, f, g, h];
    // Uint32Array stores each sum modulo 2^32.
    this.h.set(this.h.map((word, i) => word + (rounds[i] ?? 0)));
  }

  update(data: Uint8Array): void {
    let offset = 0;
    const len = data.byteLength;
    this.totalBytes += len;

    if (this.blockLen > 0) {
      const take = Math.min(64 - this.blockLen, len);
      this.block.set(data.subarray(0, take), this.blockLen);
      this.blockLen += take;
      offset += take;
      if (this.blockLen === 64) {
        this.compress(this.block, 0);
        this.blockLen = 0;
      }
    }

    // eslint-disable-next-line no-restricted-syntax -- Advances by 64 bytes per step until chunk end is reached.
    while (offset + 64 <= len) {
      this.compress(data, offset);
      offset += 64;
    }

    if (offset < len) {
      const rest = len - offset;
      this.block.set(data.subarray(offset), 0);
      this.blockLen = rest;
    }
  }

  digestHex(): string {
    const bitCount = BigInt(this.totalBytes) * 8n;
    const padLen = this.blockLen < 56 ? 56 - this.blockLen : 120 - this.blockLen;
    const tail = new Uint8Array(padLen + 8);
    tail[0] = 0x80;
    const view = new DataView(tail.buffer);
    view.setBigUint64(padLen, bitCount, false);
    this.update(tail);

    let hex = "";
    // eslint-disable-next-line no-restricted-syntax -- Fixed digest word formatting with cap at eight words.
    for (let i = 0; i < 8; i += 1) {
      hex += (this.h[i] ?? 0).toString(16).padStart(8, "0");
    }
    return hex;
  }
}

function sha256Hex(bytes: Uint8Array): string {
  const hasher = new IncrementalSha256();
  hasher.update(bytes);
  return hasher.digestHex();
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  let out = "";
  // eslint-disable-next-line no-restricted-syntax -- Header slice reads container magic bytes with cap at sixteen.
  for (let i = start; i < end && i < bytes.byteLength; i += 1) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

// An ISO media file names its brand right after "ftyp".
function isoMediaType(brand: string, declaredType: string): string {
  if (brand === "M4A ") return "audio/mp4";
  if (brand === "qt  ") return "video/quicktime";
  return declaredType.startsWith("audio/") ? "audio/mp4" : "video/mp4";
}

export function validateMediaHeader(
  head: Uint8Array,
  declaredType = "",
): { ok: true; contentType: string } | { ok: false; reason: string } {
  if (head.byteLength < 4) {
    return { ok: false, reason: "File is too small to be a recording." };
  }
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    return { ok: true, contentType: declaredType.startsWith("audio/") ? "audio/webm" : "video/webm" };
  }
  if (head.byteLength >= 12 && asciiSlice(head, 4, 8) === "ftyp") {
    return { ok: true, contentType: isoMediaType(asciiSlice(head, 8, 12), declaredType) };
  }
  if (head.byteLength >= 12 && asciiSlice(head, 0, 4) === "RIFF" && asciiSlice(head, 8, 12) === "WAVE") {
    return { ok: true, contentType: "audio/wav" };
  }
  if (asciiSlice(head, 0, 4) === "OggS") {
    return { ok: true, contentType: "audio/ogg" };
  }
  if (asciiSlice(head, 0, 4) === "fLaC") {
    return { ok: true, contentType: "audio/flac" };
  }
  if (asciiSlice(head, 0, 3) === "ID3" || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0)) {
    return { ok: true, contentType: "audio/mpeg" };
  }
  return { ok: false, reason: "Unsupported recording format. Choose WebM, MP4, M4A, MP3, WAV, OGG, or text." };
}

const REMOTE_URL_ONLY = /^\s*https?:\/\/\S+\s*$/i;
const FILE_PATH_ONLY = /^\s*(?:file:\/\/\S+|\/(?:Users|home|var|tmp|Volumes|mnt)\/\S+|[A-Za-z]:\\\S+)\s*$/;
const SRT_PATTERN = /^\s*\d+\r?\n\d{2}:\d{2}:\d{2},\d{3}\s+-->\s+\d{2}:\d{2}:\d{2},\d{3}/;

function isIgnoredPasteReference(text: string): boolean {
  return REMOTE_URL_ONLY.test(text) || FILE_PATH_ONLY.test(text);
}

export function validateTextContent(
  text: string,
): { ok: true; bytes: Uint8Array; sha256: string; format: "vtt" | "srt" | "plain" } | { ok: false; reason: string } {
  if (!text.trim()) {
    return { ok: false, reason: "Transcript text is empty." };
  }
  if (text.includes("\0")) {
    return { ok: false, reason: "Transcript text contains invalid binary characters." };
  }
  if (isIgnoredPasteReference(text)) {
    return { ok: false, reason: "Paste transcript text or drop a file rather than a file path or link." };
  }
  const bytes = utf8Encoder.encode(text);
  if (bytes.byteLength > WEEKLY_TEXT_MAX_BYTES) {
    return { ok: false, reason: "Transcript text exceeds the 2 MiB limit." };
  }
  const trimmed = text.trimStart();
  const format = trimmed.startsWith("WEBVTT") ? "vtt" : SRT_PATTERN.test(trimmed) ? "srt" : "plain";
  return { ok: true, bytes, sha256: sha256Hex(bytes), format };
}

export type ClipboardDataLike = {
  files?: ArrayLike<File> | null;
  getData(format: string): string;
};

export type ClipboardExtraction =
  | { kind: "file"; file: File }
  | { kind: "text"; text: string }
  | { kind: "ignored"; reason: string };

export function extractClipboardInput(data: ClipboardDataLike | null): ClipboardExtraction {
  if (!data) return { kind: "ignored", reason: "Clipboard had no file or plain text." };
  const firstFile = data.files && data.files.length > 0 ? data.files[0] : undefined;
  if (firstFile) return { kind: "file", file: firstFile };
  const plain = data.getData("text/plain");
  if (!plain?.trim()) {
    return { kind: "ignored", reason: "HTML-only clipboard content is ignored. Paste plain text or a file." };
  }
  if (isIgnoredPasteReference(plain)) {
    return {
      kind: "ignored",
      reason: "File paths and remote links are ignored. Drop the file or paste transcript text.",
    };
  }
  return { kind: "text", text: plain };
}

export type ValidatedFileResult =
  | {
      ok: true;
      sourceKind: "text";
      contentType: string;
      text: string;
      byteCount: number;
      sha256: string;
    }
  | {
      ok: true;
      sourceKind: "media";
      contentType: string;
      file: File;
      byteCount: number;
      durationSeconds: number | null;
    }
  | { ok: false; reason: string };

const TEXT_EXTENSIONS = /\.(?:txt|vtt|srt)$/i;

export async function validateSelectedFile(
  file: File,
  options: { probeDuration?: (file: File) => Promise<number | null> } = {},
): Promise<ValidatedFileResult> {
  if (file.size <= 0) {
    return { ok: false, reason: "Selected file is empty." };
  }
  const headBytes = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const looksText =
    TEXT_EXTENSIONS.test(file.name) ||
    file.type === "text/plain" ||
    file.type === "text/vtt" ||
    file.type === "application/x-subrip";

  if (looksText) {
    if (file.size > WEEKLY_TEXT_MAX_BYTES) {
      return { ok: false, reason: "Text transcript exceeds the 2 MiB limit." };
    }
    const rawBytes = new Uint8Array(await file.arrayBuffer());
    let text: string;
    try {
      text = utf8Decoder.decode(rawBytes);
    } catch {
      return { ok: false, reason: "Transcript file must be valid UTF-8 text." };
    }
    const checked = validateTextContent(text);
    if (!checked.ok) return checked;
    const contentType = checked.format === "vtt" ? "text/vtt; charset=utf-8" : "text/plain; charset=utf-8";
    return {
      ok: true,
      sourceKind: "text",
      contentType,
      text,
      byteCount: checked.bytes.byteLength,
      sha256: checked.sha256,
    };
  }

  if (file.size > WEEKLY_MEDIA_MAX_BYTES) {
    return { ok: false, reason: "Recording exceeds the 2 GiB limit." };
  }
  const media = validateMediaHeader(headBytes, file.type);
  if (!media.ok) return media;

  const durationSeconds = options.probeDuration ? await options.probeDuration(file) : null;
  if (
    durationSeconds !== null &&
    (!Number.isFinite(durationSeconds) || durationSeconds > WEEKLY_MAX_DURATION_SECONDS)
  ) {
    return { ok: false, reason: "Recording exceeds the 2-hour limit." };
  }
  return {
    ok: true,
    sourceKind: "media",
    contentType: media.contentType,
    file,
    byteCount: file.size,
    durationSeconds,
  };
}

type ReservedInputResponse = {
  input_id: string;
  call_id?: string;
  status: string;
  expires_at: string;
  recorder_until?: string | null;
  extraction_work_id?: string | null;
  duplicate?: boolean;
};

type CompletedInputResponse = {
  input_id: string;
  status: string;
  duplicate?: boolean;
  extraction_work_id?: string | null;
  content_sha256?: string;
  byte_count?: number;
};

type RecordingCommandResponse = {
  input_id: string;
  status: string;
  recorder_until: string | null;
  stop_requested: boolean;
};

export class RecordingCommandError extends Error {
  readonly status: number;
  readonly reason: string | null;

  constructor(message: string, status: number, reason: string | null = null) {
    super(message);
    this.name = "RecordingCommandError";
    this.status = status;
    this.reason = reason;
  }
}

export type UploadProgress = {
  uploadedBytes: number;
  queuedBytes: number;
  uploadedParts: number;
  inFlight: number;
};

export type WeeklyUploaderOptions = {
  csrfToken: string;
  partSize?: number;
  maxInFlight?: number;
  maxQueuedBytes?: number;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  onProgress?: (progress: UploadProgress) => void;
};

export type WeeklyUploader = {
  reserveInput(params: {
    callId: string;
    attemptId: string;
    sourceKind: "recording" | "media" | "text";
    consentConfirmed: boolean;
    contentType?: string;
    text?: string;
    idempotencyKey?: string;
  }): Promise<ReservedInputResponse>;
  appendBlob(blob: Blob): Promise<void>;
  flushAndComplete(idempotencyKey?: string): Promise<CompletedInputResponse>;
  uploadFile(
    callId: string,
    file: File,
    options: { attemptId?: string; consentConfirmed: boolean; contentType?: string },
  ): Promise<CompletedInputResponse>;
  resumeFile(callId: string, inputId: string, file: File): Promise<CompletedInputResponse>;
  sendRecordingCommand(
    callId: string,
    inputId: string,
    action: "renew" | "stop" | "incomplete",
    signal?: AbortSignal,
  ): Promise<RecordingCommandResponse>;
  discard(callId: string, inputId: string, idempotencyKey?: string): Promise<void>;
  abort(): void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function parseJsonRecord(response: Response): Promise<Record<string, unknown>> {
  const payload: unknown = await response.json().catch(() => null);
  return isRecord(payload) ? payload : {};
}

export function createWeeklyUploader(options: WeeklyUploaderOptions): WeeklyUploader {
  const fetchFn = options.fetchImpl ?? fetch;
  const partSize = options.partSize ?? WEEKLY_PART_SIZE_BYTES;
  const maxInFlight = Math.max(1, options.maxInFlight ?? WEEKLY_MAX_IN_FLIGHT);
  const maxQueuedBytes = Math.max(partSize, options.maxQueuedBytes ?? WEEKLY_MAX_QUEUED_BYTES);

  let activeCallId: string | null = null;
  let activeInputId: string | null = null;
  let controller = new AbortController();
  let hasher = new IncrementalSha256();
  let totalBytes = 0;
  let uploadedBytes = 0;
  let uploadedParts = 0;
  let nextPartNumber = 1;
  let bufferChunks: Uint8Array[] = [];
  let bufferLength = 0;
  let queuedPartBytes = 0;
  let inFlight = 0;
  let firstError: Error | null = null;
  const pendingParts: { number: number; bytes: Uint8Array; sha256: string }[] = [];
  const waiters: (() => void)[] = [];

  const emitProgress = () => {
    options.onProgress?.({
      uploadedBytes,
      queuedBytes: bufferLength + queuedPartBytes,
      uploadedParts,
      inFlight,
    });
  };

  const resetStreamState = (callId: string, inputId: string) => {
    activeCallId = callId;
    activeInputId = inputId;
    controller = new AbortController();
    hasher = new IncrementalSha256();
    totalBytes = 0;
    uploadedBytes = 0;
    uploadedParts = 0;
    nextPartNumber = 1;
    bufferChunks = [];
    bufferLength = 0;
    queuedPartBytes = 0;
    inFlight = 0;
    firstError = null;
    pendingParts.length = 0;
  };

  const notifyDrain = () => {
    if (inFlight === 0 && pendingParts.length === 0) {
      for (const resolve of waiters.splice(0, waiters.length)) resolve();
    }
  };

  const sendPartOnce = async (callId: string, inputId: string, number: number, bytes: Uint8Array, digest: string) => {
    const path = `/api/engine/weekly-calls/${callId}/inputs/${inputId}/parts/${number}?sha256=${digest}&byte_count=${bytes.byteLength}`;
    const body = bytes.slice().buffer;
    const response = await fetchFn(path, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "application/octet-stream",
        "x-carr-csrf": options.csrfToken,
      },
      body,
      signal: controller.signal,
    });
    if (!response.ok) {
      const parsed = await parseJsonRecord(response);
      const hint = typeof parsed.hint === "string" ? parsed.hint : `Part ${number} failed (${response.status}).`;
      const err = new Error(hint);
      if (response.status >= 500) {
        // One bounded same-identity resend for transient server error.
        const second = await fetchFn(path, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/octet-stream",
            "x-carr-csrf": options.csrfToken,
          },
          body,
          signal: controller.signal,
        });
        if (second.ok) return;
      }
      throw err;
    }
  };

  const pumpQueue = () => {
    // eslint-disable-next-line no-restricted-syntax -- Launches queued part uploads up to max two concurrent requests.
    while (!firstError && inFlight < maxInFlight && pendingParts.length > 0) {
      const next = pendingParts.shift();
      if (!next || !activeCallId || !activeInputId) break;
      const callId = activeCallId;
      const inputId = activeInputId;
      inFlight += 1;
      emitProgress();
      void sendPartOnce(callId, inputId, next.number, next.bytes, next.sha256)
        .then(() => {
          uploadedBytes += next.bytes.byteLength;
          uploadedParts += 1;
        })
        .catch((error: unknown) => {
          if (!firstError) {
            firstError = error instanceof Error ? error : new Error("Upload interrupted.");
            controller.abort();
          }
        })
        .finally(() => {
          inFlight -= 1;
          queuedPartBytes = Math.max(0, queuedPartBytes - next.bytes.byteLength);
          emitProgress();
          if (firstError) {
            pendingParts.length = 0;
            queuedPartBytes = 0;
          } else {
            pumpQueue();
          }
          notifyDrain();
        });
    }
  };

  const enqueuePartBytes = (partBytes: Uint8Array) => {
    const number = nextPartNumber;
    nextPartNumber += 1;
    hasher.update(partBytes);
    totalBytes += partBytes.byteLength;
    const digest = sha256Hex(partBytes);
    queuedPartBytes += partBytes.byteLength;
    pendingParts.push({ number, bytes: partBytes, sha256: digest });
    pumpQueue();
  };

  const takeBufferBytes = (count: number): Uint8Array => {
    const out = new Uint8Array(count);
    let written = 0;
    // eslint-disable-next-line no-restricted-syntax -- Copies buffered chunk slices until requested part byte count completes.
    while (written < count && bufferChunks.length > 0) {
      const head = bufferChunks[0];
      if (!head) break;
      const need = count - written;
      if (head.byteLength <= need) {
        out.set(head, written);
        written += head.byteLength;
        bufferChunks.shift();
      } else {
        out.set(head.subarray(0, need), written);
        bufferChunks[0] = head.subarray(need);
        written += need;
      }
    }
    bufferLength -= written;
    return out;
  };

  const waitDrained = async (): Promise<void> => {
    if (inFlight === 0 && pendingParts.length === 0) return;
    await new Promise<void>((resolve) => waiters.push(resolve));
  };

  const sendComplete = async (
    callId: string,
    inputId: string,
    idempotencyKey: string,
    contentSha256: string,
    byteCount: number,
    partCount: number,
  ): Promise<CompletedInputResponse> => {
    const path = `/api/engine/weekly-calls/${callId}/inputs/${inputId}/complete`;
    const body = JSON.stringify({
      idempotency_key: idempotencyKey,
      content_sha256: contentSha256,
      byte_count: byteCount,
      part_count: partCount,
    });
    const post = () =>
      fetchFn(path, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-carr-csrf": options.csrfToken,
        },
        body,
      });
    let response: Response;
    try {
      response = await post();
    } catch {
      // Single idempotent reconciliation attempt if the completion response was lost in transit.
      response = await post();
    }
    const json = await parseJsonRecord(response);
    if (!response.ok) {
      throw new Error(typeof json.hint === "string" ? json.hint : `Could not finalize upload (${response.status}).`);
    }
    return {
      input_id: typeof json.input_id === "string" ? json.input_id : inputId,
      status: typeof json.status === "string" ? json.status : "sealed",
      ...(typeof json.duplicate === "boolean" ? { duplicate: json.duplicate } : {}),
      ...(typeof json.extraction_work_id === "string" || json.extraction_work_id === null
        ? { extraction_work_id: json.extraction_work_id }
        : {}),
      ...(typeof json.content_sha256 === "string" ? { content_sha256: json.content_sha256 } : {}),
      ...(typeof json.byte_count === "number" ? { byte_count: json.byte_count } : {}),
    };
  };

  return {
    async reserveInput(params): Promise<ReservedInputResponse> {
      if (!params.consentConfirmed) {
        throw new Error("Confirm everyone's consent before recording or importing.");
      }
      const idempotencyKey = params.idempotencyKey ?? crypto.randomUUID();
      const response = await fetchFn(`/api/engine/weekly-calls/${params.callId}/inputs`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-carr-csrf": options.csrfToken,
        },
        body: JSON.stringify({
          idempotency_key: idempotencyKey,
          attempt_id: params.attemptId,
          source_kind: params.sourceKind,
          consent_confirmed: true,
          ...(params.contentType !== undefined ? { content_type: params.contentType } : {}),
          ...(params.text !== undefined ? { text: params.text } : {}),
        }),
      });
      const json = await parseJsonRecord(response);
      if (!response.ok || typeof json.input_id !== "string") {
        throw new Error(typeof json.hint === "string" ? json.hint : `Could not start upload (${response.status}).`);
      }
      if (params.sourceKind !== "text") {
        resetStreamState(params.callId, json.input_id);
      }
      return {
        input_id: json.input_id,
        status: typeof json.status === "string" ? json.status : "open",
        expires_at: typeof json.expires_at === "string" ? json.expires_at : "",
        ...(typeof json.recorder_until === "string" || json.recorder_until === null
          ? { recorder_until: json.recorder_until }
          : {}),
        ...(typeof json.extraction_work_id === "string" || json.extraction_work_id === null
          ? { extraction_work_id: json.extraction_work_id }
          : {}),
        ...(typeof json.duplicate === "boolean" ? { duplicate: json.duplicate } : {}),
      };
    },

    async appendBlob(blob: Blob): Promise<void> {
      if (firstError) throw firstError;
      if (!activeCallId || !activeInputId) {
        throw new Error("Reserve an upload before appending bytes.");
      }
      if (blob.size <= 0) return;
      if (bufferLength + queuedPartBytes + blob.size > maxQueuedBytes) {
        const overflow = new Error("Upload queue is full. Stop recording and import the file or add notes.");
        firstError = overflow;
        controller.abort();
        throw overflow;
      }
      const bytes = new Uint8Array(await blob.arrayBuffer());
      bufferChunks.push(bytes);
      bufferLength += bytes.byteLength;
      // eslint-disable-next-line no-restricted-syntax -- Emits full fixed-size parts until buffered bytes fall below limit.
      while (bufferLength >= partSize && !firstError) {
        enqueuePartBytes(takeBufferBytes(partSize));
      }
      emitProgress();
      if (firstError) throw firstError;
    },

    async flushAndComplete(idempotencyKey = crypto.randomUUID()): Promise<CompletedInputResponse> {
      if (!activeCallId || !activeInputId) {
        throw new Error("No active upload to complete.");
      }
      if (firstError) throw firstError;
      if (bufferLength > 0) {
        enqueuePartBytes(takeBufferBytes(bufferLength));
      }
      await waitDrained();
      if (firstError) throw firstError;
      if (totalBytes <= 0 || nextPartNumber <= 1) {
        throw new Error("No media bytes were uploaded.");
      }
      const digest = hasher.digestHex();
      return sendComplete(activeCallId, activeInputId, idempotencyKey, digest, totalBytes, nextPartNumber - 1);
    },

    async uploadFile(callId, file, opts): Promise<CompletedInputResponse> {
      const reserved = await this.reserveInput({
        callId,
        attemptId: opts.attemptId ?? crypto.randomUUID(),
        sourceKind: "media",
        consentConfirmed: opts.consentConfirmed,
        ...(opts.contentType !== undefined ? { contentType: opts.contentType } : {}),
      });
      if (reserved.status === "sealed") {
        return { input_id: reserved.input_id, status: "sealed" };
      }
      let offset = 0;
      // eslint-disable-next-line no-restricted-syntax -- Slices local file sequentially until file end is reached.
      while (offset < file.size) {
        const end = Math.min(file.size, offset + partSize);
        await this.appendBlob(file.slice(offset, end));
        if (queuedPartBytes >= maxQueuedBytes - partSize) {
          await waitDrained();
        }
        offset = end;
      }
      return this.flushAndComplete();
    },

    async resumeFile(callId, inputId, file): Promise<CompletedInputResponse> {
      const response = await fetchFn(`/api/engine/weekly-calls/${callId}/inputs/${inputId}/parts`, {
        method: "GET",
        credentials: "same-origin",
        headers: { "x-carr-csrf": options.csrfToken },
      });
      const json = await parseJsonRecord(response);
      if (!response.ok || !Array.isArray(json.parts)) {
        throw new Error("Could not load previous upload progress.");
      }
      const confirmed: { number: number; sha256: string; byte_count: number }[] = [];
      for (const item of json.parts) {
        if (
          isRecord(item) &&
          typeof item.number === "number" &&
          typeof item.sha256 === "string" &&
          typeof item.byte_count === "number" &&
          typeof item.etag === "string" &&
          item.etag.length > 0
        ) {
          confirmed.push({ number: item.number, sha256: item.sha256, byte_count: item.byte_count });
        }
      }
      confirmed.sort((a, b) => a.number - b.number);

      resetStreamState(callId, inputId);
      let offset = 0;
      // eslint-disable-next-line no-restricted-syntax -- Verifies confirmed server prefix parts until confirmed list ends.
      for (let i = 0; i < confirmed.length; i += 1) {
        const part = confirmed[i];
        if (!part || part.number !== i + 1) {
          throw new Error("Previous upload has a gap and cannot resume cleanly. Start a new upload.");
        }
        if (offset + part.byte_count > file.size) {
          throw new Error("Selected file prefix does not match the earlier upload.");
        }
        const sliceBytes = new Uint8Array(await file.slice(offset, offset + part.byte_count).arrayBuffer());
        if (sha256Hex(sliceBytes) !== part.sha256) {
          throw new Error("Selected file prefix does not match the earlier upload.");
        }
        hasher.update(sliceBytes);
        offset += part.byte_count;
        totalBytes += part.byte_count;
        uploadedBytes += part.byte_count;
        uploadedParts += 1;
        nextPartNumber = part.number + 1;
      }

      // eslint-disable-next-line no-restricted-syntax -- Slices remaining local file sequentially until file end is reached.
      while (offset < file.size) {
        const end = Math.min(file.size, offset + partSize);
        await this.appendBlob(file.slice(offset, end));
        if (queuedPartBytes >= maxQueuedBytes - partSize) {
          await waitDrained();
        }
        offset = end;
      }
      return this.flushAndComplete();
    },

    async sendRecordingCommand(callId, inputId, action, signal): Promise<RecordingCommandResponse> {
      const response = await fetchFn(`/api/engine/weekly-calls/${callId}/inputs/${inputId}/recording`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-carr-csrf": options.csrfToken,
        },
        body: JSON.stringify({ action }),
        ...(signal ? { signal } : {}),
      });
      const json = await parseJsonRecord(response);
      if (response.status === 409 && json.reason === "stop_requested") {
        return {
          input_id: inputId,
          status: "stop_requested",
          recorder_until: null,
          stop_requested: true,
        };
      }
      if (!response.ok) {
        throw new RecordingCommandError(
          typeof json.hint === "string" ? json.hint : `Recording update failed (${response.status}).`,
          response.status,
          typeof json.reason === "string" ? json.reason : null,
        );
      }
      return {
        input_id: typeof json.input_id === "string" ? json.input_id : inputId,
        status: typeof json.status === "string" ? json.status : "open",
        recorder_until: typeof json.recorder_until === "string" ? json.recorder_until : null,
        stop_requested: json.stop_requested === true,
      };
    },

    async discard(callId, inputId, idempotencyKey = crypto.randomUUID()): Promise<void> {
      controller.abort();
      await fetchFn(`/api/engine/weekly-calls/${callId}/inputs/${inputId}/discard`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-carr-csrf": options.csrfToken,
        },
        body: JSON.stringify({ idempotency_key: idempotencyKey }),
      });
    },

    abort(): void {
      controller.abort();
    },
  };
}
