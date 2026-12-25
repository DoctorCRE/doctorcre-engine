import type { Partner } from "./directory.ts";

export const views = ["team", "intro", "ref"] as const;
export type View = (typeof views)[number];
export const partyRoles = ["client", "vendor", "lead"] as const;
export type PartyRole = (typeof partyRoles)[number];
/** A contact is a person or firm that holds none of the party roles. */
export const contexts = [...partyRoles, "contact", "deal"] as const;
export type RelationshipContext = (typeof contexts)[number];
export const services = [
	"lender",
	"attorney",
	"contractor",
	"title",
	"inspector",
] as const;
export type Service = (typeof services)[number];

/** The view **Open full map** opens from each record. */
export const recordViews: Readonly<Record<RelationshipContext, View>> = {
	client: "team",
	vendor: "ref",
	lead: "intro",
	contact: "ref",
	deal: "team",
};

export type Named = { id: string; name: string };
export type PartySubject = {
	kind: "party";
	id: string;
	context: Exclude<RelationshipContext, "deal">;
};
/** The link to a party in one role. The App's `relationshipsHref` writes the same address. */
export const partyMapHref = (
	id: string,
	context: PartySubject["context"],
	view = recordViews[context],
) => `/relationships?node=party:${id}&view=${view}&context=${context}`;
export type Subject =
	| PartySubject
	| { kind: "deal"; id: string; service?: Service | undefined };

export const recordEvidenceKinds = [
	"origin",
	"offer",
	"contact",
	"link",
	"introduction",
	"ask",
	"permission",
	"outcome",
] as const;
type RecordEvidenceKind = (typeof recordEvidenceKinds)[number];
/** `origin:<deal>`, `contact:<activity>`, `seat:<deal>:<service>`; every other kind names its own row. */
export type EvidenceId =
	| `${RecordEvidenceKind}:${string}`
	| `seat:${string}:${Service}`;

/** People and firms left out of this comparison. They live in navigation state, never on a record. */
export type Exclusions = { people: string[]; firms: string[] };

export const trusts = ["observed", "recorded", "offered", "suggested"] as const;
export const precisions = ["day", "unknown"] as const;
type Dated = {
	id: EvidenceId;
	on: string | null;
	precision: (typeof precisions)[number];
	trust: (typeof trusts)[number];
	partner: Partner | null;
};
/** A suggested fact never enters routes, order, coverage, counts or draft wording. */
export type Fact = Dated & { text: string };

export const commands = [
	"seat-answer",
	"seat-offer",
	"seat-choice",
	"deal-origin",
	"ask",
	"ask-response",
	"name-permission-end",
	"review",
	"outcome",
	"off-system",
] as const;
export type Command = (typeof commands)[number];
export type Action = {
	command: Command;
	label: string;
	/** Why the action is off, in the partner's words. */
	blocked: string | null;
};

export type Decision<Body> = {
	view: View;
	subject: Subject;
	headline: string;
	reason: string;
	limit: string | null;
	facts: Fact[];
	actions: Action[];
	version: string;
	body: Body;
};

export type Evidence = Dated & {
	sentence: string;
	provenance: string;
	disagreement: string | null;
	corrections: Action[];
};

/** What every command names besides its own subject. */
export type CommandBase = { idempotency_key: string; version: string };
/** `version` is the subject's after the save, so the next command can follow without a read. */
export type CommandReceipt = { version: string; replayed?: true | undefined };

export const plainRefusals = [
	"invalid_field_value",
	"context_mismatch",
	"not_found",
	"view_unavailable",
	"read_only_session",
	"names_already_offered",
	"returning_needs_earlier_deal",
	"invalid_introduction_citation",
	"permission_ended",
] as const;
export type RelationshipRefusal = { hint?: string | undefined } & (
	| { error: (typeof plainRefusals)[number] }
	| { error: "version_conflict"; current_version: string }
	| { error: "provider_ineligible"; party_id: string }
	| { error: "ask_already_open"; ask_id: string }
	| { error: "open_step_exists"; next_step_id: string }
);
export type RefusalCode = RelationshipRefusal["error"];
