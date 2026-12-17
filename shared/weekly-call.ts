import { z } from "zod";
import {
	WEEKLY_INPUT_KINDS,
	type WeeklyExcerptDecision,
} from "./weekly-call-wire.ts";

export * from "./weekly-call-wire.ts";

const key = z.uuid();
const revision = z.int().positive();
const offset = z.int().nonnegative();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

// The drawing's limits: 2 GiB per media source and 2 MiB of text, as in SQL.
const mediaBytes = 2 * 1024 ** 3;
const textBytes = 2 * 1024 ** 2;

const sourceKind = z.enum(WEEKLY_INPUT_KINDS);

// What a claimed extraction may read: only its own sealed input.
export const weeklyCallSource = z
	.strictObject({
		call_id: z.uuid(),
		input_id: z.uuid(),
		source_kind: sourceKind,
		byte_count: z.int().positive(),
		sha256,
		expires_at: z.iso.datetime({ offset: true }),
	})
	.refine(
		({ source_kind, byte_count }) =>
			byte_count <= (source_kind === "text" ? textBytes : mediaBytes),
	);

const span = z.strictObject({
	start: offset,
	end: z.int().positive(),
	deal_id: z.uuid().nullable(),
});

// One bounded chunk of timed text with Doc's attribution suggestions as offsets only.
export const weeklySegment = z
	.strictObject({
		start_offset: offset,
		text: z
			.string()
			.min(1)
			.max(64 * 1024)
			.refine((value) => !value.includes("\0")),
		time: z
			.strictObject({ start_ms: offset, end_ms: z.int().positive() })
			.refine(({ start_ms, end_ms }) => start_ms < end_ms)
			.nullable(),
		spans: z.array(span).max(256),
	})
	.refine(({ start_offset, text, spans }) =>
		spans.every(
			({ start, end }, index) =>
				start >= (spans[index - 1]?.end ?? start_offset) &&
				start < end &&
				end <= start_offset + text.length,
		),
	);

// A finished extraction retires its work without a generic proposal, reply or ready email.
export const weeklyCallFinish = z.discriminatedUnion("outcome", [
	z.strictObject({
		outcome: z.literal("extracted"),
		source_version: z.string().regex(/\S/),
		segment_count: offset,
	}),
	z.strictObject({
		outcome: z.literal("failed"),
		source_version: z.string().regex(/\S/),
		failure: z.enum([
			"unsupported_codec",
			"no_speech",
			"model_unavailable",
			"timeout",
			"missing_audio",
		]),
	}),
]);

const decided = { idempotency_key: key, revision };
export const weeklyExcerptDecision = z.discriminatedUnion("decision", [
	z.strictObject({
		...decided,
		decision: z.literal("confirm"),
		deal_id: z.uuid(),
	}),
	z.strictObject({
		...decided,
		decision: z.literal("correct"),
		deal_id: z.uuid(),
	}),
	z.strictObject({
		...decided,
		decision: z.literal("split"),
		at: z.int().positive(),
	}),
	z.strictObject({ ...decided, decision: z.literal("exclude") }),
]) satisfies z.ZodType<WeeklyExcerptDecision>;
