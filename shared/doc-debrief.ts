type PlanVersion = { id: string; revision: number };
type DebriefLine = { line_id: string };
type BrokerLine = DebriefLine & {
	stop_ids: string[];
	recipient_party_id: string;
	recipient: string;
	subject: string;
	body: string;
};
export type DebriefProposal = {
	kind: "debrief";
	target: { ref: { kind: "deal"; id: string }; label: string };
	sources: {
		deal_change_id: string;
		phase: string | null;
		evidence: { id: string; version: string }[];
		guidance_digest: string;
		scope_hash: string;
		open_plans: PlanVersion[];
	};
	lines: {
		note: (DebriefLine & { summary: string }) | null;
		ask: (DebriefLine & { note_line_id: string; recipient_id: string }) | null;
		tour:
			| (DebriefLine & {
					plan: PlanVersion | null;
					day: string;
					start: string;
					notes: string | null;
					stops: (DebriefLine & { property_id: string; time: string })[];
			  })
			| null;
		brokers: BrokerLine[];
	};
};
export type ConfirmDebrief = {
	idempotency_key: string;
	edits: Omit<DebriefProposal, "target"> & { proposal_hash: string };
};
export type DebriefResult = {
	kind: "debrief";
	deal_id: string;
	confirmation_id: string;
	note_id: string | null;
	note_change_id: string | null;
	link_change_id: string | null;
	tour_id: string | null;
	tour_revision: number | null;
	ask_id: string | null;
	recipient_id: string | null;
	draft_line_ids: string[];
};
export type MaterializeDebrief = {
	idempotency_key: string;
	confirmation_id: string;
	line_hash: string;
};
export type UndoDebrief = {
	idempotency_key: string;
	confirmation_id: string;
	result: DebriefResult;
};

export const A1: DebriefProposal = {
	kind: "debrief",
	target: {
		ref: { kind: "deal", id: "00000000-0000-4000-8000-000000000010" },
		label: "Example deal",
	},
	sources: {
		deal_change_id: "9007199254740994",
		phase: null,
		evidence: [],
		guidance_digest: "b".repeat(64),
		scope_hash: "c".repeat(64),
		open_plans: [],
	},
	lines: {
		note: { line_id: "note", summary: "Two visits planned for Friday." },
		ask: {
			line_id: "ask",
			note_line_id: "note",
			recipient_id: "00000000-0000-4000-8000-000000000002",
		},
		tour: {
			line_id: "tour",
			plan: null,
			day: "2026-12-18",
			start: "09:00",
			notes: null,
			stops: [
				{
					line_id: "first",
					property_id: "00000000-0000-4000-8000-000000000012",
					time: "09:00",
				},
				{
					line_id: "second",
					property_id: "00000000-0000-4000-8000-000000000019",
					time: "11:00",
				},
			],
		},
		brokers: [
			{
				line_id: "early",
				stop_ids: ["first"],
				recipient_party_id: "00000000-0000-4000-8000-000000000020",
				recipient: "first@example.test",
				subject: "Friday visit",
				body: "Can we visit at 09:00?",
			},
			{
				line_id: "late",
				stop_ids: ["second"],
				recipient_party_id: "00000000-0000-4000-8000-000000000021",
				recipient: "second@example.test",
				subject: "Friday visit",
				body: "Can we visit at 11:00?",
			},
		],
	},
};
