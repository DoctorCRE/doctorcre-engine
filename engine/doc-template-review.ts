import type { Transaction } from "kysely";
import type { DocTemplateReview } from "../shared/doc.ts";
import { readBrokerageContext } from "./doc-knowledge-gates.ts";
import { draftFromTemplate } from "./email-templates/draft.ts";
import type { DB } from "./next-database.d.ts";

type Preview = Awaited<ReturnType<typeof draftFromTemplate>>;
const readable = (value: string) => value.replaceAll("_", " ");

function questions(preview: Preview): string[] {
	switch (preview?.status) {
		case "choose_template":
			return [
				`Choose a template (${preview.templates.map(({ name }) => name).join(" or ")}).`,
			];
		case "choose_variant":
			return preview.questions.map(
				({ axis, options }) =>
					`Choose ${readable(axis)} (${options.map(readable).join(" or ")}).`,
			);
		case "drafted":
			return [
				...new Set(
					preview.unfilled.map((field) =>
						field.kind === "fill"
							? `Confirm ${field.label}.`
							: `Choose wording for the ${field.field}.`,
					),
				),
			];
		case "no_template":
			return [];
		default:
			return ["Review the wording in QuickParts."];
	}
}

// Reuse the preview's fact and variant selection. Keep filled text and contact values out of the handoff.
export async function readTemplateReview(
	db: Transaction<DB>,
	deal_id: string,
): Promise<DocTemplateReview> {
	const { mandatory_templates = [], active_concepts = [] } =
		await readBrokerageContext(db, deal_id);
	const labels = new Map(
		active_concepts.map(({ concept, label }) => [concept, label]),
	);
	const required = mandatory_templates.map(({ kind, key, name, concept }) => ({
		kind,
		key,
		name,
		concept: labels.get(concept) ?? readable(concept),
	}));
	const keys = new Set(
		mandatory_templates
			.filter(({ kind }) => kind === "email")
			.map(({ key }) => key),
	);
	if (keys.size > 1)
		return {
			deal_id,
			required,
			email: null,
			questions: [
				"Review the required templates and choose the one for this task.",
			],
		};
	const [template_key] = keys;
	const preview = await draftFromTemplate(db, { deal_id, template_key });
	const review = { deal_id, required, questions: questions(preview) };
	if (
		!preview ||
		preview.status === 422 ||
		preview.status === "choose_template" ||
		preview.status === "no_template"
	)
		return { ...review, email: null };
	const trigger = await db
		.selectFrom("email_template_trigger")
		.select(["event", "recipients", "copies"])
		.where("template_key", "=", preview.template.key)
		.executeTakeFirstOrThrow();
	const variant =
		preview.status === "drafted"
			? Object.entries(preview.variant).flatMap(([axis, value]) =>
					value ? [`${readable(axis)} · ${readable(value)}`] : [],
				)
			: [];
	return {
		...review,
		email: {
			key: preview.template.key,
			name: preview.template.name,
			...trigger,
			variant,
		},
	};
}
