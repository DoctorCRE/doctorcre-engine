import { z } from "zod";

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

const attributionSource = attributionCounts.extend({
	origin: z.enum([
		"tracked",
		"self_reported",
		"recorded",
		"referral",
		"unknown",
		"disputed",
	]),
	channel: z.string().nullable(),
	campaign_id: z.string().nullable(),
	ad_id: z.uuid().nullable(),
	ad_name: z.string().nullable(),
});

export const marketingAttributionSchema = z.object({
	totals: attributionCounts,
	sources: z.array(attributionSource),
});

export type MarketingAttribution = z.infer<typeof marketingAttributionSchema>;
export type MarketingAttributionSource = z.infer<typeof attributionSource>;
