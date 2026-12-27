import type { Partner } from "./directory.ts";
import type { Fact, Named, Service } from "./relationships-core-wire.ts";
import type { Origin, OriginCounts } from "./relationships-origin-wire.ts";
import type { SeatRow } from "./relationships-team-wire.ts";

export type CoverageBookQuery = {
	view: "team";
	mode: "coverage";
	/** A person, firm or deal name. */
	q?: string | undefined;
	kind?: Service | undefined;
	owner?: Partner | undefined;
	exclude_people?: string[] | undefined;
	exclude_firms?: string[] | undefined;
	cursor?: string | undefined;
};

export type CoverageFirmRow = {
	firm: Named;
	/** Seats with an eligible name at this firm. */
	seats_dependent: number;
	/** Of those, the seats with no eligible name anywhere else. */
	seats_lost_if_excluded: number;
	deals_dependent?: number | undefined;
	deals_lost_if_excluded?: number | undefined;
};
export const coverageStatuses = ["lost", "already_empty"] as const;
/** What leaving these people and firms out does to every open seat. Nothing is saved. */
export type CoverageImpact = {
	/** Seats that had an eligible name and now have none. */
	lost: number;
	/** Seats that had none to begin with. They never count as lost. */
	already_empty: number;
	/** One entry for each seat counted above, lost ones first. */
	deals: (Pick<
		SeatRow,
		"deal" | "service" | "client" | "market" | "imported_place" | "due_on"
	> & {
		status: (typeof coverageStatuses)[number];
	})[];
};
export type CoverageBook = {
	view: "team";
	mode: "coverage";
	firms: CoverageFirmRow[];
	impact: CoverageImpact;
	/** Every matching firm, not only this page. */
	total: number;
	next_cursor: string | null;
};

export type OriginReviewItem = Pick<Origin, "deal" | "client"> & {
	/** `origin.version` is what `deal-origin` sends back. */
	origin: Origin;
	facts: Fact[];
};
/** The counts cover every deal. An `unknown` answer counts as answered, never as resolved. */
export type OriginReviewPage = Pick<
	OriginCounts,
	"total" | "answered" | "resolved"
> & {
	mode: "origins";
	/** Null when nothing is left to review. */
	item: OriginReviewItem | null;
	/** Every unanswered deal, including this one. */
	remaining: number;
	/** Skips this deal without answering it. It returns when the review starts again. */
	next_cursor: string | null;
};
