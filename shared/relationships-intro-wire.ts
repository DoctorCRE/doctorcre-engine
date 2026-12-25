import type { Partner } from "./directory.ts";
import type {
	CommandBase,
	CommandReceipt,
	Fact,
	Named,
	PartySubject,
} from "./relationships-core-wire.ts";

/**
 * What an ask rests on. An offer is askable through day 90, then it is a recheck.
 * A shared deal roster permits only the question of whether they know each other.
 */
export const askBases = ["offer", "recheck", "acquaintance", "roster"] as const;
export type AskBasis = (typeof askBases)[number];
/** What a partner can record. The step ending anywhere else closes the ask as `step_closed`. */
export const askAnswers = [
	"will_introduce",
	"use_my_name",
	"not_now",
	"doesnt_know",
] as const;
export const askResponses = [...askAnswers, "step_closed"] as const;
/** @public */
export type AskResponse = (typeof askResponses)[number];
export const permissionChannels = [
	"call",
	"text",
	"email",
	"in_person",
] as const;
/** @public */
export type PermissionChannel = (typeof permissionChannels)[number];
export const permissionEnds = ["used", "revoked"] as const;
/** @public */
export type PermissionEndAs = (typeof permissionEnds)[number];

/** Every distinct connector after exclusions, before the first three are shown. A direct conversation depends on no firm. */
export type FirmSummary = {
	people: number;
	known_firms: number;
	uncertain: number;
};

export const introStates = ["way_in", "someone_to_ask", "none"] as const;
/** @public */
export type IntroState = (typeof introStates)[number];
/** @public */
export type TargetKind = PartySubject["context"];
export type IntroBookQuery = {
	view: "intro";
	mode: "targets";
	/** A person or firm name. */
	q?: string | undefined;
	kind?: TargetKind | undefined;
	owner?: Partner | undefined;
	cursor?: string | undefined;
};
export type IntroBookRow = {
	target: Named;
	kind: TargetKind;
	owner: Partner | null;
	state: IntroState;
	/** The best way in, or who to ask, as one sentence. */
	sentence: string;
	firms: FirmSummary;
};
export type IntroBook = {
	view: "intro";
	mode: "targets";
	/** `count` and `total` cover every matching target, not only this page. */
	groups: { state: IntroState; count: number; rows: IntroBookRow[] }[];
	total: number;
	next_cursor: string | null;
};

/** A connector has one open ask at a time, across both partners and every target. */
export type ActiveAsk = {
	id: string;
	connector: Named;
	target: Named;
	basis: AskBasis;
	requested_by: Partner;
	assigned_to: Partner;
	asked_on: string;
	next_step_id: string;
	/** Whether the viewer is the one to record the answer. */
	can_answer: boolean;
	/** What `ask-response` sends back. */
	version: string;
};

export type ActivePermission = {
	id: string;
	connector: Named;
	target: Named;
	granted_to: Partner;
	channel: PermissionChannel;
	granted_on: string;
	/** The first day the name can no longer be used. */
	expires_on: string;
	/** Whether the viewer was given the name. Nobody else can record its use. */
	can_end: boolean;
	/** What `name-permission-end` sends back. */
	version: string;
};

/** What `ask` sends for one connector, beside the two parties. */
export type Handoff = {
	assigned_to: { user_id: string; partner: Partner };
	basis: AskBasis;
	party_link_id: string | null;
	label: string;
	/** Why nobody can be asked now, in the partner's words. */
	blocked: string | null;
	version: string;
};

/** One person who may know the target. */
export type Connector = {
	connector: Named;
	/** Every current firm: none is unknown, one is known, more is uncertain. */
	firms: Named[];
	facts: Fact[];
	/** The strongest reason to hesitate. */
	limit: string | null;
	handoff: Handoff;
	/** Their open ask, which may be about another target. */
	open_ask: ActiveAsk | null;
	/** Their last answer about this target. */
	last_answer: {
		ask_id: string;
		response: AskResponse;
		on: string;
		partner: Partner;
	} | null;
};

export type RouteOption =
	| {
			kind: "direct";
			/** Who already talks with the target. */
			partner: Partner;
			facts: Fact[];
			limit: string | null;
			first_sentence: string;
	  }
	| (Connector & {
			kind: "connector";
			/** Who the offer was made to. Null when unknown, or when nobody offered. */
			offered_to: Partner | null;
			permission: ActivePermission | null;
			first_sentence: string;
	  });

export type IntroBody = {
	target: Named & { firms: Named[]; owner: Partner | null };
	firms: FirmSummary;
	/** A direct conversation first, then one connector each. */
	shown: RouteOption[];
	rest: RouteOption[];
	/** Named on a deal with the target. Never a route, and never in `firms`. */
	someone_to_ask: Connector[];
	/** Everything still open for this target, including with connectors left out or no longer a route. */
	open_asks: ActiveAsk[];
	permissions: ActivePermission[];
};

export type AskCommand = CommandBase & {
	connector_party_id: string;
	target_party_id: string;
	assigned_to_user_id: string;
	basis: AskBasis;
	party_link_id?: string | undefined;
};
export type AskReceipt = CommandReceipt & {
	ask_id: string;
	next_step_id: string;
};
export type AskResponseCommand = CommandBase &
	(
		| {
				response: "use_my_name";
				channel: PermissionChannel;
				/** Sooner than the 60 days a name can be used. */
				expires_on?: string | undefined;
		  }
		| { response: Exclude<(typeof askAnswers)[number], "use_my_name"> }
	);
export type AskResponseReceipt = CommandReceipt & {
	/** Set when they gave their name. */
	permission_id?: string | undefined;
};
export type NamePermissionEndCommand = CommandBase & { as: PermissionEndAs };
