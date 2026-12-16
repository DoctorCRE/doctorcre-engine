import { STEP_PURPOSES, type StepPurpose } from "./deals.ts";
import type { HomeDocTarget } from "./home-doc-note.ts";
import type { QuietContactKind } from "./leads.ts";
import type { OpportunitySource } from "./opportunities.ts";

type HomeInboxCapabilities = {
	home_mark_drop: boolean;
	home_proposal_drop: boolean;
};

export type HomeInbox<Card> = HomeInboxCapabilities & {
	ok: true;
	schema_version: "home-inbox.v5";
	items: Card[];
	truncated: boolean;
	limit: 1000;
	working_collapsed: true;
};

export type DealStakeAmounts = {
	estimated_fee: number | null;
	target_size_min_sf: number | null;
	target_size_max_sf: number | null;
};

export type HomeDealStakes = DealStakeAmounts & { deal_phase: string | null };

// Read-only deal context for a card whose saved subject is not the deal, such as a mail review or a party task.
export type HomeDisplayDeal = { id: string; name: string };

export type HomeDocNotes = {
	cleared: HomeDocTarget[];
	directions: {
		target: HomeDocTarget;
		text: string;
		conversation_id: string;
	}[];
};
export type HomeDocNotice = {
	conversation_id: string;
	turn_id: string;
	state: "question" | "failed" | "waiting" | "changed" | "refused";
	note: string | null;
	text: string;
	source_href: string | null;
};

export type HomeDashboardCard = Partial<HomeDealStakes> & {
	card_id: string;
	doc_note?: HomeDocNotice;
	item_id: string;
	display_deal?: HomeDisplayDeal;
	urgent_mail_ids?: string[];
	vendor_party_id?: string;
	surfaced_early?: OpportunitySource;
	research_only?: true;
};

export type HomeCardGroup<Card> = { count: number; items: Card[] };

export type HomeDashboard<Card extends HomeDashboardCard> =
	HomeInboxCapabilities & {
		ok: true;
		reminders: HomeCardGroup<Card>;
		waiting: HomeCardGroup<Card>;
	} & (
			| { schema_version: "home-inbox.v5" }
			| {
					schema_version: "home-inbox.v6";
					inbox: HomeCardGroup<Card>;
					cover?: { user_id: string; name: string } | null;
					doc_notes?: HomeDocNotes;
					attention_sweep?: HomeAttentionSweep | null;
					meeting_preps?: MeetingPrepBrief[];
					quiet_follow_ups?: HomeQuietFollowUp[];
					inquiry_count?: number;
					warm_replies?: HomeWarmReply[];
			  }
		);

export type HomeTaskCategory =
	| "Task"
	| "Vendor Hunt"
	| "Vendor Nurture"
	| "Deals"
	| "Leads"
	| "Clients"
	| "Buildings"
	| "Marketing"
	| "Knowledge";

/** Who owes a typed step's action; a chase is the partner's follow-up on another person's promise or request. */
export type HomeStepDirection =
	| { purpose: Exclude<StepPurpose, "follow_up"> }
	| { purpose: "follow_up"; draft_intent: "chase" };

export const homeStepDirection = (
	purpose: StepPurpose | null,
): HomeStepDirection | null =>
	purpose === null
		? null
		: purpose === "follow_up"
			? { purpose, draft_intent: "chase" }
			: { purpose };

/** Reads only a recognized purpose with its matching draft intent. */
export function readHomeStepDirection(card: Readonly<Record<string, unknown>>) {
	const purpose = STEP_PURPOSES.find((known) => known === card.purpose);
	const direction = homeStepDirection(purpose ?? null);
	const intent =
		direction && "draft_intent" in direction
			? direction.draft_intent
			: undefined;
	return direction && card.draft_intent === intent ? direction : null;
}

export type HomeContact = {
	name: string;
	kind: "person" | "company";
	company: string | null;
	/** The person's job title at that company, never a specialty. */
	title?: string | null;
	vertical: string | null;
	location: string | null;
	email: string | null;
};

export function homeOutreachContact(
	category: HomeTaskCategory | undefined,
	contact?: HomeContact | null,
) {
	return category === "Vendor Hunt" || category === "Vendor Nurture"
		? (contact ?? null)
		: null;
}

export type HomeWarmReply = {
	contact?: HomeContact | null;
	enrollment_id: string;
	party_id: string;
	name: string;
	practice_name: string | null;
	replied_at: string;
	sequence_name: string;
	touch: number | null;
	open_url: string;
};

type HomeAttentionSweep = {
	scheduled_at: string;
	label: string;
	item_ids: string[];
	item_count: number;
};

export type HomeQuietFollowUp = {
	contact?: HomeContact | null;
	subject_type: "lead" | "vendor";
	subject_id: string;
	party_id: string;
	name: string;
	owner: string | null;
	/** An established or core vendor relationship, so a first recorded touch is still a reconnect. */
	established?: boolean;
	last_contact_on: string | null;
	last_contact_kind: QuietContactKind | null;
	last_contact_summary: string | null;
	days_overdue: number;
	due_on: string;
	open_url: string;
};

// One upcoming meeting on one open deal, with what the partner should know walking in.
export type MeetingPrepBrief = Partial<DealStakeAmounts> & {
	meeting_id: string;
	subject: string;
	start_at: string;
	end_at: string;
	location: string | null;
	day_label: string;
	attendees: {
		name: string | null;
		email: string;
		role: "organizer" | "attendee";
	}[];
	deal_id: string;
	deal_name: string;
	phase: string | null;
	client_name: string | null;
	summary: string;
	recent_events: { kind: "tour" | "meeting"; title: string; at: string }[];
	recent_emails: {
		activity_id: string;
		subject: string;
		at: string;
		summary: string | null;
	}[];
	recent_notes: {
		activity_id: string;
		kind: "note" | "call";
		at: string;
		text: string;
	}[];
	properties: { property_id: string; address: string; name: string | null }[];
	talking_points: { step_id: string; what: string; due_on: string }[];
	meeting_outcomes?: { activity_id: string; at: string; text: string }[];
	deadlines?: { id: string; label: string; due_on: string }[];
	checks?: string[];
};

// The upcoming meeting whose prep brief carries this step as a talking point.
export type CoveredByMeeting = {
	key: string | null;
	title: string;
	start: string;
	end: string;
};

type HomeAgendaDay = {
	agenda_day: "today" | "tomorrow";
	agenda_date: string;
};

export type HomeToday<Meetings extends HomeAgendaDay, Reminders> = {
	ok: true;
	schema_version: "home-today.v1";
	today: string;
	viewer: string;
	owner: string;
	partners: { slug: string; name: string }[];
	meetings: Meetings;
	reminders: Reminders;
};

export type HomeMarkReceipt = { ok: true; item_id: string };
export type ReplyDraftReceipt = {
	draft_id: string;
	version: number;
	existing?: true;
};

export type ProposalDecisionReceipt = {
	proposal_id: string;
	status: string | null;
	decided_at: string | null;
	created: {
		next_step_id?: string | null;
		deal_id?: string | null;
		party_id?: string | null;
		activity_id?: string | null;
	};
	next_step_id?: string;
};
