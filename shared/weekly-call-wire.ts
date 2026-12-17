import type { Partner } from "./directory.ts";
import type { WeeklyAudience, WeeklyFact } from "./weekly-update-wire.ts";

export const WEEKLY_INPUT_KINDS = ["recording", "media", "text"] as const;
export const WEEKLY_INPUT_STATUSES = [
	"open",
	"incomplete",
	"sealed",
	"excluded",
	"discarded",
] as const;
export const WEEKLY_INPUT_PROGRESS = [
	"recording",
	"uploading",
	"incomplete",
	"waiting_for_mac",
	"transcribing",
	"attributing",
	"ready",
	"needs_help",
	"excluded",
	"discarded",
] as const;
export type WeeklyInputProgress = (typeof WEEKLY_INPUT_PROGRESS)[number];
// Preparation waits until every input reaches one of these.
export const WEEKLY_INPUT_FINISHED = [
	"ready",
	"excluded",
	"discarded",
] as const satisfies readonly WeeklyInputProgress[];

export const WEEKLY_EXCERPT_STATUSES = [
	"proposed",
	"unassigned",
	"filed",
	"excluded",
] as const;
// An unresolved excerpt holds preparation until a partner files or excludes it.
export const WEEKLY_EXCERPT_UNRESOLVED = [
	"proposed",
	"unassigned",
] as const satisfies readonly (typeof WEEKLY_EXCERPT_STATUSES)[number][];

export const WEEKLY_COPY_STATES = [
	"gathering",
	"writing",
	"review",
	"skipped",
	"held",
	"queued",
	"stopped",
	"pending",
	"sent",
	"failed",
] as const;
export type WeeklyCopyState = (typeof WEEKLY_COPY_STATES)[number];

export const WEEKLY_COVERAGE_STATUSES = [
	"pending",
	"ready",
	"quiet",
	"assign_owner",
	"unavailable",
] as const;

type Decided = { idempotency_key: string; revision: number };
export type WeeklyExcerptDecision = Decided &
	(
		| { decision: "confirm" | "correct"; deal_id: string }
		| { decision: "split"; at: number }
		| { decision: "exclude" }
	);

type CallNote = {
	id: string;
	by: Partner | null;
	at: string;
	text: string;
};

// One read for the call screen: shared work for both partners, private work for its owner only.
export type WeeklyCallSnapshot = {
	viewer: Partner;
	call: {
		id: string;
		week_of: string;
		opened_by: Partner;
		started_at: string;
		ended_at: string | null;
		window_start: string | null;
		revision: number;
		prepared_revision: number | null;
	};
	roster: {
		id: string;
		name: string;
		owner: Partner | null;
		phase: string;
		scope: "local" | "national_account";
		account_name: string | null;
		// A deal that left the board stays listed but takes no attribution or new mail.
		active: boolean;
		next_step: string | null;
		due_on: string | null;
		notes: CallNote[];
		evidence_revision: number;
	}[];
	inputs: {
		id: string;
		source_kind: (typeof WEEKLY_INPUT_KINDS)[number];
		status: (typeof WEEKLY_INPUT_STATUSES)[number];
		progress: WeeklyInputProgress;
		consented_by: Partner;
		expires_at: string;
		failure: string | null;
	}[];
	excerpts: {
		id: string;
		input_id: string;
		start_offset: number;
		end_offset: number;
		start_ms: number | null;
		end_ms: number | null;
		// Null once the unconfirmed source expires.
		text: string | null;
		status: (typeof WEEKLY_EXCERPT_STATUSES)[number];
		proposed_deal_id: string | null;
		deal_id: string | null;
		decided_by: Partner | null;
		revision: number;
	}[];
	coverage: {
		deal_id: string;
		status: (typeof WEEKLY_COVERAGE_STATUSES)[number];
		discussed: boolean;
		// Only the deal owner's own preparation; the other partner sees coverage alone.
		preparation: {
			candidate_facts: WeeklyFact[];
			copies: {
				update_id: string;
				audience: WeeklyAudience;
				role: string;
				recipient_name: string;
				address: string;
				turn_id: string | null;
				conversation_id: string | null;
				state: WeeklyCopyState;
				revision: number;
			}[];
		} | null;
	}[];
};

// A prepared copy ready for Doc to write: compose it with the same confirmed facts.
export type WeeklyPreparedCopy = {
	update_id: string;
	contact_id: string;
	revision: number;
	turn_id: string | null;
	state: "current" | "stale";
};
export type WeeklyPrepared = {
	call_id: string;
	revision: number;
	preparation: { deal_id: string; copies: WeeklyPreparedCopy[] }[];
};
