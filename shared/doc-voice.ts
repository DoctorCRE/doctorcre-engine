import { z } from "zod";

const id = z.guid().lowercase();
const audience = z.enum(["client", "vendor", "lead", "internal", "other"]);
const purpose = z.enum(["first", "reply", "follow_up", "correction"]);
const text = (limit: number) =>
	z
		.string()
		.regex(/\S/)
		.refine(
			(value) =>
				value.isWellFormed() &&
				!value.includes("\0") &&
				[...value].length <= limit,
		);
const sample = text(1200);
const example = z.strictObject({ audience, purpose, sample });
const sharedExample = example.extend({ kind: z.literal("example") });
const profile = z.strictObject({ kind: z.literal("profile"), sample });
const house = z.discriminatedUnion("kind", [sharedExample, profile]);

export const voice = z.strictObject({
	curator: z.boolean(),
	personal: z.array(example.extend({ id, activity_id: id })),
	house: z.array(
		z.discriminatedUnion("kind", [
			sharedExample.extend({ id }),
			profile.extend({ id }),
		]),
	),
});

export const voiceChange = z.discriminatedUnion("action", [
	example.extend({
		action: z.literal("select"),
		idempotency_key: id,
		activity_id: id,
		sent_by_me: z.literal(true),
	}),
	z.strictObject({
		action: z.literal("approve"),
		idempotency_key: id,
		reviewed: house,
	}),
	z.strictObject({
		action: z.literal("withdraw"),
		idempotency_key: id,
		scope: z.enum(["personal", "house"]),
		id,
	}),
]);

export const voiceQuery = z.strictObject({ query: text(120) });
export const voiceSource = z.strictObject({ activity_id: id });
export const voiceCandidates = z.strictObject({
	items: z
		.array(
			voiceSource.extend({
				subject: z.string(),
				happened_at: z.iso.datetime(),
			}),
		)
		.max(15),
});
export const voicePreview = z.strictObject({ authored: z.string().nullable() });
export const voiceReceipt = z.strictObject({ id });

/** @public */
export type Id = z.infer<typeof id>;
/** @public */
export type Audience = z.infer<typeof audience>;
/** @public */
export type Purpose = z.infer<typeof purpose>;
/** @public */
export type Example = z.infer<typeof example>;
/** @public */
export type House = z.infer<typeof house>;
/** @public */
export type Voice = z.infer<typeof voice>;
export type VoiceChange = z.infer<typeof voiceChange>;
