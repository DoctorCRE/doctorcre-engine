import { z } from "zod";
import { listingFactsSchema } from "./presentation.ts";

const guidanceRef = z.strictObject({
	itemId: z.uuid(),
	version: z.int().positive(),
});
const headingAlias = z.strictObject({
	kind: z.literal("heading_alias"),
	provider: z.string().trim().min(1).max(120),
	heading: z.string().trim().min(1).max(240),
	field: listingFactsSchema.keyof(),
	unit: z.enum(["sq_ft", "acre", "USD", "USD_per_sq_ft", "year", "text"]),
});
export const presentationGuidanceSchema = z.discriminatedUnion("kind", [
	headingAlias.extend(guidanceRef.shape),
	guidanceRef.extend({
		kind: z.literal("presentation_copy"),
		text: z.string().trim().min(1).max(2400),
	}),
]);
type PresentationGuidance = z.infer<typeof presentationGuidanceSchema>;
export type PresentationGuidanceReader = (scope: {
	dealId: string;
	partnerId: string;
	effectiveOn: string;
}) => Promise<readonly PresentationGuidance[]>;
