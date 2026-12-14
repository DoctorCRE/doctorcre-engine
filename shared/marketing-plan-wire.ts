export const MARKETING_DRAFT_FORMATS = [
	"post",
	"speaking_outreach",
	"reader_brief",
] as const;
export const MARKETING_DRAFT_VOICES = ["Joe", "Dell", "Company"] as const;
export const MARKETING_RECIPIENT_SCOPES = [
	"public",
	"event_organizer",
	"opted_in",
] as const;

export type MarketingPlan = {
	week_start: string;
	company_voice_available: boolean;
	deferred_client_stories: number;
	drafts: {
		audience: string;
		angle: string;
		format: (typeof MARKETING_DRAFT_FORMATS)[number];
		voice: (typeof MARKETING_DRAFT_VOICES)[number];
		approval_mode: "explicit_required";
		recipient_scope: (typeof MARKETING_RECIPIENT_SCOPES)[number];
		social_account_id: string | null;
		claim: string;
		offer: { label: string; copy: string };
		body: string;
		sources: { title: string; url: string }[];
	}[];
};

export function canDraftFromRadar(confidence: string, stage: string) {
	return confidence !== "rumor" && stage !== "rumored" && stage !== "withdrawn";
}
