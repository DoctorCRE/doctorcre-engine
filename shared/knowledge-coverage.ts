import { z } from "zod";

const count = z.int().nonnegative();

export const knowledgeCoverage = z.object({
	day: z.iso.date(),
	topics: z.array(
		z.object({
			topic: z.string(),
			label: z.string(),
			live: count,
			reference: count,
			expired: count,
			unreviewed: count,
		}),
	),
	branches: z.array(
		z.object({
			deal_kind: z.string(),
			selector: z.string(),
			version: z.int().positive().nullable(),
			steps: count,
			gates: count,
			no_instructions: z.array(z.string()),
			missing_templates: z.array(z.string()),
		}),
	),
	documents: count,
	email_keys: count,
	incomplete_email: z.array(z.string()),
});
export type KnowledgeCoverage = z.infer<typeof knowledgeCoverage>;
