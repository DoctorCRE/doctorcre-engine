import { z } from "zod";

export const deliverables = [
	"Startup budget",
	"Own-versus-lease model",
	"Lease timeline audit",
	"Second-location comparison",
	"Handoff checklist",
	"Relocation market brief",
	"Opening timeline and budget",
	"Lease math review",
] as const;

const timingBand = z.enum(["confirmed", "possible", "unknown"]);
export const deliverableName = z.enum(deliverables);

type TimingBand = z.infer<typeof timingBand>;
export type DeliverableName = z.infer<typeof deliverableName>;
type OpportunityContact = "reachable" | "research" | "do_not_contact";

export type OpportunitySource = {
	label: string;
	href: string;
	on: string;
};

export type OpportunityEvidence = OpportunitySource & {
	id: string;
	text: string;
	kind:
		| "conversation"
		| "estimate"
		| "registry"
		| "practice_change"
		| "nearby"
		| "response"
		| "lease";
};

export type OpportunityPractice = {
	id: string;
	name: string;
	href: string;
	city: string | null;
	county: string | null;
	specialty: string | null;
	timing: {
		band: TimingBand;
		window: { from: string; through: string; label: string } | null;
		evidence: OpportunityEvidence[];
	};
	contact: OpportunityContact;
	changes: OpportunityEvidence[];
	review: {
		id: string | null;
		reviewer: string | null;
		own: boolean;
		version: number;
	} | null;
	suggestion: { deliverable: DeliverableName; reason: string } | null;
	research: string[];
};

export type OpportunityReminder = {
	step_id: string;
	party_id: string;
	name: string;
	due_on: string;
	early: OpportunitySource | null;
	research_only: boolean;
};

export type OpportunityWeek = {
	contract: "opportunity-week.v1";
	week_of: string;
	practices: OpportunityPractice[];
	follow_ups: OpportunityReminder[];
	replies: { id: string; name: string; on: string; href: string }[];
	prepared: { id: string; name: string; href: string }[];
	unavailable: ("practices" | "follow_ups" | "replies" | "prepared")[];
};

export type OpportunityProfile = OpportunityPractice & {
	warm_paths: {
		id: string;
		name: string;
		state: "unconfirmed" | "offered" | "confirmed";
		href: string;
	}[];
	referral_gaps: string[];
};

export type OpportunityCoverage = {
	known: OpportunityPractice[];
	upcoming: OpportunityPractice[];
	gaps: { practice: OpportunityPractice; missing: string[] }[];
};

export const reviewActivityInput = z.discriminatedUnion("kind", [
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

type OutcomeKind =
	| "response"
	| "qualified"
	| "signed"
	| "won"
	| "lost"
	| "collected";

export type OpportunityOrigin = OpportunitySource & {
	id: string;
	channel: string | null;
	introducer: string | null;
	offer: DeliverableName | "Consultation" | null;
	timing: TimingBand | null;
};

export type OpportunityOutcome = {
	id: string;
	kind: OutcomeKind;
	on: string;
	name: string;
	href: string;
	cents: number;
	origins: OpportunityOrigin[];
};

export type OpportunityOutcomes = {
	from: string;
	through: string;
	counts: Record<OutcomeKind, number>;
	received_cents: number;
	items: OpportunityOutcome[];
	trial: {
		deliverable: { delivered: number; replies: number };
		consultation: { delivered: number; replies: number };
		unknown_replies: number;
	};
};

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

export const opportunityProfileSchema = z.object({
	practice: opportunityPracticeSchema,
	outreach_restriction: z.string().nullable().default(null),
	warm_paths: z.array(
		z.object({
			id: z.uuid(),
			name: z.string(),
			state: z.enum(["unconfirmed", "offered", "confirmed"]),
			href: recordHref,
		}),
	),
	referral_gaps: z.array(z.string()),
	review_sources: z
		.array(
			z.discriminatedUnion("kind", [
				z.object({
					id: z.uuid(),
					kind: z.literal("qualification"),
					on: z.iso.date(),
					label: z.string(),
					activity_revision: z.string(),
					detail: z.string().nullable().default(null),
					href: recordHref.optional(),
				}),
				z.object({
					id: z.uuid(),
					kind: z.literal("trial"),
					on: z.iso.date(),
					label: z.string(),
					timing_sources: z.array(
						evidenceSchema
							.pick({ id: true, label: true, on: true, href: true })
							.extend({
								band: z.enum(["confirmed", "possible"]),
							}),
					),
				}),
			]),
		)
		.default([]),
	brief: z.object({
		name: z.string(),
		why_now: z.string(),
		support: z.array(sourceSchema.extend({ text: z.string() })),
		unknowns: z.array(z.string()),
		next_step: z.string(),
	}),
});

export const opportunityOutcomesSchema: z.ZodType<OpportunityOutcomes> =
	z.object({
		from: z.iso.date(),
		through: z.iso.date(),
		counts: z.object({
			response: z.number(),
			qualified: z.number(),
			signed: z.number(),
			won: z.number(),
			lost: z.number(),
			collected: z.number(),
		}),
		received_cents: z.number(),
		items: z.array(
			z.object({
				id: z.uuid(),
				kind: z.enum([
					"response",
					"qualified",
					"signed",
					"won",
					"lost",
					"collected",
				]),
				on: z.iso.date(),
				name: z.string(),
				href: recordHref,
				cents: z.number(),
				origins: z.array(
					sourceSchema.extend({
						id: z.string(),
						channel: z.string().nullable(),
						introducer: z.string().nullable(),
						offer: z
							.union([z.literal("Consultation"), deliverableName])
							.nullable(),
						timing: timingBand.nullable(),
					}),
				),
			}),
		),
		trial: z.object({
			deliverable: z.object({ delivered: z.number(), replies: z.number() }),
			consultation: z.object({ delivered: z.number(), replies: z.number() }),
			unknown_replies: z.number(),
		}),
	});
