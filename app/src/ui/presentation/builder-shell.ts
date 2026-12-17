import type { Presentation, PresentationPublicationState } from "../../../../shared/presentation-wire.ts";
import { dom } from "../dom.ts";
import { reportAppFailure } from "../failure-report.ts";
import { type Brand, checkBrand } from "./brand.ts";
import {
  type LatestPacketReceipt,
  mountMediaApprovalPanel,
  mountPublishPanel,
  type PresentationFetch,
  readPresentationGuidance,
  readPublicationState,
  readWebsitePreviewBrand,
  stagePresentationLessonRequest,
} from "./builder-shell-publish.ts";
import { mountPresentationDocPanel } from "./doc-panel.ts";
import { mountPresentationDraft } from "./draft.ts";
import { mountPresentationGuidance } from "./guidance.ts";
import type { HeadingAlias } from "./listing.ts";
import { mountPresentationParcelPanel } from "./parcel-panel.ts";
import { type ListingReader, mountListingImport, workerListingReader } from "./pdf-import.ts";
import { type EditableTourPlanSummary, localFallbackProjection, mountPresentationTourEditor } from "./tour-editor.ts";
import { mountTourPacketControl } from "./tour-packet.ts";
import { createTourPacketClient, type TourPacketClient } from "./tour-packet-contract.ts";
import { mountWebsitePreview } from "./website-preview.ts";
import { createPresentationWorkspace, type PresentationWorkspace } from "./workspace.ts";

export const PRESENTATION_PDF_WORKER_URL = "/js/ui-presentation-pdf-worker.generated.js";

async function defaultFetch(path: string, options?: RequestInit): Promise<Response> {
  const { sessionFetch }: { sessionFetch: typeof fetch } = await import(
    new URL("./private-session.js", import.meta.url).href
  );
  return sessionFetch(path, options);
}

type BuilderTab = "properties" | "website" | "tour" | "publish" | "doc";
const TAB_LABELS: [BuilderTab, string][] = [
  ["properties", "Properties"],
  ["website", "Website"],
  ["tour", "Tour & packet"],
  ["publish", "Review & publish"],
  ["doc", "Ask Doc"],
];

function approvedWebsiteAssets(deal: string, presentation: Presentation | undefined): Map<string, string> {
  const assets = new Map<string, string>();
  if (!presentation) return assets;
  const cropBase = `/api/engine/deals/${encodeURIComponent(deal)}/presentation/crops/`;
  for (const id of presentation.websiteOrder) {
    const candidate = presentation.candidates[id];
    if (!candidate) continue;
    for (const media of candidate.media) {
      if (media.approval === "website" || media.approval === "both") {
        assets.set(media.cropId, `${cropBase}${encodeURIComponent(media.cropId)}`);
      }
    }
  }
  return assets;
}

function brandKey(brand: Presentation["brand"]): string {
  return brand.kind === "approved" ? `approved:${brand.brandId}` : "practice";
}

export type PresentationBuilderShellOptions = {
  deal: string;
  workspace?: PresentationWorkspace | undefined;
  fetchImpl?: PresentationFetch | undefined;
  createReader?: (() => ListingReader) | undefined;
  packetClient?: TourPacketClient | undefined;
  existingPlans?: readonly EditableTourPlanSummary[] | undefined;
  title?: string | undefined;
  brand?: unknown;
};

export function mountPresentationBuilderShell(host: HTMLElement, options: PresentationBuilderShellOptions) {
  const doc = host.ownerDocument;
  const { el } = dom(doc);
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const ownsWorkspace = !options.workspace;
  const workspace = options.workspace ?? createPresentationWorkspace(options.deal, fetchImpl);
  let activeTab: BuilderTab = "properties";
  let approvedAliases: HeadingAlias[] = [];
  let latestPacket: LatestPacketReceipt | undefined;
  let publicationState: PresentationPublicationState | undefined;
  let previewBrand: Brand | undefined = checkBrand(options.brand);
  let resolvedBrandKey: string | undefined;
  let attemptedBrandKey: string | undefined;
  let brandRequestSeq = 0;
  let disposed = false;
  let disposeWebsite = () => {};

  const versionBanner = el("div", { class: "presentation-builder-versions", "data-version-banner": "" });
  const tabButtons = new Map<BuilderTab, HTMLButtonElement>();
  const tabBar = el(
    "div",
    { class: "presentation-builder-tabs", role: "tablist", "aria-label": "Presentation workspace views" },
    TAB_LABELS.map(([tab, label]) => {
      const button = el(
        "button",
        {
          type: "button",
          role: "tab",
          class: "btn btn-quiet",
          "data-builder-tab": tab,
          "aria-selected": String(tab === activeTab),
        },
        label,
      );
      button.addEventListener("click", () => selectTab(tab));
      tabButtons.set(tab, button);
      return button;
    }),
  );

  const propertiesPanel = el("div", { class: "presentation-builder-panel", "data-builder-panel": "properties" });
  const draftSlot = el("div", { class: "presentation-builder-card" });
  const mediaSlot = el("div", null);
  const importSlot = el("div", { class: "presentation-builder-card" });
  const parcelSlot = el("div", { class: "presentation-builder-card" });
  propertiesPanel.append(draftSlot, mediaSlot, importSlot, parcelSlot);

  const websitePanel = el("div", { class: "presentation-builder-panel", "data-builder-panel": "website" });
  const tourPanel = el("div", { class: "presentation-builder-panel", "data-builder-panel": "tour" });
  const tourEditorSlot = el("div", null);
  const tourPacketSlot = el("div", null);
  tourPanel.append(tourEditorSlot, tourPacketSlot);

  const publishPanel = el("div", { class: "presentation-builder-panel", "data-builder-panel": "publish" });
  const docAside = el("aside", { class: "presentation-builder-doc", "data-builder-panel": "doc" });
  const docSlot = el("div", null);
  const guidanceSlot = el("div", { class: "presentation-builder-card" });
  docAside.append(docSlot, guidanceSlot);

  const panels: Record<BuilderTab, HTMLElement> = {
    properties: propertiesPanel,
    website: websitePanel,
    tour: tourPanel,
    publish: publishPanel,
    doc: docAside,
  };

  const mainStage = el(
    "div",
    { class: "presentation-builder-stage" },
    propertiesPanel,
    websitePanel,
    tourPanel,
    publishPanel,
  );
  const shell = el(
    "div",
    { class: "presentation-builder", "data-presentation-builder": options.deal },
    versionBanner,
    tabBar,
    el("div", { class: "presentation-builder-grid" }, mainStage, docAside),
  );

  function mountPreview() {
    disposeWebsite();
    disposeWebsite = mountWebsitePreview(websitePanel, workspace, {
      title: options.title ?? "Client presentation",
      brand: previewBrand,
      assets: approvedWebsiteAssets(options.deal, workspace.draft?.presentation),
    });
  }

  function applyPreviewBrand(nextBrand: Brand | undefined, key?: string) {
    if (!nextBrand) return;
    if (key) resolvedBrandKey = key;
    if (JSON.stringify(previewBrand) === JSON.stringify(nextBrand)) return;
    previewBrand = nextBrand;
    mountPreview();
  }

  async function refreshPreviewBrand() {
    const draft = workspace.draft;
    if (disposed || !draft || draft.revision === 0) return;
    const key = brandKey(draft.presentation.brand);
    const attempt = `${key}:${draft.revision}`;
    if (resolvedBrandKey === key || attemptedBrandKey === attempt) return;
    attemptedBrandKey = attempt;
    const seq = ++brandRequestSeq;
    try {
      const resolved = await readWebsitePreviewBrand(options.deal, fetchImpl);
      if (disposed || seq !== brandRequestSeq || !resolved) return;
      applyPreviewBrand(resolved, key);
    } catch (error) {
      reportAppFailure("Could not load presentation brand.", error);
    }
  }

  function selectTab(next: BuilderTab) {
    activeTab = next;
    shell.dataset.activeTab = next;
    for (const [tab, button] of tabButtons) {
      button.setAttribute("aria-selected", String(tab === next));
    }
    for (const [tab] of TAB_LABELS) {
      const panel = panels[tab];
      if (tab === "doc") {
        panel.dataset.phoneActive = String(next === "doc");
      } else {
        panel.hidden = tab !== next;
      }
    }
    if (next === "website") void refreshPreviewBrand();
  }

  function renderVersionBanner() {
    const draftRev = workspace.draft?.revision;
    const stagedText = draftRev ? "Draft saved" : "No staged draft yet";
    const site = publicationState?.website;
    const siteNode = site
      ? el(
          "span",
          { class: "presentation-version-pill", "data-published-website": String(site.websiteRevision) },
          "Published website",
          site.url
            ? [
                " · ",
                el("a", { href: site.url, target: "_blank", rel: "noopener noreferrer" }, "Open published website"),
              ]
            : "",
        )
      : el("span", { class: "deal-client-portal-none" }, "Website not published");
    const tour = publicationState?.tours[0];
    const tourNode = tour
      ? el(
          "span",
          { class: "presentation-version-pill", "data-published-tour": String(tour.planRevision) },
          tour.pdf ? "Published tour · Tour packet ready" : "Published tour",
        )
      : null;
    versionBanner.replaceChildren(
      el("span", { class: "presentation-version-pill", "data-staged-revision": String(draftRev ?? 0) }, stagedText),
      siteNode,
      ...(tourNode ? [tourNode] : []),
    );
  }

  host.append(shell);
  selectTab("properties");
  renderVersionBanner();

  mountPresentationDraft(draftSlot, workspace);
  const disposeMedia = mountMediaApprovalPanel(mediaSlot, workspace);
  const listingImport = mountListingImport(importSlot, workspace, {
    request: fetchImpl,
    createReader: options.createReader ?? (() => workerListingReader(PRESENTATION_PDF_WORKER_URL)),
    getAliases: () => approvedAliases,
  });
  const parcelPanel = mountPresentationParcelPanel(parcelSlot, workspace, { fetchParcel: fetchImpl });
  mountPreview();
  const tourEditor = mountPresentationTourEditor(tourEditorSlot, {
    workspace,
    prepareTour: ({ tour, options: tourOptions, candidates }) =>
      Promise.resolve(
        localFallbackProjection(
          tour,
          tourOptions,
          candidates,
          options.existingPlans ?? [],
          tour.stops.some((stop) => stop.destination.state !== "reviewed")
            ? "missing_coordinates"
            : "provider_unavailable",
        ),
      ),
    existingPlans: options.existingPlans,
  });

  const basePacketClient = options.packetClient ?? createTourPacketClient(options.deal, fetchImpl);
  let publishControl: ReturnType<typeof mountPublishPanel> | undefined;
  const wrappedPacketClient: TourPacketClient = {
    async generate(request, signal) {
      const receipt = await basePacketClient.generate(request, signal);
      latestPacket = { pdfSha256: receipt.pdfSha256, draftRevision: receipt.draftRevision };
      publishControl?.refreshPacketState();
      return receipt;
    },
    fetchPdf: (path, signal) => basePacketClient.fetchPdf(path, signal),
  };
  const packetControl = mountTourPacketControl(tourPacketSlot, {
    deal: options.deal,
    getDraft: () => ({
      revision: workspace.draft?.revision ?? 0,
      hasTourStops: Boolean(workspace.draft?.presentation.tour?.stops.length),
      title: options.title,
    }),
    client: wrappedPacketClient,
  });

  publishControl = mountPublishPanel(publishPanel, workspace, {
    fetchImpl,
    getLatestPacket: () => latestPacket,
    onPublished(state) {
      publicationState = state;
      renderVersionBanner();
    },
    onWebsiteBrand(brand) {
      const currentKey = workspace.draft ? brandKey(workspace.draft.presentation.brand) : undefined;
      applyPreviewBrand(brand, currentKey);
    },
  });

  const docPanel = mountPresentationDocPanel(docSlot, workspace, {
    fetchDoc: fetchImpl,
    dealLabel: options.title,
  });

  async function refreshGuidance() {
    try {
      const { lessons, aliases } = await readPresentationGuidance(options.deal, fetchImpl);
      approvedAliases = aliases;
      mountPresentationGuidance(guidanceSlot, lessons, async (lesson) => {
        await stagePresentationLessonRequest(options.deal, lesson, fetchImpl);
        await refreshGuidance();
      });
    } catch {
      guidanceSlot.replaceChildren(
        el("h4", null, "Reusable lessons"),
        el("p", { class: "deal-client-portal-none" }, "Presentation lessons unavailable right now."),
      );
    }
  }

  async function refreshPublication() {
    try {
      publicationState = await readPublicationState(options.deal, fetchImpl);
      renderVersionBanner();
    } catch {
      renderVersionBanner();
    }
  }

  const unsubscribeDraft = workspace.subscribe((draft) => {
    packetControl.notifyDraftRevision(draft.revision);
    renderVersionBanner();
    if (activeTab === "website") void refreshPreviewBrand();
  });

  void refreshGuidance();
  void refreshPublication();

  return {
    workspace,
    selectTab,
    refreshGuidance,
    refreshPublication,
    dispose() {
      disposed = true;
      brandRequestSeq += 1;
      unsubscribeDraft();
      disposeMedia();
      listingImport.close();
      parcelPanel.destroy();
      disposeWebsite();
      tourEditor.dispose();
      packetControl.dispose();
      publishControl?.dispose();
      docPanel.dispose();
      if (ownsWorkspace) workspace.close();
      shell.remove();
    },
  };
}

export function mountDealPresentationBuilder(host: HTMLElement, deal: string): () => void {
  const controller = mountPresentationBuilderShell(host, { deal });
  return () => controller.dispose();
}
