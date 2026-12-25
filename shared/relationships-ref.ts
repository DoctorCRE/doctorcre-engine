import { z } from "zod";
import {
	commandBase,
	contexts,
	day,
	fact,
	named,
	partner,
	recordId,
	version,
} from "./relationships-core.ts";
import { recordBody } from "./relationships-record.ts";
import {
	type Brief,
	type BriefLine,
	briefKinds,
	type LineageNode,
	milestones,
	type OffSystemCommand,
	type OutcomeAnswer,
	type OutcomeCommand,
	type RefBody,
	type RefBook,
	type RefBookQuery,
	replyKinds,
	type SavedOutcome,
	type SourceCounts,
	type SourceRow,
	type StripMonth,
	stripLength,
	stripMarks,
} from "./relationships-ref-wire.ts";

export * from "./relationships-ref-wire.ts";

const [, vendorRecord] = recordBody.options;
const count = z.int().nonnegative();
const sourceKind = z.enum(contexts).exclude(["deal"]);
const distinct = (values: readonly unknown[]) =>
	new Set(values).size === values.length;

const sourceCounts = z.object({
	offered: count,
	chosen: count,
	referred: count,
	to_confirm: count,
}) satisfies z.ZodType<SourceCounts>;

export const refBookQuery = z.strictObject({
	view: z.literal("ref"),
	mode: z.literal("sources"),
	q: z.string().trim().min(1).optional(),
	kind: sourceKind.optional(),
	owner: partner.optional(),
	cursor: z.string().min(1).optional(),
	include_contacts: z.literal("1").optional(),
}) satisfies z.ZodType<RefBookQuery>;

const sourceRow = z.object({
	party: named,
	kind: sourceKind,
	owner: partner.nullable(),
	level: z.int().nullable(),
	off_system: z.boolean(),
	counts: sourceCounts,
	last_referral_on: day.nullable(),
	last_contact_on: day.nullable(),
	sentence: z.string(),
}) satisfies z.ZodType<SourceRow>;
export const refBook = z.object({
	view: z.literal("ref"),
	mode: z.literal("sources"),
	groups: z.array(
		z.object({ kind: sourceKind, count, rows: z.array(sourceRow) }),
	),
	total: count,
	next_cursor: z.string().nullable(),
}) satisfies z.ZodType<RefBook>;

const stripMonth = z.object({
	month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
	marks: z
		.array(z.enum(stripMarks))
		.refine(distinct, "Mark each kind once a month."),
	summary: z.string(),
}) satisfies z.ZodType<StripMonth>;

const lineageNode: z.ZodType<LineageNode> = z.object({
	party: named,
	repeated: z.boolean(),
	deals: z.array(named.extend({ client: named.nullable() })),
	get children() {
		return z.array(lineageNode);
	},
});

const thanked = {
	kind: z.literal("thanked"),
	deal_id: recordId,
	milestone: z.enum(milestones),
};
const replied = { kind: z.enum(replyKinds), about_party_id: recordId };
const outcomeAnswer = z.discriminatedUnion("kind", [
	z.object(thanked),
	z.object(replied),
]) satisfies z.ZodType<OutcomeAnswer>;

const briefLine = z.object({
	kind: z.enum(briefKinds),
	text: z.string(),
	fact,
	chips: z.array(z.object({ label: z.string(), outcome: outcomeAnswer })),
}) satisfies z.ZodType<BriefLine>;
const brief = z.object({
	lines: z
		.array(briefLine)
		.max(3)
		.refine(
			(lines) => distinct(lines.map(({ kind }) => kind)),
			"Say one line of each kind.",
		),
	off_system: z.boolean(),
}) satisfies z.ZodType<Brief>;

const saved = {
	id: recordId,
	happened_on: day,
	partner: partner.nullable(),
};
const savedOutcome = z.discriminatedUnion("kind", [
	z.object({
		...saved,
		kind: z.literal("thanked"),
		deal: named,
		milestone: z.enum(milestones),
	}),
	z.object({ ...saved, kind: z.enum(replyKinds), about: named }),
]) satisfies z.ZodType<SavedOutcome>;

export const refBody = z.object({
	source: named.extend({
		firms: z.array(named),
		owner: partner.nullable(),
		level: z.int().nullable(),
		off_system: z.boolean(),
		counts: sourceCounts,
	}),
	strip: z.array(stripMonth).length(stripLength),
	lineage: z.object({ root: lineageNode, credited_deals: count }),
	contact: vendorRecord.shape.contact,
	brief,
	outcomes: z.array(savedOutcome),
	outcome_version: version,
	off_system_version: version.nullable(),
}) satisfies z.ZodType<RefBody>;

const outcome = { ...commandBase, party_id: recordId, happened_on: day };
export const outcomeCommand = z.discriminatedUnion("kind", [
	z.strictObject({ ...outcome, ...thanked }),
	z
		.strictObject({ ...outcome, ...replied })
		.refine(
			({ party_id, about_party_id }) =>
				party_id.toLowerCase() !== about_party_id.toLowerCase(),
			"A reply is about someone else.",
		),
]) satisfies z.ZodType<OutcomeCommand>;

export const offSystemCommand = z.strictObject({
	...commandBase,
	party_id: recordId,
	off_system: z.boolean(),
}) satisfies z.ZodType<OffSystemCommand>;
