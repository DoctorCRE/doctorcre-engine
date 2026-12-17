import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { Presentation } from "../../../../shared/presentation.ts";
import { presentationDigestSchema } from "../../../../shared/presentation.ts";
import { cropUploadSchema } from "../../../../shared/presentation-crop.ts";
import { approvedBrandSchema } from "../../../../shared/presentation-release.ts";
import { Refusal, refuse } from "../../../answer.ts";
import { failureKind } from "../../../failure.ts";
import { type PresentationEnv, presentationRoute } from "../draft-route.ts";
import { projectPresentationTour } from "../route/projection.ts";
import { readPresentation, readPresentationDeal } from "../store.ts";
import {
	tourPacketReceiptSchema,
	tourPacketRequestSchema,
} from "./contract.ts";
import {
	DEFAULT_PRACTICE_BRAND,
	PACKET_FONT_R2_KEY,
	type PacketBrand,
	type PacketFontFace,
	type PacketImageAsset,
	packetFilename,
	packetFontFromBytes,
	packetImageFromBytes,
	packetObjectKey,
} from "./model.ts";
import { buildTourPacketProjection } from "./projection.ts";
import {
	createBrowserRunPdfRenderer,
	isBrowserRunPdfBinding,
	type PacketBucket,
	PacketRenderError,
	type PdfRenderer,
	renderTourPacket,
	storeTourPacketPdf,
} from "./render.ts";

export type PresentationPacketRouteOptions = {
	renderPdf?: PdfRenderer | undefined;
	fonts?: readonly PacketFontFace[] | undefined;
};

type CropMetaRecord = {
	id: string;
	sha256: string;
	contentType: "image/png" | "image/jpeg";
};

function cropObjectKey(deal: string, sha256: string): string {
	return `presentations/${deal}/crops/${sha256}`;
}

function approvedTourCropIds(presentation: Presentation): {
	id: string;
	kind: "photo" | "floor_plan";
}[] {
	const ids = new Map<string, "photo" | "floor_plan">();
	for (const stop of presentation.tour?.stops ?? []) {
		const candidate = presentation.candidates[stop.candidateId];
		if (!candidate) continue;
		for (const item of candidate.media) {
			if (item.approval === "tour" || item.approval === "both") {
				ids.set(item.cropId, item.kind);
			}
		}
	}
	return [...ids.entries()].map(([id, kind]) => ({ id, kind }));
}

async function readStreamBytes(
	stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function loadApprovedCropAssets(
	bucket: PacketBucket,
	deal: string,
	records: readonly CropMetaRecord[],
	kindsById: ReadonlyMap<string, "photo" | "floor_plan">,
): Promise<Map<string, PacketImageAsset>> {
	const assets = new Map<string, PacketImageAsset>();
	const fetched = await Promise.all(
		records.map(async (record) => {
			const kind = kindsById.get(record.id);
			if (!kind) return null;
			const object = await bucket.get(cropObjectKey(deal, record.sha256));
			if (!object) return null;
			const bytes = await readStreamBytes(object.body);
			const actual = createHash("sha256").update(bytes).digest("hex");
			if (actual !== record.sha256) return null;
			return packetImageFromBytes({
				id: record.id,
				kind,
				contentType: record.contentType,
				bytes,
			});
		}),
	);
	for (const asset of fetched) {
		if (asset) assets.set(asset.id, asset);
	}
	return assets;
}

async function loadPinnedFonts(
	bucket: PacketBucket,
	override?: readonly PacketFontFace[],
): Promise<readonly PacketFontFace[] | null> {
	if (override !== undefined) {
		return override.length > 0 ? override : null;
	}
	const fontObj = await bucket.get(PACKET_FONT_R2_KEY);
	if (!fontObj) return null;
	const bytes = await readStreamBytes(fontObj.body);
	if (bytes.byteLength === 0) return null;
	return [
		packetFontFromBytes({
			family: "Inter",
			weight: "100 900",
			style: "normal",
			format: "woff2",
			bytes,
		}),
	];
}

function resolvePdfRenderer(
	env: unknown,
	override?: PdfRenderer,
): PdfRenderer | null {
	if (override) return override;
	if (
		typeof env === "object" &&
		env !== null &&
		"BROWSER" in env &&
		isBrowserRunPdfBinding(env.BROWSER)
	) {
		return createBrowserRunPdfRenderer(env.BROWSER);
	}
	return null;
}

const packetDownloadQuerySchema = z.object({
	disposition: z.enum(["inline", "attachment"]).optional(),
	date: z.iso.date().optional(),
});

export function createPresentationPacketRoute(
	options: PresentationPacketRouteOptions = {},
) {
	return new Hono<PresentationEnv>()
		.post("/tour-packet", bodyLimit({ maxSize: 2 * 1024 * 1024 }), (c) =>
			presentationRoute(
				c,
				c.req.param("deal"),
				async ({ database, user, deal }) => {
					const bucket = c.env.DEAL_DOCUMENTS;
					if (!bucket) {
						return refuse(c, new Refusal(503, "database_unavailable"));
					}
					const body: unknown = await c.req.json().catch(() => ({}));
					const parsed = tourPacketRequestSchema.safeParse(body);
					if (!parsed.success) {
						return refuse(
							c,
							new Refusal(422, "invalid_field_value", {
								fields: ["tourPacket"],
							}),
						);
					}
					const request = parsed.data;
					const renderer = resolvePdfRenderer(c.env, options.renderPdf);
					if (!renderer) {
						return refuse(
							c,
							new Refusal(503, "unhandled_verb_failure", {
								reason: "packet_renderer_unavailable",
							}),
						);
					}

					const loaded = await readPresentationDeal(
						database,
						user,
						deal,
						async (tx) => {
							const draft = await readPresentation(tx, deal);
							const dealRow = await tx
								.selectFrom("deal")
								.select("name")
								.where("id", "=", deal)
								.executeTakeFirst();

							let brand: PacketBrand = DEFAULT_PRACTICE_BRAND;
							if (draft.presentation.brand.kind === "approved") {
								const brandRow = await tx
									.selectFrom("presentation_approved_brand")
									.select("profile")
									.where("id", "=", draft.presentation.brand.brandId)
									.executeTakeFirst();
								const checked = approvedBrandSchema.safeParse(
									brandRow?.profile,
								);
								if (checked.success) {
									brand = checked.data;
								}
							}

							const tour = draft.presentation.tour;
							let targetDate: string | null = null;
							let targetTimeZone = "America/Chicago";
							let sourcePlan: { planId: string; baseRevision: number } | null =
								null;
							let plannedStartTime: string | null = null;

							if (tour) {
								if ("date" in tour.target) {
									targetDate = tour.target.date;
									targetTimeZone = tour.target.timeZone;
								} else {
									const planRow = await tx
										.selectFrom("tour_plan")
										.select(["id", "planned_on", "planned_start_time"])
										.where("id", "=", tour.target.planId)
										.where("deal_id", "=", deal)
										.executeTakeFirst();
									if (planRow) {
										targetDate = planRow.planned_on;
										plannedStartTime = planRow.planned_start_time;
										sourcePlan = {
											planId: tour.target.planId,
											baseRevision: tour.target.baseRevision,
										};
									}
								}
							}

							const wantedCrops = approvedTourCropIds(draft.presentation);
							const cropIds = wantedCrops.map((item) => item.id);
							const cropRows =
								cropIds.length > 0
									? await tx
											.selectFrom("deal_presentation_crop")
											.select(["id", "metadata", "sha256"])
											.where("deal_id", "=", deal)
											.where("id", "in", cropIds)
											.execute()
									: [];
							const crops: CropMetaRecord[] = [];
							for (const row of cropRows) {
								const meta = cropUploadSchema.safeParse(row.metadata);
								if (!meta.success) continue;
								crops.push({
									id: row.id,
									sha256: row.sha256,
									contentType: meta.data.contentType,
								});
							}

							return {
								draft,
								dealName: dealRow?.name ?? null,
								brand,
								targetDate,
								targetTimeZone,
								sourcePlan,
								plannedStartTime,
								wantedCrops,
								crops,
							};
						},
					);

					if (
						request.baseRevision !== undefined &&
						loaded.draft.revision !== request.baseRevision
					) {
						return refuse(
							c,
							new Refusal(409, "version_conflict", {
								latestRevision: loaded.draft.revision,
							}),
						);
					}

					if (
						!loaded.draft.presentation.tour ||
						loaded.draft.presentation.tour.stops.length === 0 ||
						!loaded.targetDate
					) {
						return refuse(
							c,
							new Refusal(422, "invalid_field_value", { fields: ["tour"] }),
						);
					}

					const kindsById = new Map(
						loaded.wantedCrops.map(({ id, kind }) => [id, kind]),
					);
					const [assets, fonts] = await Promise.all([
						loadApprovedCropAssets(bucket, deal, loaded.crops, kindsById),
						loadPinnedFonts(bucket, options.fonts),
					]);
					if (!fonts) {
						return refuse(
							c,
							new Refusal(503, "unhandled_verb_failure", {
								reason: "packet_font_unavailable",
							}),
						);
					}

					const itinerary = projectPresentationTour({
						presentation: loaded.draft.presentation,
						resolvedTarget: {
							date: loaded.targetDate,
							timeZone: loaded.targetTimeZone,
							sourcePlan: loaded.sourcePlan,
							plannedStartTime: loaded.plannedStartTime,
						},
						planningOptions: request.planningOptions,
						routeOutcome: request.routeOutcome,
					});

					const generatedDate =
						request.generatedDate ?? new Date().toISOString().slice(0, 10);
					const title =
						request.title ??
						(loaded.dealName
							? `${loaded.dealName} — Tour Packet`
							: "Tour Packet");

					const projection = buildTourPacketProjection({
						presentation: loaded.draft.presentation,
						draftRevision: loaded.draft.revision,
						itinerary,
						brand: loaded.brand,
						title,
						generatedDate,
						assets,
						...(request.basemapDataUrl
							? {
									basemap: {
										kind: "tigerweb_transportation",
										attribution: itinerary.map.basemap.attribution,
										dataUrl: request.basemapDataUrl,
									},
								}
							: {}),
						fonts,
					});

					let rendered: Awaited<ReturnType<typeof renderTourPacket>>;
					try {
						rendered = await renderTourPacket(projection, renderer);
					} catch (error) {
						const reason =
							error instanceof PacketRenderError
								? error.reason
								: "renderer_failed";
						console.warn("Tour packet render failed:", failureKind(error));
						return refuse(
							c,
							new Refusal(503, "unhandled_verb_failure", { reason }),
						);
					}

					await storeTourPacketPdf(bucket, deal, rendered);

					const filename = packetFilename(itinerary.date);
					const basePath = `/api/engine/deals/${deal}/presentation/tour-packet/${rendered.pdfSha256}`;
					const receipt = tourPacketReceiptSchema.parse({
						schemaVersion: 1,
						templateVersion: rendered.templateVersion,
						draftRevision: loaded.draft.revision,
						contentDigest: rendered.contentDigest,
						pdfSha256: rendered.pdfSha256,
						byteLength: rendered.byteLength,
						pageCount: rendered.pageCount,
						filename,
						previewPath: `${basePath}?disposition=inline`,
						downloadPath: `${basePath}?disposition=attachment`,
						routeStatus: itinerary.route_status,
						stopCount: projection.stops.length,
						missingPhotoStopPositions: projection.stops
							.filter((stop) => !stop.hasApprovedPhoto)
							.map((stop) => stop.position),
						generatedDate,
					});
					return c.json(receipt);
				},
			),
		)
		.get("/tour-packet/:digest", (c) =>
			presentationRoute(
				c,
				c.req.param("deal"),
				async ({ database, user, deal }) => {
					const rawDigest = c.req.param("digest")?.toLowerCase();
					if (
						!presentationDigestSchema.safeParse(rawDigest).success ||
						!rawDigest
					) {
						return refuse(c, new Refusal(404, "not_found"));
					}
					const bucket = c.env.DEAL_DOCUMENTS;
					if (!bucket) {
						return refuse(c, new Refusal(503, "database_unavailable"));
					}
					await readPresentationDeal(database, user, deal, async () => true);
					const file = await bucket.get(packetObjectKey(deal, rawDigest));
					if (!file) return refuse(c, new Refusal(404, "not_found"));
					const bytes = Buffer.from(await readStreamBytes(file.body));
					const actual = createHash("sha256").update(bytes).digest("hex");
					if (actual !== rawDigest) {
						return refuse(c, new Refusal(404, "not_found"));
					}
					const parsedQuery = packetDownloadQuerySchema.safeParse(
						c.req.query(),
					);
					const disposition =
						parsedQuery.success && parsedQuery.data.disposition === "attachment"
							? "attachment"
							: "inline";
					const filename = packetFilename(
						parsedQuery.success ? (parsedQuery.data.date ?? "") : "",
					);
					return new Response(bytes, {
						headers: {
							"Cache-Control": "private, no-store",
							"Content-Type": "application/pdf",
							"Content-Length": String(bytes.byteLength),
							"Content-Disposition": `${disposition}; filename="${filename}"`,
							"X-Content-Type-Options": "nosniff",
							"X-Packet-Sha256": rawDigest,
						},
					});
				},
			),
		);
}
