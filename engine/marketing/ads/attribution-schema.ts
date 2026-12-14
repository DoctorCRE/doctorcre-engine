import { z } from "zod";
import {
	MARKETING_ATTRIBUTION_ORIGINS,
	type MarketingAttribution,
} from "../../../shared/marketing-attribution.ts";

const count = z.int().nonnegative();
const attributionCounts = z.object({
	unique_inquiries: count,
	actual_responses: count,
	qualified_conversations: count,
	engagements: count,
	executed_representation: count,
	wins: count,
	collected_revenue_cents: count,
	first_touches: count,
	subsequent_touches: count,
});

export const marketingAttributionSchema = z.object({
	totals: attributionCounts,
	sources: z.array(
		attributionCounts.extend({
			origin: z.enum(MARKETING_ATTRIBUTION_ORIGINS),
			channel: z.string().nullable(),
			campaign_id: z.string().nullable(),
			ad_id: z.uuid().nullable(),
			ad_name: z.string().nullable(),
		}),
	),
}) satisfies z.ZodType<MarketingAttribution>;
