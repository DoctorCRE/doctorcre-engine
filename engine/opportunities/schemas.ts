import { z } from "zod";
import {
	deliverables,
	type OpportunityPractice,
	type OpportunityWeek,
	type ReviewActivityInput,
} from "../../shared/opportunities.ts";

const timingBand = z.enum(["confirmed", "possible", "unknown"]);
export const deliverableName = z.enum(deliverables);

export const reviewActivityInput: z.ZodType<ReviewActivityInput> =
	z.discriminatedUnion("kind", [
		z.strictObject({
			kind: z.literal("qualification"),
			activity_id: z.uuid(),
			evidence_on: z.iso.date(),
			activity_revision: z.string().regex(/^\d+$/),
			reason: z.string().trim().min(1).max(2000),
		}),
		z.strictObject({
			kind: z.literal("trial"),
			activity_id: z.uuid(),
			evidence_on: z.iso.date(),
			arm: z.union([z.literal("Consultation"), deliverableName]),
			timing: timingBand,
			timing_source_id: z.string().min(1).max(120).optional(),
		}),
	]);

const recordHref = z
	.string()
	.refine(
		(url) =>
			/^\/[a-z]/.test(url) || (URL.canParse(url) && /^https?:\/\//.test(url)),
	);

const sourceSchema = z.object({
	label: z.string(),
	href: recordHref,
	on: z.string(),
});

const evidenceSchema = sourceSchema.extend({
	id: z.string(),
	text: z.string(),
	kind: z.enum([
		"conversation",
		"estimate",
		"registry",
		"practice_change",
		"nearby",
		"response",
		"lease",
	]),
});

const opportunityPracticeSchema: z.ZodType<OpportunityPractice> = z.object({
	id: z.uuid(),
	name: z.string(),
	href: recordHref,
	city: z.string().nullable(),
	county: z.string().nullable(),
	specialty: z.string().nullable(),
	timing: z.object({
		band: timingBand,
		window: z
			.object({ from: z.iso.date(), through: z.iso.date(), label: z.string() })
			.nullable(),
		evidence: z.array(evidenceSchema),
	}),
	contact: z.enum(["reachable", "research", "do_not_contact"]),
	changes: z.array(evidenceSchema),
	review: z
		.object({
			id: z.uuid().nullable(),
			reviewer: z.string().nullable(),
			own: z.boolean(),
			version: z.number(),
		})
		.nullable(),
	suggestion: z
		.object({ deliverable: deliverableName, reason: z.string() })
		.nullable(),
	research: z.array(z.string()),
});

export const opportunityWeekSchema: z.ZodType<OpportunityWeek> = z.object({
	contract: z.literal("opportunity-week.v1"),
	week_of: z.iso.date(),
	practices: z.array(opportunityPracticeSchema),
	follow_ups: z.array(
		z.object({
			step_id: z.uuid(),
			party_id: z.uuid(),
			name: z.string(),
			due_on: z.iso.date(),
			early: sourceSchema.nullable(),
			research_only: z.boolean(),
		}),
	),
	replies: z.array(
		z.object({
			id: z.uuid(),
			name: z.string(),
			on: z.iso.date(),
			href: recordHref,
		}),
	),
	prepared: z.array(
		z.object({ id: z.uuid(), name: z.string(), href: recordHref }),
	),
	unavailable: z.array(
		z.enum(["practices", "follow_ups", "replies", "prepared"]),
	),
});
