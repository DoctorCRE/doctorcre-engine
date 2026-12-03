import { createHash } from "node:crypto";
import { z } from "zod";

const fileIdentity = z.strictObject({
	kind: z.enum(["file", "missing"]),
	device: z.string().regex(/^\d+$/),
	inode: z.string().regex(/^\d+$/),
});

export const docPreviewMaxBytes = 256 * 1024;
export const docPreviewBase64 = z
	.base64()
	.min(4)
	.max(Math.ceil(docPreviewMaxBytes / 3) * 4)
	.refine((value) => {
		const bytes = Buffer.from(value, "base64");
		return (
			bytes.length <= docPreviewMaxBytes && bytes.toString("base64") === value
		);
	});

const exactBytes = z.strictObject({
	byte_count: z.int().min(0).max(docPreviewMaxBytes),
	sha256: z.string().regex(/^[a-f0-9]{64}$/),
	text: z
		.string()
		.max(docPreviewMaxBytes)
		.refine((text) => text.isWellFormed() && !text.includes("\0"))
		.optional(),
	base64: docPreviewBase64.optional(),
});

export function docFileBytes(bytes: Uint8Array) {
	return {
		byte_count: bytes.byteLength,
		sha256: createHash("sha256").update(bytes).digest("hex"),
	};
}

const fileAction = {
	claim_id: z.uuid(),
	target: z
		.string()
		.max(2048)
		.regex(/^\/(?:[^/\0]+\/)*[^/\0]+$/)
		.refine(
			(target) =>
				!target.split("/").some((part) => part === "." || part === ".."),
		),
	binding: exactBytes.extend({ file: fileIdentity }).refine((binding) => {
		if ((binding.text === undefined) === (binding.base64 === undefined))
			return false;
		const contents =
			binding.text === undefined
				? Buffer.from(binding.base64 ?? "", "base64")
				: Buffer.from(binding.text);
		const bytes = docFileBytes(contents);
		return (
			bytes.byte_count === binding.byte_count && bytes.sha256 === binding.sha256
		);
	}),
};

export const docFileCommand = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("request"), ...fileAction }),
	z.strictObject({ kind: z.literal("check"), id: z.uuid(), ...fileAction }),
]);
export type DocFileCommand = z.infer<typeof docFileCommand>;
export type DocFileAction = Pick<DocFileCommand, "target" | "binding">;
