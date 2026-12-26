import type { RecordInsight } from "./record-insight.ts";

export const deliverables = [
	"Startup budget",
	"Own-versus-lease model",
	"Lease timeline audit",
	"Second-location comparison",
	"Handoff checklist",
	"Relocation market brief",
	"Opening timeline and budget",
	"Lease math review",
] as const;

type TimingBand = "confirmed" | "possible" | "unknown";
export type DeliverableName = (typeof deliverables)[number];
type OpportunityContact = "reachable" | "research" | "do_not_contact";

export type OpportunitySource = {
	label: string;
	href: string;
	on: string;
};

export type OpportunityEvidence = OpportunitySource & {
	id: string;
	text: string;
	kind:
		| "conversation"
		| "estimate"
		| "registry"
		| "practice_change"
		| "nearby"
		| "response"
		| "lease";
};

export type OpportunityPractice = {
	id: string;
	name: string;
	href: string;
	city: string | null;
	county: string | null;
	specialty: string | null;
	timing: {
		band: TimingBand;
		window: { from: string; through: string; label: string } | null;
		evidence: OpportunityEvidence[];
	};
	contact: OpportunityContact;
	changes: OpportunityEvidence[];
	review: {
		id: string | null;
		reviewer: string | null;
		own: boolean;
		version: number;
	} | null;
	suggestion: { deliverable: DeliverableName; reason: string } | null;
	research: string[];
	insight?: RecordInsight | undefined;
};

export type OpportunityReminder = {
	step_id: string;
	party_id: string;
	name: string;
	due_on: string;
	early: OpportunitySource | null;
	research_only: boolean;
};

export type OpportunityCheckIn = {
	id: string;
	name: string;
	href: string;
	reason: string;
	last_contact_on: string | null;
};

export type OpportunityWeek = {
	contract: "opportunity-week.v1";
	week_of: string;
	practices: OpportunityPractice[];
	check_ins?: OpportunityCheckIn[];
	follow_ups: OpportunityReminder[];
	replies: { id: string; name: string; on: string; href: string }[];
	prepared: { id: string; name: string; href: string }[];
	unavailable: (
		| "practices"
		| "check_ins"
		| "follow_ups"
		| "replies"
		| "prepared"
	)[];
};

export type OpportunityProfile = OpportunityPractice & {
	warm_paths: {
		id: string;
		name: string;
		state: "unconfirmed" | "offered" | "confirmed";
		href: string;
	}[];
	referral_gaps: string[];
};

export type OpportunityCoverage = {
	known: OpportunityPractice[];
	upcoming: OpportunityPractice[];
	gaps: { practice: OpportunityPractice; missing: string[] }[];
};

export type ReviewActivityInput =
	| {
			kind: "qualification";
			activity_id: string;
			evidence_on: string;
			activity_revision: string;
			reason: string;
	  }
	| {
			kind: "trial";
			activity_id: string;
			evidence_on: string;
			arm: "Consultation" | DeliverableName;
			timing: TimingBand;
			timing_source_id?: string | undefined;
	  };

type OutcomeKind =
	| "response"
	| "qualified"
	| "signed"
	| "won"
	| "lost"
	| "collected";

export type OpportunityOrigin = OpportunitySource & {
	id: string;
	channel: string | null;
	introducer: string | null;
	offer: DeliverableName | "Consultation" | null;
	timing: TimingBand | null;
};

export type OpportunityOutcome = {
	id: string;
	kind: OutcomeKind;
	on: string;
	name: string;
	href: string;
	cents: number;
	origins: OpportunityOrigin[];
	recorded_sources: { label: string; detail: string | null }[];
};

export type OpportunityOutcomes = {
	from: string;
	through: string;
	counts: Record<OutcomeKind, number>;
	received_cents: number;
	items: OpportunityOutcome[];
	trial: {
		deliverable: { delivered: number; replies: number };
		consultation: { delivered: number; replies: number };
		unknown_replies: number;
	};
};
