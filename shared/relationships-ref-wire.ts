import type { Partner } from "./directory.ts";
import type {
	CommandBase,
	Fact,
	Named,
	PartySubject,
} from "./relationships-core-wire.ts";
import type { ContactEvidence } from "./relationships-record-wire.ts";

export type SourceKind = PartySubject["context"];
/** Separate counts over all recorded deals. They never add up to a balance. */
export type SourceCounts = {
	/** Seats this name was offered on, however many times. */
	offered: number;
	/** Offered seats where the client then chose this name. */
	chosen: number;
	/** Deals whose saved origin is this source. */
	referred: number;
	/** Unanswered deals with evidence that names this source. */
	to_confirm: number;
};

export type RefBookQuery = {
	view: "ref";
	mode: "sources";
	/** A person or firm name. */
	q?: string | undefined;
	kind?: SourceKind | undefined;
	owner?: Partner | undefined;
	cursor?: string | undefined;
	/** Lists contacts too. An App released before contacts refuses a book that names one, so each App asks. */
	include_contacts?: "1" | undefined;
};
export type SourceRow = {
	party: Named;
	kind: SourceKind;
	owner: Partner | null;
	/** Vendors only. */
	level: number | null;
	off_system: boolean;
	counts: SourceCounts;
	last_referral_on: string | null;
	last_contact_on: string | null;
	/** The last contact in words, or that they are off the system. */
	sentence: string;
};
export type RefBook = {
	view: "ref";
	mode: "sources";
	/** `count` and `total` cover every matching source, not only this page. A source with several roles is listed once. */
	groups: { kind: SourceKind; count: number; rows: SourceRow[] }[];
	total: number;
	next_cursor: string | null;
};

/** An offer mark also covers a choice. An outcome mark is a saved thank-you or reply. */
export const stripMarks = ["referral", "contact", "offer", "outcome"] as const;
export type StripMark = (typeof stripMarks)[number];
export const stripLength = 24;
export type StripMonth = {
	/** `YYYY-MM`, in Central time. */
	month: string;
	/** Each kind once, in the month it happened rather than the month it was saved. */
	marks: StripMark[];
	/** The month and its counts in words. */
	summary: string;
};

export type LineageNode = {
	party: Named;
	/** Already shown elsewhere in this lineage, so it links back and has no deals or children here. */
	repeated: boolean;
	/** Deals this party originated. */
	deals: (Named & { client: Named | null })[];
	children: LineageNode[];
};

export const milestones = ["opened", "closed"] as const;
export type Milestone = (typeof milestones)[number];
export const replyKinds = ["interested", "not_now"] as const;
type ReplyKind = (typeof replyKinds)[number];
/** What one after-call chip saves. */
export type OutcomeAnswer =
	| { kind: "thanked"; deal_id: string; milestone: Milestone }
	| { kind: ReplyKind; about_party_id: string };

export const briefKinds = ["thank", "reply", "check_in"] as const;
export type BriefLine = {
	kind: (typeof briefKinds)[number];
	text: string;
	/** What the line rests on. */
	fact: Fact;
	/** What a partner can record after the call. Empty when the line needs no answer. */
	chips: { label: string; outcome: OutcomeAnswer }[];
};
/** What to say before a call, with at most one line of each kind. */
export type Brief = {
	lines: BriefLine[];
	/** Replaces any wording about the last contact. */
	off_system: boolean;
};

export type SavedOutcome = {
	id: string;
	happened_on: string;
	/** Null when no partner saved it. */
	partner: Partner | null;
} & (
	| { kind: "thanked"; deal: Named; milestone: Milestone }
	| { kind: ReplyKind; about: Named }
);

export type RefBody = {
	source: Named & {
		firms: Named[];
		owner: Partner | null;
		level: number | null;
		off_system: boolean;
		counts: SourceCounts;
	};
	/** This Central month and the 23 before it, oldest first. */
	strip: StripMonth[];
	/** `credited_deals` counts each deal in the tree once. */
	lineage: { root: LineageNode; credited_deals: number };
	contact: ContactEvidence | null;
	brief: Brief;
	/** Newest first. */
	outcomes: SavedOutcome[];
	/** What `outcome` sends back. */
	outcome_version: string;
	/** What `off-system` sends back. Null when the source is not a vendor. */
	off_system_version: string | null;
};

export type OutcomeCommand = CommandBase & {
	party_id: string;
	happened_on: string;
} & OutcomeAnswer;
export type OffSystemCommand = CommandBase & {
	party_id: string;
	off_system: boolean;
};
