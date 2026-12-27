import { z } from "zod";
import {
	fact,
	named,
	partner,
	recordId,
	services,
} from "./relationships-core.ts";
import {
	type CoverageBook,
	type CoverageBookQuery,
	type CoverageFirmRow,
	type CoverageImpact,
	coverageStatuses,
	type OriginReviewItem,
	type OriginReviewPage,
} from "./relationships-coverage-wire.ts";
import { origin, originCounts } from "./relationships-origin.ts";
import { seatRow } from "./relationships-team.ts";

export * from "./relationships-coverage-wire.ts";

const count = z.int().nonnegative();

export const coverageBookQuery = z.strictObject({
	view: z.literal("team"),
	mode: z.literal("coverage"),
	q: z.string().trim().min(1).optional(),
	kind: z.enum(services).optional(),
	owner: partner.optional(),
	exclude_people: z.array(recordId).optional(),
	exclude_firms: z.array(recordId).optional(),
	cursor: z.string().min(1).optional(),
}) satisfies z.ZodType<CoverageBookQuery>;

const coverageFirmRow = z.object({
	firm: named,
	seats_dependent: count,
	seats_lost_if_excluded: count,
	deals_dependent: count.optional(),
	deals_lost_if_excluded: count.optional(),
}) satisfies z.ZodType<CoverageFirmRow>;
const coverageImpact = z.object({
	lost: count,
	already_empty: count,
	deals: z.array(
		seatRow
			.pick({
				deal: true,
				service: true,
				client: true,
				market: true,
				imported_place: true,
				due_on: true,
			})
			.extend({ status: z.enum(coverageStatuses) }),
	),
}) satisfies z.ZodType<CoverageImpact>;
export const coverageBook = z.object({
	view: z.literal("team"),
	mode: z.literal("coverage"),
	firms: z.array(coverageFirmRow),
	impact: coverageImpact,
	total: count,
	next_cursor: z.string().nullable(),
}) satisfies z.ZodType<CoverageBook>;

const originReviewItem = z.object({
	deal: named,
	client: named.nullable(),
	origin,
	facts: z.array(fact),
}) satisfies z.ZodType<OriginReviewItem>;
export const originReviewPage = originCounts
	.pick({ total: true, answered: true, resolved: true })
	.extend({
		mode: z.literal("origins"),
		item: originReviewItem.nullable(),
		remaining: count,
		next_cursor: z.string().nullable(),
	}) satisfies z.ZodType<OriginReviewPage>;
