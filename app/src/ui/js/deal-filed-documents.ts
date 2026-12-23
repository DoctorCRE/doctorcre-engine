import { dom } from "../dom.ts";
import { readWithDeadline } from "./current-read.ts";
import { sourceTime as defaultSourceTime } from "./email-source-line.ts";
import type { DealDocumentRow } from "./local-deals-model.ts";
import {
  privateSession as defaultPrivateSession,
  sessionFetch as defaultSessionFetch,
  type PrivateSessionHandle,
  type SessionFetch,
} from "./private-session.ts";

type FiledDocumentsPorts = {
  document: Document;
  documentView: (scope: string) => string;
  documentThumb: (document: Document, name: string, thumbnailUrl: unknown) => Node;
  sourceTime?: ((occurredAt: unknown) => string) | undefined;
};

type ClauseCommentsRequestPorts = {
  privateSession?: (() => Pick<PrivateSessionHandle, "revoked" | "fetch"> | null) | undefined;
  sessionFetch?: SessionFetch | undefined;
};

type FiledDocumentDetail = {
  deal: { id: string };
  documents: readonly DealDocumentRow[];
};

type FiledDocumentWindow = {
  location: { readonly href: string };
  history: { readonly state: unknown; back(): void };
};

type MountedDocumentTextViewer = {
  dispose(): void;
};

export type FiledDocumentTextViewerOptions = {
  dealId: string;
  documentId: string;
  filename: string;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  initialExtraction?: unknown;
  initialExtractionId?: string | null | undefined;
  initialPage?: number | undefined;
  hideHeader?: boolean | undefined;
  onClose(): void;
  onNoteFiled?: (() => void) | undefined;
};

type DocumentTextViewerModule = {
  mountEngineDocumentTextViewer(element: Element, options: FiledDocumentTextViewerOptions): MountedDocumentTextViewer;
};

export type OpenFiledDocumentTextOptions = {
  documentId: string | null | undefined;
  fromHistory?: boolean | undefined;
  initialExtractionId?: string | null | undefined;
  initialPage?: number | undefined;
  fromUrl?: boolean | undefined;
};

type OpenFiledDocumentTextPorts = {
  document: Document;
  window: FiledDocumentWindow;
  detail: FiledDocumentDetail | null | undefined;
  workspaceTab: string;
  panelBody: ParentNode | null | undefined;
  documentsHost: HTMLElement | null | undefined;
  analysisHost: HTMLElement | null | undefined;
  selectWorkspaceTab: (id: string) => void;
  writeWorkspaceHistory: (data: unknown, url: string | URL, push?: boolean) => void;
  onNoteFiled: () => void;
  request?: ((path: string, init?: RequestInit) => Promise<Response>) | undefined;
  loadViewer: () => Promise<DocumentTextViewerModule>;
};

const readField = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;

function requiredChild<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const child = root.querySelector<T>(selector);
  if (!child) throw new TypeError(`Missing ${selector}`);
  return child;
}

function hasExtractionMetadata(value: unknown): boolean {
  return Boolean(
    value &&
      typeof value === "object" &&
      "extraction_id" in value &&
      typeof readField(value, "document_id") === "string" &&
      typeof readField(value, "content_hash") === "string",
  );
}

function nextHistoryState(state: unknown, documentId: string): Record<string, unknown> {
  return typeof state === "object" && state !== null
    ? { ...state, doctorcreDocumentText: documentId }
    : { doctorcreDocumentText: documentId };
}

function cleanDocumentUrl(href: string): URL {
  const cleaned = new URL(href);
  for (const key of ["document", "extraction", "page"]) cleaned.searchParams.delete(key);
  return cleaned;
}

function buildDocumentTextDialog(document: Document, filename: string) {
  const { el, fragment } = dom(document);
  const dialog = document.createElement("dialog");
  dialog.className = "dialog deal-dialog deal-document-text";
  dialog.setAttribute("aria-labelledby", "filed-document-text-title");
  dialog.replaceChildren(
    fragment(
      el(
        "article",
        null,
        el(
          "header",
          null,
          el("h2", { id: "filed-document-text-title" }, filename),
          el("button", { class: "btn icon-btn", type: "button", "aria-label": "Close document text" }, "×"),
        ),
        el(
          "div",
          { class: "dialog-body" },
          el("p", { role: "status" }),
          el("button", { class: "btn", type: "button", hidden: "" }, "Retry"),
          el("div", { "data-clause-viewer-host": "" }),
        ),
      ),
    ),
  );
  return {
    dialog,
    status: requiredChild<HTMLParagraphElement>(dialog, '[role="status"]'),
    reloadButton: requiredChild<HTMLButtonElement>(dialog, ".dialog-body button"),
    viewerHost: requiredChild<HTMLDivElement>(dialog, "[data-clause-viewer-host]"),
    close: requiredChild<HTMLButtonElement>(dialog, "header button"),
  };
}

function renderDocumentTextPages(document: Document, status: Element, reloadButton: Element, result: unknown): void {
  const pages: unknown = readField(result, "pages");
  if (!Array.isArray(pages) || !pages.every((page): page is string => typeof page === "string")) {
    throw Error("Invalid document text");
  }
  status.textContent = pages.length ? "" : "No text found in this file.";
  for (const [index, text] of pages.entries()) {
    const page = document.createElement("section");
    const heading = document.createElement("h3");
    heading.textContent = `Page ${index + 1}`;
    page.setAttribute("aria-label", heading.textContent);
    const content = document.createElement("pre");
    content.textContent = text;
    page.append(heading, content);
    reloadButton.before(page);
  }
}

type FiledDocument = DealDocumentRow & { content_type?: string | null | undefined };

// The Engine reads no text out of pictures, so they get no Open text.
const PICTURE_NAME = /\.(?:png|jpe?g|webp|gif|svg|bmp|tiff?|heic|heif|avif|ico)$/i;
const isPicture = ({ name, content_type }: FiledDocument) =>
  /^image\//i.test(content_type ?? "") || PICTURE_NAME.test(name);

// Filed files show as picture cards by default; List keeps the compact rows.
export function filedDocumentsHtml(
  documents: readonly FiledDocument[],
  { document, documentView, documentThumb, sourceTime = defaultSourceTime }: FiledDocumentsPorts,
): HTMLUListElement | HTMLParagraphElement {
  const { el } = dom(document);
  const scope = "deal-documents";
  if (!documents.length) return el("p", null, "No documents filed for this deal.");
  return el(
    "ul",
    { class: "deal-document-list", "data-document-list": scope, "data-document-view": documentView(scope) },
    documents.map((file) => {
      const version = `Version ${file.version}`;
      const stamped = file.prepared_at ? sourceTime(file.prepared_at).replace(/\s+(AM|PM)\b/g, "\u00A0$1") : "";
      const comma = stamped.lastIndexOf(", ");
      const meta =
        comma > 0
          ? [
              el("span", { class: "deal-doc-meta-date" }, `${version} · ${stamped.slice(0, comma)}`),
              el("span", { class: "deal-doc-meta-sep" }, ", "),
              el("span", { class: "deal-doc-meta-time" }, stamped.slice(comma + 2)),
            ]
          : [version, stamped ? ` · ${stamped}` : ""];
      return el(
        "li",
        null,
        documentThumb(document, file.name, file.thumbnail_url),
        el(
          "h3",
          null,
          el(
            "a",
            {
              href: `/api/engine/documents/${encodeURIComponent(file.id)}`,
              "aria-label": `${file.name}, ${version}`,
              "data-detail-focus": `file-${file.id}`,
            },
            file.name,
          ),
        ),
        el("p", { class: "deal-doc-meta" }, ...meta),
        isPicture(file)
          ? ""
          : el(
              "button",
              {
                class: "btn",
                type: "button",
                "data-open-document-text": file.id,
                "data-detail-focus": `text-${file.id}`,
                "aria-label": `Open text for ${file.name}, ${version}`,
              },
              "Open text",
            ),
      );
    }),
  );
}

export function closeFiledDocumentText(panelBody: ParentNode | null | undefined): void {
  panelBody?.querySelector<HTMLDialogElement>(".deal-document-text[open]")?.close();
}

export async function clauseCommentsRequest(
  path: string,
  init: RequestInit = {},
  ports: ClauseCommentsRequestPorts = {},
): Promise<Response> {
  const boundary = (ports.privateSession ?? defaultPrivateSession)();
  if (!boundary) return (ports.sessionFetch ?? defaultSessionFetch)(path, init);
  try {
    return await boundary.fetch(path, init, {
      recheckForbidden: (init.method || "GET").toUpperCase() === "POST",
    });
  } catch (error) {
    if (boundary.revoked) return new Promise<Response>(() => {});
    throw error;
  }
}

export function openFiledDocumentText(
  {
    documentId,
    fromHistory = false,
    initialExtractionId = null,
    initialPage = 1,
    fromUrl = false,
  }: OpenFiledDocumentTextOptions,
  ports: OpenFiledDocumentTextPorts,
): void {
  const detail = ports.detail;
  if (!detail) return;
  const deal = detail.deal;
  const normalizedId = String(documentId || "").toLowerCase();
  const file = detail.documents.find((entry) => entry.id.toLowerCase() === normalizedId);
  const documents = ports.documentsHost;
  const activeHost = ports.workspaceTab === "analysis" ? ports.analysisHost : documents;
  if (!file || !documents || !activeHost || ports.panelBody?.querySelector(".deal-document-text[open]")) return;

  const { dialog, status, reloadButton, viewerHost, close } = buildDocumentTextDialog(ports.document, file.name);
  const request = ports.request ?? clauseCommentsRequest;
  const loadViewer = ports.loadViewer;
  const lifetime = new AbortController();
  const pushedHistory = !fromUrl;
  const query = initialExtractionId
    ? `extraction_id=${encodeURIComponent(initialExtractionId.toLowerCase())}`
    : "include_extraction=true";
  const path = `/api/engine/deals/${encodeURIComponent(deal.id)}/documents/${encodeURIComponent(file.id)}/text?${query}`;
  let mountedViewer: MountedDocumentTextViewer | null = null;
  let closing = false;

  function dismiss(event?: Event) {
    event?.preventDefault();
    if (closing) return;
    closing = true;
    close.disabled = true;
    if (pushedHistory) {
      ports.window.history.back();
      return;
    }
    if (fromUrl) ports.writeWorkspaceHistory(ports.window.history.state, cleanDocumentUrl(ports.window.location.href));
    dialog.close();
  }

  const load = async () => {
    status.textContent = "Loading document text…";
    reloadButton.hidden = true;
    mountedViewer?.dispose();
    mountedViewer = null;
    viewerHost.replaceChildren();
    for (const section of dialog.querySelectorAll(".dialog-body > section")) section.remove();
    try {
      const result = await readWithDeadline(
        async (signal) => {
          const response = await request(path, { signal });
          if (!response.ok) throw Error("Document text is unavailable.");
          const body: unknown = await response.json();
          return body;
        },
        { signal: lifetime.signal },
      );
      if (!dialog.open || !dialog.isConnected) return;
      if (hasExtractionMetadata(result)) {
        const { mountEngineDocumentTextViewer } = await loadViewer();
        if (!dialog.open || !dialog.isConnected || lifetime.signal.aborted) return;
        status.textContent = "";
        mountedViewer = mountEngineDocumentTextViewer(viewerHost, {
          dealId: deal.id,
          documentId: file.id,
          filename: file.name,
          request,
          initialExtraction: result,
          initialExtractionId,
          initialPage,
          hideHeader: true,
          onClose: () => dismiss(),
          onNoteFiled: () => ports.onNoteFiled(),
        });
        return;
      }
      renderDocumentTextPages(ports.document, status, reloadButton, result);
    } catch {
      if (!dialog.open || !dialog.isConnected) return;
      status.textContent = "Document text is unavailable.";
      reloadButton.hidden = false;
    }
  };

  close.addEventListener("click", dismiss);
  dialog.addEventListener("cancel", dismiss);
  dialog.addEventListener(
    "close",
    () => {
      lifetime.abort();
      mountedViewer?.dispose();
      mountedViewer = null;
      dialog.remove();
    },
    { once: true },
  );
  reloadButton.addEventListener("click", () => void load());
  if (fromHistory || fromUrl) ports.selectWorkspaceTab("documents");
  (fromHistory || fromUrl ? documents : activeHost).append(dialog);
  dialog.showModal();
  if (!fromHistory && !fromUrl) {
    ports.writeWorkspaceHistory(
      nextHistoryState(ports.window.history.state, file.id),
      ports.window.location.href,
      true,
    );
  }
  void load();
}
