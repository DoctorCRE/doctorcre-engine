import { z } from "zod";
import type {
  Candidate,
  PresentationDraft,
  PresentationPublication,
  PresentationPublicationState,
  PresentationPublishRequest,
} from "../../../../shared/presentation-wire.ts";
import { dom } from "../dom.ts";
import { readAppResponseJson, reportAppFailure } from "../failure-report.ts";
import { type Brand, checkBrand } from "./brand.ts";
import type { GuidanceLessons, StagedLesson } from "./guidance.ts";
import type { HeadingAlias } from "./listing.ts";
import { PresentationRequestError, type PresentationWorkspace } from "./workspace.ts";

export type PresentationFetch = (path: string, options?: RequestInit) => Promise<Response>;

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.int().min(1);
const nullableRevision = z.int().min(0).nullable();
const unitSchema = z.enum(["sq_ft", "acre", "USD", "USD_per_sq_ft", "year", "text"]);
const factFieldSchema = z.enum([
  "buildingArea",
  "offeredArea",
  "leasedArea",
  "landArea",
  "salePrice",
  "leaseRate",
  "operatingExpenses",
  "tenantAllowance",
  "yearBuilt",
  "use",
  "parking",
  "availability",
  "parcelId",
  "ownerOfRecord",
  "assessedValue",
  "marketValue",
  "taxableValue",
  "landUse",
  "zoning",
]);
const guidanceBodySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("heading_alias"),
    provider: z.string(),
    heading: z.string(),
    field: factFieldSchema,
    unit: unitSchema,
  }),
  z.object({ kind: z.literal("presentation_copy"), text: z.string() }),
]);

const guidanceResponseSchema = z.object({
  suggestions: z.array(z.object({ body: guidanceBodySchema, deals: z.int(), corrections: z.int() })),
  reviews: z.array(
    z.object({
      itemId: z.string(),
      version: z.int(),
      status: z.enum(["draft", "proposed", "approved", "declined", "retired"]),
      scope: z.enum(["personal", "shared"]),
      body: guidanceBodySchema,
    }),
  ),
  current: z.array(
    z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("heading_alias"),
        itemId: z.string(),
        version: z.int(),
        provider: z.string(),
        heading: z.string(),
        field: factFieldSchema,
        unit: unitSchema,
      }),
      z.object({
        kind: z.literal("presentation_copy"),
        itemId: z.string(),
        version: z.int(),
        text: z.string(),
      }),
    ]),
  ),
});

export const publicationStateSchema = z.object({
  website: z
    .object({
      releaseId: z.string(),
      websiteRevision: revision,
      draftRevision: nullableRevision,
      url: z.string().nullable(),
    })
    .nullable(),
  tours: z.array(
    z.object({
      planId: z.string(),
      releaseId: z.string(),
      itineraryId: z.string(),
      planRevision: revision,
      draftRevision: nullableRevision,
      pdf: z.string().nullable(),
    }),
  ),
  sharedProperties: z.array(z.object({ propertyId: z.string(), releaseId: z.string() })),
}) satisfies z.ZodType<PresentationPublicationState>;

const audienceMemberSchema = z.object({ partyId: z.string(), name: z.string() });
const sharedPropertySchema = z.object({ propertyId: z.string(), label: z.string(), alreadyShared: z.boolean() });
const websiteTargetSchema = z.object({
  kind: z.literal("website"),
  revision,
  digest,
  websiteBase: z.object({ releaseId: z.string(), revision }).nullable(),
});
const tourTargetSchema = z.object({
  kind: z.literal("tour"),
  revision,
  digest,
  planBase: z.object({ planId: z.string(), baseRevision: z.int().min(0) }).nullable(),
  tourReleaseBase: z.object({ releaseId: z.string(), itineraryId: z.string() }).nullable(),
  pdf: digest,
});

const reviewCandidateSummary = z.object({
  id: z.string(),
  propertyId: z.string().optional(),
  identity: z.object({
    address: z.object({
      street: z.string(),
      city: z.string().optional(),
      region: z.string().optional(),
      postalCode: z.string().optional(),
    }),
    suite: z.string().optional(),
  }),
  offering: z.enum(["sale", "lease", "sale_and_lease"]),
  facts: z.record(z.string(), z.unknown()),
  media: z.array(z.object({ cropId: z.string(), kind: z.enum(["photo", "floor_plan"]) })),
  websiteNote: z.string().optional(),
});

const reviewSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("website"),
    target: websiteTargetSchema,
    projection: z.object({
      schemaVersion: z.literal(1),
      templateVersion: z.int(),
      brand: z.object({
        name: z.string(),
        disclosure: z.string().optional(),
        primaryColor: z.string(),
        accentColor: z.string(),
        logoAssetId: z.string().optional(),
      }),
      assets: z.array(z.object({ id: z.string(), sha256: digest })),
      kind: z.literal("website"),
      candidates: z.array(reviewCandidateSummary),
      compatibility: z.array(
        z.object({ propertyId: z.string(), candidateId: z.string(), photoCropId: z.string().optional() }),
      ),
    }),
    audience: z.array(audienceMemberSchema),
    sharing: z.array(sharedPropertySchema),
    url: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("tour"),
    target: tourTargetSchema,
    timeZone: z.string(),
    stops: z.array(
      z.object({
        stopId: z.string(),
        candidateId: z.string(),
        propertyId: z.string(),
        appointmentLocal: z.string().nullable(),
      }),
    ),
    candidates: z.array(reviewCandidateSummary),
    audience: z.array(audienceMemberSchema),
  }),
]);

const publicationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("website"),
    replayed: z.literal(true).optional(),
    releaseId: z.string(),
    websiteRevision: revision,
    url: z.string(),
    propertyReleaseIds: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("tour"),
    replayed: z.literal(true).optional(),
    releaseId: z.string(),
    itineraryId: z.string(),
    planId: z.string(),
    planRevision: revision,
    pdf: digest,
  }),
]) satisfies z.ZodType<PresentationPublication>;

type WebsiteReview = Extract<z.infer<typeof reviewSchema>, { kind: "website" }>;
type TourReview = Extract<z.infer<typeof reviewSchema>, { kind: "tour" }>;
type Approval = Candidate["media"][number]["approval"];

const approvalChoices: [Approval, string][] = [
  ["held", "Held (private)"],
  ["website", "Approved for website"],
  ["tour", "Approved for tour packet"],
  ["both", "Approved for website & tour"],
];

function candidateName(candidate: Candidate): string {
  return candidate.identity.suite
    ? `${candidate.identity.address.street}, Suite ${candidate.identity.suite}`
    : candidate.identity.address.street;
}

export async function readPresentationGuidance(
  deal: string,
  fetchImpl: PresentationFetch,
): Promise<{ lessons: GuidanceLessons; aliases: HeadingAlias[] }> {
  const response = await fetchImpl(`/api/engine/deals/${encodeURIComponent(deal)}/presentation/guidance`, {
    method: "GET",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new PresentationRequestError(response.status);
  const parsed = guidanceResponseSchema.parse(
    await readAppResponseJson(response, "Could not read presentation guidance."),
  );
  const aliases = parsed.current.flatMap((item): HeadingAlias[] =>
    item.kind === "heading_alias"
      ? [{ provider: item.provider, heading: item.heading, field: item.field, unit: item.unit }]
      : [],
  );
  return { lessons: { suggestions: parsed.suggestions, reviews: parsed.reviews }, aliases };
}

export async function stagePresentationLessonRequest(
  deal: string,
  lesson: StagedLesson,
  fetchImpl: PresentationFetch,
): Promise<void> {
  const response = await fetchImpl(`/api/engine/deals/${encodeURIComponent(deal)}/presentation/guidance`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), scope: lesson.scope, body: lesson.body }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new PresentationRequestError(response.status);
}

export async function readPublicationState(
  deal: string,
  fetchImpl: PresentationFetch,
): Promise<PresentationPublicationState> {
  const response = await fetchImpl(`/api/engine/deals/${encodeURIComponent(deal)}/presentation/publication`, {
    method: "GET",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new PresentationRequestError(response.status);
  return publicationStateSchema.parse(await readAppResponseJson(response, "Could not read publication state."));
}

export async function readWebsitePreviewBrand(deal: string, fetchImpl: PresentationFetch): Promise<Brand | undefined> {
  const response = await fetchImpl(`/api/engine/deals/${encodeURIComponent(deal)}/presentation/review`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "website" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) return undefined;
  const parsed = reviewSchema.safeParse(await response.json().catch(() => undefined));
  return parsed.success && parsed.data.kind === "website" ? checkBrand(parsed.data.projection.brand) : undefined;
}

export function mountMediaApprovalPanel(host: HTMLElement, workspace: PresentationWorkspace) {
  const { el } = dom(host.ownerDocument);
  const status = el("p", { role: "status", class: "deal-client-portal-none" });
  const list = el("ul", { class: "presentation-media-list", "aria-label": "Media approvals" });
  const section = el(
    "section",
    { class: "presentation-builder-card", "aria-label": "Media approvals" },
    el("h4", null, "Media approvals"),
    status,
    list,
  );
  let busy = false;

  function render(draft: PresentationDraft) {
    const items = draft.presentation.websiteOrder.flatMap((candidateId) => {
      const candidate = draft.presentation.candidates[candidateId];
      if (!candidate || candidate.media.length === 0) return [];
      const title = candidateName(candidate);
      return candidate.media.map((asset) => {
        const select = el(
          "select",
          {
            "aria-label": `Approval for ${title} ${asset.kind === "photo" ? "photo" : "floor plan"}`,
            "data-media-approval": asset.cropId,
          },
          approvalChoices.map(([value, label]) => el("option", { value }, label)),
        );
        select.value = asset.approval;
        select.disabled = busy;
        select.addEventListener("change", () => {
          const nextApproval = approvalChoices.find(([value]) => value === select.value)?.[0];
          if (!nextApproval || busy) return;
          busy = true;
          status.textContent = "Saving media approval…";
          void workspace
            .edit(
              [{ op: "setMediaApproval", candidateId: candidate.id, cropId: asset.cropId, approval: nextApproval }],
              draft.revision,
            )
            .then(() => {
              status.textContent = "Media approval saved.";
            })
            .catch(() => {
              status.textContent = "Could not update media approval. Try again.";
            })
            .finally(() => {
              busy = false;
              if (workspace.draft) render(workspace.draft);
            });
        });
        const src = `/api/engine/deals/${encodeURIComponent(workspace.deal)}/presentation/crops/${encodeURIComponent(asset.cropId)}`;
        return el(
          "li",
          { class: "presentation-media-item", "data-crop-id": asset.cropId },
          el("img", { src, alt: `${title} ${asset.kind === "photo" ? "photo" : "floor plan"}`, loading: "lazy" }),
          el(
            "div",
            { class: "presentation-media-meta" },
            el("strong", null, title),
            el("span", { class: "deal-client-portal-none" }, asset.kind === "photo" ? "Photo" : "Floor plan"),
            select,
          ),
        );
      });
    });
    list.replaceChildren(...items);
    if (items.length === 0) status.textContent = "No extracted photos or floor plans yet.";
  }

  host.append(section);
  const unsubscribe = workspace.subscribe(render);
  return () => {
    unsubscribe();
    section.remove();
  };
}

export type LatestPacketReceipt = { pdfSha256: string; draftRevision: number };

export function mountPublishPanel(
  host: HTMLElement,
  workspace: PresentationWorkspace,
  options: {
    fetchImpl: PresentationFetch;
    getLatestPacket: () => LatestPacketReceipt | undefined;
    onPublished: (state: PresentationPublicationState) => void;
    onWebsiteBrand?: ((brand: Brand) => void) | undefined;
  },
) {
  const { el } = dom(host.ownerDocument);
  const basePath = `/api/engine/deals/${encodeURIComponent(workspace.deal)}/presentation`;
  const reviewWebsiteBtn = el("button", { type: "button", class: "btn", "data-review-website": "" }, "Review website");
  const websiteStatus = el("p", { role: "status", class: "deal-client-portal-none" });
  const websiteReviewBox = el("div", { class: "presentation-review-box", "data-website-review": "" });

  const reviewTourBtn = el("button", { type: "button", class: "btn", "data-review-tour": "" }, "Review tour");
  const tourStatus = el("p", { role: "status", class: "deal-client-portal-none" });
  const tourReviewBox = el("div", { class: "presentation-review-box", "data-tour-review": "" });

  const section = el(
    "section",
    { class: "presentation-publish-panel", "aria-label": "Review and publish" },
    el(
      "div",
      { class: "presentation-builder-card" },
      el("h4", null, "Website release"),
      el("div", { class: "deal-client-portal-line" }, reviewWebsiteBtn),
      websiteStatus,
      websiteReviewBox,
    ),
    el(
      "div",
      { class: "presentation-builder-card" },
      el("h4", null, "Tour & packet release"),
      el("div", { class: "deal-client-portal-line" }, reviewTourBtn),
      tourStatus,
      tourReviewBox,
    ),
  );

  let websiteReview: WebsiteReview | undefined;
  let websitePublishKey: string | undefined;
  let tourReview: TourReview | undefined;
  let tourPublishKey: string | undefined;
  let busy = false;

  async function notifyPublicationState() {
    try {
      const state = await readPublicationState(workspace.deal, options.fetchImpl);
      options.onPublished(state);
    } catch (error) {
      reportAppFailure("Could not refresh publication state.", error);
    }
    host.dispatchEvent(new CustomEvent("deal-client-portal-changed", { bubbles: true }));
  }

  function renderWebsiteReview() {
    const draft = workspace.draft;
    reviewWebsiteBtn.disabled = busy || !draft || draft.presentation.websiteOrder.length === 0;
    if (!websiteReview) {
      websiteReviewBox.replaceChildren();
      return;
    }
    const review = websiteReview;
    const stale = Boolean(draft && draft.revision !== review.target.revision);
    const approveBox = el("input", { type: "checkbox", name: "approveSharing", "data-approve-sharing": "" });
    const publishBtn = el(
      "button",
      { type: "button", class: "btn btn-primary", "data-publish-website": "", disabled: "" },
      "Publish website",
    );
    const syncButton = () => {
      publishBtn.disabled = busy || stale || !approveBox.checked;
    };
    approveBox.addEventListener("change", syncButton);
    publishBtn.addEventListener("click", () => {
      if (!approveBox.checked || busy || stale) return;
      busy = true;
      syncButton();
      websiteStatus.textContent = "Publishing website…";
      websitePublishKey ??= crypto.randomUUID();
      const payload: PresentationPublishRequest = {
        idempotencyKey: websitePublishKey,
        target: review.target,
        sharing: {
          propertyIds: review.sharing.map(({ propertyId }) => propertyId),
          audience: review.audience.map(({ partyId }) => partyId),
        },
      };
      void options
        .fetchImpl(`${basePath}/publish`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(20_000),
        })
        .then(async (response) => {
          if (!response.ok) throw new PresentationRequestError(response.status);
          const published = publicationSchema.parse(
            await readAppResponseJson(response, "Could not read website publication receipt."),
          );
          if (published.kind !== "website") throw new Error("Unexpected publication kind");
          websiteReview = undefined;
          websitePublishKey = undefined;
          websiteStatus.replaceChildren(
            "Website published. ",
            el("a", { href: published.url, target: "_blank", rel: "noopener noreferrer" }, "Open published website"),
          );
          await notifyPublicationState();
        })
        .catch((error) => {
          if (error instanceof PresentationRequestError && error.status === 409) {
            websitePublishKey = undefined;
            websiteStatus.textContent = "Website or draft changed. Review again before publishing.";
          } else {
            websiteStatus.textContent = "Could not publish website. Try again.";
          }
        })
        .finally(() => {
          busy = false;
          renderWebsiteReview();
        });
    });

    const audienceText = review.audience.length
      ? review.audience.map(({ name }) => name).join(", ")
      : "No enrolled contacts yet";
    const sharingRows = review.sharing.length
      ? el(
          "ul",
          { class: "deal-client-portal-list" },
          review.sharing.map(({ label, alreadyShared }) =>
            el("li", null, el("span", null, label), el("small", null, alreadyShared ? "Already shared" : "Will share")),
          ),
        )
      : el("p", { class: "deal-client-portal-none" }, "No linked properties require new sharing.");

    websiteReviewBox.replaceChildren(
      stale
        ? el(
            "p",
            { role: "alert", class: "deal-client-portal-warning" },
            "Draft changed. Review website again before publishing.",
          )
        : "",
      el(
        "p",
        null,
        `${review.projection.candidates.length} ${review.projection.candidates.length === 1 ? "property" : "properties"} ready to publish`,
      ),
      el("p", { class: "deal-client-portal-none" }, `Audience: ${audienceText}`),
      review.url
        ? el(
            "p",
            { class: "deal-client-portal-none" },
            el("a", { href: review.url, target: "_blank", rel: "noopener noreferrer" }, "Open published website"),
          )
        : "",
      el("h5", null, "Properties shared for feedback"),
      sharingRows,
      el("label", null, approveBox, " Approve sharing these properties for client feedback"),
      el("div", { class: "deal-client-portal-line" }, publishBtn),
    );
    syncButton();
  }

  function renderTourReview() {
    const draft = workspace.draft;
    const packet = options.getLatestPacket();
    const hasStops = Boolean(draft?.presentation.tour?.stops.length);
    const packetReady = Boolean(packet && draft && packet.draftRevision === draft.revision);
    reviewTourBtn.disabled = busy || !hasStops || !packetReady;
    if (!hasStops) {
      tourStatus.textContent = "Stage tour stops before reviewing a tour publication.";
    } else if (!packetReady && !tourReview) {
      tourStatus.textContent = "Preview tour packet first so it is ready to publish.";
    }
    if (!tourReview) {
      tourReviewBox.replaceChildren();
      return;
    }
    const review = tourReview;
    const stale = Boolean(draft && draft.revision !== review.target.revision);
    const publishBtn = el(
      "button",
      { type: "button", class: "btn btn-primary", "data-publish-tour": "" },
      "Publish tour",
    );
    publishBtn.disabled = busy || stale;
    publishBtn.addEventListener("click", () => {
      if (busy || stale) return;
      busy = true;
      publishBtn.disabled = true;
      tourStatus.textContent = "Publishing tour…";
      tourPublishKey ??= crypto.randomUUID();
      const payload: PresentationPublishRequest = {
        idempotencyKey: tourPublishKey,
        target: review.target,
        timeZone: review.timeZone,
      };
      void options
        .fetchImpl(`${basePath}/publish`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(20_000),
        })
        .then(async (response) => {
          if (!response.ok) throw new PresentationRequestError(response.status);
          const published = publicationSchema.parse(
            await readAppResponseJson(response, "Could not read tour publication receipt."),
          );
          if (published.kind !== "tour") throw new Error("Unexpected publication kind");
          tourReview = undefined;
          tourPublishKey = undefined;
          tourStatus.textContent = "Tour published with tour packet ready.";
          await notifyPublicationState();
        })
        .catch((error) => {
          if (error instanceof PresentationRequestError && error.status === 409) {
            tourPublishKey = undefined;
            tourStatus.textContent = "Tour plan or draft changed. Review again before publishing.";
          } else {
            tourStatus.textContent = "Could not publish tour. Try again.";
          }
        })
        .finally(() => {
          busy = false;
          renderTourReview();
        });
    });

    const audienceText = review.audience.length
      ? review.audience.map(({ name }) => name).join(", ")
      : "No enrolled contacts yet";
    tourReviewBox.replaceChildren(
      stale
        ? el(
            "p",
            { role: "alert", class: "deal-client-portal-warning" },
            "Draft changed. Preview tour packet and review tour again.",
          )
        : "",
      el("p", null, `${review.stops.length} ${review.stops.length === 1 ? "stop" : "stops"} · ${review.timeZone}`),
      el("p", { class: "deal-client-portal-none" }, `Audience: ${audienceText}`),
      el("p", { class: "deal-client-portal-none" }, "Tour packet ready"),
      el(
        "ol",
        { class: "deal-client-portal-list" },
        review.stops.map((stop, index) => {
          const candidate = review.candidates.find(({ id }) => id === stop.candidateId);
          const label = candidate
            ? candidate.identity.suite
              ? `${candidate.identity.address.street}, Suite ${candidate.identity.suite}`
              : candidate.identity.address.street
            : `Stop ${index + 1}`;
          return el("li", null, `${index + 1}. ${stop.appointmentLocal ? `${stop.appointmentLocal} · ` : ""}${label}`);
        }),
      ),
      el("div", { class: "deal-client-portal-line" }, publishBtn),
    );
  }

  reviewWebsiteBtn.addEventListener("click", () => {
    if (busy) return;
    busy = true;
    reviewWebsiteBtn.disabled = true;
    websiteStatus.textContent = "Preparing website review…";
    void options
      .fetchImpl(`${basePath}/review`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "website" }),
        signal: AbortSignal.timeout(20_000),
      })
      .then(async (response) => {
        if (!response.ok) throw new PresentationRequestError(response.status);
        const parsed = reviewSchema.parse(await readAppResponseJson(response, "Could not read website review."));
        if (parsed.kind !== "website") throw new Error("Unexpected review kind");
        websiteReview = parsed;
        websitePublishKey = undefined;
        const resolvedBrand = checkBrand(parsed.projection.brand);
        if (resolvedBrand) options.onWebsiteBrand?.(resolvedBrand);
        websiteStatus.textContent = "Website review ready. Confirm sharing approval to publish.";
      })
      .catch(() => {
        websiteStatus.textContent = "Could not prepare website review. Ensure properties are linked and try again.";
      })
      .finally(() => {
        busy = false;
        renderWebsiteReview();
      });
  });

  reviewTourBtn.addEventListener("click", () => {
    const draft = workspace.draft;
    const packet = options.getLatestPacket();
    if (busy || !draft || !packet || packet.draftRevision !== draft.revision) return;
    const timeZone =
      draft.presentation.tour && "timeZone" in draft.presentation.tour.target
        ? draft.presentation.tour.target.timeZone
        : undefined;
    busy = true;
    reviewTourBtn.disabled = true;
    tourStatus.textContent = "Preparing tour review…";
    void options
      .fetchImpl(`${basePath}/review`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "tour", pdf: packet.pdfSha256, ...(timeZone && { timeZone }) }),
        signal: AbortSignal.timeout(20_000),
      })
      .then(async (response) => {
        if (!response.ok) throw new PresentationRequestError(response.status);
        const parsed = reviewSchema.parse(await readAppResponseJson(response, "Could not read tour review."));
        if (parsed.kind !== "tour") throw new Error("Unexpected review kind");
        tourReview = parsed;
        tourPublishKey = undefined;
        tourStatus.textContent = "Tour review ready.";
      })
      .catch(() => {
        tourStatus.textContent = "Could not prepare tour review. Check stops, times, and tour packet.";
      })
      .finally(() => {
        busy = false;
        renderTourReview();
      });
  });

  host.append(section);
  const unsubscribe = workspace.subscribe(() => {
    renderWebsiteReview();
    renderTourReview();
  });
  return {
    refreshPacketState() {
      renderTourReview();
    },
    dispose() {
      unsubscribe();
      section.remove();
    },
  };
}
