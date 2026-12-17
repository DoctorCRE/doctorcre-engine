import { dom } from "../dom.ts";
import {
  computeSha256Hex,
  createTourPacketClient,
  type TourPacketClient,
  type TourPacketReceipt,
  type TourPacketRequest,
} from "./tour-packet-contract.ts";

type PacketDraftSummary = {
  revision: number;
  hasTourStops: boolean;
  title?: string | undefined;
};

export type TourPacketControlOptions = {
  deal: string;
  getDraft: () => PacketDraftSummary;
  getRequest?: (() => Omit<TourPacketRequest, "baseRevision">) | undefined;
  client?: TourPacketClient | undefined;
  triggerDownload?: ((blobUrl: string, filename: string) => void) | undefined;
};

type PacketViewState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; receipt: TourPacketReceipt; blobUrl: string; stale: boolean }
  | { kind: "error"; message: string };

const ROUTE_LABELS: Record<TourPacketReceipt["routeStatus"], string> = {
  road: "Driving route",
  manual: "Manual travel times",
  provider_unavailable: "Road route unavailable",
  missing_coordinates: "Missing stop coordinates",
  reordered: "Reordered — refresh route",
  none: "Single stop",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 1024 ? `${kb.toFixed(1)} KB` : `${(kb / 1024).toFixed(2)} MB`;
}

function defaultTriggerDownload(doc: Document, blobUrl: string, filename: string): void {
  const link = doc.createElement("a");
  link.href = blobUrl;
  link.download = filename;
  link.rel = "noopener";
  doc.body.append(link);
  link.click();
  link.remove();
}

export function mountTourPacketControl(host: HTMLElement, options: TourPacketControlOptions) {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  const { el } = dom(doc);
  const client = options.client ?? createTourPacketClient(options.deal);
  const lifecycle = new AbortController();

  let state: PacketViewState = { kind: "idle" };
  let activeBlobUrl: string | undefined;
  let activeTask: Promise<void> | undefined;
  let currentRevision = options.getDraft().revision;
  let disposed = false;

  const panel = el("section", { class: "ptour-packet-panel", "aria-label": "Tour packet PDF" });
  const actionsBar = el("div", { class: "ptour-packet-actions" });
  const statusRegion = el("div", { class: "ptour-packet-status", "aria-live": "polite" });
  const previewRegion = el("div", { class: "ptour-packet-preview" });

  const previewButton = el(
    "button",
    { type: "button", class: "btn btn-primary", "data-packet-preview": "" },
    "Preview tour packet",
  );
  const downloadButton = el(
    "button",
    { type: "button", class: "btn btn-quiet", "data-packet-download": "", hidden: true },
    "Download PDF",
  );
  const openLink = el(
    "a",
    {
      class: "btn btn-quiet",
      "data-packet-open": "",
      target: "_blank",
      rel: "noopener noreferrer",
      hidden: true,
    },
    "Open PDF",
  );

  actionsBar.append(previewButton, downloadButton, openLink);
  panel.append(actionsBar, statusRegion, previewRegion);
  host.append(panel);

  function releaseBlobUrl(): void {
    if (activeBlobUrl && win?.URL?.revokeObjectURL) {
      win.URL.revokeObjectURL(activeBlobUrl);
    }
    activeBlobUrl = undefined;
  }

  function render(): void {
    const draft = options.getDraft();
    previewButton.disabled = state.kind === "loading" || !draft.hasTourStops;
    previewButton.textContent =
      state.kind === "loading"
        ? "Generating packet..."
        : state.kind === "ready"
          ? "Regenerate packet"
          : "Preview tour packet";

    if (state.kind === "idle") {
      downloadButton.hidden = true;
      openLink.hidden = true;
      statusRegion.replaceChildren(
        el(
          "p",
          { class: "ptour-muted" },
          draft.hasTourStops
            ? "Generate a Letter PDF packet from the current staged itinerary."
            : "Add tour stops to generate a Letter tour packet.",
        ),
      );
      previewRegion.replaceChildren();
      return;
    }

    if (state.kind === "loading") {
      downloadButton.hidden = true;
      openLink.hidden = true;
      statusRegion.replaceChildren(el("p", { class: "ptour-muted" }, "Rendering Letter tour packet..."));
      return;
    }

    if (state.kind === "error") {
      downloadButton.hidden = true;
      openLink.hidden = true;
      statusRegion.replaceChildren(
        el("div", { class: "ptour-alert", role: "alert" }, el("strong", null, state.message)),
      );
      previewRegion.replaceChildren();
      return;
    }

    const { receipt, blobUrl, stale } = state;
    downloadButton.hidden = false;
    openLink.hidden = false;
    openLink.href = blobUrl;

    const missingText =
      receipt.missingPhotoStopPositions.length > 0
        ? `Missing approved photo: ${receipt.missingPhotoStopPositions.map((pos) => `Stop ${pos}`).join(", ")}`
        : null;
    const summaryParts = [
      `${receipt.pageCount} ${receipt.pageCount === 1 ? "page" : "pages"}`,
      formatBytes(receipt.byteLength),
      `${receipt.stopCount} ${receipt.stopCount === 1 ? "stop" : "stops"}`,
      ROUTE_LABELS[receipt.routeStatus],
    ];

    statusRegion.replaceChildren(
      ...(stale
        ? [
            el(
              "div",
              { class: "ptour-alert", role: "status" },
              `Tour changed to revision ${currentRevision}. Regenerate the packet to match the latest staged itinerary.`,
            ),
          ]
        : []),
      el(
        "div",
        { class: "ptour-packet-meta" },
        el("span", null, summaryParts.join(" · ")),
        el(
          "span",
          { class: "ptour-packet-digest", "data-packet-digest": receipt.pdfSha256 },
          `SHA-256 ${receipt.pdfSha256.slice(0, 12)}`,
        ),
      ),
      ...(missingText ? [el("p", { class: "ptour-muted" }, missingText)] : []),
    );

    previewRegion.replaceChildren(
      el("iframe", {
        class: "ptour-packet-frame",
        title: "Tour packet PDF preview",
        src: blobUrl,
      }),
    );
  }

  async function generatePacket(): Promise<void> {
    if (disposed) return;
    const draft = options.getDraft();
    currentRevision = draft.revision;
    if (!draft.hasTourStops) return;
    state = { kind: "loading" };
    render();
    try {
      const extra = options.getRequest?.() ?? {};
      const receipt = await client.generate(
        {
          ...extra,
          baseRevision: draft.revision,
          ...(draft.title && !extra.title ? { title: draft.title } : {}),
        },
        lifecycle.signal,
      );
      const pdfBytes = await client.fetchPdf(receipt.previewPath, lifecycle.signal);
      const observedDigest = await computeSha256Hex(pdfBytes);
      if (observedDigest !== receipt.pdfSha256 || pdfBytes.byteLength !== receipt.byteLength) {
        throw new Error("Tour packet digest verification failed.");
      }
      if (disposed) return;
      releaseBlobUrl();
      const copy = new Uint8Array(pdfBytes.byteLength);
      copy.set(pdfBytes);
      const blob = new Blob([copy], { type: "application/pdf" });
      if (!win?.URL?.createObjectURL) {
        throw new Error("Browser cannot create a PDF preview URL.");
      }
      activeBlobUrl = win.URL.createObjectURL(blob);
      state = {
        kind: "ready",
        receipt,
        blobUrl: activeBlobUrl,
        stale: currentRevision !== receipt.draftRevision,
      };
      render();
    } catch {
      if (disposed) return;
      releaseBlobUrl();
      state = {
        kind: "error",
        message: "Could not generate the tour packet PDF. Your draft is unchanged.",
      };
      render();
    }
  }

  previewButton.addEventListener("click", () => {
    const task = generatePacket().finally(() => {
      if (activeTask === task) activeTask = undefined;
    });
    activeTask = task;
  });

  downloadButton.addEventListener("click", () => {
    if (state.kind !== "ready") return;
    const trigger = options.triggerDownload ?? ((url, name) => defaultTriggerDownload(doc, url, name));
    trigger(state.blobUrl, state.receipt.filename);
  });

  render();

  return {
    notifyDraftRevision(nextRevision: number) {
      currentRevision = nextRevision;
      if (state.kind === "ready") {
        state = { ...state, stale: state.receipt.draftRevision !== nextRevision };
      }
      render();
    },
    async whenIdle() {
      await activeTask;
    },
    dispose() {
      disposed = true;
      lifecycle.abort();
      releaseBlobUrl();
      panel.remove();
    },
  };
}
