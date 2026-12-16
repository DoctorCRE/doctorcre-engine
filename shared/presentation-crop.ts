import { z } from "zod";
import {
	presentationDigestSchema,
	presentationPageSchema,
} from "./presentation.ts";

export const presentationCropByteLimit = 8 * 1024 * 1024;
const presentationCropMimeSchema = z.enum(["image/png", "image/jpeg"]);
const dimension = z.int().min(1).max(4096);
const pageDimension = z.number().positive().max(20_000);
const cropMetadata = z.strictObject({
	documentId: z.uuid().transform((value) => value.toLowerCase()),
	documentDigest: presentationDigestSchema,
	page: presentationPageSchema,
	pageWidth: pageDimension,
	pageHeight: pageDimension,
	bounds: z.strictObject({
		x: z.number().nonnegative(),
		y: z.number().nonnegative(),
		width: pageDimension,
		height: pageDimension,
	}),
	contentType: presentationCropMimeSchema,
	sha256: presentationDigestSchema,
	bytes: z.int().min(1).max(presentationCropByteLimit),
	pixelWidth: dimension,
	pixelHeight: dimension,
});
export const cropUploadSchema = cropMetadata.refine(
	({ bounds, pageWidth, pageHeight }) =>
		bounds.x + bounds.width <= pageWidth &&
		bounds.y + bounds.height <= pageHeight,
);
export const cropReadSchema = cropUploadSchema.safeExtend({ cropId: z.uuid() });
export type CropUpload = z.infer<typeof cropUploadSchema>;
export type CropRead = z.infer<typeof cropReadSchema>;
