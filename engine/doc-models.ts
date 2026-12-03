import { type RawBuilder, sql, type Transaction } from "kysely";
import { z } from "zod";
import { docFolderReport } from "./doc-file-binding.ts";
import type { DB } from "./next-database.d.ts";

export const docProvider = z.enum(["claude", "codex", "grok", "gemini"]);
export type DocProvider = z.infer<typeof docProvider>;
export const docEffort = z.enum([
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
]);
const modelId = z
	.string()
	.max(100)
	.refine(
		(id) =>
			id.trim() !== "" &&
			id.trim().toLowerCase() !== "default" &&
			!id.includes("\0") &&
			id.isWellFormed(),
	);
export const docModel = z.strictObject({
	id: modelId,
	label: z
		.string()
		.min(1)
		.max(120)
		.refine((label) => !label.includes("\0") && label.isWellFormed()),
	efforts: z.array(docEffort).max(docEffort.options.length),
});
export type DocModel = z.infer<typeof docModel>;
export const docChoice = z.strictObject({
	provider: docProvider,
	model: modelId.nullable(),
	effort: docEffort.nullable(),
});
export type DocChoice = z.infer<typeof docChoice>;
export const docChoices = z.strictObject({
	first: docChoice,
	second: docChoice.nullable(),
});
export type DocChoices = z.infer<typeof docChoices>;
export const defaultDocChoices: DocChoices = {
	first: { provider: "claude", model: null, effort: null },
	second: null,
};
export const docReadiness = z.enum(["ready", "signed_out", "plan_limited"]);
export const docLiveReady = z
	.array(z.union([docProvider, z.literal("mail")]))
	.max(docProvider.options.length + 1);
export type DocLiveReady = z.infer<typeof docLiveReady>;
export const docResetTime = z.iso.datetime({ offset: true }).nullable();
const providerReport = z
	.strictObject({
		provider: docProvider,
		readiness: docReadiness.nullable(),
		mail_readiness: docReadiness.nullable().default(null),
		unavailable_reason: z.string().trim().min(1).max(250).nullish(),
		resets_at: docResetTime,
		models: z.array(docModel).max(32),
	})
	.refine(
		({ readiness, resets_at }) =>
			resets_at === null || readiness === "plan_limited",
	)
	.refine(
		({ readiness, unavailable_reason }) =>
			!unavailable_reason || readiness === null,
	);
export type DocProviderReport = z.input<typeof providerReport>;
export const docCatalogReport = z.strictObject({
	local_folder: docFolderReport.nullable().optional(),
	providers: z
		.array(providerReport)
		.min(1)
		.max(docProvider.options.length)
		.refine(
			(providers) =>
				new Set(providers.map(({ provider }) => provider)).size ===
				providers.length,
		),
});
export type DocCatalog = z.output<typeof docCatalogReport>["providers"];

export async function readSavedDocChoices(tx: Transaction<DB>, owner: string) {
	const choice = await sql<DocChoices>`
		select jsonb_build_object('provider', first_provider, 'model', first_model, 'effort', first_effort) as first,
			case when second_provider is not null then
				jsonb_build_object('provider', second_provider, 'model', second_model, 'effort', second_effort)
			end as second
		from doc_model_choice where owner_user_id = ${owner}
	`.execute(tx);
	return choice.rows[0];
}

export async function readDocCatalog(tx: Transaction<DB>, owner: string) {
	const { rows } = await sql<DocCatalog[number] & { checked_at: string }>`
		select provider, readiness, mail_readiness,
			to_jsonb(resets_at) #>> '{}' as resets_at,
			to_jsonb(checked_at) #>> '{}' as checked_at, models
		from doc_link_provider where owner_user_id = ${owner} order by provider
	`.execute(tx);
	return rows;
}

export async function recordDocCatalog(
	tx: Transaction<DB>,
	owner: string,
	catalog: DocCatalog,
) {
	await tx
		.deleteFrom("doc_link_provider")
		.where("owner_user_id", "=", owner)
		.where(
			"provider",
			"not in",
			catalog.map(({ provider }) => provider),
		)
		.execute();
	await sql`
		insert into doc_link_provider (owner_user_id, provider, readiness, mail_readiness, resets_at, models, unavailable_reason)
		select ${owner}, p.provider, p.readiness, p.mail_readiness, p.resets_at, p.models, p.unavailable_reason
		from jsonb_to_recordset(${JSON.stringify(catalog)}::jsonb)
			as p(provider text, readiness text, mail_readiness text, resets_at timestamptz, models jsonb, unavailable_reason text)
		on conflict (owner_user_id, provider) do update set readiness = excluded.readiness,
			mail_readiness = excluded.mail_readiness, resets_at = excluded.resets_at,
			unavailable_reason = excluded.unavailable_reason,
			models = excluded.models, checked_at = clock_timestamp()
		where (doc_link_provider.readiness, doc_link_provider.mail_readiness, doc_link_provider.resets_at, doc_link_provider.models, doc_link_provider.unavailable_reason)
			is distinct from (excluded.readiness, excluded.mail_readiness, excluded.resets_at, excluded.models, excluded.unavailable_reason)
			or doc_link_provider.checked_at <= clock_timestamp() - interval '15 seconds'
	`.execute(tx);
}

function currentDocChoice(choice: DocChoice, models: DocModel[]): DocChoice {
	const model = models.find(({ id }) => id === choice.model);
	const supportedEffort = model
		? model.efforts
		: choice.model === null
			? models.flatMap(({ efforts }) => efforts)
			: [];
	return {
		provider: choice.provider,
		model: model?.id ?? null,
		effort:
			choice.effort && supportedEffort.includes(choice.effort)
				? choice.effort
				: null,
	};
}

export function readyDocChoice(
	choices: DocChoices,
	catalog: DocCatalog,
	readiness: "readiness" | "mail_readiness" = "readiness",
) {
	for (const choice of [choices.first, choices.second]) {
		if (!choice) continue;
		const report = catalog.find(({ provider }) => provider === choice.provider);
		if (report?.[readiness] === "ready")
			return currentDocChoice(choice, report.models);
	}
	return null;
}

export function secondOpinionChoice(
	first: { provider: DocProvider | "backup"; model: string | null } | null,
	requested: DocChoice,
	catalog: DocCatalog,
): DocChoice | null {
	if (requested.provider !== "claude" && requested.provider !== "codex")
		return null;
	if (
		requested.provider === first?.provider &&
		(!requested.model || !first.model || requested.model === first.model)
	)
		return null;

	const report = catalog.find(
		({ provider }) => provider === requested.provider,
	);
	if (report?.readiness !== "ready") return null;
	const supported = currentDocChoice(requested, report.models);
	return supported.model === requested.model &&
		supported.effort === requested.effort
		? supported
		: null;
}

export async function saveDocChoices(
	tx: Transaction<DB>,
	owner: RawBuilder<string>,
	choices: DocChoices,
) {
	const { first, second } = choices;
	const link = await tx
		.selectFrom("doc_link")
		.select("owner_user_id")
		.where("owner_user_id", "=", owner)
		.forUpdate()
		.executeTakeFirst();
	const catalog = link ? await readDocCatalog(tx, link.owner_user_id) : [];
	const invalid = (choice: DocChoice) => {
		const report = catalog.find(({ provider }) => provider === choice.provider);
		if (!report) return true;
		const available = currentDocChoice(choice, report.models);
		return (
			choice.model !== available.model || choice.effort !== available.effort
		);
	};
	const fields = [
		...(invalid(first) ? ["first"] : []),
		...(second && (second.provider === first.provider || invalid(second))
			? ["second"]
			: []),
	];
	if (fields.length) return fields;

	const fieldsToSave = {
		first_provider: first.provider,
		first_model: first.model,
		first_effort: first.effort,
		second_provider: second?.provider ?? null,
		second_model: second?.model ?? null,
		second_effort: second?.effort ?? null,
	};
	await tx
		.insertInto("doc_model_choice")
		.values({ owner_user_id: owner, ...fieldsToSave })
		.onConflict((conflict) =>
			conflict
				.column("owner_user_id")
				.doUpdateSet({ ...fieldsToSave, updated_at: sql`clock_timestamp()` }),
		)
		.execute();
	return [];
}
