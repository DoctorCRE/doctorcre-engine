export const rfpLoiKinds = ["rfp", "loi"] as const;
export type RfpLoiKind = (typeof rfpLoiKinds)[number];

export const rfpLoiEconomics = {
	rent_per_sf_yr: "Base rent per SF per year",
	nnn_per_sf_yr: "NNN per SF per year",
	term_months: "Term in months",
	ti_per_sf: "TI allowance per SF",
	free_rent_months: "Free rent months",
	escalation_pct: "Escalation percent",
	commencement_on: "Commencement",
	commencement_days_after_delivery: "Days from delivery to commencement",
} as const;

export type RfpLoiEconomics = Partial<
	Record<keyof typeof rfpLoiEconomics, string>
>;
export type RfpLoiConstruction = "existing" | "new_construction";
export type RfpLoiReview = "partner" | "counsel" | "construction";

export type RfpLoiTarget = {
	property_id: string;
	property_address: string;
	counterparty_id: string;
	counterparty_name: string;
	offers: { id: string; round: number }[];
};

export type RfpLoiSelection = Pick<
	RfpLoiTarget,
	"property_id" | "counterparty_id"
> & { kind: RfpLoiKind; offer_id?: string | undefined };

export const rfpLoiBlockerCodes = [
	"missing_slot",
	"missing_clause",
	"missing_rule",
	"missing_template",
	"representation_unconfirmed",
	"recipient_on_hold",
] as const;

export type RfpLoiBlocker = {
	code: (typeof rfpLoiBlockerCodes)[number];
	label: string;
};

export type RfpLoiSource = {
	item_id: string;
	version: number;
	title: string;
	concept: string | null;
	text: string;
};

type RfpLoiEmail = { subject: string; body: string };

export type RfpLoiPreview = {
	kind: RfpLoiKind;
	fingerprint: string;
	branch: string | null;
	construction: RfpLoiConstruction | null;
	representation_role: string | null;
	client_entity: { id: string; name: string } | null;
	property_address: string;
	counterparty_name: string;
	recipient: { name: string; email: string } | null;
	economics: RfpLoiEconomics;
	expiry: string | null;
	attachments: string[];
	offer_documents: { id: string; name: string }[];
	clauses: RfpLoiSource[];
	rules: Omit<RfpLoiSource, "text">[];
	reviews: RfpLoiReview[];
	blockers: RfpLoiBlocker[];
	email: RfpLoiEmail | null;
};

export function rfpLoiReviewComplete(
	reviews: readonly RfpLoiReview[],
	review: { partner: boolean; professional: boolean },
) {
	return (
		review.partner &&
		(!reviews.some((kind) => kind !== "partner") || review.professional)
	);
}
