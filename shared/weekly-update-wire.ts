import type { ProfessionalRole } from "./deals.ts";

export const WEEKLY_CLIENT_ROLES = ["client", "client_contact"] as const;
export const WEEKLY_VENDOR_ROLES = [
	"attorney",
	"lender",
	"title",
	"cpa",
	"contractor",
	"architect",
	"equipment_it",
] as const satisfies readonly ProfessionalRole[];
export type WeeklyRole =
	| (typeof WEEKLY_CLIENT_ROLES)[number]
	| (typeof WEEKLY_VENDOR_ROLES)[number];
export type WeeklyAudience = "client" | "vendor";

export const WEEKLY_SOURCE_KINDS = [
	"activity",
	"email",
	"document",
	"tour_plan",
	"offer",
	"deal_phase_change",
	"next_step",
	"weekly_call_excerpt",
] as const;

// Mirrors weekly_source_set in SQL: a pinned revision, never source text.
type WeeklySource = {
	kind: (typeof WEEKLY_SOURCE_KINDS)[number];
	id: string;
	revision: string;
};

// Each fact is an affirmative typed event. No slot carries free text.
export type WeeklyFact = { source: WeeklySource } & (
	| {
			kind: "tour";
			status: "scheduled" | "completed" | "cancelled";
			on: string;
	  }
	| {
			kind: "offer";
			status: "open" | "countered" | "accepted" | "rejected" | "withdrawn";
	  }
	| { kind: "phase"; phase: string }
	| {
			kind: "document";
			document_kind: string;
			status: "added" | "replaced" | "withdrawn";
	  }
	| { kind: "schedule"; date_kind: string; on: string }
	| {
			kind: "request";
			role: WeeklyRole;
			party_id: string;
			due_on: string | null;
	  }
);

// The first draft of every prepared copy asks for exactly this.
export const WEEKLY_FIRST_DRAFT = "Write this week's update.";

// Weekly copies settle only by the owner's exact approval or this skip.
export type WeeklyUpdateSkip = { idempotency_key: string; version: number };

// Every refusal of a weekly copy's wording names this reason.
export const WEEKLY_UNSAFE_COPY = "unsafe_weekly_copy";
export const WEEKLY_COPY_REASONS = [
	"hidden_character",
	"markup",
	"link",
	"subject",
	"unsupported_sentence",
	"ambiguous_sentence",
	"repeated_sentence",
	"missing_request",
	"no_fact",
	"shape",
] as const;
export type WeeklyCopyReason = (typeof WEEKLY_COPY_REASONS)[number];
