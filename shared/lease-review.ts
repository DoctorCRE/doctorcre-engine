export const leaseDocumentKinds = [
	"lease",
	"amendment",
	"commencement_letter",
	"estoppel",
	"loi",
	"other",
] as const;

export function versionsExistingLease(kind: string) {
	return kind === "amendment" || kind === "commencement_letter";
}

export const savedLeaseTerms = [
	"executed_on",
	"commencement_on",
	"expiration_on",
	"rent_starts_on",
	"rent_days_after_delivery",
	"term_months",
	"rent_per_sf_yr",
	"nnn_per_sf_yr",
] as const;

type SavedLeaseTerm = (typeof savedLeaseTerms)[number];
export type LeaseValues = {
	terms: Record<SavedLeaseTerm, string | null>;
	options: {
		number: number;
		kind: string | null;
		notice_on: string | null;
		terms: string | null;
	}[];
};

const leaseCriticalDates = [
	["lease_commencement", "commencement_on"],
	["rent_start", "rent_starts_on"],
	["lease_end", "expiration_on"],
] as const;

export function leaseCalendarChanges(
	before: LeaseValues | null,
	after: LeaseValues,
) {
	const changes = leaseCriticalDates.map(([kind, field]) => ({
		kind,
		number: null,
		before: before?.terms[field] || null,
		after: after.terms[field] || null,
	}));
	const beforeOptions = new Map(
		before?.options.map(({ number, notice_on }) => [number, notice_on]),
	);
	const afterOptions = new Map(
		after.options.map(({ number, notice_on }) => [number, notice_on]),
	);
	const numbers = [
		...new Set([...beforeOptions.keys(), ...afterOptions.keys()]),
	].sort((a, b) => a - b);
	return [
		...changes,
		...numbers.map((number) => ({
			kind: "option_notice" as const,
			number,
			before: beforeOptions.get(number) || null,
			after: afterOptions.get(number) || null,
		})),
	].filter(({ before, after }) => before !== null || after !== null);
}

export const LEASE_DATE_PROPOSALS_VERSION = "lease-date-proposals.v1";
export const leaseExtractionStatuses = [
	"produced",
	"no_text",
	"unavailable",
	"pending",
] as const;

export type LeaseDateProposal = {
	deal_id: string;
	deal_name: string;
	client_party_id: string;
	client_name: string;
	document_id: string;
	document_name: string;
	document_kind: string;
	extraction_status: (typeof leaseExtractionStatuses)[number];
	read_dates: Pick<
		LeaseValues["terms"],
		"executed_on" | "commencement_on" | "expiration_on"
	>;
	review_href: `/deals?deal=${string}`;
};
export type LeaseDateProposalsRead = {
	schema_version: typeof LEASE_DATE_PROPOSALS_VERSION;
	items: LeaseDateProposal[];
};
