/** @public */
export const PRACTICE_REPAIRS = [
	"missing_client",
	"missing_deal_kind",
	"assignment_conflict",
	"missing_deal_proof",
	"missing_knowledge_proof",
	"duplicate_step",
] as const;

export type PracticeRepair = {
	kind: (typeof PRACTICE_REPAIRS)[number];
	key: string;
	label: string;
	href: string;
};

export type PendingPracticeReview = {
	created_at: string;
	age_days: number;
	label: string;
	href: string;
};

export type PracticeSource = {
	status: "current" | "behind" | "unknown";
	last_success_at: string | null;
};

export type PracticeDiagnostics = {
	counts: {
		missing_links: number;
		incomplete_deals: number;
		conflicting_assignments: number;
		proof_gaps: number;
		pending_reviews: number;
		duplicate_effects: number;
		decided: number;
		overridden: number;
	};
	oldest_pending: PendingPracticeReview | null;
	sources: Record<"mail" | "calendar" | "calls", PracticeSource>;
	repairs: PracticeRepair[];
};
