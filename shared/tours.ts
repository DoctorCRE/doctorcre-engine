type TourPlace = {
	address: string;
	name: string | null;
};

type TourProperty = TourPlace & { id: string };

export type TourPropertySearch = { properties: TourProperty[] };

type PlannedTour = {
	id: string;
	planned_on: string;
	planned_start_time: string | null;
};

type VisitedProperty = TourPlace & { property_id: string };

export type DealTours = {
	tours: PlannedTour[];
	past_tours: {
		id: string;
		activity_id: string;
		happened_at: string;
		properties: VisitedProperty[];
	}[];
};

type TourRevisionReceipt = { id: string; revision: number };

export type TourPlanSnapshot = PlannedTour &
	TourRevisionReceipt & {
		notes: string | null;
		stops: (VisitedProperty & {
			position: number;
			planned_start_time: string | null;
		})[];
	};

export type TourPlanDetail = TourPlanSnapshot & {
	deal_id: string;
	completed_activity_id: string | null;
	cancelled_at: string | null;
};

export type TourStopList = { text: string };
export type TourCompletionReceipt = { id: string; activity_id: string };
export type TourCancellationReceipt = TourRevisionReceipt & {
	cancelled_at: string;
};

export type TourStop =
	| { property_id: string }
	| { address: string; name?: string | null };

export type CreateTourPlan = {
	idempotency_key: string;
	planned_on: string;
	planned_start_time?: string | null;
	notes?: string | null;
	stops: (TourStop & { planned_start_time?: string | null })[];
};

export type CancelTourPlan = { idempotency_key: string; revision: number };
export type EditTourPlan = CreateTourPlan & CancelTourPlan;
export type CompleteTourPlan = CancelTourPlan & {
	happened_at: string;
	visited_stops: TourStop[];
	party_ids?: string[];
};

type TourNote = { respondent: string | null; note: string };

export type TourDebrief = {
	packet_notes: string | null;
	stops: (VisitedProperty & {
		notes: TourNote[];
		reactions: {
			respondent: string | null;
			reaction: "love" | "maybe" | "pass";
			note: string | null;
			tags: string[];
		}[];
		fit: "Mixed feedback" | "Favorite" | "Maybe" | "Pass" | "Unrated";
		follow_up: string;
		broker_question: string;
		next_round: "shortlist" | "rfp" | "drop";
	})[];
};
