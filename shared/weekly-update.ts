import { z } from "zod";
import type { ProfessionalRole } from "./deals.ts";

const clientRoles = ["client", "client_contact"] as const;
const vendorRoles = [
	"attorney",
	"lender",
	"title",
	"cpa",
	"contractor",
	"architect",
	"equipment_it",
] as const satisfies readonly ProfessionalRole[];
const role = z.enum([...clientRoles, ...vendorRoles]);
const day = z.iso.date();
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const slug = z.string().regex(/^[a-z][a-z0-9_]*$/);

// Mirrors weekly_source_set in SQL: a pinned revision, never source text.
const weeklySource = z.strictObject({
	kind: z.enum([
		"activity",
		"email",
		"document",
		"tour_plan",
		"offer",
		"deal_phase_change",
		"next_step",
		"weekly_call_excerpt",
	]),
	id: z.uuid(),
	revision: z.string().regex(/^\S{1,128}$/),
});

// Each fact is an affirmative typed event. No slot carries free text.
export const weeklyFact = z.discriminatedUnion("kind", [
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
		party_id: z.uuid(),
		due_on: day.nullable(),
	}),
]);
type WeeklyFact = z.infer<typeof weeklyFact>;

const reader = {
	party_id: z.uuid(),
	contact_id: z.uuid(),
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

// Weekly copies settle only by the owner's exact approval or this skip.
export const weeklyUpdateSkip = z.strictObject({
	idempotency_key: z.uuid(),
	version: z.int().positive(),
});
