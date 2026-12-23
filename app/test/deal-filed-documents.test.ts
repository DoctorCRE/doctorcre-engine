import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import {
  clauseCommentsRequest,
  closeFiledDocumentText,
  type FiledDocumentTextViewerOptions,
  filedDocumentsHtml,
  openFiledDocumentText,
} from "../src/ui/js/deal-filed-documents.ts";
import { required } from "./test-values.ts";

function installDialogPolyfill(dom: JSDOM): void {
  const proto = dom.window.HTMLDialogElement.prototype;
  proto.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    this.dispatchEvent(new dom.window.Event("close"));
  };
}

function flushMicrotasks(turns = 6): Promise<void> {
  return Array.from({ length: turns }).reduce<Promise<void>>(
    (chain) => chain.then(() => new Promise<void>((resolve) => setImmediate(resolve))),
    Promise.resolve(),
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createWorkspaceDom(url = "https://app.example.test/deals?deal=deal-1&tab=documents") {
  const dom = new JSDOM(
    '<div id="panelBody"><section id="workspace-documents"></section><section id="workspace-analysis"></section></div>',
    { url },
  );
  installDialogPolyfill(dom);
  const { document } = dom.window;
  const panelBody = required(document.getElementById("panelBody"));
  const documentsHost = required(document.getElementById("workspace-documents"));
  const analysisHost = required(document.getElementById("workspace-analysis"));
  const selectedTabs: string[] = [];
  const historyWrites: { data: unknown; url: string; push: boolean }[] = [];
  let backCalls = 0;
  let historyState: unknown = { doctorcreDealWorkspace: true };
  const fakeWindow = {
    location: {
      get href() {
        return dom.window.location.href;
      },
    },
    history: {
      get state() {
        return historyState;
      },
      back() {
        backCalls += 1;
      },
    },
  };
  return {
    dom,
    document,
    panelBody,
    documentsHost,
    analysisHost,
    selectedTabs,
    historyWrites,
    get backCalls() {
      return backCalls;
    },
    setHistoryState(value: unknown) {
      historyState = value;
    },
    fakeWindow,
    writeWorkspaceHistory(data: unknown, nextUrl: string | URL, push = false) {
      historyState = data;
      historyWrites.push({ data, url: String(nextUrl), push });
    },
  };
}

test("filedDocumentsHtml renders empty state copy when no documents are filed", () => {
  const dom = new JSDOM("<!doctype html><body></body>");
  try {
    const node = filedDocumentsHtml([], {
      document: dom.window.document,
      documentView: () => "grid",
      documentThumb: () => dom.window.document.createElement("span"),
    });
    assert.equal(node.tagName, "P");
    assert.equal(node.textContent, "No documents filed for this deal.");
  } finally {
    dom.window.close();
  }
});

test("filedDocumentsHtml offers Open text only for files the Engine reads, never for pictures", () => {
  const dom = new JSDOM("<!doctype html><body></body>");
  try {
    const files = [
      { id: "plan", name: "Example floor plan.JPG", content_type: "image/jpeg" },
      { id: "photo", name: "Example site photo", content_type: "image/png" },
      { id: "scan", name: "Example scan.webp", content_type: null },
      { id: "budget", name: "Example budget.pdf", content_type: "application/pdf" },
      { id: "terms", name: "Example terms.docx" },
    ];
    const node = filedDocumentsHtml(
      files.map((file) => ({ ...file, version: 1 })),
      {
        document: dom.window.document,
        documentView: () => "list",
        documentThumb: () => dom.window.document.createElement("span"),
      },
    );
    assert.deepEqual(
      Array.from(node.querySelectorAll("button[data-open-document-text]"), (button) =>
        button.getAttribute("data-open-document-text"),
      ),
      ["budget", "terms"],
    );
  } finally {
    dom.window.close();
  }
});

test("filedDocumentsHtml renders list attributes, encoded links, NBSP AM/PM meta split, and open-text buttons", () => {
  const dom = new JSDOM("<!doctype html><body></body>");
  try {
    const seenScopes: string[] = [];
    const seenThumbs: { name: string; thumbnailUrl: unknown }[] = [];
    const node = filedDocumentsHtml(
      [
        {
          id: "doc/1?a=b",
          name: "Synthetic Lease.pdf",
          version: 2,
          prepared_at: "2026-10-15T15:30:00Z",
          thumbnail_url: "/api/engine/documents/doc-1/thumb",
        },
        {
          id: "doc-2",
          name: "Addendum.docx",
          version: 1,
          prepared_at: null,
        },
      ],
      {
        document: dom.window.document,
        documentView(scope) {
          seenScopes.push(scope);
          return "list";
        },
        documentThumb(doc, name, thumbnailUrl) {
          seenThumbs.push({ name, thumbnailUrl });
          const span = doc.createElement("span");
          span.dataset.thumbFor = name;
          return span;
        },
        sourceTime: () => "Oct 15, 2026, 10:30 AM",
      },
    );

    assert.equal(node.tagName, "UL");
    assert.equal(node.className, "deal-document-list");
    assert.equal(node.getAttribute("data-document-list"), "deal-documents");
    assert.equal(node.getAttribute("data-document-view"), "list");
    assert.deepEqual(seenScopes, ["deal-documents"]);
    assert.deepEqual(seenThumbs, [
      { name: "Synthetic Lease.pdf", thumbnailUrl: "/api/engine/documents/doc-1/thumb" },
      { name: "Addendum.docx", thumbnailUrl: undefined },
    ]);

    const items = Array.from(node.querySelectorAll("li"));
    assert.equal(items.length, 2);

    const first = required(items[0]);
    const firstLink = required(first.querySelector("h3 a"));
    assert.equal(firstLink.getAttribute("href"), "/api/engine/documents/doc%2F1%3Fa%3Db");
    assert.equal(firstLink.getAttribute("aria-label"), "Synthetic Lease.pdf, Version 2");
    assert.equal(firstLink.getAttribute("data-detail-focus"), "file-doc/1?a=b");
    assert.equal(firstLink.textContent, "Synthetic Lease.pdf");

    assert.equal(required(first.querySelector(".deal-doc-meta-date")).textContent, "Version 2 · Oct 15, 2026");
    assert.equal(required(first.querySelector(".deal-doc-meta-sep")).textContent, ", ");
    assert.equal(required(first.querySelector(".deal-doc-meta-time")).textContent, "10:30\u00A0AM");

    const firstButton = required(first.querySelector("button"));
    assert.equal(firstButton.className, "btn");
    assert.equal(firstButton.getAttribute("type"), "button");
    assert.equal(firstButton.getAttribute("data-open-document-text"), "doc/1?a=b");
    assert.equal(firstButton.getAttribute("data-detail-focus"), "text-doc/1?a=b");
    assert.equal(firstButton.getAttribute("aria-label"), "Open text for Synthetic Lease.pdf, Version 2");
    assert.equal(firstButton.textContent, "Open text");

    const second = required(items[1]);
    assert.equal(required(second.querySelector(".deal-doc-meta")).textContent, "Version 1");
    assert.equal(second.querySelector(".deal-doc-meta-date"), null);
  } finally {
    dom.window.close();
  }
});

test("clauseCommentsRequest routes through private session boundary and handles revoked vs non-revoked errors", async () => {
  const fallbackCalls: { path: string; init: RequestInit | undefined }[] = [];
  const fallbackResponse = jsonResponse({ ok: true });
  const fromFallback = await clauseCommentsRequest(
    "/api/engine/test",
    { method: "GET" },
    {
      privateSession: () => null,
      sessionFetch: async (path, init) => {
        fallbackCalls.push({ path, init });
        return fallbackResponse;
      },
    },
  );
  assert.equal(fromFallback, fallbackResponse);
  assert.equal(fallbackCalls.length, 1);

  const boundaryCalls: { path: string; recheckForbidden: boolean | undefined }[] = [];
  await clauseCommentsRequest(
    "/api/engine/comments",
    { method: "post" },
    {
      privateSession: () => ({
        revoked: false,
        async fetch(path, _init, options) {
          boundaryCalls.push({ path, recheckForbidden: options?.recheckForbidden });
          return jsonResponse({ ok: true });
        },
      }),
    },
  );
  await clauseCommentsRequest(
    "/api/engine/comments",
    {},
    {
      privateSession: () => ({
        revoked: false,
        async fetch(path, _init, options) {
          boundaryCalls.push({ path, recheckForbidden: options?.recheckForbidden });
          return jsonResponse({ ok: true });
        },
      }),
    },
  );
  assert.deepEqual(boundaryCalls, [
    { path: "/api/engine/comments", recheckForbidden: true },
    { path: "/api/engine/comments", recheckForbidden: false },
  ]);

  await assert.rejects(
    () =>
      clauseCommentsRequest(
        "/api/engine/comments",
        {},
        {
          privateSession: () => ({
            revoked: false,
            fetch: async () => {
              throw new Error("boom");
            },
          }),
        },
      ),
    /boom/,
  );

  let settled = false;
  const pending = clauseCommentsRequest(
    "/api/engine/comments",
    {},
    {
      privateSession: () => ({
        revoked: true,
        fetch: async () => {
          throw new Error("revoked");
        },
      }),
    },
  ).then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await flushMicrotasks();
  assert.equal(settled, false, "revoked session leaves request pending while reload takes over");
  void pending;
});

test("openFiledDocumentText renders plain pages, handles empty pages, and matches document IDs case-insensitively", async () => {
  const ctx = createWorkspaceDom();
  try {
    const requestedPaths: string[] = [];
    openFiledDocumentText(
      { documentId: "DOC-UPPER" },
      {
        document: ctx.document,
        window: ctx.fakeWindow,
        detail: {
          deal: { id: "deal/1" },
          documents: [{ id: "doc-upper", name: "Synthetic LOI.pdf", version: 1 }],
        },
        workspaceTab: "documents",
        panelBody: ctx.panelBody,
        documentsHost: ctx.documentsHost,
        analysisHost: ctx.analysisHost,
        selectWorkspaceTab: (tab) => ctx.selectedTabs.push(tab),
        writeWorkspaceHistory: ctx.writeWorkspaceHistory,
        onNoteFiled: () => {},
        loadViewer: async () => {
          throw new Error("Unexpected viewer load");
        },
        request: async (path) => {
          requestedPaths.push(path);
          return jsonResponse({ pages: ["First page text", "Second page text"] });
        },
      },
    );
    await flushMicrotasks();

    assert.deepEqual(requestedPaths, ["/api/engine/deals/deal%2F1/documents/doc-upper/text?include_extraction=true"]);
    const dialog = required(ctx.documentsHost.querySelector<HTMLDialogElement>("dialog.deal-document-text[open]"));
    assert.equal(required(dialog.querySelector('[role="status"]')).textContent, "");
    assert.equal(required(dialog.querySelector<HTMLButtonElement>(".dialog-body button")).hidden, true);
    const sections = Array.from(dialog.querySelectorAll(".dialog-body > section"));
    assert.equal(sections.length, 2);
    assert.equal(required(sections[0]).getAttribute("aria-label"), "Page 1");
    assert.equal(required(required(sections[0]).querySelector("h3")).textContent, "Page 1");
    assert.equal(required(required(sections[0]).querySelector("pre")).textContent, "First page text");
    assert.equal(required(sections[1]).getAttribute("aria-label"), "Page 2");
    assert.equal(required(required(sections[1]).querySelector("pre")).textContent, "Second page text");

    closeFiledDocumentText(ctx.panelBody);
    assert.equal(ctx.panelBody.querySelector("dialog.deal-document-text"), null);

    openFiledDocumentText(
      { documentId: "doc-upper" },
      {
        document: ctx.document,
        window: ctx.fakeWindow,
        detail: {
          deal: { id: "deal-1" },
          documents: [{ id: "doc-upper", name: "Blank Scan.pdf", version: 1 }],
        },
        workspaceTab: "documents",
        panelBody: ctx.panelBody,
        documentsHost: ctx.documentsHost,
        analysisHost: ctx.analysisHost,
        selectWorkspaceTab: (tab) => ctx.selectedTabs.push(tab),
        writeWorkspaceHistory: ctx.writeWorkspaceHistory,
        onNoteFiled: () => {},
        loadViewer: async () => {
          throw new Error("Unexpected viewer load");
        },
        request: async () => jsonResponse({ pages: [] }),
      },
    );
    await flushMicrotasks();
    const emptyDialog = required(ctx.panelBody.querySelector<HTMLDialogElement>("dialog.deal-document-text[open]"));
    assert.equal(required(emptyDialog.querySelector('[role="status"]')).textContent, "No text found in this file.");
    assert.equal(emptyDialog.querySelectorAll(".dialog-body > section").length, 0);
  } finally {
    ctx.dom.window.close();
  }
});

test("openFiledDocumentText surfaces unavailable error and reloads when Retry is clicked", async () => {
  const ctx = createWorkspaceDom();
  try {
    let attempt = 0;
    openFiledDocumentText(
      { documentId: "doc-1" },
      {
        document: ctx.document,
        window: ctx.fakeWindow,
        detail: {
          deal: { id: "deal-1" },
          documents: [{ id: "doc-1", name: "Lease Draft.pdf", version: 1 }],
        },
        workspaceTab: "documents",
        panelBody: ctx.panelBody,
        documentsHost: ctx.documentsHost,
        analysisHost: ctx.analysisHost,
        selectWorkspaceTab: () => {},
        writeWorkspaceHistory: ctx.writeWorkspaceHistory,
        onNoteFiled: () => {},
        loadViewer: async () => {
          throw new Error("Unexpected viewer load");
        },
        request: async () => {
          attempt += 1;
          if (attempt === 1) return jsonResponse({ error: "unavailable" }, 503);
          return jsonResponse({ pages: ["Recovered clause text"] });
        },
      },
    );
    await flushMicrotasks();

    const dialog = required(ctx.panelBody.querySelector<HTMLDialogElement>("dialog.deal-document-text[open]"));
    const status = required(dialog.querySelector('[role="status"]'));
    const retry = required(dialog.querySelector<HTMLButtonElement>(".dialog-body button"));
    assert.equal(status.textContent, "Document text is unavailable.");
    assert.equal(retry.hidden, false);

    retry.click();
    await flushMicrotasks();

    assert.equal(attempt, 2);
    assert.equal(status.textContent, "");
    assert.equal(retry.hidden, true);
    assert.equal(required(dialog.querySelector(".dialog-body > section pre")).textContent, "Recovered clause text");
  } finally {
    ctx.dom.window.close();
  }
});

test("openFiledDocumentText mounts extraction viewer, forwards onNoteFiled, and disposes on close", async () => {
  const ctx = createWorkspaceDom();
  try {
    const extraction = {
      extraction_id: "ext-1",
      document_id: "doc-1",
      content_hash: "a".repeat(64),
      pages: [{ page_number: 1, text: "Section 1" }],
    };
    const requestedPaths: string[] = [];
    const mounted: { element: Element; options: FiledDocumentTextViewerOptions }[] = [];
    let disposed = 0;
    let noteFiledCalls = 0;

    const customRequest = async (path: string) => {
      requestedPaths.push(path);
      return jsonResponse(extraction);
    };

    openFiledDocumentText(
      { documentId: "doc-1", initialExtractionId: "EXT-1", initialPage: 3 },
      {
        document: ctx.document,
        window: ctx.fakeWindow,
        detail: {
          deal: { id: "deal-1" },
          documents: [{ id: "doc-1", name: "Signed Lease.pdf", version: 3 }],
        },
        workspaceTab: "analysis",
        panelBody: ctx.panelBody,
        documentsHost: ctx.documentsHost,
        analysisHost: ctx.analysisHost,
        selectWorkspaceTab: (tab) => ctx.selectedTabs.push(tab),
        writeWorkspaceHistory: ctx.writeWorkspaceHistory,
        onNoteFiled: () => {
          noteFiledCalls += 1;
        },
        request: customRequest,
        loadViewer: async () => ({
          mountEngineDocumentTextViewer(element, options) {
            mounted.push({ element, options });
            return {
              dispose() {
                disposed += 1;
              },
            };
          },
        }),
      },
    );
    await flushMicrotasks();

    assert.deepEqual(requestedPaths, ["/api/engine/deals/deal-1/documents/doc-1/text?extraction_id=ext-1"]);
    const dialog = required(ctx.analysisHost.querySelector<HTMLDialogElement>("dialog.deal-document-text[open]"));
    const mount = required(mounted[0]);
    assert.equal(mount.element, dialog.querySelector("[data-clause-viewer-host]"));
    const viewerOpts = mount.options;
    assert.equal(viewerOpts.dealId, "deal-1");
    assert.equal(viewerOpts.documentId, "doc-1");
    assert.equal(viewerOpts.filename, "Signed Lease.pdf");
    assert.equal(viewerOpts.request, customRequest);
    assert.deepEqual(viewerOpts.initialExtraction, extraction);
    assert.equal(viewerOpts.initialExtractionId, "EXT-1");
    assert.equal(viewerOpts.initialPage, 3);
    assert.equal(viewerOpts.hideHeader, true);
    assert.equal(required(dialog.querySelector('[role="status"]')).textContent, "");

    viewerOpts.onNoteFiled?.();
    assert.equal(noteFiledCalls, 1);

    dialog.close();
    assert.equal(disposed, 1);
    assert.equal(dialog.isConnected, false);

    // Closing while a fetch is still in-flight aborts the request signal.
    let resolveInFlight: ((value: Response) => void) | undefined;
    let inFlightSignal: AbortSignal | null | undefined;
    openFiledDocumentText(
      { documentId: "doc-1" },
      {
        document: ctx.document,
        window: ctx.fakeWindow,
        detail: {
          deal: { id: "deal-1" },
          documents: [{ id: "doc-1", name: "Signed Lease.pdf", version: 3 }],
        },
        workspaceTab: "documents",
        panelBody: ctx.panelBody,
        documentsHost: ctx.documentsHost,
        analysisHost: ctx.analysisHost,
        selectWorkspaceTab: () => {},
        writeWorkspaceHistory: ctx.writeWorkspaceHistory,
        onNoteFiled: () => {},
        loadViewer: async () => {
          throw new Error("Unexpected viewer load");
        },
        request: (_path, init) => {
          inFlightSignal = init?.signal;
          return new Promise<Response>((resolve) => {
            resolveInFlight = resolve;
          });
        },
      },
    );
    const inFlightDialog = required(
      ctx.documentsHost.querySelector<HTMLDialogElement>("dialog.deal-document-text[open]"),
    );
    assert.equal(inFlightSignal?.aborted, false);
    inFlightDialog.close();
    assert.equal(inFlightSignal?.aborted, true);
    resolveInFlight?.(jsonResponse({ pages: ["Late page"] }));
    await flushMicrotasks();
    assert.equal(inFlightDialog.isConnected, false);
  } finally {
    ctx.dom.window.close();
  }
});

test("openFiledDocumentText handles fromUrl cleanup, default history push/back, and duplicate dialog guard", async () => {
  const fromUrlCtx = createWorkspaceDom(
    "https://app.example.test/deals?deal=deal-1&tab=documents&document=doc-1&extraction=ext-1&page=2",
  );
  try {
    openFiledDocumentText(
      { documentId: "doc-1", fromUrl: true, initialExtractionId: "ext-1", initialPage: 2 },
      {
        document: fromUrlCtx.document,
        window: fromUrlCtx.fakeWindow,
        detail: {
          deal: { id: "deal-1" },
          documents: [{ id: "doc-1", name: "Lease.pdf", version: 1 }],
        },
        workspaceTab: "analysis",
        panelBody: fromUrlCtx.panelBody,
        documentsHost: fromUrlCtx.documentsHost,
        analysisHost: fromUrlCtx.analysisHost,
        selectWorkspaceTab: (tab) => fromUrlCtx.selectedTabs.push(tab),
        writeWorkspaceHistory: fromUrlCtx.writeWorkspaceHistory,
        onNoteFiled: () => {},
        loadViewer: async () => {
          throw new Error("Unexpected viewer load");
        },
        request: async () => jsonResponse({ pages: ["Text"] }),
      },
    );
    await flushMicrotasks();

    assert.deepEqual(fromUrlCtx.selectedTabs, ["documents"]);
    assert.equal(fromUrlCtx.documentsHost.querySelectorAll("dialog.deal-document-text[open]").length, 1);
    assert.equal(fromUrlCtx.historyWrites.length, 0, "fromUrl does not push a new history entry on open");

    // Duplicate guard prevents mounting a second open dialog.
    openFiledDocumentText(
      { documentId: "doc-1", fromUrl: true },
      {
        document: fromUrlCtx.document,
        window: fromUrlCtx.fakeWindow,
        detail: {
          deal: { id: "deal-1" },
          documents: [{ id: "doc-1", name: "Lease.pdf", version: 1 }],
        },
        workspaceTab: "documents",
        panelBody: fromUrlCtx.panelBody,
        documentsHost: fromUrlCtx.documentsHost,
        analysisHost: fromUrlCtx.analysisHost,
        selectWorkspaceTab: (tab) => fromUrlCtx.selectedTabs.push(tab),
        writeWorkspaceHistory: fromUrlCtx.writeWorkspaceHistory,
        onNoteFiled: () => {},
        loadViewer: async () => {
          throw new Error("Unexpected viewer load");
        },
        request: async () => jsonResponse({ pages: ["Second"] }),
      },
    );
    assert.equal(fromUrlCtx.panelBody.querySelectorAll("dialog.deal-document-text").length, 1);

    const closeBtn = required(
      fromUrlCtx.documentsHost.querySelector<HTMLButtonElement>("dialog.deal-document-text header button"),
    );
    closeBtn.click();
    assert.equal(fromUrlCtx.backCalls, 0);
    assert.equal(fromUrlCtx.historyWrites.length, 1);
    assert.equal(required(fromUrlCtx.historyWrites[0]).push, false);
    assert.equal(required(fromUrlCtx.historyWrites[0]).url, "https://app.example.test/deals?deal=deal-1&tab=documents");
    assert.equal(fromUrlCtx.panelBody.querySelector("dialog.deal-document-text"), null);
  } finally {
    fromUrlCtx.dom.window.close();
  }

  const pushedCtx = createWorkspaceDom("https://app.example.test/deals?deal=deal-1&tab=documents");
  try {
    openFiledDocumentText(
      { documentId: "doc-1" },
      {
        document: pushedCtx.document,
        window: pushedCtx.fakeWindow,
        detail: {
          deal: { id: "deal-1" },
          documents: [{ id: "doc-1", name: "Lease.pdf", version: 1 }],
        },
        workspaceTab: "documents",
        panelBody: pushedCtx.panelBody,
        documentsHost: pushedCtx.documentsHost,
        analysisHost: pushedCtx.analysisHost,
        selectWorkspaceTab: (tab) => pushedCtx.selectedTabs.push(tab),
        writeWorkspaceHistory: pushedCtx.writeWorkspaceHistory,
        onNoteFiled: () => {},
        loadViewer: async () => {
          throw new Error("Unexpected viewer load");
        },
        request: async () => jsonResponse({ pages: ["Text"] }),
      },
    );
    await flushMicrotasks();

    assert.deepEqual(pushedCtx.selectedTabs, []);
    assert.equal(pushedCtx.historyWrites.length, 1);
    assert.deepEqual(pushedCtx.historyWrites[0], {
      data: { doctorcreDealWorkspace: true, doctorcreDocumentText: "doc-1" },
      url: "https://app.example.test/deals?deal=deal-1&tab=documents",
      push: true,
    });

    const closeBtn = required(
      pushedCtx.documentsHost.querySelector<HTMLButtonElement>("dialog.deal-document-text header button"),
    );
    closeBtn.click();
    assert.equal(closeBtn.disabled, true);
    assert.equal(pushedCtx.backCalls, 1);
    // Repeated dismiss while closing is a no-op.
    closeBtn.click();
    assert.equal(pushedCtx.backCalls, 1);
  } finally {
    pushedCtx.dom.window.close();
  }
});

test("openFiledDocumentText handles fromHistory tab switch without pushing history and rejects invalid pages payload", async () => {
  const ctx = createWorkspaceDom("https://app.example.test/deals?deal=deal-1&tab=analysis");
  try {
    openFiledDocumentText(
      { documentId: "doc-1", fromHistory: true },
      {
        document: ctx.document,
        window: ctx.fakeWindow,
        detail: {
          deal: { id: "deal-1" },
          documents: [{ id: "doc-1", name: "Lease.pdf", version: 1 }],
        },
        workspaceTab: "analysis",
        panelBody: ctx.panelBody,
        documentsHost: ctx.documentsHost,
        analysisHost: ctx.analysisHost,
        selectWorkspaceTab: (tab) => ctx.selectedTabs.push(tab),
        writeWorkspaceHistory: ctx.writeWorkspaceHistory,
        onNoteFiled: () => {},
        loadViewer: async () => {
          throw new Error("Unexpected viewer load");
        },
        request: async () => jsonResponse({ pages: [42] }),
      },
    );
    await flushMicrotasks();

    assert.deepEqual(ctx.selectedTabs, ["documents"]);
    assert.equal(ctx.historyWrites.length, 0);
    const dialog = required(ctx.documentsHost.querySelector<HTMLDialogElement>("dialog.deal-document-text[open]"));
    assert.equal(required(dialog.querySelector('[role="status"]')).textContent, "Document text is unavailable.");
    assert.equal(required(dialog.querySelector<HTMLButtonElement>(".dialog-body button")).hidden, false);

    required(dialog.querySelector<HTMLButtonElement>("header button")).click();
    assert.equal(ctx.backCalls, 1);
  } finally {
    ctx.dom.window.close();
  }
});
