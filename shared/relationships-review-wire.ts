import type { Partner } from "./directory.ts";
import type { CommandBase, Fact, Named } from "./relationships-core-wire.ts";

export const reviewModes = ["claims", "origins"] as const;
export type ReviewQuery = {
	mode: (typeof reviewModes)[number];
	cursor?: string | undefined;
};

export const introductionMakers = ["vendor", "team", "client"] as const;
/** An introduction found in either partner's mail. Either partner can confirm or dismiss it. */
export type Claim = {
	id: string;
	activity_id: string;
	vendor: Named;
	introduced_party: Named;
	made_by: (typeof introductionMakers)[number];
	deal: Named | null;
	quote: string;
	on: string | null;
	/** Whose mailbox it was found in. */
	mailbox_partner: Partner;
	facts: Fact[];
	/** What `review` sends back. */
	version: string;
};

export type ReviewPage = {
	mode: "claims";
	/** Null when nothing is left to review. */
	item: Claim | null;
	/** Every claim waiting in both mailboxes, including this one. */
	remaining: number;
	/** Skips this claim without deciding it. */
	next_cursor: string | null;
};

export const reviewDecisions = ["confirm", "dismiss"] as const;
export type ReviewDecisionCommand = CommandBase & {
	decision: (typeof reviewDecisions)[number];
};
