import { z } from "zod";
import {
	commandBase,
	fact,
	named,
	recordId,
	version,
} from "./relationships-core.ts";
import {
	type DealOriginCommand,
	type Origin,
	type OriginCounts,
	originKinds,
} from "./relationships-origin-wire.ts";

export * from "./relationships-origin-wire.ts";

export const origin = z.object({
	deal: named,
	client: named.nullable(),
	kind: z.enum(originKinds),
	source: named.nullable(),
	introduction_id: recordId.nullable(),
	suggestions: z.array(
		z.object({
			source: named,
			introduction_id: recordId.nullable(),
			fact,
		}),
	),
	has_earlier_deal: z.boolean(),
	version,
}) satisfies z.ZodType<Origin>;

const count = z.int().nonnegative();
export const originCounts = z.object({
	total: count,
	answered: count,
	resolved: count,
	credited: count,
	to_confirm: count,
}) satisfies z.ZodType<OriginCounts>;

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
]) satisfies z.ZodType<DealOriginCommand>;
