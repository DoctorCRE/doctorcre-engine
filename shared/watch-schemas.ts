import { z } from "zod";
import type { DealWatchRead } from "./watches.ts";

const uuid = z.uuid();
const lowerUuid = uuid.refine((value) => value === value.toLowerCase());
const version = z.int32().positive();
const changeKind = z.enum([
	"reply_arrived",
	"lease_threshold_crossed",
	"listing_status_changed",
]);
const distinct = <T>(values: T[]) => new Set(values).size === values.length;
const thresholds = (max: number) =>
	z.array(z.int().min(0).max(max)).min(1).max(20).refine(distinct).optional();
const policy = z
	.object({
		change_kinds: z.array(changeKind).min(1).max(3).refine(distinct),
		include_self_changes: z.boolean().optional(),
		lease_threshold_days: thresholds(3650),
		lease_threshold_months: thresholds(120),
	})
	.refine(
		(value) =>
			!value.change_kinds.includes("lease_threshold_crossed") ||
			value.lease_threshold_days !== undefined ||
			value.lease_threshold_months !== undefined,
	);
const requestPolicy = policy.strict();
const edit = {
	idempotency_key: lowerUuid,
	subscription_id: lowerUuid,
	base_version: version,
};
export const dealWatchCommand = z.discriminatedUnion("command", [
	z.strictObject({
		command: z.literal("watch"),
		idempotency_key: lowerUuid,
		policy: requestPolicy,
	}),
	z.strictObject({
		command: z.literal("replace-policy"),
		...edit,
		policy: requestPolicy,
	}),
	z.strictObject({ command: z.enum(["pause", "resume", "unwatch"]), ...edit }),
]);
export type WatchCommand =
	| { command: "read" }
	| z.infer<typeof dealWatchCommand>;

const timestamp = z.iso.datetime({ offset: true });
const dealSubject = { subject_type: z.literal("deal"), subject_id: uuid };
const watch = z.object({
	...dealSubject,
	id: uuid,
	actor_id: uuid,
	state: z.enum(["watching", "paused", "removed"]),
	policy: policy.safeExtend({ include_self_changes: z.boolean() }),
	lifecycle_version: version,
	baseline: z.object({
		...dealSubject,
		schema_version: z.literal("subject-watch-baseline.v1"),
		version: z.int().positive(),
	}),
	subscribed_at: timestamp,
});
const success = z.object({
	ok: z.literal(true),
	schema_version: z.literal("subject-watch.v2"),
	watch: watch.nullable(),
	health: z
		.object({
			status: z.enum(["healthy", "delayed", "needs_repair"]),
			pending_count: z.int().min(0).max(1001),
			last_success_at: timestamp.nullable(),
			oldest_pending_at: timestamp.nullable(),
		})
		.nullable(),
}) satisfies z.ZodType<
	DealWatchRead & { ok: true; schema_version: "subject-watch.v2" }
>;
const refusal = z.object({ ok: z.literal(false), error: z.string() });
export const dealWatchReadResult = z.discriminatedUnion("ok", [
	success,
	refusal,
]);
export const dealWatchWriteResult = z.discriminatedUnion("ok", [
	success.extend({
		watch,
		rows_changed: z.literal([0, 1]),
		replayed: z.literal(true).optional(),
	}),
	refusal,
]);
