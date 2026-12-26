import type { RecordInsight } from "./record-insight.ts";

export const LEAD_WORKSPACE_VERSION = "lead-workspace.v1";
export const LEAD_COUNTS_VERSION = "lead-counts.v1";
export const LEAD_CALL_LIST_VERSION = "lead-call-list.v1";
export const LEAD_REACHABILITY_VERSION = "lead-reachability.v2";
export const LEAD_REACHABILITY_BASIS = "successful_contact_and_current_route";
export const LEAD_TIMING_CONTRACT = "lead-opportunity-timing.v1";
export const QUIET_FOLLOW_UPS_VERSION = "quiet-follow-ups.v1";
export const CONTACT_FRESHNESS_DAYS = 90;
export const EVIDENCE_LIMIT = 500;

export const LEAD_STAGE_ORDER = [
	"new",
	"qualified",
	"outreach_active",
	"engaged",
	"nurture",
	"opportunity",
	"archived",
] as const;
export type LeadStage = (typeof LEAD_STAGE_ORDER)[number];

export const LEAD_GROUPS = ["hot-leads", "engaged", "etl-sent"] as const;
export type LeadGroup = (typeof LEAD_GROUPS)[number];

export type LeadCounts = {
	schema_version: typeof LEAD_COUNTS_VERSION;
	new_from_email: number;
	follow_ups_late: number;
	outreach_active: number;
	hot_leads: number;
	engaged: number;
	etl_sent: number;
};

export type LeadOpportunityEvent = {
	date: string;
	date_type: "date";
	date_basis: "enumeration" | "registry_update" | "publication";
	source: "nppes" | "pecos";
	record_key: string;
	revision: string;
	source_url: string;
	published_on: string;
	observed_at: string;
	meaning: string;
	uncertainty: string;
};

export type LeadOpportunityTiming = {
	contract: typeof LEAD_TIMING_CONTRACT;
	record_added_at: string;
} & (
	| { status: "unknown"; events: [] }
	| {
			status: "supported";
			events: [LeadOpportunityEvent, ...LeadOpportunityEvent[]];
	  }
);

export type LeadFinding = {
	flag_id: string;
	kind: string;
	found: boolean;
	expired: boolean;
	proposes_correction: boolean;
	source: string;
	observed_at: string;
	expires_on: string | null;
	value: unknown;
};

export type LeadContactActivity = {
	id: string;
	lead_id: string;
	kind: string;
	connected: boolean | null;
	occurred_at: string;
	source: string;
	detail: string | null;
};

export type LeadContactInputs = {
	party_id: string;
	created_at: string;
	email: string | null;
	cell: string | null;
	phone: string | null;
	activities: LeadContactActivity[];
};

export type LeadReachabilityReason =
	| "contact_restricted"
	| "conflicting_evidence"
	| "expired_evidence"
	| "verified_usable_route_not_established"
	| "recent_successful_contact_not_established";

export type LeadReachability = {
	schema_version: typeof LEAD_REACHABILITY_VERSION;
	classification: "reachable" | "research";
	basis: typeof LEAD_REACHABILITY_BASIS;
	evidence_state: "unknown" | "current" | "expired" | "conflicting";
	contact_eligible: boolean | null;
	research_state: "needs_research" | "needs_review" | "verified";
	missing_reasons: LeadReachabilityReason[];
	source_revision: string;
	evaluated_at: string;
	evidence: LeadFinding[];
	successful_contact: {
		activity_id: string;
		occurred_at: string;
		source: string;
		kind: string;
	} | null;
	usable_route: {
		flag_id: string;
		kind: "email" | "cell" | "office_phone";
	} | null;
	contact_freshness_days: typeof CONTACT_FRESHNESS_DAYS;
	source_inputs: LeadContactInputs | null;
};

export type LeadWorkspaceRow = {
	id: string;
	base_version: number;
	stage: string;
	party_id: string;
	name: string;
	stage_label: string | null;
	owner_label: string | null;
	contact_state: string;
	est_lease_event: string | null;
	event_confidence: string | null;
	next_action_date: string | null;
	opportunity_timing: LeadOpportunityTiming;
	city: string | null;
	client_id: string | null;
	county: string | null;
	created_at: string;
	do_not_contact: boolean;
	doctor_name: string | null;
	entity_name: string;
	is_client: boolean;
	is_deal: boolean;
	lane: string | null;
	last_stage_move: {
		event_id: string;
		idempotency_key: string | null;
		from: string | null;
		to: string;
		occurred_at: string;
		automatic: boolean;
		reason: string | null;
		evidence_date: string | null;
		undone: string | null;
	} | null;
	last_touch: string | null;
	linked_client: boolean;
	owner: string | null;
	possible_clients: { client_id: string; name: string }[];
	practice_name: string | null;
	prospect_client_id: string | null;
	prospect_client_version: number | null;
	prospect_engagement_status: string | null;
	registry_ref: string | null;
	score: number | null;
	score_reason: string | null;
	segment: string | null;
	specialty: string | null;
	stage_sort: number | null;
	state: string | null;
	suppressed: boolean;
	updated_at: string;
};

export type LeadHandlingAdvice = {
	contact_eligible: boolean;
	handling_advice: string;
	strategy: {
		basis: "stage_based_guidance";
		hold: { reason: "contact_ineligible" | "unsupported_stage" } | null;
		objective: string | undefined;
		discovery: string[];
		decision_window: string | null;
		confidence: string;
		next_step: string;
		channel: string;
		risk: string;
		sent: false;
	};
};

export type LeadBoardEntry = LeadWorkspaceRow &
	LeadHandlingAdvice & { reachability: LeadReachability };

type LeadMarket = { id: string; name: string };

export type LeadWorkspace<Lead extends LeadBoardEntry = LeadBoardEntry> = {
	schema_version: typeof LEAD_WORKSPACE_VERSION;
	generated_at: string;
	leads: Lead[];
	last_search_at: null;
	search_run_coverage: "unavailable";
};

export type LeadPhone = {
	number: string;
	label: string;
	is_primary: boolean;
};

export type NextLeadWorkspaceRow = LeadWorkspaceRow & {
	market: LeadMarket | null;
	new_from_email: boolean;
	revision: string | null;
	phones?: LeadPhone[];
};

export type NextLeadWorkspace = LeadWorkspace<
	LeadBoardEntry &
		NextLeadWorkspaceRow & { insight_source_id?: RecordInsight["source_id"] }
> & {
	market_counts: (LeadMarket & { count: number })[];
	suggested_targets: LeadTargetSuggestion[];
};

export type LeadTargetReasonKind =
	| "new_inquiry"
	| "new_from_email"
	| "overdue_next_step"
	| "upcoming_lease_window"
	| "territory_radar_signal"
	| "quiet_active_lead";

export type LeadTargetRadarSignal = {
	item_id: string;
	title: string;
	category: string;
	corridor: string;
	source_url: string | null;
	published_at: string | null;
};

export type LeadTargetSuggestion = {
	lead_id: string;
	party_id: string;
	name: string;
	practice_name: string | null;
	specialty: string | null;
	city: string | null;
	market: string | null;
	stage: string;
	stage_label: string | null;
	owner: string | null;
	reason_kind: LeadTargetReasonKind;
	reason_summary: string;
	radar_signal: LeadTargetRadarSignal | null;
	insight?: RecordInsight;
};

export type LeadCallListItem = {
	lead_id: string;
	party_id: string;
	name: string;
	practice_name: string | null;
	stage: string;
	market_name: string | null;
	specialty: string | null;
	city: string | null;
	state: string | null;
	owner_slug: string | null;
	phone: string | null;
	email: string | null;
	reason_summary: string;
	reason_kind: LeadTargetReasonKind;
	radar_signal?: { title: string; source_url: string } | null;
	insight?: RecordInsight;
	href: string;
};

export type LeadCallList = {
	schema_version: typeof LEAD_CALL_LIST_VERSION;
	items: LeadCallListItem[];
};

export function leadCallRadarSource(value: string | null | undefined) {
	if (!value || !/^https:\/\/[^/@?#\\\s]+(?:[/?#]|$)/i.test(value)) return null;
	const url = URL.parse(value);
	return url?.protocol === "https:" && !/\/go(?:\/|$)/i.test(url.pathname)
		? url.href
		: null;
}

export type LeadCorrespondenceCursor = { occurred_at: string; id: string };
type HistoryPage<Cursor> = {
	total: number;
	has_more: boolean;
	next_cursor: Cursor | null;
};

type LeadCorrespondence = LeadCorrespondenceCursor & {
	kind: string;
	summary: string | null;
	detail: string | null;
	source: string | null;
	connected: boolean | null;
};

type LeadStageChange = {
	event_id: string;
	mutation_order: string;
	occurred_at: string;
	prior_stage: string | null;
	stage: string;
	[key: string]: unknown;
};

export type LeadDetailFields = {
	phone: string | null;
	email: string | null;
	notes: string | null;
	correspondence_coverage: "captured_entries_only";
	history_limit: 100;
	correspondence: LeadCorrespondence[];
	source_email: LeadCorrespondence | null;
	stage_history: LeadStageChange[];
	correspondence_page: HistoryPage<LeadCorrespondenceCursor>;
	stage_history_page: HistoryPage<string>;
};

export type LeadDetail = Omit<LeadBoardEntry, "handling_advice"> &
	LeadDetailFields & {
		handling_advice: string | null;
		research: {
			state: LeadReachability["research_state"];
			evidence: LeadFinding[];
			coverage: "recorded_findings_only";
			external_search_performed: false;
			next_step: string;
		};
	};

type LeadSendOutcome = {
	outcome: "pending" | "confirmed_sent" | "failed";
	draft_id: string;
	version: number;
	attempt_id: string | null;
	email_activity_id: string | null;
	failure_reason: string | null;
	retry_eligible: boolean;
};

export type NextLeadCorrespondence = LeadCorrespondence & {
	send_outcome?: LeadSendOutcome;
};

export type NextLeadDetail = LeadDetail &
	NextLeadWorkspaceRow & {
		insight?: RecordInsight;
		correspondence: NextLeadCorrespondence[];
		source_email: NextLeadCorrespondence | null;
		documents: {
			id: string;
			name: string;
			kind: string;
			note: string | null;
			version: number;
			content_type: string | null;
			bytes: number | null;
			actor: string | null;
			prepared_at: string | null;
		}[];
		doc_results: { job_id: string; text: string | null; href: string | null }[];
		note_entries: {
			id: string;
			summary: string | null;
			occurred_at: string;
			author_name: string | null;
		}[];
		record_links: { text: string; url: string }[];
		plans: string;
		handling_advice: null;
	};

export const LEAD_CHANGE_ACTIONS = [
	"acknowledge_email",
	"claim",
	"stage",
	"link",
] as const;

export type LeadChangeRequest = {
	idempotency_key: string;
	base_version: number;
	expected_actor: string;
	action: (typeof LEAD_CHANGE_ACTIONS)[number];
	stage?: string;
	reason?: string;
	client_id?: string;
	confirmed?: true;
};

export type LeadChangeReceipt = { ok: true; lead_id: string };

export type LeadSelectionReceipt = {
	status: "saved";
	id: string;
	revision: string | null;
	undoable: boolean;
	party_id?: string;
};

export type QuietFollowUpCadence = { lead_days: number; vendor_days: number };

export type QuietFollowUp = {
	subject_type: "lead" | "vendor" | "past_client" | "referral_source";
	reason?: string;
	subject_id: string;
	party_id: string;
	ref: string | null;
	name: string;
	owner_id: string | null;
	anchor_on: string;
	basis: "created_at" | "last_contact";
	last_contact_on: string | null;
	next_action_date: string | null;
	client_id: string | null;
	interval_days: number;
	due_on: string;
	owner: string | null;
	days_overdue: number;
	last_contact_kind?: QuietContactKind | "text" | "reached" | "replied" | null;
	last_contact_summary?: string | null;
};

export type QuietContactKind = "email" | "call" | "meeting";

export type QuietFollowUps = {
	schema_version: typeof QUIET_FOLLOW_UPS_VERSION;
	cadence: QuietFollowUpCadence;
	proposals: QuietFollowUp[];
	sent: false;
	tasks_created: false;
};
