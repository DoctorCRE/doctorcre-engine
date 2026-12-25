import type { Partner } from "./directory.ts";
import type { EvidenceId, Named, Service } from "./relationships-core-wire.ts";
import type { AskBasis } from "./relationships-intro-wire.ts";
import type { Origin, OriginCounts } from "./relationships-origin-wire.ts";
import type { SeatRow, TeamBody } from "./relationships-team-wire.ts";

export const contactKinds = ["email", "call", "meeting"] as const;
export const contactDirections = ["from_us", "from_them", "together"] as const;
/** The last contact either partner had, from both mailboxes. */
export type ContactEvidence = {
	id: EvidenceId;
	kind: (typeof contactKinds)[number];
	on: string;
	direction: (typeof contactDirections)[number];
	partner: Partner;
	/** Every contact with either partner, including this one. */
	count: number;
};

/** The best way in to a lead, as one line. */
export type LeadRouteSummary = {
	sentence: string;
	/** The strongest reason to hesitate. */
	limit: string | null;
	/** Both null when a partner already talks with them. */
	connector: Named | null;
	basis: Exclude<AskBasis, "roster"> | null;
	/** Who asks, or who already talks with them. */
	partner: Partner;
	/** Every supported route, including this one. */
	routes: number;
};

type Contact = { contact: ContactEvidence | null };
export type RecordBody =
	| (Contact & {
			context: "client";
			how_found: string | null;
			referred_by: Named | null;
			/** The one deal whose origin to ask about. */
			origin: Origin | null;
			/** The next open need. */
			seat: SeatRow | null;
			earlier_choices: { service: Service; provider: Named; deal: Named }[];
	  })
	| (Contact & {
			context: "vendor";
			level: number | null;
			owner: Partner | null;
			credit: Pick<OriginCounts, "credited" | "to_confirm">;
	  })
	| (Contact & {
			context: "lead";
			holder: Partner | null;
			/** Null when nobody has a way in, so the question is who advises them. */
			route: LeadRouteSummary | null;
	  })
	| ({ context: "deal"; origin: Origin } & Pick<
			TeamBody,
			"seat" | "seats" | "roster"
	  >);
