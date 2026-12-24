import type { CommandBase, Fact, Named } from "./relationships-core-wire.ts";

export const originKinds = [
	"referred",
	"returning",
	"direct",
	"unknown",
	"disputed",
	"unanswered",
] as const;
export type OriginKind = (typeof originKinds)[number];

export type Origin = {
	deal: Named;
	client: Named | null;
	/** `unanswered` also when the saved answer was for a former client. */
	kind: OriginKind;
	source: Named | null;
	introduction_id: string | null;
	/** Evidence to confirm. It earns no credit until a partner answers. */
	suggestions: { source: Named; introduction_id: string | null; fact: Fact }[];
	/** Whether `returning` can be answered. */
	has_earlier_deal: boolean;
	/** What `deal-origin` sends back, on any record that shows this origin. */
	version: string;
};

/** Totals over every deal. `credited` and `to_confirm` belong to the one source asked about. */
export type OriginCounts = {
	total: number;
	answered: number;
	resolved: number;
	credited: number;
	to_confirm: number;
};

export type DealOriginCommand = CommandBase & { deal_id: string } & (
		| {
				kind: "referred";
				source_party_id: string;
				introduction_id?: string | undefined;
		  }
		| { kind: Exclude<OriginKind, "referred"> }
	);
