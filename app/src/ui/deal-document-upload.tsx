import { type FormEvent, type RefObject, useId, useRef, useState } from "react";
import {
  currentVersions,
  type DocumentKind,
  documentKindFromName,
  documentKinds,
  localFileBytes,
  revisionCandidate,
} from "../../../shared/document-intake.ts";
import type { FiledDocumentReceipt } from "../../../shared/documents.ts";

type DealDocument = {
  id: string;
  name: string;
  kind: string | null;
  version: number;
  supersedes_id?: string | null;
  content_type?: string;
};
type Selection = { file: File; kind: DocumentKind; replaces: string };
type Attempt = Selection & { key: string };
export type DealDocumentUploadProps = {
  dealId: string;
  documents: DealDocument[];
  request(path: string, init: RequestInit): Promise<Response>;
  refreshDocuments(): Promise<DealDocument[]>;
};

const sizeLimit = 25 * 1024 * 1024;
export const fileExtensions = [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx"];
const unknownOutcome = "Could not confirm the upload. Try again.";
export const documentRefusalMessages = new Map([
  ["key_reuse", "The upload changed before it could be confirmed. Try again."],
  [
    "predecessor_not_found",
    "The document you chose to replace is no longer on this deal. Refresh the deal and choose again.",
  ],
  ["predecessor_kind_differs", "Choose a document of the same type to replace."],
  ["predecessor_replaced", "That version already has a replacement. Refresh the deal and choose a newer version."],
  ["file_not_uploaded", "The file upload did not finish. Try again."],
  ["not_found", "This deal could not be found. Return to Deals and open it again."],
  ["invalid_field_value", "Check the file name and document type, then try again."],
  ["unsupported_file", "Choose a PDF, Word, Excel or PowerPoint file."],
  ["too_large", "Choose a file no larger than 25 MB."],
  ["length_required", "Choose a file that is not empty."],
  ["sha256_mismatch", "The file changed during upload. Choose it again."],
  [
    "cloud_only",
    "This file is not on this computer yet. If it is in OneDrive or iCloud, open it once so it downloads, then choose it again.",
  ],
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}

type FilingRecord =
  | { kind: "deal"; id: string; conversationId?: string }
  | { kind: "lead"; id: string; conversationId: string };

function isFiledDocument(body: unknown, dealId: string): body is FiledDocumentReceipt<"deal"> {
  return isRecord(body) && typeof body.document_id === "string" && body.deal_id === dealId;
}

export async function sendDocument(
  record: FilingRecord,
  request: DealDocumentUploadProps["request"],
  attempt: Attempt,
  signal: AbortSignal,
) {
  const { file, kind, replaces, key } = attempt;
  const bytes = await localFileBytes(file);
  if (!bytes) return { response: Response.json({ error: "cloud_only" }, { status: 422 }), filing: false };
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  signal.throwIfAborted();
  const upload = await request(`/api/engine/files/${sha256}${record.kind === "lead" ? "?record=lead" : ""}`, {
    method: "PUT",
    body: bytes,
    headers: { "content-type": "application/octet-stream" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  });
  if (!upload.ok) return { response: upload, filing: false };
  signal.throwIfAborted();
  const response = await request(`/api/engine/${record.kind}s/${encodeURIComponent(record.id)}/documents`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      idempotency_key: key,
      sha256,
      name: file.name.trim(),
      kind,
      ...(replaces ? { supersedes_id: replaces } : {}),
      ...(record.conversationId && { conversation_id: record.conversationId }),
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  return { response, filing: true };
}

export function fileRefusal(file: File) {
  if (!file.size) return documentRefusalMessages.get("length_required");
  if (file.size > sizeLimit) return documentRefusalMessages.get("too_large");
  const name = file.name.trim().toLowerCase();
  if (!name) return "Choose a file with a name.";
  if (!fileExtensions.some((extension) => name.endsWith(extension)))
    return documentRefusalMessages.get("unsupported_file");
}

export function DealDocumentUpload(
  props: DealDocumentUploadProps & { signal: AbortSignal; fileInput: RefObject<HTMLInputElement | null> },
) {
  const [kind, setKind] = useState<DocumentKind | "">("");
  const [replaces, setReplaces] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [fileName, setFileName] = useState("");
  const [dragging, setDragging] = useState(false);
  const attempt = useRef<Attempt | null>(null);
  const { fileInput } = props;
  const fileHint = useId();
  const chosen = useId();
  const candidates = currentVersions(props.documents).filter((document) => document.kind === kind);
  function choose() {
    const name = fileInput.current?.files?.[0]?.name ?? "";
    setFileName(name);
    setMessage("");
    if (!name || busy) return;
    const suggested = kind || documentKindFromName(name);
    setKind(suggested);
    setReplaces(revisionCandidate({ name, kind: suggested }, props.documents)?.id ?? "");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = fileInput.current?.files?.[0];
    if (busy || !file || !kind) return;
    const refusal = fileRefusal(file);
    if (refusal) {
      setMessage(refusal);
      return;
    }
    const previous = attempt.current;
    attempt.current =
      previous?.file === file && previous.kind === kind && previous.replaces === replaces
        ? previous
        : { file, kind, replaces, key: crypto.randomUUID() };
    setBusy(true);
    setMessage("Uploading…");
    try {
      const { response, filing } = await sendDocument(
        { kind: "deal", id: props.dealId },
        props.request,
        attempt.current,
        props.signal,
      );
      const body: unknown = await response.json().catch(() => null);
      if (props.signal.aborted) return;
      if (filing && response.ok && isFiledDocument(body, props.dealId)) {
        attempt.current = null;
        if (fileInput.current) fileInput.current.value = "";
        setFileName("");
        setKind("");
        setReplaces("");
        const documents = await props.refreshDocuments();
        if (!props.signal.aborted)
          setMessage(
            documents.some((document) => document.id === body.document_id)
              ? "Document added."
              : "Document added. Refresh the deal to see it.",
          );
      } else {
        const error = isRecord(body) && typeof body.error === "string" ? body.error : "";
        if (error === "key_reuse") attempt.current = null;
        if (error === "already_filed" && isRecord(body)) {
          const match = (documents: DealDocument[]) => documents.find((document) => document.id === body.document_id);
          const existing = match(props.documents) ?? match(await props.refreshDocuments());
          if (!props.signal.aborted)
            setMessage(
              existing
                ? `This file is already on this deal as ${existing.name}.`
                : "This file is already on this deal.",
            );
        } else {
          setMessage(
            !filing && error === "not_found" ? unknownOutcome : (documentRefusalMessages.get(error) ?? unknownOutcome),
          );
        }
      }
    } catch {
      if (!props.signal.aborted) setMessage(unknownOutcome);
    } finally {
      if (!props.signal.aborted) setBusy(false);
    }
  }

  return (
    <form className="deal-update-form deal-document-upload" onSubmit={(event) => void submit(event)}>
      <label
        className="deal-file-drop"
        data-dragging={dragging || undefined}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          if (!busy) setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
            setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const input = fileInput.current;
          const { files } = event.dataTransfer;
          if (busy || !input || !files.length) return;
          if (files.length > 1) {
            setMessage("Drop one file at a time.");
            return;
          }
          input.files = files;
          choose();
        }}
      >
        <input
          ref={fileInput}
          className="sr-only"
          type="file"
          accept={fileExtensions.join(",")}
          aria-label="File"
          aria-describedby={`${chosen} ${fileHint}`}
          onChange={choose}
          required
          disabled={busy}
        />
        <strong id={chosen}>{fileName || "Drop a file here or choose one"}</strong>
        <small id={fileHint}>PDF, Word, Excel or PowerPoint · Up to 25 MB</small>
      </label>
      <label>
        Document type
        <select
          required
          value={kind}
          disabled={busy}
          onChange={(event) => {
            setKind(documentKinds.find(([slug]) => slug === event.target.value)?.[0] ?? "");
            setReplaces("");
          }}
        >
          <option value="">Choose a type</option>
          {documentKinds.map(([slug, label]) => (
            <option key={slug} value={slug}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {candidates.length > 0 && (
        <label>
          Replaces
          <select value={replaces} disabled={busy} onChange={(event) => setReplaces(event.target.value)}>
            <option value="">None</option>
            {candidates.map((document) => (
              <option key={document.id} value={document.id}>
                {document.name} · Version {document.version}
              </option>
            ))}
          </select>
        </label>
      )}
      <button className={fileName && kind ? "btn btn-primary" : "btn"} type="submit" disabled={busy}>
        Upload to this deal
      </button>
      <p role="status">{message}</p>
    </form>
  );
}
