export const MARKETING_ATTRIBUTION_ORIGINS = [
	"tracked",
	"self_reported",
	"recorded",
	"referral",
	"unknown",
	"disputed",
] as const;

type MarketingAttributionCounts = {
	unique_inquiries: number;
	actual_responses: number;
	qualified_conversations: number;
	engagements: number;
	executed_representation: number;
	wins: number;
	collected_revenue_cents: number;
	first_touches: number;
	subsequent_touches: number;
};

export type MarketingAttributionSource = MarketingAttributionCounts & {
	origin: (typeof MARKETING_ATTRIBUTION_ORIGINS)[number];
	channel: string | null;
	campaign_id: string | null;
	ad_id: string | null;
	ad_name: string | null;
};

export type MarketingAttribution = {
	totals: MarketingAttributionCounts;
	sources: MarketingAttributionSource[];
};
