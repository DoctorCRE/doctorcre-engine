export type ParkingReason = "client_paused" | "prospect_never_active" | "other";

type Party = { party_id: string; name: string };

export type SignedComp = {
	basis: "executed_lease" | "accepted_offer";
	terms_id: string;
	property: { id: string; name: string | null; address: string };
	town: string | null;
	agents: Party[];
	signed_on: string;
	rent_per_sf_yr: string | null;
	nnn_per_sf_yr: string | null;
	ti_per_sf: string | null;
	free_rent_months: string | null;
	term_months: number | null;
	escalation_pct: string | null;
	document_ids: string[];
};

export type VendorHistoryEntry = Party & {
	role: string;
	evidence: { activity_id: string; happened_on: string }[];
};

export type ReasonPrompt = { field: "loss_reason" | "parking_note" };
export type RevisitTrigger = { on: string; ask: string };

export type DealOutcomeLearning = {
	deal_id: string;
	phase: string | null;
	reason_prompt: ReasonPrompt | null;
	comps: SignedComp[];
	vendor_history: VendorHistoryEntry[];
	revisit: RevisitTrigger | null;
	lesson_sources: { deal_id: string }[];
} & (
	| { state: "won" | "open" }
	| { state: "lost"; reason: string | null }
	| { state: "parked"; parked_on: string; parking_reason: ParkingReason }
);

export type OutcomeLessonRequest = {
	idempotency_key: string;
	title: string;
	notes: string;
	visibility: "private" | "shared";
};

export type OutcomeLessonReceipt = {
	item_id: string;
	version: number;
	status: "draft";
	visibility: OutcomeLessonRequest["visibility"];
};

const revisitAfter: Record<ParkingReason, { days: number; ask: string }> = {
	client_paused: {
		days: 90,
		ask: "Ask the client whether the pause has ended",
	},
	prospect_never_active: {
		days: 180,
		ask: "Check whether the prospect is ready to start",
	},
	other: { days: 60, ask: "Check whether the reason for parking still holds" },
};

export function revisitTrigger(
	parking_reason: ParkingReason,
	parked_on: string,
): RevisitTrigger {
	const { days, ask } = revisitAfter[parking_reason];
	const on = new Date(`${parked_on}T00:00:00Z`);
	on.setUTCDate(on.getUTCDate() + days);
	return { on: on.toISOString().slice(0, 10), ask };
}

// "Other" with no note says nothing about why the deal stopped.
export function reasonPrompt(
	outcome:
		| { state: "lost"; reason: string | null }
		| { state: "parked"; parking_reason: ParkingReason; note: string | null },
): ReasonPrompt | null {
	if (outcome.state === "lost")
		return outcome.reason === null ? { field: "loss_reason" } : null;
	return outcome.parking_reason === "other" && outcome.note === null
		? { field: "parking_note" }
		: null;
}
