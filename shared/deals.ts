import type { KnowledgeRevision, KnowledgeSource } from "./knowledge.ts";
import type { RecordInsight } from "./record-insight.ts";
import type { RadarStage } from "./territory-radar-wire.ts";

export const DEAL_BOARD_VERSION = "local-deals-board.v2";
export const DEAL_TIMELINE_VERSION = "deal-timeline.v1";
export const DEAL_ITEMS_VERSION = "deal-items.v1";
export const WORKSPACES = ["team", "national_account", "all"] as const;
export type Workspace = (typeof WORKSPACES)[number];
export const BOARD_INCLUDES = ["open", "closed", "lost", "all"] as const;
export type BoardInclude = (typeof BOARD_INCLUDES)[number];

type NullableText = string | null;

export type DealBoardRequest = {
	workspace?: Workspace | null;
	account_client_id?: NullableText;
	include?: BoardInclude | null;
};

export type BoardCohortCounts = {
	all: number;
	by_owner: Record<string, number>;
};

type DealSummary = {
	id: NullableText;
	name: NullableText;
	owner: NullableText;
	phase: NullableText;
	type?: NullableText;
	next_step?: NullableText;
	market?: NullableText;
	city?: NullableText;
	version?: number | null;
	base_version?: number | null;
};

type BoardAccount = {
	account_client_id: NullableText;
	account_name: NullableText;
	account_owner: NullableText;
};

export type DealBoard = {
	schema_version: typeof DEAL_BOARD_VERSION;
	actor: string;
	deals: DealSummary[];
	closed_deals?: (DealSummary & { outcome: NullableText })[];
	lost_deals?: (DealSummary & { outcome: NullableText })[];
	closed_counts?: BoardCohortCounts;
	accounts: BoardAccount[];
	open_session: {
		session_id: NullableText;
		workspace_kind: NullableText;
		account_client_id: NullableText;
		started_at: NullableText;
	} | null;
};

/** An active open deal as Home shows it, without the board's history and plan. */
export type HomeDeal = {
	id: string;
	name: string;
	owner: string;
	/** The Local Deals column, or null for a National Accounts deal or a phase no column shows. */
	phase: string | null;
	next: { text: string; due: string | null } | null;
	last: { text: string | null; day: string } | null;
};

export type HomeDeals = { deals: HomeDeal[] };

type PhaseChange = {
	event_id: NullableText;
	phase: NullableText;
	prior_phase: NullableText;
	reason: NullableText;
	evidence_date: NullableText;
	recorded_at: NullableText;
	automatic: boolean;
	source: string;
	undoable: boolean;
	call: { activity_id: string; happened_at: string } | null;
};

type NextDealSummary = DealSummary & {
	id: string;
	name: string;
	seen: number;
	operating_state: string;
	phase_change: PhaseChange | null;
};

export type DealCardAttention = { label: string; reason: string };

export type NextDealBoard = DealBoard & {
	timeline_available?: boolean;
	deals: (NextDealSummary & {
		card_attention: DealCardAttention | null;
		item_schema_version: typeof DEAL_ITEMS_VERSION;
		next_step_required: boolean;
		open_actions: {
			id: string;
			item_id: string;
			kind: "ordinary" | "call_follow_up";
			owner: NullableText;
			due_on: NullableText;
			seen_change_id: number;
			date_writable: boolean;
			description: string;
			client_step?: true;
		}[];
	})[];
	closed_deals?: (NextDealSummary & { outcome: NullableText })[];
	lost_deals?: (NextDealSummary & { outcome: NullableText })[];
	closed_counts?: BoardCohortCounts;
	open_session: null;
};

export type DealNoteOrigin = "partner" | "ai_import" | "system";

export type DealNote = {
	id: NullableText;
	kind: NullableText;
	actor: NullableText;
	text: NullableText;
	created_at: NullableText;
	origin?: DealNoteOrigin;
};

/** Condensed notes for scanning; `thread` keeps every note. */
export type DealNoteDigest = {
	text: string;
	origin: DealNoteOrigin;
	count: number;
	latest_at: NullableText;
	source_note_ids: string[];
};

export type DealSummaryBrief = {
	/** One scannable line, at most 140 characters. */
	headline: string;
	/** Shorthand for the latest movement, newest first, at most three beats. */
	narrative: string;
	/** The newest note or touchpoint in a few words with its day. */
	last_note?: string | null;
	/** What comes next that the headline does not already say. */
	context_line?: string | null;
	waiting_on: { role: string; name: string; reason: string | null } | null;
	/** At most three open blockers or risks. */
	open_issues: string[];
	/** The newest signal the summary read, never the read time. */
	updated_at: string;
	source: "synthesized" | "partner" | "fallback";
};

export type DealActivity = {
	id: NullableText;
	kind: NullableText;
	actor: NullableText;
	occurred_at: NullableText;
	summary: NullableText;
};

type DealChangeEvent = {
	id: NullableText;
	recorded_at: NullableText;
	actor: NullableText;
	verb: NullableText;
	field: NullableText;
	old_value: unknown;
	new_value: unknown;
};

export type NextDealChangeEvent = DealChangeEvent & {
	id: string;
	activity_id: NullableText;
	recorded_at: string;
};

type DealSendOutcome = {
	outcome: "pending" | "confirmed_sent" | "failed";
	draft_id: string;
	version: number;
	attempt_id: NullableText;
	email_activity_id: NullableText;
	failure_reason: NullableText;
	retry_eligible: boolean;
};

export type DealCorrespondence = {
	activity_id: string;
	happened_at: string;
} & (
	| {
			kind: "email";
			sender: string;
			sender_name: NullableText;
			subject: string;
			summary: NullableText;
			send_outcome?: DealSendOutcome;
	  }
	| {
			kind: "meeting";
			title: NullableText;
			properties?: { id: string; name: NullableText; address: string }[];
	  }
);

export type DealStep = {
	id: NullableText;
	title: NullableText;
	description: NullableText;
	due_on: NullableText;
	status: NullableText;
	updated_at: NullableText;
};

type DealTimeline = DealSummary & {
	schema_version: typeof DEAL_TIMELINE_VERSION;
	item_schema_version: typeof DEAL_ITEMS_VERSION;
	deal_id: string;
	thread: DealNote[];
	activities: DealActivity[];
	next_actions: DealStep[];
	documents: { id: NullableText; prepared_at: NullableText }[];
};

/** Deal Plan sections the App reads only when a partner opens them. */
export type PlanSectionOnOpen = "contract_review" | "closing_room";

export type PlanContractReview = {
	kind: "purchase" | "land" | "lease";
	workflow: { id: string; version: number } | null;
	steps: {
		key: string;
		label: string;
		track: "main" | "alongside" | "conditional";
		owner_role: string;
		subtasks: string[];
	}[];
	lenders: string[];
	dates: {
		id: string;
		kind: string;
		label: string;
		source: string;
		status: "open" | "proposed";
		on: string;
		outdated: boolean;
		conflict: boolean;
	}[];
	terms: {
		version: number;
		executed_on: string | null;
		ti_per_sf: number | null;
		commencement_on: string | null;
		rent_starts_on: string | null;
		rent_days_after_delivery: number | null;
	} | null;
	offers: {
		id: string;
		round: number;
		property: string;
		ti_per_sf: number | null;
		commencement_on: string | null;
		commencement_days_after_delivery: number | null;
	}[];
	comparison?: ContractComparison;
};

export type ClosingSignature =
	| "signed"
	| "unsigned"
	| "unreadable"
	| "unverified";

export type ClosingDocument = {
	id: string;
	name: string;
	kind: string | null;
	version: number;
	signature: ClosingSignature;
	reason: string;
};

export type ClosingPacket = {
	to: string;
	emails: string[];
	subject: string;
	body: string;
};

/** Read-only: nothing here is sent, signed, shared or closed. A partner does each step by hand. */
export type PlanClosingRoom = {
	readiness: {
		key:
			| "entity"
			| "attorney"
			| "title"
			| "conditions"
			| "signatures"
			| "estoppel"
			| "critical_dates"
			| "final_agreements"
			| "executed_comparable"
			| "cpa_lease_back";
		label: string;
		state: "ready" | "missing" | "verify" | "not_applicable";
		detail: string;
	}[];
	/** Only a signed closing statement can stand as proof that the deal closed. */
	closing_statement: {
		state: ClosingSignature | "missing";
		document: ClosingDocument | null;
		blocks_won: boolean;
		message: string;
	};
	final_agreements: ClosingDocument[];
	dates: {
		id: string;
		label: string;
		on: string;
		status: "confirmed" | "proposed";
	}[];
	conditions: string[];
	questions: string[];
	payment: {
		/** Changed or conflicting instructions; each needs a callback to a number already on file. */
		alerts: {
			kind: "changed" | "conflicting";
			summary: string;
			sources: string[];
		}[];
		/** Emails and filed documents that mention payment instructions at all. */
		mentions: number;
		unreadable: { id: string; name: string; reason: string }[];
	};
	packets: { closing: ClosingPacket; documents: ClosingPacket };
};

/** A note a partner copies or opens in Mail. `emails` holds only reviewed addresses from the deal's own records. */
export type IntakeDraft = {
	to: string;
	emails: string[];
	subject: string;
	body: string;
};

export type IntakeCheck = {
	label: string;
	state: "ready" | "missing" | "verify";
	detail: string;
};

export type IntakeContact = {
	name: string;
	email: string | null;
	phone: string | null;
};

export type ProfessionalRole =
	| "attorney"
	| "lender"
	| "title"
	| "cpa"
	| "contractor"
	| "architect"
	| "equipment_it";

export type DealRequirements = {
	name: string;
	min_sf: number | null;
	max_sf: number | null;
	space_type: NullableText;
	market_id: NullableText;
	max_rate_sf_yr: number | null;
	must_haves: NullableText;
	target_move_in_on: NullableText;
};

/** Read-only: nothing here is sent, saved or added to the deal. A partner makes each decision by hand. */
export type PlanIntakePrep = {
	representation: {
		state: "signed" | "awaiting_signature" | "skipped" | "missing";
		detail: string;
	};
	/** Why outbound welcome or listing-side outreach waits. */
	holds: string[];
	welcome: IntakeDraft;
	feasibility: {
		verified: { label: string; value: string; source: string }[];
		/** Assumptions a partner confirms before touring or offering. */
		unverified: { label: string; question: string }[];
	};
	guidance: {
		step: string;
		title: string;
		notes: string | null;
		sources: KnowledgeSource[];
		freshness: { due_on: string; stale: boolean };
	}[];
	/** Each draft goes to one side only: the professional on the deal, or the client when the role is missing. */
	team: {
		role: ProfessionalRole;
		label: string;
		reason: string;
		on_deal: IntakeContact[];
		introduction: IntakeDraft;
	}[];
	market: IntakeCheck[];
};

export type ContractClause =
	| "rent"
	| "operating_expenses"
	| "term"
	| "tenant_improvements"
	| "free_rent"
	| "escalation"
	| "commencement"
	| "rent_start"
	| "expiration"
	| "options"
	| "use"
	| "assignment"
	| "guaranty"
	| "exclusivity"
	| "delivery";

export type ContractFinding = {
	clause: ContractClause;
	kind: "omission" | "change" | "unreadable";
	impact: "high" | "medium" | "low";
	summary: string;
	/** The printed page, counted from 1. */
	page: number | null;
	agreed_citation: string;
	draft_citation: string;
};

/** Read-only: nothing here is sent or saved. Counsel or a partner records each resolution. */
export type ContractComparison = {
	draft: string;
	against: string[];
	findings: ContractFinding[];
	unreadable_documents: {
		id: string;
		name: string;
		version: number;
		coverage:
			| "complete"
			| "partial"
			| "no_text"
			| "unavailable"
			| "unknown"
			| null;
		reason: string;
	}[];
	questions: string[];
	transmittal: {
		to: string;
		emails: string[];
		subject: string;
		body: string;
	};
};

export type DealLeadHistory = {
	activities: {
		id: string;
		kind: "email" | "call" | "meeting" | "note" | "mail";
		summary: string;
		occurred_at: string;
		body: NullableText;
	}[];
	documents: { id: string; name: string; href: string }[];
	research: {
		id: string;
		summary: string;
		source_name: string;
		source_url: NullableText;
		date: NullableText;
		radar_item_id?: string;
	}[];
};

export type DealRadarMatch = {
	id: string;
	title: string;
	source_name: string;
	source_url: NullableText;
	stage: RadarStage;
	date: string;
	href: string;
};

export type CommissionShareKind = "referral" | "brokerage" | "other";
export type CommissionShareInput = {
	party_id: string;
	kind: CommissionShareKind;
	share: string;
};

type DealCommissionValues = {
	gross: NullableText;
	expected: NullableText;
	closing_share: NullableText;
	agent_share: NullableText;
	base_version: number | null;
};

export type DealCommissionWrite = DealCommissionValues & {
	fee_rate?: NullableText;
	shares?: CommissionShareInput[];
};

export type DealWorkflowGuidance = Pick<
	KnowledgeRevision,
	| "item_id"
	| "version"
	| "title"
	| "amount"
	| "upper_amount"
	| "unit"
	| "denominator"
	| "denominator_unit"
	| "ratio"
	| "effective_on"
	| "last_checked_on"
	| "sources"
> & {
	kind?: string;
	notes: NullableText;
	freshness?: { due_on: string; stale: boolean };
	todo_key?: NullableText;
	conditions: {
		deal_kind?: NullableText;
		practice_type?: NullableText;
		practice_stage?: NullableText;
		market_id?: NullableText;
		market_city?: NullableText;
		client_party_id?: NullableText;
		deal_id?: NullableText;
		workflow_id?: NullableText;
		todo_key?: NullableText;
	}[];
	override?: {
		amount: string;
		upper_amount: NullableText;
		reason: string;
		target: "deal" | "client";
	} | null;
	lender?: {
		party_id?: string;
		program: string;
		chosen_deals: number;
		completed_deals: number;
	} | null;
};

export type DealWorkflowReferences = {
	reference_guidance: DealWorkflowGuidance[];
};

export type NextDealTimeline = DealTimeline &
	NextDealSummary & {
		before_deal?: DealLeadHistory;
		radar_matches?: DealRadarMatch[];
		insight?: RecordInsight;
		checklist?: {
			schema_version: string;
			reference_guidance?: DealWorkflowGuidance[];
			has_reference_guidance?: boolean;
		} | null;
		client_phone: NullableText;
		client_email: NullableText;
		participants: {
			role: string;
			name: string;
			party_id: string;
			actor: NullableText;
			phone: NullableText;
			email: NullableText;
		}[];
		properties: {
			id: string;
			name: NullableText;
			address: string;
			toured: boolean;
			toured_at: NullableText;
		}[];
		commission:
			| (DealCommissionValues & {
					fee_rate: NullableText;
					shares: (CommissionShareInput & { id: string; name: string })[];
			  })
			| null;
		commission_split: {
			party_id: string;
			name: string;
			kind: string;
			share: NullableText;
			amount: NullableText;
		}[];
		vitals: {
			target_size_min_sf: number | null;
			target_size_max_sf: number | null;
			target_move_in_on: NullableText;
			estimated_fee: number | null;
		};
		stand_summary: NullableText;
		deal_summary?: DealSummaryBrief | null;
		note_digests: DealNoteDigest[];
		correspondence: DealCorrespondence[];
		events: NextDealChangeEvent[];
		imported_deal_history: unknown;
		documents: {
			id: string;
			name: string;
			actor: NullableText;
			prepared_at: NullableText;
			thumbnail_url?: string | null;
		}[];
		email_follow_ups: { kind: string; proposal_id: NullableText }[];
	};

export type DealChangesFeed = {
	events: (DealChangeEvent & {
		id: string;
		recorded_at: string;
		subject_type: NullableText;
		subject_id: NullableText;
	})[];
	presence: {
		actor: NullableText;
		deal_id: NullableText;
		field: NullableText;
		expires_at: NullableText;
	}[];
	capture_sessions: {
		session_id: NullableText;
		device_id: NullableText;
		state: NullableText;
		started_at: NullableText;
		state_at: NullableText;
	}[];
	cursor: string;
};

export type DealSaveRequest = { idempotency_key: string };

export type DealFields = {
	name?: string;
	kind?: NullableText;
	reason?: NullableText;
	owner?: string;
	market_id?: NullableText;
	closed_value?: number | null;
	parking_reason?: NullableText;
	parking_note?: NullableText;
	needs_attention?: boolean;
};

export type DealPhaseMove = {
	from: NullableText;
	to: string;
	on?: NullableText;
	reason?: NullableText;
	activity_id?: string;
};

export type DealChangeRequest = DealSaveRequest & {
	seen_change_id: number;
	fields?: DealFields;
	phase?: DealPhaseMove;
};

type DealOpeningRequest = DealSaveRequest & {
	name: string;
	owner: string;
	phase: string;
	kind?: NullableText;
	reason?: NullableText;
	market_id?: NullableText;
	renews_lease_id?: NullableText;
};

export type DealPhaseUndoRequest = DealSaveRequest & {
	event_id: string;
	base_version: number;
};
export type DealPhaseUndoReceipt = {
	deal_id: string;
	phase: string;
	phase_changed_at: string;
};
type ChangeVersionReceipt =
	| { change_id: number }
	| { rebased: boolean; intervening_change_ids: number[] };

export type DealChangeReceipt = {
	deal_id: string;
	phase_changed_at?: string;
} & ChangeVersionReceipt;

type ExistingClient = { client_id: string; referred_by_party_id?: string };
export type DealCreateRequest = DealOpeningRequest &
	ExistingClient & {
		seen_lease_version_id?: string | undefined;
	};
export type ConvertDealProspectRequest = DealOpeningRequest & {
	prospect_id: string;
	seen_prospect_change_id?: number;
} & (
		| ExistingClient
		| {
				client: {
					name: string;
					kind: "person" | "company";
					how_found: string;
					referred_by_party_id?: string | null;
				};
		  }
	);
export type MarketDealRequest = DealOpeningRequest & {
	national_account_id: string;
	market_id: string;
	market_agent_id?: string;
} & (
		| { client_id: string }
		| { new_location: { name: string; kind: "person" | "company" } }
	);

export type DealParty = { deal_id: string; party_id: string; role: string };
export type DealPartyRequest = DealSaveRequest & Omit<DealParty, "deal_id">;

// SVG can carry script, so only raster images get an inline thumbnail.
const THUMBNAIL_TYPES = new Set([
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/avif",
	"image/gif",
]);

export const hasThumbnail = (contentType: string | null) =>
	THUMBNAIL_TYPES.has(contentType?.split(";")[0]?.trim().toLowerCase() ?? "");

export const CRITICAL_DATE_KINDS = [
	"loi_expiry",
	"option_notice",
	"lease_commencement",
	"rent_start",
	"lease_end",
	"due_diligence",
	"phase_effective_date",
	"other",
] as const;
export const CRITICAL_DATE_RESOLUTIONS = ["done", "dropped", "passed"] as const;
export const CRITICAL_DATE_SAVED_STATUSES = [
	"open",
	...CRITICAL_DATE_RESOLUTIONS,
] as const;
export type CriticalDateAddRequest = DealSaveRequest & {
	kind: (typeof CRITICAL_DATE_KINDS)[number];
	due_on: string;
	source: string;
	note?: NullableText;
};
export type CriticalDateConfirmRequest = DealSaveRequest & {
	replace_prior?: boolean;
};
export type CriticalDateResolveRequest = DealSaveRequest & {
	expected_status?: "proposed" | "open";
	resolution: (typeof CRITICAL_DATE_RESOLUTIONS)[number];
	reason: string;
};
export type CriticalDateReceipt = {
	critical_date_id: string;
	status: (typeof CRITICAL_DATE_SAVED_STATUSES)[number];
};

export type NationalAccountOwner = "joe" | "dell";
export type NationalAccountAddRequest = DealSaveRequest & {
	name: string;
	owner: NationalAccountOwner;
	company_id?: string;
	force_new?: boolean;
};
export type NationalAccountOwnerRequest = DealSaveRequest & {
	owner: NationalAccountOwner;
	base_version: number;
};
export type NationalAccountOwnerReceipt = {
	account_client_id: string;
	owner: NationalAccountOwner;
};
export type NationalAccountAddReceipt = NationalAccountOwnerReceipt & {
	name: string;
};

export const STEP_BULLET_KINDS = [
	"promised",
	"call",
	"suggestion",
	"status",
] as const;
export const STEP_REPEAT_CADENCES = [
	"every_week",
	"every_2_weeks",
	"every_month",
	"every_quarter",
	"every_year",
] as const;

// Who owes the action: the partner fulfills it, or follows up on someone else's.
export const STEP_PURPOSES = [
	"fulfill",
	"follow_up",
	"vendor_hunt",
	"vendor_nurture",
] as const;
export type StepPurpose = (typeof STEP_PURPOSES)[number];

export type StepBullet =
	| string
	| {
			date: NullableText;
			kind: (typeof STEP_BULLET_KINDS)[number];
			text: string;
	  };
export type StepItemEdit = { id?: string; bullet: StepBullet };
export type SeenStep = { next_step_id: string; change_id: number };
export type CallSuggestionStep = SeenStep & {
	what: string;
	due_on: NullableText;
};

export const stepTextKey = (what: string) =>
	what.replace(/\s+/gu, " ").trim().toLowerCase();
/** One step by its ID, whoever owns it. */
export type StepRead = {
	id: string;
	what: string;
	/** Null when the step is on a deal or a building. */
	party: { id: string; name: string } | null;
	due: NullableText;
	status: "open" | "done" | "cancelled" | "expired";
	cadence: (typeof STEP_REPEAT_CADENCES)[number] | null;
	change_id: number;
};
export type StepSubject = {
	deal_id?: string;
	party_id?: string;
	old_role?: { kind: "lead" | "client" | "vendor"; id: string };
};
type StepFields = {
	repeat_cadence?: (typeof STEP_REPEAT_CADENCES)[number] | null;
	purpose?: StepPurpose | null;
	what?: string;
	owner_party_id?: NullableText;
	due_on?: NullableText;
	hold_until?: NullableText;
};
export type StepCreateRequest = DealSaveRequest &
	StepSubject &
	StepFields & {
		property_id?: string;
		owner?: string;
		replaces?: "current";
		seen_current_step?: SeenStep | null;
		what: string;
		item?: { title: string; bullets: StepBullet[]; source_ref: string };
		call?: { activity_id: string; evidence_quote: string };
	};
export type StepCompleteRequest = DealSaveRequest &
	StepSubject & { seen_current_step?: SeenStep };
export type StepChangeRequest = DealSaveRequest &
	Omit<StepFields, "purpose"> & { seen_change_id: number } & (
		| {
				strict_version: true;
				require_open?: true;
				undo_move?: boolean;
				purpose?: StepPurpose | null;
		  }
		| {
				strict_version?: never;
				require_open?: never;
				undo_move?: false;
				purpose?: never;
		  }
	) &
	(
		| { item_bullets?: StepBullet[]; step_items?: never }
		| { item_bullets?: never; step_items: StepItemEdit[] }
	);
export type StepTakeRequest = DealSaveRequest & { base_version: number };
export type StepReopenRequest = DealSaveRequest & { base_version?: number };
export type StepEndRequest = StepReopenRequest & {
	resolution: "done" | "cancelled";
	done_at?: string;
	reason?: string;
};
export type StepUndoRequest = DealSaveRequest & { change_id: number };

type StepReceipt = { next_step_id: string };
export type StepCreateReceipt = StepReceipt & {
	change_id: number | null;
	party_id?: string;
	partner_ask_id?: string;
};
export type StepChangeReceipt = StepReceipt & {
	partner_ask_id?: string;
	write_change_id?: number;
} & (
		| { change_id: number }
		| { rebased: boolean; intervening_change_ids: number[] }
	);
export type StepTakeReceipt = StepReceipt & {
	owner_party_id: string;
	change_id: number | null;
};
export type StepEndReceipt = StepReceipt & {
	status: "done" | "cancelled";
	party_id?: string;
	change_id?: number | null;
	successor?: {
		next_step_id: string;
		due_on: NullableText;
		activity_id: string;
	};
};
export type StepOpenReceipt = StepReceipt & { status: "open" };

export type StepItemProgressRequest = DealSaveRequest & {
	base_version: number;
	completed: boolean;
};
export type StepItemProgressReceipt = {
	next_step_id: string;
	item_id: string;
	change_id: number | null;
};

export type HeldSteps = {
	proposals: {
		proposal_id: string;
		deal_id: string;
		deal_name: string;
		next_step_id: string;
		what: string;
		due_on: NullableText;
		evidence: NullableText;
		activity_id: NullableText;
		activity_kind: NullableText;
		happened_at: NullableText;
		summary: NullableText;
		can_resolve: boolean;
	}[];
	automatic_resolutions: {
		next_step_id: string;
		what: string;
		done_at: NullableText;
		change_id: number;
		changed_by_job: NullableText;
		deal_id: string;
		deal_name: string;
	}[];
};

export type ActivityLink =
	| { deal_id: string }
	| { party_id: string }
	| { property_id: string };
export type ActivityLinksRequest = DealSaveRequest & { about: ActivityLink[] };

export type SentActivityCapture = {
	sent_item_id: string;
	binding_id: NullableText;
	sent_at: NullableText;
};
export type CapturedActivityEmail = {
	message_id: string;
	conversation_id?: NullableText;
	sender: string;
	sender_name?: NullableText;
	recipients: { address: string; kind: "to" | "cc" }[];
	subject: string;
	body: string;
	sent_capture?: SentActivityCapture;
} & (
	| { authored: string; history: string }
	| { authored?: never; history?: never }
);

export type RecordActivityRequest = DealSaveRequest & {
	kind: string;
	happened_at?: string;
	summary?: NullableText;
	from_party_id?: NullableText;
	reached?: boolean | null;
	about?: ActivityLink[];
	email?: CapturedActivityEmail | null;
	calendar_review_key?: string;
	target?: { kind: "deal" | "lead" | "vendor"; id: string };
	addressed_partner_id?: string;
};

export type ActivityLinksReceipt = {
	activity_id: string;
	about: ActivityLink[];
};
export type RecordActivityReceipt<ActivityId extends string | null = string> = {
	activity_id: ActivityId;
	existing: boolean;
	about: ActivityLink[];
	unmatched: string[];
	partner_ask_id?: string;
};

export type CallProposalStatus =
	| "pending"
	| "accepted"
	| "dismissed"
	| "superseded";
export type CallProposalKind =
	| "next_step"
	| "next_step_done"
	| "phase_move"
	| "log_call"
	| "lead_stage_move";

export type DealCall = {
	activity_id: string;
	started_at: string;
	call_date: string;
	proposals: {
		proposal_id: string;
		kind: CallProposalKind;
		status: CallProposalStatus;
		evidence: NullableText;
		from_phase: NullableText;
		to_phase: NullableText;
		phase_on: NullableText;
		next_step_id: NullableText;
		owner: NullableText;
		what: NullableText;
		due_on: NullableText;
		accept_blocked: "open_step_exists" | null;
		current_step?: CallSuggestionStep | null;
	}[];
};

export type DealCallOutcomes = {
	deal_id: string;
	deal_name: string;
	calls: DealCall[];
};

export const DEAL_EMAIL_DRAFT_SOURCES = [
	"closing_room",
	"contract_review",
	"buildout",
] as const;
export type DealEmailDraftSource = (typeof DEAL_EMAIL_DRAFT_SOURCES)[number];

export type DealEmailDraftRequest = DealSaveRequest & {
	source_kind: DealEmailDraftSource;
	label: string;
	recipients: string[];
	subject: string;
	body: string;
};

export type DealEmailDraftReceipt = {
	draft_id: string;
	conversation_id: string;
	turn_id: string;
	version: number;
	state: "pending";
	approved: false;
	mailbox_user_id: string;
	target: { kind: "deal"; id: string };
	recipients: string[];
	subject: string;
	body: string;
	review_href: string;
	replayed?: true;
};
