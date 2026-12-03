import { createHash } from "node:crypto";
import { z } from "zod";

const directoryIdentity = z.strictObject({
	device: z.string().regex(/^\d+$/),
	inode: z.string().regex(/^\d+$/),
});

export const docLocalFolder = z.strictObject({
	canonical_root: z
		.string()
		.max(2048)
		.startsWith("/")
		.refine((path) => !path.includes("\0")),
	root_identity: directoryIdentity,
	root_revision: z.string().min(1),
});

export type DocLocalFolder = z.infer<typeof docLocalFolder>;
export const docFolderReport = docLocalFolder.extend({
	status: z.enum(["ready", "root_changed", "folder_not_writable"]),
});
export type DocFolderReport = z.infer<typeof docFolderReport>;

const docLocalTarget = z.strictObject({
	link_id: z.uuid(),
	root_revision: z.string().min(1),
	relative_path: z
		.string()
		.min(1)
		.max(2048)
		.refine(
			(path) =>
				!path.includes("\0") &&
				path
					.split("/")
					.every((part) => part !== "" && part !== "." && part !== ".."),
		),
	canonical_target: z
		.string()
		.startsWith("/")
		.max(2048)
		.refine((path) => !path.includes("\0")),
	root_identity: directoryIdentity,
	parent_identity: directoryIdentity,
	intent: z.discriminatedUnion("kind", [
		z.strictObject({
			kind: z.literal("create"),
			expected: z.literal("absent"),
		}),
		z.strictObject({
			kind: z.literal("replace"),
			expected_file: directoryIdentity,
			prior_sha256: z.string().regex(/^[a-f0-9]{64}$/),
		}),
	]),
});
export type DocLocalTarget = z.infer<typeof docLocalTarget>;

export const docLocalFailure = z.enum([
	"root_unconfigured",
	"root_changed",
	"folder_not_writable",
	"path_rejected",
	"target_conflict",
	"target_changed",
	"replace_unavailable",
	"write_failed",
	"artifact_unavailable",
	"grant_revoked",
	"claim_superseded",
	"receipt_pending",
]);
export type DocLocalFailure = z.infer<typeof docLocalFailure>;

const docExactFile = z.strictObject({
	name: z.string().min(1).max(255),
	format: z.string().min(1),
	mime_type: z.string().min(1),
	sha256: z.string().regex(/^[a-f0-9]{64}$/),
	byte_count: z.int().min(0),
});
export type DocExactFile = z.infer<typeof docExactFile>;

export const docLocalReceipt = z.strictObject({
	operation_id: z.uuid(),
	link_id: z.uuid(),
	relative_path: docLocalTarget.shape.relative_path,
	sha256: docExactFile.shape.sha256,
	byte_count: docExactFile.shape.byte_count,
	saved_at: z.iso.datetime({ offset: true }),
	identity: directoryIdentity,
});

const docLocalOutcome = z.union([
	z.strictObject({ receipt: docLocalReceipt }),
	z.strictObject({ reason: docLocalFailure }),
]);
export type DocLocalOutcome = z.infer<typeof docLocalOutcome>;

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

export const docFileBinding = fileAction.binding;

export const docFileCommand = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("request"), ...fileAction }),
	z.strictObject({ kind: z.literal("check"), id: z.uuid(), ...fileAction }),
]);
export type DocFileCommand = z.infer<typeof docFileCommand>;
export type DocFileAction = Pick<DocFileCommand, "target" | "binding">;

const docFilingMode = z.enum(["local_only", "both"]);
const filingIdentity = { operation_id: z.uuid(), claim_id: z.uuid() };
export const docFilingTask = z.discriminatedUnion("kind", [
	z.strictObject({ kind: z.literal("waiting_approval"), ...filingIdentity }),
	z.strictObject({
		kind: z.literal("probe"),
		...filingIdentity,
		link_id: z.uuid(),
		path: z.string(),
	}),
	z.strictObject({
		kind: z.literal("local_filing"),
		...filingIdentity,
		target: docLocalTarget,
		file: docExactFile,
		execution_id: z.uuid().optional(),
	}),
]);
export type DocFilingTask = z.infer<typeof docFilingTask>;
export const docFilingCommand = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("probe_result"),
		...filingIdentity,
		result: z.union([
			docLocalTarget,
			z.strictObject({ reason: docLocalFailure }),
		]),
	}),
	z.strictObject({ kind: z.literal("local_bytes"), ...filingIdentity }),
	z.strictObject({ kind: z.literal("authorize_local"), ...filingIdentity }),
	z.strictObject({
		kind: z.literal("artifact_unavailable"),
		...filingIdentity,
	}),
	z.strictObject({
		kind: z.literal("local_result"),
		...filingIdentity,
		execution_id: z.uuid(),
		outcome: docLocalOutcome,
	}),
]);
export type DocFilingCommand = z.infer<typeof docFilingCommand>;

const docFilingPath = z
	.string()
	.min(1)
	.max(2048)
	.refine((path) => path.isWellFormed() && !path.includes("\0"));
export const docFilingStart = z.strictObject({
	mode: docFilingMode,
	path: docFilingPath,
	sha256: docExactFile.shape.sha256,
});
export const docFilingRetry = z.strictObject({
	path: docFilingPath.optional(),
});
const verifiedInline = (value: z.infer<typeof exactBytes>) => {
	if ((value.text === undefined) === (value.base64 === undefined)) return false;
	const checked = docFileBytes(docInlineBytes(value));
	return (
		checked.byte_count === value.byte_count && checked.sha256 === value.sha256
	);
};
export const docInlineFile = exactBytes.refine(verifiedInline);
export const docInlineProposal = exactBytes
	.pick({ text: true, base64: true })
	.extend({ path: docFilingPath })
	.refine(
		(value) =>
			(value.text === undefined) !== (value.base64 === undefined) &&
			docInlineBytes(value).byteLength <= docPreviewMaxBytes,
	);
export const docInlineCommand = z.strictObject({
	kind: z.literal("request"),
	claim_id: z.uuid(),
	path: docFilingPath,
	exact_bytes: docInlineFile,
});
export function docInlineBytes(
	input: Pick<z.infer<typeof exactBytes>, "base64" | "text">,
) {
	return input.text === undefined
		? Buffer.from(input.base64 ?? "", "base64")
		: Buffer.from(input.text);
}
