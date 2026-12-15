import { z } from "zod";

export const docProvider = z.enum(["claude", "codex", "grok", "gemini"]);
export type DocProvider = z.infer<typeof docProvider>;
export const docEffort = z.enum([
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
]);
const modelId = z
	.string()
	.max(100)
	.refine(
		(id) =>
			id.trim() !== "" &&
			id.trim().toLowerCase() !== "default" &&
			!id.includes("\0") &&
			id.isWellFormed(),
	);
export const docModel = z.strictObject({
	id: modelId,
	label: z
		.string()
		.min(1)
		.max(120)
		.refine((label) => !label.includes("\0") && label.isWellFormed()),
	efforts: z.array(docEffort).max(docEffort.options.length),
});
export type DocModel = z.infer<typeof docModel>;
export const docChoice = z.strictObject({
	provider: docProvider,
	model: modelId.nullable(),
	effort: docEffort.nullable(),
});
export type DocChoice = z.infer<typeof docChoice>;
