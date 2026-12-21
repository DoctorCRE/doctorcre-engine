import type { LeadStage } from "./leads.ts";
import type { MarketingAttribution } from "./marketing-attribution.ts";
export const LEAD_PLAY_CATEGORIES = [
	"lease_renewal",
	"associate",
	"startup",
	"expansion",
	"relocating",
	"transition",
	"unclassified",
] as const;

export const LEAD_VERTICALS = [
	"dental",
	"medical",
	"aprn",
	"optometry",
	"chiropractic",
	"therapy",
	"behavioral",
	"podiatry",
	"veterinary",
	"other",
] as const;

export const ACTION_CHANNELS = ["email", "walk_in", "research"] as const;

export const EMAIL_CHECK_STATUSES = [
	"unverified",
	"mx_ok",
	"verified",
	"role_address",
	"invalid",
] as const;

export const OUTREACH_SEND_STATUSES = [
	"queued",
	"dispatched",
	"sent",
	"failed",
	"cancelled",
	"bounced",
] as const;

export const LEASE_BUCKETS = ["0_12m", "12_24m", "24_36m", "past_due"] as const;
export const LEASE_RENEWAL_WINDOW = "24m";

export const WALK_IN_OUTCOMES = [
	"spoke_staff",
	"met_office_mgr",
	"met_doctor",
	"left_materials",
	"not_interested",
	"wrong_address",
] as const;

export const SOP_IDS = [
	"inbound_speed_to_lead",
	"walk_in",
	"outbound_email",
] as const;

export type LeadPlayCategory = (typeof LEAD_PLAY_CATEGORIES)[number];
export type LeadVertical = (typeof LEAD_VERTICALS)[number];
export type ActionChannel = (typeof ACTION_CHANNELS)[number];
export type EmailCheckStatus = (typeof EMAIL_CHECK_STATUSES)[number];
type OutreachSendStatus = (typeof OUTREACH_SEND_STATUSES)[number];
export type LeaseBucket = (typeof LEASE_BUCKETS)[number];
type WalkInOutcome = (typeof WALK_IN_OUTCOMES)[number];

export const OUTREACH_WEEK1_CAP = 5;
export const OUTREACH_HARD_CAP = 15;
export const OUTREACH_GAP_MIN_MINUTES = 22;
export const OUTREACH_GAP_MAX_MINUTES = 58;
export const OUTREACH_BOUNCE_CIRCUIT_BREAKER = 2;
export const LEAD_RADAR_BATCH_LIMIT = 2000;

export const LEAD_RADAR_INGEST_VERSION = "lead-radar-ingest.v1";
export const LEAD_HUB_CATEGORIES_VERSION = "lead-hub-categories.v1";
export const LEAD_HUB_CATEGORIES_V2_VERSION = "lead-hub-categories.v2";
export const LEAD_PROFILE_VERSION = "lead-profile.v1";
export const LEAD_CAMPAIGNS_VERSION = "lead-campaigns.v1";
export const LEAD_OUTREACH_DUE_VERSION = "lead-outreach-due.v1";
export const LEAD_SOPS_VERSION = "lead-sops.v1";

type TileCounts = {
	total: number;
	email_ready: number;
	verified_email: number;
	walk_in: number;
	in_sequence: number;
	lease_24m: number;
};

export type LeadHubCategories = {
	schema_version: typeof LEAD_HUB_CATEGORIES_VERSION;
	categories: ({ play_category: LeadPlayCategory } & TileCounts)[];
	associate_verticals: ({ vertical: LeadVertical } & TileCounts)[];
};

export type LeadHubCategoriesV2 = Omit<LeadHubCategories, "schema_version"> & {
	schema_version: typeof LEAD_HUB_CATEGORIES_V2_VERSION;
	lease_renewal_24m: TileCounts;
};

export type LeadProfile = {
	schema_version: typeof LEAD_PROFILE_VERSION;
	id: string;
	candidate_id: string | null;
	party_id: string | null;
	name: string;
	practice_name: string | null;
	play_category: LeadPlayCategory;
	vertical: LeadVertical;
	county: string | null;
	city: string | null;
	state: string | null;
	license: string | null;
	npi: string | null;
	specialty: string | null;
	estimated_lease_on: string | null;
	lease_estimate_source: string | null;
	action_channel: ActionChannel;
	emails: { email: string; status: EmailCheckStatus }[];
	phones: string[];
	address: string | null;
	do_not_contact: boolean;
	provenance: {
		source: string | null;
		first_seen_at: string | null;
		signals: {
			id: string;
			source_id: string;
			signal_kind: string;
			signal_date: string | null;
			summary: string;
			source_url: string | null;
			payload: Record<string, unknown>;
		}[];
		promotion: {
			promoted_at: string;
			changed_by_user_id: string | null;
			changed_by_job: string | null;
			changed_for_user_id: string | null;
		} | null;
	};
	territory_radar: {
		id: string;
		title: string;
		summary: string;
		corridor: string;
		source_url: string;
		detected_at: string;
	}[];
	timeline: (
		| {
				kind: "activity";
				id: string;
				happened_at: string;
				activity_kind: string;
				summary: string | null;
		  }
		| {
				kind: "outreach_send";
				id: string;
				happened_at: string;
				status: OutreachSendStatus;
				subject: string;
		  }
		| {
				kind: "walk_in";
				id: string;
				happened_at: string;
				owner_user_id: string;
				visited_at: string;
				staff_contact_name: string | null;
				outcome: WalkInOutcome;
				notes: string | null;
				next_visit_on: string | null;
		  }
		| {
				kind: "marketing_inquiry";
				id: string;
				happened_at: string;
				summary: string;
		  }
	)[];
};

export type LeadCampaigns = {
	schema_version: typeof LEAD_CAMPAIGNS_VERSION;
	sequences: {
		id: string;
		slug: string;
		name: string;
		play_category: LeadPlayCategory;
		vertical: LeadVertical | null;
		description: string;
		active: boolean;
		updated_at: string;
		steps: {
			id: string;
			step_order: number;
			delay_days: number;
			subject_template: string;
			body_template: string;
			offer_label: string;
		}[];
	}[];
	control: {
		owner_user_id: string;
		daily_cap: number;
		paused: boolean;
		allow_mx_only: boolean;
		pause_reason: string | null;
		updated_at: string;
	} | null;
	queue: {
		id: string;
		enrollment_id: string;
		step_order: number;
		owner_user_id: string;
		recipient_email: string;
		subject: string;
		scheduled_for: string;
		status: OutreachSendStatus;
		hold_reason?: string | null;
	}[];
	counts: {
		sent: number;
		replied: number;
		bounced: number;
		auto_stopped: number;
	};
};

export type LeadSops = {
	schema_version: typeof LEAD_SOPS_VERSION;
	sops: {
		id: (typeof SOP_IDS)[number];
		title: string;
		entry_step_id: string;
		steps: (
			| {
					kind: "decision";
					id: string;
					question: string;
					choices: { label: string; next_step_id: string }[];
			  }
			| {
					kind: "instruction";
					id: string;
					title: string;
					instructions: string[];
					script: string | null;
					next_step_id: string | null;
			  }
		)[];
	}[];
};

export const LEAD_RADAR_SOURCE_IDS = [
	"nppes-weekly",
	"costar-lease-csv",
	"pecos-quarterly",
	"sunbiz-fl-daily",
	"fl-doh-licensure",
	"practice-website",
] as const;

export const EMAIL_VERIFIER_PROVIDERS = [
	"local-mx",
	"millionverifier",
	"neverbounce",
	"zerobounce",
] as const;

export const FL_PANHANDLE_ZIP3 = ["323", "324", "325"] as const;
export const LEAD_RESERVOIR_SEARCH_LIMIT = 25;

export const LEAD_CAMPAIGN_SCORECARD_VERSION = "lead-campaign-scorecard.v1";
export const LEAD_PROFILE_V2_VERSION = "lead-profile.v2";
export const LEAD_RADAR_ENRICH_VERSION = "lead-radar-enrich.v1";

export type EmailVerifierProvider = (typeof EMAIL_VERIFIER_PROVIDERS)[number];

export type EmailVerifierSummary = {
	provider: EmailVerifierProvider | null;
	paid: boolean;
	last_checked_at: string | null;
};

export type LeadEnrolledBy = {
	first_name: string;
	status: "draft" | "active";
};

export type LeadProfileV2 = Omit<LeadProfile, "schema_version"> & {
	schema_version: typeof LEAD_PROFILE_V2_VERSION;
	can_convert?: boolean;
	enrolled_by: LeadEnrolledBy | null;
	stage?: LeadStage | null;
	owner?: string | null;
	base_version?: number | null;
};

export type LeadCampaignScorecardCounts = {
	enrolled: number;
	sent: number;
	replied: number;
	positive: number;
	bounced: number;
	promoted: number;
	deals_opened: number;
};

export type LeadCampaignScorecard = {
	schema_version: typeof LEAD_CAMPAIGN_SCORECARD_VERSION;
	sequences: {
		sequence_id: string;
		slug: string;
		name: string;
		totals: LeadCampaignScorecardCounts;
		touches: ({ step_order: number } & LeadCampaignScorecardCounts)[];
	}[];
	by_play: ({
		play_category: LeadPlayCategory;
	} & LeadCampaignScorecardCounts)[];
	by_vertical: ({ vertical: LeadVertical } & LeadCampaignScorecardCounts)[];
	by_county: ({ county: string } & LeadCampaignScorecardCounts)[];
	attribution?: MarketingAttribution | undefined;
	generated_at: string;
};

// The seeded associate sequences each speak to a pair of specialties.
export const SEQUENCE_AUDIENCES: Readonly<
	Partial<Record<string, readonly LeadVertical[]>>
> = {
	"dental-opto-associates": ["dental", "optometry"],
	"medical-aprn-associates": ["medical", "aprn"],
};

export const LEAD_DAILY_OUTREACH_VERSION = "lead-daily-outreach.v1";
export const DAILY_OUTREACH_STATES = [
	"paused",
	"unprepared",
	"ready",
	"settled",
] as const;

export type LeadDailyOutreach = {
	schema_version: typeof LEAD_DAILY_OUTREACH_VERSION;
	date: string;
	state: (typeof DAILY_OUTREACH_STATES)[number];
	preview_fingerprint: string | null;
	approved: number;
	drafts: {
		enrollment_id: string;
		profile_id: string;
		name: string;
		vertical: LeadVertical;
		city: string | null;
		sequence_name: string;
		reason: string;
		touches: {
			step_order: number;
			delay_days: number;
			subject: string;
			body: string;
		}[];
	}[];
};

export const LEAD_CAMPAIGN_ROSTERS_VERSION = "lead-campaign-rosters.v1";
export const LEAD_CAMPAIGN_ROSTERS_V2_VERSION = "lead-campaign-rosters.v2";
export const ROSTER_STATUSES = [
	"active",
	"paused",
	"replied",
	"completed",
	"stopped",
] as const;

type RosterTouch = { step_order: number; at: string };
type RosterTouchV2 = RosterTouch & { hold_reason: string | null };

type RosterSequence<NextSend> = {
	sequence_id: string;
	name: string;
	enrolled: number;
	counts: {
		active: number;
		replied: number;
		completed: number;
		stopped: number;
		touches: { step_order: number; count: number }[];
	};
	people: {
		enrollment_id: string;
		profile_id: string;
		name: string;
		partner: string;
		status: (typeof ROSTER_STATUSES)[number];
		last_sent: RosterTouch | null;
		next_send: NextSend | null;
		stopped_at: string | null;
	}[];
};

export type LeadCampaignRosters = {
	schema_version: typeof LEAD_CAMPAIGN_ROSTERS_VERSION;
	sequences: RosterSequence<RosterTouch>[];
};

export type LeadCampaignRostersV2 = {
	schema_version: typeof LEAD_CAMPAIGN_ROSTERS_V2_VERSION;
	sequences: RosterSequence<RosterTouchV2>[];
};

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

export type LeadRadarItem = {
	source_key: string;
	source_row: JsonObject;
	name: string;
	qualification: string;
	estimated_lease_on: string | null;
	lease_estimate_source: string | null;
	match_only?: boolean;
	signals: {
		signal_kind: string;
		signal_date: string | null;
		summary: string;
		source_url: string | null;
		payload: JsonObject;
	}[];
};
