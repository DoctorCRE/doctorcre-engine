import { readFile } from "node:fs/promises";
import pg from "pg";
import { z } from "zod";
import { isStoredText } from "../engine/request-shape.ts";
import { sortedHash } from "../engine/save.ts";
import { isUuid } from "../engine/uuid.ts";

const text = z
	.string()
	.refine(
		(value) => isStoredText(value) && value.isWellFormed(),
		"Expected nonblank stored text",
	);
const slug = z.string().regex(/^[a-z][a-z0-9_-]*$/);
const uuid = z
	.string()
	.refine(isUuid)
	.transform((id) => id.toLowerCase());

const source = z
	.strictObject({
		observed_on: z.iso
			.date()
			.refine((date) => !date.startsWith("0000-"))
			.optional(),
		locator: text.optional(),
		document_id: uuid.optional(),
		activity_id: uuid.optional(),
		deal_id: uuid.optional(),
	})
	.refine(
		({ locator, document_id, activity_id, deal_id }) =>
			[locator, document_id, activity_id, deal_id].filter(Boolean).length === 1,
		"Expected one source reference",
	);

const scope = z
	.strictObject({
		practice_type: slug.optional(),
		practice_stage: slug.optional(),
		market_id: uuid.optional(),
	})
	.refine(
		({ practice_type, practice_stage, market_id }) =>
			Boolean(practice_type || practice_stage || market_id),
		"Expected a practice type, practice stage, or market",
	);

const entry = z.strictObject({
	import_key: text.refine((key) => key.startsWith("marketing:")),
	kind: z.enum(["playbook", "company_rule", "rubric", "lesson", "doctrine"]),
	title: text,
	notes: text,
	topics: z.array(
		z.enum([
			"marketing_voice",
			"marketing_playbook",
			"marketing_claims",
			"marketing_visuals",
			"marketing_learning",
		]),
	),
	gate_on: z
		.array(
			z.enum([
				"advisory",
				"email_draft",
				"save_plan",
				"deal_save",
				"document_draft",
				"marketing_post",
			]),
		)
		.optional(),
	sources: z.array(source).optional(),
	scope: z.array(scope).optional(),
});

const manifest = z.array(
	z
		.discriminatedUnion("visibility", [
			entry.extend({ visibility: z.literal("personal"), owner: slug }),
			entry.extend({ visibility: z.literal("shared") }),
		])
		.refine(
			(row) => row.kind === "company_rule" || row.gate_on === undefined,
			"Only company rules may set gate_on",
		),
);

type Db = Pick<pg.Client, "query">;
type Content = ReturnType<typeof knowledgeContent>;

function knowledgeContent(row: z.output<typeof entry>, owner: string | null) {
	return {
		kind: row.kind,
		private_to_user_id: owner,
		title: row.title,
		notes: row.notes,
		gate_on: row.gate_on ?? [],
		topics: row.topics,
		sources: (row.sources ?? []).map((source) => ({
			observed_on: source.observed_on ?? null,
			locator: source.locator ?? null,
			document_id: source.document_id ?? null,
			activity_id: source.activity_id ?? null,
			deal_id: source.deal_id ?? null,
		})),
		scope: (row.scope ?? []).map((scope) => ({
			practice_type: scope.practice_type ?? null,
			practice_stage: scope.practice_stage ?? null,
			market_id: scope.market_id ?? null,
		})),
	};
}

function contentHash(content: Content) {
	return sortedHash({
		...content,
		topics: [...content.topics].sort(),
		sources: content.sources.map(sortedHash).sort(),
		scope: content.scope.map(sortedHash).sort(),
	});
}

async function importedContent(db: Db, key: string) {
	// The insert history keeps the imported content after a partner edits the draft.
	const {
		rows: [row],
	} = await db.query<{ content: Content | null }>(
		`select case when initial.id is not null then jsonb_build_object(
			'kind', item.kind, 'private_to_user_id', item.private_to_user_id,
			'title', initial.new_value -> 'title', 'notes', initial.new_value -> 'notes',
			'gate_on', initial.new_value -> 'gate_on',
			'topics', coalesce(child.topics, '[]'::jsonb),
			'sources', coalesce(child.sources, '[]'::jsonb),
			'scope', coalesce(child.scope, '[]'::jsonb)
		) end as content
		from next.knowledge_revision revision
		join next.knowledge_item item on item.id = revision.item_id
		left join next.change initial on initial.table_name = 'knowledge_revision'
			and initial.record = jsonb_build_object('item_id', revision.item_id, 'version', revision.version)
			and initial.action = 'insert'
		left join lateral (
			select
				jsonb_agg(c.new_value -> 'topic')
					filter (where c.table_name = 'knowledge_revision_topic') as topics,
				jsonb_agg(jsonb_build_object(
					'observed_on', c.new_value -> 'observed_on', 'locator', c.new_value -> 'locator',
					'document_id', c.new_value -> 'document_id', 'activity_id', c.new_value -> 'activity_id',
					'deal_id', c.new_value -> 'deal_id'
				)) filter (where c.table_name = 'knowledge_source') as sources,
				jsonb_agg(jsonb_build_object(
					'practice_type', c.new_value -> 'practice_type',
					'practice_stage', c.new_value -> 'practice_stage', 'market_id', c.new_value -> 'market_id'
				)) filter (where c.table_name = 'knowledge_scope') as scope
			from next.change c
			where c.changed_at = initial.changed_at and c.id > initial.id and c.action = 'insert'
				and c.table_name in ('knowledge_revision_topic', 'knowledge_source', 'knowledge_scope')
				and c.new_value -> 'item_id' = to_jsonb(revision.item_id)
				and c.new_value -> 'version' = to_jsonb(revision.version)
		) child on true
		where revision.import_key = $1`,
		[key],
	);
	return row;
}

async function insertKnowledge(db: Db, key: string, content: Content) {
	const {
		rows: [revision],
	} = await db.query<{ item_id: string; version: number }>(
		`with item as (
			insert into next.knowledge_item (kind, private_to_user_id)
			values ($1, $2) returning id
		)
		insert into next.knowledge_revision (item_id, title, notes, status, import_key, gate_on)
		select id, $3, $4, 'draft', $5, $6 from item
		returning item_id, version`,
		[
			content.kind,
			content.private_to_user_id,
			content.title,
			content.notes,
			key,
			content.gate_on,
		],
	);
	if (!revision) throw new Error("Knowledge insert returned no revision");
	const { item_id, version } = revision;
	await db.query(
		`insert into next.knowledge_revision_topic (item_id, version, topic)
		select $1, $2, unnest($3::text[])`,
		[item_id, version, content.topics],
	);
	await db.query(
		`insert into next.knowledge_source (item_id, version, observed_on, locator, document_id, activity_id, deal_id)
		select $1, $2, observed_on, locator, document_id, activity_id, deal_id
		from jsonb_to_recordset($3) as source(observed_on date, locator text, document_id uuid, activity_id uuid, deal_id uuid)`,
		[item_id, version, JSON.stringify(content.sources)],
	);
	await db.query(
		`insert into next.knowledge_scope (item_id, version, practice_type, practice_stage, market_id)
		select $1, $2, practice_type, practice_stage, market_id
		from jsonb_to_recordset($3) as scope(practice_type text, practice_stage text, market_id uuid)`,
		[item_id, version, JSON.stringify(content.scope)],
	);
	return revision;
}

export async function loadMarketingKnowledge(db: Db, input: unknown) {
	const rows = manifest.parse(input);
	const keys = rows.map((row) => row.import_key);
	if (new Set(keys).size !== keys.length)
		throw new Error("Duplicate marketing import key");

	await db.query(
		"begin isolation level read committed; set local search_path = next, pg_temp",
	);
	try {
		await db.query(
			"select set_config('engine.job', 'old_system', true), set_config('engine.user_id', '', true)",
		);
		for (const key of keys.sort()) {
			await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [
				key,
			]);
		}

		const inserted = [];
		for (const row of rows) {
			const { import_key } = row;
			let owner = null;
			if (row.visibility === "personal") {
				const {
					rows: [partner],
				} = await db.query<{ id: string }>(
					"select id from next.app_user where slug = $1 and is_account_partner",
					[row.owner],
				);
				if (!partner)
					throw new Error(`Unknown owner partner for ${import_key}`);
				owner = partner.id;
			}
			const content = knowledgeContent(row, owner);
			const existing = await importedContent(db, import_key);
			if (existing) {
				if (
					!existing.content ||
					contentHash(existing.content) !== contentHash(content)
				) {
					throw new Error(
						`Marketing import key has different content: ${import_key}`,
					);
				}
				continue;
			}
			inserted.push({
				import_key,
				...(await insertKnowledge(db, import_key, content)),
			});
		}
		await db.query("commit");
		return inserted;
	} catch (error) {
		await db.query("rollback");
		throw error;
	}
}

if (import.meta.main) {
	const file = process.argv[2];
	const connectionString = process.env.DATABASE_URL;
	if (!file || !connectionString || process.argv.length !== 3) {
		console.error(
			"Usage: DATABASE_URL=... node scripts/load-marketing-knowledge.ts <manifest.json>",
		);
		process.exitCode = 2;
	} else {
		const db = new pg.Client({ connectionString });
		try {
			const input: unknown = JSON.parse(await readFile(file, "utf8"));
			await db.connect();
			const inserted = await loadMarketingKnowledge(db, input);
			console.log(JSON.stringify({ inserted }));
		} catch (error) {
			console.error(error instanceof Error ? error.message : error);
			process.exitCode = 1;
		} finally {
			await db.end();
		}
	}
}
