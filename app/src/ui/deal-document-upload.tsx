import { useEffect, useId, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { type DocumentKind, documentKinds, localFileBytes } from "../../../shared/document-intake.ts";
import type { FiledDocumentReceipt } from "../../../shared/documents.ts";
import {
  candidateFor,
  type DealDocument,
  isPending,
  type SendOutcome,
  type UploadItem,
  type UploadQueue,
  type UploadState,
  type UploadStep,
  unknownOutcome,
} from "./deal-upload-queue.ts";
import { droppedFiles, pickedFiles } from "./dropped-files.ts";

type Attempt = Pick<UploadItem, "file" | "kind" | "replaces" | "key">;
export type DealDocumentUploadProps = {
  dealId: string;
  dealKind?: string | null | undefined;
  documents: DealDocument[];
  request(path: string, init: RequestInit): Promise<Response>;
  refreshDocuments(): Promise<DealDocument[]>;
};

const sizeLimit = 25 * 1024 * 1024;
export const fileExtensions = [".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx"];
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
// Trying these again sends the same refusal back; the partner has to choose a different file or document.
const finalRefusals = new Set([
  "not_found",
  "predecessor_not_found",
  "predecessor_kind_differs",
  "predecessor_replaced",
  "invalid_field_value",
  "unsupported_file",
  "too_large",
  "length_required",
  "cloud_only",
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
  onStep?: (step: UploadStep) => void,
) {
  const { file, kind, replaces, key } = attempt;
  const bytes = await localFileBytes(file);
  if (!bytes) return { response: Response.json({ error: "cloud_only" }, { status: 422 }), filing: false };
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const sha256 = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  signal.throwIfAborted();
  onStep?.("uploading");
  const upload = await request(`/api/engine/files/${sha256}${record.kind === "lead" ? "?record=lead" : ""}`, {
    method: "PUT",
    body: bytes,
    headers: { "content-type": "application/octet-stream" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  });
  if (!upload.ok) return { response: upload, filing: false };
  signal.throwIfAborted();
  onStep?.("filing");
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

/** One file to this deal, read as the queue needs it: filed, already here, refused, or worth another try. */
export async function fileDealDocument(
  { dealId, request }: Pick<DealDocumentUploadProps, "dealId" | "request">,
  attempt: Attempt,
  signal: AbortSignal,
  onStep: (step: UploadStep) => void,
): Promise<SendOutcome> {
  let sent: Awaited<ReturnType<typeof sendDocument>>;
  try {
    sent = await sendDocument({ kind: "deal", id: dealId }, request, attempt, signal, onStep);
  } catch (error) {
    if (signal.aborted) throw error;
    return { kind: "transient", message: unknownOutcome };
  }
  const { response, filing } = sent;
  const body: unknown = await response.json().catch(() => null);
  signal.throwIfAborted();
  if (filing && response.ok && isFiledDocument(body, dealId)) return { kind: "added", documentId: body.document_id };
  if (response.status >= 500) return { kind: "transient", message: unknownOutcome };
  const error = isRecord(body) && typeof body.error === "string" ? body.error : "";
  if (error === "already_filed")
    return {
      kind: "already",
      documentId: isRecord(body) && typeof body.document_id === "string" ? body.document_id : undefined,
    };
  const known = filing || error !== "not_found";
  return {
    kind: "refused",
    message: (known && documentRefusalMessages.get(error)) || unknownOutcome,
    final: known && finalRefusals.has(error),
    renewKey: error === "key_reuse",
  };
}

export function fileRefusal(file: File) {
  if (!file.size) return documentRefusalMessages.get("length_required");
  if (file.size > sizeLimit) return documentRefusalMessages.get("too_large");
  const name = file.name.trim().toLowerCase();
  if (!name) return "Choose a file with a name.";
  if (!fileExtensions.some((extension) => name.endsWith(extension)))
    return documentRefusalMessages.get("unsupported_file");
}

const kindLabels = new Map<string, string>(documentKinds);
const steps: Record<UploadStep, string> = { checking: "Checking", uploading: "Uploading", filing: "Filing" };
const stepOrder: UploadStep[] = ["checking", "uploading", "filing"];
// The fields where a paste means text, not a file for this deal.
const typingFields =
  "textarea, select, [contenteditable], input:not([type='file'], [type='checkbox'], [type='button'])";

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function status(state: UploadState, documents: DealDocument[]) {
  switch (state.phase) {
    case "queued":
      return "Queued";
    case "choice":
      return "Needs choice";
    case "sending":
      return steps[state.step];
    case "added":
      return "Added";
    case "already": {
      const name = documents.find((document) => document.id === state.documentId)?.name;
      return name ? `Already on this deal as ${name}` : "Already on this deal";
    }
    case "repeated":
      return "Already in this upload";
    case "failed":
      return state.message;
    case "cancelled":
      return "Cancelled";
  }
}

function summary(items: UploadItem[]) {
  const count = (phase: UploadState["phase"]) => items.filter((item) => item.state.phase === phase).length;
  const active = count("queued") + count("sending");
  const choices = count("choice");
  const finished = items.length - active - choices;
  const parts = [
    choices && `${choices} ${choices === 1 ? "needs" : "need"} a choice`,
    count("added") && `${count("added")} added`,
    count("already") && `${count("already")} already on this deal`,
    count("repeated") && `${count("repeated")} skipped`,
    count("failed") && `${count("failed")} failed`,
    count("cancelled") && `${count("cancelled")} cancelled`,
  ].filter((part) => typeof part === "string");
  if (!active) return parts.join(" · ");
  return [`Uploading… ${finished} of ${items.length} done`, ...parts.slice(0, choices ? 1 : 0)].join(" · ");
}

const kindFromValue = (value: string) => documentKinds.find(([slug]) => slug === value)?.[0];
const kindOptions = documentKinds.map(([slug, label]) => (
  <option key={slug} value={slug}>
    {label}
  </option>
));

function UploadRow({
  item,
  queue,
  documents,
  everyConflict,
}: {
  item: UploadItem;
  queue: UploadQueue;
  documents: DealDocument[];
  everyConflict: boolean;
}) {
  const { state, file } = item;
  const name = file.name;
  const candidate = state.phase === "choice" ? candidateFor(item, documents) : undefined;
  return (
    <li data-phase={state.phase}>
      <div className="deal-upload-file">
        <strong title={item.folder ? `${item.folder}/${name}` : name}>{name}</strong>
        <small>{[item.folder && `In ${item.folder}`, fileSize(file.size)].filter(Boolean).join(" · ")}</small>
      </div>
      {state.phase === "queued" || state.phase === "choice" ? (
        <select
          aria-label={`Type for ${name}`}
          value={item.kind}
          onChange={(event) => {
            const kind = kindFromValue(event.target.value);
            if (kind) queue.setKind(item.id, kind);
          }}
        >
          {kindOptions}
        </select>
      ) : (
        <span className="deal-upload-kind">{kindLabels.get(item.kind)}</span>
      )}
      <span className="deal-upload-status">
        {status(state, documents)}
        {state.phase === "sending" && (
          <progress
            max={stepOrder.length}
            value={stepOrder.indexOf(state.step) + 1}
            aria-label={`${steps[state.step]} ${name}`}
          />
        )}
      </span>
      <span className="deal-upload-actions">
        {state.phase === "queued" && (
          <button
            type="button"
            className="btn btn-quiet"
            aria-label={`Change ${name}`}
            onClick={() => queue.edit(item.id)}
          >
            Change
          </button>
        )}
        {state.phase === "failed" && !state.final && (
          <button
            type="button"
            className="btn btn-quiet"
            aria-label={`Retry ${name}`}
            onClick={() => queue.resend(new Set([item.id]))}
          >
            Retry
          </button>
        )}
        {isPending(item) && (
          <button
            type="button"
            className="btn btn-quiet"
            aria-label={`Cancel ${name}`}
            onClick={() => queue.cancel(item.id)}
          >
            Cancel
          </button>
        )}
      </span>
      {state.phase === "choice" && (
        <span className="deal-upload-choice">
          {candidate && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => queue.choose(item.id, "replace", everyConflict)}
            >
              <span>
                Replace {candidate.name} v{candidate.version}
              </span>
            </button>
          )}
          <button type="button" className="btn" onClick={() => queue.choose(item.id, "new", everyConflict)}>
            Add as new file
          </button>
        </span>
      )}
    </li>
  );
}

function UploadTray({
  queue,
  items,
  documents,
}: {
  queue: UploadQueue;
  items: UploadItem[];
  documents: DealDocument[];
}) {
  const [everyConflict, setEveryConflict] = useState(false);
  const [hidden, setHidden] = useState(false);
  const list = useId();
  const choices = items.filter((item) => item.state.phase === "choice").length;
  const failed = items.filter((item) => item.state.phase === "failed" && !item.state.final);
  const finished = items.some((item) => !isPending(item));
  return (
    <section className="deal-upload-queue" aria-label="Upload queue">
      <header>
        <p role="status">{summary(items)}</p>
        {choices > 1 && (
          <label>
            <input
              type="checkbox"
              checked={everyConflict}
              onChange={(event) => setEveryConflict(event.target.checked)}
            />
            Apply to all conflicts
          </label>
        )}
        {failed.length > 0 && (
          <button type="button" className="btn" onClick={() => queue.resend(new Set(failed.map(({ id }) => id)))}>
            Retry all failed
          </button>
        )}
        {finished && (
          <button type="button" className="btn btn-quiet" onClick={queue.clearFinished}>
            Clear finished
          </button>
        )}
        <button
          type="button"
          className="btn btn-quiet"
          aria-expanded={!hidden}
          aria-controls={list}
          onClick={() => setHidden(!hidden)}
        >
          {hidden ? "Show files" : "Hide files"}
        </button>
      </header>
      <ul id={list} hidden={hidden}>
        {items.map((item) => (
          <UploadRow key={item.id} item={item} queue={queue} documents={documents} everyConflict={everyConflict} />
        ))}
      </ul>
    </section>
  );
}

export function DealDocumentUpload({ queue, dropTarget }: { queue: UploadQueue; dropTarget: HTMLElement }) {
  const { items, documents } = useSyncExternalStore(queue.subscribe, queue.snapshot);
  const [kind, setKind] = useState<DocumentKind | "">("");
  const [dragging, setDragging] = useState(false);
  const hint = useId();

  useEffect(() => {
    let depth = 0;
    const carriesFiles = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes("Files"));
    function enter(event: DragEvent) {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth++;
      setDragging(true);
    }
    function over(event: DragEvent) {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    }
    function leave(event: DragEvent) {
      if (!carriesFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    }
    function drop(event: DragEvent) {
      depth = 0;
      setDragging(false);
      if (!event.dataTransfer || !carriesFiles(event)) return;
      event.preventDefault();
      void droppedFiles(event.dataTransfer).then((files) => queue.add(files, kind));
    }
    const page = dropTarget.ownerDocument;
    // Paste goes to whatever has focus, often the tab button or the page body, so the whole page listens.
    function paste(event: ClipboardEvent) {
      const files = event.clipboardData?.files;
      if (!files?.length || dropTarget.hidden || page.querySelector("dialog[open]")) return;
      if (event.target instanceof Element && event.target.closest(typingFields)) return;
      event.preventDefault();
      queue.add(pickedFiles(files), kind);
    }
    dropTarget.addEventListener("dragenter", enter);
    dropTarget.addEventListener("dragover", over);
    dropTarget.addEventListener("dragleave", leave);
    dropTarget.addEventListener("drop", drop);
    page.addEventListener("paste", paste);
    return () => {
      dropTarget.removeEventListener("dragenter", enter);
      dropTarget.removeEventListener("dragover", over);
      dropTarget.removeEventListener("dragleave", leave);
      dropTarget.removeEventListener("drop", drop);
      page.removeEventListener("paste", paste);
    };
  }, [dropTarget, queue, kind]);

  return (
    <>
      {items.length > 0 && <UploadTray queue={queue} items={items} documents={documents} />}
      <div className="deal-update-form deal-document-upload">
        <label className="deal-file-drop" data-dragging={dragging || undefined}>
          <input
            className="sr-only"
            type="file"
            multiple
            accept={fileExtensions.join(",")}
            aria-label="Files"
            aria-describedby={hint}
            onChange={(event) => {
              queue.add(pickedFiles(event.target.files ?? []), kind);
              event.target.value = "";
            }}
          />
          <strong>Drop files or folders here, or choose files</strong>
          <small id={hint}>PDF, Word, Excel or PowerPoint · Up to 25 MB each</small>
        </label>
        <label>
          Document type
          <select value={kind} onChange={(event) => setKind(kindFromValue(event.target.value) ?? "")}>
            <option value="">Auto-detect</option>
            {kindOptions}
          </select>
        </label>
      </div>
      {dragging &&
        createPortal(
          <div className="deal-drop-overlay" aria-hidden="true">
            <p>Drop files or folders to upload to this deal</p>
          </div>,
          dropTarget,
        )}
    </>
  );
}
