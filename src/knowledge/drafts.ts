import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import type { KnowledgeRevisionKey } from "../../shared/knowledge.ts";
import { Refusal, refuse } from "../answer.ts";
import { isCalendarDate } from "../calendar-date.ts";
import { sqlState } from "../failure.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { isStoredText, isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";

const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());
const text = z.string().refine(isStoredText);
const date = z
	.string()
	.refine((value) => isCalendarDate(value) && !value.startsWith("0000-"));
const key = text.refine((value) => /^[a-z][a-z0-9_]*$/.test(value));
const amount = z.union([
	z.number().finite(),
	z.string().regex(/^\d+(\.\d+)?$/),
]);
export const knowledgeKind = z.enum([
	"playbook",
	"rule_of_thumb",
	"market_observation",
	"lender_term",
	"company_rule",
	"doctrine",
	"procedure",
	"rubric",
	"lesson",
]);
const phase = z.enum([
	"pending",
	"research",
	"site_selection",
	"negotiation",
	"legal",
	"due_diligence",
	"closing",
	"closed",
]);
const gateAction = z.enum([
	"advisory",
	"email_draft",
	"save_plan",
	"deal_save",
	"document_draft",
]);
export const knowledgeGates = z
	.array(gateAction)
	.refine((values) => new Set(values).size === values.length);
const revision = z.strictObject({
	title: text,
	notes: text.nullish(),
	measure: key.nullish(),
	unit: key.nullish(),
	amount: amount.nullish(),
	upper_amount: amount.nullish(),
	denominator: amount.nullish(),
	denominator_unit: key.nullish(),
	age_band: text.nullish(),
	vendor_party_id: uuid.nullish(),
	loan_program: text.nullish(),
	expires_on: date.nullish(),
	gate_on: knowledgeGates.optional(),
});
const source = z
	.strictObject({
		locator: text.nullish(),
		observed_on: date.nullish(),
		document_id: uuid.nullish(),
		activity_id: uuid.nullish(),
		deal_id: uuid.nullish(),
	})
	.refine(
		({ locator, document_id, activity_id, deal_id }) =>
			[locator, document_id, activity_id, deal_id].filter(Boolean).length === 1,
	);
const scope = z.strictObject({
	deal_kind: key.nullish(),
	practice_type: key.nullish(),
	practice_stage: key.nullish(),
	market_id: uuid.nullish(),
	market_city: text.nullish(),
	client_party_id: uuid.nullish(),
	deal_id: uuid.nullish(),
	workflow_id: uuid.nullish(),
	todo_key: key.nullish(),
	phase: phase.nullish(),
	concept: key.nullish(),
});
const step = z.strictObject({
	todo_key: key,
	phase,
	position: z.int32().positive(),
	label: text,
	common: z.boolean(),
	notes: text.nullish(),
});
export const knowledgeDraftFields = z.strictObject({
	revision,
	sources: z.array(source).min(1),
	scopes: z.array(scope),
	topics: z.array(key),
	supersedes_item_ids: z
		.array(uuid)
		.refine((ids) => new Set(ids).size === ids.length)
		.optional(),
});
const draftBody = knowledgeDraftFields.extend({ idempotency_key: uuid });
const createBody = draftBody.extend({ kind: knowledgeKind });
const editBody = draftBody.extend({
	version: z.int32().positive(),
	steps: z.array(step).min(1).optional(),
});
type DraftFields = z.infer<typeof knowledgeDraftFields>;

async function writeDraft(
	tx: Transaction<DB>,
	item_id: string,
	draft: DraftFields,
	steps: z.infer<typeof step>[],
	priorVersion: number | null = null,
) {
	const {
		rows: [saved],
	} = await sql<{ version: number }>`
		insert into knowledge_revision (item_id, title, notes, measure, unit, amount, upper_amount,
			denominator, denominator_unit, age_band, vendor_party_id, loan_program, expires_on, gate_on, playbook_gates)
		select ${item_id}::uuid, r.title, r.notes, r.measure, r.unit, r.amount, r.upper_amount,
			r.denominator, r.denominator_unit, r.age_band, r.vendor_party_id, r.loan_program, r.expires_on,
			coalesce(r.gate_on, '{}'::text[]),
			coalesce((select playbook_gates from knowledge_revision where (item_id, version) = (${item_id}::uuid, ${priorVersion})), '[]'::jsonb)
		from jsonb_populate_record(null::knowledge_revision, ${JSON.stringify(draft.revision)}::jsonb) r
		returning version
	`.execute(tx);
	if (!saved) throw new Error("Knowledge draft was not saved");
	const { version } = saved;
	const {
		rows: [sources],
	} = await sql<{ accessible: boolean }>`
		select bool_and(knowledge_source_accessible(activity_id, document_id)) as accessible
		from jsonb_populate_recordset(null::knowledge_source, ${JSON.stringify(draft.sources)}::jsonb)
	`.execute(tx);
	if (!sources?.accessible)
		throw new SaveRefusal(new Refusal(422, "knowledge_source_unavailable"));
	await sql`
		insert into knowledge_source (item_id, version, locator, observed_on, document_id, activity_id, deal_id)
		select ${item_id}::uuid, ${version}, s.locator, s.observed_on, s.document_id, s.activity_id, s.deal_id
		from jsonb_populate_recordset(null::knowledge_source, ${JSON.stringify(draft.sources)}::jsonb) s
	`.execute(tx);
	if (steps.length) {
		const placements = JSON.stringify(steps);
		await sql`
			insert into todo (key, completion_mode)
			select todo_key, 'partner_checked'
			from jsonb_populate_recordset(null::playbook_step, ${placements}::jsonb)
			on conflict (key) do nothing
		`.execute(tx);
		await sql`
			insert into playbook_step (workflow_id, version, todo_key, phase, position, label, common, notes,
				owner_role, track, subtasks, coaching, resources)
			select ${item_id}::uuid, ${version}, step.todo_key, step.phase, step.position, step.label, step.common, step.notes,
				coalesce(prior.owner_role, 'partner'), coalesce(prior.track, 'main'), coalesce(prior.subtasks, '{}'),
				coalesce(prior.coaching, '{}'), coalesce(prior.resources, '[]')
			from jsonb_populate_recordset(null::playbook_step, ${placements}::jsonb) step
			left join playbook_step prior on (prior.workflow_id, prior.version, prior.todo_key) =
				(${item_id}::uuid, ${priorVersion}, step.todo_key)
		`.execute(tx);
	}
	if (draft.scopes.length)
		await sql`
			insert into knowledge_scope (item_id, version, deal_kind, practice_type, practice_stage, market_id,
				market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept)
			select ${item_id}::uuid, ${version}, deal_kind, practice_type, practice_stage, market_id,
				market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept
			from jsonb_populate_recordset(null::knowledge_scope, ${JSON.stringify(draft.scopes)}::jsonb)
		`.execute(tx);
	if (draft.topics.length)
		await sql`
			insert into knowledge_revision_topic (item_id, version, topic)
			select ${item_id}::uuid, ${version}, topic from unnest(${draft.topics}::text[]) topic
		`.execute(tx);
	if (draft.supersedes_item_ids?.length)
		await sql`
			insert into knowledge_supersession (item_id, version, supersedes_item_id)
			select ${item_id}::uuid, ${version}, target_id
			from unnest(${draft.supersedes_item_ids}::uuid[]) as target_id
		`.execute(tx);
	return { item_id, version } satisfies KnowledgeRevisionKey;
}

export async function createSharedKnowledgeDraft(
	tx: Transaction<DB>,
	draft: DraftFields & { kind: z.infer<typeof knowledgeKind> },
) {
	const {
		rows: [item],
	} = await sql<{ id: string }>`
		insert into knowledge_item (kind) values (${draft.kind}) returning id
	`.execute(tx);
	if (!item) throw new Error("Knowledge item was not saved");
	return writeDraft(tx, item.id, draft, []);
}

function parse<T>(schema: z.ZodType<T>, body: object) {
	const parsed = schema.safeParse(body);
	return parsed.success
		? parsed.data
		: new Refusal(400, "invalid_field_value", {
				fields: [
					...new Set(
						parsed.error.issues.map(({ path }) => String(path[0] ?? "body")),
					),
				],
			});
}

export const knowledgeDrafts = new Hono<NextSaveEnv>()
	.post("/knowledge/drafts", async (c): Promise<Response> => {
		if (!c.get("stamp")?.user)
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		return answerNextSave(
			c,
			"create-knowledge-draft",
			(body) => parse(createBody, body),
			createSharedKnowledgeDraft,
			201,
			undefined,
			{ partnerReceipt: true },
		);
	})
	.post("/knowledge/:item/revisions", async (c): Promise<Response> => {
		if (!c.get("stamp")?.user)
			return refuse(c, new Refusal(403, "AUTHORIZATION_REFUSED"));
		const item_id = c.req.param("item");
		if (!isUuid(item_id)) return refuse(c, new Refusal(404, "not_found"));
		return answerNextSave(
			c,
			"edit-knowledge-draft",
			(body) => {
				const draft = parse(editBody, body);
				return draft instanceof Refusal ? draft : { ...draft, item_id };
			},
			async (tx, draft) => {
				const {
					rows: [item],
				} = await sql<{ kind: string | null }>`
				select lock_shared_knowledge_draft(${item_id}::uuid, ${draft.version}) as kind
			`
					.execute(tx)
					.catch((error: unknown) => {
						if (sqlState(error) === "P0002")
							throw new SaveRefusal(new Refusal(409, "version_conflict"));
						if (sqlState(error) === "42501")
							throw new SaveRefusal(new Refusal(409, "hidden_rows"));
						throw error;
					});
				if (!item?.kind) throw new SaveRefusal(new Refusal(404, "not_found"));
				if ((item.kind === "workflow") !== Boolean(draft.steps))
					throw new SaveRefusal(
						new Refusal(400, "invalid_field_value", { fields: ["steps"] }),
					);
				return writeDraft(tx, item_id, draft, draft.steps ?? [], draft.version);
			},
			201,
			undefined,
			{ knowledgeItemId: item_id },
		);
	});
