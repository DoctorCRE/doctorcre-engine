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
	planning?: TourPlanning | undefined;
};

export type TourStopPlanning = {
	duration_minutes?: number | undefined;
	travel_minutes?: number | undefined;
	opens_at?: string | undefined;
	closes_at?: string | undefined;
	access_note?: string | undefined;
};

export type TourPlanningOptions = {
	buffer_minutes?: number | undefined;
	stops?: Record<string, TourStopPlanning> | undefined;
};

export type TourPlanningIssue = {
	kind: "overlap" | "travel" | "access";
	from: number | null;
	to: number;
	message: string;
};

export type TourPlanning = {
	buffer_minutes: number;
	can_finalize: boolean;
	suggested_order: number[];
	issues: TourPlanningIssue[];
	stops: (TourStopPlanning & {
		position: number;
		fingerprint: string;
		stop_id?: string | undefined;
	})[];
	broker_drafts: {
		party_id: string;
		name: string;
		email: string | null;
		positions: number[];
		text: string;
	}[];
	map_sheet: string;
	client_itinerary: string;
};

export type TourBrokerResponse = {
	party_id: string;
	position: number;
	status: "confirmed" | "needs_reconfirmation";
};

type TourClientReply = "confirmed" | "needs_reschedule";
export type TourClientResponse = {
	name: string;
	response: TourClientReply | null;
	note: string | null;
	stops: {
		position: number;
		status:
			| TourClientReply
			| "needs_reconfirmation"
			| "awaiting_response"
			| "not_invited";
	}[];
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

export type TourCoordinate = readonly [number, number];

type TourRouteLegSource =
	| "manual"
	| "road"
	| "straight_line_fallback"
	| "unavailable";

type TourRouteLegStatus =
	| "manual"
	| "road"
	| "provider_unavailable"
	| "missing_coordinates"
	| "reordered";

export type TourRouteLeg = {
	from_stop_id: string;
	to_stop_id: string;
	from_point: TourCoordinate;
	to_point: TourCoordinate;
	duration_seconds: number;
	distance_meters: number;
	drive_minutes: number;
	geometry: readonly TourCoordinate[];
};

export type TourRouteResult = {
	binding_key: string;
	provider: string;
	profile: "driving";
	retrieved_at: string;
	map_data_version?: string | undefined;
	geometry: readonly TourCoordinate[];
	legs: readonly TourRouteLeg[];
};

export type TourRouteFetchOutcome =
	| { status: "ok"; route: TourRouteResult }
	| { status: "provider_unavailable"; reason: string; retrieved_at: string }
	| { status: "missing_coordinates"; missing_stop_ids: readonly string[] }
	| { status: "insufficient_stops" };

export type TourMapPin = {
	stop_id: string;
	candidate_id: string;
	position: number;
	label: string;
	address: string;
	destination_state: "reviewed" | "pending";
	point: TourCoordinate | null;
	reason?: string | undefined;
};

export type TourMapBounds = {
	west: number;
	south: number;
	east: number;
	north: number;
};

export type TourMapManifest = {
	mode: "mapped" | "no_pin_fallback";
	bounds: TourMapBounds | null;
	pins: readonly TourMapPin[];
	route_geometry: readonly TourCoordinate[] | null;
	route_status:
		| "road"
		| "manual"
		| "provider_unavailable"
		| "missing_coordinates"
		| "reordered"
		| "none";
	provider?: string | undefined;
	map_data_version?: string | undefined;
	retrieved_at?: string | undefined;
	basemap: {
		kind: "tigerweb_transportation";
		attribution: string;
		export_url: string | null;
	};
};

export type TourItineraryLegProjection = {
	from_stop_id: string;
	to_stop_id: string;
	from_position: number;
	to_position: number;
	status: TourRouteLegStatus;
	source: TourRouteLegSource;
	minutes: number | null;
	buffer_minutes: number;
	distance_meters: number | null;
	duration_seconds: number | null;
	label: string;
};

export type TourItineraryStopProjection = {
	stop_id: string;
	candidate_id: string;
	property_id: string | null;
	position: number;
	label: string;
	address: string;
	suite: string | null;
	appointment_local: string | null;
	scheduled_start_local: string | null;
	scheduled_end_local: string | null;
	visit_minutes: number;
	opens_at: string | null;
	closes_at: string | null;
	access_note: string | null;
	destination_state: "reviewed" | "pending";
	destination_point: TourCoordinate | null;
	directions_url: string | null;
	fingerprint: string;
};

export type TourItineraryProjection = {
	schema_version: 1;
	date: string;
	time_zone: string;
	source_plan: { plan_id: string; base_revision: number } | null;
	buffer_minutes: number;
	can_finalize: boolean;
	issues: readonly TourPlanningIssue[];
	suggested_order: readonly number[];
	route_binding_key: string;
	route_status: TourMapManifest["route_status"];
	route_provider: string | null;
	route_retrieved_at: string | null;
	route_map_data_version: string | null;
	stops: readonly TourItineraryStopProjection[];
	legs: readonly TourItineraryLegProjection[];
	map: TourMapManifest;
	map_sheet: string;
	client_itinerary: string;
};
