import { z } from "zod";
import {
	WEEKLY_CLIENT_ROLES as clientRoles,
	WEEKLY_VENDOR_ROLES as vendorRoles,
	WEEKLY_SOURCE_KINDS,
	type WeeklyFact,
	type WeeklyUpdateSkip,
} from "./weekly-update-wire.ts";

export * from "./weekly-update-wire.ts";

const role = z.enum([...clientRoles, ...vendorRoles]);
const day = z.iso.date();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const slug = z.string().regex(/^[a-z][a-z0-9_]*$/);

const weeklySource = z.strictObject({
	kind: z.enum(WEEKLY_SOURCE_KINDS),
	id: z.guid(),
	revision: z.string().regex(/^\S{1,128}$/),
});

const weeklyFact = z.discriminatedUnion("kind", [
	z.strictObject({
		kind: z.literal("tour"),
		source: weeklySource,
		status: z.enum(["scheduled", "completed", "cancelled"]),
		on: day,
	}),
	z.strictObject({
		kind: z.literal("offer"),
		source: weeklySource,
		status: z.enum(["open", "countered", "accepted", "rejected", "withdrawn"]),
	}),
	z.strictObject({
		kind: z.literal("phase"),
		source: weeklySource,
		phase: slug,
	}),
	z.strictObject({
		kind: z.literal("document"),
		source: weeklySource,
		document_kind: slug,
		status: z.enum(["added", "replaced", "withdrawn"]),
	}),
	z.strictObject({
		kind: z.literal("schedule"),
		source: weeklySource,
		date_kind: slug,
		on: day,
	}),
	z.strictObject({
		kind: z.literal("request"),
		source: weeklySource,
		role,
		party_id: z.guid(),
		due_on: day.nullable(),
	}),
]) satisfies z.ZodType<WeeklyFact>;

const reader = {
	party_id: z.guid(),
	contact_id: z.guid(),
	basis: sha256,
	facts: z.array(weeklyFact).min(1),
};
// A vendor learns only a shared schedule and its own request; a client copy is never redacted for a vendor.
const forClient = (party: string) => (item: WeeklyFact) =>
	item.kind !== "request" ||
	(item.party_id === party && clientRoles.some((name) => name === item.role));
const forVendor = (party: string, vendor: string) => (item: WeeklyFact) =>
	item.kind === "schedule" ||
	(item.kind === "request" && item.party_id === party && item.role === vendor);

export const weeklyPacket = z.union([
	z.strictObject({
		state: z.literal("blocked"),
		reason: z.enum([
			"missing_reader",
			"incomplete_evidence",
			"no_eligible_fact",
			"assign_owner",
		]),
	}),
	z
		.strictObject({
			state: z.literal("verified"),
			audience: z.literal("client"),
			role: z.enum(clientRoles),
			...reader,
		})
		.refine(({ party_id, facts }) => facts.every(forClient(party_id))),
	z
		.strictObject({
			state: z.literal("verified"),
			audience: z.literal("vendor"),
			role: z.enum(vendorRoles),
			...reader,
		})
		.refine(({ party_id, role, facts }) =>
			facts.every(forVendor(party_id, role)),
		),
]);

export const weeklyUpdateSkip = z.strictObject({
	idempotency_key: z.uuid(),
	version: z.int().positive(),
}) satisfies z.ZodType<WeeklyUpdateSkip>;
