import type { Candidate, Presentation, PresentationPublicationState } from "../../../../shared/presentation-wire.ts";
import type { TourItineraryProjection, TourPlanningOptions } from "../../../../shared/tours.ts";
import { dom } from "../dom.ts";
import {
  type LatestPacketReceipt,
  mountMediaApprovalPanel,
  mountPublishPanel,
  type PresentationFetch,
  readPresentationGuidance,
  readPublicationState,
  stagePresentationLessonRequest,
} from "./builder-shell-publish.ts";
import { mountPresentationDocPanel } from "./doc-panel.ts";
import { mountPresentationDraft } from "./draft.ts";
import { mountPresentationGuidance } from "./guidance.ts";
import type { HeadingAlias } from "./listing.ts";
import { mountPresentationParcelPanel } from "./parcel-panel.ts";
import { type ListingReader, mountListingImport, workerListingReader } from "./pdf-import.ts";
import { type EditableTourPlanSummary, mountPresentationTourEditor } from "./tour-editor.ts";
import { computeTourMapBounds } from "./tour-map.ts";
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

const DEFAULT_BRAND = {
  name: "DoctorCRE",
  primaryColor: "#14213d",
  accentColor: "#d97706",
};

function candidateAddress(candidate: Candidate): string {
  const { street, city, region, postalCode } = candidate.identity.address;
  const locality = [city, region].filter(Boolean).join(", ");
  return [street, [locality, postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

function candidateTitle(candidate: Candidate): string {
  return candidate.identity.suite
    ? `${candidate.identity.address.street}, Suite ${candidate.identity.suite}`
    : candidate.identity.address.street;
}

function parseClockMinutes(clock: string | undefined): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(clock ?? "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function formatClockMinutes(total: number): string {
  const normalized = ((total % 1440) + 1440) % 1440;
  return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
}

function defaultPrepareTour({
  tour,
  options,
  candidates,
}: {
  tour: NonNullable<Presentation["tour"]>;
  options: TourPlanningOptions;
  candidates: Presentation["candidates"];
}): Promise<TourItineraryProjection> {
  const buffer = options.buffer_minutes ?? 10;
  const date = "date" in tour.target ? tour.target.date : new Date().toISOString().slice(0, 10);
  const timeZone = "timeZone" in tour.target ? tour.target.timeZone : "America/Chicago";
  let cursor: number | null = null;
  const stops = tour.stops.map((stop, index) => {
    const position = index + 1;
    const candidate = candidates[stop.candidateId];
    const stopOpt = options.stops?.[String(position)];
    const visitMinutes = stopOpt?.duration_minutes ?? stop.visitMinutes ?? 30;
    const explicitStart = parseClockMinutes(stop.appointmentLocal);
    const start = explicitStart ?? (cursor !== null ? cursor + buffer : null);
    const end = start !== null ? start + visitMinutes : null;
    cursor = end;
    const address =
      stop.destination.state === "reviewed"
        ? stop.destination.address
        : candidate
          ? candidateAddress(candidate)
          : "Address pending";
    const point = stop.destination.state === "reviewed" ? stop.destination.point : null;
    return {
      position,
      stop_id: stop.id,
      candidate_id: stop.candidateId,
      property_id: candidate?.propertyId ?? null,
      label: candidate ? candidateTitle(candidate) : `Stop ${position}`,
      address,
      suite: candidate?.identity.suite ?? null,
      appointment_local: stop.appointmentLocal ?? null,
      scheduled_start_local: start !== null ? formatClockMinutes(start) : null,
      scheduled_end_local: end !== null ? formatClockMinutes(end) : null,
      visit_minutes: visitMinutes,
      opens_at: stopOpt?.opens_at ?? null,
      closes_at: stopOpt?.closes_at ?? null,
      access_note: stopOpt?.access_note ?? null,
      destination_state: stop.destination.state,
      destination_point: point,
      directions_url: address
        ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`
        : null,
      fingerprint: `${stop.id}:${stop.appointmentLocal ?? ""}:${visitMinutes}`,
    };
  });
  const legs = stops.slice(1).map((stop, index) => {
    const previous = stops[index];
    const stopOpt = options.stops?.[String(stop.position)];
    const manual = stopOpt?.travel_minutes;
    return {
      from_stop_id: previous?.stop_id ?? "",
      to_stop_id: stop.stop_id,
      from_position: index + 1,
      to_position: stop.position,
      status: manual !== undefined ? ("manual" as const) : ("provider_unavailable" as const),
      source: manual !== undefined ? ("manual" as const) : ("unavailable" as const),
      minutes: manual ?? null,
      buffer_minutes: buffer,
      distance_meters: null,
      duration_seconds: null,
      label: manual !== undefined ? `${manual} min entered travel` : "Driving time not loaded",
    };
  });
  const missingPins = stops.some((stop) => stop.destination_state !== "reviewed");
  const routeStatus = stops.length <= 1 ? "none" : missingPins ? "missing_coordinates" : "provider_unavailable";
  const pins = stops.map((stop) => ({
    stop_id: stop.stop_id,
    candidate_id: stop.candidate_id,
    position: stop.position,
    label: stop.label,
    address: stop.address,
    destination_state: stop.destination_state,
    point: stop.destination_point,
  }));
  const points = pins.flatMap((pin) => (pin.point ? [pin.point] : []));
  const bounds = points.length > 0 ? computeTourMapBounds(points) : null;
  const itineraryLines = stops.map((stop) => `${stop.position}. ${stop.scheduled_start_local ?? "TBD"} ${stop.label}`);
  return Promise.resolve({
    schema_version: 1,
    date,
    time_zone: timeZone,
    source_plan:
      "planId" in tour.target ? { plan_id: tour.target.planId, base_revision: tour.target.baseRevision } : null,
    buffer_minutes: buffer,
    can_finalize: true,
    suggested_order: stops.map(({ position }) => position),
    issues: [],
    route_binding_key: stops.map(({ stop_id }) => stop_id).join(","),
    route_status: routeStatus,
    route_provider: null,
    route_retrieved_at: null,
    route_map_data_version: null,
    stops,
    legs,
    map: {
      mode: bounds ? "mapped" : "no_pin_fallback",
      bounds,
      pins,
      route_geometry: null,
      route_status: routeStatus,
      basemap: {
        kind: "tigerweb_transportation",
        attribution: "U.S. Census Bureau TIGERweb",
        export_url: null,
      },
    },
    map_sheet: itineraryLines.join("\n"),
    client_itinerary: itineraryLines.join("\n"),
  });
}

export type PresentationBuilderShellOptions = {
  deal: string;
  workspace?: PresentationWorkspace | undefined;
  fetchImpl?: PresentationFetch | undefined;
  createReader?: (() => ListingReader) | undefined;
  packetClient?: TourPacketClient | undefined;
  existingPlans?: readonly EditableTourPlanSummary[] | undefined;
  title?: string | undefined;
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
  }

  function renderVersionBanner() {
    const draftRev = workspace.draft?.revision;
    const stagedText = draftRev ? `Staged draft · rev ${draftRev}` : "Staged draft · none yet";
    const site = publicationState?.website;
    const siteNode = site
      ? el(
          "span",
          { class: "presentation-version-pill", "data-published-website": String(site.websiteRevision) },
          `Published website · rev ${site.websiteRevision}`,
          site.url ? [" · ", el("a", { href: site.url, target: "_blank", rel: "noopener noreferrer" }, "Open")] : "",
        )
      : el("span", { class: "deal-client-portal-none" }, "Website not published");
    const tour = publicationState?.tours[0];
    const tourNode = tour
      ? el(
          "span",
          { class: "presentation-version-pill", "data-published-tour": String(tour.planRevision) },
          `Published tour · rev ${tour.planRevision}${tour.pdf ? ` · PDF ${tour.pdf.slice(0, 8)}` : ""}`,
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
  const disposeWebsite = mountWebsitePreview(websitePanel, workspace, {
    title: options.title ?? "Client presentation",
    brand: DEFAULT_BRAND,
    assets: new Map(),
  });
  const tourEditor = mountPresentationTourEditor(tourEditorSlot, {
    workspace,
    prepareTour: defaultPrepareTour,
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
  });

  void refreshGuidance();
  void refreshPublication();

  return {
    workspace,
    selectTab,
    refreshGuidance,
    refreshPublication,
    dispose() {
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
