import { createHash } from "node:crypto";
import { z } from "zod";

const fileIdentity = z.strictObject({
	kind: z.enum(["file", "missing"]),
	device: z.string().regex(/^\d+$/),
	inode: z.string().regex(/^\d+$/),
});

const exactBytes = z.strictObject({
	byte_count: z.int().nonnegative(),
	sha256: z.string().regex(/^[a-f0-9]{64}$/),
	text: z
		.string()
		.max(256)
		.refine((text) => text.isWellFormed() && !text.includes("\0"))
		.optional(),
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
		if (binding.text === undefined) return true;
		const bytes = docFileBytes(new TextEncoder().encode(binding.text));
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
