import { type Context, Hono } from "hono";
import type { Transaction } from "kysely";
import { z } from "zod";
import type {
	OpportunityPractice,
	OpportunityWeek,
} from "../../shared/opportunities.ts";
import {
	insightSubjectKey,
	type RecordInsight,
} from "../../shared/record-insight.ts";
import { Refusal, refuse } from "../answer.ts";
import {
	opportunityLessonDraft,
	saveKnowledgeDraftConfirmation,
} from "../doc-knowledge-draft.ts";
import { failureKind } from "../failure.ts";
import { briefOpportunity } from "../lead-management/doc-tool.ts";
import { isMonday } from "../monday-review/read.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv, userStamp } from "../next-door.ts";
import { ACTING_USER } from "../next-save.ts";
import { readRecordInsights } from "../record-insights/read.ts";
import { SaveRefusal } from "../save.ts";
import {
	comparisonAccess,
	comparisonInput,
	comparisonSaveInput,
	fileDeliverable,
	fileDeliverableInput,
	readComparisonLead,
	reviewedDeliverable,
	saveComparison,
	uploadDeliverable,
} from "./deliverable.ts";
import { opportunityLessonCase, readOpportunityOutcomes } from "./outcomes.ts";
import {
	readOpportunityReviewSources,
	recordOpportunityReview,
} from "./reviewed-activity.ts";
import { reviewActivityInput } from "./schemas.ts";
import { centralWeek } from "./timing.ts";
import {
	readOpportunityCoverage,
	readOpportunityProfile,
	readOpportunityWeek,
} from "./week.ts";

type Subject = { viewer: string; at: string };
type Read = (tx: Transaction<DB>, subject: Subject) => Promise<unknown>;

async function read(c: Context<NextSaveEnv>, run: Read) {
	const connection = c.env.DATABASE?.connectionString;
	if (!connection) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		const result = await nextPartnerRead(
			connection,
			c.get("partner").slug,
			async (tx, viewer) => {
				if (!viewer) return null;
				const partner = await tx
					.selectFrom("app_user")
					.select("id")
					.where("id", "=", viewer)
					.where("is_account_partner", "=", true)
					.executeTakeFirst();
				return partner
					? run(tx, { viewer, at: new Date().toISOString() })
					: null;
			},
		);
		return result === null
			? refuse(c, new Refusal(404, "not_found"))
			: c.json(result);
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		console.warn("Opportunity read failed:", failureKind(error));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
}

async function partner(tx: Transaction<DB>) {
	const result = await tx
		.selectFrom("app_user")
		.select("id")
		.where("id", "=", ACTING_USER)
		.where("is_account_partner", "=", true)
		.executeTakeFirst();
	if (!result) throw new SaveRefusal(new Refusal(403, "AUTHORIZATION_REFUSED"));
	return result.id;
}

const invalid = (field: string) =>
	new Refusal(400, "invalid_field_value", { fields: [field] });

function withoutOpener(insight: RecordInsight): RecordInsight {
	if (insight.kind !== "inquiry" && insight.kind !== "local_context")
		return insight;
	if (insight.opener_prompt === undefined) return insight;
	const { opener_prompt: _removed, ...rest } = insight;
	return rest;
}

function isExplicitLeadPractice(practice: OpportunityPractice): boolean {
	// Candidate-only reservoir rows carry review: null; only party-backed leads resolve insights.
	return (
		practice.review !== null &&
		practice.contact !== "do_not_contact" &&
		practice.href === `/leads/${practice.id}`
	);
}

async function enrichOpportunityWeek(
	tx: Transaction<DB>,
	viewer: string,
	week: OpportunityWeek,
	at: string,
): Promise<OpportunityWeek> {
	const subjects = week.practices
		.filter(isExplicitLeadPractice)
		.map((practice) => ({ kind: "lead", id: practice.id }) as const);
	if (subjects.length === 0) return week;
	const insights = await readRecordInsights(tx, viewer, subjects, at);
	if (insights.size === 0) return week;
	return {
		...week,
		practices: week.practices.map((practice) => {
			if (!isExplicitLeadPractice(practice)) return practice;
			const insight = insights.get(
				insightSubjectKey({ kind: "lead", id: practice.id }),
			);
			return insight ? { ...practice, insight } : practice;
		}),
	};
}
const idOf = (c: Context<NextSaveEnv>) =>
	z.guid().safeParse(c.req.param("id")).data?.toLowerCase();
const period = z
	.object({ from: z.iso.date(), through: z.iso.date() })
	.refine(({ from, through }) => from >= "0001-01-01" && from <= through);
const lessonSave = z
	.strictObject({
		from: z.iso.date(),
		through: z.iso.date(),
		idempotency_key: z.uuid(),
	})
	.refine(({ from, through }) => from >= "0001-01-01" && from <= through);

type OpportunityEnv = NextSaveEnv & {
	Bindings: {
		DEAL_DOCUMENTS?: Pick<R2Bucket, "put">;
	};
};

export const opportunityRoutes = new Hono<OpportunityEnv>();
opportunityRoutes.use(
	"/opportunities/*",
	async (c, next) => {
		c.header("Cache-Control", "private, no-store");
		if (!c.get("partner"))
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		await next();
	},
	userStamp,
);

opportunityRoutes.get("/opportunities/week", async (c): Promise<Response> => {
	const week = c.req.query("week_of");
	if (week !== undefined && !isMonday(week))
		return refuse(c, invalid("week_of"));
	return read(c, async (tx, { viewer, at }) => {
		const currentWeek = centralWeek(at);
		const result = await readOpportunityWeek(
			tx,
			viewer,
			week ?? currentWeek,
			at,
		);
		return result.week_of === currentWeek
			? enrichOpportunityWeek(tx, viewer, result, at)
			: result;
	});
});

opportunityRoutes.get(
	"/opportunities/coverage",
	async (c): Promise<Response> => {
		const filters = z
			.object({
				market: z.string().trim().max(120).optional(),
				specialty: z.string().trim().max(120).optional(),
			})
			.safeParse(c.req.query());
		if (!filters.success) return refuse(c, invalid("coverage"));
		const { market, specialty } = filters.data;
		return read(c, (tx, { viewer, at }) =>
			readOpportunityCoverage(tx, viewer, at, market, specialty),
		);
	},
);

opportunityRoutes.get(
	"/opportunities/profile/:id",
	async (c): Promise<Response> => {
		const id = idOf(c);
		if (!id) return refuse(c, new Refusal(404, "not_found"));
		return read(c, async (tx, { viewer, at }) => {
			const profile = await readOpportunityProfile(
				tx,
				viewer,
				id,
				centralWeek(at),
				at,
			);
			if (!profile) return null;
			const { warm_paths, referral_gaps, ...practice } = profile;
			const lead = await readComparisonLead(tx, viewer, id, at);
			const outreach_restriction = lead ? lead.blocked : "research_only";
			const subject = { kind: "lead", id: practice.id } as const;
			const rawInsight =
				practice.contact !== "do_not_contact" &&
				outreach_restriction !== "do_not_contact" &&
				practice.href === `/leads/${practice.id}`
					? (await readRecordInsights(tx, viewer, [subject], at)).get(
							insightSubjectKey(subject),
						)
					: undefined;
			// Comparison drafts restrict non-qualified stages as contact_restricted; keep
			// verified-route openers on eligible stages while honoring research-only states.
			const restrictOpener =
				practice.contact !== "reachable" ||
				(outreach_restriction !== null &&
					outreach_restriction !== "contact_restricted");
			const insight = rawInsight
				? restrictOpener
					? withoutOpener(rawInsight)
					: rawInsight
				: undefined;
			return {
				practice:
					outreach_restriction && practice.contact !== "do_not_contact"
						? { ...practice, contact: "research" }
						: practice,
				outreach_restriction,
				warm_paths,
				referral_gaps,
				brief: briefOpportunity(profile),
				review_sources:
					practice.contact === "do_not_contact"
						? []
						: await readOpportunityReviewSources(tx, viewer, id),
				...(insight && { insight }),
			};
		});
	},
);

opportunityRoutes.get(
	"/opportunities/profile/:id/comparison",
	async (c): Promise<Response> => {
		const id = idOf(c);
		if (!id) return refuse(c, new Refusal(404, "not_found"));
		const input = comparisonInput.safeParse(c.req.query());
		if (!input.success) return refuse(c, invalid("deliverable"));
		return read(c, async (tx, { viewer, at }) => {
			const lead = await comparisonAccess(tx, viewer, id, at);
			const deliverable = input.data.deliverable;
			const { preview, sha256 } = await reviewedDeliverable(
				tx,
				id,
				at,
				deliverable,
				lead,
			);
			return {
				revision: lead.revision,
				draft:
					lead.subject && lead.body
						? { subject: lead.subject, body: lead.body }
						: null,
				consultation: {
					subject: "A conversation about your space plans",
					body: "Would a short conversation about your space plans be useful?",
				},
				offer: {
					subject: deliverable,
					body: `Would ${deliverable.toLowerCase()} help with your space plans? We can start with the details you’ve shared and identify what still needs checking.`,
				},
				preview,
				sha256,
			};
		});
	},
);

opportunityRoutes.post(
	"/opportunities/profile/:id/comparison",
	async (c): Promise<Response> => {
		const id = idOf(c);
		if (!id) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"save-opportunity-comparison",
			(body) =>
				comparisonSaveInput.safeParse(body).data ?? invalid("comparison"),
			async (tx, input) =>
				saveComparison(
					tx,
					await partner(tx),
					id,
					input,
					new Date().toISOString(),
				),
		);
	},
);

opportunityRoutes.post(
	"/opportunities/profile/:id/deliverable",
	async (c): Promise<Response> => {
		const id = idOf(c);
		if (!id) return refuse(c, new Refusal(404, "not_found"));
		const input = fileDeliverableInput.safeParse(
			await c.req.json().catch(() => undefined),
		);
		const at = new Date().toISOString();
		const upload =
			input.success && c.env.DATABASE_WRITER
				? await uploadDeliverable(
						c.env.DATABASE?.connectionString,
						c.get("partner").slug,
						id,
						at,
						input.data,
						c.env.DEAL_DOCUMENTS,
					).catch((error: unknown) => ({ error }))
				: null;
		return answerNextSave(
			c,
			"file-opportunity-deliverable",
			() => input.data ?? invalid("deliverable"),
			async (tx, request) => {
				if (!upload)
					throw new SaveRefusal(new Refusal(503, "database_unavailable"));
				if ("error" in upload) throw upload.error;
				return fileDeliverable(tx, await partner(tx), id, at, request, upload);
			},
		);
	},
);

opportunityRoutes.post(
	"/opportunities/profile/:id/reviews",
	async (c): Promise<Response> => {
		const id = idOf(c);
		if (!id) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"review-opportunity-activity",
			(body) => {
				const { idempotency_key, ...fields } = body;
				const key = z.uuid().safeParse(idempotency_key);
				const review = reviewActivityInput.safeParse(fields);
				return key.success && review.success
					? { idempotency_key: key.data, ...review.data }
					: invalid("activity");
			},
			async (tx, { idempotency_key: _key, ...review }) =>
				recordOpportunityReview(tx, await partner(tx), id, review),
		);
	},
);

opportunityRoutes.get(
	"/opportunities/outcomes",
	async (c): Promise<Response> => {
		const input = period.safeParse(c.req.query());
		if (!input.success) return refuse(c, invalid("period"));
		return read(c, (tx) =>
			readOpportunityOutcomes(tx, input.data.from, input.data.through),
		);
	},
);

opportunityRoutes.get(
	"/opportunities/outcomes/:id/lesson",
	async (c): Promise<Response> => {
		const id = idOf(c);
		const input = period.safeParse(c.req.query());
		if (!id || !input.success) return refuse(c, invalid("lesson"));
		return read(c, async (tx) => {
			const lesson = await opportunityLessonCase(
				tx,
				id,
				input.data.from,
				input.data.through,
			);
			return (
				lesson &&
				opportunityLessonDraft(lesson.item, lesson.origin, lesson.trial)
			);
		});
	},
);

opportunityRoutes.post(
	"/opportunities/outcomes/:id/lesson",
	async (c): Promise<Response> => {
		const id = idOf(c);
		if (!id) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"save-opportunity-lesson",
			(body) => lessonSave.safeParse(body).data ?? invalid("lesson"),
			async (tx, input) => {
				await partner(tx);
				const lesson = await opportunityLessonCase(
					tx,
					id,
					input.from,
					input.through,
				);
				if (!lesson) throw new SaveRefusal(new Refusal(404, "not_found"));
				return saveKnowledgeDraftConfirmation(
					tx,
					opportunityLessonDraft(lesson.item, lesson.origin, lesson.trial),
					"save_draft",
					undefined,
				);
			},
		);
	},
);
