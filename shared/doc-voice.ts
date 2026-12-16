import { z } from "zod";
import {
	isVoiceText,
	type Voice,
	type VoiceChange,
	voiceAudiences,
	voicePurposes,
	voiceQueryLimit,
	voiceSampleLimit,
} from "./doc-voice-wire.ts";

export type { Voice, VoiceChange } from "./doc-voice-wire.ts";

const id = z.guid().lowercase();
const audience = z.enum(voiceAudiences);
const purpose = z.enum(voicePurposes);
const text = (limit: number) =>
	z.string().refine((value) => isVoiceText(value, limit));
const sample = text(voiceSampleLimit);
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
}) satisfies z.ZodType<Voice>;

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
]) satisfies z.ZodType<VoiceChange>;

export const voiceQuery = z.strictObject({ query: text(voiceQueryLimit) });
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
