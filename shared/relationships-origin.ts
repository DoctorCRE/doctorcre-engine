import { z } from "zod";
import {
	commandBase,
	fact,
	named,
	recordId,
	version,
} from "./relationships-core.ts";

/** @public */
export const originKinds = [
	"referred",
	"returning",
	"direct",
	"unknown",
	"disputed",
	"unanswered",
] as const;
/** @public */
export type OriginKind = (typeof originKinds)[number];

export const origin = z.object({
	deal: named,
	client: named.nullable(),
	/** `unanswered` also when the saved answer was for a former client. */
	kind: z.enum(originKinds),
	source: named.nullable(),
	introduction_id: recordId.nullable(),
	/** Evidence to confirm. It earns no credit until a partner answers. */
	suggestions: z.array(
		z.object({
			source: named,
			introduction_id: recordId.nullable(),
			fact,
		}),
	),
	/** Whether `returning` can be answered. */
	has_earlier_deal: z.boolean(),
	/** What `deal-origin` sends back, on any record that shows this origin. */
	version,
});
export type Origin = z.infer<typeof origin>;

const count = z.int().nonnegative();
/** Totals over every deal. `credited` and `to_confirm` belong to the one source asked about. */
export const originCounts = z.object({
	total: count,
	answered: count,
	resolved: count,
	credited: count,
	to_confirm: count,
});
export type OriginCounts = z.infer<typeof originCounts>;

const dealOrigin = { ...commandBase, deal_id: recordId };
export const dealOriginCommand = z.discriminatedUnion("kind", [
	z.strictObject({
		...dealOrigin,
		kind: z.literal("referred"),
		source_party_id: recordId,
		introduction_id: recordId.optional(),
	}),
	z.strictObject({
		...dealOrigin,
		kind: z.enum(originKinds).exclude(["referred"]),
	}),
]);
export type DealOriginCommand = z.infer<typeof dealOriginCommand>;
