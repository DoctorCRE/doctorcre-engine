import { z } from "zod";
import {
	presentationDigestSchema,
	presentationPageSchema,
} from "../../../../shared/presentation.ts";
import type {
	TourPlanningOptions,
	TourRouteFetchOutcome,
} from "../../../../shared/tours.ts";
import { PACKET_MAX_PDF_BYTES, PACKET_TEMPLATE_VERSION } from "./model.ts";

const IMAGE_DATA_URL = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/;

const coordinateSchema = z.tuple([
	z.number().min(-180).max(180),
	z.number().min(-90).max(90),
]);

const tourRouteLegSchema = z.strictObject({
	from_stop_id: z.uuid(),
	to_stop_id: z.uuid(),
	from_point: coordinateSchema,
	to_point: coordinateSchema,
	duration_seconds: z.number().nonnegative().max(86_400),
	distance_meters: z.number().nonnegative().max(5_000_000),
	drive_minutes: z.int().nonnegative().max(1440),
	geometry: z.array(coordinateSchema).min(2).max(20_000),
});

const tourRouteResultSchema = z.strictObject({
	binding_key: z.string().trim().min(1).max(300),
	provider: z.string().trim().min(1).max(120),
	profile: z.literal("driving"),
	retrieved_at: z.string().trim().min(1).max(64),
	map_data_version: z.string().trim().min(1).max(120).optional(),
	geometry: z.array(coordinateSchema).min(2).max(50_000),
	legs: z.array(tourRouteLegSchema).max(100),
});

const tourRouteOutcomeSchema: z.ZodType<TourRouteFetchOutcome> =
	z.discriminatedUnion("status", [
		z.strictObject({
			status: z.literal("ok"),
			route: tourRouteResultSchema,
		}),
		z.strictObject({
			status: z.literal("provider_unavailable"),
			reason: z.string().trim().min(1).max(400),
			retrieved_at: z.string().trim().min(1).max(64),
		}),
		z.strictObject({
			status: z.literal("missing_coordinates"),
			missing_stop_ids: z.array(z.uuid()).max(100),
		}),
		z.strictObject({ status: z.literal("insufficient_stops") }),
	]);

const localTime = z.iso.time({ precision: -1 });
const tourStopPlanningSchema = z.strictObject({
	duration_minutes: z.int().min(1).max(1440).optional(),
	travel_minutes: z.int().min(0).max(1440).optional(),
	opens_at: localTime.optional(),
	closes_at: localTime.optional(),
	access_note: z.string().trim().min(1).max(400).optional(),
});

const tourPlanningOptionsSchema: z.ZodType<TourPlanningOptions> =
	z.strictObject({
		buffer_minutes: z.int().min(0).max(240).optional(),
		stops: z
			.record(z.string().regex(/^\d{1,3}$/), tourStopPlanningSchema)
			.optional(),
	});

export const tourPacketRequestSchema = z.strictObject({
	baseRevision: z.int().min(0).max(2_147_483_646).optional(),
	title: z.string().trim().min(1).max(200).optional(),
	generatedDate: z.iso.date().optional(),
	planningOptions: tourPlanningOptionsSchema.optional(),
	routeOutcome: tourRouteOutcomeSchema.optional(),
	basemapDataUrl: z.string().regex(IMAGE_DATA_URL).max(2_500_000).optional(),
});

const routeStatusSchema = z.enum([
	"road",
	"manual",
	"provider_unavailable",
	"missing_coordinates",
	"reordered",
	"none",
]);

export const tourPacketReceiptSchema = z.strictObject({
	schemaVersion: z.literal(1),
	templateVersion: z.literal(PACKET_TEMPLATE_VERSION),
	draftRevision: z.int().min(0),
	contentDigest: presentationDigestSchema,
	pdfSha256: presentationDigestSchema,
	byteLength: z.int().positive().max(PACKET_MAX_PDF_BYTES),
	pageCount: z.int().positive().max(1000),
	filename: z.string().regex(/^[A-Za-z0-9._-]{1,120}\.pdf$/),
	previewPath: z.string().min(1).max(400),
	downloadPath: z.string().min(1).max(400),
	routeStatus: routeStatusSchema,
	stopCount: z.int().positive().max(100),
	missingPhotoStopPositions: z.array(presentationPageSchema).max(100),
	generatedDate: z.iso.date(),
});
