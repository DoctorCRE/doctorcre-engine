import { z } from "zod";
import { PARTNERS } from "./directory.ts";

export const views = ["team", "intro", "ref"] as const;
export type View = (typeof views)[number];
export const contexts = ["client", "vendor", "lead", "deal"] as const;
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
	deal: "team",
};
export const bookModes = {
	team: ["seats", "coverage"],
	intro: ["targets"],
	ref: ["sources"],
} as const satisfies Readonly<Record<View, readonly string[]>>;

export const recordId = z.guid();
export const day = z.iso.date();
export const partner = z.enum(PARTNERS);
export const version = z.string().regex(/^[0-9a-f]{64}$/);
export const named = z.object({ id: recordId, name: z.string() });
/** @public */
export type Named = z.infer<typeof named>;

export const subject = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("party"),
		id: recordId,
		context: z.enum(contexts).exclude(["deal"]),
	}),
	z.strictObject({
		kind: z.literal("deal"),
		id: recordId,
		service: z.enum(services).optional(),
	}),
]);
export type Subject = z.infer<typeof subject>;

const recordEvidenceKinds = [
	"origin",
	"offer",
	"contact",
	"link",
	"introduction",
	"ask",
	"permission",
	"outcome",
] as const;
const evidenceRef = z.union([
	z.strictObject({ kind: z.enum(recordEvidenceKinds), id: recordId }),
	z.strictObject({
		kind: z.literal("seat"),
		deal_id: recordId,
		service: z.enum(services),
	}),
]);
export type EvidenceRef = z.infer<typeof evidenceRef>;
export const evidenceId = z.union([
	z.templateLiteral([z.enum(recordEvidenceKinds), ":", recordId]),
	z.templateLiteral(["seat:", recordId, ":", z.enum(services)]),
]);
export type EvidenceId = z.infer<typeof evidenceId>;

/** `origin:<deal>`, `contact:<activity>`, `seat:<deal>:<service>`; every other kind names its own row. */
export function parseEvidenceId(value: string): EvidenceRef | null {
	const [kind, id, service, ...rest] = value.split(":");
	if (rest.length) return null;
	return (
		evidenceRef.safeParse(
			service === undefined ? { kind, id } : { kind, deal_id: id, service },
		).data ?? null
	);
}

/** People and firms left out of this comparison. They live in navigation state, never on a record. */
export type Exclusions = { people: string[]; firms: string[] };

const trust = z.enum(["observed", "recorded", "offered", "suggested"]);
const precision = z.enum(["day", "unknown"]);
/** A suggested fact never enters routes, order, coverage, counts or draft wording. */
export const fact = z.object({
	id: evidenceId,
	text: z.string(),
	on: day.nullable(),
	precision,
	trust,
	partner: partner.nullable(),
});
/** @public */
export type Fact = z.infer<typeof fact>;

const commands = [
	"seat-answer",
	"seat-offer",
	"seat-choice",
	"deal-origin",
] as const;
export type Command = (typeof commands)[number];
const action = z.object({
	command: z.enum(commands),
	label: z.string(),
	/** Why the action is off, in the partner's words. */
	blocked: z.string().nullable(),
});
/** @public */
export type Action = z.infer<typeof action>;

const decisionFields = z.object({
	view: z.enum(views),
	subject,
	headline: z.string(),
	reason: z.string(),
	limit: z.string().nullable(),
	facts: z.array(fact),
	actions: z.array(action),
	version,
});
export type Decision<Body> = z.infer<typeof decisionFields> & { body: Body };
export const decisionOf = <Body extends z.ZodType>(body: Body) =>
	decisionFields.extend({ body });

export const evidence = z.object({
	id: evidenceId,
	sentence: z.string(),
	on: day.nullable(),
	precision,
	trust,
	partner: partner.nullable(),
	provenance: z.string(),
	disagreement: z.string().nullable(),
	corrections: z.array(action),
});
export type Evidence = z.infer<typeof evidence>;

/** What every command names besides its own subject. */
export const commandBase = { idempotency_key: z.uuid(), version };
/** `version` is the subject's after the save, so the next command can follow without a read. */
export const commandReceipt = z.object({
	version,
	replayed: z.literal(true).optional(),
});
export type CommandReceipt = z.infer<typeof commandReceipt>;

const hint = z.string().optional();
export const refusal = z.discriminatedUnion("error", [
	z.object({
		error: z.enum([
			"invalid_field_value",
			"context_mismatch",
			"not_found",
			"view_unavailable",
			"read_only_session",
			"names_already_offered",
			"returning_needs_earlier_deal",
			"invalid_introduction_citation",
		]),
		hint,
	}),
	z.object({
		error: z.literal("version_conflict"),
		current_version: version,
		hint,
	}),
	z.object({
		error: z.literal("provider_ineligible"),
		party_id: recordId,
		hint,
	}),
]);
export type RelationshipRefusal = z.infer<typeof refusal>;
export type RefusalCode = RelationshipRefusal["error"];
