import { z } from "zod";
import { PARTNERS } from "./directory.ts";
import {
	type Action,
	type CommandReceipt,
	commands,
	contexts,
	type Evidence,
	type EvidenceId,
	type Fact,
	type Named,
	plainRefusals,
	precisions,
	type RelationshipRefusal,
	recordEvidenceKinds,
	type Subject,
	services,
	trusts,
	type View,
	views,
} from "./relationships-core-wire.ts";

export * from "./relationships-core-wire.ts";

export const bookModes = {
	team: ["seats", "coverage"],
	intro: ["targets"],
	ref: ["sources"],
} as const satisfies Readonly<Record<View, readonly string[]>>;

export const recordId = z.guid();
export const day = z.iso.date();
export const partner = z.enum(PARTNERS);
export const version = z.string().regex(/^[0-9a-f]{64}$/);
export const named = z.object({
	id: recordId,
	name: z.string(),
}) satisfies z.ZodType<Named>;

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
]) satisfies z.ZodType<Subject>;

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
]) satisfies z.ZodType<EvidenceId>;

export function parseEvidenceId(value: string): EvidenceRef | null {
	const [kind, id, service, ...rest] = value.split(":");
	if (rest.length) return null;
	return (
		evidenceRef.safeParse(
			service === undefined ? { kind, id } : { kind, deal_id: id, service },
		).data ?? null
	);
}

const trust = z.enum(trusts);
const precision = z.enum(precisions);
export const fact = z.object({
	id: evidenceId,
	text: z.string(),
	on: day.nullable(),
	precision,
	trust,
	partner: partner.nullable(),
}) satisfies z.ZodType<Fact>;

const action = z.object({
	command: z.enum(commands),
	label: z.string(),
	blocked: z.string().nullable(),
}) satisfies z.ZodType<Action>;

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
}) satisfies z.ZodType<Evidence>;

export const commandBase = { idempotency_key: z.uuid(), version };
export const commandReceipt = z.object({
	version,
	replayed: z.literal(true).optional(),
}) satisfies z.ZodType<CommandReceipt>;

const hint = z.string().optional();
export const refusal = z.discriminatedUnion("error", [
	z.object({
		error: z.enum(plainRefusals),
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
	z.object({
		error: z.literal("ask_already_open"),
		ask_id: recordId,
		hint,
	}),
	z.object({
		error: z.literal("open_step_exists"),
		next_step_id: recordId,
		hint,
	}),
]) satisfies z.ZodType<RelationshipRefusal>;
