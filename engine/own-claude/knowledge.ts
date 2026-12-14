import type { Transaction } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { z } from "zod";
import { Refusal } from "../answer.ts";
import {
	type knowledgeItemsInput,
	type knowledgeSearchInput,
	readKnowledgeItems,
	searchDocKnowledge,
} from "../doc-knowledge.ts";
import {
	readBrokerageContext,
	readQuestionAdvisories,
} from "../doc-knowledge-gates.ts";
import { readTemplateReview } from "../doc-template-review.ts";
import { partFromRow } from "../email-templates/template.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { UUID } from "../uuid.ts";
import { readDealPlaybook } from "../workflow/playbook-graph.ts";

export const quickPartsInput = z.strictObject({
	template_key: z
		.string()
		.max(100)
		.regex(/^[a-z][a-z0-9_]*$/)
		.optional(),
});
export const dealPlaybookInput = z.strictObject({
	deal_id: z.string().regex(UUID).optional(),
});

export async function dealSaveGuidance(
	db: Transaction<DB>,
	userId: string,
	deal_id: string,
	origin?: string,
) {
	const { mandatory_rules } = await readBrokerageContext(db, deal_id);
	// A mandatory concept link without explicit actions applies to every action.
	const rules = mandatory_rules.filter(
		({ gate_on }) => !gate_on.length || gate_on.includes("deal_save"),
	);
	if (!rules.length)
		return { save_requirements: [], requirements_hash: undefined };
	const { items } = await readKnowledgeItems(
		db,
		{ deal_id, item_ids: rules.map(({ item_id }) => item_id) },
		(evidence) =>
			origin
				? { ...evidence, href: new URL(evidence.href, origin).href }
				: evidence,
	);
	if (
		items.length !== rules.length ||
		items.some(
			({ item_id, version }, index) =>
				rules[index]?.item_id !== item_id || rules[index]?.version !== version,
		)
	)
		return null;
	const requirements_hash = sortedHash({
		userId,
		deal_id,
		task: "deal_save",
		rules: items.map(({ item_id, version, sources, freshness, overrides }) => ({
			item_id,
			version,
			freshness,
			sources: sources.map(({ id }) => id),
			overrides: overrides.map(({ id }) => id),
		})),
	});
	return { save_requirements: items, requirements_hash };
}

export async function searchKnowledge(
	{ db }: { db: Transaction<DB> },
	input: z.infer<typeof knowledgeSearchInput>,
) {
	const result = await searchDocKnowledge(db, input);
	if (!result.cards) return { status: "not_found" };
	const { query, deal_id } = input;
	const advisories = query
		? await readQuestionAdvisories(db, query, deal_id ? [deal_id] : [])
		: [];
	return { ...result, status: "ok", advisories };
}

export async function readItems(
	{ db, origin }: { db: Transaction<DB>; origin: string },
	input: z.infer<typeof knowledgeItemsInput>,
) {
	if (
		input.deal_id &&
		!(await db
			.selectFrom("deal")
			.select("id")
			.where("id", "=", input.deal_id)
			.executeTakeFirst())
	)
		return { status: "not_found" };
	const result = await readKnowledgeItems(db, input, (evidence) => ({
		...evidence,
		href: new URL(evidence.href, origin).href,
	}));
	return { status: "ok", ...result };
}

export async function readQuickParts(
	{ db }: { db: Transaction<DB> },
	{ template_key }: z.infer<typeof quickPartsInput>,
) {
	const templates = db
		.selectFrom("email_template as e")
		.innerJoin("email_template_trigger as t", "t.template_key", "e.key")
		.select([
			"e.key",
			"e.name",
			"t.phase",
			"t.event",
			"t.deal_kind",
			"t.recipients",
			"t.copies",
		])
		.where(({ exists, selectFrom }) =>
			exists(
				selectFrom("email_template_variant as v")
					.select("v.id")
					.whereRef("v.template_key", "=", "e.key"),
			),
		);
	if (template_key === undefined)
		return {
			status: "ok",
			templates: await templates.orderBy("e.key").execute(),
		};

	const template = await templates
		.where("e.key", "=", template_key)
		.select(({ selectFrom }) =>
			jsonArrayFrom(
				selectFrom("email_template_variant as v")
					.select(["v.property_type", "v.financing", "v.space", "v.tone"])
					.whereRef("v.template_key", "=", "e.key")
					.orderBy("v.property_type")
					.orderBy("v.financing")
					.orderBy("v.space")
					.orderBy("v.tone")
					.select((eb) =>
						jsonArrayFrom(
							eb
								.selectFrom("email_template_part")
								.select([
									"field",
									"kind",
									"text",
									"label",
									"fills_from",
									"options",
								])
								.whereRef("variant_id", "=", "v.id")
								.orderBy("field", "desc")
								.orderBy("position"),
						).as("parts"),
					),
			).as("variants"),
		)
		.executeTakeFirst();
	if (!template) return { status: "not_found" };
	const { variants, ...details } = template;
	return {
		status: "ok",
		template: {
			...details,
			variants: variants.map(({ parts, ...axes }) => ({
				...axes,
				parts: parts.map(partFromRow),
			})),
		},
	};
}

export async function readPlaybook(
	{ db, origin }: { db: Transaction<DB>; origin: string },
	{ deal_id }: z.infer<typeof dealPlaybookInput>,
) {
	const playbook = await readDealPlaybook(db, deal_id ?? null, "approved-only");
	if (playbook instanceof Refusal) return { status: "not_found" };
	if (!deal_id) return { status: "ok", ...playbook };
	return {
		status: "ok",
		...playbook,
		prerequisites: await readTemplateReview(db, deal_id),
		review: {
			href: `${origin}/deals?deal=${deal_id}`,
			message:
				"Review files and template requirements in the signed-in deal. Confirm any event and recipients there before drafting. This read creates no files or mail.",
		},
	};
}
