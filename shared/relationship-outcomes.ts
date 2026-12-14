type CoverageRole = "lender" | "counsel" | "contractor";
type Measure = number | "unknown" | "private";

export type RelationshipOutcomes = {
	gaps: { market: string; vertical: string; missing: CoverageRole[] }[];
	referrals: {
		direction: "inbound" | "outbound";
		introductions: number;
		meetings: Measure;
		engagements: Measure;
		wins: Measure;
		collected_receipts: Measure;
	}[];
	conversations: { with: string; about: string }[];
};
