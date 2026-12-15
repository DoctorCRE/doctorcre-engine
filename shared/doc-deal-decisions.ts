import type { NudgeTarget } from "./doc-watches.ts";

export type DealDraft =
	| { kind: "reply"; id: string; revision: number }
	| { kind: "doc_email"; turn_id: string; version: number };

export type DealAudience = "broker" | "client";
type NoteEffect = { kind: "note"; activity_id: string; change_id: string };
type DecisionEffect =
	| { kind: "filing"; change_id: string }
	| NoteEffect
	| { kind: "mail_change"; id: string; version: string }
	| { kind: "offer"; id: string; round: number; change_id: string }
	| {
			kind: "lease";
			extraction_id: string;
			base_version_id: string | null;
			base_version: number | null;
	  }
	| { kind: "call_effect"; source_session_id: string; effect_key: string }
	| { kind: "watch"; id: string; version: number }
	| {
			kind: "draft";
			audience: DealAudience;
			draft: DealDraft;
			state:
				| "review"
				| "changed"
				| "approved"
				| "failed"
				| "uncertain"
				| "sent";
	  };

type NudgeSource =
	| { kind: "thread"; activity_id: string; request: string }
	| {
			kind: "stalled";
			last_day: string;
			event: string;
			seen_change_id?: number;
	  }
	| { kind: "deadline"; date_id: string; status: "open" | "proposed" };

type Decision = {
	key: string;
	deal_id: string;
	deal_name?: string;
	digest: string;
	reason: string;
	evidence: { label: string; href: string }[];
	questions: { text: string; href: string; audience?: DealAudience }[];
	effects: DecisionEffect[];
	covered: {
		kind:
			| "proposal"
			| "reply"
			| "doc_email"
			| "mail_change"
			| "watch"
			| "date"
			| "quiet"
			| "call_effect";
		id: string;
		version: string | number;
	}[];
};
export type InboundDecision = Decision & {
	kind: "inbound";
	source:
		| { kind: "email"; activity_id: string }
		| { kind: "call"; activity_id: string; source_session_id: string };
	basis_hash: string | null;
	comparisons: {
		field: string;
		property_id: string | null;
		previous: string | null;
		proposed: string | null;
		unit: string | null;
		page: number | null;
		quote: string | null;
		document_id: string | null;
	}[];
};
export type NudgeDecision = Decision & {
	kind: "nudge";
	summary?: string;
	source: NudgeSource;
	target: NudgeTarget;
	due_on: string;
};
export type DealDecisions = {
	decisions: (InboundDecision | NudgeDecision)[];
	withdrawn: DealDraft[];
	handled: { deal_id: string; activity_id: string; effect: NoteEffect }[];
};
export type DecisionReview = {
	idempotency_key: string;
	deal_id: string;
	previous_hash: string;
	current_hash: string;
	drafts: {
		audience: DealAudience;
		draft: DealDraft;
		subject: string;
		body: string;
	}[];
};
export type UndoDecisionNote = {
	idempotency_key: string;
	deal_id: string;
	change_id: string;
};

export type DealEvidence = (string | null)[][];
export function digestInput(facts: DealEvidence) {
	return { facts };
}

export const dealRefusals = [
	{ kind: "refused", reason: "source_changed" },
	{ kind: "refused", reason: "recipient_unavailable" },
	{ kind: "refused", reason: "representation_required" },
	{ kind: "refused", reason: "template_required" },
	{ kind: "refused", reason: "review_required" },
] as const;

// Synthetic examples for consumers of the private read.
const deal_id = "00000000-0000-4000-8000-000000000010";
const activity_id = "00000000-0000-4000-8000-000000000011";
const digest = "a".repeat(64);
export const D2: InboundDecision = {
	kind: "inbound",
	key: `inbound:${activity_id}:${deal_id}`,
	deal_id,
	digest,
	basis_hash: digest,
	source: { kind: "email", activity_id },
	reason: "Proposed rent changed",
	evidence: [{ label: "Offer, page 2", href: `/deals/${deal_id}` }],
	questions: [],
	comparisons: [
		{
			field: "Rent",
			property_id: "00000000-0000-4000-8000-000000000012",
			previous: "30",
			proposed: "32",
			unit: "$/sf/year",
			page: 2,
			quote: "We propose $32 per square foot per year.",
			document_id: "00000000-0000-4000-8000-000000000013",
		},
	],
	effects: [
		{ kind: "filing", change_id: "9007199254740995" },
		{
			kind: "note",
			activity_id: "00000000-0000-4000-8000-000000000014",
			change_id: "9007199254740997",
		},
		{
			kind: "draft",
			audience: "broker",
			state: "review",
			draft: {
				kind: "reply",
				id: "00000000-0000-4000-8000-000000000015",
				revision: 1,
			},
		},
		{
			kind: "draft",
			audience: "client",
			state: "review",
			draft: {
				kind: "doc_email",
				turn_id: "00000000-0000-4000-8000-000000000016",
				version: 1,
			},
		},
	],
	covered: [
		{ kind: "reply", id: "00000000-0000-4000-8000-000000000015", version: 1 },
	],
};
export const B1: NudgeDecision = {
	kind: "nudge",
	key: "thread:00000000-0000-4000-8000-000000000017",
	deal_id,
	digest,
	target: "thread:00000000-0000-4000-8000-000000000017",
	due_on: "2026-12-15",
	source: {
		kind: "thread",
		activity_id: "00000000-0000-4000-8000-000000000017",
		request: "Please confirm availability.",
	},
	reason: "Awaiting broker",
	evidence: [{ label: "Friday request", href: `/deals/${deal_id}` }],
	questions: [],
	effects: [
		{
			kind: "draft",
			audience: "broker",
			state: "review",
			draft: {
				kind: "reply",
				id: "00000000-0000-4000-8000-000000000018",
				revision: 1,
			},
		},
	],
	covered: [
		{
			kind: "quiet",
			id: "00000000-0000-4000-8000-000000000017",
			version: digest,
		},
	],
};
