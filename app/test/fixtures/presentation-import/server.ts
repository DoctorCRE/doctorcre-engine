import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import type {
  CandidateInput,
  EvidenceRef,
  PresentationCommand,
  PresentationDraft,
} from "../../../../shared/presentation-wire.ts";

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A solid PNG whose size follows the requested crop. */
export function png(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const scanline = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x7f)]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => scanline));
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(pixels)),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}

type Document = { id: string; deal: string; sha256: string; kind: string; name: string };
type Crop = { id: string; deal: string; documentId: string; bytes: Uint8Array; metadata: Record<string, unknown> };

const validBox = ({ x, y, width, height }: { x: number; y: number; width: number; height: number }) =>
  x >= 0 && y >= 0 && width > 0 && height > 0 && Math.max(x, y, width, height) <= 20_000;
const refuse = (field: string) => Response.json({ error: "invalid_field_value", fields: [field] }, { status: 422 });
const documentsOf = (evidence: EvidenceRef[]) =>
  evidence.flatMap((source) => (source.kind !== "research" && source.documentId ? [source.documentId] : []));
const evidenceOf = ({ source, facts }: CandidateInput) => [
  source,
  ...Object.values(facts).flatMap((fact) =>
    !fact || fact.state === "unknown"
      ? []
      : fact.state === "sourced"
        ? fact.evidence
        : fact.choices.flatMap(({ evidence }) => evidence),
  ),
];

/** Follows Slice 1's PartnerApp document, crop and candidate import checks for one signed-in partner. */
export function partnerApp() {
  const uploads = new Map<string, Uint8Array>();
  const documents = new Map<string, Document>();
  const crops = new Map<string, Crop>();
  const drafts = new Map<string, PresentationDraft>();
  const commands: PresentationCommand[] = [];
  const draftOf = (deal: string) =>
    drafts.get(deal) ?? {
      revision: 0,
      presentation: { candidates: {}, websiteOrder: [], brand: { kind: "practice" as const } },
      properties: [],
    };

  function stage(deal: string, command: PresentationCommand) {
    if (command.command !== "stageCandidates") return refuse("command");
    const draft = structuredClone(draftOf(deal));
    if (command.baseRevision !== draft.revision) return Response.json({ error: "version_conflict" }, { status: 409 });
    for (const candidate of command.batch.candidates) {
      const evidence = evidenceOf(candidate);
      for (const source of evidence) {
        if (source.kind === "research" || !source.documentId) continue;
        if (source.kind === "listing" && source.bounds && !validBox(source.bounds)) return refuse("evidence");
        const document = documents.get(source.documentId);
        if (document?.deal !== deal || (source.kind === "listing" && document.sha256 !== source.digest))
          return refuse("evidence");
      }
      const files = new Set(documentsOf(evidence));
      for (const { cropId, approval } of candidate.media) {
        const crop = crops.get(cropId);
        if (approval !== "held" || crop?.deal !== deal || !files.has(crop.documentId)) return refuse("media");
      }
      const id = crypto.randomUUID();
      draft.presentation.candidates[id] = { ...candidate, id };
      draft.presentation.websiteOrder.push(id);
    }
    commands.push(command);
    draft.revision += 1;
    drafts.set(deal, draft);
    return Response.json({ revision: draft.revision, presentation: draft.presentation });
  }

  async function fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const method = init.method ?? "GET";
    const file = /^\/api\/engine\/files\/([a-f0-9]{64})$/.exec(path);
    if (file?.[1] && method === "PUT") {
      const bytes = new Uint8Array(
        init.body instanceof ArrayBuffer ? init.body : await new Response(init.body).arrayBuffer(),
      );
      if (sha256(bytes) !== file[1]) return Response.json({ error: "sha256_mismatch" }, { status: 422 });
      uploads.set(file[1], bytes);
      return new Response(null, { status: 201 });
    }
    const filing = /^\/api\/engine\/deals\/([^/]+)\/documents$/.exec(path);
    if (filing?.[1] && method === "POST") {
      const body = JSON.parse(String(init.body));
      if (!uploads.has(body.sha256)) return Response.json({ error: "file_not_uploaded" }, { status: 409 });
      const prior = [...documents.values()].find(({ deal, sha256 }) => deal === filing[1] && sha256 === body.sha256);
      if (prior)
        return prior.name === body.name && prior.kind === body.kind
          ? Response.json({ document_id: prior.id, deal_id: filing[1] })
          : Response.json({ error: "already_filed", document_id: prior.id }, { status: 409 });
      const id = crypto.randomUUID();
      documents.set(id, { id, deal: filing[1], sha256: body.sha256, kind: body.kind, name: body.name });
      return Response.json({ document_id: id, deal_id: filing[1] }, { status: 201 });
    }
    const draft = /^\/api\/engine\/deals\/([^/]+)\/presentation$/.exec(path);
    if (draft?.[1]) {
      if (method === "GET") return Response.json(draftOf(draft[1]));
      return stage(draft[1], JSON.parse(String(init.body)));
    }
    const crop = /^\/api\/engine\/deals\/([^/]+)\/presentation\/crops(?:\/([^/]+))?$/.exec(path);
    if (crop?.[1] && method === "POST" && init.body instanceof FormData) {
      const metadata = JSON.parse(String(init.body.get("metadata")));
      const image = init.body.get("image");
      if (!(image instanceof File)) return refuse("crop");
      const bytes = new Uint8Array(await image.arrayBuffer());
      const document = documents.get(metadata.documentId);
      if (document?.deal !== crop[1] || document.sha256 !== metadata.documentDigest) return refuse("documentId");
      if (sha256(bytes) !== metadata.sha256 || bytes.length !== metadata.bytes || image.type !== metadata.contentType)
        return refuse("image");
      const { x, y, width, height } = metadata.bounds;
      if (!validBox(metadata.bounds) || x + width > metadata.pageWidth || y + height > metadata.pageHeight)
        return refuse("metadata");
      const id = crypto.randomUUID();
      crops.set(id, { id, deal: crop[1], documentId: document.id, bytes, metadata });
      return Response.json({ ...metadata, cropId: id }, { status: 201 });
    }
    if (crop?.[1] && crop[2] && method === "GET") {
      const stored = crops.get(crop[2]);
      if (stored?.deal !== crop[1]) return Response.json({ error: "not_found" }, { status: 404 });
      return new Response(new Blob([stored.bytes.slice()]), {
        headers: { "content-type": String(stored.metadata.contentType) },
      });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  return { fetch, documents, crops, commands, draftOf };
}
