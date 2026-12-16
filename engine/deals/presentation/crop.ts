import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
	type CropUpload,
	cropReadSchema,
	cropUploadSchema,
	presentationCropByteLimit,
} from "../../../shared/presentation-crop.ts";
import { Refusal, refuse } from "../../answer.ts";
import { checkFile } from "../../client-portal/file-check.ts";
import { nextTransaction } from "../../next-connection.ts";
import { ACTING_USER, stampNextSave } from "../../next-save.ts";
import { isUuid } from "../../request-shape.ts";
import { invalidPresentation } from "./contract.ts";
import { type PresentationEnv, presentationRoute } from "./draft-route.ts";
import { readPresentationDeal } from "./store.ts";

const objectKey = (deal: string, digest: string) =>
	`presentations/${deal}/crops/${digest}`;
const notFound = new Refusal(404, "not_found");

function jpegDimensions(bytes: Buffer) {
	for (let offset = 2; offset + 4 < bytes.length; ) {
		while (bytes[offset] === 0xff) offset++;
		const marker = bytes[offset++];
		if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
			return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
		}
		if (marker === 0xda || marker === 0xd9) break;
		offset += bytes.readUInt16BE(offset);
	}
	return [];
}

function matchesImage(bytes: Buffer, crop: CropUpload) {
	if (bytes.byteLength !== crop.bytes || !checkFile(bytes, crop.contentType))
		return false;
	const [width, height] =
		crop.contentType === "image/png"
			? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
			: jpegDimensions(bytes);
	return (
		width === crop.pixelWidth &&
		height === crop.pixelHeight &&
		createHash("sha256").update(bytes).digest("hex") === crop.sha256
	);
}

const cropFormSchema = z.strictObject({
	metadata: z.string().max(2048),
	image: z.custom<File>((value) => value instanceof File),
});

function parseMetadata(value: string) {
	let raw: unknown;
	try {
		raw = JSON.parse(value);
	} catch {
		invalidPresentation("metadata");
	}
	const result = cropUploadSchema.safeParse(raw);
	if (!result.success) invalidPresentation("metadata");
	return result.data;
}

export const presentationCrops = new Hono<PresentationEnv>()
	.post(
		"/crops",
		bodyLimit({ maxSize: presentationCropByteLimit + 4096 }),
		(c) =>
			presentationRoute(
				c,
				c.req.param("deal"),
				async ({ database, user, deal }) => {
					const bucket = c.env.DEAL_DOCUMENTS;
					if (!bucket)
						return refuse(c, new Refusal(503, "database_unavailable"));
					const form: unknown = await c.req
						.formData()
						.catch(() => invalidPresentation("crop"));
					if (!(form instanceof FormData) || [...form.keys()].length !== 2)
						invalidPresentation("crop");
					const parsed = cropFormSchema.safeParse(Object.fromEntries(form));
					if (!parsed.success) invalidPresentation("crop");
					const { image, metadata } = parsed.data;
					const crop = parseMetadata(metadata);
					if (
						image.type !== crop.contentType ||
						image.size !== crop.bytes ||
						image.size > presentationCropByteLimit
					)
						invalidPresentation("image");

					await readPresentationDeal(database, user, deal, async (tx) => {
						const document = await tx
							.selectFrom("document")
							.select("id")
							.where("id", "=", crop.documentId)
							.where("deal_id", "=", deal)
							.where("content_type", "=", "application/pdf")
							.where("sha256", "=", crop.documentDigest)
							.executeTakeFirst();
						if (!document) invalidPresentation("documentId");
					});
					const bytes = Buffer.from(await image.arrayBuffer());
					if (!matchesImage(bytes, crop)) invalidPresentation("image");
					await bucket.put(objectKey(deal, crop.sha256), bytes, {
						httpMetadata: { contentType: crop.contentType },
						onlyIf: { etagDoesNotMatch: "*" },
						sha256: crop.sha256,
					});
					const id = await nextTransaction(database, "save", async (tx) => {
						await stampNextSave(tx, { user });
						const stored = await tx
							.insertInto("deal_presentation_crop")
							.values({
								deal_id: deal,
								document_id: crop.documentId,
								metadata: crop,
								created_by: ACTING_USER,
							})
							.onConflict((conflict) =>
								conflict
									.columns(["deal_id", "document_id", "metadata"])
									.doNothing(),
							)
							.returning("id")
							.executeTakeFirst();
						if (stored) return stored.id;
						const prior = await tx
							.selectFrom("deal_presentation_crop")
							.select("id")
							.where("deal_id", "=", deal)
							.where("document_id", "=", crop.documentId)
							.where("metadata", "=", crop)
							.executeTakeFirstOrThrow();
						return prior.id;
					});
					return c.json(cropReadSchema.parse({ ...crop, cropId: id }), 201);
				},
			),
	)
	.get("/crops/:cropId", (c) =>
		presentationRoute(
			c,
			c.req.param("deal"),
			async ({ database, user, deal }) => {
				const id = c.req.param("cropId");
				if (!isUuid(id)) return refuse(c, notFound);
				const bucket = c.env.DEAL_DOCUMENTS;
				if (!bucket) return refuse(c, new Refusal(503, "database_unavailable"));
				const asset = await readPresentationDeal(database, user, deal, (tx) =>
					tx
						.selectFrom("deal_presentation_crop")
						.select(["metadata", "sha256"])
						.where("id", "=", id)
						.where("deal_id", "=", deal)
						.executeTakeFirst(),
				);
				if (!asset) return refuse(c, notFound);
				const crop = cropUploadSchema.parse(asset.metadata);
				const file = await bucket.get(objectKey(deal, asset.sha256));
				if (!file) return refuse(c, notFound);
				return new Response(file.body, {
					headers: {
						"Cache-Control": "private, no-store",
						"Content-Type": crop.contentType,
						"Content-Length": String(crop.bytes),
						"X-Content-Type-Options": "nosniff",
					},
				});
			},
		),
	);
