export type SurveyOption = {
	property_id: string | null;
	address: string;
	suite_id: string | null;
	suite: string | null;
	area_sf: number | null;
	rate_sf_yr: number | null;
	available_on: string | null;
	use_restriction: "allowed" | "prohibited" | "unknown";
	source: string | null;
	checked_on: string | null;
	brokers: { party_id: string; name: string; source: string }[];
	need_id: string | null;
	need: string | null;
	failed: string[];
	unresolved: string[];
	preference: "met" | "missed" | "unknown" | null;
};

export type MarketSurvey = {
	as_of: string;
	shortlist: SurveyOption[];
	verification_queue: SurveyOption[];
	rejected: SurveyOption[];
};
