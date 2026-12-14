/** A filed deal document the comparison read. */
export type BuildoutFile = { id: string; name: string };

/** Money is whole cents so sums and allowance math stay exact. */
export type Allowance =
	| {
			unit: "per_sf";
			per_sf_cents: number;
			area_sf: number | null;
			area_basis: string | null;
			total_cents: number | null;
			source: string;
	  }
	| { unit: "lump_sum"; total_cents: number; source: string };

/** How one bid answers one trade. Open means another bid names the trade and this one leaves it unpriced. */
export type TradeAnswer =
	| { state: "priced"; cents: number }
	| { state: "included" }
	| { state: "excluded" }
	| { state: "open" };

export type Responsibility = "landlord" | "tenant" | "unassigned";

type Overage =
	| { state: "within"; remaining_cents: number; complete: boolean }
	| { state: "over"; cents: number; at_least: boolean }
	| { state: "unknown"; missing: "allowance" | "price" };

export type Bid = {
	file: BuildoutFile;
	contractor: string | null;
	readable: boolean;
	total_cents: number | null;
	answers: Record<string, TradeAnswer>;
	open_trades: string[];
	exclusions: string[];
	overage: Overage;
};

export type ChangeOrder = { file: BuildoutFile; cents: number | null };

export type DatedEvidence = { on: string; source: string };

/** Delivery-based timing stays relative until a filed record evidences delivery. */
export type Timing =
	| { basis: "fixed"; on: string; source: string }
	| { basis: "after_delivery"; days: number; source: string }
	| {
			basis: "delivered";
			days: number;
			on: string;
			source: string;
			delivery: DatedEvidence;
	  }
	| { basis: "unknown" };

export type Occupancy =
	| ({ state: "evidenced" } & DatedEvidence)
	| { state: "planned"; on: string }
	| { state: "unknown" };

export type ProofItem = {
	need: "paid_invoices" | "lien_waivers" | "certificate_of_occupancy";
	files: BuildoutFile[];
};

export type BuildoutFlag =
	| { kind: "unpriced_trades"; bid: string; trades: string[] }
	| { kind: "over_allowance"; bid: string; cents: number; at_least: boolean }
	| { kind: "tenant_work"; trades: string[] }
	| { kind: "unassigned_work"; trades: string[] }
	| { kind: "allowance_mismatch"; lease: string; offer: string }
	| { kind: "area_missing" }
	| { kind: "rent_waits_on_delivery"; days: number }
	| { kind: "rent_before_occupancy"; days: number };

export type BuildoutDraft = {
	kind: "missing_bid" | "estoppel";
	to: string;
	emails: string[];
	subject: string;
	body: string;
};

export type DealBuildout = {
	allowance: Allowance | null;
	offer_allowance: Allowance | null;
	trades: { trade: string; responsibility: Responsibility }[];
	bids: Bid[];
	change_orders: ChangeOrder[];
	proof: ProofItem[];
	delivery: DatedEvidence | null;
	rent_start: Timing;
	commencement: Timing;
	occupancy: Occupancy;
	estoppels: BuildoutFile[];
	flags: BuildoutFlag[];
	drafts: BuildoutDraft[];
};

export const dollars = (cents: number) =>
	`$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
