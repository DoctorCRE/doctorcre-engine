import { z } from "zod";
import {
	commandBase,
	day,
	fact,
	named,
	partner,
	recordId,
	version,
} from "./relationships-core.ts";
import {
	type Claim,
	introductionMakers,
	type ReviewDecisionCommand,
	type ReviewPage,
	type ReviewQuery,
	reviewDecisions,
	reviewModes,
} from "./relationships-review-wire.ts";

export * from "./relationships-review-wire.ts";

export const reviewQuery = z.strictObject({
	mode: z.enum(reviewModes),
	cursor: z.string().min(1).optional(),
}) satisfies z.ZodType<ReviewQuery>;

const claim = z.object({
	id: recordId,
	activity_id: recordId,
	vendor: named,
	introduced_party: named,
	made_by: z.enum(introductionMakers),
	deal: named.nullable(),
	quote: z.string(),
	on: day.nullable(),
	mailbox_partner: partner,
	facts: z.array(fact),
	version,
}) satisfies z.ZodType<Claim>;
export const reviewPage = z.object({
	mode: z.literal("claims"),
	item: claim.nullable(),
	remaining: z.int().nonnegative(),
	next_cursor: z.string().nullable(),
}) satisfies z.ZodType<ReviewPage>;

export const reviewDecisionCommand = z.strictObject({
	...commandBase,
	decision: z.enum(reviewDecisions),
}) satisfies z.ZodType<ReviewDecisionCommand>;
